import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { createApp } from "../src/worker/app.js";
import { createNodeSqliteStore } from "../src/worker/db.js";
import { parseEnv } from "../src/worker/env.js";
import { createHttpLichessAdapter } from "../src/worker/lichess.js";

function extractCookie(setCookie: string | null, name: string): string | null {
  if (!setCookie) return null;
  const match = setCookie.match(new RegExp(`${name}=([^;]+)`));
  return match ? `${name}=${match[1]}` : null;
}

describe("Lichess OAuth2 PKCE routes", () => {
  it("redirects to Lichess with S256 challenge and respects read-only vs study:write scope", async () => {
    const store = await createNodeSqliteStore(":memory:");
    const config = parseEnv({
      APP_ENV: "production",
      PUBLIC_APP_URL: "https://chess-coach.example.workers.dev",
      BETTER_AUTH_SECRET: "a".repeat(32),
      LICHESS_CLIENT_ID: "chess-coach-test",
      DEV_AUTH_BYPASS: "false",
    });
    const app = createApp({ store, config, lichess: createHttpLichessAdapter() });

    const roRes = await app.request("/api/auth/lichess/start?write=0");
    expect(roRes.status).toBe(302);
    const roUrl = new URL(roRes.headers.get("location")!);
    expect(roUrl.origin).toBe("https://lichess.org");
    expect(roUrl.pathname).toBe("/oauth");
    expect(roUrl.searchParams.get("scope")).toBe("study:read");
    expect(roUrl.searchParams.get("code_challenge_method")).toBe("S256");
    expect(roUrl.searchParams.get("client_id")).toBe("chess-coach-test");

    const rwRes = await app.request("/api/auth/lichess/start?write=1");
    expect(rwRes.status).toBe(302);
    const rwUrl = new URL(rwRes.headers.get("location")!);
    expect(rwUrl.searchParams.get("scope")).toBe("study:read study:write");

    const cookieVal = extractCookie(rwRes.headers.get("set-cookie"), "chess_coach_oauth");
    expect(cookieVal).toBeTruthy();
    const parsedCookie = JSON.parse(decodeURIComponent(cookieVal!.split("=")[1]!)) as {
      verifier: string;
      state: string;
    };
    const expectedChallenge = createHash("sha256")
      .update(parsedCookie.verifier)
      .digest("base64url");
    expect(rwUrl.searchParams.get("code_challenge")).toBe(expectedChallenge);
  });

  it("rejects state mismatch and completes mocked PKCE callback into D1 session", async () => {
    const store = await createNodeSqliteStore(":memory:");
    const config = parseEnv({
      APP_ENV: "production",
      PUBLIC_APP_URL: "https://chess-coach.example.workers.dev",
      BETTER_AUTH_SECRET: "b".repeat(32),
      LICHESS_CLIENT_ID: "chess-coach-test",
      DEV_AUTH_BYPASS: "false",
    });
    const fakeFetch: typeof fetch = async (input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url === "https://lichess.org/api/token") {
        return new Response(JSON.stringify({ access_token: "lip_mock_token" }), { status: 200 });
      }
      if (url === "https://lichess.org/api/account") {
        return new Response(JSON.stringify({ username: "real_lichess_user" }), { status: 200 });
      }
      return new Response("unexpected", { status: 500 });
    };
    const app = createApp({ store, config, lichess: createHttpLichessAdapter(), fetchImpl: fakeFetch });

    const startRes = await app.request("/api/auth/lichess/start?write=1");
    const oauthCookie = extractCookie(startRes.headers.get("set-cookie"), "chess_coach_oauth")!;
    const state = new URL(startRes.headers.get("location")!).searchParams.get("state")!;

    const badStateRes = await app.request(`/api/auth/lichess/callback?code=abc&state=wrong`, {
      headers: { Cookie: oauthCookie },
    });
    expect(badStateRes.status).toBe(400);

    const okRes = await app.request(`/api/auth/lichess/callback?code=abc&state=${state}`, {
      headers: { Cookie: oauthCookie },
    });
    expect(okRes.status).toBe(302);
    expect(okRes.headers.get("location")).toBe("/");
    const sessCookie = extractCookie(okRes.headers.get("set-cookie"), "chess_coach_session")!;
    expect(sessCookie).toBeTruthy();

    const me = await (await app.request("/api/auth/me", { headers: { Cookie: sessCookie } })).json();
    expect(me).toEqual({
      signedIn: true,
      player: {
        id: "player_real_lichess_user",
        lichessUsername: "real_lichess_user",
        canWriteStudy: true,
        zenMode: false,
        inferredElo: null,
        hasInferredBand: false,
      },
    });
  });
});
