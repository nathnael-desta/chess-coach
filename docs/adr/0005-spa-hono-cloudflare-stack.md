# Build on Vite + TanStack Router/Query + Hono RPC on Cloudflare Free Tier

We decided to build Chess Coach as a client-first PWA using **Vite + TanStack Router + TanStack Query + Hono RPC (`hc<AppType>`) + Better Auth + Drizzle + Cloudflare D1**, with secrets synced via **Infisical** to Cloudflare Workers.

## Considered Options

- **TanStack Start** (SSR + Server Functions) — rejected for v1 because non-prerendered SSR hits the Worker on every navigation (burning 100k/day and 10 ms CPU limits), adds hydration guards around Chessground and Stockfish WASM, and adds server-core bundle overhead (`~647 KB` unpacked).
- **Next.js / OpenNext** — rejected due to heavier Cloudflare setup and no advantage for a logged-in interactive chess board app.

## Consequences

- Page loads serve from unlimited Cloudflare static assets at **0 ms Worker CPU**; Worker API runs only on `/api/*`.
- End-to-end type safety comes from Hono RPC + Zod feeding directly into TanStack Query.
- Better Auth + D1 rules apply: construct auth per request on Hono context (`c.set("auth", auth)`), pass `ctx.waitUntil`, disable interactive transactions on D1, and disable `cookieCache` when using KV `secondaryStorage` (`better-auth#4203`).
- Bulk imports (20+ **Games**) execute parsing/profiling in the browser to stay well under Workers Free's 10 ms CPU limit.
