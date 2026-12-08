#!/usr/bin/env node
/**
 * Build data/generated/ops-scenarios.seed.js from Gemini's ops research (docs/research/ops/*.json).
 *
 * The raw research files are never edited (they are the provenance). This tool validates them,
 * repairs known defects and records every repair in the output so nothing is changed silently:
 *   - shifted applicability fields (months in `regions`, regions in `aircraftTypes`, weather code in `months`)
 *   - correlation references to scenario ids that do not exist
 *   - `unmappedEffects` (moved into a `flags` object)
 *   - rate provenance: SOURCED rates that are actually derived or a regulatory limit are re-labelled
 *
 * Usage: node tools/build-ops-catalogue.mjs [researchDir] [outFile]
 * Deterministic output; never touches the network.
 */

import fs from 'node:fs';
import path from 'node:path';

const researchDir = process.argv[2] || 'docs/research/ops';
const outFile = process.argv[3] || 'data/generated/ops-scenarios.seed.js';

const AIRCRAFT = new Set(['ALL', 'A21N']);
const MONTHS = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12];

/** Replacement ids for references to scenarios the research never defined (null = drop the reference). */
const REF_FIXES = {
  ATC_HOLDING_WEATHER: 'ATC_HOLDING_CONGESTION',
  COMM_PAX_MISCONNECT: 'COMM_PAX_MISCONNECT_HOLD',
  ATC_SLOT_MISSED: 'ATC_ATFM_SLOT_DELAY',
  APT_RUNWAY_SNOW_CLOSURE: null,
  ATC_AIRSPACE_CLOSURE: null
};

/**
 * `SOURCED` in the research means "anchored to a published figure". These are not direct measurements of
 * the per-flight rate the game uses, so they are re-labelled to be honest about it.
 */
const RATE_BASIS_OVERRIDES = {
  OTHER_LATE_INBOUND_ROTATION: { rateBasis: 'DERIVED', note: 'Per-flight rate inferred from a share of delay minutes, not measured.' },
  ATC_ATFM_SLOT_DELAY: { rateBasis: 'DERIVED', note: 'Per-flight share inferred from a 1.7 min/flight average (European data, not Asia-Pacific).' },
  SEC_SCREENING_UNATTENDED_BAG: { rateBasis: 'DERIVED', note: 'Inferred from security share of delay minutes (US data).' },
  TECH_ENGINE_IFSD: { rateBasis: 'REGULATORY_LIMIT', note: 'The FAA ETOPS figure is a ceiling the world fleet must stay under; real modern rates are lower.' },
  MED_INFLIGHT_EMERGENCY: { rateBasis: 'SOURCED', note: 'NEJM 2013 gives 1/604; a 2025 US study gives 1/212. Game uses the lower, conservative figure.' },
  WX_TYPHOON_CLOSURE: { rateBasis: 'SOURCED_UNVERIFIED', note: 'Cites 2026 press releases that could not be independently checked.' },
  WX_VOLCANIC_ASH: { rateBasis: 'SOURCED_UNVERIFIED', note: 'Cites a 2026 disaster bulletin that could not be independently checked.' },
  ATC_GNSS_INTERFERENCE: { rateBasis: 'SOURCED_UNVERIFIED', note: 'Cites a 2026 EASA action plan that could not be independently checked; per-flight rate is an estimate.' }
};

/** Names of effects the research marked as unmappable, mapped to explicit flags the engine can read. */
const FLAG_NAMES = { policeOnArrival: 'policeOnArrival', noAutoland: 'noAutoland' };

const repairs = [];
const problems = [];
const note = (id, kind, detail) => repairs.push({ id, kind, detail });

function sortValue(value) {
  if (Array.isArray(value)) return value.map(sortValue);
  if (value && typeof value === 'object') {
    const out = {};
    for (const key of Object.keys(value).sort()) out[key] = sortValue(value[key]);
    return out;
  }
  return value;
}

function readJson(file) {
  return JSON.parse(fs.readFileSync(path.join(researchDir, file), 'utf8'));
}

function repairApplicability(s) {
  const a = { ...(s.applicability || {}) };
  let changed = false;
  const isNum = (v) => typeof v === 'number';

  // Case A: regions hold month numbers => the whole row slid one column to the left.
  if (Array.isArray(a.regions) && a.regions.length > 0 && a.regions.every(isNum)) {
    const months = a.regions;
    const regions = Array.isArray(a.aircraftTypes) ? a.aircraftTypes : ['ALL'];
    const weatherRequired = typeof a.months === 'string' ? a.months : a.weatherRequired ?? null;
    a.months = months;
    a.regions = regions;
    a.weatherRequired = weatherRequired;
    a.aircraftTypes = ['ALL'];
    changed = true;
  } else if (Array.isArray(a.aircraftTypes) && a.aircraftTypes.some((t) => !AIRCRAFT.has(t))) {
    // Case B: region codes in aircraftTypes while regions is the placeholder ['ALL'].
    const regionish = a.aircraftTypes.filter((t) => !AIRCRAFT.has(t));
    a.regions = regionish;
    a.aircraftTypes = ['ALL'];
    changed = true;
  }
  if (!Array.isArray(a.months) || a.months.some((m) => !MONTHS.includes(m))) {
    a.months = [...MONTHS];
    changed = true;
  }
  if (changed) note(s.id, 'applicability', `repaired to regions=${JSON.stringify(a.regions)} months=${JSON.stringify(a.months)} weatherRequired=${JSON.stringify(a.weatherRequired ?? null)}`);
  return a;
}

function repairEffects(s) {
  const effectsBySeverity = {};
  for (const [sev, effects] of Object.entries(s.effectsBySeverity || {})) {
    const { unmappedEffects, ...rest } = effects;
    if (unmappedEffects) {
      const flags = {};
      for (const [k, v] of Object.entries(unmappedEffects)) {
        if (FLAG_NAMES[k]) flags[FLAG_NAMES[k]] = true;
        else flags[k] = String(v);
        note(s.id, 'effects', `${sev}.unmappedEffects.${k} -> flags.${k}`);
      }
      rest.flags = flags;
    }
    effectsBySeverity[sev] = rest;
  }
  return effectsBySeverity;
}

function load() {
  const scenarios = [];
  for (const file of fs.readdirSync(researchDir).filter((f) => f.startsWith('ops-scenarios.') && f.endsWith('.json')).sort()) {
    for (const s of readJson(file).scenarios) scenarios.push(s);
  }
  const ids = new Set(scenarios.map((s) => s.id));
  if (ids.size !== scenarios.length) problems.push('duplicate scenario ids');

  const fixRef = (owner, ref) => {
    if (ids.has(ref)) return ref;
    if (Object.hasOwn(REF_FIXES, ref)) {
      const to = REF_FIXES[ref];
      note(owner, 'reference', to ? `${ref} -> ${to}` : `${ref} dropped (no such scenario)`);
      return to;
    }
    problems.push(`${owner}: unknown reference ${ref}`);
    return null;
  };

  const out = scenarios.map((s) => {
    const correlations = {};
    for (const key of ['causes', 'causedBy', 'excludes']) {
      correlations[key] = [...new Set((s.correlations?.[key] || []).map((r) => fixRef(s.id, r)).filter(Boolean))];
    }
    const override = RATE_BASIS_OVERRIDES[s.id];
    const rateBasis = override?.rateBasis || (s.dataStatus === 'SOURCED' ? 'SOURCED' : 'ESTIMATE');
    return {
      ...s,
      applicability: repairApplicability(s),
      effectsBySeverity: repairEffects(s),
      correlations,
      rateBasis,
      rateNote: override?.note || null
    };
  });

  const rules = readJson('ops-correlation-rules.json').rules.map((r) => {
    const multipliers = {};
    for (const [id, m] of Object.entries(r.multipliers || {})) {
      const to = fixRef(r.id, id);
      if (to) multipliers[to] = Math.max(multipliers[to] || 0, m);
    }
    return { ...r, multipliers };
  });

  // Validation: anything left here is a real defect the tool cannot repair.
  for (const s of out) {
    const sum = Object.values(s.severity || {}).reduce((a, b) => a + b, 0);
    if (Math.abs(sum - 1) > 0.011) problems.push(`${s.id}: severity weights sum to ${sum}`);
    const g = s.gameRate || {};
    if (!(g.realistic <= g.normal && g.normal <= g.frequent)) problems.push(`${s.id}: game rates not ordered`);
    for (const sev of Object.keys(s.severity || {})) {
      if (!s.effectsBySeverity[sev]) problems.push(`${s.id}: missing effects for ${sev}`);
    }
    if (s.applicability.aircraftTypes.some((t) => !AIRCRAFT.has(t))) problems.push(`${s.id}: bad aircraftTypes`);
  }

  return {
    asOf: readJson('ops-correlation-rules.json').asOf,
    scenarios: out,
    correlationRules: rules,
    delayBaselines: readJson('ops-delay-baselines.json'),
    regionalSeasonal: readJson('ops-regional-seasonal.json'),
    repairs
  };
}

const seed = load();
if (problems.length) {
  console.error(`build-ops-catalogue: ${problems.length} unrepairable problem(s):`);
  for (const p of problems) console.error(` - ${p}`);
  process.exit(1);
}

fs.mkdirSync(path.dirname(outFile), { recursive: true });
fs.writeFileSync(
  outFile,
  `/**\n * Generated by tools/build-ops-catalogue.mjs from docs/research/ops/*.json.\n * Do not edit by hand; edit the tool's repair tables or the research and re-run it.\n * \`repairs\` lists every automatic correction applied to the raw research.\n */\n\nexport const OPS_SCENARIOS_SEED = ${JSON.stringify(sortValue(seed), null, 2)};\n`,
  'utf8'
);
console.log(`build-ops-catalogue: ${seed.scenarios.length} scenarios, ${seed.repairs.length} repairs -> ${outFile}`);
