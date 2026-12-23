/**
 * Claude Code as a chat engine.
 *
 * The Command Center does not re-implement Claude's agent loop. It starts the
 * installed `claude` CLI in print mode with `--output-format stream-json` and
 * turns the event stream into small browser events. The CLI keeps the real
 * conversation; `--resume <session_id>` continues it on the next message.
 *
 * Auth profiles:
 *   danavam       use ~/.danavam/claude-settings.json (local proxy, free models)
 *   subscription  use the user's own Claude Code login, without proxy variables
 *
 * Permission modes are Claude Code's own:
 *   default            Claude Code decides (read-only tools run, risky ones ask)
 *   acceptEdits        file edits are accepted automatically
 *   bypassPermissions  full access, no prompts (explicit user opt-in)
 *   plan               planning only, no changes
 *
 * The prompt is written to stdin, never put on the command line, so long
 * messages do not hit the Windows command-line limit and no quoting is needed.
 *
 * Permission prompts:
 *   By default Claude Code runs in print mode and its permission prompts are
 *   never seen (risky tools are auto-denied). When `onPermissionRequest` is
 *   passed, `runClaudeTurn` switches to `--input-format stream-json` and
 *   `--permission-prompt-tool stdio`, answers each `can_use_tool` control
 *   request through the callback, and closes stdin after the result so the CLI
 *   exits. A callback failure or an unknown control request is a denial, never
 *   an implicit allow.
 */

const fs = require('fs');
const path = require('path');
const os = require('os');
const { spawn, spawnSync, execFileSync } = require('child_process');

const paths = require('./paths');
const store = require('./atomic-store');
const { isClaudeModelName } = require('./claude-env');

const PERMISSION_MODES = Object.freeze(['default', 'acceptEdits', 'bypassPermissions', 'plan']);
const PROXY_VARS = [
  'ANTHROPIC_BASE_URL', 'ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_API_KEY',
  'ANTHROPIC_MODEL', 'ANTHROPIC_SMALL_FAST_MODEL',
  'ANTHROPIC_DEFAULT_HAIKU_MODEL', 'ANTHROPIC_DEFAULT_SONNET_MODEL', 'ANTHROPIC_DEFAULT_OPUS_MODEL',
  'CLAUDE_CODE_MAX_CONTEXT_TOKENS', 'CLAUDE_CODE_SUBAGENT_MODEL'
];
const NESTED_SESSION_VARS = ['CLAUDECODE', 'CLAUDE_CODE_ENTRYPOINT', 'CLAUDE_CODE_SESSION_ID', 'CLAUDE_CODE_SSE_PORT'];
const DEFAULT_TIMEOUT_MS = 30 * 60 * 1000;
// The Claude login must never be asked for another provider's model. A normal
// Claude Code settings file can contain an NVIDIA/OpenAI id (Danavam mode
// writes one), and Claude rejects it before any tool runs.
const DEFAULT_SUBSCRIPTION_MODEL = 'sonnet';
const versionCache = new Map();

function readClaudeSettings(env = process.env) {
  const file = path.join(paths.danavamHome(env), 'claude-settings.json');
  const data = store.readJson(file, null);
  if (!data || typeof data !== 'object' || !data.env || typeof data.env !== 'object') return null;
  return data;
}

function readProxyToken(env = process.env) {
  try {
    return fs.readFileSync(path.join(paths.danavamHome(env), 'proxy-token'), 'utf8').trim() || null;
  } catch {
    return null;
  }
}

function stripAnsi(text) {
  return String(text || '').replace(/\u001b\[[0-9;]*m/g, '');
}

function needsShell(bin) {
  if (process.platform !== 'win32') return false;
  if (/\.exe$/i.test(bin)) return false;
  return bin === 'claude' || /\.(cmd|bat)$/i.test(bin);
}

function knownClaudePaths() {
  const home = os.homedir();
  if (process.platform === 'win32') {
    return [
      path.join(home, '.local', 'bin', 'claude.exe'),
      path.join(home, '.local', 'bin', 'claude.cmd'),
      path.join(process.env.APPDATA || path.join(home, 'AppData', 'Roaming'), 'npm', 'claude.cmd')
    ];
  }
  return [
    path.join(home, '.local', 'bin', 'claude'),
    '/usr/local/bin/claude',
    '/opt/homebrew/bin/claude'
  ];
}

function whichClaude() {
  try {
    const cmd = process.platform === 'win32' ? 'where' : 'which';
    const out = execFileSync(cmd, ['claude'], { encoding: 'utf8', timeout: 5000, windowsHide: true });
    return String(out).split(/\r?\n/).map(line => line.trim()).filter(Boolean);
  } catch {
    return [];
  }
}

function resolveClaudeBin(env = process.env) {
  if (env.DANAVAM_CLAUDE_BIN) return env.DANAVAM_CLAUDE_BIN;
  for (const candidate of knownClaudePaths()) {
    try { if (fs.statSync(candidate).isFile()) return candidate; } catch { /* next */ }
  }
  const found = whichClaude();
  const preferred = found.find(p => /\.exe$/i.test(p)) || found.find(p => /\.cmd$/i.test(p)) || found[0];
  return preferred || 'claude';
}

function claudeVersion(bin) {
  if (versionCache.has(bin)) return versionCache.get(bin);
  let version = null;
  try {
    const out = needsShell(bin)
      ? execFileSync(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', `${quoteArg(bin)} --version`], { encoding: 'utf8', timeout: 5000, windowsHide: true })
      : execFileSync(bin, ['--version'], { encoding: 'utf8', timeout: 5000, windowsHide: true });
    version = stripAnsi(out).trim().split(/\r?\n/)[0].slice(0, 120) || null;
  } catch {
    version = null;
  }
  versionCache.set(bin, version);
  return version;
}

/** Environment for the child CLI. Never mutates process.env. */
function profileEnv(profile, env = process.env) {
  const child = { ...env };
  for (const key of NESTED_SESSION_VARS) delete child[key];

  if (profile === 'subscription') {
    for (const key of PROXY_VARS) delete child[key];
    child.DANAVAM_CHAT = '1';
    return child;
  }

  const settings = readClaudeSettings(env);
  const configured = settings && settings.env ? settings.env : null;
  const hasProxy = Boolean(configured && configured.ANTHROPIC_BASE_URL);
  const hasDirectKey = Boolean(configured && configured.ANTHROPIC_API_KEY);
  if (!hasProxy && !hasDirectKey) {
    throw new Error('The Danavam profile is not configured. Run `danavam claude <provider>` once, or choose the Claude login profile.');
  }
  // Start from the saved settings only. A shell that still exports another
  // base URL, key or model must not silently redirect this chat.
  for (const key of PROXY_VARS) delete child[key];
  const applied = { ...configured };
  if (hasProxy) delete applied.ANTHROPIC_API_KEY;
  Object.assign(child, applied);
  if (hasProxy) {
    const token = readProxyToken(env);
    if (token && isLocalProxyUrl(configured.ANTHROPIC_BASE_URL)) child.ANTHROPIC_AUTH_TOKEN = token;
  }
  child.DANAVAM_CHAT = '1';
  return child;
}

function isClaudeModel(value) {
  return isClaudeModelName(value);
}

/**
 * Which model should this turn ask for?
 * The Claude login profile must use a Claude model. `session.model` comes from
 * Claude Code's init event, so a failed earlier turn could have stored another
 * provider's id. Keep a real Claude model, otherwise use `sonnet`.
 */
function chatModel(profile, model) {
  if (profile !== 'subscription') return model;
  return isClaudeModel(model) ? model : DEFAULT_SUBSCRIPTION_MODEL;
}

/** What the Danavam profile can use right now, without starting anything. */
function danavamProfileStatus(env = process.env) {
  const settings = readClaudeSettings(env);
  const configured = settings && settings.env ? settings.env : {};
  if (configured.ANTHROPIC_BASE_URL) {
    return {
      configured: true,
      mode: isLocalProxyUrl(configured.ANTHROPIC_BASE_URL) ? 'proxy' : 'custom-url',
      baseUrl: configured.ANTHROPIC_BASE_URL
    };
  }
  if (configured.ANTHROPIC_API_KEY) return { configured: true, mode: 'anthropic-key', baseUrl: null };
  return { configured: false, mode: null, baseUrl: null };
}

function isLocalProxyUrl(value) {
  try {
    const url = new URL(value);
    return (url.protocol === 'http:' || url.protocol === 'https:') &&
      ['127.0.0.1', 'localhost', '::1', '[::1]'].includes(url.hostname);
  } catch {
    return false;
  }
}

async function proxyStatus(env = process.env) {
  const settings = readClaudeSettings(env);
  const baseUrl = settings && settings.env ? settings.env.ANTHROPIC_BASE_URL : null;
  if (!baseUrl) {
    return { ok: false, configured: false, baseUrl: null, error: 'No proxy URL in ~/.danavam/claude-settings.json' };
  }
  if (!isLocalProxyUrl(baseUrl)) {
    return { ok: false, configured: true, baseUrl, custom: true, error: 'The configured URL is not a local Danavam proxy' };
  }
  try {
    const res = await fetch(new URL('/health', baseUrl), { signal: AbortSignal.timeout(2500) });
    return { ok: res.ok, configured: true, baseUrl, status: res.status };
  } catch (error) {
    return { ok: false, configured: true, baseUrl, error: error.message };
  }
}

function buildArgs({
  resume = null,
  permissionMode = 'default',
  model = null,
  includePartial = true,
  mcpConfig = null,
  allowedTools = [],
  appendSystemPrompt = null,
  permissionBridge = false
} = {}) {
  const args = ['-p', '--output-format', 'stream-json', '--verbose'];
  if (includePartial) args.push('--include-partial-messages');
  // The permission bridge needs JSON on both sides: stream-json input keeps
  // stdin open for control responses while the turn runs, and stdio tells the
  // CLI that this host answers permission prompts instead of the terminal.
  if (permissionBridge) args.push('--input-format', 'stream-json', '--permission-prompt-tool', 'stdio');
  // A resume id comes from Claude Code, but a proxy or a corrupted file must
  // never be able to put shell syntax on the command line (Windows .cmd shims
  // run through cmd.exe).
  if (resume && /^[a-f0-9-]{20,64}$/i.test(String(resume))) args.push('--resume', String(resume));
  if (PERMISSION_MODES.includes(permissionMode)) args.push('--permission-mode', permissionMode);
  if (model && /^[A-Za-z0-9._:/-]{1,200}$/.test(String(model))) args.push('--model', String(model));
  // One short line that tells Claude Code about the browser bridge. It must
  // stay on one line: a newline would end the argument and inject a flag.
  if (typeof appendSystemPrompt === 'string') {
    const prompt = appendSystemPrompt.replace(/\s+/g, ' ').trim().slice(0, 2000);
    if (prompt) args.push('--append-system-prompt', prompt);
  }
  // The Chat tab's browser bridge. The config is a local JSON file written by
  // ChatService; the tool names are MCP names such as
  // mcp__danavam-browser__browser_navigate.
  if (typeof mcpConfig === 'string' && mcpConfig.trim() && !/[\r\n\0]/.test(mcpConfig)) {
    args.push('--mcp-config', mcpConfig);
  }
  if (Array.isArray(allowedTools)) {
    const clean = allowedTools
      .filter(name => typeof name === 'string' && /^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,159}$/.test(name));
    if (clean.length) args.push('--allowedTools', clean.join(','));
  }
  return args;
}

/** One token for a cmd.exe / sh command line. Values are already validated. */
function quoteArg(value) {
  const text = String(value);
  return /^[A-Za-z0-9._:/=\\-]+$/.test(text) ? text : `"${text.replace(/"/g, '""')}"`;
}

/** State shared by the event parser for one turn. */
function createParseState() {
  return {
    assistantText: '',
    sawText: false,
    toolNames: new Map(),
    init: null,
    result: null
  };
}

/**
 * One Claude Code stream-json object → zero or more small events.
 * Pure (except for the passed state), so it can be tested without a CLI.
 */
function parseClaudeEvent(obj, state) {
  const events = [];
  if (!obj || typeof obj !== 'object') return events;

  if (obj.type === 'system' && obj.subtype === 'init') {
    state.init = {
      claudeSessionId: obj.session_id || null,
      model: obj.model || null,
      cwd: obj.cwd || null,
      permissionMode: obj.permissionMode || null,
      tools: Array.isArray(obj.tools) ? obj.tools.slice(0, 80) : [],
      apiKeySource: obj.apiKeySource || null,
      servedByAnthropic: obj.served_by_anthropic !== false
    };
    events.push({ type: 'init', ...state.init });
    return events;
  }

  if (obj.type === 'stream_event') {
    const event = obj.event || {};
    if (event.type === 'content_block_delta' && event.delta && event.delta.type === 'text_delta' && event.delta.text) {
      state.assistantText += event.delta.text;
      state.sawText = true;
      events.push({ type: 'delta', text: event.delta.text });
    }
    return events;
  }

  if (obj.type === 'assistant') {
    const content = obj.message && Array.isArray(obj.message.content) ? obj.message.content : [];
    const text = content.filter(block => block && block.type === 'text').map(block => block.text || '').join('');
    if (text) {
      state.assistantText = text;
      state.sawText = true;
      events.push({ type: 'assistant', text });
    }
    for (const block of content) {
      if (!block || block.type !== 'tool_use') continue;
      state.toolNames.set(block.id, block.name);
      events.push({ type: 'tool_start', id: block.id, name: block.name, input: block.input || {} });
    }
    return events;
  }

  if (obj.type === 'user') {
    const content = obj.message && Array.isArray(obj.message.content) ? obj.message.content : [];
    for (const block of content) {
      if (!block || block.type !== 'tool_result') continue;
      let output = block.content;
      if (Array.isArray(output)) output = output.map(part => (part && typeof part.text === 'string' ? part.text : '')).join('\n');
      if (typeof output !== 'string') {
        try { output = JSON.stringify(output); } catch { output = String(output); }
      }
      events.push({
        type: 'tool_end',
        id: block.tool_use_id,
        name: state.toolNames.get(block.tool_use_id) || 'tool',
        output: output || '',
        isError: block.is_error === true
      });
    }
    return events;
  }

  if (obj.type === 'result') {
    state.result = {
      text: typeof obj.result === 'string' ? obj.result : '',
      isError: obj.is_error === true,
      turns: Number(obj.num_turns) || 0,
      durationMs: Number(obj.duration_ms) || 0,
      costUsd: Number(obj.total_cost_usd) || 0,
      usage: obj.usage || {},
      permissionDenials: Array.isArray(obj.permission_denials) ? obj.permission_denials : [],
      claudeSessionId: obj.session_id || null,
      stopReason: obj.stop_reason || null,
      terminalReason: obj.terminal_reason || null
    };
    events.push({ type: 'result', ...state.result });
    return events;
  }

  return events;
}

function killTree(child) {
  if (!child || !child.pid) return;
  if (process.platform === 'win32') {
    try {
      spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore', timeout: 10000 });
    } catch { /* already gone */ }
    return;
  }
  try { process.kill(-child.pid, 'SIGTERM'); } catch {
    try { child.kill('SIGTERM'); } catch { /* already gone */ }
  }
}

/**
 * Run one message through Claude Code.
 *
 * `onPermissionRequest`, when given, is called with { requestId, toolName,
 * displayName, input, description, permissionSuggestions, toolUseId } for each
 * `can_use_tool` control request. Resolve it with true (allow), false (deny),
 * or { allow, message?, updatedInput? }. A rejection or throw denies.
 *
 * Resolves:
 *   { ok: true,  result, init }
 *   { ok: false, error, result?, init?, stopped?, resumeMissing? }
 */
function runClaudeTurn({
  session,
  prompt,
  env = process.env,
  signal = null,
  onEvent = () => {},
  onSpawn = () => {},
  bin = null,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  mcpConfig = null,
  allowedTools = [],
  appendSystemPrompt = null,
  onPermissionRequest = null
}) {
  return new Promise(resolve => {
    const claude = bin || resolveClaudeBin(env);
    const permissionBridge = typeof onPermissionRequest === 'function';
    let childEnv;
    try {
      childEnv = profileEnv(session.profile, env);
    } catch (error) {
      resolve({ ok: false, error: error.message });
      return;
    }

    const args = buildArgs({
      resume: session.claudeSessionId,
      permissionMode: session.permissionMode,
      model: chatModel(session.profile, session.model),
      mcpConfig,
      allowedTools,
      appendSystemPrompt,
      permissionBridge
    });
    // A .cmd shim on Windows goes through cmd.exe. Build the short command
    // line here, with every token quoted, so a folder name with a space or a
    // special character cannot split the arguments (and Node does not warn
    // about passing args alongside shell: true).
    const useShell = needsShell(claude);
    const command = useShell ? quoteArg(claude) : claude;
    const spawnArgs = useShell ? [args.map(quoteArg).join(' ')] : args;
    let child;
    try {
      child = spawn(command, spawnArgs, {
        cwd: session.workingDir,
        env: childEnv,
        windowsHide: true,
        shell: useShell,
        detached: process.platform !== 'win32',
        stdio: ['pipe', 'pipe', 'pipe']
      });
    } catch (error) {
      resolve({ ok: false, error: `Could not start Claude Code (${claude}): ${error.message}` });
      return;
    }
    try { onSpawn(child); } catch { /* listener problem never stops the turn */ }

    const state = createParseState();
    const emit = event => { try { onEvent(event); } catch { /* UI listener problem */ } };
    let stdoutBuf = '';
    let stderr = '';
    let finished = false;
    let stopped = false;
    let timedOut = false;
    let timer = null;
    let onAbort = null;

    const finish = payload => {
      if (finished) return;
      finished = true;
      if (timer) clearTimeout(timer);
      if (signal && onAbort) signal.removeEventListener('abort', onAbort);
      resolve(payload);
    };

    const writeControl = response => {
      if (finished) return;
      try {
        child.stdin.write(JSON.stringify({ type: 'control_response', response }) + '\n');
      } catch { /* the CLI exited before reading the answer */ }
    };

    const handleControlRequest = obj => {
      const requestId = obj.request_id ? String(obj.request_id) : '';
      if (!requestId) return;
      const request = obj.request && typeof obj.request === 'object' ? obj.request : {};
      if (request.subtype !== 'can_use_tool') {
        // Never leave the CLI waiting on a control message this host does not
        // understand.
        writeControl({ subtype: 'error', request_id: requestId, error: 'Unsupported control request.' });
        return;
      }
      const toolRequest = {
        requestId,
        toolName: request.tool_name || request.display_name || 'tool',
        displayName: request.display_name || request.tool_name || 'tool',
        input: request.input && typeof request.input === 'object' ? request.input : {},
        description: typeof request.description === 'string' ? request.description : '',
        permissionSuggestions: Array.isArray(request.permission_suggestions) ? request.permission_suggestions : [],
        toolUseId: request.tool_use_id || null
      };
      // Promise.resolve() turns a synchronous throw in the callback into the
      // same rejection path as an async failure; both deny the action.
      Promise.resolve()
        .then(() => onPermissionRequest(toolRequest))
        .then(decision => {
          const allow = decision === true
            || (decision && typeof decision === 'object' && decision.allow === true);
          if (!allow) {
            const message = decision && typeof decision === 'object'
              && typeof decision.message === 'string' && decision.message.trim()
              ? decision.message.trim()
              : 'The user refused this action.';
            writeControl({
              subtype: 'success',
              request_id: requestId,
              response: { behavior: 'deny', message: message.slice(0, 1000), interrupt: false }
            });
            return;
          }
          const updatedInput = decision && typeof decision === 'object'
            && decision.updatedInput && typeof decision.updatedInput === 'object'
            ? decision.updatedInput
            : toolRequest.input;
          const response = { behavior: 'allow', updatedInput };
          if (request.tool_use_id) response.toolUseID = request.tool_use_id;
          writeControl({ subtype: 'success', request_id: requestId, response });
        })
        .catch(error => {
          const message = stripAnsi(String(error && error.message ? error.message : error || 'permission check failed')).slice(0, 300);
          writeControl({
            subtype: 'success',
            request_id: requestId,
            response: { behavior: 'deny', message: `The permission prompt failed: ${message}`, interrupt: false }
          });
        });
    };

    const handleLine = line => {
      const text = line.trim();
      if (!text) return;
      let obj;
      try { obj = JSON.parse(text); } catch { return; }
      if (permissionBridge && obj && obj.type === 'control_request') {
        handleControlRequest(obj);
        return;
      }
      for (const event of parseClaudeEvent(obj, state)) emit(event);
      // With stream-json input the CLI waits for more messages after a result
      // instead of exiting. One turn means one message, so close stdin now.
      if (permissionBridge && obj && obj.type === 'result') {
        try { child.stdin.end(); } catch { /* already closed */ }
      }
    };

    child.stdout.setEncoding('utf8');
    child.stdout.on('data', chunk => {
      stdoutBuf += chunk;
      let index;
      while ((index = stdoutBuf.indexOf('\n')) !== -1) {
        const line = stdoutBuf.slice(0, index);
        stdoutBuf = stdoutBuf.slice(index + 1);
        handleLine(line);
      }
    });

    child.stderr.setEncoding('utf8');
    child.stderr.on('data', chunk => {
      stderr = (stderr + chunk).slice(-16000);
    });

    child.on('error', error => {
      finish({ ok: false, error: `Could not start Claude Code (${claude}): ${error.message}`, init: state.init });
    });

    const onAbortHandler = () => {
      stopped = true;
      killTree(child);
    };
    onAbort = onAbortHandler;
    if (signal) {
      if (signal.aborted) onAbortHandler();
      else signal.addEventListener('abort', onAbortHandler, { once: true });
    }

    timer = setTimeout(() => {
      timedOut = true;
      killTree(child);
    }, Math.max(1000, timeoutMs));
    if (timer.unref) timer.unref();

    child.on('close', code => {
      if (stdoutBuf.trim()) handleLine(stdoutBuf);
      const result = state.result;
      if (stopped) return finish({ ok: false, stopped: true, result, init: state.init });
      if (timedOut) {
        return finish({
          ok: false,
          error: `Claude Code did not finish within ${Math.round(timeoutMs / 60000)} minutes. Stop it or send a smaller task.`,
          result,
          init: state.init
        });
      }
      if (result) {
        if (result.isError) {
          return finish({ ok: false, error: stripAnsi(result.text).slice(0, 4000) || 'Claude Code reported an error.', result, init: state.init });
        }
        return finish({ ok: true, result, init: state.init });
      }
      const cleanStderr = stripAnsi(stderr).trim();
      if (code !== 0 && /no conversation found|conversation not found|session .*not found|invalid session id/i.test(cleanStderr)) {
        return finish({ ok: false, resumeMissing: true, error: 'The previous Claude conversation was not found.', init: state.init });
      }
      if (code === 0) return finish({ ok: true, result: null, init: state.init });
      return finish({
        ok: false,
        error: cleanStderr.slice(0, 4000) || `Claude Code exited with code ${code}.`,
        code,
        init: state.init
      });
    });

    child.stdin.on('error', () => { /* the CLI may exit before reading stdin */ });
    try {
      if (permissionBridge) {
        // Keep stdin open for control_response messages; it is closed when the
        // result line arrives (or the child exits).
        const message = {
          type: 'user',
          message: { role: 'user', content: [{ type: 'text', text: String(prompt) }] }
        };
        child.stdin.write(JSON.stringify(message) + '\n');
      } else {
        child.stdin.end(String(prompt));
      }
    } catch {
      killTree(child);
    }
  });
}

module.exports = {
  PERMISSION_MODES,
  DEFAULT_TIMEOUT_MS,
  readClaudeSettings,
  resolveClaudeBin,
  claudeVersion,
  profileEnv,
  danavamProfileStatus,
  proxyStatus,
  buildArgs,
  isClaudeModel,
  chatModel,
  createParseState,
  parseClaudeEvent,
  runClaudeTurn,
  killTree,
  stripAnsi
};
