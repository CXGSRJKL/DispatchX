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

const OBSTACLE_TEXT = /\b(?:CRANES?|OBST)\b/;
const WORKS_TEXT = /\b(?:WIP|WORKS?\s+IN\s+PROGRESS|CONSTRUCTION|RESURFACING|(?:MEN|PERS|PERSONNEL)\s+AND\s+EQPT)\b/;

// ---------- Reading closures ----------
// One reading serves the list and the placement. A closure is placed only when every word of its
// clause is known: subject, section, closure verb, reason, hours, neutral remark. Anything left over,
// and any doubt about what a remark belongs to, means: listed, not placed.

const NOT_A_NAME = '(?!(?:IS|NO|TO|AT|ON|OR|IF|BE|OF|FM|IN|AS|BY|SO)(?![A-Z0-9]))';
const NAME = '(?:[A-Z]{1,2}\\d{1,3}[A-Z]?|[A-Z]{1,2}|\\d{1,3}[A-Z]?)';
const RUNWAY_ID = '\\d{1,2}[LRC]?(?:\\s*/\\s*\\d{1,2}[LRC]?)?';
const STAND_ID = '[A-Z]{0,2}\\d{1,3}[A-Z]?';

const SURFACE_WORDS = {
  TAXIWAY: 'TWYS?|TXLS?|TAXIWAYS?|TAXILANES?',
  RUNWAY: 'RWYS?|RUNWAYS?',
  STAND: '(?:(?:ACFT|AIRCRAFT|PRKG|PARKING)\\s+)?STANDS?(?:\\s+(?:NR|NUMBER))?|GATES?|(?:(?:PRKG|PARKING)\\s+)?BAYS?',
  APRON: 'APRONS?|APN|RAMPS?',
  AIRPORT: 'AD(?:\\s+AP)?|AP|AIRPORT|AERODROME'
};
const SURFACE_ID = { TAXIWAY: NAME, RUNWAY: RUNWAY_ID, STAND: STAND_ID, APRON: '(?:\\d{1,2}|[A-Z]\\d{0,2})', AIRPORT: null };
const ID_OPTIONAL = new Set(['APRON', 'AIRPORT']);

/** A word or phrase at exactly this place in the text. */
const token = (source) => new RegExp(`\\s*(?:${source})(?![A-Z0-9/-])`, 'y');
function eat(pattern, text, at) {
  pattern.lastIndex = at;
  const m = pattern.exec(text);
  return m && { m, end: pattern.lastIndex };
}
const skip = (pattern, text, at) => eat(pattern, text, at)?.end ?? at;

// "RWY09" is written without a space; other words and numbers must stand apart.
const SURFACE = new RegExp(`\\s*(?:(?<R>(?:RWY|RUNWAY)(?=\\d))|(?:${Object.entries(SURFACE_WORDS).map(([type, words]) => `(?<${type}>${words})`).join('|')})(?![A-Z0-9/-]))`, 'y');
const ID = Object.fromEntries(Object.entries(SURFACE_ID).map(([type, id]) => [type, id && token(`(${id})`)]));
const NEXT_ID = Object.fromEntries(Object.entries(SURFACE_ID).map(([type, id]) => [type, id && token(`${NOT_A_NAME}(${id})`)]));
const PORTION = token('(?:A\\s+)?(?:PORTION|PART|SECTION)\\s+OF');
const BETWEEN = token('BTN|BETWEEN|FM|FROM');
const AND_TO = token('AND|TO');
const LIMIT = token(`(?:(?<kind>${SURFACE_WORDS.TAXIWAY}|${SURFACE_WORDS.RUNWAY})\\s*)?(?<id>${RUNWAY_ID}|${NAME})`);
// "S4 (EXCLUDED)": whether the junction itself is included makes no difference to what is placed.
const INCLUDED = /\s*\(\s*(?:INCLUDED|EXCLUDED|INCL|EXCL|INC|EXC)\s*\)/y;
const LIST_SEP = /\s*(?:,\s*(?:(?:AND|&)(?![A-Z0-9]))?|(?:AND(?![A-Z0-9])|&))/y;
const VERB = token('(?:(?:IS|ARE|WILL\\s+BE|WILL\\s+REMAIN|REMAINS?)\\s+)?(?:(?:TEMPO|TEMPORARILY|TEMPORARY|PERMANENTLY)\\s+)?(?:CLSD|CLOSED)');
const GAP = /[\s,:]*/y;

// Reasons, hours, periods and remarks that change nothing about what is closed.
const WORK = 'WIP|WORKS?\\s+IN\\s+PROGRESS|WORKS?|MAINT|MAINTENANCE|CONSTRUCTION|CONST|RESURFACING|REPAIRS?|REHABILITATION|RECONSTRUCTION|EXPANSION|EXTENSION|UPGRADE|IMPROVEMENT|PAINTING|MARKING';
// The longer causes come first: the first that fits is taken.
const CAUSE = `MAINT\\s+OF\\s+(?:JET|BOARDING|PASSENGER)\\s+BRIDGES?|${WORK}|DAMAGE|INSPECTION|LAYING|SWEEPING|CLEANING|FOD|WILDLIFE|PAVEMENT|(?:GSE|EQPT|EQUIPMENT)\\s+(?:PRKG|PARKING)|SNOW\\s+(?:REMOVAL|CLEARING|CLEARANCE)|RUBBER\\s+REMOVAL|GRASS\\s+(?:CUTTING|MOWING)|FRICTION\\s+(?:TEST(?:ING)?|MEASUREMENTS?)|DISABLED\\s+(?:ACFT|AIRCRAFT)|(?:EQPT|EQUIPMENT)\\s+STORAGE|SNOW|ICE|FLOODING`;
const ABOUT = 'PAVEMENT|PVMT|SURFACE|APRON|RWY|TWY|AIRFIELD|ELECTRICAL|CABLE|DRAINAGE|EMERGENCY|SCHEDULED|PLANNED|URGENT|ONGOING|MAJOR|MINOR|LIGHTING|LGT|CIVIL|MARKING|STRIP|DAILY|ROUTINE|PERIODIC|BROKEN|AIRBRIDGE|BRIDGE|DRAIN';
const SPAN = '\\d{4}Z?-\\d{4}Z?';
const HOURS = `${SPAN}(?:(?:\\s*,\\s*|\\s+AND\\s+|\\s+)${SPAN})*`;
const REASONS = [
  `(?:DUE(?:\\s+TO)?|BECAUSE\\s+OF|FOR)\\s+(?:THE\\s+)?(?:(?:${ABOUT})\\s+)*(?:${CAUSE})(?:\\s+(?:${CAUSE}))*(?:\\s+PHASE\\s+(?:\\d{1,2}|[IVX]{1,4}))?`,
  `DURING\\s+(?:(?:THE|THIS|ABOVE)\\s+)*(?:(?:PERIOD|TIME)(?!\\s+OF)|(?:(?:${ABOUT})\\s+)*(?:${WORK})(?:\\s+(?:${WORK}))*)`
];
const MEN = '(?:MEN|PERS|PERSONNEL|WORKERS)\\s+AND\\s+(?:EQPT|EQUIPMENT|EQUIP|PLANT|MACHINERY|VEHICLES)(?:\\s+(?:WORKING|OPERATING|OPR))?(?:\\s+(?:IN|ON)\\s+(?:THE\\s+)?(?:AREA|SITE)|\\s+(?:ADJ|NEARBY))?';
const CAUTIONS = '(?:(?:PILOTS?|CREWS?|FLIGHT\\s+CREWS?|ACFT)\\s+(?:(?:ARE\\s+)?(?:ADVISED|REQUESTED)\\s+TO\\s+|TO\\s+|SHOULD\\s+|SHALL\\s+)?)?(?:(?:EXER|EXERCISE|USE)\\s+)?(?:CAUTION|CTN)(?:\\s+ADVISED)?';
const UNSERVICEABILITY = '(?:(?:UNSERVICEABILITY|UNSERVICEABLE)\\s+)?';
const MARKED = '(?:(?:WORKS?|WIP|CLOSURE|CLOSED|AFFECTED)(?:\\s+AREA)?\\s+)?(?:(?:IS|ARE)\\s+)?(?:MARKED|LGTD|LIT|LIGHTED|BARRICADED)(?:\\s+(?:AND\\s+)?(?:MARKED|LGTD|LIT|LIGHTED|BARRICADED))*(?:\\s+(?:BY|WITH)\\s+' + UNSERVICEABILITY + '(?:BARRICADES?|BARRIERS|MARKERS|CONES|LGTS?|LIGHTS)(?:\\s+AND\\s+(?:LGTS?|LIGHTS|FLAGS))?)?';
const BARRICADES = '(?:WITH\\s+)?' + UNSERVICEABILITY + '(?:BARRICADES?|BARRIERS|MARKERS|CONES|MARKINGS?)(?:\\s+(?:AND\\s+)?(?:LGTS?|LIGHTS))?(?:\\s+(?:IN\\s+PLACE|ERECTED|PLACED))';
const AIP_SUP = '(?:REF|REFER(?:\\s+TO)?|SEE)\\s+AIP\\s+(?:SUP|SUPPLEMENT)(?:\\s+[A-Z]?\\d{1,4}/\\d{2,4})?(?:\\s+FOR\\s+(?:(?:FURTHER|MORE)\\s+)?(?:DETAILS|INFO|INFORMATION))?';
// notamTiming() and the check of the period decide whether these hold.
const HOURS_PHRASE = `(?:(?:DLY|DAILY)\\s+)?${HOURS}(?:\\s+(?:UTC|Z))?(?:\\s+(?:DLY|DAILY))?`;
const PERIOD_PHRASE = '(?:(?:WEF|FM|FROM|TIL|TILL|UNTIL|VALID)\\s+)?\\d{10}(?:\\s*(?:-|TO|TIL|TILL|UNTIL)\\s*(?:\\d{10}|PERM|UFN))?(?:\\s*\\(?EST\\)?)?';
const FILLERS = [
  ...REASONS,
  'FOR\\s+(?:(?:ACFT|AIRCRAFT)\\s+)?(?:PRKG|PARKING)',
  'TO\\s+(?:ALL\\s+(?:ACFT|AIRCRAFT|TFC|TRAFFIC)|TFC)',
  '(?:-\\s+|\\(\\s*)(?:WIP|WORKS?\\s+IN\\s+PROGRESS)(?:\\s*\\))?',
  'WIP|WORKS?\\s+IN\\s+PROGRESS|AT\\s+ALL\\s+TIMES|H24|TEMPO|TEMPORARILY|PERM|PERMANENTLY|UFN|(?:TIL|TILL|UNTIL)\\s+FURTHER\\s+NOTICE',
  MEN, CAUTIONS, MARKED, BARRICADES, AIP_SUP, HOURS_PHRASE, PERIOD_PHRASE
];
const FILLER = token(FILLERS.join('|'));

// An instruction may follow a closure without punctuation: "TWY A CLSD USE TWY B".
const INSTRUCTION = /\s*(?:(?:ALL\s+)?(?:ACFT|AIRCRAFT|TFC|TRAFFIC)\s+(?:(?:SHALL|SHOULD|MUST|WILL|TO|ARE\s+TO)\s+)?)?(?:USE|TAXI\s+VIA|EXPECT|FOLLOW|CONTACT|ADVISE)(?![A-Z0-9])/y;
// Words that make what follows a condition. "DURING WIP" or "DURING THIS PERIOD" is not one.
const CONDITION_WORDS = `(?:WHEN|WHENEVER|IF|WHILE|WHILST|UNLESS|AS\\s+(?:REQUIRED|REQ|NECESSARY)|(?:MAY|MIGHT|COULD|CAN)(?:\\s+ALSO)?\\s+BE|SHOULD|IN\\s+CASE|IN\\s+THE\\s+EVENT|ON\\s+REQUEST|O/R|DURING(?!\\s+(?:(?:THE|THIS|ABOVE)\\s+)*(?:(?:${WORK})|(?:PERIOD|TIME)(?!\\s+OF))(?![A-Z])))(?![A-Z0-9])`;
const CONDITION = new RegExp(`(?<![A-Z0-9])${CONDITION_WORDS}`);
const CONDITION_FIRST = new RegExp(`^(?:ONLY\\s+)?${CONDITION_WORDS}`);
// A closure for some aircraft or some operations only.
const LIMITED = /\b(?:CLSD|CLOSED)\s+TO\s+(?!ALL\b|TFC\b)|\bTO\s+ALL\s+(?:ACFT|AIRCRAFT|TFC|TRAFFIC)\s+(?:WITH|ABOVE|OVER|EXCEEDING|MORE|LARGER|HEAVIER|UNDER|BELOW|LESS|OF|EXC)\b|\bWING\s?SPAN\b|\bAVBL\b|\b(?:FOR|TO)\s+(?:(?:ALL\s+)?(?:ACFT|AIRCRAFT)\s+(?:WITH|ABOVE|OVER|EXCEEDING|MORE|LARGER|HEAVIER|UNDER|BELOW|EXC)|LDG|LANDINGS?|DEP|DEPS|DEPARTURES?|ARR|ARRS|ARRIVALS?|TKOF|TAKE-?OFFS?)\b|\bEXC(?:EPT)?(?:\s+FOR)?\s+(?:ACFT|AIRCRAFT|HEL|DEP|DEPARTURES?|ARR|ARRIVALS?|LDG|TKOF)\b|\b(?:AD|AP|AIRPORT|AERODROME)\s+(?:CLSD|CLOSED)\s+EXC/;
const EXCEPTION = /\b(?:EXC|EXCEPT(?:ING|ION)?|EXCL(?:UDING)?|EXEMPT(?:ED)?|ONLY|OR|AVBL)\b/;
const CLOSED_WORD = /\b(?:CLSD|CLOSED)\b/;
// Another closure that is only a condition or a mention, as in "AVBL WHEN RWY 07L CLSD".
const MENTION = new RegExp(`(?<![A-Z0-9])(?:${CONDITION_WORDS}|DUE|REF|REFER|SEE)[^:]*?\\b(?:CLSD|CLOSED)\\b`, 'g');
const REASON_PHRASES = new RegExp(`(?<![A-Z0-9])(?:${REASONS.join('|')})(?![A-Z0-9])`, 'g');

const CONDITION_REASON = 'the notice has a condition or exception, so nothing is placed';
const UNKNOWN_REASON = 'the text is not fully understood, so nothing is placed';
const MENTION_REASON = 'the closure depends on a condition or is only mentioned';
const USABLE_REASON = 'the notice also gives it as open or as a way to go, so nothing is placed';
const TOO_LONG = 'the notice is too long to be read, so nothing is placed';
const MAX_NOTICE = 5000; // Real notices are far shorter. Checked before any matching.
// "!JFK 12/123 JFK " or "BOS 12/1234 BOS ": the second name is the airport it is about.
const DOMESTIC_PREFIX = /^(?:![A-Z]{3,4} \d{1,2}\/\d{1,4} ([A-Z0-9]{3,4})|([A-Z]{3}) \d{1,2}\/\d{1,4} \2|(?!CNL|CANX)[A-Z]{3,4} \d{2}\/\d{3,4} (?!(?:TWY|TXL|RWY|APN|GATE|RAMP|ILS)(?![A-Z0-9]))([A-Z0-9]{3,4})) /;

/** "4L" -> "04L", so names compare equal however the notice writes them. */
export function runwayId(value) {
  const m = /^(\d{1,2})([LRC]?)$/.exec(String(value || '').trim().toUpperCase());
  return m ? `${m[1].padStart(2, '0')}${m[2]}` : '';
}

// "STAND 012" and "STAND 12" are one stand.
const plainStand = (id) => id.replace(/^([A-Z]*)0+(?=\d)/, '$1');
const namesOf = ({ type, id }) => (type === 'RUNWAY' ? id.split('/').map((part) => `RUNWAY ${runwayId(part.trim())}`) : [`${type} ${type === 'STAND' ? plainStand(id) : id}`]);

function limitAt(text, at) {
  const found = eat(LIMIT, text, at);
  if (!found) return null;
  const { kind, id } = found.m.groups;
  const runway = /^R/.test(kind || '');
  if (!runway && id.includes('/')) return null;
  return { ref: runway ? { runway: runwayId(id.split('/')[0].trim()) } : { taxiway: id }, end: skip(INCLUDED, text, found.end) };
}

function sectionAt(text, at) {
  const start = eat(BETWEEN, text, at);
  const from = start && limitAt(text, start.end);
  const joint = from && eat(AND_TO, text, from.end);
  const to = joint && limitAt(text, joint.end);
  return to && { from: from.ref, to: to.ref, end: to.end };
}

/** One surface, such as "TWY A" or "TWY A BTN TWY B AND TWY C". */
function itemAt(text, at) {
  const portion = eat(PORTION, text, at);
  const surface = eat(SURFACE, text, portion?.end ?? at);
  if (!surface) return null;
  const type = surface.m.groups.R ? 'RUNWAY' : Object.keys(SURFACE_WORDS).find((key) => surface.m.groups[key]);
  const id = ID[type] && eat(ID[type], text, surface.end);
  if (!id && !ID_OPTIONAL.has(type)) return null;
  const item = { type, id: id ? id.m[1] : '', from: null, to: null, end: id?.end ?? surface.end };
  const section = type === 'TAXIWAY' && sectionAt(text, item.end);
  if (section) Object.assign(item, section);
  return portion && !section ? null : item;
}

/** The subject of a clause: one surface or a list, such as "TWY A, B AND TWY C". */
function subjectsAt(text, at) {
  const first = itemAt(text, at);
  if (!first) return null;
  const items = [first];
  let end = first.end;
  for (;;) {
    const sep = eat(LIST_SEP, text, end);
    if (!sep) break;
    let next = itemAt(text, sep.end);
    const last = items.at(-1);
    if (next) {
      // "TWY D, TWY A BTN B AND C": whether D is closed all along cannot be told.
      if (next.from && items.some((i) => !i.from)) return null;
    } else {
      const id = !last.from && last.id && eat(NEXT_ID[last.type], text, sep.end);
      if (!id) break;
      next = { type: last.type, id: id.m[1], from: null, to: null, end: id.end };
    }
    items.push(next);
    end = next.end;
  }
  return { items, end };
}

function fillers(text, at) {
  for (let end = at; ;) {
    const found = eat(FILLER, text, end);
    if (!found) return end;
    end = found.end;
  }
}

/** Reasons before the subject, then the subject and its closure verb; null when this is no closure. */
function clauseStart(text, at) {
  let end = skip(GAP, text, at);
  for (;;) {
    const found = eat(FILLER, text, end);
    if (!found) break;
    end = skip(GAP, text, found.end);
  }
  const subject = subjectsAt(text, end);
  const verb = subject && eat(VERB, text, subject.end);
  return verb && { items: subject.items, end: verb.end };
}

// ---------- Sentences that change nothing, and limits on one closure ----------
// Each of these is a whole phrase. A word of it on its own means nothing: "REOPENED AFTER WIP" is not "WIP".

// Where a part of a notice may end.
const SEPARATORS = [
  ['END', /\s*(?:[.;!?]+(?=\s|$)\s*|$)/y],
  ['LINE', /[^\S\n]*\n\s*/y],
  ['WEAK', /\s*(?:,\s*(?:(?:AND|&)(?![A-Z0-9])\s*)?|(?:AND(?![A-Z0-9])|&)\s*)/y]
];
function separatorAt(text, at) {
  for (const [kind, pattern] of SEPARATORS) {
    const found = eat(pattern, text, at);
    if (found) return { kind, end: found.end };
  }
  return null;
}

const A_RUNWAY = '(?:RWY|RUNWAY)\\s*\\d{1,2}[LRC]?(?:\\s*/\\s*\\d{1,2}[LRC]?)?';
const A_PLACE = `(?:${A_RUNWAY}|(?:TWY|TXL|TAXIWAY)\\s*${NAME}|(?:(?:PRKG|PARKING)\\s+)?(?:STAND|BAY|GATE)\\s*${STAND_ID}|${NAME})`;
const FAULT = '(?:U/S|UNSERVICEABLE|INOP|NOT\\s+AVBL)';
const NEARBY = '(?:\\s+IN\\s+(?:THE\\s+)?(?:VICINITY|AREA))';

// The first phrase that fits is taken, so a longer one stands before a word it starts with.
const HARMLESS = token([
  `${CAUTIONS}\\s+(?:DUE\\s+)?(?:${MEN}|WIP|WORKS?\\s+IN\\s+PROGRESS)`, MARKED, BARRICADES, AIP_SUP,
  ...REASONS,
  'WIP|WORKS?\\s+IN\\s+PROGRESS|H24',
  MEN, CAUTIONS + `(?:\\s+WHEN\\s+TAXI?ING)?${NEARBY}?`, HOURS_PHRASE, PERIOD_PHRASE,
  '(?:(?:ACFT|PILOTS?)\\s+)?(?:EXPECT|EXP)\\s+(?:(?:LONGER|ADDITIONAL|EXTENDED|INCREASED)\\s+)?(?:(?:TAXI|TAXIING|TOWING|GROUND)\\s+)?(?:DELAYS?|DLAS?|TIMES?)',
  '(?:EXPECT|EXP)\\s+(?:ALTN|ALTERNATE|ALTERNATIVE)(?:\\s+TAXI)?\\s+(?:ROUTING|ROUTE)',
  '(?:ADDITIONAL|LONGER|INCREASED)\\s+TAXI(?:ING)?\\s+TIMES?(?:\\s+EXPECTED)?',
  'CONTACT\\s+(?:ATC|GND|GROUND|TWR|APRON(?:\\s+CONTROL)?)\\s+FOR\\s+(?:TAXI\\s+(?:INSTRUCTIONS?|INSTR|ROUTE|ROUTING|GUIDANCE)|PUSHBACK|INSTRUCTIONS?|INSTR)',
  '(?:FOLLOW|FLW)\\s+(?:ATC|GND|GROUND|MARSHALLER)(?:\\s+(?:INSTRUCTIONS?|INSTR))?',
  'ADVISE\\s+ATC\\s+IF\\s+UNABLE(?:\\s+TO\\s+COMPLY)?|IF\\s+UNABLE(?:\\s+TO\\s+COMPLY)?\\s*,?\\s*ADVISE\\s+ATC',
  `(?:ILS|LOC|GP|GLIDE\\s+PATH|PAPI|VOR|DME|NDB|ATIS)(?:\\s+${A_RUNWAY})?\\s+${FAULT}`,
  `(?:(?:TWY|TXL|RWY)\\s*${NAME}(?:\\s+(?:BTN|BETWEEN)\\s+${A_PLACE}\\s+AND\\s+${A_PLACE})?\\s+)?(?:(?:EDGE|CENTRE\\s?LINE|CENTER\\s?LINE|CL)\\s+)?(?:LGTS?|LIGHTS?|LIGHTING|SIGNS?|MARKINGS?)\\s+(?:${FAULT}|FAINT|FADED)`,
  `STOP\\s?BARS?\\s+${FAULT}`,
  `BIRD\\s+(?:ACTIVITY|CONCENTRATION)${NEARBY}?`,
  `CRANES?\\s+(?:ERECTED|OPR|OPERATING)${NEARBY}?(?:\\s+\\d+\\s*(?:M|FT)\\s+(?:AGL|AMSL))?`,
  '(?:ALL\\s+)?OTHER\\s+(?:TWYS?|TAXIWAYS?|TXLS?|RWYS?|STANDS?)\\s+(?:AVBL|OPEN)(?:\\s+AS\\s+(?:USUAL|NORMAL))?'
].join('|'));

// "TWY B AVBL", "USE TWY B": what these name is not closed, whatever else the notice says.
const ROUTE_LEAD = token('(?:DURING\\s+(?:THIS|THE|ABOVE)\\s+(?:TIME|PERIOD|WIP|WORKS?)|WHEN\\s+TAXI?ING(?:\\s+TO(?=\\s+(?:RWY|RUNWAY|STAND|GATE|APRON)))?)');
const GO = token('(?:(?:ALL\\s+)?(?:ACFT|AIRCRAFT|TFC|TRAFFIC)\\s+(?:(?:SHALL|SHOULD|MUST|WILL|ARE\\s+TO|TO)\\s+)?)?(?:(?:PLS|PLEASE)\\s+)?(?:(?:EXPECT|EXP)\\s+(?:RE-?)?ROUTING\\s+VIA|(?:(?:WILL\\s+BE|ARE)\\s+)?RE-?ROUTED\\s+VIA|DETOUR\\s+VIA|USE(?:\\s+(?:ALTN|ALTERNATE|ALTERNATIVE))?|TAXI\\s+VIA|TAXI\\s+ON|TAXI\\s+ALONG|EXIT\\s+VIA|ENTER\\s+VIA|VIA)');
const OTHER_ROUTE = token('(?:ALTN|ALTERNATE|ALTERNATIVE)(?:\\s+TAXI)?(?:\\s+(?:ROUTE|RTE|ROUTING))?(?:\\s*:|\\s+(?:VIA|USE|IS))?');
const THEN = /\s*(?:,\s*)?(?:(?:THEN|AND|TO|&)(?![A-Z0-9])\s*(?:THEN(?![A-Z0-9]))?)?/y;
const USABLE = token('(?:(?:IS|ARE|WILL\\s+BE|REMAINS?)\\s+)?(?:AVBL|AVAILABLE|OPEN)(?:\\s+FOR\\s+TAXI(?:ING)?)?(?:\\s+AS\\s+(?:AN\\s+)?(?:ALTN|ALTERNATE|ALTERNATIVE)(?:\\s+TAXI)?(?:\\s+(?:ROUTE|RTE))?)?');
const AS_OTHER = token('(?:AS\\s+(?:AN\\s+)?(?:ALTN|ALTERNATE|ALTERNATIVE)(?:\\s+TAXI)?(?:\\s+(?:ROUTE|RTE))?|INSTEAD|WHEN\\s+TAXI?ING)');
const NOT_USABLE = token('(?:(?:IS|ARE|WILL\\s+BE)\\s+)?NOT\\s+(?:AVBL|AVAILABLE|USABLE)');
const WHILE_CLOSED = token('WHEN');
const BARE_NAME = token(`${NOT_A_NAME}(?<name>${NAME})`);

const KIND_WORDS = Object.entries({ TAXIWAY: SURFACE_WORDS.TAXIWAY, RUNWAY: SURFACE_WORDS.RUNWAY, STAND: SURFACE_WORDS.STAND })
  .map(([type, words]) => [type, new RegExp(`(?<![A-Z0-9])(?:(?:${words})(?![A-Z0-9])${type === 'RUNWAY' ? '|(?:RWY|RUNWAY)(?=\\d)' : ''})`)]);

/**
 * What a number or letter on its own may stand for: the kind of surface named before it, or every kind it
 * could be when that does not say. "RWY 09 CLSD. USE 27" means runway 27.
 */
function bareNames(before, id) {
  const could = { TAXIWAY: `TAXIWAY ${id}` };
  if (/^\d{1,2}[LRC]?$/.test(id)) could.RUNWAY = `RUNWAY ${runwayId(id)}`;
  if (/\d/.test(id)) could.STAND = `STAND ${plainStand(id)}`;
  const kinds = KIND_WORDS.filter(([, pattern]) => pattern.test(before)).map(([type]) => type);
  return kinds.length === 1 && could[kinds[0]] ? [could[kinds[0]]] : Object.values(could);
}

/**
 * The surfaces of a route from `at`: {names, stops, then, end}, or null. After "VIA", "TWY" may be left out.
 * `stops` holds them in order, each with the names it may mean; `then[i]` says that "THEN" or "TO" leads
 * to stop i, so that it is not only named beside the one before.
 */
function routeList(text, at, bare) {
  const stops = [];
  const then = [];
  let end = at;
  let leads = false;
  for (let next = at; ;) {
    const subject = subjectsAt(text, next);
    const name = !subject && bare && eat(BARE_NAME, text, next);
    if (!subject && !name) break;
    const found = subject ? subject.items.map(namesOf) : [bareNames(text.slice(0, next), name.m.groups.name)];
    then.push(...found.map((_, i) => i === 0 && leads));
    stops.push(...found);
    end = subject ? subject.end : name.end;
    next = skip(THEN, text, end);
    if (next === end) break;
    leads = /THEN|TO/.test(text.slice(end, next));
  }
  return stops.length ? { names: stops.flat(), stops, then, end } : null;
}

// Words that give a way to go, wherever they stand.
const WAY_LEAD = /(?<![A-Z0-9])(?:USE|VIA|TAXI\s+(?:ON|ALONG)|(?:ALTN|ALTERNATE|ALTERNATIVE)(?:\s+TAXI)?\s+(?:ROUTE|RTE|ROUTING)\s*:?)(?![A-Z0-9])/g;

/**
 * The routes a notice gives, understood or not: "VIA TWY D THEN E" has the stops [["TAXIWAY D"],
 * ["TAXIWAY E"]]. `then[i]` is set where stop i follows the one before; after "VIA" every one does. The
 * pavement that joins them has to stay free.
 */
export function routesIn(body) {
  const words = cleanNotice(String(body ?? '').slice(0, MAX_NOTICE)).replace(/\s+/g, ' ');
  const routes = [];
  let read = 0;
  for (const lead of words.matchAll(WAY_LEAD)) {
    if (lead.index < read || /(?<![A-Z])(?:NOT|NO)(?: TO)? $/.test(words.slice(Math.max(0, lead.index - 8), lead.index))) continue;
    const list = routeList(words, lead.index + lead[0].length, true);
    if (!list) continue;
    const via = lead[0] === 'VIA';
    routes.push({ stops: list.stops, then: list.then.map((leads) => via || leads) });
    read = list.end;
  }
  return routes;
}

/** A sentence that gives surfaces as a way to go, as usable or as not: {names, end, mention}, or null. */
function routeAt(text, at) {
  const lead = eat(ROUTE_LEAD, text, at);
  const names = [];
  let end = at;
  if (lead) {
    // "WHEN TAXIING TO RWY 07 USE TWY B"
    const to = routeList(text, lead.end);
    if (to) names.push(...to.names);
    end = skip(GAP, text, to?.end ?? lead.end);
  }
  const way = eat(GO, text, end) || eat(OTHER_ROUTE, text, end);
  const list = routeList(text, way ? way.end : end, Boolean(way));
  if (!list) return null;
  names.push(...list.names);
  end = list.end;
  let mention = false;
  if (way) {
    for (let found = eat(AS_OTHER, text, end); found; found = eat(AS_OTHER, text, end)) end = found.end;
  } else {
    const unusable = eat(NOT_USABLE, text, end);
    if (unusable) {
      end = unusable.end;
      for (let found = eat(LIMITS, text, end); found; found = eat(LIMITS, text, end)) end = found.end;
      return { names, end, mention, unusable: true };
    }
    const usable = eat(USABLE, text, end);
    if (!usable) return null;
    end = usable.end;
    const when = eat(WHILE_CLOSED, text, end);
    const closed = when && clauseStart(text, when.end);
    if (closed) {
      end = closed.end;
      mention = true;
    }
  }
  return { names, end, mention };
}

// A condition or limit on one closure. Anything that is not one of these is not understood at all.
const CONDITION_PHRASE = `(?:ONLY\\s+)?(?:(?:WHEN|WHENEVER|IF|WHILE|WHILST)\\s+${A_PLACE}\\s+(?:IS\\s+)?(?:IN\\s+USE|ACTIVE|CLSD|CLOSED)|(?:IF|WHEN|AS)\\s+(?:REQUIRED|REQ|NECESSARY)|ON\\s+REQUEST|IF\\s+CROSSWIND\\s+EXCEEDS\\s+\\d+\\s*KTS?|(?:DURING|IN\\s+CASE\\s+OF)\\s+(?:LVP|LVO|LOW\\s+VIS(?:IBILITY)?(?:\\s+(?:OPS|PROCEDURES?))?)|DURING\\s+(?:NIGHT|DAYLIGHT|SNOW\\s+REMOVAL|PUSHBACK\\s+FROM\\s+${A_PLACE}))`;
const SPAN_LIMIT = '(?:(?:MORE|LARGER|GREATER|LESS)\\s+THAN|ABOVE|OVER|EXCEEDING|UNDER|BELOW)\\s+\\d+\\s*(?:M|FT|KG|T)';
const POSITION_PHRASE = `(?:(?:ABM|BEHIND|NEAR|ADJ(?:\\s+TO)?)\\s+${A_PLACE}|(?:NORTH|SOUTH|EAST|WEST)\\s+OF\\s+${A_PLACE})`;
const LIMIT_PHRASES = [
  CONDITION_PHRASE,
  POSITION_PHRASE,
  `EXC(?:EPT)?(?:\\s+FOR)?\\s+(?:TOW(?:ING)?|TAXI(?:ING)?|XNG|CROSSING|VEHICLES|HEL|DEP(?:ARTURE)?S?|ARR(?:IVAL)?S?|LDG|TKOF|ACFT(?:\\s+(?:WITH\\s+)?(?:(?:WING\\s?)?SPAN\\s+)?${SPAN_LIMIT}(?:\\s+(?:WING\\s?)?SPAN)?)?)`,
  `(?:TO|FOR)\\s+(?:ALL\\s+)?(?:(?:ACFT|AIRCRAFT)\\s+(?:WITH\\s+)?)?(?:(?:(?:WING\\s?)?SPAN|MTOW)\\s+(?:OF\\s+)?${SPAN_LIMIT}|CODE(?:\\s+LETTER)?\\s+[A-F](?:\\s+(?:AND|OR)\\s+ABOVE)?|${SPAN_LIMIT}(?:\\s+(?:WING\\s?)?SPAN)?)`,
  '(?:TO|FOR)\\s+(?:LDG|LANDINGS?|DEPS?|DEPARTURES?|ARRS?|ARRIVALS?|TKOF|TAKE-?OFFS?|TAXI(?:ING)?)',
  '(?:FOR\\s+(?:THE\\s+)?)?FIRST\\s+\\d+\\s*M',
  'AVBL\\s+FOR\\s+(?:TAXI(?:ING)?|TOW(?:ING)?)'
];
const PART_PHRASE = '(?:NORTH|SOUTH|EAST|WEST|CENTRAL)(?:ERN)?\\s+(?:PART|PORTION|SECTION)\\s+OF';
const LEADING_CONDITION = token(`${CONDITION_PHRASE}|${PART_PHRASE}`);
const LIMITS = token(LIMIT_PHRASES.join('|'));
const POSITION = token(POSITION_PHRASE);
// Says where on the surface, not for whom or when.
const WHERE_ONLY = new RegExp(`^\\s*(?:${PART_PHRASE}|${POSITION_PHRASE}|(?:FOR\\s+(?:THE\\s+)?)?FIRST\\s+\\d+\\s*M)`);
const COMMA = /[^\S\n]*,?[^\S\n]*/y;
const BY_STAND = /(?<![A-Z])(?:ABM|BEHIND|NEAR|ADJ(?:\s+TO)?|(?:NORTH|SOUTH|EAST|WEST)\s+OF)\s+(?:(?:ACFT|AIRCRAFT|PRKG|PARKING)\s+)?(?:STANDS?|GATES?|BAYS?)(?![A-Z])/;

// ---------- Closures ----------

/** The subject, its closure verb and what may follow them: {items, end}, or null. */
function closureAt(text, at) {
  const start = clauseStart(text, at);
  if (!start) return null;
  const { items } = start;
  let { end } = start;
  // "TWY A CLSD BTN TWY B AND TWY C"
  const after = items.length === 1 && items[0].type === 'TAXIWAY' && !items[0].from && sectionAt(text, end);
  if (after) {
    Object.assign(items[0], { from: after.from, to: after.to });
    end = after.end;
  }
  return { items, end: fillers(text, end) };
}

/** One closure with a condition or limit of its own: {items, names, end}, or null. */
function limitedAt(text, at, leading) {
  const condition = leading && eat(LEADING_CONDITION, text, at);
  const closure = closureAt(text, condition ? skip(COMMA, text, condition.end) : at);
  if (!closure || (condition && text.slice(at, closure.end).includes('\n'))) return null;
  let { end } = closure;
  let limited = Boolean(condition);
  // For some aircraft, operations or times only: then it is a restriction, not a closed surface.
  let restricted = limited && !WHERE_ONLY.test(condition.m[0]);
  for (;;) {
    // A limit must start on the closure's own line, or it could belong to the lines above as well.
    const from = skip(COMMA, text, end);
    const found = text[from] !== '\n' && eat(LIMITS, text, from);
    if (!found) break;
    end = fillers(text, found.end);
    limited = true;
    restricted ||= !WHERE_ONLY.test(found.m[0]);
  }
  return limited ? { items: closure.items, names: surfacesIn(text.slice(at, end)), end, restricted } : null;
}

// A list announced first: "THE FLW TWY CLSD DUE WIP:"
const ANY_SURFACE = Object.values(SURFACE_WORDS).join('|');
const FIRST_SURFACE = new RegExp(`(?:(?:${ANY_SURFACE})(?![A-Z0-9])|(?:RWY|RUNWAY)(?=\\d))`, 'y');
const HEADER = token(`(?:THE\\s+)?(?<flw>(?:FLW|FOLLOWING)\\s+)?(?<kinds>(?:${ANY_SURFACE})(?:\\s+(?:AND|&)\\s+(?:${ANY_SURFACE}))*\\s+)?(?:(?:ARE|IS|WILL\\s+BE)\\s+)?(?:CLSD|CLOSED)`);
const COLON = /\s*(?:AS\s+(?:FLW|FOLLOWS)\s*)?:/y;
const ITEM_SEP = /\s*(?:[,.;]\s*)?(?:AND(?![A-Z0-9])\s*)?/y;

function headerAt(text, at) {
  let end = skip(GAP, text, at);
  for (;;) {
    const found = eat(FILLER, text, end);
    if (!found) break;
    end = skip(GAP, text, found.end);
  }
  const header = eat(HEADER, text, end);
  if (!header || (!header.m.groups.flw && !header.m.groups.kinds)) return null;
  const colon = eat(COLON, text, fillers(text, header.end));
  if (!colon) return null;
  const types = Object.keys(SURFACE_WORDS).filter((type) => new RegExp(`(?<![A-Z])(?:${SURFACE_WORDS[type]})(?![A-Z])`).test(header.m.groups.kinds || ''));
  return { types, end: colon.end };
}

/** The entries of an announced list. An entry that is followed by anything unknown is not one of them. */
function listAt(text, header) {
  const entries = [];
  let end = header.end;
  const only = header.types.length === 1 ? header.types[0] : null;
  for (;;) {
    const from = skip(ITEM_SEP, text, end);
    // "B, C AND TXL E3 ABM STAND 709": after a comma or "AND" a position may belong to the entries before.
    const joined = entries.length > 0 && /,|AND/.test(text.slice(end, from));
    let item = itemAt(text, from);
    const bare = !item && only && NEXT_ID[only] && eat(NEXT_ID[only], text, from);
    if (bare) item = { type: only, id: bare.m[1], from: null, to: null, end: bare.end };
    if (!item || (header.types.length && !header.types.includes(item.type))) break;
    let after = fillers(text, skip(VERB, text, item.end));
    const position = !joined && !bare && eat(POSITION, text, after);
    if (position) after = fillers(text, position.end);
    if (!separatorAt(text, after) && !itemAt(text, after)) break;
    entries.push({ item, limited: Boolean(position), words: text.slice(from, after) });
    end = after;
  }
  return { entries, end };
}

/** Every surface a text names, limits of a section not counted. */
function surfacesIn(words) {
  const names = [];
  const pattern = new RegExp(`(?<![A-Z0-9])(?:(?:${ANY_SURFACE})(?![A-Z0-9])|(?:RWY|RUNWAY)(?=\\d))`, 'g');
  for (let found = pattern.exec(words); found; found = pattern.exec(words)) {
    const subject = subjectsAt(words, found.index);
    if (!subject) continue;
    names.push(...subject.items.flatMap(namesOf));
    pattern.lastIndex = Math.max(pattern.lastIndex, subject.end);
  }
  return names;
}

/**
 * The whole notice, part by part: {closures, open}, or null as soon as one part is not understood.
 * `open` holds the surfaces given as a way to go or as usable.
 */
function readWhole(text) {
  const closures = [];
  const open = [];
  // Of `open`, those given as not to be used.
  const shunned = [];
  let mentioned = false;
  let at = skip(/\s*/y, text, 0);
  let before = 'END';
  const state = (item, omitted, words, names, restricted = false) => closures.push({ type: item.type, item, limited: restricted || LIMITED.test(words) || CONDITION.test(words), omitted, names, byStand: BY_STAND.test(words) });

  while (at < text.length) {
    const header = headerAt(text, at);
    if (header) {
      const list = listAt(text, header);
      if (!list.entries.length) return null;
      for (const { item, limited, words } of list.entries) state(item, limited, words, namesOf(item));
      at = list.end;
    } else {
      // A part must be followed by a separator, or directly by an instruction.
      const ends = (end) => Boolean(separatorAt(text, end) || eat(INSTRUCTION, text, end));
      const closure = closureAt(text, at);
      const route = !(closure && ends(closure.end)) && routeAt(text, at);
      const remark = !route && eat(HARMLESS, text, at);
      if (closure && ends(closure.end)) {
        for (const item of closure.items) state(item, false, text.slice(at, closure.end), namesOf(item));
        at = closure.end;
      } else if (route && ends(route.end)) {
        open.push(...route.names);
        if (route.unusable) shunned.push(...route.names);
        mentioned ||= route.mention;
        at = route.end;
      } else if (remark && ends(remark.end)) {
        at = remark.end;
      } else {
        // A closure with a limit of its own is left out alone, but only as a sentence of its own.
        const limited = before !== 'WEAK' && limitedAt(text, at, before === 'END');
        const next = limited && separatorAt(text, limited.end);
        if (!next || next.kind === 'WEAK' || (next.kind === 'LINE' && !eat(FIRST_SURFACE, text, next.end))) return null;
        const words = text.slice(at, limited.end);
        for (const item of limited.items) state(item, true, words, limited.names, limited.restricted);
        at = limited.end;
      }
    }
    const next = separatorAt(text, at);
    before = next?.kind || 'WEAK';
    at = next ? next.end : skip(/\s*/y, text, at);
  }

  // A limit that shares a surface with another part of the notice may hold there too.
  const limited = closures.filter((c) => c.omitted);
  const plain = new Set(closures.filter((c) => !c.omitted).flatMap((c) => namesOf(c.item)));
  if (limited.some((c) => c.names.some((name) => plain.has(name)))) return null;
  return { closures, open, shunned, mentioned };
}

// An exception, "(EXC TOW)" too, but not the "(EXC)" after the junction a section ends at.
const EXCLUDING = /(?<![A-Z])(?:EXC(?:EPT(?:ING|ION)?|L(?:UDING)?)?|EXEMPT(?:ED)?|ONLY)(?![A-Z])/;
const JUNCTION_MARK = /\(\s*(?:INCLUDED|EXCLUDED|INCL|EXCL|INC|EXC)\s*\)/g;

/** What a notice that is not fully understood closes, for the list only: nothing of it is placed. */
function survey(words) {
  const closures = [];
  let mentioned = false;
  for (const sentence of words.split(/[.;!?]+(?=\s|$)/)) {
    if (!CLOSED_WORD.test(sentence)) continue;
    // "WHEN STAND 5 CLSD AND STAND 6 CLSD USE STAND 7": a condition at the start governs all that follows.
    if (CONDITION_FIRST.test(sentence.trim())) {
      const type = !/\b(?:USE|AVBL|AVAILABLE|OPEN)\b/.test(sentence) && typeOf(sentence);
      if (type) closures.push({ type, items: [], limited: true });
      else mentioned = true;
      continue;
    }
    const stated = sentence.replace(REASON_PHRASES, ' ').replace(MENTION, ' ');
    if (!CLOSED_WORD.test(stated)) mentioned = true;
    else {
      const type = typeOf(stated);
      if (type) closures.push({ type, items: [], limited: LIMITED.test(sentence) || CONDITION.test(stated) || EXCLUDING.test(sentence.replace(JUNCTION_MARK, ' ')) });
    }
  }
  return { closures, mentioned };
}

/** What kind of surface a closure that is not understood is about. */
function typeOf(segment) {
  if (/\b(?:AD|AP|AIRPORT|AERODROME)\s+(?:(?:IS|WILL\s+BE)\s+)?(?:CLSD|CLOSED)\b/.test(segment)) return 'AIRPORT';
  if (new RegExp(`\\b(?:RWYS?|RUNWAYS?)\\s*${RUNWAY_ID}\\s+(?:(?:IS|WILL\\s+BE)\\s+)?(?:CLSD|CLOSED)\\b`).test(segment)) return 'RUNWAY';
  const first = new RegExp(`(?<![A-Z0-9])(?:${SURFACE_WORDS.TAXIWAY}|${SURFACE_WORDS.RUNWAY}|STANDS?|GATES?|APRONS?|APN|RAMPS?|(?:PRKG|PARKING)\\s+BAYS?)(?![A-Z0-9])`).exec(segment)?.[0];
  if (!first) return null;
  if (/^R(?:WY|UNWAY)/.test(first)) return /\b(?:RWY|RUNWAY)\s*\d{1,2}[LRC]?\s+(?:EXIT|ACCESS|TURN)/.test(segment) ? 'TAXIWAY' : 'RUNWAY';
  return /^(?:T)/.test(first) ? 'TAXIWAY' : 'STAND';
}

const label = (name) => `${name.slice(0, name.indexOf(' ')).toLowerCase()}${name.slice(name.indexOf(' '))}`;
const listed = (names) => [...new Set(names)].map(label).join(', ');

/**
 * The closures a notice states. A closure is placed only when the whole notice is understood: only
 * then has it `items`. The others are listed with their `type` and, when limited to some or under a
 * condition, `limited`. `open` names the surfaces the notice gives as usable or leaves out; `reason`
 * says what is left out and why; `mentioned` that a closure is only spoken of.
 * @returns {{closures: {type: string, items: object[], limited: boolean}[], open: string[], reason: string, mentioned: boolean}}
 */
export function statedClosures(body) {
  const source = String(body ?? '');
  if (source.length > MAX_NOTICE) {
    const start = source.slice(0, MAX_NOTICE).toUpperCase();
    const type = CLOSED_WORD.test(start) ? typeOf(start) : null;
    return { closures: type ? [{ type, items: [], limited: false }] : [], open: [], reason: TOO_LONG, mentioned: false };
  }
  const words = cleanNotice(source);
  const read = readWhole(words);
  if (!read) {
    const { closures, mentioned } = survey(words);
    const qualified = LIMITED.test(words) || CONDITION.test(words) || EXCEPTION.test(words);
    const reason = closures.length ? (qualified ? CONDITION_REASON : UNKNOWN_REASON) : mentioned ? MENTION_REASON : '';
    return { closures, open: [], reason, mentioned: mentioned || (!closures.length && CLOSED_WORD.test(words)) };
  }

  const limited = [];
  // Left out only because which part of them is meant cannot be established.
  const beside = [];
  const part = [];
  const usable = [];
  const open = new Set(read.open);
  const closures = read.closures.map(({ type, item, limited: partly, omitted, byStand }) => {
    const names = namesOf(item);
    if (omitted) (partly ? limited : byStand ? beside : part).push(...names);
    else if (names.some((name) => open.has(name))) usable.push(...names);
    const kept = omitted || names.some((name) => open.has(name)) ? [] : [{ type: item.type, id: item.id, from: item.from, to: item.to }];
    return { type, items: kept, limited: partly };
  });
  const why = [
    [limited, 'its closure has a condition or exception'],
    [beside, 'the exact part beside the stand could not be established'],
    [part, 'the exact part it names could not be established'],
    [usable, 'the notice also gives it as open or as a way to go']
  ].filter(([names]) => names.length);
  let reason = why.map(([names, text]) => `${listed(names)} left out: ${text}`).join('; ');
  const unplaced = !beside.length && !part.length && closures.every((c) => !c.items.length);
  if (why.length && unplaced) reason = limited.length ? CONDITION_REASON : USABLE_REASON;
  const mentioned = read.mentioned || (!closures.length && CLOSED_WORD.test(words));
  if (!closures.length && mentioned) reason = MENTION_REASON;
  return { closures, open: [...open, ...limited, ...beside, ...part], reason, mentioned };
}

/** A notice in the one form it is read in: capitals, single spaces, no domestic prefix or list numbers. */
export function cleanNotice(body) {
  return String(body ?? '')
    .toUpperCase()
    .replace(/[^\S\n]+/g, ' ')
    .replace(/ ?\n ?/g, '\n')
    .trim()
    .replace(DOMESTIC_PREFIX, '')
    // List numbers and bullets.
    .replace(/(^|\n|:) ?(?:\d{1,2}[.)]|[A-Z]\)|[-*\u2022]) +(?=(?:TWYS?|TXLS?|TAXIWAY|TAXILANE|RWYS?|RUNWAY|STANDS?|GATES?)\b)/g, '$1 ')
    .replace(/(?<=[A-Z]{2})\.(?=[A-Z]{2})/g, '. ');
}

/** Whether every part of this sentence is understood: closures, ways to go and harmless remarks. */
export const readsWhole = (words) => Boolean(readWhole(words));

// ---------- What another notice gives as open, or cancels ----------

const OPENS = /(?<![A-Z])(?:RE-?OPEN(?:ED|S|ING)?|OPEN(?:ED|S|ING)?|AVBL|AVAILABLE|USABLE|OPERATIONAL|SERVICEABLE|IN\s+SERVICE|RETURNED\s+TO\s+SERVICE|(?:BACK|NOW)\s+IN\s+(?:USE|OPERATION)|RESTORED|RESUMED|RELEASED|RE-?ESTABLISHED|UNRESTRICTED|NORMAL\s+(?:OPS|OPERATIONS?)|OK|LIFTED|ENDED|COMPLETED?|FINISHED|REMOVED|WITHDRAWN|(?:MAY|CAN)\s+(?:ALSO\s+)?BE\s+USED|(?:MAY|CAN)\s+(?:ALSO\s+)?USE|(?:NOT|NO\s+LONGER)\s+(?:CLSD|CLOSED))(?![A-Z])/g;
const CLOSED_SPLIT = /(?<![A-Z])(?:CLSD|CLOSED)(?![A-Z])/;
// Without one of these words nothing can be given as open or as a way to go.
const MAY_OPEN = /IN\s+USE|IN\s+OPERATION|OPEN|AVBL|AVAILABLE|USABLE|OPERATIONAL|SERVICE|RESTORED|RESUMED|RELEASED|ESTABLISHED|UNRESTRICTED|NORMAL|OK|LIFTED|ENDED|COMPLETE|FINISHED|REMOVED|WITHDRAWN|LONGER|NOT|USE|VIA|TAXI|ALT|ROUT/i;
// "ALL TWYS OPEN" names none, and means every one. "ALL OTHER TWYS OPEN" does not.
const ALL_NAMED = /(?<![A-Z])ALL (?:THE |PREVIOUS |PREVIOUSLY (?:CLSD|CLOSED) )?(TWYS?|TAXIWAYS?|TXLS?|RWYS?|RUNWAYS?|STANDS?|GATES?)(?![A-Z])/;
const OPENS_ALL = /(?<![A-Z])(?:(?:RE-?)?OPEN(?:ED)?|AVBL|AVAILABLE|LIFTED|REMOVED|CANCEL[A-Z]*)(?![A-Z])/;
const typeNamed = (word) => (word.startsWith('R') ? 'RUNWAY' : /^[SG]/.test(word) ? 'STAND' : 'TAXIWAY');

/** The surfaces a notice gives as open again, available or a way to go. */
function openedBy(body) {
  if (!MAY_OPEN.test(body)) return [];
  const words = cleanNotice(body);
  const read = readWhole(words);
  const names = (read?.open || []).filter((name) => !read.shunned.includes(name));
  for (const sentence of words.replace(/\s+/g, ' ').split(/(?<=[.;!?]) /)) {
    let from = 0;
    for (const found of sentence.matchAll(OPENS)) {
      const before = sentence.slice(from, found.index);
      from = found.index + found[0].length;
      if (/(?<![A-Z])(?:NOT|NO)(?: BE)? $/.test(before)) continue;
      // What stands before the word, back to the last closure; otherwise what follows it.
      const own = surfacesIn(before.split(CLOSED_SPLIT).at(-1));
      names.push(...(own.length ? own : surfacesIn(sentence.slice(from, from + 200).split(CLOSED_SPLIT)[0])));
    }
  }
  // Sentence by sentence, and only the first "ALL ..." of each, so that the time grows with the length.
  for (const sentence of words.replace(/\s+/g, ' ').split(/[.;]/)) {
    const all = ALL_NAMED.exec(sentence);
    if (all && OPENS_ALL.test(sentence.slice(all.index + all[0].length))) names.push(`ALL ${typeNamed(all[1])}`);
  }
  return names;
}

/** A runway under the name of its other end too: "RUNWAY 09L" is also "RUNWAY 27R". */
function otherEnds(name) {
  const m = /^RUNWAY (\d\d)([LRC]?)$/.exec(name);
  if (!m) return [name];
  const number = (Number(m[1]) + 18) % 36 || 36;
  return [name, `RUNWAY ${String(number).padStart(2, '0')}${{ L: 'R', R: 'L' }[m[2]] ?? m[2]}`];
}

const standParts = (name) => /^STAND ([A-Z]*)0*(\d+)([A-Z]*)$/.exec(name);

/**
 * Surfaces noted with a notice each, to be asked for by name. Stands match by number, and by letters
 * where both have them: "12" may well be "A12" or "12A".
 */
function surfaceIndex() {
  const entries = new Map();
  const keyOf = (name) => {
    const stand = standParts(name);
    return stand ? { key: `STAND ${stand[2]}`, letters: [stand[1], stand[3]] } : { key: name, letters: ['', ''] };
  };
  return {
    add(name, id, from) {
      const { key, letters } = keyOf(name);
      if (!entries.has(key)) entries.set(key, new Map());
      const variants = entries.get(key);
      const variant = letters.join('|');
      // The two latest from different notices are enough to answer for any other notice.
      const held = [...(variants.get(variant)?.held || []), { id, from }].sort((a, b) => b.from - a.from);
      variants.set(variant, { letters, held: held.filter((e, i) => held.findIndex((o) => o.id === e.id) === i).slice(0, 2) });
    },
    /** Whether another notice noted this surface, no older than `since`. */
    has(name, id, since = -Infinity) {
      const { key, letters } = keyOf(name);
      return [key, `ALL ${name.split(' ')[0]}`, 'ALL'].some((k) => [...(entries.get(k)?.values() || [])]
        .some((v) => v.letters.every((part, i) => !part || !letters[i] || part === letters[i]) && v.held.some((e) => e.id !== id && e.from >= since)));
    },
    get size() { return entries.size; }
  };
}

/** Holds a notice whose closure another one takes back: opened later, or cancelled without a clear target. */
function takenBack(notams, raws, atIso) {
  const due = (raw) => !(Date.parse(isoOrNull(raw?.date_effective)) > Date.parse(atIso));
  const known = new Set(raws.map((raw) => noticeKey(raw?.notam_id)));
  const withdrawn = surfaceIndex();
  for (const raw of raws) {
    if (!due(raw)) continue;
    const words = `${text(raw?.notam_raw)}\n${text(raw?.notam_text)}`.slice(0, 2 * MAX_NOTICE);
    if (!(CANCEL_WORDS.test(words) || text(raw?.notam_nrc).toUpperCase() === 'NOTAMC')) continue;
    const targets = supersededIds(words, text(raw?.notam_id));
    if (targets.length && targets.every((id) => known.has(id))) continue;
    const named = surfacesIn(cleanNotice(words));
    // "ALL PREVIOUS NOTAMS CANCELLED" may mean any of them.
    if (!named.length && !targets.length && /(?<![A-Z])(?:ALL|PREVIOUS|PREV)(?![A-Z])/i.test(words)) named.push('ALL');
    for (const name of named) for (const other of otherEnds(name)) withdrawn.add(other, raw, 0);
  }
  const opened = surfaceIndex();
  for (const n of notams) {
    if (n.hold === ELSEWHERE || ['LATER', 'ENDED', 'OFF_HOURS'].includes(n.timing) || n.text.length > MAX_NOTICE) continue;
    for (const name of openedBy(n.text)) for (const other of otherEnds(name)) opened.add(other, n, n.validFrom ? Date.parse(n.validFrom) : Infinity);
  }
  if (!withdrawn.size && !opened.size) return;
  for (const n of notams) {
    if (n.hold || !n.kind || n.text.length > MAX_NOTICE) continue;
    if (withdrawn.size) {
      const name = surfacesIn(cleanNotice(n.text)).find((s) => withdrawn.has(s, null));
      if (name) n.hold = `a cancellation about ${label(name)} does not say clearly which notice it ends, so nothing is placed`;
    }
    if (n.hold || !opened.size) continue;
    const since = n.validFrom ? Date.parse(n.validFrom) : -Infinity;
    const name = statedClosures(n.text).closures.flatMap((c) => c.items.flatMap(namesOf)).find((s) => opened.has(s, n, since));
    if (name) n.hold = `a later notice gives ${label(name)} as open, so nothing is placed`;
  }
}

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
  const words = String(body).toUpperCase().replace(/\s+/g, ' ');
  const { closures, mentioned } = statedClosures(body);
  const plain = new Set(closures.filter((c) => !c.limited).map((c) => (c.type === 'APRON' ? 'STAND' : c.type)));
  // Limited to some, conditional or only mentioned: no closure of its own.
  const onlyPartlyClosed = !plain.size && (mentioned || closures.length > 0);

  if (status === 'LC' && closedKind(subject)) return onlyPartlyClosed ? 'RESTRICTED' : closedKind(subject);
  if (isObstacle || OBSTACLE_SUBJECTS.has(subject)) return 'OBSTACLE';

  const aboutSurfaces = !code || subject === 'XX' || subject === 'FA' || subject.startsWith('M');
  if (!aboutSurfaces) return null;

  const stated = ['AIRPORT', 'RUNWAY', 'TAXIWAY', 'STAND'].find((type) => plain.has(type));
  if (stated) return `${stated}_CLOSED`;
  if (OBSTACLE_TEXT.test(words)) return 'OBSTACLE';
  if (status === 'HW' || WORKS_TEXT.test(words)) return 'WORKS';
  if (closures.length) return 'RESTRICTED';
  if (closedKind(subject) && (status.startsWith('L') || subject === 'MD' || subject === 'MT')) return 'RESTRICTED';
  return null;
}

/** Read plain daily hours such as "DLY 2200-2359" or "0000-0400 1800-2200"; null when it is anything else. */
function parseDailyHours(schedule) {
  const body = schedule.toUpperCase().replace(/(\d{4}) ?(?:UTC|Z)(?![A-Z])/g, '$1').replace(/^(?:DLY|DAILY)\s+|\s+(?:DLY|DAILY)$/g, '').trim();
  if (!/^\d{4}-\d{4}(?:(?:\s*,\s*|\s+AND\s+|\s+)\d{4}-\d{4})*$/.test(body)) return null;
  const spans = [...body.matchAll(/(\d{2})(\d{2})-(\d{2})(\d{2})/g)].map((m) => m.slice(1).map(Number));
  if (spans.some(([h1, m1, h2, m2]) => h1 > 24 || h2 > 24 || m1 > 59 || m2 > 59)) return null;
  return spans.map(([h1, m1, h2, m2]) => [h1 * 60 + m1, h2 * 60 + m2]);
}

const MONTH = '(?:JAN|FEB|MAR|APR|MAY|JUN|JUL|AUG|SEP|OCT|NOV|DEC)';
// Anything in the text that limits it to certain hours or days.
const HOURS_HINT = new RegExp(`\\b(?:DLY|DAILY|WKDAYS|WKEND|WEEKDAYS?|WEEKENDS?|HOL|HOLIDAYS?|(?:MON|TUES?|WED|THU(?:RS?)?|FRI|SAT|SUN)(?:DAY)?S?|WEDNESDAYS?|SATURDAYS?|NIGHT(?:S|LY)?|DAYLIGHT|SUNRISE|SUNSET|H[JN])\\b|\\bS[RS]\\s*-\\s*S[RS]\\b|(?<![\\dA-Z])\\d{4}\\s*(?:(?:UTC|Z)\\s*)?(?:-|TO\\s)\\s*\\d{4}\\s*(?:UTC|Z)?(?![\\dA-Z])|\\b${MONTH}\\s+\\d{1,2}\\b|\\b\\d{1,2}(?:ST|ND|RD|TH)?\\s+${MONTH}\\b`);
// Hours are only read where they are marked as daily, or end the text.
const HOURS_IN_TEXT = new RegExp(`\\b(?:DLY|DAILY)\\s+${HOURS}(?![\\dA-Z])|(?<![\\dA-Z])${HOURS}(?:\\s*(?:UTC|Z))?\\s+(?:DLY|DAILY)(?![A-Z])|(?<![\\dA-Z])${HOURS}(?=(?:\\s*(?:UTC|Z))?\\s*\\.?$)`);
// With one of these, the hours may be those it is open.
// Local times cannot be read either: the airport's offset is not known.
const TURNS_HOURS_ROUND = /\b(?:EXC|EXCEPT(?:ING)?|EXCL(?:UDING)?|AVBL|OPEN|LT|LCL|LOCAL)\b/;

/**
 * The hours a text states: '' for none, in the schedule's form when they can be read safely, otherwise
 * a text that makes notamTiming() answer CHECK.
 */
function hoursInText(body) {
  const words = body.toUpperCase().replace(/\s+/g, ' ').trim();
  if (!HOURS_HINT.test(words)) return '';
  const found = HOURS_IN_TEXT.exec(words);
  const rest = found ? `${words.slice(0, found.index)} ${words.slice(found.index + found[0].length)}` : '';
  return found && !HOURS_HINT.test(rest) && !TURNS_HOURS_ROUND.test(rest) ? found[0] : 'SEE TEXT';
}

// The word before a date says whether it starts or ends the period: "WEF", "UNTIL".
const STAMPS = /(?:(?<![A-Z])(WEF|FM|FROM|VALID\s+FROM|EFFECTIVE|TIL|TILL|UNTIL|TO)\s*:?\s*)?(?<!\d)(\d{10})(?!\d)(?:\s*(?:-|TO|TIL|TILL|UNTIL)\s*(\d{10}|PERM|UFN)(?![\dA-Z]))?/g;
const stampTime = (value) => {
  const [year, month, day, hour, minute] = value.match(/\d\d/g).map(Number);
  return Date.UTC(2000 + year, month - 1, day, hour, minute);
};

/** True unless every date written in the text agrees with the matching end of the notice's own period. */
function otherPeriod(body, { validFrom, validTo }) {
  const from = Date.parse(validFrom);
  const to = Date.parse(validTo);
  return [...body.toUpperCase().matchAll(STAMPS)].some(([, word, first, second]) => {
    const ends = /^(?:TIL|TILL|UNTIL|TO)$/.test(word || '');
    if (second) return ends || stampTime(first) !== from || (/^\d/.test(second) ? stampTime(second) !== to : Boolean(validTo));
    // A single date with no such word could be either.
    return !word || stampTime(first) !== (ends ? to : from);
  });
}

/** The schedule to judge a notice by: its field, or the hours in its text, or "see text" when they disagree. */
function effectiveSchedule(notice) {
  const written = hoursInText(notice.text);
  if (otherPeriod(notice.text, notice)) return 'SEE TEXT';
  if (!notice.schedule) return written;
  if (!written) return notice.schedule;
  const same = JSON.stringify(parseDailyHours(written)) === JSON.stringify(parseDailyHours(notice.schedule));
  return same && parseDailyHours(written) ? notice.schedule : 'SEE TEXT';
}

/** Whether `at` lies in one of the daily spans, each widened by `margin` on both sides (milliseconds). */
function inDailyHours(hours, at, margin) {
  const day = new Date(at);
  const midnight = Date.UTC(day.getUTCFullYear(), day.getUTCMonth(), day.getUTCDate());
  return hours.some(([from, to]) => [-1, 0, 1].some((offset) => {
    const start = midnight + (offset * 1440 + from) * 60000;
    const end = midnight + (offset * 1440 + to + (to <= from ? 1440 : 0)) * 60000;
    return margin ? start <= at + margin && end >= at - margin : start <= at && at < end;
  }));
}

/**
 * Does the NOTAM apply around `atIso`? ACTIVE, OFF_HOURS (valid that day, outside its hours), LATER,
 * ENDED, or CHECK when the hours or dates cannot be judged and the crew must read them.
 */
export function notamTiming({ validFrom = null, validTo = null, validToEstimated = false, schedule = '' } = {}, atIso = null) {
  const at = atIso ? Date.parse(atIso) : NaN;
  if (!Number.isFinite(at)) return 'CHECK';
  const margin = NOTAM_WINDOW_MIN * 60000;

  if (validFrom && Date.parse(validFrom) > at + margin) return 'LATER';
  // An estimated end is not a real end: the notice stands until it is replaced or cancelled.
  if (validTo && validToEstimated && Date.parse(validTo) < at) return 'CHECK';
  if (validTo && Date.parse(validTo) < at - margin) return 'ENDED';
  if (!schedule) return 'ACTIVE';

  const hours = parseDailyHours(schedule);
  if (!hours) return 'CHECK';
  return inDailyHours(hours, at, margin) ? 'ACTIVE' : 'OFF_HOURS';
}

/** Whether the notice is in force at `atIso` itself; only then is anything placed. */
function inForce({ validFrom, validTo, schedule }, atIso) {
  const at = Date.parse(atIso);
  // A notice is over at its end time.
  if ((validFrom && Date.parse(validFrom) > at) || (validTo && Date.parse(validTo) <= at)) return false;
  return !schedule || inDailyHours(parseDailyHours(schedule) || [], at, 0);
}

// US locations have three letters: KJFK is JFK, PANC is ANC.
export const isHere = (location, icao) => location === icao || (/^[KP]/.test(icao) && location === icao.slice(1));

/** True when the text starts with a domestic prefix for another airport. */
function elsewhere(body, icao) {
  const prefix = DOMESTIC_PREFIX.exec(body.slice(0, 60).toUpperCase().replace(/\s+/g, ' '));
  return Boolean(prefix) && !isHere(prefix[1] || prefix[2] || prefix[3], icao.toUpperCase());
}

function readNotam(raw, atIso, icao) {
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
  // Too long to be matched against: it is listed, with no hours read from it.
  const long = body.length > MAX_NOTICE;
  const schedule = long ? notam.schedule : effectiveSchedule(notam);
  const timing = notamTiming({ ...notam, schedule }, atIso);
  const read = {
    ...notam,
    kind: classifyNotam({
      qcode: text(raw.notam_qcode).toUpperCase(),
      body: long ? body.slice(0, MAX_NOTICE) : body,
      isObstacle: raw.notam_is_obstacle === true || raw.notam_is_obstacle === 'true'
    }),
    // Hours written only in the text still count; the schedule shown stays the notice's own field.
    timing
  };
  // The list looks an hour around the flight; the sim shows only what is in force then.
  if (long) read.hold = TOO_LONG;
  else if (originalDiffers(raw, notam, icao, schedule)) read.hold = 'its original notice says something else than its fields, so nothing is placed';
  else if (elsewhere(body, icao)) read.hold = ELSEWHERE;
  else if (timing === 'ACTIVE' && !inForce({ ...notam, schedule }, atIso)) read.hold = 'it is not in force at this time, only within an hour of it';
  // "CNL NOTAM ..." repeats the wording of what it cancels.
  else if (CANCEL_WORDS.test(body)) read.hold = 'it speaks of a cancellation, so nothing is placed';
  return read;
}

// The same words, however they are spaced, wrapped or cased.
const sameWords = (value) => String(value ?? '').toUpperCase().replace(/\s+/g, ' ').replace(/ ?([^A-Z0-9 ]) ?/g, '$1').trim();

// The period a domestic original ends with: "2612210200-2612280200EST".
const DOMESTIC_PERIOD = /(?<!\d)(\d{10}) ?- ?(\d{10}|PERM|UFN) ?(\(?EST\)?)? ?\.?$/;

// A notice's words without what is compared on its own: the airport prefix, the period and the hours.
const wording = (value) => sameWords(cleanNotice(value).replace(/\s+/g, ' ').replace(DOMESTIC_PERIOD, '').trim().replace(HOURS_IN_TEXT, ' '))
  .replace(/(?<![ .])[ .]+$/, '');

/** The same as below for a US domestic original: "!JFK 12/123 JFK TWY A CLSD 2612210200-2612280200". */
function domesticDiffers(source, statedText, notam, icao, schedule) {
  const [original] = source.toUpperCase().replace(/\s+/g, ' ').split(/ (?:CREATED|SOURCE):/, 1);
  const prefix = DOMESTIC_PREFIX.exec(original);
  if (!prefix) return false;
  if (!isHere(prefix[1] || prefix[2] || prefix[3], icao.toUpperCase())) return true;
  const body = original.slice(prefix[0].length).trim();
  const period = DOMESTIC_PERIOD.exec(body);
  if (period) {
    const [, from, to, estimated] = period;
    if (stampTime(from) !== Date.parse(notam.validFrom)) return true;
    if (/^\d/.test(to) ? stampTime(to) !== Date.parse(notam.validTo) || Boolean(estimated) !== notam.validToEstimated : notam.validTo !== null) return true;
  }
  const words = body.replace(DOMESTIC_PERIOD, '').trim();
  if (otherPeriod(words, notam)) return true;
  const hours = hoursInText(words);
  if (!hours !== !schedule || (hours && JSON.stringify(parseDailyHours(hours)) !== JSON.stringify(parseDailyHours(schedule)))) return true;
  return Boolean(statedText) && wording(statedText) !== wording(original);
}

/**
 * Whether a record's original notice, when it is a structured or a US domestic one, disagrees with its
 * separate fields in airport, period, hours or text.
 */
function originalDiffers(raw, notam, icao, schedule) {
  const source = text(raw.notam_raw);
  const eAt = source.search(/(?<![^\s(])E\)/i);
  if (source.length > 2 * MAX_NOTICE) return true;
  if (eAt < 0 || !/(?<![^\s(])[AB]\)/i.test(source.slice(0, eAt))) return domesticDiffers(source, text(raw.notam_text), notam, icao, schedule);
  const head = source.slice(0, eAt);
  const marks = [];
  let from = 0;
  for (const letter of 'QABCD') {
    const found = new RegExp(`(?<![^\\s(])${letter}\\)`, 'i').exec(head.slice(from));
    if (!found) continue;
    marks.push({ letter, at: from + found.index });
    from += found.index + 2;
  }
  const fields = Object.fromEntries(marks.map((m, i) => [m.letter, head.slice(m.at + 2, marks[i + 1]?.at).replace(/\s+/g, ' ').trim().toUpperCase()]));

  if (fields.A !== undefined && fields.A !== icao.toUpperCase()) return true;
  const time = (value) => (value ? Date.parse(value) : null);
  const begin = /^(\d{10})$/.exec(fields.B || '');
  if (!begin || stampTime(begin[1]) !== time(notam.validFrom)) return true;
  const end = /^(?:(\d{10})\s*(\(?EST\)?)?|PERM|UFN)\s*\)?$/.exec(fields.C || '');
  if (!end || (end[1] ? stampTime(end[1]) !== time(notam.validTo) || Boolean(end[2]) !== notam.validToEstimated : notam.validTo !== null)) return true;
  if (sameWords(fields.D) !== sameWords(notam.schedule)) return true;
  if (!text(raw.notam_text)) return false;
  // Below E) stand heights and footers; a bracket may close the whole notice.
  let [stated] = source.slice(eAt + 2).split(/(?<![^\s(])[FG]\)\s*(?:SFC|GND|MSL|UNL|FL ?\d|\d+ ?(?:FT|M)\b)|\bCREATED:|\bSOURCE:/i, 1);
  stated = stated.trim();
  if (source.startsWith('(') && stated.endsWith(')') && !text(raw.notam_text).endsWith(')')) stated = stated.slice(0, -1);
  return sameWords(stated) !== sameWords(raw.notam_text);
}

const ELSEWHERE = 'it names another airport, so nothing is placed';
const CANCEL_WORDS = /\b(?:CNL|CNLD|CANX|CANCEL(?:S|ED|LED|ING|LING|LATION)?|NOTAMC|WITHDRAWN?|REVOKE[SD]?|RESCIND(?:S|ED)?|DISREGARD|NO\s+LONGER\s+(?:VALID|IN\s+FORCE|APPLICABLE|APPLIES))\b/i;
const REF = '[A-Z]\\d{4}\\/\\d{2}|\\d{1,2}\\/\\d{1,4}';
// A notice number that is named: "RWY 09/27" is not one.
const TARGET = `(?<!(?:RWYS?|RUNWAYS?|THR)\\s?)(?:${REF})(?![\\d/])`;
const ENDS = 'CNL|CNLD|CANX|CANCEL(?:S|ED|LED|ING|LING|LATION\\s+OF)?|REPLAC(?:E|ES|ED|ING)|SUPERSED(?:E|ES|ED|ING)|WITHDRAW(?:S|N|ING)?|REVOKE[SD]?|RESCIND(?:S|ED)?|DISREGARD(?:ED)?';
const CANCEL_VERB = new RegExp(`(?<![A-Z])(?:NOTAM[RC]|${ENDS})(?![A-Z])`, 'g');
// Between the verb and the number: the word NOTAM, an airport, "!". A few at most.
const BEFORE_TARGET = '(?:\\s*[:#!]|\\s+(?:NOTAMS?|NR|NO|NUMBER)(?![A-Z])\\.?|\\s*(?!(?:TWY|RWY|TXL|APN)(?![A-Z]))[A-Z]{3,4}(?![A-Z0-9])){0,4}';
const NEXT_TARGET = new RegExp(`(?:\\s*(?:,|&|AND(?![A-Z])))?${BEFORE_TARGET}\\s*(${TARGET})`, 'y');
// The number first: "12/411 CANCELED", "NOTAM A0001/26 HAS BEEN REPLACED".
const TARGET_FIRST = new RegExp(`(${TARGET})(?:\\s+(?:IS|ARE|WAS|HAS\\s+BEEN|WILL\\s+BE|NOW|HEREBY)){0,3}\\s*(?:CNL|CNLD|CANX|CANCEL(?:ED|LED)|REPLACED|SUPERSEDED|WITHDRAWN|REVOKED|RESCINDED|DISREGARDED|NO\\s+LONGER\\s+(?:VALID|IN\\s+FORCE|APPLICABLE|APPLIES))(?![A-Z])`, 'g');

/** An id in the one form used to compare them: "a0123/26", "!JFK 12/321" -> "A0123/26", "12/321". */
export function noticeKey(id) {
  const words = String(id ?? '').trim().toUpperCase();
  return new RegExp(`(?:${REF})$`).exec(words)?.[0] || words;
}

/** The ids of the notices that this text cancels or replaces. */
export function supersededIds(source, ownId = '') {
  const words = String(source ?? '').toUpperCase().replace(/\s+/g, ' ');
  const own = noticeKey(ownId);
  const found = [...words.matchAll(TARGET_FIRST)].map((m) => m[1]);
  // A list of numbers is read once, so that a repeated verb cannot make the text be read again and again.
  let read = 0;
  for (const verb of words.matchAll(CANCEL_VERB)) {
    if (verb.index < read) continue;
    NEXT_TARGET.lastIndex = verb.index + verb[0].length;
    for (let next = NEXT_TARGET.exec(words); next; next = NEXT_TARGET.exec(words)) {
      found.push(next[1]);
      read = NEXT_TARGET.lastIndex;
    }
  }
  return found.filter((id) => id !== own);
}

function airportNotams(role, airport, atIso) {
  const seen = new Set();
  // What is cancelled or replaced is worked out before anything is filtered, once the successor applies.
  const gone = new Set(asList(airport.notam)
    .filter((raw) => !(Date.parse(isoOrNull(raw?.date_effective)) > Date.parse(atIso)))
    .flatMap((raw) => supersededIds(`${text(raw?.notam_raw)}\n${text(raw?.notam_text)}`, text(raw?.notam_id))));
  const notams = asList(airport.notam)
    // NOTAMC only cancels an earlier notice, so there is nothing left to brief.
    .filter((raw) => text(raw?.notam_nrc).toUpperCase() !== 'NOTAMC')
    .map((raw) => readNotam(raw || {}, atIso, text(airport.icao_code)))
    .filter((n) => {
      const id = n.id.toUpperCase();
      if (!n.text || (id && (seen.has(id) || gone.has(noticeKey(id))))) return false;
      seen.add(id);
      return true;
    });
  takenBack(notams, asList(airport.notam), atIso);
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
