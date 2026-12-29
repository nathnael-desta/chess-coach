# `pstack` + Lauren Tan (`@poteto`) Learning Guide & Antigravity Setup

*Installed Dec 29, 2026 alongside Matt Pocock's 27 skills.*

## Installed Locations
- **Full archive (60 skills, 24 principles, 23 playbooks, `docs/harness/antigravity.md`):** `/home/antigravity/.gemini/pstack/`
- **Registered directly in Antigravity (`save_skill`, 18 core skills):** `poteto-mode`, `poteto-help`, `create-verification-skill`, `maintain-verification-skill`, `create-formal-verification-skill`, `architect`, `arena`, `benchmark-checklist`, `blast-radius`, `interrogate`, `how`, `why`, `recall`, `typescript-best-practices`, `technical-writing`, `unslop`, `no-comments`, `show-me-your-work`.
- **Skipped to avoid collisions:** `tdd`, `teach` (kept Matt Pocock's versions), `swarm` (Antigravity has built-in `/swarm`).
- **Note:** When reading leaf `principle-*` SKILL.md files referenced by `poteto-mode`, read them from `/home/antigravity/.gemini/pstack/skills/<name>/SKILL.md`.

## Curated Primary Sources (Articles, Talks & Podcasts)
- **X Articles (Lauren Tan `@poteto`, Jan–Nov 2026):**
  - *deepcoding* (Jan 22, 2026) — front-loading high-signal context before coding instead of vibecoding.
  - *Loops You Can Trust* (Jun 24, 2026) — Andy Grove's breakfast factory analogy; verification is the bottleneck; every stage can stop the line; `/show-me-your-work`.
  - *The Complete Guide to pstack Pt. 1* (Aug 31, 2026) — Verification as critical infrastructure, CLI "Build the Lever", Feature Maps ("materialized memory"), `/create-verification-skill` & `/maintain-verification-skill`.
  - *The Complete Guide to pstack Pt. 2* (Sep 9, 2026) — Indirect restatement prompts, `/teach` (`/how` + `/why`), `/recall`, Readme-Driven Dev + Diátaxis (`/technical-writing`), prototyping playbook, `/architect` arena + cross-judge. *(No Part 3 X article published as of Dec 2026.)*
  - *Automate Anything with Grok Bot* (Nov 18, 2026) — goal vs process decomposition, voice brain dumps, routines.
  - Archive: https://poteto.fyi/en/articles/
- **YouTube Talks & Podcasts:**
  - *All Code Is Slop (Except Mine)* — AI Engineer CODE Summit 2026 (Nov 14, 2026, 17–18 min): https://www.youtube.com/watch?v=O_zcc6Xl12g
  - *Matt Pocock LIVE with Lauren Tan (poteto)* — Oct 3, 2026 (~1h05m, Trust Ladder & Michelin kitchen analogy): https://www.youtube.com/watch?v=MN9dGgmLyso
  - *Syntax — "Poteto's secret to quality AI Code"* (Dec 16, 2026): https://www.youtube.com/watch?v=oUxt3qG3QvE
  - *Latent Space — "Deep Dive on Grok Bot 1.0"* (Dec 4, 2026): https://latent.space/p/deep_dive_on_grok_bot_1_0_lauren_tan_matt_palmer_spacexsi/
  - *Y Combinator Startup Podcast — "The Rise Of AI Coworkers"* (Dec 2026)
- **Community Written Guides:**
  - Flavio Copes — *A deep dive into pstack* (Dec 14, 2026): https://flaviocopes.com/pstack/
  - bloss0m.com — *How to Use pstack: poteto-mode, Workflow Basics, and Six Practical Prompts* (Nov 6, 2026): https://www.bloss0m.com/en/blog/152-pstack-poteto-mode-usage-guide/

## Pairing Matt Pocock + `pstack` for Chess Coach
1. **Plan what to build (Matt Pocock):** `grill-with-docs` → `GLOSSARY.md` & ADRs → `to-spec` → `to-tickets`.
2. **Build & verify (Lauren Tan / `pstack`):** `poteto-mode` → `architect` (data shapes & branded types first: `PositionKey`, `WhiteCp`, `MoverWinPct`) → `create-verification-skill` (a `control-chess-coach.mjs` CLI + Feature Map) → `benchmark-checklist` (honest measurements) → `no-comments` / `blast-radius` / `interrogate` before merging.
3. **Hard-problem lab:** `create-formal-verification-skill` (idempotent Study sync, 64-chapter rollover safety, POV symmetry) + R&D benchmark lane for Anomaly `blood` WASM experiments.
