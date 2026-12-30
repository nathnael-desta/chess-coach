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
});
