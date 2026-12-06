# Prompt 1 — Gemini: research for the IOC, fuel-price and tankering features

Paste everything below the line into Gemini (use Deep Research / the strongest research mode with web access).
Save its outputs into this repo under `docs/research/` as named in section 5, then use them as input for prompt 2 (DeepSeek).

---

## Role

You are a careful aviation operations researcher. I am building **DispatchX**, a hobby airline-dispatch and crew-roster
companion app for Microsoft Flight Simulator 2024. It is a **simulation**, not an operational tool. I want realistic,
well-sourced numbers and behaviours so the game feels credible, and I need clear separation between what is *known*,
what is *estimated* and what you *could not find*.

## Ground rules (very important)

1. **Cite everything.** For each factual claim give the source URL, publisher, publication/retrieval date and licence
   where known. Prefer primary sources (regulators, ICAO/IATA/EIA publications, manufacturer documents, peer-reviewed
   papers, airport authority pages, accident-investigation reports).
2. **Never invent data.** If a figure cannot be found, write `NOT FOUND` and say what you tried. Do not interpolate silently.
   If you estimate, label it `ESTIMATE`, state the method and give a confidence of `high`, `medium` or `low`.
3. **Statistics I half-remember are listed as "claims to verify" — treat them as unverified, confirm or correct them.**
4. **Respect licences and paywalls.** Do not scrape or reproduce paywalled data (Platts, Argus, etc.). Tell me which
   sources are free, which need an account, and which are unusable for a free hobby project and why.
5. Keep it practical: I need **numbers I can put in a config file**, with defaults, ranges and where they came from.
6. Today's date matters for price data. Give an `asOf` date for everything time-sensitive.

## 1. Project context (so your answers fit)

- DispatchX has airline "profiles". The first one is **Cathay Pacific A321neo regional network from Hong Kong (VHHH)**,
  so research should cover the airports listed below. Other profiles (generated from OpenFlights route data) will use
  other airports, so prefer methods that **generalise worldwide**, not one-off values.
- Aircraft modelled: A321neo (CFM LEAP-1A32, ~2,350 kg/h burn, MTOW ~93.5 t, MLW ~79.2 t, max fuel ~18,860 kg, typical
  sectors 1–4 h) plus other narrow/wide-body types.
- The app already does: seasonal demand and fares, loadsheet and fuel planning (trip, contingency 5%, alternate, final
  reserve, taxi, captain extra), a tech-log/MEL system, a signed fuel-release flow with GSX Pro monitoring, and live
  OOOI/ACARS tracking from the simulator (fuel on board, position, phase, touchdown rate).
- New features I want to design: an **IOC / OCC (Integrated Operations Control)** department that sends crews ad-hoc
  messages, **tankering** (carry extra fuel from a cheap-fuel airport to avoid buying expensive fuel at the next one), and
  random **in-flight events** (passenger medical emergency needing a possible diversion; fuel leak).

### Airports to cover (IATA/ICAO city)
HKG/VHHH Hong Kong; TPE/RCTP Taipei; KHH/RCKH Kaohsiung; FUK/RJFF Fukuoka; KIX/RJBB Osaka; NGO/RJGG Nagoya; ICN/RKSI Seoul;
BKK/VTBS Bangkok; HKT/VTSP Phuket; SIN/WSSS Singapore; KUL/WMKK Kuala Lumpur; PEN/WMKP Penang; HAN/VVNB Hanoi;
SGN/VVTS Ho Chi Minh City; KTI/VDTI Phnom Penh; MNL/RPLL Manila; CEB/RPVM Cebu; CAN/ZGGG Guangzhou; XMN/ZSAM Xiamen;
FOC/ZSFZ Fuzhou; HAK/ZJHK Haikou; WNZ/ZSWZ Wenzhou; HGH/ZSHC Hangzhou; NGB/ZSNB Ningbo; CSX/ZGHA Changsha; WUH/ZHHH Wuhan;
NKG/ZSNJ Nanjing; PVG/ZSPD Shanghai; CKG/ZUCK Chongqing; CTU/ZUUU Chengdu Shuangliu; TFU/ZUTF Chengdu Tianfu;
CGO/ZHCC Zhengzhou; XIY/ZLXY Xi'an; TAO/ZSQD Qingdao; PEK/ZBAA Beijing.

## 2. Research tasks

### R1 — Jet fuel prices: what can legitimately be searched online?
Answer the question directly: **can airport-level jet-fuel prices be found online for free, and how reliable are they?**
1. Evaluate each candidate source (do not assume — check): IATA Jet Fuel Price Monitor, US EIA spot prices (and its API),
   airport-authority fuel tariffs / into-plane fee schedules, government or regulator price notices (for example price
   controls in some countries), AirNav / FBO price pages (general-aviation retail — say whether they are relevant to
   airline fuel), fuel-index providers with free tiers, and anything else you find. For each: coverage (airports or
   regions), update frequency, licence/terms, access method (API / CSV / HTML), and whether it is usable in a free app.
2. State plainly that airline **contract** prices are confidential, and explain what that means for realism.
3. Explain the **drivers of price differences between airports** (fuel tax or exemption for international commercial
   flights, into-plane and throughput fees, supply route/island premium, refinery proximity, currency, regulated pricing)
   so a model can reproduce believable differences.
4. Propose a **simple, defensible pricing model**: a regional or global baseline (USD/kg, with `asOf`) × an airport
   index. Give the index for every airport in the list above with a basis (`published` / `derived` / `estimate`),
   confidence and a one-line reason. Unit conversions to document: density ~0.8 kg/L, 1 US gal ≈ 3.785 L.
5. Recommend how often the data should be refreshed and a **staleness policy** (when should the app warn that prices are old).

### R2 — Tankering economics
1. Give the standard **cost-to-carry** model: the extra fuel burned to carry extra fuel, as a % of the extra fuel per flight
   hour, for narrow-body (A320 family / 737) and wide-body aircraft, with sources and a defensible default and range.
2. Derive the **break-even price condition** and net-saving formula, and show a worked example for an A321neo flying
   a 3 h sector with a given price difference. State assumptions.
3. List the real-world **constraints and policies**: landing/takeoff weight limits, brake/tyre/structural considerations,
   minimum saving thresholds airlines use, environmental policies that discourage tankering (CO2), airport/regulatory
   limits, and fuel-quality or staleness concerns.
4. Give sensible default parameters for a game: minimum saving to recommend (in USD), cap on tankered fuel, and how to
   handle a round trip (tanker for the return leg only).

### R3 — In-flight passenger medical emergencies
1. Verify or correct these **claims to verify**: about 1 medical event per ~600 flights and roughly 7% of events leading
   to a diversion (commonly cited from a 2013 NEJM study of a ground-based medical support provider). Give the primary
   source, the exact numbers, and anything newer.
2. Incidence by flight length / passenger count, typical severity mix, how often a doctor/medical professional is on
   board, outcome and diversion rates.
3. How the **decision process works**: captain's authority, ground-based medical advice services, company/OCC role,
   what the OCC communicates (typical ACARS/telex content), and criteria for choosing a diversion airport (distance,
   medical facilities, runway length for the type, ARFF category, customs/handling, curfew, slot, weather).
4. Typical **operational consequences**: extra flight time, extra fuel, ground time, ambulance handling, onward
   disposition of the aircraft and crew duty impacts. Give ranges, not single points.
5. Give **probabilities for a game**: a "realistic" rate per flight and a boosted "gameplay" rate, plus a severity
   distribution (minor / moderate / severe) and the share of each that should recommend diverting vs continuing.

### R4 — Fuel leaks
1. List **verified real incidents** involving an in-flight or pre-departure fuel leak on airliners (for example one
   widely discussed Atlantic-crossing glider-landing incident — confirm details and the cause), with dates, aircraft,
   investigation-report links and lessons. Do not include anything you cannot source.
2. How crews **detect** a leak (fuel used vs fuel remaining mismatch against the flight plan, imbalance, FMS predictions)
   and the generic procedure/decision logic (QRH-style: verify, stop crossfeed, divert if predicted fuel at destination
   falls below final reserve). Use manufacturer or regulator documents; say clearly if a document is not public.
3. Realistic **incidence per flight** if any data exists, and plausible leak rates (kg per minute) for a minor, moderate
   and severe leak, labelled as estimates where needed.
4. How a **ground** (walk-around) leak finding differs: what happens to the aircraft and the flight.

### R5 — IOC / OCC ad-hoc communications
1. Describe what an airline OCC/IOC actually sends to crews in flight and before departure (ACARS free text, uplinks).
2. List the **10 most common ad-hoc event types** relevant to a simulator airline game (for example medical diversion,
   weather diversion, airport closure, ATC flow delay, tech/MEL notice, aircraft swap, crew duty extension, unruly
   passenger, security, fuel advisory), each with: realistic frequency, severity, typical crew action, typical delay.
3. Provide **example message texts in ACARS telex style** (short upper-case lines) for: medical diversion advice,
   continue-with-medical-assistance advice, fuel-leak advisory, tankering recommendation, aircraft swap due to AOG, MEL
   deferral notice, and grounding notice. Keep them generic, no real airline branding.

### R6 — Microsoft Flight Simulator 2024 technical feasibility (SimConnect)
Answer with documentation links or forum evidence, and say `UNKNOWN` where unsure:
1. Can SimConnect **write** fuel tank quantities in MSFS 2024 (for example `FUEL TANK LEFT MAIN QUANTITY` and similar,
   or `FUEL TOTAL QUANTITY`)? Are they settable? Do popular add-on aircraft (FlyByWire A32NX/A380X, Fenix A320, PMDG 737,
   iniBuilds A350, default MSFS airliners) **honour** it or override it from their own fuel systems?
2. Does MSFS 2024 expose a way to **trigger failures** programmatically (including fuel leak or engine failure) via
   SimConnect, the failure system, or an SDK API? Document names and limits.
3. How reliable is reading **fuel on board** and **fuel flow** per engine for a leak-detection feature (units, update rate)?
4. Any known issues when external tools modify fuel while GSX Pro (the ground-handling add-on) is refuelling.

### R7 — Diversion-suitability data for airports
1. Which **free, licence-friendly datasets** give runway length, surface and (if any) ARFF/rescue category and opening
   hours per airport? (OurAirports is one candidate; check its licence and fields; look for alternatives for ARFF
   category.) Explain gaps.
2. Fill the table in section 5 for the airports above. Where ARFF category or 24h operation is not publicly available,
   use `null` and explain; do not guess.
3. Give a **minimum-runway guideline** for A320-family and 777/787-size aircraft landing at typical diversion weights
   (state assumptions about weight and runway condition), so the game can exclude unsuitable airports.

## 3. Output files and format

Produce these, in this order. Use exactly these file names and keys so my implementer can ingest them directly.

### 3.1 `research-report.md`
One section per task (R1–R7). Each section: **Findings** (cited), **Unknowns**, **Recommended defaults** (a bullet list of
`name = value (range) — source/confidence`), and **Risks / caveats**. End with a table of **all recommended constants**:

| constant | default | range | unit | confidence | source |
|---|---|---|---|---|---|

Include at least: `tankering.burnPenaltyPerFlightHour`, `tankering.minSavingUsd`, `tankering.maxCarryFraction`,
`fuel.densityKgPerL`, `fuel.priceStaleDays`, `medical.ratePerFlightRealistic`, `medical.ratePerFlightGame`,
`medical.diversionShare.minor|moderate|severe`, `fuelLeak.ratePerFlightRealistic`, `fuelLeak.ratePerFlightGame`,
`fuelLeak.kgPerMinute.minor|moderate|severe`, `diversion.minRunwayM.narrowbody|widebody`.

### 3.2 `fuel-prices.seed.json`
```json
{
  "asOf": "YYYY-MM-DD",
  "unit": "USD_per_kg",
  "baseline": { "label": "text", "usdPerKg": 0.0, "basis": "published|derived|estimate", "sources": ["url"] },
  "airports": {
    "VHHH": {
      "iata": "HKG", "usdPerKg": 0.0, "indexVsBaseline": 1.0,
      "basis": "published|derived|estimate", "confidence": "high|medium|low",
      "drivers": ["short reason"], "sources": ["url"]
    }
  },
  "notes": ["text"]
}
```
Include every airport in the list. If a price truly cannot be justified, use `"usdPerKg": null` and explain in `notes`.

### 3.3 `airport-ops.seed.json`
```json
{
  "VHHH": {
    "iata": "HKG", "longestRunwayM": 0, "surface": "ASPH", "arffCategory": null, "open24h": null,
    "confidence": "high|medium|low", "sources": ["url"]
  }
}
```

### 3.4 `ioc-events.catalog.json`
```json
{
  "events": [
    {
      "id": "MEDICAL", "title": "text", "description": "text",
      "realWorldRatePerFlight": { "value": 0.0, "basis": "text", "source": "url" },
      "suggestedGameRatePerFlight": { "realistic": 0.0, "normal": 0.0, "frequent": 0.0 },
      "phases": ["CLIMB", "CRUISE", "DESCENT"],
      "severity": { "minor": 0.0, "moderate": 0.0, "severe": 0.0 },
      "diversionShareBySeverity": { "minor": 0.0, "moderate": 0.0, "severe": 0.0 },
      "typicalDelayMin": { "min": 0, "max": 0 },
      "messageTemplates": { "advice_divert": "UPPER CASE TELEX TEXT", "advice_continue": "TEXT" },
      "sources": ["url"]
    }
  ]
}
```
Cover at least `MEDICAL`, `FUEL_LEAK_INFLIGHT`, `FUEL_LEAK_GROUND`, `TANKERING_ADVICE`, `AIRCRAFT_SWAP`, `MEL_DEFERRAL`, `AOG_NOTICE`.

## 4. Quality checks before you answer
- Every number in the JSON files and the constants table has a source or an `ESTIMATE` label with a method.
- No placeholder values (`0.0`) are left behind; use `null` and an explanation instead.
- You separated **what real airlines do** from **what I should do for a game**.
- You listed anything that needs me to verify manually (for example pages behind a login).
- Finish with a short **"top 10 decisions for the implementer"** list.

## 5. Where I will save your outputs
`docs/research/research-report.md`, `docs/research/fuel-prices.seed.json`, `docs/research/airport-ops.seed.json`,
`docs/research/ioc-events.catalog.json`.
