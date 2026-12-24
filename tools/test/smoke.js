// Tests the three tools without Docker or InfluxDB: a fake data source with
// known problems planted in it, and a real MCP client talking to the server.
// Run: npm test

import assert from 'node:assert/strict';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { registerTools } from '../src/tools.js';
import { SENSORS } from '../src/catalog.js';

const NOW = new Date('2026-12-23T06:05:00Z'); // 14:05 in Singapore

// 60 minutes of readings every 15 s, with four planted problems.
const data = new Map();
for (const s of SENSORS) {
  const pts = [];
  for (let i = 240; i >= 0; i--) {
    const time = new Date(NOW - i * 15_000);
    const mid = (s.normal[0] + s.normal[1]) / 2;
    let value = s.type === 'lift' ? 1 : Math.round((mid + Math.sin(i / 7)) * 10) / 10;
    if (s.id === 'B-QUE-1' && i < 20) value = 62;                 // queue surge
    if (s.id === 'A-LFT-2' && i < 8) value = 0;                   // lift stopped
    if (s.id === 'C-TMP-3' && i < 40) value = 23.4;               // stuck sensor
    if (s.id === 'A-CO2-1' && i < 12) continue;                   // offline for 3 minutes
    pts.push({ time, value });
  }
  data.set(s.id, pts);
}
const fakeSource = {
  describe: () => 'fake data',
  history: async (id, minutes) => data.get(id).filter((p) => p.time >= NOW - minutes * 60_000),
  latest: async () => new Map([...data].filter(([, p]) => p.length).map(([id, p]) => [id, p.at(-1)])),
};

const server = new McpServer({ name: 'test', version: '0' });
registerTools(server, fakeSource, { now: () => NOW });
const client = new Client({ name: 'smoke', version: '0' });
const [a, b] = InMemoryTransport.createLinkedPair();
await Promise.all([server.connect(a), client.connect(b)]);

const call = async (name, args = {}) => {
  const res = await client.callTool({ name, arguments: args });
  return { ...res, json: res.isError ? null : JSON.parse(res.content[0].text) };
};

// The tools are listed with their descriptions
const { tools } = await client.listTools();
assert.deepEqual(tools.map((t) => t.name).sort(), ['get_active_alerts', 'get_normal_ranges', 'get_sensor_history']);
console.log('✓ 3 tools listed');

// Normal ranges
const ranges = await call('get_normal_ranges', { type: 'queue' });
assert.deepEqual(ranges.json.ranges[0], { type: 'queue', unit: 'people', min: 0, max: 40, note: ranges.json.ranges[0].note });
console.log('✓ get_normal_ranges');

// Active alerts: exactly the three planted live problems
const alerts = await call('get_active_alerts');
const found = Object.fromEntries(alerts.json.alerts.map((x) => [x.sensor_id, x.alert]));
assert.deepEqual(found, { 'A-CO2-1': 'offline', 'A-LFT-2': 'lift_stopped', 'B-QUE-1': 'above_normal' });
assert.equal(alerts.json.checked_at, '2026-12-23 14:05:00');
console.log('✓ get_active_alerts finds the queue surge, the stopped lift and the offline sensor', alerts.json.alert_count);

const hallB = await call('get_active_alerts', { hall: 'B' });
assert.equal(hallB.json.alert_count, 1);
console.log('✓ get_active_alerts filters by hall');

// History: the stuck sensor shows a long run of identical values
const stuck = await call('get_sensor_history', { sensor_id: 'c-tmp-3', minutes: 30 });
assert.equal(stuck.json.sensor_id, 'C-TMP-3');
assert.ok(stuck.json.summary.last_value_repeated >= 40, 'stuck run detected');
assert.ok(stuck.json.points.length <= 60);
console.log('✓ get_sensor_history: stuck sensor repeated', stuck.json.summary.last_value_repeated, 'times');

// History: the offline sensor shows its silence
const off = await call('get_sensor_history', { sensor_id: 'A-CO2-1', minutes: 60 });
assert.ok(off.json.summary.seconds_since_last_reading >= 180);
console.log('✓ get_sensor_history: offline sensor silent for', off.json.summary.seconds_since_last_reading, 's');

// Bad input is refused with a helpful message, not a crash
const bad = await call('get_sensor_history', { sensor_id: 'Z-XXX-9' });
assert.equal(bad.isError, true);
assert.match(bad.content[0].text, /Unknown sensor/);
const tooLong = await call('get_sensor_history', { sensor_id: 'A-TMP-1', minutes: 99999 });
assert.equal(tooLong.isError, true);
console.log('✓ bad sensor IDs and windows are refused');

// History lists the related sensors to check (the agent cannot guess them)
const co2 = await call('get_sensor_history', { sensor_id: 'B-CO2-2', minutes: 10 });
assert.deepEqual(co2.json.related_sensors.related.map((x) => x.sensor_id), ['B-TMP-3', 'B-HUM-2']);
const gate2 = await call('get_sensor_history', { sensor_id: 'B-TMP-2', minutes: 10 });
assert.deepEqual(gate2.json.related_sensors.related.map((x) => x.sensor_id), ['B-CO2-1']);
const lane = await call('get_sensor_history', { sensor_id: 'A-QUE-1', minutes: 10 });
assert.deepEqual(lane.json.related_sensors.related.map((x) => x.sensor_id), ['A-QUE-2', 'A-CO2-2']);
console.log('✓ get_sensor_history lists related sensors (B-CO2-2 → B-TMP-3)');

// History reports missing readings (offline sensor lost its last 12)
assert.ok(off.json.missing_readings >= 11 && off.json.missing_readings <= 12);
console.log('✓ get_sensor_history counts missing readings:', off.json.missing_readings);

// A whole hall going silent is reported as a network issue, not 13 sensor failures
const hallCSilent = {
  describe: () => 'fake data',
  latest: async () => new Map([...data].filter(([id, p]) => !id.startsWith('C-') && p.length).map(([id, p]) => [id, p.at(-1)])),
};
const s3 = new McpServer({ name: 'outage', version: '0' });
registerTools(s3, hallCSilent, { now: () => NOW });
const c3 = new Client({ name: 'smoke3', version: '0' });
const [a3, b3] = InMemoryTransport.createLinkedPair();
await Promise.all([s3.connect(a3), c3.connect(b3)]);
const outage = JSON.parse((await c3.callTool({ name: 'get_active_alerts', arguments: {} })).content[0].text);
assert.equal(outage.network_issues.length, 1);
assert.equal(outage.network_issues[0].hall, 'C');
assert.equal(outage.network_issues[0].sensors_silent, 13);
assert.equal(alerts.json.network_issues.length, 0, 'one offline sensor is not a network issue');
console.log('✓ a whole hall going silent is flagged as a network issue');

// A database failure is reported, not thrown
const broken = new McpServer({ name: 'broken', version: '0' });
registerTools(broken, { describe: () => 'down db', latest: async () => { throw new Error('connection refused'); } });
const c2 = new Client({ name: 'smoke2', version: '0' });
const [a2, b2] = InMemoryTransport.createLinkedPair();
await Promise.all([broken.connect(a2), c2.connect(b2)]);
const down = await c2.callTool({ name: 'get_active_alerts', arguments: {} });
assert.equal(down.isError, true);
assert.match(down.content[0].text, /docker compose ps/);
console.log('✓ a database outage returns a clear error');

console.log('\nAll checks passed.');
process.exit(0);
