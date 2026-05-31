/**
 * geminiAgent.js
 * ─────────────────────────────────────────────────────────────────────────────
 * Gemini 1.5 Flash reasoning loop — two-phase autonomous agent.
 *
 * PHASE 1 — analyzeCommentary():
 *   Sends each commentary delivery to Gemini with a structured JSON schema.
 *   Returns { isFlashpoint, flashpointType, emotionScore, reasoning, wittyCritique }.
 *
 * PHASE 2 — invokeBanterCardTool()  [Function Calling]:
 *   When a flashpoint is detected, a SECOND Gemini model instance is activated
 *   with the `generate_banter_card` FunctionDeclaration registered as a tool.
 *   FunctionCallingMode.ANY forces Gemini to explicitly call the tool with its
 *   own creative parameters (headline, accentHex, etc.).
 *   The functionCall response is captured, the local canvas tool is executed,
 *   and the tool result is sent back as a functionResponse for Gemini's
 *   final acknowledgement.
 * ─────────────────────────────────────────────────────────────────────────────
 */

'use strict';

require('dotenv').config();
const { GoogleGenerativeAI, SchemaType, FunctionCallingMode } = require('@google/generative-ai');
const { GEMINI_TOOL_DECLARATION, executeBanterCard } = require('./banterCardTool');

// ─── Config ──────────────────────────────────────────────────────────────────

const MODEL_NAME  = process.env.GEMINI_MODEL        || 'gemini-1.5-flash';
const API_KEY     = process.env.GEMINI_API_KEY;
const THRESHOLD   = parseFloat(process.env.FLASHPOINT_THRESHOLD || '7.0');

if (!API_KEY || API_KEY === 'your_gemini_api_key_here') {
  console.error('[GeminiAgent] ⚠  GEMINI_API_KEY is not set. Edit your .env file!');
}

// ─── Client ──────────────────────────────────────────────────────────────────

const genAI = new GoogleGenerativeAI(API_KEY || '');

// ─── System Prompt ───────────────────────────────────────────────────────────

const SYSTEM_INSTRUCTION = `
You are CRICAI — an elite cricket analyst AI with encyclopaedic knowledge of the game, 
a dry sense of humour, and an uncanny ability to detect high-emotion moments from commentary text.

Your sole job is to evaluate a single delivery of live cricket commentary and determine
whether it represents a HIGH-EMOTION FLASHPOINT event.

FLASHPOINT criteria (any one triggers a YES):
  - A WICKET falls (bowled, caught, LBW, run out, stumped)
  - A SIX is hit
  - A DRS review is triggered or overturned
  - A NO-BALL is called, especially with a free-hit following
  - A MILESTONE is reached (50, 100, hat-trick ball)
  - A LAST-BALL thriller moment is described

NORMAL events (these are NOT flashpoints):
  - Dot balls, singles, twos, threes
  - Field changes or generic bowling changes
  - Routine boundaries (FOUR off a drive) that lack exceptional context
  - Standard end-of-over summaries

IMPORTANT: A FOUR alone is NOT a flashpoint unless described with exceptional emotion. 
A SIX always is. Use contextual clues in the commentary text.

You must respond with ONLY a JSON object — no markdown, no explanation outside the JSON.
`.trim();

// ─── Response Schema ─────────────────────────────────────────────────────────

const RESPONSE_SCHEMA = {
  type: SchemaType.OBJECT,
  properties: {
    isFlashpoint: {
      type: SchemaType.BOOLEAN,
      description: 'True if this delivery qualifies as a high-emotion flashpoint.',
    },
    flashpointType: {
      type: SchemaType.STRING,
      enum: ['WICKET', 'SIX', 'DRS_REVIEW', 'NO_BALL', 'MILESTONE', 'LAST_BALL', 'NONE'],
      description: 'Category of the flashpoint. NONE if isFlashpoint is false.',
    },
    emotionScore: {
      type: SchemaType.NUMBER,
      description: 'Emotion intensity score from 0.0 (completely dull) to 10.0 (all-time classic moment).',
    },
    reasoning: {
      type: SchemaType.STRING,
      description: 'One or two sentences explaining your classification decision.',
    },
    wittyCritique: {
      type: SchemaType.STRING,
      description: 'A short, sharp, witty commentary line (max 40 words). Leave empty string if not a flashpoint.',
    },
    keyWords: {
      type: SchemaType.ARRAY,
      items: { type: SchemaType.STRING },
      description: 'Up to 5 key words/phrases from the commentary that influenced your decision.',
    },
  },
  required: ['isFlashpoint', 'flashpointType', 'emotionScore', 'reasoning', 'wittyCritique', 'keyWords'],
};

// ─── Agent State ─────────────────────────────────────────────────────────────

let _model        = null;   // Phase 1: JSON schema analysis model
let _toolModel    = null;   // Phase 2: Function calling model
let _analysisCount = 0;
 let _banterCardCount = 0;
let _lastError    = null;
let _lastCallAt   = null;

/** Phase 1 model — structured JSON output */
function _getModel() {
  if (!_model) {
    _model = genAI.getGenerativeModel({
      model: MODEL_NAME,
      systemInstruction: SYSTEM_INSTRUCTION,
      generationConfig: {
        responseMimeType: 'application/json',
        responseSchema: RESPONSE_SCHEMA,
        temperature: 0.7,
        topP: 0.9,
        maxOutputTokens: 512,
      },
    });
  }
  return _model;
}

/** Phase 2 model — Function Calling with generate_banter_card tool */
function _getToolModel() {
  if (!_toolModel) {
    _toolModel = genAI.getGenerativeModel({
      model: MODEL_NAME,
      tools: [{ functionDeclarations: [GEMINI_TOOL_DECLARATION] }],
      toolConfig: {
        functionCallingConfig: {
          mode: FunctionCallingMode.ANY,  // Force Gemini to always call the tool
          allowedFunctionNames: ['generate_banter_card'],
        },
      },
    });
  }
  return _toolModel;
}

// ─── Main Analysis Function ───────────────────────────────────────────────────

/**
 * Analyse a single commentary delivery using the Gemini 1.5 Flash reasoning loop.
 *
 * @param {object} delivery - Commentary delivery object from commentaryFeed.js
 * @returns {Promise<object>} - Full analysis result with agent fields merged in
 */
async function analyzeCommentary(delivery) {
  const model = _getModel();
  _lastCallAt = new Date().toISOString();

  const prompt = `
MATCH ID: ${delivery.matchId}
DELIVERY: Over ${delivery.over}, Ball ${delivery.ball} (Delivery #${delivery.deliveryNumber})
TIMESTAMP: ${delivery.timestamp}

LIVE COMMENTARY:
"${delivery.commentary}"

Analyze this delivery and return your JSON assessment.
`.trim();

  try {
    const result = await model.generateContent(prompt);
    const raw = result.response.text();

    let parsed;
    try {
      parsed = JSON.parse(raw);
    } catch (parseErr) {
      // Gemini returned something unexpected — extract JSON defensively
      const match = raw.match(/\{[\s\S]*\}/);
      parsed = match ? JSON.parse(match[0]) : null;
      if (!parsed) throw new Error(`Failed to parse Gemini response: ${raw.slice(0, 200)}`);
    }

    _analysisCount++;
    _lastError = null;

    // Enforce threshold — override isFlashpoint if emotionScore clearly below threshold
    // (belt-and-suspenders beyond the model's own reasoning)
    if (parsed.emotionScore < THRESHOLD && parsed.isFlashpoint) {
      parsed.isFlashpoint = false;
      parsed.flashpointType = 'NONE';
      parsed._thresholdOverridden = true;
    }

    return {
      ...parsed,
      delivery,
      model: MODEL_NAME,
      analysisNumber: _analysisCount,
      analyzedAt: _lastCallAt,
      thresholdApplied: THRESHOLD,
    };

  } catch (err) {
    _lastError = { message: err.message, at: new Date().toISOString() };
    console.error('[GeminiAgent] Analysis error:', err.message);

    // Return a safe fallback so the poller doesn't crash
    return {
      isFlashpoint: false,
      flashpointType: 'NONE',
      emotionScore: 0,
      reasoning: 'Agent error — could not analyse delivery.',
      wittyCritique: '',
      keyWords: [],
      delivery,
      model: MODEL_NAME,
      analysisNumber: _analysisCount,
      analyzedAt: _lastCallAt,
      error: err.message,
    };
  }
}

/**
 * PHASE 2 — Invoke the Banter Card tool via Gemini Function Calling.
 *
 * This function sends the flashpoint analysis back to a second Gemini model
 * instance that has the `generate_banter_card` FunctionDeclaration registered.
 * With FunctionCallingMode.ANY, Gemini is forced to respond with a functionCall
 * — it autonomously decides the creative parameters (headline, accentHex, etc.).
 *
 * The flow:
 *   1. Send enriched flashpoint context to Gemini with tool registered
 *   2. Gemini responds with functionCall { name, args }
 *   3. We execute the local canvas tool: executeBanterCard(args, analysisResult)
 *   4. Send functionResponse back to Gemini
 *   5. Gemini returns a natural-language acknowledgement
 *
 * @param {object} analysisResult - Full analysis from Phase 1
 * @returns {Promise<object>} - { toolArgs, toolResult, geminiConfirmation }
 */
async function invokeBanterCardTool(analysisResult) {
  const model = _getToolModel();

  const prompt = [
    `You are CRICAI, an autonomous cricket AI agent. A high-emotion FLASHPOINT was just detected.`,
    ``,
    `FLASHPOINT DETAILS:`,
    `  Type          : ${analysisResult.flashpointType}`,
    `  Emotion Score : ${analysisResult.emotionScore} / 10`,
    `  Commentary    : "${analysisResult.delivery.commentary}"`,
    `  Your Critique : "${analysisResult.wittyCritique}"`,
    `  Over          : ${analysisResult.delivery.over}.${analysisResult.delivery.ball}`,
    `  Match ID      : ${analysisResult.delivery.matchId}`,
    ``,
    `Your task: Call the generate_banter_card tool to create a premium visual card for this moment.`,
    `Be creative with the headline — make it punchy, dramatic, and memorable.`,
    `Choose an accent colour that matches the emotional tone of this flashpoint.`,
    `Use the exact wittyCritique above as the card's critique text.`,
  ].join('\n');

  let toolArgs = null;
  let toolResult = null;
  let geminiConfirmation = '';

  try {
    // ── Turn 1: Gemini decides to call generate_banter_card ────────────────
    const turn1 = await model.generateContent(prompt);
    const parts  = turn1.response.candidates?.[0]?.content?.parts || [];
    const fnCall = parts.find(p => p.functionCall);

    if (!fnCall?.functionCall) {
      console.warn('[GeminiAgent] Phase 2: No functionCall in response — skipping tool.');
      return { toolArgs: null, toolResult: null, geminiConfirmation: 'No function call received.' };
    }

    toolArgs = fnCall.functionCall.args;
    console.log(`[GeminiAgent] 🔧 Function call received: generate_banter_card`);
    console.log(`[GeminiAgent]    Headline : "${toolArgs.headline}"`);
    console.log(`[GeminiAgent]    Type     : ${toolArgs.flashpointType}`);
    console.log(`[GeminiAgent]    Score    : ${toolArgs.emotionScore}`);
    if (toolArgs.accentHex) console.log(`[GeminiAgent]    Accent   : ${toolArgs.accentHex}`);

    // ── Execute the local canvas tool ──────────────────────────────────────
    toolResult = executeBanterCard(toolArgs, analysisResult);
    console.log(`[GeminiAgent] ${toolResult.success ? '✅' : '❌'} Tool executed: ${toolResult.message || toolResult.error}`);
    _banterCardCount++;

    // ── Turn 2: Send functionResponse back to Gemini ───────────────────────
    const turn2 = await model.generateContent({
      contents: [
        { role: 'user',  parts: [{ text: prompt }] },
        { role: 'model', parts },
        {
          role: 'user',
          parts: [{
            functionResponse: {
              name:     'generate_banter_card',
              response: toolResult,
            },
          }],
        },
      ],
    });

    geminiConfirmation = turn2.response.text?.() || '';
    if (geminiConfirmation) {
      console.log(`[GeminiAgent] 💬 Gemini: "${geminiConfirmation.slice(0, 100)}"`);
    }

  } catch (err) {
    console.error('[GeminiAgent] Phase 2 Function Calling error:', err.message);
    _lastError = { message: err.message, at: new Date().toISOString(), phase: 2 };
    // Still try to execute tool if we have args
    if (toolArgs && !toolResult) {
      try { toolResult = executeBanterCard(toolArgs, analysisResult); } catch {}
    }
  }

  return { toolArgs, toolResult, geminiConfirmation };
}

/**
 * Returns current agent diagnostics.
 */
function getAgentStats() {
  return {
    model: MODEL_NAME,
    threshold: THRESHOLD,
    totalAnalyses: _analysisCount,
    totalBanterCards: _banterCardCount,
    lastCallAt: _lastCallAt,
    lastError: _lastError,
    apiKeyConfigured: !!API_KEY && API_KEY !== 'your_gemini_api_key_here',
    functionCallingEnabled: true,
    registeredTools: ['generate_banter_card'],
  };
}

module.exports = { analyzeCommentary, invokeBanterCardTool, getAgentStats };
