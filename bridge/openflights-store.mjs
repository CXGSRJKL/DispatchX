/**
 * Downloads (on explicit user request) and caches the OpenFlights data files, and serves a parsed index.
 *
 * Source: https://github.com/jpatokal/openflights (data under the Open Database License).
 * Nothing is fetched until `refresh()` is called from the UI/API.
 */

import fs from 'node:fs/promises';
import path from 'node:path';
import { buildOpenFlightsIndex } from '../engine/openflights.js';

export const DEFAULT_OPENFLIGHTS_BASE_URL = 'https://raw.githubusercontent.com/jpatokal/openflights/master/data';
const FILES = ['airlines.dat', 'airports.dat', 'routes.dat'];
const MAX_FILE_BYTES = 32 * 1024 * 1024;

export function createOpenFlightsStore({ dir, baseUrl = DEFAULT_OPENFLIGHTS_BASE_URL, fetchText = null }) {
  let cached = null; // { fetchedAt, index }

  const downloadText = fetchText || (async (name) => {
    const resp = await fetch(`${baseUrl}/${name}`, { signal: AbortSignal.timeout(60000) });
    if (!resp.ok) throw new Error(`Download of ${name} failed (HTTP ${resp.status}).`);
    const length = Number(resp.headers.get('content-length') || 0);
    if (length > MAX_FILE_BYTES) throw new Error(`${name} is unexpectedly large; refusing to download.`);
    const text = await resp.text();
    if (text.length > MAX_FILE_BYTES) throw new Error(`${name} is unexpectedly large; refusing to store.`);
    return text;
  });

  async function readMeta() {
    try {
      return JSON.parse(await fs.readFile(path.join(dir, 'meta.json'), 'utf8'));
    } catch {
      return null;
    }
  }

  return {
    async status() {
      const meta = await readMeta();
      if (!meta) {
        return { available: false, source: baseUrl, license: 'Open Database License (ODbL)' };
      }
      return { available: true, source: meta.source || baseUrl, license: 'Open Database License (ODbL)', fetchedAt: meta.fetchedAt, counts: meta.counts };
    },

    async refresh() {
      const texts = {};
      for (const name of FILES) texts[name] = await downloadText(name);

      // Parse before replacing the cache so a bad download never clobbers good data
      const index = buildOpenFlightsIndex({
        airlinesText: texts['airlines.dat'],
        airportsText: texts['airports.dat'],
        routesText: texts['routes.dat']
      });
      if (index.airlines.length === 0 || index.airports.length === 0 || index.routes.length === 0) {
        throw new Error('Downloaded OpenFlights data looks empty or malformed; keeping any previous copy.');
      }

      await fs.mkdir(dir, { recursive: true });
      for (const name of FILES) {
        const tmp = path.join(dir, `${name}.tmp-${process.pid}`);
        await fs.writeFile(tmp, texts[name], 'utf8');
        await fs.rename(tmp, path.join(dir, name));
      }
      const meta = {
        fetchedAt: new Date().toISOString(),
        source: baseUrl,
        counts: { airlines: index.airlines.length, airports: index.airports.length, routes: index.routes.length }
      };
      await fs.writeFile(path.join(dir, 'meta.json'), JSON.stringify(meta, null, 2), 'utf8');
      cached = { fetchedAt: meta.fetchedAt, index };
      return this.status();
    },

    /** Parsed index, or null when no data has been downloaded yet. */
    async getIndex() {
      const meta = await readMeta();
      if (!meta) return null;
      if (cached && cached.fetchedAt === meta.fetchedAt) return cached.index;
      try {
        const [airlinesText, airportsText, routesText] = await Promise.all(
          FILES.map((name) => fs.readFile(path.join(dir, name), 'utf8'))
        );
        const index = buildOpenFlightsIndex({ airlinesText, airportsText, routesText });
        cached = { fetchedAt: meta.fetchedAt, index };
        return index;
      } catch {
        return null;
      }
    }
  };
}
