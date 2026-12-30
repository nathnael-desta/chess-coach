import { validateFen } from "../../domain/chess-boundary.js";
import type { EngineAnalysis, EngineLine, EngineScore, SanMove } from "../../domain/types.js";

interface RawUciLine {
  readonly multipv: number;
  readonly depth: number;
  readonly pvUci: string[];
  readonly score: EngineScore;
}

function parseUciInfoLine(line: string, turn: "white" | "black"): RawUciLine | null {
  if (!line.startsWith("info ") || !line.includes(" pv ")) return null;
  const depthMatch = line.match(/\bdepth (\d+)/);
  const mpvMatch = line.match(/\bmultipv (\d+)/);
  const cpMatch = line.match(/\bscore cp (-?\d+)/);
  const mateMatch = line.match(/\bscore mate (-?\d+)/);
  const pvMatch = line.match(/\bpv ([a-h1-8qrbn ]+)/);
  if (!depthMatch || !pvMatch) return null;

  const depth = Number(depthMatch[1]);
  const multipv = mpvMatch ? Number(mpvMatch[1]) : 1;
  const pvUci = (pvMatch[1] ?? "").trim().split(/\s+/).filter(Boolean);
  const sign = turn === "white" ? 1 : -1;

  let score: EngineScore | null = null;
  if (mateMatch) {
    const m = Number(mateMatch[1]);
    score = {
      kind: "mate",
      mateIn: Math.max(1, Math.abs(m)),
      whiteSign: (m * sign >= 0 ? 1 : -1) as 1 | -1,
    };
  } else if (cpMatch) {
    score = {
      kind: "cp",
      whiteCp: (Number(cpMatch[1]) * sign) as never,
    };
  }
  if (!score) return null;
  return { multipv, depth, pvUci, score };
}

/**
 * Runs capped single-threaded Stockfish 19 Lite WASM inside a dedicated Web Worker.
 * Validates FEN first because invalid FENs make stockfish-19-lite-single.wasm exit(1).
 */
export function runStockfishInBrowser(args: {
  readonly fen: string;
  readonly pass: 1 | 2;
  readonly onProgress?: (text: string) => void;
}): Promise<EngineAnalysis> {
  const validated = validateFen(args.fen);
  if (typeof validated !== "string") {
    return Promise.reject(new Error(`Refused to send invalid FEN to Stockfish: ${validated.error}`));
  }

  const turn = validated.split(" ")[1] === "b" ? "black" : "white";
  const depthCap = args.pass === 1 ? 12 : 14;
  const movetime = args.pass === 1 ? 250 : 1200;
  const multipvCount = args.pass === 1 ? 1 : 3;

  return new Promise((resolve, reject) => {
    let worker: Worker | null = null;
    const latest = new Map<number, RawUciLine>();
    let finished = false;
    const timeoutId = window.setTimeout(() => {
      if (finished) return;
      finished = true;
      worker?.terminate();
      reject(new Error("Stockfish analysis timed out."));
    }, movetime + 8000);

    const finish = (err?: Error) => {
      if (finished) return;
      finished = true;
      window.clearTimeout(timeoutId);
      worker?.terminate();
      if (err) {
        reject(err);
        return;
      }
      const lines: EngineLine[] = [...latest.entries()]
        .sort(([a], [b]) => a - b)
        .map(([idx, info]) => ({
          id: `pv${idx}`,
          pvSan: info.pvUci as SanMove[],
          score: info.score,
        }));
      resolve({
        pass: args.pass,
        depth: Math.max(0, ...[...latest.values()].map((l) => l.depth)),
        lines,
        winPctLoss: 0,
      });
    };

    try {
      worker = new Worker("/engine/stockfish-19-lite-single.js");
      worker.onerror = (ev) => finish(new Error(ev.message || "Stockfish worker failed to load"));
      worker.onmessage = (ev) => {
        const line = String(ev.data ?? "");
        if (line === "uciok") {
          worker?.postMessage(`setoption name MultiPV value ${multipvCount}`);
          worker?.postMessage("isready");
        } else if (line === "readyok") {
          worker?.postMessage(`position fen ${validated}`);
          worker?.postMessage(`go depth ${depthCap} movetime ${movetime}`);
        } else if (line.startsWith("info ")) {
          const parsed = parseUciInfoLine(line, turn);
          if (parsed) {
            latest.set(parsed.multipv, parsed);
            args.onProgress?.(`Pass ${args.pass} · depth ${parsed.depth}`);
          }
        } else if (line.startsWith("bestmove ")) {
          finish();
        }
      };
      worker.postMessage("uci");
    } catch (err) {
      finish(err instanceof Error ? err : new Error("Failed to launch Stockfish Web Worker"));
    }
  });
}
