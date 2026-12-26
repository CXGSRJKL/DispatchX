/**
 * Stage 1 map shell: MapLibre map behind the rail + sidebar.
 *
 * Privacy: the only web traffic this module causes is tile/style/font
 * requests to OpenFreeMap. No callsign, username or flight data is ever
 * put in a URL or sent anywhere; markers are drawn from the local page
 * state exposed by window.dispatchxMapState() in ui/app.js.
 * If the map cannot load, every panel still works (see #map-error).
 */

const STYLE_LIGHT = 'https://tiles.openfreemap.org/styles/positron';
const STYLE_DARK = 'https://tiles.openfreemap.org/styles/dark';
const STALE_MS = 10000;
const FALLBACK_CENTER = [114.1694, 22.3193]; // Hong Kong, only until a profile airport is known

const mapEl = document.getElementById('map');
const errorEl = document.getElementById('map-error');
const statusEl = document.getElementById('map-status');
const attributionSlot = document.getElementById('map-attribution');
const followToggle = document.getElementById('map-follow-toggle');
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

/** On phones the attribution sits just above the open bottom sheet, never under it. */
function positionAttribution() {
  if (!attributionSlot || !sidebarEl) return;
  const mobile = window.matchMedia('(max-width: 640px)').matches;
  if (mobile && panelIsOpen()) {
    const r = sidebarEl.getBoundingClientRect();
    if (r.height > 0 && r.top > 0) {
      attributionSlot.style.bottom = `${Math.round(window.innerHeight - r.top + 8)}px`;
      return;
    }
  }
  attributionSlot.style.bottom = '';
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
  const wanted = [
    ['DEP', armed.orig || leg.orig || sb.orig],
    ['ARR', armed.dest || leg.dest || sb.dest],
    ['ALTN', armed.altnIcao || sb.altn]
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
    el.textContent = `${entry.iata || entry.icao} ${entry.role}`;
    const popup = new window.maplibregl.Popup({ offset: 14, closeButton: false })
      .setHTML(`<strong>${esc(entry.iata || entry.icao)}${entry.icao && entry.icao !== entry.iata ? ` · ${esc(entry.icao)}` : ''}</strong><br>${esc(entry.name)}<br><span class="muted">${esc(ROLE_LABEL[entry.role] || entry.role)}</span>`);
    const marker = new window.maplibregl.Marker({ element: el })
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

function updateStatus(state, pos, entries) {
  if (mapFailed) return;
  if (!pos) {
    setStatus(state?.armedFlight ? `ACARS armed (${state.phase || ''}) — waiting for telemetry` : 'No live aircraft position');
    return;
  }
  if (pos.stale) {
    setStatus(`Aircraft position stale · last update ${ageText(pos.ageMs)}`);
    return;
  }
  const bits = ['Aircraft live'];
  if (Number.isFinite(Number(pos.altFt))) bits.push(`${Math.round(Number(pos.altFt)).toLocaleString('en-US')} ft`);
  if (Number.isFinite(Number(pos.gsKt))) bits.push(`${Math.round(Number(pos.gsKt))} kt`);
  if (entries.length) bits.push(entries.map((e) => `${e.role} ${e.iata || e.icao}`).join(' · '));
  setStatus(bits.join(' · '));
}

function fitPadding() {
  const top = Number.parseInt(getComputedStyle(document.documentElement).getPropertyValue('--topbar-h'), 10) || 64;
  const mobile = window.matchMedia('(max-width: 640px)').matches;
  // Extra room beyond the panel edge so centred marker pills are never half-hidden.
  let left = mobile ? 24 : 120;
  let bottom = 80;
  if (panelIsOpen() && sidebarEl) {
    const r = sidebarEl.getBoundingClientRect();
    if (r.width > 0 && !mobile) left = Math.max(left, Math.ceil(r.right) + 48);
    if (r.height > 0 && mobile) bottom = Math.max(bottom, Math.round(window.innerHeight - r.top + 48));
  }
  return { top: top + 24, bottom, left, right: 88 };
}

function fitToEntries(entries, pos) {
  if (!mapReady || !map) return;
  const pts = entries.map((e) => [e.lon, e.lat]);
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
  updateStatus(state, pos, entries);
  const signature = entries.map((e) => `${e.role}:${e.icao || e.iata}`).join('|');
  // Refit when the flight or the panel width class changes — unless the user
  // has panned/zoomed the map themselves, in which case leave their view alone.
  const panelClass = document.getElementById('app-shell')?.dataset.activePanel || '';
  const fitKey = `${signature}#${panelClass}`;
  if (signature && fitKey !== fittedFor) {
    const shouldFit = !userMovedMap;
    fittedFor = fitKey;
    if (shouldFit) fitToEntries(entries, pos);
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
  });
  map.on('styledata', () => adoptAttribution());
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
    if (state) fitToEntries(resolveFlightAirports(state), telemetryPosition(state));
  } catch { /* ignore */ }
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
  positionAttribution();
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
