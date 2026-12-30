import fs from "node:fs";
import path from "node:path";

const root = process.cwd();
const srcDir = path.join(root, "node_modules/stockfish/bin");
const dstDir = path.join(root, "public/engine");
fs.mkdirSync(dstDir, { recursive: true });

for (const file of ["stockfish-19-lite-single.js", "stockfish-19-lite-single.wasm"]) {
  const src = path.join(srcDir, file);
  if (!fs.existsSync(src)) {
    throw new Error(`Missing ${src}. Run npm install first.`);
  }
  const size = fs.statSync(src).size;
  if (size > 25 * 1024 * 1024) {
    throw new Error(`${file} exceeds Cloudflare 25 MiB static asset cap (${size} bytes).`);
  }
  fs.copyFileSync(src, path.join(dstDir, file));
  console.log(`Copied ${file} (${(size / (1024 * 1024)).toFixed(2)} MiB) -> public/engine/`);
}
