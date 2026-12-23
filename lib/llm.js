/**
 * Model router: talks to NVIDIA NIM, Groq, OpenAI, OpenRouter, Ollama (all
 * OpenAI Chat Completions) and Anthropic (Messages API) with one interface.
 *
 *   - capability awareness (tool calling, image input, context window)
 *     from a known-model table, user overrides (~/.danavam/models.json) and
 *     what the provider itself reported (learned, ~/.danavam/model-capabilities.json)
 *   - provider error classification (auth, rate limit, context length,
 *     tools unsupported, server, network, timeout, cancelled)
 *   - bounded retries with backoff (Retry-After honoured) for retryable errors
 *   - fallback to the next candidate model/provider
 *   - API keys never appear in errors, events or logs (lib/redact.js)
 *
 * Conversation format everywhere in Danavam: OpenAI chat messages with
 * dotted internal tool names (browser.navigate). Names are sanitised for the
 * provider and mapped back here.
 */

const fs = require('fs');
const path = require('path');
const { readKey, readDanavamMode } = require('./keys');
const { redactText } = require('./redact');
const freeModels = require('./free-models');
const store = require('./atomic-store');
const paths = require('./paths');

const PROVIDERS = {
  nvidia: { kind: 'openai', name: 'NVIDIA NIM', env: 'NVIDIA_API_URL', url: 'https://integrate.api.nvidia.com/v1/chat/completions', defaultModel: 'nvidia/nemotron-3.5-lightning-30b-a3b' },
  groq: { kind: 'openai', name: 'Groq', env: 'GROQ_API_URL', url: 'https://api.groq.com/openai/v1/chat/completions', defaultModel: 'openai/gpt-oss-120b' },
  openai: { kind: 'openai', name: 'OpenAI', env: 'OPENAI_API_URL', url: 'https://api.openai.com/v1/chat/completions', defaultModel: 'gpt-4o' },
  openrouter: { kind: 'openai', name: 'OpenRouter', env: 'OPENROUTER_API_URL', url: 'https://openrouter.ai/api/v1/chat/completions', defaultModel: 'openai/gpt-4o', headers: { 'HTTP-Referer': 'https://www.npmjs.com/package/danavam', 'X-Title': 'danavam' } },
  ollama: { kind: 'openai', name: 'Ollama', env: 'OLLAMA_API_URL', url: null, defaultModel: 'llama3.1', keyless: true },
  anthropic: { kind: 'anthropic', name: 'Anthropic', env: 'ANTHROPIC_API_URL', url: 'https://api.anthropic.com/v1/messages', defaultModel: 'claude-sonnet-5-5' }
};

function providerUrl(providerId, env = process.env) {
  const def = PROVIDERS[providerId];
  if (!def) throw new Error('Unknown provider: ' + providerId);
  if (env[def.env]) return env[def.env];
  if (providerId === 'ollama') {
    let host = String(env.OLLAMA_HOST || '127.0.0.1:11434').trim();
    if (!/^https?:\/\//i.test(host)) host = 'http://' + host;
    host = host.replace(/\/\/0\.0\.0\.0(?=[:/]|$)/, '//127.0.0.1').replace(/\/+$/, '');
    return host + '/v1/chat/completions';
  }
  return def.url;
}

// ─── capabilities ──────────────────────────────────────────────────────

// Known families, first match wins. These are defaults: user overrides and
// learned provider behaviour take precedence.
const MODEL_TABLE = [
  [/claude/i, { tools: true, vision: true, contextWindow: 200000, maxOutput: 8192 }],
  [/gpt-4\.1|gpt-5/i, { tools: true, vision: true, contextWindow: 1000000, maxOutput: 16384 }],
  [/gpt-oss/i, { tools: true, vision: false, contextWindow: 131072, maxOutput: 32768 }],
  [/gpt-4o/i, { tools: true, vision: true, contextWindow: 128000, maxOutput: 16384 }],
  [/(?:^|\/)o[134](?:-mini)?\b/i, { tools: true, vision: true, contextWindow: 200000, maxOutput: 32768 }],
  [/gpt-3\.5/i, { tools: true, vision: false, contextWindow: 16385, maxOutput: 4096 }],
  [/gemini/i, { tools: true, vision: true, contextWindow: 1000000, maxOutput: 8192 }],
  // Checked against NVIDIA's own /v1/models metadata on 2026-12-22: Qwen 4
  // reports context_window 1048576, model_type vlm and supports_tools.
  // Without this it fell to the generic /qwen/ rule and a 1M-context
  // model was compacted to 32K on every request.
  [/qwen4/i, { tools: true, vision: true, contextWindow: 1048576, maxOutput: 8192 }],
  [/nemotron-3\.5-super/i, { tools: true, vision: true, contextWindow: 131072, maxOutput: 8192 }],
  [/(?:vision|-vl\b|-vl-|vl-|multimodal|llava|pixtral|llama-3\.2-(?:11|90)b|llama-4|gemma-3|phi-4-multimodal|qwen2?\.?5?-vl|internvl|kimi-vl)/i, { tools: true, vision: true, contextWindow: 128000, maxOutput: 4096 }],
  // build.nvidia.com's own model page: 550B total / 55B active, context up
  // to 1M tokens. The generic /nemotron/ rule below would say 131072.
  [/nemotron-3-ultra/i, { tools: true, vision: false, contextWindow: 1048576, maxOutput: 8192 }],
  [/nemotron-3\.5-lightning/i, { tools: true, vision: false, contextWindow: 262144, maxOutput: 8192 }],
  [/nemotron/i, { tools: true, vision: false, contextWindow: 131072, maxOutput: 8192 }],
  // NVIDIA's /v1/models metadata reports 1M context, vlm and tool support
  // for Kimi K3.1; the generic rule below is for older Kimi builds.
  [/kimi-k3/i, { tools: true, vision: true, contextWindow: 1048576, maxOutput: 8192 }],
  [/kimi/i, { tools: true, vision: false, contextWindow: 262144, maxOutput: 8192 }],
  [/minimax/i, { tools: true, vision: false, contextWindow: 1000000, maxOutput: 8192 }],
  [/glm/i, { tools: true, vision: false, contextWindow: 131072, maxOutput: 8192 }],
  [/mistral-large|mistral-medium|mixtral/i, { tools: true, vision: false, contextWindow: 131072, maxOutput: 8192 }],
  [/llama-?3\.[123]|llama3\.[123]/i, { tools: true, vision: false, contextWindow: 131072, maxOutput: 4096 }],
  [/qwen/i, { tools: true, vision: false, contextWindow: 32768, maxOutput: 8192 }],
  [/deepseek/i, { tools: true, vision: false, contextWindow: 65536, maxOutput: 8192 }]
];

const DEFAULT_CAPS = { tools: true, vision: false, contextWindow: 32768, maxOutput: 4096 };

class CapabilityStore {
  constructor({ env = process.env } = {}) {
    this.learnedFile = paths.modelCapabilitiesFile(env);
    this.overridesFile = path.join(paths.danavamHome(env), 'models.json');
  }

  _key(provider, model) {
    return `${provider}:${model}`;
  }

  get(provider, model) {
    let caps = { ...DEFAULT_CAPS };
    for (const [pattern, value] of MODEL_TABLE) {
      if (pattern.test(model)) { caps = { ...caps, ...value }; break; }
    }
    // Local Ollama models default to small context windows.
    if (provider === 'ollama') caps.contextWindow = Math.min(caps.contextWindow, 32768);
    const learned = store.readJson(this.learnedFile, {})[this._key(provider, model)];
    const overrides = store.readJson(this.overridesFile, {});
    const override = overrides[this._key(provider, model)] || overrides[model];
    return { ...caps, ...(learned || {}), ...(override || {}), source: override ? 'user' : learned ? 'learned' : 'table' };
  }

  learn(provider, model, patch) {
    try {
      store.withLockSync(this.learnedFile + '.lock', () => {
        const all = store.readJson(this.learnedFile, {});
        all[this._key(provider, model)] = { ...(all[this._key(provider, model)] || {}), ...patch, learnedAt: new Date().toISOString() };
        store.writeJsonAtomic(this.learnedFile, all);
      });
    } catch { /* learning is best effort */ }
  }
}

// ─── errors ────────────────────────────────────────────────────────────

class ProviderError extends Error {
  constructor(errorClass, message, { status = null, retryable = false, retryAfterMs = null, provider = null, model = null } = {}) {
    super(redactText(message));
    this.name = 'ProviderError';
    this.errorClass = errorClass;
    this.status = status;
    this.retryable = retryable;
    this.retryAfterMs = retryAfterMs;
    this.provider = provider;
    this.model = model;
  }
}

function retryAfter(headers) {
  const raw = headers && typeof headers.get === 'function' ? headers.get('retry-after') : null;
  if (!raw) return null;
  const seconds = Number(raw);
  if (Number.isFinite(seconds)) return Math.max(0, seconds * 1000);
  const at = Date.parse(raw);
  return Number.isFinite(at) ? Math.max(0, at - Date.now()) : null;
}

/** Map an HTTP status + body (or a thrown error) to an error class. */
function classifyProviderError({ status = null, body = null, error = null, aborted = false, headers = null, provider = null, model = null }) {
  const name = PROVIDERS[provider]?.name || provider || 'provider';
  const detail = body ? (typeof body === 'string' ? body : JSON.stringify(body)).slice(0, 1000) : '';
  const meta = { status, provider, model };
  if (aborted) return new ProviderError('cancelled', 'The request was cancelled', meta);
  if (error) {
    if (error.name === 'TimeoutError') return new ProviderError('timeout', `${name} did not answer in time`, { ...meta, retryable: true });
    if (error.name === 'AbortError') return new ProviderError('cancelled', 'The request was cancelled', meta);
    const code = error.cause?.code || error.code || '';
    return new ProviderError('network', `Could not reach ${name}: ${code || error.message}`, { ...meta, retryable: true });
  }
  const text = detail.toLowerCase();
  if (status === 401 || status === 403) return new ProviderError('auth', `${name} rejected the API key (HTTP ${status}). Run \`danavam setup\`.`, meta);
  if (status === 429) return new ProviderError('rate_limit', `${name} rate limit (HTTP 429)`, { ...meta, retryable: true, retryAfterMs: retryAfter(headers) });
  if (status === 413 || /context.{0,20}(length|window)|maximum context|too many tokens|prompt is too long|reduce the length|max_tokens.*exceed/.test(text)) {
    return new ProviderError('context_length', `${name}: the conversation is too long for ${model}`, meta);
  }
  if (status === 404) return new ProviderError('not_found', `${name}: model ${model} was not found or is not available for this key`, meta);
  if (status === 400 || status === 422) {
    if (/tool|function.?call/.test(text) && /support|not (?:allowed|enabled|available)|invalid|unknown|unrecognized|does not/.test(text)) {
      return new ProviderError('tools_unsupported', `${name}: ${model} does not accept tool calls (${detail.slice(0, 200)})`, meta);
    }
    if (/image|vision|multimodal|image_url/.test(text) && /support|not (?:allowed|enabled)|invalid|unknown|does not/.test(text)) {
      return new ProviderError('vision_unsupported', `${name}: ${model} does not accept images`, meta);
    }
    return new ProviderError('bad_request', `${name} rejected the request (HTTP ${status}): ${detail.slice(0, 300)}`, meta);
  }
  if (status === 408 || status === 409 || status === 425) return new ProviderError('timeout', `${name} timed out (HTTP ${status})`, { ...meta, retryable: true });
  if (status >= 500) return new ProviderError('server', `${name} server error (HTTP ${status})`, { ...meta, retryable: true, retryAfterMs: retryAfter(headers) });
  return new ProviderError('unknown', `${name} returned HTTP ${status}: ${detail.slice(0, 300)}`, meta);
}

// ─── format conversion ─────────────────────────────────────────────────

function sanitizeToolName(name) {
  return String(name || '').replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 64) || 'tool';
}

function textOf(content) {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) return content.filter(p => p && p.type === 'text').map(p => p.text || '').join('\n');
  return content == null ? '' : JSON.stringify(content);
}

function openAIBody({ model, messages, tools, maxTokens, temperature }, nameMap) {
  const body = {
    model,
    messages: messages.map(m => {
      if (m.role === 'assistant' && Array.isArray(m.tool_calls)) {
        return { ...m, tool_calls: m.tool_calls.map(tc => ({ ...tc, function: { ...tc.function, name: sanitizeToolName(tc.function?.name) } })) };
      }
      return m;
    }),
    max_tokens: maxTokens,
    temperature,
    stream: false
  };
  if (Array.isArray(tools) && tools.length) {
    body.tools = tools.map(t => {
      const safe = sanitizeToolName(t.name);
      nameMap.set(safe, t.name);
      return { type: 'function', function: { name: safe, description: t.description || '', parameters: t.parameters || { type: 'object', properties: {} } } };
    });
    body.tool_choice = 'auto';
  }
  return body;
}

function fromOpenAI(data, nameMap) {
  const choice = data?.choices?.[0];
  if (!choice || !choice.message) throw new ProviderError('bad_response', 'The provider returned no message');
  const message = choice.message;
  const toolCalls = Array.isArray(message.tool_calls) && message.tool_calls.length
    ? message.tool_calls.map((tc, i) => ({
      id: tc.id || `call_${Date.now().toString(36)}_${i}`,
      type: 'function',
      function: {
        name: nameMap.get(tc.function?.name) || tc.function?.name,
        arguments: typeof tc.function?.arguments === 'string' ? tc.function.arguments : JSON.stringify(tc.function?.arguments || {})
      }
    }))
    : null;
  return {
    message: { role: 'assistant', content: typeof message.content === 'string' ? message.content : textOf(message.content) || null, ...(toolCalls ? { tool_calls: toolCalls } : {}) },
    usage: { promptTokens: data.usage?.prompt_tokens || 0, completionTokens: data.usage?.completion_tokens || 0 },
    finishReason: choice.finish_reason || null
  };
}

function imageBlock(url) {
  const match = /^data:(image\/[a-z+.-]+);base64,(.+)$/i.exec(String(url || ''));
  if (match) return { type: 'image', source: { type: 'base64', media_type: match[1], data: match[2] } };
  return { type: 'image', source: { type: 'url', url: String(url) } };
}

function anthropicBody({ model, messages, tools, maxTokens, temperature }, nameMap) {
  const system = messages.filter(m => m.role === 'system').map(m => textOf(m.content)).filter(Boolean).join('\n\n');
  const out = [];
  const push = (role, blocks) => {
    const clean = blocks.filter(b => b && !(b.type === 'text' && !String(b.text || '').trim()));
    if (!clean.length) return;
    const last = out[out.length - 1];
    if (last && last.role === role) last.content.push(...clean);
    else out.push({ role, content: clean });
  };
  for (const m of messages) {
    if (m.role === 'system') continue;
    if (m.role === 'user') {
      if (typeof m.content === 'string') push('user', [{ type: 'text', text: m.content }]);
      else push('user', (m.content || []).map(p => p.type === 'image_url' ? imageBlock(p.image_url?.url) : { type: 'text', text: p.text || '' }));
    } else if (m.role === 'assistant') {
      const blocks = [];
      if (m.content) blocks.push({ type: 'text', text: textOf(m.content) });
      for (const tc of m.tool_calls || []) {
        let input = {};
        try { input = JSON.parse(tc.function?.arguments || '{}') || {}; } catch { input = {}; }
        blocks.push({ type: 'tool_use', id: tc.id, name: sanitizeToolName(tc.function?.name), input });
      }
      push('assistant', blocks);
    } else if (m.role === 'tool') {
      push('user', [{ type: 'tool_result', tool_use_id: m.tool_call_id, content: textOf(m.content) || '(empty)' }]);
    }
  }
  if (!out.length || out[0].role !== 'user') out.unshift({ role: 'user', content: [{ type: 'text', text: '(continue)' }] });
  const body = { model, max_tokens: maxTokens, messages: out };
  if (system) body.system = system;
  if (typeof temperature === 'number') body.temperature = Math.min(Math.max(temperature, 0), 1);
  if (Array.isArray(tools) && tools.length) {
    body.tools = tools.map(t => {
      const safe = sanitizeToolName(t.name);
      nameMap.set(safe, t.name);
      return { name: safe, description: t.description || '', input_schema: t.parameters || { type: 'object', properties: {} } };
    });
  }
  return body;
}

function fromAnthropic(data, nameMap) {
  const blocks = Array.isArray(data?.content) ? data.content : [];
  const text = blocks.filter(b => b.type === 'text').map(b => b.text).join('\n').trim();
  const toolCalls = blocks.filter(b => b.type === 'tool_use').map(b => ({
    id: b.id, type: 'function', function: { name: nameMap.get(b.name) || b.name, arguments: JSON.stringify(b.input || {}) }
  }));
  const finish = { tool_use: 'tool_calls', max_tokens: 'length', end_turn: 'stop', stop_sequence: 'stop' }[data?.stop_reason] || data?.stop_reason || null;
  return {
    message: { role: 'assistant', content: text || null, ...(toolCalls.length ? { tool_calls: toolCalls } : {}) },
    usage: { promptTokens: data?.usage?.input_tokens || 0, completionTokens: data?.usage?.output_tokens || 0 },
    finishReason: finish
  };
}

// ─── router ────────────────────────────────────────────────────────────

function abortableSleep(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new ProviderError('cancelled', 'The request was cancelled'));
    const timer = setTimeout(() => { signal?.removeEventListener('abort', onAbort); resolve(); }, ms);
    const onAbort = () => { clearTimeout(timer); reject(new ProviderError('cancelled', 'The request was cancelled')); };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

class ModelRouter {
  constructor({ env = process.env, fetchImpl = globalThis.fetch, keyReader = readKey, capabilities = null, maxRetries = 3, baseDelayMs = 800, maxDelayMs = 30000, timeoutMs = 5 * 60 * 1000, onEvent = null, sleep = abortableSleep } = {}) {
    this.env = env;
    this.fetch = fetchImpl;
    this.keyReader = keyReader;
    this.capabilities = capabilities || new CapabilityStore({ env });
    this.maxRetries = maxRetries;
    this.baseDelayMs = baseDelayMs;
    this.maxDelayMs = maxDelayMs;
    this.timeoutMs = timeoutMs;
    this.onEvent = typeof onEvent === 'function' ? onEvent : () => {};
    this.sleep = sleep;
    this._keys = new Map();
  }

  key(provider) {
    if (!this._keys.has(provider)) this._keys.set(provider, this.keyReader(provider, { env: this.env }));
    return this._keys.get(provider);
  }

  isConfigured(provider) {
    if (!PROVIDERS[provider]) return false;
    if (PROVIDERS[provider].keyless) return true;
    return Boolean(this.key(provider));
  }

  caps(provider, model) {
    return this.capabilities.get(provider, model);
  }

  /**
   * The default model list for a task: the provider/model from `danavam
   * setup` first, then the default model of every other provider that has
   * a key (Ollama only when explicitly chosen: it may not be running).
   */
  defaultCandidates({ provider = null, model = null } = {}) {
    const mode = readDanavamMode({ env: this.env });
    const out = [];
    const add = (p, m) => {
      if (!PROVIDERS[p] || !m) return;
      if (!out.some(c => c.provider === p && c.model === m)) out.push({ provider: p, model: m });
    };
    if (provider) add(provider, model || (mode?.provider === provider && mode.model) || PROVIDERS[provider].defaultModel);
    if (mode && PROVIDERS[mode.provider]) add(mode.provider, mode.model || PROVIDERS[mode.provider].defaultModel);

    // The free waterfall: one or two known free models from every free
    // provider that has a key. Ollama is local and is only used when the user
    // chose it, because the daemon may not be running.
    for (const step of freeModels.WATERFALL) {
      if (step.provider === 'ollama' && provider !== 'ollama' && mode?.provider !== 'ollama') continue;
      if (!this.isConfigured(step.provider)) continue;
      add(step.provider, step.model);
      const siblings = freeModels.FREE_MODELS
        .filter(entry => entry.provider === step.provider && entry.model !== step.model)
        .slice(0, 2);
      for (const entry of siblings) add(entry.provider, entry.model);
    }

    // Paid providers stay at the end. They are used only when a free model
    // cannot answer (for example, no tool support).
    for (const p of ['openai', 'anthropic']) {
      if (this.isConfigured(p)) add(p, (mode?.provider === p && mode.model) || PROVIDERS[p].defaultModel);
    }
    return out;
  }

  /** Candidates that are configured and meet the requirements. */
  eligible(candidates, { tools = false, vision = false, minContext = 0 } = {}) {
    return (candidates || []).filter(c => {
      if (!this.isConfigured(c.provider)) return false;
      const caps = this.caps(c.provider, c.model);
      if (tools && caps.tools === false) return false;
      if (vision && caps.vision !== true) return false;
      if (minContext && caps.contextWindow < minContext) return false;
      return true;
    });
  }

  _delay(attempt, error) {
    const backoff = Math.min(this.maxDelayMs, this.baseDelayMs * 2 ** (attempt - 1));
    const jitter = Math.random() * this.baseDelayMs * 0.5;
    const hinted = Number.isFinite(error.retryAfterMs) ? Math.min(error.retryAfterMs, this.maxDelayMs) : 0;
    return Math.max(backoff + jitter, hinted);
  }

  async _once(candidate, request, signal) {
    const { provider, model } = candidate;
    const def = PROVIDERS[provider];
    const key = this.key(provider);
    const nameMap = new Map();
    const caps = this.caps(provider, model);
    const maxTokens = Math.min(Math.max(Number(request.maxTokens) || 4096, 16), caps.maxOutput || 8192);
    const shaped = { ...request, model, maxTokens, temperature: request.temperature ?? 0.2 };
    let url = providerUrl(provider, this.env);
    let headers = { 'Content-Type': 'application/json', Accept: 'application/json', ...(def.headers || {}) };
    let body;
    if (def.kind === 'anthropic') {
      headers = { ...headers, 'x-api-key': key, 'anthropic-version': '2023-06-01' };
      body = anthropicBody(shaped, nameMap);
    } else {
      if (key) headers.Authorization = 'Bearer ' + key;
      body = openAIBody(shaped, nameMap);
    }
    const timeout = AbortSignal.timeout(request.timeoutMs || this.timeoutMs);
    const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;
    let response;
    try {
      response = await this.fetch(url, { method: 'POST', headers, body: JSON.stringify(body), signal: combined });
    } catch (error) {
      if (signal?.aborted) throw classifyProviderError({ aborted: true, provider, model });
      throw classifyProviderError({ error: timeout.aborted ? Object.assign(new Error('timeout'), { name: 'TimeoutError' }) : error, provider, model });
    }
    if (!response.ok) {
      let errorBody = null;
      try { errorBody = await response.text(); } catch { /* none */ }
      throw classifyProviderError({ status: response.status, body: errorBody, headers: response.headers, provider, model });
    }
    let data;
    try { data = await response.json(); } catch {
      throw new ProviderError('bad_response', `${def.name} returned a response that is not JSON`, { provider, model, retryable: true });
    }
    return def.kind === 'anthropic' ? fromAnthropic(data, nameMap) : fromOpenAI(data, nameMap);
  }

  /**
   * One chat completion with retries and fallback.
   * request: { messages, tools?, maxTokens?, temperature?, timeoutMs? }
   * Resolves { message, usage, finishReason, provider, model, attempts, fallbacks }.
   */
  async chat({ candidates, requirements = {}, signal = null, agent = null, onEvent = null, ...request }) {
    const emit = typeof onEvent === 'function' ? onEvent : this.onEvent;
    const needs = { tools: Array.isArray(request.tools) && request.tools.length > 0, ...requirements };
    const list = this.eligible(candidates, needs);
    if (!list.length) {
      const wanted = [needs.tools && 'tool calling', needs.vision && 'image input'].filter(Boolean).join(' and ');
      throw new ProviderError('no_provider', `No configured model ${wanted ? 'with ' + wanted + ' ' : ''}is available. ` +
        'Run `danavam setup` to add a provider key, or choose a model with --model.');
    }
    let lastError = null;
    let attempts = 0;
    let previousCandidate = null;
    const fallbacks = [];
    for (let index = 0; index < list.length; index++) {
      const candidate = list[index];
      for (let attempt = 1; attempt <= this.maxRetries + 1; attempt++) {
        attempts++;
        const started = Date.now();
        try {
          const result = await this._once(candidate, request, signal);
          freeModels.recordUsage({
            provider: candidate.provider,
            model: candidate.model,
            inputTokens: result.usage?.promptTokens || 0,
            outputTokens: result.usage?.completionTokens || 0
          }, this.env);
          for (const warning of freeModels.takeWarnings(this.env)) {
            emit({ type: 'usage_warning', agent, ...warning });
          }
          emit({ type: 'llm_call', agent, provider: candidate.provider, model: candidate.model, ok: true, ms: Date.now() - started, usage: result.usage, attempt });
          return { ...result, provider: candidate.provider, model: candidate.model, attempts, fallbacks };
        } catch (raw) {
          const error = raw instanceof ProviderError ? raw : classifyProviderError({ error: raw, provider: candidate.provider, model: candidate.model });
          error.provider = error.provider || candidate.provider;
          error.model = error.model || candidate.model;
          emit({ type: 'llm_error', agent, provider: candidate.provider, model: candidate.model, errorClass: error.errorClass, status: error.status, message: error.message, attempt, ms: Date.now() - started });
          if (error.errorClass === 'cancelled') throw error;
          if (error.errorClass === 'tools_unsupported') this.capabilities.learn(candidate.provider, candidate.model, { tools: false });
          if (error.errorClass === 'vision_unsupported') this.capabilities.learn(candidate.provider, candidate.model, { vision: false });
          lastError = error;
          if (error.retryable && attempt <= this.maxRetries) {
            await this.sleep(this._delay(attempt, error), signal);
            continue;
          }
          break; // next candidate
        }
      }
      // C041: Record fallback when moving to next candidate
      if (previousCandidate && index < list.length - 1) {
        const reason = lastError?.errorClass || 'error';
        fallbacks.push({
          from: `${previousCandidate.provider}:${previousCandidate.model}`,
          to: `${candidate.provider}:${candidate.model}`,
          reason
        });
        emit({ type: 'llm_fallback', agent, from: `${previousCandidate.provider}:${previousCandidate.model}`, to: `${candidate.provider}:${candidate.model}`, reason });
      }
      previousCandidate = candidate;
    }
    throw lastError;
  }

  /**
   * Streaming chat completion. Yields tokens as they arrive.
   * Returns an async generator that yields { token, provider, model, usage?, finishReason? }.
   * Only works with OpenAI-compatible providers that support streaming.
   */
  async *chatStream({ candidates, requirements = {}, signal = null, agent = null, onEvent = null, ...request }) {
    const emit = typeof onEvent === 'function' ? onEvent : this.onEvent;
    const needs = { tools: Array.isArray(request.tools) && request.tools.length > 0, ...requirements };
    const list = this.eligible(candidates, needs);
    if (!list.length) {
      const wanted = [needs.tools && 'tool calling', needs.vision && 'image input'].filter(Boolean).join(' and ');
      throw new ProviderError('no_provider', `No configured model ${wanted ? 'with ' + wanted + ' ' : ''}is available. ` +
        'Run `danavam setup` to add a provider key, or choose a model with --model.');
    }
    let lastError = null;
    let attempts = 0;
    let previousCandidate = null;
    const fallbacks = [];
    for (let index = 0; index < list.length; index++) {
      const candidate = list[index];
      for (let attempt = 1; attempt <= this.maxRetries + 1; attempt++) {
        attempts++;
        const started = Date.now();
        try {
          const { provider, model } = candidate;
          const def = PROVIDERS[provider];
          const key = this.key(provider);
          const caps = this.caps(provider, model);
          const maxTokens = Math.min(Math.max(Number(request.maxTokens) || 4096, 16), caps.maxOutput || 8192);
          const shaped = { ...request, model, maxTokens, temperature: request.temperature ?? 0.2, stream: true };
          let url = providerUrl(provider, this.env);
          let headers = { 'Content-Type': 'application/json', Accept: 'text/event-stream', ...(def.headers || {}) };
          let body;
          if (def.kind === 'anthropic') {
            headers = { ...headers, 'x-api-key': key, 'anthropic-version': '2023-06-01' };
            body = anthropicBody(shaped, new Map());
          } else {
            if (key) headers.Authorization = 'Bearer ' + key;
            body = openAIBody(shaped, new Map());
          }
          const timeout = AbortSignal.timeout(request.timeoutMs || this.timeoutMs);
          const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;
          let response;
          try {
            response = await this.fetch(url, { method: 'POST', headers, body: JSON.stringify(body), signal: combined });
          } catch (error) {
            if (signal?.aborted) throw classifyProviderError({ aborted: true, provider, model });
            throw classifyProviderError({ error: timeout.aborted ? Object.assign(new Error('timeout'), { name: 'TimeoutError' }) : error, provider, model });
          }
          if (!response.ok) {
            let errorBody = null;
            try { errorBody = await response.text(); } catch { /* none */ }
            throw classifyProviderError({ status: response.status, body: errorBody, headers: response.headers, provider, model });
          }
          const reader = response.body.getReader();
          const decoder = new TextDecoder();
          let buffer = '';
          let accumulatedText = '';
          let usage = null;
          let finishReason = null;
          let toolCalls = null;
          for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            buffer += decoder.decode(value, { stream: true });
            const lines = buffer.split('\n');
            buffer = lines.pop() || '';
            for (const line of lines) {
              const trimmed = line.trim();
              if (!trimmed.startsWith('data:')) continue;
              const data = trimmed.slice(5).trim();
              if (data === '[DONE]') continue;
              try {
                const parsed = JSON.parse(data);
                if (def.kind === 'anthropic') {
                  const chunk = parsed;
                  if (chunk.type === 'content_block_delta' && chunk.delta?.type === 'text_delta') {
                    accumulatedText += chunk.delta.text;
                    yield { token: chunk.delta.text, provider, model, accumulated: accumulatedText };
                  } else if (chunk.type === 'message_delta') {
                    if (chunk.delta?.stop_reason) finishReason = chunk.delta.stop_reason;
                    if (chunk.usage) usage = { promptTokens: chunk.usage.input_tokens || 0, completionTokens: chunk.usage.output_tokens || 0 };
                  } else if (chunk.type === 'message_start' && chunk.message?.usage) {
                    usage = { promptTokens: chunk.message.usage.input_tokens || 0, completionTokens: chunk.message.usage.output_tokens || 0 };
                  }
                } else {
                  const choice = parsed.choices?.[0];
                  if (choice?.delta?.content) {
                    accumulatedText += choice.delta.content;
                    yield { token: choice.delta.content, provider, model, accumulated: accumulatedText };
                  }
                  if (choice?.finish_reason) finishReason = choice.finish_reason;
                  if (parsed.usage) usage = { promptTokens: parsed.usage.prompt_tokens || 0, completionTokens: parsed.usage.completion_tokens || 0 };
                }
              } catch { /* ignore parse errors */ }
            }
          }
          freeModels.recordUsage({
            provider: candidate.provider,
            model: candidate.model,
            inputTokens: usage?.promptTokens || 0,
            outputTokens: usage?.completionTokens || 0
          }, this.env);
          for (const warning of freeModels.takeWarnings(this.env)) {
            emit({ type: 'usage_warning', agent, ...warning });
          }
          emit({ type: 'llm_call', agent, provider: candidate.provider, model: candidate.model, ok: true, ms: Date.now() - started, usage, attempt });
          yield { provider: candidate.provider, model: candidate.model, attempts, fallbacks, finishReason, usage };
          return;
        } catch (raw) {
          const error = raw instanceof ProviderError ? raw : classifyProviderError({ error: raw, provider: candidate.provider, model: candidate.model });
          error.provider = error.provider || candidate.provider;
          error.model = error.model || candidate.model;
          emit({ type: 'llm_error', agent, provider: candidate.provider, model: candidate.model, errorClass: error.errorClass, status: error.status, message: error.message, attempt, ms: Date.now() - started });
          if (error.errorClass === 'cancelled') throw error;
          if (error.errorClass === 'tools_unsupported') this.capabilities.learn(candidate.provider, candidate.model, { tools: false });
          if (error.errorClass === 'vision_unsupported') this.capabilities.learn(candidate.provider, candidate.model, { vision: false });
          lastError = error;
          if (error.retryable && attempt <= this.maxRetries) {
            await this.sleep(this._delay(attempt, error), signal);
            continue;
          }
          break;
        }
      }
      if (previousCandidate && index < list.length - 1) {
        const reason = lastError?.errorClass || 'error';
        fallbacks.push({
          from: `${previousCandidate.provider}:${previousCandidate.model}`,
          to: `${candidate.provider}:${candidate.model}`,
          reason
        });
        emit({ type: 'llm_fallback', agent, from: `${previousCandidate.provider}:${previousCandidate.model}`, to: `${candidate.provider}:${candidate.model}`, reason });
      }
      previousCandidate = candidate;
    }
    throw lastError;
  }

  /**
   * Ask a vision-capable model about an image. Resolves
   * { performed: true, text, provider, model } or { performed: false, reason }
   * — never pretends an analysis happened.
   */
  async analyzeImage({ candidates, image, mediaType = 'image/png', prompt, signal = null, maxTokens = 1200, onEvent = null }) {
    const vision = this.eligible(candidates, { vision: true });
    if (!vision.length) {
      return { performed: false, reason: 'No configured model accepts images. Choose one with --vision-model (for example openai:gpt-4o) to enable visual checks.' };
    }
    const data = Buffer.isBuffer(image) ? image : fs.readFileSync(image);
    const messages = [
      { role: 'system', content: 'You review screenshots of web applications for visual defects. Report only what you can see.' },
      { role: 'user', content: [{ type: 'text', text: prompt }, { type: 'image_url', image_url: { url: `data:${mediaType};base64,${data.toString('base64')}` } }] }
    ];
    try {
      const result = await this.chat({ candidates: vision, requirements: { vision: true }, messages, maxTokens, signal, agent: 'vision', onEvent });
      return { performed: true, text: result.message.content || '', provider: result.provider, model: result.model, usage: result.usage };
    } catch (error) {
      if (error.errorClass === 'cancelled') throw error;
      return { performed: false, reason: `The vision model failed: ${error.message}` };
    }
  }
}

/** "provider:model" (model ids may contain slashes) → { provider, model }. */
function parseModelRef(ref, fallbackProvider = null) {
  const value = String(ref || '').trim();
  if (!value) return null;
  const index = value.indexOf(':');
  if (index > 0 && PROVIDERS[value.slice(0, index)]) {
    return { provider: value.slice(0, index), model: value.slice(index + 1) || PROVIDERS[value.slice(0, index)].defaultModel };
  }
  if (PROVIDERS[value]) return { provider: value, model: PROVIDERS[value].defaultModel };
  return fallbackProvider ? { provider: fallbackProvider, model: value } : null;
}

module.exports = {
  PROVIDERS,
  MODEL_TABLE,
  ModelRouter,
  CapabilityStore,
  ProviderError,
  classifyProviderError,
  providerUrl,
  parseModelRef,
  sanitizeToolName,
  anthropicBody,
  fromAnthropic,
  openAIBody,
  fromOpenAI
};
