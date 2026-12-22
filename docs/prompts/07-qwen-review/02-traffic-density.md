# Task 02 - review engine/traffic-density.js, tests/traffic-density.test.mjs

Output file (inside your own worktree): `docs/review/02-traffic-density.md`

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
- engine/traffic-density.js (all 143 lines)
- tests/traffic-density.test.mjs lines 1-140

## Run first
`node --test tests/traffic-density.test.mjs` (from the repo root, expected: all passing)

## Check
1. `summarizeAirportTraffic`: aircraft with missing/NaN lat/lon, `gsKt` undefined, exactly on the radius boundaries (4 km parked, 6 km moving, 60 km inbound, 12000 ft) are counted or skipped consistently.
2. `trafficLevel` returns null when `seen` is 0 and a level otherwise; boundaries of the three threshold tables (gate 5/20/45, movement 2/6/12, arrival 2/5/9) are exclusive/inclusive as the comment says.
3. `arrivalKeepProbability` never exceeds 1 with the default `ARRIVAL_BOOST`; `ARRIVAL_BOOST` >= the largest `TRAFFIC_LEVEL_MULTIPLIER`.
4. `combineMultipliers` clamps to 0.25-3, does not mutate its inputs, tolerates null.
5. `haversineKm` is correct for a known pair (e.g. VHHH 22.308,113.918 to RCTP 25.077,121.233 is about 800 km).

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
