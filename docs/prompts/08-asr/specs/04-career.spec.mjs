// Stage 2: needs the stage-1 modules (asr-narrative.js, asr-events.js, asr-credit.js) to exist.
import test from 'node:test';
import assert from 'node:assert/strict';
import { fileSafetyReport } from '../../../../engine/asr-career.js';
import { logEntry, warningEvent, GOOD_NARRATIVE } from './fixtures.mjs';

const NOW = '2026-07-15T12:00:00.000Z';

function state() {
  return {
    careerStats: { sectorsFlown: 3, fdm: { flights: 3, clean: 1, points: 9, warnings: 2, cautions: 2 } },
    logbook: [logEntry([warningEvent()], { legId: 'LEG-2' }), logEntry(undefined, { legId: 'LEG-1' })],
    opsMessages: []
  };
}
const file = (s, legId = 'LEG-1', eventId = 'FDM-HARD_LANDING-1', narrative = GOOD_NARRATIVE) => fileSafetyReport(s, { legId, eventId, narrative, nowIso: NOW });

test('filing updates only the matching logbook entry and the career FDM points, and counts the report', () => {
  const s = state();
  const r = file(s);
  assert.equal(r.ok, true);
  const entry = r.state.logbook.find((e) => e.legId === 'LEG-1');
  assert.equal(entry.fdm.points, 3);
  assert.equal(entry.asr.length, 1);
  assert.equal(r.state.logbook.find((e) => e.legId === 'LEG-2').fdm.points, 3, 'the other flight is untouched');
  assert.equal(r.state.logbook.find((e) => e.legId === 'LEG-2').asr, undefined);
  assert.equal(r.state.careerStats.fdm.points, 8);
  assert.equal(r.state.careerStats.fdm.asrFiled, 1);
  assert.equal(r.state.careerStats.sectorsFlown, 3, 'unrelated stats untouched');
});

test('career FDM points never go below zero and asrFiled starts from 0 when absent', () => {
  const s = state();
  s.careerStats.fdm = { flights: 1, clean: 0, points: 0, warnings: 1, cautions: 0 };
  const r = file(s);
  assert.equal(r.state.careerStats.fdm.points, 0);
  assert.equal(r.state.careerStats.fdm.asrFiled, 1);
  const again = file(r.state, 'LEG-2');
  assert.equal(again.state.careerStats.fdm.asrFiled, 2);
});

test('an IOC inbox message is added once, as an FDM INFO message', () => {
  const r = file(state());
  assert.equal(r.state.opsMessages.length, 1);
  const m = r.state.opsMessages[0];
  assert.equal(m.source, 'FDM');
  assert.equal(m.severity, 'INFO');
  assert.equal(m.kind, 'asr-filed');
  assert.equal(m.key, 'asr:LEG-1:FDM-HARD_LANDING-1');
  assert.match(m.body, /SAFETY REPORT RECEIVED/);
  assert.match(m.body, /CX464/);
  assert.match(m.title, /CX464/);
});

test('failures return ok:false with the reason and the state is returned unchanged', () => {
  const s = state();
  assert.equal(file(s, 'NOPE').reason, 'NO_SUCH_FLIGHT');
  assert.equal(file(s, 'LEG-1', 'NOPE').reason, 'NO_SUCH_EVENT');
  assert.equal(file(s, 'LEG-1', 'FDM-HARD_LANDING-1', 'short').reason, 'NARRATIVE_TOO_SHORT');
  const bad = file(s, 'LEG-1', 'FDM-HARD_LANDING-1', 'short');
  assert.equal(bad.ok, false);
  assert.equal(bad.state, s);
  const once = file(s);
  assert.equal(file(once.state).reason, 'ALREADY_FILED');
});

test('the input state is not modified; missing logbook or opsMessages never throw', () => {
  const s = state();
  const copy = JSON.parse(JSON.stringify(s));
  file(s);
  assert.deepEqual(s, copy);
  assert.equal(file({}).reason, 'NO_SUCH_FLIGHT');
  assert.equal(file({ logbook: [logEntry()], careerStats: {} }).ok, true);
});
