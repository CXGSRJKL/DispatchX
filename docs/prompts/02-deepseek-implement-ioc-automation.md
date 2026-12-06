# Prompt 2 — DeepSeek: implement automated engineering + IOC (ad-hoc events, tankering)

Use this **after** Gemini's research (`docs/research/*`). Paste everything below the line into DeepSeek, then attach the
files listed in section 1 and the four research files. If the research is not ready, still run it: every data file below
has a stub fallback, and the real data can be swapped in later without code changes.

---

## Role

You are a senior JavaScript engineer working on **DispatchX**, a local Node.js + browser app (no build step) that adds
airline dispatch, crew rostering and a SimConnect ACARS tracker on top of Microsoft Flight Simulator 2024. Implement the
features below **exactly to the contracts given**, with tests. Prefer small pure functions. Do not refactor unrelated code.

If something in this brief contradicts the attached source files, **the source files win**: say so explicitly and adapt,
rather than guessing. If you cannot satisfy a requirement, say which and why. Do not silently drop requirements.

## 0. Output format

- For every file: the **complete new content** for new files, and for existing files a **unified diff** (or complete file if
  the diff would be larger than the file). State the path above each block.
- Use ES modules, 2-space indent, single quotes, semicolons. No new npm dependencies. No TypeScript, no bundler, no JSX.
- New engine code must be **pure and deterministic**: take an injectable `rng` (a function returning [0,1)) and explicit
  dates; never call `Math.random()` or `Date.now()` except as a default argument value.
- Tests use `node:test` + `node:assert/strict`, live in `tests/*.test.mjs`, and run with `node --test tests/*.test.mjs`
  (the existing `npm test`). **All 36 existing tests must keep passing.** Never touch the network in tests.
- UI code is plain DOM: render with template strings into a root element; **escape every dynamic string** (copy the `esc`
  helper pattern from `ui/fuel-release-panel.js`). Panels are modules exporting `renderXPanel(root, ctx)`.
- End your answer with a checklist mapping each acceptance criterion in section 7 to the file/test that proves it.

## 1. Files to attach (so you can see the real contracts)

`engine/maintenance.js`, `data/defects.js`, `engine/career.js`, `engine/career-store.js`, `engine/loadsheet.js`,
`engine/fuel-release.js`, `engine/acars-tracker.js`, `engine/profile.js`, `bridge/server.mjs`,
`bridge/simconnect-client.mjs`, `ui/app.js` (the dispatch tab and settings parts), `ui/maintenance-panel.js`,
`ui/fuel-release-panel.js`, `tests/maintenance.test.mjs`, `tests/helpers.mjs`, `README.md`, and a sample profile
`profiles/cathay-a321neo.json` (it is large: the keys `airports`, `fleets` and one rotation are enough), plus
`docs/research/*`.

## 2. Architecture you must respect

- `engine/` = pure logic shared by browser and Node. `ui/` = browser modules. `bridge/` = Node server (HTTP + SSE) that
  talks to the simulator through SimConnect. `data/` = static data modules. `profiles/*.json` = airline profiles.
- State is a **career** object per airline profile. Per-tail state lives on the entries of `state.fleetState[]`.
  Persistence is automatic: the UI calls `persistState()` after mutating `state`; the store saves to localStorage and
  POSTs to the bridge. New persisted fields must be **optional with defaults**, normalised in
  `createDefaultCareerState()` and `importCareerJson()` so old saves load.
- The bridge streams `state`, `status` and `pirep` SSE events. Payload shape today:
  `{ bridgeOnline, demoActive, simStatus, tracker, fuelRelease }`. Add new keys; do not rename existing ones.
- The ACARS tracker (`AcarsFlightTracker`) ingests telemetry samples
  `{ timestampMs, lat, lon, altFt, aglFt, gsKt, iasKt, vsFpm, hdgDeg, onGround, parkingBrake, enginesRunning,
  fuelWeightKg, simRate, aircraftTitle, paused }` and exposes `getSnapshot()` with `phase`
  (`IDLE|PREFLIGHT|TAXI_OUT|CLIMB|CRUISE|DESCENT|APPROACH|TAXI_IN|ON_BLOCKS`), `armedFlight`, `oooi`, `fuel`, `telemetry`
  (includes `progressPct`, `distToDestNm`, `fuelWeightKg`) and `completedPirep`. A PIREP has `diverted`, `destIcao` of the
  airport actually used (resolved only among the profile's own airports within 25 nm), `fuelBurnKg`, `onTime`, `remarks`.
- Existing maintenance API (keep it, build on it): `rollPostFlightDefects`, `attemptFix`, `deferDefect`,
  `signMaintenanceRelease`, `evaluateAircraft(aircraft, dateStr)` →
  `{ status: SERVICEABLE|ACTION_REQUIRED|RELEASE_REQUIRED|RELEASED|AOG, defects, blockers, open, deferred, techDelayMin,
  release, effects, dispatchable }`, plus `MX_STATUS`, `MEL_CATEGORY_DAYS`, `withMaintenance`. `recordCompletedFlight(state,
  pirep, profile, { rng })` already rolls post-flight defects once per leg (guarded by `completedLegIds`).
- `buildDispatchRelease({ profile, leg, aircraft, demand, extraFuelKg, pilotProfile, useLegacyKti, maintenance })` computes
  the loadsheet. `extraFuelKg` is clamped to 2,500 kg in steps of 50. `release.fuel` has `tripFuelKg, contingencyFuelKg,
  alternateFuelKg, finalReserveKg, extraFuelKg, taxiFuelKg, takeoffFuelKg, landingFuelKg, blockFuelKg, maxFuelKg,
  mxPenaltyKg`. The fuel-release sign-off uses `release.fuel.blockFuelKg` as the final fuel on board.
- Profile airports are keyed by IATA with fields `iata, icao, name, city, country, region, lat, lon, utcOffset, altn,
  gates, taxiOut, taxiIn, metricAirspace, avgBagKg*`. There is **no** runway, ARFF or fuel-price data yet.
- Node server is HTTP + SSE only (no websockets). Cross-origin writes are already rejected; keep that.

## 3. Task A — Automated engineering ("Maintenance Control"): no micro-management

The user does **not** want to click "attempt fix", "defer" or "sign release". Engineering must run **automatically** and
only **communicate** results.

**A1. Engine (`engine/maintenance-control.js`, new).**
- `runMaintenanceControl(aircraft, { rng, dateStr, policy })` → `{ aircraft, messages }`. Policy defaults:
  - New `OPEN` MEL defect: try up to `policy.melAttempts` (default 2) `attemptFix` calls; accumulate technical delay; if
    still not fixed → **auto-defer** (`deferDefect`) and **auto-sign** the release (`signMaintenanceRelease`, signer
    `"Maintenance Control"`), unless the combined deferred set would be non-dispatchable.
  - New `NO_GO` defect: up to `policy.noGoAttempts` (default 3) attempts. If still not fixed → the aircraft is **AOG**:
    set `aogUntilDate = dateStr + N days` where N is random in `policy.aogDays` (default `[1,3]`, "awaiting parts").
  - Defects that already have a `watch` entry still follow the existing recurrence rules (leave that logic untouched).
- `advanceMaintenance(fleetState, dateStr, { rng })` → `{ fleetState, messages }`: when the sim date reaches
  `aogUntilDate`, the defect is rectified (counts as a fix, goes on watch) and the tail returns to service; when a
  deferred MEL is **expired** or due today, engineering auto-attempts a fix (up to `melAttempts`); if it fails, the tail is
  AOG for `aogDays`. Call it whenever the sim date changes and at app start.
- `findReplacementTail(fleetState, reg, { station, dateStr, variantPreference })` → a dispatchable tail at the same
  station (prefer the same variant) or `null`.
- All of this is deterministic given `rng`. Extend `evaluateAircraft` (backwards compatible) so `AOG` also results from
  `aogUntilDate > dateStr`, with a blocker text `"awaiting parts until <date>"`.
- Hook it in: call `runMaintenanceControl` for the flown tail inside `recordCompletedFlight` (after
  `rollPostFlightDefects`), keeping the once-per-leg guard.

**A2. Messages.** Add `opsMessages` to the career (array, newest first, capped at 100). Every automatic action produces a
message: `{ id, dateStr, source: 'MX', severity: 'INFO'|'ADVISORY'|'WARNING'|'CRITICAL', reg, title, body, read: false }`.
Mandatory messages: defect found and rectified (INFO), deferred with category/due date/restrictions (ADVISORY), tail AOG
with return date and replacement suggestion (CRITICAL), MEL expiring within 2 days (WARNING), repeat defect (WARNING),
aircraft swapped (ADVISORY).

**A3. Dispatch behaviour.** When the planned tail is not dispatchable, the Dispatch tab **auto-swaps** to
`findReplacementTail` (set `ui.overrideTailReg`), posts an "aircraft swap" message, and only blocks Arm ACARS / fuel
release if no tail is available (then show a clear "no serviceable aircraft at this station" notice).

**A4. UI.** Add a setting **Engineering mode: Automatic (default) | Manual**. In Automatic mode `ui/maintenance-panel.js`
becomes **read-only** ("Maintenance Control": status badge, deferred items with due dates and restrictions, technical
delay, recent messages) with **no** fix/defer/sign buttons. Manual mode keeps the existing buttons and behaviour exactly.

## 4. Task B — IOC (Integrated Operations Control)

### B0. Shared model and inbox
- `engine/ioc.js` (new): message factory `makeMessage({ source: 'IOC'|'MX', severity, title, body, reg?, flight?, actions? })`,
  a ring-buffer `pushMessages(opsMessages, newMessages)` (cap 100), `unreadCount`, `markRead`.
- UI: new module `ui/ioc-panel.js` exporting `renderIocPanel(root, ctx)`; show an **"Ops Control" inbox card at the top of
  the Dispatch tab** and an **unread badge in the header**. Messages render in ACARS telex style (monospace, upper case
  body). Severity colours reuse existing badge classes (`badge-neutral|badge-warn|badge-danger|badge-success`). CRITICAL
  messages have an **Acknowledge** button; others are marked read when the card is viewed. No modal popups.
- Settings: **IOC events: Off | Realistic | Normal (default) | Frequent**, **Tankering: Auto (default) | Advise only |
  Off**, **Apply fuel leak to simulator: Off (default) | On** (experimental).

### B1. Fuel prices and tankering
- Data module `data/fuel-prices.js` exporting `FUEL_PRICES = { asOf, unit: 'USD_per_kg', baseline: {...}, airports: { ICAO:
  { iata, usdPerKg|null, indexVsBaseline, basis, confidence } } }`, generated from `docs/research/fuel-prices.seed.json`
  (convert JSON → module, keep keys). If the research file is missing, ship a stub covering the Cathay airports with a
  uniform baseline and a clear `"STUB"` flag, and show a one-time WARNING message "fuel price data is placeholder".
  Add `getFuelPrice(icao, { profile })` with fallback order: profile override (`profile.fuelPrices?.[icao]`) → dataset →
  `null`. Add `isFuelPriceDataStale(asOf, todayStr, staleDays)` (default from research, else 90).
- Pure `engine/tankering.js`: `evaluateTankering({ origPriceUsdPerKg, destPriceUsdPerKg, flightHours, nextSectorFuelNeedKg,
  maxExtraKg, burnPenaltyPerHour, minSavingUsd, carryFraction })` →
  `{ recommended, extraFuelKg, netSavingUsd, breakEvenRatio, reasons[] }`.
  Model: carrying X extra kg for T hours burns `X·p·T` extra (p = burn penalty per flight hour, default from research,
  otherwise 0.03); the rest, `X·(1 − p·T)`, replaces fuel that would be bought at the destination:
  `net = X·(1 − p·T)·Pdest − X·Porig`. Recommend only if `Pdest/Porig > 1/(1 − p·T)` **and** `net ≥ minSavingUsd`. Round
  X to 50 kg. Cap X by: the next sector's trip+contingency need (never carry more than the return leg needs), remaining
  tank capacity, MTOW headroom and **MLW headroom at destination**; if any cap binds, report it in `reasons`.
- Wire into `buildDispatchRelease` through a **new optional parameter `tankerFuelKg`** that is added to takeoff, landing
  and block fuel, shown as its own line **"Tankering (IOC)"**, **separate from the captain extra fuel and not subject to
  the 2,500 kg clamp**, but still subject to the existing MTOW/MLW/maxFuel protections. Expose
  `release.fuel.tankerFuelKg`. Existing behaviour with `tankerFuelKg` omitted must be byte-identical.
- In `renderDispatchTab`, for outbound legs where the rotation has a return leg, call `evaluateTankering` and, according to
  the setting, apply (Auto), show as advice with an **Apply** button (Advise only), or ignore (Off). Post an IOC message with
  the numbers (prices, extra kg, net saving in the profile's currency using `profile.currency.perUsd`). Because the fuel
  release flow compares fuel on board with `blockFuelKg`, the signed release must include tankered fuel automatically.
- Record `tankerFuelKg` and `tankerSavingUsd` in the PIREP/logbook entry and add a career stat
  `tankerSavingsUsd` (optional field, default 0).

### B2. In-flight and ground events
- `engine/ioc-events.js` (new, pure): an event catalogue loaded from `data/ioc-events.js` (convert from
  `docs/research/ioc-events.catalog.json`; stub if missing) and
  `scheduleFlightEvents({ rng, frequency, flightHours, aircraftFleet })` → array of
  `{ id, type, severity, triggerProgressPct, phase, fired: false }` decided **once when the flight is armed** (so it is
  reproducible and survives SSE reconnects). Frequencies come from the catalogue (`realistic|normal|frequent`).
- Event types to implement fully: **MEDICAL** (passenger medical emergency) and **FUEL_LEAK_INFLIGHT**. Make the catalogue
  extensible: unknown event types must be ignored safely.
- **Triggering lives in the bridge.** In `bridge/server.mjs` feed each telemetry sample to an `IocFlightMonitor`
  (`engine/ioc-monitor.js`, pure, injectable clock): when `phase`/`progressPct` crosses an event's trigger, it emits the
  event once. Broadcast it as a new SSE event `ioc` and include `ioc: { events, messages }` in the common payload. Add
  `POST /api/ioc/ack` and a practice endpoint `POST /api/ioc/test-event` (body `{ type, severity }`; allowed only when
  the simulator is not connected, like the existing fuel-release `/simulate`).
- **MEDICAL:** severity minor/moderate/severe. IOC computes advice with `rankDiversionAirports({ position, destination,
  fuelOnBoardKg, burnKgPerHr, airports, airportOps, minRunwayM })`: candidates ahead of the aircraft, **excluding** airports
  below the runway minimum or with no ops data (when `airportOps` lacks the airport, exclude it unless the setting allows
  unknowns), sorted by a score of distance, runway margin and ARFF. Return `{ divertTo: {icao, distNm, etaMin}|null,
  continueEtaMin, recommendation: 'DIVERT'|'CONTINUE', reasons }`. Severe → DIVERT; minor → CONTINUE; moderate → use remaining
  time vs the diversion share from the catalogue. Candidate airports come from the armed profile's airports **plus**
  `airportOps` entries when coordinates exist. Send a telex-style message for either recommendation. The **pilot decides**;
  nothing in the simulator is forced.
- **Diversion bookkeeping:** extend the tracker so an actual landing at a non-destination airport can be resolved against
  the candidate set (pass the candidates through `arm`; resolve within 25 nm like today) and tag the PIREP with
  `divertReason: 'MEDICAL'|...` when an event of that type fired before the diversion. Add `iocEvents: [{ type, severity,
  outcome: 'DIVERTED'|'CONTINUED'|'NONE' }]` to the PIREP and the logbook entry. A medical diversion makes the flight
  `onTime = false`; do not otherwise penalise the pilot.
- **FUEL_LEAK_INFLIGHT:** IOC sends an advisory in two stages: (1) "FUEL CHECK" asking the crew to compare fuel on board
  with the flight plan; (2) if the monitor sees fuel on board falling faster than expected for N consecutive samples (pure
  helper `detectFuelDeviation({ samples, expectedBurnKgPerHr, thresholdKgPerHr })`), escalate to a CRITICAL "SUSPECTED FUEL
  LEAK — CONSIDER DIVERSION" message with the nearest suitable airports from `rankDiversionAirports`. When the setting
  **Apply fuel leak to simulator** is On, a `FuelLeakSimulator` (pure, rate in kg/min by severity from the catalogue)
  produces per-tick kg to remove, and `SimConnectClient` gets a method `applyFuelLeak(kg)` that writes reduced tank
  quantities; this method must be a **no-op returning false** if not connected or unsupported, must **never run in demo
  mode**, and must be clearly marked experimental in code comments and the README. (Whether MSFS/add-on aircraft honour such
  writes is unverified; see the research report, section R6, and follow its conclusion. If the research says it is not
  feasible, implement the pure parts and leave the client method as a documented stub.)
- **FUEL_LEAK_GROUND:** add defect `28-11-01` "Fuel leak at wing/engine pylon" (`NO_GO`, ATA 28) to `data/defects.js`
  (consistent with its schema and the catalogue test), so it flows through Maintenance Control (A1) → AOG.

### B3. Pre-departure IOC messages (no randomness)
On opening a dispatch release, generate IOC messages that are **deterministic functions of the release**: tankering advice
(B1), deferred-defect restrictions affecting the flight (from `release.maintenance`), and a fuel-price-stale warning if
applicable. Do not re-post duplicates: key messages by `(releaseId, kind)` and ignore keys already in the inbox.

## 5. Data contracts

`data/airport-ops.js` exports `AIRPORT_OPS = { ICAO: { iata, longestRunwayM|null, surface, arffCategory|null, open24h|null,
confidence } }`, generated from `docs/research/airport-ops.seed.json` (stub empty object if missing).
`data/ioc-events.js` exports `{ events: [...] }` per the research catalogue schema. Provide a tiny script
`tools/seed-to-module.mjs` that converts any of the three research JSON files to the corresponding `data/*.js` module
(`node tools/seed-to-module.mjs docs/research/fuel-prices.seed.json data/fuel-prices.js FUEL_PRICES`). The runtime must
**never** fetch prices over the network.

## 6. Tests (mandatory)

Add `tests/maintenance-control.test.mjs`, `tests/tankering.test.mjs`, `tests/ioc.test.mjs`, `tests/ioc-monitor.test.mjs`
(deterministic `rng`, no network, no timers longer than 100 ms). Cover at least:
1. Auto engineering: MEL defect fixed on attempt 1; fixed on attempt 2; deferred+auto-released after failures; NO_GO →
   AOG with `aogUntilDate`; AOG expiry returns the tail to service; expired MEL auto-handled; replacement-tail search
   (same station, prefers same variant, skips AOG); messages produced for each branch; existing
   `tests/maintenance.test.mjs` unchanged and passing.
2. Tankering: no recommendation when price ratio ≤ break-even; recommendation when above; each cap (next-sector need,
   tank capacity, MTOW, MLW) binds and is reported; rounding to 50 kg; `buildDispatchRelease` without `tankerFuelKg` is
   unchanged and with it satisfies MTOW/MLW/maxFuel; the signed fuel-release total includes tankered fuel.
3. Fuel data: staleness helper; missing price → no recommendation (never NaN); stub-data warning message.
4. IOC events: scheduling is deterministic, fires once at the right progress, survives re-feeding the same sample, ignores
   unknown event types, respects frequency = Off; medical diversion ranking excludes short-runway/unknown airports and
   behind-the-aircraft airports; severe → DIVERT; message text is upper case and contains the airport and ETA.
5. Fuel-leak detection: no false positive on normal burn, escalates after N deviating samples, once only; leak simulator
   produces the configured kg/min; `applyFuelLeak` is a no-op in demo mode.
6. Bridge: `POST /api/ioc/test-event` produces an SSE `ioc` event and payload (use the existing server-test pattern in
   `tests/bridge-profiles.test.mjs` / `tests/fuel-release.test.mjs`, `enableSimConnect: false`); `POST /api/ioc/ack`
   marks read; cross-origin POST is 403.
7. Career: old saves without `opsMessages`, `tankerSavingsUsd`, `aogUntilDate` load with defaults; the PIREP carries
   `iocEvents`, `tankerFuelKg`, `tankerSavingUsd`.

## 7. Acceptance criteria

1. With Engineering = Automatic, a flight that raises a defect needs **zero clicks**: the Dispatch tab shows the outcome
   (fixed / deferred and released / AOG with return date and an automatic tail swap) and an inbox message for each.
2. Manual mode behaves exactly as before.
3. A sector with a clear price advantage at the origin shows a **Tankering (IOC)** line, the fuel-release target includes it,
   and limits (MTOW, MLW, tank, next-sector need) are respected and explained.
4. A medical event during a live or practice flight produces an IOC message with a DIVERT or CONTINUE recommendation and
   concrete diversion candidates; a resulting diversion is recorded in the logbook with its reason.
5. A fuel-leak event produces the staged advisory; the simulator-side leak stays **off by default** and is a no-op in demo.
6. Header shows unread count; CRITICAL messages need an acknowledgement; HTML in any message is escaped.
7. `npm test` passes (existing 36 + new). `README.md` gains sections for Maintenance Control, IOC events, tankering and the
   data files, including limits: price data is a dated index not live prices, event rates are research-based, and the
   simulator leak is experimental/unverified.

## 8. Non-goals and prohibitions
- No network access at runtime or in tests; no scraping; no API keys.
- No change to existing public function signatures except by **adding optional parameters**.
- Do not change the GSX fuel-release logic beyond including tankered fuel in the total it already uses.
- Do not store personal data; do not log message bodies to the server console.
- Do not weaken the bridge's origin checks or the static file allowlist.
- Do not delete or rewrite existing tests; add new ones.

## 9. Work plan (follow this order, one commit-sized chunk each)
1. Data modules + converter + stubs. 2. `maintenance-control` + career hooks + tests. 3. Maintenance panel read-only mode and
swap logic. 4. `ioc.js` inbox + UI + header badge. 5. `tankering.js` + `buildDispatchRelease` parameter + UI + tests.
6. `ioc-events` / `ioc-monitor` + bridge endpoints + SSE + tests. 7. Diversion ranking + tracker/PIREP bookkeeping + tests.
8. Leak simulator (guarded) + defect `28-11-01`. 9. README. After each step, state which tests you added and that the
existing ones still pass.
