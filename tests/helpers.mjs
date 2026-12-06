import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createProfile } from '../engine/profile.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export function readProfileJson(id) {
  return JSON.parse(fs.readFileSync(path.join(ROOT, 'profiles', `${id}.json`), 'utf8'));
}

export function loadProfile(id = 'cathay-a321neo') {
  return createProfile(readProfileJson(id));
}
