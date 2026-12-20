# Task 07 - review bridge/server.mjs, tests/weather-conditions.test.mjs, tests/traffic-density.test.mjs

Output file (inside your own worktree): `docs/review/07-bridge-arm.md`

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
- bridge/server.mjs lines 236-420 (weather and traffic helpers)
- bridge/server.mjs lines 536-560 (start of `armIoc`)
- bridge/server.mjs lines 660-835 (traffic, weather, scheduling, `ioc.arm`)
- tests/weather-conditions.test.mjs lines 150-236

## Run first
`node --test tests/weather-conditions.test.mjs tests/traffic-density.test.mjs` (from the repo root, expected: all passing)

## Check
1. With `weatherAwareOps` false, `context.demo` true, or `context.iocSchedule` provided, no weather read happens and no event gets `weatherGate`/`weather`.
2. With no weather reading, the schedule equals the weather-off schedule (no boost applied); with a reading, only the four ids in `WEATHER_SCENARIOS` are boosted.
3. Thinning: non-ARRIVAL events use a seeded `keepRoll` from `seedBase|weather|<event.id>`, so re-arm gives the same result; ARRIVAL events get `weatherGate` with the same boost used for the schedule.
4. Orphan removal loop (`dropped`, `droppedScenarios`): walk through an example where a dropped TSRA event has a consequence ATC_HOLDING event; confirm the consequence is removed, and that a consequence is kept when another surviving event of the same cause scenario exists. Report any off-by-one in the backwards `splice` loop.
5. Traffic and weather boosts for different scenario ids merge into one `rateBoost`; confirm the traffic-only path is unchanged when weather is off.
6. `weather-arm.json` / `traffic-arm.json`: atomic write, pruned to 50, errors swallowed, listed in `.gitignore`.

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
