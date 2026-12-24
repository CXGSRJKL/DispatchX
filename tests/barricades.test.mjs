import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { BARRICADE_TITLE, DEFAULT_OUTPUT, OBJECT_TITLES, buildPackage } from '../tools/build-barricades.mjs';
import { SCENE_MODELS } from '../bridge/scene-objects.mjs';

const files = buildPackage();
const find = (ending) => [...files].find(([name]) => name.endsWith(ending))[1];

test('the package in the repository is what the generator makes', () => {
  for (const [name, bytes] of files) assert.ok(bytes.equals(fs.readFileSync(path.join(DEFAULT_OUTPUT, name))), `${name}: run npm run build:barricades`);
});

test('the file list the sim reads has every file with its exact size', () => {
  const { content } = JSON.parse(find('layout.json').toString());
  const expected = [...files].filter(([name]) => !['layout.json', 'manifest.json'].includes(name)).map(([name, bytes]) => [name, bytes.length]);
  assert.deepEqual(content.map((f) => [f.path, f.size]), expected);
  assert.match(JSON.parse(find('manifest.json').toString()).package_version, /^\d+\.\d+\.\d+$/);
});

test('closures ask for the barricade by the title in its sim.cfg', () => {
  assert.match(find('sim.cfg').toString(), new RegExp(`^title=${BARRICADE_TITLE}\\r?$`, 'm'));
  assert.equal(SCENE_MODELS.BARRIER[0], BARRICADE_TITLE);
  const titles = [...files].filter(([name]) => name.endsWith('sim.cfg')).map(([, bytes]) => /^title=(.+?)\r?$/m.exec(bytes.toString())[1]);
  assert.deepEqual(titles, OBJECT_TITLES);
  const asked = Object.values(SCENE_MODELS).flat().filter((t) => t.startsWith('DispatchX'));
  assert.deepEqual([...asked].sort(), [...OBJECT_TITLES].sort(), 'every model is used and every name exists');
});

for (const [name] of [...files].filter(([n]) => n.endsWith('.gltf'))) {
  test(`${name.split('/').pop()} is a valid sim mesh standing on the ground`, () => {
    const gltf = JSON.parse(files.get(name).toString());
    const bin = files.get(name.replace('.gltf', '.bin'));
    assert.equal(gltf.buffers[0].byteLength, bin.length);
    const [vertexView, indexView] = gltf.bufferViews;
    assert.equal(vertexView.byteLength + indexView.byteLength, bin.length);
    const low = [Infinity, Infinity, Infinity];
    const high = [-Infinity, -Infinity, -Infinity];
    for (const { primitives: [part] } of gltf.meshes) {
      const [positions, normals, indices] = [part.attributes.POSITION, part.attributes.NORMAL, part.indices].map((i) => gltf.accessors[i]);
      assert.equal(indices.count, part.extras.ASOBO_primitive.PrimitiveCount * 3);
      const corner = (k) => {
        const i = bin.readUInt16LE(indexView.byteOffset + indices.byteOffset + k * 2);
        assert.ok(i < positions.count);
        const at = i * vertexView.byteStride;
        return {
          p: [0, 4, 8].map((o) => bin.readFloatLE(at + positions.byteOffset + o)),
          n: [0, 1, 2].map((o) => bin.readInt8(at + normals.byteOffset + o))
        };
      };
      for (let k = 0; k < indices.count; k += 3) {
        const [a, b, c] = [corner(k), corner(k + 1), corner(k + 2)];
        const [u, v] = [b.p.map((x, i) => x - a.p[i]), c.p.map((x, i) => x - a.p[i])];
        const facing = (u[1] * v[2] - u[2] * v[1]) * a.n[0] + (u[2] * v[0] - u[0] * v[2]) * a.n[1] + (u[0] * v[1] - u[1] * v[0]) * a.n[2];
        assert.ok(facing < 0, 'corner order the sim expects, or the face would be invisible');
        for (const { p } of [a, b, c]) p.forEach((x, i) => { low[i] = Math.min(low[i], x); high[i] = Math.max(high[i], x); });
      }
    }
    const box = gltf.asset.extensions.ASOBO_asset_optimized;
    assert.deepEqual([box.BoundingBoxMin, box.BoundingBoxMax], [low, high]);
    assert.ok(Math.abs(low[1]) < 1e-6 && high[1] < 9);
    if (!name.includes('Barricade')) return;
    assert.ok(high[2] - low[2] > 4.7 && high[2] - low[2] <= 5.001, 'fits the 5 m spacing of a row');
    assert.ok(high[0] - low[0] < 0.6);
  });
}
