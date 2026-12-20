import test from 'node:test';
import assert from 'node:assert/strict';
import { submitAsr } from '../../../../ui/asr-actions.js';
import { logEntry, warningEvent, GOOD_NARRATIVE } from '../../../../tests/asr-fixtures.mjs';

const NOW = '2026-07-15T12:00:00.000Z';
const state = () => ({
  careerStats: { fdm: { flights: 2, clean: 0, points: 7, warnings: 1, cautions: 1 } },
  logbook: [logEntry([warningEvent()], { legId: 'LEG-1' })],
  opsMessages: []
});
const send = (s, over = {}) => submitAsr(s, { legId: 'LEG-1', eventId: 'FDM-HARD_LANDING-1', narrative: GOOD_NARRATIVE, ...over }, NOW);

test('success returns the new state and a confirmation naming the credit', () => {
  const s = state();
  const r = send(s);
  assert.equal(r.ok, true);
  assert.notEqual(r.state, s);
  assert.equal(r.state.careerStats.fdm.asrFiled, 1);
  assert.equal(r.message, 'Safety report filed: 1 point credited.');
});

test('the time passed in is the filing time', () => {
  assert.equal(send(state()).state.logbook[0].asr[0].filedAt, NOW);
});

test('every failure returns the same state object and a fixed message', () => {
  const s = state();
  const cases = [
    [{ legId: 'NOPE' }, 'That flight is no longer in the logbook.'],
    [{ eventId: 'NOPE' }, 'That event is not on this flight.'],
    [{ narrative: 'short' }, 'Write at least 20 characters.'],
    [{ narrative: 'a'.repeat(601) }, 'Keep the report under 600 characters.']
  ];
  for (const [over, message] of cases) {
    const r = send(s, over);
    assert.equal(r.ok, false);
    assert.equal(r.state, s);
    assert.equal(r.message, message);
  }
});

test('already filed, not reportable and no flight-data record have their own messages', () => {
  const once = send(state());
  assert.equal(send(once.state).message, 'A report was already filed for this event.');
  const caution = { ...state(), logbook: [logEntry(undefined, { legId: 'LEG-1' })] };
  assert.equal(send(caution, { eventId: 'FDM-EXCESSIVE_BANK-2' }).message, 'Only warning events can be reported.');
  const none = { ...state(), logbook: [{ legId: 'LEG-1' }] };
  assert.equal(send(none).message, 'This flight has no flight-data record.');
});

test('missing arguments never throw and fail cleanly', () => {
  const r = submitAsr(null, undefined, NOW);
  assert.equal(r.ok, false);
  assert.equal(r.message, 'That flight is no longer in the logbook.');
  assert.equal(submitAsr({}, {}, NOW).ok, false);
});
