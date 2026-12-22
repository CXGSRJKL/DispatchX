# Prompt 7 — Review tasks (benchmark: Qwen and other models) for the `weather-events` PR
The branch bundles four features (Jev decision layer, traffic-aware congestion, flight-data monitoring, weather-aware
events; about 4,900 changed lines). It is split here into **10 independent review tasks**, each sized to fit a 64k-token
context with room to think (each reads at most about 1,300 lines). Run them one at a time with a fresh context.

**Benchmark use.** The same task file is given unchanged to each model being compared. Each model creates its own random
worktree and branch (`bench-<random>`, see the Setup section of each task), writes its findings there, and reports the
path. Compare the findings files, adopt the best, then remove every `bench-*` worktree and branch (`git worktree remove
--force <path>`, `git branch -D bench-<id>`, `git worktree prune`). Findings are never merged back.

Local model setup (llama.cpp): `llama-server -m <qwen>.gguf --n-cpu-moe 32 -fa on -c 65536`. Use a low temperature
(0.2-0.3) and let it use its tools to read files by line range. Paste one task file as the whole prompt.

| # | Task | Reads | Approx lines |
|---|------|-------|--------------|
| 01 | [01-weather-conditions](01-weather-conditions.md) | engine/weather-conditions.js, tests/weather-conditions.test.mjs | ~380 |
| 02 | [02-traffic-density](02-traffic-density.md) | engine/traffic-density.js, tests/traffic-density.test.mjs | ~280 |
| 03 | [03-fdm-detector](03-fdm-detector.md) | engine/flight-data-events.js, data/fdm-limits.js, tests/flight-data-events.test.mjs | ~700 |
| 04 | [04-simconnect-buffers](04-simconnect-buffers.md) | bridge/simconnect-client.mjs | ~330 |
| 05 | [05-monitor-gates](05-monitor-gates.md) | engine/ioc-monitor.js, tests/ioc-monitor.test.mjs | ~530 |
| 06 | [06-ops-scheduling](06-ops-scheduling.md) | engine/ops-events.js, tests/ops-events.test.mjs | ~420 |
| 07 | [07-bridge-arm](07-bridge-arm.md) | bridge/server.mjs, tests/weather-conditions.test.mjs, tests/traffic-density.test.mjs | ~350 |
| 08 | [08-jev-layer](08-jev-layer.md) | engine/decision-provider.js, bridge/jev-client.mjs, data/ops-decision-outcomes.js, tests/jev-decisions.test.mjs | ~700 |
| 09 | [09-career-fdm](09-career-fdm.md) | engine/career.js, data/defects.js, engine/maintenance.js, engine/ioc.js | ~380 |
| 10 | [10-ui-escaping](10-ui-escaping.md) | ui/fdm-view.js, ui/ioc-panel.js, ui/ai-settings.js, ui/app.js | ~450 |

## After the runs

Every model's findings are leads, not verdicts. Bring each worktree's `docs/review/*.md` back to Claude: each finding is reproduced against the
code before anything is changed, and anything it cannot reproduce is discarded. The review files are working notes; do not
commit them unless you want the record.
