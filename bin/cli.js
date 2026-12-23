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
const chalk = require('chalk').default;
// `inquirer` and `ora` cost about 1.8 s of the 2.5 s this CLI took to start,
// and almost no command uses them: they are only for interactive prompts and
// spinners. Load them on first use instead, so `danavam --version`,
// `danavam status` and every non-interactive command start in well under a
// second. The call sites are unchanged (`inquirer.prompt(...)`, `ora(...)`).
let inquirerModule = null;
const inquirer = {
  prompt: (...args) => {
    if (!inquirerModule) inquirerModule = require('inquirer').default;
    return inquirerModule.prompt(...args);
  }
};
let oraModule = null;
const ora = (...args) => {
  if (!oraModule) oraModule = require('ora').default;
  return oraModule(...args);
};

const pkg = require('../package.json');
const freeModels = require('../lib/free-models');
const hints = require('../lib/hints');
const browserTools = require('../lib/browser-tools');
const claudeLauncher = require('../lib/claude-launcher');
const claudeEnv = require('../lib/claude-env');
const { isClaudeModel } = require('../lib/claude-chat');
const teamRuns = require('../lib/team-runs');
const teams = require('../lib/teams');
const { getLogger, configureLogger } = require('../lib/logger');
const { redactText } = require('../lib/redact');

// Initialize logger early.
// The console sink is opt-in for the CLI. The commands print their own
// output, and a machine-readable one (`--version`, `--json`, `danavam
// feedback --json`) must stay parseable, so raw INFO/WARN lines must not be
// mixed into stdout. Everything still goes to `~/.danavam/logs/danavam.log`.
// `DANAVAM_LOG_CONSOLE=1` brings the console lines back; the proxy server
// turns its own console sink on when it is loaded (`proxy/server.js`).
const log = getLogger();
const wantsConsoleLog = ['1', 'true', 'yes', 'on']
  .includes(String(process.env.DANAVAM_LOG_CONSOLE || '').trim().toLowerCase());
configureLogger({ console: wantsConsoleLog, file: true });

const PROXY_PORT = (() => {
  const port = parseInt(process.env.DANAVAM_PORT || '8083', 10);
  return Number.isInteger(port) && port > 0 && port < 65536 ? port : 8083;
})();
const PROXY_URL = 'http://127.0.0.1:' + PROXY_PORT;
const PROXY_PROVIDERS = ['nvidia', 'groq', 'openai', 'openrouter'];

// Supported AI coding tools
const TOOLS = {
  claude: {
    name: 'Claude Code',
    configDir: '.claude',
    settingsFile: 'settings.json',
    envPrefix: 'ANTHROPIC_',
    cliCommand: 'claude',
    installHint: 'npm install -g @anthropic-ai/claude-code',
    providers: ['nvidia', 'groq', 'anthropic', 'openai', 'openrouter']
  },
  aider: {
    name: 'Aider',
    configDir: '.aider',
    settingsFile: 'config.yml',
    envPrefix: 'AIDER_',
    cliCommand: 'aider',
    installHint: 'python -m pip install aider-install && aider-install',
    launchable: true,
    providers: ['anthropic', 'groq', 'openai', 'openrouter']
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
    providers: ['anthropic', 'groq', 'openai', 'ollama']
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
    // Ordered by how fast the free trial endpoint answers. Models with a
    // known catch still appear, with a warning from MODEL_NOTES
    // (lib/free-models.js); only models the provider has retired are gone.
    models: [
      'nvidia/nemotron-3.5-lightning-30b-a3b',
      'nvidia/nemotron-3.5-super-vl-120b-a12b',
      'qwen/qwen4-35b-a3b',
      'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning',
      'nvidia/nemotron-3-ultra-550b-a55b',
      'moonshotai/kimi-k3.1-pro',
      'minimaxai/minimax-m3.1-flash',
      'z-ai/glm-5.3-flash'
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
  groq: {
    name: 'Groq (free tier)',
    keyPrefix: 'gsk_',
    keyUrl: 'https://console.groq.com/keys',
    apiUrl: 'https://api.groq.com/openai/v1/chat/completions',
    models: [
      'openai/gpt-oss-120b',
      'openai/gpt-oss-20b',
      'llama-3.3-70b-versatile',
      'llama-3.1-8b-instant',
      'moonshotai/kimi-k2-instruct',
      'qwen/qwen3-32b'
    ],
    defaultModel: 'openai/gpt-oss-120b',
    envVars: { API_KEY: 'GROQ_API_KEY', BASE_URL: 'GROQ_BASE_URL' },
    needsProxy: true,
    proxyPort: PROXY_PORT,
    proxyUrl: PROXY_URL,
    claudeContextWindow: 131072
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
    models: [
      'openai/gpt-4o',
      'openai/gpt-4o-mini',
      'meta-llama/llama-3.3-70b-instruct',
      'meta-llama/llama-3.3-70b-instruct:free',
      'deepseek/deepseek-r1:free',
      'qwen/qwen-2.5-coder-32b-instruct:free',
      'google/gemma-3-27b-it:free',
      'mistralai/mistral-small-3.1-24b-instruct:free'
    ],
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
const danavamBrowserMcpPath = path.join(globalConfigDir, 'browser-mcp.json');
const stripManagedProfileBlocks = claudeLauncher.stripManagedProfileBlocks;

function printBanner() {
  console.log(chalk.cyan.bold('\n╔═════════════════════════════════════════════════════════╗'));
  const title = 'Danavam v' + pkg.version;
  const pad = 57 - title.length;
  console.log(chalk.cyan.bold('║' + ' '.repeat(Math.floor(pad / 2)) + title + ' '.repeat(Math.ceil(pad / 2)) + '║'));
  console.log(chalk.cyan.bold('║            One Danavam. Infinite Execution.             ║'));
  console.log(chalk.cyan.bold('║     Any AI provider · browser & system control · CLI    ║'));
  console.log(chalk.cyan.bold('╚═════════════════════════════════════════════════════════╝\n'));
}

function validateKey(prefix, key) {
  if (!prefix) return true;
  return key.startsWith(prefix) && key.length > 10;
}

/**
 * Open a URL in the user's normal browser. Used by the key setup so the user
 * lands on the provider's key page without copying a link by hand.
 */
function openUrl(url) {
  const opener = process.platform === 'win32'
    ? ['rundll32', ['url.dll,FileProtocolHandler', url]]
    : process.platform === 'darwin'
      ? ['open', [url]]
      : ['xdg-open', [url]];
  try {
    const child = spawn(opener[0], opener[1], { detached: true, stdio: 'ignore', windowsHide: true });
    // A missing opener (a Linux box without xdg-open) arrives as an async
    // 'error' event, which an EventEmitter with no listener throws — it would
    // end the CLI instead of just not opening a page.
    child.on('error', () => {});
    child.unref();
    return true;
  } catch {
    return false;
  }
}

/** Read the clipboard as text. Returns '' when no clipboard tool works. */
function readClipboard() {
  const commands = process.platform === 'win32'
    ? [
        ['powershell', ['-NoProfile', '-NonInteractive', '-Command', 'Get-Clipboard -Raw']],
        ['pwsh', ['-NoProfile', '-NonInteractive', '-Command', 'Get-Clipboard -Raw']]
      ]
    : process.platform === 'darwin'
      ? [['pbpaste', []]]
      : [
          ['wl-paste', ['-n']],
          ['xclip', ['-selection', 'clipboard', '-o']],
          ['xsel', ['--clipboard', '--output']]
        ];
  for (const [command, args] of commands) {
    try {
      const text = execFileSync(command, args, {
        encoding: 'utf8',
        timeout: 3000,
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'ignore']
      }).trim();
      if (text) return text;
    } catch { /* try the next clipboard tool */ }
  }
  return '';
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

/**
 * Write the MCP config that gives terminal `claude danavam` the same browser
 * tools as the Chat tab. The file has no secrets: only the local server path
 * and the Danavam home.
 */
function ensureDanavamBrowserMcpConfig() {
  const env = { DANAVAM_HOME: globalConfigDir };
  for (const key of ['DANAVAM_CONFIG_PATH', 'DANAVAM_CDP_URL', 'DANAVAM_SSRF_GUARD', 'DANAVAM_ALLOW_LOCALHOST']) {
    if (typeof process.env[key] === 'string' && process.env[key]) env[key] = process.env[key];
  }
  const config = {
    mcpServers: {
      [browserTools.MCP_SERVER_NAME]: {
        command: process.execPath,
        args: [path.join(__dirname, '..', 'lib', 'browser-mcp.js')],
        env
      }
    }
  };
  try {
    if (!fs.existsSync(globalConfigDir)) fs.mkdirSync(globalConfigDir, { recursive: true });
    fs.writeFileSync(danavamBrowserMcpPath, JSON.stringify(config, null, 2), { mode: 0o600 });
    if (process.platform !== 'win32') {
      try { fs.chmodSync(danavamBrowserMcpPath, 0o600); } catch {}
    }
    return danavamBrowserMcpPath;
  } catch {
    return null;
  }
}

// Older Danavam releases wrote the proxy env into ~/.claude/settings.json,
// and some installs persisted it in the Windows user environment. Both point
// normal `claude` at the proxy, so the same strict check is used everywhere.
function isDanavamProxyUrl(value) {
  return claudeEnv.isDanavamProxyUrl(value, [PROXY_PORT]);
}

// Remove only the values Danavam owns so normal `claude` is restored.
// `clearForeignModel` is for `danavam claude off`: a non-Claude model left in
// the normal settings file (for example an NVIDIA id) makes normal Claude fail
// with `not_found_error`, so the explicit restore also removes it.
function stripDanavamEnvFromClaudeSettings({ clearForeignModel = false } = {}) {
  const settings = readToolSettings('claude');
  let changed = false;

  if (clearForeignModel && typeof settings.model === 'string' && !isClaudeModel(settings.model)) {
    delete settings.model;
    changed = true;
  }

  const env = settings.env;
  if (env) {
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

    if (Object.keys(env).length === 0) delete settings.env;
  }

  if (changed) writeToolSettings('claude', settings);
  return changed;
}

function getDanavamEnvInCurrentShell() {
  const owned = claudeEnv.danavamOwnedEnv(process.env, {
    token: readExistingProxyToken(),
    ports: [PROXY_PORT]
  });
  return owned.map(item => item.key + '=' + (/TOKEN|KEY/i.test(item.key) ? '***' : process.env[item.key]));
}

/**
 * Remove Danavam variables that were persisted for new terminals. This is what
 * made plain `claude` call the proxy after `danavam claude off`: the settings
 * file was clean, but the Windows user environment still exported the proxy
 * URL, token and model to every process.
 *
 * Tests set NODE_TEST_CONTEXT, so they never touch the real machine.
 */
function cleanupPersistedDanavamEnv({ quiet = false } = {}) {
  if (process.env.NODE_TEST_CONTEXT === '1' || process.env.DANAVAM_SKIP_ENV_CLEANUP === '1') {
    return { skipped: true, supported: false, removed: [], machineRemaining: [], error: null };
  }
  return clearPersistedDanavamEnv({ quiet });
}

// Display-only variant used by `claude status` and `doctor`. Tests and
// scripted runs must not read the real Windows environment.
function readPersistedDanavamEnvSafe() {
  if (process.env.NODE_TEST_CONTEXT === '1' || process.env.DANAVAM_SKIP_ENV_CLEANUP === '1') {
    return { supported: false, user: [], machine: [], errors: [] };
  }
  return claudeEnv.readPersistentDanavamEnv({
    platform: process.platform,
    token: readExistingProxyToken(),
    ports: [PROXY_PORT]
  });
}

function clearPersistedDanavamEnv({ quiet = false } = {}) {
  const result = claudeEnv.clearPersistentDanavamEnv({
    platform: process.platform,
    token: readExistingProxyToken(),
    ports: [PROXY_PORT]
  });
  if (!quiet && result.supported) {
    if (result.removed.length > 0) {
      console.log(chalk.green('✅  Removed stale Danavam variables from the Windows user environment:'));
      console.log(chalk.gray('    ' + result.removed.map(item => item.key).join(', ')));
      console.log(chalk.gray('    New terminals will run normal `claude` with your Anthropic login.'));
    }
    if (result.machineRemaining.length > 0) {
      console.log(chalk.red('⚠️  Machine-level Danavam variables are still set: ' +
        result.machineRemaining.map(item => item.key).join(', ')));
      console.log(chalk.gray('    Remove them as administrator. Until then, normal `claude` stays redirected.'));
    }
    if (result.error) {
      console.log(chalk.yellow('⚠️  Could not clean the Windows user environment: ' + result.error));
      console.log(chalk.gray('    Run `danavam claude off` again from a normal PowerShell window.'));
    }
  }
  return result;
}

function showNormalClaudeInstructions() {
  console.log(chalk.cyan('\nNext steps:'));
  console.log(chalk.gray('  1. Open a new terminal (or run ') + chalk.bold(reloadShellCommand(claudeLauncherState().present[0])) + chalk.gray(').'));
  console.log(chalk.gray('  2. Run ') + chalk.bold('claude') + chalk.gray(' — that is normal Claude Code.'));
  console.log(chalk.gray('  3. If Claude says your OAuth session expired, run ') + chalk.bold('claude auth login') + chalk.gray(' once.'));
  console.log(chalk.gray('  4. To use Danavam again later, run ') + chalk.bold('claude danavam') + chalk.gray(' (or ') + chalk.bold('danavam launch claude') + chalk.gray(').\n'));
}

function restoreNormalClaude() {
  printBanner();
  console.log(chalk.cyan('🔄  Restoring normal Claude Code...\n'));

  const settingsChanged = stripDanavamEnvFromClaudeSettings({ clearForeignModel: true });
  const envCleanup = cleanupPersistedDanavamEnv({ quiet: true });

  if (settingsChanged) {
    console.log(chalk.green('✅  Removed Danavam settings from ~/.claude/settings.json'));
    console.log(chalk.gray('    Normal `claude` will use your own Anthropic login and settings.'));
    const danavamCommand = 'claude danavam';
    console.log(chalk.gray('    Danavam mode is still configured: ') + chalk.cyan(danavamCommand));
  }

  if (envCleanup.removed.length > 0) {
    console.log(chalk.green('✅  Removed stale Danavam variables from the Windows user environment:'));
    console.log(chalk.gray('    ' + envCleanup.removed.map(item => item.key).join(', ')));
    console.log(chalk.gray('    They were the reason plain `claude` still reached the proxy.'));
  }

  if (envCleanup.machineRemaining.length > 0) {
    console.log(chalk.red('⚠️  Machine-level Danavam variables are still set: ' +
      envCleanup.machineRemaining.map(item => item.key).join(', ')));
    console.log(chalk.gray('    Remove them as administrator. Until then, normal `claude` stays redirected.'));
  }

  if (envCleanup.error) {
    console.log(chalk.yellow('⚠️  Could not clean the Windows user environment: ' + envCleanup.error));
  }

  if (!settingsChanged && envCleanup.removed.length === 0) {
    console.log(chalk.green('✅  Normal Claude is already active.'));
    console.log(chalk.gray('    ~/.claude/settings.json and the Windows user environment have no Danavam proxy variables.'));
  }

  // Refresh the `claude` wrapper so its normal branch also ignores stale
  // variables in the current terminal.
  if (process.env.DANAVAM_SKIP_LAUNCHER !== '1') ensureClaudeDanavamLauncher();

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

// Is the Claude Code program on PATH? A cheap PATH lookup, not `claude
// --version`, which can take seconds.
function claudeCodeInstalled() {
  try {
    const raw = execSync(process.platform === 'win32' ? 'where claude' : 'command -v claude', {
      encoding: 'utf8',
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'ignore']
    });
    return Boolean(String(raw).trim());
  } catch {
    return false;
  }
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

// The shell start-up files that should hold the `claude danavam` wrapper on
// macOS and Linux. The file for the user's own shell is always included (it is
// created when missing), plus any other common one that already exists, so the
// wrapper is there whichever of them the terminal loads.
// Where to get Claude Code, per platform. Printed whenever Danavam needs it
// and cannot find it.
const CLAUDE_CODE_INSTALL = Object.freeze({
  npm: 'npm install -g @anthropic-ai/claude-code',
  darwin: 'curl -fsSL https://claude.ai/install.sh | bash',
  linux: 'curl -fsSL https://claude.ai/install.sh | bash',
  win32: 'irm https://claude.ai/install.ps1 | iex'
});

function claudeCodeInstallHint(platform = process.platform) {
  const native = CLAUDE_CODE_INSTALL[platform];
  return native ? CLAUDE_CODE_INSTALL.npm + '   (or: ' + native + ')' : CLAUDE_CODE_INSTALL.npm;
}

// Is the `claude danavam` wrapper actually present in the files the user's
// shell reads? Installing Claude Code *after* `danavam setup` used to leave
// Danavam mode configured but unreachable, with nothing saying so.
function claudeLauncherState() {
  const files = process.platform === 'win32'
    ? [getPowerShellProfilePath()].filter(Boolean)
    : posixShellProfiles();
  const present = [];
  const missing = [];
  for (const file of files) {
    let content = '';
    try {
      if (fs.existsSync(file)) content = fs.readFileSync(file, 'utf8');
    } catch { /* unreadable counts as missing */ }
    if (content.includes(claudeLauncher.PROFILE_START)) present.push(file);
    else missing.push(file);
  }
  const shim = process.platform === 'win32'
    ? path.join(process.env.APPDATA || path.join(homeDir, 'AppData', 'Roaming'), 'npm', 'claude-danavam.cmd')
    : null;
  let shimPresent = false;
  try { shimPresent = Boolean(shim && fs.existsSync(shim)); } catch {}
  // The wrapper is a zsh/bash function. Another shell (fish, nushell, csh)
  // never loads it, so saying "ready" there would be a lie.
  const shell = String(process.env.SHELL || '');
  const shellSupported = claudeLauncher.shellLoadsWrapper(shell, process.platform);
  return {
    files,
    present,
    missing,
    shell,
    shellSupported,
    installed: (present.length > 0 || shimPresent) && shellSupported
  };
}

// The command that loads a start-up file into the terminal the user is in.
function reloadShellCommand(profilePath) {
  if (process.platform === 'win32') return '. $PROFILE.CurrentUserAllHosts';
  if (!profilePath) return 'source ~/.zshrc';
  // Show it as ~/.zshrc, whatever separators the path arrived with.
  let shown = profilePath;
  try {
    const inside = path.relative(homeDir, profilePath);
    if (inside && !inside.startsWith('..') && !path.isAbsolute(inside)) {
      shown = '~/' + inside.split(path.sep).join('/');
    }
  } catch { /* show the path as it is */ }
  return 'source ' + shown;
}

function posixShellProfiles() {
  if (process.platform === 'win32') return [];
  return claudeLauncher.posixProfileCandidates({
    home: homeDir,
    shell: process.env.SHELL || '',
    platform: process.platform,
    fileExists: (file) => fs.existsSync(file),
    join: path.join
  });
}

// Write a managed block into one start-up file, replacing an older Danavam
// block. Returns 'written', 'foreign' (the user has their own claude wrapper)
// or 'failed'. Never touches anything outside the markers.
function applyManagedBlock(profilePath, block, foreignPattern) {
  let current = '';
  try {
    if (fs.existsSync(profilePath)) current = fs.readFileSync(profilePath, 'utf8');
  } catch {
    return 'failed';
  }

  const next = claudeLauncher.insertManagedBlock(current, block, foreignPattern);
  if (next.status === 'foreign') return 'foreign';

  try {
    fs.mkdirSync(path.dirname(profilePath), { recursive: true });
    fs.writeFileSync(profilePath, next.content, 'utf8');
  } catch {
    return 'failed';
  }
  return 'written';
}

// macOS and Linux: the same `claude danavam` command as Windows, as a shell
// function in the user's start-up files.
function ensurePosixClaudeDanavamLauncher(mcpConfig) {
  const block = claudeLauncher.buildPosixLauncherBlock({
    browserPrompt: browserTools.CHAT_BROWSER_PROMPT,
    port: PROXY_PORT
  });
  const foreign = claudeLauncher.FOREIGN_POSIX_CLAUDE;

  const profilePaths = [];
  let sawForeign = false;
  for (const profilePath of posixShellProfiles()) {
    const result = applyManagedBlock(profilePath, block, foreign);
    if (result === 'written') profilePaths.push(profilePath);
    else if (result === 'foreign') sawForeign = true;
  }
  if (profilePaths.length === 0) {
    return { installed: false, reason: sawForeign ? 'existing-claude-wrapper' : 'no-profile', mcpConfig };
  }
  return { installed: true, profilePath: profilePaths[0], profilePaths, mcpConfig };
}

function ensureClaudeDanavamLauncher() {
  const mcpConfig = ensureDanavamBrowserMcpConfig();
  if (process.platform !== 'win32') {
    return ensurePosixClaudeDanavamLauncher(mcpConfig);
  }

  const profilePath = getPowerShellProfilePath();
  if (!profilePath) return { installed: false, reason: 'no-profile', mcpConfig };

  const block = claudeLauncher.buildLauncherBlock({
    browserPrompt: browserTools.CHAT_BROWSER_PROMPT
  });

  // Same writer as macOS and Linux, so both platforms behave identically.
  const applied = applyManagedBlock(profilePath, block, claudeLauncher.FOREIGN_POWERSHELL_CLAUDE);
  if (applied === 'foreign') return { installed: false, reason: 'existing-claude-wrapper', profilePath, mcpConfig };
  if (applied === 'failed') return { installed: false, reason: 'no-profile', profilePath, mcpConfig };

  // A cmd-friendly fallback for shells that do not load the PowerShell profile.
  const npmBin = path.join(homeDir, 'AppData', 'Roaming', 'npm');
  if (fs.existsSync(npmBin)) {
    const claudeExe = getClaudeExecutable() || 'claude';
    const cmdPath = path.join(npmBin, 'claude-danavam.cmd');
    const command = claudeExe === 'claude' ? 'claude' : `"${claudeExe}"`;
    // Bake the explicit choice into the shim too. `--permission-mode` wins
    // over any project or managed settings file.
    const chosenMode = claudePermissionMode(readDanavamClaudeMode());
    const modeArg = chosenMode ? ' --permission-mode ' + chosenMode : '';
    const browserMode = chosenMode || 'default';
    const mcpArg = mcpConfig
      ? ` --mcp-config "%USERPROFILE%\\.danavam\\browser-mcp.json" --append-system-prompt "${browserTools.CHAT_BROWSER_PROMPT}"`
      : '';
    const lines = [
      '@echo off',
      `set "DANAVAM_BROWSER_PERMISSION_MODE=${browserMode}"`,
      'set "DANAVAM_BROWSER_WORKING_DIR=%CD%"',
      'REM Ensure the local proxy is running',
      'curl -s -m 3 http://127.0.0.1:8083/health >nul 2>nul',
      'if errorlevel 1 (',
      '    echo Starting Danavam proxy...',
      '    danavam proxy start >nul 2>nul',
      '    timeout /t 2 /nobreak >nul',
      ')',
      `${command} --settings "%USERPROFILE%\\.danavam\\claude-settings.json"${modeArg}${mcpArg} %*`,
      ''
    ];
    fs.writeFileSync(cmdPath, lines.join('\r\n'));
  }

  return { installed: true, profilePath, mcpConfig };
}

// Strip every Danavam-managed block from one start-up file.
function removeManagedBlock(profilePath) {
  try {
    if (!profilePath || !fs.existsSync(profilePath)) return false;
    const content = fs.readFileSync(profilePath, 'utf8');
    const stripped = stripManagedProfileBlocks(content);
    if (stripped.removed === 0) return false;
    const next = stripped.content.replace(/\n{3,}/g, '\n\n').trim();
    fs.writeFileSync(profilePath, next ? next + '\n' : '', 'utf8');
    return true;
  } catch {
    return false; // best-effort
  }
}

// Remove the `claude danavam` wrapper: the PowerShell function and cmd shim on
// Windows, the shell function in every start-up file on macOS and Linux.
function removeClaudeDanavamLauncher() {
  if (process.platform !== 'win32') {
    let removedAny = false;
    for (const profilePath of posixShellProfiles()) {
      if (removeManagedBlock(profilePath)) removedAny = true;
    }
    return removedAny;
  }
  let removed = removeManagedBlock(getPowerShellProfilePath());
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
 *   4. the provider's key page + the clipboard (interactive terminals only)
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

  if (prompt && process.stdin.isTTY) return await promptForKey(provider);
  return null;
}

/**
 * One-click key setup. Opens the provider's key page, then watches the
 * clipboard so the key is saved as soon as the user copies it. If the
 * clipboard never has a valid key, the masked paste prompt is the fallback.
 */
async function promptForKey(provider) {
  console.log(chalk.gray('  Get a key at: ') + chalk.cyan(provider.keyUrl));
  const { open } = await inquirer.prompt([{
    type: 'confirm',
    name: 'open',
    message: 'Open the key page in your browser now?',
    default: true
  }]);

  if (open) {
    const opened = openUrl(provider.keyUrl);
    console.log(opened
      ? chalk.gray('  Opened in your browser. Sign in, create a key and press Copy.')
      : chalk.gray('  Open the link above, create a key and press Copy.'));
    const clipboardKey = await waitForClipboardKey(provider);
    if (clipboardKey) return clipboardKey;
  }

  for (let attempt = 0; attempt < 4; attempt++) {
    const clip = readClipboard();
    const clipOk = clip && validateKey(provider.keyPrefix, clip);
    if (clipOk) {
      console.log(chalk.gray('  Found a ' + provider.name + ' key in your clipboard (' + maskKey(clip) + ').'));
      const { use } = await inquirer.prompt([{
        type: 'confirm',
        name: 'use',
        message: 'Use this key?',
        default: true
      }]);
      if (use) return clip;
    }
    const { apiKey } = await inquirer.prompt([{
      type: 'password',
      name: 'apiKey',
      message: clipOk
        ? 'Paste another key, or press Enter to use the clipboard:'
        : 'Press Enter to read your clipboard, or paste the key:',
      mask: '*'
    }]);
    const key = String(apiKey || '').trim() || readClipboard();
    if (validateKey(provider.keyPrefix, key)) return key;
    if (!key) {
      console.log(chalk.yellow('  No key in the clipboard yet. Copy it in the browser, then press Enter.'));
    } else {
      console.log(chalk.yellow('  That does not look like a ' + provider.name + ' key. It should start with ' + provider.keyPrefix + '.'));
    }
  }
  throw new DanavamError('No valid key was entered. Get one at ' + provider.keyUrl + ' and run `danavam setup` again.');
}

/** Watch the clipboard after the key page opens. Resolves with a valid key or null. */
async function waitForClipboardKey(provider, timeoutMs = 60000) {
  const spinner = process.stdout.isTTY
    ? ora({ text: 'Waiting for the key in your clipboard (copy it in the browser)…', discardStdin: false }).start()
    : null;
  const started = Date.now();
  try {
    while (Date.now() - started < timeoutMs) {
      const clip = readClipboard();
      if (clip && validateKey(provider.keyPrefix, clip)) {
        if (spinner) spinner.succeed('Found the key in your clipboard: ' + maskKey(clip));
        return clip;
      }
      await new Promise(resolve => setTimeout(resolve, 1500));
    }
    if (spinner) spinner.info('No key in the clipboard yet.');
    return null;
  } finally {
    if (spinner) spinner.stop();
  }
}

// ─── Local proxy control ─────────────────────────────────────────────

const proxyTokenPath = path.join(globalConfigDir, 'proxy-token');

// Read-only variant: cleanup must never create a token as a side effect.
function readExistingProxyToken() {
  try {
    return fs.readFileSync(proxyTokenPath, 'utf8').replace(/^\uFEFF/, '').trim() || null;
  } catch {
    return null;
  }
}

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
    // The proxy may have been started before this process (or after a failed
    // start overwrote the pid file). Refresh it so `doctor` does not report a
    // false stale lock.
    if (existing.pid && isPidAlive(existing.pid)) saveProxyPid(existing.pid);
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

  // A busy machine (tests in parallel, antivirus scans) can take a while to
  // start Node; DANAVAM_PROXY_START_TIMEOUT_MS overrides the 60 s default.
  const startTimeout = Number(process.env.DANAVAM_PROXY_START_TIMEOUT_MS) > 0 ? Number(process.env.DANAVAM_PROXY_START_TIMEOUT_MS) : 60000;
  const deadline = Date.now() + startTimeout;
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
const DANAVAM_MODE_ALLOW = [
  'mcp__danavam-browser__*',
  'mcp__browse__*',
  'mcp__browse__execute',
  'mcp__browse__status',
  'mcp__browse__tabs'
];

/**
 * Write the permission mode Danavam wants in its own Claude settings file.
 * `autoApprove` is tri-state:
 *   true  — no permission prompts (auto on Anthropic, bypass on other providers)
 *   false — ask for permission
 *   unset — Anthropic uses Claude's own default (auto on new versions);
 *           other providers use acceptEdits because their models cannot run
 *           Claude's auto-mode classifier.
 */
function claudePermissionMode(mode) {
  if (!mode) return null;
  if (mode.autoApprove === true) return mode.provider === 'anthropic' ? 'auto' : 'bypassPermissions';
  if (mode.autoApprove === false) return 'default';
  return null;
}

function applyClaudeApprovalSettings(settings, providerId, autoApprove) {
  const permissions = { ...(settings.permissions || {}) };
  const allow = new Set(Array.isArray(permissions.allow) ? permissions.allow : []);
  for (const rule of DANAVAM_MODE_ALLOW) allow.add(rule);

  if (autoApprove === true) {
    // Claude's auto mode needs an Anthropic model to run the classifier.
    // Non-Claude providers go through the local proxy, so use bypass instead.
    // Do not add tool names to `allow`: that would skip Claude's classifier
    // for those tools, including Bash and Write.
    permissions.defaultMode = providerId === 'anthropic' ? 'auto' : 'bypassPermissions';
  } else if (autoApprove === false) {
    permissions.defaultMode = 'default';
  } else if (providerId === 'anthropic') {
    delete permissions.defaultMode;
  } else {
    permissions.defaultMode = 'acceptEdits';
  }

  permissions.allow = [...allow];
  settings.permissions = permissions;
  if (providerId === 'anthropic') {
    delete settings.disableAutoMode;
    // Older Danavam releases left this proxy-only opt-out behind. Clear it
    // so Claude's own auto mode is not skipped.
    if (settings.env) delete settings.env.CLAUDE_CODE_AUTO_MODE_SERVER;
  } else {
    settings.disableAutoMode = 'disable';
  }
  return settings;
}

async function setClaudeAutoApprove(action = 'on') {
  if (!fs.existsSync(danavamClaudeSettingsPath)) {
    throw new DanavamError('Danavam mode is not configured yet. Run: danavam claude <provider>');
  }
  const mode = readDanavamClaudeMode();
  if (!mode || !mode.provider) {
    throw new DanavamError('Danavam mode is not configured yet. Run: danavam claude <provider>');
  }

  const normalized = String(action || 'on').toLowerCase();
  if (['status', 'show', '?', 'help'].includes(normalized)) {
    const settings = readDanavamClaudeSettings();
    const state = mode.autoApprove === true ? 'on' : mode.autoApprove === false ? 'off' : 'default';
    const effective = settings.permissions?.defaultMode || '(Claude default)';
    console.log('Danavam mode auto-approve: ' + chalk.bold(state));
    console.log(chalk.gray('  provider:       ') + mode.provider);
    console.log(chalk.gray('  permission mode: ') + effective);
    console.log(chalk.gray('  change it:      ') + 'danavam claude auto on|off');
    return;
  }

  const on = ['on', 'enable', 'enabled', 'yes', 'true', '1'].includes(normalized);
  const off = ['off', 'disable', 'disabled', 'no', 'false', '0'].includes(normalized);
  if (!on && !off) throw new DanavamError('Use: danavam claude auto [on|off|status]');

  const settings = readDanavamClaudeSettings();
  applyClaudeApprovalSettings(settings, mode.provider, on);
  writeDanavamClaudeSettings(settings);
  writeDanavamClaudeMode({ ...mode, autoApprove: on, updatedAt: new Date().toISOString() });
  ensureDanavamBrowserMcpConfig();
  if (process.env.DANAVAM_SKIP_LAUNCHER !== '1') ensureClaudeDanavamLauncher();

  if (on) {
    console.log(chalk.green('✅  Automatic approvals are on for Danavam mode.'));
    if (mode.provider === 'anthropic') {
      console.log(chalk.gray("    Claude's own auto mode (classifier) starts in a new session."));
    } else {
      console.log(chalk.yellow('    Non-Claude models use bypassPermissions: Claude will not ask before tools.'));
      console.log(chalk.gray('    Use it only in a project you trust. Turn it off with: danavam claude auto off'));
    }
  } else {
    console.log(chalk.green('✅  Automatic approvals are off. Claude will ask again.'));
  }
  console.log(chalk.gray('\n    Start a new `claude danavam` session for this change to take effect.'));
  if (process.platform === 'win32') {
    console.log(chalk.gray('    In PowerShell, open a new terminal once so the `claude danavam` wrapper reloads.'));
  }
}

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
    const previousMode = readDanavamClaudeMode();
    const autoApprove = previousMode && typeof previousMode.autoApprove === 'boolean' ? previousMode.autoApprove : undefined;
    const danavamSettings = readDanavamClaudeSettings();
    danavamSettings.env = danavamSettings.env || {};
    for (const key of DANAVAM_PROXY_ENV_KEYS) delete danavamSettings.env[key];

    if (providerId === 'anthropic') {
      danavamSettings.env.ANTHROPIC_API_KEY = apiKey;
      if (model) danavamSettings.env.ANTHROPIC_MODEL = model;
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
      if (provider.claudeContextWindow) {
        danavamSettings.env.CLAUDE_CODE_MAX_CONTEXT_TOKENS = String(provider.claudeContextWindow);
      }
    }

    // Preserve an explicit on/off choice. With no choice, Anthropic keeps
    // Claude's own default (auto on new versions) and other providers use
    // acceptEdits. This also clears an old acceptEdits left by an earlier
    // Danavam version when the user switches back to Anthropic.
    applyClaudeApprovalSettings(danavamSettings, providerId, autoApprove);

    writeDanavamClaudeSettings(danavamSettings);
    const nextMode = {
      provider: providerId,
      model: danavamSettings.env.ANTHROPIC_MODEL || null,
      updatedAt: new Date().toISOString()
    };
    if (autoApprove !== undefined) nextMode.autoApprove = autoApprove;
    writeDanavamClaudeMode(nextMode);

    if (PROXY_PROVIDERS.includes(providerId)) {
      spinner.text = 'Starting local proxy...';
      const proxyResult = await startProxy(PROXY_PORT, providerId, { restart: true });
      if (!proxyResult.success) {
        spinner.fail('Failed to start proxy');
        throw new DanavamError(proxyResult.message);
      }
    }

    stripDanavamEnvFromClaudeSettings();
    // Also remove leftovers that a previous release or a shell profile wrote
    // into the Windows user environment. Those override the settings file and
    // silently send plain `claude` to the proxy.
    const envCleanup = cleanupPersistedDanavamEnv({ quiet: true });
    ensureDanavamBrowserMcpConfig();
    const launcher = process.env.DANAVAM_SKIP_LAUNCHER === '1'
      ? { installed: false, reason: 'skipped' }
      : ensureClaudeDanavamLauncher();

    spinner.succeed(tool.name + ' Danavam mode configured with ' + provider.name +
      (danavamSettings.env.ANTHROPIC_MODEL ? ' (' + danavamSettings.env.ANTHROPIC_MODEL + ')' : ''));
    if (!quiet) {
      console.log(chalk.cyan('    claude        ') + chalk.gray('→ normal Claude Code (untouched)'));
      console.log(chalk.cyan('    claude danavam  ') + chalk.gray('→ Claude Code through Danavam'));
      console.log(chalk.cyan('    browser tools   ') + chalk.gray('→ automatic in the Chat tab and `claude danavam`'));
      console.log(chalk.gray('    Back to normal any time: ') + chalk.bold('danavam claude off'));
      console.log(chalk.gray('    Stop permission prompts: ') + chalk.bold('danavam claude auto'));
      if (envCleanup.removed.length > 0) {
        console.log(chalk.yellow('    Cleaned stale Windows user variables: ') +
          chalk.gray(envCleanup.removed.map(item => item.key).join(', ')));
        console.log(chalk.gray('    Open a new terminal for normal `claude`.'));
      }
      const ambient = claudeEnv.danavamOwnedEnv(process.env, {
        token: readExistingProxyToken(),
        ports: [PROXY_PORT]
      });
      if (ambient.length > 0) {
        console.log(chalk.yellow('    This terminal still exports: ') +
          chalk.gray(ambient.map(item => item.key).join(', ')));
        console.log(chalk.gray('    Open a new terminal for normal `claude`; `claude danavam` is unaffected.'));
      }
      if (launcher.installed) {
        console.log(chalk.yellow('    Open a new terminal (or run ') + chalk.bold(reloadShellCommand(launcher.profilePath)) + chalk.yellow(') before using `claude danavam`.'));
        if (launcher.profilePaths && launcher.profilePaths.length > 1) {
          console.log(chalk.gray('    Wrapper written to: ') + chalk.gray(launcher.profilePaths.join(', ')));
        }
      } else if (launcher.reason === 'existing-claude-wrapper') {
        console.log(chalk.yellow('    You already have your own `claude` wrapper, so Danavam left it alone.'));
        console.log(chalk.gray('    Start Danavam mode with: ') + chalk.bold('danavam launch claude'));
      } else if (launcher.reason === 'no-profile') {
        console.log(chalk.gray('    No shell start-up file could be written. Start Danavam mode with: ') + chalk.bold('danavam launch claude'));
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
  } else if (choice.provider === 'groq') {
    env.GROQ_API_KEY = key;
    args.push('--model', choice.model.startsWith('groq/') ? choice.model : 'groq/' + choice.model);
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
  let childEnv = { ...process.env };

  if (useDanavamMode) {
    // The Danavam settings file is authoritative. A variable exported by the
    // shell (for example ANTHROPIC_MODEL=claude-opus-5) must not override the
    // provider/model the user chose for Danavam mode.
    for (const key of claudeEnv.CLAUDE_ENV_KEYS) delete childEnv[key];
    const settings = readDanavamClaudeSettings();
    const mode = readDanavamClaudeMode();
    // A flag wins over every settings file, including a project's. This makes
    // an explicit `danavam claude auto` choice reliable.
    const permissionMode = claudePermissionMode(mode);
    if (permissionMode) args.push('--permission-mode', permissionMode);
    // The same browser bridge the Chat tab uses. It is optional: without the
    // config file, Claude Code still starts with its own tools.
    const mcpConfig = ensureDanavamBrowserMcpConfig();
    if (mcpConfig) {
      args.push('--mcp-config', mcpConfig, '--append-system-prompt', browserTools.CHAT_BROWSER_PROMPT);
      childEnv.DANAVAM_BROWSER_PERMISSION_MODE = permissionMode || 'default';
      childEnv.DANAVAM_BROWSER_WORKING_DIR = process.cwd();
    }
    if (isDanavamProxyUrl(settings.env?.ANTHROPIC_BASE_URL)) {
      const result = await startProxy(PROXY_PORT, mode?.provider || currentProxyProvider());
      if (!result.success) throw new DanavamError(result.message);
    }
  } else if (toolId === 'claude') {
    // Plain `danavam launch claude` is normal Claude. Ignore leftover Danavam
    // variables in this terminal, even before the user opens a new one.
    const stripped = claudeEnv.stripDanavamEnv(childEnv, {
      token: readExistingProxyToken(),
      ports: [PROXY_PORT]
    });
    if (stripped.removed.length > 0) {
      childEnv = stripped.env;
      console.log(chalk.yellow('⚠️  Ignoring stale Danavam variables for normal Claude: ' +
        stripped.removed.map(item => item.key).join(', ')));
      console.log(chalk.gray('    Run `danavam claude off` to remove them permanently.'));
    }
  }

  // Run the real executable directly when we can find it; fall back to the
  // shell only to resolve .cmd shims (arguments are quoted).
  const exe = toolId === 'claude' && process.platform === 'win32' ? getClaudeExecutable() : null;
  const child = exe && /\.exe$/i.test(exe)
    ? spawn(exe, args, { stdio: 'inherit', env: childEnv })
    : spawn(shellCommandLine(tool.cliCommand, args), { stdio: 'inherit', shell: true, env: childEnv });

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

// Short, pickable wording for a MODEL_NOTES kind. The full note and its fix
// come from lib/free-models.js; these are what fits beside a model id.
const MODEL_NOTE_HINTS = {
  account: '(not on every account - run `danavam models --check`)',
  slow: '(answers very slowly on the free tier)',
  retired: '(retired by the provider)'
};

async function chooseModel(providerId, currentModel) {
  const provider = PROVIDERS[providerId];
  const OTHER = '__other__';
  // A model with a known catch stays on the list - it is free on the
  // provider's portal and may work for this account - but the user is told
  // before they pick it, not after their first broken answer.
  const choices = provider.models.map(m => {
    const marks = [];
    if (m === provider.defaultModel) marks.push(chalk.gray('(recommended)'));
    const note = freeModels.modelNote(providerId, m);
    if (note) marks.push(chalk.yellow(MODEL_NOTE_HINTS[note.kind] || '(see `danavam models --check`)'));
    return { name: m + (marks.length ? '  ' + marks.join(' ') : ''), value: m };
  });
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

  const shellOverrides = getDanavamEnvInCurrentShell();
  if (shellOverrides.length > 0) {
    console.log(chalk.yellow('\n⚠️  This terminal redirects plain `claude` to Danavam:'));
    for (const line of shellOverrides) console.log(chalk.yellow('    ' + line));
    console.log(chalk.gray('    Open a new terminal, or run ') + chalk.bold('danavam claude off') + chalk.gray('.'));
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
  const dryRun = options.dryRun === true;
  if (!dryRun) printBanner();
  const interactive = process.stdin.isTTY && !options.yes && !dryRun;
  const step = (n, total, text) => console.log(chalk.cyan.bold(`\n[${n}/${total}] `) + chalk.bold(text) + (dryRun ? chalk.gray(' (dry-run)') : ''));
  const TOTAL = 6;

  // 1. System check
  step(1, TOTAL, 'Checking your system');
  const [major, minor] = process.versions.node.split('.').map(Number);
  if (major < 22 || (major === 22 && minor < 13)) {
    throw new DanavamError('Node.js 22.13 or newer is required (you have ' + process.version + '). Download it from https://nodejs.org');
  }
  console.log((dryRun ? chalk.blue('  → ') : chalk.green('  ✔ ')) + 'Node.js ' + process.version + ' on ' + os.type() + ' ' + os.arch());
  const claudeInstalled = Boolean(getClaudeExecutable());
  console.log((claudeInstalled ? (dryRun ? chalk.blue('  → ') : chalk.green('  ✔ ')) : chalk.gray('  • ')) + 'Claude Code ' + (claudeInstalled ? 'found' : 'not found (optional: npm install -g @anthropic-ai/claude-code)'));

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
        name: PROVIDERS[id].name + (id === 'nvidia' ? chalk.gray('  — free key at build.nvidia.com (recommended)') : id === 'groq' ? chalk.gray('  — free key at console.groq.com') : '') +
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
    throw new DanavamError('No API key. Get one at ' + provider.keyUrl + ' and run `danavam setup` again.\n   (or set the DANAVAM_API_KEY environment variable)');
  }
  if (provider.keyPrefix && !validateKey(provider.keyPrefix, apiKey)) {
    throw new DanavamError('That does not look like a ' + provider.name + ' key (it should start with "' + provider.keyPrefix + '").');
  }
  console.log((dryRun ? chalk.blue('  → ') : chalk.green('  ✔ ')) + provider.name + (provider.keyPrefix ? ' key ' + maskKey(apiKey) : ''));

  let model = options.model;
  if (!model && interactive) model = await chooseModel(providerId, readDanavamClaudeMode()?.provider === providerId ? readDanavamClaudeMode()?.model : null);
  model = model || provider.defaultModel;
  console.log((dryRun ? chalk.blue('  → ') : chalk.green('  ✔ ')) + 'Model ' + model);

  // 3. Verify the key
  step(3, TOTAL, 'Verifying the key with ' + provider.name);
  if (options.verify === false || !provider.keyPrefix) {
    console.log(dryRun ? chalk.blue('  → ') + 'key verification' : chalk.gray('  • skipped'));
  } else if (dryRun) {
    console.log(chalk.blue('  → ') + 'would verify key with ' + provider.name);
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
    console.log(dryRun ? chalk.blue('  → ') + 'skip browser' : chalk.gray('  • skipped (--no-browser)'));
  } else if (chromiumInstalled()) {
    console.log((dryRun ? chalk.blue('  → ') : chalk.green('  ✔ ')) + 'Chromium is installed');
  } else if (dryRun) {
    console.log(chalk.blue('  → ') + 'would download Chromium (~150 MB)');
  } else {
    console.log(chalk.gray('  Downloading Chromium (one time, ~150 MB)...'));
    await installChromium();
    console.log(chalk.green('  ✔ ') + 'Chromium installed');
  }

  // 5. Configure the tool and start the proxy
  step(5, TOTAL, 'Configuring ' + tool.name + ' and the local proxy');
  if (dryRun) {
    console.log(chalk.blue('  → ') + 'would write tool config for ' + tool.name);
    if (PROXY_PROVIDERS.includes(providerId) && toolId !== 'claude') {
      console.log(chalk.blue('  → ') + 'would store proxy key for ' + provider.name);
    }
    if (PROXY_PROVIDERS.includes(providerId)) {
      console.log(chalk.blue('  → ') + 'would start proxy on ' + PROXY_URL);
    } else {
      console.log(chalk.blue('  → ') + provider.name + ' does not need the proxy');
    }
    let autostart = options.autostart;
    if (autostart === undefined && interactive && PROXY_PROVIDERS.includes(providerId)) {
      autostart = false; // default in dry-run
    }
    if (autostart) console.log(chalk.blue('  → ') + 'would enable autostart');
  } else {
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
      console.log(chalk.gray('  • ' + provider.name + ' does not need the proxy. `danavam ask` works with NVIDIA, Groq, OpenAI or OpenRouter keys.'));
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
  }

  // 6. Self-test
  step(6, TOTAL, 'Testing everything on this machine');
  if (options.test === false) {
    console.log(dryRun ? chalk.blue('  → ') + 'skip self-test' : chalk.gray('  • skipped (--no-test)'));
  } else if (dryRun) {
    console.log(chalk.blue('  → ') + 'would run self-test');
  } else {
    const { summary } = await runSelfTestCommand({ browser: options.browser !== false, compact: true });
    if (summary.fail > 0) {
      console.log(chalk.yellow('\n⚠️  Setup finished, but ' + summary.fail + ' check(s) failed. Run `danavam selftest` for details.'));
      process.exitCode = 1;
      return;
    }
  }

  if (!dryRun) {
    console.log(chalk.green.bold('\n🎉  Danavam is ready.\n'));
    if (toolId !== 'claude') printToolInstructions(toolId);
    printNextSteps();
  } else {
    console.log(chalk.cyan.bold('\n✓  Dry-run complete. No changes were made.\n'));
  }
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

// ─── danavam ask / danavam chat ──────────────────────────────────────────

const ASK_TIMEOUT_MS = 15 * 60 * 1000;

/** Checks shared by `ask` and `chat`; starts the proxy. */
async function prepareAgent(options, commandName) {
  const providerId = options.provider || currentProxyProvider();
  if (!PROXY_PROVIDERS.includes(providerId)) {
    throw new DanavamError('`danavam ' + commandName + '` needs an NVIDIA, Groq, OpenAI or OpenRouter key. Run `danavam setup`.');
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
  return { providerId, workDir, model };
}

function agentHeaders(sessionId, workDir, providerId) {
  const headers = {
    'Content-Type': 'application/json',
    Authorization: 'Bearer ' + getProxyToken(),
    'x-session-id': sessionId,
    'x-danavam-workdir': encodeURIComponent(workDir)
  };
  if (providerId) headers['x-ai-provider'] = providerId;
  return headers;
}

function agentBody(model, messages, options, extra = {}) {
  return {
    model,
    max_tokens: Math.min(Math.max(parseInt(options.maxTokens, 10) || 4096, 64), 32000),
    max_tool_turns: Math.min(Math.max(parseInt(options.turns, 10) || 12, 1), 25),
    danavam_tools: options.tools !== false,
    system: options.system,
    messages,
    ...extra
  };
}

/**
 * Run one task through the proxy with live progress (Claude Code style):
 * every step is printed as it happens. Resolves with
 * { answer, tools, model, cancelled }; throws DanavamError on failure.
 */
async function runAgentTurn({ requestBody, requestHeaders, signal, timeoutMs = ASK_TIMEOUT_MS }) {
  const { createSSEParser, createRenderer } = require('../lib/progress');
  const spinner = process.stdout.isTTY ? ora({ text: 'Thinking…', discardStdin: false }).start() : null;
  const renderer = createRenderer({ chalk, spinner });
  const cancelled = () => Boolean(signal?.aborted);
  const timeoutSignal = timeoutMs ? AbortSignal.timeout(timeoutMs) : null;
  const fetchSignal = signal && timeoutSignal
    ? AbortSignal.any([signal, timeoutSignal])
    : (signal || timeoutSignal);

  try {
    let res;
    try {
      res = await fetch(PROXY_URL + '/v1/messages', {
        method: 'POST',
        headers: { ...requestHeaders, Accept: 'text/event-stream' },
        body: JSON.stringify({ ...requestBody, stream: true, danavam_progress: true }),
        signal: fetchSignal
      });
    } catch (err) {
      if (cancelled()) return { ...renderer.state, cancelled: true };
      throw new DanavamError('Could not reach the proxy: ' + err.message + '. Try `danavam proxy restart`.');
    }

    if (!res.ok || !String(res.headers.get('content-type') || '').includes('text/event-stream')) {
      const data = await res.json().catch(() => ({}));
      throw new DanavamError(data.error?.message || 'HTTP ' + res.status);
    }

    const parser = createSSEParser((name, data) => renderer.onEvent(name, data));
    const decoder = new TextDecoder();
    try {
      for await (const chunk of res.body) parser.push(decoder.decode(chunk, { stream: true }));
      parser.end();
    } catch (err) {
      if (cancelled()) return { ...renderer.state, cancelled: true };
      throw new DanavamError('The connection to the proxy was lost: ' + err.message);
    }

    const { state } = renderer;
    if (state.error) throw new DanavamError(state.error);
    return { ...state, answer: state.answer.trim(), model: res.headers.get('x-danavam-model') || state.model, cancelled: false };
  } finally {
    spinner?.stop();
  }
}

function printAgentAnswer(result, t0, fallbackModel) {
  console.log((result.answer ? chalk.white('⏺ ') + result.answer : chalk.gray('(the model returned no text)')) + '\n');
  const failed = result.tools.filter(t => !t.ok).length;
  const toolNote = result.tools.length
    ? ' · ' + result.tools.length + ' tool call' + (result.tools.length === 1 ? '' : 's') + (failed ? chalk.red(' (' + failed + ' failed)') : '')
    : '';
  console.log(chalk.green('✔ ') + 'Done in ' + ((Date.now() - t0) / 1000).toFixed(1) + 's' +
    chalk.gray(' · ' + (result.model || fallbackModel) + toolNote));
  const limits = freeModels.usageReminders();
  if (limits.length) console.log(chalk.yellow('⚠ Free limits: ') + limits.join(chalk.gray('  ·  ')));
}

async function closeAgentSession(sessionId) {
  try {
    await fetch(PROXY_URL + '/v1/sessions/close', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + getProxyToken() },
      body: JSON.stringify({ sessionId }),
      signal: AbortSignal.timeout(15000)
    });
  } catch { /* the proxy also closes idle sessions itself */ }
}

/** Pause, resume or inspect the run that belongs to this chat session. */
async function controlSession(sessionId, action = 'status') {
  try {
    const res = await fetch(PROXY_URL + '/v1/danavam/control', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + getProxyToken() },
      body: JSON.stringify({ sessionId, action }),
      signal: AbortSignal.timeout(5000)
    });
    const data = await res.json().catch(() => ({}));
    return { ...data, httpStatus: res.status, ok: res.ok && data.ok !== false };
  } catch (error) {
    return { ok: false, state: 'idle', error: { message: error.message } };
  }
}

async function runAsk(promptParts, options) {
  let prompt = promptParts.join(' ').trim();
  if (!prompt && !process.stdin.isTTY) prompt = (await readSecretFromStdin()).trim();
  if (!prompt) throw new DanavamError('Tell Danavam what to do, e.g.  danavam ask "open https://example.com and read the heading"');

  const { providerId, workDir, model } = await prepareAgent(options, 'ask');
  const t0 = Date.now();

  // When the answer is ready, the proxy closes this task's browser and stops
  // its background commands (after a short pause so a visible browser can be
  // seen). --keep-open leaves them running (they still close when idle).
  const closeWhenDone = options.keepOpen ? undefined : Math.min(Math.max(parseInt(options.closeDelay, 10) || 0, 0), 60000);
  const turnOptions = {
    ...options,
    maxTokens: effortMaxTokens(options.effort, options.maxTokens),
    system: effortSystem(options.effort, options.system)
  };
  const requestBody = agentBody(model, [{ role: 'user', content: prompt }], turnOptions, { danavam_close_when_done: closeWhenDone });
  const requestHeaders = agentHeaders('danavam-ask', workDir, providerId);

  if (options.json) {
    let res;
    try {
      res = await fetch(PROXY_URL + '/v1/messages', {
        method: 'POST',
        headers: requestHeaders,
        body: JSON.stringify(requestBody),
        signal: AbortSignal.timeout(ASK_TIMEOUT_MS)
      });
    } catch (err) {
      throw new DanavamError('Could not reach the proxy: ' + err.message + '. Try `danavam proxy restart`.');
    }
    const data = await res.json().catch(() => ({}));
    const tools = (res.headers.get('x-danavam-tools') || '').split(',').filter(Boolean);
    // C031: Include usage, fallbacks, compaction info
    const usage = res.headers.get('x-danavam-usage');
    const fallbacks = res.headers.get('x-danavam-fallbacks');
    const compacted = res.headers.get('x-danavam-compacted');
    console.log(JSON.stringify({
      status: res.status,
      model: res.headers.get('x-danavam-model'),
      provider: res.headers.get('x-danavam-provider'),
      tools,
      usage: usage ? JSON.parse(usage) : null,
      fallbacks: fallbacks ? fallbacks.split(',').filter(Boolean) : [],
      compacted: compacted === 'true',
      response: data
    }, null, 2));
    if (!res.ok) process.exitCode = 1;
    return;
  }

  // Ctrl+C cancels the task; the proxy then closes its browser, the command
  // that is running and any background commands at once.
  const controller = new AbortController();
  const onSigint = () => {
    if (controller.signal.aborted) process.exit(130);
    controller.abort();
  };
  process.on('SIGINT', onSigint);
  try {
    const result = await runAgentTurn({ requestBody, requestHeaders, signal: controller.signal });
    if (result.cancelled) {
      process.exitCode = 130;
      console.log(chalk.yellow('\n✖ Cancelled.') + chalk.gray(' The browser and everything the task started were closed.'));
      return;
    }
    printAgentAnswer(result, t0, model);
    if (requestBody.danavam_tools !== false && closeWhenDone !== undefined && result.tools.length) {
      console.log(chalk.gray('  The browser and anything the AI left running are being closed. Use --keep-open to keep them.'));
    }
  } finally {
    process.removeListener('SIGINT', onSigint);
  }
}

// How hard the model should work. It changes the answer style and the output
// budget; it does not change the model.
const CHAT_EFFORTS = {
  low: {
    label: 'low',
    maxTokens: 2048,
    system: 'Work quickly. Keep the answer short. Use the smallest safe step.'
  },
  medium: {
    label: 'medium',
    maxTokens: 4096,
    system: ''
  },
  high: {
    label: 'high',
    maxTokens: 8192,
    system: 'Work carefully. Check your work, handle edge cases, and verify the result before you answer.'
  }
};

function effortInfo(name) {
  return CHAT_EFFORTS[String(name || '').toLowerCase()] || CHAT_EFFORTS.medium;
}

function effortMaxTokens(name, explicit) {
  const chosen = parseInt(explicit, 10);
  const level = effortInfo(name);
  // 4096 is the default, so a non-medium effort may set its own budget.
  if (!Number.isFinite(chosen) || chosen === 4096) {
    return level.label === 'medium' ? (chosen || 4096) : level.maxTokens;
  }
  return chosen;
}

function effortSystem(name, base) {
  const extra = effortInfo(name).system;
  return [base, extra].filter(Boolean).join('\n\n') || undefined;
}

/**
 * `danavam chat`: an interactive session like Claude Code. The conversation,
 * the browser and background commands carry over between messages. Ctrl+C
 * stops the current task (the chat goes on); /exit, Ctrl+D or Ctrl+C twice
 * at the prompt ends the chat and closes everything it opened.
 *
 * A fading hint bar sits above the input. It is drawn by Danavam, so it works
 * with every model and provider. /model, /provider and /effort change the
 * settings without a restart.
 */
async function runChat(options) {
  const prepared = await prepareAgent(options, 'chat');
  const workDir = prepared.workDir;
  let providerId = prepared.providerId;
  let model = prepared.model;
  let effort = effortInfo(options.effort).label;

  const readline = require('readline');
  const sessionId = 'danavam-chat-' + process.pid + '-' + Date.now().toString(36);
  const history = [];
  const interactive = Boolean(process.stdin.isTTY);
  const color = Boolean(process.stdout.isTTY) && !process.env.NO_COLOR;
  const hintBar = hints.createHintBar({ enabled: interactive, color });

  console.log(chalk.bold('Danavam chat') + chalk.gray(' · ' + providerId + ' · ' + model + ' · ' + workDir));
  console.log(chalk.gray('Type a task. /help for commands · Ctrl+P pause/resume · Ctrl+C stops the task · /exit quits'));
  console.log(chalk.gray('Change model: /model <id> · provider: /provider <id> · effort: /effort low|medium|high\n'));

  const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: interactive, historySize: 200 });
  let busy = null; // AbortController of the running task
  let exitArmed = false;
  let closing = false;
  let inputClosed = false;
  let hintOnScreen = false;
  let hintTimer = null;
  rl.on('close', () => { inputClosed = true; });

  const hintWidth = () => Math.max(40, (process.stdout.columns || 100) - 2);
  const hintLine = () => {
    const plain = hintBar.render({ plain: true });
    if (plain.length <= hintWidth()) return hintBar.render();
    return plain.slice(0, hintWidth() - 1) + '…';
  };
  const printHint = () => {
    if (!interactive) return;
    process.stdout.write(hintLine() + '\n');
    hintOnScreen = true;
  };
  // Redraw the hint line that sits directly above the input. The cursor is
  // saved and restored, so typing is never disturbed.
  const repaintHint = () => {
    if (!interactive || !hintOnScreen || busy || closing || inputClosed) return;
    if (typeof rl.getCursorPos === 'function' && rl.getCursorPos().rows > 0) return;
    process.stdout.write('\x1b7\x1b[1A\r\x1b[2K' + hintLine() + '\x1b[1B\r\x1b8');
  };
  // The prompt is only shown while input is still open (piped input or
  // Ctrl+D closes it while a task may still be running).
  const prompt = () => {
    if (inputClosed || closing) return;
    if (interactive) hintBar.next();
    printHint();
    rl.prompt();
  };

  const onKeypress = () => {
    if (!interactive || busy || closing || !hintOnScreen) return;
    setImmediate(() => {
      if (busy || closing || !hintOnScreen) return;
      if (hintBar.setInput(rl.line)) repaintHint();
    });
  };
  if (interactive) {
    process.stdin.on('keypress', onKeypress);
    hintTimer = setInterval(() => {
      if (busy || closing || !hintOnScreen) return;
      if (rl.line) return; // animation only when the input is idle
      if (hintBar.tick()) repaintHint();
    }, hintBar.intervalMs);
    if (hintTimer.unref) hintTimer.unref();
  }

  // Ctrl+P pauses or resumes the run without dropping it. The proxy holds the
  // same request at a safe point; resuming continues the same messages, so no
  // model call or tool step is repeated and no extra tokens are spent.
  const togglePause = async () => {
    // The run control is created a moment after the request starts. Retry a
    // 409 briefly so a very early Ctrl+P is not lost.
    for (let attempt = 0; attempt < 12; attempt++) {
      if (!busy || closing || inputClosed) return;
      const result = await controlSession(sessionId, 'toggle');
      if (result.ok || result.httpStatus !== 409) return;
      await new Promise(resolve => setTimeout(resolve, 100));
    }
  };
  const onPauseKey = (str, key) => {
    if (!key || !key.ctrl || key.name !== 'p') return;
    if (!busy || closing || inputClosed) return;
    togglePause().catch(() => {});
    // Readline maps Ctrl+P to "previous history". While a task is running the
    // input line should stay empty, so clear anything that key inserted.
    setImmediate(() => {
      if (!busy || inputClosed) return;
      try { rl.write(null, { ctrl: true, name: 'u' }); } catch { /* not a terminal */ }
    });
  };
  if (interactive) process.stdin.on('keypress', onPauseKey);

  const finish = async () => {
    if (closing) return;
    closing = true;
    if (hintTimer) clearInterval(hintTimer);
    if (interactive) {
      process.stdin.removeListener('keypress', onKeypress);
      process.stdin.removeListener('keypress', onPauseKey);
    }
    if (busy) busy.abort();
    rl.close();
    await closeAgentSession(sessionId);
    console.log(chalk.gray('\nBye. The browser and everything the chat started were closed.'));
  };

  rl.on('SIGINT', () => {
    if (busy) {
      busy.abort();
      return;
    }
    if (exitArmed) {
      finish().then(() => process.exit(0));
      return;
    }
    exitArmed = true;
    hintOnScreen = false;
    console.log(chalk.gray('\n(Press Ctrl+C again, or type /exit, to quit)'));
    prompt();
  });

  const help = () => console.log([
    chalk.bold('Commands'),
    '  /help            show this list and the current settings',
    '  /model [id]      show or change the model (works with every provider)',
    '  /provider [id]   show or change the provider',
    '  /effort [level]  low, medium or high: how hard the model works',
    '  /usage           free models, daily limits and what is left today',
    '  /free            same as /usage',
    '  /tips            every hint again',
    '  /context         show context window usage and compaction status',
    '  /compact [type]  manually compact context (smart|mask|summarize|trim|keep)',
    '  /close           close the browser and background commands (the chat continues)',
    '  /clear           start a new conversation and close the browser',
    '  /exit            quit (also Ctrl+D, or Ctrl+C twice)',
    '',
    '  Ctrl+P           pause or resume the running task at the next safe step',
    chalk.gray('Anything else is a task for the AI. Ctrl+C stops the task that is running.'),
    chalk.gray('Settings: provider ' + providerId + ' · model ' + model + ' · effort ' + effort),
    ''
  ].join('\n'));

  const showSettings = () => {
    console.log(chalk.gray('Provider: ') + providerId + chalk.gray('  Model: ') + model + chalk.gray('  Effort: ') + effort + '\n');
  };

  const changeModel = (arg) => {
    if (!arg) {
      console.log(chalk.gray('Current model: ') + model);
      console.log(chalk.gray('Provider:      ') + PROVIDERS[providerId].name);
      const list = PROVIDERS[providerId].models || [];
      if (list.length) {
        console.log(chalk.gray('Known models:'));
        for (const id of list) console.log('  ' + (id === model ? chalk.green('* ') : '  ') + id);
      }
      console.log(chalk.gray('\nChange it with: /model <model-id>   (list more: danavam models --provider ' + providerId + ')\n'));
      return;
    }
    if (!/^[\w./:@-]{2,200}$/.test(arg)) {
      console.log(chalk.yellow('That model id has characters Danavam does not allow. Use letters, digits and . / : @ - _\n'));
      return;
    }
    model = arg;
    console.log(chalk.green('Model set to ') + model + chalk.gray(' (' + PROVIDERS[providerId].name + ')\n'));
  };

  const changeProvider = (arg) => {
    if (!arg) {
      console.log(chalk.gray('Current provider: ') + PROVIDERS[providerId].name + '\n');
      for (const id of PROXY_PROVIDERS) {
        const key = getAnyApiKey(id);
        console.log('  ' + (id === providerId ? chalk.green('* ') : '  ') + id.padEnd(12) + chalk.gray(key ? 'key saved' : 'no key (danavam setup --provider ' + id + ')'));
      }
      console.log(chalk.gray('\nChange it with: /provider <id>\n'));
      return;
    }
    const id = arg.toLowerCase();
    if (!PROXY_PROVIDERS.includes(id)) {
      console.log(chalk.yellow('Unknown provider: ' + id) + chalk.gray(' (use ' + PROXY_PROVIDERS.join(', ') + ')\n'));
      return;
    }
    if (!getAnyApiKey(id)) {
      console.log(chalk.yellow('No key saved for ' + PROVIDERS[id].name + '.') + chalk.gray(' Run: danavam setup --provider ' + id + '\n'));
      return;
    }
    providerId = id;
    model = PROVIDERS[id].defaultModel;
    console.log(chalk.green('Provider set to ') + PROVIDERS[id].name + chalk.gray(' · model ' + model + '\n'));
  };

  const changeEffort = (arg) => {
    if (!arg) {
      console.log(chalk.gray('Effort: ') + effort + '\n');
      for (const [name, info] of Object.entries(CHAT_EFFORTS)) {
        console.log('  ' + (name === effort ? chalk.green('* ') : '  ') + name.padEnd(8) + chalk.gray(info.system || 'Balanced answer length.'));
      }
      console.log(chalk.gray('\nChange it with: /effort low|medium|high\n'));
      return;
    }
    const name = arg.toLowerCase();
    if (!CHAT_EFFORTS[name]) {
      console.log(chalk.yellow('Use /effort low, /effort medium or /effort high.\n'));
      return;
    }
    effort = name;
    console.log(chalk.green('Effort set to ') + effort + '\n');
  };

  const showContextStatus = async (sessionId) => {
    try {
      const res = await fetch(PROXY_URL + '/v1/danavam/control', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + getProxyToken() },
        body: JSON.stringify({ sessionId, action: 'status' }),
        signal: AbortSignal.timeout(5000)
      });
      const data = await res.json().catch(() => ({}));
      if (data.context) {
        console.log(chalk.bold('\nContext Window Status:'));
        console.log('  Enabled:     ' + (data.context.enabled ? chalk.green('Yes') : chalk.red('No')));
        console.log('  Usage:       ' + chalk.cyan(data.context.usagePercent + '%') + ' (' + data.context.totalTokens + ' / ' + data.context.maxTokens + ' tokens)');
        console.log('  Messages:    ' + data.context.messageCount);
        console.log('  Compactions: ' + data.context.compactCount + (data.context.lastCompactAt ? ' (last: ' + new Date(data.context.lastCompactAt).toLocaleTimeString() + ')' : ''));
        console.log('  Strategy:    ' + data.context.strategy);
        console.log('  Thresholds:  warning ' + Math.round(data.context.warningThreshold * 100) + '% → compact ' + Math.round(data.context.compactThreshold * 100) + '%');
        if (data.context.model) console.log('  Model:       ' + data.context.model + ' (' + (data.context.provider || 'unknown') + ')');
        console.log('');
      } else {
        console.log(chalk.gray('No context info available (proxy may not be running a task).\n'));
      }
    } catch (err) {
      console.log(chalk.yellow('Could not fetch context status: ' + err.message + '\n'));
    }
  };

  const compactContext = async (sessionId, arg) => {
    const validStrategies = ['smart', 'summarize', 'mask', 'trim', 'keep'];
    const strategy = arg ? arg.toLowerCase() : 'smart';
    const mappedStrategy = strategy === 'trim' ? 'trim-oldest' : strategy === 'keep' ? 'keep-recent' : strategy;
    
    if (!validStrategies.includes(strategy)) {
      console.log(chalk.yellow('Invalid strategy: ' + strategy) + chalk.gray(' (use: smart, summarize, mask, trim, keep)\n'));
      return;
    }
    
    try {
      // First, get current status to show before/after
      const statusRes = await fetch(PROXY_URL + '/v1/danavam/control', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + getProxyToken() },
        body: JSON.stringify({ sessionId, action: 'status' }),
        signal: AbortSignal.timeout(5000)
      });
      const statusData = await statusRes.json().catch(() => ({}));
      const beforeTokens = statusData.context?.totalTokens || 0;
      const beforeMsgs = statusData.context?.messageCount || 0;
      
      // Send compaction request
      const res = await fetch(PROXY_URL + '/v1/danavam/control', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + getProxyToken() },
        body: JSON.stringify({ sessionId, action: 'compact', strategy: mappedStrategy }),
        signal: AbortSignal.timeout(30000)
      });
      const data = await res.json().catch(() => ({}));
      
      if (data.ok && data.context) {
        const afterTokens = data.context.totalTokens;
        const afterMsgs = data.context.messageCount;
        const savings = beforeTokens > 0 ? Math.round((1 - afterTokens / beforeTokens) * 100) : 0;
        const msgReduction = beforeMsgs - afterMsgs;
        
        console.log(chalk.green('\n✔ Context compacted using ') + chalk.cyan(mappedStrategy) + chalk.green(' strategy'));
        console.log('  Tokens:  ' + beforeTokens + ' → ' + afterTokens + ' (' + savings + '% reduction)');
        console.log('  Messages: ' + beforeMsgs + ' → ' + afterMsgs + ' (' + msgReduction + ' removed)');
        console.log('  Compactions: ' + data.context.compactCount + '\n');
      } else {
        console.log(chalk.yellow('Compaction may not have run: ') + (data.error?.message || 'no context window active') + '\n');
      }
    } catch (err) {
      console.log(chalk.red('Compaction failed: ' + err.message + '\n'));
    }
  };

  rl.setPrompt(chalk.cyan('❯ '));
  prompt();

  for await (const raw of rl) {
    const line = raw.trim();
    exitArmed = false;
    hintOnScreen = false;
    if (!line) { prompt(); continue; }

    if (line.startsWith('/')) {
      const parts = line.slice(1).split(/\s+/);
      const command = parts.shift().toLowerCase();
      const arg = parts.join(' ').trim();
      if (command === 'exit' || command === 'quit') break;
      if (command === 'help') help();
      else if (command === 'model') changeModel(arg);
      else if (command === 'provider') changeProvider(arg);
      else if (command === 'effort') changeEffort(arg);
      else if (command === 'usage' || command === 'free') console.log(freeModels.formatReport({ chalk }) + '\n');
      else if (command === 'tips') console.log(hints.formatHintList() + '\n');
      else if (command === 'settings') showSettings();
      else if (command === 'context') {
        await showContextStatus(sessionId);
      }
      else if (command === 'compact') {
        await compactContext(sessionId, arg);
      }
      else if (command === 'close') {
        await closeAgentSession(sessionId);
        console.log(chalk.gray('Browser and background commands closed. The conversation continues.\n'));
      }
      else if (command === 'clear') {
        history.length = 0;
        await closeAgentSession(sessionId);
        console.log(chalk.gray('New conversation. The browser and background commands were closed.\n'));
      } else {
        console.log(chalk.yellow('Unknown command: /' + command) + chalk.gray(' (try /help)\n'));
      }
      prompt();
      continue;
    }

    history.push({ role: 'user', content: line });
    busy = new AbortController();
    const t0 = Date.now();
    console.log();
    try {
      const turnOptions = {
        ...options,
        maxTokens: effortMaxTokens(effort, options.maxTokens),
        system: effortSystem(effort, options.system)
      };
      const result = await runAgentTurn({
        requestBody: agentBody(model, history, turnOptions, options.closeWhenDone ? { danavam_close_when_done: 1500 } : {}),
        requestHeaders: agentHeaders(sessionId, workDir, providerId),
        signal: busy.signal,
        // An interactive chat may stay paused for a long time. The user's
        // Ctrl+C (busy.signal) is the stop control, not a wall-clock timeout.
        timeoutMs: null
      });
      if (result.cancelled) {
        history.pop();
        console.log(chalk.yellow('✖ Stopped.') + chalk.gray(' The running command was stopped; ask again or try something else.\n'));
      } else {
        history.push({ role: 'assistant', content: result.answer || '(no answer)' });
        printAgentAnswer(result, t0, model);
        console.log();
      }
    } catch (err) {
      history.pop();
      console.log(chalk.red('✖ ' + (err.message || err)) + '\n');
    } finally {
      busy = null;
    }
    // Keep the conversation within a sensible size; the proxy also compacts.
    while (history.length > 40) history.splice(0, 2);
    if (closing) break;
    prompt();
  }

  await finish();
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
  .option('-p, --provider <id>', 'nvidia | groq | openai | openrouter | anthropic')
  .option('-k, --key <key>', 'API key ("-" reads it from stdin; or set DANAVAM_API_KEY)')
  .option('-m, --model <id>', 'Model id (default: the provider\'s recommended model)')
  .option('-t, --tool <tool>', 'Tool to configure: claude | aider | cursor | continue', 'claude')
  .option('--autostart', 'Start the proxy automatically at login')
  .option('--no-autostart', 'Do not ask about autostart')
  .option('--no-browser', 'Skip the Chromium download (browser tools will be unavailable)')
  .option('--no-verify', 'Do not test the key against the provider')
  .option('--no-test', 'Skip the self-test at the end')
  .option('--dry-run', 'Show what would be done without making changes')
  .option('-y, --yes', 'Never prompt; use defaults and saved values')
  .addHelpText('after', examples([
    'danavam setup                                   # guided, asks a few questions',
    'danavam setup --provider nvidia --yes           # reuse a saved NVIDIA key, no questions',
    'echo nvapi-xxxx | danavam setup --key - --yes   # key from stdin (not saved in shell history)',
    'danavam setup --provider openai --model gpt-4o',
    'danavam setup --tool aider --provider openrouter',
    'danavam setup --no-browser                      # skip the Chromium download',
    'danavam setup --dry-run                         # preview changes without applying'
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
  .option('-p, --provider <id>', 'nvidia | groq | openai | openrouter')
  .option('--no-tools', 'Plain chat: do not give the AI browser/shell tools')
  .option('--turns <n>', 'Maximum tool steps (1-25)', '12')
  .option('--max-tokens <n>', 'Maximum answer length in tokens', '4096')
  .option('--effort <level>', 'How hard the AI works: low | medium | high', 'medium')
  .option('--system <text>', 'Extra instructions for the AI')
  .option('--keep-open', 'Keep the browser and background commands running after the answer (closed when idle)')
  .option('--close-delay <ms>', 'How long the browser stays on screen after the answer before it closes', '3000')
  .option('--json', 'Print the raw JSON response (no live progress)')
  .addHelpText('after', examples([
    'danavam ask "open https://example.com and tell me the main heading"',
    'danavam ask --keep-open "open https://example.com"   # leave the browser open afterwards',
    'danavam ask "what Node.js and npm versions are installed here?"',
    'danavam ask "create notes/todo.md with three tasks for today"',
    'danavam ask -d ./my-app "read package.json and list the scripts"',
    'danavam ask --no-tools "explain what a reverse proxy is in two lines"',
    'type prompt.txt | danavam ask             # prompt from a file (Windows)',
    'cat prompt.txt | danavam ask              # prompt from a file (macOS/Linux)'
  ]) + `
Live: every step is shown as it happens, and the browser is visible so you
can watch it work (set "headless": true with "danavam executor config" to hide it).
When the answer is ready the browser and any command the AI left running are
closed. Ctrl+C cancels the task and closes them at once.

Safety: file tools and commands stay inside --dir; destructive commands
(format, shutdown, deleting drive roots) are always blocked; deletes need
your approval twice.
`)
  .action(async (promptParts, options) => {
    await runAsk(promptParts, options);
  });

program
  .command('chat')
  .description('Interactive session like Claude Code: give tasks one after another; the AI remembers the conversation')
  .option('-d, --dir <path>', 'Folder the AI may read/write and run commands in (default: current folder)')
  .option('-m, --model <id>', 'Model id')
  .option('-p, --provider <id>', 'nvidia | groq | openai | openrouter')
  .option('--no-tools', 'Plain chat: do not give the AI browser/shell tools')
  .option('--turns <n>', 'Maximum tool steps per message (1-25)', '12')
  .option('--max-tokens <n>', 'Maximum answer length in tokens', '4096')
  .option('--effort <level>', 'How hard the AI works: low | medium | high', 'medium')
  .option('--system <text>', 'Extra instructions for the AI')
  .option('--close-when-done', 'Close the browser after each answer (a fresh window/tab opens on the next browser task)')
  .addHelpText('after', examples([
    'danavam chat',
    'danavam chat -d ./my-app',
    'danavam chat --model meta/llama-3.3-70b-instruct'
  ]) + `
In the chat: type a task and press Enter. Each step is shown live and the
browser stays open between messages, so follow-ups ("now click Pricing")
work on the same page. Ctrl+C stops the running task; /close closes the
browser; /clear starts over; /exit (or Ctrl+D) quits and closes the browser
and everything the chat started. Pass --close-when-done to close the browser
automatically after every answer.
`)
  .action(async (options) => {
    await runChat(options);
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
        'danavam claude auto                                 # stop Claude permission prompts',
        'danavam claude auto off                             # ask for permission again',
        'danavam claude auto status                          # show the current choice',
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

      if (toolId === 'claude' && providerId === 'status') {
        const settings = readDanavamClaudeSettings();
        const token = readExistingProxyToken();
        const ports = [PROXY_PORT];
        const ambient = claudeEnv.danavamOwnedEnv(process.env, { token, ports });
        const normalSettings = readToolSettings('claude');
        const residual = claudeEnv.danavamOwnedEnv(normalSettings.env || {}, { token, ports });
        const persisted = readPersistedDanavamEnvSafe();
        const overridden = ambient.length > 0 || residual.length > 0 ||
          persisted.user.length > 0 || persisted.machine.length > 0;

        console.log(chalk.bold('Claude Code Mode:'));
        console.log('  Normal (Anthropic): ' + (overridden ? chalk.yellow('OVERRIDDEN') : chalk.green('ACTIVE')));
        console.log('  Danavam (proxy):    ' + (settings && Object.keys(settings.env || {}).length ? chalk.green('CONFIGURED') : chalk.gray('not configured')));
        const show = (label, items) => {
          if (items.length > 0) console.log(chalk.gray('  ' + label + ': ') + items.map(item => item.key).join(', '));
        };
        show('this terminal', ambient);
        show('~/.claude/settings.json', residual);
        show('Windows user env', persisted.user);
        show('Windows machine env', persisted.machine);
        if (persisted.errors.length > 0) {
          console.log(chalk.yellow('  Could not read persisted env: ' + persisted.errors.join('; ')));
        }
        // Claude Code itself, and the `claude danavam` wrapper. Installing
        // Claude Code after `danavam setup` used to leave Danavam mode
        // configured but with no way to start it, and nothing said so.
        const claudeInstalled = claudeCodeInstalled();
        const launcherState = claudeLauncherState();
        const configured = Boolean(settings && Object.keys(settings.env || {}).length);
        console.log('  Claude Code CLI:    ' + (claudeInstalled ? chalk.green('installed') : chalk.yellow('not found')));
        console.log('  `claude danavam`:   ' + (launcherState.installed ? chalk.green('ready') : chalk.yellow('not installed')));
        // How this user starts Danavam mode. A shell that never loads the
        // wrapper (fish, nushell, csh) has `danavam launch claude` instead.
        const startCommand = launcherState.shellSupported ? 'claude danavam' : 'danavam launch claude';
        if (!launcherState.shellSupported) {
          console.log(chalk.gray('\n  Your shell (' + launcherState.shell + ') does not load the `claude danavam` wrapper.'));
          console.log(chalk.gray('  Start Danavam mode with: ') + chalk.bold('danavam launch claude'));
        }
        if (!claudeInstalled) {
          console.log(chalk.gray('\n  Install Claude Code: ') + chalk.bold(claudeCodeInstallHint()));
          console.log(chalk.gray(configured
            ? '  Then open a new terminal and run: ' : '  Then run: ') +
            chalk.bold(configured ? startCommand : 'danavam claude <provider>') +
            chalk.gray(configured ? '' : '  (for example: danavam claude groq)'));
        } else if (launcherState.shellSupported && !launcherState.installed) {
          console.log(chalk.yellow('\n  Claude Code is installed but the `claude danavam` command is missing.'));
          console.log(chalk.gray('  Fix: ') + chalk.bold(configured ? 'danavam claude install' : 'danavam claude <provider>'));
        }
        if (overridden) {
          console.log(chalk.gray('\n  Fix: ') + chalk.bold('danavam claude off') +
            chalk.gray(', then open a new terminal.'));
          console.log(chalk.gray('  `claude danavam` keeps working; normal `claude` uses your Anthropic login.'));
        }
        return;
      }

      // `danavam claude install` — put the `claude danavam` wrapper back
      // without asking for a provider or a key again. This is the repair for
      // the common case: Claude Code was installed after `danavam setup`.
      if (toolId === 'claude' && ['install', 'wrapper', 'repair', 'fix'].includes(providerId)) {
        const settings = readDanavamClaudeSettings();
        if (!settings || !Object.keys(settings.env || {}).length) {
          throw new DanavamError('Danavam mode is not configured yet. Run: danavam claude <provider>' +
            '\n   For example: danavam claude groq');
        }
        if (!claudeCodeInstalled()) {
          console.log(chalk.yellow('Claude Code is not installed yet.'));
          console.log(chalk.gray('  Install it: ') + chalk.bold(claudeCodeInstallHint()));
          console.log(chalk.gray('  The wrapper is still written, so `claude danavam` works as soon as Claude Code is there.'));
        }
        const result = ensureClaudeDanavamLauncher();
        if (result.installed) {
          const state = claudeLauncherState();
          console.log(chalk.green('✅  `claude danavam` is installed.'));
          if (!state.shellSupported) {
            console.log(chalk.yellow('    Your shell (' + state.shell + ') does not load it. Use: ') + chalk.bold('danavam launch claude') + chalk.yellow(' instead.'));
          }
          const paths = result.profilePaths || [result.profilePath].filter(Boolean);
          if (paths.length > 0) console.log(chalk.gray('    Written to: ') + paths.join(', '));
          if (state.shellSupported) {
            console.log(chalk.gray('    Open a new terminal (or run ') + chalk.bold(reloadShellCommand(result.profilePath)) + chalk.gray(') to use it now.'));
          }
        } else if (result.reason === 'existing-claude-wrapper') {
          console.log(chalk.yellow('You already have your own `claude` wrapper, so Danavam left it alone.'));
          console.log(chalk.gray('  Start Danavam mode with: ') + chalk.bold('danavam launch claude'));
        } else {
          console.log(chalk.yellow('Could not write a shell start-up file.'));
          console.log(chalk.gray('  Start Danavam mode with: ') + chalk.bold('danavam launch claude'));
        }
        return;
      }

      if (toolId === 'claude' && ['auto', 'auto-approve', 'approvals'].includes(providerId)) {
        await setClaudeAutoApprove(apiKey || 'on');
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

program
  .command('compact')
  .description('Manually compact the context window for a running session')
  .argument('[sessionId]', 'Session ID (default: current chat session)')
  .option('-s, --strategy <type>', 'Compaction strategy: smart|summarize|mask|trim|keep', 'smart')
  .option('--target <ratio>', 'Target token ratio after compaction (0.15-0.9)', '0.55')
  .addHelpText('after', examples([
    'danavam compact                   # compact current session with smart strategy',
    'danavam compact --strategy mask   # use observation masking (cheaper, faster)',
    'danavam compact --target 0.5      # compact more aggressively',
    'danavam compact my-session-id     # compact a specific session'
  ]))
  .action(async (sessionId, options) => {
    const validStrategies = ['smart', 'summarize', 'mask', 'trim', 'keep'];
    const strategy = options.strategy?.toLowerCase();
    if (!validStrategies.includes(strategy)) {
      throw new DanavamError('Invalid strategy: ' + strategy + '\n   Choose one of: ' + validStrategies.join(', '));
    }
    const mappedStrategy = strategy === 'trim' ? 'trim-oldest' : strategy === 'keep' ? 'keep-recent' : strategy;
    const targetRatio = Math.min(0.9, Math.max(0.15, parseFloat(options.target) || 0.55));
    
    const sid = sessionId || 'danavam-chat-' + process.pid;
    
    // Check if proxy is running
    const health = await fetchProxyHealth();
    if (!health) {
      throw new DanavamError('Proxy is not running. Start it with: danavam proxy start');
    }
    
    console.log(chalk.cyan('Compacting context for session: ') + sid);
    console.log(chalk.gray('Strategy: ') + mappedStrategy + chalk.gray(' · Target ratio: ') + targetRatio);
    
    try {
      // Get status first
      const statusRes = await fetch(PROXY_URL + '/v1/danavam/control', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + getProxyToken() },
        body: JSON.stringify({ sessionId: sid, action: 'status' }),
        signal: AbortSignal.timeout(5000)
      });
      const statusData = await statusRes.json().catch(() => ({}));
      const beforeTokens = statusData.context?.totalTokens || 0;
      const beforeMsgs = statusData.context?.messageCount || 0;
      
      // Trigger compaction
      const res = await fetch(PROXY_URL + '/v1/danavam/control', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + getProxyToken() },
        body: JSON.stringify({ sessionId: sid, action: 'compact', strategy: mappedStrategy }),
        signal: AbortSignal.timeout(30000)
      });
      const data = await res.json().catch(() => ({}));
      
      if (data.ok && data.context) {
        const afterTokens = data.context.totalTokens;
        const afterMsgs = data.context.messageCount;
        const savings = beforeTokens > 0 ? Math.round((1 - afterTokens / beforeTokens) * 100) : 0;
        const msgReduction = beforeMsgs - afterMsgs;
        
        console.log(chalk.green('\n✔ Context compacted successfully'));
        console.log('  Tokens:  ' + beforeTokens + ' → ' + afterTokens + ' (' + savings + '% reduction)');
        console.log('  Messages: ' + beforeMsgs + ' → ' + afterMsgs + ' (' + msgReduction + ' removed)');
        console.log('  Compactions: ' + data.context.compactCount);
      } else {
        console.log(chalk.yellow('\n⚠ Compaction may not have run: ') + (data.error?.message || 'no context window active'));
      }
    } catch (err) {
      throw new DanavamError('Compaction failed: ' + err.message);
    }
  });

const proxyCommand = program
  .command('proxy')
  .description('Control the local proxy: start | stop | restart | status | run')
  .argument('[action]', 'start | stop | restart | status | run', 'status')
  .option('-p, --provider <id>', 'Provider for the proxy (nvidia | groq | openai | openrouter)')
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

/**
 * Ask one model for one token, with this machine's own key, and report what
 * came back. A free model that the provider lists can still be missing from a
 * particular account, or be queued for minutes: only a real call knows. The
 * provider's error text is redacted before it is shown.
 */
async function probeModel(providerId, model, apiKey, timeoutMs) {
  const provider = PROVIDERS[providerId];
  // Same override the proxy honours (NVIDIA_API_URL and friends), so a test
  // can point the probe at a mock provider.
  const apiUrl = process.env[providerId.toUpperCase() + '_API_URL'] || provider.apiUrl;
  const started = Date.now();
  let res;
  try {
    res = await fetch(apiUrl, {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + apiKey, 'Content-Type': 'application/json' },
      body: JSON.stringify({ model, messages: [{ role: 'user', content: 'hi' }], max_tokens: 1, stream: false }),
      signal: AbortSignal.timeout(timeoutMs)
    });
  } catch (err) {
    const ms = Date.now() - started;
    if (err.name === 'TimeoutError' || err.name === 'AbortError') return { state: 'timeout', ms };
    return { state: 'network', ms, detail: redactText(err.cause?.code || err.message) };
  }
  const ms = Date.now() - started;
  if (res.ok) return { state: 'ok', ms };
  let detail = '';
  try {
    const body = await res.json();
    detail = redactText(String(body?.error?.message || body?.detail || '')).slice(0, 200);
  } catch { /* an error body that is not JSON tells us nothing extra */ }
  if (res.status === 401 || res.status === 403) return { state: 'auth', ms, detail };
  if (res.status === 404 || res.status === 410) return { state: 'missing', ms, status: res.status, detail };
  if (res.status === 429) return { state: 'limited', ms };
  return { state: 'error', ms, detail: 'HTTP ' + res.status + (detail ? ': ' + detail : '') };
}

/**
 * Try every model `danavam setup` offers for a provider and print one line
 * each. This is the answer to "the portal says it is free, so why does my key
 * get a 404": the only account that matters is the one holding the key.
 */
async function checkProviderModels(providerId, { timeoutMs = 30000, search = null } = {}) {
  const provider = PROVIDERS[providerId];
  if (!provider?.apiUrl) throw new DanavamError('`--check` needs a provider with an HTTP API: ' + PROXY_PROVIDERS.filter(id => PROVIDERS[id].apiUrl).join(', '));
  const apiKey = getAnyApiKey(providerId);
  if (!apiKey) throw new DanavamError('No ' + provider.name + ' key is saved. Add one with `danavam claude ' + providerId + '`.');

  const mode = readDanavamClaudeMode();
  const list = provider.models.slice();
  if (mode?.provider === providerId && mode.model && !list.includes(mode.model)) list.unshift(mode.model);
  const models = search ? list.filter(id => id.toLowerCase().includes(String(search).toLowerCase())) : list;
  if (!models.length) throw new DanavamError('No model matches "' + search + '" for ' + provider.name + '.');

  console.log(chalk.bold('Checking ' + models.length + ' ' + provider.name + ' model(s) with your own key'));
  console.log(chalk.gray('One token each, up to ' + Math.round(timeoutMs / 1000) + 's per model. This is what YOUR key can do, not what the portal lists.\n'));

  const working = [];
  const broken = [];
  for (const model of models) {
    const result = await probeModel(providerId, model, apiKey, timeoutMs);
    const star = mode?.provider === providerId && mode.model === model ? chalk.green('*') : ' ';
    const time = chalk.gray('(' + (result.ms >= 1000 ? (result.ms / 1000).toFixed(1) + 's' : result.ms + 'ms') + ')');
    if (result.state === 'ok' || result.state === 'limited') {
      working.push(model);
      const extra = result.state === 'limited' ? chalk.yellow(' rate-limited right now, but your key has it') : '';
      console.log(star + ' ' + chalk.green('OK  ') + model + ' ' + time + extra);
    } else {
      broken.push({ model, result });
      const label = {
        missing: 'not on your account',
        timeout: 'no answer in time',
        network: 'could not reach the provider',
        auth: 'your key was refused',
        error: 'failed'
      }[result.state] || 'failed';
      console.log(star + ' ' + chalk.red('NO  ') + model + ' ' + time + chalk.gray('  ' + label));
      if (result.detail && result.state !== 'missing') console.log('       ' + chalk.gray(result.detail));
      const note = freeModels.modelNote(providerId, model);
      if (result.state === 'missing') {
        // Which models an account may call is the provider's decision, and it
        // covers models Danavam has no note about. Prefer the provider's own
        // words over a guess from the model id.
        const hint = note ? note.fix : freeModels.accountErrorHint(providerId, result.detail);
        console.log('       ' + chalk.gray(hint || 'The provider lists this model but will not run it for this key. Use one that passed above.'));
      } else if (result.state === 'timeout' && note?.kind === 'slow') {
        console.log('       ' + chalk.gray(note.note));
      }
    }
  }

  console.log('');
  console.log(chalk.bold(working.length + ' of ' + models.length + ' usable with this key.'));
  if (!working.length) {
    console.log(chalk.yellow('None answered. Check the key itself with `danavam doctor --online`.'));
  } else {
    console.log(chalk.gray('Switch to one with: danavam claude ' + providerId + ' -m ' + working[0]));
  }
  if (mode?.provider === providerId && broken.some(item => item.model === mode.model)) {
    console.log(chalk.yellow('Your current model (' + mode.model + ') is one of the failures above.'));
  }
  return { working, broken };
}

program
  .command('models')
  .description('List the models your API key can use')
  .option('-p, --provider <id>', 'nvidia | groq | openai | openrouter')
  .option('-s, --search <text>', 'Only show models containing this text')
  .option('--check', 'Ask each model for one token with your own key and report which really work')
  .option('--timeout <seconds>', 'With --check: how long to wait for each model (default 30)', '30')
  .addHelpText('after', examples(['danavam models', 'danavam models --check', 'danavam models --search kimi', 'danavam models --provider openrouter --search llama']))
  .action(async (options) => {
    const providerId = options.provider || currentProxyProvider();
    if (!PROXY_PROVIDERS.includes(providerId)) throw new DanavamError('Model listing supports: ' + PROXY_PROVIDERS.join(', '));
    if (options.check) {
      const seconds = Math.min(Math.max(parseInt(options.timeout, 10) || 30, 5), 300);
      await checkProviderModels(providerId, { timeoutMs: seconds * 1000, search: options.search });
      return;
    }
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
  .command('free')
  .alias('usage')
  .description('Free models, their daily limits, what you have left today, and the waterfall order')
  .option('--json', 'Print machine-readable JSON')
  .addHelpText('after', examples([
    'danavam free                  # free models, limits and what is left today',
    'danavam usage                 # same command',
    'danavam free --json           # for scripts'
  ]) + `
Limits are safe defaults, not a promise from the provider. Put your own
numbers in ~/.danavam/limits.json:
  {
    "groq": { "requestsPerDay": 500 },
    "groq:openai/gpt-oss-120b": { "requestsPerDay": 200 }
  }
Usage is counted on this computer in ~/.danavam/usage.json and resets at
local midnight. At 50%, 60%, 70%, 80%, 90% and 95% Danavam warns you, and at
100% it moves to the next free model automatically.
`)
  .action((options) => {
    if (options.json) {
      console.log(JSON.stringify(freeModels.report(), null, 2));
      return;
    }
    console.log(freeModels.formatReport({ chalk }) + '\n');
  });

program
  .command('tips')
  .description('Show the chat commands and short help hints again')
  .action(() => {
    console.log(hints.formatHintList() + '\n');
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
  .description('Undo everything Danavam changed (proxy, autostart, the `claude danavam` wrapper); --purge also deletes keys')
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
  .option('--json', 'Machine-readable report with exit code (0=ok, 1=issues, 2=error)')
  .addHelpText('after', examples(['danavam doctor', 'danavam doctor --online', 'danavam doctor --json']))
  .action(async (options) => {
    if (!options.json) printBanner();
    const fixes = [];
    const checks = [];
    const addCheck = (name, status, message, fix) => checks.push({ name, status, message, fix });
    const col = (label) => (label + ' ').padEnd(23);
    const ok = (label, value) => { console.log('  ' + chalk.green('✔') + ' ' + col(label) + (value ? chalk.gray(value) : '')); addCheck(label, 'ok', value || '', null); };
    const bad = (label, value, fix) => { console.log('  ' + chalk.red('✖') + ' ' + col(label) + chalk.red(value || '')); addCheck(label, 'error', value || '', fix); if (fix) fixes.push(fix); };
    const warn = (label, value, fix) => { console.log('  ' + chalk.yellow('!') + ' ' + col(label) + chalk.yellow(value || '')); addCheck(label, 'warn', value || '', fix); if (fix) fixes.push(fix); };

    // ── System ─────────────────────────────────────────────────────────
    console.log(chalk.bold('System'));
    const [major, minor] = process.versions.node.split('.').map(Number);
    if (major > 22 || (major === 22 && minor >= 13)) ok('Node.js', process.version);
    else bad('Node.js', process.version + ' (needs ≥ 22.13)', 'Install Node.js 22.13+ from https://nodejs.org');
    if (chromiumInstalled()) ok('Browser engine', 'Chromium installed');
    else warn('Browser engine', 'Chromium missing (browser tools unavailable)', 'danavam setup   (downloads Chromium)');
    const claudeInstalled = claudeCodeInstalled();
    if (claudeInstalled) ok('Claude Code', 'found');
    else warn('Claude Code', 'not installed (optional)', claudeCodeInstallHint());
    // Desktop automation is optional, so a missing Freefall is a note, never a
    // failure. When it is there, say what `desktop.task` would actually do.
    const desktopAdapter = loadDesktopAdapter();
    const desktopInfo = desktopAdapter ? desktopAdapter.probe() : null;
    if (!desktopInfo) {
      warn('Desktop (Freefall)', 'adapter not loadable (optional)', 'danavam freefall install');
    } else if (desktopInfo.disabled) {
      warn('Desktop (Freefall)', 'disabled by DANAVAM_FREEFALL_DISABLED', 'Unset DANAVAM_FREEFALL_DISABLED to use the desktop tools');
    } else if (!desktopInfo.available) {
      // Cut at a word, not in the middle of one: a hard slice turned
      // "...\\freefall\\.venv or freefall on PATH" into "...or freefal", which
      // reads like a typo in the path the user is being told to check.
      const why = String(desktopInfo.reason || 'not available');
      const shortWhy = why.length <= 90 ? why : why.slice(0, 90).replace(/\s+\S*$/, '') + '...';
      warn('Desktop (Freefall)', shortWhy + ' (optional)', 'danavam freefall install');
    } else {
      const path = desktopAdapter._internal && desktopAdapter._internal.sessionPathEnabled
        ? (desktopAdapter._internal.sessionPathEnabled() ? 'v1 session' : 'one-shot CLI')
        : 'unknown path';
      ok('Desktop (Freefall)', `${desktopInfo.version || 'ready'} · ${path} · ${desktopInfo.source}`);
    }

    // Claude Code installed after `danavam setup` left Danavam mode
    // configured with no `claude danavam` command and nothing to say so.
    try {
      const danavamClaude = readDanavamClaudeSettings();
      const configured = Boolean(danavamClaude && Object.keys(danavamClaude.env || {}).length);
      const launcherState = claudeLauncherState();
      if (!configured) {
        warn('claude danavam', 'Danavam mode not configured', 'danavam claude groq   (or another provider)');
      } else if (launcherState.installed) {
        ok('claude danavam', 'ready');
      } else if (!launcherState.shellSupported) {
        warn('claude danavam', launcherState.shell + ' does not load the wrapper', 'danavam launch claude   (starts Danavam mode in any shell)');
      } else if (!claudeInstalled) {
        warn('claude danavam', 'waiting for Claude Code', claudeCodeInstallHint() + ', then: danavam claude install');
      } else {
        bad('claude danavam', 'command missing (Claude Code is installed)', 'danavam claude install   (then open a new terminal)');
      }
    } catch {
      warn('claude danavam', 'could not check');
    }

    // A non-Claude model in ~/.claude/settings.json makes normal `claude` fail
    // with `not_found_error`. Danavam mode keeps its own model, so the explicit
    // `danavam claude off` can safely clear it.
    try {
      const normal = readToolSettings('claude');
      const normalModel = typeof normal.model === 'string' ? normal.model.trim() : '';
      if (normalModel && !isClaudeModel(normalModel)) {
        warn('Normal Claude model', normalModel + ' (not a Claude model)', 'danavam claude off   (clears it; Danavam mode stays)');
      } else if (normalModel) {
        ok('Normal Claude model', normalModel);
      }
    } catch { /* not fatal */ }

    // The most confusing failure: plain `claude` shows a Claude model but the
    // requests reach the Danavam proxy (and therefore NVIDIA/Groq/...).
    try {
      const token = readExistingProxyToken();
      const ports = [PROXY_PORT];
      const ambient = claudeEnv.danavamOwnedEnv(process.env, { token, ports });
      const normalSettings = readToolSettings('claude');
      const residual = claudeEnv.danavamOwnedEnv(normalSettings.env || {}, { token, ports });
      const persisted = readPersistedDanavamEnvSafe();
      const uniqueKeys = items => [...new Set(items.map(item => item.key))];
      const userVars = uniqueKeys([...ambient, ...residual, ...persisted.user]);
      const machineVars = uniqueKeys(persisted.machine);
      if (userVars.length > 0) {
        bad('Normal Claude env',
          userVars.join(', ') + ' (plain `claude` is redirected)',
          'danavam claude off   (then open a new terminal)');
      } else if (machineVars.length > 0) {
        warn('Normal Claude env',
          machineVars.join(', ') + ' (machine scope)',
          'Remove them as administrator, or plain `claude` stays redirected');
      } else {
        ok('Normal Claude env', 'clean');
      }
      if (persisted.errors.length > 0) {
        warn('Normal Claude env check', persisted.errors.join('; '));
      }
    } catch {
      warn('Normal Claude env', 'could not check');
    }

    // C029: Disk space check
    try {
      // fs.statfsSync works the same on Windows, macOS and Linux and starts no
      // child process. `wmic` was the old Windows path and is removed from
      // Windows 11 24H2 and later; `df -k <home>` also broke on a home folder
      // with a space in its name. It reports the volume the home folder is on,
      // which is where ~/.danavam, the venv and the browsers go.
      const homeDir = process.env.HOME || process.env.USERPROFILE || os.homedir();
      const stat = fs.statfsSync(homeDir);
      const freeBytes = Number(stat.bavail) * Number(stat.bsize);
      const freeGB = (freeBytes / 1024 / 1024 / 1024).toFixed(1);
      if (freeBytes > 2 * 1024 * 1024 * 1024) ok('Disk space', freeGB + ' GB free');
      else warn('Disk space', freeGB + ' GB free (low)', 'Free up disk space');
    } catch {
      warn('Disk space', 'could not check');
    }

    // C029: Clock skew check (compare with NTP if online)
    if (options.online) {
      try {
        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), 3000);
        const res = await fetch('https://worldtimeapi.org/api/timezone/Etc/UTC', { signal: controller.signal });
        clearTimeout(timeout);
        if (res.ok) {
          const data = await res.json();
          const remoteMs = new Date(data.datetime).getTime();
          const localMs = Date.now();
          const skewMs = Math.abs(remoteMs - localMs);
          if (skewMs < 5000) ok('Clock sync', Math.round(skewMs) + ' ms offset');
          else warn('Clock sync', Math.round(skewMs / 1000) + ' s offset (may cause auth failures)', 'Sync system clock (NTP)');
        }
      } catch {
        warn('Clock sync', 'could not check (offline?)');
      }
    }

    // C029: Stale lock file check
    try {
      const lockPath = path.join(os.homedir(), '.danavam', 'proxy.pid');
      if (fs.existsSync(lockPath)) {
        const pid = parseInt(fs.readFileSync(lockPath, 'utf8'), 10);
        let alive = false;
        try { process.kill(pid, 0); alive = true; } catch {}
        if (alive) ok('Proxy lock', 'held by running process (pid ' + pid + ')');
        else warn('Proxy lock', 'stale pid file (pid ' + pid + ' not running)', 'danavam proxy restart   (clears stale lock)');
      } else {
        ok('Proxy lock', 'no stale lock file');
      }
    } catch {
      warn('Proxy lock', 'could not check');
    }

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
    // A loaded machine can take longer than 3 s to answer /health, and the old
    // single try then reported a running proxy as "stopped" and told the user
    // to start it again. Give it a second, longer chance before saying that.
    let health = await fetchProxyHealth(PROXY_PORT, 3000);
    if (!health) health = await fetchProxyHealth(PROXY_PORT, 10000);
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

      // A valid key and an unusable model look identical until something is
      // asked of the model: the key check above passes, every request 404s,
      // and the proxy quietly answers from a fallback model instead. Check
      // the model the user actually chose.
      if (mode.model) {
        const note = freeModels.modelNote(mode.provider, mode.model);
        if (note && note.kind === 'retired') {
          bad('Chosen model', mode.model + ' — ' + note.note, note.fix);
        } else if (note) {
          warn('Chosen model', mode.model + ' — ' + note.note, note.fix);
        }
        if (online) {
          const modelKey = getAllStoredKeys().find(entry => entry.providerId === mode.provider);
          if (modelKey) {
            const probe = await validateKeyWithAPI(mode.provider, modelKey.keyFull, mode.model);
            if (probe.ok && !probe.note) ok('Chosen model answers', mode.model);
            // When the static note above already said what is wrong, repeat
            // only the confirmation, not the whole explanation again.
            else if (probe.ok) warn('Chosen model answers', note ? 'no — confirmed live just now' : mode.model + ' — ' + probe.note, note ? note.fix : 'danavam models --check   (see which models this key can really use)');
            else bad('Chosen model answers', mode.model + ' — ' + (probe.message || 'no answer'), note ? note.fix : 'danavam models --check   (see which models this key can really use)');
          }
        } else if (!note) {
          ok('Chosen model', mode.model + ' (--online to test it)');
        }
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

    if (!options.json) {
      console.log();
      if (fixes.length === 0) {
        console.log(chalk.green.bold('🎉 Everything looks good.') + chalk.gray(' Run `danavam selftest` for a full live test.'));
      } else {
        console.log(chalk.yellow.bold('Fix these:'));
        [...new Set(fixes)].forEach((fix, i) => console.log('  ' + (i + 1) + '. ' + chalk.bold(fix)));
        process.exitCode = 1;
      }
      console.log(chalk.gray('\n' + healthy + '/' + allKeys.length + ' keys OK'));
    }

    // C028: JSON output with exit code
    if (options.json) {
      const hasErrors = checks.some(c => c.status === 'error');
      const hasWarnings = checks.some(c => c.status === 'warn');
      console.log(JSON.stringify({
        ok: !hasErrors,
        timestamp: new Date().toISOString(),
        checks,
        summary: {
          ok: checks.filter(c => c.status === 'ok').length,
          warn: checks.filter(c => c.status === 'warn').length,
          error: checks.filter(c => c.status === 'error').length
        }
      }, null, 2));
      process.exitCode = hasErrors ? 1 : (hasWarnings ? 0 : 0);
    }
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
        { name: '🌐 Browser settings (headless, type, window size)', value: 'browser' },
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
      { type: 'confirm', name: 'headless', message: 'Run browser headless (hidden)? Choose No to watch it work live.', default: require('../proxy/smart-executor').resolveHeadless(currentConfig.headless) }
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

    if (!headless) {
      const { windowMode } = await inquirer.prompt([
        {
          type: 'select',
          name: 'windowMode',
          message: 'How should the visible browser window fit your screen?',
          choices: [
            { name: 'Fill the screen (maximized — recommended: always fits, nothing off-screen)', value: 'maximized' },
            { name: 'Fixed viewport size (for exact-size screenshots)', value: 'viewport' }
          ],
          default: currentConfig.windowMode || 'maximized'
        }
      ]);
      currentConfig.windowMode = windowMode;
    }

    if (headless || currentConfig.windowMode === 'viewport') {
      const { viewportWidth, viewportHeight } = await inquirer.prompt([
        { type: 'input', name: 'viewportWidth', message: 'Viewport width:', default: currentConfig.viewport?.width || 1280 },
        { type: 'input', name: 'viewportHeight', message: 'Viewport height:', default: currentConfig.viewport?.height || 720 }
      ]);
      currentConfig.viewport = { width: parseInt(viewportWidth), height: parseInt(viewportHeight) };
    }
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
    composite: { tools: tools.filter(t => t.name.startsWith('composite')), emoji: '🔧', name: 'High-Level Composites' },
    desktop: { tools: tools.filter(t => t.name.startsWith('desktop')), emoji: '🖥️', name: 'Desktop Automation (Freefall)' }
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

  console.log(chalk.bold('\n🖥️  Freefall Desktop Automation:'));
  const desktop = caps.desktop || { available: false, reason: 'not detected' };
  console.log('  Available: ' + (desktop.available ? chalk.green('YES ✅') : chalk.red('NO ❌')));
  if (desktop.available) {
    console.log('  Version: ' + (desktop.version || 'unknown'));
  } else if (desktop.reason) {
    console.log('  Reason: ' + desktop.reason);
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

// ─── danavam browser ───────────────────────────────────────────────────
// Where browser work happens: a Danavam tab in the user's own open browser,
// or Danavam's own visible window (the installed Chrome/Edge when found).

const BROWSER_MODE_HELP = {
  auto: 'a new tab in your open Chrome/Edge/Brave when it allows it, else Danavam\'s own window',
  attach: 'only your open browser (asks you to turn it on otherwise)',
  launch: 'always Danavam\'s own window (installed Chrome/Edge when found)'
};

async function showBrowserStatus() {
  const chromeAttach = require('../proxy/chrome-attach');
  const SmartExecutor = require('../proxy/smart-executor');
  const config = loadExecutorConfig();
  const mode = SmartExecutor.resolveBrowserMode(config.browserMode);
  const windowMode = SmartExecutor.resolveWindowMode(config.windowMode);
  console.log(chalk.bold('\n🌐 Danavam browser\n'));
  console.log('  Mode: ' + chalk.cyan(mode) + chalk.gray('  (' + BROWSER_MODE_HELP[mode] + ')'));
  console.log('  Window: ' + chalk.cyan(windowMode) + chalk.gray(windowMode === 'maximized'
    ? '  (fills the screen\'s work area)'
    : `  (fixed ${config.viewport?.width || 1280}×${config.viewport?.height || 720})`));
  const executable = SmartExecutor.resolveBrowserExecutable(config.browserExecutable);
  console.log('  Browser: ' + chalk.cyan(executable ? path.basename(executable) : 'Playwright Chromium') +
    chalk.gray(executable ? '  (installed; opens automatically)' : '  (bundled; opens automatically)'));
  console.log('  Works with: ' + chalk.cyan('Command Center Chat') + chalk.gray(' (Claude login or Danavam settings) and ') + chalk.cyan('claude danavam'));
  if (config.cdpUrl) console.log('  Endpoint: ' + chalk.cyan(config.cdpUrl));
  const found = chromeAttach.findDebuggableBrowsers();
  let ready = 0;
  for (const target of found) {
    const open = await chromeAttach.isPortOpen(target.port);
    if (open) ready++;
    console.log('  ' + (open ? chalk.green('✓ ') : chalk.yellow('○ ')) + target.name +
      chalk.gray(open ? '  remote debugging on (port ' + target.port + ')' : '  not running (old port file)'));
  }
  if (ready === 0 && !config.cdpUrl) {
    console.log(chalk.yellow('\n  No open browser lets Danavam in, so it opens its own visible window automatically.'));
    console.log(chalk.gray('  Nothing to set up: a live browser test works as soon as you ask for one.'));
    console.log(chalk.gray('  Optional: run ') + chalk.bold('danavam browser connect') + chalk.gray(' to use your everyday browser profile.'));
  } else if (mode === 'launch') {
    console.log(chalk.gray('\n  Mode is "launch", so Danavam uses its own window (installed Chrome/Edge when found). ') + chalk.bold('danavam browser mode auto') + chalk.gray(' switches.'));
  } else {
    console.log(chalk.green('\n  Ready: Danavam opens its own tab in your browser.'));
    console.log(chalk.gray('  Its tab shows the Danavam icon (spinning while it works), an orange frame and a "Danavam is controlling this tab" badge.'));
  }
  console.log('');
}

async function connectUserBrowser({ wait = 120 } = {}) {
  const chromeAttach = require('../proxy/chrome-attach');
  const already = chromeAttach.findDebuggableBrowsers();
  let live = null;
  for (const target of already) if (await chromeAttach.isPortOpen(target.port)) { live = target; break; }

  if (!live) {
    const opened = chromeAttach.openRemoteDebuggingSettings();
    console.log(chalk.bold('\n🔗 Let Danavam work in the browser you already have open\n'));
    if (opened.opened) console.log(chalk.gray('  Opened ') + chalk.cyan(opened.url) + chalk.gray(' in your browser.'));
    else console.log('  Open ' + chalk.cyan(opened.url) + ' in Chrome, Edge or Brave.');
    console.log('  1. Turn on ' + chalk.bold('"Allow remote debugging for this browser instance"') + '.');
    console.log('  2. When Danavam connects, the browser asks ' + chalk.bold('"Allow remote debugging?"') + ' — click ' + chalk.bold('Allow') + '.');
    console.log(chalk.gray('  Only Danavam\'s own tabs are ever driven; your other tabs are never read or closed.\n'));

    const spinner = ora('Waiting for remote debugging to be turned on...').start();
    const deadline = Date.now() + wait * 1000;
    while (!live && Date.now() < deadline) {
      await new Promise(resolve => setTimeout(resolve, 1000));
      for (const target of chromeAttach.findDebuggableBrowsers()) {
        if (await chromeAttach.isPortOpen(target.port)) { live = target; break; }
      }
    }
    if (!live) {
      spinner.fail('Remote debugging is still off. Turn it on at ' + chromeAttach.SETTINGS_URL + ' and run this again.');
      process.exitCode = 1;
      return;
    }
    spinner.succeed(live.name + ' has remote debugging on');
  }

  // Connect once so the browser's "Allow" prompt is answered now, not mid-task.
  const spinner = ora('Connecting to ' + live.name + ' — click Allow in the browser if it asks...').start();
  try {
    const { browser, target } = await chromeAttach.attachToUserBrowser({ timeoutMs: wait * 1000 });
    await browser.close(); // only closes the connection
    spinner.succeed('Danavam can work in your ' + target.name + '. Tasks now open a Danavam tab there.');
    const config = loadExecutorConfig();
    if (config.browserMode === 'launch') {
      config.browserMode = 'auto';
      saveExecutorConfig(config);
      console.log(chalk.gray('  Browser mode switched from "launch" to "auto".'));
    }
    console.log(chalk.gray('  A running proxy picks this up on its next browser task (or run `danavam proxy restart`).\n'));
  } catch (error) {
    spinner.fail(String(error.message || error).split('. To let Danavam')[0]);
    process.exitCode = 1;
  }
}

function loadDesktopAdapter() {
  try {
    return require('../lib/desktop');
  } catch {
    return null;
  }
}

/**
 * `danavam freefall install`: put the Freefall checkout Danavam drives on this
 * machine (or update it). Danavam's own desktop code already ships in
 * lib/desktop; this only fetches the dependency and builds its virtualenv.
 */
async function runFreefallInstall(options) {
  const installer = require('../lib/desktop/install');
  const adapter = loadDesktopAdapter();
  const dryRun = Boolean(options.dryRun);
  const home = options.home || undefined;
  const chosen = installer.plan({ home, update: Boolean(options.update), python: options.python || null });

  if (!dryRun && adapter && adapter.isAvailable() && !options.update && !options.home) {
    const info = adapter.probe();
    console.log(chalk.green('\nFreefall is already installed.'));
    console.log(chalk.gray('  Checkout: ' + info.source));
    if (info.version) console.log(chalk.gray('  Version:  ' + info.version));
    console.log(chalk.gray('  Run `danavam freefall install --update` to pull a newer Freefall.'));
    return;
  }

  console.log(chalk.bold('\n🖥️  Installing Freefall desktop automation\n'));
  console.log('  Checkout: ' + chalk.cyan(chosen.home));
  console.log('  Source:   ' + chalk.cyan(chosen.repo));
  console.log(chalk.gray('  Freefall is a separate open-source project. Danavam only drives it.\n'));

  const result = await installer.install({
    home,
    update: Boolean(options.update),
    python: options.python || null,
    dryRun,
    onLine: line => console.log(chalk.gray('  ' + line))
  });

  if (dryRun) {
    console.log(chalk.gray('\n  Dry run: nothing was downloaded or installed.'));
    return;
  }
  if (!result.ok) {
    console.log(chalk.red('\n  Install failed: ') + result.reason);
    process.exitCode = 1;
    return;
  }
  console.log(chalk.green('\n  Freefall ' + (result.version || '') + ' is ready.'));
  if (result.home !== chosen.home || !process.env.DANAVAM_FREEFALL_HOME) {
    console.log(chalk.gray('  Danavam finds it at ' + result.home + '.'));
  }
  console.log(chalk.gray('  Next: danavam freefall status, then danavam freefall doctor.'));
}

async function showFreefallStatus() {
  const adapter = loadDesktopAdapter();
  if (!adapter) {
    console.log(chalk.yellow('\nFreefall desktop automation is not installed.'));
    console.log(chalk.gray('  Run: danavam freefall install  (or set DANAVAM_FREEFALL_HOME, DANAVAM_FREEFALL_BIN and DANAVAM_FREEFALL_PYTHON).'));
    return;
  }
  const spinner = ora('Checking Freefall...').start();
  const info = await adapter.status();
  spinner.stop();
  console.log(chalk.bold('\n🖥️  Danavam + Freefall desktop automation\n'));
  console.log('  Available: ' + (info.available ? chalk.green('YES') : chalk.red('NO')));
  if (!info.available) console.log('  Reason: ' + info.reason);
  if (info.version) console.log('  Version: ' + info.version);
  if (info.inputSupported === false) {
    console.log('  Mouse and keyboard: ' + chalk.yellow('not supported on ' + info.platform) +
      chalk.gray(' (looking works; drive mode and desktop.act are refused)'));
  }
  if (info.python) console.log('  Python: ' + info.python);
  if (info.bin) console.log('  Freefall: ' + info.bin);
  if (info.provider) console.log('  Provider: ' + info.provider);
  if (info.decider) console.log('  Decider: ' + info.decider);
  if (Array.isArray(info.displays) && info.displays.length) {
    for (const d of info.displays) {
      console.log('  Display ' + d.display_id + ': ' + d.width_pt + 'x' + d.height_pt + '@' + d.scale + 'x' + (d.is_main ? ' (main)' : ''));
    }
  }
  if (info.displaysError) console.log('  Displays: ' + chalk.yellow('unavailable') + ' (' + info.displaysError + ')');
  if (info.cursor) console.log('  Cursor: ' + info.cursor.x + ',' + info.cursor.y);
  if (info.taskPath) {
    console.log('  Task path: ' + (info.taskPath === 'session'
      ? chalk.green('v1 session') + chalk.gray(' (safety questions come back to you, live progress)')
      : chalk.yellow('one-shot CLI') + chalk.gray(' (cannot ask you about a risky step)')));
  }
  if (Array.isArray(info.modes) && info.modes.length) console.log('  Modes: ' + info.modes.join(', '));
  if (info.error) console.log('  Error: ' + chalk.red(info.error));
  const running = Array.isArray(info.running) ? info.running : [];
  console.log('  Running tasks: ' + (running.length ? running.map(t => t.taskId + ' (' + t.task + ')').join(', ') : 'none'));
  console.log('');
}

async function runFreefallDoctor() {
  const adapter = loadDesktopAdapter();
  if (!adapter) throw new DanavamError('Freefall desktop automation is not installed. Run: danavam freefall install');
  const spinner = ora('Running freefall doctor...').start();
  const res = await adapter.doctor();
  spinner.stop();
  if (res.output) console.log(res.output);
  if (!res.ok) process.exitCode = 1;
}

async function runFreefallObserve(options) {
  const adapter = loadDesktopAdapter();
  if (!adapter) throw new DanavamError('Freefall desktop automation is not installed. Run: danavam freefall install');
  const params = { base64: false };
  if (options.save) params.path = options.save;
  const spinner = ora('Capturing the screen...').start();
  const result = await adapter.execute('desktop.observe', params, { workingDir: process.cwd(), sessionId: 'cli' });
  spinner.stop();
  console.log(chalk.green('Captured ') + (result.width ? result.width + 'x' + result.height + ' ' : '') +
    '(' + result.size + ' bytes' + (result.backend ? ' via ' + result.backend : '') + ')');
  if (result.path) console.log('Saved to ' + result.path);
  else console.log(chalk.gray('Pass --save <path> to write the JPEG to a file.'));
}

async function runFreefallAct(lines) {
  const adapter = loadDesktopAdapter();
  if (!adapter) throw new DanavamError('Freefall desktop automation is not installed. Run: danavam freefall install');
  if (!Array.isArray(lines) || !lines.length) throw new DanavamError('Give at least one Freefall command line, e.g. danavam freefall act "click 400 300"');
  try {
    const result = await adapter.execute('desktop.act', { lines }, { workingDir: process.cwd(), sessionId: 'cli' });
    for (const item of result.results || []) {
      console.log(chalk.green('ok ') + item.line + (item.injected === false ? chalk.gray(' (not injected)') : ''));
    }
  } catch (error) {
    if (error && error.denied) {
      console.error(chalk.red('Refused: ') + error.message);
      process.exitCode = 1;
      return;
    }
    throw error;
  }
}

/**
 * `danavam freefall task`. On the v1 session path the agent's progress arrives
 * as events, so each turn is printed as it happens instead of leaving a
 * spinner up for ten minutes, and a safety confirmation is asked here at the
 * terminal instead of being refused where nobody can see it.
 */
async function runFreefallTask(goal, options) {
  const adapter = loadDesktopAdapter();
  if (!adapter) throw new DanavamError('Freefall desktop automation is not installed. Run: danavam freefall install');
  if (!goal) throw new DanavamError('Give a goal, e.g. danavam freefall task "open Notepad and type hello"');
  const params = { task: goal, dryRun: Boolean(options.dryRun) };
  if (options.mode) {
    const mode = String(options.mode).trim();
    if (!['dry-run', 'drive', 'guide'].includes(mode)) {
      throw new DanavamError('Mode must be dry-run, drive or guide. Background mode needs a session bound to one app, which Danavam cannot do yet.');
    }
    params.mode = mode;
  } else if (options.guide) {
    params.mode = 'guide';
  }
  if (options.provider) params.provider = options.provider;
  if (options.decider) params.decider = options.decider;
  if (options.maxTurns) params.maxTurns = Number(options.maxTurns);
  if (options.timeout) params.timeoutMs = Number(options.timeout) * 1000;

  const mode = params.mode || (params.dryRun ? 'dry-run' : 'drive');
  if (mode === 'dry-run') console.log(chalk.gray('\nDry run: the agent looks and plans, and nothing is sent to your apps.'));
  else if (mode === 'guide') console.log(chalk.gray('\nGuide: the agent explains and points, and never acts.'));
  else console.log(chalk.yellow('\nLive run: the agent uses the real mouse and keyboard on the whole screen. Leave the screen alone, and press Ctrl+C to stop.'));

  const follow = options.quiet !== true;
  const onDesktopEvent = event => {
    if (!follow) return;
    switch (event.type) {
      case 'ready':
        console.log(chalk.gray('  session ready' + (event.provider ? ' · ' + event.provider : '')));
        return;
      case 'label':
        if (event.label) console.log(chalk.gray('  ' + event.label + '...'));
        return;
      case 'say':
        if (event.text) console.log(chalk.cyan('  “' + event.text + '”'));
        return;
      case 'commands':
        for (const line of event.lines || []) console.log(chalk.green('  → ') + line);
        return;
      case 'approval':
        console.log((event.approved ? chalk.green('  ✔ approved: ') : chalk.yellow('  ✖ refused: ')) + event.summary);
        return;
      case 'error':
        console.log(chalk.red('  ! ') + (event.message || 'error'));
        return;
      default:
        return;
    }
  };

  // A confirmation Freefall raises mid-task. The CLI has a terminal, so it
  // asks the person running the command; Danavam never answers for them.
  const confirmHandler = async info => {
    const { approved } = await inquirer.prompt([{
      type: 'confirm',
      name: 'approved',
      message: chalk.yellow('Freefall asks first: ') + (info.summary || 'a desktop action'),
      default: false
    }]);
    return { approved, reason: approved ? 'approved at the terminal' : 'refused at the terminal' };
  };

  const stopOnce = () => {
    console.log(chalk.yellow('\nStopping the desktop task...'));
    try { adapter.stop({ all: false }, { sessionId: 'cli' }); } catch { /* best effort */ }
  };
  process.once('SIGINT', stopOnce);

  let result;
  try {
    result = await adapter.execute('desktop.task', params, {
      workingDir: process.cwd(),
      sessionId: 'cli',
      confirmHandler,
      onDesktopEvent
    });
  } finally {
    process.removeListener('SIGINT', stopOnce);
  }

  console.log('');
  console.log(chalk.bold('Status: ') + (result.status || (result.ok ? 'done' : 'failed')));
  if (result.summary) console.log(result.summary);
  const counts = [
    result.turns ? result.turns + ' turn(s)' : null,
    result.commands ? result.commands + ' command(s)' : null,
    result.frames ? result.frames + ' frame(s)' : null
  ].filter(Boolean);
  if (counts.length) console.log(chalk.gray(counts.join(', ')));
  if (result.path === 'cli' && result.fellBackFrom) {
    console.log(chalk.yellow('Ran the old one-shot path: ') + result.fellBackFrom);
    console.log(chalk.gray('That path cannot ask you about a risky step, so Freefall refuses those steps on its own.'));
  }
  if (process.env.DANAVAM_FREEFALL_VERBOSE && result.output) console.log(chalk.gray('\n' + result.output));
  if (!result.ok) process.exitCode = 1;
}

function runFreefallStop(options) {
  const adapter = loadDesktopAdapter();
  if (!adapter) throw new DanavamError('Freefall desktop automation is not installed. Run: danavam freefall install');
  const result = adapter.stop({ all: true, taskId: options.task || undefined }, { sessionId: 'cli' });
  console.log(chalk.green('Stopped ' + (result.stopped || 0) + ' desktop task(s).'));
}

program
  .command('freefall')
  .description('🖥️  Desktop automation with Freefall: screenshot, mouse/keyboard commands, or a whole task')
  .argument('[action]', 'install | status | doctor | observe | act | task | stop', 'status')
  .argument('[args...]', 'Command lines for act, or the goal for task')
  .option('--home <dir>', 'For install: where to put the Freefall checkout')
  .option('--update', 'For install: pull a newer Freefall into an existing checkout')
  .option('--python <path>', 'For install: the Python 3.11+ to build the virtualenv with')
  .option('--save <path>', 'For observe: write the JPEG inside the working folder')
  .option('--provider <spec>', 'For task: Freefall provider spec, e.g. openai:gpt-4o-mini')
  .option('--decider <spec>', 'For task: Freefall decider spec, e.g. local or openai:gpt-4o-mini')
  .option('--max-turns <n>', 'For task: maximum agent turns')
  .option('--dry-run', 'For task: plan without touching the mouse or keyboard')
  .option('--mode <mode>', 'For task: dry-run (plan only), drive (full control) or guide (explain and point)')
  .option('--guide', 'For task: the agent explains and points, and never acts')
  .option('--quiet', 'For task: do not print each step as it happens')
  .option('--timeout <seconds>', 'For task: time limit (default 600)')
  .option('--task <id>', 'For stop: one desktop.task id')
  .option('--list', 'For stop: list running tasks instead of stopping them')
  .addHelpText('after', examples([
    'danavam freefall install                     # fetch Freefall and build its virtualenv',
    'danavam freefall install --dry-run           # show the steps, download nothing',
    'danavam freefall status                      # is Freefall ready? displays, cursor, provider',
    'danavam freefall observe --save screen.jpg   # capture the desktop into the working folder',
    'danavam freefall act "click 400 300" "type \\"hello\\""',
    'danavam freefall task "open Notepad and type hello" --dry-run',
    'danavam freefall task "open Notepad and type hello" --mode drive   # real mouse and keyboard',
    'danavam freefall task "how do I change the wallpaper?" --guide     # explains, never acts',
    'danavam freefall task "open Notepad and type hello" --provider openai:gpt-4o-mini',
    'danavam freefall stop                        # stop running desktop tasks'
  ]))
  .action(async (action, args, options) => {
    if (action === 'install') return runFreefallInstall(options);
    if (action === 'status') return showFreefallStatus();
    if (action === 'doctor') return runFreefallDoctor();
    if (action === 'observe') return runFreefallObserve(options);
    if (action === 'act') {
      const lines = (args || []).map(line => String(line)).filter(Boolean);
      return runFreefallAct(lines);
    }
    if (action === 'task') {
      const goal = (args || []).join(' ').trim();
      return runFreefallTask(goal, options);
    }
    if (action === 'stop') {
      if (options.list) {
        const adapter = loadDesktopAdapter();
        if (!adapter) throw new DanavamError('Freefall desktop automation is not installed. Run: danavam freefall install');
        const running = adapter.running();
        if (!running.length) console.log('No running desktop tasks.');
        for (const task of running) console.log(task.taskId + '  ' + task.pid + '  ' + task.startedAt + '  ' + task.task);
        return;
      }
      return runFreefallStop(options);
    }
    throw new DanavamError('Unknown action: ' + action + ' (use install, status, doctor, observe, act, task or stop)');
  });

program
  .command('browser')
  .description('🌐 Work in a tab of your own open Chrome/Edge/Brave, or in Danavam\'s automatic window')
  .argument('[action]', 'status | connect | mode', 'status')
  .argument('[value]', 'For mode: auto | attach | launch')
  .option('--wait <seconds>', 'How long `connect` waits for you', '120')
  .addHelpText('after', examples([
    'danavam browser                 # where browser tasks run now',
    'danavam browser connect         # optional: use your open Chrome profile (one-time, click Allow)',
    'danavam browser mode auto       # your browser when possible, else Danavam\'s own window',
    'danavam browser mode launch     # always Danavam\'s own window (installed Chrome/Edge)'
  ]))
  .action(async (action, value, options) => {
    if (action === 'status') return showBrowserStatus();
    if (action === 'connect') {
      const wait = Math.min(Math.max(parseInt(options.wait, 10) || 120, 5), 600);
      return connectUserBrowser({ wait });
    }
    if (action === 'mode') {
      if (!value) {
        console.log('Browser mode: ' + chalk.cyan(require('../proxy/smart-executor').resolveBrowserMode(loadExecutorConfig().browserMode)));
        return;
      }
      if (!BROWSER_MODE_HELP[value]) throw new DanavamError('Mode must be auto, attach or launch');
      const config = loadExecutorConfig();
      config.browserMode = value;
      saveExecutorConfig(config);
      console.log(chalk.green('✓ Browser mode: ' + value) + chalk.gray('  (' + BROWSER_MODE_HELP[value] + ')'));
      console.log(chalk.gray('  Restart the proxy to apply: danavam proxy restart'));
      return;
    }
    throw new DanavamError('Unknown action: ' + action + ' (use status, connect or mode)');
  });

program
  .command('executor')
  .alias('exec')
  .description('🧠 Smart Hybrid Executor - Configure auto-detection & routing')
  .argument('[action]', 'Action: config, capabilities, tools, test, run, context')
  .argument('[tool]', 'Tool name for test')
  .option('-c, --category <cat>', 'Filter tools by category (browser, system, composite, desktop)')
  .option('-p, --params <json>', 'Parameters as JSON for test')
  .option('--ctx-action <action>', 'Context action: status, config, compact, clear, test')
  .addHelpText('after', examples([
    'danavam executor tools                       # list the built-in tools (26, or 31 with Freefall)',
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

// A debate calls every agent again in every round. Five rounds is plenty for a
// team to converge and keeps an accidental 50-round bill impossible.
const { MAX_TEAM_ROUNDS } = teamRuns;

// The shared engine (lib/teams.js) owns the role definitions, the built-in
// teams and the prompt format. The CLI keeps only its team files and commands.
const {
  TEAM_ROLES,
  EFFORT_LEVELS,
  BUILTIN_TEAMS,
  resolveTeamAgent,
  validateTeamKeys,
  teamRoundCount,
  clipTeamOutput,
  buildAgentPrompt,
  callAgentAPI
} = teams;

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

function printTeamResults(results) {
  for (const result of results) {
    const roleInfo = TEAM_ROLES[result.role] || TEAM_ROLES.custom;
    console.log(roleInfo.emoji + '  ' + chalk.bold(result.agent) + ' (' + result.role + ')');
    console.log(result.error ? chalk.red('   Error: ' + result.error) : result.output);
    console.log();
  }
}

/** Load and validate everything a team run needs, before any provider call. */
function prepareTeamRun(teamName, task, overrides = {}) {
  const stored = loadTeam(teamName);
  const team = stored || BUILTIN_TEAMS[teamName];
  if (!team) {
    throw new DanavamError('Team "' + teamName + '" not found. See them with: danavam team list');
  }

  // A saved team can carry its own default; an explicit --rounds wins.
  const rounds = teamRoundCount(overrides.rounds === undefined ? team.rounds : overrides.rounds);

  const missing = validateTeamKeys(team, overrides);
  if (missing.length > 0) {
    throw new DanavamError('Missing API keys for: ' + missing.join(', ') + '\n   Run `danavam setup` (or pass --provider with a provider you have a key for).');
  }

  const agents = team.agents.map(a => resolveTeamAgent(a, overrides));
  return { stored, team, rounds, agents };
}

async function runTeamSession(teamName, task, overrides = {}) {
  const { team, rounds, agents } = prepareTeamRun(teamName, task, overrides);
  const runId = overrides.runId || null;
  const quiet = overrides.quiet === true;
  const say = quiet ? () => {} : (...args) => console.log(...args);
  const worker = Boolean(runId);

  if (worker) {
    teamRuns.markRunning(runId, process.pid);
    if (teamRuns.isStopped(runId)) {
      return { rounds, results: [], roundLog: [], transcript: null, stopped: true };
    }
  }

  if (!quiet) printBanner();
  say(chalk.cyan.bold('🤝  Team: ' + (team.name || teamName)));
  if (team.desc) say(chalk.gray('   ' + team.desc));
  say(chalk.gray('   Agents: ' + agents.length + ' | Rounds: ' + rounds + ' | Task: ' + task + '\n'));
  say('─'.repeat(60));

  const results = [];
  const roundLog = [];
  const previousOutputs = [];
  let stopped = false;

  for (let round = 1; round <= rounds; round++) {
    if (worker && teamRuns.isStopped(runId)) { stopped = true; break; }
    if (rounds > 1) say(chalk.cyan.bold('\n🔁  Round ' + round + ' of ' + rounds + '\n'));
    const thisRound = [];

    for (const agent of agents) {
      if (worker && teamRuns.isStopped(runId)) { stopped = true; break; }
      const roleInfo = TEAM_ROLES[agent.role] || TEAM_ROLES.custom;
      const effortInfo = EFFORT_LEVELS[agent.effort] || EFFORT_LEVELS.medium;

      say(chalk.cyan('\n' + roleInfo.emoji + '  ' + agent.title + ' [' + roleInfo.name + ']'));
      say(chalk.gray('   Provider: ' + agent.provider + ' | Model: ' + agent.model + ' | Effort: ' + effortInfo.name));
      if (rounds > 1) say(chalk.gray('   Round: ' + round + ' of ' + rounds));

      const label = agent.title + (rounds > 1 ? ' (round ' + round + '/' + rounds + ')' : '');
      if (worker) {
        teamRuns.agentStarted(runId, {
          round,
          agent: agent.title,
          role: agent.role,
          provider: agent.provider,
          model: agent.model
        });
      }
      const spinner = quiet ? null : ora(label + ' thinking...').start();
      try {
        const output = await callAgentAPI(agent, buildAgentPrompt(agent, task, previousOutputs, { round, rounds }));
        const entry = { round, agent: agent.title, role: agent.role, provider: agent.provider, model: agent.model, output };
        results.push(entry);
        thisRound.push(entry);
        previousOutputs.push({ round, agentTitle: agent.title, role: agent.role, output });
        if (spinner) spinner.succeed(label + ' done (' + output.length + ' chars)');
        if (worker) {
          teamRuns.agentFinished(runId, { round, agent: agent.title, role: agent.role, chars: output.length });
        }
      } catch (err) {
        if (spinner) spinner.fail(label + ' failed: ' + err.message);
        const entry = { round, agent: agent.title, role: agent.role, provider: agent.provider, model: agent.model, error: err.message };
        results.push(entry);
        thisRound.push(entry);
        if (worker) {
          teamRuns.agentFailed(runId, { round, agent: agent.title, role: agent.role, error: err.message });
        }
      }
    }

    if (stopped) break;
    roundLog.push({ round, results: thisRound });
    if (worker) teamRuns.roundFinished(runId, round);
  }

  if (!quiet) {
    console.log('\n' + '='.repeat(60));
    console.log(chalk.bold(rounds > 1 ? '\n📋  DEBATE OUTPUT\n' : '\n📋  TEAM OUTPUT\n'));
    if (rounds > 1) {
      for (const item of roundLog) {
        console.log(chalk.cyan.bold('── Round ' + item.round + ' of ' + rounds + (item.round === rounds ? ' · FINAL' : '') + ' ──'));
        printTeamResults(item.results);
      }
    } else {
      printTeamResults(results);
    }
  }

  const logDir = path.join(globalConfigDir, 'sessions');
  fs.mkdirSync(logDir, { recursive: true });
  const logFile = path.join(logDir, 'team-' + teamSlug(teamName) + '-' + Date.now() + '.json');
  writePrivateFile(logFile, JSON.stringify({
    team: teamName,
    task,
    roundCount: rounds,
    timestamp: new Date().toISOString(),
    rounds: roundLog,
    // Flat copy for readers that only know the old single-round transcript.
    results
  }, null, 2));
  say(chalk.gray('Saved to ' + logFile));

  if (worker) {
    const failed = results.filter(r => r.error).length;
    teamRuns.setTranscript(runId, logFile);
    if (!stopped) {
      teamRuns.finishRun(runId, {
        status: results.length > 0 && failed === results.length ? 'failed' : 'done',
        transcript: logFile,
        error: failed ? failed + ' of ' + results.length + ' agent call(s) failed' : null
      });
    }
  }

  if (results.some(r => r.error)) process.exitCode = 1;
  return { rounds, results, roundLog, transcript: logFile, stopped };
}

/** Start a team debate in a detached worker and return the queued run. */
function startDetachedTeamRun(teamName, task, options = {}) {
  const prepared = prepareTeamRun(teamName, task, options);
  const run = teamRuns.createRun({
    team: teamName,
    task,
    rounds: prepared.rounds,
    provider: options.provider || null,
    model: options.model || null
  });
  try {
    const worker = teamRuns.startWorker(run.id);
    return { ...run, pid: worker.pid };
  } catch (error) {
    teamRuns.finishRun(run.id, { status: 'failed', error: 'Could not start the background worker: ' + error.message });
    throw new DanavamError('Could not start the background team run: ' + error.message);
  }
}

function printTeamRunStarted(run) {
  console.log(chalk.green('▶ Team debate started in the background: ') + chalk.bold(run.id));
  console.log(chalk.gray('  team:   ' + run.team + ' · rounds: ' + run.rounds));
  console.log(chalk.gray('  status: danavam team status ' + run.id));
  console.log(chalk.gray('  logs:   danavam team logs ' + run.id + ' -f'));
  console.log(chalk.gray('  stop:   danavam team stop ' + run.id));
}

function printTeamRunStatus(run) {
  const color = { done: chalk.green, failed: chalk.red, stopped: chalk.yellow, running: chalk.cyan, queued: chalk.white }[run.status] || chalk.white;
  console.log(chalk.bold('🤝  ' + run.team + ' — ') + color(run.status));
  console.log(chalk.gray('  id        ' + run.id));
  console.log(chalk.gray('  task      ' + String(run.task).slice(0, 180)));
  console.log(chalk.gray('  rounds    ' + run.rounds + (run.currentRound ? ' · current ' + run.currentRound : '')));
  if (run.currentAgent) console.log(chalk.gray('  agent     ' + run.currentAgent));
  console.log(chalk.gray('  created   ' + run.createdAt));
  if (run.finishedAt) console.log(chalk.gray('  finished  ' + run.finishedAt));
  if (run.error) console.log(chalk.yellow('  note      ' + run.error));
  if (run.transcript) console.log(chalk.gray('  transcript ' + run.transcript));
  if (run.results && run.results.length) {
    console.log(chalk.bold('\n  Agents'));
    for (const r of run.results) {
      const mark = r.error ? chalk.red('✖') : chalk.green('✓');
      console.log('   ' + mark + ' round ' + r.round + ' · ' + r.agent +
        (r.error ? chalk.red(' — ' + r.error) : chalk.gray(' (' + r.chars + ' chars)')));
    }
  }
  if (run.status === 'queued' || run.status === 'running') {
    console.log(chalk.gray('\n  follow: danavam team logs ' + run.id + ' -f'));
  }
}

function formatTeamEvent(event) {
  const round = event.round ? chalk.gray('r' + event.round + ' ') : '';
  switch (event.type) {
    case 'created': return chalk.gray('created · ' + event.team + ' · ' + event.rounds + ' round(s)');
    case 'started': return chalk.gray('worker started' + (event.pid ? ' (pid ' + event.pid + ')' : ''));
    case 'agent_start': return round + chalk.cyan(event.agent) + chalk.gray(' started');
    case 'agent_done': return round + chalk.green('✓ ') + event.agent + chalk.gray(' (' + event.chars + ' chars)');
    case 'agent_error': return round + chalk.red('✖ ') + event.agent + chalk.red(' — ' + event.error);
    case 'round_done': return round + chalk.gray('round complete');
    case 'done': return event.status === 'failed' ? chalk.red('run failed' + (event.error ? ': ' + event.error : '')) : chalk.green('run finished');
    case 'stopped': return chalk.yellow('run stopped' + (event.by ? ' by ' + event.by : ''));
    default: return event.message || chalk.gray(event.type);
  }
}

async function followTeamRun(runId) {
  let last = 0;
  const print = () => {
    for (const event of teamRuns.readEvents(runId, { after: last })) {
      last = Math.max(last, event.seq || 0);
      console.log(chalk.gray(new Date(event.ts).toLocaleTimeString() + ' ') + formatTeamEvent(event));
    }
  };
  print();
  await new Promise(resolve => {
    const timer = setInterval(() => {
      print();
      const run = teamRuns.readRun(runId);
      if (!run || teamRuns.TERMINAL.has(run.status)) {
        clearInterval(timer);
        if (run) console.log(chalk.bold('Team run ' + run.status));
        resolve();
      }
    }, 700);
    process.once('SIGINT', () => { clearInterval(timer); resolve(); });
  });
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

  const { rounds } = await inquirer.prompt([
    {
      type: 'number',
      name: 'rounds',
      message: 'Debate rounds (1 = one pass, 2-' + MAX_TEAM_ROUNDS + ' = back-and-forth):',
      default: 1,
      validate: v => {
        const n = Number(v);
        return (Number.isInteger(n) && n >= 1 && n <= MAX_TEAM_ROUNDS) || 'Use a whole number from 1 to ' + MAX_TEAM_ROUNDS;
      }
    }
  ]);
  
  const slug = teamSlug(finalName);
  const team = {
    name: slug,
    desc: finalDesc,
    rounds: teamRoundCount(rounds),
    agents: teamAgents,
    createdAt: new Date().toISOString()
  };

  saveTeam(slug, team);

  console.log(chalk.green('\n✅  Team "' + slug + '" saved with ' + teamAgents.length + ' agents!'));
  console.log(chalk.cyan('\n🚀  Run your team:'));
  console.log(chalk.white('   danavam team run ' + slug + ' --task "your task here"'));
  if (team.rounds > 1) {
    console.log(chalk.gray('   (' + team.rounds + ' debate rounds saved; add --rounds N to change them)'));
  }
  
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
  .argument('[action]', 'build | run | list | show | status | logs | stop | runs | delete')
  .argument('[name]', 'Team name (a preset such as "review" or one you built)')
  .option('-t, --task <task>', 'Task for the team (for run)')
  .option('-p, --provider <id>', 'Use this provider for every agent (run)')
  .option('-m, --model <id>', 'Use this model for every agent (run)')
  .option('-r, --rounds <n>', 'Debate rounds: every agent speaks in each round (1-' + MAX_TEAM_ROUNDS + ', default 1)')
  .option('--detach', 'Run the debate in the background (run)')
  .option('-f, --follow', 'Keep printing new events (logs)')
  .option('--json', 'Print machine-readable JSON')
  .option('-y, --yes', 'Skip the two delete confirmations (delete)')
  .addHelpText('after', examples([
    'danavam team list                                        # presets + your teams',
    'danavam team show review',
    'danavam team run review --task "review src/auth.js for bugs"',
    'danavam team run research --task "Redis vs PostgreSQL" --rounds 3',
    'danavam team run research --task "Redis vs PostgreSQL" --rounds 3 --detach',
    'danavam team status team-research-abc123',
    'danavam team logs team-research-abc123 -f',
    'danavam team stop team-research-abc123',
    'danavam team runs',
    'danavam team build                                       # interactive team builder',
    'danavam team delete my-team'
  ]) + `
Presets use your Danavam provider and model unless you pass --provider/--model.
Each agent sees the task plus the previous agents' answers. --rounds N turns
that into a debate: every agent speaks in every round, sees all earlier answers,
and must agree or disagree before refining its position. Each round costs one
call per agent (3 agents x 3 rounds = 9 calls). Older answers are shortened in
the prompt so the discussion still fits the model's window. Sessions are saved
in ~/.danavam/sessions/ with every round.

--detach keeps the debate running after the terminal closes. Follow it with
"danavam team logs <id> -f"; the full transcript is written when it finishes.
Background runs live in ~/.danavam/team-runs/.
`)
  .action(async (action, name, options) => {
    // Hidden detached worker. It inherits the run's own task, rounds and
    // provider, so the parent terminal can close immediately.
    if (action === '_worker') {
      if (!name) throw new DanavamError('Missing team run id');
      const run = teamRuns.readRun(name);
      if (!run) throw new DanavamError('No team run "' + name + '"');
      if (run.status === 'stopped') return;
      try {
        await runTeamSession(run.team, run.task, {
          rounds: run.rounds,
          provider: run.provider || undefined,
          model: run.model || undefined,
          runId: run.id,
          quiet: true
        });
      } catch (error) {
        try { teamRuns.finishRun(run.id, { status: 'failed', error: error.message }); } catch {}
        throw error;
      }
      return;
    }

    if (!action || action === 'build') {
      await interactiveTeamBuilder();
      return;
    }

    if (action === 'presets' || action === 'list') {
      if (options.json) {
        const presets = Object.entries(BUILTIN_TEAMS).map(([key, team]) => ({
          key,
          name: team.name,
          desc: team.desc,
          rounds: 1,
          agents: team.agents.map(a => ({ title: a.title, role: a.role, effort: a.effort }))
        }));
        const teams = listTeams().map(team => ({
          name: team.name,
          desc: team.desc || '',
          rounds: team.rounds === undefined ? 1 : team.rounds,
          agents: (team.agents || []).map(a => ({
            title: a.title,
            role: a.role,
            effort: a.effort || 'medium',
            provider: a.provider || null,
            model: a.model || null
          }))
        }));
        console.log(JSON.stringify({
          presets,
          teams,
          engineering: { name: 'engineering', desc: 'Autonomous engineering task pipeline', rounds: 'n/a' }
        }, null, 2));
        return;
      }
      console.log(chalk.cyan.bold('Built-in presets') + chalk.gray('  (run with: danavam team run <name> --task "...")\n'));
      for (const [key, team] of Object.entries(BUILTIN_TEAMS)) {
        console.log(chalk.green('  ' + key.padEnd(10)) + chalk.bold(team.name) + chalk.gray(' — ' + team.desc));
        console.log(chalk.gray('              ' + team.agents.map(a => a.title).join(' → ')));
      }
      console.log(chalk.green('  engineering ') + chalk.bold('Autonomous engineering team') + chalk.gray(' — 12 agents with tools: plan, implement, test, browser-check, review (same as `danavam task run`)'));
      const customTeams = listTeams();
      if (customTeams.length > 0) {
        console.log(chalk.cyan.bold('\nYour teams\n'));
        for (const team of customTeams) {
          const savedRounds = Number.isInteger(team.rounds) && team.rounds > 1 ? ' · ' + team.rounds + ' rounds' : '';
          console.log(chalk.green('  ' + team.name.padEnd(10)) + (team.desc || ''));
          console.log(chalk.gray('              ' + team.agents.map(a => a.title + ' [' + (a.provider || 'default') + ']').join(' → ') + savedRounds));
        }
      }
      console.log();
      return;
    }

    if (action === 'run') {
      if (!name) throw new DanavamError('Usage: danavam team run <name> --task "your task"');
      // The engineering team is the autonomous task pipeline: 12 agents with
      // real tools, checkpoints, approvals and verification.
      if (name === 'engineering') {
        if (options.rounds !== undefined) {
          throw new DanavamError('--rounds is for discussion teams. `danavam team run engineering` runs the task pipeline.');
        }
        if (options.detach) {
          throw new DanavamError('Use `danavam task run "..." --detach` for the engineering team; it has its own logs and approvals.');
        }
        if (!options.task) throw new DanavamError('Add the task: danavam team run engineering --task "what to build or fix"');
        await require('../lib/task-cli').runFromTeam(options.task, { provider: options.provider || null, model: options.model || null });
        return;
      }
      if (!options.task) throw new DanavamError('Add the task: danavam team run ' + name + ' --task "what the team should do"');
      if (options.provider && options.provider !== 'ollama' && !PROVIDERS[options.provider]?.apiUrl) {
        throw new DanavamError('Teams can use: ' +
          Object.keys(PROVIDERS).filter(id => PROVIDERS[id].apiUrl || id === 'ollama').join(', '));
      }
      if (options.json && !options.detach) {
        throw new DanavamError('--json needs --detach for a team run. Use `danavam team status <id> --json` to read a run.');
      }
      if (options.detach) {
        const run = startDetachedTeamRun(name, options.task, {
          provider: options.provider,
          model: options.model,
          rounds: options.rounds
        });
        if (options.json) {
          console.log(JSON.stringify({
            id: run.id,
            team: name,
            task: run.task,
            rounds: run.rounds,
            pid: run.pid,
            status: 'running'
          }, null, 2));
        } else {
          printTeamRunStarted(run);
        }
        return;
      }
      await runTeamSession(name, options.task, { provider: options.provider, model: options.model, rounds: options.rounds });
      return;
    }

    if (action === 'status') {
      if (!name) throw new DanavamError('Usage: danavam team status <run-id>');
      const id = teamRuns.resolve(name);
      const run = id ? teamRuns.readRun(id) : null;
      if (!run) throw new DanavamError('No team run "' + name + '". See them with: danavam team runs');
      if (options.json) console.log(JSON.stringify(teamRuns.summary(run), null, 2));
      else printTeamRunStatus(run);
      return;
    }

    if (action === 'logs') {
      if (!name) throw new DanavamError('Usage: danavam team logs <run-id> [-f]');
      const id = teamRuns.resolve(name);
      const run = id ? teamRuns.readRun(id) : null;
      if (!run) throw new DanavamError('No team run "' + name + '". See them with: danavam team runs');
      if (options.follow) {
        if (options.json) throw new DanavamError('--json cannot follow a run; use `danavam team status` or read events.jsonl.');
        await followTeamRun(run.id);
        return;
      }
      for (const event of teamRuns.readEvents(run.id)) {
        if (options.json) console.log(JSON.stringify(event));
        else console.log(chalk.gray(new Date(event.ts).toLocaleTimeString() + ' ') + formatTeamEvent(event));
      }
      return;
    }

    if (action === 'stop') {
      if (!name) throw new DanavamError('Usage: danavam team stop <run-id>');
      const id = teamRuns.resolve(name);
      if (!id) throw new DanavamError('No team run "' + name + '". See them with: danavam team runs');
      const run = teamRuns.stopRun(id, process.env, { by: 'cli' });
      if (options.json) console.log(JSON.stringify(teamRuns.summary(run), null, 2));
      else console.log(chalk.yellow('⏹  Team run stopped: ') + run.id);
      return;
    }

    if (action === 'runs') {
      const runs = teamRuns.listRuns(process.env, { limit: 20 });
      if (options.json) return console.log(JSON.stringify(runs.map(teamRuns.summary), null, 2));
      if (!runs.length) return console.log(chalk.gray('No team runs yet. Start one with: danavam team run research --task "..." --detach'));
      for (const run of runs) {
        const status = { done: chalk.green, failed: chalk.red, stopped: chalk.yellow, running: chalk.cyan, queued: chalk.white }[run.status] || chalk.white;
        console.log(chalk.gray(run.id) + '  ' + status(run.status).padEnd(18) + '  ' + String(run.task).replace(/\s+/g, ' ').slice(0, 70));
      }
      return;
    }

    if (action === 'show') {
      if (!name) throw new DanavamError('Usage: danavam team show <name>');
      const team = loadTeam(name) || BUILTIN_TEAMS[name];
      if (!team) throw new DanavamError('Team "' + name + '" not found. See them with: danavam team list');
      if (options.json) return console.log(JSON.stringify(team, null, 2));
      console.log(chalk.cyan.bold('🤝  Team: ' + (team.name || name)));
      if (team.desc) console.log(chalk.gray('   ' + team.desc));
      const savedRounds = team.rounds === undefined ? 1 : teamRoundCount(team.rounds);
      console.log(chalk.gray('   Rounds: ' + savedRounds + (savedRounds > 1 ? ' (debate)' : ' (one pass)')));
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

    throw new DanavamError('Unknown action: ' + action + '. Use: build, run, list, show, status, logs, stop, runs, delete');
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
    groq: () => fetch('https://api.groq.com/openai/v1/models', {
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
  if (res.status === 404 || res.status === 410) {
    const chosen = model || provider.defaultModel;
    const note = freeModels.modelNote(providerId, chosen);
    return { ok: true, note: 'key OK, but "' + chosen + '" is not available for it' + (note ? ' — ' + note.note : ' — see `danavam models`') };
  }
  if (res.status === 429) return { ok: true, note: 'key OK, currently rate-limited' };
  if (res.status === 400 || res.status === 422) return { ok: true, note: 'key OK' };
  return { ok: false, reason: 'http', message: 'HTTP ' + res.status };
}

// ─── OpenJarvis Integration ────────────────────────────────────────────

const openjarvis = require('../lib/openjarvis');

function ensureOpenJarvis() {
  if (!openjarvis.isOpenJarvisInstalled()) {
    console.log(chalk.yellow('⚠️  OpenJarvis is not installed.'));
    console.log(chalk.cyan('\nTo install OpenJarvis:'));
    console.log(chalk.gray('  macOS/Linux/WSL2: curl -fsSL https://open-jarvis.github.io/OpenJarvis/install.sh | bash'));
    console.log(chalk.gray('  Windows: irm https://open-jarvis.github.io/OpenJarvis/install.ps1 | iex'));
    console.log(chalk.gray('\nOr install from source: git clone https://github.com/open-jarvis/OpenJarvis && cd OpenJarvis && uv sync'));
    throw new DanavamError('OpenJarvis not found. Please install it first.');
  }
}

program
  .command('jarvis')
  .description('🤖 Jarvis: voice + chat assistant with real system tools (Jarvis Studio), plus OpenJarvis actions')
  .argument('[action]', 'studio | init | ask | chat | gui | digest | doctor | version | agent | skill | memory | connect | start | stop | status | config | eval | bench | compose | mine | workflow | channel | scheduler | operators | pearl | gateway | registry | vault | feedback | telemetry | quickstart | add | model | host | serve | scan | deep-research-setup')
  .argument('[args...]', 'Arguments for the action')
  .option('--agent <name>', 'Agent to use (orchestrator, operative, native_react, deep_research, code_assistant, simple, monitor_operative, native_openhands)')
  .option('--model <id>', 'Model to use')
  .option('--preset <name>', 'Preset for init (morning-digest-mac, morning-digest-linux, morning-digest-minimal, deep-research, code-assistant, scheduled-monitor, chat-simple)')
  .option('--force', 'Force overwrite (for init)')
  .option('--fresh', 'Generate fresh digest (for digest)')
  .option('--stream', 'Stream response (for ask)')
  .option('--timeout <ms>', 'Timeout in milliseconds')
  .option('--port <n>', 'Port for GUI/server (Jarvis Studio defaults to 8084, and moves to the next free port when it is busy)')
  .option('--host <addr>', 'Host for server (Jarvis Studio is loopback only)')
  .option('--no-open', 'Do not open the browser automatically (Jarvis Studio)')
  .option('--foreground', 'Run in foreground (for start)')
  .option('--workdir <path>', 'Workspace folder for the studio (default: current folder)')
  .option('--turns <n>', 'Maximum tool steps per message (1-25)', '12')
  .option('--approval-timeout <ms>', 'Timeout for approval requests in milliseconds', '1800000')
  .option('--listen', 'Jarvis Studio: open in its own always-listening window (hands-free starts by itself)')
  .option('--source <name>', 'Skill source (hermes, openclaw)')
  .option('--category <name>', 'Skill category')
  .option('--policy <name>', 'Optimization policy (dspy, gepa, ace)')
  .option('--max-samples <n>', 'Max samples for benchmark')
  .option('--seeds <n>', 'Random seeds for benchmark')
  .option('--json', 'Output JSON')
  .addHelpText('after', examples([
    'danavam jarvis studio                                     # Voice + chat + real tools (recommended)',
    'danavam jarvis init --preset morning-digest-mac --force   # Set up morning digest',
    'danavam jarvis ask "What is the weather in Tokyo?"          # Single question',
    'danavam jarvis chat                                       # Interactive chat',
    'danavam jarvis gui                                        # Start web UI',
    'danavam jarvis digest --fresh                             # Run morning digest',
    'danavam jarvis doctor                                     # Check installation',
    'danavam jarvis agent list                                 # List available agents',
    'danavam jarvis skill install hermes:arxiv                 # Install a skill',
    'danavam jarvis skill sync hermes --category research      # Sync skills',
    'danavam jarvis skill optimize --policy dspy               # Optimize skills',
    'danavam jarvis connect gdrive                             # Connect Google Drive',
    'danavam jarvis start                                      # Start daemon',
    'danavam jarvis status                                     # Check daemon status',
    'danavam jarvis eval                                       # Run evaluations',
    'danavam jarvis bench                                      # Run benchmarks',
    'danavam jarvis model list                                 # List models',
    'danavam jarvis serve --port 8000                          # Start API server',
  ]) + `
Jarvis Studio (danavam jarvis studio) is Danavam's own assistant:
  • voice input and spoken replies (Chrome or Edge)
  • free-model waterfall with automatic fallback
  • the same guarded shell, file, browser and research tools as the proxy
  • approval cards, a written approval audit log and personal memory
  • no OpenJarvis install needed

OpenJarvis is a local-first personal AI framework with:
  • 8 built-in agents (orchestrator, operative, native_react, deep_research, code_assistant, simple, monitor_operative, native_openhands)
  • Skills system (150+ from Hermes, 13,700+ from OpenClaw)
  • Persistent memory and learning loop
  • Morning digest from email, calendar, health, news
  • Deep research with citations
  • Code assistant with execution
  • Scheduled/monitoring agents
  • Local model support via Ollama, vLLM, MLX, Apple FM

Run 'danavam jarvis <action> --help' for action-specific options.
`)
  .action(async (action, args, options) => {
    // Jarvis Studio is Danavam's own assistant: it does not need OpenJarvis.
    if (action === 'studio') {
      const { startJarvisServer, formatBuildLabel } = require('../lib/jarvis-studio-server');
      const { JarvisService } = require('../lib/jarvis-agent');
      const path = require('path');
      
      // Parse and validate port
      const port = options.port ? parseInt(options.port, 10) : 8084;
      if (!Number.isInteger(port) || port <= 0 || port >= 65536) {
        throw new DanavamError('Invalid port: must be an integer between 1 and 65535');
      }
      
      // Parse turns
      const turns = options.turns ? parseInt(options.turns, 10) : 12;
      if (!Number.isInteger(turns) || turns < 1 || turns > 25) {
        throw new DanavamError('Invalid --turns: must be an integer between 1 and 25');
      }
      
      // Parse approval timeout
      const approvalTimeoutMs = options.approvalTimeout ? parseInt(options.approvalTimeout, 10) : 1800000;
      if (!Number.isInteger(approvalTimeoutMs) || approvalTimeoutMs < 1000) {
        throw new DanavamError('Invalid --approval-timeout: must be an integer >= 1000');
      }
      
      // Resolve workdir: --workdir, then JARVIS_WORKDIR, then this folder.
      const workdirInput = options.workdir || process.env.JARVIS_WORKDIR || '';
      const workdir = workdirInput ? path.resolve(workdirInput) : process.cwd();
      
      let started;
      try {
        // startJarvisServer clamps anything that is not loopback back to
        // 127.0.0.1, so --host can only pick between loopback names.
        started = await startJarvisServer({
          host: options.host || '127.0.0.1',
          port: port,
          open: options.open !== false,
          workdir: workdir,
          maxTurns: turns,
          approvalTimeoutMs: approvalTimeoutMs,
          listen: options.listen === true
        });
      } catch (error) {
        if (error.code === 'EADDRINUSE') {
          // startJarvisServer already tried the next ports and any free port,
          // so this only happens when every attempt was refused.
          throw new DanavamError(`Port ${port} and the ports after it are all in use. Use --port <n> to choose another one.`);
        }
        throw new DanavamError('Could not start Jarvis Studio: ' + error.message);
      }
      const { server, url, jarvis, movedPort, port: actualPort, build } = started;
      console.log('');
      console.log(chalk.cyan.bold('  J.A.R.V.I.S.') + chalk.gray('  ·  Danavam Studio'));
      console.log(chalk.gray('  ─────────────────────────────────────────────'));
      console.log(chalk.gray('  UI:        ') + chalk.underline(url));
      console.log(chalk.gray('  Build:     ') + formatBuildLabel(build));
      // The asked-for port can be taken by another studio or any other
      // program. Danavam moves to a free one instead of failing, and says so.
      if (movedPort) console.log(chalk.gray('  Port:      ') + `${actualPort} (${port} was busy)`);
      // Say what really works. The banner used to promise "browser" whatever
      // the machine had: a studio with no browser binary looked healthy, and
      // the first web question was the only sign that it was not.
      const studioCaps = await jarvis.liveCapabilities();
      const studioReport = studioCaps && jarvis.executor && typeof jarvis.executor.capabilityReport === 'function'
        ? jarvis.executor.capabilityReport(studioCaps)
        : null;
      console.log(chalk.gray('  Tools:     ') + `${jarvis.tools().length} (shell, files, browser, research)`);
      if (studioReport) {
        console.log(chalk.gray('  Browser:   ') + (studioReport.browser.available
          ? chalk.green('ready') + chalk.gray(` · ${studioReport.browser.detail}`)
          : chalk.yellow('not ready') + chalk.gray(` · ${studioReport.browser.detail}`)));
        console.log(chalk.gray('  Desktop:   ') + (studioReport.desktop.available
          ? chalk.green('ready') + chalk.gray(` · ${studioReport.desktop.detail}`)
          : chalk.yellow('not ready') + chalk.gray(` · ${studioReport.desktop.detail}`)));
      }
      console.log(chalk.gray('  Models:    ') + `${jarvis.listModels().length} configured · free models first`);
      console.log(chalk.gray('  Workspace: ') + jarvis.defaultWorkingDir);
      console.log(chalk.gray('  Max turns: ') + jarvis.maxTurns);
      console.log(chalk.gray('  Approval timeout: ') + `${jarvis.approvalTimeoutMs}ms`);
      console.log('');
      if (options.listen) {
        console.log(chalk.gray('  Listening:  ') + 'hands-free starts by itself in its own window');
      }
      console.log('');
      console.log(chalk.gray('  Say "Jarvis ..." or type. Ctrl+C stops the studio.'));
      await new Promise(resolve => {
        const close = () => {
          process.removeListener('SIGINT', close);
          process.removeListener('SIGTERM', close);
          console.log(chalk.gray('\n  Stopping Jarvis Studio…'));
          jarvis.stopAll();
          server.close(() => resolve());
          // Drop keep-alive and SSE sockets so close() can finish now.
          if (typeof server.closeAllConnections === 'function') server.closeAllConnections();
        };
        process.once('SIGINT', close);
        process.once('SIGTERM', close);
      });
      return;
    }

    ensureOpenJarvis();
    
    if (!action || action === 'help') {
      program.commands.find(c => c.name() === 'jarvis').outputHelp();
      return;
    }
    
    try {
      switch (action) {
        case 'init': {
          const preset = options.preset || 'chat-simple';
          const result = openjarvis.initOpenJarvis(preset, options.force);
          if (result.success) {
            console.log(chalk.green('✅ OpenJarvis initialized with preset: ' + preset));
            console.log(result.stdout);
          } else {
            throw new DanavamError('Init failed: ' + result.stderr);
          }
          break;
        }
        
        case 'ask': {
          if (!args || args.length === 0) {
            throw new DanavamError('Usage: danavam jarvis ask "your question"');
          }
          const question = args.join(' ');
          const agent = options.agent ? openjarvis.getOpenJarvisAgent(options.agent) : 'orchestrator';
          const result = openjarvis.askOpenJarvis(question, { 
            agent, 
            model: options.model,
            stream: options.stream,
            timeout: options.timeout ? parseInt(options.timeout) : undefined
          });
          if (result.success) {
            console.log(result.stdout);
          } else {
            throw new DanavamError('Ask failed: ' + result.stderr);
          }
          break;
        }
        
        case 'chat': {
          const agent = options.agent ? openjarvis.getOpenJarvisAgent(options.agent) : 'orchestrator';
          await openjarvis.chatOpenJarvis({ agent, model: options.model });
          break;
        }
        
        case 'gui': {
          await openjarvis.guiOpenJarvis({ port: options.port ? parseInt(options.port) : undefined });
          break;
        }
        
        case 'digest': {
          const result = openjarvis.runDigest({ fresh: options.fresh, timeout: options.timeout ? parseInt(options.timeout) : undefined });
          if (result.success) {
            console.log(result.stdout);
          } else {
            throw new DanavamError('Digest failed: ' + result.stderr);
          }
          break;
        }
        
        case 'doctor': {
          const result = openjarvis.doctorOpenJarvis();
          if (result.success) {
            console.log(result.stdout);
          } else {
            console.log(chalk.red('Doctor check failed:'));
            console.log(result.stderr);
          }
          break;
        }
        
        case 'version': {
          const result = openjarvis.getVersion();
          if (result.success) {
            console.log(chalk.cyan('OpenJarvis version: ') + result.stdout.trim());
          } else {
            throw new DanavamError('Version check failed: ' + result.stderr);
          }
          break;
        }
        
        case 'agent': {
          const subAction = args[0] || 'list';
          const subArgs = args.slice(1);
          const result = openjarvis.agentCommand(subAction, subArgs);
          if (result.success) {
            console.log(result.stdout);
          } else {
            throw new DanavamError('Agent command failed: ' + result.stderr);
          }
          break;
        }
        
        case 'skill': {
          const subAction = args[0] || 'list';
          const subArgs = args.slice(1);
          let result;
          if (subAction === 'install') {
            const skillName = subArgs[0];
            const source = options.source || 'hermes';
            if (!skillName) throw new DanavamError('Usage: danavam jarvis skill install <skill-name> [--source hermes|openclaw]');
            result = openjarvis.installSkill(skillName, source);
          } else if (subAction === 'sync') {
            const source = subArgs[0] || 'hermes';
            result = openjarvis.syncSkills(source, options.category);
          } else if (subAction === 'optimize') {
            result = openjarvis.optimizeSkills(options.policy || 'dspy');
          } else if (subAction === 'bench') {
            result = openjarvis.benchSkills({ maxSamples: options.maxSamples, seeds: options.seeds });
          } else {
            result = openjarvis.skillCommand(subAction, subArgs);
          }
          if (result.success) {
            console.log(result.stdout);
          } else {
            throw new DanavamError('Skill command failed: ' + result.stderr);
          }
          break;
        }
        
        case 'memory': {
          const subAction = args[0] || 'list';
          const subArgs = args.slice(1);
          const result = openjarvis.memoryCommand(subAction, subArgs);
          if (result.success) {
            console.log(result.stdout);
          } else {
            throw new DanavamError('Memory command failed: ' + result.stderr);
          }
          break;
        }
        
        case 'connect': {
          const service = args[0];
          if (!service) throw new DanavamError('Usage: danavam jarvis connect <service> (e.g., gdrive, github, slack)');
          const result = openjarvis.connectService(service);
          if (result.success) {
            console.log(result.stdout);
          } else {
            throw new DanavamError('Connect failed: ' + result.stderr);
          }
          break;
        }
        
        case 'start': {
          await openjarvis.startDaemon({ foreground: options.foreground });
          break;
        }
        
        case 'stop': {
          const result = openjarvis.stopDaemon();
          if (result.success) {
            console.log(chalk.green('✅ OpenJarvis daemon stopped'));
            console.log(result.stdout);
          } else {
            throw new DanavamError('Stop failed: ' + result.stderr);
          }
          break;
        }
        
        case 'status': {
          const result = openjarvis.daemonStatus();
          if (result.success) {
            console.log(result.stdout);
          } else {
            throw new DanavamError('Status failed: ' + result.stderr);
          }
          break;
        }
        
        case 'config': {
          const subAction = args[0] || 'get';
          const subArgs = args.slice(1);
          let result;
          if (subAction === 'get') {
            result = openjarvis.getConfig(subArgs[0]);
          } else if (subAction === 'set') {
            if (subArgs.length < 2) throw new DanavamError('Usage: danavam jarvis config set <key> <value>');
            result = openjarvis.setConfig(subArgs[0], subArgs[1]);
          } else {
            result = openjarvis.getConfig(subAction + ' ' + subArgs.join(' '));
          }
          if (result.success) {
            console.log(result.stdout);
          } else {
            throw new DanavamError('Config command failed: ' + result.stderr);
          }
          break;
        }
        
        case 'eval': {
          const result = openjarvis.runEval(args);
          if (result.success) {
            console.log(result.stdout);
          } else {
            throw new DanavamError('Eval failed: ' + result.stderr);
          }
          break;
        }
        
        case 'bench': {
          const result = openjarvis.runBench(args);
          if (result.success) {
            console.log(result.stdout);
          } else {
            throw new DanavamError('Bench failed: ' + result.stderr);
          }
          break;
        }
        
        case 'compose': {
          const result = openjarvis.composePrompt(args);
          if (result.success) {
            console.log(result.stdout);
          } else {
            throw new DanavamError('Compose failed: ' + result.stderr);
          }
          break;
        }
        
        case 'mine': {
          const subAction = args[0] || 'help';
          const subArgs = args.slice(1);
          const result = openjarvis.miningCommand(subAction, subArgs);
          if (result.success) {
            console.log(result.stdout);
          } else {
            throw new DanavamError('Mine command failed: ' + result.stderr);
          }
          break;
        }
        
        case 'workflow': {
          const subAction = args[0] || 'help';
          const subArgs = args.slice(1);
          const result = openjarvis.workflowCommand(subAction, subArgs);
          if (result.success) {
            console.log(result.stdout);
          } else {
            throw new DanavamError('Workflow command failed: ' + result.stderr);
          }
          break;
        }
        
        case 'channel': {
          const subAction = args[0] || 'help';
          const subArgs = args.slice(1);
          const result = openjarvis.channelCommand(subAction, subArgs);
          if (result.success) {
            console.log(result.stdout);
          } else {
            throw new DanavamError('Channel command failed: ' + result.stderr);
          }
          break;
        }
        
        case 'scheduler': {
          const subAction = args[0] || 'help';
          const subArgs = args.slice(1);
          const result = openjarvis.schedulerCommand(subAction, subArgs);
          if (result.success) {
            console.log(result.stdout);
          } else {
            throw new DanavamError('Scheduler command failed: ' + result.stderr);
          }
          break;
        }
        
        case 'operators': {
          const subAction = args[0] || 'help';
          const subArgs = args.slice(1);
          const result = openjarvis.operatorsCommand(subAction, subArgs);
          if (result.success) {
            console.log(result.stdout);
          } else {
            throw new DanavamError('Operators command failed: ' + result.stderr);
          }
          break;
        }
        
        case 'pearl': {
          const result = openjarvis.pearlCommand(args);
          if (result.success) {
            console.log(result.stdout);
          } else {
            throw new DanavamError('Pearl command failed: ' + result.stderr);
          }
          break;
        }
        
        case 'gateway': {
          const subAction = args[0] || 'help';
          const subArgs = args.slice(1);
          const result = openjarvis.gatewayCommand(subAction, subArgs);
          if (result.success) {
            console.log(result.stdout);
          } else {
            throw new DanavamError('Gateway command failed: ' + result.stderr);
          }
          break;
        }
        
        case 'registry': {
          const subAction = args[0] || 'help';
          const subArgs = args.slice(1);
          const result = openjarvis.registryCommand(subAction, subArgs);
          if (result.success) {
            console.log(result.stdout);
          } else {
            throw new DanavamError('Registry command failed: ' + result.stderr);
          }
          break;
        }
        
        case 'vault': {
          const subAction = args[0] || 'help';
          const subArgs = args.slice(1);
          const result = openjarvis.vaultCommand(subAction, subArgs);
          if (result.success) {
            console.log(result.stdout);
          } else {
            throw new DanavamError('Vault command failed: ' + result.stderr);
          }
          break;
        }
        
        case 'feedback': {
          const subAction = args[0] || 'help';
          const subArgs = args.slice(1);
          const result = openjarvis.feedbackCommand(subAction, subArgs);
          if (result.success) {
            console.log(result.stdout);
          } else {
            throw new DanavamError('Feedback command failed: ' + result.stderr);
          }
          break;
        }
        
        case 'telemetry': {
          const subAction = args[0] || 'help';
          const subArgs = args.slice(1);
          const result = openjarvis.telemetryCommand(subAction, subArgs);
          if (result.success) {
            console.log(result.stdout);
          } else {
            throw new DanavamError('Telemetry command failed: ' + result.stderr);
          }
          break;
        }
        
        case 'quickstart': {
          const result = openjarvis.quickstartCommand(args);
          if (result.success) {
            console.log(result.stdout);
          } else {
            throw new DanavamError('Quickstart failed: ' + result.stderr);
          }
          break;
        }
        
        case 'add': {
          const subAction = args[0] || 'help';
          const subArgs = args.slice(1);
          const result = openjarvis.addCommand(subAction, subArgs);
          if (result.success) {
            console.log(result.stdout);
          } else {
            throw new DanavamError('Add command failed: ' + result.stderr);
          }
          break;
        }
        
        case 'model': {
          const subAction = args[0] || 'list';
          const subArgs = args.slice(1);
          const result = openjarvis.modelCommand(subAction, subArgs);
          if (result.success) {
            console.log(result.stdout);
          } else {
            throw new DanavamError('Model command failed: ' + result.stderr);
          }
          break;
        }
        
        case 'host': {
          const subAction = args[0] || 'help';
          const subArgs = args.slice(1);
          const result = openjarvis.hostCommand(subAction, subArgs);
          if (result.success) {
            console.log(result.stdout);
          } else {
            throw new DanavamError('Host command failed: ' + result.stderr);
          }
          break;
        }
        
        case 'serve': {
          await openjarvis.serveCommand({ host: options.host, port: options.port ? parseInt(options.port) : undefined });
          break;
        }
        
        case 'scan': {
          const result = openjarvis.scanCommand(args);
          if (result.success) {
            console.log(result.stdout);
          } else {
            throw new DanavamError('Scan failed: ' + result.stderr);
          }
          break;
        }
        
        case 'deep-research-setup': {
          const result = openjarvis.deepResearchSetup();
          if (result.success) {
            console.log(result.stdout);
          } else {
            throw new DanavamError('Deep research setup failed: ' + result.stderr);
          }
          break;
        }
        
        default:
          throw new DanavamError('Unknown Jarvis action: ' + action + '. Use: studio, init, ask, chat, gui, digest, doctor, version, agent, skill, memory, connect, start, stop, status, config, eval, bench, compose, mine, workflow, channel, scheduler, operators, pearl, gateway, registry, vault, feedback, telemetry, quickstart, add, model, host, serve, scan, deep-research-setup');
      }
    } catch (error) {
      if (error instanceof DanavamError) throw error;
      throw new DanavamError('OpenJarvis error: ' + error.message);
    }
  });

// Convenience commands for common OpenJarvis workflows
program
  .command('research <query>')
  .description('🔬 Deep research using OpenJarvis (multi-hop with citations)')
  .option('--model <id>', 'Model to use')
  .option('--timeout <ms>', 'Timeout in milliseconds')
  .action(async (query, options) => {
    ensureOpenJarvis();
    console.log(chalk.cyan('🔬 Starting deep research...'));
    const result = openjarvis.deepResearch(query, { 
      model: options.model,
      timeout: options.timeout ? parseInt(options.timeout) : undefined
    });
    if (result.success) {
      console.log(result.stdout);
    } else {
      throw new DanavamError('Research failed: ' + result.stderr);
    }
  });

program
  .command('code-assistant <task>')
  .description('💻 Code assistant using OpenJarvis (with execution, file I/O, shell)')
  .option('--model <id>', 'Model to use')
  .option('--timeout <ms>', 'Timeout in milliseconds')
  .action(async (task, options) => {
    ensureOpenJarvis();
    console.log(chalk.cyan('💻 Starting code assistant...'));
    const result = openjarvis.codeAssistant(task, { 
      model: options.model,
      timeout: options.timeout ? parseInt(options.timeout) : undefined
    });
    if (result.success) {
      console.log(result.stdout);
    } else {
      throw new DanavamError('Code assistant failed: ' + result.stderr);
    }
  });

program
  .command('morning-digest')
  .description('☀️ Generate and play morning briefing (email, calendar, health, news)')
  .option('--fresh', 'Force fresh generation')
  .option('--timeout <ms>', 'Timeout in milliseconds')
  .action(async (options) => {
    ensureOpenJarvis();
    console.log(chalk.cyan('☀️ Generating morning digest...'));
    const result = openjarvis.runDigest({ fresh: options.fresh, timeout: options.timeout ? parseInt(options.timeout) : undefined });
    if (result.success) {
      console.log(result.stdout);
    } else {
      throw new DanavamError('Morning digest failed: ' + result.stderr);
    }
  });

// ─── Autonomous tasks, QA, Command Center, schedules (lib/task-cli.js) ─

require('../lib/task-cli').register(program, { examples, DanavamError });

// ─── Entry point ─────────────────────────────────────────────────────

async function main() {
  const args = process.argv.slice(2);
  
  log.info('Danavam CLI started', { 
    version: pkg.version,
    args: args.length > 0 ? args : ['(interactive)'],
    nodeVersion: process.version,
    platform: process.platform,
    cwd: process.cwd()
  });

  if (args.length === 0) {
    // First run: guided setup. Afterwards: a status overview.
    if (getConfiguredTools().length === 0) {
      if (!process.stdin.isTTY) {
        program.outputHelp();
        return;
      }
      log.info('No configured tools, running setup wizard');
      await runSetup({});
    } else {
      log.info('Showing status overview');
      await showStatus();
      printNextSteps();
    }
    return;
  }

  log.debug('Parsing command', { command: args[0] });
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
