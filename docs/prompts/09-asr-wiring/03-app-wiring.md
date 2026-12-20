# ASR wiring 03 - ui/app.js

Stage 2: needs wiring tasks 01 and 02 merged. Edit only `ui/app.js` (about 20 added lines, at most 45; at most 4 removed). The checks are static, so also re-read your diff: the form must appear under the flight it belongs to and filing must redraw the tab.

## Prompt to give the model (use exactly as is)

```
You are working on DispatchX, a plain Node.js ES-module project (no dependencies, no build step).
The ONLY repository to use is D:\MSFS2024_Addons\DispatchX (branch weather-events).
Do not use C:\Users\Jolala\DispatchX or any other clone. Do not edit anything in D:\MSFS2024_Addons\DispatchX itself.

Your task is ASR wiring task 03: wiring the safety report into the logbook tab.

Step 1 - make YOUR OWN worktree. Other models are doing this same task at the same time in
their own worktrees, so the folder name must be unique to you:
  - Take your own model name, lower-case it, and keep only letters, digits and dashes
    (for example "Qwen4 35B-A3B" becomes qwen4-35b-a3b). Call that MODELTAG.
  - Your worktree folder is D:\dispatchx-w03-MODELTAG and your branch is w03-MODELTAG.
  - First check that D:\dispatchx-w03-MODELTAG does not already exist. If it exists, STOP and tell me
    - do not reuse it, delete it, or write into it.
  - From D:\MSFS2024_Addons\DispatchX run:
      git worktree add -b w03-MODELTAG D:/dispatchx-w03-MODELTAG weather-events
    (with MODELTAG replaced by your tag), then cd into D:\dispatchx-w03-MODELTAG.
  - Write files ONLY inside your own worktree. Never write to another dispatchx-* folder.
    Do not commit, push, or touch the main checkout.

Step 2 - read these in full from inside your worktree:
  docs/prompts/09-asr-wiring/03-app-wiring.md
  docs/prompts/09-asr-wiring/specs/03-app-wiring.check.mjs   (the checks; do not edit it)
  ui/asr-view.js, ui/asr-actions.js, ui/asr-dom.js   (read only; the pieces you wire in)
  ui/app.js lines 1-60 (imports), then ONLY the function renderLogbookTab (search for it; about 130 lines). Do not read the rest of ui/app.js.
If any of these is missing, STOP and tell me. Do not guess what the spec says.

Step 3 - edit ONLY ui/app.js, making the smallest change that satisfies the checks (about 20 added lines, never reformat or touch other code): (a) import the three modules next to the other ./ imports; (b) in renderLogbookTab, add `asrFiled: 0` to the fdmStats defaults and add a 'Safety Reports Filed' KPI card after the 'Warnings / Cautions' card; (c) inside the pirepRows map, after each flight's </tr>, add a full-width row (colspan 9) containing renderAsrPanel(e) when it is not empty; (d) at the end of renderLogbookTab, after root.innerHTML is set, bind a click handler on every [data-asr-file] button: read the submission with readAsrSubmission(btn, root), call submitAsr(state, submission, new Date().toISOString()), call showToast(result.message), and on success set state = result.state, call persistState(), then call renderLogbookTab() again. `state`, `persistState` and `showToast` already exist in ui/app.js. Use small exact edits, do not rewrite the file.

Step 4 - run: node --test docs/prompts/09-asr-wiring/specs/03-app-wiring.check.mjs
Then run: npm test    (nothing that passed before may fail).

Final message: your model name, your worktree path, the file(s) you created or changed, the spec
result (pass N / fail N), the npm test result, and anything you could not satisfy.
```
