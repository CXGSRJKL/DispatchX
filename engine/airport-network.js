/**
 * The taxiway map of one airport, from the layout the sim itself reports, so everything built on it
 * follows the scenery that is installed.
 *
 * Layout: { icao, lat, lon, runways, points, parkings, paths }. Points and parkings hold x (metres
 * east) and z (metres north) from the airport reference point.
 */
const RAD = Math.PI / 180;
export const PATH = { TAXI: 1, RUNWAY: 2, PARKING: 3, PATH: 4, CLOSED: 5 };
const TAXI_TYPES = new Set([PATH.TAXI, PATH.PATH, PATH.CLOSED]);
const CLEARANCE_M = 3;
const RUNWAY_EDGE_CLEARANCE_M = 60;
// A point this close to a line lies on it.
export const ON_LINE_M = 3;
// How far short of a runway's centreline a taxiway may end and still be taken to lead onto it.
const RUNWAY_END_M = 150;

function metresPerDegree(lat) {
  // WGS84, the shape the sim uses for its own layout offsets.
  const s2 = Math.sin(lat * RAD) ** 2;
  const e2 = 0.00669438;
  return {
    lat: RAD * 6378137 * (1 - e2) / (1 - e2 * s2) ** 1.5,
    lon: RAD * 6378137 / Math.sqrt(1 - e2 * s2) * Math.cos(lat * RAD)
  };
}

export function toLocal(origin, lat, lon) {
  const k = metresPerDegree(origin.lat);
  return { x: (lon - origin.lon) * k.lon, z: (lat - origin.lat) * k.lat };
}

export function toLatLon(origin, { x, z }) {
  const k = metresPerDegree(origin.lat);
  return { lat: origin.lat + z / k.lat, lon: origin.lon + x / k.lon };
}

export const distance = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);
export const bearing = (a, b) => (Math.atan2(b.x - a.x, b.z - a.z) / RAD + 360) % 360;
export const move = (p, bearingDeg, metres) => ({ x: p.x + Math.sin(bearingDeg * RAD) * metres, z: p.z + Math.cos(bearingDeg * RAD) * metres });

export function distanceToLine(p, a, b) {
  const dx = b.x - a.x;
  const dz = b.z - a.z;
  const len2 = dx * dx + dz * dz;
  const t = len2 ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.z - a.z) * dz) / len2)) : 0;
  return Math.hypot(p.x - a.x - t * dx, p.z - a.z - t * dz);
}

// ---------- Layout ----------

/** Where the lines a-b and c-d meet, as shares of each: {t, u}; null when they are parallel. */
export function meeting(a, b, c, d) {
  const across = (b.x - a.x) * (d.z - c.z) - (b.z - a.z) * (d.x - c.x);
  if (!across) return null;
  return {
    t: ((c.x - a.x) * (d.z - c.z) - (c.z - a.z) * (d.x - c.x)) / across,
    u: ((c.x - a.x) * (b.z - a.z) - (c.z - a.z) * (b.x - a.x)) / across
  };
}

/**
 * The same map with a point wherever two taxiways really meet: where one ends on another, where two cross
 * without a shared point, and where one crosses a runway's centreline.
 */
function withJunctions(layout, segments, runways) {
  const points = [...layout.points];
  const lanes = segments.filter((s) => TAXI_TYPES.has(s.type));
  const ends = [...new Set(segments.filter((s) => s.type !== PATH.RUNWAY).flatMap((s) => (s.type === PATH.PARKING ? [s.start] : [s.start, s.end])))];
  const cuts = new Map(lanes.map((s) => [s, []]));
  const cut = (s, t, id) => cuts.get(s).push({ t, id });
  const inside = (s, t) => t * s.length > ON_LINE_M && (1 - t) * s.length > ON_LINE_M;
  const share = (s, p) => ((p.x - s.a.x) * (s.b.x - s.a.x) + (p.z - s.a.z) * (s.b.z - s.a.z)) / (s.length * s.length || 1);
  const box = (s) => [Math.min(s.a.x, s.b.x) - ON_LINE_M, Math.max(s.a.x, s.b.x) + ON_LINE_M, Math.min(s.a.z, s.b.z) - ON_LINE_M, Math.max(s.a.z, s.b.z) + ON_LINE_M];
  const boxes = lanes.map(box);
  for (const [i, s] of lanes.entries()) {
    const [west, east, south, north] = boxes[i];
    for (const id of ends) {
      const p = layout.points[id];
      if (!p || id === s.start || id === s.end || p.x < west || p.x > east || p.z < south || p.z > north) continue;
      if (inside(s, share(s, p)) && distanceToLine(p, s.a, s.b) <= ON_LINE_M) cut(s, share(s, p), id);
    }
    for (let j = i + 1; j < lanes.length; j += 1) {
      const other = lanes[j];
      if (boxes[j][0] > east || boxes[j][1] < west || boxes[j][2] > north || boxes[j][3] < south) continue;
      if ([other.start, other.end].some((id) => id === s.start || id === s.end)) continue;
      const at = meeting(s.a, s.b, other.a, other.b);
      if (!at || !inside(s, at.t) || !inside(other, at.u)) continue;
      const id = points.push({ x: s.a.x + (s.b.x - s.a.x) * at.t, z: s.a.z + (s.b.z - s.a.z) * at.t }) - 1;
      cut(s, at.t, id);
      cut(other, at.u, id);
    }
    for (const r of runways) {
      const at = meeting(s.a, s.b, r.a, r.b);
      if (!at || !inside(s, at.t) || at.u < 0 || at.u > 1) continue;
      cut(s, at.t, points.push({ x: s.a.x + (s.b.x - s.a.x) * at.t, z: s.a.z + (s.b.z - s.a.z) * at.t }) - 1);
    }
  }
  const split = segments.flatMap((s) => {
    const marks = cuts.get(s);
    if (!marks?.length) return [s];
    const chain = [s.start, ...marks.sort((x, y) => x.t - y.t).map((m) => m.id), s.end].filter((id, i, all) => id !== all[i - 1]);
    return chain.slice(1).map((end, i) => {
      const [a, b] = [points[chain[i]], points[end]];
      return { ...s, a, b, start: chain[i], end, length: distance(a, b) };
    });
  });
  return { layout: { ...layout, points }, segments: split };
}

/** `exact` false leaves the map as recorded, for tests of the check that does not rely on this. */
export function buildNetwork(layout, { exact = true } = {}) {
  const segments = [];
  for (const path of layout.paths || []) {
    if (!TAXI_TYPES.has(path.type) && path.type !== PATH.PARKING && path.type !== PATH.RUNWAY) continue;
    const a = layout.points[path.start];
    const b = path.type === PATH.PARKING ? layout.parkings[path.end] : layout.points[path.end];
    if (!a || !b) continue;
    segments.push({
      a, b, type: path.type, start: path.start, end: path.end,
      name: String(path.name || '').trim().toUpperCase(),
      width: path.width || 0,
      length: distance(a, b),
      // Lead-in lines carry the stand's width, which would block far more than the line itself.
      half: path.type === PATH.PARKING ? 5 : (path.width || 20) / 2
    });
  }
  const runways = (layout.runways || []).map((r) => runwayLine(layout, segments, r));
  const map = exact ? withJunctions(layout, segments, runways) : { layout, segments };
  return { layout: map.layout, runways, taxi: map.segments.filter((s) => s.type !== PATH.RUNWAY), exact };
}

/**
 * Runway centreline from the reported centre, heading and length. The heading is checked against the
 * runway's own taxi-network lines, because a magnetic heading would put the far end off by 100 m or more.
 */
function runwayLine(layout, segments, runway) {
  const centre = toLocal(layout, runway.lat, runway.lon);
  let sin = 0;
  let cos = 0;
  for (const s of segments) {
    if (s.type !== PATH.RUNWAY || s.length < 5) continue;
    let off = bearing(s.a, s.b) - runway.headingDeg;
    off = ((off + 90) % 180 + 180) % 180 - 90;
    const along = distance(centre, s.a);
    if (Math.abs(off) > 15 || distanceToLine(centre, move(s.a, runway.headingDeg, -5000), move(s.a, runway.headingDeg, 5000)) > 30 + along * 0.27) continue;
    sin += Math.sin(off * RAD) * s.length;
    cos += Math.cos(off * RAD) * s.length;
  }
  const heading = runway.headingDeg + (cos > 0 ? Math.atan2(sin, cos) / RAD : 0);
  return {
    primary: runway.primary,
    secondary: runway.secondary,
    heading,
    half: (runway.widthM || 45) / 2,
    a: move(centre, heading, -runway.lengthM / 2),
    b: move(centre, heading, runway.lengthM / 2)
  };
}

/** Threshold position and landing direction for one runway end. */
export function runwayEnd(net, id) {
  for (const r of net.runways) {
    if (r.primary === id) return { runway: r, at: r.a, heading: r.heading };
    if (r.secondary === id) return { runway: r, at: r.b, heading: r.heading + 180 };
  }
  return null;
}

/** How much of the ground around a parking position is its own. */
export const standRadius = (parking) => parking.radius || 15;

/** True when a circle of `radius` at `p` stays off all open pavement, stands included. */
export function isClear(net, p, radius, { ignore = new Set(), ignoreRunway = null, ignoreParking = false } = {}) {
  if (!ignoreParking && (net.layout.parkings || []).some((stand) => stand && !ignore.has(stand) && distance(p, stand) < radius + standRadius(stand))) return false;
  for (const s of net.taxi) {
    if (ignore.has(s) || (ignoreParking && s.type === PATH.PARKING)) continue;
    if (distanceToLine(p, s.a, s.b) < radius + s.half + CLEARANCE_M) return false;
  }
  return net.runways.every((r) => r === ignoreRunway || distanceToLine(p, r.a, r.b) >= r.half + RUNWAY_EDGE_CLEARANCE_M);
}

// ---------- Taxiway sections ----------

export function adjacency(segments) {
  const nodes = new Map();
  const link = (from, to, segment) => {
    if (!nodes.has(from)) nodes.set(from, []);
    nodes.get(from).push({ to, segment });
  };
  for (const s of segments) {
    link(s.start, s.end, s);
    link(s.end, s.start, s);
  }
  return nodes;
}

/** Shortest distances from any of `sources`, with the segment used to reach each node. */
export function shortest(nodes, sources) {
  const dist = new Map(sources.map((n) => [n, 0]));
  const via = new Map();
  // Binary heap of [distance, node]; an outdated entry is skipped when it comes up.
  const heap = sources.map((n) => [0, n]);
  const swap = (i, j) => { [heap[i], heap[j]] = [heap[j], heap[i]]; };
  const push = (entry) => {
    heap.push(entry);
    for (let i = heap.length - 1; i > 0 && heap[i][0] < heap[(i - 1) >> 1][0]; i = (i - 1) >> 1) swap(i, (i - 1) >> 1);
  };
  const pop = () => {
    swap(0, heap.length - 1);
    const top = heap.pop();
    for (let i = 0; ;) {
      const small = [2 * i + 1, 2 * i + 2].reduce((best, c) => (c < heap.length && heap[c][0] < heap[best][0] ? c : best), i);
      if (small === i) return top;
      swap(i, small);
      i = small;
    }
  };
  while (heap.length) {
    const [at, node] = pop();
    if (at > dist.get(node)) continue;
    for (const { to, segment } of nodes.get(node) || []) {
      const d = at + segment.length;
      if (d < (dist.get(to) ?? Infinity)) {
        dist.set(to, d);
        via.set(to, { from: node, segment });
        push([d, to]);
      }
    }
  }
  return { dist, via };
}

function farthest(dist) {
  return [...dist].reduce((best, entry) => (entry[1] > best[1] ? entry : best), [null, -1]);
}

export function walkBack(layout, via, target) {
  const segments = [];
  const ids = [target];
  for (let node = target; via.has(node); node = via.get(node).from) {
    segments.push(via.get(node).segment);
    ids.push(via.get(node).from);
  }
  return { segments, ids, line: ids.map((id) => layout.points[id]) };
}

/**
 * Where taxiway `own` meets the taxiway or runway that ends the closed section, or null when the map does
 * not show where: a point merely near the other one is not the junction.
 */
function junctions(net, nodes, ref) {
  const { points } = net.layout;
  const ids = [...nodes.keys()];
  let gap;
  let meets;
  if (ref.runway) {
    const end = runwayEnd(net, ref.runway);
    if (!end) return null;
    const { a, b, half } = end.runway;
    gap = (id) => distanceToLine(points[id], a, b);
    meets = ids.filter((id) => gap(id) <= half + ON_LINE_M);
    if (!meets.length) {
      // It may end at the holding point, short of the centreline: then it runs straight at the runway.
      meets = ids.filter((id) => {
        const links = nodes.get(id);
        if (links.length !== 1 || gap(id) > RUNWAY_END_M) return false;
        const on = move(points[id], bearing(points[links[0].to], points[id]), RUNWAY_END_M);
        const at = meeting(points[id], on, a, b);
        return Boolean(at) && at.t >= 0 && at.t <= 1 && at.u >= 0 && at.u <= 1;
      });
    }
  } else {
    const other = net.taxi.filter((s) => s.name === ref.taxiway && s.type !== PATH.PARKING);
    if (other.length === 0) return null;
    const touching = new Set(other.flatMap((s) => [s.start, s.end]));
    gap = (id) => Math.min(...other.map((s) => distanceToLine(points[id], s.a, s.b)));
    meets = ids.filter((id) => touching.has(id) || gap(id) <= ON_LINE_M);
  }
  if (meets.length) return meets;
  if (net.exact) return null;
  // The rule before junctions were worked out, kept for tests of the final check.
  const nearest = ids.map((id) => [id, gap(id)]).sort((x, y) => x[1] - y[1])[0];
  return nearest && nearest[1] <= (ref.runway ? RUNWAY_END_M : 60) ? [nearest[0]] : null;
}

export function traceTaxiway(net, place) {
  const own = net.taxi.filter((s) => s.name === place.name && s.type !== PATH.PARKING);
  if (own.length === 0) return { reason: `taxiway ${place.name} is not named in this scenery` };
  const nodes = adjacency(own);
  if (place.from) {
    const from = junctions(net, nodes, place.from);
    const to = junctions(net, nodes, place.to);
    if (!from || !to) {
      const missing = from ? place.to : place.from;
      return { reason: `${place.name} does not meet ${missing.runway ? `runway ${missing.runway}` : missing.taxiway} in this scenery` };
    }
    const { dist, via } = shortest(nodes, from);
    const target = to.filter((id) => dist.has(id)).sort((a, b) => dist.get(a) - dist.get(b))[0];
    if (target === undefined) return { reason: `taxiway ${place.name} is not continuous in this scenery` };
    return walkBack(net.layout, via, target);
  }
  // Whole taxiway: its two most distant ends, on its longest connected piece.
  let best = null;
  const seen = new Set();
  for (const id of nodes.keys()) {
    if (seen.has(id)) continue;
    const reach = shortest(nodes, [id]).dist;
    for (const n of reach.keys()) seen.add(n);
    const back = shortest(nodes, [farthest(reach)[0]]);
    const [target, length] = farthest(back.dist);
    if (!best || length > best.length) best = { length, target, via: back.via };
  }
  return walkBack(net.layout, best.via, best.target);
}

/** Position and direction at `metres` along a line. */
export function along(line, metres) {
  let left = metres;
  for (let i = 1; i < line.length; i += 1) {
    const step = distance(line[i - 1], line[i]);
    if (step > 0 && (left <= step || i === line.length - 1)) {
      const heading = bearing(line[i - 1], line[i]);
      return { at: move(line[i - 1], heading, Math.min(left, step)), heading };
    }
    left -= step;
  }
  return null;
}
