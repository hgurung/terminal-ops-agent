// The list of sensors and their normal ranges.
// Read from the simulator's sensors.js so there is one source of truth:
// add a sensor there and the tools know about it too.

import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { buildSensors, TYPES } = require('../../simulator/sensors.js');

export const SENSORS = buildSensors();
export const SENSOR_IDS = new Set(SENSORS.map((s) => s.id));
export const HALLS = [...new Set(SENSORS.map((s) => s.hall))];
export const SENSOR_TYPES = Object.keys(TYPES);

const NOTES = {
  temp: 'Air temperature in degrees Celsius.',
  humidity: 'Relative humidity in percent.',
  co2: 'CO2 in parts per million; rises with the number of people in a zone.',
  queue: 'People waiting at a security checkpoint.',
  lift: 'Lift status: 1 = running, 0 = stopped. Any 0 is abnormal.',
};

export function normalRanges(type) {
  return Object.entries(TYPES)
    .filter(([t]) => !type || t === type)
    .map(([t, def]) => ({
      type: t,
      unit: def.unit,
      min: def.normal[0],
      max: def.normal[1],
      note: NOTES[t],
    }));
}

export function sensorById(id) {
  return SENSORS.find((s) => s.id === id);
}

// Which CO2 sensor sits nearest each temperature zone (gate-2 has none of its own).
// Same map as the simulator uses to move related sensors together in real events.
const CO2_NEAR = { 'gate-1': 'gate-1', 'gate-2': 'gate-1', checkin: 'checkin', retail: 'retail' };

// The sensors worth checking to tell a real event from a faulty sensor.
// `related`: physically linked, so they move with a real event.
// `baseline`: same type elsewhere in the hall, to see what normal looks like right now.
export function relatedSensors(id) {
  const s = sensorById(id);
  const inHall = SENSORS.filter((x) => x.hall === s.hall && x.id !== s.id);
  const pick = (type, zone) => inHall.filter((x) => x.type === type && (!zone || x.zone === zone));
  let related = [];
  if (s.type === 'temp') related = [...pick('co2', CO2_NEAR[s.zone]), ...pick('humidity', s.zone)];
  if (s.type === 'co2') related = [...inHall.filter((x) => x.type === 'temp' && CO2_NEAR[x.zone] === s.zone), ...pick('humidity', s.zone)];
  if (s.type === 'humidity') related = [...pick('temp', s.zone), ...pick('co2', s.zone)];
  if (s.type === 'queue') related = [...pick('queue'), ...pick('co2', 'checkin')];
  if (s.type === 'lift') related = pick('lift');
  const describe = (x) => ({ sensor_id: x.id, type: x.type, zone: x.zone });
  return {
    related: related.map(describe),
    baseline: pick(s.type).filter((x) => !related.includes(x)).map(describe),
  };
}
