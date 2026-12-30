---
name: verify-chess-invariants
description: Formal verification check for Chess Coach scoring parity, VerifiedFact replay soundness, D1 cache freshness, 3-tier escalation termination, and 7-gate Claim Verifier adversarial resistance. Run whenever editing lila-scoring, facts, fact-dsl, faithfulness, or worker digest caching/AI model routing.
---

# Verify Chess Invariants

This skill verifies the highest-cost promises in Chess Coach: exact Lichess scoring parity, zero unverifiable facts, no stale D1 digests after a Study update, bounded AI retries, minimum Gemma 4 26B model floor, and the 7-gate anti-hallucination verifier.

## Coverage Record
- **Covered files:**
  - `src/domain/lila-scoring.ts`
  - `src/domain/deviation.ts`
  - `src/domain/facts.ts`
  - `src/domain/fact-dsl.ts`
  - `src/domain/faithfulness.ts`
  - `src/worker/ai.ts` (`resolveWorkersAiModel`, `generateGameDigest`)
  - `src/worker/app.ts` (`makeDigestCacheKey`, `POST /games/:id/digest`)
- **Last synced commit:** `53a68fc` (update only after confirming checks describe the code at the new commit).

## Tool Choice
- **Z3 SMT Solver (`scripts/verify-formal.py`, z3-solver 5.5.0):** Proves total/disjoint `Advice.scala` partitioning, `MateAdvice` transition completeness, checkmate 0-CPL and fortress guard dominance, D1 cache-key freshness, and 3-tier escalation termination over all inputs.
- **Vitest + `fast-check` (`tests/formal-invariants.test.ts`):** Property-tests real TypeScript code (500 runs each), checks real Lichess-analyzed game parity, and replay-verifies every emitted `VerifiedFact`.
- **100-Case Adversarial Suite (`tests/claim-verifier-100.test.ts`):** Red-teams all 7 Claim Verifier gates (`>=95%` catch, `<=5%` false reject on 20 clean notes).

## How to Run
```bash
python3 scripts/verify-formal.py
npx vitest run tests/formal-invariants.test.ts tests/claim-verifier-100.test.ts
```

## Interpreting Failures
- **Z3 `FAILED` with `counterexample=...`:** A mathematical gap, overlap, stale-cache hit, or unbounded retry exists in the modeled contract. Read the variable assignments in plain terms and fix the code (do not weaken the property).
- **Vitest failure:** A real TypeScript invariant, Lichess parity threshold (`>=95%` exact judgments, `<=5` acc MAE), replay check (`0` bad facts), or adversarial catch rate (`>=95%`) regressed.
- **Scope note:** Z3 proves the specified algebraic/state-machine model; Vitest tests the real TypeScript code across generated inputs and real Lichess games. Together they do NOT prove Stockfish engine strength or LLM prose quality.
