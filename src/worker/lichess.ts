import { checkStudyImportResponse, type StudyImportCheck } from "../domain/study-export.js";
import type { RawLichessEval } from "../domain/deviation.js";
import type { HumanMoveStats, SanMove } from "../domain/types.js";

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
}

export interface LichessAdapter {
  fetchStudyPgn(studyId: string, token: string | null): Promise<string>;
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

export function createHttpLichessAdapter(fetchImpl: typeof fetch = fetch): LichessAdapter {
  return {
    async fetchStudyPgn(studyId, token) {
      if (!/^[a-zA-Z0-9]{6,16}$/.test(studyId)) {
        throw new Error(`Invalid Lichess Study ID: ${studyId}`);
      }
      const headers: Record<string, string> = {};
      if (token) headers.Authorization = `Bearer ${token}`;
      const res = await fetchImpl(`https://lichess.org/api/study/${studyId}.pgn?comments=true&variations=true&clocks=true`, { headers });
      if (!res.ok) throw new Error(`Failed to fetch Lichess Study ${studyId}: HTTP ${res.status}`);
      return res.text();
    },

    async fetchUserGames({ username, max, token }) {
      const safeMax = Math.max(1, Math.min(50, Math.floor(max)));
      const headers: Record<string, string> = { Accept: "application/x-ndjson" };
      if (token) headers.Authorization = `Bearer ${token}`;
      const url = `https://lichess.org/api/games/user/${encodeURIComponent(username)}?max=${safeMax}&evals=true&opening=true&clocks=true&accuracy=true&pgnInJson=true`;
      const res = await fetchImpl(url, { headers });
      if (!res.ok) throw new Error(`Failed to fetch Lichess Games for ${username}: HTTP ${res.status}`);
      const text = await res.text();
      const lower = username.toLowerCase();
      const out: FetchedLichessGame[] = [];

      for (const line of text.split(/\r?\n/)) {
        if (!line.trim()) continue;
        const g = JSON.parse(line) as {
          id: string;
          speed?: string;
          createdAt?: number;
          pgn?: string;
          opening?: { name?: string };
          analysis?: RawLichessEval[];
          players?: {
            white?: { user?: { id?: string; name?: string }; rating?: number; analysis?: { accuracy?: number } };
            black?: { user?: { id?: string; name?: string }; rating?: number; analysis?: { accuracy?: number } };
          };
        };
        if (!g.pgn) continue;
        const wId = (g.players?.white?.user?.id ?? g.players?.white?.user?.name ?? "").toLowerCase();
        const isWhite = wId === lower;
        const me = isWhite ? g.players?.white : g.players?.black;
        out.push({
          id: g.id,
          speed: g.speed ?? "rapid",
          createdAt: g.createdAt ?? Date.now(),
          pgn: g.pgn,
          playerColor: isWhite ? "white" : "black",
          playerRating: me?.rating ?? null,
          openingName: g.opening?.name ?? null,
          accuracy: me?.analysis?.accuracy ?? null,
          analysis: g.analysis ?? [],
        });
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
        headers: { Authorization: `Bearer ${token}` },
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
          freq: ((m.white + m.draws + m.black) + 1) / (total + data.moves!.length),
        })),
      };
    },

    async updateStudyChapterMoves({ studyId, chapterId, pgn, token }) {
      const body = new URLSearchParams({ pgn });
      const res = await fetchImpl(`https://lichess.org/api/study/${studyId}/${chapterId}/moves`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/x-www-form-urlencoded",
        },
        body,
      });
      return checkStudyImportResponse(res.status, await res.text());
    },

    async importStudyChapter({ studyId, pgn, name, token }) {
      const body = new URLSearchParams({ name, pgn, mode: "gamebook" });
      const res = await fetchImpl(`https://lichess.org/api/study/${studyId}/import-pgn`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/x-www-form-urlencoded",
        },
        body,
      });
      return checkStudyImportResponse(res.status, await res.text());
    },
  };
}
