/**
 * commentaryFeed.js
 * ─────────────────────────────────────────────────────────────────────────────
 * Dynamic cricket commentary simulator.
 * Maintains an internal rotating index over a rich pool of commentary lines,
 * guaranteeing that each call to getNextCommentary() returns a fresh entry.
 *
 * Commentary objects are tagged by type so the AI agent can test its own
 * classification against a ground-truth label.
 * ─────────────────────────────────────────────────────────────────────────────
 */

'use strict';

// ─── Commentary Pool ─────────────────────────────────────────────────────────
// Each entry: { id, over, ball, commentary, groundTruth }
// groundTruth is the "answer" — used only for logging/testing, NOT passed to AI.

const COMMENTARY_POOL = [
  // ── Normal / Low-emotion ──────────────────────────────────────────────────
  {
    id: 'C01', over: 3, ball: 1,
    commentary: 'Tossed up delivery outside off, batsman drives crisply to mid-off. Dot ball.',
    groundTruth: 'NORMAL'
  },
  {
    id: 'C02', over: 3, ball: 2,
    commentary: 'Pushed to midwicket and they scamper through for a quick single. Good running between the wickets.',
    groundTruth: 'NORMAL'
  },
  {
    id: 'C03', over: 4, ball: 3,
    commentary: 'Full and straight, flicked off the pads — two runs to fine leg.',
    groundTruth: 'NORMAL'
  },
  {
    id: 'C04', over: 5, ball: 1,
    commentary: 'Short of length, batsman goes back and defends solidly. The bowler nods — a decent delivery.',
    groundTruth: 'NORMAL'
  },
  {
    id: 'C05', over: 6, ball: 4,
    commentary: 'Slide down leg, batsman misses the flick but the ball goes through to the keeper. Dot ball. Pressure building.',
    groundTruth: 'NORMAL'
  },
  {
    id: 'C06', over: 7, ball: 2,
    commentary: 'Single off the back foot, pushed to point. Nothing spectacular — just accumulating.',
    groundTruth: 'NORMAL'
  },
  {
    id: 'C07', over: 8, ball: 5,
    commentary: 'Good length on middle and leg, batsman pads up. Loud shout for LBW — the umpire shakes his head. Looks close.',
    groundTruth: 'NORMAL'
  },
  {
    id: 'C08', over: 9, ball: 1,
    commentary: 'Slower ball, batsman reads it early, chips to mid-on. No run.',
    groundTruth: 'NORMAL'
  },
  {
    id: 'C09', over: 10, ball: 3,
    commentary: 'Two runs — punched through the covers with soft hands. Good technique on display.',
    groundTruth: 'NORMAL'
  },
  {
    id: 'C10', over: 11, ball: 6,
    commentary: 'End of the over. 7 runs off it. Good over for the bowling side.',
    groundTruth: 'NORMAL'
  },

  // ── SIX ──────────────────────────────────────────────────────────────────
  {
    id: 'C11', over: 12, ball: 3,
    commentary: 'MAXIMUM! Slog swept into the stands at deep square leg! The crowd erupts — what a clean strike! Ball lands three rows back in the stands.',
    groundTruth: 'SIX'
  },
  {
    id: 'C12', over: 15, ball: 5,
    commentary: 'SIX! Down the ground — the batsman has launched this one into orbit! The bowler watches helplessly as it clears the rope by 20 metres!',
    groundTruth: 'SIX'
  },
  {
    id: 'C13', over: 18, ball: 2,
    commentary: 'Smoked over long-on! Six runs! That is a statement from the big man — he is in the mood tonight!',
    groundTruth: 'SIX'
  },
  {
    id: 'C14', over: 19, ball: 1,
    commentary: 'Reverse sweep for six! Over third man! Absolutely audacious! The crowd cannot believe what they just saw!',
    groundTruth: 'SIX'
  },

  // ── WICKET ───────────────────────────────────────────────────────────────
  {
    id: 'C15', over: 13, ball: 4,
    commentary: 'OUT! Bowled him! The off stump is cartwheeling behind the crease! The yorker was absolutely unplayable — perfect execution! The crowd is on its feet!',
    groundTruth: 'WICKET'
  },
  {
    id: 'C16', over: 14, ball: 2,
    commentary: 'WICKET! Caught at slip! The batsman edged it off a nipping delivery and the fielder dived full length to his right — stunning catch! The fielders mob the bowler!',
    groundTruth: 'WICKET'
  },
  {
    id: 'C17', over: 16, ball: 6,
    commentary: 'OUT! LBW! Plumb in front! The batsman was well back in the crease but the ball tracked middle stump all the way down — there was no way out!',
    groundTruth: 'WICKET'
  },
  {
    id: 'C18', over: 17, ball: 4,
    commentary: 'RUN OUT! Direct hit! Brilliant throw from point — the non-striker had barely moved and the ball crashed into the stumps! He was way out of his ground!',
    groundTruth: 'WICKET'
  },
  {
    id: 'C19', over: 19, ball: 5,
    commentary: 'WICKET! Stumped! The batsman danced down the track and missed the googly completely — the keeper has done the rest in a flash! Third wicket for the leggie!',
    groundTruth: 'WICKET'
  },

  // ── DRS REVIEW ───────────────────────────────────────────────────────────
  {
    id: 'C20', over: 8, ball: 3,
    commentary: 'Review! The batsman has called for a DRS check after being given out LBW. Ball-tracking is going upstairs... this is absolutely nail-biting... it\'s going OVER the stumps! NOT OUT! The crowd boos the decision!',
    groundTruth: 'DRS_REVIEW'
  },
  {
    id: 'C21', over: 12, ball: 1,
    commentary: 'REVIEW OVERTURNED! The fielding captain is furious — the soft signal was out but ball-tracking shows it is just clipping the outside of leg stump! The umpire\'s call stands: NOT OUT! Controversy in the middle!',
    groundTruth: 'DRS_REVIEW'
  },
  {
    id: 'C22', over: 16, ball: 3,
    commentary: 'Third umpire has been called in. Edge or no edge? Snicko is showing a big spike... the soft signal was NOT OUT... and the third umpire has reversed it — OUT! The bowler cannot contain his joy!',
    groundTruth: 'DRS_REVIEW'
  },

  // ── NO BALL / FREE HIT ───────────────────────────────────────────────────
  {
    id: 'C23', over: 11, ball: 4,
    commentary: 'NO BALL! The bowler has overstepped and the batsman had already hit it for six — it\'s a free hit! SIX AND A FREE HIT — the batting team cannot believe their luck!',
    groundTruth: 'NO_BALL'
  },
  {
    id: 'C24', over: 17, ball: 2,
    commentary: 'Free hit! The crowd is screaming — no field restrictions in the inner ring! The batsman swings hard and connects... FOUR! Easy pickings on the free hit!',
    groundTruth: 'NO_BALL'
  },

  // ── MILESTONE ─────────────────────────────────────────────────────────────
  {
    id: 'C25', over: 14, ball: 5,
    commentary: 'FIFTY! The batsman raises his bat to the crowd — a half century off just 31 balls! That is an extraordinary innings under immense pressure! The dressing room is on its feet!',
    groundTruth: 'MILESTONE'
  },
  {
    id: 'C26', over: 18, ball: 3,
    commentary: 'ONE HUNDRED! He has done it! A century on debut — the young man falls to his knees! Tears streaming down his face! This is one of the great moments in recent cricket history!',
    groundTruth: 'MILESTONE'
  },
  {
    id: 'C27', over: 20, ball: 6,
    commentary: 'HAT-TRICK BALL! Three wickets in three balls — the bowler is pumped, the crowd is roaring — can he make history here?!',
    groundTruth: 'MILESTONE'
  },

  // ── LAST-BALL THRILLER ────────────────────────────────────────────────────
  {
    id: 'C28', over: 20, ball: 1,
    commentary: 'LAST OVER! 18 needed off 6! The pressure is absolutely immense — one team wins, one team loses. Cricket at its most brutal!',
    groundTruth: 'LAST_BALL'
  },
  {
    id: 'C29', over: 20, ball: 5,
    commentary: 'LAST BALL! 4 needed to WIN! The batsman stares down the bowler — 22,000 fans hold their breath... the bowler runs in...',
    groundTruth: 'LAST_BALL'
  },
  {
    id: 'C30', over: 20, ball: 6,
    commentary: 'THE WINNING RUN! A scrambled two — the batsman dives, the throw misses — they have done it off the very last ball of the match! Absolute pandemonium on the field!',
    groundTruth: 'LAST_BALL'
  },

  // ── More normals to pad the cycle ─────────────────────────────────────────
  {
    id: 'C31', over: 2, ball: 1,
    commentary: 'Good length, batsman stays back, drops it at his feet. Played very watchfully.',
    groundTruth: 'NORMAL'
  },
  {
    id: 'C32', over: 2, ball: 4,
    commentary: 'Overpitched — driven firmly to the long-off fielder. One run, good fielding.',
    groundTruth: 'NORMAL'
  },
  {
    id: 'C33', over: 6, ball: 2,
    commentary: 'The spinner flighted it up nicely, batsman was tempted but resisted — a good dot ball.',
    groundTruth: 'NORMAL'
  },
  {
    id: 'C34', over: 10, ball: 1,
    commentary: 'Wide down the leg side — the umpire signals wide. Extras to the batting team.',
    groundTruth: 'NORMAL'
  },
  {
    id: 'C35', over: 13, ball: 2,
    commentary: 'Nicely driven through extra cover — three runs. Good timing from the batsman.',
    groundTruth: 'NORMAL'
  },
  {
    id: 'C36', over: 1, ball: 1,
    commentary: 'First ball of the match — seaming delivery, batsman plays and misses outside off. Tense start!',
    groundTruth: 'NORMAL'
  },
  {
    id: 'C37', over: 1, ball: 3,
    commentary: 'Punched off the back foot, one run. The opener is looking measured and calm.',
    groundTruth: 'NORMAL'
  },
  {
    id: 'C38', over: 4, ball: 6,
    commentary: 'FOUR! Edged but controlled through third man — the slip fielder nearly reached it! Fortunate boundary.',
    groundTruth: 'NORMAL'
  },
  {
    id: 'C39', over: 9, ball: 4,
    commentary: 'Mistimed pull — top edge — goes straight up... and lands safely on the pitch. Fielders converged from all directions but couldn\'t get there.',
    groundTruth: 'NORMAL'
  },
  {
    id: 'C40', over: 5, ball: 3,
    commentary: 'Tossed up well outside off, batsman sweeps to the boundary. Four runs — lovely stroke play.',
    groundTruth: 'NORMAL'
  },
];

// ─── State ───────────────────────────────────────────────────────────────────

let _shuffledOrder = [];
let _currentIndex = 0;
let _totalDelivered = 0;
let _matchId = `MATCH-${Date.now()}`;
const _customQueue = [];

/** Fisher–Yates shuffle */
function _shuffle(arr) {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

function _ensureShuffled() {
  if (_shuffledOrder.length === 0 || _currentIndex >= _shuffledOrder.length) {
    _shuffledOrder = _shuffle(COMMENTARY_POOL);
    _currentIndex = 0;
  }
}

// ─── Public API ──────────────────────────────────────────────────────────────

/**
 * Pushes a custom commentary line into the queue.
 *
 * @param {string} commentary
 * @param {string} groundTruth
 * @param {number} over
 * @param {number} ball
 */
function pushCustomCommentary(commentary, groundTruth = 'NORMAL', over = 1, ball = 1) {
  _customQueue.push({
    commentary,
    groundTruth,
    over,
    ball
  });
}

/**
 * Returns the next commentary line from the pool or the custom queue.
 * Automatically reshuffles when the pool is exhausted.
 *
 * @returns {{ matchId, deliveryNumber, over, ball, commentary, timestamp, groundTruth }}
 */
function getNextCommentary() {
  if (_customQueue.length > 0) {
    const entry = _customQueue.shift();
    _totalDelivered++;
    return {
      matchId: _matchId,
      deliveryNumber: _totalDelivered,
      over: entry.over,
      ball: entry.ball,
      commentary: entry.commentary,
      timestamp: new Date().toISOString(),
      groundTruth: entry.groundTruth,
    };
  }

  _ensureShuffled();
  const entry = _shuffledOrder[_currentIndex++];
  _totalDelivered++;

  return {
    matchId: _matchId,
    deliveryNumber: _totalDelivered,
    over: entry.over,
    ball: entry.ball,
    commentary: entry.commentary,
    timestamp: new Date().toISOString(),
    groundTruth: entry.groundTruth, // ground truth — for evaluation, NOT passed to Gemini
  };
}

/**
 * Returns stats about the feed.
 */
function getFeedStats() {
  return {
    matchId: _matchId,
    totalCommentaryLines: COMMENTARY_POOL.length,
    totalDelivered: _totalDelivered,
    currentPoolPosition: _currentIndex,
    customQueueLength: _customQueue.length,
  };
}

/**
 * Reset the feed (e.g. for a new match simulation).
 */
function resetFeed() {
  _shuffledOrder = [];
  _currentIndex = 0;
  _totalDelivered = 0;
  _customQueue.length = 0; // Clear the custom queue
  _matchId = `MATCH-${Date.now()}`;
}

module.exports = { getNextCommentary, getFeedStats, resetFeed, COMMENTARY_POOL, pushCustomCommentary };
