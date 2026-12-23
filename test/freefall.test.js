/**
 * Freefall desktop automation integration tests.
 * Run with: node --test test/freefall.test.js
 *
 * Danavam's desktop code is `lib/desktop` (the adapter, bridge.py and the
 * installer); the Freefall checkout it drives is a dependency found through
 * DANAVAM_FREEFALL_HOME, a sibling freefall/ folder or ~/.danavam/freefall.
 * Everything runs with a throwaway home so no real ~/.danavam or ~/.freefall
 * files are read or written. Tests that need the Freefall binaries or a real
 * screen are skipped when the checkout is absent. The installer is only ever
 * planned or dry-run here: nothing is cloned and nothing reaches the network.
 */

const { describe, it, before, after } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'danavam-freefall-'));
process.env.HOME = root;
process.env.USERPROFILE = root;
process.env.DANAVAM_HOME = path.join(root, 'home');

const SmartExecutor = require('../proxy/smart-executor');
const approvals = require('../lib/approvals');
const registry = require('../lib/tool-registry');
const { ROLES } = require('../lib/agents');
const jarvis = require('../lib/jarvis-agent');
const proxyServer = require('../proxy/server');

let adapter = null;
try { adapter = require('../lib/desktop'); } catch { adapter = null; }
const probe = adapter ? adapter.probe() : { available: false, reason: 'freefall folder not present' };
const HAS_DESKTOP_TOOLS = SmartExecutor.TOOL_DEFINITIONS.some(tool => tool.name === 'desktop.observe');
const READY = Boolean(adapter && probe.available && HAS_DESKTOP_TOOLS);

let sandbox;
let liveExecutor = null;
function getLiveExecutor() {
  if (!liveExecutor) {
    liveExecutor = new SmartExecutor({
      workingDir: sandbox,
      quiet: true,
      approvalHandler: async () => true
    });
  }
  return liveExecutor;
}
before(() => {
  sandbox = fs.mkdtempSync(path.join(root, 'work-'));
});
after(async () => {
  if (liveExecutor) { try { await liveExecutor.closeAllSessions(); } catch { /* best effort */ } }
  try { await proxyServer.executor.closeAllSessions(); } catch { /* best effort */ }
  try { fs.rmSync(root, { recursive: true, force: true }); } catch { /* files still open */ }
});

describe('Freefall adapter and tool contract', () => {
  it('probes executables without spawning, and respects the disable switch', () => {
    if (adapter) {
      const info = adapter.probe();
      assert.strictEqual(typeof info.available, 'boolean');
      if (info.available) {
        assert.ok(fs.existsSync(info.python), 'python path exists');
        assert.ok(fs.existsSync(info.bin), 'freefall CLI path exists');
        assert.ok(info.version, 'version is read from the source tree');
      } else {
        assert.ok(info.reason, 'unavailable probe explains why');
      }
      const disabled = adapter.probe({ DANAVAM_FREEFALL_DISABLED: '1' });
      assert.strictEqual(disabled.available, false);
      assert.strictEqual(disabled.disabled, true);
      assert.match(disabled.reason, /disabled/i);
      assert.strictEqual(adapter.isAvailable({ DANAVAM_FREEFALL_DISABLED: 'true' }), false);
    }
  });

  it('adds the five desktop tools only when the adapter is ready', () => {
    const names = SmartExecutor.TOOL_DEFINITIONS.map(tool => tool.name);
    const desktop = names.filter(name => name.startsWith('desktop.'));
    if (HAS_DESKTOP_TOOLS) {
      assert.deepStrictEqual(desktop.sort(), [
        'desktop.act', 'desktop.observe', 'desktop.status', 'desktop.stop', 'desktop.task'
      ]);
      for (const name of desktop) assert.strictEqual(SmartExecutor.TOOL_CATEGORIES[name], 'desktop');
    } else {
      assert.deepStrictEqual(desktop, []);
      assert.strictEqual(names.length, 26);
    }
    // No agent role is granted the desktop permission by default.
    for (const [id, role] of Object.entries(ROLES)) {
      assert.ok(!role.permissions.includes('desktop'), `${id} must not have desktop permission`);
      const tools = registry.toolsForPermissions(role.permissions).map(tool => tool.name);
      assert.ok(!tools.some(name => name.startsWith('desktop.')), `${id} must not see desktop tools`);
    }
    // Provider-sanitized desktop names map back.
    const executor = new SmartExecutor({ workingDir: sandbox, quiet: true });
    assert.strictEqual(executor._mapToolName('desktop_observe'), 'desktop.observe');
    assert.strictEqual(executor._mapToolName('desktop_task'), 'desktop.task');
  });

  it('marks desktop tools available or unavailable from capabilities.desktop', () => {
    if (!HAS_DESKTOP_TOOLS) return;
    const missing = registry.listTools({ playwright: true, desktop: { available: false, reason: 'Freefall is not installed' } });
    for (const tool of missing.filter(item => item.category === 'desktop')) {
      assert.strictEqual(tool.available, false, tool.name);
      assert.match(tool.unavailableReason, /Freefall/);
    }
    const ready = registry.listTools({ playwright: true, desktop: { available: true, version: '0.3.0' } });
    for (const tool of ready.filter(item => item.category === 'desktop')) {
      assert.strictEqual(tool.available, true, tool.name);
      assert.strictEqual(tool.unavailableReason, null);
    }
    // Default role/gateway permissions do not include the desktop permission.
    assert.ok(registry.PERMISSIONS.includes('desktop'));
  });

  it('classifies desktop.act and desktop.task as desktop-control approvals only', () => {
    assert.ok(approvals.CATEGORIES['desktop-control']);
    assert.strictEqual(approvals.CATEGORIES['desktop-control'].risk, 'high');
    const act = approvals.classifyToolCall('desktop.act', { lines: ['click 100 100'] });
    assert.strictEqual(act.category, 'desktop-control');
    assert.match(act.summary, /click 100 100/);
    const task = approvals.classifyToolCall('desktop.task', { task: 'open Notepad' });
    assert.strictEqual(task.category, 'desktop-control');
    assert.match(task.summary, /open Notepad/);
    assert.strictEqual(approvals.classifyToolCall('desktop.observe', {}), null);
    assert.strictEqual(approvals.classifyToolCall('desktop.status', {}), null);
    assert.strictEqual(approvals.classifyToolCall('desktop.stop', {}), null);
  });

  it('shows the effective Freefall provider and decider on desktop.task approvals', { skip: !HAS_DESKTOP_TOOLS }, async () => {
    let configuredCalls = 0;
    const approvalsSeen = [];
    const fakeAdapter = {
      isAvailable: () => true,
      probe: () => ({ available: true, version: '0.3.0' }),
      providerInfo: async () => {
        configuredCalls++;
        return { provider: 'openrouter:configured-vision', decider: 'local' };
      },
      execute: async (tool, params, context) => {
        assert.strictEqual(tool, 'desktop.task');
        const confirmed = await context.confirmHandler({ summary: 'send the email', sessionId: context.sessionId });
        assert.strictEqual(confirmed.approved, true);
        return { ok: true, path: 'session', mode: 'dry-run', status: 'done', summary: 'done' };
      }
    };
    const executor = new SmartExecutor({
      workingDir: sandbox,
      quiet: true,
      desktopAdapter: fakeAdapter,
      approvalHandler: async info => { approvalsSeen.push(info); return true; }
    });
    try {
      // One explicit half wins; the configured decider fills the other half.
      await executor.execute('desktop.task', {
        task: 'open the report',
        provider: 'openai:chosen-model'
      }, { sessionId: 'approval-meta', workingDir: sandbox });
      const start = approvalsSeen[0];
      const midTask = approvalsSeen[1];
      assert.strictEqual(approvalsSeen.length, 2, 'the start and one mid-task confirmation were asked');
      assert.strictEqual(start.category, 'desktop-control');
      assert.strictEqual(start.desktopProvider, 'openai:chosen-model', 'a per-call provider wins');
      assert.strictEqual(start.desktopDecider, 'local', 'the configured decider fills the gap');
      assert.strictEqual(midTask.midTask, true);
      assert.strictEqual(midTask.desktopProvider, 'openai:chosen-model');
      assert.strictEqual(midTask.desktopDecider, 'local');
      assert.strictEqual(configuredCalls, 1, 'the configured provider is read once for the call');

      // No parameters: the configured pair is shown.
      await executor.execute('desktop.task', { task: 'show the configured model' }, { sessionId: 'approval-meta-2', workingDir: sandbox });
      const configuredStart = approvalsSeen[2];
      assert.strictEqual(configuredStart.desktopProvider, 'openrouter:configured-vision');
      assert.strictEqual(configuredStart.desktopDecider, 'local');
      assert.strictEqual(configuredCalls, 2);
    } finally {
      try { await executor.closeAllSessions(); } catch { /* best effort */ }
    }
  });

  it('reads the configured provider and decider through the bridge', { skip: !READY, timeout: 30000 }, async () => {
    // A longer budget than the 5 s product default on purpose: that default is
    // right for an approval card, which must not make the user wait, but
    // spawning Python takes longer than 5 s on a machine running the whole
    // suite in parallel, and then this read answers `null` and the test fails
    // for the machine's load rather than for the bridge.
    const info = await adapter.providerInfo({ timeoutMs: 20000 });
    assert.strictEqual(typeof info.provider, 'string');
    assert.ok(info.provider.trim().length > 0, 'the configured provider is reported');
    assert.strictEqual(typeof info.decider, 'string');
    assert.ok(info.decider.trim().length > 0, 'the configured decider is reported');
  });

  it('caches the configured provider pair until Freefall inputs change', { skip: !adapter }, async () => {
    const home = fs.mkdtempSync(path.join(root, 'pair-cache-'));
    const env = {
      ...process.env,
      HOME: home,
      USERPROFILE: home,
      DANAVAM_HOME: path.join(home, '.danavam'),
      DANAVAM_FREEFALL_HOME: path.join(home, 'freefall'),
      DANAVAM_FREEFALL_PYTHON: process.execPath,
      DANAVAM_FREEFALL_BIN: process.execPath,
      DANAVAM_FREEFALL_DISABLED: '',
      FREEFALL_PROVIDER: '',
      FREEFALL_DECIDER: ''
    };
    const calls = [];
    const runInfo = async (request, info, options) => {
      calls.push({ request, env: options.env });
      return { ok: true, provider: 'openrouter:cache-test', decider: 'local' };
    };
    adapter._internal.clearProviderInfoCache();
    const first = await adapter.providerInfo({ env, runInfo });
    const second = await adapter.providerInfo({ env, runInfo });
    assert.deepStrictEqual(first, { provider: 'openrouter:cache-test', decider: 'local' });
    assert.deepStrictEqual(second, first);
    assert.strictEqual(calls.length, 1, 'a second approval card reuses the cached pair');
    assert.deepStrictEqual(calls[0].request, { op: 'config' });
    assert.strictEqual(calls[0].env, env, 'the bridge child still gets the caller environment');

    const config = path.join(home, '.config', 'freefall', 'config.toml');
    fs.mkdirSync(path.dirname(config), { recursive: true });
    fs.writeFileSync(config, 'provider = "openai:other"\n');
    await adapter.providerInfo({ env, runInfo });
    assert.strictEqual(calls.length, 2, 'editing the config re-reads the pair');

    await adapter.providerInfo({ env: { ...env, FREEFALL_PROVIDER: 'groq:vision' }, runInfo });
    assert.strictEqual(calls.length, 3, 'changing FREEFALL_PROVIDER re-reads the pair');
  });

  it('shares one bridge read between concurrent provider lookups and retries failures', { skip: !adapter }, async () => {
    const home = fs.mkdtempSync(path.join(root, 'pair-share-'));
    const env = {
      ...process.env,
      HOME: home,
      USERPROFILE: home,
      DANAVAM_HOME: path.join(home, '.danavam'),
      DANAVAM_FREEFALL_HOME: path.join(home, 'freefall'),
      DANAVAM_FREEFALL_PYTHON: process.execPath,
      DANAVAM_FREEFALL_BIN: process.execPath,
      DANAVAM_FREEFALL_DISABLED: ''
    };
    adapter._internal.clearProviderInfoCache();
    let release;
    const gate = new Promise(resolve => { release = resolve; });
    let slowCalls = 0;
    const slow = async () => {
      slowCalls++;
      await gate;
      return { ok: true, provider: 'openrouter:shared', decider: 'local' };
    };
    const pending = Promise.all([
      adapter.providerInfo({ env, runInfo: slow }),
      adapter.providerInfo({ env, runInfo: slow })
    ]);
    release();
    const [left, right] = await pending;
    assert.deepStrictEqual(left, { provider: 'openrouter:shared', decider: 'local' });
    assert.deepStrictEqual(right, left);
    assert.strictEqual(slowCalls, 1, 'concurrent callers share one bridge read');

    adapter._internal.clearProviderInfoCache();
    let flakyCalls = 0;
    const flaky = async () => {
      flakyCalls++;
      if (flakyCalls === 1) throw new Error('bridge died');
      return { ok: true, provider: 'openrouter:retry', decider: 'local' };
    };
    assert.deepStrictEqual(await adapter.providerInfo({ env, runInfo: flaky }), { provider: null, decider: null });
    assert.deepStrictEqual(await adapter.providerInfo({ env, runInfo: flaky }), { provider: 'openrouter:retry', decider: 'local' });
    assert.strictEqual(flakyCalls, 2, 'a failed read is not cached');
  });

  it('keeps the status answer when display discovery is slow', { skip: !adapter }, async () => {
    const home = fs.mkdtempSync(path.join(root, 'status-'));
    const env = {
      ...process.env,
      HOME: home,
      USERPROFILE: home,
      DANAVAM_HOME: path.join(home, '.danavam'),
      DANAVAM_FREEFALL_HOME: path.join(home, 'freefall'),
      DANAVAM_FREEFALL_PYTHON: process.execPath,
      DANAVAM_FREEFALL_BIN: process.execPath,
      DANAVAM_FREEFALL_DISABLED: '',
      FREEFALL_PROVIDER: '',
      FREEFALL_DECIDER: ''
    };
    fs.mkdirSync(env.DANAVAM_FREEFALL_HOME, { recursive: true });

    const slowCalls = [];
    const slowInfo = async request => {
      slowCalls.push(request.op);
      if (request.op === 'info') throw new Error('Freefall bridge timed out after 5000ms');
      return { ok: true, provider: 'openrouter:status-pair', decider: 'local' };
    };
    adapter._internal.clearProviderInfoCache();
    const slow = await adapter.status({ env, runInfo: slowInfo });
    assert.strictEqual(slow.available, true);
    assert.strictEqual(slow.provider, 'openrouter:status-pair', 'the light config op still names the pair');
    assert.strictEqual(slow.decider, 'local');
    assert.match(slow.displaysError, /timed out/);
    assert.deepStrictEqual(slow.displays, []);
    assert.strictEqual(slow.error, null, 'a slow display read is not a general error');
    assert.deepStrictEqual(slowCalls, ['info', 'config']);

    const fastCalls = [];
    const fastInfo = async request => {
      fastCalls.push(request.op);
      return {
        ok: true,
        version: '9.9.9',
        platform: 'win32',
        python: '3.11.9',
        provider: 'bridge:pair',
        decider: 'bridge-decider',
        displays: [{ display_id: 1, width_pt: 100, height_pt: 50, scale: 1, is_main: true }],
        cursor: { x: 4, y: 5 }
      };
    };
    adapter._internal.clearProviderInfoCache();
    const fast = await adapter.status({ env, runInfo: fastInfo });
    assert.deepStrictEqual(fastCalls, ['info'], 'a successful info read needs no extra config call');
    assert.strictEqual(fast.version, '9.9.9');
    assert.strictEqual(fast.provider, 'bridge:pair');
    assert.strictEqual(fast.decider, 'bridge-decider');
    assert.deepStrictEqual(fast.displays, [{ display_id: 1, width_pt: 100, height_pt: 50, scale: 1, is_main: true }]);
    assert.deepStrictEqual(fast.cursor, { x: 4, y: 5 });
    assert.strictEqual(fast.displaysError, null);
    assert.ok(Array.isArray(fast.running));
    assert.deepStrictEqual(adapter.running(), fast.running, 'stop --list uses the same bridge-free running list');
    adapter._internal.clearProviderInfoCache();
  });

  it('passes Danavam provider keys to Freefall children without exporting them', { skip: !adapter }, () => {
    const keyHome = fs.mkdtempSync(path.join(root, 'keys-'));
    fs.mkdirSync(path.join(keyHome, '.claude'), { recursive: true });
    fs.writeFileSync(path.join(keyHome, '.claude', 'nvidia-key.txt'), 'nvapi-test-secret-value\n');
    const env = adapter._internal.childEnv({
      HOME: keyHome,
      USERPROFILE: keyHome,
      DANAVAM_HOME: path.join(keyHome, 'home'),
      NVIDIA_API_KEY: '',
      GROQ_API_KEY: ''
    });
    assert.strictEqual(env.NVIDIA_API_KEY, 'nvapi-test-secret-value');
    assert.strictEqual(env.PYTHONIOENCODING, 'utf-8');
    // An explicit environment variable already set by the user wins.
    const explicit = adapter._internal.childEnv({ HOME: keyHome, USERPROFILE: keyHome, NVIDIA_API_KEY: 'from-user-env' });
    assert.strictEqual(explicit.NVIDIA_API_KEY, 'from-user-env');
  });

  it('exposes desktop tools through the MCP bridge only in Full access', { skip: !READY, timeout: 30000 }, async () => {
    const browserTools = require('../lib/browser-tools');
    const mcp = require('../lib/browser-mcp');
    const desktopNames = Object.values(adapter.MCP_TOOL_NAMES);
    assert.deepStrictEqual(desktopNames.sort(), [
      'desktop_act', 'desktop_observe', 'desktop_status', 'desktop_stop', 'desktop_task'
    ]);
    assert.deepStrictEqual(adapter.mcpToolNames('default'), []);
    assert.deepStrictEqual(adapter.mcpToolNames('plan'), []);
    assert.deepStrictEqual(adapter.mcpToolNames('bypassPermissions').sort(), desktopNames);
    assert.match(adapter.mcpPrompt(), /desktop/i);

    const safe = browserTools.allowedToolNames('default');
    for (const name of desktopNames) assert.ok(!safe.includes(name), `${name} must not be in Safe mode`);
    const full = browserTools.allowedToolNames('bypassPermissions');
    for (const name of desktopNames) assert.ok(full.includes(name), `${name} must be in Full access`);
    assert.ok(browserTools.mcpAllowedTools('bypassPermissions').includes('mcp__danavam-browser__desktop_task'));

    assert.strictEqual(adapter.approveMcpApproval({ category: 'financial' }, 'bypassPermissions'), null);
    const denied = adapter.approveMcpApproval({ category: 'desktop-control', tool: 'desktop.act' }, 'default');
    assert.strictEqual(denied.approved, false);
    assert.match(denied.reason, /Full access/i);
    const allowed = adapter.approveMcpApproval({
      category: 'desktop-control',
      tool: 'desktop.act',
      summary: 'click 10 10',
      sessionId: 'mcp-test'
    }, 'bypassPermissions');
    assert.strictEqual(allowed.approved, true);
    assert.strictEqual(allowed.decidedBy, 'auto-approve');

    const env = { ...process.env, HOME: root, USERPROFILE: root, DANAVAM_HOME: path.join(root, 'home') };
    const safeExecutor = mcp.createExecutor({ env, workingDir: sandbox, permissionMode: 'default' });
    const fullExecutor = mcp.createExecutor({ env, workingDir: sandbox, permissionMode: 'bypassPermissions' });
    try {
      const desktopInfo = { category: 'desktop-control', tool: 'desktop.act', summary: 'click 10 10', sessionId: 'mcp-exec' };
      const safeAnswer = await safeExecutor.approvalHandler(desktopInfo);
      assert.strictEqual(safeAnswer.approved, false);
      const fullAnswer = await fullExecutor.approvalHandler(desktopInfo);
      assert.strictEqual(fullAnswer.approved, true);
      assert.strictEqual(fullAnswer.decidedBy, 'auto-approve');
      // Browser financial rules stay refused in every mode.
      const financial = await fullExecutor.approvalHandler({ category: 'financial', tool: 'browser.click' });
      assert.strictEqual(financial.approved, false);
    } finally {
      await safeExecutor.closeAllSessions();
      await fullExecutor.closeAllSessions();
    }
  });

  it('asks for approval before any desktop.act and reports refusals as security blocks', { skip: !READY, timeout: 120000 }, async () => {
    const executor = getLiveExecutor();
    const requests = [];
    let approve = false;
    const previous = executor.approvalHandler;
    executor.approvalHandler = async info => { requests.push(info); return approve; };
    try {
      await assert.rejects(
        () => executor.execute('desktop.act', { lines: ['wait 10'] }, { sessionId: 'noapproval', workingDir: sandbox }),
        error => {
          assert.strictEqual(error.securityBlock, true);
          assert.strictEqual(error.approvalDenied, true);
          assert.strictEqual(error.approvalCategory, 'desktop-control');
          return true;
        }
      );
      assert.strictEqual(requests.length, 1);
      assert.strictEqual(requests[0].category, 'desktop-control');
      assert.strictEqual(requests[0].tool, 'desktop.act');

      // desktop.observe does not need approval.
      approve = true;
      const before = requests.length;
      const shot = await executor.execute('desktop.observe', { base64: false }, { sessionId: 'obs', workingDir: sandbox });
      assert.strictEqual(requests.length, before, 'observe needs no approval');
      assert.ok(shot.size > 0);
      assert.strictEqual(shot.type, 'jpeg');
    } finally {
      executor.approvalHandler = previous;
    }
  });
});

describe('Platforms Freefall can really act on', () => {
  // Freefall injects input with pywin32 on Windows and Quartz (pyobjc) on
  // macOS, and its Python package declares pyobjc for darwin only. On Linux a
  // live step used to be approved by the user and then fail deep inside Python
  // with an import error. Looking still works there, so only the input is
  // refused - and with a reason a person can read.
  it('names which platforms can move the mouse', function () {
    if (!adapter) return this.skip();
    assert.strictEqual(adapter.inputSupported('win32'), true);
    assert.strictEqual(adapter.inputSupported('darwin'), true);
    assert.strictEqual(adapter.inputSupported('linux'), false);
    assert.strictEqual(adapter.inputSupported('freebsd'), false);
    assert.strictEqual(adapter.probe().inputSupported, adapter.inputSupported(process.platform));
  });

  it('refuses desktop.act and drive mode where there is no input backend', async function () {
    if (!adapter) return this.skip();
    // Run the Linux behaviour on whatever machine this is, by telling the
    // adapter it is on Linux. That is the whole point: the refusal has to be
    // right on a platform the developer is probably not using.
    const realPlatform = process.platform;
    Object.defineProperty(process, 'platform', { value: 'linux', configurable: true });
    try {
      assert.strictEqual(adapter.probe().inputSupported, false);
      // The platform answer comes before "install Freefall": installing it
      // would not make the mouse move either.
      await assert.rejects(
        () => adapter.execute('desktop.act', { lines: ['click 10 10'] }, { workingDir: process.cwd() }),
        error => {
          assert.match(error.message, /desktop\.act needs Windows or macOS/);
          assert.match(error.message, /desktop\.observe and desktop\.task with mode "dry-run" or "guide" still work/);
          assert.strictEqual(error.code, 'FREEFALL_INPUT_UNSUPPORTED');
          return true;
        }
      );
      await assert.rejects(
        () => adapter.execute('desktop.task', { task: 'open notepad', mode: 'drive' }, { workingDir: process.cwd() }),
        /desktop\.task in drive mode needs Windows or macOS/
      );
      // Looking and planning are not refused: capture works on Linux. They are
      // not executed here - on a machine with Freefall installed a dry run
      // really runs - so the gate is checked through the modes it offers and
      // through the dashboard's own test.
      const status = await adapter.status();
      assert.strictEqual(status.inputSupported, false);
      assert.ok(!status.modes.includes('drive'), 'drive is not offered without an input backend');
      assert.ok(status.modes.includes('dry-run'), 'dry-run is still offered');
    } finally {
      Object.defineProperty(process, 'platform', { value: realPlatform, configurable: true });
    }
    // Back on the real platform, drive is offered again where input works.
    if (adapter.inputSupported(realPlatform)) {
      const status = await adapter.status();
      assert.strictEqual(status.inputSupported, true);
    }
  });
});

describe('Freefall bridge and desktop tools (live)', () => {
  it('captures a JPEG and saves it only inside the working folder', { skip: !READY, timeout: 120000 }, async () => {
    const executor = getLiveExecutor();
    const shot = await executor.execute('desktop.observe', { base64: true, path: 'shots/screen.jpg' }, { sessionId: 'capture', workingDir: sandbox });
    assert.strictEqual(shot.type, 'jpeg');
    assert.ok(shot.size > 0);
    assert.ok(shot.width > 0 && shot.height > 0);
    assert.ok(shot.base64.startsWith('data:image/jpeg;base64,'), 'vision-compatible data URI');
    const saved = path.join(sandbox, 'shots', 'screen.jpg');
    assert.strictEqual(shot.path, saved);
    assert.strictEqual(fs.statSync(saved).size, shot.size);

    await assert.rejects(
      () => executor.execute('desktop.observe', { base64: false, path: '../outside.jpg' }, { sessionId: 'capture', workingDir: sandbox }),
      error => error.securityBlock === true || /outside the working directory/i.test(error.message)
    );
  });

  it('runs harmless desktop.act lines and refuses risky ones via the safety gate', { skip: !READY, timeout: 90000 }, async () => {
    const executor = getLiveExecutor();
    const approved = [];
    const previous = executor.approvalHandler;
    executor.approvalHandler = async info => { approved.push(info); return true; };
    try {
      await runActChecks(executor, approved);
    } finally {
      executor.approvalHandler = previous;
    }
  });

  async function runActChecks(executor, approved) {
    const result = await executor.execute('desktop.act', { lines: ['wait 10'] }, { sessionId: 'act', workingDir: sandbox });
    assert.strictEqual(result.ok, true);
    assert.strictEqual(result.results.length, 1);
    assert.strictEqual(result.results[0].status, 'ok');
    assert.strictEqual(approved.length, 1);
    assert.strictEqual(approved[0].category, 'desktop-control');

    await assert.rejects(
      () => executor.execute('desktop.act', { lines: ['press ctrl+shift+delete'] }, { sessionId: 'act', workingDir: sandbox }),
      error => {
        assert.strictEqual(error.securityBlock, true);
        assert.strictEqual(error.denied, true);
        assert.match(error.message, /refused/i);
        return true;
      }
    );
    // Validation errors are ordinary errors, not security blocks.
    await assert.rejects(
      () => executor.execute('desktop.act', { lines: ['not a real command'] }, { sessionId: 'act', workingDir: sandbox }),
      error => error.securityBlock !== true && /failed/i.test(error.message)
    );
  }

  it('runs desktop.task as a dry run with the scripted fake provider', { skip: !READY, timeout: 120000 }, async () => {
    const executor = getLiveExecutor();
    const approved = [];
    const previous = executor.approvalHandler;
    executor.approvalHandler = async info => { approved.push(info); return true; };
    try {
      const env = { ...process.env, HOME: root, USERPROFILE: root, DANAVAM_HOME: path.join(root, 'home') };
      const result = await executor.execute('desktop.task', {
        task: 'say hello and stop',
        provider: 'fake:demo',
        decider: 'local',
        dryRun: true,
        maxTurns: 1
      }, { sessionId: 'task', workingDir: sandbox, env });
      // One approval before the task starts, from lib/approvals.js.
      assert.strictEqual(approved.length, 1);
      assert.strictEqual(approved[0].category, 'desktop-control');
      assert.strictEqual(result.dryRun, true);
      assert.strictEqual(result.ok, true, result.summary || result.output);
      assert.strictEqual(result.status, 'done');
      assert.ok(result.taskId);
      // The v1 session is the path now: it reports turns and commands rather
      // than a process exit code, and carries the agent's own notes back.
      assert.strictEqual(result.path, 'session');
      assert.strictEqual(result.mode, 'dry-run');
      assert.ok(result.turns > 0 && result.commands > 0);
      assert.ok(Array.isArray(result.notes));
    } finally {
      executor.approvalHandler = previous;
    }
  });

  it('desktop.status and desktop.stop report readiness and running tasks', { skip: !READY, timeout: 30000 }, async () => {
    const executor = getLiveExecutor();
    const status = await executor.execute('desktop.status', {}, { sessionId: 'status', workingDir: sandbox });
    assert.strictEqual(status.available, true);
    assert.ok(Array.isArray(status.displays) && status.displays.length >= 1);
    assert.ok(Array.isArray(status.running));
    const stopped = await executor.execute('desktop.stop', { all: true }, { sessionId: 'status', workingDir: sandbox });
    assert.strictEqual(stopped.ok, true);
    assert.strictEqual(typeof stopped.stopped, 'number');
  });
});

describe('Desktop results in Jarvis and the proxy', () => {
  it('summarizes desktop tool results in plain text', () => {
    const observe = { path: 'shots/screen.jpg', size: 4200, width: 1280, height: 720, type: 'jpeg', base64: 'data:image/jpeg;base64,AAAA' };
    assert.match(jarvis.summarizeToolResult('desktop.observe', observe), /screen\.jpg.*1280x720.*4200 bytes/);
    assert.match(jarvis.summarizeToolResult('desktop.observe', { ...observe, path: null }), /screen captured.*1280x720/);
    assert.match(jarvis.summarizeToolResult('desktop.act', { ok: true, results: [{}, {}], backend: 'sendinput' }), /2 desktop action.*sendinput/);
    assert.match(jarvis.summarizeToolResult('desktop.task', { ok: true, status: 'done', summary: 'opened Notepad', turns: 2 }), /done.*opened Notepad.*2 turn/);
    assert.match(jarvis.summarizeToolResult('desktop.stop', { ok: true, stopped: 3 }), /stopped 3 desktop/);
    assert.match(jarvis.summarizeToolResult('desktop.status', { available: true, version: '0.3.0', running: [] }), /Freefall 0\.3\.0 ready/);
    assert.match(jarvis.summarizeToolResult('desktop.status', { available: false, reason: 'Freefall missing' }), /unavailable: Freefall missing/);

    assert.match(proxyServer.summarizeToolResult('desktop.observe', observe), /saved screen\.jpg.*1280x720.*4200 bytes/);
    assert.match(proxyServer.summarizeToolResult('desktop.act', { results: [{}] }), /1 desktop action/);
    assert.match(proxyServer.summarizeToolResult('desktop.task', { ok: true, status: 'done', summary: 'opened Notepad', dryRun: true }), /dry run.*opened Notepad/);
  });

  it('strips screenshot base64 from text-only tool results', () => {
    const stripped = proxyServer.stripImageData({ size: 4200, type: 'jpeg', base64: 'data:image/jpeg;base64,AAAA' });
    assert.strictEqual(stripped.base64, undefined);
    assert.strictEqual(stripped.imageOmitted, true);
    assert.strictEqual(stripped.size, 4200);
    assert.strictEqual(proxyServer.stripImageData({ ok: true }).ok, true);
  });

  it('shows the screenshot to a vision model and hides it from a blind one', () => {
    // Jarvis used to drop every screenshot, so it could only guess where to
    // click on the desktop. A tool message cannot carry an image, so the
    // picture goes to a vision model as an image part in the next message.
    const uri = 'data:image/jpeg;base64,' + Buffer.alloc(900, 7).toString('base64');
    const blind = jarvis.withoutImageData({ base64: uri, width: 1280, height: 720 }, { vision: false });
    assert.strictEqual(blind.base64, undefined);
    assert.strictEqual(blind.width, 1280);
    assert.match(blind.note, /cannot see pictures/);
    const seeing = jarvis.withoutImageData({ base64: uri, width: 1280 }, { vision: true });
    assert.strictEqual(seeing.base64, undefined);
    assert.match(seeing.note, /follows as a picture/);
    assert.strictEqual(jarvis.imageDataUri({ base64: uri }), uri);
    assert.strictEqual(jarvis.imageDataUri({ base64: 'data:text/plain;base64,AA' }), null);
    assert.strictEqual(jarvis.imageDataUri({ ok: true }), null);

    const messages = [];
    assert.strictEqual(jarvis.showImageTo(messages, { tool: 'desktop.observe', result: { base64: uri } }), true);
    assert.strictEqual(messages.length, 1);
    assert.strictEqual(messages[0].role, 'user');
    assert.deepStrictEqual(messages[0].content.map(part => part.type), ['text', 'image_url']);
    assert.strictEqual(messages[0].content[1].image_url.url, uri);
    assert.match(messages[0].content[0].text, /desktop\.observe/);

    // Only the newest picture is carried; older ones keep their caption only,
    // so a long conversation does not grow by megabytes per screenshot.
    jarvis.showImageTo(messages, { tool: 'desktop.observe', result: { base64: uri } });
    assert.strictEqual(messages.length, 2);
    assert.deepStrictEqual(messages[0].content.map(part => part.type), ['text']);
    assert.match(messages[0].content[0].text, /no longer shown/);
    assert.deepStrictEqual(messages[1].content.map(part => part.type), ['text', 'image_url']);

    // An oversized image is left out rather than blowing up the request.
    assert.strictEqual(jarvis.showImageTo(messages, { tool: 'x', result: { base64: uri }, limitBytes: 10 }), false);
    assert.strictEqual(messages.length, 2);
    assert.strictEqual(jarvis.showImageTo(messages, { tool: 'x', result: { ok: true } }), false);
  });

  it('a Freefall confirmation card expires with Freefall\'s own countdown', async () => {
    // Freefall enforces a 60-second countdown on each mid-task question and
    // then answers for itself. A card that claimed Jarvis\' own 30-minute
    // approval timeout would take an "Allow" long after the step was refused
    // and tell the user something happened when nothing did.
    const service = new jarvis.JarvisService({
      env: { ...process.env, DANAVAM_HOME: path.join(root, `jarvis-deadline-${Date.now()}`) },
      executor: { execute: async () => ({ ok: true }) },
      workingDir: sandbox,
      approvalTimeoutMs: 30 * 60 * 1000
    });
    const session = service.createSession({ workingDir: sandbox });
    const seen = [];
    service.emitters.set(session.id, event => seen.push(event));

    const started = Date.now();
    const answer = service.requestApproval(session.id, {
      kind: 'action',
      tool: 'desktop.task',
      category: 'desktop-control',
      label: 'Control the mouse and keyboard on the real desktop',
      summary: 'Freefall asks before: press Delete',
      timeoutMs: 400
    });
    const card = seen.find(event => event.type === 'approval_request');
    assert.ok(card, 'the card is shown');
    const remaining = Date.parse(card.expiresAt) - started;
    assert.ok(remaining > 0 && remaining <= 1000, `the card counts down Freefall's window, got ${remaining}ms`);

    assert.strictEqual(await answer, false, 'no answer in time is a refusal');
    const timedOut = seen.find(event => event.type === 'approval_result' && event.decidedBy === 'timeout');
    assert.ok(timedOut, 'the refusal is reported as a timeout, not a denial');

    // A card with no window of its own still gets the full approval timeout.
    const longSession = service.createSession({ workingDir: sandbox });
    const longSeen = [];
    service.emitters.set(longSession.id, event => longSeen.push(event));
    const pending = service.requestApproval(longSession.id, { kind: 'action', tool: 'system.write', category: 'credentials', label: 'x', summary: 'y' });
    const longCard = longSeen.find(event => event.type === 'approval_request');
    assert.ok(Date.parse(longCard.expiresAt) - Date.now() > 60000, 'an ordinary card keeps the long timeout');
    service.decideApproval(longSession.id, longCard.id, false, { by: 'ui' });
    assert.strictEqual(await pending, false);
  });

  it('stops a conversation\'s desktop tasks when the conversation is stopped or deleted', async () => {
    const stopped = [];
    const executor = {
      stopSessionCommands: async id => { stopped.push(id); return 1; }
    };
    const service = new jarvis.JarvisService({
      env: { ...process.env, DANAVAM_HOME: path.join(root, 'jarvis-home') },
      executor,
      workingDir: sandbox
    });
    service.stop('jv_stoptask1');
    await new Promise(resolve => setImmediate(resolve));
    assert.deepStrictEqual(stopped, ['jv_stoptask1']);
    service.deleteSession('jv_stoptask2');
    await new Promise(resolve => setImmediate(resolve));
    assert.deepStrictEqual(stopped, ['jv_stoptask1', 'jv_stoptask2']);
  });
});

describe('danavam freefall CLI', () => {
  it('prints desktop readiness with status', { timeout: 30000 }, () => {
    const env = {
      ...process.env,
      HOME: root,
      USERPROFILE: root,
      DANAVAM_HOME: path.join(root, 'home')
    };
    delete env.DANAVAM_FREEFALL_DISABLED;
    const result = spawnSync(process.execPath, [path.join(__dirname, '..', 'bin', 'cli.js'), 'freefall', 'status'], {
      cwd: path.join(__dirname, '..'),
      env,
      encoding: 'utf8'
    });
    assert.strictEqual(result.status, 0, result.stderr);
    assert.match(result.stdout, /Freefall/);
    if (probe.available) {
      assert.match(result.stdout, /Available:.*YES/);
      assert.match(result.stdout, /Version: 0\.3\.0/);
    } else {
      assert.match(result.stdout, /not installed|Available:.*NO/);
    }
  });

  it('plans an install without downloading anything', { timeout: 30000 }, () => {
    const env = {
      ...process.env,
      HOME: root,
      USERPROFILE: root,
      DANAVAM_HOME: path.join(root, 'home')
    };
    delete env.DANAVAM_FREEFALL_DISABLED;
    const target = path.join(root, 'install-plan');
    const result = spawnSync(
      process.execPath,
      [path.join(__dirname, '..', 'bin', 'cli.js'), 'freefall', 'install', '--dry-run', '--home', target],
      { cwd: path.join(__dirname, '..'), env, encoding: 'utf8' }
    );
    assert.strictEqual(result.status, 0, result.stderr);
    assert.match(result.stdout, /git clone/);
    assert.match(result.stdout, /pip install -e/);
    assert.match(result.stdout, /nothing was downloaded/);
    assert.ok(!fs.existsSync(target), 'a dry run must not create the checkout folder');
  });
});

describe('Freefall v1 session client', () => {
  const session = require('../lib/desktop/session');
  const { DesktopSession } = session;
  const fakeInfo = { bin: 'freefall', python: 'python', bridge: 'bridge.py', version: '0.3.0' };

  it('agrees with Freefall\'s own owner proof, so the brain accepts the session', function () {
    // The token never crosses the socket: both sides prove they hold it with
    // HMAC over their own role label. If this ever disagrees with Freefall's
    // `owner_proof`, every session would be refused as "not the brain we
    // started", so it is checked against Freefall's Python, not a copy of it.
    if (!READY) return;
    const token = 'a'.repeat(64);
    const nonce = 'b'.repeat(32);
    const script =
      'import hmac,hashlib,sys\n' +
      'app=hmac.new(sys.argv[1].encode(), b"freefall owner app\\n"+sys.argv[2].encode(), hashlib.sha256).hexdigest()\n' +
      'brain=hmac.new(sys.argv[1].encode(), b"freefall owner brain\\n"+sys.argv[2].encode(), hashlib.sha256).hexdigest()\n' +
      'print(app); print(brain)\n';
    const result = spawnSync(probe.python, ['-c', script, token, nonce], { encoding: 'utf8', timeout: 30000 });
    assert.strictEqual(result.status, 0, result.stderr);
    const [app, brain] = result.stdout.trim().split(/\r?\n/);
    assert.strictEqual(session.ownerProof(token, session.OWNER_APP_ROLE, nonce), app);
    assert.strictEqual(session.ownerProof(token, session.OWNER_BRAIN_ROLE, nonce), brain);
    assert.notStrictEqual(app, brain, 'the two role labels must give different proofs');
  });

  it('refuses to tell the brain a session is bound to one app', () => {
    // Danavam's bridge captures a display and injects globally. Claiming
    // target_app or background mode would be a false promise about privacy
    // and about where the input lands, so both are refused outright.
    assert.throws(() => new DesktopSession({ info: fakeInfo, app: 'notepad' }), /not available yet/i);
    assert.throws(() => new DesktopSession({ info: fakeInfo, mode: 'background' }), /bound to one app/i);
    const drive = new DesktopSession({ info: fakeInfo, mode: 'drive' });
    assert.strictEqual(drive.mode, 'drive');
    assert.strictEqual(drive.app, null);
    assert.strictEqual(drive.live, true);
    for (const quiet of ['dry-run', 'guide']) {
      assert.strictEqual(new DesktopSession({ info: fakeInfo, mode: quiet }).live, false, `${quiet} must post nothing`);
    }
    // An unknown mode falls back to the safe default, never to drive.
    assert.strictEqual(new DesktopSession({ info: fakeInfo, mode: 'nonsense' }).mode, 'dry-run');
  });

  it('needs a real probe and clamps the frame rate', () => {
    assert.throws(() => new DesktopSession({}), /probe with bin, python and bridge/);
    assert.strictEqual(new DesktopSession({ info: fakeInfo, fps: 99 }).fps, 6);
    assert.strictEqual(new DesktopSession({ info: fakeInfo, fps: 0 }).fps, session.DEFAULT_FPS);
  });

  it('answers a confirm.request through Danavam and never from itself', async () => {
    // This is the bug the session path exists to fix: Freefall asked
    // `[confirm] ... [y/N]` on a terminal that was not attached, so the answer
    // was always a silent no that the user never saw.
    const made = [];
    const build = handler => {
      const instance = new DesktopSession({ info: fakeInfo, mode: 'dry-run', approvalHandler: handler });
      instance._send = (type, data) => { made.push({ type, data }); return true; };
      return instance;
    };

    const approving = build(async () => ({ approved: true, reason: 'the user said yes' }));
    await approving._onConfirm({ confirm_id: 'k1', summary: 'send the email', countdown_s: 30 });
    assert.deepStrictEqual(made.at(-1), { type: 'confirm.reply', data: { confirm_id: 'k1', approved: true } });
    const approvedEvent = approving.events.find(event => event.type === 'approval');
    assert.strictEqual(approvedEvent.approved, true);
    assert.strictEqual(approvedEvent.timedOut, false);
    assert.match(approvedEvent.summary, /send the email/);

    const refusing = build(async () => false);
    await refusing._onConfirm({ confirm_id: 'k2', summary: 'delete the folder', countdown_s: 30 });
    assert.deepStrictEqual(made.at(-1), { type: 'confirm.reply', data: { confirm_id: 'k2', approved: false } });
    assert.strictEqual(refusing.events.find(event => event.type === 'approval').approved, false);
    assert.strictEqual(refusing.events.find(event => event.type === 'approval').timedOut, false);

    // No handler at all: refused, never approved by default.
    const silent = build(null);
    await silent._onConfirm({ confirm_id: 'k3', summary: 'pay the invoice', countdown_s: 30 });
    assert.deepStrictEqual(made.at(-1), { type: 'confirm.reply', data: { confirm_id: 'k3', approved: false } });
    assert.strictEqual(silent.events.find(event => event.type === 'approval').timedOut, false);

    // A handler that never answers is refused within the brain's countdown.
    const stalling = build(() => new Promise(() => {}));
    await stalling._onConfirm({ confirm_id: 'k4', summary: 'close the window', countdown_s: 1.5 });
    assert.deepStrictEqual(made.at(-1), { type: 'confirm.reply', data: { confirm_id: 'k4', approved: false } });
    const stalledEvent = stalling.events.find(event => event.confirmId === 'k4');
    assert.match(stalledEvent.reason, /no answer in time/);
    assert.strictEqual(stalledEvent.timedOut, true);

    // A handler that throws is refused too, and nothing escapes. It is not a
    // timeout, so the event says the handler failed and leaves timedOut false.
    const throwing = build(async () => { throw new Error('approval backend down'); });
    await throwing._onConfirm({ confirm_id: 'k5', summary: 'enter the password', countdown_s: 30 });
    assert.deepStrictEqual(made.at(-1), { type: 'confirm.reply', data: { confirm_id: 'k5', approved: false } });
    const thrownEvent = throwing.events.find(event => event.confirmId === 'k5');
    assert.strictEqual(thrownEvent.timedOut, false);
    assert.match(thrownEvent.reason, /approval handler failed \(approval backend down\)/);

    // A request with no id is ignored rather than answered blindly.
    const before = made.length;
    await build(async () => true)._onConfirm({ summary: 'no id here', countdown_s: 30 });
    assert.strictEqual(made.length, before);
  });

  it('never takes the process down with a brain error, and ends the task', async () => {
    // EventEmitter throws on an 'error' event with no listener, so a single
    // brain message used to be fatal. It is emitted as 'failure' instead.
    const instance = new DesktopSession({ info: fakeInfo, mode: 'dry-run' });
    const seen = [];
    instance.on('failure', entry => seen.push(entry));
    const settled = new Promise(resolve => { instance._taskWaiters.push(resolve); });
    assert.doesNotThrow(() => instance._onMessage({
      data: JSON.stringify({ type: 'error', data: { code: 'dry_run_only', message: 'scripted model' } })
    }));
    const outcome = await settled;
    assert.strictEqual(outcome.status, 'failed');
    assert.strictEqual(outcome.code, 'dry_run_only');
    assert.strictEqual(seen.length, 1);
    assert.strictEqual(seen[0].type, 'error');

    // An audio error belongs to voice input this client never sends, so it is
    // recorded and does not end the task.
    const other = new DesktopSession({ info: fakeInfo, mode: 'dry-run' });
    other.on('failure', () => {});
    let ended = false;
    other._taskWaiters.push(() => { ended = true; });
    other._onMessage({ data: JSON.stringify({ type: 'error', data: { code: 'audio', message: 'No speech heard' } }) });
    assert.strictEqual(ended, false);
    assert.strictEqual(other.events.at(-1).code, 'audio');
  });

  it('refuses a brain that cannot prove it is the one Danavam started', async () => {
    const instance = new DesktopSession({ info: fakeInfo, mode: 'dry-run' });
    instance.on('failure', () => {});
    instance._send = () => true;
    instance.stop = async () => ({ ok: true, stopped: true });
    const refused = new Promise((resolve, reject) => {
      instance._createdResolve = () => resolve('accepted');
      instance._createdReject = error => resolve(error.message);
    });
    instance._onCreated({ session: 's_1', brain: 'freefall/0.2', owner_proof: 'f'.repeat(64) });
    assert.match(await refused, /did not prove it is the one Danavam started/);
    assert.strictEqual(instance.events.some(event => event.type === 'ready'), false);

    // The real proof is accepted, and only then is the session ready.
    const good = new DesktopSession({ info: fakeInfo, mode: 'dry-run' });
    const accepted = new Promise(resolve => { good._createdResolve = () => resolve(true); good._createdReject = () => resolve(false); });
    good._onCreated({
      session: 's_2',
      brain: 'freefall/0.2',
      owner_proof: session.ownerProof(good._ownerToken, session.OWNER_BRAIN_ROLE, good._nonce)
    });
    assert.strictEqual(await accepted, true);
    assert.strictEqual(good.events.find(event => event.type === 'ready').session, 's_2');
  });

  it('asks the OS for a free loopback port and waits for a listener', async () => {
    const port = await session.freePort();
    assert.ok(Number.isInteger(port) && port > 0 && port < 65536, `bad port ${port}`);
    await assert.rejects(
      () => session.waitForPort(port, 400),
      /did not listen/,
      'nothing is listening there yet, so waiting must time out'
    );
    const net = require('net');
    const server = net.createServer();
    await new Promise(resolve => server.listen(port, '127.0.0.1', resolve));
    try {
      await session.waitForPort(port, 3000);
    } finally {
      await new Promise(resolve => server.close(resolve));
    }
  });

  it('builds a binary frame the brain can parse', () => {
    // 13-byte big-endian header: kind uint8, ts float64, seq uint32, then JPEG.
    assert.strictEqual(session.MEDIA_HEADER_BYTES, 13);
    assert.strictEqual(session.MEDIA_KIND_SCREEN, 1);
    const header = Buffer.alloc(session.MEDIA_HEADER_BYTES);
    header.writeUInt8(session.MEDIA_KIND_SCREEN, 0);
    header.writeDoubleBE(1.5, 1);
    header.writeUInt32BE(7, 9);
    assert.strictEqual(header.readUInt8(0), 1);
    assert.strictEqual(header.readDoubleBE(1), 1.5);
    assert.strictEqual(header.readUInt32BE(9), 7);
  });

  it('keeps the newest captured frame for a live viewer and forgets it on stop', async () => {
    const instance = new DesktopSession({ info: fakeInfo, mode: 'dry-run' });
    const sent = [];
    instance.ws = { readyState: 1, send(data) { sent.push(data); }, close() {} };
    instance.bridge = {
      ready: false,
      stop() {},
      request: async () => ({
        ok: true,
        seq: 7,
        jpeg: Buffer.from([0xff, 0xd8, 0xff, 0xd9]).toString('base64'),
        mime: 'image/jpeg',
        width: 1280,
        height: 720
      })
    };
    let duringEvent = null;
    instance.on('frame', () => { duringEvent = instance.latestFrame(); });
    assert.strictEqual(instance.latestFrame(), null);
    await instance._sendFrame();
    assert.ok(duringEvent, 'the frame is available when the frame event fires');
    assert.deepStrictEqual([...duringEvent.buffer], [0xff, 0xd8, 0xff, 0xd9]);
    const frame = instance.latestFrame();
    assert.ok(frame.at > 0);
    assert.strictEqual(frame.seq, 7);
    assert.strictEqual(frame.mime, 'image/jpeg');
    assert.strictEqual(frame.width, 1280);
    assert.strictEqual(frame.height, 720);
    assert.strictEqual(sent.length, 2, 'the frame and its metadata still go to the brain');
    await instance.stop('test done');
    assert.strictEqual(instance.latestFrame(), null);
  });

  it('picks the newest live session frame for the requested session id', () => {
    if (!adapter) return;
    assert.strictEqual(typeof adapter.latestFrame, 'function');
    const at = Date.now();
    const older = { at, buffer: Buffer.from([1]) };
    const newer = { at: at + 10, buffer: Buffer.from([2]) };
    const records = [
      { sessionId: 'other', session: { latestFrame: () => older } },
      { sessionId: 'wanted', session: { latestFrame: () => older } },
      { sessionId: 'wanted', session: { latestFrame: () => newer } },
      { sessionId: 'wanted', session: { latestFrame: () => null } },
      { sessionId: 'wanted', session: {} }
    ];
    assert.strictEqual(adapter._internal.latestFrameFrom(records, 'wanted'), newer);
    assert.strictEqual(adapter._internal.latestFrameFrom(records, ''), null);
    assert.strictEqual(adapter.latestFrame('nobody'), null);
  });
});

describe('Desktop session security invariants', () => {
  const fs2 = require('fs');
  const source = fs2.readFileSync(path.join(__dirname, '..', 'lib', 'desktop', 'session.js'), 'utf8');

  it('builds its brain address from 127.0.0.1 and nothing else', () => {
    // The brain is spawned by Danavam and must only ever be reached on
    // loopback. No host from a config file, an environment variable or a
    // protocol message may end up in the URL or the spawn arguments.
    assert.match(source, /const LOOPBACK = '127\.0\.0\.1'/);
    const urls = source.match(/ws:\/\/[^`'"\s]*/g) || [];
    for (const url of urls) {
      assert.ok(
        url.startsWith('ws://${LOOPBACK}') || url.startsWith('ws://127.0.0.1'),
        `the session socket must be loopback, found ${url}`
      );
    }
    assert.match(source, /'--host', LOOPBACK/, 'the brain must be told to bind loopback');
    assert.doesNotMatch(source, /0\.0\.0\.0/, 'nothing here may bind every interface');
  });

  it('keeps the owner token out of the socket and proves both directions', () => {
    // The token goes to the brain through the environment only; each side
    // proves it holds the token over its own role label.
    assert.match(source, /FREEFALL_OWNER_TOKEN: this\._ownerToken/);
    assert.match(source, /owner_proof: ownerProof\(this\._ownerToken, OWNER_APP_ROLE, this\._nonce\)/);
    assert.match(source, /OWNER_BRAIN_ROLE/, 'the brain\'s answering proof must be checked');
    assert.match(source, /timingSafeEqual/, 'proof comparison must not leak timing');
    // The raw token is never put into an envelope.
    assert.doesNotMatch(source, /owner_token:/);
  });

  it('never claims an app binding or an element table it cannot deliver', () => {
    // Freefall trusts a client that declares these. Danavam's bridge captures
    // a display and injects globally, so declaring them would be a false
    // promise about privacy and about where the input lands.
    assert.match(source, /target_app: null/);
    assert.match(source, /capture: 'screen'/);
    assert.doesNotMatch(source, /'ax\.elements'/);
    assert.doesNotMatch(source, /capture: 'app'/);
  });

  it('ships no credential in the desktop code', () => {
    // lib/ is inside package.json's files whitelist, so everything here is
    // published. test/security.test.js walks the whole tree; this is the
    // narrow, fast check for the files this change added.
    for (const name of ['index.js', 'session.js', 'install.js', 'bridge.py']) {
      const text = fs2.readFileSync(path.join(__dirname, '..', 'lib', 'desktop', name), 'utf8');
      assert.doesNotMatch(text, /sk-[A-Za-z0-9]{16,}|nvapi-[A-Za-z0-9]{16,}|gsk_[A-Za-z0-9]{16,}/, `${name} must hold no key`);
    }
  });
});

describe('Freefall bridge in serve mode', () => {
  const { BridgeClient } = require('../lib/desktop/session');
  let bridge = null;

  after(() => { if (bridge) { bridge.stop(); bridge = null; } });

  it('answers many requests on one long-lived process', { timeout: 120000 }, async () => {
    if (!READY) return;
    bridge = new BridgeClient({
      python: probe.python,
      bridge: probe.bridge,
      mode: 'dry-run',
      env: { ...process.env, PYTHONIOENCODING: 'utf-8', PYTHONUTF8: '1' }
    });
    await bridge.start();
    assert.strictEqual(bridge.ready, true);

    const ping = await bridge.request('ping');
    assert.strictEqual(ping.ok, true);
    assert.strictEqual(ping.live, false, 'a dry-run session must post nothing');

    const info = await bridge.request('info');
    assert.strictEqual(info.ok, true);
    assert.ok(Array.isArray(info.displays) && info.displays.length > 0);

    const state = await bridge.request('state');
    assert.strictEqual(state.ok, true);
    assert.deepStrictEqual(state.held, [], 'nothing is held at rest');
    assert.strictEqual(typeof state.pointer.x, 'number');

    // Frames carry a strictly increasing sequence: the brain rejects a repeat.
    const first = await bridge.request('frame', { base64: false });
    const second = await bridge.request('frame', { base64: false });
    assert.strictEqual(first.ok, true);
    assert.ok(second.seq > first.seq, `${second.seq} must follow ${first.seq}`);
    assert.ok(first.width > 0 && first.height > 0);

    const withImage = await bridge.request('frame');
    assert.ok(Buffer.from(String(withImage.jpeg), 'base64').length > 100, 'a frame must carry real JPEG bytes');
  });

  it('plans in dry-run, and refuses a line that is not a command', { timeout: 60000 }, async () => {
    if (!READY || !bridge) return;
    const reply = await bridge.request('exec', {
      cmds: [
        { cmd_id: 'c1', line: 'move 400 300' },
        { cmd_id: 'c2', line: 'rm -rf /' },
        { cmd_id: 'c3', line: 'say "hello"' },
        { cmd_id: 'c4', line: '' }
      ]
    });
    assert.strictEqual(reply.ok, true);
    const byId = Object.fromEntries(reply.results.map(result => [result.cmd_id, result]));
    assert.strictEqual(byId.c1.ok, true);
    assert.strictEqual(byId.c1.observed.via, 'dry-run', 'dry-run plans the line and posts nothing');
    assert.deepStrictEqual(byId.c1.observed.planned, ['move 400 300']);
    assert.strictEqual(byId.c2.ok, false);
    assert.strictEqual(byId.c2.error, 'bad_command');
    assert.strictEqual(byId.c3.ok, true);
    assert.strictEqual(byId.c3.text, 'hello');
    assert.strictEqual(byId.c4.ok, false);
    const bad = await bridge.request('exec', { cmds: 'not a list' });
    assert.strictEqual(bad.ok, false);
  });

  it('reports a clear error once it is stopped', async () => {
    if (!READY || !bridge) return;
    bridge.stop();
    await assert.rejects(() => bridge.request('ping'), /stopped|not running/i);
    bridge = null;
  });
});

describe('Desktop task through a real Freefall session', () => {
  it('runs a whole scripted goal and reports every step', { timeout: 180000 }, async () => {
    if (!READY) return;
    // `fake:demo` is Freefall's own scripted provider: say, move, click, type,
    // done. Deterministic, offline, and dry-run so nothing is posted.
    const seen = [];
    let liveFrame = null;
    const result = await adapter.execute('desktop.task', {
      task: 'run the scripted demo',
      mode: 'dry-run',
      provider: 'fake:demo',
      decider: 'local',
      timeoutMs: 120000
    }, {
      sessionId: 'test-session',
      workingDir: sandbox,
      confirmHandler: async () => ({ approved: false, reason: 'the test refuses every confirmation' }),
      onDesktopEvent: event => {
        if (event.type === 'frame') {
          if (!liveFrame) liveFrame = adapter.latestFrame('test-session');
          return;
        }
        seen.push(event.type);
      }
    });
    assert.strictEqual(result.path, 'session', 'the v1 session is the path desktop.task should take');
    assert.strictEqual(result.ok, true, result.summary);
    assert.strictEqual(result.status, 'done');
    assert.strictEqual(result.mode, 'dry-run');
    assert.strictEqual(result.dryRun, true);
    assert.ok(result.turns > 0 && result.commands > 0, `turns ${result.turns}, commands ${result.commands}`);
    assert.ok(result.frames > 0, 'the client must send frames for the brain to look at');
    assert.match(result.summary, /dry run finished/i);
    assert.ok(seen.includes('ready') && seen.includes('task') && seen.includes('commands'),
      `expected live progress events, got ${seen.join(',')}`);
    assert.ok(seen.includes('say'), 'the agent\'s spoken lines must reach the caller');
    assert.ok(liveFrame, 'the running session exposes its newest frame while the brain sees it');
    assert.ok(Buffer.isBuffer(liveFrame.buffer) && liveFrame.buffer.length > 100);
    assert.strictEqual(liveFrame.mime, 'image/jpeg');
    assert.ok(liveFrame.at > 0 && liveFrame.seq > 0);
    assert.strictEqual(adapter.latestFrame('test-session'), null, 'the frame is forgotten when the session stops');
    // Nothing is left running once the task is over.
    const status = await adapter.status();
    assert.deepStrictEqual((status.running || []).filter(entry => entry.sessionId === 'test-session'), []);
  });

  it('ends the task when the brain refuses, instead of waiting out the timeout', { timeout: 120000 }, async () => {
    if (!READY) return;
    // A scripted model may not drive the screen; the brain says so with
    // `dry_run_only`. The old path would have sat there until it timed out.
    const started = Date.now();
    const result = await adapter.execute('desktop.task', {
      task: 'try to drive with a scripted model',
      mode: 'drive',
      provider: 'fake:demo',
      decider: 'local',
      timeoutMs: 90000
    }, { sessionId: 'test-refused', workingDir: sandbox, confirmHandler: async () => false });
    assert.strictEqual(result.ok, false);
    assert.strictEqual(result.status, 'failed');
    assert.strictEqual(result.code, 'dry_run_only');
    assert.match(result.summary, /dry-run only/i);
    assert.ok(Date.now() - started < 80000, 'the failure must be reported at once, not after the timeout');
  });

  it('reports which path desktop.task takes, and can be forced back to the old one', async () => {
    if (!adapter) return;
    const status = await adapter.status();
    assert.strictEqual(status.taskPath, 'session');
    assert.deepStrictEqual(status.modes, ['dry-run', 'drive', 'guide']);
    assert.strictEqual(adapter._internal.sessionPathEnabled({ DANAVAM_FREEFALL_SESSION: '0' }), false);
    assert.strictEqual(adapter._internal.sessionPathEnabled({}), true);
    // The mode a caller asks for, and the safe default when they ask for none.
    assert.strictEqual(adapter._internal.resolveMode({ mode: 'guide' }), 'guide');
    assert.strictEqual(adapter._internal.resolveMode({ dryRun: true }), 'dry-run');
    assert.strictEqual(adapter._internal.resolveMode({}), 'drive');
  });
});

describe('Scheduled desktop tasks', () => {
  const scheduler = require('../lib/scheduler');
  let env;
  let home;

  before(() => {
    home = fs.mkdtempSync(path.join(root, 'sched-'));
    env = { ...process.env, HOME: home, USERPROFILE: home, DANAVAM_HOME: home };
  });

  it('creates a desktop schedule and keeps dry-run as its default', () => {
    const created = scheduler.addSchedule({
      name: 'morning-desk',
      objective: 'open the daily report',
      workingDir: sandbox,
      trigger: { type: 'cron', cron: '0 9 * * *' },
      kind: 'desktop'
    }, env);
    assert.strictEqual(created.task.kind, 'desktop');
    assert.strictEqual(created.task.desktop.mode, 'dry-run', 'a schedule must not take the mouse unless asked');
    assert.strictEqual(created.task.desktop.allowDrive, false);
    assert.strictEqual(created.enabled, false, 'schedules are created disabled');
    assert.strictEqual(created.task.desktop.timeoutMs, 600000);
  });

  it('refuses to drive the real mouse unattended unless that is asked for', () => {
    const base = {
      objective: 'click things',
      workingDir: sandbox,
      trigger: { type: 'cron', cron: '0 9 * * *' },
      kind: 'desktop'
    };
    assert.throws(
      () => scheduler.addSchedule({ ...base, name: 'd1', desktop: { mode: 'drive' } }, env),
      /allow it explicitly/,
      'nobody is watching a scheduled run, so drive must be opted into'
    );
    const allowed = scheduler.addSchedule({ ...base, name: 'd2', desktop: { mode: 'drive', allowDrive: true } }, env);
    assert.strictEqual(allowed.task.desktop.mode, 'drive');
    assert.strictEqual(allowed.task.desktop.allowDrive, true);
    // background needs an app binding Danavam cannot promise.
    assert.throws(
      () => scheduler.addSchedule({ ...base, name: 'd3', desktop: { mode: 'background' } }, env),
      /Desktop mode must be/
    );
    assert.throws(
      () => scheduler.addSchedule({ ...base, name: 'd4', kind: 'nonsense' }, env),
      /agent task or a desktop task/
    );
  });

  it('runs the desktop task itself, refuses its confirmations and never overlaps', async () => {
    const schedule = scheduler.addSchedule({
      name: 'desk-run',
      objective: 'do the thing',
      workingDir: sandbox,
      trigger: { type: 'interval', everyMinutes: 5 },
      kind: 'desktop'
    }, env);

    const calls = [];
    let release;
    const held = new Promise(resolve => { release = resolve; });
    const fakeAdapter = {
      isAvailable: () => true,
      execute: async (tool, params, context) => {
        calls.push({ tool, params, context });
        // The scheduler must refuse Freefall's safety questions: nobody is
        // there to answer them.
        const decision = await context.confirmHandler({ summary: 'delete the folder' });
        await held;
        return { ok: true, status: 'done', summary: 'did it', turns: 2, commands: 3, decision };
      }
    };
    const instance = new scheduler.Scheduler({
      env,
      store: { create: () => { throw new Error('a desktop schedule must not create a pipeline task'); } },
      spawnWorker: () => { throw new Error('a desktop schedule must not spawn a worker'); },
      log: () => {}
    });
    const original = require.cache[require.resolve('../lib/desktop')];
    require.cache[require.resolve('../lib/desktop')] = { id: 'fake', filename: 'fake', loaded: true, exports: fakeAdapter };
    try {
      const running = instance.fireDesktop(schedule, 'test');
      assert.ok(running, 'the first fire must start the task');
      // A second fire while the first is still running is skipped, so two
      // agents never fight over one mouse.
      assert.strictEqual(instance.fireDesktop(schedule, 'test again'), null);
      release();
      const result = await running;
      assert.strictEqual(result.ok, true);
      assert.strictEqual(result.decision.approved, false, 'an unattended run must refuse confirmations');
      assert.match(result.decision.reason, /unattended/i);
      assert.strictEqual(calls.length, 1);
      assert.strictEqual(calls[0].tool, 'desktop.task');
      assert.strictEqual(calls[0].params.mode, 'dry-run');
      assert.strictEqual(calls[0].context.sessionId, `schedule:${schedule.id}`);
      const saved = scheduler.findSchedule(schedule.id, env);
      assert.strictEqual(saved.lastResult, 'succeeded');
      assert.strictEqual(saved.runs, 1);
      assert.ok(saved.lastSkippedAt, 'the skipped second fire must be recorded');
    } finally {
      if (original) require.cache[require.resolve('../lib/desktop')] = original;
      else delete require.cache[require.resolve('../lib/desktop')];
    }
  });

  it('fire() answers with a handle, never the promise itself', async () => {
    // `fire` is what the webhook route, the dashboard and `schedule run` call,
    // and they put its answer in JSON or print it. A promise there serialises
    // to {} and `.slice(-6)` on it throws, so a desktop schedule must still
    // come back as a string handle (or null when it is skipped).
    const schedule = scheduler.addSchedule({
      name: 'desk-handle',
      objective: 'look at the screen',
      workingDir: sandbox,
      trigger: { type: 'interval', everyMinutes: 5 },
      kind: 'desktop'
    }, env);
    let release;
    const held = new Promise(resolve => { release = resolve; });
    const fakeAdapter = {
      isAvailable: () => true,
      execute: async () => { await held; return { ok: true, status: 'done', summary: 'looked' }; }
    };
    const instance = new scheduler.Scheduler({
      env,
      store: { create: () => { throw new Error('no pipeline task'); } },
      spawnWorker: () => { throw new Error('no worker'); },
      log: () => {}
    });
    const original = require.cache[require.resolve('../lib/desktop')];
    require.cache[require.resolve('../lib/desktop')] = { id: 'fake', filename: 'fake', loaded: true, exports: fakeAdapter };
    try {
      const handle = instance.fire(schedule, 'webhook');
      assert.strictEqual(typeof handle, 'string', 'fire must answer with a string');
      assert.strictEqual(handle, `desktop:${schedule.id}`);
      assert.strictEqual(JSON.parse(JSON.stringify({ taskId: handle })).taskId, handle);
      assert.doesNotThrow(() => handle.slice(-6));
      // A second fire while the first still runs is skipped, and skipping
      // still answers null rather than a handle.
      assert.strictEqual(instance.fire(schedule, 'webhook again'), null);
      release();
      await instance.desktopRuns.get(schedule.id);
    } finally {
      if (original) require.cache[require.resolve('../lib/desktop')] = original;
      else delete require.cache[require.resolve('../lib/desktop')];
    }
  });

  it('auto-approve answers the confirmation and is audited', async () => {
    const schedule = scheduler.addSchedule({
      name: 'desk-auto',
      objective: 'do the thing',
      workingDir: sandbox,
      trigger: { type: 'interval', everyMinutes: 5 },
      kind: 'desktop',
      options: { approvalPolicy: 'auto' }
    }, env);
    const logged = [];
    const fakeAdapter = {
      isAvailable: () => true,
      execute: async (tool, params, context) => {
        const decision = await context.confirmHandler({ summary: 'send the email' });
        return { ok: true, status: 'done', summary: 'sent', decision };
      }
    };
    const instance = new scheduler.Scheduler({
      env,
      store: { create: () => { throw new Error('no pipeline task'); } },
      spawnWorker: () => {},
      log: () => {},
      logger: { info: (message, meta) => logged.push(meta) }
    });
    const key = require.resolve('../lib/desktop');
    const original = require.cache[key];
    require.cache[key] = { id: 'fake', filename: 'fake', loaded: true, exports: fakeAdapter };
    try {
      const result = await instance.fireDesktop(schedule, 'test');
      assert.strictEqual(result.decision.approved, true);
      assert.strictEqual(result.decision.decidedBy, 'auto-approve');
      const audit = logged.find(entry => entry && entry.decidedBy === 'auto-approve');
      assert.ok(audit, 'every automatic approval must be recorded');
      assert.strictEqual(audit.scheduleId, schedule.id);
      assert.match(audit.summary, /send the email/);
    } finally {
      if (original) require.cache[key] = original;
      else delete require.cache[key];
    }
  });

  it('skips the run instead of failing when Freefall is not installed', () => {
    const schedule = scheduler.addSchedule({
      name: 'desk-missing',
      objective: 'do the thing',
      workingDir: sandbox,
      trigger: { type: 'interval', everyMinutes: 5 },
      kind: 'desktop'
    }, env);
    const key = require.resolve('../lib/desktop');
    const original = require.cache[key];
    require.cache[key] = { id: 'fake', filename: 'fake', loaded: true, exports: { isAvailable: () => false } };
    try {
      assert.strictEqual(new scheduler.Scheduler({ env, store: {}, spawnWorker: () => {}, log: () => {} }).fireDesktop(schedule, 'test'), null);
      assert.match(scheduler.findSchedule(schedule.id, env).lastResult, /not available/);
    } finally {
      if (original) require.cache[key] = original;
      else delete require.cache[key];
    }
  });
});

describe('Freefall home and installer', () => {
  const installer = require('../lib/desktop/install');

  it('keeps Danavam\'s own desktop code inside Danavam, not inside the checkout', () => {
    // The whole point of lib/desktop: re-cloning Freefall cannot delete it.
    const libDesktop = path.join(__dirname, '..', 'lib', 'desktop');
    assert.ok(fs.existsSync(path.join(libDesktop, 'index.js')), 'lib/desktop/index.js must exist');
    assert.ok(fs.existsSync(path.join(libDesktop, 'bridge.py')), 'lib/desktop/bridge.py must exist');
    assert.ok(fs.existsSync(path.join(libDesktop, 'install.js')), 'lib/desktop/install.js must exist');
    if (adapter) {
      assert.strictEqual(adapter.probe().bridge, path.join(libDesktop, 'bridge.py'));
    }
  });

  it('resolves the Freefall home from the environment, the repo, then ~/.danavam', () => {
    if (!adapter) return;
    const fake = path.join(root, 'ff-home');
    fs.mkdirSync(path.join(fake, 'src', 'freefall'), { recursive: true });
    fs.writeFileSync(path.join(fake, 'src', 'freefall', '__init__.py'), '__version__ = "9.9.9"\n');
    const env = { ...process.env, DANAVAM_FREEFALL_HOME: fake };
    assert.strictEqual(adapter.freefallHome(env), fake);
    assert.strictEqual(adapter.probe(env).version, '9.9.9');
    // With no override and no checkout anywhere, the reason names the folder
    // `danavam freefall install` writes to — not a freefall/ folder inside the
    // installed package, which reads as an instruction to clone into
    // node_modules — and names the command that fixes it.
    const bare = { HOME: root, USERPROFILE: root, PATH: '' };
    const packageDir = path.join(root, 'node_modules', 'danavam');
    const info = adapter.probe(bare, { rootDir: packageDir });
    assert.strictEqual(info.available, false);
    assert.ok(info.reason && info.reason.length > 0);
    assert.strictEqual(info.source, path.join(root, '.danavam', 'freefall'));
    assert.ok(!info.reason.includes('node_modules'), 'the reason must not point into node_modules');
    assert.match(info.reason, /danavam freefall install/);
    // An explicit home the user chose is still named as given, even when it
    // holds no checkout: that is the folder they asked Danavam to look in.
    const chosen = path.join(root, 'my-freefall');
    assert.strictEqual(
      adapter.freefallHome({ ...bare, DANAVAM_FREEFALL_HOME: chosen }, { rootDir: packageDir }),
      chosen
    );
  });

  it('honours the disable switch whatever the home says', () => {
    if (!adapter) return;
    const info = adapter.probe({ ...process.env, DANAVAM_FREEFALL_DISABLED: '1' });
    assert.strictEqual(info.available, false);
    assert.strictEqual(info.disabled, true);
  });

  it('plans clone, venv and editable install in that order', () => {
    const target = path.join(root, 'plan-target');
    const chosen = installer.plan({ home: target });
    assert.strictEqual(chosen.home, target);
    assert.strictEqual(chosen.present, false);
    assert.deepStrictEqual(chosen.steps.map(step => step.id), ['clone', 'venv', 'pip', 'freefall']);
    assert.strictEqual(chosen.steps[0].file, 'git');
    assert.ok(chosen.steps[0].args.includes(installer.DEFAULT_REPO));
    assert.ok(chosen.steps[3].args.join(' ').includes('pip install -e'));
  });

  it('plans a pull instead of a clone for a checkout that is already there', () => {
    const target = path.join(root, 'plan-existing');
    fs.mkdirSync(path.join(target, 'src', 'freefall'), { recursive: true });
    fs.writeFileSync(path.join(target, 'src', 'freefall', '__init__.py'), '__version__ = "0.0.1"\n');
    assert.strictEqual(installer.isCheckout(target), true);
    const fresh = installer.plan({ home: target });
    assert.deepStrictEqual(fresh.steps.map(step => step.id), ['venv', 'pip', 'freefall']);
    const updated = installer.plan({ home: target, update: true });
    assert.deepStrictEqual(updated.steps.map(step => step.id), ['update', 'venv', 'pip', 'freefall']);
    assert.ok(updated.steps[0].args.includes('--ff-only'));
  });

  it('defaults to ~/.danavam/freefall and never to the repo checkout', () => {
    const home = installer.defaultHome({ HOME: root, USERPROFILE: root });
    assert.strictEqual(home, path.join(root, '.danavam', 'freefall'));
    const configured = installer.defaultHome({ HOME: root, DANAVAM_FREEFALL_HOME: path.join(root, 'elsewhere') });
    assert.strictEqual(configured, path.join(root, 'elsewhere'));
  });

  it('dry-run install touches nothing on disk', async () => {
    const target = path.join(root, 'dry-run-target');
    const lines = [];
    const result = await installer.install({ home: target, dryRun: true, onLine: line => lines.push(line) });
    assert.strictEqual(result.ok, true);
    assert.strictEqual(result.dryRun, true);
    assert.ok(lines.join('\n').includes('git clone'));
    assert.strictEqual(fs.existsSync(target), false);
  });

  it('only accepts a Python new enough for Freefall', () => {
    const { parseVersion, versionAtLeast } = installer._internal;
    assert.deepStrictEqual(parseVersion('Python 3.11.9'), [3, 11, 9]);
    assert.strictEqual(versionAtLeast([3, 11, 9], installer.MIN_PYTHON), true);
    assert.strictEqual(versionAtLeast([3, 10, 14], installer.MIN_PYTHON), false);
    assert.strictEqual(versionAtLeast([4, 0, 0], installer.MIN_PYTHON), true);
    assert.strictEqual(versionAtLeast(null, installer.MIN_PYTHON), false);
  });
});
