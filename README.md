# DispatchX // Multi-Airline Flight Dispatch & MSFS 2024 ACARS

Airline-style crew rostering, seasonal pricing/demand simulation, SimBrief dispatch and a real-time **MSFS 2024 SimConnect ACARS tracker**. Everything airline-specific lives in a **profile JSON file** in `profiles/`, so the same engine runs Cathay Pacific, a generated British Airways, or an airline you write yourself.

Ships with one built-in profile: **Cathay Pacific A321neo** (Hong Kong hub, 33 A321neo outstations, 45 verified NW26 rotations, 18 real tails).


## Real-world upcoming schedules

With the bridge running (`npm start`), **My Roster → Sync Real Schedule** (and **Network → Sync Live Upcoming**) pull the airline's real upcoming flights via `GET /api/schedules/live?profile=<id>&startDate=YYYY-MM-DD&days=7&scope=a21n|all_cx`:

1. **HKIA Open Data (zero-config)** — for profiles whose hub is Hong Kong (`"liveSchedule": {"hkia": true}`). Pulls official passenger departures and arrivals for the airline's operating (non-codeshare, non-cargo) flights with live gates and status. Dates beyond HKIA's horizon are projected from the recent 7-day real day-of-week pattern (`HKIA DOW`).
2. **AirLabs (optional API key, any hub or airline)** — enter a key in **Fleet & Settings → Real-World Schedule Feed** (or set `AIRLABS_API_KEY`); the bridge forwards it in the `X-AirLabs-Key` header. Adds a live aircraft-type filter.
3. **AeroDataBox (optional API key, any hub)**: enter the key in **Fleet & Settings → Real-World Schedule Feed** and pick where you bought it (API.Market or RapidAPI), or set `AERODATABOX_API_KEY`. Calls cost units (2 each, two per airport day), so they are made only when you press sync, cover 2 days by default, and are reused for 6 hours. For Hong Kong it only fills dates the HKIA feed doesn't have. Not yet tried against the live service.
4. **Static timetable fallback** — the profile's own rotations (for built-in Cathay: the verified NW26 timetable, 45 rotations / 90 flight numbers / 33 A321neo outstations) whenever offline or a feed has nothing for a date.

Responses are cached for 15 minutes (`refresh=1` bypasses the cache). Real returns are only paired from real flights or the profile's verified partner flight; flight numbers are never invented.

---

## Quick start (Windows + MSFS 2024)

1. Install **Node.js 20+** from [nodejs.org](https://nodejs.org/).
2. Double-click **`start-cathay-acars.bat`** (name kept for compatibility) or run `npm install && npm start`.
3. Your browser opens **http://127.0.0.1:3210**.

### Flying a roster
1. **My Roster** → bid a pairing → **Open Dispatch Release**.
2. **Dispatch on SimBrief** to build the OFP (optionally pull it back with your SimBrief username/pilot ID in *Fleet & Settings*). Pulling it also shows the real **NOTAMs** for departure, destination and alternate: closures, cranes, works and restrictions first, everything else folded away. They are as old as the OFP; for simulation only.
3. Load the aircraft in MSFS 2024 and press **Arm ACARS**. OOOI (OUT/OFF/ON/IN) is captured over SimConnect; at IN a PIREP is logged, hours/rank/stamps/tail location update, and the career is saved.

**No sim?** Use **Run 30s Demo Flight** (or `npm run demo`).

**Second PC over LAN:** set `SIMCONNECT_HOST` / `SIMCONNECT_PORT` before `npm start` and make MSFS `SimConnect.xml` listen on `0.0.0.0:5111`.

---

## Airline profiles

The header **profile selector** switches airline. *Fleet & Settings → Airline Profiles* lets you switch, rename/customise (FTL rules, header text, SimBrief ICAO, currency), save a copy, import/export JSON, and delete. Built-in profiles are read-only; save a copy to change them.

### Profile JSON (`profiles/<id>.json`, `schemaVersion` 1)

| Field | Meaning |
|---|---|
| `id`, `name` | File name must be `<id>.json`; id is lowercase letters/digits/hyphens |
| `airline` | `iata`, `icao`, `name`, `callsign`, `country` |
| `brand` | Header `title` / `subtitle` |
| `hub` | IATA code of the home airport (must exist in `airports`) |
| `currency` | `code`, `symbol`, `perUsd` (fares are stored in this currency) |
| `ftl` | Duty-time rule set: `CAD371`, `EASA` or `FAR117` (simplified approximations, not legal advice) |
| `staffIdPrefix`, `defaultPilot`, `ranks`, `regionLabels`, `defaultBids` | Pilot/career flavour |
| `simbrief` | `airline` (ICAO code sent to SimBrief), `operatorName` |
| `seasonality` | `monthly` factors, dated `events`, `dow` profile (defaults used when omitted) |
| `activeFleet`, `fleets` | Fleet code → `variants` (weights, tanks, seating) and `aircraft` (reg, variant, SELCAL, start location) |
| `airports` | IATA → `icao`, `name`, `lat`, `lon`, `elevation`, `utcOffset`, optional OpenFlights `dst` letter, `region` |
| `rotations` | Hub round trips: `id`, `fleet`, `dest`, `outFlt`/`inFlt`, `depHubLocal`, block/turn minutes, `patternType` (`turn`/`layover`/`either`), `daysOfWeek`, reference fares, cargo profile |

Profiles are validated on save and load; the API returns a list of problems for malformed files.

### Real Flights tab (OpenFlights, no API key)

The **Real Flights** tab searches real airlines, airports and routes from the [OpenFlights](https://openflights.org/data.html) dataset and can **generate a new profile** from any airline: pick the airline, hub, aircraft type and fleet size and DispatchX builds the rotations, fleet, airports and tails.

- Nothing is downloaded until you click **Download OpenFlights data** (three files, cached in `cache/openflights/`, which is git-ignored). Re-download any time.
- OpenFlights routes have **no schedules, flight numbers or fares**, and the data is from about 2017. The *route network and equipment types are real*; departure times, flight numbers, fares and tail registrations are **generated**. Block times come from distance and cruise speed.
- Data © OpenFlights contributors, [Open Database License](https://opendatacommons.org/licenses/odbl/1-0/). Aircraft data in `data/aircraft-types.js` is approximate.

### Fuel release & GSX Pro refuelling

On the **Dispatch Release** tab, the **Fuel Release** card works like a signed fuel slip:

1. Review the planned block fuel and choose any captain extra fuel (Loadsheet & Fuel Planner).
2. **Sign Fuel Release**: the signed *final fuel on board* is the go-ahead for refuelling.
3. Enter that figure in your aircraft's own fuel planner / EFB / MCDU (FlyByWire, PMDG, Fenix, iniBuilds, etc.) and request refuelling in GSX. Tick *Ask GSX to start refuelling when I sign* to have DispatchX try to do the request for you.
4. The card tracks fuel on board against the release: **Released → Refuelling → Complete**, or **Discrepancy** if loading stops outside tolerance (±1 %, minimum 100 kg). At OUT the result is frozen, so a short or over-fuelled departure is recorded. If you change the plan or tail after signing, the release is marked stale and must be signed again.

What DispatchX can and cannot do:

- GSX Pro has no documented way to ask it for a specific fuel quantity. The quantity comes from your aircraft's fuel system; DispatchX does not set it. Fuel on board (from SimConnect) is the source of truth for "complete".
- GSX's refuel service state is read from `L:FSDT_GSX_REFUELING_STATE` and shown for information. The value meanings (1 not available … 5 in progress, 6 completed) come from community documentation, not FSDT, so the raw number is displayed too.
- The optional automatic request writes `L:FSDT_GSX_MENU_OPEN` / `L:FSDT_GSX_MENU_CHOICE`. GSX's menu order changes with context (an earlier version that used a typed menu number could request *catering* instead), so DispatchX opens the menu, reads the menu text GSX publishes in its panel folder (`…\fsdreamteam-gsx-pro\html_ui\InGamePanels\FSDT_GSX_Panel\menu`, found automatically for Store and Steam installs, or set `GSX_MENU_FILE`) and presses the one line that says "Refuel…". If that line is missing or ambiguous it cancels the menu, requests nothing, and the card tells you to request refuelling yourself. Only requested on the ground with engines off. If GSX does not start refuelling within 20 s the card warns that another service may have been requested.
- **These GSX parts have not been tested against a real MSFS 2024 + GSX Pro install.** The sign-off, tracking and bridge logic are covered by tests; a *Simulate GSX Refuel (practice)* button lets you try the whole flow without the sim.

### Maintenance: random defects, deferrals and releases

After every logged flight there is a chance (set in *Fleet & Settings → Random technical defects*: Off / Rare ~1 in 33 / Normal ~1 in 14 / Frequent ~1 in 7) that the aircraft comes back with a tech log defect, for example a thrust reverser, autobrake, APU, pack, autoland or ADIRU fault, or a no-go item such as an anti-skid or hydraulic leak. Defects belong to the tail, so the next dispatch on that tail sees them.

On the **Dispatch Release** tab, the **Tech Log** card for the selected tail offers:

- **Engineer: attempt fix.** Costs engineering time (a technical delay shown on the card), and can fail. Each further attempt is likelier to work.
- **Defer per MEL.** Only for MEL items. They get a repair interval in simulated days (cat A 1, B 3, C 10, D 120). If the sim date passes the due date the aircraft is grounded again.
- **Sign Maintenance Release.** Required once every open item is rectified or deferred. Signing is invalidated if the set of deferred defects changes.
- **No-go items** cannot be deferred: the tail is AOG until rectified. Pick another tail from the tail selector (tails show AOG / DEFECT / MEL tags).

Deferred defects change the release: extra fuel, a lower maximum landing weight, a capped cruise level, unusable fuel, and a list of restrictions (also written into the SimBrief remarks and the MCDU brief). Arming ACARS and signing the fuel release are blocked until the aircraft is released.

A defect that an engineer "fixed" may **reappear on the next flight** as a flagged repeat defect. Each recurrence makes a cure harder and the next recurrence likelier. The catalogue (`data/defects.js`) is simulation-grade, not a real MEL.

### Maintenance Control (automatic engineering)

*Fleet & Settings → Engineering mode* defaults to **Automatic**. In this mode the pilot never clicks *attempt fix*, *defer* or *sign release*:

- **MEL item:** Maintenance Control makes up to two attempts. If it still cannot be rectified it is deferred under its MEL category, the release is signed by "Maintenance Control", and the restrictions appear on the release.
- **No-go item:** up to three attempts. If it still cannot be fixed the tail is **AOG awaiting parts** with a return date (1–3 simulated days). A replacement tail at the same station is selected automatically, preferring the same variant; if none exists the Dispatch tab says so and blocks ACARS arming and fuel release.
- **Expired MEL / due date / AOG expiry:** checked whenever the sim date changes and at app start. Expired items are worked automatically; a failure grounds the tail again.
- Every action appears in the **Ops Control inbox** and the header unread badge. The Tech Log card becomes read-only ("Maintenance Control") and shows status, deferrals with due dates/restrictions, technical delay and recent messages.

Choose **Manual** to get the original clickable buttons and behaviour back. The engine primitives in `engine/maintenance.js` are unchanged; `engine/maintenance-control.js` composes them.

### IOC (Integrated Operations Control) events

The **Ops Control · IOC Inbox** card at the top of Dispatch Release shows ACARS-style telex traffic, and the header shows unread/critical counts. CRITICAL messages need **Acknowledge**; other messages are marked read when the card is viewed. HTML in messages is escaped.

*Fleet & Settings → IOC events*: **Off | Realistic | Normal (default) | Frequent**. Events are scheduled **once when the flight is armed**, so the sequence is reproducible and survives SSE reconnects:

- **MED_INFLIGHT_EMERGENCY** (minor / moderate / severe): IOC ranks diversion airports ahead of the aircraft using runway length, ARFF category and distance, excludes airports behind the aircraft and (by default) airports without ops data, and posts a **DIVERT** or **CONTINUE** recommendation with concrete candidates and ETAs. The pilot decides; nothing is forced in the simulator. An actual diversion is recorded in the PIREP/logbook with `divertReason` and per-event outcomes (`DIVERTED` / `CONTINUED` / `NONE`). A medical diversion is not on time. The legacy `MEDICAL` event type is kept as a compatibility alias for older saved schedules/tests.
- **FUEL_LEAK_INFLIGHT**: first a "FUEL CHECK" advisory; if fuel on board then falls faster than expected for three consecutive samples, a CRITICAL "SUSPECTED FUEL LEAK — CONSIDER DIVERSION" message with the nearest suitable airports.
- **FUEL_LEAK_GROUND** is represented by defect `28-11-01` (no-go), so it flows through Maintenance Control rather than the in-flight monitor.

Unknown/unimplemented event types from a future research catalogue are ignored safely. Event rates are **research-based simulation values**, not a safety or operational model.

#### Fuel leak applied to the simulator (experimental)

*Fleet & Settings → Apply fuel leak to simulator* is **Off by default**. When On, the bridge asks `SimConnectClient.applyFuelLeak(kg)` to write reduced tank quantities. This path is **experimental and unverified**: whether MSFS 2024 and add-on aircraft honour the writes depends on the aircraft. It is a **no-op returning `false`** when the simulator is not connected or tank data is unavailable, and it **never runs in demo mode**. The pure IOC advisories work with the setting Off.

### Tankering (IOC)

For an outbound leg with a return sector, DispatchX compares the dated origin/destination fuel price index and models the cost of carrying fuel:

- carrying `X` kg for `T` hours burns `X·p·T` extra (`p` = burn penalty per hour, default 0.03);
- the remaining `X·(1 − p·T)` replaces fuel bought at the destination;
- recommendation requires `Pdest/Porig > 1/(1 − p·T)` and a minimum net saving.

Extra fuel is rounded down to 50 kg and capped by the return sector's trip+contingency need, remaining tank capacity, MTOW headroom and **MLW headroom at destination**. Every binding cap is explained in the advice and in the Ops inbox.

*Fleet & Settings → Tankering*: **Auto (default)** adds the recommendation to the release automatically; **Advise only** shows an **Apply** button; **Off** ignores it. Tankered fuel is a separate **"Tankering (IOC)"** line, is **not** part of the captain's 2,500 kg extra-fuel clamp, and is still subject to MTOW/MLW/max-fuel protection. The fuel-release card compares fuel on board against `blockFuelKg`, which includes tankered fuel. `tankerFuelKg` / `tankerSavingUsd` are recorded in the PIREP/logbook and the career stat `tankerSavingsUsd`.

### Real-world operational scenarios (IOC, phase 1)

The researched 44-scenario catalogue (`data/ops-scenarios.js`, built from `docs/research/ops/*.json` by `tools/build-ops-catalogue.mjs`) now executes its **21 tier-1 scenarios**:

- **Airport/ground:** wildlife strike, fuelling delay, gate conflict, ATFM slot, military flow, holding, curfew.
- **Commercial/crew:** late inbound rotation, loadsheet correction, connecting-passenger hold, crew sickness, FDP exceedance.
- **Medical/tech/weather:** in-flight medical, unruly passenger, bleed/pack MEL, APU inop, brake/tyre/gear, typhoon closure, thunderstorms, low visibility, crosswind/windshear.

They are scheduled **once when the flight is armed** from the budgeted rates in `opsEventRates()` — never from the raw research `gameRate` — then filtered by season, region, aircraft type, hook and the per-flight budget. Correlations can add a knock-on consequence once (depth 1). Pre-departure scenarios are surfaced immediately in the Ops inbox; in-flight scenarios fire through the existing `IocFlightMonitor`. The armed list is held in `engine/ioc-monitor.js` (and mirrored in the tracker's `ioc.scheduled` snapshot), and the bridge seeds it deterministically from the flight identity, so a reconnect/re-arm does not reroll it.

What phase 1 **does** apply:

- rolled delay minutes (`departureDelayMin`, `taxiDelayMin`, `enrouteDelayMin`, `holdMin`, `slotDelayMin`) are shown in the message and recorded as `opsDelayMin` in the PIREP/logbook;
- `defectSpawn` creates a real tech-log defect via `engine/maintenance.js` (one per ATA chapter, MEL/NO_GO honoured) and flows through Maintenance Control;
- `tailSwap` uses the existing replacement-tail search before departure;
- `divertAdvice` (when its probability triggers) posts a ranked diversion list from `engine/diversion.js`;
- `crewState` shows the FDP limit/consequence using `engine/ftl.js`;
- flags, loads, costs, fuel/level restrictions and alternate/route/runway/ground-stop advice are shown in the message.

Pilot-decision buttons record the choice and post the catalogue's `ioc_advice`/`ioc_resolution`; decisions whose consequence is not simulated are labelled **"(advice only)"** and explicitly say no simulated consequence occurred. The message details show a provenance badge from the scenario's `rateBasis` (`SOURCED`, `DERIVED`, `ESTIMATE`, …).

Phase 1 does **not** apply `flightLevelCap`, `fuelPenaltyPct`, `fuelPenaltyKg`, `requiredExtraFuelKg` to the loadsheet, nor `altnChange`, `groundStop`, `routeChange`, `runwayChange`, `cargoDeltaKg`, `paxLoadDeltaPct`, `costUsd` or `revenueUsd` — they are advice/display only (there is no routing/weather engine, and the pilot must accept a load change). `landingDistFactor` and `maxCrosswindKt` are displayed as advisories but not applied. Tier-2/3 scenarios and unknown event/effect keys are ignored safely. The rates are a research-based **game model** tuned for simulator cadence, not an operational risk model.


### Optional Jev AI decision layer

*Fleet & Settings → Jev AI decision layer* is **Off by default**. When enabled with a TypeSafe API key, DispatchX asks **Jev (TypeSafe AI "System One")** for bounded probabilities at two moments only:

1. **Once when a flight is armed**, batched into at most two requests: a yes/no *plausibility* question per applicable tier-1 scenario (scales that scenario's rate between 0.25x and 3x) and a minor/moderate/severe *severity* question (the catalogue weights and Jev probabilities are blended 50/50 and renormalised).
2. **Once when a pilot clicks one of the four table-backed decisions** (`TECH_BLEED_PACK_MEL`, `TECH_APU_INOP`, `COMM_PAX_MISCONNECT_HOLD`, `CREW_FDP_EXCEEDED`): one choice question whose options are that decision's outcomes. The outcome is sampled with the flight's seeded RNG, saved on the IOC message, and applied only through existing paths (delay record, Maintenance Control tail swap, maintenance attempt-fix).

The engine keeps every legality/safety/budget decision. If Jev is off, unreachable, slow (> 4 s), over budget or returns anything invalid, the app falls back to exactly the previous behaviour and shows `fallback: <reason>`. Answers are cached in `jev-answers.json` next to the career save, so a re-arm, SSE reconnect or **bridge restart** reuses them and never rerolls the flight. The API key is read from `TYPESAFE_API_KEY` / `JEV_API_KEY` or the `X-Jev-Key` request header (sent by the browser from Settings); it is never logged, returned in a snapshot/SSE event, or included in any error message.

**What is sent:** only an explicit whitelist built by `buildJevState()` — airline/profile id, flight number, origin/destination ICAO, month, day/night, sector minutes, aircraft type, tail registration, open defect titles and ATA chapters, delay so far, remaining duty minutes and scenarios already fired this flight. **No pilot name, e-mail, SimBrief username, API keys, career money, logbook or save-file content is sent.**

**Third party:** requests go directly to TypeSafe AI at `api.typesafe.ai` (`POST /v1/systemone`; `GET /v1/models` for the settings key check). TypeSafe's published API reference does **not** state its data-retention or training-on-data terms, so treat every flight context sent as leaving your machine. The probabilities are the vendor's claim of calibration, not verified here — hence the small calibration table in Settings, which buckets the returned plausibility `p` and shows how often the event actually fired. To turn the feature off, clear the checkbox in **Fleet & Settings** (the app then makes no Jev requests); removing the API key has the same effect. `JEV_BASE_URL` and `JEV_MODEL` are optional environment overrides, defaulting to the direct vendor endpoint and the floating `jev-latest` alias.


| File | Contents | Limit |
|---|---|---|
| `data/fuel-prices.js` (`FUEL_PRICES`) | `asOf`, USD/kg baseline and per-ICAO index (from `docs/research/fuel-prices.seed.json`) | A **dated index, not live prices**. The baseline is derived from the US Gulf Coast jet fuel spot price; per-airport indices are **estimates** because airline contract prices are confidential. A banner warns when the data is older than 90 days. |
| `data/airport-ops.js` (`AIRPORT_OPS`) | longest runway and surface for 35 airports (OurAirports) | ARFF category and 24 h flag are **not published** and stay unknown. VDTI (Phnom Penh) has no runway data and is only offered when "allow unknown ops" is on. |
| `data/ioc-events.js` (`IOC_EVENTS`) | event labels, per-flight game rates, severity mix, phases, typical delays (research) plus simulator tuning (trigger window, diversion timing, leak kg/min) | Real-world rates for fuel leaks, tail swaps, MEL and AOG are **estimates**; this is a game model, not an operational risk model. |
| `data/ops-scenarios.js` (`OPS_SCENARIOS`) | 44 researched disruption scenarios, 21 tier-1, effects, decisions, messages, correlations and budget helpers | Tier 1 only executes. Rates are research-derived but budgeted for simulator cadence; tier-2/3 are data only. |
| `data/ops-decision-outcomes.js` | Outcome tables for four pilot decisions (`TECH_BLEED_PACK_MEL`, `TECH_APU_INOP`, `COMM_PAX_MISCONNECT_HOLD`, `CREW_FDP_EXCEEDED`) with fallback weights and safe effects | Simulation-grade consequences; delays/tail swap/defect resolution only, costs are display only. |
| `data/generated/ops-scenarios.seed.js` | Repaired seed generated from `docs/research/ops/*.json` | **Do not edit by hand.** Regenerate with the build tool; it also records every repair. |
| `tools/build-ops-catalogue.mjs` | Research repair + validation + seed generator | Fails loudly on dangling correlation ids or broken input. |
| `data/defects.js` | simulated MEL / no-go catalogue | Simulation-grade, not a real MEL. |

The three research modules import generated files in `data/generated/`. To refresh them from an updated seed:

```bash
node tools/seed-to-module.mjs docs/research/fuel-prices.seed.json data/generated/fuel-prices.seed.js FUEL_PRICES_SEED
node tools/seed-to-module.mjs docs/research/airport-ops.seed.json data/generated/airport-ops.seed.js AIRPORT_OPS_SEED
node tools/seed-to-module.mjs docs/research/ioc-events.catalog.json data/generated/ioc-events.seed.js IOC_EVENTS_SEED
node tools/build-ops-catalogue.mjs
```

`node tools/build-ops-catalogue.mjs` reads `docs/research/ops/*.json`, applies the repair tables, validates every cross-reference and writes `data/generated/ops-scenarios.seed.js`. The committed seed is reproduced byte for byte by that command.

The runtime **never** fetches prices or catalogues over the network. SimConnect fuel-write and failure triggering on third-party airliners has not been tested against the simulator, so the in-sim fuel-leak effect is experimental.

### Traffic-aware congestion

When **Traffic-aware congestion events** is on (Settings, default on), the bridge reads the other aircraft the simulator knows about through SimConnect. That includes default AI traffic, FSLTL, BeyondATC and SayIntentions.AI. This feature only reads them: it never creates, moves or removes aircraft. SimConnect only sees aircraft within 200 km of you.

- **At arm:** the bridge counts parked, taxiing and inbound aircraft at the origin and rates it QUIET, NORMAL, BUSY or VERY BUSY. Gate conflicts follow the parked count, and ATFM slot delays follow taxiing plus inbound. The multipliers are ×0.4, ×1, ×1.6 and ×2.2, combined with any Jev multiplier and clamped to 0.25–3. The per-flight event budget still applies, so busy traffic changes which events you get, not how many. The origin picture is saved per flight in `traffic-arm.json`, so re-arming gives the same schedule.
- **On arrival:** holding is armed at 2.2× its budgeted rate. When it comes due within 140 km of the destination, it is kept with probability (destination multiplier ÷ 2.2), so its expected rate is the base rate × the destination multiplier. If the destination can't be seen, it keeps the base rate.
- Affected IOC messages include a line such as `TRAFFIC VHHH BUSY: 31 PARKED, 7 TAXIING, 6 INBOUND`.
- If there is no traffic in the sim, or in demo mode, the schedule is identical to having the setting off.
- The thresholds are tuned by hand and haven't been tested in the live sim yet.

### Weather-aware events

The bridge reads the simulator's own ambient weather at your aircraft (wind, visibility, precipitation, temperature, pressure; read-only, 1 Hz) and the four tier-1 weather scenarios follow it: low visibility (`WX_LOW_VIS_CAT23`), crosswind/windshear, thunderstorm and typhoon closure. Each is graded FAIR / MARGINAL / POOR / SEVERE and its rate is multiplied by 0.4 / 1 / 1.8 / 3, so a foggy origin makes fog events likelier and a clear one makes them rarer.

- Events on the ground or at departure are decided at arm time from the origin conditions, saved per flight in `weather-arm.json` (gitignored) so a re-arm or restart rebuilds the same schedule.
- Events due on arrival wait until they fire and are then kept or dropped from the live conditions at the aircraft, which by then are the destination's.
- The kept events name the conditions in the IOC message (`SIM WX VHHH: WIND 250/42KT, VIS 2500M, RAIN, 26C, QNH 985`).
- Same Poisson thinning as traffic, so the budget holds; with no weather data or the setting off, the schedule is exactly the weather-unaware one.
- Setting: `pilot.weatherAwareOps` (on by default; Settings checkbox).

The simulator exposes mean wind but not gusts or lightning, so storm and typhoon are heuristics from rain, wind and cloud. Unverified in the sim: the `AMBIENT *` SimVars in MSFS 2024 (if they fail, the feature silently falls back to base rates).

### Flight-data monitoring (FDM)

Every ACARS-tracked flight is reviewed the way an airline's flight-data programme would review it. Each event is graded **CAUTION** (1 point) or **WARNING** (3 points):

| Event | Caution | Warning |
|---|---|---|
| Hard landing (first contact; a bounce keeps the firmest) | ≥ 450 fpm or ≥ 1.8 g | ≥ 600 fpm or ≥ 2.6 g → hard-landing inspection |
| Bounced landing | any | — |
| Tail-strike risk (pitch at rotation or touchdown) | type limit − 2° | type limit (A321neo 9.7°) → tail-strike inspection |
| Unstable at 1,000 ft (gear, landing flaps, sink > 1,000 fpm) | yes | — |
| Still unstable at 500 ft | — | yes |
| High sink rate below 1,000 ft (2 s) | ≥ 1,200 fpm | ≥ 1,500 fpm |
| Overspeed | any | ≥ 3 s → overspeed inspection |
| Stall warning (1 s) | — | yes |
| Bank angle (2 s) | ≥ 33° | ≥ 45° |
| Taxi speed (> 30 kt in a turn, > 35 kt straight) | yes | — |

- **Go-arounds aren't penalised.** A go-around from an unstable approach marks those approach events RESOLVED (0 points) and is logged as a go-around.
- **Data quality comes first.** Events near a sim pause, a sim rate other than 1×, a slew or position jump, a telemetry gap of more than 3 s, or a one-sample pitch or bank spike are marked INDETERMINATE: they're shown, but score nothing and raise no inspection.
- **Consequences:** a VALID WARNING hard landing, tail strike or overspeed raises a NO-GO conditional inspection (ATA 05) on the tail. Maintenance Control then handles it like any other defect. The PIREP remarks, the logbook and an **FDM** message in the IOC inbox (with a small trace of each event) show the review. The career keeps a safety record: flights reviewed, clean flights, points per 10 flights, warnings and cautions.
- **Demo flights** are graded for practice but don't raise inspections or count toward the record.
- **Sources:** g, pitch, bank, flap lever, gear lever, overspeed and stall warning come from a separate SimConnect stream. Peak g between samples is kept, so a touchdown spike isn't missed. If any of these are missing, that check simply switches off.

The limits are DispatchX simulation defaults based on public references, not any airline's FDM programme. They haven't been checked against the live sim yet.

### Noise abatement (Hong Kong, Heathrow, Sydney)

*Dispatch Release* shows the noise rules of these three airports before departure, with a warning when the planned time or runway breaks Sydney's curfew. The flight is then checked and the result goes into the FDM review. DispatchX cannot make you follow a rule; a missed one costs **1 point** (CAUTION).

| Airport | Checked and scored | Shown without points |
|---|---|---|
| Hong Kong (VHHH), runway 07 | Take-off power and flaps kept to 800 ft above the airport | — |
| Heathrow (EGLL) | 1,000 ft above the airport 6.5 km after the start of the roll; for jets a 4 % climb on average from there to 4,000 ft | Level part over 2.5 NM below 6,800 ft; reverse thrust from 2330 to 0600 |
| Sydney (YSSY) | Curfew 2300-0600, the runway from 2245 to 2300 | Reverse thrust in the curfew |

- **Not scored:** an engine failure, transponder code 7700, a medical event or a diversion excuses the misses it can explain. A go-around excuses the continuous descent. For an ATC instruction or another safety reason, tick **Do not score noise rules** on the ACARS panel before you shut down the engines.
- **Not checked** is the answer when the data has a gap, the aircraft does not give a value, or the rule depends on something DispatchX cannot see: an international curfew slot at Sydney, or a runway ATC named in the weekend shoulder hours.
- **Time** is the one set in the sim. At Sydney, starting to taxi before 2300 stands in for the taxi clearance.
- **Our own limits:** a power reduction is a drop of 4 % N1 for 2 s, reverse above idle is reverse open with N1 at 45 % or more for 2 s, and the 800 ft and 4 % checks allow 50 ft.
- **Briefed only:** noise preferential routes, flight corridors, localizer heights, preferred runways, Heathrow's noise limits in decibels and night quota, and Sydney's taxiway G start point and jet climb procedure.
- **Sources:** AIP Hong Kong and UK AIP of 24 December 2026, Airservices' Sydney procedures of 12 June 2025 and the Sydney Airport Curfew Act 1995. For simulation only. The rules are in `data/noise-rules.js`.
- **Not yet checked in the live sim**, including whether your aircraft gives N1 and reverser values. Demo flights are not checked.

### NOTAMs in the sim (experimental)

**Show NOTAM closures and cranes in the sim** on *Dispatch Release* is on by default. After you pull the OFP, near the departure, destination or alternate, DispatchX asks the sim for that airport's own layout and places objects there. Untick the box to switch it off; DispatchX remembers your choice.

- **What is shown:** closed taxiway sections, whole taxiways, runways and stands, plus cranes and works that have coordinates or a distance from a threshold. Only notices active at the OFP's departure or arrival time are used.
- **Side taxiways:** one that joins the closed part gets its own barrier row. This row stands at the entrance also when that taxiway itself stays open. One that continues on the other side is left open, also when its name changes there, because traffic may still cross; the panel says so.
- **Work sites:** a closure with works also gets machines, materials, a crew, and floodlight towers that light the whole closed part at night.
- **Barricades:** link or copy the folder `msfs/dispatchx-barricades` into the sim's `Community` folder, then restart the sim. Closures then get orange and white low-profile barricades with red lamps and flags, and the floodlight towers, excavator, mobile crane, yellow airside vehicles, materials and crew. Without it, GSX Pro's yellow cordon is used; without GSX as well, only the vehicles appear. `npm run build:barricades` rebuilds the folder after a change to the model.
- **Other models:** the bulldozer that comes with MSFS 2024. Most of the sim's own trucks and cars are not used: it creates them without an error and then drops them 800 ft below the ground.
- **When in doubt, nothing is placed:** the whole notice must be understood. Exceptions, conditions, unclear hours, cancellations and later notices that open a surface again keep it out of the sim. Afterwards every object is checked against the airport map, and any on pavement that is not closed is dropped. A closed part that a route in another notice needs also stays free.
- **Sunken models:** a few seconds after placing, DispatchX reads each object's height, removes any that ended up underground and tries the next model.
- **Known limits:** cancellations and "open again" notices are found by their wording, so unusual wording can be missed. A wrong airport map in the scenery can still lead to a misplaced object.
- **What is left out:** notices whose place is not fully clear from the text, taxiways the scenery does not name, the runway your OFP plans to use, and any spot too close to open pavement. The panel lists each one with the reason.
- **Your aircraft:** nothing is placed within 150 m of it. Objects appear within 12 km of the airport and below 6,000 ft above ground, and go when you are 20 km away or untick the box.
- **Frame rate:** at most 100 objects are placed. A test at VHHH at night with 44 objects, 12 of them floodlight towers, stayed at 30 fps, the limit set on that PC (RTX 4070). Graphics load rose from about 50 % to 54 %, nearly all of it from the lights.
- **Checked so far:** a taxiway closure at VHHH in the live sim, with the barricades, floodlights, work-site models, airside vehicles and mobile crane. Not yet checked in the sim: whether the vehicles' roof lights flash, cranes and works given by coordinates, stands and runways, whether hitting an object can damage your aircraft, the height check, and the stricter reading of notices.

### Random ground events in the sim (experimental)

**Random ground events in the sim** on *Dispatch Release* is on by default. Untick the box to switch it off; DispatchX remembers your choice. DispatchX rolls once when you arm a flight. At most one event happens per flight, and you only learn about it from the Ops inbox.

| Event | What happens |
|---|---|
| Broken-down airliner | Stands on your likely taxi route, with a tug, a follow-me car and a crew. Before departure or after landing, for 6, 12 or 20 minutes. |
| Disabled aircraft on the landing runway | Announced about 80 km out, on the runway your OFP plans. Clears after 12, 22 or 35 minutes; hold, use another runway or divert. |
| Surprise closure | A late NOTAM in cruise closes a taxiway section at the destination, with the same barricades and work site as a real one. |

- **How often:** 5, 10 or 25 flights in 100, following *Fleet & Settings → IOC events* (Realistic, Normal, Frequent). **Off** there means none.
- **Always a way round:** a taxiway is only blocked when every stand and runway end that could be reached before can still be reached. Closures in the real NOTAMs count too.
- **Your aircraft:** a stranded aircraft is never placed within 250 m of you, nor on a runway you are lined up on or within 3 NM of landing on.
- **Jev:** when the Jev layer is on, it also shifts the odds and severity of these three events. It never chooses the place.
- **Test it:** pick an event and press **Trigger one now**; **Clear it now** takes it away.
- **Needs:** the FSLTL traffic models for the airliner. The closure needs no extra models beyond those in the section above.
- **Limits:** ATC, in the sim or from an add-on, does not know about these events, and AI traffic may drive through them. Whether hitting one damages your aircraft is not checked.
- **Checked so far:** at VHHH in the live sim all three events were placed, read back from the sim and removed again; the disabled aircraft on the runway was also seen. Not yet tried: a whole flight with an event.

### Career modes

*Fleet & Settings → Career mode*:

- **Separate career per airline**: each profile has its own hours, rank, logbook and stamps.
- **One shared pilot career**: pilot record, hours, logbook and stamps follow you; tails, bids and roster settings stay per airline.

Switching modes keeps your data: moving to shared mode adopts the career of the airline you are currently on as the shared pilot record (other airlines' separate careers are kept and come back if you switch to per-airline mode). Saves are stored in the browser (`dispatchx_career_store_v2`) and mirrored to `career-save.json` by the bridge. Old single-airline saves are migrated automatically.

---

## Map

The app is built around a world map: it fills the window, an icon rail on the left opens one sidebar panel at a time, and the panel can be closed to see the whole map. Supported screens are a desktop browser and Safari on iPad (narrowest width 744px). The map shows the dispatched flight's departure, arrival and alternate airports (the alternate appears as soon as the Dispatch Release names one) and the aircraft from live ACARS telemetry (`lat`/`lon`/`hdgDeg`). No aircraft is drawn without telemetry; a position older than 10 seconds is marked "LAST KNOWN"/stale. The **Follow aircraft** switch is off by default, so the map does not move while you are looking elsewhere. **Fit flight** reframes the flight. If the map cannot load, a note says why and every panel still works.

- **Planned route (Stage 2):** with a SimBrief OFP pulled, the route through every navlog waypoint (including SID/STAR points) is drawn in order, with waypoint names from zoom 7 and airway names along their segments from zoom 8; tap/click a point for its name, airway and planned altitude. It is drawn only when the OFP's departure and arrival match the flight on the Dispatch Release — on a mismatch nothing is drawn and the status chip says so. Without an OFP, a curved dashed line labelled "direct, not the planned route" is drawn instead. Routes across the 180° meridian stay continuous.
- **Roster route (Stage 2):** every leg of the current roster is drawn numbered in flying order — the next flight to log is highlighted (with a `NEXT` label), logged legs fade with a `✓`, later legs stay quiet, and a different Dispatch Release leg is ringed and labelled `DISPATCH`. It shows while the Roster panel is open, or everywhere when the map toolbar's **Roster route** switch is on. Clicking a leg selects its pairing in the panel (selection only; it never arms, dispatches or logs).

### Viewing on an iPad (Stage 2)

By default the bridge listens only on this PC (`127.0.0.1`), as before. To open DispatchX on an iPad on the same home network, start the bridge in iPad mode on purpose:

1. In the folder you run DispatchX from, start the bridge with iPad mode on, e.g. in PowerShell: `$env:DISPATCHX_IPAD=1; npm start` (or add the `--ipad` flag: `npm start -- --ipad`). With demo data: `$env:DISPATCHX_IPAD=1; $env:PORT=3211; npm run demo`.
2. The bridge window prints a 6-digit code. On the iPad (same Wi-Fi), open `http://<PC's LAN address>:3210` (or your chosen port) in Safari and enter that code. Until then the iPad gets no data and can take no action; five wrong guesses lock it out for a minute. The PC itself never needs the code.
3. Windows may ask to allow the bridge through the firewall the first time it listens on the network — allow it for **Private** networks only.
4. **Traffic is not encrypted** (plain HTTP on your home network): anyone on that network who saw the code could read or change the career while iPad mode runs. Use it on a home network only, and restart the bridge without iPad mode when you are done.

With the PC and the iPad both open, career saves carry a revision: whichever device saves second from a stale view is refused (409) and reloads the latest saved career instead of overwriting — so neither device overwrites the other's changes, and one flight cannot be logged twice from two devices.

- Library: MapLibre GL JS 4.7.1, kept as a local copy (including its BSD licence) in `ui/vendor/maplibre-gl/`. No CDN.
- Tiles/styles: OpenFreeMap light (`positron`) and dark styles, chosen to match the app theme. Attribution (OpenFreeMap © OpenMapTiles, data from OpenStreetMap contributors) stays visible at every screen size. Map tiles are the only thing the app loads from the web for the map.
- **Privacy:** the map provider can see your IP address and the areas of the map you view (the tiles your browser requests). DispatchX sends it **no** callsign, username or flight data — airport codes and telemetry are drawn locally in the page only.

---

## Bridge API & security

`bridge/server.mjs` serves the UI and a small local API (SSE for live ACARS). Compared with earlier versions:

- Cross-origin browser **writes are rejected (403)**, and CORS is granted only to the bridge's own origin and localhost/same-host origins. No wildcard.
- Only app files are served statically (`index.html`, `styles.css`, `ui/`, `engine/`, `data/`, `profiles/`). Career saves, `cache/`, `.git` and `node_modules` are not.
- Request bodies are limited to 8 MB.
- **iPad mode** (`DISPATCHX_IPAD=1` or `--ipad`, off by default) listens on the LAN address and requires the 6-digit code printed on the PC before a remote device gets any data or action (`POST /api/ipad/unlock`, rate-limited; loopback PC exempt). See "Viewing on an iPad" above — traffic is not encrypted, home network only.
- Career saves are revision-checked: `GET /api/career` returns an `X-DispatchX-Career-Rev` response header, `POST /api/career` sends it back in the same header, and a stale save gets `409` with the latest state instead of overwriting it.

Main endpoints: `POST /api/notam-scene`, `POST /api/ground-events`, `GET/POST /api/profiles`, `GET/DELETE /api/profiles/:id`, `GET /api/aircraft-types`, `GET /api/openflights/{status,airlines,airports,routes,airline-info}`, `POST /api/openflights/{refresh,generate-profile}`, `/api/career`, `/api/acars/*` (including `POST /api/acars/noise-excused`), `/api/fuel-release` (`/sign`, `/cancel`, `/simulate`), `/api/ioc` (`/ack`, `/test-event`), `/api/simbrief`.

IOC SSE: the common payload now includes `ioc: { events, messages, fired, leak }`, and newly fired events are also broadcast as a named `ioc` SSE event. `/api/ioc/test-event` is a practice endpoint available only when the simulator is not connected; `/api/ioc/ack` marks messages read.

## Tests

```bash
npm test
```

Covers the engine (demand, loadsheet, roster/FTL, career), the ACARS tracker and bridge, profile API and protection, career-store modes, static allowlist/CORS, and OpenFlights parsing/generation using offline fixtures. The live OpenFlights download is not exercised by the tests.

New in the IOC/automation build: `tests/maintenance-control.test.mjs` (automatic fix/defer/release/AOG, expiry, replacement tail, messages), `tests/tankering.test.mjs` (break-even, caps, rounding, unchanged release, fuel data), `tests/ioc.test.mjs` (inbox, diversion ranking, fuel deviation, leak simulator, bridge `/api/ioc/*`, career defaults), `tests/ioc-monitor.test.mjs` (deterministic scheduling, fire-once, staged leak) and `tests/ops-events.test.mjs` (tier-1 ops scheduling/budget/typhoon gating/exclusions, defect spawn, divert advice, medical compatibility, decision labelling, escaped inbox rendering, bridge re-arm). All tests use injected RNG/clock and offline fixtures; the bridge tests use loopback HTTP only.
