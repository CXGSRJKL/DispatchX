# Task 10 - review ui/fdm-view.js, ui/ioc-panel.js, ui/ai-settings.js, ui/app.js

Output file (inside your own worktree): `docs/review/10-ui-escaping.md`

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
- ui/fdm-view.js (all 68 lines)
- ui/ioc-panel.js (all 130 lines)
- ui/ai-settings.js (all 39 lines)
- In ui/app.js only: `grep -n 'trafficAwareOps\|weatherAwareOps\|fdm\|Fdm' ui/app.js`, then read 25 lines around each hit

## Run first
`npm test` (from the repo root, expected: all passing)

## Check
1. Every dynamic string interpolated into an HTML template (event titles, weather/traffic text, FDM event labels, flight numbers, API-key field values) goes through `esc()`; list any that does not.
2. The `Jev API key` input is `type=password` or otherwise not echoed into visible HTML or `title` attributes.
3. New settings (`trafficAwareOps`, `weatherAwareOps`) have the same read/write pattern as existing checkboxes: default on when the field is undefined, saved on the same handler, passed in the arm request.
4. `ui/fdm-view.js` handles an empty or one-point series without dividing by zero or producing `NaN` in SVG attributes.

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
