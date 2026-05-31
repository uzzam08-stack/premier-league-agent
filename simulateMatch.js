/**
 * simulateMatch.js
 * ─────────────────────────────────────────────────────────────────────────────
 * Match commentary simulation script for CRICAI.
 * Systematically pushes intense cricket commentary lines to the backend every 15s.
 * ─────────────────────────────────────────────────────────────────────────────
 */

'use strict';

const PORT = process.env.PORT || '5001';
const BACKEND_URL = `http://localhost:${PORT}/commentary`;
const INTERVAL_MS = 15000;

// Shuffled list of intense test match scenarios
const SCENARIOS = [
  {
    commentary: "A gentle off-spinner, well forward, batsman drives defensively towards short mid-on. Played with soft hands. Dot ball.",
    groundTruth: "NORMAL",
    over: 14, ball: 3
  },
  {
    commentary: "MAXIMUM! Slog swept into the stands! The batsman has launched the bowler over the deep midwicket fence for a monstrous 95-meter six! The crowd is absolutely roaring!",
    groundTruth: "SIX",
    over: 14, ball: 4
  },
  {
    commentary: "REVIEW! Clean bowled?! Wait, the umpire is checking for a potential no-ball, and now we are going upstairs to review whether the bowler overstepped the line. This is incredibly tense... YES, NO BALL! Overturned! It is a FREE HIT! Absolute drama in the middle!",
    groundTruth: "DRS_REVIEW",
    over: 14, ball: 5
  },
  {
    commentary: "OUT! Plumb LBW! The batsman misses a straight slider, it wraps him on the pads, and the umpire's finger goes up immediately! No reviews left, he has to walk!",
    groundTruth: "WICKET",
    over: 14, ball: 6
  },
  {
    commentary: "HUNDRED! A magnificent century off just 52 deliveries! He roars in delight, takes off his helmet, and raises his bat to the standing ovation from the entire stadium! A legendary innings!",
    groundTruth: "MILESTONE",
    over: 15, ball: 1
  },
  {
    commentary: "LAST BALL! 4 runs needed to win! The bowler runs in... batsman swings hard... PUNTED OVER DEEP MIDWICKET FOR SIX! THEY HAVE WON THE MATCH! Absolute pandemonium on the field!",
    groundTruth: "LAST_BALL",
    over: 20, ball: 6
  }
];

let currentIndex = 0;

console.log("\n══════════════════════════════════════════════════════════════════════");
console.log(" 🏏  CRICAI — Match commentary simulator active");
console.log(`     Target    : ${BACKEND_URL}`);
console.log(`     Interval  : ${INTERVAL_MS / 1000}s`);
console.log("══════════════════════════════════════════════════════════════════════\n");

async function pushCommentary(scenario) {
  console.log(`[Simulator] 📡 Pushing Over ${scenario.over}.${scenario.ball} (${scenario.groundTruth})...`);
  console.log(`            "${scenario.commentary}"`);

  try {
    const response = await fetch(BACKEND_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json'
      },
      body: JSON.stringify(scenario)
    });

    const data = await response.json();
    if (response.ok) {
      console.log(`[Simulator] ✅ Pushed successfully. Custom Queue Length: ${data.feedStats.customQueueLength}\n`);
    } else {
      console.error(`[Simulator] ❌ Server responded with error: ${data.error}\n`);
    }
  } catch (err) {
    console.error(`[Simulator] ❌ Failed to connect to server: ${err.message}\n`);
  }
}

// Push first immediately
pushCommentary(SCENARIOS[currentIndex]);
currentIndex = (currentIndex + 1) % SCENARIOS.length;

// Loop
const intervalHandle = setInterval(() => {
  pushCommentary(SCENARIOS[currentIndex]);
  currentIndex = (currentIndex + 1) % SCENARIOS.length;
}, INTERVAL_MS);

// Handle clean shutdown
process.on('SIGINT', () => {
  clearInterval(intervalHandle);
  console.log('\n[Simulator] 🛑 Simulator stopped cleanly.');
  process.exit(0);
});
