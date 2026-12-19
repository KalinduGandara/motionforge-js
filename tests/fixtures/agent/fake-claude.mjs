#!/usr/bin/env node
// Fake `claude -p` for the AGE-5 tests. Behaviour per attempt from FAKE_CLAUDE_SCRIPT
// (comma list, one entry per call: ok | bad | 143), counted in the file FAKE_CLAUDE_COUNTER.
// Every call appends its args and stdin to FAKE_CLAUDE_LOG.
// AGE-6: with FAKE_CLAUDE_ANSWERS (a JSON file {"<stage>": answer}), an "ok" call answers with the
// entry of the stage named on the prompt's first line ("mf stage: <name>").
import fs from "node:fs";

let stdin = "";
process.stdin.on("data", (d) => (stdin += d));
process.stdin.on("end", () => {
  const counter = process.env.FAKE_CLAUDE_COUNTER;
  const n = counter && fs.existsSync(counter) ? Number(fs.readFileSync(counter, "utf-8")) : 0;
  if (counter) fs.writeFileSync(counter, String(n + 1));
  if (process.env.FAKE_CLAUDE_LOG) {
    fs.appendFileSync(process.env.FAKE_CLAUDE_LOG, JSON.stringify({ args: process.argv.slice(2), stdin }) + "\n");
  }
  const steps = (process.env.FAKE_CLAUDE_SCRIPT ?? "ok").split(",");
  const step = steps[Math.min(n, steps.length - 1)];
  if (step === "143") process.exit(143);
  let answer = step === "ok" ? { answer: "ok" } : { answer: 42 };
  const answersFile = process.env.FAKE_CLAUDE_ANSWERS;
  const stage = /^mf stage: (\S+)/.exec(stdin)?.[1];
  if (step === "ok" && answersFile && stage) {
    const answers = JSON.parse(fs.readFileSync(answersFile, "utf-8"));
    if (answers[stage]) answer = answers[stage];
  }
  process.stdout.write(
    JSON.stringify({
      type: "result",
      subtype: "success",
      is_error: false,
      result: JSON.stringify(answer),
      structured_output: answer,
      total_cost_usd: 0.001,
      usage: { input_tokens: 2, cache_creation_input_tokens: 100, cache_read_input_tokens: 0, output_tokens: 10 },
      modelUsage: { "claude-haiku-5-5": {} },
    })
  );
});
