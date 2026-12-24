/**
 * Reads where a highlighted NOTAM applies: a taxiway section, a runway, a stand or a point.
 *
 * The rules are strict on purpose. A closure that is only half understood could put barriers on an
 * open taxiway, so wording that does not match a known pattern returns no place at all.
 */

const TWY = '(?:TWYS?|TXLS?|TAXIWAYS?|TAXILANES?)';
const RWY = '(?:RWYS?|RUNWAYS?)';
const NAME = '(?:[A-Z]{1,2}\\d{1,3}[A-Z]?|[A-Z]{1,2}|\\d{1,3}[A-Z]?)';
const RUNWAY_ID = '\\d{1,2}[LRC]?';
const STAND_ID = '[A-Z]{0,2}\\d{1,3}[A-Z]?';
const AND = '(?:\\s*,\\s*(?:AND\\s+)?|\\s+AND\\s+)';
const CLOSED = '(?:(?:IS|ARE|WILL\\s+BE)\\s+)?(?:CLSD|CLOSED)\\b';
// What may follow "CLSD" for the whole thing to be closed. "CLSD NORTH OF..." or "CLSD BTN..." is not in it.
const WHOLE = '(?=\\s*(?:$|[.,;:]|(?:DUE|FOR|TIL|TILL|UNTIL|H24|WIP)\\b|TO\\s+ALL\\b|\\d{10}))';

const END_REF = `(?:(${TWY}|${RWY})\\s*)?(${RUNWAY_ID}(?:\\s*/\\s*${RUNWAY_ID})?|${NAME})\\b`;
const SECTION = new RegExp(`\\b${TWY}\\s+(${NAME})\\s+(?:${CLOSED}\\s+)?(?:BTN|BETWEEN)\\s+${END_REF}\\s+(?:AND|TO)\\s+${END_REF}`, 'g');
const WHOLE_TAXIWAY = new RegExp(
  `(?<!\\b(?:OF|TO|FROM|FM|VIA|AND|NEAR|ABM|BEHIND|ON|AT|WITH|ADJ)\\s)\\b${TWY}\\s+(${NAME}(?:${AND}(?:${TWY}\\s+)?${NAME})*)\\s+${CLOSED}${WHOLE}`, 'g'
);
const WHOLE_RUNWAY = new RegExp(`\\b${RWY}\\s*(${RUNWAY_ID})(?:\\s*/\\s*(${RUNWAY_ID}))?\\s+${CLOSED}(?:${WHOLE}|(?=\\s+EXC))`, 'g');
const WHOLE_STAND = new RegExp(`\\b(?:STANDS?|GATES?|(?:(?:PRKG|PARKING)\\s+)?BAYS?)\\s+(${STAND_ID}(?:${AND}${STAND_ID})*)\\s+${CLOSED}${WHOLE}`, 'g');
const ONLY_PART = /\b(?:PORTION|PART|SECTION|INTERSECTIONS?|JUNCTION|ACCESS|ENTRY|EXIT|BTN|BETWEEN)\b/;

const LAT_LON = /(\d{2})(\d{2})(\d{2}(?:\.\d+)?)\s*([NS])\s*[/,]?\s*(\d{3})(\d{2})(\d{2}(?:\.\d+)?)\s*([EW])/g;
const THRESHOLD = new RegExp(
  `(\\d+)\\s*M\\s+(BEYOND|BEFORE|PRIOR\\s+TO)\\s+(?:THR\\s+(?:OF\\s+)?(?:${RWY}\\s*)?(${RUNWAY_ID})|${RWY}\\s*(${RUNWAY_ID})\\s+THR)\\s+AND\\s+(\\d+)\\s*M\\s+(LEFT|RIGHT|L|R)\\s+OF\\s+(?:RCL|${RWY}\\s+(?:CL|C/L|CENT(?:RE|ER)LINE))`
);

/** "4L" -> "04L", so names compare equal however the notice writes them. */
export function runwayId(value) {
  const m = /^(\d{1,2})([LRC]?)$/.exec(String(value || '').trim().toUpperCase());
  return m ? `${m[1].padStart(2, '0')}${m[2]}` : '';
}

function endRef(kind, name) {
  const isRunway = /^(?:RWY|RUNWAY)/.test(kind || '');
  return isRunway ? { runway: runwayId(name.split('/')[0]) } : { taxiway: name };
}

function taxiwayPlaces(words) {
  const places = [];
  const rest = words.replace(SECTION, (match, name, fromKind, from, toKind, to, offset) => {
    const before = words.slice(0, offset);
    const after = words.slice(offset + match.length).split(/\.(?:\s|$)/)[0];
    const closedInside = /\b(?:CLSD|CLOSED)\b/.test(match);
    const closedAfter = /\b(?:CLSD|CLOSED)\b/.test(after) && !/\b(?:AVBL|OPEN|USABLE)\b/.test(after);
    // "THE FLW TWY CLSD: TWY E BTN ..." announces the closure before the list.
    const closedBefore = /\b(?:CLSD|CLOSED)\b[^.]*:/.test(before);
    if (closedInside || closedAfter || closedBefore) {
      places.push({ type: 'TAXIWAY', name, from: endRef(fromKind, from), to: endRef(toKind, to) });
    }
    return ' ; ';
  });
  if (!ONLY_PART.test(rest)) {
    for (const m of rest.matchAll(WHOLE_TAXIWAY)) {
      for (const name of splitList(m[1])) places.push({ type: 'TAXIWAY', name, from: null, to: null });
    }
  }
  return places;
}

function splitList(list) {
  return list
    .split(/\s*,\s*(?:AND\s+)?|\s+AND\s+/)
    .map((item) => item.replace(new RegExp(`^${TWY}\\s+`), '').trim())
    .filter(Boolean);
}

function points(words) {
  const found = [...words.matchAll(LAT_LON)].map((m) => {
    const lat = Number(m[1]) + Number(m[2]) / 60 + Number(m[3]) / 3600;
    const lon = Number(m[5]) + Number(m[6]) / 60 + Number(m[7]) / 3600;
    return { type: 'POINT', lat: m[4] === 'S' ? -lat : lat, lon: m[8] === 'W' ? -lon : lon };
  });
  if (found.length > 2 && /\b(?:AREA|BOUNDED|ZONE)\b/.test(words)) {
    const mean = (key) => found.reduce((sum, p) => sum + p[key], 0) / found.length;
    return [{ type: 'POINT', lat: mean('lat'), lon: mean('lon') }];
  }
  return found.slice(0, 5);
}

function thresholdPlace(words) {
  const m = THRESHOLD.exec(words);
  if (!m) return [];
  return [{
    type: 'THRESHOLD',
    runway: runwayId(m[3] || m[4]),
    beyondM: m[2] === 'BEYOND' ? Number(m[1]) : -Number(m[1]),
    rightM: m[6].startsWith('R') ? Number(m[5]) : -Number(m[5])
  }];
}

/**
 * @returns {{places: object[], reason: string}} `reason` says why nothing can be shown.
 */
export function readNotamPlaces({ kind = '', text = '' } = {}) {
  const words = String(text)
    .toUpperCase()
    .replace(/\(\s*(?:INCLUDED|EXCLUDED|INCL|EXCL|INC|EXC)\s*\)/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  let places = [];
  if (kind === 'TAXIWAY_CLOSED') places = taxiwayPlaces(words);
  else if (kind === 'RUNWAY_CLOSED') {
    if (!ONLY_PART.test(words)) {
      places = [...words.matchAll(WHOLE_RUNWAY)].map((m) => ({ type: 'RUNWAY', ends: [runwayId(m[1]), runwayId(m[2])].filter(Boolean) }));
    }
  } else if (kind === 'STAND_CLOSED') {
    places = [...words.matchAll(WHOLE_STAND)].flatMap((m) => splitList(m[1]).map((id) => ({ type: 'STAND', id })));
  } else if (kind === 'OBSTACLE') {
    if (!/\bCRANES?\b/.test(words)) return { places: [], reason: 'no matching model for this obstacle' };
    places = points(words);
    if (places.length === 0) places = thresholdPlace(words);
  } else if (kind === 'WORKS') places = points(words);
  else return { places: [], reason: 'nothing to place for this kind of notice' };
  return { places, reason: places.length ? '' : 'the exact place could not be read from the text' };
}
