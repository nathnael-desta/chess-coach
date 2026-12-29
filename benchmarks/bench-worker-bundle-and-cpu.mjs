import { performance } from "node:perf_hooks";
import { gzipSync, brotliCompressSync } from "node:zlib";
import { build } from "esbuild";
import { parsePgn, startingPosition } from "chessops/pgn";
import { parseSan } from "chessops/san";
import { makeFen } from "chessops/fen";
import { fsrs, createEmptyCard, Rating } from "ts-fsrs";

// 1. Cloudflare Workers & Client Bundle Sizes (vs 64 MiB Worker uncompressed cap!)
console.log("=== 1. STACK BUNDLE SIZES (vs Cloudflare Workers Free 64 MiB uncompressed limit) ===");
const bundles = [
  {
    name: "Worker API (Hono + Zod + Drizzle + BetterAuth + chessops)",
    platform: "browser",
    conditions: ["workerd", "worker", "browser"],
    code: `
      import { Hono } from "hono";
      import { z } from "zod";
      import { drizzle } from "drizzle-orm/d1";
      import { betterAuth } from "better-auth";
      import { drizzleAdapter } from "better-auth/adapters/drizzle";
      import { genericOAuth } from "better-auth/plugins";
      import { parsePgn, startingPosition } from "chessops/pgn";
      import { parseSan } from "chessops/san";
      import { makeFen } from "chessops/fen";
      import { fsrs, createEmptyCard } from "ts-fsrs";
      const app = new Hono();
      app.get("/health", (c) => c.json({ ok: true }));
      export default { app, z, drizzle, betterAuth, drizzleAdapter, genericOAuth, parsePgn, startingPosition, parseSan, makeFen, fsrs, createEmptyCard };
    `,
  },
  {
    name: "Worker API (Hono + Zod + chessops ONLY — no BetterAuth)",
    platform: "browser",
    conditions: ["workerd", "worker", "browser"],
    code: `
      import { Hono } from "hono";
      import { z } from "zod";
      import { parsePgn, startingPosition } from "chessops/pgn";
      import { parseSan } from "chessops/san";
      import { makeFen } from "chessops/fen";
      import { fsrs, createEmptyCard } from "ts-fsrs";
      const app = new Hono();
      app.get("/health", (c) => c.json({ ok: true }));
      export default { app, z, parsePgn, startingPosition, parseSan, makeFen, fsrs, createEmptyCard };
    `,
  },
  {
    name: "Client SPA Core (React + TanStack Router + Query + chessops + ts-fsrs)",
    platform: "browser",
    conditions: ["browser"],
    code: `
      import React from "react";
      import { createRoot } from "react-dom/client";
      import { createRouter, createRoute, createRootRoute } from "@tanstack/react-router";
      import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
      import { parsePgn, startingPosition } from "chessops/pgn";
      import { parseSan } from "chessops/san";
      import { makeFen } from "chessops/fen";
      import { fsrs, createEmptyCard } from "ts-fsrs";
      export { React, createRoot, createRouter, createRoute, createRootRoute, QueryClient, QueryClientProvider, parsePgn, startingPosition, parseSan, makeFen, fsrs, createEmptyCard };
    `,
  },
];

for (const b of bundles) {
  try {
    const out = await build({
      stdin: { contents: b.code, resolveDir: process.cwd(), loader: "js" },
      bundle: true,
      minify: true,
      format: "esm",
      write: false,
      platform: b.platform,
      conditions: b.conditions,
      define: { "process.env.NODE_ENV": '"production"' },
      external: ["node:*", "cloudflare:*"],
      logLevel: "silent",
    });
    const buf = out.outputFiles[0].contents;
    const rawKB = buf.length / 1024;
    const gzKB = gzipSync(buf).length / 1024;
    const brKB = brotliCompressSync(buf).length / 1024;
    const pctLimit = ((buf.length / (64 * 1024 * 1024)) * 100).toFixed(2);
    console.log(`${b.name}\n  raw=${rawKB.toFixed(1)} KiB (${pctLimit}% of 64 MiB)  gzip=${gzKB.toFixed(1)} KiB  br=${brKB.toFixed(1)} KiB`);
  } catch (e) {
    console.log(`${b.name}\n  BUILD ERROR: ${e.message}`);
  }
}

// 2. Workers Free 10 ms CPU Budget Check
console.log("\n=== 2. CPU TIME vs CLOUDFLARE WORKERS FREE 10 ms LIMIT (median of 50 iterations) ===");

function median(arr) {
  const s = [...arr].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)];
}

// Build a 1,000-node synthetic repertoire DAG keyed by 4-field legal-EP FEN
const GAME_PGN = `1. e4 e5 2. Nf3 Nc6 3. Bb5 a6 4. Ba4 Nf6 5. O-O Be7 6. Re1 b5 7. Bb3 d6 8. c3 O-O 9. h3 Nb8 10. d4 Nbd7 11. Nbd2 Bb7 12. Bc2 Re8 13. Nf1 Bf8 14. Ng3 g6 15. Bg5 h6 16. Bd2 Bg7 17. Qc1 Kh7 18. Nh2 d5 19. dxe5 Nxe5 20. f4 Nc4 *`;
const posKey = (pos) => makeFen(pos.toSetup(), { epd: true });

const repMap = new Map();
{
  const g = parsePgn(GAME_PGN)[0];
  const pos = startingPosition(g.headers).unwrap();
  let node = g.moves;
  while (node.children.length > 0) {
    const key = posKey(pos);
    const san = node.children[0].data.san;
    repMap.set(key, { expectedSan: san, comment: "Mainline plan" });
    pos.play(parseSan(pos, san));
    node = node.children[0];
  }
  // Pad to 1,000 positions simulating a large repertoire
  for (let i = 0; repMap.size < 1000; i++) {
    repMap.set(`fake-epd-${i}`, { expectedSan: "e4", comment: "pad" });
  }
}

// Deviation walk benchmark (with deviation at ply 15)
const DEVIATION_PGN = `1. e4 e5 2. Nf3 Nc6 3. Bb5 a6 4. Ba4 Nf6 5. O-O Be7 6. Re1 b5 7. Bb3 d6 8. c3 O-O 9. h3 Nb8 10. d4 Nbd7 11. Nbd2 Bb7 12. Bc2 Re8 13. Nf1 Bf8 14. Ng3 c5 15. d5 g6 *`;
const walkTimes = [];
let foundPly = -1;
for (let i = 0; i < 50; i++) {
  const t0 = performance.now();
  const g = parsePgn(DEVIATION_PGN)[0];
  const pos = startingPosition(g.headers).unwrap();
  let node = g.moves;
  let ply = 0;
  let dev = null;
  while (node.children.length > 0) {
    const key = posKey(pos);
    const san = node.children[0].data.san;
    const entry = repMap.get(key);
    if (entry && entry.expectedSan !== san) {
      dev = { ply, key, played: san, expected: entry.expectedSan };
      break;
    }
    pos.play(parseSan(pos, san));
    node = node.children[0];
    ply++;
  }
  foundPly = dev?.ply ?? -1;
  walkTimes.push(performance.now() - t0);
}
console.log(`Deviation walk (1000-node Map + PGN parse): median=${median(walkTimes).toFixed(3)}ms  max=${Math.max(...walkTimes).toFixed(3)}ms  found_ply=${foundPly}`);

// FSRS-6 scheduling benchmark
const f = fsrs();
const card0 = createEmptyCard(new Date("2026-12-29T00:00:00Z"));
const fsrsTimes = [];
let nextDue = "";
for (let i = 0; i < 50; i++) {
  const t0 = performance.now();
  const res = f.repeat(card0, new Date("2026-12-29T00:00:00Z"));
  nextDue = res[Rating.Good].card.due.toISOString();
  fsrsTimes.push(performance.now() - t0);
}
console.log(`ts-fsrs single card repeat():               median=${median(fsrsTimes).toFixed(3)}ms  max=${Math.max(...fsrsTimes).toFixed(3)}ms  sample_due=${nextDue}`);

// Check ts-fsrs API version / Node 22 compatibility
console.log(`Node version running ts-fsrs cleanly:       ${process.version}`);
