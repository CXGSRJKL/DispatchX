/**
 * Faults that could close pavement that is open: conditional or mentioned closures, and hours written
 * only in the text.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { buildNotamBriefing } from '../engine/notams.js';
import { readNotamPlaces } from '../engine/notam-places.js';

const AT = '2026-12-24T12:00:00Z';

/** One SimBrief notice at the departure airport. */
function simbrief(text, { qcode = '', schedule = '', at = AT } = {}) {
  const [airport] = buildNotamBriefing({
    origin: { icao_code: 'TEST', notam: [{ notam_id: 'A1/26', notam_qcode: qcode, notam_text: text, notam_schedule: schedule, date_effective: '2026-12-01T00:00:00Z', date_expire: '2027-01-31T00:00:00Z' }] },
    times: { est_out: at }
  });
  const notice = [...airport.highlights, ...airport.others][0];
  return { ...notice, places: notice.kind ? readNotamPlaces(notice).places : [] };
}

const CONDITIONAL = [
  'TWY B AVBL WHEN RWY 07L CLSD',
  'TWY B AVBL IF RWY 07L/25R IS CLSD',
  'USE TWY B DURING RWY 07L CLSD',
  'IN CASE OF RWY 07L CLSD USE TWY B',
  'WHEN RWY 07L CLSD, TWY B IS AVBL',
  'RWY 09 AVBL WHEN TWY A CLSD',
  'TWY C AVBL WHENEVER TWY A AND TWY B CLSD',
  'PUSHBACK APPROVED WHILE STAND 12 CLSD',
  'WHEN STAND 5 CLSD AND STAND 6 CLSD USE STAND 7',
  'STAND 7 AVBL UNLESS STAND 6 CLSD',
  'TWY A AVBL WHEN AD CLSD',
  'TWY B AVBL DUE RWY 07L CLSD',
  'TWY B USED AS PARKING DUE TO TWY A CLSD',
  'REF NOTAM A2/26 RWY 07L CLSD',
  'TWY C CLSD WHEN RWY 07R IN USE',
  'RWY 07L CLSD IF CROSSWIND EXCEEDS 20KT',
  'STAND 12 CLSD DURING PUSHBACK FROM STAND 11',
  'TWY C CLSD TO ALL ACFT WHEN RWY 07R IN USE',
  'TWY C CLSD DUE WIP IN CASE OF LOW VIS',
  'AD CLSD DURING SNOW REMOVAL',
  'TWY C CLSD, WHEN RWY 07R IN USE',
  'TWY A BTN TWY B AND TWY C CLSD WHEN RWY 07 IN USE',
  'TWY A CLSD BTN TWY B AND TWY C IF RWY 07 IN USE',
  'TWY A MAY BE CLSD',
  'RWY 07L COULD ALSO BE CLSD',
  'SHOULD RWY 07L BE CLSD USE TWY B',
  'TWY A CLSD AS REQUIRED'
];

test('conditional and merely mentioned closures are listed but never placed', () => {
  for (const text of CONDITIONAL) {
    for (const qcode of ['', 'QXXXX', 'QMXXX']) {
      const notice = simbrief(text, { qcode });
      assert.equal(notice.text, text, 'listed');
      assert.doesNotMatch(String(notice.kind), /_CLOSED$/, `${qcode} ${text}`);
      assert.deepEqual(notice.places, [], `${qcode} ${text}`);
    }
    // Even filed as a closure, the words do not say what to place.
    for (const qcode of ['QMRLC', 'QMXLC', 'QMPLC', 'QFALC']) assert.deepEqual(simbrief(text, { qcode }).places, [], `${qcode} ${text}`);
  }
});

const REAL = [
  ['TWY A CLSD. ACFT USE TWY B.', ['A']],
  ['TWY A CLSD, USE TWY B AS ALTERNATIVE', ['A']],
  ['TWY A CLSD. WHEN TAXIING TO RWY 07 USE TWY B', ['A']],
  ['TWY A CLSD, IF UNABLE TO COMPLY ADVISE ATC', ['A']],
  ['TWY A CLSD. TWY B AVBL WHEN TWY A CLSD.', ['A']],
  ['RWY 07L/25R CLSD. DURING THIS TIME USE TWY J', ['07L/25R']],
  ['DURING WIP TWY A CLSD', ['A']],
  ['DUE TO APRON WORKS, TWY A CLSD', ['A']],
  ['TWY A CLSD DUE TO WIP', ['A']],
  ['STAND 12 CLSD DUE MAINT. USE STAND 14', ['12']],
  ['TWY A CLSD, WHEN TAXIING USE TWY B', ['A']],
  ['TWY A CLSD DUE WIP USE TWY B WHEN TAXIING', ['A']],
  ['DUE TO APRON EXPANSION TWY B CLSD', ['B']],
  ['DUE TO RWY RESURFACING TWY A CLSD', ['A']]
];

test('real closures that also mention another route are still placed', () => {
  for (const [text, names] of REAL) {
    const notice = simbrief(text);
    assert.match(String(notice.kind), /_CLOSED$/, text);
    assert.deepEqual(notice.places.map((p) => p.name || p.id || p.ends.join('/')), names, text);
  }
});

test('closed during the works or the period is still a closure, not a condition', () => {
  for (const text of ['TWY A CLSD DURING WIP', 'TWY A CLSD DURING THE ABOVE PERIOD, USE TWY B', 'RWY 09/27 CLSD DURING MAINT']) {
    assert.match(String(simbrief(text).kind), /_CLOSED$/, text);
  }
});

test('daily hours written only in the text are followed when they can be read', () => {
  const at = (hour) => `2026-12-24T${hour}:00:00Z`;
  for (const text of ['TWY A CLSD DAILY 2200-0500', 'TWY A CLSD DLY 2200-0500.', 'DAILY 2200-0500 TWY A CLSD', 'TWY A CLSD 2200-0500', 'TWY A CLSD 2200-0500 UTC']) {
    assert.equal(simbrief(text, { at: at('12') }).timing, 'OFF_HOURS', text);
    assert.equal(simbrief(text, { at: at('23') }).timing, 'ACTIVE', text);
  }
});

test('hours in the text that cannot be read safely ask the pilot to check, and are not placed', () => {
  for (const text of [
    'TWY A CLSD DAILY 2200-0500 EXC SUN',
    'TWY A CLSD MON-FRI 0200-0800',
    'TWY A CLSD DAILY',
    'TWY A CLSD DAILY BTN 2200 AND 0500',
    'TWY A CLSD FM 2200 TO 0500',
    'TWY A CLSD SR-SS',
    'TWY A CLSD HJ',
    'TWY A CLSD 0200-0800 ON 25 DEC',
    'TWY A CLSD DAILY 2200-0500. TWY B AVBL 0500-2200'
  ]) assert.equal(simbrief(text).timing, 'CHECK', text);
});

test('other numbers are not taken for hours, and a schedule field still decides', () => {
  for (const text of ['TWY A CLSD', 'TWY A CLSD H24', 'TWY A CLSD 2612010000-2701310000', 'CRANE 1000-1200FT AMSL', 'CRANE AT PSN 512833N 0002826W']) {
    assert.equal(simbrief(text).timing, 'ACTIVE', text);
  }
  assert.equal(simbrief('TWY A CLSD DUE WIP', { schedule: 'DLY 1100-1300' }).timing, 'ACTIVE');
  assert.equal(simbrief('TWY A CLSD DAILY 1100-1300', { schedule: 'DLY 1100-1300' }).timing, 'ACTIVE', 'the text repeats the field');
  // Other hours in the text: which of the two holds cannot be told, so nothing may be placed.
  assert.equal(simbrief('TWY A CLSD DAILY 2200-0500', { schedule: 'DLY 1100-1300' }).timing, 'CHECK');
});

