// The three tools the agent can call. Each returns JSON as text.
// The descriptions matter: they are what the AI model reads to decide
// which tool to use and how.

import { z } from 'zod';
import { SENSORS, SENSOR_IDS, HALLS, SENSOR_TYPES, normalRanges, sensorById, relatedSensors } from './catalog.js';

const TERMINAL_TZ = 'Asia/Singapore';
const OFFLINE_AFTER_S = 60;   // readings arrive every 15 s; 60 s of silence = offline
const ALERT_LOOKBACK_MIN = 15;
const MAX_POINTS = 60;        // keep history short enough for the model to read
const READING_INTERVAL_S = 15;
const HALL_OUTAGE_SHARE = 0.75; // this share of a hall silent at once = likely network, not sensors

// "2026-12-23 14:05:00" in terminal local time
function local(date) {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat('en-CA', {
      timeZone: TERMINAL_TZ, year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
    }).formatToParts(date).map((x) => [x.type, x.value]),
  );
  return `${p.year}-${p.month}-${p.day} ${p.hour}:${p.minute}:${p.second}`;
}

const round = (v) => Math.round(v * 10) / 10;
const ok = (data) => ({ content: [{ type: 'text', text: JSON.stringify(data, null, 2) }] });
const fail = (message) => ({ isError: true, content: [{ type: 'text', text: message }] });

// Average consecutive readings into at most `max` points.
function downsample(points, max) {
  if (points.length <= max) return points.map((p) => ({ time: local(p.time), value: p.value }));
  const size = Math.ceil(points.length / max);
  const out = [];
  for (let i = 0; i < points.length; i += size) {
    const chunk = points.slice(i, i + size);
    const mean = chunk.reduce((a, p) => a + p.value, 0) / chunk.length;
    out.push({ time: local(chunk[0].time), value: round(mean) });
  }
  return out;
}

export function registerTools(server, source, { now = () => new Date() } = {}) {
  const unreachable = (err) =>
    fail(`Could not read sensor data (${source.describe()}): ${err.message}. ` +
      'Check that the pipeline is running (docker compose ps).');

  // --- 1. Normal ranges -------------------------------------------------------
  server.registerTool('get_normal_ranges', {
    title: 'Normal operating ranges',
    description:
      'Returns the normal operating range for each sensor type in the terminal ' +
      `(${SENSOR_TYPES.join(', ')}), with units. Use it to judge whether a reading is abnormal.`,
    inputSchema: {
      type: z.enum(SENSOR_TYPES).optional().describe('Only this sensor type. Omit for all types.'),
    },
    annotations: { readOnlyHint: true },
  }, async ({ type }) => ok({ ranges: normalRanges(type) }));

  // --- 2. Sensor history ------------------------------------------------------
  server.registerTool('get_sensor_history', {
    title: 'Sensor history',
    description:
      'Returns one sensor\'s readings over the last N minutes, with summary statistics ' +
      '(min, max, mean, first and last value, gaps in reporting, repeated values). ' +
      'Use it to explain an alert and to tell a real event from a failing sensor. ' +
      'Real events build up over minutes and show in related sensors nearby: the result lists them under ' +
      'related_sensors (physically linked, check these) and baseline (same type elsewhere in the hall). ' +
      'A steady creep away from neighbours suggests drift, an unchanging value suggests a stuck sensor, ' +
      'a single wild reading between normal ones is a glitch, and long gaps mean the sensor went offline. ' +
      'A few missing readings are normal message loss, not a fault. ' +
      'Sensor IDs look like B-QUE-1 (hall B, security queue 1). Times are terminal local time (Singapore, UTC+8).',
    inputSchema: {
      sensor_id: z.string().describe('Sensor ID, e.g. A-TMP-2, B-QUE-1, C-LFT-1.'),
      minutes: z.number().int().min(1).max(1440).default(60)
        .describe('How far back to look, in minutes (1 to 1440). Default 60.'),
    },
    annotations: { readOnlyHint: true },
  }, async ({ sensor_id, minutes }) => {
    const id = sensor_id.trim().toUpperCase();
    if (!SENSOR_IDS.has(id)) {
      return fail(`Unknown sensor "${sensor_id}". Known sensors: ${[...SENSOR_IDS].join(', ')}.`);
    }
    const sensor = sensorById(id);

    let points;
    try { points = await source.history(id, minutes); } catch (err) { return unreachable(err); }

    const [min, max] = sensor.normal;
    const base = {
      sensor_id: id, hall: sensor.hall, type: sensor.type, zone: sensor.zone, unit: sensor.unit,
      normal_range: { min, max },
      related_sensors: relatedSensors(id),
      window: { minutes, from: local(new Date(now() - minutes * 60_000)), to: local(now()) },
    };
    if (points.length === 0) {
      return ok({ ...base, readings: 0, note: `No readings in the last ${minutes} minutes: the sensor is offline or not reporting.` });
    }

    const values = points.map((p) => p.value);
    const expected = Math.round((minutes * 60) / READING_INTERVAL_S);
    let longestGap = 0;
    for (let i = 1; i < points.length; i++) longestGap = Math.max(longestGap, (points[i].time - points[i - 1].time) / 1000);
    let repeat = 1;
    for (let i = values.length - 2; i >= 0 && values[i] === values.at(-1); i--) repeat++;
    const last = points.at(-1);

    return ok({
      ...base,
      readings: points.length,
      expected_readings: expected,
      missing_readings: Math.max(0, expected - points.length),
      summary: {
        min: Math.min(...values),
        max: Math.max(...values),
        mean: round(values.reduce((a, v) => a + v, 0) / values.length),
        first_value: values[0],
        last_value: last.value,
        last_seen: local(last.time),
        seconds_since_last_reading: Math.round((now() - last.time) / 1000),
        readings_out_of_range: values.filter((v) => v < min || v > max).length,
        longest_gap_seconds: Math.round(longestGap),
        last_value_repeated: repeat,
      },
      points: downsample(points, MAX_POINTS),
      points_note: points.length > MAX_POINTS
        ? `${points.length} readings averaged into ${Math.ceil(points.length / Math.ceil(points.length / MAX_POINTS))} points.`
        : 'All readings shown.',
    });
  });

  // --- 3. Active alerts -------------------------------------------------------
  server.registerTool('get_active_alerts', {
    title: 'Active alerts',
    description:
      'Checks the latest reading of every sensor and lists the ones that need attention right now: ' +
      `outside their normal range, lifts stopped, or offline (no reading for over ${OFFLINE_AFTER_S} seconds). ` +
      'If most of a hall goes silent at once, it is reported under network_issues: that points to a gateway or ' +
      'network problem, not many sensors failing together. ' +
      'It looks only at the latest reading, so it cannot tell a real event from a faulty sensor or a one-off glitch: ' +
      'call get_sensor_history on an alerting sensor to find out.',
    inputSchema: {
      hall: z.enum(HALLS).optional().describe('Only this hall (A, B or C). Omit for the whole terminal.'),
    },
    annotations: { readOnlyHint: true },
  }, async ({ hall }) => {
    let latest;
    try { latest = await source.latest(ALERT_LOOKBACK_MIN); } catch (err) { return unreachable(err); }

    const t = now();
    const alerts = [];
    const sensors = SENSORS.filter((s) => !hall || s.hall === hall);

    for (const s of sensors) {
      const r = latest.get(s.id);
      const where = { sensor_id: s.id, hall: s.hall, type: s.type, zone: s.zone };
      if (!r) {
        alerts.push({ ...where, alert: 'offline', detail: `No reading in the last ${ALERT_LOOKBACK_MIN} minutes.` });
        continue;
      }
      const age = Math.round((t - r.time) / 1000);
      if (age > OFFLINE_AFTER_S) {
        alerts.push({ ...where, alert: 'offline', last_value: r.value, last_seen: local(r.time), detail: `Silent for ${age} seconds.` });
        continue;
      }
      const [min, max] = s.normal;
      if (s.type === 'lift' && r.value === 0) {
        alerts.push({ ...where, alert: 'lift_stopped', value: r.value, at: local(r.time) });
      } else if (r.value > max || r.value < min) {
        const high = r.value > max;
        alerts.push({
          ...where, alert: high ? 'above_normal' : 'below_normal',
          value: r.value, unit: s.unit, normal_range: { min, max },
          by: round(high ? r.value - max : min - r.value), at: local(r.time),
        });
      }
    }

    // Many sensors in one hall silent together = the network, not the sensors.
    const network_issues = [];
    for (const h of hall ? [hall] : HALLS) {
      const inHall = SENSORS.filter((s) => s.hall === h).length;
      const silent = alerts.filter((a) => a.hall === h && a.alert === 'offline');
      if (silent.length >= Math.ceil(inHall * HALL_OUTAGE_SHARE)) {
        network_issues.push({
          hall: h, sensors_silent: silent.length, sensors_in_hall: inHall,
          detail: `Most of Hall ${h} stopped reporting at the same time. Likely a gateway or network outage, ` +
            'not individual sensor failures: check the hall gateway and network link first.',
        });
      }
    }

    return ok({
      checked_at: local(t),
      scope: hall ? `Hall ${hall}` : 'Whole terminal',
      sensors_checked: sensors.length,
      alert_count: alerts.length,
      network_issues,
      alerts,
    });
  });
}
