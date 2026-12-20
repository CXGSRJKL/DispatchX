# Task 09 - review engine/career.js, data/defects.js, engine/maintenance.js, engine/ioc.js

Output file (inside your own worktree): `docs/review/09-career-fdm.md`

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
- engine/career.js lines 1-325
- git diff origin/main..HEAD -- data/defects.js engine/maintenance.js engine/ioc.js engine/career-store.js

## Run first
`node --test tests/maintenance.test.mjs tests/career-store.test.mjs tests/engine.test.mjs tests/flight-data-events.test.mjs` (from the repo root, expected: all passing)

## Check
1. `recordCompletedFlight`: a WARNING FDM event raises an ATA 05 inspection using codes 05-51-01/02/03, with weight 0 so random defect rolls never pick them (`spawnDefect` `code` option and the weight-0 skip).
2. Demo flights are graded but create no inspection, message or career stats change.
3. `careerStats.fdm` and `logbook[].fdm` are created for old saves that lack them (version/migration path in `career-store.js`), and never throw on a missing `fdm` field.
4. Two flights in a row cannot raise the same inspection twice for the same flight (idempotent on re-record).
5. The new `FDM` message source is accepted wherever sources are validated in `engine/ioc.js`.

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
