import { validateFen } from "../../domain/chess-boundary.js";
import type { EngineAnalysis, EngineLine, EngineScore, SanMove } from "../../domain/types.js";
import { uciToSan } from "../../domain/lila-scoring.js";

interface RawUciLine {
  readonly multipv: number;
  readonly depth: number;
  readonly pvUci: string[];
  readonly score: EngineScore;
  readonly wdl?: readonly [number, number, number];
}

function parseUciInfoLine(line: string, turn: "white" | "black"): RawUciLine | null {
  if (!line.startsWith("info ") || !line.includes(" pv ")) return null;
  const depthMatch = line.match(/\bdepth (\d+)/);
  const mpvMatch = line.match(/\bmultipv (\d+)/);
  const cpMatch = line.match(/\bscore cp (-?\d+)/);
  const mateMatch = line.match(/\bscore mate (-?\d+)/);
  const wdlMatch = line.match(/\bwdl (\d+) (\d+) (\d+)/);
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
  const wdl = wdlMatch
    ? ([Number(wdlMatch[1]), Number(wdlMatch[2]), Number(wdlMatch[3])] as const)
    : undefined;
  return { multipv, depth, pvUci, score, wdl };
}

/**
 * Runs capped single-threaded Stockfish 19 Lite WASM inside a dedicated Web Worker.
 * Uses `go nodes <N>` + hard JS `stop` watchdog to prevent the stockfish.js#124 bare `go depth 16` hang.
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
  const nodeBudget = args.pass === 1 ? 60_000 : 350_000;
  const softStopMs = args.pass === 1 ? 1_200 : 3_200;
  const hardKillMs = softStopMs + 4_000;
  const multipvCount = args.pass === 1 ? 1 : 3;

  return new Promise((resolve, reject) => {
    let worker: Worker | null = null;
    const latest = new Map<number, RawUciLine>();
    let finished = false;
    let stopSent = false;

    const sendStop = () => {
      if (finished || stopSent) return;
      stopSent = true;
      worker?.postMessage("stop");
    };

    const softTimer = window.setTimeout(sendStop, softStopMs);
    const hardTimer = window.setTimeout(() => {
      if (finished) return;
      if (latest.size > 0) finish();
      else finish(new Error("Stockfish analysis timed out."));
    }, hardKillMs);

    const onVisChange = () => {
      if (document.hidden) sendStop();
    };
    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", onVisChange);
    }

    const finish = (err?: Error) => {
      if (finished) return;
      finished = true;
      window.clearTimeout(softTimer);
      window.clearTimeout(hardTimer);
      if (typeof document !== "undefined") {
        document.removeEventListener("visibilitychange", onVisChange);
      }
      worker?.terminate();
      if (err) {
        reject(err);
        return;
      }
      const lines: EngineLine[] = [...latest.entries()]
        .sort(([a], [b]) => a - b)
        .map(([idx, info]) => {
          const firstSan = uciToSan(validated, info.pvUci[0]);
          const pvSan = firstSan
            ? ([firstSan, ...info.pvUci.slice(1, 6)] as SanMove[])
            : (info.pvUci.slice(0, 6) as SanMove[]);
          return {
            id: `pv${idx}`,
            pvSan,
            score: info.score,
          };
        });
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
          worker?.postMessage(`setoption name Hash value 16`);
          worker?.postMessage(`setoption name MultiPV value ${multipvCount}`);
          worker?.postMessage(`setoption name UCI_ShowWDL value true`);
          worker?.postMessage("isready");
        } else if (line === "readyok") {
          worker?.postMessage(`position fen ${validated}`);
          worker?.postMessage(`go nodes ${nodeBudget}`);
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
