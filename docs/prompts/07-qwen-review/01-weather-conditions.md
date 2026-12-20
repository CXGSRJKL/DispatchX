# Task 01 - review engine/weather-conditions.js, tests/weather-conditions.test.mjs

Output file (inside your own worktree): `docs/review/01-weather-conditions.md`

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
- engine/weather-conditions.js (all 147 lines)
- tests/weather-conditions.test.mjs lines 1-80

## Run first
`node --test tests/weather-conditions.test.mjs` (from the repo root, expected: all passing)

## Check
1. `normalizeObservation`: NaN, negative, string numbers, missing fields, `precipMask` combinations (2, 4, 8, 12, 0) all give a sane result or null.
2. `weatherLevel` thresholds are consistent at the exact boundaries (visM 800/3000/8000, wind 10/20/30/40 and 15/25) and every kind returns one of FAIR/MARGINAL/POOR/SEVERE or null.
3. `weatherKeepProbability` is always within [0,1], never above 1, for every scenario id and level with the default boost. `WEATHER_BOOST` >= the largest `WEATHER_LEVEL_MULTIPLIER`.
4. `weatherText` never prints `NaN`/`undefined`, handles null wind direction and visibility >= 10000.
5. Tests: list any exported function or branch with no test (e.g. SNOW, `inCloud`, cyclone POOR with no rain). Propose up to 3 concrete test cases as code in your findings.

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
