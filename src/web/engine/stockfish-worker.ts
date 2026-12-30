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

export interface LocalPlyEval {
  readonly ply: number;
  readonly score: EngineScore;
  readonly depth: number;
  readonly bestUci: string | null;
  readonly bestSan: SanMove | null;
}

/**
 * Sequential single-worker two-pass Stockfish 19 Lite sweep for unanalyzed games.
 * Skips early opening book hits & <=7-piece tablebase endgames, runs 60k nodes Pass 1
 * (~209ms/ply measured) then 250k nodes Pass 2 on large swings, pauses when tab is hidden.
 */
export async function runFullGameAnalysisInBrowser(args: {
  readonly plies: readonly { readonly ply: number; readonly fenBefore: string; readonly fenAfter: string; readonly positionKey: string }[];
  readonly ecoBookKeys?: Readonly<Record<string, readonly [string, string]>>;
  readonly signal?: AbortSignal;
  readonly onPly?: (ev: LocalPlyEval, done: number, total: number, pass: 1 | 2) => void;
}): Promise<LocalPlyEval[]> {
  const toAnalyze = args.plies.filter((p) => {
    const pieces = (p.fenAfter.split(" ")[0] ?? "").match(/[pnbrqkPNBRQK]/g)?.length ?? 32;
    if (pieces <= 7) return false;
    if (p.ply <= 8 && args.ecoBookKeys && args.ecoBookKeys[p.positionKey]) return false;
    return true;
  });
  if (toAnalyze.length === 0) return [];

  const worker = new Worker("/engine/stockfish-19-lite-single.js");
  let waiter: ((line: string) => boolean) | null = null;
  const collected: string[] = [];

  const waitFor = (pred: (line: string) => boolean, timeoutMs: number) =>
    new Promise<{ lines: string[]; timedOut: boolean }>((resolve) => {
      collected.length = 0;
      const timer = window.setTimeout(() => {
        waiter = null;
        try { worker.postMessage("stop"); } catch {}
        resolve({ lines: [...collected], timedOut: true });
      }, timeoutMs);
      waiter = (line) => {
        collected.push(line);
        if (pred(line)) {
          window.clearTimeout(timer);
          waiter = null;
          resolve({ lines: [...collected], timedOut: false });
          return true;
        }
        return false;
      };
    });

  worker.onmessage = (ev) => {
    const line = String(ev.data ?? "").trim();
    if (waiter) waiter(line);
  };

  const searchOne = async (fen: string, nodes: number, timeoutMs: number): Promise<{ score: EngineScore; depth: number; bestUci: string | null } | null> => {
    const validated = validateFen(fen);
    if (typeof validated !== "string") return null;
    const turn = validated.split(" ")[1] === "b" ? "black" : "white";
    worker.postMessage(`position fen ${validated}`);
    worker.postMessage(`go nodes ${nodes}`);
    const res = await waitFor((l) => l.startsWith("bestmove "), timeoutMs);
    let best: RawUciLine | null = null;
    let bestUci: string | null = null;
    for (const l of res.lines) {
      if (l.startsWith("info ")) {
        const parsed = parseUciInfoLine(l, turn);
        if (parsed && parsed.multipv === 1) best = parsed;
      } else if (l.startsWith("bestmove ")) {
        const tok = l.split(/\s+/)[1];
        if (tok && tok !== "(none)") bestUci = tok;
      }
    }
    if (!best) return null;
    return { score: best.score, depth: best.depth, bestUci };
  };

  const waitWhileHidden = async () => {
    while (typeof document !== "undefined" && document.hidden && !args.signal?.aborted) {
      await new Promise((r) => window.setTimeout(r, 400));
    }
  };

  try {
    worker.postMessage("uci");
    await waitFor((l) => l === "uciok", 5_000);
    worker.postMessage("setoption name Hash value 16");
    worker.postMessage("setoption name UCI_ShowWDL value true");
    worker.postMessage("isready");
    await waitFor((l) => l === "readyok", 5_000);

    const out = new Map<number, LocalPlyEval>();
    let prevCp = 15;
    const swingCandidates: { ply: number; fenBefore: string; fenAfter: string }[] = [];

    for (let i = 0; i < toAnalyze.length; i++) {
      if (args.signal?.aborted) break;
      await waitWhileHidden();
      const item = toAnalyze[i]!;
      const r = await searchOne(item.fenAfter, 60_000, 3_500);
      if (!r) continue;
      const evalObj: LocalPlyEval = {
        ply: item.ply,
        score: r.score,
        depth: r.depth,
        bestUci: r.bestUci,
        bestSan: uciToSan(item.fenBefore, r.bestUci),
      };
      out.set(item.ply, evalObj);
      args.onPly?.(evalObj, i + 1, toAnalyze.length, 1);

      const cp = r.score.kind === "mate" ? r.score.whiteSign * 1000 : r.score.whiteCp;
      if (Math.abs(cp - prevCp) >= 120) swingCandidates.push(item);
      prevCp = cp;
    }

    // Pass 2: refine up to 6 largest swings at 250k nodes
    const refined = swingCandidates.slice(0, 6);
    for (let i = 0; i < refined.length; i++) {
      if (args.signal?.aborted) break;
      await waitWhileHidden();
      const item = refined[i]!;
      const rBefore = await searchOne(item.fenBefore, 250_000, 6_000);
      const rAfter = await searchOne(item.fenAfter, 250_000, 6_000);
      if (!rAfter) continue;
      const evalObj: LocalPlyEval = {
        ply: item.ply,
        score: rAfter.score,
        depth: rAfter.depth,
        bestUci: rBefore?.bestUci ?? rAfter.bestUci,
        bestSan: uciToSan(item.fenBefore, rBefore?.bestUci ?? null),
      };
      out.set(item.ply, evalObj);
      args.onPly?.(evalObj, i + 1, refined.length, 2);
    }

    return [...out.values()].sort((a, b) => a.ply - b.ply);
  } finally {
    worker.terminate();
  }
}

