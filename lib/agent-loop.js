/**
 * One agent's tool-using conversation, checkpointed after every step.
 *
 * The conversation is saved to the task (conversations/<key>.json) after
 * each model reply and after each tool result, so a crash or pause resumes
 * mid-agent. On resume, a tool call that was started but whose result was
 * never recorded is re-run only if it is idempotent (reads, page loads);
 * anything else gets an explicit "interrupted, not repeated" result so the
 * model checks the effect instead of doing it twice.
 */

const registry = require('./tool-registry');
const { redactText } = require('./redact');

class ControlInterrupt extends Error {
  constructor(kind, by = null) {
    super(kind === 'pause' ? 'Task paused' : 'Task cancelled');
    this.name = 'ControlInterrupt';
    this.kind = kind;
    this.by = by;
  }
}

class BudgetExceeded extends Error {
  constructor(reason) {
    super('Budget exceeded: ' + reason);
    this.name = 'BudgetExceeded';
    this.reason = reason;
  }
}

/** The first JSON object in a model reply (fenced or bare), or null. */
function extractJson(text) {
  if (!text) return null;
  const candidates = [];
  const fence = /```(?:json)?\s*([\s\S]*?)```/gi;
  let m;
  while ((m = fence.exec(text))) candidates.push(m[1]);
  const first = text.indexOf('{');
  const last = text.lastIndexOf('}');
  if (first !== -1 && last > first) candidates.push(text.slice(first, last + 1));
  for (const c of candidates) {
    try {
      const value = JSON.parse(c.trim());
      if (value && typeof value === 'object') return value;
    } catch { /* next */ }
  }
  // Balanced-brace scan from each '{' (handles prose after the object).
  for (let start = text.indexOf('{'); start !== -1 && start < text.length; start = text.indexOf('{', start + 1)) {
    let depth = 0;
    let inString = false;
    let escaped = false;
    for (let i = start; i < text.length; i++) {
      const ch = text[i];
      if (inString) {
        if (escaped) escaped = false;
        else if (ch === '\\') escaped = true;
        else if (ch === '"') inString = false;
        continue;
      }
      if (ch === '"') inString = true;
      else if (ch === '{') depth++;
      else if (ch === '}' && --depth === 0) {
        try {
          const value = JSON.parse(text.slice(start, i + 1));
          if (value && typeof value === 'object') return value;
        } catch { /* keep scanning */ }
        break;
      }
    }
  }
  return null;
}

/**
 * Token estimate. ASCII text is about 3.5 characters per token; non-ASCII
 * text (Hindi, Chinese, emoji, code points) is usually closer to one token
 * per character, so count it separately instead of under-budgeting it.
 */
function countTokens(text) {
  if (!text) return 0;
  let ascii = 0;
  let wide = 0;
  for (let i = 0; i < text.length; i++) {
    if (text.charCodeAt(i) < 128) ascii++;
    else wide++;
  }
  return Math.ceil(ascii / 3.5 + wide);
}

/**
 * C011: Cache token estimates per message to avoid re-stringifying on every turn.
 * Keys are message content hashes; values are token counts.
 */
const tokenCache = new Map();
const MAX_TOKEN_CACHE = 10000;

function cachedEstimate(text) {
  if (!text) return 0;
  const key = typeof text === 'string' ? text : JSON.stringify(text);
  const hash = key.length > 500 ? `${key.length}:${hashString(key.slice(0, 500))}` : key;
  const cached = tokenCache.get(hash);
  if (cached !== undefined) return cached;
  const tokens = countTokens(text);
  if (tokenCache.size >= MAX_TOKEN_CACHE) {
    // Remove oldest 20%
    const keysToDelete = [...tokenCache.keys()].slice(0, 2000);
    for (const k of keysToDelete) tokenCache.delete(k);
  }
  tokenCache.set(hash, tokens);
  return tokens;
}

function hashString(str) {
  let hash = 0;
  for (let i = 0; i < str.length; i++) {
    hash = ((hash << 5) - hash) + str.charCodeAt(i);
    hash |= 0;
  }
  return Math.abs(hash).toString(36);
}

function estimateTokens(messages) {
  let tokens = 0;
  for (const m of messages) {
    tokens += cachedEstimate(contentText(m.content));
    if (m.tool_calls) tokens += cachedEstimate(JSON.stringify(m.tool_calls));
  }
  return tokens;
}

function contentText(content) {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) return content.map(p => (p && typeof p.text === 'string' ? p.text : '')).join('\n');
  return content == null ? '' : String(content);
}

function estimateTokens(messages) {
  let tokens = 0;
  for (const m of messages) {
    tokens += countTokens(contentText(m.content));
    if (m.tool_calls) tokens += countTokens(JSON.stringify(m.tool_calls));
  }
  return tokens;
}

function shortenText(text, limit) {
  if (text.length <= limit) return text;
  const head = Math.max(120, Math.floor(limit * 0.55));
  const tail = Math.max(80, Math.floor(limit * 0.3));
  const middle = text.length - head - tail;
  return text.slice(0, head) + `\n… [${middle} characters omitted] …\n` + text.slice(-tail);
}

/** A short, useful note about the steps that no longer fit. */
function summarizeOmitted(omitted) {
  const tools = new Set();
  const actions = [];
  let lastText = '';
  for (const m of omitted) {
    if (m.role === 'assistant') {
      for (const tc of m.tool_calls || []) {
        const name = tc.function?.name;
        if (name) tools.add(name);
      }
      if (typeof m.content === 'string' && m.content.trim()) {
        lastText = m.content.trim().replace(/\s+/g, ' ').slice(0, 260);
      }
    }
  }
  // The most recent omitted calls are the most useful reminder.
  for (const m of omitted.slice(-40)) {
    for (const tc of m.tool_calls || []) {
      let args = {};
      try { args = JSON.parse(tc.function?.arguments || '{}'); } catch { /* keep going */ }
      const detail = args.command || args.path || args.url || args.selector || args.searchText || args.query || args.name;
      if (detail && actions.length < 8) actions.push(`${tc.function?.name}: ${String(detail).replace(/\s+/g, ' ').slice(0, 110)}`);
    }
  }
  return { tools: [...tools], actions: [...new Set(actions)], lastText };
}

/**
 * Keep the conversation inside the model's context window.
 *
 * Order of work (C008-C012):
 *   1. First check if we're over the warning threshold (70% by default).
 *      Only then prune old large tool results (keep head+tail where errors are).
 *   2. Drop the oldest complete steps, never splitting a tool call from its
 *      result, and leave ONE clear compaction note with before/after tokens.
 *   3. If a few recent results are still too large, shorten those too (newest last).
 *   4. Always keep system prompt (index 0) and newest user turn, even at 95%.
 *
 * The system prompt and the original task always stay in place.
 */
function fitContext(messages, budgetTokens, options = {}) {
  if (!Array.isArray(messages) || messages.length === 0) return messages;
  const budget = Math.max(1000, Number(budgetTokens) || 0);
  const currentTokens = estimateTokens(messages);
  if (currentTokens <= budget) return messages;

  const warningThreshold = options.warningThreshold || 0.7; // 70%
  const preserveRecentTurns = options.preserveRecentTurns || 5;
  const preserveSystemPrompt = options.preserveSystemPrompt !== false;

  const beforeTokens = currentTokens;
  const out = messages.map(m => ({ ...m }));

  // C008: Only prune old tool results after crossing warning threshold
  if (currentTokens > budget * warningThreshold) {
    const keepTail = Math.min(preserveRecentTurns * 2, Math.max(4, out.length - 2));
    const recentStart = Math.max(2, out.length - keepTail);

    const shortenOldToolResults = limit => {
      for (let i = 2; i < recentStart; i++) {
        if (out[i].role !== 'tool') continue;
        const text = contentText(out[i].content);
        if (text.length > limit) out[i].content = shortenText(text, limit);
      }
    };
    for (const limit of [6000, 1800, 500]) {
      shortenOldToolResults(limit);
      if (estimateTokens(out) <= budget) {
        const afterTokens = estimateTokens(out);
        if (options.onCompacted) options.onCompacted(beforeTokens, afterTokens, 'tool-results');
        return out;
      }
    }
  }

  // C009/C012: Remove oldest complete steps, preserving system prompt + newest user turn
  const head = preserveSystemPrompt ? out.slice(0, 1) : [];
  const userTurns = out.filter((m, i) => i > 0 && m.role === 'user');
  const newestUserTurn = userTurns.length ? userTurns[userTurns.length - 1] : null;

  let cut = 1; // Start after system prompt
  // Remove one complete step at a time. If a step starts with an assistant
  // tool call, its tool results are removed with it.
  while (cut < out.length - preserveRecentTurns && estimateTokens([...head, ...out.slice(cut)]) > budget) {
    cut++;
    while (cut < out.length && out[cut].role === 'tool') cut++;
  }
  while (cut < out.length && out[cut].role === 'tool') cut++;

  // Build the tail, ensuring the newest user turn is preserved
  const omitted = out.slice(1, cut);
  let tail = out.slice(cut);

  // C012: If the newest user turn was cut, put it back at the start of tail
  if (newestUserTurn && !tail.some(m => m === newestUserTurn)) {
    const idx = out.findIndex(m => m === newestUserTurn);
    if (idx >= 0 && idx < cut) {
      // Find the assistant message that goes with it
      let pairStart = idx;
      while (pairStart > 1 && out[pairStart - 1].role === 'tool') pairStart--;
      if (out[pairStart - 1]?.role === 'assistant') pairStart--;
      const preserved = out.slice(pairStart, idx + 1);
      tail = [...preserved, ...tail];
    }
  }

  // C010: One clear compaction message with before/after tokens
  const summary = summarizeOmitted(omitted);
  const parts = [
    `Context compacted: ${beforeTokens} → ${estimateTokens([...head, ...tail])} tokens (${omitted.length} messages removed).`,
    summary.tools.length ? `Tools used: ${summary.tools.join(', ')}.` : '',
    summary.actions.length ? `Recent: ${summary.actions.join(' | ')}.` : '',
    summary.lastText ? `Last note: "${summary.lastText}"` : '',
    'Continue from the latest messages. Re-read a file before changing it if you no longer have its content.'
  ].filter(Boolean);
  const note = { role: 'user', content: `(${parts.join(' ')})` };
  let fitted = [...head, note, ...tail];

  // C010: Report compaction with before/after
  if (options.onCompacted) options.onCompacted(beforeTokens, estimateTokens(fitted), 'steps-removed');

  if (estimateTokens(fitted) > budget) {
    // Rare: a few recent tool results are themselves larger than the budget.
    // Shorten them in stages, newest last, so the model keeps the latest turn.
    for (const limit of [3000, 1000, 300]) {
      for (let i = 2; i < fitted.length; i++) {
        if (fitted[i].role !== 'tool') continue;
        const text = contentText(fitted[i].content);
        if (text.length > limit) fitted[i].content = shortenText(text, limit);
      }
      if (estimateTokens(fitted) <= budget) break;
    }
  }

  if (estimateTokens(fitted) > budget) {
    // A very large pasted file or an old assistant answer can be bigger than
    // the whole window. Keep the start and end, where the instructions and
    // the conclusion usually are, and leave a clear omission note.
    for (const limit of [6000, 2000, 600]) {
      for (let i = 2; i < fitted.length; i++) {
        if (fitted[i].role === 'tool') continue;
        const text = contentText(fitted[i].content);
        if (text.length > limit) fitted[i].content = shortenText(text, limit);
      }
      if (estimateTokens(fitted) <= budget) break;
    }
  }

  if (estimateTokens(fitted) > budget) {
    // Last resort: the original task or the system prompt itself can be a
    // huge pasted file. Keep their start and end too, or the request keeps
    // failing with the provider's "context too long" error.
    for (const limit of [12000, 4000, 1200]) {
      for (const i of [1, 0]) {
        if (!fitted[i]) continue;
        const text = contentText(fitted[i].content);
        if (text.length > limit) fitted[i].content = shortenText(text, limit);
      }
      if (estimateTokens(fitted) <= budget) break;
    }
  }

  return fitted;
}

/**
 * Run an agent to completion. Resolves
 *   { text, json, turns, toolCalls, provider, model, finished }
 * `finished` is false when the agent hit its turn limit.
 */
async function runAgent({
  router,
  candidates,
  role,
  gateway,
  task,
  key,
  systemText,
  userText,
  maxTurns = role.maxTurns || 20,
  maxTokens = 4096,
  signal = null,
  checkControl = () => null,
  useTools = true,
  requirements = {}
}) {
  const saved = task.loadConversation(key);
  if (saved && saved.done) {
    return { ...saved.result, resumed: true };
  }
  const tools = useTools && gateway ? gateway.definitionsFor(role) : [];
  let state = saved && Array.isArray(saved.messages) && saved.messages.length
    ? saved
    : { key, role: role.id, messages: [{ role: 'system', content: systemText }, { role: 'user', content: userText }], turns: 0, toolCalls: 0, done: false };
  const save = () => task.saveConversation(key, state);
  if (!saved) {
    save();
    task.event('agent_start', { key, role: role.id, tools: tools.map(t => t.name) }, { agent: role.id, message: `${role.name} started` });
  } else {
    task.event('agent_resume', { key, role: role.id, turns: state.turns }, { agent: role.id, message: `${role.name} resumed after ${state.turns} turn(s)` });
  }

  const interruptIfNeeded = () => {
    const control = checkControl();
    if (control) throw new ControlInterrupt(control.command, control.by);
    const over = task.budgetExceeded();
    if (over) throw new BudgetExceeded(over);
  };

  const runToolCall = async (tc) => {
    let args = {};
    let badArgs = null;
    try { args = tc.function?.arguments ? JSON.parse(tc.function.arguments) : {}; } catch (error) { badArgs = error.message; }
    if (badArgs || !args || typeof args !== 'object' || Array.isArray(args)) {
      return JSON.stringify({ error: `The arguments for ${tc.function?.name} were not a valid JSON object (${badArgs || 'wrong type'}). Call the tool again with valid JSON.` });
    }
    let outcome;
    try {
      outcome = await gateway.call(role, tc.function.name, args, { callId: tc.id, agentId: role.id });
    } catch (error) {
      if (error.cancelled) throw new ControlInterrupt('cancel');
      throw error;
    }
    return outcome.content;
  };

  // Resume: answer tool calls that were cut off by a crash or pause.
  const last = [...state.messages].reverse().find(m => m.role === 'assistant');
  if (last && Array.isArray(last.tool_calls)) {
    const answered = new Set(state.messages.filter(m => m.role === 'tool').map(m => m.tool_call_id));
    for (const tc of last.tool_calls) {
      if (answered.has(tc.id)) continue;
      let args = {};
      try { args = JSON.parse(tc.function?.arguments || '{}'); } catch { /* treated as not idempotent */ }
      const name = gateway ? gateway.executor._mapToolName(tc.function?.name) : tc.function?.name;
      let content;
      if (gateway && registry.isIdempotentCall(name, args)) {
        content = await runToolCall(tc);
        task.event('tool_replayed', { callId: tc.id, tool: name }, { agent: role.id, message: `Re-ran interrupted read-only call ${name}` });
      } else {
        content = JSON.stringify({ error: `INTERRUPTED: ${name} was started before Danavam stopped, and its result was not recorded. It was NOT repeated automatically, because repeating it might do the same thing twice. Check its effect first (read the file, list processes, etc.) and only then decide whether to run it again.` });
        task.event('tool_not_replayed', { callId: tc.id, tool: name }, { agent: role.id, level: 'warn', message: `Did not repeat interrupted call ${name}` });
      }
      state.messages.push({ role: 'tool', tool_call_id: tc.id, content });
      save();
    }
  }

  const eligible = router.eligible(candidates, { tools: tools.length > 0, ...requirements });
  const window = eligible.length ? Math.min(...eligible.map(c => router.caps(c.provider, c.model).contextWindow || 32768)) : 32768;
  // Tool definitions travel on every request but are not part of the
  // messages. Count them, or a large tool set silently overflows the window.
  const toolTokens = Math.ceil(JSON.stringify(tools).length / 3.5);
  const budget = Math.max(2000, Math.floor(window * 0.68) - maxTokens - toolTokens);
  let provider = null;
  let model = null;
  let askedForJson = false;
  let contextRetried = false;

  while (state.turns < maxTurns) {
    interruptIfNeeded();
    let reply;
    try {
      reply = await router.chat({
        candidates,
        messages: fitContext(state.messages, budget, {
          warningThreshold: 0.7,
          preserveRecentTurns: 5,
          preserveSystemPrompt: true,
          onCompacted: (before, after, reason) => {
            task.event('context_compacted', { key, before, after, reason }, { agent: role.id, level: 'warn', message: `Context compacted: ${before} → ${after} tokens (${reason})` });
          }
        }),
        tools,
        maxTokens,
        signal,
        agent: role.id,
        requirements,
        onEvent: e => task.event(e.type, e, { agent: role.id, level: e.type === 'llm_error' ? 'warn' : 'info' })
      });
    } catch (error) {
      if (error.errorClass === 'cancelled') {
        const control = checkControl();
        throw new ControlInterrupt(control ? control.command : 'cancel', control?.by);
      }
      if (error.errorClass === 'context_length' && !contextRetried) {
        // The provider's own count is higher than our estimate. Keep the
        // task and the latest turns, but make a much smaller prompt.
        contextRetried = true;
        const smaller = Math.max(1500, Math.floor(budget * 0.55));
        state.messages = fitContext(state.messages, smaller, {
          warningThreshold: 0.5,
          preserveRecentTurns: 3,
          preserveSystemPrompt: true,
          onCompacted: (before, after, reason) => {
            task.event('context_compacted', { key, before, after, reason }, { agent: role.id, level: 'warn', message: `Context compacted (provider): ${before} → ${after} tokens (${reason})` });
          }
        });
        save();
        continue;
      }
      throw error;
    }
    provider = reply.provider;
    model = reply.model;
    task.addUsage({ promptTokens: reply.usage.promptTokens, completionTokens: reply.usage.completionTokens, llmCalls: 1 });
    state.turns += 1;
    const message = reply.message;
    const calls = (message.tool_calls || []).slice(0, 8);
    state.messages.push(calls.length ? { role: 'assistant', content: message.content || null, tool_calls: calls } : { role: 'assistant', content: message.content || '' });
    save();
    task.event('agent_turn', {
      key, turn: state.turns, provider, model,
      text: message.content ? redactText(message.content).slice(0, 1500) : null,
      tools: calls.map(c => c.function?.name)
    }, { agent: role.id });

    if (!calls.length) {
      const text = message.content || '';
      let json = null;
      if (role.output === 'json') {
        json = extractJson(text);
        if (!json && !askedForJson && state.turns < maxTurns) {
          askedForJson = true;
          state.messages.push({ role: 'user', content: 'Reply again with only the JSON object described in your instructions, nothing else.' });
          save();
          continue;
        }
      }
      const result = { text, json, turns: state.turns, toolCalls: state.toolCalls, provider, model, finished: true };
      state.done = true;
      state.result = result;
      save();
      task.event('agent_end', { key, turns: state.turns, toolCalls: state.toolCalls, provider, model, finished: true }, { agent: role.id, message: `${role.name} finished` });
      return result;
    }

    for (const tc of calls) {
      interruptIfNeeded();
      const content = await runToolCall(tc);
      state.toolCalls += 1;
      state.messages.push({ role: 'tool', tool_call_id: tc.id, content });
      save();
    }
  }

  // Turn limit: ask for a final answer without tools so work is summarised.
  const wrap = await router.chat({
    candidates,
    messages: fitContext([...state.messages, { role: 'user', content: 'You have reached your step limit. Stop using tools and give your final answer now (in the format your instructions require), including what is still unfinished.' }], budget, {
      warningThreshold: 0.7,
      preserveRecentTurns: 5,
      preserveSystemPrompt: true
    }),
    maxTokens,
    signal,
    agent: role.id,
    requirements
  }).catch(() => null);
  if (wrap) task.addUsage({ promptTokens: wrap.usage.promptTokens, completionTokens: wrap.usage.completionTokens, llmCalls: 1 });
  const text = wrap?.message?.content || '';
  const result = { text, json: role.output === 'json' ? extractJson(text) : null, turns: state.turns, toolCalls: state.toolCalls, provider: wrap?.provider || provider, model: wrap?.model || model, finished: false };
  state.done = true;
  state.result = result;
  save();
  task.event('agent_end', { key, turns: state.turns, toolCalls: state.toolCalls, finished: false }, { agent: role.id, level: 'warn', message: `${role.name} hit its step limit (${maxTurns})` });
  return result;
}

module.exports = { runAgent, extractJson, fitContext, estimateTokens, ControlInterrupt, BudgetExceeded };
