/**
 * The `claude danavam` PowerShell wrapper.
 *
 * These tests build the block in memory and parse it with PowerShell, so they
 * never touch the user's real profile.
 *
 * Run with: node --test test/claude-launcher.test.js
 */

const { describe, it, before, after } = require('node:test');
const assert = require('node:assert');
const { spawnSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const browserTools = require('../lib/browser-tools');
const launcher = require('../lib/claude-launcher');

let root;

before(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'danavam-launcher-'));
});

after(() => {
  try { fs.rmSync(root, { recursive: true, force: true }); } catch { /* busy */ }
});

describe('claude danavam launcher', () => {
  it('loads the browser MCP server and passes the permission mode', () => {
    const block = launcher.buildLauncherBlock({ browserPrompt: browserTools.CHAT_BROWSER_PROMPT });
    assert.ok(block.startsWith(launcher.PROFILE_START));
    assert.ok(block.endsWith(launcher.PROFILE_END));
    assert.match(block, /browser-mcp\.json/);
    assert.match(block, /--mcp-config/);
    assert.match(block, /--append-system-prompt/);
    assert.match(block, /opens automatically/);
    assert.match(block, /DANAVAM_BROWSER_PERMISSION_MODE/);
    assert.match(block, /DANAVAM_BROWSER_WORKING_DIR/);
    assert.match(block, /finally/);
    assert.match(block, /Remove-Item|previousBrowserMode/);
    // `/health` answers `{}` with `status: "ok"`, so a healthy proxy must not
    // look stopped and print "Starting Danavam proxy..." on every launch.
    assert.match(block, /proxyHealth\.status -ne 'ok'/);
  });

  it('keeps normal claude clean and makes Danavam mode authoritative', () => {
    const block = launcher.buildLauncherBlock({ browserPrompt: browserTools.CHAT_BROWSER_PROMPT });
    // The normal branch detects the local proxy and ignores stale variables.
    assert.match(block, /ignored stale proxy variables for normal claude/);
    assert.match(block, /danavamProxyPattern/);
    assert.match(block, /danavamProxyToken/);
    assert.match(block, /ANTHROPIC_BASE_URL/);
    // Danavam mode clears ambient ANTHROPIC_* and restores it afterwards.
    assert.match(block, /savedAnthropic/);
    assert.match(block, /GetEnvironmentVariable\(\$name, 'Process'\)/);
    assert.match(block, /Set-Item \('Env:' \+ \$name\)/);
  });

  it('quotes the prompt safely for PowerShell', () => {
    const block = launcher.buildLauncherBlock({ browserPrompt: "Danavam's browser is ready." });
    assert.match(block, /'Danavam''s browser is ready\.'/);
  });

  it('keeps the shared prompt on one line and safe for the .cmd shim', () => {
    assert.doesNotMatch(browserTools.CHAT_BROWSER_PROMPT, /["\r\n]/);
  });

  it('replaces current and legacy blocks without touching the rest', () => {
    const content = [
      '# user line',
      launcher.PROFILE_START,
      'old block',
      launcher.PROFILE_END,
      '# legacy block follows',
      '# >>> danav claude mode >>>',
      'old legacy block',
      '# <<< danav claude mode <<<',
      '# tail'
    ].join('\n');
    const result = launcher.stripManagedProfileBlocks(content);
    assert.strictEqual(result.removed, 2);
    assert.match(result.content, /# user line/);
    assert.match(result.content, /# tail/);
    assert.doesNotMatch(result.content, /old block|old legacy block/);
  });

  it('parses as PowerShell', { skip: process.platform !== 'win32' }, () => {
    const file = path.join(root, 'launcher.ps1');
    fs.writeFileSync(file, launcher.buildLauncherBlock({ browserPrompt: browserTools.CHAT_BROWSER_PROMPT }), 'utf8');
    const quoted = file.replace(/'/g, "''");
    const result = spawnSync('powershell', ['-NoProfile', '-Command',
      `$e = $null; [void][System.Management.Automation.Language.Parser]::ParseFile('${quoted}', [ref]$null, [ref]$e); if ($e.Count) { $e | ForEach-Object { $_.Message }; exit 1 }`
    ], { encoding: 'utf8', timeout: 30000 });
    assert.strictEqual(result.status, 0, (result.stdout || '') + (result.stderr || ''));
  });
});

// ── The POSIX wrapper (macOS and Linux) ───────────────────────────────
// A user installed Danavam on a Mac, installed Claude Code afterwards, and
// `claude danavam` did not exist: the wrapper was Windows-only. These tests
// run the real block in a real shell with a fake `claude` on PATH.

function findBash() {
  for (const candidate of ['bash', '/bin/bash', '/usr/bin/bash']) {
    const probe = spawnSync(candidate, ['-c', 'echo ok'], { encoding: 'utf8' });
    if (probe.status === 0 && /ok/.test(probe.stdout || '')) return candidate;
  }
  return null;
}

const BASH = findBash();
const POSIX_PROMPT = 'Browser tools open automatically.';

describe('claude danavam launcher (macOS and Linux)', () => {
  let shellRoot;
  let blockFile;
  let fakeHome;

  before(() => {
    shellRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'danavam-posix-'));
    fakeHome = path.join(shellRoot, 'home');
    fs.mkdirSync(path.join(fakeHome, '.danavam'), { recursive: true });
    fs.mkdirSync(path.join(shellRoot, 'bin'), { recursive: true });
    blockFile = path.join(shellRoot, 'block.sh');
    fs.writeFileSync(blockFile, launcher.buildPosixLauncherBlock({ browserPrompt: POSIX_PROMPT }), 'utf8');

    // A fake Claude Code that reports what it was given.
    const fakeClaude = path.join(shellRoot, 'bin', 'claude');
    fs.writeFileSync(fakeClaude, [
      '#!/bin/sh',
      'echo "ARGS: $*"',
      'echo "BASE=[${ANTHROPIC_BASE_URL}] KEY=[${ANTHROPIC_API_KEY}] TOK=[${ANTHROPIC_AUTH_TOKEN}] MODEL=[${ANTHROPIC_MODEL}]"',
      'echo "BROWSER=[${DANAVAM_BROWSER_PERMISSION_MODE}] DIR=[${DANAVAM_BROWSER_WORKING_DIR}]"',
      ''
    ].join('\n'), { mode: 0o755 });
    fs.chmodSync(fakeClaude, 0o755);
    // A fake `danavam`, so the proxy start the wrapper tries is harmless.
    const fakeDanavam = path.join(shellRoot, 'bin', 'danavam');
    fs.writeFileSync(fakeDanavam, '#!/bin/sh\nexit 0\n', { mode: 0o755 });
    fs.chmodSync(fakeDanavam, 0o755);

    fs.writeFileSync(path.join(fakeHome, '.danavam', 'claude-settings.json'),
      JSON.stringify({ env: { ANTHROPIC_BASE_URL: 'http://127.0.0.1:8083' } }));
    fs.writeFileSync(path.join(fakeHome, '.danavam', 'browser-mcp.json'), '{"mcpServers":{}}');
    fs.writeFileSync(path.join(fakeHome, '.danavam', 'proxy-token'), 'secret-token\n');
  });

  after(() => {
    try { fs.rmSync(shellRoot, { recursive: true, force: true }); } catch { /* busy */ }
  });

  // Run one command through the wrapper.
  // HOME, PATH and the ANTHROPIC_* variables are set inside the shell, not in
  // the child's environment: on Windows, Node resolves `bash` through the
  // environment it is given, and this session's own ANTHROPIC_* values must
  // not leak into the test.
  const ANTHROPIC_VARS = [
    'ANTHROPIC_BASE_URL', 'ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_API_KEY', 'ANTHROPIC_MODEL',
    'ANTHROPIC_SMALL_FAST_MODEL', 'ANTHROPIC_DEFAULT_HAIKU_MODEL', 'ANTHROPIC_DEFAULT_SONNET_MODEL',
    'ANTHROPIC_DEFAULT_OPUS_MODEL', 'CLAUDE_CODE_MAX_CONTEXT_TOKENS', 'CLAUDE_CODE_SUBAGENT_MODEL',
    'DANAVAM_BROWSER_PERMISSION_MODE', 'DANAVAM_BROWSER_WORKING_DIR', 'DANAVAM_PORT'
  ];

  function toPosixPath(file) {
    const probe = spawnSync(BASH, ['-c', `cygpath -u '${file}' 2>/dev/null || echo '${file}'`], { encoding: 'utf8' });
    return (probe.stdout || file).trim() || file;
  }

  function runShell(command, extraEnv = {}, { withClaude = true } = {}) {
    const home = toPosixPath(fakeHome);
    const bin = toPosixPath(path.join(shellRoot, 'bin'));
    const block = toPosixPath(blockFile);
    const script = [
      'unset ' + ANTHROPIC_VARS.join(' '),
      `export HOME='${home}'`,
      `export PATH='${(withClaude ? bin + ':' : '') + '/usr/bin:/bin'}'`,
      ...Object.entries(extraEnv).map(([key, value]) => `export ${key}='${String(value).replace(/'/g, "'\\''")}'`),
      `. '${block}'`,
      command
    ].join('\n');
    const result = spawnSync(BASH, ['-c', script], { encoding: 'utf8', timeout: 30000 });
    return { code: result.status, out: (result.stdout || '') + (result.stderr || '') };
  }

  it('builds a block the shell can parse', { skip: !BASH }, () => {
    const result = spawnSync(BASH, ['-n', blockFile], { encoding: 'utf8' });
    assert.strictEqual(result.status, 0, result.stderr);
  });

  it('never uses `exec` on the `command` builtin', () => {
    // `exec command claude` is not valid: exec needs a program. It failed with
    // "exec: command: not found" and no Claude Code started at all.
    const block = launcher.buildPosixLauncherBlock({ browserPrompt: POSIX_PROMPT });
    assert.doesNotMatch(block, /exec command /);
    assert.match(block, /unset -f claude/);
  });

  it('`claude danavam` runs Claude Code with the Danavam settings and browser tools', { skip: !BASH }, () => {
    fs.writeFileSync(path.join(fakeHome, '.danavam', 'claude-mode.json'),
      JSON.stringify({ autoApprove: true, provider: 'groq' }));
    const { out } = runShell('claude danavam --foo bar');
    assert.match(out, /--settings .*claude-settings\.json/);
    assert.match(out, /--permission-mode bypassPermissions/);
    assert.match(out, /--mcp-config .*browser-mcp\.json/);
    assert.match(out, /--append-system-prompt/);
    assert.match(out, /--foo bar/);
    assert.match(out, /BROWSER=\[bypassPermissions\]/);
    // No Danavam variable is exported into Claude Code's environment:
    // the settings file carries them.
    assert.match(out, /BASE=\[\] KEY=\[\] TOK=\[\] MODEL=\[\]/);
  });

  it('reads the permission mode that `danavam claude auto` saved', { skip: !BASH }, () => {
    fs.writeFileSync(path.join(fakeHome, '.danavam', 'claude-mode.json'),
      JSON.stringify({ autoApprove: false, provider: 'groq' }));
    assert.match(runShell('claude danavam').out, /--permission-mode default/);

    fs.writeFileSync(path.join(fakeHome, '.danavam', 'claude-mode.json'),
      JSON.stringify({ autoApprove: true, provider: 'anthropic' }));
    assert.match(runShell('claude danavam').out, /--permission-mode auto/);
  });

  it('leaves plain `claude` completely alone', { skip: !BASH }, () => {
    const { out } = runShell('claude --help');
    assert.match(out, /ARGS: --help/);
    assert.doesNotMatch(out, /--settings/);
    assert.doesNotMatch(out, /Danavam:/);
  });

  it('ignores stale Danavam variables for plain `claude`, and keeps a real key', { skip: !BASH }, () => {
    const { out } = runShell('claude --help', {
      ANTHROPIC_BASE_URL: 'http://localhost:8083',
      ANTHROPIC_AUTH_TOKEN: 'secret-token',
      ANTHROPIC_API_KEY: 'sk-ant-real',
      ANTHROPIC_MODEL: 'moonshotai/kimi-k3.1-pro'
    });
    assert.match(out, /ignored stale proxy variables/);
    assert.match(out, /BASE=\[\]/, 'the proxy URL must be dropped');
    assert.match(out, /TOK=\[\]/, 'the proxy token must be dropped');
    assert.match(out, /KEY=\[sk-ant-real\]/, "the user's own key must survive");
    assert.match(out, /MODEL=\[\]/, 'a non-Claude model must be dropped');
  });

  it('keeps a real Claude model and a custom gateway for plain `claude`', { skip: !BASH }, () => {
    const { out } = runShell('claude --help', {
      ANTHROPIC_BASE_URL: 'https://gateway.example.com',
      ANTHROPIC_API_KEY: 'sk-ant-real',
      ANTHROPIC_MODEL: 'claude-opus-5'
    });
    assert.doesNotMatch(out, /ignored stale proxy variables/);
    assert.match(out, /MODEL=\[claude-opus-5\]/);
  });

  it('says how to install Claude Code when it is missing', { skip: !BASH }, () => {
    const { code, out } = runShell('claude danavam', {}, { withClaude: false });
    assert.strictEqual(code, 127);
    assert.match(out, /npm install -g @anthropic-ai\/claude-code/);
  });

  it('says how to configure Danavam mode when the settings file is missing', { skip: !BASH }, () => {
    const settings = path.join(fakeHome, '.danavam', 'claude-settings.json');
    const saved = fs.readFileSync(settings, 'utf8');
    fs.rmSync(settings);
    try {
      const { code, out } = runShell('claude danavam');
      assert.strictEqual(code, 1);
      assert.match(out, /danavam claude <provider>/);
    } finally {
      fs.writeFileSync(settings, saved);
    }
  });

  it('leaves no variables behind in the shell it runs in', { skip: !BASH }, () => {
    const { out } = runShell('claude danavam >/dev/null 2>&1; echo "left=[$_danavam_home$_danavam_perm$_danavam_token]"');
    assert.match(out, /left=\[\]/);
  });
});

describe('where the wrapper is installed', () => {
  const join = (...parts) => parts.join('/');

  it('puts the wrapper in the file the user\'s own shell reads', () => {
    const zsh = launcher.posixProfileCandidates({ home: '/h', shell: '/bin/zsh', platform: 'darwin', join });
    assert.strictEqual(zsh[0], '/h/.zshrc');

    const bash = launcher.posixProfileCandidates({ home: '/h', shell: '/bin/bash', platform: 'linux', join });
    assert.strictEqual(bash[0], '/h/.bashrc');

    // macOS defaults to zsh when $SHELL says nothing.
    const mac = launcher.posixProfileCandidates({ home: '/h', shell: '', platform: 'darwin', join });
    assert.strictEqual(mac[0], '/h/.zshrc');
    const linux = launcher.posixProfileCandidates({ home: '/h', shell: '', platform: 'linux', join });
    assert.strictEqual(linux[0], '/h/.bashrc');
  });

  it('also writes every other start-up file that already exists, once', () => {
    const existing = new Set(['/h/.bashrc', '/h/.bash_profile', '/h/.zshrc']);
    const files = launcher.posixProfileCandidates({
      home: '/h', shell: '/bin/zsh', platform: 'darwin', join,
      fileExists: (f) => existing.has(f)
    });
    assert.deepStrictEqual(files, ['/h/.zshrc', '/h/.bashrc', '/h/.bash_profile']);
    assert.strictEqual(new Set(files).size, files.length, 'no file twice');
  });

  it('inserts, then replaces its own block, and never touches the rest', () => {
    const block = launcher.buildPosixLauncherBlock({ browserPrompt: POSIX_PROMPT });
    const first = launcher.insertManagedBlock('export PATH=/my/bin:$PATH\n', block);
    assert.strictEqual(first.status, 'written');
    assert.match(first.content, /export PATH=\/my\/bin/);
    assert.strictEqual(first.content.split(launcher.PROFILE_START).length - 1, 1);

    const second = launcher.insertManagedBlock(first.content, block);
    assert.strictEqual(second.status, 'written');
    assert.strictEqual(second.content.split(launcher.PROFILE_START).length - 1, 1, 'one block, not two');
    assert.match(second.content, /export PATH=\/my\/bin/);
  });

  it('refuses to take over a `claude` wrapper the user wrote', () => {
    const block = launcher.buildPosixLauncherBlock({ browserPrompt: POSIX_PROMPT });
    for (const own of ['claude() { echo mine; }', 'function claude { echo mine; }', 'alias claude="my-claude"']) {
      const result = launcher.insertManagedBlock(own + '\n', block);
      assert.strictEqual(result.status, 'foreign', own);
      assert.strictEqual(result.content, own + '\n');
    }
  });

  it('is removed again by stripping the markers', () => {
    const block = launcher.buildPosixLauncherBlock({ browserPrompt: POSIX_PROMPT });
    const written = launcher.insertManagedBlock('# mine\n', block).content;
    const stripped = launcher.stripManagedProfileBlocks(written);
    assert.strictEqual(stripped.removed, 1);
    assert.strictEqual(stripped.content.trim(), '# mine');
  });
});

describe('which shells load the wrapper', () => {
  it('says yes for zsh, bash and the sh family', () => {
    for (const shell of ['/bin/zsh', '/bin/bash', '/usr/local/bin/bash', '/bin/sh', '/bin/dash', '/bin/ksh']) {
      assert.strictEqual(launcher.shellLoadsWrapper(shell, 'darwin'), true, shell);
    }
    // No $SHELL (a script, a container) counts as supported.
    assert.strictEqual(launcher.shellLoadsWrapper('', 'linux'), true);
    // Windows has its own wrapper.
    assert.strictEqual(launcher.shellLoadsWrapper('/usr/bin/fish', 'win32'), true);
  });

  it('says no for a shell that never reads .zshrc or .bashrc', () => {
    // Reporting "ready" to a fish user was a lie: the wrapper is a zsh/bash
    // function, so `claude danavam` would not exist for them.
    for (const shell of ['/usr/bin/fish', '/opt/homebrew/bin/fish', '/usr/local/bin/nu', '/bin/csh', '/bin/tcsh']) {
      assert.strictEqual(launcher.shellLoadsWrapper(shell, 'darwin'), false, shell);
    }
  });
});
