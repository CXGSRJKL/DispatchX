import test from 'node:test';
import assert from 'node:assert/strict';

import { loadProfile } from './helpers.mjs';
import { scheduleFlightEvents, normalizeIocEventFrequency, SUPPORTED_IOC_EVENT_TYPES } from '../engine/ioc-events.js';
import { IocFlightMonitor } from '../engine/ioc-monitor.js';

const profile = loadProfile('cathay-a321neo');
const seq = (...values) => { let i = 0; return () => (i < values.length ? values[i++] : 0.5); };

const flight = {
  profileId: profile.id,
  legId: 'IOC-1',
  flightNumber: 'CX464',
  aircraftReg: 'B-HPA',
  orig: 'HKG',
  dest: 'TPE',
  origIcao: 'VHHH',
  destIcao: 'RCTP',
  dateStr: '2026-12-06',
  blockMin: 110,
  burnKgPerHr: 2400
};

test('IOC scheduling is deterministic, frequency Off disables it and unknown types are ignored', () => {
  const a = scheduleFlightEvents({ rng: seq(0.5), frequency: 'frequent', flightHours: 200, aircraftFleet: 'A21N' });
  const b = scheduleFlightEvents({ rng: seq(0.5), frequency: 'frequent', flightHours: 200, aircraftFleet: 'A21N' });
  assert.deepEqual(a, b);
  assert.ok(a.length > 0);
  assert.ok(a.every((e) => SUPPORTED_IOC_EVENT_TYPES.includes(e.type)));
  assert.ok(a.every((e) => e.triggerProgressPct >= 1 && e.triggerProgressPct <= 99));
  assert.equal(scheduleFlightEvents({ rng: seq(0.99), frequency: 'off', flightHours: 10 }).length, 0);
  assert.equal(normalizeIocEventFrequency('nonsense'), 'normal');

  const unknown = scheduleFlightEvents({
    rng: seq(0.1),
    frequency: 'frequent',
    flightHours: 10,
    catalogue: {
      events: [{
        type: 'ALIEN_ABDUCTION',
        implemented: true,
        triggerPct: [10, 90],
        frequencyPerFlightHour: { realistic: 10, normal: 10, frequent: 10 },
        severityWeights: { moderate: 1 }
      }]
    }
  });
  assert.deepEqual(unknown, []);
});

test('IOC monitor fires a scheduled medical event once at the right progress and emits telex traffic', () => {
  const monitor = new IocFlightMonitor({ now: () => 1000 });
  const events = [{
    id: 'EV-MED-1', type: 'MEDICAL', severity: 'severe', triggerProgressPct: 50, phase: 'CRUISE', fired: false
  }];
  monitor.arm({
    events,
    flight,
    airports: profile.airports,
    airportOps: {},
    settings: { allowUnknownOps: true },
    rng: seq(0.5)
  });

  const base = { timestampMs: 0, lat: 22.3, lon: 118, fuelWeightKg: 6000, onGround: false, phase: 'CRUISE' };
  const before = monitor.ingest({ ...base, progressPct: 30 });
  assert.equal(before.fired.length, 0);
  assert.equal(before.messages.length, 0);

  const fired = monitor.ingest({ ...base, timestampMs: 60000, progressPct: 55 });
  assert.equal(fired.fired.length, 1);
  assert.equal(fired.fired[0].type, 'MEDICAL');
  assert.equal(fired.fired[0].fired, true);
  assert.equal(fired.messages.length, 1);
  const message = fired.messages[0];
  assert.equal(message.body, message.body.toUpperCase());
  assert.match(message.body, /MEDICAL EMERGENCY/);
  assert.match(message.body, /ETA \d+ MIN/);
  assert.match(message.body, /[A-Z]{4}/);
  assert.equal(message.body.includes('<'), false);

  const again = monitor.ingest({ ...base, timestampMs: 61000, progressPct: 55 });
  assert.equal(again.fired.length, 0, 'fires once');
  assert.equal(again.messages.length, 0);
  assert.equal(monitor.getSnapshot().fired.length, 1);
});

test('IOC monitor: frequency Off arms with no events and ignores telemetry', () => {
  const monitor = new IocFlightMonitor({ now: () => 0 });
  const snap = monitor.arm({ flight, airports: profile.airports, frequency: 'off', rng: seq(0.5) });
  assert.equal(snap.events.length, 0);
  const result = monitor.ingest({ timestampMs: 0, lat: 22, lon: 118, fuelWeightKg: 5000, progressPct: 90, phase: 'CRUISE' });
  assert.equal(result.fired.length, 0);
  assert.equal(result.messages.length, 0);
});

test('IOC monitor: fuel leak is a staged advisory, escalates once and ticks the simulator', () => {
  const monitor = new IocFlightMonitor({ now: () => 0 });
  monitor.arm({
    events: [{ id: 'EV-LEAK-1', type: 'FUEL_LEAK_INFLIGHT', severity: 'moderate', triggerProgressPct: 20, phase: 'CRUISE', fired: false }],
    flight,
    airports: profile.airports,
    airportOps: {},
    settings: { allowUnknownOps: true, applyFuelLeak: true },
    rng: seq(0.5)
  });

  const sample = (min, fuel, progress) => ({
    timestampMs: min * 60000,
    lat: 22.3,
    lon: 118,
    fuelWeightKg: fuel,
    onGround: false,
    phase: 'CRUISE',
    progressPct: progress
  });

  const stage1 = monitor.ingest(sample(0, 10000, 25));
  assert.equal(stage1.fired.length, 1);
  assert.equal(stage1.messages.length, 1);
  assert.match(stage1.messages[0].title, /FUEL CHECK/);
  assert.equal(stage1.messages[0].severity, 'WARNING');
  assert.equal(stage1.applyFuelLeakEnabled, true);

  const a = monitor.ingest(sample(1, 9800, 30));
  const b = monitor.ingest(sample(2, 9600, 35));
  const c = monitor.ingest(sample(3, 9400, 40));
  assert.ok(a.applyFuelLeakKg > 0 || b.applyFuelLeakKg > 0 || c.applyFuelLeakKg > 0, 'simulator ticks kg');
  const leakMessages = monitor.getSnapshot().messages.filter((m) => /SUSPECTED FUEL LEAK/.test(m.title));
  assert.equal(leakMessages.length, 1, 'escalation happens once');
  assert.equal(leakMessages[0].severity, 'CRITICAL');

  const d = monitor.ingest(sample(4, 9200, 45));
  assert.equal(d.messages.filter((m) => /SUSPECTED FUEL LEAK/.test(m.title)).length, 0);
  assert.equal(monitor.getSnapshot().messages.filter((m) => /SUSPECTED FUEL LEAK/.test(m.title)).length, 1);
});

test('IOC monitor: a practice event can be fired without arming and is ack-able', () => {
  const monitor = new IocFlightMonitor({ now: () => 0 });
  const result = monitor.fireTestEvent({ type: 'MEDICAL', severity: 'minor' });
  assert.ok(result);
  assert.equal(result.event.fired, true);
  assert.equal(result.messages.length, 1);
  assert.equal(result.messages[0].severity, 'ADVISORY');
  const id = result.messages[0].id;
  monitor.ack([id]);
  assert.equal(monitor.getSnapshot().messages[0].read, true);
});
