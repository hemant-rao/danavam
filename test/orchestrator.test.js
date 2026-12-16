/**
 * End-to-end tests of the autonomous task pipeline. The whole stack runs
 * for real (router, agent loop, tool gateway, SmartExecutor, shell, files);
 * only the model's decisions are scripted (test/helpers/scenarios.js).
 * Run with: node --test test/orchestrator.test.js
 */

const { describe, it, before, after } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const { TaskStore, STATES } = require('../lib/task-store');
const { TaskRunner } = require('../lib/orchestrator');
const { ModelRouter } = require('../lib/llm');
const processControl = require('../proxy/process-control');
const { processStartTime } = require('../lib/process-utils');
const { createMockFetch, makeCalcFixture } = require('./helpers/mock-llm');
const scenarios = require('./helpers/scenarios');

let root;
let home;
let env;
let tasks;

const KEY = 'nvapi-orchestrator-test-key-0000000';
const router = (scenario, opts = {}) => {
  const log = [];
  const r = new ModelRouter({ env, fetchImpl: createMockFetch(scenario, { log, ...opts }), keyReader: p => (p === 'nvidia' ? KEY : null), baseDelayMs: 1 });
  r.log = log;
  return r;
};
const project = () => {
  const dir = fs.mkdtempSync(path.join(root, 'project-'));
  makeCalcFixture(dir);
  return dir;
};
const newTask = (objective, dir, options = {}) => tasks.create({ objective, workingDir: dir, options: { provider: 'nvidia', approvalPolicy: 'deny', ...options } });
const waitFor = async (fn, timeoutMs = 60000, label = 'condition') => {
  const end = Date.now() + timeoutMs;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) throw new Error('Timed out waiting for ' + label);
    await new Promise(r => setTimeout(r, 100));
  }
};
const readPid = file => { try { return Number(fs.readFileSync(file, 'utf8')); } catch { return null; } };
/**
 * Has the process we started really gone? A bare pid is not proof. A full
 * `npm test` spawns hundreds of processes in parallel and the OS hands the
 * freed pid to one of them, so `isAlive(pid)` can be true again for a
 * stranger - which failed "a killed run resumes from checkpoints" in a full
 * run while it passed on its own. So these tests remember the start time of
 * the process while it is certainly theirs (`ourProcess`) and compare it
 * again later, the same proof lib/process-utils uses for the code under
 * test. The task store cannot supply it: on Windows a background command
 * runs through a wrapper, so the recorded pid is the wrapper, not the
 * server the fixture writes into server.pid.
 */
const ourProcess = async (pid, label) => {
  const startedAt = await processStartTime(pid);
  assert.ok(startedAt, 'could not read the start time of the ' + label + ' (pid ' + pid + ')');
  return { pid, startedAt };
};
const isStillOurs = async ({ pid, startedAt }) =>
  processControl.isAlive(pid) && (await processStartTime(pid)) === startedAt;
const waitForGone = (proc, label) => waitFor(async () => !(await isStillOurs(proc)), 30000, label);

before(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'danavam-orch-'));
  home = path.join(root, 'home');
  env = { ...process.env, DANAVAM_HOME: home };
  tasks = new TaskStore({ root: path.join(home, 'tasks') });
});
after(() => { try { fs.rmSync(root, { recursive: true, force: true }); } catch { /* Windows may still hold a file */ } });

describe('Test A + C: autonomous coding with auto-debug', () => {
  it('plans, implements, catches its own failing test, repairs it and verifies', async () => {
    const dir = project();
    const task = newTask('Add a multiply(a, b) function to src/math.js and test it.', dir);
    const r = router(scenarios.calc());
    const final = await new TaskRunner({ store: tasks, task, router: r, env }).run();

    assert.strictEqual(final.state, STATES.COMPLETED, JSON.stringify(final.result?.reasons || final.error));
    assert.strictEqual(final.result.verdict, 'verified');
    assert.match(fs.readFileSync(path.join(dir, 'src/math.js'), 'utf8'), /return a \* b;/);
    assert.ok(fs.existsSync(path.join(dir, 'test/multiply.test.js')));
    // C: the first implementation failed `npm test`; one repair fixed it.
    assert.strictEqual(final.result.validation.repairs.length, 1);
    assert.deepStrictEqual(final.result.validation.regressions, []);
    const validations = task.events({ type: 'validation_end' }).map(e => `${e.data.label}:${e.data.ok}`);
    assert.deepStrictEqual(validations, ['baseline:true', 'post-change-0:false', 'post-change-1:true']);
    // Evidence: acceptance criteria met, original backed up, report and diff written.
    assert.ok(final.result.acceptance.every(c => c.status === 'met'));
    assert.strictEqual(fs.readFileSync(task.artifactPath('backups/src/math.js'), 'utf8'), 'function add(a, b) {\n  return a + b;\n}\n\nmodule.exports = { add };\n');
    assert.match(fs.readFileSync(task.artifactPath('changes.diff'), 'utf8'), /\+  return a \* b;/);
    const report = fs.readFileSync(task.artifactPath('report.md'), 'utf8');
    assert.match(report, /VERIFIED/);
    assert.match(report, /Auto-repair:\*\* 1 attempt/);
    assert.ok(!report.includes(KEY) && !fs.readFileSync(task.eventsFile, 'utf8').includes(KEY), 'API key never written');
    // The pipeline used the shared executor for every tool call, journalled.
    assert.ok(task.events({ type: 'tool_start' }).length >= 5);
    // Every state in order.
    const states = final.stateHistory.map(s => s.state);
    for (const s of ['QUEUED', 'PLANNING', 'RUNNING', 'VERIFYING', 'COMPLETED']) assert.ok(states.includes(s), s);
  });
});

describe('Test D + E: crash recovery without duplicate execution, process cleanup', () => {
  it('a killed run resumes from checkpoints, does not repeat the interrupted call, and stops leftover processes', async () => {
    const dir = project();
    const task = newTask('Run the helper server and the slow step.', dir);
    const child = spawn(process.execPath, [path.join(__dirname, 'helpers', 'task-child.js'), home, task.id, 'crash'], { stdio: 'ignore', windowsHide: true });
    // Wait until the slow foreground command is running, then kill Danavam hard.
    await waitFor(() => task.events({ type: 'tool_start' }).some(e => String(e.data.args?.command || '').includes('slow-step-marker')), 120000, 'slow step');
    const serverPid = await waitFor(() => readPid(path.join(dir, 'server.pid')), 30000, 'server pid');
    const server = await ourProcess(serverPid, 'helper server');
    child.kill('SIGKILL');
    await new Promise(r => child.once('exit', r));
    // Windows: libuv keeps every child of Danavam in a kill-on-close job, so the
    // OS stops the server with the crashed process. POSIX: it survives and
    // recovery must stop it.
    await new Promise(r => setTimeout(r, 1000));
    // Identity again, not a bare pid: by now the freed pid can belong to
    // another test's process, and `survived` decides which cleanup action the
    // recovery must report.
    const survived = await isStillOurs(server);
    if (process.platform !== 'win32') assert.ok(survived, 'the background server outlived the crash');

    const crashed = task.read();
    assert.ok([STATES.RUNNING, STATES.VERIFYING].includes(crashed.state), crashed.state);
    assert.ok(tasks.interrupted().some(t => t.id === task.id), 'reported as interrupted');

    const r = router(scenarios.crash());
    const final = await new TaskRunner({ store: tasks, task, router: r, env }).run();
    assert.strictEqual(final.state, STATES.COMPLETED, JSON.stringify(final.result?.reasons || final.error));

    // D: earlier agents were not asked again (their checkpoints were reused).
    assert.ok(!r.log.some(l => ['Project Analyst', 'Architect', 'Planner'].includes(l.agent)), r.log.map(l => l.agent).join(','));
    // D: the interrupted non-idempotent command was not repeated.
    assert.strictEqual(task.events({ type: 'tool_not_replayed' }).length, 1);
    assert.strictEqual(task.events({ type: 'tool_start' }).filter(e => String(e.data.args?.command || '').includes('slow-step-marker')).length, 1);
    const recovery = task.events({ type: 'recovery' })[0];
    assert.ok(recovery && recovery.data.takenOver, 'lock of the dead process was taken over');
    // E: the recorded background process was checked: stopped if it was
    // still running, otherwise reported as already ended.
    assert.ok(recovery.data.processes.some(p => p.action === (survived ? 'stopped' : 'already-ended')), JSON.stringify(recovery.data.processes));
    await waitForGone(server, 'server to stop');
    assert.ok(task.read().processes.every(p => p.endedAt), 'every recorded process is marked ended');
    assert.ok(final.stateHistory.some(s => s.state === 'RECOVERING'));
  });
});

describe('Test E: leftover-process cleanup verifies identity before stopping', () => {
  it('stops a recorded process only when its start time matches', async () => {
    const { cleanupRecordedProcesses } = require('../lib/process-utils');
    const sleeper = () => spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore', detached: process.platform !== 'win32' });
    const a = sleeper();
    const b = sleeper();
    const startedAt = new Date().toISOString();
    await new Promise(r => setTimeout(r, 500));
    try {
      const results = await cleanupRecordedProcesses([
        { pid: a.pid, startedAt },
        // Same pid situation after a reboot: the pid is alive but it started at another time.
        { pid: b.pid, startedAt: new Date(Date.now() - 6 * 3600 * 1000).toISOString() },
        { pid: 2147483000, startedAt }
      ]);
      assert.deepStrictEqual(results.map(r => r.action), ['stopped', 'not-ours', 'already-ended']);
      assert.ok(!processControl.isAlive(a.pid));
      assert.ok(processControl.isAlive(b.pid), 'an unrelated process with a reused pid is left alone');
    } finally {
      try { process.kill(a.pid); } catch { /* stopped */ }
      try { process.kill(b.pid); } catch { /* stopped */ }
    }
  });
});

describe('pause, resume and cancel', () => {
  it('pauses at a safe point, resumes to completion, and stops background processes', async () => {
    const dir = project();
    const task = newTask('Slow task', dir);
    const run1 = new TaskRunner({ store: tasks, task, router: router(scenarios.slow(), { delayMs: 150 }), env }).run();
    const bgPid = await waitFor(() => readPid(path.join(dir, 'bg.pid')), 60000, 'background pid');
    const background = await ourProcess(bgPid, 'background process');
    task.requestControl('pause', 'test');
    const paused = await run1;
    assert.strictEqual(paused.state, STATES.PAUSED);
    await waitForGone(background, 'background process stopped on pause');
    const final = await new TaskRunner({ store: tasks, task, router: router(scenarios.slow()), env }).run();
    assert.strictEqual(final.state, STATES.COMPLETED, JSON.stringify(final.result?.reasons || final.error));
    assert.ok(final.stateHistory.some(s => s.state === 'PAUSED') && final.stateHistory.some(s => s.state === 'RECOVERING'));
  });

  it('cancels a running task within seconds', async () => {
    const dir = project();
    const task = newTask('Slow task to cancel', dir);
    const run = new TaskRunner({ store: tasks, task, router: router(scenarios.slow(), { delayMs: 300 }), env }).run();
    const bgPid = await waitFor(() => readPid(path.join(dir, 'bg.pid')), 60000, 'background pid');
    const background = await ourProcess(bgPid, 'background process');
    const t0 = Date.now();
    task.requestControl('cancel', 'test');
    const final = await run;
    assert.strictEqual(final.state, STATES.CANCELLED);
    assert.ok(Date.now() - t0 < 15000);
    await waitForGone(background, 'background process stopped on cancel');
    assert.ok(fs.existsSync(task.artifactPath('report.md')));
  });
});

describe('Test F: permission enforcement in a real run', () => {
  it('refuses a git push when unattended and stops a reviewer from writing or chaining', async () => {
    const dir = project();
    const task = newTask('Push the code', dir, { approvalPolicy: 'deny', effort: 'low' });
    const final = await new TaskRunner({ store: tasks, task, router: router(scenarios.permissions()), env }).run();
    const ends = task.events({ type: 'tool_end' });
    const push = ends.find(e => e.agent === 'developer' && e.data.tool === 'system.exec');
    assert.strictEqual(push.data.kind, 'approval-denied');
    const decisions = task.events({ type: 'approval_decision' });
    assert.ok(decisions.some(d => d.data.category === 'git-push' && d.data.status === 'rejected'));
    const reviewer = ends.filter(e => e.agent === 'reviewer');
    assert.deepStrictEqual(reviewer.map(e => e.data.kind), ['permission', 'permission']);
    assert.ok(!fs.existsSync(path.join(dir, 'hacked.txt')) && !fs.existsSync(path.join(dir, 'hacked2.txt')));
    assert.ok([STATES.COMPLETED, STATES.FAILED].includes(final.state));
  });

  it('queues an approval, moves to APPROVAL_REQUIRED, and continues once approved', async () => {
    const dir = project();
    const task = newTask('Document env vars', dir, { approvalPolicy: 'queue', effort: 'low' });
    const run = new TaskRunner({ store: tasks, task, router: router(scenarios.approval()), env }).run();
    const req = await waitFor(() => task.listApprovals({ status: 'pending' })[0], 60000, 'approval request');
    assert.strictEqual(req.category, 'credentials');
    await waitFor(() => task.read().state === STATES.APPROVAL_REQUIRED, 5000, 'APPROVAL_REQUIRED');
    assert.ok(!fs.existsSync(path.join(dir, '.env.example')), 'nothing written before approval');
    task.decideApproval(req.id, true, 'test');
    const final = await run;
    assert.strictEqual(final.state, STATES.COMPLETED, JSON.stringify(final.result?.reasons || final.error));
    assert.strictEqual(fs.readFileSync(path.join(dir, '.env.example'), 'utf8'), 'API_URL=\n');
  });
});

describe('review findings are rechecked, not assumed fixed', () => {
  it('completes when the reviewer confirms the fix', async () => {
    const dir = project();
    const task = newTask('Write config notes', dir);
    const r = router(scenarios.reviewLoop({ fixed: true }));
    const final = await new TaskRunner({ store: tasks, task, router: r, env }).run();
    assert.strictEqual(final.state, STATES.COMPLETED, JSON.stringify(final.result?.reasons || final.error));
    assert.strictEqual(fs.readFileSync(path.join(dir, 'NOTES.md'), 'utf8'), 'token: read from the environment\n');
    assert.deepStrictEqual(final.result.reviewRecheck.map(x => [x.reviewer, x.findings.length]), [['reviewer', 0]]);
    assert.ok(r.log.some(l => l.agent === 'Code Reviewer' && l.content && /gone/.test(l.content)), 'the reviewer was asked again');
    assert.match(fs.readFileSync(task.artifactPath('report.md'), 'utf8'), /Recheck by reviewer:\*\* all fixed/);
  });

  it('fails with the reason when the reviewer still sees the problem', async () => {
    const dir = project();
    const task = newTask('Write config notes', dir);
    const final = await new TaskRunner({ store: tasks, task, router: router(scenarios.reviewLoop({ fixed: false })), env }).run();
    assert.strictEqual(final.state, STATES.FAILED);
    assert.ok(final.result.reasons.some(x => /1 blocking review finding\(s\) open/.test(x)), JSON.stringify(final.result.reasons));
    assert.strictEqual(final.result.openFindings[0].title, 'Token still hard-coded');
  });
});

describe('Test G: multi-agent orchestration', () => {
  it('runs dependent steps in order, one writer at a time, and reviewers in parallel', async () => {
    const dir = project();
    const task = newTask('Two-step change', dir, { effort: 'high' });
    const final = await new TaskRunner({ store: tasks, task, router: router(scenarios.team()), env }).run();
    assert.strictEqual(final.state, STATES.COMPLETED, JSON.stringify(final.result?.reasons || final.error));
    const starts = task.events({ type: 'agent_start' });
    const ends = task.events({ type: 'agent_end' });
    const at = (list, key) => Date.parse(list.find(e => e.data.key === key).ts);
    // S1 (developer) before S2 (backend), even though the planner listed S2 first.
    assert.ok(at(ends, 'implement-S1') <= at(starts, 'implement-S2'));
    // The three reviewers overlapped in time (parallel, read-only).
    const reviews = ['review-reviewer', 'review-security', 'review-performance'];
    const lastStart = Math.max(...reviews.map(k => at(starts, k)));
    const firstEnd = Math.min(...reviews.map(k => at(ends, k)));
    assert.ok(lastStart < firstEnd, 'reviewers ran concurrently');
    assert.deepStrictEqual(Object.keys(final.agents).sort(), ['analyst', 'architect', 'backend', 'developer', 'docs', 'performance', 'planner', 'qa', 'reviewer', 'security'].sort());
    assert.deepStrictEqual(final.result.files.map(f => f.path).sort(), ['NOTES-1.md', 'NOTES-2.md']);
  });

  it('fails honestly (not COMPLETED) when no model is configured', async () => {
    const dir = project();
    const task = newTask('Anything', dir);
    const noKeys = new ModelRouter({ env, fetchImpl: async () => { throw new Error('must not be called'); }, keyReader: () => null });
    const final = await new TaskRunner({ store: tasks, task, router: noKeys, env }).run();
    assert.strictEqual(final.state, STATES.FAILED);
    assert.match(final.error.message, /No configured model/);
  });
});
