import test from 'node:test';
import assert from 'node:assert/strict';
import { buildNotamBriefing, classifyNotam, notamTiming } from '../engine/notams.js';
import { renderNotamBriefing } from '../ui/notam-view.js';
import { normalizeSimBriefPayload } from '../bridge/server.mjs';

const AT = '2026-12-22T12:00:00.000Z';

function rawNotam(overrides = {}) {
  return {
    notam_id: 'A4323/26',
    date_effective: '2026-11-29T11:44:00Z',
    date_expire: '2027-02-25T09:00:00Z',
    date_expire_is_estimated: false,
    notam_schedule: '',
    notam_text: 'PORTION OF TWY S BTN S4(EXCLUDED) AND S5(EXCLUDED) CLSD DUE TO WIP.',
    notam_nrc: 'NOTAMN',
    notam_qcode: 'QMXLC',
    notam_qcode_category: 'Airport',
    notam_qcode_subject: 'Taxiway',
    notam_qcode_status: 'Closed',
    notam_is_obstacle: false,
    ...overrides
  };
}

function ofp({ origin = [], destination = [], alternate = [] } = {}) {
  return {
    origin: { icao_code: 'VHHH', notam: origin },
    destination: { icao_code: 'RCTP', notam: destination },
    alternate: [{ icao_code: 'RCKH', notam: alternate }],
    times: { est_out: '2026-12-22T11:35:00Z', est_in: '2026-12-22T13:10:01Z' }
  };
}

test('the official code decides the kind', () => {
  assert.equal(classifyNotam({ qcode: 'QFALC', body: 'AD CLSD' }), 'AIRPORT_CLOSED');
  assert.equal(classifyNotam({ qcode: 'QMRLC', body: 'RWY 07L/25R CLSD DUE MAINT' }), 'RUNWAY_CLOSED');
  assert.equal(classifyNotam({ qcode: 'QMXLC', body: 'TWY E BTN TWY E3 AND TWY F5 CLSD DUE WIP' }), 'TAXIWAY_CLOSED');
  assert.equal(classifyNotam({ qcode: 'QMPLC', body: 'PRKG BAY 516 CLSD DUE TO WIP.' }), 'STAND_CLOSED');
  assert.equal(classifyNotam({ qcode: 'QOBCE', body: 'TOWER ERECTED AT PSN 512833N 0002826W' }), 'OBSTACLE');
  assert.equal(classifyNotam({ qcode: 'QMXHW', body: 'TWY A MAINT' }), 'WORKS');
  assert.equal(classifyNotam({ qcode: 'QMXLT', body: 'TWY C ONLY AVBL FOR ACFT WITH CODE LETTER A, B, C.' }), 'RESTRICTED');
});

test('closures and cranes filed under a vague code or none are found from the wording', () => {
  assert.equal(classifyNotam({ qcode: 'QMXXX', body: 'PORTION OF TWY R BTN TWY R1 AND TWY R3 CLSD FOR ACFT PRKG.' }), 'TAXIWAY_CLOSED');
  assert.equal(classifyNotam({ body: 'RWY 4L/22R CLSD' }), 'RUNWAY_CLOSED');
  assert.equal(classifyNotam({ body: 'TXL C9 NORTH OF GATE 42A\nCLSD' }), 'TAXIWAY_CLOSED');
  assert.equal(classifyNotam({ qcode: 'QFAXX', body: 'MOBILE CRANE OPR NORTH OF APRON' }), 'OBSTACLE');
  assert.equal(classifyNotam({ qcode: 'QXXXX', body: 'SOMETHING ELSE', isObstacle: true }), 'OBSTACLE');
});

test('drone permits, procedures and equipment notes are not mistaken for works or closures', () => {
  assert.equal(classifyNotam({ qcode: 'QWULW', body: 'UAS OPS WILL TAKE PLACE AT CONSTRUCTION SITE' }), null);
  assert.equal(classifyNotam({ qcode: 'QPIXX', body: 'PROCEDURE NOT AVBL WHEN RWY 07L CLSD' }), null);
  assert.equal(classifyNotam({ qcode: 'QMXXX', body: 'INTERMEDIATE HOLDING POSITION LIGHT ON TWY W1 U/S.' }), null);
  assert.equal(classifyNotam({ qcode: 'QFAHX', body: 'BIRD CONCENTRATION IN THE APPROACH PATH OF RWY 05R/23L' }), null);
});

test('a closure for some aircraft only is a restriction, not a closed airport or taxiway', () => {
  assert.equal(classifyNotam({ body: 'AD AP CLSD TO ACFT WINGSPAN MORE THAN 214FT' }), 'RESTRICTED');
  assert.equal(classifyNotam({ qcode: 'QMXLC', body: 'TWY K CLSD TO ACFT WINGSPAN MORE THAN 65M' }), 'RESTRICTED');
  assert.equal(classifyNotam({ qcode: 'QMXLC', body: 'TWY K CLSD TO ALL ACFT' }), 'TAXIWAY_CLOSED');
  assert.equal(classifyNotam({ qcode: 'QMXLC', body: 'TWY K CLSD. TWY L CLSD TO ACFT WINGSPAN MORE THAN 65M' }), 'TAXIWAY_CLOSED');
  // A recognised exception is shown as a restriction, never as closed.
  assert.equal(classifyNotam({ qcode: 'QMRLC', body: 'RWY 06L/24R CLSD EXC XNG' }), 'RESTRICTED');
});

test('timing compares the validity with the airport time, one hour either side', () => {
  const valid = { validFrom: '2026-12-22T00:00:00Z', validTo: '2026-12-23T00:00:00Z' };
  assert.equal(notamTiming(valid, AT), 'ACTIVE');
  assert.equal(notamTiming({ ...valid, validFrom: '2026-12-22T12:59:00Z' }, AT), 'ACTIVE');
  assert.equal(notamTiming({ ...valid, validFrom: '2026-12-22T13:01:00Z' }, AT), 'LATER');
  assert.equal(notamTiming({ ...valid, validTo: '2026-12-22T10:59:00Z' }, AT), 'ENDED');
  assert.equal(notamTiming({ ...valid, validTo: null }, AT), 'ACTIVE', 'no end date means permanent');
  assert.equal(notamTiming({ ...valid, validTo: '2026-12-22T10:59:00Z', validToEstimated: true }, AT), 'CHECK');
  assert.equal(notamTiming(valid, null), 'CHECK');
});

test('daily hours are followed, including past midnight; other schedules ask the crew to check', () => {
  assert.equal(notamTiming({ schedule: 'DLY 2200-2359' }, AT), 'OFF_HOURS');
  assert.equal(notamTiming({ schedule: '1000-1600' }, AT), 'ACTIVE');
  assert.equal(notamTiming({ schedule: '2100-0600' }, '2026-12-22T03:00:00Z'), 'ACTIVE');
  assert.equal(notamTiming({ schedule: '2100-0600' }, AT), 'OFF_HOURS');
  assert.equal(notamTiming({ schedule: 'DLY 0000-0400 1130-1500' }, AT), 'ACTIVE');
  assert.equal(notamTiming({ schedule: 'MON-FRI 0600-1500' }, AT), 'CHECK');
  assert.equal(notamTiming({ schedule: '9900-1500' }, AT), 'CHECK');
});

test('each airport is judged at its own time, most serious active notice first', () => {
  const list = [
    rawNotam({ notam_id: 'A1/26', notam_schedule: '0000-0400' }),
    rawNotam({ notam_id: 'A2/26' }),
    rawNotam({ notam_id: 'A3/26', notam_qcode: 'QMRLC', notam_text: 'RWY 05L/23R CLSD' }),
    rawNotam({ notam_id: 'A4/26', notam_qcode: 'QWULW', notam_qcode_subject: 'Unmanned aircraft', notam_text: 'UNMANNED ACFT WILL BE RELEASED' })
  ];
  const [dep, dest, altn] = buildNotamBriefing(ofp({ destination: list }));
  assert.deepEqual([dep.role, dep.icao, dep.at], ['Departure', 'VHHH', '2026-12-22T11:35:00.000Z']);
  assert.deepEqual([dest.role, dest.icao, dest.at], ['Destination', 'RCTP', '2026-12-22T13:10:01.000Z']);
  assert.deepEqual([altn.role, altn.icao], ['Alternate', 'RCKH']);
  assert.deepEqual(dest.highlights.map((n) => n.id), ['A3/26', 'A2/26', 'A1/26']);
  assert.deepEqual(dest.others.map((n) => n.id), ['A4/26']);
});

test('cancellations, repeats and empty notices are dropped, and odd SimBrief shapes do not throw', () => {
  const [dep] = buildNotamBriefing(ofp({
    origin: [rawNotam(), rawNotam(), rawNotam({ notam_id: 'A9/26', notam_nrc: 'NOTAMC' }), rawNotam({ notam_id: 'A8/26', notam_text: '', notam_raw: '' }), null]
  }));
  assert.deepEqual(dep.highlights.map((n) => n.id), ['A4323/26']);

  const single = buildNotamBriefing({ origin: { icao_code: 'VHHH', notam: rawNotam({ date_expire: false }) }, times: { est_out: '1797932703' } });
  assert.equal(single[0].highlights[0].validTo, null);
  assert.equal(single[0].at, new Date(1797932703000).toISOString());

  assert.deepEqual(buildNotamBriefing({}), []);
  assert.deepEqual(buildNotamBriefing({ origin: { icao_code: 'VHHH', notam: {} } })[0].highlights, []);
  assert.deepEqual(buildNotamBriefing({ origin: { icao_code: 'VHHH', notam: 'none' } })[0].others, []);
});

test('the bridge passes the briefing on with the rest of the OFP', () => {
  const data = normalizeSimBriefPayload(ofp({ origin: [rawNotam()] }));
  assert.equal(data.orig, 'VHHH');
  assert.equal(data.notams[0].highlights[0].kind, 'TAXIWAY_CLOSED');
});

test('the card shows highlights, folds the rest away and escapes outside text', () => {
  const data = normalizeSimBriefPayload(ofp({
    origin: [
      rawNotam({ notam_text: 'TWY A CLSD <img src=x onerror=alert(1)>' }),
      rawNotam({ notam_id: 'U1/26', notam_qcode: 'QWULW', notam_qcode_subject: 'Unmanned aircraft', notam_text: 'UNMANNED ACFT' })
    ]
  }));
  const html = renderNotamBriefing(data, { orig: 'VHHH', dest: 'RCTP' });
  assert.match(html, /Taxiway closed/);
  assert.match(html, /A4323\/26/);
  assert.match(html, /<details[\s\S]*1 unmanned aircraft[\s\S]*UNMANNED ACFT[\s\S]*<\/details>/);
  assert.match(html, /No NOTAMs in this OFP/, 'an airport without notices says so');
  assert.doesNotMatch(html, /<img/);
  assert.doesNotMatch(html, /not the flight on this page/);
});

test('the card warns when the OFP is for another flight, and is absent without an OFP', () => {
  const data = normalizeSimBriefPayload(ofp({ origin: [rawNotam()] }));
  assert.match(renderNotamBriefing(data, { orig: 'VHHH', dest: 'WSSS' }), /VHHH → RCTP, not the flight on this page/);
  assert.equal(renderNotamBriefing(null), '');
  assert.equal(renderNotamBriefing({ callsign: 'CPA464' }), '', 'an older bridge sends no NOTAMs');
});
