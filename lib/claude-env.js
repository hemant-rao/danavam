/**
 * Keep normal `claude` normal.
 *
 * Claude Code reads ANTHROPIC_* variables from the process environment and
 * from ~/.claude/settings.json. Danavam mode must only use
 * ~/.danavam/claude-settings.json. A stale variable from an older release, a
 * shell profile or the Windows "User environment variables" silently points
 * the real Claude Code at 127.0.0.1:8083, where the Danavam proxy answers with
 * NVIDIA/Groq/OpenAI while Claude's UI still shows a Claude model.
 *
 * This module:
 *   - classifies the variables Danavam owns (a loopback proxy URL, the proxy
 *     token, Danavam-only switches, and non-Claude model ids),
 *   - strips them from a child environment,
 *   - reads Windows User/Machine variables and clears the User scope.
 *
 * It never touches a real Anthropic key, a non-Danavam base URL, or a Claude
 * model id. On macOS/Linux persistent variables live in user-owned shell
 * profiles, which Danavam does not edit; the CLI reports only the process and
 * settings-file values it can see safely.
 */

const { execFileSync } = require('child_process');

const DEFAULT_PROXY_PORT = 8083;
const LEGACY_AUTH_TOKEN = 'nvidia-local-proxy';

const PROXY_URL_KEY = 'ANTHROPIC_BASE_URL';
const AUTH_KEYS = ['ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_API_KEY'];
const MODEL_KEYS = [
  'ANTHROPIC_MODEL',
  'ANTHROPIC_SMALL_FAST_MODEL',
  'ANTHROPIC_DEFAULT_HAIKU_MODEL',
  'ANTHROPIC_DEFAULT_SONNET_MODEL',
  'ANTHROPIC_DEFAULT_OPUS_MODEL',
  'CLAUDE_CODE_SUBAGENT_MODEL'
];
const DANAVAM_ONLY_KEYS = [
  'ENABLE_TOOL_SEARCH',
  'CLAUDE_CODE_AUTO_MODE_SERVER',
  'CLAUDE_CODE_MAX_CONTEXT_TOKENS'
];

// Every variable Danavam may set for a Claude Code child process.
const CLAUDE_ENV_KEYS = [PROXY_URL_KEY, ...AUTH_KEYS, ...MODEL_KEYS, ...DANAVAM_ONLY_KEYS];

const LOOPBACK_HOSTS = new Set([
  '127.0.0.1',
  'localhost',
  '::1',
  '[::1]',
  '0:0:0:0:0:0:0:1',
  '[0:0:0:0:0:0:0:1]'
]);

function normalizePorts(ports) {
  const list = (Array.isArray(ports) ? ports : [ports])
    .map(value => parseInt(value, 10))
    .filter(value => Number.isInteger(value) && value > 0 && value < 65536);
  return [...new Set([DEFAULT_PROXY_PORT, ...list])];
}

/** True for a loopback URL on a port Danavam uses for its proxy. */
function isDanavamProxyUrl(value, ports = []) {
  if (typeof value !== 'string' || !value.trim()) return false;
  let url;
  try {
    url = new URL(value.trim());
  } catch {
    return false;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return false;
  if (!LOOPBACK_HOSTS.has(String(url.hostname).toLowerCase())) return false;
  const port = url.port
    ? parseInt(url.port, 10)
    : (url.protocol === 'https:' ? 443 : 80);
  return normalizePorts(ports).includes(port);
}

/** True for the current proxy token or the sentinel used by old releases. */
function isDanavamToken(value, token) {
  if (typeof value !== 'string' || !value) return false;
  const text = value.trim();
  if (!text) return false;
  if (text === LEGACY_AUTH_TOKEN) return true;
  return typeof token === 'string' && token.length > 0 && text === token;
}

/** Claude Code accepts short aliases and full Claude ids. */
function isClaudeModelName(value) {
  if (typeof value !== 'string') return false;
  const model = value.trim().toLowerCase();
  if (!model) return false;
  if (['sonnet', 'opus', 'haiku'].includes(model)) return true;
  return /^(?:anthropic\/)?claude[-.]/.test(model);
}

function hasValue(env, key) {
  return Object.prototype.hasOwnProperty.call(env, key) &&
    env[key] !== undefined && env[key] !== null && String(env[key]).trim() !== '';
}

/**
 * Return the environment variables in `env` that belong to Danavam mode and
 * must not reach a normal `claude` process.
 *
 * Only a Danavam context is considered: a loopback proxy URL or the Danavam
 * token. Outside that context nothing is removed, so a user who intentionally
 * uses another Anthropic-compatible gateway keeps their own variables.
 *
 * @param {Record<string, string|undefined>} env
 * @param {{ token?: string|null, ports?: number[] }} [options]
 * @returns {{ key: string, reason: string }[]}
 */
function danavamOwnedEnv(env, { token = null, ports = [] } = {}) {
  if (!env || typeof env !== 'object') return [];

  const baseIsDanavam = isDanavamProxyUrl(env[PROXY_URL_KEY], ports);
  const authIsDanavam = AUTH_KEYS.filter(key => isDanavamToken(env[key], token));
  const danavamContext = baseIsDanavam || authIsDanavam.length > 0;
  if (!danavamContext) return [];

  const reasons = new Map();
  if (baseIsDanavam) reasons.set(PROXY_URL_KEY, 'Danavam proxy URL');
  for (const key of authIsDanavam) reasons.set(key, 'Danavam proxy token');
  for (const key of DANAVAM_ONLY_KEYS) {
    if (danavamContext && hasValue(env, key)) reasons.set(key, 'set by Danavam mode');
  }
  for (const key of MODEL_KEYS) {
    if (!hasValue(env, key)) continue;
    if (!isClaudeModelName(env[key])) {
      reasons.set(key, 'non-Claude model set for Danavam mode');
    }
  }

  return CLAUDE_ENV_KEYS
    .filter(key => reasons.has(key))
    .map(key => ({ key, reason: reasons.get(key) }));
}

/**
 * Shallow-copy `env` without Danavam-owned variables.
 * @returns {{ env: Record<string, string|undefined>, removed: {key: string, reason: string}[] }}
 */
function stripDanavamEnv(env, options = {}) {
  const clean = { ...(env || {}) };
  const removed = danavamOwnedEnv(clean, options);
  for (const item of removed) delete clean[item.key];
  return { env: clean, removed };
}

function quotePowerShell(value) {
  return "'" + String(value).replace(/'/g, "''") + "'";
}

function windowsPowerShells() {
  return ['powershell.exe', 'pwsh.exe'];
}

/**
 * Read persisted Windows environment variables for one or more scopes in a
 * single PowerShell call. `[Environment]::GetEnvironmentVariable(name, scope)`
 * does not read the current process, which is exactly what we need to find
 * leftovers. One call is faster and avoids a half-read when one scope fails.
 *
 * @returns {{ supported: boolean, env: Record<string, Record<string,string>>, error: string|null }}
 */
function readWindowsEnvScopes(scopes = ['User'], {
  keys = CLAUDE_ENV_KEYS,
  execFileSyncImpl = execFileSync,
  platform = process.platform
} = {}) {
  const safeScopes = (Array.isArray(scopes) ? scopes : [scopes])
    .filter(scope => scope === 'User' || scope === 'Machine');
  const result = {};
  for (const scope of safeScopes) result[scope] = {};
  if (platform !== 'win32') return { supported: false, env: result, error: null };

  const names = keys.map(quotePowerShell).join(',');
  const scopeList = safeScopes.map(quotePowerShell).join(',');
  const script = `$keys=@(${names});$scopes=@(${scopeList});$o=[ordered]@{};` +
    'foreach($s in $scopes){$e=[ordered]@{};' +
    'foreach($k in $keys){$v=[Environment]::GetEnvironmentVariable($k,$s);' +
    "if($null -ne $v -and $v -ne ''){$e[$k]=$v}};$o[$s]=$e};" +
    '$o|ConvertTo-Json -Compress -Depth 4';

  let firstError = null;
  for (const exe of windowsPowerShells()) {
    try {
      const raw = execFileSyncImpl(exe, ['-NoProfile', '-NonInteractive', '-Command', script], {
        encoding: 'utf8',
        timeout: 20000,
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'ignore']
      });
      const text = String(raw || '').trim();
      const parsed = text ? JSON.parse(text) : {};
      for (const scope of safeScopes) {
        const values = parsed && typeof parsed === 'object' ? parsed[scope] : null;
        result[scope] = values && typeof values === 'object' && !Array.isArray(values) ? values : {};
      }
      return { supported: true, env: result, error: null };
    } catch (error) {
      if (!firstError) firstError = error;
    }
  }
  return {
    supported: true,
    env: result,
    error: firstError ? firstError.message : 'PowerShell not available'
  };
}

/**
 * Read persisted Windows environment variables for one scope.
 * @returns {{ supported: boolean, env: Record<string,string>, error: string|null }}
 */
function readWindowsEnv(scope = 'User', options = {}) {
  const safeScope = scope === 'Machine' ? 'Machine' : 'User';
  const all = readWindowsEnvScopes([safeScope], options);
  return { supported: all.supported, env: all.env[safeScope] || {}, error: all.error };
}

/**
 * Delete persisted Windows environment variables from one scope.
 * Only the fixed keys in this module are ever passed to PowerShell.
 */
function clearWindowsEnv(scope = 'User', keys = [], { execFileSyncImpl = execFileSync } = {}) {
  if (process.platform !== 'win32') return { ok: false, error: 'not Windows' };
  const safeScope = scope === 'Machine' ? 'Machine' : 'User';
  const unique = [...new Set(keys.filter(key => CLAUDE_ENV_KEYS.includes(key)))];
  if (unique.length === 0) return { ok: true, error: null };
  const script = unique
    .map(key => `[Environment]::SetEnvironmentVariable(${quotePowerShell(key)},$null,${quotePowerShell(safeScope)})`)
    .join(';');

  let lastError = null;
  for (const exe of windowsPowerShells()) {
    try {
      execFileSyncImpl(exe, ['-NoProfile', '-NonInteractive', '-Command', script], {
        encoding: 'utf8',
        timeout: 15000,
        windowsHide: true,
        stdio: ['ignore', 'ignore', 'ignore']
      });
      return { ok: true, error: null };
    } catch (error) {
      lastError = error;
    }
  }
  return { ok: false, error: lastError ? lastError.message : 'PowerShell not available' };
}

/**
 * Find Danavam variables persisted for new processes.
 * @returns {{ supported: boolean, user: {key:string,reason:string}[], machine: {key:string,reason:string}[], errors: string[] }}
 */
function readPersistentDanavamEnv({ platform = process.platform, token = null, ports = [] } = {}) {
  if (platform !== 'win32') {
    return { supported: false, user: [], machine: [], errors: [] };
  }
  const all = readWindowsEnvScopes(['User', 'Machine']);
  return {
    supported: true,
    user: danavamOwnedEnv(all.env.User || {}, { token, ports }),
    machine: danavamOwnedEnv(all.env.Machine || {}, { token, ports }),
    errors: all.error ? [all.error] : []
  };
}

/**
 * Remove Danavam variables from the Windows **User** environment. Machine
 * scope needs administrator rights, so it is reported, never edited.
 *
 * @returns {{ supported: boolean, removed: {key:string,reason:string}[], machineRemaining: {key:string,reason:string}[], error: string|null }}
 */
function clearPersistentDanavamEnv({ platform = process.platform, token = null, ports = [] } = {}) {
  if (platform !== 'win32') {
    return { supported: false, removed: [], machineRemaining: [], error: null };
  }
  const all = readWindowsEnvScopes(['User', 'Machine']);
  const userOwned = danavamOwnedEnv(all.env.User || {}, { token, ports });
  const machineOwned = danavamOwnedEnv(all.env.Machine || {}, { token, ports });

  let error = all.error;
  if (userOwned.length > 0) {
    const result = clearWindowsEnv('User', userOwned.map(item => item.key));
    if (!result.ok) error = result.error;
  }

  return {
    supported: true,
    removed: userOwned,
    machineRemaining: machineOwned,
    error
  };
}

module.exports = {
  DEFAULT_PROXY_PORT,
  LEGACY_AUTH_TOKEN,
  CLAUDE_ENV_KEYS,
  PROXY_URL_KEY,
  AUTH_KEYS,
  MODEL_KEYS,
  DANAVAM_ONLY_KEYS,
  isDanavamProxyUrl,
  isDanavamToken,
  isClaudeModelName,
  danavamOwnedEnv,
  stripDanavamEnv,
  readWindowsEnv,
  readWindowsEnvScopes,
  clearWindowsEnv,
  readPersistentDanavamEnv,
  clearPersistentDanavamEnv
};
