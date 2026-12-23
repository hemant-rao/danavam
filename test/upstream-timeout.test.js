/**
 * The provider accepted the request and then said nothing.
 *
 * A free NIM that is queued behind other users does exactly this: the socket
 * stays open and no response header ever arrives. Before
 * DANAVAM_UPSTREAM_FIRST_BYTE_MS the only limit was the ten-minute
 * DANAVAM_UPSTREAM_TIMEOUT_MS, so Claude Code sat in silence for ten minutes
 * instead of moving to a model that answers.
 */

const { describe, it, before, after } = require('node:test');
const assert = require('node:assert');
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const net = require('net');
const { spawn } = require('child_process');

const PROXY_SCRIPT = path.join(__dirname, '..', 'proxy', 'server.js');
const FIRST_BYTE_MS = 2500;

function freePort() {
  return new Promise(resolve => {
    const probe = net.createServer();
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });
}

describe('a provider that never answers', () => {
  let silent;        // the mock provider: accepts, never replies
  let proxy;         // the Danavam proxy under test
  let baseUrl;
  let home;
  let open = [];     // requests the mock is holding open
  const token = 'first-byte-test-token';

  before(async () => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), 'danavam-first-byte-'));
    fs.writeFileSync(path.join(home, 'nvidia-key.txt'), 'nvapi-testkey12345678901234567890');

    silent = http.createServer((req, res) => { open.push(res); });
    const silentPort = await freePort();
    await new Promise(resolve => silent.listen(silentPort, '127.0.0.1', resolve));

    const port = await freePort();
    baseUrl = `http://127.0.0.1:${port}`;
    proxy = spawn(process.execPath, [PROXY_SCRIPT], {
      env: {
        ...process.env,
        PORT: String(port),
        HOME: home,
        USERPROFILE: home,
        DANAVAM_NO_PID: '1',
        DANAVAM_BIND_HOST: '127.0.0.1',
        DANAVAM_PROXY_TOKEN: token,
        DANAVAM_PROVIDER: 'nvidia',
        NVIDIA_API_URL: `http://127.0.0.1:${silentPort}/v1/chat/completions`,
        NVIDIA_KEY_PATH: path.join(home, 'nvidia-key.txt'),
        DANAVAM_WORKSPACE: path.join(home, 'workspace'),
        DANAVAM_CONFIG_PATH: path.join(home, 'no-config.json'),
        // Only the chosen model may be tried, so the test measures the
        // first-byte deadline and not the length of the free waterfall.
        DANAVAM_WATERFALL: 'off',
        DANAVAM_UPSTREAM_FIRST_BYTE_MS: String(FIRST_BYTE_MS),
        DANAVAM_HEADLESS: '1'
      },
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true
    });
    proxy.stdout.resume();
    proxy.stderr.resume();

    for (let i = 0; i < 60; i++) {
      try {
        const res = await fetch(baseUrl + '/health');
        if (res.ok) break;
      } catch { /* not up yet */ }
      await new Promise(r => setTimeout(r, 500));
    }
  });

  after(async () => {
    for (const res of open) { try { res.destroy(); } catch { /* gone */ } }
    if (proxy && proxy.exitCode === null) {
      const exited = new Promise(resolve => proxy.once('close', resolve));
      proxy.kill('SIGTERM');
      await Promise.race([exited, new Promise(r => setTimeout(r, 5000))]);
    }
    if (silent) await new Promise(resolve => silent.close(resolve));
    try { fs.rmSync(home, { recursive: true, force: true }); } catch { /* best effort */ }
  });

  const ask = (body) => fetch(baseUrl + '/v1/messages', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(60000)
  });

  it('gives up on the model instead of waiting for the upstream timeout', async () => {
    const started = Date.now();
    const res = await ask({
      model: 'nvidia/nemotron-3.5-lightning-30b-a3b',
      max_tokens: 64,
      messages: [{ role: 'user', content: 'hello' }],
      danavam_tools: false
    });
    const elapsed = Date.now() - started;
    const body = await res.json().catch(() => ({}));

    assert.ok(res.status >= 400, `expected an error, got HTTP ${res.status}`);
    // One attempt, plus the single idempotent retry the proxy is allowed.
    assert.ok(elapsed < FIRST_BYTE_MS * 4, `gave up after ${elapsed}ms; the deadline is ${FIRST_BYTE_MS}ms`);
    assert.match(JSON.stringify(body), /no answer|timeout|unavailable/i);
  });

  it('applies the same deadline to a streaming request', async () => {
    const started = Date.now();
    const res = await ask({
      model: 'nvidia/nemotron-3.5-lightning-30b-a3b',
      max_tokens: 64,
      stream: true,
      messages: [{ role: 'user', content: 'hello' }],
      danavam_tools: false
    });
    await res.text();
    const elapsed = Date.now() - started;

    assert.ok(elapsed < FIRST_BYTE_MS * 4, `gave up after ${elapsed}ms; the deadline is ${FIRST_BYTE_MS}ms`);
  });
});
