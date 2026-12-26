/**
 * Runs the random ground event of the armed flight: waits for the right moment, finds a spot on the
 * airport's own layout, sends the ACARS message, places the objects and takes them away again.
 *
 * Safety rules: nothing is placed close to the pilot's aircraft, nothing appears on a runway the pilot
 * is lined up on or within 3 NM of landing on, and only objects created here are ever removed.
 */
import { distanceToLine, toLocal } from '../engine/airport-network.js';
import { GROUND_EVENTS, groundEventClearedMessage, groundEventMessage, pickAirliners } from '../engine/ground-events.js';
import { planGroundScene } from '../engine/ground-scenes.js';
import { MAX_SCENE_OBJECTS } from '../engine/notam-scene.js';
import { seededRng } from '../engine/decision-provider.js';
import { createObjectPlacer } from './scene-objects.mjs';
import { REMOVE_BEYOND_M, SHOW_WITHIN_M } from './notam-scene.mjs';

const MAX_AGL_FT = 6000;
const TICK_MS = 2000;
const LAYOUT_RETRY_MS = 15000;
const MAX_LAYOUT_TRIES = 4;
const MAX_REPLACEMENTS = 3;
const MIN_SCENE_ROOM = 30;
const TAXI_CLEARANCE_M = 250;
const CLOSURE_CLEARANCE_M = 150;
const FINAL_APPROACH_M = 5600; // 3 NM
const RUNWAY_EVENT_M = 80000;
const ARRIVAL_EVENT_M = 40000;
const CLOSURE_LATEST_M = 150000;
const AIRBORNE = new Set(['CLIMB', 'CRUISE', 'DESCENT', 'APPROACH']);

const metresBetween = (a, b) => {
  const p = toLocal(a, b.lat, b.lon);
  return Math.hypot(p.x, p.z);
};

/**
 * `sim` needs isConnected(), requestAirportLayout(icao), listAircraft() -> titles, createObject(),
 * and removeObject(id). `post(message)` puts a message in the Ops inbox.
 */
export function createGroundEventController({
  sim, post = () => {}, onChange = () => {}, alternates = () => '', objectsInUse = () => 0, now = Date.now, tickMs = TICK_MS
} = {}) {
  let enabled = false;
  let flight = {};
  let armedKey = '';
  let airports = {}; // ORIG and DEST: { icao, lat, lon }
  let briefing = [];
  let plan = null; // The rolled event that has not started. Never shown to the pilot.
  let active = null;
  let message = '';
  let last = null;
  let lastTickMs = -Infinity;
  let working = false;
  let epoch = 0;
  let testCount = 0;
  // Bumped on disconnect: ids from an earlier connection mean nothing on the next one.
  let connection = 0;
  let hasCreated = false;
  // Creations the sim has not answered yet.
  const outstanding = new Set();
  const placer = createObjectPlacer(sim);

  function removeObjects() {
    epoch += 1;
    const ids = active?.ids || [];
    if (active) active.ids = [];
    for (const id of ids) sim.removeObject(id);
  }

  function finish(text = '') {
    removeObjects();
    active = null;
    message = text;
    onChange();
  }

  /** The airport with today's NOTAMs and planned runway, when the OFP has them. */
  function withBriefing(airport) {
    const entry = briefing.find((a) => a.icao === airport.icao);
    return { icao: airport.icao, lat: airport.lat, lon: airport.lon, highlights: entry?.highlights || [], plannedRunway: entry?.plannedRunway || '' };
  }

  function isDue(event, s) {
    const target = airports[event.where];
    if (!target) return false;
    if (event.where === 'ORIG') return s.onGround && s.phase === 'TAXI_OUT' && metresBetween(target, s) < SHOW_WITHIN_M;
    if (s.onGround || !AIRBORNE.has(s.phase)) return false;
    const left = metresBetween(target, s);
    if (event.kind === 'SURPRISE_CLOSURE') return s.progressPct >= event.triggerPct || (left < CLOSURE_LATEST_M && s.phase !== 'CLIMB');
    if (s.phase === 'CLIMB') return false;
    return left < (event.kind === 'RUNWAY_BLOCKED' ? RUNWAY_EVENT_M : ARRIVAL_EVENT_M);
  }

  /** @returns {Promise<string>} empty when it started, otherwise why it did not */
  async function start(event, airport, s, key) {
    const startedAt = epoch;
    const layout = await sim.requestAirportLayout(airport.icao);
    if (!enabled) return 'It was switched off.';
    if (!layout || startedAt !== epoch) return 'RETRY'; // The connection may have dropped meanwhile.
    const rng = seededRng(event.seed);
    const arriving = event.where === 'DEST';
    const scene = planGroundScene({
      kind: event.kind, airport: withBriefing(airport), layout, arriving, rng,
      user: s.onGround && metresBetween(airport, s) < SHOW_WITHIN_M ? { lat: s.lat, lon: s.lon } : null,
      limit: Math.max(MIN_SCENE_ROOM, MAX_SCENE_OBJECTS - objectsInUse())
    });
    if (scene.reason) return `No event at ${airport.icao}: ${scene.reason}.`;
    if (scene.objects.some((o) => o.role === 'AIRLINER')) {
      const titles = pickAirliners(await sim.listAircraft(), airport.icao, rng);
      if (!enabled) return 'It was switched off.';
      if (startedAt !== epoch) return 'RETRY';
      if (!titles.length) return 'No airliner models found. This event needs the FSLTL traffic models.';
      for (const o of scene.objects) if (o.role === 'AIRLINER') Object.assign(o, { titles, aircraft: true });
    }
    const minutes = GROUND_EVENTS[event.kind].minutes?.[event.severity] ?? null;
    // On arrival a blocked taxiway waits for you: its clock starts when you land.
    const fromLanding = event.kind === 'TAXIWAY_BREAKDOWN' && arriving && !s.onGround;
    active = {
      ...scene, kind: event.kind, icao: airport.icao, airport, where: event.where, minutes, fromLanding, key,
      notamId: `DX${String(1000 + (event.seed % 9000))}`,
      leftMs: minutes === null ? null : minutes * 60000,
      running: !fromLanding, state: 'WAITING', ids: [], replaced: 0
    };
    message = '';
    post(groundEventMessage(active, { flight, key, alternates: event.kind === 'RUNWAY_BLOCKED' && !s.onGround ? alternates(s) : '' }));
    onChange();
    return '';
  }

  /** Is it safe, and close enough to matter, to put the objects there now? */
  function mayPlace(s) {
    if (metresBetween(active.airport, s) > SHOW_WITHIN_M || !(s.onGround || s.aglFt < MAX_AGL_FT)) return false;
    const nearest = Math.min(...[...active.objects, ...active.area].map((p) => metresBetween(p, s)));
    if (active.runway) {
      if (!s.onGround) return nearest > FINAL_APPROACH_M;
      const at = toLocal(active.airport, s.lat, s.lon);
      const [a, b] = [active.runway.a, active.runway.b].map((p) => toLocal(active.airport, p.lat, p.lon));
      return nearest > TAXI_CLEARANCE_M && distanceToLine(at, a, b) > active.runway.half + 40;
    }
    return nearest > (active.kind === 'SURPRISE_CLOSURE' ? CLOSURE_CLEARANCE_M : TAXI_CLEARANCE_M);
  }

  async function place() {
    const startedAt = epoch;
    const startedOn = connection;
    const target = active;
    const isCurrent = () => startedAt === epoch && active === target;
    target.state = 'PLACING';
    let created = 0;
    const batch = placer.createAll(target.objects, {
      mayAsk: () => isCurrent() && mayPlace(last),
      // Each id is kept at once, so that ending the event or closing removes it without waiting for the rest.
      onCreated: (id) => {
        if (startedOn !== connection) return;
        hasCreated = true;
        created += 1;
        // The aircraft may have come close while the sim was answering.
        if (isCurrent() && mayPlace(last)) target.ids.push(id);
        else sim.removeObject(id);
      }
    });
    outstanding.add(batch);
    try {
      await batch;
    } finally {
      outstanding.delete(batch);
    }
    if (!isCurrent()) return;
    if (target.ids.length) target.state = 'PLACED';
    else if (!mayPlace(last)) target.state = 'WAITING';
    else if (created && target.replaced < MAX_REPLACEMENTS) {
      // The sim took them all away again while it was still answering.
      target.replaced += 1;
      target.state = 'WAITING';
    }
    else {
      target.state = 'FAILED';
      message = 'The sim refused the models.';
    }
    onChange();
  }

  async function step(s, sinceMs) {
    if (!active && plan && now() >= (plan.retryAtMs || 0) && isDue(plan, s)) {
      const result = await start(plan, airports[plan.where], s, armedKey);
      if (!plan) return;
      if (result === 'RETRY') {
        plan.tries = (plan.tries || 0) + 1;
        plan.retryAtMs = now() + LAYOUT_RETRY_MS;
        if (plan.tries >= MAX_LAYOUT_TRIES) plan = null;
      } else {
        plan = null; // Started, or not possible today: one chance per flight.
      }
      return;
    }
    if (!active) return;
    const away = metresBetween(active.airport, s);
    if (active.where === 'ORIG' && away > REMOVE_BEYOND_M) {
      finish();
      return;
    }
    if (!active.running && s.onGround && away < SHOW_WITHIN_M) active.running = true;
    if (active.running && active.leftMs !== null) {
      active.leftMs -= sinceMs;
      if (active.leftMs <= 0) {
        post(groundEventClearedMessage(active, { flight, key: active.key }));
        finish(`${active.place} at ${active.icao} is open again.`);
        return;
      }
    }
    if (active.state === 'WAITING' && mayPlace(s)) await place();
  }

  function stop() {
    enabled = false;
    plan = null;
    removeObjects();
    active = null;
  }

  return {
    /** Feed every position sample; work happens at most once per `tickMs`. Samples stop while paused. */
    async onSample(sample) {
      if (!Number.isFinite(sample?.lat) || !Number.isFinite(sample?.lon) || sample.paused) return;
      last = sample;
      if (!enabled || working || now() - lastTickMs < tickMs) return;
      const sinceMs = Math.min(now() - lastTickMs, 3 * tickMs);
      lastTickMs = now();
      working = true;
      try {
        await step(sample, sinceMs);
      } catch (err) {
        plan = null;
        finish(`Could not show the ground event: ${err?.message || err}`);
      } finally {
        working = false;
      }
    },
    setEnabled(value) {
      if (enabled === Boolean(value)) return;
      enabled = Boolean(value);
      if (!enabled) finish();
      else onChange();
    },
    setBriefing(list) {
      briefing = Array.isArray(list) ? list : [];
    },
    /** `event` comes from rollGroundEvent, or null for a quiet flight. Arming the same flight again changes nothing. */
    arm({ key, event, airports: where, flight: details }) {
      if (key === armedKey) return;
      if (active) finish();
      armedKey = key;
      plan = event ? { ...event } : null;
      airports = where || {};
      flight = details || {};
      message = '';
    },
    disarm() {
      armedKey = '';
      plan = null;
      if (active) finish();
    },
    /** Start one now, for testing. @returns {Promise<{ok: boolean, reason?: string}>} */
    async trigger(kind, candidates = []) {
      if (!GROUND_EVENTS[kind]) return { ok: false, reason: 'Unknown event.' };
      if (!enabled) return { ok: false, reason: 'Tick the box first.' };
      if (!sim.isConnected() || !last) return { ok: false, reason: 'The sim is not connected.' };
      if (working) return { ok: false, reason: 'Busy, try again in a moment.' };
      const s = { ...last };
      const airport = candidates.filter((a) => a?.icao && Number.isFinite(a.lat) && Number.isFinite(a.lon))
        .map((a) => ({ a, d: metresBetween(a, s) })).sort((x, y) => x.d - y.d)[0]?.a;
      if (!airport || (s.onGround && metresBetween(airport, s) > SHOW_WITHIN_M)) return { ok: false, reason: 'You are not at an airport of this flight.' };
      working = true;
      try {
        finish();
        testCount += 1;
        const where = s.onGround ? 'ORIG' : 'DEST';
        const event = { kind, severity: 'moderate', where, triggerPct: 0, seed: Math.floor(Math.random() * 1e9) };
        const result = await start(event, airport, s, `${armedKey || 'test'}:TEST-${now()}-${testCount}`);
        if (result) return { ok: false, reason: result === 'RETRY' ? `The sim did not give the layout of ${airport.icao}. Try again.` : result };
        if (mayPlace(s)) await place();
        return { ok: true };
      } catch (err) {
        finish();
        return { ok: false, reason: String(err?.message || err) };
      } finally {
        working = false;
      }
    },
    /** Take the current event away early. */
    clearNow() {
      if (active) finish(`${active.place} at ${active.icao} was cleared by you.`);
    },
    /** The sim removed an object; a restarted flight drops them all, so place them again. */
    onObjectRemoved(id) {
      if (!active?.ids.includes(id)) return;
      active.ids = active.ids.filter((other) => other !== id);
      if (active.ids.length || active.state !== 'PLACED') return;
      active.replaced += 1;
      active.state = active.replaced <= MAX_REPLACEMENTS ? 'WAITING' : 'FAILED';
      onChange();
    },
    /** The connection is gone and the objects with it; the event itself goes on when it returns. */
    onDisconnect() {
      epoch += 1;
      connection += 1;
      hasCreated = false;
      placer.reset();
      last = null;
      if (active) {
        active.ids = [];
        if (active.state === 'PLACED' || active.state === 'PLACING') active.state = 'WAITING';
      }
    },
    stop,
    /** For closing the bridge: as NOTAM objects do it, see createNotamSceneController(). */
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
      return {
        enabled,
        message,
        active: active && {
          kind: active.kind, label: GROUND_EVENTS[active.kind].label, place: active.place, airport: active.icao,
          state: active.state, objects: active.ids.length,
          minutesLeft: active.leftMs === null ? null : Math.ceil(active.leftMs / 60000), running: active.running
        }
      };
    }
  };
}
