# Deliver coaching via both a thin Cloudflare PWA and Lichess Study chapters

Because the **Player** plays and studies mainly on Lichess mobile and wants both post-game coaching and interactive Q&A, we decided to serve two thin surfaces over one shared API: (1) a mobile-first PWA hosted on Cloudflare static assets for grounded Q&A, **Leak** tracking, and manual sync, and (2) optional write-back of annotated `gamebook` interactive lesson chapters into a dedicated Lichess Study (`study:write`).

## Considered Options

- Lichess Studies only — rejected because it cannot host interactive grounded Q&A chat or cross-game **Leak** dashboards.
- Telegram/Discord bot instead of a PWA — rejected because a board view and future client-side Stockfish WASM require a browser surface.

## Consequences

- Write-back must respect Lichess's 64-chapter-per-study limit (rotate or prune old coaching chapters, or group by month/opening).
- Users who prefer not to grant `study:write` can still use the PWA with read-only access.
