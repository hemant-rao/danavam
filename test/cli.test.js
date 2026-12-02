/**
 * CLI + hardening tests.
 * Run with: node --test test/cli.test.js
 *
 * Every CLI call runs with a throwaway home directory, so the real
 * ~/.danavam, startup folder and PowerShell profile are never touched.
 */

const { describe, it, before, after } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const SmartExecutor = require('../proxy/smart-executor');
const pkg = require('../package.json');

const CLI = path.join(__dirname, '..', 'bin', 'cli.js');
let home;
let workDir;
let env;

function danavam(args, extraEnv = {}) {
  const result = spawnSync(process.execPath, [CLI, ...args], {
    env: { ...env, ...extraEnv },
    encoding: 'utf8',
    timeout: 60000,
    input: ''
  });
  return { code: result.status, out: (result.stdout || '') + (result.stderr || '') };
}

before(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'danavam-cli-test-'));
  workDir = path.join(home, 'work');
  fs.mkdirSync(workDir, { recursive: true });
  env = {
    ...process.env,
    HOME: home,
    USERPROFILE: home,
    APPDATA: path.join(home, 'AppData', 'Roaming'),
    DANAVAM_PORT: '18591',
    DANAVAM_SKIP_LAUNCHER: '1',
    DANAVAM_API_KEY: '',
    FORCE_COLOR: '0',
    NO_COLOR: '1'
  };
});

after(() => {
  try { fs.rmSync(home, { recursive: true, force: true }); } catch {}
});

describe('CLI basics', () => {
  it('prints its version', () => {
    const { code, out } = danavam(['--version']);
    assert.strictEqual(code, 0);
    assert.strictEqual(out.trim(), pkg.version);
  });

  it('lists the main commands with examples in --help', () => {
    const { code, out } = danavam(['--help']);
    assert.strictEqual(code, 0);
    for (const cmd of ['setup', 'ask', 'selftest', 'doctor', 'proxy', 'autostart', 'uninstall']) {
      assert.match(out, new RegExp('\\b' + cmd + '\\b'), cmd + ' missing from help');
    }
    assert.match(out, /danavam setup/);
  });

  it('shows help instead of prompting when nothing is configured and there is no terminal', () => {
    const { code, out } = danavam([]);
    assert.strictEqual(code, 0);
    assert.match(out, /Usage: danavam/);
  });

  it('reports an unconfigured install in status', () => {
    const { code, out } = danavam(['status']);
    assert.strictEqual(code, 0);
    assert.match(out, /danavam setup/);
  });

  it('reports a stopped proxy with exit code 3 (service-status convention)', () => {
    const { code, out } = danavam(['proxy', 'status']);
    assert.strictEqual(code, 3);
    assert.match(out, /stopped/i);
  });
});

describe('CLI input validation', () => {
  it('rejects a malformed tool:provider pair', () => {
    const { code, out } = danavam(['keys', 'delete', 'foo:bar']);
    assert.strictEqual(code, 1);
    assert.match(out, /tool>:<provider/);
  });

  it('never resolves team names outside the teams folder', () => {
    const outside = path.join(home, '.danavam', 'x.json');
    fs.mkdirSync(path.dirname(outside), { recursive: true });
    fs.writeFileSync(outside, '{"agents":[]}');
    const { code } = danavam(['team', 'delete', '../x']);
    assert.strictEqual(code, 1);
    assert.ok(fs.existsSync(outside), 'a file outside ~/.danavam/teams was deleted');
  });

  it('explains bad --params JSON instead of crashing', () => {
    const { code, out } = danavam(['executor', 'test', 'system.info', '--params', '{not json']);
    assert.strictEqual(code, 1);
    assert.match(out, /--params must be JSON/);
    assert.doesNotMatch(out, /at .*cli\.js:\d+/, 'printed a stack trace');
  });

  it('refuses to delete without two confirmations (or --yes)', () => {
    const profilesPath = path.join(home, '.danavam', 'profiles.json');
    fs.mkdirSync(path.dirname(profilesPath), { recursive: true });
    fs.writeFileSync(profilesPath, JSON.stringify({ old: {} }));

    const refused = danavam(['profile', '--delete', 'old']);
    assert.strictEqual(refused.code, 1);
    assert.match(refused.out, /DELETE WARNING/);
    assert.match(refused.out, /two confirmations/);
    assert.ok('old' in JSON.parse(fs.readFileSync(profilesPath, 'utf8')), 'deleted without confirmation');

    const forced = danavam(['profile', '--delete', 'old', '--yes']);
    assert.strictEqual(forced.code, 0, forced.out);
    assert.ok(!('old' in JSON.parse(fs.readFileSync(profilesPath, 'utf8'))));
  });

  it('gives a clear error for unknown profiles', () => {
    const { code, out } = danavam(['switch', 'does-not-exist']);
    assert.strictEqual(code, 1);
    assert.match(out, /not found/);
  });
});

describe('Autostart is opt-in', () => {
  it('is disabled after install', () => {
    const { code, out } = danavam(['autostart', 'status']);
    assert.strictEqual(code, 0);
    assert.match(out, /disabled/);
  });

  it('enable/disable only touch the throwaway home', { skip: process.platform !== 'win32' && 'launchctl/systemctl would run' }, () => {
    const startup = path.join(env.APPDATA, 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Startup');
    const legacy = path.join(startup, 'danavam-proxy.bat');
    fs.mkdirSync(startup, { recursive: true });
    fs.writeFileSync(legacy, '@echo off\r\nrem Danavam Proxy\r\n');

    assert.strictEqual(danavam(['autostart', 'enable']).code, 0);
    const vbs = path.join(startup, 'danavam-proxy.vbs');
    assert.ok(fs.existsSync(vbs), 'startup script not created');
    assert.match(fs.readFileSync(vbs, 'utf8'), /proxy run/);
    assert.ok(!fs.existsSync(legacy), 'legacy 1.0.0 .bat was not removed');
    assert.match(danavam(['autostart', 'status']).out, /enabled/);

    assert.strictEqual(danavam(['autostart', 'disable']).code, 0);
    assert.ok(!fs.existsSync(vbs), 'startup script not removed');
  });
});

describe('Executor hardening', () => {
  let executor;
  before(() => {
    executor = new SmartExecutor({ workingDir: workDir, quiet: true });
  });
  after(async () => {
    await executor.closeAllSessions();
  });

  it('refuses file:// and javascript: URLs', () => {
    for (const url of ['file:///etc/passwd', 'file:///C:/Windows/win.ini', 'javascript:alert(1)', 'chrome://settings']) {
      assert.throws(() => executor._checkUrl(url), /not allowed/, url);
    }
  });

  it('accepts web URLs and adds https:// to bare hosts', () => {
    assert.strictEqual(executor._checkUrl('example.com'), 'https://example.com/');
    assert.strictEqual(executor._checkUrl('http://127.0.0.1:8080/x'), 'http://127.0.0.1:8080/x');
    assert.match(executor._checkUrl('about:blank'), /^about:blank/);
  });

  it('keeps system.exec cwd inside the working directory', async () => {
    await assert.rejects(
      executor.execute('system.exec', { command: 'node --version', cwd: '..' }, { sessionId: 't' }),
      /outside|denied|not allowed/i
    );
    const sub = path.join(workDir, 'sub');
    fs.mkdirSync(sub, { recursive: true });
    const ok = await executor.execute('system.exec', { command: 'node -e "process.stdout.write(process.cwd())"', cwd: 'sub' }, { sessionId: 't' });
    assert.strictEqual(fs.realpathSync(ok.stdout.trim()), fs.realpathSync(sub));
  });

  it('passes the Claude Code prompt on stdin, never on the command line', () => {
    const source = fs.readFileSync(require.resolve('../proxy/smart-executor'), 'utf8');
    const spawnCall = source.match(/spawn(?:Fixed)?\('claude',\s*\[([^\]]*)\]/);
    assert.ok(spawnCall, 'claude spawn call not found');
    assert.doesNotMatch(spawnCall[1], /prompt|task|params/i);
    assert.match(source, /child\.stdin\.(end|write)\(/);
  });
});
