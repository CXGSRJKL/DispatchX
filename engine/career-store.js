/**
 * Multi-profile career store.
 *
 * Two modes are supported and can be toggled at any time:
 *  - 'per-profile': every airline profile keeps its own complete career (pilot record, logbook, hours,
 *                   stamps, tail state and bids).
 *  - 'shared':      one pilot record (SHARED_FIELDS) follows the pilot across airlines; tail state, bids and
 *                   roster settings remain per-profile because they only make sense for one airline.
 *
 * The engine always works with a flat career object; this module composes/decomposes it.
 */

import { createDefaultCareerState, importCareerJson } from './career.js';

export const STORE_VERSION = 2;
export const STORE_KEY = 'dispatchx_career_store_v2';
export const LEGACY_STORAGE_KEYS = ['cathay_crewlink_dispatch_v1'];
export const CAREER_MODES = ['per-profile', 'shared'];
export const SHARED_FIELDS = ['pilot', 'simDateStr', 'careerStats', 'visitedAirports', 'completedLegIds', 'logbook'];

function pickShared(career) {
  const out = {};
  for (const key of SHARED_FIELDS) out[key] = career[key];
  return out;
}

export function createEmptyStore(activeProfileId, mode = 'per-profile') {
  return {
    version: STORE_VERSION,
    mode: CAREER_MODES.includes(mode) ? mode : 'per-profile',
    activeProfileId,
    careers: {},
    shared: null
  };
}

/**
 * Accepts a v2 store or a legacy flat career document and returns a normalized store.
 * `legacyProfile` is the profile a legacy (single-airline) save belongs to.
 */
export function normalizeStore(raw, legacyProfile) {
  const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
  if (!parsed || typeof parsed !== 'object') throw new Error('Invalid DispatchX career data.');

  if (parsed.version === STORE_VERSION && parsed.careers && typeof parsed.careers === 'object') {
    return {
      version: STORE_VERSION,
      mode: CAREER_MODES.includes(parsed.mode) ? parsed.mode : 'per-profile',
      activeProfileId: parsed.activeProfileId || Object.keys(parsed.careers)[0] || legacyProfile?.id || '',
      careers: parsed.careers,
      shared: parsed.shared || null
    };
  }

  if (parsed.pilot && parsed.careerStats && Array.isArray(parsed.logbook)) {
    if (!legacyProfile) throw new Error('Cannot import a legacy career save without a profile.');
    const flat = importCareerJson(parsed, legacyProfile);
    return {
      ...createEmptyStore(legacyProfile.id),
      careers: { [legacyProfile.id]: flat }
    };
  }
  throw new Error('Invalid DispatchX career data.');
}

/**
 * Returns the flat career for `profile`, creating defaults when none exists yet.
 */
// API keys belong to the person, not the airline. Each group travels together, led by its key.
export const API_KEY_GROUPS = Object.freeze([
  ['jevApiKey'],
  ['airlabsApiKey'],
  ['aerodataboxKey', 'aerodataboxMarket', 'aerodataboxDays']
]);

/** A new airline career starts with whatever keys another career already has. */
function fillApiKeys(pilot, store) {
  const others = [store.shared, ...Object.values(store.careers || {})].map((c) => c?.pilot).filter(Boolean);
  for (const group of API_KEY_GROUPS) {
    const source = !pilot[group[0]] && others.find((p) => p[group[0]]);
    if (source) for (const key of group) pilot[key] = source[key];
  }
  return pilot;
}

/** Copy the keys just edited in Settings, including cleared ones, to every airline. */
export function shareApiKeys(store, pilot) {
  const apply = (career) => {
    if (!career?.pilot) return career;
    const next = { ...career.pilot };
    for (const key of API_KEY_GROUPS.flat()) if (pilot[key] !== undefined) next[key] = pilot[key];
    return { ...career, pilot: next };
  };
  return {
    ...store,
    careers: Object.fromEntries(Object.entries(store.careers || {}).map(([id, c]) => [id, apply(c)])),
    ...(store.shared ? { shared: apply(store.shared) } : {})
  };
}

export function getCareer(store, profile, defaultDateStr = '2026-12-06') {
  const stored = store.careers[profile.id];
  const base = stored
    ? importCareerJson(stored, profile)
    : createDefaultCareerState(store.shared?.simDateStr || defaultDateStr, profile);
  const career = store.mode === 'shared' && store.shared
    ? { ...base, ...store.shared, profileId: profile.id }
    : base;
  // A regenerated profile can have different tails: keep the history of those that remain.
  const current = createDefaultCareerState(defaultDateStr, profile).fleetState;
  const savedByReg = new Map((career.fleetState || []).map((ac) => [ac.reg, ac]));
  const sameTails = current.length === savedByReg.size && current.every((ac) => savedByReg.has(ac.reg));
  const fleetState = sameTails ? career.fleetState : current.map((ac) => savedByReg.get(ac.reg) || ac);
  // Optional fields added after the first career schema; defaults keep old saves loading.
  return {
    ...career,
    fleetState,
    pilot: fillApiKeys({ engineeringMode: 'automatic', ...career.pilot }, store),
    careerStats: { tankerSavingsUsd: 0, ...career.careerStats },
    opsMessages: Array.isArray(career.opsMessages) ? career.opsMessages : [],
    appliedOpsEventIds: Array.isArray(career.appliedOpsEventIds) ? career.appliedOpsEventIds : [],
    aiDecisionLog: Array.isArray(career.aiDecisionLog) ? career.aiDecisionLog.slice(-300) : []
  };
}

export function putCareer(store, profileId, career) {
  const next = {
    ...store,
    careers: { ...store.careers, [profileId]: { ...career, profileId } }
  };
  if (store.mode === 'shared') next.shared = pickShared(career);
  return next;
}

export function setActiveProfile(store, profileId) {
  return { ...store, activeProfileId: profileId };
}

/**
 * Switch between 'per-profile' and 'shared'. Entering shared mode seeds the shared pilot record from the
 * currently active profile's career so no progress is lost.
 */
export function setCareerMode(store, mode, activeCareer = null) {
  if (!CAREER_MODES.includes(mode) || mode === store.mode) return store;
  if (mode === 'shared') {
    const seed = activeCareer || store.careers[store.activeProfileId];
    return { ...store, mode, shared: seed ? pickShared(seed) : store.shared };
  }
  return { ...store, mode };
}

export function removeProfileCareer(store, profileId) {
  const careers = { ...store.careers };
  delete careers[profileId];
  return { ...store, careers };
}

export function exportStoreJson(store) {
  return JSON.stringify(store, null, 2);
}

export function loadStore(legacyProfile) {
  try {
    if (typeof localStorage === 'undefined') return createEmptyStore(legacyProfile.id);
    const raw = localStorage.getItem(STORE_KEY);
    if (raw) return normalizeStore(raw, legacyProfile);
    for (const key of LEGACY_STORAGE_KEYS) {
      const legacy = localStorage.getItem(key);
      if (legacy) return normalizeStore(legacy, legacyProfile);
    }
  } catch {
    // Corrupt or unavailable storage: start fresh
  }
  return createEmptyStore(legacyProfile.id);
}

export function saveStore(store) {
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(STORE_KEY, JSON.stringify(store));
    }
  } catch {
    // Ignore storage quota errors in private browsing
  }
}
