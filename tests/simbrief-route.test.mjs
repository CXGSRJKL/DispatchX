import test from 'node:test';
import assert from 'node:assert/strict';

import { normalizeSimBriefPayload, normalizeNavlog } from '../bridge/server.mjs';

// Made-up OFP sample in the real SimBrief v2 navlog shape
// (navlog.fix[]: ident, name, type, pos_lat, pos_long, stage, via_airway,
// is_sid_star, altitude_feet — names verified against the published
// simbrief-api TypeScript types, NavlogFix).
function sampleOfp() {
  return {
    general: { icao_airline: 'CPA', flight_number: '448', route: 'HKG DCT KHH', initial_altitude: '35000' },
    origin: { icao_code: 'VHHH' },
    destination: { icao_code: 'RCKH' },
    alternate: [{ icao_code: 'RCTP' }],
    navlog: {
      fix: [
        { ident: 'VHHH', name: 'Hong Kong Intl', type: 'APT', pos_lat: '22.3080', pos_long: '113.9185', stage: 'SID', via_airway: '', is_sid_star: '1', altitude_feet: '0' },
        { ident: 'TAMMI', name: 'TAMMI', type: 'FIX', pos_lat: '22.1500', pos_long: '114.8000', stage: 'SID', via_airway: '', is_sid_star: '1', altitude_feet: '5000' },
        { ident: 'PIVOX', name: 'PIVOX', type: 'FIX', pos_lat: '22.4500', pos_long: '117.0000', stage: '', via_airway: 'A470', is_sid_star: '0', altitude_feet: '35000' },
        { ident: 'KHH', name: 'Kaohsiung Intl', type: 'APT', pos_lat: '22.5770', pos_long: '120.3490', stage: 'STAR', via_airway: '', is_sid_star: '1', altitude_feet: '3000' },
        { ident: 'BROKEN', name: 'No position', type: 'FIX', pos_lat: '', pos_long: '', stage: '', via_airway: '', is_sid_star: '0', altitude_feet: '35000' }
      ]
    }
  };
}

test('normalizeSimBriefPayload passes navlog waypoints to the page', () => {
  const ofp = normalizeSimBriefPayload(sampleOfp());
  assert.equal(ofp.orig, 'VHHH');
  assert.equal(ofp.dest, 'RCKH');
  assert.equal(ofp.waypoints.length, 4, 'points with no usable position are dropped');
  assert.deepEqual(ofp.waypoints[0], {
    ident: 'VHHH', name: 'Hong Kong Intl', type: 'APT',
    lat: 22.308, lon: 113.9185, airway: '', altitudeFeet: 0, stage: 'SID', isSidStar: true
  });
  assert.equal(ofp.waypoints[2].ident, 'PIVOX');
  assert.equal(ofp.waypoints[2].airway, 'A470');
  assert.equal(ofp.waypoints[2].altitudeFeet, 35000);
  assert.equal(ofp.waypoints[2].isSidStar, false);
  assert.equal(ofp.waypoints[3].isSidStar, true, 'STAR point is part of a SID/STAR');
});

test('normalizeNavlog tolerates missing navlog data', () => {
  assert.deepEqual(normalizeNavlog({}), []);
  assert.deepEqual(normalizeNavlog({ navlog: {} }), []);
  assert.deepEqual(normalizeNavlog(null), []);
  const payload = normalizeSimBriefPayload({ general: {}, origin: {}, destination: {} });
  assert.deepEqual(payload.waypoints, []);
});
