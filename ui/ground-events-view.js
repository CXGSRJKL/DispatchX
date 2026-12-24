/** Card for the random ground events: on/off, what is happening now, and a test button. */
import { GROUND_EVENTS, GROUND_EVENT_CHANCE } from '../engine/ground-events.js';

const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function statusText({ enabled, active, message }, frequency) {
  if (!enabled) return 'A broken-down airliner, a blocked landing runway or a surprise closure, at most one per flight.';
  if (active) {
    const where = `${active.label}: ${active.place} at ${active.airport}.`;
    const placed = active.state === 'PLACED' ? `${active.objects} objects placed.`
      : active.state === 'FAILED' ? 'The sim did not accept the objects.'
        : 'Not in the sim yet: it appears when you are near, never close in front of you.';
    const left = active.minutesLeft === null ? '' : active.running ? `Clears in about ${active.minutesLeft} min.` : `Clears about ${active.minutesLeft} min after you land.`;
    return [where, placed, left].filter(Boolean).join(' ');
  }
  if (message) return message;
  const chance = GROUND_EVENT_CHANCE[frequency] ?? 0;
  return chance > 0
    ? `On: about ${Math.round(chance * 100)} flights in 100 get one. Ops Control tells you when it happens.`
    : 'On, but "IOC events" is Off in Fleet & Settings, so none will happen on their own.';
}

/** `chosen` keeps the picked test event when the card is drawn again. */
export function renderGroundEventsControl(events, { bridgeOnline = true, connected = false, frequency = 'normal', chosen = '' } = {}) {
  const options = Object.entries(GROUND_EVENTS)
    .map(([kind, e]) => `<option value="${esc(kind)}" ${kind === chosen ? 'selected' : ''}>${esc(e.label)}</option>`).join('');
  const usable = bridgeOnline && connected;
  return `
    <label style="display:flex;gap:8px;align-items:center;">
      <input id="ground-events-enabled" type="checkbox" ${events.enabled ? 'checked' : ''} ${bridgeOnline ? '' : 'disabled'} />
      Random ground events in the sim (experimental)
    </label>
    <div class="muted" role="status" style="font-size:12px;margin-top:6px;">${esc(statusText(events, frequency))}</div>
    ${events.enabled ? `
    <div style="display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin-top:10px;">
      <select id="ground-event-kind" class="select" aria-label="Event to test" style="width:auto;max-width:100%;">${options}</select>
      <button type="button" class="btn btn-sm" id="btn-ground-event-test" ${usable ? '' : 'disabled title="Connect the sim first"'}>Trigger one now</button>
      ${events.active ? '<button type="button" class="btn btn-sm" id="btn-ground-event-clear">Clear it now</button>' : ''}
    </div>` : ''}`;
}
