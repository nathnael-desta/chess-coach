import type { KeyMoment } from "./facts.js";
import type { GameScoreSummary } from "./lila-scoring.js";
import type { Color } from "./types.js";

/** Byte-identical static prefix across all digest calls for Workers AI prefix caching. */
export const STATIC_DIGEST_PREFIX = [
  "Role: Calm, encouraging chess coach for club players.",
  "Task: Translate ONLY the verified Facts below into concise JSON so the player has upfront answers for every turning point. Never invent moves, pieces, squares, evaluations, or popularity stats absent from Facts.",
  "Rules:",
  "1. Every moment must cite >=1 valid fact_refs ID from that moment's Facts.",
  "2. Only quote moves listed in played, best, expected, or pv.",
  "3. Only use tactical words (fork, pin, skewer, hanging, overloaded, discovered attack, trapped, back-rank, passed pawn, pawn break, bishop pair, open file) when that exact fact code is present.",
  "4. Include whyNotPlayed (1 short sentence on why to avoid played move) and betterPlan (1 short sentence on what to play instead and why).",
  "5. Keep language plain, calm, and practical (<=2 short sentences per field).",
  '6. Return strictly JSON: {"summary":"...","takeaway":"...","moments":[{"id":"M1","ply":N,"headline":"...","why":"...","whyNotPlayed":"...","betterPlan":"...","plan":"...","fact_refs":["F1"]}]}',
].join("\n");

export interface DigestPromptContext {
  readonly speed: string;
  readonly playerColor: Color;
  readonly playerRating: number | null;
  readonly openingName: string | null;
  readonly scoreSummary: GameScoreSummary;
  readonly moments: readonly KeyMoment[];
  readonly explorerAvailable: boolean;
}

function fmtEval(cp: number | null, mate: number | null): string {
  if (mate !== null) return mate > 0 ? `#${mate}` : `-#${Math.abs(mate)}`;
  if (cp === null) return "n/a";
  const v = (cp / 100).toFixed(1);
  return cp >= 0 ? `+${v}` : v;
}

/** FEN-free Compact Fact DSL / TOON serializer (saves ~55% input tokens vs verbose JSON). */
export function serializeCompactDigestDsl(ctx: DigestPromptContext): {
  readonly system: string;
  readonly user: string;
  readonly fullPrompt: string;
} {
  const mySide = ctx.playerColor === "white" ? ctx.scoreSummary.white : ctx.scoreSummary.black;
  const header = [
    `G: ${ctx.speed} | you=${ctx.playerColor === "white" ? "W" : "B"}${ctx.playerRating ? ` (${ctx.playerRating})` : ""}`,
    `opening="${ctx.openingName ?? "Unknown"}"`,
    mySide.accuracy !== null ? `acc=${mySide.accuracy}%` : "acc=n/a",
    mySide.acpl !== null ? `acpl=${mySide.acpl}` : "",
    `explorer=${ctx.explorerAvailable ? "yes" : "no"}`,
  ]
    .filter(Boolean)
    .join(" | ");

  const lines: string[] = [header, `moments[${ctx.moments.length}]:`];
  for (const m of ctx.moments) {
    const mvLabel = `${m.moveNumber}${m.mover === "white" ? "." : "..."}${m.playedSan}`;
    const bestLabel = m.bestSan ?? "n/a";
    const ev = `${fmtEval(m.evalBeforeWhiteCp, null)}->${fmtEval(m.evalAfterWhiteCp, m.evalAfterMate)}`;
    const clock = m.clockSec !== null ? ` clk=${Math.round(m.clockSec)}s` : "";
    const spent = m.timeSpentSec !== null ? ` spent=${Math.round(m.timeSpentSec)}s` : "";
    lines.push(
      `${m.id} ply=${m.ply} tag=${m.judgment} move=${mvLabel} best=${bestLabel} win_drop=${Math.round(m.winPctLoss)}% eval=${ev}${clock}${spent}`,
    );
    if (m.witnessPv.length > 0) lines.push(`  pv="${m.witnessPv.join(" ")}"`);
    for (const f of m.facts) {
      const actors = f.actors.length > 0 ? ` actors=${f.actors.join(",")}` : "";
      const study = f.studyChapter ? ` study="${f.studyChapter}" expected=${f.studyExpected ?? ""}` : "";
      const note = f.studyNote ? ` note="${f.studyNote.slice(0, 120)}"` : "";
      lines.push(`  ${f.id} [${f.code}] ${f.plyScope}${actors}${study}${note} :: ${f.summary}`);
    }
  }

  const user = lines.join("\n");
  return {
    system: STATIC_DIGEST_PREFIX,
    user,
    fullPrompt: `${STATIC_DIGEST_PREFIX}\n\n${user}`,
  };
}

/** Verbose JSON baseline (used solely for token-economics benchmarking vs Compact DSL). */
export function serializeVerboseJsonBaseline(ctx: DigestPromptContext): string {
  return JSON.stringify(
    {
      instructions: STATIC_DIGEST_PREFIX,
      game: {
        speed: ctx.speed,
        playerColor: ctx.playerColor,
        playerRating: ctx.playerRating,
        openingName: ctx.openingName,
        accuracy: ctx.playerColor === "white" ? ctx.scoreSummary.white : ctx.scoreSummary.black,
        explorerAvailable: ctx.explorerAvailable,
      },
      moments: ctx.moments.map((m) => ({
        id: m.id,
        ply: m.ply,
        rootFen: m.rootFen,
        afterPlayedFen: m.afterPlayedFen,
        judgment: m.judgment,
        playedSan: m.playedSan,
        bestSan: m.bestSan,
        winPctLoss: m.winPctLoss,
        evalBeforeWhiteCp: m.evalBeforeWhiteCp,
        evalAfterWhiteCp: m.evalAfterWhiteCp,
        witnessPv: m.witnessPv,
        studyChapter: m.studyChapter,
        studyExpected: m.studyExpected,
        studyNote: m.studyNote,
        facts: m.facts,
      })),
    },
    null,
    2,
  );
}

/** Targeted single-moment repair prompt (~400 in / ~150 out tokens) — never regenerates the whole game. */
export function buildMomentRepairPrompt(args: {
  readonly moment: KeyMoment;
  readonly reasons: readonly string[];
}): string {
  const m = args.moment;
  const mvLabel = `${m.moveNumber}${m.mover === "white" ? "." : "..."}${m.playedSan}`;
  const factLines = m.facts.map((f) => `${f.id} [${f.code}]: ${f.summary}`).join("\n");
  return [
    "Fix ONE rejected coaching moment using ONLY the Facts below.",
    `Errors to fix: ${args.reasons.join("; ")}`,
    `Moment ${m.id} ply=${m.ply} tag=${m.judgment} move=${mvLabel} best=${m.bestSan ?? "n/a"} win_drop=${Math.round(m.winPctLoss)}% pv="${m.witnessPv.join(" ")}"`,
    factLines,
    'Return ONLY JSON: {"id":"' + m.id + '","ply":' + m.ply + ',"headline":"...","why":"...","whyNotPlayed":"...","betterPlan":"...","plan":"...","fact_refs":["F1"]}',
  ].join("\n");
}

/** Rough token estimator (~4 chars/token English/DSL). Always label output as estimated. */
export function estimateTokens(text: string): number {
  return Math.max(1, Math.ceil(text.length / 4));
}

/** Workers AI Neuron calculator from published Dec 2026 rates. */
export const WORKERS_AI_NEURON_RATES = {
  "@cf/google/gemma-4-26b-a4b-it": { inPerM: 9_091, outPerM: 27_273 },
  "@cf/zai-org/glm-4.7-flash": { inPerM: 5_500, outPerM: 36_400 },
  "@cf/mistralai/mistral-small-3.1-24b-instruct": { inPerM: 31_876, outPerM: 50_488 },
  "@cf/meta/llama-3.3-70b-instruct-fp8-fast": { inPerM: 26_668, outPerM: 204_805 },
} as const;

export function estimateNeurons(args: {
  readonly model: string;
  readonly inputTokens: number;
  readonly outputTokens: number;
}): number {
  const rate =
    WORKERS_AI_NEURON_RATES[args.model as keyof typeof WORKERS_AI_NEURON_RATES] ??
    WORKERS_AI_NEURON_RATES["@cf/google/gemma-4-26b-a4b-it"];
  return Number(((args.inputTokens * rate.inPerM + args.outputTokens * rate.outPerM) / 1_000_000).toFixed(2));
}
