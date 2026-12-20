# Task 03 - review engine/flight-data-events.js, data/fdm-limits.js, tests/flight-data-events.test.mjs

Output file (inside your own worktree): `docs/review/03-fdm-detector.md`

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
- data/fdm-limits.js (all 67 lines)
- engine/flight-data-events.js (all 558 lines)
- tests/flight-data-events.test.mjs lines 1-80 (builders only)

## Run first
`node --test tests/flight-data-events.test.mjs` (from the repo root, expected: all passing)

## Check
1. Every detector uses its limits from `data/fdm-limits.js`; no magic number in the detector disagrees with the limits file.
2. Tail strike: pitch sign convention is positive nose-up inside the detector. A normal rotation at 8-12 degrees on takeoff must not trigger; check the altitude/on-ground condition used.
3. Hard landing: uses the peak g across the touchdown window, only on the first touchdown (not each bounce counted as a separate landing unless intended), and does not trigger in cruise turbulence.
4. Unstable approach: gate at 1000 ft AGL, gear and flaps condition, and what happens when `flapsPositions` is 0/NaN or the flight never descends below 1000 ft (go-around, short flight).
5. Missing fields: samples where `gForce`, `bankDeg`, `flapsIndex` are undefined must not throw and must not produce events.
6. Each event fires at most once per flight (no duplicates from consecutive samples).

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
