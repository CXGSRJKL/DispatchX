/**
 * Reads where a highlighted NOTAM applies: a taxiway section, a runway, a stand or a point.
 *
 * Closures come from the same reading that sorts the list (statedClosures() in engine/notams.js): only a
 * closure of which every word is understood has a place. A crane or works given by position has one only
 * when the whole notice says, in words understood, that it is there now.
 */
import { cleanNotice, readsWhole, runwayId, statedClosures } from './notams.js';

export { runwayId };

const RWY = '(?:RWYS?|RUNWAYS?)';
const RUNWAY_ID = '\\d{1,2}[LRC]?';
const LAT_LON_TEXT = '\\d{6}(?:\\.\\d+)?\\s*[NS]\\s*[/,]?\\s*\\d{7}(?:\\.\\d+)?\\s*[EW]';
const LAT_LON = /(\d{2})(\d{2})(\d{2}(?:\.\d+)?)\s*([NS])\s*[/,]?\s*(\d{3})(\d{2})(\d{2}(?:\.\d+)?)\s*([EW])/g;
const THRESHOLD_TEXT = `\\d+\\s*M\\s+(?:BEYOND|BEFORE|PRIOR\\s+TO)\\s+(?:THR\\s+(?:OF\\s+)?(?:${RWY}\\s*)?${RUNWAY_ID}|${RWY}\\s*${RUNWAY_ID}\\s+THR)\\s+AND\\s+\\d+\\s*M\\s+(?:LEFT|RIGHT|L|R)\\s+OF\\s+(?:RCL|${RWY}\\s+(?:CL|C/L|CENT(?:RE|ER)LINE))`;
const THRESHOLD = new RegExp(
  `(\\d+)\\s*M\\s+(BEYOND|BEFORE|PRIOR\\s+TO)\\s+(?:THR\\s+(?:OF\\s+)?(?:${RWY}\\s*)?(${RUNWAY_ID})|${RWY}\\s*(${RUNWAY_ID})\\s+THR)\\s+AND\\s+(\\d+)\\s*M\\s+(LEFT|RIGHT|L|R)\\s+OF\\s+(?:RCL|${RWY}\\s+(?:CL|C/L|CENT(?:RE|ER)LINE))`
);

// ---------- "It is there now" ----------

const CRANE = '(?:(?:MOBILE|TOWER|CRAWLER|TEMPORARY|TEMPO)\\s+){0,2}CRANES?(?:\\s*\\(\\s*S\\s*\\))?';
const OBSTACLE_SUBJECT = `(?:(?:OBST|OBSTACLE)\\s*:?\\s+)?${CRANE}(?:\\s*\\(\\s*ASN\\s+[A-Z0-9-]{1,40}\\s*\\))?`;
const WORKS_SUBJECT = '(?:WIP|WORKS?\\s+IN\\s+PROGRESS|(?:(?:PAVEMENT|PVMT|CIVIL)\\s+)?(?:CONSTRUCTION|CONST|MAINT|MAINTENANCE|RESURFACING|REPAIR)(?:\\s+WORKS?)?(?:\\s+IN\\s+PROGRESS)?|WORKS)';
const PRESENT = '(?:\\s+(?:IS|ARE))?(?:\\s+(?:ERECTED|INSTALLED|OPR|OPERATING|IN\\s+OPERATION|PRESENT|ACTIVE|IN\\s+PROGRESS|LOCATED))?';
const AT_PSN = '(?:\\s+(?:AT|ON))?(?:\\s+(?:PSN|POSITION)\\s*:?)?';
const RADIUS = '(?:RADIUS\\s+(?:OF\\s+)?\\d+(?:\\.\\d+)?\\s*(?:NM|M|FT)|\\d+(?:\\.\\d+)?\\s*(?:NM|M|FT)\\s+RADIUS)';
const WHERE = [
  `(?:${AT_PSN}|\\s+(?:WI|WITHIN)\\s+(?:A\\s+)?${RADIUS}\\s+(?:OF|CENTRED\\s+ON|CENTERED\\s+ON)(?:\\s+PSN)?)\\s*${LAT_LON_TEXT}`,
  `(?:\\s+(?:IN|WI|WITHIN))?(?:\\s+THE)?\\s+AREA\\s+BOUNDED\\s+BY(?:\\s+PSN)?(?:\\s*(?:,|-|TO(?![A-Z]))?\\s*(?:PSN\\s*)?${LAT_LON_TEXT}){3,12}`,
  `(?:\\s+(?:AT|ON))?\\s+${THRESHOLD_TEXT}`
].join('|');
const AMOUNT = '\\d+(?:\\.\\d+)?\\s*(?:FT|M)(?![A-Z])(?:\\s*(?:AGL|AMSL))?';
const DETAIL = [
  `(?:(?:WITH\\s+)?(?:MAX(?:IMUM)?\\s+)?(?:HGT|HEIGHT|ELEV|ELEVATION)\\s*:?\\s*)?${AMOUNT}(?:\\s*(?:/\\s*)?\\(?\\s*${AMOUNT}\\s*\\)?)?`,
  // One word at a time: a repetition inside a repetition takes minutes to fail.
  '(?:(?:DAY\\s+AND\\s+NIGHT|NOT)\\s+)?(?:MARKED|FLAGGED|LGTD|LIT|LIGHTED)',
  '(?:AND\\s+|&\\s*)(?:MARKED|FLAGGED|LGTD|LIT|LIGHTED)',
  RADIUS,
  '\\(\\s*\\d+(?:\\.\\d+)?\\s*NM\\s+[NSEW]{1,3}\\s+[A-Z0-9 ]{2,30}\\)',
  '(?:DUE(?:\\s+TO)?|FOR)\\s+(?:WIP|WORKS?|CONSTRUCTION|MAINT)',
  '(?:DLY\\s+)?\\d{4}-\\d{4}(?:\\s+DLY)?|H24|AT\\s+ALL\\s+TIMES',
  '(?:WEF\\s+|FM\\s+)?\\d{10}(?:\\s*(?:-|TO|TIL)\\s*(?:\\d{10}|PERM|UFN))?(?:\\s*EST)?'
].join('|');
const statement = (subject) => new RegExp(`(?:${subject})${PRESENT}(?:${WHERE})`, 'y');
const STATEMENT = { OBSTACLE: statement(OBSTACLE_SUBJECT), WORKS: statement(WORKS_SUBJECT) };
const NEXT_DETAIL = new RegExp(`\\s*[,:]?\\s*(?:${DETAIL})`, 'y');

/** Whether nothing but details follows `from`. They are read one at a time and never gone back over. */
function detailsOnly(sentence, from) {
  for (let at = from; at < sentence.length; at = NEXT_DETAIL.lastIndex) {
    NEXT_DETAIL.lastIndex = at;
    if (!NEXT_DETAIL.test(sentence) || NEXT_DETAIL.lastIndex === at) return false;
  }
  return true;
}

/** A statement that it is there: subject, position, and then details only. */
function isStatement(kind, sentence) {
  STATEMENT[kind].lastIndex = 0;
  return STATEMENT[kind].test(sentence) && detailsOnly(sentence, STATEMENT[kind].lastIndex);
}

/**
 * Whether the whole notice says that it is there: one statement of presence at a position, and nothing
 * else but details and sentences that are understood. "REMOVED", "NOT ERECTED" and the like are not.
 */
function saysPresent(kind, words) {
  // "PSN 512833.5N": a full stop inside a number ends nothing.
  const sentences = words.replace(/\s+/g, ' ').split(/[.;!?]+(?=\s|$)/).map((s) => s.trim()).filter(Boolean);
  const stated = new Set(sentences.filter((s) => isStatement(kind, s)));
  return stated.size > 0 && sentences.every((s) => stated.has(s) || detailsOnly(s, 0) || readsWhole(s));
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

/** One understood surface as a place; aprons and the whole aerodrome have none. */
function closurePlace({ type, id, from, to }) {
  if (type === 'TAXIWAY') return [{ type, name: id, from, to }];
  if (type === 'RUNWAY') return [{ type, ends: id.split('/').map((end) => runwayId(end.trim())) }];
  return type === 'STAND' ? [{ type, id }] : [];
}

const namesOfKind = (names, kind) => names.filter((name) => name.startsWith(`${kind} `)).map((name) => name.slice(kind.length + 1));

const NOTHING = 'the exact place could not be read from the text';
const MAX_NOTICE = 5000;

/**
 * @returns {{places: object[], reason: string, open?: string[]}} `reason` says why nothing, or not
 *   everything, can be shown; `open` names the surfaces the notice gives as usable or does not close.
 */
export function readNotamPlaces({ kind = '', text = '' } = {}) {
  if (kind.endsWith('_CLOSED') || kind === 'RESTRICTED') {
    const read = statedClosures(text);
    if (kind === 'RESTRICTED') return { places: [], reason: read.reason || 'nothing to place for this kind of notice' };
    // A surface named twice is closed once.
    const runways = namesOfKind(read.open, 'RUNWAY');
    const stands = namesOfKind(read.open, 'STAND');
    const places = [...new Map(read.closures.flatMap((c) => c.items.flatMap(closurePlace)).map((p) => [JSON.stringify(p), p])).values()]
      .map((p) => {
        if (p.type === 'RUNWAY' && runways.length) return { ...p, open: runways };
        return p.type === 'STAND' && stands.length ? { ...p, open: stands } : p;
      });
    // Aprons and the whole aerodrome have nothing to put there.
    const flat = read.closures.some((c) => c.items.some((i) => !closurePlace(i).length));
    const reason = [read.reason, places.length && flat ? 'an apron or aerodrome closure has nothing to show' : ''].filter(Boolean).join('; ');
    return { places, reason: places.length ? reason : reason || NOTHING, open: read.open };
  }
  if (kind !== 'OBSTACLE' && kind !== 'WORKS') return { places: [], reason: 'nothing to place for this kind of notice' };
  const words = cleanNotice(String(text).slice(0, MAX_NOTICE + 1));
  if (kind === 'OBSTACLE' && !/\bCRANES?\b/.test(words)) return { places: [], reason: 'no matching model for this obstacle' };
  let places = points(words);
  if (kind === 'OBSTACLE' && places.length === 0) places = thresholdPlace(words);
  if (places.length === 0) return { places, reason: NOTHING };
  if (words.length > MAX_NOTICE || !saysPresent(kind, words)) {
    return { places: [], reason: `the text does not clearly say that the ${kind === 'OBSTACLE' ? 'crane is' : 'works are'} there now, so nothing is placed` };
  }
  return { places, reason: '' };
}
