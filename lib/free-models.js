/**
 * Free models, daily limits and the automatic waterfall.
 *
 * Providers change their free limits without notice. The numbers below are
 * safe defaults for Danavam, not a promise from the provider. A user can
 * override them in ~/.danavam/limits.json:
 *
 *   {
 *     "nvidia": { "requestsPerDay": 500, "tokensPerDay": 2000000 },
 *     "groq:openai/gpt-oss-120b": { "requestsPerDay": 200 }
 *   }
 *
 * Usage is stored in ~/.danavam/usage.json and is reset at local midnight.
 * The proxy records every provider call there. Danavam uses the numbers to
 * warn at 50%, 60%, 70%, 80%, 90% and 95%, and to decide when to move to the
 * next free model (the waterfall).
 */

const fs = require('fs');
const path = require('path');
const store = require('./atomic-store');
const paths = require('./paths');

const LIMITS_CHECKED = '2026-12-04';

/**
 * C006: Token counting helpers that include system prompt and tool schemas.
 * When the provider does not return usage, we estimate from what we sent.
 */
function countTokens(text) {
  if (!text) return 0;
  const str = typeof text === 'string' ? text : JSON.stringify(text);
  let ascii = 0;
  let wide = 0;
  for (let i = 0; i < str.length; i++) {
    if (str.charCodeAt(i) < 128) ascii++;
    else wide++;
  }
  return Math.ceil(ascii / 3.5 + wide);
}

/**
 * Estimate tokens for a full request including system prompt, messages,
 * and tool definitions (schemas travel on every request).
 * This is used when the provider does not return usage metadata.
 */
function estimateRequestTokensFull(messages, tools, systemPrompt) {
  let tokens = 0;
  if (systemPrompt) tokens += countTokens(systemPrompt);
  if (Array.isArray(messages)) {
    for (const m of messages) {
      if (m.role === 'system') tokens += countTokens(m.content);
      else if (m.role === 'user' || m.role === 'assistant') {
        if (typeof m.content === 'string') tokens += countTokens(m.content);
        else if (Array.isArray(m.content)) {
          for (const block of m.content) {
            if (block.type === 'text') tokens += countTokens(block.text);
            else if (block.type === 'image') tokens += 1500; // rough estimate for images
          }
        }
      }
      if (m.tool_calls) tokens += countTokens(JSON.stringify(m.tool_calls));
    }
  }
  if (Array.isArray(tools) && tools.length) {
    tokens += countTokens(JSON.stringify(tools));
  }
  return tokens;
}

// Provider-level defaults. A model entry can override any value.
const PROVIDER_LIMITS = {
  nvidia: {
    name: 'NVIDIA NIM',
    keyUrl: 'https://build.nvidia.com/settings/api-keys',
    requestsPerDay: 1000,
    tokensPerDay: 5000000,
    requestsPerMinute: 40,
    note: 'Free builder tier. Limits can change.'
  },
  groq: {
    name: 'Groq',
    keyUrl: 'https://console.groq.com/keys',
    requestsPerDay: 1000,
    tokensPerDay: 500000,
    requestsPerMinute: 30,
    note: 'Free tier. Small models usually have a higher daily limit.'
  },
  openrouter: {
    name: 'OpenRouter',
    keyUrl: 'https://openrouter.ai/keys',
    requestsPerDay: 50,
    tokensPerDay: 1000000,
    requestsPerMinute: 20,
    note: 'Free models end with :free. The daily limit is lower without a credit balance.'
  },
  ollama: {
    name: 'Ollama (local)',
    keyUrl: 'https://ollama.com',
    requestsPerDay: null,
    tokensPerDay: null,
    requestsPerMinute: null,
    note: 'Runs on your computer. No daily request limit; speed depends on your hardware.'
  },
  openai: {
    name: 'OpenAI',
    keyUrl: 'https://platform.openai.com/api-keys',
    requestsPerDay: null,
    tokensPerDay: null,
    requestsPerMinute: null,
    note: 'Paid provider. Danavam does not enforce a daily limit.'
  },
  anthropic: {
    name: 'Anthropic',
    keyUrl: 'https://console.anthropic.com/settings/keys',
    requestsPerDay: null,
    tokensPerDay: null,
    requestsPerMinute: null,
    note: 'Paid provider. Danavam does not enforce a daily limit.'
  }
};

/**
 * Every free model Danavam knows about, in the order it will try them.
 * `quality` is only a hint for the UI; the waterfall uses the array order.
 */
const FREE_MODELS = [
  // NVIDIA NIM. The order is how fast the free trial endpoint actually
  // answers, measured against a real builder key on 2026-12-22, because a
  // model that is queued for two minutes is worse than a smaller one that
  // replies at once. `verified` records what that check saw. Nothing is
  // dropped for being slow: see MODEL_NOTES for the warnings instead.
  {
    provider: 'nvidia',
    model: 'nvidia/nemotron-3.5-lightning-30b-a3b',
    label: 'Nemotron 3.5 Lightning 30B',
    contextWindow: 262144,
    maxOutput: 8192,
    bestFor: 'Fast coding, tools and everyday tasks',
    quality: 3,
    verified: '2026-12-22: answers in ~1.5s, tool calling works'
  },
  {
    provider: 'nvidia',
    model: 'nvidia/nemotron-3.5-super-vl-120b-a12b',
    label: 'Nemotron 3.5 Super VL 120B',
    contextWindow: 131072,
    maxOutput: 8192,
    bestFor: 'Harder coding and screenshots (vision)',
    quality: 4,
    verified: '2026-12-22: answers in ~1.5s, tool calling works'
  },
  {
    provider: 'nvidia',
    model: 'qwen/qwen4-35b-a3b',
    label: 'Qwen 4 35B',
    contextWindow: 1048576,
    maxOutput: 8192,
    bestFor: 'Very large codebases and long documents',
    quality: 4,
    verified: '2026-12-22: answers in ~1.5s, tool calling works'
  },
  {
    provider: 'nvidia',
    model: 'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning',
    label: 'Nemotron 3 Nano Omni 30B',
    contextWindow: 131072,
    maxOutput: 8192,
    bestFor: 'Step-by-step reasoning on a small budget',
    quality: 3,
    verified: '2026-12-22: answers in ~5s, tool calling works'
  },
  {
    provider: 'nvidia',
    model: 'nvidia/nemotron-3-ultra-550b-a55b',
    label: 'Nemotron 3 Ultra 550B',
    contextWindow: 1048576,
    maxOutput: 8192,
    bestFor: 'Large reasoning and planning',
    quality: 5,
    verified: '2026-12-22: listed by /v1/models for this key, but chat/completions answered 404 "Not found for account" - an NVIDIA org entitlement, not the model (see MODEL_NOTES)'
  },
  {
    provider: 'nvidia',
    model: 'moonshotai/kimi-k3.1-pro',
    label: 'Kimi K3.1 Pro',
    contextWindow: 1048576,
    maxOutput: 8192,
    bestFor: 'Long documents and careful code review',
    quality: 5,
    verified: '2026-12-22: sent no answer within 170s on the free trial endpoint'
  },
  {
    provider: 'nvidia',
    model: 'minimaxai/minimax-m3.1-flash',
    label: 'MiniMax M3.1 Flash',
    contextWindow: 1000000,
    maxOutput: 8192,
    bestFor: 'Very large codebases',
    quality: 4,
    verified: '2026-12-22: sent no answer within 190s on the free trial endpoint'
  },
  {
    provider: 'nvidia',
    model: 'z-ai/glm-5.3-flash',
    label: 'GLM 5.3 Flash',
    contextWindow: 131072,
    maxOutput: 8192,
    bestFor: 'Quick edits and summaries',
    quality: 3,
    verified: '2026-12-22: answers, but the queue made the first token take ~124s'
  },

  // Groq
  {
    provider: 'groq',
    model: 'openai/gpt-oss-120b',
    label: 'GPT-OSS 120B',
    contextWindow: 131072,
    maxOutput: 32768,
    bestFor: 'Strong reasoning with fast answers',
    quality: 5,
    limits: { requestsPerDay: 1000, tokensPerDay: 200000 }
  },
  {
    provider: 'groq',
    model: 'openai/gpt-oss-20b',
    label: 'GPT-OSS 20B',
    contextWindow: 131072,
    maxOutput: 32768,
    bestFor: 'Fast everyday coding',
    quality: 3,
    limits: { requestsPerDay: 1000, tokensPerDay: 500000 }
  },
  {
    provider: 'groq',
    model: 'llama-3.3-70b-versatile',
    label: 'Llama 3.3 70B',
    contextWindow: 131072,
    maxOutput: 8192,
    bestFor: 'General coding and explanations',
    quality: 4,
    limits: { requestsPerDay: 1000, tokensPerDay: 100000 }
  },
  {
    provider: 'groq',
    model: 'llama-3.1-8b-instant',
    label: 'Llama 3.1 8B Instant',
    contextWindow: 131072,
    maxOutput: 8192,
    bestFor: 'Very fast small tasks',
    quality: 2,
    limits: { requestsPerDay: 14400, tokensPerDay: 500000 }
  },
  {
    provider: 'groq',
    model: 'moonshotai/kimi-k2-instruct',
    label: 'Kimi K2 Instruct',
    contextWindow: 262144,
    maxOutput: 8192,
    bestFor: 'Long context and tool use',
    quality: 4,
    limits: { requestsPerDay: 1000, tokensPerDay: 300000 }
  },
  {
    provider: 'groq',
    model: 'qwen/qwen3-32b',
    label: 'Qwen 3 32B',
    contextWindow: 32768,
    maxOutput: 8192,
    bestFor: 'Small, fast coding tasks',
    quality: 3,
    limits: { requestsPerDay: 1000, tokensPerDay: 300000 }
  },

  // OpenRouter free models
  {
    provider: 'openrouter',
    model: 'meta-llama/llama-3.3-70b-instruct:free',
    label: 'Llama 3.3 70B (free)',
    contextWindow: 131072,
    maxOutput: 8192,
    bestFor: 'General coding when NVIDIA and Groq are busy',
    quality: 4
  },
  {
    provider: 'openrouter',
    model: 'deepseek/deepseek-r1:free',
    label: 'DeepSeek R1 (free)',
    contextWindow: 65536,
    maxOutput: 8192,
    bestFor: 'Step-by-step reasoning and debugging',
    quality: 4
  },
  {
    provider: 'openrouter',
    model: 'qwen/qwen-2.5-coder-32b-instruct:free',
    label: 'Qwen 2.5 Coder 32B (free)',
    contextWindow: 32768,
    maxOutput: 8192,
    bestFor: 'Code edits and small projects',
    quality: 3
  },
  {
    provider: 'openrouter',
    model: 'google/gemma-3-27b-it:free',
    label: 'Gemma 3 27B (free)',
    contextWindow: 128000,
    maxOutput: 8192,
    bestFor: 'Reading and explaining code',
    quality: 3
  },
  {
    provider: 'openrouter',
    model: 'mistralai/mistral-small-3.1-24b-instruct:free',
    label: 'Mistral Small 3.1 (free)',
    contextWindow: 131072,
    maxOutput: 8192,
    bestFor: 'Fast general tasks',
    quality: 3
  },

  // Local Ollama
  {
    provider: 'ollama',
    model: 'qwen2.5-coder',
    label: 'Qwen 2.5 Coder (local)',
    contextWindow: 32768,
    maxOutput: 8192,
    bestFor: 'Private coding with no daily limit',
    quality: 3
  },
  {
    provider: 'ollama',
    model: 'llama3.1',
    label: 'Llama 3.1 (local)',
    contextWindow: 32768,
    maxOutput: 8192,
    bestFor: 'Private general tasks',
    quality: 2
  }
];

// The order used after a free limit is reached. Only models that run on the
// user's machine or a free provider appear here.
const WATERFALL = [
  { provider: 'nvidia', model: 'nvidia/nemotron-3.5-lightning-30b-a3b' },
  { provider: 'groq', model: 'openai/gpt-oss-120b' },
  { provider: 'openrouter', model: 'meta-llama/llama-3.3-70b-instruct:free' },
  { provider: 'ollama', model: 'qwen2.5-coder' }
];

/**
 * What a live check against a real free key saw for a model, when that is
 * something the user should know before choosing it. These are warnings, not
 * exclusions: every model here is a real, free-to-try model on the provider's
 * portal, and a different account or a quieter hour may serve it fine. The
 * waterfall still falls back past it, and `danavam models --check` re-tests
 * the truth for the key in front of it.
 *
 *   kind: 'account'  the endpoint has it, this key's account does not
 *         'slow'     it answers, but far too slowly to code with
 *         'retired'  the provider has taken it away for good
 */
/**
 * NVIDIA's own wording for this is "Function '<uuid>': Not found for account
 * '<id>'". Checked live on 2026-12-22: the model is in GET /v1/models for the
 * same key, the id and URL match NVIDIA's API reference, and the function uuid
 * in the error changed between two calls minutes apart - so nothing about the
 * request is wrong. On NVIDIA's developer forums other accounts call this
 * exact model while a different subset of models 404s for them (one user: 54
 * of 84), and the same function uuid appears for different users. It is an
 * org-level entitlement on the hosted endpoints, which only NVIDIA can grant.
 */
const ACCOUNT_404_FIX = 'This is NVIDIA\'s account entitlement for hosted endpoints, not a Danavam or model-id problem: the same model answers for other accounts. Use a model that does answer for this key. To chase the entitlement: regenerate the key at https://build.nvidia.com/settings/api-keys, check that the key belongs to the right organization at https://org.ngc.nvidia.com, then ask NVIDIA to enable "Public API Endpoints" for your org (help@build.nvidia.com or the Access/Accounts board on forums.developer.nvidia.com).';

const MODEL_NOTES = {
  'nvidia/nemotron-3-ultra-550b-a55b': {
    provider: 'nvidia',
    kind: 'account',
    checked: '2026-12-22',
    note: 'listed by GET /v1/models for this key and documented at integrate.api.nvidia.com, but chat/completions answered 404 "Not found for account". Other NVIDIA accounts call this model fine, so it is the account, not the model',
    fix: ACCOUNT_404_FIX
  },
  'moonshotai/kimi-k3.1-pro': {
    provider: 'nvidia',
    kind: 'slow',
    checked: '2026-12-22',
    note: 'the free trial endpoint sent no answer at all within 170 seconds',
    fix: 'Pick a Nemotron or Qwen model for interactive work, or raise DANAVAM_UPSTREAM_FIRST_BYTE_MS if you are happy to wait.'
  },
  'minimaxai/minimax-m3.1-flash': {
    provider: 'nvidia',
    kind: 'slow',
    checked: '2026-12-22',
    note: 'the free trial endpoint sent no answer at all within 190 seconds',
    fix: 'Pick a Nemotron or Qwen model for interactive work, or raise DANAVAM_UPSTREAM_FIRST_BYTE_MS if you are happy to wait.'
  },
  'nvidia/nemotron-3.5-bolt-e4b': {
    provider: 'nvidia',
    kind: 'slow',
    checked: '2026-12-22',
    note: 'the free trial endpoint sent no answer at all within 190 seconds',
    fix: 'Pick a Nemotron or Qwen model for interactive work, or raise DANAVAM_UPSTREAM_FIRST_BYTE_MS if you are happy to wait.'
  },
  'z-ai/glm-5.3-flash': {
    provider: 'nvidia',
    kind: 'slow',
    checked: '2026-12-22',
    note: 'answers correctly, but the queue made the first token take about 124 seconds',
    fix: 'Pick a Nemotron or Qwen model for interactive work, or raise DANAVAM_UPSTREAM_FIRST_BYTE_MS if you are happy to wait.'
  },
  'mistralai/mistral-large-4-1t-a52b': {
    provider: 'nvidia',
    kind: 'retired',
    checked: '2026-12-22',
    note: 'NVIDIA answered 410 Gone: the model reached end of life on 2026-12-15 and is no longer on build.nvidia.com',
    fix: 'Use qwen/qwen4-35b-a3b instead.'
  }
};

/**
 * The explanation for a 404 whose body is NVIDIA's "not found for account",
 * whatever the model. The subset of models this hits is per account, so a
 * model Danavam has no note about can fail exactly the same way.
 */
function accountErrorHint(provider, errorText) {
  if (provider !== 'nvidia') return null;
  if (!/not found for account|is not found/i.test(String(errorText || ''))) return null;
  return ACCOUNT_404_FIX;
}

/**
 * What Danavam has seen about a model, or null when it has nothing to add.
 * The provider is checked too, because the same id can be fine elsewhere.
 */
function modelNote(provider, model) {
  const entry = MODEL_NOTES[model];
  if (!entry) return null;
  if (provider && entry.provider && entry.provider !== provider) return null;
  return { model, ...entry };
}

const WARNING_BANDS = [50, 60, 70, 80, 90, 95];

function estimateTokens(text) {
  if (!text) return 0;
  const str = typeof text === 'string' ? text : JSON.stringify(text);
  let ascii = 0;
  let wide = 0;
  for (let i = 0; i < str.length; i++) {
    if (str.charCodeAt(i) < 128) ascii++;
    else wide++;
  }
  return Math.ceil(ascii / 3.5 + wide);
}

function dayKey(now = new Date()) {
  const year = now.getFullYear();
  const month = String(now.getMonth() + 1).padStart(2, '0');
  const day = String(now.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function usageFile(env = process.env) {
  return env.DANAVAM_USAGE_FILE || path.join(paths.danavamHome(env), 'usage.json');
}

function limitsFile(env = process.env) {
  return env.DANAVAM_LIMITS_FILE || path.join(paths.danavamHome(env), 'limits.json');
}

function readLimits(env = process.env) {
  return store.readJson(limitsFile(env), {}) || {};
}

function emptyUsage(day = dayKey()) {
  return { day, providers: {}, models: {}, warned: {} };
}

function readUsage(env = process.env) {
  const raw = store.readJson(usageFile(env), null);
  const day = dayKey();
  if (!raw || raw.day !== day) return emptyUsage(day);
  return {
    day,
    providers: raw.providers && typeof raw.providers === 'object' ? raw.providers : {},
    models: raw.models && typeof raw.models === 'object' ? raw.models : {},
    warned: raw.warned && typeof raw.warned === 'object' ? raw.warned : {}
  };
}

function writeUsage(usage, env = process.env) {
  try {
    store.writeJsonAtomic(usageFile(env), usage);
  } catch { /* usage tracking must never break a request */ }
  return usage;
}

/**
 * C007: Per-model daily budget guard.
 * Warns before a single very large request can eat the rest of the day.
 * Returns { allowed: true } or { allowed: false, reason, remaining, estimate }.
 */
function checkBudgetGuard(provider, model, estimatedTokens, env = process.env) {
  const limit = limitFor(provider, model, env);
  if (!Number.isFinite(limit.tokensPerDay) || limit.tokensPerDay <= 0) {
    return { allowed: true };
  }
  const usage = readUsage(env);
  const modelUsage = usage.models[modelKey(provider, model)] || {};
  const used = modelUsage.tokens || 0;
  const remaining = Math.max(0, limit.tokensPerDay - used);
  // If this single request would use more than 80% of remaining tokens, warn.
  if (estimatedTokens > remaining * 0.8) {
    return {
      allowed: true,
      warned: true,
      reason: `This request (~${formatNumber(estimatedTokens)} tokens) may use most of your remaining daily budget (~${formatNumber(remaining)} tokens left).`,
      remaining,
      estimate: estimatedTokens
    };
  }
  return { allowed: true };
}

function modelKey(provider, model) {
  return `${provider}:${model}`;
}

/** The effective limit for one model. User overrides win over defaults. */
function limitFor(provider, model, env = process.env) {
  const base = PROVIDER_LIMITS[provider] || {
    name: provider,
    keyUrl: '',
    requestsPerDay: null,
    tokensPerDay: null,
    requestsPerMinute: null,
    note: ''
  };
  const entry = FREE_MODELS.find(m => m.provider === provider && m.model === model);
  const overrides = readLimits(env);
  const providerOverride = overrides[provider] && typeof overrides[provider] === 'object' ? overrides[provider] : {};
  const modelOverride = overrides[modelKey(provider, model)] && typeof overrides[modelKey(provider, model)] === 'object'
    ? overrides[modelKey(provider, model)]
    : {};
  // Where these numbers came from. A number the user wrote is a fact for
  // Danavam; a number Danavam ships is an estimate the provider may change.
  const source = Object.keys(modelOverride).length
    ? 'limits.json (model)'
    : Object.keys(providerOverride).length
      ? 'limits.json (provider)'
      : 'danavam-default';
  return {
    ...base,
    ...(entry?.limits || {}),
    ...providerOverride,
    ...modelOverride,
    source,
    // "warn": false in limits.json turns the in-answer notices off for this
    // provider without changing any limit.
    warn: overrides.warn === false ? false : providerOverride.warn !== false,
    estimated: source === 'danavam-default'
  };
}

function increment(bucket, requests, tokens) {
  bucket.requests = (bucket.requests || 0) + requests;
  bucket.tokens = (bucket.tokens || 0) + tokens;
  return bucket;
}

/**
 * Record one or more provider calls. Returns the updated usage object.
 * Safe to call on every request: a failure is ignored.
 */
function recordUsage({ provider, model, requests = 1, inputTokens = 0, outputTokens = 0 }, env = process.env) {
  if (!provider) return readUsage(env);
  const usage = readUsage(env);
  const tokens = Math.max(0, Number(inputTokens) || 0) + Math.max(0, Number(outputTokens) || 0);
  increment(usage.providers[provider] || (usage.providers[provider] = {}), requests, tokens);
  if (model) increment(usage.models[modelKey(provider, model)] || (usage.models[modelKey(provider, model)] = {}), requests, tokens);
  return writeUsage(usage, env);
}

function percent(used, limit) {
  if (!Number.isFinite(limit) || limit <= 0) return null;
  return Math.min(100, Math.round((used / limit) * 100));
}

function usageRow(provider, model, usage, env) {
  const limit = limitFor(provider, model, env);
  const providerUsage = usage.providers[provider] || {};
  const modelUsage = model ? usage.models[modelKey(provider, model)] || {} : providerUsage;
  const requests = modelUsage.requests || 0;
  const tokens = modelUsage.tokens || 0;
  const requestPercent = percent(requests, limit.requestsPerDay);
  const tokenPercent = percent(tokens, limit.tokensPerDay);
  const values = [requestPercent, tokenPercent].filter(value => value !== null);
  const usedPercent = values.length ? Math.max(...values) : null;
  return {
    provider,
    model,
    name: limit.name,
    keyUrl: limit.keyUrl,
    note: limit.note,
    estimated: limit.estimated,
    source: limit.source,
    warn: limit.warn,
    requests,
    tokens,
    requestsPerDay: limit.requestsPerDay,
    tokensPerDay: limit.tokensPerDay,
    requestsPerMinute: limit.requestsPerMinute,
    requestPercent,
    tokenPercent,
    percent: usedPercent,
    remainingRequests: Number.isFinite(limit.requestsPerDay) ? Math.max(0, limit.requestsPerDay - requests) : null,
    remainingTokens: Number.isFinite(limit.tokensPerDay) ? Math.max(0, limit.tokensPerDay - tokens) : null
  };
}

function report(env = process.env) {
  const usage = readUsage(env);
  return {
    day: usage.day,
    checked: LIMITS_CHECKED,
    // Machine-readable honesty: these numbers are local defaults unless the
    // user wrote them in limits.json.
    estimated: true,
    note: 'Daily limits are local Danavam estimates, not provider messages. Override them in ~/.danavam/limits.json.',
    providers: Object.keys(PROVIDER_LIMITS).map(provider => usageRow(provider, null, usage, env)),
    models: FREE_MODELS.map(entry => ({ ...entry, ...usageRow(entry.provider, entry.model, usage, env) })),
    waterfall: WATERFALL.map(step => ({ ...step }))
  };
}

function bandFor(value) {
  if (value === null || value === undefined) return null;
  let band = null;
  for (const candidate of WARNING_BANDS) {
    if (value >= candidate) band = candidate;
  }
  return band;
}

/**
 * Return warning messages that have not been shown today. The warning is
 * marked as shown before returning, so a chat does not repeat it on every
 * message. A new 10% band produces a new warning.
 */
function takeWarnings(env = process.env) {
  const usage = readUsage(env);
  const warnings = [];
  let changed = false;
  for (const provider of Object.keys(PROVIDER_LIMITS)) {
    const row = usageRow(provider, null, usage, env);
    if (row.percent === null) continue;
    if (row.warn === false) continue;
    const band = bandFor(row.percent);
    if (band === null) continue;
    const last = Number(usage.warned[provider] || 0);
    if (band <= last) continue;
    usage.warned[provider] = band;
    changed = true;
    const left = [];
    if (row.remainingRequests !== null) left.push(`${formatNumber(row.remainingRequests)} requests`);
    if (row.remainingTokens !== null) left.push(`${formatNumber(row.remainingTokens)} tokens`);
    const level = band >= 90 ? 'critical' : band >= 70 ? 'warn' : 'info';
    warnings.push({
      level,
      provider,
      band,
      percent: row.percent,
      estimated: row.estimated,
      // Be explicit: this is Danavam's local ledger, not an error from the
      // provider. Users have mistaken it for a hard NVIDIA/Groq limit.
      message: `${row.name}: ~${row.percent}% of Danavam's local daily estimate used today` +
        (left.length ? ` (about ${left.join(', ')} left)` : '') +
        `. Not a provider message. At 100% Danavam moves to the next free model.`
    });
  }
  if (changed) writeUsage(usage, env);
  return warnings;
}

/** A one-line reminder for every provider already over 50% today. */
function usageReminders(env = process.env, threshold = 50) {
  const usage = readUsage(env);
  const lines = [];
  for (const provider of Object.keys(PROVIDER_LIMITS)) {
    const row = usageRow(provider, null, usage, env);
    if (row.percent === null || row.percent < threshold) continue;
    const left = [];
    if (row.remainingRequests !== null) left.push(`${formatNumber(row.remainingRequests)} requests left`);
    if (row.remainingTokens !== null) left.push(`${formatNumber(row.remainingTokens)} tokens left`);
    lines.push(`${row.name}: ${row.percent}% used` + (left.length ? ' · ' + left.join(' · ') : ''));
  }
  return lines;
}

/**
 * The order Danavam tries after a limit: current model first, then the
 * waterfall. A provider whose local daily estimate is already at 100% moves
 * to the end of the list, so a healthy provider is tried first. It stays in
 * the list as a last resort: the local estimate can be wrong, and a real 429
 * is the only authority.
 */
function waterfallFor(currentProvider = null, currentModel = null, { env = process.env, configured = null, skipExhausted = true } = {}) {
  const out = [];
  const usage = skipExhausted ? readUsage(env) : null;
  const add = (provider, model, force = false) => {
    if (!provider || !model) return;
    if (!PROVIDER_LIMITS[provider]) return;
    if (out.some(item => item.provider === provider && item.model === model)) return;
    if (configured && !configured(provider)) return;
    let exhausted = false;
    if (usage && !force) {
      const row = usageRow(provider, null, usage, env);
      exhausted = row.percent !== null && row.percent >= 100;
    }
    out.push({ provider, model, exhausted, force });
  };
  // The model the user chose is always tried first: the local estimate can be
  // wrong, and only the provider can say for sure that a quota is used up.
  if (currentProvider && currentModel) add(currentProvider, currentModel, true);
  for (const step of WATERFALL) add(step.provider, step.model);
  const head = out.filter(item => item.force);
  const rest = out.filter(item => !item.force);
  const ordered = head
    .concat(rest.filter(item => !item.exhausted))
    .concat(rest.filter(item => item.exhausted));
  return ordered.map(({ provider, model }) => ({ provider, model }));
}

function formatNumber(value) {
  const number = Number(value) || 0;
  if (number >= 1000000) return (number / 1000000).toFixed(number >= 10000000 ? 0 : 1) + 'M';
  if (number >= 1000) return (number / 1000).toFixed(number >= 10000 ? 0 : 1) + 'K';
  return String(number);
}

function shortContext(value) {
  const number = Number(value) || 0;
  if (number >= 1000000) return (number / 1000000).toFixed(1) + 'M';
  if (number >= 1000) return Math.round(number / 1000) + 'K';
  return String(number);
}

function formatReport({ chalk = null, env = process.env, all = false } = {}) {
  const data = report(env);
  const color = (fn, value) => (chalk && typeof chalk[fn] === 'function' ? chalk[fn](value) : value);
  const lines = [];
  lines.push(color('bold', 'Free models and daily limits'));
  lines.push(color('gray', `Checked ${data.checked}. Providers can change these numbers. Your use resets at local midnight.`));
  lines.push(color('gray', 'These daily numbers are Danavam estimates, not provider messages. Turn the in-answer notices off with "warn": false in limits.json.'));
  lines.push('');

  const groups = new Map();
  for (const model of data.models) {
    if (!all && !PROVIDER_LIMITS[model.provider]) continue;
    if (!groups.has(model.provider)) groups.set(model.provider, []);
    groups.get(model.provider).push(model);
  }

  for (const [provider, models] of groups) {
    const providerRow = data.providers.find(item => item.provider === provider);
    if (!providerRow) continue;
    const limitText = providerRow.requestsPerDay === null
      ? 'no daily request limit'
      : `${formatNumber(providerRow.requestsPerDay)} requests/day` +
        (providerRow.tokensPerDay === null ? '' : ` and ${formatNumber(providerRow.tokensPerDay)} tokens/day`);
    lines.push(color('cyan', providerRow.name) + color('gray', ' — ' + limitText + (providerRow.estimated ? ' (estimate)' : '')));
    lines.push('  ' + 'Model'.padEnd(48) + 'Context'.padEnd(9) + 'Used today'.padEnd(14) + 'Left');
    for (const model of models) {
      const used = model.percent === null ? 'no limit' : `${model.percent}%`;
      const left = model.remainingRequests === null
        ? 'no limit'
        : `${formatNumber(model.remainingRequests)} req`;
      lines.push('  ' + model.model.slice(0, 47).padEnd(48) + shortContext(model.contextWindow).padEnd(9) + used.padEnd(14) + left);
    }
    lines.push(color('gray', `  Key page: ${providerRow.keyUrl}`));
    lines.push('');
  }

  lines.push(color('bold', 'Waterfall after a limit'));
  lines.push('  ' + data.waterfall.map(step => `${step.provider}:${step.model}`).join('  →  '));
  lines.push(color('gray', '  Danavam tries the next free model automatically. Local Ollama has no daily limit.'));
  lines.push('');
  lines.push(color('gray', 'Change a model any time: danavam claude <provider> -m <model>'));
  lines.push(color('gray', 'Use your own limits: edit ~/.danavam/limits.json'));
  return lines.join('\n');
}

module.exports = {
  LIMITS_CHECKED,
  PROVIDER_LIMITS,
  FREE_MODELS,
  WATERFALL,
  MODEL_NOTES,
  modelNote,
  ACCOUNT_404_FIX,
  accountErrorHint,
  WARNING_BANDS,
  dayKey,
  estimateTokens,
  estimateRequestTokensFull,
  countTokens,
  checkBudgetGuard,
  usageFile,
  limitsFile,
  readLimits,
  readUsage,
  recordUsage,
  limitFor,
  report,
  takeWarnings,
  usageReminders,
  waterfallFor,
  formatReport,
  formatNumber,
  shortContext
};
