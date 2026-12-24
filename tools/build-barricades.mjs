/**
 * Builds the MSFS 2024 package with the barricades, vehicles and work-site objects used for NOTAM closures.
 *
 *   node tools/build-barricades.mjs [output folder]     default: msfs/dispatchx-barricades
 *
 * The shapes are made here from scratch, so neither the MSFS SDK nor a 3D program is needed. One
 * barricade object is a linked pair, one orange and one white unit, 4.9 m long along its own forward axis.
 */
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const BARRICADE_TITLE = 'DispatchX Barricade Pair';
export const DEFAULT_OUTPUT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'msfs', 'dispatchx-barricades');

const VERTEX_BYTES = 36;
// A fixed date keeps rebuilt files identical. Written as text: the number is too long for JavaScript.
const FILE_DATE = '134113536000000000';

const plastic = (color, roughness = 0.55) => ({ pbrMetallicRoughness: { baseColorFactor: [...color, 1], metallicFactor: 0, roughnessFactor: roughness } });
const MATERIALS = {
  orangeBody: plastic([0.82, 0.085, 0.012]),
  whiteBody: plastic([0.72, 0.72, 0.7]),
  orangeStripe: plastic([0.9, 0.11, 0.008], 0.3),
  whiteStripe: plastic([0.86, 0.86, 0.86], 0.3),
  rubber: plastic([0.02, 0.02, 0.02], 0.8),
  lampBase: plastic([0.75, 0.4, 0.015]),
  lampLens: { ...plastic([0.45, 0.004, 0.004], 0.2), emissiveFactor: [400, 6, 4], extensions: { ASOBO_material_emissive: {} } },
  orangeFlag: plastic([0.88, 0.075, 0.015], 0.9),
  whiteFlag: plastic([0.78, 0.78, 0.78], 0.9),
  machine: plastic([0.8, 0.36, 0.008], 0.45),
  airsideYellow: plastic([0.88, 0.5, 0.008], 0.3),
  checkBlack: plastic([0.012, 0.012, 0.012], 0.35),
  checkWhite: plastic([0.8, 0.8, 0.8], 0.35),
  headlamp: plastic([0.6, 0.62, 0.64], 0.1),
  tailLamp: plastic([0.35, 0.006, 0.006], 0.2),
  amberLens: { ...plastic([0.8, 0.28, 0.005], 0.2), emissiveFactor: [500, 170, 4], extensions: { ASOBO_material_emissive: {} } },
  steel: plastic([0.09, 0.095, 0.1], 0.6),
  glass: plastic([0.015, 0.02, 0.025], 0.08),
  concrete: plastic([0.42, 0.41, 0.38], 0.9),
  gravel: plastic([0.2, 0.155, 0.11], 1),
  timber: plastic([0.4, 0.25, 0.11], 0.9),
  trousers: plastic([0.02, 0.03, 0.07], 0.9),
  vest: plastic([0.9, 0.2, 0.01], 0.8),
  skin: plastic([0.45, 0.24, 0.15], 0.7),
  helmet: plastic([0.85, 0.6, 0.02], 0.35),
  floodLens: { ...plastic([0.8, 0.8, 0.78], 0.2), emissiveFactor: [6000, 5700, 5200], extensions: { ASOBO_material_emissive: {} } }
};

// ---------- Shapes (metres: x across the row, y up, z along the row) ----------

const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const unit = (a) => { const l = Math.hypot(...a) || 1; return a.map((v) => v / l); };

function createMesh() {
  const parts = {};
  /** Convex polygon. `normals` is one outward normal, or one per corner for rounded shapes. */
  function face(material, corners, normals) {
    const each = Array.isArray(normals[0]) ? normals : corners.map(() => normals);
    const list = (parts[material] ??= []);
    for (let i = 1; i + 1 < corners.length; i += 1) {
      let tri = [0, i, i + 1];
      const g = cross(sub(corners[tri[1]], corners[0]), sub(corners[tri[2]], corners[0]));
      if (Math.hypot(...g) < 1e-9) continue;
      // The sim's own mesh format lists corners the opposite way round from standard glTF.
      if (dot(g, each[0]) > 0) tri = [0, i + 1, i];
      for (const k of tri) list.push({ p: corners[k], n: unit(each[k]) });
    }
  }
  function box(material, [x0, x1], [y0, y1], [z0, z1]) {
    face(material, [[x0, y0, z0], [x0, y1, z0], [x0, y1, z1], [x0, y0, z1]], [-1, 0, 0]);
    face(material, [[x1, y0, z0], [x1, y1, z0], [x1, y1, z1], [x1, y0, z1]], [1, 0, 0]);
    face(material, [[x0, y1, z0], [x1, y1, z0], [x1, y1, z1], [x0, y1, z1]], [0, 1, 0]);
    face(material, [[x0, y0, z0], [x1, y0, z0], [x1, y1, z0], [x0, y1, z0]], [0, 0, -1]);
    face(material, [[x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1]], [0, 0, 1]);
  }
  /** Upright round post, narrowing from r0 to r1, closed on top. */
  function post(material, [x, z], [y0, y1], r0, r1, sides) {
    const at = (i, r, y) => { const a = (i / sides) * 2 * Math.PI; return [x + Math.cos(a) * r, y, z + Math.sin(a) * r]; };
    const out = (i) => { const a = (i / sides) * 2 * Math.PI; return unit([Math.cos(a), (r0 - r1) / (y1 - y0), Math.sin(a)]); };
    for (let i = 0; i < sides; i += 1) {
      face(material, [at(i, r0, y0), at(i + 1, r0, y0), at(i + 1, r1, y1), at(i, r1, y1)], [out(i), out(i + 1), out(i + 1), out(i)]);
    }
    face(material, Array.from({ length: sides }, (_, i) => at(i, r1, y1)), [0, 1, 0]);
  }
  /** Round bar between any two points, closed at both ends. */
  function tube(material, a, b, r0, r1, sides) {
    const axis = unit(sub(b, a));
    const u = unit(cross(Math.abs(axis[1]) > 0.9 ? [1, 0, 0] : [0, 1, 0], axis));
    const v = cross(axis, u);
    const dir = (i) => { const t = (i / sides) * 2 * Math.PI; return u.map((c, k) => c * Math.cos(t) + v[k] * Math.sin(t)); };
    const at = (c, i, r) => dir(i).map((d, k) => c[k] + d * r);
    for (let i = 0; i < sides; i += 1) face(material, [at(a, i, r0), at(a, i + 1, r0), at(b, i + 1, r1), at(b, i, r1)], [dir(i), dir(i + 1), dir(i + 1), dir(i)]);
    face(material, Array.from({ length: sides }, (_, i) => at(a, i, r0)), axis.map((c) => -c));
    face(material, Array.from({ length: sides }, (_, i) => at(b, i, r1)), axis);
  }
  /** Square bar between two points: `w` wide sideways, `h` high. */
  function beam(material, a, b, w, h) {
    const axis = unit(sub(b, a));
    const u = unit(cross(Math.abs(axis[1]) > 0.98 ? [0, 0, 1] : [0, 1, 0], axis));
    const v = cross(axis, u);
    const at = (c, i, j) => c.map((q, k) => q + u[k] * i * (w / 2) + v[k] * j * (h / 2));
    const around = [[-1, -1], [1, -1], [1, 1], [-1, 1]];
    const out = [v.map((c) => -c), u, v, u.map((c) => -c)];
    around.forEach(([i, j], k) => {
      const [m, n] = around[(k + 1) % 4];
      face(material, [at(a, i, j), at(a, m, n), at(b, m, n), at(b, i, j)], out[k]);
    });
    face(material, around.map(([i, j]) => at(a, i, j)), axis.map((c) => -c));
    face(material, around.map(([i, j]) => at(b, i, j)), axis);
  }
  /** Rounded cap or ball: rings from `low` to `high` (-1 bottom, 1 top) of a sphere. */
  function ball(material, [x, y, z], r, sides, low = -1, high = 1) {
    const rings = Math.max(2, Math.round((sides / 2) * ((high - low) / 2)));
    const dir = (i, j) => { const h = low + ((high - low) * j) / rings; const s = Math.sqrt(Math.max(0, 1 - h * h)); const t = (i / sides) * 2 * Math.PI; return [Math.cos(t) * s, h, Math.sin(t) * s]; };
    const at = (d) => [x + d[0] * r, y + d[1] * r, z + d[2] * r];
    for (let j = 0; j < rings; j += 1) for (let i = 0; i < sides; i += 1) {
      const d = [dir(i, j), dir(i + 1, j), dir(i + 1, j + 1), dir(i, j + 1)];
      face(material, [at(d[0]), at(d[1]), at(d[2])], [d[0], d[1], d[2]]);
      face(material, [at(d[0]), at(d[2]), at(d[3])], [d[0], d[2], d[3]]);
    }
  }
  return { parts, face, box, post, tube, beam, ball };
}

/** Keep the part of a convex polygon where `value(corner)` is not negative. */
function clip(corners, value) {
  const kept = [];
  corners.forEach((a, i) => {
    const b = corners[(i + 1) % corners.length];
    const [va, vb] = [value(a), value(b)];
    if (va >= 0) kept.push(a);
    if ((va < 0) !== (vb < 0)) kept.push(a.map((v, k) => v + (b[k] - v) * (va / (va - vb))));
  });
  return kept;
}

const LENGTH = 2.4;
const TOP = 0.25;
// Outline of one side from the lower lip to the top edge: [distance from the middle, height].
const OUTLINE = [[0.15, 0.055], [0.15, 0.08], [0.092, 0.22], [0.07, TOP]];

function addBarricade(mesh, middleZ, body, flag, detailed) {
  const { face, box, post } = mesh;
  const [z0, z1] = [middleZ - LENGTH / 2, middleZ + LENGTH / 2];

  for (const side of [1, -1]) {
    for (let i = 1; i < OUTLINE.length; i += 1) {
      const [[xa, ya], [xb, yb]] = [OUTLINE[i - 1], OUTLINE[i]];
      face(body, [[side * xa, ya, z0], [side * xb, yb, z0], [side * xb, yb, z1], [side * xa, ya, z1]], unit([side * (yb - ya), xa - xb, 0]));
    }
    // Diagonal reflective stripes on the sloped side, cut so neighbours share an edge.
    const [[xa, ya], [xb, yb]] = [OUTLINE[1], OUTLINE[2]];
    const normal = unit([side * (yb - ya), xa - xb, 0]);
    const slope = Math.hypot(xb - xa, yb - ya);
    const [low, high, half, stripe] = [0.012, slope - 0.012, 1.06, 0.2];
    const onPanel = ([z, s]) => {
      const t = s / slope;
      return [side * (xa + (xb - xa) * t) + normal[0] * 0.002, ya + (yb - ya) * t + normal[1] * 0.002, middleZ + z];
    };
    for (let k = -7; k < 7; k += 1) {
      const start = k * stripe;
      let shape = [[start, low], [start + stripe, low], [start + stripe + (high - low), high], [start + (high - low), high]];
      shape = clip(clip(shape, (c) => c[0] + half), (c) => half - c[0]);
      if (shape.length > 2) face(k % 2 ? 'whiteStripe' : 'orangeStripe', shape.map(onPanel), normal);
    }
  }
  face(body, [[-OUTLINE[3][0], TOP, z0], [OUTLINE[3][0], TOP, z0], [OUTLINE[3][0], TOP, z1], [-OUTLINE[3][0], TOP, z1]], [0, 1, 0]);
  const end = [...OUTLINE.map(([x, y]) => [x, y]), ...[...OUTLINE].reverse().map(([x, y]) => [-x, y])];
  face(body, end.map(([x, y]) => [x, y, z0]), [0, 0, -1]);
  face(body, end.map(([x, y]) => [x, y, z1]), [0, 0, 1]);

  // Feet, with the two openings for a forklift between them.
  for (const [a, b] of detailed ? [[-1.2, -0.66], [-0.36, 0.36], [0.66, 1.2]] : [[-1.2, 1.2]]) {
    box(body, [-0.15, 0.15], [0, 0.055], [middleZ + a, middleZ + b]);
  }
  for (const z of [middleZ - 0.95, middleZ + 0.95]) {
    const sides = detailed ? 14 : 6;
    post('lampBase', [0, z], [TOP, TOP + 0.04], 0.056, 0.05, sides);
    post('lampLens', [0, z], [TOP + 0.04, TOP + 0.13], 0.043, 0.041, sides);
    post('lampLens', [0, z], [TOP + 0.13, TOP + 0.155], 0.041, 0.022, sides);
  }
  if (detailed) {
    post('rubber', [0, middleZ + 0.5], [TOP, TOP + 0.014], 0.036, 0.032, 12);
    for (const z of [z0 - 0.05, z1]) box('rubber', [-0.035, 0.035], [0.09, 0.17], [z, z + 0.05]);
  }

  // Flag on a thin pole, turned out of the row and slightly rippled.
  const [poleZ, poleTop, size, turn] = [middleZ - 0.12, TOP + 0.8, 0.5, 0.6];
  post('whiteBody', [0, poleZ], [TOP, poleTop], 0.009, 0.008, detailed ? 6 : 3);
  const steps = detailed ? 8 : 2;
  const cloth = (u, v) => {
    const ripple = 0.045 * u * Math.sin(u * 7 + v * 1.5);
    const out = u * size;
    return [Math.sin(turn) * out + Math.cos(turn) * ripple, poleTop - 0.01 - v * size - 0.07 * u * u, poleZ + Math.cos(turn) * out - Math.sin(turn) * ripple];
  };
  for (let i = 0; i < steps; i += 1) {
    const [u0, u1] = [i / steps, (i + 1) / steps];
    const quad = [cloth(u0, 0), cloth(u1, 0), cloth(u1, 1), cloth(u0, 1)];
    const normal = unit(cross(sub(quad[1], quad[0]), sub(quad[3], quad[0])));
    face(flag, quad, normal);
    face(flag, quad, normal.map((v) => -v));
  }
}

function buildBarricade(mesh, detailed) {
  const offset = LENGTH / 2 + 0.05;
  addBarricade(mesh, -offset, 'orangeBody', 'whiteFlag', detailed);
  addBarricade(mesh, offset, 'whiteBody', 'orangeFlag', detailed);
}

const MAST_TOP = 8.2;

/** Trailer with an 8 m mast and four lamps that face the front. */
function buildLightTower({ box, tube, beam, face }, detailed) {
  const sides = detailed ? 14 : 6;
  box('machine', [-0.62, 0.62], [0.5, 1.3], [-1.1, 0.7]);
  box('steel', [-0.66, 0.66], [0.42, 0.5], [-1.15, 0.75]);
  box('steel', [-0.5, 0.5], [1.3, 1.36], [-1, 0.6]);
  for (const x of [-1, 1]) {
    tube('rubber', [x * 0.68, 0.33, -0.2], [x * 0.9, 0.33, -0.2], 0.33, 0.33, sides);
    for (const z of [-1, 0.6]) {
      beam('steel', [x * 0.6, 0.46, z], [x * 1.35, 0.46, z], 0.07, 0.07);
      tube('steel', [x * 1.35, 0, z], [x * 1.35, 0.5, z], 0.05, 0.03, detailed ? 8 : 4);
      box('steel', [x * 1.35 - 0.12, x * 1.35 + 0.12], [0, 0.03], [z - 0.12, z + 0.12]);
    }
  }
  beam('steel', [0, 0.46, -1.1], [0, 0.46, -2.2], 0.08, 0.08);
  [[1.3, 3.8, 0.17], [3.8, 6.1, 0.13], [6.1, MAST_TOP, 0.09]].forEach(([a, b, w]) => beam('steel', [0, a, -0.2], [0, b, -0.2], w, w));
  beam('steel', [-1.15, MAST_TOP, -0.2], [1.15, MAST_TOP, -0.2], 0.08, 0.08);
  for (const x of [-0.95, -0.33, 0.33, 0.95]) {
    // Lamp housing tilted down towards the work, with the glowing glass on its front.
    const [back, front] = [[x, MAST_TOP + 0.06, -0.16], [x, MAST_TOP - 0.03, 0.02]];
    beam('steel', back, front, 0.5, 0.36);
    const ahead = unit(sub(front, back));
    const up = cross(ahead, [1, 0, 0]);
    const at = (i, j) => front.map((c, k) => c + ahead[k] * 0.004 + (k === 0 ? i * 0.22 : 0) + up[k] * j * 0.15);
    face('floodLens', [at(-1, -1), at(1, -1), at(1, 1), at(-1, 1)], ahead);
  }
}

/** Crawler excavator with its bucket on the ground, front towards +z. */
function buildExcavator({ box, tube, beam }, detailed) {
  const sides = detailed ? 12 : 6;
  const back = -2;
  for (const x of [-1.2, 1.2]) {
    box('rubber', [x - 0.28, x + 0.28], [0, 0.84], [back - 1.55, back + 1.55]);
    for (const z of [back - 1.55, back + 1.55]) tube('rubber', [x - 0.28, 0.42, z], [x + 0.28, 0.42, z], 0.42, 0.42, sides);
    if (detailed) for (let i = -2; i <= 2; i += 1) tube('steel', [x - 0.3, 0.38, back + i * 0.62], [x + 0.3, 0.38, back + i * 0.62], 0.2, 0.2, 10);
  }
  box('steel', [-0.95, 0.95], [0.4, 0.75], [back - 0.9, back + 0.9]);
  tube('steel', [0, 0.75, back], [0, 1.05, back], 0.7, 0.7, sides);
  box('machine', [-1.3, 1.3], [1.05, 1.95], [back - 1.9, back + 0.8]);
  box('machine', [-0.2, 1.25], [1.95, 2.25], [back - 1.6, back + 0.1]);
  box('steel', [-1.32, 1.32], [1.05, 1.85], [back - 2.35, back - 1.9]);
  box('machine', [-1.28, -0.28], [1.95, 2.05], [back - 0.35, back + 1.3]);
  box('glass', [-1.25, -0.31], [2.05, 2.92], [back - 0.3, back + 1.25]);
  box('machine', [-1.3, -0.26], [2.92, 3.02], [back - 0.37, back + 1.32]);
  if (detailed) for (const x of [-1.25, -0.31]) for (const z of [back - 0.3, back + 1.25]) beam('machine', [x, 2, z], [x, 2.95, z], 0.07, 0.07);
  const [root, knee, wrist] = [[0.35, 1.6, back + 0.7], [0.35, 4.3, back + 3.4], [0.35, 1.35, back + 5.5]];
  const bend = [0.35, 3.7, back + 1.7];
  beam('machine', root, bend, 0.36, 0.5);
  beam('machine', bend, knee, 0.34, 0.44);
  beam('machine', [0.35, 4.75, back + 2.95], wrist, 0.28, 0.34);
  tube('steel', [0.35, 1.35, back + 1.2], [0.35, 3.35, back + 2.35], 0.08, 0.06, sides);
  tube('steel', [0.35, 4.02, back + 2], [0.35, 4.72, back + 2.95], 0.07, 0.05, sides);
  beam('steel', wrist, [0.35, 0.45, back + 5.55], 0.95, 0.75);
  beam('steel', [0.35, 0.62, back + 5.3], [0.35, 0.12, back + 4.7], 0.95, 0.24);
}

function addCone({ box, post }, x, z, detailed) {
  const sides = detailed ? 12 : 5;
  box('rubber', [x - 0.2, x + 0.2], [0, 0.04], [z - 0.2, z + 0.2]);
  post('orangeBody', [x, z], [0.04, 0.34], 0.15, 0.095, sides);
  post('whiteStripe', [x, z], [0.34, 0.52], 0.095, 0.062, sides);
  post('orangeBody', [x, z], [0.52, 0.74], 0.062, 0.022, sides);
}

/** Heap of gravel, stacked concrete pipes, a loaded pallet and cones around them. */
function buildMaterials(mesh, detailed) {
  const { face, box, tube } = mesh;
  const [rings, sides] = detailed ? [6, 20] : [3, 9];
  const heap = (j, i) => {
    const t = ((i % sides) / sides) * 2 * Math.PI;
    const r = 1 - j / rings;
    const rough = 1 + 0.12 * Math.sin(t * 3 + j) + 0.07 * Math.sin(t * 7 + j * 2.3);
    return [-1.7 + Math.cos(t) * 2 * r * rough, j === 0 ? 0 : 1.35 * (1 - r ** 1.5) * (0.94 + 0.06 * Math.sin(t * 5 + j)), -0.6 + Math.sin(t) * 2.3 * r * rough];
  };
  for (let j = 0; j < rings; j += 1) for (let i = 0; i < sides; i += 1) {
    for (const corners of [[heap(j, i), heap(j, i + 1), heap(j + 1, i + 1)], [heap(j, i), heap(j + 1, i + 1), heap(j + 1, i)]]) {
      const n = cross(sub(corners[1], corners[0]), sub(corners[2], corners[0]));
      face('gravel', corners, unit(n[1] < 0 ? n.map((c) => -c) : n));
    }
  }
  const round = detailed ? 16 : 7;
  [[3, 0.3], [2, 0.82], [1, 1.34]].forEach(([n, y]) => {
    for (let i = 0; i < n; i += 1) {
      const x = 2.3 + (i - (n - 1) / 2) * 0.61;
      tube('concrete', [x, y, -2.1], [x, y, 0.5], 0.3, 0.3, round);
      for (const [z, out] of [[-2.104, -2.1], [0.504, 0.5]]) tube('steel', [x, y, out], [x, y, z], 0.22, 0.22, round);
    }
  });
  for (const x of [1.55, 2.1, 2.65]) box('timber', [x, x + 0.1], [0, 0.12], [1.6, 2.8]);
  box('timber', [1.5, 2.8], [0.12, 0.16], [1.6, 2.8]);
  box('concrete', [1.6, 2.7], [0.16, 0.85], [1.7, 2.7]);
  for (const [x, z] of [[-3.9, -3], [-0.2, -3.6], [3.8, -3], [4, 0.4], [3.6, 3.4], [0, 3.6], [-3.6, 3]]) addCone(mesh, x, z, detailed);
}

/** One figure in a high-visibility vest. `arm` raises the right arm, 0 hanging to 1 level. */
function addWorker({ tube, ball, box }, [x, z], turn, arm, helmet, detailed) {
  const sides = detailed ? 10 : 5;
  const at = (side, y, ahead) => [x + Math.cos(turn) * side + Math.sin(turn) * ahead, y, z - Math.sin(turn) * side + Math.cos(turn) * ahead];
  for (const s of [-0.1, 0.1]) {
    tube('trousers', at(s * 1.2, 0.06, 0), at(s, 0.88, 0), 0.075, 0.1, sides);
    tube('rubber', at(s * 1.2, 0, 0), at(s * 1.2, 0.09, 0), 0.09, 0.08, sides);
  }
  tube('vest', at(0, 0.84, 0), at(0, 1.42, 0), 0.17, 0.2, sides);
  tube('vest', at(0, 1.42, 0), at(0, 1.5, 0), 0.2, 0.08, sides);
  for (const y of [1, 1.18]) tube('whiteStripe', at(0, y, 0), at(0, y + 0.05, 0), 0.188 + (y - 1) * 0.05, 0.19 + (y - 1) * 0.05, sides);
  tube('vest', at(-0.22, 1.42, 0), at(-0.29, 1.12, 0.03), 0.06, 0.05, sides);
  tube('skin', at(-0.29, 1.12, 0.03), at(-0.28, 0.84, 0.1), 0.045, 0.035, sides);
  const [elbow, hand] = [[0.28, 1.12 + 0.24 * arm, 0.05 + 0.26 * arm], [0.27, 0.84 + 0.56 * arm, 0.1 + 0.46 * arm]];
  tube('vest', at(0.22, 1.42, 0), at(...elbow), 0.06, 0.05, sides);
  tube('skin', at(...elbow), at(...hand), 0.045, 0.035, sides);
  tube('skin', at(0, 1.48, 0), at(0, 1.58, 0), 0.055, 0.055, sides);
  ball('skin', at(0, 1.65, 0.01), 0.105, sides);
  ball(helmet, at(0, 1.68, 0), 0.135, sides, 0.05, 1);
  tube(helmet, at(0, 1.68, 0.02), at(0, 1.7, 0.02), 0.165, 0.15, sides);
  if (box && arm === 0) tube('timber', at(0.3, 0.02, 0.12), at(0.27, 1.35, 0.1), 0.018, 0.018, 5);
}

function buildCrew(mesh, detailed) {
  addWorker(mesh, [-0.9, 0.2], 1.2, 0.95, 'whiteBody', detailed);
  addWorker(mesh, [0.7, 0.5], -1.7, 0.25, 'helmet', detailed);
  addWorker(mesh, [0.2, -1.1], 0.2, 0, 'helmet', detailed);
}

/** Value at `z` on a line through [z, value] points, sorted by z. */
function lineAt(points, z) {
  const i = Math.max(1, Math.min(points.length - 1, points.findIndex(([at]) => at >= z)));
  const [[z0, v0], [z1, v1]] = [points[i - 1], points[i]];
  return v0 + (v1 - v0) * Math.max(0, Math.min(1, (z - z0) / (z1 - z0)));
}

const WHEEL_R = 0.38;
const ARCH_R = 0.45;
const SILL = 0.42;
const AXLES = [-1.5, 1.55];
const HOOD = [[-2.55, 1.02], [-2.4, 1.1], [1, 1.12], [2.2, 1.02], [2.5, 0.88]];
const HALF_WIDTH = [[-2.55, 0.86], [-2.3, 0.93], [1.95, 0.93], [2.5, 0.8]];

/** Airport operations car in yellow with a chequered band and amber roof lights, front towards +z. */
function buildAirsideVehicle({ face, box, tube, beam }, detailed) {
  const sides = detailed ? 20 : 8;
  // Lower body: slices from back to front, with the wheel arches cut into the underside.
  const steps = detailed ? 10 : 4;
  const low = Math.asin((SILL - WHEEL_R) / ARCH_R);
  const arches = AXLES.flatMap((axle) => Array.from({ length: steps + 1 }, (_, i) => {
    const a = Math.PI - low - ((Math.PI - 2 * low) * i) / steps;
    return [axle + Math.cos(a) * ARCH_R, WHEEL_R + Math.sin(a) * ARCH_R];
  }));
  const plain = [...HOOD, ...HALF_WIDTH].map(([z]) => z).filter((z) => AXLES.every((axle) => Math.abs(z - axle) > ARCH_R));
  const slices = [...new Set(plain)].map((z) => [z, SILL]).concat(arches).sort((a, b) => a[0] - b[0])
    .map(([z, under]) => ({ z, under, top: lineAt(HOOD, z), half: lineAt(HALF_WIDTH, z) }));
  slices.slice(1).forEach((b, i) => {
    const a = slices[i];
    for (const x of [-1, 1]) {
      face('airsideYellow', [[x * a.half, a.under, a.z], [x * b.half, b.under, b.z], [x * b.half, b.top, b.z], [x * a.half, a.top, a.z]], unit([x * (b.z - a.z), 0, a.half - b.half]));
    }
    face('airsideYellow', [[-a.half, a.top, a.z], [a.half, a.top, a.z], [b.half, b.top, b.z], [-b.half, b.top, b.z]], unit([0, b.z - a.z, a.top - b.top]));
    face('rubber', [[-a.half, a.under, a.z], [a.half, a.under, a.z], [b.half, b.under, b.z], [-b.half, b.under, b.z]], unit([0, a.z - b.z, b.under - a.under]));
  });
  for (const [s, out] of [[slices[0], -1], [slices.at(-1), 1]]) {
    face('airsideYellow', [[-s.half, s.under, s.z], [s.half, s.under, s.z], [s.half, s.top, s.z], [-s.half, s.top, s.z]], [0, 0, out]);
  }
  for (const z of AXLES) {
    box('rubber', [-0.6, 0.6], [0.24, 0.8], [z - 0.12, z + 0.12]);
    for (const x of [-1, 1]) {
      tube('rubber', [x * 0.66, WHEEL_R, z], [x * 0.9, WHEEL_R, z], WHEEL_R, WHEEL_R, sides);
      tube('whiteBody', [x * 0.9, WHEEL_R, z], [x * 0.908, WHEEL_R, z], 0.23, 0.22, sides);
      if (detailed) for (let i = 0; i < 5; i += 1) {
        const a = (i / 5) * 2 * Math.PI;
        tube('steel', [x * 0.908, WHEEL_R + Math.cos(a) * 0.15, z + Math.sin(a) * 0.15], [x * 0.911, WHEEL_R + Math.cos(a) * 0.15, z + Math.sin(a) * 0.15], 0.045, 0.045, 8);
      }
    }
  }

  // Cabin: dark glass all round, held by yellow pillars and a yellow roof.
  const [base, roof] = [{ y: 1.1, x: 0.88, back: -2.42, front: 1.05 }, { y: 1.78, x: 0.72, back: -2.18, front: 0.25 }];
  const at = (level, x, z) => [x * level.x, level.y, z];
  for (const x of [-1, 1]) {
    face('glass', [at(base, x, base.back), at(base, x, base.front), at(roof, x, roof.front), at(roof, x, roof.back)], unit([x * (roof.y - base.y), base.x - roof.x, 0]));
    const pillar = (from, to, w) => beam('airsideYellow', at(base, x, from), at(roof, x, to), 0.05, w);
    pillar(base.front, roof.front, 0.07);
    pillar(0.02, -0.08, 0.08);
    pillar(-1.08, -1.08, 0.1);
    // Solid corner behind the last side window.
    const push = (p) => [p[0] + x * 0.006, p[1], p[2]];
    face('airsideYellow', [at(base, x, base.back), at(base, x, -1.95), at(roof, x, -1.85), at(roof, x, roof.back)].map(push), unit([x * (roof.y - base.y), base.x - roof.x, 0]));
    beam('airsideYellow', at(base, x * 0.98, base.back), at(roof, x * 0.98, roof.back), 0.07, 0.07);
    beam('airsideYellow', at(roof, x, roof.back), at(roof, x, roof.front), 0.06, 0.06);
  }
  for (const [end, out] of [['front', 1], ['back', -1]]) {
    const n = unit([0, Math.abs(base[end] - roof[end]), out * (roof.y - base.y)]);
    face('glass', [at(base, -1, base[end]), at(base, 1, base[end]), at(roof, 1, roof[end]), at(roof, -1, roof[end])], n);
    beam('airsideYellow', at(roof, -1, roof[end]), at(roof, 1, roof[end]), 0.06, 0.06);
  }
  box('airsideYellow', [-roof.x, roof.x], [roof.y, roof.y + 0.05], [roof.back, roof.front]);

  // Chequered band along both sides.
  const [cell, first, columns] = [0.09, -2.25, 46];
  for (const x of [-1, 1]) for (let row = 0; row < 2; row += 1) for (let i = 0; i < columns; i += 1) {
    const [z0, y0] = [first + i * cell, 0.86 + row * cell];
    face((i + row) % 2 ? 'checkWhite' : 'checkBlack', [[x * 0.935, y0, z0], [x * 0.935, y0, z0 + cell], [x * 0.935, y0 + cell, z0 + cell], [x * 0.935, y0 + cell, z0]], [x, 0, 0]);
  }

  // Bumpers, grille, lamps and mirrors.
  box('rubber', [-0.84, 0.84], [0.36, 0.62], [2.46, 2.62]);
  box('rubber', [-0.88, 0.88], [0.38, 0.62], [-2.68, -2.5]);
  box('checkBlack', [-0.45, 0.45], [0.66, 0.84], [2.48, 2.52]);
  for (const x of [-1, 1]) {
    const across = (a, b) => [Math.min(x * a, x * b), Math.max(x * a, x * b)];
    box('headlamp', across(0.5, 0.78), [0.69, 0.83], [2.4, 2.53]);
    box('tailLamp', across(0.7, 0.88), [0.72, 0.98], [-2.58, -2.45]);
    box('checkBlack', across(0.92, 1.1), [1.12, 1.27], [0.72, 0.82]);
    beam('rubber', [x * 0.97, 0.36, -0.95], [x * 0.97, 0.36, 1], 0.12, 0.05);
  }

  // Roof lights: an amber bar behind the windscreen.
  box('steel', [-0.62, 0.62], [1.87, 1.92], [-0.24, 0]);
  for (const x of [-1, 1]) box('amberLens', [Math.min(x * 0.2, x * 0.62), Math.max(x * 0.2, x * 0.62)], [1.92, 2.03], [-0.23, -0.01]);
  box('checkBlack', [-0.2, 0.2], [1.92, 2.02], [-0.22, -0.02]);
  for (const x of [-0.45, 0.45]) box('steel', [x - 0.03, x + 0.03], [1.8, 1.88], [-0.16, -0.08]);

  // Front guard bars and the roof rack.
  const bar = (a, b, r = 0.03) => tube('steel', a, b, r, r, detailed ? 8 : 4);
  for (const x of [-0.42, 0.42]) bar([x, 0.45, 2.68], [x, 1.02, 2.68]);
  for (const y of [0.72, 1.02]) bar([-0.68, y, 2.68], [0.68, y, 2.68]);
  for (const x of [-0.62, 0.62]) bar([x, 1.92, -2.05], [x, 1.92, -0.45], 0.022);
  for (const z of [-2.05, -1.65, -1.25, -0.85, -0.45]) bar([-0.62, 1.92, z], [0.62, 1.92, z], 0.018);
  for (const x of [-0.62, 0.62]) for (const z of [-2.05, -0.45]) bar([x, 1.8, z], [x, 1.92, z], 0.02);
  if (!detailed) return;
  for (const x of [-1, 1]) {
    for (const z of [0.88, -0.03, -1.03]) beam('checkBlack', [x * 0.931, 0.45, z], [x * 0.931, 1.1, z], 0.01, 0.012);
    for (const z of [0.12, -0.88]) beam('checkBlack', [x * 0.94, 0.8, z], [x * 0.94, 0.8, z + 0.17], 0.03, 0.03);
    tube('steel', [x * 0.24, 0.86, 2.7], [x * 0.24, 0.86, 2.78], 0.08, 0.1, 14);
    tube('headlamp', [x * 0.24, 0.86, 2.78], [x * 0.24, 0.86, 2.785], 0.09, 0.09, 14);
  }
  tube('rubber', [0.5, 1.82, -2.12], [0.5, 2.55, -2.3], 0.008, 0.004, 5);
}

const BOOM_FOOT = [0, 2.75, -2.7];
const BOOM_TIP = [0, 22, 3.9];

/** Four-axle mobile crane on its outriggers with the boom up, front towards +z. */
function buildCrane({ box, tube, beam }, detailed) {
  const sides = detailed ? 16 : 8;
  box('steel', [-0.55, 0.55], [0.75, 1.25], [-4.7, 4.5]);
  box('machine', [-1.28, 1.28], [1.25, 1.5], [-4.75, 3.05]);
  for (const z of [-3.75, -2.4, 1.35, 2.7]) {
    beam('steel', [-0.9, 0.58, z], [0.9, 0.58, z], 0.2, 0.2);
    for (const x of [-1, 1]) {
      tube('rubber', [x * 0.9, 0.58, z], [x * 1.27, 0.58, z], 0.58, 0.58, sides);
      tube('whiteBody', [x * 1.27, 0.58, z], [x * 1.28, 0.58, z], 0.32, 0.3, sides);
      if (detailed) tube('steel', [x * 1.28, 0.58, z], [x * 1.31, 0.58, z], 0.13, 0.11, 10);
    }
  }
  // Driver's cab at the front.
  box('machine', [-1.28, 1.28], [0.55, 1.65], [3.35, 4.8]);
  box('glass', [-1.22, 1.22], [1.65, 2.45], [3.45, 4.74]);
  box('machine', [-1.28, 1.28], [2.45, 2.56], [3.35, 4.8]);
  for (const x of [-1.23, 1.23]) for (const z of [3.42, 4.73]) beam('machine', [x, 1.6, z], [x, 2.5, z], 0.1, 0.1);
  box('rubber', [-1.29, 1.29], [0.42, 0.7], [4.7, 4.88]);
  for (const x of [-0.95, 0.95]) box('headlamp', [x - 0.2, x + 0.2], [0.75, 0.92], [4.72, 4.83]);
  for (const x of [-1, 1]) box('tailLamp', [x - 0.15, x + 0.15], [1.0, 1.15], [-4.82, -4.7]);
  // Outriggers: the crane is working, so its legs are out.
  for (const z of [-4.35, 0.2]) {
    beam('machine', [-2.6, 0.95, z], [2.6, 0.95, z], 0.26, 0.26);
    for (const x of [-2.5, 2.5]) {
      tube('steel', [x, 0.1, z], [x, 1.15, z], 0.08, 0.1, sides);
      box('timber', [x - 0.3, x + 0.3], [0, 0.1], [z - 0.3, z + 0.3]);
    }
  }
  // Turning upper part with the operator's cab and counterweight.
  tube('steel', [0, 1.5, -1.2], [0, 1.72, -1.2], 0.85, 0.85, sides);
  box('machine', [-0.6, 1.15], [1.72, 2.45], [-3.3, -0.2]);
  for (const x of [-0.42, 0.42]) box('machine', [x - 0.07, x + 0.07], [2.45, 3], [-3.05, -2.2]);
  box('steel', [-1.25, 1.25], [1.72, 2.7], [-4.3, -3.3]);
  box('machine', [-1.3, -0.62], [1.72, 2.05], [-1.7, -0.1]);
  box('glass', [-1.28, -0.64], [2.05, 2.95], [-1.65, -0.12]);
  box('machine', [-1.3, -0.62], [2.95, 3.03], [-1.7, -0.08]);

  const on = (share) => BOOM_FOOT.map((c, k) => c + (BOOM_TIP[k] - c) * share);
  [[0, 0.4, 0.62], [0.38, 0.72, 0.5], [0.7, 1, 0.38]].forEach(([a, b, w]) => beam('machine', on(a), on(b), w, w * 1.25));
  tube('steel', [0, 1.9, -0.45], on(0.26), 0.14, 0.09, sides);
  // Boom head with its hook, and a red lamp on top.
  const [, tipY, tipZ] = BOOM_TIP;
  box('steel', [-0.24, 0.24], [tipY - 0.35, tipY + 0.2], [tipZ - 0.3, tipZ + 0.62]);
  for (const x of [-0.1, 0.1]) tube('rubber', [x, 9.6, tipZ + 0.5], [x, tipY - 0.3, tipZ + 0.5], 0.015, 0.015, 4);
  box('orangeBody', [-0.2, 0.2], [9, 9.6], [tipZ + 0.32, tipZ + 0.68]);
  tube('steel', [0, 8.6, tipZ + 0.5], [0, 9, tipZ + 0.5], 0.07, 0.05, 6);
  tube('lampBase', [0, tipY + 0.2, tipZ], [0, tipY + 0.28, tipZ], 0.09, 0.09, sides);
  tube('lampLens', [0, tipY + 0.28, tipZ], [0, tipY + 0.46, tipZ], 0.08, 0.06, sides);
}

/** Turn that points a light from straight ahead (+z) by `yaw` sideways and `down` towards the ground. */
function lightTurn(yawDeg, downDeg) {
  const [y, p] = [yawDeg, downDeg].map((d) => (d * Math.PI) / 360);
  return [Math.cos(y) * Math.sin(p), Math.sin(y) * Math.cos(p), -Math.sin(y) * Math.sin(p), Math.cos(y) * Math.cos(p)];
}

const OBJECTS = [
  { name: 'DispatchX_Barricade', title: BARRICADE_TITLE, build: buildBarricade,
    // One soft red light per pair, only at night, so the row can be seen from a taxiing aircraft.
    lights: [{ name: 'Glow', at: [0, 0.6, 0], rotation: [0.707106769, 0, 0, 0.707106769], color: [1, 0.03, 0.02], cone: 360, intensity: 40 }] },
  { name: 'DispatchX_LightTower', title: 'DispatchX Light Tower', build: buildLightTower,
    // Two wide beams, one to each side along the taxiway. The angles give the most even light for towers
    // 45 m apart on alternating sides: about 10 lux in the middle. Four times as much bleached the ground white in the sim.
    lights: [-1, 1].map((side) => ({ name: side < 0 ? 'Flood_L' : 'Flood_R', at: [side * 0.6, MAST_TOP - 0.1, 0.25], rotation: lightTurn(side * 50, 16), color: [1, 0.93, 0.82], cone: 120, intensity: 3500 })) },
  { name: 'DispatchX_Excavator', title: 'DispatchX Excavator', build: buildExcavator, lights: [] },
  { name: 'DispatchX_Materials', title: 'DispatchX Work Materials', build: buildMaterials, lights: [] },
  { name: 'DispatchX_Crew', title: 'DispatchX Work Crew', build: buildCrew, lights: [] },
  { name: 'DispatchX_AirsideVehicle', title: 'DispatchX Airside Vehicle', build: buildAirsideVehicle, drives: true,
    lights: [{ name: 'Beacon', at: [0, 2.15, -0.12], rotation: [0.707106769, 0, 0, 0.707106769], color: [1, 0.42, 0.02], cone: 360, intensity: 120, flashesPerMinute: 60 }] },
  { name: 'DispatchX_Crane', title: 'DispatchX Mobile Crane', build: buildCrane,
    lights: [{ name: 'Tip', at: [0, BOOM_TIP[1] + 0.6, BOOM_TIP[2]], rotation: [0.707106769, 0, 0, 0.707106769], color: [1, 0.03, 0.02], cone: 360, intensity: 40 }] }
];
export const OBJECT_TITLES = OBJECTS.map((o) => o.title);

// ---------- Sim files ----------

const snorm = (v) => Math.max(-127, Math.min(127, Math.round(v * 127)));

function buildModel(NAME, parts, lights, binName) {
  const vertexChunks = [];
  const indices = [];
  const accessors = [];
  const meshes = [];
  const nodes = [];
  const materials = [];
  const box = { min: [Infinity, Infinity, Infinity], max: [-Infinity, -Infinity, -Infinity] };
  let vertexTotal = 0;

  for (const [material, corners] of Object.entries(parts)) {
    const known = new Map();
    const own = [];
    const min = [Infinity, Infinity, Infinity];
    const max = [-Infinity, -Infinity, -Infinity];
    const firstIndex = indices.length;
    for (const { p, n } of corners) {
      const bytes = Buffer.alloc(VERTEX_BYTES);
      p.forEach((v, i) => bytes.writeFloatLE(v, i * 4));
      const tangent = unit(cross(Math.abs(n[1]) > 0.9 ? [1, 0, 0] : [0, 1, 0], n));
      [...tangent.map(snorm), -127, ...n.map(snorm), 127].forEach((v, i) => bytes.writeInt8(v, 12 + i));
      // Both texture coordinates stay 0; the vertex colour is white (1.0 as a half float).
      for (let i = 0; i < 4; i += 1) bytes.writeUInt16LE(0x3c00, 28 + i * 2);
      const key = bytes.toString('latin1');
      if (!known.has(key)) {
        known.set(key, own.length);
        own.push(bytes);
        for (let i = 0; i < 3; i += 1) {
          const v = bytes.readFloatLE(i * 4);
          min[i] = Math.min(min[i], v);
          max[i] = Math.max(max[i], v);
          box.min[i] = Math.min(box.min[i], v);
          box.max[i] = Math.max(box.max[i], v);
        }
      }
      indices.push(known.get(key));
    }
    const count = own.length;
    const at = vertexTotal * VERTEX_BYTES;
    const vertexAccessor = (offset, componentType, type, extra = {}) => accessors.push({ bufferView: 0, byteOffset: at + offset, componentType, count, type, ...extra }) - 1;
    const attributes = {
      POSITION: vertexAccessor(0, 5126, 'VEC3', { min, max }),
      TANGENT: vertexAccessor(12, 5120, 'VEC4'),
      NORMAL: vertexAccessor(16, 5120, 'VEC4'),
      TEXCOORD_0: vertexAccessor(20, 5122, 'VEC2'),
      TEXCOORD_1: vertexAccessor(24, 5122, 'VEC2'),
      COLOR_0: vertexAccessor(28, 5123, 'VEC4')
    };
    const indexAccessor = accessors.push({ bufferView: 1, byteOffset: firstIndex * 2, componentType: 5123, count: indices.length - firstIndex, type: 'SCALAR' }) - 1;
    materials.push({ name: `${NAME}_${material}`, ...MATERIALS[material] });
    meshes.push({
      name: material,
      primitives: [{
        attributes, indices: indexAccessor, material: materials.length - 1, mode: 4,
        extras: { ASOBO_primitive: { PrimitiveCount: (indices.length - firstIndex) / 3, VertexType: 'VTX', VertexVersion: 2 } }
      }]
    });
    nodes.push({ mesh: meshes.length - 1, extensions: { ASOBO_unique_id: { id: `${NAME}_${material}` } }, name: `${NAME}_${material}` });
    vertexChunks.push(...own);
    vertexTotal += count;
  }

  for (const light of lights) {
    nodes.push({
      translation: light.at,
      rotation: light.rotation,
      extensions: {
        ASOBO_street_light: {
          color: light.color, cone_angle: light.cone, day_night_cycle: true, flash_duration: 0.2, flash_frequency: light.flashesPerMinute || 0,
          flash_phase: 0, has_symmetry: false, intensity: light.intensity, random_phase: false, rotation_phase: 0, rotation_speed: 0
        },
        ASOBO_unique_id: { id: `${NAME}_${light.name}` }
      },
      name: `${NAME}_${light.name}`
    });
  }

  const vertices = Buffer.concat(vertexChunks);
  const indexBytes = Buffer.alloc(indices.length * 2);
  indices.forEach((v, i) => indexBytes.writeUInt16LE(v, i * 2));
  const bin = Buffer.concat([vertices, indexBytes]);
  const gltf = {
    asset: {
      generator: 'DispatchX build-barricades',
      version: '2.0',
      extensions: {
        ASOBO_asset_optimized: { BoundingBoxMax: box.max, BoundingBoxMin: box.min, MajorVersion: 4, MinorVersion: 4 },
        ASOBO_normal_map_convention: { tangent_space_convention: 'DirectX' }
      }
    },
    scene: 0,
    scenes: [{ nodes: nodes.map((_, i) => i) }],
    nodes,
    meshes,
    materials,
    accessors,
    bufferViews: [
      { buffer: 0, byteLength: vertices.length, byteStride: VERTEX_BYTES, target: 34962, name: 'BufferViewVertexND' },
      { buffer: 0, byteLength: indexBytes.length, byteOffset: vertices.length, target: 34963, name: 'BufferViewIndex' }
    ],
    buffers: [{ byteLength: bin.length, uri: binName }],
    extensionsUsed: ['ASOBO_normal_map_convention', ...(materials.some((m) => m.extensions) ? ['ASOBO_material_emissive'] : []), ...(lights.length ? ['ASOBO_street_light'] : []), 'ASOBO_unique_id', 'ASOBO_asset_optimized']
  };
  return { gltf: Buffer.from(JSON.stringify(gltf)), bin };
}

/** Fixed id per model, so a rebuild gives the same files. */
function modelGuid(name) {
  if (name === 'DispatchX_Barricade') return '6b0f5a52-3c1e-4d0b-9a57-2f8c1d7e4b90';
  const h = createHash('sha1').update(name).digest('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

const textFile = (lines) => Buffer.from(`${lines.join('\r\n')}\r\n`);

/** Every file of the package: path with forward slashes -> contents. */
export function buildPackage() {
  const files = new Map();
  for (const { name, title, build, lights, drives } of OBJECTS) {
    const dir = `SimObjects/Misc/${name}`;
    files.set(`${dir}/sim.cfg`, textFile([
      '[VERSION]', 'Major=1', 'Minor=0', '',
      '[fltsim.0]', `title=${title}`, 'model=', 'texture=', '',
      '[General]', 'category=GroundVehicle', '',
      // How a vehicle that follows a route slows down for its last point.
      ...(drives ? ['[WAYPOINT]', 'SlowDownDistance=25', 'StopDistance=20', 'SlowDownOnLastWayPoint=1', `FrontRadiusMeters=${AXLES[1]}`, ''] : []),
      // The wheel radius is in feet.
      '[contact_points]', `wheel_radius=${drives ? (WHEEL_R / 0.3048).toFixed(2) : '0.5'}`, 'static_pitch=0.0', 'static_cg_height=0.0', '',
      '[DesignSpecs]', `max_speed_mph=${drives ? 60 : 5}`, 'acceleration_constants=0.3, 0.4', 'deceleration_constants=0.2, 0.4'
    ]));
    files.set(`${dir}/model/model.cfg`, textFile(['[models]', `normal=${name}.xml`]));
    files.set(`${dir}/model/${name}.xml`, textFile([
      '<?xml version="1.0" encoding="utf-8"?>',
      `<ModelInfo version="1.1" guid="{${modelGuid(name)}}">`,
      '  <LODS>',
      `    <LOD minSize="8" ModelFile="${name}_LOD0.gltf"/>`,
      `    <LOD minSize="0" ModelFile="${name}_LOD1.gltf"/>`,
      '  </LODS>',
      '</ModelInfo>'
    ]));
    [true, false].forEach((detailed, lod) => {
      const base = `${name}_LOD${lod}`;
      const mesh = createMesh();
      build(mesh, detailed);
      const { gltf, bin } = buildModel(name, mesh.parts, lights, `${base}.bin`);
      files.set(`${dir}/model/${base}.gltf`, gltf);
      files.set(`${dir}/model/${base}.bin`, bin);
    });
  }
  const content = [...files].map(([name, bytes]) => `    {\r\n      "path": ${JSON.stringify(name)},\r\n      "size": ${bytes.length},\r\n      "date": ${FILE_DATE}\r\n    }`);
  files.set('layout.json', textFile(['{', '  "content": [', content.join(',\r\n'), '  ]', '}']));
  files.set('manifest.json', textFile(JSON.stringify({
    dependencies: [],
    content_type: 'SCENERY',
    title: 'DispatchX NOTAM Objects',
    manufacturer: '',
    creator: 'DispatchX',
    package_version: '1.2.0',
    minimum_game_version: '1.39.12',
    release_notes: { neutral: { LastUpdate: '', OlderHistory: '' } }
  }, null, 2).split('\n')));
  return files;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const output = path.resolve(process.argv[2] || DEFAULT_OUTPUT);
  const files = buildPackage();
  let written = 0;
  for (const [name, bytes] of files) {
    const target = path.join(output, name);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    // Leave unchanged files alone: a running sim may have them open.
    if (fs.existsSync(target) && fs.readFileSync(target).equals(bytes)) continue;
    fs.writeFileSync(target, bytes);
    written += 1;
  }
  console.log(`${files.size} files in ${output}, ${written} written`);
}
