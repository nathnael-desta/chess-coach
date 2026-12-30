import { createBloodMotifEngine, registerBloodMotifEngine } from "../domain/blood-motifs.js";
import bloodMotifsWasm from "../domain/blood_motifs_v3.wasm";
import { createApp } from "./app.js";
import { wrapD1 } from "./db.js";
import { parseEnv, type WorkerBindings } from "./env.js";
import { createHttpLichessAdapter } from "./lichess.js";

let bloodInitAttempted = false;
function ensureBloodEngine(): void {
  if (bloodInitAttempted) return;
  bloodInitAttempted = true;
  try {
    registerBloodMotifEngine(createBloodMotifEngine(bloodMotifsWasm));
  } catch {
    registerBloodMotifEngine(null);
  }
}

export default {
  async fetch(request: Request, env: WorkerBindings): Promise<Response> {
    ensureBloodEngine();
    if (!env.DB) {
      return new Response(JSON.stringify({ error: "Missing D1 binding DB" }), {
        status: 500,
        headers: { "Content-Type": "application/json" },
      });
    }
    const config = parseEnv({
      APP_ENV: env.APP_ENV,
      PUBLIC_APP_URL: env.PUBLIC_APP_URL,
      BETTER_AUTH_SECRET: env.BETTER_AUTH_SECRET,
      LICHESS_CLIENT_ID: env.LICHESS_CLIENT_ID,
      LICHESS_CLIENT_SECRET: env.LICHESS_CLIENT_SECRET,
      AI_GATEWAY_BASE_URL: env.AI_GATEWAY_BASE_URL,
      DEV_AUTH_BYPASS: env.DEV_AUTH_BYPASS,
    });
    const app = createApp({
      store: wrapD1(env.DB),
      config,
      lichess: createHttpLichessAdapter(),
      ai: env.AI,
      kv: env.SESSION_KV,
    });
    return app.fetch(request);
  },
};
