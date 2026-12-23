/**
 * Browser tools shared by the Chat tab, terminal `claude danavam` and their
 * permission lists.
 *
 * Claude Code has no browser tool of its own. Danavam starts a small MCP
 * server (`lib/browser-mcp.js`) next to Claude Code and exposes Danavam's
 * browser tools there. The tools drive a visible browser: a Danavam tab in the
 * user's own Chrome/Edge/Brave when remote debugging is on, otherwise a
 * separate visible browser window.
 *
 * Permission split:
 *   plan               no browser tools (planning is read-only)
 *   default/acceptEdits open pages and read them (no clicks or typing)
 *   bypassPermissions  everything, including clicks, typing and page eval
 *
 * A click, typing or page eval can submit a form, post a comment or run
 * arbitrary JavaScript with the user's cookies, so those need Full access.
 * Payment clicks the executor can see (Pay, Place order, Subscribe) are
 * refused for every mode.
 */

const MCP_SERVER_NAME = 'danavam-browser';

// Optional Freefall desktop tools (lib/desktop). Same thin hook as
// proxy/smart-executor.js: without the folder or with Freefall not ready this
// returns null and the browser MCP bridge stays exactly as it was.
function loadDesktopAdapter() {
  try {
    const adapter = require('./desktop');
    if (adapter && typeof adapter.mcpToolNames === 'function' && (!adapter.isAvailable || adapter.isAvailable())) return adapter;
  } catch { /* the optional folder is not installed */ }
  return null;
}
const desktopAdapter = loadDesktopAdapter();
const DESKTOP_TOOL_NAMES = Object.freeze(desktopAdapter ? desktopAdapter.mcpToolNames('bypassPermissions') : []);

// Kept in the order shown to the model. MCP names use underscores because
// they become part of `mcp__danavam-browser__<name>`.
const SAFE_TOOL_NAMES = Object.freeze([
  'browser_navigate',
  'browser_content',
  'browser_extract',
  'browser_screenshot',
  'browser_wait',
  'browser_hover',
  'browser_tabs',
  'browser_close',
  'browser_console',
  'browser_network',
  'browser_viewport'
]);

const FULL_ONLY_TOOL_NAMES = Object.freeze([
  'browser_click',
  'browser_type',
  'browser_select',
  'browser_eval'
]);

const ALL_TOOL_NAMES = Object.freeze([...SAFE_TOOL_NAMES, ...FULL_ONLY_TOOL_NAMES, ...DESKTOP_TOOL_NAMES]);

const PERMISSION_MODES = Object.freeze(['default', 'acceptEdits', 'bypassPermissions', 'plan']);

/**
 * One short instruction added to Claude Code's system prompt (Chat tab and
 * terminal Danavam mode). Claude Code does not know about Danavam's bridge,
 * and without this it can answer a live-test request by telling the user to
 * enable a browser that is already ready to open. Keep it to one line: it
 * goes on the command line.
 */
const CHAT_BROWSER_PROMPT = 'Danavam browser tools are ready in this chat. ' +
  'When the user asks for a live browser test or to check a web page, call them directly. ' +
  'The browser opens automatically; do not ask the user to connect, enable or activate it. ' +
  'Safe mode can navigate and read; clicking, typing, selecting and page eval need Full access.' +
  (desktopAdapter && typeof desktopAdapter.mcpPrompt === 'function' ? ' ' + desktopAdapter.mcpPrompt() : '');

/**
 * Tool names (without the MCP prefix) a permission mode may use.
 * Unknown modes fall back to the safe list, never to full access.
 */
function allowedToolNames(permissionMode) {
  if (permissionMode === 'plan') return [];
  if (permissionMode === 'bypassPermissions') return [...ALL_TOOL_NAMES];
  return [...SAFE_TOOL_NAMES];
}

/** `--allowedTools` values for Claude Code, e.g. mcp__danavam-browser__browser_navigate. */
function mcpAllowedTools(permissionMode, serverName = MCP_SERVER_NAME) {
  return allowedToolNames(permissionMode).map(name => `mcp__${serverName}__${name}`);
}

module.exports = {
  MCP_SERVER_NAME,
  PERMISSION_MODES,
  CHAT_BROWSER_PROMPT,
  SAFE_TOOL_NAMES,
  FULL_ONLY_TOOL_NAMES,
  DESKTOP_TOOL_NAMES,
  ALL_TOOL_NAMES,
  allowedToolNames,
  mcpAllowedTools
};
