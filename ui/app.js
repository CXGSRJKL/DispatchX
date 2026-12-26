import {
  getOutstations,
  getAircraftByReg,
  getVariantSpec,
  getHubAirport,
  getRotationById,
  getActiveFleet,
  formatMoney,
  formatFlightNumber,
  createProfile,
  airportUtcOffset
} from '../engine/profile.js';
import { getFtlRuleset, getMaxFdpMinutes } from '../engine/ftl.js';
import { estimateSectorDemand } from '../engine/demand-model.js';
import { buildDispatchRelease } from '../engine/loadsheet.js';
import { buildSimBriefUrl, formatMcduBriefing } from '../engine/simbrief.js';
import { generateCrewRoster, createAdHocPairing } from '../engine/roster-engine.js';
import { fetchUpcomingSchedules, profileSupportsHkia, getStaticScheduleSource } from '../engine/live-schedule.js';
import { getRankForHours, recordCompletedFlight, createDefaultCareerState } from '../engine/career.js';
import {
  STORE_KEY,
  loadStore,
  saveStore,
  getCareer, shareApiKeys,
  putCareer,
  setActiveProfile,
  setCareerMode,
  removeProfileCareer,
  normalizeStore,
  exportStoreJson
} from '../engine/career-store.js';
import { renderFlightsTab } from './flights-tab.js';
import { renderFuelReleasePanel } from './fuel-release-panel.js';
import { renderMaintenancePanel } from './maintenance-panel.js';
import { renderIocPanel } from './ioc-panel.js';
import { renderNotamBriefing, renderNotamSceneControl } from './notam-view.js';
import { renderNoiseBriefing, renderNoiseStatus } from './noise-view.js';
import { noiseBriefing } from '../engine/noise-monitor.js';
import { renderGroundEventsControl } from './ground-events-view.js';
import { inspectionPending, evaluateAircraft, attemptFix, deferDefect, signMaintenanceRelease, spawnDefect, DEFECT_FREQUENCIES, normalizeFrequency } from '../engine/maintenance.js';
import { advanceMaintenance, findReplacementTail, runMaintenanceControl } from '../engine/maintenance-control.js';
import { makeMessage, pushMessages, unreadCount, criticalUnreadCount, markRead, hasMessage, releaseMessageKey, stubFuelPriceMessage, setHidden } from '../engine/ioc.js';
import { evaluateTankering } from '../engine/tankering.js';
import { getFuelPrice, isFuelPriceDataStale, FUEL_PRICES } from '../data/fuel-prices.js';
import { getDefectDefinition } from '../data/defects.js';
import { normalizeIocEventFrequency } from '../engine/ioc-events.js';
import { sumOpsDelayMin, resolveOpsDecision, opsEventApplyKey } from '../engine/ops-execution.js';
import {
  appendAiDecision,
  calibrationTable,
  markAiDecisionResult,
  sampleDecisionOutcome,
  seededRng
} from '../engine/decision-provider.js';
import { getDecisionOutcomes } from '../data/ops-decision-outcomes.js';
import { renderProfilePanel } from './profile-panel.js';
import { renderAiSettings } from './ai-settings.js';
import { createCareerSync } from './career-sync.js';

const DEFAULT_PROFILE_ID = 'cathay-a321neo';
const DEFAULT_SIM_DATE = '2026-12-06';

// ==================== PROFILE & CAREER BOOTSTRAP ====================
function apiBase() {
  if (typeof window !== 'undefined' && window.location && window.location.protocol.startsWith('http')) {
    return window.location.origin;
  }
  return 'http://127.0.0.1:3210';
}

async function fetchJsonFirst(urls) {
  let lastErr = null;
  for (const url of urls) {
    try {
      const resp = await fetch(url);
      if (resp.ok) return await resp.json();
      lastErr = new Error(`HTTP ${resp.status} for ${url}`);
    } catch (err) {
      lastErr = err;
    }
  }
  throw lastErr || new Error('Request failed');
}

async function fetchProfileList() {
  const data = await fetchJsonFirst([`${apiBase()}/api/profiles`, './profiles/index.json']);
  return { profiles: data.profiles || [], ftlRulesets: data.ftlRulesets || [] };
}

async function fetchProfile(id) {
  const raw = await fetchJsonFirst([`${apiBase()}/api/profiles/${encodeURIComponent(id)}`, `./profiles/${encodeURIComponent(id)}.json`]);
  return createProfile(raw);
}

function peekActiveProfileId() {
  try {
    const raw = localStorage.getItem(STORE_KEY);
    return raw ? JSON.parse(raw).activeProfileId || null : null;
  } catch {
    return null;
  }
}

let profileList = [];
let ftlRulesets = [];
let profile = null;
let store = null;
let state = null;
let roster = null;

/** Today's calendar date on this PC (not UTC, which is a day behind for part of the morning in Asia). */
function todayDateStr(now = new Date()) {
  const pad2 = (n) => String(n).padStart(2, '0');
  return `${now.getFullYear()}-${pad2(now.getMonth() + 1)}-${pad2(now.getDate())}`;
}

/** The dashboard follows today's date until a date is picked by hand. */
function applyToday(career) {
  if (career?.pilot && career.pilot.followToday !== false) career.simDateStr = todayDateStr();
}

async function bootstrap() {
  try {
    const listing = await fetchProfileList();
    profileList = listing.profiles;
    ftlRulesets = listing.ftlRulesets;
    const known = new Set(profileList.map((p) => p.id));
    const wanted = peekActiveProfileId();
    const activeId = wanted && known.has(wanted) ? wanted : (known.has(DEFAULT_PROFILE_ID) ? DEFAULT_PROFILE_ID : profileList[0]?.id);
    if (!activeId) throw new Error('No airline profiles found in the profiles/ folder.');

    profile = await fetchProfile(activeId);
    // Legacy single-airline saves belong to the Cathay profile
    let legacyProfile = profile;
    if (!localStorage.getItem(STORE_KEY) && known.has(DEFAULT_PROFILE_ID) && activeId !== DEFAULT_PROFILE_ID) {
      legacyProfile = await fetchProfile(DEFAULT_PROFILE_ID);
    }
    store = loadStore(legacyProfile);
    store = setActiveProfile(store, activeId);
    state = getCareer(store, profile, DEFAULT_SIM_DATE);
    applyToday(state);
  } catch (err) {
    document.getElementById('view-roster').innerHTML = `
      <div class="card">
        <h2 class="card-title">Unable to load airline profiles</h2>
        <p class="muted">${err.message}</p>
        <p>Start the DispatchX bridge (<code>start-cathay-acars.bat</code> or <code>npm start</code>) and reload this page.</p>
      </div>`;
    throw err;
  }
}

await bootstrap();

const emptyLiveSchedule = () => ({
  status: 'idle',
  provider: null,
  fetchedAtIso: null,
  byDate: {},
  warnings: [],
  totalRotations: 0,
  liveDateCount: 0,
  rollingDateCount: 0,
  staticDateCount: 0
});
let liveSchedule = emptyLiveSchedule();

/**
 * Earliest hub departure still open on today's date: now on the hub clock plus 45 min to sign on.
 * Fixed at the first build of the day so a rostered flight does not vanish later; a new award resets it.
 */
function rosterEarliestDepMin() {
  const date = state.simDateStr;
  if (state.rosterCutoff?.date === date) return state.rosterCutoff.depMin;
  if (date !== todayDateStr()) return 0;
  const hubOffsetMs = airportUtcOffset(getHubAirport(profile), date) * 3600000;
  const depMin = Math.max(0, Math.ceil((Date.now() + hubOffsetMs - Date.parse(`${date}T00:00:00Z`)) / 60000) + 45);
  state.rosterCutoff = { date, depMin };
  store = putCareer(store, profile.id, state);
  saveStore(store);
  return depMin;
}

function buildRoster() {
  return generateCrewRoster({
    earliestDepMin: rosterEarliestDepMin(),
    profile,
    startDateStr: state.simDateStr,
    lengthDays: state.rosterLengthDays || 7,
    bids: state.bids,
    fleetState: state.fleetState,
    seed: state.rosterSeed || 1,
    liveScheduleByDate: liveSchedule.byDate
  });
}

roster = buildRoster();

const fmtMoney = (val) => formatMoney(profile, val);
const rankOf = (hours) => getRankForHours(hours, profile.ranks);
const regionKeys = () => [...new Set(getOutstations(profile).map((a) => a.region))];
const regionLabel = (key) => profile.regionLabels[key] || key;
const flightNo = (digits) => formatFlightNumber(profile, digits);

let ui = {
  activeTab: 'roster',
  selectedPairingId: roster.pairings.find((p) => p.legs.length > 0)?.id || roster.pairings[0]?.id || null,
  activeLeg: null,
  activeRotation: null,
  extraFuelKg: 0,
  rerollSalt: 0,
  dispatchDateOverride: null,
  overrideTailReg: null,
  tankerApplyReleaseId: null,
  opsDelayMin: 0,
  bidPanelExpandedMobile: false,
  networkFilters: {
    search: '',
    region: 'ALL',
    market: 'ALL',
    duration: 'ALL'
  },
  theme: 'light',
  pulledSimBrief: null
};

let acars = {
  bridgeOnline: false,
  demoActive: false,
  simStatus: { status: 'OFFLINE', simName: '', paused: false, detail: 'Local bridge not detected' },
  tracker: { phase: 'IDLE', armedFlight: null, oooi: {}, fuel: {}, telemetry: null },
  fuelRelease: { status: 'NONE', gsx: {} },
  lastHandledPirepKey: null
};

/** Runtime-only Jev status for the settings card (never persisted, never contains the key). */
let aiStatus = { state: 'off', reason: null, usedOn: 0, model: null, tested: null };

/** Last Dispatch Release summary for the map (Stage 2): set when the release is built, cleared on leg change. */
let dispatchReleaseSummary = null;

function getBridgeBaseUrl() {
  const custom = (state.pilot.acarsBridgeUrl || '').trim().replace(/\/+$/, '');
  if (custom) return custom;
  if (typeof window !== 'undefined' && window.location && window.location.protocol.startsWith('http')) {
    return window.location.origin;
  }
  return 'http://127.0.0.1:3210';
}

const BROWSER_ONLY_KEYS = ['jevApiKey', 'aerodataboxKey'];

/** A store loaded from the bridge has no browser-only keys; keep the ones this browser already has. */
function keepBrowserKeys(next, previous) {
  const pairs = Object.keys(next.careers || {}).map((id) => [next.careers[id], previous?.careers?.[id]]);
  pairs.push([next.shared, previous?.shared]);
  for (const [career, old] of pairs) {
    for (const key of BROWSER_ONLY_KEYS) {
      if (career?.pilot && !career.pilot[key] && old?.pilot?.[key]) career.pilot[key] = old.pilot[key];
    }
  }
  return next;
}

/** Bridge copy of the career store never carries the Jev key (localStorage is its only home). */
function storeWithoutSecrets(source) {
  try {
    const copy = JSON.parse(JSON.stringify(source));
    for (const career of [...Object.values(copy.careers || {}), copy.shared]) {
      if (career?.pilot && typeof career.pilot === 'object') {
        for (const key of BROWSER_ONLY_KEYS) delete career.pilot[key];
      }
    }
    return copy;
  } catch {
    return source;
  }
}

// Career revision + two-device sync: see ui/career-sync.js (unit-tested there).
// The bridge hashes the saved career file and rejects stale-revision saves
// with 409. Snapshot building, conflict reload + finished-flight re-apply,
// and dropping stale queued saves live in createCareerSync; this block wires
// it to the app (store/state/profile/toasts).
let careerLoaded = false;
let resolveCareerLoaded = null;
const careerLoadedPromise = new Promise((resolve) => { resolveCareerLoaded = resolve; });
function markCareerLoaded() {
  if (careerLoaded) return;
  careerLoaded = true;
  resolveCareerLoaded();
}
setTimeout(markCareerLoaded, 8000); // safety net if the first load never answers

function snapshotCompletedLegIds(snapshot, profileId) {
  if (snapshot?.mode === 'shared') return snapshot.shared?.completedLegIds || [];
  return snapshot?.careers?.[profileId]?.completedLegIds || [];
}

const careerSync = createCareerSync({
  ready: careerLoadedPromise,
  buildSnapshot: () => {
    store = putCareer(store, profile.id, state);
    saveStore(store);
    return storeWithoutSecrets(store);
  },
  postSnapshot: async (snapshot, rev) => {
    const headers = { 'Content-Type': 'application/json' };
    if (rev) headers['X-DispatchX-Career-Rev'] = rev;
    const resp = await fetch(`${getBridgeBaseUrl()}/api/career`, {
      method: 'POST',
      headers,
      body: JSON.stringify(snapshot)
    });
    return { status: resp.status, rev: resp.headers.get('x-dispatchx-career-rev') };
  },
  fetchLatest: async () => {
    const resp = await fetch(`${getBridgeBaseUrl()}/api/career`);
    if (!resp.ok) return { exists: false };
    const data = await resp.json().catch(() => null);
    return { rev: resp.headers.get('x-dispatchx-career-rev'), exists: Boolean(data?.exists && data.state), state: data?.state };
  },
  adoptRemote: async (rawState) => {
    const remote = normalizeStore(rawState, profile);
    await adoptCareerOnly(remote);
    markCareerLoaded();
  },
  applyPendingPireps: async (items) => {
    const reappliedItems = [];
    const alreadyLoggedItems = [];
    for (const item of items) {
      try {
        const targetProfile = item.profileId === profile.id ? profile : await fetchProfile(item.profileId);
        let career = getCareer(store, targetProfile, state?.simDateStr || DEFAULT_SIM_DATE);
        if ((career.completedLegIds || []).includes(item.pirep.legId)) { alreadyLoggedItems.push(item); continue; }
        career = recordCompletedFlight(career, item.pirep, targetProfile);
        store = putCareer(store, targetProfile.id, career);
        if (targetProfile.id === profile.id || store.mode === 'shared') {
          state = getCareer(store, profile, state.simDateStr);
        }
        reappliedItems.push(item);
      } catch { /* stays pending; next conflict/retry will try again */ }
    }
    if (reappliedItems.length) {
      saveStore(store);
      const finishedLegId = reappliedItems[0].pirep.legId;
      if (ui.activeLeg?.legId === finishedLegId) {
        const nextLeg = findFirstPendingLeg();
        if (nextLeg) setActiveLeg(nextLeg);
      }
    }
    return { reappliedItems, alreadyLoggedItems };
  },
  snapshotHasPirep: (snapshot, item) => snapshotCompletedLegIds(snapshot, item.profileId).includes(item.pirep.legId),
  onOutcome: ({ type, label, items }) => {
    if (type === 'reapplied') {
      showToast(`Another device saved first — loaded the latest career and re-applied ${items.map((r) => r.label).join(', ')}. Nothing was lost.`);
    } else if (type === 'already-logged') {
      showToast('That flight was already logged on another device — loaded the latest career, nothing was logged twice.');
    } else if (type === 'failed') {
      showToast(`Your change (${label}) could not be saved after several tries because other devices kept saving first. The finished flight is kept in this browser — reload the page to retry.`);
    } else {
      showToast(`Your change (${label}) was not saved because another device saved first. Loaded the latest saved career — please redo that change (${label}) if it still applies.`);
    }
  },
  onDropped: (label) => {
    // A queued save was dropped because a reload made it stale. It was NOT
    // sent, so say so; if it carried a finished flight, re-apply that now.
    if (careerSync.pendingCount() > 0) {
      careerSync.reloadAndReapply(label);
    } else {
      showToast(`Your change (${label}) was not saved because another device saved first. Loaded the latest saved career — please redo that change (${label}) if it still applies.`);
    }
  }
});

function queuePendingPirep(pirep, label) {
  careerSync.queuePendingPirep({ pirep: { ...pirep }, profileId: pirep.profileId || profile.id, label });
}

/** Another device saved: reload the latest career unless we have unsaved work of our own in flight. */
async function handleRemoteCareerSaved(rev) {
  try {
    const adopted = await careerSync.adoptExternal(rev);
    if (adopted) {
      markCareerLoaded();
      showToast('Career updated on another device — loaded the latest saved career. Your place was kept.');
    }
  } catch { /* bridge gone; localStorage copy stays as-is */ }
}

function persistState(label) {
  store = putCareer(store, profile.id, state);
  saveStore(store);
  if (!acars.bridgeOnline) return;
  careerSync.persist(label);
}

/** Save after an API key was edited in Settings, so every airline gets it. */
function persistApiKeys() {
  store = shareApiKeys(store, state.pilot);
  persistState();
}

function formatUtcShort(isoStr) {
  if (!isoStr) return '--:--Z';
  const dt = new Date(isoStr);
  return `${String(dt.getUTCHours()).padStart(2, '0')}:${String(dt.getUTCMinutes()).padStart(2, '0')}Z`;
}

function findFirstPendingLeg() {
  for (const p of roster.pairings) {
    for (const leg of p.legs) {
      if (!state.completedLegIds.includes(leg.legId)) {
        return leg;
      }
    }
  }
  const firstWithLegs = roster.pairings.find((p) => p.legs.length > 0);
  return firstWithLegs ? firstWithLegs.legs[0] : null;
}

const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

/** Rotations in force on a date: the live feed for that date when synced, otherwise the profile timetable. */
function getActiveCatalogForDate(dateStr) {
  const liveDay = liveSchedule.byDate?.[dateStr];
  if (Array.isArray(liveDay) && liveDay.length > 0) {
    const active = liveDay.filter((r) => r && !r.isCancelled && profile.airports[r.dest]);
    if (active.length > 0) return active;
  }
  return profile.rotations;
}

function findRotationById(rotId, dateStr = null) {
  if (dateStr && Array.isArray(liveSchedule.byDate?.[dateStr])) {
    const matchDay = liveSchedule.byDate[dateStr].find((r) => r.id === rotId);
    if (matchDay) return matchDay;
  }
  for (const list of Object.values(liveSchedule.byDate || {})) {
    if (!Array.isArray(list)) continue;
    const matchAny = list.find((r) => r.id === rotId);
    if (matchAny) return matchAny;
  }
  return getRotationById(profile, rotId);
}

function formatScheduleSourceBadge(source) {
  if (source === 'AIRLABS_LIVE') return { label: 'LIVE AIRLABS', cls: 'badge-success' };
  if (source === 'AERODATABOX_LIVE') return { label: 'LIVE AERODATABOX', cls: 'badge-success' };
  if (source === 'HKIA_LIVE') return { label: 'LIVE HKIA', cls: 'badge-jade' };
  if (source === 'HKIA_ROLLING_DOW') return { label: 'HKIA DOW', cls: 'badge-gold' };
  if (source === 'VERIFIED_NW26') return { label: 'VERIFIED CX', cls: 'badge-neutral' };
  return { label: 'TIMETABLE', cls: 'badge-neutral' };
}

const liveStatusBadge = (status) => (status && status !== 'Scheduled'
  ? `<span class="badge badge-gold mono">${esc(status)}</span>`
  : '');

/** The schedule feed's gates, terminals, belt, delay and actual times for a flight, as of the last sync. */
function liveInfoText(flight) {
  const live = flight.live;
  if (!live) return '';
  const end = (code, terminal, gate) => {
    const parts = [terminal ? `T${terminal}` : '', gate ? `Gate ${gate}` : ''].filter(Boolean).join(' ');
    return parts ? `${code} ${parts}` : '';
  };
  return [
    end(flight.orig, live.depTerminal, live.depGate),
    end(flight.dest, live.arrTerminal, live.arrGate),
    live.arrBaggage ? `Belt ${live.arrBaggage}` : '',
    live.aircraftType ? `Real aircraft ${live.aircraftType}` : '',
    live.depDelayMin ? `Departure delayed ${live.depDelayMin}m` : '',
    live.arrDelayMin ? `Arrival delayed ${live.arrDelayMin}m` : '',
    live.depActual ? `Departed ${live.depActual}` : (live.depEstimated ? `Est. departure ${live.depEstimated}` : ''),
    live.arrActual ? `Arrived ${live.arrActual}` : (live.arrEstimated ? `Est. arrival ${live.arrEstimated}` : '')
  ].filter(Boolean).join(' · ');
}

function updateScheduleHeaderPill() {
  const pill = document.getElementById('hdr-schedule-pill');
  if (!pill) return;
  const ls = liveSchedule;
  if (ls.status === 'syncing') {
    pill.className = 'badge badge-gold mono';
    pill.textContent = 'Schedule: Syncing Live...';
    pill.title = 'Fetching real-world upcoming schedules';
    return;
  }
  const provider = ls.provider || getStaticScheduleSource(profile);
  if (provider === 'AIRLABS_LIVE') {
    pill.className = 'badge badge-success mono';
    pill.textContent = `Schedule: Live AirLabs (${ls.totalRotations} flts)`;
    pill.title = `Synced via AirLabs at ${ls.fetchedAtIso || ''}`;
  } else if (provider === 'AERODATABOX_LIVE') {
    pill.className = 'badge badge-success mono';
    pill.textContent = `Schedule: Live AeroDataBox (${ls.totalRotations} flts)`;
    pill.title = `Synced via AeroDataBox at ${ls.fetchedAtIso || ''}`;
  } else if (provider === 'HKIA_LIVE') {
    pill.className = 'badge badge-jade mono';
    pill.textContent = `Schedule: Live HKIA (${ls.totalRotations} flts)`;
    pill.title = `Synced via Hong Kong International Airport Open Data at ${ls.fetchedAtIso || ''}`;
  } else if (provider === 'HKIA_ROLLING_DOW') {
    pill.className = 'badge badge-gold mono';
    pill.textContent = `Schedule: HKIA DOW (${ls.totalRotations} flts)`;
    pill.title = 'Projected from the recent 7-day real HKIA day-of-week schedules';
  } else {
    pill.className = 'badge badge-slate mono';
    pill.textContent = provider === 'VERIFIED_NW26' ? 'Schedule: Verified CX NW26' : 'Schedule: Profile timetable';
    pill.title = 'Static timetable from the airline profile (offline fallback)';
  }
}

async function syncLiveSchedules({ forceRefresh = false, silent = false } = {}) {
  const forProfile = profile;
  liveSchedule = { ...liveSchedule, status: 'syncing' };
  updateScheduleHeaderPill();

  const days = state.rosterLengthDays || 7;
  const scope = state.pilot.liveScheduleScope === 'all_cx' ? 'all_cx' : 'a21n';
  const airlabsApiKey = (state.pilot.airlabsApiKey || '').trim();
  const aerodataboxKey = (state.pilot.aerodataboxKey || '').trim();
  const hasLiveFeed = profileSupportsHkia(forProfile) || Boolean(airlabsApiKey) || Boolean(aerodataboxKey);
  let result = null;

  if (hasLiveFeed) {
    try {
      const qs = new URLSearchParams({ profile: forProfile.id, startDate: state.simDateStr, days: String(days), scope });
      if (forceRefresh) qs.set('refresh', '1');
      const headers = {};
      if (airlabsApiKey) headers['X-AirLabs-Key'] = airlabsApiKey;
      if (aerodataboxKey) {
        headers['X-AeroDataBox-Key'] = aerodataboxKey;
        headers['X-AeroDataBox-Market'] = state.pilot.aerodataboxMarket || 'apimarket';
        headers['X-AeroDataBox-Days'] = String(state.pilot.aerodataboxDays || 2);
      }
      const resp = await fetch(`${getBridgeBaseUrl()}/api/schedules/live?${qs.toString()}`, { headers });
      if (resp.ok) {
        const json = await resp.json();
        if (json && json.byDate) result = json;
      }
    } catch {
      // Bridge offline or standalone HTML: try the direct browser fallback below
    }
  }

  if (!result) {
    result = await fetchUpcomingSchedules({
      profile: forProfile,
      startDateStr: state.simDateStr,
      days,
      scope,
      airlabsApiKey,
      fetcher: hasLiveFeed ? undefined : null
    });
  }

  if (profile !== forProfile) return liveSchedule; // switched airline while the request was in flight

  liveSchedule = {
    status: 'ready',
    provider: result.provider || getStaticScheduleSource(forProfile),
    fetchedAtIso: result.fetchedAtIso || new Date().toISOString(),
    byDate: result.byDate || {},
    warnings: result.warnings || [],
    totalRotations: result.totalRotations || 0,
    liveDateCount: result.liveDateCount || 0,
    rollingDateCount: result.rollingDateCount || 0,
    staticDateCount: result.staticDateCount || 0
  };

  const prevSelectedId = ui.selectedPairingId;
  roster = buildRoster();
  if (!roster.pairings.some((p) => p.id === prevSelectedId)) {
    ui.selectedPairingId = roster.pairings.find((p) => p.legs.length > 0)?.id || roster.pairings[0]?.id || null;
  }
  const activeLegMatch = ui.activeLeg
    ? roster.pairings.flatMap((p) => p.legs).find((l) => l.legId === ui.activeLeg.legId)
    : null;
  if (activeLegMatch) setActiveLeg(activeLegMatch);
  else setActiveLeg(findFirstPendingLeg());

  updateScheduleHeaderPill();
  renderCurrentTab();

  if (!silent) {
    const srcLabel = formatScheduleSourceBadge(liveSchedule.provider).label;
    showToast(`Schedule synced (${srcLabel}): ${liveSchedule.totalRotations} rotations across ${days}d.`);
  }
  return liveSchedule;
}

function setActiveLeg(leg) {
  if (!leg) return;
  dispatchReleaseSummary = null;
  ui.activeLeg = { ...leg };
  ui.activeRotation = findRotationById(leg.rotationId, leg.dateStr) || profile.rotations[0];
  ui.dispatchDateOverride = leg.dateStr;
  ui.overrideTailReg = leg.aircraftReg;
  ui.extraFuelKg = 0;
  ui.rerollSalt = 0;
  ui.pulledSimBrief = null;
  ui.tankerApplyReleaseId = null;
  ui.opsDelayMin = 0;
}

setActiveLeg(findFirstPendingLeg());

function showToast(msg) {
  const el = document.getElementById('toast');
  el.textContent = msg;
  el.classList.remove('hidden');
  clearTimeout(showToast._timer);
  showToast._timer = setTimeout(() => el.classList.add('hidden'), 3200);
}

function fmtMins(mins) {
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  return `${h}h ${String(m).padStart(2, '0')}m`;
}

function getEngineeringMode() {
  return state?.pilot?.engineeringMode === 'manual' ? 'manual' : 'automatic';
}

function updateOpsHeaderBadge() {
  const el = document.getElementById('hdr-ops-badge');
  if (!el) return;
  const messages = Array.isArray(state?.opsMessages) ? state.opsMessages : [];
  const unread = unreadCount(messages);
  const critical = criticalUnreadCount(messages);
  if (unread === 0) {
    el.style.display = 'none';
    el.textContent = '';
    return;
  }
  el.style.display = 'inline-flex';
  el.className = critical ? 'badge badge-danger mono' : 'badge badge-warn mono';
  el.textContent = critical ? `OPS ${unread} · ${critical} CRITICAL` : `OPS ${unread} UNREAD`;
  el.title = critical ? 'Critical operations messages need acknowledgement' : 'Unread operations messages';
}

/** Add messages to the career inbox, ignoring keys already present. */
function postOpsMessages(messages) {
  if (!Array.isArray(messages) || messages.length === 0) return false;
  const before = Array.isArray(state.opsMessages) ? state.opsMessages : [];
  const fresh = messages.filter((m) => m && !hasMessage(before, m));
  if (fresh.length === 0) return false;
  state.opsMessages = pushMessages(before, fresh);
  persistState();
  updateOpsHeaderBadge();
  return true;
}

/** Post inspection reports whose time is up. */
function deliverInspectionReports() {
  if (getEngineeringMode() !== 'automatic' || !state) return;
  const messages = [];
  state.fleetState = state.fleetState.map((ac) => {
    if (!(ac.defects || []).some((d) => d.reportDueMs && !inspectionPending(d))) return ac;
    const result = runMaintenanceControl(ac, { dateStr: state.simDateStr });
    messages.push(...result.messages);
    return result.aircraft;
  });
  if (postOpsMessages(messages)) renderCurrentTab();
}

/** Run time-based maintenance (AOG return, expired MELs) when the sim date moves. */
function advanceSimMaintenance() {
  if (getEngineeringMode() !== 'automatic' || !state) return false;
  const result = advanceMaintenance(state.fleetState, state.simDateStr);
  state.fleetState = result.fleetState;
  if (result.messages.length > 0) {
    postOpsMessages(result.messages);
    return true;
  }
  persistState();
  return false;
}

function renderOpsInbox(root) {
  if (!root) return;
  const draw = () => {
    renderIocPanel(root, {
      messages: Array.isArray(state.opsMessages) ? state.opsMessages : [],
      currency: profile.currency,
      showHidden: ui.showHiddenOps,
      onHide: (ids, hidden) => {
        state.opsMessages = setHidden(state.opsMessages, ids, hidden);
        persistState();
        updateOpsHeaderBadge();
        draw();
      },
      onToggleHidden: () => {
        ui.showHiddenOps = !ui.showHiddenOps;
        draw();
      },
      onAck: (id) => {
        state.opsMessages = markRead(state.opsMessages, id);
        persistState();
        updateOpsHeaderBadge();
        draw();
        fetch(`${getBridgeBaseUrl()}/api/ioc/ack`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ id })
        }).catch(() => {});
      },
      onMarkRead: (ids) => {
        state.opsMessages = markRead(state.opsMessages, ids);
        persistState();
        updateOpsHeaderBadge();
        fetch(`${getBridgeBaseUrl()}/api/ioc/ack`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ ids })
        }).catch(() => {});
      },
      onDecision: async (messageId, decisionId) => {
        const message = (Array.isArray(state.opsMessages) ? state.opsMessages : []).find((m) => m.id === messageId);
        if (!message) return;
        const outcome = await sampleOutcomeForDecision(message, decisionId);
        const result = resolveOpsDecision(message, decisionId, {
          dateStr: state.simDateStr,
          flight: acars.tracker?.armedFlight || null,
          outcome
        });
        if (!result) return;
        state.opsMessages = state.opsMessages.map((m) => (m.id === messageId ? result.updated : m));
        state.opsMessages = pushMessages(state.opsMessages, [result.followUp]);
        applyDecisionOutcome(result, outcome, result.updated);
        if (!state.pilot.aiDecisions) {
          persistState();
          updateOpsHeaderBadge();
          draw();
          return;
        }
        if (!Array.isArray(state.aiDecisionLog)) state.aiDecisionLog = [];
        state.aiDecisionLog = appendAiDecision(state.aiDecisionLog, {
          ts: new Date().toISOString(),
          kind: 'outcome',
          scenarioId: result.updated.meta?.scenarioId || '',
          question: decisionId,
          p: outcome?.probabilities || null,
          result: outcome?.key || 'fallback'
        });
        persistState();
        updateOpsHeaderBadge();
        draw();
      }
    });
  };
  draw();
}

/** Runtime-only Jev status + calibration helpers (key never leaves the browser/bridge header). */
function aiStatusText() {
  if (!state?.pilot?.aiDecisions) return 'off';
  if (aiStatus.state === 'fallback') return `fallback: ${aiStatus.reason || 'unavailable'}`;
  if (aiStatus.state === 'used') {
    return `used on ${aiStatus.usedOn || 0} event${(aiStatus.usedOn || 0) === 1 ? '' : 's'}${aiStatus.model ? ` · ${aiStatus.model}` : ''}`;
  }
  if (aiStatus.state === 'ready') return `ready${aiStatus.model ? ` · ${aiStatus.model}` : ''}`;
  return state.pilot.jevApiKey ? 'ready' : 'enter a TypeSafe API key';
}

function aiCalibrationRowsHtml() {
  const rows = calibrationTable(state?.aiDecisionLog);
  return rows.map((row) => `
    <tr>
      <td class="mono">${esc(row.label)}</td>
      <td class="mono">${row.total}</td>
      <td class="mono">${row.fired}</td>
      <td class="mono">${row.pct == null ? '—' : `${row.pct}%`}</td>
    </tr>`).join('');
}

/** Merge arm-time answers and fired-event outcomes into the bounded calibration log. */
function syncAiFromPayload(payload) {
  if (!state) return false;
  const jev = payload?.ioc?.jev;
  if (!jev) return false;
  let changed = false;
  const enabled = Boolean(jev.enabled);
  if (!enabled) {
    aiStatus = { ...aiStatus, state: 'off', usedOn: 0 };
  } else if (jev.assisted) {
    aiStatus = { ...aiStatus, state: 'used', usedOn: Number(jev.usedOn) || 0, model: jev.model || null, reason: null };
  } else if (jev.fallbackReason) {
    aiStatus = { ...aiStatus, state: 'fallback', reason: jev.fallbackReason, usedOn: 0, model: jev.model || null };
  } else {
    aiStatus = { ...aiStatus, state: 'ready', reason: null, usedOn: 0, model: jev.model || null };
  }

  let log = Array.isArray(state.aiDecisionLog) ? state.aiDecisionLog : [];
  const known = new Set(log.map((entry) => `${entry.ts}|${entry.scenarioId}|${entry.p}`));
  for (const entry of Array.isArray(jev.log) ? jev.log : []) {
    const key = `${entry.ts}|${entry.scenarioId}|${entry.p}`;
    if (known.has(key)) continue;
    log = appendAiDecision(log, entry);
    known.add(key);
    changed = true;
  }
  for (const event of payload.ioc?.fired || []) {
    if (event?.scenarioId && jev.armKey) {
      const next = markAiDecisionResult(log, { scenarioId: event.scenarioId, armKey: jev.armKey });
      if (next !== log) {
        log = next;
        changed = true;
      }
    }
  }
  if (changed) {
    state.aiDecisionLog = log;
    persistState();
  }
  return changed;
}

/** Flight-duty context for the current pairing, used by crew/FDP scenario advice. */
function activePairingContext() {
  const pairing = roster?.pairings?.find((p) => p.legs?.some((leg) => leg.legId === ui.activeLeg?.legId));
  const first = pairing?.legs?.[0];
  return {
    signOnMin: Number(first?.hubStartMin) || 480,
    sectorCount: Number(pairing?.sectorCount) || 1,
    ruleId: profile.ftl || 'CAD371'
  };
}

/** Conservative remaining-duty estimate for the Jev state (no career/logbook data is sent). */
function pairingRemainingDutyMin(pairingCtx = activePairingContext()) {
  const maxFdp = getMaxFdpMinutes(
    Number(pairingCtx.signOnMin) || 480,
    Number(pairingCtx.sectorCount) || 1,
    pairingCtx.ruleId || profile.ftl || 'CAD371'
  );
  return Math.max(0, Math.round(maxFdp - (Number(ui.opsDelayMin) || 0)));
}

function jevRequestHeaders() {
  const key = (state?.pilot?.jevApiKey || '').trim();
  return key ? { 'X-Jev-Key': key } : {};
}

/** Open defect titles/chapters only (the whitelist in engine/decision-provider.js sends nothing else). */
function activeOpenDefects(reg) {
  const aircraft = (state?.fleetState || []).find((ac) => ac.reg === reg);
  return (aircraft?.defects || [])
    .filter((d) => d && d.status === 'OPEN')
    .slice(0, 10)
    .map((d) => ({ title: d.title, ata: d.ata, ataChapter: d.ata, kind: d.kind }));
}

/** Jev is asked one choice question when a table-backed decision is clicked. */
async function sampleOutcomeForDecision(message, decisionId) {
  const meta = message?.meta || {};
  const tableEntry = getDecisionOutcomes(meta.scenarioId, decisionId);
  if (!tableEntry) return null;
  const rng = seededRng(`${message.id}|${decisionId}|${meta.scenarioId}`);
  let probabilities = null;
  let model = null;
  let aiAssisted = false;
  const hasKey = Boolean((state.pilot.jevApiKey || '').trim());
  if (state.pilot.aiDecisions && hasKey) {
    const pairing = activePairingContext();
    try {
      const resp = await fetch(`${getBridgeBaseUrl()}/api/ioc/decision`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...jevRequestHeaders() },
        body: JSON.stringify({
          aiDecisions: true,
          scenarioId: meta.scenarioId,
          scenarioTitle: message.title,
          decisionId,
          decisionLabel: (meta.decisions || []).find((d) => d.id === decisionId)?.label || decisionId,
          severity: meta.severity || null,
          delayMin: Number(meta.delayMin) || 0,
          remainingDutyMin: pairingRemainingDutyMin(pairing),
          flight: acars.tracker?.armedFlight || null,
          month: Number(String(message.dateStr || acars.tracker?.armedFlight?.dateStr || '').slice(5, 7)) || null,
          sectorMin: Number(acars.tracker?.armedFlight?.scheduledBlockMin) || null,
          aircraftType: acars.tracker?.armedFlight?.aircraftType || null,
          firedScenarios: (acars.tracker?.ioc?.fired || []).map((e) => e.scenarioId).filter(Boolean),
          openDefects: activeOpenDefects(message.reg || acars.tracker?.armedFlight?.aircraftReg)
        })
      });
      const data = await resp.json();
      if (data.ok) {
        probabilities = data.probabilities;
        model = data.model || null;
        aiAssisted = true;
        aiStatus = { ...aiStatus, state: 'ready', reason: null, model: model || aiStatus.model };
      } else {
        aiStatus = { ...aiStatus, state: 'fallback', reason: data.reason || 'unavailable' };
      }
    } catch {
      aiStatus = { ...aiStatus, state: 'fallback', reason: 'unreachable' };
    }
  }
  const key = sampleDecisionOutcome({
    scenarioId: meta.scenarioId,
    decisionId,
    probabilities,
    rng
  });
  return key ? { key, probabilities, model, aiAssisted } : null;
}

/** Apply a saved decision outcome through the same safe paths used by scheduled events. */
function applyDecisionOutcome(resolved, outcome, message) {
  const saved = resolved?.updated?.meta?.outcome;
  if (!saved) return false;
  const effects = saved.effects || {};
  const reg = message?.reg || acars.tracker?.armedFlight?.aircraftReg || '';
  const flight = acars.tracker?.armedFlight || {};
  const dateStr = message?.dateStr || state.simDateStr;
  let changed = false;

  const delay = sumOpsDelayMin(effects);
  if (delay > 0) {
    ui.opsDelayMin = (Number(ui.opsDelayMin) || 0) + delay;
    changed = true;
  }

  if (effects.defectResolved && reg) {
    const aircraft = state.fleetState.find((ac) => ac.reg === reg);
    const spawnedAta = message?.meta?.effects?.defectSpawn?.ataChapter;
    const defect = (aircraft?.defects || []).find((d) => d.status === 'OPEN' && (!spawnedAta || d.ata === spawnedAta))
      || (aircraft?.defects || []).find((d) => d.status === 'OPEN');
    if (aircraft && defect) {
      const fixed = attemptFix(aircraft, defect.id, {
        dateStr,
        rng: seededRng(`${resolved.updated.id}|fix|${outcome?.key || saved.key}`)
      });
      if (fixed?.aircraft) {
        state.fleetState = state.fleetState.map((ac) => (ac.reg === reg ? fixed.aircraft : ac));
        changed = true;
      }
    }
  }

  if (effects.tailSwap && reg && !acars.tracker?.oooi?.offIso) {
    const aircraft = state.fleetState.find((ac) => ac.reg === reg);
    const replacement = findReplacementTail(state.fleetState, reg, {
      station: aircraft?.currentStation || flight.orig,
      dateStr,
      variantPreference: aircraft?.variant
    });
    if (replacement && replacement.reg !== reg) {
      ui.overrideTailReg = replacement.reg;
      postOpsMessages([makeMessage({
        source: 'MX',
        severity: 'ADVISORY',
        title: `AIRCRAFT SWAP — ${reg} → ${replacement.reg}`,
        body: `DECISION OUTCOME REQUIRES A TAIL SWAP. AIRCRAFT SWAPPED TO ${replacement.reg} AT ${replacement.currentStation || flight.orig || 'BASE'}.`,
        reg: replacement.reg,
        dateStr,
        kind: 'aircraft-swap',
        key: `${dateStr}:${ui.activeLeg?.legId || ''}:outcome-swap:${reg}:${replacement.reg}`
      })]);
      changed = true;
    }
  }

  if (changed) persistState();
  return changed;
}

/**
 * Apply the operationally-actionable side of armed/fired ops events to career state: spawn tech
 * defects, perform a pre-departure tail swap, and accumulate the delay record. Effects that are
 * advice-only in phase 1 stay in the IOC message.
 * @returns {boolean} true when fleet state or tail selection changed
 */
function applyOpsPayload(payload) {
  const ioc = payload?.ioc;
  if (!ioc || !state) return false;
  const flight = ioc.flight || {};
  if (flight.profileId && flight.profileId !== profile.id) return false;
  const reg = flight.aircraftReg || ui.activeLeg?.aircraftReg;
  const dateStr = flight.dateStr || state.simDateStr;
  const legId = flight.legId || ui.activeLeg?.legId || '';
  const applied = new Set(Array.isArray(state.appliedOpsEventIds) ? state.appliedOpsEventIds : []);
  const candidates = [];
  const pushEvent = (event) => {
    if (event && event.id && event.scenarioId && !candidates.some((e) => e.id === event.id)) candidates.push(event);
  };
  for (const event of ioc.events || []) if (event.preDeparture && !event.fired) pushEvent(event);
  for (const event of ioc.fired || []) pushEvent(event);
  for (const event of payload?.events || []) pushEvent(event);

  let changed = false;
  let added = false;
  for (const event of candidates) {
    const applyKey = opsEventApplyKey(event, flight);
    if (applied.has(applyKey)) continue;
    const effects = event.rolledEffects || {};
    const delay = sumOpsDelayMin(effects);
    if (delay > 0) ui.opsDelayMin += delay;

    if (effects.defectSpawn && reg) {
      const aircraft = state.fleetState.find((ac) => ac.reg === reg);
      if (aircraft) {
        const spawned = spawnDefect(aircraft, {
          ...effects.defectSpawn,
          dateStr,
          legId
        });
        if (spawned.defect) {
          state.fleetState = state.fleetState.map((ac) => (ac.reg === reg ? spawned.aircraft : ac));
          changed = true;
          // Pre-departure defects flow through Maintenance Control immediately; in-flight ones are
          // handled by the post-flight tech-log review when the PIREP is filed.
          if (event.preDeparture && getEngineeringMode() === 'automatic') {
            const controlled = runMaintenanceControl(spawned.aircraft, { dateStr });
            state.fleetState = state.fleetState.map((ac) => (ac.reg === reg ? controlled.aircraft : ac));
            postOpsMessages(controlled.messages);
          }
        }
      }
    }

    if (effects.tailSwap && event.preDeparture && reg) {
      const aircraft = state.fleetState.find((ac) => ac.reg === reg);
      if (aircraft) {
        const replacement = findReplacementTail(state.fleetState, reg, {
          station: aircraft.currentStation,
          dateStr,
          variantPreference: aircraft.variant
        });
        if (replacement) {
          ui.overrideTailReg = replacement.reg;
          postOpsMessages([makeMessage({
            source: 'MX',
            severity: 'ADVISORY',
            title: `OPS TAIL SWAP — ${reg} → ${replacement.reg}`,
            body: `${event.scenarioId || 'OPERATIONAL EVENT'} REQUIRES A TAIL SWAP. ${reg} REPLACED BY ${replacement.reg} AT ${aircraft.currentStation}.`,
            reg: replacement.reg,
            dateStr,
            kind: 'ops-tail-swap',
            key: `ops-swap:${applyKey}`
          })]);
          changed = true;
        } else {
          postOpsMessages([makeMessage({
            source: 'MX',
            severity: 'CRITICAL',
            title: `OPS TAIL SWAP — NO REPLACEMENT AT ${aircraft.currentStation}`,
            body: `${event.scenarioId || 'OPERATIONAL EVENT'} REQUIRES A TAIL SWAP BUT NO DISPATCHABLE AIRCRAFT IS AT ${aircraft.currentStation}.`,
            reg,
            dateStr,
            kind: 'ops-tail-swap-none',
            key: `ops-swap-none:${applyKey}`
          })]);
        }
      }
    }

    applied.add(applyKey);
    added = true;
  }

  if (added) {
    state.appliedOpsEventIds = [...applied].slice(-200);
    persistState();
  }
  return changed;
}

function getDemandBadgeClass(tier) {
  if (tier === 'PEAK') return 'badge-danger';
  if (tier === 'HIGH') return 'badge-warn';
  if (tier === 'SOFT') return 'badge-neutral';
  return 'badge-jade';
}

function updateAcarsHeaderPill() {
  const pill = document.getElementById('hdr-acars-pill');
  if (!pill) return;
  pill.className = 'status-chip mono';
  if (!acars.bridgeOnline) {
    pill.textContent = 'ACARS: Offline';
    return;
  }
  const phase = acars.tracker?.phase || 'IDLE';
  if (acars.demoActive) {
    pill.classList.add('jade');
    pill.textContent = `ACARS: DEMO · ${phase}`;
    return;
  }
  if (acars.simStatus?.status === 'CONNECTED') {
    pill.classList.add('jade');
    pill.textContent = `ACARS: MSFS · ${phase}`;
    return;
  }
  pill.textContent = 'ACARS: Waiting for MSFS';
}

function updateHeader() {
  const { current } = rankOf(state.careerStats.totalHours);
  document.getElementById('hdr-rank-badge').textContent = `${current.code} · ${current.title}`;
  document.getElementById('hdr-pilot-info').textContent = `${state.pilot.name} (${state.pilot.staffId})`;
  document.getElementById('hdr-hours-chip').textContent = `${state.careerStats.totalHours.toFixed(1)} HRS`;
  document.getElementById('global-sim-date').value = state.simDateStr;
  updateAcarsHeaderPill();
  updateScheduleHeaderPill();
  updateOpsHeaderBadge();

  document.getElementById('brand-mark').textContent = profile.airline.iata;
  document.getElementById('brand-title').textContent = profile.brand.title;
  document.getElementById('brand-sub').textContent = profile.brand.subtitle;
  document.title = `${profile.brand.title} | DispatchX`;

  const profileSel = document.getElementById('global-profile-select');
  profileSel.innerHTML = profileList.map((p) => (
    `<option value="${p.id}" ${p.id === profile.id ? 'selected' : ''}>${p.airline.iata || ''} · ${p.name}</option>`
  )).join('');

  const fleetSel = document.getElementById('global-fleet-select');
  fleetSel.innerHTML = Object.values(profile.fleets).map((f) => (
    `<option value="${f.code}" ${f.code === profile.activeFleet ? 'selected' : ''} ${f.active ? '' : 'disabled'}>${f.name}${f.active ? ' (Active)' : ` (Unlocks @ ${f.unlockRank} ${f.unlockHours}h)`}</option>`
  )).join('');
}

function switchTab(tabName) {
  ui.activeTab = tabName;
  document.querySelectorAll('.nav-tab').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.tab === tabName);
  });
  ['roster', 'dispatch', 'network', 'logbook', 'flights', 'fleet'].forEach((id) => {
    const sec = document.getElementById(`view-${id}`);
    sec.classList.toggle('hidden', id !== tabName);
  });
  // Map shell: switching from the rail always opens the sidebar panel.
  document.body.classList.remove('panel-closed');
  const shell = document.getElementById('app-shell');
  if (shell) shell.dataset.activePanel = tabName;
  const panelTitles = {
    roster: ['My Roster', 'Bid, awards and your sectors'],
    dispatch: ['Dispatch Release', 'Loadsheet, fuel, SimBrief and ACARS'],
    network: ['Network & Open Time', 'Outstations, rotations and market'],
    logbook: ['Logbook & Career', 'Hours, rank, stamps and history'],
    flights: ['Real Flights', 'Search real routes and generate a profile'],
    fleet: ['Fleet & Settings', 'Aircraft, profiles and preferences']
  };
  const panelTitle = document.getElementById('panel-title');
  if (panelTitle && panelTitles[tabName]) panelTitle.textContent = panelTitles[tabName][0];
  const panelSub = document.getElementById('panel-subtitle');
  if (panelSub && panelTitles[tabName]) panelSub.textContent = panelTitles[tabName][1];
  renderCurrentTab();
}

/**
 * Read-only snapshot for ui/map.js (Stage 1 map shell). Codes and telemetry
 * only; the map module never sends any of this to the tile provider.
 */
window.dispatchxMapState = () => {
  const armed = acars.tracker?.armedFlight || null;
  const summary = dispatchReleaseSummary;
  // Alternate named by the destination airport itself, so it can show before
  // the release is built (the release uses this same profile value).
  const destCodeForAltn = armed?.dest || summary?.dest || ui.activeLeg?.dest || '';
  const profileAltnIcao = profile?.airports?.[destCodeForAltn]?.altn || '';
  const dispatchFlight = armed ? {
    legId: armed.legId || summary?.legId || ui.activeLeg?.legId || '',
    orig: armed.orig || summary?.orig || ui.activeLeg?.orig || '',
    dest: armed.dest || summary?.dest || ui.activeLeg?.dest || '',
    origIcao: armed.origIcao || summary?.origIcao || profile?.airports?.[armed.orig || ui.activeLeg?.orig || '']?.icao || '',
    destIcao: armed.destIcao || summary?.destIcao || profile?.airports?.[armed.dest || ui.activeLeg?.dest || '']?.icao || '',
    altnIcao: armed.altnIcao || summary?.altnIcao || profileAltnIcao,
    flightNumber: armed.flightNumber || summary?.flightNumber || ui.activeLeg?.flightNumber || ''
  } : summary ? { ...summary, altnIcao: summary.altnIcao || profileAltnIcao } : (ui.activeLeg ? {
    legId: ui.activeLeg.legId || '',
    orig: ui.activeLeg.orig || '',
    dest: ui.activeLeg.dest || '',
    origIcao: profile?.airports?.[ui.activeLeg.orig || '']?.icao || '',
    destIcao: profile?.airports?.[ui.activeLeg.dest || '']?.icao || '',
    altnIcao: profileAltnIcao,
    flightNumber: ui.activeLeg.flightNumber || ''
  } : null);
  const rosterLegs = [];
  let nextLegId = null;
  for (const pairing of roster?.pairings || []) {
    for (const leg of pairing.legs || []) {
      const completed = state.completedLegIds.includes(leg.legId);
      if (!completed && !nextLegId) nextLegId = leg.legId;
      rosterLegs.push({
        pairingId: pairing.id,
        legId: leg.legId,
        order: rosterLegs.length + 1,
        orig: leg.orig || '',
        dest: leg.dest || '',
        flightNumber: leg.flightNumber || '',
        dateStr: leg.dateStr || '',
        direction: leg.direction || '',
        completed
      });
    }
  }
  return {
    profileId: profile?.id || null,
    hub: profile?.hub || null,
    airports: profile?.airports || {},
    activeLeg: ui.activeLeg ? { legId: ui.activeLeg.legId || '', orig: ui.activeLeg.orig || '', dest: ui.activeLeg.dest || '', flightNumber: ui.activeLeg.flightNumber || '' } : null,
    armedFlight: armed ? {
      legId: armed.legId || '',
      orig: armed.orig || '',
      dest: armed.dest || '',
      origIcao: armed.origIcao || '',
      destIcao: armed.destIcao || '',
      altnIcao: armed.altnIcao || '',
      flightNumber: armed.flightNumber || ''
    } : null,
    dispatchFlight,
    dispatchRelease: summary ? { ...summary } : null,
    rosterLegs,
    nextLegId,
    phase: acars.tracker?.phase || 'IDLE',
    telemetry: acars.tracker?.telemetry ? { ...acars.tracker.telemetry } : null,
    simBrief: ui.pulledSimBrief ? {
      orig: ui.pulledSimBrief.orig || '',
      dest: ui.pulledSimBrief.dest || '',
      altn: ui.pulledSimBrief.altn || '',
      waypoints: Array.isArray(ui.pulledSimBrief.waypoints) ? ui.pulledSimBrief.waypoints : []
    } : null
  };
};

/** Map click on a roster leg: select its pairing in the Roster panel. Never arms/dispatches/logs anything. */
window.dispatchxSelectPairing = (pairingId) => {
  if (!pairingId) return;
  ui.selectedPairingId = pairingId;
  switchTab('roster');
};

function renderCurrentTab() {
  updateHeader();
  if (ui.activeTab === 'roster') renderRosterTab();
  else if (ui.activeTab === 'dispatch') renderDispatchTab();
  else if (ui.activeTab === 'network') renderNetworkTab();
  else if (ui.activeTab === 'logbook') renderLogbookTab();
  else if (ui.activeTab === 'flights') renderFlightsView();
  else if (ui.activeTab === 'fleet') renderFleetTab();
}

// ==================== TAB 1: MY ROSTER ====================
function renderRosterTab() {
  const root = document.getElementById('view-roster');
  const outstations = getOutstations(profile).sort((a, b) => a.iata.localeCompare(b.iata));
  const selectedPairing = roster.pairings.find((p) => p.id === ui.selectedPairingId) || roster.pairings[0];

  const regionChipsHtml = regionKeys().map((reg) => {
    const active = state.bids.regions.includes(reg);
    return `<button type="button" class="chip-toggle ${active ? 'active' : ''}" data-bid-region="${reg}">${regionLabel(reg)}</button>`;
  }).join('');

  const pinnedChipsHtml = state.bids.pinnedDestinations.map((iata) => (
    `<span class="badge badge-jade">${iata} <button type="button" data-unpin="${iata}" style="border:none;background:transparent;color:inherit;cursor:pointer;font-weight:700;">×</button></span>`
  )).join('') || '<span class="muted">None pinned (network-wide rotation)</span>';

  const stripHtml = roster.pairings.map((p) => {
    const isSel = selectedPairing && p.id === selectedPairing.id;
    const allDone = p.legs.length > 0 && p.legs.every((l) => state.completedLegIds.includes(l.legId));
    const destList = p.legs.length > 0
      ? [...new Set(p.legs.map((l) => l.dest).filter((d) => d !== profile.hub))].join(' / ')
      : `${profile.hub} Rest`;
    return `
      <button type="button" class="pairing-tile ${isSel ? 'selected' : ''} ${p.type === 'RDO' ? 'rdo' : ''}" data-select-pairing="${p.id}">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;">
          <span class="mono" style="font-size:12px;font-weight:700;">${p.startDate.slice(5)}</span>
          <span class="badge ${p.type === 'RDO' ? 'badge-neutral' : allDone ? 'badge-success' : 'badge-jade'}">${allDone ? 'LOGGED' : p.type}</span>
        </div>
        <div style="font-weight:700;margin-top:6px;font-size:14px;">${destList}</div>
        <div class="muted mono" style="margin-top:2px;">${p.sectorCount} sec · ${fmtMins(p.totalBlockMin)}</div>
      </button>
    `;
  }).join('');

  let detailHtml = '';
  if (selectedPairing) {
    const dayCards = selectedPairing.days.map((d) => {
      const fdpPct = Math.min(100, Math.round((d.fdpMinutes / d.maxFdpMinutes) * 100));
      return `
        <div style="padding:10px 12px;border:1px solid var(--border);border-radius:8px;background:var(--surface-alt);">
          <div style="display:flex;flex-wrap:wrap;justify-content:space-between;gap:8px;align-items:center;">
            <strong>${d.label} (${d.dateStr})</strong>
            <span class="badge ${d.ftlLegal ? 'badge-success' : 'badge-danger'}">${d.ftlLegal ? getFtlRuleset(profile.ftl).legalLabel : 'FTL EXCEEDED'}</span>
          </div>
          <div class="muted mono" style="margin-top:4px;">Sign-On ${d.signOnLocal}L · Off-Duty ${d.offDutyLocal}L · FDP ${fmtMins(d.fdpMinutes)} / Max ${fmtMins(d.maxFdpMinutes)} · Block ${fmtMins(d.blockMinutes)}</div>
          ${d.fdpMinutes > 0 ? `<div class="muted" style="margin-top:2px;">FDP = 45m report + ${fmtMins(d.blockMinutes)} flying + ${fmtMins(d.fdpMinutes - d.blockMinutes - 45)} on the ground. Each time is local to its airport.</div>` : ''}
          <div class="progress-track" style="margin-top:6px;">
            <div class="progress-fill ${fdpPct > 85 ? 'warn' : ''}" style="width:${fdpPct}%;"></div>
          </div>
        </div>
      `;
    }).join('');

    const hotelHtml = selectedPairing.hotelInfo ? `
      <div class="status-chip" style="width:100%;justify-content:space-between;padding:8px 12px;margin:10px 0;">
        <span>Overnight Layover: <strong>${selectedPairing.hotelInfo.city} (${selectedPairing.hotelInfo.airport})</strong> · ${selectedPairing.hotelInfo.hotelArea}</span>
        <span class="badge badge-gold">Rest ${selectedPairing.hotelInfo.restHours}h</span>
      </div>
    ` : '';

    const legsHtml = selectedPairing.legs.length === 0
      ? `<div class="muted" style="padding:12px 0;">Scheduled Rest Day Off at ${getHubAirport(profile).city} base (${getHubAirport(profile).icao}). No flight duties assigned.</div>`
      : selectedPairing.legs.map((leg) => {
          const rot = findRotationById(leg.rotationId, leg.dateStr) || profile.rotations[0];
          const srcBadge = formatScheduleSourceBadge(leg.scheduleSource);
          const demand = estimateSectorDemand({
            profile,
            rotation: rot,
            direction: leg.direction,
            dateStr: leg.dateStr,
            depLocal: leg.stdLocal,
            aircraftVariant: leg.aircraftVariant
          });
          const isLogged = state.completedLegIds.includes(leg.legId);
          return `
            <div class="leg-card">
              <div>
                <div style="display:flex;flex-wrap:wrap;align-items:center;gap:8px;">
                  <span class="mono" style="font-size:15px;font-weight:700;">${leg.flightNumber}</span>
                  <span style="font-weight:700;">${leg.orig} → ${leg.dest}</span>
                  <span class="badge badge-neutral mono">${leg.aircraftReg} (${leg.aircraftVariant})</span>
                  <span class="badge ${srcBadge.cls} mono">${srcBadge.label}</span>
                  ${leg.liveGate && !leg.live ? `<span class="badge badge-neutral mono">Gate ${esc(leg.liveGate)}</span>` : ''}
                  ${liveStatusBadge(leg.liveStatus)}
                  <span class="badge ${getDemandBadgeClass(demand.demandTier)}">${demand.loadFactorPct}% LF · ${demand.demandTier}</span>
                  ${isLogged ? '<span class="badge badge-success">LOGGED</span>' : ''}
                </div>
                <div class="muted mono" style="margin-top:4px;">
                  ${leg.dateStr} · STD ${leg.stdLocal} ${leg.orig} time → STA ${leg.staLocal} ${leg.dest} time (${fmtMins(leg.blockMin)}) · Est. Market ${fmtMoney(demand.estEconomyFare)} · ${demand.totalPax}/${demand.seatsTotal} Pax
                </div>
                ${liveInfoText(leg) ? `<div class="mono" style="margin-top:4px;font-size:12px;">${esc(liveInfoText(leg))}</div>` : ''}
              </div>
              <div style="display:flex;gap:8px;">
                <button type="button" class="btn btn-primary btn-sm" data-open-dispatch-leg="${leg.legId}">Open Dispatch Release →</button>
              </div>
            </div>
          `;
        }).join('');

    detailHtml = `
      <div class="card">
        <div class="card-header">
          <div>
            <h3 class="card-title">Pairing ${selectedPairing.id}</h3>
            <div class="muted">${selectedPairing.bidReason}</div>
          </div>
          <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
            <span class="badge ${formatScheduleSourceBadge(selectedPairing.scheduleSource).cls} mono">${formatScheduleSourceBadge(selectedPairing.scheduleSource).label}</span>
            <span class="badge badge-jade mono">${selectedPairing.sectorCount} Sectors · ${fmtMins(selectedPairing.totalBlockMin)} Block</span>
          </div>
        </div>
        <div style="display:grid;gap:8px;margin-bottom:12px;">${dayCards}</div>
        ${hotelHtml}
        <div>${legsHtml}</div>
      </div>
    `;
  }

  root.innerHTML = `
    <div class="roster-split">
      <aside class="card">
        <div class="card-header">
          <div>
            <h2 class="card-title">PBS Crew Bidding</h2>
            <div class="muted">Preferential Bid Award: ${roster.summary.bidSatisfactionPct}%</div>
          </div>
          <button id="toggle-bid-mobile" type="button" class="btn btn-sm mobile-only">${ui.bidPanelExpandedMobile ? 'Hide' : 'Edit Bids'}</button>
        </div>

        <div id="bid-controls-body" class="bid-controls-grid ${ui.bidPanelExpandedMobile ? '' : 'bid-panel-collapsed'}">
          <div class="grid-2" style="gap:8px;">
            <div>
              <label for="bid-length" class="field-label">Roster Period</label>
              <select id="bid-length" class="select">
                <option value="7" ${state.rosterLengthDays === 7 ? 'selected' : ''}>7 Days</option>
                <option value="14" ${state.rosterLengthDays === 14 ? 'selected' : ''}>14 Days</option>
              </select>
            </div>
            <div>
              <label for="bid-duty-style" class="field-label">Duty Pattern</label>
              <select id="bid-duty-style" class="select">
                <option value="balanced" ${state.bids.dutyStyle === 'balanced' ? 'selected' : ''}>Balanced Mix</option>
                <option value="turns_only" ${state.bids.dutyStyle === 'turns_only' ? 'selected' : ''}>${profile.hub} Turns Only</option>
                <option value="layovers_preferred" ${state.bids.dutyStyle === 'layovers_preferred' ? 'selected' : ''}>Layovers Preferred</option>
                <option value="high_sector" ${state.bids.dutyStyle === 'high_sector' ? 'selected' : ''}>High-Sector Double Turns</option>
              </select>
            </div>
          </div>

          <div class="grid-2" style="gap:8px;">
            <div>
              <label for="bid-length-pref" class="field-label">Sector Length</label>
              <select id="bid-length-pref" class="select">
                <option value="any" ${state.bids.lengthPref === 'any' ? 'selected' : ''}>Any Distance</option>
                <option value="short" ${state.bids.lengthPref === 'short' ? 'selected' : ''}>Short (&le; 2h)</option>
                <option value="medium" ${state.bids.lengthPref === 'medium' ? 'selected' : ''}>Medium (2–3.2h)</option>
                <option value="long" ${state.bids.lengthPref === 'long' ? 'selected' : ''}>Regional Trunk (&gt; 3.2h)</option>
              </select>
            </div>
            <div>
              <label for="bid-time-pref" class="field-label">Departure Wave</label>
              <select id="bid-time-pref" class="select">
                <option value="any" ${state.bids.timeOfDay === 'any' ? 'selected' : ''}>Any Wave</option>
                <option value="morning" ${state.bids.timeOfDay === 'morning' ? 'selected' : ''}>Morning Bank</option>
                <option value="afternoon" ${state.bids.timeOfDay === 'afternoon' ? 'selected' : ''}>Afternoon Bank</option>
                <option value="evening" ${state.bids.timeOfDay === 'evening' ? 'selected' : ''}>Evening Bank</option>
              </select>
            </div>
          </div>

          <div>
            <span class="field-label">Target Regions</span>
            <div class="chip-group">${regionChipsHtml}</div>
          </div>

          <div>
            <label for="bid-pin-dest" class="field-label">Pinned Destinations (max 3)</label>
            <div style="display:flex;gap:6px;margin-bottom:6px;">
              <select id="bid-pin-dest" class="select">
                <option value="">+ Pin an outstation...</option>
                ${outstations.map((a) => `<option value="${a.iata}">${a.iata} — ${a.city} (${regionLabel(a.region)})</option>`).join('')}
              </select>
            </div>
            <div class="chip-group">${pinnedChipsHtml}</div>
          </div>

          <button id="award-roster-btn" type="button" class="btn btn-primary">Award New Roster</button>
        </div>
      </aside>

      <div>
        <div class="status-chip" style="width:100%;justify-content:space-between;padding:8px 12px;margin-bottom:12px;">
          <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
            <span>Schedule Source:</span>
            <span class="badge ${formatScheduleSourceBadge(roster.scheduleSummary?.primarySource).cls} mono">${formatScheduleSourceBadge(roster.scheduleSummary?.primarySource).label}</span>
            <span class="muted mono">${state.simDateStr} · ${state.rosterLengthDays}d window</span>
          </div>
          <button id="sync-live-schedule-btn" type="button" class="btn btn-sm">${liveSchedule.status === 'syncing' ? 'Syncing...' : 'Sync Real Schedule'}</button>
        </div>

        <div class="grid-4" style="margin-bottom:14px;">
          <div class="kpi-card">
            <div class="kpi-label">Rostered Block</div>
            <div class="kpi-val mono">${roster.summary.totalBlockHours} hrs</div>
          </div>
          <div class="kpi-card">
            <div class="kpi-label">Assigned Sectors</div>
            <div class="kpi-val mono">${roster.summary.totalSectors}</div>
          </div>
          <div class="kpi-card">
            <div class="kpi-label">Duty / RDO Split</div>
            <div class="kpi-val mono">${roster.summary.workingDays}d / ${roster.summary.rdoDays}d</div>
          </div>
          <div class="kpi-card">
            <div class="kpi-label">PBS Award Match</div>
            <div class="kpi-val mono" style="color:var(--jade-text);">${roster.summary.bidSatisfactionPct}%</div>
          </div>
        </div>

        <div class="roster-strip">${stripHtml}</div>
        ${detailHtml}
      </div>
    </div>
  `;

  document.getElementById('toggle-bid-mobile')?.addEventListener('click', () => {
    ui.bidPanelExpandedMobile = !ui.bidPanelExpandedMobile;
    renderRosterTab();
  });

  root.querySelectorAll('[data-bid-region]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const reg = btn.dataset.bidRegion;
      const set = new Set(state.bids.regions);
      if (set.has(reg) && set.size > 1) set.delete(reg);
      else set.add(reg);
      state.bids.regions = Array.from(set);
      persistState();
      renderRosterTab();
    });
  });

  document.getElementById('bid-pin-dest')?.addEventListener('change', (e) => {
    const val = e.target.value;
    if (!val) return;
    if (!state.bids.pinnedDestinations.includes(val) && state.bids.pinnedDestinations.length < 3) {
      state.bids.pinnedDestinations = [...state.bids.pinnedDestinations, val];
      persistState();
      renderRosterTab();
    } else if (state.bids.pinnedDestinations.length >= 3) {
      showToast('Max 3 pinned destinations allowed.');
    }
  });

  root.querySelectorAll('[data-unpin]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const target = btn.dataset.unpin;
      state.bids.pinnedDestinations = state.bids.pinnedDestinations.filter((d) => d !== target);
      persistState();
      renderRosterTab();
    });
  });

  document.getElementById('sync-live-schedule-btn')?.addEventListener('click', () => {
    syncLiveSchedules({ forceRefresh: true, silent: false });
  });
  document.getElementById('bid-length')?.addEventListener('change', (e) => {
    state.rosterLengthDays = Number(e.target.value);
    persistState();
    syncLiveSchedules({ silent: true });
  });
  document.getElementById('bid-duty-style')?.addEventListener('change', (e) => {
    state.bids.dutyStyle = e.target.value;
    persistState();
  });
  document.getElementById('bid-length-pref')?.addEventListener('change', (e) => {
    state.bids.lengthPref = e.target.value;
    persistState();
  });
  document.getElementById('bid-time-pref')?.addEventListener('change', (e) => {
    state.bids.timeOfDay = e.target.value;
    persistState();
  });

  document.getElementById('award-roster-btn')?.addEventListener('click', () => {
    state.rosterSeed = (state.rosterSeed || 1) + 1;
    state.rosterCutoff = null;
    persistState();
    roster = buildRoster();
    ui.selectedPairingId = roster.pairings.find((p) => p.legs.length > 0)?.id || roster.pairings[0]?.id;
    setActiveLeg(findFirstPendingLeg());
    showToast(`New ${state.rosterLengthDays}-day ${getActiveFleet(profile).name} roster awarded (${roster.summary.totalSectors} sectors).`);
    renderRosterTab();
  });

  root.querySelectorAll('[data-select-pairing]').forEach((btn) => {
    btn.addEventListener('click', () => {
      ui.selectedPairingId = btn.dataset.selectPairing;
      renderRosterTab();
    });
  });

  root.querySelectorAll('[data-open-dispatch-leg]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const legId = btn.dataset.openDispatchLeg;
      for (const p of roster.pairings) {
        const found = p.legs.find((l) => l.legId === legId);
        if (found) {
          setActiveLeg(found);
          switchTab('dispatch');
          return;
        }
      }
    });
  });
}

// ==================== TAB 2: DISPATCH RELEASE ====================
let currentDispatchRelease = null;

async function postToBridge(apiPath, body) {
  const resp = await fetch(`${getBridgeBaseUrl()}${apiPath}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body || {})
  });
  const data = await resp.json().catch(() => ({}));
  if (!resp.ok) throw new Error(data.error || `Bridge returned ${resp.status}`);
  handleAcarsPayload(data);
  return data;
}

function renderFuelRelease(release) {
  const rel = release || currentDispatchRelease;
  if (!rel) return;
  renderCargoDoors(document.getElementById('cargo-doors-panel'));
  renderNotamScene(document.getElementById('notam-scene-panel'));
  renderGroundEvents(document.getElementById('ground-events-panel'));
  renderFuelReleasePanel(document.getElementById('fuel-release-panel'), {
    release: rel,
    fuelRelease: acars.fuelRelease,
    pilot: state.pilot,
    bridgeOnline: acars.bridgeOnline,
    simConnected: acars.simStatus?.status === 'CONNECTED',
    maintenanceBlocked: Boolean(rel.maintenance && !['SERVICEABLE', 'RELEASED'].includes(rel.maintenance.status)),
    showToast,
    post: postToBridge,
    savePilotSettings: (patch) => {
      Object.assign(state.pilot, patch);
      persistState();
    }
  });
}

/** On/off control for showing NOTAMs in the sim (on unless switched off, remembered here); hidden while the bridge does not offer it. */
function renderNotamScene(root) {
  if (!root) return;
  const scene = acars.notamScene;
  const key = JSON.stringify([scene, acars.bridgeOnline]);
  if (root.dataset.key === key) return;
  root.dataset.key = key;
  root.hidden = !scene;
  if (!scene) return;
  root.innerHTML = renderNotamSceneControl(scene, { bridgeOnline: acars.bridgeOnline });
  root.querySelector('#notam-scene-enabled').addEventListener('change', (e) => {
    state.pilot.notamScene = e.target.checked;
    persistState('NOTAM closures in sim toggle');
    postToBridge('/api/notam-scene', { enabled: e.target.checked, notams: ui.pulledSimBrief?.notams }).catch((err) => showToast(err.message));
  });
}

/** Random ground events: on unless switched off (remembered here), status, and a test button. */
function renderGroundEvents(root) {
  if (!root) return;
  const events = acars.groundEvents;
  const connected = acars.simStatus?.status === 'CONNECTED';
  const key = JSON.stringify([events, acars.bridgeOnline, connected, state.pilot.iocEvents]);
  if (root.dataset.key === key) return;
  const chosen = root.querySelector('#ground-event-kind')?.value;
  root.dataset.key = key;
  root.hidden = !events;
  if (!events) return;
  root.innerHTML = renderGroundEventsControl(events, { bridgeOnline: acars.bridgeOnline, connected, frequency: normalizeIocEventFrequency(state.pilot.iocEvents), chosen });
  const send = (body) => postToBridge('/api/ground-events', { ...body, notams: ui.pulledSimBrief?.notams }).catch((err) => showToast(err.message));
  root.querySelector('#ground-events-enabled').addEventListener('change', (e) => {
    state.pilot.groundEvents = e.target.checked;
    persistState('Random ground events toggle');
    send({ enabled: e.target.checked });
  });
  root.querySelector('#btn-ground-event-test')?.addEventListener('click', () => send({ trigger: root.querySelector('#ground-event-kind').value }));
  root.querySelector('#btn-ground-event-clear')?.addEventListener('click', () => send({ clear: true }));
}

function renderCargoDoors(root) {
  if (!root) return;
  const auto = state.pilot.autoCloseCargoDoors !== false;
  const message = acars.doors?.message || '';
  const key = `${auto}|${acars.bridgeOnline}|${message}`;
  if (root.dataset.key === key) return;
  root.dataset.key = key;
  root.innerHTML = `
    <label style="display:flex;gap:8px;align-items:center;">
      <input id="doors-auto" type="checkbox" ${auto ? 'checked' : ''} />
      Close Fenix cargo doors when GSX boarding completes
    </label>
    <button id="doors-close" type="button" class="btn btn-sm" style="margin-top:8px;" ${acars.bridgeOnline ? '' : 'disabled'}>Close Cargo Doors Now</button>
    <div class="muted" style="font-size:12px;margin-top:6px;">${esc(message)}</div>`;
  const send = (body) => postToBridge('/api/gsx/doors', body).catch((err) => showToast(err.message));
  root.querySelector('#doors-auto').addEventListener('change', (e) => {
    state.pilot.autoCloseCargoDoors = e.target.checked;
    persistState();
    send({ auto: e.target.checked });
  });
  root.querySelector('#doors-close').addEventListener('click', () => send({ close: true }));
}

/** Noise rules for this flight, with the runways of the pulled OFP when it is for the same airports. */
function noiseBriefingFor(rel, sb = null) {
  const depMs = Date.parse(`${rel.utcDateStr}T${rel.stdUtc.slice(0, 2)}:${rel.stdUtc.slice(-2)}:00Z`);
  const sameFlight = sb && sb.orig === rel.origIcao && sb.dest === rel.destIcao;
  const planned = sameFlight && Array.isArray(sb.notams) ? sb.notams.filter((a) => a.role !== 'Alternate') : [];
  return noiseBriefing({
    origIcao: rel.origIcao,
    destIcao: rel.destIcao,
    depMs,
    arrMs: depMs + rel.blockMin * 60000,
    aircraftType: rel.fleetSpec?.simbriefDefaultType || 'A21N',
    runways: Object.fromEntries(planned.map((a) => [a.icao, a.plannedRunway]))
  });
}

function renderAcarsPanelContent(release) {
  const panel = document.getElementById('acars-live-panel');
  if (!panel) return;
  const rel = release || currentDispatchRelease;
  if (!rel) return;

  const tr = acars.tracker || {};
  const tel = tr.telemetry;
  const oooi = tr.oooi || {};
  const armed = tr.armedFlight;
  const isArmedForThis = Boolean(armed && armed.flightNumber === rel.flightNumber && armed.orig === rel.orig && armed.dest === rel.dest && tr.phase !== 'IDLE' && tr.phase !== 'ON_BLOCKS');

  let statusBadge = '<span class="badge badge-neutral">Bridge Offline — Run start-cathay-acars.bat on Windows</span>';
  if (acars.bridgeOnline) {
    if (acars.demoActive) statusBadge = '<span class="badge badge-gold">Simulated ACARS Demo Active</span>';
    else if (acars.simStatus?.status === 'CONNECTED') statusBadge = `<span class="badge badge-success">MSFS 2024 Connected (${acars.simStatus.simName || 'SimConnect'})</span>`;
    else statusBadge = '<span class="badge badge-warn">Waiting for MSFS 2024 Flight</span>';
  }

  const mxBlocked = Boolean(rel.maintenance && !['SERVICEABLE', 'RELEASED'].includes(rel.maintenance.status));
  const prog = tel?.progressPct ?? 0;
  const distText = tel?.distToDestNm != null ? `${tel.distToDestNm} NM` : `${rel.distanceNm} NM`;
  const phaseLabel = tel?.paused ? `${tr.phase || 'IDLE'} (PAUSED)` : (tr.phase || 'IDLE');

  panel.innerHTML = `
    <div class="card-header" style="margin-bottom:10px;padding-bottom:10px;">
      <div style="display:flex;flex-wrap:wrap;align-items:center;gap:8px;">
        <h3 class="card-title">MSFS 2024 Real-Time ACARS</h3>
        ${statusBadge}
        ${armed ? `<span class="badge badge-jade mono">Armed: ${armed.flightNumber} (${armed.orig}→${armed.dest})</span>` : ''}
      </div>
      <div style="display:flex;flex-wrap:wrap;align-items:center;gap:8px;">
        <label style="display:inline-flex;align-items:center;gap:5px;font-size:12px;cursor:pointer;">
          <input id="acars-auto-pirep-toggle" type="checkbox" ${state.pilot.autoFileAcarsPirep !== false ? 'checked' : ''} />
          <span>Auto-Log PIREP</span>
        </label>
        ${isArmedForThis
          ? `<button id="btn-acars-disarm" type="button" class="btn btn-sm" ${!acars.bridgeOnline ? 'disabled' : ''}>Disarm ACARS</button>`
          : `<button id="btn-acars-arm" type="button" class="btn btn-primary btn-sm" ${!acars.bridgeOnline || mxBlocked ? 'disabled' : ''} ${mxBlocked ? 'title="Aircraft is not released by maintenance"' : ''}>Arm ACARS for ${rel.flightNumber}</button>`}
        ${acars.demoActive
          ? `<button id="btn-acars-demo-stop" type="button" class="btn btn-sm btn-danger">Stop Demo</button>`
          : `<button id="btn-acars-demo-start" type="button" class="btn btn-sm" ${!acars.bridgeOnline ? 'disabled' : ''}>Run 30s Demo Flight</button>`}
      </div>
    </div>

    <div class="acars-telemetry-grid mono" style="margin-bottom:10px;">
      <div class="acars-cell"><div class="acars-cell-label">Phase</div><div class="acars-cell-val">${phaseLabel}</div></div>
      <div class="acars-cell"><div class="acars-cell-label">Altitude</div><div class="acars-cell-val">${tel ? `${tel.altFt.toLocaleString()} ft` : '—'}</div></div>
      <div class="acars-cell"><div class="acars-cell-label">Ground Speed</div><div class="acars-cell-val">${tel ? `${tel.gsKt} kt` : '—'}</div></div>
      <div class="acars-cell"><div class="acars-cell-label">Vert Speed</div><div class="acars-cell-val">${tel ? `${tel.vsFpm} fpm` : '—'}</div></div>
      <div class="acars-cell"><div class="acars-cell-label">Sim Fuel</div><div class="acars-cell-val">${tel ? `${tel.fuelWeightKg.toLocaleString()} kg` : '—'}</div></div>
      <div class="acars-cell"><div class="acars-cell-label">Dist To ${rel.dest}</div><div class="acars-cell-val">${distText}</div></div>
    </div>

    <div class="progress-track" style="height:6px;margin-bottom:10px;">
      <div class="progress-fill" style="width:${prog}%;"></div>
    </div>

    <div class="oooi-grid mono">
      <div class="acars-cell"><div class="acars-cell-label">OUT (Push/Taxi)</div><div class="acars-cell-val">${formatUtcShort(oooi.outIso)}</div></div>
      <div class="acars-cell"><div class="acars-cell-label">OFF (Airborne)</div><div class="acars-cell-val">${formatUtcShort(oooi.offIso)}</div></div>
      <div class="acars-cell"><div class="acars-cell-label">ON (Touchdown)</div><div class="acars-cell-val">${formatUtcShort(oooi.onIso)}${tr.landingRateFpm != null ? ` · ${tr.landingRateFpm} fpm` : ''}</div></div>
      <div class="acars-cell"><div class="acars-cell-label">IN (Engines Off)</div><div class="acars-cell-val">${formatUtcShort(oooi.inIso)}</div></div>
    </div>
    ${tr.fdm && tr.fdm.events.length > 0 ? `<div class="mono muted" style="font-size:11px;margin-top:6px;">FLIGHT DATA ${tr.fdm.provisional ? '(LIVE)' : ''}: ${tr.fdm.events.map((e) => esc(`${e.label} ${e.status === 'VALID' ? e.level : e.status}`)).join(' · ')}</div>` : ''}
    ${isArmedForThis && !acars.demoActive ? renderNoiseStatus(tr.noise, noiseBriefingFor(rel).map((b) => b.stage)) : ''}
  `;

  for (const box of panel.querySelectorAll('[data-noise-excused]')) {
    box.addEventListener('change', async () => {
      try {
        const resp = await fetch(`${getBridgeBaseUrl()}/api/acars/noise-excused`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ [box.dataset.noiseExcused]: box.checked })
        });
        if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
        acars.tracker = (await resp.json()).tracker;
        renderAcarsPanelContent(rel);
      } catch {
        box.checked = !box.checked;
        showToast('The bridge did not answer, so the noise mark was not saved.');
      }
    });
  }

  document.getElementById('acars-auto-pirep-toggle')?.addEventListener('change', (e) => {
    state.pilot.autoFileAcarsPirep = e.target.checked;
    persistState();
  });

  document.getElementById('btn-acars-arm')?.addEventListener('click', async () => {
    const pairingCtx = activePairingContext();
    const stdHour = Number(String(rel.stdLocal || '12:00').slice(0, 2));
    try {
      const resp = await fetch(`${getBridgeBaseUrl()}/api/acars/arm`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...jevRequestHeaders() },
        body: JSON.stringify({
          profileId: profile.id,
          legId: ui.activeLeg?.legId || rel.releaseId,
          flightNumber: rel.flightNumber,
          orig: rel.orig,
          origIcao: rel.origIcao,
          dest: rel.dest,
          destIcao: rel.destIcao,
          scheduledBlockMin: rel.blockMin,
          aircraftReg: rel.aircraft.reg,
          variantCode: rel.variant.code,
          paxCount: rel.demand.totalPax,
          freightKg: rel.weights.freightKg,
          loadFactorPct: rel.demand.loadFactorPct,
          dateStr: rel.dateStr,
          tankerFuelKg: Number(rel.fuel.tankerFuelKg) || 0,
          tankerSavingUsd: Number(rel.tankerSavingUsd) || 0,
          iocFrequency: normalizeIocEventFrequency(state.pilot.iocEvents),
          applyFuelLeak: Boolean(state.pilot.applyFuelLeak),
          allowUnknownOps: Boolean(state.pilot.allowUnknownOps),
          aiDecisions: Boolean(state.pilot.aiDecisions),
          trafficAwareOps: state.pilot.trafficAwareOps !== false,
          weatherAwareOps: state.pilot.weatherAwareOps !== false,
          notams: ui.pulledSimBrief?.notams,
          openDefects: activeOpenDefects(rel.aircraft.reg),
          remainingDutyMin: pairingRemainingDutyMin(pairingCtx),
          aircraftType: rel.fleetSpec?.simbriefDefaultType || 'A21N',
          altnIcao: rel.altnIcao,
          depGate: rel.origGate,
          dayNight: stdHour < 6 || stdHour >= 19 ? 'NIGHT' : 'DAY',
          ftl: pairingCtx
        })
      });
      if (!resp.ok) throw new Error('Arm failed');
      const data = await resp.json();
      syncAiFromPayload(data);
      acars.tracker = data.tracker;
      updateAcarsHeaderPill();
      renderAcarsPanelContent(rel);
      showToast(`ACARS armed for ${rel.flightNumber} (${rel.orig} → ${rel.dest}).`);
    } catch {
      showToast('Unable to reach local ACARS bridge.');
    }
  });

  document.getElementById('btn-acars-disarm')?.addEventListener('click', async () => {
    try {
      const resp = await fetch(`${getBridgeBaseUrl()}/api/acars/disarm`, { method: 'POST' });
      const data = await resp.json();
      acars.tracker = data.tracker;
      acars.demoActive = data.demoActive;
      updateAcarsHeaderPill();
      renderAcarsPanelContent(rel);
      showToast('ACARS disarmed.');
    } catch {}
  });

  document.getElementById('btn-acars-demo-start')?.addEventListener('click', async () => {
    const pairingCtx = activePairingContext();
    const stdHour = Number(String(rel.stdLocal || '12:00').slice(0, 2));
    try {
      const resp = await fetch(`${getBridgeBaseUrl()}/api/acars/demo/start`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...jevRequestHeaders() },
        body: JSON.stringify({
          tickMs: 800,
          aiDecisions: Boolean(state.pilot.aiDecisions),
          flightContext: {
            profileId: profile.id,
            legId: ui.activeLeg?.legId || rel.releaseId,
            flightNumber: rel.flightNumber,
            orig: rel.orig,
            origIcao: rel.origIcao,
            dest: rel.dest,
            destIcao: rel.destIcao,
            scheduledBlockMin: rel.blockMin,
            aircraftReg: rel.aircraft.reg,
            variantCode: rel.variant.code,
            paxCount: rel.demand.totalPax,
            freightKg: rel.weights.freightKg,
            loadFactorPct: rel.demand.loadFactorPct,
            dateStr: rel.dateStr,
            tankerFuelKg: Number(rel.fuel.tankerFuelKg) || 0,
            tankerSavingUsd: Number(rel.tankerSavingUsd) || 0,
            altnIcao: rel.altnIcao,
            depGate: rel.origGate,
            aircraftType: rel.fleetSpec?.simbriefDefaultType || 'A21N',
            dayNight: stdHour < 6 || stdHour >= 19 ? 'NIGHT' : 'DAY',
            openDefects: activeOpenDefects(rel.aircraft.reg),
            remainingDutyMin: pairingRemainingDutyMin(pairingCtx),
            ftl: pairingCtx
          },
          iocFrequency: normalizeIocEventFrequency(state.pilot.iocEvents),
          allowUnknownOps: Boolean(state.pilot.allowUnknownOps)
        })
      });
      const data = await resp.json();
      syncAiFromPayload(data);
      acars.tracker = data.tracker;
      acars.demoActive = data.demoActive;
      updateAcarsHeaderPill();
      renderAcarsPanelContent(rel);
      showToast(`Started simulated MSFS flight for ${rel.flightNumber}...`);
    } catch {
      showToast('Start local ACARS bridge to run simulated flight.');
    }
  });

  document.getElementById('btn-acars-demo-stop')?.addEventListener('click', async () => {
    try {
      const resp = await fetch(`${getBridgeBaseUrl()}/api/acars/demo/stop`, { method: 'POST' });
      const data = await resp.json();
      acars.demoActive = data.demoActive;
      updateAcarsHeaderPill();
      renderAcarsPanelContent(rel);
    } catch {}
  });
}

function renderDispatchTab() {
  const root = document.getElementById('view-dispatch');
  if (!ui.activeLeg || !ui.activeRotation) {
    root.innerHTML = `<div class="card">No active sector selected. Choose a sector from My Roster or Network &amp; Open Time.</div>`;
    return;
  }

  const effectiveDate = ui.dispatchDateOverride || ui.activeLeg.dateStr;
  const autoMode = getEngineeringMode() === 'automatic';
  // Use the live fleet entry (tech log, hours) and fall back to the profile's static airframe
  const plannedTailReg = ui.overrideTailReg || ui.activeLeg.aircraftReg;
  let activeTail = state.fleetState.find((ac) => ac.reg === plannedTailReg) || getAircraftByReg(profile, plannedTailReg);
  let mxEval = evaluateAircraft(activeTail, effectiveDate);
  let noServiceable = false;

  // Automatic engineering: never ask the pilot to hunt for a tail. Swap to a dispatchable aircraft at
  // the same station, or make it clear that none exists.
  if (autoMode && !mxEval.dispatchable) {
    const replacement = findReplacementTail(state.fleetState, activeTail.reg, {
      station: activeTail.currentStation,
      dateStr: effectiveDate,
      variantPreference: activeTail.variant
    });
    if (replacement && replacement.reg !== activeTail.reg) {
      const fromReg = activeTail.reg;
      const fromStatus = mxEval.status;
      activeTail = replacement;
      ui.overrideTailReg = replacement.reg;
      mxEval = evaluateAircraft(activeTail, effectiveDate);
      postOpsMessages([makeMessage({
        source: 'MX',
        severity: 'ADVISORY',
        title: `AIRCRAFT SWAP — ${fromReg} → ${activeTail.reg}`,
        body: `PLANNED TAIL ${fromReg} IS ${fromStatus.replace(/_/g, ' ')}. AIRCRAFT SWAPPED TO ${activeTail.reg} AT ${activeTail.currentStation}.`,
        reg: activeTail.reg,
        dateStr: effectiveDate,
        kind: 'aircraft-swap',
        key: `${effectiveDate}:${ui.activeLeg.legId || ui.activeLeg.flightNumber || ''}:swap:${fromReg}:${activeTail.reg}`
      })]);
    } else {
      noServiceable = true;
    }
  }

  const legForCalc = {
    ...ui.activeLeg,
    dateStr: effectiveDate,
    arrDateStr: effectiveDate === ui.activeLeg.dateStr ? (ui.activeLeg.arrDateStr || effectiveDate) : effectiveDate,
    aircraftReg: activeTail.reg,
    aircraftVariant: activeTail.variant
  };

  const demand = estimateSectorDemand({
    profile,
    rotation: ui.activeRotation,
    direction: legForCalc.direction,
    dateStr: effectiveDate,
    depLocal: legForCalc.stdLocal,
    aircraftVariant: activeTail.variant,
    rerollSalt: ui.rerollSalt
  });

  mxEval = evaluateAircraft(activeTail, effectiveDate);
  const baseRelease = buildDispatchRelease({
    profile,
    leg: legForCalc,
    aircraft: activeTail,
    demand,
    extraFuelKg: ui.extraFuelKg,
    pilotProfile: state.pilot,
    useLegacyKti: state.pilot.useLegacyKti,
    maintenance: mxEval
  });
  let release = baseRelease;
  let tankerEval = null;
  const tankerMode = ['auto', 'advise', 'off'].includes(state.pilot.tankerMode) ? state.pilot.tankerMode : 'auto';
  const isOutboundWithReturn = (legForCalc.direction || 'outbound') === 'outbound'
    && Boolean(ui.activeRotation?.inFlt) && Number(ui.activeRotation?.inBlockMin) > 0;

  if (tankerMode !== 'off' && isOutboundWithReturn) {
    const origAp = profile.airports[legForCalc.orig];
    const destAp = profile.airports[legForCalc.dest];
    const origPrice = getFuelPrice(origAp?.icao, { profile });
    const destPrice = getFuelPrice(destAp?.icao, { profile });
    if (origPrice && destPrice) {
      const inBlock = Number(ui.activeRotation.inBlockMin) || baseRelease.blockMin;
      const nextSectorFuelNeedKg = Math.max(0, Math.round((
        baseRelease.fuel.tripFuelKg * Math.max(0.5, inBlock / Math.max(1, baseRelease.blockMin))
        + baseRelease.fuel.contingencyFuelKg
      ) / 50) * 50);
      tankerEval = evaluateTankering({
        origPriceUsdPerKg: origPrice.usdPerKg,
        destPriceUsdPerKg: destPrice.usdPerKg,
        flightHours: baseRelease.airMin / 60,
        nextSectorFuelNeedKg,
        maxExtraKg: 20000,
        tankCapacityKg: Math.max(0, baseRelease.fuel.maxFuelKg - baseRelease.fuel.blockFuelKg),
        mtowHeadroomKg: Math.max(0, baseRelease.variant.mtowKg - baseRelease.weights.towKg),
        mlwHeadroomKg: Math.max(0, baseRelease.weights.mlwKg - baseRelease.weights.lwKg)
      });
      const advised = tankerMode === 'advise' && ui.tankerApplyReleaseId === baseRelease.releaseId;
      const applyTanker = tankerEval.recommended && (tankerMode === 'auto' || advised);
      if (applyTanker && tankerEval.extraFuelKg > 0) {
        release = buildDispatchRelease({
          profile,
          leg: legForCalc,
          aircraft: activeTail,
          demand,
          extraFuelKg: ui.extraFuelKg,
          tankerFuelKg: tankerEval.extraFuelKg,
          pilotProfile: state.pilot,
          useLegacyKti: state.pilot.useLegacyKti,
          maintenance: mxEval
        });
      }
      release.tankerSavingUsd = applyTanker ? tankerEval.netSavingUsd : 0;
      release.tankerApplied = applyTanker;
    }
  }
  currentDispatchRelease = release;
  dispatchReleaseSummary = {
    legId: legForCalc.legId || '',
    orig: release.orig || '',
    dest: release.dest || '',
    origIcao: release.origIcao || '',
    destIcao: release.destIcao || '',
    altnIcao: release.altnIcao || '',
    flightNumber: release.flightNumber || ''
  };

  // Deterministic pre-departure IOC traffic. Keys include the release id so re-renders never duplicate.
  const preDepartureMessages = [];
  if (tankerEval && tankerEval.recommended) {
    const symbol = profile.currency.symbol || '';
    const localSaving = Math.round(tankerEval.netSavingUsd * (Number(profile.currency.perUsd) || 1));
    const origIcao = profile.airports[legForCalc.orig]?.icao || release.origIcao;
    const destIcao = profile.airports[legForCalc.dest]?.icao || release.destIcao;
    preDepartureMessages.push(makeMessage({
      source: 'IOC',
      severity: release.tankerApplied ? 'INFO' : 'ADVISORY',
      title: `TANKERING — ${release.orig} → ${release.dest}`,
      body: `${origIcao} FUEL PRICE VS ${destIcao}: TANKER ${tankerEval.extraFuelKg} KG (NOT MORE THAN THE RETURN SECTOR NEEDS). NET SAVING ${symbol}${localSaving.toLocaleString('en-US')} (${tankerEval.netSavingUsd.toFixed(2)} USD). ${release.tankerApplied ? 'APPLIED TO THE RELEASE.' : 'ADVICE ONLY — PRESS APPLY ON THE DISPATCH RELEASE TO INCLUDE IT.'}`,
      reg: activeTail.reg,
      flight: release.flightNumber,
      dateStr: effectiveDate,
      kind: 'tankering',
      key: releaseMessageKey(release.releaseId, 'tankering'),
      actions: release.tankerApplied ? [] : [{ id: 'apply-tanker', label: 'Apply', type: 'APPLY_TANKER' }]
    }));
  }
  if (release.maintenance?.restrictions?.length) {
    preDepartureMessages.push(makeMessage({
      source: 'IOC',
      severity: 'ADVISORY',
      title: `DEFERRED DEFECT RESTRICTIONS — ${release.flightNumber}`,
      body: `THE FOLLOWING MEL RESTRICTIONS APPLY TO THIS SECTOR: ${release.maintenance.restrictions.join('; ')}.`,
      reg: activeTail.reg,
      flight: release.flightNumber,
      dateStr: effectiveDate,
      kind: 'mx-restrictions',
      key: releaseMessageKey(release.releaseId, 'mx-restrictions')
    }));
  }
  if (isFuelPriceDataStale(FUEL_PRICES.asOf, effectiveDate, FUEL_PRICES.staleDays || 90)) {
    preDepartureMessages.push(makeMessage({
      source: 'IOC',
      severity: 'WARNING',
      title: 'FUEL PRICE INDEX STALE',
      body: `THE FUEL PRICE INDEX IS DATED ${FUEL_PRICES.asOf}; TANKERING ADVICE USES A DATED INDEX, NOT LIVE PRICES.`,
      reg: activeTail.reg,
      flight: release.flightNumber,
      dateStr: effectiveDate,
      kind: 'fuel-price-stale',
      key: releaseMessageKey(release.releaseId, 'fuel-price-stale')
    }));
  }
  if (FUEL_PRICES.stub) {
    preDepartureMessages.push(stubFuelPriceMessage({ reg: activeTail.reg, dateStr: effectiveDate, asOf: FUEL_PRICES.asOf }));
  }
  if (noServiceable) {
    preDepartureMessages.push(makeMessage({
      source: 'MX',
      severity: 'CRITICAL',
      title: `NO SERVICEABLE AIRCRAFT AT ${activeTail.currentStation}`,
      body: `${activeTail.reg} IS ${mxEval.status.replace(/_/g, ' ')} AND NO DISPATCHABLE REPLACEMENT IS AT ${activeTail.currentStation}. ARM ACARS AND FUEL RELEASE ARE BLOCKED.`,
      reg: activeTail.reg,
      flight: release.flightNumber,
      dateStr: effectiveDate,
      kind: 'no-replacement',
      key: releaseMessageKey(release.releaseId, 'no-replacement')
    }));
  }
  postOpsMessages(preDepartureMessages);

  const simbriefUrl = buildSimBriefUrl(release, state.pilot);
  const w = release.weights;
  const f = release.fuel;
  const isCompleted = state.completedLegIds.includes(ui.activeLeg.legId);

  const tailOptionsHtml = state.fleetState.map((ac) => {
    const v = getVariantSpec(profile, ac.variant);
    const mxTag = { AOG: ' · AOG', ACTION_REQUIRED: ' · DEFECT', RELEASE_REQUIRED: ' · DEFERRED', RELEASED: ' · MEL' }[evaluateAircraft(ac, effectiveDate).status] || '';
    return `<option value="${ac.reg}" ${ac.reg === activeTail.reg ? 'selected' : ''}>${ac.reg} · ${ac.variant} (${v.seats} seats) · ${ac.currentStation}${mxTag}</option>`;
  }).join('');

  const sb = ui.pulledSimBrief;
  const pulledSbHtml = sb ? `
    <div style="margin-top:12px;padding:10px 12px;border-radius:8px;border:1px solid var(--border);background:var(--surface-alt);font-size:12px;">
      <div style="display:flex;flex-wrap:wrap;justify-content:space-between;gap:8px;margin-bottom:4px;">
        <strong>SimBrief OFP Loaded: <span class="mono">${sb.callsign || release.callsign} (${sb.orig} → ${sb.dest})</span></strong>
        <span class="mono">${sb.cruiseFl} · CI ${sb.costIndex} · Wind ${sb.avgWind || 'N/A'} · Block Fuel ${sb.blockFuelKg ? `${sb.blockFuelKg.toLocaleString()} kg` : 'N/A'}</span>
      </div>
      <div class="mono muted" style="word-break:break-word;">RTE: ${sb.route || 'N/A'}</div>
      ${sb.origMetar ? `<div class="mono muted" style="margin-top:3px;">ORIG METAR: ${sb.origMetar}</div>` : ''}
      ${sb.destMetar ? `<div class="mono muted">DEST METAR: ${sb.destMetar}</div>` : ''}
    </div>
  ` : '';

  const tankerAdviceHtml = tankerEval && tankerEval.recommended && tankerMode === 'advise' && !release.tankerApplied ? `
    <div class="card" style="margin-bottom:16px;border-left:4px solid var(--gold);">
      <div style="display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:10px;">
        <div>
          <strong>Tankering advice (IOC)</strong>
          <div class="muted mono" style="font-size:12px;">
            Carry ${tankerEval.extraFuelKg.toLocaleString('en-US')} kg for the return sector · net saving
            ${profile.currency.symbol}${Math.round(tankerEval.netSavingUsd * (Number(profile.currency.perUsd) || 1)).toLocaleString('en-US')}
            · limits: ${(tankerEval.reasons || []).filter((r) => /limit|binds/i.test(r)).map(esc).join(' · ') || 'none binding'}
          </div>
        </div>
        <button id="btn-apply-tanker" type="button" class="btn btn-primary btn-sm">Apply Tankering (${tankerEval.extraFuelKg.toLocaleString('en-US')} kg)</button>
      </div>
    </div>` : '';

  root.innerHTML = `
    <div class="card" style="margin-bottom:16px;">
      <div style="display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:14px;">
        <div>
          <div style="display:flex;flex-wrap:wrap;align-items:center;gap:8px;">
            <span class="badge badge-jade mono">${release.releaseId}</span>
            <span class="badge badge-neutral mono">${release.callsign}</span>
            <span class="badge ${formatScheduleSourceBadge(release.scheduleSource).cls} mono">${formatScheduleSourceBadge(release.scheduleSource).label}</span>
            ${liveStatusBadge(release.liveStatus)}
            <span class="badge ${getDemandBadgeClass(demand.demandTier)}">${demand.demandTier} DEMAND</span>
            ${isCompleted ? '<span class="badge badge-success">SECTOR LOGGED</span>' : ''}
          </div>
          <h2 style="margin:6px 0 2px;font-size:20px;">
            ${release.flightNumber} · ${release.origName} (${release.orig}/${release.origIcao}) → ${release.destName} (${release.dest}/${release.destIcao})
          </h2>
          <div class="muted mono">
            Gate ${esc(release.origGate)}${release.origGateReal ? '' : ' (est)'} → Gate ${esc(release.destGate)}${release.destGateReal ? '' : ' (est)'} · ALTN ${release.altnIcao} · STD ${release.stdUtc}Z (${release.stdLocal}L) · STA ${release.staUtc}Z (${release.staLocal}L) · ${release.distanceNm} NM · ${release.cruise.display} · CI ${release.costIndex}
          </div>
          ${liveInfoText(release) ? `<div class="mono" style="margin-top:4px;font-size:12px;">Live at last sync: ${esc(liveInfoText(release))}</div>` : ''}
        </div>

        <div style="display:flex;flex-wrap:wrap;gap:8px;">
          <a id="btn-simbrief-launch" href="${simbriefUrl}" target="_blank" rel="noopener noreferrer" class="btn btn-primary">Dispatch on SimBrief ↗</a>
          <button id="btn-pull-simbrief" type="button" class="btn">Pull Latest SimBrief OFP</button>
          <button id="btn-copy-mcdu" type="button" class="btn">Copy MCDU Brief</button>
          <button id="btn-open-pirep" type="button" class="btn">${isCompleted ? 'Re-Log Flight' : 'Complete &amp; Log Flight'}</button>
        </div>
      </div>
      ${pulledSbHtml}
    </div>
    ${renderNotamBriefing(sb, { orig: release.origIcao, dest: release.destIcao })}
    ${renderNoiseBriefing(noiseBriefingFor(release, sb))}
    <div id="notam-scene-panel" class="card" style="margin-bottom:16px;" hidden></div>
    <div id="ground-events-panel" class="card" style="margin-bottom:16px;" hidden></div>

    ${noServiceable ? `<div class="card" style="margin-bottom:16px;border-left:4px solid var(--danger);"><span class="badge badge-danger">NO SERVICEABLE AIRCRAFT AT ${esc(activeTail.currentStation)}</span> <span class="muted">Maintenance Control could not find a dispatchable replacement. ACARS arming and fuel release are blocked.</span></div>` : ''}
    <div id="ops-inbox-panel" class="card" style="margin-bottom:16px;"></div>
    ${tankerAdviceHtml}
    <div id="maintenance-panel" class="card" style="margin-bottom:16px;"></div>
    <div id="acars-live-panel" class="card" style="margin-bottom:16px;"></div>
    <div id="fuel-release-panel" class="card" style="margin-bottom:16px;"></div>
    <div id="cargo-doors-panel" class="card" style="margin-bottom:16px;"></div>

    <div class="grid-2">
      <div class="card">
        <div class="card-header">
          <div>
            <h3 class="card-title">Pricing &amp; Seasonal Demand Model</h3>
            <div class="muted">Estimated market yield &amp; revenue-managed passenger load</div>
          </div>
          <div style="display:flex;gap:6px;align-items:center;">
            <input id="dispatch-date-override" type="date" value="${effectiveDate}" class="input mono" style="width:auto;padding:5px 8px;font-size:12px;" title="Override date to test seasonal pricing & load shifts" />
            <button id="btn-resim-market" type="button" class="btn btn-sm">Re-Simulate Market</button>
          </div>
        </div>

        <div class="grid-3" style="gap:10px;margin-bottom:14px;">
          <div class="kpi-card">
            <div class="kpi-label">Est. Economy Fare</div>
            <div class="kpi-val mono">${fmtMoney(demand.estEconomyFare)}</div>
            <div class="muted mono">Ref ${fmtMoney(demand.refEconomyFare)} (${demand.fareIndex}×)</div>
          </div>
          <div class="kpi-card">
            <div class="kpi-label">Est. Business Fare</div>
            <div class="kpi-val mono">${fmtMoney(demand.estBusinessFare)}</div>
            <div class="muted mono">Ref ${fmtMoney(demand.refBusinessFare)}</div>
          </div>
          <div class="kpi-card">
            <div class="kpi-label">Total Load Factor</div>
            <div class="kpi-val mono">${demand.loadFactorPct}%</div>
            <div class="muted mono">${demand.totalPax} / ${demand.seatsTotal} Pax</div>
          </div>
        </div>

        <div style="margin-bottom:12px;">
          <div style="display:flex;justify-content:space-between;font-size:12px;margin-bottom:4px;">
            <span><strong>Business Class (J)</strong> · ${demand.paxJ} / ${demand.seatsJ}</span>
            <span class="mono">${demand.lfJPct}%</span>
          </div>
          <div class="progress-track">
            <div class="progress-fill gold" style="width:${demand.lfJPct}%;"></div>
          </div>
        </div>

        <div style="margin-bottom:14px;">
          <div style="display:flex;justify-content:space-between;font-size:12px;margin-bottom:4px;">
            <span><strong>Economy Class (Y)</strong> · ${demand.paxY} / ${demand.seatsY}</span>
            <span class="mono">${demand.lfYPct}%</span>
          </div>
          <div class="progress-track">
            <div class="progress-fill" style="width:${demand.lfYPct}%;"></div>
          </div>
        </div>

        <div class="status-chip mono" style="width:100%;justify-content:space-between;margin-bottom:12px;">
          <span>Inventory Pressure: ${demand.fareBuckets}</span>
          <span>Bags: ${demand.checkedBagsCount} pcs (${demand.avgBagKg} kg avg)</span>
        </div>

        <div>
          <span class="field-label">Active Market Drivers</span>
          <div style="display:flex;flex-wrap:wrap;gap:6px;">
            ${demand.drivers.map((drv) => `<span class="badge badge-neutral">${drv}</span>`).join('')}
          </div>
        </div>
      </div>

      <div class="card">
        <div class="card-header">
          <div>
            <h3 class="card-title">Loadsheet &amp; Fuel Planner</h3>
            <div class="muted">Tail &amp; configuration selector + structural protection</div>
          </div>
          <div style="min-width:210px;">
            <select id="dispatch-tail-select" class="select" style="font-size:12px;padding:6px 8px;">${tailOptionsHtml}</select>
          </div>
        </div>

        ${w.payloadRestricted ? `<div class="badge badge-warn" style="margin-bottom:10px;width:100%;padding:6px 10px;">${w.restrictionReason}</div>` : ''}

        <div class="grid-2" style="gap:14px;">
          <div>
            <table class="data-table">
              <thead><tr><th>Mass Item</th><th style="text-align:right;">Weight (kg)</th></tr></thead>
              <tbody class="mono">
                <tr><td>OEW (${release.variant.code})</td><td style="text-align:right;">${w.oewKg.toLocaleString()}</td></tr>
                <tr><td>Passengers (${demand.totalPax} × ${profile.paxMassKg || 84})</td><td style="text-align:right;">${w.paxWeightKg.toLocaleString()}</td></tr>
                <tr><td>Checked Baggage</td><td style="text-align:right;">${w.baggageKg.toLocaleString()}</td></tr>
                <tr><td>Belly Freight (${demand.cargoCommodity.split('&')[0].trim()})</td><td style="text-align:right;">${w.freightKg.toLocaleString()}</td></tr>
                <tr><td><strong>Est. ZFW / MZFW</strong></td><td style="text-align:right;"><strong>${w.zfwKg.toLocaleString()}</strong> / ${w.mzfwKg.toLocaleString()}</td></tr>
                <tr><td><strong>Est. TOW / MTOW</strong></td><td style="text-align:right;"><strong>${w.towKg.toLocaleString()}</strong> / ${w.mtowKg.toLocaleString()}</td></tr>
                <tr><td><strong>Est. LW / MLW</strong></td><td style="text-align:right;"><strong>${w.lwKg.toLocaleString()}</strong> / ${w.mlwKg.toLocaleString()}</td></tr>
                <tr><td>ZFW CG / Stab Trim</td><td style="text-align:right;">${w.zfwMacPct}% MAC / ${w.stabTrim}</td></tr>
              </tbody>
            </table>
          </div>

          <div>
            <table class="data-table">
              <thead><tr><th>Fuel Component</th><th style="text-align:right;">Mass (kg)</th></tr></thead>
              <tbody class="mono">
                <tr><td>Trip Fuel (${release.airMin}m air)</td><td style="text-align:right;">${f.tripFuelKg.toLocaleString()}</td></tr>
                <tr><td>Contingency (5%)</td><td style="text-align:right;">${f.contingencyFuelKg.toLocaleString()}</td></tr>
                <tr><td>Alternate (${release.altnIcao})</td><td style="text-align:right;">${f.alternateFuelKg.toLocaleString()}</td></tr>
                <tr><td>Final Reserve (30m)</td><td style="text-align:right;">${f.finalReserveKg.toLocaleString()}</td></tr>
                <tr><td>Captain Extra Fuel</td><td style="text-align:right;">${f.extraFuelKg.toLocaleString()}</td></tr>
                ${f.tankerFuelKg ? `<tr><td><strong>Tankering (IOC)</strong></td><td style="text-align:right;"><strong>${f.tankerFuelKg.toLocaleString()}</strong></td></tr>` : ''}
                <tr><td>Taxi Fuel (${release.taxiOutMin}m)</td><td style="text-align:right;">${f.taxiFuelKg.toLocaleString()}</td></tr>
                <tr><td><strong>Total Block Fuel</strong></td><td style="text-align:right;"><strong style="color:var(--jade-text);">${f.blockFuelKg.toLocaleString()}</strong></td></tr>
                <tr><td>Tank Capacity</td><td style="text-align:right;">${f.maxFuelKg.toLocaleString()}</td></tr>
              </tbody>
            </table>

            <div style="margin-top:12px;padding:10px;border:1px solid var(--border);border-radius:8px;background:var(--surface-alt);">
              <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px;">
                <span class="field-label" style="margin:0;">Captain Extra Fuel (kg)</span>
                <span class="mono" style="font-weight:700;">+${ui.extraFuelKg} kg</span>
              </div>
              <div style="display:flex;gap:6px;flex-wrap:wrap;">
                <button type="button" class="btn btn-sm" data-extra-fuel="0">0</button>
                <button type="button" class="btn btn-sm" data-extra-fuel="300">+300</button>
                <button type="button" class="btn btn-sm" data-extra-fuel="600">+600</button>
                <button type="button" class="btn btn-sm" data-extra-fuel="1000">+1000</button>
                <button type="button" class="btn btn-sm" data-extra-fuel="1500">+1500</button>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  `;

  document.getElementById('dispatch-date-override')?.addEventListener('change', (e) => {
    if (e.target.value) {
      ui.dispatchDateOverride = e.target.value;
      renderDispatchTab();
    }
  });

  document.getElementById('btn-resim-market')?.addEventListener('click', () => {
    ui.rerollSalt += 1;
    renderDispatchTab();
  });

  document.getElementById('dispatch-tail-select')?.addEventListener('change', (e) => {
    ui.overrideTailReg = e.target.value;
    renderDispatchTab();
  });

  document.getElementById('btn-apply-tanker')?.addEventListener('click', () => {
    ui.tankerApplyReleaseId = release.releaseId;
    renderDispatchTab();
  });

  root.querySelectorAll('[data-extra-fuel]').forEach((btn) => {
    btn.addEventListener('click', () => {
      ui.extraFuelKg = Number(btn.dataset.extraFuel);
      renderDispatchTab();
    });
  });

  document.getElementById('btn-copy-mcdu')?.addEventListener('click', async () => {
    const txt = formatMcduBriefing(release);
    try {
      await navigator.clipboard.writeText(txt);
      showToast('MCDU / Dispatch summary copied to clipboard.');
    } catch {
      showToast('Clipboard blocked — view brief in SimBrief remarks.');
    }
  });

  document.getElementById('btn-pull-simbrief')?.addEventListener('click', async () => {
    const uname = (state.pilot.simbriefUsername || '').trim();
    const uid = (state.pilot.simbriefPilotId || '').trim();
    if (!uname && !uid) {
      showToast('Set your SimBrief Username or Pilot ID in Fleet & Settings first.');
      return;
    }
    const qs = new URLSearchParams();
    if (uname) qs.set('username', uname);
    else qs.set('userid', uid);
    try {
      const resp = await fetch(`${getBridgeBaseUrl()}/api/simbrief?${qs.toString()}`);
      const data = await resp.json();
      if (!resp.ok || data.error) throw new Error(data.error || 'SimBrief pull failed');
      ui.pulledSimBrief = data;
      showToast(`Pulled SimBrief OFP for ${data.callsign || release.callsign} (${data.orig} → ${data.dest}).`);
      renderDispatchTab();
    } catch (err) {
      showToast(acars.bridgeOnline ? `SimBrief pull error: ${err.message}` : 'Run local bridge (start-cathay-acars.bat) to pull SimBrief OFPs.');
    }
  });

  document.getElementById('btn-open-pirep')?.addEventListener('click', () => {
    openPirepModal(release);
  });

  renderOpsInbox(document.getElementById('ops-inbox-panel'));
  renderMaintenance(activeTail, mxEval, release.dateStr, noServiceable);
  renderAcarsPanelContent(release);
  renderFuelRelease(release);
}

function updateTail(reg, fn) {
  state.fleetState = state.fleetState.map((ac) => (ac.reg === reg ? fn(ac) : ac));
  persistState();
  renderDispatchTab();
}

function renderMaintenance(aircraft, evaluation, dateStr, noReplacement = false) {
  const mode = getEngineeringMode();
  const run = (fn) => {
    try {
      fn();
    } catch (err) {
      showToast(err.message);
    }
  };
  renderMaintenancePanel(document.getElementById('maintenance-panel'), {
    aircraft,
    evaluation,
    mode,
    noReplacement,
    messages: Array.isArray(state.opsMessages) ? state.opsMessages : [],
    restrictionsFor: (d) => getDefectDefinition(d.code)?.effects?.restrictions || [],
    onFix: (defectId) => run(() => {
      const result = attemptFix(aircraft, defectId, { dateStr });
      updateTail(aircraft.reg, () => result.aircraft);
      showToast(result.message);
    }),
    onDefer: (defectId) => run(() => {
      const result = deferDefect(aircraft, defectId, dateStr);
      updateTail(aircraft.reg, () => result.aircraft);
      showToast('Defect deferred under MEL. Review the restrictions, then sign the maintenance release.');
    }),
    onSign: () => run(() => {
      const result = signMaintenanceRelease(aircraft, { signedBy: 'Line Maintenance (B1)', dateStr });
      updateTail(aircraft.reg, () => result.aircraft);
      showToast('Maintenance release signed.');
    })
  });
}

// Appended to PIREP toasts when the post-flight tech log review raised something
function techLogToastSuffix() {
  const raised = state.logbook[0]?.defectsRaised || [];
  if (raised.length === 0) return '';
  return ` · Tech log: ${raised.map((d) => `${d.repeat ? 'REPEAT ' : ''}${d.title}`).join('; ')}`;
}

// ==================== TAB 3: NETWORK & OPEN TIME ====================
function getFilteredRotations() {
  const f = ui.networkFilters;
  const query = f.search.trim().toLowerCase();
  return getActiveCatalogForDate(state.simDateStr).filter((rot) => {
    const ap = profile.airports[rot.dest];
    if (!ap) return false;
    if (f.region !== 'ALL' && ap.region !== f.region) return false;
    if (f.market !== 'ALL' && rot.marketType !== f.market) return false;
    if (f.duration === 'short' && rot.outBlockMin > 120) return false;
    if (f.duration === 'medium' && (rot.outBlockMin <= 120 || rot.outBlockMin > 190)) return false;
    if (f.duration === 'long' && rot.outBlockMin <= 190) return false;
    if (query) {
      const hay = `${rot.dest} ${ap.icao} ${ap.city} ${ap.country} ${flightNo(rot.outFlt)} ${flightNo(rot.inFlt)}`.toLowerCase();
      if (!hay.includes(query)) return false;
    }
    return true;
  });
}

function renderNetworkTableRows() {
  const tbody = document.getElementById('network-table-body');
  const countEl = document.getElementById('network-count-badge');
  if (!tbody) return;
  const filtered = getFilteredRotations();
  if (countEl) countEl.textContent = `${filtered.length} Rotations Shown`;

  tbody.innerHTML = filtered.map((rot) => {
    const ap = profile.airports[rot.dest];
    const variantCode = rot.preferVariant || Object.keys(getActiveFleet(profile).variants)[0];
    const variantSpec = getVariantSpec(profile, variantCode, rot.fleet);
    const srcBadge = formatScheduleSourceBadge(rot.scheduleSource);
    const gateNote = rot.outGate ? ` · Gate ${esc(rot.outGate)}` : '';
    const liveNote = rot.liveStatus && rot.liveStatus !== 'Scheduled' ? ` · ${esc(rot.liveStatus)}` : '';
    const demand = estimateSectorDemand({
      profile,
      rotation: rot,
      direction: 'outbound',
      dateStr: state.simDateStr,
      depLocal: rot.depHubLocal,
      aircraftVariant: variantCode
    });
    return `
      <tr>
        <td>
          <strong>${ap.city} (${rot.dest})</strong>
          <div class="muted mono">${ap.icao} · ${regionLabel(ap.region)}</div>
        </td>
        <td class="mono">
          ${flightNo(rot.outFlt)} / ${flightNo(rot.inFlt)}
          <span class="badge ${srcBadge.cls}" style="margin-left:4px;">${srcBadge.label}</span>
          <div class="muted">${rot.depHubLocal}L · ${rot.patternType.toUpperCase()}${gateNote}${liveNote}</div>
        </td>
        <td class="mono">${fmtMins(rot.outBlockMin)}<div class="muted">${variantCode} (${variantSpec.seats})</div></td>
        <td class="mono">${fmtMoney(demand.estEconomyFare)}<div class="muted">${demand.fareIndex}× baseline</div></td>
        <td><span class="badge ${getDemandBadgeClass(demand.demandTier)} mono">${demand.loadFactorPct}% · ${demand.demandTier}</span></td>
        <td style="text-align:right;white-space:nowrap;">
          <button type="button" class="btn btn-sm" data-preview-rot="${rot.id}">Preview Dispatch</button>
          <button type="button" class="btn btn-primary btn-sm" data-pickup-rot="${rot.id}">Pick Up Open Time</button>
        </td>
      </tr>
    `;
  }).join('') || '<tr><td colspan="6" class="muted">No rotations match these filters.</td></tr>';

  tbody.querySelectorAll('[data-preview-rot]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const rot = findRotationById(btn.dataset.previewRot, state.simDateStr);
      if (!rot) return;
      const adhoc = createAdHocPairing({ profile, rotation: rot, dateStr: state.simDateStr, isLayover: false, fleetState: state.fleetState });
      setActiveLeg(adhoc.legs[0]);
      switchTab('dispatch');
    });
  });

  tbody.querySelectorAll('[data-pickup-rot]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const rot = findRotationById(btn.dataset.pickupRot, state.simDateStr);
      if (!rot) return;
      const isLayover = rot.patternType === 'layover';
      const adhoc = createAdHocPairing({
        profile,
        rotation: rot,
        dateStr: state.simDateStr,
        isLayover,
        fleetState: state.fleetState,
        seed: Date.now() % 997
      });
      roster = {
        ...roster,
        pairings: [adhoc, ...roster.pairings]
      };
      ui.selectedPairingId = adhoc.id;
      setActiveLeg(adhoc.legs[0]);
      showToast(`Added ${adhoc.id} to top of your active roster.`);
      switchTab('roster');
    });
  });
}

function renderNetworkTab() {
  const root = document.getElementById('view-network');
  const f = ui.networkFilters;
  const catalog = getActiveCatalogForDate(state.simDateStr);
  const catalogBadge = formatScheduleSourceBadge(catalog[0]?.scheduleSource);

  root.innerHTML = `
    <div class="card" style="margin-bottom:16px;">
      <div class="card-header">
        <div>
          <h2 class="card-title">${getActiveFleet(profile).name} Route Network &amp; Open Time Board</h2>
          <div class="muted">${getOutstations(profile).length} outstations &amp; ${catalog.length} rotations · Live pricing &amp; load simulation for ${state.simDateStr}</div>
        </div>
        <div style="display:flex;flex-wrap:wrap;align-items:center;gap:8px;">
          <span class="badge ${catalogBadge.cls} mono">${catalogBadge.label}</span>
          <span id="network-count-badge" class="badge badge-jade mono">${catalog.length} Rotations Shown</span>
          <button id="net-sync-schedule-btn" type="button" class="btn btn-sm">${liveSchedule.status === 'syncing' ? 'Syncing...' : 'Sync Live Upcoming'}</button>
        </div>
      </div>

      <div class="grid-4" style="gap:10px;">
        <div>
          <label for="net-search" class="field-label">Search City / IATA / Flight</label>
          <input id="net-search" type="search" value="${f.search}" placeholder="e.g. ${profile.rotations[0].dest}, ${getOutstations(profile)[0]?.city || ''}, ${flightNo(profile.rotations[0].outFlt)}" class="input" />
        </div>
        <div>
          <label for="net-region" class="field-label">Region</label>
          <select id="net-region" class="select">
            <option value="ALL" ${f.region === 'ALL' ? 'selected' : ''}>All Regions</option>
            ${regionKeys().map((r) => `<option value="${r}" ${f.region === r ? 'selected' : ''}>${regionLabel(r)}</option>`).join('')}
          </select>
        </div>
        <div>
          <label for="net-market" class="field-label">Market Profile</label>
          <select id="net-market" class="select">
            <option value="ALL" ${f.market === 'ALL' ? 'selected' : ''}>All Markets</option>
            <option value="trunk_business" ${f.market === 'trunk_business' ? 'selected' : ''}>Trunk Business</option>
            <option value="regional_mixed" ${f.market === 'regional_mixed' ? 'selected' : ''}>Regional Mixed</option>
            <option value="leisure_resort" ${f.market === 'leisure_resort' ? 'selected' : ''}>Leisure &amp; Resort</option>
            <option value="secondary_mainland" ${f.market === 'secondary_mainland' ? 'selected' : ''}>Secondary Mainland</option>
          </select>
        </div>
        <div>
          <label for="net-duration" class="field-label">Sector Duration</label>
          <select id="net-duration" class="select">
            <option value="ALL" ${f.duration === 'ALL' ? 'selected' : ''}>Any Duration</option>
            <option value="short" ${f.duration === 'short' ? 'selected' : ''}>Short (&le; 2h)</option>
            <option value="medium" ${f.duration === 'medium' ? 'selected' : ''}>Medium (2–3.2h)</option>
            <option value="long" ${f.duration === 'long' ? 'selected' : ''}>Long (&gt; 3.2h)</option>
          </select>
        </div>
      </div>
    </div>

    <div class="card">
      <div class="table-wrap">
        <table class="data-table">
          <thead>
            <tr>
              <th>Destination</th>
              <th>Flight Pair &amp; Wave</th>
              <th>Block &amp; Config</th>
              <th>Est. Economy Fare</th>
              <th>Projected Demand</th>
              <th style="text-align:right;">Actions</th>
            </tr>
          </thead>
          <tbody id="network-table-body"></tbody>
        </table>
      </div>
    </div>
  `;

  renderNetworkTableRows();

  document.getElementById('net-sync-schedule-btn')?.addEventListener('click', () => {
    syncLiveSchedules({ forceRefresh: true, silent: false });
  });

  document.getElementById('net-search')?.addEventListener('input', (e) => {
    ui.networkFilters.search = e.target.value;
    renderNetworkTableRows();
  });
  document.getElementById('net-region')?.addEventListener('change', (e) => {
    ui.networkFilters.region = e.target.value;
    renderNetworkTableRows();
  });
  document.getElementById('net-market')?.addEventListener('change', (e) => {
    ui.networkFilters.market = e.target.value;
    renderNetworkTableRows();
  });
  document.getElementById('net-duration')?.addEventListener('change', (e) => {
    ui.networkFilters.duration = e.target.value;
    renderNetworkTableRows();
  });
}

// ==================== TAB 4: LOGBOOK & CAREER ====================
function renderLogbookTab() {
  const root = document.getElementById('view-logbook');
  const s = state.careerStats;
  const { current, next, progressPct } = rankOf(s.totalHours);
  const outstations = getOutstations(profile);

  const avgLf = s.sectorsFlown > 0 ? Math.round(s.totalLoadFactorSum / s.sectorsFlown) : 0;
  const avgRate = s.sectorsFlown > 0 ? Math.round(s.landingRateSum / s.sectorsFlown) : 0;
  const onTimePct = s.sectorsFlown > 0 ? Math.round((s.onTimeCount / s.sectorsFlown) * 100) : 100;
  const fdmStats = { flights: 0, clean: 0, points: 0, warnings: 0, cautions: 0, ...(s.fdm || {}) };
  const cleanPct = fdmStats.flights > 0 ? Math.round((fdmStats.clean / fdmStats.flights) * 100) : null;
  const pointsPer10 = fdmStats.flights > 0 ? ((fdmStats.points / fdmStats.flights) * 10).toFixed(1) : null;

  const unlockCardsHtml = Object.values(profile.fleets).map((fl) => {
    const unlocked = s.totalHours >= fl.unlockHours && fl.active;
    const rankReady = s.totalHours >= fl.unlockHours;
    return `
      <div class="kpi-card">
        <div style="display:flex;justify-content:space-between;align-items:center;">
          <strong>${fl.name}</strong>
          <span class="badge ${unlocked ? 'badge-success' : rankReady ? 'badge-gold' : 'badge-neutral'}">
            ${unlocked ? 'ACTIVE' : rankReady ? 'RANK READY' : `AT ${fl.unlockRank} (${fl.unlockHours}h)`}
          </span>
        </div>
        <div class="muted" style="margin-top:4px;">${fl.icaoModel} · ${fl.engine}</div>
      </div>
    `;
  }).join('');

  const stampGroupsHtml = regionKeys().map((reg) => {
    const aps = outstations.filter((a) => a.region === reg).sort((a, b) => a.iata.localeCompare(b.iata));
    const visitedInReg = aps.filter((a) => state.visitedAirports.includes(a.iata)).length;
    return `
      <div style="margin-bottom:14px;">
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;">
          <strong>${regionLabel(reg)}</strong>
          <span class="mono muted">${visitedInReg} / ${aps.length} Visited</span>
        </div>
        <div class="stamp-grid">
          ${aps.map((a) => {
            const vis = state.visitedAirports.includes(a.iata);
            return `
              <div class="stamp-box ${vis ? 'visited' : ''}">
                <div class="mono" style="font-weight:700;">${a.iata}</div>
                <div class="muted" style="white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${a.city}</div>
              </div>
            `;
          }).join('')}
        </div>
      </div>
    `;
  }).join('');

  const pirepRows = state.logbook.map((e) => `
    <tr>
      <td class="mono">${e.dateStr}</td>
      <td class="mono"><strong>${e.flightNumber}</strong></td>
      <td class="mono">${e.orig} → ${e.dest}</td>
      <td class="mono">${e.aircraftReg} (${e.variantCode})</td>
      <td class="mono">${fmtMins(e.actualBlockMin)}</td>
      <td class="mono">${e.landingRateFpm} fpm</td>
      <td class="mono">${e.paxCount} pax (${e.loadFactorPct}%)</td>
      <td><span class="badge ${e.onTime ? 'badge-success' : 'badge-warn'}">${e.onTime ? 'ON TIME' : 'DELAYED'}</span></td>
      <td class="muted">${e.remarks || '—'}${e.opsDelayMin ? ` <span class="badge badge-warn mono">OPS +${e.opsDelayMin}m</span>` : ''}${e.diverted ? ` <span class="badge badge-danger mono">DIVERTED${e.divertReason ? ` · ${e.divertReason}` : ''}</span>` : ''}${e.fdm ? ` <span class="badge ${e.fdm.grade === 'REPORTABLE' ? 'badge-danger' : e.fdm.grade === 'MINOR' ? 'badge-warn' : 'badge-success'} mono">FDM ${esc(e.fdm.grade)}${e.fdm.points ? ` · ${esc(e.fdm.points)} PTS` : ''}</span>` : ''}</td>
    </tr>
  `).join('');

  root.innerHTML = `
    <div class="card" style="margin-bottom:16px;">
      <div class="card-header">
        <div>
          <h2 class="card-title">${current.code} · ${current.title}</h2>
          <div class="muted">${current.badge} · ${next ? `${(next.minHours - s.totalHours).toFixed(1)} hrs to ${next.title} (${next.code})` : `Maximum ${profile.airline.name} flight crew rank achieved`}</div>
        </div>
        <span class="badge badge-jade mono">${s.totalHours.toFixed(1)} Total Hours</span>
      </div>
      <div class="progress-track" style="height:10px;margin-bottom:14px;">
        <div class="progress-fill" style="width:${progressPct}%;"></div>
      </div>
      <div class="grid-3" style="gap:10px;">${unlockCardsHtml}</div>
    </div>

    <div class="grid-4" style="margin-bottom:16px;">
      <div class="kpi-card"><div class="kpi-label">Sectors Flown</div><div class="kpi-val mono">${s.sectorsFlown}</div></div>
      <div class="kpi-card"><div class="kpi-label">Passengers / Freight</div><div class="kpi-val mono">${s.paxCarried.toLocaleString()} / ${(s.cargoKgCarried / 1000).toFixed(1)}t</div></div>
      <div class="kpi-card"><div class="kpi-label">Avg LF / Touchdown</div><div class="kpi-val mono">${avgLf}% / ${avgRate} fpm</div></div>
      <div class="kpi-card"><div class="kpi-label">Network Stamps / OTP</div><div class="kpi-val mono">${state.visitedAirports.length} / ${outstations.length} (${onTimePct}%)</div></div>
    </div>

    <div class="grid-4" style="margin-bottom:16px;">
      <div class="kpi-card"><div class="kpi-label">FDM Flights Reviewed</div><div class="kpi-val mono">${fdmStats.flights}</div></div>
      <div class="kpi-card"><div class="kpi-label">Clean Flights</div><div class="kpi-val mono">${cleanPct == null ? '—' : `${cleanPct}%`}</div></div>
      <div class="kpi-card"><div class="kpi-label">FDM Points / 10 Flights</div><div class="kpi-val mono">${pointsPer10 ?? '—'}</div></div>
      <div class="kpi-card"><div class="kpi-label">Warnings / Cautions</div><div class="kpi-val mono">${fdmStats.warnings} / ${fdmStats.cautions}</div></div>
    </div>

    <div class="grid-2">
      <div class="card">
        <div class="card-header">
          <h3 class="card-title">${getActiveFleet(profile).name} Destination Stamp Card</h3>
          <span class="badge badge-jade mono">${state.visitedAirports.length} / ${outstations.length}</span>
        </div>
        ${stampGroupsHtml}
      </div>

      <div class="card">
        <div class="card-header">
          <h3 class="card-title">Completed Flight Logbook (PIREPs)</h3>
          <span class="badge badge-neutral mono">${state.logbook.length} Entries</span>
        </div>
        <div class="table-wrap">
          <table class="data-table">
            <thead>
              <tr>
                <th>Date</th><th>Flight</th><th>Sector</th><th>Tail</th><th>Block</th><th>Rate</th><th>Load</th><th>OTP</th><th>Remarks</th>
              </tr>
            </thead>
            <tbody>${pirepRows || '<tr><td colspan="9" class="muted">No flights logged yet. Open a Dispatch Release and complete a sector!</td></tr>'}</tbody>
          </table>
        </div>
      </div>
    </div>
  `;
}

// ==================== TAB 5: FLEET & SETTINGS ====================
function renderFleetTab() {
  const root = document.getElementById('view-fleet');

  const activeFleetDef = getActiveFleet(profile);
  const primaryVariant = Object.keys(activeFleetDef.variants)[0];
  const fleetRows = state.fleetState.map((ac) => {
    const v = getVariantSpec(profile, ac.variant);
    return `
      <tr>
        <td class="mono"><strong>${ac.reg}</strong></td>
        <td class="mono">${ac.fin}</td>
        <td><span class="badge ${ac.variant === primaryVariant ? 'badge-jade' : 'badge-gold'} mono">${ac.variant} (${v.businessSeats}J/${v.economySeats}Y)</span></td>
        <td class="mono">${ac.selcal}</td>
        <td class="mono">${ac.currentStation}</td>
        <td class="mono">${ac.deliveredYear}</td>
        <td class="mono">${ac.hours.toFixed(1)} hrs</td>
        <td>${(() => {
          const ev = evaluateAircraft(ac, state.simDateStr);
          const label = { SERVICEABLE: ['badge-success', 'Serviceable'], ACTION_REQUIRED: ['badge-warn', `${ev.defects.length} open`], RELEASE_REQUIRED: ['badge-gold', `${ev.defects.length} deferred`], RELEASED: ['badge-gold', `${ev.defects.length} deferred · released`], AOG: ['badge-danger', 'AOG'] }[ev.status];
          return `<span class="badge ${label[0]}">${label[1]}</span>`;
        })()}</td>
      </tr>
    `;
  }).join('');

  const stubFleets = Object.values(profile.fleets).filter((f) => !f.active);
  const stubCards = stubFleets.map((f) => `
    <div class="kpi-card">
      <div style="display:flex;justify-content:space-between;align-items:center;">
        <strong>${f.code} · ${f.name}</strong>
        <span class="badge badge-neutral">Ready for Fleet Pack</span>
      </div>
      <div class="muted" style="margin-top:4px;">${f.icaoModel} · ${f.engine} · Range ${(f.rangeNm || 0).toLocaleString()} NM</div>
      <div class="muted" style="margin-top:4px;">${f.note || ''}</div>
    </div>
  `).join('');

  const legacyIcaoAirports = Object.values(profile.airports).filter((a) => a.legacyIcao);
  root.innerHTML = `
    <div id="profile-panel" style="margin-bottom:16px;"></div>
    <div class="grid-2" style="margin-bottom:16px;">
      <div class="card">
        <div class="card-header">
          <div>
            <h2 class="card-title">Pilot Profile &amp; SimBrief Integration</h2>
            <div class="muted">Saved locally in your browser · Optional custom airframe support</div>
          </div>
        </div>
        <form id="settings-form" style="display:grid;gap:12px;">
          <div class="grid-2" style="gap:10px;">
            <div>
              <label for="set-pilot-name" class="field-label">Captain / Pilot Name</label>
              <input id="set-pilot-name" type="text" value="${state.pilot.name}" class="input mono" required />
            </div>
            <div>
              <label for="set-staff-id" class="field-label">${profile.airline.name} Staff ID</label>
              <input id="set-staff-id" type="text" value="${state.pilot.staffId}" class="input mono" required />
            </div>
            <div>
              <label for="set-sb-username" class="field-label">SimBrief Username / Alias (Optional)</label>
              <input id="set-sb-username" type="text" value="${state.pilot.simbriefUsername || ''}" placeholder="Navigraph alias for OFP pull" class="input mono" />
            </div>
            <div>
              <label for="set-sb-pid" class="field-label">SimBrief Pilot ID (Optional)</label>
              <input id="set-sb-pid" type="text" value="${state.pilot.simbriefPilotId || ''}" placeholder="e.g. 524528" class="input mono" />
            </div>
            <div>
              <label for="set-sb-airframe" class="field-label">Custom SimBrief ${activeFleetDef.name} ID (Optional)</label>
              <input id="set-sb-airframe" type="text" value="${state.pilot.customSimbriefAirframeId || ''}" placeholder="e.g. 524528_1630222030662" class="input mono" />
            </div>
            <div>
              <label for="set-acars-url" class="field-label">Local ACARS Bridge URL (Optional)</label>
              <input id="set-acars-url" type="text" value="${state.pilot.acarsBridgeUrl || ''}" placeholder="http://127.0.0.1:3210" class="input mono" />
            </div>
          </div>

          <div>
            <label for="set-defect-freq" class="field-label">Random technical defects</label>
            <select id="set-defect-freq" class="select" style="max-width:320px;">
              ${Object.keys(DEFECT_FREQUENCIES).map((k) => `<option value="${k}" ${normalizeFrequency(state.pilot.defectFrequency) === k ? 'selected' : ''}>${{ off: 'Off', rare: 'Rare (about 1 flight in 33)', normal: 'Normal (about 1 flight in 14)', frequent: 'Frequent (about 1 flight in 7)' }[k]}</option>`).join('')}
            </select>
            <div class="muted" style="font-size:12px;margin-top:4px;">Checked after every logged flight; a defect can limit or ground the aircraft on its next dispatch.</div>
          </div>

          <div class="grid-2" style="gap:10px;">
            <div>
              <label for="set-eng-mode" class="field-label">Engineering mode</label>
              <select id="set-eng-mode" class="select">
                <option value="automatic" ${(state.pilot.engineeringMode || 'automatic') === 'automatic' ? 'selected' : ''}>Automatic — Maintenance Control (default)</option>
                <option value="manual" ${state.pilot.engineeringMode === 'manual' ? 'selected' : ''}>Manual — fix / defer / sign myself</option>
              </select>
              <div class="muted" style="font-size:12px;margin-top:4px;">Automatic rectifies, defers and signs releases without clicks, and swaps tails when needed.</div>
            </div>
            <div>
              <label for="set-ioc-events" class="field-label">IOC events</label>
              <select id="set-ioc-events" class="select">
                ${['off', 'realistic', 'normal', 'frequent'].map((k) => `<option value="${k}" ${normalizeIocEventFrequency(state.pilot.iocEvents) === k ? 'selected' : ''}>${ { off: 'Off', realistic: 'Realistic', normal: 'Normal (default)', frequent: 'Frequent' }[k] }</option>`).join('')}
              </select>
              <div class="muted" style="font-size:12px;margin-top:4px;">Medical and fuel-leak events are scheduled once when the flight is armed.</div>
            </div>
            <div>
              <label for="set-tanker-mode" class="field-label">Tankering</label>
              <select id="set-tanker-mode" class="select">
                ${['auto', 'advise', 'off'].map((k) => `<option value="${k}" ${(state.pilot.tankerMode || 'auto') === k ? 'selected' : ''}>${ { auto: 'Auto (default)', advise: 'Advise only', off: 'Off' }[k] }</option>`).join('')}
              </select>
              <div class="muted" style="font-size:12px;margin-top:4px;">Uses a dated price index, never live prices. Auto adds the recommendation to the release.</div>
            </div>
            <div>
              <label for="set-apply-leak" class="field-label">Apply fuel leak to simulator</label>
              <select id="set-apply-leak" class="select">
                <option value="off" ${state.pilot.applyFuelLeak ? '' : 'selected'}>Off (default)</option>
                <option value="on" ${state.pilot.applyFuelLeak ? 'selected' : ''}>On (experimental)</option>
              </select>
              <div class="muted" style="font-size:12px;margin-top:4px;">Unverified with MSFS 2024 add-on aircraft; never runs in demo mode. IOC advisories work with it off.</div>
            </div>
          </div>

          ${renderAiSettings({
            aiDecisions: state.pilot.aiDecisions,
            jevApiKey: state.pilot.jevApiKey || '',
            statusText: aiStatusText(),
            calibrationRowsHtml: aiCalibrationRowsHtml()
          })}


          <label style="display:flex;align-items:center;gap:8px;font-size:13px;cursor:pointer;">
            <input id="set-traffic-aware-ops" type="checkbox" ${state.pilot.trafficAwareOps !== false ? 'checked' : ''} />
            <span>Traffic-aware congestion events (gate, slot and holding odds follow the simulator's AI / injected traffic; no traffic = unchanged)</span>
          </label>

          <label style="display:flex;align-items:center;gap:8px;font-size:13px;cursor:pointer;">
            <input id="set-weather-aware-ops" type="checkbox" ${state.pilot.weatherAwareOps !== false ? 'checked' : ''} />
            <span>Weather-aware events (fog, crosswind, storm and typhoon odds follow the simulator's own weather; no data = unchanged)</span>
          </label>

          <label style="display:flex;align-items:center;gap:8px;font-size:13px;cursor:pointer;">
            <input id="set-allow-unknown-ops" type="checkbox" ${state.pilot.allowUnknownOps ? 'checked' : ''} />
            <span>Allow diversion candidates without runway/ARFF data (research data incomplete)</span>
          </label>

          <label style="display:flex;align-items:center;gap:8px;font-size:13px;cursor:pointer;">
            <input id="set-auto-pirep" type="checkbox" ${state.pilot.autoFileAcarsPirep !== false ? 'checked' : ''} />
            <span>Automatically log PIREP when MSFS 2024 engines shut down at the arrival gate</span>
          </label>

          ${legacyIcaoAirports.length > 0 ? `
          <label style="display:flex;align-items:center;gap:8px;font-size:13px;cursor:pointer;">
            <input id="set-legacy-kti" type="checkbox" ${state.pilot.useLegacyKti ? 'checked' : ''} />
            <span>Use legacy ICAO codes for older simulator AIRACs: ${legacyIcaoAirports.map((a) => `${a.city} <code class="mono">${a.legacyIcao}</code> instead of <code class="mono">${a.icao}</code>`).join(', ')}</span>
          </label>` : ''}

          <div style="display:flex;flex-wrap:wrap;gap:8px;">
            <button type="submit" class="btn btn-primary">Save Settings</button>
            <button id="btn-export-json" type="button" class="btn">Export Career JSON</button>
            <label class="btn" style="cursor:pointer;">
              Import Career JSON
              <input id="input-import-json" type="file" accept="application/json" class="hidden" />
            </label>
            <button id="btn-reset-career" type="button" class="btn btn-danger">Reset Career</button>
          </div>
        </form>
      </div>

      <div style="display:grid;gap:16px;align-content:start;">
        <div class="card">
          <div class="card-header">
            <div>
              <h3 class="card-title">Real-World Schedule Feed</h3>
              <div class="muted">${profileSupportsHkia(profile) ? 'Zero-config HKIA Open Data via the local bridge + optional AirLabs API key' : 'AirLabs API key required for live data on this airline (static timetable otherwise)'}</div>
            </div>
            <span class="badge ${formatScheduleSourceBadge(liveSchedule.provider || getStaticScheduleSource(profile)).cls} mono">${formatScheduleSourceBadge(liveSchedule.provider || getStaticScheduleSource(profile)).label}</span>
          </div>

          <div class="grid-2" style="gap:10px;margin-bottom:10px;">
            <div>
              <label for="set-schedule-scope" class="field-label">Schedule Scope</label>
              <select id="set-schedule-scope" class="select">
                <option value="a21n" ${(state.pilot.liveScheduleScope || 'a21n') === 'a21n' ? 'selected' : ''}>${esc(activeFleetDef.name)} only</option>
                <option value="all_cx" ${state.pilot.liveScheduleScope === 'all_cx' ? 'selected' : ''}>All ${esc(profile.airline.name)} flights</option>
              </select>
            </div>
            <div>
              <label for="set-airlabs-key" class="field-label">AirLabs API Key (Optional)</label>
              <input id="set-airlabs-key" type="password" value="${esc(state.pilot.airlabsApiKey || '')}" placeholder="Free tier adds a live aircraft-type filter" class="input mono" autocomplete="off" />
            </div>
            <div>
              <label for="set-adb-key" class="field-label">AeroDataBox API Key (Optional)</label>
              <input id="set-adb-key" type="password" value="${esc(state.pilot.aerodataboxKey || '')}" placeholder="Used only when you press sync" class="input mono" autocomplete="off" />
            </div>
            <div class="grid-2" style="gap:10px;">
              <div>
                <label for="set-adb-market" class="field-label">AeroDataBox key from</label>
                <select id="set-adb-market" class="select">
                  <option value="apimarket" ${state.pilot.aerodataboxMarket !== 'rapidapi' ? 'selected' : ''}>API.Market</option>
                  <option value="rapidapi" ${state.pilot.aerodataboxMarket === 'rapidapi' ? 'selected' : ''}>RapidAPI</option>
                </select>
              </div>
              <div>
                <label for="set-adb-days" class="field-label">Days per sync</label>
                <input id="set-adb-days" type="number" min="1" max="7" value="${Number(state.pilot.aerodataboxDays) || 2}" class="input mono" />
              </div>
            </div>
          </div>

          <div style="display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:8px;">
            <span class="muted mono">Live days: ${liveSchedule.liveDateCount} · DOW proj: ${liveSchedule.rollingDateCount} · Static: ${liveSchedule.staticDateCount}</span>
            <button id="btn-test-live-schedule" type="button" class="btn btn-primary btn-sm">Test &amp; Sync Live Schedule</button>
          </div>
          ${liveSchedule.warnings?.length ? `<div class="muted" style="margin-top:6px;">${esc(liveSchedule.warnings[0])}</div>` : ''}
        </div>

        <div class="card">
          <div class="card-header">
            <div>
              <h3 class="card-title">Extensible Widebody Fleet Roadmap</h3>
              <div class="muted">Modular fleet registry ready for future route packs</div>
            </div>
          </div>
          <div style="display:grid;gap:10px;">${stubCards || '<div class="muted">This airline profile defines a single active fleet.</div>'}</div>
        </div>
      </div>
    </div>

    <div class="card">
      <div class="card-header">
        <div>
          <h3 class="card-title">${profile.airline.name} ${activeFleetDef.name} Fleet (${state.fleetState.length} Active Airframes)</h3>
          <div class="muted">Live airframe location &amp; hours updated on each logged flight</div>
        </div>
        <span class="badge badge-jade mono">${Object.entries(activeFleetDef.variants).map(([code, v]) => `${state.fleetState.filter((a) => a.variant === code).length} × ${code} (${v.seats})`).join(' · ')}</span>
      </div>
      <div class="table-wrap">
        <table class="data-table">
          <thead>
            <tr>
              <th>Registration</th><th>FIN</th><th>Cabin Config</th><th>SELCAL</th><th>Current Station</th><th>Delivered</th><th>Total Hours</th><th>Tech Status</th>
            </tr>
          </thead>
          <tbody>${fleetRows}</tbody>
        </table>
      </div>
    </div>
  `;

  renderProfileManagement();

  const readAeroDataBoxSettings = () => {
    state.pilot.aerodataboxKey = (document.getElementById('set-adb-key')?.value || '').trim();
    state.pilot.aerodataboxMarket = document.getElementById('set-adb-market')?.value === 'rapidapi' ? 'rapidapi' : 'apimarket';
    state.pilot.aerodataboxDays = Math.max(1, Math.min(7, Math.round(Number(document.getElementById('set-adb-days')?.value)) || 2));
  };

  document.getElementById('settings-form')?.addEventListener('submit', (e) => {
    e.preventDefault();
    const prevBridgeUrl = state.pilot.acarsBridgeUrl || '';
    const prevScope = state.pilot.liveScheduleScope || 'a21n';
    const prevKey = state.pilot.airlabsApiKey || '';
    const prevAdbKey = state.pilot.aerodataboxKey || '';
    readAeroDataBoxSettings();
    const prevAiDecisions = Boolean(state.pilot.aiDecisions);
    const prevJevKey = state.pilot.jevApiKey || '';
    const prevEngineeringMode = state.pilot.engineeringMode || 'automatic';
    state.pilot.name = document.getElementById('set-pilot-name').value.trim().toUpperCase() || profile.defaultPilot.name;
    state.pilot.staffId = document.getElementById('set-staff-id').value.trim().toUpperCase() || profile.defaultPilot.staffId;
    state.pilot.simbriefUsername = document.getElementById('set-sb-username').value.trim();
    state.pilot.simbriefPilotId = document.getElementById('set-sb-pid').value.trim();
    state.pilot.customSimbriefAirframeId = document.getElementById('set-sb-airframe').value.trim();
    state.pilot.acarsBridgeUrl = document.getElementById('set-acars-url').value.trim();
    state.pilot.liveScheduleScope = document.getElementById('set-schedule-scope')?.value === 'all_cx' ? 'all_cx' : 'a21n';
    state.pilot.airlabsApiKey = (document.getElementById('set-airlabs-key')?.value || '').trim();
    state.pilot.aiDecisions = Boolean(document.getElementById('set-ai-decisions')?.checked);
    state.pilot.trafficAwareOps = document.getElementById('set-traffic-aware-ops')?.checked ?? true;
    state.pilot.weatherAwareOps = document.getElementById('set-weather-aware-ops')?.checked ?? true;
    state.pilot.jevApiKey = (document.getElementById('set-jev-key')?.value || '').trim();
    state.pilot.autoFileAcarsPirep = document.getElementById('set-auto-pirep').checked;
    state.pilot.defectFrequency = normalizeFrequency(document.getElementById('set-defect-freq').value);
    state.pilot.engineeringMode = document.getElementById('set-eng-mode')?.value === 'manual' ? 'manual' : 'automatic';
    state.pilot.iocEvents = normalizeIocEventFrequency(document.getElementById('set-ioc-events')?.value);
    state.pilot.tankerMode = ['auto', 'advise', 'off'].includes(document.getElementById('set-tanker-mode')?.value)
      ? document.getElementById('set-tanker-mode').value
      : 'auto';
    state.pilot.applyFuelLeak = document.getElementById('set-apply-leak')?.value === 'on';
    state.pilot.allowUnknownOps = Boolean(document.getElementById('set-allow-unknown-ops')?.checked);
    state.pilot.useLegacyKti = document.getElementById('set-legacy-kti')?.checked ?? state.pilot.useLegacyKti;
    persistApiKeys();
    updateHeader();
    if (state.pilot.aiDecisions !== prevAiDecisions || state.pilot.jevApiKey !== prevJevKey) {
      aiStatus = { state: 'off', reason: null, usedOn: 0, model: null, tested: null };
      renderFleetTab();
      showToast('Jev AI settings saved.');
      return;
    }
    if (state.pilot.engineeringMode !== prevEngineeringMode) renderCurrentTab();
    if (state.pilot.acarsBridgeUrl !== prevBridgeUrl) startAcarsStream(true);
    if (state.pilot.liveScheduleScope !== prevScope || state.pilot.airlabsApiKey !== prevKey || state.pilot.aerodataboxKey !== prevAdbKey) {
      syncLiveSchedules({ forceRefresh: true, silent: false });
    } else {
      showToast('Pilot, SimBrief & ACARS settings saved.');
    }
  });

  document.getElementById('btn-test-jev')?.addEventListener('click', async () => {
    const key = (document.getElementById('set-jev-key')?.value || '').trim();
    const statusEl = document.getElementById('jev-status');
    if (!key) {
      aiStatus = { ...aiStatus, state: 'fallback', reason: 'no-key', tested: Date.now() };
      if (statusEl) statusEl.textContent = aiStatusText();
      showToast('Enter a TypeSafe / Jev API key first.');
      return;
    }
    if (statusEl) statusEl.textContent = 'testing…';
    try {
      const resp = await fetch(`${getBridgeBaseUrl()}/api/jev/test`, {
        method: 'POST',
        headers: { 'X-Jev-Key': key }
      });
      const data = await resp.json();
      aiStatus = data.ok
        ? { ...aiStatus, state: 'ready', reason: null, tested: Date.now() }
        : { ...aiStatus, state: 'fallback', reason: data.reason || 'rejected', tested: Date.now() };
      if (statusEl) statusEl.textContent = aiStatusText();
      showToast(data.ok ? 'Jev key accepted by api.typesafe.ai.' : `Jev key check failed: ${data.reason || 'rejected'}.`);
    } catch {
      aiStatus = { ...aiStatus, state: 'fallback', reason: 'unreachable', tested: Date.now() };
      if (statusEl) statusEl.textContent = aiStatusText();
      showToast('Could not reach the local bridge to test the Jev key.');
    }
  });

  document.getElementById('btn-test-live-schedule')?.addEventListener('click', () => {
    state.pilot.liveScheduleScope = document.getElementById('set-schedule-scope')?.value === 'all_cx' ? 'all_cx' : 'a21n';
    state.pilot.airlabsApiKey = (document.getElementById('set-airlabs-key')?.value || '').trim();
    readAeroDataBoxSettings();
    persistApiKeys();
    syncLiveSchedules({ forceRefresh: true, silent: false });
  });

  document.getElementById('btn-export-json')?.addEventListener('click', () => {
    store = putCareer(store, profile.id, state);
    const blob = new Blob([exportStoreJson(store)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `dispatchx-careers-${state.pilot.staffId}-${state.simDateStr}.json`;
    a.click();
    URL.revokeObjectURL(url);
    showToast('Career backup JSON downloaded.');
  });

  document.getElementById('input-import-json')?.addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      await adoptStore(normalizeStore(text, profile));
      showToast('Career backup restored successfully.');
    } catch (err) {
      showToast(`Import failed: ${err.message}`);
    }
  });

  document.getElementById('btn-reset-career')?.addEventListener('click', () => {
    if (!window.confirm(`Reset all logged hours, PIREPs, and visited destination stamps for ${profile.name}${store.mode === 'shared' ? ' (this also resets the shared pilot record)' : ''}?`)) return;
    state = createDefaultCareerState(state.simDateStr, profile);
    state.pilot.engineeringMode = 'automatic';
    persistState();
    roster = buildRoster();
    setActiveLeg(findFirstPendingLeg());
    showToast('Career profile reset.');
    renderCurrentTab();
  });
}

// ==================== PIREP MODAL ====================
let modalReleaseCtx = null;

function openPirepModal(release, prefill = null) {
  modalReleaseCtx = release;
  document.getElementById('pirep-flight-summary').innerHTML = `
    <span><strong>${release.flightNumber}</strong> · ${release.orig} → ${release.dest} (${release.aircraft.reg})</span>
    <span>${release.demand.totalPax} Pax · ${release.weights.freightKg} kg</span>
  `;
  document.getElementById('pirep-actual-block').value = prefill?.actualBlockMin ?? release.blockMin;
  document.getElementById('pirep-landing-rate').value = prefill?.landingRateFpm ?? -135;
  document.getElementById('pirep-fuel-rem').value = prefill?.fuelRemainingKg ?? (release.fuel.alternateFuelKg + release.fuel.finalReserveKg + Math.round(release.fuel.contingencyFuelKg * 0.6) + release.fuel.extraFuelKg);
  document.getElementById('pirep-ontime').value = String(prefill?.onTime ?? true);
  document.getElementById('pirep-remarks').value = prefill?.remarks ?? '';
  document.getElementById('pirep-modal').classList.remove('hidden');
}

document.getElementById('pirep-cancel-btn')?.addEventListener('click', () => {
  document.getElementById('pirep-modal').classList.add('hidden');
});

document.getElementById('pirep-form')?.addEventListener('submit', (e) => {
  e.preventDefault();
  if (!modalReleaseCtx) return;
  const prevRank = rankOf(state.careerStats.totalHours).current.code;

  const manualPirep = {
    legId: ui.activeLeg?.legId || modalReleaseCtx.releaseId,
    dateStr: modalReleaseCtx.dateStr,
    flightNumber: modalReleaseCtx.flightNumber,
    orig: modalReleaseCtx.orig,
    dest: modalReleaseCtx.dest,
    destIcao: modalReleaseCtx.destIcao,
    aircraftReg: modalReleaseCtx.aircraft.reg,
    variantCode: modalReleaseCtx.variant.code,
    scheduledBlockMin: modalReleaseCtx.blockMin,
    actualBlockMin: Number(document.getElementById('pirep-actual-block').value),
    landingRateFpm: Number(document.getElementById('pirep-landing-rate').value),
    fuelRemainingKg: Number(document.getElementById('pirep-fuel-rem').value),
    paxCount: modalReleaseCtx.demand.totalPax,
    freightKg: modalReleaseCtx.weights.freightKg,
    loadFactorPct: modalReleaseCtx.demand.loadFactorPct,
    onTime: document.getElementById('pirep-ontime').value === 'true',
    tankerFuelKg: Number(modalReleaseCtx.fuel?.tankerFuelKg) || 0,
    tankerSavingUsd: Number(modalReleaseCtx.tankerSavingUsd) || 0,
    opsDelayMin: (() => {
      const armed = acars.tracker?.armedFlight;
      return armed && armed.profileId === profile.id && armed.flightNumber === modalReleaseCtx.flightNumber
        ? Math.max(Number(ui.opsDelayMin) || 0, Number(acars.tracker?.opsDelayMin) || 0)
        : 0;
    })(),
    iocEvents: [],
    remarks: document.getElementById('pirep-remarks').value,
    profileId: profile.id
  };
  queuePendingPirep(manualPirep, `manual PIREP ${manualPirep.flightNumber}`);
  state = recordCompletedFlight(state, manualPirep, profile);
  persistState(`manual PIREP ${manualPirep.flightNumber}`);
  document.getElementById('pirep-modal').classList.add('hidden');

  const newRank = rankOf(state.careerStats.totalHours).current;
  if (newRank.code !== prevRank) {
    showToast(`Promoted to ${newRank.title} (${newRank.code})! Sector logged.${techLogToastSuffix()}`);
  } else {
    showToast(`${modalReleaseCtx.flightNumber} logged (${state.careerStats.totalHours.toFixed(1)} total hrs).${techLogToastSuffix()}`);
  }

  const nextLeg = findFirstPendingLeg();
  if (nextLeg) setActiveLeg(nextLeg);
  switchTab('logbook');
});

// ==================== ACARS SSE CLIENT & SERVER SYNC ====================
let acarsEventSource = null;
let acarsRetryTimer = null;

function handleAcarsPayload(payload) {
  if (!payload) return;
  acars.bridgeOnline = true;
  acars.demoActive = Boolean(payload.demoActive);
  if (payload.simStatus) acars.simStatus = payload.simStatus;
  if (payload.tracker) acars.tracker = payload.tracker;
  if (payload.fuelRelease) acars.fuelRelease = payload.fuelRelease;
  if (payload.doors) {
    acars.doors = payload.doors;
    // The bridge forgets the tickbox when it restarts, so send the saved choice back.
    const wantAuto = state.pilot.autoCloseCargoDoors !== false;
    if (payload.doors.auto !== wantAuto) postToBridge('/api/gsx/doors', { auto: wantAuto }).catch(() => {});
    renderCargoDoors(document.getElementById('cargo-doors-panel'));
  }
  if (payload.notamScene) {
    acars.notamScene = payload.notamScene;
    // The bridge starts with it off, so send the saved choice; on unless the pilot switched it off.
    const want = state.pilot.notamScene !== false;
    if (payload.notamScene.enabled !== want) postToBridge('/api/notam-scene', { enabled: want, notams: ui.pulledSimBrief?.notams }).catch(() => {});
    renderNotamScene(document.getElementById('notam-scene-panel'));
  }
  if (payload.groundEvents) {
    acars.groundEvents = payload.groundEvents;
    // The bridge forgets the tickbox when it restarts, so send the saved choice back.
    const want = state.pilot.groundEvents !== false;
    if (payload.groundEvents.enabled !== want) postToBridge('/api/ground-events', { enabled: want, notams: ui.pulledSimBrief?.notams }).catch(() => {});
    renderGroundEvents(document.getElementById('ground-events-panel'));
  }
  if (Array.isArray(payload.ioc?.messages) && payload.ioc.messages.length > 0) {
    postOpsMessages(payload.ioc.messages);
  }
  syncAiFromPayload(payload);
  const opsChanged = applyOpsPayload(payload);
  updateAcarsHeaderPill();
  if (ui.activeTab === 'dispatch') {
    if (opsChanged) {
      renderDispatchTab();
    } else {
      renderOpsInbox(document.getElementById('ops-inbox-panel'));
      renderAcarsPanelContent();
      renderFuelRelease();
    }
  }
}

async function fileAcarsPirepForOtherProfile(pirep) {
  // The flight was armed under a different airline profile than the one now open
  queuePendingPirep(pirep, `ACARS PIREP ${pirep.flightNumber} (other airline)`);
  try {
    const other = await fetchProfile(pirep.profileId);
    let career = getCareer(store, other, state.simDateStr);
    career = recordCompletedFlight(career, pirep, other);
    store = putCareer(store, other.id, career);
    saveStore(store);
    if (store.mode === 'shared') state = getCareer(store, profile, state.simDateStr);
    persistState(`ACARS PIREP ${pirep.flightNumber} (other airline)`);
    showToast(`ACARS Auto-PIREP logged to ${other.name}: ${pirep.flightNumber} (${pirep.landingRateFpm} fpm)`);
    renderCurrentTab();
  } catch (err) {
    showToast(`Could not file PIREP for ${pirep.flightNumber}: ${err.message}`);
  }
}

function handleCompletedAcarsPirep(pirep) {
  if (!pirep) return;
  const key = `${pirep.legId}|${pirep.oooi?.inIso || pirep.dateStr}`;
  if (acars.lastHandledPirepKey === key) return;
  acars.lastHandledPirepKey = key;
  // Already logged here (e.g. adopted from another device's save first): never log twice.
  if ((!pirep.profileId || pirep.profileId === profile.id) && (state.completedLegIds || []).includes(pirep.legId)) return;

  if (state.pilot.autoFileAcarsPirep !== false) {
    if (pirep.profileId && pirep.profileId !== profile.id) {
      fileAcarsPirepForOtherProfile(pirep);
      return;
    }
    const prevRank = rankOf(state.careerStats.totalHours).current.code;
    queuePendingPirep(pirep, `ACARS PIREP ${pirep.flightNumber}`);
    state = recordCompletedFlight(state, pirep, profile);
    persistState(`ACARS PIREP ${pirep.flightNumber}`);
    const newRank = rankOf(state.careerStats.totalHours).current;
    const msg = newRank.code !== prevRank
      ? `ACARS Auto-PIREP Logged & Promoted to ${newRank.title}: ${pirep.flightNumber} (${pirep.landingRateFpm} fpm)`
      : `ACARS Auto-PIREP Logged: ${pirep.flightNumber} · ${pirep.landingRateFpm} fpm · ${fmtMins(pirep.actualBlockMin)}`;
    showToast(`${msg}${techLogToastSuffix()}`);
    const nextLeg = findFirstPendingLeg();
    if (nextLeg) setActiveLeg(nextLeg);
    renderCurrentTab();
  } else if (currentDispatchRelease) {
    openPirepModal(currentDispatchRelease, pirep);
    showToast(`ACARS detected engine shutdown for ${pirep.flightNumber} — review & submit PIREP.`);
  }
}

// ==================== PROFILE SWITCHING & MANAGEMENT ====================
function resetForProfile() {
  liveSchedule = emptyLiveSchedule();
  ui.networkFilters = { search: '', region: 'ALL', market: 'ALL', duration: 'ALL' };
  ui.pulledSimBrief = null;
  ui.overrideTailReg = null;
  ui.dispatchDateOverride = null;
  roster = buildRoster();
  ui.selectedPairingId = roster.pairings.find((p) => p.legs.length > 0)?.id || roster.pairings[0]?.id || null;
  setActiveLeg(findFirstPendingLeg());
  renderCurrentTab();
  syncLiveSchedules({ silent: true });
}

async function refreshProfileList() {
  const listing = await fetchProfileList();
  profileList = listing.profiles;
  ftlRulesets = listing.ftlRulesets.length > 0 ? listing.ftlRulesets : ftlRulesets;
}

async function switchProfile(id) {
  if (!id || id === profile.id) return;
  try {
    const next = await fetchProfile(id);
    persistState(); // save the airline we are leaving
    profile = next;
    store = setActiveProfile(store, id);
    state = getCareer(store, profile, state.simDateStr);
    applyToday(state);
    persistState();
    startAcarsStream(true);
    resetForProfile();
    showToast(`Switched to ${profile.name}.`);
  } catch (err) {
    showToast(`Could not load profile: ${err.message}`);
    updateHeader();
  }
}

/** Replace the whole career store (import / server sync) and re-open the store's active profile. */
/**
 * Reload the career from another device WITHOUT resetting the user's place:
 * keep the selected leg, pulled OFP, tail/date overrides, extra fuel, delay,
 * filters and open panel. The selection only moves if that leg is now logged
 * in the adopted career. (adoptStore/resetForProfile is for profile switches
 * and imports, where a reset is correct.)
 */
async function adoptCareerOnly(nextStore) {
  const preserved = {
    activeLeg: ui.activeLeg ? { ...ui.activeLeg } : null,
    activeRotation: ui.activeRotation,
    pulledSimBrief: ui.pulledSimBrief,
    overrideTailReg: ui.overrideTailReg,
    dispatchDateOverride: ui.dispatchDateOverride,
    extraFuelKg: ui.extraFuelKg,
    opsDelayMin: ui.opsDelayMin,
    networkFilters: ui.networkFilters,
    selectedPairingId: ui.selectedPairingId,
    bidPanelExpandedMobile: ui.bidPanelExpandedMobile
  };
  store = setActiveProfile(keepBrowserKeys(nextStore, store), profile.id);
  state = getCareer(store, profile, state?.simDateStr || DEFAULT_SIM_DATE);
  applyToday(state);
  saveStore(store);
  roster = buildRoster();
  ui.networkFilters = preserved.networkFilters;
  ui.bidPanelExpandedMobile = preserved.bidPanelExpandedMobile;
  const currentLeg = preserved.activeLeg
    ? roster.pairings.flatMap((p) => p.legs).find((l) => l.legId === preserved.activeLeg.legId)
    : null;
  // Keep the selected leg itself (even if a date change on the other device
  // rebuilt the roster without it); only move if that leg is now logged.
  if (preserved.activeLeg && !(state.completedLegIds || []).includes(preserved.activeLeg.legId)) {
    ui.activeLeg = currentLeg ? { ...currentLeg } : preserved.activeLeg;
    ui.activeRotation = (currentLeg && findRotationById(currentLeg.rotationId, currentLeg.dateStr)) || preserved.activeRotation;
    ui.pulledSimBrief = preserved.pulledSimBrief;
    ui.overrideTailReg = preserved.overrideTailReg;
    ui.dispatchDateOverride = preserved.dispatchDateOverride;
    ui.extraFuelKg = preserved.extraFuelKg;
    ui.opsDelayMin = preserved.opsDelayMin;
  } else {
    const nextLeg = findFirstPendingLeg();
    if (nextLeg) setActiveLeg(nextLeg);
  }
  if (preserved.selectedPairingId && roster.pairings.some((p) => p.id === preserved.selectedPairingId)) {
    ui.selectedPairingId = preserved.selectedPairingId;
  }
  renderCurrentTab();
}

async function adoptStore(nextStore, { persist = true } = {}) {
  const known = new Set(profileList.map((p) => p.id));
  let activeId = nextStore.activeProfileId;
  if (!known.has(activeId)) activeId = known.has(profile.id) ? profile.id : profileList[0].id;
  if (activeId !== profile.id) profile = await fetchProfile(activeId);
  store = setActiveProfile(keepBrowserKeys(nextStore, store), activeId);
  state = getCareer(store, profile, state?.simDateStr || DEFAULT_SIM_DATE);
  applyToday(state);
  if (persist) persistState();
  else saveStore(store);
  resetForProfile();
}

async function saveProfileToServer(raw, { overwrite = false } = {}) {
  const resp = await fetch(`${apiBase()}/api/profiles`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ profile: raw, overwrite })
  });
  const data = await resp.json().catch(() => ({}));
  if (!resp.ok) throw new Error([data.error, ...(data.details || []).slice(0, 3)].filter(Boolean).join(' '));
  await refreshProfileList();
  return data.saved;
}

async function deleteProfileOnServer(id) {
  const resp = await fetch(`${apiBase()}/api/profiles/${encodeURIComponent(id)}`, { method: 'DELETE' });
  const data = await resp.json().catch(() => ({}));
  if (!resp.ok) throw new Error(data.error || 'Delete failed');
  if (id === profile.id) await switchProfile(profileList.find((p) => p.id !== id && p.builtin)?.id || DEFAULT_PROFILE_ID);
  store = removeProfileCareer(store, id);
  saveStore(store);
  await refreshProfileList();
}

/** Re-read the active profile after it was edited, keeping the career. */
async function reloadActiveProfile() {
  profile = await fetchProfile(profile.id);
  resetForProfile();
}

function renderFlightsView() {
  renderFlightsTab(document.getElementById('view-flights'), {
    apiBase,
    getProfile: () => profile,
    showToast,
    onProfileCreated: async (id) => {
      await refreshProfileList();
      await switchProfile(id);
      switchTab('roster');
    }
  });
}

function renderProfileManagement() {
  const panel = document.getElementById('profile-panel');
  if (!panel) return;
  renderProfilePanel(panel, {
    apiBase,
    getProfile: () => profile,
    getProfileList: () => profileList,
    getFtlRulesets: () => ftlRulesets,
    getCareerMode: () => store.mode,
    showToast,
    setCareerMode: (mode) => {
      store = putCareer(store, profile.id, state);
      store = setCareerMode(store, mode, state);
      state = getCareer(store, profile, state.simDateStr);
      persistState();
      renderCurrentTab();
      showToast(mode === 'shared'
        ? 'Shared career: one pilot record (hours, rank, logbook) now follows you across airlines.'
        : 'Per-airline careers: each airline profile now keeps its own pilot record.');
    },
    saveProfile: saveProfileToServer,
    deleteProfile: async (id) => { await deleteProfileOnServer(id); renderCurrentTab(); },
    switchProfile: async (id) => { await switchProfile(id); },
    reloadActiveProfile,
    fetchRawProfile: async (id) => fetchJsonFirst([`${apiBase()}/api/profiles/${encodeURIComponent(id)}`, `./profiles/${encodeURIComponent(id)}.json`]),
    onProfileSaved: async (id) => {
      if (id === profile.id) await reloadActiveProfile();
      else renderCurrentTab();
    }
  });
}

const countLogbook = (st) => (st.mode === 'shared'
  ? (st.shared?.logbook?.length || 0)
  : Object.values(st.careers).reduce((n, c) => n + (c.logbook?.length || 0), 0));

async function syncCareerFromServer() {
  try {
    const resp = await fetch(`${getBridgeBaseUrl()}/api/career`);
    if (!resp.ok) return;
    const rev = resp.headers.get('x-dispatchx-career-rev');
    const revChanged = Boolean(rev && careerSync.getRev() && rev !== careerSync.getRev());
    if (rev) careerSync.setRev(rev);
    const data = await resp.json();
    if (data.exists && data.state) {
      let remote = null;
      try {
        remote = normalizeStore(data.state, profile);
      } catch {
        remote = null;
      }
      // Adopt the server copy when it has at least as many flights, or when its
      // revision moved on while this device was away/asleep and we hold no
      // finished flight of our own that the server copy lacks.
      if (remote && (countLogbook(remote) >= countLogbook(store) || (revChanged && !careerSync.pendingCount()))) {
        await adoptCareerOnly(remote);
        careerSync.noteExternalReload();
      } else {
        persistState('initial career sync');
      }
    } else if (countLogbook(store) > 0 || !data.exists) {
      persistState('initial career sync');
    }
  } catch {
    // Bridge offline — stay in browser localStorage mode
  } finally {
    markCareerLoaded();
  }
}

function startAcarsStream(forceReconnect = false) {
  if (typeof EventSource === 'undefined') return;
  if (acarsEventSource && !forceReconnect) return;
  if (acarsEventSource) {
    acarsEventSource.close();
    acarsEventSource = null;
  }
  clearTimeout(acarsRetryTimer);

  try {
    const es = new EventSource(`${getBridgeBaseUrl()}/api/acars/stream`);
    acarsEventSource = es;

    es.addEventListener('state', (ev) => {
      try {
        const data = JSON.parse(ev.data);
        const wasOffline = !acars.bridgeOnline;
        handleAcarsPayload(data);
        if (wasOffline) {
          syncCareerFromServer();
          syncLiveSchedules({ silent: true });
        }
      } catch {}
    });

    es.addEventListener('status', (ev) => {
      try { handleAcarsPayload(JSON.parse(ev.data)); } catch {}
    });

    es.addEventListener('pirep', (ev) => {
      try {
        const data = JSON.parse(ev.data);
        handleAcarsPayload(data);
        if (data.completedPirep) handleCompletedAcarsPirep(data.completedPirep);
      } catch {}
    });

    es.addEventListener('career', (ev) => {
      try {
        const data = JSON.parse(ev.data);
        handleRemoteCareerSaved(data.rev);
      } catch {}
    });

    es.addEventListener('ioc', (ev) => {
      try {
        const data = JSON.parse(ev.data);
        handleAcarsPayload(data);
        if (ui.activeTab === 'dispatch') renderOpsInbox(document.getElementById('ops-inbox-panel'));
      } catch {}
    });

    es.onerror = () => {
      es.close();
      if (acarsEventSource === es) acarsEventSource = null;
      acars.bridgeOnline = false;
      acars.demoActive = false;
      updateAcarsHeaderPill();
      if (ui.activeTab === 'dispatch') {
        renderAcarsPanelContent();
        renderFuelRelease();
      }
      clearTimeout(acarsRetryTimer);
      acarsRetryTimer = setTimeout(() => startAcarsStream(true), 8000);
    };
  } catch {
    acars.bridgeOnline = false;
  }
}

// ==================== GLOBAL EVENTS ====================
document.querySelectorAll('.nav-tab').forEach((btn) => {
  btn.addEventListener('click', () => switchTab(btn.dataset.tab));
});

document.getElementById('global-profile-select')?.addEventListener('change', (e) => switchProfile(e.target.value));

document.getElementById('hdr-ops-badge')?.addEventListener('click', () => {
  switchTab('dispatch');
  document.getElementById('ops-inbox-panel')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
});

function setSimDate(dateStr) {
  state.simDateStr = dateStr;
  advanceSimMaintenance();
  persistState();
  roster = buildRoster();
  ui.selectedPairingId = roster.pairings.find((p) => p.legs.length > 0)?.id || roster.pairings[0]?.id;
  setActiveLeg(findFirstPendingLeg());
  showToast(`Simulation date set to ${state.simDateStr} — updating schedules & demand.`);
  updateClock();
  renderCurrentTab();
  syncLiveSchedules({ silent: true });
}

/** Header clock, and the move to the new day after midnight (never while a flight is being tracked). */
function updateClock() {
  const now = new Date();
  const pad2 = (n) => String(n).padStart(2, '0');
  const clock = document.getElementById('hdr-clock');
  if (clock) clock.textContent = `${pad2(now.getHours())}:${pad2(now.getMinutes())} · ${pad2(now.getUTCHours())}${pad2(now.getUTCMinutes())}Z`;
  const follow = state.pilot.followToday !== false;
  const todayBtn = document.getElementById('btn-sim-today');
  if (todayBtn) todayBtn.style.display = follow ? 'none' : '';
  const tracking = Boolean(acars.tracker?.armedFlight) && !['IDLE', 'ON_BLOCKS'].includes(acars.tracker?.phase);
  if (follow && !tracking && state.simDateStr !== todayDateStr()) setSimDate(todayDateStr());
}

document.getElementById('global-sim-date')?.addEventListener('change', (e) => {
  if (!e.target.value) return;
  state.pilot.followToday = e.target.value === todayDateStr();
  setSimDate(e.target.value);
});

document.getElementById('btn-sim-today')?.addEventListener('click', () => {
  state.pilot.followToday = true;
  setSimDate(todayDateStr());
});

document.getElementById('theme-toggle-btn')?.addEventListener('click', () => {
  ui.theme = ui.theme === 'light' ? 'dark' : 'light';
  document.documentElement.setAttribute('data-theme', ui.theme);
  document.getElementById('theme-toggle-btn').textContent = ui.theme === 'light' ? 'Dark Mode' : 'Light Mode';
});

renderCurrentTab();
updateClock();
setInterval(updateClock, 15000);
setInterval(deliverInspectionReports, 15000);
startAcarsStream();
syncLiveSchedules({ silent: true });
// Time-based Maintenance Control: AOG holds expire and MEL intervals are worked at app start.
if (advanceSimMaintenance()) renderCurrentTab();
