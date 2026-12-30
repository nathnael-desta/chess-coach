import type { SqlResult, SqlStore, WorkerBindings } from "./env.js";

export const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS players (
  id TEXT PRIMARY KEY,
  lichess_username TEXT NOT NULL,
  access_token TEXT,
  can_write_study INTEGER NOT NULL DEFAULT 0,
  zen_mode INTEGER NOT NULL DEFAULT 0,
  inferred_elo INTEGER,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS sessions (
  token TEXT PRIMARY KEY,
  player_id TEXT NOT NULL REFERENCES players(id) ON DELETE CASCADE,
  expires_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS studies (
  id TEXT PRIMARY KEY,
  player_id TEXT NOT NULL REFERENCES players(id) ON DELETE CASCADE,
  study_id TEXT NOT NULL,
  title TEXT NOT NULL,
  chapter_count INTEGER NOT NULL DEFAULT 0,
  skipped_invalid INTEGER NOT NULL DEFAULT 0,
  synced_at INTEGER NOT NULL,
  UNIQUE(player_id, study_id)
);

CREATE TABLE IF NOT EXISTS repertoire_nodes (
  player_id TEXT NOT NULL REFERENCES players(id) ON DELETE CASCADE,
  study_id TEXT NOT NULL,
  position_key TEXT NOT NULL,
  chapter_id TEXT NOT NULL,
  chapter_name TEXT NOT NULL,
  expected_san TEXT NOT NULL,
  notes_json TEXT NOT NULL,
  shapes_json TEXT NOT NULL,
  nags_json TEXT NOT NULL,
  PRIMARY KEY (player_id, study_id, position_key)
);

CREATE TABLE IF NOT EXISTS games (
  id TEXT PRIMARY KEY,
  player_id TEXT NOT NULL REFERENCES players(id) ON DELETE CASCADE,
  lichess_game_id TEXT NOT NULL,
  player_color TEXT NOT NULL,
  player_rating INTEGER,
  speed TEXT NOT NULL,
  played_at INTEGER NOT NULL,
  pgn TEXT NOT NULL,
  analysis_json TEXT NOT NULL,
  opening_name TEXT,
  accuracy REAL,
  deviation_json TEXT NOT NULL,
  meta_json TEXT,
  UNIQUE(player_id, lichess_game_id)
);

CREATE TABLE IF NOT EXISTS game_digests (
  player_id TEXT NOT NULL REFERENCES players(id) ON DELETE CASCADE,
  lichess_game_id TEXT NOT NULL,
  cache_key TEXT NOT NULL,
  digest_json TEXT NOT NULL,
  model TEXT NOT NULL,
  source TEXT NOT NULL,
  neurons_est REAL NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (player_id, lichess_game_id, cache_key)
);

CREATE TABLE IF NOT EXISTS evidence_packets (
  player_id TEXT NOT NULL REFERENCES players(id) ON DELETE CASCADE,
  lichess_game_id TEXT NOT NULL,
  packet_json TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (player_id, lichess_game_id)
);

CREATE TABLE IF NOT EXISTS fsrs_reviews (
  player_id TEXT NOT NULL REFERENCES players(id) ON DELETE CASCADE,
  position_key TEXT NOT NULL,
  card_json TEXT NOT NULL,
  last_game_id TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (player_id, position_key)
);

CREATE TABLE IF NOT EXISTS game_review_events (
  player_id TEXT NOT NULL REFERENCES players(id) ON DELETE CASCADE,
  lichess_game_id TEXT NOT NULL,
  position_key TEXT NOT NULL,
  grade TEXT NOT NULL,
  recorded_at INTEGER NOT NULL,
  PRIMARY KEY (player_id, lichess_game_id, position_key)
);

CREATE TABLE IF NOT EXISTS coaching_notes (
  id TEXT PRIMARY KEY,
  player_id TEXT NOT NULL REFERENCES players(id) ON DELETE CASCADE,
  lichess_game_id TEXT NOT NULL,
  question TEXT,
  result_json TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS leak_summaries (
  player_id TEXT NOT NULL REFERENCES players(id) ON DELETE CASCADE,
  lichess_game_id TEXT NOT NULL,
  buckets_json TEXT NOT NULL,
  priority_score REAL NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (player_id, lichess_game_id)
);

CREATE TABLE IF NOT EXISTS writeback_slots (
  player_id TEXT NOT NULL REFERENCES players(id) ON DELETE CASCADE,
  study_id TEXT NOT NULL,
  chapter_id TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (player_id, study_id)
);

CREATE INDEX IF NOT EXISTS idx_games_player_played ON games(player_id, played_at DESC);
CREATE INDEX IF NOT EXISTS idx_notes_player_game ON coaching_notes(player_id, lichess_game_id, created_at);
CREATE INDEX IF NOT EXISTS idx_digests_player_game ON game_digests(player_id, lichess_game_id);
CREATE INDEX IF NOT EXISTS idx_leaks_player_prio ON leak_summaries(player_id, priority_score DESC);
`;

export function wrapD1(db: NonNullable<WorkerBindings["DB"]>): SqlStore {
  return {
    async exec(sql: string) {
      await db.exec(sql);
    },
    async all<T = Record<string, unknown>>(sql: string, params: readonly unknown[] = []): Promise<SqlResult<T>> {
      return db.prepare(sql).bind(...params).all<T>();
    },
    async first<T = Record<string, unknown>>(sql: string, params: readonly unknown[] = []): Promise<T | null> {
      return db.prepare(sql).bind(...params).first<T>();
    },
    async run(sql: string, params: readonly unknown[] = []) {
      await db.prepare(sql).bind(...params).run();
    },
  };
}

export async function ensureSchema(store: SqlStore): Promise<void> {
  const statements = SCHEMA_SQL.split(";")
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
  for (const stmt of statements) {
    await store.run(stmt);
  }
  const cols = await store.all<{ name: string }>(`PRAGMA table_info(games)`);
  if (!cols.results.some((c) => c.name === "meta_json")) {
    await store.run(`ALTER TABLE games ADD COLUMN meta_json TEXT`);
  }
}

export function createNodeSqliteStore(dbPath = ":memory:"): Promise<SqlStore> {
  return import("node:sqlite").then(({ DatabaseSync }) => {
    const db = new DatabaseSync(dbPath);
    db.exec("PRAGMA foreign_keys = ON;");
    return {
      async exec(sql: string) {
        db.exec(sql);
      },
      async all<T = Record<string, unknown>>(sql: string, params: readonly unknown[] = []): Promise<SqlResult<T>> {
        const stmt = db.prepare(sql);
        const rows = stmt.all(...(params as (string | number | bigint | Uint8Array | null)[])) as T[];
        return { results: rows };
      },
      async first<T = Record<string, unknown>>(sql: string, params: readonly unknown[] = []): Promise<T | null> {
        const stmt = db.prepare(sql);
        const row = stmt.get(...(params as (string | number | bigint | Uint8Array | null)[])) as T | undefined;
        return row ?? null;
      },
      async run(sql: string, params: readonly unknown[] = []) {
        const stmt = db.prepare(sql);
        stmt.run(...(params as (string | number | bigint | Uint8Array | null)[]));
      },
    } satisfies SqlStore;
  });
}
