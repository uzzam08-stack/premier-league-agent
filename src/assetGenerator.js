/**
 * assetGenerator.js
 * ─────────────────────────────────────────────────────────────────────────────
 * Local asset generation tool.
 *
 * When the AI agent detects a flashpoint, this module is called as the terminal
 * step in the multi-step workflow. It writes two local files per event:
 *
 *   1. {assetDir}/{timestamp}_{type}.json  — Full structured payload
 *   2. {assetDir}/{timestamp}_{type}.txt   — Human-readable match card
 *
 * Also maintains an in-memory index for the /flashpoints API endpoint.
 * ─────────────────────────────────────────────────────────────────────────────
 */

'use strict';

const path = require('path');
const fs   = require('fs');
const { v4: uuidv4 } = require('uuid');

// ─── Config ──────────────────────────────────────────────────────────────────

const ASSET_DIR = path.resolve(process.cwd(), 'assets', 'flashpoints');
const LOG_DIR   = path.resolve(process.cwd(), 'logs');

// Ensure directories exist at module load time
[ASSET_DIR, LOG_DIR].forEach(dir => {
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
});

// ─── In-memory index ─────────────────────────────────────────────────────────

const _assetIndex = [];

// ─── Helpers ─────────────────────────────────────────────────────────────────

function _safeFilename(str) {
  return str.replace(/[^a-zA-Z0-9_\-]/g, '_').toUpperCase();
}

function _formatCard(payload) {
  const stars = '★'.repeat(Math.round(payload.analysis.emotionScore));
  const empty = '☆'.repeat(10 - Math.round(payload.analysis.emotionScore));
  return `
╔══════════════════════════════════════════════════════════════════╗
║              🏏  CRICAI FLASHPOINT MATCH CARD  🏏               ║
╚══════════════════════════════════════════════════════════════════╝

  ASSET ID       : ${payload.assetId}
  MATCH ID       : ${payload.matchContext.matchId}
  DELIVERY       : Over ${payload.matchContext.over}.${payload.matchContext.ball}  (#${payload.matchContext.deliveryNumber})
  DETECTED AT    : ${payload.detectedAt}

  ┌─────────────────────────────────────────────────────────────┐
  │ 🎙  LIVE COMMENTARY                                          │
  │                                                             │
  │  "${payload.matchContext.commentary}"
  └─────────────────────────────────────────────────────────────┘

  FLASHPOINT TYPE : ${payload.analysis.flashpointType}
  EMOTION SCORE  : ${payload.analysis.emotionScore.toFixed(1)} / 10   ${stars}${empty}

  AI REASONING:
  ${payload.analysis.reasoning}

  ┌─────────────────────────────────────────────────────────────┐
  │ 💬  CRICAI WITTY CRITIQUE                                    │
  │                                                             │
  │  "${payload.analysis.wittyCritique}"
  └─────────────────────────────────────────────────────────────┘

  KEY SIGNALS    : ${payload.analysis.keyWords.join(' | ')}
  MODEL          : ${payload.analysis.model}
  GROUND TRUTH   : ${payload.matchContext.groundTruth}

  ASSETS WRITTEN:
    JSON → ${payload.files.json}
    TEXT → ${payload.files.txt}

══════════════════════════════════════════════════════════════════
`.trim();
}

// ─── Main Export ─────────────────────────────────────────────────────────────

/**
 * Generates local asset files for a detected flashpoint.
 *
 * @param {object} enrichedPayload - The enriched payload from flashpointWorkflow.js
 * @returns {object} - Asset metadata (assetId, paths, card text)
 */
function generateAsset(enrichedPayload) {
  const assetId   = uuidv4();
  const ts        = new Date().toISOString().replace(/[:.]/g, '-');
  const typePart  = _safeFilename(enrichedPayload.flashpointType || 'EVENT');
  const basename  = `${ts}_${typePart}`;

  const jsonPath  = path.join(ASSET_DIR, `${basename}.json`);
  const txtPath   = path.join(ASSET_DIR, `${basename}.txt`);

  // Assemble final payload
  const finalPayload = {
    assetId,
    schemaVersion: '1.0',
    detectedAt: new Date().toISOString(),
    matchContext: {
      matchId:        enrichedPayload.delivery.matchId,
      deliveryNumber: enrichedPayload.delivery.deliveryNumber,
      over:           enrichedPayload.delivery.over,
      ball:           enrichedPayload.delivery.ball,
      commentary:     enrichedPayload.delivery.commentary,
      groundTruth:    enrichedPayload.delivery.groundTruth,
      timestamp:      enrichedPayload.delivery.timestamp,
    },
    analysis: {
      isFlashpoint:   enrichedPayload.isFlashpoint,
      flashpointType: enrichedPayload.flashpointType,
      emotionScore:   enrichedPayload.emotionScore,
      reasoning:      enrichedPayload.reasoning,
      wittyCritique:  enrichedPayload.wittyCritique,
      keyWords:       enrichedPayload.keyWords,
      model:          enrichedPayload.model,
      analysisNumber: enrichedPayload.analysisNumber,
      analyzedAt:     enrichedPayload.analyzedAt,
      thresholdApplied: enrichedPayload.thresholdApplied,
    },
    workflowSteps: enrichedPayload.workflowSteps || [],
    files: {
      json: jsonPath,
      txt:  txtPath,
    },
  };

  // Write JSON asset
  fs.writeFileSync(jsonPath, JSON.stringify(finalPayload, null, 2), 'utf8');

  // Write human-readable card
  const card = _formatCard(finalPayload);
  fs.writeFileSync(txtPath, card, 'utf8');

  // Append to agent log
  const logEntry = JSON.stringify({
    level: 'FLASHPOINT',
    assetId,
    type: enrichedPayload.flashpointType,
    score: enrichedPayload.emotionScore,
    commentary: enrichedPayload.delivery.commentary.slice(0, 80),
    wittyCritique: enrichedPayload.wittyCritique,
    at: finalPayload.detectedAt,
  }) + '\n';
  fs.appendFileSync(path.join(LOG_DIR, 'agent.log'), logEntry, 'utf8');

  // Update index
  const indexEntry = {
    assetId,
    flashpointType: enrichedPayload.flashpointType,
    emotionScore:   enrichedPayload.emotionScore,
    wittyCritique:  enrichedPayload.wittyCritique,
    commentary:     enrichedPayload.delivery.commentary,
    detectedAt:     finalPayload.detectedAt,
    files:          { json: jsonPath, txt: txtPath },
  };
  _assetIndex.unshift(indexEntry); // newest first

  console.log(`[AssetGenerator] ✅ Asset written → ${basename}.json`);
  console.log(`[AssetGenerator] 💬 Critique: "${enrichedPayload.wittyCritique}"`);

  return {
    assetId,
    jsonPath,
    txtPath,
    card,
    indexEntry,
  };
}

/**
 * Returns the in-memory asset index (all flashpoints this session).
 */
function getAssetIndex() {
  return _assetIndex;
}

/**
 * Returns total count of assets generated.
 */
function getAssetCount() {
  return _assetIndex.length;
}

module.exports = { generateAsset, getAssetIndex, getAssetCount };
