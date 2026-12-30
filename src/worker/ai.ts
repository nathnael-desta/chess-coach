import { z } from "zod";
import { renderDeterministicNote } from "../domain/evidence.js";
import {
  buildMomentRepairPrompt,
  estimateNeurons,
  estimateTokens,
  serializeCompactDigestDsl,
  type DigestPromptContext,
} from "../domain/fact-dsl.js";
import type { KeyMoment } from "../domain/facts.js";
import {
  verifyCoachingNote,
  verifyDigestMoment,
  verifyGameDigest,
  type DraftDigestMoment,
  type DraftGameDigest,
} from "../domain/faithfulness.js";
import type {
  AiSource,
  CoachingResult,
  DraftCoachingNote,
  EvidencePacket,
} from "../domain/types.js";
import type { AppConfig, WorkersAiBinding } from "./env.js";

/** Hard minimum Workers AI model floor requested by user (never downgrade to 8B Llama). */
export const DEFAULT_WORKERS_AI_MODEL = "@cf/google/gemma-4-26b-a4b-it";
const DISALLOWED_SMALL_MODEL_RE = /llama-3\.[12]-(?:1b|3b|8b)|qwen.*(?:0\.5b|1\.5b|3b|7b|8b)|gemma-(?:2b|7b|3-4b|3-12b)/i;

export function resolveWorkersAiModel(configured?: string): string {
  const clean = configured?.trim();
  if (!clean || DISALLOWED_SMALL_MODEL_RE.test(clean)) return DEFAULT_WORKERS_AI_MODEL;
  return clean;
}

/** Active Google AI Studio free-tier models (gemini-2.5-flash deprecated Dec 1, 2026). */
export const BYO_GOOGLE_MODELS = [
  "gemma-4-31b-it",
  "gemma-4-26b-a4b-it",
  "gemini-3.5-flash-lite",
  "gemini-4-hydrogen",
] as const;
export type ByoGoogleModel = (typeof BYO_GOOGLE_MODELS)[number];

export interface ByoModelMeta {
  readonly id: ByoGoogleModel;
  readonly label: string;
  readonly rpm: number;
  readonly tpm: string;
  readonly rpd: string;
  readonly note: string;
}

export const BYO_MODEL_CATALOG: readonly ByoModelMeta[] = [
  { id: "gemini-3.5-flash-lite", label: "Gemini 3.5 Flash Lite", rpm: 15, tpm: "250K", rpd: "500", note: "Fastest & most reliable (live tested)" },
  { id: "gemma-4-31b-it", label: "Gemma 4 31B", rpm: 30, tpm: "16K", rpd: "14.4K", note: "High daily cap (may hit 503 spikes)" },
  { id: "gemma-4-26b-a4b-it", label: "Gemma 4 26B MoE", rpm: 30, tpm: "16K", rpd: "14.4K", note: "Faster MoE (may hit 503 spikes)" },
  { id: "gemini-4-hydrogen", label: "Gemini 4 Hydrogen", rpm: 5, tpm: "250K", rpd: "20", note: "Deep dive only (20/day)" },
];

const TacticBackingSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("engine_line"), lineId: z.string().min(1) }),
  z.object({ kind: z.literal("study_note"), studyId: z.string().min(1), chapterId: z.string().min(1) }),
  z.object({ kind: z.literal("unbacked") }),
]);

const DraftNoteSchema = z.object({
  text: z.string().min(1).max(1200),
  claims: z.object({
    citedMoves: z.array(z.string()),
    citedSquares: z.array(z.string()),
    evalVerdict: z.enum(["winning", "better", "equal", "worse", "losing"]),
    tacticClaims: z.array(
      z.object({
        description: z.string().min(1),
        backing: TacticBackingSchema,
      }),
    ),
  }),
});

const DraftDigestMomentSchema = z.object({
  id: z.string().min(1),
  ply: z.number().int().positive(),
  headline: z.string().min(1).max(180),
  why: z.string().min(1).max(500),
  whyNotPlayed: z.string().max(400).default(""),
  betterPlan: z.string().max(400).default(""),
  plan: z.string().max(400).default(""),
  fact_refs: z.array(z.string().min(1)).min(1),
});

const DraftGameDigestSchema = z.object({
  summary: z.string().min(1).max(400),
  takeaway: z.string().max(300).default(""),
  moments: z.array(DraftDigestMomentSchema).min(1),
});

export interface FinalDigestMoment {
  readonly id: string;
  readonly ply: number;
  readonly headline: string;
  readonly why: string;
  readonly whyNotPlayed: string;
  readonly betterPlan: string;
  readonly plan: string;
  readonly fact_refs: readonly string[];
  readonly status: "verified" | "repaired" | "fallback";
  readonly reasons?: readonly string[];
}

export interface GameDigestPayload {
  readonly summary: string;
  readonly takeaway: string;
  readonly model: string;
  readonly source: AiSource;
  readonly estimatedInputTokens: number;
  readonly estimatedOutputTokens: number;
  readonly estimatedNeurons: number;
  readonly fallbackReason?: string;
  readonly moments: readonly FinalDigestMoment[];
}

function buildGoogleEndpoint(config: AppConfig, model: ByoGoogleModel): string {
  return config.AI_GATEWAY_BASE_URL
    ? `${config.AI_GATEWAY_BASE_URL.replace(/\/$/, "")}/google-ai-studio/v1beta/models/${model}:generateContent`
    : `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`;
}

function extractWorkersAiText(out: unknown): string | null {
  if (!out || typeof out !== "object") return null;
  const obj = out as {
    response?: unknown;
    choices?: { message?: { content?: unknown; reasoning_content?: unknown } }[];
  };
  const msg = obj.choices?.[0]?.message;
  // Guard OmniRoute#19076: read content ?? reasoning_content
  if (typeof msg?.content === "string" && msg.content.trim()) return msg.content;
  if (typeof msg?.reasoning_content === "string" && msg.reasoning_content.trim()) return msg.reasoning_content;
  if (typeof obj.response === "string" && obj.response.trim()) return obj.response;
  return null;
}

function extractJsonObject(rawText: string): unknown | null {
  const fenced = rawText.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = (fenced?.[1] ?? rawText).trim();
  const start = candidate.indexOf("{");
  const end = candidate.lastIndexOf("}");
  if (start === -1 || end === -1 || end <= start) return null;
  try {
    return JSON.parse(candidate.slice(start, end + 1)) as unknown;
  } catch {
    return null;
  }
}

function parseDraftJson(rawText: string): DraftCoachingNote | null {
  const parsed = extractJsonObject(rawText);
  if (!parsed) return null;
  const res = DraftNoteSchema.safeParse(parsed);
  return res.success ? res.data : null;
}

function parseDigestJson(rawText: string): DraftGameDigest | null {
  const parsed = extractJsonObject(rawText);
  if (!parsed) return null;
  const res = DraftGameDigestSchema.safeParse(parsed);
  return res.success ? res.data : null;
}

function parseSingleMomentJson(rawText: string): DraftDigestMoment | null {
  const parsed = extractJsonObject(rawText);
  if (!parsed) return null;
  const res = DraftDigestMomentSchema.safeParse(parsed);
  return res.success ? res.data : null;
}

function buildGoogleBody(system: string | null, user: string, model: ByoGoogleModel, maxTokens: number): Record<string, unknown> {
  const isGemma = model.startsWith("gemma-");
  const generationConfig: Record<string, unknown> = {
    maxOutputTokens: isGemma ? Math.max(maxTokens, 1600) : maxTokens,
    temperature: 0.2,
  };
  if (!isGemma) {
    generationConfig.responseMimeType = "application/json";
  }
  // Live Dec 2026 verification: gemini-3.5-flash-lite rejects thinkingBudget: 0 with HTTP 400;
  // thinkingLevel: "MINIMAL" succeeds with 0 thinking tokens overhead.
  if (model === "gemini-3.5-flash-lite") {
    generationConfig.thinkingConfig = { thinkingLevel: "MINIMAL" };
  }
  const body: Record<string, unknown> = {
    contents: [{ role: "user", parts: [{ text: user }] }],
    generationConfig,
  };
  if (system && !isGemma) {
    body.systemInstruction = { parts: [{ text: system }] };
  } else if (system) {
    body.contents = [{ role: "user", parts: [{ text: `${system}\n\n${user}` }] }];
  }
  return body;
}

function byoModelChain(preferred?: string | null): ByoGoogleModel[] {
  const clean = BYO_GOOGLE_MODELS.find((m) => m === preferred);
  const dailyDefaults: ByoGoogleModel[] = ["gemini-3.5-flash-lite", "gemma-4-31b-it", "gemma-4-26b-a4b-it"];
  if (!clean) return dailyDefaults;
  return [clean, ...dailyDefaults.filter((m) => m !== clean)];
}

/** Validates a user's Google AI Studio key against the chosen model without storing it anywhere. */
export async function testGoogleApiKey(args: {
  readonly apiKey: string;
  readonly model?: string | null;
  readonly config: AppConfig;
  readonly fetchImpl?: typeof fetch;
}): Promise<{ readonly ok: boolean; readonly model: ByoGoogleModel; readonly status: number; readonly message: string }> {
  const fetchImpl = args.fetchImpl ?? fetch;
  const model: ByoGoogleModel = BYO_GOOGLE_MODELS.find((m) => m === args.model) ?? "gemma-4-31b-it";
  const endpoint = buildGoogleEndpoint(args.config, model);
  try {
    const res = await fetchImpl(endpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-goog-api-key": args.apiKey.trim(),
      },
      body: JSON.stringify(buildGoogleBody(null, 'Reply strictly JSON: {"ok":true}', model, 32)),
      signal: AbortSignal.timeout(12_000),
    });
    if (!res.ok) {
      const errText = await res.text().catch(() => "");
      const hint =
        res.status === 400 || res.status === 401 || res.status === 403
          ? "Key was rejected by Google AI Studio. Check you copied the full key."
          : res.status === 429
            ? `Rate limit hit on ${model}. Try Gemma 4 31B or wait a minute.`
            : `Google AI Studio returned HTTP ${res.status}.`;
      return { ok: false, model, status: res.status, message: errText.includes("API_KEY_INVALID") ? "Invalid API key." : hint };
    }
    return { ok: true, model, status: res.status, message: `Connected to ${model} (key stays only in your browser).` };
  } catch (err) {
    return {
      ok: false,
      model,
      status: 0,
      message: err instanceof Error ? err.message : "Could not reach Google AI Studio.",
    };
  }
}

/** Builds a compact, FEN-free TRACE-Chess prompt so LLMs never parse raw board strings. */
export function buildGroundedPrompt(packet: EvidencePacket, question: string | null): string {
  const rep =
    packet.repertoireMatch ??
    (packet.deviation.kind !== "none" ? packet.deviation.expected : null);
  const compactEvidence = {
    sideToMove: packet.sideToMove,
    deviation: packet.deviation,
    study: rep
      ? {
          studyId: rep.studyId,
          chapterId: rep.chapterId,
          chapterName: rep.chapterName,
          expectedSan: rep.expectedSan,
          notesVerbatim: rep.notesVerbatim,
        }
      : null,
    engineLines: packet.engine.lines.map((l) => ({
      id: l.id,
      pvSan: l.pvSan.slice(0, 8),
      score: l.score,
    })),
    winPctLoss: packet.engine.winPctLoss,
    motifs: packet.motifs,
    humanStats: packet.humanStats,
  };

  return [
    "You are a concise chess coach. Narrate ONLY facts present in EVIDENCE below.",
    "Never invent moves, squares, stats, or tactics not backed by engineLines or study.notesVerbatim.",
    "Return strictly valid JSON matching: { text, claims: { citedMoves, citedSquares, evalVerdict, tacticClaims: [{ description, backing }] } }.",
    question ? `PLAYER QUESTION: ${question}` : "TASK: Explain the key lesson and what the Player should play based on their Study and engine lines.",
    `EVIDENCE: ${JSON.stringify(compactEvidence)}`,
  ].join("\n");
}

function makeFallbackMoment(m: KeyMoment, reasons?: readonly string[]): FinalDigestMoment {
  const isOppDev = m.facts.some((f) => f.code === "OPP_DEV");
  return {
    id: m.id,
    ply: m.ply,
    headline:
      m.judgment === "Study"
        ? isOppDev
          ? `New opponent move at move ${m.moveNumber}`
          : `Outside your Study at move ${m.moveNumber}`
        : `${m.judgment} at move ${m.moveNumber} (${m.playedSan})`,
    why: m.deterministicFallback,
    whyNotPlayed:
      m.whyNotPlayedFallback ??
      (isOppDev
        ? `Opponent chose ${m.playedSan}, stepping off your Study line.`
        : m.winPctLoss >= 3
          ? `${m.playedSan} dropped roughly ${Math.round(m.winPctLoss)}% winning chances.`
          : `${m.playedSan} left your Study line.`),
    betterPlan:
      m.betterPlanFallback ??
      (m.studyExpected
        ? `Play ${m.studyExpected} to follow your Study.`
        : m.bestSan && m.bestSan !== m.playedSan
          ? `Try ${m.bestSan} instead${m.witnessPv.length > 1 ? ` (line: ${m.witnessPv.slice(0, 4).join(" ")})` : ""}.`
          : "Keep checking opponent threats before moving."),
    plan: m.bestSan ? `Focus on ${m.bestSan} next time.` : "Keep checking threats before moving.",
    fact_refs: m.facts.map((f) => f.id),
    status: "fallback",
    reasons,
  };
}

function makeFallbackDigest(ctx: DigestPromptContext, model: string, reason: string): GameDigestPayload {
  const mySide = ctx.playerColor === "white" ? ctx.scoreSummary.white : ctx.scoreSummary.black;
  const counts = [
    mySide.blunder > 0 ? `${mySide.blunder} blunder${mySide.blunder === 1 ? "" : "s"}` : "",
    mySide.mistake > 0 ? `${mySide.mistake} mistake${mySide.mistake === 1 ? "" : "s"}` : "",
    mySide.inaccuracy > 0 ? `${mySide.inaccuracy} inaccurac${mySide.inaccuracy === 1 ? "y" : "ies"}` : "",
  ].filter(Boolean);
  const accPart = mySide.accuracy !== null ? `${mySide.accuracy}% accuracy` : "game loaded";
  return {
    summary: counts.length > 0 ? `${accPart} with ${counts.join(", ")}. Review these key moments.` : `${accPart}. Here are the main moments to check.`,
    takeaway: ctx.moments[0]?.bestSan
      ? `Revisit move ${ctx.moments[0].moveNumber} (${ctx.moments[0].bestSan}) first.`
      : "Compare your opening moves against your Studies.",
    model,
    source: "deterministic_template",
    estimatedInputTokens: 0,
    estimatedOutputTokens: 0,
    estimatedNeurons: 0,
    fallbackReason: reason,
    moments: ctx.moments.map((m) => makeFallbackMoment(m)),
  };
}

/**
 * Tier 1 One-Shot Compact Batch Digest with 3-tier escalation:
 * Attempt 1 (Batch DSL) -> Attempt 2 (Single-moment repair only for failures) -> Attempt 3 (Deterministic VerifiedFact fallback).
 */
export async function generateGameDigest(args: {
  readonly context: DigestPromptContext;
  readonly config: AppConfig;
  readonly ai?: WorkersAiBinding;
  readonly byoGoogleApiKey?: string | null;
  readonly byoModel?: string | null;
  readonly sessionAffinity?: string;
  readonly fetchImpl?: typeof fetch;
}): Promise<GameDigestPayload> {
  const { context, config, ai, byoGoogleApiKey, byoModel, fetchImpl = fetch } = args;
  const dsl = serializeCompactDigestDsl(context);
  const workersModel = resolveWorkersAiModel(config.WORKERS_AI_MODEL);
  const estIn = estimateTokens(dsl.fullPrompt);

  type Runner = {
    source: AiSource;
    model: string;
    call: (system: string | null, user: string, maxTokens: number) => Promise<string | null>;
  };

  const runners: Runner[] = [];
  if (byoGoogleApiKey) {
    for (const gm of byoModelChain(byoModel)) {
      runners.push({
        source: "byo_google_ai_studio",
        model: gm,
        call: async (system, user, maxTokens) => {
          const res = await fetchImpl(buildGoogleEndpoint(config, gm), {
            method: "POST",
            headers: { "Content-Type": "application/json", "x-goog-api-key": byoGoogleApiKey },
            body: JSON.stringify(buildGoogleBody(system, user, gm, maxTokens)),
            signal: AbortSignal.timeout(30_000),
          });
          if (!res.ok) throw new Error(`HTTP ${res.status}`);
          const json = (await res.json()) as {
            candidates?: { content?: { parts?: { text?: string }[] } }[];
          };
          return json.candidates?.[0]?.content?.parts?.[0]?.text ?? null;
        },
      });
    }
  }
  if (ai) {
    runners.push({
      source: "cloudflare_workers_ai",
      model: workersModel,
      call: async (system, user, maxTokens) => {
        const messages = system
          ? [
              { role: "system", content: system },
              { role: "user", content: user },
            ]
          : [{ role: "user", content: user }];
        const out = await ai.run(workersModel, {
          messages,
          max_completion_tokens: maxTokens,
          temperature: 0.2,
          response_format: { type: "json_object" },
          chat_template_kwargs: { enable_thinking: false },
          ...(args.sessionAffinity ? { sessionAffinity: args.sessionAffinity } : {}),
        });
        return extractWorkersAiText(out);
      },
    });
  }

  let lastReason = "No AI provider configured; using verified deterministic facts.";
  for (const runner of runners) {
    try {
      const raw = await runner.call(dsl.system, dsl.user, 1400);
      if (!raw) {
        lastReason = `${runner.model}: empty response`;
        continue;
      }
      const parsed = parseDigestJson(raw);
      if (!parsed) {
        lastReason = `${runner.model}: invalid JSON format`;
        continue;
      }

      let estOut = estimateTokens(raw);
      let repairIn = 0;
      const check = verifyGameDigest({
        draft: parsed,
        moments: context.moments,
        explorerAvailable: context.explorerAvailable,
      });

      const finalById = new Map<string, FinalDigestMoment>();
      for (const p of check.passed) {
        finalById.set(p.id, {
          ...p,
          whyNotPlayed: p.whyNotPlayed ?? "",
          betterPlan: p.betterPlan ?? "",
          status: "verified",
        });
      }

      // Attempt 2: targeted single-moment repair ONLY for rejected moments
      for (const fail of check.failed) {
        const repairPrompt = buildMomentRepairPrompt({ moment: fail.moment, reasons: fail.reasons });
        repairIn += estimateTokens(repairPrompt);
        try {
          const repairRaw = await runner.call(null, repairPrompt, 320);
          if (repairRaw) {
            estOut += estimateTokens(repairRaw);
            const repaired = parseSingleMomentJson(repairRaw);
            if (
              repaired &&
              verifyDigestMoment({
                draft: repaired,
                moment: fail.moment,
                explorerAvailable: context.explorerAvailable,
              }).ok
            ) {
              finalById.set(fail.moment.id, {
                ...repaired,
                id: fail.moment.id,
                ply: fail.moment.ply,
                whyNotPlayed: repaired.whyNotPlayed ?? "",
                betterPlan: repaired.betterPlan ?? "",
                status: "repaired",
              });
              continue;
            }
          }
        } catch {
          // Fall through cleanly to deterministic VerifiedFact fallback.
        }
        finalById.set(fail.moment.id, makeFallbackMoment(fail.moment, fail.reasons));
      }

      const ordered = context.moments.map((km) => finalById.get(km.id) ?? makeFallbackMoment(km));
      const totalIn = estIn + repairIn;
      const neurons =
        runner.source === "cloudflare_workers_ai"
          ? estimateNeurons({ model: runner.model, inputTokens: totalIn, outputTokens: estOut })
          : 0;

      return {
        summary: parsed.summary,
        takeaway: parsed.takeaway,
        model: runner.model,
        source: runner.source,
        estimatedInputTokens: totalIn,
        estimatedOutputTokens: estOut,
        estimatedNeurons: neurons,
        moments: ordered,
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : "provider error";
      if (/\b(?:4006|410|429)\b/.test(msg)) {
        lastReason = `${runner.model} quota/availability limit (${msg})`;
      } else {
        lastReason = `${runner.model}: ${msg}`;
      }
    }
  }

  return makeFallbackDigest(context, workersModel, lastReason);
}

/** Tier 2 opt-in single-turn grounded Q&A (zero multi-turn agent loops). */
export async function generateGroundedCoaching(args: {
  readonly packet: EvidencePacket;
  readonly question: string | null;
  readonly config: AppConfig;
  readonly ai?: WorkersAiBinding;
  readonly byoGoogleApiKey: string | null;
  readonly byoModel?: string | null;
  readonly fetchImpl?: typeof fetch;
}): Promise<CoachingResult> {
  const { packet, question, config, ai, byoGoogleApiKey, byoModel, fetchImpl = fetch } = args;
  const prompt = buildGroundedPrompt(packet, question);
  const attempts: { source: AiSource; run: () => Promise<DraftCoachingNote | null> }[] = [];

  if (byoGoogleApiKey) {
    for (const gm of byoModelChain(byoModel)) {
      attempts.push({
        source: "byo_google_ai_studio",
        run: async () => {
          const res = await fetchImpl(buildGoogleEndpoint(config, gm), {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              "x-goog-api-key": byoGoogleApiKey,
            },
            body: JSON.stringify(buildGoogleBody(null, prompt, gm, 480)),
            signal: AbortSignal.timeout(20_000),
          });
          if (!res.ok) return null;
          const json = (await res.json()) as {
            candidates?: { content?: { parts?: { text?: string }[] } }[];
          };
          const text = json.candidates?.[0]?.content?.parts?.[0]?.text;
          return text ? parseDraftJson(text) : null;
        },
      });
    }
  }

  if (ai) {
    const model = resolveWorkersAiModel(config.WORKERS_AI_MODEL);
    attempts.push({
      source: "cloudflare_workers_ai",
      run: async () => {
        const out = await ai.run(model, {
          messages: [{ role: "user", content: prompt }],
          max_completion_tokens: 480,
          temperature: 0.2,
          response_format: { type: "json_object" },
          chat_template_kwargs: { enable_thinking: false },
        });
        const text = extractWorkersAiText(out);
        return text ? parseDraftJson(text) : null;
      },
    });
  }

  const blockReasons: string[] = [];
  let lastSource: AiSource = "deterministic_template";

  for (const attempt of attempts) {
    lastSource = attempt.source;
    try {
      const draft = await attempt.run();
      if (!draft) {
        blockReasons.push(`${attempt.source}: empty or invalid JSON response`);
        continue;
      }
      const verdict = verifyCoachingNote({ draft, packet, source: attempt.source });
      if (verdict.kind === "pass") {
        return { kind: "verified", text: draft.text, verdict };
      }
      blockReasons.push(...verdict.reasons);
    } catch (err) {
      blockReasons.push(`${attempt.source}: ${err instanceof Error ? err.message : "provider error"}`);
    }
  }

  const fallbackText = renderDeterministicNote(packet);
  return {
    kind: "fallback",
    text: fallbackText,
    verdict: {
      kind: "blocked",
      source: lastSource,
      reasons: blockReasons.length > 0 ? blockReasons : ["No AI provider configured; served deterministic Evidence Packet note."],
      fallbackText,
    },
  };
}
