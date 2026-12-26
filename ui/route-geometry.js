/**
 * Pure route geometry for the map (Stage 2). No DOM, no MapLibre — unit-tested in
 * tests/route-geometry.test.mjs. Coordinates are [lon, lat] pairs.
 *
 * Antimeridian: longitudes are "unwrapped" into a continuous sequence (a step
 * of more than 180° is adjusted by ±360°), so a route HKG → across the Pacific
 * keeps growing past 180 instead of wrapping back across the whole map.
 * MapLibre renders continuous longitudes beyond ±180 correctly in each world copy.
 */

function finitePoint(p) {
  return Array.isArray(p) && Number.isFinite(Number(p[0])) && Number.isFinite(Number(p[1]));
}

/** Return points with continuous longitudes (each step ≤180° from the previous). */
export function unwrapLongitudes(points) {
  const out = [];
  let offset = 0;
  let prev = null;
  for (const p of points) {
    if (!finitePoint(p)) continue;
    let lon = Number(p[0]);
    const lat = Number(p[1]);
    if (prev !== null) {
      while (lon + offset - prev > 180) offset -= 360;
      while (lon + offset - prev < -180) offset += 360;
    }
    lon += offset;
    out.push([lon, lat]);
    prev = lon;
  }
  return out;
}

/**
 * Densified quadratic curve from a to b, bulging sideways by `bulge` (fraction
 * of the endpoint distance; sign picks the side). Longitudes are unwrapped
 * first so Pacific crossings stay continuous. Returns [lon,lat] pairs
 * (lon may exceed ±180 on purpose — see header).
 */
export function curvedLinePoints(a, b, { segments = 24, bulge = 0.14, side = 1 } = {}) {
  const pts = unwrapLongitudes([a, b]);
  if (pts.length < 2) return pts;
  const [x1, y1] = pts[0];
  const [x2, y2] = pts[1];
  const dx = x2 - x1;
  const dy = y2 - y1;
  const len = Math.hypot(dx, dy);
  if (len < 1e-9) return [pts[0], pts[1]];
  // Perpendicular (left of travel direction), scaled by bulge along the side.
  const mx = (x1 + x2) / 2 + (-dy / len) * len * bulge * side;
  const my = (y1 + y2) / 2 + (dx / len) * len * bulge * side;
  const out = [];
  const steps = Math.max(2, Math.round(segments));
  for (let i = 0; i <= steps; i += 1) {
    const t = i / steps;
    const mt = 1 - t;
    out.push([
      mt * mt * x1 + 2 * mt * t * mx + t * t * x2,
      mt * mt * y1 + 2 * mt * t * my + t * t * y2
    ]);
  }
  return out;
}

/** Midpoint of a (possibly unwrapped) segment, for labels. */
export function segmentMidpoint(a, b) {
  const pts = unwrapLongitudes([a, b]);
  if (pts.length < 2) return pts[0] || null;
  return [(pts[0][0] + pts[1][0]) / 2, (pts[0][1] + pts[1][1]) / 2];
}

/**
 * Planned-route GeoJSON-ready coordinates: waypoints in order, longitudes
 * unwrapped so the line never wraps around the world.
 */
export function routeLineCoordinates(waypoints) {
  return unwrapLongitudes((waypoints || []).map((w) => [w.lon, w.lat]));
}

/**
 * One label feature per segment that travels on an airway. SimBrief puts the
 * airway a fix was reached by on that fix (`via_airway`), so segment i
 * (points[i-1] → points[i]) is labelled with points[i].airway.
 */
export function airwaySegmentLabels(waypoints) {
  const pts = routeLineCoordinates(waypoints);
  const labels = [];
  for (let i = 1; i < pts.length; i += 1) {
    const airway = String(waypoints[i]?.airway || '').trim();
    if (!airway) continue;
    labels.push({ coordinates: segmentMidpoint(pts[i - 1], pts[i]), airway, from: waypoints[i - 1]?.ident || '', to: waypoints[i]?.ident || '' });
  }
  return labels;
}
