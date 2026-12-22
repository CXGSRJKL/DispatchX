# Prompt 9 - Wiring the safety report into the app (benchmark)

The safety-report engine (`engine/asr-*.js`) and panel renderer (`ui/asr-view.js`) exist and are tested, but nothing in the
app uses them. This wires them into the Logbook tab, split into three small tasks for benchmarking. Everything testable is
pulled out of `ui/app.js` into small pure modules so a spec can score it.

Run the three in order: 01 and 02 are independent of each other; 03 needs both merged first. Give each model the exact
prompt in the task file (no placeholders to fill in): every model makes its own `D:\dispatchx-w<task>-<modeltag>` worktree.

Scoring: spec pass/fail, `npm test` unaffected, diff size, then Claude's review and a real browser test of the Logbook tab
after the final merge.

| # | Task | Creates / edits | Spec |
|---|------|-----------------|------|
| 01 | [01-actions](01-actions.md) | `ui/asr-actions.js` | `specs/01-actions.spec.mjs` |
| 02 | [02-dom](02-dom.md) | `ui/asr-dom.js` | `specs/02-dom.spec.mjs` |
| 03 | [03-app-wiring](03-app-wiring.md) | `ui/app.js` (edit) | `specs/03-app-wiring.check.mjs` |
