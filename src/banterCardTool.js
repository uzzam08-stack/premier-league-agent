/**
 * banterCardTool.js
 * ─────────────────────────────────────────────────────────────────────────────
 * CRICAI Banter Card Image Generator — Local Tool for Gemini Function Calling.
 *
 * This module serves dual purposes:
 *
 *   1. GEMINI TOOL DECLARATION — exports a FunctionDeclaration schema that
 *      the Gemini agent uses to autonomously decide WHEN and HOW to invoke
 *      this tool via Function Calling.
 *
 *   2. LOCAL TOOL EXECUTOR — `executeBanterCard(args)` is the actual Node.js
 *      function that runs when Gemini emits a functionCall response. It:
 *        a) Draws a premium 1200×675 dark-themed Banter Card using @napi-rs/canvas
 *        b) Saves the PNG to ./public/live-banter/
 *        c) Atomically updates ./public/live-banter/gallery.json
 *
 * ─────────────────────────────────────────────────────────────────────────────
 */

'use strict';

const { createCanvas }  = require('@napi-rs/canvas');
const fs                = require('fs');
const path              = require('path');
const { v4: uuidv4 }   = require('uuid');

// ─── Directory Bootstrap ──────────────────────────────────────────────────────

const PUBLIC_DIR  = path.resolve(process.cwd(), 'public');
const BANTER_DIR  = path.join(PUBLIC_DIR, 'live-banter');
const GALLERY_FILE = path.join(BANTER_DIR, 'gallery.json');

[PUBLIC_DIR, BANTER_DIR].forEach(d => {
  if (!fs.existsSync(d)) fs.mkdirSync(d, { recursive: true });
});

if (!fs.existsSync(GALLERY_FILE)) {
  fs.writeFileSync(GALLERY_FILE, JSON.stringify({
    schemaVersion: '1.0',
    lastUpdated:   null,
    totalCards:    0,
    cards:         [],
  }, null, 2), 'utf8');
}

// ─── Gemini Function Declaration (tool schema) ───────────────────────────────
// This is exported and registered with the Gemini model so the agent can call
// it autonomously using Function Calling when it detects a flashpoint.

const GEMINI_TOOL_DECLARATION = {
  name: 'generate_banter_card',
  description: [
    'Generates a premium dark-themed visual Banter Card PNG image for a high-emotion cricket flashpoint.',
    'Call this tool ONLY when a genuine flashpoint has been detected (wicket, six, DRS, milestone, etc.).',
    'The tool saves the card to the public gallery and updates the live dashboard automatically.',
    'Provide a punchy headline, the witty one-liner, flashpoint type, emotion score, and accent colour.',
  ].join(' '),
  parameters: {
    type: 'OBJECT',
    properties: {
      headline: {
        type: 'STRING',
        description: 'Bold, punchy headline for the card — max 8 words, ALL CAPS style. Must be dramatic and attention-grabbing.',
      },
      subHeadline: {
        type: 'STRING',
        description: 'One-line sub-headline with key match context (e.g. "Over 13.4 • Match Decisive Moment"). Max 12 words.',
      },
      wittyCritique: {
        type: 'STRING',
        description: 'The witty one-liner critique text to feature prominently. Should be sarcastic, funny, or dramatic. Max 35 words.',
      },
      flashpointType: {
        type: 'STRING',
        enum: ['WICKET', 'SIX', 'DRS_REVIEW', 'NO_BALL', 'MILESTONE', 'LAST_BALL'],
        description: 'The category of the flashpoint. Controls the card accent colour and emoji.',
      },
      emotionScore: {
        type: 'NUMBER',
        description: 'Emotion intensity score from 0.0 to 10.0 as assessed in the analysis phase.',
      },
      accentHex: {
        type: 'STRING',
        description: 'Primary accent colour as a hex string (e.g. "#ff4d6d"). Must match the emotional tone — red for wickets, green for milestones, etc.',
      },
    },
    required: ['headline', 'wittyCritique', 'flashpointType', 'emotionScore'],
  },
};

// ─── Design Constants ─────────────────────────────────────────────────────────

const W = 1200;
const H = 675;

const TYPE_PALETTE = {
  WICKET:     { primary: '#ff4d6d', secondary: '#c9184a', glow: 'rgba(255,77,109,0.5)',   emoji: '💥', label: 'WICKET' },
  SIX:        { primary: '#a8ff3e', secondary: '#5fb200', glow: 'rgba(168,255,62,0.45)',  emoji: '🚀', label: 'SIX!' },
  DRS_REVIEW: { primary: '#a78bfa', secondary: '#6d28d9', glow: 'rgba(167,139,250,0.45)', emoji: '📺', label: 'DRS REVIEW' },
  NO_BALL:    { primary: '#ff9642', secondary: '#d45f00', glow: 'rgba(255,150,66,0.45)',  emoji: '🎯', label: 'NO BALL' },
  MILESTONE:  { primary: '#fbbf24', secondary: '#b45309', glow: 'rgba(251,191,36,0.45)',  emoji: '🏆', label: 'MILESTONE' },
  LAST_BALL:  { primary: '#38bdf8', secondary: '#0369a1', glow: 'rgba(56,189,248,0.45)',  emoji: '⏱',  label: 'LAST BALL' },
};

// ─── Canvas Drawing Helpers ───────────────────────────────────────────────────

/** Draw a rounded rectangle path (polyfill for environments without roundRect) */
function roundedRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + w - r, y);
  ctx.arcTo(x + w, y, x + w, y + r, r);
  ctx.lineTo(x + w, y + h - r);
  ctx.arcTo(x + w, y + h, x + w - r, y + h, r);
  ctx.lineTo(x + r, y + h);
  ctx.arcTo(x, y + h, x, y + h - r, r);
  ctx.lineTo(x, y + r);
  ctx.arcTo(x, y, x + r, y, r);
  ctx.closePath();
}

/** Wrap text and return line count */
function wrapText(ctx, text, x, y, maxWidth, lineHeight) {
  const words = text.split(' ');
  let line = '';
  const lines = [];
  for (const word of words) {
    const test = line + word + ' ';
    if (ctx.measureText(test).width > maxWidth && line !== '') {
      lines.push(line.trim());
      line = word + ' ';
    } else {
      line = test;
    }
  }
  if (line.trim()) lines.push(line.trim());
  lines.forEach((l, i) => ctx.fillText(l, x, y + i * lineHeight));
  return lines.length;
}

/** Draw scattered particle dots for texture */
function drawParticles(ctx, colors, seed) {
  const rng = (() => { let s = seed; return () => { s = (s * 1664525 + 1013904223) & 0xffffffff; return (s >>> 0) / 0xffffffff; }; })();
  ctx.save();
  for (let i = 0; i < 55; i++) {
    const px = rng() * W;
    const py = rng() * H;
    const ps = rng() * 2.5 + 0.5;
    const alpha = rng() * 0.18 + 0.04;
    ctx.globalAlpha = alpha;
    ctx.fillStyle = i % 3 === 0 ? colors.primary : 'rgba(255,255,255,0.8)';
    ctx.beginPath();
    ctx.arc(px, py, ps, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();
}

// ─── Card Renderer ────────────────────────────────────────────────────────────

/**
 * Renders the Banter Card and returns the canvas instance.
 * @param {object} p - Tool parameters from Gemini function call
 * @param {object} ctx_ - Optional extra context (over, ball, matchId, commentary)
 */
function renderBanterCard(p, ctx_) {
  const palette = TYPE_PALETTE[p.flashpointType] || TYPE_PALETTE.WICKET;
  const accentColor = p.accentHex || palette.primary;
  const score = Math.min(10, Math.max(0, p.emotionScore || 0));

  const canvas = createCanvas(W, H);
  const ctx = canvas.getContext('2d');

  // ── 1. Background gradient ────────────────────────────────────────────────
  const bg = ctx.createLinearGradient(0, 0, W * 0.6, H);
  bg.addColorStop(0,   '#05080f');
  bg.addColorStop(0.45,'#080e1a');
  bg.addColorStop(1,   '#060c16');
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, W, H);

  // ── 2. Subtle grid ────────────────────────────────────────────────────────
  ctx.save();
  ctx.strokeStyle = 'rgba(255,255,255,0.028)';
  ctx.lineWidth   = 1;
  for (let x = 0; x <= W; x += 44) {
    ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, H); ctx.stroke();
  }
  for (let y = 0; y <= H; y += 44) {
    ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(W, y); ctx.stroke();
  }
  ctx.restore();

  // ── 3. Ambient glow orbs ──────────────────────────────────────────────────
  // Top-left glow (accent colour)
  const g1 = ctx.createRadialGradient(0, 0, 0, 0, 0, 500);
  g1.addColorStop(0, `${accentColor}28`);
  g1.addColorStop(1, 'transparent');
  ctx.fillStyle = g1;
  ctx.fillRect(0, 0, 500, 500);

  // Bottom-right secondary glow
  const g2 = ctx.createRadialGradient(W, H, 0, W, H, 420);
  g2.addColorStop(0, 'rgba(56,189,248,0.1)');
  g2.addColorStop(1, 'transparent');
  ctx.fillStyle = g2;
  ctx.fillRect(W - 420, H - 420, 420, 420);

  // ── 4. Particles ──────────────────────────────────────────────────────────
  drawParticles(ctx, palette, Math.round(p.emotionScore * 777));

  // ── 5. Left accent bar ───────────────────────────────────────────────────
  const barGrad = ctx.createLinearGradient(0, 0, 0, H);
  barGrad.addColorStop(0, accentColor);
  barGrad.addColorStop(0.6, palette.secondary);
  barGrad.addColorStop(1, 'transparent');
  ctx.fillStyle = barGrad;
  ctx.fillRect(0, 0, 5, H);

  // ── 6. Top accent bar ────────────────────────────────────────────────────
  const topBarGrad = ctx.createLinearGradient(0, 0, W, 0);
  topBarGrad.addColorStop(0, accentColor);
  topBarGrad.addColorStop(0.55, palette.secondary);
  topBarGrad.addColorStop(1, 'transparent');
  ctx.fillStyle = topBarGrad;
  ctx.fillRect(0, 0, W, 4);

  // ── 7. Decorative corner arcs (top-right) ────────────────────────────────
  ctx.save();
  ctx.strokeStyle = `${accentColor}18`;
  ctx.lineWidth = 1.5;
  [240, 300, 360].forEach(r => {
    ctx.beginPath();
    ctx.arc(W, 0, r, Math.PI * 0.5, Math.PI);
    ctx.stroke();
  });
  ctx.restore();

  // ── 8. TYPE BADGE ────────────────────────────────────────────────────────
  const bx = 48, by = 36, bw = 240, bh = 42, br = 21;
  ctx.save();
  ctx.fillStyle   = `${accentColor}18`;
  ctx.strokeStyle = `${accentColor}50`;
  ctx.lineWidth   = 1.5;
  roundedRect(ctx, bx, by, bw, bh, br);
  ctx.fill();
  ctx.stroke();

  ctx.font      = 'bold 15px sans-serif';
  ctx.fillStyle = accentColor;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(`${palette.emoji}  ${palette.label}`, bx + bw / 2, by + bh / 2);
  ctx.restore();

  // ── 9. CRICAI Branding (top-right) ───────────────────────────────────────
  ctx.save();
  ctx.textAlign    = 'right';
  ctx.textBaseline = 'alphabetic';

  // Pill background behind brand
  ctx.fillStyle   = 'rgba(255,255,255,0.04)';
  ctx.strokeStyle = 'rgba(255,255,255,0.08)';
  ctx.lineWidth   = 1;
  roundedRect(ctx, W - 200, 28, 158, 54, 10);
  ctx.fill();
  ctx.stroke();

  ctx.font      = 'bold 28px sans-serif';
  ctx.fillStyle = 'rgba(255,255,255,0.92)';
  ctx.fillText('CRIC', W - 68, 65);
  ctx.fillStyle = accentColor;
  ctx.shadowColor = accentColor;
  ctx.shadowBlur  = 12;
  ctx.fillText('AI', W - 38, 65);
  ctx.shadowBlur  = 0;

  ctx.font      = '10px sans-serif';
  ctx.fillStyle = 'rgba(255,255,255,0.28)';
  ctx.fillText('✦ Gemini 1.5 Flash', W - 38, 78);
  ctx.restore();

  // ── 10. HEADLINE ─────────────────────────────────────────────────────────
  ctx.save();
  ctx.textAlign    = 'left';
  ctx.textBaseline = 'alphabetic';
  ctx.font         = 'bold 70px sans-serif';
  ctx.fillStyle    = '#ffffff';
  ctx.shadowColor  = accentColor;
  ctx.shadowBlur   = 24;

  const headlineText = (p.headline || '').toUpperCase();
  const headlineLines = [];
  let hLine = '';
  for (const w of headlineText.split(' ')) {
    const t = hLine + w + ' ';
    if (ctx.measureText(t).width > W - 110 && hLine !== '') {
      headlineLines.push(hLine.trim());
      hLine = w + ' ';
    } else hLine = t;
  }
  if (hLine.trim()) headlineLines.push(hLine.trim());

  // Cap at 2 lines for layout
  const displayLines = headlineLines.slice(0, 2);
  const headlineTopY  = 178;
  const lineH         = 78;
  displayLines.forEach((l, i) => {
    ctx.fillText(l, 50, headlineTopY + i * lineH);
  });
  ctx.shadowBlur = 0;
  ctx.restore();

  // ── 11. Sub-headline / context ────────────────────────────────────────────
  const afterHeadline = headlineTopY + displayLines.length * lineH + 10;
  if (p.subHeadline) {
    ctx.save();
    ctx.textAlign    = 'left';
    ctx.textBaseline = 'alphabetic';
    ctx.font         = '16px sans-serif';
    ctx.fillStyle    = `${accentColor}cc`;
    ctx.fillText(p.subHeadline, 52, afterHeadline);
    ctx.restore();
  }

  // ── 12. Gradient divider ──────────────────────────────────────────────────
  const divY = afterHeadline + (p.subHeadline ? 22 : 14);
  const div  = ctx.createLinearGradient(50, 0, 640, 0);
  div.addColorStop(0, accentColor);
  div.addColorStop(0.7, `${accentColor}44`);
  div.addColorStop(1, 'transparent');
  ctx.fillStyle = div;
  ctx.fillRect(50, divY, 590, 2);

  // ── 13. BIG DECORATIVE QUOTE MARK ────────────────────────────────────────
  ctx.save();
  ctx.font         = 'bold 110px sans-serif';
  ctx.fillStyle    = `${accentColor}18`;
  ctx.textAlign    = 'left';
  ctx.textBaseline = 'top';
  ctx.fillText('\u201C', 38, divY + 12);
  ctx.restore();

  // ── 14. WITTY CRITIQUE ───────────────────────────────────────────────────
  const critiqueY = divY + 46;
  ctx.save();
  ctx.textAlign    = 'left';
  ctx.textBaseline = 'alphabetic';
  ctx.font         = 'italic 27px sans-serif';
  ctx.fillStyle    = 'rgba(255,255,255,0.93)';

  const critiqueLines = [];
  let cLine = '';
  for (const w of (p.wittyCritique || '').split(' ')) {
    const t = cLine + w + ' ';
    if (ctx.measureText(t).width > W - 130 && cLine !== '') {
      critiqueLines.push(cLine.trim());
      cLine = w + ' ';
    } else cLine = t;
  }
  if (cLine.trim()) critiqueLines.push(cLine.trim());
  critiqueLines.slice(0, 3).forEach((l, i) => {
    ctx.fillText(l, 82, critiqueY + i * 38);
  });
  ctx.restore();

  // ── 15. EMOTION SCORE BAR ────────────────────────────────────────────────
  const scoreBarY = H - 118;
  ctx.save();
  ctx.font      = 'bold 11px sans-serif';
  ctx.fillStyle = 'rgba(255,255,255,0.35)';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'alphabetic';
  ctx.fillText('EMOTION INTENSITY', 50, scoreBarY - 10);

  const segW = 28, segH = 9, segGap = 5;
  const filled = Math.round(score);
  for (let i = 0; i < 10; i++) {
    if (i < filled) {
      // Filled segment with gradient intensity
      const alpha = 0.55 + (i / 9) * 0.45;
      ctx.fillStyle = i >= 8
        ? `rgba(255,255,255,${alpha})` // top-score segments → white flash
        : accentColor;
    } else {
      ctx.fillStyle = 'rgba(255,255,255,0.08)';
    }
    roundedRect(ctx, 50 + i * (segW + segGap), scoreBarY, segW, segH, 3);
    ctx.fill();
  }

  // Score number
  ctx.font      = 'bold 22px sans-serif';
  ctx.fillStyle = accentColor;
  ctx.shadowColor  = accentColor;
  ctx.shadowBlur   = 8;
  ctx.textAlign    = 'left';
  ctx.fillText(`${score.toFixed(1)}`, 50 + 10 * (segW + segGap) + 14, scoreBarY + 10);
  ctx.shadowBlur = 0;
  ctx.font       = '13px sans-serif';
  ctx.fillStyle  = 'rgba(255,255,255,0.25)';
  ctx.fillText('/ 10', 50 + 10 * (segW + segGap) + 58, scoreBarY + 10);
  ctx.restore();

  // ── 16. Match context line ────────────────────────────────────────────────
  if (ctx_?.over !== undefined) {
    ctx.save();
    ctx.font      = '13px sans-serif';
    ctx.fillStyle = 'rgba(255,255,255,0.28)';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'alphabetic';
    ctx.fillText(`Over ${ctx_.over}.${ctx_.ball || 0}  •  ${ctx_?.matchId || 'LIVE MATCH'}`, 50, scoreBarY + 30);
    ctx.restore();
  }

  // ── 17. Bottom bar ────────────────────────────────────────────────────────
  ctx.save();
  ctx.fillStyle = 'rgba(255,255,255,0.035)';
  ctx.fillRect(0, H - 52, W, 52);
  ctx.fillStyle = `${accentColor}35`;
  ctx.fillRect(0, H - 52, W, 1.5);

  ctx.font         = '11px sans-serif';
  ctx.fillStyle    = 'rgba(255,255,255,0.18)';
  ctx.textAlign    = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillText(`CRICAI Autonomous Agent  •  Powered by Gemini 1.5 Flash`, 50, H - 26);

  ctx.textAlign = 'right';
  ctx.fillText(new Date().toLocaleString('en-GB', { timeZone: 'Asia/Kolkata', hour12: false }), W - 50, H - 26);
  ctx.restore();

  // ── 18. Right-side vertical glow strip ───────────────────────────────────
  const rightGlow = ctx.createLinearGradient(W, 0, W - 6, 0);
  rightGlow.addColorStop(0, `${accentColor}30`);
  rightGlow.addColorStop(1, 'transparent');
  ctx.fillStyle = rightGlow;
  ctx.fillRect(W - 6, 0, 6, H);

  return canvas;
}

// ─── Save & Gallery Update ───────────────────────────────────────────────────

/**
 * Saves the canvas as PNG and updates gallery.json atomically.
 * @returns {object} - { cardId, filename, url, cardPath }
 */
function saveCardAndUpdateGallery(canvas, toolArgs, extraCtx) {
  const cardId   = uuidv4();
  const ts       = new Date().toISOString().replace(/[:.]/g, '-');
  const safetype = toolArgs.flashpointType.replace(/_/g, '-');
  const filename = `${ts}_${safetype}.png`;
  const cardPath = path.join(BANTER_DIR, filename);
  const url      = `/live-banter/${filename}`;

  // Write PNG
  const buffer = canvas.toBuffer('image/png');
  fs.writeFileSync(cardPath, buffer);
  console.log(`[BanterCard] 🖼  Saved → ${filename} (${(buffer.length / 1024).toFixed(1)} KB)`);

  // Atomic gallery.json update
  let gallery = { schemaVersion: '1.0', lastUpdated: null, totalCards: 0, cards: [] };
  try {
    gallery = JSON.parse(fs.readFileSync(GALLERY_FILE, 'utf8'));
  } catch {}

  const entry = {
    cardId,
    filename,
    url,
    flashpointType: toolArgs.flashpointType,
    headline:       toolArgs.headline,
    wittyCritique:  toolArgs.wittyCritique,
    emotionScore:   toolArgs.emotionScore,
    accentHex:      toolArgs.accentHex || (TYPE_PALETTE[toolArgs.flashpointType] || TYPE_PALETTE.WICKET).primary,
    over:           extraCtx?.over,
    ball:           extraCtx?.ball,
    matchId:        extraCtx?.matchId,
    createdAt:      new Date().toISOString(),
  };

  gallery.cards.unshift(entry);              // newest first
  gallery.totalCards  = gallery.cards.length;
  gallery.lastUpdated = new Date().toISOString();

  // Write to temp then rename (atomic)
  const tmpFile = `${GALLERY_FILE}.tmp`;
  fs.writeFileSync(tmpFile, JSON.stringify(gallery, null, 2), 'utf8');
  fs.renameSync(tmpFile, GALLERY_FILE);

  console.log(`[BanterCard] 📋 Gallery updated — ${gallery.totalCards} card(s) total`);
  return { cardId, filename, url, cardPath, entry };
}

// ─── Main Tool Executor ──────────────────────────────────────────────────────

/**
 * Called by geminiAgent.js after Gemini emits a `generate_banter_card` functionCall.
 *
 * @param {object} toolArgs    - Parameters as sent by Gemini's function call
 * @param {object} analysisCtx - Original analysis result for extra context
 * @returns {object} - Tool execution result (sent back to Gemini as functionResponse)
 */
function executeBanterCard(toolArgs, analysisCtx = {}) {
  try {
    const extraCtx = {
      over:    analysisCtx?.delivery?.over,
      ball:    analysisCtx?.delivery?.ball,
      matchId: analysisCtx?.delivery?.matchId,
      commentary: analysisCtx?.delivery?.commentary,
    };

    const canvas = renderBanterCard(toolArgs, extraCtx);
    const result = saveCardAndUpdateGallery(canvas, toolArgs, extraCtx);

    return {
      success:    true,
      cardId:     result.cardId,
      filename:   result.filename,
      publicUrl:  result.url,
      galleryUpdated: true,
      message:    `Banter Card generated: ${result.filename}`,
    };

  } catch (err) {
    console.error('[BanterCard] Generation error:', err.message);
    return {
      success: false,
      error:   err.message,
    };
  }
}

/**
 * Returns the current gallery data.
 */
function readGallery() {
  try {
    return JSON.parse(fs.readFileSync(GALLERY_FILE, 'utf8'));
  } catch {
    return { schemaVersion: '1.0', lastUpdated: null, totalCards: 0, cards: [] };
  }
}

module.exports = {
  GEMINI_TOOL_DECLARATION,
  executeBanterCard,
  readGallery,
  BANTER_DIR,
  GALLERY_FILE,
};
