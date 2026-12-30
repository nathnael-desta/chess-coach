import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const dryRun = process.argv.includes("--dry-run");
const createD1IfMissing = process.env.CREATE_D1_IF_MISSING !== "false";

const KEY_CHECK_LIST = [
  "CLOUDFLARE_API_TOKEN",
  "CLOUDFLARE_ACCOUNT_ID",
  "BETTER_AUTH_SECRET",
  "LICHESS_CLIENT_ID",
  "LICHESS_CLIENT_SECRET",
  "AI_GATEWAY_BASE_URL",
  "PUBLIC_APP_URL",
  "D1_DATABASE_ID",
  "CLOUDFLARE_D1_DATABASE_ID",
];

const WORKER_SECRET_KEYS = [
  "BETTER_AUTH_SECRET",
  "LICHESS_CLIENT_ID",
  "LICHESS_CLIENT_SECRET",
  "AI_GATEWAY_BASE_URL",
];

const PLACEHOLDER_DB_ID = "00000000-0000-0000-0000-000000000000";

function checkKeyPresence() {
  for (const key of KEY_CHECK_LIST) {
    console.log(`${process.env[key] ? "PRESENT" : "ABSENT "}: ${key}`);
  }
}

function resolveDatabaseId() {
  const fromEnv =
    process.env.D1_DATABASE_ID ||
    process.env.CLOUDFLARE_D1_DATABASE_ID ||
    process.env.CLOUDFLARE_D1_ID ||
    process.env.DATABASE_ID ||
    "";
  if (fromEnv && fromEnv !== PLACEHOLDER_DB_ID) {
    console.log("Using D1 database ID from Infisical/env.");
    return fromEnv;
  }

  const listRaw = execFileSync("npx", ["wrangler", "d1", "list", "--json"], {
    encoding: "utf8",
  });
  const list = JSON.parse(listRaw);
  const existing = list.find((db) => db.name === "chess-coach-db");
  if (existing?.uuid) {
    console.log("Found existing D1 database chess-coach-db.");
    return existing.uuid;
  }

  if (!createD1IfMissing) {
    throw new Error(
      "D1 database chess-coach-db not found and CREATE_D1_IF_MISSING=false.",
    );
  }

  execFileSync("npx", ["wrangler", "d1", "create", "chess-coach-db"], {
    stdio: "inherit",
  });
  const refreshed = JSON.parse(
    execFileSync("npx", ["wrangler", "d1", "list", "--json"], {
      encoding: "utf8",
    }),
  );
  const created = refreshed.find((db) => db.name === "chess-coach-db");
  if (!created?.uuid) {
    throw new Error("Created chess-coach-db but could not read its UUID.");
  }
  console.log("Created new D1 database chess-coach-db.");
  return created.uuid;
}

if (!process.env.CLOUDFLARE_API_TOKEN && process.env.cloudflare_api_token) {
  process.env.CLOUDFLARE_API_TOKEN = process.env.cloudflare_api_token;
}
if (!process.env.CLOUDFLARE_ACCOUNT_ID && process.env.cloudflare_account_id) {
  process.env.CLOUDFLARE_ACCOUNT_ID = process.env.cloudflare_account_id;
}
if (!process.env.CLOUDFLARE_D1_DATABASE_ID && process.env.cloudflare_d1_database_id) {
  process.env.CLOUDFLARE_D1_DATABASE_ID = process.env.cloudflare_d1_database_id;
}

checkKeyPresence();

const hasCfAuth = Boolean(
  process.env.CLOUDFLARE_API_TOKEN && process.env.CLOUDFLARE_ACCOUNT_ID,
);
if (!hasCfAuth) {
  const msg =
    "CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID must be set (via Infisical or env).";
  if (dryRun) {
    console.log(`[dry-run] ${msg}`);
    process.exit(0);
  }
  throw new Error(msg);
}

const root = process.cwd();
if (!dryRun && !fs.existsSync(path.join(root, "dist", "index.html"))) {
  console.log("dist/ not found — running npm run build first...");
  execFileSync("npm", ["run", "build"], { stdio: "inherit" });
}
const cfg = JSON.parse(fs.readFileSync(path.join(root, "wrangler.jsonc"), "utf8"));
const bulk = {};
for (const key of WORKER_SECRET_KEYS) {
  if (process.env[key]) bulk[key] = process.env[key];
}

if (dryRun) {
  console.log(
    `[dry-run] Would deploy Worker "${cfg.name}" with secret keys: ${
      Object.keys(bulk).join(", ") || "(none)"
    }`,
  );
  process.exit(0);
}

const dbId = resolveDatabaseId();
cfg.d1_databases[0].database_id = dbId;
cfg.vars = {
  ...cfg.vars,
  APP_ENV: "production",
  PUBLIC_APP_URL: process.env.PUBLIC_APP_URL || cfg.vars.PUBLIC_APP_URL,
  DEV_AUTH_BYPASS: "false",
};

const tmpCfg = path.join(root, `wrangler.deploy.${process.pid}.json`);
const tmpSecrets = path.join(root, `wrangler.secrets.${process.pid}.json`);

try {
  fs.writeFileSync(tmpCfg, JSON.stringify(cfg, null, 2));
  fs.writeFileSync(tmpSecrets, JSON.stringify(bulk));
  console.log(
    "Prepared Worker secret keys:",
    Object.keys(bulk).join(", ") || "(none)",
  );
  execFileSync("npx", ["wrangler", "deploy", "-c", tmpCfg], {
    stdio: "inherit",
  });
  if (Object.keys(bulk).length > 0) {
    execFileSync("npx", ["wrangler", "secret", "bulk", tmpSecrets, "-c", tmpCfg], {
      stdio: "inherit",
    });
  }
} finally {
  fs.rmSync(tmpCfg, { force: true });
  fs.rmSync(tmpSecrets, { force: true });
}
