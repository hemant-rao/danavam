/**
 * Local experience journal.
 *
 * Danavam records what it actually did: which tools worked, how long they
 * took, how many browser tabs it opened, and what the user said about the
 * result. It never stores prompts, page text, file contents or secrets.
 *
 * The summary turns those signals into plain suggestions. The next agent run
 * receives the most useful suggestions/lessons as short hints, so behaviour
 * improves from real use instead of waiting for a new release.
 */

const fs = require('fs');
const path = require('path');
const { danavamHome } = require('./paths');
const { appendJsonl, readJsonl, readJson, writeJsonAtomic } = require('./atomic-store');
const { redactText } = require('./redact');

const MAX_TEXT = 2000;
const MAX_EVENTS = 5000;
const MAX_LESSONS = 50;
const HINT_TTL_MS = 30 * 1000;
let hintCache = { key: '', at: 0, value: [] };

function enabled(env = process.env) {
  if (String(env.DANAVAM_EXPERIENCE || '').trim() === '0') return false;
  // The test suite must not write into the real user's home. Tests that do
  // exercise this module set DANAVAM_EXPERIENCE=1 and a throwaway home.
  if (env.NODE_TEST_CONTEXT && String(env.DANAVAM_EXPERIENCE || '') !== '1') return false;
  return true;
}

function dir(env = process.env) {
  return path.join(danavamHome(env), 'experience');
}

function eventsFile(env = process.env) {
  return path.join(dir(env), 'events.jsonl');
}

function lessonsFile(env = process.env) {
  return path.join(dir(env), 'lessons.json');
}

function clean(value, limit = MAX_TEXT) {
  return redactText(String(value ?? '')).replace(/\s+/g, ' ').trim().slice(0, limit);
}

/** Record one safe event. Unknown fields are dropped on purpose. */
function record(event, env = process.env) {
  if (!enabled(env) || !event || typeof event !== 'object') return false;
  const out = {
    at: Number.isFinite(event.at) ? event.at : Date.now(),
    type: clean(event.type || 'event', 40)
  };
  for (const key of ['tool', 'strategy', 'session', 'task', 'mode']) {
    if (event[key] !== undefined) out[key] = clean(event[key], 120);
  }
  for (const key of ['ms', 'turns', 'opened', 'reused', 'closed', 'popupsClosed', 'rating']) {
    if (event[key] !== undefined && Number.isFinite(Number(event[key]))) out[key] = Number(event[key]);
  }
  if (event.ok !== undefined) out.ok = Boolean(event.ok);
  if (event.error) out.error = clean(event.error, 300);
  if (event.text) out.text = clean(event.text, MAX_TEXT);
  try {
    appendJsonl(eventsFile(env), out, { maxBytes: 2 * 1024 * 1024, keep: 2 });
    return true;
  } catch {
    return false;
  }
}

function feedback(text, { rating, env = process.env } = {}) {
  const body = clean(text, MAX_TEXT);
  if (!body) return false;
  const event = { type: 'feedback', text: body };
  if (rating !== undefined) {
    const value = Number(rating);
    if (!Number.isInteger(value) || value < 1 || value > 5) return false;
    event.rating = value;
  }
  return record(event, env);
}

function readLessons(env = process.env) {
  const data = readJson(lessonsFile(env), null);
  if (!data || !Array.isArray(data.lessons)) return [];
  return data.lessons.filter(lesson => lesson && typeof lesson.text === 'string');
}

function addLesson(text, meta = {}, env = process.env) {
  const body = clean(text, 500);
  if (!body) return false;
  const lessons = readLessons(env).slice(-(MAX_LESSONS - 1));
  lessons.push({
    text: body,
    tool: meta.tool ? clean(meta.tool, 80) : undefined,
    at: Date.now(),
    hits: 0
  });
  try {
    writeJsonAtomic(lessonsFile(env), { version: 1, lessons });
    hintCache = { key: '', at: 0, value: [] };
    return true;
  } catch {
    return false;
  }
}

function summarize(events) {
  const tools = {};
  const tabs = { opened: 0, reused: 0, closed: 0, popupsClosed: 0 };
  const feedbackItems = [];
  let cancelled = 0;
  let failed = 0;

  for (const event of events) {
    if (event.type === 'tool') {
      const name = event.tool || 'unknown';
      const tool = tools[name] || (tools[name] = { calls: 0, ok: 0, failed: 0, totalMs: 0 });
      tool.calls++;
      if (event.ok === false) {
        tool.failed++;
        failed++;
      } else {
        tool.ok++;
      }
      if (Number.isFinite(event.ms)) tool.totalMs += event.ms;
    } else if (event.type === 'tabs') {
      for (const key of Object.keys(tabs)) tabs[key] += Number(event[key]) || 0;
    } else if (event.type === 'feedback') {
      feedbackItems.push({ text: event.text || '', rating: event.rating, at: event.at });
    } else if (event.type === 'cancel') {
      cancelled++;
    }
  }

  for (const tool of Object.values(tools)) {
    tool.avgMs = tool.calls ? Math.round(tool.totalMs / tool.calls) : 0;
  }
  const totalCalls = Object.values(tools).reduce((sum, tool) => sum + tool.calls, 0);
  return { events: events.length, totalCalls, failedCalls: failed, cancelled, tools, tabs, feedback: feedbackItems };
}

function buildSuggestions(summary) {
  const found = new Map();
  const add = (id, priority, text) => {
    if (!found.has(id)) found.set(id, { id, priority, text });
  };

  if (summary.tabs.opened >= 5 && summary.tabs.reused < summary.tabs.opened * 0.5) {
    add('tabs', 'high',
      'Browser work opens too many tabs. Reuse the current tab, open a new one only for a second page, and close tabs when done.');
  }

  const failing = Object.entries(summary.tools)
    .filter(([, tool]) => tool.calls >= 3 && tool.failed / tool.calls >= 0.25)
    .sort((a, b) => (b[1].failed / b[1].calls) - (a[1].failed / a[1].calls));
  for (const [name, tool] of failing.slice(0, 3)) {
    add('tool:' + name, 'medium',
      `${name} fails often (${tool.failed}/${tool.calls} calls). Check its parameters, timeouts and error messages.`);
  }

  if (summary.cancelled >= 3) {
    add('cancel', 'medium',
      'Tasks are cancelled often. Make the first step faster, show progress earlier, and avoid long silent operations.');
  }

  const slow = Object.entries(summary.tools)
    .filter(([, tool]) => tool.calls >= 3 && tool.avgMs >= 20000)
    .sort((a, b) => b[1].avgMs - a[1].avgMs);
  for (const [name, tool] of slow.slice(0, 2)) {
    add('slow:' + name, 'low',
      `${name} averages ${Math.round(tool.avgMs / 1000)} s. Look for unnecessary waits or a cheaper strategy.`);
  }

  for (const item of summary.feedback.slice(-10)) {
    const text = String(item.text || '');
    if (/tab|window|popup/i.test(text)) {
      add('feedback:tabs', 'high', 'User feedback mentions tabs/windows: keep one tab and clean up after the task.');
    }
    if (/slow|timeout|hang|wait/i.test(text)) {
      add('feedback:speed', 'medium', 'User feedback mentions slowness: shorten waits and show progress sooner.');
    }
    if (/confus|hard|understand|clear/i.test(text)) {
      add('feedback:clarity', 'medium', 'User feedback mentions clarity: explain the next step in one short sentence.');
    }
  }

  if (found.size === 0) {
    add('more-data', 'low', 'Not enough data yet. Run a few tasks; suggestions appear as patterns emerge.');
  }

  const rank = { high: 0, medium: 1, low: 2 };
  return [...found.values()].sort((a, b) => rank[a.priority] - rank[b.priority]).slice(0, 6);
}

function summary({ days = 30, env = process.env } = {}) {
  const all = readJsonl(eventsFile(env), { limit: MAX_EVENTS });
  const span = Math.max(1, Number(days) || 30);
  const since = Date.now() - span * 24 * 60 * 60 * 1000;
  const events = all.filter(event => !event.at || event.at >= since);
  const result = summarize(events);
  result.days = span;
  result.since = new Date(since).toISOString();
  result.suggestions = buildSuggestions(result);
  result.lessons = readLessons(env).slice(-5);
  return result;
}

/**
 * A concrete task objective for an autonomous "make Danavam better" run.
 * Returns null when there is nothing worth acting on yet.
 */
function improvementObjective(report, { workingDir = process.cwd(), limit = 3 } = {}) {
  const useful = (report?.suggestions || [])
    .filter(suggestion => suggestion && suggestion.priority !== 'low')
    .slice(0, limit);
  if (useful.length === 0) return null;
  return [
    'Improve Danavam itself from real use. The local experience journal (no prompts, page text or secrets) shows:',
    ...useful.map(suggestion => `- ${suggestion.text}`),
    '',
    `Project folder: ${workingDir}`,
    'Find the responsible code, make the smallest safe change, add or update tests, and run the relevant test files.',
    'Do not change unrelated files. Keep the existing style and security rules.'
  ].join('\n');
}

/**
 * Short hints for the model's system prompt. Lessons are preferred; the
 * strongest suggestions fill the rest. Cached for a few seconds because the
 * proxy builds a prompt for every request.
 */
function promptHints({ env = process.env, limit = 3 } = {}) {
  if (!enabled(env)) return [];
  const key = dir(env);
  const now = Date.now();
  if (hintCache.key === key && now - hintCache.at < HINT_TTL_MS) return hintCache.value.slice(0, limit);

  const data = summary({ days: 30, env });
  const hints = [];
  for (const lesson of data.lessons) {
    if (lesson && lesson.text) hints.push(lesson.text);
  }
  for (const suggestion of data.suggestions) {
    if (suggestion.priority === 'low') continue;
    hints.push(suggestion.text);
  }
  const unique = [...new Set(hints.map(text => clean(text, 240)).filter(Boolean))].slice(0, limit);
  hintCache = { key, at: now, value: unique };
  return unique;
}

function clear(env = process.env) {
  let removed = 0;
  for (const file of [eventsFile(env), lessonsFile(env)]) {
    try {
      fs.rmSync(file, { force: true });
      removed++;
    } catch { /* already gone */ }
  }
  hintCache = { key: '', at: 0, value: [] };
  return removed;
}

module.exports = {
  enabled,
  dir,
  eventsFile,
  lessonsFile,
  record,
  feedback,
  summary,
  improvementObjective,
  addLesson,
  readLessons,
  promptHints,
  clear
};
