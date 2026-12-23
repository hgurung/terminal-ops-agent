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
