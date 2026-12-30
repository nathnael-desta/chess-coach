import fs from "node:fs";
import { parseGamePlies, type RawLichessEval } from "../src/domain/deviation.js";
import {
  estimateNeurons,
  estimateTokens,
  serializeCompactDigestDsl,
  serializeVerboseJsonBaseline,
} from "../src/domain/fact-dsl.js";
import { extractKeyMoments, replayVerifyFact } from "../src/domain/facts.js";
import {
  computeGameScoreSummary,
  computeSideAccuracyFromWinPercents,
  LILA_PRE_MOVE_SEED_CP,
  moveCentipawnLoss,
  winPercentFromScore,
  winPercentFromWhiteCp,
} from "../src/domain/lila-scoring.js";

interface RawGame {
  id: string;
  speed?: string;
  pgn?: string;
  clocks?: number[];
  opening?: { name?: string };
  division?: { middle?: number; end?: number };
  analysis?: RawLichessEval[];
  players?: {
    white?: { rating?: number; analysis?: { accuracy?: number; acpl?: number; inaccuracy?: number; mistake?: number; blunder?: number } };
    black?: { rating?: number; analysis?: { accuracy?: number; acpl?: number; inaccuracy?: number; mistake?: number; blunder?: number } };
  };
}

export function runBench(corpusFiles: string[]) {
  const analyzed: RawGame[] = [];
  const rapidUnanalyzed: RawGame[] = [];

  for (const file of corpusFiles) {
    if (!fs.existsSync(file)) continue;
    const lines = fs.readFileSync(file, "utf8").trim().split("\n").filter(Boolean);
    for (const l of lines) {
      const g = JSON.parse(l) as RawGame;
      if (!g.pgn) continue;
      if (g.analysis && g.analysis.length > 0) analyzed.push(g);
      else if (g.speed === "rapid") rapidUnanalyzed.push(g);
    }
  }

  let judgmentExact = 0;
  let judgmentTotal = 0;
  const accErrs: number[] = [];
  const acplErrs: number[] = [];
  let totalFacts = 0;
  let badFacts = 0;
  let momentsWithFacts = 0;
  let totalMoments = 0;
  let dslInTokensSum = 0;
  let verboseInTokensSum = 0;
  let measuredGames = 0;

  for (const g of analyzed) {
    const stripped = g.analysis!.map((a) => ({ eval: a.eval, mate: a.mate, best: a.best, variation: a.variation }));
    const plies = parseGamePlies({ pgn: g.pgn!, analysis: stripped, clocks: g.clocks });
    if (plies.length === 0) continue;
    measuredGames++;

    for (let i = 0; i < Math.min(plies.length, g.analysis!.length); i++) {
      const exp = g.analysis![i]?.judgment?.name ?? null;
      const normExp = exp === "Inaccuracy" || exp === "Mistake" || exp === "Blunder" ? exp : null;
      judgmentTotal++;
      if (plies[i]!.judgment === normExp) judgmentExact++;
    }

    const whiteWps = [winPercentFromWhiteCp(LILA_PRE_MOVE_SEED_CP)];
    for (const p of plies) {
      whiteWps.push(p.evalAfter ? winPercentFromScore(p.evalAfter, "white") : whiteWps[whiteWps.length - 1]!);
    }
    for (const side of ["white", "black"] as const) {
      const raw = g.players?.[side]?.analysis;
      const cAcc = computeSideAccuracyFromWinPercents(whiteWps, side);
      if (typeof raw?.accuracy === "number" && cAcc !== null) accErrs.push(Math.abs(cAcc - raw.accuracy));

      const sidePlies = plies.filter((p) => p.mover === side && p.evalBefore && p.evalAfter);
      if (typeof raw?.acpl === "number" && sidePlies.length > 0) {
        const cAcpl = Math.round(
          sidePlies.reduce(
            (s, p) =>
              s +
              moveCentipawnLoss({
                prev: p.evalBefore!,
                curr: p.evalAfter!,
                mover: side,
                isCheckmateDelivered: p.san.endsWith("#"),
              }),
            0,
          ) / sidePlies.length,
        );
        acplErrs.push(Math.abs(cAcpl - raw.acpl));
      }
    }

    const summary = computeGameScoreSummary({
      plies,
      meta: {
        whiteAnalysis: g.players?.white?.analysis ?? null,
        blackAnalysis: g.players?.black?.analysis ?? null,
        division: g.division ?? null,
        clocks: g.clocks ?? [],
      },
    });
    const moments = extractKeyMoments({ plies, playerColor: "white", deviation: { kind: "none", lastMatchedPly: 0 } });
    for (const m of moments) {
      totalMoments++;
      if (m.facts.length > 0) momentsWithFacts++;
      for (const f of m.facts) {
        totalFacts++;
        if (!replayVerifyFact(f, m.rootFen, m.afterPlayedFen)) badFacts++;
      }
    }

    const ctx = {
      speed: g.speed ?? "rapid",
      playerColor: "white" as const,
      playerRating: g.players?.white?.rating ?? null,
      openingName: g.opening?.name ?? null,
      scoreSummary: summary,
      moments,
      explorerAvailable: false,
    };
    dslInTokensSum += estimateTokens(serializeCompactDigestDsl(ctx).fullPrompt);
    verboseInTokensSum += estimateTokens(serializeVerboseJsonBaseline(ctx));
  }

  const avgDslIn = measuredGames > 0 ? Math.round(dslInTokensSum / measuredGames) : 0;
  const avgVerboseIn = measuredGames > 0 ? Math.round(verboseInTokensSum / measuredGames) : 0;
  const avgOutDigest = 450; // Modeled: top 3-5 moments JSON output + 15% single-moment repair (~468 eff)
  const avgOutWithRepair = 468;
  const hybridQaIn = 650;
  const hybridQaOut = 200;
  const toolAgentIn = avgVerboseIn * 5 + 1500; // Modeled 5-turn MCP/schema tool loop
  const toolAgentOut = 1180;

  const modelGemma26 = "@cf/google/gemma-4-26b-a4b-it";
  const compactNeurons = estimateNeurons({ model: modelGemma26, inputTokens: avgDslIn, outputTokens: avgOutWithRepair });
  const verboseNeurons = estimateNeurons({ model: modelGemma26, inputTokens: avgVerboseIn, outputTokens: 550 });
  const hybridNeurons = Number(
    (
      compactNeurons +
      0.3 * estimateNeurons({ model: modelGemma26, inputTokens: hybridQaIn, outputTokens: hybridQaOut })
    ).toFixed(2),
  );
  const toolAgentNeurons = estimateNeurons({ model: modelGemma26, inputTokens: toolAgentIn, outputTokens: toolAgentOut });

  const avg = (arr: number[]) => (arr.length ? Number((arr.reduce((s, v) => s + v, 0) / arr.length).toFixed(2)) : null);

  return {
    generatedAt: new Date().toISOString(),
    corpus: {
      lichessAnalyzedGames: measuredGames,
      rapidUnanalyzedAvailable: rapidUnanalyzed.length,
    },
    lilaParityMeasured: {
      judgmentsEvaluated: judgmentTotal,
      judgmentExactAgreementPct: judgmentTotal ? Number(((judgmentExact / judgmentTotal) * 100).toFixed(2)) : null,
      accuracyMaePctPts: avg(accErrs),
      acplMaeCp: avg(acplErrs),
    },
    verifiedFactsMeasured: {
      totalMoments,
      momentsWithFacts,
      factCoveragePct: totalMoments ? Number(((momentsWithFacts / totalMoments) * 100).toFixed(2)) : null,
      totalFactsEmitted: totalFacts,
      unverifiableFacts: badFacts,
    },
    tokenEconomics: {
      note: "Input tokens estimated (chars/4) from real analyzed games; output tokens & tool-loop turns modeled from published architecture specs.",
      avgCompactDslInputTokens: avgDslIn,
      avgVerboseJsonInputTokens: avgVerboseIn,
      inputReductionPct: avgVerboseIn ? Number((((avgVerboseIn - avgDslIn) / avgVerboseIn) * 100).toFixed(1)) : null,
      workersAiFloorModel: modelGemma26,
      modeledStrategiesPerGame: {
        compactBatchOneShot: {
          inTok: avgDslIn,
          outTok: avgOutWithRepair,
          neurons: compactNeurons,
          freeGamesPerDay10k: Math.floor(10_000 / Math.max(1, compactNeurons)),
        },
        hybridWith30PctQa: {
          inTok: avgDslIn + Math.round(0.3 * hybridQaIn),
          outTok: avgOutWithRepair + Math.round(0.3 * hybridQaOut),
          neurons: hybridNeurons,
          freeGamesPerDay10k: Math.floor(10_000 / Math.max(1, hybridNeurons)),
        },
        verboseJsonOneShot: {
          inTok: avgVerboseIn,
          outTok: 550,
          neurons: verboseNeurons,
          freeGamesPerDay10k: Math.floor(10_000 / Math.max(1, verboseNeurons)),
        },
        multiTurnToolAgent5Rounds: {
          inTok: toolAgentIn,
          outTok: toolAgentOut,
          neurons: toolAgentNeurons,
          freeGamesPerDay10k: Math.floor(10_000 / Math.max(1, toolAgentNeurons)),
        },
      },
      byoGoogleAiStudioFreeLimits: {
        "gemma-4-31b-it": { rpm: 30, tpm: 16000, rpd: 14400, estDigestsPerMinAtTpmCap: Math.floor(16000 / Math.max(1, avgDslIn)) },
        "gemma-4-26b-a4b-it": { rpm: 30, tpm: 16000, rpd: 14400, estDigestsPerMinAtTpmCap: Math.floor(16000 / Math.max(1, avgDslIn)) },
        "gemini-3.5-flash-lite": { rpm: 15, tpm: 250000, rpd: 500, paidPerGameUsd: Number(((avgDslIn * 0.3 + avgOutDigest * 2.5) / 1_000_000).toFixed(5)) },
        "gemini-4-hydrogen": { rpm: 5, tpm: 250000, rpd: 20 },
      },
    },
  };
}
