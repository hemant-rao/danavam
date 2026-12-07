/**
 * Chat sessions for the Command Center.
 *
 * One folder per session under ~/.danavam/chats/<id>/session.json. The file
 * holds the settings the user chose (folder, profile, permission mode) and the
 * transcript the browser shows. The Claude Code conversation itself lives in
 * Claude Code's own storage; only its session id is kept here so the next
 * message can use `claude --resume`.
 *
 * Chat ids are generated here and checked before they become a path, so a
 * request can never read or delete a folder outside the chats directory.
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const store = require('./atomic-store');
const paths = require('./paths');

const ID_RE = /^chat_[a-z0-9]{6,40}$/;
const MAX_MESSAGES = 4000;
const MAX_TEXT = 200000;
const MAX_TOOL_OUTPUT = 60000;
const MAX_SESSION_BYTES = 4 * 1024 * 1024;
const PERMISSION_MODES = Object.freeze(['default', 'acceptEdits', 'bypassPermissions', 'plan']);
const PROFILES = Object.freeze(['danavam', 'subscription']);
// The dashboard polls the chat list. Reading every transcript (up to 4 MB) on
// each poll is wasteful, so keep the last summary until the file changes.
const summaryCache = new Map();

function chatsDir(env = process.env) {
  return path.join(paths.danavamHome(env), 'chats');
}

function sessionDir(env, id) {
  if (!validId(id)) throw new Error('Invalid chat id');
  return path.join(chatsDir(env), id);
}

function sessionFile(env, id) {
  return path.join(sessionDir(env, id), 'session.json');
}

function validId(id) {
  return typeof id === 'string' && ID_RE.test(id);
}

function newId() {
  return 'chat_' + Date.now().toString(36) + crypto.randomBytes(3).toString('hex');
}

/** The folder a new chat starts in, created on first use. */
function defaultWorkingDir(env = process.env) {
  const dir = path.join(paths.danavamHome(env), 'workspace');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function validateWorkingDir(dir) {
  if (typeof dir !== 'string' || !dir.trim()) throw new Error('Choose a project folder first');
  if (!path.isAbsolute(dir)) throw new Error('The project folder must be an absolute path');
  let stat;
  try {
    stat = fs.statSync(dir);
  } catch {
    throw new Error('That folder does not exist: ' + dir);
  }
  if (!stat.isDirectory()) throw new Error('That path is a file, not a folder: ' + dir);
  return path.resolve(dir);
}

function cleanTitle(text) {
  return String(text || '').replace(/\s+/g, ' ').trim().slice(0, 70);
}

function titleFromText(text) {
  const first = String(text || '').split('\n').find(line => line.trim()) || 'New chat';
  return cleanTitle(first) || 'New chat';
}

function clampText(value, max = MAX_TEXT) {
  if (typeof value !== 'string') return value == null ? '' : String(value);
  return value.length > max ? value.slice(0, max) + '\n… [truncated]' : value;
}

/** Tool arguments are kept for the transcript, but a Write call can be huge. */
function normalizeInput(input) {
  if (input === undefined || input === null) return null;
  try {
    const text = JSON.stringify(input);
    if (text.length <= 20000) return input;
    return { _truncated: true, text: text.slice(0, 20000) + '…' };
  } catch {
    return null;
  }
}

/** What the session list needs, without the whole transcript. */
function summarize(session) {
  const last = [...session.messages].reverse().find(m => m.role === 'user' || m.role === 'assistant');
  return {
    id: session.id,
    title: session.title,
    workingDir: session.workingDir,
    profile: session.profile,
    permissionMode: session.permissionMode,
    model: session.model || null,
    createdAt: session.createdAt,
    updatedAt: session.updatedAt,
    claudeSessionId: session.claudeSessionId || null,
    messageCount: session.messages.length,
    lastMessage: last ? clampText(last.text, 140) : '',
    usage: session.usage
  };
}

function listSessions(env = process.env) {
  let entries;
  try {
    entries = fs.readdirSync(chatsDir(env), { withFileTypes: true });
  } catch {
    return [];
  }
  const out = [];
  for (const entry of entries) {
    if (!entry.isDirectory() || !validId(entry.name)) continue;
    const file = sessionFile(env, entry.name);
    let stat;
    try { stat = fs.statSync(file); } catch { continue; }
    const cached = summaryCache.get(file);
    if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) {
      out.push(cached.summary);
      continue;
    }
    const session = readSession(env, entry.name);
    if (!session) continue;
    const summary = summarize(session);
    summaryCache.set(file, { mtimeMs: stat.mtimeMs, size: stat.size, summary });
    out.push(summary);
  }
  if (summaryCache.size > 500) summaryCache.clear();
  return out.sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
}

function readSession(env, id) {
  if (!validId(id)) return null;
  const raw = store.readJson(sessionFile(env, id), null);
  if (!raw || raw.id !== id) return null;
  return {
    id,
    title: typeof raw.title === 'string' && raw.title.trim() ? raw.title.slice(0, 120) : 'New chat',
    workingDir: typeof raw.workingDir === 'string' ? raw.workingDir : defaultWorkingDir(env),
    profile: PROFILES.includes(raw.profile) ? raw.profile : 'danavam',
    permissionMode: PERMISSION_MODES.includes(raw.permissionMode) ? raw.permissionMode : 'default',
    claudeSessionId: typeof raw.claudeSessionId === 'string' && /^[a-f0-9-]{20,64}$/i.test(raw.claudeSessionId) ? raw.claudeSessionId : null,
    model: typeof raw.model === 'string' ? raw.model.slice(0, 200) : null,
    createdAt: typeof raw.createdAt === 'string' ? raw.createdAt : new Date(0).toISOString(),
    updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : new Date(0).toISOString(),
    messages: Array.isArray(raw.messages)
      // A crash can leave a message marked as still streaming or a tool still
      // running. On disk the turn is over, so the browser should not show a
      // cursor or a spinner forever.
      ? raw.messages.slice(-MAX_MESSAGES).map(normalizeMessage).filter(Boolean)
        .map(m => (m.status === 'streaming' || m.status === 'running' ? { ...m, status: 'done' } : m))
      : [],
    usage: {
      inputTokens: Number(raw.usage && raw.usage.inputTokens) || 0,
      outputTokens: Number(raw.usage && raw.usage.outputTokens) || 0,
      costUsd: Number(raw.usage && raw.usage.costUsd) || 0,
      turns: Number(raw.usage && raw.usage.turns) || 0
    }
  };
}

function normalizeMessage(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const role = ['user', 'assistant', 'tool', 'note', 'error'].includes(raw.role) ? raw.role : null;
  if (!role) return null;
  return {
    id: typeof raw.id === 'string' ? raw.id : crypto.randomUUID(),
    role,
    text: typeof raw.text === 'string' ? clampText(raw.text) : '',
    name: typeof raw.name === 'string' ? raw.name.slice(0, 120) : null,
    toolId: typeof raw.toolId === 'string' ? raw.toolId.slice(0, 200) : null,
    input: raw.input === undefined ? null : normalizeInput(raw.input),
    output: raw.output === undefined ? null : clampText(typeof raw.output === 'string' ? raw.output : JSON.stringify(raw.output), MAX_TOOL_OUTPUT),
    isError: raw.isError === true,
    status: ['running', 'done', 'error', 'streaming'].includes(raw.status) ? raw.status : null,
    ts: typeof raw.ts === 'string' ? raw.ts : new Date(0).toISOString()
  };
}

function createSession(env = process.env, input = {}) {
  const now = new Date().toISOString();
  const session = {
    id: newId(),
    title: cleanTitle(input.title) || 'New chat',
    workingDir: input.workingDir ? validateWorkingDir(input.workingDir) : defaultWorkingDir(env),
    profile: PROFILES.includes(input.profile) ? input.profile : 'danavam',
    permissionMode: PERMISSION_MODES.includes(input.permissionMode) ? input.permissionMode : 'default',
    claudeSessionId: null,
    model: null,
    createdAt: now,
    updatedAt: now,
    messages: [],
    usage: { inputTokens: 0, outputTokens: 0, costUsd: 0, turns: 0 }
  };
  saveSession(env, session);
  return session;
}

function saveSession(env, session) {
  session.updatedAt = new Date().toISOString();
  if (session.messages.length > MAX_MESSAGES) session.messages.splice(0, session.messages.length - MAX_MESSAGES);
  // A long agent run can make a transcript far bigger than a browser should
  // download. Keep the newest messages and drop the oldest tenth at a time.
  while (session.messages.length > 20 && Buffer.byteLength(JSON.stringify(session), 'utf8') > MAX_SESSION_BYTES) {
    session.messages.splice(0, Math.max(1, Math.ceil(session.messages.length / 10)));
  }
  store.writeJsonAtomic(sessionFile(env, session.id), session);
  summaryCache.delete(sessionFile(env, session.id));
  return session;
}

function appendMessage(session, message) {
  const item = normalizeMessage({
    ...message,
    id: message.id || crypto.randomUUID(),
    ts: message.ts || new Date().toISOString()
  });
  if (!item) throw new Error('Invalid chat message');
  session.messages.push(item);
  if (session.messages.length > MAX_MESSAGES) session.messages.splice(0, session.messages.length - MAX_MESSAGES);
  if (item.role === 'user' && item.text.trim() && (!session.title || session.title === 'New chat')) {
    session.title = titleFromText(item.text);
  }
  return item;
}

function updateMessage(session, id, patch = {}) {
  const item = session.messages.find(m => m.id === id);
  if (!item) return null;
  if (typeof patch.text === 'string') item.text = clampText(patch.text);
  if (patch.output !== undefined) item.output = clampText(typeof patch.output === 'string' ? patch.output : JSON.stringify(patch.output), MAX_TOOL_OUTPUT);
  if (patch.isError !== undefined) item.isError = patch.isError === true;
  if (patch.status !== undefined && ['running', 'done', 'error', 'streaming'].includes(patch.status)) item.status = patch.status;
  return item;
}

function addUsage(session, { inputTokens = 0, outputTokens = 0, costUsd = 0, turns = 0 } = {}) {
  session.usage.inputTokens += Number(inputTokens) || 0;
  session.usage.outputTokens += Number(outputTokens) || 0;
  session.usage.costUsd += Number(costUsd) || 0;
  session.usage.turns += Number(turns) || 0;
  return session.usage;
}

function deleteSession(env, id) {
  if (!validId(id)) throw new Error('Invalid chat id');
  fs.rmSync(sessionDir(env, id), { recursive: true, force: true });
  summaryCache.delete(sessionFile(env, id));
}

module.exports = {
  chatsDir,
  sessionDir,
  sessionFile,
  validId,
  newId,
  defaultWorkingDir,
  validateWorkingDir,
  listSessions,
  readSession,
  createSession,
  saveSession,
  appendMessage,
  updateMessage,
  addUsage,
  deleteSession,
  summarize,
  titleFromText,
  PERMISSION_MODES,
  PROFILES,
  MAX_MESSAGES,
  MAX_TEXT
};
