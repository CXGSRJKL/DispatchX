# DispatchX Research Report: IOC, Fuel Pricing, Tankering & In-Flight Events

**As-Of Date:** 2026-12-06  
**Scope:** Research backing DispatchX simulation features (IOC/OCC messaging, fuel pricing & tankering, medical emergencies, fuel leaks, MSFS 2024 SimConnect feasibility, and diversion-suitability data).

---

## R1 — Jet Fuel Prices: What Can Legitimately Be Searched Online?

### Findings
- **Can airport-level commercial jet-fuel prices be found online for free?** **No.** Commercial airline fuel is sold under confidential bilateral/into-plane contracts referencing Platts, Argus, or ICIS benchmarks plus negotiated differentials. Free public sources only provide regional/spot benchmarks or general-aviation (GA) retail FBO prices.
- **Candidate sources evaluated:**
  1. **US EIA Spot Prices (`PET.EER_EPJK_PF4_RGC_DPG.D`):** Free, US Government public domain, daily/weekly US Gulf Coast Kerosene-Type Jet Fuel Spot FOB. Latest print: **$3.34/gal ($140.28/bbl)** on 2026-12-01 ([EIA](https://www.eia.gov/petroleum/prices/), [OilPriceAPI](https://www.oilpriceapi.com/live/jet-fuel-price)). Free API available.
  2. **IATA Jet Fuel Price Monitor:** Weekly global & regional index (North America, Europe, Asia & Oceania, Latin America, Middle East & Africa). Public summary figures appear in press/news ([MTS Insights](https://www.mtsinsights.com/events/4104/), [CargoFacts](https://cargofacts.com/future/fuel-sustainability/global-average-price-of-jet-fuel-falls-for-fourth-consecutive-week/)), but raw CSV/API feeds require paid subscription/membership.
  3. **AirNav / FBO Price Pages:** Free HTML, US-focused GA retail Jet-A prices (includes FBO margin and retail taxes). Not representative of airline commercial into-plane contract pricing.
  4. **Platts / Argus:** Paywalled, proprietary, unusable for a free hobby project.
- **Unit conversions:** Jet A-1 density ≈ **0.80 kg/L**, 1 US gal ≈ **3.785 L** → 1 US gal ≈ **3.028 kg**. At $3.34/gal, baseline ≈ **$1.10/kg**.
- **Price difference drivers:** Refinery proximity (e.g., Singapore/SIN has minimal transport markup), island/inland barge/pipeline logistics (e.g., HKT, CEB, inland China), international commercial fuel tax exemptions vs. domestic VAT/excise, into-plane & hydrant throughput fees, and local supply/export controls.

### Unknowns
- Exact contracted into-plane differentials at individual Asian airports (confidential).

### Recommended Defaults
- `fuel.densityKgPerL = 0.80 (0.775–0.840)` — standard Jet A-1 / high confidence
- `fuel.baselineUsdPerKg = 1.10 (0.65–1.80)` — derived from EIA 2026-12-01 spot / medium confidence
- `fuel.priceStaleDays = 14 (7–30)` — ESTIMATE based on weekly EIA/IATA release cadence / medium confidence

### Risks / Caveats
- Using US Gulf Coast spot as a global baseline misses regional crack-spread spikes (e.g., 2026 Middle East/Asia supply disruptions).

---

## R2 — Tankering Economics

### Findings
- **Cost-to-carry (weight penalty):** Carrying extra fuel increases induced drag and fuel burn. **ICAO Doc 10013** (*Operational Opportunities to Reduce Fuel Burn and Emissions*, [PDF](https://www.icao.int/sites/default/files/APAC/Meetings/2026/2026%20APAC%20SAP%20TRAINING/3%20-%20Presentations/Doc.10013-EN%20Operational%20Opportunities%20to%20Reduce%20Fuel%20Burn%20and%20Emissions.PDF)) states the extra fuel burn is **2.5% to 4.5% of the additional weight per hour of flight**. [ALG Global (2026)](https://www.alg-global.com/blog/aviation/fuel-tankering-aviation-when-fuel-savings-become-compliance-risk) cites **2–5% per hour**.
- **Break-even condition:** Let $P_A$ be departure fuel price ($/kg), $P_B$ be destination fuel price ($/kg), $t$ be flight time (hours), and $b$ be burn penalty per hour (e.g., `0.035`). Carrying $F$ kg of extra fuel burns $\Delta F = F \cdot b \cdot t$ kg en route, leaving $F(1 - b \cdot t)$ usable at $B$.
  - Break-even: $P_B \cdot (1 - b \cdot t) > P_A$, i.e. $\frac{P_B - P_A}{P_B} > b \cdot t$.
  - Net saving: $\text{Saving} = F \cdot [P_B(1 - b \cdot t) - P_A]$.
  - **Worked example (A321neo, 3 h sector):** $P_A = \$1.12/\text{kg}$ (HKG), $P_B = \$1.24/\text{kg}$ (FUK), $b = 0.035/\text{h}$, $t = 3\text{ h}$, $F = 2,000\text{ kg}$. Usable at FUK = $2,000 \times (1 - 0.105) = 1,790\text{ kg}$. Saving = $1,790 \times 1.24 - 2,000 \times 1.12 = \$2,219.60 - \$2,240.00 = -\$20.40$ (net loss! Needs >10.5% price gap for 3 h). On a 1.5 h sector (e.g., HKG–TPE/MNL), $b \cdot t = 5.25\%$, so a 10% price gap yields positive savings.
- **Real-world constraints:** MLW (79.2 t on A321neo) and MTOW (93.5 t), brake/tyre wear, CO₂ emissions (3.16 kg CO₂/kg fuel), and **ReFuelEU Aviation** (since Jan 1, 2025, requires ≥90% annual uplift at EU airports, with €1,500/t shortfall penalties; [AeroCorner](https://aerocorner.com/news/lufthansa-frankfurt-jet-fuel-shortage-tankering/)).

### Unknowns
- Airline-specific internal minimum-saving thresholds (typically $50–$150 USD per sector to cover administrative/brake wear overhead).

### Recommended Defaults
- `tankering.burnPenaltyPerFlightHour = 0.035 (0.025–0.045)` — ICAO Doc 10013 / high confidence
- `tankering.minSavingUsd = 75 (30–150)` — ESTIMATE (EUROCONTROL/MDPI use €30 floor; $75 accounts for wear) / medium confidence
- `tankering.maxCarryFraction = 0.50 (0.25–0.80)` — ESTIMATE (cap tankered fuel at 50% of return trip fuel or MLW-limited) / medium confidence

### Risks / Caveats
- Always enforce `LandingWeight <= MLW` before recommending tankering.

---

## R3 — In-Flight Passenger Medical Emergencies

### Findings
- **Claim verification:** **Confirmed.** Peterson et al., *NEJM* 2013;368:2075–2083 ([abstract](https://library.au.int/outcomes-medical-emergencies-commercial-airline-flights-4)) analyzed 11,920 in-flight medical emergencies: **1 event per 604 flights**, physician passengers assisted in **48.1%**, and **7.3%** resulted in aircraft diversion (25.8% transported to hospital, 8.6% admitted, 0.3% died). A newer 2025 US study cited by [AirAdvisor (2026)](https://airadvisor.com/en/statistics/flight-diversions) found **1 event per 212 flights** with **1.7%** ending in diversion.
- **Decision process:** Captain holds final authority, advised by ground-based medical support (e.g., MedLink/StatMD) and company OCC/IOC. OCC communicates via ACARS/telex (confirming EMS/ambulance, customs/immigration, handling, and onward crew/pax recovery).
- **Operational consequences:** Median diversion delay ~3 h 34 min (60–240 min typical), extra fuel burn, €55,000–€82,000 cost, and potential crew duty-time exceedance.

### Unknowns
- Exact severity breakdown in Asian regional operations vs. US/global datasets.

### Recommended Defaults
- `medical.ratePerFlightRealistic = 0.002 (0.0016–0.0047)` — Peterson NEJM 2013 & 2025 US study / high confidence
- `medical.ratePerFlightGame = 0.02 (0.01–0.06)` — ESTIMATE (10× boost for engaging gameplay) / medium confidence
- `medical.diversionShare.minor = 0.0 (0.0–0.02)` — ESTIMATE / medium confidence
- `medical.diversionShare.moderate = 0.10 (0.05–0.20)` — ESTIMATE / medium confidence
- `medical.diversionShare.severe = 0.50 (0.30–0.80)` — ESTIMATE / medium confidence

---

## R4 — Fuel Leaks

### Findings
- **Verified real incident:** **Air Transat Flight 236** (24 Aug 2001, Airbus A330-243, C-GITS; [Portugal GPIAA Final Report 22/ACCID/2001](https://www.fss.aero/accident-reports/dvdfiles/PT/2001-08-24-PT.pdf), [FAA Lessons Learned](https://www.faa.gov/lessons_learned/transport_airplane/accidents/C-GITS)). Improper maintenance on the right engine fuel tube caused a crack and severe fuel leak. The crew misdiagnosed the imbalance and opened the crossfeed valve, draining the left tank too, resulting in dual-engine flameout and a 100+ km glide to Lajes Airport (Azores). All 306 aboard survived.
- **Detection & QRH logic:** Crews detect leaks via `FOB + Fuel Used != Initial FOB`, unexpected tank imbalance, or FMS destination fuel dropping below Final Reserve. Airbus QRH *FUEL LEAK* procedure ([Airbus Safety First](https://safetyfirst.airbus.com/fuel-leak-management-in-flight/)) strictly requires **crossfeed CLOSED** until a leak is ruled out, shutting down the leaking engine if confirmed, and diverting if predicted destination fuel < Final Reserve.
- **Ground leaks:** Detected on walk-around or refueling; refueling halts immediately, engineering inspects, causing 45–240 min delay or tail swap.

### Unknowns
- Exact global incidence rate of in-flight fuel leaks per flight (not publicly tabulated; extremely rare).

### Recommended Defaults
- `fuelLeak.ratePerFlightRealistic = 0.00001 (0.000005–0.00005)` — ESTIMATE / low confidence
- `fuelLeak.ratePerFlightGame = 0.005 (0.002–0.02)` — ESTIMATE (gameplay boost) / medium confidence
- `fuelLeak.kgPerMinute.minor = 5 (2–10)` — ESTIMATE (~300 kg/h, subtle) / low confidence
- `fuelLeak.kgPerMinute.moderate = 25 (15–40)` — ESTIMATE (~1,500 kg/h, clear imbalance) / low confidence
- `fuelLeak.kgPerMinute.severe = 80 (50–150)` — ESTIMATE (~4,800 kg/h, urgent diversion) / low confidence

---

## R5 — IOC / OCC Ad-Hoc Communications

### Findings
- Airline OCC/IOC sends crews pre-departure and in-flight uplinks via ACARS (short, uppercase telex-style lines).
- **10 common event types** modeled in `ioc-events.catalog.json`: Medical emergency, In-flight fuel leak, Ground fuel leak, Tankering advice, Aircraft tail swap, MEL deferral, AOG notice, Weather diversion, ATC flow delay, and Crew duty extension.

---

## R6 — MSFS 2024 Technical Feasibility (SimConnect)

### Findings
- **Writing fuel tank quantities:** In the MSFS 2024 SDK ([Aircraft Fuel Variables](https://docs.flightsimulator.com/msfs2024/retail/programming-apis/simvars/aircraft-simvars/aircraft-fuel-variables/)), legacy `FUEL TANK LEFT MAIN QUANTITY` etc. are settable (in Gallons, `FLOAT32`/`FLOAT64`), but modern aircraft use `[FUEL_SYSTEM]` (`FUELSYSTEM TANK QUANTITY:N`). **Crucially**, complex add-ons (**Fenix A320**, **PMDG 737/777**, **iniBuilds A350**) run custom external/WASM fuel systems and **override** direct SimConnect fuel writes ([Fenix GSX Guide](https://support.fenixsim.com/hc/en-us/articles/12374166453135-GSX-Integration-Guide)).
- **Triggering failures:** MSFS 2024 has native failure toggles, but add-on aircraft ignore them in favor of their own failure systems ([Fly Away Simulation](https://flyawaysimulation.com/ask/answers/simulate-recover-engine-failure-msfs-2024/)).
- **Reading FOB & Fuel Flow:** **Reliable** via SimConnect (`FUEL TOTAL QUANTITY`, `ENG FUEL FLOW PPH:N`) at 1–4 Hz.
- **GSX Pro conflict:** Do **not** write fuel SimVars while GSX Pro is actively refueling; GSX progressively loads fuel via the aircraft's own integration.

### Unknowns
- Exact SimConnect write behavior for every third-party MSFS 2024 airliner (e.g., iniBuilds A350) without live testing.

---

## R7 — Diversion-Suitability Data for Airports

### Findings
- **Free dataset:** **OurAirports** (`airports.csv`, `runways.csv`, [ourairports.com/data](https://ourairports.com/data/)) is **Public Domain**, updated nightly, and provides exact runway lengths, surfaces, and coordinates.
- **Gaps:** OurAirports does **not** include ARFF/rescue category or 24h opening hours (`null` in `airport-ops.seed.json`). Also, brand-new `VDTI` (Phnom Penh Techo) is not yet in `runways.csv`.
- **Minimum runway guidelines:**
  - **Narrow-body (A320/A321neo/737):** **1,800 m** (dry/wet factored diversion landing at ~MLW, sea level; [Fly Away Simulation](https://flyawaysimulation.com/ask/answers/a320-landing-distance-simulator/)).
  - **Wide-body (777/787/A350):** **2,400 m** (typical diversion landing at ~MLW; [Jettly](https://jettly.com/post/how-long-of-a-runway-does-a-777-need)).

---

## Recommended Constants Summary

| constant | default | range | unit | confidence | source |
|---|---|---|---|---|---|
| `tankering.burnPenaltyPerFlightHour` | 0.035 | 0.025–0.045 | fraction/h | high | ICAO Doc 10013 |
| `tankering.minSavingUsd` | 75 | 30–150 | USD | medium | ESTIMATE |
| `tankering.maxCarryFraction` | 0.50 | 0.25–0.80 | fraction | medium | ESTIMATE |
| `fuel.densityKgPerL` | 0.80 | 0.775–0.840 | kg/L | high | Jet A-1 spec |
| `fuel.baselineUsdPerKg` | 1.10 | 0.65–1.80 | USD/kg | medium | US EIA (2026-12-01) |
| `fuel.priceStaleDays` | 14 | 7–30 | days | medium | ESTIMATE |
| `medical.ratePerFlightRealistic` | 0.002 | 0.0016–0.0047 | per flight | high | Peterson NEJM 2013 |
| `medical.ratePerFlightGame` | 0.02 | 0.01–0.06 | per flight | medium | ESTIMATE |
| `medical.diversionShare.minor` | 0.0 | 0.0–0.02 | fraction | medium | ESTIMATE |
| `medical.diversionShare.moderate` | 0.10 | 0.05–0.20 | fraction | medium | ESTIMATE |
| `medical.diversionShare.severe` | 0.50 | 0.30–0.80 | fraction | medium | ESTIMATE |
| `fuelLeak.ratePerFlightRealistic` | 0.00001 | 0.000005–0.00005 | per flight | low | ESTIMATE |
| `fuelLeak.ratePerFlightGame` | 0.005 | 0.002–0.02 | per flight | medium | ESTIMATE |
| `fuelLeak.kgPerMinute.minor` | 5 | 2–10 | kg/min | low | ESTIMATE |
| `fuelLeak.kgPerMinute.moderate` | 25 | 15–40 | kg/min | low | ESTIMATE |
| `fuelLeak.kgPerMinute.severe` | 80 | 50–150 | kg/min | low | ESTIMATE |
| `diversion.minRunwayM.narrowbody` | 1800 | 1600–2000 | m | high | A320/A321 perf |
| `diversion.minRunwayM.widebody` | 2400 | 2200–2700 | m | high | B777/A350 perf |
