/**
 * MSFS 2024 / 2020 SimConnect Client Wrapper (via pure-JS node-simconnect)
 * Connects directly to Microsoft Flight Simulator over Windows named pipe or TCP
 * and streams 5 Hz aircraft telemetry for ACARS OOOI tracking.
 */

import fs from 'node:fs';
import { resolveGsxMenuFile, requestGsxMenuEntry } from './gsx-menu.mjs';

const DEFINITION_ID = 1;
const REQUEST_ID = 1;
const EVENT_PAUSE_ID = 1;
// GSX Pro (FSDT) exposes its state as L-vars. They live in their own definitions so a problem with
// them can never disturb the main telemetry stream.
const GSX_STATE_DEFINITION_ID = 2;
const GSX_STATE_REQUEST_ID = 2;
const GSX_MENU_OPEN_DEFINITION_ID = 3;
const GSX_MENU_CHOICE_DEFINITION_ID = 4;
// EXPERIMENTAL fuel-leak write path. Reading tank quantities and writing them back is unverified
// against MSFS 2024 and add-on aircraft; see README "Fuel leak (experimental)".
const FUEL_TANK_DEFINITION_ID = 5;
const FUEL_TANK_REQUEST_ID = 5;
const FUEL_TANK_WRITE_DEFINITION_ID = 6;
const FUEL_TANK_COUNT = 8;
// Surrounding traffic (AI, FSLTL, BeyondATC, SayIntentions.AI...) read on demand by object type.
const TRAFFIC_DEFINITION_ID = 7;
const TRAFFIC_REQUEST_BASE = 1000;
const TRAFFIC_SIMOBJECT_AIRCRAFT = 2;
const TRAFFIC_MAX_OBJECTS = 2000;
// Flight-data monitoring parameters live in their own definition: an unrecognised SimVar there can
// never misalign the main telemetry block.
const FDM_DEFINITION_ID = 8;
const FDM_REQUEST_ID = 8;
// Ambient weather at the aircraft (read-only), streamed at 1 Hz in its own definition.
const WEATHER_DEFINITION_ID = 9;
const WEATHER_REQUEST_ID = 9;
// GSX boarding state has its own definition so it cannot disturb the refuelling read.
const GSX_BOARDING_DEFINITION_ID = 10;
const GSX_BOARDING_REQUEST_ID = 10;
const KG_PER_GALLON_JETA1 = 3.039;
export const GSX_LVARS = {
  refuelState: 'L:FSDT_GSX_REFUELING_STATE',
  menuOpen: 'L:FSDT_GSX_MENU_OPEN',
  menuChoice: 'L:FSDT_GSX_MENU_CHOICE',
  boardingState: 'L:FSDT_GSX_BOARDING_STATE'
};
const LBS_TO_KG = 0.45359237;

export class SimConnectClient {
  constructor({ onStatus, onTelemetry, onGsx, reconnectMs = 4000, gsxMenuFile = null } = {}) {
    this.gsxMenuFile = gsxMenuFile;
    this.onStatus = onStatus || (() => {});
    this.onTelemetry = onTelemetry || (() => {});
    this.onGsx = onGsx || (() => {});
    this._gsxState = null;
    this._tankGallons = null;
    this._sc = null;
    this._trafficRequests = new Map();
    this._trafficSeq = 0;
    this._trafficReady = false;
    this._fdm = null;
    this._weather = null;
    this._gsxTimers = new Set();
    this.reconnectMs = reconnectMs;

    this._running = false;
    this._handle = null;
    this._reconnectTimer = null;
    this._paused = false;
    this._lastEmitMs = 0;
    this._lastOnGround = null;
    this._simName = '';
    this._status = 'DISCONNECTED';
  }

  getStatus() {
    return {
      status: this._status,
      simName: this._simName,
      paused: this._paused
    };
  }

  _emitStatus(status, detail = '') {
    this._status = status;
    this.onStatus({ status, simName: this._simName, paused: this._paused, detail });
  }

  async start() {
    if (this._running) return;
    this._running = true;
    await this._connectLoop();
  }

  stop() {
    this._running = false;
    if (this._reconnectTimer) {
      clearTimeout(this._reconnectTimer);
      this._reconnectTimer = null;
    }
    if (this._handle) {
      try {
        this._handle.close();
      } catch {
        // Ignore close errors
      }
      this._handle = null;
    }
    this._simName = '';
    this._clearGsxTimers();
    this._gsxState = null;
    this._tankGallons = null;
    this._failTrafficRequests();
    this._weather = null;
    this._emitStatus('DISCONNECTED');
  }

  _registerGsx(handle, sc) {
    const { SimConnectConstants, SimConnectDataType, SimConnectPeriod } = sc;
    try {
      handle.addToDataDefinition(GSX_STATE_DEFINITION_ID, GSX_LVARS.refuelState, 'number', SimConnectDataType.FLOAT64);
      handle.addToDataDefinition(GSX_MENU_OPEN_DEFINITION_ID, GSX_LVARS.menuOpen, 'number', SimConnectDataType.FLOAT64);
      handle.addToDataDefinition(GSX_MENU_CHOICE_DEFINITION_ID, GSX_LVARS.menuChoice, 'number', SimConnectDataType.FLOAT64);
      handle.requestDataOnSimObject(
        GSX_STATE_REQUEST_ID,
        GSX_STATE_DEFINITION_ID,
        SimConnectConstants.OBJECT_ID_USER,
        SimConnectPeriod.SECOND
      );
      handle.addToDataDefinition(GSX_BOARDING_DEFINITION_ID, GSX_LVARS.boardingState, 'number', SimConnectDataType.FLOAT64);
      handle.requestDataOnSimObject(
        GSX_BOARDING_REQUEST_ID,
        GSX_BOARDING_DEFINITION_ID,
        SimConnectConstants.OBJECT_ID_USER,
        SimConnectPeriod.SECOND
      );
    } catch {
      // GSX L-vars unavailable: the fuel release then relies on fuel quantity alone.
    }
  }

  /**
   * EXPERIMENTAL: register tank quantities for read + write. Whether MSFS 2024 and add-on aircraft
   * honour these writes is unverified; every failure is silent and `applyFuelLeak()` returns false.
   */
  _registerFuelTanks(handle, sc) {
    const { SimConnectConstants, SimConnectDataType, SimConnectPeriod } = sc;
    try {
      for (let i = 1; i <= FUEL_TANK_COUNT; i += 1) {
        handle.addToDataDefinition(FUEL_TANK_DEFINITION_ID, `FUEL TANK QUANTITY:${i}`, 'gallons', SimConnectDataType.FLOAT64);
        handle.addToDataDefinition(FUEL_TANK_WRITE_DEFINITION_ID, `FUEL TANK QUANTITY:${i}`, 'gallons', SimConnectDataType.FLOAT64);
      }
      handle.requestDataOnSimObject(
        FUEL_TANK_REQUEST_ID,
        FUEL_TANK_DEFINITION_ID,
        SimConnectConstants.OBJECT_ID_USER,
        SimConnectPeriod.SECOND
      );
    } catch {
      this._tankGallons = null;
    }
  }

  _handleFuelTankData(recvData) {
    try {
      const tanks = [];
      for (let i = 0; i < FUEL_TANK_COUNT; i += 1) tanks.push(Math.max(0, recvData.data.readFloat64()));
      this._tankGallons = tanks;
    } catch {
      // Ignore malformed tank packets; the leak write path simply stays unavailable.
    }
  }

  /**
   * EXPERIMENTAL: remove `kg` of fuel by writing reduced tank quantities.
   * Returns false (no-op) when the simulator is not connected, tank data is unavailable, or the
   * write is rejected. The bridge must never call this in demo mode.
   */
  applyFuelLeak(kg) {
    const amountKg = Math.max(0, Number(kg) || 0);
    if (!this._handle || !this._sc || !Array.isArray(this._tankGallons) || amountKg <= 0) return false;
    try {
      const { RawBuffer, SimConnectConstants } = this._sc;
      const tanks = this._tankGallons.map((v) => Math.max(0, Number(v) || 0));
      const totalGal = tanks.reduce((sum, v) => sum + v, 0);
      if (totalGal <= 0) return false;
      let toRemoveGal = Math.min(totalGal, amountKg / KG_PER_GALLON_JETA1);
      for (let i = 0; i < tanks.length && toRemoveGal > 0; i += 1) {
        if (tanks[i] <= 0) continue;
        const share = Math.min(tanks[i], toRemoveGal * (tanks[i] / totalGal));
        tanks[i] = Math.max(0, tanks[i] - share);
        toRemoveGal -= share;
      }
      const buf = new RawBuffer(FUEL_TANK_COUNT * 8);
      for (const value of tanks) buf.writeFloat64(value);
      this._handle.setDataOnSimObject(FUEL_TANK_WRITE_DEFINITION_ID, SimConnectConstants.OBJECT_ID_USER, {
        buffer: buf,
        arrayCount: 0,
        tagged: false
      });
      this._tankGallons = tanks;
      return true;
    } catch {
      return false;
    }
  }

  _registerTraffic(handle, sc) {
    const { SimConnectDataType } = sc;
    try {
      handle.addToDataDefinition(TRAFFIC_DEFINITION_ID, 'PLANE LATITUDE', 'degrees', SimConnectDataType.FLOAT64);
      handle.addToDataDefinition(TRAFFIC_DEFINITION_ID, 'PLANE LONGITUDE', 'degrees', SimConnectDataType.FLOAT64);
      handle.addToDataDefinition(TRAFFIC_DEFINITION_ID, 'PLANE ALTITUDE', 'feet', SimConnectDataType.FLOAT64);
      handle.addToDataDefinition(TRAFFIC_DEFINITION_ID, 'GROUND VELOCITY', 'knots', SimConnectDataType.FLOAT64);
      handle.addToDataDefinition(TRAFFIC_DEFINITION_ID, 'SIM ON GROUND', 'Bool', SimConnectDataType.INT32);
      handle.addToDataDefinition(TRAFFIC_DEFINITION_ID, 'IS USER SIM', 'Bool', SimConnectDataType.INT32);
      this._trafficReady = true;
    } catch {
      this._trafficReady = false;
    }
  }

  _registerFdm(handle, sc) {
    const { SimConnectConstants, SimConnectDataType, SimConnectPeriod } = sc;
    try {
      handle.addToDataDefinition(FDM_DEFINITION_ID, 'G FORCE', 'GForce', SimConnectDataType.FLOAT64);
      handle.addToDataDefinition(FDM_DEFINITION_ID, 'PLANE PITCH DEGREES', 'degrees', SimConnectDataType.FLOAT64);
      handle.addToDataDefinition(FDM_DEFINITION_ID, 'PLANE BANK DEGREES', 'degrees', SimConnectDataType.FLOAT64);
      handle.addToDataDefinition(FDM_DEFINITION_ID, 'FLAPS HANDLE INDEX', 'number', SimConnectDataType.FLOAT64);
      handle.addToDataDefinition(FDM_DEFINITION_ID, 'FLAPS NUM HANDLE POSITIONS', 'number', SimConnectDataType.FLOAT64);
      handle.addToDataDefinition(FDM_DEFINITION_ID, 'GEAR HANDLE POSITION', 'Bool', SimConnectDataType.INT32);
      handle.addToDataDefinition(FDM_DEFINITION_ID, 'OVERSPEED WARNING', 'Bool', SimConnectDataType.INT32);
      handle.addToDataDefinition(FDM_DEFINITION_ID, 'STALL WARNING', 'Bool', SimConnectDataType.INT32);
      handle.requestDataOnSimObject(FDM_REQUEST_ID, FDM_DEFINITION_ID, SimConnectConstants.OBJECT_ID_USER, SimConnectPeriod.VISUAL_FRAME);
    } catch {
      this._fdm = null;
    }
  }

  _registerWeather(handle, sc) {
    const { SimConnectConstants, SimConnectDataType, SimConnectPeriod } = sc;
    try {
      handle.addToDataDefinition(WEATHER_DEFINITION_ID, 'AMBIENT WIND VELOCITY', 'knots', SimConnectDataType.FLOAT64);
      handle.addToDataDefinition(WEATHER_DEFINITION_ID, 'AMBIENT WIND DIRECTION', 'degrees', SimConnectDataType.FLOAT64);
      handle.addToDataDefinition(WEATHER_DEFINITION_ID, 'AMBIENT VISIBILITY', 'meters', SimConnectDataType.FLOAT64);
      handle.addToDataDefinition(WEATHER_DEFINITION_ID, 'AMBIENT TEMPERATURE', 'celsius', SimConnectDataType.FLOAT64);
      handle.addToDataDefinition(WEATHER_DEFINITION_ID, 'SEA LEVEL PRESSURE', 'millibars', SimConnectDataType.FLOAT64);
      handle.addToDataDefinition(WEATHER_DEFINITION_ID, 'AMBIENT PRECIP STATE', 'mask', SimConnectDataType.INT32);
      handle.addToDataDefinition(WEATHER_DEFINITION_ID, 'AMBIENT IN CLOUD', 'Bool', SimConnectDataType.INT32);
      handle.requestDataOnSimObject(WEATHER_REQUEST_ID, WEATHER_DEFINITION_ID, SimConnectConstants.OBJECT_ID_USER, SimConnectPeriod.SECOND);
    } catch {
      this._weather = null;
    }
  }

  _handleWeatherData(recvData) {
    try {
      const buf = recvData.data;
      this._weather = {
        atMs: Date.now(),
        windKt: buf.readFloat64(),
        windDirDeg: buf.readFloat64(),
        visM: buf.readFloat64(),
        tempC: buf.readFloat64(),
        pressureHpa: buf.readFloat64(),
        precipMask: buf.readInt32(),
        inCloud: buf.readInt32() !== 0
      };
    } catch {
      // Malformed packet: the last good reading simply ages out.
    }
  }

  /** Latest ambient weather at the aircraft ({atMs, windKt, ...}) or null when unavailable. */
  getWeather() {
    return this._handle && this._weather ? { ...this._weather } : null;
  }

  _handleFdmData(recvData) {
    try {
      const buf = recvData.data;
      const gForce = buf.readFloat64();
      const pitch = buf.readFloat64();
      const bank = buf.readFloat64();
      const flapsIndex = buf.readFloat64();
      const flapsPositions = buf.readFloat64();
      const gearDown = buf.readInt32() !== 0;
      const overspeed = buf.readInt32() !== 0;
      const stallWarning = buf.readInt32() !== 0;
      const prevPeak = this._fdm?.gPeak;
      this._fdm = {
        // Peak g since the last telemetry emit, so a touchdown spike between 5 Hz samples is kept.
        gPeak: Number.isFinite(prevPeak) ? Math.max(prevPeak, gForce) : gForce,
        // MSFS reports pitch as negative nose-up; FDM uses positive nose-up.
        pitchDeg: -pitch,
        bankDeg: bank,
        flapsIndex,
        flapsPositions,
        gearDown,
        overspeed,
        stallWarning
      };
    } catch {
      // Malformed packet: FDM fields are simply absent from the next sample.
    }
  }

  _takeFdmFields() {
    if (!this._fdm) return {};
    const { gPeak, ...rest } = this._fdm;
    this._fdm = { ...this._fdm, gPeak: undefined };
    return { ...rest, gForce: Number.isFinite(gPeak) ? gPeak : undefined };
  }

  _handleTrafficData(recvData) {
    const pending = this._trafficRequests.get(recvData.requestID);
    if (!pending) return;
    try {
      const outOf = Number(recvData.outOf) || 0;
      if (outOf > 0) {
        const buf = recvData.data;
        const lat = buf.readFloat64();
        const lon = buf.readFloat64();
        const altFt = buf.readFloat64();
        const gsKt = buf.readFloat64();
        const onGround = buf.readInt32() !== 0;
        const isUser = buf.readInt32() !== 0;
        if (!isUser && pending.aircraft.length < TRAFFIC_MAX_OBJECTS) {
          pending.aircraft.push({ lat, lon, altFt, gsKt, onGround });
        }
      }
      if (outOf === 0 || Number(recvData.entryNumber) >= outOf) this._finishTraffic(recvData.requestID, pending.aircraft);
    } catch {
      // A malformed entry is skipped; the timeout still resolves the request.
    }
  }

  _finishTraffic(requestId, aircraft) {
    const pending = this._trafficRequests.get(requestId);
    if (!pending) return;
    this._trafficRequests.delete(requestId);
    clearTimeout(pending.timer);
    pending.resolve(aircraft);
  }

  _failTrafficRequests() {
    for (const [requestId] of this._trafficRequests) this._finishTraffic(requestId, null);
  }

  /**
   * Read every other aircraft within `radiusM` (SimConnect caps this at 200 km). Read-only: nothing is
   * created, moved or removed. Resolves null when the simulator is not connected or the request fails,
   * and with whatever arrived when the timeout hits. Never rejects.
   * @returns {Promise<Array<{lat:number, lon:number, altFt:number, gsKt:number, onGround:boolean}>|null>}
   */
  sampleTraffic({ radiusM = 200000, timeoutMs = 2000 } = {}) {
    if (!this._handle || !this._trafficReady) return Promise.resolve(null);
    this._trafficSeq = (this._trafficSeq + 1) % 1000;
    const requestId = TRAFFIC_REQUEST_BASE + this._trafficSeq;
    return new Promise((resolve) => {
      const pending = { aircraft: [], resolve, timer: null };
      pending.timer = setTimeout(() => this._finishTraffic(requestId, pending.aircraft), Math.max(250, timeoutMs));
      this._trafficRequests.set(requestId, pending);
      try {
        this._handle.requestDataOnSimObjectType(
          requestId,
          TRAFFIC_DEFINITION_ID,
          Math.min(200000, Math.max(0, Number(radiusM) || 0)),
          TRAFFIC_SIMOBJECT_AIRCRAFT
        );
      } catch {
        this._finishTraffic(requestId, null);
      }
    });
  }

  _handleGsxData(recvData) {
    try {
      const value = Math.round(recvData.data.readFloat64());
      if (value !== this._gsxState) {
        this._gsxState = value;
        this.onGsx({ refuelState: value });
      }
    } catch {
      // Ignore malformed GSX packets
    }
  }

  getGsxRefuelState() {
    return this._gsxState;
  }

  _clearGsxTimers() {
    for (const t of this._gsxTimers) clearTimeout(t);
    this._gsxTimers.clear();
  }

  _writeLvar(definitionId, value) {
    const { RawBuffer, SimConnectConstants } = this._sc;
    const buf = new RawBuffer(16);
    buf.writeFloat64(value);
    this._handle.setDataOnSimObject(definitionId, SimConnectConstants.OBJECT_ID_USER, {
      buffer: buf,
      arrayCount: 0,
      tagged: false
    });
  }

  /**
   * Best-effort: open the GSX menu, read the menu text GSX publishes, and pick the "Refuelling" line
   * by its text (never by a typed number — the menu order changes with context and a wrong index
   * requests another service such as catering). If the line cannot be identified exactly once, the
   * menu is cancelled and nothing is requested.
   * @returns {Promise<{ok:true, choice:number, label:string} | {ok:false, reason:string}>}
   */
  async requestGsxRefuel() {
    if (!this._handle || !this._sc) return { ok: false, reason: 'simulator not connected' };
    const menuFile = resolveGsxMenuFile({ explicit: this.gsxMenuFile });
    if (!menuFile) return { ok: false, reason: 'GSX menu file not found (set GSX_MENU_FILE)' };
    try {
      return await requestGsxMenuEntry({
        writeMenuOpen: (v) => this._writeLvar(GSX_MENU_OPEN_DEFINITION_ID, v),
        writeMenuChoice: (v) => this._writeLvar(GSX_MENU_CHOICE_DEFINITION_ID, v),
        readMenu: () => fs.promises.readFile(menuFile, 'utf8')
      });
    } catch (err) {
      return { ok: false, reason: `GSX menu request failed: ${err?.message || err}` };
    }
  }

  _scheduleReconnect() {
    if (!this._running || this._reconnectTimer) return;
    this._reconnectTimer = setTimeout(() => {
      this._reconnectTimer = null;
      if (this._running) this._connectLoop();
    }, this.reconnectMs);
  }

  async _connectLoop() {
    if (!this._running) return;
    this._emitStatus('WAITING_FOR_SIM', 'Searching for running MSFS 2024 / SimConnect...');

    let sc;
    try {
      sc = await import('node-simconnect');
    } catch (err) {
      this._emitStatus('UNAVAILABLE', `node-simconnect not available: ${err.message}`);
      return;
    }

    const { open, Protocol, SimConnectConstants, SimConnectDataType, SimConnectPeriod } = sc;
    this._sc = sc;

    const host = process.env.SIMCONNECT_HOST;
    const port = process.env.SIMCONNECT_PORT ? Number(process.env.SIMCONNECT_PORT) : null;
    const options = host && port ? { remote: { host, port } } : undefined;

    const protocols = [
      { label: 'MSFS 2024 (SunRise)', val: Protocol.SunRise },
      { label: 'MSFS 2020/2024 (KittyHawk)', val: Protocol.KittyHawk },
      { label: 'FSX SP2 Compat', val: Protocol.FSX_SP2 }
    ];

    let opened = null;
    let lastErr = null;
    for (const proto of protocols) {
      if (!this._running) return;
      try {
        opened = await open('DispatchX ACARS', proto.val, options);
        break;
      } catch (err) {
        lastErr = err;
      }
    }

    if (!opened || !this._running) {
      this._emitStatus('WAITING_FOR_SIM', lastErr ? `SimConnect waiting (${lastErr.message})` : 'SimConnect waiting');
      this._scheduleReconnect();
      return;
    }

    const { recvOpen, handle } = opened;
    this._handle = handle;
    this._simName = recvOpen?.applicationName || 'Microsoft Flight Simulator';
    this._paused = false;
    this._lastEmitMs = 0;
    this._lastOnGround = null;
    this._emitStatus('CONNECTED', `Connected to ${this._simName}`);

    // Register 15 aircraft telemetry SimVars
    handle.addToDataDefinition(DEFINITION_ID, 'PLANE LATITUDE', 'degrees', SimConnectDataType.FLOAT64);
    handle.addToDataDefinition(DEFINITION_ID, 'PLANE LONGITUDE', 'degrees', SimConnectDataType.FLOAT64);
    handle.addToDataDefinition(DEFINITION_ID, 'INDICATED ALTITUDE', 'feet', SimConnectDataType.FLOAT64);
    handle.addToDataDefinition(DEFINITION_ID, 'PLANE ALT ABOVE GROUND', 'feet', SimConnectDataType.FLOAT64);
    handle.addToDataDefinition(DEFINITION_ID, 'GROUND VELOCITY', 'knots', SimConnectDataType.FLOAT64);
    handle.addToDataDefinition(DEFINITION_ID, 'AIRSPEED INDICATED', 'knots', SimConnectDataType.FLOAT64);
    handle.addToDataDefinition(DEFINITION_ID, 'VERTICAL SPEED', 'feet per minute', SimConnectDataType.FLOAT64);
    handle.addToDataDefinition(DEFINITION_ID, 'PLANE HEADING DEGREES MAGNETIC', 'degrees', SimConnectDataType.FLOAT64);
    handle.addToDataDefinition(DEFINITION_ID, 'SIM ON GROUND', 'Bool', SimConnectDataType.INT32);
    handle.addToDataDefinition(DEFINITION_ID, 'BRAKE PARKING INDICATOR', 'Bool', SimConnectDataType.INT32);
    handle.addToDataDefinition(DEFINITION_ID, 'GENERAL ENG COMBUSTION:1', 'Bool', SimConnectDataType.INT32);
    handle.addToDataDefinition(DEFINITION_ID, 'GENERAL ENG COMBUSTION:2', 'Bool', SimConnectDataType.INT32);
    handle.addToDataDefinition(DEFINITION_ID, 'FUEL TOTAL QUANTITY WEIGHT', 'pounds', SimConnectDataType.FLOAT64);
    handle.addToDataDefinition(DEFINITION_ID, 'SIMULATION RATE', 'number', SimConnectDataType.FLOAT64);
    handle.addToDataDefinition(DEFINITION_ID, 'TITLE', null, SimConnectDataType.STRING256);

    handle.requestDataOnSimObject(
      REQUEST_ID,
      DEFINITION_ID,
      SimConnectConstants.OBJECT_ID_USER,
      SimConnectPeriod.VISUAL_FRAME
    );

    this._registerGsx(handle, sc);
    this._registerFuelTanks(handle, sc);
    this._registerTraffic(handle, sc);
    this._registerFdm(handle, sc);
    this._registerWeather(handle, sc);
    handle.on('simObjectDataByType', (recvData) => this._handleTrafficData(recvData));

    handle.subscribeToSystemEvent(EVENT_PAUSE_ID, 'Pause');

    handle.on('event', (recvEvent) => {
      if (recvEvent.clientEventId === EVENT_PAUSE_ID) {
        this._paused = recvEvent.data === 1;
      }
    });

    handle.on('simObjectData', (recvData) => {
      if (recvData.requestID === GSX_BOARDING_REQUEST_ID) {
        try {
          this.onGsx({ boardingState: Math.round(recvData.data.readFloat64()) });
        } catch {
          // Ignore malformed GSX packets
        }
        return;
      }
      if (recvData.requestID === GSX_STATE_REQUEST_ID) {
        this._handleGsxData(recvData);
        return;
      }
      if (recvData.requestID === FUEL_TANK_REQUEST_ID) {
        this._handleFuelTankData(recvData);
        return;
      }
      if (recvData.requestID === WEATHER_REQUEST_ID) {
        this._handleWeatherData(recvData);
        return;
      }
      if (recvData.requestID === FDM_REQUEST_ID) {
        this._handleFdmData(recvData);
        return;
      }
      if (recvData.requestID !== REQUEST_ID) return;
      try {
        const buf = recvData.data;
        const lat = buf.readFloat64();
        const lon = buf.readFloat64();
        const altFt = buf.readFloat64();
        const aglFt = buf.readFloat64();
        const gsKt = buf.readFloat64();
        const iasKt = buf.readFloat64();
        const vsFpm = buf.readFloat64();
        const hdgDeg = buf.readFloat64();
        const onGround = buf.readInt32() !== 0;
        const parkingBrake = buf.readInt32() !== 0;
        const eng1 = buf.readInt32() !== 0;
        const eng2 = buf.readInt32() !== 0;
        const fuelLbs = buf.readFloat64();
        const simRate = buf.readFloat64();
        const aircraftTitle = buf.readString256().replace(/\0+$/, '').trim();

        const now = Date.now();
        const groundChanged = this._lastOnGround !== null && onGround !== this._lastOnGround;
        if (!groundChanged && (now - this._lastEmitMs) < 200) {
          return;
        }
        this._lastEmitMs = now;
        this._lastOnGround = onGround;

        this.onTelemetry({
          timestampMs: now,
          lat,
          lon,
          altFt,
          aglFt,
          gsKt,
          iasKt,
          vsFpm,
          hdgDeg,
          onGround,
          parkingBrake,
          enginesRunning: eng1 || eng2,
          fuelWeightKg: fuelLbs * LBS_TO_KG,
          simRate,
          aircraftTitle,
          paused: this._paused,
          ...this._takeFdmFields()
        });
      } catch {
        // Ignore malformed frame packets
      }
    });

    const handleDisconnect = (reason) => {
      if (this._handle === handle) {
        this._handle = null;
      }
      this._clearGsxTimers();
      this._gsxState = null;
      this._tankGallons = null;
      this._trafficReady = false;
      this._fdm = null;
      this._failTrafficRequests();
      this._simName = '';
      if (this._running) {
        this._emitStatus('WAITING_FOR_SIM', reason);
        this._scheduleReconnect();
      }
    };

    handle.on('quit', () => handleDisconnect('Simulator closed'));
    handle.on('close', () => handleDisconnect('SimConnect connection closed'));
    handle.on('error', (err) => handleDisconnect(`SimConnect error: ${err?.message || 'unknown'}`));
  }
}
