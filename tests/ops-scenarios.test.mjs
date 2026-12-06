import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

import {
  OPS_SCENARIOS,
  OPS_BUDGET,
  OPS_CORRELATION_RULES,
  OPS_NON_EVENT_IDS,
  getOpsScenario,
  regionsForRoute,
  scenarioApplies,
  applicableOpsScenarios,
  activeCorrelationRules,
  opsEventRates
} from '../data/ops-scenarios.js';
import { OPS_SCENARIOS_SEED } from '../data/generated/ops-scenarios.seed.js';

const ids = new Set(OPS_SCENARIOS.map((s) => s.id));
const sum = (rates) => rates.reduce((a, r) => a + r.rate, 0);

test('Ops catalogue: 44 scenarios, valid structure, no dangling references', () => {
  assert.equal(OPS_SCENARIOS.length, 44);
  assert.equal(ids.size, 44);
  for (const s of OPS_SCENARIOS) {
    assert.ok(Math.abs(Object.values(s.severity).reduce((a, b) => a + b, 0) - 1) < 0.011, `${s.id} severity`);
    for (const sev of Object.keys(s.severity)) assert.ok(s.effectsBySeverity[sev], `${s.id} effects ${sev}`);
    assert.ok(s.gameRate.realistic <= s.gameRate.normal && s.gameRate.normal <= s.gameRate.frequent, `${s.id} rates ordered`);
    assert.ok(s.applicability.aircraftTypes.every((t) => ['ALL', 'A21N'].includes(t)), `${s.id} aircraftTypes`);
    assert.ok(s.applicability.months.every((m) => Number.isInteger(m) && m >= 1 && m <= 12), `${s.id} months`);
    for (const key of ['causes', 'causedBy', 'excludes']) {
      for (const ref of s.correlations[key]) assert.ok(ids.has(ref), `${s.id}.${key} -> ${ref}`);
    }
  }
  for (const rule of OPS_CORRELATION_RULES) {
    for (const id of Object.keys(rule.multipliers)) assert.ok(ids.has(id), `${rule.id} -> ${id}`);
  }
});

test('Ops catalogue: shifted research fields are repaired and every repair is recorded', () => {
  const typhoon = getOpsScenario('WX_TYPHOON_CLOSURE').applicability;
  assert.deepEqual(typhoon.months, [6, 7, 8, 9, 10]);
  assert.deepEqual(typhoon.regions, ['HKG', 'TW', 'PH', 'CN_SOUTH', 'JP']);
  assert.equal(typhoon.weatherRequired, 'TYPHOON');
  assert.deepEqual(getOpsScenario('WX_ICE_DEICING').applicability.months, [12, 1, 2, 3]);
  assert.deepEqual(getOpsScenario('ATC_MILITARY_FLOW_CN').applicability.regions, ['CN_SOUTH', 'CN_EAST', 'CN_CENTRAL', 'CN_NORTH', 'CN_SW']);
  const repaired = new Set(OPS_SCENARIOS_SEED.repairs.filter((r) => r.kind === 'applicability').map((r) => r.id));
  for (const id of ['WX_TYPHOON_CLOSURE', 'WX_LOW_VIS_CAT23', 'WX_ICE_DEICING', 'WX_VOLCANIC_ASH', 'ATC_MILITARY_FLOW_CN', 'ATC_CURFEW_NOISE']) {
    assert.ok(repaired.has(id), `${id} repair recorded`);
  }
  assert.deepEqual(getOpsScenario('TECH_AVIONICS_ADIRU').effectsBySeverity.moderate.flags, { noAutoland: true });
  assert.equal(getOpsScenario('MED_UNRULY_PASSENGER').effectsBySeverity.moderate.flags.policeOnArrival, true);
});

test('Ops catalogue: rate provenance is honest about derived and limit-based figures', () => {
  assert.equal(getOpsScenario('TECH_ENGINE_IFSD').rateBasis, 'REGULATORY_LIMIT');
  assert.equal(getOpsScenario('OTHER_LATE_INBOUND_ROTATION').rateBasis, 'DERIVED');
  assert.equal(getOpsScenario('WX_TYPHOON_CLOSURE').rateBasis, 'SOURCED_UNVERIFIED');
  assert.equal(getOpsScenario('APT_TUG_GPU_FAULT').rateBasis, 'ESTIMATE');
});

test('Ops applicability: seasonal and regional gates', () => {
  const hkgNrt = regionsForRoute('VHHH', 'RJAA');
  assert.deepEqual(hkgNrt.sort(), ['ALL', 'HKG', 'JP']);
  const typhoon = getOpsScenario('WX_TYPHOON_CLOSURE');
  assert.equal(scenarioApplies(typhoon, { regions: hkgNrt, month: 8 }), true);
  assert.equal(scenarioApplies(typhoon, { regions: hkgNrt, month: 2 }), false, 'not in winter');
  assert.equal(scenarioApplies(typhoon, { regions: regionsForRoute('VHHH', 'WSSS'), month: 8 }), true, 'HKG end is enough');
  assert.equal(scenarioApplies(typhoon, { regions: regionsForRoute('WSSS', 'WMKK'), month: 8 }), false, 'SG/MY only');
  assert.equal(scenarioApplies(typhoon, { regions: hkgNrt, month: 8, weather: ['CLEAR'] }), false, 'live weather can veto');
  assert.equal(scenarioApplies(typhoon, { regions: hkgNrt, month: 8, weather: ['TYPHOON'] }), true);
  const ice = getOpsScenario('WX_ICE_DEICING');
  assert.equal(scenarioApplies(ice, { regions: regionsForRoute('VHHH', 'WSSS'), month: 1 }), false, 'no de-icing between HKG and SIN');
  assert.ok(applicableOpsScenarios({ hook: 'PREFLIGHT' }).every((s) => s.hooks.includes('PREFLIGHT')));
  assert.equal(scenarioApplies(typhoon, {}), true, 'empty context ignores all gates');
});

test('Ops correlation: seasonal hazards and knock-on rules', () => {
  const summer = activeCorrelationRules({ regions: ['HKG'], month: 7 }).map((r) => r.id);
  assert.ok(summer.includes('CORR_TYPHOON_SEASON'));
  assert.ok(!summer.includes('CORR_WINTER_ICE'));
  assert.ok(!activeCorrelationRules({ regions: ['HKG'], month: 7 }).some((r) => r.trigger.event));
  const late = activeCorrelationRules({ regions: ['HKG'], month: 3, firedEvents: ['OTHER_LATE_INBOUND_ROTATION'] }).map((r) => r.id);
  assert.ok(late.includes('CORR_LATE_INBOUND'));

  const ctx = { regions: regionsForRoute('VHHH', 'RJAA'), month: 8, aircraftType: 'A21N' };
  const off = { ...ctx, month: 2 };
  const peak = opsEventRates(ctx, 'realistic').rates.find((r) => r.id === 'WX_TYPHOON_CLOSURE');
  assert.ok(peak.multiplier >= 4, 'typhoon season multiplies typhoon closures');
  assert.equal(opsEventRates(off, 'realistic').rates.some((r) => r.id === 'WX_TYPHOON_CLOSURE'), false);
});

test('Ops budget: total expected events per flight is capped, relative weights are kept, off is empty', () => {
  const ctx = { regions: regionsForRoute('VHHH', 'ZBAA'), month: 1, aircraftType: 'A21N' };
  const normal = opsEventRates(ctx, 'normal');
  const frequent = opsEventRates(ctx, 'frequent');
  assert.ok(normal.totalBeforeBudget > OPS_BUDGET.expectedEventsPerFlight.normal * 3, 'research rates alone would flood the player');
  assert.ok(Math.abs(sum(normal.rates) - OPS_BUDGET.expectedEventsPerFlight.normal) < 0.01);
  assert.ok(Math.abs(sum(frequent.rates) - OPS_BUDGET.expectedEventsPerFlight.frequent) < 0.01);
  assert.ok(normal.budgetScale < 1 && normal.budgetScale > 0);

  // Same scale for every scenario => ratios preserved
  const a = normal.rates.find((r) => r.id === 'ATC_HOLDING_CONGESTION');
  const b = normal.rates.find((r) => r.id === 'MED_INFLIGHT_EMERGENCY');
  const raw = (id) => getOpsScenario(id).gameRate.normal;
  assert.ok(Math.abs(a.rate / b.rate - raw('ATC_HOLDING_CONGESTION') * a.multiplier / (raw('MED_INFLIGHT_EMERGENCY') * b.multiplier)) < 0.01);

  assert.deepEqual(opsEventRates(ctx, 'off').rates, []);
  assert.equal(opsEventRates(ctx, 'bogus').budgetScale, normal.budgetScale, 'unknown frequency falls back to normal');
  for (const id of OPS_NON_EVENT_IDS) assert.ok(!normal.rates.some((r) => r.id === id), `${id} is an advisory, not an event`);
  // Realistic is never inflated beyond the real-world rate except by correlation multipliers
  const med = opsEventRates(ctx, 'realistic').rates.find((r) => r.id === 'MED_INFLIGHT_EMERGENCY');
  assert.equal(med.rate, getOpsScenario('MED_INFLIGHT_EMERGENCY').realWorldRate.value);
});

test('Ops build tool: regenerating from the research reproduces the committed seed and rejects broken input', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dispatchx-ops-'));
  const out = path.join(tmp, 'seed.js');
  const run = spawnSync(process.execPath, ['tools/build-ops-catalogue.mjs', 'docs/research/ops', out], { encoding: 'utf8' });
  assert.equal(run.status, 0, run.stderr);
  assert.equal(
    fs.readFileSync(out, 'utf8').replace(/\r\n/g, '\n'),
    fs.readFileSync('data/generated/ops-scenarios.seed.js', 'utf8').replace(/\r\n/g, '\n')
  );

  // A research copy with an unknown correlation id must fail loudly, not be written
  const bad = path.join(tmp, 'ops');
  fs.cpSync('docs/research/ops', bad, { recursive: true });
  const file = path.join(bad, 'ops-scenarios.technical.json');
  const j = JSON.parse(fs.readFileSync(file, 'utf8'));
  j.scenarios[0].correlations.causes.push('NOT_A_SCENARIO');
  fs.writeFileSync(file, JSON.stringify(j));
  const fail = spawnSync(process.execPath, ['tools/build-ops-catalogue.mjs', bad, path.join(tmp, 'bad.js')], { encoding: 'utf8' });
  assert.equal(fail.status, 1);
  assert.match(fail.stderr, /NOT_A_SCENARIO/);
  assert.equal(fs.existsSync(path.join(tmp, 'bad.js')), false);
});
