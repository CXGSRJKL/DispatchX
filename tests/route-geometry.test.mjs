import test from 'node:test';
import assert from 'node:assert/strict';

import { unwrapLongitudes, curvedLinePoints, segmentMidpoint, routeLineCoordinates, airwaySegmentLabels } from '../ui/route-geometry.js';

test('unwrapLongitudes keeps a Pacific crossing continuous instead of wrapping the world', () => {
  const pts = unwrapLongitudes([[170, 10], [179, 12], [-179, 14], [-170, 16]]);
  assert.deepEqual(pts, [[170, 10], [179, 12], [181, 14], [190, 16]]);
  // Westbound crossing works the other way too.
  const west = unwrapLongitudes([[-170, 16], [-179, 14], [179, 12]]);
  assert.deepEqual(west, [[-170, 16], [-179, 14], [-181, 12]]);
  // Ordinary short hops are untouched.
  assert.deepEqual(unwrapLongitudes([[114, 22], [120, 22]]), [[114, 22], [120, 22]]);
});

test('routeLineCoordinates preserves order and unwraps', () => {
  const coords = routeLineCoordinates([
    { ident: 'A', lat: 35, lon: 139 },
    { ident: 'B', lat: 37, lon: 179 },
    { ident: 'C', lat: 38, lon: -175 }
  ]);
  assert.deepEqual(coords, [[139, 35], [179, 37], [185, 38]]);
});

test('curvedLinePoints bulges sideways and crosses the antimeridian the short way', () => {
  const curve = curvedLinePoints([175, 0], [-175, 0], { segments: 10, bulge: 0.2 });
  assert.equal(curve.length, 11);
  assert.deepEqual(curve[0], [175, 0]);
  assert.deepEqual(curve[curve.length - 1], [185, 0], 'end is unwrapped past 180, not wrapped back');
  const mid = curve[5];
  assert.ok(Math.abs(mid[1]) > 0.5, `midpoint bulges off the straight line (lat ${mid[1]})`);
  // Steps between successive points stay small: no world-spanning segment.
  for (let i = 1; i < curve.length; i += 1) {
    assert.ok(Math.abs(curve[i][0] - curve[i - 1][0]) < 5, 'no jump across the map');
  }
  const otherSide = curvedLinePoints([175, 0], [-175, 0], { segments: 10, bulge: 0.2, side: -1 });
  assert.ok(otherSide[5][1] * mid[1] < 0, 'opposite side bulges the other way (for out-and-return legs)');
});

test('segmentMidpoint unwraps before averaging', () => {
  assert.deepEqual(segmentMidpoint([179, 10], [-179, 10]), [180, 10]);
});

test('airwaySegmentLabels labels each segment with the airway it was reached by', () => {
  const labels = airwaySegmentLabels([
    { ident: 'VHHH', lat: 22.3, lon: 113.9, airway: '' },
    { ident: 'TAMMI', lat: 22.1, lon: 114.8, airway: '' },
    { ident: 'PIVOX', lat: 22.4, lon: 117.0, airway: 'A470' },
    { ident: 'KHH', lat: 22.6, lon: 120.3, airway: 'A470' }
  ]);
  assert.equal(labels.length, 2);
  assert.deepEqual(labels.map((l) => [l.from, l.to, l.airway]), [
    ['TAMMI', 'PIVOX', 'A470'],
    ['PIVOX', 'KHH', 'A470']
  ]);
  assert.deepEqual(labels[0].coordinates, [(114.8 + 117.0) / 2, (22.1 + 22.4) / 2]);
  assert.deepEqual(airwaySegmentLabels([]), []);
});
