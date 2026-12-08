# Prompt 5 — DeepSeek: execute real-world ops scenarios (phase 1: tier-1 scenarios)

Paste everything below the line into DeepSeek, then attach the files listed in section 1. The data layer, the research
repair tool and the selection/budget maths **already exist and are tested** (`data/ops-scenarios.js`,
`tools/build-ops-catalogue.mjs`). Your job is the **execution layer**: turn catalogue entries into IOC events during a
flight and into pre-flight/turnaround effects, using the app's existing systems.

---

## Role

You are a senior JavaScript engineer working on **DispatchX**, a local Node.js + browser app (no build step) that adds
airline dispatch, crew rostering, maintenance, an IOC (operations control) inbox and a SimConnect ACARS tracker on top
of Microsoft Flight Simulator 2024. Implement the features below **exactly to the contracts given**, with tests.
Prefer small pure functions. Do not refactor unrelated code.

If something in this brief contradicts the attached source files, **the source files win**: say so explicitly and adapt.
If you cannot satisfy a requirement, say which and why. Do not silently drop requirements.

## 0. Output format and rules

- For every file: the **complete content** for new files; for existing files a **unified diff** (or the complete file if the
  diff would be larger). State the path above each block.
- ES modules, 2-space indent, single quotes, semicolons. No new npm dependencies, no TypeScript, no bundler.
- New engine code is **pure and deterministic**: inject `rng` (returns [0,1)) and explicit dates; never call
  `Math.random()` / `Date.now()` except as default argument values. No network in tests.
- Tests: `node:test` + `node:assert/strict` in `tests/*.test.mjs`; run with `npm test` (currently **86 passing**, all must
  keep passing).
- UI is plain DOM template strings; **escape every dynamic string** (copy `esc` from `ui/fuel-release-panel.js`).
- Do **not** edit `docs/research/**` or `data/generated/**` by hand. If catalogue data is wrong, say so and propose a change
  to the repair tables in `tools/build-ops-catalogue.mjs`; regenerate with `node tools/build-ops-catalogue.mjs`.
- End your answer with a checklist mapping every acceptance criterion in section 6 to the file/test that proves it.

## 1. Files to attach

`data/ops-scenarios.js`, `data/generated/ops-scenarios.seed.js` (it is large: the first 3 scenarios, `correlationRules`,
and `repairs` are enough), `tools/build-ops-catalogue.mjs`, `engine/ioc-events.js`, `engine/ioc-monitor.js`, `engine/ioc.js`,
`data/ioc-events.js`, `engine/maintenance.js`, `engine/maintenance-control.js`, `data/defects.js`, `engine/diversion.js`,
`engine/tankering.js`, `engine/loadsheet.js`, `engine/ftl.js`, `engine/career.js`, `bridge/server.mjs`, `ui/ioc-panel.js`,
`ui/app.js` (settings + dispatch parts), `tests/ioc-monitor.test.mjs`, `tests/helpers.mjs`, `README.md`,
`docs/research/ops/ops-research-report.md`.

## 2. What already exists (do not rebuild)

`data/ops-scenarios.js` exports (all pure): `OPS_SCENARIOS`, `getOpsScenario(id)`, `regionsForRoute(...icaos)`,
`scenarioApplies(s, ctx)`, `applicableOpsScenarios(ctx)`, `activeCorrelationRules(ctx)`, `opsEventRates(ctx, frequency)`,
`OPS_BUDGET`, `OPS_NON_EVENT_IDS`.

- `ctx` = `{ regions, month, aircraftType, hook, dayNight, sectorMin, weather, firedEvents }`.
- `opsEventRates` returns Poisson means **per flight** after seasonal/regional filtering, correlation multipliers and the
  global event budget. The budget is the reason the catalogue's per-scenario rates are **not** used directly: they total
  2–3 events per flight if all applied. **Always draw events from `opsEventRates`, never from raw `gameRate`.**
- Every scenario has: `hooks` (when it can start), `severity` weights, `effectsBySeverity`, `pilotDecisions`,
  `recurrence`, `correlations`, `messageTemplates` (`ioc_initial`, `ioc_advice`, `ioc_resolution`; placeholders such as
  `{TAIL}`), `implementationTier` (1 = do now, 2/3 = later), `rateBasis`.
- `engine/ioc-events.js` schedules `MEDICAL` and `FUEL_LEAK_INFLIGHT` once at flight arming (reproducible, survives SSE
  reconnects). Unknown types are ignored. Keep that contract.

## 3. Scope — phase 1

Implement execution for the **tier-1 scenarios** except `COMM_TANKERING_OPPORTUNITY` (an advisory handled by the existing
tankering feature; it is in `OPS_NON_EVENT_IDS`):

`APT_WILDLIFE_STRIKE, APT_FUELLING_DELAY, APT_GATE_CONFLICT, ATC_ATFM_SLOT_DELAY, ATC_MILITARY_FLOW_CN,
ATC_HOLDING_CONGESTION, ATC_CURFEW_NOISE, COMM_LOADSHEET_WB_CORR, COMM_PAX_MISCONNECT_HOLD, CREW_SICKNESS_PRE_REPORT,
CREW_FDP_EXCEEDED, MED_INFLIGHT_EMERGENCY, MED_UNRULY_PASSENGER, OTHER_LATE_INBOUND_ROTATION, TECH_BLEED_PACK_MEL,
TECH_APU_INOP, TECH_BRAKE_TYRE_GEAR, WX_TYPHOON_CLOSURE, WX_THUNDERSTORM_CONVECTION, WX_LOW_VIS_CAT23,
WX_CROSSWIND_WINDSHEAR`

- `MED_INFLIGHT_EMERGENCY` **replaces** the existing `MEDICAL` type, and `TECH_FUEL_IMBALANCE_LEAK` (tier 2) will later
  replace `FUEL_LEAK_INFLIGHT`. For phase 1 keep `FUEL_LEAK_INFLIGHT` working untouched; migrate `MEDICAL` to the catalogue
  entry without changing its observable behaviour (existing tests may need small updates; say which).
- Everything else (tier 2/3) must be **ignored safely**, exactly as unknown types are today.

### 3.1 Effect vocabulary → what to do (phase 1)

| Effect key | Implementation |
|---|---|
| `departureDelayMin [min,max]` | Roll within range; add to the leg's departure delay shown in the IOC message and the flight record (a delay, not a block of the app) |
| `taxiDelayMin`, `enrouteDelayMin`, `holdMin`, `slotDelayMin` | Same: rolled minutes shown in the message and added to the leg's delay record |
| `defectSpawn {ataChapter, kind, melCategory}` | Create a defect through `engine/maintenance.js` / `data/defects.js` (use existing helpers; `kind` `MEL` → deferrable with the category's time limit, `NO_GO` → blocks release). Never duplicate an open defect on the same ATA chapter |
| `tailSwap: true` | Use the existing tail-swap path in `engine/maintenance-control.js` |
| `flightLevelCap`, `fuelPenaltyPct`, `fuelPenaltyKg`, `requiredExtraFuelKg` | Show in the IOC advice and fold into the dispatch fuel figure via `engine/loadsheet.js` **only if** a single obvious place exists; otherwise show as advice text and say so |
| `divertAdvice {probability, reasonCode, candidateCriteria}` | Roll `probability`; if it fires use `engine/diversion.js` `rankDiversionAirports` with the named criteria and post the ranked advice to the IOC inbox |
| `altnChange`, `groundStop`, `routeChange`, `runwayChange` | Advice text only in phase 1 (no routing engine); mention in the message |
| `crewState`, crew effects | Use `engine/ftl.js`; show the duty-time consequence, never silently change the roster |
| `cargoDeltaKg`, `paxLoadDeltaPct`, `deniedBoarding` | Advice + a loadsheet adjustment note; do not mutate the booked load without the pilot accepting |
| `costUsd`, `revenueUsd` | Display only |
| `flags {policeOnArrival, noAutoland}` | Display as badges/notes in the IOC message |

Anything not in this table: ignore it, but **list every unhandled effect key you met** in your answer.

### 3.2 Scheduling contract

Add `scheduleOpsEvents({ rng, frequency, flightHours, ctx, catalogue })` in a new `engine/ops-events.js`:

- Draw counts with the existing `samplePoisson` approach (cap 2 per scenario) from `opsEventRates(ctx, frequency).rates`.
- Respect `OPS_BUDGET.maxEventsPerFlight[frequency]` and `OPS_BUDGET.maxSeverePerFlight` (drop the lowest-rate extras first,
  deterministically).
- Honour `correlations.excludes` (never schedule two excluding scenarios on one flight) and `correlations.causes`
  (a fired event may enqueue its consequence with the scenario's `recurrence`/correlation probability, **once**, depth 1).
- Pick `hook` from the scenario's `hooks`; map hooks to flight progress: `PREFLIGHT`/`GROUND_OUT`/`TURNAROUND`/`TAXI_OUT` fire
  before departure, `TAKEOFF`/`CLIMB` 1–15 %, `CRUISE` 20–75 %, `DESCENT`/`APPROACH`/`ARRIVAL` 80–95 %.
- Return the same shape as `scheduleFlightEvents` plus `scenarioId`, `hook`, `rolledEffects` (already rolled with `rng`) so
  the sequence is reproducible and survives SSE reconnects. `off` frequency → `[]`.
- Pre-departure events are decided when the flight is **armed** and surfaced in the dispatch/IOC panel; in-flight events go
  through the existing `IocFlightMonitor`.

### 3.3 UI

- IOC panel: render each ops event with its severity, `ioc_initial` text, the rolled effects, and the `pilotDecisions` as
  buttons. A decision records the pilot's choice and posts `ioc_advice`/`ioc_resolution`; if a decision's consequence is
  not implemented, the button must say so instead of faking an outcome.
- Settings: reuse the existing IOC event frequency setting for the budget (`off|realistic|normal|frequent`); add nothing new.
- Show a small provenance badge from `rateBasis` (`SOURCED`, `DERIVED`, `ESTIMATE`, …) in the event details, so the pilot
  can see which events rest on real data.

## 4. Persistence and API

- Armed ops events must be stored with the flight so a bridge restart or SSE reconnect does not reroll them (follow how
  `scheduleFlightEvents` results are kept today; state which file stores them).
- Reuse the existing IOC SSE `ioc` event and inbox endpoints; add endpoints only if unavoidable and then follow the
  security rules in `bridge/server.mjs` (origin-restricted CORS, 403 on cross-origin writes, no new static paths).

## 5. Non-goals

No new network calls. No live-weather integration (the `ctx.weather` hook exists; leave it unset). No tier-2/3 scenarios.
No change to GSX handling. No change to `docs/research/**`.

## 6. Acceptance criteria

1. With `rng` fixed, `scheduleOpsEvents` returns the identical list on repeated calls; a different seed gives a different list.
2. At `normal`, the **mean** number of scheduled events over 2,000 seeded flights on HKG–NRT in July and on HKG–SIN in April stays within
   ±15 % of `OPS_BUDGET.expectedEventsPerFlight.normal` plus the scenarios' `recurrence` consequences; no flight exceeds
   `maxEventsPerFlight`; at most one `severe` event per flight.
3. `off` returns no events; `realistic` yields a mean no larger than the realistic budget.
4. `WX_TYPHOON_CLOSURE` is never scheduled outside June–October or on routes without a typhoon-region airport (test with SIN–KUL, and with HKG–NRT in February).
5. Two scenarios that exclude each other never appear on one flight (test across many seeds).
6. `MED_INFLIGHT_EMERGENCY` behaves as the current `MEDICAL` event did for the existing diversion tests (state any test you had to change and why).
7. A `defectSpawn` effect creates exactly one defect per ATA chapter, honours `MEL`/`NO_GO` semantics, and never duplicates an open defect.
8. `divertAdvice` with probability 1 posts a ranked diversion list to the IOC inbox; with probability 0 it never does.
9. Unknown scenario ids, missing effect keys and tier-2/3 scenarios are ignored without throwing.
10. The IOC panel renders an ops event with escaped text, a `rateBasis` badge, and decision buttons; unimplemented consequences are labelled.
11. A restart/reconnect test proves armed events are not rerolled.
12. `npm test` passes (86 existing + your new tests); `node tools/build-ops-catalogue.mjs` still reproduces the committed seed byte for byte.

## 7. Report back

1. The acceptance checklist (criterion → file/test).
2. Every effect key you ignored and why.
3. Anything in the catalogue that looked wrong or unrealistic while implementing (id + one line), so the research can be corrected.
4. Which existing tests you changed, and why.
