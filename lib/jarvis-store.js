/**
 * Jarvis Studio storage: chat sessions, personal memory and the approval
 * audit log. Everything lives under ~/.danavam/jarvis (or DANAVAM_HOME).
 *
 * Files:
 *   sessions/<id>.json   one conversation (model messages + UI transcript)
 *   memory.json          facts the user asked Jarvis to remember
 *   audit.jsonl          one line per tool approval / denial
 *
 * The store never writes outside its folder. Session ids are validated so a
 * request can never turn into a path traversal.
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const store = require('./atomic-store');
const paths = require('./paths');
const { redactValue } = require('./redact');

const SESSION_ID = /^[A-Za-z0-9_-]{1,64}$/;
const SESSION_INDEX_NAME = 'index.json';
const SESSION_INDEX_VERSION = 1;
const MAX_MESSAGES = 400;
const MAX_TRANSCRIPT = 400;
const MAX_FACTS = 300;
// The audit log is append-only and is read whole on every request. Keep it
// bounded so a long-running Studio cannot grow a file it must then parse.
const MAX_AUDIT_LINES = 5000;
const AUDIT_ROTATE_BYTES = 2 * 1024 * 1024;

// The sidebar badge asks for the whole-log total after every decision, and
// reading the capped file just to count it is wasteful. Keep the last count
// beside the file's size and mtime, update it when this process appends, and
// recompute when a rotation or an outside write changes the signature.
const auditTotals = new Map();

function jarvisHome(env = process.env) {
  return path.join(paths.danavamHome(env), 'jarvis');
}

function sessionsDir(env = process.env) {
  return path.join(jarvisHome(env), 'sessions');
}

function memoryFile(env = process.env) {
  return path.join(jarvisHome(env), 'memory.json');
}

function profileFile(env = process.env) {
  return path.join(jarvisHome(env), 'profile.json');
}

// What Jarvis may be told to call the user. Letters, spaces and the marks a
// real name carries; no control characters, no path or markup syntax.
const NAME_PATTERN = /^[\p{L}\p{M}][\p{L}\p{M} .'\u2019-]{0,39}$/u;

function cleanPreferredName(value) {
  const text = String(value == null ? '' : value).replace(/\s+/g, ' ').trim();
  if (!text) throw new Error('A name is required');
  if (!NAME_PATTERN.test(text)) throw new Error('That does not look like a name: use 1-40 letters, spaces, . \' or -');
  return text;
}

/** The small profile file: what to call the user, and whether we have asked. */
function readProfile(env = process.env) {
  const data = store.readJson(profileFile(env), null);
  const profile = data && typeof data === 'object' ? data : {};
  let name = '';
  try {
    name = profile.name ? cleanPreferredName(profile.name) : '';
  } catch {
    name = '';
  }
  return { name, askedAt: typeof profile.askedAt === 'string' ? profile.askedAt : null };
}

/**
 * Remember what the user wants to be called. `name` empty means "I would
 * rather not say": the question is then marked as asked and never repeated.
 */
function saveProfile(env, { name = null, asked = false } = {}) {
  const current = readProfile(env);
  const next = {
    name: name === null ? current.name : (String(name).trim() ? cleanPreferredName(name) : ''),
    askedAt: asked || current.askedAt ? (current.askedAt || new Date().toISOString()) : null
  };
  if (asked && !next.askedAt) next.askedAt = new Date().toISOString();
  ensureDir(jarvisHome(env));
  store.writeJsonAtomic(profileFile(env), next, { mode: 0o600 });
  return next;
}

function auditFile(env = process.env) {
  return path.join(jarvisHome(env), 'audit.jsonl');
}

function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
}

function newSessionId() {
  const stamp = new Date().toISOString().replace(/[-:.TZ]/g, '').slice(0, 14);
  return `jv_${stamp}_${crypto.randomBytes(4).toString('hex')}`;
}

function safeId(id) {
  const value = String(id || '');
  if (!SESSION_ID.test(value)) {
    const error = new Error('Invalid session id');
    error.status = 400;
    throw error;
  }
  return value;
}

function sessionFile(env, id) {
  return path.join(sessionsDir(env), `${safeId(id)}.json`);
}

function sessionIndexFile(env = process.env) {
  return path.join(sessionsDir(env), SESSION_INDEX_NAME);
}

/**
 * The sidebar and Usage panel only need a few fields per conversation.
 * Reading every session file (messages + transcript) just to show a title
 * gets slower with every chat, so keep a small index next to the sessions.
 * The index is a cache: any mismatch with the files on disk rebuilds it.
 */
function summarizeSession(session) {
  const usage = session.usage || {};
  return {
    id: session.id,
    title: session.title || 'New chat',
    createdAt: session.createdAt || null,
    updatedAt: session.updatedAt || null,
    workingDir: session.workingDir || null,
    turns: usage.turns || 0,
    usage: {
      inputTokens: usage.inputTokens || 0,
      outputTokens: usage.outputTokens || 0,
      turns: usage.turns || 0,
      toolCalls: usage.toolCalls || 0,
      ...(usage.days && typeof usage.days === 'object' ? { days: usage.days } : {})
    }
  };
}

function sessionFiles(env) {
  let names = [];
  try {
    names = fs.readdirSync(sessionsDir(env))
      .filter(name => name.endsWith('.json') && name !== SESSION_INDEX_NAME);
  } catch {
    return [];
  }
  const files = [];
  for (const name of names) {
    const file = path.join(sessionsDir(env), name);
    try {
      const stat = fs.statSync(file);
      if (stat.isFile()) {
        files.push({ name, file, mtimeMs: Math.round(stat.mtimeMs), size: stat.size });
      }
    } catch { /* a file can vanish between readdir and stat */ }
  }
  return files;
}

function readSessionIndex(env) {
  const index = store.readJson(sessionIndexFile(env), null);
  if (!index || index.version !== SESSION_INDEX_VERSION) return null;
  if (!index.files || typeof index.files !== 'object' || Array.isArray(index.files)) return null;
  if (!Array.isArray(index.sessions)) return null;
  return index;
}

function indexCovers(index, files) {
  if (!index) return false;
  if (Object.keys(index.files).length !== files.length) return false;
  const names = new Set(files.map(file => file.name));
  const ids = new Set();
  for (const session of index.sessions) {
    if (!session || !session.id || !names.has(`${session.id}.json`) || ids.has(session.id)) return false;
    ids.add(session.id);
  }
  for (const file of files) {
    const stamp = index.files[file.name];
    if (!stamp || stamp.size !== file.size || stamp.mtimeMs !== file.mtimeMs) return false;
  }
  // A lost update (two Studio processes saving at once) can leave a session
  // file out of the index even though its stamp is present. Rebuild then.
  return ids.size === files.length;
}

function writeSessionIndex(env, index) {
  ensureDir(sessionsDir(env));
  store.writeJsonAtomic(sessionIndexFile(env), {
    version: SESSION_INDEX_VERSION,
    files: index.files,
    sessions: index.sessions
  }, { mode: 0o600 });
}

function rebuildSessionIndex(env, files = null) {
  const list = files || sessionFiles(env);
  const entries = {};
  const sessions = [];
  for (const file of list) {
    entries[file.name] = { mtimeMs: file.mtimeMs, size: file.size };
    const session = store.readJson(file.file, null);
    if (session && session.id) sessions.push(summarizeSession(session));
  }
  try { writeSessionIndex(env, { files: entries, sessions }); } catch { /* cache only */ }
  return sessions;
}

function updateSessionIndex(env, session) {
  const index = readSessionIndex(env);
  if (!index) {
    rebuildSessionIndex(env);
    return;
  }
  const name = `${session.id}.json`;
  const file = sessionFile(env, session.id);
  const stat = fs.statSync(file);
  index.files[name] = { mtimeMs: Math.round(stat.mtimeMs), size: stat.size };
  index.sessions = index.sessions.filter(item => item && item.id !== session.id);
  index.sessions.push(summarizeSession(session));
  try { writeSessionIndex(env, index); } catch { /* cache only */ }
}

function newSession({ id = newSessionId(), workingDir, title = 'New chat', autoApprove = false, model = null, autoApproveTools = [] } = {}) {
  if (!SESSION_ID.test(id)) id = newSessionId();
  const now = new Date().toISOString();
  return {
    id,
    title,
    createdAt: now,
    updatedAt: now,
    workingDir: workingDir || null,
    autoApprove: autoApprove === true,
    // Tools the user chose to allow for this conversation only. Deletes are
    // never on this list: they always ask twice.
    autoApproveTools: Array.isArray(autoApproveTools) ? [...new Set(autoApproveTools.map(String))] : [],
    model: model || null,
    messages: [],
    transcript: [],
    usage: { inputTokens: 0, outputTokens: 0, turns: 0, toolCalls: 0 }
  };
}

function trimSession(session) {
  if (Array.isArray(session.messages) && session.messages.length > MAX_MESSAGES) {
    // Keep the newest messages, but never start the tail with a tool result
    // whose assistant tool call was removed.
    let start = session.messages.length - MAX_MESSAGES;
    while (start < session.messages.length && session.messages[start].role === 'tool') start++;
    session.messages = session.messages.slice(start);
  }
  if (Array.isArray(session.transcript) && session.transcript.length > MAX_TRANSCRIPT) {
    session.transcript = session.transcript.slice(-MAX_TRANSCRIPT);
  }
  return session;
}

/**
 * Runtime-only fields (the AbortController, event callbacks, the running
 * flag) must never reach disk: a saved `running: true` would block the
 * conversation forever after a restart.
 */
function serializeSession(session) {
  const { controller, emit, ...rest } = session;
  return { ...rest, running: false };
}

function saveSession(env, session) {
  if (!session || !SESSION_ID.test(String(session.id || ''))) throw new Error('Cannot save a session without a valid id');
  // A turn that was running when its conversation was deleted finishes
  // afterwards and still calls saveSession. Do not bring the file back.
  if (session.deleted) return session;
  session.updatedAt = new Date().toISOString();
  trimSession(session);
  ensureDir(sessionsDir(env));
  store.writeJsonAtomic(sessionFile(env, session.id), serializeSession(session), { mode: 0o600 });
  try { updateSessionIndex(env, session); } catch { /* the index is a cache */ }
  return session;
}

function readSession(env, id) {
  return store.readJson(sessionFile(env, id), null);
}

function listSessions(env = process.env) {
  const files = sessionFiles(env);
  if (!files.length) {
    // Do not leave an index that still lists conversations whose files are gone.
    if (fs.existsSync(sessionIndexFile(env))) {
      try { writeSessionIndex(env, { files: {}, sessions: [] }); } catch { /* cache only */ }
    }
    return [];
  }
  const index = readSessionIndex(env);
  const sessions = indexCovers(index, files) ? index.sessions : rebuildSessionIndex(env, files);
  return sessions
    .filter(session => session && session.id)
    .sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')));
}

function deleteSession(env, id) {
  const file = sessionFile(env, id);
  let existed = false;
  try { fs.unlinkSync(file); existed = true; } catch { existed = false; }
  if (existed) {
    // The index no longer matches the folder; the next list rebuilds it.
    try { fs.unlinkSync(sessionIndexFile(env)); } catch { /* no index yet */ }
  }
  return existed;
}

function updateSession(env, id, updates) {
  const session = readSession(env, id);
  if (!session) return null;
  Object.assign(session, updates);
  session.updatedAt = new Date().toISOString();
  saveSession(env, session);
  return session;
}

function appendTranscript(session, entry) {
  if (!entry || !entry.type) return null;
  const item = { at: new Date().toISOString(), ...entry };
  session.transcript = Array.isArray(session.transcript) ? session.transcript : [];
  session.transcript.push(item);
  return item;
}

// ─── memory ────────────────────────────────────────────────────────────

function newFactId() {
  return `mem_${Date.now().toString(36)}_${crypto.randomBytes(2).toString('hex')}`;
}

function readMemory(env = process.env) {
  const data = store.readJson(memoryFile(env), []);
  const facts = Array.isArray(data) ? data : Array.isArray(data?.facts) ? data.facts : [];
  const seen = new Set();
  let repaired = false;
  const cleaned = [];
  for (const f of facts) {
    if (!f || typeof f.text !== 'string' || !f.text.trim()) continue;
    let id = String(f.id || '').trim();
    if (!id || seen.has(id)) {
      do { id = newFactId(); } while (seen.has(id));
      repaired = true;
    }
    seen.add(id);
    cleaned.push({ id, text: f.text.trim(), createdAt: f.createdAt || null, source: f.source || 'user' });
  }
  const result = cleaned.slice(-MAX_FACTS);
  // Older or hand-edited files may have facts without an id (or a duplicate).
  // Give each one a stable id and write the repaired list once, so the UI and
  // the API can edit or forget it individually instead of answering "not found".
  if (repaired) {
    try { writeMemory(env, result); } catch { /* keep the new ids for this read */ }
  }
  return result;
}

function writeMemory(env, facts) {
  ensureDir(jarvisHome(env));
  store.writeJsonAtomic(memoryFile(env), facts.slice(-MAX_FACTS), { mode: 0o600 });
  return facts.slice(-MAX_FACTS);
}

function cleanFactText(text) {
  const clean = String(text || '').replace(/\s+/g, ' ').trim().slice(0, 1000);
  if (!clean) {
    const error = new Error('Memory text is required');
    error.status = 400;
    throw error;
  }
  return clean;
}

function addFact(env, text, { source = 'user', createdAt = null } = {}) {
  const clean = cleanFactText(text);
  const facts = readMemory(env);
  const existing = facts.find(f => f.text.toLowerCase() === clean.toLowerCase());
  if (existing) return existing;
  // An imported fact keeps the date it was written, if that date is real.
  const when = createdAt && !Number.isNaN(new Date(createdAt).getTime())
    ? new Date(createdAt).toISOString()
    : new Date().toISOString();
  const fact = { id: newFactId(), text: clean, source, createdAt: when };
  facts.push(fact);
  writeMemory(env, facts);
  return fact;
}

/**
 * Import a whole array of facts in one write. Every entry is validated and
 * cleaned before anything is saved, so a bad entry (a null or a blank text)
 * cannot leave the valid entries before it partially imported. Facts already
 * in memory and duplicates within the batch are skipped (case-insensitive).
 */
function importFacts(env, facts) {
  if (!Array.isArray(facts)) {
    const error = new Error('import requires facts array');
    error.status = 400;
    throw error;
  }
  const incoming = facts.map((fact, index) => {
    if (!fact || typeof fact !== 'object' || Array.isArray(fact)) {
      const error = new Error(`import fact ${index + 1} must be an object with text`);
      error.status = 400;
      throw error;
    }
    const clean = cleanFactText(fact.text);
    const createdAt = fact.createdAt && !Number.isNaN(new Date(fact.createdAt).getTime())
      ? new Date(fact.createdAt).toISOString()
      : new Date().toISOString();
    return { text: clean, source: fact.source || 'import', createdAt };
  });
  const current = readMemory(env);
  const knownText = new Set(current.map(f => f.text.toLowerCase()));
  const knownIds = new Set(current.map(f => f.id));
  let imported = 0;
  for (const item of incoming) {
    const key = item.text.toLowerCase();
    if (knownText.has(key)) continue;
    let id;
    do { id = newFactId(); } while (knownIds.has(id));
    knownIds.add(id);
    knownText.add(key);
    current.push({ id, ...item });
    imported++;
  }
  const stored = imported ? writeMemory(env, current) : current;
  return { imported, facts: stored };
}

/**
 * Replace a fact's text in one atomic write, keeping its id, date, source and
 * place in the list. Editing to text that already belongs to another fact
 * merges into that fact instead of leaving two copies. A blank replacement is
 * refused before anything is written, so it can never lose the old fact.
 */
function editFact(env, { id = null, text = null } = {}) {
  if (!id) {
    const error = new Error('edit requires id and newText');
    error.status = 400;
    throw error;
  }
  const clean = cleanFactText(text);
  const facts = readMemory(env);
  const index = facts.findIndex(f => f.id === String(id));
  if (index < 0) {
    const error = new Error('Fact not found');
    error.status = 400;
    throw error;
  }
  const current = facts[index];
  const duplicate = facts.findIndex((f, i) => i !== index && f.text.toLowerCase() === clean.toLowerCase());
  if (duplicate >= 0) {
    const existing = facts[duplicate];
    facts.splice(index, 1);
    writeMemory(env, facts);
    return { fact: existing, merged: true, changed: true };
  }
  if (current.text === clean) return { fact: current, merged: false, changed: false };
  const updated = { ...current, text: clean };
  facts[index] = updated;
  writeMemory(env, facts);
  return { fact: updated, merged: false, changed: true };
}

function forgetFact(env, { id = null, text = null } = {}) {
  const facts = readMemory(env);
  const needle = String(text || '').toLowerCase();
  const kept = facts.filter(f => {
    if (id && f.id === id) return false;
    if (needle && f.text.toLowerCase().includes(needle)) return false;
    return true;
  });
  const removed = facts.length - kept.length;
  if (removed) writeMemory(env, kept);
  return { removed, facts: kept };
}

// ─── audit ─────────────────────────────────────────────────────────────

/**
 * One line per approval decision. Automatic approvals are always written
 * with decidedBy: "auto-approve" so a later reviewer can see them.
 */
function audit(env, entry) {
  try {
    ensureDir(jarvisHome(env));
    const file = auditFile(env);
    const cached = auditTotals.get(file);
    const before = fs.existsSync(file) ? fs.statSync(file) : null;
    const line = JSON.stringify({ at: new Date().toISOString(), ...redactValue(entry) }) + '\n';
    fs.appendFileSync(file, line, { mode: 0o600 });
    const rotated = rotateAudit(file);
    const after = fs.statSync(file);
    if (rotated) {
      auditTotals.set(file, { size: after.size, mtimeMs: after.mtimeMs, total: rotated.total });
    } else if (cached && before
      && cached.size === before.size && cached.mtimeMs === before.mtimeMs) {
      auditTotals.set(file, { size: after.size, mtimeMs: after.mtimeMs, total: cached.total + 1 });
    } else {
      auditTotals.delete(file);
    }
  } catch { /* the audit log must never break a tool call */ }
}

/**
 * Keep the audit log bounded. Only checked once the file passes
 * AUDIT_ROTATE_BYTES, and a rotation always drops the file to well under
 * that, so the common path is a single append and a stat.
 */
function rotateAudit(file) {
  try {
    const { size } = fs.statSync(file);
    if (size < AUDIT_ROTATE_BYTES) return null;
    const target = Math.floor(AUDIT_ROTATE_BYTES / 2);
    const lines = fs.readFileSync(file, 'utf8').split(/\r?\n/).filter(Boolean);
    // Drop the oldest decisions until both the line count and the byte size
    // are comfortably inside the limits.
    let start = Math.max(0, lines.length - MAX_AUDIT_LINES);
    let bytes = 0;
    for (let i = lines.length - 1; i >= start; i--) {
      bytes += Buffer.byteLength(lines[i]) + 1;
      if (bytes > target) {
        start = i + 1;
        break;
      }
    }
    if (start <= 0) return null;
    const kept = lines.slice(start);
    store.writeFileAtomic(file, kept.join('\n') + '\n', { mode: 0o600 });
    return { total: kept.length };
  } catch {
    return null; /* rotation is best-effort */
  }
}

/**
 * The whole-log total, without parsing the rows. A cached count is used while
 * the file's size and mtime still match; a new or externally written file is
 * counted once and remembered.
 */
function auditTotal(file) {
  try {
    const stat = fs.statSync(file);
    const cached = auditTotals.get(file);
    if (cached && cached.size === stat.size && cached.mtimeMs === stat.mtimeMs) {
      return cached.total;
    }
    const total = fs.readFileSync(file, 'utf8')
      .split(/\r?\n/)
      .filter(Boolean)
      .filter(line => {
        try { JSON.parse(line); return true; } catch { return false; }
      }).length;
    auditTotals.set(file, { size: stat.size, mtimeMs: stat.mtimeMs, total });
    return total;
  } catch {
    return 0;
  }
}

// A clear is a settings change, not a refused action. New lines carry an
// explicit outcome; the label keeps old audit lines readable too.
function isClearedAudit(entry) {
  return entry.outcome === 'cleared' || entry.label === 'Per-tool approvals cleared';
}

// A widening is a confirmed settings change, not an approved action. New
// lines carry an explicit outcome; the label keeps old audit lines readable.
function isChangedAudit(entry) {
  return entry.outcome === 'changed' || entry.label === 'Workspace widened';
}

function readAudit(env = process.env, options = {}) {
  // Support both old API (limit as number) and new API (options object)
  const limit = typeof options === 'number' ? options : (options.limit || 200);
  const filter = typeof options === 'object' ? options.filter : null;
  // `offset` pages through the matching decisions after the newest-first sort.
  const offset = typeof options === 'object'
    ? Math.max(0, Math.floor(Number(options.offset) || 0))
    : 0;
  // A count-only request is for the closed-panel badge: it needs the
  // whole-log total and no rows, so filters do not apply.
  const countOnly = typeof options === 'object' && options.countOnly === true;

  try {
    const file = auditFile(env);
    if (countOnly) {
      const total = auditTotal(file);
      return { entries: [], total, matched: total };
    }
    const lines = fs.readFileSync(file, 'utf8').split(/\r?\n/).filter(Boolean);
    let matching = lines.map(line => {
      try { return JSON.parse(line); } catch { return null; }
    }).filter(Boolean);

    // `total` is the whole log; `matched` is what the filters select before
    // the limit. The panel shows "X of Y" from the page and `matched`, while
    // the sidebar badge keeps the unfiltered `total`.
    const total = matching.length;

    if (filter) {
      // `approved` is the legacy boolean filter, kept for old clients. A
      // clear or a widening still carries a boolean for compatibility, but it
      // is a settings change, so it never counts as an approval or a denial.
      if (filter.approved === true) {
        matching = matching.filter(e => e.approved === true && !isChangedAudit(e));
      } else if (filter.approved === false) {
        matching = matching.filter(e => e.approved === false && !isClearedAudit(e));
      }
      if (filter.autoApproved === true) matching = matching.filter(e => e.decidedBy === 'auto-approve');
      else if (filter.autoApproved === false) matching = matching.filter(e => e.decidedBy !== 'auto-approve');
      // A timeout or cancellation is a refusal, but nobody denied it. A clear
      // or a widening is a settings change, not an approval. Keep each out of
      // the filters it does not belong to.
      if (filter.outcome === 'approved') {
        matching = matching.filter(e => e.approved === true && !isChangedAudit(e));
      } else if (filter.outcome === 'denied') {
        matching = matching.filter(e => e.approved === false
          && e.decidedBy !== 'timeout' && e.decidedBy !== 'cancelled'
          && !isClearedAudit(e));
      } else if (filter.outcome === 'timeout') matching = matching.filter(e => e.decidedBy === 'timeout');
      else if (filter.outcome === 'cancelled') matching = matching.filter(e => e.decidedBy === 'cancelled');
      else if (filter.outcome === 'cleared') matching = matching.filter(isClearedAudit);
      else if (filter.outcome === 'changed') matching = matching.filter(isChangedAudit);
      else if (filter.outcome === 'settings') {
        matching = matching.filter(e => isClearedAudit(e) || isChangedAudit(e));
      }
    }
    const matched = matching.length;

    // Newest first, then the requested page. The offset is applied after the
    // filters so "Load more" can continue a filtered list without gaps.
    const count = Math.max(1, Number(limit) || 200);
    const entries = matching.reverse().slice(offset, offset + count);

    return { entries, total, matched };
  } catch {
    return { entries: [], total: 0, matched: 0 };
  }
}

module.exports = {
  jarvisHome,
  sessionsDir,
  sessionIndexFile,
  memoryFile,
  auditFile,
  profileFile,
  readProfile,
  saveProfile,
  cleanPreferredName,
  newSessionId,
  newSession,
  saveSession,
  readSession,
  listSessions,
  deleteSession,
  updateSession,
  appendTranscript,
  readMemory,
  addFact,
  importFacts,
  editFact,
  forgetFact,
  writeMemory,
  audit,
  readAudit,
  MAX_AUDIT_LINES,
  safeId
};
