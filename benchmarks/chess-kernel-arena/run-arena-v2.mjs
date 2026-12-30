import fs from "node:fs";
import { performance } from "node:perf_hooks";
import { brotliCompressSync, gzipSync } from "node:zlib";
import { parsePgn, startingPosition } from "chessops/pgn";
import { parseSan } from "chessops/san";
import { makeFen } from "chessops/fen";
import { attacks, pawnAttacks } from "chessops/attacks";
import { SquareSet } from "chessops/squareSet";

const GM_FIXTURE = "/tmp/lichess_games.ndjson";
const RAPID_FIXTURE = "/tmp/u1700_rapid_raw.ndjson";
const ROUNDS_PER_ITER = 20;
const RUNS = 7;

const WASM_SPECS = [
  { name: "blood_v1_z", path: "/tmp/arena-wasm/blood_z.wasm", isBlood: true },
  { name: "blood_v1_3", path: "/tmp/arena-wasm/blood_3.wasm", isBlood: true },
  { name: "rust_v1_z", path: "/tmp/arena-wasm/rust_z.wasm", isBlood: false },
  { name: "blood_v2_z", path: "/tmp/arena-wasm/blood_v2_z.wasm", isBlood: true },
  { name: "blood_v2_3", path: "/tmp/arena-wasm/blood_v2_3.wasm", isBlood: true },
  { name: "rust_v2_z", path: "/tmp/arena-wasm/rust_v2_z.wasm", isBlood: false },
  { name: "rust_v2_3", path: "/tmp/arena-wasm/rust_v2_3.wasm", isBlood: false },
  { name: "blood_v3_z", path: "/tmp/arena-wasm/blood_v3_z.wasm", isBlood: true },
  { name: "blood_v3_3", path: "/tmp/arena-wasm/blood_v3_3.wasm", isBlood: true },
  { name: "rust_v3_z", path: "/tmp/arena-wasm/rust_v3_z.wasm", isBlood: false },
  { name: "rust_v3_3", path: "/tmp/arena-wasm/rust_v3_3.wasm", isBlood: false },
];

const enc = new TextEncoder();

function loadPositionsFromNdjson(filePath, maxGames = 100) {
  if (!fs.existsSync(filePath)) return [];
  const games = fs.readFileSync(filePath, "utf8").trim().split("\n").slice(0, maxGames).map((l) => JSON.parse(l));
  const out = [];
  for (const g of games) {
    if (!g.pgn) continue;
    const parsed = parsePgn(g.pgn)[0];
    if (!parsed) continue;
    const pos = startingPosition(parsed.headers).unwrap();
    let node = parsed.moves;
    while (node.children.length > 0) {
      const move = parseSan(pos, node.children[0].data.san);
      if (!move) break;
      pos.play(move);
      const fen = makeFen(pos.toSetup());
      out.push({ pos: pos.clone(), fen, fenBytes: enc.encode(fen) });
      node = node.children[0];
    }
  }
  return out;
}

const gmPositions = loadPositionsFromNdjson(GM_FIXTURE, 5);
const rapidPositions = loadPositionsFromNdjson(RAPID_FIXTURE, 68);
const allParityPositions = [...gmPositions, ...rapidPositions];

const PIECE_VALUE = { pawn: 1, knight: 3, bishop: 3, rook: 5, queen: 9, king: 0 };

function chessopsMotifsPacked(pos) {
  const b = pos.board;
  const turn = pos.turn;
  const opp = turn === "white" ? "black" : "white";
  const occ = b.occupied;
  const myAttackCount = new Int8Array(64);
  const oppAttackCount = new Int8Array(64);
  let pieceCount = 0;

  for (const sq of occ) {
    pieceCount++;
    const p = b.get(sq);
    if (!p) continue;
    const set = p.role === "pawn" ? pawnAttacks(p.color, sq) : attacks(p, sq, occ);
    for (const target of set) {
      if (p.color === turn) myAttackCount[target]++;
      else oppAttackCount[target]++;
    }
  }

  let hangingOpp = 0;
  for (const sq of b[opp]) {
    const p = b.get(sq);
    if (!p || p.role === "king") continue;
    if (myAttackCount[sq] > 0 && oppAttackCount[sq] === 0) hangingOpp++;
  }
  let hangingMine = 0;
  for (const sq of b[turn]) {
    const p = b.get(sq);
    if (!p || p.role === "king") continue;
    if (oppAttackCount[sq] > 0 && myAttackCount[sq] === 0) hangingMine++;
  }
  const hasBishopPair = b[turn].intersect(b.bishop).size() >= 2 && b[opp].intersect(b.bishop).size() < 2;
  let openFilesMask = 0n;
  for (let file = 0; file < 8; file++) {
    if (SquareSet.fromFile(file).intersect(b.pawn).isEmpty()) openFilesMask |= 1n << BigInt(file);
  }
  const myPawns = b[turn].intersect(b.pawn);
  const oppPawns = b[opp].intersect(b.pawn);
  let isolated = 0;
  let passed = 0;
  for (const sq of myPawns) {
    const file = sq & 7;
    const rank = sq >> 3;
    let adj = SquareSet.empty();
    if (file > 0) adj = adj.union(SquareSet.fromFile(file - 1));
    if (file < 7) adj = adj.union(SquareSet.fromFile(file + 1));
    if (adj.intersect(myPawns).isEmpty()) isolated++;
    const span = adj.union(SquareSet.fromFile(file));
    const blocked = [...span.intersect(oppPawns)].some((osq) => turn === "white" ? (osq >> 3) > rank : (osq >> 3) < rank);
    if (!blocked) passed++;
  }
  let mat = 0;
  for (const sq of occ) {
    const p = b.get(sq);
    if (!p) continue;
    mat += (p.color === turn ? 1 : -1) * PIECE_VALUE[p.role];
  }
  const centerBal = [27, 28, 35, 36].reduce((s, sq) => s + myAttackCount[sq] - oppAttackCount[sq], 0);
  const myKingSq = b.kingOf(turn);
  const kingInCenter = myKingSq !== undefined && (myKingSq & 7) >= 3 && (myKingSq & 7) <= 5;
  let forkLike = false;
  for (const sq of b[turn]) {
    const p = b.get(sq);
    if (!p || p.role === "king") continue;
    const hits = p.role === "pawn" ? pawnAttacks(turn, sq) : attacks(p, sq, occ);
    let valuable = 0;
    for (const target of hits.intersect(b[opp])) {
      const tp = b.get(target);
      if (tp && (tp.role === "king" || tp.role === "queen" || tp.role === "rook" || (oppAttackCount[target] === 0 && PIECE_VALUE[tp.role] >= 3))) {
        valuable++;
      }
    }
    if (valuable >= 2) { forkLike = true; break; }
  }

  let out = BigInt(pieceCount);
  if (pos.isCheck()) out |= 1n << 6n;
  if (hasBishopPair) out |= 1n << 7n;
  if (kingInCenter) out |= 1n << 8n;
  if (forkLike) out |= 1n << 9n;
  out |= BigInt(Math.min(31, hangingOpp)) << 10n;
  out |= BigInt(Math.min(31, hangingMine)) << 15n;
  out |= BigInt(isolated) << 20n;
  out |= BigInt(passed) << 24n;
  out |= BigInt(mat + 128) << 28n;
  out |= BigInt(centerBal + 128) << 36n;
  out |= openFilesMask << 44n;
  return out;
}

async function loadWasm(wasmPath, isBlood) {
  const bytes = fs.readFileSync(wasmPath);
  const gz = gzipSync(bytes).length;
  const br = brotliCompressSync(bytes).length;
  const t0 = performance.now();
  const { instance } = await WebAssembly.instantiate(bytes, {});
  const e = instance.exports;
  if (isBlood && typeof e.__wasm_call_ctors === "function") e.__wasm_call_ctors();
  const initMs = performance.now() - t0;

  let basePtr = 0;
  if (typeof e.blood_alloc === "function") {
    basePtr = e.blood_alloc(256, 16) >>> 0;
  } else if (e.memory) {
    const oldPages = e.memory.grow(1);
    basePtr = oldPages * 65536;
  }
  const mem = new Uint8Array(e.memory.buffer);
  const call = (fenBuf) => {
    mem.set(fenBuf, basePtr);
    return BigInt.asUintN(64, e.analyze_fen_motifs(basePtr, fenBuf.length));
  };
  return { rawBytes: bytes.length, gzBytes: gz, brBytes: br, initMs, call };
}

const allBaseline = allParityPositions.map((p) => chessopsMotifsPacked(p.pos));
const gmBaseline = allBaseline.slice(0, gmPositions.length);
const gmExpectedSum = gmBaseline.reduce((a, b) => a + b, 0n);

const candidates = [];
for (const spec of WASM_SPECS) {
  if (fs.existsSync(spec.path)) {
    candidates.push({ name: spec.name, mod: await loadWasm(spec.path, spec.isBlood) });
  }
}

// Parity across BOTH GM games (312 plies) AND ~1500 Rapid games
const parity = {};
for (const c of candidates) {
  let mismatches = 0;
  let firstDiff = null;
  for (let i = 0; i < allParityPositions.length; i++) {
    const got = c.mod.call(allParityPositions[i].fenBytes);
    if (got !== allBaseline[i]) {
      mismatches++;
      if (!firstDiff) {
        firstDiff = { i, fen: allParityPositions[i].fen, expected: allBaseline[i].toString(16), got: got.toString(16) };
      }
    }
  }
  parity[c.name] = { checkedPositions: allParityPositions.length, mismatches, firstDiff };
}

// Timing on the exact same 312 GM plies x 20 rounds (6,240 calls/run) as v1 for clean apples-to-apples comparison
const times = { chessops_js: [] };
const checksums = { chessops_js: 0n };
for (const c of candidates) {
  times[c.name] = [];
  checksums[c.name] = 0n;
}

for (let i = 0; i < gmPositions.length; i++) {
  chessopsMotifsPacked(gmPositions[i].pos);
  for (const c of candidates) c.mod.call(gmPositions[i].fenBytes);
}

for (let run = 0; run < RUNS; run++) {
  let t0 = performance.now();
  let s = 0n;
  for (let r = 0; r < ROUNDS_PER_ITER; r++) {
    for (let i = 0; i < gmPositions.length; i++) s += chessopsMotifsPacked(gmPositions[i].pos);
  }
  times.chessops_js.push(performance.now() - t0);
  checksums.chessops_js = s;

  for (const c of candidates) {
    t0 = performance.now();
    let cs = 0n;
    for (let r = 0; r < ROUNDS_PER_ITER; r++) {
      for (let i = 0; i < gmPositions.length; i++) cs += c.mod.call(gmPositions[i].fenBytes);
    }
    times[c.name].push(performance.now() - t0);
    checksums[c.name] = cs;
  }
}

const med = (a) => {
  const s = [...a].sort((x, y) => x - y);
  return s[Math.floor(s.length / 2)];
};
const countPerRun = ROUNDS_PER_ITER * gmPositions.length;
const jsMed = med(times.chessops_js);

const report = {
  gmPositions: gmPositions.length,
  rapid1500Positions: rapidPositions.length,
  totalParityPositions: allParityPositions.length,
  callsPerRun: countPerRun,
  runs: RUNS,
  expectedPerRoundChecksum: gmExpectedSum.toString(16),
  parity,
  results: {
    chessops_js: {
      medianMs: Number(jsMed.toFixed(2)),
      rangeMs: [Number(Math.min(...times.chessops_js).toFixed(2)), Number(Math.max(...times.chessops_js).toFixed(2))],
      usPerPos: Number(((jsMed * 1000) / countPerRun).toFixed(2)),
      gamesPer10msWorkerCap: Number((10 / ((jsMed / countPerRun) * 60)).toFixed(1)),
      speedupVsJs: 1,
      checksumOk: checksums.chessops_js === gmExpectedSum * BigInt(ROUNDS_PER_ITER),
    },
    ...Object.fromEntries(candidates.map((c) => {
      const m = med(times[c.name]);
      return [c.name, {
        rawBytes: c.mod.rawBytes,
        gzBytes: c.mod.gzBytes,
        brBytes: c.mod.brBytes,
        initMs: Number(c.mod.initMs.toFixed(2)),
        medianMs: Number(m.toFixed(2)),
        rangeMs: [Number(Math.min(...times[c.name]).toFixed(2)), Number(Math.max(...times[c.name]).toFixed(2))],
        usPerPos: Number(((m * 1000) / countPerRun).toFixed(2)),
        gamesPer10msWorkerCap: Number((10 / ((m / countPerRun) * 60)).toFixed(1)),
        speedupVsJs: Number((jsMed / m).toFixed(2)),
        checksumOk: checksums[c.name] === gmExpectedSum * BigInt(ROUNDS_PER_ITER),
      }];
    })),
  },
};

console.log(JSON.stringify(report, null, 2));
