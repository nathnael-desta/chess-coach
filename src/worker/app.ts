import { Hono } from "hono";
import { getCookie, setCookie, deleteCookie } from "hono/cookie";
import { z } from "zod";
import {
  asWhiteCp,
  parseRepertoirePgn,
  validateFen,
} from "../domain/chess-boundary.js";
import { findFirstDeviation, parseGamePlies, type RawLichessEval } from "../domain/deviation.js";
import { extractKeyMoments } from "../domain/facts.js";
import { computeGameScoreSummary, type GameDivision, type GameMetaBlob, type RawLichessPlayerAnalysis } from "../domain/lila-scoring.js";
import { assemblePacket, renderDeterministicNote } from "../domain/evidence.js";
import { activeMotifBackend, extractMotifsFast } from "../domain/blood-motifs.js";
import {
  accumulateLeaks,
  applyLiveGameFsrs,
  emptyLeakBuckets,
  inferRatingBand,
  scorePriority,
  type LeakBuckets,
} from "../domain/personalization.js";
import { buildGamebookChapterPgn } from "../domain/study-export.js";
import type {
  CoachingResult,
  Deviation,
  EngineAnalysis,
  EvidencePacket,
  HumanMoveStats,
  PositionKey,
  SanMove,
  StudyAnnotation,
} from "../domain/types.js";
import type { Card } from "ts-fsrs";
import {
  BYO_GOOGLE_MODELS,
  BYO_MODEL_CATALOG,
  generateGameDigest,
  generateGroundedCoaching,
  resolveWorkersAiModel,
  testGoogleApiKey,
  type GameDigestPayload,
} from "./ai.js";
import {
  createAuthForRequest,
  createPlayerSession,
  deleteSession,
  resolveSession,
  type PlayerSession,
} from "./auth.js";
import { ensureSchema } from "./db.js";
import type { AppConfig, KvLike, SqlStore, WorkersAiBinding } from "./env.js";
import { LICHESS_USER_AGENT, type LichessAdapter } from "./lichess.js";

const SESSION_COOKIE = "chess_coach_session";
const DIGEST_DSL_VERSION = "v2";

export interface AppDeps {
  readonly store: SqlStore;
  readonly config: AppConfig;
  readonly lichess: LichessAdapter;
  readonly ai?: WorkersAiBinding;
  readonly kv?: KvLike;
  readonly fetchImpl?: typeof fetch;
}

const DevLoginSchema = z.object({
  username: z.string().min(2).max(40).regex(/^[a-zA-Z0-9_-]+$/),
  canWriteStudy: z.boolean().default(true),
});

const ImportStudySchema = z.object({
  studyId: z.string().min(1).max(64),
  title: z.string().min(1).max(120).optional(),
  pgn: z.string().min(1).optional(),
});

const RawPlayerAnalysisSchema = z.object({
  accuracy: z.number().optional(),
  acpl: z.number().optional(),
  inaccuracy: z.number().optional(),
  mistake: z.number().optional(),
  blunder: z.number().optional(),
  phases: z
    .object({
      opening: z.number().optional(),
      middlegame: z.number().optional(),
      endgame: z.number().optional(),
    })
    .optional(),
});

const SyncGamesSchema = z.object({
  username: z.string().min(2).max(40).optional(),
  max: z.number().int().min(1).max(50).default(10),
  /** Client-supplied pre-parsed games for bulk 20+ imports to avoid Workers Free 10 ms CPU cap. */
  games: z
    .array(
      z.object({
        id: z.string().min(1).max(32),
        speed: z.string().default("rapid"),
        createdAt: z.number().default(() => Date.now()),
        pgn: z.string().min(1),
        playerColor: z.enum(["white", "black"]),
        playerRating: z.number().nullable().default(null),
        openingName: z.string().nullable().default(null),
        accuracy: z.number().nullable().default(null),
        analysis: z
          .array(
            z.object({
              eval: z.number().optional(),
              cp: z.number().optional(),
              mate: z.number().optional(),
              best: z.string().optional(),
              variation: z.string().optional(),
              judgment: z
                .object({
                  name: z.string().optional(),
                  comment: z.string().optional(),
                })
                .optional(),
            }),
          )
          .default([]),
        whiteAnalysis: RawPlayerAnalysisSchema.nullable().optional(),
        blackAnalysis: RawPlayerAnalysisSchema.nullable().optional(),
        division: z.object({ middle: z.number().optional(), end: z.number().optional() }).nullable().optional(),
        clocks: z.array(z.number()).optional(),
      }),
    )
    .optional(),
});

const EngineAnalysisSchema = z.object({
  pass: z.union([z.literal(1), z.literal(2)]),
  depth: z.number().int().min(1).max(40),
  fen: z.string().min(1),
  lines: z.array(
    z.object({
      id: z.string().min(1),
      pvSan: z.array(z.string()),
      score: z.discriminatedUnion("kind", [
        z.object({ kind: z.literal("cp"), whiteCp: z.number() }),
        z.object({
          kind: z.literal("mate"),
          mateIn: z.number().int().positive(),
          whiteSign: z.union([z.literal(1), z.literal(-1)]),
        }),
      ]),
    }),
  ),
  winPctLoss: z.number().min(0).max(100),
});

const CoachRequestSchema = z.object({
  gameId: z.string().min(1),
  question: z.string().max(400).nullable().default(null),
  byoGoogleApiKey: z.string().min(10).nullable().default(null),
  byoModel: z.enum(BYO_GOOGLE_MODELS).nullable().optional(),
});

const DigestRequestSchema = z.object({
  byoGoogleApiKey: z.string().min(10).nullable().optional(),
  byoModel: z.enum(BYO_GOOGLE_MODELS).nullable().optional(),
  forceRefresh: z.boolean().optional(),
});

const TestKeySchema = z.object({
  apiKey: z.string().min(10).max(200),
  model: z.enum(BYO_GOOGLE_MODELS).optional(),
});

const WritebackSchema = z.object({
  studyId: z.string().regex(/^[a-zA-Z0-9]{6,16}$/),
  gameId: z.string().min(1),
  dryRun: z.boolean().default(true),
  chapterName: z.string().min(1).max(80).optional(),
  mode: z.enum(["in_place", "import_new"]).default("in_place"),
  chapterId: z.string().min(1).max(32).optional(),
});

async function loadRepertoireMap(
  store: SqlStore,
  playerId: string,
): Promise<Map<PositionKey, StudyAnnotation>> {
  const rows = await store.all<{
    study_id: string;
    position_key: string;
    chapter_id: string;
    chapter_name: string;
    expected_san: string;
    notes_json: string;
    shapes_json: string;
    nags_json: string;
  }>(
    `SELECT study_id, position_key, chapter_id, chapter_name, expected_san, notes_json, shapes_json, nags_json
     FROM repertoire_nodes WHERE player_id = ?`,
    [playerId],
  );
  const map = new Map<PositionKey, StudyAnnotation>();
  for (const r of rows.results) {
    map.set(r.position_key as PositionKey, {
      studyId: r.study_id,
      chapterId: r.chapter_id,
      chapterName: r.chapter_name,
      expectedSan: r.expected_san as SanMove,
      notesVerbatim: JSON.parse(r.notes_json) as string[],
      shapes: JSON.parse(r.shapes_json) as string[],
      nags: JSON.parse(r.nags_json) as number[],
    });
  }
  return map;
}

export function createApp(deps: AppDeps) {
  let schemaReady: Promise<void> | null = null;
  const ready = () => {
    if (!schemaReady) schemaReady = ensureSchema(deps.store);
    return schemaReady;
  };

  type Variables = {
    player: PlayerSession | null;
    auth: ReturnType<typeof createAuthForRequest>;
  };

  const app = new Hono<{ Variables: Variables }>().basePath("/api");

  app.use("*", async (c, next) => {
    await ready();
    const auth = createAuthForRequest({ config: deps.config, kv: deps.kv });
    c.set("auth", auth);
    const cookieToken = getCookie(c, SESSION_COOKIE) ?? null;
    const headerToken = c.req.header("x-session-token") ?? null;
    const player = await resolveSession(deps.store, headerToken ?? cookieToken);
    c.set("player", player);
    await next();
  });

  app.get("/health", (c) =>
    c.json({
      ok: true,
      service: "chess-coach",
      env: deps.config.APP_ENV,
      aiDefault: deps.ai ? "cloudflare_workers_ai" : "deterministic_template",
      workersAiModel: resolveWorkersAiModel(deps.config.WORKERS_AI_MODEL),
      byoModelCatalog: BYO_MODEL_CATALOG,
      motifBackend: activeMotifBackend(),
      devAuthEnabled: deps.config.DEV_AUTH_BYPASS === "true" && deps.config.APP_ENV !== "production",
    }),
  );

  app.get("/auth/me", (c) => {
    const player = c.get("player");
    if (!player) return c.json({ signedIn: false as const, player: null });
    return c.json({
      signedIn: true as const,
      player: {
        id: player.playerId,
        lichessUsername: player.lichessUsername,
        canWriteStudy: player.canWriteStudy,
        zenMode: player.zenMode,
        inferredElo: player.zenMode ? null : player.inferredElo,
        hasInferredBand: player.inferredElo !== null,
      },
    });
  });

  app.post("/auth/dev-login", async (c) => {
    if (deps.config.DEV_AUTH_BYPASS !== "true" || deps.config.APP_ENV === "production") {
      return c.json({ error: "Dev login is disabled outside local development/testing." }, 403);
    }
    const parsed = DevLoginSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: "Invalid username payload" }, 400);
    const { token, session } = await createPlayerSession({
      store: deps.store,
      lichessUsername: parsed.data.username,
      accessToken: null,
      canWriteStudy: parsed.data.canWriteStudy,
    });
    setCookie(c, SESSION_COOKIE, token, {
      httpOnly: true,
      sameSite: "Lax",
      path: "/",
      maxAge: 60 * 60 * 24 * 30,
    });
    return c.json({
      ok: true,
      token,
      player: {
        id: session.playerId,
        lichessUsername: session.lichessUsername,
        canWriteStudy: session.canWriteStudy,
        zenMode: session.zenMode,
        inferredElo: session.inferredElo,
      },
    });
  });

  const OAUTH_COOKIE = "chess_coach_oauth";
  const isSecureApp = deps.config.PUBLIC_APP_URL.startsWith("https://");

  function toBase64Url(bytes: Uint8Array): string {
    let bin = "";
    for (const b of bytes) bin += String.fromCharCode(b);
    return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
  }

  function safeEqual(a: string, b: string): boolean {
    if (a.length !== b.length) return false;
    let diff = 0;
    for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
    return diff === 0;
  }

  app.get("/auth/lichess/start", async (c) => {
    const clientId = deps.config.LICHESS_CLIENT_ID;
    if (!clientId) {
      return c.json({ error: "Missing LICHESS_CLIENT_ID configuration." }, 500);
    }
    const wantWrite = c.req.query("write") === "1";
    const verifierBytes = new Uint8Array(32);
    crypto.getRandomValues(verifierBytes);
    const verifier = toBase64Url(verifierBytes);
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
    const challenge = toBase64Url(new Uint8Array(digest));

    const stateBytes = new Uint8Array(16);
    crypto.getRandomValues(stateBytes);
    const state = toBase64Url(stateBytes);

    setCookie(c, OAUTH_COOKIE, JSON.stringify({ state, verifier, canWriteStudy: wantWrite }), {
      httpOnly: true,
      sameSite: "Lax",
      secure: isSecureApp,
      path: "/",
      maxAge: 600,
    });

    const redirectUri = `${deps.config.PUBLIC_APP_URL.replace(/\/$/, "")}/api/auth/lichess/callback`;
    const scope = wantWrite ? "study:read study:write" : "study:read";
    const authUrl = new URL("https://lichess.org/oauth");
    authUrl.searchParams.set("response_type", "code");
    authUrl.searchParams.set("client_id", clientId);
    authUrl.searchParams.set("redirect_uri", redirectUri);
    authUrl.searchParams.set("scope", scope);
    authUrl.searchParams.set("code_challenge_method", "S256");
    authUrl.searchParams.set("code_challenge", challenge);
    authUrl.searchParams.set("state", state);

    return c.redirect(authUrl.toString(), 302);
  });

  app.get("/auth/lichess/callback", async (c) => {
    const rawCookie = getCookie(c, OAUTH_COOKIE);
    deleteCookie(c, OAUTH_COOKIE, { path: "/" });
    const oauthError = c.req.query("error");
    if (oauthError) {
      return c.redirect(`/?authError=${encodeURIComponent(oauthError)}`, 302);
    }
    const code = c.req.query("code");
    const state = c.req.query("state");
    if (!rawCookie || !code || !state) {
      return c.json({ error: "Missing OAuth callback parameters." }, 400);
    }
    let stored: { state: string; verifier: string; canWriteStudy: boolean };
    try {
      stored = JSON.parse(rawCookie) as { state: string; verifier: string; canWriteStudy: boolean };
    } catch {
      return c.json({ error: "Invalid OAuth session cookie." }, 400);
    }
    if (!stored.state || !stored.verifier || !safeEqual(state, stored.state)) {
      return c.json({ error: "Invalid OAuth state." }, 400);
    }

    const clientId = deps.config.LICHESS_CLIENT_ID;
    if (!clientId) return c.json({ error: "Missing LICHESS_CLIENT_ID configuration." }, 500);
    const fetcher = deps.fetchImpl ?? fetch;
    const redirectUri = `${deps.config.PUBLIC_APP_URL.replace(/\/$/, "")}/api/auth/lichess/callback`;

    const tokenRes = await fetcher("https://lichess.org/api/token", {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        "User-Agent": LICHESS_USER_AGENT,
      },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        code,
        code_verifier: stored.verifier,
        redirect_uri: redirectUri,
        client_id: clientId,
      }).toString(),
    });
    if (!tokenRes.ok) {
      return c.redirect("/?authError=token_exchange_failed", 302);
    }
    const tokenJson = (await tokenRes.json()) as { access_token?: string };
    if (!tokenJson.access_token) {
      return c.redirect("/?authError=missing_access_token", 302);
    }

    const acctRes = await fetcher("https://lichess.org/api/account", {
      headers: {
        Authorization: `Bearer ${tokenJson.access_token}`,
        "User-Agent": LICHESS_USER_AGENT,
      },
    });
    if (!acctRes.ok) {
      return c.redirect("/?authError=account_lookup_failed", 302);
    }
    const acct = (await acctRes.json()) as { username?: string };
    if (!acct.username) {
      return c.redirect("/?authError=missing_username", 302);
    }

    const { token } = await createPlayerSession({
      store: deps.store,
      lichessUsername: acct.username,
      accessToken: tokenJson.access_token,
      canWriteStudy: Boolean(stored.canWriteStudy),
    });
    setCookie(c, SESSION_COOKIE, token, {
      httpOnly: true,
      sameSite: "Lax",
      secure: isSecureApp,
      path: "/",
      maxAge: 60 * 60 * 24 * 30,
    });
    return c.redirect("/", 302);
  });

  app.post("/auth/logout", async (c) => {
    const token = c.req.header("x-session-token") ?? getCookie(c, SESSION_COOKIE);
    if (token) await deleteSession(deps.store, token);
    deleteCookie(c, SESSION_COOKIE, { path: "/" });
    return c.json({ ok: true });
  });

  app.patch("/settings", async (c) => {
    const player = c.get("player");
    if (!player) return c.json({ error: "Sign in required" }, 401);
    const parsed = z.object({ zenMode: z.boolean() }).safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: "Invalid settings" }, 400);
    await deps.store.run(`UPDATE players SET zen_mode = ? WHERE id = ?`, [
      parsed.data.zenMode ? 1 : 0,
      player.playerId,
    ]);
    return c.json({ ok: true, zenMode: parsed.data.zenMode });
  });

  app.get("/studies", async (c) => {
    const player = c.get("player");
    if (!player) return c.json({ error: "Sign in required" }, 401);
    const rows = await deps.store.all<{
      study_id: string;
      title: string;
      chapter_count: number;
      skipped_invalid: number;
      synced_at: number;
    }>(
      `SELECT study_id, title, chapter_count, skipped_invalid, synced_at
       FROM studies WHERE player_id = ? ORDER BY synced_at DESC`,
      [player.playerId],
    );
    return c.json({ studies: rows.results });
  });

  app.post("/studies/import", async (c) => {
    const player = c.get("player");
    if (!player) return c.json({ error: "Sign in required" }, 401);
    const parsed = ImportStudySchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: "Invalid study import payload" }, 400);

    let pgn = parsed.data.pgn;
    if (!pgn) {
      try {
        pgn = await deps.lichess.fetchStudyPgn(parsed.data.studyId, player.accessToken);
      } catch (err) {
        return c.json({ error: err instanceof Error ? err.message : "Failed to fetch Study" }, 502);
      }
    }

    const rep = parseRepertoirePgn(pgn, parsed.data.studyId);
    const now = Date.now();
    await deps.store.run(
      `DELETE FROM repertoire_nodes WHERE player_id = ? AND study_id = ?`,
      [player.playerId, parsed.data.studyId],
    );

    for (const [positionKey, ann] of rep.nodes.entries()) {
      await deps.store.run(
        `INSERT INTO repertoire_nodes
         (player_id, study_id, position_key, chapter_id, chapter_name, expected_san, notes_json, shapes_json, nags_json)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          player.playerId,
          parsed.data.studyId,
          positionKey,
          ann.chapterId,
          ann.chapterName,
          ann.expectedSan,
          JSON.stringify(ann.notesVerbatim),
          JSON.stringify(ann.shapes),
          JSON.stringify(ann.nags),
        ],
      );
    }

    const title = parsed.data.title ?? rep.chapters[0]?.chapterName ?? `Study ${parsed.data.studyId}`;
    await deps.store.run(
      `INSERT INTO studies (id, player_id, study_id, title, chapter_count, skipped_invalid, synced_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(player_id, study_id) DO UPDATE SET
         title = excluded.title,
         chapter_count = excluded.chapter_count,
         skipped_invalid = excluded.skipped_invalid,
         synced_at = excluded.synced_at`,
      [
        `${player.playerId}:${parsed.data.studyId}`,
        player.playerId,
        parsed.data.studyId,
        title,
        rep.chapters.length,
        rep.skippedInvalid,
        now,
      ],
    );

    return c.json({
      ok: true,
      studyId: parsed.data.studyId,
      title,
      chapterCount: rep.chapters.length,
      nodeCount: rep.nodes.size,
      skippedInvalid: rep.skippedInvalid,
    });
  });

  async function syncFetchedGames(
    player: PlayerSession,
    fetched: readonly {
      readonly id: string;
      readonly speed: string;
      readonly createdAt: number;
      readonly pgn: string;
      readonly playerColor: "white" | "black";
      readonly playerRating: number | null;
      readonly openingName: string | null;
      readonly accuracy: number | null;
      readonly analysis: readonly RawLichessEval[];
      readonly whiteAnalysis?: RawLichessPlayerAnalysis | null;
      readonly blackAnalysis?: RawLichessPlayerAnalysis | null;
      readonly division?: GameDivision | null;
      readonly clocks?: readonly number[];
    }[],
  ) {
    const repMap = await loadRepertoireMap(deps.store, player.playerId);
    const ratings: number[] = [];
    let syncedCount = 0;
    let fsrsRecorded = 0;

    for (const g of fetched) {
      if (g.playerRating) ratings.push(g.playerRating);
      const plies = parseGamePlies({ pgn: g.pgn, analysis: g.analysis, clocks: g.clocks });
      const deviation = findFirstDeviation({
        moves: plies,
        repertoire: repMap,
        playerColor: g.playerColor,
      });
      const meta: GameMetaBlob = {
        whiteAnalysis: g.whiteAnalysis ?? null,
        blackAnalysis: g.blackAnalysis ?? null,
        division: g.division ?? null,
        clocks: g.clocks ?? [],
      };

      await deps.store.run(
        `INSERT INTO games
         (id, player_id, lichess_game_id, player_color, player_rating, speed, played_at, pgn, analysis_json, opening_name, accuracy, deviation_json, meta_json)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(player_id, lichess_game_id) DO UPDATE SET
           analysis_json = excluded.analysis_json,
           accuracy = excluded.accuracy,
           deviation_json = excluded.deviation_json,
           meta_json = excluded.meta_json`,
        [
          `${player.playerId}:${g.id}`,
          player.playerId,
          g.id,
          g.playerColor,
          g.playerRating,
          g.speed,
          g.createdAt,
          g.pgn,
          JSON.stringify(g.analysis),
          g.openingName,
          g.accuracy,
          JSON.stringify(deviation),
          JSON.stringify(meta),
        ],
      );

      // Idempotent FSRS-6 auto-credit for remembered moves & player deviations.
      const now = new Date();
      for (const m of plies) {
        if (m.mover !== g.playerColor) continue;
        const ann = repMap.get(m.positionKey);
        if (!ann) continue;
        const seen = await deps.store.first<{ grade: string }>(
          `SELECT grade FROM game_review_events WHERE player_id = ? AND lichess_game_id = ? AND position_key = ?`,
          [player.playerId, g.id, m.positionKey],
        );
        if (seen) continue;
        const prevCardRow = await deps.store.first<{ card_json: string }>(
          `SELECT card_json FROM fsrs_reviews WHERE player_id = ? AND position_key = ?`,
          [player.playerId, m.positionKey],
        );
        const existingCard = prevCardRow ? (JSON.parse(prevCardRow.card_json) as Card) : null;
        const matchedExpected = m.san === ann.expectedSan;
        const update = applyLiveGameFsrs({
          existingCard,
          positionKey: m.positionKey,
          matchedExpected,
          now,
        });
        await deps.store.run(
          `INSERT INTO fsrs_reviews (player_id, position_key, card_json, last_game_id, updated_at)
           VALUES (?, ?, ?, ?, ?)
           ON CONFLICT(player_id, position_key) DO UPDATE SET
             card_json = excluded.card_json,
             last_game_id = excluded.last_game_id,
             updated_at = excluded.updated_at`,
          [player.playerId, m.positionKey, JSON.stringify(update.card), g.id, now.getTime()],
        );
        await deps.store.run(
          `INSERT INTO game_review_events (player_id, lichess_game_id, position_key, grade, recorded_at)
           VALUES (?, ?, ?, ?, ?)`,
          [player.playerId, g.id, m.positionKey, update.grade, now.getTime()],
        );
        fsrsRecorded++;
        if (!matchedExpected) break;
      }

      // Accumulate leak buckets for this game.
      const significant = plies
        .filter((m) => m.mover === g.playerColor && m.winPctLoss >= 10)
        .map((m) => ({
          ply: m.ply,
          winPctLoss: m.winPctLoss,
          motifs: extractMotifsFast(m.fenBefore),
        }));
      const buckets = accumulateLeaks(emptyLeakBuckets(), deviation, significant);
      const devPlyLoss =
        deviation.kind === "none" ? 0 : (plies[deviation.ply - 1]?.winPctLoss ?? 0);
      const priority = scorePriority({
        reachProb: deviation.kind === "none" ? 0 : 0.1,
        winPctLoss: devPlyLoss,
        timesFaced: 1,
      });
      await deps.store.run(
        `INSERT INTO leak_summaries (player_id, lichess_game_id, buckets_json, priority_score, updated_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(player_id, lichess_game_id) DO UPDATE SET
           buckets_json = excluded.buckets_json,
           priority_score = excluded.priority_score,
           updated_at = excluded.updated_at`,
        [player.playerId, g.id, JSON.stringify(buckets), priority, Date.now()],
      );

      // Build initial Layer 1 Evidence Packet if Deviation exists (no LLM needed).
      if (deviation.kind !== "none") {
        const targetPly = plies[deviation.ply - 1];
        if (targetPly) {
          const fallbackEngine: EngineAnalysis = {
            pass: 1,
            depth: 0,
            lines: [],
            winPctLoss: targetPly.winPctLoss,
          };
          const packet = assemblePacket({
            fen: targetPly.fenBefore,
            sideToMove: targetPly.mover,
            repertoireMatch: deviation.expected,
            deviation,
            engine: fallbackEngine,
            humanStats: { kind: "none" },
          });
          await deps.store.run(
            `INSERT INTO evidence_packets (player_id, lichess_game_id, packet_json, updated_at)
             VALUES (?, ?, ?, ?)
             ON CONFLICT(player_id, lichess_game_id) DO UPDATE SET
               packet_json = excluded.packet_json,
               updated_at = excluded.updated_at`,
            [player.playerId, g.id, JSON.stringify(packet), Date.now()],
          );
        }
      }
      syncedCount++;
    }

    const existingRatings = await deps.store.all<{ player_rating: number | null }>(
      `SELECT player_rating FROM games WHERE player_id = ? AND player_rating IS NOT NULL ORDER BY played_at DESC LIMIT 30`,
      [player.playerId],
    );
    const inferredElo = inferRatingBand(
      existingRatings.results.map((r) => r.player_rating ?? 0).concat(ratings),
    );
    if (inferredElo !== null) {
      await deps.store.run(`UPDATE players SET inferred_elo = ? WHERE id = ?`, [
        inferredElo,
        player.playerId,
      ]);
    }

    return { ok: true, syncedCount, fsrsRecorded, inferredElo: player.zenMode ? null : inferredElo };
  }

  app.get("/lichess/profile", async (c) => {
    const player = c.get("player");
    if (!player) return c.json({ error: "Sign in required" }, 401);
    const username = c.req.query("username")?.trim() || player.lichessUsername;
    try {
      const profile = await deps.lichess.fetchUserProfile(username, player.accessToken);
      const maskPerf = (p: typeof profile.perfs.rapid) =>
        p ? (player.zenMode ? { games: p.games, rating: null, prog: null } : p) : null;
      return c.json({
        username: profile.username,
        zenMode: player.zenMode,
        perfs: {
          rapid: maskPerf(profile.perfs.rapid),
          blitz: maskPerf(profile.perfs.blitz),
          bullet: maskPerf(profile.perfs.bullet),
          classical: maskPerf(profile.perfs.classical),
          puzzle: maskPerf(profile.perfs.puzzle),
        },
        counts: profile.counts,
      });
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : "Failed to load Lichess profile" }, 502);
    }
  });

  app.get("/lichess/activity", async (c) => {
    const player = c.get("player");
    if (!player) return c.json({ error: "Sign in required" }, 401);
    const username = c.req.query("username")?.trim() || player.lichessUsername;
    try {
      const days = await deps.lichess.fetchUserActivity(username, player.accessToken);
      const masked = days.map((d) => ({
        start: d.start,
        end: d.end,
        games: d.games.map((g) => ({
          perf: g.perf,
          win: g.win,
          loss: g.loss,
          draw: g.draw,
          rpBefore: player.zenMode ? null : g.rpBefore,
          rpAfter: player.zenMode ? null : g.rpAfter,
        })),
        puzzles: d.puzzles
          ? {
              win: d.puzzles.win,
              loss: d.puzzles.loss,
              rpAfter: player.zenMode ? null : d.puzzles.rpAfter,
            }
          : null,
        studiesCount: d.studiesCount,
      }));
      return c.json({ username, zenMode: player.zenMode, days: masked });
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : "Failed to load Lichess activity" }, 502);
    }
  });

  app.get("/lichess/studies", async (c) => {
    const player = c.get("player");
    if (!player) return c.json({ error: "Sign in required" }, 401);
    const username = c.req.query("username")?.trim() || player.lichessUsername;
    try {
      const list = await deps.lichess.fetchUserStudiesList(username, player.accessToken);
      const existing = await deps.store.all<{ study_id: string; chapter_count: number; synced_at: number }>(
        `SELECT study_id, chapter_count, synced_at FROM studies WHERE player_id = ?`,
        [player.playerId],
      );
      const importedMap = new Map(existing.results.map((r) => [r.study_id, r]));
      return c.json({
        username,
        studies: list.map((s) => {
          const hit = importedMap.get(s.id);
          return {
            ...s,
            imported: Boolean(hit),
            chapterCount: hit?.chapter_count ?? null,
            syncedAt: hit?.synced_at ?? null,
          };
        }),
      });
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : "Failed to list Lichess Studies" }, 502);
    }
  });

  app.get("/lichess/games", async (c) => {
    const player = c.get("player");
    if (!player) return c.json({ error: "Sign in required" }, 401);
    const username = c.req.query("username")?.trim() || player.lichessUsername;
    const perfType = c.req.query("perfType") || "all";
    const max = Math.min(40, Math.max(1, Number(c.req.query("max") ?? "20") || 20));
    try {
      const list = await deps.lichess.fetchUserGameSummaries({
        username,
        max,
        perfType,
        token: player.accessToken,
      });
      const existing = await deps.store.all<{ lichess_game_id: string }>(
        `SELECT lichess_game_id FROM games WHERE player_id = ?`,
        [player.playerId],
      );
      const syncedSet = new Set(existing.results.map((r) => r.lichess_game_id));
      return c.json({
        username,
        games: list.map((g) => ({
          ...g,
          playerRating: player.zenMode ? null : g.playerRating,
          opponentRating: player.zenMode ? null : g.opponentRating,
          synced: syncedSet.has(g.id),
        })),
      });
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : "Failed to load Lichess games" }, 502);
    }
  });

  app.post("/games/sync-selected", async (c) => {
    const player = c.get("player");
    if (!player) return c.json({ error: "Sign in required" }, 401);
    const parsed = z
      .object({
        gameIds: z.array(z.string().regex(/^[a-zA-Z0-9]{8,12}$/)).min(1).max(30),
        username: z.string().min(2).max(40).optional(),
      })
      .safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: "Select at least 1 valid game ID." }, 400);
    try {
      const fetched = await deps.lichess.fetchGamesByIds({
        ids: parsed.data.gameIds,
        username: parsed.data.username ?? player.lichessUsername,
        token: player.accessToken,
      });
      return c.json(await syncFetchedGames(player, fetched));
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : "Failed to sync selected games" }, 502);
    }
  });

  app.post("/games/sync", async (c) => {
    const player = c.get("player");
    if (!player) return c.json({ error: "Sign in required" }, 401);
    const parsed = SyncGamesSchema.safeParse(await c.req.json().catch(() => ({})));
    if (!parsed.success) return c.json({ error: "Invalid sync payload" }, 400);

    const fetched = parsed.data.games
      ? parsed.data.games
      : await deps.lichess.fetchUserGames({
          username: parsed.data.username ?? player.lichessUsername,
          max: parsed.data.max,
          token: player.accessToken,
        });

    return c.json(await syncFetchedGames(player, fetched));
  });

  app.get("/games", async (c) => {
    const player = c.get("player");
    if (!player) return c.json({ error: "Sign in required" }, 401);
    const rows = await deps.store.all<{
      lichess_game_id: string;
      player_color: string;
      player_rating: number | null;
      speed: string;
      played_at: number;
      opening_name: string | null;
      accuracy: number | null;
      deviation_json: string;
    }>(
      `SELECT lichess_game_id, player_color, player_rating, speed, played_at, opening_name, accuracy, deviation_json
       FROM games WHERE player_id = ? ORDER BY played_at DESC LIMIT 50`,
      [player.playerId],
    );
    return c.json({
      games: rows.results.map((g) => ({
        id: g.lichess_game_id,
        playerColor: g.player_color,
        playerRating: player.zenMode ? null : g.player_rating,
        speed: g.speed,
        playedAt: g.played_at,
        openingName: g.opening_name,
        accuracy: g.accuracy,
        deviation: JSON.parse(g.deviation_json) as Deviation,
      })),
    });
  });

  async function computeStudyRevision(playerId: string): Promise<string> {
    const row = await deps.store.first<{ max_sync: number | null; cnt: number }>(
      `SELECT MAX(synced_at) as max_sync, COUNT(*) as cnt FROM studies WHERE player_id = ?`,
      [playerId],
    );
    return `${row?.cnt ?? 0}:${row?.max_sync ?? 0}`;
  }

  function makeDigestCacheKey(args: {
    readonly model: string;
    readonly studyRev: string;
    readonly analysisLen: number;
  }): string {
    return `${DIGEST_DSL_VERSION}|${args.model}|s=${args.studyRev}|a=${args.analysisLen}`;
  }

  function parseGameMeta(raw: string | null | undefined): GameMetaBlob | null {
    if (!raw) return null;
    try {
      return JSON.parse(raw) as GameMetaBlob;
    } catch {
      return null;
    }
  }

  app.get("/games/:id", async (c) => {
    const player = c.get("player");
    if (!player) return c.json({ error: "Sign in required" }, 401);
    const gameId = c.req.param("id");
    const row = await deps.store.first<{
      lichess_game_id: string;
      player_color: string;
      player_rating: number | null;
      speed: string;
      played_at: number;
      pgn: string;
      analysis_json: string;
      opening_name: string | null;
      accuracy: number | null;
      deviation_json: string;
      meta_json: string | null;
    }>(
      `SELECT lichess_game_id, player_color, player_rating, speed, played_at, pgn, analysis_json, opening_name, accuracy, deviation_json, meta_json
       FROM games WHERE player_id = ? AND lichess_game_id = ?`,
      [player.playerId, gameId],
    );
    if (!row) return c.json({ error: "Game not found" }, 404);

    const packetRow = await deps.store.first<{ packet_json: string }>(
      `SELECT packet_json FROM evidence_packets WHERE player_id = ? AND lichess_game_id = ?`,
      [player.playerId, gameId],
    );
    const notesRows = await deps.store.all<{
      id: string;
      question: string | null;
      result_json: string;
      created_at: number;
    }>(
      `SELECT id, question, result_json, created_at FROM coaching_notes
       WHERE player_id = ? AND lichess_game_id = ? ORDER BY created_at ASC`,
      [player.playerId, gameId],
    );

    const rawAnalysis = JSON.parse(row.analysis_json) as RawLichessEval[];
    const meta = parseGameMeta(row.meta_json);
    const plies = parseGamePlies({ pgn: row.pgn, analysis: rawAnalysis, clocks: meta?.clocks });
    const deviation = JSON.parse(row.deviation_json) as Deviation;
    const playerColor = row.player_color === "black" ? "black" : "white";
    const scoreSummary = computeGameScoreSummary({ plies, meta });
    const keyMoments = extractKeyMoments({ plies, playerColor, deviation, maxMoments: 10 });
    const packet = packetRow ? (JSON.parse(packetRow.packet_json) as EvidencePacket) : null;

    const latestDigestRow = await deps.store.first<{ digest_json: string; cache_key: string; created_at: number }>(
      `SELECT digest_json, cache_key, created_at FROM game_digests
       WHERE player_id = ? AND lichess_game_id = ? ORDER BY created_at DESC LIMIT 1`,
      [player.playerId, gameId],
    );
    const studyRev = await computeStudyRevision(player.playerId);
    const isFreshCache =
      latestDigestRow && latestDigestRow.cache_key.includes(`|s=${studyRev}|a=${rawAnalysis.length}`);

    return c.json({
      game: {
        id: row.lichess_game_id,
        playerColor,
        playerRating: player.zenMode ? null : row.player_rating,
        speed: row.speed,
        playedAt: row.played_at,
        openingName: row.opening_name,
        accuracy: row.accuracy,
        hasLichessAnalysis: rawAnalysis.length > 0,
        deviation,
        pgn: row.pgn,
        plies,
      },
      scoreSummary,
      keyMoments,
      cachedDigest: isFreshCache ? (JSON.parse(latestDigestRow.digest_json) as GameDigestPayload) : null,
      evidencePacket: packet,
      deterministicNote: packet ? renderDeterministicNote(packet) : null,
      coachingNotes: notesRows.results.map((n) => ({
        id: n.id,
        question: n.question,
        result: JSON.parse(n.result_json) as CoachingResult,
        createdAt: n.created_at,
      })),
    });
  });

  app.post("/games/:id/digest", async (c) => {
    const player = c.get("player");
    if (!player) return c.json({ error: "Sign in required" }, 401);
    const gameId = c.req.param("id");
    const parsed = DigestRequestSchema.safeParse(await c.req.json().catch(() => ({})));
    if (!parsed.success) return c.json({ error: "Invalid digest request" }, 400);

    const row = await deps.store.first<{
      lichess_game_id: string;
      player_color: string;
      player_rating: number | null;
      speed: string;
      pgn: string;
      analysis_json: string;
      opening_name: string | null;
      deviation_json: string;
      meta_json: string | null;
    }>(
      `SELECT lichess_game_id, player_color, player_rating, speed, pgn, analysis_json, opening_name, deviation_json, meta_json
       FROM games WHERE player_id = ? AND lichess_game_id = ?`,
      [player.playerId, gameId],
    );
    if (!row) return c.json({ error: "Game not found" }, 404);

    const rawAnalysis = JSON.parse(row.analysis_json) as RawLichessEval[];
    const studyRev = await computeStudyRevision(player.playerId);
    const activeModel = parsed.data.byoGoogleApiKey
      ? parsed.data.byoModel ?? "gemma-4-31b-it"
      : resolveWorkersAiModel(deps.config.WORKERS_AI_MODEL);
    const cacheKey = makeDigestCacheKey({
      model: activeModel,
      studyRev,
      analysisLen: rawAnalysis.length,
    });

    if (!parsed.data.forceRefresh) {
      const hit = await deps.store.first<{ digest_json: string }>(
        `SELECT digest_json FROM game_digests WHERE player_id = ? AND lichess_game_id = ? AND cache_key = ?`,
        [player.playerId, gameId, cacheKey],
      );
      if (hit) {
        return c.json({
          cacheHit: true,
          digest: JSON.parse(hit.digest_json) as GameDigestPayload,
        });
      }
    }

    const meta = parseGameMeta(row.meta_json);
    const plies = parseGamePlies({ pgn: row.pgn, analysis: rawAnalysis, clocks: meta?.clocks });
    const deviation = JSON.parse(row.deviation_json) as Deviation;
    const playerColor = row.player_color === "black" ? "black" : "white";
    const scoreSummary = computeGameScoreSummary({ plies, meta });
    const keyMoments = extractKeyMoments({ plies, playerColor, deviation, maxMoments: 10 });

    const digest = await generateGameDigest({
      context: {
        speed: row.speed,
        playerColor,
        playerRating: player.zenMode ? null : row.player_rating,
        openingName: row.opening_name,
        scoreSummary,
        moments: keyMoments,
        explorerAvailable: false,
      },
      config: deps.config,
      ai: deps.ai,
      byoGoogleApiKey: parsed.data.byoGoogleApiKey ?? null,
      byoModel: parsed.data.byoModel ?? null,
      sessionAffinity: `chess-coach-digest-${DIGEST_DSL_VERSION}`,
      fetchImpl: deps.fetchImpl,
    });

    // Only cache real AI results or deterministic fallback with analysis present.
    if (digest.source !== "deterministic_template" || rawAnalysis.length > 0) {
      await deps.store.run(
        `INSERT INTO game_digests (player_id, lichess_game_id, cache_key, digest_json, model, source, neurons_est, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(player_id, lichess_game_id, cache_key) DO UPDATE SET
           digest_json = excluded.digest_json,
           model = excluded.model,
           source = excluded.source,
           neurons_est = excluded.neurons_est,
           created_at = excluded.created_at`,
        [
          player.playerId,
          gameId,
          cacheKey,
          JSON.stringify(digest),
          digest.model,
          digest.source,
          digest.estimatedNeurons,
          Date.now(),
        ],
      );
    }

    return c.json({ cacheHit: false, digest });
  });

  app.post("/ai/test-key", async (c) => {
    const player = c.get("player");
    if (!player) return c.json({ error: "Sign in required" }, 401);
    const parsed = TestKeySchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ ok: false, message: "Paste a valid Google AI Studio key first." }, 400);
    const result = await testGoogleApiKey({
      apiKey: parsed.data.apiKey,
      model: parsed.data.model ?? "gemma-4-31b-it",
      config: deps.config,
      fetchImpl: deps.fetchImpl,
    });
    return c.json(result, result.ok ? 200 : 400);
  });

  app.get("/tablebase", async (c) => {
    const player = c.get("player");
    if (!player) return c.json({ error: "Sign in required" }, 401);
    const rawFen = c.req.query("fen") ?? "";
    const validated = validateFen(rawFen);
    if (typeof validated !== "string") return c.json({ error: validated.error }, 400);
    const pieces = (validated.split(" ")[0] ?? "").match(/[pnbrqkPNBRQK]/g)?.length ?? 32;
    if (pieces > 7) return c.json({ available: false, reason: "More than 7 pieces" });

    try {
      const fetcher = deps.fetchImpl ?? fetch;
      const res = await fetcher(
        `https://tablebase.lichess.ovh/standard?fen=${encodeURIComponent(validated)}`,
        { headers: { "User-Agent": LICHESS_USER_AGENT } },
      );
      if (!res.ok) return c.json({ available: false, reason: `HTTP ${res.status}` });
      const data = (await res.json()) as {
        category?: string;
        dtz?: number | null;
        dtm?: number | null;
        moves?: { san?: string; uci?: string; category?: string; dtz?: number | null }[];
      };
      if (!data.category || data.category === "unknown") {
        return c.json({ available: false, reason: "Tablebase miss" });
      }
      // Invert opponent POV on returned moves so caller sees side-to-move POV!
      const invertCategory = (cat?: string): string => {
        switch (cat) {
          case "loss":
            return "win";
          case "win":
            return "loss";
          case "blessed-loss":
            return "cursed-win";
          case "cursed-win":
            return "blessed-loss";
          default:
            return cat ?? "unknown";
        }
      };
      return c.json({
        available: true,
        category: data.category,
        dtz: data.dtz ?? null,
        dtm: data.dtm ?? null,
        bestMoves: (data.moves ?? []).slice(0, 3).map((m) => ({
          san: m.san ?? null,
          uci: m.uci ?? null,
          category: invertCategory(m.category),
          dtz: m.dtz ?? null,
        })),
      });
    } catch {
      return c.json({ available: false, reason: "Tablebase unreachable" });
    }
  });

  app.post("/games/:id/evidence", async (c) => {
    const player = c.get("player");
    if (!player) return c.json({ error: "Sign in required" }, 401);
    const gameId = c.req.param("id");
    const parsed = EngineAnalysisSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: "Invalid engine analysis payload" }, 400);

    const validatedFen = validateFen(parsed.data.fen);
    if (typeof validatedFen !== "string") {
      return c.json({ error: validatedFen.error }, 400);
    }

    const gameRow = await deps.store.first<{ deviation_json: string; player_color: string }>(
      `SELECT deviation_json, player_color FROM games WHERE player_id = ? AND lichess_game_id = ?`,
      [player.playerId, gameId],
    );
    if (!gameRow) return c.json({ error: "Game not found" }, 404);

    const deviation = JSON.parse(gameRow.deviation_json) as Deviation;
    let humanStats: HumanMoveStats = { kind: "none" };
    if (player.accessToken) {
      const band = player.inferredElo ?? 1600;
      const bucket = Math.max(400, Math.min(2500, Math.round(band / 200) * 200));
      humanStats = await deps.lichess.fetchExplorerStats({
        fen: validatedFen,
        ratings: [bucket],
        speeds: ["rapid", "blitz", "classical"],
        token: player.accessToken,
      });
    }

    const packet = assemblePacket({
      fen: validatedFen,
      sideToMove: validatedFen.split(" ")[1] === "b" ? "black" : "white",
      repertoireMatch: deviation.kind === "none" ? null : deviation.expected,
      deviation,
      engine: {
        pass: parsed.data.pass,
        depth: parsed.data.depth,
        lines: parsed.data.lines.map((l) => ({
          id: l.id,
          pvSan: l.pvSan as SanMove[],
          score:
            l.score.kind === "cp"
              ? { kind: "cp" as const, whiteCp: asWhiteCp(l.score.whiteCp) }
              : l.score,
        })),
        winPctLoss: parsed.data.winPctLoss,
      },
      humanStats,
    });

    await deps.store.run(
      `INSERT INTO evidence_packets (player_id, lichess_game_id, packet_json, updated_at)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(player_id, lichess_game_id) DO UPDATE SET
         packet_json = excluded.packet_json,
         updated_at = excluded.updated_at`,
      [player.playerId, gameId, JSON.stringify(packet), Date.now()],
    );

    return c.json({
      ok: true,
      evidencePacket: packet,
      deterministicNote: renderDeterministicNote(packet),
    });
  });

  app.post("/coach", async (c) => {
    const player = c.get("player");
    if (!player) return c.json({ error: "Sign in required" }, 401);
    const parsed = CoachRequestSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: "Invalid coach request" }, 400);

    const packetRow = await deps.store.first<{ packet_json: string }>(
      `SELECT packet_json FROM evidence_packets WHERE player_id = ? AND lichess_game_id = ?`,
      [player.playerId, parsed.data.gameId],
    );
    if (!packetRow) return c.json({ error: "Evidence Packet not found; analyze or sync game first" }, 404);

    const packet = JSON.parse(packetRow.packet_json) as EvidencePacket;
    const result = await generateGroundedCoaching({
      packet,
      question: parsed.data.question,
      config: deps.config,
      ai: deps.ai,
      byoGoogleApiKey: parsed.data.byoGoogleApiKey,
      byoModel: parsed.data.byoModel ?? null,
      fetchImpl: deps.fetchImpl,
    });

    const id = crypto.randomUUID();
    await deps.store.run(
      `INSERT INTO coaching_notes (id, player_id, lichess_game_id, question, result_json, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [id, player.playerId, parsed.data.gameId, parsed.data.question, JSON.stringify(result), Date.now()],
    );

    return c.json({ id, result, evidencePacket: packet });
  });

  app.get("/leaks", async (c) => {
    const player = c.get("player");
    if (!player) return c.json({ error: "Sign in required" }, 401);
    const rows = await deps.store.all<{
      lichess_game_id: string;
      buckets_json: string;
      priority_score: number;
      opening_name: string | null;
    }>(
      `SELECT l.lichess_game_id, l.buckets_json, l.priority_score, g.opening_name
       FROM leak_summaries l
       LEFT JOIN games g ON g.player_id = l.player_id AND g.lichess_game_id = l.lichess_game_id
       WHERE l.player_id = ?
       ORDER BY l.priority_score DESC`,
      [player.playerId],
    );
    const totals = emptyLeakBuckets();
    const sum: Record<keyof LeakBuckets, number> = { ...totals };
    for (const r of rows.results) {
      const b = JSON.parse(r.buckets_json) as LeakBuckets;
      for (const k of Object.keys(sum) as (keyof LeakBuckets)[]) {
        sum[k] += b[k];
      }
    }
    const fsrsCount = await deps.store.first<{ c: number }>(
      `SELECT COUNT(*) as c FROM fsrs_reviews WHERE player_id = ?`,
      [player.playerId],
    );
    return c.json({
      inferredElo: player.zenMode ? null : player.inferredElo,
      zenMode: player.zenMode,
      totals: sum,
      fsrsCardsTracked: fsrsCount?.c ?? 0,
      topGames: rows.results.slice(0, 10).map((r) => ({
        gameId: r.lichess_game_id,
        openingName: r.opening_name,
        priorityScore: r.priority_score,
      })),
    });
  });

  app.post("/study/writeback", async (c) => {
    const player = c.get("player");
    if (!player) return c.json({ error: "Sign in required" }, 401);
    const parsed = WritebackSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: "Invalid write-back payload" }, 400);

    const gameRow = await deps.store.first<{ pgn: string; opening_name: string | null; analysis_json: string }>(
      `SELECT pgn, opening_name, analysis_json FROM games WHERE player_id = ? AND lichess_game_id = ?`,
      [player.playerId, parsed.data.gameId],
    );
    if (!gameRow) return c.json({ error: "Game not found" }, 404);

    const noteRow = await deps.store.first<{ result_json: string }>(
      `SELECT result_json FROM coaching_notes WHERE player_id = ? AND lichess_game_id = ? ORDER BY created_at DESC LIMIT 1`,
      [player.playerId, parsed.data.gameId],
    );
    const packetRow = await deps.store.first<{ packet_json: string }>(
      `SELECT packet_json FROM evidence_packets WHERE player_id = ? AND lichess_game_id = ?`,
      [player.playerId, parsed.data.gameId],
    );

    const plies = parseGamePlies({
      pgn: gameRow.pgn,
      analysis: JSON.parse(gameRow.analysis_json) as RawLichessEval[],
    });
    const packet = packetRow ? (JSON.parse(packetRow.packet_json) as EvidencePacket) : null;
    const noteText = noteRow
      ? (JSON.parse(noteRow.result_json) as CoachingResult).text
      : packet
        ? renderDeterministicNote(packet)
        : "Reviewed in Chess Coach";
    const devPly = packet && packet.deviation.kind !== "none" ? packet.deviation.ply : null;

    const pgn = buildGamebookChapterPgn({
      event: parsed.data.chapterName ?? `Coach: ${gameRow.opening_name ?? parsed.data.gameId}`,
      white: "White",
      black: "Black",
      moves: plies.map((m) => ({
        san: m.san,
        comment: devPly === m.ply ? noteText : undefined,
        shapes: devPly === m.ply && packet?.repertoireMatch ? packet.repertoireMatch.shapes : undefined,
        nags: devPly === m.ply && packet?.repertoireMatch ? packet.repertoireMatch.nags : undefined,
      })),
    });

    if (parsed.data.dryRun) {
      return c.json({ ok: true, dryRun: true, pgn, readOnlyCopyOnly: !player.canWriteStudy });
    }
    if (!player.canWriteStudy || !player.accessToken) {
      return c.json(
        {
          ok: false,
          error: "Read-only Lichess session (missing study:write). Copy the PGN instead.",
          pgn,
        },
        403,
      );
    }

    const slotRow = await deps.store.first<{ chapter_id: string }>(
      `SELECT chapter_id FROM writeback_slots WHERE player_id = ? AND study_id = ?`,
      [player.playerId, parsed.data.studyId],
    );
    const targetChapterId = parsed.data.chapterId ?? slotRow?.chapter_id;

    if (parsed.data.mode === "in_place" && targetChapterId) {
      const check = await deps.lichess.updateStudyChapterMoves({
        studyId: parsed.data.studyId,
        chapterId: targetChapterId,
        pgn,
        token: player.accessToken,
      });
      if (!check.ok) return c.json({ ok: false, error: check.error, chapterOverflow: check.chapterOverflow, pgn }, 502);
      await deps.store.run(
        `INSERT INTO writeback_slots (player_id, study_id, chapter_id, updated_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(player_id, study_id) DO UPDATE SET chapter_id = excluded.chapter_id, updated_at = excluded.updated_at`,
        [player.playerId, parsed.data.studyId, targetChapterId, Date.now()],
      );
      return c.json({ ok: true, dryRun: false, mode: "in_place", chapterId: targetChapterId, pgn });
    }

    const check = await deps.lichess.importStudyChapter({
      studyId: parsed.data.studyId,
      pgn,
      name: parsed.data.chapterName ?? `Coach ${parsed.data.gameId}`,
      token: player.accessToken,
    });
    if (!check.ok) return c.json({ ok: false, error: check.error, chapterOverflow: check.chapterOverflow, pgn }, 502);
    return c.json({ ok: true, dryRun: false, mode: "import_new", pgn });
  });

  return app;
}

export type AppType = ReturnType<typeof createApp>;
