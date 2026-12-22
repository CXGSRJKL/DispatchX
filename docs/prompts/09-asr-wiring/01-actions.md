# ASR wiring 01 - the action wrapper

Create `ui/asr-actions.js` exporting `submitAsr(state, { legId, eventId, narrative }, nowIso)`. It calls `fileSafetyReport` (from `../engine/asr-career.js`) and returns `{ ok, state, message }`. On success `message` is `Safety report filed: N point(s) credited.` where N is the credit recorded on the new report (`1 point`, `0 points`). On failure `state` is the same object that came in, and `message` is a fixed sentence per reason (listed in the spec; unknown reasons give `Could not file the report.`). Missing arguments must not throw. About 20 lines.

## Prompt to give the model (use exactly as is)

```
You are working on DispatchX, a plain Node.js ES-module project (no dependencies, no build step).
The ONLY repository to use is D:\MSFS2024_Addons\DispatchX (branch weather-events).
Do not use C:\Users\Jolala\DispatchX or any other clone. Do not edit anything in D:\MSFS2024_Addons\DispatchX itself.

Your task is ASR wiring task 01: the safety-report action wrapper.

Step 1 - make YOUR OWN worktree. Other models are doing this same task at the same time in
their own worktrees, so the folder name must be unique to you:
  - Take your own model name, lower-case it, and keep only letters, digits and dashes
    (for example "Qwen4 35B-A3B" becomes qwen4-35b-a3b). Call that MODELTAG.
  - Your worktree folder is D:\dispatchx-w01-MODELTAG and your branch is w01-MODELTAG.
  - First check that D:\dispatchx-w01-MODELTAG does not already exist. If it exists, STOP and tell me
    - do not reuse it, delete it, or write into it.
  - From D:\MSFS2024_Addons\DispatchX run:
      git worktree add -b w01-MODELTAG D:/dispatchx-w01-MODELTAG weather-events
    (with MODELTAG replaced by your tag), then cd into D:\dispatchx-w01-MODELTAG.
  - Write files ONLY inside your own worktree. Never write to another dispatchx-* folder.
    Do not commit, push, or touch the main checkout.

Step 2 - read these in full from inside your worktree:
  docs/prompts/09-asr-wiring/01-actions.md
  docs/prompts/09-asr-wiring/specs/01-actions.spec.mjs   (the spec; do not edit it)
  tests/asr-fixtures.mjs
  engine/asr-career.js                            (you will import fileSafetyReport from it)
If any of these is missing, STOP and tell me. Do not guess what the spec says.

Step 3 - create ONE new file, ui/asr-actions.js, that makes the spec pass. Keep it small and pure: never modify an argument, no extra exports, no console output, no Date.now (the time is passed in).

Step 4 - run: node --test docs/prompts/09-asr-wiring/specs/01-actions.spec.mjs
Then run: npm test    (nothing that passed before may fail).

Final message: your model name, your worktree path, the file(s) you created or changed, the spec
result (pass N / fail N), the npm test result, and anything you could not satisfy.
```
