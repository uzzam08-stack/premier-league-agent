/**
 * poller.js
 * ─────────────────────────────────────────────────────────────────────────────
 * Autonomous background polling engine.
 *
 * Runs a setInterval every POLL_INTERVAL_MS (default 30s).
 * Each tick:
 *   1. Fetches the next commentary line from the dynamic feed
 *   2. Passes it through the Gemini 1.5 Flash agent loop
 *   3. If flashpoint → executes multi-step workflow
 *   4. Records all analysis results in history
 *
 * Features:
 *   • Exponential backoff on Gemini API rate limit errors (429)
 *   • Manual trigger via triggerManualPoll()
 *   • Graceful start/stop
 *   • Full stats & history exposed for the REST API
 * ─────────────────────────────────────────────────────────────────────────────
 */

'use strict';

require('dotenv').config();

const { getNextCommentary, getFeedStats } = require('./commentaryFeed');
const { analyzeCommentary, getAgentStats }  = require('./geminiAgent');
const { executeFlashpointWorkflow }         = require('./flashpointWorkflow');

// ─── Config ──────────────────────────────────────────────────────────────────

const POLL_INTERVAL_MS  = parseInt(process.env.POLL_INTERVAL_MS || '30000', 10);
const BACKOFF_BASE_MS   = 5000;
const MAX_BACKOFF_MS    = 120000;

// ─── State ───────────────────────────────────────────────────────────────────

const _state = {
  running:        false,
  intervalHandle: null,
  pollCount:      0,
  flashpointCount: 0,
  errorCount:     0,
  lastPollAt:     null,
  lastFlashpointAt: null,
  lastError:      null,
  startedAt:      null,
  backoffLevel:   0,   // 0 = no backoff
};

const _analysisHistory = [];  // Rolling window — all deliveries analysed

// ─── Core Poll Tick ──────────────────────────────────────────────────────────

async function _tick() {
  _state.pollCount++;
  _state.lastPollAt = new Date().toISOString();

  console.log(`\n${'─'.repeat(70)}`);
  console.log(`[Poller] 🔔 Poll #${_state.pollCount} | ${_state.lastPollAt}`);
  console.log(`${'─'.repeat(70)}`);

  // ── 1. Fetch next commentary ───────────────────────────────────────────
  let delivery;
  try {
    delivery = getNextCommentary();
    console.log(`[Poller] 🎙  Over ${delivery.over}.${delivery.ball}: "${delivery.commentary.slice(0, 70)}..."`);
  } catch (feedErr) {
    console.error('[Poller] Feed error:', feedErr.message);
    _state.errorCount++;
    _state.lastError = feedErr.message;
    return;
  }

  // ── 2. Gemini agent analysis ───────────────────────────────────────────
  let analysis;
  try {
    console.log('[Poller] 🤖 Sending to Gemini 1.5 Flash agent...');
    analysis = await analyzeCommentary(delivery);

    // Rate limit backoff reset
    if (_state.backoffLevel > 0) {
      console.log('[Poller] ✅ Backoff cleared — API responding normally.');
      _state.backoffLevel = 0;
    }

  } catch (apiErr) {
    _state.errorCount++;
    _state.lastError = apiErr.message;

    const isRateLimit = apiErr.message?.includes('429') || apiErr.message?.includes('quota');
    if (isRateLimit) {
      _state.backoffLevel = Math.min(_state.backoffLevel + 1, 5);
      const backoffMs = Math.min(BACKOFF_BASE_MS * Math.pow(2, _state.backoffLevel), MAX_BACKOFF_MS);
      console.error(`[Poller] 🔴 Rate limit hit — backing off ${backoffMs / 1000}s (level ${_state.backoffLevel})`);
      clearInterval(_state.intervalHandle);
      setTimeout(() => {
        if (_state.running) {
          _state.intervalHandle = setInterval(_tick, POLL_INTERVAL_MS);
        }
      }, backoffMs);
    } else {
      console.error('[Poller] API error:', apiErr.message);
    }
    return;
  }

  // ── 3. Log result ────────────────────────────────────────────────────
  const logLine = analysis.isFlashpoint
    ? `[Poller] 🚨 FLASHPOINT! Type=${analysis.flashpointType} Score=${analysis.emotionScore}`
    : `[Poller] ✓  Normal delivery — score=${analysis.emotionScore.toFixed(1)} type=${analysis.flashpointType}`;
  console.log(logLine);

  if (analysis.reasoning) {
    console.log(`[Poller]    Reasoning: ${analysis.reasoning}`);
  }

  // ── 4. Save to history ───────────────────────────────────────────────
  const historyEntry = {
    pollNumber:     _state.pollCount,
    delivery,
    analysis: {
      isFlashpoint:   analysis.isFlashpoint,
      flashpointType: analysis.flashpointType,
      emotionScore:   analysis.emotionScore,
      reasoning:      analysis.reasoning,
      wittyCritique:  analysis.wittyCritique,
      keyWords:       analysis.keyWords,
      error:          analysis.error || null,
    },
    analyzedAt: analysis.analyzedAt,
  };
  _analysisHistory.unshift(historyEntry);
  if (_analysisHistory.length > 200) _analysisHistory.pop(); // cap at 200

  // ── 5. Trigger flashpoint workflow if needed ─────────────────────────
  if (analysis.isFlashpoint) {
    _state.flashpointCount++;
    _state.lastFlashpointAt = new Date().toISOString();

    try {
      const workflowResult = await executeFlashpointWorkflow(analysis);
      historyEntry.workflowId = workflowResult.workflowId;
      historyEntry.assetId    = workflowResult.assetId;
    } catch (wfErr) {
      console.error('[Poller] Workflow error:', wfErr.message);
      _state.errorCount++;
    }
  }
}

// ─── Public API ──────────────────────────────────────────────────────────────

/**
 * Start the background polling engine.
 */
function start() {
  if (_state.running) {
    console.log('[Poller] Already running.');
    return;
  }
  _state.running   = true;
  _state.startedAt = new Date().toISOString();

  console.log(`\n${'═'.repeat(70)}`);
  console.log(`[Poller] 🚀 Background polling engine STARTED`);
  console.log(`[Poller]    Interval  : ${POLL_INTERVAL_MS / 1000}s`);
  console.log(`[Poller]    Model     : ${process.env.GEMINI_MODEL || 'gemini-1.5-flash'}`);
  console.log(`[Poller]    Threshold : ${process.env.FLASHPOINT_THRESHOLD || '7.0'}`);
  console.log(`${'═'.repeat(70)}\n`);

  // Fire once immediately, then on interval
  _tick();
  _state.intervalHandle = setInterval(_tick, POLL_INTERVAL_MS);
}

/**
 * Stop the background polling engine.
 */
function stop() {
  if (!_state.running) return;
  clearInterval(_state.intervalHandle);
  _state.running        = false;
  _state.intervalHandle = null;
  console.log('[Poller] 🛑 Polling engine stopped.');
}

/**
 * Manually trigger a single poll tick (for the /trigger-poll endpoint).
 */
async function triggerManualPoll() {
  console.log('[Poller] ⚡ Manual poll triggered.');
  await _tick();
}

/**
 * Returns current engine status for /status endpoint.
 */
function getStatus() {
  return {
    running:          _state.running,
    pollIntervalMs:   POLL_INTERVAL_MS,
    pollCount:        _state.pollCount,
    flashpointCount:  _state.flashpointCount,
    errorCount:       _state.errorCount,
    startedAt:        _state.startedAt,
    lastPollAt:       _state.lastPollAt,
    lastFlashpointAt: _state.lastFlashpointAt,
    lastError:        _state.lastError,
    backoffLevel:     _state.backoffLevel,
    feedStats:        getFeedStats(),
    agentStats:       getAgentStats(),
  };
}

/**
 * Returns the rolling analysis history (newest first).
 */
function getHistory() {
  return _analysisHistory;
}

module.exports = { start, stop, triggerManualPoll, getStatus, getHistory };
