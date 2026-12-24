// One client for every provider: Gemini, Ollama and OpenAI all speak the
// OpenAI chat-completions format. Switch provider with LLM_PROVIDER in .env.

import OpenAI from 'openai';

const PROVIDERS = {
  gemini: {
    baseURL: 'https://generativelanguage.googleapis.com/v1beta/openai/',
    keyVar: 'GEMINI_API_KEY',
    modelVar: 'GEMINI_MODEL',
  },
  ollama: {
    baseURL: process.env.OLLAMA_URL || 'http://localhost:11434/v1',
    keyVar: null, // runs on your Mac, no key
    modelVar: 'OLLAMA_MODEL',
    defaultModel: 'qwen3:8b',
  },
  openai: {
    baseURL: undefined,
    keyVar: 'OPENAI_API_KEY',
    modelVar: 'OPENAI_MODEL',
    defaultModel: 'gpt-4.1-mini',
  },
};

export function createLLM(env = process.env) {
  const name = (env.LLM_PROVIDER || 'gemini').toLowerCase();
  const p = PROVIDERS[name];
  if (!p) throw new Error(`Unknown LLM_PROVIDER "${name}". Use one of: ${Object.keys(PROVIDERS).join(', ')}.`);
  const apiKey = p.keyVar ? env[p.keyVar] : 'ollama';
  if (!apiKey) throw new Error(`${p.keyVar} is missing from your .env file.`);

  const client = new OpenAI({ apiKey, baseURL: p.baseURL, maxRetries: 0, timeout: 120_000 });

  return {
    provider: name,
    client,
    model: env[p.modelVar] || p.defaultModel || null,
    fallbacks: [], // other models to try if this one stays unavailable
    modelVar: p.modelVar,
    async listModels() {
      const ids = [];
      for await (const m of client.models.list()) ids.push(m.id.replace(/^models\//, ''));
      return ids.sort();
    },
  };
}

// Gemini: general-purpose Flash models the key can use. Flash-Lite first: on the free tier the newest
// full Flash models are often overloaded (503), while Lite usually has capacity and is enough for this job.
export function rankGeminiModels(ids) {
  const skip = /(image|tts|audio|live|embedding|thinking|exp|preview|vision|native)/;
  const version = (id) => parseFloat(id.match(/^gemini-([\d.]+)/)[1]);
  const flash = ids.filter((id) => /^gemini-[\d.]+-flash/.test(id) && !skip.test(id));
  const byVersion = (a, b) => version(b) - version(a) || a.length - b.length;
  const full = flash.filter((id) => !id.includes('lite')).sort(byVersion);
  const lite = flash.filter((id) => id.includes('lite')).sort(byVersion);
  return [...lite, ...full];
}
export const pickGeminiModel = (ids) => rankGeminiModels(ids)[0] || null;
