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
const { spawnSync } = require('child_process');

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
  const app = createCenterApp({ env, spawnWorker, scheduler: new Scheduler({ env, spawnWorker }), token, port });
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
