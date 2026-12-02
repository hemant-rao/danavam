#!/usr/bin/env node
/**
 * danavam — connect AI coding tools to any AI provider, with a local proxy
 * that can also drive a browser and this computer.
 *
 * Start here:
 *   danavam setup                 # one command: key, browser, proxy, tests
 *   danavam ask "<task>"          # let the AI use the browser / shell for you
 *   danavam selftest              # live-test every feature on this machine
 *   danavam --help                # every command, with examples
 */

const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { spawn, execSync, execFileSync } = require('child_process');
const { program } = require('commander');
const inquirer = require('inquirer').default;
const chalk = require('chalk').default;
const ora = require('ora').default;

const pkg = require('../package.json');

const PROXY_PORT = (() => {
  const port = parseInt(process.env.DANAVAM_PORT || '8083', 10);
  return Number.isInteger(port) && port > 0 && port < 65536 ? port : 8083;
})();
const PROXY_URL = 'http://127.0.0.1:' + PROXY_PORT;
const PROXY_PROVIDERS = ['nvidia', 'openai', 'openrouter'];

// Supported AI coding tools
const TOOLS = {
  claude: {
    name: 'Claude Code',
    configDir: '.claude',
    settingsFile: 'settings.json',
    envPrefix: 'ANTHROPIC_',
    cliCommand: 'claude',
    installHint: 'npm install -g @anthropic-ai/claude-code',
    providers: ['nvidia', 'anthropic', 'openai', 'openrouter']
  },
  aider: {
    name: 'Aider',
    configDir: '.aider',
    settingsFile: 'config.yml',
    envPrefix: 'AIDER_',
    cliCommand: 'aider',
    installHint: 'python -m pip install aider-install && aider-install',
    launchable: true,
    providers: ['anthropic', 'openai', 'openrouter']
  },
  cursor: {
    name: 'Cursor',
    configDir: '.cursor',
    settingsFile: 'settings.json',
    envPrefix: 'CURSOR_',
    cliCommand: 'cursor',
    installHint: 'Download from https://cursor.com',
    providers: ['anthropic', 'openai']
  },
  continue: {
    name: 'Continue',
    configDir: 'continue',
    settingsFile: 'config.json',
    envPrefix: 'CONTINUE_',
    cliCommand: 'continue',
    installHint: 'Install the "Continue" extension in VS Code',
    providers: ['anthropic', 'openai', 'ollama']
  }
};

// Supported providers per tool
const PROVIDERS = {
  anthropic: {
    name: 'Anthropic',
    keyPrefix: 'sk-ant-',
    keyUrl: 'https://console.anthropic.com/settings/keys',
    models: ['claude-sonnet-5-5', 'claude-opus-5-5', 'claude-haiku-5-5'],
    defaultModel: 'claude-sonnet-5-5',
    apiUrl: 'https://api.anthropic.com/v1/messages',
    envVars: { API_KEY: 'ANTHROPIC_API_KEY' }
  },
  nvidia: {
    name: 'NVIDIA NIM (free tier)',
    keyPrefix: 'nvapi-',
    keyUrl: 'https://build.nvidia.com/settings/api-keys',
    apiUrl: 'https://integrate.api.nvidia.com/v1/chat/completions',
    models: [
      'nvidia/nemotron-3.5-lightning-30b-a3b',
      'nvidia/nemotron-3-ultra-550b-a55b',
      'minimaxai/minimax-m3.1-flash',
      'moonshotai/kimi-k3.1-pro',
      'z-ai/glm-5.3-flash',
      'mistralai/mistral-large-4-1t-a52b'
    ],
    defaultModel: 'nvidia/nemotron-3.5-lightning-30b-a3b',
    envVars: { BASE_URL: 'ANTHROPIC_BASE_URL', AUTH_TOKEN: 'ANTHROPIC_AUTH_TOKEN', MODEL: 'ANTHROPIC_MODEL' },
    needsProxy: true,
    proxyPort: PROXY_PORT,
    proxyUrl: PROXY_URL,
    // Claude Code assumes 1M for unknown IDs; 256K is the NVIDIA endpoint's
    // documented window for the default model.
    claudeContextWindow: 262144
  },
  openai: {
    name: 'OpenAI',
    keyPrefix: 'sk-',
    keyUrl: 'https://platform.openai.com/api-keys',
    models: ['gpt-4o', 'gpt-4o-mini', 'gpt-4.1', 'gpt-4.1-mini'],
    defaultModel: 'gpt-4o',
    apiUrl: 'https://api.openai.com/v1/chat/completions',
    envVars: { API_KEY: 'OPENAI_API_KEY', BASE_URL: 'OPENAI_BASE_URL' },
    proxyPort: PROXY_PORT,
    proxyUrl: PROXY_URL
  },
  openrouter: {
    name: 'OpenRouter',
    keyPrefix: 'sk-or-',
    keyUrl: 'https://openrouter.ai/keys',
    models: ['openai/gpt-4o', 'openai/gpt-4o-mini', 'meta-llama/llama-3.3-70b-instruct'],
    defaultModel: 'openai/gpt-4o',
    apiUrl: 'https://openrouter.ai/api/v1/chat/completions',
    envVars: { API_KEY: 'OPENROUTER_API_KEY', BASE_URL: 'OPENROUTER_BASE_URL' },
    proxyPort: PROXY_PORT,
    proxyUrl: PROXY_URL
  },
  ollama: {
    name: 'Ollama (Local)',
    keyPrefix: '',
    keyUrl: 'https://ollama.com',
    models: ['llama3.1', 'codellama', 'mistral', 'qwen2.5-coder'],
    defaultModel: 'llama3.1',
    envVars: { BASE_URL: 'OLLAMA_BASE_URL' },
    needsProxy: false
  }
};

const homeDir = os.homedir();
const globalConfigDir = path.join(homeDir, '.danavam');
const proxyPidPath = path.join(globalConfigDir, 'proxy.pid');
const proxyLogPath = path.join(globalConfigDir, 'proxy.log');
const danavamClaudeSettingsPath = path.join(globalConfigDir, 'claude-settings.json');
const danavamClaudeModePath = path.join(globalConfigDir, 'claude-mode.json');
const DANAVAM_PROFILE_START = '# >>> danavam claude mode >>>';
const DANAVAM_PROFILE_END = '# <<< danavam claude mode <<<';

function printBanner() {
  console.log(chalk.cyan.bold('\n╔═════════════════════════════════════════════════════════╗'));
  const title = 'Danavam v' + pkg.version;
  const pad = 57 - title.length;
  console.log(chalk.cyan.bold('║' + ' '.repeat(Math.floor(pad / 2)) + title + ' '.repeat(Math.ceil(pad / 2)) + '║'));
  console.log(chalk.cyan.bold('║              One Danavam. Infinite Execution.             ║'));
  console.log(chalk.cyan.bold('║     Any AI provider · browser & system control · CLI    ║'));
  console.log(chalk.cyan.bold('╚═════════════════════════════════════════════════════════╝\n'));
}

function validateKey(prefix, key) {
  if (!prefix) return true;
  return key.startsWith(prefix) && key.length > 10;
}

function getToolConfigDir(toolId) {
  const tool = TOOLS[toolId];
  if (!tool) return null;
  return path.join(homeDir, tool.configDir);
}

function getToolSettingsPath(toolId) {
  const tool = TOOLS[toolId];
  if (!tool) return null;
  return path.join(getToolConfigDir(toolId), tool.settingsFile);
}

function getProviderKeyPath(toolId, providerId) {
  const tool = TOOLS[toolId];
  if (!tool) return null;
  const dir = getToolConfigDir(toolId);
  return path.join(dir, providerId + '-key.txt');
}

function readToolSettings(toolId) {
  const settingsPath = getToolSettingsPath(toolId);
  if (fs.existsSync(settingsPath)) {
    try {
      const content = fs.readFileSync(settingsPath, 'utf8');
      if (settingsPath.endsWith('.json')) return JSON.parse(content.replace(/^\uFEFF/, ''));
      if (settingsPath.endsWith('.yml') || settingsPath.endsWith('.yaml')) {
        const lines = content.split('\n');
        const obj = {};
        for (const line of lines) {
          const match = line.match(/^(\w+):\s*(.*)$/);
          if (match) obj[match[1]] = match[2].replace(/^["']|["']$/g, '');
        }
        return obj;
      }
      return {};
    } catch { return {}; }
  }
  return {};
}

function writeToolSettings(toolId, settings) {
  const settingsPath = getToolSettingsPath(toolId);
  const dir = path.dirname(settingsPath);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  
  // Only ~/.claude/settings.json is still written here (to remove legacy
  // Danavam variables); its other contents are preserved.
  if (settingsPath.endsWith('.json')) {
    fs.writeFileSync(settingsPath, JSON.stringify(settings, null, 2));
  } else if (settingsPath.endsWith('.yml') || settingsPath.endsWith('.yaml')) {
    const env = settings.env || {};
    const lines = Object.entries(env).map(([k, v]) => k + ': ' + JSON.stringify(String(v)));
    writePrivateFile(settingsPath, lines.join('\n'));
  }
}

function readJsonFile(file, fallback = {}) {
  try {
    if (!fs.existsSync(file)) return fallback;
    return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
  } catch {
    return fallback;
  }
}

function readDanavamClaudeSettings() {
  return readJsonFile(danavamClaudeSettingsPath, {});
}

function writeDanavamClaudeSettings(settings) {
  if (!fs.existsSync(globalConfigDir)) fs.mkdirSync(globalConfigDir, { recursive: true });
  fs.writeFileSync(danavamClaudeSettingsPath, JSON.stringify(settings, null, 2), { mode: 0o600 });
  if (process.platform !== 'win32') {
    try { fs.chmodSync(danavamClaudeSettingsPath, 0o600); } catch {}
  }
}

function readDanavamClaudeMode() {
  const mode = readJsonFile(danavamClaudeModePath, null);
  if (mode && mode.provider) return mode;

  const env = readDanavamClaudeSettings().env || {};
  if (env.ANTHROPIC_BASE_URL) {
    return { provider: 'nvidia', model: env.ANTHROPIC_MODEL || null };
  }
  if (env.ANTHROPIC_API_KEY) {
    return { provider: 'anthropic', model: env.ANTHROPIC_MODEL || null };
  }
  return null;
}

function writeDanavamClaudeMode(mode) {
  if (!fs.existsSync(globalConfigDir)) fs.mkdirSync(globalConfigDir, { recursive: true });
  fs.writeFileSync(danavamClaudeModePath, JSON.stringify(mode, null, 2), { mode: 0o600 });
  if (process.platform !== 'win32') {
    try { fs.chmodSync(danavamClaudeModePath, 0o600); } catch {}
  }
}

// Older Danavam releases wrote the proxy env into ~/.claude/settings.json.
function isDanavamProxyUrl(value) {
  if (typeof value !== 'string') return false;
  const match = value.trim().match(/^https?:\/\/(127\.0\.0\.1|localhost|\[::1\]):(\d+)\/?$/i);
  return Boolean(match) && (match[2] === '8083' || match[2] === String(PROXY_PORT));
}

// Remove only the values Danavam owns so normal `claude` is restored.
function stripDanavamEnvFromClaudeSettings() {
  const settings = readToolSettings('claude');
  const env = settings.env;
  if (!env) return false;

  let changed = false;
  const localProxy = isDanavamProxyUrl(env.ANTHROPIC_BASE_URL);

  if (localProxy) {
    delete env.ANTHROPIC_BASE_URL;
    delete env.ANTHROPIC_AUTH_TOKEN;
    delete env.CLAUDE_CODE_MAX_CONTEXT_TOKENS;
    if (!env.ANTHROPIC_API_KEY) delete env.ANTHROPIC_MODEL;
    changed = true;
  } else if (env.ANTHROPIC_AUTH_TOKEN === 'nvidia-local-proxy') {
    delete env.ANTHROPIC_AUTH_TOKEN;
    changed = true;
  }

  if (changed) {
    if (Object.keys(env).length === 0) delete settings.env;
    writeToolSettings('claude', settings);
  }
  return changed;
}

function getDanavamEnvInCurrentShell() {
  const found = [];
  if (isDanavamProxyUrl(process.env.ANTHROPIC_BASE_URL)) {
    found.push('ANTHROPIC_BASE_URL=' + process.env.ANTHROPIC_BASE_URL);
  }
  if (process.env.ANTHROPIC_AUTH_TOKEN === 'nvidia-local-proxy') {
    found.push('ANTHROPIC_AUTH_TOKEN=nvidia-local-proxy');
  }
  if (found.length > 0 && process.env.ANTHROPIC_MODEL) {
    found.push('ANTHROPIC_MODEL=' + process.env.ANTHROPIC_MODEL);
  }
  if (process.env.CLAUDE_CODE_MAX_CONTEXT_TOKENS) {
    found.push('CLAUDE_CODE_MAX_CONTEXT_TOKENS=' + process.env.CLAUDE_CODE_MAX_CONTEXT_TOKENS);
  }
  return found;
}

function showNormalClaudeInstructions() {
  console.log(chalk.cyan('\nNext steps:'));
  console.log(chalk.gray('  1. Open a new terminal (or run ') + chalk.bold('. $PROFILE') + chalk.gray(' in PowerShell).'));
  console.log(chalk.gray('  2. Run ') + chalk.bold('claude') + chalk.gray(' — that is normal Claude Code.'));
  console.log(chalk.gray('  3. If Claude says your OAuth session expired, run ') + chalk.bold('claude auth login') + chalk.gray(' once.'));
  console.log(chalk.gray('  4. To use Danavam again later, run ') + chalk.bold('claude danavam') + chalk.gray(' (or ') + chalk.bold('danavam launch claude') + chalk.gray(').\n'));
}

function restoreNormalClaude() {
  printBanner();
  console.log(chalk.cyan('🔄  Restoring normal Claude Code...\n'));

  const changed = stripDanavamEnvFromClaudeSettings();
  if (changed) {
    console.log(chalk.green('✅  Removed Danavam proxy variables from ~/.claude/settings.json'));
    console.log(chalk.gray('    Normal `claude` will use your own Anthropic login and settings.'));
    const danavamCommand = process.platform === 'win32' ? 'claude danavam' : 'danavam launch claude';
    console.log(chalk.gray('    Danavam mode is still configured: ') + chalk.cyan(danavamCommand));
  } else {
    console.log(chalk.green('✅  Normal Claude is already active.'));
    console.log(chalk.gray('    ~/.claude/settings.json has no Danavam proxy variables.'));
  }

  const shellVars = getDanavamEnvInCurrentShell();
  if (shellVars.length > 0) {
    console.log(chalk.yellow('\n⚠️  This terminal still has Danavam variables set:'));
    for (const line of shellVars) console.log(chalk.yellow('    ' + line));
    console.log(chalk.gray('\n    Remove them for this terminal:'));
    if (process.platform === 'win32') {
      console.log(chalk.bold('    Remove-Item Env:ANTHROPIC_BASE_URL, Env:ANTHROPIC_AUTH_TOKEN, Env:ANTHROPIC_MODEL, Env:CLAUDE_CODE_MAX_CONTEXT_TOKENS -ErrorAction SilentlyContinue'));
    } else {
      console.log(chalk.bold('    unset ANTHROPIC_BASE_URL ANTHROPIC_AUTH_TOKEN ANTHROPIC_MODEL CLAUDE_CODE_MAX_CONTEXT_TOKENS'));
    }
    console.log(chalk.gray('    They may also be saved permanently in your shell profile or Windows environment variables.'));
    console.log(chalk.gray('    See the README section "Switch between normal Claude and Danavam mode".'));
  }

  showNormalClaudeInstructions();
}

function getClaudeExecutable() {
  try {
    const raw = execSync('where claude', { encoding: 'utf8', windowsHide: true });
    const candidates = raw.split(/\r?\n/).map(s => s.trim()).filter(Boolean);
    return candidates.find(p => /\.exe$/i.test(p)) || candidates[0] || null;
  } catch {
    return null;
  }
}

function getPowerShellProfilePath() {
  if (process.platform !== 'win32') return null;
  for (const exe of ['powershell', 'pwsh']) {
    try {
      const out = execFileSync(exe, ['-NoProfile', '-Command', '$PROFILE.CurrentUserAllHosts'], {
        encoding: 'utf8',
        windowsHide: true
      }).trim();
      if (out) return out;
    } catch { /* try the next shell */ }
  }
  return path.join(homeDir, 'Documents', 'WindowsPowerShell', 'profile.ps1');
}

function ensureClaudeDanavamLauncher() {
  if (process.platform !== 'win32') {
    return { installed: false, reason: 'windows-only' };
  }

  const profilePath = getPowerShellProfilePath();
  if (!profilePath) return { installed: false, reason: 'no-profile' };

  const block = [
    DANAVAM_PROFILE_START,
    '# Managed by Danavam. `claude` stays normal; `claude danavam` uses the local proxy.',
    'function claude {',
    "    $danavamSettings = Join-Path $HOME '.danavam\\claude-settings.json'",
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
    '        & $claudeExe --settings $danavamSettings @rest',
    '    } else {',
    '        & $claudeExe @args',
    '    }',
    '}',
    DANAVAM_PROFILE_END
  ].join('\n');

  let content = '';
  if (fs.existsSync(profilePath)) {
    content = fs.readFileSync(profilePath, 'utf8');
  }

  const start = content.indexOf(DANAVAM_PROFILE_START);
  const end = content.indexOf(DANAVAM_PROFILE_END);

  if (start !== -1 && end > start) {
    content = content.slice(0, start) + block + content.slice(end + DANAVAM_PROFILE_END.length);
  } else {
    if (/^\s*function\s+claude\b/m.test(content) || /^\s*Set-Alias\s+claude\b/m.test(content)) {
      return { installed: false, reason: 'existing-claude-wrapper', profilePath };
    }
    content = content.replace(/\s+$/, '') + (content.trim() ? '\n\n' : '') + block + '\n';
  }

  fs.mkdirSync(path.dirname(profilePath), { recursive: true });
  fs.writeFileSync(profilePath, content, 'utf8');

  // A cmd-friendly fallback for shells that do not load the PowerShell profile.
  const npmBin = path.join(homeDir, 'AppData', 'Roaming', 'npm');
  if (fs.existsSync(npmBin)) {
    const claudeExe = getClaudeExecutable() || 'claude';
    const cmdPath = path.join(npmBin, 'claude-danavam.cmd');
    const command = claudeExe === 'claude' ? 'claude' : `"${claudeExe}"`;
    fs.writeFileSync(
      cmdPath,
      `@echo off\r\n${command} --settings "%USERPROFILE%\\.danavam\\claude-settings.json" %*\r\n`
    );
  }

  return { installed: true, profilePath };
}

// Remove the `claude danavam` PowerShell function and the cmd shim.
function removeClaudeDanavamLauncher() {
  if (process.platform !== 'win32') return false;
  let removed = false;
  const profilePath = getPowerShellProfilePath();
  try {
    if (profilePath && fs.existsSync(profilePath)) {
      const content = fs.readFileSync(profilePath, 'utf8');
      const start = content.indexOf(DANAVAM_PROFILE_START);
      const end = content.indexOf(DANAVAM_PROFILE_END);
      if (start !== -1 && end > start) {
        const next = (content.slice(0, start).replace(/\s+$/, '') + '\n' +
          content.slice(end + DANAVAM_PROFILE_END.length).replace(/^\s+/, '')).trim();
        fs.writeFileSync(profilePath, next ? next + '\n' : '', 'utf8');
        removed = true;
      }
    }
  } catch { /* best-effort */ }
  const cmdPath = path.join(process.env.APPDATA || path.join(homeDir, 'AppData', 'Roaming'), 'npm', 'claude-danavam.cmd');
  try {
    if (fs.existsSync(cmdPath)) { fs.unlinkSync(cmdPath); removed = true; }
  } catch {}
  return removed;
}

function writePrivateFile(file, content) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content, { mode: 0o600 });
  if (process.platform !== 'win32') {
    try { fs.chmodSync(file, 0o600); } catch {}
  }
}

function writeProviderKey(toolId, providerId, key) {
  const keyPath = getProviderKeyPath(toolId, providerId);
  if (!keyPath) throw new Error('Unknown tool: ' + toolId);
  writePrivateFile(keyPath, String(key).trim());
}

function readProviderKey(toolId, providerId) {
  const keyPath = getProviderKeyPath(toolId, providerId);
  if (keyPath && fs.existsSync(keyPath)) {
    return fs.readFileSync(keyPath, 'utf8').replace(/^\uFEFF/, '').trim() || null;
  }
  return null;
}

function readApiKeyFromSettings(toolId, providerId) {
  const provider = PROVIDERS[providerId];
  if (!provider || !provider.envVars?.API_KEY) return null;
  const envKey = provider.envVars.API_KEY;
  const settings = toolId === 'claude' ? readDanavamClaudeSettings() : readToolSettings(toolId);
  return settings.env?.[envKey] || null;
}

function getApiKey(toolId, providerId) {
  const keyFile = readProviderKey(toolId, providerId);
  if (keyFile) return keyFile;
  const keySettings = readApiKeyFromSettings(toolId, providerId);
  if (keySettings) return keySettings;
  return null;
}

// A provider key saved for any tool (the proxy reads the Claude copy).
function getAnyApiKey(providerId) {
  const order = ['claude', ...Object.keys(TOOLS).filter(t => t !== 'claude')];
  for (const toolId of order) {
    if (!TOOLS[toolId].providers.includes(providerId)) continue;
    const key = getApiKey(toolId, providerId);
    if (key) return key;
  }
  return null;
}

function readSecretFromStdin() {
  return new Promise((resolve, reject) => {
    if (process.stdin.isTTY) return reject(new Error('Pipe the key in, e.g.  echo $KEY | danavam setup --key -'));
    let data = '';
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', chunk => { data += chunk; });
    process.stdin.on('end', () => resolve(data.trim()));
    process.stdin.on('error', reject);
  });
}

/**
 * Find the API key for a provider without forcing it onto the command line
 * (where it would land in shell history):
 *   1. an explicit argument ("-" reads it from stdin)
 *   2. the DANAVAM_API_KEY environment variable
 *   3. a key already saved by Danavam
 *   4. a masked prompt (interactive terminals only)
 */
async function resolveApiKey(providerId, explicitKey, { prompt = true, preferSaved = true } = {}) {
  const provider = PROVIDERS[providerId];
  if (!provider.keyPrefix) return '';

  if (explicitKey === '-') return await readSecretFromStdin();
  if (explicitKey) return String(explicitKey).trim();
  if (process.env.DANAVAM_API_KEY) return process.env.DANAVAM_API_KEY.trim();

  if (preferSaved) {
    const saved = getAnyApiKey(providerId);
    if (saved) return saved;
  }

  if (prompt && process.stdin.isTTY) {
    console.log(chalk.gray('  Get a key at: ') + chalk.cyan(provider.keyUrl));
    const { apiKey } = await inquirer.prompt([{
      type: 'password',
      name: 'apiKey',
      message: 'Paste your ' + provider.name + ' API key:',
      mask: '*',
      validate: (input) => validateKey(provider.keyPrefix, input.trim()) || ('The key should start with ' + provider.keyPrefix)
    }]);
    return apiKey.trim();
  }
  return null;
}

// ─── Local proxy control ─────────────────────────────────────────────

const proxyTokenPath = path.join(globalConfigDir, 'proxy-token');

// The proxy requires this token on every route except /health, so other
// local programs and web pages cannot use your API key or run tools.
function getProxyToken() {
  if (process.env.DANAVAM_PROXY_TOKEN) return process.env.DANAVAM_PROXY_TOKEN;
  try {
    const existing = fs.readFileSync(proxyTokenPath, 'utf8').trim();
    if (/^[a-f0-9]{32,}$/i.test(existing)) return existing;
  } catch { /* create below */ }
  const token = crypto.randomBytes(24).toString('hex');
  writePrivateFile(proxyTokenPath, token);
  return token;
}

function proxyBaseUrl(port = PROXY_PORT) {
  return 'http://127.0.0.1:' + port;
}

async function fetchProxyHealth(port = PROXY_PORT, timeoutMs = 2000) {
  try {
    const res = await fetch(proxyBaseUrl(port) + '/health', { signal: AbortSignal.timeout(timeoutMs) });
    if (!res.ok) return null;
    const data = await res.json();
    return data && data.service === 'danavam-proxy' ? data : null;
  } catch {
    return null;
  }
}

function isPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    // Signal 0 checks existence on every platform, including Windows.
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err.code === 'EPERM';
  }
}

function getProxyPid() {
  try {
    const pid = parseInt(fs.readFileSync(proxyPidPath, 'utf8').trim(), 10);
    return isPidAlive(pid) ? pid : null;
  } catch {
    return null;
  }
}

function saveProxyPid(pid) {
  if (!fs.existsSync(globalConfigDir)) fs.mkdirSync(globalConfigDir, { recursive: true });
  fs.writeFileSync(proxyPidPath, String(pid));
}

function clearProxyPid() {
  try { fs.unlinkSync(proxyPidPath); } catch {}
}

function isProxyRunning() {
  return getProxyPid() !== null;
}

// Claude's Danavam profile must carry the current proxy token.
function syncClaudeProxyToken(token) {
  const settings = readDanavamClaudeSettings();
  if (!settings.env || !isDanavamProxyUrl(settings.env.ANTHROPIC_BASE_URL)) return false;
  if (settings.env.ANTHROPIC_AUTH_TOKEN === token) return false;
  settings.env.ANTHROPIC_AUTH_TOKEN = token;
  writeDanavamClaudeSettings(settings);
  return true;
}

function currentProxyProvider() {
  const mode = readDanavamClaudeMode();
  if (mode && PROXY_PROVIDERS.includes(mode.provider)) return mode.provider;
  for (const id of PROXY_PROVIDERS) {
    if (readProviderKey('claude', id)) return id;
  }
  return 'nvidia';
}

function proxyEnvironment(providerId, port = PROXY_PORT) {
  return {
    ...process.env,
    NODE_ENV: 'production',
    PORT: String(port),
    DANAVAM_PROVIDER: providerId,
    DANAVAM_PROXY_TOKEN: getProxyToken()
  };
}

/**
 * Start the background proxy (or reuse a healthy one) and wait until it
 * answers /health. A running proxy without token protection (from an older
 * Danavam) is restarted so the token is enforced.
 */
async function startProxy(port = PROXY_PORT, providerId = currentProxyProvider(), { restart = false } = {}) {
  const token = getProxyToken();
  syncClaudeProxyToken(token);

  const existing = await fetchProxyHealth(port);
  if (existing && !restart && existing.security?.token_required && existing.provider === providerId) {
    return { success: true, pid: existing.pid || getProxyPid(), message: 'Already running', health: existing };
  }
  if (existing) {
    await stopProxy(port);
  }

  const proxyScript = path.join(__dirname, '..', 'proxy', 'server.js');
  let logFd = null;
  try {
    fs.mkdirSync(globalConfigDir, { recursive: true });
    rotateLog();
    logFd = fs.openSync(proxyLogPath, 'a');
  } catch { /* logging is best-effort */ }

  const child = spawn(process.execPath, [proxyScript], {
    cwd: homeDir,
    detached: true,
    stdio: ['ignore', logFd === null ? 'ignore' : logFd, logFd === null ? 'ignore' : logFd],
    windowsHide: true,
    env: proxyEnvironment(providerId, port)
  });
  if (logFd !== null) {
    try { fs.closeSync(logFd); } catch {}
  }
  child.unref();

  let exited = null;
  child.once('exit', (code) => { exited = code; });

  const deadline = Date.now() + 20000;
  while (Date.now() < deadline) {
    const health = await fetchProxyHealth(port, 1500);
    if (health) {
      saveProxyPid(health.pid || child.pid);
      return { success: true, pid: health.pid || child.pid, message: 'Started', health };
    }
    if (exited !== null) break;
    await new Promise(r => setTimeout(r, 300));
  }

  const portBusy = exited === 0;
  return {
    success: false,
    message: portBusy
      ? `Port ${port} is used by another program. Stop it, or set DANAVAM_PORT to a free port.`
      : 'The proxy did not start. See the log: ' + proxyLogPath
  };
}

async function stopProxy(port = PROXY_PORT) {
  const health = await fetchProxyHealth(port);
  const pids = new Set([getProxyPid(), health?.pid].filter(pid => isPidAlive(pid)));
  if (pids.size === 0) {
    clearProxyPid();
    return { success: true, message: 'Not running' };
  }

  try {
    for (const pid of pids) {
      if (process.platform === 'win32') {
        execFileSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
      } else {
        process.kill(pid, 'SIGTERM');
      }
    }
  } catch (e) {
    return { success: false, message: e.message };
  }

  const deadline = Date.now() + 5000;
  while (Date.now() < deadline && await fetchProxyHealth(port, 500)) {
    await new Promise(r => setTimeout(r, 200));
  }
  clearProxyPid();
  return { success: true, message: 'Stopped' };
}

// Keep proxy.log from growing forever (rotates at 5 MB).
function rotateLog() {
  try {
    if (fs.statSync(proxyLogPath).size > 5 * 1024 * 1024) {
      fs.renameSync(proxyLogPath, proxyLogPath + '.1');
    }
  } catch { /* no log yet */ }
}

function getConfiguredTools() {
  const configured = [];
  for (const [toolId, tool] of Object.entries(TOOLS)) {
    if (toolId === 'claude') {
      const mode = readDanavamClaudeMode();
      if (mode && mode.provider && PROVIDERS[mode.provider] && tool.providers.includes(mode.provider)) {
        configured.push({
          toolId,
          providerId: mode.provider,
          tool,
          provider: PROVIDERS[mode.provider],
          settings: readDanavamClaudeSettings(),
          danavamMode: true
        });
      }
      continue;
    }

    const choice = readToolChoice(toolId);
    if (choice && tool.providers.includes(choice.provider)) {
      configured.push({
        toolId,
        providerId: choice.provider,
        tool,
        provider: PROVIDERS[choice.provider],
        settings: { env: {} },
        model: choice.model
      });
      continue;
    }

    // Configurations written by danavam 1.0.0
    const settings = readToolSettings(toolId);
    const env = settings.env || {};

    for (const providerId of tool.providers) {
      const provider = PROVIDERS[providerId];
      const keyEnv = provider.envVars.API_KEY;
      const baseUrlEnv = provider.envVars.BASE_URL;
      
      if (env[keyEnv] || (baseUrlEnv && env[baseUrlEnv])) {
        configured.push({ toolId, providerId, tool, provider, settings });
      }
    }
  }
  return configured;
}

class DanavamError extends Error {}

/**
 * Every delete in the CLI asks twice behind a red alert. Both questions
 * default to "No". Without a terminal it refuses unless --yes was given.
 * @param {string[]} items what will be deleted (one line each)
 */
async function confirmDeleteTwice(items, { yes = false } = {}) {
  const lines = (Array.isArray(items) ? items : [items]).filter(Boolean);
  console.log('');
  console.log(chalk.bgRed.white.bold('  ⚠  DELETE WARNING  '));
  console.log(chalk.red.bold('  This will permanently delete:'));
  for (const line of lines) console.log(chalk.red('    • ' + line));
  console.log(chalk.red('  It cannot be undone.'));
  console.log('');
  if (yes) {
    console.log(chalk.gray('  --yes given: skipping the two confirmations.'));
    return true;
  }
  if (!process.stdin.isTTY) {
    throw new DanavamError('Deleting needs two confirmations in a terminal. Run it in a terminal, or add --yes if you are sure.');
  }
  const { first } = await inquirer.prompt([
    { type: 'confirm', name: 'first', message: chalk.red.bold('Step 1/2: Delete this?'), default: false }
  ]);
  if (!first) { console.log(chalk.yellow('Cancelled — nothing was deleted.')); return false; }
  const { second } = await inquirer.prompt([
    { type: 'confirm', name: 'second', message: chalk.bgRed.white.bold(' Step 2/2: FINAL WARNING ') + chalk.red.bold(' Are you absolutely sure?'), default: false }
  ]);
  if (!second) { console.log(chalk.yellow('Cancelled — nothing was deleted.')); return false; }
  return true;
}

// Keys Danavam manages in its Claude profile. Everything else the user adds
// to ~/.danavam/claude-settings.json is preserved.
const DANAVAM_PROXY_ENV_KEYS = [
  'ANTHROPIC_BASE_URL', 'ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_MODEL', 'ENABLE_TOOL_SEARCH',
  'CLAUDE_CODE_AUTO_MODE_SERVER', 'CLAUDE_CODE_MAX_CONTEXT_TOKENS', 'ANTHROPIC_API_KEY'
];
const DANAVAM_MODE_ALLOW = ['mcp__browse__*', 'mcp__browse__execute', 'mcp__browse__status', 'mcp__browse__tabs'];

async function setupToolProvider(toolId, providerId, apiKey, model, autoRun, { quiet = false } = {}) {
  const tool = TOOLS[toolId];
  const provider = PROVIDERS[providerId];

  if (!tool || !provider) {
    throw new DanavamError('Unknown tool or provider: ' + toolId + ' ' + providerId);
  }
  if (!tool.providers.includes(providerId)) {
    throw new DanavamError(tool.name + ' does not support ' + provider.name + '. Supported: ' + tool.providers.join(', '));
  }

  const spinner = ora('Configuring ' + tool.name + ' with ' + provider.name + '...').start();

  if (!validateKey(provider.keyPrefix, apiKey || '')) {
    spinner.fail('Invalid ' + provider.name + ' API key');
    throw new DanavamError('The key should start with "' + provider.keyPrefix + '". Get one at ' + provider.keyUrl);
  }

  if (provider.keyPrefix) {
    writeProviderKey(toolId, providerId, apiKey);
    // The proxy always reads the Claude copy of a key.
    if (toolId !== 'claude' && PROXY_PROVIDERS.includes(providerId) && TOOLS.claude.providers.includes(providerId)) {
      writeProviderKey('claude', providerId, apiKey);
    }
  }

  if (toolId === 'claude') {
    const danavamSettings = readDanavamClaudeSettings();
    danavamSettings.env = danavamSettings.env || {};
    for (const key of DANAVAM_PROXY_ENV_KEYS) delete danavamSettings.env[key];

    if (providerId === 'anthropic') {
      danavamSettings.env.ANTHROPIC_API_KEY = apiKey;
      if (model) danavamSettings.env.ANTHROPIC_MODEL = model;
      delete danavamSettings.disableAutoMode;
    } else {
      const useModel = model || provider.defaultModel;

      danavamSettings.env.ANTHROPIC_BASE_URL = PROXY_URL;
      danavamSettings.env.ANTHROPIC_AUTH_TOKEN = getProxyToken();
      danavamSettings.env.ANTHROPIC_MODEL = useModel;
      // Non-Claude models often skip Claude Code's ToolSearch step, so MCP
      // tools stay deferred and get called with missing schemas. Load every
      // MCP definition upfront in Danavam mode; normal `claude` is untouched.
      danavamSettings.env.ENABLE_TOOL_SEARCH = 'false';
      // The proxy cannot forward Anthropic's server-side auto-mode checks to
      // OpenAI-compatible providers. Opt out so Claude Code uses its own
      // classifier instead of showing the "session isn't eligible" notice.
      danavamSettings.env.CLAUDE_CODE_AUTO_MODE_SERVER = '0';
      // Auto mode needs Anthropic's classifier. With a non-Claude provider it
      // either 404s or blocks actions, so Danavam sessions start in acceptEdits.
      danavamSettings.disableAutoMode = 'disable';
      // The browse MCP server is the supported browser path in Danavam mode.
      // Allow its tools so a normal request does not stall on a permission
      // prompt that non-Claude models handle poorly.
      const permissions = danavamSettings.permissions || {};
      permissions.defaultMode = permissions.defaultMode || 'acceptEdits';
      permissions.allow = [...new Set([...(Array.isArray(permissions.allow) ? permissions.allow : []), ...DANAVAM_MODE_ALLOW])];
      danavamSettings.permissions = permissions;
      if (provider.claudeContextWindow) {
        danavamSettings.env.CLAUDE_CODE_MAX_CONTEXT_TOKENS = String(provider.claudeContextWindow);
      }
    }

    writeDanavamClaudeSettings(danavamSettings);
    writeDanavamClaudeMode({
      provider: providerId,
      model: danavamSettings.env.ANTHROPIC_MODEL || null,
      updatedAt: new Date().toISOString()
    });

    if (PROXY_PROVIDERS.includes(providerId)) {
      spinner.text = 'Starting local proxy...';
      const proxyResult = await startProxy(PROXY_PORT, providerId, { restart: true });
      if (!proxyResult.success) {
        spinner.fail('Failed to start proxy');
        throw new DanavamError(proxyResult.message);
      }
    }

    stripDanavamEnvFromClaudeSettings();
    const launcher = process.env.DANAVAM_SKIP_LAUNCHER === '1'
      ? { installed: false, reason: 'skipped' }
      : ensureClaudeDanavamLauncher();

    spinner.succeed(tool.name + ' Danavam mode configured with ' + provider.name +
      (danavamSettings.env.ANTHROPIC_MODEL ? ' (' + danavamSettings.env.ANTHROPIC_MODEL + ')' : ''));
    if (!quiet) {
      console.log(chalk.cyan('    claude        ') + chalk.gray('→ normal Claude Code (untouched)'));
      console.log(chalk.cyan('    claude danavam  ') + chalk.gray('→ Claude Code through Danavam'));
      console.log(chalk.gray('    Back to normal any time: ') + chalk.bold('danavam claude off'));
      if (launcher.installed) {
        console.log(chalk.yellow('    Open a new terminal (or run ') + chalk.bold('. $PROFILE') + chalk.yellow(') before using `claude danavam`.'));
      } else if (launcher.reason === 'existing-claude-wrapper') {
        console.log(chalk.yellow('    Existing claude wrapper detected; use ') + chalk.bold('danavam launch claude') + chalk.yellow(' for Danavam mode.'));
      } else if (launcher.reason === 'windows-only') {
        console.log(chalk.gray('    On this platform start Danavam mode with: ') + chalk.bold('danavam launch claude'));
      }
      console.log();
    }

    if (autoRun) await launchTool(toolId, true);
    return;
  }

  // Other tools read their own config formats; Danavam records the choice in
  // ~/.danavam/tools.json and passes it to the tool at launch (Aider) or
  // prints the exact steps (GUI tools such as Cursor and Continue).
  const choices = readJsonFile(toolsConfigPath, {});
  choices[toolId] = { provider: providerId, model: model || provider.defaultModel, updatedAt: new Date().toISOString() };
  writePrivateFile(toolsConfigPath, JSON.stringify(choices, null, 2));

  spinner.succeed(tool.name + ' configured with ' + provider.name + ' (' + choices[toolId].model + ')');
  if (!quiet) printToolInstructions(toolId);

  if (autoRun && tool.launchable) {
    await launchTool(toolId);
  }
}

const toolsConfigPath = path.join(globalConfigDir, 'tools.json');

function readToolChoice(toolId) {
  const choice = readJsonFile(toolsConfigPath, {})[toolId];
  if (choice && PROVIDERS[choice.provider]) return choice;
  return null;
}

// Environment for tools that read standard provider variables (Aider).
function toolLaunchEnvironment(toolId) {
  const choice = readToolChoice(toolId);
  if (!choice) return { env: {}, args: [] };
  const key = getApiKey(toolId, choice.provider) || getAnyApiKey(choice.provider);
  const env = {};
  const args = [];
  if (choice.provider === 'anthropic') {
    env.ANTHROPIC_API_KEY = key;
    args.push('--model', choice.model);
  } else if (choice.provider === 'openai') {
    env.OPENAI_API_KEY = key;
    args.push('--model', choice.model);
  } else if (choice.provider === 'openrouter') {
    env.OPENROUTER_API_KEY = key;
    args.push('--model', choice.model.startsWith('openrouter/') ? choice.model : 'openrouter/' + choice.model);
  } else if (choice.provider === 'ollama') {
    env.OLLAMA_API_BASE = 'http://127.0.0.1:11434';
    args.push('--model', choice.model.startsWith('ollama') ? choice.model : 'ollama_chat/' + choice.model);
  }
  return { env, args };
}

function printToolInstructions(toolId) {
  const tool = TOOLS[toolId];
  const choice = readToolChoice(toolId);
  if (!choice) return;
  const provider = PROVIDERS[choice.provider];

  if (tool.launchable) {
    console.log(chalk.green('    Start it with: ') + chalk.bold('danavam launch ' + toolId));
    console.log(chalk.gray('    (Danavam passes your key and model to ' + tool.name + '; nothing is written to its config files.)\n'));
    return;
  }

  console.log(chalk.yellow('\n    ' + tool.name + ' is a desktop app, so finish these steps in it:'));
  if (toolId === 'cursor') {
    console.log('      1. Open Cursor → Settings → Models.');
    console.log('      2. Paste your ' + provider.name + ' key into the ' + (choice.provider === 'anthropic' ? 'Anthropic' : 'OpenAI') + ' API Key field and click Verify.');
    console.log('      3. Enable the model ' + chalk.bold(choice.model) + '.');
  } else if (toolId === 'continue') {
    console.log('      1. In VS Code, open the Continue panel → gear icon → "Open config".');
    console.log('      2. Add this model:');
    const snippet = choice.provider === 'ollama'
      ? `      - name: ${choice.model}\n        provider: ollama\n        model: ${choice.model}`
      : `      - name: ${choice.model}\n        provider: ${choice.provider}\n        model: ${choice.model}\n        apiKey: <your key>`;
    console.log(chalk.cyan('         models:\n' + snippet.replace(/^/gm, '   ')));
  }
  if (provider.keyPrefix) {
    console.log(chalk.gray('    Show your saved key with: ') + chalk.bold('danavam config --show ' + toolId + ':' + choice.provider));
  }
  console.log();
}

// One command line for spawn({ shell: true }): Node 24 deprecates an argument
// array together with a shell (DEP0190). Arguments with spaces are quoted.
function shellCommandLine(command, args) {
  return [command, ...args.map(a => (/[\s"]/.test(a) ? '"' + String(a).replace(/"/g, '\\"') + '"' : a))].join(' ');
}

async function launchTool(toolId, danavamMode = false) {
  const tool = TOOLS[toolId];
  console.log(chalk.cyan('\n🚀  Launching ' + tool.name + (danavamMode ? ' in Danavam mode' : '') + '...\n'));

  const useDanavamMode = danavamMode && toolId === 'claude';
  const args = useDanavamMode ? ['--settings', danavamClaudeSettingsPath] : [];

  if (useDanavamMode) {
    const settings = readDanavamClaudeSettings();
    if (isDanavamProxyUrl(settings.env?.ANTHROPIC_BASE_URL)) {
      const mode = readDanavamClaudeMode();
      const result = await startProxy(PROXY_PORT, mode?.provider || currentProxyProvider());
      if (!result.success) throw new DanavamError(result.message);
    }
  }

  // Run the real executable directly when we can find it; fall back to the
  // shell only to resolve .cmd shims (arguments are quoted).
  const exe = toolId === 'claude' && process.platform === 'win32' ? getClaudeExecutable() : null;
  const child = exe && /\.exe$/i.test(exe)
    ? spawn(exe, args, { stdio: 'inherit' })
    : spawn(shellCommandLine(tool.cliCommand, args), { stdio: 'inherit', shell: true });

  await new Promise((resolve, reject) => {
    child.on('error', () => reject(new DanavamError('Could not launch "' + tool.cliCommand + '". Install it: ' + tool.installHint)));
    child.on('close', (code) => {
      if (code === 127 || (process.platform === 'win32' && code === 9009)) {
        reject(new DanavamError('"' + tool.cliCommand + '" was not found. Install it: ' + tool.installHint));
      } else {
        process.exitCode = code || 0;
        resolve();
      }
    });
  });
}

async function chooseModel(providerId, currentModel) {
  const provider = PROVIDERS[providerId];
  const OTHER = '__other__';
  const choices = provider.models.map(m => ({ name: m + (m === provider.defaultModel ? chalk.gray('  (recommended)') : ''), value: m }));
  if (PROXY_PROVIDERS.includes(providerId) || providerId === 'anthropic') {
    choices.push({ name: 'Other… (type a model id; see `danavam models`)', value: OTHER });
  }
  const { model } = await inquirer.prompt([{
    type: 'select',
    name: 'model',
    message: 'Model:',
    choices,
    default: currentModel && provider.models.includes(currentModel) ? currentModel : provider.defaultModel
  }]);
  if (model !== OTHER) return model;
  const { custom } = await inquirer.prompt([{
    type: 'input',
    name: 'custom',
    message: 'Model id:',
    default: currentModel || provider.defaultModel,
    validate: v => /^[\w./:@-]{2,200}$/.test(v.trim()) || 'Letters, digits and . / : @ - _ only'
  }]);
  return custom.trim();
}

async function interactiveSetup(autoRun) {
  printBanner();
  
  const { toolId } = await inquirer.prompt([
    {
      type: 'select',
      name: 'toolId',
      message: 'Select your AI coding tool:',
      choices: Object.entries(TOOLS).map(([id, t]) => ({ 
        name: '🤖  ' + t.name, 
        value: id,
        short: t.name
      }))
    }
  ]);

  const tool = TOOLS[toolId];
  
  const providerChoices = tool.providers.map(pid => {
    const p = PROVIDERS[pid];
    return { 
      name: '🔑  ' + p.name + (p.keyPrefix ? ' (' + p.keyPrefix + '...)' : ''), 
      value: pid,
      short: p.name
    };
  });
  
  const { providerId } = await inquirer.prompt([
    {
      type: 'select',
      name: 'providerId',
      message: 'Select provider for ' + tool.name + ':',
      choices: providerChoices
    }
  ]);

  const apiKey = await askForKey(providerId);
  const model = await chooseModel(providerId);

  await setupToolProvider(toolId, providerId, apiKey, model, autoRun);
}

// Offer the saved key first, otherwise prompt (masked).
async function askForKey(providerId) {
  const provider = PROVIDERS[providerId];
  if (!provider.keyPrefix) return '';
  const saved = getAnyApiKey(providerId);
  if (saved) {
    const { reuse } = await inquirer.prompt([{
      type: 'confirm',
      name: 'reuse',
      message: 'Use your saved ' + provider.name + ' key (' + maskKey(saved) + ')?',
      default: true
    }]);
    if (reuse) return saved;
  }
  return resolveApiKey(providerId, undefined, { preferSaved: false });
}

async function showStatus() {
  printBanner();
  const configured = getConfiguredTools();
  const health = await fetchProxyHealth();

  if (configured.length === 0) {
    console.log(chalk.yellow('⚠️  Nothing is configured yet.'));
    console.log(chalk.cyan('\n   Run ') + chalk.bold('danavam setup') + chalk.cyan(' — one command sets everything up.\n'));
    return;
  }

  console.log(chalk.bold('Configured tools'));
  console.log('─'.repeat(60));

  for (const { toolId, providerId, tool, provider, settings, danavamMode, model } of configured) {
    const env = settings.env || {};
    console.log(chalk.green('\n🤖  ' + tool.name));
    console.log(chalk.gray('    Provider: ') + provider.name);
    const shownModel = model || env.ANTHROPIC_MODEL || readDanavamClaudeMode()?.model || provider.defaultModel;
    if (shownModel) console.log(chalk.gray('    Model:    ') + shownModel);
    if (provider.keyPrefix) {
      const key = getApiKey(toolId, providerId) || getAnyApiKey(providerId);
      console.log(chalk.gray('    API key:  ') + (key ? chalk.green('saved (' + maskKey(key) + ')') : chalk.red('missing — run danavam setup')));
    }
    if (danavamMode) {
      console.log(chalk.gray('    Start:    ') + chalk.cyan('claude danavam') + chalk.gray('  (normal `claude` is untouched; undo with ') + chalk.bold('danavam claude off') + chalk.gray(')'));
    } else if (tool.launchable) {
      console.log(chalk.gray('    Start:    ') + chalk.cyan('danavam launch ' + toolId));
    } else {
      console.log(chalk.gray('    Setup:    ') + chalk.cyan('danavam ' + toolId + ' ' + providerId) + chalk.gray(' shows the steps for the app'));
    }
  }

  console.log('\n' + chalk.bold('Local proxy'));
  console.log('─'.repeat(60));
  if (health) {
    console.log(chalk.green('    Running') + chalk.gray(' on ' + PROXY_URL + ' · provider ' + health.provider + ' · ' + health.tools_available + ' built-in tools'));
    console.log(chalk.gray('    Token:    ') + (health.security?.token_required ? chalk.green('required') : chalk.yellow('not required (restart with `danavam proxy restart`)')));
    if (health.working_dir) console.log(chalk.gray('    Tools work in: ') + health.working_dir);
  } else {
    console.log(chalk.yellow('    Stopped') + chalk.gray('  →  start it with ') + chalk.bold('danavam proxy start'));
  }
  const auto = require('../lib/autostart').status();
  console.log(chalk.gray('    Autostart: ') + (auto.enabled ? chalk.green('on') : chalk.gray('off (danavam autostart enable)')));
  console.log();
}

function printNextSteps() {
  console.log(chalk.bold('Try it:'));
  console.log('  ' + chalk.cyan('danavam ask "open https://example.com and tell me the heading"'));
  console.log('  ' + chalk.cyan('danavam ask "list the files in this folder and summarise package.json"'));
  console.log('  ' + chalk.cyan('claude danavam') + chalk.gray('            # Claude Code through Danavam'));
  console.log('  ' + chalk.cyan('danavam selftest --live') + chalk.gray('   # test everything, including the AI'));
  console.log('  ' + chalk.cyan('danavam --help') + chalk.gray('            # all commands with examples\n'));
}

// ─── danavam setup ─────────────────────────────────────────────────────

function findPlaywrightCli() {
  try {
    return path.join(path.dirname(require.resolve('playwright/package.json')), 'cli.js');
  } catch {
    return null;
  }
}

function chromiumInstalled() {
  try {
    const { chromium } = require('playwright');
    const exe = chromium.executablePath();
    return Boolean(exe && fs.existsSync(exe));
  } catch {
    return false;
  }
}

async function installChromium() {
  const cli = findPlaywrightCli();
  if (!cli) throw new DanavamError('Playwright is missing. Reinstall Danavam: npm install -g danavam');
  await new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [cli, 'install', 'chromium'], { stdio: 'inherit' });
    child.on('error', reject);
    child.on('close', code => (code === 0 ? resolve() : reject(new DanavamError('Browser download failed (exit ' + code + '). Check your internet connection and run `danavam setup` again.'))));
  });
}

async function runSetup(options = {}) {
  printBanner();
  const interactive = process.stdin.isTTY && !options.yes;
  const step = (n, total, text) => console.log(chalk.cyan.bold(`\n[${n}/${total}] `) + chalk.bold(text));
  const TOTAL = 6;

  // 1. System check
  step(1, TOTAL, 'Checking your system');
  const [major, minor] = process.versions.node.split('.').map(Number);
  if (major < 22 || (major === 22 && minor < 13)) {
    throw new DanavamError('Node.js 22.13 or newer is required (you have ' + process.version + '). Download it from https://nodejs.org');
  }
  console.log(chalk.green('  ✔ ') + 'Node.js ' + process.version + ' on ' + os.type() + ' ' + os.arch());
  const claudeInstalled = Boolean(getClaudeExecutable());
  console.log((claudeInstalled ? chalk.green('  ✔ ') : chalk.gray('  • ')) + 'Claude Code ' + (claudeInstalled ? 'found' : 'not found (optional: npm install -g @anthropic-ai/claude-code)'));

  // 2. Provider, key and model
  step(2, TOTAL, 'AI provider and API key');
  const toolId = options.tool || 'claude';
  if (!TOOLS[toolId]) throw new DanavamError('Unknown tool: ' + toolId + '. Choose: ' + Object.keys(TOOLS).join(', '));
  const tool = TOOLS[toolId];

  let providerId = options.provider;
  if (!providerId && interactive) {
    const { chosen } = await inquirer.prompt([{
      type: 'select',
      name: 'chosen',
      message: 'Which AI provider?',
      choices: tool.providers.map(id => ({
        name: PROVIDERS[id].name + (id === 'nvidia' ? chalk.gray('  — free key at build.nvidia.com (recommended)') : '') +
          (getAnyApiKey(id) ? chalk.green('  [key saved]') : ''),
        value: id
      })),
      default: readDanavamClaudeMode()?.provider || tool.providers[0]
    }]);
    providerId = chosen;
  }
  providerId = providerId || readDanavamClaudeMode()?.provider || tool.providers[0];
  if (!tool.providers.includes(providerId)) {
    throw new DanavamError(tool.name + ' cannot use ' + providerId + '. Choose one of: ' + tool.providers.join(', '));
  }
  const provider = PROVIDERS[providerId];

  let apiKey = interactive && !options.key ? await askForKey(providerId) : await resolveApiKey(providerId, options.key, { prompt: false });
  if (provider.keyPrefix && !apiKey) {
    throw new DanavamError('No API key. Get one at ' + provider.keyUrl + ' and run:\n   danavam setup --provider ' + providerId + ' --key <your-key>\n   (or set the DANAVAM_API_KEY environment variable)');
  }
  if (provider.keyPrefix && !validateKey(provider.keyPrefix, apiKey)) {
    throw new DanavamError('That does not look like a ' + provider.name + ' key (it should start with "' + provider.keyPrefix + '").');
  }
  console.log(chalk.green('  ✔ ') + provider.name + (provider.keyPrefix ? ' key ' + maskKey(apiKey) : ''));

  let model = options.model;
  if (!model && interactive) model = await chooseModel(providerId, readDanavamClaudeMode()?.provider === providerId ? readDanavamClaudeMode()?.model : null);
  model = model || provider.defaultModel;
  console.log(chalk.green('  ✔ ') + 'Model ' + model);

  // 3. Verify the key
  step(3, TOTAL, 'Verifying the key with ' + provider.name);
  if (options.verify === false || !provider.keyPrefix) {
    console.log(chalk.gray('  • skipped'));
  } else {
    const spinner = ora('Contacting ' + provider.name + '...').start();
    const check = await validateKeyWithAPI(providerId, apiKey, model);
    if (check.ok) {
      spinner.succeed('Key accepted' + (check.note ? chalk.gray(' (' + check.note + ')') : ''));
    } else if (check.reason === 'auth') {
      spinner.fail('The provider rejected this key.');
      throw new DanavamError('Check the key at ' + provider.keyUrl + ' and run `danavam setup` again.');
    } else {
      spinner.warn('Could not verify the key: ' + check.message + chalk.gray(' (continuing)'));
    }
  }

  // 4. Browser engine
  step(4, TOTAL, 'Browser engine for automation');
  if (options.browser === false) {
    console.log(chalk.gray('  • skipped (--no-browser)'));
  } else if (chromiumInstalled()) {
    console.log(chalk.green('  ✔ ') + 'Chromium is installed');
  } else {
    console.log(chalk.gray('  Downloading Chromium (one time, ~150 MB)...'));
    await installChromium();
    console.log(chalk.green('  ✔ ') + 'Chromium installed');
  }

  // 5. Configure the tool and start the proxy
  step(5, TOTAL, 'Configuring ' + tool.name + ' and the local proxy');
  await setupToolProvider(toolId, providerId, apiKey, model, false, { quiet: true });
  if (PROXY_PROVIDERS.includes(providerId) && toolId !== 'claude') {
    // Store the key where the proxy reads it and start the proxy for `danavam ask`.
    writeProviderKey('claude', providerId, apiKey);
  }
  if (PROXY_PROVIDERS.includes(providerId)) {
    const started = await startProxy(PROXY_PORT, providerId);
    if (!started.success) throw new DanavamError(started.message);
    console.log(chalk.green('  ✔ ') + 'Proxy running on ' + PROXY_URL + chalk.gray(' (token-protected, loopback only)'));
  } else {
    console.log(chalk.gray('  • ' + provider.name + ' does not need the proxy. `danavam ask` works with NVIDIA, OpenAI or OpenRouter keys.'));
  }

  let autostart = options.autostart;
  if (autostart === undefined && interactive && PROXY_PROVIDERS.includes(providerId)) {
    const { enable } = await inquirer.prompt([{
      type: 'confirm',
      name: 'enable',
      message: 'Start the proxy automatically when you log in?',
      default: false
    }]);
    autostart = enable;
  }
  if (autostart) {
    const result = require('../lib/autostart').enable();
    console.log(chalk.green('  ✔ ') + 'Autostart enabled' + chalk.gray(' (' + result.file + ')'));
  }

  // 6. Self-test
  step(6, TOTAL, 'Testing everything on this machine');
  if (options.test === false) {
    console.log(chalk.gray('  • skipped (--no-test)'));
  } else {
    const { summary } = await runSelfTestCommand({ browser: options.browser !== false, compact: true });
    if (summary.fail > 0) {
      console.log(chalk.yellow('\n⚠️  Setup finished, but ' + summary.fail + ' check(s) failed. Run `danavam selftest` for details.'));
      process.exitCode = 1;
      return;
    }
  }

  console.log(chalk.green.bold('\n🎉  Danavam is ready.\n'));
  if (toolId !== 'claude') printToolInstructions(toolId);
  printNextSteps();
}

// ─── danavam selftest ──────────────────────────────────────────────────

async function runSelfTestCommand(options = {}) {
  const selftest = require('../lib/selftest');
  const icons = { pass: chalk.green('✔'), fail: chalk.red('✖'), warn: chalk.yellow('!'), skip: chalk.gray('-') };
  let group = null;
  const mode = readDanavamClaudeMode();
  const provider = options.provider || (mode && PROXY_PROVIDERS.includes(mode.provider) ? mode.provider : currentProxyProvider());

  if (!options.compact && !options.json) {
    printBanner();
    console.log(chalk.bold('Live self-test') + chalk.gray(' — runs real browser, shell and proxy checks in a temporary folder.'));
    console.log(chalk.gray('Your settings, keys and running proxy are not changed.\n'));
  }

  const report = await selftest.run({
    browser: options.browser !== false,
    headed: options.headed === true,
    live: options.live === true,
    provider,
    model: options.model || (mode?.provider === provider ? mode.model : undefined) || PROVIDERS[provider]?.defaultModel,
    keyPath: getProviderKeyPath('claude', provider),
    onResult: (r) => {
      if (options.json) return;
      if (options.compact && r.status === 'pass') return;
      if (r.group !== group && !options.compact) {
        group = r.group;
        console.log(chalk.bold('\n' + r.group));
      }
      const detail = r.detail ? chalk.gray(' — ' + r.detail) : '';
      const time = r.ms > 1500 ? chalk.gray(' (' + (r.ms / 1000).toFixed(1) + 's)') : '';
      console.log('  ' + icons[r.status] + ' ' + (options.compact ? r.group + ': ' : '') + r.name + detail + time);
    }
  });

  const { summary } = report;
  if (options.json) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    const line = `${summary.pass} passed, ${summary.fail} failed, ${summary.warn} warnings, ${summary.skip} skipped`;
    console.log('\n' + (summary.fail ? chalk.red.bold('✖ ' + line) : chalk.green.bold('✔ ' + line)));
    if (!options.compact && !options.live && summary.fail === 0) {
      console.log(chalk.gray('  Add --live to also test the real AI provider with your key.'));
    }
  }
  if (summary.fail > 0 && !options.compact) process.exitCode = 1;
  return report;
}

// ─── danavam ask ───────────────────────────────────────────────────────

async function runAsk(promptParts, options) {
  let prompt = promptParts.join(' ').trim();
  if (!prompt && !process.stdin.isTTY) prompt = (await readSecretFromStdin()).trim();
  if (!prompt) throw new DanavamError('Tell Danavam what to do, e.g.  danavam ask "open https://example.com and read the heading"');

  const providerId = options.provider || currentProxyProvider();
  if (!PROXY_PROVIDERS.includes(providerId)) {
    throw new DanavamError('`danavam ask` needs an NVIDIA, OpenAI or OpenRouter key. Run `danavam setup`.');
  }
  if (!getApiKey('claude', providerId)) {
    throw new DanavamError('No ' + PROVIDERS[providerId].name + ' key saved. Run `danavam setup` first.');
  }

  const workDir = path.resolve(options.dir || process.cwd());
  if (!fs.existsSync(workDir) || !fs.statSync(workDir).isDirectory()) {
    throw new DanavamError('Not a directory: ' + workDir);
  }

  const started = await startProxy(PROXY_PORT, providerId);
  if (!started.success) throw new DanavamError(started.message);

  const mode = readDanavamClaudeMode();
  const model = options.model || (mode?.provider === providerId ? mode.model : null) || PROVIDERS[providerId].defaultModel;
  const spinner = options.json ? null : ora({ text: 'Working on it' + (options.tools === false ? '' : ' (the AI may use the browser and shell)') + '...', discardStdin: false }).start();
  const t0 = Date.now();

  let res;
  try {
    res = await fetch(PROXY_URL + '/v1/messages', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer ' + getProxyToken(),
        'x-session-id': 'danavam-ask',
        'x-danavam-workdir': encodeURIComponent(workDir)
      },
      body: JSON.stringify({
        model,
        max_tokens: Math.min(Math.max(parseInt(options.maxTokens, 10) || 4096, 64), 32000),
        max_tool_turns: Math.min(Math.max(parseInt(options.turns, 10) || 12, 1), 25),
        danavam_tools: options.tools !== false,
        system: options.system,
        messages: [{ role: 'user', content: prompt }]
      }),
      signal: AbortSignal.timeout(15 * 60 * 1000)
    });
  } catch (err) {
    spinner?.fail('Request failed');
    throw new DanavamError('Could not reach the proxy: ' + err.message + '. Try `danavam proxy restart`.');
  }

  const data = await res.json().catch(() => ({}));
  const tools = (res.headers.get('x-danavam-tools') || '').split(',').filter(Boolean);

  if (options.json) {
    console.log(JSON.stringify({ status: res.status, model: res.headers.get('x-danavam-model'), tools, response: data }, null, 2));
    if (!res.ok) process.exitCode = 1;
    return;
  }

  if (!res.ok) {
    spinner.fail('The AI request failed');
    throw new DanavamError(data.error?.message || 'HTTP ' + res.status);
  }

  spinner.succeed('Done in ' + ((Date.now() - t0) / 1000).toFixed(1) + 's' + chalk.gray(' · ' + (res.headers.get('x-danavam-model') || model)));
  if (tools.length) {
    console.log(chalk.gray('  Tools used: ') + tools.map(t => {
      const [name, state] = t.split(':');
      return state === 'ok' ? chalk.cyan(name) : chalk.red(name + ' (failed)');
    }).join(chalk.gray(' → ')));
  }
  const text = (data.content || []).filter(b => b.type === 'text').map(b => b.text).join('\n').trim();
  console.log('\n' + (text || chalk.gray('(the model returned no text)')) + '\n');
}

// ─── Main CLI ────────────────────────────────────────────────────────

const examples = (lines) => '\nExamples:\n' + lines.map(l => '  $ ' + l).join('\n') + '\n';

program
  .name('danavam')
  .usage('<command> [options]')
  .description('Connect AI coding tools to any AI provider — and let the AI use your browser and shell.')
  .version(pkg.version, '-V, --version', 'Show the Danavam version')
  .helpOption('-h, --help', 'Show help (add it to any command for examples)')
  .addHelpText('after', `
Getting started:
  $ danavam setup                         # one command: key, browser, proxy, self-test
  $ danavam ask "open example.com and tell me the heading"
  $ danavam selftest                      # live-test every feature on this machine

Claude Code:
  $ claude danavam                        # Claude Code through Danavam (after setup)
  $ danavam claude nvidia                 # switch Claude's Danavam mode to NVIDIA (reuses saved key)
  $ danavam claude off                    # back to normal Claude

Run "danavam <command> --help" for details and examples of any command.
Docs: https://www.npmjs.com/package/danavam
`);

program
  .command('setup')
  .description('One-command setup: API key, browser engine, proxy, Claude Code mode and a self-test')
  .option('-p, --provider <id>', 'nvidia | openai | openrouter | anthropic')
  .option('-k, --key <key>', 'API key ("-" reads it from stdin; or set DANAVAM_API_KEY)')
  .option('-m, --model <id>', 'Model id (default: the provider\'s recommended model)')
  .option('-t, --tool <tool>', 'Tool to configure: claude | aider | cursor | continue', 'claude')
  .option('--autostart', 'Start the proxy automatically at login')
  .option('--no-autostart', 'Do not ask about autostart')
  .option('--no-browser', 'Skip the Chromium download (browser tools will be unavailable)')
  .option('--no-verify', 'Do not test the key against the provider')
  .option('--no-test', 'Skip the self-test at the end')
  .option('-y, --yes', 'Never prompt; use defaults and saved values')
  .addHelpText('after', examples([
    'danavam setup                                   # guided, asks a few questions',
    'danavam setup --provider nvidia --yes           # reuse a saved NVIDIA key, no questions',
    'echo nvapi-xxxx | danavam setup --key - --yes   # key from stdin (not saved in shell history)',
    'danavam setup --provider openai --model gpt-4o',
    'danavam setup --tool aider --provider openrouter',
    'danavam setup --no-browser                      # skip the Chromium download'
  ]))
  .action(async (options) => {
    await runSetup(options);
  });

program
  .command('ask')
  .description('Give the AI a task; it can browse the web and run commands in the current folder')
  .argument('[prompt...]', 'What you want done (quote it)')
  .option('-d, --dir <path>', 'Folder the AI may read/write and run commands in (default: current folder)')
  .option('-m, --model <id>', 'Model id for this request')
  .option('-p, --provider <id>', 'nvidia | openai | openrouter')
  .option('--no-tools', 'Plain chat: do not give the AI browser/shell tools')
  .option('--turns <n>', 'Maximum tool steps (1-25)', '12')
  .option('--max-tokens <n>', 'Maximum answer length in tokens', '4096')
  .option('--system <text>', 'Extra instructions for the AI')
  .option('--json', 'Print the raw JSON response')
  .addHelpText('after', examples([
    'danavam ask "open https://example.com and tell me the main heading"',
    'danavam ask "what Node.js and npm versions are installed here?"',
    'danavam ask "create notes/todo.md with three tasks for today"',
    'danavam ask -d ./my-app "read package.json and list the scripts"',
    'danavam ask --no-tools "explain what a reverse proxy is in two lines"',
    'type prompt.txt | danavam ask             # prompt from a file (Windows)',
    'cat prompt.txt | danavam ask              # prompt from a file (macOS/Linux)'
  ]) + `
Safety: file tools and commands stay inside --dir; destructive commands
(format, shutdown, deleting drive roots) are always blocked.
`)
  .action(async (promptParts, options) => {
    await runAsk(promptParts, options);
  });

program
  .command('selftest')
  .alias('test')
  .description('Live-test every feature on this machine (browser, shell, security, proxy, optional AI)')
  .option('--live', 'Also send a few small requests to your AI provider (uses your key)')
  .option('--headed', 'Show the browser window while testing')
  .option('--no-browser', 'Skip the browser checks')
  .option('-m, --model <id>', 'Model for the --live checks')
  .option('--json', 'Machine-readable report')
  .addHelpText('after', examples([
    'danavam selftest                # offline: no API calls, ~30 seconds',
    'danavam selftest --live         # also checks your key, streaming and tool use with the real AI',
    'danavam selftest --headed       # watch the browser automation',
    'danavam selftest --json > report.json'
  ]))
  .action(async (options) => {
    await runSelfTestCommand(options);
  });

for (const [toolId, tool] of Object.entries(TOOLS)) {
  const description = toolId === 'claude'
    ? 'Configure Claude Code\'s Danavam mode (`danavam claude off` restores normal Claude)'
    : 'Configure ' + tool.name;

  program
    .command(toolId + ' <provider> [apiKey] [model]')
    .description(description)
    .option('-r, --run', 'Launch the tool immediately after setup')
    .option('-m, --model <id>', 'Model to use (see: danavam models)')
    .addHelpText('after', toolId === 'claude'
      ? examples([
        'danavam claude nvidia                               # reuse the saved key (or prompt for it)',
        'danavam claude nvidia - < key.txt                   # read the key from a file',
        'danavam claude nvidia -m moonshotai/kimi-k3.1-pro     # change model, keep saved key',
        'danavam claude openrouter sk-or-xxxx openai/gpt-4o',
        'danavam claude anthropic                            # your own Anthropic key',
        'danavam claude off                                  # back to normal Claude'
      ]) + '\nProviders: ' + tool.providers.join(', ') + '\n'
      : examples([
        'danavam ' + toolId + ' ' + tool.providers[0] + '                      # prompts for the key',
        'danavam ' + toolId + ' ' + tool.providers[0] + ' -m <model>         # pick a model'
      ]) + '\nProviders: ' + tool.providers.join(', ') + '\n')
    .action(async (providerId, apiKey, model, options) => {
      if (toolId === 'claude' && ['off', 'normal', 'reset'].includes(providerId)) {
        restoreNormalClaude();
        return;
      }

      if (!Object.prototype.hasOwnProperty.call(PROVIDERS, providerId) || !tool.providers.includes(providerId)) {
        throw new DanavamError('Unknown provider for ' + tool.name + ': ' + providerId + '\n   Choose one of: ' + tool.providers.join(', ') +
          (toolId === 'claude' ? '\n   To restore normal Claude: danavam claude off' : ''));
      }

      // "danavam claude nvidia some/model" — a model id typed where the key goes.
      const prefix = PROVIDERS[providerId].keyPrefix;
      if (apiKey && apiKey !== '-' && !model && prefix && !apiKey.startsWith(prefix) && /^[\w.-]+\/[\w.:-]+$/.test(apiKey)) {
        model = apiKey;
        apiKey = undefined;
      }
      model = options.model || model;

      const key = await resolveApiKey(providerId, apiKey);
      if (PROVIDERS[providerId].keyPrefix && !key) {
        throw new DanavamError('An API key is required for ' + PROVIDERS[providerId].name + '. Get one at ' + PROVIDERS[providerId].keyUrl);
      }
      if (apiKey && apiKey !== '-') {
        console.log(chalk.gray('Tip: next time omit the key — Danavam will reuse the saved one or ask for it, so it stays out of your shell history.'));
      }

      await setupToolProvider(toolId, providerId, key || '', model, options.run);
    });
}

program
  .command('configure')
  .description('Guided configuration for one tool (Claude Code, Aider, Cursor, Continue)')
  .option('-r, --run', 'Launch the tool afterwards')
  .action(async (options) => {
    await interactiveSetup(options.run);
  });

program
  .command('status')
  .description('Show configured tools, keys and proxy state')
  .action(async () => {
    await showStatus();
  });

const proxyCommand = program
  .command('proxy')
  .description('Control the local proxy: start | stop | restart | status | run')
  .argument('[action]', 'start | stop | restart | status | run', 'status')
  .option('-p, --provider <id>', 'Provider for the proxy (nvidia | openai | openrouter)')
  .addHelpText('after', examples([
    'danavam proxy start       # start in the background (port ' + PROXY_PORT + ')',
    'danavam proxy status',
    'danavam proxy restart --provider openrouter',
    'danavam proxy stop',
    'danavam proxy run         # run in this terminal (Ctrl+C to stop)'
  ]) + '\nChange the port with the DANAVAM_PORT environment variable.\n')
  .action(async (action, options) => {
    const providerId = options.provider || currentProxyProvider();
    if (options.provider && !PROXY_PROVIDERS.includes(options.provider)) {
      throw new DanavamError('The proxy supports: ' + PROXY_PROVIDERS.join(', '));
    }

    if (action === 'start' || action === 'restart') {
      if (!getApiKey('claude', providerId)) {
        console.log(chalk.yellow('⚠️  No ' + PROVIDERS[providerId].name + ' key saved yet — requests will fail until you run `danavam setup`.'));
      }
      const spinner = ora((action === 'restart' ? 'Restarting' : 'Starting') + ' proxy...').start();
      const result = await startProxy(PROXY_PORT, providerId, { restart: action === 'restart' });
      if (!result.success) {
        spinner.fail(result.message);
        process.exitCode = 1;
        return;
      }
      spinner.succeed('Proxy ' + (result.message === 'Already running' ? 'already running' : 'running') +
        ' on ' + PROXY_URL + chalk.gray(' (pid ' + result.pid + ', provider ' + result.health.provider + ')'));
      return;
    }

    if (action === 'stop') {
      const result = await stopProxy();
      if (result.success) console.log(chalk.green('✅  Proxy ' + (result.message === 'Not running' ? 'was not running' : 'stopped')));
      else throw new DanavamError('Failed to stop proxy: ' + result.message);
      return;
    }

    if (action === 'status') {
      const health = await fetchProxyHealth();
      if (!health) {
        console.log(chalk.yellow('Proxy is stopped.') + chalk.gray('  Start it: ') + chalk.bold('danavam proxy start'));
        process.exitCode = 3;
        return;
      }
      console.log(chalk.green('Proxy is running') + chalk.gray(' on ' + PROXY_URL));
      console.log(chalk.gray('  pid:            ') + health.pid);
      console.log(chalk.gray('  provider:       ') + health.provider + (health.provider_configured ? '' : chalk.red(' (no key saved)')));
      console.log(chalk.gray('  token required: ') + (health.security?.token_required ? chalk.green('yes') : chalk.yellow('no — run `danavam proxy restart`')));
      console.log(chalk.gray('  built-in tools: ') + health.tools_available + (health.auto_tools === false ? chalk.gray(' (auto tools disabled)') : ''));
      console.log(chalk.gray('  working dir:    ') + (health.working_dir || '-'));
      console.log(chalk.gray('  browser:        ') + (health.capabilities?.playwright ? (health.capabilities.playwright_browsers || []).join(', ') : chalk.yellow('not installed (danavam setup)')));
      console.log(chalk.gray('  log file:       ') + proxyLogPath);
      return;
    }

    if (action === 'run') {
      // Foreground mode (used by autostart). The server reads its settings
      // from the environment when it is loaded.
      Object.assign(process.env, proxyEnvironment(providerId));
      syncClaudeProxyToken(process.env.DANAVAM_PROXY_TOKEN);
      const server = require('../proxy/server.js');
      await server.startServer();
      return;
    }

    throw new DanavamError('Unknown proxy action: ' + action + ' (use start, stop, restart, status or run)');
  });

program
  .command('stop')
  .description('Stop the local proxy (same as `danavam proxy stop`)')
  .action(async () => {
    await proxyCommand.parseAsync(['stop'], { from: 'user' });
  });

program
  .command('restart-proxy')
  .description('Restart the local proxy (same as `danavam proxy restart`)')
  .action(async () => {
    await proxyCommand.parseAsync(['restart'], { from: 'user' });
  });

program
  .command('logs')
  .description('Show the proxy log')
  .option('-n, --lines <n>', 'Number of lines', '40')
  .option('-f, --follow', 'Keep printing new lines (Ctrl+C to stop)')
  .addHelpText('after', examples(['danavam logs', 'danavam logs -n 200', 'danavam logs --follow']))
  .action(async (options) => {
    if (!fs.existsSync(proxyLogPath)) {
      console.log(chalk.yellow('No log yet: ' + proxyLogPath));
      return;
    }
    const lines = Math.min(Math.max(parseInt(options.lines, 10) || 40, 1), 5000);
    const content = fs.readFileSync(proxyLogPath, 'utf8').split(/\r?\n/);
    console.log(content.slice(-lines - 1).join('\n'));
    if (!options.follow) return;
    let size = fs.statSync(proxyLogPath).size;
    console.log(chalk.gray('— following ' + proxyLogPath + ' (Ctrl+C to stop) —'));
    setInterval(() => {
      try {
        const now = fs.statSync(proxyLogPath).size;
        if (now < size) size = 0;
        if (now > size) {
          const fd = fs.openSync(proxyLogPath, 'r');
          const buffer = Buffer.alloc(now - size);
          fs.readSync(fd, buffer, 0, buffer.length, size);
          fs.closeSync(fd);
          process.stdout.write(buffer.toString('utf8'));
          size = now;
        }
      } catch { /* log rotated */ }
    }, 500);
    await new Promise(() => {});
  });

program
  .command('token')
  .description('Print the proxy token (needed by your own scripts that call the proxy)')
  .addHelpText('after', examples([
    'danavam token',
    'curl -H "Authorization: Bearer $(danavam token)" http://127.0.0.1:' + PROXY_PORT + '/v1/tools'
  ]))
  .action(() => {
    console.log(getProxyToken());
  });

program
  .command('models')
  .description('List the models your API key can use')
  .option('-p, --provider <id>', 'nvidia | openai | openrouter')
  .option('-s, --search <text>', 'Only show models containing this text')
  .addHelpText('after', examples(['danavam models', 'danavam models --search kimi', 'danavam models --provider openrouter --search llama']))
  .action(async (options) => {
    const providerId = options.provider || currentProxyProvider();
    if (!PROXY_PROVIDERS.includes(providerId)) throw new DanavamError('Model listing supports: ' + PROXY_PROVIDERS.join(', '));
    const started = await startProxy(PROXY_PORT, currentProxyProvider());
    if (!started.success) throw new DanavamError(started.message);
    const res = await fetch(PROXY_URL + '/v1/models', {
      headers: { Authorization: 'Bearer ' + getProxyToken(), 'x-ai-provider': providerId },
      signal: AbortSignal.timeout(20000)
    });
    const data = await res.json();
    let ids = (data.data || []).map(m => m.id).sort();
    if (options.search) ids = ids.filter(id => id.toLowerCase().includes(String(options.search).toLowerCase()));
    const mode = readDanavamClaudeMode();
    for (const id of ids) {
      console.log((mode?.model === id ? chalk.green('* ') : '  ') + id);
    }
    console.log(chalk.gray('\n' + ids.length + ' model(s) for ' + PROVIDERS[providerId].name + '. Switch with: danavam claude ' + providerId + ' -m <model-id>'));
  });

program
  .command('autostart')
  .description('Start the proxy automatically when you log in: enable | disable | status')
  .argument('[action]', 'enable | disable | status', 'status')
  .addHelpText('after', examples(['danavam autostart enable', 'danavam autostart status', 'danavam autostart disable']))
  .action((action) => {
    const autostart = require('../lib/autostart');
    if (action === 'enable') {
      const result = autostart.enable();
      console.log(chalk.green('✅  Autostart enabled: ') + result.file);
    } else if (action === 'disable') {
      const result = autostart.disable();
      console.log(chalk.green('✅  Autostart disabled') + (result.removed.length ? chalk.gray(' (removed ' + result.removed.join(', ') + ')') : ''));
    } else if (action === 'status') {
      const s = autostart.status();
      console.log('Autostart: ' + (s.enabled ? chalk.green('enabled') : chalk.gray('disabled')) + (s.file ? chalk.gray('  (' + s.file + ')') : ''));
      if (s.legacy) console.log(chalk.yellow('Found an old startup script from danavam 1.0.0: ' + s.legacy + ' — `danavam autostart disable` removes it.'));
    } else {
      throw new DanavamError('Use: danavam autostart enable | disable | status');
    }
  });

program
  .command('launch <tool>')
  .description('Start a configured tool with Danavam\'s settings (claude, aider)')
  .allowUnknownOption(true)
  .addHelpText('after', examples(['danavam launch claude     # same as `claude danavam`', 'danavam launch aider']))
  .action(async (toolId) => {
    if (toolId === 'claude') {
      if (!fs.existsSync(danavamClaudeSettingsPath)) {
        throw new DanavamError('Claude Danavam mode is not configured. Run `danavam setup` first.');
      }
      await launchTool('claude', true);
      return;
    }
    const tool = TOOLS[toolId];
    if (!tool) throw new DanavamError('Unknown tool: ' + toolId);
    if (!tool.launchable) {
      printToolInstructions(toolId);
      return;
    }
    if (!readToolChoice(toolId)) throw new DanavamError(tool.name + ' is not configured. Run: danavam ' + toolId + ' <provider>');
    const { env, args } = toolLaunchEnvironment(toolId);
    console.log(chalk.cyan('🚀  Launching ' + tool.name + ' (' + args.join(' ') + ')...\n'));
    const child = process.platform === 'win32'
      ? spawn(shellCommandLine(tool.cliCommand, args), { stdio: 'inherit', shell: true, env: { ...process.env, ...env } })
      : spawn(tool.cliCommand, args, { stdio: 'inherit', env: { ...process.env, ...env } });
    await new Promise((resolve, reject) => {
      child.on('error', () => reject(new DanavamError('Could not start ' + tool.cliCommand + '. Install it: ' + tool.installHint)));
      child.on('close', (code) => { process.exitCode = code || 0; resolve(); });
    });
  });

program
  .command('uninstall')
  .description('Undo everything Danavam changed (proxy, autostart, PowerShell launcher); --purge also deletes keys')
  .option('--purge', 'Also delete ~/.danavam and the API keys Danavam saved')
  .option('-y, --yes', 'Do not ask for confirmation')
  .addHelpText('after', examples(['danavam uninstall            # keeps your keys and settings', 'danavam uninstall --purge    # removes everything', 'npm uninstall -g danavam     # then remove the package']))
  .action(async (options) => {
    if (options.purge) {
      // --purge deletes keys and settings: two confirmations behind a red alert.
      const ok = await confirmDeleteTwice([
        'all API keys Danavam saved',
        globalConfigDir + ' (settings, profiles, teams, proxy token, logs)'
      ], { yes: options.yes });
      if (!ok) return;
    } else if (!options.yes && process.stdin.isTTY) {
      const { ok } = await inquirer.prompt([{
        type: 'confirm',
        name: 'ok',
        message: 'Remove Danavam\'s proxy, autostart and Claude launcher?',
        default: false
      }]);
      if (!ok) return;
    }
    const done = [];
    const stopped = await stopProxy();
    if (stopped.message === 'Stopped') done.push('stopped the proxy');
    const auto = require('../lib/autostart').disable();
    if (auto.removed.length) done.push('removed autostart');
    if (stripDanavamEnvFromClaudeSettings()) done.push('cleaned ~/.claude/settings.json');
    const launcher = removeClaudeDanavamLauncher();
    if (launcher) done.push('removed the `claude danavam` launcher');
    if (options.purge) {
      for (const [toolId, tool] of Object.entries(TOOLS)) {
        for (const providerId of tool.providers) {
          const keyPath = getProviderKeyPath(toolId, providerId);
          if (keyPath && fs.existsSync(keyPath)) { fs.unlinkSync(keyPath); done.push('deleted ' + keyPath); }
        }
      }
      if (fs.existsSync(globalConfigDir)) {
        fs.rmSync(globalConfigDir, { recursive: true, force: true });
        done.push('deleted ' + globalConfigDir);
      }
    }
    for (const line of done) console.log(chalk.green('  ✔ ') + line);
    if (!done.length) console.log(chalk.gray('  Nothing to undo.'));
    console.log(chalk.cyan('\nTo remove the package itself: ') + chalk.bold('npm uninstall -g danavam'));
  });

// ──────────────────────────────────────────────────────────────────────────────
// EXPERT COMMANDS
// ──────────────────────────────────────────────────────────────────────────────

program
  .command('doctor')
  .description('Diagnose problems and print the fix for each one')
  .option('-o, --online', 'Also test each saved key against its provider')
  .option('-v, --verbose', 'Same as --online (kept for compatibility)')
  .addHelpText('after', examples(['danavam doctor', 'danavam doctor --online']))
  .action(async (options) => {
    printBanner();
    const fixes = [];
    const col = (label) => (label + ' ').padEnd(23);
    const ok = (label, value) => console.log('  ' + chalk.green('✔') + ' ' + col(label) + (value ? chalk.gray(value) : ''));
    const bad = (label, value, fix) => { console.log('  ' + chalk.red('✖') + ' ' + col(label) + chalk.red(value || '')); if (fix) fixes.push(fix); };
    const warn = (label, value, fix) => { console.log('  ' + chalk.yellow('!') + ' ' + col(label) + chalk.yellow(value || '')); if (fix) fixes.push(fix); };

    console.log(chalk.bold('System'));
    const [major, minor] = process.versions.node.split('.').map(Number);
    if (major > 22 || (major === 22 && minor >= 13)) ok('Node.js', process.version);
    else bad('Node.js', process.version + ' (needs ≥ 22.13)', 'Install Node.js 22.13+ from https://nodejs.org');
    if (chromiumInstalled()) ok('Browser engine', 'Chromium installed');
    else warn('Browser engine', 'Chromium missing (browser tools unavailable)', 'danavam setup   (downloads Chromium)');
    const claudeExe = getClaudeExecutable();
    if (claudeExe) ok('Claude Code', 'found');
    else warn('Claude Code', 'not installed (optional)', 'npm install -g @anthropic-ai/claude-code');

    console.log(chalk.bold('\nAPI keys'));
    const allKeys = getAllStoredKeys();
    let healthy = 0;
    if (allKeys.length === 0) {
      bad('Keys', 'none saved', 'danavam setup');
    }
    const online = options.online || options.verbose;
    for (const { toolId, providerId, keyPreview, keyFull } of allKeys) {
      const provider = PROVIDERS[providerId];
      const label = (TOOLS[toolId]?.name || toolId) + ' / ' + (provider?.name || providerId);
      if (!provider || !validateKey(provider.keyPrefix, keyFull)) {
        bad(label, keyPreview + ' has an invalid format', 'danavam ' + toolId + ' ' + providerId + '   (re-enter the key)');
        continue;
      }
      if (online) {
        const check = await validateKeyWithAPI(providerId, keyFull);
        if (check.ok) { ok(label, keyPreview + ' — accepted by ' + provider.name); healthy++; }
        else if (check.reason === 'auth') bad(label, keyPreview + ' — rejected by ' + provider.name, 'Create a new key at ' + provider.keyUrl + ' then: danavam ' + toolId + ' ' + providerId);
        else { warn(label, keyPreview + ' — could not verify: ' + check.message); healthy++; }
      } else {
        ok(label, keyPreview + ' (format OK; --online to test)');
        healthy++;
      }
    }

    console.log(chalk.bold('\nLocal proxy'));
    const health = await fetchProxyHealth(PROXY_PORT, 3000);
    const mode = readDanavamClaudeMode();
    const needsProxy = mode && PROXY_PROVIDERS.includes(mode.provider);
    if (health) {
      ok('Status', 'running on ' + PROXY_URL + ' (pid ' + health.pid + ')');
      if (health.provider_configured) ok('Provider', health.provider);
      else bad('Provider', health.provider + ' — no key saved', 'danavam setup --provider ' + health.provider);
      if (health.security?.token_required) ok('Token protection', 'on');
      else warn('Token protection', 'off (old proxy process)', 'danavam proxy restart');
      if (health.capabilities?.playwright) ok('Browser tools', (health.capabilities.playwright_browsers || []).join(', '));
      else warn('Browser tools', 'no browser available to the proxy', 'danavam setup');
    } else if (needsProxy) {
      bad('Status', 'stopped (Claude Danavam mode needs it)', 'danavam proxy start');
    } else {
      warn('Status', 'stopped', 'danavam proxy start   (needed for `danavam ask` and `claude danavam`)');
    }

    if (mode) {
      const settings = readDanavamClaudeSettings();
      if (isDanavamProxyUrl(settings.env?.ANTHROPIC_BASE_URL) && settings.env?.ANTHROPIC_AUTH_TOKEN !== getProxyToken()) {
        warn('Claude profile token', 'out of date', 'danavam proxy restart   (re-syncs the token)');
      } else {
        ok('Claude Danavam mode', mode.provider + (mode.model ? ' · ' + mode.model : ''));
      }
    }

    // ── Security posture ──────────────────────────────────────────────
    console.log(chalk.bold('\nSecurity' + (health ? ' (live from proxy)' : ' (this shell)')));
    const liveSecurity = health?.security || null;
    let executorConfig = {};
    try {
      const configPath = process.env.DANAVAM_CONFIG_PATH || EXECUTOR_CONFIG_PATH;
      if (fs.existsSync(configPath)) executorConfig = JSON.parse(fs.readFileSync(configPath, 'utf8').replace(/^\uFEFF/, ''));
    } catch {}

    const bindHost = liveSecurity?.bind_host || process.env.DANAVAM_BIND_HOST || '127.0.0.1';
    const tokenOn = liveSecurity ? Boolean(liveSecurity.token_required) : true;
    const origins = liveSecurity ? Number(liveSecurity.allowed_origins) || 0
      : (process.env.DANAVAM_ALLOW_ORIGINS || '').split(',').filter(s => s.trim()).length;
    const extraHosts = (liveSecurity?.allowed_hosts || (process.env.DANAVAM_ALLOWED_HOSTS || '').split(','))
      .map(h => String(h).trim()).filter(h => h && !['localhost', '127.0.0.1', '::1', '[::1]'].includes(h.toLowerCase()));
    const sandboxOn = liveSecurity ? liveSecurity.file_sandbox !== false : executorConfig.allowOutsideWorkingDir !== true;
    const loopback = ['127.0.0.1', 'localhost', '::1', '[::1]'].includes(bindHost);

    if (loopback) ok('Bind address', bindHost + ' (this computer only)');
    else if (tokenOn) warn('Bind address', bindHost + ' — reachable from the network (token required)');
    else bad('Bind address', bindHost + ' — network-exposed WITHOUT a token', 'Unset DANAVAM_BIND_HOST or set DANAVAM_PROXY_TOKEN, then danavam proxy restart');
    if (origins) warn('Browser origins', origins + ' allowed (DANAVAM_ALLOW_ORIGINS)');
    else ok('Browser origins', 'blocked (web pages cannot call the proxy)');
    if (extraHosts.length) warn('Extra Host names', extraHosts.join(', '));
    else ok('Host check', 'localhost only (DNS-rebinding safe)');
    if (sandboxOn) ok('File sandbox', 'tools stay inside the working directory');
    else bad('File sandbox', 'disabled (allowOutsideWorkingDir = true)', 'danavam executor config → System settings → answer "No" to outside access');
    ok('Command guard', 'destructive commands always blocked' + (executorConfig.blockedCommands?.length ? ' + ' + executorConfig.blockedCommands.length + ' custom rules' : ''));

    const auto = require('../lib/autostart').status();
    if (auto.legacy) warn('Old startup script', auto.legacy, 'danavam autostart disable   (removes the danavam 1.0.0 startup .bat)');

    console.log();
    if (fixes.length === 0) {
      console.log(chalk.green.bold('🎉 Everything looks good.') + chalk.gray(' Run `danavam selftest` for a full live test.'));
    } else {
      console.log(chalk.yellow.bold('Fix these:'));
      [...new Set(fixes)].forEach((fix, i) => console.log('  ' + (i + 1) + '. ' + chalk.bold(fix)));
      process.exitCode = 1;
    }
    console.log(chalk.gray('\n' + healthy + '/' + allKeys.length + ' keys OK'));
  });

function parseToolProvider(target) {
  const [toolId, providerId] = String(target || '').split(':');
  if (!Object.prototype.hasOwnProperty.call(TOOLS, toolId) || !Object.prototype.hasOwnProperty.call(PROVIDERS, providerId) ||
      !TOOLS[toolId].providers.includes(providerId)) {
    throw new DanavamError('Use the form <tool>:<provider>, e.g. claude:nvidia. Tools: ' + Object.keys(TOOLS).join(', '));
  }
  return { toolId, providerId };
}

program
  .command('config')
  .description('List saved API keys (masked); --show reveals one')
  .option('-s, --show <tool:provider>', 'Reveal the full key for one tool:provider')
  .addHelpText('after', examples(['danavam config', 'danavam config --show claude:nvidia']))
  .action((options) => {
    printBanner();
    const allKeys = getAllStoredKeys();
    if (options.show) parseToolProvider(options.show);

    if (allKeys.length === 0) {
      console.log(chalk.yellow('No API keys saved yet. Run `danavam setup`.'));
      return;
    }

    console.log(chalk.cyan('🔐  Saved API keys'));
    console.log('─'.repeat(70));

    for (const { toolId, providerId, keyPath, keyPreview, keyFull } of allKeys) {
      const showFull = options.show === (toolId + ':' + providerId);
      console.log(chalk.green(TOOLS[toolId]?.name || toolId) + ' + ' + chalk.cyan(PROVIDERS[providerId]?.name || providerId));
      console.log('  Key:   ' + (showFull ? keyFull : keyPreview));
      console.log('  File:  ' + chalk.gray(keyPath));
      console.log();
    }

    if (!options.show) {
      console.log(chalk.gray('Reveal one with: danavam config --show <tool>:<provider>   (e.g. claude:nvidia)'));
    }
  });

program
  .command('validate <tool> <provider>')
  .description('Test a saved API key against the provider')
  .addHelpText('after', examples(['danavam validate claude nvidia', 'danavam validate aider openai']))
  .action(async (toolId, providerId) => {
    parseToolProvider(toolId + ':' + providerId);
    const provider = PROVIDERS[providerId];
    const apiKey = getApiKey(toolId, providerId) || getAnyApiKey(providerId);
    if (!apiKey) throw new DanavamError('No ' + provider.name + ' key saved. Run: danavam ' + toolId + ' ' + providerId);

    const spinner = ora('Testing ' + provider.name + ' key ' + maskKey(apiKey) + '...').start();
    const check = await validateKeyWithAPI(providerId, apiKey);
    if (check.ok) {
      spinner.succeed(provider.name + ' accepted the key' + (check.note ? chalk.gray(' (' + check.note + ')') : ''));
    } else if (check.reason === 'auth') {
      spinner.fail(provider.name + ' rejected the key. Create a new one at ' + provider.keyUrl);
      process.exitCode = 1;
    } else {
      spinner.warn('Could not verify: ' + check.message);
      process.exitCode = 1;
    }
  });

program
  .command('export [file]')
  .description('Back up your Danavam settings (never includes API keys)')
  .addHelpText('after', examples(['danavam export', 'danavam export ~/danavam-backup.json']))
  .action((file) => {
    const exportPath = path.resolve(file || path.join(process.cwd(), 'danavam-backup-' + Date.now() + '.json'));
    const backup = {
      version: pkg.version,
      timestamp: new Date().toISOString(),
      profiles: loadProfiles(),
      tools: readJsonFile(toolsConfigPath, {}),
      claudeMode: readDanavamClaudeMode(),
      keys: {}
    };
    for (const { toolId, providerId, keyPreview } of getAllStoredKeys()) {
      backup.keys[toolId + ':' + providerId] = { keyPreview };
    }
    writePrivateFile(exportPath, JSON.stringify(backup, null, 2));
    console.log(chalk.green('✅  Settings exported to ' + exportPath));
    console.log(chalk.gray('   API keys are not included. After importing, run `danavam setup` to enter them.'));
  });

program
  .command('import <file>')
  .description('Restore settings from a `danavam export` backup')
  .action((file) => {
    if (!fs.existsSync(file)) throw new DanavamError('File not found: ' + file);
    let backup;
    try {
      backup = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
    } catch (e) {
      throw new DanavamError('Not a valid backup file: ' + e.message);
    }

    // Only accept well-formed tool → provider maps.
    const cleanMap = (map) => {
      const out = {};
      if (!map || typeof map !== 'object') return out;
      for (const [toolId, value] of Object.entries(map)) {
        const providerId = typeof value === 'string' ? value : value?.provider;
        if (Object.prototype.hasOwnProperty.call(TOOLS, toolId) && TOOLS[toolId].providers.includes(providerId)) {
          out[toolId] = typeof value === 'string' ? providerId : { provider: providerId, model: typeof value.model === 'string' ? value.model.slice(0, 200) : undefined };
        }
      }
      return out;
    };

    const profiles = {};
    for (const [name, map] of Object.entries(backup.profiles || {})) {
      if (/^[\w .-]{1,50}$/.test(name)) profiles[name] = cleanMap(map);
    }
    saveProfiles({ ...loadProfiles(), ...profiles });
    const tools = cleanMap(backup.tools);
    if (Object.keys(tools).length) {
      writePrivateFile(toolsConfigPath, JSON.stringify({ ...readJsonFile(toolsConfigPath, {}), ...tools }, null, 2));
    }
    console.log(chalk.green('✅  Restored ' + Object.keys(profiles).length + ' profile(s) and ' + Object.keys(tools).length + ' tool setting(s)'));
    console.log(chalk.gray('   Keys are never in backups — run `danavam setup` to enter them.'));
  });

program
  .command('keys')
  .description('List or delete saved API keys')
  .argument('<action>', 'list | delete')
  .argument('[tool:provider]', 'Which key, e.g. claude:nvidia')
  .option('-y, --yes', 'Skip the two delete confirmations')
  .addHelpText('after', examples(['danavam keys list', 'danavam keys delete aider:openai']))
  .action(async (action, target, options) => {
    if (action === 'list') {
      const allKeys = getAllStoredKeys();
      if (!allKeys.length) console.log(chalk.yellow('No keys saved.'));
      for (const k of allKeys) {
        console.log('  ' + chalk.green(k.toolId) + ':' + chalk.cyan(k.providerId) + '  ' + k.keyPreview);
      }
      return;
    }
    if (action !== 'delete') throw new DanavamError('Unknown action: ' + action + '. Use: list, delete');
    if (!target) throw new DanavamError('Usage: danavam keys delete <tool:provider>');

    const { toolId, providerId } = parseToolProvider(target);
    const keyPath = getProviderKeyPath(toolId, providerId);
    if (fs.existsSync(keyPath)) {
      if (!await confirmDeleteTwice(['API key for ' + toolId + ':' + providerId + ' (' + keyPath + ')'], { yes: options.yes })) return;
      fs.unlinkSync(keyPath);
      console.log(chalk.green('✅  Deleted key for ' + toolId + ':' + providerId));
    } else {
      console.log(chalk.yellow('⚠️  No key saved for ' + toolId + ':' + providerId));
    }
  });

// ──────────────────────────────────────────────────────────────────────────────
// PROFILE / SWITCH COMMANDS
// ──────────────────────────────────────────────────────────────────────────────

const PROFILES_PATH = path.join(globalConfigDir, 'profiles.json');

function loadProfiles() {
  const data = readJsonFile(PROFILES_PATH, {});
  return data && typeof data === 'object' && !Array.isArray(data) ? data : {};
}

function saveProfiles(profiles) {
  writePrivateFile(PROFILES_PATH, JSON.stringify(profiles, null, 2));
}

// Profile entries are "provider" (old format) or { provider, model }.
function profileEntry(value) {
  if (typeof value === 'string') return { provider: value, model: null };
  if (value && typeof value === 'object') return { provider: value.provider, model: value.model || null };
  return { provider: null, model: null };
}

async function switchToProfile(name) {
  const profiles = loadProfiles();
  if (!Object.prototype.hasOwnProperty.call(profiles, name)) {
    throw new DanavamError('Profile "' + name + '" not found. See them with: danavam profile --list');
  }

  console.log(chalk.cyan('\n🔄 Switching to profile: ' + name));
  for (const [toolId, value] of Object.entries(profiles[name])) {
    const { provider: providerId, model } = profileEntry(value);
    const tool = TOOLS[toolId];
    const provider = PROVIDERS[providerId];
    if (!tool || !provider || !tool.providers.includes(providerId)) continue;

    const apiKey = getApiKey(toolId, providerId) || getAnyApiKey(providerId);
    if (!apiKey && provider.keyPrefix) {
      console.log(chalk.yellow('⚠️  ' + tool.name + ' + ' + provider.name + ': no API key saved (run danavam ' + toolId + ' ' + providerId + ')'));
      continue;
    }
    await setupToolProvider(toolId, providerId, apiKey || '', model || undefined, false, { quiet: true });
  }
  console.log(chalk.green('✅  Switched to profile "' + name + '"'));
}

program
  .command('profile')
  .description('Save and switch named setups (e.g. "free" = NVIDIA, "work" = Anthropic)')
  .argument('[name]', 'Profile to switch to')
  .option('-s, --save <name>', 'Save the current setup as a profile')
  .option('-d, --delete <name>', 'Delete a profile')
  .option('-l, --list', 'List saved profiles')
  .option('-y, --yes', 'Skip the two delete confirmations')
  .addHelpText('after', examples([
    'danavam profile --save free        # remember the current provider + model per tool',
    'danavam claude anthropic           # change something...',
    'danavam profile --save work',
    'danavam profile free               # switch back (same as: danavam switch free)',
    'danavam profile --list'
  ]))
  .action(async (name, options) => {
    const profiles = loadProfiles();

    if (options.list) {
      const names = Object.keys(profiles);
      if (!names.length) console.log(chalk.yellow('No profiles yet. Save one with: danavam profile --save <name>'));
      for (const pname of names) {
        console.log(chalk.green(pname));
        for (const [toolId, value] of Object.entries(profiles[pname])) {
          const { provider, model } = profileEntry(value);
          console.log('    ' + (TOOLS[toolId]?.name || toolId) + ' → ' + (PROVIDERS[provider]?.name || provider) + (model ? chalk.gray(' · ' + model) : ''));
        }
      }
      return;
    }

    if (options.save) {
      if (!/^[\w.-]{1,50}$/.test(options.save)) throw new DanavamError('Profile names may use letters, digits, ".", "-" and "_" (max 50).');
      const profile = {};
      for (const { toolId, providerId, model, danavamMode } of getConfiguredTools()) {
        profile[toolId] = { provider: providerId, model: model || (danavamMode ? readDanavamClaudeMode()?.model : null) || null };
      }
      if (Object.keys(profile).length === 0) throw new DanavamError('Nothing is configured yet. Run `danavam setup` first.');
      profiles[options.save] = profile;
      saveProfiles(profiles);
      console.log(chalk.green('✅  Profile "' + options.save + '" saved'));
      return;
    }

    if (options.delete) {
      if (!Object.prototype.hasOwnProperty.call(profiles, options.delete)) throw new DanavamError('Profile "' + options.delete + '" not found');
      if (!await confirmDeleteTwice(['profile "' + options.delete + '"'], { yes: options.yes })) return;
      delete profiles[options.delete];
      saveProfiles(profiles);
      console.log(chalk.green('✅  Profile "' + options.delete + '" deleted'));
      return;
    }

    if (!name) throw new DanavamError('Usage: danavam profile <name> | --save <name> | --list | --delete <name>');
    await switchToProfile(name);
  });

program
  .command('switch <name>')
  .description('Switch to a saved profile (same as `danavam profile <name>`)')
  .action(async (name) => {
    await switchToProfile(name);
  });

// ──────────────────────────────────────────────────────────────────────────────
// SMART HYBRID EXECUTOR CONFIGURATION
// ──────────────────────────────────────────────────────────────────────────────

const EXECUTOR_CONFIG_PATH = path.join(globalConfigDir, 'executor-config.json');

function loadExecutorConfig() {
  if (fs.existsSync(EXECUTOR_CONFIG_PATH)) {
    try { return JSON.parse(fs.readFileSync(EXECUTOR_CONFIG_PATH, 'utf8').replace(/^\uFEFF/, '')); } catch { return {}; }
  }
  return {};
}

function saveExecutorConfig(config) {
  writePrivateFile(EXECUTOR_CONFIG_PATH, JSON.stringify(config, null, 2));
}

// Persist only the context-window block, so the sandbox root and other
// settings in the file are never replaced by in-memory defaults.
function saveContextWindowConfig(contextWindow) {
  const current = loadExecutorConfig();
  current.contextWindow = contextWindow;
  saveExecutorConfig(current);
}

const EXECUTION_STRATEGIES = {
  auto: { name: '🔄 Auto (Smart Hybrid)', desc: 'Auto-detects best strategy per task' },
  playwright: { name: '⚡ Playwright (Direct)', desc: 'Fast headless browser automation' },
  claude: { name: '🤖 Claude Code', desc: 'Full tool access with reasoning' },
  shell: { name: '💻 Shell Fallback', desc: 'Basic commands only' }
};

async function testExecutorTool(toolName, params) {
  const SmartExecutor = require('../proxy/smart-executor');
  const executor = new SmartExecutor({ ...loadExecutorConfig(), quiet: true });
  
  console.log(chalk.cyan('\n🧪 Testing tool: ') + chalk.bold(toolName));
  console.log(chalk.gray('Params: ') + JSON.stringify(params, null, 2));
  
  const spinner = ora('Executing via Smart Executor...').start();
  
  try {
    // Like `danavam ask`, files and commands are confined to the current folder.
    const result = await executor.execute(toolName, params, { sessionId: 'test-' + Date.now(), workingDir: process.cwd() });
    if (result && result.ok === false) {
      spinner.warn('Tool ran, but the command failed (exit code ' + result.exitCode + ')');
      process.exitCode = 1;
    } else {
      spinner.succeed('Tool executed successfully!');
    }
    console.log(JSON.stringify(result, null, 2));
  } catch (error) {
    spinner.fail('Tool execution failed: ' + error.message);
    process.exitCode = 1;
  }
  
  await executor.closeAllSessions();
}

async function interactiveExecutorConfig() {
  printBanner();
  console.log(chalk.cyan.bold('\n🧠 Smart Hybrid Executor Configuration\n'));
  
  const currentConfig = loadExecutorConfig();
  
  // First, show detected capabilities
  const SmartExecutor = require('../proxy/smart-executor');
  const tempExecutor = new SmartExecutor(currentConfig);
  const caps = await tempExecutor.detectCapabilities();
  await tempExecutor.closeAllSessions();
  
  console.log(chalk.cyan('🔍 Detected Capabilities:'));
  console.log('  Playwright: ' + (caps.playwright ? chalk.green('✅ ' + caps.playwrightVersion + ' [' + caps.browsers.join(', ') + ']') : chalk.red('❌ Not installed')));
  console.log('  Claude Code: ' + (caps.claudeCode ? chalk.green('✅ ' + caps.claudeCodeVersion) : chalk.red('❌ Not installed')));
  console.log('  Platform: ' + caps.platform + ' | Node: ' + caps.nodeVersion + '\n');
  
  const { action } = await inquirer.prompt([
    {
      type: 'select',
      name: 'action',
      message: 'What would you like to configure?',
      choices: [
        { name: '🎯 Default execution strategy', value: 'strategy' },
        { name: '🌐 Browser settings (headless, type, viewport)', value: 'browser' },
        { name: '💻 System settings (allowed/blocked commands)', value: 'system' },
        { name: '🧠 Smart routing preferences (what prefers what)', value: 'routing' },
        { name: '📋 View current config', value: 'view' },
        { name: '🔄 Reset to defaults', value: 'reset' },
        { name: '🔍 Re-detect capabilities', value: 'detect' }
      ]
    }
  ]);
  
  if (action === 'view') {
    console.log(chalk.cyan('\n📋 Current Executor Configuration:\n'));
    console.log(JSON.stringify(currentConfig, null, 2));
    return;
  }
  
  if (action === 'reset') {
    const { confirm } = await inquirer.prompt([
      { type: 'confirm', name: 'confirm', message: 'Reset all executor config to defaults?', default: false }
    ]);
    if (confirm) {
      saveExecutorConfig({});
      console.log(chalk.green('✅ Config reset to defaults'));
    }
    return;
  }
  
  if (action === 'detect') {
    const newExecutor = new SmartExecutor({});
    const newCaps = await newExecutor.detectCapabilities();
    await newExecutor.closeAllSessions();
    console.log(chalk.green('\n✅ Capabilities re-detected'));
    return;
  }
  
  if (action === 'strategy') {
    console.log(chalk.cyan('\n🎯 Default Execution Strategy\n'));
    console.log(chalk.gray('This is the primary strategy. Smart Executor will fallback if unavailable.\n'));
    
    const { strategy } = await inquirer.prompt([
      {
        type: 'select',
        name: 'strategy',
        message: 'Default strategy:',
        choices: Object.entries(EXECUTION_STRATEGIES).map(([key, val]) => ({
          name: val.name + ' - ' + val.desc,
          value: key
        })),
        default: currentConfig.preferredStrategy || 'auto'
      }
    ]);
    currentConfig.preferredStrategy = strategy;
  }
  
  if (action === 'browser') {
    console.log(chalk.cyan('\n🌐 Browser Settings (for Playwright)\n'));
    
    const { headless } = await inquirer.prompt([
      { type: 'confirm', name: 'headless', message: 'Run browser headless?', default: currentConfig.headless !== false }
    ]);
    currentConfig.headless = headless;

    if (!headless) {
      const { showOverlay } = await inquirer.prompt([
        {
          type: 'confirm',
          name: 'showOverlay',
          message: 'Show a "Danavam is controlling this tab" frame and pointer in the visible browser?',
          default: currentConfig.showOverlay !== false
        }
      ]);
      currentConfig.showOverlay = showOverlay;
    }

    const { browserType } = await inquirer.prompt([
      {
        type: 'select',
        name: 'browserType',
        message: 'Browser engine:',
        choices: [
          { name: 'Chromium (recommended, most compatible)', value: 'chromium' },
          { name: 'Firefox', value: 'firefox' },
          { name: 'WebKit (Safari engine)', value: 'webkit' }
        ],
        default: currentConfig.browserType || 'chromium'
      }
    ]);
    currentConfig.browserType = browserType;
    
    const { viewportWidth, viewportHeight } = await inquirer.prompt([
      { type: 'input', name: 'viewportWidth', message: 'Viewport width:', default: currentConfig.viewport?.width || 1280 },
      { type: 'input', name: 'viewportHeight', message: 'Viewport height:', default: currentConfig.viewport?.height || 720 }
    ]);
    currentConfig.viewport = { width: parseInt(viewportWidth), height: parseInt(viewportHeight) };
  }
  
  if (action === 'system') {
    console.log(chalk.cyan('\n💻 System Command Control\n'));
    console.log(chalk.gray('Security: Control what shell commands can be executed\n'));
    console.log(chalk.gray('Use * for all commands, or specify allowed prefixes (e.g., "npm,git,node,ls,cat")\n'));
    
    const { allowed } = await inquirer.prompt([
      { type: 'input', name: 'allowed', message: 'Allowed commands (comma-separated, * for all):', default: currentConfig.allowedCommands?.join(',') || '*' }
    ]);
    currentConfig.allowedCommands = allowed.split(',').map(s => s.trim());
    
    const { blocked } = await inquirer.prompt([
      { type: 'input', name: 'blocked', message: 'Extra blocked commands (comma-separated):', default: currentConfig.blockedCommands?.join(',') || 'rm -rf /,rm -rf /*,rm -rf ~,format c:' }
    ]);
    currentConfig.blockedCommands = blocked.split(',').map(s => s.trim()).filter(Boolean);
    
    const { workingDir } = await inquirer.prompt([
      { type: 'input', name: 'workingDir', message: 'Default working directory:', default: currentConfig.workingDir || path.join(globalConfigDir, 'workspace') }
    ]);
    if (workingDir && fs.existsSync(workingDir) && fs.statSync(workingDir).isDirectory()) {
      currentConfig.workingDir = path.resolve(workingDir);
    } else {
      console.log(chalk.yellow('⚠️  Not a directory, keeping ' + (currentConfig.workingDir || process.cwd())));
      currentConfig.workingDir = currentConfig.workingDir || process.cwd();
    }

    const { allowOutside } = await inquirer.prompt([
      {
        type: 'confirm',
        name: 'allowOutside',
        message: 'Allow file tools to read/write outside the working directory? (not recommended)',
        default: currentConfig.allowOutsideWorkingDir === true
      }
    ]);
    currentConfig.allowOutsideWorkingDir = allowOutside;
  }
  
  if (action === 'routing') {
    console.log(chalk.cyan('\n🧠 Smart Routing Preferences\n'));
    console.log(chalk.gray('Tell the system which task types prefer which execution method\n'));
    console.log(chalk.gray('The executor will still fallback if preferred method is unavailable\n'));
    
    const { preferClaude } = await inquirer.prompt([
      {
        type: 'checkbox',
        name: 'preferClaude',
        message: 'Prefer Claude Code for these task types (needs reasoning, context):',
        choices: [
          { name: 'Complex reasoning / analysis', value: 'complex', checked: (currentConfig.preferClaudeFor || []).includes('complex') },
          { name: 'Multi-step workflows', value: 'multi-step', checked: (currentConfig.preferClaudeFor || []).includes('multi-step') },
          { name: 'Git operations', value: 'git', checked: (currentConfig.preferClaudeFor || []).includes('git') },
          { name: 'Planning / architecture', value: 'planning', checked: (currentConfig.preferClaudeFor || []).includes('planning') },
          { name: 'Code generation', value: 'code-generation', checked: (currentConfig.preferClaudeFor || []).includes('code-generation') },
          { name: 'Debugging complex issues', value: 'debugging', checked: (currentConfig.preferClaudeFor || []).includes('debugging') },
          { name: 'Security analysis', value: 'security', checked: (currentConfig.preferClaudeFor || []).includes('security') }
        ]
      }
    ]);
    currentConfig.preferClaudeFor = preferClaude;
    
    const { preferPlaywright } = await inquirer.prompt([
      {
        type: 'checkbox',
        name: 'preferPlaywright',
        message: 'Prefer Playwright (fast, direct) for these task types:',
        choices: [
          { name: 'Browser automation (click, navigate)', value: 'browser', checked: (currentConfig.preferPlaywrightFor || []).includes('browser') },
          { name: 'Click / interact with elements', value: 'click', checked: (currentConfig.preferPlaywrightFor || []).includes('click') },
          { name: 'Page navigation', value: 'navigate', checked: (currentConfig.preferPlaywrightFor || []).includes('navigate') },
          { name: 'Content extraction', value: 'extract', checked: (currentConfig.preferPlaywrightFor || []).includes('extract') },
          { name: 'Screenshots', value: 'screenshot', checked: (currentConfig.preferPlaywrightFor || []).includes('screenshot') },
          { name: 'Form filling', value: 'form', checked: (currentConfig.preferPlaywrightFor || []).includes('form') },
          { name: 'Typing / input', value: 'type', checked: (currentConfig.preferPlaywrightFor || []).includes('type') },
          { name: 'Waiting for elements', value: 'wait', checked: (currentConfig.preferPlaywrightFor || []).includes('wait') }
        ]
      }
    ]);
    currentConfig.preferPlaywrightFor = preferPlaywright;
    
    const { preferShell } = await inquirer.prompt([
      {
        type: 'checkbox',
        name: 'preferShell',
        message: 'Prefer Shell (simple, fast) for these task types:',
        choices: [
          { name: 'File operations (read/write/list)', value: 'file', checked: (currentConfig.preferShellFor || []).includes('file') },
          { name: 'Simple shell commands', value: 'simple-command', checked: (currentConfig.preferShellFor || []).includes('simple-command') },
          { name: 'Quick one-liners', value: 'quick', checked: (currentConfig.preferShellFor || []).includes('quick') }
        ]
      }
    ]);
    currentConfig.preferShellFor = preferShell;
    
    const { fallback } = await inquirer.prompt([
      { type: 'confirm', name: 'fallback', message: 'Enable fallback chain (try next strategy if first fails)?', default: currentConfig.enableFallback !== false }
    ]);
    currentConfig.enableFallback = fallback;
    
    const { timeout } = await inquirer.prompt([
      { type: 'input', name: 'timeout', message: 'Tool execution timeout (ms):', default: currentConfig.timeout || 60000 }
    ]);
    currentConfig.timeout = parseInt(timeout);
  }
  
  saveExecutorConfig(currentConfig);
  console.log(chalk.green('\n✅ Executor configuration saved!'));
  console.log(chalk.gray('Config file: ' + EXECUTOR_CONFIG_PATH));
  if (await fetchProxyHealth()) console.log(chalk.yellow('Apply it to the running proxy with: ') + chalk.bold('danavam proxy restart'));
}

async function listExecutorTools(category) {
  const SmartExecutor = require('../proxy/smart-executor');
  const executor = new SmartExecutor({ ...loadExecutorConfig(), quiet: true });
  
  const tools = executor.getFunctionDefinitions();
  
  console.log(chalk.cyan.bold('\n🛠️  Available Tools (for LLM function calling)'));
  if (category) console.log(chalk.gray('   Filter: ' + category));
  console.log('─'.repeat(70));
  
  const categories = {
    browser: { tools: tools.filter(t => t.name.startsWith('browser')), emoji: '🌐', name: 'Browser Automation' },
    system: { tools: tools.filter(t => t.name.startsWith('system')), emoji: '💻', name: 'System Control' },
    composite: { tools: tools.filter(t => t.name.startsWith('composite')), emoji: '🔧', name: 'High-Level Composites' }
  };
  
  for (const [cat, info] of Object.entries(categories)) {
    if (category && category !== cat) continue;
    if (info.tools.length === 0) continue;
    
    console.log(info.emoji + '  ' + chalk.bold(info.name) + chalk.gray(' (' + info.tools.length + ' tools)'));
    for (const tool of info.tools) {
      console.log('   ' + chalk.cyan(tool.name) + ' - ' + tool.description);
      const params = Object.keys(tool.parameters?.properties || {});
      if (params.length) console.log(chalk.gray('     Params: ' + params.join(', ')));
    }
    console.log();
  }
  
  console.log(chalk.gray('Total: ' + tools.length + ' tools available for LLM function calling'));
}

async function runExecutorToolInteractive() {
  const SmartExecutor = require('../proxy/smart-executor');
  const executor = new SmartExecutor({ ...loadExecutorConfig(), quiet: true });
  
  printBanner();
  console.log(chalk.cyan.bold('\n🚀 Interactive Tool Runner (Smart Executor)\n'));
  
  const tools = executor.getFunctionDefinitions();
  if (tools.length === 0) {
    console.log(chalk.yellow('No tools available'));
    return;
  }
  
  const { toolName } = await inquirer.prompt([
    {
      type: 'select',
      name: 'toolName',
      message: 'Select tool to test:',
      choices: tools.map(t => ({ name: t.name + ' - ' + t.description, value: t.name }))
    }
  ]);
  
  const tool = tools.find(t => t.name === toolName);
  const params = {};
  
  if (tool.parameters?.properties) {
    console.log(chalk.cyan('\n📝 Enter parameters:\n'));
    for (const [paramName, paramDef] of Object.entries(tool.parameters.properties)) {
      const required = tool.parameters.required?.includes(paramName);
      if (!required) continue;
      
      let answer;
      if (paramDef.enum) {
        const { value } = await inquirer.prompt([
          { type: 'select', name: 'value', message: paramName + ' (' + (paramDef.description || '') + '):', choices: paramDef.enum.map(e => ({ name: e, value: e })), default: paramDef.default }
        ]);
        answer = value;
      } else if (paramDef.type === 'boolean') {
        const { value } = await inquirer.prompt([
          { type: 'confirm', name: 'value', message: paramName + ' (' + (paramDef.description || '') + '):', default: paramDef.default || false }
        ]);
        answer = value;
      } else {
        const { value } = await inquirer.prompt([
          { type: 'input', name: 'value', message: paramName + ' (' + (paramDef.description || '') + '):', default: paramDef.default }
        ]);
        // Try to parse JSON for objects/arrays
        try { answer = JSON.parse(value); } catch { answer = value; }
      }
      params[paramName] = answer;
    }
  }
  
  const { strategy } = await inquirer.prompt([
    {
      type: 'select',
      name: 'strategy',
      message: 'Execution strategy (override auto):',
      choices: [
        { name: '🔄 Auto (smart)', value: 'auto' },
        { name: '⚡ Playwright', value: 'playwright' },
        { name: '🤖 Claude Code', value: 'claude' },
        { name: '💻 Shell', value: 'shell' }
      ],
      default: 'auto'
    }
  ]);
  
  await testExecutorTool(toolName, { ...params, _strategy: strategy });
  
  await executor.closeAllSessions();
}

// ──────────────────────────────────────────────────────────────────────────────
// CONTEXT WINDOW MANAGEMENT
// ──────────────────────────────────────────────────────────────────────────────

async function manageContextWindow(options) {
  const SmartExecutor = require('../proxy/smart-executor');
  const executor = new SmartExecutor({ ...loadExecutorConfig(), quiet: true });
  
  printBanner();
  console.log(chalk.cyan.bold('\n📏 Context Window Management\n'));
  
  const status = executor.getContextStatus();
  
  console.log(chalk.cyan('📊 Current Status:'));
  console.log('─'.repeat(50));
  console.log(`  Enabled: ${status.enabled ? chalk.green('Yes') : chalk.red('No')}`);
  console.log(`  Usage: ${status.usagePercent}% (${status.totalTokens.toLocaleString()} / ${status.maxTokens.toLocaleString()} tokens)`);
  console.log(`  Messages: ${status.messageCount}`);
  console.log(`  Compactions: ${status.compactCount}`);
  console.log(`  Last Compact: ${status.lastCompactAt || 'Never'}`);
  console.log(`  Warning Threshold: ${Math.round(status.warningThreshold * 100)}%`);
  console.log(`  Compact Threshold: ${Math.round(status.compactThreshold * 100)}%`);
  console.log(`  Strategy: ${status.strategy}`);
  
  // Visual usage bar
  const barLength = 40;
  const filled = Math.round((status.usagePercent / 100) * barLength);
  const empty = barLength - filled;
  const barColor = status.usagePercent >= status.compactThreshold * 100 ? 'red' : 
                   status.usagePercent >= status.warningThreshold * 100 ? 'yellow' : 'green';
  const bar = chalk[barColor]('█'.repeat(filled)) + chalk.gray('░'.repeat(empty));
  console.log(`\n  [${bar}] ${status.usagePercent}%`);
  
  if (!options.action) {
    console.log(chalk.cyan('\n📋 Available Actions:'));
    console.log('  danavam executor context status    - Show detailed status (this)');
    console.log('  danavam executor context config    - Configure context window');
    console.log('  danavam executor context compact   - Force compaction now');
    console.log('  danavam executor context clear     - Clear all context');
    console.log('  danavam executor context test      - Simulate compaction');
    return;
  }
  
  if (options.action === 'status') {
    // Already shown above
    return;
  }
  
  if (options.action === 'config') {
    console.log(chalk.cyan('\n⚙️  Configure Context Window\n'));
    
    const currentConfig = executor.getConfig().contextWindow;
    
    const { enabled } = await inquirer.prompt([
      { type: 'confirm', name: 'enabled', message: 'Enable context window management?', default: currentConfig.enabled }
    ]);
    
    if (!enabled) {
      executor.updateContextConfig({ enabled: false });
      saveContextWindowConfig(executor.getConfig().contextWindow);
      console.log(chalk.green('✅ Context window disabled') + chalk.gray(' — apply with: danavam proxy restart'));
      await executor.closeAllSessions();
      return;
    }
    
    const { maxTokens } = await inquirer.prompt([
      { type: 'input', name: 'maxTokens', message: 'Max tokens:', default: currentConfig.maxTokens, validate: v => parseInt(v) > 1000 || 'Must be > 1000' }
    ]);
    
    const { warningThreshold } = await inquirer.prompt([
      { type: 'input', name: 'warningThreshold', message: 'Warning threshold (0-1):', default: currentConfig.warningThreshold, validate: v => parseFloat(v) > 0 && parseFloat(v) < 1 || 'Must be 0-1' }
    ]);
    
    const { compactThreshold } = await inquirer.prompt([
      { type: 'input', name: 'compactThreshold', message: 'Compact threshold (0-1):', default: currentConfig.compactThreshold, validate: v => parseFloat(v) > 0 && parseFloat(v) < 1 || 'Must be 0-1' }
    ]);
    
    const { compactStrategy } = await inquirer.prompt([
      {
        type: 'select',
        name: 'compactStrategy',
        message: 'Compaction strategy:',
        choices: [
          { name: '🧠 Smart (preserve tool results, summarize old)', value: 'smart' },
          { name: '📝 Summarize (create summaries of old conversations)', value: 'summarize' },
          { name: '✂️  Trim Oldest (remove oldest messages)', value: 'trim-oldest' },
          { name: '📌 Keep Recent (only keep recent turns)', value: 'keep-recent' }
        ],
        default: currentConfig.compactStrategy
      }
    ]);
    
    const { preserveSystemPrompt } = await inquirer.prompt([
      { type: 'confirm', name: 'preserveSystemPrompt', message: 'Always preserve system prompt?', default: currentConfig.preserveSystemPrompt }
    ]);
    
    const { preserveRecentTurns } = await inquirer.prompt([
      { type: 'input', name: 'preserveRecentTurns', message: 'Recent turns to preserve:', default: currentConfig.preserveRecentTurns, validate: v => parseInt(v) > 0 || 'Must be > 0' }
    ]);
    
    const { preserveToolResults } = await inquirer.prompt([
      { type: 'confirm', name: 'preserveToolResults', message: 'Preserve tool results?', default: currentConfig.preserveToolResults }
    ]);
    
    const { notifyUser } = await inquirer.prompt([
      { type: 'confirm', name: 'notifyUser', message: 'Show notifications when compacting?', default: currentConfig.notifyUser }
    ]);
    
    executor.updateContextConfig({
      enabled,
      maxTokens: parseInt(maxTokens),
      warningThreshold: parseFloat(warningThreshold),
      compactThreshold: parseFloat(compactThreshold),
      compactStrategy,
      preserveSystemPrompt,
      preserveRecentTurns: parseInt(preserveRecentTurns),
      preserveToolResults,
      notifyUser
    });
    
    // Save to disk (only the context-window block)
    saveContextWindowConfig(executor.getConfig().contextWindow);
    
    console.log(chalk.green('\n✅ Context window configuration saved!'));
    await executor.closeAllSessions();
    return;
  }
  
  if (options.action === 'compact') {
    console.log(chalk.cyan('\n🔄 Forcing context compaction...\n'));
    executor.compactNow();
    const newStatus = executor.getContextStatus();
    console.log(chalk.green(`\n✅ Compaction complete!`));
    console.log(`  Tokens: ${newStatus.totalTokens.toLocaleString()} (${newStatus.usagePercent}%)`);
    console.log(`  Messages: ${newStatus.messageCount}`);
    console.log(`  Total compactions: ${newStatus.compactCount}`);
    await executor.closeAllSessions();
    return;
  }
  
  if (options.action === 'clear') {
    const confirm = await confirmDeleteTwice(['ALL saved conversation context']);
    if (confirm) {
      executor.clearContext();
      console.log(chalk.green('✅ Context cleared'));
    } else {
      console.log(chalk.yellow('Cancelled'));
    }
    await executor.closeAllSessions();
    return;
  }
  
  if (options.action === 'test') {
    console.log(chalk.cyan('\n🧪 Simulating context compaction...\n'));

    const cw = executor.getConfig().contextWindow;
    const filler = 'This is a simulated conversation message used to test context compaction. '.repeat(12);
    const targetChars = Math.ceil(cw.maxTokens * 4 * (cw.compactThreshold + 0.05));
    const messageCount = Math.max(2, Math.ceil(targetChars / filler.length));

    const testMessages = [{
      role: 'system',
      content: 'You are a helpful AI assistant with access to browser automation and system tools.'
    }];
    for (let i = 0; i < messageCount; i++) {
      testMessages.push({
        role: i % 2 === 0 ? 'user' : 'assistant',
        content: `Message ${i}: ${filler}`
      });
    }

    const beforeTokens = Math.ceil(JSON.stringify(testMessages).length / 4);
    console.log(chalk.gray(`Simulating ${testMessages.length} messages (~${beforeTokens.toLocaleString()} tokens, limit ${cw.maxTokens.toLocaleString()})`));

    const result = executor.loadContext(testMessages);

    if (result.compacted) {
      console.log(chalk.green('\n✅ Auto-compaction triggered as expected'));
      console.log(`  Before: ${beforeTokens.toLocaleString()} tokens, ${testMessages.length} messages`);
      console.log(`  After:  ${result.status.totalTokens.toLocaleString()} tokens, ${result.status.messageCount} messages`);
      console.log(`  Compactions: ${result.status.compactCount}`);
      console.log(chalk.gray(`  Strategy: ${result.status.strategy} (kept ${cw.preserveRecentTurns} recent turns)`));
    } else {
      console.log(chalk.yellow('\n⚠️  Compaction did not trigger.'));
      console.log(`  Tokens: ${result.status.totalTokens.toLocaleString()} / ${cw.maxTokens.toLocaleString()} (threshold ${Math.round(cw.compactThreshold * 100)}%)`);
      console.log(chalk.gray('  Raise maxTokens or lower the threshold in: danavam executor context config'));
    }

    await executor.closeAllSessions();
    return;
  }
  
  console.log(chalk.red('Unknown context action: ' + options.action));
  console.log(chalk.cyan('Actions: status, config, compact, clear, test'));
}

async function showExecutorCapabilities() {
  const SmartExecutor = require('../proxy/smart-executor');
  const executor = new SmartExecutor({ ...loadExecutorConfig(), quiet: true });
  
  printBanner();
  console.log(chalk.cyan.bold('\n🔍 System Capabilities Detection\n'));
  
  const spinner = ora('Detecting capabilities...').start();
  const caps = await executor.detectCapabilities();
  spinner.succeed('Detection complete');
  
  console.log(chalk.cyan('\n📊 Capability Report:'));
  console.log('─'.repeat(50));
  
  console.log(chalk.bold('\n🎭 Playwright:'));
  console.log('  Available: ' + (caps.playwright ? chalk.green('YES ✅') : chalk.red('NO ❌')));
  if (caps.playwright) {
    console.log('  Version: ' + caps.playwrightVersion);
    console.log('  Browsers: ' + (caps.browsers.length ? caps.browsers.join(', ') : 'None installed'));
  }
  
  console.log(chalk.bold('\n🤖 Claude Code:'));
  console.log('  Available: ' + (caps.claudeCode ? chalk.green('YES ✅') : chalk.red('NO ❌')));
  if (caps.claudeCode) {
    console.log('  Version: ' + caps.claudeCodeVersion);
  }
  
  console.log(chalk.bold('\n💻 System:'));
  console.log('  Platform: ' + caps.platform);
  console.log('  Node.js: ' + caps.nodeVersion);
  console.log('  Shell: ' + caps.shell);
  console.log('  Display: ' + (caps.hasDisplay ? 'Yes' : 'No (headless only)'));
  
  console.log(chalk.bold('\n🛠️  Available Tools: ' + executor.getFunctionDefinitions().length));
  
  console.log(chalk.cyan('\n💡 Recommendations:'));
  if (!caps.playwright) {
    console.log('  • Install Playwright: ' + chalk.cyan('npm install playwright && npx playwright install'));
  }
  if (!caps.claudeCode) {
    console.log('  • Install Claude Code: ' + chalk.cyan('npm install -g @anthropic-ai/claude-code'));
  }
  if (caps.playwright && caps.claudeCode) {
    console.log('  • ' + chalk.green('Perfect! Both engines available - full hybrid mode enabled'));
  }
  
  await executor.closeAllSessions();
}

program
  .command('executor')
  .alias('exec')
  .description('🧠 Smart Hybrid Executor - Configure auto-detection & routing')
  .argument('[action]', 'Action: config, capabilities, tools, test, run, context')
  .argument('[tool]', 'Tool name for test')
  .option('-c, --category <cat>', 'Filter tools by category (browser, system, composite)')
  .option('-p, --params <json>', 'Parameters as JSON for test')
  .option('--ctx-action <action>', 'Context action: status, config, compact, clear, test')
  .addHelpText('after', examples([
    'danavam executor tools                       # list the 21 built-in tools',
    'danavam executor tools -c browser            # only browser tools',
    'danavam executor capabilities                # what this machine can do',
    'danavam executor test system.info',
    `danavam executor test system.exec --params '{"command":"node --version"}'`,
    `danavam executor test browser.navigate --params '{"url":"https://example.com"}'`,
    'danavam executor run                         # pick a tool, fill parameters interactively',
    'danavam executor config                      # strategy, browser, allow/block lists',
    'danavam executor context test                # simulate context compaction'
  ]) + `
PowerShell needs the inner quotes escaped:
  danavam executor test system.exec --params '{\\"command\\":\\"node --version\\"}'
`)
  .action(async (action, tool, options) => {
    if (!action || action === 'config') {
      await interactiveExecutorConfig();
      return;
    }
    
    if (action === 'capabilities' || action === 'caps' || action === 'detect') {
      await showExecutorCapabilities();
      return;
    }
    
    if (action === 'tools' || action === 'list') {
      await listExecutorTools(options.category);
      return;
    }
    
    if (action === 'context' || action === 'ctx') {
      // When using 'executor context test', the 'test' becomes the second positional arg (tool)
      const contextAction = options.ctxAction || tool || 'status';
      await manageContextWindow({ action: contextAction, ...options });
      return;
    }
    
    if (action === 'test') {
      if (!tool) {
        console.log(chalk.red('Usage: danavam executor test <tool-name> [--params \'{"key":"val"}\']'));
        return;
      }
      let params = {};
      if (options.params) {
        try {
          params = JSON.parse(options.params);
        } catch (e) {
          throw new DanavamError(`--params must be JSON, e.g. --params '{"url":"https://example.com"}'` +
            (process.platform === 'win32' ? `\n   In PowerShell escape inner quotes: --params '{\\"url\\":\\"https://example.com\\"}'` : ''));
        }
      }
      await testExecutorTool(tool, params);
      return;
    }
    
    if (action === 'run') {
      await runExecutorToolInteractive();
      return;
    }
    
    console.log(chalk.red('Unknown action: ' + action));
    console.log(chalk.cyan('Actions: config, capabilities, tools, test, run, context'));
  });

// ──────────────────────────────────────────────────────────────────────────────
// TEAM / MULTI-AGENT ORCHESTRATION
// ──────────────────────────────────────────────────────────────────────────────

const TEAMS_DIR = path.join(globalConfigDir, 'teams');

const TEAM_ROLES = {
  architect: { name: 'Architect', desc: 'System design, APIs, data models, tech decisions', emoji: '🏗️' },
  coder: { name: 'Coder', desc: 'Implementation, writing code, features, bug fixes', emoji: '💻' },
  reviewer: { name: 'Code Reviewer', desc: 'Code quality, bugs, best practices, standards', emoji: '🔍' },
  tester: { name: 'Tester', desc: 'Unit tests, integration tests, edge cases, coverage', emoji: '🧪' },
  debugger: { name: 'Debugger', desc: 'Root cause analysis, logs, reproducing issues', emoji: '🐛' },
  researcher: { name: 'Researcher', desc: 'Tech research, comparing options, feasibility', emoji: '🔬' },
  security: { name: 'Security', desc: 'Vulnerabilities, auth, encryption, compliance', emoji: '🛡️' },
  optimizer: { name: 'Optimizer', desc: 'Performance, memory, speed, complexity', emoji: '⚡' },
  documenter: { name: 'Documenter', desc: 'Docs, README, API docs, comments', emoji: '📝' },
  devops: { name: 'DevOps', desc: 'CI/CD, deployment, infra, monitoring', emoji: '🚀' },
  lead: { name: 'Team Lead', desc: 'Weighs the team input and makes the final decision', emoji: '🎯' },
  custom: { name: 'Custom Role', desc: 'Define your own', emoji: '✨' }
};

const EFFORT_LEVELS = {
  low: { name: 'Low (Quick)', desc: 'Fast, concise output, minimal reasoning', tokens: 1000 },
  medium: { name: 'Medium (Balanced)', desc: 'Good balance of depth and speed', tokens: 3000 },
  high: { name: 'High (Thorough)', desc: 'Deep analysis, comprehensive, detailed', tokens: 6000 },
  max: { name: 'Maximum (Exhaustive)', desc: 'Exhaustive, leave no stone unturned', tokens: 8000 }
};

const BUILTIN_TEAMS = {
  'pair': {
    name: 'Pair Programming',
    desc: 'Driver + Navigator - classic pair programming',
    agents: [
      { role: 'coder', title: 'Driver', effort: 'high' },
      { role: 'reviewer', title: 'Navigator', effort: 'medium' }
    ]
  },
  'review': {
    name: 'Code Review Squad',
    desc: 'Multi-angle code review: quality + security + performance',
    agents: [
      { role: 'reviewer', title: 'Quality Lead', effort: 'high' },
      { role: 'security', title: 'Security Auditor', effort: 'high' },
      { role: 'optimizer', title: 'Performance', effort: 'medium' }
    ]
  },
  'feature': {
    name: 'Feature Factory',
    desc: 'Full cycle: Design → Code → Test → Document',
    agents: [
      { role: 'architect', title: 'Architect', effort: 'high' },
      { role: 'coder', title: 'Developer', effort: 'high' },
      { role: 'tester', title: 'QA Engineer', effort: 'medium' },
      { role: 'documenter', title: 'Tech Writer', effort: 'low' }
    ]
  },
  'debug': {
    name: 'Debug Squad',
    desc: 'Collaborative debugging with fresh perspectives',
    agents: [
      { role: 'debugger', title: 'Primary Debugger', effort: 'high' },
      { role: 'reviewer', title: 'Fresh Eyes', effort: 'medium' },
      { role: 'architect', title: 'System Thinker', effort: 'high' }
    ]
  },
  'research': {
    name: 'Research Council',
    desc: 'Multiple researchers debate, lead decides',
    agents: [
      { role: 'researcher', title: 'Researcher A', effort: 'high' },
      { role: 'researcher', title: 'Researcher B', effort: 'high' },
      { role: 'lead', title: 'Decision Maker', effort: 'high' }
    ]
  },
  'full': {
    name: 'Full Dev Team',
    desc: 'Complete team: Architect → Code → Review → Test → Secure → Document',
    agents: [
      { role: 'architect', title: 'Lead Architect', effort: 'high' },
      { role: 'coder', title: 'Senior Dev', effort: 'high' },
      { role: 'reviewer', title: 'Code Reviewer', effort: 'medium' },
      { role: 'tester', title: 'QA Lead', effort: 'medium' },
      { role: 'security', title: 'Security Eng', effort: 'medium' },
      { role: 'documenter', title: 'Tech Writer', effort: 'low' }
    ]
  }
};

function ensureTeamsDir() {
  if (!fs.existsSync(TEAMS_DIR)) fs.mkdirSync(TEAMS_DIR, { recursive: true });
}

// Team names become file names: keep them to a safe character set so a
// name such as "../../x" can never point outside ~/.danavam/teams.
function teamSlug(name) {
  const slug = String(name || '').toLowerCase().trim().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 50);
  if (!slug) throw new DanavamError('Team names may use letters, digits, "-" and "_".');
  return slug;
}

function getTeamPath(name) {
  return path.join(TEAMS_DIR, teamSlug(name) + '.json');
}

function loadTeam(name) {
  let teamPath;
  try { teamPath = getTeamPath(name); } catch { return null; }
  if (fs.existsSync(teamPath)) {
    const team = readJsonFile(teamPath, null);
    return team && Array.isArray(team.agents) ? team : null;
  }
  return null;
}

function saveTeam(name, team) {
  ensureTeamsDir();
  writePrivateFile(getTeamPath(name), JSON.stringify(team, null, 2));
}

function listTeams() {
  ensureTeamsDir();
  return fs.readdirSync(TEAMS_DIR)
    .filter(f => f.endsWith('.json'))
    .map(f => {
      const team = readJsonFile(path.join(TEAMS_DIR, f), null);
      return team && Array.isArray(team.agents) ? { ...team, name: f.replace(/\.json$/, '') } : null;
    })
    .filter(Boolean);
}

// The provider used when a team member has none (built-in presets).
function defaultTeamProvider() {
  const mode = readDanavamClaudeMode();
  if (mode && PROVIDERS[mode.provider]?.keyPrefix && getAnyApiKey(mode.provider)) return mode.provider;
  return Object.keys(PROVIDERS).find(id => PROVIDERS[id].keyPrefix && getAnyApiKey(id)) || 'nvidia';
}

function resolveTeamAgent(agent, overrides = {}) {
  const provider = overrides.provider || agent.provider || defaultTeamProvider();
  const mode = readDanavamClaudeMode();
  const model = overrides.model || agent.model ||
    (mode?.provider === provider && mode.model ? mode.model : PROVIDERS[provider]?.defaultModel);
  return {
    ...agent,
    provider,
    model,
    role: TEAM_ROLES[agent.role] ? agent.role : 'custom',
    effort: EFFORT_LEVELS[agent.effort] ? agent.effort : 'medium',
    title: String(agent.title || TEAM_ROLES[agent.role]?.name || 'Agent').slice(0, 60)
  };
}

function validateTeamKeys(team, overrides = {}) {
  const missing = [];
  for (const raw of team.agents) {
    const agent = resolveTeamAgent(raw, overrides);
    const provider = PROVIDERS[agent.provider];
    if (!provider) {
      missing.push(agent.title + ' (unknown provider ' + agent.provider + ')');
      continue;
    }
    if (provider.keyPrefix && !getAnyApiKey(agent.provider)) {
      missing.push(agent.title + ' (' + provider.name + ')');
    }
  }
  return missing;
}

function buildAgentPrompt(agent, task, previousOutputs = []) {
  const roleInfo = TEAM_ROLES[agent.role] || TEAM_ROLES.custom;
  const effortInfo = EFFORT_LEVELS[agent.effort] || EFFORT_LEVELS.medium;

  let prompt = 'You are ' + agent.title + ', a ' + roleInfo.name.toLowerCase() + '.\n';
  prompt += 'Role: ' + roleInfo.desc + '\n';
  prompt += 'Effort Level: ' + effortInfo.name + ' - ' + effortInfo.desc + '\n\n';
  prompt += 'TASK: ' + task + '\n\n';

  if (previousOutputs.length > 0) {
    prompt += '=== PREVIOUS TEAM MEMBERS\' WORK ===\n\n';
    previousOutputs.forEach((out, idx) => {
      prompt += '--- ' + (idx + 1) + '. ' + out.agentTitle + ' (' + out.role + ') ---\n' + out.output + '\n\n';
    });
    prompt += '=== YOUR TURN ===\n\n';
  }

  prompt += 'INSTRUCTIONS:\n';
  prompt += '- Apply your expertise as ' + roleInfo.name + '\n';
  prompt += '- Effort: ' + effortInfo.desc + '\n';
  prompt += '- Be specific, actionable, and production-ready\n';
  prompt += '- Output format: Clear sections with headers\n';

  if (agent.customPrompt) {
    prompt += '\nADDITIONAL CONTEXT: ' + agent.customPrompt + '\n';
  }

  return prompt;
}

async function callAgentAPI(agent, prompt) {
  const provider = PROVIDERS[agent.provider];
  if (!provider) throw new Error('Unknown provider: ' + agent.provider);
  if (!provider.apiUrl) throw new Error(provider.name + ' cannot be used for teams');

  const apiKey = getAnyApiKey(agent.provider);
  if (!apiKey && provider.keyPrefix) throw new Error('No API key for ' + provider.name + ' (run danavam setup)');

  const effortInfo = EFFORT_LEVELS[agent.effort] || EFFORT_LEVELS.medium;
  const roleName = (TEAM_ROLES[agent.role] || TEAM_ROLES.custom).name;
  let headers;
  let body;

  if (agent.provider === 'anthropic') {
    headers = { 'x-api-key': apiKey, 'anthropic-version': '2023-06-01', 'Content-Type': 'application/json' };
    body = {
      model: agent.model,
      max_tokens: effortInfo.tokens,
      system: 'You are ' + agent.title + ', a ' + roleName + '.',
      messages: [{ role: 'user', content: prompt }]
    };
  } else {
    headers = {
      Authorization: 'Bearer ' + apiKey,
      'Content-Type': 'application/json',
      ...(agent.provider === 'openrouter' ? { 'HTTP-Referer': 'https://www.npmjs.com/package/danavam', 'X-Title': 'danavam-team' } : {})
    };
    body = {
      model: agent.model,
      max_tokens: effortInfo.tokens,
      messages: [
        { role: 'system', content: 'You are ' + agent.title + ', a ' + roleName + '.' },
        { role: 'user', content: prompt }
      ],
      temperature: 0.3
    };
  }

  const response = await fetch(provider.apiUrl, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(10 * 60 * 1000)
  });

  if (!response.ok) {
    const err = await response.json().catch(() => ({}));
    const detail = err.error?.message || err.detail || err.message || 'request failed';
    throw new Error(provider.name + ' API error ' + response.status + ': ' + detail);
  }

  const data = await response.json();
  if (agent.provider === 'anthropic') {
    return (data.content || []).filter(b => b.type === 'text').map(b => b.text).join('\n') || '(empty answer)';
  }
  return data.choices?.[0]?.message?.content || '(empty answer)';
}

async function runTeamSession(teamName, task, overrides = {}) {
  const stored = loadTeam(teamName);
  const team = stored || BUILTIN_TEAMS[teamName];
  if (!team) {
    throw new DanavamError('Team "' + teamName + '" not found. See them with: danavam team list');
  }

  const missing = validateTeamKeys(team, overrides);
  if (missing.length > 0) {
    throw new DanavamError('Missing API keys for: ' + missing.join(', ') + '\n   Run `danavam setup` (or pass --provider with a provider you have a key for).');
  }

  const agents = team.agents.map(a => resolveTeamAgent(a, overrides));

  printBanner();
  console.log(chalk.cyan.bold('🤝  Team: ' + (team.name || teamName)));
  if (team.desc) console.log(chalk.gray('   ' + team.desc));
  console.log(chalk.gray('   Agents: ' + agents.length + ' | Task: ' + task + '\n'));
  console.log('─'.repeat(60));

  const results = [];
  const previousOutputs = [];

  for (const agent of agents) {
    const roleInfo = TEAM_ROLES[agent.role] || TEAM_ROLES.custom;
    const effortInfo = EFFORT_LEVELS[agent.effort] || EFFORT_LEVELS.medium;

    console.log(chalk.cyan('\n' + roleInfo.emoji + '  ' + agent.title + ' [' + roleInfo.name + ']'));
    console.log(chalk.gray('   Provider: ' + agent.provider + ' | Model: ' + agent.model + ' | Effort: ' + effortInfo.name));

    const spinner = ora(agent.title + ' thinking...').start();
    try {
      const output = await callAgentAPI(agent, buildAgentPrompt(agent, task, previousOutputs));
      results.push({ agent: agent.title, role: agent.role, provider: agent.provider, model: agent.model, output });
      previousOutputs.push({ agentTitle: agent.title, role: agent.role, output });
      spinner.succeed(agent.title + ' done (' + output.length + ' chars)');
    } catch (err) {
      spinner.fail(agent.title + ' failed: ' + err.message);
      results.push({ agent: agent.title, role: agent.role, provider: agent.provider, model: agent.model, error: err.message });
    }
  }

  console.log('\n' + '='.repeat(60));
  console.log(chalk.bold('\n📋  TEAM OUTPUT\n'));
  for (const result of results) {
    const roleInfo = TEAM_ROLES[result.role] || TEAM_ROLES.custom;
    console.log(roleInfo.emoji + '  ' + chalk.bold(result.agent) + ' (' + result.role + ')');
    console.log(result.error ? chalk.red('   Error: ' + result.error) : result.output);
    console.log();
  }

  const logDir = path.join(globalConfigDir, 'sessions');
  fs.mkdirSync(logDir, { recursive: true });
  const logFile = path.join(logDir, 'team-' + teamSlug(teamName) + '-' + Date.now() + '.json');
  writePrivateFile(logFile, JSON.stringify({ team: teamName, task, timestamp: new Date().toISOString(), results }, null, 2));
  console.log(chalk.gray('Saved to ' + logFile));
  if (results.some(r => r.error)) process.exitCode = 1;
}

async function interactiveTeamBuilder() {
  printBanner();
  console.log(chalk.cyan.bold('\n🤝  AI Team Builder - Create Your Dream Team\n'));
  
  const { startMode } = await inquirer.prompt([
    {
      type: 'select',
      name: 'startMode',
      message: 'How would you like to build your team?',
      choices: [
        { name: '🎯 Use a preset team (recommended)', value: 'preset' },
        { name: '🛠️  Build custom team from scratch', value: 'custom' },
        { name: '📋  Show all presets', value: 'show' }
      ]
    }
  ]);
  
  if (startMode === 'show') {
    console.log(chalk.cyan('\n📋  Built-in Team Presets:\n'));
    for (const [key, team] of Object.entries(BUILTIN_TEAMS)) {
      console.log(chalk.green('  ' + key) + ' - ' + team.name);
      console.log(chalk.gray('    ' + team.desc));
      console.log(chalk.gray('    ' + team.agents.length + ' agents: ' + team.agents.map(a => a.title + ' [' + a.role + ']').join(', ')));
      console.log();
    }
    return interactiveTeamBuilder();
  }
  
  let teamAgents = [];
  let teamName = '';
  let teamDesc = '';
  
  if (startMode === 'preset') {
    const { presetKey } = await inquirer.prompt([
      {
        type: 'select',
        name: 'presetKey',
        message: 'Choose a preset:',
        choices: Object.entries(BUILTIN_TEAMS).map(([key, t]) => ({
          name: t.name + ' - ' + t.desc,
          value: key
        }))
      }
    ]);
    
    const preset = BUILTIN_TEAMS[presetKey];
    teamName = preset.name.toLowerCase().replace(/\s+/g, '-');
    teamDesc = preset.desc;
    teamAgents = JSON.parse(JSON.stringify(preset.agents));
    
    console.log(chalk.green('\n✅  Loaded preset: ' + preset.name));
    console.log(chalk.gray('   ' + preset.agents.length + ' agents ready to customize\n'));
  }
  
  if (startMode === 'custom') {
    console.log(chalk.cyan('\n🧩  Add team members (in the order they should work)\n'));
    let adding = true;
    while (adding && teamAgents.length < 10) {
      const { role } = await inquirer.prompt([{
        type: 'select',
        name: 'role',
        message: 'Role for agent ' + (teamAgents.length + 1) + ':',
        choices: Object.entries(TEAM_ROLES).map(([key, r]) => ({ name: r.emoji + '  ' + r.name + ' — ' + r.desc, value: key }))
      }]);
      teamAgents.push({ role, title: TEAM_ROLES[role].name, effort: 'medium' });
      if (teamAgents.length >= 1) {
        const { more } = await inquirer.prompt([{ type: 'confirm', name: 'more', message: 'Add another agent?', default: teamAgents.length < 2 }]);
        adding = more;
      }
    }
    teamName = 'my-team';
    teamDesc = teamAgents.map(a => a.title).join(' → ');
  }

  console.log(chalk.cyan('\n🎨  Customize Your Agents\n'));
  console.log(chalk.gray('For each agent, choose: Provider, Model, Effort Level, Custom Instructions\n'));

  const availableProviders = Object.entries(PROVIDERS)
    .filter(([, p]) => p.keyPrefix && p.apiUrl)
    .map(([id, p]) => {
      const hasKey = getAnyApiKey(id);
      return {
        name: (hasKey ? '✅' : '❌') + ' ' + p.name,
        value: id,
        disabled: hasKey ? false : 'no key saved'
      };
    });

  if (availableProviders.every(p => p.disabled)) {
    throw new DanavamError('No provider keys are saved yet. Run `danavam setup` first.');
  }

  for (let i = 0; i < teamAgents.length; i++) {
    const agent = teamAgents[i];
    const roleInfo = TEAM_ROLES[agent.role] || TEAM_ROLES.custom;
    console.log(chalk.cyan('\n--- Agent ' + (i + 1) + '/' + teamAgents.length + ': ' + agent.title + ' (' + roleInfo.name + ') ---'));
    
    const { provider } = await inquirer.prompt([
      { type: 'select', name: 'provider', message: 'Select AI Provider:', choices: availableProviders }
    ]);
    
    const model = await chooseModel(provider);

    const { effort } = await inquirer.prompt([
      {
        type: 'select',
        name: 'effort',
        message: 'Effort Level:',
        choices: Object.entries(EFFORT_LEVELS).map(([key, v]) => ({ 
          name: v.name + ' - ' + v.desc + ' (~' + v.tokens + ' tokens)', 
          value: key 
        })),
        default: agent.effort || 'medium'
      }
    ]);
    
    const { customPrompt } = await inquirer.prompt([
      {
        type: 'input',
        name: 'customPrompt',
        message: 'Custom instructions (optional):',
        default: ''
      }
    ]);
    
    const { editTitle } = await inquirer.prompt([
      {
        type: 'input',
        name: 'editTitle',
        message: 'Agent display name:',
        default: agent.title
      }
    ]);
    
    agent.provider = provider;
    agent.model = model;
    agent.effort = effort;
    agent.customPrompt = customPrompt || undefined;
    agent.title = editTitle;
    
    console.log(chalk.green('   ✅ ' + agent.title + ' configured: ' + provider + '/' + model + ' @ ' + EFFORT_LEVELS[effort].name));
  }
  
  const { finalName, finalDesc } = await inquirer.prompt([
    {
      type: 'input',
      name: 'finalName',
      message: 'Team name (for CLI):',
      default: teamName,
      validate: v => /[a-z0-9]/i.test(v) || 'Use letters or digits'
    },
    {
      type: 'input',
      name: 'finalDesc',
      message: 'Team description:',
      default: teamDesc
    }
  ]);
  
  const slug = teamSlug(finalName);
  const team = {
    name: slug,
    desc: finalDesc,
    agents: teamAgents,
    createdAt: new Date().toISOString()
  };

  saveTeam(slug, team);

  console.log(chalk.green('\n✅  Team "' + slug + '" saved with ' + teamAgents.length + ' agents!'));
  console.log(chalk.cyan('\n🚀  Run your team:'));
  console.log(chalk.white('   danavam team run ' + slug + ' --task "your task here"'));
  
  const { runNow } = await inquirer.prompt([
    { type: 'confirm', name: 'runNow', message: 'Run this team now?', default: false }
  ]);
  
  if (runNow) {
    const { task } = await inquirer.prompt([
      { type: 'input', name: 'task', message: 'What should the team work on?' }
    ]);
    await runTeamSession(slug, task);
  }
}

program
  .command('team')
  .description('🤝 Multi-agent teams: several AI roles work on one task in turn')
  .argument('[action]', 'build | run | list | show | delete')
  .argument('[name]', 'Team name (a preset such as "review" or one you built)')
  .option('-t, --task <task>', 'Task for the team (for run)')
  .option('-p, --provider <id>', 'Use this provider for every agent (run)')
  .option('-m, --model <id>', 'Use this model for every agent (run)')
  .option('-y, --yes', 'Skip the two delete confirmations (delete)')
  .addHelpText('after', examples([
    'danavam team list                                        # presets + your teams',
    'danavam team show review',
    'danavam team run review --task "review src/auth.js for bugs"',
    'danavam team run feature --task "add a /health endpoint" --model moonshotai/kimi-k3.1-pro',
    'danavam team build                                       # interactive team builder',
    'danavam team delete my-team'
  ]) + `
Presets use your Danavam provider and model unless you pass --provider/--model.
Each agent sees the task plus the previous agents' answers. Sessions are saved
in ~/.danavam/sessions/.
`)
  .action(async (action, name, options) => {
    if (!action || action === 'build') {
      await interactiveTeamBuilder();
      return;
    }

    if (action === 'presets' || action === 'list') {
      console.log(chalk.cyan.bold('Built-in presets') + chalk.gray('  (run with: danavam team run <name> --task "...")\n'));
      for (const [key, team] of Object.entries(BUILTIN_TEAMS)) {
        console.log(chalk.green('  ' + key.padEnd(10)) + chalk.bold(team.name) + chalk.gray(' — ' + team.desc));
        console.log(chalk.gray('              ' + team.agents.map(a => a.title).join(' → ')));
      }
      const customTeams = listTeams();
      if (customTeams.length > 0) {
        console.log(chalk.cyan.bold('\nYour teams\n'));
        for (const team of customTeams) {
          console.log(chalk.green('  ' + team.name.padEnd(10)) + (team.desc || ''));
          console.log(chalk.gray('              ' + team.agents.map(a => a.title + ' [' + (a.provider || 'default') + ']').join(' → ')));
        }
      }
      console.log();
      return;
    }

    if (action === 'run') {
      if (!name) throw new DanavamError('Usage: danavam team run <name> --task "your task"');
      if (!options.task) throw new DanavamError('Add the task: danavam team run ' + name + ' --task "what the team should do"');
      if (options.provider && !PROVIDERS[options.provider]?.apiUrl) {
        throw new DanavamError('Teams can use: ' + Object.keys(PROVIDERS).filter(id => PROVIDERS[id].apiUrl).join(', '));
      }
      await runTeamSession(name, options.task, { provider: options.provider, model: options.model });
      return;
    }

    if (action === 'show') {
      if (!name) throw new DanavamError('Usage: danavam team show <name>');
      const team = loadTeam(name) || BUILTIN_TEAMS[name];
      if (!team) throw new DanavamError('Team "' + name + '" not found. See them with: danavam team list');
      console.log(chalk.cyan.bold('🤝  Team: ' + (team.name || name)));
      if (team.desc) console.log(chalk.gray('   ' + team.desc));
      console.log('\n📋  Agents (in order):');
      team.agents.forEach((raw, i) => {
        const a = resolveTeamAgent(raw, { provider: options.provider, model: options.model });
        const roleInfo = TEAM_ROLES[a.role] || TEAM_ROLES.custom;
        console.log('  ' + (i + 1) + '. ' + roleInfo.emoji + ' ' + chalk.bold(a.title) + ' [' + roleInfo.name + ']');
        console.log(chalk.gray('     Provider: ' + a.provider + ' | Model: ' + a.model + ' | Effort: ' + (EFFORT_LEVELS[a.effort] || EFFORT_LEVELS.medium).name));
        if (a.customPrompt) console.log(chalk.gray('     Custom: ' + a.customPrompt));
      });
      const missing = validateTeamKeys(team, { provider: options.provider, model: options.model });
      console.log(missing.length
        ? chalk.yellow('\n⚠️  Missing keys: ' + missing.join(', '))
        : chalk.green('\n✅ All API keys are configured'));
      return;
    }

    if (action === 'delete') {
      if (!name) throw new DanavamError('Usage: danavam team delete <name>');
      const teamPath = getTeamPath(name);
      if (!fs.existsSync(teamPath)) throw new DanavamError('Team "' + name + '" not found (built-in presets cannot be deleted)');
      if (!await confirmDeleteTwice(['team "' + teamSlug(name) + '" (' + teamPath + ')'], { yes: options.yes })) return;
      fs.unlinkSync(teamPath);
      console.log(chalk.green('✅ Team "' + teamSlug(name) + '" deleted'));
      return;
    }

    throw new DanavamError('Unknown action: ' + action + '. Use: build, run, list, show, delete');
  });

// ──────────────────────────────────────────────────────────────────────────────
// HELPER FUNCTIONS FOR EXPERT COMMANDS
// ──────────────────────────────────────────────────────────────────────────────

function getAllStoredKeys() {
  const keys = [];
  
  for (const [toolId, tool] of Object.entries(TOOLS)) {
    for (const providerId of tool.providers) {
      const provider = PROVIDERS[providerId];
      if (!provider || !provider.keyPrefix) continue;
      
      const keyPath = getProviderKeyPath(toolId, providerId);
      const keyFull = readProviderKey(toolId, providerId);
      
      let keyFromSettings = null;
      if (provider.envVars?.API_KEY) {
        const settings = readToolSettings(toolId);
        keyFromSettings = settings.env?.[provider.envVars.API_KEY] || null;
      }
      
      const hasKey = keyFull || keyFromSettings;
      if (hasKey) {
        const fullKey = keyFull || keyFromSettings;
        keys.push({
          toolId,
          providerId,
          keyPath,
          keyPreview: maskKey(fullKey),
          keyFull: fullKey
        });
      }
    }
  }
  
  return keys;
}

function maskKey(key) {
  if (!key || key.length < 12) return '***';
  return key.slice(0, 8) + '...' + key.slice(-4);
}

/**
 * Check a key against its provider with the cheapest request available.
 * Resolves { ok, reason?: 'auth' | 'network' | 'http', message?, note? }.
 */
async function validateKeyWithAPI(providerId, apiKey, model) {
  const provider = PROVIDERS[providerId];
  if (!provider || !provider.keyPrefix) return { ok: true, note: 'no key needed' };

  const request = {
    anthropic: () => fetch('https://api.anthropic.com/v1/models?limit=1', {
      headers: { 'x-api-key': apiKey, 'anthropic-version': '2023-06-01' },
      signal: AbortSignal.timeout(20000)
    }),
    openai: () => fetch('https://api.openai.com/v1/models', {
      headers: { Authorization: 'Bearer ' + apiKey },
      signal: AbortSignal.timeout(20000)
    }),
    openrouter: () => fetch('https://openrouter.ai/api/v1/key', {
      headers: { Authorization: 'Bearer ' + apiKey },
      signal: AbortSignal.timeout(20000)
    }),
    // NVIDIA's model list is public, so only a (tiny) completion proves the key.
    nvidia: () => fetch(provider.apiUrl, {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + apiKey, 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: model || provider.defaultModel, messages: [{ role: 'user', content: 'hi' }], max_tokens: 1, stream: false }),
      signal: AbortSignal.timeout(45000)
    })
  }[providerId];

  if (!request) return { ok: true, note: 'not checked' };

  let res;
  try {
    res = await request();
  } catch (err) {
    return { ok: false, reason: 'network', message: err.name === 'TimeoutError' ? 'the provider did not answer in time' : (err.cause?.code || err.message) };
  }

  if (res.ok) return { ok: true };
  if (res.status === 401 || res.status === 403) return { ok: false, reason: 'auth', message: 'HTTP ' + res.status };
  // The key was accepted but the request was not (unknown model, rate limit...).
  if (res.status === 404) return { ok: true, note: 'key OK, but model "' + (model || provider.defaultModel) + '" was not found — see `danavam models`' };
  if (res.status === 429) return { ok: true, note: 'key OK, currently rate-limited' };
  if (res.status === 400 || res.status === 422) return { ok: true, note: 'key OK' };
  return { ok: false, reason: 'http', message: 'HTTP ' + res.status };
}

// ─── Entry point ─────────────────────────────────────────────────────

async function main() {
  const args = process.argv.slice(2);

  if (args.length === 0) {
    // First run: guided setup. Afterwards: a status overview.
    if (getConfiguredTools().length === 0) {
      if (!process.stdin.isTTY) {
        program.outputHelp();
        return;
      }
      await runSetup({});
    } else {
      await showStatus();
      printNextSteps();
    }
    return;
  }

  await program.parseAsync(process.argv);
}

main().catch((err) => {
  if (err && (err.name === 'ExitPromptError' || /force closed|User force closed/i.test(err.message || ''))) {
    console.log(chalk.gray('\nCancelled.'));
    process.exitCode = 130;
    return;
  }
  if (err instanceof DanavamError) {
    console.error(chalk.red('\n❌ ' + err.message));
  } else {
    console.error(chalk.red('\n❌ Unexpected error: ' + (err?.message || err)));
    if (process.env.DANAVAM_DEBUG) console.error(err?.stack);
    else console.error(chalk.gray('   Run again with DANAVAM_DEBUG=1 for details, or `danavam doctor` to diagnose.'));
  }
  process.exitCode = 1;
});
