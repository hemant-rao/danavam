/**
 * Scheduled and triggered tasks.
 *
 * Triggers: cron (5 fields, local time zone), interval, file changes in the
 * project (debounced), new git commits on a branch, and webhooks (served by
 * the Command Center, token-protected). Every schedule is created DISABLED;
 * enabling it is an explicit step. Scheduled runs are unattended: actions
 * that need approval are refused unless the schedule queues them for you.
 * A schedule never starts a second run while its previous run is active.
 *
 * Schedules live in ~/.danavam/schedules.json and run while `danavam center`
 * (or `danavam schedule daemon`) is running.
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFile } = require('child_process');
const chalk = require('chalk').default || require('chalk');

const paths = require('./paths');
const store = require('./atomic-store');
const experience = require('./experience');
const { TaskStore, ACTIVE } = require('./task-store');
const { IGNORE_DIRS } = require('./discovery');

// C050: Max catch-up runs per tick to avoid flooding after downtime
const MAX_CATCHUP_PER_TICK = 1;
// C052: Backoff multipliers and caps for failed schedules
const BACKOFF_BASE_MS = 60000; // 1 minute
const BACKOFF_MAX_MS = 3600000; // 1 hour
const MAX_CONSECUTIVE_FAILURES = 10;
// C053: Webhook replay protection window (5 minutes)
const WEBHOOK_REPLAY_WINDOW_MS = 5 * 60 * 1000;

// ─── cron ──────────────────────────────────────────────────────────────

const FIELD_RANGES = [[0, 59], [0, 23], [1, 31], [1, 12], [0, 7]];
const NAMES = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12, sun: 0, mon: 1, tue: 2, wed: 3, thu: 4, fri: 5, sat: 6 };
const MACROS = { '@hourly': '0 * * * *', '@daily': '0 0 * * *', '@midnight': '0 0 * * *', '@weekly': '0 0 * * 0', '@monthly': '0 0 1 * *', '@yearly': '0 0 1 1 *', '@annually': '0 0 1 1 *' };

function parseField(text, [min, max], index) {
  const values = new Set();
  for (const part of text.toLowerCase().split(',')) {
    const [rangeText, stepText] = part.split('/');
    const step = stepText === undefined ? 1 : Number(stepText);
    if (!Number.isInteger(step) || step < 1) throw new Error(`Bad step "${part}"`);
    let lo;
    let hi;
    const value = v => {
      const n = NAMES[v] !== undefined && (index === 3 || index === 4) ? NAMES[v] : Number(v);
      if (!Number.isInteger(n) || n < min || n > max) throw new Error(`"${v}" is out of range ${min}-${max}`);
      return n;
    };
    if (rangeText === '*') { lo = min; hi = max; }
    else if (rangeText.includes('-')) { const [a, b] = rangeText.split('-'); lo = value(a); hi = value(b); if (lo > hi) throw new Error(`Bad range "${rangeText}"`); }
    else { lo = value(rangeText); hi = stepText === undefined ? lo : max; }
    for (let v = lo; v <= hi; v += step) values.add(index === 4 && v === 7 ? 0 : v);
  }
  return values;
}

function parseCron(expression) {
  const text = MACROS[String(expression).trim().toLowerCase()] || String(expression).trim();
  const fields = text.split(/\s+/);
  if (fields.length !== 5) throw new Error('A cron expression has 5 fields: minute hour day-of-month month day-of-week (e.g. "0 9 * * 1-5")');
  const [minute, hour, dom, month, dow] = fields.map((f, i) => parseField(f, FIELD_RANGES[i], i));
  return { minute, hour, dom, month, dow, domAny: fields[2] === '*', dowAny: fields[4] === '*', text };
}

/** Next run strictly after `from`, in the machine's local time zone. */
function nextCronRun(expression, from = new Date()) {
  const c = typeof expression === 'string' ? parseCron(expression) : expression;
  const d = new Date(from.getTime());
  d.setSeconds(0, 0);
  d.setMinutes(d.getMinutes() + 1);
  const limit = from.getTime() + 366 * 24 * 60 * 60 * 1000 * 5;
  while (d.getTime() < limit) {
    if (!c.month.has(d.getMonth() + 1)) { d.setMonth(d.getMonth() + 1, 1); d.setHours(0, 0, 0, 0); continue; }
    const domOk = c.dom.has(d.getDate());
    const dowOk = c.dow.has(d.getDay());
    // Standard cron: when both are restricted, either may match.
    const dayOk = c.domAny && c.dowAny ? true : c.domAny ? dowOk : c.dowAny ? domOk : domOk || dowOk;
    if (!dayOk) { d.setDate(d.getDate() + 1); d.setHours(0, 0, 0, 0); continue; }
    if (!c.hour.has(d.getHours())) { d.setHours(d.getHours() + 1, 0, 0, 0); continue; }
    if (!c.minute.has(d.getMinutes())) { d.setMinutes(d.getMinutes() + 1, 0, 0); continue; }
    return d;
  }
  throw new Error('This cron expression never runs');
}

// ─── schedule store ────────────────────────────────────────────────────

function schedulesFile(env) { return paths.schedulesFile(env); }

function loadSchedules(env) {
  const data = store.readJson(schedulesFile(env), { schedules: [] });
  return Array.isArray(data?.schedules) ? data.schedules : [];
}

function saveSchedules(list, env) {
  store.withLockSync(schedulesFile(env) + '.lock', () => store.writeJsonAtomic(schedulesFile(env), { schema: 1, schedules: list }));
}

function updateSchedule(id, mutator, env) {
  let result = null;
  store.withLockSync(schedulesFile(env) + '.lock', () => {
    const list = loadSchedules(env);
    const s = list.find(x => x.id === id);
    if (!s) return;
    mutator(s);
    result = s;
    store.writeJsonAtomic(schedulesFile(env), { schema: 1, schedules: list });
  });
  return result;
}

function findSchedule(ref, env) {
  const list = loadSchedules(env);
  return list.find(s => s.id === ref) || list.find(s => s.name === ref) || list.find(s => s.id.endsWith(ref)) || null;
}

function describeTrigger(t) {
  switch (t.type) {
    case 'cron': return `cron "${t.cron}" (local time)${t.selfImprove ? ' — self-improvement' : ''}`;
    case 'interval': return `every ${t.everyMinutes} min`;
    case 'watch': return `on file changes${t.paths?.length ? ' in ' + t.paths.join(', ') : ''}`;
    case 'git': return `on new commits to ${t.branch || 'the current branch'}`;
    case 'webhook': return 'on webhook POST /hooks/<id>';
    default: return t.type;
  }
}

/** Desktop modes a schedule may run. `background` needs an app binding Danavam cannot promise. */
const DESKTOP_SCHEDULE_MODES = Object.freeze(['dry-run', 'drive', 'guide']);

function addSchedule({ name, objective, workingDir, trigger, options = {}, enabled = false, kind = 'agent', desktop = null }, env) {
  if (!objective || !String(objective).trim()) throw new Error('A schedule needs an objective');
  if (!['agent', 'desktop'].includes(kind)) throw new Error('A schedule is either an agent task or a desktop task');
  let desktopTask = null;
  if (kind === 'desktop') {
    const asked = desktop && typeof desktop === 'object' ? desktop : {};
    const mode = String(asked.mode || 'dry-run');
    if (!DESKTOP_SCHEDULE_MODES.includes(mode)) {
      throw new Error(`Desktop mode must be ${DESKTOP_SCHEDULE_MODES.join(', ')}`);
    }
    // Nobody is watching a scheduled run. Taking the real mouse and keyboard
    // then is the kind of thing a person must ask for in so many words, so it
    // is never reached by a default or a typo.
    if (mode === 'drive' && asked.allowDrive !== true) {
      throw new Error('A scheduled desktop task may only use mode "drive" when you allow it explicitly (--allow-drive).');
    }
    desktopTask = {
      mode,
      allowDrive: mode === 'drive',
      provider: asked.provider ? String(asked.provider) : null,
      decider: asked.decider ? String(asked.decider) : null,
      timeoutMs: Number(asked.timeoutMs) > 0 ? Math.min(Number(asked.timeoutMs), 600000) : 600000
    };
  }
  const dir = path.resolve(workingDir || process.cwd());
  if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) throw new Error('Not a folder: ' + dir);
  if (trigger.type === 'cron') parseCron(trigger.cron);
  if (trigger.type === 'interval' && !(Number(trigger.everyMinutes) >= 1)) throw new Error('--every needs at least 1 minute');
  const schedule = {
    id: 's_' + crypto.randomBytes(4).toString('hex'),
    name: String(name || objective).slice(0, 80),
    enabled: Boolean(enabled),
    trigger: { ...trigger, ...(trigger.type === 'webhook' ? { secret: crypto.randomBytes(24).toString('hex') } : {}) },
    task: {
      objective: String(objective).trim(),
      workingDir: dir,
      options,
      ...(kind === 'desktop' ? { kind: 'desktop', desktop: desktopTask } : {})
    },
    createdAt: new Date().toISOString(),
    lastRunAt: null,
    lastTaskId: null,
    lastResult: null,
    runs: 0
  };
  const list = loadSchedules(env);
  list.push(schedule);
  saveSchedules(list, env);
  return schedule;
}

const SELF_IMPROVE_NAME = 'self-improve';
const SELF_IMPROVE_OBJECTIVE = 'Improve Danavam from real use (the objective is generated when it runs)';

/** The built-in self-improvement schedule, or null. */
function findSelfImproveSchedule(env) {
  return loadSchedules(env).find(s => s.trigger?.selfImprove) || null;
}

/**
 * Create, update or disable the built-in self-improvement schedule.
 * `enabled: false` only changes an existing schedule; it never creates one.
 */
function ensureSelfImproveSchedule({
  workingDir,
  cron,
  days,
  enabled = true,
  approvalPolicy
} = {}, env) {
  const existing = findSelfImproveSchedule(env);
  if (!existing && enabled === false) return null;
  if (workingDir) {
    const dir = path.resolve(workingDir);
    if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) throw new Error('Not a folder: ' + dir);
  }
  if (existing) {
    updateSchedule(existing.id, s => {
      s.enabled = Boolean(enabled);
      s.trigger = {
        type: 'cron',
        cron: cron || s.trigger?.cron || '0 9 * * 1',
        selfImprove: true,
        days: Number(days ?? s.trigger?.days) || 30
      };
      if (workingDir) s.task.workingDir = path.resolve(workingDir);
      if (approvalPolicy) s.task.options = { ...(s.task.options || {}), approvalPolicy };
      if (enabled && !s.enabledAt) s.enabledAt = new Date().toISOString();
    }, env);
    return findSchedule(existing.id, env);
  }
  const created = addSchedule({
    name: SELF_IMPROVE_NAME,
    objective: SELF_IMPROVE_OBJECTIVE,
    workingDir: workingDir || process.cwd(),
    trigger: { type: 'cron', cron: cron || '0 9 * * 1', selfImprove: true, days: Number(days) || 30 },
    options: { effort: 'medium', approvalPolicy: approvalPolicy || 'queue' },
    enabled
  }, env);
  if (enabled) updateSchedule(created.id, s => { s.enabledAt = new Date().toISOString(); }, env);
  return findSchedule(created.id, env);
}

// ─── runner ────────────────────────────────────────────────────────────

function gitHead(dir, branch) {
  return new Promise(resolve => {
    execFile('git', ['rev-parse', branch || 'HEAD'], { cwd: dir, timeout: 10000, windowsHide: true }, (error, stdout) => resolve(error ? null : String(stdout).trim()));
  });
}

class Scheduler {
  constructor({ env = process.env, spawnWorker, tickMs = 15000, log = () => {}, store = null, logger = null }) {
    this.env = env;
    this.spawnWorker = spawnWorker;
    this.tickMs = tickMs;
    this.log = log;
    this.timer = null;
    this.watchers = new Map();
    this.gitHeads = new Map();
    this.pendingWatch = new Map();
    this.store = store || new TaskStore({ root: paths.tasksDir(env) });
    // Automatic approvals must be auditable, so a desktop schedule writes to
    // Danavam's log, not only to the schedule file.
    this.logger = logger || (() => { try { return require('./logger').getLogger(); } catch { return null; } })();
    // Desktop schedules run here instead of in a task worker, so the scheduler
    // keeps their promises to stop a second fire from overlapping.
    this.desktopRuns = new Map();
  }

  start() {
    if (this.timer) return;
    this.timer = setInterval(() => this.tick().catch(e => this.log('scheduler: ' + e.message)), this.tickMs);
    if (this.timer.unref) this.timer.unref();
    this.tick().catch(() => {});
  }

  stop() {
    clearInterval(this.timer);
    this.timer = null;
    for (const w of this.watchers.values()) try { w.watcher.close(); } catch { /* closed */ }
    this.watchers.clear();
    for (const t of this.pendingWatch.values()) clearTimeout(t);
  }

  _isRunning(schedule) {
    if (!schedule.lastTaskId) return false;
    const handle = this.store.open(schedule.lastTaskId);
    if (!handle) return false;
    try {
      const t = handle.read();
      return t.state === 'QUEUED' || (ACTIVE.has(t.state) && Boolean(handle.liveOwner()));
    } catch { return false; }
  }

  /** Start a task for a schedule now. Returns the task id, or null if skipped. */
  fire(schedule, reason) {
    // A desktop schedule has no pipeline task and so no task id. `fireDesktop`
    // answers with the promise for the run (tests and `schedule run` await it);
    // `fire` must keep answering with a string handle or null, because the
    // webhook route, the dashboard and the CLI put this value in JSON or print
    // it — a promise there serialises to {} and `.slice` on it throws.
    if (schedule.task && schedule.task.kind === 'desktop') {
      return this.fireDesktop(schedule, reason) ? `desktop:${schedule.id}` : null;
    }
    const selfImprove = Boolean(schedule.trigger?.selfImprove);
    if (this._isRunning(schedule)) {
      this.log(`schedule ${schedule.name}: previous run ${schedule.lastTaskId} still active — skipped`);
      updateSchedule(schedule.id, s => {
        s.lastSkippedAt = new Date().toISOString();
        if (selfImprove) s.lastAttemptAt = s.lastSkippedAt;
      }, this.env);
      return null;
    }

    let objective = schedule.task.objective;
    let title = `[${schedule.name}] ${schedule.task.objective}`;
    if (selfImprove) {
      if (!experience.enabled(this.env)) {
        const at = new Date().toISOString();
        updateSchedule(schedule.id, s => { s.lastAttemptAt = at; s.lastSkippedAt = at; s.lastResult = 'experience journal is off'; }, this.env);
        this.log(`schedule ${schedule.name}: experience journal is off — skipped`);
        return null;
      }
      // Build the objective at fire time, from what actually happened since
      // the last run. There is no point starting a task when nothing stands
      // out yet.
      const report = experience.summary({ days: Number(schedule.trigger.days) || 30, env: this.env });
      const generated = experience.improvementObjective(report, { workingDir: schedule.task.workingDir });
      if (!generated) {
        const at = new Date().toISOString();
        updateSchedule(schedule.id, s => { s.lastAttemptAt = at; s.lastSkippedAt = at; s.lastResult = 'no suggestion yet'; }, this.env);
        this.log(`schedule ${schedule.name}: no improvement suggestion yet — skipped`);
        return null;
      }
      objective = generated;
      const top = report.suggestions.find(item => item.priority !== 'low') || report.suggestions[0];
      title = `[self-improve] ${top.text}`.slice(0, 120);
    }

    const opts = schedule.task.options || {};
    const handle = this.store.create({
      objective,
      title,
      workingDir: schedule.task.workingDir,
      source: 'schedule',
      options: {
        effort: 'medium', models: {}, allow: [], budgets: {}, ...opts,
        approvalPolicy: ['queue', 'auto'].includes(opts.approvalPolicy) ? opts.approvalPolicy : 'deny',
        scheduleId: schedule.id,
        trigger: reason
      }
    });
    this.spawnWorker(handle, { expectState: 'QUEUED' });
    updateSchedule(schedule.id, s => {
      const at = new Date().toISOString();
      s.lastRunAt = at;
      s.lastAttemptAt = at;
      s.lastTaskId = handle.id;
      s.runs = (s.runs || 0) + 1;
      s.lastTrigger = reason;
      s.lastResult = 'started';
      // C052: Reset failure count on successful start
      s.failureCount = 0;
      s.nextRetryAt = null;
    }, this.env);
    this.log(`schedule ${schedule.name}: started task ${handle.id} (${reason})`);
    return handle.id;
  }

  /**
   * A scheduled desktop task. It does not go through the task pipeline: there
   * is no repository work to plan, test or review, only a goal for Freefall's
   * desktop agent. Nobody is watching, so Freefall's mid-task safety
   * questions are refused unless the schedule was created with auto-approve,
   * and every automatic approval is audited.
   */
  fireDesktop(schedule, reason) {
    // A desktop schedule has no pipeline task, so `_isRunning` cannot see it.
    // Two agents fighting over one mouse is worse than a skipped run.
    if (this.desktopRuns && this.desktopRuns.has(schedule.id)) {
      const at = new Date().toISOString();
      updateSchedule(schedule.id, s => { s.lastSkippedAt = at; }, this.env);
      this.log(`schedule ${schedule.name}: a desktop task is still running - skipped`);
      return null;
    }
    const desktop = schedule.task.desktop || { mode: 'dry-run' };
    const opts = schedule.task.options || {};
    const autoApprove = opts.approvalPolicy === 'auto';
    let adapter = null;
    try { adapter = require('./desktop'); } catch { adapter = null; }
    if (!adapter || !adapter.isAvailable || !adapter.isAvailable(this.env)) {
      const at = new Date().toISOString();
      updateSchedule(schedule.id, s => {
        s.lastAttemptAt = at;
        s.lastSkippedAt = at;
        s.lastResult = 'Freefall desktop automation is not available';
      }, this.env);
      this.log(`schedule ${schedule.name}: desktop automation is not available - skipped`);
      return null;
    }
    const startedAt = new Date().toISOString();
    updateSchedule(schedule.id, s => {
      s.lastRunAt = startedAt;
      s.lastAttemptAt = startedAt;
      s.runs = (s.runs || 0) + 1;
      s.lastTrigger = reason;
      s.lastResult = 'started';
      s.failureCount = 0;
      s.nextRetryAt = null;
    }, this.env);
    this.log(`schedule ${schedule.name}: started desktop task in ${desktop.mode} mode (${reason})`);

    const confirmHandler = async info => {
      const summary = String(info && info.summary || 'a desktop action');
      if (!autoApprove) {
        this.log(`schedule ${schedule.name}: refused a desktop confirmation (nobody is watching): ${summary}`);
        return { approved: false, reason: 'A scheduled desktop run is unattended, so Freefall\'s safety questions are refused.' };
      }
      try {
        this.logger?.info?.('Desktop confirmation auto-approved for a schedule', {
          logger: 'scheduler', scheduleId: schedule.id, summary: summary.slice(0, 300),
          approved: true, decidedBy: 'auto-approve'
        });
      } catch { /* logging is best effort */ }
      return { approved: true, reason: 'Approved by this schedule\'s auto-approve setting.', decidedBy: 'auto-approve' };
    };

    const run = adapter.execute('desktop.task', {
      task: schedule.task.objective,
      mode: desktop.mode,
      provider: desktop.provider || undefined,
      decider: desktop.decider || undefined,
      timeoutMs: desktop.timeoutMs
    }, {
      sessionId: `schedule:${schedule.id}`,
      workingDir: schedule.task.workingDir,
      confirmHandler
    }).then(result => {
      updateSchedule(schedule.id, s => {
        s.lastResult = result.ok ? 'succeeded' : `failed: ${String(result.summary || result.status).slice(0, 200)}`;
        s.lastFinishedAt = new Date().toISOString();
      }, this.env);
      this.log(`schedule ${schedule.name}: desktop task ${result.status} (${result.turns || 0} turn(s))`);
      return result;
    }).catch(error => {
      updateSchedule(schedule.id, s => {
        s.lastResult = `failed: ${String(error.message).slice(0, 200)}`;
        s.lastFinishedAt = new Date().toISOString();
        s.failureCount = (s.failureCount || 0) + 1;
      }, this.env);
      this.log(`schedule ${schedule.name}: desktop task failed: ${error.message}`);
      return null;
    });
    this.desktopRuns.set(schedule.id, run);
    run.finally(() => { this.desktopRuns.delete(schedule.id); });
    return run;
  }

  /** Called when a scheduled task finishes (success or failure). */
  async onTaskDone(scheduleId, taskId, success) {
    const s = findSchedule(scheduleId, this.env);
    if (!s) return;
    
    if (success) {
      // Success - reset failure count
      updateSchedule(scheduleId, x => {
        x.failureCount = 0;
        x.nextRetryAt = null;
        x.lastResult = 'succeeded';
      }, this.env);
    } else {
      // C052: Failure - increment count and schedule backoff
      const failureCount = (s.failureCount || 0) + 1;
      const backoffMs = Math.min(BACKOFF_BASE_MS * Math.pow(2, failureCount - 1), BACKOFF_MAX_MS);
      const nextRetryAt = new Date(Date.now() + backoffMs).toISOString();
      
      updateSchedule(scheduleId, x => {
        x.failureCount = failureCount;
        x.nextRetryAt = nextRetryAt;
        x.lastResult = `failed (attempt ${failureCount}/${MAX_CONSECUTIVE_FAILURES}, retry ${new Date(nextRetryAt).toLocaleTimeString()})`;
      }, this.env);
      
      if (failureCount >= MAX_CONSECUTIVE_FAILURES) {
        // Disable schedule after too many consecutive failures
        updateSchedule(scheduleId, x => {
          x.enabled = false;
          x.lastResult = `disabled after ${MAX_CONSECUTIVE_FAILURES} consecutive failures`;
        }, this.env);
        this.log(`schedule ${s.name}: DISABLED after ${MAX_CONSECUTIVE_FAILURES} consecutive failures`);
      } else {
        this.log(`schedule ${s.name}: failed (${failureCount}/${MAX_CONSECUTIVE_FAILURES}), backing off until ${new Date(nextRetryAt).toLocaleTimeString()}`);
      }
    }
  }

  _syncWatchers(list) {
    const wanted = new Set(list.filter(s => s.enabled && s.trigger.type === 'watch').map(s => s.id));
    for (const [id, w] of this.watchers) if (!wanted.has(id)) { try { w.watcher.close(); } catch { /* closed */ } this.watchers.delete(id); }
    for (const s of list) {
      if (!wanted.has(s.id) || this.watchers.has(s.id)) continue;
      try {
        const debounce = Math.max(2000, Number(s.trigger.debounceMs) || 10000);
        const watcher = fs.watch(s.task.workingDir, { recursive: true }, (_type, file) => {
          const rel = String(file || '').replace(/\\/g, '/');
          if (!rel || rel.split('/').some(part => IGNORE_DIRS.has(part))) return;
          if (s.trigger.paths?.length && !s.trigger.paths.some(p => rel.startsWith(p.replace(/\\/g, '/').replace(/^\.\//, '')))) return;
          // Changes made by the schedule's own task must not re-trigger it.
          if (this._isRunning(findSchedule(s.id, this.env) || s)) return;
          clearTimeout(this.pendingWatch.get(s.id));
          this.pendingWatch.set(s.id, setTimeout(() => {
            this.pendingWatch.delete(s.id);
            const fresh = findSchedule(s.id, this.env);
            if (fresh?.enabled) this.fire(fresh, `file change: ${rel}`);
          }, debounce));
        });
        watcher.on('error', () => {});
        this.watchers.set(s.id, { watcher });
      } catch (error) {
        this.log(`schedule ${s.name}: cannot watch ${s.task.workingDir}: ${error.message}`);
      }
    }
  }

  async tick(now = new Date()) {
    const list = loadSchedules(this.env);
    this._syncWatchers(list);
    
    // C050-C052: Check for completed scheduled tasks and handle backoff
    for (const s of list) {
      if (s.lastTaskId && !this._isRunning(s)) {
        // Task has completed - call onTaskDone
        try {
          const handle = this.store.open(s.lastTaskId);
          if (handle) {
            const task = handle.read();
            const success = task.state === 'COMPLETED';
            // Only call onTaskDone if we haven't already processed this completion
            if (!s.lastResult?.includes('succeeded') && !s.lastResult?.includes('failed') && !s.lastResult?.includes('disabled')) {
              await this.onTaskDone(s.id, s.lastTaskId, success);
            }
          }
        } catch { /* task may be gone */ }
      }
    }
    
    // C050: Track catch-up runs this tick
    let catchupCount = 0;
    
    for (const s of list) {
      if (!s.enabled) continue;
      const t = s.trigger;
      
      // C052: Check if schedule is in backoff due to failures
      if (s.failureCount && s.nextRetryAt) {
        const nextRetry = new Date(s.nextRetryAt);
        if (now < nextRetry) {
          this.log(`schedule ${s.name}: backing off (failure ${s.failureCount}/${MAX_CONSECUTIVE_FAILURES}) until ${nextRetry.toLocaleTimeString()}`);
          continue;
        }
        // Backoff expired, reset failure count on successful run
      }
      
      if (t.type === 'cron' || t.type === 'interval') {
        // A self-improvement run that finds nothing new advances its check
        // time, so it waits for the next cron slot instead of retrying every
        // tick. Other schedules keep the original behaviour.
        const last = t.selfImprove
          ? (s.lastAttemptAt || s.lastRunAt)
          : s.lastRunAt;
        const base = last ? new Date(last) : new Date(s.enabledAt || s.createdAt);
        const due = t.type === 'cron' ? nextCronRun(t.cron, base) : new Date(base.getTime() + t.everyMinutes * 60000);
        
        if (now >= due) {
          // C050: Catch-up logic - only fire once per tick for missed runs
          // For cron, if we've missed multiple runs, only fire one and advance base
          if (now > due && t.type === 'cron' && !t.selfImprove) {
            if (catchupCount >= MAX_CATCHUP_PER_TICK) {
              this.log(`schedule ${s.name}: catch-up capped at ${MAX_CATCHUP_PER_TICK} per tick (next due ${due.toLocaleTimeString()})`);
              continue;
            }
            catchupCount++;
            this.log(`schedule ${s.name}: catch-up run (missed ${Math.floor((now - due) / 60000)} min ago)`);
          }
          this.fire(s, t.type === 'cron' ? `cron ${t.cron}` : `every ${t.everyMinutes} min`);
        }
      } else if (t.type === 'git') {
        const head = await gitHead(s.task.workingDir, t.branch);
        if (!head) continue;
        const previous = this.gitHeads.get(s.id) ?? s.lastGitHead ?? null;
        this.gitHeads.set(s.id, head);
        if (previous === null) { updateSchedule(s.id, x => { x.lastGitHead = head; }, this.env); continue; }
        if (head !== previous) {
          updateSchedule(s.id, x => { x.lastGitHead = head; }, this.env);
          this.fire(s, `new commit ${head.slice(0, 8)} on ${t.branch || 'HEAD'}`);
        }
      }
    }
  }

  /** Webhook entry (Command Center). Returns { status, body }. */
  webhook(id, token, timestamp) {
    const s = findSchedule(id, this.env);
    if (!s || s.trigger.type !== 'webhook') return { status: 404, body: { error: 'unknown hook' } };
    const a = Buffer.from(String(token || ''));
    const b = Buffer.from(String(s.trigger.secret || ''));
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return { status: 401, body: { error: 'bad token' } };
    
    // C053: Replay protection - check timestamp is within window
    if (timestamp) {
      const now = Date.now();
      const ts = Number(timestamp);
      if (!Number.isFinite(ts) || ts < now - WEBHOOK_REPLAY_WINDOW_MS || ts > now + 60000) {
        this.log(`schedule ${s.name}: webhook rejected - timestamp out of window (${timestamp})`);
        return { status: 401, body: { error: 'timestamp out of replay window' } };
      }
      
      // Check if we've seen this timestamp recently (idempotency key)
      const recentCalls = s.recentWebhookCalls || [];
      const isDuplicate = recentCalls.some(ts => Math.abs(ts - ts) < 1000); // 1 second window
      if (isDuplicate) {
        this.log(`schedule ${s.name}: webhook rejected - duplicate timestamp (${timestamp})`);
        return { status: 409, body: { error: 'duplicate request' } };
      }
      
      // Store this call's timestamp
      const updatedCalls = [...recentCalls, ts].filter(t => t > now - WEBHOOK_REPLAY_WINDOW_MS).slice(-100);
      updateSchedule(id, x => { x.recentWebhookCalls = updatedCalls; }, this.env);
    }
    
    if (!s.enabled) return { status: 409, body: { error: 'schedule is disabled' } };
    const taskId = this.fire(s, 'webhook');
    return taskId ? { status: 202, body: { taskId } } : { status: 409, body: { error: 'previous run still active' } };
  }
}

// ─── CLI ───────────────────────────────────────────────────────────────

function registerScheduleCommands(program, { spawnWorker, CliError, examples, getStore }) {
  const fail = message => { throw new (CliError || Error)(message); };
  const cmd = program.command('schedule')
    .description('⏰ Run tasks on a schedule or trigger (cron, interval, file changes, git commits, webhooks)')
    .addHelpText('after', examples([
      'danavam schedule add --name nightly-tests --cron "0 2 * * *" --objective "run the tests and fix failures" -d ./app',
      'danavam schedule add --name on-commit --git main --objective "review the latest commit" -d ./app',
      'danavam schedule add --name morning-desk --cron "0 9 * * *" --desktop --objective "open the daily report" --desktop-mode dry-run',
      'danavam schedule enable nightly-tests',
      'danavam schedule list',
      'danavam schedule run nightly-tests          # start it once now',
      'danavam center                              # schedules run while the Command Center runs'
    ]) + `
Schedules are created disabled. Scheduled runs are unattended: anything that
needs approval is refused (queue it with --queue-approvals, or approve it
automatically with --auto-approve).
Times use this computer's time zone (${Intl.DateTimeFormat().resolvedOptions().timeZone}).
`);

  cmd.command('add')
    .description('Create a schedule (disabled until you enable it)')
    .requiredOption('--objective <text>', 'What the task should do')
    .option('--name <name>', 'Short name')
    .option('-d, --dir <path>', 'Project folder', process.cwd())
    .option('--cron <expr>', 'Cron expression (5 fields, local time) or @daily/@hourly')
    .option('--every <minutes>', 'Interval in minutes')
    .option('--watch [paths...]', 'Run when files change (optionally only these sub-folders)')
    .option('--git [branch]', 'Run on new commits (default: current branch)')
    .option('--webhook', 'Run on POST /hooks/<id> to the Command Center (token printed once)')
    .option('--effort <level>', 'low | medium | high', 'medium')
    .option('--desktop', 'Run the objective as a desktop task (Freefall) instead of a code task')
    .option('--desktop-mode <mode>', 'For --desktop: dry-run (plan only, default), drive (real mouse and keyboard) or guide')
    .option('--allow-drive', 'For --desktop --desktop-mode drive: yes, really take the mouse and keyboard unattended')
    .option('--desktop-provider <spec>', 'For --desktop: Freefall provider spec')
    .option('--queue-approvals', 'Queue approval requests for you instead of refusing them')
    .option('--auto-approve', 'Approve risky actions automatically (each one is recorded)')
    .option('--enable', 'Enable it right away')
    .option('--dry-run', 'Show what would be created without saving')
    .action(opts => {
      const triggers = [opts.cron && { type: 'cron', cron: opts.cron }, opts.every && { type: 'interval', everyMinutes: Number(opts.every) }, opts.watch && { type: 'watch', paths: Array.isArray(opts.watch) ? opts.watch : [] }, opts.git && { type: 'git', branch: typeof opts.git === 'string' ? opts.git : null }, opts.webhook && { type: 'webhook' }].filter(Boolean);
      if (triggers.length !== 1) fail('Give exactly one trigger: --cron, --every, --watch, --git or --webhook');
      if (opts.queueApprovals && opts.autoApprove) fail('--queue-approvals and --auto-approve do different things; pick one');
      if (!opts.desktop && (opts.desktopMode || opts.allowDrive || opts.desktopProvider)) {
        fail('--desktop-mode, --allow-drive and --desktop-provider only apply with --desktop');
      }
      const desktopMode = opts.desktop ? String(opts.desktopMode || 'dry-run') : null;
      if (opts.desktop && !DESKTOP_SCHEDULE_MODES.includes(desktopMode)) {
        fail(`--desktop-mode must be ${DESKTOP_SCHEDULE_MODES.join(', ')} (background needs an app binding Danavam cannot promise yet)`);
      }
      if (opts.desktop && desktopMode === 'drive' && !opts.allowDrive) {
        fail('A scheduled desktop task runs with nobody watching. To let it take the real mouse and keyboard, add --allow-drive.');
      }
      if (opts.dryRun) {
        const triggerDesc = describeTrigger(triggers[0]);
        console.log(chalk.cyan('✓ Dry-run: would create schedule') + (opts.name ? ' ' + chalk.bold(opts.name) : ''));
        console.log(chalk.gray(`  Objective: ${opts.objective}`));
        console.log(chalk.gray(`  Directory: ${opts.dir}`));
        console.log(chalk.gray(`  Trigger: ${triggerDesc}`));
        console.log(chalk.gray(`  Effort: ${opts.effort}`));
        if (opts.desktop) console.log(chalk.gray(`  Desktop task: mode ${desktopMode}${opts.desktopProvider ? ', provider ' + opts.desktopProvider : ''}`));
        console.log(chalk.gray(`  Approval policy: ${opts.autoApprove ? 'auto' : opts.queueApprovals ? 'queue' : 'deny'}`));
        console.log(chalk.gray(`  Enabled: ${opts.enable ? 'yes' : 'no'}`));
        if (triggers[0].type === 'cron') console.log(chalk.gray(`  Next run: ${nextCronRun(triggers[0].cron).toLocaleString()}`));
        if (triggers[0].type === 'webhook') console.log(chalk.yellow(`  Webhook secret would be generated (shown once)`));
        return;
      }
      let s;
      try {
        s = addSchedule({
          name: opts.name,
          objective: opts.objective,
          workingDir: opts.dir,
          trigger: triggers[0],
          enabled: Boolean(opts.enable),
          options: { effort: opts.effort, approvalPolicy: opts.autoApprove ? 'auto' : opts.queueApprovals ? 'queue' : 'deny' },
          ...(opts.desktop
            ? {
              kind: 'desktop',
              desktop: {
                mode: desktopMode,
                allowDrive: Boolean(opts.allowDrive),
                provider: opts.desktopProvider || null
              }
            }
            : {})
        });
      } catch (error) { fail(error.message); }
      if (s.enabled) updateSchedule(s.id, x => { x.enabledAt = new Date().toISOString(); });
      console.log(chalk.green('✔ Schedule created: ') + chalk.bold(s.name) + chalk.gray(` (${s.id}) — ${describeTrigger(s.trigger)} — ${s.enabled ? 'ENABLED' : 'disabled; enable with: danavam schedule enable ' + s.id}`));
      if (opts.autoApprove) console.log(chalk.yellow('  Auto-approve is on: scheduled runs will not ask before risky actions.'));
      if (opts.desktop) {
        console.log(chalk.gray(`  Desktop task in ${desktopMode} mode.`));
        if (desktopMode === 'drive') {
          console.log(chalk.yellow('  This schedule will use the real mouse and keyboard with nobody watching. Keep the screen free when it runs.'));
        }
        if (!opts.autoApprove) {
          console.log(chalk.gray('  Freefall\'s safety questions are refused in an unattended run; add --auto-approve to answer them automatically.'));
        }
      }
      if (s.trigger.type === 'cron') console.log(chalk.gray('  next run: ' + nextCronRun(s.trigger.cron).toLocaleString()));
      if (s.trigger.type === 'webhook') console.log(chalk.yellow(`  Webhook: POST http://127.0.0.1:<center-port>/hooks/${s.id} with header X-Danavam-Token: ${s.trigger.secret}\n  (shown once; keep it secret)`));
    });

  cmd.command('list').description('List schedules').option('--json', 'JSON output')
    .action(opts => {
      const list = loadSchedules();
      if (opts.json) return console.log(JSON.stringify(list.map(s => ({ ...s, trigger: { ...s.trigger, secret: s.trigger.secret ? '[hidden]' : undefined } })), null, 2));
      if (!list.length) return console.log(chalk.gray('No schedules. Create one with: danavam schedule add --help'));
      for (const s of list) {
        let next = '';
        if (s.enabled && s.trigger.type === 'cron') { try { next = ' · next ' + nextCronRun(s.trigger.cron, new Date(s.lastRunAt || Date.now())).toLocaleString(); } catch { /* invalid */ } }
        console.log(`${s.enabled ? chalk.green('● on ') : chalk.gray('○ off')} ${chalk.bold(s.name)} ${chalk.gray(s.id)}  ${describeTrigger(s.trigger)}${next}`);
        console.log(chalk.gray(`      ${s.task.objective.slice(0, 90)}  (${s.task.workingDir})${s.lastRunAt ? `  last run ${new Date(s.lastRunAt).toLocaleString()} → ${s.lastTaskId}` : ''}`));
      }
    });

  for (const [name, value] of [['enable', true], ['disable', false]]) {
    cmd.command(name).description(`${value ? 'Enable' : 'Disable'} a schedule`).argument('<id>', 'Schedule id or name')
      .action(ref => {
        const s = findSchedule(ref);
        if (!s) fail('No schedule ' + ref);
        updateSchedule(s.id, x => { x.enabled = value; if (value) x.enabledAt = new Date().toISOString(); });
        console.log((value ? chalk.green('● Enabled ') : chalk.gray('○ Disabled ')) + s.name + (value ? chalk.gray(' — it runs while `danavam center` or `danavam schedule daemon` is running') : ''));
      });
  }

  cmd.command('remove').description('Remove a schedule (asks twice)').argument('<id>', 'Schedule id or name').option('-y, --yes', 'Skip the confirmations')
    .action(async (ref, opts) => {
      const s = findSchedule(ref);
      if (!s) fail('No schedule ' + ref);
      if (!opts.yes) {
        const { terminalPrompt } = require('./task-cli');
        if (!process.stdin.isTTY) fail('Removing a schedule needs confirmation; run it in a terminal or pass --yes');
        const ok = await terminalPrompt({ risk: 'high', label: 'Delete a schedule', summary: `schedule "${s.name}" (${s.id}) — its past tasks are kept`, cwd: null, agent: null });
        if (!ok) return console.log(chalk.gray('Kept.'));
      }
      saveSchedules(loadSchedules().filter(x => x.id !== s.id));
      console.log(chalk.green('✔ Removed ') + s.name);
    });

  cmd.command('run').description('Start a schedule\'s task once, now').argument('<id>', 'Schedule id or name')
    .action(async ref => {
      const s = findSchedule(ref);
      if (!s) fail('No schedule ' + ref);
      const runner = new Scheduler({ spawnWorker, log: m => console.log(chalk.gray(m)) });
      // A desktop schedule runs here, in this process, instead of in a task
      // worker: wait for it, or the command would exit and kill the run.
      if (s.task && s.task.kind === 'desktop') {
        const run = runner.fireDesktop(s, 'manual');
        if (!run) return;
        console.log(chalk.green('▶ Started desktop task ') + s.name + chalk.gray(` (${s.task.desktop?.mode || 'dry-run'} mode)`));
        const result = await run;
        if (result) {
          console.log((result.ok ? chalk.green('✔ ') : chalk.yellow('• ')) + (result.status || (result.ok ? 'done' : 'failed')) +
            (result.summary ? chalk.gray(' — ' + String(result.summary).slice(0, 200)) : ''));
        }
        if (result && !result.ok) process.exitCode = 1;
        return;
      }
      const id = runner.fire(s, 'manual');
      if (id) console.log(chalk.green('▶ Started ') + id + chalk.gray(` — follow: danavam task logs ${id.slice(-6)} -f`));
    });

  cmd.command('daemon').description('Run enabled schedules in this terminal (without the dashboard)')
    .action(async () => {
      const scheduler = new Scheduler({ spawnWorker, log: m => console.log(chalk.gray(new Date().toLocaleTimeString() + ' ') + m) });
      scheduler.start();
      console.log(chalk.cyan('⏰ Scheduler running. ') + chalk.gray(`${loadSchedules().filter(s => s.enabled).length} enabled schedule(s). Ctrl+C to stop.`));
      await new Promise(resolve => process.once('SIGINT', () => { scheduler.stop(); resolve(); }));
    });
  return getStore;
}

module.exports = { parseCron, nextCronRun, Scheduler, addSchedule, loadSchedules, saveSchedules, updateSchedule, findSchedule, describeTrigger, ensureSelfImproveSchedule, findSelfImproveSchedule, registerScheduleCommands, DESKTOP_SCHEDULE_MODES };
