# 02: Lichess OAuth PKCE sign-in and session isolation

**What to build:** Let a **Player** sign in and sign out with their Lichess account via Better Auth (`genericOAuth` with `pkce: true` and optional `clientSecret`) backed by D1, isolate sessions cleanly per **Player**, and handle missing `study:write` permission gracefully in read-only mode.

**Blocked by:** 01: App skeleton, branded domain types, and verification CLI

**Status:** ready-for-agent

- [ ] Auth instance is created per request on Hono context with `ctx.waitUntil`, interactive D1 transactions disabled, and `cookieCache` disabled whenever KV `secondaryStorage` is enabled.
- [ ] A **Player** signing in persists across page reloads, can sign out cleanly, and cannot read another **Player**'s **Games**, **Repertoire**, or settings (verified by mocked-OAuth API tests).
- [ ] Declining `study:write` keeps the **Player** fully usable in read-only mode with clear UI indication instead of failing sign-in.
- [ ] Local dev supports a deterministic test-session flow so `control-chess-coach` can verify authenticated routes without hitting live Lichess login walls.
- [ ] Missing/invalid secret environment variables fail fast with clear error messages pointing to the Infisical secret contract.
