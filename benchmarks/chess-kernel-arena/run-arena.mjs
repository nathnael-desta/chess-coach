import fs from "node:fs";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { brotliCompressSync, gzipSync } from "node:zlib";
import { parsePgn, startingPosition } from "chessops/pgn";
import { parseSan } from "chessops/san";
import { makeFen } from "chessops/fen";
import { attacks, pawnAttacks } from "chessops/attacks";
import { SquareSet } from "chessops/squareSet";

const FIXTURE = "/tmp/lichess_games.ndjson";
const BLOOD_Z = "/tmp/arena-wasm/blood_z.wasm";
const BLOOD_3 = "/tmp/arena-wasm/blood_3.wasm";
const RUST_Z = "/tmp/arena-wasm/rust_z.wasm";
const ROUNDS_PER_ITER = 20; // 20 * 312 = 6,240 motif extractions per timed run
const RUNS = 7;

// 1. Load all 312 real game plies from /tmp/lichess_games.ndjson
const games = fs.readFileSync(FIXTURE, "utf8").trim().split("\n").map((l) => JSON.parse(l));
const positions = [];
const fens = [];
const fenBytes = [];
const enc = new TextEncoder();

for (const g of games) {
  const parsed = parsePgn(g.pgn)[0];
  const pos = startingPosition(parsed.headers).unwrap();
  let node = parsed.moves;
  while (node.children.length > 0) {
    pos.play(parseSan(pos, node.children[0].data.san));
    const fen = makeFen(pos.toSetup());
    positions.push(pos.clone());
    fens.push(fen);
    fenBytes.push(enc.encode(fen));
    node = node.children[0];
  }
}

const PIECE_VALUE = { pawn: 1, knight: 3, bishop: 3, rook: 5, queen: 9, king: 0 };

// Exact production chessops implementation matching src/domain/motifs.ts packed into 52-bit BigInt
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

// Instantiate WASM module with static shared input buffer inside linear memory
async function loadWasm(wasmPath, isBlood) {
  const bytes = fs.readFileSync(wasmPath);
  const gz = gzipSync(bytes).length;
  const br = brotliCompressSync(bytes).length;
  const t0 = performance.now();
  const { instance } = await WebAssembly.instantiate(bytes, {});
  const e = instance.exports;
  if (isBlood && typeof e.__wasm_call_ctors === "function") e.__wasm_call_ctors();
  const initMs = performance.now() - t0;

  // Allocate buffer inside WASM linear memory (Blood exports blood_alloc; Rust raw no_std writes safely at offset 0 of a scratch region? Wait: check memory size!).
  let basePtr = 0;
  if (typeof e.blood_alloc === "function") {
    basePtr = e.blood_alloc(256, 16) >>> 0;
  } else if (e.memory) {
    // Rust no_std without allocator: grow 1 safe extra page at the end of linear memory so stack/data never collide!
    const oldPages = e.memory.grow(1);
    basePtr = oldPages * 65536;
  }
  const view = () => new Uint8Array(e.memory.buffer);
  const call = (fenBuf) => {
    view().set(fenBuf, basePtr);
    return BigInt.asUintN(64, e.analyze_fen_motifs(basePtr, fenBuf.length));
  };
  return { rawBytes: bytes.length, gzBytes: gz, brBytes: br, initMs, call };
}

const baselineVals = positions.map(chessopsMotifsPacked);
const expectedSum = baselineVals.reduce((a, b) => a + b, 0n);

const candidates = [];
if (fs.existsSync(BLOOD_Z)) candidates.push({ name: "blood_opt_z", mod: await loadWasm(BLOOD_Z, true) });
if (fs.existsSync(BLOOD_3)) candidates.push({ name: "blood_opt_3", mod: await loadWasm(BLOOD_3, true) });
if (fs.existsSync(RUST_Z)) candidates.push({ name: "rust_opt_z_simd", mod: await loadWasm(RUST_Z, false) });

// Verify 100% bit-for-bit parity on ALL 312 real game positions BEFORE timing!
const parity = {};
for (const c of candidates) {
  let mismatches = 0;
  let firstDiff = null;
  for (let i = 0; i < fenBytes.length; i++) {
    const got = c.mod.call(fenBytes[i]);
    if (got !== baselineVals[i]) {
      mismatches++;
      if (!firstDiff) firstDiff = { i, fen: fens[i], expected: baselineVals[i].toString(16), got: got.toString(16) };
    }
  }
  parity[c.name] = { mismatches, firstDiff };
}

// Alternating 7-run benchmark (chessops JS vs Blood WASM vs Rust WASM)
const times = { chessops_js: [] };
for (const c of candidates) times[c.name] = [];
const checksums = { chessops_js: 0n };
for (const c of candidates) checksums[c.name] = 0n;

// Warmup
for (let i = 0; i < fenBytes.length; i++) {
  chessopsMotifsPacked(positions[i]);
  for (const c of candidates) c.mod.call(fenBytes[i]);
}

for (let run = 0; run < RUNS; run++) {
  let t0 = performance.now();
  let s = 0n;
  for (let r = 0; r < ROUNDS_PER_ITER; r++) {
    for (let i = 0; i < positions.length; i++) s += chessopsMotifsPacked(positions[i]);
  }
  times.chessops_js.push(performance.now() - t0);
  checksums.chessops_js = s;

  for (const c of candidates) {
    t0 = performance.now();
    let cs = 0n;
    for (let r = 0; r < ROUNDS_PER_ITER; r++) {
      for (let i = 0; i < fenBytes.length; i++) cs += c.mod.call(fenBytes[i]);
    }
    times[c.name].push(performance.now() - t0);
    checksums[c.name] = cs;
  }
}

const med = (a) => {
  const s = [...a].sort((x, y) => x - y);
  return s[Math.floor(s.length / 2)];
};
const countPerRun = ROUNDS_PER_ITER * positions.length;
const jsMed = med(times.chessops_js);

const report = {
  positions: positions.length,
  callsPerRun: countPerRun,
  runs: RUNS,
  expectedPerRoundChecksum: expectedSum.toString(16),
  parity,
  results: {
    chessops_js: {
      medianMs: Number(jsMed.toFixed(2)),
      rangeMs: [Number(Math.min(...times.chessops_js).toFixed(2)), Number(Math.max(...times.chessops_js).toFixed(2))],
      usPerPos: Number(((jsMed * 1000) / countPerRun).toFixed(2)),
      gamesPer10msWorkerCap: Number((10 / ((jsMed / countPerRun) * 60)).toFixed(1)),
      speedupVsJs: 1,
      checksumOk: checksums.chessops_js === expectedSum * BigInt(ROUNDS_PER_ITER),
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
        checksumOk: checksums[c.name] === expectedSum * BigInt(ROUNDS_PER_ITER),
      }];
    })),
  },
};

console.log(JSON.stringify(report, null, 2));
