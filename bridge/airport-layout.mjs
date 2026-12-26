/**
 * Reads an airport's own layout (runways, taxiways with their names, stands) from the sim. The sim
 * answers with one small message per item, in the exact field order requested below.
 */

const RUNWAY_SUFFIX = ['', 'L', 'R', 'C', 'W', 'A', 'B'];

// [section, key in the layout, fields as [sim field, reader, key]]
const SECTIONS = [
  ['RUNWAY', 'runways', [
    ['LATITUDE', 'readFloat64', 'lat'],
    ['LONGITUDE', 'readFloat64', 'lon'],
    ['HEADING', 'readFloat32', 'headingDeg'],
    ['LENGTH', 'readFloat32', 'lengthM'],
    ['WIDTH', 'readFloat32', 'widthM'],
    ['PRIMARY_NUMBER', 'readInt32', 'primaryNumber'],
    ['PRIMARY_DESIGNATOR', 'readInt32', 'primarySuffix'],
    ['SECONDARY_NUMBER', 'readInt32', 'secondaryNumber'],
    ['SECONDARY_DESIGNATOR', 'readInt32', 'secondarySuffix']
  ]],
  ['TAXI_POINT', 'points', [
    ['TYPE', 'readInt32', 'type'],
    ['BIAS_X', 'readFloat32', 'x'],
    ['BIAS_Z', 'readFloat32', 'z']
  ]],
  ['TAXI_PARKING', 'parkings', [
    ['NAME', 'readInt32', 'name'],
    ['SUFFIX', 'readInt32', 'suffix'],
    ['NUMBER', 'readUint32', 'number'],
    ['HEADING', 'readFloat32', 'headingDeg'],
    ['RADIUS', 'readFloat32', 'radius'],
    ['BIAS_X', 'readFloat32', 'x'],
    ['BIAS_Z', 'readFloat32', 'z']
  ]],
  ['TAXI_PATH', 'paths', [
    ['TYPE', 'readInt32', 'type'],
    ['WIDTH', 'readFloat32', 'width'],
    ['START', 'readInt32', 'start'],
    ['END', 'readInt32', 'end'],
    ['NAME_INDEX', 'readUint32', 'nameIndex']
  ]],
  ['TAXI_NAME', 'names', [['NAME', 'readString32', 'name']]]
];

/** @returns {number} send id of the first message, to recognise a refused field. */
export function defineAirportLayout(handle, definitionId) {
  const add = (field) => handle.addToFacilityDefinition(definitionId, field);
  const firstSendId = add('OPEN AIRPORT');
  add('LATITUDE');
  add('LONGITUDE');
  for (const [section, , fields] of SECTIONS) {
    add(`OPEN ${section}`);
    for (const [field] of fields) add(field);
    add(`CLOSE ${section}`);
  }
  add('CLOSE AIRPORT');
  return firstSendId;
}

const runwayName = (number, suffix) => (number >= 1 && number <= 36 ? `${String(number).padStart(2, '0')}${RUNWAY_SUFFIX[suffix] || ''}` : '');

/** Collects the messages of one request. `types` is the library's FacilityDataType. */
export function createLayoutReader(icao, types) {
  const layout = { icao, lat: null, lon: null, runways: [], points: [], parkings: [], paths: [], names: [] };
  const byType = new Map(SECTIONS.map(([section, key, fields]) => [types[section], { key, fields }]));
  return {
    accept(message) {
      if (message.type === types.AIRPORT) {
        layout.lat = message.data.readFloat64();
        layout.lon = message.data.readFloat64();
        return;
      }
      const section = byType.get(message.type);
      if (!section) return;
      const item = {};
      for (const [, reader, key] of section.fields) item[key] = message.data[reader]();
      layout[section.key][message.itemIndex] = item;
    },
    /** The finished layout, or null without the airport's position. A small field may have no taxiways. */
    finish() {
      const { names, ...rest } = layout;
      if (layout.lat === null) return null;
      return {
        ...rest,
        runways: layout.runways.filter(Boolean).map((r) => ({
          lat: r.lat, lon: r.lon, headingDeg: r.headingDeg, lengthM: r.lengthM, widthM: r.widthM,
          primary: runwayName(r.primaryNumber, r.primarySuffix),
          secondary: runwayName(r.secondaryNumber, r.secondarySuffix)
        })),
        paths: layout.paths.filter(Boolean).map(({ nameIndex, ...p }) => ({ ...p, name: (names[nameIndex]?.name || '').replace(/\0.*$/, '').trim() }))
      };
    }
  };
}
