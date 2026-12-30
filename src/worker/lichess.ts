import { checkStudyImportResponse, type StudyImportCheck } from "../domain/study-export.js";
import type { RawLichessEval } from "../domain/deviation.js";
import type { HumanMoveStats, SanMove } from "../domain/types.js";

import type { GameDivision, RawLichessPlayerAnalysis } from "../domain/lila-scoring.js";

export interface FetchedLichessGame {
  readonly id: string;
  readonly speed: string;
  readonly createdAt: number;
  readonly pgn: string;
  readonly playerColor: "white" | "black";
  readonly playerRating: number | null;
  readonly openingName: string | null;
  readonly accuracy: number | null;
  readonly analysis: readonly RawLichessEval[];
  readonly whiteAnalysis?: RawLichessPlayerAnalysis | null;
  readonly blackAnalysis?: RawLichessPlayerAnalysis | null;
  readonly division?: GameDivision | null;
  readonly clocks?: readonly number[];
}

export interface LichessPerfStat {
  readonly games: number;
  readonly rating: number;
  readonly prog: number;
}

export interface LichessProfile {
  readonly username: string;
  readonly perfs: {
    readonly rapid: LichessPerfStat | null;
    readonly blitz: LichessPerfStat | null;
    readonly bullet: LichessPerfStat | null;
    readonly classical: LichessPerfStat | null;
    readonly puzzle: LichessPerfStat | null;
  };
  readonly counts: {
    readonly all: number;
    readonly win: number;
    readonly loss: number;
    readonly draw: number;
  };
}

export interface LichessActivityDay {
  readonly start: number;
  readonly end: number;
  readonly games: readonly {
    readonly perf: string;
    readonly win: number;
    readonly loss: number;
    readonly draw: number;
    readonly rpBefore: number | null;
    readonly rpAfter: number | null;
  }[];
  readonly puzzles: { readonly win: number; readonly loss: number; readonly rpAfter: number | null } | null;
  readonly studiesCount: number;
}

export interface LichessStudySummary {
  readonly id: string;
  readonly name: string;
  readonly createdAt: number;
  readonly updatedAt: number;
}

export interface LichessGameSummary {
  readonly id: string;
  readonly speed: string;
  readonly perf: string;
  readonly rated: boolean;
  readonly createdAt: number;
  readonly playerColor: "white" | "black";
  readonly playerRating: number | null;
  readonly opponentName: string;
  readonly opponentRating: number | null;
  readonly result: "win" | "loss" | "draw";
  readonly openingName: string | null;
  readonly accuracy: number | null;
  readonly hasAnalysis: boolean;
}

export interface LichessAdapter {
  fetchStudyPgn(studyId: string, token: string | null): Promise<string>;
  fetchUserProfile(username: string, token: string | null): Promise<LichessProfile>;
  fetchUserActivity(username: string, token: string | null): Promise<LichessActivityDay[]>;
  fetchUserStudiesList(username: string, token: string | null): Promise<LichessStudySummary[]>;
  fetchUserGameSummaries(args: {
    readonly username: string;
    readonly max: number;
    readonly perfType?: string;
    readonly token: string | null;
  }): Promise<LichessGameSummary[]>;
  fetchGamesByIds(args: {
    readonly ids: readonly string[];
    readonly username: string;
    readonly token: string | null;
  }): Promise<FetchedLichessGame[]>;
  fetchUserGames(args: {
    readonly username: string;
    readonly max: number;
    readonly token: string | null;
  }): Promise<FetchedLichessGame[]>;
  fetchExplorerStats(args: {
    readonly fen: string;
    readonly ratings: readonly number[];
    readonly speeds: readonly string[];
    readonly token: string;
  }): Promise<HumanMoveStats>;
  updateStudyChapterMoves(args: {
    readonly studyId: string;
    readonly chapterId: string;
    readonly pgn: string;
    readonly token: string;
  }): Promise<StudyImportCheck>;
  importStudyChapter(args: {
    readonly studyId: string;
    readonly pgn: string;
    readonly name: string;
    readonly token: string;
  }): Promise<StudyImportCheck>;
}

interface RawNdjsonGame {
  id: string;
  speed?: string;
  perf?: string;
  rated?: boolean;
  createdAt?: number;
  pgn?: string;
  winner?: "white" | "black";
  opening?: { name?: string };
  division?: GameDivision;
  clocks?: number[];
  analysis?: RawLichessEval[];
  players?: {
    white?: { user?: { id?: string; name?: string }; aiLevel?: number; rating?: number; analysis?: RawLichessPlayerAnalysis };
    black?: { user?: { id?: string; name?: string }; aiLevel?: number; rating?: number; analysis?: RawLichessPlayerAnalysis };
  };
}

export const LICHESS_USER_AGENT = "chess-coach/0.1 (+https://github.com/nathnael-desta/chess-coach)";

function authHeaders(token: string | null, extra?: Record<string, string>): Record<string, string> {
  const headers: Record<string, string> = {
    "User-Agent": LICHESS_USER_AGENT,
    ...(extra ?? {}),
  };
  if (token) headers.Authorization = `Bearer ${token}`;
  return headers;
}

function parseNdjsonGame(g: RawNdjsonGame, lowerUsername: string): FetchedLichessGame | null {
  if (!g.pgn) return null;
  const wId = (g.players?.white?.user?.id ?? g.players?.white?.user?.name ?? "").toLowerCase();
  const isWhite = wId === lowerUsername;
  const me = isWhite ? g.players?.white : g.players?.black;
  return {
    id: g.id,
    speed: g.speed ?? "rapid",
    createdAt: g.createdAt ?? Date.now(),
    pgn: g.pgn,
    playerColor: isWhite ? "white" : "black",
    playerRating: me?.rating ?? null,
    openingName: g.opening?.name ?? null,
    accuracy: me?.analysis?.accuracy ?? null,
    analysis: g.analysis ?? [],
    whiteAnalysis: g.players?.white?.analysis ?? null,
    blackAnalysis: g.players?.black?.analysis ?? null,
    division: g.division ?? null,
    clocks: g.clocks ?? [],
  };
}

function lichessHttpError(context: string, status: number): Error {
  if (status === 429) {
    return new Error(`Lichess rate limit reached while loading ${context}. Wait a moment and retry.`);
  }
  return new Error(`Failed to fetch ${context}: HTTP ${status}`);
}

export function createHttpLichessAdapter(fetchImpl: typeof fetch = fetch): LichessAdapter {
  return {
    async fetchStudyPgn(studyId, token) {
      if (!/^[a-zA-Z0-9]{6,16}$/.test(studyId)) {
        throw new Error(`Invalid Lichess Study ID: ${studyId}`);
      }
      const res = await fetchImpl(
        `https://lichess.org/api/study/${studyId}.pgn?comments=true&variations=true&clocks=true`,
        { headers: authHeaders(token) },
      );
      if (!res.ok) throw lichessHttpError(`Lichess Study ${studyId}`, res.status);
      return res.text();
    },

    async fetchUserProfile(username, token) {
      const res = await fetchImpl(`https://lichess.org/api/user/${encodeURIComponent(username)}`, {
        headers: authHeaders(token),
      });
      if (!res.ok) throw lichessHttpError("Lichess profile", res.status);
      const d = (await res.json()) as {
        username?: string;
        perfs?: Record<string, { games?: number; rating?: number; prog?: number }>;
        count?: { all?: number; win?: number; loss?: number; draw?: number };
      };
      const pick = (k: string): LichessPerfStat | null => {
        const p = d.perfs?.[k];
        if (!p || typeof p.rating !== "number" || (p.games ?? 0) === 0) return null;
        return { games: p.games ?? 0, rating: p.rating, prog: p.prog ?? 0 };
      };
      return {
        username: d.username ?? username,
        perfs: {
          rapid: pick("rapid"),
          blitz: pick("blitz"),
          bullet: pick("bullet"),
          classical: pick("classical"),
          puzzle: pick("puzzle"),
        },
        counts: {
          all: d.count?.all ?? 0,
          win: d.count?.win ?? 0,
          loss: d.count?.loss ?? 0,
          draw: d.count?.draw ?? 0,
        },
      };
    },

    async fetchUserActivity(username, token) {
      const res = await fetchImpl(`https://lichess.org/api/user/${encodeURIComponent(username)}/activity`, {
        headers: authHeaders(token),
      });
      if (!res.ok) throw lichessHttpError("Lichess activity", res.status);
      const rows = (await res.json()) as {
        interval?: { start?: number; end?: number };
        games?: Record<string, { win?: number; loss?: number; draw?: number; rp?: { before?: number; after?: number } }>;
        puzzles?: { score?: { win?: number; loss?: number; rp?: { after?: number } } };
        studies?: unknown[];
      }[];
      return rows.map((r) => ({
        start: r.interval?.start ?? 0,
        end: r.interval?.end ?? 0,
        games: Object.entries(r.games ?? {}).map(([perf, g]) => ({
          perf,
          win: g.win ?? 0,
          loss: g.loss ?? 0,
          draw: g.draw ?? 0,
          rpBefore: g.rp?.before ?? null,
          rpAfter: g.rp?.after ?? null,
        })),
        puzzles: r.puzzles?.score
          ? {
              win: r.puzzles.score.win ?? 0,
              loss: r.puzzles.score.loss ?? 0,
              rpAfter: r.puzzles.score.rp?.after ?? null,
            }
          : null,
        studiesCount: Array.isArray(r.studies) ? r.studies.length : 0,
      }));
    },

    async fetchUserStudiesList(username, token) {
      const res = await fetchImpl(`https://lichess.org/api/study/by/${encodeURIComponent(username)}`, {
        headers: authHeaders(token, { Accept: "application/x-ndjson" }),
      });
      if (!res.ok) throw lichessHttpError(`Lichess Studies for ${username}`, res.status);
      const text = await res.text();
      const out: LichessStudySummary[] = [];
      for (const line of text.split(/\r?\n/)) {
        if (!line.trim()) continue;
        const row = JSON.parse(line) as { id: string; name?: string; createdAt?: number; updatedAt?: number };
        out.push({
          id: row.id,
          name: row.name ?? row.id,
          createdAt: row.createdAt ?? 0,
          updatedAt: row.updatedAt ?? row.createdAt ?? 0,
        });
      }
      return out;
    },

    async fetchUserGameSummaries({ username, max, perfType, token }) {
      const safeMax = Math.max(1, Math.min(40, Math.floor(max)));
      const params = new URLSearchParams({
        max: String(safeMax),
        opening: "true",
        evals: "true",
        accuracy: "true",
        moves: "false",
      });
      if (perfType && perfType !== "all") params.set("perfType", perfType);
      const res = await fetchImpl(
        `https://lichess.org/api/games/user/${encodeURIComponent(username)}?${params.toString()}`,
        { headers: authHeaders(token, { Accept: "application/x-ndjson" }) },
      );
      if (!res.ok) throw lichessHttpError(`Lichess games for ${username}`, res.status);
      const text = await res.text();
      const lower = username.toLowerCase();
      const out: LichessGameSummary[] = [];
      for (const line of text.split(/\r?\n/)) {
        if (!line.trim()) continue;
        const g = JSON.parse(line) as RawNdjsonGame;
        const wId = (g.players?.white?.user?.id ?? g.players?.white?.user?.name ?? "").toLowerCase();
        const isWhite = wId === lower;
        const me = isWhite ? g.players?.white : g.players?.black;
        const opp = isWhite ? g.players?.black : g.players?.white;
        const myColor: "white" | "black" = isWhite ? "white" : "black";
        const result: "win" | "loss" | "draw" = !g.winner
          ? "draw"
          : g.winner === myColor
            ? "win"
            : "loss";
        out.push({
          id: g.id,
          speed: g.speed ?? "rapid",
          perf: g.perf ?? g.speed ?? "rapid",
          rated: Boolean(g.rated),
          createdAt: g.createdAt ?? Date.now(),
          playerColor: myColor,
          playerRating: me?.rating ?? null,
          opponentName:
            opp?.user?.name ?? opp?.user?.id ?? (opp?.aiLevel ? `Stockfish L${opp.aiLevel}` : "Anonymous"),
          opponentRating: opp?.rating ?? null,
          result,
          openingName: g.opening?.name ?? null,
          accuracy: me?.analysis?.accuracy ?? null,
          hasAnalysis: Boolean(g.analysis && g.analysis.length > 0),
        });
      }
      return out;
    },

    async fetchGamesByIds({ ids, username, token }) {
      const clean = ids.filter((id) => /^[a-zA-Z0-9]{8,12}$/.test(id)).slice(0, 30);
      if (clean.length === 0) return [];
      const res = await fetchImpl(
        `https://lichess.org/api/games/export/_ids?evals=true&opening=true&clocks=true&accuracy=true&division=true&literate=false&pgnInJson=true`,
        {
          method: "POST",
          headers: authHeaders(token, {
            Accept: "application/x-ndjson",
            "Content-Type": "text/plain",
          }),
          body: clean.join(","),
        },
      );
      if (!res.ok) throw lichessHttpError("selected Lichess games", res.status);
      const text = await res.text();
      const lower = username.toLowerCase();
      const out: FetchedLichessGame[] = [];
      for (const line of text.split(/\r?\n/)) {
        if (!line.trim()) continue;
        const parsed = parseNdjsonGame(JSON.parse(line) as RawNdjsonGame, lower);
        if (parsed) out.push(parsed);
      }
      return out;
    },

    async fetchUserGames({ username, max, token }) {
      const safeMax = Math.max(1, Math.min(50, Math.floor(max)));
      const url = `https://lichess.org/api/games/user/${encodeURIComponent(username)}?max=${safeMax}&evals=true&opening=true&clocks=true&accuracy=true&division=true&literate=false&pgnInJson=true`;
      const res = await fetchImpl(url, {
        headers: authHeaders(token, { Accept: "application/x-ndjson" }),
      });
      if (!res.ok) throw lichessHttpError(`Lichess Games for ${username}`, res.status);
      const text = await res.text();
      const lower = username.toLowerCase();
      const out: FetchedLichessGame[] = [];
      for (const line of text.split(/\r?\n/)) {
        if (!line.trim()) continue;
        const parsed = parseNdjsonGame(JSON.parse(line) as RawNdjsonGame, lower);
        if (parsed) out.push(parsed);
      }
      return out;
    },

    async fetchExplorerStats({ fen, ratings, speeds, token }) {
      if (!token) {
        return { kind: "none" };
      }
      const params = new URLSearchParams({
        fen,
        ratings: ratings.join(","),
        speeds: speeds.join(","),
        moves: "5",
      });
      const res = await fetchImpl(`https://explorer.lichess.org/lichess?${params.toString()}`, {
        headers: authHeaders(token),
      });
      if (!res.ok) return { kind: "none" };
      const data = (await res.json()) as {
        white?: number;
        draws?: number;
        black?: number;
        moves?: { san: string; white: number; draws: number; black: number }[];
      };
      const total = (data.white ?? 0) + (data.draws ?? 0) + (data.black ?? 0);
      if (total < 50 || !data.moves || data.moves.length === 0) {
        return { kind: "none" };
      }
      return {
        kind: "explorer",
        sampleCount: total,
        topMoves: data.moves.map((m) => ({
          san: m.san as SanMove,
          freq: (m.white + m.draws + m.black + 1) / (total + data.moves!.length),
        })),
      };
    },

    async updateStudyChapterMoves({ studyId, chapterId, pgn, token }) {
      const body = new URLSearchParams({ pgn });
      const res = await fetchImpl(`https://lichess.org/api/study/${studyId}/${chapterId}/moves`, {
        method: "POST",
        headers: authHeaders(token, {
          "Content-Type": "application/x-www-form-urlencoded",
        }),
        body,
      });
      return checkStudyImportResponse(res.status, await res.text());
    },

    async importStudyChapter({ studyId, pgn, name, token }) {
      const body = new URLSearchParams({ name, pgn, mode: "gamebook" });
      const res = await fetchImpl(`https://lichess.org/api/study/${studyId}/import-pgn`, {
        method: "POST",
        headers: authHeaders(token, {
          "Content-Type": "application/x-www-form-urlencoded",
        }),
        body,
      });
      return checkStudyImportResponse(res.status, await res.text());
    },
  };
}
