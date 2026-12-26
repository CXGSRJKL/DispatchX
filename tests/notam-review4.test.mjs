/**
 * The final review: every example through a SimBrief flight plan, judged on the objects
 * buildNotamScene() puts in the sim. THE RULE: never an object on pavement that is really open.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { buildNotamBriefing } from '../engine/notams.js';
import { buildNotamScene } from '../engine/notam-scene.js';
import { toLocal } from '../engine/airport-network.js';

const AT = '2026-12-25T12:00:00Z'; // a Friday
const B = '2612210200';
const C = '2612280200';
const PERIOD = `${B}-${C}`;
const ORIGIN = { lat: 25, lon: 121 };
const taxi = (start, end, name) => ({ type: 1, start, end, name, width: 23 });

/** Runway 09/27 along z=0, taxiway A along z=200, B and C joining them at x=-400 and x=400, stand 12 at (0,330). */
function layout() {
  const points = [{ x: -1500, z: 200 }, { x: -400, z: 200 }, { x: 400, z: 200 }, { x: 1500, z: 200 }, { x: -400, z: 0 }, { x: 400, z: 0 }, { x: 0, z: 200 }];
  return {
    icao: 'TEST', ...ORIGIN, points,
    runways: [{ ...ORIGIN, headingDeg: 90, lengthM: 3000, widthM: 45, primary: '09', secondary: '27' }],
    parkings: [{ name: 1, suffix: 0, number: 12, x: 0, z: 330, headingDeg: 0, radius: 20 }],
    paths: [taxi(0, 1, 'A'), taxi(1, 6, 'A'), taxi(6, 2, 'A'), taxi(2, 3, 'A'), taxi(1, 4, 'B'), taxi(2, 5, 'C'), { type: 3, start: 6, end: 0, name: '', width: 30 }]
  };
}

/** D comes from the runway at x=0, shares A up to x=`offset`, and goes on north as `north`. */
function offsetCrossing(offset = 100, north = 'E') {
  const l = layout();
  l.paths.pop();
  l.parkings = [];
  l.points[6] = { x: 0, z: 200 };
  l.points.push({ x: 0, z: 0 }, { x: offset, z: 200 }, { x: offset, z: 400 });
  l.paths[2].start = 8;
  l.paths.push(taxi(6, 8, 'A'), taxi(6, 7, 'D'), taxi(8, 9, north));
  return l;
}

/** B meets A at x=`at`, between two of A's recorded points. */
function midJunction(at = -345) {
  const l = layout();
  l.points.push({ x: at, z: 200 });
  l.points[4] = { x: at, z: 0 };
  l.paths[4] = taxi(7, 4, 'B');
  return l;
}

function scene(airport, map = layout(), options = {}) {
  const result = buildNotamScene({ ...airport, ...ORIGIN }, map, { limit: 400, ...options });
  return { ...result, objects: result.items.flatMap((i) => i.objects).map((o) => ({ ...o, ...toLocal(ORIGIN, o.lat, o.lon) })) };
}

const iso = (s) => `20${s.slice(0, 2)}-${s.slice(2, 4)}-${s.slice(4, 6)}T${s.slice(6, 8)}:${s.slice(8, 10)}:00Z`;
const record = (notam) => ({ date_effective: iso(B), date_expire: iso(C), ...notam });
const simbrief = (...notams) => buildNotamBriefing({ origin: { icao_code: 'KJFK', notam: notams.map(record) }, times: { est_out: AT } })[0];

/** One wording as a flight plan record. */
const ways = (text) => ({
  simbrief: () => simbrief({ notam_id: 'A0001/26', notam_text: text })
});

/** Nothing placed, through every way in. */
function nothing(texts, map) {
  const wrong = [];
  for (const text of texts) {
    for (const [way, read] of Object.entries(ways(text))) {
      const { objects } = scene(read(), map?.());
      if (objects.length) wrong.push(`${way} ${JSON.stringify(text)}: ${objects.length} objects`);
    }
  }
  assert.deepEqual(wrong, []);
}

// ---------- P1.1: only a real heading names another airport ----------

const UNDER = ['DAYS: MON-WED', 'SKED: MON', 'CODE-E AND ABOVE', 'TOWS: PERMITTED', 'HOUR: 2200-0400', 'SUNS: 1100-1300', 'DAYS - MON-WED', 'NOTE: NIGHTS', 'DAYS MON-WED',
  'DEP SUSP', 'KJFK: MON-WED', 'WEEK: ODD', 'PRKG: PPR', '(DAYS)', 'DAYS', 'BOTH DIRECTIONS (CODE)', 'MON/TUE'];
const SURFACES = ['TWY A', 'TWY B', 'TWY C', 'TWY A BTN B AND C', 'RWY 09/27', 'STAND 12'];

// ---------- P1.2 and 2.2: routes the notice gives ----------

const ROUTED = [
  'TWY A BTN B AND C CLSD DUE WIP. ACFT SHALL TAXI VIA TWY D THEN TWY E', 'TWY A BTN B AND C CLSD. USE TWY D AND TWY E', 'TWY A BTN B AND C CLSD DUE WIP. TAXI VIA TWY D THEN E',
  'TWY A BTN B AND C CLSD. ACFT TO USE TWY D, E', 'TWY A BTN B AND C CLSD. DETOUR VIA TWY D TWY E', 'TWY A BTN B AND C CLSD. ALTN ROUTE: TWY D, TWY E'
];

test('P1.2: nothing stands where an instructed route has to pass', () => {
  for (const offset of [41, 70, 100, 130]) {
    for (const text of ROUTED) {
      for (const [way, read] of Object.entries(ways(text))) {
        const { objects, items } = scene(read(), offsetCrossing(offset));
        assert.deepEqual(objects.map((o) => `${o.role} ${Math.round(o.x)},${Math.round(o.z)}`), [], `${way} offset ${offset}: ${text}`);
        assert.equal(items.length, 0);
      }
    }
  }
});

test('P1.2: one name that crosses with an offset keeps the shared stretch free', () => {
  for (const text of ['TWY A BTN B AND C CLSD DUE WIP. ACFT SHALL TAXI VIA TWY D', 'TWY A BTN B AND C CLSD DUE WIP']) {
    for (const [way, read] of Object.entries(ways(text))) {
      for (const o of scene(read(), offsetCrossing(100, 'D')).objects) assert.ok(!(o.x > -14 && o.x < 114 && o.z > 186 && o.z < 214), `${way}: ${o.role} at ${Math.round(o.x)},${Math.round(o.z)}`);
    }
  }
});

test('P1.2: a route that does not exist on the map places nothing', () => {
  nothing(['TWY A CLSD. ACFT SHALL TAXI VIA TWY Q THEN TWY C', 'TWY A CLSD. USE TWY C AND TWY Q']);
});

test('P1.2: an order through two taxiways on one side needs the pavement between them', () => {
  nothing(['TWY A CLSD. ACFT SHALL TAXI VIA TWY B THEN TWY C', 'TWY A CLSD. TAXI VIA TWY B, TWY C', 'TWY A CLSD. USE TWY B THEN C']);
  for (const [way, read] of Object.entries(ways('TWY A CLSD. USE TWY B AND TWY C'))) assert.ok(scene(read()).objects.length, `${way}: named beside each other`);
});

test('P2.2: the entrance-only explanation is given only when it is true', () => {
  for (const [way, read] of Object.entries(ways(ROUTED[0]))) {
    const { skipped } = scene(read(), offsetCrossing());
    assert.doesNotMatch(skipped.map((s) => s.reason).join(), /only its entrance/, way);
    assert.match(skipped.map((s) => s.reason).join(), /route/, way);
  }
});

// ---------- P1.3: the junction is where the taxiways really meet ----------

test('P1.3: a section starts at the real junction, not at a recorded point near it', () => {
  for (const at of [-345, -346, -340, -352, -360, -300]) {
    for (const text of ['TWY A BTN B AND C CLSD', 'TWY A BTN B AND C CLSD DUE WIP']) {
      for (const [way, read] of Object.entries(ways(text))) {
        const { objects } = scene(read(), midJunction(at));
        assert.ok(objects.length, `${way} ${at}: still marked`);
        for (const o of objects) assert.ok(!(Math.abs(o.z - 200) < 14 && o.x < at), `${way} junction ${at}: ${o.role} at ${Math.round(o.x)},${Math.round(o.z)}`);
      }
    }
  }
});

test('P1.3: a junction that cannot be found leaves the section out', () => {
  for (const gap of [20, 55]) {
    // B stops short of A: where they meet is not on the map.
    const map = () => { const l = layout(); l.points.push({ x: -345, z: 200 - gap }); l.points[4] = { x: -345, z: 0 }; l.paths[4] = taxi(7, 4, 'B'); return l; };
    nothing(['TWY A BTN B AND C CLSD'], map);
  }
});

test('P1.3: taxiways that cross without a shared point still meet there', () => {
  const map = () => { const l = layout(); l.points.push({ x: -345, z: 260 }); l.points[4] = { x: -345, z: 0 }; l.paths[4] = taxi(7, 4, 'B'); return l; };
  for (const [way, read] of Object.entries(ways('TWY A BTN B AND C CLSD'))) {
    const { objects } = scene(read(), map());
    assert.ok(objects.length, way);
    for (const o of objects) assert.ok(!(Math.abs(o.z - 200) < 14 && o.x < -345), `${way}: ${o.role} at ${Math.round(o.x)},${Math.round(o.z)}`);
  }
});

// ---------- The final check works on its own ----------

test('the final check drops what stands on an instructed route, also when the placement ignores routes', () => {
  for (const offset of [41, 100, 130]) {
    for (const [way, read] of Object.entries(ways(ROUTED[0]))) {
      const { objects, dropped } = scene(read(), offsetCrossing(offset), { without: ['routes'] });
      assert.ok(dropped.length, `${way}: something was placed and dropped`);
      for (const o of objects) {
        const onRoute = (Math.abs(o.z - 200) < 14 && o.x > -14 && o.x < offset + 14) || (Math.abs(o.x) < 14 && o.z > 140 && o.z < 200) || (Math.abs(o.x - offset) < 14 && o.z > 200 && o.z < 260);
        assert.ok(!onRoute, `${way} offset ${offset}: ${o.role} at ${Math.round(o.x)},${Math.round(o.z)}`);
      }
    }
  }
});

test('the final check drops what stands before the real junction, also when the placement takes a point near it', () => {
  for (const at of [-345, -341, -360 + 14]) {
    for (const [way, read] of Object.entries(ways('TWY A BTN B AND C CLSD'))) {
      const { objects, dropped } = scene(read(), midJunction(at), { without: ['exact-junctions'] });
      assert.ok(dropped.length, `${way}: something was placed and dropped`);
      for (const o of objects) assert.ok(!(Math.abs(o.z - 200) < 14 && o.x < at), `${way} junction ${at}: ${o.role} at ${Math.round(o.x)},${Math.round(o.z)}`);
    }
  }
});

test('the final check drops the objects of a section whose limits it cannot find itself', () => {
  const map = () => { const l = layout(); l.points.push({ x: -345, z: 170 }); l.points[4] = { x: -345, z: 0 }; l.paths[4] = taxi(7, 4, 'B'); return l; };
  const { objects } = scene(ways('TWY A BTN B AND C CLSD').simbrief(), map(), { without: ['exact-junctions'] });
  assert.equal(objects.length, 0);
});

// ---------- P1.4: a bare number or letter after USE or VIA ----------

test('P1.4: a surface given for use by its number alone is protected', () => {
  nothing(['RWY 09 CLSD. USE 27', 'RWY 09/27 CLSD. USE 27', 'RWY 27 CLSD. USE 09', 'STAND 12 CLSD. USE 12', 'RWY 09 CLSD. ACFT TO USE 27',
    'TWY A CLSD. RWY 09 CLSD. USE 27 AND A', 'RWY 09/27 CLSD. VIA 09', 'STAND 12 CLSD. USE STAND 12', 'RWY 09/27 CLSD. USE RWY 27']);
  // Two kinds named before the number: it may mean either, and only the other surface stays closed.
  for (const [text, stays] of [['RWY 09 CLSD, STAND 12 CLSD. USE 27', (o) => o.z > 300], ['STAND 12 CLSD. RWY 09/27 CLSD. USE 12', (o) => Math.abs(o.z) < 20]]) {
    for (const [way, read] of Object.entries(ways(text))) assert.ok(scene(read()).objects.every(stays), `${way}: ${text}`);
  }
});

test('P1.4: what the number does not mean stays closed', () => {
  for (const [way, read] of Object.entries(ways('RWY 09/27 CLSD. USE B'))) assert.ok(scene(read()).objects.some((o) => Math.abs(o.z) < 20), way);
});

// ---------- P1.5: the original notice and the separate fields ----------

test('P1.5: a record whose original notice says something else is held', () => {
  const raw = (a, d, e, c = C) => `A3210/26 NOTAMN\nA) ${a} B) ${B} C) ${c}\n${d}E) ${e}`;
  const one = (fields) => scene(simbrief({ notam_id: 'A3210/26', notam_text: 'TWY A CLSD', ...fields })).objects.length;
  for (const [label, fields] of Object.entries({
    hours: { notam_raw: raw('KJFK', 'D) 2000-2300\n', 'TWY A CLSD') },
    airport: { notam_raw: raw('KBOS', '', 'TWY A CLSD') },
    exception: { notam_raw: raw('KJFK', '', 'TWY A CLSD EXC TOW') },
    start: { notam_raw: raw('KJFK', '', 'TWY A CLSD').replace(B, '2612270200') },
    end: { notam_raw: raw('KJFK', '', 'TWY A CLSD', '2612240200') },
    estimated: { notam_raw: raw('KJFK', '', 'TWY A CLSD', `${C} EST`) },
    permanent: { notam_raw: raw('KJFK', '', 'TWY A CLSD', 'PERM') },
    schedule: { notam_raw: raw('KJFK', '', 'TWY A CLSD'), notam_schedule: '1100-1300' },
    unreadable: { notam_raw: raw('KJFK', '', 'TWY A CLSD', 'SOON') },
    other: { notam_raw: raw('KJFK', '', 'TWY B CLSD') }
  })) assert.equal(one(fields), 0, label);
});

test('P1.5: spacing, line breaks and letter case alone do not hold', () => {
  const one = (notam_raw, more = {}) => scene(simbrief({ notam_id: 'A3210/26', notam_text: 'TWY A CLSD DUE WIP.', notam_raw, ...more })).objects.length;
  const head = `A3210/26 NOTAMN\nQ) KZNY/QMXLC/IV/M/A/000/999/4038N07346W005\nA) KJFK B) ${B} C) ${C}\n`;
  for (const [label, notam_raw] of Object.entries({
    same: `${head}E) TWY A CLSD DUE WIP.`,
    wrapped: `${head}E) TWY A CLSD\nDUE   WIP .`,
    lower: `${head}E) twy a clsd due wip.`,
    bracketed: `(${head}E) TWY A CLSD DUE WIP.)`,
    heights: `${head}E) TWY A CLSD DUE WIP.\nF) SFC G) UNL\nCREATED: 20 Dec 2026 12:00:00\nSOURCE: KZNY`,
    'not structured': '!JFK 12/123 JFK TWY A CLSD DUE WIP.'
  })) assert.ok(one(notam_raw) > 0, label);
  assert.ok(one(`${head}D) 1100-1300\nE) TWY A CLSD DUE WIP.`, { notam_schedule: '1100-1300' }) > 0, 'the same hours');
});

// ---------- The freeze ----------

test('a crane notice with many repeated details is read at once', () => {
  const words = [' LIT', ' MARKED AND LIT', ' 100 FT', ' H24', ' DLY', ',', ' MARKED &', ' RADIUS 5 M', ' FOR WIP'];
  for (const word of words) {
    for (const count of [17, 40, 1000]) {
      for (const head of ['CRANE AT 250012N 1210000E', 'WIP AT 250012N 1210000E', 'CRANE']) {
        const text = `${head}${word.repeat(Math.min(count, Math.floor(4800 / word.length)))} UNKNOWN`;
        for (const read of [ways(text).simbrief]) {
          const start = Date.now();
          assert.equal(scene(read()).objects.length, 0);
          assert.ok(Date.now() - start < 500, `${head} ${word} x${count}: ${Date.now() - start} ms`);
        }
      }
    }
  }
});

test('a crane with its details one after another is still placed', () => {
  for (const [way, read] of Object.entries(ways('CRANE ERECTED AT PSN 250023N 1210000E HGT 150FT AGL, MARKED AND LGTD H24'))) assert.ok(scene(read()).objects.length, way);
});

// ---------- P2.1 ----------

test('P2.1: every spelling of an exception shows as a restriction', () => {
  for (const word of ['EXC', 'EXCEPT', 'EXCL', 'EXCLUDING', 'EXCEPTING']) {
    for (const [way, read] of Object.entries(ways(`TWY B CLSD ${word} TOWING`))) assert.equal(read().highlights[0]?.kind, 'RESTRICTED', `${way}: ${word}`);
  }
});
