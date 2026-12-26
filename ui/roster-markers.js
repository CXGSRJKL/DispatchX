/**
 * Roster number-box model + reconciliation (Stage 3). Pure logic kept out of
 * ui/map.js so it can be unit-tested (tests/roster-markers.test.mjs).
 *
 * Legs flying the same track on later dates share a midpoint: their orders
 * are grouped into one box ("3, 9"). Existing boxes are UPDATED in place on
 * every sync (text, title, classes, click target, position) — not just moved
 * — so a new roster, a logged flight or a dispatch change never leaves a
 * stale number behind.
 */

export function rosterBoxKey(coords) {
  return `${Number(coords[0]).toFixed(3)},${Number(coords[1]).toFixed(3)}`;
}

/** Build the wanted box models from `roster-mid` GeoJSON features. */
export function rosterBoxModel(features) {
  const groups = new Map();
  for (const f of features || []) {
    if (f?.properties?.kind !== 'roster-mid' || !f.geometry?.coordinates) continue;
    const k = rosterBoxKey(f.geometry.coordinates);
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(f);
  }
  const wanted = new Map();
  for (const [k, members] of groups) {
    const sorted = [...members].sort((a, b) => Number(a.properties.order) - Number(b.properties.order));
    const anyNext = sorted.some((f) => f.properties.status === 'next');
    const allLogged = sorted.every((f) => f.properties.status === 'logged');
    const anyDispatch = sorted.some((f) => f.properties.isDispatch === 'true');
    const label = sorted.length > 1
      ? `${sorted.map((f) => f.properties.order).join(', ')}${anyNext ? ' NEXT' : ''}`
      : sorted[0].properties.label;
    const clickTarget = sorted.find((f) => f.properties.status === 'next') || sorted[0];
    const title = sorted
      .map((f) => `Leg ${f.properties.order} · ${f.properties.flightNumber || ''} ${f.properties.origText || ''} → ${f.properties.destText || ''}`)
      .join('\n');
    const stateClasses = [];
    if (anyNext) stateClasses.push('is-next');
    else if (allLogged) stateClasses.push('is-logged');
    if (anyDispatch && !anyNext) stateClasses.push('is-dispatch');
    wanted.set(k, {
      key: k,
      label,
      title,
      className: ['roster-box', ...stateClasses].join(' '),
      stateClasses,
      clickPairingId: clickTarget.properties.pairingId,
      lngLat: sorted[0].geometry.coordinates
    });
  }
  return wanted;
}

export const ROSTER_STATE_CLASSES = ['is-next', 'is-logged', 'is-dispatch'];

/**
 * Apply a box model to an existing record in place: text, title, state
 * classes, click target and position. rec = { el, clickPairingId, marker }.
 * Uses classList for the state classes only — never className — so MapLibre's
 * own marker classes (maplibregl-marker, anchoring, positioning) survive.
 */
export function applyRosterBoxModel(rec, model) {
  rec.clickPairingId = model.clickPairingId;
  for (const c of ROSTER_STATE_CLASSES) {
    rec.el.classList.toggle(c, model.stateClasses.includes(c));
  }
  if (rec.el.textContent !== model.label) rec.el.textContent = model.label;
  if (rec.el.title !== model.title) rec.el.title = model.title;
  rec.marker?.setLngLat?.(model.lngLat);
}

/**
 * Reconcile existing markers with the wanted models.
 * create(model) -> rec, update(rec, model), remove(rec).
 * Existing records are updated on EVERY call (never left stale).
 */
export function reconcileRosterBoxMarkers({ existing, wanted, visible, create, update, remove }) {
  for (const [key, rec] of [...existing.entries()]) {
    if (!visible || !wanted.has(key)) {
      remove(rec);
      existing.delete(key);
    }
  }
  if (!visible) return;
  for (const [key, model] of wanted) {
    const rec = existing.get(key);
    if (rec) update(rec, model);
    else existing.set(key, create(model));
  }
}
