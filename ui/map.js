/**
 * Stage 1+2 map shell: MapLibre map behind the rail + sidebar, the dispatched
 * flight's route (planned OFP line, or a labelled direct dashed curve), and
 * the numbered roster legs.
 *
 * Privacy: the only web traffic this module causes is tile/style/font
 * requests to OpenFreeMap. No callsign, username or flight data is ever
 * put in a URL or sent anywhere; markers are drawn from the local page
 * state exposed by window.dispatchxMapState() in ui/app.js.
 * If the map cannot load, every panel still works (see #map-error).
 */
import { curvedLinePoints, routeLineCoordinates, airwaySegmentLabels, segmentMidpoint, formatAltitudeFeet, withEndpointAirports } from './route-geometry.js';

const STYLE_LIGHT = 'https://tiles.openfreemap.org/styles/positron';
const STYLE_DARK = 'https://tiles.openfreemap.org/styles/dark';
const STALE_MS = 10000;
const FALLBACK_CENTER = [114.1694, 22.3193]; // Hong Kong, only until a profile airport is known

const mapEl = document.getElementById('map');
const errorEl = document.getElementById('map-error');
const statusEl = document.getElementById('map-status');
const attributionSlot = document.getElementById('map-attribution');
const followToggle = document.getElementById('map-follow-toggle');
const rosterToggle = document.getElementById('map-roster-toggle');
const sidebarEl = document.getElementById('sidebar');
const topbarEl = document.querySelector('.topbar');

let map = null;
let mapReady = false;
let mapFailed = false;
let appliedTheme = null;
let airportMarkers = new Map(); // key: role:icao -> { marker, entry }
let aircraftMarker = null;
let aircraftPopup = null;
let fittedFor = null;
let userMovedMap = false;
let airportSignature = '';
let lastTelemetryKey = '';
let lastTelemetryStamp = null;
let lastTelemetryRealAt = 0;
let lastFollowAt = 0;
let lastStatusText = '';
let routeGeoData = null;
let rosterGeoData = null;
let routeSignature = '';
let rosterLayerSignature = '';
let rosterVisibleState = null;
let mapLayersRegistered = false;
const EMPTY_GEOJSON = { type: 'FeatureCollection', features: [] };

function esc(value) {
  return String(value ?? '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
}

function showMapError(message) {
  if (!errorEl) return;
  errorEl.textContent = `Map unavailable: ${message} The panels still work — use the rail on the left to open one.`;
  errorEl.classList.remove('hidden');
  setStatus('Map unavailable — panels still work');
}

function setStatus(text) {
  if (!statusEl || text === lastStatusText) return;
  lastStatusText = text;
  statusEl.textContent = text;
}

function measureTopbar() {
  if (!topbarEl) return;
  const h = Math.ceil(topbarEl.getBoundingClientRect().height);
  if (h > 0 && document.documentElement.style.getPropertyValue('--topbar-h') !== `${h}px`) {
    document.documentElement.style.setProperty('--topbar-h', `${h}px`);
  }
}

function panelIsOpen() {
  return !document.body.classList.contains('panel-closed');
}

/** Keep MapLibre's attribution in our own slot, above the map and unobscured by panels. */
function adoptAttribution() {
  if (!mapEl || !attributionSlot || mapFailed) return;
  const attrib = mapEl.querySelector('.maplibregl-ctrl-attrib');
  if (attrib && attrib.parentElement !== attributionSlot) {
    attributionSlot.appendChild(attrib);
  }
  attributionSlot.classList.toggle('hidden', !attributionSlot.querySelector('.maplibregl-ctrl-attrib'));
}

function airportIndex(state) {
  const byIata = new Map();
  const byIcao = new Map();
  for (const [iata, ap] of Object.entries(state?.airports || {})) {
    if (!ap || !Number.isFinite(Number(ap.lat)) || !Number.isFinite(Number(ap.lon))) continue;
    const entry = { iata, icao: String(ap.icao || '').toUpperCase(), name: String(ap.name || iata), lat: Number(ap.lat), lon: Number(ap.lon) };
    byIata.set(iata.toUpperCase(), entry);
    if (entry.icao) byIcao.set(entry.icao, entry);
  }
  return { byIata, byIcao };
}

function lookupAirport(index, code) {
  if (!code) return null;
  const key = String(code).toUpperCase();
  return index.byIata.get(key) || index.byIcao.get(key) || null;
}

const ROLE_LABEL = { DEP: 'Departure', ARR: 'Arrival', ALTN: 'Alternate', HUB: 'Hub base' };

function resolveFlightAirports(state) {
  const index = airportIndex(state);
  const armed = state?.armedFlight || {};
  const leg = state?.activeLeg || {};
  const sb = state?.simBrief || {};
  const df = state?.dispatchFlight || {};
  const rel = state?.dispatchRelease || {};
  const wanted = [
    ['DEP', df.orig || armed.orig || leg.orig || sb.orig],
    ['ARR', df.dest || armed.dest || leg.dest || sb.dest],
    // Alternate as soon as the Dispatch Release names one (Stage 2), else OFP/armed.
    ['ALTN', armed.altnIcao || df.altnIcao || rel.altnIcao || sb.altn]
  ];
  const out = [];
  const seen = new Set();
  for (const [role, code] of wanted) {
    const ap = lookupAirport(index, code);
    if (!ap || seen.has(ap.icao || ap.iata)) continue;
    seen.add(ap.icao || ap.iata);
    out.push({ ...ap, role });
  }
  if (!out.length) {
    const hub = lookupAirport(index, state?.hub);
    if (hub) out.push({ ...hub, role: 'HUB' });
  }
  return out;
}

function syncAirportMarkers(entries) {
  if (!mapReady || !map) return;
  const wanted = new Map(entries.map((e) => [`${e.role}:${e.icao || e.iata}`, e]));
  for (const [key, rec] of [...airportMarkers.entries()]) {
    if (!wanted.has(key)) {
      rec.marker.remove();
      airportMarkers.delete(key);
    }
  }
  for (const [key, entry] of wanted) {
    const existing = airportMarkers.get(key);
    if (existing) {
      existing.marker.setLngLat([entry.lon, entry.lat]);
      continue;
    }
    const el = document.createElement('div');
    el.className = `map-marker map-marker--${entry.role.toLowerCase()}`;
    el.innerHTML = `<span class="map-marker-box">${esc(entry.iata || entry.icao)} ${esc(entry.role)}</span><span class="map-marker-pin" aria-hidden="true"></span>`;
    const popup = new window.maplibregl.Popup({ offset: 18, closeButton: false })
      .setHTML(`<strong>${esc(entry.iata || entry.icao)}${entry.icao && entry.icao !== entry.iata ? ` · ${esc(entry.icao)}` : ''}</strong><br>${esc(entry.name)}<br><span class="muted">${esc(ROLE_LABEL[entry.role] || entry.role)}</span>`);
    // Anchor bottom (+5px offset) so the pin dot sits exactly on the airport / line end.
    const marker = new window.maplibregl.Marker({ element: el, anchor: 'bottom', offset: [entry.role === 'ALTN' ? 30 : 0, 5] })
      .setLngLat([entry.lon, entry.lat])
      .setPopup(popup)
      .addTo(map);
    airportMarkers.set(key, { marker, entry });
  }
}

function telemetryPosition(state) {
  const t = state?.telemetry;
  if (!t) return null;
  const lat = Number(t.lat);
  const lon = Number(t.lon);
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || lat < -90 || lat > 90 || lon < -180 || lon > 180) return null;
  if (lat === 0 && lon === 0) return null; // "no fix" sentinel from the tracker, never a real position to draw
  const ts = Number(t.timestampMs);
  const ageMs = Number.isFinite(ts) && ts > 0 ? Date.now() - ts : Infinity;
  return { lat, lon, hdgDeg: Number(t.hdgDeg) || 0, altFt: t.altFt, gsKt: t.gsKt, stale: ageMs > STALE_MS, ageMs };
}

function ageText(ageMs) {
  if (!Number.isFinite(ageMs)) return 'age unknown';
  const s = Math.round(ageMs / 1000);
  if (s < 60) return `${s}s ago`;
  const m = Math.round(s / 60);
  return m < 60 ? `${m}m ago` : `${Math.round(m / 60)}h ago`;
}

// Top-view aircraft pointing up (north), so CSS rotate(hdgDeg) is exact.
const PLANE_SVG = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 1.8 L14.8 8.6 L21 12.6 L21 15.8 L14.8 13.9 L14.8 18.8 L17.4 21.2 L17.4 22.6 L12 21.4 L6.6 22.6 L6.6 21.2 L9.2 18.8 L9.2 13.9 L3 15.8 L3 12.6 L9.2 8.6 Z" fill="currentColor" stroke="none"/></svg>';

function syncAircraftMarker(pos) {
  if (!mapReady || !map) return;
  if (!pos) {
    if (aircraftMarker) { aircraftMarker.remove(); aircraftMarker = null; aircraftPopup = null; }
    lastTelemetryKey = '';
    return;
  }
  const key = `${pos.lat},${pos.lon},${pos.hdgDeg},${pos.stale}`;
  if (key === lastTelemetryKey && aircraftMarker) return;
  lastTelemetryKey = key;
  if (!aircraftMarker) {
    const el = document.createElement('div');
    el.className = 'aircraft-marker';
    el.innerHTML = `<span class="aircraft-glyph">${PLANE_SVG}</span><span class="aircraft-stale-badge">LAST KNOWN</span>`;
    aircraftPopup = new window.maplibregl.Popup({ offset: 16, closeButton: false });
    // setLngLat before addTo: a marker with no position fails inside MapLibre on add.
    aircraftMarker = new window.maplibregl.Marker({ element: el })
      .setLngLat([pos.lon, pos.lat])
      .setPopup(aircraftPopup)
      .addTo(map);
  }
  const el = aircraftMarker.getElement();
  el.classList.toggle('is-stale', pos.stale);
  const glyph = el.querySelector('.aircraft-glyph');
  if (glyph) glyph.style.transform = `rotate(${pos.hdgDeg}deg)`;
  aircraftMarker.setLngLat([pos.lon, pos.lat]);
  aircraftPopup.setHTML(pos.stale
    ? `<strong>Last known aircraft position</strong><br><span class="muted">Updated ${esc(ageText(pos.ageMs))}. Not live.</span>`
    : `<strong>Aircraft (live telemetry)</strong><br><span class="muted">${esc(pos.lat.toFixed(4))}, ${esc(pos.lon.toFixed(4))} · heading ${esc(String(Math.round(pos.hdgDeg)).padStart(3, '0'))}°</span>`);
  if (followToggle?.checked && !pos.stale && Date.now() - lastFollowAt > 1000) {
    lastFollowAt = Date.now();
    map.easeTo({ center: [pos.lon, pos.lat], duration: 800 });
  }
}

function mapThemeColors() {
  return currentTheme() === 'dark'
    ? { planned: '#65cfcd', line: '#4fd1c5', sidStar: '#cca768', halo: '#151e1e', text: '#e9f0ef', next: '#65cfcd', later: '#98aba8' }
    : { planned: '#005352', line: '#006564', sidStar: '#86681d', halo: '#ffffff', text: '#111c1b', next: '#005352', later: '#526360' };
}

const ROSTER_LAYER_IDS = ['roster-line-hit', 'roster-line', 'endpoint-dots'];
let rosterMidMarkers = new Map(); // legId#order -> { marker } (square-box HTML markers)
let endpointGeoData = null;
let endpointSignature = '';

/** The dispatched flight's route: planned OFP line only when its endpoints match the Dispatch Release. */
function buildFlightRoute(state, entries) {
  const dep = entries.find((e) => e.role === 'DEP');
  const arr = entries.find((e) => e.role === 'ARR');
  if (!dep || !arr) return { kind: 'none' };
  const sb = state?.simBrief || null;
  const df = state?.dispatchFlight || {};
  if (sb && (sb.orig || sb.dest)) {
    const ofpOrig = String(sb.orig || '').toUpperCase();
    const ofpDest = String(sb.dest || '').toUpperCase();
    const dispOrig = String(df.origIcao || dep.icao || '').toUpperCase();
    const dispDest = String(df.destIcao || arr.icao || '').toUpperCase();
    if (ofpOrig && ofpDest && dispOrig && dispDest && (ofpOrig !== dispOrig || ofpDest !== dispDest)) {
      return { kind: 'mismatch', ofpOrig, ofpDest, dispOrig, dispDest };
    }
    const rawWaypoints = (sb.waypoints || []).filter((w) => Number.isFinite(Number(w?.lat)) && Number.isFinite(Number(w?.lon)));
    if (rawWaypoints.length >= 2) {
      // The navlog may omit the airports themselves: start/end the line there without doubling a point.
      return { kind: 'planned', waypoints: withEndpointAirports(rawWaypoints, dep, arr) };
    }
  }
  return { kind: 'direct', from: dep, to: arr };
}

function routeNoteText(route) {
  if (route.kind === 'planned') return ' · Planned OFP route';
  if (route.kind === 'direct') return ' · Direct, not the planned route';
  if (route.kind === 'mismatch') return ` · OFP ${route.ofpOrig}→${route.ofpDest} ≠ Release ${route.dispOrig}→${route.dispDest} — route not drawn`;
  return '';
}

function buildRouteGeoJSON(route) {
  const features = [];
  if (route.kind === 'planned') {
    const coords = routeLineCoordinates(route.waypoints);
    features.push({ type: 'Feature', properties: { kind: 'planned' }, geometry: { type: 'LineString', coordinates: coords } });
    route.waypoints.forEach((w, i) => {
      features.push({
        type: 'Feature',
        properties: {
          kind: 'waypoint',
          ident: String(w.ident || ''),
          name: String(w.name || ''),
          type: String(w.type || ''),
          airway: String(w.airway || ''),
          altitudeFeet: w.altitudeFeet == null ? '' : String(w.altitudeFeet),
          stage: String(w.stage || ''),
          isSidStar: w.isSidStar ? 'true' : 'false'
        },
        geometry: { type: 'Point', coordinates: coords[i] || [w.lon, w.lat] }
      });
    });
    for (const seg of airwaySegmentLabels(route.waypoints)) {
      features.push({
        type: 'Feature',
        properties: { kind: 'airway', airway: seg.airway, from: seg.from, to: seg.to },
        geometry: { type: 'Point', coordinates: seg.coordinates }
      });
    }
  } else if (route.kind === 'direct') {
    // Bulge right/south of travel, opposite the roster outbound arc, so the two lines/labels separate.
    const coords = curvedLinePoints([route.from.lon, route.from.lat], [route.to.lon, route.to.lat], { segments: 32, bulge: 0.12, side: -1 });
    features.push({ type: 'Feature', properties: { kind: 'direct' }, geometry: { type: 'LineString', coordinates: coords } });
    // Label sits past the midpoint so it doesn't collide with roster leg 1's number on the same sector.
    const mid = coords[Math.floor(coords.length * 0.68)];
    if (mid) {
      features.push({
        type: 'Feature',
        properties: { kind: 'direct-label', label: 'direct, not the planned route' },
        geometry: { type: 'Point', coordinates: mid }
      });
    }
  }
  return { type: 'FeatureCollection', features };
}

function buildRosterGeoJSON(state) {
  const index = airportIndex(state);
  const features = [];
  const seenInPairing = new Map();
  for (const leg of state?.rosterLegs || []) {
    const a = lookupAirport(index, leg.orig);
    const b = lookupAirport(index, leg.dest);
    if (!a || !b) continue;
    const status = leg.completed ? 'logged' : (leg.legId && leg.legId === state.nextLegId ? 'next' : 'later');
    const isDispatch = Boolean(state?.dispatchFlight?.legId && leg.legId === state.dispatchFlight.legId);
    const nthInPairing = seenInPairing.get(leg.pairingId) || 0;
    seenInPairing.set(leg.pairingId, nthInPairing + 1);
    // Same sign for both directions: the perpendicular flips with travel
    // direction, so outbound and return bulge to opposite geographic sides.
    const side = leg.direction === 'inbound' || leg.direction === 'outbound' ? 1 : (nthInPairing % 2 ? -1 : 1);
    const routeDeg = Math.hypot(b.lon - a.lon, b.lat - a.lat);
    const coords = curvedLinePoints([a.lon, a.lat], [b.lon, b.lat], { segments: 20, bulge: 0.16, side });
    const labelText = `${leg.order}${leg.completed ? ' ✓' : ''}${status === 'next' ? ' NEXT' : ''}${isDispatch && status !== 'next' ? ' · DISPATCH' : ''}`;
    const props = {
      kind: 'roster-line',
      status,
      isDispatch: isDispatch ? 'true' : 'false',
      legId: String(leg.legId || ''),
      pairingId: String(leg.pairingId || ''),
      order: String(leg.order),
      label: labelText,
      flightNumber: String(leg.flightNumber || ''),
      origText: `${a.iata || a.icao} (${a.icao || a.iata})`,
      destText: `${b.iata || b.icao} (${b.icao || b.iata})`
    };
    features.push({ type: 'Feature', properties: props, geometry: { type: 'LineString', coordinates: coords } });
    // Number sits at 35% from each leg's own origin: outbound at 35% HKG→dest,
    // return at 35% dest→HKG (=65% along the axis), so out-and-return pairs don't overlap.
    // On short routes that is still too close to the origin airport box, so use
    // the middle (the opposing bulges then separate the pair perpendicularly).
    const midT = routeDeg < 10 ? 0.5 : 0.35;
    const mid = coords[Math.min(coords.length - 1, Math.floor(coords.length * midT))];
    if (mid) {
      features.push({ type: 'Feature', properties: { ...props, kind: 'roster-mid' }, geometry: { type: 'Point', coordinates: mid } });
    }
  }
  return { type: 'FeatureCollection', features };
}

function rosterRouteVisible() {
  if (rosterToggle?.checked) return true;
  const shell = document.getElementById('app-shell');
  return panelIsOpen() && shell?.dataset.activePanel === 'roster';
}

function ensureMapLayers() {
  if (!map || !mapReady) return;
  const c = mapThemeColors();
  if (!map.getSource('roster-route')) {
    map.addSource('roster-route', { type: 'geojson', data: rosterGeoData || EMPTY_GEOJSON });
    map.addLayer({
      id: 'roster-line-hit', type: 'line', source: 'roster-route', layout: {},
      paint: { 'line-color': '#000000', 'line-opacity': 0, 'line-width': 14 },
      filter: ['==', ['get', 'kind'], 'roster-line']
    });
    map.addLayer({
      id: 'roster-line', type: 'line', source: 'roster-route', layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: {
        'line-color': ['match', ['get', 'status'], 'next', c.next, 'logged', c.later, c.later],
        'line-opacity': ['match', ['get', 'status'], 'next', 1, 'logged', 0.3, 0.55],
        'line-width': ['match', ['get', 'status'], 'next', 4, 2.5]
      },
      filter: ['==', ['get', 'kind'], 'roster-line']
    });
    // Leg numbers are square-box HTML markers (syncRosterMidMarkers), not pills/circles.
  }
  if (!map.getSource('endpoints')) {
    map.addSource('endpoints', { type: 'geojson', data: endpointGeoData || EMPTY_GEOJSON });
    map.addLayer({
      id: 'endpoint-dots', type: 'circle', source: 'endpoints',
      paint: {
        'circle-radius': 6,
        'circle-color': ['match', ['get', 'next'], 'true', c.next, c.halo],
        'circle-stroke-color': ['match', ['get', 'next'], 'true', c.next, c.later],
        'circle-stroke-width': 2.5
      }
    });
  }
  if (!map.getSource('flight-route')) {
    map.addSource('flight-route', { type: 'geojson', data: routeGeoData || EMPTY_GEOJSON });
    map.addLayer({
      id: 'route-line-planned', type: 'line', source: 'flight-route', layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: { 'line-color': c.planned, 'line-width': 3, 'line-opacity': 0.95 },
      filter: ['==', ['get', 'kind'], 'planned']
    });
    map.addLayer({
      id: 'route-line-direct', type: 'line', source: 'flight-route', layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: { 'line-color': c.line, 'line-width': 2.5, 'line-dasharray': [2, 2], 'line-opacity': 0.9 },
      filter: ['==', ['get', 'kind'], 'direct']
    });
    map.addLayer({
      id: 'route-points', type: 'circle', source: 'flight-route',
      paint: {
        'circle-radius': ['match', ['get', 'isSidStar'], 'true', 6, 4.5],
        'circle-color': ['match', ['get', 'isSidStar'], 'true', c.sidStar, c.planned],
        'circle-stroke-color': c.halo,
        'circle-stroke-width': 1.5
      },
      filter: ['==', ['get', 'kind'], 'waypoint']
    });
    // Invisible fat hit area so points are tappable on iPad, not just 5px dots.
    map.addLayer({
      id: 'route-points-hit', type: 'circle', source: 'flight-route',
      paint: { 'circle-radius': 14, 'circle-color': '#000000', 'circle-opacity': 0 },
      filter: ['==', ['get', 'kind'], 'waypoint']
    });
    map.addLayer({
      id: 'route-labels', type: 'symbol', source: 'flight-route', minzoom: 7, layout: {
        'text-field': ['get', 'ident'],
        'text-font': ['Noto Sans Bold'],
        'text-size': 11,
        'text-offset': [0, -1.1],
        'text-anchor': 'bottom',
        'text-allow-overlap': false
      },
      paint: { 'text-color': c.planned, 'text-halo-color': c.halo, 'text-halo-width': 1.5 },
      filter: ['==', ['get', 'kind'], 'waypoint']
    });
    map.addLayer({
      id: 'route-airway-labels', type: 'symbol', source: 'flight-route', minzoom: 8, layout: {
        'text-field': ['get', 'airway'],
        'text-font': ['Noto Sans Regular'],
        'text-size': 11,
        'text-allow-overlap': false
      },
      paint: { 'text-color': c.text, 'text-halo-color': c.halo, 'text-halo-width': 1.5 },
      filter: ['==', ['get', 'kind'], 'airway']
    });
    map.addLayer({
      id: 'route-direct-label', type: 'symbol', source: 'flight-route', minzoom: 5, layout: {
        'text-field': ['get', 'label'],
        'text-font': ['Noto Sans Bold'],
        'text-size': 12,
        'text-offset': [0, -1.2],
        'text-anchor': 'bottom',
        'text-allow-overlap': false
      },
      paint: { 'text-color': c.line, 'text-halo-color': c.halo, 'text-halo-width': 2 },
      filter: ['==', ['get', 'kind'], 'direct-label']
    });
  }
  const vis = rosterRouteVisible() ? 'visible' : 'none';
  if (vis !== rosterVisibleState) {
    rosterVisibleState = vis;
    for (const id of ROSTER_LAYER_IDS) {
      if (map.getLayer(id)) map.setLayoutProperty(id, 'visibility', vis);
    }
  }
  if (!mapLayersRegistered) {
    mapLayersRegistered = true;
    const routePopup = new window.maplibregl.Popup({ offset: 12, closeButton: false });
    const waypointClick = (ev) => {
      const f = ev.features?.[0];
      if (!f) return;
      const p = f.properties;
      const rows = [`<strong>${esc(p.ident || 'Waypoint')}</strong>`];
      if (p.name && p.name !== p.ident) rows.push(`<span class="muted">${esc(p.name)}${p.type ? ` · ${esc(p.type)}` : ''}</span>`);
      rows.push(`Airway: ${esc(p.airway || '— (direct leg)')}`);
      rows.push(`Planned altitude: ${esc(formatAltitudeFeet(p.altitudeFeet))}`);
      if (p.isSidStar === 'true') rows.push(`<span class="muted">SID/STAR point${p.stage ? ` · ${esc(p.stage)}` : ''}</span>`);
      routePopup.setLngLat(ev.lngLat).setHTML(rows.join('<br>')).addTo(map);
    };
    map.on('click', 'route-points', waypointClick);
    map.on('click', 'route-points-hit', waypointClick);
    const rosterClick = (ev) => {
      const f = ev.features?.[0];
      if (!f) return;
      const p = f.properties;
      const statusText = p.status === 'next' ? 'Next flight to log' : p.status === 'logged' ? 'Logged' : 'Upcoming';
      routePopup.setLngLat(ev.lngLat).setHTML(
        `<strong>Leg ${esc(p.order)} · ${esc(p.flightNumber || '')} ${esc(p.origText || '')} → ${esc(p.destText || '')}</strong><br><span class="muted">${esc(statusText)}${p.isDispatch === 'true' ? ' · on Dispatch Release' : ''}</span>`
      ).addTo(map);
      window.dispatchxSelectPairing?.(p.pairingId);
    };
    map.on('click', 'roster-line-hit', rosterClick);
    map.on('mousemove', (ev) => {
      const hit = map.queryRenderedFeatures(ev.point, { layers: ['route-points-hit', 'roster-line-hit'].filter((id) => map.getLayer(id)) });
      map.getCanvas().style.cursor = hit.length ? 'pointer' : '';
    });
  }
}

function syncFlightRoute(state, entries) {
  const route = buildFlightRoute(state, entries);
  const sig = route.kind === 'planned'
    ? `planned:${route.waypoints.map((w) => `${w.ident}@${w.lat},${w.lon}`).join('|')}`
    : route.kind === 'direct' ? `direct:${route.from.icao}:${route.to.icao}` : route.kind;
  if (sig !== routeSignature) {
    routeSignature = sig;
    routeGeoData = buildRouteGeoJSON(route);
    const src = map?.getSource?.('flight-route');
    if (src) src.setData(routeGeoData);
  }
  return route;
}

function syncRosterRoute(state) {
  const legs = state?.rosterLegs || [];
  const sig = legs.map((l) => `${l.legId}:${l.completed ? 1 : 0}`).join('|')
    + `#next=${state?.nextLegId || ''}#dispatch=${state?.dispatchFlight?.legId || ''}#profile=${state?.profileId || ''}`;
  if (sig !== rosterLayerSignature) {
    rosterLayerSignature = sig;
    rosterGeoData = buildRosterGeoJSON(state);
    const src = map?.getSource?.('roster-route');
    if (src) src.setData(rosterGeoData);
  }
  // Visibility depends on panel/toggle, checked every tick by ensureMapLayers.
}

/**
 * Square-box leg-number markers at each roster leg midpoint (no pills/circles).
 * Legs that fly the same track on later dates share a midpoint: group them
 * into ONE box (e.g. "3, 9") so every number stays visible instead of hiding
 * behind its twin. Clicking selects the NEXT leg's pairing if one is grouped,
 * otherwise the first leg's.
 */
function syncRosterMidMarkers() {
  if (!mapReady || !map) return;
  const visible = rosterRouteVisible();
  const feats = (rosterGeoData?.features || []).filter((f) => f.properties?.kind === 'roster-mid');
  const groups = new Map();
  for (const f of feats) {
    const [lon, lat] = f.geometry.coordinates;
    const k = `${Number(lon).toFixed(3)},${Number(lat).toFixed(3)}`;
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
    wanted.set(k, { feature: sorted[0], members: sorted, label, anyNext, allLogged, anyDispatch });
  }
  for (const [key, rec] of [...rosterMidMarkers.entries()]) {
    if (!visible || !wanted.has(key)) { rec.marker.remove(); rosterMidMarkers.delete(key); }
  }
  if (!visible) return;
  for (const [key, g] of wanted) {
    const existing = rosterMidMarkers.get(key);
    if (existing) { existing.marker.setLngLat(g.feature.geometry.coordinates); continue; }
    const clickTarget = g.members.find((f) => f.properties.status === 'next') || g.members[0];
    const el = document.createElement('div');
    el.className = 'roster-box'
      + (g.anyNext ? ' is-next' : '')
      + (!g.anyNext && g.allLogged ? ' is-logged' : '')
      + (g.anyDispatch && !g.anyNext ? ' is-dispatch' : '');
    el.textContent = g.label;
    el.title = g.members.map((f) => `Leg ${f.properties.order} · ${f.properties.flightNumber || ''} ${f.properties.origText || ''} → ${f.properties.destText || ''}`).join('\n');
    el.addEventListener('click', (ev) => { ev.stopPropagation(); window.dispatchxSelectPairing?.(clickTarget.properties.pairingId); });
    const marker = new window.maplibregl.Marker({ element: el })
      .setLngLat(g.feature.geometry.coordinates)
      .addTo(map);
    rosterMidMarkers.set(key, { marker });
  }
}

/** Highlighted dots at roster line ends (flight airports already carry a pin dot). */
function syncEndpointDots(state, entries) {
  const flightCoords = new Set(entries.map((e) => `${e.lat},${e.lon}`));
  const index = airportIndex(state);
  const byCoord = new Map();
  for (const leg of state?.rosterLegs || []) {
    const status = leg.completed ? 'logged' : (leg.legId && leg.legId === state.nextLegId ? 'next' : 'later');
    for (const code of [leg.orig, leg.dest]) {
      const ap = lookupAirport(index, code);
      if (!ap) continue;
      const k = `${ap.lat},${ap.lon}`;
      if (flightCoords.has(k)) continue;
      const ex = byCoord.get(k);
      if (ex) { if (status === 'next') ex.properties.next = 'true'; continue; }
      byCoord.set(k, {
        type: 'Feature',
        properties: { kind: 'roster-end', next: status === 'next' ? 'true' : 'false' },
        geometry: { type: 'Point', coordinates: [ap.lon, ap.lat] }
      });
    }
  }
  const sig = [...byCoord.entries()].map(([k, f]) => `${k}:${f.properties.next}`).join('|');
  if (sig !== endpointSignature) {
    endpointSignature = sig;
    endpointGeoData = { type: 'FeatureCollection', features: [...byCoord.values()] };
    const src = map?.getSource?.('endpoints');
    if (src) src.setData(endpointGeoData);
  }
}

function routeFitPoints(route) {
  if (!route) return [];
  const line = (routeGeoData?.features || []).find((f) => f.geometry?.type === 'LineString');
  return line ? line.geometry.coordinates : [];
}

function allFitPoints(route) {
  // Fit the flight route (plus its airports). Roster legs repeated on later
  // dates share the same ground track, so including every roster line would
  // squeeze the fit into the panel strip and stack their numbers anyway.
  return routeFitPoints(route);
}

function updateStatus(state, pos, entries, route) {
  if (mapFailed) return;
  const note = route ? routeNoteText(route) : '';
  if (!pos) {
    setStatus(state?.armedFlight ? `ACARS armed (${state.phase || ''}) — waiting for telemetry${note}` : `No live aircraft position${note}`);
    return;
  }
  if (pos.stale) {
    setStatus(`Aircraft position stale · last update ${ageText(pos.ageMs)}${note}`);
    return;
  }
  const bits = ['Aircraft live'];
  if (Number.isFinite(Number(pos.altFt))) bits.push(`${Math.round(Number(pos.altFt)).toLocaleString('en-US')} ft`);
  if (Number.isFinite(Number(pos.gsKt))) bits.push(`${Math.round(Number(pos.gsKt))} kt`);
  if (entries.length) bits.push(entries.map((e) => `${e.role} ${e.iata || e.icao}`).join(' · '));
  setStatus(bits.join(' · ') + note);
}

function fitPadding() {
  const top = Number.parseInt(getComputedStyle(document.documentElement).getPropertyValue('--topbar-h'), 10) || 64;
  // Room beyond every obstacle (header, panel, toolbar) plus a marker box's
  // height, so no box/number is half-hidden under chrome at any supported size.
  let left = 120;
  const bottom = 96;
  if (panelIsOpen() && sidebarEl) {
    const r = sidebarEl.getBoundingClientRect();
    if (r.width > 0) left = Math.max(left, Math.ceil(r.right) + 64);
  }
  const toolbar = document.querySelector('.map-toolbar');
  const toolbarRight = toolbar ? Math.round(window.innerWidth - toolbar.getBoundingClientRect().left) + 16 : 0;
  let right = Math.max(96, Math.min(toolbarRight, 320));
  // Never let padding exceed the window (at 744px the panel leaves a narrow
  // strip): keep at least 160px of map, shrinking the right side first.
  const minInnerWidth = 160;
  if (left + right > window.innerWidth - minInnerWidth) {
    right = Math.max(48, window.innerWidth - minInnerWidth - left);
  }
  if (left + right > window.innerWidth - minInnerWidth) {
    left = Math.max(56, window.innerWidth - minInnerWidth - right);
  }
  return { top: top + 150, bottom, left, right };
}

function fitToEntries(entries, pos, extraPoints = []) {
  if (!mapReady || !map) return;
  const pts = entries.map((e) => [e.lon, e.lat]).concat(extraPoints.filter((p) => Array.isArray(p) && p.length >= 2));
  if (pos && !pts.some(([lon, lat]) => lon === pos.lon && lat === pos.lat)) pts.push([pos.lon, pos.lat]);
  if (!pts.length) return;
  const padding = fitPadding();
  if (pts.length === 1) {
    map.easeTo({ center: pts[0], zoom: Math.max(map.getZoom(), 7), padding, duration: 700 });
    return;
  }
  const bounds = pts.reduce((b, p) => b.extend(p), new window.maplibregl.LngLatBounds(pts[0], pts[0]));
  map.fitBounds(bounds, { padding, duration: 700, maxZoom: 10 });
}

function applyState(state) {
  if (!state) return;
  const entries = resolveFlightAirports(state);
  let pos = telemetryPosition(state);
  if (pos) {
    // Stale = old timestamp OR no new telemetry seen for STALE_MS of real time.
    // (Demo-mode timestamps run on an accelerated clock, so wall-clock age alone is not enough.)
    const stamp = state.telemetry?.timestampMs;
    if (stamp !== lastTelemetryStamp) {
      lastTelemetryStamp = stamp;
      lastTelemetryRealAt = Date.now();
    }
    const realAge = Date.now() - lastTelemetryRealAt;
    if (realAge > STALE_MS) {
      const tsAge = Number.isFinite(pos.ageMs) && pos.ageMs > 0 ? pos.ageMs : realAge;
      pos = { ...pos, stale: true, ageMs: Math.max(tsAge, realAge) };
    }
  } else {
    lastTelemetryStamp = null;
    lastTelemetryRealAt = 0;
  }
  syncAirportMarkers(entries);
  syncAircraftMarker(pos);
  const route = syncFlightRoute(state, entries);
  syncRosterRoute(state);
  syncEndpointDots(state, entries);
  ensureMapLayers();
  syncRosterMidMarkers();
  updateStatus(state, pos, entries, route);
  const signature = entries.map((e) => `${e.role}:${e.icao || e.iata}`).join('|');
  // Refit when the flight, its route, or the panel width class changes — unless
  // the user has panned/zoomed the map themselves, in which case leave their view alone.
  const panelClass = document.getElementById('app-shell')?.dataset.activePanel || '';
  const fitKey = `${signature}#${routeSignature}#${panelClass}#${panelIsOpen() ? 'open' : 'closed'}#${rosterRouteVisible() ? 'roster-on' : 'roster-off'}`;
  // Only consume the fit once the map is ready: an early no-op fit must retry next tick.
  if (signature && fitKey !== fittedFor && mapReady && map) {
    const shouldFit = !userMovedMap;
    fittedFor = fitKey;
    if (shouldFit) fitToEntries(entries, pos, allFitPoints(route));
  }
  airportSignature = signature;
}

function currentTheme() {
  return document.documentElement.getAttribute('data-theme') === 'dark' ? 'dark' : 'light';
}

function syncTheme() {
  if (!map || mapFailed) return;
  const theme = currentTheme();
  if (theme === appliedTheme) return;
  appliedTheme = theme;
  if (mapReady) {
    map.setStyle(theme === 'dark' ? STYLE_DARK : STYLE_LIGHT);
    fittedFor = null; // refit cleanly under the new style on the next tick
  }
}

function initMap() {
  if (!window.maplibregl) {
    mapFailed = true;
    showMapError('The local map library could not be loaded.');
    return;
  }
  let centre = FALLBACK_CENTER;
  try {
    const st = window.dispatchxMapState?.();
    const entries = st ? resolveFlightAirports(st) : [];
    if (entries.length) centre = [entries[0].lon, entries[0].lat];
  } catch { /* fall back to the default centre */ }
  try {
    appliedTheme = currentTheme();
    map = new window.maplibregl.Map({
      container: 'map',
      style: appliedTheme === 'dark' ? STYLE_DARK : STYLE_LIGHT,
      center: centre,
      zoom: 6,
      attributionControl: { compact: false },
      dragRotate: false,
      touchPitch: false,
      pitchWithRotate: false
    });
  } catch (err) {
    mapFailed = true;
    showMapError(err?.message ? String(err.message) : 'The map could not start (WebGL may be unavailable).');
    return;
  }
  map.on('movestart', (ev) => {
    if (ev?.originalEvent) userMovedMap = true;
  });
  map.on('load', () => {
    mapReady = true;
    adoptAttribution();
    try { applyState(window.dispatchxMapState?.()); } catch { /* next tick retries */ }
    ensureMapLayers();
  });
  map.on('styledata', () => {
    adoptAttribution();
    // A theme change replaces the style (and our layers with it): re-add them.
    if (mapReady && map.isStyleLoaded?.()) ensureMapLayers();
  });
  map.on('error', (ev) => {
    if (!mapReady) showMapError('Map data could not be loaded (network or provider unavailable).');
    if (ev?.error && !mapReady) { /* keep the single note above */ }
  });
}

// Panel close/open (rail clicks reopen via switchTab in ui/app.js).
document.getElementById('panel-close-btn')?.addEventListener('click', () => {
  document.body.classList.add('panel-closed');
  measureTopbar();
});
document.addEventListener('keydown', (ev) => {
  if (ev.key !== 'Escape' || !panelIsOpen()) return;
  const tag = ev.target?.tagName;
  if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') return;
  document.body.classList.add('panel-closed');
});

try {
  followToggle.checked = localStorage.getItem('dispatchx_map_follow') === '1';
} catch { /* private mode: default off */ }
followToggle?.addEventListener('change', () => {
  try { localStorage.setItem('dispatchx_map_follow', followToggle.checked ? '1' : '0'); } catch { /* ignore */ }
  if (followToggle.checked && mapReady) {
    try {
      const pos = telemetryPosition(window.dispatchxMapState?.());
      if (pos && !pos.stale) map.easeTo({ center: [pos.lon, pos.lat], duration: 700 });
    } catch { /* ignore */ }
  }
});
document.getElementById('map-fit-btn')?.addEventListener('click', () => {
  userMovedMap = false;
  try {
    const state = window.dispatchxMapState?.();
    if (state) {
      const entries = resolveFlightAirports(state);
      const route = syncFlightRoute(state, entries);
      fitToEntries(entries, telemetryPosition(state), allFitPoints(route));
    }
  } catch { /* ignore */ }
});
try {
  rosterToggle.checked = localStorage.getItem('dispatchx_map_roster') === '1';
} catch { /* private mode: default off */ }
rosterToggle?.addEventListener('change', () => {
  try { localStorage.setItem('dispatchx_map_roster', rosterToggle.checked ? '1' : '0'); } catch { /* ignore */ }
  rosterVisibleState = null; // force visibility re-evaluation on the next tick
});
document.getElementById('map-zoom-in')?.addEventListener('click', () => { userMovedMap = true; map?.zoomIn(); });
document.getElementById('map-zoom-out')?.addEventListener('click', () => { userMovedMap = true; map?.zoomOut(); });

if (topbarEl && 'ResizeObserver' in window) new ResizeObserver(() => measureTopbar()).observe(topbarEl);
window.addEventListener('resize', measureTopbar);

measureTopbar();
initMap();
setInterval(() => {
  measureTopbar();
  syncTheme();
  adoptAttribution();
  if (!mapFailed) {
    try {
      const state = window.dispatchxMapState?.();
      if (state) applyState(state);
    } catch (err) {
      if (!window.__dispatchxMapSyncWarned) {
        window.__dispatchxMapSyncWarned = true;
        console.warn('DispatchX map: state sync failed (panels are unaffected).', err);
      }
    }
  }
}, 500);
