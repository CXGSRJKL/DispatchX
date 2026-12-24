/**
 * Finds a safe and believable spot for a random ground event on one airport's own taxiway map:
 * a broken-down airliner on a taxiway, a disabled aircraft on a runway, or a surprise closure.
 *
 * The rule for anything on a taxiway: every stand and runway end that could be reached before must
 * still be reachable, so there is always another way round.
 */
import { PATH, adjacency, along, buildNetwork, distance, distanceToLine, move, runwayEnd, shortest, toLatLon, toLocal, traceTaxiway } from './airport-network.js';
import { readNotamPlaces, runwayId } from './notam-places.js';
import { MAX_SCENE_OBJECTS, buildNotamScene } from './notam-scene.js';

const AIRCRAFT_HALF_LENGTH_M = 22;
const WINGTIP_ROOM_M = 40; // Centreline to centreline: two half spans of a narrowbody and some margin.
const START_CLEARANCE_M = 400; // From the pilot's own aircraft when the event starts.
const RUNWAY_ROOM_M = 170; // Keeps runway exits and holding points usable.
const STAND_ROOM_M = 45;
const MAX_DETOUR_M = 5000;
const MIN_LANE_M = 18;
const ROUTE_STEP_M = 30;
const MIN_OTHER_RUNWAY_M = 1800;
const CLOSURE_M = [200, 900];
const TAXIWAY_NAME = /^[A-Z]{1,2}\d{0,2}$/;

const spin = (deg) => (deg % 360 + 360) % 360;
const pick = (list, rng) => list[Math.min(list.length - 1, Math.floor(rng() * list.length))];

function shuffle(list, rng) {
  const out = [...list];
  for (let i = out.length - 1; i > 0; i -= 1) {
    const j = Math.floor(rng() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

// ---------- What is open today ----------

/** The taxiways and runways left after the closures in the real NOTAMs. */
function readAirport(layout, airport) {
  const net = buildNetwork(layout);
  const closed = new Set();
  const closedRunways = new Set();
  for (const notam of airport.highlights || []) {
    if (notam.timing !== 'ACTIVE') continue;
    for (const place of readNotamPlaces(notam).places) {
      if (place.type === 'TAXIWAY') for (const s of traceTaxiway(net, place).segments || []) closed.add(s);
      if (place.type === 'RUNWAY') closedRunways.add(runwayEnd(net, place.ends[0])?.runway);
    }
  }
  const open = net.taxi.filter((s) => s.type !== PATH.PARKING && s.type !== PATH.CLOSED && !closed.has(s));
  const runways = net.runways.filter((r) => !closedRunways.has(r));
  const nodes = adjacency(open);
  const stands = net.taxi
    .filter((s) => s.type === PATH.PARKING && nodes.has(s.start) && (s.b.radius || 0) >= 14)
    .map((s) => ({ node: s.start, at: s.b, radius: s.b.radius }));
  const field = { net, open, nodes, runways, stands };
  // Every place that must stay reachable: the stands and both ends of each open runway.
  field.wanted = [
    ...stands.map((s) => s.node),
    ...runways.flatMap((r) => [r.primary, r.secondary]).map((id) => thresholdNode(field, runwayEnd(net, id)))
  ].filter((id) => id !== null);
  return field;
}

function nearestNode(field, p, withinM) {
  let best = null;
  for (const id of field.nodes.keys()) {
    const d = distance(field.net.layout.points[id], p);
    if (d <= withinM && (!best || d < best.d)) best = { id, d };
  }
  return best?.id ?? null;
}

const runwayLength = (r) => distance(r.a, r.b);

/** The planned runway end, or an end of the longest open runway when the plan does not name one. */
function chooseRunway(field, planned, rng) {
  const end = runwayEnd(field.net, runwayId(planned));
  if (end && field.runways.includes(end.runway)) return end;
  const longest = [...field.runways].sort((a, b) => runwayLength(b) - runwayLength(a))[0];
  return longest ? runwayEnd(field.net, rng() < 0.5 ? longest.primary : longest.secondary) : null;
}

function thresholdNode(field, end) {
  return end ? nearestNode(field, end.at, 300) : null;
}

/** Where an aircraft that landed on this runway end usually leaves it: about 60 % along. */
function exitNode(field, end) {
  const length = runwayLength(end.runway);
  const { points } = field.net.layout;
  const exits = [...field.nodes.keys()]
    .filter((id) => distanceToLine(points[id], end.runway.a, end.runway.b) <= end.runway.half + 15)
    .map((id) => ({ id, off: Math.abs(distance(points[id], end.at) / length - 0.6) }))
    .sort((a, b) => a.off - b.off);
  return exits[0]?.id ?? nearestNode(field, move(end.at, end.heading, length * 0.6), 250);
}

/** The usual taxi route: stand to runway before take-off, runway to a stand after landing. */
function taxiRoute(field, { arriving, userAt, planned, rng }) {
  const end = chooseRunway(field, planned, rng);
  if (!end) return null;
  const from = arriving ? exitNode(field, end) : nearestNode(field, userAt, 400);
  if (from === null) return null;
  const { dist, via } = shortest(field.nodes, [from]);
  let to = null;
  if (arriving) {
    const stands = field.stands.filter((s) => s.radius >= 18 && dist.get(s.node) > 500);
    to = stands.length ? pick(stands, rng).node : null;
  } else {
    to = thresholdNode(field, end);
  }
  if (to === null || !dist.has(to)) return null;
  const ids = [to];
  while (via.has(ids[0])) ids.unshift(via.get(ids[0]).from);
  return { end, from, to, length: dist.get(to), line: ids.map((id) => field.net.layout.points[id]) };
}

// ---------- Another way round ----------

function reach(nodes, from) {
  const seen = new Set([from]);
  const queue = [from];
  while (queue.length) {
    for (const { to } of nodes.get(queue.pop()) || []) {
      if (seen.has(to)) continue;
      seen.add(to);
      queue.push(to);
    }
  }
  return seen;
}

/** True when closing `blocked` cuts off no stand and no runway end. */
function leavesWayRound(field, blocked, from) {
  const before = reach(field.nodes, from);
  const after = reach(adjacency(field.open.filter((s) => !blocked.has(s))), from);
  return field.wanted.every((id) => !before.has(id) || after.has(id));
}

function lineGap(a, b, c, d) {
  const side = (u, v, w) => (v.x - u.x) * (w.z - u.z) - (v.z - u.z) * (w.x - u.x);
  if (side(a, b, c) * side(a, b, d) < 0 && side(c, d, a) * side(c, d, b) < 0) return 0;
  return Math.min(distanceToLine(a, c, d), distanceToLine(b, c, d), distanceToLine(c, a, b), distanceToLine(d, a, b));
}

/** "TWY E NEAR E4" for a spot on the map. */
function describe(field, p, name) {
  const near = field.open
    .filter((s) => s.name && s.name !== name && TAXIWAY_NAME.test(s.name))
    .map((s) => ({ name: s.name, d: distanceToLine(p, s.a, s.b) }))
    .sort((a, b) => a.d - b.d)[0];
  return `TWY ${name}${near && near.d < 400 ? ` NEAR ${near.name}` : ''}`;
}

const runwayName = (r) => [r.primary, r.secondary].filter(Boolean).join('/');

// ---------- The three events ----------

function planBreakdown(field, { arriving, userAt, planned, rng }) {
  const route = taxiRoute(field, { arriving, userAt, planned, rng });
  if (!route) return { reason: 'no taxi route to put it on' };
  const spots = [];
  for (let metres = 60; metres < route.length - 60; metres += ROUTE_STEP_M) spots.push(metres);
  let tries = 0;
  for (const metres of shuffle(spots, rng)) {
    const { at, heading } = along(route.line, metres);
    const [tail, nose] = [move(at, heading, -AIRCRAFT_HALF_LENGTH_M), move(at, heading, AIRCRAFT_HALF_LENGTH_M)];
    const lane = field.open.map((s) => ({ s, d: distanceToLine(at, s.a, s.b) })).filter(({ s, d }) => d < 1 && TAXIWAY_NAME.test(s.name))[0]?.s;
    if (!lane || lane.width < MIN_LANE_M) continue;
    // Only on a straight, with the whole aircraft on the taxiway.
    if ([-30, 30].some((off) => distance(along(route.line, metres + off).at, move(at, heading, off)) > 3)) continue;
    if (!arriving && userAt && distance(at, userAt) < START_CLEARANCE_M) continue;
    if (field.net.runways.some((r) => distanceToLine(at, r.a, r.b) < r.half + RUNWAY_ROOM_M)) continue;
    if (field.stands.some((s) => distance(at, s.at) < s.radius + STAND_ROOM_M)) continue;
    const blocked = new Set(field.open.filter((s) => lineGap(tail, nose, s.a, s.b) < WINGTIP_ROOM_M));
    if (!leavesWayRound(field, blocked, route.from)) continue;
    tries += 1;
    if (tries > 25) break;
    const detour = shortest(adjacency(field.open.filter((s) => !blocked.has(s))), [route.from]).dist.get(route.to);
    if (!(detour <= route.length + MAX_DETOUR_M)) continue;
    return {
      place: describe(field, at, lane.name),
      objects: [
        { role: 'AIRLINER', at, heading },
        { role: 'TUG', at: move(at, heading, 30), heading: heading + 180 },
        { role: 'FOLLOW_ME', at: move(move(at, heading, -36), heading + 90, 5), heading },
        { role: 'CREW', at: move(move(at, heading, 16), heading + 90, 9), heading: heading - 90 }
      ]
    };
  }
  return { reason: 'no spot that leaves another way round' };
}

function planRunwayBlocked(field, { planned, rng }) {
  const end = chooseRunway(field, planned, rng);
  if (!end) return { reason: 'no open runway in this scenery' };
  const { runway } = end;
  const length = runwayLength(runway);
  const first = 0.35 + rng() * 0.2;
  for (const share of [first, 0.35, 0.4, 0.45, 0.5, 0.55, 0.6]) {
    const at = move(end.at, end.heading, length * share);
    if (!field.net.runways.every((r) => r === runway || distanceToLine(at, r.a, r.b) >= r.half + 100)) continue;
    const heading = end.heading + (rng() - 0.5) * 16; // Slewed a little: it stopped with a burst tyre.
    const [front, back] = [move(at, heading, 38), move(at, heading, -44)];
    return {
      place: `RUNWAY ${runwayName(runway)}`,
      runway: { a: runway.a, b: runway.b, half: runway.half },
      otherRunway: field.runways.some((r) => r !== runway && runwayLength(r) >= MIN_OTHER_RUNWAY_M),
      objects: [
        { role: 'AIRLINER', at, heading },
        { role: 'VEHICLE', at: move(front, heading + 90, 7), heading: heading + 150 },
        { role: 'TUG', at: move(front, heading - 90, 5), heading: heading + 180 },
        { role: 'FOLLOW_ME', at: move(back, heading + 90, 6), heading },
        { role: 'VEHICLE', at: move(back, heading - 90, 6), heading: heading + 20 },
        { role: 'CREW', at: move(move(at, heading, 12), heading + 90, 11), heading: heading - 90 }
      ]
    };
  }
  return { reason: 'no spot clear of the other runways' };
}

function planClosure(field, { airport, layout, planned, rng, limit }) {
  const route = taxiRoute(field, { arriving: true, planned, rng });
  if (!route) return { reason: 'no taxi route to close' };
  const named = field.open.filter((s) => TAXIWAY_NAME.test(s.name));
  const touching = new Map(); // node -> names of the taxiways that meet there
  for (const s of named) for (const id of [s.start, s.end]) touching.set(id, (touching.get(id) || new Set()).add(s.name));
  const onRoute = new Set(named.filter((s) => route.line.some((p) => p === s.a) && route.line.some((p) => p === s.b)).map((s) => s.name));
  const names = [...new Set(named.map((s) => s.name))];
  const order = [...shuffle(names.filter((n) => onRoute.has(n)), rng), ...shuffle(names.filter((n) => !onRoute.has(n)), rng)];
  let builds = 0;
  for (const name of order) {
    const crossings = new Set(named.filter((s) => s.name === name).flatMap((s) => [s.start, s.end]).flatMap((id) => [...touching.get(id)]).filter((n) => n !== name));
    const pairs = [...crossings].flatMap((a, i) => [...crossings].slice(i + 1).map((b) => [a, b]));
    for (const [from, to] of shuffle(pairs, rng).slice(0, 12)) {
      const trace = traceTaxiway(field.net, { name, from: { taxiway: from }, to: { taxiway: to } });
      const length = (trace.segments || []).reduce((sum, s) => sum + s.length, 0);
      if (length < CLOSURE_M[0] || length > CLOSURE_M[1]) continue;
      if (!leavesWayRound(field, new Set(trace.segments), route.from)) continue;
      const text = `TWY ${name} BTN TWY ${from} AND TWY ${to} CLSD DUE WIP`;
      const scene = buildNotamScene({ icao: airport.icao, plannedRunway: planned, highlights: [{ id: 'SURPRISE', kind: 'TAXIWAY_CLOSED', timing: 'ACTIVE', text }] }, layout, { limit });
      builds += 1;
      const item = scene.items[0];
      // Both ends must have found room for a barrier row, or it would not look closed.
      if (item && item.objects.filter((o) => o.role === 'WORKS_VEHICLE').length >= 2) {
        return { place: `TWY ${name} BETWEEN ${from} AND ${to}`, placed: item.objects, area: item.area };
      }
      if (builds >= 8) return { reason: 'no section that can be closed safely' };
    }
  }
  return { reason: 'no section that can be closed safely' };
}

/**
 * @param {object} input
 * @param {'TAXIWAY_BREAKDOWN'|'RUNWAY_BLOCKED'|'SURPRISE_CLOSURE'} input.kind
 * @param {{icao: string, highlights?: object[], plannedRunway?: string}} input.airport
 * @param {boolean} input.arriving  true for the destination, false when the pilot is about to depart
 * @param {{lat: number, lon: number}|null} input.user  the pilot's aircraft when it is on this airport
 * @returns {{place, objects, area, runway?, otherRunway?}|{reason}} positions as lat, lon, heading
 */
export function planGroundScene({ kind, airport, layout, arriving = true, user = null, rng = Math.random, limit = MAX_SCENE_OBJECTS }) {
  const field = readAirport(layout, airport);
  const options = {
    airport, layout, rng, limit,
    planned: airport.plannedRunway || '',
    userAt: user ? toLocal(layout, user.lat, user.lon) : null,
    arriving: arriving || !user
  };
  const plan = kind === 'TAXIWAY_BREAKDOWN' ? planBreakdown(field, options)
    : kind === 'RUNWAY_BLOCKED' ? planRunwayBlocked(field, options)
      : planClosure(field, options);
  if (plan.reason) return plan;
  const point = (p) => toLatLon(layout, p);
  return {
    place: plan.place,
    objects: plan.placed || plan.objects.map((o) => ({ role: o.role, ...point(o.at), heading: spin(o.heading) })),
    area: plan.area || [],
    otherRunway: plan.otherRunway ?? null,
    runway: plan.runway ? { a: point(plan.runway.a), b: point(plan.runway.b), half: plan.runway.half } : null
  };
}
