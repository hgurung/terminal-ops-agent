// Tests the agent loop with no API key and no Docker:
//   - the real tools (from ../tools) on fake data with a planted crowd build-up in Hall B
//   - a scripted stand-in for the AI model that calls tools the way a real model would
// Run: npm test

import assert from 'node:assert/strict';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { registerTools } from '../../tools/src/tools.js';
import { SENSORS } from '../../tools/src/catalog.js';
import { runAgent, toolsForModel } from '../src/agent.js';
import { pickGeminiModel, rankGeminiModels } from '../src/llm.js';

const NOW = new Date('2026-12-23T13:13:00Z'); // 21:13 in Singapore

// 30 minutes of normal data; from 21:09 CO2 and temperature at B check-in rise together.
const data = new Map();
for (const s of SENSORS) {
  const pts = [];
  for (let i = 120; i >= 0; i--) {
    const time = new Date(NOW - i * 15_000);
    const ramp = Math.min(1, Math.max(0, (16 - i) / 8)); // last 4 minutes, built up over 2
    let value = s.type === 'lift' ? 1 : (s.normal[0] + s.normal[1]) / 2;
    if (s.id === 'B-CO2-2') value = 630 + 520 * ramp;
    if (s.id === 'B-TMP-3') value = 23.0 + 1.4 * ramp;
    pts.push({ time, value: Math.round(value * 10) / 10 });
  }
  data.set(s.id, pts);
}
const source = {
  describe: () => 'fake data',
  history: async (id, minutes) => data.get(id).filter((p) => p.time >= NOW - minutes * 60_000),
  latest: async () => new Map([...data].map(([id, p]) => [id, p.at(-1)])),
};
const server = new McpServer({ name: 'tools', version: '0' });
registerTools(server, source, { now: () => NOW });
const mcp = new Client({ name: 'agent-test', version: '0' });
const [a, b] = InMemoryTransport.createLinkedPair();
await Promise.all([server.connect(a), mcp.connect(b)]);

// Tool schemas are cleaned for strict providers
const tools = await toolsForModel(mcp);
assert.equal(tools.length, 3);
assert.ok(!JSON.stringify(tools).includes('$schema'));
assert.ok(!JSON.stringify(tools).includes('additionalProperties'));
console.log('✓ 3 tools converted to the model format, schemas cleaned');

// A scripted "model": alerts -> history of the alerting sensor -> its related sensor -> answer.
const seen = [];
const script = [
  () => ({ tool_calls: [{ id: 'c1', type: 'function', function: { name: 'get_active_alerts', arguments: '{}' } }] }),
  () => ({ tool_calls: [{ id: 'c2', type: 'function', function: { name: 'get_sensor_history', arguments: '{"sensor_id":"B-CO2-2","minutes":30}' } }] }),
  () => ({ tool_calls: [{ id: 'c3', type: 'function', function: { name: 'get_sensor_history', arguments: '{"sensor_id":"B-TMP-3","minutes":30}' } }] }),
  (messages) => {
    const results = messages.filter((m) => m.role === 'tool').map((m) => JSON.parse(m.content));
    const co2 = results.find((x) => x.sensor_id === 'B-CO2-2');
    const tmp = results.find((x) => x.sensor_id === 'B-TMP-3');
    return { content: `**B-CO2-2 (B, checkin): REAL EVENT** CO2 ${co2.summary?.last_value}, temperature ${tmp.summary.last_value}.` };
  },
];
const fakeLLM = {
  provider: 'fake', model: 'scripted',
  client: { chat: { completions: { create: async (req) => {
    seen.push({ ...req, messages: [...req.messages] }); // snapshot: the agent keeps appending to the same array
    const step = script[seen.length - 1](req.messages);
    return { choices: [{ message: { role: 'assistant', content: step.content ?? null, tool_calls: step.tool_calls } }],
      usage: { prompt_tokens: 1000, completion_tokens: 50 } };
  } } } },
};

const r = await runAgent({ question: "What's going on in Hall B?", llm: fakeLLM, mcp });

// The alert the model received names the planted sensor
const alertsResult = JSON.parse(seen[1].messages.at(-1).content);
assert.deepEqual(alertsResult.alerts.map((x) => x.sensor_id), ['B-CO2-2']);
console.log('✓ get_active_alerts result reached the model: B-CO2-2 above normal');

// The temperature never crossed its range, so only the related-sensor check reveals it
assert.equal(alertsResult.alerts.some((x) => x.sensor_id === 'B-TMP-3'), false);
const tmpResult = JSON.parse(seen[3].messages.at(-1).content);
assert.equal(tmpResult.summary.readings_out_of_range, 0);
assert.ok(tmpResult.summary.last_value > 24);
console.log('✓ related sensor B-TMP-3 checked: rose to', tmpResult.summary.last_value, 'without alerting');

// Loop bookkeeping
assert.deepEqual(r.trace.map((t) => t.tool), ['get_active_alerts', 'get_sensor_history', 'get_sensor_history']);
assert.equal(r.usage.model_calls, 4);
assert.equal(r.usage.input_tokens, 4000);
assert.match(r.answer, /REAL EVENT/);
assert.match(r.answer, /1150/);
console.log('✓ agent loop: 3 tool calls, 4 model calls, final answer uses real tool values');

// The system prompt carries the rules learned by hand
assert.match(seen[0].messages[0].content, /RELATED sensor/);
assert.match(seen[0].messages[0].content, /network_issues/);
assert.match(seen[0].messages[0].content, /never guess a related sensor/);
const co2Result = JSON.parse(seen[2].messages.at(-1).content);
assert.equal(co2Result.related_sensors.related[0].sensor_id, 'B-TMP-3');
console.log('✓ system prompt includes the related-sensor and network rules');

// A tool error is passed to the model, not thrown
const badScript = [
  () => ({ tool_calls: [{ id: 'x', type: 'function', function: { name: 'get_sensor_history', arguments: '{"sensor_id":"Z-NOPE-1"}' } }] }),
  (m) => ({ content: m.at(-1).content.startsWith('TOOL ERROR') ? 'reported the error' : 'missed it' }),
];
let n = 0;
const badLLM = { ...fakeLLM, client: { chat: { completions: { create: async (req) => {
  const step = badScript[n++](req.messages);
  return { choices: [{ message: { role: 'assistant', content: step.content ?? null, tool_calls: step.tool_calls } }] };
} } } } };
const r2 = await runAgent({ question: 'Check Z-NOPE-1', llm: badLLM, mcp });
assert.equal(r2.answer, 'reported the error');
assert.equal(r2.trace[0].error, true);
console.log('✓ a tool error is shown to the model instead of crashing');

// Model auto-pick for Gemini
assert.equal(pickGeminiModel(['gemini-2.0-flash', 'gemini-2.5-flash', 'gemini-2.5-flash-lite', 'gemini-2.5-pro', 'gemini-2.5-flash-image']), 'gemini-2.5-flash-lite');
assert.equal(pickGeminiModel(['gemma-3-27b-it']), null);
assert.deepEqual(rankGeminiModels(['gemini-2.5-flash-lite', 'gemini-2.5-flash', 'gemini-3.0-flash', 'gemini-2.5-pro']),
  ['gemini-2.5-flash-lite', 'gemini-3.0-flash', 'gemini-2.5-flash']);
console.log('✓ Gemini model auto-pick starts with Flash-Lite, then the newest Flash models');

// An overloaded model (503) is retried, then the agent switches to the next model
let calls = [];
const busyLLM = { provider: 'gemini', model: 'gemini-3.0-flash', fallbacks: ['gemini-2.5-flash'],
  client: { chat: { completions: { create: async (req) => {
    calls.push(req.model);
    if (req.model === 'gemini-3.0-flash') { const e = new Error('high demand'); e.status = 503; throw e; }
    return { choices: [{ message: { role: 'assistant', content: 'answered' } }] };
  } } } } };
const msgs = [];
const r3 = await runAgent({ question: 'hi', llm: busyLLM, mcp, log: (s) => msgs.push(s), sleepFn: async () => {} });
assert.equal(r3.answer, 'answered');
assert.equal(r3.model, 'gemini-2.5-flash');
assert.deepEqual(calls, ['gemini-3.0-flash', 'gemini-3.0-flash', 'gemini-3.0-flash', 'gemini-2.5-flash']);
assert.ok(msgs.some((m) => m.includes('switching to gemini-2.5-flash')));
console.log('✓ an overloaded model is retried, then the agent switches to the next one');

console.log('\nAll checks passed.');
process.exit(0);
