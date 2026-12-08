# Prompt 4 — Gemini: real-world crawl of everything that disrupts flight operations

Paste everything below the line into Gemini (use Deep Research / the strongest research mode with web access).
It writes its results to `docs/research/ops/` and pushes them to GitHub (section 8). The earlier research
(`docs/research/*.json`, medical + fuel leak + tankering + swap/MEL/AOG) was only a first sample. This prompt asks for the
**full, evidence-based picture** so random events in the app are realistic, varied and correctly weighted.

---

## Role

You are a careful aviation operations researcher. I am building **DispatchX**, a hobby airline dispatch and crew-roster
companion for Microsoft Flight Simulator 2024. It is a **simulation**, not an operational tool. The app randomly
generates things that happen to a flight (before departure, on the ground, in the air, on arrival and between
flights). The first set of events was only an example: passenger medical, a fuel leak, tankering, tail swap, MEL
deferral, AOG. **I now need you to find out what really happens to airline flights, how often, and what it does to
the operation**, so that the random generator is built from evidence instead of guesses.

## Ground rules (very important)

1. **Cite everything.** For each fact or rate give the source URL, publisher, publication/retrieval date and licence
   where known. Prefer primary sources: regulators, ICAO/IATA/EUROCONTROL publications, safety databases, airport
   authority and met-service pages, manufacturer documents, accident-investigation reports, peer-reviewed papers.
2. **Never invent data.** If something cannot be found write `NOT FOUND` and say what you tried. If you estimate, label it
   `ESTIMATE`, give the method and a confidence (`high` / `medium` / `low`). A thin but honest catalogue beats a big
   invented one.
3. **Treat every number in section 5 as an unverified claim** I half remember: confirm, correct or mark `NOT FOUND`.
4. **Respect licences and paywalls.** Do not copy paywalled data or large chunks of copyrighted text. Summarise in your
   own words. Say which sources are free, which need an account, and which are unusable for a free hobby project.
5. **Write message wording yourself.** Do not paste real airline messages; write original, realistic OCC/dispatch style
   text (short, upper-case telex style is fine) based on how such messages are structured.
6. Keep it practical: I need **numbers and rules I can put in config files**. Give defaults, ranges, the source, and an
   `asOf` date for anything time-sensitive. Today's date is the date you run this; state it.
7. This is a hobby product: **no real-person data, no tail-specific incident claims about real airlines**. Describe
   *types* of events, not accusations about named carriers.

## 1. Project context (so your answers fit the app)

- DispatchX uses **airline profiles**. The first is the **Cathay Pacific A321neo regional network from Hong Kong
  (VHHH)**: Taiwan, Japan/Korea, South-East Asia and Chinese Mainland, sectors 1–4 h. Other profiles are generated
  worldwide from OpenFlights data, so **prefer rules that generalise** and tag anything region- or airport-specific.
- Aircraft: A321neo mainly; also narrow-body and wide-body types (A330, A350, B777). Note where a scenario depends on
  type (for example ETOPS, APU, engine type, cabin size).
- The app already has: seasonal demand and fares, loadsheet and fuel planning (trip, contingency, alternate, final
  reserve, taxi, captain extra fuel), a tech log / MEL system with a defect catalogue (ATA chapter, MEL category,
  fix times, recurrence, operational penalties), a signed fuel-release flow with GSX Pro monitoring, crew rostering with
  FDP / rest rules (CAD 371 for Cathay), and live ACARS/OOOI tracking from the simulator.
- A new **IOC / OCC (Integrated Operations Control)** inbox sends the pilot messages and proposes decisions
  (divert/continue, accept delay, take extra fuel, accept tail swap). Events fire at **hooks**:

| Hook | When | Examples |
|---|---|---|
| `ROSTER` | when the roster is built / before report | crew sickness, late inbound aircraft, strike, curfew change |
| `PREFLIGHT` | dispatch, before fuel release | NOTAM runway closure, weather alternate required, tail swap, MEL, slot, de-icing |
| `GROUND_OUT` | boarding to pushback | late pax / baggage, fuelling delay, door problem, tug, gate change |
| `TAXI_OUT` / `TAKEOFF` | pushback to wheels-up | taxi queue, runway change, rejected-take-off cause, bird strike, engine start fault |
| `CLIMB` / `CRUISE` / `DESCENT` | airborne | medical, unruly pax, cabin pressure, turbulence, weather deviation, ATC reroute, fuel leak, engine fault, bomb threat |
| `ARRIVAL` | approach and landing | holding, runway closure, go-around cause, diversion, bird/FOD, crosswind |
| `TURNAROUND` | after in-block | baggage system, ground handling, late crew, inbound-aircraft-late |

- The app can express these **effects** (use this vocabulary so I can implement your catalogue directly):

| Effect key | Meaning |
|---|---|
| `departureDelayMin`, `taxiDelayMin`, `enrouteDelayMin`, `holdMin` | time penalties (give min/max) |
| `fuelPenaltyKg` / `fuelPenaltyPct` | extra fuel burn (reroute, holding, icing, APU inop…) |
| `requiredExtraFuelKg` | fuel the dispatcher must add (weather alternates, extended holding, ETOPS, no-APU) |
| `altnChange` | alternate unavailable / changed (reason) |
| `runwayChange` / `runwayClosed` / `maxCrosswindKt` / `landingDistFactor` | performance and approach limits |
| `flightLevelCap` / `speedRestriction` / `routeChange` | airspace and performance limits |
| `divertAdvice` | `{ probability, reasonCode, candidateCriteria }` (what makes a diversion sensible) |
| `defectSpawn` | `{ ataChapter, kind: MEL \| NO_GO, mel Category }` maps to the tech-log catalogue |
| `tailSwap` | aircraft change (and why) |
| `paxLoadDeltaPct`, `cargoDeltaKg`, `deniedBoarding` | commercial effects |
| `crewState` | `{ sickCrew, fdpExceeded, replacementDelayMin, positioning }` |
| `costUsd` / `revenueUsd` / `compensationRule` | money effects, including passenger compensation rules that apply by region |
| `groundStop` / `slotDelayMin` | ATFM / flow control |
| `simVerification` | how the sim could check the pilot complied (SimConnect variable, e.g. fuel on board, altitude, ground speed, parking brake) |

## 2. Your task: a real-world crawl, category by category

For **each** category below, find what actually happens in airline operations, ranked by **frequency × operational
impact**, and build scenarios. Aim for broad coverage first; do not stop at the obvious ones. If a category yields
nothing usable, say so explicitly.

1. **Technical / mechanical** — by ATA chapter: engines (bleed, oil, vibration, FADEC faults, surge, shutdown), APU,
   air conditioning/pressurisation, hydraulics, landing gear (gear disagree, unsafe indication, tyre burst, brake
   overheat), flight controls (flap/slat, spoiler, elevator), avionics (ADIRU, FMS/display faults, radio, TCAS, EGPWS),
   electrical, fuel system (imbalance, pump, leak, gauging), fire/smoke warnings (cargo, avionics, lavatory,
   false warnings), windshield/bird damage, ice protection, doors/slides, cabin systems (IFE, galley, lavatory,
   water). Include **common nuisance faults vs. real emergencies**, **typical dispatch outcome** (continue, MEL,
   no-go), **typical rectification time**, and **repeat-defect behaviour**.
2. **Medical and passenger emergencies** — medical event types and diversion rates by severity, death on board,
   unruly/disruptive passengers (restraint, diversion, police on arrival), intoxication, allergy/anaphylaxis, infant
   birth, infectious-disease protocols, passenger refusing to deplane, inadmissible/deportee handling.
3. **Crew** — sickness before report, fatigue reports, crew incapacitation in flight, FDP/duty-time exceedance and
   discretion rules, late-reporting crew, crew positioning, mandatory rest effects, language/qualification mismatches,
   crew-hotel and transport problems.
4. **Weather** — thunderstorms/convection, **typhoons and tropical cyclones (very relevant: Hong Kong, Taiwan,
   Philippines, South China, Japan)**, monsoon rain, low visibility/fog (CAT II/III), crosswind/gusts and wind shear,
   snow/ice and de-icing (Japan/Korea/North China winter), turbulence (CAT, mountain wave), volcanic ash (Philippines,
   Japan, Indonesia), dust/haze/smog, lightning on the ramp (ramp closure), heat/density altitude, bird-migration seasons.
5. **ATC / airspace / flow** — ATFM slots and ground delay programmes, runway configuration and capacity changes,
   holding, level/route restrictions, military airspace and flow-control delays (very relevant: Mainland China),
   ATC staffing shortages or strikes, airspace closures and conflict zones, GPS/GNSS interference, drone sightings,
   NOTAM-driven restrictions, curfews and noise abatement.
6. **Airport and ground** — runway closure/inspection/FOD/rubber removal, bird or wildlife strike and runway
   inspection delay, fuel supply shortage or fuel-truck delay, hydrant problems, gate/stand unavailability, towing/
   pushback tug faults, GPU/air-start unavailable, baggage-system failures, catering/cleaning delays, bus/stand
   shortages, jet-bridge failure, airport power or IT outage, terminal evacuation, security screening queues.
7. **Commercial / revenue** — overbooking and denied boarding, no-shows and standby, connecting-pax holds,
   group/VIP/charter, cargo/mail loading problems, dangerous-goods discrepancies, weight-and-balance corrections,
   last-minute passenger/bag count changes, fuel-price changes and tankering opportunities, ground-handler
   performance, passenger compensation rules by region (EU261 / UK261 / US DOT / China / HK / Japan / Korea / Taiwan /
   Singapore), on-time-performance metrics and delay attribution.
8. **Security and regulatory** — bomb threats and suspicious items, unattended bags, laser strikes, drone sightings,
   unruly-passenger security procedures, hijack/unlawful-interference codes (describe only at a high level),
   immigration/health requirements, NOTAM/regulatory changes, aircraft documentation problems, ETOPS/RVSM/PBN
   approval constraints.
9. **IT and systems** — dispatch / load-control / check-in / departure-control system outages (for example large
   software or vendor failures), EFB / navigation-database problems, ACARS/datalink outages, fuel-system IT failures,
   airport or ANSP system outages, cyber incidents (high level only).
10. **Anything else** — categories I did not list that appear repeatedly in delay-cause statistics or safety
    databases (e.g. late inbound aircraft / rotation knock-on, ground-handling damage, tail strike, wake turbulence
    encounter, lavatory/water issues, cabin crew shortages, door seal, animals in hold, pilot-reported fumes).

## 3. Mandatory baselines (statistics that anchor the random model)

Build `ops-delay-baselines.json` from the best free sources you can find and verify:

- **Delay-cause shares** by cause and region (IATA delay codes / AHM 730 taxonomy, EUROCONTROL CODA digests, US BTS
  on-time cause reports, and any Asia-Pacific or Hong Kong/Taiwan/Japan/China figures you can find). Give shares and
  mean delay minutes per cause.
- **Cancellation, diversion and return-to-block rates** per 1,000 flights, with the source year and region.
- **Airport-specific context** for the airports in section 7: typical taxi times, capacity/congestion, weather
  seasonality (typhoon season, fog season, winter operations), known curfews and slot regimes, notable hazards
  (terrain, bird activity, runway length limits, single-runway status).
- **On-time-performance** benchmarks for the regional Asia-Pacific operation.

## 4. Required fields for every scenario

Produce one JSON object per scenario with at least:

```json
{
  "id": "STABLE_UPPER_SNAKE_ID",
  "category": "TECHNICAL | MEDICAL | CREW | WEATHER | ATC | AIRPORT | COMMERCIAL | SECURITY | IT | OTHER",
  "title": "short human title",
  "description": "2-4 sentences: what actually happens in the real world",
  "hooks": ["PREFLIGHT", "CRUISE"],
  "applicability": {
    "aircraftTypes": ["A21N", "ALL"],
    "regions": ["HKG", "CN", "JP", "ALL"],
    "months": [6,7,8,9],
    "dayNight": "ANY",
    "weatherRequired": null,
    "minSectorMin": null
  },
  "realWorldRate": { "per": "flight | departure | flight_hour | 10k_flights", "value": 0.0, "basis": "what the number means", "source": "URL", "confidence": "high|medium|low", "asOf": "YYYY-MM-DD" },
  "gameRate": { "realistic": 0.0, "normal": 0.0, "frequent": 0.0, "scalingNote": "why these multipliers are sensible" },
  "severity": { "minor": 0.0, "moderate": 0.0, "severe": 0.0 },
  "effectsBySeverity": { "minor": { }, "moderate": { }, "severe": { } },
  "pilotDecisions": [
    { "id": "ACCEPT_DELAY", "label": "Accept delay", "consequences": "plain-language outcome" }
  ],
  "correlations": { "causes": ["SCENARIO_ID"], "causedBy": ["SCENARIO_ID"], "excludes": ["SCENARIO_ID"] },
  "recurrence": { "repeatChance": 0.0, "windowFlights": 0, "note": "e.g. same defect reappearing, same weather system affecting next sectors" },
  "messageTemplates": {
    "ioc_initial": "original OCC-style text with {PLACEHOLDERS}",
    "ioc_advice": "…",
    "ioc_resolution": "…"
  },
  "simVerification": null,
  "sources": ["URL"],
  "dataStatus": "SOURCED | ESTIMATE | NOT_FOUND"
}
```

- `effectsBySeverity` must use only the effect keys in section 1. If a real effect has no key, add it under
  `"unmappedEffects"` with an explanation instead of dropping it.
- **Weights must sum sensibly**: `severity` values sum to 1; rates must be internally consistent across scenarios
  (a rare emergency must not be generated as often as a common nuisance fault).
- Give **correlations**: bad weather raises delay and diversion scenarios; a late inbound aircraft raises delay and
  crew-FDP scenarios; typhoon season changes the relevant rates. Provide a `correlationRules` section for these.
- Mark each scenario with an **`implementationTier`**: `1` = common and high impact (build first), `2` = valuable
  but less common, `3` = rare / spectacular. State the reason.

## 5. Claims to verify (unverified — confirm, correct or mark NOT FOUND)

- IATA reports roughly 1 unruly-passenger incident per 400–600 flights in recent years.
- US FAA wildlife-strike database: about 15,000–20,000 reported strikes a year in the US; a small fraction damages aircraft.
- Medical events: roughly 1 per 600 flights in an NEJM study; higher in newer studies; diversion in roughly 7–13% of cases.
- In-flight engine shutdowns on modern twins are on the order of 1 per 100,000+ engine flight hours.
- Late-arriving aircraft is the largest single cause of US reportable delay minutes; weather and ATC come after it.
- Hong Kong Signal No. 8 typhoon closures disrupt hundreds of flights, and the airport usually reopens within about 1–2 days.
- GNSS/GPS interference has become common in parts of Europe, the Middle East and the Black Sea region.
- The July 2024 vendor software update failure caused tens of thousands of delays and thousands of cancellations.

## 6. Output files (all under `docs/research/ops/`)

1. `ops-research-report.md` — findings by category, what you could and could not verify, source quality, and a short list
   of the 20 most important scenarios with the reasoning for their ranking.
2. `ops-scenarios.technical.json`, `ops-scenarios.medical-passenger.json`, `ops-scenarios.crew.json`,
   `ops-scenarios.weather.json`, `ops-scenarios.atc-airspace.json`, `ops-scenarios.airport-ground.json`,
   `ops-scenarios.commercial.json`, `ops-scenarios.security-regulatory.json`, `ops-scenarios.it-systems.json`,
   `ops-scenarios.other.json` — each `{ "asOf": "...", "category": "...", "scenarios": [ ... ] }`.
3. `ops-delay-baselines.json` — section 3.
4. `ops-regional-seasonal.json` — hazards by region and month for the airports in section 7 (typhoon, fog, winter,
   monsoon, volcanic, bird migration, congestion peaks), each with a probability or frequency and a source.
5. `ops-correlation-rules.json` — rules linking weather/season/late-inbound/aircraft-age to scenario rates.
6. `ops-sources.json` — a register of every source used: URL, publisher, date, licence, free/paywalled, reliability note.
7. `ops-gaps.md` — what you could not find, and which scenarios therefore rest on `ESTIMATE` values.

Large outputs: write one file per category as above rather than one huge file, and **validate that every JSON file
parses**. Keep text values plain (no markdown inside JSON strings).

## 7. Airports (for regional and seasonal data)

HKG/VHHH, TPE/RCTP, KHH/RCKH, FUK/RJFF, KIX/RJBB, NGO/RJGG, ICN/RKSI, BKK/VTBS, HKT/VTSP, SIN/WSSS, KUL/WMKK,
PEN/WMKP, HAN/VVNB, SGN/VVTS, KTI/VDTI, MNL/RPLL, CEB/RPVM, CAN/ZGGG, XMN/ZSAM, FOC/ZSFZ, HAK/ZJHK, WNZ/ZSWZ,
HGH/ZSHC, NGB/ZSNB, CSX/ZGHA, WUH/ZHHH, NKG/ZSNJ, PVG/ZSPD, CKG/ZUCK, TFU/ZUTF, CGO/ZHCC, XIY/ZLXY, TAO/ZSQD,
PEK/ZBAA, HRB/ZYHB, SHA/ZSSS, NRT/RJAA, HND/RJTT, CTS/RJCC, DPS/WADD, CGK/WIII, SUB/WARR.

## 8. Publish to GitHub when finished

Repository: `https://github.com/CXGSRJKL/DispatchX.git`

1. Create a **new branch `research/ops-scenarios` from `origin/main`**. Never push to `main`, `multi-airline` or
   `merge-live-schedule`, and never force-push.
2. Use the GitHub no-reply identity for this repository only:
   ```bash
   git config user.name  "Joe Li"
   git config user.email "284874657+CXGSRJKL@users.noreply.github.com"
   ```
3. Add **only** files under `docs/research/ops/`. Do not modify any other file. No secrets, API keys, tokens or personal
   email addresses in any file.
4. Validate JSON, commit, check the author, push:
   ```bash
   cd /home/antigravity/CXGSRJKL/DispatchX
   git fetch origin
   git checkout -b research/ops-scenarios origin/main
   for f in docs/research/ops/*.json; do python3 -c "import json,sys; json.load(open('$f')); print('valid JSON: $f')"; done
   git add docs/research/ops/
   git status --short            # must list only docs/research/ops/ files
   git commit -m "Add real-world ops scenario research catalogue"
   git log -1 --format='%H %an <%ae>'   # must be Joe Li <284874657+CXGSRJKL@users.noreply.github.com>
   git push -u origin research/ops-scenarios
   ```
5. Reply with: the commit hash, the output of `git ls-remote --heads origin research/ops-scenarios`, the file list with
   sizes, the number of scenarios per category, how many are `SOURCED` vs `ESTIMATE` vs `NOT_FOUND`, and the
   ten claims or areas you are least sure about.

Do not implement anything in the app. Research and publishing only.
