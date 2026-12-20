// Static checks for the ui/app.js wiring (app.js needs a browser DOM, so it is checked as text).
// Run from the repo root inside a worktree where ui/app.js has been edited and nothing is committed.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';

const src = fs.readFileSync('ui/app.js', 'utf8');
const start = src.indexOf('function renderLogbookTab()');
const end = src.indexOf('\nfunction ', start + 10);
const fn = src.slice(start, end);

test('imports the three new modules', () => {
  assert.match(src, /import\s*\{[^}]*renderAsrPanel[^}]*\}\s*from\s*'\.\/asr-view\.js'/);
  assert.match(src, /import\s*\{[^}]*submitAsr[^}]*\}\s*from\s*'\.\/asr-actions\.js'/);
  assert.match(src, /import\s*\{[^}]*readAsrSubmission[^}]*\}\s*from\s*'\.\/asr-dom\.js'/);
});

test('the logbook render draws the panel under a flight as its own full-width row', () => {
  assert.ok(start > 0 && fn.length > 100, 'renderLogbookTab not found');
  assert.match(fn, /renderAsrPanel\(\s*e\s*\)/);
  assert.match(fn, /colspan="9"/);
});

test('the logbook render binds the file buttons and saves through persistState and a toast', () => {
  assert.match(fn, /\[data-asr-file\]/);
  assert.match(fn, /readAsrSubmission\(/);
  assert.match(fn, /submitAsr\(\s*state\b/);
  assert.match(fn, /persistState\(\)/);
  assert.match(fn, /showToast\(/);
  assert.match(fn, /state\s*=\s*\w+\.state/);
  assert.ok(fn.indexOf('persistState()') > fn.indexOf('submitAsr('), 'saves after submitAsr');
  assert.ok((fn.match(/renderLogbookTab\(\)/g) || []).length >= 2, 'redraws the tab after filing');
});

test('a filed-report KPI is shown with the FDM stats', () => {
  assert.match(fn, /asrFiled/);
  assert.match(fn, /Safety Reports Filed/);
});

test('the file is still valid JavaScript', () => {
  execFileSync(process.execPath, ['--check', 'ui/app.js'], { stdio: 'pipe' });
});

test('the change is small and touches only ui/app.js', () => {
  const names = execFileSync('git', ['diff', '--name-only'], { encoding: 'utf8' }).split('\n').filter(Boolean);
  assert.deepEqual(names, ['ui/app.js']);
  const [added, removed] = execFileSync('git', ['diff', '--numstat', 'ui/app.js'], { encoding: 'utf8' }).trim().split(/\s+/).map(Number);
  assert.ok(added <= 45, `added ${added} lines (limit 45)`);
  assert.ok(removed <= 4, `removed ${removed} lines (limit 4)`);
});
