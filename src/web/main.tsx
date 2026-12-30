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
        <div className="brand">Chess Coach</div>
        <div className="row">
          {session.data?.signedIn && session.data.player ? (
            <>
              <span className="badge good">
                {session.data.player.lichessUsername}
                {!session.data.player.zenMode && session.data.player.inferredElo
                  ? ` · ~${session.data.player.inferredElo}`
                  : ""}
              </span>
              {!session.data.player.canWriteStudy && <span className="badge warn">Read-only</span>}
              <button className="secondary" onClick={() => logout.mutate()}>
                Sign out
              </button>
            </>
          ) : (
            <span className="badge">Signed out</span>
          )}
        </div>
      </header>
      <main>
        <Outlet />
      </main>
      <nav className="nav-bar" aria-label="Main navigation">
        <Link to="/" className="nav-link">Games</Link>
        <Link to="/repertoire" className="nav-link">Repertoire</Link>
        <Link to="/leaks" className="nav-link">Leaks</Link>
      </nav>
    </div>
  );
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
      <section className="card">
        <h2>Sign in to start</h2>
        <p className="muted">Checking sign-in options...</p>
      </section>
    );
  }

  const devMode = health.data?.devAuthEnabled === true;

  if (!devMode) {
    const startHref = `/api/auth/lichess/start?write=${canWriteStudy ? "1" : "0"}`;
    return (
      <section className="card">
        <h2>Sign in with Lichess</h2>
        <p className="muted">
          Connect securely using Lichess OAuth2 PKCE. Your password is never shared with this app.
        </p>
        <div style={{ display: "grid", gap: 10 }}>
          <label className="row" style={{ cursor: "pointer", flexWrap: "nowrap", alignItems: "flex-start" }}>
            <input
              type="checkbox"
              checked={canWriteStudy}
              onChange={(e) => setCanWriteStudy(e.target.checked)}
              style={{ width: "auto", marginTop: 3 }}
            />
            <span className="muted">Allow optional study:write (uncheck for read-only mode)</span>
          </label>
          <a
            href={startHref}
            style={{
              display: "inline-flex",
              alignItems: "center",
              justifyContent: "center",
              minHeight: 44,
              padding: "10px 14px",
              borderRadius: 8,
              background: "var(--accent)",
              color: "#071320",
              fontWeight: 600,
              fontSize: "0.92rem",
              textDecoration: "none",
            }}
          >
            Sign in with Lichess
          </a>
          {authError && <p className="badge bad">Lichess sign-in error: {authError}</p>}
          {health.data?.motifBackend && (
            <p className="muted" style={{ fontSize: "0.75rem", margin: 0 }}>
              Engine: SF19 Lite WASM · Motifs: {health.data.motifBackend} · AI:{" "}
              {health.data.aiDefault === "cloudflare_workers_ai" ? "Workers AI (free tier)" : "Deterministic"}
            </p>
          )}
        </div>
      </section>
    );
  }

  return (
    <section className="card">
      <div className="between">
        <h2>Sign in to start</h2>
        <span className="badge warn">Local dev</span>
      </div>
      <p className="muted">
        Local development mode is enabled. Create an isolated test session below.
      </p>
      <div style={{ display: "grid", gap: 8 }}>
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
            style={{ width: "auto", marginTop: 3 }}
          />
          <span className="muted">Allow optional study:write (uncheck for read-only mode)</span>
        </label>
        <button onClick={() => login.mutate()} disabled={login.isPending}>
          {login.isPending ? "Signing in..." : "Sign in (Local Dev Session)"}
        </button>
        {login.error && <p className="badge bad">{login.error.message}</p>}
      </div>
    </section>
  );
}

function GamesPage() {
  const session = useSession();
  const qc = useQueryClient();
  const gamesQ = useQuery({
    queryKey: ["games"],
    enabled: Boolean(session.data?.signedIn),
    queryFn: () =>
      apiJson<{
        games: {
          id: string;
          playerColor: string;
          playerRating: number | null;
          speed: string;
          openingName: string | null;
          accuracy: number | null;
          deviation:
            | { kind: "none"; lastMatchedPly: number }
            | { kind: "player" | "opponent"; ply: number; playedSan: string; expected: { expectedSan: string; chapterName: string } };
        }[];
      }>("/api/games"),
  });

  const syncSample = useMutation({
    mutationFn: () =>
      apiJson<{ ok: boolean; syncedCount: number; fsrsRecorded: number }>("/api/games/sync", {
        method: "POST",
        body: JSON.stringify({ games: SAMPLE_GAMES }),
      }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["games"] });
      qc.invalidateQueries({ queryKey: ["leaks"] });
      qc.invalidateQueries({ queryKey: ["session"] });
    },
  });

  if (!session.data?.signedIn) return <SignInCard />;

  return (
    <div>
      <section className="card">
        <div className="between">
          <div>
            <h2 style={{ margin: 0 }}>Recent Games</h2>
            <p className="muted" style={{ margin: "4px 0 0" }}>
              Synced against your Lichess Studies using transposition-safe Position Keys.
            </p>
          </div>
          <button onClick={() => syncSample.mutate()} disabled={syncSample.isPending}>
            {syncSample.isPending ? "Syncing..." : "Sync Sample Games"}
          </button>
        </div>
        {syncSample.data && (
          <p className="muted" style={{ marginTop: 8 }}>
            Synced {syncSample.data.syncedCount} games · auto-credited {syncSample.data.fsrsRecorded} FSRS-6 review(s).
          </p>
        )}
        {syncSample.error && <p className="badge bad">{syncSample.error.message}</p>}
      </section>

      {gamesQ.data?.games.length === 0 && (
        <section className="card">
          <p className="muted">No games yet. Import a Repertoire first, then sync sample games.</p>
        </section>
      )}

      {gamesQ.data?.games.map((g) => (
        <Link
          key={g.id}
          to="/games/$gameId"
          params={{ gameId: g.id }}
          className="card"
          style={{ display: "block", color: "inherit", textDecoration: "none" }}
        >
          <div className="between">
            <strong>{g.openingName ?? g.id}</strong>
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
                ? `Player Deviation · ply ${g.deviation.ply}`
                : g.deviation.kind === "opponent"
                  ? `Opponent Deviation · ply ${g.deviation.ply}`
                  : "In Repertoire"}
            </span>
          </div>
          <p className="muted" style={{ margin: "6px 0 0" }}>
            {g.playerColor} · {g.speed}
            {g.playerRating !== null ? ` · ${g.playerRating}` : ""}
            {g.accuracy !== null ? ` · ${g.accuracy}% accuracy` : ""}
          </p>
        </Link>
      ))}
    </div>
  );
}

function RepertoirePage() {
  const session = useSession();
  const qc = useQueryClient();
  const [studyId, setStudyId] = useState("sample01");
  const [title, setTitle] = useState("Polish & QGD Sample Study");
  const [pgn, setPgn] = useState(SAMPLE_STUDY_PGN);

  const studiesQ = useQuery({
    queryKey: ["studies"],
    enabled: Boolean(session.data?.signedIn),
    queryFn: () =>
      apiJson<{
        studies: { study_id: string; title: string; chapter_count: number; skipped_invalid: number }[];
      }>("/api/studies"),
  });

  const importStudy = useMutation({
    mutationFn: () =>
      apiJson<{ studyId: string; chapterCount: number; nodeCount: number; skippedInvalid: number }>(
        "/api/studies/import",
        {
          method: "POST",
          body: JSON.stringify({ studyId, title, pgn: pgn.trim() || undefined }),
        },
      ),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["studies"] }),
  });

  if (!session.data?.signedIn) return <SignInCard />;

  return (
    <div>
      <section className="card">
        <h2 style={{ marginTop: 0 }}>Import Repertoire Study</h2>
        <p className="muted">
          Fetch a single Lichess Study by ID or paste PGN. Preserves nested variations, arrows,
          NAGs, ideas, tricks, and traps verbatim.
        </p>
        <div style={{ display: "grid", gap: 8 }}>
          <label>
            <span className="muted">Study ID</span>
            <input aria-label="Study ID" value={studyId} onChange={(e) => setStudyId(e.target.value)} />
          </label>
          <label>
            <span className="muted">Label</span>
            <input aria-label="Study label" value={title} onChange={(e) => setTitle(e.target.value)} />
          </label>
          <label>
            <span className="muted">PGN (leave blank to fetch live from Lichess)</span>
            <textarea aria-label="Study PGN" value={pgn} onChange={(e) => setPgn(e.target.value)} />
          </label>
          <button onClick={() => importStudy.mutate()} disabled={importStudy.isPending}>
            {importStudy.isPending ? "Importing..." : "Import Repertoire"}
          </button>
          {importStudy.data && (
            <p className="badge good">
              Imported {importStudy.data.chapterCount} chapter(s), {importStudy.data.nodeCount} Position Key(s)
              {importStudy.data.skippedInvalid > 0 ? `, skipped ${importStudy.data.skippedInvalid} invalid` : ""}
            </p>
          )}
          {importStudy.error && <p className="badge bad">{importStudy.error.message}</p>}
        </div>
      </section>

      <section className="card">
        <h3 style={{ marginTop: 0 }}>Synced Studies</h3>
        {studiesQ.data?.studies.length === 0 && <p className="muted">No Studies synced yet.</p>}
        {studiesQ.data?.studies.map((s) => (
          <div key={s.study_id} className="between" style={{ padding: "6px 0", borderTop: "1px solid var(--border)" }}>
            <span><strong>{s.title}</strong> <span className="muted">({s.study_id})</span></span>
            <span className="muted">{s.chapter_count} ch</span>
          </div>
        ))}
      </section>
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
  const [writebackPreview, setWritebackPreview] = useState<{ pgn: string; readOnlyCopyOnly: boolean } | null>(null);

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
        evidencePacket: { engine: { depth: number; lines: { id: string; pvSan: string[] }[] } } | null;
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
        body: JSON.stringify({ studyId: "sample01", gameId, dryRun: true }),
      }),
    onSuccess: (d) => setWritebackPreview(d),
  });

  const runBrowserEngine = async () => {
    if (!activePly) return;
    setEngineError(null);
    setEngineProgress("Starting Stockfish 19 Lite...");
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
  if (gameQ.isLoading || !gameQ.data) return <section className="card">Loading game...</section>;

  const { game, deterministicNote, coachingNotes } = gameQ.data;
  const shapes = game.deviation.kind !== "none" ? game.deviation.expected.shapes : [];

  return (
    <div>
      <section className="card">
        <div className="between" style={{ marginBottom: 10 }}>
          <strong>{game.openingName ?? game.id}</strong>
          <Link to="/" className="muted">← Games</Link>
        </div>
        {activePly && (
          <BoardView fen={activePly.fenBefore} orientation={game.playerColor} shapes={shapes} />
        )}
        <div className="row" style={{ justifyContent: "center" }}>
          <button className="secondary" onClick={() => setPlyIdx((p) => Math.max(0, (p ?? 0) - 1))}>Prev</button>
          <span className="badge">Ply {activePly?.ply ?? 0} / {game.plies.length}</span>
          <button className="secondary" onClick={() => setPlyIdx((p) => Math.min(game.plies.length - 1, (p ?? 0) + 1))}>Next</button>
          <button onClick={runBrowserEngine}>Analyze (SF19 Lite)</button>
        </div>
        {engineProgress && <p className="muted" style={{ textAlign: "center", marginBottom: 0 }}>{engineProgress}</p>}
        {engineError && <p className="badge bad" style={{ marginTop: 8 }}>{engineError}</p>}
      </section>

      {game.deviation.kind !== "none" && (
        <section className="card">
          <h3 style={{ marginTop: 0 }}>
            {game.deviation.kind === "player" ? "Player Deviation" : "Opponent Deviation"} (ply {game.deviation.ply})
          </h3>
          <p style={{ margin: "4px 0" }}>
            Played <strong>{game.deviation.playedSan}</strong> · Study recommends{" "}
            <strong>{game.deviation.expected.expectedSan}</strong> ({game.deviation.expected.chapterName})
          </p>
          {game.deviation.expected.notesVerbatim.map((note, i) => (
            <p key={i} className="muted" style={{ marginBottom: 0 }}>Study idea: &ldquo;{note}&rdquo;</p>
          ))}
        </section>
      )}

      <section className="card">
        <h3 style={{ marginTop: 0 }}>Deterministic Fact Note (Zero AI)</h3>
        <p>{deterministicNote ?? "No Deviation detected yet — click Analyze (SF19 Lite) above."}</p>
        <div className="row">
          <input
            aria-label="Ask the grounded coach"
            placeholder="Ask: why does my Study prefer that move?"
            value={question}
            onChange={(e) => setQuestion(e.target.value)}
            style={{ flex: 1 }}
          />
          <button onClick={() => askCoach.mutate()} disabled={askCoach.isPending}>
            {askCoach.isPending ? "Checking..." : "Ask Coach"}
          </button>
        </div>
        {askCoach.error && <p className="badge bad">{askCoach.error.message}</p>}
      </section>

      {coachingNotes.map((n) => (
        <section key={n.id} className="card">
          <div className="between">
            <span className="muted">{n.question ?? "Post-game Coaching Note"}</span>
            <span className={`badge ${n.result.kind === "verified" ? "good" : "warn"}`}>
              {n.result.kind === "verified" ? `Verified (${n.result.verdict.source})` : "Fallback (deterministic)"}
            </span>
          </div>
          <p style={{ marginBottom: 4 }}>{n.result.text}</p>
          {n.result.verdict.reasons && n.result.verdict.reasons.length > 0 && (
            <p className="muted" style={{ margin: 0 }}>{n.result.verdict.reasons[0]}</p>
          )}
        </section>
      ))}

      <section className="card">
        <div className="between">
          <strong>Save to Lichess Study</strong>
          <button className="secondary" onClick={() => previewWriteback.mutate()}>Preview Gamebook PGN</button>
        </div>
        {writebackPreview && (
          <div style={{ marginTop: 8 }}>
            <p className="muted">
              {writebackPreview.readOnlyCopyOnly
                ? "Read-only session: copy the Lichess-safe PGN below."
                : "Dry-run preview (reuses fixed chapter slot with standard $1-$19 NAGs)."}
            </p>
            <pre className="mono">{writebackPreview.pgn}</pre>
          </div>
        )}
      </section>
    </div>
  );
}

function LeaksPage() {
  const session = useSession();
  const qc = useQueryClient();
  const [byoKey, setByoKey] = useState(() => window.sessionStorage.getItem("chess_coach_byo_google_key") ?? "");

  const leaksQ = useQuery({
    queryKey: ["leaks"],
    enabled: Boolean(session.data?.signedIn),
    queryFn: () =>
      apiJson<{
        inferredElo: number | null;
        zenMode: boolean;
        fsrsCardsTracked: number;
        totals: Record<string, number>;
      }>("/api/leaks"),
  });

  const toggleZen = useMutation({
    mutationFn: (zenMode: boolean) =>
      apiJson("/api/settings", { method: "PATCH", body: JSON.stringify({ zenMode }) }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["session"] });
      qc.invalidateQueries({ queryKey: ["leaks"] });
      qc.invalidateQueries({ queryKey: ["games"] });
    },
  });

  if (!session.data?.signedIn) return <SignInCard />;

  return (
    <div>
      <section className="card">
        <div className="between">
          <div>
            <h2 style={{ margin: 0 }}>Your Leaks & Profile</h2>
            <p className="muted" style={{ margin: "4px 0 0" }}>
              {leaksQ.data?.zenMode
                ? "Zen Mode ON — ratings hidden while still calibrating internally."
                : leaksQ.data?.inferredElo
                  ? `Silently inferred band: ~${leaksQ.data.inferredElo}`
                  : "Sync games to infer your active rating band."}
            </p>
          </div>
          <button
            className="secondary"
            onClick={() => toggleZen.mutate(!leaksQ.data?.zenMode)}
          >
            {leaksQ.data?.zenMode ? "Disable Zen Mode" : "Enable Zen Mode"}
          </button>
        </div>
        <div className="grid-stats" style={{ marginTop: 12 }}>
          <div className="stat-box">
            <div className="muted">FSRS-6 Cards</div>
            <div className="stat-val">{leaksQ.data?.fsrsCardsTracked ?? 0}</div>
          </div>
          <div className="stat-box">
            <div className="muted">Player Devs</div>
            <div className="stat-val">{leaksQ.data?.totals.playerDeviations ?? 0}</div>
          </div>
          <div className="stat-box">
            <div className="muted">Opponent Gaps</div>
            <div className="stat-val">{leaksQ.data?.totals.opponentGaps ?? 0}</div>
          </div>
          <div className="stat-box">
            <div className="muted">Hanging Pieces</div>
            <div className="stat-val">{leaksQ.data?.totals.hangingMine ?? 0}</div>
          </div>
        </div>
      </section>

      <section className="card">
        <h3 style={{ marginTop: 0 }}>AI Provider (Privacy First)</h3>
        <p className="muted">
          Default without a key is <strong>Cloudflare Workers AI (free Neurons)</strong> +
          deterministic template fallback. Optionally paste your own Google AI Studio key for this
          browser session only (never saved on the server).
        </p>
        <div className="row">
          <input
            type="password"
            aria-label="Optional Google AI Studio key"
            placeholder="Optional BYO Google AI Studio key (session only)"
            value={byoKey}
            onChange={(e) => setByoKey(e.target.value)}
            style={{ flex: 1 }}
          />
          <button
            className="secondary"
            onClick={() => {
              if (byoKey.trim()) window.sessionStorage.setItem("chess_coach_byo_google_key", byoKey.trim());
              else window.sessionStorage.removeItem("chess_coach_byo_google_key");
            }}
          >
            Save
          </button>
        </div>
      </section>
    </div>
  );
}

const rootRoute = createRootRoute({ component: AppLayout });
const gamesRoute = createRoute({ getParentRoute: () => rootRoute, path: "/", component: GamesPage });
const repertoireRoute = createRoute({ getParentRoute: () => rootRoute, path: "/repertoire", component: RepertoirePage });
const gameReviewRoute = createRoute({ getParentRoute: () => rootRoute, path: "/games/$gameId", component: GameReviewPage });
const leaksRoute = createRoute({ getParentRoute: () => rootRoute, path: "/leaks", component: LeaksPage });

const router = createRouter({
  routeTree: rootRoute.addChildren([gamesRoute, repertoireRoute, gameReviewRoute, leaksRoute]),
});

const queryClient = new QueryClient();

createRoot(document.getElementById("root")!).render(
  <QueryClientProvider client={queryClient}>
    <RouterProvider router={router} />
  </QueryClientProvider>,
);
