# ASR wiring 02 - reading a submission from the DOM

Create `ui/asr-dom.js` exporting `readAsrSubmission(button, root)`. `button.dataset.asrFile` is `legId|eventId` (split on the LAST pipe); the narrative is the `.value` of the element in `root.querySelectorAll('[data-asr-narrative]')` whose `dataset.asrNarrative` equals the event id. Returns `{ legId, eventId, narrative }`, or `null` when the button data is unusable or no matching textarea exists. Never throws on missing arguments. About 12 lines.

## Prompt to give the model (use exactly as is)

```
You are working on DispatchX, a plain Node.js ES-module project (no dependencies, no build step).
The ONLY repository to use is D:\MSFS2024_Addons\DispatchX (branch weather-events).
Do not use C:\Users\Jolala\DispatchX or any other clone. Do not edit anything in D:\MSFS2024_Addons\DispatchX itself.

Your task is ASR wiring task 02: reading a safety-report submission from the page.

Step 1 - make YOUR OWN worktree. Other models are doing this same task at the same time in
their own worktrees, so the folder name must be unique to you:
  - Take your own model name, lower-case it, and keep only letters, digits and dashes
    (for example "Qwen4 35B-A3B" becomes qwen4-35b-a3b). Call that MODELTAG.
  - Your worktree folder is D:\dispatchx-w02-MODELTAG and your branch is w02-MODELTAG.
  - First check that D:\dispatchx-w02-MODELTAG does not already exist. If it exists, STOP and tell me
    - do not reuse it, delete it, or write into it.
  - From D:\MSFS2024_Addons\DispatchX run:
      git worktree add -b w02-MODELTAG D:/dispatchx-w02-MODELTAG weather-events
    (with MODELTAG replaced by your tag), then cd into D:\dispatchx-w02-MODELTAG.
  - Write files ONLY inside your own worktree. Never write to another dispatchx-* folder.
    Do not commit, push, or touch the main checkout.

Step 2 - read these in full from inside your worktree:
  docs/prompts/09-asr-wiring/02-dom.md
  docs/prompts/09-asr-wiring/specs/02-dom.spec.mjs   (the spec; do not edit it)
  ui/asr-view.js                                (it renders the data-asr-file button and data-asr-narrative textarea you will read)
If any of these is missing, STOP and tell me. Do not guess what the spec says.

Step 3 - create ONE new file, ui/asr-dom.js, that makes the spec pass. Keep it small and pure: no extra exports, no console output, and it must work with plain objects (the spec uses fake elements, there is no browser).

Step 4 - run: node --test docs/prompts/09-asr-wiring/specs/02-dom.spec.mjs
Then run: npm test    (nothing that passed before may fail).

Final message: your model name, your worktree path, the file(s) you created or changed, the spec
result (pass N / fail N), the npm test result, and anything you could not satisfy.
```
