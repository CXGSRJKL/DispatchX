import test from 'node:test';
import assert from 'node:assert/strict';
import { ASR_NARRATIVE_MIN, ASR_NARRATIVE_MAX, validateNarrative } from '../../../../engine/asr-narrative.js';

test('limits are 20 and 600', () => {
  assert.equal(ASR_NARRATIVE_MIN, 20);
  assert.equal(ASR_NARRATIVE_MAX, 600);
});

test('a normal narrative is accepted and returned trimmed', () => {
  assert.deepEqual(validateNarrative('  Late flare in gusty crosswind, firm touchdown.  '), { ok: true, text: 'Late flare in gusty crosswind, firm touchdown.' });
});

test('control characters become spaces and whitespace runs collapse to one space', () => {
  const r = validateNarrative('Line one\nline two\t\tand   more\u0000text here');
  assert.equal(r.ok, true);
  assert.equal(r.text, 'Line one line two and more text here');
});

test('length is measured after cleaning: 19 is too short, 20 is fine', () => {
  assert.deepEqual(validateNarrative('a'.repeat(19)), { ok: false, reason: 'NARRATIVE_TOO_SHORT' });
  assert.equal(validateNarrative('a'.repeat(20)).ok, true);
  // padding does not count
  assert.deepEqual(validateNarrative(`   ${'a'.repeat(10)}      ${'b'.repeat(5)}   `), { ok: false, reason: 'NARRATIVE_TOO_SHORT' });
});

test('600 is fine, 601 is too long and is never truncated', () => {
  assert.equal(validateNarrative('a'.repeat(600)).ok, true);
  assert.equal(validateNarrative('a'.repeat(600)).text.length, 600);
  assert.deepEqual(validateNarrative('a'.repeat(601)), { ok: false, reason: 'NARRATIVE_TOO_LONG' });
});

test('non-strings and empty input are too short and never throw', () => {
  for (const v of [undefined, null, 42, {}, [], '', '   ']) {
    assert.deepEqual(validateNarrative(v), { ok: false, reason: 'NARRATIVE_TOO_SHORT' });
  }
});
