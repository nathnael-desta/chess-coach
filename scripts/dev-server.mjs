import { build } from "esbuild";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { pathToFileURL } from "node:url";

const PORT = Number(process.env.PORT ?? 8787);
const DIST_DIR = path.resolve(process.cwd(), "dist");
const DB_PATH = process.env.CHESS_COACH_DB ?? path.resolve(process.cwd(), ".local-dev.sqlite");
const API_OUT = path.resolve(process.cwd(), ".local-dev-api.mjs");

await build({
  entryPoints: ["src/worker/dev-entry.ts"],
  bundle: true,
  format: "esm",
  platform: "node",
  target: "node22",
  outfile: API_OUT,
  external: ["node:sqlite", "node:crypto", "better-auth"],
  logLevel: "warning",
});

const { createDevHandler } = await import(pathToFileURL(API_OUT).href);
const apiApp = await createDevHandler({
  port: PORT,
  dbPath: DB_PATH,
  devAuthBypass: process.env.DEV_AUTH_BYPASS ?? "true",
});

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".wasm": "application/wasm",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".json": "application/json",
};

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url ?? "/", `http://127.0.0.1:${PORT}`);
    if (url.pathname.startsWith("/api/")) {
      const chunks = [];
      for await (const c of req) chunks.push(c);
      const body =
        chunks.length > 0 && req.method !== "GET" && req.method !== "HEAD"
          ? Buffer.concat(chunks)
          : undefined;
      const headers = new Headers();
      for (const [k, v] of Object.entries(req.headers)) {
        if (Array.isArray(v)) for (const x of v) headers.append(k, x);
        else if (v !== undefined) headers.set(k, v);
      }
      const webReq = new Request(url, { method: req.method, headers, body });
      const webRes = await apiApp.fetch(webReq);
      res.statusCode = webRes.status;
      webRes.headers.forEach((v, k) => res.setHeader(k, v));
      res.end(Buffer.from(await webRes.arrayBuffer()));
      return;
    }

    let filePath = path.join(DIST_DIR, decodeURIComponent(url.pathname === "/" ? "index.html" : url.pathname));
    if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
      filePath = path.join(DIST_DIR, "index.html");
    }
    const ext = path.extname(filePath);
    res.setHeader("Content-Type", MIME[ext] ?? "application/octet-stream");
    fs.createReadStream(filePath).pipe(res);
  } catch (err) {
    res.statusCode = 500;
    res.end(JSON.stringify({ error: err instanceof Error ? err.message : "Server error" }));
  }
});

server.listen(PORT, "127.0.0.1", () => {
  console.log(`chess-coach ready at http://127.0.0.1:${PORT} (db: ${DB_PATH})`);
});
