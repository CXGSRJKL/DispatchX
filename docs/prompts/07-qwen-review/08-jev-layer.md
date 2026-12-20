# Task 08 - review engine/decision-provider.js, bridge/jev-client.mjs, data/ops-decision-outcomes.js, tests/jev-decisions.test.mjs

Output file (inside your own worktree): `docs/review/08-jev-layer.md`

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
- engine/decision-provider.js (all 398 lines)
- bridge/jev-client.mjs (all 208 lines)
- data/ops-decision-outcomes.js lines 1-60
- tests/jev-decisions.test.mjs lines 1-100

## Run first
`node --test tests/jev-decisions.test.mjs` (from the repo root, expected: all passing)

## Check
1. The Jev API key is never logged, never written to disk or to any returned snapshot; check `jev-client.mjs` error paths and thrown messages.
2. Every network or parse failure falls back to base odds without throwing; timeouts exist and are cleared.
3. Severity blending only uses severity levels that exist in the scenario catalogue; probabilities are clamped and renormalised so they sum to 1 and never go negative.
4. Rate multipliers are clamped to 0.25-3 and ignore unknown scenario ids.
5. Saved answers (`jev-answers.json`) are keyed so a re-arm of the same flight never makes a second API call.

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
