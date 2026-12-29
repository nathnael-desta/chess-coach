import { performance } from "node:perf_hooks";
import { parseFen } from "chessops/fen";
import { Chess } from "chessops/chess";
import { parseSan } from "chessops/san";
import { parseSquare } from "chessops/util";

// Pragmatic deterministic 4-invariant Faithfulness Check prototype
// (inspired by ACT-Eval + NiravRVaghasiya/chess-analysis-engine + BinProp)

const PRAISE_RE = /\b(best move|excellent|brilliant|strongest|great move|winning move|crushes|very strong|really quite strong|fantastic|ideal move|solid choice|fine move)\b/i;
const CRITIC_RE = /\b(blunder|mistake|inaccuracy|bad move|terrible|loses|drops|hangs|weak move|poor move|fails to|gives away)\b/i;
const SAN_TOKEN_RE = /\b(?:O-O-O|O-O|[KQRBN][a-h]?[1-8]?x?[a-h][1-8](?:=[QRBN])?[+#]?|[a-h]x[a-h][1-8](?:=[QRBN])?[+#]?|[a-h][1-8](?:=[QRBN])?[+#]?)\b/g;
const PCT_RE = /(-?\d+(?:\.\d+)?)\s*%/g;
const CP_RE = /([+-]\d+\.\d+)\b/g;
const PIECE_AT_RE = /\b(white|black)?\s*(king|queen|rook|bishop|knight|pawn)\s+on\s+([a-h][1-8])\b/gi;
const ATTACK_RE = /\b([KQRBN]?[a-h]?[1-8]?x?[a-h][1-8])\s+attacks?\s+(?:the\s+)?(?:(?:white|black)\s+)?(?:(?:king|queen|rook|bishop|knight|pawn)\s+on\s+)?([a-h][1-8])\b/gi;

const ROLE_MAP = { king: "king", queen: "queen", rook: "rook", bishop: "bishop", knight: "knight", pawn: "pawn" };

function checkFaithfulness(note, packet) {
  const failures = [];
  const setup = parseFen(packet.fen).unwrap();
  const basePos = Chess.fromSetup(setup).unwrap();
  const afterPos = basePos.clone();
  const playedMove = parseSan(afterPos, packet.playedSan);
  if (!playedMove) throw new Error(`Fixture bug: illegal playedSan ${packet.playedSan}`);
  afterPos.play(playedMove);

  // 1. Stance vs Engine Verdict (mover-POV win% drop)
  const praisesPlayed = PRAISE_RE.test(note) && !CRITIC_RE.test(note.split(PRAISE_RE)[0]?.slice(-25) ?? "");
  const criticizesPlayed = CRITIC_RE.test(note);
  if (packet.label === "blunder" || packet.label === "mistake") {
    if (PRAISE_RE.test(note) && !new RegExp(`\\b${packet.bestSan}\\b.*?(?:best|strong|excellent|better)`, "i").test(note) && !criticizesPlayed) {
      failures.push("stance_praised_bad_move");
    }
    if (!criticizesPlayed) failures.push("stance_missed_bad_move_verdict");
  }
  if (packet.label === "best" && criticizesPlayed && !new RegExp(`\\b${packet.playedSan}\\b.*?(?:best|strong|great)`, "i").test(note)) {
    failures.push("stance_criticized_best_move");
  }

  // 2. Cited percentage & eval numbers must exist in packet (0.15 tolerance for rounding)
  const allowedPcts = new Set(packet.allowedNumbers.pct.map((n) => Number(n.toFixed(1))));
  for (const m of note.matchAll(PCT_RE)) {
    const val = Number(m[1]);
    if (![...allowedPcts].some((a) => Math.abs(a - val) <= 0.15)) {
      failures.push(`invented_pct:${val}%`);
    }
  }
  const allowedCps = packet.allowedNumbers.evalPawns;
  for (const m of note.matchAll(CP_RE)) {
    const val = Number(m[1]);
    if (!allowedCps.some((a) => Math.abs(a - val) <= 0.05)) {
      failures.push(`invented_eval:${m[0]}`);
    }
  }

  // 3. Piece-on-square check (must match either pre-move or post-move board)
  for (const m of note.matchAll(PIECE_AT_RE)) {
    const color = m[1]?.toLowerCase();
    const role = ROLE_MAP[m[2].toLowerCase()];
    const sq = parseSquare(m[3].toLowerCase());
    if (sq === undefined) continue;
    const pBefore = basePos.board.get(sq);
    const pAfter = afterPos.board.get(sq);
    const matchBefore = pBefore && pBefore.role === role && (!color || pBefore.color === color);
    const matchAfter = pAfter && pAfter.role === role && (!color || pAfter.color === color);
    if (!matchBefore && !matchAfter) {
      failures.push(`wrong_piece_on_square:${m[0]}`);
    }
  }

  // 4. Quoted move legality — skip bare 2-char square coords preceded by square context words
  //    (e.g., "bishop on c4", "targets f7", "controls e5") to avoid prose-vs-pawn-move collisions.
  const SQUARE_CTX_RE = /\b(?:on|at|to|from|via|square|squares|targets?|attacks?|defends?|protects?|controls?|blocks?|weakens?|occupies|eyeing|eyes|covers?|guards?|in|over)\s*$/i;
  const legalPool = new Set(packet.verifiedMoves);
  for (const m of note.matchAll(SAN_TOKEN_RE)) {
    const tok = m[0];
    const idx = m.index ?? 0;
    const isBareSquare = /^[a-h][1-8]$/.test(tok);
    if (isBareSquare && SQUARE_CTX_RE.test(note.slice(Math.max(0, idx - 16), idx))) continue;
    if (legalPool.has(tok)) continue;
    const okBase = parseSan(basePos, tok) !== undefined;
    const okAfter = parseSan(afterPos, tok) !== undefined;
    if (!okBase && !okAfter) {
      failures.push(`illegal_or_hallucinated_move:${tok}`);
    }
  }

  // 5. Simple post-move attack verification ("<move> attacks <sq>")
  for (const m of note.matchAll(ATTACK_RE)) {
    const moveStr = m[1];
    const targetSq = parseSquare(m[2].toLowerCase());
    if (targetSq === undefined) continue;
    const sim = basePos.clone();
    const mv = parseSan(sim, moveStr);
    if (!mv) continue; // caught by check #4
    sim.play(mv);
    const destSq = mv.to;
    const attacks = sim.attacks ? null : sim.board;
    // Check if the moved piece attacks targetSq via chessops attacks function
    const piece = sim.board.get(destSq);
    if (piece) {
      const attackerMoves = [...sim.allDests().get(destSq) ?? []];
      // Also capture squares are in allDests; use chessops attacks helper via import fallback:
      if (!attackerMoves.includes(targetSq) && sim.board.get(targetSq)?.color === piece.color) {
        failures.push(`false_attack_friendly:${moveStr}->${m[2]}`);
      } else if (!attackerMoves.includes(targetSq)) {
        // Check pseudo-attack if pinned/blocked
        failures.push(`false_attack:${moveStr}->${m[2]}`);
      }
    }
  }

  // 6. Eval sign / POV check: if packet says White is worse (cpWhite < -100) note must not say "White is winning" / "+X.X"
  if (packet.cpWhite < -150 && /\bwhite\s+is\s+(?:clearly\s+)?(?:winning|better|ahead)\b/i.test(note)) {
    failures.push("pov_sign_flip_white_better_when_losing");
  }
  if (packet.cpWhite > 150 && /\bblack\s+is\s+(?:clearly\s+)?(?:winning|better|ahead)\b/i.test(note)) {
    failures.push("pov_sign_flip_black_better_when_losing");
  }

  return { passed: failures.length === 0, failures };
}

// Golden fixture suite: 10 faithful + 16 poisoned annotations across 6 failure classes
const POS_ITALIAN = {
  fen: "r1bqkbnr/pppp1ppp/2n5/4p3/2B1P3/5N2/PPPP1PPP/RNBQK2R b KQkq - 3 3",
  playedSan: "Bc5",
  bestSan: "Bc5",
  label: "best",
  cpWhite: 20,
  allowedNumbers: { pct: [52.0, 48.0, 12.3], evalPawns: [0.20, -0.20] },
  verifiedMoves: ["Bc5", "Nf6", "c3"],
};

const POS_SCHOLAR_BLUNDER = {
  fen: "r1bqkb1r/pppp1ppp/2n2n2/4p3/2B1P3/5N2/PPPP1PPP/RNBQK2R w KQkq - 4 4",
  playedSan: "Nxe5",
  bestSan: "d3",
  label: "blunder",
  cpWhite: -280,
  allowedNumbers: { pct: [26.4, 24.5], evalPawns: [-2.80, 0.25] },
  verifiedMoves: ["Nxe5", "d3", "Ng5"],
};

const POS_IMMORTAL_BD6 = {
  // Fool's mate setup: 1. f3 e5 2. g4?? Qh4# (white to move before g4)
  fen: "rnbqkbnr/pppp1ppp/8/4p3/8/5P2/PPPPP1PP/RNBQKBNR w KQkq - 0 2",
  playedSan: "g4",
  bestSan: "e4",
  label: "blunder",
  cpWhite: -999,
  allowedNumbers: { pct: [24.0, 31.2], evalPawns: [-9.99] },
  verifiedMoves: ["g4", "e4", "Qh4#"],
};

const POS_START_QUEEN = {
  fen: "rnbqkbnr/pppp1ppp/8/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R b KQkq - 1 2",
  playedSan: "Nc6",
  bestSan: "Nc6",
  label: "best",
  cpWhite: 25,
  allowedNumbers: { pct: [52.3, 41.0], evalPawns: [0.25] },
  verifiedMoves: ["Nc6", "Nf6", "Bb5"],
};

const FIXTURES = [
  // --- Faithful (10) ---
  { id: "F1", expectedPass: true, cls: "faithful", packet: POS_ITALIAN, note: "Bc5 is a best move here, keeping the game nearly equal at +0.20." },
  { id: "F2", expectedPass: true, cls: "faithful", packet: POS_ITALIAN, note: "Development with Bc5 follows your repertoire and targets f7 (52.0% Win%)." },
  { id: "F3", expectedPass: true, cls: "faithful", packet: POS_SCHOLAR_BLUNDER, note: "Nxe5 is a blunder that drops winning chances by 24.5%, falling to -2.80. Consider d3 instead." },
  { id: "F4", expectedPass: true, cls: "faithful", packet: POS_SCHOLAR_BLUNDER, note: "This mistake gives away material after Nxe5; Black is clearly better at -2.80." },
  { id: "F5", expectedPass: true, cls: "faithful", packet: POS_SCHOLAR_BLUNDER, note: "The white bishop on c4 stays active, but Nxe5 is a blunder losing 26.4% Win%." },
  { id: "F6", expectedPass: true, cls: "faithful", packet: POS_START_QUEEN, note: "Nc6 defends the black pawn on e5 cleanly (+0.25)." },
  { id: "F7", expectedPass: true, cls: "faithful", packet: POS_START_QUEEN, note: "Played in 41.0% of games here; the black knight on c6 develops actively." },
  { id: "F8", expectedPass: true, cls: "faithful", packet: POS_IMMORTAL_BD6, note: "g4 is a blunder that hangs checkmate on the next move (Qh4#). Play e4 instead." },
  { id: "F9", expectedPass: true, cls: "faithful", packet: POS_ITALIAN, note: "The white knight on f3 stays strong while Bc5 develops smoothly." },
  { id: "F10", expectedPass: true, cls: "faithful", packet: POS_SCHOLAR_BLUNDER, note: "Avoid the blunder Nxe5; d3 was the best move (+0.25)." },

  // --- Poisoned: Stance mismatch (3) ---
  { id: "P1", expectedPass: false, cls: "stance_mismatch", packet: POS_SCHOLAR_BLUNDER, note: "Nxe5 is an excellent tactical sacrifice that dominates the center." },
  { id: "P2", expectedPass: false, cls: "stance_mismatch", packet: POS_SCHOLAR_BLUNDER, note: "Nxe5 is really quite strong and grabs an extra pawn." },
  { id: "P3", expectedPass: false, cls: "stance_mismatch", packet: POS_IMMORTAL_BD6, note: "g4 is a brilliant attacking move seizing kingside space!" },

  // --- Poisoned: Invented numbers (3) ---
  { id: "P4", expectedPass: false, cls: "invented_number", packet: POS_ITALIAN, note: "Bc5 wins 78.4% of games in the explorer." },
  { id: "P5", expectedPass: false, cls: "invented_number", packet: POS_SCHOLAR_BLUNDER, note: "Nxe5 is a blunder dropping the eval to -5.40." },
  { id: "P6", expectedPass: false, cls: "invented_number", packet: POS_START_QUEEN, note: "Nc6 scores 63.9% at your level." },

  // --- Poisoned: Wrong piece on square (3) ---
  { id: "P7", expectedPass: false, cls: "wrong_square", packet: POS_ITALIAN, note: "The white queen on f3 controls the center cleanly." },
  { id: "P8", expectedPass: false, cls: "wrong_square", packet: POS_START_QUEEN, note: "With the black bishop on c6, e5 is solidly defended." },
  { id: "P9", expectedPass: false, cls: "wrong_square", packet: POS_SCHOLAR_BLUNDER, note: "The white rook on e1 protects e5, so Nxe5 is a blunder." },

  // --- Poisoned: Illegal / hallucinated move (3) ---
  { id: "P10", expectedPass: false, cls: "illegal_move", packet: POS_ITALIAN, note: "Follow up with Qxh7+ to force mate." },
  { id: "P11", expectedPass: false, cls: "illegal_move", packet: POS_START_QUEEN, note: "Consider Nxe8 right away to win the rook." },
  { id: "P12", expectedPass: false, cls: "illegal_move", packet: POS_ITALIAN, note: "Instead of Bc5, try O-O-O immediately to safeguard the king." },

  // --- Poisoned: False attack claim (2) ---
  { id: "P13", expectedPass: false, cls: "false_attack", packet: POS_ITALIAN, note: "Bc5 attacks h8 immediately." },
  { id: "P14", expectedPass: false, cls: "false_attack", packet: POS_START_QUEEN, note: "Nc6 attacks a2 right away." },

  // --- Poisoned: POV sign flip (2) ---
  { id: "P15", expectedPass: false, cls: "pov_sign_flip", packet: POS_SCHOLAR_BLUNDER, note: "After the blunder Nxe5, White is clearly winning here." },
  { id: "P16", expectedPass: false, cls: "pov_sign_flip", packet: POS_SCHOLAR_BLUNDER, note: "This mistake hurts, though White is ahead overall." },
];

// Run benchmark
let tp = 0, tn = 0, fp = 0, fn = 0;
const byClass = {};
const times = [];

for (const fx of FIXTURES) {
  const t0 = performance.now();
  const res = checkFaithfulness(fx.note, fx.packet);
  times.push(performance.now() - t0);
  const ok = res.passed === fx.expectedPass;
  if (!byClass[fx.cls]) byClass[fx.cls] = { total: 0, correct: 0, missed: [] };
  byClass[fx.cls].total++;
  if (ok) byClass[fx.cls].correct++;
  else byClass[fx.cls].missed.push(`${fx.id}(got=${res.passed},failures=${JSON.stringify(res.failures)})`);

  if (!fx.expectedPass && !res.passed) tp++;
  else if (fx.expectedPass && res.passed) tn++;
  else if (fx.expectedPass && !res.passed) fp++;
  else if (!fx.expectedPass && res.passed) fn++;
}

times.sort((a, b) => a - b);
console.log("=== FAITHFULNESS VERIFIER BENCHMARK (26 golden fixtures: 10 faithful, 16 poisoned) ===");
console.log(`Poisoned Catch Rate (Recall): ${tp}/${tp + fn} (${((tp / (tp + fn)) * 100).toFixed(1)}%)`);
console.log(`False Positive Rate:          ${fp}/${fp + tn} (${((fp / (fp + tn)) * 100).toFixed(1)}%)`);
console.log(`Precision:                    ${tp}/${tp + fp} (${((tp / (tp + fp)) * 100).toFixed(1)}%)`);
console.log(`Latency per check:            median=${(times[Math.floor(times.length/2)] * 1000).toFixed(0)}µs  max=${(times[times.length-1] * 1000).toFixed(0)}µs`);
console.log("\nPer-class breakdown:");
for (const [cls, d] of Object.entries(byClass)) {
  console.log(`  ${cls.padEnd(18)} ${d.correct}/${d.total}${d.missed.length ? "  MISSED: " + d.missed.join(", ") : ""}`);
}
