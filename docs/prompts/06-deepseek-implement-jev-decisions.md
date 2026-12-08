# Prompt 6 — DeepSeek: optional Jev decision layer (context-aware odds, severity and decision outcomes)

Paste everything below the line into DeepSeek, then attach the files in section 1. Everything here is **optional and off by
default**: with the setting off, the app must behave **byte-for-byte as it does today**.

---

## Role

You are a senior JavaScript engineer working on **DispatchX**, a local Node.js + browser app (no build step) that adds airline
dispatch, crew rostering, maintenance, an IOC (operations control) inbox and a SimConnect ACARS tracker on top of Microsoft
Flight Simulator 2024. Implement the feature below **exactly to the contracts given**, with tests. Prefer small pure functions.
Do not refactor unrelated code.

If something in this brief contradicts the attached source files, **the source files win**: say so explicitly and adapt. If you
cannot satisfy a requirement, say which and why. Do not silently drop requirements.

## 0. Output format and rules

- For every file: **complete content** for new files; for existing files a **unified diff** (or the complete file if the diff
  would be larger). State the path above each block.
- ES modules, 2-space indent, single quotes, semicolons. No new npm dependencies (use the built-in `fetch`). No TypeScript, no bundler.
- Engine code is **pure and deterministic**: inject `rng` and a `provider`; never call `Math.random()`/`Date.now()` except as default
  argument values. **No network in tests** — use a fake provider / fake `fetch`.
- Tests: `node:test` + `node:assert/strict`, `tests/*.test.mjs`, run with `npm test` (currently **100 passing**, all must keep passing).
- UI is plain DOM template strings; **escape every dynamic string** (copy `esc` from `ui/ioc-panel.js`).
- Do **not** edit `docs/research/**` or `data/generated/**`.
- End your answer with a checklist mapping every acceptance criterion in section 7 to the file/test that proves it.

## 1. Files to attach

`engine/ops-events.js`, `engine/ops-execution.js`, `engine/ioc-monitor.js`, `engine/ioc.js`, `engine/ioc-events.js`,
`engine/maintenance.js`, `engine/maintenance-control.js`, `engine/career.js`, `engine/career-store.js`, `data/ops-scenarios.js`,
`bridge/server.mjs` (the `armIoc` function and the settings/API sections), `engine/live-schedule.js` (to copy how the AirLabs
API key is passed), `ui/app.js` (settings + dispatch + arm parts), `ui/ioc-panel.js`, `tests/ops-events.test.mjs`,
`tests/helpers.mjs`, `README.md`.

## 2. What Jev is (verified from TypeSafe's official API reference; do not assume more)

Jev (TypeSafe AI, "System One") is a hosted model that returns **typed decisions with probabilities**, not text. The user has a
**direct TypeSafe API key**, so call TypeSafe directly. Official reference: `https://docs.typesafe.ai/api` (OpenAPI spec:
`https://api.typesafe.ai/openapi.json`).

- **Endpoint:** `POST https://api.typesafe.ai/v1/systemone`, `Content-Type: application/json`, `Authorization: Bearer <key>`.
  `GET https://api.typesafe.ai/v1/models` lists model names and is the cheapest way to test a key (it sends no data to the model).
  Make the full URL configurable (`JEV_BASE_URL`, default the URL above) so a gateway could be substituted later; the answer
  shapes below are the same on the OpenRouter gateway but **paths, model ids and the error envelope differ** — do not build gateway
  support now, just keep the URL a constant.
- **Request:** `{ "model": "jev-latest", "state": <string|object|array>, "questions": { "<name>": <question>, ... } }`.
  Question types (field `type`):
  - `{"type":"noul","instructions":"..."}` → yes/no. (The word `boolean` is **not** a TypeSafe type and is rejected with 422.)
  - `{"type":"choice","instructions":"...","criteria":{"optionKey":"description|null", ...}}` (1–255 options).
  - `{"type":"score","instructions":"...","criteria":["lowest level", ..., "highest level"]}` (ordered, lowest first; use 2–10 levels).
  - Do not use `box` or images or the `TypeSafe-Danger-Zone-*` headers.
- **Response:** `{ "model": "...", "answers": { "<name>": ... }, "usage": {"input_tokens": n, "output_tokens": n} }`:
  - noul: `{ "type":"noul", "noul": 0..1 }` (P(yes); no confidence field)
  - choice: `{ "type":"choice", "choice":"<key>", "confidence":0..1, "probabilities":{"<key>":p,...} }` (sums to 1)
  - score: `{ "type":"score", "score":<fractional level index>, "confidence":0..1, "legend":{...}, "probabilities":{"0":p,...} }` (sums to 1)
- **Errors:** documented: 400 `{"detail": "<string>"|{...}}` and 422 `{"detail":[{"loc":[...],"msg":"...","type":"..."}]}`. A third-party
  guide reports 401/403 for a bad key, 429 (honour `Retry-After`; never retry more than once per call), 529 (overloaded). Treat **any**
  non-2xx as "fall back"; read the message from `detail` **or** `error.message` for the log; never include the request body or key.
- **Models:** `model` defaults to the floating alias `jev-latest`, overridable with env `JEV_MODEL`. A third-party guide says the pinned
  name `jev-1.13.0` also works although it is absent from `/v1/models`; this is **unverified** — implement `JEV_MODEL` so the user can
  pin, but do not hard-code a pinned name as the default. Always store the `model` string the API **returns** with every saved decision
  (the response model may differ from the alias sent).
- **Cost/limits:** output tokens are documented as currently free; input is cheap (a third party quotes ~$0.042 per million input
  tokens). Rate limit reported by a third party: ~80 requests/s. Neither is in the official reference: still cap calls (section 4.2).
- **Not stated by the vendor:** data retention, whether inputs are used for training, seeding/determinism, free credits, and whether
  new sign-ups are open (a third party reports they were paused in late September 2026; existing keys keep working). Therefore:
  treat answers as **non-repeatable**; save them when received; never retry in a loop; document the data-sharing disclosure (section 5).
- The probabilities are the **vendor's claim of calibration** and are unverified here. Hence the logging in section 4.4.

## 3. Principle: the engine proposes, Jev weights, the engine validates

Jev **never** decides legality or safety. The existing engine keeps all of: scenario applicability (season/region/aircraft),
the per-flight event budget and caps (`OPS_BUDGET`), mutual exclusions, severe cap, fuel/diversion/FTL numbers, MEL/NO_GO
semantics, and every `rng`-seeded roll. Jev only supplies **bounded weights** that the existing roll then uses. If Jev is off,
unreachable, slow (> 4 s), over its call budget, or returns anything invalid, **fall back silently to today's behaviour**
(and record `fallbackReason` for the UI).

## 4. Scope

### 4.1 Provider interface (new `engine/decision-provider.js`)

```js
// Pure helpers + the contract. No network here.
export const JEV_DEFAULT_MODEL = 'jev-latest';
export function buildQuestions({ scenarios, ctx })        // -> { key: question } using the templates below
export function parseAnswers(raw, questions)             // -> validated, normalised answers or null (never throws)
export function applyAdjustments({ scenarios, answers }) // -> { rateMultipliers, severityWeights, assisted }
```

`parseAnswers` must reject (return `null` for that answer, not throw) anything with wrong type, probabilities outside 0..1,
choice keys not in the question, probabilities that do not sum to 1 ±0.02, or non-finite numbers.

### 4.2 Bridge client (new `bridge/jev-client.mjs`)

`createJevClient({ apiKey, model, baseUrl, fetchImpl = fetch, timeoutMs = 4000, maxQuestionsPerCall = 25 })` → `{ decide({state, questions}) }`.
`decide` chunks `questions`, uses `AbortController` for the timeout, **never throws** (returns `{ ok:false, reason }`), makes **at
most 2 HTTP calls per flight arm**, never logs the key or the `Authorization` header, and never echoes the key in any
response/SSE/snapshot. Key sources, in order: env `TYPESAFE_API_KEY` / `JEV_API_KEY`, then the request header `X-Jev-Key` (the same
pattern as the AirLabs key in `bridge/server.mjs` — copy it). Add a `testJevKey()` that does `GET /v1/models` (no flight data sent) so the
settings card can show "key OK / rejected / unreachable" without making a decision call.

### 4.3 Where Jev is consulted (phase 1 = arm time only)

All calls happen **once, when a flight is armed** (`armIoc` in `bridge/server.mjs`), batched into the minimum number of requests,
and the answers are **saved with the armed flight** so a re-arm, bridge restart or SSE reconnect reuses them instead of calling again.

**A. Scenario plausibility → rate multiplier.** For every *applicable tier-1* scenario (after `scenarioApplies`), one `noul` question:
`"Given this flight situation, is it realistic for <scenario title> to occur on this flight?"`.
`rateMultiplier = clamp(p / 0.5, 0.25, 3)` (p = 0.5 is neutral). The multiplier scales that scenario's rate **before** the existing
budget scaling, so the total expected events per flight stays within `OPS_BUDGET`. Document in a comment that p is plausibility,
not frequency, which is why the multiplier is bounded.

**B. Severity → blended weights.** For each applicable scenario that has more than one severity, one `score` question with criteria
`["minor","moderate","severe"]` (lowest first). New weights = `0.5 × catalogue weights + 0.5 × Jev probabilities`, renormalised.
The single-severe cap still applies afterwards.

**C. Decision outcomes (the main payoff).** Add `data/ops-decision-outcomes.js` with, for these decisions only, a small table of
outcomes (each with `label`, `effects` such as `departureDelayMin [min,max]`, `tailSwap`, `defectResolved`, `costUsd`, and an
`ioc` message): `TECH_BLEED_PACK_MEL` (`DISPATCH_MEL`, `REQUEST_MAINT`), `TECH_APU_INOP`, `COMM_PAX_MISCONNECT_HOLD`,
`CREW_FDP_EXCEEDED`. When the pilot clicks one of these decisions, ask Jev **one `choice` question** whose options are that
decision's outcome keys and whose `state` includes the scenario, severity, delay so far and remaining duty time. Sample the
outcome with the **seeded rng** from the returned `probabilities` (not "take the top choice") so results vary but stay
reproducible for a saved decision. Without Jev (off/failed), use the table's own fixed `fallbackWeights`. These decisions stop
being "(advice only)" **only when an outcome table exists**; everything else remains advice-only exactly as today. Apply outcome
effects only through existing safe paths (delays → ops delay record; tail swap → existing Maintenance Control swap; defect
resolution → existing maintenance helpers). Outcome decisions are made at click time (the one place a second call is allowed);
save the sampled outcome with the message so a reload does not reroll it.

### 4.4 Calibration log (so the vendor claim can be checked)

Keep a bounded list `aiDecisionLog` (max 300 entries, newest last) in career state: `{ ts, kind:'plausibility'|'severity'|'outcome',
scenarioId, question, p (or probabilities), result }`. Add a tiny read-only table in the settings card: for the plausibility
questions, bucket p into 0–0.25 / 0.25–0.5 / 0.5–0.75 / 0.75–1 and show how often the event actually fired in each bucket. Add the
field to `createDefaultCareerState`, `getCareer` and `importCareerJson` with safe defaults, like `appliedOpsEventIds`.

### 4.5 State sent to Jev (privacy whitelist)

Build the `state` from an explicit whitelist object in one function `buildJevState(flight, ctx)`, and test that nothing else leaks:
airline/profile id, flight number, origin/destination ICAO, month, day/night, sector minutes, aircraft type, open defect titles and
ATA chapters (tail registrations are fine; **no pilot name, e-mail, career money, logbook or save file content**), delay so far,
remaining duty minutes, scenarios already fired this flight. A unit test must assert the JSON of `state` contains none of the keys
`pilot`, `name`, `email`, `simbriefUsername`, `airlabsApiKey`, `apiKey`, `logbook`, `balance`.

## 5. Settings, UI, docs

- Pilot settings (in `createDefaultCareerState().pilot`): `aiDecisions: false`, `jevApiKey: ''`. UI: a checkbox "Use Jev AI for
  context-aware event odds and decision outcomes (optional)", a password-type key field, a status line (`off`, `ready`, `fallback:
  <reason>`, `used on N events`), and the calibration table from 4.4.
- Events whose odds/severity/outcome were influenced by Jev get a visible **`AI-assisted`** badge with the p values in the details.
- README: a section stating exactly what is sent (the whitelist), that it goes to a third party (TypeSafe AI, `api.typesafe.ai`), that data
  retention and training-on-data terms are not stated in the vendor docs, that the feature is off by default, and how to turn it off.

## 6. Non-goals

No Jev calls in flight or per telemetry sample. No Jev control over fuel, diversion ranking, FTL limits, MEL legality, GSX, or
anything safety-numeric. No image inputs. No new npm dependency. No change to `docs/research/**`.

## 7. Acceptance criteria

1. With `aiDecisions` off (default), `scheduleOpsEvents` and the armed schedule are **identical** to current output for the same
   seed (add a regression fixture test comparing against output produced by the committed code).
2. No HTTP call is made when the setting is off, when there is no key, or when no scenario applies; `fetch` is never touched in tests
   (fake it) and a test proves the fake was not called.
3. `parseAnswers` returns `null` for each malformed case listed in 4.1 and never throws; a malformed answer for one question does
   not discard the other questions' valid answers.
4. Rate multipliers are clamped to 0.25–3; with every `p = 0.5` the schedule equals the Jev-off schedule; the mean events per flight
   over 2,000 seeded flights stays within ±15 % of `OPS_BUDGET.expectedEventsPerFlight.normal` for both extreme answer sets
   (all p = 0.05 and all p = 0.95).
5. Severity blend: weights are renormalised, sum to 1, and the one-severe-per-flight cap still holds across seeds.
6. A Jev timeout, HTTP error, invalid JSON, or an aborted request falls back to today's behaviour with `fallbackReason` set, makes at
   most 2 calls per arm, and never throws out of the bridge.
7. Re-arming the same flight (and a bridge restart simulation) reuses the saved answers: the fake provider call count stays at its
   first value and the schedule is identical.
8. Decision outcomes: for a table-backed decision the outcome is sampled from the returned probabilities with the seeded rng (test
   with two seeds → different outcomes possible, same seed → same outcome), is saved with the message, and applies effects only
   through the existing safe paths; with Jev off the `fallbackWeights` are used; decisions without a table remain "(advice only)".
9. The API key never appears in any snapshot, SSE event, saved career JSON export from the bridge, log line or error message
   (test by serialising everything the bridge returns after a failing call with a recognisable fake key).
10. `buildJevState` contains only whitelisted fields (test from 4.5).
11. `aiDecisionLog` is bounded to 300, survives `importCareerJson`/`getCareer` with defaults, and the calibration buckets compute
    correctly in a unit test.
12. UI: the settings controls, the `AI-assisted` badge and the calibration table render with all dynamic strings escaped.
13. `npm test` passes (100 existing + your new tests); `node tools/build-ops-catalogue.mjs` still reproduces the committed seed.

## 8. Report back

1. The acceptance checklist (criterion → file/test).
2. Where armed Jev answers are persisted and why a restart cannot reroll them.
3. Any place the brief conflicted with the source files, and what you did.
4. Anything about the Jev API shape that you had to assume beyond section 2 (list each assumption).
