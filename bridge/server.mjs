/**
 * Cathay CrewLink Local ACARS Bridge & Web Server
 * - Serves the Cathay CrewLink web app locally (default http://127.0.0.1:3210)
 * - Connects to MSFS 2024 via SimConnectClient (or accelerated Demo Flight Runner)
 * - Streams real-time telemetry & OOOI / Auto-PIREP updates via SSE (/api/acars/stream)
 * - Proxies SimBrief OFP JSON v2 fetcher (/api/simbrief)
 * - Persists pilot career state safely to career-save.json
 */

import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { AcarsFlightTracker } from '../engine/acars-tracker.js';
import { fetchUpcomingSchedules, getTodayHkgDateStr } from '../engine/live-schedule.js';
import { SimConnectClient } from './simconnect-client.mjs';
import { createDemoFlightRunner } from './demo-flight.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon'
};

function setCorsHeaders(res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-AirLabs-Key');
}

function sendJson(res, statusCode, data) {
  setCorsHeaders(res);
  res.writeHead(statusCode, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(data));
}

async function readJsonBody(req) {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const raw = Buffer.concat(chunks).toString('utf8').trim();
  if (!raw) return {};
  return JSON.parse(raw);
}

function normalizeSimBriefPayload(data) {
  const gen = data.general || {};
  const orig = data.origin || {};
  const dest = data.destination || {};
  const altn = Array.isArray(data.alternate) ? data.alternate[0] : (data.alternate || {});
  const fuel = data.fuel || {};
  const files = data.files || {};
  const pdfDir = files.directory || '';
  const pdfLink = files.pdf?.link ? `${pdfDir}${files.pdf.link}` : null;

  return {
    callsign: gen.icao_airline && gen.flight_number ? `${gen.icao_airline}${gen.flight_number}` : (data.atc?.callsign || ''),
    airline: gen.icao_airline || '',
    flightNumber: gen.flight_number || '',
    aircraftIcao: data.aircraft?.icaocode || '',
    registration: data.aircraft?.reg || '',
    orig: orig.icao_code || '',
    dest: dest.icao_code || '',
    altn: altn?.icao_code || '',
    route: gen.route || '',
    cruiseFl: gen.initial_altitude ? `FL${Math.round(Number(gen.initial_altitude) / 100)}` : '',
    costIndex: gen.costindex || '',
    airTimeMin: gen.est_time_enroute ? Math.round(Number(gen.est_time_enroute) / 60) : null,
    blockFuelKg: fuel.plan_ramp ? Math.round(Number(fuel.plan_ramp)) : null,
    tripFuelKg: fuel.enroute_burn ? Math.round(Number(fuel.enroute_burn)) : null,
    avgWind: gen.avg_wind_dir && gen.avg_wind_spd ? `${String(gen.avg_wind_dir).padStart(3, '0')}/${gen.avg_wind_spd}KT` : '',
    origMetar: orig.metar || '',
    destMetar: dest.metar || '',
    pdfUrl: pdfLink,
    ofpTime: data.params?.time_generated ? new Date(Number(data.params.time_generated) * 1000).toISOString() : null
  };
}

const SCHEDULE_CACHE_TTL_MS = 15 * 60 * 1000;

export function createAcarsServer({
  port = 3210,
  host = '127.0.0.1',
  careerFilePath = path.join(ROOT_DIR, 'career-save.json'),
  enableSimConnect = true,
  simbriefFetcher = null,
  scheduleFetcher = fetch
} = {}) {
  const tracker = new AcarsFlightTracker();
  const sseClients = new Set();
  const scheduleCache = new Map();
  let demoRunner = null;
  let demoActive = false;
  let simStatus = {
    status: enableSimConnect ? 'WAITING_FOR_SIM' : 'DEMO_READY',
    simName: '',
    paused: false,
    detail: enableSimConnect ? 'Bridge started — waiting for MSFS 2024' : 'SimConnect disabled (Demo / Test mode)'
  };
  let lastBroadcastMs = 0;

  function buildPayload(extra = {}) {
    return {
      bridgeOnline: true,
      demoActive,
      simStatus,
      tracker: tracker.getSnapshot(),
      ...extra
    };
  }

  function broadcastEvent(eventName, payload) {
    const line = `event: ${eventName}\ndata: ${JSON.stringify(payload)}\n\n`;
    for (const res of sseClients) {
      try {
        res.write(line);
      } catch {
        sseClients.delete(res);
      }
    }
  }

  function handleTelemetrySample(sample, forceBroadcast = false) {
    const prevPhase = tracker.phase;
    const { state, justCompletedPirep } = tracker.ingestTelemetry(sample);
    const phaseChanged = state.phase !== prevPhase;
    const now = Date.now();

    if (justCompletedPirep) {
      broadcastEvent('pirep', { ...buildPayload(), completedPirep: justCompletedPirep });
    }
    if (forceBroadcast || phaseChanged || justCompletedPirep || (now - lastBroadcastMs) >= 900) {
      lastBroadcastMs = now;
      broadcastEvent('state', buildPayload());
    }
  }

  const scClient = enableSimConnect
    ? new SimConnectClient({
        onStatus: (st) => {
          simStatus = st;
          broadcastEvent('status', buildPayload());
        },
        onTelemetry: (sample) => {
          if (demoActive) return; // Don't mix real sim ticks while demo runs
          handleTelemetrySample(sample);
        }
      })
    : null;

  const keepaliveTimer = setInterval(() => {
    for (const res of sseClients) {
      try {
        res.write(': keepalive\n\n');
      } catch {
        sseClients.delete(res);
      }
    }
  }, 15000);
  keepaliveTimer.unref?.();

  const server = http.createServer(async (req, res) => {
    const reqUrl = new URL(req.url || '/', `http://${req.headers.host || `${host}:${port}`}`);
    const pathname = reqUrl.pathname;

    if (req.method === 'OPTIONS' && pathname.startsWith('/api/')) {
      setCorsHeaders(res);
      res.writeHead(204);
      res.end();
      return;
    }

    // ---------- API ROUTES ----------
    if (pathname === '/api/acars/status' && req.method === 'GET') {
      sendJson(res, 200, buildPayload());
      return;
    }

    if (pathname === '/api/acars/stream' && req.method === 'GET') {
      setCorsHeaders(res);
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive'
      });
      sseClients.add(res);
      res.write(`event: state\ndata: ${JSON.stringify(buildPayload())}\n\n`);
      req.on('close', () => sseClients.delete(res));
      return;
    }

    if (pathname === '/api/acars/arm' && req.method === 'POST') {
      try {
        const body = await readJsonBody(req);
        if (demoRunner) {
          demoRunner.stop();
          demoRunner = null;
          demoActive = false;
        }
        tracker.arm(body);
        const payload = buildPayload();
        broadcastEvent('state', payload);
        sendJson(res, 200, payload);
      } catch (err) {
        sendJson(res, 400, { error: err.message });
      }
      return;
    }

    if (pathname === '/api/acars/disarm' && req.method === 'POST') {
      if (demoRunner) {
        demoRunner.stop();
        demoRunner = null;
        demoActive = false;
      }
      tracker.disarm();
      const payload = buildPayload();
      broadcastEvent('state', payload);
      sendJson(res, 200, payload);
      return;
    }

    if (pathname === '/api/acars/demo/start' && req.method === 'POST') {
      try {
        const body = await readJsonBody(req);
        if (demoRunner) demoRunner.stop();
        if (body.flightContext) {
          tracker.arm(body.flightContext);
        } else if (!tracker.armedFlight) {
          tracker.arm({ flightNumber: 'CX464', orig: 'HKG', dest: 'TPE', scheduledBlockMin: 110, aircraftReg: 'B-HQD', variantCode: '32P', paxCount: 182, freightKg: 2400, loadFactorPct: 93 });
        }
        demoActive = true;
        const tickMs = Number(body.tickMs) > 0 ? Number(body.tickMs) : 600;
        demoRunner = createDemoFlightRunner({
          armedFlight: tracker.armedFlight,
          tickMs,
          onSample: (sample) => handleTelemetrySample(sample, true),
          onDone: () => {
            demoActive = false;
            demoRunner = null;
            broadcastEvent('state', buildPayload());
          }
        });
        broadcastEvent('state', buildPayload());
        demoRunner.start();
        sendJson(res, 200, buildPayload());
      } catch (err) {
        sendJson(res, 400, { error: err.message });
      }
      return;
    }

    if (pathname === '/api/acars/demo/stop' && req.method === 'POST') {
      if (demoRunner) {
        demoRunner.stop();
        demoRunner = null;
      }
      demoActive = false;
      broadcastEvent('state', buildPayload());
      sendJson(res, 200, buildPayload());
      return;
    }

    if (pathname === '/api/simbrief' && req.method === 'GET') {
      const username = (reqUrl.searchParams.get('username') || '').trim();
      const userid = (reqUrl.searchParams.get('userid') || '').trim();
      if (!username && !userid) {
        sendJson(res, 400, { error: 'Provide SimBrief username or userid in Settings.' });
        return;
      }
      try {
        if (simbriefFetcher) {
          const customData = await simbriefFetcher({ username, userid });
          sendJson(res, 200, customData);
          return;
        }
        const qs = new URLSearchParams({ json: 'v2', client: 'CathayCrewLink' });
        if (username) qs.set('username', username);
        else qs.set('userid', userid);

        const upstream = await fetch(`https://www.simbrief.com/api/xml.fetcher.php?${qs.toString()}`, {
          signal: AbortSignal.timeout(10000)
        });
        const text = await upstream.text();
        let parsed;
        try {
          parsed = JSON.parse(text);
        } catch {
          sendJson(res, 502, { error: 'SimBrief returned non-JSON response (verify Pilot ID or Navigraph Alias).' });
          return;
        }
        if (!upstream.ok || parsed?.fetch?.status?.startsWith('Error')) {
          sendJson(res, 400, { error: parsed?.fetch?.status || 'Unable to fetch SimBrief OFP.' });
          return;
        }
        sendJson(res, 200, normalizeSimBriefPayload(parsed));
      } catch (err) {
        sendJson(res, 502, { error: `SimBrief fetch failed: ${err.message}` });
      }
      return;
    }

    if (pathname === '/api/career' && req.method === 'GET') {
      try {
        const raw = await fs.readFile(careerFilePath, 'utf8');
        sendJson(res, 200, { exists: true, state: JSON.parse(raw) });
      } catch {
        sendJson(res, 200, { exists: false, state: null });
      }
      return;
    }

    if (pathname === '/api/career' && req.method === 'POST') {
      try {
        const body = await readJsonBody(req);
        if (!body || !body.pilot || !body.careerStats) {
          sendJson(res, 400, { error: 'Invalid career state payload' });
          return;
        }
        const tmpPath = `${careerFilePath}.tmp-${Date.now()}`;
        await fs.writeFile(tmpPath, JSON.stringify(body, null, 2), 'utf8');
        await fs.rename(tmpPath, careerFilePath);
        sendJson(res, 200, { saved: true });
      } catch (err) {
        sendJson(res, 500, { error: err.message });
      }
      return;
    }

    if (pathname === '/api/schedules/live' && req.method === 'GET') {
      const rawStart = (reqUrl.searchParams.get('startDate') || '').trim();
      const startDateStr = /^\d{4}-\d{2}-\d{2}$/.test(rawStart) ? rawStart : getTodayHkgDateStr();
      const rawDays = Number(reqUrl.searchParams.get('days'));
      const days = Number.isFinite(rawDays) ? Math.max(1, Math.min(14, Math.round(rawDays))) : 7;
      const scope = reqUrl.searchParams.get('scope') === 'all_cx' ? 'all_cx' : 'a21n';
      const refreshParam = (reqUrl.searchParams.get('refresh') || '').trim().toLowerCase();
      const bypassCache = refreshParam === '1' || refreshParam === 'true';
      const airlabsApiKey = String(req.headers['x-airlabs-key'] || process.env.AIRLABS_API_KEY || '').trim();
      const keyTag = airlabsApiKey ? `${airlabsApiKey.length}:${airlabsApiKey.slice(-4)}` : 'nokey';
      const cacheKey = `${startDateStr}|${days}|${scope}|${keyTag}`;

      const cachedEntry = scheduleCache.get(cacheKey);
      if (!bypassCache && cachedEntry && (Date.now() - cachedEntry.storedAtMs) < SCHEDULE_CACHE_TTL_MS) {
        sendJson(res, 200, { ...cachedEntry.data, cached: true });
        return;
      }

      try {
        const result = await fetchUpcomingSchedules({
          startDateStr,
          days,
          scope,
          airlabsApiKey,
          fetcher: scheduleFetcher
        });
        if ((result.liveDateCount + result.rollingDateCount) > 0) {
          scheduleCache.set(cacheKey, {
            storedAtMs: Date.now(),
            data: result
          });
        }
        sendJson(res, 200, { ...result, cached: false });
      } catch (err) {
        sendJson(res, 502, { ok: false, error: `Live schedule fetch failed: ${err.message}` });
      }
      return;
    }

    // ---------- STATIC FILE SERVER ----------
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405);
      res.end('Method Not Allowed');
      return;
    }

    const relPath = pathname === '/' ? '/index.html' : pathname;
    const resolved = path.resolve(ROOT_DIR, `.${relPath}`);
    if (!resolved.startsWith(ROOT_DIR + path.sep) && resolved !== path.join(ROOT_DIR, 'index.html')) {
      res.writeHead(403);
      res.end('Forbidden');
      return;
    }

    try {
      const stat = await fs.stat(resolved);
      if (stat.isDirectory()) {
        res.writeHead(403);
        res.end('Forbidden');
        return;
      }
      const ext = path.extname(resolved).toLowerCase();
      const content = await fs.readFile(resolved);
      res.writeHead(200, { 'Content-Type': MIME_TYPES[ext] || 'application/octet-stream' });
      if (req.method === 'HEAD') res.end();
      else res.end(content);
    } catch {
      res.writeHead(404);
      res.end('Not Found');
    }
  });

  return {
    server,
    tracker,
    async start() {
      await new Promise((resolve) => server.listen(port, host, resolve));
      if (scClient) scClient.start();
      const addr = server.address();
      return { port: addr.port, host: addr.address };
    },
    async close() {
      clearInterval(keepaliveTimer);
      if (demoRunner) {
        demoRunner.stop();
        demoRunner = null;
      }
      if (scClient) scClient.stop();
      for (const res of sseClients) {
        try {
          res.end();
        } catch {}
      }
      sseClients.clear();
      server.closeAllConnections?.();
      await new Promise((resolve) => server.close(resolve));
    }
  };
}

// CLI Entrypoint
if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  const isDemoFlag = process.argv.includes('--demo');
  const port = Number(process.env.PORT) || 3210;
  const host = process.env.HOST || '127.0.0.1';
  const bridge = createAcarsServer({ port, host, enableSimConnect: !isDemoFlag });

  bridge.start().then((info) => {
    console.log(`Cathay CrewLink ACARS Bridge listening on http://${info.host}:${info.port}`);
    console.log(isDemoFlag
      ? 'Running in Demo Mode (SimConnect disabled).'
      : 'Listening for MSFS 2024 / 2020 via SimConnect...');
  });

  const shutdown = async () => {
    await bridge.close();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}
