import fs from "node:fs";
import path from "node:path";
import { createBloodMotifEngine, registerBloodMotifEngine } from "../domain/blood-motifs.js";
import { createApp } from "./app.js";
import { createNodeSqliteStore } from "./db.js";
import { parseEnv } from "./env.js";
import { createHttpLichessAdapter } from "./lichess.js";

function initDevBloodEngine(): void {
  try {
    const wasmPath = path.resolve(process.cwd(), "src/domain/blood_motifs_v3.wasm");
    const bytes = fs.readFileSync(wasmPath);
    const mod = new WebAssembly.Module(bytes);
    registerBloodMotifEngine(createBloodMotifEngine(mod));
  } catch {
    registerBloodMotifEngine(null);
  }
}

export async function createDevHandler(args: {
  readonly port: number;
  readonly dbPath: string;
  readonly devAuthBypass: string;
}) {
  initDevBloodEngine();
  const config = parseEnv({
    APP_ENV: "development",
    PUBLIC_APP_URL: `http://127.0.0.1:${args.port}`,
    DEV_AUTH_BYPASS: args.devAuthBypass,
  });
  const store = await createNodeSqliteStore(args.dbPath);
  return createApp({
    store,
    config,
    lichess: createHttpLichessAdapter(),
  });
}
