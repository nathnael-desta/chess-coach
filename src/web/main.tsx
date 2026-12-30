import { QueryClient, QueryClientProvider, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Link,
  Outlet,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
  useParams,
} from "@tanstack/react-router";
import { useEffect, useMemo, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { findDeepestEcoMatch, loadBrowserEcoTable, type EcoEpdTable } from "../domain/eco-openings.js";
import { BoardView } from "./components/BoardView.js";
import { runFullGameAnalysisInBrowser, runStockfishInBrowser, type LocalPlyEval } from "./engine/stockfish-worker.js";
import { ActivityIcon, BookIcon, BrandIcon, GamesIcon, TargetIcon } from "./icons.js";
import "./index.css";

const HERO_FEN = "rnbqk2r/ppppppbp/5np1/8/1PP5/4P3/PB1P1PPP/RN1QKBNR b KQkq - 0 4";
const HERO_SHAPES = ["Gc4d5", "Gb2g7"];

const SAMPLE_STUDY_PGN = `[Event "Polish & QGD Sample Repertoire"]
[ChapterId "ch-polish-1"]
[ChapterName "Polish vs KID Ideas"]
[Result "*"]

1. b4 g6 2. Bb2 Nf6 3. e3 Bg7 4. c4 { Clamp d5 and prepare Nf3 + d4 while keeping the b2 bishop strong on the long diagonal. [%cal Gc4d5,Gb2g7] } O-O 5. Nf3 d6 6. d4
(1. d4 d5 2. c4 e6 3. Nc3 Nf6 4. Nf3 Be7 { QGD main plan: hold central tension, develop Bg5 or Bf4, and avoid early dxc4 unless winning a tempo. })
*`;

const SAMPLE_GAMES = [
  {
    id: "sample1",
    speed: "rapid",
    createdAt: Date.now() - 3600_000,
    playerColor: "white" as const,
    playerRating: 1512,
    openingName: "Polish Opening: King's Indian Setup",
    accuracy: 81.4,
    pgn: `[Event "Rated Rapid game"]\n[Result "*"]\n\n1. b4 g6 2. Bb2 Nf6 3. e3 Bg7 4. Nf3 O-O 5. d4 d6 6. Be2 *`,
    analysis: [
      { eval: -5 },
      { eval: -10 },
      { eval: 12 },
      { eval: 5 },
      { eval: 10 },
      { eval: 8 },
      { eval: -22 },
      { eval: 5 },
      { eval: -18 },
      { eval: -5 },
      { eval: -12 },
    ],
  },
  {
    id: "sample2",
    speed: "rapid",
    createdAt: Date.now() - 7200_000,
    playerColor: "white" as const,
    playerRating: 1496,
    openingName: "Queen's Gambit Declined (via English transposition)",
    accuracy: 74.2,
    pgn: `[Event "Rated Rapid game"]\n[Result "*"]\n\n1. c4 e6 2. Nc3 Nf6 3. d4 d5 4. e3 Be7 5. Nf3 O-O *`,
    analysis: [
      { eval: 18 },
      { eval: 20 },
      { eval: 15 },
      { eval: 18 },
      { eval: 28 },
      { eval: 25 },
      { eval: -35 },
      { eval: 12 },
      { eval: 8 },
      { eval: 14 },
    ],
  },
];

async function apiJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    credentials: "include",
    headers: { "Content-Type": "application/json", ...(init?.headers ?? {}) },
    ...init,
  });
  const raw = await res.text();
  let data: (T & { error?: string }) | null = null;
  try {
    data = JSON.parse(raw) as T & { error?: string };
  } catch {
    data = null;
  }
  if (!res.ok) throw new Error(data?.error ?? `Request failed (HTTP ${res.status}): ${raw.slice(0, 120)}`);
  if (data === null) throw new Error(`Expected JSON response from ${url}`);
  return data;
}

function formatShortDate(ms: number): string {
  if (!ms) return "";
  return new Date(ms).toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

const PERF_LABELS: Record<string, string> = {
  rapid: "Rapid",
  blitz: "Blitz",
  bullet: "Bullet",
  ultraBullet: "UltraBullet",
  classical: "Classical",
  correspondence: "Correspondence",
  puzzle: "Puzzles",
};

function formatPerfName(perf: string): string {
  return PERF_LABELS[perf] ?? (perf ? perf[0]!.toUpperCase() + perf.slice(1) : perf);
}

const BYO_KEY_STORAGE = "chess_coach_byo_google_key";
const BYO_MODEL_STORAGE = "chess_coach_byo_google_model";
const BYO_PERSIST_STORAGE = "chess_coach_byo_persist";

const BYO_MODELS_UI = [
  { id: "gemini-3.5-flash-lite", label: "Gemini 3.5 Flash Lite · 500/day" },
  { id: "gemma-4-31b-it", label: "Gemma 4 31B · 14.4K/day" },
  { id: "gemma-4-26b-a4b-it", label: "Gemma 4 26B MoE · 14.4K/day" },
  { id: "gemini-4-hydrogen", label: "Gemini 4 Hydrogen · 20/day" },
] as const;

function readByoPrefs(): { key: string; model: string; remember: boolean } {
  if (typeof window === "undefined") return { key: "", model: "gemini-3.5-flash-lite", remember: false };
  const remember = window.localStorage.getItem(BYO_PERSIST_STORAGE) === "1";
  const key = (remember ? window.localStorage.getItem(BYO_KEY_STORAGE) : window.sessionStorage.getItem(BYO_KEY_STORAGE)) ?? "";
  const model = window.localStorage.getItem(BYO_MODEL_STORAGE) ?? "gemini-3.5-flash-lite";
  return { key, model, remember };
}

function saveByoPrefs(key: string, model: string, remember: boolean): void {
  const clean = key.trim();
  window.localStorage.setItem(BYO_MODEL_STORAGE, model);
  window.localStorage.setItem(BYO_PERSIST_STORAGE, remember ? "1" : "0");
  window.sessionStorage.removeItem(BYO_KEY_STORAGE);
  window.localStorage.removeItem(BYO_KEY_STORAGE);
  if (!clean) return;
  if (remember) window.localStorage.setItem(BYO_KEY_STORAGE, clean);
  else window.sessionStorage.setItem(BYO_KEY_STORAGE, clean);
}

function whiteWinPctFromCpLocal(whiteCp: number): number {
  const c = Math.max(-1000, Math.min(1000, whiteCp));
  return 50 + 50 * (2 / (1 + Math.exp(-0.00368208 * c)) - 1);
}

function formatWhiteEval(score: { kind: "cp"; whiteCp: number } | { kind: "mate"; mateIn: number; whiteSign: 1 | -1 } | null): string {
  if (!score) return "—";
  if (score.kind === "mate") return score.whiteSign > 0 ? `#${score.mateIn}` : `-#${score.mateIn}`;
  const v = (score.whiteCp / 100).toFixed(1);
  return score.whiteCp >= 0 ? `+${v}` : v;
}

function useSession() {
  return useQuery({
    queryKey: ["session"],
    queryFn: () =>
      apiJson<{
        signedIn: boolean;
        player: null | {
          id: string;
          lichessUsername: string;
          canWriteStudy: boolean;
          zenMode: boolean;
          inferredElo: number | null;
          hasInferredBand: boolean;
        };
      }>("/api/auth/me"),
  });
}

function useHealth() {
  return useQuery({
    queryKey: ["health"],
    staleTime: 60_000,
    queryFn: () =>
      apiJson<{
        ok: boolean;
        env: string;
        aiDefault: string;
        motifBackend?: string;
        devAuthEnabled: boolean;
      }>("/api/health"),
  });
}

function NavItems() {
  return (
    <>
      <Link to="/" className="nav-item" activeOptions={{ exact: true }}>
        <GamesIcon />
        <span>Games</span>
      </Link>
      <Link to="/activity" className="nav-item">
        <ActivityIcon />
        <span>Activity</span>
      </Link>
      <Link to="/repertoire" className="nav-item">
        <BookIcon />
        <span>Studies</span>
      </Link>
      <Link to="/leaks" className="nav-item">
        <TargetIcon />
        <span>Leaks</span>
      </Link>
    </>
  );
}

function AppLayout() {
  const session = useSession();
  const qc = useQueryClient();
  const logout = useMutation({
    mutationFn: () => apiJson("/api/auth/logout", { method: "POST" }),
    onSuccess: () => qc.invalidateQueries(),
  });

  return (
    <div className="app-shell">
      <header className="topbar">
        <Link to="/" className="brand-link">
          <span className="brand-mark"><BrandIcon /></span>
          <span className="brand-title">Chess Coach</span>
        </Link>

        <nav className="desktop-nav" aria-label="Primary navigation">
          <NavItems />
        </nav>

        <div className="topbar-account">
          {session.data?.signedIn && session.data.player ? (
            <>
              <span className="tag good tabular">
                {session.data.player.lichessUsername}
                {!session.data.player.zenMode && session.data.player.inferredElo
                  ? ` ${session.data.player.inferredElo}`
                  : ""}
              </span>
              {!session.data.player.canWriteStudy && <span className="tag warn">Read-only</span>}
              <button className="ghost sm" onClick={() => logout.mutate()}>
                Sign out
              </button>
            </>
          ) : null}
        </div>
      </header>

      <main>
        <Outlet />
      </main>

      {session.data?.signedIn && (
        <nav className="mobile-nav" aria-label="Mobile navigation">
          <NavItems />
        </nav>
      )}
    </div>
  );
}

function SignInCard() {
  const qc = useQueryClient();
  const health = useHealth();
  const [username, setUsername] = useState("local-player");
  const [canWriteStudy, setCanWriteStudy] = useState(true);
  const authError = useMemo(() => {
    if (typeof window === "undefined") return null;
    return new URLSearchParams(window.location.search).get("authError");
  }, []);

  const login = useMutation({
    mutationFn: () =>
      apiJson("/api/auth/dev-login", {
        method: "POST",
        body: JSON.stringify({ username, canWriteStudy }),
      }),
    onSuccess: () => qc.invalidateQueries(),
  });

  if (health.isLoading) {
    return (
      <div className="welcome-grid">
        <p className="muted">Connecting to Chess Coach…</p>
      </div>
    );
  }

  const devMode = health.data?.devAuthEnabled === true;

  if (!devMode) {
    const startHref = `/api/auth/lichess/start?write=${canWriteStudy ? "1" : "0"}`;
    return (
      <div className="welcome-grid">
        <div className="welcome-board-col hero-board-wrap">
          <div className="board-pedestal">
            <BoardView fen={HERO_FEN} orientation="white" shapes={HERO_SHAPES} />
            <div className="study-caption">
              &ldquo;Clamp d5 and prepare Nf3 + d4 while keeping the b2 bishop strong on the long diagonal.&rdquo;
              <span className="study-caption-moves">1. b4 g6 2. Bb2 Nf6 3. e3 Bg7 4. c4</span>
            </div>
          </div>
        </div>

        <div className="welcome-copy-col">
          <h1 className="welcome-title">Your games, checked against your own studies.</h1>
          <p className="welcome-copy">
            Pick recent Lichess games and Studies directly in the app. See the exact move where a game left
            your preparation, read your own Study note verbatim, and analyze critical positions.
          </p>
          <div style={{ display: "grid", gap: 14, maxWidth: 380 }}>
            <a href={startHref} className="btn-link" style={{ width: "100%" }}>
              Sign in with Lichess
            </a>
            <label className="row" style={{ cursor: "pointer", flexWrap: "nowrap", alignItems: "flex-start" }}>
              <input
                type="checkbox"
                checked={canWriteStudy}
                onChange={(e) => setCanWriteStudy(e.target.checked)}
                style={{ marginTop: 2 }}
              />
              <span className="muted">
                Allow editing my Lichess Studies (uncheck for read-only mode)
              </span>
            </label>
            {authError && (
              <p className="tag bad wrap-tag">Lichess sign-in could not finish ({authError}). Try again.</p>
            )}
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="welcome-grid">
      <div className="welcome-board-col hero-board-wrap">
        <div className="board-pedestal">
          <BoardView fen={HERO_FEN} orientation="white" shapes={HERO_SHAPES} />
          <div className="study-caption">
            &ldquo;Clamp d5 and prepare Nf3 + d4 while keeping the b2 bishop strong on the long diagonal.&rdquo;
            <span className="study-caption-moves">1. b4 g6 2. Bb2 Nf6 3. e3 Bg7 4. c4</span>
          </div>
        </div>
      </div>

      <div className="welcome-copy-col">
        <h1 className="welcome-title">Local test session</h1>
        <p className="welcome-copy">Development mode is running locally. Enter any Lichess username to preview.</p>
        <div style={{ display: "grid", gap: 12, maxWidth: 360 }}>
          <label>
            <span className="muted">Lichess username</span>
            <input
              aria-label="Lichess username"
              value={username}
              onChange={(e) => setUsername(e.target.value)}
            />
          </label>
          <label className="row" style={{ cursor: "pointer", flexWrap: "nowrap", alignItems: "flex-start" }}>
            <input
              type="checkbox"
              checked={canWriteStudy}
              onChange={(e) => setCanWriteStudy(e.target.checked)}
              style={{ marginTop: 2 }}
            />
            <span className="muted">Allow editing my Lichess Studies (uncheck for read-only mode)</span>
          </label>
          <button onClick={() => login.mutate()} disabled={login.isPending}>
            {login.isPending ? "Signing in…" : "Start session"}
          </button>
          {login.error && <p className="tag bad wrap-tag">{login.error.message}</p>}
        </div>
      </div>
    </div>
  );
}

type SyncedGameRow = {
  id: string;
  playerColor: string;
  playerRating: number | null;
  speed: string;
  openingName: string | null;
  accuracy: number | null;
  deviation:
    | { kind: "none"; lastMatchedPly: number }
    | { kind: "player" | "opponent"; ply: number; playedSan: string; expected: { expectedSan: string; chapterName: string } };
};

type RemoteGameRow = {
  id: string;
  speed: string;
  perf: string;
  rated: boolean;
  createdAt: number;
  playerColor: "white" | "black";
  playerRating: number | null;
  opponentName: string;
  opponentRating: number | null;
  result: "win" | "loss" | "draw";
  openingName: string | null;
  accuracy: number | null;
  hasAnalysis: boolean;
  synced: boolean;
};

function GamesPage() {
  const session = useSession();
  const qc = useQueryClient();
  const [view, setView] = useState<"browse" | "synced">("browse");
  const [perfType, setPerfType] = useState<"all" | "rapid" | "blitz" | "bullet" | "classical">("all");
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [importNotice, setImportNotice] = useState<string | null>(null);

  const syncedQ = useQuery({
    queryKey: ["games"],
    enabled: Boolean(session.data?.signedIn),
    queryFn: () => apiJson<{ games: SyncedGameRow[] }>("/api/games"),
  });

  const remoteQ = useQuery({
    queryKey: ["lichess-games", perfType],
    enabled: Boolean(session.data?.signedIn) && view === "browse",
    staleTime: 60_000,
    retry: false,
    queryFn: () =>
      apiJson<{ username: string; games: RemoteGameRow[] }>(
        `/api/lichess/games?max=20&perfType=${perfType}`,
      ),
  });

  const importSelected = useMutation({
    mutationFn: (gameIds: string[]) =>
      apiJson<{ ok: boolean; syncedCount: number; fsrsRecorded: number }>("/api/games/sync-selected", {
        method: "POST",
        body: JSON.stringify({ gameIds }),
      }),
    onSuccess: (res) => {
      setImportNotice(`Imported ${res.syncedCount} game${res.syncedCount === 1 ? "" : "s"}.`);
      setSelectedIds([]);
      setView("synced");
      qc.invalidateQueries({ queryKey: ["games"] });
      qc.invalidateQueries({ queryKey: ["lichess-games"] });
      qc.invalidateQueries({ queryKey: ["leaks"] });
      qc.invalidateQueries({ queryKey: ["session"] });
    },
  });

  const loadSample = useMutation({
    mutationFn: () =>
      apiJson<{ ok: boolean; syncedCount: number; fsrsRecorded: number }>("/api/games/sync", {
        method: "POST",
        body: JSON.stringify({ games: SAMPLE_GAMES }),
      }),
    onSuccess: (res) => {
      setImportNotice(`Loaded ${res.syncedCount} sample games.`);
      setView("synced");
      qc.invalidateQueries({ queryKey: ["games"] });
      qc.invalidateQueries({ queryKey: ["leaks"] });
      qc.invalidateQueries({ queryKey: ["session"] });
    },
  });

  if (!session.data?.signedIn) return <SignInCard />;

  const remoteGames = remoteQ.data?.games ?? [];
  const allSelected = remoteGames.length > 0 && selectedIds.length === remoteGames.length;
  const toggleId = (id: string) =>
    setSelectedIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));

  return (
    <div>
      <div className="page-head">
        <div>
          <h1 className="page-title">Games</h1>
          <p className="page-sub">Choose games from Lichess to check against your Studies.</p>
        </div>
      </div>

      <div className="tab-strip" role="tablist">
        <button
          role="tab"
          aria-selected={view === "browse"}
          className={`tab-btn ${view === "browse" ? "active" : ""}`}
          onClick={() => setView("browse")}
        >
          From Lichess
        </button>
        <button
          role="tab"
          aria-selected={view === "synced"}
          className={`tab-btn ${view === "synced" ? "active" : ""}`}
          onClick={() => setView("synced")}
        >
          Imported ({syncedQ.data?.games.length ?? 0})
        </button>
      </div>

      {importNotice && (
        <p className="tag good" style={{ marginBottom: 14 }}>{importNotice}</p>
      )}

      {view === "browse" && (
        <>
          <div className="between" style={{ marginBottom: 12, flexWrap: "wrap" }}>
            <div className="chips">
              {(["all", "rapid", "blitz", "bullet", "classical"] as const).map((p) => (
                <button
                  key={p}
                  className={`chip ${perfType === p ? "active" : ""}`}
                  onClick={() => {
                    setPerfType(p);
                    setSelectedIds([]);
                  }}
                >
                  {p === "all" ? "All" : formatPerfName(p)}
                </button>
              ))}
            </div>
            {remoteGames.length > 0 && (
              <button
                className="ghost sm"
                onClick={() => setSelectedIds(allSelected ? [] : remoteGames.map((g) => g.id))}
              >
                {allSelected ? "Clear selection" : "Select all"}
              </button>
            )}
          </div>

          <section className="ledger-section">
            <div className="ledger-list">
              {remoteQ.isLoading && (
                <>
                  <div className="skeleton" />
                  <div className="skeleton" />
                  <div className="skeleton" />
                </>
              )}
              {remoteQ.error && (
                <div style={{ padding: "18px 0" }}>
                  <p className="tag bad wrap-tag">{remoteQ.error.message}</p>
                  <p className="muted" style={{ marginBottom: 0 }}>
                    Sign in with Lichess to browse your live games, or load sample games below.
                  </p>
                </div>
              )}
              {!remoteQ.isLoading && !remoteQ.error && remoteGames.length === 0 && (
                <p className="muted">
                  No recent {perfType === "all" ? "" : `${formatPerfName(perfType)} `}games found. Pick another speed filter above.
                </p>
              )}
              {remoteGames.map((g) => {
                const checked = selectedIds.includes(g.id);
                return (
                  <div
                    key={g.id}
                    className={`ledger-row game-row ${checked ? "selected" : ""}`}
                    style={{ cursor: "pointer" }}
                    onClick={() => toggleId(g.id)}
                  >
                    <div className="row" style={{ flexWrap: "nowrap", minWidth: 0, flex: 1, gap: 12 }}>
                      <input
                        type="checkbox"
                        aria-label={`Select game vs ${g.opponentName}`}
                        checked={checked}
                        onChange={() => toggleId(g.id)}
                        onClick={(e) => e.stopPropagation()}
                      />
                      <span className={`result-box ${g.result}`}>
                        {g.result === "win" ? "W" : g.result === "loss" ? "L" : "½"}
                      </span>
                      <div style={{ minWidth: 0, flex: 1 }}>
                        <div style={{ fontWeight: 600, fontSize: "0.95rem", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                          {g.openingName ?? `${formatPerfName(g.speed)} game`}
                        </div>
                        <div className="meta-line">
                          <span>
                            {g.playerColor === "white" ? "White" : "Black"} vs {g.opponentName}
                            {g.opponentRating !== null ? ` (${g.opponentRating})` : ""}
                          </span>
                          <span>{formatPerfName(g.speed)}</span>
                          <span>{formatShortDate(g.createdAt)}</span>
                        </div>
                      </div>
                    </div>
                    <div className="game-row-meta">
                      {g.accuracy !== null && <span className="tag tabular">{g.accuracy}% accuracy</span>}
                      {g.synced ? (
                        <Link
                          to="/games/$gameId"
                          params={{ gameId: g.id }}
                          className="btn-link secondary sm"
                          onClick={(e) => e.stopPropagation()}
                        >
                          Review
                        </Link>
                      ) : g.hasAnalysis ? (
                        <span className="tag cobalt">Analyzed</span>
                      ) : null}
                    </div>
                  </div>
                );
              })}
            </div>
          </section>

          {selectedIds.length > 0 && (
            <div className="selection-bar">
              <span style={{ fontWeight: 500, fontSize: "0.9rem", whiteSpace: "nowrap" }}>
                {selectedIds.length} selected
              </span>
              <div className="row" style={{ flexWrap: "nowrap", gap: 6 }}>
                <button className="ghost sm" onClick={() => setSelectedIds([])}>Cancel</button>
                <button
                  className="sm"
                  style={{ minHeight: 38 }}
                  onClick={() => importSelected.mutate(selectedIds)}
                  disabled={importSelected.isPending}
                >
                  {importSelected.isPending ? "Importing…" : `Import ${selectedIds.length}`}
                </button>
              </div>
            </div>
          )}
          {importSelected.error && <p className="tag bad wrap-tag" style={{ marginTop: 10 }}>{importSelected.error.message}</p>}
        </>
      )}

      {view === "synced" && (
        <section className="ledger-section">
          <div className="ledger-list">
            {syncedQ.data?.games.length === 0 && (
              <p className="muted">
                No games imported yet. Switch to From Lichess to pick games you played.
              </p>
            )}
            {syncedQ.data?.games.map((g) => (
              <Link key={g.id} to="/games/$gameId" params={{ gameId: g.id }} className="ledger-row">
                <div style={{ minWidth: 0, flex: 1 }}>
                  <div style={{ fontWeight: 600, fontSize: "0.95rem" }}>{g.openingName ?? g.id}</div>
                  <div className="meta-line">
                    <span>Playing {g.playerColor}</span>
                    <span>{formatPerfName(g.speed)}</span>
                    {g.playerRating !== null && <span className="tabular">Rated {g.playerRating}</span>}
                    {g.accuracy !== null && <span className="tabular">{g.accuracy}% accuracy</span>}
                  </div>
                </div>
                <span
                  className={`tag ${
                    g.deviation.kind === "player"
                      ? "warn"
                      : g.deviation.kind === "opponent"
                        ? ""
                        : "good"
                  }`}
                >
                  {g.deviation.kind === "player"
                    ? `Off-book, move ${Math.ceil(g.deviation.ply / 2)}`
                    : g.deviation.kind === "opponent"
                      ? `New reply, move ${Math.ceil(g.deviation.ply / 2)}`
                      : "Matched study"}
                </span>
              </Link>
            ))}
          </div>
        </section>
      )}

      <details className="disclosure">
        <summary>
          <span>Try with sample games</span>
          <span className="muted">+</span>
        </summary>
        <div className="disclosure-body between" style={{ flexWrap: "wrap", gap: 10 }}>
          <span className="muted">Load two demo Rapid games (Polish Opening and QGD transposition).</span>
          <button className="secondary sm" onClick={() => loadSample.mutate()} disabled={loadSample.isPending}>
            {loadSample.isPending ? "Loading…" : "Load sample games"}
          </button>
        </div>
      </details>
    </div>
  );
}

function ActivityPage() {
  const session = useSession();
  const profileQ = useQuery({
    queryKey: ["lichess-profile"],
    enabled: Boolean(session.data?.signedIn),
    staleTime: 60_000,
    retry: false,
    queryFn: () =>
      apiJson<{
        username: string;
        zenMode: boolean;
        perfs: Record<
          "rapid" | "blitz" | "bullet" | "classical" | "puzzle",
          null | { games: number; rating: number | null; prog: number | null }
        >;
        counts: { all: number; win: number; loss: number; draw: number };
      }>("/api/lichess/profile"),
  });

  const activityQ = useQuery({
    queryKey: ["lichess-activity"],
    enabled: Boolean(session.data?.signedIn),
    staleTime: 60_000,
    retry: false,
    queryFn: () =>
      apiJson<{
        username: string;
        zenMode: boolean;
        days: {
          start: number;
          end: number;
          games: { perf: string; win: number; loss: number; draw: number; rpBefore: number | null; rpAfter: number | null }[];
          puzzles: { win: number; loss: number; rpAfter: number | null } | null;
          studiesCount: number;
        }[];
      }>("/api/lichess/activity"),
  });

  if (!session.data?.signedIn) return <SignInCard />;

  const prof = profileQ.data;
  const totalGames = (prof?.counts.win ?? 0) + (prof?.counts.draw ?? 0) + (prof?.counts.loss ?? 0);
  const wPct = totalGames ? ((prof?.counts.win ?? 0) / totalGames) * 100 : 0;
  const dPct = totalGames ? ((prof?.counts.draw ?? 0) / totalGames) * 100 : 0;
  const lPct = totalGames ? ((prof?.counts.loss ?? 0) / totalGames) * 100 : 0;

  return (
    <div>
      <div className="page-head">
        <div>
          <h1 className="page-title">Activity</h1>
          <p className="page-sub">
            Recent Lichess results for <strong>{session.data.player?.lichessUsername}</strong>
            {prof?.zenMode ? " (ratings hidden in Zen mode)" : ""}.
          </p>
        </div>
        <div className="row">
          <Link to="/" className="btn-link secondary sm">Browse games</Link>
          <Link to="/repertoire" className="btn-link secondary sm">Browse studies</Link>
        </div>
      </div>

      {profileQ.error && (
        <p className="tag bad wrap-tag" style={{ marginBottom: 18 }}>{profileQ.error.message}</p>
      )}

      <div className="ratings-row">
        {(["rapid", "blitz", "bullet", "puzzle"] as const).map((k) => {
          const stat = prof?.perfs[k];
          return (
            <div key={k} className="rating-item">
              <div className="rating-label">{formatPerfName(k)}</div>
              <div className="rating-value">
                {prof?.zenMode ? "•••" : profileQ.isLoading ? "…" : stat?.rating ?? "—"}
              </div>
              <div className="muted tabular" style={{ fontSize: "0.82rem" }}>
                {profileQ.isLoading ? (
                  "Loading…"
                ) : stat ? (
                  <>
                    {stat.games.toLocaleString()} played
                    {!prof?.zenMode && stat.prog !== null && stat.prog !== 0 && (
                      <span
                        style={{
                          marginLeft: 6,
                          fontWeight: 600,
                          color: stat.prog > 0 ? "var(--pine)" : "var(--crimson)",
                        }}
                      >
                        {stat.prog > 0 ? `+${stat.prog}` : stat.prog}
                      </span>
                    )}
                  </>
                ) : profileQ.error ? (
                  "Unavailable"
                ) : (
                  "Unrated"
                )}
              </div>
            </div>
          );
        })}
      </div>

      {prof && totalGames > 0 && (
        <section className="ledger-section">
          <div className="between" style={{ marginBottom: 10, flexWrap: "wrap" }}>
            <h3>Career record</h3>
            <span className="muted tabular" style={{ fontSize: "0.88rem" }}>
              {prof.counts.win.toLocaleString()} wins, {prof.counts.draw.toLocaleString()} draws, {prof.counts.loss.toLocaleString()} losses
            </span>
          </div>
          <div className="wdl-bar">
            <div className="wdl-w" style={{ width: `${wPct}%` }} />
            <div className="wdl-d" style={{ width: `${dPct}%` }} />
            <div className="wdl-l" style={{ width: `${lPct}%` }} />
          </div>
        </section>
      )}

      <section className="ledger-section">
        <div className="ledger-head">
          <h3>Recent days</h3>
        </div>
        <div className="ledger-list">
          {activityQ.isLoading && (
            <>
              <div className="skeleton" />
              <div className="skeleton" />
              <div className="skeleton" />
            </>
          )}
          {activityQ.error && (
            <div style={{ padding: "14px 0" }}>
              <p className="tag bad wrap-tag">{activityQ.error.message}</p>
            </div>
          )}
          {activityQ.data?.days
            .filter((d) => d.games.length > 0 || d.puzzles || d.studiesCount > 0)
            .slice(0, 14)
            .map((d) => {
              const w = d.games.reduce((s, g) => s + g.win, 0);
              const dr = d.games.reduce((s, g) => s + g.draw, 0);
              const l = d.games.reduce((s, g) => s + g.loss, 0);
              const tot = w + dr + l;
              return (
                <div key={d.start} className="ledger-row" style={{ flexWrap: "wrap", alignItems: "flex-start" }}>
                  <div style={{ minWidth: 96 }}>
                    <div style={{ fontWeight: 600, fontSize: "0.92rem" }}>{formatShortDate(d.start)}</div>
                    <div className="muted" style={{ fontSize: "0.8rem" }}>
                      {tot > 0 ? `${tot} game${tot === 1 ? "" : "s"}` : "Study session"}
                    </div>
                  </div>
                  <div style={{ flex: 1, minWidth: 160 }}>
                    {tot > 0 && (
                      <div className="wdl-bar" style={{ marginBottom: 8 }}>
                        <div className="wdl-w" style={{ width: `${(w / tot) * 100}%` }} />
                        <div className="wdl-d" style={{ width: `${(dr / tot) * 100}%` }} />
                        <div className="wdl-l" style={{ width: `${(l / tot) * 100}%` }} />
                      </div>
                    )}
                    <div className="chips">
                      {d.games.map((g) => {
                        const delta = g.rpAfter !== null && g.rpBefore !== null ? g.rpAfter - g.rpBefore : null;
                        return (
                          <span key={g.perf} className="tag tabular wrap-tag">
                            {formatPerfName(g.perf)}: {g.win}W {g.loss}L{g.draw ? ` ${g.draw}D` : ""}
                            {delta !== null && delta !== 0 ? (
                              <span
                                style={{
                                  fontWeight: 600,
                                  color: delta > 0 ? "var(--pine)" : "var(--crimson)",
                                }}
                              >
                                {delta > 0 ? `+${delta}` : delta}
                              </span>
                            ) : null}
                          </span>
                        );
                      })}
                      {d.puzzles && (
                        <span className="tag tabular wrap-tag">
                          Puzzles: {d.puzzles.win}/{d.puzzles.win + d.puzzles.loss}
                        </span>
                      )}
                      {d.studiesCount > 0 && (
                        <span className="tag good wrap-tag">
                          {d.studiesCount} study edit{d.studiesCount === 1 ? "" : "s"}
                        </span>
                      )}
                    </div>
                  </div>
                </div>
              );
            })}
        </div>
      </section>
    </div>
  );
}

function RepertoirePage() {
  const session = useSession();
  const qc = useQueryClient();
  const [authorQuery, setAuthorQuery] = useState("");
  const [activeAuthor, setActiveAuthor] = useState<string | null>(null);
  const [filterText, setFilterText] = useState("");
  const [importingId, setImportingId] = useState<string | null>(null);
  const [studyId, setStudyId] = useState("sample01");
  const [title, setTitle] = useState("Polish & QGD Sample Study");
  const [pgn, setPgn] = useState(SAMPLE_STUDY_PGN);

  const browseAuthor = activeAuthor || session.data?.player?.lichessUsername || "";

  const studiesListQ = useQuery({
    queryKey: ["lichess-studies", browseAuthor],
    enabled: Boolean(session.data?.signedIn && browseAuthor),
    staleTime: 60_000,
    retry: false,
    queryFn: () =>
      apiJson<{
        username: string;
        studies: {
          id: string;
          name: string;
          updatedAt: number;
          imported: boolean;
          chapterCount: number | null;
        }[];
      }>(`/api/lichess/studies?username=${encodeURIComponent(browseAuthor)}`),
  });

  const syncedQ = useQuery({
    queryKey: ["studies"],
    enabled: Boolean(session.data?.signedIn),
    queryFn: () =>
      apiJson<{
        studies: { study_id: string; title: string; chapter_count: number; skipped_invalid: number }[];
      }>("/api/studies"),
  });

  const importStudy = useMutation({
    mutationFn: (vars: { studyId: string; title?: string; pgn?: string }) => {
      setImportingId(vars.studyId);
      return apiJson<{ studyId: string; chapterCount: number; nodeCount: number; skippedInvalid: number }>(
        "/api/studies/import",
        { method: "POST", body: JSON.stringify(vars) },
      );
    },
    onSettled: () => setImportingId(null),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["studies"] });
      qc.invalidateQueries({ queryKey: ["lichess-studies"] });
    },
  });

  if (!session.data?.signedIn) return <SignInCard />;

  const filtered = (studiesListQ.data?.studies ?? []).filter((s) =>
    s.name.toLowerCase().includes(filterText.trim().toLowerCase()),
  );

  return (
    <div>
      <div className="page-head">
        <div>
          <h1 className="page-title">Studies</h1>
          <p className="page-sub">
            Import Lichess Studies with all variations, arrows, and commentary kept intact.
          </p>
        </div>
      </div>

      <div className="study-toolbar">
        <input
          className="filter-input"
          aria-label="Filter studies by name"
          placeholder="Filter studies by title"
          value={filterText}
          onChange={(e) => setFilterText(e.target.value)}
        />
        <input
          aria-label="Browse another Lichess author"
          placeholder={`Author (${browseAuthor})`}
          value={authorQuery}
          onChange={(e) => setAuthorQuery(e.target.value)}
        />
        <button
          className="secondary"
          onClick={() => setActiveAuthor(authorQuery.trim() || null)}
        >
          Load
        </button>
      </div>

      {importStudy.data && (
        <p className="tag good wrap-tag" style={{ marginBottom: 14 }}>
          Imported {importStudy.data.chapterCount} chapter{importStudy.data.chapterCount === 1 ? "" : "s"} ({importStudy.data.nodeCount} positions saved{importStudy.data.skippedInvalid > 0 ? `, ${importStudy.data.skippedInvalid} skipped` : ""}).
        </p>
      )}
      {importStudy.error && (
        <p className="tag bad wrap-tag" style={{ marginBottom: 14 }}>{importStudy.error.message}</p>
      )}

      <section className="ledger-section">
        <div className="ledger-head">
          <h3>Studies by {browseAuthor}</h3>
          {activeAuthor && (
            <button className="ghost sm" onClick={() => { setActiveAuthor(null); setAuthorQuery(""); }}>
              Back to my Studies
            </button>
          )}
        </div>
        <div className="ledger-list">
          {studiesListQ.isLoading && (
            <>
              <div className="skeleton" />
              <div className="skeleton" />
            </>
          )}
          {studiesListQ.error && (
            <div style={{ padding: "14px 0" }}>
              <p className="tag bad wrap-tag">{studiesListQ.error.message}</p>
            </div>
          )}
          {!studiesListQ.isLoading && !studiesListQ.error && filtered.length === 0 && (
            <p className="muted">No Studies matched for {browseAuthor}. Clear the filter or enter another username.</p>
          )}
          {filtered.map((s) => (
            <div key={s.id} className="ledger-row">
              <div style={{ minWidth: 0, flex: 1 }}>
                <div style={{ fontWeight: 600, fontSize: "0.96rem" }}>{s.name}</div>
                <div className="meta-line">
                  <span>Updated {formatShortDate(s.updatedAt)}</span>
                  <span className="code-text">{s.id}</span>
                  {s.imported && s.chapterCount !== null && (
                    <span style={{ color: "var(--pine)", fontWeight: 500 }}>
                      {s.chapterCount} chapter{s.chapterCount === 1 ? "" : "s"} imported
                    </span>
                  )}
                </div>
              </div>
              <button
                className={s.imported ? "secondary sm" : "sm"}
                disabled={importStudy.isPending}
                onClick={() => importStudy.mutate({ studyId: s.id, title: s.name })}
              >
                {importingId === s.id ? "Importing…" : s.imported ? "Re-import" : "Import"}
              </button>
            </div>
          ))}
        </div>
      </section>

      {(syncedQ.data?.studies.length ?? 0) > 0 && (
        <section className="ledger-section">
          <div className="ledger-head">
            <h3>Imported in Chess Coach</h3>
          </div>
          <div className="ledger-list">
            {syncedQ.data?.studies.map((s) => (
              <div key={s.study_id} className="ledger-row">
                <div>
                  <strong>{s.title}</strong>{" "}
                  <span className="muted code-text">{s.study_id}</span>
                </div>
                <span className="tag good tabular">
                  {s.chapter_count} chapter{s.chapter_count === 1 ? "" : "s"}
                </span>
              </div>
            ))}
          </div>
        </section>
      )}

      <details className="disclosure">
        <summary>
          <span>Import by Study ID or PGN</span>
          <span className="muted">+</span>
        </summary>
        <div className="disclosure-body" style={{ display: "grid", gap: 12, maxWidth: 560 }}>
          <label>
            <span className="muted">Study ID</span>
            <input aria-label="Study ID" value={studyId} onChange={(e) => setStudyId(e.target.value)} />
          </label>
          <label>
            <span className="muted">Title</span>
            <input aria-label="Study label" value={title} onChange={(e) => setTitle(e.target.value)} />
          </label>
          <label>
            <span className="muted">PGN (leave blank to fetch directly from Lichess)</span>
            <textarea aria-label="Study PGN" value={pgn} onChange={(e) => setPgn(e.target.value)} />
          </label>
          <div>
            <button
              className="secondary"
              onClick={() => importStudy.mutate({ studyId, title, pgn: pgn.trim() || undefined })}
              disabled={importStudy.isPending}
            >
              {importStudy.isPending ? "Importing…" : "Import study"}
            </button>
          </div>
        </div>
      </details>
    </div>
  );
}

type GameDetailScoreSide = {
  accuracy: number | null;
  acpl: number | null;
  inaccuracy: number;
  mistake: number;
  blunder: number;
  phases?: { opening?: number; middlegame?: number; endgame?: number };
  source: "lichess" | "computed" | "none";
};

type GameDetailMoment = {
  id: string;
  ply: number;
  moveNumber: number;
  mover: "white" | "black";
  playedSan: string;
  bestSan: string | null;
  judgment: "Inaccuracy" | "Mistake" | "Blunder" | "Study" | "Good";
  winPctLoss: number;
  clockSec?: number | null;
  timeSpentSec?: number | null;
  witnessPv: string[];
  studyChapter: string | null;
  studyExpected: string | null;
  studyNote: string | null;
  deterministicFallback: string;
  whyNotPlayedFallback?: string;
  betterPlanFallback?: string;
};

type GameDigestRes = {
  summary: string;
  takeaway: string;
  model: string;
  source: string;
  fallbackReason?: string;
  moments: {
    id: string;
    ply: number;
    headline: string;
    why: string;
    whyNotPlayed?: string;
    betterPlan?: string;
    plan: string;
    status: "verified" | "repaired" | "fallback";
  }[];
};

type EvalScoreLike = { kind: "cp"; whiteCp: number } | { kind: "mate"; mateIn: number; whiteSign: 1 | -1 } | null;

function scoreToWhitePct(score: EvalScoreLike): number {
  if (!score) return 50;
  return score.kind === "mate"
    ? score.whiteSign > 0 ? 100 : 0
    : whiteWinPctFromCpLocal(score.whiteCp);
}

function EvalSparkline(props: {
  readonly plies: readonly { readonly ply: number; readonly evalAfter: EvalScoreLike; readonly judgment: string | null }[];
  readonly activePlyNum: number | null;
  readonly studyDevPly: number | null;
  readonly localEvals: ReadonlyMap<number, LocalPlyEval>;
  readonly onSelectIdx: (idx: number) => void;
}) {
  const { plies, activePlyNum, studyDevPly, localEvals, onSelectIdx } = props;
  if (plies.length < 2) return null;
  const W = 320;
  const H = 48;
  const points = plies.map((p, idx) => {
    const sc = p.evalAfter ?? localEvals.get(p.ply)?.score ?? null;
    const pct = scoreToWhitePct(sc);
    const x = (idx / Math.max(1, plies.length - 1)) * W;
    const y = H - 3 - (pct / 100) * (H - 6);
    return { x, y, pct, ply: p.ply, idx, judgment: p.judgment };
  });
  const lineD = points.map((pt, i) => `${i === 0 ? "M" : "L"}${pt.x.toFixed(1)},${pt.y.toFixed(1)}`).join(" ");
  const areaD = `${lineD} L${W},${H} L0,${H} Z`;
  const activePt = points.find((pt) => pt.ply === activePlyNum) ?? null;
  const hasAnyEval = plies.some((p) => p.evalAfter !== null) || localEvals.size > 0;
  if (!hasAnyEval) return null;

  return (
    <div className="eval-spark-wrap" aria-label="Evaluation graph">
      <svg
        viewBox={`0 0 ${W} ${H}`}
        preserveAspectRatio="none"
        className="eval-spark-svg"
        role="img"
        aria-label="Game evaluation over time; click to jump to a move"
        onClick={(e) => {
          const rect = e.currentTarget.getBoundingClientRect();
          const frac = Math.max(0, Math.min(1, (e.clientX - rect.left) / Math.max(1, rect.width)));
          const idx = Math.round(frac * (plies.length - 1));
          onSelectIdx(idx);
        }}
      >
        <line x1="0" y1={H / 2} x2={W} y2={H / 2} stroke="#c8cfc8" strokeWidth="1" strokeDasharray="3 3" />
        <path d={areaD} fill="rgba(26, 35, 34, 0.09)" />
        <path d={lineD} fill="none" stroke="#1a2322" strokeWidth="1.6" />
        {points.map((pt) => {
          const isStudy = studyDevPly === pt.ply;
          const color = isStudy
            ? "#29664a"
            : pt.judgment === "Blunder"
              ? "#a43831"
              : pt.judgment === "Mistake"
                ? "#a86c1a"
                : null;
          if (!color) return null;
          return <circle key={pt.ply} cx={pt.x} cy={pt.y} r="3" fill={color} />;
        })}
        {activePt && (
          <line x1={activePt.x} y1="0" x2={activePt.x} y2={H} stroke="#1d4ed8" strokeWidth="1.8" />
        )}
      </svg>
    </div>
  );
}

function GameReviewPage() {
  const { gameId } = useParams({ from: "/games/$gameId" });
  const session = useSession();
  const qc = useQueryClient();
  const [plyIdx, setPlyIdx] = useState<number | null>(null);
  const [hideHints, setHideHints] = useState(false);
  const [revealedPlys, setRevealedPlys] = useState<number[]>([]);
  const [engineProgress, setEngineProgress] = useState<string | null>(null);
  const [engineError, setEngineError] = useState<string | null>(null);
  const [autoRanEngine, setAutoRanEngine] = useState(false);
  const [localEvals, setLocalEvals] = useState<Map<number, LocalPlyEval>>(() => new Map());
  const scanAbortRef = useRef<AbortController | null>(null);
  const activeChipRef = useRef<HTMLButtonElement | null>(null);
  const moveStripRef = useRef<HTMLDivElement | null>(null);
  const [ecoTable, setEcoTable] = useState<EcoEpdTable | null>(null);
  const [tbResult, setTbResult] = useState<{ fen: string; text: string } | null>(null);
  const [tbLoading, setTbLoading] = useState(false);
  const [autoDigestTriggered, setAutoDigestTriggered] = useState(false);
  const [liveDigest, setLiveDigest] = useState<GameDigestRes | null>(null);
  const [question, setQuestion] = useState("");
  const [targetStudyId, setTargetStudyId] = useState("");
  const [writebackPreview, setWritebackPreview] = useState<{ pgn: string; readOnlyCopyOnly: boolean } | null>(null);

  useEffect(() => {
    void loadBrowserEcoTable().then((t) => setEcoTable(t));
  }, []);

  const studiesQ = useQuery({
    queryKey: ["studies"],
    enabled: Boolean(session.data?.signedIn),
    queryFn: () =>
      apiJson<{ studies: { study_id: string; title: string }[] }>("/api/studies"),
  });

  useEffect(() => {
    const first = studiesQ.data?.studies[0]?.study_id;
    if (first && !targetStudyId) setTargetStudyId(first);
  }, [studiesQ.data, targetStudyId]);

  const gameQ = useQuery({
    queryKey: ["game", gameId],
    enabled: Boolean(session.data?.signedIn),
    queryFn: () =>
      apiJson<{
        game: {
          id: string;
          playerColor: "white" | "black";
          openingName: string | null;
          hasLichessAnalysis: boolean;
          deviation:
            | { kind: "none"; lastMatchedPly: number }
            | {
                kind: "player" | "opponent";
                ply: number;
                playedSan: string;
                expected: { expectedSan: string; chapterName: string; notesVerbatim: string[]; shapes: string[] };
              };
          plies: {
            ply: number;
            positionKey: string;
            fenBefore: string;
            fenAfter: string;
            san: string;
            playedUci?: string | null;
            mover: "white" | "black";
            winPctLoss: number;
            evalBefore: EvalScoreLike;
            evalAfter: EvalScoreLike;
            bestUci: string | null;
            bestSan: string | null;
            variation: string[];
            judgment: "Inaccuracy" | "Mistake" | "Blunder" | null;
            clockSec: number | null;
            timeSpentSec?: number | null;
          }[];
        };
        scoreSummary: { white: GameDetailScoreSide; black: GameDetailScoreSide };
        keyMoments: GameDetailMoment[];
        cachedDigest: GameDigestRes | null;
        deterministicNote: string | null;
        coachingNotes: {
          id: string;
          question: string | null;
          result: { kind: "verified" | "fallback"; text: string; verdict: { kind: string; source: string; reasons?: string[] } };
        }[];
      }>(`/api/games/${gameId}`),
  });

  const digestMut = useMutation({
    mutationFn: () => {
      const prefs = readByoPrefs();
      return apiJson<{ cacheHit: boolean; digest: GameDigestRes }>(`/api/games/${gameId}/digest`, {
        method: "POST",
        body: JSON.stringify({
          byoGoogleApiKey: prefs.key || null,
          byoModel: prefs.model || null,
        }),
      });
    },
    onSuccess: (res) => setLiveDigest(res.digest),
  });

  useEffect(() => {
    scanAbortRef.current?.abort();
    setAutoDigestTriggered(false);
    setAutoRanEngine(false);
    setLiveDigest(null);
    setLocalEvals(new Map());
    setTbResult(null);
    setPlyIdx(null);
    setRevealedPlys([]);
    return () => {
      scanAbortRef.current?.abort();
    };
  }, [gameId]);

  useEffect(() => {
    if (!gameQ.data) return;
    if (plyIdx === null) {
      const rank = (km: GameDetailMoment) => {
        if (km.judgment === "Blunder") return km.mover === gameQ.data.game.playerColor ? 5 : 3;
        if (km.judgment === "Mistake") return 4;
        if (km.judgment === "Study") return km.mover === gameQ.data.game.playerColor ? 3.5 : 1;
        if (km.judgment === "Inaccuracy") return 2;
        return 0;
      };
      const bestMoment = [...gameQ.data.keyMoments].sort(
        (a, b) => rank(b) - rank(a) || b.winPctLoss - a.winPctLoss,
      )[0];
      const d = gameQ.data.game.deviation;
      if (bestMoment) setPlyIdx(Math.max(0, bestMoment.ply - 1));
      else setPlyIdx(d.kind === "none" ? 0 : Math.max(0, d.ply - 1));
    }
    if (gameQ.data.cachedDigest) {
      setLiveDigest(gameQ.data.cachedDigest);
    } else if (!autoDigestTriggered && !digestMut.isPending) {
      setAutoDigestTriggered(true);
      digestMut.mutate();
    }
  }, [gameQ.data, plyIdx, autoDigestTriggered]);

  // Keyboard navigation (← / → step, Home / End jump, b / m next blunder/mistake)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
      const plies = gameQ.data?.game.plies ?? [];
      if (plies.length === 0) return;
      if (e.key === "ArrowLeft") {
        e.preventDefault();
        setPlyIdx((p) => Math.max(0, (p ?? 0) - 1));
      } else if (e.key === "ArrowRight") {
        e.preventDefault();
        setPlyIdx((p) => Math.min(plies.length - 1, (p ?? 0) + 1));
      } else if (e.key === "Home") {
        e.preventDefault();
        setPlyIdx(0);
      } else if (e.key === "End") {
        e.preventDefault();
        setPlyIdx(plies.length - 1);
      } else if (e.key === "b" || e.key === "m") {
        const want = e.key === "b" ? "Blunder" : "Mistake";
        const cur = plyIdx ?? 0;
        const nextIdx =
          plies.findIndex((pl, idx) => idx > cur && pl.judgment === want) !== -1
            ? plies.findIndex((pl, idx) => idx > cur && pl.judgment === want)
            : plies.findIndex((pl) => pl.judgment === want);
        if (nextIdx >= 0) setPlyIdx(nextIdx);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [gameQ.data, plyIdx]);

  // Keep active chip centered inside the horizontal move strip without scrolling the outer page
  useEffect(() => {
    const strip = moveStripRef.current;
    const chip = activeChipRef.current;
    if (!strip || !chip) return;
    const target = chip.offsetLeft - strip.clientWidth / 2 + chip.clientWidth / 2;
    strip.scrollLeft = Math.max(0, target);
  }, [plyIdx]);

  const activePly = useMemo(() => {
    const plies = gameQ.data?.game.plies ?? [];
    if (plies.length === 0) return null;
    const i = Math.min(Math.max(0, plyIdx ?? 0), plies.length - 1);
    return plies[i] ?? null;
  }, [gameQ.data, plyIdx]);

  const ecoOpening = useMemo(() => {
    const plies = gameQ.data?.game.plies ?? [];
    if (!ecoTable || plies.length === 0) return null;
    return findDeepestEcoMatch(
      ecoTable,
      plies.slice(0, 24).map((p) => p.positionKey),
    );
  }, [ecoTable, gameQ.data]);

  const runBrowserEngine = async (targetFen?: string, silent?: boolean) => {
    const fenToRun = targetFen ?? activePly?.fenBefore;
    if (!fenToRun) return;
    setEngineError(null);
    setEngineProgress(silent ? "Checking locally (SF19)…" : "Analyzing position…");
    try {
      const analysis = await runStockfishInBrowser({
        fen: fenToRun,
        pass: 1,
        onProgress: (txt) => setEngineProgress(txt),
      });
      await apiJson(`/api/games/${gameId}/evidence`, {
        method: "POST",
        body: JSON.stringify({ ...analysis, fen: fenToRun }),
      });
      setEngineProgress(`Local depth ${analysis.depth} ready`);
      qc.invalidateQueries({ queryKey: ["game", gameId] });
    } catch (err) {
      setEngineError(err instanceof Error ? err.message : "Engine error");
      setEngineProgress(null);
    }
  };

  const runFullSweep = async () => {
    const plies = gameQ.data?.game.plies ?? [];
    if (plies.length === 0) return;
    scanAbortRef.current?.abort();
    const ctrl = new AbortController();
    scanAbortRef.current = ctrl;
    setEngineError(null);
    setEngineProgress("Starting local scan…");
    try {
      const results = await runFullGameAnalysisInBrowser({
        plies,
        ecoBookKeys: ecoTable ?? undefined,
        signal: ctrl.signal,
        onPly: (ev, done, total, pass) => {
          setLocalEvals((prev) => {
            const next = new Map(prev);
            next.set(ev.ply, ev);
            return next;
          });
          setEngineProgress(
            pass === 1 ? `Local scan ${done}/${total} · d${ev.depth}` : `Refining ${done}/${total} · d${ev.depth}`,
          );
        },
      });
      if (!ctrl.signal.aborted) {
        setEngineProgress(`Local scan ready (${results.length} plies)`);
      }
    } catch (err) {
      if (!ctrl.signal.aborted) {
        setEngineError(err instanceof Error ? err.message : "Local scan failed");
        setEngineProgress(null);
      }
    }
  };

  // Zero-click background two-pass SF19 Lite sweep on unanalyzed games
  useEffect(() => {
    if (!gameQ.data || autoRanEngine || gameQ.data.game.hasLichessAnalysis) return;
    setAutoRanEngine(true);
    void runFullSweep();
  }, [gameQ.data, autoRanEngine]);

  const checkTablebase = async (fen: string) => {
    setTbLoading(true);
    try {
      const res = await apiJson<{
        available: boolean;
        category?: string;
        dtz?: number | null;
        bestMoves?: { san?: string; category?: string; dtz?: number | null }[];
        reason?: string;
      }>(`/api/tablebase?fen=${encodeURIComponent(fen)}`);
      if (!res.available) {
        setTbResult({ fen, text: `Tablebase unavailable: ${res.reason ?? "miss"}.` });
      } else {
        const top = res.bestMoves?.[0];
        setTbResult({
          fen,
          text: `Exact endgame verdict: ${res.category}${res.dtz != null ? ` (DTZ ${Math.abs(res.dtz)})` : ""}${top?.san ? ` · Best: ${top.san}` : ""}.`,
        });
      }
    } catch {
      setTbResult({ fen, text: "Could not reach tablebase right now." });
    } finally {
      setTbLoading(false);
    }
  };

  const askCoach = useMutation({
    mutationFn: () => {
      const prefs = readByoPrefs();
      return apiJson("/api/coach", {
        method: "POST",
        body: JSON.stringify({
          gameId,
          question: question.trim() || null,
          byoGoogleApiKey: prefs.key || null,
          byoModel: prefs.model || null,
        }),
      });
    },
    onSuccess: () => {
      setQuestion("");
      qc.invalidateQueries({ queryKey: ["game", gameId] });
    },
  });

  const previewWriteback = useMutation({
    mutationFn: () =>
      apiJson<{ pgn: string; readOnlyCopyOnly: boolean }>("/api/study/writeback", {
        method: "POST",
        body: JSON.stringify({ studyId: targetStudyId || "sample01", gameId, dryRun: true }),
      }),
    onSuccess: (d) => setWritebackPreview(d),
  });

  if (!session.data?.signedIn) return <SignInCard />;
  if (gameQ.isLoading || !gameQ.data) return <p className="muted">Loading game…</p>;

  const { game, scoreSummary, keyMoments, deterministicNote, coachingNotes } = gameQ.data;
  const myScore = game.playerColor === "white" ? scoreSummary.white : scoreSummary.black;
  const activeDigest = liveDigest ?? gameQ.data.cachedDigest;
  const digestById = new Map((activeDigest?.moments ?? []).map((m) => [m.id, m]));
  const localForActive = activePly ? localEvals.get(activePly.ply) : undefined;
  const currentScore: EvalScoreLike = activePly?.evalBefore ?? activePly?.evalAfter ?? localForActive?.score ?? null;
  const whiteRibbonPct = scoreToWhitePct(currentScore);
  const pieceCount = activePly
    ? (activePly.fenBefore.split(" ")[0] ?? "").match(/[pnbrqkPNBRQK]/g)?.length ?? 32
    : 32;

  const activeMoment = activePly ? keyMoments.find((km) => km.ply === activePly.ply) ?? null : null;
  const activeDm = activeMoment ? digestById.get(activeMoment.id) ?? null : null;
  const studyDevPly = game.deviation.kind !== "none" ? game.deviation.ply : null;

  const isHintHidden = Boolean(
    hideHints &&
      activePly &&
      keyMoments.some((km) => km.ply === activePly.ply) &&
      !revealedPlys.includes(activePly.ply),
  );

  const boardShapes: string[] = [];
  if (!isHintHidden && activePly) {
    if (game.deviation.kind !== "none" && game.deviation.ply === activePly.ply) {
      boardShapes.push(...game.deviation.expected.shapes);
    }
    const bestUci = activePly.bestUci ?? localForActive?.bestUci ?? null;
    if (activePly.playedUci && activePly.playedUci.length >= 4 && activePly.judgment) {
      const brush = activePly.judgment === "Inaccuracy" ? "Y" : "R";
      boardShapes.push(`${brush}${activePly.playedUci.slice(0, 4)}`);
    }
    if (bestUci && bestUci.length >= 4 && (activePly.judgment || localForActive)) {
      boardShapes.push(`G${bestUci.slice(0, 4)}`);
    }
  }

  const jumpToNextFlagged = () => {
    const cur = activePly?.ply ?? 0;
    const next = keyMoments.find((km) => km.ply > cur) ?? keyMoments[0];
    if (next) setPlyIdx(Math.max(0, next.ply - 1));
  };

  return (
    <div>
      <div className="page-head">
        <div>
          <h1 className="page-title" style={{ fontSize: "clamp(1.45rem, 3vw, 1.95rem)" }}>
            {game.openingName ?? ecoOpening?.name ?? game.id}
          </h1>
          <p className="page-sub" style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
            {ecoOpening && <span className="eco-badge">{ecoOpening.eco} · {ecoOpening.name}</span>}
            <span>
              Playing {game.playerColor}, {game.plies.length} half-moves
              {!game.hasLichessAnalysis && " · local SF19 scan"}
            </span>
          </p>
        </div>
        <div className="row">
          <a
            href={`https://lichess.org/${game.id}`}
            target="_blank"
            rel="noreferrer"
            className="btn-link ghost sm"
          >
            Open on Lichess
          </a>
          <Link to="/" className="btn-link secondary sm">Back to games</Link>
        </div>
      </div>

      <div className="review-grid">
        <div className="board-col">
          <div className="board-pedestal">
            <div className="eval-ribbon-wrap" aria-label="Evaluation bar">
              <div className="eval-ribbon">
                <div className="eval-ribbon-white" style={{ width: `${whiteRibbonPct}%` }} />
              </div>
              <span className="eval-ribbon-label">{formatWhiteEval(currentScore)}</span>
            </div>

            {activePly && (
              <BoardView fen={activePly.fenBefore} orientation={game.playerColor} shapes={boardShapes} />
            )}

            <EvalSparkline
              plies={game.plies}
              activePlyNum={activePly?.ply ?? null}
              studyDevPly={studyDevPly}
              localEvals={localEvals}
              onSelectIdx={(idx) => setPlyIdx(idx)}
            />

            <div className="row" style={{ justifyContent: "center", marginTop: 10 }}>
              <button className="secondary sm" onClick={() => setPlyIdx((p) => Math.max(0, (p ?? 0) - 1))}>
                Prev
              </button>
              <span className="tag tabular">
                Move {Math.ceil((activePly?.ply ?? 1) / 2)} · {activePly?.ply ?? 0}/{game.plies.length}
                {activePly && activePly.judgment ? ` · ${activePly.judgment}` : ""}
              </span>
              <button
                className="secondary sm"
                onClick={() => setPlyIdx((p) => Math.min(game.plies.length - 1, (p ?? 0) + 1))}
              >
                Next
              </button>
            </div>

            <div ref={moveStripRef} className="move-strip" aria-label="Game moves">
              {game.plies.map((pl, idx) => {
                const isActive = activePly?.ply === pl.ply;
                const isStudy = studyDevPly === pl.ply;
                const glyph =
                  pl.judgment === "Blunder"
                    ? "??"
                    : pl.judgment === "Mistake"
                      ? "?"
                      : pl.judgment === "Inaccuracy"
                        ? "?!"
                        : isStudy
                          ? "•"
                          : "";
                const glyphCls =
                  pl.judgment === "Blunder"
                    ? "glyph-blunder"
                    : pl.judgment === "Mistake"
                      ? "glyph-mistake"
                      : pl.judgment === "Inaccuracy"
                        ? "glyph-inacc"
                        : "glyph-study";
                return (
                  <button
                    key={pl.ply}
                    ref={isActive ? activeChipRef : null}
                    type="button"
                    className={`move-chip ${isActive ? "active" : ""}`}
                    onClick={() => setPlyIdx(idx)}
                  >
                    {pl.mover === "white" && <span className="move-chip-num">{Math.ceil(pl.ply / 2)}.</span>}
                    <span>{pl.san}</span>
                    {glyph && <span className={glyphCls}>{glyph}</span>}
                  </button>
                );
              })}
            </div>

            <div className="between" style={{ marginTop: 8, gap: 6 }}>
              <button className="ghost sm" onClick={() => runBrowserEngine()}>
                Check position (SF19)
              </button>
              {engineProgress && (
                <span className="muted" style={{ fontSize: "0.76rem" }}>{engineProgress}</span>
              )}
            </div>
            {engineError && <p className="tag bad wrap-tag" style={{ marginTop: 8 }}>{engineError}</p>}
          </div>
        </div>

        <div>
          <section className="score-strip" aria-label="Game scoring summary">
            <div className="score-stat">
              <div className="score-stat-label">
                Accuracy {myScore.source === "lichess" ? "" : myScore.source === "computed" ? "(est)" : ""}
              </div>
              <div className="score-stat-val">{myScore.accuracy !== null ? `${myScore.accuracy}%` : "—"}</div>
            </div>
            <div className="score-stat">
              <div className="score-stat-label">ACPL</div>
              <div className="score-stat-val">{myScore.acpl !== null ? myScore.acpl : "—"}</div>
            </div>
            <div className="score-stat">
              <div className="score-stat-label"><span className="dot mistake" />Mistakes</div>
              <div className="score-stat-val">{myScore.mistake}</div>
            </div>
            <div className="score-stat">
              <div className="score-stat-label"><span className="dot blunder" />Blunders</div>
              <div className="score-stat-val">{myScore.blunder}</div>
            </div>
          </section>

          {/* Integrated upfront explanation for the currently displayed move (zero extra clicks) */}
          {activeMoment ? (
            <section className="step-explain-card" aria-label="Current move explanation">
              <div className="moment-top">
                <span className="row" style={{ gap: 7, flexWrap: "nowrap" }}>
                  <span
                    className={`dot ${
                      activeMoment.judgment === "Blunder"
                        ? "blunder"
                        : activeMoment.judgment === "Mistake"
                          ? "mistake"
                          : activeMoment.judgment === "Study"
                            ? "study"
                            : activeMoment.judgment === "Inaccuracy"
                              ? "inacc"
                              : "good"
                    }`}
                  />
                  <strong className="code-text">
                    {activeMoment.moveNumber}
                    {activeMoment.mover === "white" ? "." : "..."}
                    {activeMoment.playedSan}
                  </strong>
                  {!isHintHidden && activeMoment.bestSan && activeMoment.bestSan !== activeMoment.playedSan && (
                    <span className="muted code-text">→ {activeMoment.bestSan}</span>
                  )}
                </span>
                <span className="row" style={{ gap: 6, flexWrap: "nowrap" }}>
                  {activePly?.timeSpentSec != null && (
                    <span className="tag tabular">{Math.round(activePly.timeSpentSec)}s</span>
                  )}
                  <span
                    className={`tag ${
                      activeMoment.judgment === "Blunder"
                        ? "bad"
                        : activeMoment.judgment === "Mistake"
                          ? "warn"
                          : activeMoment.judgment === "Study"
                            ? "good"
                            : ""
                    }`}
                  >
                    {activeMoment.judgment}
                  </span>
                </span>
              </div>

              {isHintHidden ? (
                <div className="between" style={{ marginTop: 8 }}>
                  <span className="muted" style={{ fontSize: "0.86rem" }}>
                    Spot the stronger move before revealing the coach&rsquo;s note.
                  </span>
                  <button
                    className="secondary sm"
                    onClick={() => setRevealedPlys((prev) => [...prev, activeMoment.ply])}
                  >
                    Show answer
                  </button>
                </div>
              ) : (
                <>
                  <div className="moment-headline" style={{ marginTop: 4 }}>
                    {activeDm?.headline ?? `Move ${activeMoment.moveNumber} (${activeMoment.playedSan})`}
                  </div>
                  <div className="step-callouts">
                    <div className="step-callout avoid">
                      <strong>
                        {activeMoment.judgment === "Study" && activeMoment.mover !== game.playerColor
                          ? "What changed:"
                          : `Why avoid ${activeMoment.playedSan}:`}
                      </strong>{" "}
                      {activeDm?.whyNotPlayed || activeMoment.whyNotPlayedFallback || activeDm?.why || activeMoment.deterministicFallback}
                    </div>
                    <div className="step-callout try">
                      <strong>
                        {activeMoment.judgment === "Study" && activeMoment.mover !== game.playerColor
                          ? "How to respond:"
                          : `Try ${activeMoment.bestSan ?? activeMoment.studyExpected ?? "a safer move"} instead:`}
                      </strong>{" "}
                      {activeDm?.betterPlan || activeMoment.betterPlanFallback || activeDm?.plan || "Check threats before committing."}
                    </div>
                  </div>
                  {activeMoment.studyNote && (
                    <blockquote className="study-quote" style={{ fontSize: "0.86rem", marginTop: 8 }}>
                      &ldquo;{activeMoment.studyNote}&rdquo;
                    </blockquote>
                  )}
                  {activeMoment.witnessPv.length > 0 && (
                    <div className="pv-strip">Line: {activeMoment.witnessPv.slice(0, 6).join(" ")}</div>
                  )}
                </>
              )}
              {pieceCount <= 7 && activePly && (
                <div style={{ marginTop: 8 }}>
                  <button className="ghost sm" disabled={tbLoading} onClick={() => checkTablebase(activePly.fenBefore)}>
                    {tbLoading ? "Checking tablebase…" : "Check tablebase (≤7 pcs)"}
                  </button>
                  {tbResult?.fen === activePly.fenBefore && <div className="tb-box">{tbResult.text}</div>}
                </div>
              )}
            </section>
          ) : (
            <section className="step-explain-card calm" aria-label="Current move status">
              <span className="muted" style={{ fontSize: "0.85rem" }}>
                Move {Math.ceil((activePly?.ply ?? 1) / 2)} ({activePly?.san ?? "—"}) · no major swing flagged here.
              </span>
              <div className="row" style={{ gap: 6 }}>
                {pieceCount <= 7 && activePly && (
                  <button className="ghost sm" disabled={tbLoading} onClick={() => checkTablebase(activePly.fenBefore)}>
                    {tbLoading ? "Checking…" : "Tablebase"}
                  </button>
                )}
                {keyMoments.length > 0 && (
                  <button className="secondary sm" onClick={jumpToNextFlagged}>
                    Next turning point
                  </button>
                )}
              </div>
              {pieceCount <= 7 && activePly && tbResult?.fen === activePly.fenBefore && (
                <div className="tb-box" style={{ width: "100%" }}>{tbResult.text}</div>
              )}
            </section>
          )}

          <section className="ledger-section">
            <div className="ledger-head">
              <div className="between" style={{ width: "100%", flexWrap: "nowrap" }}>
                <h3>Key moments</h3>
                <div className="row" style={{ gap: 8, flexWrap: "nowrap" }}>
                  <span className={`tag ${activeDigest ? (activeDigest.source === "deterministic_template" ? "" : "good") : ""}`}>
                    {digestMut.isPending ? "Preparing…" : activeDigest ? "Ready" : "Loading"}
                  </span>
                  <label className="row" style={{ fontSize: "0.78rem", color: "var(--muted)", cursor: "pointer", gap: 5, flexWrap: "nowrap", whiteSpace: "nowrap" }}>
                    <input
                      type="checkbox"
                      checked={hideHints}
                      onChange={(e) => {
                        setHideHints(e.target.checked);
                        setRevealedPlys([]);
                      }}
                    />
                    <span>Hide best</span>
                  </label>
                </div>
              </div>
              {activeDigest ? (
                <p className="muted" style={{ margin: "2px 0 0", fontSize: "0.86rem" }}>
                  {activeDigest.summary}
                </p>
              ) : digestMut.isPending ? (
                <p className="muted" style={{ margin: "2px 0 0", fontSize: "0.86rem" }}>
                  Preparing upfront notes for every turning point…
                </p>
              ) : null}
            </div>

            {activeDigest?.takeaway && (
              <p className="study-quote" style={{ marginBottom: 12 }}>
                {activeDigest.takeaway}
              </p>
            )}

            {activeDigest?.source === "deterministic_template" && activeDigest.fallbackReason?.includes("limit") && (
              <p className="muted" style={{ fontSize: "0.8rem", margin: "4px 0 10px" }}>
                Free AI quota reached — showing verified deterministic facts.{" "}
                <Link to="/leaks" style={{ color: "var(--cobalt)" }}>Add a free Google AI key</Link>.
              </p>
            )}

            <div className="ledger-list">
              {keyMoments.map((km) => {
                const dm = digestById.get(km.id);
                const isSelected = activePly?.ply === km.ply;
                const concealed = hideHints && !revealedPlys.includes(km.ply);
                const dotCls =
                  km.judgment === "Blunder"
                    ? "blunder"
                    : km.judgment === "Mistake"
                      ? "mistake"
                      : km.judgment === "Study"
                        ? "study"
                        : km.judgment === "Inaccuracy"
                          ? "inacc"
                          : "good";
                return (
                  <button
                    key={km.id}
                    type="button"
                    className={`moment-row ${isSelected ? "active" : ""}`}
                    onClick={() => setPlyIdx(Math.max(0, km.ply - 1))}
                  >
                    <div className="moment-top">
                      <span className="row" style={{ gap: 7, flexWrap: "nowrap" }}>
                        <span className={`dot ${dotCls}`} />
                        <span className="code-text" style={{ fontWeight: 600 }}>
                          {km.moveNumber}{km.mover === "white" ? "." : "..."}{km.playedSan}
                        </span>
                        {!concealed && km.bestSan && km.bestSan !== km.playedSan && (
                          <span className="muted code-text">→ {km.bestSan}</span>
                        )}
                      </span>
                      <span className={`tag ${km.judgment === "Blunder" ? "bad" : km.judgment === "Mistake" ? "warn" : km.judgment === "Study" ? "good" : ""}`}>
                        {km.judgment}
                      </span>
                    </div>

                    {concealed ? (
                      <div className="between" style={{ width: "100%" }}>
                        <span className="muted" style={{ fontSize: "0.84rem" }}>Try spotting the better move before revealing.</span>
                        <span
                          className="tag cobalt"
                          onClick={(e) => {
                            e.stopPropagation();
                            setRevealedPlys((prev) => [...prev, km.ply]);
                          }}
                        >
                          Show
                        </span>
                      </div>
                    ) : (
                      <>
                        <div className="moment-headline">{dm?.headline ?? `Move ${km.moveNumber} (${km.playedSan})`}</div>
                        <p className="moment-body">{dm?.why ?? km.deterministicFallback}</p>
                        {(dm?.whyNotPlayed || km.whyNotPlayedFallback) && (
                          <p className="moment-why-not">Avoid: {dm?.whyNotPlayed || km.whyNotPlayedFallback}</p>
                        )}
                        {(dm?.betterPlan || km.betterPlanFallback) && (
                          <p className="moment-better">Better: {dm?.betterPlan || km.betterPlanFallback}</p>
                        )}
                      </>
                    )}
                  </button>
                );
              })}
            </div>
          </section>

          <details className="disclosure">
            <summary>
              <span>Ask about this position</span>
              <span className="muted">+</span>
            </summary>
            <div className="disclosure-body">
              {deterministicNote && (
                <p className="muted" style={{ margin: "0 0 12px", fontSize: "0.86rem" }}>
                  {deterministicNote}
                </p>
              )}
              <div className="row">
                <input
                  aria-label="Ask the grounded coach"
                  placeholder="Ask about this position"
                  value={question}
                  onChange={(e) => setQuestion(e.target.value)}
                  style={{ flex: 1, minWidth: 180 }}
                />
                <button onClick={() => askCoach.mutate()} disabled={askCoach.isPending}>
                  {askCoach.isPending ? "Checking…" : "Ask coach"}
                </button>
              </div>
              {askCoach.error && <p className="tag bad wrap-tag" style={{ marginTop: 8 }}>{askCoach.error.message}</p>}
              {coachingNotes.map((n) => (
                <div key={n.id} style={{ marginTop: 12, paddingTop: 12, borderTop: "1px solid var(--rule)" }}>
                  <div className="between" style={{ marginBottom: 4 }}>
                    <span className="muted" style={{ fontSize: "0.82rem" }}>{n.question ?? "Post-game review"}</span>
                    <span className={`tag ${n.result.kind === "verified" ? "good" : "warn"}`}>
                      {n.result.kind === "verified" ? "Checked" : "Fallback note"}
                    </span>
                  </div>
                  <p style={{ margin: 0, fontSize: "0.9rem" }}>{n.result.text}</p>
                </div>
              ))}
            </div>
          </details>

          <details className="disclosure">
            <summary>
              <span>Save back to Lichess Study</span>
              <span className="muted">+</span>
            </summary>
            <div className="disclosure-body">
              <div className="row">
                {(studiesQ.data?.studies.length ?? 0) > 1 && (
                  <select
                    aria-label="Target Study"
                    value={targetStudyId}
                    onChange={(e) => setTargetStudyId(e.target.value)}
                    style={{ width: "auto" }}
                  >
                    {studiesQ.data?.studies.map((s) => (
                      <option key={s.study_id} value={s.study_id}>{s.title}</option>
                    ))}
                  </select>
                )}
                <button className="secondary sm" onClick={() => previewWriteback.mutate()}>
                  Preview PGN
                </button>
              </div>
              {writebackPreview && (
                <div style={{ marginTop: 10 }}>
                  <p className="muted" style={{ margin: "0 0 6px" }}>
                    {writebackPreview.readOnlyCopyOnly
                      ? "Read-only mode. Copy this PGN into Lichess manually."
                      : "Dry-run preview before writing to your Study chapter."}
                  </p>
                  <pre className="pgn-box">{writebackPreview.pgn}</pre>
                </div>
              )}
            </div>
          </details>
        </div>
      </div>
    </div>
  );
}

const LEAK_LABELS: Record<string, string> = {
  playerDeviations: "Left Study early",
  opponentGaps: "Unprepared replies",
  hangingMine: "Hanging pieces",
  isolatedPawns: "Isolated pawns",
  kingInCenter: "King in center",
  earlyOpeningLoss: "Early opening",
  middlegameLoss: "Middlegame",
  endgameLoss: "Endgame losses",
};

function LeaksPage() {
  const session = useSession();
  const qc = useQueryClient();
  const initialPrefs = useMemo(() => readByoPrefs(), []);
  const [byoKey, setByoKey] = useState(initialPrefs.key);
  const [byoModel, setByoModel] = useState(initialPrefs.model);
  const [rememberDevice, setRememberDevice] = useState(initialPrefs.remember);
  const [savedToast, setSavedToast] = useState(false);
  const [testResult, setTestResult] = useState<{ ok: boolean; message: string } | null>(null);

  const testKeyMut = useMutation({
    mutationFn: () =>
      apiJson<{ ok: boolean; message: string }>("/api/ai/test-key", {
        method: "POST",
        body: JSON.stringify({ apiKey: byoKey.trim(), model: byoModel }),
      }),
    onSuccess: (res) => setTestResult(res),
    onError: (err) => setTestResult({ ok: false, message: err instanceof Error ? err.message : "Test failed" }),
  });

  const leaksQ = useQuery({
    queryKey: ["leaks"],
    enabled: Boolean(session.data?.signedIn),
    queryFn: () =>
      apiJson<{
        inferredElo: number | null;
        zenMode: boolean;
        fsrsCardsTracked: number;
        totals: Record<string, number>;
        topGames: { gameId: string; openingName?: string | null; priorityScore: number }[];
      }>("/api/leaks"),
  });

  const toggleZen = useMutation({
    mutationFn: (zenMode: boolean) =>
      apiJson("/api/settings", { method: "PATCH", body: JSON.stringify({ zenMode }) }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["session"] });
      qc.invalidateQueries({ queryKey: ["leaks"] });
      qc.invalidateQueries({ queryKey: ["games"] });
      qc.invalidateQueries({ queryKey: ["lichess-profile"] });
      qc.invalidateQueries({ queryKey: ["lichess-activity"] });
      qc.invalidateQueries({ queryKey: ["lichess-games"] });
    },
  });

  if (!session.data?.signedIn) return <SignInCard />;

  const entries = Object.entries(leaksQ.data?.totals ?? {});
  const maxVal = Math.max(1, ...entries.map(([, v]) => v));
  const looksLikeGoogleKey = byoKey.trim().length === 0 || /^AIza[A-Za-z0-9_-]{20,}$/.test(byoKey.trim());

  return (
    <div>
      <div className="page-head">
        <div>
          <h1 className="page-title">Leaks &amp; settings</h1>
          <p className="page-sub">
            {leaksQ.data?.zenMode
              ? "Zen mode is on. Ratings stay hidden across the app while study difficulty adjusts quietly."
              : leaksQ.data?.inferredElo
                ? `Estimated strength around ${leaksQ.data.inferredElo}, ${leaksQ.data.fsrsCardsTracked} positions scheduled for review.`
                : "Import games to spot your recurring mistakes."}
          </p>
        </div>
        <button
          className="secondary sm"
          onClick={() => toggleZen.mutate(!leaksQ.data?.zenMode)}
        >
          {leaksQ.data?.zenMode ? "Turn off Zen mode" : "Turn on Zen mode"}
        </button>
      </div>

      <section className="ledger-section">
        <div className="ledger-head">
          <h3>Areas to practice</h3>
          <span className="tag good tabular">{leaksQ.data?.fsrsCardsTracked ?? 0} scheduled</span>
        </div>
        {entries.length === 0 ? (
          <p className="muted" style={{ marginTop: 12 }}>Import a few games to see where to focus next.</p>
        ) : (
          entries.map(([key, count]) => (
            <div key={key} className="leak-bar-row">
              <span className="muted">{LEAK_LABELS[key] ?? key}</span>
              <div className="leak-track">
                <div className="leak-fill" style={{ width: `${(count / maxVal) * 100}%` }} />
              </div>
              <span className="tabular" style={{ textAlign: "right", fontWeight: 500 }}>{count}</span>
            </div>
          ))
        )}
      </section>

      {(leaksQ.data?.topGames.length ?? 0) > 0 && (
        <section className="ledger-section">
          <div className="ledger-head">
            <h3>Worth revisiting</h3>
          </div>
          <div className="ledger-list">
            {leaksQ.data?.topGames.slice(0, 5).map((g) => (
              <Link key={g.gameId} to="/games/$gameId" params={{ gameId: g.gameId }} className="ledger-row">
                <span style={{ fontWeight: 500, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                  {g.openingName ?? g.gameId}
                </span>
                <span className="tag cobalt">Review</span>
              </Link>
            ))}
          </div>
        </section>
      )}

      <section className="ledger-section">
        <div className="ledger-head" style={{ marginBottom: 12 }}>
          <h3>Optional Google AI Studio key</h3>
          <a
            href="https://aistudio.google.com/apikey"
            target="_blank"
            rel="noreferrer"
            className="btn-link secondary sm"
          >
            Get free key
          </a>
        </div>
        <p className="muted" style={{ marginTop: 0, maxWidth: "62ch", fontSize: "0.9rem" }}>
          Works out of the box using built-in Cloudflare Workers AI (Gemma 4 26B). Add your own free Google AI
          Studio key for much higher daily limits (never saved on our server). Note: Google&rsquo;s free tier may
          use prompts to improve their models.
        </p>

        <div style={{ display: "grid", gap: 12, maxWidth: 540 }}>
          <label>
            <span className="muted">Model choice</span>
            <select
              aria-label="Google AI Studio model"
              value={byoModel}
              onChange={(e) => {
                setByoModel(e.target.value);
                setSavedToast(false);
                setTestResult(null);
              }}
            >
              {BYO_MODELS_UI.map((m) => (
                <option key={m.id} value={m.id}>{m.label}</option>
              ))}
            </select>
          </label>

          <label>
            <span className="muted">API key</span>
            <input
              type="password"
              aria-label="Optional Google AI Studio key"
              placeholder="Google AI Studio key"
              value={byoKey}
              onChange={(e) => {
                setByoKey(e.target.value);
                setSavedToast(false);
                setTestResult(null);
              }}
            />
          </label>
          {!looksLikeGoogleKey && (
            <span className="tag warn wrap-tag">Google AI Studio keys usually start with AIza…</span>
          )}

          <div className="radio-row" role="radiogroup" aria-label="Key storage preference">
            <label className="radio-opt">
              <input
                type="radio"
                name="byoStorage"
                checked={!rememberDevice}
                onChange={() => {
                  setRememberDevice(false);
                  setSavedToast(false);
                }}
              />
              <span>This tab only</span>
            </label>
            <label className="radio-opt">
              <input
                type="radio"
                name="byoStorage"
                checked={rememberDevice}
                onChange={() => {
                  setRememberDevice(true);
                  setSavedToast(false);
                }}
              />
              <span>Remember on this device</span>
            </label>
          </div>

          <div className="row">
            <button
              className="secondary"
              onClick={() => {
                saveByoPrefs(byoKey, byoModel, rememberDevice);
                setSavedToast(true);
              }}
            >
              {savedToast ? "Saved" : "Save"}
            </button>
            <button
              className="ghost"
              disabled={!byoKey.trim() || testKeyMut.isPending}
              onClick={() => testKeyMut.mutate()}
            >
              {testKeyMut.isPending ? "Testing…" : "Test key"}
            </button>
            {byoKey.trim() && (
              <button
                className="ghost sm"
                onClick={() => {
                  setByoKey("");
                  saveByoPrefs("", byoModel, false);
                  setTestResult(null);
                  setSavedToast(true);
                }}
              >
                Clear
              </button>
            )}
          </div>
          {testResult && (
            <p className={`tag wrap-tag ${testResult.ok ? "good" : "bad"}`} style={{ margin: 0 }}>
              {testResult.message}
            </p>
          )}
        </div>
      </section>
    </div>
  );
}

const rootRoute = createRootRoute({ component: AppLayout });
const gamesRoute = createRoute({ getParentRoute: () => rootRoute, path: "/", component: GamesPage });
const activityRoute = createRoute({ getParentRoute: () => rootRoute, path: "/activity", component: ActivityPage });
const repertoireRoute = createRoute({ getParentRoute: () => rootRoute, path: "/repertoire", component: RepertoirePage });
const gameReviewRoute = createRoute({ getParentRoute: () => rootRoute, path: "/games/$gameId", component: GameReviewPage });
const leaksRoute = createRoute({ getParentRoute: () => rootRoute, path: "/leaks", component: LeaksPage });

const router = createRouter({
  routeTree: rootRoute.addChildren([gamesRoute, activityRoute, repertoireRoute, gameReviewRoute, leaksRoute]),
});

const queryClient = new QueryClient();

createRoot(document.getElementById("root")!).render(
  <QueryClientProvider client={queryClient}>
    <RouterProvider router={router} />
  </QueryClientProvider>,
);
