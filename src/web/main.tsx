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
import { useEffect, useMemo, useState } from "react";
import { createRoot } from "react-dom/client";
import { BoardView } from "./components/BoardView.js";
import { runStockfishInBrowser } from "./engine/stockfish-worker.js";
import { ActivityIcon, BookIcon, BrandIcon, GamesIcon, TargetIcon } from "./icons.js";
import "./index.css";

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
  const d = new Date(ms);
  return d.toLocaleDateString(undefined, { month: "short", day: "numeric" });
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

        <div className="row" style={{ flexWrap: "nowrap" }}>
          {session.data?.signedIn && session.data.player ? (
            <>
              <span className="badge good">
                {session.data.player.lichessUsername}
                {!session.data.player.zenMode && session.data.player.inferredElo
                  ? ` · ${session.data.player.inferredElo}`
                  : ""}
              </span>
              {!session.data.player.canWriteStudy && <span className="badge warn">Read-only</span>}
              <button className="ghost sm" onClick={() => logout.mutate()}>
                Sign out
              </button>
            </>
          ) : (
            <span className="badge">Signed out</span>
          )}
        </div>
      </header>

      <main className="reveal">
        <Outlet />
      </main>

      <nav className="mobile-nav" aria-label="Mobile navigation">
        <NavItems />
      </nav>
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
      <div className="welcome-wrap">
        <section className="surface">
          <h2>Checking sign-in…</h2>
          <p className="muted" style={{ marginBottom: 0 }}>Connecting to Chess Coach.</p>
        </section>
      </div>
    );
  }

  const devMode = health.data?.devAuthEnabled === true;

  if (!devMode) {
    const startHref = `/api/auth/lichess/start?write=${canWriteStudy ? "1" : "0"}`;
    return (
      <div className="welcome-wrap reveal">
        <div className="welcome-emblem"><BrandIcon /></div>
        <h1 className="welcome-title">Ground every game in your own repertoire.</h1>
        <p className="welcome-copy">
          Browse your Lichess activity, pick Studies and games with one tap, and get accurate
          feedback backed by Stockfish 19 Lite and verbatim Study notes.
        </p>
        <section className="surface">
          <div style={{ display: "grid", gap: 12 }}>
            <label className="row" style={{ cursor: "pointer", flexWrap: "nowrap", alignItems: "flex-start" }}>
              <input
                type="checkbox"
                checked={canWriteStudy}
                onChange={(e) => setCanWriteStudy(e.target.checked)}
                style={{ marginTop: 2 }}
              />
              <span className="muted">
                Allow optional <span className="mono">study:write</span> (uncheck for read-only mode)
              </span>
            </label>
            <a href={startHref} className="btn-link" style={{ width: "100%" }}>
              Sign in with Lichess
            </a>
            {authError && <p className="badge bad">Lichess sign-in error: {authError}</p>}
          </div>
          <div className="welcome-meta">
            <span>SF19 Lite WASM</span>
            <span>{health.data?.motifBackend ?? "blood-wasm-v3"}</span>
            <span>{health.data?.aiDefault === "cloudflare_workers_ai" ? "Workers AI (free)" : "Deterministic"}</span>
          </div>
        </section>
      </div>
    );
  }

  return (
    <div className="welcome-wrap reveal">
      <div className="welcome-emblem"><BrandIcon /></div>
      <h1 className="welcome-title">Chess Coach Studio</h1>
      <p className="welcome-copy">Local development mode is active. Start a test session to explore.</p>
      <section className="surface">
        <div className="between" style={{ marginBottom: 12 }}>
          <h3>Local test session</h3>
          <span className="badge warn">Dev</span>
        </div>
        <div style={{ display: "grid", gap: 10 }}>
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
            <span className="muted">Allow optional study:write (uncheck for read-only mode)</span>
          </label>
          <button onClick={() => login.mutate()} disabled={login.isPending}>
            {login.isPending ? "Signing in…" : "Sign in (Local Dev Session)"}
          </button>
          {login.error && <p className="badge bad">{login.error.message}</p>}
        </div>
      </section>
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

  const syncSelected = useMutation({
    mutationFn: (gameIds: string[]) =>
      apiJson<{ ok: boolean; syncedCount: number; fsrsRecorded: number }>("/api/games/sync-selected", {
        method: "POST",
        body: JSON.stringify({ gameIds }),
      }),
    onSuccess: () => {
      setSelectedIds([]);
      setView("synced");
      qc.invalidateQueries({ queryKey: ["games"] });
      qc.invalidateQueries({ queryKey: ["lichess-games"] });
      qc.invalidateQueries({ queryKey: ["leaks"] });
      qc.invalidateQueries({ queryKey: ["session"] });
    },
  });

  const syncSample = useMutation({
    mutationFn: () =>
      apiJson<{ ok: boolean; syncedCount: number; fsrsRecorded: number }>("/api/games/sync", {
        method: "POST",
        body: JSON.stringify({ games: SAMPLE_GAMES }),
      }),
    onSuccess: () => {
      setView("synced");
      qc.invalidateQueries({ queryKey: ["games"] });
      qc.invalidateQueries({ queryKey: ["leaks"] });
      qc.invalidateQueries({ queryKey: ["session"] });
    },
  });

  if (!session.data?.signedIn) return <SignInCard />;

  const toggleId = (id: string) =>
    setSelectedIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));

  const remoteGames = remoteQ.data?.games ?? [];
  const allSelected = remoteGames.length > 0 && selectedIds.length === remoteGames.length;

  return (
    <div className="reveal">
      <div className="page-head">
        <div>
          <h1 className="page-title">Games</h1>
          <p className="page-sub">
            Pick games from your Lichess history or open a synced game to review against your Studies.
          </p>
        </div>
        <div className="segmented" role="tablist" aria-label="Game view">
          <button
            className={`seg-btn ${view === "browse" ? "active" : ""}`}
            onClick={() => setView("browse")}
          >
            Browse Lichess
          </button>
          <button
            className={`seg-btn ${view === "synced" ? "active" : ""}`}
            onClick={() => setView("synced")}
          >
            Synced ({syncedQ.data?.games.length ?? 0})
          </button>
        </div>
      </div>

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
                  {p === "all" ? "All" : p[0]!.toUpperCase() + p.slice(1)}
                </button>
              ))}
            </div>
            {remoteGames.length > 0 && (
              <button
                className="ghost sm"
                onClick={() => setSelectedIds(allSelected ? [] : remoteGames.map((g) => g.id))}
              >
                {allSelected ? "Clear all" : "Select all"}
              </button>
            )}
          </div>

          <section className="surface-tight">
            {remoteQ.isLoading && (
              <>
                <div className="skeleton" />
                <div className="skeleton" />
                <div className="skeleton" />
              </>
            )}
            {remoteQ.error && (
              <div style={{ padding: 18 }}>
                <p className="badge bad">{remoteQ.error.message}</p>
                <p className="muted" style={{ marginBottom: 0 }}>
                  Tip: sign in with Lichess to browse your live history, or load sample games below.
                </p>
              </div>
            )}
            {!remoteQ.isLoading && !remoteQ.error && remoteGames.length === 0 && (
              <div style={{ padding: 18 }}>
                <p className="muted" style={{ margin: 0 }}>No recent {perfType === "all" ? "" : perfType} games found.</p>
              </div>
            )}
            {remoteGames.map((g) => {
              const checked = selectedIds.includes(g.id);
              return (
                <div
                  key={g.id}
                  className={`list-row game-row ${checked ? "selected" : ""}`}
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
                    <span className={`result-dot ${g.result}`}>
                      {g.result === "win" ? "W" : g.result === "loss" ? "L" : "½"}
                    </span>
                    <div style={{ minWidth: 0, flex: 1 }}>
                      <div style={{ fontWeight: 600, fontSize: "0.92rem", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                        {g.openingName ?? `${g.speed} game`}
                      </div>
                      <div className="muted" style={{ fontSize: "0.8rem" }}>
                        {g.playerColor === "white" ? "White" : "Black"} vs {g.opponentName}
                        {g.opponentRating !== null ? ` (${g.opponentRating})` : ""}
                        {" · "}
                        {g.speed}
                        {" · "}
                        {formatShortDate(g.createdAt)}
                      </div>
                    </div>
                  </div>
                  <div className="game-row-meta">
                    {g.accuracy !== null && <span className="badge mono">{g.accuracy}%</span>}
                    {g.synced ? (
                      <Link
                        to="/games/$gameId"
                        params={{ gameId: g.id }}
                        className="badge good"
                        style={{ textDecoration: "none" }}
                        onClick={(e) => e.stopPropagation()}
                      >
                        Review →
                      </Link>
                    ) : g.hasAnalysis ? (
                      <span className="badge">Eval</span>
                    ) : null}
                  </div>
                </div>
              );
            })}
          </section>

          {selectedIds.length > 0 && (
            <div className="selection-bar">
              <span style={{ fontWeight: 600, fontSize: "0.9rem" }}>
                {selectedIds.length} game{selectedIds.length === 1 ? "" : "s"} selected
              </span>
              <div className="row">
                <button className="ghost sm" onClick={() => setSelectedIds([])}>Cancel</button>
                <button
                  onClick={() => syncSelected.mutate(selectedIds)}
                  disabled={syncSelected.isPending}
                >
                  {syncSelected.isPending ? "Syncing…" : `Sync ${selectedIds.length} to Coach`}
                </button>
              </div>
            </div>
          )}
          {syncSelected.error && <p className="badge bad" style={{ marginTop: 8 }}>{syncSelected.error.message}</p>}
        </>
      )}

      {view === "synced" && (
        <section className="surface-tight">
          {syncedQ.data?.games.length === 0 && (
            <div style={{ padding: 18 }}>
              <p className="muted" style={{ margin: 0 }}>
                No synced games yet. Switch to <strong>Browse Lichess</strong> to pick games you played.
              </p>
            </div>
          )}
          {syncedQ.data?.games.map((g) => (
            <Link key={g.id} to="/games/$gameId" params={{ gameId: g.id }} className="list-row">
              <div style={{ minWidth: 0, flex: 1 }}>
                <div style={{ fontWeight: 600, fontSize: "0.94rem" }}>{g.openingName ?? g.id}</div>
                <div className="muted" style={{ fontSize: "0.8rem" }}>
                  {g.playerColor} · {g.speed}
                  {g.playerRating !== null ? ` · ${g.playerRating}` : ""}
                  {g.accuracy !== null ? ` · ${g.accuracy}% acc` : ""}
                </div>
              </div>
              <span
                className={`badge ${
                  g.deviation.kind === "player"
                    ? "bad"
                    : g.deviation.kind === "opponent"
                      ? "warn"
                      : "good"
                }`}
              >
                {g.deviation.kind === "player"
                  ? `Deviation · ply ${g.deviation.ply}`
                  : g.deviation.kind === "opponent"
                    ? `Opp dev · ply ${g.deviation.ply}`
                    : "In book"}
              </span>
            </Link>
          ))}
        </section>
      )}

      <details className="disclosure">
        <summary>
          <span>Offline / Demo: Load sample Rapid games</span>
          <span className="muted">+</span>
        </summary>
        <div className="disclosure-body between" style={{ flexWrap: "wrap", gap: 10 }}>
          <span className="muted">Try the Polish &amp; QGD transposition demo without fetching Lichess.</span>
          <button className="secondary sm" onClick={() => syncSample.mutate()} disabled={syncSample.isPending}>
            {syncSample.isPending ? "Loading…" : "Load Sample Games"}
          </button>
        </div>
      </details>
    </div>
  );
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
    <div className="reveal">
      <div className="page-head">
        <div>
          <h1 className="page-title">Lichess Activity</h1>
          <p className="page-sub">
            Live snapshot for <strong>{session.data.player?.lichessUsername}</strong>
            {prof?.zenMode ? " · Zen Mode hiding ratings" : ""}.
          </p>
        </div>
        <div className="row">
          <Link to="/" className="btn-link secondary">Pick games →</Link>
          <Link to="/repertoire" className="btn-link secondary">Browse Studies</Link>
        </div>
      </div>

      {profileQ.error && (
        <section className="surface">
          <p className="badge bad wrap-chip">{profileQ.error.message}</p>
        </section>
      )}

      <div className="ratings-grid">
        {(["rapid", "blitz", "bullet", "puzzle"] as const).map((k) => {
          const stat = prof?.perfs[k];
          return (
            <div key={k} className="rating-tile">
              <div className="rating-label">{k}</div>
              <div className="rating-value">
                {prof?.zenMode ? "•••" : profileQ.isLoading ? "…" : stat?.rating ?? "—"}
              </div>
              <div className="muted" style={{ fontSize: "0.78rem" }}>
                {profileQ.isLoading ? (
                  "Loading…"
                ) : stat ? (
                  <>
                    <span className="tabular">{stat.games.toLocaleString()}</span> played
                    {!prof?.zenMode && stat.prog !== null && stat.prog !== 0 && (
                      <span
                        style={{
                          marginLeft: 6,
                          color: stat.prog > 0 ? "var(--accent)" : "var(--bad)",
                          fontFamily: "var(--font-mono)",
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
        <section className="surface">
          <div className="between" style={{ marginBottom: 8 }}>
            <h3>Career Record</h3>
            <span className="muted mono">
              {prof.counts.win.toLocaleString()}W · {prof.counts.draw.toLocaleString()}D · {prof.counts.loss.toLocaleString()}L
            </span>
          </div>
          <div className="wdl-bar">
            <div className="wdl-w" style={{ width: `${wPct}%` }} />
            <div className="wdl-d" style={{ width: `${dPct}%` }} />
            <div className="wdl-l" style={{ width: `${lPct}%` }} />
          </div>
        </section>
      )}

      <section className="surface-tight">
        <div style={{ padding: "14px 16px", borderBottom: "1px solid var(--line)" }}>
          <h3>Recent Days</h3>
        </div>
        {activityQ.isLoading && (
          <>
            <div className="skeleton" />
            <div className="skeleton" />
            <div className="skeleton" />
          </>
        )}
        {activityQ.error && (
          <div style={{ padding: 16 }}>
            <p className="badge bad wrap-chip">{activityQ.error.message}</p>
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
              <div key={d.start} className="list-row" style={{ flexWrap: "wrap", alignItems: "flex-start" }}>
                <div style={{ minWidth: 92 }}>
                  <div style={{ fontWeight: 600, fontSize: "0.88rem" }}>{formatShortDate(d.start)}</div>
                  <div className="muted" style={{ fontSize: "0.76rem" }}>
                    {tot > 0 ? `${tot} game${tot === 1 ? "" : "s"}` : "Study / puzzles"}
                  </div>
                </div>
                <div style={{ flex: 1, minWidth: 160 }}>
                  {tot > 0 && (
                    <div className="wdl-bar" style={{ marginBottom: 6 }}>
                      <div className="wdl-w" style={{ width: `${(w / tot) * 100}%` }} />
                      <div className="wdl-d" style={{ width: `${(dr / tot) * 100}%` }} />
                      <div className="wdl-l" style={{ width: `${(l / tot) * 100}%` }} />
                    </div>
                  )}
                  <div className="chips">
                    {d.games.map((g) => {
                      const delta = g.rpAfter !== null && g.rpBefore !== null ? g.rpAfter - g.rpBefore : null;
                      return (
                        <span key={g.perf} className="badge mono wrap-chip">
                          {formatPerfName(g.perf)}: {g.win}W-{g.loss}L{g.draw ? `-${g.draw}D` : ""}
                          {delta !== null && delta !== 0 ? (
                            <span style={{ color: delta > 0 ? "var(--accent)" : "var(--bad)" }}>
                              {delta > 0 ? `+${delta}` : delta}
                            </span>
                          ) : null}
                        </span>
                      );
                    })}
                    {d.puzzles && (
                      <span className="badge mono wrap-chip">
                        Puzzles: {d.puzzles.win}/{d.puzzles.win + d.puzzles.loss}
                      </span>
                    )}
                    {d.studiesCount > 0 && (
                      <span className="badge good wrap-chip">
                        {d.studiesCount} study edit{d.studiesCount === 1 ? "" : "s"}
                      </span>
                    )}
                  </div>
                </div>
              </div>
            );
          })}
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
    <div className="reveal">
      <div className="page-head">
        <div>
          <h1 className="page-title">Studies</h1>
          <p className="page-sub">
            Select any Lichess Study to import its variations, arrows, ideas, tricks, and traps verbatim.
          </p>
        </div>
      </div>

      <section className="surface" style={{ padding: 14 }}>
        <div className="study-toolbar">
          <input
            className="filter-input"
            aria-label="Filter studies by name"
            placeholder="Filter studies…"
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
      </section>

      {importStudy.data && (
        <p className="badge good" style={{ marginBottom: 12 }}>
          Imported {importStudy.data.chapterCount} ch · {importStudy.data.nodeCount} Position Keys
          {importStudy.data.skippedInvalid > 0 ? ` (${importStudy.data.skippedInvalid} skipped)` : ""}
        </p>
      )}
      {importStudy.error && (
        <p className="badge bad" style={{ marginBottom: 12 }}>{importStudy.error.message}</p>
      )}

      <section className="surface-tight">
        <div className="between" style={{ padding: "12px 16px", borderBottom: "1px solid var(--line)" }}>
          <h3>Lichess Studies · {browseAuthor}</h3>
          {activeAuthor && (
            <button className="ghost sm" onClick={() => { setActiveAuthor(null); setAuthorQuery(""); }}>
              Back to mine
            </button>
          )}
        </div>
        {studiesListQ.isLoading && (
          <>
            <div className="skeleton" />
            <div className="skeleton" />
          </>
        )}
        {studiesListQ.error && (
          <div style={{ padding: 16 }}>
            <p className="badge bad">{studiesListQ.error.message}</p>
          </div>
        )}
        {!studiesListQ.isLoading && !studiesListQ.error && filtered.length === 0 && (
          <div style={{ padding: 16 }}>
            <p className="muted" style={{ margin: 0 }}>No Studies found for {browseAuthor}.</p>
          </div>
        )}
        {filtered.map((s) => (
          <div key={s.id} className="list-row">
            <div style={{ minWidth: 0, flex: 1 }}>
              <div style={{ fontWeight: 600, fontSize: "0.94rem" }}>{s.name}</div>
              <div className="muted" style={{ fontSize: "0.78rem" }}>
                Updated {formatShortDate(s.updatedAt)} · <span className="mono">{s.id}</span>
                {s.imported && s.chapterCount !== null ? ` · ${s.chapterCount} ch synced` : ""}
              </div>
            </div>
            <button
              className={s.imported ? "secondary sm" : "sm"}
              disabled={importStudy.isPending}
              onClick={() => importStudy.mutate({ studyId: s.id, title: s.name })}
            >
              {importingId === s.id ? "Importing…" : s.imported ? "Re-sync" : "Import"}
            </button>
          </div>
        ))}
      </section>

      {(syncedQ.data?.studies.length ?? 0) > 0 && (
        <section className="surface-tight">
          <div style={{ padding: "12px 16px", borderBottom: "1px solid var(--line)" }}>
            <h3>Synced in Coach</h3>
          </div>
          {syncedQ.data?.studies.map((s) => (
            <div key={s.study_id} className="list-row">
              <div>
                <strong>{s.title}</strong>{" "}
                <span className="muted mono">({s.study_id})</span>
              </div>
              <span className="badge good">{s.chapter_count} ch</span>
            </div>
          ))}
        </section>
      )}

      <details className="disclosure">
        <summary>
          <span>Advanced: Import by Study ID or paste PGN</span>
          <span className="muted">+</span>
        </summary>
        <div className="disclosure-body" style={{ display: "grid", gap: 10 }}>
          <label>
            <span className="muted">Study ID</span>
            <input aria-label="Study ID" value={studyId} onChange={(e) => setStudyId(e.target.value)} />
          </label>
          <label>
            <span className="muted">Label</span>
            <input aria-label="Study label" value={title} onChange={(e) => setTitle(e.target.value)} />
          </label>
          <label>
            <span className="muted">PGN (leave blank to fetch from Lichess)</span>
            <textarea aria-label="Study PGN" value={pgn} onChange={(e) => setPgn(e.target.value)} />
          </label>
          <button
            className="secondary"
            onClick={() => importStudy.mutate({ studyId, title, pgn: pgn.trim() || undefined })}
            disabled={importStudy.isPending}
          >
            {importStudy.isPending ? "Importing…" : "Import Repertoire"}
          </button>
        </div>
      </details>
    </div>
  );
}

function GameReviewPage() {
  const { gameId } = useParams({ from: "/games/$gameId" });
  const session = useSession();
  const qc = useQueryClient();
  const [plyIdx, setPlyIdx] = useState<number | null>(null);
  const [engineProgress, setEngineProgress] = useState<string | null>(null);
  const [engineError, setEngineError] = useState<string | null>(null);
  const [question, setQuestion] = useState("");
  const [targetStudyId, setTargetStudyId] = useState("");
  const [writebackPreview, setWritebackPreview] = useState<{ pgn: string; readOnlyCopyOnly: boolean } | null>(null);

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
          deviation:
            | { kind: "none"; lastMatchedPly: number }
            | {
                kind: "player" | "opponent";
                ply: number;
                playedSan: string;
                expected: { expectedSan: string; chapterName: string; notesVerbatim: string[]; shapes: string[] };
              };
          plies: { ply: number; fenBefore: string; fenAfter: string; san: string; winPctLoss: number }[];
        };
        deterministicNote: string | null;
        coachingNotes: {
          id: string;
          question: string | null;
          result: { kind: "verified" | "fallback"; text: string; verdict: { kind: string; source: string; reasons?: string[] } };
        }[];
      }>(`/api/games/${gameId}`),
  });

  useEffect(() => {
    if (!gameQ.data || plyIdx !== null) return;
    const d = gameQ.data.game.deviation;
    setPlyIdx(d.kind === "none" ? 0 : Math.max(0, d.ply - 1));
  }, [gameQ.data, plyIdx]);

  const activePly = useMemo(() => {
    const plies = gameQ.data?.game.plies ?? [];
    if (plies.length === 0) return null;
    const i = Math.min(Math.max(0, plyIdx ?? 0), plies.length - 1);
    return plies[i] ?? null;
  }, [gameQ.data, plyIdx]);

  const askCoach = useMutation({
    mutationFn: () => {
      const byoKey = window.sessionStorage.getItem("chess_coach_byo_google_key") || null;
      return apiJson("/api/coach", {
        method: "POST",
        body: JSON.stringify({
          gameId,
          question: question.trim() || null,
          byoGoogleApiKey: byoKey,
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

  const runBrowserEngine = async () => {
    if (!activePly) return;
    setEngineError(null);
    setEngineProgress("Starting Stockfish 19 Lite…");
    try {
      const analysis = await runStockfishInBrowser({
        fen: activePly.fenBefore,
        pass: 1,
        onProgress: setEngineProgress,
      });
      await apiJson(`/api/games/${gameId}/evidence`, {
        method: "POST",
        body: JSON.stringify({ ...analysis, fen: activePly.fenBefore }),
      });
      setEngineProgress(`Done (depth ${analysis.depth})`);
      qc.invalidateQueries({ queryKey: ["game", gameId] });
    } catch (err) {
      setEngineError(err instanceof Error ? err.message : "Engine error");
      setEngineProgress(null);
    }
  };

  if (!session.data?.signedIn) return <SignInCard />;
  if (gameQ.isLoading || !gameQ.data) return <section className="surface">Loading game…</section>;

  const { game, deterministicNote, coachingNotes } = gameQ.data;
  const deviationPly = game.deviation.kind !== "none" ? game.deviation.ply : null;
  const shapes = game.deviation.kind !== "none" ? game.deviation.expected.shapes : [];

  return (
    <div className="reveal">
      <div className="page-head">
        <div>
          <h1 className="page-title" style={{ fontSize: "clamp(1.35rem, 2.8vw, 1.8rem)" }}>
            {game.openingName ?? game.id}
          </h1>
          <p className="page-sub">
            Playing {game.playerColor} · {game.plies.length} plies
          </p>
        </div>
        <Link to="/" className="btn-link secondary">← Games</Link>
      </div>

      <div className="review-grid">
        <div className="board-col surface">
          {activePly && (
            <BoardView fen={activePly.fenBefore} orientation={game.playerColor} shapes={shapes} />
          )}
          <div className="row" style={{ justifyContent: "center" }}>
            <button className="secondary sm" onClick={() => setPlyIdx((p) => Math.max(0, (p ?? 0) - 1))}>
              Prev
            </button>
            <span className="badge mono">
              {activePly?.ply ?? 0} / {game.plies.length}
              {activePly && activePly.winPctLoss >= 5 ? ` · -${activePly.winPctLoss.toFixed(0)}%` : ""}
            </span>
            <button
              className="secondary sm"
              onClick={() => setPlyIdx((p) => Math.min(game.plies.length - 1, (p ?? 0) + 1))}
            >
              Next
            </button>
            {deviationPly !== null && (
              <button
                className="ghost sm"
                onClick={() => setPlyIdx(Math.max(0, deviationPly - 1))}
              >
                Deviation
              </button>
            )}
          </div>
          <div style={{ marginTop: 10 }}>
            <button style={{ width: "100%" }} onClick={runBrowserEngine}>
              Analyze position (SF19 Lite)
            </button>
          </div>
          {engineProgress && <p className="muted" style={{ textAlign: "center", marginBottom: 0 }}>{engineProgress}</p>}
          {engineError && <p className="badge bad" style={{ marginTop: 8 }}>{engineError}</p>}
        </div>

        <div>
          {game.deviation.kind !== "none" && (
            <section className="surface">
              <div className="between" style={{ marginBottom: 8 }}>
                <h3>{game.deviation.kind === "player" ? "Player Deviation" : "Opponent Deviation"}</h3>
                <span className={`badge ${game.deviation.kind === "player" ? "bad" : "warn"} mono`}>
                  ply {game.deviation.ply}
                </span>
              </div>
              <p style={{ margin: "4px 0 6px" }}>
                Played <strong className="mono">{game.deviation.playedSan}</strong> · Study recommends{" "}
                <strong className="mono" style={{ color: "var(--accent)" }}>
                  {game.deviation.expected.expectedSan}
                </strong>{" "}
                <span className="muted">({game.deviation.expected.chapterName})</span>
              </p>
              {game.deviation.expected.notesVerbatim.map((note, i) => (
                <p
                  key={i}
                  style={{
                    margin: "8px 0 0",
                    paddingLeft: 12,
                    borderLeft: "2px solid var(--accent)",
                    color: "var(--text-soft)",
                    fontStyle: "italic",
                    fontSize: "0.9rem",
                  }}
                >
                  &ldquo;{note}&rdquo;
                </p>
              ))}
            </section>
          )}

          <section className="surface">
            <div className="between" style={{ marginBottom: 8 }}>
              <h3>Fact Note</h3>
              <span className="badge">Deterministic</span>
            </div>
            <p style={{ margin: "0 0 12px", color: "var(--text-soft)" }}>
              {deterministicNote ?? "No Deviation yet — run SF19 Lite on any critical position."}
            </p>
            <div className="row">
              <input
                aria-label="Ask the grounded coach"
                placeholder="Ask why your Study prefers that move…"
                value={question}
                onChange={(e) => setQuestion(e.target.value)}
                style={{ flex: 1, minWidth: 180 }}
              />
              <button onClick={() => askCoach.mutate()} disabled={askCoach.isPending}>
                {askCoach.isPending ? "Checking…" : "Ask Coach"}
              </button>
            </div>
            {askCoach.error && <p className="badge bad" style={{ marginTop: 8 }}>{askCoach.error.message}</p>}
          </section>

          {coachingNotes.map((n) => (
            <section key={n.id} className="surface">
              <div className="between" style={{ marginBottom: 6 }}>
                <span className="muted">{n.question ?? "Post-game Coaching Note"}</span>
                <span className={`badge ${n.result.kind === "verified" ? "good" : "warn"}`}>
                  {n.result.kind === "verified" ? `Verified (${n.result.verdict.source})` : "Fallback"}
                </span>
              </div>
              <p style={{ margin: 0 }}>{n.result.text}</p>
              {n.result.verdict.reasons && n.result.verdict.reasons.length > 0 && (
                <p className="muted" style={{ margin: "6px 0 0", fontSize: "0.78rem" }}>
                  {n.result.verdict.reasons[0]}
                </p>
              )}
            </section>
          ))}

          <section className="surface">
            <div className="between" style={{ flexWrap: "wrap" }}>
              <h3>Save to Lichess Study</h3>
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
            </div>
            {writebackPreview && (
              <div style={{ marginTop: 10 }}>
                <p className="muted" style={{ margin: "0 0 6px" }}>
                  {writebackPreview.readOnlyCopyOnly
                    ? "Read-only session: copy this Lichess-safe PGN."
                    : "Dry-run preview (fixed chapter slot, standard $1–$19 NAGs)."}
                </p>
                <pre className="pgn-box">{writebackPreview.pgn}</pre>
              </div>
            )}
          </section>
        </div>
      </div>
    </div>
  );
}

const LEAK_LABELS: Record<string, string> = {
  playerDeviations: "Player deviations",
  opponentGaps: "Opponent gaps",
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
  const [byoKey, setByoKey] = useState(() => window.sessionStorage.getItem("chess_coach_byo_google_key") ?? "");
  const [savedToast, setSavedToast] = useState(false);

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

  return (
    <div className="reveal">
      <div className="page-head">
        <div>
          <h1 className="page-title">Leaks &amp; Profile</h1>
          <p className="page-sub">
            {leaksQ.data?.zenMode
              ? "Zen Mode is ON — ratings are hidden everywhere while still calibrating quietly."
              : leaksQ.data?.inferredElo
                ? `Inferred rating band: ~${leaksQ.data.inferredElo} · ${leaksQ.data.fsrsCardsTracked} FSRS-6 cards tracked`
                : "Sync games to surface your top recurring leaks."}
          </p>
        </div>
        <button
          className="secondary"
          onClick={() => toggleZen.mutate(!leaksQ.data?.zenMode)}
        >
          {leaksQ.data?.zenMode ? "Disable Zen Mode" : "Enable Zen Mode"}
        </button>
      </div>

      <section className="surface">
        <div className="between" style={{ marginBottom: 10 }}>
          <h3>Recurring Leak Breakdown</h3>
          <span className="badge good mono">{leaksQ.data?.fsrsCardsTracked ?? 0} FSRS-6 cards</span>
        </div>
        {entries.length === 0 ? (
          <p className="muted" style={{ margin: 0 }}>Sync games from the Games tab to populate leaks.</p>
        ) : (
          entries.map(([key, count]) => (
            <div key={key} className="leak-bar-row">
              <span className="muted">{LEAK_LABELS[key] ?? key}</span>
              <div className="leak-track">
                <div className="leak-fill" style={{ width: `${(count / maxVal) * 100}%` }} />
              </div>
              <span className="mono" style={{ textAlign: "right" }}>{count}</span>
            </div>
          ))
        )}
      </section>

      {(leaksQ.data?.topGames.length ?? 0) > 0 && (
        <section className="surface-tight">
          <div style={{ padding: "12px 16px", borderBottom: "1px solid var(--line)" }}>
            <h3>Priority Review Queue</h3>
          </div>
          {leaksQ.data?.topGames.slice(0, 5).map((g) => (
            <Link key={g.gameId} to="/games/$gameId" params={{ gameId: g.gameId }} className="list-row">
              <span style={{ fontWeight: 500, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                {g.openingName ?? g.gameId}
              </span>
              <span className="badge warn mono">score {g.priorityScore.toFixed(2)} →</span>
            </Link>
          ))}
        </section>
      )}

      <section className="surface">
        <h3 style={{ marginBottom: 6 }}>AI Provider (Privacy First)</h3>
        <p className="muted" style={{ marginTop: 0 }}>
          Default without a key is <strong>Cloudflare Workers AI</strong> (free Neurons) + deterministic
          fallback. Optionally store your own Google AI Studio key in this browser session only.
        </p>
        <div className="row">
          <input
            type="password"
            aria-label="Optional Google AI Studio key"
            placeholder="Optional BYO Google AI Studio key (sessionStorage only)"
            value={byoKey}
            onChange={(e) => {
              setByoKey(e.target.value);
              setSavedToast(false);
            }}
            style={{ flex: 1, minWidth: 200 }}
          />
          <button
            className="secondary"
            onClick={() => {
              if (byoKey.trim()) window.sessionStorage.setItem("chess_coach_byo_google_key", byoKey.trim());
              else window.sessionStorage.removeItem("chess_coach_byo_google_key");
              setSavedToast(true);
            }}
          >
            {savedToast ? "Saved" : "Save"}
          </button>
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
