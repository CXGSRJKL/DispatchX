/**
 * Random ground events: at most one per flight, rolled once when the flight is armed. Pure: the roll
 * takes its random source, and the messages take plain values.
 */
import { makeMessage } from './ioc.js';

const SEVERITIES = ['minor', 'moderate', 'severe'];

/** Chance of an event on one flight, per "IOC events" setting. */
export const GROUND_EVENT_CHANCE = Object.freeze({ off: 0, realistic: 0.05, normal: 0.1, frequent: 0.25 });
const MAX_CHANCE = 0.5;

/** `minutes` is how long it blocks the way; a surprise closure stays until you leave. */
export const GROUND_EVENTS = Object.freeze({
  TAXIWAY_BREAKDOWN: Object.freeze({
    id: 'GND_TAXIWAY_BREAKDOWN', label: 'Broken-down airliner on a taxiway', weight: 0.4,
    severity: Object.freeze({ minor: 0.4, moderate: 0.45, severe: 0.15 }),
    minutes: Object.freeze({ minor: 6, moderate: 12, severe: 20 })
  }),
  RUNWAY_BLOCKED: Object.freeze({
    id: 'GND_RUNWAY_BLOCKED', label: 'Disabled aircraft on the landing runway', weight: 0.25,
    severity: Object.freeze({ minor: 0.35, moderate: 0.45, severe: 0.2 }),
    minutes: Object.freeze({ minor: 12, moderate: 22, severe: 35 })
  }),
  SURPRISE_CLOSURE: Object.freeze({
    id: 'GND_SURPRISE_CLOSURE', label: 'Surprise taxiway closure', weight: 0.35,
    severity: Object.freeze({ moderate: 1 }),
    minutes: null
  })
});

/** The events in the shape the Jev question builder reads. Jev may only shift their odds and severity. */
export const GROUND_EVENT_SCENARIOS = Object.freeze(Object.values(GROUND_EVENTS).map((e) => Object.freeze({
  id: e.id, title: e.label, implementationTier: 1, severity: e.severity
})));

function pickWeighted(entries, roll) {
  const total = entries.reduce((sum, [, w]) => sum + w, 0);
  let left = roll * total;
  for (const [key, w] of entries) {
    left -= w;
    if (left < 0) return key;
  }
  return entries.at(-1)[0];
}

/**
 * @param {object} input
 * @param {() => number} input.rng  seeded per flight, so re-arming gives the same answer
 * @param {Record<string, number>} [input.rateMultipliers]  by event id, from Jev
 * @param {Record<string, object>} [input.severityWeights]  by event id, from Jev
 * @returns {{kind, severity, where: 'ORIG'|'DEST', triggerPct: number, seed: number}|null}
 */
export function rollGroundEvent({ rng, frequency = 'normal', rateMultipliers = null, severityWeights = null }) {
  // Always the same number of rolls, so one setting never changes what another flight gets.
  const [chance, kindRoll, severityRoll, whereRoll, triggerRoll, seedRoll] = Array.from({ length: 6 }, () => Math.max(0, Math.min(0.999999, Number(rng()) || 0)));
  const weights = Object.entries(GROUND_EVENTS).map(([kind, e]) => [kind, e.weight * (rateMultipliers?.[e.id] ?? 1)]);
  const total = weights.reduce((sum, [, w]) => sum + w, 0);
  if (chance >= Math.min(MAX_CHANCE, (GROUND_EVENT_CHANCE[frequency] ?? GROUND_EVENT_CHANCE.normal) * total)) return null;
  const kind = pickWeighted(weights, kindRoll);
  const event = GROUND_EVENTS[kind];
  const severity = pickWeighted(Object.entries(severityWeights?.[event.id] || event.severity), severityRoll);
  return {
    kind,
    severity: SEVERITIES.includes(severity) ? severity : 'moderate',
    where: kind === 'TAXIWAY_BREAKDOWN' && whereRoll < 0.5 ? 'ORIG' : 'DEST',
    triggerPct: Math.round(35 + triggerRoll * 35),
    seed: Math.floor(seedRoll * 1e9)
  };
}

const minutesText = (minutes) => `${minutes} MIN`;

/** The ACARS message when an event starts. */
export function groundEventMessage(event, { flight = {}, alternates = '', key = '' } = {}) {
  const { kind, icao, place, minutes, otherRunway, notamId } = event;
  const base = {
    source: 'IOC', reg: flight.aircraftReg || '', flight: flight.flightNumber || '', dateStr: flight.dateStr || '',
    kind: `GROUND:${kind}`, key: `gnd:${key}:START`
  };
  const atc = 'ATC MAY NOT KNOW ABOUT THIS.';
  if (kind === 'TAXIWAY_BREAKDOWN') {
    return makeMessage({
      ...base, severity: 'ADVISORY', title: `TAXIWAY BLOCKED AT ${icao}`,
      body: `DISABLED AIRCRAFT ON ${place} AT ${icao}. A TUG IS WITH IT. TAXI ANOTHER WAY, OR WAIT ABOUT ${minutesText(minutes)}${event.fromLanding ? ' FROM YOUR LANDING' : ''}. ${atc}`
    });
  }
  if (kind === 'RUNWAY_BLOCKED') {
    const advice = otherRunway ? 'PLAN ANOTHER RUNWAY, OR HOLD.' : 'NO OTHER LONG RUNWAY IS OPEN: HOLD, OR DIVERT IF FUEL IS SHORT.';
    return makeMessage({
      ...base, severity: 'WARNING', title: `${place} BLOCKED AT ${icao}`,
      body: `DISABLED AIRCRAFT ON ${place} AT ${icao}. EXPECTED CLEAR IN ABOUT ${minutesText(minutes)}. ${advice}${alternates ? ` SUITABLE ALTERNATES: ${alternates}.` : ''} DO NOT LAND ON IT UNTIL YOU GET THE ALL-CLEAR. ${atc} THE PILOT DECIDES.`
    });
  }
  return makeMessage({
    ...base, severity: 'ADVISORY', title: `LATE NOTAM ${icao}`,
    body: `${notamId} ${icao}: ${place} CLOSED DUE TO URGENT WORKS. NOT IN YOUR OFP. PLAN ANOTHER TAXI ROUTE. ${atc} SIMULATED NOTICE.`
  });
}

/** The message when the way is free again; a surprise closure has none. */
export function groundEventClearedMessage(event, { flight = {}, key = '' } = {}) {
  return makeMessage({
    source: 'IOC', severity: 'INFO', title: `${event.place} OPEN AT ${event.icao}`,
    body: `${event.place} AT ${event.icao} IS OPEN AGAIN. THE AIRCRAFT WAS TOWED AWAY.`,
    reg: flight.aircraftReg || '', flight: flight.flightNumber || '', dateStr: flight.dateStr || '',
    kind: `GROUND:${event.kind}`, key: `gnd:${key}:CLEAR`
  });
}

// ---------- Which airliner ----------

const TYPES = /[_ ](A318|A319|A320|A321|A19N|A20N|A21N|B736|B737|B738|B739|B37M|B38M|B39M)[_ ]/;
const AIRLINES = [
  [/^VH|^VM/, 'CPA HKE CRK HDA CSN CES'], [/^RC/, 'CAL EVA MDA TTW SJX'], [/^Z/, 'CCA CES CSN CHH CSZ CXA'],
  [/^R[JO]/, 'ANA JAL APJ JJP SFJ'], [/^RK/, 'KAL AAR JJA TWB ABL'], [/^W/, 'SIA MAS AXM GIA TGW CTV'],
  [/^V/, 'THA AIQ HVN VJC IGO AIC'], [/^Y/, 'QFA VOZ JST'], [/^N/, 'ANZ JST'], [/^[KC]/, 'AAL UAL DAL SWA JBU ACA WJA'],
  [/^[EL]/, 'BAW DLH AFR KLM EZY RYR SAS IBE SWR AUA WZZ'], [/^O/, 'UAE FDB QTR ABY SVA GFA']
];

/** Up to four narrowbody models from `titles`, local airlines first, for one stranded aircraft. */
export function pickAirliners(titles, icao, rng) {
  const usable = (Array.isArray(titles) ? titles : []).filter((t) => /^FSLTL/i.test(t) && TYPES.test(t) && !/historic|retro|cargo|stub/i.test(t));
  const local = (AIRLINES.find(([re]) => re.test(icao))?.[1] || '').split(' ').filter(Boolean);
  const airline = local.length ? new RegExp(`[_ ](?:${local.join('|')})(?![A-Z0-9])`) : null;
  const near = airline ? usable.filter((t) => airline.test(t)) : [];
  const pool = near.length ? near : usable;
  const out = [];
  for (let i = 0; i < 4 && out.length < pool.length; i += 1) {
    const title = pool[Math.floor(rng() * pool.length)];
    if (!out.includes(title)) out.push(title);
  }
  return out;
}
