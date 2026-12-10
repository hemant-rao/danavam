/**
 * Security test suite
 * Run with: node --test test/security.test.js
 *
 * Covers:
 *  - working-directory sandbox (traversal, absolute paths, symlinks)
 *  - destructive-command guard and allowlist bypass attempts
 *  - Host / Origin validation (DNS rebinding, malicious web pages)
 *  - optional bearer-token auth
 *  - config validation
 *  - rate limiting, security headers, JSON error handling
 *
 * Uses ports 18087-18089 so it can run alongside the other suites.
 */

const { describe, it, before, after } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const net = require('net');
const { spawn } = require('child_process');

const SmartExecutor = require('../proxy/smart-executor');

const HOST = '127.0.0.1';
const MAIN_PORT = 18087;
const AUTH_PORT = 18088;
const RATE_PORT = 18089;

const children = [];
let baseDir;
let sandboxDir;
let outsideDir;
let keyPath;
let configPath;
let executor;

function startProxy(port, extraEnv = {}) {
  const child = spawn(process.execPath, [path.join(__dirname, '..', 'proxy', 'server.js')], {
    env: {
      ...process.env,
      PORT: String(port),
      NVIDIA_KEY_PATH: keyPath,
      DANAVAM_CONFIG_PATH: configPath,
      DANAVAM_NO_PID: '1',
      ...extraEnv
    },
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true
  });

  let output = '';
  child.stdout.on('data', chunk => output += chunk);
  child.stderr.on('data', chunk => output += chunk);
  child.getOutput = () => output;
  children.push(child);
  return child;
}

function request(port, options = {}) {
  const {
    method = 'GET',
    path: requestPath = '/',
    headers = {},
    body,
    timeout = 10000
  } = options;

  const payload = body === undefined
    ? null
    : (typeof body === 'string' ? body : JSON.stringify(body));

  return new Promise((resolve, reject) => {
    const req = http.request({
      host: HOST,
      port,
      method,
      path: requestPath,
      timeout,
      // Each request gets its own connection. Reusing the pooled health-check
      // socket can race with the server's keep-alive timeout and surface as
      // ECONNRESET in the full suite.
      agent: false,
      headers: {
        ...(payload !== null ? {
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(payload)
        } : {}),
        ...headers
      }
    }, res => {
      let data = '';
      res.setEncoding('utf8');
      res.on('data', chunk => data += chunk);
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: data }));
    });

    req.on('timeout', () => req.destroy(new Error('request timed out')));
    req.on('error', reject);
    if (payload !== null) req.write(payload);
    req.end();
  });
}

async function waitForServer(port, child, timeoutMs = 20000) {
  const deadline = Date.now() + timeoutMs;

  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      throw new Error(`Proxy exited with code ${child.exitCode}:\n${child.getOutput()}`);
    }
    try {
      const res = await request(port, { path: '/health', timeout: 1000 });
      if (res.status === 200) return;
    } catch { /* not ready yet */ }
    await new Promise(resolve => setTimeout(resolve, 200));
  }

  throw new Error(`Proxy on port ${port} did not become ready:\n${child.getOutput()}`);
}

function waitForPort(port, child, timeoutMs = 20000) {
  return new Promise((resolve, reject) => {
    const deadline = Date.now() + timeoutMs;

    const attempt = () => {
      if (child.exitCode !== null) {
        return reject(new Error(`Proxy exited with code ${child.exitCode}:\n${child.getOutput()}`));
      }
      if (Date.now() > deadline) {
        return reject(new Error(`Proxy on port ${port} did not open:\n${child.getOutput()}`));
      }

      const socket = net.connect({ host: HOST, port }, () => {
        socket.destroy();
        resolve();
      });
      socket.on('error', () => {
        socket.destroy();
        setTimeout(attempt, 200);
      });
    };

    attempt();
  });
}

function stopProcess(child) {
  return new Promise(resolve => {
    if (!child || child.exitCode !== null) return resolve();

    let settled = false;
    const done = () => {
      if (settled) return;
      settled = true;
      resolve();
    };

    child.once('exit', done);
    if (process.platform === 'win32') {
      spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
    } else {
      child.kill('SIGTERM');
    }
    setTimeout(() => {
      try { child.kill('SIGKILL'); } catch {}
      done();
    }, 3000).unref();
  });
}

before(async () => {
  baseDir = fs.mkdtempSync(path.join(os.tmpdir(), 'danavam-security-'));
  sandboxDir = path.join(baseDir, 'sandbox');
  outsideDir = path.join(baseDir, 'outside');
  fs.mkdirSync(sandboxDir);
  fs.mkdirSync(outsideDir);

  fs.writeFileSync(path.join(sandboxDir, 'inside.txt'), 'INSIDE-CONTENT');
  fs.writeFileSync(path.join(outsideDir, 'outside-secret.txt'), 'TOP-SECRET-OUTSIDE');

  keyPath = path.join(baseDir, 'nvidia-key.txt');
  configPath = path.join(baseDir, 'executor-config.json');
  fs.writeFileSync(keyPath, 'test-key', { mode: 0o600 });

  executor = new SmartExecutor({
    workingDir: sandboxDir,
    blockedCommands: ['rm -rf /', 'rm -rf /*', 'rm -rf ~', 'format c:']
  });

  const main = startProxy(MAIN_PORT);
  const auth = startProxy(AUTH_PORT, {
    DANAVAM_PROXY_TOKEN: 'test-secret',
    DANAVAM_ALLOW_ORIGINS: 'http://localhost:3000'
  });
  const rate = startProxy(RATE_PORT, { DANAVAM_RATE_LIMIT: '3' });

  await Promise.all([
    waitForServer(MAIN_PORT, main),
    waitForServer(AUTH_PORT, auth),
    waitForPort(RATE_PORT, rate)
  ]);
});

after(async () => {
  if (executor) {
    try { await executor.closeAllSessions(); } catch {}
  }
  await Promise.all(children.map(stopProcess));
  try { fs.rmSync(baseDir, { recursive: true, force: true }); } catch {}
});

describe('Working-directory sandbox', () => {
  it('reads files inside the working directory', async () => {
    const result = await executor.execute('system.read', { path: 'inside.txt' }, { sessionId: 'sec' });
    // C056: Content from files is marked as untrusted
    assert.match(result.content, /^\[UNTRUSTED CONTENT/);
    assert.match(result.content, /INSIDE-CONTENT/);
  });

  it('blocks ../ traversal when reading', async () => {
    await assert.rejects(
      executor.execute('system.read', { path: '../outside/outside-secret.txt' }, { sessionId: 'sec' }),
      /outside the working directory/
    );
  });

  it('blocks absolute paths outside the sandbox', async () => {
    const target = path.join(outsideDir, 'outside-secret.txt');
    await assert.rejects(
      executor.execute('system.read', { path: target }, { sessionId: 'sec' }),
      /outside the working directory/
    );
  });

  it('blocks write traversal and never creates the outside file', async () => {
    const target = path.join(outsideDir, 'pwned.txt');
    await assert.rejects(
      executor.execute('system.write', { path: '../outside/pwned.txt', content: 'pwned' }, { sessionId: 'sec' }),
      /outside the working directory/
    );
    assert.strictEqual(fs.existsSync(target), false);
  });

  it('blocks listing a parent directory', async () => {
    await assert.rejects(
      executor.execute('system.list', { path: '..' }, { sessionId: 'sec' }),
      /outside the working directory/
    );
  });

  it('blocks symlink/junction escapes', async (t) => {
    const linkPath = path.join(sandboxDir, 'escape-link');
    try {
      fs.symlinkSync(outsideDir, linkPath, process.platform === 'win32' ? 'junction' : 'dir');
    } catch (error) {
      return t.skip(`symlink creation not permitted: ${error.code}`);
    }

    try {
      await assert.rejects(
        executor.execute('system.read', { path: 'escape-link/outside-secret.txt' }, { sessionId: 'sec' }),
        /outside the working directory/
      );
    } finally {
      try { fs.rmSync(linkPath, { recursive: true, force: true }); } catch {}
    }
  });

  it('only allows outside paths when explicitly opted in', async () => {
    const permissive = new SmartExecutor({
      workingDir: sandboxDir,
      allowOutsideWorkingDir: true,
      blockedCommands: []
    });

    try {
      const result = await permissive.execute('system.read', { path: '../outside/outside-secret.txt' }, { sessionId: 'sec' });
      // C056: Content from files is marked as untrusted
      assert.match(result.content, /^\[UNTRUSTED CONTENT/);
      assert.match(result.content, /TOP-SECRET-OUTSIDE/);
    } finally {
      await permissive.closeAllSessions();
    }
  });
});

describe('Destructive-command guard', () => {
  const blocked = [
    'rm -rf /',
    'rm    -fr   /',
    'rm -rf /*',
    'rm -rf ~',
    'echo hi; shutdown',
    'format c:',
    'format d:',
    'mkfs.ext4 /dev/sda1',
    'dd if=/dev/zero of=/dev/sda',
    ':(){:|:&};:',
    'del /f /s /q C:\\*',
    // Wrapped in a launcher, quoted or escaped
    'cmd /c "del /s /q C:\\*"',
    'cmd.exe /d /s /c "rd /s /q C:\\"',
    'C:\\Windows\\System32\\cmd.exe /c del /s /q C:\\*.*',
    'powershell -NoProfile -Command "Remove-Item -Recurse -Force C:\\"',
    'pwsh -c Remove-Item C:\\Users\\me -Recurse',
    'bash -c \'rm -rf /\'',
    'sudo rm -rf --no-preserve-root /',
    'Start-Process diskpart',
    'iex "shutdown /s"',
    'd^el /s /q C:\\*',
    's`hutdown /r',
    'echo x & del /s /q \\*',
    '& "C:\\Windows\\System32\\shutdown.exe" /s /t 0',
    `powershell -EncodedCommand ${Buffer.from('Remove-Item -Recurse -Force C:\\', 'utf16le').toString('base64')}`,
    // Critical targets
    'rd /s /q C:\\composer',
    'Remove-Item -Path "C:\\Program Files" -Recurse',
    'rmdir /s /q %USERPROFILE%',
    'Remove-Item $env:USERPROFILE\\* -Recurse -Force',
    'rm -rf ~/',
    'rm -rf $HOME',
    'rm -rf /home/me',
    'rm -rf ../../..',
    'Get-ChildItem C:\\ -Recurse | Remove-Item -Force',
    'python -c "import shutil; shutil.rmtree(\'C:/\')"',
    'node -e "require(\'fs\').rmSync(\'C:\\\\\', {recursive: true})"',
    // Disks, boot, backups, registry, power
    'diskpart',
    'diskpart /s wipe.txt',
    'bcdedit /delete {current}',
    'cipher /w:C:\\',
    'vssadmin delete shadows /all /quiet',
    'wmic shadowcopy delete',
    'wbadmin delete catalog',
    'reg delete HKLM\\SOFTWARE /f',
    'Remove-Item HKLM:\\SOFTWARE\\Foo -Recurse',
    'Format-Volume -DriveLetter D',
    'Clear-Disk -Number 1 -RemoveData',
    'takeown /f C:\\Windows /r',
    'icacls C:\\ /reset /t',
    'chmod -R 000 /',
    'Restart-Computer -Force',
    'taskkill /f /im csrss.exe',
    'systemctl poweroff',
    '%0|%0'
  ];

  for (const command of blocked) {
    it(`blocks: ${command}`, () => {
      assert.strictEqual(executor._isCommandAllowed(command), false);
    });
  }

  const allowed = [
    'ls -la',
    'npm run format',
    'git status && npm test',
    'rm -rf ./dist',
    'echo shutdown is only a word',
    'node --version',
    'rd /s /q build',
    'del /s /q dist\\*.js',
    'Remove-Item -Recurse -Force .\\dist',
    'cmd /c "rd /s /q node_modules"',
    'rm -r /tmp/build-cache',
    'git log --format=%H -n 5',
    'Get-Process | Format-Table -AutoSize',
    'grep -rn shutdown src',
    'git commit -m "handle shutdown signal"',
    'dir C:\\',
    'powershell -ExecutionPolicy Bypass -File build.ps1',
    'node -e "require(\'fs\').rmSync(\'dist\', {recursive: true, force: true})"'
  ];

  for (const command of allowed) {
    it(`allows: ${command}`, () => {
      assert.strictEqual(executor._isCommandAllowed(command), true);
    });
  }

  it('validates appended args, not just the command', async () => {
    await assert.rejects(
      () => executor._safeExec({ command: 'echo', args: ['ok; shutdown /?'] }),
      /Command not allowed/
    );
    await assert.rejects(
      () => executor._safeExec({ command: 'echo', args: 'ok; shutdown' }),
      /args must be an array/
    );
  });

  it('enforces a restricted allowlist on every chained segment', () => {
    const restricted = new SmartExecutor({
      workingDir: sandboxDir,
      allowedCommands: ['echo', 'git']
    });

    assert.strictEqual(restricted._isCommandAllowed('echo ok'), true);
    assert.strictEqual(restricted._isCommandAllowed('git status && echo done'), true);
    assert.strictEqual(restricted._isCommandAllowed('curl https://evil.example'), false);
    assert.strictEqual(restricted._isCommandAllowed('echo ok; shutdown'), false);
  });

  it('supports /regex/ entries in blockedCommands', () => {
    const regexGuard = new SmartExecutor({
      workingDir: sandboxDir,
      blockedCommands: ['/curl\\s+http:\\/\\/evil\\.example/']
    });

    assert.strictEqual(regexGuard._isCommandAllowed('curl http://evil.example/x'), false);
    assert.strictEqual(regexGuard._isCommandAllowed('curl http://good.example/x'), true);
  });
});

describe('Config validation', () => {
  it('rejects an invalid strategy', () => {
    assert.throws(() => executor.updateConfig({ preferredStrategy: 'root' }), /preferredStrategy/);
  });

  it('rejects a working directory that does not exist', () => {
    assert.throws(
      () => executor.updateConfig({ workingDir: path.join(baseDir, 'missing-dir') }),
      /not a directory/
    );
  });

  it('rejects out-of-range context thresholds', () => {
    assert.throws(() => executor.updateConfig({ contextWindow: { maxTokens: -1 } }), /between/);
    assert.throws(
      () => executor.updateConfig({ contextWindow: { warningThreshold: 0.95, compactThreshold: 0.9 } }),
      /lower than compactThreshold/
    );
  });

  it('ignores prototype-pollution keys', () => {
    executor.updateConfig(JSON.parse('{"__proto__":{"polluted":true}}'));
    assert.strictEqual({}.polluted, undefined);
  });
});

describe('HTTP hardening', () => {
  it('serves health with security headers and no x-powered-by', async () => {
    const res = await request(MAIN_PORT, { path: '/health' });
    assert.strictEqual(res.status, 200);
    assert.strictEqual(res.headers['x-powered-by'], undefined);
    assert.strictEqual(res.headers['x-content-type-options'], 'nosniff');
    assert.strictEqual(res.headers['x-frame-options'], 'DENY');
    assert.strictEqual(res.headers['cache-control'], 'no-store');
  });

  it('rejects a malicious Origin header', async () => {
    const res = await request(MAIN_PORT, {
      path: '/health',
      headers: { Origin: 'https://evil.example' }
    });
    assert.strictEqual(res.status, 403);
    assert.match(res.body, /Origin not allowed/);
  });

  it('rejects DNS-rebinding Host headers', async () => {
    const res = await request(MAIN_PORT, {
      path: '/health',
      headers: { Host: 'evil.example' }
    });
    assert.strictEqual(res.status, 403);
    assert.match(res.body, /Invalid Host/);
  });

  it('blocks path traversal through the tool endpoint', async () => {
    const target = path.join(outsideDir, 'outside-secret.txt');
    const res = await request(MAIN_PORT, {
      method: 'POST',
      path: '/v1/tools/execute',
      body: { tool: 'system.read', params: { path: target } }
    });

    assert.strictEqual(res.status, 403);
    assert.doesNotMatch(res.body, /TOP-SECRET-OUTSIDE/);
  });

  it('rejects invalid context configuration without persisting it', async () => {
    const res = await request(MAIN_PORT, {
      method: 'POST',
      path: '/v1/tools/config',
      body: { contextWindow: { maxTokens: -5 } }
    });

    assert.strictEqual(res.status, 400);
    assert.match(res.body, /maxTokens/);
    assert.strictEqual(fs.existsSync(configPath), false);
  });

  it('returns JSON for unknown routes', async () => {
    const res = await request(MAIN_PORT, { path: '/does-not-exist' });
    assert.strictEqual(res.status, 404);
    assert.match(res.body, /not_found/);
  });

  it('returns a JSON error for malformed bodies', async () => {
    const res = await request(MAIN_PORT, {
      method: 'POST',
      path: '/v1/tools/execute',
      body: '{not-json'
    });
    assert.strictEqual(res.status, 400);
    assert.match(res.body, /Invalid JSON body/);
  });

  it('rejects requests without the configured token', async () => {
    const res = await request(AUTH_PORT, { path: '/v1/tools' });
    assert.strictEqual(res.status, 401);
  });

  it('keeps /health reachable without a token', async () => {
    const res = await request(AUTH_PORT, { path: '/health' });
    assert.strictEqual(res.status, 200);
  });

  it('accepts the configured token', async () => {
    const bearer = await request(AUTH_PORT, {
      path: '/v1/tools',
      headers: { Authorization: 'Bearer test-secret' }
    });
    assert.strictEqual(bearer.status, 200);

    const apiKey = await request(AUTH_PORT, {
      path: '/v1/tools',
      headers: { 'x-api-key': 'test-secret' }
    });
    assert.strictEqual(apiKey.status, 200);
  });

  it('rejects a wrong token', async () => {
    const res = await request(AUTH_PORT, {
      path: '/v1/tools',
      headers: { Authorization: 'Bearer wrong-secret' }
    });
    assert.strictEqual(res.status, 401);
  });

  it('allows an explicitly configured browser origin', async () => {
    const res = await request(AUTH_PORT, {
      path: '/health',
      headers: { Origin: 'http://localhost:3000' }
    });
    assert.strictEqual(res.status, 200);
    assert.strictEqual(res.headers['access-control-allow-origin'], 'http://localhost:3000');
  });

  it('answers CORS preflight for allowed origins', async () => {
    const res = await request(AUTH_PORT, {
      method: 'OPTIONS',
      path: '/v1/tools',
      headers: {
        Origin: 'http://localhost:3000',
        'Access-Control-Request-Method': 'POST'
      }
    });
    assert.strictEqual(res.status, 204);
    assert.match(String(res.headers['access-control-allow-methods'] || ''), /POST/);
  });

  it('rate limits excessive requests', async () => {
    const first = await request(RATE_PORT, { path: '/health' });
    const second = await request(RATE_PORT, { path: '/health' });
    const third = await request(RATE_PORT, { path: '/health' });
    const fourth = await request(RATE_PORT, { path: '/health' });

    assert.strictEqual(first.status, 200);
    assert.strictEqual(second.status, 200);
    assert.strictEqual(third.status, 200);
    assert.strictEqual(fourth.status, 429);
    assert.ok(fourth.headers['retry-after']);
  });
});

describe('Delete commands need two confirmations', () => {
  const deletes = [
    'rm notes.txt',
    'rm -rf ./dist',
    'del /q old.log',
    'erase old.log',
    'rd /s /q build',
    'rmdir build',
    'Remove-Item .\dist -Recurse',
    'ri temp.txt',
    'cmd /c "del old.log"',
    'powershell -Command "Remove-Item x.txt"',
    'echo hi && rm x',
    'git clean -fdx',
    'git rm src/old.js',
    'reg delete HKCU\Software\Foo /f',
    'robocopy src dst /MIR',
    'find . -name "*.tmp" -delete',
    'find . -exec rm {} ;',
    'python -c "import shutil; shutil.rmtree(\'build\')"',
    'node -e "require(\'fs\').rmSync(\'dist\', {recursive: true})"',
    'python -c "import os; os.remove(\'a.txt\')"',
    '[IO.File]::Delete("a.txt")',
    'Clear-RecycleBin -Force'
  ];
  const notDeletes = [
    'ls -la',
    'node --version',
    'npm run build',
    'git status',
    'git commit -m "remove old code"',
    'echo delete me',
    'grep -rn rmdir src',
    'npm uninstall left-pad',
    'cat model.txt'
  ];

  for (const command of deletes) {
    it(`asks before: ${command}`, () => {
      assert.strictEqual(executor._isDeleteCommand(command), true);
    });
  }
  for (const command of notDeletes) {
    it(`does not ask for: ${command}`, () => {
      assert.strictEqual(executor._isDeleteCommand(command), false);
    });
  }

  function confirmingExecutor(confirmDelete, extra = {}) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'danavam-confirm-'));
    fs.writeFileSync(path.join(dir, 'victim.txt'), 'keep me');
    return { dir, ex: new SmartExecutor({ workingDir: dir, quiet: true, confirmDelete, ...extra }) };
  }

  it('does not run the delete when the user says no', async () => {
    const asked = [];
    const { dir, ex } = confirmingExecutor(async info => { asked.push(info); return false; });
    await assert.rejects(ex._safeExec({ command: 'rm victim.txt' }, dir), /did NOT approve/);
    assert.ok(fs.existsSync(path.join(dir, 'victim.txt')), 'file was deleted without approval');
    assert.strictEqual(asked.length, 1);
    assert.strictEqual(asked[0].command, 'rm victim.txt');
    assert.strictEqual(fs.realpathSync(asked[0].cwd), fs.realpathSync(dir));
  });

  it('treats an error or a non-true answer as no', async () => {
    for (const handler of [async () => { throw new Error('no display'); }, async () => 'yes', async () => 1]) {
      const { dir, ex } = confirmingExecutor(handler);
      await assert.rejects(ex._safeExec({ command: 'rm victim.txt' }, dir), /did NOT approve/);
      assert.ok(fs.existsSync(path.join(dir, 'victim.txt')));
    }
  });

  it('runs the delete only after approval', async () => {
    const { dir, ex } = confirmingExecutor(async () => true);
    const result = await ex._safeExec({ command: 'rm victim.txt' }, dir);
    assert.strictEqual(result.exitCode, 0, result.stderr);
    assert.ok(!fs.existsSync(path.join(dir, 'victim.txt')));
  });

  it('never asks for ordinary commands', async () => {
    let asked = 0;
    const { dir, ex } = confirmingExecutor(async () => { asked++; return false; });
    await ex._safeExec({ command: 'node --version' }, dir);
    assert.strictEqual(asked, 0);
  });

  it('shows one confirmation at a time', async () => {
    let open = 0;
    let maxOpen = 0;
    const { dir, ex } = confirmingExecutor(async () => {
      open++;
      maxOpen = Math.max(maxOpen, open);
      await new Promise(resolve => setTimeout(resolve, 50));
      open--;
      return false;
    });
    await Promise.allSettled([1, 2, 3].map(() => ex._safeExec({ command: 'rm victim.txt' }, dir)));
    assert.strictEqual(maxOpen, 1);
  });

  it('cannot be switched off through the config API', () => {
    const { ex } = confirmingExecutor(async () => false);
    ex.updateConfig({ confirmDeletes: false });
    assert.strictEqual(ex.userConfig.confirmDeletes, true);
  });

  it('the default dialog never passes the command on a command line', () => {
    const source = fs.readFileSync(require.resolve('../proxy/delete-confirm'), 'utf8');
    assert.match(source, /DANAVAM_CONFIRM_JSON/);
    const { WINDOWS_SCRIPT } = require('../proxy/delete-confirm');
    assert.doesNotMatch(WINDOWS_SCRIPT, /\$\{/, 'template interpolation inside the PowerShell script');
    assert.match(WINDOWS_SCRIPT, /AcceptButton = \$cancel/, 'Enter must mean Cancel');
  });
});

// The guard blocks private addresses so a model cannot be talked into
// fetching an internal service. But browser QA starts the user's own project
// on a free loopback port and then has to open it, and the guard refused that
// too, so `danavam qa` reported "Could not load /" for every route. The guard
// now keeps an allowlist of exact origins Danavam started itself. These tests
// pin both halves: the allowance works, and it stays narrow.
describe('SSRF guard: a server Danavam started itself', () => {
  const newExecutor = () => new SmartExecutor({ workingDir: os.tmpdir(), headless: true, quiet: true });

  it('blocks loopback by default, by number and by name', () => {
    const executor = newExecutor();
    assert.throws(() => executor._checkUrl('http://127.0.0.1:4321/'), /SSRF guard/);
    assert.throws(() => executor._checkUrl('http://127.5.5.5/'), /SSRF guard/);
    assert.throws(() => executor._checkUrl('http://[::1]:4321/'), /SSRF guard/);
    // `isPrivateIp` only matches a dotted-quad address, so these names used to
    // sail straight past the guard even though they reach the local machine.
    assert.throws(() => executor._checkUrl('http://localhost:4321/'), /SSRF guard/);
    assert.throws(() => executor._checkUrl('http://LOCALHOST:4321/'), /SSRF guard/);
    assert.throws(() => executor._checkUrl('http://api.localhost/'), /SSRF guard/);
    assert.throws(() => executor._checkUrl('http://0.0.0.0:4321/'), /SSRF guard/);
    // `new URL(...).hostname` keeps the brackets on a literal IPv6 address and
    // normalises an IPv4-mapped one to hex, so these forms also slipped past.
    assert.throws(() => executor._checkUrl('http://[fe80::1]/'), /SSRF guard/);
    assert.throws(() => executor._checkUrl('http://[::]:80/'), /SSRF guard/);
    assert.throws(() => executor._checkUrl('http://[::ffff:127.0.0.1]/'), /SSRF guard/);
    assert.throws(() => executor._checkUrl('http://[::ffff:192.168.1.1]/'), /SSRF guard/);
    assert.throws(() => executor._checkUrl('http://[0:0:0:0:0:ffff:7f00:1]/'), /SSRF guard/);
    // A public address is still fine, including a public IPv6 one and a
    // mapped *public* IPv4 address - the guard must not over-block.
    assert.ok(executor._checkUrl('https://example.com/'));
    assert.ok(executor._checkUrl('https://[2606:4700::1111]/'));
    assert.ok(executor._checkUrl('http://[::ffff:8.8.8.8]/'));
  });

  it('allows one self-started origin and nothing else', () => {
    const executor = newExecutor();
    assert.strictEqual(executor.allowLoopbackOrigin('http://127.0.0.1:4321'), 'http://127.0.0.1:4321');

    // The registered origin opens, including deeper paths on it.
    assert.strictEqual(executor._checkUrl('http://127.0.0.1:4321/'), 'http://127.0.0.1:4321/');
    assert.ok(executor._checkUrl('http://127.0.0.1:4321/api/items'));

    // A different port is a different service and stays blocked. This is the
    // whole point: the allowance must not become a blanket localhost pass.
    assert.throws(() => executor._checkUrl('http://127.0.0.1:9999/'), /SSRF guard/);
    assert.throws(() => executor._checkUrl('http://192.168.1.10/'), /SSRF guard/);
  });

  it('never adds a non-loopback URL to the allowlist', () => {
    const executor = newExecutor();
    assert.strictEqual(executor.allowLoopbackOrigin('http://192.168.1.10:80'), null);
    assert.strictEqual(executor.allowLoopbackOrigin('http://example.com'), null);
    assert.strictEqual(executor.allowLoopbackOrigin('not a url'), null);
    assert.strictEqual(executor.allowedLoopbackOrigins.size, 0);
    assert.throws(() => executor._checkUrl('http://192.168.1.10/'), /SSRF guard/);
  });

  it('restores the block when the allowlist is cleared', () => {
    const executor = newExecutor();
    executor.allowLoopbackOrigin('http://127.0.0.1:4321');
    assert.ok(executor._checkUrl('http://127.0.0.1:4321/'));
    executor.clearLoopbackOrigins();
    assert.throws(() => executor._checkUrl('http://127.0.0.1:4321/'), /SSRF guard/);
  });
});

// A URL's text is not its destination. The guard used to decide from the
// hostname alone, so a public name that resolves to a private address walked
// straight through it - `http://127.0.0.1.nip.io`, `http://localtest.me` and
// `http://169.254.169.254.nip.io` were all allowed. A page the model was told
// to read could therefore reach a loopback service or a cloud metadata
// endpoint and feed the answer back into the conversation. `_checkUrlResolved`
// resolves the name and applies the same rules to every address it gets.
// The resolver is injected here, so these tests need no network.
describe('SSRF guard: a name that resolves to a private address', () => {
  const stubExecutor = (map, { onLookup = null } = {}) => new SmartExecutor({
    workingDir: os.tmpdir(),
    headless: true,
    quiet: true,
    dnsLookup: async hostname => {
      if (onLookup) onLookup(hostname);
      const addresses = map[hostname];
      if (!addresses) {
        const error = new Error('getaddrinfo ENOTFOUND ' + hostname);
        error.code = 'ENOTFOUND';
        throw error;
      }
      return addresses.map(address => ({ address, family: address.includes(':') ? 6 : 4 }));
    }
  });

  it('blocks a public name pointing at loopback, link-local or a LAN address', async () => {
    const executor = stubExecutor({
      'localtest.me': ['127.0.0.1'],
      '127.0.0.1.nip.io': ['127.0.0.1'],
      '169.254.169.254.nip.io': ['169.254.169.254'],
      'intranet.example.com': ['10.1.2.3'],
      'router.example.com': ['192.168.1.1'],
      'v6.example.com': ['::1']
    });
    for (const name of ['localtest.me', '127.0.0.1.nip.io', '169.254.169.254.nip.io',
      'intranet.example.com', 'router.example.com', 'v6.example.com']) {
      await assert.rejects(
        () => executor._checkUrlResolved(`http://${name}/latest/meta-data/`),
        /SSRF guard/,
        `${name} resolves to a private address and must be refused`
      );
    }
  });

  it('names the host and the address it resolved to', async () => {
    const executor = stubExecutor({ 'localtest.me': ['127.0.0.1'] });
    await assert.rejects(() => executor._checkUrlResolved('http://localtest.me/'), error => {
      assert.match(error.message, /localtest\.me resolves to 127\.0\.0\.1/);
      assert.strictEqual(error.securityBlock, true);
      return true;
    });
  });

  it('blocks when any one answer is private, not only the first', async () => {
    const executor = stubExecutor({ 'split.example.com': ['93.184.216.34', '127.0.0.1'] });
    await assert.rejects(() => executor._checkUrlResolved('http://split.example.com/'), /SSRF guard/);
  });

  it('still allows a public name, and does not look up a literal address', async () => {
    const seen = [];
    const executor = stubExecutor(
      { 'example.com': ['93.184.216.34'] },
      { onLookup: hostname => seen.push(hostname) }
    );
    assert.strictEqual(await executor._checkUrlResolved('https://example.com/'), 'https://example.com/');
    // A numeric address was already decided by the textual check, so asking
    // DNS about it would only cost time.
    assert.ok(await executor._checkUrlResolved('https://8.8.8.8/'));
    await assert.rejects(() => executor._checkUrlResolved('http://10.0.0.1/'), /SSRF guard/);
    assert.deepStrictEqual(seen, ['example.com']);
  });

  it('does not block when the name cannot be resolved', async () => {
    // The navigation then fails on its own with the real DNS error, which is
    // more honest than a security message about a host that does not exist.
    const executor = stubExecutor({});
    assert.ok(await executor._checkUrlResolved('http://nothing-here.invalid/'));
  });

  it('skips the lookup for an origin Danavam started itself', async () => {
    const seen = [];
    const executor = stubExecutor({ localhost: ['127.0.0.1'] }, { onLookup: h => seen.push(h) });
    executor.allowLoopbackOrigin('http://localhost:4321');
    assert.ok(await executor._checkUrlResolved('http://localhost:4321/'));
    assert.deepStrictEqual(seen, [], 'a self-started origin needs no lookup');
    // Another port on the same name is still refused by the textual check.
    await assert.rejects(() => executor._checkUrlResolved('http://localhost:9999/'), /SSRF guard/);
  });

  it('honours allowLocalhost for a resolved address too', async () => {
    const executor = new SmartExecutor({
      workingDir: os.tmpdir(),
      headless: true,
      quiet: true,
      allowLocalhost: true,
      dnsLookup: async () => [{ address: '127.0.0.1', family: 4 }]
    });
    assert.ok(await executor._checkUrlResolved('http://localtest.me:4321/'));
    // allowLocalhost is about this machine, not the whole private internet.
    const lan = new SmartExecutor({
      workingDir: os.tmpdir(),
      headless: true,
      quiet: true,
      allowLocalhost: true,
      dnsLookup: async () => [{ address: '192.168.1.50', family: 4 }]
    });
    await assert.rejects(() => lan._checkUrlResolved('http://nas.example.com/'), /SSRF guard/);
  });

  it('every browser navigation goes through the resolved check', () => {
    // A new navigation added later must not quietly skip the lookup, so pin
    // that no page.goto is fed the textual check alone.
    const source = fs.readFileSync(require.resolve('../proxy/smart-executor'), 'utf8');
    assert.doesNotMatch(source, /goto\(this\._checkUrl\(/, 'page.goto must use _checkUrlResolved');
    assert.strictEqual((source.match(/_checkUrlResolved\(params\.url\)/g) || []).length, 6);
  });
});

// Reaching the proxy means reaching the shell and browser tools, so the
// default bind address is loopback and needs no secret. DANAVAM_BIND_HOST can
// widen it for a container, but then the secret is not optional: the
// Host-header check cannot help, because an attacker picks their own Host.
describe('Bind address and the shared secret', () => {
  const { unsafeBindReason, headerValue } = require('../proxy/server');

  it('allows every loopback address without a token', () => {
    for (const host of ['127.0.0.1', 'localhost', '::1', '[::1]', '::ffff:127.0.0.1', '127.0.0.1 ', 'LOCALHOST']) {
      assert.strictEqual(unsafeBindReason({ host, token: '' }), null, `${host} is loopback`);
    }
  });

  it('refuses a public bind address with no token, and says why', () => {
    for (const host of ['0.0.0.0', '::', '192.168.1.10', 'danavam.example.com']) {
      const reason = unsafeBindReason({ host, token: '' });
      assert.ok(reason, `${host} must be refused without a token`);
      assert.match(reason, /DANAVAM_PROXY_TOKEN/);
    }
  });

  it('allows a public bind address once a token is set', () => {
    assert.strictEqual(unsafeBindReason({ host: '0.0.0.0', token: 'a-secret' }), null);
  });

  it('never opens the socket when the bind address is unsafe', async () => {
    const port = MAIN_PORT + 7;
    const child = startProxy(port, { DANAVAM_BIND_HOST: '0.0.0.0', DANAVAM_PROXY_TOKEN: '' });
    const code = await new Promise(resolve => {
      child.once('exit', resolve);
      setTimeout(() => resolve(null), 20000).unref();
    });
    assert.strictEqual(code, 1, 'the proxy must exit instead of listening');
    assert.match(child.getOutput(), /refused to start/i);
    // Nothing is listening, so a connection is refused.
    await assert.rejects(() => request(port, { path: '/health' }));
  });

  // x-danavam-model-replaced echoed the model name from the request body. A
  // name holding a CR/LF made Node refuse the header (no response splitting,
  // but no answer either), so a valid request came back 502 and the log filled
  // with ERR_INVALID_CHAR. Provider-supplied model names land in the same
  // headers, so every dynamic value is cleaned.
  it('makes a client-supplied value safe to put in a header', () => {
    assert.strictEqual(headerValue('claude-3-5-sonnet\r\nX-Injected: yes'), 'claude-3-5-sonnet X-Injected: yes');
    assert.strictEqual(headerValue('a\nb\tc'), 'a b c');
    assert.strictEqual(headerValue('  padded  '), 'padded');
    assert.strictEqual(headerValue('emoji \u{1F600} and \u0000 nul'), 'emoji  and  nul');
    assert.strictEqual(headerValue(undefined), '');
    assert.strictEqual(headerValue(null), '');
    assert.strictEqual(headerValue('x'.repeat(500)).length, 200);
    assert.strictEqual(headerValue('x'.repeat(500), 20).length, 20);
  });

  it('answers a request whose model name holds a newline', async () => {
    const res = await request(MAIN_PORT, {
      method: 'POST',
      path: '/v1/messages',
      body: {
        model: 'claude-3-5-sonnet\r\nX-Injected: yes',
        max_tokens: 16,
        messages: [{ role: 'user', content: 'hi' }]
      }
    });
    // The provider is a dummy key here, so the answer is an upstream error -
    // what matters is that the proxy did not fail on its own header, and that
    // the injected name never became a header of its own.
    assert.notStrictEqual(res.status, 502, 'the proxy must not fail on its own header');
    assert.strictEqual(res.headers['x-injected'], undefined);
    assert.ok(!/[\r\n]/.test(String(res.headers['x-danavam-model-replaced'] || '')));
  });
});

// A real secret was once hardcoded in `lib/openjarvis_patch.py`: this
// machine's `~/.danavam/proxy-token`. `lib/` is inside package.json's `files`
// whitelist, so `npm publish` would have shipped it - leaking one user's token
// and giving every install the same "secret", which is no secret at all.
// Nothing in the published tree may hold a credential.
describe('No secret ships in the package', () => {
  const ROOT = path.join(__dirname, '..');
  // Values that are plainly fixtures. A credential never says "mock".
  const OBVIOUS_FIXTURE = /mock|dummy|example|placeholder|fixture|sample|-test-|test-key|testkey|xxx|0000000/i;
  const PATTERNS = [
    [/nvapi-[A-Za-z0-9_-]{16,}/, 'an NVIDIA API key'],
    [/gsk_[A-Za-z0-9]{20,}/, 'a Groq API key'],
    [/sk-ant-[A-Za-z0-9_-]{20,}/, 'an Anthropic API key'],
    [/sk-(?:proj-)?[A-Za-z0-9]{32,}/, 'an OpenAI API key'],
    [/AIza[A-Za-z0-9_-]{30,}/, 'a Google API key'],
    [/ghp_[A-Za-z0-9]{30,}/, 'a GitHub token'],
    [/\b[0-9a-f]{40,}\b/, 'a long hex secret'],
    [/(?:TOKEN|KEY|SECRET|PASSWORD)"?\s*[:=,]\s*"[^"\n]{24,}"/, 'an assigned secret']
  ];

  const publishedFiles = () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
    const out = [];
    const walk = dir => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        if (entry.name === '__pycache__' || entry.name === 'node_modules') continue;
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) walk(full);
        else out.push(full);
      }
    };
    for (const pattern of pkg.files) {
      if (pattern.startsWith('!')) continue;
      const target = path.join(ROOT, pattern);
      if (!fs.existsSync(target)) continue;
      if (fs.statSync(target).isDirectory()) walk(target);
      else out.push(target);
    }
    return out;
  };

  it('finds the files package.json would publish', () => {
    const files = publishedFiles();
    assert.ok(files.length > 20, `expected the published tree, got ${files.length} files`);
    assert.ok(files.some(f => f.endsWith(path.join('proxy', 'server.js'))));
    assert.ok(files.some(f => f.endsWith('openjarvis_patch.py')), 'the file that leaked must be covered');
  });

  it('holds no credential in any published file', () => {
    const found = [];
    for (const file of publishedFiles()) {
      let text;
      try { text = fs.readFileSync(file, 'utf8'); } catch { continue; }
      if (text.includes('\u0000')) continue; // binary
      text.split('\n').forEach((line, index) => {
        for (const [pattern, label] of PATTERNS) {
          const match = line.match(pattern);
          if (match && !OBVIOUS_FIXTURE.test(match[0])) {
            found.push(`${path.relative(ROOT, file)}:${index + 1} looks like ${label}: ${match[0].slice(0, 24)}…`);
          }
        }
      });
    }
    assert.deepStrictEqual(found, [], `credential in a published file:\n${found.join('\n')}`);
  });

  it('reads the proxy token at run time instead of embedding it', () => {
    const source = fs.readFileSync(path.join(ROOT, 'lib', 'openjarvis_patch.py'), 'utf8');
    assert.match(source, /_danavam_proxy_token/);
    assert.match(source, /\.danavam.*proxy-token/s, 'the token must come from the token file');
    assert.doesNotMatch(source, /setdefault\(\s*"ANTHROPIC_API_KEY"\s*,\s*"[0-9a-zA-Z]/,
      'the key must never be a literal here');
  });

  it('does not publish this machine\'s token, whatever it is', () => {
    // The strongest form of the check: if a token exists on this machine, it
    // must not appear anywhere in the published tree.
    const tokenFile = path.join(os.homedir(), '.danavam', 'proxy-token');
    if (!fs.existsSync(tokenFile)) return;
    const token = fs.readFileSync(tokenFile, 'utf8').trim();
    if (token.length < 12) return;
    for (const file of publishedFiles()) {
      let text;
      try { text = fs.readFileSync(file, 'utf8'); } catch { continue; }
      assert.ok(!text.includes(token), `${path.relative(ROOT, file)} contains this machine's proxy token`);
    }
  });
});
