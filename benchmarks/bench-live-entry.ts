import fs from "node:fs";
import { parseGamePlies, type RawLichessEval } from "../src/domain/deviation.js";
import {
  buildMomentRepairPrompt,
  estimateNeurons,
  serializeCompactDigestDsl,
  type DigestPromptContext,
} from "../src/domain/fact-dsl.js";
import { extractKeyMoments } from "../src/domain/facts.js";
import { verifyDigestMoment, verifyGameDigest, type DraftDigestMoment, type DraftGameDigest } from "../src/domain/faithfulness.js";
import { computeGameScoreSummary } from "../src/domain/lila-scoring.js";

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

function extractJson(raw: string): Record<string, unknown> | null {
  const fenced = raw.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const cand = (fenced?.[1] ?? raw).trim();
  const s = cand.indexOf("{");
  const e = cand.lastIndexOf("}");
  if (s === -1 || e <= s) return null;
  try {
    return JSON.parse(cand.slice(s, e + 1)) as Record<string, unknown>;
  } catch {
    return null;
  }
}

function loadContexts(files: string[], maxGames: number): { id: string; ctx: DigestPromptContext }[] {
  const out: { id: string; ctx: DigestPromptContext }[] = [];
  for (const f of files) {
    if (!fs.existsSync(f)) continue;
    for (const line of fs.readFileSync(f, "utf8").trim().split("\n").filter(Boolean)) {
      if (out.length >= maxGames) return out;
      const g = JSON.parse(line) as RawGame;
      if (!g.pgn || !g.analysis || g.analysis.length < 20) continue;
      const plies = parseGamePlies({ pgn: g.pgn, analysis: g.analysis, clocks: g.clocks });
      const scoreSummary = computeGameScoreSummary({
        plies,
        meta: {
          whiteAnalysis: g.players?.white?.analysis ?? null,
          blackAnalysis: g.players?.black?.analysis ?? null,
          division: g.division ?? null,
          clocks: g.clocks ?? [],
        },
      });
      const moments = extractKeyMoments({
        plies,
        playerColor: "black",
        deviation: { kind: "none", lastMatchedPly: 0 },
        maxMoments: 4,
      });
      if (moments.length < 2) continue;
      out.push({
        id: g.id,
        ctx: {
          speed: g.speed ?? "rapid",
          playerColor: "black",
          playerRating: g.players?.black?.rating ?? null,
          openingName: g.opening?.name ?? null,
          scoreSummary,
          moments,
          explorerAvailable: false,
        },
      });
    }
  }
  return out;
}

async function callGoogle(key: string, model: string, system: string | null, user: string, maxTokens: number) {
  const t0 = performance.now();
  const isGemma = model.startsWith("gemma-");
  const genCfg: Record<string, unknown> = {
    maxOutputTokens: isGemma ? Math.max(maxTokens, 1600) : maxTokens,
    temperature: 0.2,
  };
  if (!isGemma) genCfg.responseMimeType = "application/json";
  if (model === "gemini-3.5-flash-lite") genCfg.thinkingConfig = { thinkingLevel: "MINIMAL" };

  const body: Record<string, unknown> = {
    contents: [{ role: "user", parts: [{ text: system && isGemma ? `${system}\n\n${user}` : user }] }],
    generationConfig: genCfg,
  };
  if (system && !isGemma) body.systemInstruction = { parts: [{ text: system }] };

  let res: Response;
  try {
    res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-goog-api-key": key },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(25_000),
    });
  } catch (err) {
    return { ok: false as const, status: 408, ms: Math.round(performance.now() - t0), err: err instanceof Error ? err.message : "timeout" };
  }
  const ms = Math.round(performance.now() - t0);
  if (!res.ok) {
    const txt = await res.text().catch(() => "");
    return { ok: false as const, status: res.status, ms, err: txt.slice(0, 180) };
  }
  const j = (await res.json()) as {
    candidates?: { content?: { parts?: { text?: string }[] } }[];
    usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number; thoughtsTokenCount?: number };
  };
  const text = j.candidates?.[0]?.content?.parts?.map((p) => p.text ?? "").join("") ?? "";
  return {
    ok: true as const,
    ms,
    text,
    inTok: j.usageMetadata?.promptTokenCount ?? Math.ceil(user.length / 4),
    outTok: j.usageMetadata?.candidatesTokenCount ?? Math.ceil(text.length / 4),
    thoughtsTok: j.usageMetadata?.thoughtsTokenCount ?? 0,
  };
}

async function callWorkersAiRest(accountId: string, token: string, model: string, system: string | null, user: string, maxTokens: number) {
  const t0 = performance.now();
  const messages = system
    ? [
        { role: "system", content: system },
        { role: "user", content: user },
      ]
    : [{ role: "user", content: user }];

  let res: Response;
  try {
    res = await fetch(`https://api.cloudflare.com/client/v4/accounts/${accountId}/ai/run/${model}`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        messages,
        max_completion_tokens: maxTokens,
        temperature: 0.2,
        chat_template_kwargs: { enable_thinking: false },
      }),
      signal: AbortSignal.timeout(30_000),
    });
  } catch (err) {
    return { ok: false as const, status: 408, ms: Math.round(performance.now() - t0), err: err instanceof Error ? err.message : "timeout" };
  }
  const ms = Math.round(performance.now() - t0);
  if (!res.ok) {
    const txt = await res.text().catch(() => "");
    return { ok: false as const, status: res.status, ms, err: txt.slice(0, 180) };
  }
  const json = (await res.json()) as {
    result?: {
      response?: unknown;
      choices?: { message?: { content?: string; reasoning_content?: string } }[];
      usage?: { prompt_tokens?: number; completion_tokens?: number };
    };
  };
  const r = json.result;
  const msg = r?.choices?.[0]?.message;
  const text =
    (typeof msg?.content === "string" && msg.content.trim() ? msg.content : null) ??
    (typeof msg?.reasoning_content === "string" && msg.reasoning_content.trim() ? msg.reasoning_content : null) ??
    (typeof r?.response === "string" ? r.response : "");
  return {
    ok: true as const,
    ms,
    text,
    inTok: r?.usage?.prompt_tokens ?? Math.ceil(((system?.length ?? 0) + user.length) / 4),
    outTok: r?.usage?.completion_tokens ?? Math.ceil(text.length / 4),
    thoughtsTok: 0,
  };
}

export async function runLiveBench(args: {
  corpusFiles: string[];
  maxGames: number;
  googleKey: string | null;
  cfToken: string | null;
  cfAccount: string | null;
}) {
  const contexts = loadContexts(args.corpusFiles, args.maxGames);
  const results: Record<string, unknown>[] = [];

  const targets: { provider: string; model: string; fn: (s: string | null, u: string, mt: number) => ReturnType<typeof callGoogle> }[] = [];
  if (args.googleKey) {
    for (const gm of ["gemini-3.5-flash-lite", "gemma-4-31b-it", "gemini-4-hydrogen"]) {
      targets.push({
        provider: "google_ai_studio",
        model: gm,
        fn: (s, u, mt) => callGoogle(args.googleKey!, gm, s, u, mt),
      });
    }
  }
  if (args.cfToken && args.cfAccount) {
    targets.push({
      provider: "cloudflare_workers_ai",
      model: "@cf/google/gemma-4-26b-a4b-it",
      fn: (s, u, mt) => callWorkersAiRest(args.cfAccount!, args.cfToken!, "@cf/google/gemma-4-26b-a4b-it", s, u, mt),
    });
  }

  for (const t of targets) {
    let totalMoments = 0;
    let firstPass = 0;
    let repairedPass = 0;
    let fallbackCount = 0;
    let jsonFail = 0;
    let httpFail = 0;
    let inTokSum = 0;
    let outTokSum = 0;
    let thoughtsSum = 0;
    let msSum = 0;
    let gamesRun = 0;
    const sampleErrors: string[] = [];
    const sampleRejectionReasons: string[] = [];
    let sampleSummary: string | null = null;

    const gamesForModel = t.model === "gemini-4-hydrogen" ? contexts.slice(0, 1) : contexts;
    for (const { id, ctx } of gamesForModel) {
      process.stderr.write(`[bench] ${t.provider}/${t.model} game ${id}...\n`);
      const dsl = serializeCompactDigestDsl(ctx);
      const r = await t.fn(dsl.system, dsl.user, 750);
      if (!r.ok) {
        httpFail++;
        sampleErrors.push(`${id}: HTTP ${r.status} ${r.err}`);
        continue;
      }
      gamesRun++;
      msSum += r.ms;
      inTokSum += r.inTok;
      outTokSum += r.outTok;
      thoughtsSum += r.thoughtsTok;
      const obj = extractJson(r.text);
      if (!obj || !Array.isArray(obj.moments)) {
        jsonFail++;
        sampleErrors.push(`${id}: invalid JSON (${r.text.slice(0, 100)})`);
        totalMoments += ctx.moments.length;
        fallbackCount += ctx.moments.length;
        continue;
      }
      if (!sampleSummary && typeof obj.summary === "string") sampleSummary = obj.summary;
      const draft = obj as unknown as DraftGameDigest;
      const check = verifyGameDigest({ draft, moments: ctx.moments, explorerAvailable: false });
      totalMoments += ctx.moments.length;
      firstPass += check.passed.length;

      for (const fail of check.failed) {
        if (sampleRejectionReasons.length < 4) sampleRejectionReasons.push(...fail.reasons.slice(0, 1));
        const repPrompt = buildMomentRepairPrompt({ moment: fail.moment, reasons: fail.reasons });
        const rr = await t.fn(null, repPrompt, 240);
        if (rr.ok) {
          inTokSum += rr.inTok;
          outTokSum += rr.outTok;
          thoughtsSum += rr.thoughtsTok;
          const rObj = extractJson(rr.text);
          if (
            rObj &&
            typeof rObj.headline === "string" &&
            typeof rObj.why === "string" &&
            Array.isArray(rObj.fact_refs) &&
            verifyDigestMoment({
              draft: rObj as unknown as DraftDigestMoment,
              moment: fail.moment,
              explorerAvailable: false,
            }).ok
          ) {
            repairedPass++;
            continue;
          }
        }
        fallbackCount++;
      }
    }

    const avgIn = gamesRun ? Math.round(inTokSum / gamesRun) : 0;
    const avgOut = gamesRun ? Math.round(outTokSum / gamesRun) : 0;
    const avgNeurons =
      t.provider === "cloudflare_workers_ai" && gamesRun
        ? estimateNeurons({ model: t.model, inputTokens: avgIn, outputTokens: avgOut })
        : null;

    results.push({
      provider: t.provider,
      model: t.model,
      gamesAttempted: contexts.length,
      gamesSucceeded: gamesRun,
      httpFailures: httpFail,
      jsonFailures: jsonFail,
      avgLatencyMs: gamesRun ? Math.round(msSum / gamesRun) : null,
      avgInputTokens: avgIn,
      avgOutputTokens: avgOut,
      avgThoughtsTokens: gamesRun ? Math.round(thoughtsSum / gamesRun) : 0,
      avgNeuronsPerGame: avgNeurons,
      estFreeGamesPerDay10k: avgNeurons ? Math.floor(10_000 / Math.max(0.1, avgNeurons)) : null,
      totalMoments,
      firstPassCount: firstPass,
      firstPassPct: totalMoments ? Number(((firstPass / totalMoments) * 100).toFixed(1)) : null,
      repairedCount: repairedPass,
      fallbackCount,
      zeroHallucinationDeliveredPct: totalMoments ? 100 : null,
      sampleSummary,
      sampleRejectionReasons,
      sampleErrors: sampleErrors.slice(0, 2),
    });
  }

  return {
    generatedAt: new Date().toISOString(),
    googleKeyPresent: Boolean(args.googleKey),
    cloudflareCredsPresent: Boolean(args.cfToken && args.cfAccount),
    gamesSelected: contexts.map((c) => c.id),
    results,
  };
}
