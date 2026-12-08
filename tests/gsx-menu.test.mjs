import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';

import {
  parseGsxMenu,
  findGsxMenuEntry,
  requestGsxMenuEntry,
  gsxMenuFileCandidates,
  resolveGsxMenuFile,
  GSX_CHOICE_CANCEL
} from '../bridge/gsx-menu.mjs';

// The context where the app used to order catering: catering is line 1, refuelling line 2.
const MENU_A = ['GSX menu', 'Request Deboarding', 'Request Catering', 'Request Refueling', 'Request Boarding', 'Reset position', ''].join('\n');
// Same airport, catering already performed: the order shifts.
const MENU_B = ['GSX menu', 'Request Deboarding', 'Catering vehicles are in position', 'Request Refuelling', 'Request Boarding', ''].join('\r\n');

test('GSX menu: parses title and entries; choice = line index - 1', () => {
  const m = parseGsxMenu(MENU_A);
  assert.equal(m.title, 'GSX menu');
  assert.deepEqual(m.entries.map((e) => [e.choice, e.label]).slice(0, 3), [[0, 'Request Deboarding'], [1, 'Request Catering'], [2, 'Request Refueling']]);
  assert.deepEqual(parseGsxMenu('').entries, [], 'empty file while the menu is closed');
  assert.deepEqual(parseGsxMenu(null).entries, []);
});

test('GSX menu: Refuelling is found by text in either context and either spelling, never by position', () => {
  const a = findGsxMenuEntry(parseGsxMenu(MENU_A));
  assert.deepEqual(a, { ok: true, choice: 2, label: 'Request Refueling' });
  const b = findGsxMenuEntry(parseGsxMenu(MENU_B));
  assert.deepEqual(b, { ok: true, choice: 2, label: 'Request Refuelling' });
});

test('GSX menu: refuses to guess when the line is missing, ambiguous or only a status line', () => {
  const none = findGsxMenuEntry(parseGsxMenu(['GSX menu', 'Request Catering', 'Request Boarding'].join('\n')));
  assert.equal(none.ok, false);
  assert.match(none.reason, /no refuelling line/);

  const two = findGsxMenuEntry(parseGsxMenu(['GSX menu', 'Request Refueling', 'Refuelling options'].join('\n')));
  assert.equal(two.ok, false);
  assert.match(two.reason, /more than one/);

  const status = findGsxMenuEntry(parseGsxMenu(['GSX menu', 'Refueling in progress', 'Request Boarding'].join('\n')));
  assert.equal(status.ok, false, 'a state line is not an action');

  assert.match(findGsxMenuEntry(parseGsxMenu('')).reason, /did not open/);
});

function makeIo(menuTexts) {
  const writes = [];
  let reads = 0;
  return {
    writes,
    get reads() { return reads; },
    io: {
      writeMenuOpen: (v) => writes.push(['open', v]),
      writeMenuChoice: (v) => writes.push(['choice', v]),
      readMenu: () => menuTexts[Math.min(reads++, menuTexts.length - 1)],
      sleep: async () => {}
    }
  };
}

test('GSX menu request: opens the menu, waits for it to appear, then presses the Refuelling line (not catering)', async () => {
  const h = makeIo(['', '', MENU_A]);
  const result = await requestGsxMenuEntry(h.io);
  assert.deepEqual(result, { ok: true, choice: 2, label: 'Request Refueling' });
  assert.deepEqual(h.writes, [['open', 1], ['choice', 2]]);
  assert.deepEqual(h.writes.filter(([k]) => k === 'choice'), [['choice', 2]], 'only the refuelling line was pressed; catering (choice 1) never');
});

test('GSX menu request: when the line is absent the menu is cancelled and nothing is requested', async () => {
  const h = makeIo([['GSX menu', 'Request Catering', 'Request Boarding'].join('\n')]);
  const result = await requestGsxMenuEntry(h.io);
  assert.equal(result.ok, false);
  assert.deepEqual(h.writes, [['open', 1], ['choice', GSX_CHOICE_CANCEL]]);
});

test('GSX menu request: a menu that never opens presses nothing', async () => {
  const h = makeIo(['']);
  const result = await requestGsxMenuEntry({ ...h.io, timeoutMs: 1000, pollMs: 250 });
  assert.equal(result.ok, false);
  assert.match(result.reason, /did not open/);
  assert.deepEqual(h.writes, [['open', 1]]);
  assert.ok(h.reads >= 3, 'polled several times before giving up');

  const noFile = await requestGsxMenuEntry({ writeMenuOpen() { throw new Error('should not open'); } });
  assert.equal(noFile.ok, false);
});

test('GSX menu file lookup: env override, Store and Steam locations', () => {
  const env = { GSX_MENU_FILE: 'X:\\custom\\menu', LOCALAPPDATA: 'C:\\Users\\p\\AppData\\Local', APPDATA: 'C:\\Users\\p\\AppData\\Roaming' };
  const list = gsxMenuFileCandidates({ env, readdirSync: () => ['Microsoft.Limitless_8wekyb3d8bbwe', 'Other.App'] });
  assert.equal(list[0], 'X:\\custom\\menu');
  assert.ok(list.some((p) => p.includes('Microsoft.Limitless_8wekyb3d8bbwe') && p.endsWith(path.join('FSDT_GSX_Panel', 'menu'))));
  assert.ok(list.some((p) => p.includes('Microsoft Flight Simulator 2024')));
  assert.ok(!list.some((p) => p.includes('Other.App')));

  const found = resolveGsxMenuFile({ env, readdirSync: () => [], existsSync: (p) => p.includes('Microsoft Flight Simulator 2024') });
  assert.ok(found?.includes('Microsoft Flight Simulator 2024'));
  assert.equal(resolveGsxMenuFile({ env: {}, existsSync: () => false }), null);
});
