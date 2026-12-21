# Company messaging panel: plan

Status: proposed, nothing built. A "Company" card on Dispatch Release where the crew sends a short message and gets a reply in the existing IOC Inbox. Offline and rule-based by default.

## What the crew can send

| Button | Reply in the inbox | Data source |
|---|---|---|
| Position report | Fuel on board against the SimBrief plan (ahead or behind), ETA, "continue" or a fuel warning | ACARS tracker (`engine/acars-tracker.js`), imported SimBrief OFP |
| Request weather | Destination and alternate METAR (airport weather report) with its age | Stage 1: METAR already in the SimBrief import (`origMetar`, `destMetar` in `bridge/server.mjs`). Stage 3: live fetch |
| Arrival info | Stand and gate if known, otherwise "not assigned" | `engine/live-schedule.js` (HKIA/AirLabs). Never invent a gate |
| Report a delay | Acknowledgement with revised ETA, noting duty time if tight | Tracker, `engine/ftl.js` |
| Report defect or sick passenger | Maintenance Control or medical acknowledgement | Existing IOC and maintenance messages |

## Weather and ATIS rule (stage 3)

ATIS is the airport's recorded arrival and departure information broadcast.

1. Request weather returns both the METAR and the ATIS.
2. Check at least 3 sources and show the one with the latest observation time, with that time.
3. No ATIS found: show `ATIS N/A`. No METAR found: `METAR N/A`.
4. ATIS found on only one source: show it marked "unconfirmed".
5. Never count VATSIM controller ATIS as real ATIS.

Source check on 2026-12-21: METAR is available from `aviationweather.gov`, `tgftp.nws.noaa.gov` and `metar.vatsim.net` (a copy of real METARs). For ATIS, only `atis.guru` returned text for ZGHA and ZHHH, and nothing was retrieved for VHHH. It is a web page, not a documented API, so check its terms before the bridge reads it.

## Out of scope

- ATC: BeyondATC already does it.
- Free-text chat with an AI. Can be added later through the optional Jev layer.
- Sending anything to real networks (Hoppie, VATSIM).

## Stages

| # | Work | Files | Done when | Model tier |
|---|---|---|---|---|
| 1 | Pure reply builder: request type and flight snapshot in, message out (`makeMessage`) | new `engine/company-messages.js`, `tests/company-messages.test.mjs`; `engine/ioc.js` gains source `COMPANY` | Tests cover each button, including missing data; `npm test` passes | Small: one pure module with a clear spec |
| 2 | Card with the buttons, replies posted to the inbox | new `ui/company-panel.js`, `ui/app.js` | Works in demo mode in the browser | Mid: `ui/app.js` is large |
| 3 | Live METAR through the bridge, cached, falling back to the SimBrief one | `bridge/server.mjs` | Offline and bad-response tests pass | Mid: network and failure handling |
| 4 | Prompts from the company: position report reminder at top of climb, arrival info before top of descent | `bridge/server.mjs`, `engine/company-messages.js` | Each fires once per flight, survives a reload | Mid |

Stages 1 and 2 are a usable first version. Do not restart the bridge during a flight.

## Decisions needed

1. Live METAR from aviationweather.gov (free, no key; sends only airport codes)? Recommended: yes, as stage 3.
2. Should the company prompt you (stage 4)? Recommended: yes, it fills the quiet cruise.
3. Should replies arrive after a short delay like real ACARS? Recommended: yes, 20 to 60 seconds.
4. Build here, or as a model benchmark like the ASR tasks? Recommended: build here.
