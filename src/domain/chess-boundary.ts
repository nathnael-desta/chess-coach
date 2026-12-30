import { Chess } from "chessops/chess";
import { makeFen, parseFen } from "chessops/fen";
import { parseComment, parsePgn, startingPosition } from "chessops/pgn";
import { parseSan } from "chessops/san";
import type {
  Color,
  EngineScore,
  MoverWinPct,
  PositionKey,
  SanMove,
  StudyAnnotation,
  ValidatedFen,
  WhiteCp,
} from "./types.js";

const MAX_PIECES = 32;

export function countPieces(fen: string): number {
  const placement = fen.split(" ")[0] ?? "";
  let total = 0;
  for (const ch of placement) {
    if ("pnbrqkPNBRQK".includes(ch)) total++;
  }
  return total;
}

export function validateFen(rawFen: string): ValidatedFen | { readonly error: string } {
  const trimmed = rawFen.trim();
  const pieces = countPieces(trimmed);
  if (pieces === 0 || pieces > MAX_PIECES) {
    return { error: `Invalid piece count: ${pieces} (must be 1..${MAX_PIECES})` };
  }
  const setup = parseFen(trimmed);
  if (setup.isErr) {
    return { error: `Invalid FEN syntax: ${setup.error.message}` };
  }
  const pos = Chess.fromSetup(setup.value);
  if (pos.isErr) {
    return { error: `Illegal chess position: ${pos.error.message}` };
  }
  const normalized = makeFen(pos.value.toSetup());
  return normalized as ValidatedFen;
}

export function isValidatedFen(value: string): value is ValidatedFen {
  return typeof validateFen(value) === "string";
}

export function toPositionKey(fen: ValidatedFen): PositionKey {
  const setup = parseFen(fen).unwrap();
  const pos = Chess.fromSetup(setup).unwrap();
  return makeFen(pos.toSetup(), { epd: true }) as PositionKey;
}

export function asWhiteCp(value: number): WhiteCp {
  if (!Number.isFinite(value)) {
    throw new Error(`Invalid WhiteCp value: ${value}`);
  }
  return value as WhiteCp;
}

const LILA_CEILING = 1000;

export function whiteWinPct(whiteCp: WhiteCp): number {
  const ceiled = Math.max(-LILA_CEILING, Math.min(LILA_CEILING, whiteCp));
  return 50 + 50 * (2 / (1 + Math.exp(-0.00368208 * ceiled)) - 1);
}

export function toMoverWinPct(whiteCp: WhiteCp, mover: Color): MoverWinPct {
  const w = whiteWinPct(whiteCp);
  return (mover === "white" ? w : 100 - w) as MoverWinPct;
}

export function scoreToMoverWinPct(score: EngineScore, mover: Color): MoverWinPct {
  if (score.kind === "cp") {
    return toMoverWinPct(score.whiteCp, mover);
  }
  const whiteMateCp = asWhiteCp(score.whiteSign * LILA_CEILING);
  return toMoverWinPct(whiteMateCp, mover);
}

export interface ParsedRepertoire {
  readonly nodes: Map<PositionKey, StudyAnnotation>;
  readonly chapters: { readonly chapterId: string; readonly chapterName: string; readonly nodeCount: number }[];
  readonly skippedInvalid: number;
}

export function parseRepertoirePgn(pgn: string, studyId: string): ParsedRepertoire {
  const games = parsePgn(pgn);
  const nodes = new Map<PositionKey, StudyAnnotation>();
  const chapters: { chapterId: string; chapterName: string; nodeCount: number }[] = [];
  let skippedInvalid = 0;

  games.forEach((game, idx) => {
    const startRes = startingPosition(game.headers);
    if (startRes.isErr) {
      skippedInvalid++;
      return;
    }
    const startPos = startRes.value;
    const startFen = makeFen(startPos.toSetup());
    if (countPieces(startFen) > MAX_PIECES) {
      skippedInvalid++;
      return;
    }

    const chapterId = game.headers.get("ChapterId") ?? `${studyId}-ch-${idx + 1}`;
    const chapterName =
      game.headers.get("ChapterName") ??
      game.headers.get("Event") ??
      `Chapter ${idx + 1}`;
    let nodeCount = 0;

    const visit = (pos: Chess, moveNode: typeof game.moves): void => {
      for (const child of moveNode.children) {
        const move = parseSan(pos, child.data.san);
        if (!move) {
          skippedInvalid++;
          continue;
        }
        const key = makeFen(pos.toSetup(), { epd: true }) as PositionKey;
        const notesVerbatim: string[] = [];
        const shapes: string[] = [];
        for (const rawComment of child.data.comments ?? []) {
          const parsed = parseComment(rawComment);
          if (parsed.text.trim()) notesVerbatim.push(parsed.text.trim());
          for (const shape of parsed.shapes ?? []) {
            shapes.push(shapeToTag(shape));
          }
        }
        const nags = [...(child.data.nags ?? [])];
        const existing = nodes.get(key);
        if (!existing) {
          nodes.set(key, {
            studyId,
            chapterId,
            chapterName,
            expectedSan: child.data.san as SanMove,
            notesVerbatim,
            shapes,
            nags,
          });
          nodeCount++;
        } else if (existing.expectedSan === child.data.san) {
          const mergedNotes = [...new Set([...existing.notesVerbatim, ...notesVerbatim])];
          const mergedShapes = [...new Set([...existing.shapes, ...shapes])];
          const mergedNags = [...new Set([...existing.nags, ...nags])];
          nodes.set(key, {
            ...existing,
            notesVerbatim: mergedNotes,
            shapes: mergedShapes,
            nags: mergedNags,
          });
        }
        const nextPos = pos.clone();
        nextPos.play(move);
        visit(nextPos, child);
      }
    };

    visit(startPos, game.moves);
    chapters.push({ chapterId, chapterName, nodeCount });
  });

  return { nodes, chapters, skippedInvalid };
}

function shapeToTag(shape: { color: string; from: number; to: number }): string {
  const colorCode =
    shape.color === "green"
      ? "G"
      : shape.color === "red"
        ? "R"
        : shape.color === "blue"
          ? "B"
          : "Y";
  const sq = (s: number) => `${"abcdefgh"[s & 7]}${(s >> 3) + 1}`;
  return `${colorCode}${sq(shape.from)}${shape.from === shape.to ? "" : sq(shape.to)}`;
}
