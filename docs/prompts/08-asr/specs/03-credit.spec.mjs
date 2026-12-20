import test from 'node:test';
import assert from 'node:assert/strict';
import { applyAsrCredit } from '../../../../engine/asr-credit.js';
import { warningEvent, cautionEvent, logEntry, GOOD_NARRATIVE } from './fixtures.mjs';

const NOW = '2026-07-15T12:00:00.000Z';
const file = (entry, eventId = 'FDM-HARD_LANDING-1', narrative = GOOD_NARRATIVE) => applyAsrCredit(entry, { eventId, narrative, filedAtIso: NOW });

test('filing credits exactly 1 point on the event and on the flight total; grade is unchanged', () => {
  const r = file(logEntry());
  assert.equal(r.ok, true);
  assert.equal(r.creditPts, 1);
  assert.equal(r.entry.fdm.events[0].points, 2);
  assert.equal(r.entry.fdm.points, 3); // was 4 (3 + 1)
  assert.equal(r.entry.fdm.grade, 'REPORTABLE');
  assert.equal(r.entry.fdm.events[1].points, 1, 'other events untouched');
});

test('the filing is recorded on the entry', () => {
  const r = file(logEntry());
  assert.deepEqual(r.entry.asr, [{ eventId: 'FDM-HARD_LANDING-1', code: 'HARD_LANDING', filedAt: NOW, narrative: GOOD_NARRATIVE, creditPts: 1 }]);
});

test('the narrative is cleaned (control characters and whitespace) before it is stored', () => {
  const r = file(logEntry(), 'FDM-HARD_LANDING-1', '  Firm   touchdown\nafter a late flare, gusts.  ');
  assert.equal(r.ok, true);
  assert.equal(r.entry.asr[0].narrative, 'Firm touchdown after a late flare, gusts.');
});

test('a bad narrative is rejected with its reason and nothing changes', () => {
  assert.deepEqual(applyAsrCredit(logEntry(), { eventId: 'FDM-HARD_LANDING-1', narrative: 'too short', filedAtIso: NOW }).reason, 'NARRATIVE_TOO_SHORT');
  assert.equal(applyAsrCredit(logEntry(), { eventId: 'FDM-HARD_LANDING-1', narrative: 'a'.repeat(601), filedAtIso: NOW }).reason, 'NARRATIVE_TOO_LONG');
  const r = applyAsrCredit(logEntry(), { eventId: 'FDM-HARD_LANDING-1', narrative: 'short', filedAtIso: NOW });
  assert.equal(r.ok, false);
  assert.equal(r.entry, undefined);
});

test('the same event cannot be filed twice', () => {
  const once = file(logEntry());
  const twice = file(once.entry);
  assert.equal(twice.ok, false);
  assert.equal(twice.reason, 'ALREADY_FILED');
});

test('failure reasons: NO_FDM, NO_SUCH_EVENT, NOT_REPORTABLE', () => {
  assert.equal(file({ legId: 'L' }).reason, 'NO_FDM');
  assert.equal(file(null).reason, 'NO_FDM');
  assert.equal(file(logEntry(), 'NOPE').reason, 'NO_SUCH_EVENT');
  assert.equal(file(logEntry(), 'FDM-EXCESSIVE_BANK-2').reason, 'NOT_REPORTABLE'); // caution
  const entry = logEntry([warningEvent({ status: 'INDETERMINATE', points: 0 })]);
  assert.equal(file(entry).reason, 'NOT_REPORTABLE');
});

test('points never go below zero (a warning already at 0 points still credits 0)', () => {
  const entry = logEntry([warningEvent({ points: 0 })]);
  entry.fdm.points = 0;
  const r = file(entry);
  assert.equal(r.ok, true);
  assert.equal(r.creditPts, 0);
  assert.equal(r.entry.fdm.points, 0);
  assert.equal(r.entry.fdm.events[0].points, 0);
});

test('the input entry is not modified', () => {
  const entry = logEntry();
  const copy = JSON.parse(JSON.stringify(entry));
  file(entry);
  assert.deepEqual(entry, copy);
});

test('two different warnings can both be filed, each crediting 1', () => {
  const entry = logEntry([warningEvent(), warningEvent({ id: 'FDM-OVERSPEED-3', code: 'OVERSPEED', label: 'Overspeed' })]);
  const a = file(entry);
  const b = file(a.entry, 'FDM-OVERSPEED-3');
  assert.equal(b.ok, true);
  assert.equal(b.entry.fdm.points, 4); // 6 - 2
  assert.equal(b.entry.asr.length, 2);
});
