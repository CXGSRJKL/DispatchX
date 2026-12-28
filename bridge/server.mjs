/**
 * DispatchX Local ACARS Bridge & Web Server
 * - Serves the multi-airline DispatchX web app locally (default http://127.0.0.1:3210)
 * - Manages airline profiles (profiles/*.json) and OpenFlights real-route search / profile generation
 * - Connects to MSFS 2024 via SimConnectClient (or accelerated Demo Flight Runner)
 * - Streams real-time telemetry & OOOI / Auto-PIREP updates via SSE (/api/acars/stream)
 * - Proxies SimBrief OFP JSON v2 fetcher (/api/simbrief)
 * - Persists pilot career state safely to career-save.json
 */

import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

import { AcarsFlightTracker } from '../engine/acars-tracker.js';
import { FuelReleaseTracker, FUEL_RELEASE_STATUS } from '../engine/fuel-release.js';
import { IocFlightMonitor } from '../engine/ioc-monitor.js';
import { scheduleOpsEvents } from '../engine/ops-events.js';
import { scheduleFlightEvents } from '../engine/ioc-events.js';
import { AIRPORT_OPS } from '../data/airport-ops.js';
import { OPS_NON_EVENT_IDS, OPS_SCENARIOS, regionsForRoute, scenarioApplies } from '../data/ops-scenarios.js';
import { getDecisionOutcomes } from '../data/ops-decision-outcomes.js';
import {
  JEV_DEFAULT_MODEL,
  applyAdjustments,
  buildJevState,
  buildOutcomeQuestion,
  buildQuestions,
  parseAnswers,
  plausibilityLogEntry
} from '../engine/decision-provider.js';
import { createJevClient } from './jev-client.mjs';
import { createGroundEventController } from './ground-events.mjs';
import { GROUND_EVENT_SCENARIOS, rollGroundEvent } from '../engine/ground-events.js';
import {
  ARRIVAL_BOOST,
  TRAFFIC_RADIUS_M,
  TRAFFIC_SCENARIOS,
  arrivalKeepProbability,
  combineMultipliers,
  departureTrafficMultipliers,
  haversineKm,
  summarizeAirportTraffic,
  trafficLevel,
  trafficText
} from '../engine/traffic-density.js';
import {
  WEATHER_BOOST,
  WEATHER_FRESH_MS,
  WEATHER_SCENARIOS,
  normalizeObservation,
  weatherKeepProbability,
  weatherLevel,
  weatherText
} from '../engine/weather-conditions.js';
import { fetchUpcomingSchedules, getTodayHubDateStr } from '../engine/live-schedule.js';
import { createProfile } from '../engine/profile.js';
import { buildNotamBriefing } from '../engine/notams.js';
import { SimConnectClient } from './simconnect-client.mjs';
import { createDemoFlightRunner } from './demo-flight.mjs';
import { createCargoDoorController } from './fenix-doors.mjs';
import { createNotamSceneController } from './notam-scene.mjs';
import { createProfileStore } from './profile-store.mjs';
import { createOpenFlightsStore } from './openflights-store.mjs';
import {
  searchAirlines,
  searchAirports,
  searchRoutes,
  listAirlineHubs,
  suggestFleetTypes,
  generateProfileFromOpenFlights
} from '../engine/openflights.js';
import { listAircraftTypes } from '../data/aircraft-types.js';
import { FTL_RULESETS } from '../engine/ftl.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon'
};

// Only the app's own origin, loopback hosts and explicitly allowed origins may call the API from a browser.
// (A wildcard CORS policy would let any website you visit overwrite your career or profiles.)
function isAllowedOrigin(origin, hostHeader, extraOrigins) {
  if (!origin) return true; // non-browser clients and same-origin navigations
  if (extraOrigins.includes(origin)) return true;
  try {
    const url = new URL(origin);
    if (['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)) return true;
    return Boolean(hostHeader) && url.host === hostHeader;
  } catch {
    return false;
  }
}

function setCorsHeaders(res) {
  if (!res.corsOrigin) return;
  res.setHeader('Access-Control-Allow-Origin', res.corsOrigin);
  res.setHeader('Vary', 'Origin');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-AirLabs-Key, X-Jev-Key, X-AeroDataBox-Key, X-AeroDataBox-Market, X-AeroDataBox-Days');
}

// Files the static server may serve (everything else, e.g. career saves, caches and .git, is private).
const STATIC_FILES = new Set(['/index.html', '/styles.css']);
const STATIC_DIRS = ['/ui/', '/engine/', '/data/', '/profiles/'];
function isStaticPathAllowed(pathname) {
  return STATIC_FILES.has(pathname) || STATIC_DIRS.some((d) => pathname.startsWith(d));
}

function sendJson(res, statusCode, data, extraHeaders = {}) {
  setCorsHeaders(res);
  res.writeHead(statusCode, { 'Content-Type': 'application/json; charset=utf-8', ...extraHeaders });
  res.end(JSON.stringify(data));
}

const MAX_BODY_BYTES = 8 * 1024 * 1024;

async function readJsonBody(req, maxBytes = MAX_BODY_BYTES) {
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > maxBytes) {
      const err = new Error('Request body too large.');
      err.statusCode = 413;
      throw err;
    }
    chunks.push(chunk);
  }
  const raw = Buffer.concat(chunks).toString('utf8').trim();
  if (!raw) return {};
  return JSON.parse(raw);
}

/** SimBrief sends the OFP time as an ISO string or Unix seconds; anything unreadable is left out. */
function ofpTimeIso(value) {
  const unix = Number(value);
  const date = new Date(unix > 0 ? unix * 1000 : String(value || ''));
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

/**
 * SimBrief navlog fixes in flight order. Field names verified against the
 * published `simbrief-api` TypeScript types (NavlogFix: ident, name, type,
 * pos_lat, pos_long, stage, via_airway, is_sid_star, altitude_feet); no
 * real OFP sample was available when this was written, so values are mapped
 * defensively and points with no usable position are dropped.
 */
export function normalizeNavlog(data) {
  const fixes = Array.isArray(data?.navlog?.fix) ? data.navlog.fix : [];
  const waypoints = [];
  for (const fix of fixes) {
    // Number('') is 0, so empty/missing positions must be rejected before converting.
    const lat = fix?.pos_lat === '' || fix?.pos_lat == null ? NaN : Number(fix.pos_lat);
    const lon = fix?.pos_long === '' || fix?.pos_long == null ? NaN : Number(fix.pos_long);
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;
    const stage = String(fix.stage || '');
    const sidStarRaw = String(fix.is_sid_star ?? '');
    const isSidStar = sidStarRaw === '1' || sidStarRaw.toLowerCase() === 'true'
      || /sid|star/i.test(stage) || /sid|star/i.test(sidStarRaw);
    const altitude = Number(fix.altitude_feet);
    waypoints.push({
      ident: String(fix.ident || ''),
      name: String(fix.name || ''),
      type: String(fix.type || ''),
      lat,
      lon,
      airway: String(fix.via_airway || ''),
      altitudeFeet: Number.isFinite(altitude) ? Math.round(altitude) : null,
      stage,
      isSidStar
    });
  }
  return waypoints;
}

export function normalizeSimBriefPayload(data) {
  const gen = data.general || {};
  const orig = data.origin || {};
  const dest = data.destination || {};
  const altn = Array.isArray(data.alternate) ? data.alternate[0] : (data.alternate || {});
  const fuel = data.fuel || {};
  const files = data.files || {};
  const pdfDir = files.directory || '';
  const pdfLink = files.pdf?.link ? `${pdfDir}${files.pdf.link}` : null;

  return {
    callsign: gen.icao_airline && gen.flight_number ? `${gen.icao_airline}${gen.flight_number}` : (data.atc?.callsign || ''),
    airline: gen.icao_airline || '',
    flightNumber: gen.flight_number || '',
    aircraftIcao: data.aircraft?.icaocode || '',
    registration: data.aircraft?.reg || '',
    orig: orig.icao_code || '',
    dest: dest.icao_code || '',
    altn: altn?.icao_code || '',
    route: gen.route || '',
    cruiseFl: gen.initial_altitude ? `FL${Math.round(Number(gen.initial_altitude) / 100)}` : '',
    costIndex: gen.costindex || '',
    airTimeMin: gen.est_time_enroute ? Math.round(Number(gen.est_time_enroute) / 60) : null,
    blockFuelKg: fuel.plan_ramp ? Math.round(Number(fuel.plan_ramp)) : null,
    tripFuelKg: fuel.enroute_burn ? Math.round(Number(fuel.enroute_burn)) : null,
    avgWind: gen.avg_wind_dir && gen.avg_wind_spd ? `${String(gen.avg_wind_dir).padStart(3, '0')}/${gen.avg_wind_spd}KT` : '',
    origMetar: orig.metar || '',
    destMetar: dest.metar || '',
    pdfUrl: pdfLink,
    ofpTime: ofpTimeIso(data.params?.time_generated),
    waypoints: normalizeNavlog(data),
    notams: buildNotamBriefing(data)
  };
}

// Closing: how long to wait for answers the sim still owes, then for it to carry out the removals.
// Together they stay under the 5 seconds Windows gives a closing console window.
const SETTLE_TIMEOUT_MS = 2500;
const REMOVAL_GRACE_MS = 250;
const CLOSE_LIMIT_MS = 3500;

const SCHEDULE_CACHE_TTL_MS = 15 * 60 * 1000;

export function createAcarsServer({
  port = 3210,
  host = '127.0.0.1',
  careerFilePath = path.join(ROOT_DIR, 'career-save.json'),
  profilesDir = path.join(ROOT_DIR, 'profiles'),
  openflightsDir = path.join(ROOT_DIR, 'cache', 'openflights'),
  openflightsBaseUrl = process.env.OPENFLIGHTS_BASE_URL || undefined,
  openflightsFetchText = null,
  defaultProfileId = 'cathay-a321neo',
  allowedOrigins = (process.env.DISPATCHX_ALLOWED_ORIGINS || '').split(',').map((o) => o.trim()).filter(Boolean),
  enableSimConnect = true,
  simClientOptions = {}, // These two let tests run against a stand-in sim.
  notamSceneOptions = {},
  simbriefFetcher = null,
  scheduleFetcher = fetch,
  jevFetch = null,
  jevAnswerPath = path.join(path.dirname(careerFilePath), 'jev-answers.json'),
  jevBaseUrl = process.env.JEV_BASE_URL || undefined,
  jevModel = process.env.JEV_MODEL || JEV_DEFAULT_MODEL,
  trafficSource = null,
  trafficArmPath = path.join(path.dirname(careerFilePath), 'traffic-arm.json'),
  trafficPollMs = 30000,
  weatherSource = null,
  weatherArmPath = path.join(path.dirname(careerFilePath), 'weather-arm.json'),
  ipadMode = false, // When on, non-PC (non-loopback) devices must enter a code before any data/action.
  ipadCode = null, // Tests pin a code; otherwise one is generated per server start.
  ipadLockMs = 60000,
  ipadMaxFails = 5,
  ipadGlobalMaxFails = 20,
  ipadRotateAfterLockouts = 3,
  simulateRemoteDevice = false // Tests only: treat loopback requests as a remote (iPad) device.
} = {}) {
  let ipadPairingCode = ipadMode
    ? String(ipadCode ?? String(crypto.randomInt(0, 1000000)).padStart(6, '0')).padStart(6, '0').slice(0, 6)
    : null;
  const ipadSessions = new Map(); // token -> expiry ms
  const ipadAttempts = new Map(); // remote key -> { fails, lockedUntil, lockouts }
  const ipadGlobalAttempts = { fails: 0, lockedUntil: 0, lockouts: 0 }; // guesses counted across ALL addresses together
  const profiles = createProfileStore({ dir: profilesDir });
  const openflights = createOpenFlightsStore({ dir: openflightsDir, baseUrl: openflightsBaseUrl, fetchText: openflightsFetchText });

  // Jev answers are persisted so a re-arm, SSE reconnect or bridge restart never asks (and never
  // rerolls) the same flight twice. Only probabilities, question keys and the returned model are kept.
  const jevAnswers = { loaded: false, entries: {} };
  async function loadJevAnswers() {
    if (jevAnswers.loaded) return;
    jevAnswers.loaded = true;
    try {
      const raw = await fs.readFile(jevAnswerPath, 'utf8');
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object' && parsed.entries && typeof parsed.entries === 'object') {
        jevAnswers.entries = parsed.entries;
      }
    } catch {
      // Missing/corrupt cache is not an error: the next arm simply asks the vendor once.
    }
  }
  async function saveJevAnswers() {
    try {
      await fs.mkdir(path.dirname(jevAnswerPath), { recursive: true });
      const tmpPath = `${jevAnswerPath}.tmp-${process.pid}-${Date.now()}`;
      await fs.writeFile(tmpPath, JSON.stringify({ version: 1, entries: jevAnswers.entries }, null, 2), 'utf8');
      await fs.rename(tmpPath, jevAnswerPath);
    } catch {
      // Caching is best-effort; the arm still uses its in-memory answers.
    }
  }

  function jevKeyFromHeaders(headers = {}) {
    return String(
      process.env.TYPESAFE_API_KEY
      || process.env.JEV_API_KEY
      || headers?.['x-jev-key']
      || ''
    ).trim();
  }

  function jevClientFor(apiKey) {
    return createJevClient({
      apiKey,
      model: jevModel,
      baseUrl: jevBaseUrl,
      fetchImpl: jevFetch || fetch
    });
  }

  // ---------- Weather-aware events ----------
  // Read-only view of the simulator's ambient weather at the aircraft. The origin picture is saved per
  // flight so a re-arm or bridge restart rebuilds the identical schedule; arrival events are decided late.
  const weatherArm = { loaded: false, entries: {} };
  let weatherAware = false;

  function readWeather() {
    try {
      const raw = weatherSource ? weatherSource() : (scClient?.getWeather ? scClient.getWeather() : null);
      if (!raw) return null;
      const obs = normalizeObservation(raw);
      if (!obs) return null;
      return { atMs: Number(raw.atMs) || Date.now(), obs };
    } catch {
      return null;
    }
  }

  async function loadWeatherArm() {
    if (weatherArm.loaded) return;
    weatherArm.loaded = true;
    try {
      const parsed = JSON.parse(await fs.readFile(weatherArmPath, 'utf8'));
      if (parsed && typeof parsed.entries === 'object' && parsed.entries) weatherArm.entries = parsed.entries;
    } catch {
      // No saved pictures yet.
    }
  }
  async function saveWeatherArm() {
    try {
      const keys = Object.keys(weatherArm.entries);
      for (const key of keys.slice(0, Math.max(0, keys.length - 50))) delete weatherArm.entries[key];
      await fs.mkdir(path.dirname(weatherArmPath), { recursive: true });
      const tmpPath = `${weatherArmPath}.tmp-${process.pid}-${Date.now()}`;
      await fs.writeFile(tmpPath, JSON.stringify({ version: 1, entries: weatherArm.entries }, null, 2), 'utf8');
      await fs.rename(tmpPath, weatherArmPath);
    } catch {
      // Best effort; the in-memory picture still serves this session.
    }
  }

  /** Monitor callback for a boosted arrival-hook weather event: live conditions -> keep probability. */
  function arrivalWeatherGate(event) {
    if (!weatherAware || demoActive) return null;
    const live = readWeather();
    if (!live || Date.now() - live.atMs > WEATHER_FRESH_MS) return null;
    const flight = tracker.armedFlight;
    const kind = WEATHER_SCENARIOS[event.scenarioId];
    return {
      keepProbability: weatherKeepProbability(event.scenarioId, live.obs, Number(event.weatherGate?.boost) || WEATHER_BOOST),
      weather: { kind, level: weatherLevel(kind, live.obs), text: weatherText(flight?.destIcao || flight?.dest, live.obs) }
    };
  }

  // ---------- Traffic-aware congestion ----------
  // Read-only view of the simulator's other aircraft. The arm-time origin picture is saved per flight
  // (like the Jev answers) so a re-arm or bridge restart rebuilds the identical schedule.
  const trafficArm = { loaded: false, entries: {} };
  let trafficAware = false;
  let latestTraffic = null; // { atMs, aircraft }
  let lastUserPoint = null;
  let trafficPollTimer = null;
  const TRAFFIC_FRESH_MS = 120000;
  const TRAFFIC_DEST_RANGE_KM = 140;

  async function loadTrafficArm() {
    if (trafficArm.loaded) return;
    trafficArm.loaded = true;
    try {
      const parsed = JSON.parse(await fs.readFile(trafficArmPath, 'utf8'));
      if (parsed && typeof parsed.entries === 'object' && parsed.entries) trafficArm.entries = parsed.entries;
    } catch {
      // No saved pictures yet.
    }
  }
  async function saveTrafficArm() {
    try {
      const keys = Object.keys(trafficArm.entries);
      for (const key of keys.slice(0, Math.max(0, keys.length - 50))) delete trafficArm.entries[key];
      await fs.mkdir(path.dirname(trafficArmPath), { recursive: true });
      const tmpPath = `${trafficArmPath}.tmp-${process.pid}-${Date.now()}`;
      await fs.writeFile(tmpPath, JSON.stringify({ version: 1, entries: trafficArm.entries }, null, 2), 'utf8');
      await fs.rename(tmpPath, trafficArmPath);
    } catch {
      // Best effort; the in-memory picture still serves this session.
    }
  }

  async function readTraffic() {
    try {
      const source = trafficSource || (() => (scClient ? scClient.sampleTraffic({ radiusM: TRAFFIC_RADIUS_M }) : null));
      const aircraft = await source();
      if (!Array.isArray(aircraft)) return null;
      latestTraffic = { atMs: Date.now(), aircraft };
      return latestTraffic;
    } catch {
      return null;
    }
  }

  function ensureTrafficPolling() {
    if (trafficPollTimer || !(trafficPollMs > 0)) return;
    trafficPollTimer = setInterval(() => {
      if (trafficAware && ioc.armed && !demoActive) readTraffic();
    }, trafficPollMs);
    trafficPollTimer.unref?.();
  }

  function airportPoint(code) {
    const ap = tracker.airportDb?.[code];
    return ap && Number.isFinite(Number(ap.lat)) && Number.isFinite(Number(ap.lon))
      ? { lat: Number(ap.lat), lon: Number(ap.lon) }
      : null;
  }

  /** Monitor callback for a boosted arrival event: destination traffic -> keep probability. */
  function arrivalTrafficGate(event) {
    if (!trafficAware || demoActive) return null;
    const flight = tracker.armedFlight;
    const dest = flight ? airportPoint(flight.dest) : null;
    if (!dest || !latestTraffic || Date.now() - latestTraffic.atMs > TRAFFIC_FRESH_MS) return null;
    // Beyond this range the 200 km SimConnect bubble cannot see the destination's inbound stream.
    if (!lastUserPoint || haversineKm(lastUserPoint, dest) > TRAFFIC_DEST_RANGE_KM) return null;
    const summary = summarizeAirportTraffic(latestTraffic.aircraft, dest);
    const level = trafficLevel('arrival', summary);
    if (!level) return null;
    return {
      keepProbability: arrivalKeepProbability(summary, Number(event.trafficGate?.boost) || ARRIVAL_BOOST),
      traffic: { kind: 'arrival', level, text: trafficText(flight.destIcao || flight.dest, 'arrival', summary) }
    };
  }

  /** Attach the airport table of the flight's profile so the tracker/demo can compute distances. */
  async function withAirports(ctx) {
    if (ctx.airports) return ctx;
    const profileId = ctx.profileId || defaultProfileId;
    try {
      const raw = await profiles.get(profileId);
      return { ...ctx, profileId, airports: raw.airports };
    } catch {
      return ctx;
    }
  }

  async function defaultDemoContext() {
    const all = await profiles.list();
    const meta = all.find((p) => p.id === defaultProfileId) || all[0];
    if (!meta) throw new Error('No airline profile available for the demo flight.');
    const raw = await profiles.get(meta.id);
    const rot = raw.rotations[0];
    const fleet = raw.fleets[raw.activeFleet];
    const ac = fleet.aircraft[0];
    return {
      profileId: raw.id,
      flightNumber: `${raw.airline.iata}${rot.outFlt}`,
      orig: raw.hub,
      dest: rot.dest,
      scheduledBlockMin: rot.outBlockMin,
      aircraftReg: ac.reg,
      variantCode: ac.variant,
      paxCount: 150,
      freightKg: 2000,
      loadFactorPct: 85,
      airports: raw.airports
    };
  }

  function sendError(res, err, fallbackStatus = 500) {
    sendJson(res, err.statusCode || fallbackStatus, { error: err.message, ...(err.details ? { details: err.details } : {}) });
  }

  async function requireOpenFlightsIndex(res) {
    const index = await openflights.getIndex();
    if (!index) {
      sendJson(res, 503, { error: 'OpenFlights data has not been downloaded yet. Use "Download OpenFlights data" first.' });
      return null;
    }
    return index;
  }

  const tracker = new AcarsFlightTracker();
  const fuelRelease = new FuelReleaseTracker();
  const ioc = new IocFlightMonitor();
  let gsxRefuelState = null;
  let fuelSimTimer = null;
  const sseClients = new Set();
  const scheduleCache = new Map();
  let careerWriteChain = Promise.resolve();
  let careerWriteSeq = 0;

  // --- iPad mode helpers (off by default; loopback PC never needs the code) ---
  function isLoopbackAddress(addr) {
    return addr === '127.0.0.1' || addr === '::1' || addr === '::ffff:127.0.0.1' || String(addr || '').startsWith('127.');
  }
  function requestIsRemoteDevice(req) {
    if (simulateRemoteDevice) return true;
    return !isLoopbackAddress(req.socket?.remoteAddress || '');
  }
  function ipadRemoteKey(req) {
    return simulateRemoteDevice ? 'test-remote' : (req.socket?.remoteAddress || 'remote');
  }
  function parseCookies(req) {
    const out = {};
    for (const part of String(req.headers.cookie || '').split(';')) {
      const eq = part.indexOf('=');
      if (eq > 0) out[part.slice(0, eq).trim()] = part.slice(eq + 1).trim();
    }
    return out;
  }
  function ipadRequestUnlocked(req) {
    if (!ipadMode) return true;
    if (!requestIsRemoteDevice(req)) return true; // the PC itself needs no code
    const token = parseCookies(req).dispatchx_ipad;
    const expiry = token ? ipadSessions.get(token) : null;
    if (expiry && expiry > Date.now()) return true;
    if (token) ipadSessions.delete(token);
    return false;
  }
  function codesMatch(given) {
    const a = Buffer.from(String(given || ''));
    const b = Buffer.from(String(ipadPairingCode || ''));
    if (a.length !== b.length) return false;
    return crypto.timingSafeEqual(a, b);
  }
  function rotateIpadCode() {
    ipadPairingCode = String(crypto.randomInt(0, 1000000)).padStart(6, '0');
    ipadSessions.clear();
    console.log(`iPad mode: too many wrong codes — a new code was generated. Enter ${ipadPairingCode} on the iPad.`);
  }
  async function handleIpadUnlock(req, res) {
    if (!ipadMode) { sendJson(res, 200, { ok: true, ipadMode: false }); return; }
    // Body first (1 KB limit, only await in this handler). The lock check and
    // counting below are fully synchronous, so requests held open concurrently
    // cannot all slip past the lock before it is counted.
    let body = {};
    try { body = await readJsonBody(req, 1024); } catch (err) {
      sendJson(res, err.statusCode === 413 ? 413 : 400, { error: err.statusCode === 413 ? 'Request too large.' : 'Invalid request.' });
      return;
    }
    const key = ipadRemoteKey(req);
    const now = Date.now();
    const rec = ipadAttempts.get(key) || { fails: 0, lockedUntil: 0, lockouts: 0 };
    const lockedUntil = Math.max(rec.lockedUntil || 0, ipadGlobalAttempts.lockedUntil || 0);
    if (lockedUntil > now) {
      sendJson(res, 429, { error: 'Too many wrong codes. Wait a minute, then try again.', retryAfterSec: Math.ceil((lockedUntil - now) / 1000) });
      return;
    }
    if (codesMatch(body.code)) {
      ipadAttempts.delete(key);
      ipadGlobalAttempts.fails = 0;
      const token = crypto.randomBytes(24).toString('hex');
      ipadSessions.set(token, Date.now() + 24 * 60 * 60 * 1000);
      res.setHeader('Set-Cookie', `dispatchx_ipad=${token}; HttpOnly; Path=/; SameSite=Strict; Max-Age=86400`);
      sendJson(res, 200, { ok: true, ipadMode: true });
      return;
    }
    rec.fails += 1;
    ipadGlobalAttempts.fails += 1;
    let locked = false;
    if (rec.fails >= ipadMaxFails) {
      rec.lockedUntil = now + ipadLockMs;
      rec.fails = 0;
      rec.lockouts += 1;
      locked = true;
    }
    if (ipadGlobalAttempts.fails >= ipadGlobalMaxFails) {
      ipadGlobalAttempts.lockedUntil = now + ipadLockMs;
      ipadGlobalAttempts.fails = 0;
      ipadGlobalAttempts.lockouts += 1;
      locked = true;
    }
    ipadAttempts.set(key, rec);
    if (locked && (rec.lockouts >= ipadRotateAfterLockouts || ipadGlobalAttempts.lockouts >= ipadRotateAfterLockouts)) {
      rec.lockouts = 0;
      ipadGlobalAttempts.lockouts = 0;
      rotateIpadCode();
    }
    if (locked) {
      sendJson(res, 429, { error: 'Too many wrong codes. Wait a minute, then try again.', retryAfterSec: Math.ceil(ipadLockMs / 1000) });
      return;
    }
    sendJson(res, 401, { error: 'Incorrect code.', attemptsLeft: Math.max(0, ipadMaxFails - rec.fails) });
  }
  const IPAD_ENTRY_PAGE = '<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>DispatchX — enter code</title><style>body{font-family:system-ui,sans-serif;background:#0e1414;color:#e9f0ef;display:flex;min-height:100dvh;margin:0;align-items:center;justify-content:center;padding:24px}main{max-width:340px;width:100%}h1{font-size:20px}input{width:100%;box-sizing:border-box;padding:14px;font-size:22px;letter-spacing:.3em;text-align:center;border-radius:10px;border:1px solid #374b49;background:#151e1e;color:#e9f0ef}button{width:100%;margin-top:12px;padding:14px;font-size:17px;border-radius:10px;border:none;background:#0a7371;color:#fff;cursor:pointer}#err{color:#f0655a;min-height:22px}</style></head><body><main><h1>Enter the DispatchX code</h1><p>Read the 6-digit code shown on the PC running DispatchX.</p><form id="f"><input id="c" inputmode="numeric" autocomplete="one-time-code" maxlength="6" aria-label="6 digit code" required><p id="err" role="alert"></p><button type="submit">Unlock</button></form></main><script>document.getElementById("f").addEventListener("submit",async(e)=>{e.preventDefault();const err=document.getElementById("err");const r=await fetch("/api/ipad/unlock",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({code:document.getElementById("c").value.trim()})});if(r.ok){location.reload();return;}const d=await r.json().catch(()=>({}));err.textContent=d.error||"Incorrect code.";});</script></body></html>';

  // Career revision = hash of the saved file bytes. Two devices saving from the
  // same revision: the first wins, the second gets 409 instead of overwriting/logging twice.
  function careerRevisionOf(raw) {
    return crypto.createHash('sha256').update(raw || '').digest('hex').slice(0, 32);
  }
  async function readCareerRaw() {
    try { return await fs.readFile(careerFilePath, 'utf8'); } catch { return ''; }
  }
  let demoRunner = null;
  let demoActive = false;
  let simStatus = {
    status: enableSimConnect ? 'WAITING_FOR_SIM' : 'DEMO_READY',
    simName: '',
    paused: false,
    detail: enableSimConnect ? 'Bridge started — waiting for MSFS 2024' : 'SimConnect disabled (Demo / Test mode)'
  };
  let lastBroadcastMs = 0;

  let parkedEnginesOff = false;
  const cargoDoors = createCargoDoorController({
    isSafe: () => simStatus.status === 'CONNECTED' && parkedEnginesOff,
    onChange: () => broadcastEvent('state', buildPayload())
  });

  const notamScene = createNotamSceneController({
    ...notamSceneOptions,
    sim: {
      isConnected: () => simStatus.status === 'CONNECTED',
      requestAirportLayout: async (icao) => (scClient ? scClient.requestAirportLayout(icao) : null),
      createObject: async (title, position, options) => (scClient ? scClient.createObject(title, position, options) : null),
      removeObject: (id) => scClient?.removeObject(id),
      readHeight: async (id) => (scClient ? scClient.readHeight(id) : null)
    },
    onChange: () => broadcastEvent('state', buildPayload())
  });

  const groundEvents = createGroundEventController({
    sim: {
      isConnected: () => simStatus.status === 'CONNECTED',
      requestAirportLayout: async (icao) => (scClient ? scClient.requestAirportLayout(icao) : null),
      listAircraft: async () => (scClient ? scClient.listAircraft() : []),
      createObject: async (title, position, options) => (scClient ? scClient.createObject(title, position, options) : null),
      removeObject: (id) => scClient?.removeObject(id)
    },
    post: (message) => {
      ioc.postMessage(message);
      broadcastEvent('ioc', { ...buildPayload(), events: [], messages: [message], fuelLeakAppliedKg: 0 });
    },
    alternates: (sample) => ioc.alternatesText(sample),
    objectsInUse: () => notamScene.getSnapshot().objects,
    onChange: () => broadcastEvent('state', buildPayload())
  });

  /** The OFP's notices and planned runways, for the NOTAM objects and the ground events alike. */
  let briefingAirports = [];
  // Counts every new briefing and every request for one, so a slow SimBrief answer never replaces something newer.
  let briefingSeq = 0;
  let closing = false;

  /** Once closing has started nothing may switch the objects on again. */
  function refuseWhileClosing() {
    if (closing) throw Object.assign(new Error('DispatchX is closing.'), { statusCode: 503 });
  }

  function setNotamBriefing(notams) {
    briefingSeq += 1;
    briefingAirports = Array.isArray(notams) ? notams : [];
    notamScene.setBriefing(briefingAirports);
    groundEvents.setBriefing(briefingAirports);
  }

  /** ICAO code and position of one end of the armed flight, from the OFP or the airport list. */
  function flightAirport(icao, code) {
    const point = briefingAirports.find((a) => a.icao === icao) || airportPoint(code);
    return icao && Number.isFinite(point?.lat) && Number.isFinite(point?.lon) ? { icao, lat: point.lat, lon: point.lon } : null;
  }

  function flightAirports() {
    const flight = tracker.armedFlight;
    return flight ? { ORIG: flightAirport(flight.origIcao, flight.orig), DEST: flightAirport(flight.destIcao, flight.dest) } : {};
  }

  function buildPayload(extra = {}) {
    return {
      doors: cargoDoors.getSnapshot(),
      notamScene: notamScene.getSnapshot(),
      groundEvents: groundEvents.getSnapshot(),
      bridgeOnline: true,
      demoActive,
      simStatus,
      tracker: tracker.getSnapshot(),
      fuelRelease: fuelRelease.getSnapshot(),
      ioc: ioc.getSnapshot(),
      ...extra
    };
  }

  function broadcastEvent(eventName, payload) {
    const line = `event: ${eventName}\ndata: ${JSON.stringify(payload)}\n\n`;
    for (const res of sseClients) {
      try {
        res.write(line);
      } catch {
        sseClients.delete(res);
      }
    }
  }

  function stopFuelSim() {
    if (fuelSimTimer) {
      clearInterval(fuelSimTimer);
      fuelSimTimer = null;
    }
  }

  /** Feed the fuel release monitor and carry out any GSX action it asks for. Returns true when its status changed. */
  function feedFuelRelease(sample) {
    const before = fuelRelease.status;
    const { actions } = fuelRelease.ingest({
      ts: sample.timestampMs,
      fuelKg: sample.fuelWeightKg,
      gsxRefuelState,
      onGround: sample.onGround,
      enginesRunning: sample.enginesRunning,
      departed: tracker.oooi.outMs != null || sample.onGround === false
    });
    for (const action of actions) {
      if (action.type === 'GSX_REQUEST_REFUEL') {
        const attempt = scClient ? scClient.requestGsxRefuel() : Promise.resolve({ ok: false, reason: 'simulator not connected' });
        attempt
          .catch((err) => ({ ok: false, reason: String(err?.message || err) }))
          .then((result) => {
            fuelRelease.reportGsxRequest(result);
            broadcastEvent('state', buildPayload());
          });
      }
    }
    return actions.length > 0 || fuelRelease.status !== before;
  }

  /** Ops-data airports with coordinates can also be diversion candidates, even if not in the profile. */
  function extraDiversionCandidates() {
    return Object.entries(AIRPORT_OPS)
      .filter(([, ops]) => ops && Number.isFinite(ops.lat) && Number.isFinite(ops.lon))
      .map(([icao, ops]) => ({
        icao,
        iata: ops.iata || null,
        city: ops.city || '',
        name: ops.name || '',
        lat: ops.lat,
        lon: ops.lon
      }));
  }

  function mulberry32(seed) {
    let a = seed >>> 0;
    return () => {
      a = (a + 0x6d2b79f5) >>> 0;
      let t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function seedFrom(text) {
    let h = 2166136261;
    for (let i = 0; i < String(text).length; i += 1) {
      h ^= String(text).charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return h >>> 0;
  }

  /** Arm IOC for the tracker's current flight. The schedule is fixed once, so it survives reconnects. */
  async function armIoc(context = {}, headers = null) {
    const flight = tracker.armedFlight;
    if (!flight) {
      ioc.disarm();
      groundEvents.disarm();
      return;
    }
    if (Array.isArray(context.notams)) setNotamBriefing(context.notams);
    // Ground events need the sim, so a demo flight has none.
    const groundScenarios = !context.demo && groundEvents.getSnapshot().enabled ? GROUND_EVENT_SCENARIOS : [];
    let groundWeights = null;
    const frequency = context.iocFrequency || 'normal';
    const blockMin = Number(flight.scheduledBlockMin) || 110;
    const flightHours = Math.max(0.25, blockMin / 60);
    const seedBase = `${flight.flightNumber}|${flight.legId}|${flight.dateStr}|${flight.aircraftReg}`;
    const opsCtx = {
      regions: regionsForRoute(flight.origIcao, flight.destIcao),
      month: Number(String(flight.dateStr || '').slice(5, 7)) || null,
      aircraftType: context.aircraftType || 'A21N',
      dayNight: context.dayNight || 'DAY',
      sectorMin: blockMin
    };

    const aiEnabled = Boolean(context.aiDecisions);
    const apiKey = aiEnabled ? jevKeyFromHeaders(headers) : '';
    const jevSummary = {
      enabled: aiEnabled,
      armKey: seedBase,
      assisted: false,
      reused: false,
      calls: 0,
      model: null,
      reason: aiEnabled ? null : 'off',
      fallbackReason: null,
      usedOn: 0,
      answers: null,
      log: []
    };
    let jevWeights = { rateMultipliers: null, severityWeights: null };
    let aiMeta = null;

    if (aiEnabled && !apiKey) {
      jevSummary.reason = 'no-key';
      jevSummary.fallbackReason = 'no-key';
    } else if (aiEnabled) {
      const scenarios = OPS_SCENARIOS.filter((s) => (
        s.implementationTier === 1
        && !OPS_NON_EVENT_IDS.includes(s.id)
        && scenarioApplies(s, opsCtx)
        && (Number(s.gameRate?.[frequency]) || 0) > 0
      ));
      const questions = { ...buildQuestions({ scenarios, ctx: { ...opsCtx, frequency } }), ...buildQuestions({ scenarios: groundScenarios, ctx: opsCtx }) };
      if (Object.keys(questions).length === 0) {
        jevSummary.reason = 'no-applicable-scenarios';
      } else {
        const cacheKey = `${seedBase}|${frequency}|${jevModel}`;
        await loadJevAnswers();
        let answers = null;
        let answerModel = null;
        const cached = jevAnswers.entries[cacheKey];
        if (cached && cached.answers) {
          // A re-arm or bridge restart reuses the saved answers: same weights, same seeded schedule.
          answers = cached.answers;
          answerModel = cached.model || jevModel;
          jevSummary.reused = true;
        } else {
          const client = jevClientFor(apiKey);
          const result = await client.decide({
            state: buildJevState({ ...flight, aircraftType: context.aircraftType || 'A21N', blockMin }, {
              ...opsCtx,
              delayMin: 0,
              remainingDutyMin: Number.isFinite(Number(context.remainingDutyMin)) ? Number(context.remainingDutyMin) : null,
              firedScenarios: [],
              openDefects: Array.isArray(context.openDefects) ? context.openDefects : []
            }),
            questions
          });
          jevSummary.calls = result.calls || 0;
          if (result.ok) {
            const parsed = parseAnswers(result.answers, questions);
            const validAnswers = parsed ? Object.values(parsed).filter(Boolean).length : 0;
            if (validAnswers > 0) {
              answers = parsed;
              answerModel = result.model || jevModel;
              jevAnswers.entries[cacheKey] = { answers, model: answerModel, savedAt: new Date().toISOString() };
              await saveJevAnswers();
            } else {
              jevSummary.fallbackReason = 'invalid-answers';
              jevSummary.reason = 'invalid-answers';
            }
          } else {
            jevSummary.fallbackReason = result.reason || 'failed';
            jevSummary.reason = result.reason || 'failed';
          }
        }
        jevSummary.answers = answers;
        jevSummary.model = answerModel;
        if (answers) {
          groundWeights = applyAdjustments({ scenarios: groundScenarios, answers });
          const adjusted = applyAdjustments({ scenarios, answers });
          if (adjusted.assisted) {
            jevWeights = {
              rateMultipliers: adjusted.rateMultipliers,
              severityWeights: adjusted.severityWeights
            };
            jevSummary.assisted = true;
            jevSummary.reason = 'ready';
            aiMeta = {};
            for (const scenario of scenarios) {
              const multiplier = adjusted.rateMultipliers[scenario.id];
              const weights = adjusted.severityWeights[scenario.id];
              const changedOdds = Number.isFinite(multiplier) && Math.abs(multiplier - 1) > 1e-6;
              if (!changedOdds && !weights) continue;
              aiMeta[scenario.id] = {
                model: answerModel,
                p: adjusted.plausibility[scenario.id] ?? null,
                rateMultiplier: Number.isFinite(multiplier) ? multiplier : 1,
                severityProbabilities: weights || null
              };
            }
            jevSummary.log = jevSummary.reused ? [] : scenarios
              .filter((scenario) => adjusted.plausibility[scenario.id] != null)
              .map((scenario) => plausibilityLogEntry({
                scenarioId: scenario.id,
                question: questions[`plausibility:${scenario.id}`]?.instructions || '',
                p: adjusted.plausibility[scenario.id],
                result: 'armed',
                armKey: seedBase,
                ts: new Date().toISOString()
              }));
          }
        }
      }
    }

    // Traffic-aware congestion: origin picture at arm time (saved per flight), arrival decided late.
    trafficAware = Boolean(context.trafficAwareOps) && !context.demo;
    let trafficSummary = { enabled: trafficAware, origin: null, level: null, multipliers: null, arrivalBoost: false, reason: trafficAware ? null : 'off' };
    let trafficMultipliers = null;
    let originText = '';
    if (trafficAware && !Array.isArray(context.iocSchedule)) {
      ensureTrafficPolling();
      await loadTrafficArm();
      const trafficKey = `${seedBase}|${frequency}`;
      let picture = trafficArm.entries[trafficKey] || null;
      if (!picture) {
        const origin = airportPoint(flight.orig);
        const sample = origin ? await readTraffic() : null;
        const summary = sample ? summarizeAirportTraffic(sample.aircraft, origin) : null;
        if (summary && summary.seen > 0) {
          picture = { origin: summary, savedAt: new Date().toISOString() };
          trafficArm.entries[trafficKey] = picture;
          await saveTrafficArm();
        } else {
          trafficSummary.reason = !origin ? 'no-origin-coordinates' : (sample ? 'no-traffic-seen' : 'simulator-unavailable');
        }
      }
      if (picture) {
        trafficMultipliers = departureTrafficMultipliers(picture.origin);
        originText = trafficText(flight.origIcao || flight.orig, 'gate', picture.origin);
        trafficSummary = {
          enabled: true,
          origin: picture.origin,
          level: { gate: trafficLevel('gate', picture.origin), movement: trafficLevel('movement', picture.origin) },
          multipliers: trafficMultipliers,
          arrivalBoost: true,
          reason: 'ready'
        };
      }
    } else if (trafficAware) {
      ensureTrafficPolling();
    }
    // Weather-aware events: origin picture at arm time (saved per flight); arrival events decided late.
    weatherAware = Boolean(context.weatherAwareOps) && !context.demo;
    let weatherSummary = { enabled: weatherAware, origin: null, reason: weatherAware ? null : 'off' };
    let originWeather = null;
    let originWeatherText = '';
    if (weatherAware) {
      if (!Array.isArray(context.iocSchedule)) {
        await loadWeatherArm();
        const weatherKey = `${seedBase}|${frequency}`;
        let saved = weatherArm.entries[weatherKey] || null;
        if (!saved) {
          const live = readWeather();
          if (live) {
            saved = { obs: live.obs, savedAt: new Date().toISOString() };
            weatherArm.entries[weatherKey] = saved;
            await saveWeatherArm();
          } else {
            weatherSummary.reason = 'simulator-unavailable';
          }
        }
        if (saved) {
          originWeather = saved.obs;
          originWeatherText = weatherText(flight.origIcao || flight.orig, originWeather);
          weatherSummary = { enabled: true, origin: originWeather, reason: 'ready' };
        }
      }
    }
    const opsRateMultipliers = trafficMultipliers
      ? combineMultipliers(jevWeights.rateMultipliers, trafficMultipliers)
      : jevWeights.rateMultipliers;

    const opsEvents = Array.isArray(context.iocSchedule)
      ? []
      : scheduleOpsEvents({
          rng: mulberry32(seedFrom(`${seedBase}|ops`)),
          frequency,
          flightHours,
          ctx: opsCtx,
          rateMultipliers: opsRateMultipliers,
          severityWeights: jevWeights.severityWeights,
          aiMeta,
          rateBoost: {
            ...(trafficSummary.arrivalBoost ? { ATC_HOLDING_CONGESTION: ARRIVAL_BOOST } : {}),
            ...(weatherAware && originWeather ? Object.fromEntries(Object.keys(WEATHER_SCENARIOS).map((id) => [id, WEATHER_BOOST])) : {})
          }
        });
    if (weatherAware && originWeather && !Array.isArray(context.iocSchedule)) {
      // Poisson thinning back to base x multiplier. Arrival-hook events wait for live conditions; every
      // other hook is decided now from the origin picture (unknown picture -> base rate).
      const dropped = new Set();
      for (const event of opsEvents) {
        if (!WEATHER_SCENARIOS[event.scenarioId]) continue;
        const keepRoll = mulberry32(seedFrom(`${seedBase}|weather|${event.id}`))();
        if (event.hook === 'ARRIVAL') {
          event.weatherGate = { boost: WEATHER_BOOST, keepRoll };
        } else if (keepRoll < weatherKeepProbability(event.scenarioId, originWeather, WEATHER_BOOST)) {
          const kind = WEATHER_SCENARIOS[event.scenarioId];
          event.weather = { kind, level: weatherLevel(kind, originWeather), text: originWeatherText };
        } else {
          dropped.add(event.id);
        }
      }
      if (dropped.size > 0) {
        // A consequence has no cause once its weather event is thinned away; drop the orphans too.
        const idToScenario = new Map(opsEvents.map((e) => [e.id, e.scenarioId]));
        const droppedScenarios = new Set([...dropped].map((id) => idToScenario.get(id)));
        for (let i = opsEvents.length - 1; i >= 0; i -= 1) {
          const e = opsEvents[i];
          if (dropped.has(e.id) || (e.causeOf && droppedScenarios.has(e.causeOf) && !opsEvents.some((o) => o.scenarioId === e.causeOf && !dropped.has(o.id)))) {
            opsEvents.splice(i, 1);
          }
        }
      }
    }
    if (trafficSummary.arrivalBoost) {
      for (const event of opsEvents) {
        const kind = TRAFFIC_SCENARIOS[event.scenarioId];
        if (kind === 'arrival') {
          event.trafficGate = { boost: ARRIVAL_BOOST, keepRoll: mulberry32(seedFrom(`${seedBase}|traffic|${event.id}`))() };
        } else if (kind && originText) {
          event.traffic = { kind, level: trafficSummary.level?.[kind] || null, text: originText };
        }
      }
    }
    // The legacy scheduler still owns FUEL_LEAK_INFLIGHT; MEDICAL is replaced by the catalogue's
    // MED_INFLIGHT_EMERGENCY scenario and is filtered out to avoid a double medical event.
    const legacyEvents = Array.isArray(context.iocSchedule)
      ? []
      : scheduleFlightEvents({
          rng: mulberry32(seedFrom(`${seedBase}|legacy`)),
          frequency,
          flightHours,
          aircraftFleet: context.aircraftType || 'A21N'
        }).filter((e) => e.type !== 'MEDICAL');
    const scheduled = Array.isArray(context.iocSchedule)
      ? context.iocSchedule
      : [...opsEvents, ...legacyEvents].sort((a, b) => (a.triggerProgressPct - b.triggerProgressPct) || a.id.localeCompare(b.id));
    jevSummary.usedOn = scheduled.filter((e) => e.aiAssisted).length;

    ioc.arm({
      events: scheduled,
      frequency,
      flightHours,
      flight: {
        ...flight,
        blockMin,
        burnKgPerHr: Number(context.burnKgPerHr) || undefined,
        altnIcao: context.altnIcao || '',
        depGate: context.depGate || '',
        aircraftType: context.aircraftType || 'A21N',
        ftl: context.ftl || null
      },
      airports: tracker.airportDb,
      airportOps: AIRPORT_OPS,
      settings: {
        iocEvents: frequency,
        applyFuelLeak: Boolean(context.applyFuelLeak),
        // With the empty airport-ops stub, refusing every candidate would make diversion advice
        // useless. Allow unknowns only while the dataset is absent; the seed restores strict minima.
        allowUnknownOps: Boolean(context.allowUnknownOps) || Object.keys(AIRPORT_OPS).length === 0
      },
      rng: mulberry32(seedFrom(`${seedBase}|monitor`)),
      jev: jevSummary,
      traffic: trafficSummary,
      trafficGate: arrivalTrafficGate,
      weather: weatherSummary,
      weatherGate: arrivalWeatherGate
    });
    if (context.demo) {
      groundEvents.disarm();
    } else {
      groundEvents.arm({
        key: seedBase,
        event: rollGroundEvent({
          rng: mulberry32(seedFrom(`${seedBase}|ground`)),
          frequency,
          rateMultipliers: groundWeights?.rateMultipliers,
          severityWeights: groundWeights?.severityWeights
        }),
        airports: flightAirports(),
        flight: { flightNumber: flight.flightNumber, aircraftReg: flight.aircraftReg, dateStr: flight.dateStr }
      });
    }
    tracker.setIocSchedule(ioc.getSnapshot().events);
    for (const event of ioc.getSnapshot().fired) tracker.noteIocEvent(event);
    tracker.setOpsDelayMin(ioc.getSnapshot().opsDelayMin);
  }

  function handleTelemetrySample(sample, forceBroadcast = false) {
    if (Number.isFinite(Number(sample?.lat)) && Number.isFinite(Number(sample?.lon))) {
      lastUserPoint = { lat: Number(sample.lat), lon: Number(sample.lon) };
    }
    const prevPhase = tracker.phase;
    const { state, justCompletedPirep } = tracker.ingestTelemetry(sample);
    const phaseChanged = state.phase !== prevPhase;
    const now = Date.now();
    const fuelChanged = fuelSimTimer || demoActive ? false : feedFuelRelease(sample);

    const iocResult = ioc.ingest({
      timestampMs: sample.timestampMs,
      lat: sample.lat,
      lon: sample.lon,
      fuelWeightKg: sample.fuelWeightKg,
      onGround: sample.onGround,
      phase: state.phase,
      progressPct: state.telemetry?.progressPct ?? 0
    });
    for (const event of iocResult.fired) tracker.noteIocEvent(event);
    tracker.setOpsDelayMin(iocResult.state.opsDelayMin);

    let leakAppliedKg = 0;
    if (iocResult.applyFuelLeakKg > 0 && iocResult.applyFuelLeakEnabled && !demoActive && scClient) {
      // EXPERIMENTAL and unverified; never attempted in demo mode.
      if (scClient.applyFuelLeak(iocResult.applyFuelLeakKg)) leakAppliedKg = iocResult.applyFuelLeakKg;
    }

    const iocActivity = iocResult.fired.length > 0 || iocResult.messages.length > 0;
    if (iocActivity) {
      broadcastEvent('ioc', {
        ...buildPayload(),
        events: iocResult.fired,
        messages: iocResult.messages,
        fuelLeakAppliedKg: leakAppliedKg
      });
    }

    if (justCompletedPirep) {
      broadcastEvent('pirep', { ...buildPayload(), completedPirep: justCompletedPirep });
    }
    if (forceBroadcast || phaseChanged || fuelChanged || iocActivity || justCompletedPirep || (now - lastBroadcastMs) >= 900) {
      lastBroadcastMs = now;
      broadcastEvent('state', buildPayload());
    }
  }

  const scClient = enableSimConnect
    ? new SimConnectClient({
        ...simClientOptions,
        onStatus: (st) => {
          simStatus = st;
          if (st.status !== 'CONNECTED') {
            notamScene.onDisconnect();
            groundEvents.onDisconnect();
          }
          broadcastEvent('status', buildPayload());
        },
        onTelemetry: (sample) => {
          parkedEnginesOff = sample.onGround === true && !sample.enginesRunning;
          notamScene.onPosition(sample);
          if (demoActive) return; // Don't mix real sim ticks while demo runs
          handleTelemetrySample(sample);
          groundEvents.onSample({ ...sample, phase: tracker.phase, progressPct: tracker.getSnapshot().telemetry?.progressPct ?? 0 });
        },
        onGsx: ({ refuelState, boardingState }) => {
          if (boardingState !== undefined) {
            cargoDoors.onBoardingState(boardingState);
            return;
          }
          gsxRefuelState = refuelState;
          broadcastEvent('state', buildPayload());
        },
        onObjectRemoved: (id) => {
          notamScene.onObjectRemoved(id);
          groundEvents.onObjectRemoved(id);
        }
      })
    : null;

  const keepaliveTimer = setInterval(() => {
    for (const res of sseClients) {
      try {
        res.write(': keepalive\n\n');
      } catch {
        sseClients.delete(res);
      }
    }
  }, 15000);
  keepaliveTimer.unref?.();

  const server = http.createServer(async (req, res) => {
    const reqUrl = new URL(req.url || '/', `http://${req.headers.host || `${host}:${port}`}`);
    const pathname = reqUrl.pathname;

    const origin = req.headers.origin || '';
    const originOk = isAllowedOrigin(origin, req.headers.host, allowedOrigins);
    res.corsOrigin = origin && originOk ? origin : null;

    if (pathname.startsWith('/api/') && !originOk && req.method !== 'GET' && req.method !== 'HEAD') {
      sendJson(res, 403, { error: 'Cross-origin write requests are not allowed.' });
      return;
    }

    if (req.method === 'OPTIONS' && pathname.startsWith('/api/')) {
      setCorsHeaders(res);
      res.writeHead(204);
      res.end();
      return;
    }

    // ---------- iPad mode gate (off by default; PC loopback always passes) ----------
    if (ipadMode && requestIsRemoteDevice(req) && !ipadRequestUnlocked(req)) {
      if (pathname === '/api/ipad/unlock' && req.method === 'POST') { await handleIpadUnlock(req, res); return; }
      if (pathname === '/' && req.method === 'GET') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(IPAD_ENTRY_PAGE);
        return;
      }
      sendJson(res, 401, { error: 'Enter the iPad code first.' });
      return;
    }
    if (pathname === '/api/ipad/unlock' && req.method === 'POST') { await handleIpadUnlock(req, res); return; }
    if (pathname === '/api/ipad/status' && req.method === 'GET') {
      const remote = requestIsRemoteDevice(req);
      sendJson(res, 200, { ipadMode, code: !remote && ipadMode ? ipadPairingCode : null, unlocked: ipadRequestUnlocked(req) });
      return;
    }

    // ---------- API ROUTES ----------
    if (pathname === '/api/acars/status' && req.method === 'GET') {
      sendJson(res, 200, buildPayload());
      return;
    }

    if (pathname === '/api/acars/stream' && req.method === 'GET') {
      setCorsHeaders(res);
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive'
      });
      sseClients.add(res);
      res.write(`event: state\ndata: ${JSON.stringify(buildPayload())}\n\n`);
      req.on('close', () => sseClients.delete(res));
      return;
    }

    if (pathname === '/api/acars/arm' && req.method === 'POST') {
      try {
        const body = await readJsonBody(req);
        if (demoRunner) {
          demoRunner.stop();
          demoRunner = null;
          demoActive = false;
        }
        tracker.arm({
          ...(await withAirports(body)),
          diversionCandidates: [
            ...(Array.isArray(body.diversionCandidates) ? body.diversionCandidates : []),
            ...extraDiversionCandidates()
          ]
        });
        await armIoc(body, req.headers);
        const payload = buildPayload();
        broadcastEvent('state', payload);
        sendJson(res, 200, payload);
      } catch (err) {
        sendJson(res, 400, { error: err.message });
      }
      return;
    }

    if (pathname === '/api/acars/noise-excused' && req.method === 'POST') {
      try {
        const body = await readJsonBody(req);
        tracker.setNoiseExcused({ departure: body.departure, arrival: body.arrival });
        const payload = buildPayload();
        broadcastEvent('state', payload);
        sendJson(res, 200, payload);
      } catch (err) {
        sendJson(res, 400, { error: err.message });
      }
      return;
    }

    if (pathname === '/api/acars/disarm' && req.method === 'POST') {
      if (demoRunner) {
        demoRunner.stop();
        demoRunner = null;
        demoActive = false;
      }
      tracker.disarm();
      ioc.disarm();
      groundEvents.disarm();
      const payload = buildPayload();
      broadcastEvent('state', payload);
      sendJson(res, 200, payload);
      return;
    }

    // Fenix cargo doors: close now, or switch the close-after-GSX-boarding behaviour.
    if (pathname === '/api/gsx/doors' && req.method === 'POST') {
      try {
        const body = await readJsonBody(req);
        if (typeof body.auto === 'boolean') cargoDoors.setAuto(body.auto);
        if (body.close) await cargoDoors.closeNow();
        sendJson(res, 200, buildPayload());
      } catch (err) {
        sendJson(res, 400, { error: err.message });
      }
      return;
    }

    if (pathname === '/api/notam-scene' && req.method === 'POST') {
      try {
        const body = await readJsonBody(req);
        if (typeof body.enabled !== 'boolean') throw new Error('Send { "enabled": true } or { "enabled": false }.');
        refuseWhileClosing();
        // The page may still show an OFP pulled before this bridge was started.
        if (body.enabled && Array.isArray(body.notams)) setNotamBriefing(body.notams);
        notamScene.setEnabled(body.enabled);
        sendJson(res, 200, buildPayload());
      } catch (err) {
        sendJson(res, err.statusCode || 400, { error: err.message });
      }
      return;
    }

    // Random ground events: switch on or off, start one now for testing, or take it away early.
    if (pathname === '/api/ground-events' && req.method === 'POST') {
      try {
        const body = await readJsonBody(req);
        refuseWhileClosing();
        if (Array.isArray(body.notams)) setNotamBriefing(body.notams);
        if (typeof body.enabled === 'boolean') groundEvents.setEnabled(body.enabled);
        if (body.clear) groundEvents.clearNow();
        if (body.trigger) {
          const { ORIG, DEST } = flightAirports();
          const known = Object.values(tracker.airportDb || {}).map((a) => ({ icao: a.icao, lat: Number(a.lat), lon: Number(a.lon) }));
          const result = await groundEvents.trigger(String(body.trigger), [ORIG, DEST, ...briefingAirports, ...known]);
          if (!result.ok) throw new Error(result.reason);
        }
        sendJson(res, 200, buildPayload());
      } catch (err) {
        sendJson(res, err.statusCode || 400, { error: err.message });
      }
      return;
    }

    // ---------- IOC (Integrated Operations Control) ----------
    if (pathname === '/api/ioc/ack' && req.method === 'POST') {
      try {
        const body = await readJsonBody(req);
        const ids = body.ids ?? body.id ?? '*';
        ioc.ack(ids);
        const payload = buildPayload();
        broadcastEvent('state', payload);
        sendJson(res, 200, payload);
      } catch (err) {
        sendJson(res, 400, { error: err.message });
      }
      return;
    }

    // Practice an IOC event without MSFS, mirroring the fuel-release /simulate behaviour.
    if (pathname === '/api/ioc/test-event' && req.method === 'POST') {
      if (simStatus.status === 'CONNECTED') {
        sendJson(res, 409, { error: 'MSFS is connected — IOC events follow live telemetry.' });
        return;
      }
      try {
        const body = await readJsonBody(req);
        const result = ioc.fireTestEvent({
          type: body.type || 'MEDICAL',
          severity: body.severity || 'severe',
          effects: body.effects || null,
          sample: body.sample || null
        });
        if (!result) {
          sendJson(res, 400, { error: `Unknown IOC event type "${body.type}".` });
          return;
        }
        tracker.noteIocEvent(result.event);
        broadcastEvent('ioc', {
          ...buildPayload(),
          events: [result.event],
          messages: result.messages
        });
        broadcastEvent('state', buildPayload());
        sendJson(res, 200, buildPayload());
      } catch (err) {
        sendJson(res, 400, { error: err.message });
      }
      return;
    }

    // ---------- JEV (optional AI decision layer) ----------
    if (pathname === '/api/jev/test' && req.method === 'POST') {
      try {
        const apiKey = jevKeyFromHeaders(req.headers);
        if (!apiKey) {
          sendJson(res, 200, { ok: false, reason: 'no-key' });
          return;
        }
        const result = await jevClientFor(apiKey).testJevKey();
        sendJson(res, 200, {
          ok: Boolean(result.ok),
          reason: result.reason || null,
          modelCount: Array.isArray(result.models) ? result.models.length : 0
        });
      } catch (err) {
        sendJson(res, 200, { ok: false, reason: 'unreachable', error: err.message });
      }
      return;
    }

    // One `choice` question at pilot-decision click time; the browser samples with its seeded rng.
    if (pathname === '/api/ioc/decision' && req.method === 'POST') {
      try {
        const body = await readJsonBody(req);
        const entry = getDecisionOutcomes(body.scenarioId, body.decisionId);
        if (!entry) {
          sendJson(res, 200, { ok: false, reason: 'no-outcome-table' });
          return;
        }
        if (!body.aiDecisions) {
          sendJson(res, 200, { ok: false, reason: 'off' });
          return;
        }
        const apiKey = jevKeyFromHeaders(req.headers);
        if (!apiKey) {
          sendJson(res, 200, { ok: false, reason: 'no-key' });
          return;
        }
        const question = buildOutcomeQuestion({
          scenarioId: body.scenarioId,
          decisionId: body.decisionId,
          decisionLabel: body.decisionLabel || body.decisionId
        });
        if (!question) {
          sendJson(res, 200, { ok: false, reason: 'no-outcome-table' });
          return;
        }
        const client = jevClientFor(apiKey);
        const result = await client.decide({
          state: buildJevState(body.flight || {}, {
            month: body.month,
            dayNight: body.dayNight,
            sectorMin: body.sectorMin,
            aircraftType: body.aircraftType,
            delayMin: body.delayMin,
            remainingDutyMin: body.remainingDutyMin,
            firedScenarios: body.firedScenarios,
            openDefects: body.openDefects,
            scenario: { id: body.scenarioId, title: body.scenarioTitle, severity: body.severity },
            severity: body.severity
          }),
          questions: { outcome: question }
        });
        if (!result.ok) {
          sendJson(res, 200, { ok: false, reason: result.reason || 'unreachable' });
          return;
        }
        const answers = parseAnswers(result.answers, { outcome: question });
        const answer = answers?.outcome;
        if (!answer) {
          sendJson(res, 200, { ok: false, reason: 'invalid-answer' });
          return;
        }
        sendJson(res, 200, {
          ok: true,
          model: result.model,
          choice: answer.choice,
          probabilities: answer.probabilities,
          calls: result.calls
        });
      } catch (err) {
        sendJson(res, 400, { error: err.message });
      }
      return;
    }

    // ---------- FUEL RELEASE (GSX) ----------
    if (pathname === '/api/fuel-release' && req.method === 'GET') {
      sendJson(res, 200, { fuelRelease: fuelRelease.getSnapshot() });
      return;
    }

    if (pathname === '/api/fuel-release/sign' && req.method === 'POST') {
      try {
        const body = await readJsonBody(req);
        stopFuelSim();
        const { simulated: _ignored, ...input } = body;
        fuelRelease.sign(input);
        const payload = buildPayload();
        broadcastEvent('state', payload);
        sendJson(res, 200, payload);
      } catch (err) {
        sendJson(res, 400, { error: err.message });
      }
      return;
    }

    if (pathname === '/api/fuel-release/cancel' && req.method === 'POST') {
      stopFuelSim();
      fuelRelease.cancel();
      const payload = buildPayload();
      broadcastEvent('state', payload);
      sendJson(res, 200, payload);
      return;
    }

    // Practice the sign-off flow without MSFS: ramps fuel to the released quantity with a GSX-like state sequence.
    if (pathname === '/api/fuel-release/simulate' && req.method === 'POST') {
      if (simStatus.status === 'CONNECTED') {
        sendJson(res, 409, { error: 'MSFS is connected — use the real refuelling instead of the simulation.' });
        return;
      }
      if (fuelRelease.status !== FUEL_RELEASE_STATUS.RELEASED || !fuelRelease.release) {
        sendJson(res, 409, { error: 'Sign a fuel release first.' });
        return;
      }
      stopFuelSim();
      const target = fuelRelease.release.finalFuelKg;
      const startKg = Math.round((fuelRelease.fuelKg ?? target * 0.25) / 10) * 10;
      fuelRelease.release.simulated = true;
      fuelRelease.release.baselineKg = startKg;
      const steps = 12;
      let step = 0;
      let simTs = Date.now();
      fuelSimTimer = setInterval(() => {
        step += 1;
        simTs += 3000; // each tick stands for 3 s so the stability check resolves quickly
        const fuel = step >= steps ? target : startKg + ((target - startKg) * step) / steps;
        gsxRefuelState = step < 2 ? 4 : step < steps ? 5 : 6;
        fuelRelease.ingest({ ts: simTs, fuelKg: fuel, gsxRefuelState, onGround: true, enginesRunning: false, departed: false });
        if (step >= steps + 4) {
          stopFuelSim();
          gsxRefuelState = null;
        }
        broadcastEvent('state', buildPayload());
      }, 500);
      fuelSimTimer.unref?.();
      const payload = buildPayload();
      sendJson(res, 200, payload);
      return;
    }

    if (pathname === '/api/acars/demo/start' && req.method === 'POST') {
      try {
        const body = await readJsonBody(req);
        if (demoRunner) demoRunner.stop();
        if (body.flightContext) {
          tracker.arm({
            ...(await withAirports(body.flightContext)),
            diversionCandidates: [
              ...(Array.isArray(body.flightContext.diversionCandidates) ? body.flightContext.diversionCandidates : []),
              ...extraDiversionCandidates()
            ]
          });
        } else if (!tracker.armedFlight) {
          tracker.arm({ ...(await defaultDemoContext()), diversionCandidates: extraDiversionCandidates() });
        }
        await armIoc({
          ...(body.flightContext || {}),
          aiDecisions: Boolean(body.aiDecisions),
          demo: true,
          openDefects: Array.isArray(body.flightContext?.openDefects) ? body.flightContext.openDefects : [],
          iocFrequency: body.iocFrequency || body.flightContext?.iocFrequency || 'normal',
          applyFuelLeak: false,
          allowUnknownOps: body.allowUnknownOps
        }, req.headers);
        demoActive = true;
        const tickMs = Number(body.tickMs) > 0 ? Number(body.tickMs) : 600;
        demoRunner = createDemoFlightRunner({
          armedFlight: tracker.armedFlight,
          airports: tracker.airportDb,
          tickMs,
          onSample: (sample) => handleTelemetrySample(sample, true),
          onDone: () => {
            demoActive = false;
            demoRunner = null;
            broadcastEvent('state', buildPayload());
          }
        });
        broadcastEvent('state', buildPayload());
        demoRunner.start();
        sendJson(res, 200, buildPayload());
      } catch (err) {
        sendJson(res, 400, { error: err.message });
      }
      return;
    }

    if (pathname === '/api/acars/demo/stop' && req.method === 'POST') {
      if (demoRunner) {
        demoRunner.stop();
        demoRunner = null;
      }
      demoActive = false;
      broadcastEvent('state', buildPayload());
      sendJson(res, 200, buildPayload());
      return;
    }

    if (pathname === '/api/simbrief' && req.method === 'GET') {
      const username = (reqUrl.searchParams.get('username') || '').trim();
      const userid = (reqUrl.searchParams.get('userid') || '').trim();
      if (!username && !userid) {
        sendJson(res, 400, { error: 'Provide SimBrief username or userid in Settings.' });
        return;
      }
      briefingSeq += 1;
      const mine = briefingSeq;
      try {
        if (simbriefFetcher) {
          const customData = await simbriefFetcher({ username, userid });
          if (mine === briefingSeq) setNotamBriefing(customData?.notams);
          sendJson(res, 200, customData);
          return;
        }
        const qs = new URLSearchParams({ json: 'v2', client: 'DispatchX' });
        if (username) qs.set('username', username);
        else qs.set('userid', userid);

        const upstream = await fetch(`https://www.simbrief.com/api/xml.fetcher.php?${qs.toString()}`, {
          redirect: 'error', // One request to SimBrief only, wherever it would send us.
          signal: AbortSignal.timeout(10000)
        });
        const text = await upstream.text();
        let parsed;
        try {
          parsed = JSON.parse(text);
        } catch {
          sendJson(res, 502, { error: 'SimBrief returned non-JSON response (verify Pilot ID or Navigraph Alias).' });
          return;
        }
        if (!upstream.ok || parsed?.fetch?.status?.startsWith('Error')) {
          sendJson(res, 400, { error: parsed?.fetch?.status || 'Unable to fetch SimBrief OFP.' });
          return;
        }
        const ofp = normalizeSimBriefPayload(parsed);
        if (mine === briefingSeq) setNotamBriefing(ofp.notams);
        sendJson(res, 200, ofp);
      } catch (err) {
        sendJson(res, 502, { error: `SimBrief fetch failed: ${err.message}` });
      }
      return;
    }

    if (pathname === '/api/career' && req.method === 'GET') {
      const raw = await readCareerRaw();
      const rev = careerRevisionOf(raw);
      if (!raw) {
        sendJson(res, 200, { exists: false, state: null }, { 'X-DispatchX-Career-Rev': rev });
        return;
      }
      try {
        sendJson(res, 200, { exists: true, state: JSON.parse(raw) }, { 'X-DispatchX-Career-Rev': rev });
      } catch {
        sendJson(res, 200, { exists: false, state: null }, { 'X-DispatchX-Career-Rev': careerRevisionOf('') });
      }
      return;
    }

    if (pathname === '/api/career' && req.method === 'POST') {
      try {
        const body = await readJsonBody(req);
        // Revision may arrive as a header (app) or baseRev field (API clients); never persisted.
        const baseRev = req.headers['x-dispatchx-career-rev'] || body?.baseRev || null;
        const incoming = { ...(body || {}) };
        delete incoming.baseRev;
        const isStore = incoming && incoming.version === 2 && incoming.careers && typeof incoming.careers === 'object';
        const isLegacy = incoming && incoming.pilot && incoming.careerStats;
        if (!isStore && !isLegacy) {
          sendJson(res, 400, { error: 'Invalid career state payload' });
          return;
        }
        // Serialize saves: concurrent POSTs must not share a temp file or rename over each other.
        // The revision check runs inside the same serialized chain, so two devices
        // saving from one revision cannot both win — the second gets 409 with the
        // latest saved state instead of overwriting (or logging the same flight again).
        const serialized = JSON.stringify(incoming, null, 2);
        let conflictRev = null;
        let savedRev = null;
        careerWriteChain = careerWriteChain.catch(() => {}).then(async () => {
          const currentRaw = await readCareerRaw();
          const currentRev = careerRevisionOf(currentRaw);
          // Stale revision, or no revision at all while a career exists: refuse
          // rather than silently overwrite another device's (or the PC's) save.
          // The very first save (no career file yet) may arrive without a revision.
          if ((baseRev && baseRev !== currentRev) || (!baseRev && currentRaw.trim())) {
            conflictRev = currentRev;
            return;
          }
          const tmpPath = `${careerFilePath}.tmp-${process.pid}-${Date.now()}-${careerWriteSeq += 1}`;
          await fs.writeFile(tmpPath, serialized, 'utf8');
          await fs.rename(tmpPath, careerFilePath);
          savedRev = careerRevisionOf(serialized);
        });
        await careerWriteChain;
        if (conflictRev) {
          const raw = await readCareerRaw();
          let latest = null;
          try { latest = JSON.parse(raw); } catch { latest = null; }
          sendJson(res, 409, { error: 'Career changed on another device. Reloaded latest — nothing was overwritten.', rev: conflictRev, state: latest }, { 'X-DispatchX-Career-Rev': conflictRev });
          return;
        }
        // Tell every other open device the career changed, so it reloads instead
        // of working from (and later saving over) an old copy.
        if (savedRev) broadcastEvent('career', { rev: savedRev });
        sendJson(res, 200, { saved: true, rev: savedRev }, savedRev ? { 'X-DispatchX-Career-Rev': savedRev } : {});
      } catch (err) {
        sendJson(res, 500, { error: err.message });
      }
      return;
    }

    // ---------- AIRLINE PROFILES ----------
    if (pathname === '/api/profiles' && req.method === 'GET') {
      try {
        sendJson(res, 200, { profiles: await profiles.list(), ftlRulesets: Object.values(FTL_RULESETS).map(({ id, label }) => ({ id, label })) });
      } catch (err) {
        sendError(res, err);
      }
      return;
    }

    if (pathname === '/api/profiles' && req.method === 'POST') {
      try {
        const body = await readJsonBody(req);
        const saved = await profiles.save(body.profile, { overwrite: Boolean(body.overwrite) });
        sendJson(res, 200, { saved });
      } catch (err) {
        sendError(res, err, 400);
      }
      return;
    }

    const profileMatch = pathname.match(/^\/api\/profiles\/([^/]+)$/);
    if (profileMatch && req.method === 'GET') {
      try {
        sendJson(res, 200, await profiles.get(decodeURIComponent(profileMatch[1])));
      } catch (err) {
        sendError(res, err);
      }
      return;
    }
    if (profileMatch && req.method === 'DELETE') {
      try {
        await profiles.remove(decodeURIComponent(profileMatch[1]));
        sendJson(res, 200, { deleted: true });
      } catch (err) {
        sendError(res, err);
      }
      return;
    }

    // ---------- OPENFLIGHTS REAL-ROUTE DATA ----------
    if (pathname === '/api/aircraft-types' && req.method === 'GET') {
      sendJson(res, 200, { types: listAircraftTypes() });
      return;
    }

    if (pathname === '/api/openflights/status' && req.method === 'GET') {
      sendJson(res, 200, await openflights.status());
      return;
    }

    if (pathname === '/api/openflights/refresh' && req.method === 'POST') {
      try {
        sendJson(res, 200, await openflights.refresh());
      } catch (err) {
        sendJson(res, 502, { error: `OpenFlights download failed: ${err.message}` });
      }
      return;
    }

    if (pathname.startsWith('/api/openflights/') && req.method === 'GET') {
      const index = await requireOpenFlightsIndex(res);
      if (!index) return;
      const q = reqUrl.searchParams;
      const limit = Math.max(1, Math.min(500, Number(q.get('limit')) || 100));

      if (pathname === '/api/openflights/airlines') {
        sendJson(res, 200, { airlines: searchAirlines(index, q.get('q') || '', { activeOnly: q.get('all') !== '1', limit: Math.min(limit, 50) }) });
        return;
      }
      if (pathname === '/api/openflights/airports') {
        sendJson(res, 200, { airports: searchAirports(index, q.get('q') || '', Math.min(limit, 50)) });
        return;
      }
      if (pathname === '/api/openflights/routes') {
        sendJson(res, 200, {
          routes: searchRoutes(index, {
            airlineId: q.get('airline') || '',
            from: q.get('from') || '',
            to: q.get('to') || '',
            equipment: q.get('equipment') || '',
            limit
          })
        });
        return;
      }
      if (pathname === '/api/openflights/airline-info') {
        const airlineId = q.get('airline') || '';
        const hubs = listAirlineHubs(index, airlineId, 8);
        const hub = (q.get('hub') || hubs[0]?.iata || '').toUpperCase();
        sendJson(res, 200, { hubs, hub, fleetSuggestions: hub ? suggestFleetTypes(index, airlineId, hub) : [] });
        return;
      }
    }

    if (pathname === '/api/openflights/generate-profile' && req.method === 'POST') {
      try {
        const body = await readJsonBody(req);
        const index = await requireOpenFlightsIndex(res);
        if (!index) return;
        const profile = generateProfileFromOpenFlights(index, body.options || {});
        let saved = null;
        if (body.save) saved = await profiles.save(profile, { overwrite: Boolean(body.overwrite) });
        sendJson(res, 200, { profile, saved });
      } catch (err) {
        sendError(res, err, 400);
      }
      return;
    }

    if (pathname === '/api/schedules/live' && req.method === 'GET') {
      const profileId = (reqUrl.searchParams.get('profile') || defaultProfileId).trim();
      let profile;
      try {
        profile = createProfile(await profiles.get(profileId));
      } catch (err) {
        sendError(res, err, 404);
        return;
      }
      const rawStart = (reqUrl.searchParams.get('startDate') || '').trim();
      const startDateStr = /^\d{4}-\d{2}-\d{2}$/.test(rawStart) ? rawStart : getTodayHubDateStr(profile);
      const rawDays = Number(reqUrl.searchParams.get('days'));
      const days = Number.isFinite(rawDays) ? Math.max(1, Math.min(14, Math.round(rawDays))) : 7;
      const scope = reqUrl.searchParams.get('scope') === 'all_cx' ? 'all_cx' : 'a21n';
      const refreshParam = (reqUrl.searchParams.get('refresh') || '').trim().toLowerCase();
      const bypassCache = refreshParam === '1' || refreshParam === 'true';
      const airlabsApiKey = String(req.headers['x-airlabs-key'] || process.env.AIRLABS_API_KEY || '').trim();
      const keyTag = airlabsApiKey ? `${airlabsApiKey.length}:${airlabsApiKey.slice(-4)}` : 'nokey';
      const aerodataboxKey = String(req.headers['x-aerodatabox-key'] || process.env.AERODATABOX_API_KEY || '').trim();
      const aerodataboxMarket = req.headers['x-aerodatabox-market'] === 'rapidapi' ? 'rapidapi' : 'apimarket';
      const aerodataboxDays = Number(req.headers['x-aerodatabox-days']) || 2;
      const adbTag = aerodataboxKey ? `${aerodataboxMarket}:${aerodataboxDays}:${aerodataboxKey.slice(-4)}` : 'noadb';
      const cacheKey = `${profile.id}|${profile.rotations.length}|${startDateStr}|${days}|${scope}|${keyTag}|${adbTag}`;

      const cachedEntry = scheduleCache.get(cacheKey);
      if (!bypassCache && cachedEntry && (Date.now() - cachedEntry.storedAtMs) < SCHEDULE_CACHE_TTL_MS) {
        sendJson(res, 200, { ...cachedEntry.data, cached: true });
        return;
      }

      try {
        const result = await fetchUpcomingSchedules({
          profile,
          startDateStr,
          days,
          scope,
          airlabsApiKey,
          aerodataboxKey,
          aerodataboxMarket,
          aerodataboxDays,
          // Only an explicit sync spends AeroDataBox units; automatic ones reuse what was fetched.
          aerodataboxNetwork: bypassCache,
          fetcher: scheduleFetcher
        });
        if ((result.liveDateCount + result.rollingDateCount) > 0) {
          scheduleCache.set(cacheKey, {
            storedAtMs: Date.now(),
            data: result
          });
        }
        sendJson(res, 200, { ...result, cached: false });
      } catch (err) {
        sendJson(res, 502, { ok: false, error: `Live schedule fetch failed: ${err.message}` });
      }
      return;
    }

    // ---------- STATIC FILE SERVER ----------
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405);
      res.end('Method Not Allowed');
      return;
    }

    const relPath = pathname === '/' ? '/index.html' : pathname;
    const resolved = path.resolve(ROOT_DIR, `.${relPath}`);
    if (!isStaticPathAllowed(relPath) || !resolved.startsWith(ROOT_DIR + path.sep)) {
      res.writeHead(403);
      res.end('Forbidden');
      return;
    }

    try {
      const stat = await fs.stat(resolved);
      if (stat.isDirectory()) {
        res.writeHead(403);
        res.end('Forbidden');
        return;
      }
      const ext = path.extname(resolved).toLowerCase();
      const content = await fs.readFile(resolved);
      res.writeHead(200, { 'Content-Type': MIME_TYPES[ext] || 'application/octet-stream' });
      if (req.method === 'HEAD') res.end();
      else res.end(content);
    } catch {
      res.writeHead(404);
      res.end('Not Found');
    }
  });

  return {
    server,
    tracker,
    profiles,
    openflights,
    ipadMode,
    get ipadPairingCode() { return ipadPairingCode; },
    async start() {
      await profiles.ensureManifest();
      await loadJevAnswers();
      await new Promise((resolve) => server.listen(port, host, resolve));
      if (scClient) scClient.start();
      const addr = server.address();
      if (ipadMode) {
        console.log(`iPad mode: on the iPad, enter code ${ipadPairingCode} shown here to unlock DispatchX.`);
      }
      return { port: addr.port, host: addr.address, ipadMode, ipadPairingCode };
    },
    fuelRelease,
    ioc,
    async close() {
      closing = true;
      const started = Date.now();
      clearInterval(keepaliveTimer);
      if (trafficPollTimer) clearInterval(trafficPollTimer);
      stopFuelSim();
      cargoDoors.stop();
      // Give the sim a moment to take the objects away before the connection closes.
      const hadObjects = await Promise.all([notamScene.shutdown(SETTLE_TIMEOUT_MS), groundEvents.shutdown(SETTLE_TIMEOUT_MS)]);
      if (hadObjects.some(Boolean)) {
        await new Promise((resolve) => setTimeout(resolve, REMOVAL_GRACE_MS));
        // A removal the sim refused is tried again, while there is time.
        let timer;
        await Promise.race([scClient?.removalsSettled(), new Promise((resolve) => { timer = setTimeout(resolve, CLOSE_LIMIT_MS - (Date.now() - started)); })]);
        clearTimeout(timer);
      }
      if (demoRunner) {
        demoRunner.stop();
        demoRunner = null;
      }
      if (scClient) scClient.stop();
      for (const res of sseClients) {
        try {
          res.end();
        } catch {}
      }
      sseClients.clear();
      server.closeAllConnections?.();
      await new Promise((resolve) => server.close(resolve));
    }
  };
}

// CLI Entrypoint
if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  const isDemoFlag = process.argv.includes('--demo');
  const ipadMode = process.env.DISPATCHX_IPAD === '1' || process.argv.includes('--ipad');
  const port = Number(process.env.PORT) || 3210;
  const host = process.env.HOST || (ipadMode ? '0.0.0.0' : '127.0.0.1');
  const bridge = createAcarsServer({ port, host, ipadMode, enableSimConnect: !isDemoFlag });

  bridge.start().then((info) => {
    console.log(`DispatchX ACARS Bridge listening on http://${info.host}:${info.port}`);
    console.log(isDemoFlag
      ? 'Running in Demo Mode (SimConnect disabled).'
      : 'Listening for MSFS 2024 / 2020 via SimConnect...');
  });

  const shutdown = async () => {
    await bridge.close();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}
