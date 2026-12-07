/**
 * Browser MCP bridge for the Command Center Chat tab.
 *
 * These tests use a fake SmartExecutor, so no browser is opened and no
 * Claude Code process is started. They cover the JSON-RPC protocol, the
 * permission split between Safe and Full access, the MCP content blocks and
 * the browser config that is read from the user's executor config.
 *
 * Run with: node --test test/browser-mcp.test.js
 */

const { describe, it, before, after } = require('node:test');
const assert = require('node:assert');
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const browserTools = require('../lib/browser-tools');
const mcp = require('../lib/browser-mcp');

let root;
let home;

before(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'danavam-browser-mcp-'));
  home = path.join(root, 'home');
  fs.mkdirSync(home, { recursive: true });
});

after(() => {
  try { fs.rmSync(root, { recursive: true, force: true }); } catch { /* busy */ }
});

function fakeExecutor(options = {}) {
  const calls = [];
  return {
    calls,
    getFunctionDefinitions() {
      return [
        {
          name: 'browser.navigate',
          description: 'Open a page',
          parameters: { type: 'object', properties: { url: { type: 'string' } }, required: ['url'] }
        },
        {
          name: 'browser.click',
          description: 'Click something',
          parameters: { type: 'object', properties: { selector: { type: 'string' } } }
        },
        {
          name: 'browser.eval',
          description: 'Run page JavaScript',
          parameters: { type: 'object', properties: { script: { type: 'string' } } }
        },
        {
          name: 'browser.screenshot',
          description: 'Take a screenshot',
          parameters: { type: 'object', properties: {} }
        },
        {
          // Not a browser tool: the bridge must never expose it.
          name: 'file.read',
          description: 'Read a file',
          parameters: { type: 'object', properties: {} }
        }
      ];
    },
    async execute(name, params, context) {
      calls.push({ name, params, context });
      if (options.reply) return options.reply(name, params);
      return { url: params.url, status: 200, title: 'Example Domain' };
    }
  };
}

describe('browser tool permissions', () => {
  it('keeps page actions behind Full access', () => {
    const safe = browserTools.allowedToolNames('default');
    assert.ok(safe.includes('browser_navigate'));
    assert.ok(safe.includes('browser_content'));
    assert.ok(safe.includes('browser_screenshot'));
    assert.ok(!safe.includes('browser_click'));
    assert.ok(!safe.includes('browser_type'));
    assert.ok(!safe.includes('browser_select'));
    assert.ok(!safe.includes('browser_eval'));

    const full = browserTools.allowedToolNames('bypassPermissions');
    assert.deepStrictEqual([...full].sort(), [...browserTools.ALL_TOOL_NAMES].sort());
    assert.ok(full.includes('browser_click'));
    assert.ok(full.includes('browser_type'));
    assert.ok(full.includes('browser_select'));
    assert.ok(full.includes('browser_eval'));

    // Planning is read-only; an unknown mode must never unlock page actions.
    assert.deepStrictEqual(browserTools.allowedToolNames('plan'), []);
    assert.deepStrictEqual(browserTools.allowedToolNames('something-else'), [...browserTools.SAFE_TOOL_NAMES]);
  });

  it('builds the MCP tool names Claude Code expects', () => {
    const names = browserTools.mcpAllowedTools('default');
    assert.ok(names.every(name => name.startsWith('mcp__danavam-browser__browser_')));
    assert.ok(names.includes('mcp__danavam-browser__browser_navigate'));
    assert.ok(!names.includes('mcp__danavam-browser__browser_click'));
    assert.deepStrictEqual(browserTools.mcpAllowedTools('plan'), []);
    assert.strictEqual(browserTools.mcpAllowedTools('bypassPermissions').length, browserTools.ALL_TOOL_NAMES.length);
  });
});

describe('MCP arguments and config', () => {
  it('reads the visible-browser defaults and flags', () => {
    assert.deepStrictEqual(mcp.parseArgs([], {}), { workingDir: null, permissionMode: 'default', headless: false });
    assert.deepStrictEqual(
      mcp.parseArgs(['--working-dir', 'C:\\work', '--permission-mode', 'bypassPermissions', '--headless'], {}),
      { workingDir: 'C:\\work', permissionMode: 'bypassPermissions', headless: true }
    );
    assert.strictEqual(mcp.parseArgs(['--permission-mode', 'nonsense'], {}).permissionMode, 'default');
  });

  it('takes the terminal Claude settings from the environment, with flags winning', () => {
    const env = {
      DANAVAM_BROWSER_PERMISSION_MODE: 'bypassPermissions',
      DANAVAM_BROWSER_WORKING_DIR: 'C:\\project'
    };
    assert.deepStrictEqual(mcp.parseArgs([], env), {
      workingDir: 'C:\\project',
      permissionMode: 'bypassPermissions',
      headless: false
    });
    assert.strictEqual(
      mcp.parseArgs(['--permission-mode', 'default'], env).permissionMode,
      'default',
      'an explicit flag wins over the environment'
    );
    assert.strictEqual(
      mcp.parseArgs([], { DANAVAM_BROWSER_PERMISSION_MODE: 'nonsense' }).permissionMode,
      'default',
      'an unknown mode never becomes Full access'
    );
  });

  it('keeps only safe browser settings from the executor config', () => {
    const file = path.join(home, 'executor-config.json');
    fs.writeFileSync(file, JSON.stringify({
      browserMode: 'attach',
      showOverlay: false,
      maxTabs: 4,
      cdpUrl: 'ws://127.0.0.1:9222/devtools/browser/abc',
      browserExecutable: 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
      workingDir: 'D:\\secret',
      allowOutsideWorkingDir: true,
      approvalHandler: 'nope'
    }));
    const config = mcp.loadBrowserConfig({ ...process.env, DANAVAM_HOME: home });
    assert.strictEqual(config.browserMode, 'attach');
    assert.strictEqual(config.showOverlay, false);
    assert.strictEqual(config.maxTabs, 4);
    assert.strictEqual(config.cdpUrl, 'ws://127.0.0.1:9222/devtools/browser/abc');
    assert.strictEqual(config.browserExecutable, 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe');
    assert.strictEqual(config.workingDir, undefined);
    assert.strictEqual(config.allowOutsideWorkingDir, undefined);
    assert.strictEqual(config.approvalHandler, undefined);

    fs.writeFileSync(file, JSON.stringify({ browserMode: 'remote', maxTabs: 99, browserType: 'opera' }));
    const cleaned = mcp.loadBrowserConfig({ ...process.env, DANAVAM_HOME: home });
    assert.strictEqual(cleaned.browserMode, undefined);
    assert.strictEqual(cleaned.maxTabs, undefined);
    assert.strictEqual(cleaned.browserType, undefined);

    fs.writeFileSync(file, '{not json');
    assert.deepStrictEqual(mcp.loadBrowserConfig({ ...process.env, DANAVAM_HOME: home }), {});
  });

  it('uses an existing working directory and falls back to the workspace', () => {
    const env = { ...process.env, DANAVAM_HOME: home };
    const project = path.join(root, 'project');
    fs.mkdirSync(project, { recursive: true });
    assert.strictEqual(mcp.resolveWorkingDir(project, env), path.resolve(project));

    const missing = path.join(root, 'does-not-exist');
    const fallback = mcp.resolveWorkingDir(missing, env);
    assert.strictEqual(fallback, path.join(home, 'workspace'));
    assert.ok(fs.statSync(fallback).isDirectory());
  });

  it('builds an executor with visible browser defaults and financial blocks', async () => {
    const executor = mcp.createExecutor({
      env: { ...process.env, DANAVAM_HOME: home, DANAVAM_BROWSER: 'launch' },
      workingDir: root,
      headless: false
    });
    assert.strictEqual(typeof executor.execute, 'function');
    assert.ok(executor.getFunctionDefinitions().some(tool => tool.name === 'browser.navigate'));
    assert.strictEqual(executor.userConfig.requireApprovals, true);
    assert.strictEqual(executor.userConfig.headless, false);
    assert.strictEqual(executor.userConfig.browserMode, 'launch');
    assert.strictEqual(executor.userConfig.showOverlay, true);
    const answer = await executor.approvalHandler({ tool: 'browser_click', summary: 'Pay now' });
    assert.strictEqual(answer.approved, false);
    assert.match(answer.reason, /never approved/i);
  });
});

describe('MCP protocol', () => {
  it('needs a SmartExecutor-like object', () => {
    assert.throws(() => mcp.createMcpServer({}), /needs a SmartExecutor/);
    assert.throws(() => mcp.createMcpServer(), /needs a SmartExecutor/);
  });

  it('answers initialize, ping and unknown methods', async () => {
    const server = mcp.createMcpServer({ executor: fakeExecutor() });
    const init = await server.handle({
      jsonrpc: '2.0', id: 1, method: 'initialize',
      params: { protocolVersion: mcp.PROTOCOL_VERSION, capabilities: {} }
    });
    assert.strictEqual(init.result.protocolVersion, mcp.PROTOCOL_VERSION);
    assert.strictEqual(init.result.serverInfo.name, 'danavam-browser');
    assert.strictEqual(init.result.capabilities.tools.listChanged, false);

    const older = await server.handle({ jsonrpc: '2.0', id: 2, method: 'initialize', params: { protocolVersion: '2024-11-05' } });
    assert.strictEqual(older.result.protocolVersion, '2024-11-05');

    assert.deepStrictEqual((await server.handle({ jsonrpc: '2.0', id: 3, method: 'ping' })).result, {});
    const missing = await server.handle({ jsonrpc: '2.0', id: 4, method: 'nope' });
    assert.strictEqual(missing.error.code, -32601);
    assert.match(missing.error.message, /Method not found/);

    // Notifications have no response.
    assert.strictEqual(await server.handle({ jsonrpc: '2.0', method: 'notifications/initialized' }), null);
    assert.strictEqual(await server.handle(null), null);
  });

  it('lists only browser tools the permission mode may use', async () => {
    const safe = mcp.createMcpServer({ executor: fakeExecutor(), permissionMode: 'default' });
    const safeTools = (await safe.handle({ jsonrpc: '2.0', id: 1, method: 'tools/list' })).result.tools;
    assert.deepStrictEqual(safeTools.map(tool => tool.name).sort(), [
      'browser_navigate', 'browser_screenshot'
    ]);
    assert.strictEqual(safeTools[0].inputSchema.type, 'object');
    assert.ok(!safeTools.some(tool => tool.name === 'file_read'));

    const full = mcp.createMcpServer({ executor: fakeExecutor(), permissionMode: 'bypassPermissions' });
    const fullTools = (await full.handle({ jsonrpc: '2.0', id: 1, method: 'tools/list' })).result.tools;
    assert.deepStrictEqual(fullTools.map(tool => tool.name).sort(), [
      'browser_click', 'browser_eval', 'browser_navigate', 'browser_screenshot'
    ]);

    const plan = mcp.createMcpServer({ executor: fakeExecutor(), permissionMode: 'plan' });
    assert.deepStrictEqual((await plan.handle({ jsonrpc: '2.0', id: 1, method: 'tools/list' })).result.tools, []);
  });

  it('runs a tool through the executor with the chat session id', async () => {
    const executor = fakeExecutor();
    const server = mcp.createMcpServer({ executor, permissionMode: 'default' });
    const response = await server.handle({
      jsonrpc: '2.0', id: 7, method: 'tools/call',
      params: { name: 'browser_navigate', arguments: { url: 'https://example.com' } }
    });
    assert.strictEqual(response.id, 7);
    assert.strictEqual(response.result.isError, false);
    assert.strictEqual(response.result.content[0].type, 'text');
    assert.deepStrictEqual(JSON.parse(response.result.content[0].text), {
      url: 'https://example.com', status: 200, title: 'Example Domain'
    });
    assert.deepStrictEqual(executor.calls, [{
      name: 'browser.navigate',
      params: { url: 'https://example.com' },
      context: { sessionId: 'chat-browser' }
    }]);
  });

  it('explains why Safe mode cannot click, type or eval', async () => {
    const executor = fakeExecutor();
    const server = mcp.createMcpServer({ executor, permissionMode: 'default' });
    for (const name of ['browser_click', 'browser_type', 'browser_select', 'browser_eval']) {
      const response = await server.handle({
        jsonrpc: '2.0', id: 9, method: 'tools/call', params: { name, arguments: {} }
      });
      assert.strictEqual(response.result.isError, true);
      assert.match(response.result.content[0].text, /Full access/);
    }
    const unknown = await server.handle({
      jsonrpc: '2.0', id: 9, method: 'tools/call', params: { name: 'browser_nope', arguments: {} }
    });
    assert.strictEqual(unknown.result.isError, true);
    assert.match(unknown.result.content[0].text, /Unknown browser tool/);
    assert.strictEqual(executor.calls.length, 0, 'a denied tool must not reach the executor');
  });

  it('reports executor failures as tool errors instead of crashing', async () => {
    const executor = fakeExecutor({
      reply: () => { throw new Error('page is closed'); }
    });
    const server = mcp.createMcpServer({ executor, permissionMode: 'bypassPermissions' });
    const response = await server.handle({
      jsonrpc: '2.0', id: 10, method: 'tools/call',
      params: { name: 'browser_navigate', arguments: { url: 'https://example.com' } }
    });
    assert.strictEqual(response.result.isError, true);
    assert.strictEqual(response.result.content[0].text, 'page is closed');
  });

  it('returns a real image block for screenshots', async () => {
    const executor = fakeExecutor({
      reply: () => ({ path: 'shot.png', size: 3, type: 'png', base64: 'data:image/png;base64,QUJD' })
    });
    const server = mcp.createMcpServer({ executor, permissionMode: 'default' });
    const response = await server.handle({
      jsonrpc: '2.0', id: 11, method: 'tools/call',
      params: { name: 'browser_screenshot', arguments: {} }
    });
    assert.strictEqual(response.result.content[0].type, 'image');
    assert.strictEqual(response.result.content[0].mimeType, 'image/png');
    assert.strictEqual(response.result.content[0].data, 'QUJD');
    assert.ok(!response.result.content[1].text.includes('base64'));
    assert.match(response.result.content[1].text, /shot\.png/);
  });
});

describe('MCP content blocks', () => {
  it('turns strings and objects into text', () => {
    assert.deepStrictEqual(mcp.contentFromResult('done'), [{ type: 'text', text: 'done' }]);
    assert.deepStrictEqual(mcp.contentFromResult({ ok: true }), [{
      type: 'text',
      text: JSON.stringify({ ok: true }, null, 2)
    }]);
    assert.deepStrictEqual(mcp.contentFromResult(null), [{ type: 'text', text: '(no output)' }]);
  });

  it('caps very large text results', () => {
    const content = mcp.contentFromResult('x'.repeat(200001));
    assert.strictEqual(content[0].type, 'text');
    assert.match(content[0].text, /truncated\)$/);
    assert.ok(content[0].text.length < 200100);
  });
});

describe('MCP process', () => {
  it('writes only JSON-RPC to stdout and exits when the client closes', async () => {
    const child = spawn(process.execPath, [
      path.join(__dirname, '..', 'lib', 'browser-mcp.js'),
      '--working-dir', root,
      '--permission-mode', 'plan'
    ], {
      stdio: ['pipe', 'pipe', 'pipe'],
      env: {
        ...process.env,
        DANAVAM_HOME: home,
        DANAVAM_CONFIG_PATH: path.join(home, 'executor-config.json')
      }
    });
    let out = '';
    let err = '';
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', chunk => { out += chunk; });
    child.stderr.on('data', chunk => { err += chunk; });

    const lineCount = () => (out.match(/\n/g) || []).length;
    child.stdin.write(JSON.stringify({
      jsonrpc: '2.0', id: 1, method: 'initialize',
      params: { protocolVersion: mcp.PROTOCOL_VERSION }
    }) + '\n');
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' }) + '\n');

    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('no MCP reply; stdout=' + JSON.stringify(out) + ' stderr=' + JSON.stringify(err))), 15000);
      const check = () => {
        if (lineCount() >= 2) { clearTimeout(timer); resolve(); }
      };
      child.stdout.on('data', check);
      check();
    });

    child.stdin.end();
    const code = await new Promise(resolve => child.on('close', resolve));
    assert.strictEqual(code, 0);

    const lines = out.trim().split(/\r?\n/);
    const messages = lines.map(line => JSON.parse(line));
    assert.strictEqual(messages.length, 2);
    assert.strictEqual(messages[0].result.serverInfo.name, 'danavam-browser');
    assert.deepStrictEqual(messages[1].result.tools, [], 'plan mode exposes no browser tools');
  });
});
