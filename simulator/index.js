// Terminal sensor simulator.
// Publishes one reading per sensor every INTERVAL_MS to MQTT, follows a daily
// passenger pattern, and injects faults at random (seeded, so runs repeat).
//
// Topics:
//   terminal/<hall>/<type>/<sensor_id>   readings
//   terminal/_truth/faults               fault start/end (ground truth for evals only)

const mqtt = require('mqtt');
const { buildSensors, FAULTS } = require('./sensors');

const MQTT_URL    = process.env.MQTT_URL || 'mqtt://localhost:1883';
const INTERVAL_MS = Number(process.env.INTERVAL_MS || 15000);
const FAULT_RATE  = Number(process.env.FAULT_RATE || 0.002); // chance per sensor per tick
const SEED        = Number(process.env.SEED || 42);
const TERMINAL_TZ = process.env.TERMINAL_TZ || 'Asia/Singapore';
const DRY_RUN     = process.env.DRY_RUN === '1';             // print instead of publishing
const MAX_TICKS   = Number(process.env.MAX_TICKS || 0);      // 0 = run forever

// --- Seeded random numbers (mulberry32), so a given SEED gives the same faults ---
let s = SEED >>> 0;
function rand() {
  s = (s + 0x6d2b79f5) >>> 0;
  let t = s;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}
const noise = (sd) => (rand() + rand() + rand() - 1.5) * sd * 1.4; // roughly normal
const pick = (arr) => arr[Math.floor(rand() * arr.length)];

// --- Passenger load through the day: 0 (empty) to 1 (peak) ---
function hourInTerminal(date) {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: TERMINAL_TZ, hour: 'numeric', minute: 'numeric', hourCycle: 'h23',
  }).formatToParts(date);
  const h = Number(parts.find((p) => p.type === 'hour').value);
  const m = Number(parts.find((p) => p.type === 'minute').value);
  return h + m / 60;
}
function occupancy(date) {
  const h = hourInTerminal(date);
  const bump = (centre, width) => Math.exp(-((h - centre) ** 2) / (2 * width ** 2));
  return Math.min(1, 0.1 + 0.85 * bump(8, 1.5) + 0.75 * bump(18.5, 1.8) + 0.3 * bump(13, 2));
}

// --- What a healthy sensor would read right now ---
function healthyValue(sensor, occ) {
  switch (sensor.type) {
    case 'temp':     return 22.5 + 1.2 * occ + noise(0.2);
    case 'humidity': return 50 + 6 * occ + noise(1);
    case 'co2':      return 450 + 450 * occ + noise(25);
    case 'queue':    return Math.max(0, 32 * occ + noise(3));
    case 'lift':     return 1;
  }
}

// --- Faults ---
const state = new Map(); // sensor_id -> { fault, ticksLeft, step, offset, last }

function startFault(sensor, now) {
  const fault = pick(FAULTS[sensor.type]);
  const ticks = 8 + Math.floor(rand() * 33); // 2-10 minutes at 15 s
  const drift = { temp: 0.15, humidity: 0.5, co2: 15 }[sensor.type] || 0;
  state.set(sensor.id, { fault, ticksLeft: ticks, step: drift * (rand() < 0.5 ? -1 : 1), offset: 0 });
  truth(sensor, fault, 1, now);
}

function applyFault(sensor, value, st) {
  switch (st.fault) {
    case 'spike':
      if (sensor.type === 'temp') return value + 4 + noise(0.3);
      return value * (1.8 + rand() * 0.7);
    case 'drift':
      st.offset += st.step;
      return value + st.offset;
    case 'stuck':
      return st.last ?? value;
    case 'stopped':
      return 0;
    case 'offline':
      return null; // publish nothing
  }
  return value;
}

// --- Output ---
let client = null;
function publish(topic, payload) {
  const msg = JSON.stringify(payload);
  if (DRY_RUN) console.log(topic, msg);
  else client.publish(topic, msg);
}
function truth(sensor, fault, active, now) {
  publish('terminal/_truth/faults', { sensor_id: sensor.id, fault, active, ts: now.getTime() });
}

const sensors = buildSensors();
let tick = 0;
const lastValue = new Map();

function step() {
  const now = new Date();
  const occ = occupancy(now);

  for (const sensor of sensors) {
    let st = state.get(sensor.id);
    if (!st && rand() < FAULT_RATE) {
      startFault(sensor, now);
      st = state.get(sensor.id);
    }

    let value = healthyValue(sensor, occ);
    if (st) {
      st.last = lastValue.get(sensor.id);
      value = applyFault(sensor, value, st);
      if (--st.ticksLeft <= 0) {
        state.delete(sensor.id);
        truth(sensor, st.fault, 0, now);
      }
    }
    if (value === null) continue;

    value = sensor.type === 'queue' || sensor.type === 'lift'
      ? Math.round(value)
      : Math.round(value * 10) / 10;
    lastValue.set(sensor.id, value);

    publish(`terminal/${sensor.hall}/${sensor.type}/${sensor.id}`, {
      sensor_id: sensor.id,
      hall: sensor.hall,
      type: sensor.type,
      zone: sensor.zone,
      unit: sensor.unit,
      value,
      ts: now.getTime(),
    });
  }

  tick++;
  if (tick % 20 === 0 || DRY_RUN) {
    console.error(`[sim] tick ${tick}  occupancy ${occ.toFixed(2)}  active faults ${state.size}`);
  }
  if (MAX_TICKS && tick >= MAX_TICKS) shutdown();
}

let timer = null;
function start() {
  console.error(`[sim] ${sensors.length} sensors, every ${INTERVAL_MS} ms, fault rate ${FAULT_RATE}, seed ${SEED}`);
  step();
  timer = setInterval(step, INTERVAL_MS);
}
function shutdown() {
  clearInterval(timer);
  if (client) client.end(false, () => process.exit(0));
  else process.exit(0);
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

if (DRY_RUN) {
  start();
} else {
  client = mqtt.connect(MQTT_URL, { clientId: `terminal-sim-${process.pid}`, reconnectPeriod: 2000 });
  client.once('connect', () => { console.error(`[sim] connected to ${MQTT_URL}`); start(); });
  client.on('error', (err) => console.error('[sim] mqtt error:', err.message));
}
