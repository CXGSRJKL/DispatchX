/** A stand-in for the sim, shared by the bridge tests. No test ever opens a real connection. */
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import os from 'node:os';
import path from 'node:path';
import * as sc from 'node-simconnect';
import { toLatLon } from '../engine/airport-network.js';
import { createAcarsServer, normalizeSimBriefPayload } from '../bridge/server.mjs';

export const ORIGIN = { lat: 25, lon: 121 };
export const briefing = [{ icao: 'TEST', ...ORIGIN, highlights: [{ id: 'A1/26', kind: 'RUNWAY_CLOSED', text: 'RWY 09/27 CLSD', timing: 'ACTIVE' }] }];

export const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
export const until = async (check, what) => {
  for (let i = 0; i < 400 && !check(); i += 1) await pause(5);
  assert.ok(check(), what);
};

export const packet = (write) => {
  const data = new sc.RawBuffer(512);
  write(data);
  return new sc.RawBuffer(data.getBuffer());
};

/**
 * One sim connection: knows one airport and records the order of removals and closing. Every creation is
 * kept in `requested`, and answered at once unless `answers(n)` is false for the n-th one. Every height
 * read is kept in `heightReads` and answered with `height(title)` in feet, or not at all when that is null.
 */
export function standInConnection(log, answers = () => true, height = () => 0.5) {
  const handle = new EventEmitter();
  let sendId = 0;
  let objectId = 0;
  handle.live = new Set();
  handle.heightDefinition = [];
  handle.heightReads = [];
  handle.requested = [];
  const titles = new Map();
  const calls = {
    addToDataDefinition: (id, name) => { if (id >= 1000000) handle.heightDefinition.push(name); },
    requestDataOnSimObject: (requestId, definitionId, objectId, period) => {
      if (period !== sc.SimConnectPeriod.ONCE) return;
      handle.heightReads.push({ requestId, objectId, title: titles.get(objectId) });
      const feet = height(titles.get(objectId));
      if (feet !== null) setImmediate(() => handle.emit('simObjectData', { requestID: requestId, defineCount: 1, data: packet((b) => b.writeFloat64(feet)) }));
    },
    requestFacilityData: (definition, requestId) => setImmediate(() => {
      const send = (type, itemIndex, write) => handle.emit('facilityData', { userRequestId: requestId, type, itemIndex, data: packet(write) });
      const T = sc.FacilityDataType;
      send(T.AIRPORT, 0, (b) => { b.writeFloat64(ORIGIN.lat); b.writeFloat64(ORIGIN.lon); });
      send(T.RUNWAY, 0, (b) => { b.writeFloat64(ORIGIN.lat); b.writeFloat64(ORIGIN.lon); b.writeFloat32(90); b.writeFloat32(3000); b.writeFloat32(45); [9, 0, 27, 0].forEach((v) => b.writeInt32(v)); });
      for (const [i, x] of [[0, -100], [1, 100]]) send(T.TAXI_POINT, i, (b) => { b.writeInt32(1); b.writeFloat32(x); b.writeFloat32(500); });
      send(T.TAXI_PATH, 0, (b) => { b.writeInt32(1); b.writeFloat32(23); b.writeInt32(0); b.writeInt32(1); b.writeInt32(0); });
      handle.emit('facilityDataEnd', { userRequestId: requestId });
    }),
    aICreateSimulatedObjectEx1: (title, livery, position, requestId) => {
      const request = {
        answer() {
          objectId += 1;
          handle.live.add(objectId);
          titles.set(objectId, title);
          request.id = objectId;
          handle.emit('assignedObjectID', { requestID: requestId, objectID: objectId });
        },
        requestId
      };
      handle.requested.push(request);
      if (answers(handle.requested.length)) setImmediate(request.answer);
    },
    aIRemoveObject: (id) => { handle.live.delete(id); log.push('remove'); },
    close: () => log.push('close')
  };
  return new Proxy(handle, {
    get: (target, key) => (key in target ? target[key] : (...args) => { sendId += 1; calls[key]?.(...args); return sendId; })
  });
}

/** A SimBrief answer whose departure airport TEST has one closed runway, active now. */
export const ofp = (icao = 'TEST') => ({
  fetch: { status: 'Success' },
  origin: { icao_code: icao, pos_lat: String(ORIGIN.lat), pos_long: String(ORIGIN.lon), notam: [{ notam_id: 'A1/26', notam_qcode: 'QMRLC', notam_text: 'RWY 09/27 CLSD', date_effective: '2026-01-01T00:00:00Z' }] },
  destination: { icao_code: 'DEST', notam: [] },
  times: { est_out: new Date().toISOString() }
});

/** Posts JSON to the program. */
export const post = (base, path, body, headers = {}) => fetch(`${base}${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) });

/** The whole bridge, connected to stand-ins and switched on with the closed runway. */
export async function standInBridge({ answers, height, heightCheckMs, ...options } = {}) {
  const connections = [];
  const log = [];
  const open = async () => {
    connections.push(standInConnection(log, answers, height));
    return { recvOpen: { applicationName: 'Stand-in' }, handle: connections.at(-1) };
  };
  const bridge = createAcarsServer({
    port: 0,
    careerFilePath: path.join(os.tmpdir(), `dispatchx-stand-in-${process.pid}`, 'career.json'),
    simbriefFetcher: async () => normalizeSimBriefPayload(ofp()),
    simClientOptions: { reconnectMs: 5, loadSimConnect: async () => ({ ...sc, open }) },
    notamSceneOptions: { tickMs: 0, heightCheckMs },
    ...options
  });
  const info = await bridge.start();
  const base = `http://${info.host}:${info.port}`;
  const snapshot = async () => (await (await fetch(`${base}/api/acars/status`)).json()).notamScene;
  const enable = () => post(base, '/api/notam-scene', { enabled: true });
  await fetch(`${base}/api/simbrief?username=pilot`);
  await enable();
  let connected = false;
  for (let i = 0; i < 400 && !connected; i += 1) {
    await pause(5);
    connected = (await (await fetch(`${base}/api/acars/status`)).json()).simStatus.status === 'CONNECTED';
  }
  assert.ok(connected, 'connected');
  /** One position sample, by default 900 m north of the middle of the airport. */
  const report = (connection, at = { x: 0, z: 900 }) => {
    const { lat, lon } = toLatLon(ORIGIN, at);
    connection.emit('simObjectData', { requestID: 1, data: packet((b) => {
      b.writeFloat64(lat);
      b.writeFloat64(lon);
      for (let i = 0; i < 6; i += 1) b.writeFloat64(0);
      [1, 1, 0, 0].forEach((v) => b.writeInt32(v)); // On the ground, brake set, engines off.
      b.writeFloat64(10000);
      b.writeFloat64(1);
      for (let i = 0; i < 32; i += 1) b.writeFloat64(0); // The aircraft's title, 256 bytes.
    }) });
  };
  const place = async (connection) => {
    report(connection);
    await until(() => connection.live.size > 0, 'objects placed');
    for (let i = 0; i < 100 && (await snapshot()).objects === 0; i += 1) await pause(5);
    return (await snapshot()).objects;
  };
  return { bridge, info, base, connections, log, snapshot, enable, report, place };
}
