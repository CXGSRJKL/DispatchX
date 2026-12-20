# Prompt 8 - Safety reports (ASR) on flight-data events: test-first coding tasks

A real feature for DispatchX, split into five small coding tasks for benchmarking models. Each task is a single new file of
10-30 lines with a ready-made spec (`node:test`) that is the contract. Nothing here is a bug hunt: the model writes new
code, and the spec scores it objectively.

**The feature.** After a flight, the FDM message already says "PLEASE SUBMIT A SAFETY REPORT" for reportable (WARNING)
events. This adds the missing action: the pilot files a short safety report per warning event and earns 1 point of credit
(a "just culture" reward for reporting), recorded on the logbook entry, in the career stats and in the IOC inbox.

**Stages.** Tasks 01, 02, 03 and 05 are independent and can run in parallel, in any order. Task 04 builds on 01-03 and
runs after their winners are merged. The final wiring into `ui/app.js` (the form, the career update, a settings-free
change) is done by Claude, not benchmarked.

**Running a task.** Give the whole task file as the prompt. Each model creates its own random worktree (see its Setup
section), makes the spec pass, and reports. Local model: `llama-server -m <qwen>.gguf --n-cpu-moe 32 -fa on -c 65536`,
temperature 0.2-0.3. Each task needs well under 20k tokens of context.

**Scoring (done by Claude afterwards).** 1) spec pass/fail count; 2) `npm test` unaffected; 3) code review: purity (no
mutation), no extra exports, escaping, length and clarity against the reference size; 4) whether the final report was
honest about anything unsatisfied. The best implementation of each task is merged; every `bench-*` worktree and branch is
then removed.

| # | Task | Creates | Spec | Depends on |
|---|------|---------|------|------------|
| 01 | [01-narrative](01-narrative.md) | `engine/asr-narrative.js` | `specs/01-narrative.spec.mjs` | none |
| 02 | [02-reportable](02-reportable.md) | `engine/asr-events.js` | `specs/02-reportable.spec.mjs` | none |
| 03 | [03-credit](03-credit.md) | `engine/asr-credit.js` | `specs/03-credit.spec.mjs` | none |
| 04 | [04-career](04-career.md) | `engine/asr-career.js` | `specs/04-career.spec.mjs` | stage-1 winners (asr-narrative.js, asr-events.js, asr-credit.js) merged |
| 05 | [05-view](05-view.md) | `ui/asr-view.js` | `specs/05-view.spec.mjs` | none |
