import test from 'node:test';
import assert from 'node:assert/strict';
import { readAsrSubmission } from '../../../../ui/asr-dom.js';

const area = (id, value) => ({ dataset: { asrNarrative: id }, value });
const button = (v) => ({ dataset: { asrFile: v } });
const root = (...areas) => ({ querySelectorAll: (sel) => (sel === '[data-asr-narrative]' ? areas : []) });

test('reads leg, event and the matching textarea text', () => {
  const r = readAsrSubmission(button('LEG-1|EV-1'), root(area('EV-2', 'other'), area('EV-1', 'My narrative')));
  assert.deepEqual(r, { legId: 'LEG-1', eventId: 'EV-1', narrative: 'My narrative' });
});

test('splits on the last pipe so a leg id may contain pipes', () => {
  const r = readAsrSubmission(button('A|B|EV-9'), root(area('EV-9', 'text')));
  assert.deepEqual(r, { legId: 'A|B', eventId: 'EV-9', narrative: 'text' });
});

test('an empty textarea gives an empty narrative, not null', () => {
  assert.deepEqual(readAsrSubmission(button('L|E'), root(area('E', ''))), { legId: 'L', eventId: 'E', narrative: '' });
});

test('null when the button data is unusable or the textarea is missing', () => {
  assert.equal(readAsrSubmission(button('NOPIPE'), root(area('NOPIPE', 'x'))), null);
  assert.equal(readAsrSubmission(button('|E'), root(area('E', 'x'))), null);
  assert.equal(readAsrSubmission(button('L|'), root(area('', 'x'))), null);
  assert.equal(readAsrSubmission(button('L|E'), root(area('OTHER', 'x'))), null);
  assert.equal(readAsrSubmission({ dataset: {} }, root()), null);
});

test('missing arguments never throw', () => {
  assert.equal(readAsrSubmission(null, null), null);
  assert.equal(readAsrSubmission(button('L|E'), null), null);
  assert.equal(readAsrSubmission(button('L|E'), {}), null);
});
