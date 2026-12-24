// Ask the agent a question from the terminal:
//   npm run ask -- "What's going on in Hall B?"
//   npm run models          (lists the models your key can use)

import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { createLLM, pickGeminiModel, rankGeminiModels } from './llm.js';
import { runAgent } from './agent.js';

const root = (p) => fileURLToPath(new URL(`../../${p}`, import.meta.url));
dotenv.config({ path: root('.env'), quiet: true });

const args = process.argv.slice(2);
const log = (s) => console.error(s);

let llm;
try { llm = createLLM(); } catch (err) { log(`✗ ${err.message}`); process.exit(1); }

if (args[0] === '--models') {
  const ids = await llm.listModels();
  console.log(ids.join('\n'));
  if (llm.provider === 'gemini') log(`\nAuto-pick order: ${rankGeminiModels(ids).join(' → ') || '(none found)'}`);
  process.exit(0);
}

const question = args.join(' ').trim();
if (!question) {
  log('Usage: npm run ask -- "your question"');
  process.exit(1);
}

if (!llm.model && llm.provider === 'gemini') {
  const ranked = rankGeminiModels(await llm.listModels());
  if (!ranked.length) { log('✗ No Gemini Flash model found for this key. Run: npm run models'); process.exit(1); }
  [llm.model, ...llm.fallbacks] = ranked;
}

// Start the tool server (milestone 3) as a child process and connect to it over MCP.
const mcp = new Client({ name: 'terminal-ops-agent', version: '0.1.0' });
const transport = new StdioClientTransport({
  command: 'node', args: [root('tools/src/server.js')], env: { ...process.env }, stderr: 'pipe',
});
let toolLog = '';
transport.stderr?.on('data', (d) => { toolLog += d; });
try {
  await mcp.connect(transport);
} catch (err) {
  log(`✗ Could not start the tool server: ${toolLog.trim() || err.message}`);
  process.exit(1);
}

log(`Asking ${llm.provider} / ${llm.model}…`);
try {
  const r = await runAgent({ question, llm, mcp, log });
  console.log(`\n${r.answer}\n`);
  log(`— ${r.model}: ${r.trace.length} tool calls, ${r.usage.model_calls} model calls, ` +
    `${r.usage.input_tokens.toLocaleString()} input + ${r.usage.output_tokens.toLocaleString()} output tokens, ${r.seconds.toFixed(1)}s`);
} catch (err) {
  const hint = err.status === 404 ? ` Model "${llm.model}" not available: run npm run models and set ${llm.modelVar} in .env.`
    : err.status === 429 ? ' Free-tier limit reached: wait a minute, or try again later today.'
    : [500, 502, 503, 504].includes(err.status) ? ' The provider is overloaded right now: try again in a few minutes.'
    : err.status === 400 ? ' The provider rejected the request; paste this error to Claude.'
    : err.code === 'ECONNREFUSED' ? ' Cannot reach the model. For Ollama, is it running?'
    : '';
  log(`✗ ${err.status ? `${err.status} ` : ''}${err.message}.${hint}`);
  process.exitCode = 1;
} finally {
  await mcp.close();
}
