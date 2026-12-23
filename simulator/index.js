// Terminal sensor simulator.
// Publishes one reading per sensor every INTERVAL_MS to MQTT, follows a daily
// passenger pattern, and injects the problems real IoT data has (seeded, so runs repeat):
//
//   real_event      something is really happening. Builds up over minutes and shows in
//                   related sensors: hot_zone, crowd_buildup, queue_surge, lift_stopped
//   sensor_fault    one sensor is lying: drift, stuck, offline
//   glitch          a single wild reading, then back to normal (noise, not an incident)
//   network         gateway_outage: every sensor in one hall goes silent at once
//   (dropped)       a single reading lost in transit; not recorded, just like real life
//
// Topics:
//   terminal/<hall>/<type>/<sensor_id>   readings
//   terminal/_truth/faults               start/end of every problem (answer key for evals only)

const mqtt = require('mqtt');
const { buildSensors, FAULTS } = require('./sensors');

const MQTT_URL      = process.env.MQTT_URL || 'mqtt://localhost:1883';
const INTERVAL_MS   = Number(process.env.INTERVAL_MS || 15000);
const EVENT_RATE    = Number(process.env.EVENT_RATE || 0.008);     // real events, chance per hall per tick
const FAULT_RATE    = Number(process.env.FAULT_RATE || 0.0015);    // sensor faults, per sensor per tick
const GLITCH_RATE   = Number(process.env.GLITCH_RATE || 0.0005);   // one-off bad readings, per sensor per tick
const DROP_RATE     = Number(process.env.DROP_RATE || 0.01);       // lost messages, per reading
const GATEWAY_RATE  = Number(process.env.GATEWAY_RATE || 0.0007);  // hall-wide outages, per hall per tick
const SEED          = Number(process.env.SEED || 42);
const TERMINAL_TZ   = process.env.TERMINAL_TZ || 'Asia/Singapore';
const DRY_RUN       = process.env.DRY_RUN === '1';                 // print instead of publishing
const MAX_TICKS     = Number(process.env.MAX_TICKS || 0);          // 0 = run forever
const START_TIME    = process.env.START_TIME ? Date.parse(process.env.START_TIME) : null; // dry runs: fake clock

// --- Seeded random numbers (mulberry32), so a given SEED gives the same problems ---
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
const between = (lo, hi) => lo + Math.floor(rand() * (hi - lo + 1));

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

const sensors = buildSensors();
const byId = new Map(sensors.map((x) => [x.id, x]));
const HALLS = [...new Set(sensors.map((x) => x.hall))];
const find = (hall, type, zone) => sensors.find((x) => x.hall === hall && x.type === type && x.zone === zone);
const ofType = (hall, type) => sensors.filter((x) => x.hall === hall && x.type === type);

// Which CO2 sensor sits nearest each temperature zone (gate-2 has none of its own).
const CO2_NEAR = { 'gate-1': 'gate-1', 'gate-2': 'gate-1', checkin: 'checkin', retail: 'retail' };

// --- Output ---
let client = null;
function publish(topic, payload) {
  const msg = JSON.stringify(payload);
  if (DRY_RUN) console.log(topic, msg);
  else client.publish(topic, msg);
}
let nextId = 1;
function truth(p, active, now) {
  publish('terminal/_truth/faults', {
    incident_id: p.id, kind: p.kind, fault: p.fault, hall: p.hall,
    sensor_id: p.sensorId, sensors: p.sensorIds.join(','), active, ts: now.getTime(),
  });
}

// --- Real events: build up, hold, ease off, and move related sensors together ---
// Each target changes a sensor by `add` or by a factor `mul`, scaled by the envelope.
function newRealEvent(hall) {
  const kind = pick(['hot_zone', 'crowd_buildup', 'queue_surge', 'lift_stopped']);
  let targets;
  if (kind === 'hot_zone') {                                  // e.g. a failed air-con unit
    const t = pick(ofType(hall, 'temp'));
    targets = [
      { sensor: t, add: 3.5 + rand() },
      { sensor: find(hall, 'co2', CO2_NEAR[t.zone]), add: 120 + 80 * rand() },
    ];
  } else if (kind === 'crowd_buildup') {                      // a delayed flight fills a gate
    const c = pick(ofType(hall, 'co2'));
    const temps = ofType(hall, 'temp').filter((t) => CO2_NEAR[t.zone] === c.zone);
    targets = [{ sensor: c, add: 450 + 150 * rand() }, ...temps.map((t, i) => ({ sensor: t, add: i === 0 ? 1.5 : 1.0 }))];
  } else if (kind === 'queue_surge') {                        // a security lane slows down
    const [lane, other] = rand() < 0.5 ? ofType(hall, 'queue') : ofType(hall, 'queue').reverse();
    targets = [
      { sensor: lane, mul: 2.0 + 0.5 * rand() },
      { sensor: other, mul: 1.3 + 0.2 * rand() },
      { sensor: find(hall, 'co2', 'checkin'), add: 120 + 60 * rand() },
    ];
  } else {                                                    // lifts really do stop instantly
    targets = [{ sensor: pick(ofType(hall, 'lift')), set: 0 }];
  }
  const total = kind === 'lift_stopped' ? between(8, 40) : between(16, 48); // 2-12 minutes
  return {
    id: `E${nextId++}`, kind: 'real_event', fault: kind, hall, targets, total, elapsed: 0,
    sensorId: targets[0].sensor.id, sensorIds: targets.map((x) => x.sensor.id),
  };
}
// 0 -> 1 over the first quarter, hold, 1 -> 0 over the last fifth. Lifts: on/off.
function envelope(e) {
  if (e.fault === 'lift_stopped') return 1;
  const p = (e.elapsed + 1) / e.total;
  return Math.max(0, Math.min(1, p / 0.25, (1 - p) / 0.2 + 0.05));
}

// --- Sensor faults: one sensor misbehaves, nothing around it changes ---
function newSensorFault(sensor) {
  const fault = pick(FAULTS[sensor.type].filter((f) => ['drift', 'stuck', 'offline'].includes(f)));
  const step = { temp: 0.15, humidity: 0.5, co2: 15, queue: 0.4 }[sensor.type] || 0;
  return {
    id: `F${nextId++}`, kind: 'sensor_fault', fault, hall: sensor.hall, sensorId: sensor.id, sensorIds: [sensor.id],
    ticksLeft: between(8, 40), step: step * (rand() < 0.5 ? -1 : 1), offset: 0,
  };
}

// A single wild reading: what a loose connector or electrical noise looks like.
function glitchValue(sensor, value) {
  switch (sensor.type) {
    case 'temp':     return value + (rand() < 0.5 ? -1 : 1) * (5 + 4 * rand());
    case 'humidity': return rand() < 0.5 ? 0 : 99.9;
    case 'co2':      return rand() < 0.5 ? 0 : value * (2.5 + rand());
    case 'queue':    return rand() < 0.5 ? 0 : value * 3 + 20;
    case 'lift':     return 0;
  }
}

const events = [];              // active real events
const faults = new Map();       // sensor_id -> active sensor fault
const outages = new Map();      // hall -> active gateway outage
const lastValue = new Map();
let tick = 0;
const counts = { real_event: 0, sensor_fault: 0, glitch: 0, network: 0, dropped: 0 };

function clockNow() {
  return START_TIME ? new Date(START_TIME + tick * 15000) : new Date(); // fake clock: 15 s per tick
}

function step() {
  const now = clockNow();
  const occ = occupancy(now);

  // 1. Start and end problems
  for (const hall of HALLS) {
    if (!outages.has(hall) && rand() < GATEWAY_RATE) {
      const o = { id: `N${nextId++}`, kind: 'network', fault: 'gateway_outage', hall,
        sensorId: `${hall}-GATEWAY`, sensorIds: sensors.filter((x) => x.hall === hall).map((x) => x.id),
        ticksLeft: between(4, 20) };
      outages.set(hall, o); counts.network++; truth(o, 1, now);
    }
    if (rand() < EVENT_RATE && events.filter((e) => e.hall === hall).length < 1) {
      const e = newRealEvent(hall);
      events.push(e); counts.real_event++; truth(e, 1, now);
    }
  }
  for (const sensor of sensors) {
    if (!faults.has(sensor.id) && rand() < FAULT_RATE) {
      const f = newSensorFault(sensor);
      faults.set(sensor.id, f); counts.sensor_fault++; truth(f, 1, now);
    }
  }

  // 2. Work out every sensor's value
  const effects = new Map();     // sensor_id -> { add, mul, set }
  for (const e of events) {
    const env = envelope(e);
    for (const t of e.targets) {
      const fx = effects.get(t.sensor.id) || { add: 0, mul: 1, set: null };
      if (t.add) fx.add += t.add * env;
      if (t.mul) fx.mul *= 1 + (t.mul - 1) * env;
      if (t.set !== undefined) fx.set = t.set;
      effects.set(t.sensor.id, fx);
    }
  }

  for (const sensor of sensors) {
    let value = healthyValue(sensor, occ);
    const fx = effects.get(sensor.id);
    if (fx) value = fx.set !== null ? fx.set : value * fx.mul + fx.add;

    const f = faults.get(sensor.id);
    if (f) {
      if (f.fault === 'drift') { f.offset += f.step; value += f.offset; }
      if (f.fault === 'stuck') value = lastValue.get(sensor.id) ?? value;
      if (f.fault === 'offline') value = null;
      if (--f.ticksLeft <= 0) { faults.delete(sensor.id); truth(f, 0, now); }
    }
    if (value !== null && !f && rand() < GLITCH_RATE) {
      const g = { id: `G${nextId++}`, kind: 'glitch', fault: 'glitch', hall: sensor.hall, sensorId: sensor.id, sensorIds: [sensor.id] };
      value = glitchValue(sensor, value); counts.glitch++;
      truth(g, 1, now); truth(g, 0, now);
    }

    if (value === null) continue;                        // sensor offline
    if (outages.has(sensor.hall)) continue;              // gateway down: nothing gets through
    if (rand() < DROP_RATE) { counts.dropped++; continue; } // lost in transit

    value = sensor.type === 'queue' || sensor.type === 'lift'
      ? Math.max(0, Math.round(value))
      : Math.max(0, Math.round(value * 10) / 10);
    if (!f || f.fault !== 'stuck') lastValue.set(sensor.id, value);

    publish(`terminal/${sensor.hall}/${sensor.type}/${sensor.id}`, {
      sensor_id: sensor.id, hall: sensor.hall, type: sensor.type, zone: sensor.zone,
      unit: sensor.unit, value, ts: now.getTime(),
    });
  }

  // 3. Advance and close problems
  for (let i = events.length - 1; i >= 0; i--) {
    const e = events[i];
    if (++e.elapsed >= e.total) { events.splice(i, 1); truth(e, 0, now); }
  }
  for (const [hall, o] of outages) {
    if (--o.ticksLeft <= 0) { outages.delete(hall); truth(o, 0, now); }
  }

  tick++;
  if (tick % 20 === 0) {
    console.error(`[sim] tick ${tick}  occupancy ${occ.toFixed(2)}  active: ${events.length} events, ${faults.size} faults, ${outages.size} outages`);
  }
  if (MAX_TICKS && tick >= MAX_TICKS) shutdown();
}

let timer = null;
function start() {
  console.error(`[sim] ${sensors.length} sensors, every ${INTERVAL_MS} ms, seed ${SEED}`);
  step();
  timer = setInterval(step, INTERVAL_MS);
}
function shutdown() {
  clearInterval(timer);
  console.error('[sim] totals', JSON.stringify(counts));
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
