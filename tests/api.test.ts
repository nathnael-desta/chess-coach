import { describe, expect, it } from "vitest";
import { createApp } from "../src/worker/app.js";
import { createNodeSqliteStore } from "../src/worker/db.js";
import { parseEnv } from "../src/worker/env.js";
import type { LichessAdapter } from "../src/worker/lichess.js";

function makeFakeLichess(overrides?: Partial<LichessAdapter>): LichessAdapter {
  return {
    async fetchStudyPgn() {
      return `[ChapterId "c1"]\n[ChapterName "Polish"]\n1. b4 g6 2. Bb2 Nf6 3. e3 Bg7 4. c4 { Clamp d5 } O-O *`;
    },
    async fetchUserProfile(username) {
      return {
        username,
        perfs: {
          rapid: { games: 120, rating: 1515, prog: 12 },
          blitz: { games: 80, rating: 1440, prog: -5 },
          bullet: null,
          classical: null,
          puzzle: { games: 300, rating: 1710, prog: 8 },
        },
        counts: { all: 200, win: 102, loss: 88, draw: 10 },
      };
    },
    async fetchUserActivity() {
      return [
        {
          start: 1700000000000,
          end: 1700086400000,
          games: [{ perf: "rapid", win: 2, loss: 1, draw: 0, rpBefore: 1503, rpAfter: 1515 }],
          puzzles: { win: 5, loss: 2, rpAfter: 1710 },
          studiesCount: 1,
        },
      ];
    },
    async fetchUserStudiesList() {
      return [
        { id: "studyAB1", name: "Polish Opening Repertoire", createdAt: 1700000000000, updatedAt: 1700086400000 },
        { id: "studyCD2", name: "QGD Solid Lines", createdAt: 1699000000000, updatedAt: 1700050000000 },
      ];
    },
    async fetchUserGameSummaries() {
      return [
        {
          id: "gm123456",
          speed: "rapid",
          perf: "rapid",
          rated: true,
          createdAt: 1700000000000,
          playerColor: "white",
          playerRating: 1510,
          opponentName: "rival1500",
          opponentRating: 1495,
          result: "win",
          openingName: "Polish Opening",
          accuracy: 82.5,
          hasAnalysis: true,
        },
      ];
    },
    async fetchGamesByIds() {
      return [
        {
          id: "gm123456",
          speed: "rapid",
          createdAt: 1700000000000,
          playerColor: "white",
          playerRating: 1510,
          openingName: "Polish Opening",
          accuracy: 82.5,
          pgn: `[Event "Rapid"]\n1. b4 g6 2. Bb2 Nf6 3. e3 Bg7 4. Nf3 O-O *`,
          analysis: [{ eval: 5 }, { eval: 10 }, { eval: 15 }, { eval: 10 }, { eval: 8 }, { eval: 5 }, { eval: -30 }, { eval: 0 }],
        },
      ];
    },
    async fetchUserGames() {
      return [
        {
          id: "gm1",
          speed: "rapid",
          createdAt: 1700000000000,
          playerColor: "white",
          playerRating: 1510,
          openingName: "Polish Opening",
          accuracy: 82.5,
          pgn: `[Event "Rapid"]\n1. b4 g6 2. Bb2 Nf6 3. e3 Bg7 4. Nf3 O-O *`,
          analysis: [{ eval: 5 }, { eval: 10 }, { eval: 15 }, { eval: 10 }, { eval: 8 }, { eval: 5 }, { eval: -30 }, { eval: 0 }],
        },
      ];
    },
    async fetchExplorerStats() {
      return { kind: "none" };
    },
    async updateStudyChapterMoves() {
      return { ok: true, error: null, chapterOverflow: false };
    },
    async importStudyChapter() {
      return { ok: false, error: "You cannot have more than 64 chapters", chapterOverflow: true };
    },
    ...overrides,
  };
}

async function setup(opts?: {
  appEnv?: "development" | "test" | "production";
  devBypass?: "true" | "false";
  aiResponse?: string;
  lichess?: Partial<LichessAdapter>;
  fetchImpl?: typeof fetch;
}) {
  const store = await createNodeSqliteStore(":memory:");
  const config = parseEnv({
    APP_ENV: opts?.appEnv ?? "test",
    PUBLIC_APP_URL: "http://127.0.0.1:8787",
    BETTER_AUTH_SECRET: "test-secret-0123456789abcdef",
    LICHESS_CLIENT_ID: "test-client",
    DEV_AUTH_BYPASS: opts?.devBypass ?? "true",
  });
  const aiCalls: string[] = [];
  const app = createApp({
    store,
    config,
    lichess: makeFakeLichess(opts?.lichess),
    ai: opts?.aiResponse
      ? {
          async run(model) {
            aiCalls.push(model);
            return { response: opts.aiResponse };
          },
        }
      : undefined,
    fetchImpl: opts?.fetchImpl,
  });
  return { app, aiCalls };
}

describe("Hono API seam (real SQLite)", () => {
  it("refuses DEV_AUTH_BYPASS=true in production env", () => {
    expect(() =>
      parseEnv({
        APP_ENV: "production",
        BETTER_AUTH_SECRET: "0123456789abcdef0123456789abcdef",
        LICHESS_CLIENT_ID: "prod-client",
        DEV_AUTH_BYPASS: "true",
      }),
    ).toThrow(/forbidden in production/i);
  });

  it("isolates sessions, imports Study, syncs Games idempotently without double FSRS credit", async () => {
    const { app } = await setup();

    const aliceLogin = await app.request("/api/auth/dev-login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: "alice", canWriteStudy: true }),
    });
    const { token: aliceToken } = (await aliceLogin.json()) as { token: string };

    const bobLogin = await app.request("/api/auth/dev-login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: "bob", canWriteStudy: false }),
    });
    const { token: bobToken } = (await bobLogin.json()) as { token: string };

    const imp = await app.request("/api/studies/import", {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-session-token": aliceToken },
      body: JSON.stringify({ studyId: "study123" }),
    });
    expect(imp.status).toBe(200);
    expect(((await imp.json()) as { nodeCount: number }).nodeCount).toBeGreaterThan(3);

    const sync1 = (await (
      await app.request("/api/games/sync", {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-session-token": aliceToken },
        body: JSON.stringify({ max: 1 }),
      })
    ).json()) as { fsrsRecorded: number; inferredElo: number };
    expect(sync1.fsrsRecorded).toBeGreaterThan(0);
    expect(sync1.inferredElo).toBe(1510);

    const sync2 = (await (
      await app.request("/api/games/sync", {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-session-token": aliceToken },
        body: JSON.stringify({ max: 1 }),
      })
    ).json()) as { fsrsRecorded: number };
    expect(sync2.fsrsRecorded).toBe(0);

    // Bob cannot see Alice's game or study.
    const bobGames = (await (
      await app.request("/api/games", { headers: { "x-session-token": bobToken } })
    ).json()) as { games: unknown[] };
    expect(bobGames.games).toHaveLength(0);

    // Resyncing study refreshes theory without wiping Alice's FSRS card count.
    await app.request("/api/studies/import", {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-session-token": aliceToken },
      body: JSON.stringify({ studyId: "study123" }),
    });
    const leaks = (await (
      await app.request("/api/leaks", { headers: { "x-session-token": aliceToken } })
    ).json()) as { fsrsCardsTracked: number };
    expect(leaks.fsrsCardsTracked).toBe(sync1.fsrsRecorded);
  });

  it("defaults to Workers AI, blocks poisoned replies, and falls back to deterministic template", async () => {
    const poisonedReply = JSON.stringify({
      text: "Play Qh5 to force mate immediately!",
      claims: {
        citedMoves: ["Qh5"],
        citedSquares: [],
        evalVerdict: "winning",
        tacticClaims: [{ description: "Immediate mate", backing: { kind: "unbacked" } }],
      },
    });
    const { app, aiCalls } = await setup({ aiResponse: poisonedReply });

    const { token } = (await (
      await app.request("/api/auth/dev-login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username: "carol", canWriteStudy: false }),
      })
    ).json()) as { token: string };

    await app.request("/api/studies/import", {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-session-token": token },
      body: JSON.stringify({ studyId: "study123" }),
    });
    await app.request("/api/games/sync", {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-session-token": token },
      body: JSON.stringify({ max: 1 }),
    });

    const coachRes = (await (
      await app.request("/api/coach", {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-session-token": token },
        body: JSON.stringify({ gameId: "gm1", question: "What should I play?" }),
      })
    ).json()) as { result: { kind: string; text: string; verdict: { source: string } } };

    expect(aiCalls).toHaveLength(1);
    expect(coachRes.result.kind).toBe("fallback");
    expect(coachRes.result.text).toContain("Player Deviation");
    expect(coachRes.result.verdict.source).toBe("cloudflare_workers_ai");
  });

  it("supports dry-run write-back and enforces read-only fallback when study:write is missing", async () => {
    const { app } = await setup();
    const { token } = (await (
      await app.request("/api/auth/dev-login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username: "dave", canWriteStudy: false }),
      })
    ).json()) as { token: string };

    await app.request("/api/games/sync", {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-session-token": token },
      body: JSON.stringify({ max: 1 }),
    });

    const dry = (await (
      await app.request("/api/study/writeback", {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-session-token": token },
        body: JSON.stringify({ studyId: "abc12345", gameId: "gm1", dryRun: true }),
      })
    ).json()) as { ok: boolean; readOnlyCopyOnly: boolean; pgn: string };
    expect(dry.ok).toBe(true);
    expect(dry.readOnlyCopyOnly).toBe(true);
    expect(dry.pgn).toContain("1. b4");

    const liveWrite = await app.request("/api/study/writeback", {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-session-token": token },
      body: JSON.stringify({ studyId: "abc12345", gameId: "gm1", dryRun: false }),
    });
    expect(liveWrite.status).toBe(403);
  });

  it("browses Lichess profile, activity, studies, and games with selective sync and Zen Mode masking", async () => {
    const { app } = await setup();
    const { token } = (await (
      await app.request("/api/auth/dev-login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username: "eve", canWriteStudy: true }),
      })
    ).json()) as { token: string };
    const hdr = { "Content-Type": "application/json", "x-session-token": token };

    const profBefore = (await (await app.request("/api/lichess/profile", { headers: hdr })).json()) as {
      perfs: { rapid: { rating: number | null } };
    };
    expect(profBefore.perfs.rapid.rating).toBe(1515);

    await app.request("/api/settings", { method: "PATCH", headers: hdr, body: JSON.stringify({ zenMode: true }) });
    const profZen = (await (await app.request("/api/lichess/profile", { headers: hdr })).json()) as {
      zenMode: boolean;
      perfs: { rapid: { rating: number | null } };
    };
    expect(profZen.zenMode).toBe(true);
    expect(profZen.perfs.rapid.rating).toBeNull();

    const actZen = (await (await app.request("/api/lichess/activity", { headers: hdr })).json()) as {
      days: { games: { rpAfter: number | null }[] }[];
    };
    expect(actZen.days[0]?.games[0]?.rpAfter).toBeNull();

    const studiesBefore = (await (await app.request("/api/lichess/studies", { headers: hdr })).json()) as {
      studies: { id: string; imported: boolean }[];
    };
    expect(studiesBefore.studies[0]?.imported).toBe(false);
    await app.request("/api/studies/import", {
      method: "POST",
      headers: hdr,
      body: JSON.stringify({ studyId: "studyAB1", title: "Polish Opening Repertoire" }),
    });
    const studiesAfter = (await (await app.request("/api/lichess/studies", { headers: hdr })).json()) as {
      studies: { id: string; imported: boolean }[];
    };
    expect(studiesAfter.studies.find((s) => s.id === "studyAB1")?.imported).toBe(true);

    const gamesBefore = (await (await app.request("/api/lichess/games?perfType=rapid", { headers: hdr })).json()) as {
      games: { id: string; synced: boolean }[];
    };
    expect(gamesBefore.games[0]?.synced).toBe(false);
    const syncSel = await app.request("/api/games/sync-selected", {
      method: "POST",
      headers: hdr,
      body: JSON.stringify({ gameIds: ["gm123456"] }),
    });
    expect(syncSel.status).toBe(200);
    const gamesAfter = (await (await app.request("/api/lichess/games?perfType=rapid", { headers: hdr })).json()) as {
      games: { id: string; synced: boolean }[];
    };
    expect(gamesAfter.games[0]?.synced).toBe(true);
  });

  it("generates and caches Tier 1 digest on @cf/google/gemma-4-26b-a4b-it and invalidates on Study update", async () => {
    const { createNodeSqliteStore } = await import("../src/worker/db.js");
    const { createApp } = await import("../src/worker/app.js");
    const { parseEnv } = await import("../src/worker/env.js");
    const store = await createNodeSqliteStore(":memory:");
    const calledModels: string[] = [];
    const mockAi = {
      async run(model: string) {
        calledModels.push(model);
        return {
          choices: [
            {
              message: {
                content: JSON.stringify({
                  summary: "Good opening focus with one key moment to review.",
                  takeaway: "Stay calm and check central replies.",
                  moments: [
                    {
                      id: "M1",
                      ply: 1,
                      headline: "Opening move check",
                      why: "Played e4 calmly to fight for the center.",
                      plan: "Develop smoothly and castle early.",
                      fact_refs: ["F1"],
                    },
                  ],
                }),
              },
            },
          ],
        };
      },
    };
    const mockFetch: typeof fetch = async (input) => {
      const url = String(input);
      if (url.includes("tablebase.lichess.ovh")) {
        return new Response(
          JSON.stringify({
            category: "win",
            dtz: 12,
            moves: [{ san: "Kh6", uci: "h5h6", category: "loss", dtz: -11 }],
          }),
          { status: 200 },
        );
      }
      if (url.includes("generativelanguage.googleapis.com")) {
        return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: '{"ok":true}' }] } }] }), {
          status: 200,
        });
      }
      return new Response("{}", { status: 404 });
    };
    const stubLichess = {
      fetchStudyPgn: async () => "1. e4 e5 *",
      fetchUserProfile: async () => ({ username: "t", perfs: { rapid: null, blitz: null, bullet: null, classical: null, puzzle: null }, counts: { all: 0, win: 0, loss: 0, draw: 0 } }),
      fetchUserActivity: async () => [],
      fetchUserStudiesList: async () => [],
      fetchUserGameSummaries: async () => [],
      fetchGamesByIds: async () => [],
      fetchUserGames: async () => [],
      fetchExplorerStats: async () => ({ kind: "none" as const }),
      updateStudyChapterMoves: async () => ({ ok: true, error: null, chapterOverflow: false }),
      importStudyChapter: async () => ({ ok: true, error: null, chapterOverflow: false }),
    };

    const app = createApp({
      store,
      config: parseEnv({
        APP_ENV: "test",
        DEV_AUTH_BYPASS: "true",
        WORKERS_AI_MODEL: "@cf/meta/llama-3.1-8b-instruct-fp8-fast",
      }),
      lichess: stubLichess,
      ai: mockAi,
      fetchImpl: mockFetch,
    });

    const { token } = (await (
      await app.request("/api/auth/dev-login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username: "tester", canWriteStudy: true }),
      })
    ).json()) as { token: string };
    const hdr = { "Content-Type": "application/json", "x-session-token": token };

    const health = (await (await app.request("/api/health")).json()) as { workersAiModel: string };
    expect(health.workersAiModel).toBe("@cf/google/gemma-4-26b-a4b-it");

    await app.request("/api/games/sync", {
      method: "POST",
      headers: hdr,
      body: JSON.stringify({
        games: [
          {
            id: "gmDigest1",
            speed: "rapid",
            pgn: "1. e4 e5 2. Nf3 Nc6 *",
            playerColor: "white",
            playerRating: 1500,
            openingName: "King's Pawn",
            accuracy: 92,
            analysis: [{ eval: 20 }, { eval: 22 }, { eval: 25 }, { eval: 20 }],
            whiteAnalysis: { accuracy: 92, acpl: 15, inaccuracy: 0, mistake: 0, blunder: 0 },
            blackAnalysis: { accuracy: 90, acpl: 18, inaccuracy: 0, mistake: 0, blunder: 0 },
            clocks: [60000, 60000, 59500, 59000],
          },
        ],
      }),
    });

    const detail = (await (await app.request("/api/games/gmDigest1", { headers: hdr })).json()) as {
      scoreSummary: { white: { source: string; accuracy: number } };
      keyMoments: unknown[];
    };
    expect(detail.scoreSummary.white.source).toBe("lichess");
    expect(detail.scoreSummary.white.accuracy).toBe(92);
    expect(detail.keyMoments.length).toBeGreaterThanOrEqual(1);

    const d1 = (await (await app.request("/api/games/gmDigest1/digest", { method: "POST", headers: hdr, body: "{}" })).json()) as {
      cacheHit: boolean;
      digest: { model: string };
    };
    expect(d1.cacheHit).toBe(false);
    expect(d1.digest.model).toBe("@cf/google/gemma-4-26b-a4b-it");
    expect(calledModels[0]).toBe("@cf/google/gemma-4-26b-a4b-it");

    const d2 = (await (await app.request("/api/games/gmDigest1/digest", { method: "POST", headers: hdr, body: "{}" })).json()) as {
      cacheHit: boolean;
    };
    expect(d2.cacheHit).toBe(true);

    // Re-importing a Study must invalidate stale digest cache!
    await app.request("/api/studies/import", {
      method: "POST",
      headers: hdr,
      body: JSON.stringify({ studyId: "stFresh1", title: "Fresh Study", pgn: "1. e4 c5 *" }),
    });
    const d3 = (await (await app.request("/api/games/gmDigest1/digest", { method: "POST", headers: hdr, body: "{}" })).json()) as {
      cacheHit: boolean;
    };
    expect(d3.cacheHit).toBe(false);

    // BYO Google AI Studio test-key route succeeds without persisting key
    const keyRes = (await (
      await app.request("/api/ai/test-key", {
        method: "POST",
        headers: hdr,
        body: JSON.stringify({ apiKey: "AIzaFakeKeyForUnitTest1234567890", model: "gemma-4-31b-it" }),
      })
    ).json()) as { ok: boolean; model: string };
    expect(keyRes.ok).toBe(true);
    expect(keyRes.model).toBe("gemma-4-31b-it");

    // Tablebase inverts opponent POV ("loss" -> "win")
    const tb = (await (
      await app.request(`/api/tablebase?fen=${encodeURIComponent("8/8/8/7k/8/8/6Q1/7K w - - 0 1")}`, { headers: hdr })
    ).json()) as { available: boolean; bestMoves: { category: string }[] };
    expect(tb.available).toBe(true);
    expect(tb.bestMoves[0]?.category).toBe("win");
  });
});
