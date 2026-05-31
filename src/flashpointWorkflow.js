/**
 * flashpointWorkflow.js
 * ─────────────────────────────────────────────────────────────────────────────
 * Multi-step flashpoint workflow orchestrator — 5-step pipeline.
 *
 * When the Gemini agent classifies a delivery as a flashpoint:
 *
 *   Step 1 → Enrich payload with match metadata & context window
 *   Step 2 → Format canonical FlashpointEvent object
 *   Step 3 → Generate JSON asset + ASCII match card (assetGenerator)
 *   Step 4 → Invoke Banter Card tool via Gemini Function Calling
 *              (Gemini autonomously calls generate_banter_card → canvas PNG)
 *   Step 5 → Emit SSE events (flashpoint + gallery-updated) to all clients
 *
 * Each step is timed and resilient — failure in step N does not block N+1.
 * ─────────────────────────────────────────────────────────────────────────────
 */

'use strict';

const { generateAsset }        = require('./assetGenerator');
const { invokeBanterCardTool } = require('./geminiAgent');

// ─── SSE Emitter (injected by server.js at startup) ──────────────────────────

let _sseEmitter = null;

/**
 * Must be called once by server.js before any polls run.
 * @param {Function} emitterFn - (eventName: string, data: object) => void
 */
function setSseEmitter(emitterFn) {
  _sseEmitter = emitterFn;
}

// ─── History ─────────────────────────────────────────────────────────────────

const _workflowHistory = [];  // All executions this session

// ─── Workflow Steps ───────────────────────────────────────────────────────────

/**
 * STEP 1: Enrich the raw analysis result with additional match context.
 */
function _step1_enrich(analysisResult) {
  const step = { step: 1, name: 'ENRICH_PAYLOAD', startedAt: new Date().toISOString() };

  const enriched = {
    ...analysisResult,
    workflowId: `WF-${Date.now()}-${Math.random().toString(36).slice(2, 7).toUpperCase()}`,
    workflowStartedAt: step.startedAt,
    matchContext: {
      matchId:        analysisResult.delivery.matchId,
      deliveryNumber: analysisResult.delivery.deliveryNumber,
      over:           analysisResult.delivery.over,
      ball:           analysisResult.delivery.ball,
      timestamp:      analysisResult.delivery.timestamp,
    },
    // Rolling context window: last 3 deliveries from delivery number
    contextWindow: {
      currentDelivery: analysisResult.delivery.deliveryNumber,
      note: 'High-intensity moment identified within an ongoing match sequence.',
    },
  };

  step.completedAt = new Date().toISOString();
  step.status = 'SUCCESS';
  step.output = `Payload enriched for delivery #${enriched.delivery.deliveryNumber}`;
  return { enriched, step };
}

/**
 * STEP 2: Format a canonical, versioned FlashpointEvent payload.
 */
function _step2_format(enriched) {
  const step = { step: 2, name: 'FORMAT_PAYLOAD', startedAt: new Date().toISOString() };

  const event = {
    // Identity
    workflowId:    enriched.workflowId,
    schemaVersion: '1.0',
    eventType:     'FLASHPOINT_DETECTED',

    // Classification
    flashpointType: enriched.flashpointType,
    emotionScore:   enriched.emotionScore,
    isFlashpoint:   true,

    // Content
    commentary:    enriched.delivery.commentary,
    wittyCritique: enriched.wittyCritique,
    reasoning:     enriched.reasoning,
    keyWords:      enriched.keyWords,

    // Context
    matchContext:   enriched.matchContext,
    detectedAt:     enriched.delivery.timestamp,
    processedAt:    step.startedAt,

    // AI metadata
    model:          enriched.model,
    analysisNumber: enriched.analysisNumber,
    thresholdApplied: enriched.thresholdApplied,
  };

  step.completedAt = new Date().toISOString();
  step.status = 'SUCCESS';
  step.output = `FlashpointEvent formatted — type=${event.flashpointType}, score=${event.emotionScore}`;
  return { event, step };
}

/**
 * STEP 3: Call the local asset generation tool.
 */
function _step3_generateAsset(enriched, event) {
  const step = { step: 3, name: 'GENERATE_ASSET', startedAt: new Date().toISOString() };
  let assetResult;

  try {
    const payloadForAsset = {
      ...enriched,
      workflowSteps: [],  // steps added retrospectively
    };
    assetResult = generateAsset(payloadForAsset);
    step.status = 'SUCCESS';
    step.output = `Assets written: ${assetResult.assetId}`;
    step.assetId = assetResult.assetId;
  } catch (err) {
    step.status = 'ERROR';
    step.error = err.message;
    assetResult = null;
    console.error('[Workflow] Step 3 asset generation failed:', err.message);
  }

  step.completedAt = new Date().toISOString();
  return { assetResult, step };
}

/**
 * STEP 4: Invoke Banter Card generation via Gemini Function Calling.
 * Gemini autonomously decides the creative parameters and calls the canvas tool.
 */
async function _step4_banterCard(analysisResult) {
  const step = { step: 4, name: 'GEMINI_FUNCTION_CALL_BANTER_CARD', startedAt: new Date().toISOString() };

  let banterResult = { toolArgs: null, toolResult: null };
  try {
    console.log('[Workflow] 🎨 Invoking Gemini Function Calling → generate_banter_card...');
    banterResult = await invokeBanterCardTool(analysisResult);

    if (banterResult.toolResult?.success) {
      step.status = 'SUCCESS';
      step.output = `Banter Card generated → ${banterResult.toolResult.filename}`;
      step.banterCardUrl  = banterResult.toolResult.publicUrl;
      step.banterCardId   = banterResult.toolResult.cardId;
      step.geminiHeadline = banterResult.toolArgs?.headline;
    } else {
      step.status = 'PARTIAL';
      step.output = banterResult.toolResult?.error || 'Tool returned no result';
    }
  } catch (err) {
    step.status = 'ERROR';
    step.error  = err.message;
    console.error('[Workflow] Step 4 banter card failed:', err.message);
  }

  step.completedAt = new Date().toISOString();
  return { banterResult, step };
}

/**
 * STEP 5: Emit SSE events to all connected browser clients.
 * Fires two events: 'flashpoint' and 'gallery-updated'.
 */
function _step5_emitSse(event, assetResult, banterResult) {
  const step = { step: 5, name: 'EMIT_SSE', startedAt: new Date().toISOString() };

  try {
    if (_sseEmitter) {
      // Event 1: Flashpoint event (existing)
      const ssePayload = {
        ...event,
        assetId: assetResult?.assetId || null,
        card:    assetResult?.card    || null,
        banterCard: banterResult?.toolResult?.success ? {
          url:      banterResult.toolResult.publicUrl,
          cardId:   banterResult.toolResult.cardId,
          filename: banterResult.toolResult.filename,
          headline: banterResult.toolArgs?.headline,
        } : null,
      };
      _sseEmitter('flashpoint', ssePayload);

      // Event 2: Gallery updated — triggers dashboard to re-fetch gallery.json
      if (banterResult?.toolResult?.success) {
        _sseEmitter('gallery-updated', {
          cardId:        banterResult.toolResult.cardId,
          url:           banterResult.toolResult.publicUrl,
          filename:      banterResult.toolResult.filename,
          flashpointType: event.flashpointType,
          emotionScore:  event.emotionScore,
          headline:      banterResult.toolArgs?.headline,
          wittyCritique: event.wittyCritique,
          updatedAt:     new Date().toISOString(),
        });
      }

      step.status = 'SUCCESS';
      step.output = `SSE events emitted (flashpoint + gallery-updated)`;
    } else {
      step.status = 'SKIPPED';
      step.output = 'No SSE emitter registered';
    }
  } catch (err) {
    step.status = 'ERROR';
    step.error  = err.message;
    console.error('[Workflow] Step 5 SSE emit failed:', err.message);
  }

  step.completedAt = new Date().toISOString();
  return step;
}

// ─── Main Orchestrator ────────────────────────────────────────────────────────

/**
 * Execute the full 4-step flashpoint workflow.
 *
 * @param {object} analysisResult - Output from geminiAgent.analyzeCommentary()
 * @returns {object} - Full workflow result with step audit trail
 */
async function executeFlashpointWorkflow(analysisResult) {
  console.log('\n[Workflow] 🚨 FLASHPOINT DETECTED — launching 5-step workflow...');
  console.log(`[Workflow]    Type: ${analysisResult.flashpointType} | Score: ${analysisResult.emotionScore}`);
  console.log(`[Workflow]    Commentary: "${analysisResult.delivery.commentary.slice(0, 80)}..."`);

  const steps = [];

  // ── Step 1 ──────────────────────────────────────────────────────────────
  const { enriched, step: s1 } = _step1_enrich(analysisResult);
  steps.push(s1);
  console.log(`[Workflow] ✓ Step 1 — ${s1.output}`);

  // ── Step 2 ──────────────────────────────────────────────────────────────
  const { event, step: s2 } = _step2_format(enriched);
  steps.push(s2);
  console.log(`[Workflow] ✓ Step 2 — ${s2.output}`);

  // ── Step 3 ──────────────────────────────────────────────────────────────
  const { assetResult, step: s3 } = _step3_generateAsset(enriched, event);
  steps.push(s3);
  console.log(`[Workflow] ${s3.status === 'SUCCESS' ? '✓' : '✗'} Step 3 — ${s3.output || s3.error}`);

  // ── Step 4: Gemini Function Calling → Banter Card ────────────────────────
  const { banterResult, step: s4 } = await _step4_banterCard(analysisResult);
  steps.push(s4);
  console.log(`[Workflow] ${s4.status === 'SUCCESS' ? '✓' : '~'} Step 4 — ${s4.output || s4.error}`);

  // ── Step 5: SSE Emit ─────────────────────────────────────────────────────
  const s5 = _step5_emitSse(event, assetResult, banterResult);
  steps.push(s5);
  console.log(`[Workflow] ✓ Step 5 — ${s5.output || s5.status}`);

  const workflowResult = {
    workflowId:     enriched.workflowId,
    completedAt:    new Date().toISOString(),
    flashpointType: analysisResult.flashpointType,
    emotionScore:   analysisResult.emotionScore,
    wittyCritique:  analysisResult.wittyCritique,
    assetId:        assetResult?.assetId || null,
    banterCard:     banterResult?.toolResult?.success ? {
      cardId:   banterResult.toolResult.cardId,
      url:      banterResult.toolResult.publicUrl,
      headline: banterResult.toolArgs?.headline,
    } : null,
    steps,
    success: steps.every(s => s.status !== 'ERROR'),
  };

  _workflowHistory.unshift(workflowResult);
  console.log(`[Workflow] ✅ 5-step workflow complete — ${workflowResult.workflowId}\n`);

  return workflowResult;
}

/**
 * Returns full workflow history for this session.
 */
function getWorkflowHistory() {
  return _workflowHistory;
}

module.exports = { executeFlashpointWorkflow, setSseEmitter, getWorkflowHistory };
