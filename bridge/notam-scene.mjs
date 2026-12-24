/**
 * Shows the closures and cranes of the pulled NOTAM briefing in the sim: picks the briefing airport
 * the aircraft is near, asks the sim for its layout, places the objects and takes them away again.
 * Off until the page switches it on (its default). It only ever removes objects it created itself.
 */
import { toLocal } from '../engine/airport-network.js';
import { buildNotamScene } from '../engine/notam-scene.js';
import { createObjectPlacer } from './scene-objects.mjs';

export const SHOW_WITHIN_M = 12000;
export const REMOVE_BEYOND_M = 20000;
const MAX_AGL_FT = 6000;
const USER_CLEARANCE_M = 150;
const LAYOUT_RETRY_MS = 15000;
const MAX_REPLACEMENTS = 3;

const metresBetween = (a, b) => {
  const p = toLocal(a, b.lat, b.lon);
  return Math.hypot(p.x, p.z);
};

/**
 * `sim` needs isConnected(), requestAirportLayout(icao) -> layout|null, createObject(title, position)
 * -> { id } | { refused } | null, and removeObject(id).
 */
export function createNotamSceneController({ sim, onChange = () => {}, tickMs = 2000, now = Date.now } = {}) {
  let enabled = false;
  let airports = [];
  let briefingKey = '';
  let current = null;
  let message = '';
  let lastTickMs = -Infinity;
  let working = false;
  let retryAtMs = 0;
  // Bumped on every switch-off, airport change or disconnect, so late answers are recognised.
  let epoch = 0;
  const placer = createObjectPlacer(sim);

  function clear() {
    epoch += 1;
    for (const item of current?.items || []) {
      const ids = item.ids;
      item.ids = [];
      for (const id of ids) sim.removeObject(id);
    }
    current = null;
    retryAtMs = 0;
  }

  function setMessage(text) {
    if (text === message) return;
    message = text;
    onChange();
  }

  function idleMessage() {
    if (!enabled) return '';
    if (airports.length === 0) return 'Pull your SimBrief OFP to load its NOTAMs.';
    if (!sim.isConnected()) return 'Waiting for the sim.';
    return `Waiting until you are near ${airports.map((a) => a.icao).join(', ')}.`;
  }

  function targetAirport(position) {
    const near = airports.map((a) => ({ a, d: metresBetween(a, position) })).sort((x, y) => x.d - y.d)[0];
    if (current && near && metresBetween(current.airport, position) <= REMOVE_BEYOND_M && (near.a.icao === current.airport.icao || near.d > SHOW_WITHIN_M)) return current.airport;
    if (!near || near.d > SHOW_WITHIN_M) return null;
    return position.onGround || position.aglFt < MAX_AGL_FT ? near.a : null;
  }

  async function placeItem(item, startedAt) {
    const ids = await placer.createAll(item.objects);
    if (startedAt !== epoch) {
      for (const id of ids) sim.removeObject(id);
      return;
    }
    item.ids = ids;
    item.state = ids.length ? 'PLACED' : 'FAILED';
    if (!ids.length) current.skipped.push({ id: item.id, reason: 'the sim refused the models' });
  }

  async function step(position) {
    const airport = targetAirport(position);
    if (current && current.airport !== airport) clear();
    if (!airport) {
      setMessage(idleMessage());
      return;
    }
    const startedAt = epoch;
    if (!current) {
      if (now() < retryAtMs) return;
      setMessage(`Reading the layout of ${airport.icao} from the sim.`);
      const layout = await sim.requestAirportLayout(airport.icao);
      if (startedAt !== epoch) return;
      if (!layout) {
        retryAtMs = now() + LAYOUT_RETRY_MS;
        setMessage(`The sim did not give the layout of ${airport.icao}. Trying again shortly.`);
        return;
      }
      const scene = buildNotamScene(airport, layout);
      current = { airport, skipped: scene.skipped, items: scene.items.map((item) => ({ ...item, state: 'WAITING', ids: [], replaced: 0 })) };
    }
    let held = 0;
    for (const item of current.items) {
      if (item.state !== 'WAITING') continue;
      // Never drop an object on or right beside the pilot's own aircraft.
      if ([...item.objects, ...item.area].some((p) => metresBetween(p, position) < USER_CLEARANCE_M)) {
        held += 1;
        continue;
      }
      await placeItem(item, startedAt);
      if (startedAt !== epoch) return;
      onChange();
    }
    setMessage(held ? `${held} notice${held === 1 ? '' : 's'} held back because your aircraft is close.` : '');
  }

  return {
    /** Feed every position sample; work happens at most once per `tickMs`. */
    async onPosition(position) {
      if (!enabled || working || airports.length === 0 || now() - lastTickMs < tickMs) return;
      if (!Number.isFinite(position?.lat) || !Number.isFinite(position?.lon)) return;
      lastTickMs = now();
      working = true;
      try {
        await step(position);
      } catch (err) {
        clear();
        retryAtMs = now() + LAYOUT_RETRY_MS;
        setMessage(`Could not show the NOTAMs: ${err?.message || err}`);
      } finally {
        working = false;
      }
    },
    setBriefing(briefing) {
      const next = (Array.isArray(briefing) ? briefing : []).filter((a) => a.icao && Number.isFinite(a.lat) && Number.isFinite(a.lon));
      const key = JSON.stringify(next);
      if (key === briefingKey) return;
      clear();
      briefingKey = key;
      airports = next;
      message = idleMessage();
      onChange();
    },
    setEnabled(value) {
      if (enabled === Boolean(value)) return;
      enabled = Boolean(value);
      if (!enabled) clear();
      lastTickMs = -Infinity;
      message = idleMessage();
      onChange();
    },
    /** The sim removed an object. A restarted flight drops them all, so place that notice again. */
    onObjectRemoved(id) {
      const item = current?.items.find((i) => i.ids.includes(id));
      if (!item) return;
      item.ids = item.ids.filter((other) => other !== id);
      if (item.ids.length) return;
      item.replaced += 1;
      item.state = item.replaced <= MAX_REPLACEMENTS ? 'WAITING' : 'FAILED';
      if (item.state === 'FAILED') current.skipped.push({ id: item.id, reason: 'the sim keeps removing its objects' });
      onChange();
    },
    /** The connection is gone, and the objects with it. */
    onDisconnect() {
      for (const item of current?.items || []) item.ids = [];
      clear();
      placer.reset();
      message = idleMessage();
    },
    stop() {
      enabled = false;
      clear();
    },
    getSnapshot() {
      const placed = (current?.items || []).filter((i) => i.state === 'PLACED');
      return {
        enabled,
        airport: current?.airport.icao || '',
        message,
        objects: placed.reduce((sum, i) => sum + i.ids.length, 0),
        shown: placed.map((i) => i.id),
        notShown: current?.skipped || [],
        missingModels: placer.missing()
      };
    }
  };
}
