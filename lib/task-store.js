/**
 * Durable task state for Danavam's autonomous engineering runs.
 *
 * Layout (under ~/.danavam/tasks/<taskId>/, or DANAVAM_HOME):
 *   task.json            task record: state, options, checkpoints, usage (atomic writes)
 *   events.jsonl         append-only, redacted execution timeline
 *   run.lock             held by the one process executing the task
 *   control.json         cancel / pause requests from other processes (CLI, dashboard)
 *   approvals/<id>.json  approval requests; <id>.decision.json holds the answer
 *   conversations/       per-agent conversation checkpoints (resume mid-agent)
 *   artifacts/           screenshots, command logs, plan, report, file backups
 *
 * Single-writer rule: only the process holding run.lock writes task.json and
 * events.jsonl. Other processes talk to it through control.json and approval
 * decision files, which are written atomically (first decision wins).
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { EventEmitter } = require('events');

const store = require('./atomic-store');
const { redactValue, redactText } = require('./redact');
const paths = require('./paths');

const SCHEMA_VERSION = 1;

const STATES = Object.freeze({
  QUEUED: 'QUEUED',
  PLANNING: 'PLANNING',
  APPROVAL_REQUIRED: 'APPROVAL_REQUIRED',
  RUNNING: 'RUNNING',
  VERIFYING: 'VERIFYING',
  COMPLETED: 'COMPLETED',
  FAILED: 'FAILED',
  CANCELLED: 'CANCELLED',
  PAUSED: 'PAUSED',
  RECOVERING: 'RECOVERING'
});

const TERMINAL = new Set([STATES.COMPLETED, STATES.FAILED, STATES.CANCELLED]);
const ACTIVE = new Set([STATES.PLANNING, STATES.APPROVAL_REQUIRED, STATES.RUNNING, STATES.VERIFYING, STATES.RECOVERING]);

const TRANSITIONS = {
  QUEUED: ['PLANNING', 'RECOVERING', 'PAUSED', 'CANCELLED', 'FAILED'],
  PLANNING: ['APPROVAL_REQUIRED', 'RUNNING', 'VERIFYING', 'PAUSED', 'FAILED', 'CANCELLED', 'RECOVERING'],
  APPROVAL_REQUIRED: ['PLANNING', 'RUNNING', 'VERIFYING', 'PAUSED', 'FAILED', 'CANCELLED', 'RECOVERING'],
  RUNNING: ['VERIFYING', 'APPROVAL_REQUIRED', 'PAUSED', 'FAILED', 'CANCELLED', 'RECOVERING'],
  VERIFYING: ['RUNNING', 'APPROVAL_REQUIRED', 'COMPLETED', 'PAUSED', 'FAILED', 'CANCELLED', 'RECOVERING'],
  PAUSED: ['RECOVERING', 'CANCELLED', 'FAILED'],
  RECOVERING: ['PLANNING', 'APPROVAL_REQUIRED', 'RUNNING', 'VERIFYING', 'PAUSED', 'FAILED', 'CANCELLED'],
  // A finished task can be retried: a new execution starts from QUEUED.
  COMPLETED: ['QUEUED'],
  FAILED: ['QUEUED'],
  CANCELLED: ['QUEUED']
};

const TASK_ID = /^t_\d{8}-\d{6}_[a-f0-9]{6}$/;
const SAFE_NAME = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,120}$/;

function canTransition(from, to) {
  return from === to || (TRANSITIONS[from] || []).includes(to);
}

function newTaskId(now = new Date()) {
  const pad = (n, w = 2) => String(n).padStart(w, '0');
  const stamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
  return `t_${stamp}_${crypto.randomBytes(3).toString('hex')}`;
}

function newId(prefix) {
  return `${prefix}_${Date.now().toString(36)}${crypto.randomBytes(3).toString('hex')}`;
}

const DEFAULT_BUDGETS = Object.freeze({
  maxDurationMs: 60 * 60 * 1000,
  maxToolCalls: 250,
  maxTokens: 2000000,
  maxRepairAttempts: 3,
  maxAgentTurns: 30
});

class TaskHandle extends EventEmitter {
  constructor(storeRoot, id) {
    super();
    if (!TASK_ID.test(id)) throw new Error('Invalid task id: ' + id);
    this.id = id;
    this.dir = path.join(storeRoot, id);
    this.file = path.join(this.dir, 'task.json');
    this.eventsFile = path.join(this.dir, 'events.jsonl');
    this.lockFile = path.join(this.dir, 'run.lock');
    this.controlFile = path.join(this.dir, 'control.json');
    this.approvalsDir = path.join(this.dir, 'approvals');
    this.conversationsDir = path.join(this.dir, 'conversations');
    this.artifactsDir = path.join(this.dir, 'artifacts');
    this._seq = null;
    this._cache = null;
    this.setMaxListeners(50);
  }

  exists() {
    return fs.existsSync(this.file);
  }

  read() {
    // C043: Corrupt journal recovery - try to read task.json, if corrupt, try backup
    let task = store.readJson(this.file, null);
    if (!task) {
      // Try to recover from backup
      const backupFile = this.file + '.bak';
      const backupTask = store.readJson(backupFile, null);
      if (backupTask) {
        // Restore from backup
        store.writeJsonAtomic(this.file, backupTask);
        this.event('recovery', { message: 'Recovered task.json from backup after corruption', restoredFrom: 'backup' }, { level: 'warn' });
        task = backupTask;
      }
    }
    if (!task) throw new Error(`Task ${this.id} is missing or unreadable`);
    this._cache = task;
    return task;
  }

  update(mutator) {
    const task = this.read();
    const next = mutator(task) || task;
    next.updatedAt = new Date().toISOString();
    // C043: Create backup before writing
    try { fs.copyFileSync(this.file, this.file + '.bak'); } catch { /* ignore if missing */ }
    store.writeJsonAtomic(this.file, next);
    this._cache = next;
    return next;
  }

  get state() {
    return this.read().state;
  }

  transition(to, reason = '') {
    if (!STATES[to]) throw new Error('Unknown state: ' + to);
    let from;
    const task = this.update(t => {
      from = t.state;
      if (!canTransition(t.state, to)) {
        const error = new Error(`Invalid state transition ${t.state} → ${to}`);
        error.code = 'EBADSTATE';
        throw error;
      }
      if (t.state !== to) {
        t.state = to;
        t.stateHistory = [...(t.stateHistory || []), { state: to, at: new Date().toISOString(), reason: redactText(String(reason || '')).slice(0, 500) }].slice(-200);
      }
      return t;
    });
    if (from !== to) this.event('state', { from, to, reason: String(reason || '').slice(0, 500) });
    return task;
  }

  // ─── events ─────────────────────────────────────────────────────────

  _nextSeq() {
    if (this._seq === null) {
      // The current file may have just been rotated: fall back to the
      // newest rotated file so sequence numbers never restart.
      const last = store.readJsonl(this.eventsFile, { limit: 1 })[0] || store.readJsonl(this.eventsFile + '.1', { limit: 1 })[0];
      this._seq = last && Number.isInteger(last.seq) ? last.seq : 0;
    }
    this._seq += 1;
    return this._seq;
  }

  /**
   * Record one timeline event. Everything is redacted before it is written
   * or emitted, so secrets never reach disk, the dashboard or a terminal.
   */
  event(type, data = {}, { agent = data.agent || null, message = data.message || null, level = data.level || 'info' } = {}) {
    let executionId = null;
    try { executionId = (this._cache || this.read()).executionId || null; } catch { /* creation */ }
    const record = {
      seq: this._nextSeq(),
      ts: new Date().toISOString(),
      taskId: this.id,
      executionId,
      type,
      level,
      agent,
      message: message ? redactText(String(message)).slice(0, 2000) : null,
      data: redactValue(data)
    };
    store.appendJsonl(this.eventsFile, record);
    this.emit('event', record);
    return record;
  }

  events({ after = null, agent = null, type = null, level = null, limit = Infinity } = {}) {
    const types = type ? new Set(String(type).split(',')) : null;
    return store.readJsonl(this.eventsFile, {
      after,
      limit,
      filter: e => (!agent || e.agent === agent) && (!types || types.has(e.type)) && (!level || e.level === level)
    });
  }

  // ─── checkpoints ────────────────────────────────────────────────────

  checkpoint(stepId) {
    return (this.read().checkpoints || {})[stepId] || null;
  }

  setCheckpoint(stepId, patch) {
    let merged;
    this.update(t => {
      t.checkpoints = t.checkpoints || {};
      const previous = t.checkpoints[stepId] || { status: 'pending', attempts: 0 };
      merged = { ...previous, ...patch, updatedAt: new Date().toISOString() };
      if (patch.status === 'running' && previous.status !== 'running') merged.attempts = (previous.attempts || 0) + 1;
      t.checkpoints[stepId] = merged;
      return t;
    });
    if (patch.status === 'done' || patch.status === 'failed' || patch.status === 'skipped') {
      this.event('checkpoint', { step: stepId, status: patch.status, summary: patch.summary || null });
    }
    return merged;
  }

  // ─── usage & budgets ────────────────────────────────────────────────

  addUsage({ promptTokens = 0, completionTokens = 0, toolCalls = 0, llmCalls = 0 } = {}) {
    return this.update(t => {
      const u = t.usage || (t.usage = { promptTokens: 0, completionTokens: 0, toolCalls: 0, llmCalls: 0 });
      u.promptTokens += promptTokens;
      u.completionTokens += completionTokens;
      u.toolCalls += toolCalls;
      u.llmCalls += llmCalls;
      return t;
    }).usage;
  }

  /** Returns a reason string when a budget is exhausted, else null. */
  budgetExceeded() {
    const t = this.read();
    const b = { ...DEFAULT_BUDGETS, ...(t.options?.budgets || {}) };
    const u = t.usage || {};
    const elapsed = (t.activeMs || 0) + (t.runStartedAt ? Date.now() - Date.parse(t.runStartedAt) : 0);
    if (elapsed > b.maxDurationMs) return `time budget exceeded (${Math.round(elapsed / 1000)}s > ${Math.round(b.maxDurationMs / 1000)}s)`;
    if ((u.toolCalls || 0) > b.maxToolCalls) return `tool-call budget exceeded (${u.toolCalls} > ${b.maxToolCalls})`;
    const tokens = (u.promptTokens || 0) + (u.completionTokens || 0);
    if (tokens > b.maxTokens) return `token budget exceeded (${tokens} > ${b.maxTokens})`;
    return null;
  }

  // ─── run lock (one executing process per task) ─────────────────────

  acquireRunLock() {
    const lock = store.acquireLock(this.lockFile, { owner: { taskId: this.id } });
    const executionId = newId('x');
    this.update(t => {
      t.executionId = executionId;
      t.runStartedAt = new Date().toISOString();
      t.owner = { pid: process.pid, host: os.hostname() };
      t.executions = [...(t.executions || []), { id: executionId, pid: process.pid, host: os.hostname(), startedAt: t.runStartedAt, takenOver: lock.takenOver }].slice(-50);
      return t;
    });
    const release = () => {
      try {
        this.update(t => {
          if (t.runStartedAt) t.activeMs = (t.activeMs || 0) + (Date.now() - Date.parse(t.runStartedAt));
          t.runStartedAt = null;
          t.owner = null;
          const ex = (t.executions || []).find(e => e.id === executionId);
          if (ex) { ex.endedAt = new Date().toISOString(); ex.state = t.state; }
          return t;
        });
      } catch { /* task removed */ }
      lock.release();
    };
    return { executionId, takenOver: lock.takenOver, previous: lock.previous, release };
  }

  /** Who is running this task right now, if anyone (live owner only). */
  liveOwner() {
    const holder = store.readJson(this.lockFile, null);
    if (!holder) return null;
    if (holder.host && holder.host !== os.hostname()) return holder;
    return store.isAlive(holder.pid) ? holder : null;
  }

  // ─── control channel ───────────────────────────────────────────────

  requestControl(command, by = 'cli') {
    if (!['cancel', 'pause'].includes(command)) throw new Error('Unknown control command: ' + command);
    store.writeJsonAtomic(this.controlFile, { command, by, at: new Date().toISOString() });
  }

  readControl() {
    return store.readJson(this.controlFile, null);
  }

  clearControl() {
    try { fs.unlinkSync(this.controlFile); } catch { /* none */ }
  }

  // ─── approvals ─────────────────────────────────────────────────────

  _approvalFile(id, decision = false) {
    if (!SAFE_NAME.test(id)) throw new Error('Invalid approval id');
    return path.join(this.approvalsDir, id + (decision ? '.decision.json' : '.json'));
  }

  _auditLogFile() {
    return path.join(this.dir, 'approvals-audit.jsonl');
  }

  _appendAuditLog(entry) {
    try {
      const line = JSON.stringify(entry) + '\n';
      fs.appendFileSync(this._auditLogFile(), line, { flag: 'a' });
    } catch { /* best effort */ }
  }

  createApproval(request) {
    const id = newId('a');
    const record = {
      id,
      taskId: this.id,
      status: 'pending',
      requestedAt: new Date().toISOString(),
      ...redactValue(request)
    };
    store.writeJsonAtomic(this._approvalFile(id), record);
    
    // C057: Audit log - record the approval request
    this._appendAuditLog({
      type: 'approval_request',
      id,
      taskId: this.id,
      at: record.requestedAt,
      category: record.category,
      risk: record.risk,
      label: record.label,
      summary: record.summary,
      tool: record.tool,
      agent: record.agent,
      cwd: record.cwd,
      policy: record.policy
    });
    
    return record;
  }

  updateApproval(id, patch) {
    const file = this._approvalFile(id);
    const current = store.readJson(file, null);
    if (!current) throw new Error('No approval ' + id);
    const next = { ...current, ...patch };
    store.writeJsonAtomic(file, next);
    return next;
  }

  /**
   * Record a decision. Exclusive create: the first decision wins, later ones
   * are rejected, so a late "approve" can never overturn a "reject".
   */
  decideApproval(id, approved, by = 'cli', note = '') {
    const request = store.readJson(this._approvalFile(id), null);
    if (!request) throw new Error(`No approval request ${id} for task ${this.id}`);
    if (request.status !== 'pending') throw new Error(`Approval ${id} is already ${request.status}`);
    const file = this._approvalFile(id, true);
    fs.mkdirSync(this.approvalsDir, { recursive: true });
    const decidedAt = new Date().toISOString();
    try {
      const fd = fs.openSync(file, 'wx', 0o600);
      fs.writeSync(fd, JSON.stringify({ approved: approved === true, by, note: String(note).slice(0, 500), at: decidedAt }));
      fs.closeSync(fd);
    } catch (error) {
      if (error.code === 'EEXIST') throw new Error(`Approval ${id} was already decided`);
      throw error;
    }
    
    // C057: Audit log - record the approval decision
    this._appendAuditLog({
      type: 'approval_decision',
      id,
      taskId: this.id,
      at: decidedAt,
      status: approved ? 'approved' : 'rejected',
      decidedBy: by,
      note,
      category: request.category,
      risk: request.risk,
      label: request.label,
      summary: request.summary,
      tool: request.tool,
      agent: request.agent
    });
    
    return { id, approved: approved === true };
  }

  readDecision(id) {
    return store.readJson(this._approvalFile(id, true), null);
  }

  listApprovals({ status = null } = {}) {
    let names = [];
    try { names = fs.readdirSync(this.approvalsDir); } catch { return []; }
    return names
      .filter(n => n.endsWith('.json') && !n.endsWith('.decision.json'))
      .map(n => store.readJson(path.join(this.approvalsDir, n), null))
      .filter(Boolean)
      .map(a => {
        if (a.status === 'pending') {
          const decision = this.readDecision(a.id);
          if (decision) return { ...a, status: decision.approved ? 'approved' : 'rejected', decidedBy: decision.by, decidedAt: decision.at };
        }
        return a;
      })
      .filter(a => !status || a.status === status)
      .sort((a, b) => String(a.requestedAt).localeCompare(String(b.requestedAt)));
  }

  // ─── conversation checkpoints ──────────────────────────────────────

  saveConversation(key, data) {
    if (!SAFE_NAME.test(key)) throw new Error('Invalid conversation key');
    store.writeJsonAtomic(path.join(this.conversationsDir, key + '.json'), data);
  }

  loadConversation(key) {
    if (!SAFE_NAME.test(key)) throw new Error('Invalid conversation key');
    return store.readJson(path.join(this.conversationsDir, key + '.json'), null);
  }

  // ─── artifacts ─────────────────────────────────────────────────────

  /** Path for an artifact. Names are confined to the artifacts folder. */
  artifactPath(name) {
    const clean = String(name).replace(/\\/g, '/');
    if (!clean || clean.includes('\0') || clean.split('/').some(p => p === '..' || p === '') || path.isAbsolute(clean)) {
      throw new Error('Invalid artifact name: ' + name);
    }
    const full = path.resolve(this.artifactsDir, clean);
    const rel = path.relative(this.artifactsDir, full);
    if (rel.startsWith('..') || path.isAbsolute(rel)) throw new Error('Invalid artifact name: ' + name);
    return full;
  }

  writeArtifact(name, content) {
    const file = this.artifactPath(name);
    store.writeFileAtomic(file, typeof content === 'string' || Buffer.isBuffer(content) ? content : JSON.stringify(content, null, 2));
    return file;
  }

  listArtifacts() {
    const out = [];
    const walk = (dir, prefix) => {
      let entries = [];
      try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
      for (const entry of entries) {
        const rel = prefix ? prefix + '/' + entry.name : entry.name;
        if (entry.isDirectory()) walk(path.join(dir, entry.name), rel);
        else {
          let size = 0;
          try { size = fs.statSync(path.join(dir, entry.name)).size; } catch { /* gone */ }
          out.push({ name: rel, size });
        }
      }
    };
    walk(this.artifactsDir, '');
    return out;
  }

  // ─── processes Danavam started for this task ─────────────────────────

  recordProcess(info) {
    this.update(t => {
      t.processes = [...(t.processes || []).filter(p => p.pid !== info.pid), { ...info, startedAt: info.startedAt || new Date().toISOString() }].slice(-50);
      return t;
    });
  }

  markProcessEnded(pid, extra = {}) {
    this.update(t => {
      for (const p of t.processes || []) if (p.pid === pid && !p.endedAt) Object.assign(p, { endedAt: new Date().toISOString() }, extra);
      return t;
    });
  }
}

class TaskStore {
  constructor({ root = paths.tasksDir() } = {}) {
    this.root = root;
  }

  create({ objective, title = null, workingDir, options = {}, kind = 'engineering', source = 'cli' }) {
    if (typeof objective !== 'string' || !objective.trim()) throw new Error('A task needs an objective');
    const dir = path.resolve(workingDir || process.cwd());
    if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) throw new Error('Not a directory: ' + dir);
    const id = newTaskId();
    const now = new Date().toISOString();
    const task = {
      schema: SCHEMA_VERSION,
      id,
      kind,
      source,
      title: (title || objective).replace(/\s+/g, ' ').trim().slice(0, 120),
      objective: objective.trim().slice(0, 20000),
      workingDir: dir,
      createdAt: now,
      updatedAt: now,
      state: STATES.QUEUED,
      stateHistory: [{ state: STATES.QUEUED, at: now, reason: 'created' }],
      phase: null,
      options: { ...options, budgets: { ...DEFAULT_BUDGETS, ...(options.budgets || {}) } },
      checkpoints: {},
      usage: { promptTokens: 0, completionTokens: 0, toolCalls: 0, llmCalls: 0 },
      executions: [],
      processes: [],
      result: null,
      error: null
    };
    fs.mkdirSync(path.join(this.root, id), { recursive: true, mode: 0o700 });
    const handle = new TaskHandle(this.root, id);
    store.writeJsonAtomic(handle.file, task);
    handle.event('created', { title: task.title, workingDir: dir, kind, source });
    return handle;
  }

  open(id) {
    if (typeof id !== 'string' || !TASK_ID.test(id)) return null;
    const handle = new TaskHandle(this.root, id);
    return handle.exists() ? handle : null;
  }

  /** Find by full id or a unique suffix/prefix (e.g. the 6-hex tail). */
  resolve(ref) {
    if (!ref) return null;
    const exact = this.open(ref);
    if (exact) return exact;
    const matches = this.ids().filter(id => id.endsWith(ref) || id.startsWith(ref));
    return matches.length === 1 ? this.open(matches[0]) : null;
  }

  ids() {
    let names = [];
    try { names = fs.readdirSync(this.root); } catch { return []; }
    return names.filter(n => TASK_ID.test(n)).sort();
  }

  /**
   * Task summaries, newest first. Filters: status (comma list), since/until
   * (dates), text (title/objective substring), limit.
   */
  list({ status = null, since = null, until = null, text = null, limit = 50 } = {}) {
    const states = status ? new Set(String(status).toUpperCase().split(',')) : null;
    const from = since ? Date.parse(since) : null;
    const to = until ? Date.parse(until) : null;
    const needle = text ? String(text).toLowerCase() : null;
    const out = [];
    for (const id of this.ids().reverse()) {
      const task = store.readJson(path.join(this.root, id, 'task.json'), null);
      if (!task) continue;
      const created = Date.parse(task.createdAt);
      if (states && !states.has(task.state)) continue;
      if (from !== null && Number.isFinite(from) && created < from) continue;
      if (to !== null && Number.isFinite(to) && created > to) continue;
      if (needle && !`${task.title} ${task.objective}`.toLowerCase().includes(needle)) continue;
      out.push(summarize(task));
      if (out.length >= limit) break;
    }
    return out;
  }

  /** Tasks left in an active state with no live process running them. */
  interrupted() {
    const out = [];
    for (const id of this.ids()) {
      const handle = this.open(id);
      if (!handle) continue;
      let task;
      try { task = handle.read(); } catch { continue; }
      if (ACTIVE.has(task.state) && !handle.liveOwner()) out.push(summarize(task));
    }
    return out;
  }
}

function summarize(task) {
  return {
    id: task.id,
    title: task.title,
    state: task.state,
    phase: task.phase || null,
    kind: task.kind,
    workingDir: task.workingDir,
    createdAt: task.createdAt,
    updatedAt: task.updatedAt,
    verdict: task.result?.verdict || null,
    usage: task.usage || null
  };
}

module.exports = {
  TaskStore,
  TaskHandle,
  STATES,
  TERMINAL,
  ACTIVE,
  TRANSITIONS,
  DEFAULT_BUDGETS,
  canTransition,
  TASK_ID,
  summarize,
  newTaskId,
  newId,
  SCHEMA_VERSION
};
