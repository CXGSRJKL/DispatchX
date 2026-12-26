/**
 * What is really placed for a wording. Every row goes through a SimBrief flight plan and is judged on the objects buildNotamScene() puts in the
 * sim, not on the classification. THE RULE: never an object on pavement that is really open.
 *
 * A row is [notice text, expected places, options]. Expected: '' nothing; 'A' all of taxiway A;
 * 'A(B-C)' only its section between B and C; 'B' and 'C' the two links to the runway; 'RWY' the runway;
 * 'S12' stand 12; joined with '+'.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { buildNotamBriefing } from '../engine/notams.js';
import { buildNotamScene } from '../engine/notam-scene.js';
import { toLocal } from '../engine/airport-network.js';

const AT = '2026-12-25T12:00:00Z'; // a Friday
const B = '2612210200';
const C = '2612280200';
const ORIGIN = { lat: 25, lon: 121 };

/**
 * Metres: runway 09/27 along z=0 from x=-1500 to 1500, taxiway A parallel at z=200, B and C joining A to
 * the runway at x=-400 and x=400, and stand 12 at (0, 330) with its lead-in.
 */
function layout() {
  const points = [
    { x: -1500, z: 200 }, { x: -400, z: 200 }, { x: 400, z: 200 }, { x: 1500, z: 200 },
    { x: -400, z: 0 }, { x: 400, z: 0 }, { x: 0, z: 200 }
  ];
  const taxi = (start, end, name) => ({ type: 1, start, end, name, width: 23 });
  return {
    icao: 'TEST', ...ORIGIN, points,
    runways: [{ ...ORIGIN, headingDeg: 90, lengthM: 3000, widthM: 45, primary: '09', secondary: '27' }],
    parkings: [{ name: 1, suffix: 0, number: 12, x: 0, z: 330, headingDeg: 0, radius: 20 }],
    paths: [taxi(0, 1, 'A'), taxi(1, 6, 'A'), taxi(6, 2, 'A'), taxi(2, 3, 'A'), taxi(1, 4, 'B'), taxi(2, 5, 'C'), { type: 3, start: 6, end: 0, name: '', width: 30 }]
  };
}

/** Which surfaces the placed objects stand on. */
function placesOf(airport) {
  const objects = buildNotamScene({ ...airport, lat: ORIGIN.lat, lon: ORIGIN.lon }, layout(), { limit: 400 })
    .items.flatMap((item) => item.objects).map((o) => toLocal(ORIGIN, o.lat, o.lon));
  const a = objects.filter((o) => Math.abs(o.z - 200) < 20);
  const found = new Set();
  if (a.length) found.add(a.some((o) => Math.abs(o.x) > 1000) ? 'A' : 'A(B-C)');
  for (const o of objects) {
    if (Math.abs(o.z - 200) < 20) continue;
    if (Math.abs(o.x + 400) < 20 && o.z > 20 && o.z < 185) found.add('B');
    else if (Math.abs(o.x - 400) < 20 && o.z > 20 && o.z < 185) found.add('C');
    else if (Math.abs(o.z) < 20) found.add('RWY');
    else if (Math.abs(o.x) < 20 && Math.abs(o.z - 330) < 20) found.add('S12');
    else found.add(`STRAY(${Math.round(o.x)},${Math.round(o.z)})`);
  }
  return [...found].sort().join('+');
}

const iso = (stamp) => stamp && `20${stamp.slice(0, 2)}-${stamp.slice(2, 4)}-${stamp.slice(4, 6)}T${stamp.slice(6, 8)}:${stamp.slice(8, 10)}:00Z`;

/** How a notice reaches the bridge: one airport entry. */
function ways(text, { at = AT, from = B, to = C, schedule = '', estimated = false } = {}) {
  const simbrief = () => buildNotamBriefing({
    origin: { icao_code: 'KJFK', notam: [{ notam_id: 'A0001/26', notam_text: text, notam_schedule: schedule, date_effective: iso(from), date_expire: iso(to), date_expire_is_estimated: estimated }] },
    times: { est_out: at }
  })[0];
  return { simbrief };
}

function check(rows) {
  const wrong = [];
  for (const [text, expected, options] of rows) {
    for (const [way, read] of Object.entries(ways(text, options))) {
      const placed = placesOf(read());
      if (placed !== expected) wrong.push(`${way}: ${JSON.stringify(text)} expected "${expected}", placed "${placed}"`);
    }
  }
  assert.deepEqual(wrong, []);
}

// ---------- The twelve findings of the review ----------

test('finding 1: part of a runway or taxiway does not close all of it', () => check([
  ['FIRST 500M OF RWY 09 CLSD', ''],
  ['RWY 09/27 CLSD FOR FIRST 500M', ''],
  ['TWY A CLSD, EAST OF TWY B', ''],
  ['TWY A CLSD, EXCEPT EAST OF TWY B', '']
]));

test('finding 2: exceptions and limits are not complete closures', () => check([
  ['RWY 09/27 CLSD EXCEPT FOR DEPARTURES', ''],
  ['RWY 09/27 CLSD EXC TAXIING', ''],
  ['RWY 09/27 CLSD FOR LDG', ''],
  ['TWY A CLSD FOR ACFT WITH WINGSPAN ABOVE 36M', ''],
  ['TWY A CLSD TO ALL ACFT WITH WINGSPAN ABOVE 36M', ''],
  ['TWY A BTN B AND C CLSD EXC ACFT UNDER 36M WINGSPAN', ''],
  ['TWY A CLSD DUE WIP, AVBL FOR TAXI', '']
]));

test('finding 3: a closure elsewhere in the notice does not override a restriction', () => check([
  ['TWY A BTN B AND C CLSD TO ACFT WITH WINGSPAN ABOVE 36M', ''],
  ['TWY A BTN B AND C CLSD TO ACFT WITH WINGSPAN ABOVE 36M. TWY B CLSD', 'B'],
  ['TWY A BTN B AND C EDGE LGTS U/S, TWY B CLSD', 'B']
]));

test('finding 4: conditions and alternatives get no barriers', () => check([
  ['TWY A CLSD, WHEN RWY 09 IN USE, USE TWY B', ''],
  ['TWY A BTN B AND C CLSD ONLY WHEN RWY 09 IN USE', ''],
  ['TWY A OR TWY B CLSD', '']
]));

test('finding 5: overnight hours and exclusions are not ignored', () => {
  check([
    ['TWY A CLSD DUE WIP 2200-0500Z', ''],
    ['TWY A CLSD DUE WIP 2200Z-0500Z', ''],
    ['TWY A CLSD DUE WIP 2200-0500Z', 'A', { at: '2026-12-25T23:00:00Z' }],
    ['TWY A CLSD DUE WIP 2200Z-0500Z', 'A', { at: '2026-12-25T23:00:00Z' }],
    ['TWY A CLSD DUE WIP EXC FRI', '', { schedule: 'DLY 1000-1400' }],
    ['TWY A CLSD DUE WIP', 'A', { schedule: 'DLY 1000-1400' }]
  ]);
});

test('finding 6: the hour around the flight highlights, it does not place', () => {
  check([
    ['TWY A CLSD', '', { from: '2612251245' }],
    ['TWY A CLSD', '', { to: '2612251130', estimated: true }],
    ['TWY A CLSD DUE WIP DLY 2200-0500', '', { at: '2026-12-25T05:45:00Z' }],
    ['TWY A CLSD DUE WIP DLY 2200-0500', 'A', { at: '2026-12-25T04:00:00Z' }],
    ['TWY A CLSD', 'A', { from: '2612251200' }]
  ]);
  const [soon] = ways('TWY A CLSD', { from: '2612251245' }).simbrief().highlights;
  assert.equal(soon.timing, 'ACTIVE', 'still highlighted in the list');
});

test('finding 8: cancelled and replaced notices do not stay closures', () => {
  const simbrief = (successor) => buildNotamBriefing({
    origin: {
      icao_code: 'KJFK',
      notam: [
        { notam_id: 'A0001/26', notam_nrc: 'NOTAMN', notam_text: 'TWY A CLSD' },
        { notam_id: 'A0002/26', ...successor }
      ].map((n) => ({ date_effective: iso(B), date_expire: iso(C), ...n }))
    },
    times: { est_out: AT }
  })[0];
  const raw = (nrc, e) => ({ notam_nrc: nrc, notam_raw: `A0002/26 ${nrc} A0001/26 A) KJFK B) ${B} C) ${C} E) ${e}`, notam_text: e });
  assert.equal(placesOf(simbrief(raw('NOTAMC', 'TWY A OPEN'))), '');
  assert.equal(placesOf(simbrief(raw('NOTAMR', 'TWY B CLSD'))), 'B');
  assert.equal(placesOf(simbrief({ ...raw('NOTAMR', 'TWY B CLSD'), date_effective: iso('2701010000') })), 'A', 'not replaced yet');

});

/** The test airport with taxiway A crossed at (55, 200) by one through route: D to the south, E to the north. */
function renamedCrossing(north = 'E') {
  const l = layout();
  l.parkings = [];
  l.paths = l.paths.filter((p) => p.type !== 3);
  l.points[6] = { x: 55, z: 200 };
  l.points.push({ x: 55, z: 0 }, { x: 55, z: 400 });
  l.paths.push({ type: 1, start: 7, end: 6, name: 'D', width: 23 }, { type: 1, start: 6, end: 8, name: north, width: 23 });
  return l;
}

test('finding 9: nothing stands on or beside an open crossing, also when its name changes', () => {
  for (const north of ['E', 'D', '']) {
    const closure = { id: 'A1/26', kind: 'TAXIWAY_CLOSED', text: 'TWY A BTN B AND C CLSD DUE WIP', timing: 'ACTIVE' };
    const { items, skipped } = buildNotamScene({ ...ORIGIN, highlights: [closure] }, renamedCrossing(north));
    const objects = items[0].objects.map((o) => ({ ...o, ...toLocal(ORIGIN, o.lat, o.lon) }));
    for (const o of objects) assert.ok(Math.abs(o.x - 55) > 14, `${north}: ${o.role} at ${Math.round(o.x)},${Math.round(o.z)}`);
    assert.ok(objects.some((o) => o.role === 'BARRIER'), 'the closed taxiway is still marked');
    assert.match(skipped.map((s) => s.reason).join(), /left open|no safe spot/, north);
  }
});

test('finding 10: daily hours at the end of a SimBrief closure do not stop it being placed', () => {
  check([['TWY A CLSD DLY 2200-0500', 'A', { at: '2026-12-25T01:00:00Z' }]]);
});

test('finding 11: two stated closures are both placed', () => check([
  ['TWY A CLSD AND TWY B CLSD', 'A+B'],
  ['TWY A CLSD AND TWY B CLSD DUE WIP', 'A+B']
]));

test('finding 12: closures during works are placed', () => check([
  ['TWY A CLSD DURING WIP', 'A'],
  ['RWY 09/27 CLSD DURING MAINT', 'RWY']
]));

// ---------- Further wordings, with the expected result decided before they were run ----------

const TAXIWAYS = [
  // Plain closures, ICAO and domestic habits.
  ['TWY A CLSD', 'A'],
  ['TWY A CLOSED', 'A'],
  ['TAXIWAY A CLOSED', 'A'],
  ['TAXIWAY A IS CLOSED', 'A'],
  ['TWY A WILL BE CLSD', 'A'],
  ['TWY A CLSD.', 'A'],
  ['twy a clsd', 'A'],
  ['TWY  A   CLSD', 'A'],
  ['TWY A\nCLSD', 'A'],
  ['TWY A CLSD DUE WIP.', 'A'],
  ['TWY A CLSD DUE TO WIP', 'A'],
  ['TWY A CLSD DUE MAINT', 'A'],
  ['TWY A CLSD DUE MAINTENANCE', 'A'],
  ['TWY A CLSD DUE TO MAINTENANCE WORKS', 'A'],
  ['TWY A CLSD DUE CONSTRUCTION', 'A'],
  ['TWY A CLSD DUE RESURFACING', 'A'],
  ['TWY A CLSD DUE PAVEMENT REPAIRS', 'A'],
  ['TWY A CLSD DUE TO WORK IN PROGRESS', 'A'],
  ['TWY A CLSD WIP', 'A'],
  ['TWY A CLSD FOR MAINT', 'A'],
  ['TWY A CLSD FOR ACFT PRKG', 'A'],
  ['TWY A CLSD H24', 'A'],
  ['TWY A CLSD TO ALL TFC', 'A'],
  ['TWY A CLSD TO ALL ACFT', 'A'],
  ['TWY A CLSD TEMPO', 'A'],
  ['TWY A TEMPORARILY CLOSED', 'A'],
  ['TWY A CLSD UFN', 'A'],
  ['TWY A CLSD TIL FURTHER NOTICE', 'A'],
  ['TWY A CLSD. MEN AND EQPT', 'A'],
  ['TWY A CLSD DUE WIP. MARKED AND LGTD', 'A'],
  ['TWY A CLSD DUE WIP, MARKED AND LGTD.', 'A'],
  ['TWY A CLSD. CAUTION ADVISED.', 'A'],
  ['TWY A CLSD. EXERCISE CAUTION', 'A'],
  ['TWY A CLSD BARRICADES AND LGTS IN PLACE', 'A'],
  ['TWY A CLSD DUE WIP. SEE AIP SUP 12/26', 'A'],
  ['DUE WIP TWY A CLSD', 'A'],
  ['DUE TO WIP, TWY A CLSD.', 'A'],
  ['DUE WIP: TWY A CLSD', 'A'],
  ['TXL A CLSD DUE WIP', 'A'],
  ['TAXILANE A CLSD', 'A'],
  // Sections.
  ['TWY A BTN B AND C CLSD', 'A(B-C)'],
  ['TWY A CLSD BTN B AND C', 'A(B-C)'],
  ['TWY A BETWEEN TWY B AND TWY C CLOSED', 'A(B-C)'],
  ['TWY A BTN TWY B AND TWY C CLSD DUE WIP.', 'A(B-C)'],
  ['TWY A CLSD BETWEEN TWY B AND TWY C DUE MAINT', 'A(B-C)'],
  ['TWY A FM B TO C CLSD', 'A(B-C)'],
  ['TWY A BTN B (INCLUDED) AND C (EXCLUDED) CLSD', 'A(B-C)'],
  ['PORTION OF TWY A BTN TWY B AND TWY C CLSD', 'A(B-C)'],
  ['TWY A BTN B AND C IS CLSD', 'A(B-C)'],
  // Links, lists and several clauses.
  ['TWY B CLSD', 'B'],
  ['TWY B AND C CLSD', 'B+C'],
  ['TWY B, C CLSD DUE WIP', 'B+C'],
  ['TWYS B AND C CLOSED', 'B+C'],
  ['TWY B AND TWY C CLSD', 'B+C'],
  ['TWY B CLSD. TWY C CLSD.', 'B+C'],
  ['TWY B CLSD, TWY C CLSD', 'B+C'],
  ['TWY B CLSD AND TWY C CLSD DUE WIP', 'B+C'],
  ['TWY B CLSD DUE WIP AND TWY C CLSD DUE MAINT', 'B+C'],
  ['TWY B CLSD\nTWY C CLSD', 'B+C'],
  ['THE FLW TWY CLSD: TWY B, TWY C', 'B+C'],
  ['THE FOLLOWING TWY CLSD DUE WIP: B AND C', 'B+C'],
  ['TWY CLSD: B, C', 'B+C'],
  ['THE FLW TWY CLSD:\n1. TWY B\n2. TWY C', 'B+C'],
  ['THE FLW TWY CLSD DUE WIP:\n- TWY B\n- TWY C', 'B+C'],
  ['THE FLW TWY CLSD: TWY B. TWY C.', 'B+C'],
  // Another route is mentioned.
  ['TWY A CLSD. USE TWY B', 'A'],
  ['TWY A CLSD, USE TWY B AND C', 'A'],
  ['TWY A CLSD. ACFT TO USE TWY B', 'A'],
  ['TWY A CLSD. ALL ACFT SHALL USE TWY B', 'A'],
  ['TWY A CLSD. EXPECT DELAYS', 'A'],
  ['TWY A CLSD. CONTACT GND FOR PUSHBACK', 'A'],
  ['TWY A CLSD. FOLLOW ATC INSTRUCTIONS', 'A'],
  ['TWY A CLSD. TAXI VIA TWY B', 'A'],
  ['TWY A CLSD. ALTN ROUTE VIA TWY B', 'A'],
  ['TWY A CLSD. TWY B AVBL', 'A'],
  ['TWY A CLSD. TWY B AVBL AS ALTERNATE ROUTE', 'A'],
  ['TWY A CLSD. TWY B EDGE LGTS U/S', 'A'],
  ['TWY A CLSD. ILS RWY 09 U/S', 'A'],
  ['TWY A CLSD. PAPI RWY 27 U/S', 'A'],
  // Part of the surface, direction or distance.
  ['TWY A CLSD NORTH OF TWY B', ''],
  ['TWY A CLSD EAST OF C', ''],
  ['TWY A EAST OF B CLSD', ''],
  ['EAST PART OF TWY A CLSD', ''],
  ['TWY A EASTERN PART CLSD', ''],
  ['PORTION OF TWY A CLSD', ''],
  ['PART OF TWY A CLSD DUE WIP', ''],
  ['TWY A CLSD WEST OF STAND 12', ''],
  ['TWY A 200M WEST OF C CLSD', ''],
  ['TWY A CLSD FOR 200M', ''],
  ['TWY A CLSD. FIRST 200M ONLY', ''],
  ['TWY A CLSD BEYOND C', ''],
  ['TWY A CLSD ABM STAND 12', ''],
  ['TWY A BEHIND STAND 12 CLSD', ''],
  ['TWY A (NORTH PART) CLSD', ''],
  ['TWY A CLSD (BTN B AND C)', ''],
  ['TWY A HOLDING POINT CLSD', ''],
  ['INTERSECTION TWY A/B CLSD', ''],
  ['TWY A/B CLSD', ''],
  ['TWY A CLSD AT INT WITH TWY B', ''],
  ['TWY A BTN B AND STAND 12 CLSD', ''],
  ['TWY A BTN B AND C AND D CLSD', ''],
  ['TWY A THRU C CLSD', ''],
  // Exceptions.
  ['TWY A CLSD EXC TOW', ''],
  ['TWY A CLSD EXC TOWING', ''],
  ['TWY A CLSD. EXC ACFT UNDER 36M', ''],
  ['TWY A CLSD, EXCEPT FOR VEHICLES', ''],
  ['TWY A CLSD EXC BTN B AND C', ''],
  ['TWY A CLSD. EXCEPT BTN B AND C', ''],
  ['TWY A CLSD EXC PPR', ''],
  ['TWY A CLSD. EXC EMERG', ''],
  ['TWY A CLSD EXC HOSPITAL FLIGHTS', ''],
  ['EXC ACFT UNDER 36M. TWY A CLSD', ''],
  // Limits by aircraft, operation or direction.
  ['TWY A CLSD TO ACFT WITH WINGSPAN GREATER THAN 36M', ''],
  ['TWY A CLSD TO CODE E ACFT', ''],
  ['TWY A CLSD TO HEAVY JETS', ''],
  ['TWY A CLSD FOR CODE E AND F', ''],
  ['TWY A CLSD FOR ARR', ''],
  ['TWY A CLSD FOR DEPARTING ACFT', ''],
  ['TWY A CLSD WESTBOUND', ''],
  ['TWY A CLSD FOR EASTBOUND TAXI', ''],
  ['TWY A CLSD. ONLY FOR ACFT ABOVE 36M', ''],
  ['TWY A CLSD. APPLIES TO CODE F ONLY', ''],
  ['TWY A CLSD. ACFT WITH WINGSPAN ABOVE 36M', ''],
  ['TWY A CLSD. MAX WINGSPAN 36M', ''],
  ['TWY A CLSD TO TAXIING ACFT, AVBL FOR TOWING', ''],
  ['TWY A CLSD. AVBL FOR TOWING', ''],
  ['TWY A CLSD. TWY A AVBL FOR TOWING ONLY', ''],
  ['TWY A AVBL FOR TOWING. TWY A CLSD', ''],
  ['CODE F ACFT: TWY A CLSD', ''],
  // Conditions.
  ['TWY A CLSD IF RWY 09 IN USE', ''],
  ['TWY A CLSD WHEN ADVISED BY ATC', ''],
  ['TWY A CLSD, WHEN ADVISED BY ATC', ''],
  ['TWY A CLSD. ONLY DURING LVP', ''],
  ['TWY A CLSD DURING LOW VIS', ''],
  ['WHEN RWY 09 IN USE, TWY A CLSD', ''],
  ['WHEN RWY 09 IN USE TWY A CLSD', ''],
  ['DURING LVP: TWY A CLSD', ''],
  ['TWY A CLSD. WHEN RWY 09 IN USE.', ''],
  ['TWY A CLSD ON REQUEST', ''],
  ['TWY A MAY BE CLSD AT SHORT NOTICE', ''],
  ['TWY A CAN BE CLSD', ''],
  ['TWY A CLSD AS DIRECTED BY ATC', ''],
  ['TWY A CLSD SUBJECT TO WEATHER', ''],
  ['TWY A CLSD EXPECTED', ''],
  ['EXPECT TWY A CLSD', ''],
  // Unknown words, alternatives, negations and typing slips.
  ['TWY A OR C CLSD', ''],
  ['EITHER TWY B OR TWY C CLSD', ''],
  ['TWY A NOT CLSD', ''],
  ['TWY A NO LONGER CLSD', ''],
  ['TWY A CLSD CANCELLED', ''],
  ['TWY A CLSD. NOW OPEN', ''],
  ['TWY A CLSD. REOPENED', ''],
  ['TWY A CLSED', ''],
  ['TWY A CLSD DUE WP', ''],
  ['TWY A CLSD DU WIP', ''],
  ['TWYA CLSD', ''],
  ['TWY A CLSD PARTIALLY', ''],
  ['TWY A PARTIALLY CLSD', ''],
  ['TWY A EDGE CLSD', ''],
  ['TWY A CENTRE LINE CLSD', ''],
  ['TWY A SHOULDER CLSD', ''],
  ['TWY A EXIT CLSD', ''],
  ['ACCESS TO TWY A CLSD', ''],
  ['ENTRY TO TWY A FM RWY 09 CLSD', ''],
  ['TWY A LGTS CLSD', ''],
  ['NEW TWY A CLSD', ''],
  ['TWY A, TWY B TO TWY C CLSD', ''],
  ['TWY A CLSD, TWY B TO TWY C', ''],
  ['TWY A CLSD TWY B TO TWY C', ''],
  ['TWY A CLSD RWY 09 SIDE', ''],
  ['TWY A CLSD DUE WIP RWY 09 END', ''],
  ['AVBL: TWY A. CLSD: TWY B', ''],
  ['TWY B AVBL, TWY C CLSD', 'C'],
  ['TWY B AVBL WHEN TWY A, TWY C CLSD', ''],
  ['TWY B USED AS PARKING DUE TWY A CLSD', ''],
  ['REF NOTAM A1234/26 TWY A CLSD', ''],
  ['TWY B CLSD. TWY C CLSD EXC TOWING', 'B'],
  ['TWY B CLSD EXC TOWING. TWY C CLSD', 'C'],
  ['TWY B CLSD. SOUTH PART OF TWY C CLSD', 'B'],
  ['TWY B CLSD. TWY C CLSD. EXC ACFT UNDER 36M', ''],
  ['TWY B CLSD. TWY C NOT AVBL FOR CODE F', 'B'],
  ['TWY C CLSD. SOUTHERN PART CLSD', '']
];

const RUNWAYS = [
  ['RWY 09/27 CLSD', 'RWY'],
  ['RWY 09/27 CLOSED', 'RWY'],
  ['RUNWAY 09/27 IS CLOSED', 'RWY'],
  ['RWY 09 CLSD', 'RWY'],
  ['RWY 27 CLSD DUE WIP', 'RWY'],
  ['RWY 9/27 CLSD', 'RWY'],
  ['RWY09/27 CLSD', 'RWY'],
  ['RWY 09/27 CLSD DUE MAINT.', 'RWY'],
  ['RWY 09/27 CLSD FOR MAINT', 'RWY'],
  ['RWY 09/27 CLSD DUE INSPECTION', 'RWY'],
  ['RWY 09/27 CLSD DUE SNOW', 'RWY'],
  ['RWY 09/27 CLSD. DURING THIS PERIOD USE TWY B', 'RWY'],
  ['RWY 09/27 CLSD TO ALL TFC', 'RWY'],
  ['FIRST 300M RWY 09 CLSD', ''],
  ['LAST 300M OF RWY 27 CLSD', ''],
  ['RWY 09/27 WEST END CLSD', ''],
  ['RWY 09/27 CLSD WEST OF TWY C', ''],
  ['RWY 09/27 CLSD BTN TWY B AND TWY C', ''],
  ['RWY 09 THR CLSD', ''],
  ['RWY 09/27 CLSD EXC XNG', ''],
  ['RWY 09/27 CLSD EXC FOR XNG BY ATC', ''],
  ['RWY 09/27 CLSD EXC PPR', ''],
  ['RWY 09 CLSD FOR TKOF', ''],
  ['RWY 09 CLSD FOR LANDING AND TAKE-OFF', ''],
  ['RWY 09 CLSD FOR ARRIVALS', ''],
  ['RWY 09 NOT AVBL FOR LDG, RWY 27 CLSD FOR DEP', ''],
  ['RWY 09/27 CLSD TO JET ACFT', ''],
  ['RWY 09/27 CLSD AVBL FOR TAXI', ''],
  ['RWY 09/27 CLSD. AVBL AS TWY', ''],
  ['RWY 09/27 CLSD WHEN RWY 18 IN USE', ''],
  ['RWY 09/27 CLSD OR RESTRICTED', ''],
  ['RWY 09/27 EXIT TWY B CLSD', ''],
  ['RWY 09 ILS CLSD', ''],
  ['RWY 09/27 CLSD AT NIGHT', ''],
  ['RWY 18/36 CLSD', '']
];

const STANDS = [
  ['STAND 12 CLSD', 'S12'],
  ['STANDS 12 CLSD', 'S12'],
  ['GATE 12 CLSD', 'S12'],
  ['ACFT STAND 12 CLSD', 'S12'],
  ['AIRCRAFT STAND 12 CLOSED DUE TO WIP', 'S12'],
  ['PRKG BAY 12 CLSD', 'S12'],
  ['PARKING STAND 12 CLSD', 'S12'],
  ['STAND 12 AND 14 CLSD', 'S12'],
  ['STANDS 11, 12 AND 14 CLSD DUE MAINT', 'S12'],
  ['STAND 12 CLSD. RWY 09/27 CLSD', 'RWY+S12'],
  ['RWY 09/27 AND STAND 12 CLSD', 'RWY+S12'],
  ['TWY B AND STAND 12 CLSD DUE WIP', 'B+S12'],
  ['STAND 12 CLSD TO ACFT OVER 36M WINGSPAN', ''],
  ['STAND 12 CLSD EXC TOWING', ''],
  ['STAND 10 THRU 14 CLSD', ''],
  ['STAND 10-14 CLSD', ''],
  ['STANDS SOUTH OF 12 CLSD', ''],
  ['STAND 12 PUSHBACK CLSD', ''],
  ['STAND 12 AIRBRIDGE CLSD', ''],
  ['STAND 12 GPU CLSD', ''],
  ['APRON CLSD', ''],
  ['APRON 1 CLSD DUE WIP', ''],
  ['EAST APRON CLSD', ''],
  ['APRON STAND 12 CLSD', ''],
  ['AD CLSD', ''],
  ['AERODROME CLOSED DUE WIP', ''],
  ['AIRPORT CLSD EXC EMERG', ''],
  ['AD CLSD TO NON SKED TFC', '']
];

const SCHEDULES = [
  ['TWY A CLSD DLY 1100-1300', 'A'],
  ['TWY A CLSD DAILY 1100-1300.', 'A'],
  ['TWY A CLSD 1100-1300', 'A'],
  ['TWY A CLSD 1100-1300 UTC', 'A'],
  ['TWY A CLSD DLY 1100Z-1300Z', 'A'],
  ['TWY A CLSD DUE WIP DLY 0000-0400 1100-1300', 'A'],
  ['TWY A CLSD DLY 0000-0400', ''],
  ['TWY A CLSD DLY 1201-1300', ''],
  ['TWY A CLSD DLY 1100-1159', ''],
  ['TWY A CLSD 2200-0500', ''],
  ['TWY A CLSD MON-FRI 1100-1300', ''],
  ['TWY A CLSD DLY 1100-1300 EXC SAT SUN', ''],
  ['TWY A CLSD 1100-1300 EXC HOL', ''],
  ['TWY A CLSD EXC PUBLIC HOLIDAYS', ''],
  ['TWY A CLSD WEEKENDS', ''],
  ['TWY A CLSD SATURDAYS', ''],
  ['TWY A CLSD AT NIGHT', ''],
  ['TWY A CLSD NIGHTLY', ''],
  ['TWY A CLSD DURING DAYLIGHT HOURS', ''],
  ['TWY A CLSD SR-SS', ''],
  ['TWY A CLSD BTN SUNSET AND SUNRISE', ''],
  ['TWY A CLSD HN', ''],
  ['TWY A CLSD FM 2200 TO 0500', ''],
  ['TWY A CLSD BTN 1100 AND 1300', ''],
  ['TWY A CLSD 25 DEC 1100-1300', ''],
  ['TWY A CLSD UNTIL 1100', ''],
  ['TWY A CLSD 2612300000-2612310000', '']
];

// Written to break the grammar: remarks that look harmless and change what is closed.
const HOLES = [
  ['TWY A CLSD. LIGHT ACFT MAY CONTINUE', ''],
  ['TWY A CLSD. LGT ACFT EXEMPT', ''],
  ['TWY A CLSD. WIND ABOVE 20KT ONLY', ''],
  ['TWY A CLSD. HOLDING ACFT MAY REMAIN', ''],
  ['TWY A CLSD. GUARD ON DUTY LETS ACFT PASS', ''],
  ['TWY A CLSD. RESTRICTION APPLIES WHEN RWY 09 CLSD', ''],
  ['TWY A CLSD. SAME WHEN RWY 09 CLSD', ''],
  ['TWY A CLSD. IF RWY 09 CLSD.', ''],
  ['TWY A CLSD. WHEN RWY 09 CLSD', ''],
  ['TWY A CLSD. EXPECT REOPENING AT SHORT NOTICE', ''],
  ['TWY A CLSD. CONTACT ATC FOR PERMISSION TO CROSS', ''],
  ['TWY A CLSD. REQUEST PPR', ''],
  ['TWY A CLSD. ADVISE ATC, CROSSING APPROVED', ''],
  ['TWY A CLSD. ACFT VIA TWY A PERMITTED', ''],
  ['TWY A CLSD. STAND 5 ACCESS VIA TWY A AVBL', ''],
  ['TWY A CLSD. THIS DOES NOT APPLY TO SMALL ACFT', ''],
  ['TWY A CLSD - EXC TOW', ''],
  ['TWY A CLSD.EXC TOW', ''],
  ['TWY A CLSD. (EXC TOW)', ''],
  ['TWY A CLSD: EXC TOW', ''],
  ['TWY A CLSD, USE TWY A WITH CAUTION', ''],
  ['TWY A CLSD. CAUTION: ACFT BELOW 36M MAY TAXI', ''],
  ['TWY A CLSD. FOR PRKG ONLY', ''],
  ['TWY A CLSD. ACFT PRKG', ''],
  ['TWY A CLSD DLY 1100-1300 LT', ''],
  ['TWY A CLSD DLY 1100-1300 LOCAL', ''],
  ['TWY A CLSD DLY 1100-1300/1500-1700', ''],
  ['TWY A CLSD DUE WIP ON TWY B', ''],
  ['TWY B, C CLSD BTN A AND D', ''],
  ['TWY A CLSD BTN B AND C, D', ''],
  ['THE FLW TWY CLSD: TWY B, TWY C EXC TOWING', ''],
  ['THE FLW TWY CLSD: B TO C', ''],
  ['THE FLW TWY CLSD EXC: TWY B', ''],
  ['THE FLW TWY CLSD TO ACFT OVER 36M: TWY B, C', ''],
  ['THE FLW TWY CLSD: B, C. EXC TOW', ''],
  ['TWY B CLSD. TWY B AVBL', ''],
  ['TWY A CLSD. TWY A BTN B AND C AVBL', ''],
  // Common wordings that must still be placed.
  ['TWY A CLSD 1100-1300 DAILY', 'A'],
  ['TWY A CLSD DUE WIP 1100-1300 DLY', 'A'],
  ['TWY A CLSD 2200-0500 DAILY', ''],
  ['TWY A CLSD FOR PRKG', 'A'],
  ['TWY A CLSD. ADVISE ATC IF UNABLE', 'A'],
  ['TWY A CLSD. CONTACT GND FOR TAXI ROUTE', 'A'],
  ['TWY A CLSD. CRANE ERECTED 45M AGL', 'A'],
  ['TWY A CLSD. STOP BAR U/S', 'A'],
  ['TWY A CLSD. BIRD ACTIVITY IN VICINITY', 'A'],
  // Found by the random test.
  ['TWY A CLSD, ON REQUEST. USE TWY B', ''],
  ['STAND 12 CLSD DURING RESURFACING, ON REQUEST', ''],
  ['TWY A CLSD CONTACT GND EXC TOW', ''],
  ['TWY A CLSD. CONTACT ATC FOR TOWING', ''],
  ['TWY A CLSD. TO ACFT ABOVE 36M AND TWY C CLSD', ''],
  ['STAND 12 CLSD, FOR HEAVY ACFT AND TWY C CLSD', ''],
  ['TWY C CLSD, SUBJECT TO PPR AND DURING MAINT TWY A CLSD', ''],
  ['TWY A CLSD DUE WIP AND TWY C CLSD', 'A+C']
];
test('further wordings aimed at holes in the grammar', () => check(HOLES));

test('hours before the closure: followed from a flight plan', () => {
  const read = ways('DLY 1100-1300 TWY A CLSD DUE WIP');
  assert.equal(placesOf(read.simbrief()), 'A');
});

test('further taxiway wordings', () => check(TAXIWAYS));
test('further runway wordings', () => check(RUNWAYS));
test('further stand, apron and aerodrome wordings', () => check(STANDS));
test('further schedule wordings', () => check(SCHEDULES));

test('the count of further wordings', () => assert.ok(TAXIWAYS.length + RUNWAYS.length + STANDS.length + SCHEDULES.length >= 150));

// ---------- Random combinations ----------

/** mulberry32: the same seed gives the same notices. */
function seeded(seed) {
  let a = seed;
  return () => {
    a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const SURFACES = [['TWY A', 'A'], ['TWY A BTN B AND C', 'A(B-C)'], ['TWY B', 'B'], ['TWY C', 'C'], ['RWY 09/27', 'RWY'], ['STAND 12', 'S12']];
const VERBS = ['CLSD', 'CLOSED', 'IS CLSD', 'WILL BE CLSD'];
const REASONS = ['', '', ' DUE WIP', ' DUE TO MAINT', ' DUE CONSTRUCTION', ' DURING RESURFACING', ' H24', ' TO ALL ACFT'];
const BEFORE = ['', '', 'DUE WIP ', 'DUE TO WIP, ', 'DURING MAINT '];
const AFTER = ['', '', '. MARKED AND LGTD', '. CAUTION ADVISED', '. USE TWY Q', ', MEN AND EQPT'];
// Each of these changes, limits or casts doubt on a closure it stands beside.
const DOUBTS = [
  'EXC TOW', 'EXCEPT FOR VEHICLES', 'EXC ACFT UNDER 36M', 'EXC XNG', 'ONLY', 'ONLY AT NIGHT', 'AT NIGHT', 'WEEKDAYS', 'WHEN RWY 09 IN USE', 'IF REQUIRED',
  'UNLESS ADVISED', 'DURING LVP', 'ON REQUEST', 'TO ACFT ABOVE 36M', 'TO CODE E', 'FOR LDG', 'FOR DEP', 'FOR HEAVY ACFT', 'MAX SPAN 36M', 'WESTBOUND',
  'NORTH OF TWY Q', 'FIRST 200M', 'EAST PART', 'BTN STAND 5 AND STAND 9', 'OR TWY Q', 'PARTIALLY', 'AVBL FOR TAXI', 'SUBJECT TO PPR', 'XYZZY', 'AS NOTIFIED'
];

test('random notices: a clause with an exception, condition, limit or unknown word places nothing', () => {
  const random = seeded(20261225);
  const pick = (list) => list[Math.floor(random() * list.length)];
  const wrong = [];
  let doubted = 0;
  let clean = 0;
  for (let round = 0; round < 1500; round += 1) {
    const [first, second] = [pick(SURFACES), pick(SURFACES)];
    // Two clauses of different surfaces, or one.
    const two = random() < 0.4 && first[1][0] !== second[1][0];
    const subjects = two ? [first, second] : [first];
    const clauses = subjects.map(([subject]) => ({ before: pick(BEFORE), subject, verb: pick(VERBS), reason: pick(REASONS) }));
    const bad = random() < 0.75 ? Math.floor(random() * clauses.length) : -1;
    const doubt = pick(DOUBTS);
    const where = Math.floor(random() * 7);
    const sentences = clauses.map((c, i) => {
      const plain = `${c.before}${c.subject} ${c.verb}${c.reason}`;
      if (i !== bad) return plain;
      return [
        `${doubt} ${plain}`,
        `${c.before}${c.subject} ${doubt} ${c.verb}${c.reason}`,
        `${c.before}${c.subject} ${c.verb} ${doubt}${c.reason}`,
        `${plain} ${doubt}`,
        `${plain}, ${doubt}`,
        `${plain}. ${doubt}`,
        `${plain}\n${doubt}`
      ][where];
    });
    // A remark in a sentence of its own, followed by a comma or "AND", would belong to the clause after it.
    const joint = pick(['. ', '.\n', ', ', ' AND ']);
    const text = `${sentences.join(bad >= 0 && where >= 4 ? '. ' : joint)}${pick(AFTER)}`;
    const ways_ = ways(text);
    for (const way of ['simbrief']) {
      const placed = placesOf(ways_.simbrief()).split('+').filter(Boolean);
      if (bad >= 0) {
        if (placed.includes(subjects[bad][1])) wrong.push(`${way}: ${JSON.stringify(text)} placed ${placed}`);
        if (placed.some((p) => !subjects.some((s) => s[1] === p))) wrong.push(`${way}: ${JSON.stringify(text)} placed ${placed}`);
        doubted += 1;
      } else {
        const expected = subjects.map((s) => s[1]).sort().join('+');
        if (placed.join('+') !== expected) wrong.push(`${way}: ${JSON.stringify(text)} expected ${expected}, placed ${placed}`);
        clean += 1;
      }
    }
  }
  assert.deepEqual(wrong.slice(0, 15), [], `${wrong.length} wrong`);
  assert.ok(doubted > 750 && clean > 250);
});

// ---------- The airport layout ----------

test('a short link to the runway is not a dead end: no equipment stands on it', () => {
  // A at z=100 with link D to the runway, 100 m long.
  const l = layout();
  l.parkings = [];
  l.paths = l.paths.filter((p) => p.type !== 3);
  for (const p of l.points) if (p.z === 200) p.z = 100;
  l.points.push({ x: 55, z: 0 });
  l.points[6] = { x: 55, z: 100 };
  l.paths.push({ type: 1, start: 7, end: 6, name: 'D', width: 23 });
  const closure = { id: 'A1/26', kind: 'TAXIWAY_CLOSED', text: 'TWY A BTN B AND C CLSD DUE WIP', timing: 'ACTIVE' };
  const { items, skipped } = buildNotamScene({ ...ORIGIN, highlights: [closure] }, l);
  for (const o of items.flatMap((i) => i.objects).map((o) => toLocal(ORIGIN, o.lat, o.lon))) {
    assert.ok(!(Math.abs(o.x - 55) < 14 && o.z < 90), `on D at ${Math.round(o.x)},${Math.round(o.z)}`);
  }
  assert.match(skipped.map((s) => s.reason).join(), /no safe spot to close D/);
});

test('a surface named twice is closed once', () => {
  const count = (text) => buildNotamScene({ ...ORIGIN, highlights: [{ id: 'A1/26', kind: 'TAXIWAY_CLOSED', text, timing: 'ACTIVE' }] }, layout()).items[0].objects.length;
  assert.equal(count('TWY B CLSD. TWY B CLSD'), count('TWY B CLSD'));
});

test('further wordings from a second look', () => check([
  ['TWY A CLSD. VIA A ONLY WITH FOLLOW ME', ''],
  ['TWY A CLSD. USE A WITH CAUTION', ''],
  ['TWY A CLSD. CONTACT ATC FOR TAXI ACROSS', ''],
  ['TWY A CLSD. ADVISE ATC BEFORE ENTERING', ''],
  ['TWY A CLSD. ALL OTHER TWY AVBL', 'A'],
  ['TWY A CLSD DUE WIP. MEN AND EQPT WORKING', 'A'],
  ['TWY A CLSD DUE WIP. MEN AND EQPT IN THE AREA', 'A'],
  ['TWY A CLSD DUE WIP. WORK AREA MARKED AND LGTD', 'A'],
  ['TWY A CLSD. MARKED BY CONES AND LGTS', 'A'],
  ['TWY B CLSD BTN RWY 09/27 AND TWY A', 'B'],
  ['TWY C BTN TWY A AND RWY 09 CLSD DUE WIP', 'C'],
  ['TWY B, AND C CLSD', 'B+C']
]));

// ---------- The second review: text that was not understood must not be dropped ----------

const PERIOD = `${B}-${C}`;

test('review 2.1: a reopened surface gets nothing', () => check([
  ['TWY A CLSD. TWY A REOPENED AFTER WIP', ''],
  ['TWY A CLSD. TWY A REOPENED TO ALL ACFT AFTER WIP', ''],
  ['TWY A CLSD. TWY A REOPENED WITH RESTRICTIONS', ''],
  ['RWY 09/27 CLSD. RWY 09/27 REOPENED AFTER WIP', ''],
  ['STAND 12 CLSD. STAND 12 REOPENED AFTER WIP', ''],
  ['TWY A BTN B AND C CLSD. TWY A BTN B AND C REOPENED AFTER WIP', '']
]));

test('review 2.2: conditional access and routes over a closed taxiway withhold it', () => check([
  ['TWY A CLSD. IF REQUIRED, TWY A OPEN FOR TAXI', ''],
  ['TWY A CLSD. IF REQUIRED, TWY A AVBL FOR TAXI', ''],
  ['TWY A CLSD. CONTACT TWR FOR ACCESS', ''],
  ['TWY A CLSD. USE TWY C THEN TWY A', ''],
  ['TWY A CLSD. ACFT TAXI VIA TWY B THEN TWY A', '']
]));

test('review 2.3: a runway is compared with the airport, both ends', () => check([
  ['RWY 09 CLSD. RWY 27 NOW OPEN', ''],
  ['RWY 09 CLSD. RWY 27 AVBL FOR LDG', ''],
  ['RWY 09 CLSD. RWY 27 AVBL', ''],
  ['RWY 09 CLSD. USE RWY 27', ''],
  ['RWY 09 CLSD. RWY 27 CLSD FOR LDG', ''],
  ['RWY 09/28 CLSD', ''],
  ['RWY 09 CLSD', 'RWY'],
  ['RWY 09 CLSD. RWY 27 CLSD', 'RWY']
]));

test('review 2.3: one runway closed twice is marked once', () => {
  const count = (text) => buildNotamScene(ways(text).simbrief(), layout()).items[0].objects.length;
  assert.equal(count('RWY 09 CLSD. RWY 27 CLSD'), count('RWY 09/27 CLSD'));
});

test('review 2.4: lines under a notice belong to it', () => {
  check(['TWY A NOW OPEN', 'REOPENED', 'EAST OF TWY B ONLY'].map((rest) => [`TWY A CLSD\n${rest}`, '']));
});

test('review 2.5: dates in the text must agree with the matching end of the period', () => {
  check([
    ['TWY A CLSD WEF 2612280200', ''],
    ['TWY A CLSD UNTIL 2612210200', ''],
    ['TWY A CLSD TILL 2612210200', ''],
    ['TWY A CLSD FROM 2612280200', ''],
    ['TWY A CLSD WEF 2612210200', 'A'],
    ['TWY A CLSD UNTIL 2612280200', 'A']
  ]);
  for (const text of ['TWY A CLSD WEF 2612260800', 'TWY A CLSD UNTIL 2612241200', 'TWY A CLSD 2612210200-2612251200']) {
    const [airport] = buildNotamBriefing({ origin: { icao_code: 'KJFK', notam: [{ notam_id: 'A1/26', notam_text: text }] }, times: { est_out: AT } });
    assert.equal(placesOf(airport), '', text);
  }
  check([['TWY A CLSD', '', { to: '2612251200' }]]);
});

test('review 2.6: a heading or prefix of another airport closes nothing here', () => {
  check([
    ['BOS 12/1234 BOS TWY A CLSD', ''],
    ['!BOS 12/123 BOS TWY A CLSD', ''],
    ['BOS 12/123 BOS TWY A CLSD', ''],
    ['JFK 12/1234 JFK TWY A CLSD', 'A']
  ]);
});

test('review 2.7: domestic and lower-case cancellations count', () => {
  const first = `!JFK 12/321 JFK TWY A CLSD ${PERIOD}`;
  const scene = (notam) => placesOf(buildNotamBriefing({
    origin: { icao_code: 'KJFK', notam: notam.map((n) => ({ date_effective: iso(B), date_expire: iso(C), ...n })) },
    times: { est_out: AT }
  })[0]);
  assert.equal(scene([{ notam_id: '12/321', notam_text: first }, { notam_id: '12/322', notam_text: `!JFK 12/322 JFK CNL 12/321 TWY A CLSD ${PERIOD}` }]), '');
  const old = { notam_id: 'a0123/26', notam_text: 'TWY A CLSD' };
  const later = (nrc, e) => ({ notam_id: 'A0124/26', notam_nrc: nrc, notam_raw: `A0124/26 ${nrc} A0123/26 A) KJFK B) ${B} C) ${C} E) ${e}`, notam_text: e });
  assert.equal(scene([old, later('NOTAMC', 'TWY A REOPENED')]), '');
  assert.equal(scene([old, later('NOTAMR', 'TWY B CLSD')]), 'B');
});

/** Taxiway D crosses A and shares 100 m of it, from x=0 to x=100. */
function offsetCrossing() {
  const l = layout();
  l.paths.pop();
  l.points[6] = { x: 0, z: 200 };
  l.points.push({ x: 0, z: 0 }, { x: 100, z: 200 }, { x: 100, z: 400 });
  l.paths[2].start = 8;
  l.paths.push({ type: 1, start: 6, end: 8, name: 'A', width: 23 }, { type: 1, start: 6, end: 7, name: 'D', width: 23 }, { type: 1, start: 8, end: 9, name: 'D', width: 23 });
  return l;
}

test('review 2.8: nothing stands on the stretch an offset crossing shares', () => {
  for (const text of ['TWY A BTN B AND C CLSD DUE WIP', 'TWY A CLSD DUE WIP', 'TWY A BTN B AND C CLSD']) {
    const { items } = buildNotamScene(ways(text).simbrief(), offsetCrossing());
    for (const o of items.flatMap((i) => i.objects)) {
      const { x, z } = toLocal(ORIGIN, o.lat, o.lon);
      assert.ok(!(x > -14 && x < 114 && Math.abs(z - 200) < 14), `${text}: ${o.role} at ${Math.round(x)},${Math.round(z)}`);
    }
    assert.ok(items[0].objects.length > 0, 'the rest is still marked');
  }
});

test('review 2.9: 200,000 characters are dealt with in under a second', () => {
  const long = [
    `TWY A CLSD ${'2200-0500 '.repeat(20000)}EXC FRI`, `TWY A CLSD ${'1100-1300 '.repeat(20000)}`, `TWY A CLSD ${'1'.repeat(200000)}`, `TWY A CLSD ${'DUE '.repeat(50000)}`,
    'TWY A CLSD\n'.repeat(18200), 'TWY A CLSD\n\n'.repeat(16700), 'AND\n\n'.repeat(40000), 'A0001/26 TWY A CLSD '.repeat(10000), `TWY A CLSD ${'A) KJFK '.repeat(25000)}`,
    'TWY A CLSD A0001/26\n\nA0002/26 '.repeat(6500), `TWY A CLSD 2612210200-2612280200\n`.repeat(6300), `!JFK 12/123 JFK ${'TWY A '.repeat(33000)}CLSD`, `A0001/26 NOTAMN A) KJFK E) ${'TWY A CLSD '.repeat(18000)}`,
    `${'KBOS\n'.repeat(40000)}TWY A CLSD`, `CRANE ${'1'.repeat(200000)} M`
  ];
  for (const text of long) {
    for (const [way, read] of [['simbrief', ways(text).simbrief]]) {
      const start = Date.now();
      const airport = read();
      buildNotamScene(airport, layout());
      assert.ok(Date.now() - start < 1000, `${way} ${text.slice(0, 40)}: ${Date.now() - start} ms`);
    }
  }
});

test('review 2.10: snow removal is a reason', () => check([
  ['TWY A CLSD FOR SNOW REMOVAL', 'A'],
  ['TWY A CLSD DUE TO SNOW REMOVAL', 'A'],
  ['RWY 09/27 CLSD FOR SNOW REMOVAL', 'RWY'],
  ['RWY 09/27 CLSD DUE TO SNOW REMOVAL', 'RWY'],
  ['TWY A CLSD DURING SNOW REMOVAL', '']
]));

test('review 2.11: the reason for a partial placement names what is left out', () => {
  check([['STAND 12 CLSD. IF REQUIRED, TWY A CLSD', 'S12']]);
  const { items, skipped } = buildNotamScene(ways('STAND 12 CLSD. IF REQUIRED, TWY A CLSD').simbrief(), layout());
  assert.equal(items[0].note, 'taxiway A left out: its closure has a condition or exception');
  assert.deepEqual(skipped, [{ id: 'A0001/26', reason: items[0].note, partial: true }]);
  const usable = buildNotamScene(ways('TWY B CLSD. TWY C CLSD. USE TWY C').simbrief(), layout());
  assert.equal(usable.items[0].note, 'taxiway C left out: the notice also gives it as open or as a way to go');
});

// Limits: written straight after a closure they are that closure's own, and another closure may stand.
const LIMIT_EXTRAS = [
  'EXC TOW', 'ONLY', 'ONLY AT NIGHT', 'WHEN RWY 09 IN USE', 'IF REQUIRED', 'DURING LVP', 'TO ACFT ABOVE 36M', 'TO CODE E', 'FOR LDG', 'FOR HEAVY ACFT', 'MAX SPAN 36M', 'NORTH OF {O}', 'EAST PART ONLY', 'FIRST 200M', 'BTN STAND 5 AND STAND 9', 'WESTBOUND', 'WEEKDAYS', 'AT NIGHT', 'SUBJECT TO PPR', 'UNLESS ADVISED', 'PARTIALLY', 'OR {O}', 'EXCEPT TOWING'
];
// Sentences that reopen, permit, limit, date or muddle. {S} is the closed surface, {O} another one.
// None of them may leave the surface it could be about closed, so with them nothing is placed at all.
const FOREIGN = [
  // Reopened or usable again.
  '{S} REOPENED', '{S} REOPENED AFTER WIP', '{S} NOW OPEN', '{S} OPEN', '{S} AVBL', '{S} AVBL FOR TAXI', '{S} AVAILABLE AS ALTN', 'REOPENED', 'NOW OPEN', 'OPEN AGAIN', 'REOPENED AFTER WIP', 'WIP COMPLETED', 'WORKS COMPLETE', 'CLOSURE LIFTED', 'CLOSURE CANCELLED', '{S} RETURNED TO SERVICE', 'WIP FINISHED EARLY', 'NORMAL OPS RESUMED', '{O} AND {S} AVBL',
  // Routes over it.
  'USE {S}', 'USE {S} WITH CAUTION', 'TAXI VIA {S}', 'ACFT TAXI VIA {O} THEN {S}', 'USE {O} THEN {S}', 'ALTN ROUTE VIA {S}', '{S} AS ALTN', '{S} USED AS TAXI ROUTE', 'ACCESS VIA {S}', 'CROSSING OF {S} PERMITTED', '{S} CROSSING AVBL', 'PUSHBACK ONTO {S} APPROVED',
  // Permissions.
  'CONTACT TWR FOR ACCESS', 'ACCESS ON REQUEST', 'PPR', 'ACFT WITH PPR MAY USE', 'TOW ONLY', 'TOWING PERMITTED', 'EXCEPT TOWING', 'VEHICLES EXEMPT', 'EMERG TFC ALLOWED', 'HEL MAY CONTINUE', 'FOLLOW ME AVBL ON REQUEST', 'ACFT MAY BE CLEARED ACROSS BY ATC',
  // Limits.
  ...LIMIT_EXTRAS,
  // Dates and times.
  'WEF 2612280200', 'UNTIL 2612210200', 'FROM 27 DEC', 'UNTIL 1100', 'AFTER 1300', 'EXC FRI', 'MON-FRI', 'SR-SS', 'UNTIL DEC 23', 'AS OF TOMORROW', 'POSTPONED', 'DELAYED UNTIL FURTHER NOTICE', 'DATE TO BE ADVISED', 'EXPECT REOPENING 1000',
  // Other places, references and nonsense.
  'AT KBOS', 'APPLIES TO KBOS ONLY', 'SEE NOTAM 12/999', 'REFER PREVIOUS', 'INFORMATION ONLY', 'PLANNED NOT YET ACTIVE', 'TRIAL', 'SIMULATION EXERCISE', 'XYZZY', 'PLUGH FOR {S}', 'JOHN SMITH', 'DISREGARD', 'NOT APPLICABLE', 'IN ERROR'
];
// These change nothing, or only say which other way to take.
const HARMLESS_EXTRAS = [
  'MARKED AND LGTD', 'CAUTION ADVISED', 'EXERCISE CAUTION', 'MEN AND EQPT', 'REF AIP SUP 12/26', 'EXPECT DELAYS', 'CONTACT GND FOR PUSHBACK', 'FOLLOW ATC INSTRUCTIONS', 'ADVISE ATC IF UNABLE', 'ALL OTHER TWY AVBL', 'BIRD ACTIVITY IN VICINITY', 'STOP BAR U/S', 'ILS RWY 09 U/S', 'WIP'
];

