/** Valid fake model answers for the AGE-6 stage tests (brief, release_text). */

export const GOOD_BRIEF = {
  hook: "10 gates. 8 seconds. Can it?",
  beats: ["Ball drops at 0 s; first gate hit at 0.4 s", "Misses push it back up", "Last gate with 0.6 s left"],
  payoff: "MADE IT with 0.6 s to spare",
  title_idea: "Can 1 Ball Pass 10 Gates in 8 Seconds?",
  params: { gates: 10, limitSec: 8 },
  duration_s: 14,
  seed_candidates: 30,
  concept: { mechanism: "gravity-drop", rule: "timer", outcome: "beat-the-clock", look: "atelier-dark", sound: "foley-kalimba", title_pattern: "how-many" },
};

export const GOOD_TEXT = {
  title: "Can 1 Ball Pass 10 Gates in 8 Seconds?",
  description: "One ball. 10 sliding gates. 8 seconds on the clock.",
  hashtags: ["satisfying", "physics", "simulation"],
  pinned_comment: "Did you think it would make it?",
  youtube: { title: "Can 1 Ball Pass 10 Gates in 8 Seconds? #shorts", description: "One ball. 10 gates. 8 seconds.\n#shorts #satisfying #physics", tags: ["satisfying", "physics", "simulation"] },
  tiktok: { caption: "10 gates. 8 seconds. Can it make it? #satisfying #physics #fyp" },
  instagram: { caption: "One ball vs 10 gates and an 8-second clock. #satisfying #physics" },
  facebook: { title: "Can 1 Ball Pass 10 Gates in 8 Seconds?", description: "Can one ball pass 10 gates in 8 seconds? #satisfying" },
};
