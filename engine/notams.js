/**
 * NOTAM briefing: takes the airport NOTAMs that SimBrief puts in an OFP, picks out the closures,
 * works, cranes and restrictions a crew will meet, and says whether each applies around the time of
 * the flight.
 */

/** A NOTAM counts as active when it applies at any point within this long of the airport time. */
export const NOTAM_WINDOW_MIN = 60;

/** Highlighted kinds, most serious first. */
export const NOTAM_KINDS = {
  AIRPORT_CLOSED: { label: 'Airport closed', rank: 0 },
  RUNWAY_CLOSED: { label: 'Runway closed', rank: 1 },
  TAXIWAY_CLOSED: { label: 'Taxiway closed', rank: 2 },
  STAND_CLOSED: { label: 'Stand / apron closed', rank: 3 },
  OBSTACLE: { label: 'Crane / obstacle', rank: 4 },
  WORKS: { label: 'Works', rank: 5 },
  RESTRICTED: { label: 'Restriction', rank: 6 }
};

const TIMING_RANK = { ACTIVE: 0, CHECK: 1, OFF_HOURS: 2, LATER: 3, ENDED: 4 };

const RUNWAY_SUBJECTS = new Set(['MR', 'MT', 'MD', 'MS', 'MU', 'MW']);
const TAXIWAY_SUBJECTS = new Set(['MX', 'MY']);
const STAND_SUBJECTS = new Set(['MK', 'MN', 'MP']);
const OBSTACLE_SUBJECTS = new Set(['OB', 'OL']);

const CLOSED = '(?:CLSD|CLOSED)';
const RUNWAY_CLOSED_TEXT = new RegExp(`\\b(?:RWYS?|RUNWAYS?)\\s*\\d{1,2}[LRC]?(?:\\s*/\\s*\\d{1,2}[LRC]?)?\\s+(?:IS\\s+|WILL\\s+BE\\s+)?${CLOSED}\\b`);
const TAXIWAY_CLOSED_TEXT = new RegExp(`\\b(?:TWYS?|TXLS?|TAXIWAYS?|TAXILANES?)\\b[^.]*\\b${CLOSED}\\b`);
const STAND_CLOSED_TEXT = new RegExp(`\\b(?:STANDS?|GATES?|APRONS?|RAMPS?|(?:PRKG|PARKING)\\s+BAYS?)\\b[^.]*\\b${CLOSED}\\b`);
const AIRPORT_CLOSED_TEXT = new RegExp(`\\b(?:AD|AP|AIRPORT|AERODROME)\\s+(?:IS\\s+|WILL\\s+BE\\s+)?${CLOSED}\\b`);
// "CLSD TO ACFT WINGSPAN MORE THAN 214FT" limits who may use it; it does not close it.
const PARTLY_CLOSED_TEXT = /\b(?:CLSD|CLOSED)\s+TO\s+(?!ALL\b)|(?<=\b(?:AD|AP|AIRPORT|AERODROME)\s+)(?:CLSD|CLOSED)\s+EXC(?:EPT)?\b/g;
const OBSTACLE_TEXT = /\b(?:CRANES?|OBST)\b/;
const WORKS_TEXT = /\b(?:WIP|WORKS?\s+IN\s+PROGRESS|CONSTRUCTION|RESURFACING|(?:MEN|PERS|PERSONNEL)\s+AND\s+EQPT)\b/;

function isoOrNull(value) {
  if (!value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

function asList(value) {
  if (Array.isArray(value)) return value;
  return value && typeof value === 'object' ? [value] : [];
}

function text(value) {
  return typeof value === 'string' ? value.trim() : '';
}

function coordinate(value) {
  const number = Number.parseFloat(value);
  return Number.isFinite(number) ? number : null;
}

function closedKind(subject) {
  if (subject === 'FA') return 'AIRPORT_CLOSED';
  if (RUNWAY_SUBJECTS.has(subject)) return 'RUNWAY_CLOSED';
  if (TAXIWAY_SUBJECTS.has(subject)) return 'TAXIWAY_CLOSED';
  if (STAND_SUBJECTS.has(subject)) return 'STAND_CLOSED';
  return null;
}

/**
 * Sort one NOTAM into a highlighted kind, or null for everything else. The Q-code (the five-letter
 * official subject and status, such as QMXLC for "taxiway closed") decides first. Many closures are
 * filed under a vague code, so the wording is read too, but only on notices about the airport's
 * surfaces: a drone permit over a "construction site" or an approach note about a closed runway
 * must not show up as works or a closure.
 */
export function classifyNotam({ qcode = '', body = '', isObstacle = false } = {}) {
  const code = /^Q[A-Z]{4}$/.test(qcode) ? qcode : '';
  const subject = code.slice(1, 3);
  const status = code.slice(3, 5);
  const allWords = String(body).toUpperCase().replace(/\s+/g, ' ');
  const words = allWords.replace(PARTLY_CLOSED_TEXT, 'LIMITED ');
  const onlyPartlyClosed = words !== allWords && !/\b(?:CLSD|CLOSED)\b/.test(words);

  if (status === 'LC' && closedKind(subject)) return onlyPartlyClosed ? 'RESTRICTED' : closedKind(subject);
  if (isObstacle || OBSTACLE_SUBJECTS.has(subject)) return 'OBSTACLE';

  const aboutSurfaces = !code || subject === 'XX' || subject === 'FA' || subject.startsWith('M');
  if (!aboutSurfaces) return null;

  if (AIRPORT_CLOSED_TEXT.test(words)) return 'AIRPORT_CLOSED';
  if (RUNWAY_CLOSED_TEXT.test(words)) return 'RUNWAY_CLOSED';
  if (TAXIWAY_CLOSED_TEXT.test(words)) return 'TAXIWAY_CLOSED';
  if (STAND_CLOSED_TEXT.test(words)) return 'STAND_CLOSED';
  if (OBSTACLE_TEXT.test(words)) return 'OBSTACLE';
  if (status === 'HW' || WORKS_TEXT.test(words)) return 'WORKS';
  if (onlyPartlyClosed) return 'RESTRICTED';
  if (closedKind(subject) && (status.startsWith('L') || subject === 'MD' || subject === 'MT')) return 'RESTRICTED';
  return null;
}

/** Read plain daily hours such as "DLY 2200-2359" or "0000-0400 1800-2200"; null when it is anything else. */
function parseDailyHours(schedule) {
  const body = schedule.toUpperCase().replace(/^(?:DLY|DAILY)\s+/, '').trim();
  if (!/^\d{4}-\d{4}(?:(?:\s*,\s*|\s+AND\s+|\s+)\d{4}-\d{4})*$/.test(body)) return null;
  const spans = [...body.matchAll(/(\d{2})(\d{2})-(\d{2})(\d{2})/g)].map((m) => m.slice(1).map(Number));
  if (spans.some(([h1, m1, h2, m2]) => h1 > 24 || h2 > 24 || m1 > 59 || m2 > 59)) return null;
  return spans.map(([h1, m1, h2, m2]) => [h1 * 60 + m1, h2 * 60 + m2]);
}

/**
 * Does the NOTAM apply around `atIso`? ACTIVE, OFF_HOURS (valid that day, outside its hours), LATER,
 * ENDED, or CHECK when the hours or dates cannot be judged and the crew must read them.
 */
export function notamTiming({ validFrom = null, validTo = null, validToEstimated = false, schedule = '' } = {}, atIso = null) {
  const at = atIso ? Date.parse(atIso) : NaN;
  if (!Number.isFinite(at)) return 'CHECK';
  const windowStart = at - NOTAM_WINDOW_MIN * 60000;
  const windowEnd = at + NOTAM_WINDOW_MIN * 60000;

  if (validFrom && Date.parse(validFrom) > windowEnd) return 'LATER';
  // An estimated end is not a real end: the notice stands until it is replaced or cancelled.
  if (validTo && Date.parse(validTo) < windowStart) return validToEstimated ? 'CHECK' : 'ENDED';
  if (!schedule) return 'ACTIVE';

  const hours = parseDailyHours(schedule);
  if (!hours) return 'CHECK';
  const day = new Date(at);
  const midnight = Date.UTC(day.getUTCFullYear(), day.getUTCMonth(), day.getUTCDate());
  const inHours = hours.some(([from, to]) => [-1, 0, 1].some((offset) => {
    const start = midnight + (offset * 1440 + from) * 60000;
    const end = midnight + (offset * 1440 + to + (to <= from ? 1440 : 0)) * 60000;
    return start <= windowEnd && end >= windowStart;
  }));
  return inHours ? 'ACTIVE' : 'OFF_HOURS';
}

function readNotam(raw, atIso) {
  const body = text(raw.notam_text) || text(raw.notam_raw);
  const notam = {
    id: text(raw.notam_id),
    text: body,
    subject: text(raw.notam_qcode_subject) || text(raw.notam_qcode_category) || 'Other',
    validFrom: isoOrNull(raw.date_effective),
    validTo: isoOrNull(raw.date_expire),
    validToEstimated: raw.date_expire_is_estimated === true || raw.date_expire_is_estimated === 'true',
    schedule: text(raw.notam_schedule)
  };
  return {
    ...notam,
    kind: classifyNotam({
      qcode: text(raw.notam_qcode).toUpperCase(),
      body,
      isObstacle: raw.notam_is_obstacle === true || raw.notam_is_obstacle === 'true'
    }),
    timing: notamTiming(notam, atIso)
  };
}

function airportNotams(role, airport, atIso) {
  const seen = new Set();
  const notams = asList(airport.notam)
    // NOTAMC only cancels an earlier notice, so there is nothing left to brief.
    .filter((raw) => text(raw?.notam_nrc).toUpperCase() !== 'NOTAMC')
    .map((raw) => readNotam(raw || {}, atIso))
    .filter((n) => {
      if (!n.text || (n.id && seen.has(n.id))) return false;
      seen.add(n.id);
      return true;
    });
  return {
    role,
    icao: text(airport.icao_code),
    lat: coordinate(airport.pos_lat),
    lon: coordinate(airport.pos_long),
    plannedRunway: text(airport.plan_rwy),
    at: atIso,
    highlights: notams
      .filter((n) => n.kind)
      .sort((a, b) => TIMING_RANK[a.timing] - TIMING_RANK[b.timing] || NOTAM_KINDS[a.kind].rank - NOTAM_KINDS[b.kind].rank),
    others: notams
      .filter((n) => !n.kind)
      .sort((a, b) => a.subject.localeCompare(b.subject) || TIMING_RANK[a.timing] - TIMING_RANK[b.timing])
  };
}

/**
 * Build the briefing from a SimBrief OFP (json=v2): one entry each for departure, destination and
 * every alternate. Departure notices are judged at off-blocks time, the others at arrival time.
 */
export function buildNotamBriefing(ofp = {}) {
  const times = ofp.times || {};
  const out = ofpTime(times.est_out) || ofpTime(times.sched_out);
  const arrive = ofpTime(times.est_in) || ofpTime(times.sched_in);
  return [
    ...asList(ofp.origin).map((a) => airportNotams('Departure', a, out)),
    ...asList(ofp.destination).map((a) => airportNotams('Destination', a, arrive)),
    ...asList(ofp.alternate).map((a) => airportNotams('Alternate', a, arrive))
  ].filter((a) => a.icao);
}

/** OFP times come as ISO text or Unix seconds, depending on the SimBrief format. */
function ofpTime(value) {
  const unix = Number(value);
  return isoOrNull(unix > 0 ? unix * 1000 : value);
}
