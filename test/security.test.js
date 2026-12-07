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
