/**
 * Unit tests for the autonomous-task platform: persistence, state machine,
 * approvals, redaction, model router, discovery, validation, scheduler,
 * tool registry and the per-agent tool gateway.
 * Run with: node --test test/platform.test.js
 */

const { describe, it, before, after } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const store = require('../lib/atomic-store');
const { TaskStore, STATES, canTransition, TASK_ID } = require('../lib/task-store');
const approvals = require('../lib/approvals');
const { redactText, redactValue, registerSecret } = require('../lib/redact');
const llm = require('../lib/llm');
const { discoverProject, validationCommands } = require('../lib/discovery');
const { classifyFailure, compareWithBaseline } = require('../lib/validation');
const { parseCron, nextCronRun, Scheduler, addSchedule, loadSchedules, ensureSelfImproveSchedule } = require('../lib/scheduler');
const experience = require('../lib/experience');
const registry = require('../lib/tool-registry');
const { ToolGateway } = require('../lib/tool-gateway');
const { ROLES } = require('../lib/agents');
const { extractJson, fitContext } = require('../lib/agent-loop');
const { unifiedDiff } = require('../lib/diff');
const { validatePlan } = require('../lib/orchestrator');
const SmartExecutor = require('../proxy/smart-executor');

let root;
const tmp = name => fs.mkdtempSync(path.join(root, name + '-'));

before(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'danavam-platform-')); });
after(() => { try { fs.rmSync(root, { recursive: true, force: true }); } catch { /* Windows may hold a file briefly */ } });

describe('atomic store', () => {
  it('writes JSON atomically and reads a fallback for missing/corrupt files', () => {
    const dir = tmp('atomic');
    const file = path.join(dir, 'a.json');
    store.writeJsonAtomic(file, { v: 1 });
    assert.deepStrictEqual(store.readJson(file), { v: 1 });
    fs.writeFileSync(file, '{ broken');
    assert.deepStrictEqual(store.readJson(file, { fallback: true }), { fallback: true });
    assert.deepStrictEqual(fs.readdirSync(dir).filter(f => f.includes('.tmp')), []);
  });

  it('skips a JSONL line cut off by a crash', () => {
    const file = path.join(tmp('jsonl'), 'e.jsonl');
    store.appendJsonl(file, { seq: 1 });
    fs.appendFileSync(file, '{"seq":2,"trunc');
    store.appendJsonl(file, { seq: 3 });
    assert.deepStrictEqual(store.readJsonl(file).map(r => r.seq), [1, 3]);
  });

  it('refuses a lock held by a live process and takes over a dead owner\'s lock', () => {
    const lockFile = path.join(tmp('lock'), 'run.lock');
    // A live owner (this test runner's parent is alive; use pid 1-style: our parent pid)
    fs.writeFileSync(lockFile, JSON.stringify({ pid: process.ppid, host: os.hostname(), at: 'x' }));
    assert.throws(() => store.acquireLock(lockFile), e => e.code === 'ELOCKED');
    // A dead owner (a pid that does not exist)
    fs.writeFileSync(lockFile, JSON.stringify({ pid: 2147483000, host: os.hostname(), at: 'y' }));
    const lock = store.acquireLock(lockFile);
    assert.strictEqual(lock.takenOver, true);
    assert.strictEqual(lock.previous.pid, 2147483000);
    lock.release();
    assert.ok(!fs.existsSync(lockFile));
  });
});

describe('task store and state machine', () => {
  let tasks;
  let project;
  before(() => {
    tasks = new TaskStore({ root: tmp('tasks') });
    project = tmp('project');
  });

  it('creates tasks with ids, budgets and a QUEUED state', () => {
    const t = tasks.create({ objective: 'do x', workingDir: project });
    assert.match(t.id, TASK_ID);
    const rec = t.read();
    assert.strictEqual(rec.state, STATES.QUEUED);
    assert.strictEqual(rec.options.budgets.maxRepairAttempts, 3);
    assert.strictEqual(tasks.resolve(t.id.slice(-6)).id, t.id);
  });

  it('enforces valid transitions only', () => {
    const t = tasks.create({ objective: 'transitions', workingDir: project });
    t.transition(STATES.PLANNING);
    t.transition(STATES.RUNNING);
    t.transition(STATES.VERIFYING);
    assert.throws(() => t.transition(STATES.QUEUED), e => e.code === 'EBADSTATE');
    t.transition(STATES.COMPLETED);
    assert.throws(() => t.transition(STATES.RUNNING), e => e.code === 'EBADSTATE');
    t.transition(STATES.QUEUED); // retry
    assert.ok(canTransition('PAUSED', 'RECOVERING'));
    assert.ok(!canTransition('QUEUED', 'COMPLETED'));
    assert.deepStrictEqual(t.read().stateHistory.map(s => s.state), ['QUEUED', 'PLANNING', 'RUNNING', 'VERIFYING', 'COMPLETED', 'QUEUED']);
  });

  it('records redacted events with increasing sequence numbers', () => {
    const t = tasks.create({ objective: 'events', workingDir: project });
    t.event('tool_start', { args: { command: 'curl -H "Authorization: Bearer sk-ant-api03-SECRETSECRETSECRET"', password: 'hunter22' } });
    const events = t.events();
    assert.deepStrictEqual(events.map(e => e.seq), [1, 2]);
    const text = JSON.stringify(events);
    assert.ok(!text.includes('SECRETSECRETSECRET'));
    assert.ok(!text.includes('hunter22'));
    // A fresh handle continues the sequence.
    tasks.open(t.id).event('x');
    assert.strictEqual(tasks.open(t.id).events().pop().seq, 3);
  });

  it('first approval decision wins and later decisions are refused', () => {
    const t = tasks.create({ objective: 'approvals', workingDir: project });
    const req = t.createApproval({ category: 'git-push', summary: 'git push' });
    t.decideApproval(req.id, false, 'cli');
    assert.throws(() => t.decideApproval(req.id, true, 'dashboard'), /already decided/);
    assert.strictEqual(t.readDecision(req.id).approved, false);
    assert.strictEqual(t.listApprovals()[0].status, 'rejected');
  });

  it('confines artifact names to the artifacts folder', () => {
    const t = tasks.create({ objective: 'artifacts', workingDir: project });
    t.writeArtifact('logs/a.log', 'ok');
    assert.ok(fs.existsSync(t.artifactPath('logs/a.log')));
    for (const bad of ['../task.json', '..\\task.json', '/etc/passwd', path.resolve('/', 'x'), 'a/../../b']) {
      assert.throws(() => t.artifactPath(bad), /Invalid artifact/, bad);
    }
  });

  it('detects interrupted tasks (active state, no live owner) and budgets', () => {
    const t = tasks.create({ objective: 'interrupted', workingDir: project, options: { budgets: { maxToolCalls: 2 } } });
    t.transition(STATES.PLANNING);
    assert.ok(tasks.interrupted().some(x => x.id === t.id));
    t.addUsage({ toolCalls: 3 });
    assert.match(t.budgetExceeded(), /tool-call budget/);
    const lock = t.acquireRunLock();
    assert.ok(!tasks.interrupted().some(x => x.id === t.id));
    assert.throws(() => t.acquireRunLock(), e => e.code === 'ELOCKED' || /lock/i.test(e.message));
    lock.release();
  });
});

describe('approval classification', () => {
  const ex = new SmartExecutor({ quiet: true });
  const cats = cmd => approvals.classifyToolCall('system.exec', { command: cmd }, { candidates: ex._guardCandidates(cmd) })?.categories || [];

  it('flags push, publish, deploy, destructive SQL and credentials', () => {
    assert.deepStrictEqual(cats('git push origin main'), ['git-push']);
    assert.deepStrictEqual(cats('cmd /c "git push"'), ['git-push']);
    assert.deepStrictEqual(cats('npm publish'), ['publish']);
    assert.deepStrictEqual(cats('npm run deploy'), ['deploy']);
    assert.deepStrictEqual(cats('psql -c "DROP TABLE users"'), ['database-destructive']);
    assert.deepStrictEqual(cats('gh auth login'), ['credentials']);
    assert.ok(cats('git reset --hard HEAD~1').includes('git-history'));
  });

  it('does not flag ordinary development commands', () => {
    for (const c of ['npm test', 'npm run build', 'git status', 'git commit -m "push the fix"', 'echo deploy', 'git log --oneline']) {
      assert.deepStrictEqual(cats(c), [], c);
    }
  });

  it('flags credential files, CI configs and payment buttons', () => {
    assert.strictEqual(approvals.classifyToolCall('system.write', { path: '.env.production' }).category, 'credentials');
    assert.strictEqual(approvals.classifyToolCall('system.edit', { path: '.github/workflows/ci.yml' }).category, 'deploy');
    assert.strictEqual(approvals.classifyToolCall('browser.click', { selector: 'text=Place order' }).category, 'financial');
    assert.strictEqual(approvals.classifyToolCall('system.write', { path: 'src/app.js' }), null);
  });

  it('engine: deny fails closed, --allow pre-approves, auto approves and records it, queue waits for a decision', async () => {
    const tasks = new TaskStore({ root: tmp('engine') });
    const t = tasks.create({ objective: 'engine', workingDir: tmp('p') });
    const deny = await new approvals.ApprovalEngine({ policy: 'deny', task: t }).request({ category: 'git-push', summary: 'git push' });
    assert.strictEqual(deny.approved, false);
    const allow = await new approvals.ApprovalEngine({ policy: 'deny', allow: ['git-push'], task: t }).request({ category: 'git-push', summary: 'git push' });
    assert.strictEqual(allow.approved, true);
    const auto = await new approvals.ApprovalEngine({ policy: 'auto', task: t }).request({ category: 'deploy', summary: 'vercel --prod' });
    assert.strictEqual(auto.approved, true);
    assert.strictEqual(auto.by, 'auto-approve');
    const recorded = t.listApprovals().find(a => a.id === auto.id);
    assert.strictEqual(recorded.status, 'approved');
    assert.strictEqual(recorded.decidedBy, 'auto-approve');
    const engine = new approvals.ApprovalEngine({ policy: 'queue', task: t, pollMs: 20, timeoutMs: 5000 });
    const pending = engine.request({ category: 'deploy', summary: 'vercel --prod' });
    let req;
    for (let i = 0; i < 100 && !req; i++) { await new Promise(r => setTimeout(r, 20)); req = t.listApprovals({ status: 'pending' })[0]; }
    t.decideApproval(req.id, true, 'test');
    assert.strictEqual((await pending).approved, true);
    const timeout = await new approvals.ApprovalEngine({ policy: 'queue', task: t, pollMs: 10, timeoutMs: 60 }).request({ category: 'deploy', summary: 'x' });
    assert.strictEqual(timeout.approved, false);
    assert.strictEqual(timeout.by, 'timeout');
  });

  it('the executor refuses a risky action unless the handler approves it', async () => {
    const dir = tmp('exec-approve');
    const asked = [];
    const no = new SmartExecutor({ workingDir: dir, quiet: true, approvalHandler: async i => { asked.push(i.category); return false; } });
    await assert.rejects(no.execute('system.write', { path: '.env', content: 'KEY=1' }), e => e.approvalDenied === true);
    assert.ok(!fs.existsSync(path.join(dir, '.env')));
    await assert.rejects(no.execute('system.exec', { command: 'git push origin main' }), e => e.approvalDenied && e.approvalCategory === 'git-push');
    assert.deepStrictEqual(asked, ['credentials', 'git-push']);
    const yes = new SmartExecutor({ workingDir: dir, quiet: true, approvalHandler: async () => true });
    await yes.execute('system.write', { path: '.env', content: 'KEY=1' });
    assert.ok(fs.existsSync(path.join(dir, '.env')));
  });

  it('the HTTP config API cannot loosen security boundaries', () => {
    const ex2 = new SmartExecutor({ quiet: true, allowedCommands: ['npm', 'node'], blockedCommands: ['curl'] });
    assert.throws(() => ex2.updateConfig({ allowOutsideWorkingDir: true }, { source: 'api' }), /cannot be loosened/);
    assert.throws(() => ex2.updateConfig({ allowedCommands: ['*'] }, { source: 'api' }), /allowedCommands/);
    assert.throws(() => ex2.updateConfig({ blockedCommands: [] }, { source: 'api' }), /blockedCommands/);
    ex2.updateConfig({ allowedCommands: ['npm'], blockedCommands: ['curl', 'wget'] }, { source: 'api' }); // tightening is fine
    ex2.updateConfig({ allowOutsideWorkingDir: true }); // the local config file may
    assert.strictEqual(ex2.userConfig.allowOutsideWorkingDir, true);
  });
});

describe('secret redaction', () => {
  it('masks key formats, labelled values, registered secrets and secret fields', () => {
    registerSecret('my-very-private-value-123');
    const text = redactText('nvapi-abcdefghijklmnopqrstuvwxyz0123 sk-or-v1-0123456789abcdef0123 token=abcd1234efgh password: hunter22 my-very-private-value-123');
    for (const leaked of ['nvapi-abcdefghij', 'sk-or-v1-0123', 'abcd1234efgh', 'hunter22', 'my-very-private-value-123']) assert.ok(!text.includes(leaked), leaked);
    const v = redactValue({ apiKey: 'x', nested: { authorization: 'Bearer y' }, ok: 'fine' });
    assert.strictEqual(v.ok, 'fine');
    assert.notStrictEqual(v.apiKey, 'x');
  });
});

describe('model router', () => {
  const ok = body => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
  const answer = (content, extra = {}) => ok({ choices: [{ message: { role: 'assistant', content, ...extra }, finish_reason: 'stop' }], usage: { prompt_tokens: 5, completion_tokens: 2 } });
  const keyReader = p => (p === 'nvidia' ? 'nvapi-unit-test-key-000000000000' : p === 'openai' ? 'sk-unit-test-key-0000000000000000' : null);
  const env = () => ({ DANAVAM_HOME: tmp('llm-home') });

  it('knows Groq: OpenAI-compatible endpoint, default model and gpt-oss capabilities', () => {
    assert.strictEqual(llm.PROVIDERS.groq.url, 'https://api.groq.com/openai/v1/chat/completions');
    assert.strictEqual(llm.PROVIDERS.groq.defaultModel, 'openai/gpt-oss-120b');
    assert.deepStrictEqual(llm.parseModelRef('groq:openai/gpt-oss-120b'), { provider: 'groq', model: 'openai/gpt-oss-120b' });
    assert.deepStrictEqual(llm.parseModelRef('groq'), { provider: 'groq', model: 'openai/gpt-oss-120b' });
    const router = new llm.ModelRouter({ env: env(), keyReader, fetchImpl: async () => answer('x') });
    const caps = router.caps('groq', 'openai/gpt-oss-120b');
    assert.strictEqual(caps.tools, true);
    assert.strictEqual(caps.contextWindow, 131072);
  });

  it('classifies provider errors', () => {
    const c = (status, body) => llm.classifyProviderError({ status, body, provider: 'openai', model: 'm' }).errorClass;
    assert.strictEqual(c(401, ''), 'auth');
    assert.strictEqual(c(429, ''), 'rate_limit');
    assert.strictEqual(c(400, 'This model\'s maximum context length is 8192 tokens'), 'context_length');
    assert.strictEqual(c(400, '{"error":"tools are not supported for this model"}'), 'tools_unsupported');
    assert.strictEqual(c(404, ''), 'not_found');
    assert.strictEqual(c(503, ''), 'server');
    assert.strictEqual(llm.classifyProviderError({ error: Object.assign(new Error('x'), { cause: { code: 'ECONNREFUSED' } }) }).errorClass, 'network');
  });

  it('retries a rate limit, then falls back to the next provider; keys never leak', async () => {
    const urls = [];
    let n = 0;
    const fetchImpl = async (url, init) => {
      urls.push(url);
      assert.match(init.headers.Authorization, /^Bearer /);
      n++;
      if (url.includes('nvidia')) return new Response(JSON.stringify({ error: 'echo nvapi-unit-test-key-000000000000' }), { status: n === 1 ? 429 : 500 });
      return answer('hello from openai');
    };
    const router = new llm.ModelRouter({ env: env(), fetchImpl, keyReader, maxRetries: 1, baseDelayMs: 1, maxDelayMs: 5 });
    const events = [];
    const r = await router.chat({ candidates: [{ provider: 'nvidia', model: 'a' }, { provider: 'openai', model: 'gpt-4o' }], messages: [{ role: 'user', content: 'hi' }], onEvent: e => events.push(e) });
    assert.strictEqual(r.provider, 'openai');
    assert.strictEqual(r.message.content, 'hello from openai');
    assert.strictEqual(urls.filter(u => u.includes('nvidia')).length, 2);
    assert.ok(!JSON.stringify(events).includes('nvapi-unit-test-key'));
  });

  it('does not retry auth errors and reports no provider without keys', async () => {
    let calls = 0;
    const router = new llm.ModelRouter({ env: env(), fetchImpl: async () => { calls++; return new Response('{}', { status: 401 }); }, keyReader, maxRetries: 3, baseDelayMs: 1 });
    await assert.rejects(router.chat({ candidates: [{ provider: 'nvidia', model: 'a' }], messages: [{ role: 'user', content: 'x' }] }), e => e.errorClass === 'auth');
    assert.strictEqual(calls, 1);
    const none = new llm.ModelRouter({ env: env(), fetchImpl: async () => answer('x'), keyReader: () => null });
    await assert.rejects(none.chat({ candidates: none.defaultCandidates(), messages: [{ role: 'user', content: 'x' }] }), e => e.errorClass === 'no_provider');
  });

  it('maps sanitised tool names back and learns that a model has no tool support', async () => {
    const e = env();
    let sentTools;
    const router = new llm.ModelRouter({
      env: e, keyReader, baseDelayMs: 1,
      fetchImpl: async (url, init) => {
        sentTools = JSON.parse(init.body).tools;
        return answer(null, { tool_calls: [{ id: 'c1', type: 'function', function: { name: 'system_read', arguments: '{"path":"a"}' } }] });
      }
    });
    const r = await router.chat({ candidates: [{ provider: 'openai', model: 'gpt-4o' }], messages: [{ role: 'user', content: 'x' }], tools: [{ name: 'system.read', description: 'read', parameters: { type: 'object', properties: {} } }] });
    assert.strictEqual(sentTools[0].function.name, 'system_read');
    assert.strictEqual(r.message.tool_calls[0].function.name, 'system.read');
    const failing = new llm.ModelRouter({ env: e, keyReader, maxRetries: 0, fetchImpl: async () => new Response('{"error":{"message":"tool use is not supported by this model"}}', { status: 400 }) });
    await assert.rejects(failing.chat({ candidates: [{ provider: 'openai', model: 'tiny-model' }], messages: [{ role: 'user', content: 'x' }], tools: [{ name: 't', parameters: {} }] }));
    assert.strictEqual(failing.caps('openai', 'tiny-model').tools, false);
    assert.strictEqual(failing.caps('openai', 'tiny-model').source, 'learned');
  });

  it('converts OpenAI-format conversations to the Anthropic Messages API and back', () => {
    const map = new Map();
    const body = llm.anthropicBody({
      model: 'claude-x', maxTokens: 100, temperature: 0.2,
      messages: [
        { role: 'system', content: 'sys' },
        { role: 'user', content: 'hi' },
        { role: 'assistant', content: null, tool_calls: [{ id: 't1', function: { name: 'system.read', arguments: '{"path":"a"}' } }] },
        { role: 'tool', tool_call_id: 't1', content: '{"content":"x"}' }
      ],
      tools: [{ name: 'system.read', parameters: { type: 'object', properties: {} } }]
    }, map);
    assert.strictEqual(body.system, 'sys');
    assert.deepStrictEqual(body.messages.map(m => m.role), ['user', 'assistant', 'user']);
    assert.strictEqual(body.messages[1].content[0].name, 'system_read');
    assert.strictEqual(body.messages[2].content[0].type, 'tool_result');
    const back = llm.fromAnthropic({ content: [{ type: 'text', text: 'ok' }, { type: 'tool_use', id: 'u', name: 'system_read', input: { path: 'b' } }], stop_reason: 'tool_use', usage: { input_tokens: 3, output_tokens: 4 } }, map);
    assert.strictEqual(back.message.tool_calls[0].function.name, 'system.read');
    assert.strictEqual(back.finishReason, 'tool_calls');
  });

  it('reports visual analysis as not performed without a vision model', async () => {
    const router = new llm.ModelRouter({ env: env(), keyReader, fetchImpl: async () => answer('x') });
    const r = await router.analyzeImage({ candidates: [{ provider: 'nvidia', model: 'nvidia/nemotron-3.5-lightning-30b-a3b' }], image: Buffer.from('png'), prompt: 'x' });
    assert.strictEqual(r.performed, false);
    assert.match(r.reason, /No configured model accepts images/);
  });
});

describe('project discovery', () => {
  const make = (files) => {
    const dir = tmp('disc');
    for (const [name, content] of Object.entries(files)) {
      fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
      fs.writeFileSync(path.join(dir, name), typeof content === 'string' ? content : JSON.stringify(content));
    }
    return dir;
  };
  const names = d => d.frameworks.map(f => f.name);

  it('detects Vue 2, Vue 3, React, Angular and Express projects and their scripts', async () => {
    const vue2 = await discoverProject(make({ 'package.json': { dependencies: { vue: '^2.7.0' }, scripts: { serve: 'vue-cli-service serve', lint: 'eslint .' } }, 'src/router/index.js': "const routes = [{ path: '/about' }]" }), { git: false });
    assert.ok(names(vue2).includes('Vue 2'));
    assert.ok(vue2.routes.ui.some(r => r.path === '/about'));
    assert.strictEqual(vue2.commands.dev.command, 'npm run serve');
    const vue3 = await discoverProject(make({ 'package.json': { dependencies: { vue: '^3.4.0' }, devDependencies: { vite: '^5' }, scripts: { dev: 'vite', build: 'vite build', test: 'vitest run' } } }), { git: false });
    assert.ok(names(vue3).includes('Vue 3'));
    assert.deepStrictEqual(vue3.commands.validation.map(c => c.id), ['test', 'build']);
    const react = await discoverProject(make({ 'package.json': { dependencies: { react: '18', 'react-router-dom': '6' }, scripts: { start: 'react-scripts start', test: 'echo "Error: no test specified" && exit 1' } }, 'src/App.jsx': '<Route path="/login" element={<Login/>} />' }), { git: false });
    assert.ok(names(react).includes('React'));
    assert.ok(react.routes.ui.some(r => r.path === '/login'));
    assert.ok(!react.commands.validation.some(c => c.kind === 'test'), 'the npm placeholder test script is not a test');
    const ng = await discoverProject(make({ 'package.json': { dependencies: { '@angular/core': '17' } }, 'src/app/app.routes.ts': "export const routes = [{ path: 'home', component: X }]" }), { git: false });
    assert.ok(names(ng).includes('Angular'));
    const api = await discoverProject(make({ 'package.json': { dependencies: { express: '4' }, scripts: { start: 'node server.js' } }, 'server.js': "app.get('/api/users', h); router.post('/api/login', h)" }), { git: false });
    assert.deepStrictEqual(api.routes.endpoints.map(e => `${e.method} ${e.path}`).sort(), ['GET /api/users', 'POST /api/login']);
  });

  it('detects Flask, Django, WordPress and static sites without inventing commands', async () => {
    const flask = await discoverProject(make({ 'requirements.txt': 'flask==3.0\npytest', 'app.py': "@app.route('/items', methods=['GET','POST'])\ndef items(): pass" }), { git: false });
    assert.ok(names(flask).includes('Flask'));
    assert.ok(flask.commands.validation.some(c => c.command === 'python -m pytest -q'));
    assert.ok(flask.routes.endpoints.some(e => e.path === '/items' && e.method === 'POST'));
    const django = await discoverProject(make({ 'manage.py': '', 'requirements.txt': 'Django>=5', 'shop/urls.py': "urlpatterns = [path('cart/', view)]" }), { git: false });
    assert.ok(names(django).includes('Django'));
    assert.ok(django.commands.validation.some(c => c.command === 'python manage.py test'));
    const wp = await discoverProject(make({ 'wp-content/themes/x/style.css': '/* Theme Name: X */', 'index.php': '<?php' }), { git: false });
    assert.ok(names(wp).includes('WordPress'));
    const site = await discoverProject(make({ 'index.html': '<h1>x</h1>', 'about.html': '' }), { git: false });
    assert.ok(names(site).includes('Static HTML/CSS/JavaScript'));
    assert.deepStrictEqual(site.commands.validation, []);
    assert.strictEqual(site.commands.dev.static, true);
  });

  it('never reads .env values (only names from the example file)', async () => {
    const d = await discoverProject(make({ '.env': 'SECRET=topsecretvalue', '.env.example': 'API_KEY=\nDB_URL=' }), { git: false });
    assert.deepStrictEqual(d.env.exampleKeys, ['API_KEY', 'DB_URL']);
    assert.ok(!JSON.stringify(d).includes('topsecretvalue'));
  });
});

describe('validation helpers', () => {
  it('classifies failures and compares with the baseline', () => {
    assert.strictEqual(classifyFailure({ stderr: "Error: Cannot find module 'x'" }), 'missing-dependency');
    assert.strictEqual(classifyFailure({ stdout: 'src/a.ts(3,1): error TS2304: Cannot find name' }), 'type');
    assert.strictEqual(classifyFailure({ stdout: 'not ok 1 - adds\n# fail 1' }), 'test-failure');
    assert.strictEqual(classifyFailure({ timedOut: true }), 'timeout');
    const cmp = compareWithBaseline(
      { results: [{ id: 'test', ok: true, required: true }, { id: 'lint', ok: false, required: true }] },
      { results: [{ id: 'test', ok: false, required: true, command: 'npm test' }, { id: 'lint', ok: false, required: true, command: 'npm run lint' }] }
    );
    assert.deepStrictEqual(cmp.regressions.map(r => r.id), ['test']);
    assert.deepStrictEqual(cmp.stillFailing.map(r => r.id), ['lint']);
  });
});

describe('scheduler', () => {
  it('parses cron expressions and finds the next local-time run', () => {
    const from = new Date(2026, 0, 5, 8, 30); // Monday 08:30 local
    assert.deepStrictEqual(nextCronRun('0 9 * * 1-5', from), new Date(2026, 0, 5, 9, 0));
    assert.deepStrictEqual(nextCronRun('*/15 * * * *', from), new Date(2026, 0, 5, 8, 45));
    assert.deepStrictEqual(nextCronRun('0 0 1 * *', from), new Date(2026, 1, 1, 0, 0));
    assert.deepStrictEqual(nextCronRun('0 10 * * sat', from), new Date(2026, 0, 10, 10, 0));
    assert.throws(() => parseCron('61 * * * *'), /out of range/);
    assert.throws(() => parseCron('* * *'), /5 fields/);
  });

  it('schedules start disabled; enabled cron schedules fire once and never overlap', async () => {
    const home = tmp('sched-home');
    const env = { DANAVAM_HOME: home };
    const project = tmp('sched-project');
    const s = addSchedule({ name: 'n', objective: 'o', workingDir: project, trigger: { type: 'interval', everyMinutes: 1 } }, env);
    assert.strictEqual(s.enabled, false);
    const started = [];
    const scheduler = new Scheduler({ env, spawnWorker: h => { started.push(h.id); return { pid: 0 }; } });
    await scheduler.tick(new Date(Date.now() + 5 * 60000));
    assert.strictEqual(started.length, 0, 'disabled schedules never run');
    const list = loadSchedules(env);
    list[0].enabled = true;
    require('../lib/scheduler').saveSchedules(list, env);
    await scheduler.tick(new Date(Date.now() + 5 * 60000));
    assert.strictEqual(started.length, 1);
    // The previous run is still QUEUED (no worker really ran): no second run.
    await scheduler.tick(new Date(Date.now() + 10 * 60000));
    assert.strictEqual(started.length, 1);
    const task = new TaskStore({ root: path.join(home, 'tasks') }).open(started[0]);
    assert.strictEqual(task.read().options.approvalPolicy, 'deny', 'scheduled runs are unattended');
  });

  it('self-improvement schedules build the objective at fire time and skip when nothing stands out', async () => {
    const home = tmp('self-home');
    const env = { DANAVAM_HOME: home, DANAVAM_EXPERIENCE: '1' };
    const project = tmp('self-project');
    experience.clear(env);
    for (let i = 0; i < 6; i++) experience.record({ type: 'tabs', opened: 1 }, env);

    const schedule = ensureSelfImproveSchedule({ workingDir: project, cron: '0 9 * * 1', enabled: true, approvalPolicy: 'queue' }, env);
    assert.strictEqual(schedule.trigger.selfImprove, true);
    assert.strictEqual(schedule.trigger.cron, '0 9 * * 1');
    assert.strictEqual(schedule.task.options.approvalPolicy, 'queue');

    const started = [];
    const scheduler = new Scheduler({ env, spawnWorker: handle => { started.push(handle.id); return { pid: 0 }; } });
    const later = new Date(Date.now() + 8 * 24 * 60 * 60 * 1000);
    await scheduler.tick(later);
    assert.strictEqual(started.length, 1);
    const task = new TaskStore({ root: path.join(home, 'tasks') }).open(started[0]);
    const read = task.read();
    assert.match(read.objective, /Reuse the current tab/);
    assert.match(read.title, /self-improve/);
    assert.strictEqual(read.options.approvalPolicy, 'queue');

    // A schedule with no clear signal starts nothing and waits for the next slot.
    experience.clear(env);
    addSchedule({
      name: 'self-empty',
      objective: 'Improve Danavam (generated at run time)',
      workingDir: project,
      trigger: { type: 'cron', cron: '0 9 * * 1', selfImprove: true },
      options: { approvalPolicy: 'queue' },
      enabled: true
    }, env);
    await scheduler.tick(later);
    assert.strictEqual(started.length, 1, 'no task without a suggestion');

    // Disabling only changes an existing schedule.
    const off = ensureSelfImproveSchedule({ enabled: false }, env);
    assert.strictEqual(off.enabled, false);
    assert.strictEqual(ensureSelfImproveSchedule({ enabled: false }, { DANAVAM_HOME: tmp('self-empty-home') }), null);
  });
});

describe('tool registry and agents', () => {
  it('describes every executor tool with risk, permissions and schemas', () => {
    const tools = registry.listTools({ playwright: false });
    assert.strictEqual(tools.length, SmartExecutor.TOOL_DEFINITIONS.length);
    for (const t of tools) {
      assert.ok(t.permissions.length && t.risk && t.timeoutMs && t.inputSchema && t.outputSchema, t.name);
      assert.strictEqual(t.available, t.category === 'system');
    }
    assert.strictEqual(registry.isIdempotentCall('system.write', { append: true }), false);
    assert.strictEqual(registry.isIdempotentCall('system.read', {}), true);
  });

  it('has twelve roles; reviewers cannot write files', () => {
    assert.strictEqual(Object.keys(ROLES).length, 12);
    for (const id of ['reviewer', 'security', 'performance', 'qa', 'analyst']) {
      const names = registry.toolsForPermissions(ROLES[id].permissions).map(t => t.name);
      assert.ok(!names.includes('system.write') && !names.includes('system.edit'), id);
    }
  });
});

describe('tool gateway (per-agent enforcement)', () => {
  let tasks;
  let project;
  let gateway;
  let task;
  before(() => {
    tasks = new TaskStore({ root: tmp('gw-tasks') });
    project = tmp('gw-project');
    fs.writeFileSync(path.join(project, 'app.js'), 'const a = 1;\n// user edit in progress\n');
    fs.mkdirSync(path.join(project, 'docs'));
    task = tasks.create({ objective: 'gateway', workingDir: project });
    const executor = new SmartExecutor({ workingDir: project, quiet: true, approvalHandler: async () => false });
    gateway = new ToolGateway({ executor, task, workingDir: project, dirtyFiles: ['app.js'], validationCommands: ['npm test'] });
  });

  it('refuses tools outside an agent\'s permissions', async () => {
    const r = await gateway.call(ROLES.reviewer, 'system.write', { path: 'x.js', content: 'x' });
    assert.strictEqual(r.ok, false);
    assert.strictEqual(r.kind, 'permission');
    assert.ok(!fs.existsSync(path.join(project, 'x.js')));
  });

  it('read-only roles run inspection commands only, without chaining', async () => {
    const ok = await gateway.call(ROLES.reviewer, 'system.exec', { command: 'node --version' });
    assert.strictEqual(ok.ok, true, ok.content);
    for (const cmd of ['node -e "require(\'fs\').writeFileSync(\'p\',\'x\')"', 'git status; del app.js', 'git diff --output=evil.txt', 'npm install left-pad', 'npm audit fix']) {
      const r = await gateway.call(ROLES.reviewer, 'system.exec', { command: cmd });
      assert.strictEqual(r.kind, 'permission', cmd);
    }
    // Inspection commands cannot read outside the project folder either.
    for (const cmd of ['cat ../secret.txt', 'type C:\\Windows\\win.ini', 'cat /etc/passwd', 'Get-Content $env:USERPROFILE\\.ssh\\id_rsa', 'type %USERPROFILE%\\x', 'cat ~/.ssh/id_rsa', 'git show HEAD:../x']) {
      const r = await gateway.call(ROLES.reviewer, 'system.exec', { command: cmd });
      assert.strictEqual(r.kind, 'permission', cmd);
      assert.match(r.content, /confined to the project folder/, cmd);
    }
    for (const cmd of ['git log --oneline -3', 'cat app.js', 'git diff HEAD~1..HEAD']) {
      assert.notStrictEqual((await gateway.call(ROLES.reviewer, 'system.exec', { command: cmd })).kind, 'permission', cmd);
    }
    // QA may run the project's declared validation commands
    assert.notStrictEqual((await gateway.call(ROLES.qa, 'system.exec', { command: 'npm test', timeout: 1000 })).kind, 'permission');
  });

  it('confines the documentation agent to docs and never writes into .git', async () => {
    assert.strictEqual((await gateway.call(ROLES.docs, 'system.write', { path: 'app.js', content: 'x' })).kind, 'permission');
    assert.strictEqual((await gateway.call(ROLES.docs, 'system.write', { path: 'docs/usage.md', content: '# Usage\n' })).ok, true);
    assert.strictEqual((await gateway.call(ROLES.developer, 'system.write', { path: '.git/config', content: 'x' })).kind, 'permission');
  });

  it('backs up a file before the first change and flags the user\'s uncommitted work', async () => {
    const r = await gateway.call(ROLES.developer, 'system.edit', { path: 'app.js', oldText: 'const a = 1;', newText: 'const a = 2;' });
    assert.strictEqual(r.ok, true, r.content);
    const change = task.read().changes['app.js'];
    assert.strictEqual(change.dirtyBefore, true);
    assert.strictEqual(fs.readFileSync(task.artifactPath(change.backup), 'utf8'), 'const a = 1;\n// user edit in progress\n');
    assert.match(fs.readFileSync(path.join(project, 'app.js'), 'utf8'), /user edit in progress/);
    assert.ok(task.events({ type: 'protected_file' }).length === 1);
  });

  it('routes deletes in a task through the approval engine (refused when unattended)', async () => {
    const { createTaskExecutor } = require('../lib/tool-gateway');
    const dir = tmp('gw-delete');
    fs.writeFileSync(path.join(dir, 'scratch.txt'), 'keep me');
    const t = tasks.create({ objective: 'delete', workingDir: dir });
    const engine = new approvals.ApprovalEngine({ policy: 'deny', task: t });
    const executor = createTaskExecutor({ task: t, workingDir: dir, approvals: engine, env: { DANAVAM_HOME: tmp('gw-delete-home') } });
    const gw = new ToolGateway({ executor, task: t, workingDir: dir });
    const cmd = process.platform === 'win32' ? 'Remove-Item scratch.txt' : 'rm scratch.txt';
    const r = await gw.call(ROLES.developer, 'system.exec', { command: cmd });
    assert.notStrictEqual(r.ok, true, r.content);
    assert.ok(fs.existsSync(path.join(dir, 'scratch.txt')), 'the file was not deleted');
    const decision = t.events({ type: 'approval_decision' })[0];
    assert.strictEqual(decision.data.category, 'delete');
    assert.strictEqual(decision.data.status, 'rejected');
  });

  it('hides Danavam\'s own keys and tokens from the project\'s commands', async () => {
    const { createTaskExecutor } = require('../lib/tool-gateway');
    const dir = tmp('gw-env');
    const saved = { ...process.env };
    process.env.NVIDIA_API_KEY = 'nvapi-env-test-0000000000000000';
    process.env.DANAVAM_PROXY_TOKEN = 'proxy-token-env-test-000000';
    process.env.MY_COPY_OF_KEY = 'registered-secret-env-test-0000';
    process.env.PROJECT_SETTING = 'visible-value';
    registerSecret('registered-secret-env-test-0000');
    try {
      const t = tasks.create({ objective: 'env', workingDir: dir });
      const engine = new approvals.ApprovalEngine({ policy: 'deny', task: t });
      const executor = createTaskExecutor({ task: t, workingDir: dir, approvals: engine, env: { DANAVAM_HOME: tmp('gw-env-home') } });
      const script = "console.log(JSON.stringify(['NVIDIA_API_KEY','DANAVAM_PROXY_TOKEN','MY_COPY_OF_KEY','PROJECT_SETTING'].map(k => process.env[k] || null)))";
      fs.writeFileSync(path.join(dir, 'env.js'), script);
      const r = await executor.execute('system.exec', { command: 'node env.js' }, { sessionId: 's' });
      assert.deepStrictEqual(JSON.parse(r.stdout.trim()), [null, null, null, 'visible-value']);
      // The interactive proxy executor keeps its existing behaviour.
      const plain = new SmartExecutor({ workingDir: dir, quiet: true });
      const p = await plain.execute('system.exec', { command: 'node env.js' }, { sessionId: 's' });
      assert.strictEqual(JSON.parse(p.stdout.trim())[3], 'visible-value');
    } finally {
      for (const k of ['NVIDIA_API_KEY', 'DANAVAM_PROXY_TOKEN', 'MY_COPY_OF_KEY', 'PROJECT_SETTING']) {
        if (k in saved) process.env[k] = saved[k]; else delete process.env[k];
      }
    }
  });

  it('turns approval refusals into a tool result the agent can read', async () => {
    const r = await gateway.call(ROLES.developer, 'system.exec', { command: 'git push origin main' });
    assert.strictEqual(r.kind, 'approval-denied');
    assert.match(r.content, /did NOT approve/);
    const journal = task.events({ type: 'tool_start,tool_end' });
    assert.ok(journal.length >= 2 && journal.every(e => e.agent));
  });
});

describe('agent helpers', () => {
  it('extracts JSON from fenced, bare and chatty replies', () => {
    assert.deepStrictEqual(extractJson('```json\n{"a":1}\n```'), { a: 1 });
    assert.deepStrictEqual(extractJson('Here: {"a":{"b":"}"}} done.'), { a: { b: '}' } });
    assert.strictEqual(extractJson('no json'), null);
  });

  it('fits long conversations without splitting tool calls from results', () => {
    const msgs = [{ role: 'system', content: 's' }, { role: 'user', content: 'u' }];
    for (let i = 0; i < 40; i++) {
      msgs.push({ role: 'assistant', content: null, tool_calls: [{ id: 'c' + i, function: { name: 'system.read', arguments: '{}' } }] });
      msgs.push({ role: 'tool', tool_call_id: 'c' + i, content: 'x'.repeat(5000) });
    }
    const fitted = fitContext(msgs, 8000);
    assert.ok(fitted.length < msgs.length);
    const firstAfterNote = fitted[3];
    assert.notStrictEqual(firstAfterNote.role, 'tool', 'a tool result never starts the kept history');
  });

  it('shortens a huge pasted task or system prompt instead of failing the request', () => {
    const msgs = [
      { role: 'system', content: 'S'.repeat(50000) },
      { role: 'user', content: 'U'.repeat(50000) }
    ];
    const fitted = fitContext(msgs, 2000);
    assert.strictEqual(fitted[0].role, 'system');
    assert.ok(fitted[0].content.length < 50000, 'the system prompt should be shortened');
    const task = fitted.find(m => m.content.startsWith('U'));
    assert.ok(task, 'the original task should still be there');
    assert.ok(task.content.length < 50000, 'the original task should be shortened');
    const { estimateTokens } = require('../lib/agent-loop');
    assert.ok(estimateTokens(fitted) <= 2000, 'the fitted request should fit the budget');
  });

  it('validates plans: unknown deps and cycles are errors; order is topological', () => {
    const good = validatePlan({ summary: 's', acceptanceCriteria: [{ id: 'AC1', text: 't' }], steps: [{ id: 'S2', title: 'b', dependsOn: ['S1'] }, { id: 'S1', title: 'a' }] });
    assert.deepStrictEqual(good.errors, []);
    assert.deepStrictEqual(good.plan.steps.map(s => s.id), ['S1', 'S2']);
    assert.ok(validatePlan({ acceptanceCriteria: ['x'], steps: [{ id: 'A', dependsOn: ['B'] }, { id: 'B', dependsOn: ['A'] }] }).errors.some(e => /cycle/.test(e)));
    assert.ok(validatePlan({ acceptanceCriteria: ['x'], steps: [{ id: 'A', dependsOn: ['Z'] }] }).errors.some(e => /unknown step Z/.test(e)));
  });

  it('produces unified diffs', () => {
    const d = unifiedDiff('a\nb\nc\n', 'a\nB\nc\nd\n', { oldName: 'a/f', newName: 'b/f' });
    assert.strictEqual(d.added, 2);
    assert.strictEqual(d.removed, 1);
    assert.match(d.text, /^--- a\/f\n\+\+\+ b\/f\n@@ -1,3 \+1,4 @@/);
  });
});
