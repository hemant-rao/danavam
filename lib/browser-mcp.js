#!/usr/bin/env node
/**
 * Danavam browser MCP server for the Command Center Chat tab.
 *
 * Claude Code has no browser tool of its own. The Chat tab starts this small
 * stdio MCP server next to Claude Code and exposes Danavam's browser tools
 * (`browser.navigate`, `browser.click`, ...). The tools drive a real, visible
 * browser through `proxy/smart-executor.js`:
 *
 *   - the user's open Chrome/Edge/Brave when remote debugging is on
 *     (`danavam browser connect`), in a Danavam-owned tab; or
 *   - a separate visible browser window when it is not.
 *
 * Only browser tools are exposed. Shell, file and task tools stay with Claude
 * Code and its own permission system. The working directory is the chat's
 * project folder; screenshots saved with a relative path land there.
 *
 * MCP stdio carries JSON-RPC on stdout. Every log must go to stderr, so the
 * stdio stream stays valid even when Playwright or the executor is chatty.
 */

const util = require('util');

// MCP stdio carries JSON-RPC on stdout, so any dependency that logs with
// console.log would corrupt the stream. Redirect before the executor (and
// Playwright) start; debug output goes to stderr where the client can show it.
function redirectConsoleToStderr() {
  for (const method of ['log', 'info', 'debug']) {
    console[method] = (...args) => {
      try {
        process.stderr.write(args.map(arg => typeof arg === 'string' ? arg : util.inspect(arg)).join(' ') + '\n');
      } catch { /* stderr closed */ }
    };
  }
}

const fs = require('fs');
const path = require('path');
const readline = require('readline');
const paths = require('./paths');
const store = require('./atomic-store');
const browserTools = require('./browser-tools');

const PROTOCOL_VERSION = '2025-06-18';
const SERVER_NAME = browserTools.MCP_SERVER_NAME;
const SERVER_VERSION = '1.0.0';
const SESSION_ID = 'chat-browser';
const MAX_TEXT_CHARS = 200000;
const MAX_IMAGE_BASE64 = 8 * 1024 * 1024;

function debug(...args) {
  if (process.env.DANAVAM_MCP_DEBUG !== '1') return;
  try {
    process.stderr.write('[danavam-browser] ' +
      args.map(arg => typeof arg === 'string' ? arg : util.inspect(arg)).join(' ') + '\n');
  } catch { /* stderr closed */ }
}

function parseArgs(argv = process.argv.slice(2), env = process.env) {
  const options = {
    workingDir: null,
    permissionMode: null,
    headless: false
  };
  let explicitMode = false;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--working-dir') options.workingDir = argv[++i] || null;
    else if (arg === '--permission-mode') {
      options.permissionMode = argv[++i] || null;
      explicitMode = true;
    } else if (arg === '--headless') options.headless = true;
  }
  // Terminal `claude danavam` sets these next to the MCP config, because the
  // same config file is reused by every project. An explicit flag still wins.
  if (!explicitMode) {
    const fromEnv = typeof env.DANAVAM_BROWSER_PERMISSION_MODE === 'string'
      ? env.DANAVAM_BROWSER_PERMISSION_MODE.trim()
      : '';
    options.permissionMode = browserTools.PERMISSION_MODES.includes(fromEnv) ? fromEnv : 'default';
  }
  if (!browserTools.PERMISSION_MODES.includes(options.permissionMode)) {
    options.permissionMode = 'default';
  }
  if (!options.workingDir && typeof env.DANAVAM_BROWSER_WORKING_DIR === 'string' && env.DANAVAM_BROWSER_WORKING_DIR.trim()) {
    options.workingDir = env.DANAVAM_BROWSER_WORKING_DIR.trim();
  }
  return options;
}

/** Browser settings from the user's normal executor config, minus unsafe keys. */
function loadBrowserConfig(env = process.env) {
  const file = env.DANAVAM_CONFIG_PATH || path.join(paths.danavamHome(env), 'executor-config.json');
  const config = store.readJson(file, {});
  if (!config || typeof config !== 'object' || Array.isArray(config)) return {};

  const picked = {};
  for (const key of ['browserMode', 'cdpUrl', 'browserType', 'browserExecutable', 'windowMode', 'viewport', 'showOverlay', 'maxTabs']) {
    if (config[key] !== undefined) picked[key] = config[key];
  }
  if (!['auto', 'attach', 'launch'].includes(picked.browserMode)) delete picked.browserMode;
  if (picked.browserType && !['chromium', 'firefox', 'webkit'].includes(picked.browserType)) delete picked.browserType;
  if (picked.windowMode && !['maximized', 'viewport'].includes(picked.windowMode)) delete picked.windowMode;
  if (picked.viewport && (!Number.isFinite(picked.viewport.width) || !Number.isFinite(picked.viewport.height))) {
    delete picked.viewport;
  }
  if (picked.maxTabs !== undefined && (!Number.isInteger(picked.maxTabs) || picked.maxTabs < 1 || picked.maxTabs > 12)) {
    delete picked.maxTabs;
  }
  return picked;
}

/** The chat folder, or ~/.danavam/workspace when Claude Code sends no folder. */
function resolveWorkingDir(value, env = process.env) {
  const fallback = path.join(paths.danavamHome(env), 'workspace');
  if (typeof value === 'string' && value.trim()) {
    const resolved = path.resolve(value);
    try {
      if (fs.statSync(resolved).isDirectory()) return resolved;
    } catch { /* fall through */ }
  }
  try { fs.mkdirSync(fallback, { recursive: true }); } catch { /* best effort */ }
  return fallback;
}

/** Optional Freefall adapter for desktop tools; null when not installed/ready. */
function loadDesktopAdapter() {
  try {
    const adapter = require('./desktop');
    if (adapter && typeof adapter.approveMcpApproval === 'function' && (!adapter.isAvailable || adapter.isAvailable())) return adapter;
  } catch { /* the optional folder is not installed */ }
  return null;
}

/**
 * The executor is the same one the proxy uses, but scoped to browser (and,
 * when Freefall is ready, desktop) tools. Visible by default (headless is only
 * for tests), overlays on, and every browser approval request is refused: the
 * Chat tab never pays or buys on its own. Desktop control needs explicit Full
 * access (`bypassPermissions`); the adapter's decision is logged as
 * decidedBy: auto-approve.
 */
function createExecutor({ env = process.env, workingDir, headless = false, permissionMode = 'default' } = {}) {
  const SmartExecutor = require('../proxy/smart-executor');
  const config = loadBrowserConfig(env);
  const desktop = loadDesktopAdapter();
  const mode = browserTools.PERMISSION_MODES.includes(permissionMode) ? permissionMode : 'default';
  // Respect DANAVAM_BROWSER in the passed environment (the same variable the
  // proxy uses) and fall back to 'auto'.
  const browserMode = config.browserMode || SmartExecutor.resolveBrowserMode(undefined, env);
  return new SmartExecutor({
    ...config,
    workingDir,
    headless: headless === true,
    quiet: true,
    showOverlay: config.showOverlay !== false,
    browserMode,
    // Local development pages (localhost) are useful and stay on this machine.
    // The SSRF guard still blocks other private addresses.
    allowLocalhost: true,
    timeout: 120000,
    tabRegistryFile: path.join(paths.danavamHome(env), 'chat-browser-tabs.json'),
    requireApprovals: true,
    approvalHandler: async info => {
      if (desktop) {
        const decision = desktop.approveMcpApproval(info, mode);
        if (decision) return decision;
      }
      return {
        approved: false,
        reason: 'Payments and other financial browser actions are never approved automatically in the Chat tab. Do them yourself in the browser.'
      };
    }
  });
}

function normalizeSchema(parameters) {
  if (parameters && typeof parameters === 'object' && !Array.isArray(parameters)) {
    return {
      ...parameters,
      type: 'object',
      properties: parameters.properties && typeof parameters.properties === 'object' ? parameters.properties : {}
    };
  }
  return { type: 'object', properties: {} };
}

/** Turn one SmartExecutor result into MCP content blocks. */
function contentFromResult(result) {
  const content = [];
  if (result && typeof result === 'object' && typeof result.base64 === 'string') {
    const match = /^data:(image\/[a-z0-9.+-]+);base64,([A-Za-z0-9+/=\s]+)$/i.exec(result.base64);
    if (match && match[2].length <= MAX_IMAGE_BASE64) {
      content.push({ type: 'image', data: match[2].replace(/\s+/g, ''), mimeType: match[1] });
      const rest = { ...result };
      delete rest.base64;
      content.push({ type: 'text', text: JSON.stringify(rest, null, 2) });
      return content;
    }
  }

  let text;
  if (result === null || result === undefined) text = '';
  else if (typeof result === 'string') text = result;
  else {
    try { text = JSON.stringify(result, null, 2); } catch { text = String(result); }
  }
  if (!text) text = '(no output)';
  if (text.length > MAX_TEXT_CHARS) text = text.slice(0, MAX_TEXT_CHARS) + '\n… (truncated)';
  content.push({ type: 'text', text });
  return content;
}

/**
 * Build the protocol handler. `executor` is injectable so the protocol can be
 * tested without opening a browser.
 */
function createMcpServer({ executor, permissionMode = 'default', onExit = null } = {}) {
  if (!executor || typeof executor.getFunctionDefinitions !== 'function' || typeof executor.execute !== 'function') {
    throw new Error('createMcpServer needs a SmartExecutor-like object');
  }
  const mode = browserTools.PERMISSION_MODES.includes(permissionMode) ? permissionMode : 'default';
  const allowed = new Set(browserTools.allowedToolNames(mode));
  const byMcpName = new Map();

  for (const definition of executor.getFunctionDefinitions()) {
    if (!definition || typeof definition.name !== 'string') continue;
    const mcpName = definition.name.replace(/\./g, '_');
    // allowed already excludes desktop tools outside Full access; the prefix
    // guard also keeps shell, file, composite and other tools out.
    if (!allowed.has(mcpName)) continue;
    if (!definition.name.startsWith('browser.') && !definition.name.startsWith('desktop.')) continue;
    byMcpName.set(mcpName, definition);
  }

  function listTools() {
    return [...byMcpName.entries()].map(([name, definition]) => ({
      name,
      description: definition.description || '',
      inputSchema: normalizeSchema(definition.parameters)
    }));
  }

  function notAvailable(name) {
    if (!browserTools.ALL_TOOL_NAMES.includes(name)) {
      return {
        content: [{ type: 'text', text: `Unknown browser tool "${name}". Call tools/list to see the available tools.` }],
        isError: true
      };
    }
    const hint = mode === 'plan'
      ? 'Plan only does not run browser or desktop tools. Ask the user to switch to Safe or Full access.'
      : `The tool "${name}" needs Full access. Ask the user to turn on Full access.`;
    return {
      content: [{ type: 'text', text: `Tool not available in ${mode} mode. ${hint}` }],
      isError: true
    };
  }

  async function callTool(name, args) {
    const definition = byMcpName.get(name);
    if (!definition) return notAvailable(name);
    const params = args && typeof args === 'object' && !Array.isArray(args) ? args : {};
    try {
      const result = await executor.execute(definition.name, params, { sessionId: SESSION_ID });
      return { content: contentFromResult(result), isError: false };
    } catch (error) {
      const message = error && error.message ? error.message : String(error);
      return {
        content: [{ type: 'text', text: message }],
        isError: true
      };
    }
  }

  async function handle(message) {
    if (!message || typeof message !== 'object') return null;
    const id = message.id;
    const method = typeof message.method === 'string' ? message.method : '';
    const isRequest = id !== undefined && id !== null;
    const reply = result => (isRequest ? { jsonrpc: '2.0', id, result } : null);
    const fail = (code, text) => (isRequest ? { jsonrpc: '2.0', id, error: { code, message: text } } : null);

    if (method === 'initialize') {
      const requested = message.params && message.params.protocolVersion;
      return reply({
        protocolVersion: typeof requested === 'string' && requested ? requested : PROTOCOL_VERSION,
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: SERVER_NAME, version: SERVER_VERSION }
      });
    }

    if (method === 'notifications/initialized') return null;
    if (method === 'notifications/cancelled') return null;
    if (method === 'tools/list') return reply({ tools: listTools() });
    if (method === 'tools/call') {
      const params = message.params && typeof message.params === 'object' ? message.params : {};
      const result = await callTool(params.name, params.arguments);
      return reply(result);
    }
    if (method === 'ping') return reply({});
    if (method === 'shutdown') {
      const response = reply({});
      if (typeof onExit === 'function') setImmediate(() => onExit());
      return response;
    }
    if (method === 'exit') {
      if (typeof onExit === 'function') setImmediate(() => onExit());
      return null;
    }
    return fail(-32601, `Method not found: ${method || '(missing)'}`);
  }

  return { handle, listTools, mode, allowed };
}

function flushStdout() {
  return new Promise(resolve => {
    if (!process.stdout.writableLength) return resolve();
    try { process.stdout.write('', () => resolve()); } catch { resolve(); }
  });
}

function send(message) {
  if (!message) return;
  try { process.stdout.write(JSON.stringify(message) + '\n'); } catch { /* client gone */ }
}

async function main() {
  redirectConsoleToStderr();
  const options = parseArgs();
  const env = process.env;
  const workingDir = resolveWorkingDir(options.workingDir, env);
  const executor = createExecutor({ env, workingDir, headless: options.headless, permissionMode: options.permissionMode });
  let cleaned = false;

  const cleanup = async () => {
    if (cleaned) return;
    cleaned = true;
    try {
      if (typeof executor.releaseSession === 'function') await executor.releaseSession(SESSION_ID);
      else if (typeof executor.closeAllSessions === 'function') await executor.closeAllSessions();
    } catch (error) {
      debug('cleanup failed', error && error.message);
    }
    await flushStdout();
    process.exit(0);
  };

  const server = createMcpServer({
    executor,
    permissionMode: options.permissionMode,
    onExit: cleanup
  });

  const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
  let chain = Promise.resolve();

  rl.on('line', line => {
    const text = line.trim();
    if (!text) return;
    chain = chain.then(async () => {
      let message;
      try {
        message = JSON.parse(text);
      } catch {
        send({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } });
        return;
      }
      const response = await server.handle(message);
      send(response);
    }).catch(error => {
      debug('message failed', error);
      send({ jsonrpc: '2.0', id: null, error: { code: -32603, message: error.message || String(error) } });
    });
  });

  rl.on('close', () => {
    chain = chain.then(cleanup);
  });

  process.on('SIGINT', cleanup);
  process.on('SIGTERM', cleanup);
}

if (require.main === module) {
  main().catch(error => {
    try {
      process.stderr.write('[danavam-browser] ' + (error && error.stack ? error.stack : String(error)) + '\n');
    } catch { /* stderr closed */ }
    process.exit(1);
  });
}

module.exports = {
  PROTOCOL_VERSION,
  SERVER_NAME,
  SERVER_VERSION,
  parseArgs,
  loadBrowserConfig,
  resolveWorkingDir,
  loadDesktopAdapter,
  createExecutor,
  contentFromResult,
  createMcpServer,
  redirectConsoleToStderr,
  main
};
