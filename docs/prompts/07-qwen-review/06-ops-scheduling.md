# Task 06 - review engine/ops-events.js, tests/ops-events.test.mjs

Output file (inside your own worktree): `docs/review/06-ops-scheduling.md`

## Setup (do this first, before reading anything)

Several different models run this same task at the same time on the same repository, so never work in the main checkout.
Create your own throwaway worktree with a random name, and work only inside it:

```
# bash
ID=bench-$RANDOM$RANDOM; git worktree add -b "$ID" "../dispatchx-$ID" weather-events; cd "../dispatchx-$ID"
# PowerShell
$id = "bench-$(Get-Random)"; git worktree add -b $id "../dispatchx-$id" weather-events; cd "../dispatchx-$id"
```

All paths below are relative to that worktree. Do not commit, push, merge, or touch any other worktree or branch; the person
running the benchmark deletes your worktree afterwards. Your **last message** must contain: your model name, the worktree
path, and the path of your findings file.

## Read
- engine/ops-events.js (all 336 lines)
- tests/ops-events.test.mjs (the parts touching `rateBoost`, `rateMultipliers`, baseline)

## Run first
`node --test tests/ops-events.test.mjs tests/ops-scenarios.test.mjs` (from the repo root, expected: all passing)

## Check
1. `rateBoost` is applied after the budget renormalisation and only for scenario ids with a boost > 1; with `rateBoost` null the output is identical to before (see `tests/fixtures/ops-schedule-baseline.json`).
2. Correlation consequences (`causeOf`) are generated from events that may later be thinned away by the bridge: confirm every consequence event carries `causeOf` = the cause's scenario id, so the bridge can drop orphans.
3. `finalize()` (excludes, severe cap, budget trim) runs on boosted candidates: describe whether a boosted weather/traffic event can displace a non-boosted event via `trimBudget`, and give a concrete seed-free example of the ordering rule.
4. RNG consumption: adding `rateBoost` must not change how many rng values earlier scenarios consume when no boost is set.

## Rules (same for every task)

- You are reviewing code that already exists on branch `weather-events` of DispatchX (Node.js ES modules, no build step,
  `node:test`). You do **not** change source files. Your only output is the findings file named above.
- Your context is limited (64k tokens). Read **only** the files and line ranges listed under "Read". Use `sed -n 'A,Bp'` or
  your read tool's line range. Never open `ui/app.js` or `bridge/server.mjs` whole.
- Run the listed test command first; it must pass. If it fails, stop and report that instead.
- Check **only** the items in "Check". Do not review style, naming or unrelated code. Do not invent issues: every finding
  needs a file, a line number, a quote of the code, and a concrete input that goes wrong. If you cannot build such an
  input, do not report it.
- If you are unsure, put it under "Unsure" with what you would need to know. Say "No findings" when there are none; that is a
  valid result.
- Findings file format (Markdown):

```
# Task NN findings
Model: <your model name>
Worktree: <path>
Test run: <command> -> <pass/fail counts>
## Findings
1. [high|medium|low] path:line - one-sentence defect
   Code: `<quoted line>`
   Failing input / scenario: <concrete>
   Suggested fix: <one or two sentences>
## Unsure
- ...
## Checked and fine
- <each Check item, one line, with the evidence you looked at>
```
