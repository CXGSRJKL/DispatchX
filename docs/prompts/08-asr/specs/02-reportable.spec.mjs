import test from 'node:test';
import assert from 'node:assert/strict';
import { reportableEvents } from '../../../../engine/asr-events.js';
import { warningEvent, cautionEvent, logEntry } from './fixtures.mjs';

test('only VALID WARNING events are reportable, in their original order, as {id, code, label}', () => {
  const second = warningEvent({ id: 'FDM-OVERSPEED-3', code: 'OVERSPEED', label: 'Overspeed' });
  const entry = logEntry([warningEvent(), cautionEvent(), second]);
  assert.deepEqual(reportableEvents(entry), [
    { id: 'FDM-HARD_LANDING-1', code: 'HARD_LANDING', label: 'Hard landing' },
    { id: 'FDM-OVERSPEED-3', code: 'OVERSPEED', label: 'Overspeed' }
  ]);
});

test('INDETERMINATE and RESOLVED warnings are not reportable', () => {
  const entry = logEntry([warningEvent({ status: 'INDETERMINATE', points: 0 }), warningEvent({ id: 'X-2', status: 'RESOLVED', points: 0 })]);
  assert.deepEqual(reportableEvents(entry), []);
});

test('events already filed (entry.asr[].eventId) are excluded', () => {
  const entry = logEntry([warningEvent(), warningEvent({ id: 'FDM-OVERSPEED-3', code: 'OVERSPEED', label: 'Overspeed' })], {
    asr: [{ eventId: 'FDM-HARD_LANDING-1', code: 'HARD_LANDING', filedAt: '2026-07-15T10:00:00.000Z', narrative: 'x', creditPts: 1 }]
  });
  assert.deepEqual(reportableEvents(entry).map((e) => e.id), ['FDM-OVERSPEED-3']);
});

test('missing or malformed input gives an empty list and never throws', () => {
  for (const v of [undefined, null, {}, { fdm: null }, { fdm: {} }, { fdm: { events: 'nope' } }, { fdm: { events: [null, 7] } }, 'x']) {
    assert.deepEqual(reportableEvents(v), []);
  }
  assert.equal(reportableEvents(logEntry([warningEvent()], { asr: 'broken' })).length, 1);
});

test('the input is not modified', () => {
  const entry = logEntry();
  const copy = JSON.parse(JSON.stringify(entry));
  reportableEvents(entry);
  assert.deepEqual(entry, copy);
});
