/**
 * File-backed airline profile store (profiles/<id>.json) with a generated profiles/index.json manifest
 * so a purely static host can still list profiles.
 */

import fs from 'node:fs/promises';
import path from 'node:path';
import { createProfile, PROFILE_ID_PATTERN } from '../engine/profile.js';

const MANIFEST_NAME = 'index.json';

export function summarizeProfile(raw) {
  const fleet = raw.fleets?.[raw.activeFleet];
  return {
    id: raw.id,
    name: raw.name,
    builtin: Boolean(raw.builtin),
    airline: { iata: raw.airline?.iata, icao: raw.airline?.icao, name: raw.airline?.name },
    hub: raw.hub,
    fleetName: fleet?.name || raw.activeFleet,
    aircraftCount: fleet?.aircraft?.length || 0,
    rotationCount: raw.rotations?.length || 0,
    airportCount: Object.keys(raw.airports || {}).length,
    ftl: raw.ftl || 'EASA',
    sourceType: raw.source?.type || 'custom'
  };
}

export function createProfileStore({ dir }) {
  const assertId = (id) => {
    if (typeof id !== 'string' || !PROFILE_ID_PATTERN.test(id)) {
      const err = new Error('Invalid profile id.');
      err.statusCode = 400;
      throw err;
    }
  };
  const fileFor = (id) => path.join(dir, `${id}.json`);

  async function readAll() {
    let names = [];
    try {
      names = await fs.readdir(dir);
    } catch {
      return [];
    }
    const out = [];
    for (const name of names) {
      if (!name.endsWith('.json') || name === MANIFEST_NAME) continue;
      try {
        const raw = JSON.parse(await fs.readFile(path.join(dir, name), 'utf8'));
        if (raw?.id && `${raw.id}.json` === name) out.push(raw);
      } catch {
        // Skip unreadable/invalid files rather than failing the whole listing
      }
    }
    return out.sort((a, b) => Number(Boolean(b.builtin)) - Number(Boolean(a.builtin)) || a.name.localeCompare(b.name));
  }

  async function writeManifest(all) {
    const list = all || await readAll();
    await fs.mkdir(dir, { recursive: true });
    const tmp = path.join(dir, `${MANIFEST_NAME}.tmp-${process.pid}`);
    await fs.writeFile(tmp, `${JSON.stringify({ profiles: list.map(summarizeProfile) }, null, 2)}\n`, 'utf8');
    await fs.rename(tmp, path.join(dir, MANIFEST_NAME));
  }

  return {
    dir,

    async list() {
      return (await readAll()).map(summarizeProfile);
    },

    async get(id) {
      assertId(id);
      try {
        return JSON.parse(await fs.readFile(fileFor(id), 'utf8'));
      } catch {
        const err = new Error(`Profile "${id}" not found.`);
        err.statusCode = 404;
        throw err;
      }
    },

    async save(raw, { overwrite = false } = {}) {
      try {
        createProfile(raw); // full validation
      } catch (e) {
        e.statusCode = 400;
        throw e;
      }
      assertId(raw.id);
      let existing = null;
      try {
        existing = JSON.parse(await fs.readFile(fileFor(raw.id), 'utf8'));
      } catch {
        existing = null;
      }
      if (existing?.builtin) {
        const err = new Error('Built-in profiles are read-only. Save a copy with a new id instead.');
        err.statusCode = 403;
        throw err;
      }
      if (existing && !overwrite) {
        const err = new Error(`A profile with id "${raw.id}" already exists.`);
        err.statusCode = 409;
        throw err;
      }
      const toWrite = { ...raw };
      delete toWrite.builtin; // only shipped profiles may be builtin
      await fs.mkdir(dir, { recursive: true });
      const tmp = `${fileFor(raw.id)}.tmp-${process.pid}`;
      await fs.writeFile(tmp, `${JSON.stringify(toWrite, null, 2)}\n`, 'utf8');
      await fs.rename(tmp, fileFor(raw.id));
      await writeManifest();
      return summarizeProfile(toWrite);
    },

    async remove(id) {
      assertId(id);
      const raw = await this.get(id);
      if (raw.builtin) {
        const err = new Error('Built-in profiles cannot be deleted.');
        err.statusCode = 403;
        throw err;
      }
      await fs.rm(fileFor(id), { force: true });
      await writeManifest();
    },

    async ensureManifest() {
      try {
        await writeManifest();
      } catch {
        // Read-only checkout: the API keeps working without the static manifest
      }
    }
  };
}
