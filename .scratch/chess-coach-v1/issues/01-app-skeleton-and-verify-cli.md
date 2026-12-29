# 01: App skeleton, branded domain types, and verification CLI

**What to build:** Stand up the runnable open-source monorepo skeleton (Vite + TanStack Router + TanStack Query PWA talking via typed Hono RPC to a Cloudflare Worker + local D1 schema), define the shared branded chess types (`PositionKey`, `WhiteCp`, `MoverWinPct`, `SanMove`) that prevent White/Black eval sign flips at compile time, and generate the initial `control-chess-coach` verification CLI + Feature Map so every subsequent ticket verifies itself end-to-end against the real running app.

**Blocked by:** None (can start immediately).

**Status:** ready-for-agent

- [ ] A **Player** opening the PWA sees a mobile-first shell (no horizontal scroll at 360 px) backed by a healthy typed Hono RPC endpoint returning app status from D1-ready Worker middleware.
- [ ] Static page loads serve from Cloudflare static assets without invoking the Worker API route.
- [ ] Branded types prevent passing raw `number` or unnormalized FEN where `WhiteCp`, `MoverWinPct`, or 4-field legal-EP `PositionKey` are expected (verified by typecheck).
- [ ] A repeatable `control-chess-coach` verification CLI supports health check, navigation, snapshot, screenshot, console error capture, and Feature Map docs (with zero console errors on the initial shell).
- [ ] Open-source license file and Infisical environment variable validation contract (no secrets committed) are in place.
