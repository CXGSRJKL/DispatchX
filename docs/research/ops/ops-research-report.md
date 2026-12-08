# DispatchX Operational Disruptions Research Report

**As-Of Date:** 2026-12-06  
**Scope:** Evidence-based catalogue of real-world airline operational disruptions across 10 categories, delay baselines (US BTS, EUROCONTROL CODA, Asia-Pacific), seasonal/regional hazards for 42 Asia-Pacific airports, and correlation rules.

---

## 1. Verification of Claims (Section 5)

1. **IATA unruly-passenger rate:** **CONFIRMED & UPDATED.** IATA's 2025 Fact Sheet (140+ operators) reports **1 incident per 355 flights in 2025**, improved from **1 per 307 in 2024** (and 1 per 568 in 2022) ([IATA](https://www.iata.org/en/iata-repository/pressroom/fact-sheets/fact-sheet-unruly-passengers/)).
2. **US FAA wildlife-strike database:** **CONFIRMED & UPDATED.** In 2025, **24,447** wildlife-strike reports were entered into the FAA NWSD (up 9.3% from 22,371 in 2024); voluntary reporting is uneven across Part 139 vs GA airports, and only a small fraction causes aircraft damage ([CASRAI/FAA NWSD](https://casrai.org/guides/faa-wildlife-strike-database)).
3. **Medical events:** **CONFIRMED & UPDATED.** Peterson et al. (*NEJM* 2013) found **1 per 604 flights** with **7.3%** ending in diversion ([abstract](https://library.au.int/outcomes-medical-emergencies-commercial-airline-flights-4)). A newer 2025 US study of 77,790 events found **1 per 212 flights** with **1.7%** ending in diversion ([AirAdvisor](https://airadvisor.com/en/statistics/flight-diversions)).
4. **In-flight engine shutdowns (IFSD):** **CONFIRMED.** FAA 14 CFR Part 121 Appendix P / ETOPS requires a world-fleet 12-month rolling IFSD rate better than **1 per 20,000 engine hours** (ETOPS-120), **1 per 50,000** (ETOPS-180), and **1 per 100,000** (beyond ETOPS-180) ([FAA](https://www.faa.gov/sites/faa.gov/files/appendix_k.pdf)).
5. **Late-arriving aircraft as largest US delay cause:** **CONFIRMED.** In Q1–Q3 2025 BTS data, **Late-Arriving Aircraft** accounted for **39.7%** of total delay minutes, followed by **Air Carrier** (**31.8%**), **National Aviation System** (**21.4%**), **Extreme Weather** (**6.9%**), and **Security** (**0.13%**) ([Travel Agent Central / SkyRefund](https://www.travelagentcentral.com/transportation/report-us-travelers-lost-15-million-hours-flight-delays-2025)).
6. **Hong Kong Signal No. 8 typhoon closures:** **CONFIRMED (with nuance).** HKIA remains technically open, but airlines cancel/delay flights in bulk: e.g., Typhoon Noul (July 2026, Signal 8/9) grounded ~360–400 flights over a weekend, with normal operations resuming the following morning ([HKIA PR](https://www.hongkongairport.com/en/media-centre/press-release/2026/pr_1878), [Wego](https://blog.wego.com/hong-kong-typhoon-signals/)).
7. **GNSS/GPS interference:** **CONFIRMED.** EASA & EUROCONTROL (March 2026 Action Plan, SIB 2022-02R4) confirm GNSS jamming/spoofing is now routine near the Black Sea, Middle East, Eastern Mediterranean, Baltic Sea, and Arctic ([EASA](https://www.easa.europa.eu/en/newsroom-and-events/press-releases/easa-and-eurocontrol-publish-joint-action-plan-ensure-safe-operations-during-gnss-interference)).
8. **July 2024 CrowdStrike outage:** **CONFIRMED.** The July 19, 2024 faulty Falcon update caused **10,000+ global cancellations** (Delta alone cancelled ~5,470–7,000 flights over 5 days) and tens of thousands of delays ([Oxford Economics](https://www.oxfordeconomics.com/resource/crowdstrike-update-grounds-thousands-of-flights/)).

---

## 2. Source Quality Summary

- **High-reliability free primary sources:** US BTS TranStats, EUROCONTROL CODA, FAA NWSD, FAA ETOPS regulations, CAAC Statistical Bulletins, HKIA press releases, EASA SIBs, OurAirports (Public Domain), ADRC disaster bulletins.
- **Free summaries of paywalled analytics:** Cirium OTP Review, OAG OTP reports, IATA Fact Sheets (full raw feeds require paid subscriptions).

---

## 3. Top 20 Most Important Scenarios (Ranked by Frequency × Operational Impact)

1. `OTHER_LATE_INBOUND_ROTATION` — #1 delay cause in both US BTS (39.7%) and EUROCONTROL CODA (46%).
2. `ATC_ATFM_SLOT_DELAY` — Daily flow-control reality across congested hubs.
3. `ATC_HOLDING_CONGESTION` — Directly tests arrival/reserve fuel management.
4. `COMM_TANKERING_OPPORTUNITY` — Core economic dispatch feature.
5. `WX_THUNDERSTORM_CONVECTION` — Most frequent weather disruption across Asia-Pacific.
6. `COMM_LOADSHEET_WB_CORR` — Frequent pre-pushback ZFW/CG update.
7. `APT_GATE_CONFLICT` — High-frequency hub turnaround bottleneck.
8. `APT_BAGGAGE_HANDLING` — Common ground-out delay affecting ZFW.
9. `COMM_PAX_MISCONNECT_HOLD` — Classic hub OCC OTP-vs-revenue decision.
10. `APT_FUELLING_DELAY` — Pairs directly with GSX Pro refuelling monitor.
11. `TECH_APU_INOP` — Most common MEL affecting ground support and fuel.
12. `CREW_SICKNESS_PRE_REPORT` — Integrates directly with crew rostering.
13. `CREW_FDP_EXCEEDED` — Core CAD 371 commander-discretion mechanic.
14. `ATC_MILITARY_FLOW_CN` — Essential realism for Mainland China routes.
15. `WX_TYPHOON_CLOSURE` — Signature seasonal disruption for Hong Kong / Taiwan / Japan / Philippines.
16. `WX_LOW_VIS_CAT23` — Tests LVP, MEL avionics, and alternate fuel.
17. `TECH_BLEED_PACK_MEL` — High-frequency ATA 21/36 defect with FL cap & fuel penalty.
18. `MED_INFLIGHT_EMERGENCY` — Classic sourced IOC diversion decision (1 in 604 flights).
19. `MED_UNRULY_PASSENGER` — Verified 1 in 355 flights (IATA 2025).
20. `APT_WILDLIFE_STRIKE` — Verified FAA NWSD rate with runway inspection & airframe check.
