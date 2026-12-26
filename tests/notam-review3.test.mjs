/**
 * The third review: every example through a SimBrief flight plan, judged on
 * the objects buildNotamScene() puts in the sim. THE RULE: never an object on pavement that is really open.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { buildNotamBriefing } from '../engine/notams.js';
import { buildNotamScene } from '../engine/notam-scene.js';
import { PATH, toLatLon, toLocal } from '../engine/airport-network.js';

const AT = '2026-12-25T12:00:00Z'; // a Friday
const B = '2612210200';
const C = '2612280200';
const PERIOD = `${B}-${C}`;
const ORIGIN = { lat: 25, lon: 121 };

/** Runway 09/27 along z=0, taxiway A along z=200, B and C joining them at x=-400 and x=400, stand 12 at (0,330). */
function layout() {
  const points = [{ x: -1500, z: 200 }, { x: -400, z: 200 }, { x: 400, z: 200 }, { x: 1500, z: 200 }, { x: -400, z: 0 }, { x: 400, z: 0 }, { x: 0, z: 200 }];
  const taxi = (start, end, name) => ({ type: 1, start, end, name, width: 23 });
  return {
    icao: 'TEST', ...ORIGIN, points,
    runways: [{ ...ORIGIN, headingDeg: 90, lengthM: 3000, widthM: 45, primary: '09', secondary: '27' }],
    parkings: [{ name: 1, suffix: 0, number: 12, x: 0, z: 330, headingDeg: 0, radius: 20 }],
    paths: [taxi(0, 1, 'A'), taxi(1, 6, 'A'), taxi(6, 2, 'A'), taxi(2, 3, 'A'), taxi(1, 4, 'B'), taxi(2, 5, 'C'), { type: 3, start: 6, end: 0, name: '', width: 30 }]
  };
}

function scene(airport, map = layout()) {
  const result = buildNotamScene({ ...airport, ...ORIGIN }, map, { limit: 400 });
  return { ...result, objects: result.items.flatMap((i) => i.objects).map((o) => ({ ...o, ...toLocal(ORIGIN, o.lat, o.lon) })) };
}

/** '' nothing; 'A' taxiway A; 'B', 'C' the links; 'RWY'; 'S12'; joined with '+'. */
function placesOf(airport, map) {
  const found = new Set();
  for (const o of scene(airport, map).objects) {
    if (Math.abs(o.z - 200) < 20) found.add('A');
    else if (Math.abs(o.x + 400) < 20 && o.z > 20) found.add('B');
    else if (Math.abs(o.x - 400) < 20 && o.z > 20) found.add('C');
    else if (Math.abs(o.z) < 20) found.add('RWY');
    else if (Math.abs(o.x) < 20 && Math.abs(o.z - 330) < 20) found.add('S12');
    else found.add(`STRAY(${Math.round(o.x)},${Math.round(o.z)})`);
  }
  return [...found].sort().join('+');
}

const iso = (s) => `20${s.slice(0, 2)}-${s.slice(2, 4)}-${s.slice(4, 6)}T${s.slice(6, 8)}:${s.slice(8, 10)}:00Z`;
const record = (notam) => ({ date_effective: iso(B), date_expire: iso(C), ...notam });
const simbrief = (...notams) => buildNotamBriefing({ origin: { icao_code: 'KJFK', notam: notams.map(record) }, times: { est_out: AT } })[0];

/** One wording as a flight plan record. */
const ways = (text) => ({
  simbrief: () => simbrief({ notam_id: 'A0001/26', notam_text: text })
});

/** Rows of [label, airport maker, expected, map]. */
function judge(rows) {
  const wrong = [];
  for (const [label, read, expected, map] of rows) {
    const placed = placesOf(read(), map?.());
    if (placed !== expected) wrong.push(`${label}: expected "${expected}", placed "${placed}"`);
  }
  assert.deepEqual(wrong, []);
}
const wordings = (texts, expected, map) => texts.flatMap((text) => Object.entries(ways(text)).map(([way, read]) => [`${way}: ${JSON.stringify(text)}`, read, expected, map]));

// ---------- 1 and 12: barriers at the mouth of an open taxiway ----------

const MOUTH_WORDINGS = [
  'TWY A CLSD. ALL OTHER TWYS OPEN', 'TWY A CLSD. TWY B REMAINS OPEN', 'TWY A CLSD DUE MAINT. ACFT SHALL TAXI VIA TWY C', 'TWY A CLSD. TWY B CLSD TO CODE F',
  'TWY A CLSD. IF REQUIRED TWY C CLSD', 'TWY A CLSD. TWY B AVBL FOR TAXI', 'TWY A CLSD. USE TWY B AND TWY C', 'TWY A CLSD. TWY B CLSD EXC TOW', 'TWY A CLSD. TWY C OPEN AS ALTN ROUTE'
];

test('review 3.1: at an open joining taxiway only a barrier row at its mouth stands', () => {
  for (const text of MOUTH_WORDINGS) {
    for (const [way, read] of Object.entries(ways(text))) {
      for (const o of scene(read()).objects) {
        if (Math.abs(o.z - 200) < 20) continue;
        assert.equal(o.role, 'BARRIER', `${way}: ${text}: ${o.role}`);
        assert.ok(Math.abs(Math.abs(o.x) - 400) < 12 && o.z > 150 && o.z < 195, `${way}: ${text}: ${Math.round(o.x)},${Math.round(o.z)}`);
      }
    }
  }
});

test('review 3.12: the explanation says that only the entrance is closed', () => {
  for (const [text, name] of [['TWY A CLSD. TWY B CLSD EXC TOW', 'B'], ['TWY A CLSD. TWY B REMAINS OPEN', 'B'], ['TWY A CLSD. ACFT SHALL TAXI VIA TWY C', 'C']]) {
    for (const [way, read] of Object.entries(ways(text))) {
      const { items, skipped, objects } = scene(read());
      assert.ok(objects.some((o) => Math.abs(Math.abs(o.x) - 400) < 12 && o.z < 190), `${way}: ${text}: a mouth row`);
      assert.match(items[0].note, new RegExp(`taxiway ${name} itself is not closed.*only its entrance to A is`), `${way}: ${text}`);
      assert.doesNotMatch(items[0].note, new RegExp(`taxiway ${name} left out`), `${way}: ${text}`);
      assert.deepEqual(skipped.map((s) => s.reason), [items[0].note], `${way}: ${text}`);
    }
  }
});

/** A along z=200; side taxiway D leads north from its middle to `extend`, which adds what branches off it. */
function sideTaxiway(extend) {
  const l = layout();
  l.parkings = [];
  l.paths = l.paths.filter((p) => p.type !== 3);
  l.points.push({ x: 0, z: 260 }, { x: 0, z: 700 });
  const taxi = (start, end, name) => ({ type: 1, start, end, name, width: 23 });
  l.paths.push(taxi(6, 7, 'D'), taxi(7, 8, 'D'));
  extend(l, taxi);
  return l;
}

const CASES = {
  'a taxiway branches off': (l, taxi) => { l.points.push({ x: 600, z: 260 }); l.paths.push(taxi(7, 9, 'E')); },
  'a branch of the same name': (l, taxi) => { l.points.push({ x: 600, z: 260 }); l.paths.push(taxi(7, 9, 'D')); },
  'a runway link branches off': (l, taxi) => { l.points.push({ x: 200, z: 0 }); l.paths.push(taxi(7, 9, '')); },
  'a stand approach branches off': (l) => { l.parkings.push({ name: 1, suffix: 0, number: 20, x: 90, z: 260, headingDeg: 90, radius: 18 }); l.paths.push({ type: 3, start: 7, end: 0, name: '', width: 30 }); },
  'a stand approach starts where it meets A': (l) => { l.parkings.push({ name: 1, suffix: 0, number: 20, x: 90, z: 290, headingDeg: 90, radius: 18 }); l.paths.push({ type: 3, start: 6, end: 0, name: '', width: 30 }); },
  'D crosses A': (l, taxi) => { l.points.push({ x: 0, z: 0 }); l.paths.push(taxi(9, 6, 'D')); },
  'D crosses A and E starts at the crossing': (l, taxi) => { l.points.push({ x: 0, z: 0 }, { x: 600, z: 500 }); l.paths.push(taxi(9, 6, 'D'), taxi(6, 10, 'E')); }
};

test('review 3.1: a mouth row never stands across a through route, junction, runway link or stand approach', () => {
  const closure = { id: 'A1/26', kind: 'TAXIWAY_CLOSED', text: 'TWY A BTN B AND C CLSD', timing: 'ACTIVE' };
  for (const [label, extend] of Object.entries(CASES)) {
    const map = sideTaxiway(extend);
    const { objects } = scene({ highlights: [closure] }, map);
    for (const o of objects) {
      if (Math.abs(o.z - 200) < 14) continue;
      // Only on the stretch of D between A and the first junction, and clear of that junction.
      assert.ok(Math.abs(o.x) < 12 && o.z > 210 && o.z < 250, `${label}: ${o.role} at ${Math.round(o.x)},${Math.round(o.z)}`);
    }
    if (/^D crosses|starts where/.test(label)) assert.deepEqual(objects.filter((o) => o.z > 215 && Math.abs(o.x) < 12), [], label);
  }
});

// ---------- 2: nothing between the fields is ignored ----------

test('review 3.2: a schedule line without its D) label leaves the hours to the pilot', () => {
  const lines = ['DLY 2100-0500', '2200-0400', 'MON WED FRI 1800-2300', 'EXC 25 DEC', 'DEC 26 0900-1300', 'SAT SUN 1100-1400'];
  judge(lines.flatMap((line) => {
    const text = `A3210/26 NOTAMN\nA) KJFK B) ${B} C) ${C}\n${line}\nE) TWY C CLSD`;
    return [[`simbrief ${line}`, () => simbrief({ notam_id: 'A3210/26', notam_text: text }), '']];
  }));
});

// ---------- 3: lines with "PILOT" are not page text ----------

test('review 3.3: an instruction to pilots stays with the notice and keeps it from being placed', () => {
  const lines = ['PILOT MAY TAXI WITH ATC APPROVAL', 'PILOT MAY USE WITH ATC APPROVAL', 'PILOT TO CONTACT GND FOR ACCESS', 'PILOT DISCRETION', 'OFP SAYS ASK ATC', 'CAPT MAY CONTINUE'];
  judge(lines.flatMap((line) => [
    [`simbrief ${line}`, () => simbrief({ notam_id: 'A1/26', notam_text: `TWY A CLSD\n${line}` }), ''],
  ]));
});

// ---------- 4: another airport ----------

test('review 3.4: an airport that is not exactly the chosen one places nothing', () => {
  const fields = ['BOS', 'BOS/US', 'K BOS', 'KBOS', 'KJFK KBOS', 'KJFK/BOS', '', 'KJF'];
  judge([
    ...fields.flatMap((a) => {
      const text = `A1234/26 NOTAMN A) ${a} B) ${B} C) ${C} E) TWY A CLSD`;
      return [[`simbrief A) ${a}`, () => simbrief({ notam_id: 'A1234/26', notam_text: text }), '']];
    }),
    ...['OFP DEST KBOS', 'PILOT: J SMITH DEST KBOS', 'DEP KBOS', 'DEST KBOS', 'FLIGHT PLAN KBOS'].flatMap((heading) => {
      const text = `${heading}\nTWY A CLSD FOR REPAIRS ${PERIOD}`;
      return [[`simbrief ${heading}`, () => simbrief({ notam_id: 'A1/26', notam_text: text }), '']];
    })
  ]);
});

// ---------- 5: cancellations ----------

const first = `!JFK 12/411 JFK TWY A CLSD ${PERIOD}`;
const cancelling = (words) => `!JFK 12/412 JFK ${words} TWY A CLSD ${PERIOD}`;
const CANCELLATIONS = [
  'CNL 12/411', 'CNL JFK 12/411', 'CNL !JFK 12/411', 'CANCEL 12/411', 'CNL NOTAM JFK 12/411', '12/411 CANCELED', 'CANCELS !JFK 12/411', 'CANCELLED NOTAM 12/411', 'REPLACES JFK 12/411', 'JFK 12/411 CANCELLED',
  'NOTAM 12/411 HAS BEEN CANCELED', '12/411 REPLACED', 'CANCEL NOTAM NR 12/411', 'CNL: 12/411',
  // Further wordings of my own.
  'CNL JFK NOTAM 12/411', 'CANCELLING 12/411', '12/411 IS CANCELLED', 'CNL 12/411 AND 12/400', 'CNL 12/400, 12/411', 'CANCELLATION OF 12/411', '12/411 WITHDRAWN', 'WITHDRAWN 12/411',
  '12/411 IS NO LONGER VALID', 'DISREGARD 12/411', '12/411 REVOKED', 'RESCIND 12/411', 'CNL #12/411', '12/411 HAS BEEN REPLACED BY 12/415', 'NOTAM 12/411 CNL', 'CNL ZNY 12/411', 'SUPERSEDES 12/411', '12/411 SUPERSEDED', 'CANX 12/411', 'JFK 12/411 CNLD'
];

test('review 3.5: every way of naming the cancelled notice counts', () => {
  judge(CANCELLATIONS.flatMap((words) => [
    [`simbrief ${words}`, () => simbrief({ notam_id: '12/411', notam_text: first }, { notam_id: '12/412', notam_text: cancelling(words) }), '']
  ]));
});

test('review 3.5: a cancellation whose target cannot be found holds the notices of the same surface', () => {
  const other = `!JFK 12/400 JFK TWY B CLSD ${PERIOD}`;
  for (const words of ['CNL 12/999 TWY A CLSD', 'CNL TWY A CLSD', 'TWY A CLOSURE CANCELLED', 'CANCEL PREVIOUS TWY A']) {
    const second = `!JFK 12/412 JFK ${words} ${PERIOD}`;
    judge([
      [`simbrief ${words}`, () => simbrief({ notam_id: '12/411', notam_text: first }, { notam_id: '12/400', notam_text: other }, { notam_id: '12/412', notam_text: second }), 'B']
    ]);
  }
});

// ---------- A later notice that reopens ----------

test('a later notice that says a surface is open holds the earlier closure of it', () => {
  const later = ['TWY A REOPENED', 'TWY A OPEN', 'TWY A AVBL', 'TWY A NOW AVAILABLE', 'REOPENING OF TWY A', 'TWY C CLSD, TWY A AVBL AS ALTN ROUTE', 'TWY A RETURNED TO SERVICE', 'TWY A WIP COMPLETED',
    'TWY A CLOSURE LIFTED', 'TWY A BACK IN SERVICE', 'TWY A IS USABLE', 'TWY A NO LONGER CLSD', 'TWY A NOT CLSD', 'TWY A WIP FINISHED', 'TWY A UNRESTRICTED', 'TWY A NORMAL OPS', 'TWY A CLOSURE ENDED', 'TWY A MAY BE USED',
    'ACFT CAN USE TWY A AGAIN', 'OPEN: TWY A', 'TWYS A AND B NOW OPEN', 'TWY A RELEASED', 'TWY A RE-ESTABLISHED', 'TWY A OK FOR USE', 'TWY A SERVICEABLE', 'TWY A BACK IN USE', 'TWY A NOW IN OPERATION', 'ALL TWYS OPEN', 'ALL TWY CLOSURES LIFTED', 'ALL PREVIOUS NOTAMS CANCELLED', 'TWY A CLSD NOTAM WITHDRAWN'];
  judge(later.flatMap((words) => {
    const expected = words.startsWith('TWY C') ? 'C' : '';
    return [
      [`simbrief ${words}`, () => simbrief({ notam_id: 'A1/26', notam_text: 'TWY A CLSD' }, { notam_id: 'A2/26', notam_text: words, date_effective: iso('2612240000') }), expected],
    ];
  }));
  judge([
    ['unserviceable is not serviceable', () => simbrief({ notam_id: 'A1/26', notam_text: 'TWY A CLSD' }, { notam_id: 'A2/26', notam_text: 'TWY A LGT UNSERVICEABLE' }), 'A'],
    ['all other ones', () => simbrief({ notam_id: 'A1/26', notam_text: 'TWY A CLSD' }, { notam_id: 'A2/26', notam_text: 'RWY 09/27 CLSD. ALL OTHER TWYS OPEN' }), 'A+RWY'],
    ['another surface', () => simbrief({ notam_id: 'A1/26', notam_text: 'TWY B CLSD' }, { notam_id: 'A2/26', notam_text: 'TWY A OPEN' }), 'B'],
    ['not available is not open', () => simbrief({ notam_id: 'A1/26', notam_text: 'TWY A CLSD' }, { notam_id: 'A2/26', notam_text: 'TWY A NOT AVBL' }), 'A'],
    ['an older notice', () => simbrief({ notam_id: 'A1/26', notam_text: 'TWY A CLSD', date_effective: iso('2612240000') }, { notam_id: 'A2/26', notam_text: 'TWY A OPEN' }), 'A'],
    ['one that has ended', () => simbrief({ notam_id: 'A1/26', notam_text: 'TWY A CLSD' }, { notam_id: 'A2/26', notam_text: 'TWY A OPEN', date_effective: iso('2612230000'), date_expire: iso('2612240000') }), 'A'],
    ['a runway', () => simbrief({ notam_id: 'A1/26', notam_text: 'RWY 09/27 CLSD' }, { notam_id: 'A2/26', notam_text: 'RWY 27 OPEN' }), ''],
    ['a stand', () => simbrief({ notam_id: 'A1/26', notam_text: 'STAND 12 CLSD' }, { notam_id: 'A2/26', notam_text: 'GATE 012 REOPENED' }), '']
  ]);
});

// ---------- 6: one stand under two names ----------

test('review 3.6: stands are compared on the airport map', () => {
  judge(wordings(['STAND 12 CLSD. STAND 012 AVBL', 'GATE 012 CLSD. GATE 12 REMAINS OPEN', 'STAND 012 CLSD. STAND 12 OPEN FOR TAXI'], ''));
  const lettered = () => { const l = layout(); l.parkings[0].name = 12; return l; };
  judge(wordings(['STAND 12 CLSD. STAND A12 OPEN', 'STAND A12 CLSD. STAND 12 AVAILABLE', 'STAND 12 CLSD. IF REQUIRED STAND A12 CLSD'], '', lettered));
  judge(wordings(['STAND 12 CLSD', 'STAND A12 CLSD'], 'S12', lettered));
  judge(wordings(['STAND 12 CLSD. STAND 14 OPEN'], 'S12'));
});

// ---------- 7: a crossing at the end of the closure ----------

/** Taxiway D crosses A and shares 100 m of it from x=0; B leaves A where that stretch begins. */
function boundaryCrossing() {
  const l = layout();
  l.parkings = [];
  l.paths.pop();
  l.points[6] = { x: 0, z: 200 };
  l.points.push({ x: 0, z: 0 }, { x: 100, z: 200 }, { x: 100, z: 400 });
  l.paths[2].start = 8;
  l.paths.push({ type: 1, start: 6, end: 8, name: 'A', width: 23 }, { type: 1, start: 6, end: 7, name: 'D', width: 23 }, { type: 1, start: 8, end: 9, name: 'D', width: 23 });
  l.paths[4].start = 6;
  l.points[4].z = 400;
  return l;
}

test('review 3.7: the stretch a crossing shares with the closure stays open also at the end of it', () => {
  for (const text of ['TWY A BTN B AND C CLSD DUE WIP. TWY D REMAINS OPEN', 'TWY A BTN B AND C CLSD DUE WIP', 'TWY A BTN C AND B CLSD']) {
    for (const [way, read] of Object.entries(ways(text))) {
      const { objects } = scene(read(), boundaryCrossing());
      assert.ok(objects.length > 0, `${way}: ${text}: the rest is marked`);
      for (const o of objects) assert.ok(!(o.x > -14 && o.x < 114 && Math.abs(o.z - 200) < 14), `${way}: ${text}: ${o.role} at ${Math.round(o.x)},${Math.round(o.z)}`);
    }
  }
});

// ---------- 8: cranes and works with a position ----------

const PSN = '250010.725N 1210000E'; // the middle of stand 12
const noApproach = () => { const l = layout(); l.paths.pop(); return l; };

test('review 3.8: only a crane or works that are there now are placed, never on an open stand', () => {
  judge(wordings([
    `CRANE REMOVED AT ${PSN}. STAND 12 OPEN`, `WIP COMPLETED AT ${PSN}. STAND 12 REOPENED`, `CRANE NOT ERECTED AT ${PSN}. STAND 12 AVBL`,
    `CRANE AT PSN ${PSN}`, `WIP AT PSN ${PSN}`
  ], '', noApproach));
  const lat = toLatLon(ORIGIN, { x: 0, z: 700 }).lat;
  assert.ok(lat > 25);
  const grass = '250023N 1210000E'; // about 700 m north of the reference point
  const bad = [
    `CRANE REMOVED AT PSN ${grass}`, `CRANE AT PSN ${grass} REMOVED`, `CRANE NOT ERECTED AT PSN ${grass}`, `WIP COMPLETED AT PSN ${grass}`, `CRANE WILL BE ERECTED AT PSN ${grass}`, `CRANE AT PSN ${grass}. CRANE DISMANTLED`,
    `CRANE AT PSN ${grass}. CRANE NO LONGER PRESENT`, `CRANE AT PSN ${grass} CANCELLED`, `CRANE AT PSN ${grass}. DISMANTLING COMPLETE`, `CRANE AT PSN ${grass} UNTIL 2000`, `CRANE AT PSN ${grass} WEEKDAYS`,
    `CRANE AT PSN ${grass} IF REQUIRED`, `CRANE ERECTION PLANNED PSN ${grass}`, `CRANE TO BE ERECTED PSN ${grass}`, `CRANE AT PSN ${grass} LOWERED`, `CRANE AT PSN ${grass}. STOWED AT NIGHT`, `CRANE AT PSN ${grass}, REMOVED`,
    `NO CRANE AT PSN ${grass}`, `CRANE AT PSN ${grass} MAY BE PRESENT`, `CRANE WITHDRAWN PSN ${grass}`, `PLANNED CRANE AT PSN ${grass}`, `WORKS SUSPENDED AT PSN ${grass}`, `CRANE AT PSN ${grass} NOT IN USE`
  ];
  const good = [
    `CRANE AT PSN ${grass}`, `CRANE ERECTED PSN ${grass}, 138FT AMSL. MARKED AND LGTD`, `MOBILE CRANE OPERATING AT PSN ${grass} HGT 45M AGL`, `OBST CRANE (ASN 2026-AEA-1-NRA) ${grass.replace(' ', '')} (0.4NM N JFK) 215FT (202FT AGL) FLAGGED AND LGTD`,
    `WIP AT PSN ${grass}`, `WORK IN PROGRESS AT PSN ${grass}. MEN AND EQPT`
  ];
  const count = (read) => scene(read()).objects.length;
  for (const text of bad) for (const [way, read] of Object.entries(ways(text))) assert.equal(count(read), 0, `${way}: ${text}`);
  for (const text of good) for (const [way, read] of Object.entries(ways(text))) assert.ok(count(read) > 0, `${way}: ${text}`);
});

// ---------- 9: another stand's approach ----------

test('review 3.9: a closed stand does not put anything on the approach of another', () => {
  const map = () => {
    const l = layout();
    l.parkings.push({ ...l.parkings[0], number: 13, z: 380 });
    l.points.push({ x: 0, z: 250 });
    l.paths.push({ type: 3, start: 7, end: 1, name: '', width: 23 });
    return l;
  };
  judge(wordings(['STAND 12 CLOSED. STAND 13 REMAINS OPEN', 'STAND 12 CLSD'], '', map));
  const clear = () => {
    const l = layout();
    l.parkings.push({ ...l.parkings[0], number: 13, x: 80 });
    l.points.push({ x: 80, z: 200 });
    l.paths.push({ type: 3, start: 7, end: 1, name: '', width: 23 });
    return l;
  };
  judge(wordings(['STAND 12 CLOSED. STAND 13 REMAINS OPEN'], 'S12', clear));
});

// ---------- 10: long input ----------

test('review 3.10: 300,000 characters of repeated lines are read in under a second each way', () => {
  const patterns = [
    `${PERIOD}\n`, 'DLY 2200-0500\n', 'EXC FRI\n', 'TWY A CLSD\n', 'A0001/26 NOTAMN\n', `TWY A CLSD ${PERIOD}\n`, `!JFK 12/123 JFK TWY A CLSD ${PERIOD}\n`, 'CNL ', 'CANCEL 12/411 ', '12/411 CANCELED\n',
    'CNL JFK ', 'A) KJFK\n', 'B) ', 'X\n\n', 'TWY A,\n\n', 'KBOS\n', 'TWY A OPEN ', 'TWY A CLSD. ', 'PILOT: X\n', `${PERIOD}\nEXC\n`, `${PERIOD}\n\n`, 'OPEN\n', 'AB ', 'CRANE AT PSN 512833N 0002826W. ',
    'ALL TWY ', 'ALL TWYS OPEN\n', 'WITHDRAWN ', '12/411 IS NO LONGER ', 'TWY A NO LONGER CLSD\n', '12/1 CNL ', 'CNL 12/1 ', '12/1 CNL ZNY '
  ];
  const slow = [];
  for (const pattern of patterns) {
    const text = pattern.repeat(Math.ceil(300000 / pattern.length));
    for (const [way, read] of [['simbrief', () => simbrief({ notam_id: 'A1/26', notam_text: text })]]) {
      const start = Date.now();
      buildNotamScene({ ...read(), ...ORIGIN }, layout());
      const took = Date.now() - start;
      if (took >= 1000) slow.push(`${way} ${JSON.stringify(pattern)}: ${took} ms`);
    }
  }
  assert.deepEqual(slow, []);
});

// ---------- 11: a restriction is not a closure ----------

test('review 3.11: a recognised restriction is listed as restricted, never as closed', () => {
  for (const text of ['TWY B CLSD EXC TOW', 'TWY C CLSD EXC CROSSING', 'RWY 09/27 CLSD EXC TAXI', 'RWY 09/27 CLSD EXC XNG', 'STAND 12 CLSD EXC TOW', 'TWY B CLSD EXC TOW. EXPECT DELAYS',
    'TWY B CLSD EXC TOW, PPR', 'IF REQUIRED TWY B CLSD', 'TWY B CLSD ONLY', 'TWY B CLSD TO CODE F']) {
    for (const [way, read] of Object.entries(ways(text))) {
      assert.deepEqual(read().highlights.map((n) => n.kind), ['RESTRICTED'], `${way}: ${text}`);
      assert.equal(placesOf(read()), '', `${way}: ${text}`);
    }
  }
});

// ---------- 8 of the decision: the last line of defence, on airports of any shape ----------

const SIZE = { BARRIER: 2.5, LIGHT_TOWER: 2, EXCAVATOR: 5, WORKS_VEHICLE: 4, VEHICLE: 4, CRANE: 5, MATERIALS: 5, CREW: 1.5 };

function seeded(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const lineDistance = (p, a, b) => {
  const dx = b.x - a.x;
  const dz = b.z - a.z;
  const t = dx || dz ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.z - a.z) * dz) / (dx * dx + dz * dz))) : 0;
  return Math.hypot(p.x - a.x - t * dx, p.z - a.z - t * dz);
};
const cross = (p, q, a, b) => {
  const side = (u, v, w) => (v.x - u.x) * (w.z - u.z) - (v.z - u.z) * (w.x - u.x);
  return side(p, q, a) * side(p, q, b) <= 0 && side(a, b, p) * side(a, b, q) <= 0;
};

/** A jittered grid of taxiways beside a runway, with stands on lead-ins and names given at random. */
function randomAirport(random) {
  const columns = 3 + Math.floor(random() * 4);
  const rows = 2 + Math.floor(random() * 2);
  const gap = 90 + random() * 200;
  const points = [];
  for (let r = 0; r < rows; r += 1) for (let c = 0; c < columns; c += 1) points.push({ x: (c - columns / 2) * gap + (random() - 0.5) * 30, z: 150 + r * gap + (random() - 0.5) * 30 });
  const paths = [];
  const names = ['A', 'B', 'C', 'D', 'E', 'F', ''];
  const pick = (list) => list[Math.floor(random() * list.length)];
  const width = 15 + Math.floor(random() * 3) * 8;
  const taxi = (start, end, name) => paths.push({ type: 1, start, end, name, width });
  for (let r = 0; r < rows; r += 1) {
    const name = names[r];
    for (let c = 1; c < columns; c += 1) if (random() < 0.9) taxi(r * columns + c - 1, r * columns + c, random() < 0.85 ? name : pick(names));
  }
  for (let c = 0; c < columns; c += 1) {
    const name = names[3 + (c % 3)];
    for (let r = 1; r < rows; r += 1) if (random() < 0.6) taxi((r - 1) * columns + c, r * columns + c, random() < 0.85 ? name : '');
    if (random() < 0.5) {
      points.push({ x: points[c].x + (random() - 0.5) * 60, z: 0 });
      taxi(c, points.length - 1, name);
    }
  }
  const parkings = [];
  const stands = Math.floor(random() * 6);
  for (let i = 0; i < stands; i += 1) {
    const from = Math.floor(random() * rows * columns);
    const radius = 12 + random() * 25;
    parkings.push({ name: 1, suffix: 0, number: 10 + i, x: points[from].x + (random() - 0.5) * 140, z: points[from].z + (random() < 0.5 ? -1 : 1) * (30 + random() * 90), headingDeg: random() * 360, radius });
    paths.push({ type: 3, start: from, end: i, name: '', width: 30 });
  }
  const runways = [{ ...ORIGIN, headingDeg: 90, lengthM: 2600, widthM: 45, primary: '09', secondary: '27' }];
  return { icao: 'TEST', ...ORIGIN, points, parkings, paths, runways };
}

/** What stands where it must not, judged from the map and the surfaces the notice closes. */
function trespass(map, objects, closed) {
  const segments = map.paths.map((p) => ({ ...p, a: map.points[p.start], b: p.type === PATH.PARKING ? map.parkings[p.end] : map.points[p.end] }));
  const standClosed = (i) => closed.stands.includes(map.parkings[i].number);
  const open = segments.filter((s) => !(s.type === PATH.PARKING ? standClosed(s.end) : closed.taxiways.includes(s.name)));
  const bars = objects.filter((o) => o.role === 'BARRIER').map((o) => {
    const rad = (o.heading * Math.PI) / 180;
    // Half a barrier and the 2 m past its end that no aircraft gets through.
    return [{ x: o.x - Math.sin(rad) * 4.5, z: o.z - Math.cos(rad) * 4.5 }, { x: o.x + Math.sin(rad) * 4.5, z: o.z + Math.cos(rad) * 4.5 }];
  });
  const cut = new Set(open.filter((s) => s.type !== PATH.PARKING && bars.some(([p, q]) => cross(p, q, s.a, s.b))));
  const seeds = segments.filter((s) => s.type !== PATH.PARKING && closed.taxiways.includes(s.name)).flatMap((s) => [s.start, s.end]);
  const exit = (id) => Math.abs(map.points[id].z) < 30 || open.some((s) => s.type === PATH.PARKING && s.start === id)
    || seeds.every((n) => Math.hypot(map.points[n].x - map.points[id].x, map.points[n].z - map.points[id].z) > 150);
  /** Whether only closed pavement and dead ends are reached from this node. */
  const behind = (from) => {
    const seen = new Set([from]);
    for (const id of seen) {
      if (exit(id)) return false;
      for (const s of open) {
        if (s.type === PATH.PARKING || cut.has(s)) continue;
        if (s.start === id) seen.add(s.end);
        if (s.end === id) seen.add(s.start);
      }
    }
    return seeds.some((n) => seen.has(n)) && [...cut].some((s) => seen.has(s.start) || seen.has(s.end));
  };
  /** From each open end of a cut lane to the barrier nearest to it. */
  const openPart = (s) => [[s.start, s.a, s.b], [s.end, s.b, s.a]].filter(([id]) => !behind(id)).map(([, end, other]) => {
    let near = 1;
    for (const [p, q] of bars) {
      for (let share = 0; share < near; share += 0.002) {
        const at = (v) => ({ x: end.x + (other.x - end.x) * v, z: end.z + (other.z - end.z) * v });
        if (cross(p, q, at(share), at(share + 0.002))) near = share;
      }
    }
    return [end, { x: end.x + (other.x - end.x) * near, z: end.z + (other.z - end.z) * near }];
  });
  const wrong = [];
  for (const o of objects) {
    const r = SIZE[o.role];
    const say = (what) => wrong.push(`${o.role} at ${Math.round(o.x)},${Math.round(o.z)} on ${what}`);
    if (!closed.runway && Math.abs(o.z) < 22.5 + r - 0.1 && Math.abs(o.x) < 1300) say('the runway');
    map.parkings.forEach((p, i) => { if (!standClosed(i) && Math.hypot(o.x - p.x, o.z - p.z) < p.radius + r - 0.1) say(`stand ${p.number}`); });
    for (const s of open) {
      if (lineDistance(o, s.a, s.b) >= r + (s.type === PATH.PARKING ? 5 : s.width / 2) - 0.1) continue;
      if (s.type === PATH.PARKING) say(`the approach of stand ${map.parkings[s.end].number}`);
      // Of a lane with a barrier across it, only the part on the closed side of the barrier may be used.
      else if (cut.has(s) ? !((behind(s.start) || behind(s.end)) && (o.role === 'BARRIER' || openPart(s).every(([a, b]) => lineDistance(o, a, b) >= r + s.width / 2 - 0.1))) : !(behind(s.start) && behind(s.end))) say(`taxiway ${s.name || '?'} (${Math.round(s.a.x)},${Math.round(s.a.z)} to ${Math.round(s.b.x)},${Math.round(s.b.z)})`);
    }
  }
  return wrong;
}

test('random airports: nothing is ever placed on pavement the notice does not close', () => {
  const random = seeded(2612253);
  const pick = (list) => list[Math.floor(random() * list.length)];
  const wrong = [];
  let placed = 0;
  let scenes = 0;
  const dms = (v, w) => { const s = Math.round(v * 3600); return `${String(Math.floor(s / 3600)).padStart(w, '0')}${String(Math.floor(s / 60) % 60).padStart(2, '0')}${String(s % 60).padStart(2, '0')}`; };
  for (let round = 0; round < 1500; round += 1) {
    const map = randomAirport(random);
    const names = [...new Set(map.paths.filter((p) => p.name).map((p) => p.name))];
    if (!names.length) continue;
    const closed = { taxiways: [], stands: [], runway: false };
    let text;
    let kind = 'TAXIWAY_CLOSED';
    const one = pick(names);
    const what = Math.floor(random() * 6);
    if (what === 0) { closed.taxiways = [one]; text = `TWY ${one} CLSD${pick(['', ' DUE WIP'])}`; }
    else if (what === 1) {
      const others = names.filter((n) => n !== one);
      if (others.length < 2) continue;
      closed.taxiways = [one];
      text = `TWY ${one} BTN ${others[0]} AND ${others[1]} CLSD${pick(['', ' DUE WIP'])}`;
    } else if (what === 2) {
      closed.taxiways = [...new Set([one, pick(names)])];
      text = `TWY ${closed.taxiways.join(' AND ')} CLSD DUE WIP`;
    } else if (what === 3) {
      if (!map.parkings.length) continue;
      const stand = pick(map.parkings);
      closed.stands = [stand.number];
      kind = 'STAND_CLOSED';
      text = `STAND ${stand.number} CLSD${pick(['', ' DUE WIP'])}`;
    } else if (what === 4) {
      closed.runway = true;
      kind = 'RUNWAY_CLOSED';
      text = 'RWY 09/27 CLSD DUE WIP';
    } else {
      const spot = map.parkings.length && random() < 0.5 ? pick(map.parkings) : { x: (random() - 0.5) * 900, z: random() * 600 - 50 };
      const at = toLatLon(ORIGIN, spot);
      kind = pick(['OBSTACLE', 'WORKS']);
      text = `${kind === 'OBSTACLE' ? 'CRANE' : 'WIP'} AT PSN ${dms(at.lat, 2)}N ${dms(at.lon, 3)}E`;
    }
    const { objects } = scene({ highlights: [{ id: 'A1/26', kind, text, timing: 'ACTIVE' }] }, map);
    scenes += 1;
    placed += objects.length;
    for (const line of trespass(map, objects, closed)) wrong.push(`round ${round} ${text}: ${line}`);
  }
  assert.deepEqual(wrong.slice(0, 20), [], `${wrong.length} wrong`);
  assert.ok(scenes > 1000 && placed > 3000, `${scenes} scenes, ${placed} objects`);
});
