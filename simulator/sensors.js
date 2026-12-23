// The simulated terminal: 3 halls x 13 sensors = 39 sensors.
// `normal` is the expected operating range. The simulator doesn't use it;
// later the agent's tools will, to decide what counts as an alert.

const HALLS = ['A', 'B', 'C'];

const TYPES = {
  temp:     { code: 'TMP', unit: 'C',      normal: [21, 25],   zones: ['gate-1', 'gate-2', 'checkin', 'retail'] },
  humidity: { code: 'HUM', unit: 'pct',    normal: [40, 60],   zones: ['gate-1', 'checkin'] },
  co2:      { code: 'CO2', unit: 'ppm',    normal: [400, 1000], zones: ['gate-1', 'checkin', 'retail'] },
  queue:    { code: 'QUE', unit: 'people', normal: [0, 40],    zones: ['security-1', 'security-2'] },
  lift:     { code: 'LFT', unit: 'status', normal: [1, 1],     zones: ['lift-1', 'lift-2'] }, // 1 = running, 0 = stopped
};

// Which faults each sensor type can suffer.
//   spike   - a real event (queue surge, CO2 build-up, hot zone)
//   stopped - a real event (lift stops)
//   drift   - the sensor itself is failing: readings creep away from reality
//   stuck   - the sensor repeats its last value
//   offline - the sensor stops reporting
const FAULTS = {
  temp:     ['spike', 'drift', 'stuck', 'offline'],
  humidity: ['drift', 'stuck', 'offline'],
  co2:      ['spike', 'drift', 'offline'],
  queue:    ['spike', 'stuck', 'offline'],
  lift:     ['stopped', 'offline'],
};

function buildSensors() {
  const sensors = [];
  for (const hall of HALLS) {
    for (const [type, t] of Object.entries(TYPES)) {
      t.zones.forEach((zone, i) => {
        sensors.push({
          id: `${hall}-${t.code}-${i + 1}`, // e.g. B-QUE-1
          hall,
          type,
          zone,
          unit: t.unit,
          normal: t.normal,
        });
      });
    }
  }
  return sensors;
}

module.exports = { buildSensors, FAULTS, TYPES };
