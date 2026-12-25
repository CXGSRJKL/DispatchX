/**
 * MSFS 2024 / 2020 SimConnect Client Wrapper (via pure-JS node-simconnect)
 * Connects directly to Microsoft Flight Simulator over Windows named pipe or TCP
 * and streams 5 Hz aircraft telemetry for ACARS OOOI tracking.
 */

import fs from 'node:fs';
import { resolveGsxMenuFile, requestGsxMenuEntry } from './gsx-menu.mjs';
import { createLayoutReader, defineAirportLayout } from './airport-layout.mjs';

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
// What the noise checks need besides the FDM block, in its own definition for the same reason.
const NOISE_DEFINITION_ID = 20;
const NOISE_REQUEST_ID = 20;
// NOTAM scene: airport layouts (facility data) and the objects placed from them.
const LAYOUT_DEFINITION_BASE = 100;
const LAYOUT_REQUEST_BASE = 3000;
const OBJECT_REQUEST_BASE = 10000;
const AIRCRAFT_LIST_REQUEST_ID = 11;
const EVENT_OBJECT_REMOVED_ID = 2;
const KG_PER_GALLON_JETA1 = 3.039;
export const GSX_LVARS = {
  refuelState: 'L:FSDT_GSX_REFUELING_STATE',
  menuOpen: 'L:FSDT_GSX_MENU_OPEN',
  menuChoice: 'L:FSDT_GSX_MENU_CHOICE',
  boardingState: 'L:FSDT_GSX_BOARDING_STATE'
};
const LBS_TO_KG = 0.45359237;

const NOISE_VARIABLES = [
  ['PLANE ALTITUDE', 'feet'],
  ['ZULU YEAR', 'number'],
  ['ZULU DAY OF YEAR', 'number'],
  ['ZULU TIME', 'seconds'],
  ['TURB ENG N1:1', 'percent'],
  ['TURB ENG N1:2', 'percent'],
  ['TURB ENG REVERSE NOZZLE PERCENT:1', 'percent'],
  ['TURB ENG REVERSE NOZZLE PERCENT:2', 'percent'],
  ['TRANSPONDER CODE:1', 'number']
];

/** One noise packet as telemetry fields. The time is the one set in the sim, not the PC's. */
export function readNoiseFields(buf) {
  const [trueAltFt, year, day, seconds, n1Pct1, n1Pct2, reverse1, reverse2, squawk] = NOISE_VARIABLES.map(() => buf.readFloat64());
  const timeOk = year >= 1950 && year <= 2200 && day >= 1 && day <= 366 && seconds >= 0 && seconds <= 86400;
  return {
    trueAltFt,
    simUtcMs: timeOk ? Date.UTC(year, 0, day) + Math.round(seconds * 1000) : undefined,
    n1Pct1,
    n1Pct2,
    reversePct: Math.max(reverse1, reverse2),
    squawk
  };
}

export class SimConnectClient {
  constructor({ onStatus, onTelemetry, onGsx, onObjectRemoved, reconnectMs = 4000, gsxMenuFile = null, loadSimConnect = () => import('node-simconnect') } = {}) {
    this._loadSimConnect = loadSimConnect;
    this.gsxMenuFile = gsxMenuFile;
    this.onStatus = onStatus || (() => {});
    this.onTelemetry = onTelemetry || (() => {});
    this.onGsx = onGsx || (() => {});
    this.onObjectRemoved = onObjectRemoved || (() => {});
    this._layoutRequests = new Map();
    this._objectRequests = new Map();
    this._sceneSeq = 0;
    this._layoutDefinitionId = null;
    this._gsxState = null;
    this._tankGallons = null;
    this._sc = null;
    this._trafficRequests = new Map();
    this._trafficSeq = 0;
    this._trafficReady = false;
    this._fdm = null;
    this._noise = null;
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
    this._failSceneRequests();
    this._weather = null;
    this._emitStatus('DISCONNECTED');
  }

  _registerScene(handle, sc) {
    handle.on('facilityData', (recv) => {
      const pending = this._layoutRequests.get(recv.userRequestId);
      if (!pending) return;
      try {
        pending.reader.accept(recv);
      } catch {
        // A damaged layout could hide an open taxiway, so the whole answer is dropped.
        this._finishLayout(recv.userRequestId, null);
      }
    });
    handle.on('facilityDataEnd', (recv) => {
      const pending = this._layoutRequests.get(recv.userRequestId);
      if (pending) this._finishLayout(recv.userRequestId, pending.reader.finish());
    });
    handle.on('enumerateSimobjectAndLiveryList', (recv) => {
      if (recv.requestID === AIRCRAFT_LIST_REQUEST_ID) this._finishAircraftList?.(recv);
    });
    handle.on('assignedObjectID', (recv) => {
      if (this._objectRequests.has(recv.requestID)) this._finishObject(recv.requestID, { id: recv.objectID });
      else if (recv.requestID >= OBJECT_REQUEST_BASE) this.removeObject(recv.objectID); // Answered after the timeout.
    });
    handle.on('exception', (recv) => {
      for (const [requestId, pending] of this._layoutRequests) {
        if (recv.sendId >= pending.firstSendId && recv.sendId <= pending.sendId) this._finishLayout(requestId, null);
      }
      for (const [requestId, pending] of this._objectRequests) {
        if (pending.sendId === recv.sendId) this._finishObject(requestId, { refused: true });
      }
    });
    try {
      handle.subscribeToSystemEvent(EVENT_OBJECT_REMOVED_ID, 'ObjectRemoved');
      handle.on('eventAddRemove', (recv) => {
        if (recv.clientEventId === EVENT_OBJECT_REMOVED_ID) this.onObjectRemoved(recv.data);
      });
    } catch {
      // Without this event a restarted flight simply stays without the objects.
    }
  }

  _finishLayout(requestId, layout) {
    const pending = this._layoutRequests.get(requestId);
    if (!pending) return;
    this._layoutRequests.delete(requestId);
    clearTimeout(pending.timer);
    // A definition sent while the sim is still loading can be lost for good, so start over with a new one.
    if (!layout) this._layoutDefinitionId = null;
    pending.resolve(layout);
  }

  _finishObject(requestId, result) {
    const pending = this._objectRequests.get(requestId);
    if (!pending) return;
    this._objectRequests.delete(requestId);
    clearTimeout(pending.timer);
    pending.resolve(result);
  }

  _failSceneRequests() {
    this._layoutDefinitionId = null;
    this._finishAircraftList?.(null);
    this._aircraftList = null;
    for (const [requestId] of this._layoutRequests) this._finishLayout(requestId, null);
    for (const [requestId] of this._objectRequests) this._finishObject(requestId, null);
  }

  /**
   * Runways, taxiways with names, and stands of one airport as the installed scenery defines them.
   * Resolves null when not connected, unknown, or incomplete by the timeout. Never rejects.
   */
  requestAirportLayout(icao, { timeoutMs = 20000 } = {}) {
    if (!this._handle) return Promise.resolve(null);
    this._sceneSeq += 1;
    const requestId = LAYOUT_REQUEST_BASE + (this._sceneSeq % 1000);
    return new Promise((resolve) => {
      const pending = { resolve, firstSendId: Infinity, sendId: -1, reader: createLayoutReader(icao, this._sc.FacilityDataType) };
      pending.timer = setTimeout(() => this._finishLayout(requestId, null), timeoutMs);
      this._layoutRequests.set(requestId, pending);
      try {
        let firstSendId = null;
        if (this._layoutDefinitionId === null) {
          this._layoutDefinitionId = LAYOUT_DEFINITION_BASE + this._sceneSeq;
          firstSendId = defineAirportLayout(this._handle, this._layoutDefinitionId);
        }
        pending.sendId = this._handle.requestFacilityData(this._layoutDefinitionId, requestId, icao);
        pending.firstSendId = firstSendId ?? pending.sendId;
      } catch {
        this._finishLayout(requestId, null); // An older protocol has no airport layouts.
      }
    });
  }

  /** Titles of every aircraft model the sim can create, asked once per connection. Empty when it cannot say. */
  listAircraft({ timeoutMs = 20000 } = {}) {
    if (!this._handle) return Promise.resolve([]);
    this._aircraftList ??= new Promise((resolve) => {
      const titles = new Set();
      const done = () => {
        clearTimeout(this._aircraftTimer);
        this._finishAircraftList = null;
        if (titles.size === 0) this._aircraftList = null;
        resolve([...titles]);
      };
      this._aircraftTimer = setTimeout(done, timeoutMs);
      this._finishAircraftList = (recv) => {
        for (const entry of recv?.simobjectLiveries || []) titles.add(entry.aircraftTitle);
        if (!recv || recv.entryNumber >= recv.outOf - 1) done();
      };
      try {
        this._handle.enumerateSimObjectsAndLiveries(AIRCRAFT_LIST_REQUEST_ID, this._sc.SimObjectType.AIRCRAFT);
      } catch {
        done(); // An older protocol cannot list them.
      }
    });
    return this._aircraftList;
  }

  /**
   * Place one parked object, or an aircraft without a pilot, on the ground.
   * @returns {Promise<{id:number}|{refused:true}|null>} refused when the sim does not have the model.
   */
  createObject(title, { lat, lon, heading = 0, aircraft = false }, { timeoutMs = 10000 } = {}) {
    if (!this._handle) return Promise.resolve(null);
    this._sceneSeq += 1;
    const requestId = OBJECT_REQUEST_BASE + this._sceneSeq;
    return new Promise((resolve) => {
      const pending = { resolve, sendId: null };
      pending.timer = setTimeout(() => this._finishObject(requestId, null), timeoutMs);
      this._objectRequests.set(requestId, pending);
      try {
        const position = Object.assign(new this._sc.InitPosition(), { latitude: lat, longitude: lon, heading, onGround: true });
        const h = this._handle;
        try {
          pending.sendId = aircraft
            ? h.aICreateNonATCAircraftEx1(title, '', 'DISPX', position, requestId)
            : h.aICreateSimulatedObjectEx1(title, '', position, requestId);
        } catch { // MSFS 2020
          pending.sendId = aircraft
            ? h.aICreateNonATCAircraft(title, 'DISPX', position, requestId)
            : h.aICreateSimulatedObject(title, position, requestId);
        }
      } catch {
        this._finishObject(requestId, null);
      }
    });
  }

  /** Remove an object this client created. */
  removeObject(objectId) {
    try {
      this._sceneSeq += 1;
      this._handle?.aIRemoveObject(objectId, OBJECT_REQUEST_BASE + this._sceneSeq);
    } catch {
      // The connection is closing; the object goes with it.
    }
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

  _registerNoise(handle, sc) {
    const { SimConnectConstants, SimConnectDataType, SimConnectPeriod } = sc;
    try {
      for (const [name, unit] of NOISE_VARIABLES) handle.addToDataDefinition(NOISE_DEFINITION_ID, name, unit, SimConnectDataType.FLOAT64);
      handle.requestDataOnSimObject(NOISE_REQUEST_ID, NOISE_DEFINITION_ID, SimConnectConstants.OBJECT_ID_USER, SimConnectPeriod.VISUAL_FRAME);
    } catch {
      this._noise = null;
    }
  }

  _handleNoiseData(recvData) {
    try {
      this._noise = readNoiseFields(recvData.data);
    } catch {
      // Malformed packet: keep the last values.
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
      sc = await this._loadSimConnect();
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
    const connect = (proto) => open('DispatchX ACARS', proto.val, options);
    for (const [i, proto] of protocols.entries()) {
      if (!this._running) return;
      try {
        opened = await connect(proto);
        // A sim that is still starting accepts the connection but answers too late, which looks the same as
        // refusing the protocol. Now that it answers, ask for the newer ones again: the oldest has no
        // airport layouts.
        for (const newer of protocols.slice(0, i)) {
          const better = await connect(newer).catch(() => null);
          if (!better) continue;
          opened.handle.close();
          opened = better;
          break;
        }
        break;
      } catch (err) {
        lastErr = err;
        if (err?.code) break; // A network error: the sim is not listening at all yet.
      }
    }

    if (!this._running) {
      opened?.handle.close();
      return;
    }
    if (!opened) {
      this._emitStatus('WAITING_FOR_SIM', lastErr ? `SimConnect waiting (${lastErr.message || lastErr.code})` : 'SimConnect waiting');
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
    this._registerNoise(handle, sc);
    this._registerWeather(handle, sc);
    this._registerScene(handle, sc);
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
      if (recvData.requestID === NOISE_REQUEST_ID) {
        this._handleNoiseData(recvData);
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
          eng1,
          eng2,
          fuelWeightKg: fuelLbs * LBS_TO_KG,
          simRate,
          aircraftTitle,
          paused: this._paused,
          ...(this._noise || {}),
          ...this._takeFdmFields()
        });
      } catch {
        // Ignore malformed frame packets
      }
    });

    const handleDisconnect = (reason) => {
      // One closing connection reports several times, sometimes after the next one is already open.
      if (this._handle !== handle) return;
      this._handle = null;
      this._clearGsxTimers();
      this._gsxState = null;
      this._tankGallons = null;
      this._trafficReady = false;
      this._fdm = null;
      this._noise = null;
      this._failTrafficRequests();
      this._failSceneRequests();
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
