/**
 * Background team debates.
 *
 * A run lives in ~/.danavam/team-runs/<id>/ so it survives the terminal that
 * started it:
 *
 *   run.json     small state file (status, pid, round, per-agent summaries)
 *   events.jsonl append-only progress log for `danavam team logs -f`
 *   worker.log   stdout/stderr of the detached worker (debugging only)
 *
 * The full answers are written to the normal team transcript in
 * ~/.danavam/sessions/ when the run finishes. run.json keeps only sizes and
 * errors, so reading the status of a long debate never loads megabytes.
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawn, spawnSync } = require('child_process');

const paths = require('./paths');
const store = require('./atomic-store');
const { MAX_TEAM_ROUNDS } = require('./teams');
const TERMINAL = new Set(['done', 'failed', 'stopped']);
const SAFE_ID = /^team-[a-z0-9][a-z0-9_-]{0,79}$/;
const CLI_PATH = path.join(__dirname, '..', 'bin', 'cli.js');

function runsDir(env = process.env) {
  return path.join(paths.danavamHome(env), 'team-runs');
}

function slug(value) {
  return String(value || 'team').toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 24) || 'team';
}

function newRunId(team) {
  return 'team-' + slug(team) + '-' + Date.now().toString(36) + '-' + crypto.randomBytes(2).toString('hex');
}

function runDir(id, env = process.env) {
  if (typeof id !== 'string' || !SAFE_ID.test(id) || id.includes('..')) {
    throw new Error('Invalid team run id: ' + id);
  }
  return path.join(runsDir(env), id);
}

/** Full id, or a unique suffix/prefix such as the random tail. */
function resolve(id, env = process.env) {
  if (typeof id !== 'string' || !id.trim()) return null;
  const ref = id.trim();
  try {
    const exact = runDir(ref, env);
    if (fs.existsSync(path.join(exact, 'run.json'))) return ref;
  } catch { /* not a full id */ }
  let names = [];
  try { names = fs.readdirSync(runsDir(env)); } catch { return null; }
  const matches = names.filter(name => name.startsWith(ref) || name.endsWith(ref));
  return matches.length === 1 ? matches[0] : null;
}

function readRun(id, env = process.env, { reconcile = true } = {}) {
  const full = resolve(id, env);
  if (!full) return null;
  const file = path.join(runDir(full, env), 'run.json');
  const run = store.readJson(file, null);
  if (!run) return null;
  if (reconcile && (run.status === 'queued' || run.status === 'running')) {
    const waitingTooLong = run.status === 'queued' && !run.pid && Date.parse(run.createdAt) < Date.now() - 60000;
    const workerGone = run.pid && !store.isAlive(run.pid);
    if (waitingTooLong || workerGone) {
      const failed = {
        ...run,
        status: 'failed',
        finishedAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        currentAgent: null,
        error: workerGone ? 'The background worker stopped before finishing.' : 'The background worker never started.'
      };
      try { store.writeJsonAtomic(file, failed); } catch { /* status is best effort */ }
      return failed;
    }
  }
  return run;
}

function writeRun(id, run, env = process.env) {
  const full = resolve(id, env);
  if (!full) throw new Error('No team run "' + id + '"');
  const next = { ...run, id: full, updatedAt: new Date().toISOString() };
  store.writeJsonAtomic(path.join(runDir(full, env), 'run.json'), next);
  return next;
}

function updateRun(id, patch, env = process.env) {
  const run = readRun(id, env, { reconcile: false });
  if (!run) throw new Error('No team run "' + id + '"');
  return writeRun(id, { ...run, ...patch }, env);
}

function eventsFile(id, env = process.env) {
  const full = resolve(id, env);
  if (!full) return null;
  return path.join(runDir(full, env), 'events.jsonl');
}

function appendEvent(id, type, data = {}, env = process.env) {
  const file = eventsFile(id, env);
  if (!file) return null;
  const last = store.readJsonl(file, { limit: 1 })[0];
  const record = {
    seq: last && Number.isInteger(last.seq) ? last.seq + 1 : 1,
    ts: new Date().toISOString(),
    type,
    ...data
  };
  store.appendJsonl(file, record);
  return record;
}

function readEvents(id, { after = null, limit = Infinity } = {}, env = process.env) {
  const file = eventsFile(id, env);
  if (!file) return [];
  return store.readJsonl(file, { after, limit });
}

function createRun({ team, task, rounds = 1, provider = null, model = null }, env = process.env) {
  if (!team) throw new Error('A team name is required');
  if (!task || !String(task).trim()) throw new Error('A task is required');
  const count = Number(rounds);
  if (!Number.isInteger(count) || count < 1 || count > MAX_TEAM_ROUNDS) {
    throw new Error('rounds must be a whole number from 1 to ' + MAX_TEAM_ROUNDS);
  }
  const id = newRunId(team);
  const dir = runDir(id, env);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const now = new Date().toISOString();
  const run = {
    schema: 1,
    id,
    team,
    task: String(task).trim().slice(0, 20000),
    rounds: count,
    provider: provider || null,
    model: model || null,
    status: 'queued',
    pid: null,
    createdAt: now,
    updatedAt: now,
    startedAt: null,
    finishedAt: null,
    currentRound: 0,
    currentAgent: null,
    transcript: null,
    error: null,
    results: []
  };
  store.writeJsonAtomic(path.join(dir, 'run.json'), run);
  appendEvent(id, 'created', { team, rounds: count }, env);
  return run;
}

function startWorker(id, env = process.env) {
  const run = readRun(id, env, { reconcile: false });
  if (!run) throw new Error('No team run "' + id + '"');
  if (run.status !== 'queued') throw new Error('Team run is ' + run.status + ', not queued');
  const logFile = path.join(runDir(run.id, env), 'worker.log');
  const out = fs.openSync(logFile, 'a');
  let child;
  try {
    child = spawn(process.execPath, [CLI_PATH, 'team', '_worker', run.id], {
      detached: true,
      stdio: ['ignore', out, out],
      windowsHide: true,
      env: { ...env, DANAVAM_TEAM_WORKER: '1' }
    });
    child.unref();
  } finally {
    fs.closeSync(out);
  }
  updateRun(run.id, { pid: child.pid, status: 'running', startedAt: new Date().toISOString() }, env);
  appendEvent(run.id, 'started', { pid: child.pid }, env);
  return { id: run.id, pid: child.pid, logFile };
}

function markRunning(id, pid = process.pid, env = process.env) {
  const run = readRun(id, env, { reconcile: false });
  if (!run) throw new Error('No team run "' + id + '"');
  if (run.status === 'stopped') return run;
  return updateRun(id, { status: 'running', pid, startedAt: run.startedAt || new Date().toISOString() }, env);
}

function agentStarted(id, info, env = process.env) {
  updateRun(id, {
    currentRound: info.round,
    currentAgent: info.agent
  }, env);
  return appendEvent(id, 'agent_start', {
    round: info.round,
    agent: info.agent,
    role: info.role,
    provider: info.provider,
    model: info.model
  }, env);
}

function _addResult(id, entry, env) {
  const run = readRun(id, env, { reconcile: false });
  if (!run) return null;
  const results = [...(run.results || []), entry].slice(-200);
  return updateRun(id, { results, currentAgent: null }, env);
}

function agentFinished(id, info, env = process.env) {
  _addResult(id, {
    round: info.round,
    agent: info.agent,
    role: info.role,
    chars: info.chars,
    error: null
  }, env);
  return appendEvent(id, 'agent_done', { round: info.round, agent: info.agent, chars: info.chars }, env);
}

function agentFailed(id, info, env = process.env) {
  _addResult(id, {
    round: info.round,
    agent: info.agent,
    role: info.role,
    chars: 0,
    error: String(info.error || 'failed').slice(0, 500)
  }, env);
  return appendEvent(id, 'agent_error', {
    round: info.round,
    agent: info.agent,
    error: String(info.error || 'failed').slice(0, 500)
  }, env);
}

function roundFinished(id, round, env = process.env) {
  return appendEvent(id, 'round_done', { round }, env);
}

function setTranscript(id, transcript, env = process.env) {
  return updateRun(id, { transcript }, env);
}

function finishRun(id, { status = 'done', transcript = null, error = null } = {}, env = process.env) {
  const run = readRun(id, env, { reconcile: false });
  if (!run) return null;
  if (run.status === 'stopped') return run;
  const final = {
    ...run,
    status: status === 'failed' ? 'failed' : 'done',
    finishedAt: new Date().toISOString(),
    currentAgent: null,
    transcript: transcript || run.transcript || null,
    error: error ? String(error).slice(0, 1000) : null
  };
  writeRun(id, final, env);
  appendEvent(id, 'done', { status: final.status, error: final.error }, env);
  return final;
}

/** True when another process asked this run to stop. */
function isStopped(id, env = process.env) {
  const run = readRun(id, env, { reconcile: false });
  return !run || run.status === 'stopped';
}

function stopRun(id, env = process.env, { by = 'cli' } = {}) {
  const run = readRun(id, env);
  if (!run) throw new Error('No team run "' + id + '"');
  if (TERMINAL.has(run.status)) return run;
  const stopped = updateRun(run.id, {
    status: 'stopped',
    finishedAt: new Date().toISOString(),
    currentAgent: null
  }, env);
  appendEvent(run.id, 'stopped', { by }, env);
  if (run.pid && store.isAlive(run.pid)) {
    if (process.platform === 'win32') {
      try { spawnSync('taskkill', ['/PID', String(run.pid), '/T', '/F'], { windowsHide: true, timeout: 10000 }); } catch { /* already gone */ }
    } else {
      try { process.kill(-run.pid, 'SIGTERM'); } catch {
        try { process.kill(run.pid, 'SIGTERM'); } catch { /* already gone */ }
      }
    }
  }
  return stopped;
}

function listRuns(env = process.env, { limit = 20 } = {}) {
  let names = [];
  try { names = fs.readdirSync(runsDir(env)); } catch { return []; }
  const runs = [];
  for (const name of names) {
    if (!SAFE_ID.test(name)) continue;
    const run = readRun(name, env);
    if (run) runs.push(run);
  }
  return runs.sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt))).slice(0, limit);
}

/** Compact state for MCP/status output: never the full answers. */
function summary(run) {
  if (!run) return null;
  return {
    id: run.id,
    team: run.team,
    task: run.task,
    status: run.status,
    rounds: run.rounds,
    currentRound: run.currentRound || 0,
    currentAgent: run.currentAgent || null,
    pid: run.pid || null,
    createdAt: run.createdAt,
    startedAt: run.startedAt || null,
    finishedAt: run.finishedAt || null,
    transcript: run.transcript || null,
    error: run.error || null,
    agents: (run.results || []).map(r => ({
      round: r.round,
      agent: r.agent,
      role: r.role,
      chars: r.chars,
      error: r.error || null
    }))
  };
}

module.exports = {
  MAX_TEAM_ROUNDS,
  TERMINAL,
  runsDir,
  newRunId,
  runDir,
  resolve,
  readRun,
  writeRun,
  updateRun,
  appendEvent,
  readEvents,
  createRun,
  startWorker,
  markRunning,
  agentStarted,
  agentFinished,
  agentFailed,
  roundFinished,
  setTranscript,
  finishRun,
  isStopped,
  stopRun,
  listRuns,
  summary
};
