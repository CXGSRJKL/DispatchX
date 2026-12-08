/**
 * GSX Pro menu helpers.
 *
 * GSX writes the menu it is currently showing to a plain text file named `menu` inside its panel
 * folder (html_ui/InGamePanels/FSDT_GSX_Panel/menu). Line 0 is the title; lines 1..10 are the entries
 * for keys 1..9,0, i.e. L:FSDT_GSX_MENU_CHOICE = line index - 1. The file is ~empty while the menu
 * is closed. The order of entries depends on context (e.g. services already requested), so a typed
 * index is unsafe — a wrong one silently requests another service such as catering. Instead we open
 * the menu, read it, and pick the entry whose text says "refuel".
 */

import fs from 'node:fs';
import path from 'node:path';

export const GSX_MENU_MAX_ENTRIES = 10;
export const GSX_CHOICE_CANCEL = -1;

/** Matches "Request Refueling" / "Refuelling" (both spellings). */
export const GSX_REFUEL_PATTERN = /refuel/i;
/** Labels that mention refuelling but describe a state, not an action we can request. */
const GSX_STATE_LABEL = /(in position|in progress|complete|performed|disabled|not available|cancel)/i;

const PANEL_SUBPATH = path.join('fsdreamteam-gsx-pro', 'html_ui', 'InGamePanels', 'FSDT_GSX_Panel', 'menu');

/**
 * @param {string} text contents of the GSX `menu` file
 * @returns {{title:string, entries:Array<{choice:number,label:string}>}}
 */
export function parseGsxMenu(text) {
  const lines = String(text ?? '').split(/\r?\n/);
  const title = (lines[0] || '').trim();
  const entries = [];
  for (let i = 1; i <= GSX_MENU_MAX_ENTRIES && i < lines.length; i += 1) {
    const label = (lines[i] || '').trim();
    if (label) entries.push({ choice: i - 1, label });
  }
  return { title, entries };
}

/**
 * Pick the single menu entry that requests the service. Refuses to guess: no match or more than one
 * match is a failure and the caller must not press anything.
 * @returns {{ok:true, choice:number, label:string} | {ok:false, reason:string, labels:string[]}}
 */
export function findGsxMenuEntry(menu, pattern = GSX_REFUEL_PATTERN) {
  const labels = (menu?.entries || []).map((e) => e.label);
  const matches = (menu?.entries || []).filter((e) => pattern.test(e.label) && !GSX_STATE_LABEL.test(e.label));
  if (matches.length === 1) return { ok: true, choice: matches[0].choice, label: matches[0].label };
  if (matches.length === 0) {
    return {
      ok: false,
      reason: labels.length === 0 ? 'the GSX menu did not open' : 'no refuelling line in the GSX menu right now',
      labels
    };
  }
  return { ok: false, reason: 'more than one refuelling line in the GSX menu', labels };
}

/** Candidate `menu` file locations, most specific first. Pure apart from the optional existence check. */
export function gsxMenuFileCandidates({ env = process.env, readdirSync = fs.readdirSync } = {}) {
  const out = [];
  if (env.GSX_MENU_FILE) out.push(env.GSX_MENU_FILE);
  const community = [];
  if (env.LOCALAPPDATA) {
    // Microsoft Store / Xbox install: %LOCALAPPDATA%\Packages\Microsoft.Limitless_*\LocalCache\Packages\Community
    const pkgRoot = path.join(env.LOCALAPPDATA, 'Packages');
    try {
      for (const name of readdirSync(pkgRoot)) {
        if (/^Microsoft\.(Limitless|FlightSimulator)/i.test(name)) {
          community.push(path.join(pkgRoot, name, 'LocalCache', 'Packages', 'Community'));
        }
      }
    } catch {
      // No package folder
    }
  }
  if (env.APPDATA) {
    // Steam install
    community.push(path.join(env.APPDATA, 'Microsoft Flight Simulator 2024', 'Packages', 'Community'));
  }
  for (const dir of community) out.push(path.join(dir, PANEL_SUBPATH));
  return out;
}

export function resolveGsxMenuFile({ explicit, env = process.env, existsSync = fs.existsSync, readdirSync = fs.readdirSync } = {}) {
  const candidates = explicit ? [explicit] : gsxMenuFileCandidates({ env, readdirSync });
  return candidates.find((p) => existsSync(p)) || null;
}

const defaultSleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Open the GSX menu, read it, and choose the entry matching `pattern`. All I/O is injected so the
 * flow is testable. If the entry cannot be found unambiguously the menu is cancelled and nothing else
 * is requested.
 *
 * @param {object} io
 * @param {(value:number)=>void} io.writeMenuOpen
 * @param {(value:number)=>void} io.writeMenuChoice
 * @param {()=>(string|null|Promise<string|null>)} io.readMenu returns the current `menu` file text
 * @returns {Promise<{ok:true, choice:number, label:string} | {ok:false, reason:string, labels?:string[]}>}
 */
export async function requestGsxMenuEntry({
  writeMenuOpen,
  writeMenuChoice,
  readMenu,
  pattern = GSX_REFUEL_PATTERN,
  sleep = defaultSleep,
  pollMs = 250,
  timeoutMs = 4000
} = {}) {
  if (typeof readMenu !== 'function') return { ok: false, reason: 'GSX menu file not found (set GSX_MENU_FILE)' };
  writeMenuOpen(1);

  let menu = { title: '', entries: [] };
  for (let waited = 0; ; waited += pollMs) {
    await sleep(pollMs);
    let text = null;
    try {
      text = await readMenu();
    } catch {
      text = null;
    }
    menu = parseGsxMenu(text);
    if (menu.entries.length > 0) break;
    if (waited + pollMs >= timeoutMs) break;
  }

  const found = findGsxMenuEntry(menu, pattern);
  if (!found.ok) {
    if (menu.entries.length > 0) writeMenuChoice(GSX_CHOICE_CANCEL);
    return found;
  }
  writeMenuChoice(found.choice);
  return found;
}
