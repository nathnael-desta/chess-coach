#!/usr/bin/env node
/**
 * Benchmarks previously untested research-doc ideas against real Lichess games:
 * 1. Bundled CC0 chess-openings TSV size & offline 4-field EPD lookup speed
 * 2. Sequential single-threaded SF19 Lite WASM Pass 1 (60k nodes/ply) + Pass 2 (250k nodes on swings)
 *    timing & judgment agreement against stripped Lichess-analyzed Rapid game m3iItiUk
 * 3. True Null-Move Threat / Prophylaxis probe (flipping turn ^= 1, go nodes 30000) cost & delta
 * 4. @cf/zai-org/glm-4.7-flash vs @cf/google/gemma-4-26b-a4b-it vs gemini-3.5-flash-lite
 *    on full-path upfront move explanations (whyNotPlayed + betterPlan for ALL flagged moves)
 */
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { Chess } from "chessops/chess";
import { makeFen, parseFen } from "chessops/fen";
import { parsePgn, startingPosition } from "chessops/pgn";
import { parseSan } from "chessops/san";

const ROOT = path.resolve(import.meta.dirname, "..");
const SF_JS = path.join(ROOT, "node_modules/stockfish/bin/stockfish-19-lite-single.js");

function createSfSession() {
  const child = spawn(process.execPath, [SF_JS], { stdio: ["pipe", "pipe", "pipe"] });
  let buf = "";
  let waiter = null;
  child.stdout.on("data", (chunk) => {
    buf += chunk.toString();
    if (waiter) waiter();
  });
  const waitForLine = (pred, timeoutMs = 8000) =>
    new Promise((resolve) => {
      const lines = [];
      const timer = setTimeout(() => {
        waiter = null;
        try { child.stdin.write("stop\n"); } catch {}
        resolve({ lines, timedOut: true });
      }, timeoutMs);
      const drain = () => {
        let idx;
        while ((idx = buf.indexOf("\n")) !== -1) {
          const line = buf.slice(0, idx).trim();
          buf = buf.slice(idx + 1);
          lines.push(line);
          if (pred(line)) {
            clearTimeout(timer);
            waiter = null;
            resolve({ lines, timedOut: false });
            return;
          }
        }
      };
      waiter = drain;
      drain();
    });
  return {
    async init() {
      child.stdin.write("uci\n");
      await waitForLine((l) => l === "uciok");
      child.stdin.write("setoption name Hash value 16\nsetoption name UCI_ShowWDL value true\nisready\n");
      await waitForLine((l) => l === "readyok");
    },
    async searchNodes(fen, nodes) {
      const t0 = performance.now();
      child.stdin.write(`position fen ${fen}\ngo nodes ${nodes}\n`);
      const res = await waitForLine((l) => l.startsWith("bestmove "), 6000);
      let cp = null, mate = null, depth = 0, bestmove = null;
      for (const l of res.lines) {
        if (l.startsWith("info ") && l.includes(" score ")) {
          const dm = l.match(/\bdepth (\d+)/);
          if (dm) depth = Number(dm[1]);
          const cm = l.match(/\bscore cp (-?\d+)/);
          const mm = l.match(/\bscore mate (-?\d+)/);
          if (mm) { mate = Number(mm[1]); cp = null; }
          else if (cm) { cp = Number(cm[1]); mate = null; }
        }
        if (l.startsWith("bestmove ")) bestmove = l.split(/\s+/)[1] ?? null;
      }
      const turn = fen.split(" ")[1] === "b" ? -1 : 1;
      const whiteCp = mate !== null ? (mate > 0 ? 1000 : -1000) * turn : cp !== null ? cp * turn : 0;
      return { whiteCp, depth, bestmove, elapsedMs: Math.round(performance.now() - t0), timedOut: res.timedOut };
    },
    close() { try { child.kill("SIGKILL"); } catch {} },
  };
}

function loadEcoMap() {
  const map = new Map();
  let totalRows = 0;
  for (const p of ["a", "b", "c", "d", "e"]) {
    const fp = `/tmp/eco_${p}.tsv`;
    if (!fs.existsSync(fp)) continue;
    const lines = fs.readFileSync(fp, "utf8").trim().split("\n").slice(1);
    for (const line of lines) {
      const [eco, name, pgn] = line.split("\t");
      if (!eco || !name || !pgn) continue;
      totalRows++;
      const parsed = parsePgn(pgn)[0];
      if (!parsed) continue;
      const start = startingPosition(parsed.headers);
      if (start.isErr) continue;
      const pos = start.value;
      let node = parsed.moves;
      while (node.children.length > 0) {
        const ch = node.children[0];
        const mv = parseSan(pos, ch.data.san);
        if (!mv) break;
        pos.play(mv);
        node = ch;
      }
      const epd = makeFen(pos.toSetup(), { epd: true });
      map.set(epd, { eco, name });
    }
  }
  return { map, totalRows };
}

function flipTurnFen(fen) {
  const parts = fen.split(" ");
  parts[1] = parts[1] === "w" ? "b" : "w";
  parts[3] = "-"; // clear EP square on null move
  return parts.join(" ");
}

const wc = (cp) => Math.max(-1, Math.min(1, 2 / (1 + Math.exp(-0.00368208 * Math.max(-1000, Math.min(1000, cp)))) - 1));

async function run() {
  // 1. ECO table lookup benchmark
  const tEco0 = performance.now();
  const { map: ecoMap, totalRows } = loadEcoMap();
  const ecoLoadMs = Math.round(performance.now() - tEco0);

  // 2. Real Rapid game m3iItiUk (58 plies, Lichess-analyzed)
  const game = JSON.parse(fs.readFileSync("/tmp/thibault_analyzed.ndjson", "utf8").trim().split("\n")[0]);
  const parsed = parsePgn(game.pgn)[0];
  const pos = startingPosition(parsed.headers).value;
  const fens = [];
  let node = parsed.moves;
  while (node.children.length > 0) {
    const ch = node.children[0];
    const mv = parseSan(pos, ch.data.san);
    if (!mv) break;
    const before = makeFen(pos.toSetup());
    const epd = makeFen(pos.toSetup(), { epd: true });
    pos.play(mv);
    fens.push({ before, after: makeFen(pos.toSetup()), epd, san: ch.data.san, isCheck: pos.isCheck(), pieces: (before.split(" ")[0].match(/[pnbrqkPNBRQK]/g) ?? []).length });
    node = ch;
  }

  let ecoHits = 0;
  let lastEco = null;
  for (const f of fens.slice(0, 16)) {
    const hit = ecoMap.get(f.epd);
    if (hit) { ecoHits++; lastEco = hit; }
  }

  // Test sequential Pass 1 (60k nodes) over first 24 plies after opening book (skips book <= 8!)
  const sf = createSfSession();
  await sf.init();
  const samplePlies = fens.slice(8, 32); // 24 middlegame plies
  const tPass1 = performance.now();
  const p1Results = [];
  let prevWhiteCp = 15;
  for (let i = 0; i < samplePlies.length; i++) {
    const f = samplePlies[i];
    const r = await sf.searchNodes(f.after, 60_000);
    const lichessEv = game.analysis?.[8 + i];
    const lCp = lichessEv?.mate ? (lichessEv.mate > 0 ? 1000 : -1000) : Math.max(-1000, Math.min(1000, lichessEv?.eval ?? 0));
    const wpErr = Math.abs((50 + 50 * wc(r.whiteCp)) - (50 + 50 * wc(lCp)));
    const mover = (8 + i) % 2 === 0 ? 1 : -1;
    const swing = (wc(prevWhiteCp) - wc(r.whiteCp)) * mover;
    p1Results.push({ ply: 9 + i, san: f.san, sfCp: r.whiteCp, lCp, wpErr, depth: r.depth, ms: r.elapsedMs, swing });
    prevWhiteCp = r.whiteCp;
  }
  const pass1TotalMs = Math.round(performance.now() - tPass1);

  // Pass 2 (250k nodes) on top 3 swings
  const topSwings = [...p1Results].filter((r) => r.swing >= 0.08).slice(0, 3);
  const tPass2 = performance.now();
  let pass2TotalMs = 0;
  const p2Checks = [];
  for (const s of topSwings) {
    const f = fens[s.ply - 1];
    const r2 = await sf.searchNodes(f.after, 250_000);
    pass2TotalMs += r2.elapsedMs;
    p2Checks.push({ ply: s.ply, san: s.san, pass1Cp: s.sfCp, pass2Cp: r2.whiteCp, lichessCp: s.lCp, pass2Depth: r2.depth, ms: r2.elapsedMs });
  }

  // 3. Null-move threat / prophylaxis probe on 3 non-check positions
  const nullProbes = [];
  for (const s of topSwings.slice(0, 3)) {
    const f = fens[s.ply - 1];
    const setup = parseFen(f.before);
    const pObj = Chess.fromSetup(setup.value).value;
    if (pObj.isCheck()) continue;
    const base = await sf.searchNodes(f.before, 30_000);
    const nullRes = await sf.searchNodes(flipTurnFen(f.before), 30_000);
    const mover = (s.ply - 1) % 2 === 0 ? 1 : -1;
    const threatWinDrop = Number(((50 + 50 * wc(base.whiteCp * mover)) - (50 + 50 * wc(nullRes.whiteCp * mover))).toFixed(1));
    nullProbes.push({ ply: s.ply, threatWinDropPct: threatWinDrop, detectedThreat: threatWinDrop >= 12, ms: base.elapsedMs + nullRes.elapsedMs });
  }
  sf.close();

  // 4. Optional live Workers AI model head-to-head: gemma-4-26b-a4b-it vs glm-4.7-flash (full-path upfront prompt!)
  const cfToken = process.env.CLOUDFLARE_API_TOKEN || process.env.cloudflare_api_token;
  const cfAccount = process.env.CLOUDFLARE_ACCOUNT_ID || process.env.cloudflare_account_id;
  const googleKey = process.env.google_ai_studio_api_key || process.env.GOOGLE_AI_STUDIO_API_KEY;
  const modelTests = [];
  const fullPathPrompt = [
    'Role: Calm chess coach. For EACH flagged move below, explain why NOT to play the move played AND what to play instead in plain short sentences.',
    'Return ONLY JSON: {"summary":"...","takeaway":"...","moments":[{"id":"M1","ply":N,"headline":"...","why":"...","whyNotPlayed":"...","betterPlan":"...","plan":"...","fact_refs":["F1"]}]}',
    'G: rapid | you=B (1832) | opening="Sicilian Defense: Closed" | acc=82% | acpl=54',
    'moments[4]:',
    'M1 ply=28 tag=Mistake move=14...Rb8 best=14...b5 win_drop=11% eval=+0.4->+1.2 :: F1 [OPEN_FILE] Open b file available; passive Rb8 missed counterplay b5.',
    'M2 ply=34 tag=Blunder move=17...Nxd4? best=17...Be6 win_drop=22% eval=+0.9->+2.8 :: F1 [HANGING_PIECE] Nxd4 drops a knight to Qxd4; Be6 keeps piece safe.',
    'M3 ply=44 tag=Mistake move=22...Qc7 best=22...Rfd8 win_drop=12% eval=+1.8->+3.1 :: F1 [OPEN_FILE] d-file open for rook Rfd8.',
    'M4 ply=52 tag=Blunder move=26...Kh8?? best=26...Kg7 win_drop=31% eval=+2.5->+6.4 :: F1 [BACK_RANK] Back-rank checkmate threat looms on g8/h8.',
  ].join("\n");

  const runCfModel = async (model, inRate, outRate) => {
    const t0 = performance.now();
    try {
      const res = await fetch(`https://api.cloudflare.com/client/v4/accounts/${cfAccount}/ai/run/${model}`, {
        method: "POST",
        headers: { Authorization: `Bearer ${cfToken}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          messages: [{ role: "user", content: fullPathPrompt }],
          max_completion_tokens: 900,
          temperature: 0.2,
          chat_template_kwargs: { enable_thinking: false },
        }),
        signal: AbortSignal.timeout(30_000),
      });
      const ms = Math.round(performance.now() - t0);
      if (!res.ok) return { provider: "workers_ai", model, ok: false, status: res.status, ms, err: (await res.text()).slice(0, 120) };
      const j = await res.json();
      const msg = j?.result?.choices?.[0]?.message;
      const text = (msg?.content || msg?.reasoning_content || j?.result?.response || "").trim();
      const inTok = j?.result?.usage?.prompt_tokens ?? Math.ceil(fullPathPrompt.length / 4);
      const outTok = j?.result?.usage?.completion_tokens ?? Math.ceil(text.length / 4);
      const neurons = Number(((inTok * inRate + outTok * outRate) / 1_000_000).toFixed(2));
      const s = text.indexOf("{"), e = text.lastIndexOf("}");
      let parsedMoments = 0, hasWhyNot = 0;
      if (s !== -1 && e > s) {
        try {
          const obj = JSON.parse(text.slice(s, e + 1));
          parsedMoments = Array.isArray(obj.moments) ? obj.moments.length : 0;
          hasWhyNot = Array.isArray(obj.moments) ? obj.moments.filter((m) => typeof m.whyNotPlayed === "string" && m.whyNotPlayed.length > 5).length : 0;
        } catch {}
      }
      return { provider: "workers_ai", model, ok: true, ms, inTok, outTok, neurons, freePerDay10k: Math.floor(10000 / Math.max(0.1, neurons)), parsedMoments, hasWhyNot };
    } catch (err) {
      return { provider: "workers_ai", model, ok: false, status: 408, ms: Math.round(performance.now() - t0), err: err.message };
    }
  };

  if (cfToken && cfAccount) {
    modelTests.push(await runCfModel("@cf/google/gemma-4-26b-a4b-it", 9091, 27273));
    modelTests.push(await runCfModel("@cf/zai-org/glm-4.7-flash", 5500, 36400));
  }
  if (googleKey) {
    const t0 = performance.now();
    try {
      const res = await fetch("https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent", {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-goog-api-key": googleKey },
        body: JSON.stringify({
          contents: [{ role: "user", parts: [{ text: fullPathPrompt }] }],
          generationConfig: { responseMimeType: "application/json", maxOutputTokens: 900, temperature: 0.2, thinkingConfig: { thinkingLevel: "MINIMAL" } },
        }),
        signal: AbortSignal.timeout(20_000),
      });
      const ms = Math.round(performance.now() - t0);
      const j = await res.json();
      const text = j?.candidates?.[0]?.content?.parts?.[0]?.text ?? "";
      let parsedMoments = 0, hasWhyNot = 0;
      try {
        const obj = JSON.parse(text);
        parsedMoments = Array.isArray(obj.moments) ? obj.moments.length : 0;
        hasWhyNot = Array.isArray(obj.moments) ? obj.moments.filter((m) => typeof m.whyNotPlayed === "string" && m.whyNotPlayed.length > 5).length : 0;
      } catch {}
      modelTests.push({
        provider: "google_ai_studio", model: "gemini-3.5-flash-lite", ok: res.ok, status: res.status, ms,
        inTok: j?.usageMetadata?.promptTokenCount ?? 0, outTok: j?.usageMetadata?.candidatesTokenCount ?? 0,
        thoughtsTok: j?.usageMetadata?.thoughtsTokenCount ?? 0, parsedMoments, hasWhyNot,
      });
    } catch (err) {
      modelTests.push({ provider: "google_ai_studio", model: "gemini-3.5-flash-lite", ok: false, status: 408, err: err.message });
    }
  }

  console.log(JSON.stringify({
    ecoBenchmark: { totalRows, epdEntries: ecoMap.size, loadMs: ecoLoadMs, hitsInFirst16Plies: ecoHits, matchedOpening: lastEco },
    sf19TwoPassSweep: {
      gameId: game.id,
      pass1Plies: samplePlies.length,
      pass1TotalMs,
      pass1AvgMsPerPly: Math.round(pass1TotalMs / samplePlies.length),
      pass1WinPctMae: Number((p1Results.reduce((s, r) => s + r.wpErr, 0) / p1Results.length).toFixed(2)),
      pass1AvgDepth: Number((p1Results.reduce((s, r) => s + r.depth, 0) / p1Results.length).toFixed(1)),
      pass2SwingsChecked: p2Checks.length,
      pass2TotalMs,
      pass2Samples: p2Checks,
    },
    nullMoveThreatProbes: nullProbes,
    fullPathModelComparison: modelTests,
  }, null, 2));
}

run().catch((e) => { console.error(e); process.exit(1); });
