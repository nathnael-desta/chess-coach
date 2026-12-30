#!/usr/bin/env node
/**
 * Builds public/data/eco-epd.json from CC0-1.0 lichess-org/chess-openings TSV files.
 * Maps canonical 4-field legal-EP EPD keys -> [eco, name].
 */
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { makeFen } from "chessops/fen";
import { parsePgn, startingPosition } from "chessops/pgn";
import { parseSan } from "chessops/san";

const ROOT = path.resolve(import.meta.dirname, "..");
const OUT_FILE = path.join(ROOT, "public/data/eco-epd.json");
const SRC_DIR = process.argv[2] ?? "/tmp";

const map = {};
let rows = 0;

for (const part of ["a", "b", "c", "d", "e"]) {
  const fp = path.join(SRC_DIR, `eco_${part}.tsv`);
  if (!fs.existsSync(fp)) {
    throw new Error(`Missing ${fp}. Download lichess-org/chess-openings a..e.tsv first.`);
  }
  const lines = fs.readFileSync(fp, "utf8").trim().split("\n").slice(1);
  for (const line of lines) {
    const [eco, name, pgn] = line.split("\t");
    if (!eco || !name || !pgn) continue;
    rows++;
    const parsed = parsePgn(pgn)[0];
    if (!parsed) continue;
    const start = startingPosition(parsed.headers);
    if (start.isErr) continue;
    const pos = start.value;
    let node = parsed.moves;
    while (node.children.length > 0) {
      const ch = node.children[0];
      const mv = parseSan(pos, ch.data.san);
      if (!mv) break;
      pos.play(mv);
      node = ch;
    }
    const epd = makeFen(pos.toSetup(), { epd: true });
    map[epd] = [eco, name];
  }
}

fs.mkdirSync(path.dirname(OUT_FILE), { recursive: true });
const json = JSON.stringify(map);
fs.writeFileSync(OUT_FILE, json);
const gz = zlib.gzipSync(json);
console.log(
  `Built ${OUT_FILE}: ${rows} TSV rows -> ${Object.keys(map).length} EPD keys ` +
    `(${(json.length / 1024).toFixed(1)} KiB raw, ${(gz.length / 1024).toFixed(1)} KiB gzip)`,
);
