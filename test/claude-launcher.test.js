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
