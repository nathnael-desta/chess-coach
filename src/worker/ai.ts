import { z } from "zod";
import { renderDeterministicNote } from "../domain/evidence.js";
import { verifyCoachingNote } from "../domain/faithfulness.js";
import type {
  AiSource,
  CoachingResult,
  DraftCoachingNote,
  EvidencePacket,
} from "../domain/types.js";
import type { AppConfig, WorkersAiBinding } from "./env.js";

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

function parseDraftJson(rawText: string): DraftCoachingNote | null {
  const fenced = rawText.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = (fenced?.[1] ?? rawText).trim();
  try {
    const parsed: unknown = JSON.parse(candidate);
    const res = DraftNoteSchema.safeParse(parsed);
    return res.success ? res.data : null;
  } catch {
    return null;
  }
}

export async function generateGroundedCoaching(args: {
  readonly packet: EvidencePacket;
  readonly question: string | null;
  readonly config: AppConfig;
  readonly ai?: WorkersAiBinding;
  readonly byoGoogleApiKey: string | null;
  readonly fetchImpl?: typeof fetch;
}): Promise<CoachingResult> {
  const { packet, question, config, ai, byoGoogleApiKey, fetchImpl = fetch } = args;
  const prompt = buildGroundedPrompt(packet, question);
  const attempts: { source: AiSource; run: () => Promise<DraftCoachingNote | null> }[] = [];

  if (byoGoogleApiKey) {
    attempts.push({
      source: "byo_google_ai_studio",
      run: async () => {
        const endpoint = config.AI_GATEWAY_BASE_URL
          ? `${config.AI_GATEWAY_BASE_URL.replace(/\/$/, "")}/google-ai-studio/v1beta/models/gemini-2.5-flash:generateContent`
          : "https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent";
        const res = await fetchImpl(endpoint, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "x-goog-api-key": byoGoogleApiKey,
          },
          body: JSON.stringify({
            contents: [{ parts: [{ text: prompt }] }],
            generationConfig: { responseMimeType: "application/json" },
          }),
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

  if (ai) {
    attempts.push({
      source: "cloudflare_workers_ai",
      run: async () => {
        const out = (await ai.run("@cf/meta/llama-3.1-8b-instruct", {
          messages: [{ role: "user", content: prompt }],
          max_tokens: 450,
        })) as { response?: string };
        return typeof out?.response === "string" ? parseDraftJson(out.response) : null;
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
