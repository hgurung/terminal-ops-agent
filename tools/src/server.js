// MCP server over stdio. An AI client (MCP Inspector, Claude, or our own agent
// later) starts this process and talks to it through stdin/stdout.
// Never print to stdout here: it would corrupt the protocol. Log with console.error.

import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { createInfluxSource } from './influx.js';
import { registerTools } from './tools.js';

// Reads the project's .env (one folder up), the same file docker compose uses.
dotenv.config({ path: fileURLToPath(new URL('../../.env', import.meta.url)), quiet: true });

const config = {
  url: process.env.INFLUX_URL || 'http://localhost:8087',
  token: process.env.INFLUX_TOKEN,
  org: process.env.INFLUX_ORG,
  bucket: process.env.INFLUX_BUCKET,
};
const missing = Object.entries(config).filter(([, v]) => !v).map(([k]) => k);
if (missing.length) {
  console.error(`[tools] missing settings: ${missing.join(', ')}. Check the project .env file.`);
  process.exit(1);
}

const server = new McpServer({ name: 'terminal-ops-tools', version: '0.1.0' });
registerTools(server, createInfluxSource(config));
await server.connect(new StdioServerTransport());
console.error(`[tools] ready, reading from ${config.url}`);
