/**
 * Turns the NOTAMs of one airport into objects to place in the sim, using the airport layout the sim
 * itself reports (see airport-network.js).
 *
 * Open pavement always wins: a barrier row or vehicle that would come too close to a taxiway, stand
 * lead-in or runway that is not part of the closure is moved further into the closed section, or left out.
 */
import { PATH, adjacency, along, bearing, buildNetwork, distance, distanceToLine, isClear, move, runwayEnd, shortest, toLatLon, toLocal, traceTaxiway } from './airport-network.js';
import { readNotamPlaces, runwayId } from './notam-places.js';

/** Upper limit for one airport, to stay easy on the sim. */
export const MAX_SCENE_OBJECTS = 100;
const BARRIER_SPACING_M = 5; // Both barrier models are 5 m long, so a row has no gaps.
const MAX_ROW = 5;
const POINT_CLEARANCE_M = 12;
const MAX_POINT_DISTANCE_M = 8000;
// How far into a side taxiway a barrier row may stand.
const SIDE_REACH_M = 150;
const TOWER_SPACING_M = 45;
const MAX_TOWERS = 14;
const WORK_GROUP_SPACING_M = 100;
const MAX_WORK_GROUPS = 6;
// Half the space each object needs around it, metres.
const ROOM_M = { LIGHT_TOWER: 2, EXCAVATOR: 5, WORKS_VEHICLE: 4, VEHICLE: 4, CRANE: 5, MATERIALS: 5, CREW: 1.5 };

// ---------- Objects ----------

/** A row of barriers across `heading`, with a vehicle parked side-on behind it. */
function barrierRow(at, heading, count, vehicle, behindM = 9) {
  const across = heading + 90;
  const objects = [];
  for (let i = 0; i < count; i += 1) {
    objects.push({ role: 'BARRIER', at: move(at, across, (i - (count - 1) / 2) * BARRIER_SPACING_M), heading: across });
  }
  objects.push({ role: vehicle, at: move(at, heading, behindM), heading: across });
  return objects;
}

/** True when the segment p-q crosses the segment a-b. */
function crosses(p, q, a, b) {
  const side = (u, v, w) => (v.x - u.x) * (w.z - u.z) - (v.z - u.z) * (w.x - u.x);
  return side(p, q, a) * side(p, q, b) <= 0 && side(a, b, p) * side(a, b, q) <= 0;
}

/**
 * Closes the taxiways that join the closed part between its two ends, each with a row across its neck:
 * the first spot where every line of that taxiway leading in from open pavement is cut.
 * A taxiway that continues on the other side is left open, because traffic may still cross there.
 */
function closeSideTaxiways(net, trace, innerIds, vehicle) {
  const closed = new Set(trace.segments);
  const open = net.taxi.filter((s) => s.type !== PATH.PARKING && !closed.has(s));
  const nodes = adjacency(open);
  const inner = new Set(innerIds);
  const { points } = net.layout;
  const groups = new Map();
  innerIds.forEach((id) => {
    const at = trace.ids.indexOf(id);
    const [before, after] = [points[trace.ids[at - 1]], points[trace.ids[at + 1]]];
    for (const { to, segment } of nodes.get(id) || []) {
      const turn = (after.x - before.x) * (points[to].z - points[id].z) - (after.z - before.z) * (points[to].x - points[id].x);
      const key = segment.name || `#${id}`;
      if (!groups.has(key)) groups.set(key, { name: segment.name, ids: new Set(), sides: new Set() });
      groups.get(key).ids.add(id);
      groups.get(key).sides.add(Math.sign(turn));
    }
  });

  const objects = [];
  const notes = [];
  const passable = new Set();
  for (const { name, ids, sides } of groups.values()) {
    const label = name || 'an unnamed taxiway';
    if (sides.size > 1) {
      notes.push(`${label} crosses the closed part and was left open`);
      for (const s of open) if (s.name === name) passable.add(s);
      continue;
    }
    const own = (s) => !s.name || s.name === name;
    const isOutside = (id) => !inner.has(id) && ((nodes.get(id) || []).some(({ segment }) => !own(segment)) || trace.ids.includes(id)
      || Math.min(...[...ids].map((from) => distance(points[id], points[from]))) > SIDE_REACH_M);
    const { dist, via } = shortest(nodes, [...ids]);
    if (![...dist.keys()].some(isOutside)) continue; // A dead end needs no barrier.
    const steps = [...via].filter(([, v]) => own(v.segment) && dist.get(v.from) < SIDE_REACH_M).sort((a, b) => dist.get(a[1].from) - dist.get(b[1].from));
    const ignore = new Set([...closed, ...open.filter(own)]);
    const width = Math.max(...steps.map(([, v]) => v.segment.width), 0) || 20;
    const count = Math.max(2, Math.min(MAX_ROW, Math.floor(width / BARRIER_SPACING_M)));
    const half = (count * BARRIER_SPACING_M) / 2;
    let row = null;
    for (const [to, v] of steps) {
      const heading = bearing(points[v.from], points[to]);
      for (let metres = 2; metres < v.segment.length && !row; metres += 4) {
        const at = move(points[v.from], heading, metres);
        const [left, right] = [move(at, heading - 90, half + 2), move(at, heading + 90, half + 2)];
        const cut = new Set(open.filter((s) => crosses(left, right, s.a, s.b)));
        const reached = shortest(adjacency(open.filter((s) => !cut.has(s))), [...ids]).dist;
        if ([...reached.keys()].some(isOutside)) continue;
        // Stay off the closed taxiway itself, so the row reads as closing the side entrance.
        if (trace.segments.some((s) => distanceToLine(at, s.a, s.b) < 15) || !isClear(net, at, half, { ignore })) continue;
        row = barrierRow(at, heading + 180, count, vehicle).filter((o) => o.role === 'BARRIER');
      }
      if (row) break;
    }
    if (row) objects.push(...row);
    else notes.push(`no safe spot to close ${label}`);
  }
  return { objects, notes, passable };
}

/**
 * Makes a closure with works look like one: floodlight towers along alternating sides, so the whole
 * closed part is lit at night, and groups of machines, materials and crew between them.
 */
function workSite(line, from, to, widthM, clear) {
  const objects = [];
  const edge = Math.max(6, Math.min(14, widthM / 2 - 2));
  const place = (role, metres, side, turn) => {
    // Step aside along the taxiway when something already stands there.
    for (const shift of [0, 5, -5, 10, -10]) {
      const spot = along(line, Math.min(to, Math.max(from, metres + shift)));
      if (!spot) return;
      const at = move(spot.at, spot.heading + 90, side);
      const free = objects.every((o) => distance(o.at, at) >= ROOM_M[o.role] + ROOM_M[role]);
      if (!free || !clear(at, ROOM_M[role])) continue;
      objects.push({ role, at, heading: spot.heading + turn });
      return;
    }
  };
  const usable = to - from;
  const towers = Math.min(MAX_TOWERS, Math.max(1, Math.round((usable - 20) / TOWER_SPACING_M) + 1));
  for (let i = 0; i < towers; i += 1) {
    const side = i % 2 ? 1 : -1;
    const metres = towers === 1 ? from + usable / 2 : from + 16 + ((usable - 32) * i) / (towers - 1);
    // The lamps face the model's front, so turn it towards the middle.
    place('LIGHT_TOWER', metres, side * edge, side > 0 ? -90 : 90);
  }
  const groups = Math.min(MAX_WORK_GROUPS, Math.floor((usable - 20) / WORK_GROUP_SPACING_M));
  const kinds = [
    [['EXCAVATOR', -7, -2, 35], ['MATERIALS', 5, 3, 10], ['CREW', -1, 5, 200]],
    [['WORKS_VEHICLE', -7, 2, 20], ['VEHICLE', 8, -4, 5], ['CREW', 1, -4, 60]],
    [['CRANE', -9, 3, 0], ['MATERIALS', 6, -3, 80], ['VEHICLE', 15, 4, 185]]
  ];
  for (let i = 0; i < groups; i += 1) {
    const middle = from + (usable * (i + 0.5)) / groups;
    for (const [role, ahead, side, turn] of kinds[i % kinds.length]) place(role, middle + ahead, side, turn);
  }
  return objects;
}

function closeTaxiway(net, place, vehicle) {
  const trace = traceTaxiway(net, place);
  if (trace.reason) return trace;
  const { segments, line } = trace;
  const total = segments.reduce((sum, s) => sum + s.length, 0);
  const width = Math.max(...segments.map((s) => s.width), 0) || 20;
  const count = Math.max(2, Math.min(MAX_ROW, Math.floor(width / BARRIER_SPACING_M)));
  const radius = (count * BARRIER_SPACING_M) / 2;
  const ignore = new Set(segments);
  const objects = [];
  const ends = [0, total];
  for (const [i, from] of [line, [...line].reverse()].entries()) {
    // Slide in from each end until the row is clear of everything that stays open.
    for (let metres = 15; metres + 12 < total / 2; metres += 5) {
      const spot = along(from, metres);
      if (!spot || !isClear(net, spot.at, radius, { ignore }) || !isClear(net, move(spot.at, spot.heading, 9), 5, { ignore })) continue;
      objects.push(...barrierRow(spot.at, spot.heading, count, vehicle));
      ends[i] = i ? total - metres : metres;
      break;
    }
  }
  if (objects.length === 0) return { reason: `no spot on ${place.name} that keeps the open taxiways free` };

  let reached = 0;
  const innerIds = trace.ids.filter((id, i) => {
    if (i) reached += distance(line[i - 1], line[i]);
    return i > 0 && i < line.length - 1 && reached > ends[0] && reached < ends[1];
  });
  const side = closeSideTaxiways(net, trace, innerIds, vehicle);
  objects.push(...side.objects);
  let extras = [];
  if (vehicle === 'WORKS_VEHICLE') {
    // Side taxiways that are now closed no longer count as open pavement; one left open still does.
    const joined = new Set(innerIds);
    const names = new Set(net.taxi.filter((s) => joined.has(s.start) || joined.has(s.end)).map((s) => s.name));
    const quiet = new Set(net.taxi.filter((s) => ignore.has(s) || (names.has(s.name) && s.name !== place.name && !side.passable.has(s))));
    const lane = Math.min(...segments.map((s) => s.width || 20));
    extras = workSite(line, ends[0] + 12, ends[1] - 12, lane, (at, radius) => isClear(net, at, radius, { ignore: quiet, ignoreParking: true }));
  }
  return { objects, extras, notes: side.notes, area: line };
}

function closeRunway(net, place, vehicle, plannedRunway) {
  const end = runwayEnd(net, place.ends[0]);
  if (!end) return { reason: `runway ${place.ends[0]} is not in this scenery` };
  const { runway } = end;
  if (plannedRunway && [runway.primary, runway.secondary].includes(plannedRunway)) {
    return { reason: `your SimBrief plan uses runway ${plannedRunway}, so it stays clear` };
  }
  const objects = [];
  const length = distance(runway.a, runway.b);
  const ends = [0, length];
  for (const [i, [start, heading]] of [[runway.a, runway.heading], [runway.b, runway.heading + 180]].entries()) {
    for (let metres = 100; metres < Math.min(700, length / 2 - 50); metres += 25) {
      const at = move(start, heading, metres);
      if (!isClear(net, at, (MAX_ROW * BARRIER_SPACING_M) / 2 + 8, { ignoreRunway: runway })) continue;
      objects.push(...barrierRow(at, heading, MAX_ROW, vehicle));
      ends[i] = i ? length - metres : metres;
      break;
    }
  }
  if (objects.length === 0) return { reason: 'no spot on the runway that keeps the open taxiways free' };
  const extras = vehicle === 'WORKS_VEHICLE'
    ? workSite([runway.a, runway.b], ends[0] + 12, ends[1] - 12, runway.half * 2, (at, radius) => isClear(net, at, radius, { ignoreRunway: runway }))
    : [];
  return { objects, extras, area: [runway.a, runway.b] };
}

const letterIndex = (letter) => (letter ? letter.charCodeAt(0) - 65 + 12 : 0);

function findStand(layout, id) {
  const m = /^([A-Z]?)(\d+)([A-Z]?)$/.exec(id);
  if (!m) return null;
  const sameNumber = (layout.parkings || []).filter((p) => p && p.number === Number(m[2]) && (p.suffix >= 12 ? p.suffix : 0) === letterIndex(m[3]));
  // Without a letter, prefer stands that have none; otherwise accept the only stand with that number.
  const exact = sameNumber.filter((p) => (m[1] ? p.name === letterIndex(m[1]) : p.name < 12));
  const found = exact.length || m[1] ? exact : sameNumber;
  return found.length === 1 ? found[0] : null;
}

function closeStand(net, place, vehicle) {
  const stand = findStand(net.layout, place.id);
  if (!stand) return { reason: `stand ${place.id} is not in this scenery, or not unique` };
  const count = Math.max(2, Math.min(MAX_ROW, Math.floor((stand.radius || 15) / BARRIER_SPACING_M)));
  if (!isClear(net, stand, (count * BARRIER_SPACING_M) / 2, { ignoreParking: true })) return { reason: `stand ${place.id} is too close to an open taxiway` };
  return { objects: barrierRow(stand, stand.headingDeg || 0, count, vehicle, 7), area: [stand] };
}

function placePoint(net, place, roles) {
  let at;
  if (place.type === 'THRESHOLD') {
    const end = runwayEnd(net, place.runway);
    if (!end) return { reason: `runway ${place.runway} is not in this scenery` };
    at = move(move(end.at, end.heading, place.beyondM), end.heading + 90, place.rightM);
  } else {
    at = toLocal(net.layout, place.lat, place.lon);
  }
  if (Math.hypot(at.x, at.z) > MAX_POINT_DISTANCE_M) return { reason: 'too far from the airport to be seen' };
  const objects = roles.map((role, i) => ({ role, at: move(at, 90, i * 12), heading: 45 }));
  if (!objects.every((o) => isClear(net, o.at, POINT_CLEARANCE_M))) return { reason: 'too close to an open taxiway or runway' };
  return { objects, area: [at] };
}

function buildPlace(net, notam, place, plannedRunway) {
  const works = notam.kind === 'WORKS' || /\b(?:WIP|WORKS?|CONSTRUCTION|MAINT)\b/i.test(notam.text);
  const vehicle = works ? 'WORKS_VEHICLE' : 'VEHICLE';
  if (place.type === 'TAXIWAY') return closeTaxiway(net, place, vehicle);
  if (place.type === 'RUNWAY') return closeRunway(net, place, vehicle, runwayId(plannedRunway));
  if (place.type === 'STAND') return closeStand(net, place, vehicle);
  return placePoint(net, place, notam.kind === 'OBSTACLE' ? ['CRANE'] : ['WORKS_VEHICLE', 'VEHICLE']);
}

/**
 * @param {{highlights: object[], plannedRunway?: string}} airport one entry of the NOTAM briefing
 * @returns {{items: Array<{id, kind, objects, area}>, skipped: Array<{id, reason}>}} objects carry
 *   role, lat, lon and true heading; area is the closed line, used to keep clear of the user.
 */
export function buildNotamScene(airport, layout, { limit = MAX_SCENE_OBJECTS } = {}) {
  const net = buildNetwork(layout);
  const items = [];
  const skipped = [];
  let count = 0;
  for (const notam of airport.highlights || []) {
    if (notam.timing === 'CHECK') skipped.push({ id: notam.id, reason: 'its hours need checking' });
    if (notam.timing !== 'ACTIVE') continue;
    const { places, reason } = readNotamPlaces(notam);
    const results = places.map((place) => buildPlace(net, notam, place, airport.plannedRunway));
    const objects = results.flatMap((r) => r.objects || []);
    if (objects.length === 0) {
      skipped.push({ id: notam.id, reason: reason || results.map((r) => r.reason).join('; ') });
      continue;
    }
    if (count + objects.length > limit) {
      skipped.push({ id: notam.id, reason: 'object limit reached' });
      continue;
    }
    count += objects.length;
    const notes = results.flatMap((r) => r.notes || []);
    if (notes.length) skipped.push({ id: notam.id, reason: notes.join('; ') });
    items.push({
      id: notam.id,
      kind: notam.kind,
      objects,
      extras: results.flatMap((r) => r.extras || []),
      area: results.flatMap((r) => r.area || []).map((p) => toLatLon(layout, p))
    });
  }
  // Barriers of every notice come first; lights and equipment share what is left of the limit.
  return {
    items: items.map(({ extras, ...item }) => {
      const added = extras.slice(0, Math.max(0, limit - count));
      count += added.length;
      return { ...item, objects: [...item.objects, ...added].map((o) => ({ role: o.role, ...toLatLon(layout, o.at), heading: (o.heading % 360 + 360) % 360 })) };
    }),
    skipped
  };
}
