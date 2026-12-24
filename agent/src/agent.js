// The agent loop:
//   1. send the question and the tool list to the model
//   2. if the model asks for tools, run them on the MCP server and send back the results
//   3. repeat until the model answers in plain text (or MAX_STEPS is reached)

import { SYSTEM_PROMPT } from './prompt.js';

const MAX_STEPS = 10;

// MCP describes tool inputs as JSON Schema; some providers (Gemini) accept only a subset.
function cleanSchema(schema) {
  if (Array.isArray(schema)) return schema.map(cleanSchema);
  if (!schema || typeof schema !== 'object') return schema;
  const out = {};
  for (const [k, v] of Object.entries(schema)) {
    if (['$schema', 'additionalProperties', 'default', 'exclusiveMinimum', 'exclusiveMaximum'].includes(k)) continue;
    out[k] = cleanSchema(v);
  }
  return out;
}

export async function toolsForModel(mcp) {
  const { tools } = await mcp.listTools();
  return tools.map((t) => ({
    type: 'function',
    function: { name: t.name, description: t.description, parameters: cleanSchema(t.inputSchema) },
  }));
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Free tiers limit requests per minute (429) and models get overloaded (503).
// Wait and retry; if a model stays unavailable, switch to the next one.
const BUSY = new Set([500, 502, 503, 504]);
async function chat(llm, request, log, sleepFn = sleep) {
  for (let attempt = 1; ; attempt++) {
    try {
      return await llm.client.chat.completions.create({ ...request, model: llm.model });
    } catch (err) {
      const busy = BUSY.has(err.status);
      if (busy && attempt > 2 && llm.fallbacks?.length) {
        const next = llm.fallbacks.shift();
        log(`  ${llm.model} is still unavailable; switching to ${next}`);
        llm.model = next;
        attempt = 0;
        continue;
      }
      if ((err.status === 429 || busy) && attempt <= 3) {
        const wait = (err.status === 429 ? 20 : 10) * attempt;
        log(`  ${err.status === 429 ? 'rate-limited' : `${llm.model} busy (${err.status})`}; waiting ${wait}s (attempt ${attempt}/3)`);
        await sleepFn(wait * 1000);
        continue;
      }
      throw err;
    }
  }
}

export async function runAgent({ question, llm, mcp, log = () => {}, sleepFn = sleep }) {
  const tools = await toolsForModel(mcp);
  const messages = [
    { role: 'system', content: SYSTEM_PROMPT },
    { role: 'user', content: question },
  ];
  const trace = [];
  const usage = { input_tokens: 0, output_tokens: 0, model_calls: 0 };
  const started = Date.now();

  for (let step = 1; step <= MAX_STEPS; step++) {
    const res = await chat(llm, { messages, tools, temperature: 0.2 }, log, sleepFn);
    usage.model_calls++;
    usage.input_tokens += res.usage?.prompt_tokens || 0;
    usage.output_tokens += res.usage?.completion_tokens || 0;

    const msg = res.choices[0].message;
    const calls = msg.tool_calls || [];
    if (calls.length === 0) {
      return { answer: msg.content?.trim() || '(no answer)', trace, usage, model: llm.model, seconds: (Date.now() - started) / 1000 };
    }

    messages.push({ role: 'assistant', content: msg.content || null, tool_calls: calls });
    for (const call of calls) {
      let args = {};
      try { args = JSON.parse(call.function.arguments || '{}'); } catch { /* bad JSON: send an empty call */ }
      log(`  → ${call.function.name}(${JSON.stringify(args)})`);
      let text;
      try {
        const result = await mcp.callTool({ name: call.function.name, arguments: args });
        text = result.content.map((c) => c.text ?? '').join('\n');
        if (result.isError) text = `TOOL ERROR: ${text}`;
      } catch (err) {
        text = `TOOL ERROR: ${err.message}`;
      }
      trace.push({ tool: call.function.name, args, error: text.startsWith('TOOL ERROR') });
      messages.push({ role: 'tool', tool_call_id: call.id, content: text });
    }
  }
  return {
    answer: `Stopped after ${MAX_STEPS} steps without a final answer. Tools called: ${trace.map((t) => t.tool).join(', ')}.`,
    trace, usage, seconds: (Date.now() - started) / 1000,
  };
}
