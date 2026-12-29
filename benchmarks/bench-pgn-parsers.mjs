import { performance } from "node:perf_hooks";
import { gzipSync, brotliCompressSync } from "node:zlib";
import { build } from "esbuild";
import { Chess as ChessJs } from "chess.js";
import { parsePgn as chessopsParsePgn, startingPosition } from "chessops/pgn";
import { parseSan, makeSan } from "chessops/san";
import { makeFen, parseFen } from "chessops/fen";
import { Pgn as CmPgn } from "cm-pgn/src/Pgn.js";
import { parse as mliebeltParse } from "@mliebelt/pgn-parser";

// Realistic Lichess Study chapter PGN: nested RAVs, starting/move comments,
// [%cal]/[%csl] arrows, [%eval], [%clk], NAGs, transposition, and non-ASCII glyph.
const STUDY_PGN = `[Event "Vienna Game: Repertoire"]
[Site "https://lichess.org/study/abcdefgh/12345678"]
[White "Player"]
[Black "Theory"]
[Result "*"]
[ECO "C29"]
[Orientation "white"]

{ Core idea: fight for f4 early and punish passive play. }
1. e4 e5 { Classic reply } 2. Nc3 Nf6 (2... Nc6 3. Bc4 { [%cal Gc4f7] } Nf6 4. d3) 3. f4 d5 4. fxe5 Nxe4 5. Nf3 $1 { Main move! [%cal Gf3e5,Gf3g5] [%csl Ge5] } (5. Qf3 { Trap line } 5... Nc6 (5... Nxc3 6. bxc3) 6. Bb5) 5... Be7 (5... Bg4 6. Qe2 Nxc3 7. bxc3 { [%eval +0.35] [%clk 0:09:42] }) 6. d4 O-O 7. Bd3 f5 8. exf6 Bxf6 9. O-O *`;

const SIMPLE_GAME_PGN = `[Event "Rated Rapid game"]
[Site "https://lichess.org/test0001"]
[White "Alice"]
[Black "Bob"]
[Result "1-0"]
[WhiteElo "1512"]
[BlackElo "1498"]
[ECO "D00"]

1. d4 { [%clk 0:10:00] } 1... d5 { [%clk 0:10:00] } 2. Bf4 { [%clk 0:09:57] } 2... Nf6 { [%clk 0:09:55] } 3. e3 { [%clk 0:09:54] } 3... c5 { [%clk 0:09:52] } 4. c3 { [%clk 0:09:50] } 4... Nc6 { [%clk 0:09:48] } 5. Nd2 { [%clk 0:09:45] } 5... e6 { [%clk 0:09:44] } 6. Ngf3 { [%clk 0:09:41] } 6... Bd6 { [%clk 0:09:40] } 7. Bg3 { [%clk 0:09:38] } 7... O-O { [%clk 0:09:36] } 8. Bd3 { [%clk 0:09:35] } 8... Re8 { [%clk 0:09:30] } 9. Ne5 { [%clk 0:09:32] } 9... Bxe5 { [%clk 0:09:20] } 10. dxe5 { [%clk 0:09:28] } 10... Nd7 { [%clk 0:09:15] } 11. f4 { [%clk 0:09:22] } 11... c4 { [%clk 0:09:10] } 12. Bc2 { [%clk 0:09:18] } 12... Qb6 { [%clk 0:09:02] } 13. Rb1 { [%clk 0:09:05] } 13... Qxe3+ { [%clk 0:08:55] } 14. Qe2 { [%clk 0:09:00] } 14... Qxe2+ { [%clk 0:08:50] } 15. Kxe2 { [%clk 0:08:58] } 15... f6 { [%clk 0:08:40] } 16. exf6 { [%clk 0:08:50] } 16... Nxf6 { [%clk 0:08:35] } 17. Rhe1 { [%clk 0:08:45] } 17... e5 { [%clk 0:08:20] } 18. fxe5 { [%clk 0:08:40] } 18... Nxe5 { [%clk 0:08:15] } 19. Kf1 { [%clk 0:08:32] } 19... Nc6 { [%clk 0:08:05] } 20. Rxe8+ { [%clk 0:08:28] } 20... Nxe8 { [%clk 0:08:02] } 1-0`;

const NON_ASCII_PGN = `[Event "Test"]\n1. e4 e5 { Better ∓ slightly } 2. Nf3 *`;

function stats(arr) {
  const s = [...arr].sort((a, b) => a - b);
  return {
    median: Number(s[Math.floor(s.length / 2)].toFixed(2)),
    min: Number(s[0].toFixed(2)),
    max: Number(s[s.length - 1].toFixed(2)),
  };
}

// 1. Feature matrix
console.log("=== 1. FEATURE CORRECTNESS MATRIX ===");
const matrix = {};

try {
  const c = new ChessJs();
  c.loadPgn(STUDY_PGN);
  const hist = c.history();
  const comments = c.getComments();
  matrix["chess.js"] = {
    parses_study: true,
    mainline_plies: hist.length,
    preserves_variations: JSON.stringify(c.pgn()).includes("2... Nc6"),
    comment_count: comments.length,
    preserves_cal_arrow: comments.some((x) => x.comment.includes("[%cal")),
    parses_non_ascii_comment: (() => {
      try {
        const c2 = new ChessJs();
        c2.loadPgn(NON_ASCII_PGN);
        return true;
      } catch {
        return false;
      }
    })(),
  };
} catch (e) {
  matrix["chess.js"] = { error: String(e) };
}

try {
  const games = chessopsParsePgn(STUDY_PGN);
  const g = games[0];
  let varCount = 0;
  let commentCount = g.comments?.length ?? 0;
  let calFound = false;
  let nagFound = false;
  const walk = (node) => {
    for (const child of node.children) {
      if (node.children.length > 1) varCount++;
      if (child.data.comments) {
        commentCount += child.data.comments.length;
        if (child.data.comments.some((s) => s.includes("[%cal"))) calFound = true;
      }
      if (child.data.nags?.length) nagFound = true;
      walk(child);
    }
  };
  walk(g.moves);
  // Also count starting comments & verify legal move replay
  const pos = startingPosition(g.headers).unwrap();
  let mainlinePlies = 0;
  let node = g.moves;
  while (node.children.length > 0) {
    const m = parseSan(pos, node.children[0].data.san);
    if (!m) throw new Error("Illegal SAN: " + node.children[0].data.san);
    pos.play(m);
    mainlinePlies++;
    node = node.children[0];
  }
  matrix["chessops"] = {
    parses_study: true,
    mainline_plies: mainlinePlies,
    preserves_variations: varCount > 0,
    variation_branches: varCount,
    comment_count: commentCount,
    preserves_cal_arrow: calFound,
    preserves_nags: nagFound,
    parses_non_ascii_comment: (() => {
      try {
        return chessopsParsePgn(NON_ASCII_PGN).length === 1;
      } catch {
        return false;
      }
    })(),
  };
} catch (e) {
  matrix["chessops"] = { error: String(e) };
}

try {
  const p = new CmPgn(STUDY_PGN);
  const str = JSON.stringify(p.history.moves);
  matrix["cm-pgn"] = {
    parses_study: true,
    mainline_plies: p.history.moves.length,
    preserves_variations: str.includes("Nc6") && str.includes("Qf3"),
    preserves_cal_arrow: str.includes("[%cal"),
    parses_non_ascii_comment: (() => {
      try {
        new CmPgn(NON_ASCII_PGN);
        return true;
      } catch {
        return false;
      }
    })(),
  };
} catch (e) {
  matrix["cm-pgn"] = { error: String(e) };
}

try {
  const parsed = mliebeltParse(STUDY_PGN, { startRule: "game" });
  const str = JSON.stringify(parsed);
  matrix["@mliebelt/pgn-parser"] = {
    parses_study: true,
    mainline_plies: parsed.moves.length,
    preserves_variations: str.includes('"variations"') && str.includes("Nc6"),
    preserves_cal_arrow: str.includes("colorArrows") || str.includes("[%cal"),
    parses_non_ascii_comment: (() => {
      try {
        mliebeltParse(NON_ASCII_PGN, { startRule: "game" });
        return true;
      } catch {
        return false;
      }
    })(),
  };
} catch (e) {
  matrix["@mliebelt/pgn-parser"] = { error: String(e) };
}

console.log(JSON.stringify(matrix, null, 2));

// 2. Legal en-passant 4-field FEN canonicalization trap check!
console.log("\n=== 2. LEGAL EN PASSANT 4-FIELD FEN CHECK ===");
const epChessJs1 = new ChessJs();
epChessJs1.move("e4");
const epChessJs2 = new ChessJs();
epChessJs2.load("rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1");
const chessopsPos = startingPosition(new Map()).unwrap();
chessopsPos.play(parseSan(chessopsPos, "e4"));
console.log("chess.js after 1.e4 (no legal ep capture):", epChessJs1.fen());
console.log("chessops makeFen default (ep='legal'):     ", makeFen(chessopsPos.toSetup()));
console.log("chessops makeFen(ep='fen'):                ", makeFen(chessopsPos.toSetup(), { epd: false }));
console.log("NOTE: Position key must strip clocks AND use legal-only EP!");
const epPos2 = startingPosition(new Map()).unwrap();
for (const san of ["e4", "a6", "e5", "d5"]) epPos2.play(parseSan(epPos2, san));
console.log("chessops after 1.e4 a6 2.e5 d5 (legal ep): ", makeFen(epPos2.toSetup()));
console.log("chessops epd=true after 1.e4 a6 2.e5 d5:   ", makeFen(epPos2.toSetup(), { epd: true }));
const cj2 = new ChessJs();
for (const san of ["e4", "a6", "e5", "d5"]) cj2.move(san);
console.log("chess.js after 1.e4 a6 2.e5 d5:            ", cj2.fen());

// 3. Alternating 5-run parse speed benchmark (N=200 games per run)
console.log("\n=== 3. SPEED BENCHMARK (200x 40-ply Rapid game, 5 alternating runs) ===");
const N = 200;
const RUNS = 5;
const results = { "chess.js": [], chessops: [], "cm-pgn": [], "@mliebelt/pgn-parser": [] };

const tasks = [
  ["chess.js", () => {
    let checksum = 0;
    for (let i = 0; i < N; i++) {
      const c = new ChessJs();
      c.loadPgn(SIMPLE_GAME_PGN);
      checksum += c.history().length;
    }
    return checksum;
  }],
  ["chessops", () => {
    let checksum = 0;
    for (let i = 0; i < N; i++) {
      const g = chessopsParsePgn(SIMPLE_GAME_PGN)[0];
      const pos = startingPosition(g.headers).unwrap();
      let node = g.moves;
      while (node.children.length > 0) {
        const m = parseSan(pos, node.children[0].data.san);
        pos.play(m);
        checksum++;
        node = node.children[0];
      }
    }
    return checksum;
  }],
  ["cm-pgn", () => {
    let checksum = 0;
    for (let i = 0; i < N; i++) {
      const p = new CmPgn(SIMPLE_GAME_PGN);
      checksum += p.history.moves.length;
    }
    return checksum;
  }],
  ["@mliebelt/pgn-parser", () => {
    let checksum = 0;
    for (let i = 0; i < N; i++) {
      const p = mliebeltParse(SIMPLE_GAME_PGN, { startRule: "game" });
      checksum += p.moves.length;
    }
    return checksum;
  }],
];

// Warmup once each
for (const [, fn] of tasks) fn();

const checksums = {};
for (let r = 0; r < RUNS; r++) {
  for (const [name, fn] of tasks) {
    const t0 = performance.now();
    const cs = fn();
    const dt = performance.now() - t0;
    results[name].push(dt);
    checksums[name] = cs;
  }
}

for (const [name, times] of Object.entries(results)) {
  const s = stats(times);
  console.log(`${name.padEnd(22)} median=${s.median}ms  range=[${s.min}, ${s.max}]ms  (${(N / (s.median / 1000)).toFixed(0)} games/s)  checksum=${checksums[name]}`);
}

// 4. Minified bundle size (esbuild + gzip + brotli)
console.log("\n=== 4. BUNDLE SIZE (esbuild minify, tree-shaken) ===");
const entries = {
  "chess.js": `import { Chess } from "chess.js"; console.log(new Chess().fen());`,
  "chessops (pgn+san+fen)": `import { parsePgn, startingPosition } from "chessops/pgn"; import { parseSan } from "chessops/san"; import { makeFen } from "chessops/fen"; console.log(parsePgn, startingPosition, parseSan, makeFen);`,
  "cm-pgn": `import { Pgn } from "cm-pgn/src/Pgn.js"; console.log(new Pgn("1. e4 e5 *").history.moves.length);`,
  "@mliebelt/pgn-parser": `import { parse } from "@mliebelt/pgn-parser"; console.log(parse("1. e4 e5 *", { startRule: "game" }));`,
};
for (const [name, code] of Object.entries(entries)) {
  const out = await build({
    stdin: { contents: code, resolveDir: process.cwd(), loader: "js" },
    bundle: true,
    minify: true,
    format: "esm",
    write: false,
    platform: "browser",
  });
  const buf = out.outputFiles[0].contents;
  const gz = gzipSync(buf).length;
  const br = brotliCompressSync(buf).length;
  console.log(`${name.padEnd(24)} raw=${(buf.length / 1024).toFixed(1)} KiB  gzip=${(gz / 1024).toFixed(1)} KiB  br=${(br / 1024).toFixed(1)} KiB`);
}
