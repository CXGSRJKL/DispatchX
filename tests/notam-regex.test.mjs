/**
 * No regular expression in engine/ may take long on a long, repetitive input that ends in a mismatch: one
 * repetition inside another freezes the page for minutes. Every expression is fed such inputs and timed.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';

const LIMIT_MS = 200;
const ENGINE = new URL('../engine/', import.meta.url);

/** The regular expressions written out in a source file. */
function literals(source) {
  const found = [];
  let before = '';
  for (let i = 0; i < source.length; i += 1) {
    const c = source[i];
    if (c === '/' && source[i + 1] === '/') {
      const end = source.indexOf('\n', i);
      i = end < 0 ? source.length : end;
    } else if (c === '/' && source[i + 1] === '*') i = source.indexOf('*/', i) + 1;
    else if (c === "'" || c === '"' || c === '`') {
      for (i += 1; i < source.length && source[i] !== c; i += 1) if (source[i] === '\\') i += 1;
      before = ')';
    } else if (c === '/' && /(?:^|[(,=:[!&|?{};+\-*%<>^~]|\breturn|=>)$/.test(before)) {
      let end = i + 1;
      for (let set = false; end < source.length && (set || source[end] !== '/'); end += 1) {
        if (source[end] === '\\') end += 1;
        else if (source[end] === '[') set = true;
        else if (source[end] === ']') set = false;
      }
      const flags = /^[a-z]*/.exec(source.slice(end + 1))[0];
      found.push(new RegExp(source.slice(i + 1, end), flags));
      i = end + flags.length;
      before = ')';
    } else if (!/\s/.test(c)) before = (before + c).slice(-8);
  }
  return found;
}

/** Those put together while the engine runs: every call of RegExp() while it reads some notices. */
async function built() {
  const found = new Map();
  const Real = RegExp;
  function Seen(pattern, flags) {
    const made = new Real(pattern, flags);
    found.set(`${made.source}/${made.flags}`, made);
    return made;
  }
  Seen.prototype = Real.prototype;
  globalThis.RegExp = Seen;
  try {
    const { buildNotamBriefing } = await import('../engine/notams.js');
    const { buildNotamScene } = await import('../engine/notam-scene.js');
    const texts = ['TWY A CLSD DUE WIP', 'RWY 09/27 CLSD EXC TOW. USE TWY B', 'CRANE ERECTED AT PSN 250023N 1210000E HGT 100FT', 'WIP AT 250023N 1210000E', 'THE FLW TWY CLSD: A, B',
      'STAND 12 CLSD DLY 1100-1300', 'AD CLSD', 'CNL A0001/26', 'ALL TWYS OPEN', 'TWY A NOT AVBL WHEN RWY 09 CLSD'];
    const layout = { icao: 'KJFK', lat: 25, lon: 121, points: [{ x: 0, z: 200 }, { x: 500, z: 200 }], runways: [], parkings: [], paths: [{ type: 1, start: 0, end: 1, name: 'A', width: 23 }] };
    const at = '2026-12-25T12:00:00Z';
    const notam = texts.map((text, i) => ({ notam_id: `A${i}/26`, notam_text: text, notam_raw: `A${i}/26 NOTAMN\nQ) KZNY/QMXLC/IV/M/A/000/999\nA) KJFK B) 2612210200 C) 2612280200\nE) ${text}` }));
    for (const airport of buildNotamBriefing({ origin: { icao_code: 'KJFK', notam }, times: { est_out: at } })) buildNotamScene(airport, layout);
  } finally {
    globalThis.RegExp = Real;
  }
  return [...found.values()];
}

const GENERIC = [' ', 'A', '1', 'A ', '1 ', 'A1 ', 'A, ', ', ', ', A', '. ', '.', '-', ' - ', '/', ' / ', '1/1 ', 'A0001/26 ', '1111 ', '1111-1111 ', '2612210200 ', '(', ')', '( ', ':', '!', '\n', ' \n', 'AND ', 'A AND ', '& ', ',,', '  A', 'A.', '1M ', '1 FT ', 'AB', '12N ', '250012N 1210000E '];
const STARTS = ['', 'CRANE AT 250012N 1210000E', 'CRANE AT PSN ', 'WIP AT 250012N 1210000E', 'AREA BOUNDED BY 250012N 1210000E ', 'DUE ', 'DUE TO ', 'DURING ', 'TWY A ', 'TWY A CLSD ', 'RWY 09/27 ', 'A0001/26 ', '!JFK 12/123 JFK ', 'CNL ', 'FOR ', 'EXC ', 'TO ', 'MEN AND EQPT ', 'WORKS ', 'CAUTION '];
// Growing, so that one that takes minutes is caught while it still takes a moment.
const LENGTHS = [30, 45, 60, 75, 90, 105, 130, 200, 600, 5000];

/** The inputs for one expression: its own words and the common pieces, repeated after some beginnings. */
function slowest(pattern) {
  const words = [...new Set(pattern.source.replace(/\\[a-zA-Z]/g, ' ').match(/[A-Z]{1,14}/g) || [])].slice(0, 60);
  const units = [...GENERIC, ...words.map((w) => `${w} `), ...words.slice(0, 20), ...words.slice(0, 15).map((w, i) => `${w} ${words[(i + 1) % words.length]} `)];
  const held = pattern.sticky || pattern.source.startsWith('^');
  const starts = held ? STARTS : ['', 'DUE ', 'CNL '];
  let worst = 0;
  for (const length of LENGTHS) {
    // The longest inputs are tried with fewer beginnings.
    for (const start of length > 600 && !held ? [''] : starts) {
      for (const unit of units) {
        const input = `${start}${unit.repeat(Math.ceil(length / unit.length))}\u0001`;
        pattern.lastIndex = 0;
        const from = performance.now();
        if (pattern.global) while (pattern.exec(input)) { if (pattern.lastIndex === 0) break; }
        else pattern.exec(input);
        const took = performance.now() - from;
        if (took > worst) worst = took;
        // A pause of the machine is not the expression's fault: it has to be slow twice.
        if (took > LIMIT_MS) {
          pattern.lastIndex = 0;
          const again = performance.now();
          if (pattern.global) while (pattern.exec(input)) { if (pattern.lastIndex === 0) break; }
          else pattern.exec(input);
          if (performance.now() - again > LIMIT_MS) return { took: performance.now() - again, input: `${start}[${JSON.stringify(unit)} x ${length}]` };
        }
      }
    }
  }
  return { took: worst };
}

test('no regular expression in engine/ takes long on repeated input', async () => {
  const written = readdirSync(ENGINE).filter((name) => name.endsWith('.js')).flatMap((name) => literals(readFileSync(new URL(name, ENGINE), 'utf8')));
  const put = await built();
  assert.ok(written.length > 80 && put.length > 30, `${written.length} written, ${put.length} put together`);
  const all = [...new Map([...written, ...put].map((r) => [`${r.source}/${r.flags}`, r])).values()];
  const slow = [];
  for (const pattern of all) {
    const { took, input } = slowest(pattern);
    if (took > LIMIT_MS) slow.push(`${Math.round(took)} ms: /${pattern.source.slice(0, 120)}/${pattern.flags} on ${input}`);
  }
  assert.deepEqual(slow, [], `${all.length} expressions tried`);
});
