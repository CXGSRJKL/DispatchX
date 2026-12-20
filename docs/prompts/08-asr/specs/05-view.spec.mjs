import test from 'node:test';
import assert from 'node:assert/strict';
import { renderAsrPanel } from '../../../../ui/asr-view.js';
import { warningEvent, cautionEvent, logEntry } from './fixtures.mjs';

test('no panel when there is nothing to report', () => {
  assert.equal(renderAsrPanel(null), '');
  assert.equal(renderAsrPanel({}), '');
  assert.equal(renderAsrPanel(logEntry([cautionEvent()])), '');
  assert.equal(renderAsrPanel(logEntry([warningEvent({ status: 'RESOLVED', points: 0 })])), '');
});

test('an unfiled warning gets a narrative box and a file button keyed by leg and event', () => {
  const html = renderAsrPanel(logEntry());
  assert.match(html, /data-asr-narrative="FDM-HARD_LANDING-1"/);
  assert.match(html, /data-asr-file="LEG-1\|FDM-HARD_LANDING-1"/);
  assert.match(html, /<textarea/);
  assert.match(html, /maxlength="600"/);
  assert.match(html, /Hard landing/);
  assert.match(html, /1 point/i, 'tells the pilot what filing is worth');
  assert.doesNotMatch(html, /Excessive bank/, 'cautions are not listed');
});

test('a filed warning shows as filed with its credit and has no form', () => {
  const entry = logEntry([warningEvent({ points: 2 })], {
    asr: [{ eventId: 'FDM-HARD_LANDING-1', code: 'HARD_LANDING', filedAt: '2026-07-15T12:00:00.000Z', narrative: 'Firm touchdown after late flare.', creditPts: 1 }]
  });
  const html = renderAsrPanel(entry);
  assert.match(html, /data-asr-filed="FDM-HARD_LANDING-1"/);
  assert.match(html, /FILED/);
  assert.match(html, /-1 PT/);
  assert.match(html, /Firm touchdown after late flare\./);
  assert.doesNotMatch(html, /<textarea/);
  assert.doesNotMatch(html, /data-asr-file=/);
});

test('every dynamic string is escaped', () => {
  const evil = '<img src=x onerror=alert(1)>"\'&';
  const entry = logEntry([warningEvent({ id: evil, label: evil })], { legId: evil, asr: [] });
  const html = renderAsrPanel(entry);
  assert.doesNotMatch(html, /<img/);
  assert.match(html, /&lt;img/);
  const filed = renderAsrPanel(logEntry([warningEvent()], { asr: [{ eventId: 'FDM-HARD_LANDING-1', code: 'X', filedAt: 'x', narrative: evil, creditPts: 1 }] }));
  assert.doesNotMatch(filed, /<img/);
  assert.match(filed, /&lt;img/);
});

test('a mix shows the filed one and the open one', () => {
  const entry = logEntry([warningEvent({ points: 2 }), warningEvent({ id: 'FDM-OVERSPEED-3', code: 'OVERSPEED', label: 'Overspeed' })], {
    asr: [{ eventId: 'FDM-HARD_LANDING-1', code: 'HARD_LANDING', filedAt: 'x', narrative: 'Narrative text goes here.', creditPts: 1 }]
  });
  const html = renderAsrPanel(entry);
  assert.match(html, /data-asr-filed="FDM-HARD_LANDING-1"/);
  assert.match(html, /data-asr-file="LEG-1\|FDM-OVERSPEED-3"/);
});
