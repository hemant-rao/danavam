/**
 * Tool registry: one description of every built-in tool with the metadata
 * the orchestrator needs to choose and police tools.
 *
 *   name, description, inputSchema       (from SmartExecutor.TOOL_DEFINITIONS)
 *   category                              browser | system | composite | desktop
 *   permissions                           what a role must hold to call it
 *   risk                                  low | medium | high
 *   mutates                               changes files, processes or page state
 *   idempotent                            safe to repeat after a crash
 *   timeoutMs                             default limit for one call
 *   outputSchema                          shape of a successful result
 *   available                             can it run on this machine right now
 *
 * Permissions:
 *   fs-read   read files and list folders        fs-write  create/overwrite files
 *   exec      run shell commands                 process   manage background commands
 *   browser   open and read pages                browser-interact  click/type/submit
 *   desktop   control the real desktop screen, mouse and keyboard (Freefall)
 */

const SmartExecutor = require('../proxy/smart-executor');

const obj = (properties) => ({ type: 'object', properties });
const S = { type: 'string' };
const N = { type: 'number' };
const B = { type: 'boolean' };

const META = {
  'browser.navigate': { permissions: ['browser'], risk: 'low', mutates: false, idempotent: true, timeoutMs: 45000, output: obj({ url: S, status: N, title: S }) },
  'browser.content': { permissions: ['browser'], risk: 'low', mutates: false, idempotent: true, timeoutMs: 30000, output: obj({ url: S, title: S, text: S, links: { type: 'array' }, inputs: { type: 'array' } }) },
  'browser.click': { permissions: ['browser', 'browser-interact'], risk: 'medium', mutates: true, idempotent: false, timeoutMs: 30000, output: obj({ success: B, url: S }) },
  'browser.type': { permissions: ['browser', 'browser-interact'], risk: 'medium', mutates: true, idempotent: true, timeoutMs: 30000, output: obj({ success: B }) },
  'browser.extract': { permissions: ['browser'], risk: 'low', mutates: false, idempotent: true, timeoutMs: 30000, output: obj({ data: {}, found: B, count: N }) },
  'browser.screenshot': { permissions: ['browser'], risk: 'low', mutates: false, idempotent: true, timeoutMs: 30000, output: obj({ path: S, size: N, type: S }) },
  'browser.wait': { permissions: ['browser'], risk: 'low', mutates: false, idempotent: true, timeoutMs: 35000, output: obj({ success: B, url: S }) },
  'browser.eval': { permissions: ['browser', 'browser-interact'], risk: 'medium', mutates: true, idempotent: false, timeoutMs: 30000, output: obj({ result: {}, truncated: B }) },
  'browser.hover': { permissions: ['browser', 'browser-interact'], risk: 'low', mutates: false, idempotent: true, timeoutMs: 30000, output: obj({ success: B }) },
  'browser.select': { permissions: ['browser', 'browser-interact'], risk: 'medium', mutates: true, idempotent: true, timeoutMs: 30000, output: obj({ success: B, selected: { type: 'array' } }) },
  'browser.tabs': { permissions: ['browser'], risk: 'low', mutates: false, idempotent: false, timeoutMs: 30000, output: obj({ tabs: { type: 'array' }, success: B, reused: B, reason: S, tabs: N, limit: N, note: S }) },
  'browser.close': { permissions: ['browser'], risk: 'low', mutates: false, idempotent: true, timeoutMs: 15000, output: obj({ success: B, closedTabs: N, note: S }) },
  'browser.console': { permissions: ['browser'], risk: 'low', mutates: false, idempotent: true, timeoutMs: 10000, output: obj({ messages: { type: 'array' }, counts: { type: 'object' } }) },
  'browser.network': { permissions: ['browser'], risk: 'low', mutates: false, idempotent: true, timeoutMs: 10000, output: obj({ requests: { type: 'array' }, failed: N, recorded: N }) },
  'browser.viewport': { permissions: ['browser'], risk: 'low', mutates: false, idempotent: true, timeoutMs: 30000, output: obj({ width: N, height: N, horizontalOverflow: B, tested: N, results: { type: 'array' }, failures: { type: 'array' } }) },
  'system.exec': { permissions: ['exec'], risk: 'high', mutates: true, idempotent: false, timeoutMs: 60000, output: obj({ stdout: S, stderr: S, exitCode: N, ok: B, timedOut: B, id: S }) },
  'system.process': { permissions: ['process'], risk: 'medium', mutates: true, idempotent: false, timeoutMs: 35000, output: obj({ processes: { type: 'array' }, running: B, stdout: S }) },
  'system.read': { permissions: ['fs-read'], risk: 'low', mutates: false, idempotent: true, timeoutMs: 15000, output: obj({ content: S, path: S, size: N, truncated: B }) },
  'system.write': { permissions: ['fs-write'], risk: 'medium', mutates: true, idempotent: true, timeoutMs: 15000, output: obj({ success: B, path: S, bytes: N }) },
  'system.edit': { permissions: ['fs-write'], risk: 'medium', mutates: true, idempotent: false, timeoutMs: 15000, output: obj({ success: B, path: S, replacements: N }) },
  'system.list': { permissions: ['fs-read'], risk: 'low', mutates: false, idempotent: true, timeoutMs: 15000, output: obj({ path: S, files: { type: 'array' }, count: N }) },
  'system.info': { permissions: ['fs-read'], risk: 'low', mutates: false, idempotent: true, timeoutMs: 5000, output: obj({ platform: S, os: S, shell: S, workingDir: S }) },
  'composite.search_and_click': { permissions: ['browser', 'browser-interact'], risk: 'medium', mutates: true, idempotent: false, timeoutMs: 45000, output: obj({ success: B, method: S, url: S }) },
  'composite.fill_form': { permissions: ['browser', 'browser-interact'], risk: 'medium', mutates: true, idempotent: false, timeoutMs: 60000, output: obj({ success: B, filled: N, url: S }) },
  'composite.scrape': { permissions: ['browser'], risk: 'low', mutates: false, idempotent: true, timeoutMs: 120000, output: obj({ data: { type: 'array' }, pages: N, url: S }) },
  'composite.login': { permissions: ['browser', 'browser-interact'], risk: 'medium', mutates: true, idempotent: false, timeoutMs: 60000, output: obj({ success: B, url: S, title: S }) },
  'desktop.observe': { permissions: ['desktop'], risk: 'low', mutates: false, idempotent: true, timeoutMs: 30000, output: obj({ path: S, size: N, type: S, width: N, height: N, display: {}, backend: S, base64: S }) },
  'desktop.act': { permissions: ['desktop'], risk: 'high', mutates: true, idempotent: false, timeoutMs: 60000, output: obj({ ok: B, results: { type: 'array' }, frame: {}, backend: S, display: {} }) },
  'desktop.task': { permissions: ['desktop'], risk: 'high', mutates: true, idempotent: false, timeoutMs: 615000, output: obj({ ok: B, status: S, summary: S, exitCode: N, output: S, dryRun: B, taskId: S }) },
  'desktop.stop': { permissions: ['desktop'], risk: 'low', mutates: true, idempotent: true, timeoutMs: 15000, output: obj({ ok: B, stopped: N }) },
  'desktop.status': { permissions: ['desktop'], risk: 'low', mutates: false, idempotent: true, timeoutMs: 20000, output: obj({ available: B, version: S, reason: S, running: { type: 'array' }, displays: { type: 'array' } }) }
};

const PERMISSIONS = Object.freeze(['fs-read', 'fs-write', 'exec', 'process', 'browser', 'browser-interact', 'desktop']);

/**
 * The registry. `capabilities` (from SmartExecutor#detectCapabilities)
 * decides availability: browser and composite tools need Playwright with an
 * installed browser.
 */
function listTools(capabilities = null) {
  return SmartExecutor.TOOL_DEFINITIONS.map(def => {
    const meta = META[def.name];
    if (!meta) throw new Error(`Tool ${def.name} has no registry entry (lib/tool-registry.js)`);
    const category = def.name.split('.')[0];
    const desktopInfo = capabilities && capabilities.desktop;
    const desktopReady = desktopInfo === true || Boolean(desktopInfo && desktopInfo.available === true);
    const available = category === 'system'
      ? true
      : category === 'desktop'
        ? (capabilities ? desktopReady : null)
        : capabilities ? Boolean(capabilities.playwright) : null;
    let unavailableReason = null;
    if (available === false) {
      unavailableReason = category === 'desktop'
        ? ((desktopInfo && desktopInfo.reason) || 'Freefall desktop automation is not installed or not available')
        : 'Playwright or its browser is not installed (run `danavam setup`)';
    }
    return {
      name: def.name,
      description: def.description,
      category,
      inputSchema: def.parameters,
      outputSchema: meta.output,
      permissions: meta.permissions,
      risk: meta.risk,
      mutates: meta.mutates,
      idempotent: meta.idempotent,
      timeoutMs: meta.timeoutMs,
      available,
      unavailableReason
    };
  });
}

function getTool(name) {
  return listTools().find(t => t.name === name) || null;
}

/** Tools a role may call: every permission the tool needs must be granted. */
function toolsForPermissions(permissions, capabilities = null) {
  const granted = new Set(permissions || []);
  return listTools(capabilities).filter(t => t.permissions.every(p => granted.has(p)));
}

/** OpenAI-style function definitions (dotted names) for a set of tools. */
function functionDefinitions(tools) {
  return tools.map(t => ({ name: t.name, description: t.description, parameters: JSON.parse(JSON.stringify(t.inputSchema)) }));
}

/** Is repeating this call after a crash safe? (system.write append is not) */
function isIdempotentCall(name, params = {}) {
  const meta = META[name];
  if (!meta) return false;
  if (name === 'system.write' && params.append === true) return false;
  return meta.idempotent;
}

module.exports = { listTools, getTool, toolsForPermissions, functionDefinitions, isIdempotentCall, PERMISSIONS, META };
