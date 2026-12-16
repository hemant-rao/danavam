/**
 * `danavam selftest` — live, end-to-end checks of everything Danavam does,
 * run on the user's own machine.
 *
 * Offline by default: a local test website and a mock AI provider are
 * started on random loopback ports, and every file operation happens in a
 * throw-away temp folder. Nothing in ~/.danavam, ~/.claude or the current
 * directory is touched, and the user's running proxy is left alone.
 *
 * `--live` additionally sends a few small requests to the configured AI
 * provider through a temporary proxy, using the saved API key.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const crypto = require('crypto');
const { spawn } = require('child_process');

const SmartExecutor = require('../proxy/smart-executor');
const { getLogger, configureLogger } = require('./logger');

const SERVER_SCRIPT = path.join(__dirname, '..', 'proxy', 'server.js');

// ─── helpers ──────────────────────────────────────────────────────────

function escapeHtml(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function listen(server) {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve(server.address().port));
  });
}

function closeServer(server) {
  return new Promise(resolve => {
    if (!server) return resolve();
    server.closeAllConnections?.();
    server.close(() => resolve());
  });
}

async function freePort() {
  const server = http.createServer();
  const port = await listen(server);
  await closeServer(server);
  return port;
}

async function waitForHealth(baseUrl, timeoutMs = 20000) {
  const deadline = Date.now() + timeoutMs;
  let lastError;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(baseUrl + '/health', { signal: AbortSignal.timeout(2000) });
      if (res.ok) return await res.json();
    } catch (err) {
      lastError = err;
    }
    await new Promise(r => setTimeout(r, 250));
  }
  throw new Error('proxy did not become healthy' + (lastError ? `: ${lastError.message}` : ''));
}

function parseSSE(text) {
  return text.split('\n\n')
    .map(chunk => chunk.split('\n').find(line => line.startsWith('data:')))
    .filter(Boolean)
    .map(line => line.slice(5).trim())
    .filter(data => data && data !== '[DONE]')
    .map(data => { try { return JSON.parse(data); } catch { return null; } })
    .filter(Boolean);
}

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

// ─── local test website ───────────────────────────────────────────────

function testSite() {
  const page = (title, body) => `<!doctype html><html><head><meta charset="utf-8"><title>${title}</title></head><body>${body}</body></html>`;

  return http.createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    const send = (html) => {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(html);
    };

    switch (url.pathname) {
      case '/':
        return send(page('Danavam Test Lab', `
          <h1>Danavam Test Lab</h1>
          <p id="intro">Everything on this page is used by danavam selftest.</p>
          <a id="to-form" href="/form">Go to form</a>
          <input id="name" placeholder="Your name">
          <button id="greet" onclick="document.getElementById('greeting').textContent='Hello, '+document.getElementById('name').value">Greet</button>
          <div id="greeting"></div>
          <select id="color"><option value="red">Red</option><option value="green">Green</option><option value="blue">Blue</option></select>
          <span id="hover-target" onmouseenter="document.getElementById('hover-msg').textContent='hovered'">Hover me</span>
          <div id="hover-msg"></div>
          <div id="late"></div>
          <script>setTimeout(() => { document.getElementById('late').innerHTML = '<b id="late-ready">ready</b>'; }, 300);</script>`));
      case '/form':
        return send(page('Form', `
          <h1>Sign up</h1>
          <form action="/result" method="get">
            <input id="first" name="first"><input id="email" name="email" type="email">
            <button type="submit">Send</button>
          </form>`));
      case '/result':
        return send(page('Result', `<div id="out">first=${escapeHtml(url.searchParams.get('first'))};email=${escapeHtml(url.searchParams.get('email'))}</div>`));
      case '/list': {
        const n = Math.max(1, Math.min(parseInt(url.searchParams.get('page') || '1', 10) || 1, 3));
        const next = n < 2 ? `<a id="next" href="/list?page=${n + 1}">Next</a>` : '';
        return send(page(`List ${n}`, `<h1>Page ${n}</h1><ul><li class="item">Item ${n}a</li><li class="item">Item ${n}b</li></ul>${next}`));
      }
      case '/login':
        return send(page('Login', `
          <form action="/welcome" method="get">
            <input name="username" id="user"><input type="password" name="password" id="pass">
            <button type="submit">Log in</button>
          </form>`));
      case '/welcome':
        return send(page('Welcome', `<h2 id="welcome">Welcome ${escapeHtml(url.searchParams.get('username'))}</h2>`));
      default:
        res.writeHead(404, { 'Content-Type': 'text/plain' });
        return res.end('not found');
    }
  });
}

// ─── mock OpenAI-compatible provider ──────────────────────────────────

function mockProvider() {
  return http.createServer((req, res) => {
    let raw = '';
    req.on('data', c => { raw += c; });
    req.on('end', () => {
      let payload = {};
      try { payload = JSON.parse(raw || '{}'); } catch {}
      const messages = payload.messages || [];
      const lastUser = [...messages].reverse().find(m => m.role === 'user');
      const lastText = typeof lastUser?.content === 'string' ? lastUser.content : JSON.stringify(lastUser?.content || '');
      const hasToolResult = messages.some(m => m.role === 'tool');

      if (payload.stream) {
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        for (const chunk of [
          { choices: [{ index: 0, delta: { role: 'assistant' } }] },
          { choices: [{ index: 0, delta: { content: 'mock ' } }] },
          { choices: [{ index: 0, delta: { content: 'stream' } }] },
          { choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] }
        ]) res.write(`data: ${JSON.stringify({ ...chunk, model: payload.model })}\n\n`);
        res.write('data: [DONE]\n\n');
        return res.end();
      }

      const message = { role: 'assistant', content: null };
      let finish = 'stop';
      if (lastText.includes('USE_TOOL') && !hasToolResult && Array.isArray(payload.tools)) {
        message.tool_calls = [{ id: 'call_selftest', type: 'function', function: { name: 'system_info', arguments: '{}' } }];
        finish = 'tool_calls';
      } else {
        message.content = hasToolResult ? 'mock-ok tool-result-seen' : 'mock-ok';
      }

      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        id: 'chatcmpl-selftest',
        model: payload.model,
        choices: [{ index: 0, message, finish_reason: finish }],
        usage: { prompt_tokens: 5, completion_tokens: 3 }
      }));
    });
  });
}

// ─── proxy process ────────────────────────────────────────────────────

async function startProxy({ port, token, env = {} }) {
  const child = spawn(process.execPath, [SERVER_SCRIPT], {
    env: {
      ...process.env,
      PORT: String(port),
      DANAVAM_BIND_HOST: '127.0.0.1',
      DANAVAM_NO_PID: '1',
      DANAVAM_PROXY_TOKEN: token,
      DANAVAM_ALLOW_ORIGINS: '',
      DANAVAM_ALLOWED_HOSTS: '',
      DANAVAM_HEADLESS: '1',
      ...env
    },
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true
  });
  let log = '';
  child.stdout.on('data', d => { log = (log + d).slice(-20000); });
  child.stderr.on('data', d => { log = (log + d).slice(-20000); });
  const baseUrl = `http://127.0.0.1:${port}`;
  try {
    await waitForHealth(baseUrl);
  } catch (err) {
    child.kill();
    throw new Error(`${err.message}\n${log.slice(-1500)}`);
  }
  return { child, baseUrl, log: () => log };
}

function stopProcess(child) {
  return new Promise(resolve => {
    if (!child || child.exitCode !== null) return resolve();
    child.once('exit', () => resolve());
    child.kill();
    setTimeout(resolve, 3000).unref();
  });
}

// ─── runner ───────────────────────────────────────────────────────────

class Runner {
  constructor(onResult) {
    this.results = [];
    this.onResult = onResult || (() => {});
  }

  async check(group, name, fn, { optional = false } = {}) {
    const started = Date.now();
    let result;
    try {
      const detail = await fn();
      if (detail && typeof detail === 'object' && detail.skip) {
        result = { group, name, status: 'skip', detail: detail.skip };
      } else if (detail && typeof detail === 'object' && detail.warn) {
        result = { group, name, status: 'warn', detail: detail.warn };
      } else {
        result = { group, name, status: 'pass', detail: typeof detail === 'string' ? detail : '' };
      }
    } catch (err) {
      result = { group, name, status: optional ? 'warn' : 'fail', detail: String(err?.message || err).split('\n')[0].slice(0, 300) };
    }
    result.ms = Date.now() - started;
    this.results.push(result);
    this.onResult(result);
    return result;
  }

  skip(group, name, reason) {
    const result = { group, name, status: 'skip', detail: reason, ms: 0 };
    this.results.push(result);
    this.onResult(result);
  }
}

async function run(options = {}) {
  const runner = new Runner(options.onResult);
  const check = runner.check.bind(runner);
  const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'danavam-selftest-'));
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'danavam-selftest-outside-'));
  fs.writeFileSync(path.join(outside, 'secret.txt'), 'outside');

  // The self-test's own report is the output. Every module logs through the
  // shared logger, and the CLI turns its console sink on, so a run printed
  // raw INFO/WARN/ERROR lines over the report and made a healthy machine look
  // broken. Turn the console sink off for the run and put it back afterwards.
  // The log file keeps everything, and `DANAVAM_LOG_CONSOLE` still wins for
  // anyone who asked for console logs on purpose.
  const consoleLogWasOn = getLogger().config.console;
  const keepConsoleLog = process.env.DANAVAM_LOG_CONSOLE !== undefined;
  if (!keepConsoleLog) configureLogger({ console: false });

  // logEvents:false — the Security checks below deliberately ask for paths
  // outside the sandbox. Those refusals are the expected result, so the
  // executor must not print them as WARN/ERROR lines in the middle of a
  // passing self-test. Failures still show up as a failed check.
  const executor = new SmartExecutor({ workingDir: sandbox, headless: !options.headed, quiet: true, logEvents: false });
  const ctx = { sessionId: 'selftest' };
  const servers = [];
  const children = [];

  try {
    // ── 1. Environment ──────────────────────────────────────────────
    const caps = await executor.detectCapabilities();

    await check('Environment', 'Node.js version ≥ 22.13', () => {
      const [major, minor] = process.versions.node.split('.').map(Number);
      assert(major > 22 || (major === 22 && minor >= 13), `found ${process.version}; install Node.js 22.13 or newer`);
      return process.version;
    });
    await check('Environment', 'Playwright library', () => {
      assert(caps.playwrightVersion, 'not installed; run `danavam setup`');
      return caps.playwrightVersion;
    });
    await check('Environment', 'Browser for automation', () => {
      assert(caps.browsers.length > 0, 'no browser installed; run `danavam setup` (installs Chromium)');
      return caps.browsers.join(', ');
    });
    await check('Environment', 'Claude Code CLI (optional)', () => (
      caps.claudeCode ? caps.claudeCodeVersion : { warn: 'not installed (only needed for Claude Code mode)' }
    ));

    // ── 2. System tools ─────────────────────────────────────────────
    await check('System tools', 'system.info', async () => {
      const info = await executor.execute('system.info', {}, ctx);
      assert(info.workingDir === sandbox, 'wrong working directory');
      return `${info.os} · ${info.shell.split(' ')[0]}`;
    });
    await check('System tools', 'system.write → system.read round-trip', async () => {
      await executor.execute('system.write', { path: 'notes/hello.txt', content: 'hello danavam' }, ctx);
      const read = await executor.execute('system.read', { path: 'notes/hello.txt' }, ctx);
      // C056: system.read marks content as untrusted (prompt-injection prefix)
      const expected = 'hello danavam';
      assert(read.content.endsWith(expected), `content mismatch: got ${JSON.stringify(read.content)}`);
    });
    await check('System tools', 'system.list', async () => {
      const list = await executor.execute('system.list', { path: 'notes' }, ctx);
      assert(list.files.some(f => f.name === 'hello.txt'), 'file not listed');
    });
    await check('System tools', 'system.exec runs a command', async () => {
      const out = await executor.execute('system.exec', { command: 'node --version' }, ctx);
      assert(out.ok && out.stdout.includes(process.version), `unexpected output: ${out.stdout || out.stderr}`);
    });
    await check('System tools', 'system.exec reports exit codes', async () => {
      const out = await executor.execute('system.exec', { command: 'node -e "process.exit(7)"' }, ctx);
      assert(out.exitCode === 7 && out.ok === false, `expected exit code 7, got ${out.exitCode}`);
    });
    await check('System tools', 'Unix commands work on this OS (ls, cat, pwd)', async () => {
      const ls = await executor.execute('system.exec', { command: 'ls notes' }, ctx);
      const cat = await executor.execute('system.exec', { command: 'cat notes/hello.txt' }, ctx);
      const pwd = await executor.execute('system.exec', { command: 'pwd' }, ctx);
      assert(ls.stdout.includes('hello.txt'), 'ls failed');
      assert(cat.stdout.includes('hello danavam'), 'cat failed');
      assert(pwd.stdout.includes(path.basename(sandbox)), 'pwd failed');
    });

    // ── 2b. Process lifecycle: finished work is closed ──────────────
    // A helper that starts a long-running detached child, records its pid
    // and exits (the same shape as `start cmd`, `Start-Process` or `cmd &`).
    fs.writeFileSync(path.join(sandbox, 'spawn-child.js'),
      "const c = require('child_process').spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], " +
      "{ detached: true, stdio: 'ignore', windowsHide: true }); c.unref();\n" +
      "require('fs').writeFileSync(process.argv[2], String(c.pid));\n" +
      "if (process.argv[3] === 'wait') setInterval(() => {}, 1000);\n");
    const pidFrom = (file) => Number(fs.readFileSync(path.join(sandbox, file), 'utf8'));
    const pause = (ms) => new Promise(r => setTimeout(r, ms));
    const { isAlive } = require('../proxy/process-control');

    await check('Process lifecycle', 'programs a command started are closed when it finishes', async () => {
      const out = await executor.execute('system.exec', { command: 'node spawn-child.js fg.pid' }, ctx);
      assert(out.ok, out.stderr || 'command failed');
      await pause(500);
      const pid = pidFrom('fg.pid');
      assert(!isAlive(pid), `child process ${pid} is still running`);
    });
    await check('Process lifecycle', 'a timed-out command is stopped with everything it started', async () => {
      const out = await executor.execute('system.exec', { command: 'node spawn-child.js to.pid wait', timeout: 12000 }, ctx);
      assert(out.timedOut === true, 'did not time out');
      // On a very busy machine the helper may not even have started.
      if (!fs.existsSync(path.join(sandbox, 'to.pid'))) {
        return { warn: 'this machine was too busy to start the test helper within 12 s; run again when it is less busy' };
      }
      await pause(500);
      assert(!isAlive(pidFrom('to.pid')), 'child process is still running');
    });
    await check('Process lifecycle', 'background command: start → output → stop', async () => {
      const started = await executor.execute('system.exec', {
        command: 'node -e "console.log(\'ready\'); setInterval(() => {}, 1000)"', background: true
      }, ctx);
      assert(started.running && started.id, 'did not start in the background');
      // Poll for its output (a busy machine can take seconds to start node).
      let output = started.stdout;
      const deadline = Date.now() + 20000;
      while (!output.includes('ready') && Date.now() < deadline) {
        await pause(300);
        output += (await executor.execute('system.process', { action: 'output', id: started.id }, ctx)).stdout;
      }
      const seen = output.includes('ready');
      const stopped = await executor.execute('system.process', { action: 'kill', id: started.id }, ctx);
      await pause(300);
      assert(seen, 'output not captured');
      assert(stopped.running === false && !isAlive(started.pid), 'background command still running');
    });
    await check('Process lifecycle', 'finishing a task stops its background commands', async () => {
      const started = await executor.execute('system.exec', { command: 'node -e "setInterval(() => {}, 1000)"', background: true }, ctx);
      const closed = await executor.finishSession(ctx.sessionId);
      await pause(300);
      assert(closed.background >= 1 && !isAlive(started.pid), 'background command survived the end of the task');
    });

    // ── 3. Security guards ──────────────────────────────────────────
    const expectBlocked = async (fn, pattern) => {
      try {
        await fn();
      } catch (err) {
        assert(pattern.test(err.message), `blocked for the wrong reason: ${err.message}`);
        return;
      }
      throw new Error('was NOT blocked');
    };
    await check('Security', 'blocks ../ path traversal', () =>
      expectBlocked(() => executor.execute('system.read', { path: '../' + path.basename(outside) + '/secret.txt' }, ctx), /outside the working directory/));
    await check('Security', 'blocks absolute paths outside the sandbox', () =>
      expectBlocked(() => executor.execute('system.read', { path: path.join(outside, 'secret.txt') }, ctx), /outside the working directory/));
    await check('Security', 'blocks command cwd outside the sandbox', () =>
      expectBlocked(() => executor.execute('system.exec', { command: 'ls', cwd: outside }, ctx), /outside the working directory/));
    await check('Security', 'blocks destructive commands', async () => {
      // Each command trips the guard but does nothing if the guard ever missed it
      // (help/what-if forms, a missing folder): never test with a real one.
      for (const cmd of ['cmd /c "shutdown /?"', 'rm -rf /danavam-probe-missing-dir', 'format z: /?', 'Stop-Computer -WhatIf']) {
        await expectBlocked(() => executor.execute('system.exec', { command: cmd }, ctx), /not allowed/);
      }
    });
    await check('Security', 'blocks commands smuggled through args', () =>
      expectBlocked(() => executor.execute('system.exec', { command: 'echo', args: ['ok; shutdown /?'] }, ctx), /not allowed/));
    await check('Security', 'blocks file:// URLs in the browser', () =>
      expectBlocked(() => Promise.resolve(executor._checkUrl('file:///etc/passwd')), /scheme not allowed/));

    // ── 4. Browser automation ───────────────────────────────────────
    if (options.browser === false) {
      runner.skip('Browser', 'browser tools', 'skipped (--no-browser)');
    } else if (!caps.playwright) {
      runner.skip('Browser', 'browser tools', 'no browser installed; run `danavam setup`');
    } else {
      const site = testSite();
      servers.push(site);
      const sitePort = await listen(site);
      const base = `http://127.0.0.1:${sitePort}`;
      // The SSRF guard refuses loopback, so without this the self-test could
      // not open the fixture server it had just started - the same failure
      // `danavam qa` had. Register only this one origin, and drop it below.
      executor.allowLoopbackOrigin(base);
      const B = (tool, params) => executor.execute(tool, params, ctx);
      // Page text is deliberately prefixed with the untrusted-content marker
      // (C056), so compare what the page actually said, not the warning.
      const pageText = value => String(value === undefined || value === null ? '' : value)
        .replace(/^\[UNTRUSTED CONTENT[^\]]*\]\s*/, '')
        .trim();

      const opened = await check('Browser', 'browser.navigate', async () => {
        const r = await B('browser.navigate', { url: base + '/' });
        assert(r.status === 200 && r.title === 'Danavam Test Lab', `got ${r.status} "${r.title}"`);
      });

      if (opened.status !== 'pass') {
        runner.skip('Browser', 'remaining browser tools', 'browser could not open the test page');
      } else {
        await check('Browser', 'browser.content (page text, links, fields)', async () => {
          const r = await B('browser.content', {});
          assert(r.text.includes('Everything on this page'), 'text missing');
          assert(r.links.some(l => l.href.endsWith('/form')), 'links missing');
          assert(r.inputs.some(i => i.id === 'name'), 'form fields missing');
        });
        await check('Browser', 'browser.extract (text by default)', async () => {
          const r = await B('browser.extract', { selector: '#intro' });
          assert(pageText(r.data) === 'Everything on this page is used by danavam selftest.', `got ${JSON.stringify(r.data)}`);
        });
        await check('Browser', 'browser.type + browser.click', async () => {
          await B('browser.type', { selector: '#name', text: 'Asha' });
          await B('browser.click', { selector: '#greet' });
          const r = await B('browser.extract', { selector: '#greeting' });
          assert(pageText(r.data) === 'Hello, Asha', `got ${JSON.stringify(r.data)}`);
        });
        await check('Browser', 'browser.select', async () => {
          await B('browser.select', { selector: '#color', value: 'green' });
          const r = await B('browser.extract', { selector: '#color', attribute: 'value' });
          assert(r.data === 'green', `got ${JSON.stringify(r.data)}`);
        });
        await check('Browser', 'browser.hover', async () => {
          await B('browser.hover', { selector: '#hover-target' });
          const r = await B('browser.extract', { selector: '#hover-msg' });
          assert(pageText(r.data) === 'hovered', `got ${JSON.stringify(r.data)}`);
        });
        await check('Browser', 'browser.wait (for selector)', async () => {
          await B('browser.wait', { for: 'selector', selector: '#late-ready', timeout: 5000 });
        });
        await check('Browser', 'browser.eval', async () => {
          const r = await B('browser.eval', { script: 'document.querySelectorAll("option").length' });
          assert(r.result === 3, `got ${JSON.stringify(r.result)}`);
        });
        await check('Browser', 'browser.screenshot (saved inside sandbox)', async () => {
          const r = await B('browser.screenshot', { path: 'shots/home.png' });
          assert(r.size > 1000 && fs.existsSync(path.join(sandbox, 'shots', 'home.png')), 'screenshot not saved');
        });
        await check('Browser', 'browser.screenshot cannot write outside sandbox', () =>
          expectBlocked(() => B('browser.screenshot', { path: path.join(outside, 'x.png') }), /outside the working directory/));
        await check('Browser', 'browser.tabs (new, list, switch, close)', async () => {
          await B('browser.tabs', { action: 'new', url: base + '/form' });
          const list = await B('browser.tabs', { action: 'list' });
          assert(list.tabs.length === 2, `expected 2 tabs, got ${list.tabs.length}`);
          await B('browser.tabs', { action: 'switch', index: 0 });
          await B('browser.tabs', { action: 'close', index: 1 });
          const after = await B('browser.tabs', { action: 'list' });
          assert(after.tabs.length === 1, 'tab not closed');
        });
        await check('Browser', 'composite.search_and_click', async () => {
          const r = await B('composite.search_and_click', { url: base + '/', searchText: 'Go to form' });
          assert(r.url.endsWith('/form'), `ended on ${r.url}`);
        });
        await check('Browser', 'composite.fill_form (fill + submit)', async () => {
          await B('composite.fill_form', {
            url: base + '/form',
            fields: [{ selector: '#first', value: 'Ravi' }, { selector: '#email', value: 'ravi@example.com' }],
            submit: true
          });
          const r = await B('browser.extract', { selector: '#out' });
          assert(pageText(r.data) === 'first=Ravi;email=ravi@example.com', `got ${JSON.stringify(r.data)}`);
        });
        await check('Browser', 'composite.scrape (with pagination)', async () => {
          const r = await B('composite.scrape', {
            url: base + '/list?page=1',
            selectors: { heading: 'h1', items: '.item' },
            pagination: { nextSelector: '#next', maxPages: 3 }
          });
          assert(r.pages === 2, `expected 2 pages, got ${r.pages}`);
          assert(JSON.stringify(r.data[1].items) === JSON.stringify(['Item 2a', 'Item 2b']), 'page 2 items wrong');
        });
        await check('Browser', 'composite.login (password never returned)', async () => {
          const r = await B('composite.login', {
            url: base + '/login',
            username: 'meera',
            password: 'S3cret-pass!',
            usernameSelector: '#user',
            passwordSelector: '#pass',
            waitAfterLogin: '#welcome'
          });
          assert(!JSON.stringify(r).includes('S3cret-pass!'), 'password leaked into the result');
          const welcome = await B('browser.extract', { selector: '#welcome' });
          assert(pageText(welcome.data) === 'Welcome meera', `got ${JSON.stringify(welcome.data)}`);
        });
        await check('Browser', 'browser.close', async () => {
          await B('browser.close', {});
          assert(!executor.sessions.has('selftest'), 'session still open');
        });
      }
    }

    // ── 5. Proxy (offline, mock AI provider) ────────────────────────
    const mock = mockProvider();
    servers.push(mock);
    const mockPort = await listen(mock);
    const keyFile = path.join(sandbox, 'mock-key.txt');
    fs.writeFileSync(keyFile, 'nvapi-selftest-mock-key');
    const token = crypto.randomBytes(16).toString('hex');
    let proxy = null;

    await check('Proxy', 'starts and reports healthy', async () => {
      proxy = await startProxy({
        port: await freePort(),
        token,
        env: {
          DANAVAM_PROVIDER: 'nvidia',
          NVIDIA_API_URL: `http://127.0.0.1:${mockPort}/v1/chat/completions`,
          NVIDIA_KEY_PATH: keyFile,
          DANAVAM_WORKSPACE: sandbox,
          DANAVAM_CONFIG_PATH: path.join(sandbox, 'no-config.json')
        }
      });
      children.push(proxy.child);
    });

    if (!proxy) {
      runner.skip('Proxy', 'remaining proxy checks', 'proxy did not start');
    } else {
      const call = (route, { method = 'POST', body, headers = {} } = {}) => fetch(proxy.baseUrl + route, {
        method,
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}`, ...headers },
        body: body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(30000)
      });

      await check('Proxy', 'rejects requests without the token', async () => {
        const res = await fetch(proxy.baseUrl + '/v1/tools', { headers: {}, signal: AbortSignal.timeout(5000) });
        assert(res.status === 401, `expected 401, got ${res.status}`);
      });
      await check('Proxy', 'rejects browser Origins (CSRF)', async () => {
        const res = await call('/v1/tools', { method: 'GET', headers: { Origin: 'https://evil.example' } });
        assert(res.status === 403, `expected 403, got ${res.status}`);
      });
      await check('Proxy', 'rejects DNS-rebinding Host headers', async () => {
        const res = await new Promise((resolve, reject) => {
          const req = http.request({ host: '127.0.0.1', port: new URL(proxy.baseUrl).port, path: '/health', headers: { Host: 'evil.example' } }, resolve);
          req.on('error', reject);
          req.end();
        });
        res.resume();
        assert(res.statusCode === 403, `expected 403, got ${res.statusCode}`);
      });
      await check('Proxy', 'Anthropic → OpenAI translation (sync)', async () => {
        const res = await call('/v1/messages', { body: { model: 'nvidia/test', max_tokens: 50, messages: [{ role: 'user', content: 'hi' }], tools: [{ name: 'noop', input_schema: { type: 'object', properties: {} } }] } });
        const data = await res.json();
        assert(res.status === 200 && data.type === 'message' && data.content?.[0]?.text === 'mock-ok', `got ${res.status} ${JSON.stringify(data).slice(0, 120)}`);
      });
      await check('Proxy', 'streaming (SSE) in Anthropic format', async () => {
        const res = await call('/v1/messages', { body: { model: 'nvidia/test', max_tokens: 50, stream: true, messages: [{ role: 'user', content: 'hi' }], tools: [{ name: 'noop', input_schema: { type: 'object', properties: {} } }] } });
        const events = parseSSE(await res.text());
        const text = events.filter(e => e.delta?.type === 'text_delta').map(e => e.delta.text).join('');
        assert(events[0]?.type === 'message_start' && events.some(e => e.type === 'message_stop'), 'malformed stream');
        assert(text === 'mock stream', `got "${text}"`);
      });
      await check('Proxy', 'runs built-in tools for plain chat clients', async () => {
        const res = await call('/v1/messages', { body: { model: 'nvidia/test', max_tokens: 50, messages: [{ role: 'user', content: 'USE_TOOL please' }] } });
        const data = await res.json();
        assert(res.headers.get('x-danavam-tools')?.includes('system.info:ok'), `tools header: ${res.headers.get('x-danavam-tools')}`);
        assert(data.content?.[0]?.text === 'mock-ok tool-result-seen', `got ${JSON.stringify(data).slice(0, 120)}`);
      });
      await check('Proxy', 'tool API blocks path traversal (403)', async () => {
        const res = await call('/v1/tools/execute', { body: { tool: 'system.read', params: { path: '../../etc/passwd' } } });
        assert(res.status === 403, `expected 403, got ${res.status}`);
      });
    }

    // ── 6. Live AI provider (opt-in) ────────────────────────────────
    if (!options.live) {
      runner.skip('Live AI', 'real provider round-trip', 'run `danavam selftest --live` to include it');
    } else if (!options.keyPath || !fs.existsSync(options.keyPath)) {
      runner.skip('Live AI', 'real provider round-trip', 'no API key saved; run `danavam setup` first');
    } else {
      const liveToken = crypto.randomBytes(16).toString('hex');
      const site = testSite();
      servers.push(site);
      const sitePort = await listen(site);
      const providerEnv = {
        nvidia: { NVIDIA_KEY_PATH: options.keyPath },
        groq: { GROQ_KEY_PATH: options.keyPath },
        openai: { OPENAI_KEY_PATH: options.keyPath },
        openrouter: { OPENROUTER_KEY_PATH: options.keyPath }
      }[options.provider] || { NVIDIA_KEY_PATH: options.keyPath };
      let live = null;

      await check('Live AI', `temporary proxy for ${options.provider || 'nvidia'}`, async () => {
        live = await startProxy({
          port: await freePort(),
          token: liveToken,
          // This proxy is asked to browse the self-test's own fixture server on
          // loopback, and it runs in its own process, so the per-instance
          // allowance cannot reach it. The env switch is the documented way in.
          env: { DANAVAM_PROVIDER: options.provider || 'nvidia', DANAVAM_WORKSPACE: sandbox, DANAVAM_CONFIG_PATH: path.join(sandbox, 'no-config.json'), DANAVAM_ALLOW_LOCALHOST: 'true', ...providerEnv }
        });
        children.push(live.child);
      });

      if (live) {
        const ask = (content, extra = {}) => fetch(live.baseUrl + '/v1/messages', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${liveToken}` },
          body: JSON.stringify({ model: options.model, max_tokens: 400, temperature: 0, messages: [{ role: 'user', content }], ...extra }),
          signal: AbortSignal.timeout(180000)
        });
        const textOf = (data) => (data.content || []).filter(b => b.type === 'text').map(b => b.text).join(' ');

        await check('Live AI', 'model answers a prompt', async () => {
          const res = await ask('Reply with exactly the word PONG and nothing else.', { danavam_tools: false });
          const data = await res.json();
          assert(res.status === 200, data.error?.message || `HTTP ${res.status}`);
          assert(/pong/i.test(textOf(data)), `unexpected reply: ${textOf(data).slice(0, 80)}`);
          return res.headers.get('x-danavam-model') || '';
        });
        await check('Live AI', 'streaming answer', async () => {
          const res = await ask('Count from 1 to 3, separated by spaces.', { stream: true, danavam_tools: false });
          const events = parseSSE(await res.text());
          const err = events.find(e => e.type === 'error');
          assert(!err, err?.error?.message);
          const text = events.filter(e => e.delta?.type === 'text_delta').map(e => e.delta.text).join('');
          assert(/1/.test(text) && /3/.test(text), `unexpected stream: ${text.slice(0, 80)}`);
        });
        await check('Live AI', 'model uses system tools', async () => {
          await executor.execute('system.write', { path: 'secret-word.txt', content: 'MANGO-42' }, ctx);
          const res = await ask('Use the system_read tool to read the file secret-word.txt and reply with its exact content.');
          const data = await res.json();
          assert(res.status === 200, data.error?.message || `HTTP ${res.status}`);
          const used = res.headers.get('x-danavam-tools') || '';
          if (!/MANGO-42/.test(textOf(data))) {
            return { warn: `model did not finish the task (tools: ${used || 'none'}); try a larger model` };
          }
          return used;
        }, { optional: true });
        await check('Live AI', 'model drives the browser', async () => {
          const res = await ask(`Use the browser_navigate tool to open http://127.0.0.1:${sitePort}/ and then tell me the main heading of the page.`);
          const data = await res.json();
          assert(res.status === 200, data.error?.message || `HTTP ${res.status}`);
          const used = res.headers.get('x-danavam-tools') || '';
          if (!/Danavam Test Lab/i.test(textOf(data))) {
            return { warn: `model did not report the heading (tools: ${used || 'none'})` };
          }
          return used;
        }, { optional: true });
      }
    }
  } finally {
    // Drop the fixture origin before anything else can reuse this executor,
    // so the loopback allowance never outlives the server it was for.
    try { executor.clearLoopbackOrigins(); } catch {}
    try { await executor.closeAllSessions(); } catch {}
    await Promise.all(children.map(stopProcess));
    await Promise.all(servers.map(closeServer));
    try { fs.rmSync(sandbox, { recursive: true, force: true }); } catch {}
    try { fs.rmSync(outside, { recursive: true, force: true }); } catch {}
    if (!keepConsoleLog) configureLogger({ console: consoleLogWasOn });
  }

  const count = (status) => runner.results.filter(r => r.status === status).length;
  return {
    results: runner.results,
    summary: { pass: count('pass'), fail: count('fail'), warn: count('warn'), skip: count('skip') }
  };
}

module.exports = { run, testSite, mockProvider };
