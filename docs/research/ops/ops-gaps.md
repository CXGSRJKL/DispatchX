# DispatchX Operational Disruptions — Data Gaps & Estimates

**As-Of Date:** 2026-12-06

## 1. What Could Not Be Found (Free Public Sources)

1. **Per-ATA-chapter airline MEL/defect rates:** Airlines treat fleet reliability and MEL deferral rates by ATA chapter (21, 27, 28, 29, 32, 34, 36, 38, 49) as proprietary maintenance data. Only engine IFSD thresholds (FAA ETOPS) are publicly mandated.
2. **Airport-level commercial delay-cause breakdowns in Asia-Pacific:** Unlike US BTS and EUROCONTROL CODA, CAAC, HKCAD, and Japan MLIT do not publish free, granular per-cause delay-minute shares by airport.
3. **Ground-handling fault rates:** Exact per-flight rates for fuelling delays, tug/GPU faults, baggage belt outages, gate conflicts, and ramp damage are internal airline/ground-handler KPIs (`ESTIMATE` used).
4. **Crew sickness & FDP discretion rates:** Airlines do not publish crew sick-call rates or commander-discretion invocation frequencies (`ESTIMATE` used).
5. **Security threat & laser strike global rates:** Exact commercial-airline denominators for bomb threats and laser strikes outside US/UK national summaries are incomplete (`ESTIMATE` used).
6. **VDTI (Phnom Penh Techo) runway data:** Not yet present in OurAirports `runways.csv` as of 2026-12-05 (`null` in `ops-regional-seasonal.json`).

## 2. Scenarios Resting on `ESTIMATE`

Out of **44** total scenarios:
- **11 `SOURCED`** (anchored directly to IATA, FAA NWSD, FAA ETOPS, NEJM, US BTS, EUROCONTROL CODA, HKIA, EASA, Oxford Economics, ADRC).
- **33 `ESTIMATE`** (rates and severity splits estimated from operational literature and industry benchmarks, clearly labeled `ESTIMATE` with confidence levels).
- **0 `NOT_FOUND`** (every scenario has either a primary source or a documented `ESTIMATE` method).
