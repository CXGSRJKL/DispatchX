# Task 04 - review bridge/simconnect-client.mjs

Output file (inside your own worktree): `docs/review/04-simconnect-buffers.md`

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
- bridge/simconnect-client.mjs lines 1-60
- bridge/simconnect-client.mjs lines 190-345 (traffic, FDM, weather registers and handlers)
- bridge/simconnect-client.mjs lines 480-607 (connect, registers and dispatch)

## Run first
`npm test` (from the repo root, expected: all passing)

## Check
1. For definitions 7 (traffic), 8 (FDM) and 9 (weather): the order of `addToDataDefinition` calls is exactly the order of `buf.read*` calls in its handler, and the integer/float types match (`INT32` -> `readInt32`, `FLOAT64` -> `readFloat64`).
2. Every `requestID` / definition id constant is unique across the file (1-9, traffic requests from 1000) and every request id is routed in the `simObjectData` dispatch.
3. A throw inside any `_register*` cannot stop the main telemetry definition (id 1) or the other registers from working.
4. `stop()` clears state for traffic, FDM and weather so a reconnect never serves stale data (`_weather`, `_fdm`, pending traffic requests).
5. FDM `gPeak` handling: `_takeFdmFields` resets the peak after each emit and does not lose a peak that arrives between emits.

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
