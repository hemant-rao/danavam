/**
 * The PowerShell wrapper that gives `claude danavam` its own settings,
 * permissions and Danavam browser tools.
 *
 * The wrapper lives in the user's PowerShell profile. It is kept in this
 * module so it can be built and tested without touching the real profile.
 *
 * `claude` stays normal. Only `claude danavam` gets:
 *   - ~/.danavam/claude-settings.json (provider, proxy, permissions)
 *   - ~/.danavam/browser-mcp.json (the local browser MCP server)
 *   - the browser prompt, so a live-test request uses the tools directly
 *   - DANAVAM_BROWSER_PERMISSION_MODE / DANAVAM_BROWSER_WORKING_DIR, which
 *     the MCP server reads when Claude Code starts it.
 */

const PROFILE_START = '# >>> danavam claude mode >>>';
const PROFILE_END = '# <<< danavam claude mode <<<';

// Blocks written by earlier builds (the project was once called "danav"). They
// define `function claude` too, so they must be replaced, not treated as a
// foreign wrapper; otherwise `claude danavam` reaches Claude as a prompt.
const LEGACY_PROFILE_MARKERS = [
  ['# >>> danav claude mode >>>', '# <<< danav claude mode <<<']
];

/** A PowerShell single-quoted string. Apostrophes are doubled. */
function psQuote(value) {
  return "'" + String(value).replace(/'/g, "''") + "'";
}

// Remove every Danavam-managed block (current and legacy) from a profile script.
// Returns the remaining content, where the first block was, and how many were removed.
function stripManagedProfileBlocks(content) {
  const blocks = [];
  for (const [startMarker, endMarker] of [[PROFILE_START, PROFILE_END], ...LEGACY_PROFILE_MARKERS]) {
    let from = 0;
    for (;;) {
      const start = content.indexOf(startMarker, from);
      if (start === -1) break;
      const endAt = content.indexOf(endMarker, start);
      if (endAt === -1) break;
      blocks.push({ start, end: endAt + endMarker.length });
      from = endAt + endMarker.length;
    }
  }
  if (blocks.length === 0) return { content, at: -1, removed: 0 };
  blocks.sort((a, b) => a.start - b.start);
  let out = '';
  let pos = 0;
  for (const b of blocks) {
    out += content.slice(pos, b.start);
    pos = b.end;
  }
  out += content.slice(pos);
  return { content: out, at: blocks[0].start, removed: blocks.length };
}

/**
 * Build the managed PowerShell block.
 * @param {{ browserPrompt?: string }} options one-line browser instruction
 */
function buildLauncherBlock({ browserPrompt = '' } = {}) {
  const browserArgs = browserPrompt
    ? [
        '        $browserArgs = @()',
        '        if (Test-Path $danavamMcp) {',
        `            $browserArgs = @('--mcp-config', $danavamMcp, '--append-system-prompt', ${psQuote(browserPrompt)})`,
        '        }'
      ]
    : ['        $browserArgs = @()'];

  return [
    PROFILE_START,
    '# Managed by Danavam. `claude` stays normal; `claude danavam` uses the local proxy.',
    'function claude {',
    "    $danavamSettings = Join-Path $HOME '.danavam\\claude-settings.json'",
    "    $danavamMode = Join-Path $HOME '.danavam\\claude-mode.json'",
    "    $danavamMcp = Join-Path $HOME '.danavam\\browser-mcp.json'",
    '    $claudeExe = (Get-Command claude.exe -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1).Source',
    '    if (-not $claudeExe) {',
    '        $claudeExe = (Get-Command claude -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1).Source',
    '    }',
    '    if (-not $claudeExe) {',
    "        Write-Error 'Claude Code executable not found in PATH.'",
    '        return',
    '    }',
    "    if ($args.Count -gt 0 -and $args[0] -eq 'danavam') {",
    '        $rest = @($args | Select-Object -Skip 1)',
    '        $permissionMode = $null',
    '        if (Test-Path $danavamMode) {',
    '            try {',
    '                $mode = Get-Content $danavamMode -Raw | ConvertFrom-Json',
    "                if ($mode.autoApprove -eq $true) { if ($mode.provider -eq 'anthropic') { $permissionMode = 'auto' } else { $permissionMode = 'bypassPermissions' } }",
    "                elseif ($mode.autoApprove -eq $false) { $permissionMode = 'default' }",
    '            } catch { }',
    '        }',
    ...browserArgs,
    '        $previousBrowserMode = $env:DANAVAM_BROWSER_PERMISSION_MODE',
    '        $previousBrowserDir = $env:DANAVAM_BROWSER_WORKING_DIR',
    "        $env:DANAVAM_BROWSER_PERMISSION_MODE = if ($permissionMode) { $permissionMode } else { 'default' }",
    '        $env:DANAVAM_BROWSER_WORKING_DIR = (Get-Location).Path',
    // Ensure the local proxy is running before starting Claude
    '        try {',
    '            $proxyHealth = Invoke-RestMethod -Uri "http://127.0.0.1:8083/health" -Method Get -TimeoutSec 3 -ErrorAction SilentlyContinue',
    "            if (-not $proxyHealth -or $proxyHealth.ok -ne $true) {",
    '                Write-Host "Starting Danavam proxy..." -ForegroundColor Cyan',
    '                danavam proxy start | Out-Null',
    '                Start-Sleep -Seconds 2',
    '            }',
    '        } catch {',
    '            Write-Host "Starting Danavam proxy..." -ForegroundColor Cyan',
    '            danavam proxy start | Out-Null',
    '            Start-Sleep -Seconds 2',
    '        }',
    '        try {',
    '            if ($permissionMode) {',
    '                & $claudeExe --settings $danavamSettings --permission-mode $permissionMode @browserArgs @rest',
    '            } else {',
    '                & $claudeExe --settings $danavamSettings @browserArgs @rest',
    '            }',
    '        } finally {',
    '            $env:DANAVAM_BROWSER_PERMISSION_MODE = $previousBrowserMode',
    '            $env:DANAVAM_BROWSER_WORKING_DIR = $previousBrowserDir',
    '        }',
    '    } else {',
    '        & $claudeExe @args',
    '    }',
    '}',
    PROFILE_END
  ].join('\n');
}

module.exports = {
  PROFILE_START,
  PROFILE_END,
  LEGACY_PROFILE_MARKERS,
  psQuote,
  stripManagedProfileBlocks,
  buildLauncherBlock
};
