import { createApp } from "./app.js";
import { createNodeSqliteStore } from "./db.js";
import { parseEnv } from "./env.js";
import { createHttpLichessAdapter } from "./lichess.js";

export async function createDevHandler(args: {
  readonly port: number;
  readonly dbPath: string;
  readonly devAuthBypass: string;
}) {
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
