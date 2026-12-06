# Cathay CrewLink // A321neo Flight Dispatch & MSFS 2024 ACARS

An airline-style crew rostering, seasonal pricing/demand simulator, SimBrief flight dispatch system, and real-time **MSFS 2024 SimConnect ACARS tracker** built around Cathay Pacific's **Airbus A321neo (`32Q` / `32P`)** network from Hong Kong (`VHHH`).

---

## Quick Start on Windows (with MSFS 2024)

1. Install **Node.js 20+** from [nodejs.org](https://nodejs.org/).
2. Copy or clone the `cathay-dispatch` folder onto your Windows PC.
3. Double-click **`start-cathay-acars.bat`** (or run `npm install && npm start` in a terminal).
4. Your browser opens **`http://127.0.0.1:3210`** automatically.

### How Real-Time Flight Tracking Works
1. Open **My Roster**, bid for a pairing (or pick up Open Time), and click **Open Dispatch Release →**.
2. Click **Dispatch on SimBrief ↗** to generate your Operational Flight Plan.
   - *(Optional)* Enter your **SimBrief Username** or **Pilot ID** in **Fleet & Settings** and click **Pull Latest SimBrief OFP** to load your route, block fuel, wind, and METARs back into CrewLink.
3. Load your aircraft at the gate in **MSFS 2024** (`VHHH` or any assigned origin) and click **Arm ACARS** on the Dispatch Release card.
4. CrewLink listens directly to MSFS 2024 via SimConnect (`node-simconnect` using `Protocol.SunRise` with `KittyHawk`/`FSX_SP2` fallback) and captures **OOOI** automatically:
   - **OUT**: Engines started + parking brake released (or ground speed > 3 kt)
   - **OFF**: Airborne > 35 ft AGL (2-tick debounce)
   - **ON**: Touchdown at destination — captures pre-contact vertical speed (`fpm`) and verifies arrival airport proximity (`≤ 6 nm`)
   - **IN**: Stationary (`GS < 2 kt`) and engines shut down at the arrival gate → automatically logs your **PIREP**, updates your pilot hours/rank, stamps the destination, updates the tail's station/hours, and saves to `career-save.json`.

### Testing Without MSFS Running
Click **Run 30s Demo Flight** on the Dispatch Release card (or run `npm run demo`) to watch a full accelerated HKG → Dest OOOI flight complete and auto-log a PIREP.

### Optional: Running CrewLink on a Second PC Over LAN
Set `SIMCONNECT_HOST` and `SIMCONNECT_PORT` before running `npm start` (and configure MSFS 2024 `SimConnect.xml` to listen on `0.0.0.0:5111`):
```bat
set SIMCONNECT_HOST=192.168.1.50
set SIMCONNECT_PORT=5111
node bridge/server.mjs
```

### Automated Tests
```bash
npm test
```
