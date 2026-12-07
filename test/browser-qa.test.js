/**
 * Test B: real-browser QA (Playwright). Starts real apps, loads real pages,
 * reads real console and network events, takes real screenshots.
 * Run with: DANAVAM_SLOW_TESTS=1 node --test test/browser-qa.test.js
 * (Skipped by default in fast test suite)
 */

const { describe, it, before, after } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { runQaCommand } = require('../lib/qa-cli');
const { ModelRouter } = require('../lib/llm');
const SmartExecutor = require('../proxy/smart-executor');
const processControl = require('../proxy/process-control');

// C060: Slow browser tests only run when DANAVAM_SLOW_TESTS=1
if (!process.env.DANAVAM_SLOW_TESTS) {
  console.log('Skipping slow browser-qa tests (set DANAVAM_SLOW_TESTS=1 to run)');
  process.exit(0);
}

let root;
let env;
let hasBrowser = false;

before(async () => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'danavam-qa-'));
  env = { ...process.env, DANAVAM_HOME: path.join(root, 'home') };
  hasBrowser = (await new SmartExecutor({ quiet: true }).detectCapabilities()).playwright;
});
after(() => { try { fs.rmSync(root, { recursive: true, force: true }); } catch { /* busy */ } });

const noModels = () => new ModelRouter({ env, keyReader: () => null, fetchImpl: async () => { throw new Error('no network in tests'); } });
const isPng = file => fs.readFileSync(file).subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));

function staticSite() {
  const dir = fs.mkdtempSync(path.join(root, 'site-'));
  fs.writeFileSync(path.join(dir, 'index.html'), '<!doctype html><html><head><title>Home</title><meta name="viewport" content="width=device-width"></head><body><h1>Welcome home</h1><p>This page is fine and has enough text to not be blank.</p><a href="about.html">About</a><img src="missing.png" alt="x"></body></html>');
  fs.writeFileSync(path.join(dir, 'about.html'), '<!doctype html><html><head><title>About</title><meta name="viewport" content="width=device-width"></head><body><h1>About us</h1><div style="width:1400px">A very wide banner that overflows phones</div><script>window.boom.explode();</script></body></html>');
  return dir;
}

function nodeApp() {
  const dir = fs.mkdtempSync(path.join(root, 'app-'));
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'qa-app', version: '1.0.0', private: true, dependencies: { express: '*' }, scripts: { start: 'node server.js' } }));
  fs.mkdirSync(path.join(dir, 'public'));
  fs.writeFileSync(path.join(dir, 'public', 'index.html'), '<!doctype html><html><head><title>Shop</title></head><body><h1>Shop</h1><p id="items">loading</p><script>fetch("/api/items").then(r=>r.json()).then(d=>{document.getElementById("items").textContent=d.items.join(", ")});fetch("/api/broken");</script></body></html>');
  fs.writeFileSync(path.join(dir, 'server.js'), [
    "const http = require('http'); const fs = require('fs'); const path = require('path');",
    "fs.writeFileSync(path.join(__dirname, 'server.pid'), String(process.pid));",
    "http.createServer((req, res) => {",
    "  if (req.url === '/api/items') { res.setHeader('content-type', 'application/json'); return res.end(JSON.stringify({ items: ['apple', 'pear'] })); }",
    "  if (req.url === '/api/broken') { res.statusCode = 500; return res.end('boom'); }",
    "  if (req.url === '/') { res.setHeader('content-type', 'text/html'); return res.end(fs.readFileSync(path.join(__dirname, 'public', 'index.html'))); }",
    "  res.statusCode = 404; res.end('nf');",
    "}).listen(Number(process.env.PORT), process.env.HOST || '127.0.0.1', () => console.log('listening on http://127.0.0.1:' + process.env.PORT));"
  ].join('\n'));
  return dir;
}

describe('Test B: browser QA in a real browser', () => {
  it('finds a page error, a missing image and mobile overflow on a static site, with screenshots', async (t) => {
    if (!hasBrowser) return t.skip('Playwright browser not installed');
    const dir = staticSite();
    const { task, report } = await runQaCommand({ dir, env, router: noModels() });
    assert.strictEqual(report.app.kind, 'static');
    const home = report.routes.find(r => r.path === '/');
    const about = report.routes.find(r => r.path === '/about.html');
    assert.ok(home && about, JSON.stringify(report.routes.map(r => r.path)));
    assert.strictEqual(home.status, 200);
    assert.strictEqual(home.passed, true, JSON.stringify(home.issues));
    assert.ok(home.failedRequests.some(r => r.includes('missing.png') && r.includes('404')));
    assert.strictEqual(about.passed, false);
    assert.ok(about.consoleErrors.some(e => /pageerror: .*explode|Cannot read properties of undefined/.test(e)), JSON.stringify(about.consoleErrors));
    assert.strictEqual(about.overflowMobile, true);
    assert.strictEqual(home.overflowMobile, false);
    for (const r of report.routes) {
      assert.ok(isPng(r.screenshots.desktop) && isPng(r.screenshots.mobile), 'real PNG screenshots');
    }
    assert.strictEqual(report.visual.performed, false);
    assert.match(report.visual.reason, /No configured model accepts images/);
    assert.strictEqual(report.passed, false);
    assert.strictEqual(task.read().state, 'FAILED');
    assert.match(fs.readFileSync(task.artifactPath('report.md'), 'utf8'), /Visual verification: NOT performed/);
  });

  it('starts the project\'s own server on a free port, catches a failing API call, and stops the server', async (t) => {
    if (!hasBrowser) return t.skip('Playwright browser not installed');
    const dir = nodeApp();
    const { report } = await runQaCommand({ dir, env, router: noModels() });
    assert.strictEqual(report.app.kind, 'command', JSON.stringify(report.app));
    assert.match(report.app.baseUrl, /^http:\/\/127\.0\.0\.1:\d+$/);
    const home = report.routes.find(r => r.path === '/');
    assert.strictEqual(home.status, 200);
    assert.ok(home.failedRequests.some(r => r.includes('/api/broken') && r.includes('500')), JSON.stringify(home.failedRequests));
    assert.ok(home.issues.some(i => i.severity === 'high' && /API call failed .*\/api\/broken/.test(i.text)), 'a failing API call is a blocking issue');
    assert.ok(!home.failedRequests.some(r => r.includes('/api/items')), 'the working API call is not reported');
    const pid = Number(fs.readFileSync(path.join(dir, 'server.pid'), 'utf8'));
    for (let i = 0; i < 50 && processControl.isAlive(pid); i++) await new Promise(r => setTimeout(r, 100));
    assert.ok(!processControl.isAlive(pid), 'the dev server was stopped after QA');
  });

  it('performs a visual review only with an image-capable model, sending the real screenshot', async (t) => {
    if (!hasBrowser) return t.skip('Playwright browser not installed');
    const dir = staticSite();
    const sent = [];
    const router = new ModelRouter({
      env,
      keyReader: p => (p === 'openai' ? 'sk-vision-test-key-000000000000000' : null),
      fetchImpl: async (url, init) => {
        const body = JSON.parse(init.body);
        const image = body.messages[1].content.find(p => p.type === 'image_url');
        sent.push({ model: body.model, image: image.image_url.url.slice(0, 40), bytes: image.image_url.url.length });
        return new Response(JSON.stringify({ choices: [{ message: { role: 'assistant', content: '{"looksBroken": false, "issues": [], "description": "A heading and a paragraph."}' } }], usage: { prompt_tokens: 900, completion_tokens: 20 } }), { status: 200 });
      }
    });
    const { report } = await runQaCommand({ dir, env, router, routes: ['/'] });
    assert.strictEqual(report.visual.performed, true);
    assert.ok(sent.length >= 1 && sent.every(s => s.model === 'gpt-4o' && s.image.startsWith('data:image/png;base64,') && s.bytes > 1000));
  });
});
