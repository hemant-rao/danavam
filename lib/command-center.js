/**
 * Command Center: a local dashboard for tasks, approvals and schedules.
 *
 * Security:
 *   - listens on 127.0.0.1 only; requests whose Host is not localhost are
 *     refused (DNS-rebinding protection)
 *   - every /api call needs the bearer token from ~/.danavam/center-token
 *     (created once, mode 0600); the browser receives it in the URL fragment,
 *     which is never sent to a server or written to a log
 *   - state-changing calls must come from the dashboard's own origin
 *   - per-client rate limit; strict Content-Security-Policy; no external
 *     resources, no telemetry
 *   - webhooks (/hooks/<id>) are authenticated by the schedule's own token
 *
 * The dashboard never runs tasks itself: it starts background workers
 * (`danavam task resume <id> --worker`) and talks to running tasks through
 * their control and decision files, exactly like the CLI.
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const express = require('express');

const paths = require('./paths');
const store = require('./atomic-store');
const { TaskStore, STATES, TERMINAL, ACTIVE, summarize } = require('./task-store');
const freeModels = require('./free-models');
const { cleanupRecordedProcesses } = require('./process-utils');
const { Scheduler, loadSchedules, updateSchedule, findSchedule, describeTrigger, nextCronRun } = require('./scheduler');
const { registerSecret, redactText } = require('./redact');
const { ChatService } = require('./chat-service');

const DEFAULT_PORT = 7861;
const ARTIFACT_TYPES = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.md': 'text/plain; charset=utf-8', '.log': 'text/plain; charset=utf-8', '.diff': 'text/plain; charset=utf-8', '.json': 'application/json; charset=utf-8', '.txt': 'text/plain; charset=utf-8' };
const DESKTOP_MODES = ['dry-run', 'guide', 'drive'];
const MAX_DESKTOP_SESSIONS = 30;
const MAX_DESKTOP_EVENTS = 400;
const MAX_DESKTOP_HISTORY = 20;
const MAX_DESKTOP_HISTORY_EVENTS = 100;
const DESKTOP_HISTORY_STATUSES = ['completed', 'failed', 'stopped'];
const MAX_DESKTOP_FRAME_BYTES = 16 * 1024 * 1024;
const DESKTOP_FRAME_CACHE_MS = 700;
const DESKTOP_SESSION_FRAME_MAX_AGE_MS = 5000;
const DESKTOP_FRAME_TYPES = ['image/jpeg', 'image/png', 'image/webp'];

function desktopHttpError(status, message) {
  const error = new Error(message);
  error.status = status;
  return error;
}

function desktopOneLine(value, max = 240) {
  const text = String(value || '').replace(/\s+/g, ' ').trim();
  return text.length > max ? text.slice(0, max - 1) + '…' : text;
}

function cleanDesktopSpec(value, name) {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value !== 'string') throw desktopHttpError(400, `${name} must be a string`);
  const text = value.trim();
  if (!text) return null;
  if (text.length > 120 || !/^[A-Za-z0-9._:/@+-]+$/.test(text)) {
    throw desktopHttpError(400, `${name} must be 1-120 letters, digits or ._:/@+- characters`);
  }
  return text;
}

// A provider/decider shown on an approval card. Ready events and bridge reads
// can hold text outside the start-request validator, so clean, cap and redact
// before storing it.
function cleanDesktopPair(value, max = 160) {
  if (typeof value !== 'string') return null;
  const text = redactText(value.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max));
  return text || null;
}

function desktopEventLine(event = {}) {
  const type = String(event.type || '');
  if (type === 'ready') return `Desktop session ready${event.mode ? ` in ${event.mode} mode` : ''}.`;
  if (type === 'label') return desktopOneLine(event.label || '', 120) || null;
  if (type === 'say') return desktopOneLine(event.text || '', 400) || null;
  if (type === 'commands') {
    const lines = Array.isArray(event.lines) ? event.lines.filter(Boolean).map(line => desktopOneLine(line, 120)) : [];
    return lines.length ? lines.map(line => `→ ${line}`).join('; ') : null;
  }
  if (type === 'safety') {
    if (event.phase !== 'finished') return null;
    return `Safety check ${event.outcome || 'checked'}.`;
  }
  if (type === 'task') {
    if (event.state !== 'done' && event.state !== 'stopped') return null;
    return `Desktop task ${event.state}.`;
  }
  if (type === 'error') return `Desktop problem: ${desktopOneLine(event.message || 'the desktop session reported a problem', 400)}`;
  if (type === 'closed') return desktopOneLine(event.reason || 'the desktop session closed', 200) || null;
  return null;
}

// A decision the desktop session reports itself. An approval went through the
// handler; a refusal is a timeout when the session says `timedOut: true`
// (older events without the flag fall back to matching the reason text:
// "no answer in time (timed out after ...)"), otherwise it is a plain session
// refusal.
function desktopSessionDecisionBy(approved, reason, timedOut) {
  if (approved) return 'handler';
  if (typeof timedOut === 'boolean') return timedOut ? 'timeout' : 'session';
  return /no answer in time|tim(?:ed|e)[ -]?out/i.test(String(reason || '')) ? 'timeout' : 'session';
}

function centerToken(env = process.env) {
  const file = paths.centerTokenFile(env);
  let token = null;
  try { token = fs.readFileSync(file, 'utf8').trim(); } catch { /* create */ }
  if (!token || token.length < 32) {
    token = crypto.randomBytes(32).toString('hex');
    store.writeFileAtomic(file, token + '\n', { mode: 0o600 });
  }
  registerSecret(token);
  return token;
}

function safeEqual(a, b) {
  const x = Buffer.from(String(a || ''));
  const y = Buffer.from(String(b || ''));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

function rateLimiter({ windowMs = 60000, max = 600 } = {}) {
  const hits = new Map();
  return (req, res, next) => {
    const key = req.socket.remoteAddress || 'local';
    const now = Date.now();
    const entry = hits.get(key) || { start: now, count: 0 };
    if (now - entry.start > windowMs) { entry.start = now; entry.count = 0; }
    entry.count++;
    hits.set(key, entry);
    if (entry.count > max) return res.status(429).json({ error: 'Too many requests' });
    next();
  };
}

function createCenterApp({ env = process.env, spawnWorker, scheduler = null, token = centerToken(env), port = DEFAULT_PORT, chatService = null, desktopAdapter = undefined }) {
  const app = express();
  const tasks = () => new TaskStore({ root: paths.tasksDir(env) });
  const chat = chatService || new ChatService({ env });
  app.locals.chat = chat;
  let desktop = null;
  if (desktopAdapter !== undefined) {
    desktop = desktopAdapter;
  } else {
    try { desktop = require('./desktop'); } catch { desktop = null; }
  }
  const desktopSessions = new Map();
  let desktopOrdinal = 0;

  const desktopInfo = () => {
    if (!desktop || typeof desktop.probe !== 'function') {
      return { available: false, reason: 'Freefall desktop automation is not installed. Run: danavam freefall install', version: null, modes: [] };
    }
    try {
      const info = desktop.probe(env) || {};
      const available = info.available === true;
      // Only offer `drive` where Freefall can really move the mouse. An older
      // adapter without the flag is taken at its word and keeps every mode.
      const canDrive = info.inputSupported !== false;
      return {
        available,
        inputSupported: canDrive,
        reason: info.reason ? redactText(String(info.reason)) : null,
        version: info.version || null,
        modes: available ? DESKTOP_MODES.filter(mode => mode !== 'drive' || canDrive) : []
      };
    } catch (error) {
      return { available: false, reason: redactText(error.message || 'Freefall desktop automation is not available.'), version: null, modes: [] };
    }
  };
  const desktopActive = record => record.status === 'running' || record.status === 'stopping';
  const desktopSummary = record => ({
    id: record.id,
    task: record.task,
    mode: record.mode,
    provider: record.provider || null,
    decider: record.decider || null,
    status: record.status,
    startedAt: record.startedAt,
    finishedAt: record.finishedAt || null,
    summary: record.summary || null,
    error: record.error || null,
    path: record.path || null,
    turns: record.turns ?? null,
    commands: record.commands ?? null,
    frames: record.frames ?? null,
    durationMs: record.durationMs ?? null,
    stopRequested: record.stopRequested === true,
    pendingApprovals: record.pending.size
  });
  // Finished desktop sessions are kept in ~/.danavam/desktop-sessions.json so
  // the panel still shows them after a restart. Only terminal sessions are
  // written; anything that was running when the server stopped is gone with
  // its process and is not resurrected as stale "running" history.
  const desktopHistoryFile = paths.desktopSessionsFile(env);
  const desktopHistoryStamp = () => {
    try {
      const stat = fs.statSync(desktopHistoryFile);
      return `${stat.mtimeMs}:${stat.size}`;
    } catch { return 'missing'; }
  };
  let desktopHistoryFileStamp = desktopHistoryStamp();
  let desktopHistoryClearedAt = null;
  // A tombstone read from another Command Center also covers rows already in
  // memory (including this process's own finished ones): drop them so the
  // panel does not keep showing history the user cleared elsewhere.
  const dropClearedDesktopSessions = () => {
    if (!desktopHistoryClearedAt) return;
    for (const [id, record] of [...desktopSessions]) {
      if (record.finishedAt && String(record.finishedAt) <= desktopHistoryClearedAt) desktopSessions.delete(id);
    }
  };
  const persistDesktopHistory = ({ replace = false } = {}) => {
    try {
      // Two Command Centers sharing this home can finish at the same moment:
      // take a short-lived lock (same idea as Freefall's notes store) around
      // the read-merge-write so each save sees the other's row. Stale locks
      // from a dead process are taken over; if the lock cannot be had within
      // 1 s the best-effort save is skipped instead of blocking the dashboard.
      store.withLockSync(`${desktopHistoryFile}.lock`, () => {
        // Rows loaded from the file are not this process's work: never write
        // them back, or a clear in another Command Center would be undone.
        const local = [...desktopSessions.values()]
          .filter(record => record.finishedAt && !record.historyOnly)
          .sort((a, b) => a.ordinal - b.ordinal)
          .slice(-MAX_DESKTOP_HISTORY)
          .map(record => ({
            ...desktopSummary(record),
            events: record.events.slice(-MAX_DESKTOP_HISTORY_EVENTS).map(event => ({ ...event }))
          }));
        let sessions = local;
        let clearedAt = desktopHistoryClearedAt;
        if (replace) {
          clearedAt = new Date().toISOString();
          desktopHistoryClearedAt = clearedAt;
          sessions = local.filter(row => String(row.finishedAt || '') > clearedAt);
        } else {
          // Another Command Center sharing this DANAVAM_HOME may have finished
          // sessions since this process loaded the file. Merge what is on disk now
          // (cleaned like loaded rows) with this process's finished rows, which win
          // for the same id, so neither instance drops the other's history.
          const data = store.readJson(desktopHistoryFile, null);
          const disk = data && Array.isArray(data.sessions) ? data.sessions : [];
          if (data && typeof data.clearedAt === 'string' && data.clearedAt) {
            clearedAt = data.clearedAt;
            desktopHistoryClearedAt = clearedAt;
          }
          const merged = new Map();
          for (const item of disk.slice(-MAX_DESKTOP_HISTORY)) {
            const row = cleanHistoryRow(item);
            if (!row || (clearedAt && String(row.finishedAt || '') <= clearedAt)) continue;
            merged.set(row.id, row);
          }
          for (const row of local) {
            if (clearedAt && String(row.finishedAt || '') <= clearedAt) continue;
            merged.set(row.id, row);
          }
          sessions = [...merged.values()]
            .sort((a, b) => String(a.finishedAt || '').localeCompare(String(b.finishedAt || '')))
            .slice(-MAX_DESKTOP_HISTORY);
        }
        const payload = {
          version: 1,
          sessions,
          ...(clearedAt ? { clearedAt } : {})
        };
        store.writeJsonAtomic(desktopHistoryFile, payload);
        // The merge above put the other Command Centers' rows in the FILE.
        // Take them into memory as well, because the stamp below says "in
        // sync": without this load `reconcileDesktopHistory` returns early on
        // every later poll and those rows are never shown here at all.
        loadDesktopHistory(payload, desktopHistoryStamp());
      }, { timeoutMs: 1000 });
      // A tombstone read from another Command Center also covers rows already
      // in memory (including this process's own finished ones): drop them so
      // the panel does not keep showing history the user cleared elsewhere.
      dropClearedDesktopSessions();
    } catch { /* history is best effort; a disk error must not fail a task */ }
  };
  const cleanHistoryEvent = event => {
    if (!event || typeof event !== 'object') return null;
    const type = typeof event.type === 'string' ? event.type.slice(0, 40) : '';
    if (!type) return null;
    const entry = { seq: Number.isFinite(event.seq) ? event.seq : 0, type };
    if (typeof event.at === 'string') entry.at = event.at;
    for (const [key, max] of [['text', 2000], ['summary', 500], ['step', 80], ['approvalId', 80], ['cmdId', 160], ['decidedBy', 40]]) {
      if (typeof event[key] === 'string') entry[key] = redactText(event[key]).slice(0, max);
    }
    if (typeof event.reason === 'string') entry.reason = redactText(event.reason).slice(0, 500);
    for (const key of ['desktopProvider', 'desktopDecider']) {
      const value = cleanDesktopPair(event[key]);
      if (value) entry[key] = value;
    }
    if (typeof event.approved === 'boolean') entry.approved = event.approved;
    return entry;
  };
  const cleanHistoryRow = item => {
    if (!item || typeof item !== 'object') return null;
    const id = typeof item.id === 'string' ? item.id : '';
    if (!/^dc_[A-Za-z0-9_]{1,80}$/.test(id)) return null;
    if (!DESKTOP_HISTORY_STATUSES.includes(item.status)) return null;
    if (typeof item.finishedAt !== 'string' || !item.finishedAt) return null;
    const events = (Array.isArray(item.events) ? item.events : [])
      .map(cleanHistoryEvent)
      .filter(Boolean)
      .slice(-MAX_DESKTOP_HISTORY_EVENTS);
    return {
      id,
      task: redactText(typeof item.task === 'string' ? item.task : '').slice(0, 4000),
      mode: DESKTOP_MODES.includes(item.mode) ? item.mode : 'dry-run',
      provider: cleanDesktopPair(item.provider) || null,
      decider: cleanDesktopPair(item.decider) || null,
      status: item.status,
      startedAt: typeof item.startedAt === 'string' ? item.startedAt : item.finishedAt,
      finishedAt: item.finishedAt,
      summary: typeof item.summary === 'string' ? redactText(item.summary).slice(0, 2000) : null,
      error: typeof item.error === 'string' ? redactText(item.error).slice(0, 2000) : null,
      path: typeof item.path === 'string' ? item.path.slice(0, 1000) : null,
      turns: Number.isFinite(item.turns) ? item.turns : null,
      commands: Number.isFinite(item.commands) ? item.commands : null,
      frames: Number.isFinite(item.frames) ? item.frames : null,
      durationMs: Number.isFinite(item.durationMs) ? item.durationMs : null,
      stopRequested: item.stopRequested === true,
      pendingApprovals: 0,
      events
    };
  };
  const loadDesktopHistory = (data, stamp = desktopHistoryStamp()) => {
    const payload = data === undefined ? store.readJson(desktopHistoryFile, null) : data;
    const list = payload && Array.isArray(payload.sessions) ? payload.sessions : [];
    if (payload && typeof payload.clearedAt === 'string' && payload.clearedAt) desktopHistoryClearedAt = payload.clearedAt;
    for (const item of list.slice(-MAX_DESKTOP_HISTORY)) {
      const row = cleanHistoryRow(item);
      if (!row || desktopSessions.has(row.id)) continue;
      if (desktopHistoryClearedAt && String(row.finishedAt || '') <= desktopHistoryClearedAt) continue;
      const events = row.events;
      desktopSessions.set(row.id, {
        id: row.id,
        ordinal: ++desktopOrdinal,
        task: row.task,
        mode: row.mode,
        provider: row.provider,
        decider: row.decider,
        status: row.status,
        startedAt: row.startedAt,
        finishedAt: row.finishedAt,
        events,
        seq: events.reduce((max, event) => Math.max(max, event.seq || 0), 0),
        pending: new Map(),
        recentDecisions: [],
        pairLookup: null,
        frame: null,
        stopRequested: row.stopRequested,
        summary: row.summary,
        error: row.error,
        path: row.path,
        turns: row.turns,
        commands: row.commands,
        frames: row.frames,
        durationMs: row.durationMs,
        // Loaded from disk, not finished here: normal saves never write it
        // back, so a clear in another Command Center stays cleared.
        historyOnly: true
      });
    }
    // The stamp is taken before the read: a write that lands while this read
    // is in flight is newer than the stamp, so the next status poll reconciles
    // again instead of keeping a row the other center just cleared.
    desktopHistoryFileStamp = stamp;
  };
  // Another Command Center sharing this home may clear history or finish a
  // session. Re-read when the file changes: drop this process's loaded rows
  // and any local finished row covered by the clear tombstone, then load what
  // is on disk now. Running and newer local rows stay.
  const reconcileDesktopHistory = () => {
    const stamp = desktopHistoryStamp();
    if (stamp === desktopHistoryFileStamp) return;
    const data = store.readJson(desktopHistoryFile, null);
    if (data && typeof data.clearedAt === 'string' && data.clearedAt) desktopHistoryClearedAt = data.clearedAt;
    for (const [id, record] of [...desktopSessions]) {
      if (record.historyOnly) {
        desktopSessions.delete(id);
        continue;
      }
      if (record.finishedAt && desktopHistoryClearedAt && String(record.finishedAt) <= desktopHistoryClearedAt) {
        desktopSessions.delete(id);
      }
    }
    loadDesktopHistory(data, stamp);
  };
  loadDesktopHistory();
  const pushDesktopEvent = (record, event) => {
    const entry = { seq: ++record.seq, at: new Date().toISOString(), ...event };
    if (typeof entry.text === 'string') entry.text = redactText(entry.text);
    if (typeof entry.summary === 'string') entry.summary = redactText(entry.summary);
    if (typeof entry.reason === 'string') entry.reason = redactText(entry.reason).slice(0, 500);
    record.events.push(entry);
    if (record.events.length > MAX_DESKTOP_EVENTS) record.events.splice(0, record.events.length - MAX_DESKTOP_EVENTS);
    return entry;
  };
  const noteDesktopDecision = (record, entry, approved) => {
    // Every decision path deletes the pending entry and then calls this, so
    // this is the one place that has to release its expiry timer.
    if (entry && entry.timer) {
      clearTimeout(entry.timer);
      entry.timer = null;
    }
    record.recentDecisions.push({
      cmdId: entry.cmdId || null,
      approvalId: entry.id,
      approved: approved === true,
      at: Date.now()
    });
    if (record.recentDecisions.length > 20) record.recentDecisions.splice(0, record.recentDecisions.length - 20);
  };
  // The pair in effect for a decision, so an audit replay does not need to
  // join the decision row to its approval_request row by approvalId.
  const desktopDecisionPair = (record, entry) => {
    const provider = (entry && entry.desktopProvider) || record.provider || null;
    const decider = (entry && entry.desktopDecider) || record.decider || null;
    return {
      ...(provider ? { desktopProvider: provider } : {}),
      ...(decider ? { desktopDecider: decider } : {})
    };
  };
  const denyPendingDesktop = (record, reason, decidedBy = 'session') => {
    for (const [id, entry] of [...record.pending]) {
      record.pending.delete(id);
      noteDesktopDecision(record, entry, false);
      pushDesktopEvent(record, {
        type: 'approval_decision',
        text: `Refused: ${entry.summary} (${reason})`,
        approved: false,
        approvalId: id,
        cmdId: entry.cmdId,
        decidedBy,
        reason,
        ...desktopDecisionPair(record, entry)
      });
      try { entry.resolve({ approved: false, reason }); } catch { /* handler went away */ }
    }
  };
  const stopDesktopRecord = (record, decidedBy = 'stop') => {
    if (!desktopActive(record)) return false;
    let stopped = 0;
    try {
      if (desktop && typeof desktop.stop === 'function') {
        // The adapter returns { ok, stopped } while older fakes return a number.
        const result = desktop.stop({ all: false }, { sessionId: record.id });
        stopped = typeof result === 'number' ? result : Number(result && result.stopped) || 0;
      }
    } catch (error) {
      throw desktopHttpError(500, `Could not stop the desktop task: ${redactText(error.message || 'unknown error')}`);
    }
    if (stopped > 0) {
      record.stopRequested = true;
      if (record.status === 'running') record.status = 'stopping';
      record.frame = null;
      denyPendingDesktop(record, 'the desktop session was stopped', decidedBy);
    }
    return stopped > 0;
  };
  app.locals.desktop = {
    status: desktopInfo,
    stopAll: () => {
      for (const record of desktopSessions.values()) {
        if (!desktopActive(record)) continue;
        try { stopDesktopRecord(record, 'shutdown'); } catch { /* best effort on shutdown */ }
      }
    }
  };
  const allowedHosts = new Set([`127.0.0.1:${port}`, `localhost:${port}`, `[::1]:${port}`]);
  const allowedOrigins = new Set([...allowedHosts].map(h => `http://${h}`));

  app.disable('x-powered-by');
  app.use((req, res, next) => {
    if (!allowedHosts.has(String(req.headers.host || '').toLowerCase())) return res.status(421).send('Wrong host');
    res.set({
      'Content-Security-Policy': "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' blob:; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
      'X-Content-Type-Options': 'nosniff',
      'X-Frame-Options': 'DENY',
      'Referrer-Policy': 'no-referrer',
      'Cache-Control': 'no-store'
    });
    next();
  });
  app.use(rateLimiter());
  app.use(express.json({ limit: '256kb' }));

  // ── static dashboard (no data in it) ──
  const ui = path.join(__dirname, 'center-ui');
  app.get('/', (req, res) => res.type('html').send(fs.readFileSync(path.join(ui, 'index.html'), 'utf8')));
  app.get('/app.js', (req, res) => res.type('application/javascript').send(fs.readFileSync(path.join(ui, 'app.js'), 'utf8')));
  app.get('/app.css', (req, res) => res.type('text/css').send(fs.readFileSync(path.join(ui, 'app.css'), 'utf8')));

  // ── webhooks (schedule token, not the dashboard token) ──
  app.post('/hooks/:id', (req, res) => {
    if (!scheduler) return res.status(503).json({ error: 'scheduler not running in this Command Center' });
    const out = scheduler.webhook(req.params.id, req.get('x-danavam-token'));
    res.status(out.status).json(out.body);
  });

  // ── API auth ──
  app.use('/api', (req, res, next) => {
    const header = req.get('authorization') || '';
    const given = header.startsWith('Bearer ') ? header.slice(7) : '';
    if (!safeEqual(given, token)) return res.status(401).json({ error: 'Missing or wrong dashboard token. Open the link printed by `danavam center`.' });
    if (req.method !== 'GET') {
      const origin = req.get('origin');
      if (origin && !allowedOrigins.has(origin)) return res.status(403).json({ error: 'Cross-origin request refused' });
    }
    next();
  });

  const open = (req, res) => {
    const handle = tasks().resolve(req.params.id);
    if (!handle) { res.status(404).json({ error: 'No such task' }); return null; }
    return handle;
  };
  const wrap = fn => async (req, res) => {
    try { await fn(req, res); } catch (error) { res.status(error.status || 400).json({ error: error.message }); }
  };

  app.get('/api/health', (req, res) => res.json({
    ok: true,
    version: require('../package.json').version,
    scheduler: Boolean(scheduler),
    tasksDir: paths.tasksDir(env),
    desktopPendingApprovals: [...desktopSessions.values()].reduce((sum, record) => sum + record.pending.size, 0)
  }));

  app.get('/api/tasks', wrap((req, res) => {
    const s = tasks();
    const list = s.list({ status: req.query.status || null, text: req.query.text || null, limit: Math.min(Number(req.query.limit) || 100, 500) })
      .map(t => {
        const h = s.open(t.id);
        const live = Boolean(h && h.liveOwner());
        return { ...t, live, interrupted: ACTIVE.has(t.state) && !live, pendingApprovals: h ? h.listApprovals({ status: 'pending' }).length : 0 };
      });
    res.json({ tasks: list });
  }));

  app.post('/api/tasks', wrap((req, res) => {
    const { objective, workingDir, effort = 'medium', approvePlan = false, autoApprove = false, browser = null } = req.body || {};
    if (typeof objective !== 'string' || !objective.trim()) throw new Error('objective is required');
    if (typeof workingDir !== 'string' || !path.isAbsolute(workingDir)) throw new Error('workingDir must be an absolute folder path');
    if (!['low', 'medium', 'high'].includes(effort)) throw new Error('effort must be low, medium or high');
    if (autoApprove === true && approvePlan === true) throw new Error('Auto-approve and plan approval cannot be used together');
    const handle = tasks().create({ objective, workingDir, source: 'dashboard', options: { effort, approvePlan: approvePlan === true, autoApprove: autoApprove === true, browser: browser === true ? true : browser === false ? false : null, approvalPolicy: autoApprove === true ? 'auto' : 'queue', models: {}, allow: [], budgets: {} } });
    const worker = spawnWorker(handle, { expectState: STATES.QUEUED });
    res.status(201).json({ id: handle.id, pid: worker.pid });
  }));

  app.get('/api/tasks/:id', wrap((req, res) => {
    const h = open(req, res);
    if (!h) return;
    const t = h.read();
    const live = h.liveOwner();
    res.json({ task: t, live: Boolean(live), interrupted: ACTIVE.has(t.state) && !live, approvals: h.listApprovals(), artifacts: h.listArtifacts() });
  }));

  app.get('/api/tasks/:id/events', wrap((req, res) => {
    const h = open(req, res);
    if (!h) return;
    const after = req.query.after ? Number(req.query.after) : null;
    const events = h.events({ after, agent: req.query.agent || null, type: req.query.type || null, limit: Math.min(Number(req.query.limit) || 500, 5000) });
    res.json({ events });
  }));

  // C047: SSE endpoint for real-time task updates with Last-Event-ID reconnection
  // Accepts token via query param for EventSource (which can't send custom headers)
  app.get('/api/tasks/:id/stream', (req, res) => {
    // Allow token via query param for EventSource connections
    const queryToken = req.query.token;
    if (queryToken) {
      if (!safeEqual(queryToken, token)) return res.status(401).json({ error: 'Invalid token' });
    } else {
      // Standard header auth for direct API calls
      const header = req.get('authorization') || '';
      const given = header.startsWith('Bearer ') ? header.slice(7) : '';
      if (!safeEqual(given, token)) return res.status(401).json({ error: 'Missing or wrong dashboard token' });
    }
    
    const h = open(req, res);
    if (!h) return;
    
    // Check Last-Event-ID header for reconnection
    const lastEventId = req.get('last-event-id') || req.query.lastEventId || null;
    const after = lastEventId ? Number(lastEventId) : (req.query.after ? Number(req.query.after) : null);
    
    // SSE headers
    res.set({
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      'Connection': 'keep-alive',
      'X-Accel-Buffering': 'no'
    });
    res.flushHeaders();
    
    // Send initial connection event
    const sendEvent = (data, event = 'message') => {
      res.write(`event: ${event}\n`);
      if (typeof data === 'object') {
        res.write(`data: ${JSON.stringify(data)}\n`);
      } else {
        res.write(`data: ${data}\n`);
      }
      res.write('\n');
    };
    
    // Send initial state if reconnecting
    if (after) {
      const events = h.events({ after, limit: 100 });
      for (const e of events) {
        sendEvent(e, e.type || 'event');
      }
    }
    
    // Heartbeat
    const heartbeatInterval = setInterval(() => {
      if (res.writableEnded || res.destroyed) {
        clearInterval(heartbeatInterval);
        return;
      }
      res.write(': heartbeat\n\n');
    }, 15000);
    if (heartbeatInterval.unref) heartbeatInterval.unref();
    
    // Listen for new events
    const listener = (event) => {
      if (res.writableEnded || res.destroyed) return;
      sendEvent(event, event.type || 'event');
    };
    h.on('event', listener);
    
    // Cleanup on close
    req.on('close', () => {
      clearInterval(heartbeatInterval);
      h.off('event', listener);
    });
  });

  app.get(/^\/api\/tasks\/([^/]+)\/artifacts\/(.+)$/, wrap((req, res) => {
    req.params.id = req.params[0];
    const h = open(req, res);
    if (!h) return;
    const file = h.artifactPath(decodeURIComponent(req.params[1]));
    if (!fs.existsSync(file) || !fs.statSync(file).isFile()) return res.status(404).json({ error: 'No such artifact' });
    res.type(ARTIFACT_TYPES[path.extname(file).toLowerCase()] || 'application/octet-stream');
    res.set('Content-Disposition', 'inline');
    fs.createReadStream(file).pipe(res);
  }));

  app.post('/api/tasks/:id/:action(pause|resume|cancel|retry)', wrap(async (req, res) => {
    const h = open(req, res);
    if (!h) return;
    const t = h.read();
    const live = h.liveOwner();
    switch (req.params.action) {
      case 'pause':
        if (TERMINAL.has(t.state) || t.state === STATES.PAUSED) throw new Error(`Task is already ${t.state}`);
        if (live) h.requestControl('pause', 'dashboard'); else h.transition(STATES.PAUSED, 'paused from the dashboard');
        return res.json({ ok: true, requested: Boolean(live) });
      case 'cancel':
        if (TERMINAL.has(t.state)) throw new Error(`Task is already ${t.state}`);
        if (live) { h.requestControl('cancel', 'dashboard'); return res.json({ ok: true, requested: true }); }
        for (const p of await cleanupRecordedProcesses(t.processes)) if (p.action !== 'not-ours') h.markProcessEnded(p.pid, { cleanup: p.action });
        h.transition(STATES.CANCELLED, 'cancelled from the dashboard');
        return res.json({ ok: true });
      case 'resume':
        if (TERMINAL.has(t.state)) throw new Error(`Task is ${t.state}; use retry`);
        if (live) throw new Error('Task is already running');
        return res.json({ ok: true, pid: spawnWorker(h).pid });
      case 'retry': {
        if (!TERMINAL.has(t.state)) throw new Error(`Task is ${t.state}; resume it instead`);
        require('./task-cli').resetForRetry(h);
        return res.json({ ok: true, pid: spawnWorker(h, { expectState: STATES.QUEUED }).pid });
      }
      default: throw new Error('Unknown action');
    }
  }));

  app.post('/api/tasks/:id/approvals/:aid', wrap((req, res) => {
    const h = open(req, res);
    if (!h) return;
    const { approved, note = '' } = req.body || {};
    if (typeof approved !== 'boolean') throw new Error('approved must be true or false');
    res.json(h.decideApproval(req.params.aid, approved, 'dashboard', String(note).slice(0, 500)));
  }));

  app.get('/api/schedules', wrap((req, res) => {
    res.json({
      schedules: loadSchedules(env).map(s => {
        let next = null;
        if (s.enabled && s.trigger.type === 'cron') { try { next = nextCronRun(s.trigger.cron, new Date(s.lastRunAt || Date.now())).toISOString(); } catch { /* invalid */ } }
        return { ...s, trigger: { ...s.trigger, secret: undefined }, describe: describeTrigger(s.trigger), nextRunAt: next };
      }),
      timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      schedulerRunning: Boolean(scheduler)
    });
  }));

  // C045: Free models usage and waterfall state
  app.get('/api/free-models', wrap((req, res) => {
    const data = freeModels.report(env);
    res.json(data);
  }));

  // ── desktop panel: Freefall desktop tasks with a live frame and human approvals ──
  app.get('/api/desktop/status', wrap((req, res) => {
    // Pick up a clear or a finish from another Command Center sharing this
    // home before listing the sessions.
    reconcileDesktopHistory();
    dropClearedDesktopSessions();
    const sessions = [...desktopSessions.values()]
      .sort((a, b) => b.ordinal - a.ordinal)
      .map(desktopSummary);
    res.json({ ...desktopInfo(), sessions });
  }));

  // Clear finished desktop history (memory and disk) but leave running tasks.
  // A replace write is deliberate: the normal save merges the disk file back in,
  // which would immediately restore the rows the user just cleared.
  app.post('/api/desktop/history/clear', wrap((req, res) => {
    if (!req.is('application/json')) throw desktopHttpError(415, 'Use Content-Type: application/json');
    let cleared = 0;
    for (const [id, record] of [...desktopSessions]) {
      if (desktopActive(record) || !record.finishedAt) continue;
      desktopSessions.delete(id);
      cleared++;
    }
    persistDesktopHistory({ replace: true });
    res.json({ ok: true, cleared });
  }));

  app.post('/api/desktop/tasks', wrap((req, res) => {
    const body = req.body || {};
    const task = typeof body.task === 'string' ? body.task.trim() : '';
    if (!task) throw desktopHttpError(400, 'task is required');
    if (task.length > 4000) throw desktopHttpError(400, 'task is too long (4000 characters max)');
    const mode = body.mode === undefined || body.mode === null || body.mode === '' ? 'dry-run' : String(body.mode);
    if (!DESKTOP_MODES.includes(mode)) throw desktopHttpError(400, 'mode must be dry-run, guide or drive');
    if (mode === 'drive' && body.confirmDrive !== true) {
      throw desktopHttpError(400, 'Drive mode takes over the real mouse and keyboard. Send confirmDrive: true to start it.');
    }
    const provider = cleanDesktopSpec(body.provider, 'provider');
    const decider = cleanDesktopSpec(body.decider, 'decider');
    const info = desktopInfo();
    if (!info.available || !desktop || typeof desktop.execute !== 'function') {
      throw desktopHttpError(503, `Freefall desktop automation is not available: ${info.reason || 'unknown reason'}`);
    }
    // Refuse drive here rather than minutes later, inside Python, on a machine
    // where Freefall has no keyboard and mouse backend.
    if (mode === 'drive' && info.inputSupported === false) {
      throw desktopHttpError(400, `Drive mode needs Windows or macOS: Freefall has no keyboard and mouse backend for ${process.platform}. Use dry-run or guide.`);
    }

    const record = {
      id: `dc_${Date.now().toString(36)}_${crypto.randomBytes(4).toString('hex')}`,
      ordinal: ++desktopOrdinal,
      task,
      mode,
      provider,
      decider,
      status: 'running',
      startedAt: new Date().toISOString(),
      finishedAt: null,
      events: [],
      seq: 0,
      pending: new Map(),
      recentDecisions: [],
      pairLookup: null,
      frame: null,
      stopRequested: false,
      summary: null,
      error: null,
      path: null,
      turns: null,
      commands: null,
      frames: null,
      durationMs: null
    };
    desktopSessions.set(record.id, record);
    let prunedHistory = false;
    for (const [id, old] of [...desktopSessions.entries()].sort((a, b) => a[1].ordinal - b[1].ordinal)) {
      if (desktopSessions.size <= MAX_DESKTOP_SESSIONS) break;
      if (!desktopActive(old)) {
        desktopSessions.delete(id);
        if (old.finishedAt) prunedHistory = true;
      }
    }
    if (prunedHistory) persistDesktopHistory();

    const denyPending = (reason, decidedBy) => denyPendingDesktop(record, reason, decidedBy);
    const finish = (status, fields = {}) => {
      if (record.finishedAt) return;
      denyPending('the desktop session ended', 'session');
      record.frame = null;
      if (fields.summary !== undefined) record.summary = fields.summary ? redactText(String(fields.summary)).slice(0, 2000) : null;
      if (fields.error !== undefined) record.error = fields.error ? redactText(String(fields.error)).slice(0, 2000) : null;
      if (fields.path !== undefined) record.path = fields.path || null;
      if (fields.turns !== undefined) record.turns = fields.turns ?? null;
      if (fields.commands !== undefined) record.commands = fields.commands ?? null;
      if (fields.frames !== undefined) record.frames = fields.frames ?? null;
      if (fields.durationMs !== undefined) record.durationMs = fields.durationMs ?? null;
      record.finishedAt = new Date().toISOString();
      record.status = record.stopRequested && status !== 'completed' ? 'stopped' : status;
      persistDesktopHistory();
    };
    // Keep pending cards and the approval_request/approval_decision rows that
    // were written before a pair became known in step with the session summary.
    // A ready event names the pair the brain is really using, so it overwrites a
    // provisional start-option pair; a late configured-pair lookup only fills
    // missing halves.
    const applyPairToPending = ({ overwrite = false } = {}) => {
      if (!record.provider && !record.decider) return;
      const fill = target => {
        if (record.provider && (overwrite || !target.desktopProvider)) target.desktopProvider = record.provider;
        if (record.decider && (overwrite || !target.desktopDecider)) target.desktopDecider = record.decider;
      };
      for (const entry of record.pending.values()) fill(entry);
      for (const event of record.events) {
        if (event.type === 'approval_request' || event.type === 'approval_decision') fill(event);
      }
    };
    // A ready event usually names the pair the brain is really using, so this
    // read only runs when a half is still missing (or an adapter has no ready
    // event) and never blocks the card or the task start.
    const lookupPair = () => {
      if (record.pairLookup) return;
      if ((record.provider && record.decider) || !desktop || typeof desktop.providerInfo !== 'function') return;
      record.pairLookup = Promise.resolve()
        .then(() => desktop.providerInfo())
        .then(pair => {
          const provider = cleanDesktopPair(pair && pair.provider);
          const decider = cleanDesktopPair(pair && pair.decider);
          if (!record.provider && provider) record.provider = provider;
          if (!record.decider && decider) record.decider = decider;
          applyPairToPending();
          return { provider, decider };
        })
        .catch(() => ({ provider: null, decider: null }));
    };
    const confirmHandler = info => new Promise(resolve => {
      if (record.stopRequested || record.finishedAt) {
        resolve({ approved: false, reason: 'the desktop session is not running' });
        return;
      }
      const summary = redactText(desktopOneLine((info && info.summary) || 'a desktop action', 300));
      const id = `dap_${crypto.randomBytes(5).toString('hex')}`;
      // Freefall enforces its own countdown for this question (60 s today) and
      // moves on when it passes. Without a matching deadline the card stayed on
      // the dashboard for the whole session, and a click minutes later was
      // reported to the user as "approved" while Freefall had long refused it.
      const askedMs = Number(info && info.timeoutMs);
      const windowMs = Number.isFinite(askedMs) && askedMs > 0 ? askedMs : null;
      const entry = {
        id,
        summary,
        cmdId: (info && info.cmdId) || null,
        requestedAt: new Date().toISOString(),
        expiresAt: windowMs ? new Date(Date.now() + windowMs).toISOString() : null,
        resolve,
        desktopProvider: record.provider || null,
        desktopDecider: record.decider || null
      };
      if (windowMs) {
        const timer = setTimeout(() => {
          if (record.pending.get(id) !== entry) return;
          record.pending.delete(id);
          noteDesktopDecision(record, entry, false);
          pushDesktopEvent(record, {
            type: 'approval_decision',
            text: `Refused: ${summary} (no answer in time)`,
            approved: false,
            approvalId: id,
            cmdId: entry.cmdId,
            decidedBy: 'timeout',
            reason: 'no answer in time',
            ...desktopDecisionPair(record, entry)
          });
          resolve({ approved: false, reason: 'no answer in time' });
        }, windowMs);
        if (timer.unref) timer.unref();
        entry.timer = timer;
      }
      record.pending.set(id, entry);
      pushDesktopEvent(record, {
        type: 'approval_request',
        text: `Waiting for approval: ${summary}`,
        approvalId: id,
        summary,
        ...(entry.expiresAt ? { expiresAt: entry.expiresAt } : {}),
        ...(entry.desktopProvider ? { desktopProvider: entry.desktopProvider } : {}),
        ...(entry.desktopDecider ? { desktopDecider: entry.desktopDecider } : {})
      });
      lookupPair();
    });
    const onDesktopEvent = event => {
      if (!event || typeof event !== 'object') return;
      if (event.type === 'frame') return;
      if (event.type === 'ready') {
        const provider = cleanDesktopPair(event.provider);
        const decider = cleanDesktopPair(event.decider);
        if (provider) record.provider = provider;
        if (decider) record.decider = decider;
        applyPairToPending({ overwrite: true });
        lookupPair();
      }
      if (event.type === 'approval') {
        const cmdId = event.cmdId || null;
        let matched = null;
        for (const [id, entry] of record.pending) {
          if ((cmdId && entry.cmdId === cmdId) || (!cmdId && record.pending.size === 1)) { matched = [id, entry]; break; }
        }
        const approved = event.approved === true;
        if (matched) {
          const [id, entry] = matched;
          record.pending.delete(id);
          noteDesktopDecision(record, entry, approved);
          pushDesktopEvent(record, {
            type: 'approval_decision',
            text: approved ? `Approved: ${entry.summary}` : `Refused: ${entry.summary}${event.reason ? ` (${event.reason})` : ''}`,
            approved,
            approvalId: id,
            cmdId: entry.cmdId || cmdId,
            decidedBy: desktopSessionDecisionBy(approved, event.reason, event.timedOut),
            reason: event.reason || null,
            ...desktopDecisionPair(record, entry)
          });
          try { entry.resolve({ approved, reason: event.reason || (approved ? 'approved' : 'refused') }); } catch { /* handler went away */ }
          return;
        }
        // A decision made from the dashboard (or by Stop) already pushed its
        // row; the session then emits the matching approval event. Consume
        // that echo instead of showing a second decision row.
        const echo = record.recentDecisions.findIndex(item =>
          (cmdId && item.cmdId === cmdId) ||
          (!cmdId && !item.cmdId && item.approved === approved && Date.now() - item.at < 15000));
        if (echo !== -1) {
          record.recentDecisions.splice(echo, 1);
          return;
        }
        if (cmdId && record.events.some(e => e.type === 'approval_decision' && e.cmdId === cmdId)) return;
        const summary = redactText(desktopOneLine(event.summary || 'a desktop action', 300));
        pushDesktopEvent(record, {
          type: 'approval_decision',
          text: approved ? `Approved: ${summary}` : `Refused: ${summary}${event.reason ? ` (${event.reason})` : ''}`,
          approved,
          cmdId,
          decidedBy: desktopSessionDecisionBy(approved, event.reason, event.timedOut),
          reason: event.reason || null,
          ...desktopDecisionPair(record, null)
        });
        return;
      }
      const text = desktopEventLine(event);
      if (!text) return;
      pushDesktopEvent(record, { type: String(event.type || 'step'), step: String(event.type || 'step'), text });
    };

    const params = { task, mode };
    if (provider) params.provider = provider;
    if (decider) params.decider = decider;
    const context = {
      sessionId: record.id,
      workingDir: process.cwd(),
      env,
      onDesktopEvent,
      confirmHandler
    };
    let running;
    try {
      running = Promise.resolve(desktop.execute('desktop.task', params, context));
    } catch (error) {
      running = Promise.reject(error);
    }
    running.then(result => {
      const value = result && typeof result === 'object' ? result : {};
      let status = 'failed';
      if (record.stopRequested || value.stopped === true || value.status === 'stopped') status = 'stopped';
      else if (value.ok === true) status = 'completed';
      const summary = value.summary || (status === 'stopped' ? 'Desktop task stopped.' : status === 'completed' ? 'Desktop task finished.' : 'Desktop task failed.');
      finish(status, {
        path: value.path,
        summary,
        error: status === 'failed' ? summary : null,
        turns: Number.isFinite(Number(value.turns)) ? Number(value.turns) : null,
        commands: Number.isFinite(Number(value.commands)) ? Number(value.commands) : null,
        frames: Number.isFinite(Number(value.frames)) ? Number(value.frames) : null,
        durationMs: Number.isFinite(Number(value.durationMs)) ? Number(value.durationMs) : null
      });
    }, error => {
      const message = redactText(String(error && error.message || error || 'Desktop task failed')).slice(0, 2000);
      if (record.stopRequested) finish('stopped', { summary: 'Desktop task stopped.', error: null });
      else finish('failed', { summary: message, error: message });
    });

    res.status(201).json({ id: record.id, session: desktopSummary(record) });
  }));

  app.get('/api/desktop/sessions/:id', wrap((req, res) => {
    const record = desktopSessions.get(req.params.id);
    if (!record) throw desktopHttpError(404, 'No such desktop session');
    res.json({
      session: desktopSummary(record),
      events: record.events.slice(),
      approvals: [...record.pending.values()].map(entry => ({
        id: entry.id,
        summary: entry.summary,
        requestedAt: entry.requestedAt,
        ...(entry.desktopProvider ? { desktopProvider: entry.desktopProvider } : {}),
        ...(entry.desktopDecider ? { desktopDecider: entry.desktopDecider } : {})
      }))
    });
  }));

  app.get('/api/desktop/sessions/:id/frame', wrap(async (req, res) => {
    const record = desktopSessions.get(req.params.id);
    if (!record) throw desktopHttpError(404, 'No such desktop session');
    if (!record.finishedAt && record.status === 'running') {
      const now = Date.now();
      if (!record.frame || now - record.frame.at >= DESKTOP_FRAME_CACHE_MS) {
        let frame = null;
        // A v1 desktop session is already pumping frames to the brain through
        // one long-lived bridge. Show that frame instead of starting a new
        // bridge process for every poll; fall back when it is absent or stale.
        if (desktop && typeof desktop.latestFrame === 'function') {
          try {
            const live = desktop.latestFrame(record.id);
            if (live && live.buffer && Number.isFinite(Number(live.at))
              && now - Number(live.at) <= DESKTOP_SESSION_FRAME_MAX_AGE_MS) {
              const buffer = Buffer.isBuffer(live.buffer) ? live.buffer : Buffer.from(live.buffer);
              const mime = String(live.mime || 'image/jpeg').toLowerCase();
              if (buffer.length && buffer.length <= MAX_DESKTOP_FRAME_BYTES && DESKTOP_FRAME_TYPES.includes(mime)) {
                frame = { at: now, buffer, mime };
              }
            }
          } catch { /* fall back to a one-shot capture */ }
        }
        if (!frame) {
          if (!desktop || typeof desktop.execute !== 'function') {
            throw desktopHttpError(503, 'Freefall desktop automation is not available');
          }
          let shot;
          try {
            shot = await desktop.execute('desktop.observe', { base64: true }, { workingDir: process.cwd(), env });
          } catch (error) {
            throw desktopHttpError(503, redactText(String(error && error.message || error || 'Screen capture failed')));
          }
          const match = /^data:([^;,]+);base64,([\s\S]+)$/.exec(String(shot && shot.base64 || ''));
          if (!match) throw desktopHttpError(503, 'Freefall did not return a screen image');
          const mime = match[1].toLowerCase();
          if (!DESKTOP_FRAME_TYPES.includes(mime)) {
            throw desktopHttpError(503, 'Freefall returned an unsupported screen image type');
          }
          const buffer = Buffer.from(match[2].replace(/\s+/g, ''), 'base64');
          if (!buffer.length) throw desktopHttpError(503, 'Freefall returned an empty screen image');
          if (buffer.length > MAX_DESKTOP_FRAME_BYTES) throw desktopHttpError(503, 'The desktop frame is too large to display');
          frame = { at: now, buffer, mime };
        }
        record.frame = frame;
      }
      res.set('Content-Type', record.frame.mime || 'image/jpeg');
      res.set('Content-Length', String(record.frame.buffer.length));
      res.send(record.frame.buffer);
      return;
    }
    throw desktopHttpError(409, 'This desktop session is not running');
  }));

  app.post('/api/desktop/sessions/:id/approvals/:aid', wrap((req, res) => {
    const record = desktopSessions.get(req.params.id);
    if (!record) throw desktopHttpError(404, 'No such desktop session');
    const { approved } = req.body || {};
    if (typeof approved !== 'boolean') throw desktopHttpError(400, 'approved must be true or false');
    const entry = record.pending.get(req.params.aid);
    if (!entry) throw desktopHttpError(400, 'That desktop approval was already decided or timed out');
    record.pending.delete(req.params.aid);
    noteDesktopDecision(record, entry, approved);
    const reason = approved ? 'approved from the dashboard' : 'refused from the dashboard';
    pushDesktopEvent(record, {
      type: 'approval_decision',
      text: approved ? `Approved: ${entry.summary}` : `Refused: ${entry.summary}`,
      approved,
      approvalId: entry.id,
      cmdId: entry.cmdId,
      decidedBy: 'dashboard',
      reason,
      ...desktopDecisionPair(record, entry)
    });
    entry.resolve({ approved, reason });
    res.json({ ok: true, approved });
  }));

  app.post('/api/desktop/sessions/:id/stop', wrap((req, res) => {
    const record = desktopSessions.get(req.params.id);
    if (!record) throw desktopHttpError(404, 'No such desktop session');
    if (!desktopActive(record)) return res.json({ ok: true, stopped: false });
    const stopped = stopDesktopRecord(record, 'stop');
    res.json({ ok: true, stopped });
  }));

  app.post('/api/schedules/:id/:action(enable|disable|run)', wrap((req, res) => {
    const s = findSchedule(req.params.id, env);
    if (!s) return res.status(404).json({ error: 'No such schedule' });
    if (req.params.action === 'run') {
      const runner = scheduler || new Scheduler({ env, spawnWorker });
      return res.json({ taskId: runner.fire(s, 'dashboard') });
    }
    const enabled = req.params.action === 'enable';
    updateSchedule(s.id, x => { x.enabled = enabled; if (enabled) x.enabledAt = new Date().toISOString(); }, env);
    res.json({ ok: true, enabled });
  }));

  // ── chat: the real Claude Code CLI, streamed to the browser ──
  app.get('/api/chat/info', wrap(async (req, res) => res.json(await chat.info())));

  app.get('/api/chat/sessions', wrap((req, res) => {
    res.json({ sessions: chat.list().map(s => ({ ...s, running: chat.isRunning(s.id) })) });
  }));

  app.post('/api/chat/sessions', wrap((req, res) => {
    const { title, workingDir, profile, permissionMode } = req.body || {};
    const session = chat.create({ title, workingDir, profile, permissionMode });
    res.status(201).json({ session, running: false });
  }));

  app.get('/api/chat/sessions/:id', wrap((req, res) => {
    const session = chat.get(req.params.id);
    if (!session) return res.status(404).json({ error: 'No such chat' });
    res.json({ session, running: chat.isRunning(session.id) });
  }));

  app.patch('/api/chat/sessions/:id', wrap((req, res) => {
    const session = chat.update(req.params.id, req.body || {});
    res.json({ session, running: chat.isRunning(session.id) });
  }));

  app.delete('/api/chat/sessions/:id', wrap((req, res) => {
    chat.remove(req.params.id);
    res.json({ ok: true });
  }));

  app.post('/api/chat/sessions/:id/stop', wrap((req, res) => {
    res.json({ ok: true, stopped: chat.stop(req.params.id) });
  }));

  // POST (not EventSource) so the message travels in the body and the answer
  // can stream back. The browser reads the SSE stream with fetch().
  app.post('/api/chat/sessions/:id/messages', async (req, res) => {
    const id = req.params.id;
    const session = chat.get(id);
    if (!session) return res.status(404).json({ error: 'No such chat' });
    const text = req.body && typeof req.body.text === 'string' ? req.body.text : '';
    if (!text.trim()) return res.status(400).json({ error: 'Type a message first' });
    if (chat.isRunning(id)) return res.status(409).json({ error: 'This chat is still answering. Stop it first.' });

    res.set({
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache, no-transform',
      'Connection': 'keep-alive',
      'X-Accel-Buffering': 'no'
    });
    res.flushHeaders();

    let closed = false;
    res.on('close', () => { closed = true; });
    res.on('error', () => { closed = true; });
    const send = (event, data) => {
      if (closed || res.writableEnded) return;
      res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    };
    // A tool can run for minutes with no output. A comment line keeps the
    // connection alive without creating a browser event.
    const heartbeat = setInterval(() => {
      if (closed || res.writableEnded) return;
      res.write(': ping\n\n');
    }, 15000);
    if (heartbeat.unref) heartbeat.unref();

    try {
      const result = await chat.send(id, text, { onEvent: event => send(event.type, event) });
      if (result.stopped) send('stopped', { ok: false, stopped: true });
      else if (result.ok) send('done', { ok: true, usage: result.usage });
      else send('error', { ok: false, error: result.error });
    } catch (error) {
      send('error', { ok: false, error: error.message });
    } finally {
      clearInterval(heartbeat);
      if (!res.writableEnded) res.end();
    }
  });

  app.use((req, res) => res.status(404).json({ error: 'Not found' }));
  return app;
}

async function startCommandCenter({ port = DEFAULT_PORT, open = true, scheduler: runScheduler = true, spawnWorker, env = process.env, log = console.log }) {
  if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error('--port must be 1024-65535');
  const token = centerToken(env);
  const scheduler = runScheduler ? new Scheduler({ env, spawnWorker, log: m => log('[scheduler] ' + m) }) : null;
  const app = createCenterApp({ env, spawnWorker, scheduler, token, port });
  const server = await new Promise((resolve, reject) => {
    const s = app.listen(port, '127.0.0.1', () => resolve(s));
    s.on('error', error => reject(error.code === 'EADDRINUSE' ? new Error(`Port ${port} is in use (is the Command Center already running?). Use --port.`) : error));
  });
  if (scheduler) scheduler.start();
  const url = `http://127.0.0.1:${port}/#token=${token}`;
  log(`🖥  Danavam Command Center: http://127.0.0.1:${port}/`);
  log(`   Open (contains your private access token — do not share): ${url}`);
  if (scheduler) log(`   Scheduler: running ${loadSchedules(env).filter(s => s.enabled).length} enabled schedule(s). Ctrl+C stops both.`);
  if (open) {
    const { spawn } = require('child_process');
    const opener = process.platform === 'win32' ? ['rundll32', ['url.dll,FileProtocolHandler', url]] : process.platform === 'darwin' ? ['open', [url]] : ['xdg-open', [url]];
    try {
      const child = spawn(opener[0], opener[1], { detached: true, stdio: 'ignore', windowsHide: true });
      // No xdg-open on this machine raises an async 'error' event, which an
      // EventEmitter throws when nothing listens. The URL is already printed.
      child.on('error', () => {});
      child.unref();
    } catch { /* print only */ }
  }
  await new Promise(resolve => process.once('SIGINT', resolve));
  if (app.locals.desktop) app.locals.desktop.stopAll();
  if (scheduler) scheduler.stop();
  if (app.locals.chat) app.locals.chat.stopAll();
  await new Promise(resolve => server.close(resolve));
}

module.exports = { createCenterApp, startCommandCenter, centerToken, DEFAULT_PORT, summarize };
