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
    NO_COLOR: '1',
    NODE_TEST_CONTEXT: '1'
  };
  // A developer terminal may itself be redirected to a local proxy. These
  // tests must describe the throwaway home, not the machine running them.
  for (const key of [
    'ANTHROPIC_BASE_URL',
    'ANTHROPIC_AUTH_TOKEN',
    'ANTHROPIC_API_KEY',
    'ANTHROPIC_MODEL',
    'ANTHROPIC_SMALL_FAST_MODEL',
    'CLAUDE_CODE_MAX_CONTEXT_TOKENS',
    'ENABLE_TOOL_SEARCH',
    'CLAUDE_CODE_AUTO_MODE_SERVER'
  ]) {
    delete env[key];
  }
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

  it('keeps structured log lines out of its output unless asked', () => {
    // A CLI command's output is what the user (or a script) reads. The
    // logger's console sink used to be forced on, so raw INFO/WARN lines
    // landed in stdout — `danavam --version` printed a log line before the
    // version, and JSON output could not be parsed. It is opt-in now.
    const quiet = danavam(['--version'], { DANAVAM_LOG_CONSOLE: '' });
    assert.strictEqual(quiet.code, 0);
    assert.strictEqual(quiet.out.trim(), pkg.version);
    assert.ok(!/\[INFO\]|\[WARN\]|\[ERROR\]/.test(quiet.out), `log lines in output: ${quiet.out}`);

    const loud = danavam(['--version'], { DANAVAM_LOG_CONSOLE: '1' });
    assert.strictEqual(loud.code, 0);
    assert.match(loud.out, /\[INFO\].*Danavam CLI started/, 'DANAVAM_LOG_CONSOLE=1 must bring the lines back');
  });

  it('lists the main commands with examples in --help', () => {
    const { code, out } = danavam(['--help']);
    assert.strictEqual(code, 0);
    for (const cmd of ['setup', 'ask', 'selftest', 'doctor', 'proxy', 'autostart', 'uninstall']) {
      assert.match(out, new RegExp('\\b' + cmd + '\\b'), cmd + ' missing from help');
    }
    assert.match(out, /danavam setup/);
  });

  it('accepts Groq as a provider and checks its key prefix', () => {
    const { code, out } = danavam(['setup', '--provider', 'groq', '--key', 'not-a-groq-key', '--no-browser', '--no-test', '--no-autostart']);
    assert.strictEqual(code, 1);
    assert.match(out, /gsk_/);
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

  it('accepts the keyless Ollama provider for a team run', () => {
    // Ollama has no public apiUrl, but teams support it. Point it at a closed
    // port so the test never needs a running daemon.
    const { out } = danavam(
      ['team', 'run', 'review', '--task', 'review this file', '--provider', 'ollama'],
      { OLLAMA_API_URL: 'http://127.0.0.1:9/v1/chat/completions' }
    );
    assert.doesNotMatch(out, /Teams can use:/);
    assert.match(out, /Provider: ollama/);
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
    // 127.0.0.1 needs allowLocalhost config
    const SmartExecutor = require('../proxy/smart-executor');
    const e = new SmartExecutor({ workingDir: workDir, allowLocalhost: true, headless: true });
    assert.strictEqual(e._checkUrl('http://127.0.0.1:8080/x'), 'http://127.0.0.1:8080/x');
    assert.match(e._checkUrl('about:blank'), /^about:blank/);
  });

  it('keeps system.exec cwd inside the working directory', async () => {
    await assert.rejects(
      executor.execute('system.exec', { command: 'node --version', cwd: '..' }, { sessionId: 't' }),
      /outside|denied|not allowed/i
    );
    const sub = path.join(workDir, 'sub');
    fs.mkdirSync(sub, { recursive: true });
    fs.writeFileSync(path.join(sub, 'cwd-marker.txt'), 'inside-sub');
    const ok = await executor.execute('system.exec', { command: `node -e "process.stdout.write(require('fs').readFileSync('cwd-marker.txt','utf8'))"`, cwd: 'sub' }, { sessionId: 't' });
    assert.strictEqual(ok.stdout.trim(), 'inside-sub');
  });

  it('passes the Claude Code prompt on stdin, never on the command line', () => {
    const source = fs.readFileSync(require.resolve('../proxy/smart-executor'), 'utf8');
    const spawnCall = source.match(/spawn(?:Fixed)?\('claude',\s*\[([^\]]*)\]/);
    assert.ok(spawnCall, 'claude spawn call not found');
    assert.doesNotMatch(spawnCall[1], /prompt|task|params/i);
    assert.match(source, /child\.stdin\.(end|write)\(/);
  });
});

describe('Claude auto-approve', () => {
  it('writes Claude permission settings and remembers the choice', () => {
    const autoHome = fs.mkdtempSync(path.join(os.tmpdir(), 'danavam-auto-test-'));
    const configDir = path.join(autoHome, '.danavam');
    fs.mkdirSync(configDir, { recursive: true });
    fs.writeFileSync(path.join(configDir, 'claude-settings.json'), JSON.stringify({
      env: { ANTHROPIC_API_KEY: 'sk-ant-test', CUSTOM: 'keep-me' },
      permissions: { allow: ['CustomTool'] }
    }, null, 2));
    fs.writeFileSync(path.join(configDir, 'claude-mode.json'), JSON.stringify({ provider: 'anthropic', model: 'claude-sonnet-5-5' }, null, 2));
    const envFor = { HOME: autoHome, USERPROFILE: autoHome };
    try {
      const status = danavam(['claude', 'auto', 'status'], envFor);
      assert.strictEqual(status.code, 0, status.out);
      assert.match(status.out, /auto-approve: default|auto-approve:.*default/i);

      const on = danavam(['claude', 'auto', 'on'], envFor);
      assert.strictEqual(on.code, 0, on.out);
      assert.match(on.out, /Automatic approvals are on/);
      let settings = JSON.parse(fs.readFileSync(path.join(configDir, 'claude-settings.json'), 'utf8'));
      assert.strictEqual(settings.permissions.defaultMode, 'auto');
      assert.ok(!('disableAutoMode' in settings), 'Anthropic auto mode must not be disabled');
      assert.ok(!settings.permissions.allow.includes('Bash'), 'auto mode must still run Claude\'s classifier');
      assert.ok(settings.permissions.allow.includes('CustomTool'), 'other allow rules must survive');
      assert.strictEqual(settings.env.CUSTOM, 'keep-me');
      let mode = JSON.parse(fs.readFileSync(path.join(configDir, 'claude-mode.json'), 'utf8'));
      assert.strictEqual(mode.autoApprove, true);

      const off = danavam(['claude', 'auto', 'off'], envFor);
      assert.strictEqual(off.code, 0, off.out);
      settings = JSON.parse(fs.readFileSync(path.join(configDir, 'claude-settings.json'), 'utf8'));
      assert.strictEqual(settings.permissions.defaultMode, 'default');
      assert.ok(settings.permissions.allow.includes('CustomTool'), 'other allow rules must survive');
      assert.ok(settings.permissions.allow.includes('mcp__browse__execute'), 'browse tools stay pre-approved');
      mode = JSON.parse(fs.readFileSync(path.join(configDir, 'claude-mode.json'), 'utf8'));
      assert.strictEqual(mode.autoApprove, false);
    } finally {
      try { fs.rmSync(autoHome, { recursive: true, force: true }); } catch {}
    }
  });

  it('writes the browser MCP server for terminal Claude', () => {
    const result = danavam(['claude', 'anthropic', 'sk-ant-test-123456']);
    assert.strictEqual(result.code, 0, result.out);
    const file = path.join(home, '.danavam', 'browser-mcp.json');
    assert.ok(fs.existsSync(file), 'browser MCP config is written');
    const config = JSON.parse(fs.readFileSync(file, 'utf8'));
    const server = config.mcpServers['danavam-browser'];
    assert.ok(server, 'danavam-browser server is present');
    assert.strictEqual(server.command, process.execPath);
    assert.ok(server.args[0].endsWith(path.join('lib', 'browser-mcp.js')));
    assert.strictEqual(server.env.DANAVAM_HOME, path.join(home, '.danavam'));
    const settings = JSON.parse(fs.readFileSync(path.join(home, '.danavam', 'claude-settings.json'), 'utf8'));
    assert.ok(settings.permissions.allow.includes('mcp__danavam-browser__*'), 'browser tools are pre-approved');
  });

  it('clears a non-Claude model from normal Claude settings on claude off', () => {
    const offHome = fs.mkdtempSync(path.join(os.tmpdir(), 'danavam-claude-off-'));
    const claudeDir = path.join(offHome, '.claude');
    fs.mkdirSync(claudeDir, { recursive: true });
    fs.writeFileSync(path.join(claudeDir, 'settings.json'), JSON.stringify({
      model: 'nvidia/nemotron-3.5-lightning-30b-a3b',
      env: {
        ANTHROPIC_BASE_URL: 'http://127.0.0.1:8083',
        ANTHROPIC_AUTH_TOKEN: 'proxy-token',
        ANTHROPIC_MODEL: 'nvidia/nemotron-3.5-lightning-30b-a3b'
      }
    }, null, 2));
    try {
      const result = danavam(['claude', 'off'], { HOME: offHome, USERPROFILE: offHome });
      assert.strictEqual(result.code, 0, result.out);
      assert.match(result.out, /Removed Danavam settings/i);
      const settings = JSON.parse(fs.readFileSync(path.join(claudeDir, 'settings.json'), 'utf8'));
      assert.strictEqual(settings.model, undefined, 'the foreign model is removed');
      assert.strictEqual(settings.env, undefined, 'the proxy env is removed');
    } finally {
      try { fs.rmSync(offHome, { recursive: true, force: true }); } catch {}
    }
  });

  it('reports a redirect in claude status instead of hiding it', () => {
    const dirtyHome = fs.mkdtempSync(path.join(os.tmpdir(), 'danavam-claude-status-dirty-'));
    const claudeDir = path.join(dirtyHome, '.claude');
    fs.mkdirSync(claudeDir, { recursive: true });
    fs.writeFileSync(path.join(claudeDir, 'settings.json'), JSON.stringify({
      env: {
        ANTHROPIC_BASE_URL: 'http://127.0.0.1:8083',
        ANTHROPIC_API_KEY: 'stale-proxy-token'
      }
    }, null, 2));
    try {
      const result = danavam(['claude', 'status'], { HOME: dirtyHome, USERPROFILE: dirtyHome });
      assert.strictEqual(result.code, 0, result.out);
      assert.match(result.out, /Normal \(Anthropic\):\s+OVERRIDDEN/);
      assert.match(result.out, /~\/\.claude\/settings\.json/);
      assert.match(result.out, /danavam claude off/);
    } finally {
      try { fs.rmSync(dirtyHome, { recursive: true, force: true }); } catch {}
    }
  });

  it('says normal Claude is active for a clean home', () => {
    const cleanHome = fs.mkdtempSync(path.join(os.tmpdir(), 'danavam-claude-status-clean-'));
    try {
      const result = danavam(['claude', 'status'], { HOME: cleanHome, USERPROFILE: cleanHome });
      assert.strictEqual(result.code, 0, result.out);
      assert.match(result.out, /Normal \(Anthropic\):\s+ACTIVE/);
    } finally {
      try { fs.rmSync(cleanHome, { recursive: true, force: true }); } catch {}
    }
  });

  it('tells you when Claude Code is installed but `claude danavam` is not', () => {
    // The case a user hit: Danavam first, Claude Code afterwards. Danavam mode
    // was configured, `claude danavam` did not exist, and nothing said so.
    const h = fs.mkdtempSync(path.join(os.tmpdir(), 'danavam-claude-wrapper-'));
    fs.mkdirSync(path.join(h, '.danavam'), { recursive: true });
    fs.writeFileSync(path.join(h, '.danavam', 'claude-settings.json'), JSON.stringify({
      env: { ANTHROPIC_BASE_URL: 'http://127.0.0.1:18591', ANTHROPIC_AUTH_TOKEN: 'token' }
    }));
    try {
      const result = danavam(['claude', 'status'], { HOME: h, USERPROFILE: h });
      assert.strictEqual(result.code, 0, result.out);
      assert.match(result.out, /Claude Code CLI:/);
      assert.match(result.out, /`claude danavam`:/);
    } finally {
      try { fs.rmSync(h, { recursive: true, force: true }); } catch {}
    }
  });

  it('installs and removes `claude danavam` on macOS and Linux', { skip: process.platform === 'win32' }, () => {
    const h = fs.mkdtempSync(path.join(os.tmpdir(), 'danavam-claude-install-'));
    fs.mkdirSync(path.join(h, '.danavam'), { recursive: true });
    fs.writeFileSync(path.join(h, '.danavam', 'claude-settings.json'), JSON.stringify({
      env: { ANTHROPIC_BASE_URL: 'http://127.0.0.1:18591', ANTHROPIC_AUTH_TOKEN: 'token' }
    }));
    const zshrc = path.join(h, '.zshrc');
    try {
      const install = danavam(['claude', 'install'], { HOME: h, USERPROFILE: h, SHELL: '/bin/zsh', DANAVAM_SKIP_LAUNCHER: '' });
      assert.strictEqual(install.code, 0, install.out);
      assert.ok(fs.existsSync(zshrc), 'the wrapper file was not created');
      const written = fs.readFileSync(zshrc, 'utf8');
      assert.match(written, /danavam claude mode/);
      assert.match(written, /claude\(\) \{/);

      // A second run must not add a second copy.
      danavam(['claude', 'install'], { HOME: h, USERPROFILE: h, SHELL: '/bin/zsh', DANAVAM_SKIP_LAUNCHER: '' });
      const again = fs.readFileSync(zshrc, 'utf8');
      assert.strictEqual(again.split('# >>> danavam claude mode >>>').length - 1, 1, 'the block was added twice');

      // `danavam claude off` restores normal Claude; it keeps the wrapper,
      // whose normal branch is what protects plain `claude`. Only
      // `danavam uninstall` takes the wrapper away.
      const off = danavam(['claude', 'off'], { HOME: h, USERPROFILE: h, SHELL: '/bin/zsh', DANAVAM_SKIP_LAUNCHER: '' });
      assert.strictEqual(off.code, 0, off.out);
      assert.match(fs.readFileSync(zshrc, 'utf8'), /danavam claude mode/, '`claude off` must keep the wrapper');

      const removed = danavam(['uninstall', '--yes'], { HOME: h, USERPROFILE: h, SHELL: '/bin/zsh', DANAVAM_SKIP_LAUNCHER: '' });
      assert.strictEqual(removed.code, 0, removed.out);
      assert.doesNotMatch(fs.readFileSync(zshrc, 'utf8'), /danavam claude mode/, '`danavam uninstall` left the wrapper behind');
    } finally {
      try { fs.rmSync(h, { recursive: true, force: true }); } catch {}
    }
  });

  it('refuses `claude install` before Danavam mode is configured', () => {
    const h = fs.mkdtempSync(path.join(os.tmpdir(), 'danavam-claude-noconf-'));
    try {
      const result = danavam(['claude', 'install'], { HOME: h, USERPROFILE: h });
      assert.notStrictEqual(result.code, 0);
      assert.match(result.out, /danavam claude <provider>/);
    } finally {
      try { fs.rmSync(h, { recursive: true, force: true }); } catch {}
    }
  });

  it('uses bypassPermissions for non-Anthropic providers and keeps auto mode disabled there', () => {
    const autoHome = fs.mkdtempSync(path.join(os.tmpdir(), 'danavam-auto-openai-'));
    const configDir = path.join(autoHome, '.danavam');
    fs.mkdirSync(configDir, { recursive: true });
    fs.writeFileSync(path.join(configDir, 'claude-settings.json'), JSON.stringify({
      env: { ANTHROPIC_BASE_URL: 'http://127.0.0.1:8083', ANTHROPIC_AUTH_TOKEN: 'proxy-token', ANTHROPIC_MODEL: 'provider/model' },
      permissions: { defaultMode: 'acceptEdits' }
    }, null, 2));
    fs.writeFileSync(path.join(configDir, 'claude-mode.json'), JSON.stringify({ provider: 'openai', model: 'provider/model' }, null, 2));
    const envFor = { HOME: autoHome, USERPROFILE: autoHome };
    try {
      const on = danavam(['claude', 'auto', 'on'], envFor);
      assert.strictEqual(on.code, 0, on.out);
      let settings = JSON.parse(fs.readFileSync(path.join(configDir, 'claude-settings.json'), 'utf8'));
      assert.strictEqual(settings.permissions.defaultMode, 'bypassPermissions');
      assert.strictEqual(settings.disableAutoMode, 'disable', 'non-Anthropic models cannot use Claude\'s classifier');
      assert.match(on.out, /bypassPermissions/);

      const off = danavam(['claude', 'auto', 'off'], envFor);
      assert.strictEqual(off.code, 0, off.out);
      settings = JSON.parse(fs.readFileSync(path.join(configDir, 'claude-settings.json'), 'utf8'));
      assert.strictEqual(settings.permissions.defaultMode, 'default');
      assert.strictEqual(settings.disableAutoMode, 'disable');
    } finally {
      try { fs.rmSync(autoHome, { recursive: true, force: true }); } catch {}
    }
  });

  it('clears stale acceptEdits and disableAutoMode when switching back to Anthropic', () => {
    const autoHome = fs.mkdtempSync(path.join(os.tmpdir(), 'danavam-auto-stale-'));
    const configDir = path.join(autoHome, '.danavam');
    fs.mkdirSync(configDir, { recursive: true });
    fs.writeFileSync(path.join(configDir, 'claude-settings.json'), JSON.stringify({
      env: {
        ANTHROPIC_BASE_URL: 'http://127.0.0.1:8083',
        ANTHROPIC_AUTH_TOKEN: 'proxy-token',
        ANTHROPIC_MODEL: 'old/model',
        CLAUDE_CODE_AUTO_MODE_SERVER: '0'
      },
      permissions: { defaultMode: 'acceptEdits', allow: ['CustomTool'] },
      disableAutoMode: 'disable'
    }, null, 2));
    fs.writeFileSync(path.join(configDir, 'claude-mode.json'), JSON.stringify({ provider: 'nvidia', model: 'old/model' }, null, 2));
    const envFor = { HOME: autoHome, USERPROFILE: autoHome };
    try {
      const setup = danavam(['claude', 'anthropic', 'sk-ant-test'], envFor);
      assert.strictEqual(setup.code, 0, setup.out);
      const settings = JSON.parse(fs.readFileSync(path.join(configDir, 'claude-settings.json'), 'utf8'));
      assert.strictEqual(settings.permissions.defaultMode, undefined, 'Claude must be able to use its own auto default');
      assert.ok(!('disableAutoMode' in settings), 'auto mode must not stay disabled');
      assert.strictEqual(settings.env.CLAUDE_CODE_AUTO_MODE_SERVER, undefined);
      assert.strictEqual(settings.env.ANTHROPIC_BASE_URL, undefined);
      assert.strictEqual(settings.env.ANTHROPIC_API_KEY, 'sk-ant-test');
      assert.ok(settings.permissions.allow.includes('CustomTool'));
      const mode = JSON.parse(fs.readFileSync(path.join(configDir, 'claude-mode.json'), 'utf8'));
      assert.strictEqual(mode.provider, 'anthropic');
      assert.strictEqual(mode.autoApprove, undefined, 'no explicit choice is remembered as no choice');
    } finally {
      try { fs.rmSync(autoHome, { recursive: true, force: true }); } catch {}
    }
  });
});

describe('free models, usage and hints', () => {
  it('lists free models, their limits and the waterfall', () => {
    const { code, out } = danavam(['free']);
    assert.strictEqual(code, 0, out);
    assert.match(out, /Free models and daily limits/);
    assert.match(out, /Request|requests\/day/);
    assert.match(out, /Waterfall after a limit/);
    assert.match(out, /nemotron/);
    assert.match(out, /gpt-oss-120b/);
  });

  it('prints machine-readable usage for scripts', () => {
    const { code, out } = danavam(['free', '--json']);
    assert.strictEqual(code, 0, out);
    const data = JSON.parse(out);
    assert.ok(Array.isArray(data.models) && data.models.length > 0);
    assert.ok(Array.isArray(data.waterfall) && data.waterfall.length > 0);
    assert.ok(data.providers.some(p => p.provider === 'nvidia'));
    assert.strictEqual(typeof data.day, 'string');
  });

  it('shows the same hints with danavam tips', () => {
    const { code, out } = danavam(['tips']);
    assert.strictEqual(code, 0, out);
    for (const command of ['/help', '/model', '/provider', '/effort', '/usage', '/close', '/clear', '/exit']) {
      assert.ok(out.includes(command), command + ' missing from tips');
    }
    assert.match(out, /danavam free/);
    assert.match(out, /Danavam keeps large conversations/);
  });

  it('documents --effort on ask and chat', () => {
    for (const command of ['ask', 'chat']) {
      const { code, out } = danavam([command, '--help']);
      assert.strictEqual(code, 0, out);
      assert.match(out, /--effort/);
      assert.match(out, /low \| medium \| high/);
    }
  });
});
