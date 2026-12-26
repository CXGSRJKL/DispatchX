/**
 * Turns the NOTAMs of one airport into objects to place in the sim, using the airport layout the sim
 * itself reports (see airport-network.js).
 *
 * Open pavement always wins: a barrier row or vehicle that would come too close to a taxiway, stand
 * lead-in or runway that is not part of the closure is moved further into the closed section, or left out.
 * A route that a notice gives has to stay free. At the end, safetyCheck() looks at every object once more,
 * with its own working out of what is closed.
 */
import { ON_LINE_M, PATH, adjacency, along, bearing, buildNetwork, distance, distanceToLine, isClear, meeting, move, runwayEnd, shortest, standRadius, toLatLon, toLocal, traceTaxiway, walkBack } from './airport-network.js';
import { readNotamPlaces, runwayId } from './notam-places.js';
import { routesIn } from './notams.js';

/** Upper limit for one airport, to stay easy on the sim. */
export const MAX_SCENE_OBJECTS = 100;
const BARRIER_SPACING_M = 5; // Both barrier models are 5 m long, so a row has no gaps.
const MAX_ROW = 5;
const POINT_CLEARANCE_M = 12;
const MAX_POINT_DISTANCE_M = 8000;
// How far into a side taxiway a barrier row may stand.
const SIDE_REACH_M = 150;
// A lane that passes a barrier's end closer than this is barred too: no aircraft gets by.
const PASSING_M = 2;
const TOWER_SPACING_M = 45;
const MAX_TOWERS = 14;
const WORK_GROUP_SPACING_M = 100;
const MAX_WORK_GROUPS = 6;
// Half the space each object needs around it, metres.
const ROOM_M = { LIGHT_TOWER: 2, EXCAVATOR: 5, WORKS_VEHICLE: 4, VEHICLE: 4, CRANE: 5, MATERIALS: 5, CREW: 1.5 };
// Half of what each object covers, for the last check.
const FOOTPRINT_M = { ...ROOM_M, BARRIER: BARRIER_SPACING_M / 2 };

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

const angleBetween = (a, b) => Math.abs(((a - b + 540) % 360) - 180);
// Two joining taxiways on opposite sides this close together and this much in line are one route across.
const CROSSING_REACH_M = 40;
const CROSSING_BEND_DEG = 40;

/** Which side of the straight line from join `a` to join `b` a joining taxiway leaves to; 0 along it. */
function chordSide(points, a, b, join) {
  const [u, v] = [points[a.id], points[b.id]];
  const sine = ((v.x - u.x) * Math.cos(join.heading * Math.PI / 180) - (v.z - u.z) * Math.sin(join.heading * Math.PI / 180)) / (distance(u, v) || 1);
  return Math.abs(sine) < 0.2 ? 0 : Math.sign(sine);
}

/**
 * The names of the joining taxiways that lead across the closed part: the same name on both sides, or two
 * that are in line with each other although the name changes. `links` are the closed segments between the
 * two junctions of a crossing that does not meet the closed part in one point.
 */
function crossings(points, trace, joins) {
  const through = new Map();
  const mark = (key, label) => through.set(key, through.get(key) || label);
  const links = new Set();
  const ends = new Set([trace.ids[0], trace.ids.at(-1)]);
  for (const a of joins) {
    for (const b of joins) {
      // Where the closed part ends at a T junction, the route past it does not cross anything.
      // Where the closed line turns, the straight line from one join to the other tells the sides better.
      const opposite = a.id !== b.id && chordSide(points, a, b, a) !== 0 && chordSide(points, a, b, a) === -chordSide(points, a, b, b);
      if ((a.side === b.side && !opposite) || (a.id === b.id && ends.has(a.id))) continue;
      const sameName = a.key === b.key;
      const inLine = distance(points[a.id], points[b.id]) <= CROSSING_REACH_M && angleBetween(a.heading, b.heading + 180) <= CROSSING_BEND_DEG;
      if (!sameName && !inLine) continue;
      const label = sameName ? a.label : [a.label, b.label].sort().join(' and ');
      mark(a.key, label);
      mark(b.key, label);
      // Traffic that joins here and leaves there uses all of the pavement in between.
      const [i, j] = [trace.ids.indexOf(a.id), trace.ids.indexOf(b.id)].sort((x, y) => x - y);
      if (i !== j) {
        const between = new Set(trace.ids.slice(i, j + 1));
        for (const s of trace.segments) if (between.has(s.start) && between.has(s.end)) links.add(s);
      }
    }
  }
  return { through, links };
}

/** The part of `segment` beyond a row of barriers at `at`, on the side of its node that is still open. */
function beyondRow(segment, at, far) {
  const dx = far.x - at.x;
  const dz = far.z - at.z;
  const along = (p) => (p.x - at.x) * dx + (p.z - at.z) * dz;
  const [a, b] = [segment.a, segment.b];
  const share = along(a) / (along(a) - along(b));
  if (!(share > 0 && share < 1)) return segment;
  const cut = { x: a.x + (b.x - a.x) * share, z: a.z + (b.z - a.z) * share };
  return { ...segment, a: cut, b: far };
}

/** Where other taxiways meet the closed part at these nodes, and on which side of it. */
function sideJoins(net, trace, ids) {
  const closed = new Set(trace.segments);
  const nodes = adjacency(net.taxi.filter((s) => s.type !== PATH.PARKING && !closed.has(s)));
  const { points } = net.layout;
  const joins = [];
  if (trace.ids.length < 2) return joins;
  // Past an end, the closed line is taken to run straight on.
  const mirrored = (p, q) => ({ x: 2 * p.x - q.x, z: 2 * p.z - q.z });
  for (const id of ids) {
    const at = trace.ids.indexOf(id);
    const [previous, next] = [points[trace.ids[at - 1]], points[trace.ids[at + 1]]];
    const before = previous || mirrored(points[id], next);
    const after = next || mirrored(points[id], previous);
    for (const { to, segment } of nodes.get(id) || []) {
      const turn = (after.x - before.x) * (points[to].z - points[id].z) - (after.z - before.z) * (points[to].x - points[id].x);
      const key = segment.name || `#${id}`;
      joins.push({ id, key, label: segment.name || 'an unnamed taxiway', name: segment.name, side: Math.sign(turn), heading: bearing(points[id], points[to]) });
    }
  }
  return joins;
}

/**
 * Closes the taxiways that join the closed part between its two ends, each with a row across its neck:
 * the first spot where every line of that taxiway leading in from open pavement is cut.
 * A taxiway that leads across is left open, because traffic may still cross there.
 *
 * Every joining taxiway counts as open unless a row really closed it: `shut` holds what lies behind the
 * rows, `trimmed` what is left of a segment that a row cuts.
 */
function closeSideTaxiways(net, trace, innerIds, vehicle, { through, links }) {
  const closed = new Set(trace.segments);
  const open = net.taxi.filter((s) => s.type !== PATH.PARKING && !closed.has(s));
  const nodes = adjacency(open);
  const inner = new Set(innerIds);
  const { points } = net.layout;
  // A link that ends on a runway leads to open pavement, however short it is.
  const runwayIds = new Set((net.layout.paths || []).filter((p) => p.type === PATH.RUNWAY).flatMap((p) => [p.start, p.end]));
  const onRunway = (id) => runwayIds.has(id) || net.runways.some((r) => distanceToLine(points[id], r.a, r.b) < r.half);
  const joins = sideJoins(net, trace, innerIds);
  // A row with one of these behind it would stand across a route that stays open, or a way to a stand.
  const leadIns = new Set(net.taxi.filter((s) => s.type === PATH.PARKING).map((s) => s.start));
  const onRoute = new Set([...sideJoins(net, trace, trace.ids).filter((j) => through.has(j.key)).map((j) => j.id), ...[...links].flatMap((s) => [s.start, s.end])]);
  const ways = (id) => (nodes.get(id) || []).length + (leadIns.has(id) ? 1 : 0);
  const groups = new Map();
  for (const { key, name, label, id } of joins) {
    if (!groups.has(key)) groups.set(key, { name, label, ids: new Set() });
    groups.get(key).ids.add(id);
  }

  const objects = [];
  const notes = [];
  const shut = new Set();
  const trimmed = new Map();
  const mouths = [];
  for (const label of new Set(through.values())) notes.push(`${label} ${label.includes(' and ') ? 'cross' : 'crosses'} the closed part and was left open`);
  for (const [key, { name, label, ids }] of groups) {
    if (through.has(key)) continue;
    const own = (s) => !s.name || s.name === name;
    const isOutside = (id) => leadIns.has(id) || onRoute.has(id) || (!inner.has(id) && ((nodes.get(id) || []).some(({ segment }) => !own(segment)) || trace.ids.includes(id) || onRunway(id)
      || Math.min(...[...ids].map((from) => distance(points[id], points[from]))) > SIDE_REACH_M));
    const within = (reached) => open.filter((s) => reached.has(s.start) && reached.has(s.end));
    const { dist, via } = shortest(nodes, [...ids]);
    if (![...dist.keys()].some(isOutside)) continue; // A dead end needs no barrier, but equipment stays off it.
    const steps = [...via].filter(([, v]) => own(v.segment) && dist.get(v.from) < SIDE_REACH_M).sort((a, b) => dist.get(a[1].from) - dist.get(b[1].from));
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
        const behind = within(reached).filter((s) => !cut.has(s));
        const ignore = new Set([...[...closed].filter((s) => !links.has(s)), ...behind, ...[...cut].filter(own)]);
        // Stay off the closed taxiway itself, so the row reads as closing the side entrance.
        if (trace.segments.some((s) => distanceToLine(at, s.a, s.b) < 15) || !isClear(net, at, half, { ignore })) continue;
        // Nor on a junction that stays in use.
        if ([...cut].flatMap((s) => [s.start, s.end]).some((n) => !reached.has(n) && ways(n) > 2 && distance(points[n], at) < half + 2)) continue;
        row = barrierRow(at, heading + 180, count, vehicle).filter((o) => o.role === 'BARRIER');
        for (const s of behind) shut.add(s);
        for (const s of cut) {
          if (reached.has(s.start) !== reached.has(s.end)) trimmed.set(s, beyondRow(s, at, points[reached.has(s.start) ? s.end : s.start]));
        }
      }
      if (row) break;
    }
    if (row) {
      objects.push(...row.map((o) => (name ? { ...o, mouth: name } : o)));
      if (name) mouths.push(name);
    } else notes.push(`no safe spot to close ${label}`);
  }
  return { objects, notes, shut, trimmed, mouths };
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
  // What a crossing taxiway shares with the closed part stays open, to barriers and equipment alike.
  // A crossing may come in or leave at an end of the closed part.
  const joins = sideJoins(net, trace, trace.ids).filter((j) => j.name !== place.name);
  const crossing = crossings(net.layout.points, trace, joins);
  const shared = crossing.links;
  const ignore = new Set(segments.filter((s) => !shared.has(s)));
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
  const oneEnd = ends[0] === 0 || ends[1] === total ? [`no safe spot for a row at one end of ${place.name}`] : [];

  let reached = 0;
  const innerIds = trace.ids.filter((id, i) => {
    if (i) reached += distance(line[i - 1], line[i]);
    return i > 0 && i < line.length - 1 && reached > ends[0] && reached < ends[1];
  });
  const side = closeSideTaxiways(net, trace, innerIds, vehicle, crossing);
  objects.push(...side.objects);
  let extras = [];
  if (vehicle === 'WORKS_VEHICLE') {
    // What is still open: everything but the closed line and what rows really closed off. A crossing
    // stays open also where it runs along the closed line, and so does the way to every open stand.
    const still = net.taxi
      .filter((s) => (!segments.includes(s) || shared.has(s)) && !side.shut.has(s))
      .map((s) => side.trimmed.get(s) || s);
    const lane = Math.min(...segments.map((s) => s.width || 20));
    extras = workSite(line, ends[0] + 12, ends[1] - 12, lane, (at, radius) => isClear({ ...net, taxi: still }, at, radius));
  }
  const closed = { segments: segments.filter((s) => !shared.has(s)) };
  return { objects, extras, notes: [...oneEnd, ...side.notes], area: line, closed, mouths: side.mouths.map((name) => ({ name, to: place.name })) };
}

function closeRunway(net, place, vehicle, plannedRunway) {
  const end = runwayEnd(net, place.ends[0]);
  if (!end) return { reason: `runway ${place.ends[0]} is not in this scenery` };
  const { runway } = end;
  const names = [runway.primary, runway.secondary];
  // "09/28" is not a runway here, whichever half of it was meant.
  if (!place.ends.every((id) => names.includes(id))) return { reason: `runway ${place.ends.join('/')} is not in this scenery` };
  const usable = place.open?.find((id) => names.includes(id));
  if (usable) return { reason: `the notice does not close runway ${usable}, so this runway stays clear` };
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
  const notes = ends[0] === 0 || ends[1] === length ? ['no safe spot to mark one end of the runway'] : [];
  const extras = vehicle === 'WORKS_VEHICLE'
    ? workSite([runway.a, runway.b], ends[0] + 12, ends[1] - 12, runway.half * 2, (at, radius) => isClear(net, at, radius, { ignoreRunway: runway }))
    : [];
  return { objects, extras, notes, area: [runway.a, runway.b], closed: { runways: [runway] } };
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

const standNumber = (id) => Number(/\d+/.exec(id)?.[0]);

/** Whether an open surface named in the notice is, or may well be, this stand. */
function mayBeStand(layout, stand, id) {
  const other = findStand(layout, id);
  return other ? other === stand : standNumber(id) === stand.number;
}

function closeStand(net, place, vehicle) {
  const stand = findStand(net.layout, place.id);
  if (!stand) return { reason: `stand ${place.id} is not in this scenery, or not unique` };
  // "STAND 12 CLSD. STAND A12 OPEN" may be one stand, named twice.
  const open = place.open?.find((id) => mayBeStand(net.layout, stand, id));
  if (open) return { reason: `stand ${open} is given as open and may be stand ${place.id}, so nothing is placed` };
  const count = Math.max(2, Math.min(MAX_ROW, Math.floor(standRadius(stand) / BARRIER_SPACING_M)));
  if (!isClear(net, stand, (count * BARRIER_SPACING_M) / 2, { ignoreParking: true })) return { reason: `stand ${place.id} is too close to an open taxiway` };
  const objects = barrierRow(stand, stand.headingDeg || 0, count, vehicle, 7);
  // Only the closed stand's own approach may be stood on: every other one, and every other stand, is open.
  const others = net.taxi.filter((s) => s.type !== PATH.PARKING || s.b !== stand);
  const blocked = objects.some(({ role, at }) => others.some((s) => distanceToLine(at, s.a, s.b) < FOOTPRINT_M[role] + s.half)
    || (net.layout.parkings || []).some((p) => p && p !== stand && distance(at, p) < FOOTPRINT_M[role] + standRadius(p)));
  if (blocked) return { reason: `stand ${place.id} is too close to another stand or its approach` };
  return { objects, area: [stand], closed: { stands: [stand] } };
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

// ---------- Routes the notices give ----------

/** The routes of every notice in force, each with the id of its notice. */
function routesOf(airport) {
  return [...(airport.highlights || []), ...(airport.others || [])]
    .filter((notam) => notam.timing === 'ACTIVE')
    .flatMap((notam) => routesIn(notam.text).map((route) => ({ id: notam.id, ...route })));
}

/** The points at which a surface that a route names is on the taxiway map. */
function pointsOf(net, name) {
  const [kind, id] = [name.slice(0, name.indexOf(' ')), name.slice(name.indexOf(' ') + 1)];
  const lanes = net.taxi.filter((s) => s.type !== PATH.PARKING);
  if (kind === 'TAXIWAY') return [...new Set(lanes.filter((s) => s.name === id).flatMap((s) => [s.start, s.end]))];
  if (kind === 'RUNWAY') {
    const runway = runwayEnd(net, id)?.runway;
    return runway ? [...new Set(lanes.flatMap((s) => [s.start, s.end]))].filter((n) => distanceToLine(net.layout.points[n], runway.a, runway.b) <= runway.half + ON_LINE_M) : [];
  }
  const stand = kind === 'STAND' && findStand(net.layout, id);
  return stand ? net.taxi.filter((s) => s.type === PATH.PARKING && s.b === stand).map((s) => s.start) : [];
}

/**
 * The pavement that joins the stops of one route, one after the other, and the pieces of a taxiway that is
 * not in one piece: {links: [{lanes, points, always, from, to}]}, or {missing} when the map does not show
 * how several stops join. A link that is not `always` counts only where its two ends lie across a closure.
 */
function routePavement(net, { stops, then }) {
  const all = net.taxi.filter((s) => s.type !== PATH.PARKING);
  const nodes = adjacency(all);
  const links = [];
  const join = (from, to, always) => {
    const { dist, via } = shortest(nodes, from);
    const target = to.filter((id) => dist.has(id)).sort((a, b) => dist.get(a) - dist.get(b))[0];
    if (target === undefined) return false;
    const walk = walkBack(net.layout, via, target);
    const points = walk.ids.map((id) => ({ at: net.layout.points[id], half: Math.max(0, ...(nodes.get(id) || []).map(({ segment }) => segment.half)) }));
    links.push({ lanes: new Set(walk.segments), points, always, from, to });
    return true;
  };
  const places = stops.map((names) => names.map((name) => pointsOf(net, name)).filter((ids) => ids.length));
  if (stops.length > 1 && places.some((found) => !found.length)) return { missing: true };
  for (let i = 1; i < places.length; i += 1) {
    // A stop that may be several things is joined to each.
    for (const from of places[i - 1]) for (const to of places[i]) if (!join(from, to, then[i])) return { missing: true };
  }
  for (const name of stops.flat().filter((n) => n.startsWith('TAXIWAY '))) {
    const own = adjacency(all.filter((s) => s.name === name.slice(8)));
    const pieces = [];
    const seen = new Set();
    for (const id of own.keys()) {
      if (seen.has(id)) continue;
      const piece = [...shortest(own, [id]).dist.keys()];
      for (const n of piece) seen.add(n);
      pieces.push(piece);
    }
    for (const piece of pieces.slice(1)) if (!join(pieces[0], piece, true)) return { missing: true };
  }
  return { links };
}

/** 1 or -1 for a lane that clearly leaves the line u-v to one side, 0 for one that runs on along it. */
function sideOf(u, v, a, b) {
  const sine = ((v.x - u.x) * (b.z - a.z) - (v.z - u.z) * (b.x - a.x)) / (distance(u, v) * distance(a, b) || 1);
  return Math.abs(sine) < 0.2 ? 0 : Math.sign(sine);
}

/**
 * Whether taxiways at `from` and at `to` meet the closed lanes from opposite sides, so that the way from
 * one to the other leads across. One that leads across by itself needs no other to get there.
 */
function liesAcross(map, closed, from, to) {
  const nodes = adjacency([...closed]);
  const at = (id) => map.layout.points[id];
  const joinsAt = (ids) => {
    const wanted = new Set(ids);
    return map.taxi.filter((s) => s.type !== PATH.PARKING && !closed.has(s) && wanted.has(s.start) && wanted.has(s.end))
      .flatMap((s) => [{ id: s.start, far: s.end }, { id: s.end, far: s.start }]).filter((join) => nodes.has(join.id));
  };
  const opposite = (one, two) => {
    if (one.id === two.id) return Math.abs(((bearing(at(one.id), at(one.far)) - bearing(at(two.id), at(two.far)) + 360) % 360) - 180) < 60;
    const [u, v] = [at(one.id), at(two.id)];
    const side = (join) => sideOf(u, v, at(join.id), at(join.far));
    return side(one) !== 0 && side(one) === -side(two);
  };
  const [ones, others] = [joinsAt(from), joinsAt(to)];
  const alone = (joins) => joins.some((one) => joins.some((two) => opposite(one, two)));
  return !alone(ones) && !alone(others) && ones.some((one) => others.some((two) => one.id === two.id || opposite(one, two)));
}

const onPavement = ({ at, role }, { lanes, points }) => [...lanes].some((s) => distanceToLine(at, s.a, s.b) < FOOTPRINT_M[role] + s.half)
  || points.some((p) => distance(at, p.at) < FOOTPRINT_M[role] + p.half);

/** Why the routes leave nothing of a notice to place, or ''. */
function routeBlock(net, id, results, routes) {
  const closed = new Set(results.flatMap((r) => (r.objects ? r.closed?.segments || [] : [])));
  const objects = results.flatMap((r) => [...(r.objects || []), ...(r.extras || [])]);
  for (const route of routes) {
    if (route.missing) {
      if (route.id === id) return 'the route the notice gives cannot be found on the airport map, so nothing is placed';
      continue;
    }
    for (const link of route.links.filter((l) => l.always || liesAcross(net, closed, l.from, l.to))) {
      if ([...link.lanes].some((s) => closed.has(s))) return 'a route given in the notices runs over the part it closes, so nothing is placed';
      if (objects.some((o) => onPavement(o, link))) return 'something would stand on a route given in the notices, so nothing is placed';
    }
  }
  return '';
}

// ---------- The last line of defence ----------
// It shares the airport map and the reading of the text with what stands above, and nothing else: not the
// split map, not the traced line, not the list of closed segments. It works those out again, simply.

/** The recorded map, split wherever a point lies on a lane, two lanes cross, or a lane crosses a runway. */
function surveyMap(layout, runways) {
  const points = [...layout.points];
  const recorded = (layout.paths || [])
    .filter((p) => [PATH.TAXI, PATH.PATH, PATH.CLOSED, PATH.PARKING].includes(p.type))
    .map((p) => ({
      type: p.type, start: p.start, end: p.end, name: String(p.name || '').trim().toUpperCase(), width: p.width || 0,
      half: p.type === PATH.PARKING ? 5 : (p.width || 20) / 2,
      a: layout.points[p.start], b: p.type === PATH.PARKING ? layout.parkings[p.end] : layout.points[p.end]
    }))
    .filter((s) => s.a && s.b);
  const lanes = recorded.filter((s) => s.type !== PATH.PARKING);
  const ends = [...new Set(recorded.flatMap((s) => (s.type === PATH.PARKING ? [s.start] : [s.start, s.end])))];
  const marks = new Map(recorded.map((s) => [s, []]));
  const where = (s, t) => ({ x: s.a.x + (s.b.x - s.a.x) * t, z: s.a.z + (s.b.z - s.a.z) * t });
  for (const s of lanes) {
    const length = distance(s.a, s.b);
    const within = (t) => t * length > ON_LINE_M && (1 - t) * length > ON_LINE_M;
    for (const id of ends) {
      const p = layout.points[id];
      const t = ((p.x - s.a.x) * (s.b.x - s.a.x) + (p.z - s.a.z) * (s.b.z - s.a.z)) / (length * length || 1);
      if (id !== s.start && id !== s.end && within(t) && distance(p, where(s, t)) <= ON_LINE_M) marks.get(s).push({ t, id });
    }
    for (const other of [...lanes, ...runways]) {
      if (other === s || [other.start, other.end].some((id) => id !== undefined && (id === s.start || id === s.end))) continue;
      const at = meeting(s.a, s.b, other.a, other.b);
      if (!at || !within(at.t) || at.u <= 0 || at.u >= 1) continue;
      // The same crossing gets the same point from both lanes.
      const spot = where(s, at.t);
      let id = points.findIndex((p, i) => i >= layout.points.length && distance(p, spot) < 0.01);
      if (id < 0) id = points.push(spot) - 1;
      marks.get(s).push({ t: at.t, id });
    }
  }
  const taxi = recorded.flatMap((s) => {
    const chain = [s.start, ...marks.get(s).sort((x, y) => x.t - y.t).map((m) => m.id), s.end];
    if (chain.length === 2) return [{ ...s, length: distance(s.a, s.b) }];
    return chain.slice(1).map((end, i) => ({ ...s, start: chain[i], end, a: points[chain[i]], b: points[end], length: distance(points[chain[i]], points[end]) }))
      .filter((piece) => piece.start !== piece.end);
  });
  return { layout: { ...layout, points }, runways, taxi };
}

/** The points of taxiway `own` at which the surface that ends a section really is. */
function limitPoints(map, own, ref) {
  const nodes = adjacency(own);
  const at = (id) => map.layout.points[id];
  const ids = [...nodes.keys()];
  if (!ref.runway) {
    const other = map.taxi.filter((s) => s.name === ref.taxiway && s.type !== PATH.PARKING);
    return ids.filter((id) => other.some((s) => distanceToLine(at(id), s.a, s.b) <= ON_LINE_M));
  }
  const runway = map.runways.find((r) => r.primary === ref.runway || r.secondary === ref.runway);
  if (!runway) return [];
  const off = (p) => distanceToLine(p, runway.a, runway.b);
  const on = ids.filter((id) => off(at(id)) <= runway.half + ON_LINE_M);
  // Or an end of the taxiway that points at the runway from close by.
  return on.length ? on : ids.filter((id) => nodes.get(id).length === 1 && off(at(id)) <= 150 && off(move(at(id), bearing(at(nodes.get(id)[0].to), at(id)), 20)) < off(at(id)) - 14);
}

/** Every lane of `own` on a shortest way from `from` to `to`. */
function between(own, from, to) {
  const nodes = adjacency(own);
  const [out, back] = [shortest(nodes, from).dist, shortest(nodes, to).dist];
  const best = Math.min(...to.map((id) => out.get(id) ?? Infinity));
  if (!Number.isFinite(best)) return [];
  const via = (a, b, s) => (out.get(a) ?? Infinity) + s.length + (back.get(b) ?? Infinity);
  return own.filter((s) => Math.min(via(s.start, s.end, s), via(s.end, s.start, s)) <= best + 0.5);
}

/** The surfaces that these places of a notice close: {segments, runways, stands}. */
function surveyClosed(map, places) {
  const closed = { segments: [], runways: [], stands: [] };
  for (const place of places) {
    if (place.type === 'TAXIWAY') {
      const own = map.taxi.filter((s) => s.name === place.name && s.type !== PATH.PARKING);
      if (!place.from) closed.segments.push(...own);
      else {
        const [from, to] = [limitPoints(map, own, place.from), limitPoints(map, own, place.to)];
        if (from.length && to.length) closed.segments.push(...between(own, from, to));
      }
    } else if (place.type === 'RUNWAY') {
      closed.runways.push(...map.runways.filter((r) => place.ends.every((id) => id === r.primary || id === r.secondary)
        && !place.open?.some((id) => id === r.primary || id === r.secondary)));
    } else if (place.type === 'STAND') {
      const [, name, number, suffix] = /^([A-Z]?)(\d+)([A-Z]?)$/.exec(place.id) || [];
      const same = (map.layout.parkings || []).filter((p) => p && p.number === Number(number) && (p.suffix >= 12 ? p.suffix : 0) === letterIndex(suffix));
      const found = name ? same.filter((p) => p.name === letterIndex(name)) : same.filter((p) => p.name < 12);
      const stands = found.length || name ? found : same;
      if (stands.length === 1) closed.stands.push(stands[0]);
    }
  }
  return closed;
}

/** The ways a route needs, worked out here again: every lane on a shortest way between two of its stops. */
function surveyRoute(map, { stops, then }) {
  const all = map.taxi.filter((s) => s.type !== PATH.PARKING);
  const named = (name) => all.filter((s) => s.name === name);
  const idsOf = (lanes) => [...new Set(lanes.flatMap((s) => [s.start, s.end]))];
  const pointsAt = (name) => {
    if (name.startsWith('TAXIWAY ')) return idsOf(named(name.slice(8)));
    if (name.startsWith('RUNWAY ')) {
      const runway = map.runways.find((r) => `RUNWAY ${r.primary}` === name || `RUNWAY ${r.secondary}` === name);
      return runway ? idsOf(all).filter((id) => distanceToLine(map.layout.points[id], runway.a, runway.b) <= runway.half + ON_LINE_M) : [];
    }
    const [stand] = name.startsWith('STAND ') ? surveyClosed(map, [{ type: 'STAND', id: name.slice(6) }]).stands : [];
    return stand ? map.taxi.filter((s) => s.type === PATH.PARKING && s.b === stand).map((s) => s.start) : [];
  };
  const ways = [];
  const join = (from, to, always) => {
    const lanes = between(all, from, to);
    const shared = from.filter((id) => to.includes(id));
    if (!lanes.length && !shared.length) return false;
    const points = (lanes.length ? idsOf(lanes) : shared)
      .map((id) => ({ at: map.layout.points[id], half: Math.max(0, ...all.filter((s) => s.start === id || s.end === id).map((s) => s.half)) }));
    ways.push({ lanes: new Set(lanes), points, always, from, to });
    return true;
  };
  const places = stops.map((names) => names.map(pointsAt).filter((ids) => ids.length));
  if (stops.length > 1 && places.some((found) => !found.length)) return { missing: true };
  for (let i = 1; i < places.length; i += 1) for (const from of places[i - 1]) for (const to of places[i]) if (!join(from, to, then[i])) return { missing: true };
  for (const name of stops.flat().filter((n) => n.startsWith('TAXIWAY '))) {
    const own = named(name.slice(8));
    const nodes = adjacency(own);
    let rest = idsOf(own);
    const first = rest.length ? [...shortest(nodes, [rest[0]]).dist.keys()] : [];
    while (rest.length) {
      const piece = [...shortest(nodes, [rest[0]]).dist.keys()];
      if (!piece.includes(first[0]) && !join(first, piece, true)) return { missing: true };
      rest = rest.filter((id) => !piece.includes(id));
    }
  }
  return { ways };
}

/**
 * The closed lanes that a way across runs along: from a joining taxiway on one side to one on the other,
 * of the same name, or close by and in line.
 */
function waysAcross(map, closed) {
  const inside = new Set(closed);
  const nodes = adjacency(closed);
  const at = (id) => map.layout.points[id];
  // The closed taxiway running on past a limit is not a way across it.
  const own = new Set(closed.map((s) => s.name).filter(Boolean));
  const joins = map.taxi.filter((s) => s.type !== PATH.PARKING && !inside.has(s) && !own.has(s.name))
    .flatMap((s) => [{ id: s.start, far: s.end, name: s.name }, { id: s.end, far: s.start, name: s.name }])
    .filter((join) => nodes.has(join.id));
  const across = new Set();
  for (const one of joins) {
    for (const two of joins) {
      if (one.id >= two.id) continue;
      const [u, v] = [at(one.id), at(two.id)];
      const side = (join) => sideOf(u, v, at(join.id), at(join.far));
      if (!side(one) || side(one) !== -side(two)) continue;
      const bend = Math.abs(((bearing(u, at(one.far)) - bearing(v, at(two.far)) + 360) % 360) - 180);
      if (!(one.name && one.name === two.name) && !(distance(u, v) <= CROSSING_REACH_M && bend <= CROSSING_BEND_DEG)) continue;
      const { via, dist } = shortest(nodes, [one.id]);
      if (dist.has(two.id)) for (const s of walkBack(map.layout, via, two.id).segments) across.add(s);
    }
  }
  return across;
}

/** Where the barrier's line p-q meets the segment, or the point of the segment nearest to its middle. */
function cutPoint([p, q], s) {
  const d = { x: s.b.x - s.a.x, z: s.b.z - s.a.z };
  const e = { x: q.x - p.x, z: q.z - p.z };
  const across = d.x * e.z - d.z * e.x;
  const at = across ? ((p.x - s.a.x) * e.z - (p.z - s.a.z) * e.x) / across : 0.5;
  const share = Math.max(0, Math.min(1, at));
  return { x: s.a.x + d.x * share, z: s.a.z + d.z * share };
}

/**
 * Which objects stand on pavement the scene does not close: [{object, on}].
 *
 * A barrier may stand at the mouth of a taxiway behind which there is only closed pavement and dead ends:
 * no way out to a runway, a stand or further into the airport.
 */
function safetyCheck(net, objects, closed) {
  const { points } = net.layout;
  const open = net.taxi.filter((s) => !closed.segments.has(s) && !(s.type === PATH.PARKING && closed.stands.has(s.b)));
  const lanes = open.filter((s) => s.type !== PATH.PARKING);
  const stands = (net.layout.parkings || []).filter((p) => p && !closed.stands.has(p));
  const runways = net.runways.filter((r) => !closed.runways.has(r));

  // The lanes a barrier stands across, and where.
  const cut = new Map();
  for (const o of objects) {
    if (o.role !== 'BARRIER') continue;
    const reach = FOOTPRINT_M.BARRIER + PASSING_M;
    const ends = [move(o.at, o.heading, -reach), move(o.at, o.heading, reach)];
    for (const s of lanes) if (crosses(ends[0], ends[1], s.a, s.b)) cut.set(s, [...(cut.get(s) || []), cutPoint(ends, s)]);
  }

  // Behind the barriers: what lies between them and the closed surface, if there is no way out of it. A
  // dead end with no barrier before it is not closed by anything.
  const onClosed = new Set([...closed.segments].flatMap((s) => [s.start, s.end]));
  const seeds = [...onClosed].map((id) => points[id]);
  const onRunway = new Set((net.layout.paths || []).filter((p) => p.type === PATH.RUNWAY).flatMap((p) => [p.start, p.end]));
  const leadIns = new Set(open.filter((s) => s.type === PATH.PARKING).map((s) => s.start));
  const wayOut = (id) => leadIns.has(id)
    || runways.some((r) => distanceToLine(points[id], r.a, r.b) < r.half || (onRunway.has(id) && distanceToLine(points[id], r.a, r.b) < r.half + 30))
    || seeds.every((seed) => distance(seed, points[id]) > SIDE_REACH_M);
  const nodes = adjacency(lanes.filter((s) => !cut.has(s)));
  const barred = new Set([...cut.keys()].flatMap((s) => [s.start, s.end]));
  // A dead end leads neither to a barrier nor to the closed surface: take those off, end by end.
  const kept = (id) => onClosed.has(id) || barred.has(id);
  const degree = new Map([...nodes].map(([id, links]) => [id, links.length]));
  const leaves = [...degree.keys()].filter((id) => degree.get(id) === 1 && !kept(id));
  const deadEnds = new Set(leaves);
  for (const id of leaves) {
    for (const { to } of nodes.get(id)) {
      if (deadEnds.has(to)) continue;
      degree.set(to, degree.get(to) - 1);
      if (degree.get(to) === 1 && !kept(to)) {
        deadEnds.add(to);
        leaves.push(to);
      }
    }
  }
  const shut = new Set();
  const seen = new Set();
  for (const id of lanes.flatMap((s) => [s.start, s.end])) {
    if (seen.has(id)) continue;
    const part = [...shortest(nodes, [id]).dist.keys()];
    for (const n of part) seen.add(n);
    if (part.some((n) => onClosed.has(n)) && part.some((n) => barred.has(n)) && !part.some(wayOut)) for (const n of part) if (!deadEnds.has(n)) shut.add(n);
  }

  // The parts of a cut lane that are still open: from each open end to the nearest barrier.
  const stillOpen = (s) => [[s.start, s.a], [s.end, s.b]].filter(([id]) => !shut.has(id)).map(([, end]) => {
    const near = cut.get(s).reduce((best, p) => (distance(p, end) < distance(best, end) ? p : best));
    return [end, near];
  });

  const found = [];
  for (const object of objects) {
    const { at, role } = object;
    const r = FOOTPRINT_M[role];
    const runway = runways.find((w) => distanceToLine(at, w.a, w.b) < w.half + r);
    const stand = stands.find((p) => distance(at, p) < standRadius(p) + r);
    let on = runway ? `runway ${runway.primary}/${runway.secondary}` : stand ? `stand ${stand.number}` : '';
    for (const s of on ? [] : open) {
      if (distanceToLine(at, s.a, s.b) >= r + s.half) continue;
      const behind = s.type === PATH.PARKING ? false
        : !cut.has(s) ? shut.has(s.start) && shut.has(s.end)
          : (shut.has(s.start) || shut.has(s.end)) && (role === 'BARRIER' || stillOpen(s).every(([a, b]) => distanceToLine(at, a, b) >= r + s.half));
      if (behind) continue;
      on = s.type === PATH.PARKING ? 'the approach of a stand' : s.name ? `taxiway ${s.name}` : 'an unnamed taxiway';
      break;
    }
    if (on) found.push({ object, on });
  }
  return found;
}

/** The check over all objects of all notices: what stays, and what was dropped. */
function checked(layout, runways, built, routes) {
  const dropped = [];
  if (!built.length) return dropped;
  const map = surveyMap(layout, runways);
  const surveyed = routes.map((route) => ({ id: route.id, ...surveyRoute(map, route) }));
  for (let again = true; again;) {
    const closed = { segments: new Set(), runways: new Set(), stands: new Set() };
    const routed = [];
    // Notices that a route contradicts: nothing of theirs can be justified.
    const unjustified = new Set();
    for (const item of built) {
      // Only what still has something to show.
      if (!item.objects.length && !item.extras.length) continue;
      // Surface by surface: a way across one closed taxiway, not along two of them.
      const each = item.results.filter((r) => r.objects).map((r) => {
        const found = surveyClosed(map, [r.place]);
        const across = waysAcross(map, found.segments);
        return { ...found, segments: found.segments.filter((s) => !across.has(s)) };
      });
      const own = Object.fromEntries(Object.keys(closed).map((kind) => [kind, each.flatMap((found) => found[kind])]));
      const segments = new Set(own.segments);
      const needed = surveyed.flatMap((r) => r.ways || []).filter((w) => w.always || liesAcross(map, segments, w.from, w.to));
      routed.push(...needed);
      if (surveyed.some((r) => r.missing && r.id === item.notam.id) || own.segments.some((s) => needed.some((w) => w.lanes.has(s)))) unjustified.add(item);
      else for (const [kind, set] of Object.entries(closed)) for (const surface of own[kind]) set.add(surface);
    }
    const objects = built.flatMap((item) => [...item.objects, ...item.extras]);
    const bad = new Map(safetyCheck(map, objects, closed).map((b) => [b.object, b.on]));
    // On a route nothing may stand, not even a barrier at a mouth.
    const onRoute = 'a route the notices give';
    for (const object of objects) if (!bad.has(object) && routed.some((route) => onPavement(object, route))) bad.set(object, onRoute);
    for (const item of unjustified) for (const object of [...item.objects, ...item.extras]) if (!bad.has(object)) bad.set(object, onRoute);
    again = bad.size > 0;
    for (const item of built) {
      for (const key of ['objects', 'extras']) {
        item[key] = item[key].filter((object) => {
          if (!bad.has(object)) return true;
          dropped.push({ id: item.notam.id, role: object.role, on: bad.get(object) });
          return false;
        });
      }
    }
  }
  return dropped;
}

/** Why, in words, something of a notice is not shown; a mouth row is explained as what it is. */
function explain(reason, mouths, open) {
  const entrances = new Map(mouths.filter((m) => open.includes(`TAXIWAY ${m.name}`)).map((m) => [`taxiway ${m.name}`, m.to]));
  const said = new Set();
  const own = (name, why) => {
    said.add(name);
    return `${name} itself is not closed${why ? ` (${why})` : ''}; only its entrance to ${entrances.get(name)} is`;
  };
  const parts = String(reason || '').split('; ').filter(Boolean).flatMap((part) => {
    const left = /^(.*) left out: (.*)$/.exec(part);
    if (!left) return [part];
    const names = left[1].split(', ');
    const others = names.filter((name) => !entrances.has(name));
    return [...(others.length ? [`${others.join(', ')} left out: ${left[2]}`] : []), ...names.filter((name) => entrances.has(name)).map((name) => own(name, left[2]))];
  });
  return [...parts, ...[...entrances.keys()].filter((name) => !said.has(name)).map((name) => own(name, ''))];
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
 * @returns {{items: Array<{id, kind, objects, area, note?}>, skipped: Array<{id, reason, partial?}>, dropped: Array<{id, role, on}>}}
 *   objects carry role, lat, lon and true heading; area is the closed line, used to keep clear of the user.
 *   A `partial` entry is about a notice that is in `items` but not completely; `note` says the same.
 *   `dropped` lists what safetyCheck() took out again. `without` switches off parts of the placement
 *   ('exact-junctions', 'routes'), only so that tests can show the check holding without them.
 */
export function buildNotamScene(airport, layout, { limit = MAX_SCENE_OBJECTS, without = [] } = {}) {
  const net = buildNetwork(layout, { exact: !without.includes('exact-junctions') });
  const routes = routesOf(airport);
  const given = without.includes('routes') ? [] : routes.map((route) => ({ id: route.id, ...routePavement(net, route) }));
  const built = [];
  const skipped = [];
  let count = 0;
  for (const notam of airport.highlights || []) {
    if (notam.timing === 'CHECK') skipped.push({ id: notam.id, reason: 'its hours need checking' });
    if (notam.timing !== 'ACTIVE') continue;
    if (notam.hold) {
      skipped.push({ id: notam.id, reason: notam.hold });
      continue;
    }
    // Nothing more fits, so nothing more is worked out.
    if (count >= limit) {
      skipped.push({ id: notam.id, reason: 'object limit reached' });
      continue;
    }
    const { places, reason, open = [] } = readNotamPlaces(notam);
    // "RWY 09 CLSD. RWY 27 CLSD" is one runway.
    const marked = new Set();
    const results = places.filter((place) => {
      const runway = place.type === 'RUNWAY' && runwayEnd(net, place.ends[0])?.runway;
      if (!runway) return true;
      if (marked.has(runway) && place.ends.every((id) => [runway.primary, runway.secondary].includes(id))) return false;
      marked.add(runway);
      return true;
    }).map((place) => ({ ...buildPlace(net, notam, place, airport.plannedRunway), place }));
    const objects = results.flatMap((r) => r.objects || []);
    const blocked = objects.length && routeBlock(net, notam.id, results, given);
    if (blocked) {
      skipped.push({ id: notam.id, reason: blocked });
      continue;
    }
    if (objects.length === 0) {
      skipped.push({ id: notam.id, reason: [...results.map((r) => r.reason), reason].filter(Boolean).join('; ') });
      continue;
    }
    if (count + objects.length > limit) {
      skipped.push({ id: notam.id, reason: 'object limit reached' });
      continue;
    }
    count += objects.length;
    built.push({ notam, results, reason, open, objects, extras: results.flatMap((r) => r.extras || []) });
  }
  const dropped = checked(layout, net.runways, built, routes);
  const droppedBy = new Map();
  for (const d of dropped) droppedBy.set(d.id, [...(droppedBy.get(d.id) || []), d.on]);

  const items = [];
  count = built.reduce((sum, item) => sum + item.objects.length, 0);
  for (const { notam, results, reason, open, objects, extras } of built) {
    const unsafe = droppedBy.get(notam.id);
    const safety = unsafe && `safety check: ${unsafe.length} object${unsafe.length > 1 ? 's' : ''} left out that would stand on ${[...new Set(unsafe)].join(', ')}`;
    if (objects.length === 0) {
      skipped.push({ id: notam.id, reason: [safety, reason].filter(Boolean).join('; ') });
      continue;
    }
    // Also why one of its places is not shown when another one is.
    // "Only its entrance is closed" is said when nothing but that row stands on the taxiway.
    const onlyRow = (name) => {
      const lanes = net.taxi.filter((s) => s.name === name && s.type !== PATH.PARKING);
      return [...objects, ...extras].every((o) => o.mouth === name || !onPavement(o, { lanes, points: [] }));
    };
    const mouths = results.flatMap((r) => r.mouths || []).filter((m) => objects.some((o) => o.mouth === m.name) && onlyRow(m.name));
    const note = [...results.flatMap((r) => r.notes || []), ...results.filter((r) => !r.objects).map((r) => r.reason), ...explain(reason, mouths, open), safety].filter(Boolean).join('; ');
    if (note) skipped.push({ id: notam.id, reason: note, partial: true });
    items.push({
      id: notam.id,
      note,
      kind: notam.kind,
      objects,
      extras,
      area: results.flatMap((r) => r.area || []).map((p) => toLatLon(layout, p))
    });
  }
  // Barriers of every notice come first; lights and equipment share what is left of the limit.
  return {
    items: items.map(({ extras, ...item }) => {
      const added = extras.slice(0, Math.max(0, limit - count));
      count += added.length;
      if (added.length < extras.length) {
        const reason = 'some lights and equipment left out: object limit reached';
        skipped.push({ id: item.id, reason, partial: true });
        item.note = [item.note, reason].filter(Boolean).join('; ');
      }
      return { ...item, objects: [...item.objects, ...added].map((o) => ({ role: o.role, ...toLatLon(layout, o.at), heading: (o.heading % 360 + 360) % 360 })) };
    }),
    skipped,
    dropped
  };
}
