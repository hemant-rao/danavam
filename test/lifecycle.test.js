/**
 * Checks the proxy's /health endpoint on a real server process.
 * Uses an ephemeral port and a throwaway home, so it never touches
 * ~/.danavam and can run beside the other test files.
 */

const { it } = require('node:test');
const assert = require('node:assert');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const SmartExecutor = require('../proxy/smart-executor');

function freePort() {
  return new Promise((resolve, reject) => {
    const probe = http.createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });
}

function getJson(port, pathname, timeoutMs = 3000) {
  return new Promise((resolve, reject) => {
    const req = http.get({ hostname: '127.0.0.1', port, path: pathname, timeout: timeoutMs }, res => {
      let data = '';
      res.setEncoding('utf8');
      res.on('data', chunk => data += chunk);
      res.on('end', () => {
        try {
          resolve({ status: res.statusCode, body: JSON.parse(data) });
        } catch {
          reject(new Error(`Bad JSON from ${pathname}: ${data.slice(0, 200)}`));
        }
      });
    });
    req.on('timeout', () => req.destroy(new Error(`Timed out asking ${pathname}`)));
    req.on('error', reject);
  });
}

async function waitForHealth(port, child, timeoutMs = 20000) {
  const deadline = Date.now() + timeoutMs;
  let lastError;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`proxy exited early with code ${child.exitCode}`);
    try {
      return await getJson(port, '/health');
    } catch (error) {
      lastError = error;
      await new Promise(resolve => setTimeout(resolve, 250));
    }
  }
  throw lastError || new Error('proxy did not answer /health');
}

it('reports browser mode and running commands in /health', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'danavam-health-'));
  const port = await freePort();
  const child = spawn(process.execPath, ['./proxy/server.js'], {
    cwd: path.join(__dirname, '..'),
    env: {
      ...process.env,
      DANAVAM_HOME: home,
      DANAVAM_NO_PID: '1',
      PORT: String(port),
      DANAVAM_HEADLESS: '1'
    },
    stdio: 'ignore'
  });

  try {
    const { status, body: health } = await waitForHealth(port, child);
    assert.strictEqual(status, 200);
    assert.strictEqual(health.status, 'ok');
    assert.strictEqual(health.browser.headless, true, 'DANAVAM_HEADLESS=1 was not honoured');
    assert.strictEqual(typeof health.browser.open_sessions, 'number');
    // Use the registry count instead of a hardcoded 26.
    assert.strictEqual(health.tools_available, SmartExecutor.TOOL_DEFINITIONS.length, 'tools_available should match registry count');
    assert.strictEqual(typeof health.background_processes, 'number');
  } finally {
    if (child.exitCode === null) {
      child.kill();
      await new Promise(resolve => {
        const timer = setTimeout(resolve, 5000);
        child.once('exit', () => { clearTimeout(timer); resolve(); });
      });
    }
    fs.rmSync(home, { recursive: true, force: true });
  }
});
