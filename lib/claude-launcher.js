/**
 * The shell wrapper that gives `claude danavam` its own settings,
 * permissions and Danavam browser tools.
 *
 * Windows gets a PowerShell function (`buildLauncherBlock`), macOS and Linux
 * a POSIX shell function (`buildPosixLauncherBlock`) for `~/.zshrc`,
 * `~/.bashrc` and `~/.bash_profile`. The two are kept in step: the same
 * settings file, the same permission mode, the same browser tools, the same
 * clean-up of stale variables for plain `claude`.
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
    "            if (-not $proxyHealth -or (($proxyHealth.status -ne 'ok') -and ($proxyHealth.ok -ne $true))) {",
    '                Write-Host "Starting Danavam proxy..." -ForegroundColor Cyan',
    '                danavam proxy start | Out-Null',
    '                Start-Sleep -Seconds 2',
    '            }',
    '        } catch {',
    '            Write-Host "Starting Danavam proxy..." -ForegroundColor Cyan',
    '            danavam proxy start | Out-Null',
    '            Start-Sleep -Seconds 2',
    '        }',
    '        $savedAnthropic = @{}',
    '        foreach ($name in @(\'ANTHROPIC_BASE_URL\', \'ANTHROPIC_AUTH_TOKEN\', \'ANTHROPIC_API_KEY\', \'ANTHROPIC_MODEL\', \'ANTHROPIC_SMALL_FAST_MODEL\', \'ANTHROPIC_DEFAULT_HAIKU_MODEL\', \'ANTHROPIC_DEFAULT_SONNET_MODEL\', \'ANTHROPIC_DEFAULT_OPUS_MODEL\', \'CLAUDE_CODE_MAX_CONTEXT_TOKENS\', \'CLAUDE_CODE_SUBAGENT_MODEL\')) {',
    '            $savedAnthropic[$name] = [Environment]::GetEnvironmentVariable($name, \'Process\')',
    '            Remove-Item (\'Env:\' + $name) -ErrorAction SilentlyContinue',
    '        }',
    '        try {',
    '            if ($permissionMode) {',
    '                & $claudeExe --settings $danavamSettings --permission-mode $permissionMode @browserArgs @rest',
    '            } else {',
    '                & $claudeExe --settings $danavamSettings @browserArgs @rest',
    '            }',
    '        } finally {',
    '            foreach ($name in $savedAnthropic.Keys) {',
    '                if ($null -ne $savedAnthropic[$name]) { Set-Item (\'Env:\' + $name) $savedAnthropic[$name] }',
    '            }',
    '            $env:DANAVAM_BROWSER_PERMISSION_MODE = $previousBrowserMode',
    '            $env:DANAVAM_BROWSER_WORKING_DIR = $previousBrowserDir',
    '        }',
    '    } else {',
    '        # A stale Danavam variable must never redirect normal `claude`.',
    '        # Only Danavam-owned values are removed; a real key or custom gateway',
    '        # is left alone. The permanent fix is `danavam claude off`.',
    '        $danavamTokenFile = Join-Path $HOME \'.danavam\\proxy-token\'',
    '        $danavamProxyToken = $null',
    '        if (Test-Path $danavamTokenFile) {',
    '            try { $danavamProxyToken = (Get-Content $danavamTokenFile -Raw).Trim() } catch { }',
    '        }',
    '        $danavamPort = if ($env:DANAVAM_PORT -match \'^\\d+$\') { $env:DANAVAM_PORT } else { \'8083\' }',
    '        $danavamProxyPattern = \'^https?://(127\\.0\\.0\\.1|localhost|\\[::1\\]):\' + [regex]::Escape($danavamPort) + \'/?$\'',
    '        if ($env:ANTHROPIC_BASE_URL -match $danavamProxyPattern) {',
    '            Remove-Item Env:ANTHROPIC_BASE_URL -ErrorAction SilentlyContinue',
    '            if ($danavamProxyToken -and $env:ANTHROPIC_AUTH_TOKEN -eq $danavamProxyToken) { Remove-Item Env:ANTHROPIC_AUTH_TOKEN -ErrorAction SilentlyContinue }',
    '            if ($danavamProxyToken -and $env:ANTHROPIC_API_KEY -eq $danavamProxyToken) { Remove-Item Env:ANTHROPIC_API_KEY -ErrorAction SilentlyContinue }',
    '            if ($env:ANTHROPIC_AUTH_TOKEN -eq \'nvidia-local-proxy\') { Remove-Item Env:ANTHROPIC_AUTH_TOKEN -ErrorAction SilentlyContinue }',
    '            if ($env:ANTHROPIC_API_KEY -eq \'nvidia-local-proxy\') { Remove-Item Env:ANTHROPIC_API_KEY -ErrorAction SilentlyContinue }',
    '            if ($env:ANTHROPIC_MODEL -and $env:ANTHROPIC_MODEL -notmatch \'^(sonnet|opus|haiku|anthropic/|claude[-.])\') { Remove-Item Env:ANTHROPIC_MODEL -ErrorAction SilentlyContinue }',
    '            Remove-Item Env:CLAUDE_CODE_MAX_CONTEXT_TOKENS, Env:ENABLE_TOOL_SEARCH, Env:CLAUDE_CODE_AUTO_MODE_SERVER -ErrorAction SilentlyContinue',
    '            Write-Host \'Danavam: ignored stale proxy variables for normal claude. Run: danavam claude off\' -ForegroundColor Yellow',
    '        }',
    '        & $claudeExe @args',
    '    }',
    '}',
    PROFILE_END
  ].join('\n');
}

/** A POSIX single-quoted string. Apostrophes are closed, escaped and reopened. */
function shQuote(value) {
  return "'" + String(value).replace(/'/g, "'\\''") + "'";
}

/**
 * Build the managed POSIX shell block (zsh and bash).
 *
 * `claude` stays normal; `claude danavam` runs Claude Code against
 * `~/.danavam/claude-settings.json`. Everything happens in a subshell, so the
 * caller's environment is never changed — that is the POSIX answer to the
 * save/restore the PowerShell block does.
 *
 * @param {{ browserPrompt?: string, port?: number }} options
 */
function buildPosixLauncherBlock({ browserPrompt = '', port = 8083 } = {}) {
  const defaultPort = String(Number(port) > 0 ? Number(port) : 8083);
  const browserLines = browserPrompt
    ? [
      '      if [ -f "$_danavam_mcp" ]; then',
      '        set -- --mcp-config "$_danavam_mcp" --append-system-prompt ' + shQuote(browserPrompt) + ' "$@"',
      '        DANAVAM_BROWSER_PERMISSION_MODE="${_danavam_perm:-default}"',
      '        DANAVAM_BROWSER_WORKING_DIR="$PWD"',
      '        export DANAVAM_BROWSER_PERMISSION_MODE DANAVAM_BROWSER_WORKING_DIR',
      '      fi'
    ]
    : ['      :'];

  return [
    PROFILE_START,
    '# Managed by Danavam. `claude` stays normal; `claude danavam` uses the local proxy.',
    '# Remove this block with `danavam claude off`.',
    'claude() {',
    '  # Local, so the function leaves nothing behind in the shell it runs in.',
    '  local _danavam_home _danavam_settings _danavam_mode _danavam_mcp _danavam_port _danavam_perm _danavam_token 2>/dev/null || true',
    '  _danavam_home="${HOME}/.danavam"',
    '  _danavam_settings="${_danavam_home}/claude-settings.json"',
    '  _danavam_mode="${_danavam_home}/claude-mode.json"',
    '  _danavam_mcp="${_danavam_home}/browser-mcp.json"',
    '  _danavam_port="${DANAVAM_PORT:-' + defaultPort + '}"',
    '  case "$_danavam_port" in (*[!0-9]*|"") _danavam_port=' + defaultPort + ' ;; esac',
    '  # `command -v claude` would find this function, not the program, so the',
    '  # test runs in a subshell with the function removed.',
    '  if ! ( unset -f claude 2>/dev/null; command -v claude >/dev/null 2>&1 ); then',
    '    echo "Claude Code is not installed. Install it with: npm install -g @anthropic-ai/claude-code" >&2',
    '    return 127',
    '  fi',
    '  if [ "$1" = "danavam" ]; then',
    '    shift',
    '    if [ ! -f "$_danavam_settings" ]; then',
    '      echo "Danavam mode is not configured yet. Run: danavam claude <provider>   (for example: danavam claude groq)" >&2',
    '      return 1',
    '    fi',
    '    # Permission mode, as `danavam claude auto` saved it.',
    '    _danavam_perm=""',
    '    if [ -f "$_danavam_mode" ]; then',
    '      if grep -q \'"autoApprove"[[:space:]]*:[[:space:]]*true\' "$_danavam_mode" 2>/dev/null; then',
    '        if grep -q \'"provider"[[:space:]]*:[[:space:]]*"anthropic"\' "$_danavam_mode" 2>/dev/null; then',
    '          _danavam_perm="auto"',
    '        else',
    '          _danavam_perm="bypassPermissions"',
    '        fi',
    '      elif grep -q \'"autoApprove"[[:space:]]*:[[:space:]]*false\' "$_danavam_mode" 2>/dev/null; then',
    '        _danavam_perm="default"',
    '      fi',
    '    fi',
    '    # The local proxy must be running before Claude Code starts.',
    '    if ! curl -fsS -m 3 "http://127.0.0.1:${_danavam_port}/health" >/dev/null 2>&1; then',
    '      echo "Starting Danavam proxy..." >&2',
    '      danavam proxy start >/dev/null 2>&1 || true',
    '    fi',
    '    (',
    '      # A subshell: the caller\'s environment is never touched.',
    '      unset ANTHROPIC_BASE_URL ANTHROPIC_AUTH_TOKEN ANTHROPIC_API_KEY ANTHROPIC_MODEL \\',
    '            ANTHROPIC_SMALL_FAST_MODEL ANTHROPIC_DEFAULT_HAIKU_MODEL \\',
    '            ANTHROPIC_DEFAULT_SONNET_MODEL ANTHROPIC_DEFAULT_OPUS_MODEL \\',
    '            CLAUDE_CODE_MAX_CONTEXT_TOKENS CLAUDE_CODE_SUBAGENT_MODEL',
    ...browserLines,
    '      # `exec` needs a program, not the `command` builtin, so the function',
    '      # is removed from this subshell first.',
    '      unset -f claude 2>/dev/null || true',
    '      if [ -n "$_danavam_perm" ]; then',
    '        exec claude --settings "$_danavam_settings" --permission-mode "$_danavam_perm" "$@"',
    '      else',
    '        exec claude --settings "$_danavam_settings" "$@"',
    '      fi',
    '    )',
    '    return $?',
    '  fi',
    '  # Normal `claude`. A stale Danavam variable must never redirect it; only',
    '  # Danavam-owned values are removed, a real key or custom gateway is kept.',
    '  _danavam_token=""',
    '  if [ -f "${_danavam_home}/proxy-token" ]; then',
    '    _danavam_token="$(tr -d "\\r\\n" < "${_danavam_home}/proxy-token" 2>/dev/null)"',
    '  fi',
    '  case "$ANTHROPIC_BASE_URL" in',
    '    "http://127.0.0.1:${_danavam_port}"|"http://127.0.0.1:${_danavam_port}/"|\\',
    '    "http://localhost:${_danavam_port}"|"http://localhost:${_danavam_port}/"|\\',
    '    "http://[::1]:${_danavam_port}"|"http://[::1]:${_danavam_port}/")',
    '      (',
    '        unset ANTHROPIC_BASE_URL CLAUDE_CODE_MAX_CONTEXT_TOKENS ENABLE_TOOL_SEARCH CLAUDE_CODE_AUTO_MODE_SERVER',
    '        { [ -n "$_danavam_token" ] && [ "$ANTHROPIC_AUTH_TOKEN" = "$_danavam_token" ] && unset ANTHROPIC_AUTH_TOKEN; } || :',
    '        { [ -n "$_danavam_token" ] && [ "$ANTHROPIC_API_KEY" = "$_danavam_token" ] && unset ANTHROPIC_API_KEY; } || :',
    '        { [ "$ANTHROPIC_AUTH_TOKEN" = "nvidia-local-proxy" ] && unset ANTHROPIC_AUTH_TOKEN; } || :',
    '        { [ "$ANTHROPIC_API_KEY" = "nvidia-local-proxy" ] && unset ANTHROPIC_API_KEY; } || :',
    '        case "$ANTHROPIC_MODEL" in',
    '          ""|sonnet*|opus*|haiku*|anthropic/*|claude-*|claude.*) : ;;',
    '          *) unset ANTHROPIC_MODEL ;;',
    '        esac',
    '        echo "Danavam: ignored stale proxy variables for normal claude. Run: danavam claude off" >&2',
    '        unset -f claude 2>/dev/null || true',
    '        exec claude "$@"',
    '      )',
    '      return $?',
    '      ;;',
    '  esac',
    '  command claude "$@"',
    '}',
    PROFILE_END
  ].join('\n');
}

// A `claude` function or alias the user wrote themselves. Danavam never
// replaces one: it would take over a command the user already owns.
const FOREIGN_POSIX_CLAUDE = /^\s*(claude\s*\(\s*\)|function\s+claude\b|alias\s+claude=)/m;
const FOREIGN_POWERSHELL_CLAUDE = /^\s*(function\s+claude\b|Set-Alias\s+claude\b)/m;

/**
 * The shell start-up files that should hold the `claude danavam` wrapper on
 * macOS and Linux. The file for the user's own shell comes first and is used
 * even when it does not exist yet; any other common file that already exists
 * follows, so the wrapper is there whichever one the terminal loads.
 *
 * Pure, so it can be tested for every platform from any platform.
 * @param {{ home: string, shell?: string, platform?: string, fileExists?: (p: string) => boolean, join?: (...parts: string[]) => string }} options
 */
function posixProfileCandidates({ home, shell = '', platform = process.platform, fileExists = () => false, join }) {
  const joinPath = join || ((...parts) => parts.join('/'));
  const zshrc = joinPath(home, '.zshrc');
  const bashrc = joinPath(home, '.bashrc');
  const bashProfile = joinPath(home, '.bash_profile');
  const preferred = /zsh/.test(shell) ? zshrc
    : /bash/.test(shell) ? bashrc
    : platform === 'darwin' ? zshrc
    : bashrc;
  const files = [preferred];
  for (const file of [zshrc, bashrc, bashProfile]) {
    if (!files.includes(file) && fileExists(file)) files.push(file);
  }
  return files;
}

/**
 * Does this shell load the wrapper? It is a zsh/bash function, so fish,
 * nushell, csh and friends never see it; there `danavam launch claude` is the
 * way into Danavam mode, and saying "ready" would be a lie.
 * An empty $SHELL counts as supported: it is the common case in a script.
 */
function shellLoadsWrapper(shell = '', platform = process.platform) {
  if (platform === 'win32') return true;
  const name = String(shell || '');
  if (!name) return true;
  return /(^|\/)(ba|z|k|a|da)?sh$/.test(name);
}

/**
 * Put a managed block into a start-up file's text, replacing an older Danavam
 * block if there is one. Nothing outside the markers is changed.
 * @returns {{ status: 'written'|'foreign', content: string }}
 */
function insertManagedBlock(content, block, foreignPattern = FOREIGN_POSIX_CLAUDE) {
  const current = String(content || '');
  const stripped = stripManagedProfileBlocks(current);
  if (stripped.removed > 0) {
    const before = stripped.content.slice(0, stripped.at).replace(/\s+$/, '');
    const after = stripped.content.slice(stripped.at).replace(/^\s+/, '');
    return {
      status: 'written',
      content: (before ? before + '\n\n' : '') + block + '\n' + (after ? '\n' + after : '')
    };
  }
  if (foreignPattern.test(current)) return { status: 'foreign', content: current };
  return {
    status: 'written',
    content: current.replace(/\s+$/, '') + (current.trim() ? '\n\n' : '') + block + '\n'
  };
}

module.exports = {
  PROFILE_START,
  PROFILE_END,
  LEGACY_PROFILE_MARKERS,
  psQuote,
  shQuote,
  stripManagedProfileBlocks,
  buildLauncherBlock,
  buildPosixLauncherBlock,
  posixProfileCandidates,
  shellLoadsWrapper,
  insertManagedBlock,
  FOREIGN_POSIX_CLAUDE,
  FOREIGN_POWERSHELL_CLAUDE
};
