import { betterAuth } from "better-auth";
import { genericOAuth } from "better-auth/plugins";
import type { AppConfig, KvLike, SqlStore } from "./env.js";

/**
 * Creates a Better Auth instance scoped to a single request.
 * Enforces D1 invariants: no interactive transactions, optional KV without
 * cookieCache (avoids better-auth#4203), and Lichess OAuth2 PKCE public client.
 */
export function createAuthForRequest(args: {
  readonly config: AppConfig;
  readonly kv?: KvLike;
}) {
  const { config, kv } = args;
  return betterAuth({
    secret: config.BETTER_AUTH_SECRET ?? "dev-only-insecure-secret-change-me",
    baseURL: config.PUBLIC_APP_URL,
    advanced: {
      disableCSRFCheck: config.APP_ENV === "test",
    },
    session: {
      cookieCache: kv ? { enabled: false } : { enabled: true, maxAge: 300 },
    },
    secondaryStorage: kv
      ? {
          get: async (key: string) => kv.get(key),
          set: async (key: string, value: string, ttl?: number) => {
            await kv.put(key, value, ttl ? { expirationTtl: ttl } : undefined);
          },
          delete: async (key: string) => kv.delete(key),
          getAndDelete: async (key: string) => {
            const val = await kv.get(key);
            if (val !== null) await kv.delete(key);
            return val;
          },
          increment: async (key: string, ttl?: number) => {
            const cur = Number((await kv.get(key)) ?? "0");
            const next = Number.isFinite(cur) ? cur + 1 : 1;
            await kv.put(key, String(next), ttl ? { expirationTtl: ttl } : undefined);
            return next;
          },
        }
      : undefined,
    plugins: [
      genericOAuth({
        config: [
          {
            providerId: "lichess",
            clientId: config.LICHESS_CLIENT_ID ?? "chess-coach-dev",
            clientSecret: config.LICHESS_CLIENT_SECRET,
            authorizationUrl: "https://lichess.org/oauth",
            tokenUrl: "https://lichess.org/api/token",
            userInfoUrl: "https://lichess.org/api/account",
            scopes: ["study:read", "study:write"],
            pkce: true,
          },
        ],
      }),
    ],
  });
}

export interface PlayerSession {
  readonly playerId: string;
  readonly lichessUsername: string;
  readonly accessToken: string | null;
  readonly canWriteStudy: boolean;
  readonly zenMode: boolean;
  readonly inferredElo: number | null;
}

export async function createPlayerSession(args: {
  readonly store: SqlStore;
  readonly lichessUsername: string;
  readonly accessToken: string | null;
  readonly canWriteStudy: boolean;
}): Promise<{ readonly token: string; readonly session: PlayerSession }> {
  const playerId = `player_${args.lichessUsername.toLowerCase().replace(/[^a-z0-9_-]/g, "")}`;
  const now = Date.now();
  await args.store.run(
    `INSERT INTO players (id, lichess_username, access_token, can_write_study, zen_mode, inferred_elo, created_at)
     VALUES (?, ?, ?, ?, 0, NULL, ?)
     ON CONFLICT(id) DO UPDATE SET
       access_token = COALESCE(excluded.access_token, players.access_token),
       can_write_study = excluded.can_write_study`,
    [playerId, args.lichessUsername, args.accessToken, args.canWriteStudy ? 1 : 0, now],
  );
  const token = crypto.randomUUID() + crypto.randomUUID();
  const expiresAt = now + 1000 * 60 * 60 * 24 * 30;
  await args.store.run(
    `INSERT INTO sessions (token, player_id, expires_at) VALUES (?, ?, ?)`,
    [token, playerId, expiresAt],
  );
  return {
    token,
    session: {
      playerId,
      lichessUsername: args.lichessUsername,
      accessToken: args.accessToken,
      canWriteStudy: args.canWriteStudy,
      zenMode: false,
      inferredElo: null,
    },
  };
}

export async function resolveSession(
  store: SqlStore,
  token: string | null,
): Promise<PlayerSession | null> {
  if (!token) return null;
  const row = await store.first<{
    id: string;
    lichess_username: string;
    access_token: string | null;
    can_write_study: number;
    zen_mode: number;
    inferred_elo: number | null;
    expires_at: number;
  }>(
    `SELECT p.id, p.lichess_username, p.access_token, p.can_write_study, p.zen_mode, p.inferred_elo, s.expires_at
     FROM sessions s
     JOIN players p ON p.id = s.player_id
     WHERE s.token = ?`,
    [token],
  );
  if (!row || row.expires_at < Date.now()) return null;
  return {
    playerId: row.id,
    lichessUsername: row.lichess_username,
    accessToken: row.access_token,
    canWriteStudy: row.can_write_study === 1,
    zenMode: row.zen_mode === 1,
    inferredElo: row.inferred_elo,
  };
}

export async function deleteSession(store: SqlStore, token: string): Promise<void> {
  await store.run(`DELETE FROM sessions WHERE token = ?`, [token]);
}
