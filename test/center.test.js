/**
 * Command Center (dashboard API) security and controls, plus CLI
 * backward compatibility of the new commands.
 * Run with: node --test test/center.test.js
 */

const { describe, it, before, after } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync, spawn } = require('child_process');

const { createCenterApp, centerToken } = require('../lib/command-center');
const { TaskStore, STATES } = require('../lib/task-store');
const { addSchedule, loadSchedules } = require('../lib/scheduler');

let root;
let env;
let server;
let base;
let port;
let token;
let tasks;
let project;
const spawned = [];
let uiPairResolve = null;
const PNG_1X1 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';

before(async () => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'danavam-center-'));
  env = { ...process.env, DANAVAM_HOME: path.join(root, 'home') };
  project = fs.mkdtempSync(path.join(root, 'project-'));
  tasks = new TaskStore({ root: path.join(env.DANAVAM_HOME, 'tasks') });
  token = centerToken(env);
  const probe = require('net').createServer();
  port = await new Promise(r => probe.listen(0, '127.0.0.1', () => { const p = probe.address().port; probe.close(() => r(p)); }));
  const { Scheduler } = require('../lib/scheduler');
  const spawnWorker = handle => { spawned.push(handle.id); return { pid: 0 }; };
  const desktopAdapter = {
    probe: () => ({ available: true, version: '0.0-test' }),
    providerInfo: () => new Promise(resolve => { uiPairResolve = resolve; }),
    execute: async (tool, params, context = {}) => {
      if (tool === 'desktop.observe') return { base64: 'data:image/png;base64,' + PNG_1X1 };
      if (tool === 'desktop.task') {
        if (params.task.includes('late pair')) {
          if (typeof context.onDesktopEvent === 'function') context.onDesktopEvent({ type: 'say', text: 'Working on: ' + params.task });
          const decision = await context.confirmHandler({ summary: 'Freefall asks before: send the late report', cmdId: 'ui-late' });
          if (typeof context.onDesktopEvent === 'function') {
            context.onDesktopEvent({ type: 'approval', cmdId: 'ui-late', summary: 'send the late report', approved: decision.approved, reason: decision.reason });
            context.onDesktopEvent({ type: 'task', state: 'done' });
          }
          return {
            ok: true,
            status: 'done',
            summary: 'Finished late-pair task',
            turns: 1,
            commands: 1,
            frames: 1,
            durationMs: 500,
            path: 'session'
          };
        }
        if (typeof context.onDesktopEvent === 'function') {
          context.onDesktopEvent({ type: 'ready', mode: params.mode, provider: 'openrouter:vision-test', decider: 'openai:decider-test' });
          context.onDesktopEvent({ type: 'say', text: 'Working on: ' + params.task });
        }
        if (params.task.includes('approval')) {
          const decision = await context.confirmHandler({
            summary: 'Freefall asks before: send the report',
            cmdId: 'ui-c1'
          });
          if (typeof context.onDesktopEvent === 'function') {
            context.onDesktopEvent({
              type: 'approval',
              cmdId: 'ui-c1',
              summary: 'send the report',
              approved: decision.approved,
              reason: decision.reason
            });
          }
        }
        if (typeof context.onDesktopEvent === 'function') context.onDesktopEvent({ type: 'task', state: 'done' });
        return {
          ok: true,
          status: 'done',
          summary: 'Finished UI desktop task',
          turns: 1,
          commands: 2,
          frames: 1,
          durationMs: 1000,
          path: 'session'
        };
      }
      throw new Error('Unexpected desktop tool in UI test: ' + tool);
    },
    stop: () => ({ ok: true, stopped: 0 })
  };
  const app = createCenterApp({ env, spawnWorker, scheduler: new Scheduler({ env, spawnWorker }), token, port, desktopAdapter });
  server = await new Promise(r => { const s = app.listen(port, '127.0.0.1', () => r(s)); });
  base = `http://127.0.0.1:${port}`;
});
after(async () => {
  if (server) await new Promise(r => server.close(r));
  try { fs.rmSync(root, { recursive: true, force: true }); } catch { /* busy */ }
});

const auth = { Authorization: '' };
const call = (p, { method = 'GET', body, headers = {} } = {}) => fetch(base + p, {
  method,
  headers: { Authorization: 'Bearer ' + token, ...(body ? { 'Content-Type': 'application/json' } : {}), ...headers },
  body: body ? JSON.stringify(body) : undefined
});

describe('Command Center security', () => {
  it('stores a strong token with private permissions and serves the page without data', async () => {
    assert.match(token, /^[a-f0-9]{64}$/);
    const page = await fetch(base + '/');
    assert.strictEqual(page.status, 200);
    assert.match(page.headers.get('content-security-policy'), /default-src 'none'/);
    assert.strictEqual(page.headers.get('x-frame-options'), 'DENY');
    assert.ok(!(await page.text()).includes(token));
  });

  it('rejects API calls without the token, with a wrong token, from another host or another origin', async () => {
    assert.strictEqual((await fetch(base + '/api/tasks')).status, 401);
    assert.strictEqual((await fetch(base + '/api/tasks', { headers: { Authorization: 'Bearer ' + 'a'.repeat(64) } })).status, 401);
    // DNS rebinding: a foreign Host header is refused before anything else.
    const http = require('http');
    const status = await new Promise(r => http.get({ host: '127.0.0.1', port, path: '/api/tasks', headers: { Host: 'evil.example:' + port, Authorization: 'Bearer ' + token } }, res => { res.resume(); r(res.statusCode); }));
    assert.strictEqual(status, 421);
    const t = tasks.create({ objective: 'x', workingDir: project });
    const cross = await call(`/api/tasks/${t.id}/pause`, { method: 'POST', headers: { Origin: 'http://evil.example' } });
    assert.strictEqual(cross.status, 403);
    assert.strictEqual(t.read().state, STATES.QUEUED);
  });

  it('never serves files outside a task\'s artifacts', async () => {
    const t = tasks.create({ objective: 'artifacts', workingDir: project });
    t.writeArtifact('report.md', '# ok');
    assert.strictEqual((await call(`/api/tasks/${t.id}/artifacts/report.md`)).status, 200);
    for (const bad of ['..%2Ftask.json', '..%5Ctask.json', '%2E%2E%2F%2E%2E%2Fcenter-token']) {
      const res = await call(`/api/tasks/${t.id}/artifacts/${bad}`);
      assert.ok([400, 404].includes(res.status), bad + ' → ' + res.status);
      assert.ok(!(await res.text()).includes(token));
    }
  });
});

describe('Command Center controls', () => {
  it('lists tasks and shows details, events and approvals', async () => {
    const t = tasks.create({ objective: 'visible task', workingDir: project });
    t.event('note', {}, { message: 'hello' });
    const list = await (await call('/api/tasks')).json();
    assert.ok(list.tasks.some(x => x.id === t.id));
    const detail = await (await call(`/api/tasks/${t.id}`)).json();
    assert.strictEqual(detail.task.objective, 'visible task');
    const events = await (await call(`/api/tasks/${t.id}/events?after=1`)).json();
    assert.deepStrictEqual(events.events.map(e => e.message), ['hello']);
  });

  it('approves and rejects pending requests (first decision wins)', async () => {
    const t = tasks.create({ objective: 'approve me', workingDir: project });
    const a = t.createApproval({ category: 'git-push', label: 'Push', summary: 'git push' });
    const ok = await call(`/api/tasks/${t.id}/approvals/${a.id}`, { method: 'POST', body: { approved: true } });
    assert.strictEqual(ok.status, 200);
    assert.strictEqual(t.readDecision(a.id).approved, true);
    assert.strictEqual(t.readDecision(a.id).by, 'dashboard');
    const again = await call(`/api/tasks/${t.id}/approvals/${a.id}`, { method: 'POST', body: { approved: false } });
    assert.strictEqual(again.status, 400);
    const bad = await call(`/api/tasks/${t.id}/approvals/${a.id}`, { method: 'POST', body: { approved: 'yes' } });
    assert.strictEqual(bad.status, 400);
  });

  it('starts, pauses, cancels and retries tasks', async () => {
    const created = await call('/api/tasks', { method: 'POST', body: { objective: 'from dashboard', workingDir: project } });
    assert.strictEqual(created.status, 201);
    const { id } = await created.json();
    assert.ok(spawned.includes(id), 'a background worker was started');
    const t = tasks.open(id);
    assert.strictEqual(t.read().options.approvalPolicy, 'queue');
    const autoCreated = await call('/api/tasks', { method: 'POST', body: { objective: 'auto approve me', workingDir: project, autoApprove: true } });
    assert.strictEqual(autoCreated.status, 201);
    const autoId = (await autoCreated.json()).id;
    assert.strictEqual(tasks.open(autoId).read().options.approvalPolicy, 'auto');
    const both = await call('/api/tasks', { method: 'POST', body: { objective: 'conflict', workingDir: project, autoApprove: true, approvePlan: true } });
    assert.strictEqual(both.status, 400);
    assert.strictEqual((await call(`/api/tasks/${id}/pause`, { method: 'POST' })).status, 200);
    assert.strictEqual(t.read().state, STATES.PAUSED);
    assert.strictEqual((await call(`/api/tasks/${id}/cancel`, { method: 'POST' })).status, 200);
    assert.strictEqual(t.read().state, STATES.CANCELLED);
    assert.strictEqual((await call(`/api/tasks/${id}/retry`, { method: 'POST' })).status, 200);
    assert.strictEqual(t.read().state, STATES.QUEUED);
    const relative = await call('/api/tasks', { method: 'POST', body: { objective: 'x', workingDir: 'relative/dir' } });
    assert.strictEqual(relative.status, 400);
  });

  it('manages schedules and authenticates webhooks with the schedule token', async () => {
    const s = addSchedule({ name: 'hook', objective: 'on push', workingDir: project, trigger: { type: 'webhook' } }, env);
    const secret = loadSchedules(env).find(x => x.id === s.id).trigger.secret;
    const listed = await (await call('/api/schedules')).json();
    assert.ok(!JSON.stringify(listed).includes(secret), 'webhook secrets are never sent to the dashboard');
    assert.strictEqual((await fetch(`${base}/hooks/${s.id}`, { method: 'POST', headers: { 'X-Danavam-Token': secret } })).status, 409, 'disabled schedules do not run');
    assert.strictEqual((await call(`/api/schedules/${s.id}/enable`, { method: 'POST' })).status, 200);
    assert.strictEqual((await fetch(`${base}/hooks/${s.id}`, { method: 'POST', headers: { 'X-Danavam-Token': 'wrong' } })).status, 401);
    const fired = await fetch(`${base}/hooks/${s.id}`, { method: 'POST', headers: { 'X-Danavam-Token': secret } });
    assert.strictEqual(fired.status, 202);
    const { taskId } = await fired.json();
    assert.strictEqual(tasks.open(taskId).read().options.approvalPolicy, 'deny');
  });
});

describe('Command Center Desktop panel', () => {
  let droot;
  let denv;
  let dserver;
  let dapp;
  let dbase;
  let dport;
  let dtoken;
  let available = true;
  let active = null;
  let observeResult = null;
  let liveFrame = null;
  let configuredPair = { provider: null, decider: null };
  let deferredPair = null;
  let providerInfoCalls = 0;
  const calls = [];
  const stops = [];
  const observe = { count: 0 };

  const desktopAdapter = {
    probe: () => available
      ? { available: true, version: '9.9.9' }
      : { available: false, reason: 'No Freefall for this test' },
    providerInfo: () => {
      providerInfoCalls++;
      if (deferredPair) return new Promise(resolve => { deferredPair.resolve = resolve; });
      return Promise.resolve(configuredPair);
    },
    latestFrame: sessionId => liveFrame && liveFrame.sessionId === sessionId ? liveFrame.frame : null,
    execute: (tool, params, context = {}) => {
      calls.push({ tool, params });
      if (tool === 'desktop.observe') {
        observe.count++;
        return Promise.resolve(observeResult || { base64: 'data:image/png;base64,' + PNG_1X1 });
      }
      if (tool === 'desktop.task') {
        if (/explode/.test(params.task || '')) return Promise.reject(new Error(`boom ${dtoken}`));
        return new Promise(resolve => {
          active = { params, context, resolve };
        });
      }
      return Promise.reject(new Error('Unexpected desktop tool: ' + tool));
    },
    stop: (params, context = {}) => {
      stops.push({ params, context });
      if (active && active.context.sessionId === context.sessionId) {
        const run = active;
        active = null;
        run.resolve({ ok: false, status: 'stopped', summary: 'Stopped by test' });
        return { ok: true, stopped: 1 };
      }
      return { ok: true, stopped: 0 };
    }
  };

  const dcall = (p, { method = 'GET', body, headers = {} } = {}) => fetch(dbase + p, {
    method,
    headers: {
      Authorization: 'Bearer ' + dtoken,
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...headers
    },
    body: body !== undefined ? JSON.stringify(body) : undefined
  });

  async function waitForDetail(id, predicate) {
    for (let i = 0; i < 80; i++) {
      const detail = await (await dcall(`/api/desktop/sessions/${id}`)).json();
      if (predicate(detail)) return detail;
      await new Promise(r => setTimeout(r, 20));
    }
    return null;
  }

  before(async () => {
    droot = fs.mkdtempSync(path.join(os.tmpdir(), 'danavam-center-desktop-'));
    denv = { ...process.env, DANAVAM_HOME: path.join(droot, 'home') };
    dtoken = centerToken(denv);
    const probe = require('net').createServer();
    dport = await new Promise(r => probe.listen(0, '127.0.0.1', () => { const p = probe.address().port; probe.close(() => r(p)); }));
    const app = createCenterApp({
      env: denv,
      token: dtoken,
      port: dport,
      desktopAdapter,
      spawnWorker: () => ({ pid: 0 })
    });
    dapp = app;
    dserver = await new Promise(r => { const s = app.listen(dport, '127.0.0.1', () => r(s)); });
    dbase = `http://127.0.0.1:${dport}`;
  });

  after(async () => {
    if (dserver) await new Promise(r => dserver.close(r));
    try { fs.rmSync(droot, { recursive: true, force: true }); } catch { /* busy */ }
  });

  it('validates desktop task requests and reports availability', async () => {
    const status = await (await dcall('/api/desktop/status')).json();
    assert.strictEqual(status.available, true);
    assert.strictEqual(status.version, '9.9.9');
    assert.deepStrictEqual(status.modes.slice().sort(), ['drive', 'dry-run', 'guide']);
    assert.deepStrictEqual(status.sessions, []);
    assert.strictEqual((await fetch(dbase + '/api/desktop/status')).status, 401, 'the desktop API needs the token');
    const cross = await dcall('/api/desktop/tasks', {
      method: 'POST',
      body: { task: 'x' },
      headers: { Origin: 'http://evil.example' }
    });
    assert.strictEqual(cross.status, 403, 'cross-origin desktop task start is refused');

    for (const [body, pattern] of [
      [{ task: '   ' }, /task is required/i],
      [{ task: 'x'.repeat(4001) }, /too long/i],
      [{ task: 'x', mode: 'background' }, /mode must be/i],
      [{ task: 'x', mode: 'drive' }, /confirmDrive/i],
      [{ task: 'x', mode: 'drive', confirmDrive: false }, /confirmDrive/i],
      [{ task: 'x', provider: 'bad provider' }, /provider must be/i],
      [{ task: 'x', decider: 'bad\nvalue' }, /decider must be/i]
    ]) {
      const res = await dcall('/api/desktop/tasks', { method: 'POST', body });
      assert.strictEqual(res.status, 400, JSON.stringify(body));
      assert.match((await res.json()).error, pattern);
    }
    assert.strictEqual(calls.length, 0, 'invalid requests never reach Freefall');

    available = false;
    try {
      const off = await (await dcall('/api/desktop/status')).json();
      assert.strictEqual(off.available, false);
      assert.deepStrictEqual(off.modes, []);
      assert.match(off.reason, /No Freefall for this test/);
      const res = await dcall('/api/desktop/tasks', { method: 'POST', body: { task: 'x' } });
      assert.strictEqual(res.status, 503);
      assert.match((await res.json()).error, /not available/i);
    } finally {
      available = true;
    }
  });

  it('does not offer drive where Freefall has no mouse and keyboard backend', async () => {
    // On Linux, Freefall captures the screen (mss) but has no input backend:
    // its Python package declares pyobjc for darwin only. Offering drive there
    // would have the user approve a task that then fails inside Python.
    const realProbe = desktopAdapter.probe;
    desktopAdapter.probe = () => ({ available: true, version: '9.9.9', inputSupported: false });
    try {
      const status = await (await dcall('/api/desktop/status')).json();
      assert.strictEqual(status.inputSupported, false);
      assert.deepStrictEqual(status.modes.slice().sort(), ['dry-run', 'guide']);
      const refused = await dcall('/api/desktop/tasks', {
        method: 'POST',
        body: { task: 'click the button', mode: 'drive', confirmDrive: true }
      });
      assert.strictEqual(refused.status, 400);
      assert.match((await refused.json()).error, /needs Windows or macOS/);
      // Looking is still allowed on such a machine.
      const looking = await dcall('/api/desktop/tasks', { method: 'POST', body: { task: 'look', mode: 'dry-run' } });
      assert.strictEqual(looking.status, 201);
      const { id } = await looking.json();
      await waitForDetail(id, () => Boolean(active));
      active.resolve({ ok: true, status: 'done', summary: 'looked' });
      active = null;
      assert.ok(await waitForDetail(id, d => d.session.status !== 'running'));
    } finally {
      desktopAdapter.probe = realProbe;
    }
  });

  it('streams steps, redacts secrets, and records dashboard approvals once', async () => {
    const created = await dcall('/api/desktop/tasks', {
      method: 'POST',
      body: { task: 'approval flow', mode: 'dry-run', provider: 'fake:demo', decider: 'local' }
    });
    assert.strictEqual(created.status, 201);
    const { id, session } = await created.json();
    assert.match(id, /^dc_/);
    assert.strictEqual(session.status, 'running');
    assert.strictEqual(session.mode, 'dry-run');
    assert.strictEqual(session.provider, 'fake:demo');
    assert.strictEqual(session.decider, 'local');
    assert.deepStrictEqual(active.params, { task: 'approval flow', mode: 'dry-run', provider: 'fake:demo', decider: 'local' });
    assert.strictEqual(active.context.sessionId, id);
    assert.strictEqual(typeof active.context.onDesktopEvent, 'function');
    assert.strictEqual(typeof active.context.confirmHandler, 'function');

    active.context.onDesktopEvent({ type: 'ready', mode: 'dry-run' });
    active.context.onDesktopEvent({ type: 'frame', bytes: 123 });
    active.context.onDesktopEvent({ type: 'say', text: `token ${dtoken} key sk-ant-1234567890abcdef` });
    active.context.onDesktopEvent({ type: 'commands', lines: ['click 10 10', 'type "hi"'] });
    let detail = await (await dcall(`/api/desktop/sessions/${id}`)).json();
    assert.deepStrictEqual(detail.events.map(e => e.type), ['ready', 'say', 'commands']);
    assert.ok(!JSON.stringify(detail).includes(dtoken), 'the access token is redacted from steps');
    assert.ok(!JSON.stringify(detail).includes('sk-ant-1234567890abcdef'), 'provider keys are redacted from steps');
    assert.match(detail.events.find(e => e.type === 'say').text, /\[redacted\]/);

    const decision1 = active.context.confirmHandler({ summary: 'Freefall asks before: send the report', cmdId: 'c1' });
    detail = await (await dcall(`/api/desktop/sessions/${id}`)).json();
    assert.strictEqual(detail.approvals.length, 1);
    assert.strictEqual((await (await dcall('/api/health')).json()).desktopPendingApprovals, 1);
    const a1 = detail.approvals[0];
    assert.match(a1.summary, /send the report/);
    assert.strictEqual(a1.desktopProvider, 'fake:demo');
    assert.strictEqual(a1.desktopDecider, 'local');
    assert.strictEqual(detail.events.at(-1).type, 'approval_request');
    assert.strictEqual(detail.events.at(-1).desktopProvider, 'fake:demo');
    assert.strictEqual(detail.events.at(-1).desktopDecider, 'local');
    assert.strictEqual((await dcall(`/api/desktop/sessions/${id}/approvals/${a1.id}`, { method: 'POST', body: { approved: 'yes' } })).status, 400);
    assert.strictEqual((await dcall(`/api/desktop/sessions/${id}/approvals/nope`, { method: 'POST', body: { approved: true } })).status, 400);
    const approve = await dcall(`/api/desktop/sessions/${id}/approvals/${a1.id}`, { method: 'POST', body: { approved: true } });
    assert.strictEqual(approve.status, 200);
    assert.strictEqual((await dcall(`/api/desktop/sessions/${id}/approvals/${a1.id}`, { method: 'POST', body: { approved: false } })).status, 400, 'first decision wins');
    assert.deepStrictEqual(await decision1, { approved: true, reason: 'approved from the dashboard' });
    assert.strictEqual((await (await dcall('/api/health')).json()).desktopPendingApprovals, 0);

    active.context.onDesktopEvent({ type: 'approval', cmdId: 'c1', summary: 'send the report', approved: true, reason: 'approved' });
    detail = await (await dcall(`/api/desktop/sessions/${id}`)).json();
    assert.strictEqual(detail.approvals.length, 0);
    const c1Decisions = detail.events.filter(e => e.type === 'approval_decision' && e.cmdId === 'c1');
    assert.strictEqual(c1Decisions.length, 1, 'the session echo does not duplicate the dashboard decision');
    assert.strictEqual(c1Decisions[0].decidedBy, 'dashboard');
    assert.strictEqual(c1Decisions[0].approved, true);
    assert.strictEqual(c1Decisions[0].desktopProvider, 'fake:demo', 'the decision row names the provider');
    assert.strictEqual(c1Decisions[0].desktopDecider, 'local');

    const decision2 = active.context.confirmHandler({ summary: 'Freefall asks before: delete the folder', cmdId: 'c2' });
    detail = await (await dcall(`/api/desktop/sessions/${id}`)).json();
    const a2 = detail.approvals[0];
    const refuse = await dcall(`/api/desktop/sessions/${id}/approvals/${a2.id}`, { method: 'POST', body: { approved: false } });
    assert.strictEqual(refuse.status, 200);
    assert.deepStrictEqual(await decision2, { approved: false, reason: 'refused from the dashboard' });
    active.context.onDesktopEvent({ type: 'approval', cmdId: 'c2', summary: 'delete the folder', approved: false, reason: 'refused' });
    detail = await (await dcall(`/api/desktop/sessions/${id}`)).json();
    const c2Decisions = detail.events.filter(e => e.type === 'approval_decision' && e.cmdId === 'c2');
    assert.strictEqual(c2Decisions.length, 1);
    assert.strictEqual(c2Decisions[0].decidedBy, 'dashboard');
    assert.strictEqual(c2Decisions[0].approved, false);

    const decision3 = active.context.confirmHandler({ summary: 'Freefall asks before: pay', cmdId: 'c3' });
    active.context.onDesktopEvent({ type: 'approval', cmdId: 'c3', summary: 'pay', approved: false, reason: 'no answer in time (timed out)' });
    assert.strictEqual((await decision3).approved, false);
    detail = await (await dcall(`/api/desktop/sessions/${id}`)).json();
    assert.strictEqual(detail.approvals.length, 0);
    const c3Decisions = detail.events.filter(e => e.type === 'approval_decision' && e.cmdId === 'c3');
    assert.strictEqual(c3Decisions.length, 1);
    assert.strictEqual(c3Decisions[0].decidedBy, 'timeout');
    assert.strictEqual(c3Decisions[0].desktopProvider, 'fake:demo');
    assert.strictEqual(c3Decisions[0].desktopDecider, 'local');

    // A matched session-reported refusal is a timeout only when its reason
    // says it timed out; any other refusal is a plain session decision, and
    // an approval the session reports through the handler is a handler one.
    const decision5 = active.context.confirmHandler({ summary: 'Freefall asks before: close the window', cmdId: 'c5' });
    active.context.onDesktopEvent({ type: 'approval', cmdId: 'c5', summary: 'close the window', approved: false, reason: 'refused by the desktop policy' });
    assert.deepStrictEqual(await decision5, { approved: false, reason: 'refused by the desktop policy' });
    const decision6 = active.context.confirmHandler({ summary: 'Freefall asks before: open the app', cmdId: 'c6' });
    active.context.onDesktopEvent({ type: 'approval', cmdId: 'c6', summary: 'open the app', approved: true, reason: 'approved by the session' });
    assert.deepStrictEqual(await decision6, { approved: true, reason: 'approved by the session' });
    detail = await (await dcall(`/api/desktop/sessions/${id}`)).json();
    const c5Decisions = detail.events.filter(e => e.type === 'approval_decision' && e.cmdId === 'c5');
    assert.strictEqual(c5Decisions.length, 1);
    assert.strictEqual(c5Decisions[0].decidedBy, 'session');
    assert.strictEqual(c5Decisions[0].reason, 'refused by the desktop policy');
    const c6Decisions = detail.events.filter(e => e.type === 'approval_decision' && e.cmdId === 'c6');
    assert.strictEqual(c6Decisions.length, 1);
    assert.strictEqual(c6Decisions[0].decidedBy, 'handler');
    assert.strictEqual(c6Decisions[0].approved, true);

    // The structured timedOut flag wins over the reason wording: a timeout
    // with another reason is a timeout, and a handler failure whose old
    // wording says "no answer in time" is a plain session refusal.
    const decision7 = active.context.confirmHandler({ summary: 'Freefall asks before: upload', cmdId: 'c7' });
    active.context.onDesktopEvent({ type: 'approval', cmdId: 'c7', summary: 'upload', approved: false, timedOut: true, reason: 'countdown ended' });
    assert.strictEqual((await decision7).approved, false);
    const decision8 = active.context.confirmHandler({ summary: 'Freefall asks before: rename', cmdId: 'c8' });
    active.context.onDesktopEvent({ type: 'approval', cmdId: 'c8', summary: 'rename', approved: false, timedOut: false, reason: 'no answer in time (approval backend down)' });
    assert.strictEqual((await decision8).approved, false);
    detail = await (await dcall(`/api/desktop/sessions/${id}`)).json();
    const c7Decisions = detail.events.filter(e => e.type === 'approval_decision' && e.cmdId === 'c7');
    assert.strictEqual(c7Decisions.length, 1);
    assert.strictEqual(c7Decisions[0].decidedBy, 'timeout');
    const c8Decisions = detail.events.filter(e => e.type === 'approval_decision' && e.cmdId === 'c8');
    assert.strictEqual(c8Decisions.length, 1);
    assert.strictEqual(c8Decisions[0].decidedBy, 'session');

    // A decision the session reports with no pending card still names the pair
    // in effect for the session.
    active.context.onDesktopEvent({ type: 'approval', cmdId: 'c4', summary: 'already decided elsewhere', approved: false, reason: 'refused' });
    detail = await (await dcall(`/api/desktop/sessions/${id}`)).json();
    const c4Decisions = detail.events.filter(e => e.type === 'approval_decision' && e.cmdId === 'c4');
    assert.strictEqual(c4Decisions.length, 1);
    assert.strictEqual(c4Decisions[0].decidedBy, 'session');
    assert.strictEqual(c4Decisions[0].desktopProvider, 'fake:demo');
    assert.strictEqual(c4Decisions[0].desktopDecider, 'local');

    active.resolve({
      ok: true,
      status: 'done',
      summary: `Finished ${dtoken}`,
      turns: 2,
      commands: 3,
      frames: 4,
      durationMs: 1500,
      path: 'session'
    });
    active = null;
    const done = await waitForDetail(id, d => d.session.status !== 'running');
    assert.ok(done, 'the desktop session finishes');
    assert.strictEqual(done.session.status, 'completed');
    assert.match(done.session.summary, /Finished \[redacted\]/);
    assert.ok(!JSON.stringify(done).includes(dtoken));
    assert.strictEqual(done.session.turns, 2);
    assert.strictEqual(done.session.commands, 3);
    assert.strictEqual(done.session.frames, 4);
    assert.strictEqual((await dcall(`/api/desktop/sessions/${id}/frame`)).status, 409);
  });

  it('a desktop approval card expires with Freefall\'s own countdown', async () => {
    // Freefall enforces the countdown it sends and then answers for itself.
    // Without a matching deadline the card sat on the dashboard for the whole
    // session and a click minutes later was reported as "approved" while
    // Freefall had long refused the step.
    const created = await dcall('/api/desktop/tasks', {
      method: 'POST',
      body: { task: 'expiring approval', mode: 'dry-run' }
    });
    assert.strictEqual(created.status, 201);
    const { id } = await created.json();
    await waitForDetail(id, () => Boolean(active));

    const decision = active.context.confirmHandler({
      summary: 'Freefall asks before: send the mail',
      cmdId: 'expire1',
      timeoutMs: 300
    });
    const asked = await waitForDetail(id, d => d.session.pendingApprovals === 1);
    assert.ok(asked, 'the card is shown');
    const request = asked.events.filter(e => e.type === 'approval_request').pop();
    assert.ok(request && request.expiresAt, 'the card carries Freefall\'s deadline');
    const window = Date.parse(request.expiresAt) - Date.parse(request.at);
    assert.ok(window > 0 && window <= 1500, `the deadline is Freefall's window, got ${window}ms`);

    assert.deepStrictEqual(await decision, { approved: false, reason: 'no answer in time' });
    const expired = await waitForDetail(id, d => d.session.pendingApprovals === 0);
    assert.ok(expired, 'the card is gone once the window closes');
    const row = expired.events.filter(e => e.type === 'approval_decision' && e.cmdId === 'expire1').pop();
    assert.strictEqual(row.approved, false);
    assert.strictEqual(row.decidedBy, 'timeout');

    // Answering after the window is refused instead of being reported as a
    // decision that never reached Freefall.
    const late = await dcall(`/api/desktop/sessions/${id}/approvals/${row.approvalId}`, {
      method: 'POST',
      body: { approved: true }
    });
    assert.strictEqual(late.status, 400);
    assert.match((await late.json()).error, /already decided or timed out/i);

    active.resolve({ ok: true, status: 'done', summary: 'done' });
    active = null;
    assert.ok(await waitForDetail(id, d => d.session.status !== 'running'));
  });

  it('names the effective Freefall provider and decider on session summaries and approval cards', async () => {
    // The brain's ready event names what it really uses; the configured pair
    // is not even looked up when both halves are known.
    configuredPair = { provider: 'cfg:vision', decider: 'cfg-decider' };
    const callsBefore = providerInfoCalls;
    const first = await dcall('/api/desktop/tasks', {
      method: 'POST',
      body: { task: 'provider on the card', mode: 'dry-run' }
    });
    const firstId = (await first.json()).id;
    active.context.onDesktopEvent({
      type: 'ready',
      mode: 'dry-run',
      provider: 'brain:vision',
      decider: 'brain-decider'
    });
    let detail = await (await dcall(`/api/desktop/sessions/${firstId}`)).json();
    assert.strictEqual(detail.approvals.length, 0);
    assert.strictEqual(detail.session.provider, 'brain:vision', 'the session summary names the pair before any approval');
    assert.strictEqual(detail.session.decider, 'brain-decider');
    const listed = await (await dcall('/api/desktop/status')).json();
    const listedRow = listed.sessions.find(s => s.id === firstId);
    assert.strictEqual(listedRow.provider, 'brain:vision');
    assert.strictEqual(listedRow.decider, 'brain-decider');
    const wait1 = active.context.confirmHandler({ summary: 'Freefall asks before: send the report', cmdId: 'p1' });
    detail = await (await dcall(`/api/desktop/sessions/${firstId}`)).json();
    assert.strictEqual(detail.approvals.length, 1);
    assert.strictEqual(detail.approvals[0].desktopProvider, 'brain:vision');
    assert.strictEqual(detail.approvals[0].desktopDecider, 'brain-decider');
    assert.strictEqual(providerInfoCalls, callsBefore, 'ready already named both halves');
    const requestRow = detail.events.filter(e => e.type === 'approval_request').at(-1);
    assert.strictEqual(requestRow.desktopProvider, 'brain:vision');
    assert.strictEqual(requestRow.desktopDecider, 'brain-decider');
    assert.strictEqual((await dcall(`/api/desktop/sessions/${firstId}/approvals/${detail.approvals[0].id}`, { method: 'POST', body: { approved: true } })).status, 200);
    assert.strictEqual((await wait1).approved, true);
    active.resolve({ ok: true, status: 'done', summary: 'First done.' });
    active = null;
    await waitForDetail(firstId, d => d.session.status === 'completed');

    // An explicit provider plus a ready event without pair details leaves the
    // missing decider to the adapter's configured pair.
    const second = await dcall('/api/desktop/tasks', {
      method: 'POST',
      body: { task: 'configured fallback', mode: 'dry-run', provider: 'explicit:vision' }
    });
    const secondId = (await second.json()).id;
    active.context.onDesktopEvent({ type: 'ready', mode: 'dry-run' });
    detail = await waitForDetail(secondId, d => d.session.decider === 'cfg-decider');
    assert.ok(detail, 'the configured decider fills the session summary');
    assert.strictEqual(detail.session.provider, 'explicit:vision');
    assert.strictEqual(detail.session.decider, 'cfg-decider');
    const wait2 = active.context.confirmHandler({ summary: 'Freefall asks before: pay', cmdId: 'p2' });
    detail = await waitForDetail(secondId, d => d.approvals.length === 1 && Boolean(d.approvals[0].desktopDecider));
    assert.ok(detail, 'the configured decider fills the approval card');
    assert.strictEqual(detail.approvals[0].desktopProvider, 'explicit:vision');
    assert.strictEqual(detail.approvals[0].desktopDecider, 'cfg-decider');
    assert.strictEqual(providerInfoCalls, callsBefore + 1, 'one configured pair lookup per session');
    await dcall(`/api/desktop/sessions/${secondId}/approvals/${detail.approvals[0].id}`, { method: 'POST', body: { approved: false } });
    assert.strictEqual((await wait2).approved, false);
    detail = await (await dcall(`/api/desktop/sessions/${secondId}`)).json();
    const secondDecision = detail.events.filter(e => e.type === 'approval_decision').at(-1);
    assert.strictEqual(secondDecision.desktopProvider, 'explicit:vision');
    assert.strictEqual(secondDecision.desktopDecider, 'cfg-decider');
    active.resolve({ ok: true, status: 'done', summary: 'Second done.' });
    active = null;
    await waitForDetail(secondId, d => d.session.status === 'completed');

    // Values from the bridge are cleaned, capped and redacted like other text.
    const third = await dcall('/api/desktop/tasks', {
      method: 'POST',
      body: { task: 'cleaned pair', mode: 'dry-run' }
    });
    const thirdId = (await third.json()).id;
    active.context.onDesktopEvent({
      type: 'ready',
      mode: 'dry-run',
      provider: 'openrouter:sk-ant-1234567890abcdef',
      decider: 'openai:gpt-6\nluna'
    });
    const wait3 = active.context.confirmHandler({ summary: 'Freefall asks before: send', cmdId: 'p3' });
    detail = await (await dcall(`/api/desktop/sessions/${thirdId}`)).json();
    assert.strictEqual(detail.approvals[0].desktopProvider, 'openrouter:[redacted]');
    assert.strictEqual(detail.approvals[0].desktopDecider, 'openai:gpt-6 luna');
    assert.strictEqual(detail.session.provider, 'openrouter:[redacted]');
    assert.strictEqual(detail.session.decider, 'openai:gpt-6 luna');
    assert.ok(!JSON.stringify(detail).includes('sk-ant-1234567890abcdef'), 'provider secrets are redacted');
    await dcall(`/api/desktop/sessions/${thirdId}/approvals/${detail.approvals[0].id}`, { method: 'POST', body: { approved: false } });
    await wait3;
    active.resolve({ ok: true, status: 'done', summary: 'Third done.' });
    active = null;
    await waitForDetail(thirdId, d => d.session.status === 'completed');

    // A configured-pair lookup that finishes after the request and decision
    // were written fills the request row, the decision row and the summary.
    configuredPair = { provider: 'cfg:late-vision', decider: 'cfg-late-decider' };
    deferredPair = {};
    const fourth = await dcall('/api/desktop/tasks', {
      method: 'POST',
      body: { task: 'late configured pair', mode: 'dry-run' }
    });
    const fourthId = (await fourth.json()).id;
    const wait4 = active.context.confirmHandler({ summary: 'Freefall asks before: delete', cmdId: 'p4' });
    detail = await (await dcall(`/api/desktop/sessions/${fourthId}`)).json();
    assert.ok(deferredPair && deferredPair.resolve, 'the configured pair lookup started');
    assert.strictEqual(detail.approvals[0].desktopProvider, undefined);
    const earlyRow = detail.events.filter(e => e.type === 'approval_request').at(-1);
    assert.strictEqual(earlyRow.desktopProvider, undefined, 'the request row starts without the pair');
    assert.strictEqual(earlyRow.desktopDecider, undefined);
    const refuse4 = await dcall(`/api/desktop/sessions/${fourthId}/approvals/${detail.approvals[0].id}`, { method: 'POST', body: { approved: false } });
    assert.strictEqual(refuse4.status, 200);
    assert.strictEqual((await wait4).approved, false);
    detail = await (await dcall(`/api/desktop/sessions/${fourthId}`)).json();
    const earlyDecision = detail.events.filter(e => e.type === 'approval_decision').at(-1);
    assert.strictEqual(earlyDecision.approved, false);
    assert.strictEqual(earlyDecision.desktopProvider, undefined, 'the decision row starts without the pair');
    assert.strictEqual(earlyDecision.desktopDecider, undefined);
    const releasePair = deferredPair.resolve;
    deferredPair = null;
    releasePair(configuredPair);
    detail = await waitForDetail(fourthId, d => d.session.decider === 'cfg-late-decider');
    assert.ok(detail, 'the late configured pair fills the session summary');
    const lateRow = detail.events.filter(e => e.type === 'approval_request').at(-1);
    assert.strictEqual(lateRow.desktopProvider, 'cfg:late-vision', 'the request event row learns the provider');
    assert.strictEqual(lateRow.desktopDecider, 'cfg-late-decider', 'the request event row learns the decider');
    const lateDecision = detail.events.filter(e => e.type === 'approval_decision').at(-1);
    assert.strictEqual(lateDecision.desktopProvider, 'cfg:late-vision', 'the decision row learns the provider');
    assert.strictEqual(lateDecision.desktopDecider, 'cfg-late-decider', 'the decision row learns the decider');
    assert.strictEqual(detail.session.provider, 'cfg:late-vision');
    active.resolve({ ok: true, status: 'done', summary: 'Fourth done.' });
    active = null;
    await waitForDetail(fourthId, d => d.session.status === 'completed');

    // A ready event after a request was written overwrites the provisional
    // start-option pair on the pending card, summary and event row alike.
    const fifth = await dcall('/api/desktop/tasks', {
      method: 'POST',
      body: { task: 'ready overwrites pair', mode: 'dry-run', provider: 'explicit:old', decider: 'explicit-decider' }
    });
    const fifthId = (await fifth.json()).id;
    const wait5 = active.context.confirmHandler({ summary: 'Freefall asks before: send', cmdId: 'p5' });
    detail = await (await dcall(`/api/desktop/sessions/${fifthId}`)).json();
    const provisionalRow = detail.events.filter(e => e.type === 'approval_request').at(-1);
    assert.strictEqual(provisionalRow.desktopProvider, 'explicit:old');
    assert.strictEqual(provisionalRow.desktopDecider, 'explicit-decider');
    active.context.onDesktopEvent({
      type: 'ready',
      mode: 'dry-run',
      provider: 'brain:new',
      decider: 'brain-new-decider'
    });
    detail = await (await dcall(`/api/desktop/sessions/${fifthId}`)).json();
    const readyRow = detail.events.filter(e => e.type === 'approval_request').at(-1);
    assert.strictEqual(readyRow.desktopProvider, 'brain:new', 'the ready pair replaces the provisional provider on the event row');
    assert.strictEqual(readyRow.desktopDecider, 'brain-new-decider');
    assert.strictEqual(detail.approvals[0].desktopProvider, 'brain:new');
    assert.strictEqual(detail.approvals[0].desktopDecider, 'brain-new-decider');
    assert.strictEqual(detail.session.provider, 'brain:new');
    assert.strictEqual(detail.session.decider, 'brain-new-decider');
    const fifthApprovalId = detail.approvals[0].id;
    await dcall(`/api/desktop/sessions/${fifthId}/approvals/${fifthApprovalId}`, { method: 'POST', body: { approved: false } });
    assert.strictEqual((await wait5).approved, false);
    detail = await (await dcall(`/api/desktop/sessions/${fifthId}`)).json();
    const readyDecision = detail.events.filter(e => e.type === 'approval_decision').at(-1);
    assert.strictEqual(readyDecision.approvalId, fifthApprovalId);
    assert.strictEqual(readyDecision.desktopProvider, 'brain:new', 'the decision row carries the brain pair');
    assert.strictEqual(readyDecision.desktopDecider, 'brain-new-decider');
    active.resolve({ ok: true, status: 'done', summary: 'Fifth done.' });
    active = null;
    await waitForDetail(fifthId, d => d.session.status === 'completed');
  });

  it('serves a cached live frame, stops a running task, and redacts failures', async () => {
    const created = await dcall('/api/desktop/tasks', {
      method: 'POST',
      body: { task: 'capture and stop', mode: 'guide' }
    });
    assert.strictEqual(created.status, 201);
    const { id } = await created.json();
    assert.strictEqual(active.params.mode, 'guide');

    const beforeObserve = observe.count;
    const frame1 = await dcall(`/api/desktop/sessions/${id}/frame`);
    assert.strictEqual(frame1.status, 200);
    assert.strictEqual(frame1.headers.get('content-type'), 'image/png');
    assert.deepStrictEqual(Buffer.from(await frame1.arrayBuffer()), Buffer.from(PNG_1X1, 'base64'));
    const frame2 = await dcall(`/api/desktop/sessions/${id}/frame`);
    assert.strictEqual(frame2.status, 200);
    await frame2.arrayBuffer();
    assert.strictEqual(observe.count, beforeObserve + 1, 'the frame is cached within the refresh window');

    const stoppedDecision = active.context.confirmHandler({ summary: 'Freefall asks before: close the window', cmdId: 's1' });
    const stop = await dcall(`/api/desktop/sessions/${id}/stop`, { method: 'POST', body: {} });
    assert.strictEqual(stop.status, 200);
    assert.deepStrictEqual(await stop.json(), { ok: true, stopped: true });
    const stopCall = stops.at(-1);
    assert.deepStrictEqual(stopCall.params, { all: false });
    assert.strictEqual(stopCall.context.sessionId, id);
    const stopped = await stoppedDecision;
    assert.strictEqual(stopped.approved, false);
    assert.match(stopped.reason, /stopped/i);

    const detail = await waitForDetail(id, d => d.session.status === 'stopped');
    assert.ok(detail, 'the desktop session is marked stopped');
    assert.strictEqual(detail.approvals.length, 0);
    const decisions = detail.events.filter(e => e.type === 'approval_decision' && e.cmdId === 's1');
    assert.strictEqual(decisions.length, 1);
    assert.strictEqual(decisions[0].decidedBy, 'stop');
    assert.strictEqual(decisions[0].reason, 'the desktop session was stopped');
    assert.strictEqual((await dcall(`/api/desktop/sessions/${id}/frame`)).status, 409);
    const stopAgain = await dcall(`/api/desktop/sessions/${id}/stop`, { method: 'POST', body: {} });
    assert.strictEqual(stopAgain.status, 200);
    assert.deepStrictEqual(await stopAgain.json(), { ok: true, stopped: false });

    const failedCreated = await dcall('/api/desktop/tasks', {
      method: 'POST',
      body: { task: 'explode now', mode: 'dry-run' }
    });
    assert.strictEqual(failedCreated.status, 201);
    const failedId = (await failedCreated.json()).id;
    const failed = await waitForDetail(failedId, d => d.session.status === 'failed');
    assert.ok(failed, 'a thrown adapter error fails the session');
    assert.ok(!JSON.stringify(failed).includes(dtoken));
    assert.match(failed.session.error, /\[redacted\]/);
  });

  it('prefers the running session frame over starting a one-shot capture process', async () => {
    const created = await dcall('/api/desktop/tasks', {
      method: 'POST',
      body: { task: 'reuse the live frames', mode: 'guide' }
    });
    assert.strictEqual(created.status, 201);
    const { id } = await created.json();
    const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xd9]);
    const beforeObserve = observe.count;
    try {
      liveFrame = { sessionId: id, frame: { at: Date.now(), buffer: Buffer.from(jpeg), mime: 'image/jpeg' } };
      const frame = await dcall(`/api/desktop/sessions/${id}/frame`);
      assert.strictEqual(frame.status, 200);
      assert.strictEqual(frame.headers.get('content-type'), 'image/jpeg');
      assert.deepStrictEqual(Buffer.from(await frame.arrayBuffer()), jpeg);
      assert.strictEqual(observe.count, beforeObserve, 'the session stream is used instead of desktop.observe');
      const cached = await dcall(`/api/desktop/sessions/${id}/frame`);
      assert.strictEqual(cached.status, 200);
      await cached.arrayBuffer();
      assert.strictEqual(observe.count, beforeObserve, 'the frame cache still applies');

      liveFrame.frame.at = Date.now() - 10000;
      await new Promise(resolve => setTimeout(resolve, 750));
      const fallback = await dcall(`/api/desktop/sessions/${id}/frame`);
      assert.strictEqual(fallback.status, 200);
      assert.strictEqual(fallback.headers.get('content-type'), 'image/png');
      await fallback.arrayBuffer();
      assert.strictEqual(observe.count, beforeObserve + 1, 'a stale session frame falls back to a fresh capture');
    } finally {
      liveFrame = null;
      if (active) {
        const run = active;
        active = null;
        run.resolve({ ok: true, status: 'done', summary: 'Frame reuse done.', path: 'session' });
      }
    }
    const done = await waitForDetail(id, d => d.session.status === 'completed');
    assert.ok(done, 'the desktop session finishes');
  });

  it('rejects bad frames without caching them and stops every task on shutdown', async () => {
    const created = await dcall('/api/desktop/tasks', {
      method: 'POST',
      body: { task: 'bad capture first', mode: 'guide' }
    });
    assert.strictEqual(created.status, 201);
    const { id } = await created.json();
    assert.strictEqual((await dcall('/api/desktop/sessions/nope/frame')).status, 404);

    observeResult = { base64: 'data:text/html;base64,PHNjcmlwdD4=' };
    const badType = await dcall(`/api/desktop/sessions/${id}/frame`);
    assert.strictEqual(badType.status, 503);
    assert.match((await badType.json()).error, /unsupported screen image type/i);
    observeResult = {};
    const noImage = await dcall(`/api/desktop/sessions/${id}/frame`);
    assert.strictEqual(noImage.status, 503);
    assert.match((await noImage.json()).error, /did not return a screen image/i);
    observeResult = null;
    const good = await dcall(`/api/desktop/sessions/${id}/frame`);
    assert.strictEqual(good.status, 200, 'a failed capture is not cached');
    await good.arrayBuffer();

    const pending = active.context.confirmHandler({ summary: 'Freefall asks before: send', cmdId: 'shut1' });
    dapp.locals.desktop.stopAll();
    const decision = await pending;
    assert.strictEqual(decision.approved, false);
    const detail = await waitForDetail(id, d => d.session.status === 'stopped');
    assert.ok(detail, 'shutdown stops running desktop tasks');
    const row = detail.events.find(e => e.type === 'approval_decision' && e.cmdId === 'shut1');
    assert.ok(row);
    assert.strictEqual(row.decidedBy, 'shutdown');
  });

  it('keeps finished desktop sessions across a restart and sanitizes the history file', async () => {
    const historyFile = path.join(denv.DANAVAM_HOME, 'desktop-sessions.json');
    const finishedRes = await dcall('/api/desktop/tasks', {
      method: 'POST',
      body: { task: 'persisted history task', mode: 'dry-run', provider: 'fake:history', decider: 'local' }
    });
    const finishedId = (await finishedRes.json()).id;
    active.context.onDesktopEvent({ type: 'ready', mode: 'dry-run' });
    active.context.onDesktopEvent({ type: 'say', text: 'hello from history' });
    active.resolve({
      ok: true,
      status: 'done',
      summary: 'History done.',
      turns: 1,
      commands: 2,
      frames: 3,
      durationMs: 500,
      path: 'session'
    });
    active = null;
    const finished = await waitForDetail(finishedId, d => d.session.status === 'completed');
    assert.ok(finished, 'the history session finishes');

    let saved = JSON.parse(fs.readFileSync(historyFile, 'utf8'));
    assert.strictEqual(saved.version, 1);
    const savedRow = saved.sessions.find(s => s.id === finishedId);
    assert.ok(savedRow, 'a finished session is written to disk');
    assert.strictEqual(savedRow.status, 'completed');
    assert.strictEqual(savedRow.provider, 'fake:history');
    assert.deepStrictEqual(savedRow.events.map(e => e.type), ['ready', 'say']);
    assert.ok(savedRow.events.every(e => e.type !== 'frame'));

    const runningRes = await dcall('/api/desktop/tasks', {
      method: 'POST',
      body: { task: 'never persisted while running', mode: 'dry-run' }
    });
    const runningId = (await runningRes.json()).id;
    saved = JSON.parse(fs.readFileSync(historyFile, 'utf8'));
    assert.ok(!saved.sessions.some(s => s.id === runningId), 'running sessions are not persisted');

    // A hand-edited file cannot inject a non-terminal status, a path-like id
    // or a secret; valid finished rows still load.
    saved.sessions.push(
      { id: 'dc_hand_running', task: 'should not load', status: 'running', finishedAt: '2026-01-01T00:00:00.000Z', events: [] },
      { id: '../../etc/passwd', task: 'bad id', status: 'completed', finishedAt: '2026-01-01T00:00:00.000Z', events: [] },
      {
        id: 'dc_hand_done',
        task: 'key sk-ant-1234567890abcdef',
        status: 'completed',
        startedAt: '2026-01-01T00:00:00.000Z',
        finishedAt: '2026-01-01T00:00:00.000Z',
        provider: 'fake:manual',
        decider: 'local',
        events: [{ seq: 1, at: '2026-01-01T00:00:00.000Z', type: 'say', text: `token ${dtoken} sk-ant-1234567890abcdef` }]
      }
    );
    fs.writeFileSync(historyFile, JSON.stringify(saved));

    const probeServer = require('net').createServer();
    const secondPort = await new Promise(r => probeServer.listen(0, '127.0.0.1', () => { const p = probeServer.address().port; probeServer.close(() => r(p)); }));
    const secondApp = createCenterApp({
      env: denv,
      token: dtoken,
      port: secondPort,
      desktopAdapter,
      spawnWorker: () => ({ pid: 0 })
    });
    const secondServer = await new Promise(r => { const s = secondApp.listen(secondPort, '127.0.0.1', () => r(s)); });
    try {
      const secondBase = `http://127.0.0.1:${secondPort}`;
      const auth = { Authorization: 'Bearer ' + dtoken };
      const status = await (await fetch(secondBase + '/api/desktop/status', { headers: auth })).json();
      const ids = status.sessions.map(s => s.id);
      assert.ok(ids.includes(finishedId), 'the finished session survives a restart');
      assert.ok(ids.includes('dc_hand_done'), 'a finished row from the history file loads');
      assert.ok(!ids.includes(runningId), 'the session that was running is gone after a restart');
      assert.ok(!ids.includes('dc_hand_running'), 'a non-terminal row in the file is ignored');

      const row = status.sessions.find(s => s.id === finishedId);
      assert.strictEqual(row.task, 'persisted history task');
      assert.strictEqual(row.mode, 'dry-run');
      assert.strictEqual(row.provider, 'fake:history');
      assert.strictEqual(row.decider, 'local');
      assert.strictEqual(row.status, 'completed');
      assert.strictEqual(row.summary, 'History done.');
      assert.strictEqual(row.turns, 1);
      assert.strictEqual(row.commands, 2);
      assert.strictEqual(row.frames, 3);
      assert.strictEqual(row.durationMs, 500);
      assert.strictEqual(row.pendingApprovals, 0);

      const detail = await (await fetch(`${secondBase}/api/desktop/sessions/${finishedId}`, { headers: auth })).json();
      assert.deepStrictEqual(detail.events.map(e => e.type), ['ready', 'say']);
      assert.strictEqual(detail.events[1].text, 'hello from history');
      assert.deepStrictEqual(detail.approvals, []);

      const manual = await (await fetch(`${secondBase}/api/desktop/sessions/dc_hand_done`, { headers: auth })).json();
      assert.match(manual.session.task, /\[redacted\]/);
      assert.match(manual.events[0].text, /\[redacted\]/);
      assert.ok(!JSON.stringify(manual).includes(dtoken));
      assert.ok(!JSON.stringify(manual).includes('sk-ant-1234567890abcdef'));

      const stopSave = await fetch(`${secondBase}/api/desktop/sessions/${finishedId}/stop`, {
        method: 'POST',
        headers: { ...auth, 'Content-Type': 'application/json' },
        body: '{}'
      });
      assert.strictEqual(stopSave.status, 200);
      assert.deepStrictEqual(await stopSave.json(), { ok: true, stopped: false });
      assert.strictEqual((await fetch(`${secondBase}/api/desktop/sessions/${finishedId}/frame`, { headers: auth })).status, 409);
    } finally {
      await new Promise(r => secondServer.close(r));
      if (active) {
        const run = active;
        active = null;
        run.resolve({ ok: true, status: 'done', summary: 'Cleaned up.' });
      }
      await waitForDetail(runningId, d => d.session.status === 'completed');
    }
  });

  it('merges desktop history when two Command Centers share one DANAVAM_HOME', async () => {
    const sharedRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'danavam-center-shared-'));
    const sharedEnv = { ...process.env, DANAVAM_HOME: path.join(sharedRoot, 'home') };
    const sharedToken = centerToken(sharedEnv);
    const pending = new Map();
    const sharedAdapter = {
      probe: () => ({ available: true, version: '9.9.9' }),
      providerInfo: async () => ({ provider: null, decider: null }),
      execute: (tool, params, context = {}) => {
        if (tool !== 'desktop.task') return Promise.reject(new Error('Unexpected desktop tool: ' + tool));
        return new Promise(resolve => pending.set(context.sessionId, resolve));
      },
      stop: () => ({ ok: true, stopped: 0 })
    };
    const startCenter = async () => {
      const probe = require('net').createServer();
      const port = await new Promise(r => probe.listen(0, '127.0.0.1', () => { const p = probe.address().port; probe.close(() => r(p)); }));
      const app = createCenterApp({
        env: sharedEnv,
        token: sharedToken,
        port,
        desktopAdapter: sharedAdapter,
        spawnWorker: () => ({ pid: 0 })
      });
      const server = await new Promise(r => { const s = app.listen(port, '127.0.0.1', () => r(s)); });
      const baseUrl = `http://127.0.0.1:${port}`;
      const call = (p, { method = 'GET', body } = {}) => fetch(baseUrl + p, {
        method,
        headers: { Authorization: 'Bearer ' + sharedToken, ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
        body: body !== undefined ? JSON.stringify(body) : undefined
      });
      return { server, call };
    };
    const waitDone = async (call, id) => {
      for (let i = 0; i < 100; i++) {
        const detail = await (await call(`/api/desktop/sessions/${id}`)).json();
        if (detail.session && detail.session.status === 'completed') return true;
        await new Promise(r => setTimeout(r, 20));
      }
      return false;
    };
    const startTask = async (center, task) => {
      const res = await center.call('/api/desktop/tasks', { method: 'POST', body: { task, mode: 'dry-run' } });
      assert.strictEqual(res.status, 201);
      return (await res.json()).id;
    };
    const first = await startCenter();
    const second = await startCenter();
    let third = null;
    try {
      const firstId = await startTask(first, 'first center task');
      const secondId = await startTask(second, 'second center task');
      pending.get(firstId)({ ok: true, status: 'done', summary: 'First done.' });
      assert.strictEqual(await waitDone(first.call, firstId), true, 'the first center finishes its task');
      // The second center loaded history before firstId finished. Its own
      // finish must merge with the file instead of overwriting firstId.
      pending.get(secondId)({ ok: true, status: 'done', summary: 'Second done.' });
      assert.strictEqual(await waitDone(second.call, secondId), true, 'the second center finishes its task');
      const historyFile = path.join(sharedEnv.DANAVAM_HOME, 'desktop-sessions.json');
      const saved = JSON.parse(fs.readFileSync(historyFile, 'utf8'));
      const savedIds = saved.sessions.map(s => s.id);
      assert.ok(savedIds.includes(firstId), 'the other center keeps its finished session');
      assert.ok(savedIds.includes(secondId), 'the finishing center keeps its own session');
      third = await startCenter();
      const status = await (await third.call('/api/desktop/status')).json();
      const loaded = status.sessions.map(s => s.id);
      assert.ok(loaded.includes(firstId), 'the first finished session reloads');
      assert.ok(loaded.includes(secondId), 'the second finished session reloads');

      // Clearing needs a JSON body and a running task survives it.
      const noJson = await third.call('/api/desktop/history/clear', { method: 'POST' });
      assert.strictEqual(noJson.status, 415);
      assert.strictEqual(JSON.parse(fs.readFileSync(historyFile, 'utf8')).sessions.length, 2, 'a refused clear leaves the file alone');

      const runningId = await startTask(third, 'running during clear');
      const clearRes = await third.call('/api/desktop/history/clear', { method: 'POST', body: {} });
      assert.strictEqual(clearRes.status, 200);
      assert.deepStrictEqual(await clearRes.json(), { ok: true, cleared: 2 });
      const afterClear = await (await third.call('/api/desktop/status')).json();
      assert.deepStrictEqual(afterClear.sessions.map(s => s.id), [runningId], 'only the running task remains');
      assert.deepStrictEqual(JSON.parse(fs.readFileSync(historyFile, 'utf8')).sessions, [], 'the shared history file is cleared');
      const again = await third.call('/api/desktop/history/clear', { method: 'POST', body: {} });
      assert.deepStrictEqual(await again.json(), { ok: true, cleared: 0 });

      pending.get(runningId)({ ok: true, status: 'done', summary: 'Running task done.' });
      assert.strictEqual(await waitDone(third.call, runningId), true, 'the running task still finishes');
      const finalSaved = JSON.parse(fs.readFileSync(historyFile, 'utf8'));
      assert.deepStrictEqual(finalSaved.sessions.map(s => s.id), [runningId], 'a task that finishes after the clear is saved');
    } finally {
      if (third) await new Promise(r => third.server.close(r));
      await new Promise(r => first.server.close(r));
      await new Promise(r => second.server.close(r));
      try { fs.rmSync(sharedRoot, { recursive: true, force: true }); } catch { /* busy */ }
    }
  });
  it('a clear in one Command Center clears finished history for the others', async () => {
    const clearRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'danavam-center-clear-'));
    const clearEnv = { ...process.env, DANAVAM_HOME: path.join(clearRoot, 'home') };
    const clearToken = centerToken(clearEnv);
    const pending = new Map();
    const clearAdapter = {
      probe: () => ({ available: true, version: '9.9.9' }),
      providerInfo: async () => ({ provider: null, decider: null }),
      execute: (tool, params, context = {}) => {
        if (tool !== 'desktop.task') return Promise.reject(new Error('Unexpected desktop tool: ' + tool));
        return new Promise(resolve => pending.set(context.sessionId, resolve));
      },
      stop: () => ({ ok: true, stopped: 0 })
    };
    const startCenter = async () => {
      const probe = require('net').createServer();
      const port = await new Promise(r => probe.listen(0, '127.0.0.1', () => { const p = probe.address().port; probe.close(() => r(p)); }));
      const app = createCenterApp({
        env: clearEnv,
        token: clearToken,
        port,
        desktopAdapter: clearAdapter,
        spawnWorker: () => ({ pid: 0 })
      });
      const server = await new Promise(r => { const s = app.listen(port, '127.0.0.1', () => r(s)); });
      const call = (p, { method = 'GET', body } = {}) => fetch(`http://127.0.0.1:${port}${p}`, {
        method,
        headers: { Authorization: 'Bearer ' + clearToken, ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
        body: body !== undefined ? JSON.stringify(body) : undefined
      });
      return { server, call };
    };
    const waitDone = async (call, id) => {
      for (let i = 0; i < 100; i++) {
        const detail = await (await call(`/api/desktop/sessions/${id}`)).json();
        if (detail.session && detail.session.status === 'completed') return true;
        await new Promise(r => setTimeout(r, 20));
      }
      return false;
    };
    const startTask = async (center, task) => {
      const res = await center.call('/api/desktop/tasks', { method: 'POST', body: { task, mode: 'dry-run' } });
      assert.strictEqual(res.status, 201);
      return (await res.json()).id;
    };
    const first = await startCenter();
    const second = await startCenter();
    let third = null;
    try {
      const firstId = await startTask(first, 'cleared by the other center');
      pending.get(firstId)({ ok: true, status: 'done', summary: 'First done.' });
      assert.strictEqual(await waitDone(first.call, firstId), true, 'the first center finishes its task');
      const secondId = await startTask(second, 'second center history');
      pending.get(secondId)({ ok: true, status: 'done', summary: 'Second done.' });
      assert.strictEqual(await waitDone(second.call, secondId), true, 'the second center finishes its task');
      // The second center now has its own finished row plus the first
      // center's row loaded as history.
      const before = await (await second.call('/api/desktop/status')).json();
      assert.ok(before.sessions.some(s => s.id === firstId), 'the second center sees the first row');
      assert.ok(before.sessions.some(s => s.id === secondId), 'the second center sees its own row');

      const clearRes = await first.call('/api/desktop/history/clear', { method: 'POST', body: {} });
      assert.strictEqual(clearRes.status, 200);
      assert.deepStrictEqual(await clearRes.json(), { ok: true, cleared: 1 });
      const historyFile = path.join(clearEnv.DANAVAM_HOME, 'desktop-sessions.json');
      assert.deepStrictEqual(JSON.parse(fs.readFileSync(historyFile, 'utf8')).sessions, [], 'the clear empties the shared file');

      await new Promise(r => setTimeout(r, 10));
      // The second center finishes a new task without polling status first:
      // its save must drop both cleared rows (its own included) and keep only
      // the task finished after the clear.
      const newerId = await startTask(second, 'after the clear');
      pending.get(newerId)({ ok: true, status: 'done', summary: 'Newer done.' });
      assert.strictEqual(await waitDone(second.call, newerId), true, 'the newer task finishes');
      const saved = JSON.parse(fs.readFileSync(historyFile, 'utf8'));
      assert.deepStrictEqual(saved.sessions.map(s => s.id), [newerId], 'only the task finished after the clear is saved');
      assert.ok(typeof saved.clearedAt === 'string' && saved.clearedAt, 'the clear tombstone stays in the file');

      const after = await (await second.call('/api/desktop/status')).json();
      assert.deepStrictEqual(after.sessions.map(s => s.id), [newerId], 'the other center stops showing the cleared rows');

      third = await startCenter();
      const loaded = await (await third.call('/api/desktop/status')).json();
      assert.deepStrictEqual(loaded.sessions.map(s => s.id), [newerId], 'a restart loads only the surviving row');
    } finally {
      if (third) await new Promise(r => third.server.close(r));
      await new Promise(r => first.server.close(r));
      await new Promise(r => second.server.close(r));
      try { fs.rmSync(clearRoot, { recursive: true, force: true }); } catch { /* busy */ }
    }
  });
  it('waits for the desktop history lock and keeps a concurrent writer row', async () => {
    const lockRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'danavam-center-lock-'));
    const lockEnv = { ...process.env, DANAVAM_HOME: path.join(lockRoot, 'home') };
    const lockToken = centerToken(lockEnv);
    const historyFile = path.join(lockEnv.DANAVAM_HOME, 'desktop-sessions.json');
    const lockFile = `${historyFile}.lock`;
    let finishTask = null;
    const lockAdapter = {
      probe: () => ({ available: true, version: '9.9.9' }),
      providerInfo: async () => ({ provider: null, decider: null }),
      execute: (tool, params, context = {}) => {
        if (tool !== 'desktop.task') return Promise.reject(new Error('Unexpected desktop tool: ' + tool));
        return new Promise(resolve => { finishTask = resolve; });
      },
      stop: () => ({ ok: true, stopped: 0 })
    };
    const probe = require('net').createServer();
    const lockPort = await new Promise(r => probe.listen(0, '127.0.0.1', () => { const p = probe.address().port; probe.close(() => r(p)); }));
    const lockApp = createCenterApp({ env: lockEnv, token: lockToken, port: lockPort, desktopAdapter: lockAdapter, spawnWorker: () => ({ pid: 0 }) });
    const lockServer = await new Promise(r => { const s = lockApp.listen(lockPort, '127.0.0.1', () => r(s)); });
    const lockCall = (p, body) => fetch(`http://127.0.0.1:${lockPort}${p}`, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { Authorization: 'Bearer ' + lockToken, ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
      body: body !== undefined ? JSON.stringify(body) : undefined
    });
    fs.mkdirSync(lockEnv.DANAVAM_HOME, { recursive: true });
    // The helper plays a second Command Center: it takes the history lock,
    // reads the file, waits while this center finishes a task, then writes its
    // own row from the old snapshot and releases. Without the lock that write
    // would drop this center's row; with the lock this center waits, reads the
    // helper's row, merges and saves both.
    const helperCode = `
      const store = require(${JSON.stringify(path.join(__dirname, '..', 'lib', 'atomic-store.js'))});
      const file = ${JSON.stringify(historyFile)};
      const lock = store.acquireLock(${JSON.stringify(lockFile)});
      const data = store.readJson(file, null);
      process.stdout.write('LOCKED\\n');
      store.sleepSync(300);
      const row = {
        id: 'dc_other_writer',
        task: 'other center task',
        mode: 'dry-run',
        status: 'completed',
        startedAt: '2026-01-01T00:00:00.000Z',
        finishedAt: '2026-01-01T00:00:00.000Z',
        events: []
      };
      const sessions = (data && Array.isArray(data.sessions) ? data.sessions : []).concat(row);
      store.writeJsonAtomic(file, { version: 1, sessions });
      lock.release();
      process.stdout.write('DONE\\n');
    `;
    const helper = spawn(process.execPath, ['-e', helperCode], { stdio: ['ignore', 'pipe', 'pipe'] });
    let helperErr = '';
    helper.stderr.on('data', chunk => { helperErr += chunk; });
    try {
      await new Promise((resolve, reject) => {
        let out = '';
        helper.stdout.on('data', chunk => {
          out += chunk;
          if (out.includes('LOCKED')) resolve();
        });
        helper.on('exit', code => { if (!out.includes('LOCKED')) reject(new Error(`lock helper exited ${code}: ${helperErr}`)); });
      });
      const created = await lockCall('/api/desktop/tasks', { task: 'locked history task', mode: 'dry-run' });
      assert.strictEqual(created.status, 201);
      const id = (await created.json()).id;
      for (let i = 0; i < 100 && !finishTask; i++) await new Promise(r => setTimeout(r, 10));
      assert.ok(finishTask, 'the task started');
      finishTask({ ok: true, status: 'done', summary: 'Locked done.' });
      let detail = null;
      for (let i = 0; i < 100; i++) {
        detail = await (await lockCall(`/api/desktop/sessions/${id}`)).json();
        if (detail.session && detail.session.status === 'completed') break;
        await new Promise(r => setTimeout(r, 20));
      }
      assert.strictEqual(detail.session.status, 'completed');
      const saved = JSON.parse(fs.readFileSync(historyFile, 'utf8'));
      const savedIds = saved.sessions.map(s => s.id);
      assert.ok(savedIds.includes(id), 'the locked save keeps this center row');
      assert.ok(savedIds.includes('dc_other_writer'), 'the locked save keeps the concurrent writer row');
      assert.strictEqual(fs.existsSync(lockFile), false, 'the history lock is released');
    } finally {
      try { helper.kill(); } catch { /* already gone */ }
      await new Promise(r => lockServer.close(r));
      try { fs.rmSync(lockRoot, { recursive: true, force: true }); } catch { /* busy */ }
    }
  });
});

describe('Command Center page in a real browser', () => {
  it('renders tasks without errors and keeps an armed approve button across polls', async (t) => {
    const SmartExecutor = require('../proxy/smart-executor');
    if (!(await new SmartExecutor({ quiet: true }).detectCapabilities()).playwright) return t.skip('Playwright browser not installed');
    // A task without pending approvals: its detail once showed a stray "null".
    tasks.create({ objective: 'browser-visible task', workingDir: project });
    const task = tasks.create({ objective: 'task waiting for approval', workingDir: project });
    task.transition(STATES.PLANNING, 'test');
    const a = task.createApproval({ category: 'deploy', label: 'Deploy to production', risk: 'critical', summary: 'npm run deploy' });
    task.transition(STATES.APPROVAL_REQUIRED, 'waiting');
    const { chromium } = require('playwright');
    const browser = await chromium.launch();
    try {
      const page = await browser.newPage();
      const errors = [];
      page.on('pageerror', e => errors.push(e.message));
      await page.goto(`${base}/#token=${token}`);
      assert.strictEqual(new URL(page.url()).hash, '', 'the token is removed from the address bar');
      await page.locator('#taskList li', { hasText: 'browser-visible task' }).click();
      await page.waitForSelector('#detail h2');
      const lines = (await page.locator('#detail').innerText()).split('\n').map(s => s.trim());
      assert.ok(!lines.includes('null') && !lines.includes('undefined'), 'no stray null/undefined text');
      // Two-step approve: the armed state survives the 2 s poll.
      await page.locator('[data-view="approvals"]').click();
      const approve = page.locator('#approvalList button', { hasText: 'Approve' });
      await approve.click();
      await page.waitForTimeout(2600);
      await page.locator('#approvalList button', { hasText: 'Really approve?' }).click();
      for (let i = 0; i < 50 && !task.readDecision(a.id); i++) await page.waitForTimeout(100);
      assert.strictEqual(task.readDecision(a.id).approved, true);
      assert.strictEqual(task.readDecision(a.id).by, 'dashboard');
      assert.deepStrictEqual(errors, []);
    } finally {
      await browser.close();
    }
  });
  it('shows the Desktop panel, live frame, steps and an approval card', async (t) => {
    const SmartExecutor = require('../proxy/smart-executor');
    if (!(await new SmartExecutor({ quiet: true }).detectCapabilities()).playwright) return t.skip('Playwright browser not installed');
    const { chromium } = require('playwright');
    const browser = await chromium.launch();
    try {
      const page = await browser.newPage();
      const errors = [];
      page.on('pageerror', e => errors.push(e.message));
      await page.goto(`${base}/#token=${token}`);
      await page.locator('[data-view="desktop"]').click();
      await page.waitForFunction(() => /ready/i.test(document.querySelector('#desktopInfo').textContent));
      assert.strictEqual(await page.locator('#desktopStart').isEnabled(), true, 'desktop tasks can start when Freefall is ready');
      await page.fill('#desktopTask', 'approval ui task');
      await page.click('#desktopStart');
      await page.waitForSelector('#desktopPanel:not(.hidden)');
      await page.waitForSelector('#desktopFrame:not(.hidden)');
      assert.match(await page.locator('#desktopFrameNote').innerText(), /Live frame/);
      await page.waitForSelector('#desktopSteps .desktop-step');
      const steps = await page.locator('#desktopSteps').innerText();
      assert.match(steps, /Desktop session ready/);
      assert.match(steps, /Working on: approval ui task/);
      await page.waitForFunction(() => /Freefall: provider openrouter:vision-test; decider openai:decider-test/.test(document.querySelector('#desktopMeta').textContent));
      assert.match(await page.locator('#desktopList').innerText(), /Freefall: provider openrouter:vision-test; decider openai:decider-test/);
      const approve = page.locator('#desktopApprovals button', { hasText: /^Approve$/ });
      await approve.waitFor();
      const approvalText = await page.locator('#desktopApprovals').innerText();
      assert.match(approvalText, /send the report/);
      assert.match(approvalText, /Freefall: provider openrouter:vision-test; decider openai:decider-test/);
      await page.locator('[data-view="tasks"]').click();
      await page.waitForFunction(() => {
        const badge = document.querySelector('#desktopApprovalCount');
        return badge && !badge.classList.contains('hidden') && badge.textContent === '1';
      });
      await page.locator('[data-view="desktop"]').click();
      await page.locator('#desktopApprovals button', { hasText: /^Approve$/ }).waitFor();
      await page.locator('#desktopApprovals button', { hasText: /^Approve$/ }).click();
      await page.locator('#desktopApprovals button', { hasText: 'Really approve?' }).click();
      await page.waitForFunction(() => {
        const s = document.querySelector('#desktopSummary');
        return s && !s.classList.contains('hidden') && /Finished/.test(s.textContent);
      });
      await page.waitForFunction(() => document.querySelector('#desktopApprovalCount').classList.contains('hidden'));
      assert.match(await page.locator('#desktopSummary').innerText(), /Finished UI desktop task/);
      assert.strictEqual(await page.locator('#desktopApprovals .card').count(), 0);
      assert.match(await page.locator('#desktopSteps').innerText(), /Approved:/);
      assert.match(await page.locator('#desktopSteps').innerText(), /Freefall: provider openrouter:vision-test; decider openai:decider-test/);
      assert.strictEqual(await page.locator('#desktopSteps .step-approval_decision .by').last().innerText(), 'by dashboard');
      assert.strictEqual(await page.locator('#desktopSteps .step-approval_request .by').count(), 0, 'a request row names no decider yet');

      // A late configured-pair lookup adds no event; the request row must still
      // re-render with the pair once the lookup resolves.
      await page.fill('#desktopTask', 'late pair task');
      await page.click('#desktopStart');
      await page.waitForFunction(() => {
        const rows = [...document.querySelectorAll('#desktopSteps .desktop-step.step-approval_request')];
        return rows.some(r => /send the late report/.test(r.textContent) && !/Freefall:/.test(r.textContent));
      });
      for (let i = 0; i < 100 && !uiPairResolve; i++) await page.waitForTimeout(20);
      assert.ok(uiPairResolve, 'the configured pair lookup started');
      const resolvePair = uiPairResolve;
      uiPairResolve = null;
      resolvePair({ provider: 'late:vision', decider: 'late-decider' });
      await page.waitForFunction(() => {
        const row = [...document.querySelectorAll('#desktopSteps .desktop-step.step-approval_request')]
          .find(r => /send the late report/.test(r.textContent));
        return row && /Freefall: provider late:vision; decider late-decider/.test(row.textContent);
      });
      await page.locator('#desktopApprovals button', { hasText: /^Approve$/ }).click();
      await page.locator('#desktopApprovals button', { hasText: 'Really approve?' }).click();
      await page.waitForFunction(() => /Finished late-pair task/.test(document.querySelector('#desktopSummary').textContent));
      const lateSteps = await page.locator('#desktopSteps').innerText();
      assert.match(lateSteps, /Freefall: provider late:vision; decider late-decider/);
      assert.match(lateSteps, /Approved: Freefall asks before: send the late report/);
      assert.match(lateSteps, /by dashboard/);

      // Clear finished history: two clicks, the message reports the count, and
      // the button disappears once no finished session remains.
      await page.locator('#desktopHistoryActions button', { hasText: 'Clear finished' }).waitFor();
      await page.locator('#desktopHistoryActions button', { hasText: 'Clear finished' }).click();
      assert.strictEqual(await page.locator('#desktopHistoryActions button').innerText(), 'Really clear?');
      await page.locator('#desktopHistoryActions button', { hasText: 'Really clear?' }).click();
      await page.waitForFunction(() => /Cleared \d+ finished desktop session/.test(document.querySelector('#desktopResult').textContent));
      await page.waitForFunction(() => {
        const list = document.querySelector('#desktopList').textContent;
        return !/approval ui task|late pair task/.test(list);
      });
      assert.strictEqual(await page.locator('#desktopHistoryActions button').count(), 0, 'the clear button disappears when no finished session is left');
      await page.waitForFunction(() => document.querySelector('#desktopPanel').classList.contains('hidden'));
      assert.deepStrictEqual(errors, []);
    } finally {
      await browser.close();
    }
  });
});

describe('CLI: new commands and backward compatibility', () => {
  const CLI = path.join(__dirname, '..', 'bin', 'cli.js');
  const danavam = args => {
    const r = spawnSync(process.execPath, [CLI, ...args], { env: { ...env, FORCE_COLOR: '0', NO_COLOR: '1', NODE_TEST_CONTEXT: '1' }, encoding: 'utf8', timeout: 60000, input: '' });
    return { code: r.status, out: (r.stdout || '') + (r.stderr || '') };
  };

  it('keeps every existing top-level command and adds the new ones', () => {
    const help = danavam(['--help']).out;
    for (const cmd of ['setup', 'ask', 'chat', 'proxy', 'executor', 'team', 'doctor', 'task', 'agents', 'qa', 'center', 'schedule']) {
      assert.match(help, new RegExp(`\\n\\s+${cmd}\\b`), cmd);
    }
  });

  it('lists tasks and agents as JSON and explains unknown tasks cleanly', () => {
    const t = tasks.create({ objective: 'cli visible', workingDir: project });
    const list = JSON.parse(danavam(['task', 'list', '--json']).out);
    assert.ok(list.some(x => x.id === t.id));
    const agents = JSON.parse(danavam(['agents', '--json']).out);
    assert.strictEqual(agents.length, 12);
    const missing = danavam(['task', 'status', 'nope00']);
    assert.strictEqual(missing.code, 1);
    assert.match(missing.out, /No task "nope00"/);
    assert.ok(!/Unexpected error/.test(missing.out));
  });

  it('validates task options before creating anything', () => {
    const before = tasks.ids().length;
    assert.match(danavam(['task', 'run', 'x', '--allow', 'everything', '-d', project]).out, /Unknown approval category/);
    assert.match(danavam(['task', 'run', 'x', '--effort', 'max', '-d', project]).out, /--effort must be/);
    assert.match(danavam(['task', 'run', 'x', '--unattended', '--approve-plan', '-d', project]).out, /cannot wait for plan approval/);
    assert.match(danavam(['task', 'run', 'x', '--unattended', '--auto-approve', '-d', project]).out, /pick one/);
    assert.match(danavam(['task', 'run', 'x', '--auto-approve', '--approve-plan', '-d', project]).out, /cannot be combined/);
    assert.strictEqual(tasks.ids().length, before);
  });

  it('a worker does not start a queued task that was paused before it got going', () => {
    const t = tasks.create({ objective: 'paused early', workingDir: project });
    t.transition(STATES.PAUSED, 'paused from the dashboard');
    const r = danavam(['task', 'resume', t.id, '--worker', '--expect-state', 'QUEUED']);
    assert.strictEqual(r.code, 0, r.out);
    assert.match(r.out, /Not starting/);
    assert.strictEqual(t.read().state, STATES.PAUSED);
    assert.ok(!t.events().some(e => e.type === 'run_start' || e.type === 'recovery'));
  });

  it('shows the engineering team alongside the existing presets', () => {
    const out = danavam(['team', 'list']).out;
    for (const name of ['pair', 'review', 'feature', 'debug', 'research', 'full', 'engineering']) assert.match(out, new RegExp(`\\b${name}\\b`));
  });

  it('creates schedules disabled and refuses removal without confirmation when not interactive', () => {
    const add = danavam(['schedule', 'add', '--name', 'nightly', '--cron', '0 2 * * *', '--objective', 'run tests', '-d', project]);
    assert.strictEqual(add.code, 0, add.out);
    assert.match(add.out, /disabled/);
    const s = loadSchedules(env).find(x => x.name === 'nightly');
    assert.strictEqual(s.enabled, false);
    const rm = danavam(['schedule', 'remove', 'nightly']);
    assert.notStrictEqual(rm.code, 0);
    assert.ok(loadSchedules(env).some(x => x.name === 'nightly'), 'not removed without confirmation');
  });
});

void auth;
