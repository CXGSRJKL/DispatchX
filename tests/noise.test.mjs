import test from 'node:test';
import assert from 'node:assert/strict';
import { createNoiseMonitor, noiseBriefing, noiseFdmEvents, runwayUsed, sydneyRule } from '../engine/noise-monitor.js';
import { AcarsFlightTracker } from '../engine/acars-tracker.js';
import { buildFdmReport } from '../engine/flight-data-events.js';
import { readNoiseFields } from '../bridge/simconnect-client.mjs';
import { renderFdmEvents } from '../ui/fdm-view.js';
import { renderNoiseBriefing, renderNoiseStatus } from '../ui/noise-view.js';

const RAD = Math.PI / 180;
const FT = 3.28084;
/** Steps a point along a true track. */
const go = (p, track, m) => ({
  lat: p.lat + (m * Math.cos(track * RAD)) / 111195,
  lon: p.lon + (m * Math.sin(track * RAD)) / (111320 * Math.cos(p.lat * RAD))
});

/** A flight in 1 s samples: ground roll, then climb at `pct` until `topFt`. `edit` changes a sample. */
function departure({ from, track, utc, pct = 12, laterPct = pct, topFt = 6000, edit = (s) => s }) {
  const out = [];
  let t = Date.parse(utc);
  let p = from;
  let alt = 80;
  let flown = 0;
  const push = (extra) => {
    out.push(edit({ timestampMs: t, simUtcMs: t, ...p, trueAltFt: alt, altFt: alt, aglFt: alt - 80, flapsIndex: 2, n1Pct1: 90, n1Pct2: 90, eng1: true, eng2: true, reversePct: 0, squawk: 2200, onGround: false, ...extra }));
    t += 1000;
  };
  push({ gsKt: 0, onGround: true });
  push({ gsKt: 10, onGround: true });
  for (let i = 0; i < 40; i += 1) {
    p = go(p, track, 40);
    flown += 40;
    push({ gsKt: 80, onGround: true });
  }
  while (alt < topFt && flown < 60000) {
    p = go(p, track, 80);
    flown += 80;
    alt += 80 * FT * ((flown < 6500 ? pct : laterPct) / 100);
    push({ gsKt: 155 });
  }
  return out;
}

const LHR = { from: { lat: 51.4649, lon: -0.4340 }, track: 270, utc: '2026-12-25T12:00:00Z' };
const HKG = { from: { lat: 22.3108, lon: 113.8960 }, track: 73, utc: '2026-12-25T04:00:00Z' };
const fly = (samples, options = {}) => {
  const m = createNoiseMonitor({ aircraftType: 'A21N', ...options });
  for (const s of samples) m.ingest(s);
  return m;
};
const results = (report) => Object.fromEntries(report.checks.map((c) => [c.code, c.result]));

test('Heathrow: a normal climb meets both rules', () => {
  assert.deepEqual(results(fly(departure(LHR)).report()), { NOISE_1000FT: 'MET', NOISE_CLIMB: 'MET' });
});

test('Heathrow: too low at 6.5 km, and too shallow afterwards', () => {
  const low = fly(departure({ ...LHR, pct: 5, laterPct: 12 })).report();
  assert.equal(results(low).NOISE_1000FT, 'MISSED');
  assert.equal(results(low).NOISE_CLIMB, 'MET');
  const height = low.checks[0].value;
  const expected = (6500 - 1600) * FT * 0.05;
  assert.ok(Math.abs(height - expected) < 15, `${height} ft, expected about ${expected}`);
  assert.equal(results(fly(departure({ ...LHR, laterPct: 2 })).report()).NOISE_CLIMB, 'MISSED');
});

test('Heathrow: a turboprop has no 4 % rule', () => {
  assert.deepEqual(results(fly(departure({ ...LHR, laterPct: 2 }), { aircraftType: 'AT76' }).report()), { NOISE_1000FT: 'MET' });
});

test('Heathrow: a gap in the data is not judged; a pause is no gap', () => {
  const samples = departure({ ...LHR, pct: 5 });
  const gap = samples.filter((_, i) => i < 50 || i > 75);
  assert.equal(results(fly(gap).report()).NOISE_1000FT, 'NOT_CHECKED');
  const paused = samples.flatMap((s, i) => (i === 60 ? [s, { ...s, paused: true, altFt: 0, trueAltFt: 0 }] : [s]));
  assert.equal(results(fly(paused).report()).NOISE_1000FT, 'MISSED');
});

test('a miss is excused after an engine failure, code 7700 or the pilot\'s mark', () => {
  const low = { ...LHR, pct: 5 };
  const failed = fly(departure({ ...low, edit: (s) => ({ ...s, eng2: s.aglFt < 200 }) }));
  assert.equal(results(failed.report()).NOISE_1000FT, 'EXCUSED');
  for (const squawk of [7700, 0x7700]) {
    assert.equal(results(fly(departure({ ...low, edit: (s) => ({ ...s, squawk }) })).report()).NOISE_1000FT, 'EXCUSED');
  }
  const marked = fly(departure(low));
  marked.setExcused({ departure: true });
  assert.equal(results(marked.report()).NOISE_1000FT, 'EXCUSED');
  assert.deepEqual(noiseFdmEvents(marked.report()), []);
  marked.setExcused({ departure: false });
  assert.equal(results(marked.report()).NOISE_1000FT, 'MISSED');
});

test('Hong Kong runway 07: power and flaps stay until 800 ft', () => {
  assert.deepEqual(results(fly(departure(HKG)).report()), { NOISE_THRUST: 'MET', NOISE_FLAPS: 'MET' });
  const at = (ft, change) => departure({ ...HKG, edit: (s) => (s.aglFt >= ft ? { ...s, ...change } : s) });
  assert.equal(results(fly(at(400, { n1Pct1: 80, n1Pct2: 80 })).report()).NOISE_THRUST, 'MISSED');
  assert.equal(results(fly(at(400, { flapsIndex: 1 })).report()).NOISE_FLAPS, 'MISSED');
  assert.deepEqual(results(fly(at(820, { n1Pct1: 80, n1Pct2: 80, flapsIndex: 1 })).report()), { NOISE_THRUST: 'MET', NOISE_FLAPS: 'MET' });
  const silent = departure({ ...HKG, edit: (s) => ({ ...s, n1Pct1: 0, n1Pct2: 0, flapsIndex: undefined }) });
  assert.deepEqual(results(fly(silent).report()), { NOISE_THRUST: 'NOT_CHECKED', NOISE_FLAPS: 'NOT_CHECKED' });
});

test('Hong Kong runway 25 has no departure rule to check', () => {
  assert.deepEqual(fly(departure({ ...HKG, from: { lat: 22.32, lon: 113.93 }, track: 253 })).report().checks, []);
});

test('Sydney: parallel runways are told apart', () => {
  const west = { lat: -33.9400, lon: 151.1728 };
  assert.equal(runwayUsed('YSSY', west, go(west, 168, 1500)), '16R');
  assert.equal(runwayUsed('YSSY', go(west, 168, 1500), west), '34L');
  const east = go({ lat: -33.97268, lon: 151.19272 }, 348, 2000);
  assert.equal(runwayUsed('YSSY', east, go(east, 168, 1500)), '16L');
  assert.equal(runwayUsed('YSSY', { lat: -33.945, lon: 151.165 }, go({ lat: -33.945, lon: 151.165 }, 75, 1500)), '07');
});

// Sydney is UTC+11 in December and UTC+10 in July. 25 December 2026 is a Friday.
const syd = (utc, more = {}) => sydneyRule({ stage: 'departure', ms: Date.parse(utc), runway: '16R', otherIcao: 'YMML', aircraftType: 'A21N', ...more })?.result ?? null;

test('Sydney: curfew take-offs', () => {
  assert.equal(syd('2026-12-25T11:30:00Z'), null);
  assert.equal(syd('2026-12-25T11:50:00Z'), 'MET');
  assert.equal(syd('2026-12-25T11:50:00Z', { runway: '34L' }), 'MISSED');
  assert.equal(syd('2026-12-25T12:00:00Z'), 'MISSED');
  assert.equal(syd('2026-07-24T12:30:00Z'), null);
  assert.equal(syd('2026-07-24T13:00:00Z'), 'MISSED');
  assert.equal(syd('2026-12-25T12:10:00Z', { taxiMs: Date.parse('2026-12-25T11:55:00Z') }), 'MET');
  assert.equal(syd('2026-12-25T12:10:00Z', { taxiMs: Date.parse('2026-12-25T12:01:00Z') }), 'MISSED');
  assert.equal(syd('2026-12-25T12:10:00Z', { taxiMs: Date.parse('2026-12-25T11:55:00Z'), runway: '16L' }), 'MISSED');
  assert.equal(syd('2026-12-25T12:30:00Z', { otherIcao: 'VHHH' }), 'NOT_CHECKED');
  assert.equal(syd('2026-12-25T14:30:00Z', { otherIcao: 'VHHH' }), 'MISSED');
  assert.equal(syd('2026-12-25T14:30:00Z', { aircraftType: 'DH8D' }), 'MET');
  assert.equal(syd('2026-12-25T19:00:00Z', { runway: '34L' }), 'NOT_CHECKED', '06:00 on Saturday is the shoulder, not the curfew');
});

test('Sydney: curfew landings and weekend shoulders', () => {
  const land = (utc, more) => syd(utc, { stage: 'arrival', runway: '34L', ...more });
  assert.equal(land('2026-12-25T18:30:00Z', { otherIcao: 'VHHH' }), 'NOT_CHECKED');
  assert.equal(land('2026-12-25T18:30:00Z'), 'MISSED');
  assert.equal(land('2026-12-25T18:30:00Z', { otherIcao: 'VHHH', runway: '16R' }), 'MISSED');
  assert.equal(land('2026-12-25T19:30:00Z'), 'MET');
  assert.equal(land('2026-12-25T19:30:00Z', { runway: '16R' }), 'NOT_CHECKED');
  assert.equal(land('2026-12-24T19:30:00Z', { runway: '16R' }), null, 'a weekday has no morning shoulder');
});

/** Continues a Heathrow departure with a descent to the ground, optionally level for some miles. */
function withArrival({ levelNm = 0, utc = '2026-12-25T18:00:00Z', reverse = false } = {}) {
  const out = departure({ ...LHR, topFt: 8000 });
  let t = Date.parse(utc);
  const track = 270;
  const ground = { lat: 51.4649, lon: -0.4340 };
  const push = (backM, alt, extra = {}) => {
    out.push({ timestampMs: t, simUtcMs: t, ...go(ground, track, -backM), trueAltFt: alt, altFt: alt, aglFt: alt - 80, gsKt: 160, flapsIndex: 4, n1Pct1: 40, n1Pct2: 40, eng1: true, eng2: true, reversePct: 0, squawk: 2200, onGround: false, ...extra });
    t += 1000;
  };
  const slope = 318 / 1852;
  const levelAt = 4000;
  const levelM = levelNm * 1852;
  const total = (7500 - 80) / slope + levelM;
  for (let back = total; back > 0; back -= 80) {
    const plain = 80 + back * slope;
    const before = 80 + (back - levelM) * slope;
    push(back, before > levelAt ? before : Math.min(levelAt, plain));
  }
  for (let i = 0; i < 25; i += 1) push(-i * 60, 80, { onGround: true, gsKt: 130 - i * 3, ...(reverse ? { reversePct: 80, n1Pct1: 65, n1Pct2: 65 } : {}) });
  return out;
}

test('Heathrow arrival: level flight below 6,800 ft is reported without points', () => {
  assert.equal(results(fly(withArrival()).report()).NOISE_CDA, 'MET');
  const report = fly(withArrival({ levelNm: 4 })).report();
  assert.equal(results(report).NOISE_CDA, 'MISSED');
  assert.deepEqual(noiseFdmEvents(report), []);
  assert.equal(results(fly(withArrival({ levelNm: 4 })).report({ goAround: true })).NOISE_CDA, 'EXCUSED');
});

test('Heathrow arrival: reverse thrust counts only at night', () => {
  assert.equal(results(fly(withArrival({ reverse: true })).report()).NOISE_REVERSE, undefined);
  assert.equal(results(fly(withArrival({ reverse: true, utc: '2026-12-25T23:40:00Z' })).report()).NOISE_REVERSE, 'MISSED');
  assert.equal(results(fly(withArrival({ utc: '2026-12-25T23:40:00Z' })).report()).NOISE_REVERSE, 'MET');
});

test('a missed rule costs one point and never makes the flight reportable', () => {
  const noise = fly(departure({ ...LHR, pct: 5 })).report();
  const report = buildFdmReport(noiseFdmEvents(noise));
  assert.equal(report.points, 1);
  assert.equal(report.grade, 'MINOR');
  const html = renderFdmEvents({ ...report, noise: noise.checks });
  assert.match(html, /1,000 ft at 6\.5 km/);
  assert.equal(html.match(/1,000 ft at 6\.5 km/g).length, 1);
  assert.doesNotMatch(html, /NaN|undefined/);
});

test('the tracker puts the checks into the PIREP and keeps the pilot\'s mark', () => {
  const run = (mark) => {
    const tracker = new AcarsFlightTracker();
    const airports = { LHR: { iata: 'LHR', icao: 'EGLL', lat: 51.4775, lon: -0.4614 } };
    tracker.arm({ orig: 'LHR', dest: 'LHR', origIcao: 'EGLL', destIcao: 'EGLL', airports, aircraftType: 'A21N' });
    if (mark) assert.equal(tracker.setNoiseExcused({ departure: true }).noise.excused.departure, true);
    let pirep = null;
    const samples = departure({ ...LHR, pct: 5, topFt: 8000 });
    const all = [...samples, ...withArrival().slice(departure({ ...LHR, topFt: 8000 }).length)];
    all.push({ ...all.at(-1), timestampMs: all.at(-1).timestampMs + 1000, gsKt: 0, eng1: false, eng2: false });
    for (const s of all) pirep = tracker.ingestTelemetry({ ...s, vsFpm: 0, hdgDeg: 270, simRate: 1, enginesRunning: s.eng1 }).justCompletedPirep || pirep;
    return pirep;
  };
  const pirep = run(false);
  assert.ok(pirep.fdm.events.some((e) => e.code === 'NOISE_1000FT' && e.points === 1));
  assert.equal(pirep.fdm.noise.find((c) => c.code === 'NOISE_CDA').result, 'MET');
  assert.ok(!run(true).fdm.events.some((e) => e.code.startsWith('NOISE_')));
});

test('demo flights have no noise checks', () => {
  assert.deepEqual(fly(departure({ ...LHR, edit: (s) => ({ ...s, demoMode: true }) })).report().checks, []);
});

test('the sim packet gives the time set in the sim', () => {
  const values = [1234, 2026, 359, 3600, 85, 86, 0, 12, 2200];
  const fields = readNoiseFields({ readFloat64: () => values.shift() });
  assert.equal(new Date(fields.simUtcMs).toISOString(), '2026-12-25T01:00:00.000Z');
  assert.equal(fields.reversePct, 12);
  assert.equal(readNoiseFields({ readFloat64: () => 0 }).simUtcMs, undefined);
});

test('the briefing warns about the curfew and a wrong runway, and is escaped', () => {
  const brief = (over) => noiseBriefing({ origIcao: 'YSSY', destIcao: 'VHHH', depMs: Date.parse('2026-12-25T11:50:00Z'), aircraftType: 'A21N', runways: { YSSY: '34L' }, ...over });
  assert.match(brief()[0].warnings[0], /only runway 16L or 16R/);
  assert.match(brief({ runways: { YSSY: '16R' } })[0].warnings[0], /delay may stop/);
  assert.deepEqual(brief({ depMs: Date.parse('2026-12-25T02:00:00Z') })[0].warnings, []);
  assert.equal(brief().length, 2);
  assert.equal(renderNoiseBriefing(noiseBriefing({ origIcao: 'RCTP', destIcao: 'RJTT' })), '');
  assert.match(renderNoiseBriefing(brief({ runways: { YSSY: '<B>' } })), /&lt;B&gt;/);
  assert.match(renderNoiseStatus({ excused: { arrival: true }, checks: [] }, ['arrival']), /data-noise-excused="arrival" checked/);
});
