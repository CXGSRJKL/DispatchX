import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

import { setFollowTodayButton, applyOpsHeaderBadge } from '../ui/header-state.js';
import { rosterBoxModel, reconcileRosterBoxMarkers, applyRosterBoxModel } from '../ui/roster-markers.js';

// ---- Fake element: real classList semantics; style writes and className writes are failures ----
function fakeClassList(initial) {
  const set = new Set(initial);
  return {
    add: (...cs) => cs.forEach((c) => set.add(c)),
    remove: (...cs) => cs.forEach((c) => set.delete(c)),
    contains: (c) => set.has(c),
    toggle: (c, force) => { const on = force === undefined ? !set.has(c) : Boolean(force); if (on) set.add(c); else set.delete(c); return on; },
    values: () => [...set]
  };
}
function fakeElement(initialClasses) {
  const list = fakeClassList(initialClasses);
  const el = {
    classList: list,
    textContent: '',
    title: '',
    get className() { return list.values().join(' '); },
    set className(_v) { throw new Error('className must not be assigned (it would drop utility classes)'); },
    style: new Proxy({}, { set() { throw new Error('style.display must not be used (the hidden class would still hide it)'); } })
  };
  return el;
}

test('"Today" button visibility toggles the hidden class (style.display cannot beat .hidden)', () => {
  const btn = fakeElement(['btn', 'btn-sm', 'hidden']);
  setFollowTodayButton(btn, true);
  assert.equal(btn.classList.contains('hidden'), true, 'hidden while following today');
  setFollowTodayButton(btn, false);
  assert.equal(btn.classList.contains('hidden'), false, 'shown after picking another sim date');
  assert.equal(btn.classList.contains('btn'), true, 'other classes kept');
  setFollowTodayButton(btn, true);
  assert.equal(btn.classList.contains('hidden'), true, 'hidden again when back on today');
});

test('OPS badge keeps its utility classes and uses classList (no className replacement)', () => {
  const el = fakeElement(['status-chip', 'mono', 'hidden', 'u-border-none', 'u-cursor-pointer']);
  applyOpsHeaderBadge(el, { unread: 2, critical: 1 });
  assert.equal(el.classList.contains('hidden'), false, 'shown when unread');
  for (const keep of ['mono', 'u-border-none', 'u-cursor-pointer', 'badge', 'badge-danger']) {
    assert.equal(el.classList.contains(keep), true, `keeps ${keep}`);
  }
  assert.equal(el.classList.contains('status-chip'), false, 'status-chip replaced by badge severity');
  assert.equal(el.textContent, 'OPS 2 · 1 CRITICAL');

  applyOpsHeaderBadge(el, { unread: 1, critical: 0 });
  assert.equal(el.classList.contains('badge-warn'), true);
  assert.equal(el.classList.contains('badge-danger'), false);
  assert.equal(el.textContent, 'OPS 1 UNREAD');
  assert.equal(el.classList.contains('u-border-none'), true, 'still keeps utilities');

  applyOpsHeaderBadge(el, { unread: 0, critical: 0 });
  assert.equal(el.classList.contains('hidden'), true, 'hidden again when nothing unread');
  assert.equal(el.textContent, '');
});

test('Every utility class declaration is !important so component selectors cannot beat it', () => {
  const css = fs.readFileSync('styles.css', 'utf8');
  const idx = css.indexOf('/* === Stage 3 utilities');
  assert.ok(idx > 0, 'utilities block exists');
  const block = css.slice(idx).replace(/\/\*[\s\S]*?\*\//g, '');
  const rules = [...block.matchAll(/(\.u-[\w-]+)\s*\{([^}]*)\}/g)];
  assert.ok(rules.length > 50, 'utilities present');
  const bad = [];
  for (const [, cls, body] of rules) {
    for (const decl of body.split(';').map((d) => d.trim()).filter(Boolean)) {
      if (!decl.endsWith('!important')) bad.push(`${cls}: ${decl}`);
    }
  }
  assert.deepEqual(bad, [], 'all utility declarations are !important (table.data-table th, .status-chip.jade, ...)');
  assert.ok(rules.some(([, cls]) => cls === '.u-text-right'), 'u-text-right present');
});

// ---- Roster number boxes ----
function midFeature({ order, status = 'later', isDispatch = 'false', pairingId = `p${order}`, lngLat = [114, 22], flightNumber = 'CX100' }) {
  return {
    type: 'Feature',
    properties: {
      kind: 'roster-mid', order: String(order), status, isDispatch, pairingId: String(pairingId),
      label: `${order}${status === 'next' ? ' NEXT' : ''}`,
      flightNumber, origText: 'HKG (VHHH)', destText: 'TPE (RCTP)'
    },
    geometry: { type: 'Point', coordinates: lngLat }
  };
}
function fakeBoxRec(model) {
  // Simulates MapLibre adding its own marker classes at creation.
  const el = fakeElement([...model.className.split(/\s+/), 'maplibregl-marker', 'maplibregl-marker-anchor-center']);
  el.textContent = model.label;
  el.title = model.title;
  const rec = {
    el,
    clickPairingId: model.clickPairingId,
    lngLat: null,
    marker: { setLngLat(ll) { rec.lngLat = ll; } }
  };
  return rec;
}

test('Roster number boxes update in place when a new roster arrives (no stale numbers, new legs visible)', () => {
  const existing = new Map();
  let created = 0; let removed = 0;
  const ctx = {
    existing,
    create: (model) => { created += 1; return fakeBoxRec(model); },
    update: applyRosterBoxModel,
    remove: () => { removed += 1; }
  };
  // 7-day roster: legs 1..6; legs 2 and 6 fly the same track (same midpoint). Leg 6 is NEXT.
  const seven = [
    midFeature({ order: 1, status: 'logged', lngLat: [114, 22] }),
    midFeature({ order: 2, lngLat: [119, 22.5] }),
    midFeature({ order: 3, lngLat: [120, 23] }),
    midFeature({ order: 4, lngLat: [121, 23.5] }),
    midFeature({ order: 5, lngLat: [122, 24] }),
    midFeature({ order: 6, status: 'next', lngLat: [119, 22.5] })
  ];
  reconcileRosterBoxMarkers({ ...ctx, wanted: rosterBoxModel(seven), visible: true });
  assert.equal(existing.size, 5);
  const key = '119.000,22.500';
  assert.equal(existing.get(key).el.textContent, '2, 6 NEXT');
  assert.equal(existing.get(key).clickPairingId, 'p6', 'click target is the NEXT leg pairing');
  assert.equal(created, 5);

  // Award a 14-day roster: legs 2, 6, 9 share that same midpoint; now leg 9 is NEXT.
  // Legs 7..14, 17, 18 are new and must get boxes.
  const fourteen = [
    ...seven.filter((f) => f.properties.order !== '6'),
    midFeature({ order: 6, status: 'logged', lngLat: [119, 22.5] }),
    midFeature({ order: 7, lngLat: [123, 24.5] }),
    midFeature({ order: 8, lngLat: [124, 25] }),
    midFeature({ order: 9, status: 'next', lngLat: [119, 22.5] }),
    midFeature({ order: 10, lngLat: [125, 25.5] }),
    midFeature({ order: 11, lngLat: [126, 26] }),
    midFeature({ order: 12, lngLat: [127, 26.5] }),
    midFeature({ order: 13, lngLat: [128, 27] }),
    midFeature({ order: 14, lngLat: [129, 27.5] }),
    midFeature({ order: 17, lngLat: [130, 28] }),
    midFeature({ order: 18, lngLat: [131, 28.5], status: 'logged' })
  ];
  reconcileRosterBoxMarkers({ ...ctx, wanted: rosterBoxModel(fourteen), visible: true });

  const box = existing.get(key);
  assert.equal(box.el.textContent, '2, 6, 9 NEXT', 'existing box text updated: old "2, 6 NEXT" must not stay');
  assert.equal(box.el.classList.contains('is-next'), true, 'state classes updated');
  assert.equal(box.el.classList.contains('maplibregl-marker'), true, 'MapLibre marker classes survive the update (no className replacement)');
  assert.equal(box.clickPairingId, 'p9', 'click target updated to the new NEXT leg pairing');
  assert.ok(box.lngLat, 'marker position re-applied');
  // Legs 7..14, 17, 18 now have boxes.
  const labels = [...existing.values()].map((r) => r.el.textContent);
  for (const order of ['7', '8', '9', '10', '11', '12', '13', '14', '17', '18']) {
    assert.ok(labels.some((l) => l.split(/[ ,]+/).includes(order)), `leg ${order} has a visible number (labels: ${labels.join(' | ')})`);
  }
  assert.ok(removed >= 0);
});

test('Roster boxes remove numbers that are no longer on the roster', () => {
  const existing = new Map();
  const ctx = {
    existing,
    create: (model) => fakeBoxRec(model),
    update: applyRosterBoxModel,
    remove: () => {}
  };
  reconcileRosterBoxMarkers({ ...ctx, wanted: rosterBoxModel([
    midFeature({ order: 1, lngLat: [114, 22] }),
    midFeature({ order: 2, status: 'next', lngLat: [119, 22.5] })
  ]), visible: true });
  assert.equal(existing.size, 2);
  reconcileRosterBoxMarkers({ ...ctx, wanted: rosterBoxModel([
    midFeature({ order: 1, lngLat: [114, 22] })
  ]), visible: true });
  assert.equal(existing.size, 1);
  assert.equal([...existing.values()][0].el.textContent, '1');
});
