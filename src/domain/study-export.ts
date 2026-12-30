const GLYPH_TO_NAG: readonly (readonly [string, string])[] = [
  ["‼", "$3"],
  ["⁇", "$4"],
  ["⁉", "$5"],
  ["⁈", "$6"],
  ["!", "$1"],
  ["?", "$2"],
  ["□", "$7"],
  ["=", "$10"],
  ["∞", "$13"],
  ["⩲", "$14"],
  ["⩱", "$15"],
  ["±", "$16"],
  ["∓", "$17"],
  ["+−", "$18"],
  ["−+", "$19"],
];

export function sanitizeLichessPgnText(raw: string): string {
  let out = raw;
  for (const [glyph, nag] of GLYPH_TO_NAG) {
    out = out.split(glyph).join(` ${nag}`);
  }
  return out.replace(/[ \t]{2,}/g, " ").trim();
}

export function buildGamebookChapterPgn(args: {
  readonly event: string;
  readonly white: string;
  readonly black: string;
  readonly moves: readonly { readonly san: string; readonly comment?: string; readonly shapes?: readonly string[]; readonly nags?: readonly number[] }[];
}): string {
  const headers = [
    `[Event "${args.event.replaceAll('"', "'")}"]`,
    `[White "${args.white.replaceAll('"', "'")}"]`,
    `[Black "${args.black.replaceAll('"', "'")}"]`,
    `[Result "*"]`,
  ];

  const body: string[] = [];
  args.moves.forEach((m, i) => {
    const moveNum = Math.floor(i / 2) + 1;
    if (i % 2 === 0) body.push(`${moveNum}. ${sanitizeLichessPgnText(m.san)}`);
    else body.push(sanitizeLichessPgnText(m.san));

    if (m.nags && m.nags.length > 0) {
      for (const n of m.nags) body.push(`$${n}`);
    }

    const commentParts: string[] = [];
    if (m.comment && m.comment.trim()) commentParts.push(m.comment.trim().replace(/[{}]/g, ""));
    if (m.shapes && m.shapes.length > 0) commentParts.push(`[%cal ${m.shapes.join(",")}]`);
    if (commentParts.length > 0) body.push(`{ ${commentParts.join(" ")} }`);
  });

  body.push("*");
  return `${headers.join("\n")}\n\n${body.join(" ")}\n`;
}

export const LICHESS_MAX_STUDY_CHAPTERS = 64;

export interface StudyImportCheck {
  readonly ok: boolean;
  readonly error: string | null;
  readonly chapterOverflow: boolean;
}

/** Handles Lichess lila#17737 where import-pgn past 64 chapters returns HTTP 200 with JSON error. */
export function checkStudyImportResponse(status: number, bodyText: string): StudyImportCheck {
  if (status < 200 || status >= 300) {
    return {
      ok: false,
      error: `HTTP ${status}: ${bodyText.slice(0, 200)}`,
      chapterOverflow: status === 400 && /64|chapter/i.test(bodyText),
    };
  }
  try {
    const parsed: unknown = JSON.parse(bodyText);
    if (parsed && typeof parsed === "object" && "error" in parsed && typeof parsed.error === "string") {
      return {
        ok: false,
        error: parsed.error,
        chapterOverflow: /64|chapter|limit|max/i.test(parsed.error),
      };
    }
  } catch {
    // Non-JSON 204/text response is valid success.
  }
  return { ok: true, error: null, chapterOverflow: false };
}
