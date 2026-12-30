# Domain type contracts

Checks that the pure chess domain sketch (`src/domain/types.ts` and `src/domain/contracts.ts`) stays valid TypeScript with zero runtime code emitted.

## Sub-features

- `dt-syntax`: `esbuild` strips both files cleanly with zero warnings or errors.
- `dt-zero-runtime`: `types.js` and `contracts.js` both emit `0` bytes.
- `dt-tsc-note`: reports `tscChecked: false` honestly until Ticket `#2` installs root TypeScript.

## How to get to it (user POV)

Developer / agent check before building Ticket `#2`–`#11` against the domain contracts.

## Driving it with control-chess-coach

Preconditions: `doctor` passes with `domain_types` and `domain_contracts` ok.

- **Run contract check:** `node .agents/skills/verify-chess-coach/control-chess-coach.mjs check-domain` → exits `0`, prints `evidenceDir`, `outputs: { "types.js": 0, "contracts.js": 0 }`, and `ok: true`.
- **Confirm proof persisted:** `node .agents/skills/verify-chess-coach/control-chess-coach.mjs verify-evidence <evidenceDir>` → exits `0` with `ok: true`.

## Gotchas

- `esbuild` validates syntax and bundling, not full type assignments. Do not claim `tsc --noEmit` passed until `package.json` installs TypeScript in Ticket `#2`.
- Keep zero React, Hono, D1, or `window` imports inside `src/domain/`.
