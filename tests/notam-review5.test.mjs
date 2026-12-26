/**
 * The last check: domestic originals against their fields, exceptions listed as restrictions, and the
 * reason given for a part that is only said to be beside something.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { buildNotamBriefing, statedClosures } from '../engine/notams.js';
import { buildNotamScene } from '../engine/notam-scene.js';

const AT = '2026-12-25T12:00:00Z';
const B = '2612210200';
const C = '2612280200';
const ORIGIN = { lat: 25, lon: 121 };
const taxi = (start, end, name) => ({ type: 1, start, end, name, width: 23 });

/** Runway 09/27 along z=0, taxiway A along z=200, B and C joining them, stand 12 at (0,330). */
function layout() {
  const points = [{ x: -1500, z: 200 }, { x: -400, z: 200 }, { x: 400, z: 200 }, { x: 1500, z: 200 }, { x: -400, z: 0 }, { x: 400, z: 0 }, { x: 0, z: 200 }];
  return {
    icao: 'TEST', ...ORIGIN, points,
    runways: [{ ...ORIGIN, headingDeg: 90, lengthM: 3000, widthM: 45, primary: '09', secondary: '27' }],
    parkings: [{ name: 1, suffix: 0, number: 12, x: 0, z: 330, headingDeg: 0, radius: 20 }],
    paths: [taxi(0, 1, 'A'), taxi(1, 6, 'A'), taxi(6, 2, 'A'), taxi(2, 3, 'A'), taxi(1, 4, 'B'), taxi(2, 5, 'C'), { type: 3, start: 6, end: 0, name: '', width: 30 }]
  };
}

const iso = (s) => `20${s.slice(0, 2)}-${s.slice(2, 4)}-${s.slice(4, 6)}T${s.slice(6, 8)}:${s.slice(8, 10)}:00Z`;
const simbrief = (notam) => buildNotamBriefing({ origin: { icao_code: 'KJFK', notam: [{ notam_id: 'A3210/26', date_effective: iso(B), date_expire: iso(C), ...notam }] }, times: { est_out: AT } })[0];
const scene = (airport) => buildNotamScene({ ...airport, ...ORIGIN }, layout(), { limit: 400 });
const objects = (airport) => scene(airport).items.flatMap((i) => i.objects).length;

test('P1.1: a domestic original that says something else than the fields holds the notice', () => {
  const raw = (words, period = `${B}-${C}`, airport = 'JFK') => `!${airport} 12/123 ${airport} ${words} ${period}`;
  for (const [label, fields] of Object.entries({
    airport: { notam_raw: raw('TWY A CLSD', undefined, 'BOS') },
    towing: { notam_raw: raw('TWY A CLSD EXC TOW') },
    night: { notam_raw: raw('TWY A CLSD DLY 2100-2300') },
    'other hours': { notam_text: 'TWY A CLSD DLY 1100-1300', notam_raw: raw('TWY A CLSD DLY 2100-2300') },
    'hours only in the field': { notam_raw: raw('TWY A CLSD'), notam_schedule: '1100-1300' },
    days: { notam_raw: raw('TWY A CLSD MON-FRI 1100-1300') },
    start: { notam_raw: raw('TWY A CLSD', `2612270200-${C}`) },
    end: { notam_raw: raw('TWY A CLSD', `${B}-2612240200`) },
    estimated: { notam_raw: raw('TWY A CLSD', `${B}-${C}EST`) },
    permanent: { notam_raw: raw('TWY A CLSD', `${B}-PERM`) },
    'another date in the words': { notam_raw: raw('TWY A CLSD WEF 2612270200') },
    'another surface': { notam_raw: raw('TWY B CLSD') },
    'no period, another airport': { notam_raw: '!BOS 12/123 BOS TWY A CLSD' }
  })) assert.equal(objects(simbrief({ notam_text: 'TWY A CLSD', ...fields })), 0, label);
});

test('P1.1: a domestic original that means the same places', () => {
  const head = '!JFK 12/123 JFK';
  for (const [label, fields] of Object.entries({
    same: { notam_raw: `${head} TWY A CLSD ${B}-${C}` },
    'wrapped and lower case': { notam_raw: `${head} twy a\nclsd ${B} - ${C}` },
    'full stop': { notam_text: 'TWY A CLSD DUE WIP.', notam_raw: `${head} TWY A CLSD DUE WIP ${B}-${C}.` },
    footer: { notam_raw: `${head} TWY A CLSD ${B}-${C}\nCREATED: 20 Dec 2026 12:00:00\nSOURCE: KZNY` },
    'whole original as text': { notam_text: `${head} TWY A CLSD ${B}-${C}`, notam_raw: `${head} TWY A CLSD ${B}-${C}` },
    'hours in both': { notam_text: 'TWY A CLSD DLY 1100-1300', notam_raw: `${head} TWY A CLSD DLY 1100-1300 ${B}-${C}` },
    'hours in the field': { notam_raw: `${head} TWY A CLSD DLY 1100-1300 ${B}-${C}`, notam_schedule: '1100-1300' },
    'no end': { date_expire: null, notam_raw: `${head} TWY A CLSD ${B}-PERM` },
    estimated: { date_expire_is_estimated: true, notam_raw: `${head} TWY A CLSD ${B}-${C}EST` }
  })) assert.ok(objects(simbrief({ notam_text: 'TWY A CLSD', ...fields })) > 0, label);
});

test('P2.1: every form of exception is listed as a restriction', () => {
  const surfaces = ['TWY A', 'TWY B', 'TWY C', 'TWY A BTN B AND C', 'RWY 09/27', 'STAND 12', 'APRON 1', 'AD'];
  const exceptions = ['(EXC TOW)', '(EXCEPT TOW)', 'WITH THE EXCEPTION OF TOWING', 'EXEMPT TOWING'];
  for (const surface of surfaces) {
    for (const exception of exceptions) {
      const text = `${surface} CLSD ${exception}`;
      for (const [path, airport] of [['simbrief', simbrief({ notam_text: text })]]) {
        assert.equal(airport.highlights[0]?.kind, 'RESTRICTED', `${path} ${text}`);
        assert.equal(objects(airport), 0, `${path} ${text}`);
      }
    }
  }
  // Whether a section's end junction is included is no exception.
  assert.equal(simbrief({ notam_text: 'TWY A BTN B (EXC) AND C (EXC) CLSD. SEE CHART' }).highlights[0].kind, 'TAXIWAY_CLOSED');
});

test('P2.2: a part that is only said to be beside a stand is explained as that', () => {
  const beside = 'the exact part beside the stand could not be established';
  const listed = 'THE FLW TWY AND TXL CLSD DUE WIP: TWY A BTN TWY B AND TWY C TXL E3 ABM STAND 709';
  assert.equal(statedClosures(listed).reason, `taxiway E3 left out: ${beside}`);
  for (const airport of [simbrief({ notam_text: listed })]) {
    const { items } = scene(airport);
    assert.ok(items[0].objects.length > 0);
    assert.equal(items[0].note, `taxiway E3 left out: ${beside}`);
  }
  for (const text of ['TXL E3 CLSD ABM STAND 709', 'TWY B CLSD. TXL E3 CLSD BEHIND STAND 5']) {
    assert.equal(statedClosures(text).reason, `taxiway E3 left out: ${beside}`, text);
  }
  assert.equal(statedClosures('NORTH PART OF TWY A CLSD').reason, 'taxiway A left out: the exact part it names could not be established');
  // A real condition or exception is still called that.
  assert.equal(statedClosures('TWY A CLSD IF REQUIRED').reason, 'the notice has a condition or exception, so nothing is placed');
  assert.equal(statedClosures('TWY A CLSD ABM STAND 12 EXC TOW').reason, 'the notice has a condition or exception, so nothing is placed');
});
