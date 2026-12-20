# Task 05 - review engine/ioc-monitor.js, tests/ioc-monitor.test.mjs

Output file (inside your own worktree): `docs/review/05-monitor-gates.md`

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
- engine/ioc-monitor.js (all 474 lines)
- tests/ioc-monitor.test.mjs lines 1-60

## Run first
`node --test tests/ioc-monitor.test.mjs tests/traffic-density.test.mjs tests/weather-conditions.test.mjs` (from the repo root, expected: all passing)

## Check
1. `_passTrafficGate` and `_passWeatherGate` are equivalent in logic; a gate that throws or returns null falls back to keep probability 1/boost.
2. A suppressed event (`event.suppressed`) is never fired, never re-evaluated (the gate callback is called once), and still appears in `getSnapshot().events` in a way the UI can ignore.
3. An event with both `trafficGate` and `weatherGate` (should not happen) is handled without double firing.
4. `arm()` resets `weather`, `weatherGate`, `traffic`, `trafficGate` so a second arm never inherits the first flight's gate.
5. `getSnapshot()` returns copies, not live references, for `traffic` and `weather`.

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
