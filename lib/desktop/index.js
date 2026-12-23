/**
 * Freefall desktop automation adapter for Danavam.
 *
 * This adapter is Danavam's code and lives in Danavam's tree, so replacing or
 * re-cloning the Freefall checkout never deletes the integration. Freefall
 * itself stays a pure dependency: a source tree plus its virtualenv, found by
 * `freefallHome()`. Danavam's `proxy/smart-executor.js` loads this module
 * through one optional require and registers the `desktop.*` tools only when
 * Freefall is actually available. Remove the Freefall checkout (or set
 * DANAVAM_FREEFALL_DISABLED=1) and the 26 built-in tools stay exactly as they
 * were.
 *
 *   Python bridge   lib/desktop/bridge.py        (screen capture + direct input)
 *   Whole tasks     <freefall home>/.venv CLI    (its own vision agent)
 *
 * Freefall home lookup order:
 *   1. DANAVAM_FREEFALL_HOME
 *   2. <repo root>/freefall   (a sibling checkout next to lib/)
 *   3. ~/.danavam/freefall    (what `danavam freefall install` writes)
 *
 * Executable lookup order:
 *   1. DANAVAM_FREEFALL_PYTHON / DANAVAM_FREEFALL_BIN
 *   2. <freefall home>/.venv (Scripts on Windows, bin on POSIX)
 *   3. PATH
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawn, spawnSync } = require('child_process');

const IS_WIN = process.platform === 'win32';
const REPO_ROOT = path.resolve(__dirname, '..', '..');
// The bridge travels with the adapter, inside Danavam's own tree.
const BRIDGE = path.join(__dirname, 'bridge.py');
// Where a `danavam freefall install` puts the checkout when there is no
// sibling folder in the repo.
const INSTALL_DIRNAME = 'freefall';
const TASK_REGISTRY = path.join(os.tmpdir(), 'danavam-freefall-tasks.json');

const TOOL_NAMES = Object.freeze([
  'desktop.observe',
  'desktop.act',
  'desktop.task',
  'desktop.stop',
  'desktop.status'
]);

// MCP tool names Claude Code sees through lib/browser-mcp.js. Desktop tools
// are Full access only: the default/Safe tool list never includes them.
const MCP_TOOL_NAMES = Object.freeze({
  'desktop.observe': 'desktop_observe',
  'desktop.act': 'desktop_act',
  'desktop.task': 'desktop_task',
  'desktop.stop': 'desktop_stop',
  'desktop.status': 'desktop_status'
});
const MCP_PROMPT = 'Danavam desktop tools (Freefall) are available in Full access: ' +
  'observe the screen, act with mouse and keyboard, run a whole desktop task, stop running tasks and check desktop status. ' +
  'Use them for desktop apps the same way as browser tools.';

// Danavam already stores provider keys (for example ~/.claude/nvidia-key.txt
// through lib/keys.js). Reuse them for Freefall's child process when the
// variable is not already in the environment, so Freefall's [keys] config can
// use the same key without exporting secrets into the Windows environment.
const PROVIDER_ENV = Object.freeze([
  ['nvidia', 'NVIDIA_API_KEY'],
  ['groq', 'GROQ_API_KEY'],
  ['openrouter', 'OPENROUTER_API_KEY'],
  ['anthropic', 'ANTHROPIC_API_KEY'],
  ['openai', 'OPENAI_API_KEY']
]);

const BRIDGE_STDOUT_CAP = 40 * 1024 * 1024;
const TASK_OUTPUT_CAP = 200000;
const TASK_RESULT_CAP = 60000;
const DEFAULT_TASK_TIMEOUT_MS = 600000;
const MAX_TASK_TIMEOUT_MS = 600000;
const TASK_REGISTRY_MAX_AGE_MS = 6 * 60 * 60 * 1000;
const MAX_TYPED_SESSIONS = 64;
const MAX_TASK_RECORDS = 50;
// `desktop.status` answers even when display discovery is slow: the capture
// backend import and screen enumeration get their own short budget, and the
// configured pair is then read through the light `config` op.
const STATUS_DISPLAYS_TIMEOUT_MS = 5000;
const STATUS_PAIR_TIMEOUT_MS = 5000;

const str = (description, extra = {}) => ({ type: 'string', description, ...extra });
const num = (description) => ({ type: 'number', description });
const bool = (description) => ({ type: 'boolean', description });

const TOOL_DEFINITIONS = [
  {
    name: 'desktop.observe',
    description: 'Take a screenshot of the user\'s real computer screen (the desktop and every app on it, not just the browser). The image is returned for you to look at; optionally save the JPEG inside the working folder. Use desktop.observe to see the screen before desktop.act, and again after an action to check what happened.',
    parameters: {
      type: 'object',
      properties: {
        base64: bool('Return the screenshot image data with the result (default true)'),
        path: str('Optional path inside the working folder to save the JPEG to')
      }
    }
  },
  {
    name: 'desktop.act',
    description: 'Control the real desktop screen with mouse and keyboard commands, one command per line: move X Y, click X Y [left|right|middle] [xN], double X Y, drag X1 Y1 X2 Y2, scroll X Y DX DY, type "text", press KEY[+KEY], hold KEY, release KEY, hold mouse [left|right|middle], release mouse, wait MS. Risky targets (send, delete, pay, credentials, close or quit) are refused by the safety check; ask the user instead. The user must approve every desktop.act call before it runs.',
    parameters: {
      type: 'object',
      properties: {
        lines: {
          type: 'array',
          items: { type: 'string' },
          description: 'Freefall command lines, one action per string, e.g. ["click 400 300", "type \\"hello\\""]'
        }
      },
      required: ['lines']
    }
  },
  {
    name: 'desktop.task',
    description: 'Give a whole goal to Freefall\'s own desktop vision agent: it looks at the screen and clicks, types and scrolls until the goal is done (for example "open Notepad and type hello"). The user must approve before it starts, and the agent asks the user again, through Danavam, before anything Freefall calls risky (send, delete, pay, credentials). It needs a Freefall model provider (configured in Freefall or passed with provider/decider). Run it with mode "dry-run" first to see the plan without touching anything. The agent sees the whole screen and its input goes to whatever is in front, so tell the user to leave the screen alone during a live run. Use desktop.observe and desktop.act for short single steps instead.',
    parameters: {
      type: 'object',
      properties: {
        task: str('One clear goal for the desktop agent'),
        mode: str('dry-run (plan only, nothing is touched; the default when dryRun is true), drive (full control of the screen), guide (the agent explains and points, never acts)', { enum: ['dry-run', 'drive', 'guide'] }),
        provider: str('Optional Freefall provider spec, e.g. openai:gpt-4o-mini or anthropic:claude-sonnet-4-5'),
        decider: str('Optional Freefall decider model spec, e.g. local or openai:gpt-4o-mini'),
        maxTurns: num('Optional maximum turns for the agent'),
        dryRun: bool('Plan only: let the agent look and decide, but never touch the mouse or keyboard'),
        timeoutMs: num('Optional time limit in milliseconds (default 600000)')
      },
      required: ['task']
    }
  },
  {
    name: 'desktop.stop',
    description: 'Stop running desktop.task jobs. Stops the current Danavam session\'s jobs, or every Freefall desktop task when all is true.',
    parameters: {
      type: 'object',
      properties: {
        all: bool('Stop every running desktop task, not only this session\'s'),
        taskId: str('Optional id of one desktop.task to stop')
      }
    }
  },
  {
    name: 'desktop.status',
    description: 'Check whether Freefall desktop automation is ready: version, screen displays, cursor position, configured provider and running desktop tasks.',
    parameters: { type: 'object', properties: {} }
  }
];

function displayName(spec) {
  const text = String(spec || '').trim();
  if (!text) return '';
  if (text.startsWith('~')) return path.join(os.homedir(), text.slice(1));
  return text;
}

function isFile(file) {
  try { return fs.statSync(file).isFile(); } catch { return false; }
}

function pathValue(env) {
  const key = Object.keys(env).find(name => name.toLowerCase() === 'path');
  return key ? String(env[key] || '') : '';
}

function pathExtensions(env) {
  if (!IS_WIN) return [''];
  const raw = String(env.PATHEXT || '.COM;.EXE;.BAT;.CMD');
  // Never hand model text to cmd.exe by running a .cmd/.bat wrapper.
  return raw.split(';')
    .map(ext => ext.trim().toLowerCase())
    .filter(ext => ext && ext !== '.bat' && ext !== '.cmd' && ext !== '.vbs' && ext !== '.js' && ext !== '.ps1')
    .map(ext => ext.startsWith('.') ? ext : '.' + ext);
}

function hasPathSeparator(value) {
  return value.includes('/') || value.includes('\\') || path.isAbsolute(value);
}

/** Resolve an executable path or a command name on PATH. */
function resolveExecutable(spec, env = process.env) {
  const raw = displayName(spec);
  if (!raw) return null;
  const extensions = pathExtensions(env);
  const candidatesFor = (base) => {
    if (!IS_WIN || path.extname(base)) return [base];
    return [base, ...extensions.map(ext => base + ext)];
  };
  if (hasPathSeparator(raw) || path.isAbsolute(raw)) {
    const base = path.resolve(raw);
    for (const candidate of candidatesFor(base)) if (isFile(candidate)) return candidate;
    return null;
  }
  for (const dir of pathValue(env).split(path.delimiter)) {
    if (!dir) continue;
    const base = path.join(dir.replace(/^"|"$/g, ''), raw);
    for (const candidate of candidatesFor(base)) if (isFile(candidate)) return candidate;
  }
  return null;
}

/**
 * Where the Freefall checkout lives. DANAVAM_FREEFALL_HOME wins, then a
 * sibling `freefall/` folder in the repo (the development layout), then
 * `~/.danavam/freefall` (what `danavam freefall install` writes). The first
 * folder that looks like a Freefall source tree is used; otherwise the first
 * candidate is returned so the reason names a concrete path.
 */
function freefallHome(env = process.env, { rootDir = REPO_ROOT } = {}) {
  const candidates = [];
  const configured = typeof env.DANAVAM_FREEFALL_HOME === 'string' ? env.DANAVAM_FREEFALL_HOME.trim() : '';
  if (configured) candidates.push(displayName(configured));
  candidates.push(path.join(rootDir, INSTALL_DIRNAME));
  let home = env.DANAVAM_HOME;
  if (!home) {
    const userHome = env.HOME || env.USERPROFILE;
    if (userHome) home = path.join(userHome, '.danavam');
  }
  if (home) candidates.push(path.join(home, INSTALL_DIRNAME));
  for (const dir of candidates) {
    if (isFile(path.join(dir, 'src', 'freefall', '__init__.py'))) return dir;
  }
  // Nothing is installed. Name the folder `danavam freefall install` writes to
  // rather than the first candidate: for a package installed from npm that is
  // a `freefall/` folder inside node_modules, and a reason naming it reads as
  // an instruction to clone Freefall there, which is not how this works. An
  // explicit DANAVAM_FREEFALL_HOME still wins, because the user chose it.
  if (configured) return candidates[0];
  return candidates[candidates.length - 1];
}

function readVersion(sourceDir) {
  try {
    const init = fs.readFileSync(path.join(sourceDir, 'src', 'freefall', '__init__.py'), 'utf8');
    const match = init.match(/^\s*__version__\s*=\s*["']([^"']+)["']/m);
    if (match) return match[1];
  } catch { /* source tree not present (e.g. installed from a wheel) */ }
  return null;
}

/**
 * Platforms where Freefall can really move the mouse and press keys.
 *
 * Freefall injects input through pywin32 on Windows and Quartz (pyobjc) on
 * macOS; its Python package declares pyobjc for darwin only and ships no Linux
 * input backend, so a live step on Linux fails deep inside Python with an
 * import error long after the user has approved it. Screen capture (mss) does
 * work there, so `desktop.observe` and the "dry-run" and "guide" modes stay
 * available and only the input is refused — with a reason a person can read.
 */
const INPUT_PLATFORMS = Object.freeze(['win32', 'darwin']);

function inputSupported(platform = process.platform) {
  return INPUT_PLATFORMS.includes(platform);
}

function requireInputSupport(what) {
  if (inputSupported()) return;
  const error = new Error(
    `${what} needs Windows or macOS: Freefall has no keyboard and mouse backend for ${process.platform}. ` +
    'desktop.observe and desktop.task with mode "dry-run" or "guide" still work on this machine.'
  );
  error.code = 'FREEFALL_INPUT_UNSUPPORTED';
  throw error;
}

function isDisabled(env = process.env) {
  const value = String(env.DANAVAM_FREEFALL_DISABLED ?? '').trim().toLowerCase();
  return ['1', 'true', 'yes', 'on'].includes(value);
}

/**
 * Cheap, synchronous check of the local Freefall installation. Never spawns
 * anything; version comes from the local source tree when present.
 */
function probe(env = process.env, { rootDir = REPO_ROOT } = {}) {
  const sourceDir = freefallHome(env, { rootDir });
  const version = readVersion(sourceDir);
  const base = {
    disabled: false,
    version,
    python: null,
    bin: null,
    bridge: BRIDGE,
    source: sourceDir,
    platform: process.platform,
    inputSupported: inputSupported()
  };
  if (isDisabled(env)) {
    return { ...base, available: false, disabled: true, reason: 'Freefall desktop automation is disabled (DANAVAM_FREEFALL_DISABLED).' };
  }

  const venvDir = path.join(sourceDir, '.venv');
  const venvPython = IS_WIN ? path.join(venvDir, 'Scripts', 'python.exe') : path.join(venvDir, 'bin', 'python');
  const venvBin = IS_WIN ? path.join(venvDir, 'Scripts', 'freefall.exe') : path.join(venvDir, 'bin', 'freefall');

  let reason = null;
  let python = null;
  if (env.DANAVAM_FREEFALL_PYTHON) {
    python = resolveExecutable(env.DANAVAM_FREEFALL_PYTHON, env);
    if (!python) reason = `DANAVAM_FREEFALL_PYTHON does not point to an executable: ${env.DANAVAM_FREEFALL_PYTHON}`;
  }
  if (!python && !reason) {
    if (isFile(venvPython)) python = venvPython;
    else if (isFile(venvBin)) python = resolveExecutable(IS_WIN ? 'python' : 'python3', env);
  }
  // On macOS and Linux `python` can still be Python 2, so `python3` is asked
  // for first; on Windows the launcher installs `python` and there is no
  // `python3` on PATH by default, so that order is reversed.
  if (!python && !reason) {
    python = IS_WIN
      ? (resolveExecutable('python', env) || resolveExecutable('python3', env))
      : (resolveExecutable('python3', env) || resolveExecutable('python', env));
  }

  let bin = null;
  if (env.DANAVAM_FREEFALL_BIN) {
    bin = resolveExecutable(env.DANAVAM_FREEFALL_BIN, env);
    if (!bin) reason = reason || `DANAVAM_FREEFALL_BIN does not point to an executable: ${env.DANAVAM_FREEFALL_BIN}`;
  }
  if (!bin && !reason) {
    if (isFile(venvBin)) bin = venvBin;
    else bin = resolveExecutable(IS_WIN ? 'freefall.exe' : 'freefall', env) || resolveExecutable('freefall', env);
  }

  if (!reason && !python) reason = `Python 3.11+ for Freefall was not found (expected ${path.join(sourceDir, '.venv')} or python on PATH). Run: danavam freefall install`;
  if (!reason && !bin) reason = `The Freefall CLI was not found (expected ${path.join(sourceDir, '.venv')} or freefall on PATH). Run: danavam freefall install`;
  if (!reason && !isFile(BRIDGE)) reason = `The Freefall bridge file ${BRIDGE} is missing.`;

  const available = !reason;
  return { ...base, python, bin, available, reason: available ? null : reason };
}

function isAvailable(env = process.env) {
  return probe(env).available;
}

function requireAvailable(env = process.env) {
  const info = probe(env);
  if (!info.available) {
    const error = new Error(`Freefall desktop automation is not available: ${info.reason || 'unknown reason'}`);
    error.code = 'FREEFALL_UNAVAILABLE';
    throw error;
  }
  return info;
}

function childEnv(extra = {}) {
  const env = { ...process.env, ...(extra || {}) };
  try {
    const keys = require('../keys');
    const home = env.HOME || env.USERPROFILE || undefined;
    for (const [provider, name] of PROVIDER_ENV) {
      if (env[name]) continue;
      const value = keys.readKey(provider, { env, home });
      if (value) env[name] = value;
    }
  } catch { /* keys module unavailable: Freefall still reads its own env vars */ }
  return {
    ...env,
    PYTHONIOENCODING: 'utf-8',
    PYTHONUTF8: '1'
  };
}

/** Kill a process and its children. Best effort, synchronous. */
function killPidTree(pid) {
  if (!pid) return false;
  if (IS_WIN) {
    try {
      const res = spawnSync('taskkill', ['/pid', String(pid), '/T', '/F'], { windowsHide: true, timeout: 5000 });
      return res.status === 0;
    } catch { return false; }
  }
  let killed = false;
  for (const signal of ['SIGTERM', 'SIGKILL']) {
    try { process.kill(-pid, signal); killed = true; break; } catch { /* not a group leader */ }
  }
  try { process.kill(pid, 'SIGKILL'); killed = true; } catch { /* already gone */ }
  return killed;
}

function isPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error && error.code === 'EPERM';
  }
}

function pushCapped(current, chunk, cap) {
  const next = current + chunk;
  return next.length > cap ? next.slice(next.length - cap) : next;
}

function stripAnsi(text) {
  return String(text || '').replace(/\u001b\[[0-9;?]*[ -/]*[@-~]/g, '');
}

function truncateText(text, cap) {
  const value = String(text || '');
  if (value.length <= cap) return value;
  return `[truncated ${value.length - cap} chars]\n` + value.slice(value.length - cap);
}

/** Run the one-shot Python bridge. */
function runBridge(request, info, { timeoutMs = 30000, env = process.env } = {}) {
  return new Promise((resolve, reject) => {
    let child;
    try {
      child = spawn(info.python, [info.bridge || BRIDGE], {
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true,
        env: childEnv(env)
      });
    } catch (error) {
      reject(new Error(`Could not start the Freefall bridge: ${error.message}`));
      return;
    }
    let stdout = '';
    let stderr = '';
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      killPidTree(child.pid);
      try { child.kill(); } catch { /* ignore */ }
      reject(new Error(`Freefall bridge timed out after ${timeoutMs}ms`));
    }, timeoutMs);
    if (typeof timer.unref === 'function') timer.unref();

    child.stdout.on('data', chunk => { if (stdout.length < BRIDGE_STDOUT_CAP) stdout += chunk.toString('utf8'); });
    child.stderr.on('data', chunk => { stderr = pushCapped(stderr, chunk.toString('utf8'), 8000); });
    child.on('error', error => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(new Error(`Could not start the Freefall bridge: ${error.message}`));
    });
    child.on('close', () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      const text = stdout.trim();
      let parsed = null;
      try { parsed = JSON.parse(text); } catch {
        const lines = text.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
        for (let i = lines.length - 1; i >= 0 && !parsed; i--) {
          try { parsed = JSON.parse(lines[i]); } catch { /* keep looking */ }
        }
      }
      if (!parsed || typeof parsed !== 'object') {
        reject(new Error(`Freefall bridge returned no JSON${stderr.trim() ? ': ' + truncateText(stderr.trim(), 1500) : ''}`));
        return;
      }
      resolve(parsed);
    });
    child.stdin.on('error', () => { /* child may exit before reading */ });
    child.stdin.end(JSON.stringify(request));
  });
}

// ---------------------------------------------------------------------------
// Task registry (lets `danavam freefall stop` stop a task from another process)
// ---------------------------------------------------------------------------

function readRegistryRaw() {
  try {
    const data = JSON.parse(fs.readFileSync(TASK_REGISTRY, 'utf8'));
    return Array.isArray(data) ? data.filter(entry => entry && typeof entry === 'object') : [];
  } catch { return []; }
}

function pruneRegistry(entries) {
  const now = Date.now();
  return entries.filter(entry => {
    const pid = Number(entry.pid);
    if (!Number.isInteger(pid) || pid <= 0) return false;
    if (now - Number(entry.startedAt || 0) > TASK_REGISTRY_MAX_AGE_MS) return false;
    return isPidAlive(pid);
  });
}

function writeRegistry(entries) {
  try {
    fs.writeFileSync(TASK_REGISTRY, JSON.stringify(pruneRegistry(entries).slice(-MAX_TASK_RECORDS)), 'utf8');
  } catch { /* best effort: the registry is only for cross-process stop */ }
}

function addRegistryEntry(entry) {
  const entries = pruneRegistry(readRegistryRaw()).filter(item => item.taskId !== entry.taskId);
  entries.push(entry);
  writeRegistry(entries);
}

function removeRegistryEntry(taskId) {
  if (!taskId) return;
  const entries = readRegistryRaw().filter(item => item.taskId !== taskId);
  writeRegistry(entries);
}

function listRegistry() {
  return pruneRegistry(readRegistryRaw());
}

function killRecordedTasks({ taskId = null, skipPids = new Set() } = {}) {
  const entries = pruneRegistry(readRegistryRaw());
  let stopped = 0;
  const remaining = [];
  for (const entry of entries) {
    if (taskId && entry.taskId !== taskId) { remaining.push(entry); continue; }
    const pid = Number(entry.pid);
    if (skipPids.has(pid)) continue;
    if (isPidAlive(pid)) {
      killPidTree(pid);
      stopped++;
    }
  }
  writeRegistry(remaining);
  return stopped;
}

// ---------------------------------------------------------------------------
// In-process state: running tasks and safety line state per session
// ---------------------------------------------------------------------------

const runningTasks = new Map();
const typedLineState = new Map();
let exitHookInstalled = false;

function installExitHook() {
  if (exitHookInstalled) return;
  exitHookInstalled = true;
  process.once('exit', () => {
    for (const record of runningTasks.values()) {
      try { killPidTree(record.pid); } catch { /* best effort */ }
      removeRegistryEntry(record.taskId);
    }
  });
}

function getTypedState(sessionId) {
  const state = typedLineState.get(sessionId) || { typedLine: '', typedOverflow: false };
  if (typedLineState.has(sessionId)) {
    typedLineState.delete(sessionId);
    typedLineState.set(sessionId, state);
  }
  return state;
}

function setTypedState(sessionId, state) {
  typedLineState.delete(sessionId);
  typedLineState.set(sessionId, state);
  while (typedLineState.size > MAX_TYPED_SESSIONS) {
    const oldest = typedLineState.keys().next().value;
    typedLineState.delete(oldest);
  }
}

function runningList() {
  const inProcess = [...runningTasks.values()].map(record => ({
    taskId: record.taskId,
    sessionId: record.sessionId,
    task: record.task,
    pid: record.pid,
    startedAt: record.startedAt,
    dryRun: record.dryRun
  }));
  const sessions = [...runningSessions.values()].map(record => ({
    taskId: record.taskId,
    sessionId: record.sessionId,
    task: record.task,
    pid: null,
    startedAt: record.startedAt,
    dryRun: record.mode === 'dry-run',
    path: 'session',
    mode: record.mode,
    app: record.app
  }));
  const seen = new Set(inProcess.map(item => item.pid));
  const recorded = listRegistry()
    .filter(entry => !seen.has(Number(entry.pid)))
    .map(entry => ({
      taskId: entry.taskId,
      sessionId: entry.sessionId,
      task: entry.task,
      pid: Number(entry.pid),
      startedAt: entry.startedAt,
      dryRun: Boolean(entry.dryRun),
      external: true
    }));
  return [...sessions, ...inProcess, ...recorded];
}

/** Stop live v1 sessions. Returns how many were stopped. */
function stopSessions({ taskId = null, sessionId = null, all = false } = {}) {
  let stopped = 0;
  for (const [id, record] of [...runningSessions]) {
    if (taskId && id !== taskId) continue;
    if (!taskId && !all && sessionId && record.sessionId !== sessionId) continue;
    runningSessions.delete(id);
    try { record.session.stop('stopped by the user'); } catch { /* best effort */ }
    stopped++;
  }
  return stopped;
}

// ---------------------------------------------------------------------------
// Tool operations
// ---------------------------------------------------------------------------

function resolveSafeSavePath(relativePath, workingDir) {
  const root = path.resolve(workingDir || process.cwd());
  const target = path.resolve(root, String(relativePath));
  const rel = path.relative(root, target);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) {
    const error = new Error(`Path is outside the working directory: ${relativePath}`);
    error.securityBlock = true;
    throw error;
  }
  return target;
}

async function observe(params = {}, context = {}) {
  const info = requireAvailable();
  const res = await runBridge({ op: 'observe' }, info, { timeoutMs: 60000 });
  if (!res.ok) throw new Error(`Freefall desktop.observe failed: ${res.error || 'screen capture failed'}`);
  const buffer = Buffer.from(String(res.jpeg || ''), 'base64');
  if (!buffer.length) throw new Error('Freefall desktop.observe returned an empty image');
  let savedPath = null;
  const saveTarget = context.savePath || (params.path ? resolveSafeSavePath(params.path, context.workingDir) : null);
  if (saveTarget) {
    fs.mkdirSync(path.dirname(saveTarget), { recursive: true });
    fs.writeFileSync(saveTarget, buffer);
    savedPath = saveTarget;
  }
  const result = {
    path: savedPath,
    size: buffer.length,
    type: 'jpeg',
    width: Number(res.width) || null,
    height: Number(res.height) || null,
    display: res.display || null,
    backend: res.backend || null
  };
  if (params.base64 !== false) {
    result.base64 = `data:${res.mime || 'image/jpeg'};base64,${res.jpeg}`;
  }
  return result;
}

async function act(params = {}, context = {}) {
  // The platform check comes first on purpose: on a machine with no input
  // backend, "install Freefall" is the wrong advice, because installing it
  // would not make the mouse move either.
  requireInputSupport('desktop.act');
  const info = requireAvailable();
  let lines = params.lines;
  if (typeof lines === 'string') lines = lines.split(/\r?\n/);
  if (!Array.isArray(lines) || !lines.every(line => typeof line === 'string')) {
    throw new Error('lines must be a list of Freefall command strings');
  }
  lines = lines.map(line => line.trim()).filter(Boolean);
  if (!lines.length) throw new Error('need at least one command line');
  if (lines.some(line => /[\r\n]/.test(line))) throw new Error('each command line must be a single line');
  const sessionId = context.sessionId || 'default';
  const state = getTypedState(sessionId);
  const res = await runBridge({
    op: 'act',
    lines,
    typed_line: state.typedLine,
    typed_overflow: state.typedOverflow
  }, info, { timeoutMs: 55000 });
  if (typeof res.typed_line === 'string') {
    setTypedState(sessionId, { typedLine: res.typed_line, typedOverflow: Boolean(res.typed_overflow) });
  }
  if (!res.ok) {
    const results = Array.isArray(res.results) ? res.results : [];
    const failed = results.find(item => item && item.status && item.status !== 'ok');
    if (res.denied) {
      const error = new Error(
        `Freefall safety check refused this desktop action: ${failed?.reason || 'refused'}. ` +
        'Do not retry it or work around it; tell the user what you wanted to do and ask them.'
      );
      error.securityBlock = true;
      error.denied = true;
      error.results = results;
      throw error;
    }
    const reason = res.error || failed?.reason || 'desktop action failed';
    const error = new Error(`Freefall desktop.act failed: ${reason}`);
    error.results = results;
    throw error;
  }
  return {
    ok: true,
    results: Array.isArray(res.results) ? res.results : [],
    frame: res.frame || null,
    backend: res.backend || null,
    display: res.display || null
  };
}

function parseTaskOutput(output) {
  const text = stripAnsi(output);
  const resultLine = text.match(/^\s*(?:\[[^\]]*\]\s*)?result:\s*(.+)$/m);
  const taskLine = text.match(/^\s*(?:\[[^\]]*\]\s*)?task:\s*(.+)$/m);
  const turns = text.match(/after (\d+) turn/);
  const commands = text.match(/(\d+) command/);
  let status = null;
  let summary = '';
  if (resultLine) {
    const value = resultLine[1].trim();
    const statusMatch = value.match(/^(\w+)/);
    status = statusMatch ? statusMatch[1] : null;
    const summaryMatch = value.match(/^(\w+)(?: after \d+ turn\(s\), \d+ command\(s\))?(?:[:;]\s*(.*))?$/);
    summary = summaryMatch && summaryMatch[2] ? summaryMatch[2].trim() : '';
  }
  if (!summary) {
    const noted = text.match(/^\s*(?:\[[^\]]*\]\s*)?why:\s*(.+)$/m);
    if (noted) summary = noted[1].trim();
  }
  return {
    status,
    summary: summary.slice(0, 2000),
    task: taskLine ? taskLine[1].trim() : null,
    turns: turns ? Number(turns[1]) : null,
    commands: commands ? Number(commands[1]) : null
  };
}

/**
 * Which path `desktop.task` should take. The v1 session is the real one: it
 * carries confirmations back to the user, streams progress, and can bind to a
 * single app. The old one-shot CLI stays as a fallback for a machine where the
 * session cannot start, and can be forced with DANAVAM_FREEFALL_SESSION=0.
 */
function sessionPathEnabled(env = process.env) {
  const value = String(env.DANAVAM_FREEFALL_SESSION ?? '').trim().toLowerCase();
  if (['0', 'false', 'no', 'off'].includes(value)) return false;
  // Node's built-in WebSocket client is what talks to the brain.
  return typeof WebSocket === 'function';
}

/** The v1 mode for the parameters a caller gave. */
function resolveMode(params = {}) {
  const { MODES } = require('./session');
  const asked = typeof params.mode === 'string' ? params.mode.trim() : '';
  if (MODES.includes(asked)) return asked;
  if (params.dryRun === true) return 'dry-run';
  return 'drive';
}

// Live v1 sessions, so desktop.stop and a session teardown can end them.
const runningSessions = new Map();

/**
 * The newest frame from the live v1 session for a caller's session id, so the
 * Command Center can show the pixels the brain is already seeing instead of
 * spawning a fresh capture process on every poll. Null when no frame exists.
 */
function latestFrameFrom(records, sessionId) {
  const wanted = String(sessionId || '');
  if (!wanted) return null;
  let best = null;
  for (const record of records) {
    if (!record || record.sessionId !== wanted || !record.session || typeof record.session.latestFrame !== 'function') continue;
    const frame = record.session.latestFrame();
    if (!frame || !frame.buffer || !Number.isFinite(Number(frame.at))) continue;
    if (!best || Number(frame.at) > Number(best.at)) best = frame;
  }
  return best;
}

function latestFrame(sessionId) {
  return latestFrameFrom(runningSessions.values(), sessionId);
}

/**
 * Run a whole goal as a Freefall v1 session: Danavam is the client, so a
 * `confirm.request` becomes a real Danavam approval instead of the silent
 * refusal the one-shot CLI produced, and progress arrives as events.
 */
async function sessionTask(params, context, info) {
  const { DesktopSession } = require('./session');
  const taskText = String(params.task || '').trim();
  const mode = resolveMode(params);
  const sessionId = context.sessionId || 'default';
  const taskId = `fs_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
  const timeoutMs = Math.min(
    Math.max(Math.round(Number(params.timeoutMs) || DEFAULT_TASK_TIMEOUT_MS), 10000),
    MAX_TASK_TIMEOUT_MS
  );
  const onEvent = typeof context.onDesktopEvent === 'function' ? context.onDesktopEvent : null;
  // Mid-task confirmations. Without a handler every one is refused, which is
  // the safe default and exactly what a caller with no user present wants.
  const approvalHandler = typeof context.confirmHandler === 'function' ? context.confirmHandler : null;

  const session = new DesktopSession({
    info,
    mode,
    provider: params.provider ? String(params.provider).trim() : null,
    decider: params.decider ? String(params.decider).trim() : null,
    fps: params.fps,
    sessionId,
    workingDir: context.workingDir || process.cwd(),
    childEnv: childEnv(context.env),
    approvalHandler
  });
  if (onEvent) session.on('event', event => { try { onEvent({ ...event, taskId }); } catch { /* a listener must not break the task */ } });
  runningSessions.set(taskId, { taskId, sessionId, session, task: taskText.slice(0, 200), mode, app: null, startedAt: Date.now() });
  installExitHook();

  const startedAt = Date.now();
  try {
    await session.start();
    const result = await session.runTask(taskText, { timeoutMs });
    return {
      ok: result.ok,
      status: result.status,
      code: result.code || null,
      summary: result.summary,
      taskId,
      path: 'session',
      mode,
      dryRun: mode === 'dry-run',
      task: taskText,
      provider: params.provider || null,
      decider: params.decider || null,
      turns: result.turns,
      commands: result.commands,
      frames: result.frames,
      notes: result.notes,
      approvals: result.events.filter(event => event.type === 'approval').map(event => ({
        summary: event.summary,
        approved: event.approved,
        reason: event.reason
      })),
      durationMs: result.durationMs
    };
  } catch (error) {
    const failure = new Error(`Freefall desktop session failed: ${error.message}`);
    failure.sessionPath = true;
    failure.durationMs = Date.now() - startedAt;
    throw failure;
  } finally {
    runningSessions.delete(taskId);
    try { await session.stop('the desktop task ended'); } catch { /* best effort */ }
  }
}

function task(params = {}, context = {}) {
  // Only "drive" sends real input. Refuse it before the availability check,
  // because on a platform with no input backend "install Freefall" is the
  // wrong advice: installing it would not make the mouse move either.
  if (resolveMode(params) === 'drive') requireInputSupport('desktop.task in drive mode');
  const info = requireAvailable();
  const taskText = typeof params.task === 'string' ? params.task.trim() : '';
  if (!taskText) throw new Error('task is required');
  if (sessionPathEnabled(context.env || process.env)) {
    return sessionTask(params, context, info).catch(error => {
      // A machine where the session cannot start still gets the old path, but
      // the caller is told which one ran and why.
      if (!error || !error.sessionPath) throw error;
      // Guide mode has no one-shot equivalent, so there is nothing to fall
      // back to: the caller is told the session failed instead.
      if (params.mode === 'guide') throw error;
      return cliTask(params, context, info, { fellBackFrom: error.message });
    });
  }
  return cliTask(params, context, info, {});
}

/**
 * The original one-shot path: `freefall run --live --yes-live`. Kept as a
 * fallback. It cannot ask the user anything mid-task (Freefall asks on a
 * terminal that is not attached, so a risky step is refused without the user
 * ever seeing it) and it reports nothing until it exits.
 */
function cliTask(params = {}, context = {}, info = requireAvailable(), { fellBackFrom = null } = {}) {
  const taskText = typeof params.task === 'string' ? params.task.trim() : '';
  const dryRun = params.dryRun === true || params.mode === 'dry-run';
  const args = ['run', '--quiet'];
  if (dryRun) args.push('--dry-run');
  else args.push('--live', '--yes-live');
  if (params.provider) args.push('--provider=' + String(params.provider).trim());
  if (params.decider) args.push('--decider=' + String(params.decider).trim());
  if (params.maxTurns !== undefined && params.maxTurns !== null && params.maxTurns !== '') {
    const turns = Number(params.maxTurns);
    if (!Number.isInteger(turns) || turns < 1) throw new Error('maxTurns must be a positive integer');
    args.push('--max-turns=' + String(Math.min(turns, 100)));
  }
  args.push('--text=' + taskText);
  const timeoutMs = Math.min(
    Math.max(Math.round(Number(params.timeoutMs) || DEFAULT_TASK_TIMEOUT_MS), 10000),
    MAX_TASK_TIMEOUT_MS
  );
  const sessionId = context.sessionId || 'default';
  const workingDir = context.workingDir || process.cwd();
  const taskId = `ft_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;

  return new Promise((resolve, reject) => {
    let child;
    try {
      child = spawn(info.bin, args, {
        cwd: workingDir,
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
        env: childEnv(context.env)
      });
    } catch (error) {
      reject(new Error(`Could not start Freefall: ${error.message}`));
      return;
    }
    installExitHook();
    const startedAt = Date.now();
    const record = {
      taskId,
      sessionId,
      task: taskText.slice(0, 200),
      dryRun,
      child,
      pid: child.pid,
      startedAt,
      stopped: false,
      stop() {
        if (record.stopped) return;
        record.stopped = true;
        killPidTree(record.pid);
        removeRegistryEntry(taskId);
      }
    };
    runningTasks.set(taskId, record);
    if (child.pid) {
      addRegistryEntry({
        taskId,
        pid: child.pid,
        sessionId,
        task: taskText.slice(0, 200),
        dryRun,
        startedAt
      });
    }

    let stdout = '';
    let stderr = '';
    let timedOut = false;
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      timedOut = true;
      record.stop();
    }, timeoutMs);
    if (typeof timer.unref === 'function') timer.unref();

    const cleanup = () => {
      clearTimeout(timer);
      runningTasks.delete(taskId);
      removeRegistryEntry(taskId);
    };

    child.stdout.on('data', chunk => { stdout = pushCapped(stdout, chunk.toString('utf8'), TASK_OUTPUT_CAP); });
    child.stderr.on('data', chunk => { stderr = pushCapped(stderr, chunk.toString('utf8'), TASK_OUTPUT_CAP); });
    child.on('error', error => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(new Error(`Could not start Freefall: ${error.message}`));
    });
    child.on('close', (code, signal) => {
      if (settled) return;
      settled = true;
      cleanup();
      const parsed = parseTaskOutput(stdout || stderr);
      const rawOutput = stripAnsi([stdout, stderr].filter(Boolean).join('\n'));
      const output = truncateText(rawOutput, TASK_RESULT_CAP);
      const durationMs = Date.now() - startedAt;
      if (record.stopped && !timedOut) {
        resolve({
          ok: false,
          stopped: true,
          status: 'stopped',
          summary: 'Desktop task stopped by the user.',
          exitCode: code,
          signal: signal || null,
          taskId,
          dryRun,
          task: taskText,
          output,
          durationMs
        });
        return;
      }
      if (timedOut) {
        resolve({
          ok: false,
          timedOut: true,
          status: 'timeout',
          summary: `Desktop task timed out after ${timeoutMs}ms.`,
          exitCode: code,
          signal: signal || null,
          taskId,
          dryRun,
          task: taskText,
          output,
          durationMs
        });
        return;
      }
      const ok = code === 0;
      const firstErrorLine = stripAnsi(stderr || stdout).split(/\r?\n/).map(line => line.trim()).find(Boolean) || '';
      resolve({
        ok,
        path: 'cli',
        fellBackFrom,
        status: parsed.status || (ok ? 'done' : 'failed'),
        summary: parsed.summary || (ok ? 'Desktop task finished.' : (firstErrorLine.slice(0, 500) || `Freefall exited with code ${code}`)),
        exitCode: code,
        signal: signal || null,
        taskId,
        dryRun,
        task: taskText,
        provider: params.provider || null,
        decider: params.decider || null,
        turns: parsed.turns,
        commands: parsed.commands,
        output,
        durationMs
      });
    });
  });
}

function stop(params = {}, context = {}) {
  const all = params.all === true;
  const taskId = typeof params.taskId === 'string' && params.taskId.trim() ? params.taskId.trim() : null;
  const sessionId = context.sessionId || 'default';
  let stopped = 0;
  const skipPids = new Set();
  for (const [id, record] of [...runningTasks]) {
    if (taskId && id !== taskId) continue;
    if (!taskId && !all && record.sessionId !== sessionId) continue;
    skipPids.add(record.pid);
    record.stop();
    stopped++;
  }
  stopped += stopSessions({ taskId, sessionId, all });
  if (all) stopped += killRecordedTasks({ taskId, skipPids });
  return { ok: true, stopped };
}

function stopTasks(sessionId) {
  let stopped = stopSessions({ sessionId });
  for (const record of [...runningTasks.values()]) {
    if (record.sessionId !== sessionId) continue;
    record.stop();
    stopped++;
  }
  return stopped;
}

function stopAllTasks() {
  let stopped = stopSessions({ all: true });
  for (const record of [...runningTasks.values()]) {
    record.stop();
    stopped++;
  }
  return stopped;
}

async function status({ displaysTimeoutMs = STATUS_DISPLAYS_TIMEOUT_MS, env = process.env, runInfo = runBridge } = {}) {
  const info = probe(env);
  const result = {
    available: info.available,
    version: info.version,
    reason: info.reason,
    platform: process.platform,
    python: info.python,
    bin: info.bin,
    bridge: info.bridge,
    provider: null,
    decider: null,
    displays: [],
    cursor: null,
    // Display discovery imports Freefall's capture backend and enumerates
    // screens. It is the slow half of the old `info` call, so it has its own
    // budget and a failure here no longer hides the rest of the answer.
    displaysError: null,
    // Which path desktop.task takes: the v1 session (confirmations reach the
    // user, live progress, app scoping) or the old one-shot CLI.
    taskPath: sessionPathEnabled() ? 'session' : 'cli',
    // Whether this machine can move the mouse and press keys at all. On a
    // platform Freefall has no input backend for, only looking works.
    inputSupported: info.inputSupported,
    // Only the modes this client can honestly run. `background` needs a
    // session bound to one app, which the bridge cannot promise yet, and
    // `drive` needs real input.
    modes: (sessionPathEnabled() ? ['dry-run', 'drive', 'guide'] : ['dry-run', 'drive'])
      .filter(mode => mode !== 'drive' || info.inputSupported),
    error: null
  };
  if (info.available) {
    let answered = false;
    try {
      const res = await runInfo({ op: 'info' }, info, { timeoutMs: displaysTimeoutMs, env });
      if (res && res.ok) {
        answered = true;
        result.version = res.version || result.version;
        result.platform = res.platform || result.platform;
        result.python = res.python || result.python;
        result.provider = res.provider || null;
        result.decider = res.decider || null;
        result.displays = Array.isArray(res.displays) ? res.displays : [];
        result.cursor = res.cursor || null;
      } else {
        result.displaysError = (res && res.error) || 'Freefall did not return display information';
      }
    } catch (error) {
      result.displaysError = error.message;
    }
    if (!answered) {
      // The light `config` op only runs Freefall's load_config, so the pair is
      // still reported when the capture backend is slow or unavailable.
      const pair = await providerInfo({ timeoutMs: STATUS_PAIR_TIMEOUT_MS, env, runInfo });
      result.provider = pair.provider;
      result.decider = pair.decider;
    }
  }
  result.running = runningList();
  return result;
}

// One resolved provider/decider pair per configuration. Freefall reads its
// config files, FREEFALL_PROVIDER/FREEFALL_DECIDER, the working directory and
// the selected install, so the cache key covers those and nothing else. A
// config edit changes the key and the next card re-reads.
let providerInfoCache = null;
let providerInfoInflight = null;

/** The config files Freefall's load_config reads, in its order. */
function providerConfigFiles(env = process.env, cwd = process.cwd()) {
  const homes = [];
  for (const name of ['USERPROFILE', 'HOME']) {
    const home = env[name];
    if (typeof home === 'string' && home.trim()) homes.push(path.resolve(home.trim()));
  }
  if (!homes.length) {
    try { homes.push(path.resolve(os.homedir())); } catch { /* no home */ }
  }
  const files = homes.map(home => path.join(home, '.config', 'freefall', 'config.toml'));
  files.push(path.join(cwd, 'freefall.toml'));
  return [...new Set(files)];
}

function providerConfigStamp(file) {
  try {
    const stat = fs.statSync(file);
    if (!stat.isFile() || stat.size > 1024 * 1024) return 'unreadable';
    const data = fs.readFileSync(file);
    return `${data.length}:${crypto.createHash('sha256').update(data).digest('hex')}`;
  } catch (error) {
    return error && error.code ? String(error.code) : 'missing';
  }
}

function providerInfoKey(info, env = process.env, cwd = process.cwd()) {
  const parts = [
    `cwd=${path.resolve(cwd)}`,
    `provider=${env.FREEFALL_PROVIDER || ''}`,
    `decider=${env.FREEFALL_DECIDER || ''}`,
    `source=${info.source || ''}`,
    `version=${info.version || ''}`,
    `python=${info.python || ''}`,
    `bridge=${info.bridge || ''}`
  ];
  for (const file of providerConfigFiles(env, cwd)) parts.push(`${file}=${providerConfigStamp(file)}`);
  return parts.join('|');
}

function clearProviderInfoCache() {
  providerInfoCache = null;
  providerInfoInflight = null;
}

/**
 * The Freefall provider and decider a new desktop.task will use, read from
 * Freefall's own configuration through the bridge's light `config` op (no
 * capture backend import or display enumeration). Returns nulls when Freefall
 * is unavailable or the bridge does not answer, so a caller can show the
 * approval card without this detail instead of failing.
 *
 * The answer is cached until the inputs Freefall reads change, and concurrent
 * callers share one bridge read. A failed or empty read is not cached, so the
 * next approval retries instead of hiding a configuration that appears later.
 */
async function providerInfo({ timeoutMs = 5000, env = process.env, runInfo = runBridge } = {}) {
  const empty = { provider: null, decider: null };
  let info;
  try {
    info = probe(env);
  } catch {
    return empty;
  }
  if (!info.available) return empty;
  let key = null;
  try { key = providerInfoKey(info, env, process.cwd()); } catch { /* lookup without a cache */ }
  if (key && providerInfoCache && providerInfoCache.key === key) {
    return { ...providerInfoCache.value };
  }
  if (key && providerInfoInflight && providerInfoInflight.key === key) {
    return { ...(await providerInfoInflight.promise) };
  }
  const read = (async () => {
    try {
      const res = await runInfo({ op: 'config' }, info, { timeoutMs, env });
      if (res && res.ok) {
        const clean = value => (typeof value === 'string' && value.trim() ? value.trim() : null);
        const value = { provider: clean(res.provider), decider: clean(res.decider) };
        if (key && (value.provider || value.decider)) providerInfoCache = { key, value };
        return value;
      }
    } catch { /* the approval card can go ahead without this detail */ }
    return empty;
  })();
  if (!key) return read;
  providerInfoInflight = { key, promise: read };
  try {
    return { ...(await read) };
  } finally {
    if (providerInfoInflight && providerInfoInflight.promise === read) providerInfoInflight = null;
  }
}

function runCapture(file, args, { timeoutMs = 90000, cwd = process.cwd() } = {}) {
  return new Promise((resolve, reject) => {
    let child;
    try {
      child = spawn(file, args, {
        cwd,
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
        env: childEnv()
      });
    } catch (error) {
      reject(new Error(error.message));
      return;
    }
    let stdout = '';
    let stderr = '';
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      killPidTree(child.pid);
      try { child.kill(); } catch { /* ignore */ }
      reject(new Error(`timed out after ${timeoutMs}ms`));
    }, timeoutMs);
    if (typeof timer.unref === 'function') timer.unref();
    child.stdout.on('data', chunk => { stdout = pushCapped(stdout, chunk.toString('utf8'), TASK_OUTPUT_CAP); });
    child.stderr.on('data', chunk => { stderr = pushCapped(stderr, chunk.toString('utf8'), TASK_OUTPUT_CAP); });
    child.on('error', error => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(error);
    });
    child.on('close', code => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ ok: code === 0, exitCode: code, output: stripAnsi([stdout, stderr].filter(Boolean).join('\n')) });
    });
  });
}

async function doctor({ timeoutMs = 90000 } = {}) {
  const info = requireAvailable();
  const res = await runCapture(info.bin, ['doctor'], { timeoutMs });
  return { ...res, bin: info.bin, version: info.version };
}

function requireTool(toolName) {
  if (!TOOL_NAMES.includes(toolName)) throw new Error(`Unknown desktop tool: ${toolName}`);
}

/**
 * Execute one desktop.* tool. Returns a plain result object; security refusals
 * from Freefall's SafetyGate reject with `error.securityBlock = true`.
 */
async function execute(toolName, params = {}, context = {}) {
  requireTool(toolName);
  const safeParams = params && typeof params === 'object' && !Array.isArray(params) ? params : {};
  switch (toolName) {
    case 'desktop.observe': return await observe(safeParams, context);
    case 'desktop.act': return await act(safeParams, context);
    case 'desktop.task': return await task(safeParams, context);
    case 'desktop.stop': return stop(safeParams, context);
    case 'desktop.status': return await status();
    default: throw new Error(`Unknown desktop tool: ${toolName}`);
  }
}

function getToolDefinitions() {
  return JSON.parse(JSON.stringify(TOOL_DEFINITIONS));
}

/** MCP tool names allowed for a Claude Code permission mode. */
function mcpToolNames(permissionMode = 'default') {
  if (permissionMode === 'bypassPermissions') return Object.values(MCP_TOOL_NAMES);
  return [];
}

/** Short one-line instruction appended for Claude Code when Freefall is ready. */
function mcpPrompt() {
  return MCP_PROMPT;
}

/**
 * Approval decision for desktop-control calls that arrive through Danavam's
 * MCP bridge (Claude Code). Safe modes never approve. Full access is the
 * explicit opt-in; the approval is logged as decidedBy: auto-approve.
 */
function approveMcpApproval(info = {}, permissionMode = 'default') {
  if (!info || info.category !== 'desktop-control') return null;
  if (permissionMode !== 'bypassPermissions') {
    return {
      approved: false,
      reason: 'Desktop control needs Full access. Ask the user to turn on Full access in Claude Code or the Chat tab, or run danavam freefall yourself.'
    };
  }
  try {
    const log = require('../logger').getLogger();
    log.info('Desktop control auto-approved in the Danavam MCP bridge', {
      logger: 'freefall-mcp',
      sessionId: info.sessionId || 'chat-browser',
      tool: info.tool || null,
      category: info.category,
      summary: String(info.summary || '').slice(0, 300),
      approved: true,
      decidedBy: 'auto-approve',
      note: 'Full access in the Danavam MCP bridge'
    });
  } catch { /* logging is best effort */ }
  return {
    approved: true,
    reason: 'Approved by Full access in the Danavam MCP bridge.',
    decidedBy: 'auto-approve'
  };
}

module.exports = {
  TOOL_NAMES,
  freefallHome,
  TOOL_DEFINITIONS,
  MCP_TOOL_NAMES,
  MCP_PROMPT,
  getToolDefinitions,
  mcpToolNames,
  mcpPrompt,
  approveMcpApproval,
  probe,
  isAvailable,
  inputSupported,
  execute,
  latestFrame,
  stop,
  stopTasks,
  stopAllTasks,
  running: runningList,
  status,
  providerInfo,
  doctor,
  _internal: {
    sessionPathEnabled,
    resolveMode,
    stopSessions,
    resolveExecutable,
    killPidTree,
    parseTaskOutput,
    latestFrameFrom,
    truncated: truncateText,
    childEnv,
    providerInfoKey,
    clearProviderInfoCache
  }
};
