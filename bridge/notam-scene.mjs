/**
 * Shows the closures and cranes of the NOTAM briefing in the sim: picks the briefing airport the
 * aircraft is near, asks the sim for its layout, places the objects and takes them away again.
 * Off until the server switches it on. It only ever removes objects it created itself.
 */
import { toLocal } from '../engine/airport-network.js';
import { buildNotamScene } from '../engine/notam-scene.js';
import { createObjectPlacer } from './scene-objects.mjs';

export const SHOW_WITHIN_M = 12000;
export const REMOVE_BEYOND_M = 20000;
const MAX_AGL_FT = 6000;
const USER_CLEARANCE_M = 150;
const LAYOUT_RETRY_MS = 15000;
const MAX_REPLACEMENTS = 3; // How often one object is put back after the sim removed it.
// No answer (the sim is busy, for instance loading) or a passing error (too many objects) is not a
// refusal: ask again later, but not for ever.
const ANSWER_RETRY_MS = 15000;
const MAX_UNANSWERED = 3;
const TOO_MANY_OBJECTS = 11;
// Some models are dropped below the ground about two seconds after they are placed, with no error.
export const HEIGHT_CHECK_MS = 5000;
// A busy sim may not answer: the height is asked for this often in all, then the object stays unchecked.
const MAX_HEIGHT_READS = 3;
// The known fault is 800 ft down. Slopes, flattened scenery and a model's own origin differ by a few feet,
// so 100 ft is far above anything normal and far above the fault.
export const UNDERGROUND_FT = 100;
// How often the sim is asked where an airport is: after 15 s, then doubling up to once a minute.
const LOOKUP_RETRY_MS = 15000;
const LOOKUP_RETRY_MAX_MS = 60000;

// Each object of a notice is tracked on its own, with its id while it is in the sim. A notice lacks every
// object without one, unless the sim refused it, keeps not answering or has taken it away too often.
const toPart = (object) => ({ object, id: null, title: '', removed: 0, unanswered: 0, simError: null, retryAtMs: 0, failed: false, checkAtMs: Infinity, heightReads: 0, height: null });
const simTrouble = (code) => (code === TOO_MANY_OBJECTS ? 'the sim has too many objects' : `the sim gave error ${code}`);
const present = (item) => item.parts.filter((p) => p.id !== null);
const missing = (item) => item.parts.filter((p) => p.id === null && !p.failed && p.removed <= MAX_REPLACEMENTS && p.unanswered <= MAX_UNANSWERED);
const hasPosition = (airport) => Number.isFinite(airport.lat) && Number.isFinite(airport.lon);

const metresBetween = (a, b) => {
  const p = toLocal(a, b.lat, b.lon);
  return Math.hypot(p.x, p.z);
};

/**
 * `sim` needs isConnected(), requestAirportLayout(icao) -> layout|null, createObject(title, position)
 * -> { id } | { refused } | { failed } | null, and removeObject(id). With readHeight(id) -> feet above ground|null, each
 * new object is checked for having sunk into the ground.
 *
 * An airport may come without a position (lat/lon null): the sim is asked for it by its code.
 */
export function createNotamSceneController({ sim, onChange = () => {}, tickMs = 2000, heightCheckMs = HEIGHT_CHECK_MS, now = Date.now } = {}) {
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
  // Bumped on disconnect: ids from an earlier connection mean nothing on the next one.
  let connection = 0;
  // Whether the sim has created anything on this connection.
  let hasCreated = false;
  // The newest position sample, also those that arrive while an earlier one is still being worked on.
  let latest = null;
  // Creations the sim has not answered yet.
  const outstanding = new Set();
  const placer = createObjectPlacer(sim);
  // Airport positions the sim has given, and when to ask again about those it has not.
  const known = new Map();
  const lookups = new Map();
  // What was last shown, for the report.
  let last = null;
  // The airport whose layout the sim did not give when last asked.
  let noLayout = '';

  function clear() {
    if (current) last = describe(current);
    noLayout = '';
    epoch += 1;
    for (const part of (current?.items || []).flatMap(present)) {
      const { id } = part;
      part.id = null;
      sim.removeObject(id);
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
    const names = airports.map((a) => a.icao).join(', ');
    if (!airports.some(hasPosition)) {
      return lookups.size ? `The sim did not give the position of ${names}. Trying again shortly.` : `Waiting for the sim to say where ${names} is.`;
    }
    return `Waiting until you are near ${names}.`;
  }

  const nearest = (position) => airports.filter(hasPosition).map((a) => ({ a, d: metresBetween(a, position) })).sort((x, y) => x.d - y.d)[0];

  const toLocate = () => airports.find((a) => !hasPosition(a) && now() >= (lookups.get(a.icao)?.atMs ?? 0));

  /**
   * Asks the sim where one airport of unknown position is, waiting longer after each failure. Resolves to
   * the layout it came with.
   */
  async function locate({ icao }) {
    const startedOn = connection;
    setMessage(`Asking the sim where ${icao} is.`);
    const layout = await sim.requestAirportLayout(icao);
    if (startedOn !== connection) return null;
    if (layout && hasPosition(layout)) {
      known.set(icao, { lat: layout.lat, lon: layout.lon });
      lookups.delete(icao);
      for (const same of airports.filter((a) => a.icao === icao && !hasPosition(a))) Object.assign(same, known.get(icao));
    } else {
      const tries = (lookups.get(icao)?.tries ?? 0) + 1;
      lookups.set(icao, { tries, atMs: now() + Math.min(LOOKUP_RETRY_MAX_MS, LOOKUP_RETRY_MS * 2 ** (tries - 1)) });
    }
    return layout;
  }

  function targetAirport(position) {
    const near = nearest(position);
    if (current && near && metresBetween(current.airport, position) <= REMOVE_BEYOND_M && (near.a.icao === current.airport.icao || near.d > SHOW_WITHIN_M)) return current.airport;
    if (!near || near.d > SHOW_WITHIN_M) return null;
    return position.onGround || position.aglFt < MAX_AGL_FT ? near.a : null;
  }

  /** Why the sim could not be read about an airport, so the page does not tell the pilot to come closer. */
  function trouble() {
    if (noLayout) return { icao: noLayout, reason: 'the sim did not give the airport layout; trying again shortly' };
    const unplaced = airports.find((a) => !hasPosition(a) && lookups.has(a.icao));
    return unplaced ? { icao: unplaced.icao, reason: 'the sim did not give its position; trying again shortly' } : null;
  }

  // Never drop an object on or right beside the pilot's own aircraft. It may have moved while the sim
  // was answering, so this judges by where it is now.
  const tooClose = (item) => [...item.objects, ...item.area].some((p) => metresBetween(p, latest) < USER_CLEARANCE_M);

  /** The missing parts that may be asked for now, not waiting after an unanswered request. */
  const due = (item) => missing(item).filter((p) => p.retryAtMs <= now());

  /** Asks for what a notice lacks. Resolves true when the aircraft came too close to finish. */
  async function placeItem(item, startedAt) {
    const startedOn = connection;
    const asked = new Map(due(item).map((part) => [part.object, part]));
    const heldBack = new Set();
    const unanswered = new Map(); // To the sim's exception number, when it gave one.
    const created = new Set(); // Also those the sim has removed again since.
    const batch = placer.createAll([...asked.keys()], {
      mayAsk: (object) => {
        if (startedAt !== epoch) return false;
        if (!tooClose(item)) return true;
        heldBack.add(object);
        return false;
      },
      // Each id is kept at once, so that switching off or closing removes it without waiting for the rest.
      onCreated: (id, object, title) => {
        if (startedOn !== connection) return;
        hasCreated = true;
        if (startedAt !== epoch) {
          sim.removeObject(id);
          return;
        }
        // The aircraft may have come close while the sim was answering. That costs no try, but the object is
        // not asked for again at once, so an aircraft at the edge of the clearance cannot make it flicker.
        if (tooClose(item)) {
          sim.removeObject(id);
          heldBack.add(object);
          // The sim did make it, so whatever went wrong before is over.
          Object.assign(asked.get(object), { retryAtMs: now() + ANSWER_RETRY_MS, unanswered: 0, simError: null });
          return;
        }
        created.add(object);
        Object.assign(asked.get(object), { id, title, unanswered: 0, simError: null, heightReads: 0, height: null, checkAtMs: now() + heightCheckMs });
      },
      onNoAnswer: (object, failed) => unanswered.set(object, failed ?? null)
    });
    outstanding.add(batch);
    try {
      await batch;
    } finally {
      outstanding.delete(batch);
    }
    if (startedAt !== epoch) return false;
    for (const [object, part] of asked) {
      if (created.has(object) || heldBack.has(object)) continue;
      if (unanswered.has(object)) {
        part.unanswered += 1;
        part.simError = unanswered.get(object);
        part.retryAtMs = now() + ANSWER_RETRY_MS;
      } else part.failed = true;
    }
    return heldBack.size > 0;
  }

  /**
   * Reads the height of each object a few seconds after it was placed, and takes away those that sank into
   * the ground; their model is not asked for again, so the next one may be tried. Without an answer it asks
   * a few times more; then the object stays, and counts as not checked.
   */
  function checkHeights() {
    if (!sim.readHeight) return;
    const startedOn = connection;
    const startedAt = epoch;
    for (const part of (current?.items || []).flatMap(present)) {
      if (part.checkAtMs > now()) continue;
      part.checkAtMs = Infinity;
      part.heightReads += 1;
      const { id, title } = part;
      Promise.resolve(sim.readHeight(id)).then((feet) => {
        if (startedOn !== connection) return;
        if (!Number.isFinite(feet)) {
          if (part.id === id && part.heightReads < MAX_HEIGHT_READS) part.checkAtMs = now() + heightCheckMs;
          return;
        }
        if (feet >= -UNDERGROUND_FT) {
          if (part.id === id) part.height = feet;
          return;
        }
        // An object that was taken away meanwhile says nothing about its model.
        if (startedAt !== epoch || part.id !== id) return;
        placer.bury(title);
        part.id = null;
        sim.removeObject(id);
        onChange();
      }).catch(() => {});
    }
  }

  async function step(position) {
    // The answer that gave a position also has the layout, so it is not asked for twice.
    let fetched = null;
    const unplaced = toLocate();
    if (unplaced) {
      const before = epoch;
      fetched = await locate(unplaced);
      if (before !== epoch) return;
    }
    const airport = targetAirport(latest || position);
    if (current && current.airport !== airport) clear();
    // The wait after a failure is for that airport only.
    if (noLayout && noLayout !== airport?.icao) {
      noLayout = '';
      retryAtMs = 0;
    }
    if (!airport) {
      setMessage(idleMessage());
      return;
    }
    const startedAt = epoch;
    if (!current) {
      if (now() < retryAtMs) return;
      setMessage(`Reading the layout of ${airport.icao} from the sim.`);
      const layout = fetched?.icao === airport.icao ? fetched : await sim.requestAirportLayout(airport.icao);
      // The aircraft may have gone elsewhere while the sim was answering.
      if (startedAt !== epoch || targetAirport(latest) !== airport) return;
      if (!layout) {
        retryAtMs = now() + LAYOUT_RETRY_MS;
        noLayout = airport.icao;
        setMessage(`The sim did not give the layout of ${airport.icao}. Trying again shortly.`);
        return;
      }
      const scene = buildNotamScene(airport, layout);
      current = { airport, skipped: scene.skipped, items: scene.items.map((item) => ({ ...item, parts: item.objects.map(toPart) })) };
      noLayout = '';
    }
    let held = 0;
    for (const item of current.items) {
      if (!due(item).length) continue;
      if (tooClose(item)) {
        held += 1;
        continue;
      }
      const heldBack = await placeItem(item, startedAt);
      if (startedAt !== epoch) return;
      if (heldBack) held += 1;
      onChange();
    }
    const waiting = current.items.flatMap(missing).filter((p) => p.unanswered);
    if (held) setMessage(`${held} notice${held === 1 ? '' : 's'} held back because your aircraft is close.`);
    else if (current.items.some((i) => cameClose(missing(i)))) setMessage('Some objects are held back because your aircraft came close; trying again shortly.');
    else if (waiting.some((p) => p.simError)) setMessage('The sim could not create some objects yet. Trying again shortly.');
    else setMessage(waiting.length ? 'The sim has not answered for some objects yet. Trying again shortly.' : '');
  }

  // Only a creation that was taken back for the clearance waits with no unanswered try.
  const cameClose = (parts) => parts.some((p) => !p.unanswered && p.retryAtMs > now());

  /** Why these parts will not be asked for again. */
  function lostReason(parts) {
    if (parts.some((p) => p.removed > MAX_REPLACEMENTS)) return 'the sim keeps removing its objects';
    const gaveUp = parts.find((p) => p.unanswered > MAX_UNANSWERED);
    if (gaveUp) return `${gaveUp.simError ? simTrouble(gaveUp.simError) : 'the sim did not answer'}; switch off and on to try again`;
    if (parts.some((p) => placer.isBuried(p.object))) return 'its objects ended up below the ground';
    return 'the sim refused the models';
  }

  /** Why a notice is not completely in the sim; empty when nothing is known to be wrong. */
  function shortfall(item) {
    const waiting = missing(item);
    const lost = item.parts.filter((p) => p.id === null && !waiting.includes(p));
    const reasons = item.note ? [item.note] : [];
    if (lost.length) reasons.push(lost.length === item.parts.length ? lostReason(lost) : `${lost.length} of its ${item.parts.length} objects left out: ${lostReason(lost)}`);
    const late = waiting.find((p) => p.unanswered);
    if (late) reasons.push(late.simError ? `${simTrouble(late.simError)}; trying again shortly` : 'the sim has not answered for some objects yet');
    else if (waiting.length && latest && tooClose(item)) reasons.push('held back because your aircraft is close');
    else if (cameClose(waiting)) reasons.push('held back because your aircraft came close; trying again shortly');
    return reasons;
  }

  /** Nothing of it is in the sim, and only the aircraft's clearance is the reason for now. */
  function isHeldBack(item) {
    const waiting = missing(item);
    if (present(item).length || !waiting.length || waiting.some((p) => p.unanswered)) return false;
    return Boolean(latest && tooClose(item)) || cameClose(waiting);
  }

  // Nothing of these is in the sim, and nothing more will be asked for.
  const isLost = (item) => !present(item).length && !missing(item).length;

  /** One airport's outcome, object by object, as the report needs it. */
  function describe({ airport, items, skipped }) {
    return {
      airport: airport.icao,
      notices: [
        ...items.map((item) => ({
          id: item.id,
          placed: present(item).length,
          wanted: item.parts.length,
          reason: shortfall(item).join('; ') || (present(item).length ? '' : 'not placed yet')
        })),
        ...skipped.filter((s) => !s.partial).map(({ id, reason }) => ({ id, placed: 0, wanted: 0, reason }))
      ],
      objects: items.flatMap((item) => present(item).map((p) => ({ notice: item.id, role: p.object.role, model: p.title, heightChecked: p.height !== null })))
    };
  }

  function stop() {
    enabled = false;
    clear();
  }

  return {
    /** Feed every position sample; work happens at most once per `tickMs`. */
    async onPosition(position) {
      if (!Number.isFinite(position?.lat) || !Number.isFinite(position?.lon)) return;
      latest = position;
      if (!enabled) return;
      // Left the shown airport: take its objects away at once, also while some are still being asked for.
      if (current && targetAirport(position) !== current.airport) {
        clear();
        onChange();
      }
      checkHeights();
      if (working || airports.length === 0 || now() - lastTickMs < tickMs) return;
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
      const next = (Array.isArray(briefing) ? briefing : []).filter((a) => a?.icao);
      const key = JSON.stringify(next);
      if (key === briefingKey) return;
      clear();
      last = null;
      lookups.clear();
      briefingKey = key;
      airports = next.map((a) => (hasPosition(a) ? { ...a } : { ...a, lat: null, lon: null, ...known.get(a.icao) }));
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
    /** The sim removed an object, so it is missing again. A restarted flight drops them all. */
    onObjectRemoved(id) {
      const item = current?.items.find((i) => i.parts.some((p) => p.id === id));
      if (!item) return;
      const part = item.parts.find((p) => p.id === id);
      part.id = null;
      part.removed += 1;
      onChange();
    },
    /** The connection is gone, and the objects with it. */
    onDisconnect() {
      connection += 1;
      hasCreated = false;
      // Forgotten without removing: the ids mean nothing on another connection.
      if (current) last = describe(current);
      current = null;
      lookups.clear();
      clear();
      placer.reset();
      message = idleMessage();
    },
    stop,
    /**
     * For closing the program: switches off, removes everything and waits for the answers the sim still
     * owes, removing each object as it arrives, but never longer than `timeoutMs`. Resolves true when the
     * sim was given objects to remove.
     */
    async shutdown(timeoutMs) {
      stop();
      if (outstanding.size) {
        let timer;
        await Promise.race([
          Promise.allSettled([...outstanding]),
          new Promise((resolve) => { timer = setTimeout(resolve, timeoutMs); })
        ]);
        clearTimeout(timer);
      }
      return hasCreated;
    },
    getSnapshot() {
      const items = current?.items || [];
      // A half-placed notice counts as shown: its objects are in the sim.
      const placed = items.filter((i) => present(i).length);
      const partial = placed.map((i) => ({ id: i.id, reason: shortfall(i).join('; ') })).filter((i) => i.reason);
      const notShown = [
        ...(current?.skipped || []).filter((s) => !s.partial),
        ...items.filter(isLost).map((i) => ({ id: i.id, reason: lostReason(i.parts) })),
        ...items.filter(isHeldBack).map((i) => ({ id: i.id, reason: shortfall(i).join('; ') }))
      ].map(({ id, reason }) => ({ id, reason }));
      const unreadable = enabled && trouble();
      return {
        ...(unreadable && { trouble: unreadable }),
        enabled,
        airport: current?.airport.icao || '',
        message,
        objects: items.flatMap(present).length,
        shown: placed.map((i) => i.id),
        partial,
        notShown,
        missingModels: placer.missing(),
        underground: placer.underground()
      };
    },
    /**
     * For the report: the airport shown now, else the one the aircraft is at, else the one shown last.
     * `outcome` is null when nothing was worked out for it.
     */
    getReport() {
      const near = latest && nearest(latest);
      const here = near && near.d <= REMOVE_BEYOND_M ? near.a.icao : '';
      const outcome = current ? describe(current) : (last && (!here || last.airport === here) ? last : null);
      return {
        airport: outcome?.airport || here,
        outcome,
        problem: noLayout ? 'the sim did not give the airport layout' : '',
        switchedOn: enabled,
        missingModels: placer.missing(),
        underground: placer.underground()
      };
    }
  };
}
