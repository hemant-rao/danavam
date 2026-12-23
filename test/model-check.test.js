/**
 * "The portal says it is free, so why does my key get a 404?"
 *
 * A free model on a provider's portal can still be missing from one account:
 * NVIDIA answers 404 with "function ... is not found" for the key's account.
 * Danavam must not hide that. `danavam models --check` asks every model on the
 * list for one token with the user's own key and says which ones answered, and
 * the proxy's own 404 names that command so the user can find it.
 *
 * Run with: node --test test/model-check.test.js
 */

const { describe, it, before, after } = require('node:test');
const assert = require('node:assert');
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const net = require('net');
const { spawn } = require('child_process');

const CLI = path.join(__dirname, '..', 'bin', 'cli.js');
const freeModels = require('../lib/free-models');

// The one model Danavam has verified as missing from a plain builder account.
const MISSING = 'nvidia/nemotron-3-ultra-550b-a55b';
const WORKING = 'nvidia/nemotron-3.5-lightning-30b-a3b';

function freePort() {
  return new Promise(resolve => {
    const probe = net.createServer();
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });
}

describe('danavam models --check', () => {
  let upstream;
  let home;
  let env;
  let seen = [];

  before(async () => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), 'danavam-model-check-'));
    fs.mkdirSync(path.join(home, '.claude'), { recursive: true });
    fs.writeFileSync(path.join(home, '.claude', 'nvidia-key.txt'), 'nvapi-testkey12345678901234567890');

    // A mock NVIDIA: one model is missing from "this account", the rest answer.
    upstream = http.createServer((req, res) => {
      let body = '';
      req.on('data', chunk => { body += chunk; });
      req.on('end', () => {
        let model = '';
        try { model = JSON.parse(body).model; } catch { /* keep it empty */ }
        seen.push(model);
        if (model === MISSING) {
          res.writeHead(404, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ status: 404, title: 'Not Found', detail: "Function id '948fe171' version 'null': Specified function in account 'abc' is not found" }));
          return;
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          id: 'x', object: 'chat.completion', model,
          choices: [{ index: 0, message: { role: 'assistant', content: 'hi' }, finish_reason: 'length' }],
          usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 }
        }));
      });
    });
    const port = await freePort();
    await new Promise(resolve => upstream.listen(port, '127.0.0.1', resolve));

    env = {
      ...process.env,
      HOME: home,
      USERPROFILE: home,
      APPDATA: path.join(home, 'AppData', 'Roaming'),
      NVIDIA_API_URL: `http://127.0.0.1:${port}/v1/chat/completions`,
      DANAVAM_SKIP_LAUNCHER: '1',
      DANAVAM_NO_PID: '1',
      FORCE_COLOR: '0'
    };
  });

  after(() => {
    if (upstream) upstream.close();
    fs.rmSync(home, { recursive: true, force: true });
  });

  function run(args, overrides = {}) {
    return new Promise(resolve => {
      const child = spawn(process.execPath, [CLI, ...args], {
        env: { ...env, ...overrides }, stdio: ['pipe', 'pipe', 'pipe']
      });
      let out = '';
      child.stdout.on('data', chunk => { out += chunk; });
      child.stderr.on('data', chunk => { out += chunk; });
      child.stdin.end();
      child.on('close', code => resolve({ code, out }));
    });
  }

  // spawnSync would block this process's event loop, and the mock provider
  // runs in this process: it could never answer, and every model would look
  // like a timeout.
  function check(args = [], overrides = {}) {
    return run(['models', '--check', '--provider', 'nvidia', '--timeout', '8', ...args], overrides);
  }

  it('tells a working model from one the account does not have', async () => {
    seen = [];
    const { out } = await check(['--search', 'nemotron-3']);
    assert.match(out, new RegExp('OK\\s+' + WORKING.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')),
      'a model that answered must be reported as usable');
    assert.match(out, new RegExp('NO\\s+' + MISSING.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')),
      'the 404 model must be reported as unusable');
    assert.match(out, /not on your account/, 'a 404 is explained as an account problem, not a typo');
    assert.ok(seen.includes(MISSING) && seen.includes(WORKING), 'every listed model is really asked');
  });

  it('prints the fix for a model Danavam has a note about', async () => {
    const { out } = await check(['--search', 'ultra']);
    const note = freeModels.modelNote('nvidia', MISSING);
    assert.ok(note, 'the note this test is about must exist');
    assert.ok(out.includes('Public API Endpoints'),
      'the fix names the NVIDIA entitlement that actually causes this 404');
    assert.ok(out.includes('answers for other accounts'),
      'and says plainly that the model itself is fine');
  });

  it('counts how many of the key\'s models work and offers a switch', async () => {
    const { out } = await check(['--search', 'nemotron-3']);
    assert.match(out, /of \d+ usable with this key/);
    assert.match(out, /danavam claude nvidia -m /, 'it names a model that actually answered');
  });

  it('warns when the configured model is one of the failures', async () => {
    fs.mkdirSync(path.join(home, '.danavam'), { recursive: true });
    fs.writeFileSync(path.join(home, '.danavam', 'claude-mode.json'),
      JSON.stringify({ provider: 'nvidia', model: MISSING, autoApprove: false }));
    const { out } = await check(['--search', 'ultra']);
    assert.match(out, /Your current model \(.*ultra.*\) is one of the failures/);
    fs.rmSync(path.join(home, '.danavam', 'claude-mode.json'), { force: true });
  });

  it('asks for a key instead of guessing when none is saved', async () => {
    const bare = fs.mkdtempSync(path.join(os.tmpdir(), 'danavam-no-key-'));
    const { code, out } = await check([], { HOME: bare, USERPROFILE: bare, APPDATA: path.join(bare, 'AppData', 'Roaming') });
    assert.match(out, /No .* key is saved/);
    assert.notStrictEqual(code, 0, 'a missing key is an error, not an empty report');
    fs.rmSync(bare, { recursive: true, force: true });
  });

  it('still lists models the old way without --check', async () => {
    const { out } = await run(['models', '--help']);
    assert.match(out, /--check/, 'the new flag is documented in --help');
    assert.match(out, /--search/, 'the old options are untouched');
  });
});

describe('what the proxy says when the account does not have the model', () => {
  let upstream;
  let proxy;
  let baseUrl;
  let home;
  let log = '';
  const token = 'model-check-test-token';

  before(async () => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), 'danavam-proxy-404-'));
    fs.writeFileSync(path.join(home, 'nvidia-key.txt'), 'nvapi-testkey12345678901234567890');

    upstream = http.createServer((req, res) => {
      req.resume();
      req.on('end', () => {
        res.writeHead(404, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ status: 404, title: 'Not Found', detail: "Specified function in account 'abc' is not found" }));
      });
    });
    const upstreamPort = await freePort();
    await new Promise(resolve => upstream.listen(upstreamPort, '127.0.0.1', resolve));

    const port = await freePort();
    baseUrl = `http://127.0.0.1:${port}`;
    proxy = spawn(process.execPath, [path.join(__dirname, '..', 'proxy', 'server.js')], {
      env: {
        ...process.env,
        PORT: String(port),
        HOME: home,
        USERPROFILE: home,
        DANAVAM_NO_PID: '1',
        DANAVAM_BIND_HOST: '127.0.0.1',
        DANAVAM_PROXY_TOKEN: token,
        DANAVAM_PROVIDER: 'nvidia',
        NVIDIA_API_URL: `http://127.0.0.1:${upstreamPort}/v1/chat/completions`,
        NVIDIA_KEY_PATH: path.join(home, 'nvidia-key.txt'),
        DANAVAM_WORKSPACE: path.join(home, 'workspace'),
        DANAVAM_CONFIG_PATH: path.join(home, 'no-config.json'),
        // Only the chosen model, so the 404 reaches the client as an error
        // instead of being answered by the next free model.
        DANAVAM_WATERFALL: 'off',
        DANAVAM_HEADLESS: '1'
      },
      stdio: ['ignore', 'pipe', 'pipe']
    });
    proxy.stdout.on('data', chunk => { log += chunk; });
    proxy.stderr.on('data', chunk => { log += chunk; });

    const deadline = Date.now() + 30000;
    for (;;) {
      try {
        const res = await fetch(baseUrl + '/health', { headers: { Authorization: 'Bearer ' + token } });
        if (res.ok) break;
      } catch { /* not listening yet */ }
      if (Date.now() > deadline) throw new Error('the proxy did not start');
      await new Promise(resolve => setTimeout(resolve, 200));
    }
  });

  after(async () => {
    if (proxy) proxy.kill();
    if (upstream) upstream.close();
    await new Promise(resolve => setTimeout(resolve, 200));
    fs.rmSync(home, { recursive: true, force: true });
  });

  async function ask(model) {
    const res = await fetch(baseUrl + '/v1/messages', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token, 'x-ai-model': model },
      body: JSON.stringify({ model, max_tokens: 16, messages: [{ role: 'user', content: 'hi' }] })
    });
    return { status: res.status, body: await res.json() };
  }

  it('names the command that shows what this key can really use', async () => {
    const { status, body } = await ask(MISSING);
    assert.strictEqual(status, 404);
    const message = body?.error?.message || '';
    assert.match(message, /danavam models --check/,
      'the error a coding tool shows must name the command that answers "why 404?"');
  });

  it('adds the known fix for a model Danavam has checked', async () => {
    const { body } = await ask(MISSING);
    const message = body?.error?.message || '';
    assert.ok(message.includes('Public API Endpoints'),
      'the fix names the entitlement NVIDIA has to enable');
  });

  // The subset of models a key may call is chosen per NVIDIA account, so a
  // model with no note of its own fails for the same reason and gets the same
  // explanation - read from the provider's error text, not from the model id.
  it('explains an account 404 for a model it has no note about', async () => {
    const { status, body } = await ask('nvidia/some-model-danavam-has-never-seen');
    assert.strictEqual(status, 404);
    const message = body?.error?.message || '';
    assert.ok(message.includes('Public API Endpoints'),
      'the provider said "not found for account", so the account explanation applies');
    assert.match(message, /danavam models --check/, 'and the user is told how to look');
  });
});
