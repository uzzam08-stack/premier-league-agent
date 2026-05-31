/**
 * server.js
 * ─────────────────────────────────────────────────────────────────────────────
 * Express.js application entry point.
 *
 * Provides:
 *   GET  /           → Live HTML dashboard (SSE-powered)
 *   GET  /status     → Polling engine + agent status JSON
 *   GET  /history    → All commentary analyses this session
 *   GET  /flashpoints → All detected flashpoints + asset metadata
 *   GET  /stream     → Server-Sent Events endpoint (real-time feed)
 *   POST /trigger-poll → Manually fire one poll cycle
 *   POST /reset      → Reset the commentary feed
 *
 * On startup:
 *   1. Registers the SSE emitter with the workflow module
 *   2. Starts the background polling engine
 * ─────────────────────────────────────────────────────────────────────────────
 */

'use strict';

require('dotenv').config();

const express  = require('express');
const cors     = require('cors');
const morgan   = require('morgan');
const path     = require('path');

const poller           = require('./poller');
const { setSseEmitter, getWorkflowHistory } = require('./flashpointWorkflow');
const { getAssetIndex, getAssetCount }       = require('./assetGenerator');
const { getFeedStats, resetFeed, pushCustomCommentary } = require('./commentaryFeed');
const { readGallery }                        = require('./banterCardTool');

// ─── App Setup ───────────────────────────────────────────────────────────────

const app  = express();
const PORT = parseInt(process.env.PORT || '3000', 10);

app.use(cors());
app.use(express.json());
app.use(morgan('dev'));

// Serve the public/ directory statically — makes /live-banter/*.png accessible
app.use(express.static(path.resolve(process.cwd(), 'public')));

// ─── SSE Client Registry ─────────────────────────────────────────────────────

const _sseClients = new Map(); // clientId → response object
let _clientIdCounter = 0;

/**
 * Emit a Server-Sent Event to all connected clients.
 * Registered with flashpointWorkflow.js so it can push from the agent loop.
 */
function emitToAllClients(eventName, data) {
  const payload = `event: ${eventName}\ndata: ${JSON.stringify(data)}\n\n`;
  let sent = 0;
  for (const [id, res] of _sseClients) {
    try {
      res.write(payload);
      sent++;
    } catch {
      _sseClients.delete(id);
    }
  }
  console.log(`[SSE] Emitted '${eventName}' to ${sent} client(s)`);
}

// Register the emitter with the workflow module BEFORE starting the poller
setSseEmitter(emitToAllClients);

// ─── Routes ──────────────────────────────────────────────────────────────────

/** SSE streaming endpoint */
app.get('/stream', (req, res) => {
  const clientId = ++_clientIdCounter;
  res.setHeader('Content-Type',  'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection',    'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders();

  // Send initial connection ack
  res.write(`event: connected\ndata: ${JSON.stringify({ clientId, connectedAt: new Date().toISOString() })}\n\n`);

  // Heartbeat every 20s to keep connection alive
  const heartbeat = setInterval(() => {
    res.write(`: heartbeat ${new Date().toISOString()}\n\n`);
  }, 20000);

  _sseClients.set(clientId, res);
  console.log(`[SSE] Client #${clientId} connected (total: ${_sseClients.size})`);

  req.on('close', () => {
    clearInterval(heartbeat);
    _sseClients.delete(clientId);
    console.log(`[SSE] Client #${clientId} disconnected (total: ${_sseClients.size})`);
  });
});

/** Polling engine & agent status */
app.get('/status', (req, res) => {
  res.json({
    ok: true,
    timestamp: new Date().toISOString(),
    engine: poller.getStatus(),
    sse: { connectedClients: _sseClients.size },
    assets: { total: getAssetCount() },
  });
});

/** Full commentary analysis history */
app.get('/history', (req, res) => {
  const history = poller.getHistory();
  res.json({
    ok: true,
    total: history.length,
    items: history,
  });
});

/** All detected flashpoints */
app.get('/flashpoints', (req, res) => {
  const assets = getAssetIndex();
  const workflows = getWorkflowHistory();
  res.json({
    ok: true,
    total: assets.length,
    flashpoints: assets,
    workflows,
  });
});

/** Manual poll trigger */
app.post('/trigger-poll', async (req, res) => {
  try {
    await poller.triggerManualPoll();
    res.json({ ok: true, message: 'Manual poll triggered successfully' });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

/** Custom commentary injection and immediate analysis trigger */
app.post('/commentary', async (req, res) => {
  const { commentary, groundTruth, over, ball } = req.body;
  if (!commentary) {
    return res.status(400).json({ ok: false, error: 'Missing field: commentary' });
  }
  try {
    pushCustomCommentary(commentary, groundTruth || 'NORMAL', over || 1, ball || 1);
    await poller.triggerManualPoll();
    res.json({
      ok: true,
      message: 'Custom commentary pushed and processed successfully',
      feedStats: getFeedStats()
    });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

/** Reset commentary feed */
app.post('/reset', (req, res) => {
  resetFeed();
  res.json({ ok: true, message: 'Commentary feed reset — new match starting', feedStats: getFeedStats() });
});

/** Banter Card gallery — returns gallery.json contents */
app.get('/gallery', (req, res) => {
  res.json(readGallery());
});

// ─── Live Dashboard ───────────────────────────────────────────────────────────

app.get('/', (req, res) => {
  res.setHeader('Content-Type', 'text/html');
  res.send(DASHBOARD_HTML);
});

// ─── Server Start ─────────────────────────────────────────────────────────────

app.listen(PORT, () => {
  console.log(`\n${'═'.repeat(70)}`);
  console.log(`  🏏  CRICAI — Autonomous Cricket Commentary Agent`);
  console.log(`${'═'.repeat(70)}`);
  console.log(`  Dashboard  → http://localhost:${PORT}`);
  console.log(`  Gallery    → http://localhost:${PORT}/gallery`);
  console.log(`  Banter Dir → http://localhost:${PORT}/live-banter/`);
  console.log(`  SSE Stream → http://localhost:${PORT}/stream`);
  console.log(`  Status     → http://localhost:${PORT}/status`);
  console.log(`  History    → http://localhost:${PORT}/history`);
  console.log(`  Flashpoints→ http://localhost:${PORT}/flashpoints`);
  console.log(`${'─'.repeat(70)}`);
  console.log(`  Powered by Gemini ${process.env.GEMINI_MODEL || 'gemini-1.5-flash'}`);
  console.log(`  Poll Interval: ${(parseInt(process.env.POLL_INTERVAL_MS || '30000')) / 1000}s`);
  console.log(`${'═'.repeat(70)}\n`);

  // Start the autonomous polling engine
  poller.start();
});

// ─── Live HTML Dashboard ──────────────────────────────────────────────────────

const DASHBOARD_HTML = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>CRICAI — Autonomous Cricket Commentary Agent</title>
  <meta name="description" content="Real-time AI-powered cricket flashpoint detector using Gemini 1.5 Flash. Watch the agent reason through live commentary and trigger workflows for high-emotion events." />
  <link rel="preconnect" href="https://fonts.googleapis.com" />
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin />
  <link href="https://fonts.googleapis.com/css2?family=Inter:wght@300;400;500;600;700;800;900&family=JetBrains+Mono:wght@400;500;700&display=swap" rel="stylesheet" />
  <style>
    :root {
      --bg-base:        #080d14;
      --bg-card:        #0e1520;
      --bg-card-alt:    #111927;
      --border:         rgba(255,255,255,0.07);
      --border-glow:    rgba(0,210,130,0.35);
      --text-primary:   #e8f4f0;
      --text-secondary: #7a9a8e;
      --text-muted:     #3d5c52;
      --accent-green:   #00d282;
      --accent-lime:    #a8ff3e;
      --accent-red:     #ff4d6d;
      --accent-orange:  #ff9642;
      --accent-blue:    #38bdf8;
      --accent-purple:  #a78bfa;
      --accent-yellow:  #fbbf24;
      --flash-glow:     0 0 40px rgba(255, 77, 109, 0.4), 0 0 80px rgba(255, 150, 66, 0.2);
      --radius:         14px;
      --radius-sm:      8px;
    }

    *, *::before, *::after { box-sizing: border-box; margin: 0; padding: 0; }

    body {
      font-family: 'Inter', sans-serif;
      background: var(--bg-base);
      color: var(--text-primary);
      min-height: 100vh;
      overflow-x: hidden;
    }

    /* ── Animated background grid ── */
    body::before {
      content: '';
      position: fixed; inset: 0;
      background-image:
        linear-gradient(rgba(0,210,130,0.03) 1px, transparent 1px),
        linear-gradient(90deg, rgba(0,210,130,0.03) 1px, transparent 1px);
      background-size: 40px 40px;
      pointer-events: none;
      z-index: 0;
    }

    /* ── Top gradient orbs ── */
    .orb {
      position: fixed;
      border-radius: 50%;
      filter: blur(120px);
      pointer-events: none;
      z-index: 0;
      animation: orb-drift 12s ease-in-out infinite alternate;
    }
    .orb-1 { width: 500px; height: 500px; top: -150px; left: -100px; background: radial-gradient(circle, rgba(0,210,130,0.12), transparent 70%); }
    .orb-2 { width: 400px; height: 400px; top: -50px;  right: -100px; background: radial-gradient(circle, rgba(168,139,250,0.1), transparent 70%); animation-delay: -6s; }
    .orb-3 { width: 300px; height: 300px; bottom: 0;   left: 50%; background: radial-gradient(circle, rgba(56,189,248,0.08), transparent 70%); }
    @keyframes orb-drift { from { transform: translateY(0) scale(1); } to { transform: translateY(30px) scale(1.05); } }

    /* ── Layout ── */
    .app { position: relative; z-index: 1; max-width: 1400px; margin: 0 auto; padding: 24px 20px; }

    /* ── Header ── */
    header {
      display: flex; align-items: center; justify-content: space-between;
      padding: 20px 28px;
      background: rgba(14,21,32,0.8);
      border: 1px solid var(--border);
      border-radius: var(--radius);
      backdrop-filter: blur(20px);
      margin-bottom: 24px;
    }
    .logo { display: flex; align-items: center; gap: 14px; }
    .logo-icon {
      width: 46px; height: 46px;
      background: linear-gradient(135deg, var(--accent-green), var(--accent-lime));
      border-radius: 12px;
      display: flex; align-items: center; justify-content: center;
      font-size: 22px;
      box-shadow: 0 0 20px rgba(0,210,130,0.4);
    }
    .logo-text h1 { font-size: 1.4rem; font-weight: 800; letter-spacing: -0.5px; }
    .logo-text h1 span { color: var(--accent-green); }
    .logo-text p { font-size: 0.72rem; color: var(--text-secondary); letter-spacing: 0.05em; text-transform: uppercase; margin-top: 2px; }
    .header-right { display: flex; align-items: center; gap: 12px; }

    /* ── Status pill ── */
    .status-pill {
      display: flex; align-items: center; gap: 8px;
      padding: 8px 16px;
      border-radius: 100px;
      font-size: 0.78rem; font-weight: 600;
      letter-spacing: 0.03em;
      background: rgba(0,210,130,0.1);
      border: 1px solid rgba(0,210,130,0.25);
      color: var(--accent-green);
      transition: all 0.3s ease;
    }
    .status-pill.error { background: rgba(255,77,109,0.1); border-color: rgba(255,77,109,0.25); color: var(--accent-red); }
    .dot {
      width: 8px; height: 8px; border-radius: 50%;
      background: var(--accent-green);
      animation: pulse 2s ease-in-out infinite;
    }
    .status-pill.error .dot { background: var(--accent-red); animation: none; }
    @keyframes pulse { 0%, 100% { opacity: 1; box-shadow: 0 0 0 0 rgba(0,210,130,0.4); } 50% { opacity: 0.8; box-shadow: 0 0 0 6px rgba(0,210,130,0); } }

    /* ── Stat cards row ── */
    .stats-row {
      display: grid;
      grid-template-columns: repeat(4, 1fr);
      gap: 16px;
      margin-bottom: 24px;
    }
    @media (max-width: 900px) { .stats-row { grid-template-columns: repeat(2, 1fr); } }
    @media (max-width: 500px)  { .stats-row { grid-template-columns: 1fr; } }

    .stat-card {
      background: var(--bg-card);
      border: 1px solid var(--border);
      border-radius: var(--radius);
      padding: 20px 22px;
      position: relative;
      overflow: hidden;
      transition: border-color 0.3s, transform 0.2s;
    }
    .stat-card:hover { border-color: rgba(255,255,255,0.12); transform: translateY(-2px); }
    .stat-card::before {
      content: '';
      position: absolute; top: 0; left: 0; right: 0; height: 3px;
      border-radius: var(--radius) var(--radius) 0 0;
    }
    .stat-card.green::before  { background: linear-gradient(90deg, var(--accent-green), var(--accent-lime)); }
    .stat-card.red::before    { background: linear-gradient(90deg, var(--accent-red), var(--accent-orange)); }
    .stat-card.blue::before   { background: linear-gradient(90deg, var(--accent-blue), var(--accent-purple)); }
    .stat-card.yellow::before { background: linear-gradient(90deg, var(--accent-yellow), var(--accent-orange)); }
    .stat-label { font-size: 0.72rem; color: var(--text-secondary); text-transform: uppercase; letter-spacing: 0.08em; margin-bottom: 8px; }
    .stat-value { font-size: 2.2rem; font-weight: 800; line-height: 1; letter-spacing: -1px; }
    .stat-card.green  .stat-value { color: var(--accent-green); }
    .stat-card.red    .stat-value { color: var(--accent-red); }
    .stat-card.blue   .stat-value { color: var(--accent-blue); }
    .stat-card.yellow .stat-value { color: var(--accent-yellow); }
    .stat-sub { font-size: 0.72rem; color: var(--text-muted); margin-top: 4px; }

    /* ── Main grid ── */
    .main-grid {
      display: grid;
      grid-template-columns: 1fr 380px;
      gap: 20px;
    }
    @media (max-width: 1100px) { .main-grid { grid-template-columns: 1fr; } }

    /* ── Panel ── */
    .panel {
      background: var(--bg-card);
      border: 1px solid var(--border);
      border-radius: var(--radius);
      overflow: hidden;
    }
    .panel-header {
      padding: 16px 20px;
      border-bottom: 1px solid var(--border);
      display: flex; align-items: center; justify-content: space-between;
    }
    .panel-title {
      font-size: 0.8rem; font-weight: 700;
      text-transform: uppercase; letter-spacing: 0.1em;
      color: var(--text-secondary);
      display: flex; align-items: center; gap: 8px;
    }
    .panel-title .icon { font-size: 1rem; }
    .panel-body { padding: 0; }

    /* ── Feed ── */
    #feed {
      height: 520px;
      overflow-y: auto;
      scrollbar-width: thin;
      scrollbar-color: var(--border) transparent;
    }
    #feed::-webkit-scrollbar { width: 4px; }
    #feed::-webkit-scrollbar-track { background: transparent; }
    #feed::-webkit-scrollbar-thumb { background: var(--border); border-radius: 4px; }

    .feed-item {
      padding: 16px 20px;
      border-bottom: 1px solid var(--border);
      animation: feed-in 0.4s cubic-bezier(0.2, 0, 0, 1);
      position: relative;
      transition: background 0.2s;
    }
    .feed-item:hover { background: rgba(255,255,255,0.02); }
    @keyframes feed-in {
      from { opacity: 0; transform: translateY(-12px); }
      to   { opacity: 1; transform: translateY(0); }
    }

    .feed-item.flashpoint {
      background: rgba(255,77,109,0.05);
      border-left: 3px solid var(--accent-red);
      animation: feed-in 0.4s ease, flash-pulse 0.8s ease;
    }
    @keyframes flash-pulse {
      0%   { box-shadow: 0 0 0 0 rgba(255,77,109,0.3); }
      50%  { box-shadow: 0 0 30px 8px rgba(255,77,109,0.15); }
      100% { box-shadow: 0 0 0 0 rgba(255,77,109,0.0); }
    }
    .feed-item.normal { border-left: 3px solid transparent; }

    .feed-meta {
      display: flex; align-items: center; gap: 8px;
      margin-bottom: 8px; flex-wrap: wrap;
    }
    .badge {
      display: inline-flex; align-items: center; gap: 4px;
      padding: 3px 10px; border-radius: 100px;
      font-size: 0.68rem; font-weight: 700; letter-spacing: 0.05em;
      text-transform: uppercase;
    }
    .badge-normal   { background: rgba(122,154,142,0.15); color: var(--text-secondary); }
    .badge-wicket   { background: rgba(255,77,109,0.2);   color: var(--accent-red); border: 1px solid rgba(255,77,109,0.3); }
    .badge-six      { background: rgba(168,255,62,0.15);   color: var(--accent-lime); border: 1px solid rgba(168,255,62,0.3); }
    .badge-drs      { background: rgba(168,139,250,0.15); color: var(--accent-purple); border: 1px solid rgba(168,139,250,0.3); }
    .badge-noball   { background: rgba(255,150,66,0.15);  color: var(--accent-orange); border: 1px solid rgba(255,150,66,0.3); }
    .badge-milestone{ background: rgba(251,191,36,0.15);  color: var(--accent-yellow); border: 1px solid rgba(251,191,36,0.3); }
    .badge-lastball { background: rgba(56,189,248,0.15);  color: var(--accent-blue); border: 1px solid rgba(56,189,248,0.3); }

    .over-label { font-size: 0.68rem; color: var(--text-muted); font-family: 'JetBrains Mono', monospace; }
    .score-bar { display: flex; align-items: center; gap: 6px; margin-left: auto; }
    .score-dots { display: flex; gap: 2px; }
    .score-dot {
      width: 5px; height: 5px; border-radius: 50%;
      background: var(--text-muted);
      transition: background 0.3s;
    }
    .score-dot.filled { background: var(--accent-green); }
    .score-dot.filled.high { background: var(--accent-red); }
    .score-num { font-size: 0.68rem; color: var(--text-secondary); font-family: 'JetBrains Mono', monospace; min-width: 26px; }

    .feed-commentary {
      font-size: 0.88rem; line-height: 1.6; color: var(--text-primary);
      margin-bottom: 6px;
    }
    .feed-item.flashpoint .feed-commentary { font-weight: 500; }

    .feed-critique {
      font-size: 0.8rem; font-style: italic;
      color: var(--accent-orange);
      padding: 8px 12px;
      background: rgba(255,150,66,0.07);
      border-radius: var(--radius-sm);
      border-left: 2px solid rgba(255,150,66,0.4);
      margin-top: 8px;
    }
    .feed-critique::before { content: '💬 '; font-style: normal; }

    .feed-reasoning {
      font-size: 0.75rem; color: var(--text-secondary);
      margin-top: 6px; line-height: 1.5;
    }

    /* ── Flashpoints sidebar ── */
    #flashpoints-panel { height: 610px; display: flex; flex-direction: column; }
    #flashpoints-list  { overflow-y: auto; flex: 1; scrollbar-width: thin; scrollbar-color: var(--border) transparent; }
    #flashpoints-list::-webkit-scrollbar { width: 4px; }
    #flashpoints-list::-webkit-scrollbar-thumb { background: var(--border); border-radius: 4px; }

    /* ── Banter Card Gallery ── */
    .gallery-section {
      margin-top: 24px;
      background: var(--bg-card);
      border: 1px solid var(--border);
      border-radius: var(--radius);
      overflow: hidden;
    }
    .gallery-header {
      padding: 16px 22px;
      border-bottom: 1px solid var(--border);
      display: flex; align-items: center; justify-content: space-between;
      background: linear-gradient(90deg, rgba(168,139,250,0.05), transparent);
    }
    .gallery-title {
      font-size: 0.8rem; font-weight: 700;
      text-transform: uppercase; letter-spacing: 0.1em;
      color: var(--accent-purple);
      display: flex; align-items: center; gap: 8px;
    }
    .gallery-meta {
      font-size: 0.7rem; color: var(--text-muted);
      font-family: 'JetBrains Mono', monospace;
    }
    .gallery-grid {
      display: grid;
      grid-template-columns: repeat(auto-fill, minmax(340px, 1fr));
      gap: 0;
    }
    .gallery-card {
      position: relative;
      cursor: pointer;
      overflow: hidden;
      border-right: 1px solid var(--border);
      border-bottom: 1px solid var(--border);
      transition: transform 0.25s ease, box-shadow 0.25s ease;
      animation: gallery-in 0.5s cubic-bezier(0.2, 0, 0, 1);
    }
    @keyframes gallery-in {
      from { opacity: 0; transform: scale(0.96) translateY(10px); }
      to   { opacity: 1; transform: scale(1) translateY(0); }
    }
    .gallery-card:hover { transform: scale(1.02); z-index: 2; box-shadow: 0 12px 40px rgba(0,0,0,0.5); }
    .gallery-card img {
      width: 100%;
      display: block;
      aspect-ratio: 16/9;
      object-fit: cover;
    }
    .gallery-card-overlay {
      position: absolute; bottom: 0; left: 0; right: 0;
      padding: 12px 14px;
      background: linear-gradient(transparent, rgba(0,0,0,0.85));
      transform: translateY(100%);
      transition: transform 0.25s ease;
    }
    .gallery-card:hover .gallery-card-overlay { transform: translateY(0); }
    .gallery-card-headline {
      font-size: 0.78rem; font-weight: 700; color: #fff;
      text-transform: uppercase; letter-spacing: 0.05em;
      margin-bottom: 3px;
    }
    .gallery-card-critique {
      font-size: 0.68rem; font-style: italic;
      color: rgba(255,255,255,0.65); line-height: 1.4;
    }
    .gallery-card-badge {
      position: absolute; top: 10px; right: 10px;
      font-size: 0.62rem; font-weight: 700;
      padding: 3px 9px; border-radius: 100px;
      background: rgba(0,0,0,0.7);
      border: 1px solid rgba(255,255,255,0.2);
      color: #fff; text-transform: uppercase; letter-spacing: 0.06em;
      backdrop-filter: blur(8px);
    }
    .gallery-card-new {
      position: absolute; top: 10px; left: 10px;
      font-size: 0.6rem; font-weight: 800;
      padding: 3px 8px; border-radius: 100px;
      background: var(--accent-green); color: #000;
      text-transform: uppercase; letter-spacing: 0.08em;
      animation: new-badge 3s ease forwards;
    }
    @keyframes new-badge {
      0%, 70%  { opacity: 1; }
      100%     { opacity: 0; display: none; }
    }
    .gallery-empty {
      grid-column: 1 / -1;
      display: flex; flex-direction: column; align-items: center;
      justify-content: center; padding: 60px 20px; gap: 8px;
    }
    /* Lightbox */
    #lightbox {
      display: none; position: fixed; inset: 0; z-index: 10000;
      background: rgba(0,0,0,0.92); backdrop-filter: blur(12px);
      align-items: center; justify-content: center;
    }
    #lightbox.open { display: flex; }
    #lightbox img {
      max-width: 92vw; max-height: 90vh;
      border-radius: 12px; box-shadow: 0 0 80px rgba(0,0,0,0.8);
      animation: lb-in 0.3s ease;
    }
    @keyframes lb-in { from { opacity:0; transform:scale(0.92);} to { opacity:1; transform:scale(1); } }
    #lb-close {
      position: fixed; top: 20px; right: 24px;
      font-size: 2rem; color: rgba(255,255,255,0.7);
      cursor: pointer; line-height: 1;
      transition: color 0.2s;
    }
    #lb-close:hover { color: #fff; }

    .fp-item {
      padding: 14px 18px;
      border-bottom: 1px solid var(--border);
      animation: feed-in 0.4s ease;
      cursor: default;
      transition: background 0.2s;
    }
    .fp-item:hover { background: rgba(255,255,255,0.02); }
    .fp-header { display: flex; align-items: center; gap: 8px; margin-bottom: 8px; }
    .fp-type-icon { font-size: 1.2rem; }
    .fp-type-label { font-size: 0.72rem; font-weight: 700; color: var(--accent-red); text-transform: uppercase; letter-spacing: 0.07em; flex: 1; }
    .fp-score { font-size: 0.68rem; font-family: 'JetBrains Mono', monospace; color: var(--accent-yellow); font-weight: 700; }
    .fp-commentary { font-size: 0.78rem; color: var(--text-secondary); line-height: 1.5; margin-bottom: 6px; }
    .fp-critique { font-size: 0.75rem; font-style: italic; color: var(--accent-orange); line-height: 1.4; }
    .fp-time { font-size: 0.65rem; color: var(--text-muted); margin-top: 6px; font-family: 'JetBrains Mono', monospace; }

    .empty-state {
      display: flex; flex-direction: column; align-items: center; justify-content: center;
      height: 200px; gap: 12px;
      color: var(--text-muted);
    }
    .empty-icon { font-size: 2.5rem; opacity: 0.4; }
    .empty-text { font-size: 0.8rem; text-align: center; }

    /* ── Action bar ── */
    .action-bar {
      display: flex; gap: 10px; margin-top: 20px; flex-wrap: wrap;
    }
    .btn {
      display: inline-flex; align-items: center; gap: 8px;
      padding: 10px 20px;
      border-radius: 10px;
      font-size: 0.82rem; font-weight: 600;
      border: none; cursor: pointer;
      transition: all 0.2s ease;
      text-decoration: none;
    }
    .btn:active { transform: scale(0.97); }
    .btn-primary {
      background: linear-gradient(135deg, var(--accent-green), #00a86b);
      color: #000;
      box-shadow: 0 4px 16px rgba(0,210,130,0.3);
    }
    .btn-primary:hover { box-shadow: 0 6px 24px rgba(0,210,130,0.4); transform: translateY(-1px); }
    .btn-secondary {
      background: var(--bg-card-alt);
      color: var(--text-primary);
      border: 1px solid var(--border);
    }
    .btn-secondary:hover { border-color: rgba(255,255,255,0.15); background: rgba(255,255,255,0.05); }
    .btn:disabled { opacity: 0.5; cursor: not-allowed; transform: none !important; }

    /* ── Next poll countdown ── */
    .countdown-bar {
      margin-top: 20px;
      background: var(--bg-card);
      border: 1px solid var(--border);
      border-radius: var(--radius);
      padding: 14px 20px;
      display: flex; align-items: center; gap: 16px;
    }
    .countdown-label { font-size: 0.75rem; color: var(--text-secondary); text-transform: uppercase; letter-spacing: 0.08em; white-space: nowrap; }
    .countdown-track {
      flex: 1; height: 6px;
      background: rgba(255,255,255,0.06);
      border-radius: 100px; overflow: hidden;
    }
    .countdown-fill {
      height: 100%;
      background: linear-gradient(90deg, var(--accent-green), var(--accent-lime));
      border-radius: 100px;
      transition: width 1s linear;
      width: 100%;
    }
    .countdown-num {
      font-size: 0.8rem; font-weight: 700; font-family: 'JetBrains Mono', monospace;
      color: var(--accent-green); min-width: 36px; text-align: right;
    }

    /* ── Gemini badge ── */
    .gemini-badge {
      display: inline-flex; align-items: center; gap: 6px;
      padding: 6px 12px; border-radius: 100px;
      background: linear-gradient(135deg, rgba(168,139,250,0.15), rgba(56,189,248,0.1));
      border: 1px solid rgba(168,139,250,0.2);
      font-size: 0.72rem; font-weight: 600;
      color: var(--accent-purple);
    }

    /* ── Toasts ── */
    #toast-container {
      position: fixed; bottom: 24px; right: 24px;
      display: flex; flex-direction: column; gap: 10px;
      z-index: 9999; max-width: 380px;
    }
    .toast {
      padding: 14px 18px;
      border-radius: 12px;
      font-size: 0.82rem;
      backdrop-filter: blur(20px);
      animation: toast-in 0.4s cubic-bezier(0.2, 0, 0, 1);
      border: 1px solid;
      max-width: 380px;
    }
    .toast.flashpoint-toast {
      background: rgba(255,77,109,0.15);
      border-color: rgba(255,77,109,0.35);
      color: var(--text-primary);
      box-shadow: var(--flash-glow);
    }
    .toast.info-toast {
      background: rgba(56,189,248,0.1);
      border-color: rgba(56,189,248,0.25);
      color: var(--accent-blue);
    }
    .toast-title { font-weight: 700; margin-bottom: 4px; }
    .toast-body  { color: var(--text-secondary); font-size: 0.78rem; line-height: 1.5; }
    @keyframes toast-in {
      from { opacity: 0; transform: translateX(20px) scale(0.95); }
      to   { opacity: 1; transform: translateX(0) scale(1); }
    }

    /* ── Scrollbar ── */
    html { scrollbar-width: thin; scrollbar-color: #1a2a22 transparent; }
  </style>
</head>
<body>
  <div class="orb orb-1"></div>
  <div class="orb orb-2"></div>
  <div class="orb orb-3"></div>

  <div id="toast-container"></div>

  <!-- Lightbox for full-size banter card view -->
  <div id="lightbox" onclick="closeLightbox()">
    <span id="lb-close" onclick="closeLightbox()">&times;</span>
    <img id="lb-img" src="" alt="Banter Card" />
  </div>

  <div class="app">
    <!-- Header -->
    <header>
      <div class="logo">
        <div class="logo-icon">🏏</div>
        <div class="logo-text">
          <h1>CRIC<span>AI</span></h1>
          <p>Autonomous Commentary Intelligence Engine</p>
        </div>
      </div>
      <div class="header-right">
        <div class="gemini-badge">✦ Gemini 1.5 Flash</div>
        <div class="status-pill" id="connection-status">
          <div class="dot"></div>
          <span>CONNECTING</span>
        </div>
      </div>
    </header>

    <!-- Stats -->
    <div class="stats-row">
      <div class="stat-card green">
        <div class="stat-label">Deliveries Analysed</div>
        <div class="stat-value" id="stat-polls">0</div>
        <div class="stat-sub">AI agent evaluations</div>
      </div>
      <div class="stat-card red">
        <div class="stat-label">Flashpoints Detected</div>
        <div class="stat-value" id="stat-flashpoints">0</div>
        <div class="stat-sub">High-emotion events</div>
      </div>
      <div class="stat-card blue">
        <div class="stat-label">Banter Cards</div>
        <div class="stat-value" id="stat-assets">0</div>
        <div class="stat-sub">PNG cards generated</div>
      </div>
      <div class="stat-card yellow">
        <div class="stat-label">SSE Clients</div>
        <div class="stat-value" id="stat-clients">1</div>
        <div class="stat-sub">Live connections</div>
      </div>
    </div>

    <!-- Main grid -->
    <div class="main-grid">
      <!-- Left: Live feed -->
      <div>
        <div class="panel">
          <div class="panel-header">
            <div class="panel-title"><span class="icon">📡</span> Live Agent Analysis Feed</div>
            <div id="analysis-badge" style="font-size:0.72rem;color:var(--text-muted);">Waiting for first poll…</div>
          </div>
          <div class="panel-body">
            <div id="feed">
              <div class="empty-state">
                <div class="empty-icon">🤖</div>
                <div class="empty-text">The Gemini agent is warming up.<br>First analysis will appear in <strong>~30s</strong>.</div>
              </div>
            </div>
          </div>
        </div>

        <!-- Countdown -->
        <div class="countdown-bar">
          <span class="countdown-label">Next Poll</span>
          <div class="countdown-track">
            <div class="countdown-fill" id="countdown-fill"></div>
          </div>
          <span class="countdown-num" id="countdown-num">30s</span>
        </div>

        <!-- Actions -->
        <div class="action-bar">
          <button class="btn btn-primary" id="btn-trigger" onclick="triggerPoll()">⚡ Trigger Poll Now</button>
          <a class="btn btn-secondary" href="/status"  target="_blank">📊 Status JSON</a>
          <a class="btn btn-secondary" href="/history" target="_blank">🗂 History</a>
          <a class="btn btn-secondary" href="/flashpoints" target="_blank">🚨 Flashpoints</a>
          <button class="btn btn-secondary" onclick="resetFeed()">🔄 Reset Match</button>
        </div>
      </div>

      <!-- Right: Flashpoints sidebar -->
      <div id="flashpoints-panel" class="panel">
        <div class="panel-header">
          <div class="panel-title"><span class="icon">🚨</span> Flashpoint Events</div>
          <div id="fp-count-badge" style="font-size:0.72rem;color:var(--accent-red);font-weight:700;">0 detected</div>
        </div>
        <div class="panel-body" style="flex:1;display:flex;flex-direction:column;">
          <div id="flashpoints-list">
            <div class="empty-state" id="fp-empty">
              <div class="empty-icon">🎯</div>
              <div class="empty-text">No flashpoints yet.<br>Agent is scanning commentary…</div>
            </div>
          </div>
        </div>
      </div>
    </div>

    <!-- Banter Card Gallery -->
    <div class="gallery-section" id="gallery-section">
      <div class="gallery-header">
        <div class="gallery-title"><span>🖼</span> Live Banter Card Gallery</div>
        <div class="gallery-meta" id="gallery-meta">Generated by Gemini Function Calling · canvas PNG</div>
      </div>
      <div class="gallery-grid" id="gallery-grid">
        <div class="gallery-empty" id="gallery-empty">
          <div style="font-size:3rem;opacity:0.25">🎨</div>
          <div style="font-size:0.82rem;color:var(--text-muted);margin-top:10px">No Banter Cards yet — Gemini will generate them on flashpoints</div>
        </div>
      </div>
    </div>
  </div>

  <script>
    // ─── State ──────────────────────────────────────────────────────────────
    let pollCount = 0;
    let flashpointCount = 0;
    let assetCount = 0;
    let lastPollTime = null;
    const POLL_INTERVAL = ${parseInt(process.env.POLL_INTERVAL_MS || '30000')};
    let countdownHandle = null;

    // ─── SSE Connection ──────────────────────────────────────────────────────
    const evtSource = new EventSource('/stream');

    evtSource.addEventListener('connected', e => {
      const data = JSON.parse(e.data);
      setStatus('LIVE', false);
      showToast('info', '🔗 Connected', 'Real-time SSE stream established. Agent is online.');
    });

    evtSource.addEventListener('flashpoint', e => {
      const fp = JSON.parse(e.data);
      flashpointCount++;
      assetCount++;
      updateStats();
      addFeedItem(fp, true);
      addFlashpointCard(fp);
      showFlashpointToast(fp);
    });

    // gallery-updated: Gemini Function Calling just produced a new Banter Card PNG
    evtSource.addEventListener('gallery-updated', e => {
      const card = JSON.parse(e.data);
      assetCount++;
      updateStats();
      addGalleryCard(card, true);
      showToast('info',
        '\uD83D\uDDBC Banter Card Generated',
        (card.headline || card.flashpointType) + ' \u2022 Gemini Function Call executed');
    });

    evtSource.onerror = () => setStatus('ERROR', true);

    // ─── Status Polling ──────────────────────────────────────────────────────
    async function refreshStatus() {
      try {
        const r = await fetch('/status');
        const d = await r.json();
        pollCount = d.engine.pollCount;
        flashpointCount = d.engine.flashpointCount;
        assetCount = d.assets.total;
        document.getElementById('stat-clients').textContent = d.sse.connectedClients;
        updateStats();
      } catch {}
    }
    setInterval(refreshStatus, 5000);
    refreshStatus();

    // ─── Countdown Timer ─────────────────────────────────────────────────────
    function startCountdown() {
      lastPollTime = Date.now();
      if (countdownHandle) clearInterval(countdownHandle);
      countdownHandle = setInterval(() => {
        const elapsed = Date.now() - lastPollTime;
        const remaining = Math.max(0, POLL_INTERVAL - elapsed);
        const pct = (remaining / POLL_INTERVAL) * 100;
        document.getElementById('countdown-fill').style.width = pct + '%';
        document.getElementById('countdown-num').textContent = Math.ceil(remaining / 1000) + 's';
        if (remaining === 0) startCountdown();
      }, 200);
    }
    startCountdown();

    // ─── Feed Items ──────────────────────────────────────────────────────────
    function addFeedItem(data, isFlashpoint) {
      const feed = document.getElementById('feed');
      const empty = feed.querySelector('.empty-state');
      if (empty) empty.remove();

      pollCount++;
      lastPollTime = Date.now();
      startCountdown();
      document.getElementById('analysis-badge').textContent =
        \`Poll #\${pollCount} · \${new Date().toLocaleTimeString()}\`;
      updateStats();

      const typeToClass = {
        WICKET: 'wicket', SIX: 'six', DRS_REVIEW: 'drs',
        NO_BALL: 'noball', MILESTONE: 'milestone', LAST_BALL: 'lastball', NONE: 'normal',
      };
      const typeIcons = {
        WICKET: '💥', SIX: '🚀', DRS_REVIEW: '📺', NO_BALL: '🎯',
        MILESTONE: '🏆', LAST_BALL: '⏱', NONE: '•',
      };

      const fpType = data.flashpointType || data.analysis?.flashpointType || 'NONE';
      const commentary = data.commentary || data.delivery?.commentary || '';
      const score = data.emotionScore ?? data.analysis?.emotionScore ?? 0;
      const reasoning = data.reasoning || data.analysis?.reasoning || '';
      const critique = data.wittyCritique || data.analysis?.wittyCritique || '';
      const over = data.matchContext?.over || data.delivery?.over || '?';
      const ball = data.matchContext?.ball || data.delivery?.ball || '?';

      const cls = isFlashpoint ? 'flashpoint' : 'normal';
      const badgeCls = 'badge badge-' + (typeToClass[fpType] || 'normal');
      const scoreInt = Math.round(score);
      const dots = Array.from({length:10}, (_,i) =>
        \`<div class="score-dot \${i < scoreInt ? 'filled' : ''} \${i < scoreInt && isFlashpoint ? 'high' : ''}"></div>\`
      ).join('');

      const el = document.createElement('div');
      el.className = 'feed-item ' + cls;
      el.innerHTML = \`
        <div class="feed-meta">
          <span class="\${badgeCls}">\${typeIcons[fpType] || '•'} \${fpType.replace('_', ' ')}</span>
          <span class="over-label">Over \${over}.\${ball}</span>
          <div class="score-bar" style="margin-left:auto">
            <div class="score-dots">\${dots}</div>
            <span class="score-num">\${score.toFixed(1)}</span>
          </div>
        </div>
        <div class="feed-commentary">\${commentary}</div>
        \${reasoning ? \`<div class="feed-reasoning">🤖 \${reasoning}</div>\` : ''}
        \${critique  ? \`<div class="feed-critique">\${critique}</div>\` : ''}
      \`;

      feed.insertBefore(el, feed.firstChild);
    }

    // Register feed updates via SSE polling result (simulated via manual trigger response)
    // Full history polling to sync feed on load
    async function loadHistory() {
      try {
        const r = await fetch('/history');
        const d = await r.json();
        if (d.items?.length > 0) {
          const feed = document.getElementById('feed');
          const empty = feed.querySelector('.empty-state');
          if (empty) empty.remove();
          d.items.slice(0, 20).reverse().forEach(item => {
            // Don't re-add if already rendered via SSE
            addFeedItemFromHistory(item);
          });
          pollCount = d.total;
          updateStats();
        }
      } catch {}
    }

    function addFeedItemFromHistory(item) {
      const analysis = item.analysis;
      const delivery = item.delivery;
      const fp = {
        flashpointType: analysis.flashpointType,
        emotionScore: analysis.emotionScore,
        reasoning: analysis.reasoning,
        wittyCritique: analysis.wittyCritique,
        commentary: delivery.commentary,
        delivery,
        matchContext: { over: delivery.over, ball: delivery.ball },
      };
      addFeedItem(fp, analysis.isFlashpoint);
    }

    // ─── Flashpoint Sidebar ───────────────────────────────────────────────────
    function addFlashpointCard(fp) {
      const list = document.getElementById('flashpoints-list');
      const empty = document.getElementById('fp-empty');
      if (empty) empty.remove();

      document.getElementById('fp-count-badge').textContent = flashpointCount + ' detected';

      const icons = { WICKET:'💥', SIX:'🚀', DRS_REVIEW:'📺', NO_BALL:'🎯', MILESTONE:'🏆', LAST_BALL:'⏱' };
      const type = fp.flashpointType;
      const commentary = fp.commentary || fp.delivery?.commentary || '';
      const critique   = fp.wittyCritique || '';
      const score      = (fp.emotionScore || 0).toFixed(1);
      const assetId    = fp.assetId ? fp.assetId.slice(0, 8) + '…' : '';

      const el = document.createElement('div');
      el.className = 'fp-item';
      el.innerHTML = \`
        <div class="fp-header">
          <span class="fp-type-icon">\${icons[type] || '🔥'}</span>
          <span class="fp-type-label">\${type?.replace('_',' ')}</span>
          <span class="fp-score">⚡ \${score}</span>
        </div>
        <div class="fp-commentary">\${commentary.slice(0, 120)}\${commentary.length > 120 ? '…' : ''}</div>
        \${critique ? \`<div class="fp-critique">"\${critique}"</div>\` : ''}
        \${assetId  ? \`<div class="fp-time">Asset: \${assetId}</div>\` : ''}
      \`;
      list.insertBefore(el, list.firstChild);
    }

    // ─── Actions ──────────────────────────────────────────────────────────────
    async function triggerPoll() {
      const btn = document.getElementById('btn-trigger');
      btn.disabled = true;
      btn.textContent = '⏳ Polling…';
      try {
        const r = await fetch('/trigger-poll', { method: 'POST' });
        const d = await r.json();
        if (d.ok) {
          showToast('info', '⚡ Poll triggered', 'Manual analysis cycle complete.');
          startCountdown();
          await refreshStatus();
          // Refresh feed from history
          const hr = await fetch('/history');
          const hd = await hr.json();
          if (hd.items?.[0]) {
            addFeedItemFromHistory(hd.items[0]);
          }
          // Check for new flashpoints
          const fr = await fetch('/flashpoints');
          const fd = await fr.json();
          if (fd.flashpoints?.[0] && fd.total > flashpointCount) {
            addFlashpointCard(fd.flashpoints[0]);
            flashpointCount = fd.total;
          }
        }
      } catch (e) {
        showToast('info', '❌ Error', e.message);
      } finally {
        btn.disabled = false;
        btn.textContent = '⚡ Trigger Poll Now';
      }
    }

    async function resetFeed() {
      await fetch('/reset', { method: 'POST' });
      showToast('info', '🔄 Match Reset', 'New commentary feed started.');
    }

    // ─── Stats ─────────────────────────────────────────────────────────────────
    function updateStats() {
      document.getElementById('stat-polls').textContent      = pollCount;
      document.getElementById('stat-flashpoints').textContent = flashpointCount;
      document.getElementById('stat-assets').textContent     = assetCount;
    }

    // ─── Status Pill ──────────────────────────────────────────────────────────
    function setStatus(text, isError) {
      const el = document.getElementById('connection-status');
      el.className = 'status-pill' + (isError ? ' error' : '');
      el.querySelector('span').textContent = text;
    }

    // ─── Toasts ───────────────────────────────────────────────────────────────
    function showToast(type, title, body) {
      const c = document.getElementById('toast-container');
      const t = document.createElement('div');
      t.className = \`toast \${type === 'flashpoint' ? 'flashpoint-toast' : 'info-toast'}\`;
      t.innerHTML = \`<div class="toast-title">\${title}</div><div class="toast-body">\${body}</div>\`;
      c.appendChild(t);
      setTimeout(() => t.remove(), 5000);
    }

    function showFlashpointToast(fp) {
      const icons = { WICKET:'💥', SIX:'🚀', DRS_REVIEW:'📺', NO_BALL:'🎯', MILESTONE:'🏆', LAST_BALL:'⏱' };
      const icon = icons[fp.flashpointType] || '🔥';
      showToast('flashpoint',
        \`\${icon} \${fp.flashpointType?.replace('_',' ')} DETECTED\`,
        fp.wittyCritique || fp.commentary?.slice(0,80) || ''
      );
    }

    // ─── Gallery ─────────────────────────────────────────────────────────────
    let galleryCardCount = 0;

    const TYPE_ICONS = { WICKET:'💥', SIX:'🚀', DRS_REVIEW:'📺', NO_BALL:'🎯', MILESTONE:'🏆', LAST_BALL:'⏱' };

    function addGalleryCard(card, isNew = false) {
      const grid  = document.getElementById('gallery-grid');
      const empty = document.getElementById('gallery-empty');
      if (empty) empty.remove();

      galleryCardCount++;
      document.getElementById('gallery-meta').textContent =
        \`\${galleryCardCount} card\${galleryCardCount !== 1 ? 's' : ''} · Gemini Function Calling · canvas PNG\`;

      const url       = card.url || card.publicUrl;
      const type      = card.flashpointType || 'EVENT';
      const headline  = card.headline || type;
      const critique  = card.wittyCritique || '';
      const icon      = TYPE_ICONS[type] || '🔥';
      const cacheBust = \`?t=\${Date.now()}\`;

      const el = document.createElement('div');
      el.className = 'gallery-card';
      el.innerHTML = \`
        \${isNew ? '<div class="gallery-card-new">NEW</div>' : ''}
        <div class="gallery-card-badge">\${icon} \${type.replace('_', ' ')}</div>
        <img src="\${url}\${cacheBust}"
             alt="\${headline}"
             loading="lazy"
             onerror="this.src='/live-banter/placeholder.png'" />
        <div class="gallery-card-overlay">
          <div class="gallery-card-headline">\${headline}</div>
          \${critique ? \`<div class="gallery-card-critique">"\${critique.slice(0,80)}\${critique.length>80?'…':''}"</div>\` : ''}
        </div>
      \`;
      el.addEventListener('click', () => openLightbox(url + cacheBust, headline));
      grid.insertBefore(el, grid.firstChild);
    }

    async function loadGallery() {
      try {
        const r = await fetch('/gallery');
        const d = await r.json();
        if (d.cards?.length > 0) {
          assetCount = d.totalCards;
          updateStats();
          // Render newest-first (already sorted by server)
          d.cards.slice(0, 12).reverse().forEach(card => addGalleryCard(card, false));
        }
      } catch {}
    }

    function openLightbox(url, alt) {
      const lb = document.getElementById('lightbox');
      document.getElementById('lb-img').src = url;
      document.getElementById('lb-img').alt = alt;
      lb.classList.add('open');
    }

    function closeLightbox() {
      document.getElementById('lightbox').classList.remove('open');
      document.getElementById('lb-img').src = '';
    }

    // Close lightbox on Escape
    document.addEventListener('keydown', e => { if (e.key === 'Escape') closeLightbox(); });

    // ─── Init ──────────────────────────────────────────────────────────────────
    window.addEventListener('load', () => {
      setTimeout(loadHistory, 500);
      setTimeout(loadGallery, 800);  // load existing banter cards from gallery.json
    });
  </script>
</body>
</html>`;

module.exports = app;
