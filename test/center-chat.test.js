/**
 * Chat tab: session storage, the Claude Code stream parser, the per-session
 * turn runner and the Command Center API.
 *
 * The real Claude Code CLI is never started here. A fake runner emits the same
 * events the CLI emits, so the persistence and SSE wiring can be tested fast.
 *
 * Run with: node --test test/center-chat.test.js
 */

const { describe, it, before, after } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const chatStore = require('../lib/chat-store');
const { createParseState, parseClaudeEvent, buildArgs, runClaudeTurn, profileEnv, danavamProfileStatus, chatModel } = require('../lib/claude-chat');
const { ChatService } = require('../lib/chat-service');
const { createCenterApp, centerToken } = require('../lib/command-center');

let root;
let env;
let project;
let service;
let runnerImpl;
let server;
let base;
let token;
let port;

const SESSION_ID = '11111111-1111-1111-1111-111111111111';

async function defaultRunner({ onEvent }) {
  onEvent({ type: 'init', claudeSessionId: SESSION_ID, model: 'fake/model', permissionMode: 'default' });
  onEvent({ type: 'delta', text: 'Hello ' });
  onEvent({ type: 'delta', text: 'world' });
  onEvent({ type: 'assistant', text: 'Hello world' });
  onEvent({ type: 'tool_start', id: 'tool-1', name: 'Bash', input: { command: 'echo hi' } });
  onEvent({ type: 'tool_end', id: 'tool-1', name: 'Bash', output: 'hi', isError: false });
  return {
    ok: true,
    result: { text: 'Hello world', isError: false, usage: { input_tokens: 3, output_tokens: 4 }, turns: 1, claudeSessionId: SESSION_ID }
  };
}

function freePort() {
  return new Promise(resolve => {
    const probe = require('net').createServer();
    probe.listen(0, '127.0.0.1', () => {
      const p = probe.address().port;
      probe.close(() => resolve(p));
    });
  });
}

before(async () => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'danavam-chat-'));
  env = { ...process.env, DANAVAM_HOME: path.join(root, 'home'), DANAVAM_CLAUDE_BIN: path.join(root, 'no-such-claude') };
  project = fs.mkdtempSync(path.join(root, 'project-'));
  runnerImpl = defaultRunner;
  service = new ChatService({ env, runner: args => runnerImpl(args) });
  token = centerToken(env);
  port = await freePort();
  const app = createCenterApp({ env, spawnWorker: () => ({ pid: 0 }), scheduler: null, token, port, chatService: service });
  server = await new Promise(resolve => {
    const s = app.listen(port, '127.0.0.1', () => resolve(s));
  });
  base = `http://127.0.0.1:${port}`;
});

after(async () => {
  if (server) await new Promise(resolve => server.close(resolve));
  try { fs.rmSync(root, { recursive: true, force: true }); } catch { /* busy */ }
});

const call = (p, { method = 'GET', body } = {}) => fetch(base + p, {
  method,
  headers: { Authorization: 'Bearer ' + token, ...(body ? { 'Content-Type': 'application/json' } : {}) },
  body: body ? JSON.stringify(body) : undefined
});

describe('chat sessions on disk', () => {
  it('creates, lists, updates and deletes a session', () => {
    const session = chatStore.createSession(env, { workingDir: project, profile: 'danavam', permissionMode: 'default' });
    assert.match(session.id, /^chat_[a-z0-9]+$/);
    assert.strictEqual(session.workingDir, path.resolve(project));
    assert.ok(fs.existsSync(chatStore.sessionFile(env, session.id)));

    const listed = chatStore.listSessions(env);
    assert.ok(listed.some(s => s.id === session.id));

    chatStore.appendMessage(session, { role: 'user', text: 'Fix the failing test' });
    chatStore.appendMessage(session, { role: 'assistant', text: 'Looking at it' });
    const tool = chatStore.appendMessage(session, { role: 'tool', name: 'Bash', input: { command: 'npm test' }, status: 'running' });
    chatStore.updateMessage(session, tool.id, { output: '1 failing', status: 'error', isError: true });
    chatStore.saveSession(env, session);

    const read = chatStore.readSession(env, session.id);
    assert.strictEqual(read.title, 'Fix the failing test');
    assert.deepStrictEqual(read.messages.map(m => m.role), ['user', 'assistant', 'tool']);
    assert.strictEqual(read.messages[2].output, '1 failing');
    assert.strictEqual(read.messages[2].isError, true);

    // The list is cached by file state, so a save must invalidate it.
    const listedAgain = chatStore.listSessions(env);
    const row = listedAgain.find(s => s.id === session.id);
    assert.strictEqual(row.title, 'Fix the failing test');
    assert.strictEqual(row.messageCount, 3);
    assert.strictEqual(row.lastMessage, 'Looking at it');

    chatStore.deleteSession(env, session.id);
    assert.strictEqual(chatStore.readSession(env, session.id), null);
    assert.ok(!chatStore.listSessions(env).some(s => s.id === session.id));
  });

  it('closes messages a crash left streaming or running', () => {
    const session = chatStore.createSession(env, { workingDir: project });
    chatStore.appendMessage(session, { role: 'assistant', text: 'half an answer', status: 'streaming' });
    chatStore.appendMessage(session, { role: 'tool', name: 'Bash', status: 'running' });
    chatStore.saveSession(env, session);
    const read = chatStore.readSession(env, session.id);
    assert.strictEqual(read.messages[0].status, 'done');
    assert.strictEqual(read.messages[1].status, 'done');
    chatStore.deleteSession(env, session.id);
  });

  it('refuses relative, missing and traversing paths', () => {
    assert.throws(() => chatStore.createSession(env, { workingDir: 'relative/folder' }), /absolute/);
    assert.throws(() => chatStore.createSession(env, { workingDir: path.join(root, 'missing') }), /does not exist/);
    assert.strictEqual(chatStore.readSession(env, '../outside'), null);
    assert.throws(() => chatStore.deleteSession(env, '../outside'), /Invalid chat id/);
  });
});

describe('Claude Code event parser', () => {
  it('turns stream-json events into browser events', () => {
    const state = createParseState();

    const init = parseClaudeEvent({
      type: 'system', subtype: 'init', session_id: SESSION_ID, model: 'fake/model',
      cwd: project, permissionMode: 'default', tools: ['Bash', 'Read'], apiKeySource: 'none'
    }, state);
    assert.strictEqual(init[0].type, 'init');
    assert.strictEqual(init[0].claudeSessionId, SESSION_ID);
    assert.strictEqual(init[0].model, 'fake/model');

    const first = parseClaudeEvent({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'Hel' } } }, state);
    const second = parseClaudeEvent({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'lo' } } }, state);
    assert.strictEqual(first[0].text, 'Hel');
    assert.strictEqual(second[0].text, 'lo');
    assert.strictEqual(state.assistantText, 'Hello');

    const assistant = parseClaudeEvent({
      type: 'assistant',
      message: { content: [{ type: 'text', text: 'Hello' }, { type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'echo hi' } }] }
    }, state);
    assert.deepStrictEqual(assistant.map(e => e.type), ['assistant', 'tool_start']);
    assert.strictEqual(assistant[1].name, 'Bash');
    assert.strictEqual(assistant[1].input.command, 'echo hi');

    const tool = parseClaudeEvent({
      type: 'user',
      message: { content: [{ type: 'tool_result', tool_use_id: 't1', content: [{ type: 'text', text: 'hi' }], is_error: false }] }
    }, state);
    assert.strictEqual(tool[0].type, 'tool_end');
    assert.strictEqual(tool[0].output, 'hi');
    assert.strictEqual(tool[0].name, 'Bash');

    const result = parseClaudeEvent({
      type: 'result', result: 'Done', is_error: false, num_turns: 2, duration_ms: 120,
      total_cost_usd: 0.01, usage: { input_tokens: 5, output_tokens: 6 }, session_id: SESSION_ID
    }, state);
    assert.strictEqual(result[0].type, 'result');
    assert.strictEqual(result[0].text, 'Done');
    assert.strictEqual(state.result.turns, 2);
    assert.strictEqual(state.result.usage.output_tokens, 6);
  });

  it('builds arguments without putting the prompt on the command line', () => {
    const args = buildArgs({ resume: SESSION_ID, permissionMode: 'bypassPermissions' });
    assert.strictEqual(args[0], '-p');
    assert.ok(args.includes('--output-format'));
    assert.ok(args.includes('stream-json'));
    assert.ok(args.includes('--include-partial-messages'));
    assert.ok(args.includes('--resume'));
    assert.ok(args.includes(SESSION_ID));
    assert.ok(args.includes('--permission-mode'));
    assert.ok(args.includes('bypassPermissions'));
    assert.ok(!args.includes('hello'));

    const unknown = buildArgs({ permissionMode: 'not-a-mode' });
    assert.ok(!unknown.includes('--permission-mode'));

    // A stored or proxied resume id must never reach the shell.
    const injected = buildArgs({ resume: 'abc & calc.exe' });
    assert.ok(!injected.includes('--resume'));
    assert.ok(!injected.some(arg => arg.includes('calc')));
  });

  it('adds the browser MCP server and only safe tool names', () => {
    const args = buildArgs({
      mcpConfig: 'C:\\chats\\chat_1\\browser-mcp.json',
      allowedTools: [
        'mcp__danavam-browser__browser_navigate',
        'mcp__danavam-browser__browser_screenshot'
      ]
    });
    assert.strictEqual(args[args.indexOf('--mcp-config') + 1], 'C:\\chats\\chat_1\\browser-mcp.json');
    assert.strictEqual(
      args[args.indexOf('--allowedTools') + 1],
      'mcp__danavam-browser__browser_navigate,mcp__danavam-browser__browser_screenshot'
    );

    // A newline would end the argument and inject another CLI flag.
    const injected = buildArgs({ mcpConfig: 'config.json\n--dangerously-skip-permissions' });
    assert.ok(!injected.includes('--mcp-config'));
    assert.ok(!injected.includes('--dangerously-skip-permissions'));

    const badTools = buildArgs({ allowedTools: ['ok_name', 'bad name', null, '--evil'] });
    assert.strictEqual(badTools[badTools.indexOf('--allowedTools') + 1], 'ok_name');
    assert.ok(!buildArgs({ allowedTools: [] }).includes('--allowedTools'));

    const prompt = buildArgs({ appendSystemPrompt: 'Live browser test.\nOpen the page automatically.' });
    assert.strictEqual(
      prompt[prompt.indexOf('--append-system-prompt') + 1],
      'Live browser test. Open the page automatically.'
    );
    assert.ok(!buildArgs({ appendSystemPrompt: '   ' }).includes('--append-system-prompt'));
  });
});

describe('engine auth profiles', () => {
  it('refuses the Danavam profile before it is configured', () => {
    const home = fs.mkdtempSync(path.join(root, 'profile-empty-'));
    assert.throws(() => profileEnv('danavam', { ...process.env, DANAVAM_HOME: home }), /not configured/);
  });

  it('uses the proxy URL with the current token and drops a shell API key', () => {
    const home = fs.mkdtempSync(path.join(root, 'profile-proxy-'));
    fs.writeFileSync(path.join(home, 'claude-settings.json'), JSON.stringify({
      env: {
        ANTHROPIC_BASE_URL: 'http://127.0.0.1:9',
        ANTHROPIC_AUTH_TOKEN: 'old-token',
        ANTHROPIC_API_KEY: 'sk-from-settings',
        ANTHROPIC_MODEL: 'free/model'
      }
    }));
    fs.writeFileSync(path.join(home, 'proxy-token'), 'current-token\n');

    const out = profileEnv('danavam', {
      ...process.env,
      DANAVAM_HOME: home,
      ANTHROPIC_BASE_URL: 'https://example.invalid',
      ANTHROPIC_AUTH_TOKEN: 'shell-token',
      ANTHROPIC_API_KEY: 'sk-from-shell',
      CLAUDECODE: '1'
    });
    assert.strictEqual(out.ANTHROPIC_BASE_URL, 'http://127.0.0.1:9');
    assert.strictEqual(out.ANTHROPIC_AUTH_TOKEN, 'current-token');
    assert.strictEqual(out.ANTHROPIC_API_KEY, undefined);
    assert.strictEqual(out.ANTHROPIC_MODEL, 'free/model');
    assert.strictEqual(out.CLAUDECODE, undefined);
    assert.strictEqual(out.DANAVAM_CHAT, '1');
    assert.strictEqual(danavamProfileStatus({ ...process.env, DANAVAM_HOME: home }).mode, 'proxy');
  });

  it('uses a saved Anthropic key directly and ignores a shell base URL', () => {
    const home = fs.mkdtempSync(path.join(root, 'profile-key-'));
    fs.writeFileSync(path.join(home, 'claude-settings.json'), JSON.stringify({
      env: { ANTHROPIC_API_KEY: 'sk-ant-saved', ANTHROPIC_MODEL: 'claude-opus-5' }
    }));

    const out = profileEnv('danavam', {
      ...process.env,
      DANAVAM_HOME: home,
      ANTHROPIC_BASE_URL: 'http://127.0.0.1:8083',
      ANTHROPIC_AUTH_TOKEN: 'shell-token'
    });
    assert.strictEqual(out.ANTHROPIC_API_KEY, 'sk-ant-saved');
    assert.strictEqual(out.ANTHROPIC_BASE_URL, undefined);
    assert.strictEqual(out.ANTHROPIC_AUTH_TOKEN, undefined);
    assert.strictEqual(danavamProfileStatus({ ...process.env, DANAVAM_HOME: home }).mode, 'anthropic-key');
  });

  it('never sends the local proxy token to a custom URL', () => {
    const home = fs.mkdtempSync(path.join(root, 'profile-custom-'));
    fs.writeFileSync(path.join(home, 'claude-settings.json'), JSON.stringify({
      env: { ANTHROPIC_BASE_URL: 'https://gateway.example/v1', ANTHROPIC_AUTH_TOKEN: 'gateway-token' }
    }));
    fs.writeFileSync(path.join(home, 'proxy-token'), 'local-secret\n');

    const out = profileEnv('danavam', { ...process.env, DANAVAM_HOME: home });
    assert.strictEqual(out.ANTHROPIC_BASE_URL, 'https://gateway.example/v1');
    assert.strictEqual(out.ANTHROPIC_AUTH_TOKEN, 'gateway-token');
    assert.strictEqual(danavamProfileStatus({ ...process.env, DANAVAM_HOME: home }).mode, 'custom-url');
  });

  it('strips every proxy variable for the Claude login profile', () => {
    const out = profileEnv('subscription', {
      ...process.env,
      ANTHROPIC_BASE_URL: 'http://127.0.0.1:8083',
      ANTHROPIC_AUTH_TOKEN: 'token',
      ANTHROPIC_API_KEY: 'key',
      ANTHROPIC_MODEL: 'free/model',
      CLAUDECODE: '1'
    });
    for (const key of ['ANTHROPIC_BASE_URL', 'ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_API_KEY', 'ANTHROPIC_MODEL', 'CLAUDECODE']) {
      assert.strictEqual(out[key], undefined, key);
    }
    assert.strictEqual(out.DANAVAM_CHAT, '1');
  });

  it('uses a Claude model for the Claude login, even if settings point elsewhere', () => {
    assert.strictEqual(chatModel('subscription', null), 'sonnet');
    assert.strictEqual(chatModel('subscription', 'nvidia/nemotron-3.5-lightning-30b-a3b'), 'sonnet');
    assert.strictEqual(chatModel('subscription', 'claude-sonnet-4-5-20250929'), 'claude-sonnet-4-5-20250929');
    assert.strictEqual(chatModel('subscription', 'opus'), 'opus');
    assert.strictEqual(
      chatModel('danavam', 'nvidia/nemotron-3.5-lightning-30b-a3b'),
      'nvidia/nemotron-3.5-lightning-30b-a3b',
      'the Danavam profile keeps its provider model'
    );
  });
});

describe('Claude Code process launch', { skip: process.platform !== 'win32' }, () => {
  it('runs a .cmd shim whose path contains a space', async () => {
    const shimDir = path.join(root, 'path with space');
    fs.mkdirSync(shimDir, { recursive: true });
    const shim = path.join(shimDir, 'fake-claude.cmd');
    const argsFile = path.join(shimDir, 'args.txt');
    fs.writeFileSync(shim, [
      '@echo off',
      'echo %* > "%DANAVAM_TEST_ARGS%"',
      'echo {"type":"system","subtype":"init","session_id":"33333333-3333-3333-3333-333333333333","model":"fake"}',
      'echo {"type":"assistant","message":{"content":[{"type":"text","text":"cmd ok"}]}}',
      'echo {"type":"result","result":"cmd ok","is_error":false,"num_turns":1,"session_id":"33333333-3333-3333-3333-333333333333"}',
      ''
    ].join('\r\n'));

    const events = [];
    const result = await runClaudeTurn({
      session: { profile: 'subscription', workingDir: project, claudeSessionId: null, permissionMode: 'default' },
      prompt: 'hi',
      env: { ...env, DANAVAM_TEST_ARGS: argsFile },
      bin: shim,
      onEvent: event => events.push(event.type)
    });

    assert.strictEqual(result.ok, true, result.error);
    assert.strictEqual(result.result.text, 'cmd ok');
    assert.ok(events.includes('init'));
    assert.ok(events.includes('assistant'));
    const passed = fs.readFileSync(argsFile, 'utf8');
    assert.match(passed, /--model sonnet/, 'the Claude login asks for a Claude model');
  });
});

describe('Claude Code permission bridge', () => {
  function permissionShim() {
    const dir = fs.mkdtempSync(path.join(root, 'permission bridge '));
    const fake = path.join(dir, 'fake-claude.js');
    fs.writeFileSync(fake, [
      "const fs = require('fs');",
      "const logFile = process.env.DANAVAM_TEST_LOG;",
      "const log = line => fs.appendFileSync(logFile, line + '\\n');",
      "log('args ' + process.argv.slice(2).join(' '));",
      "const out = obj => process.stdout.write(JSON.stringify(obj) + '\\n');",
      "let buf = '';",
      "let started = false;",
      "let answered = false;",
      "process.stdin.setEncoding('utf8');",
      "process.stdin.on('data', chunk => {",
      "  buf += chunk;",
      "  let index;",
      "  while ((index = buf.indexOf('\\n')) !== -1) {",
      "    const line = buf.slice(0, index).trim();",
      "    buf = buf.slice(index + 1);",
      "    if (!line) continue;",
      "    let obj;",
      "    try { obj = JSON.parse(line); } catch { log('bad ' + line); continue; }",
      "    if (obj.type === 'user' && !started) {",
      "      started = true;",
      "      log('user ' + JSON.stringify(obj.message.content[0].text));",
      "      out({ type: 'system', subtype: 'init', session_id: '44444444-4444-4444-4444-444444444444', model: 'sonnet', permissionMode: 'default' });",
      "      out({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 'toolu_1', name: 'Bash', input: { command: 'echo hi' } }] } });",
      "      out({ type: 'control_request', request_id: 'req-1', request: { subtype: 'can_use_tool', tool_name: 'Bash', display_name: 'Bash', input: { command: 'echo hi' }, description: 'Run echo', tool_use_id: 'toolu_1', permission_suggestions: [] } });",
      "      if (process.env.DANAVAM_TEST_UNKNOWN === '1') out({ type: 'control_request', request_id: 'req-unknown', request: { subtype: 'not_a_real_control', payload: {} } });",
      "    } else if (obj.type === 'control_response') {",
      "      log('control_response ' + JSON.stringify(obj.response));",
      "      if (obj.response && obj.response.request_id === 'req-unknown') {",
      "        log('unknown_answered');",
      "      } else {",
      "        answered = true;",
      "        const behavior = obj.response && obj.response.response ? obj.response.response.behavior : null;",
      "        const allow = behavior === 'allow';",
      "        out({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'toolu_1', content: allow ? 'hi' : 'denied', is_error: !allow }] } });",
      "        out({ type: 'assistant', message: { content: [{ type: 'text', text: allow ? 'It ran.' : 'It was denied.' }] } });",
      "        out({ type: 'result', result: allow ? 'It ran.' : 'It was denied.', is_error: false, num_turns: 2, session_id: '44444444-4444-4444-4444-444444444444', permission_denials: allow ? [] : [{ tool_name: 'Bash', tool_use_id: 'toolu_1' }] });",
      "      }",
      "    }",
      "  }",
      "});",
      "process.stdin.on('end', () => log('stdin_end answered=' + answered));"
    ].join('\n'));
    if (process.platform === 'win32') {
      const shim = path.join(dir, 'fake-claude.cmd');
      fs.writeFileSync(shim, `@echo off\r\n"${process.execPath}" "${fake}" %*\r\n`);
      return shim;
    }
    const shim = path.join(dir, 'fake-claude');
    fs.writeFileSync(shim, `#!/bin/sh\nexec "${process.execPath}" "${fake}" "$@"\n`, { mode: 0o755 });
    fs.chmodSync(shim, 0o755);
    return shim;
  }

  it('opens the stream-json control protocol only when asked', () => {
    const plain = buildArgs({ permissionMode: 'default' });
    assert.ok(!plain.includes('--input-format'));
    assert.ok(!plain.includes('--permission-prompt-tool'));
    const bridged = buildArgs({ permissionMode: 'default', permissionBridge: true });
    assert.strictEqual(bridged[bridged.indexOf('--input-format') + 1], 'stream-json');
    assert.strictEqual(bridged[bridged.indexOf('--permission-prompt-tool') + 1], 'stdio');
    assert.ok(bridged.includes('--include-partial-messages'));
  });

  it('sends the prompt as stream-json and answers can_use_tool with allow', async () => {
    const shim = permissionShim();
    const logFile = path.join(root, 'bridge-allow.log');
    const seen = [];
    const events = [];
    const result = await runClaudeTurn({
      session: { profile: 'subscription', workingDir: project, claudeSessionId: null, permissionMode: 'default' },
      prompt: 'Run the tests\nwith a newline',
      env: { ...env, DANAVAM_TEST_LOG: logFile },
      bin: shim,
      timeoutMs: 8000,
      onEvent: event => events.push(event.type),
      onPermissionRequest: async request => { seen.push(request); return true; }
    });
    assert.strictEqual(result.ok, true, result.error);
    assert.strictEqual(result.result.text, 'It ran.');
    assert.strictEqual(seen.length, 1);
    assert.strictEqual(seen[0].toolName, 'Bash');
    assert.strictEqual(seen[0].displayName, 'Bash');
    assert.strictEqual(seen[0].input.command, 'echo hi');
    assert.strictEqual(seen[0].description, 'Run echo');
    assert.strictEqual(seen[0].toolUseId, 'toolu_1');
    assert.ok(events.includes('tool_start'));
    const log = fs.readFileSync(logFile, 'utf8');
    assert.match(log, /--input-format stream-json/);
    assert.match(log, /--permission-prompt-tool stdio/);
    assert.match(log, /user "Run the tests\\nwith a newline"/);
    assert.match(log, /"behavior":"allow"/);
    assert.match(log, /"updatedInput":\{"command":"echo hi"\}/);
    assert.match(log, /"toolUseID":"toolu_1"/);
    assert.match(log, /"request_id":"req-1"/);
    assert.match(log, /stdin_end answered=true/);
  });

  it('turns a refusal or a callback failure into a deny, never an allow', async () => {
    const shim = permissionShim();
    const denyLog = path.join(root, 'bridge-deny.log');
    const denied = await runClaudeTurn({
      session: { profile: 'subscription', workingDir: project, claudeSessionId: null, permissionMode: 'default' },
      prompt: 'Run the tests',
      env: { ...env, DANAVAM_TEST_LOG: denyLog },
      bin: shim,
      timeoutMs: 8000,
      onPermissionRequest: () => ({ allow: false, message: 'Not this command.' })
    });
    assert.strictEqual(denied.ok, true, denied.error);
    assert.strictEqual(denied.result.text, 'It was denied.');
    assert.strictEqual(denied.result.permissionDenials.length, 1);
    let log = fs.readFileSync(denyLog, 'utf8');
    assert.match(log, /"behavior":"deny"/);
    assert.match(log, /"message":"Not this command\."/);
    assert.match(log, /stdin_end answered=true/);

    const throwLog = path.join(root, 'bridge-throw.log');
    const failed = await runClaudeTurn({
      session: { profile: 'subscription', workingDir: project, claudeSessionId: null, permissionMode: 'default' },
      prompt: 'Run the tests',
      env: { ...env, DANAVAM_TEST_LOG: throwLog },
      bin: shim,
      timeoutMs: 8000,
      onPermissionRequest: () => { throw new Error('approval store down'); }
    });
    assert.strictEqual(failed.ok, true, failed.error);
    assert.strictEqual(failed.result.permissionDenials.length, 1);
    log = fs.readFileSync(throwLog, 'utf8');
    assert.match(log, /"behavior":"deny"/);
    assert.match(log, /permission prompt failed: approval store down/i);
  });

  it('answers an unknown control request with an error and still handles the permission prompt', async () => {
    const shim = permissionShim();
    const logFile = path.join(root, 'bridge-unknown.log');
    const seen = [];
    const result = await runClaudeTurn({
      session: { profile: 'subscription', workingDir: project, claudeSessionId: null, permissionMode: 'default' },
      prompt: 'Run the tests',
      env: { ...env, DANAVAM_TEST_LOG: logFile, DANAVAM_TEST_UNKNOWN: '1' },
      bin: shim,
      timeoutMs: 8000,
      onPermissionRequest: async request => { seen.push(request.toolName); return true; }
    });
    assert.strictEqual(result.ok, true, result.error);
    assert.deepStrictEqual(seen, ['Bash']);
    const log = fs.readFileSync(logFile, 'utf8');
    assert.match(log, /"subtype":"error","request_id":"req-unknown","error":"Unsupported control request\."/);
    assert.match(log, /unknown_answered/);
    assert.match(log, /"behavior":"allow"/);
  });
});

describe('chat service', () => {
  it('streams a turn, saves the transcript and counts usage', async () => {
    runnerImpl = defaultRunner;
    const session = service.create({ workingDir: project });
    const events = [];
    const result = await service.send(session.id, 'Say hello', { onEvent: e => events.push(e) });

    assert.strictEqual(result.ok, true);
    assert.ok(events.some(e => e.type === 'delta'));
    assert.ok(events.some(e => e.type === 'tool_start'));
    assert.ok(events.some(e => e.type === 'tool_end'));

    const saved = service.get(session.id);
    assert.deepStrictEqual(saved.messages.map(m => m.role), ['user', 'assistant', 'tool']);
    assert.strictEqual(saved.messages[0].text, 'Say hello');
    assert.strictEqual(saved.messages[1].text, 'Hello world');
    assert.strictEqual(saved.messages[2].output, 'hi');
    assert.strictEqual(saved.messages[2].status, 'done');
    assert.strictEqual(saved.claudeSessionId, SESSION_ID);
    assert.strictEqual(saved.usage.turns, 1);
  });

  it('gives Claude Code the browser MCP server with the right permissions', async () => {
    let seen = null;
    runnerImpl = async args => {
      seen = args;
      return {
        ok: true,
        result: {
          text: 'ok', isError: false, usage: { input_tokens: 1, output_tokens: 1 }, turns: 1,
          claudeSessionId: SESSION_ID
        }
      };
    };

    const session = service.create({ workingDir: project, permissionMode: 'default' });
    await service.send(session.id, 'Open example.com');
    assert.ok(seen.mcpConfig, 'a per-chat MCP config is passed to Claude Code');
    assert.match(seen.appendSystemPrompt, /opens automatically/i, 'Claude is told the browser needs no setup');
    const config = JSON.parse(fs.readFileSync(seen.mcpConfig, 'utf8'));
    const server = config.mcpServers['danavam-browser'];
    assert.ok(server, 'the danavam-browser server is in the MCP config');
    assert.strictEqual(server.command, process.execPath);
    assert.ok(server.args.includes(path.join(__dirname, '..', 'lib', 'browser-mcp.js')));
    assert.ok(server.args.includes('--working-dir'));
    assert.ok(server.args.includes(session.workingDir));
    assert.ok(server.args.includes('--permission-mode'));
    assert.ok(server.args.includes('default'));
    // The config lives on disk; it must never contain an API key or token.
    assert.strictEqual(server.env.ANTHROPIC_AUTH_TOKEN, undefined);
    assert.strictEqual(server.env.ANTHROPIC_API_KEY, undefined);

    assert.ok(seen.allowedTools.includes('mcp__danavam-browser__browser_navigate'));
    assert.ok(seen.allowedTools.includes('mcp__danavam-browser__browser_screenshot'));
    assert.ok(!seen.allowedTools.includes('mcp__danavam-browser__browser_click'));
    assert.ok(!seen.allowedTools.includes('mcp__danavam-browser__browser_eval'));

    const full = service.create({ workingDir: project, permissionMode: 'bypassPermissions' });
    await service.send(full.id, 'Click the button');
    assert.ok(seen.allowedTools.includes('mcp__danavam-browser__browser_click'));
    assert.ok(seen.allowedTools.includes('mcp__danavam-browser__browser_eval'));
    assert.match(seen.appendSystemPrompt, /Full access/i);

    const plan = service.create({ workingDir: project, permissionMode: 'plan' });
    await service.send(plan.id, 'Plan the test');
    assert.strictEqual(seen.appendSystemPrompt, null, 'Plan only has no browser tools, so no browser prompt');
  });

  it('gives the Claude login profile the same browser bridge', async () => {
    let seen = null;
    runnerImpl = async args => {
      seen = args;
      return {
        ok: true,
        result: {
          text: 'ok', isError: false, usage: { input_tokens: 1, output_tokens: 1 }, turns: 1,
          claudeSessionId: SESSION_ID
        }
      };
    };

    const session = service.create({ workingDir: project, profile: 'subscription', permissionMode: 'default' });
    await service.send(session.id, 'Live browser test');
    assert.strictEqual(session.profile, 'subscription');
    assert.ok(seen.mcpConfig, 'Claude login also gets the browser MCP server');
    assert.match(seen.appendSystemPrompt, /opens automatically/i);
    assert.ok(seen.allowedTools.includes('mcp__danavam-browser__browser_navigate'));
    assert.ok(!seen.allowedTools.includes('mcp__danavam-browser__browser_click'));
  });

  it('explains a Claude plan limit instead of blaming Danavam', async () => {
    runnerImpl = async () => ({
      ok: false,
      error: "You've hit your weekly limit · resets Dec 9, 4:30am (Asia/Kolkata) · out of usage credits"
    });
    const session = service.create({ workingDir: project, profile: 'subscription', permissionMode: 'default' });
    const result = await service.send(session.id, 'hi');
    assert.strictEqual(result.ok, false);
    assert.match(result.error, /not a Danavam problem/i);
    assert.match(result.error, /browser tools are ready/i);
    const saved = service.get(session.id);
    assert.ok(saved.messages.some(m => m.role === 'error' && /not a Danavam problem/i.test(m.text)));
  });

  it('refuses empty messages and a second turn while one is running', async () => {
    let release;
    runnerImpl = ({ signal, onEvent }) => new Promise(resolve => {
      onEvent({ type: 'delta', text: 'working' });
      const done = () => resolve({ ok: false, stopped: true });
      if (signal.aborted) done();
      else signal.addEventListener('abort', done, { once: true });
      release = () => resolve({ ok: true, result: null });
    });

    const session = service.create({ workingDir: project });
    await assert.rejects(() => service.send(session.id, '   '), /Type a message/);

    const first = service.send(session.id, 'do it');
    await new Promise(resolve => setTimeout(resolve, 20));
    assert.strictEqual(service.isRunning(session.id), true);
    await assert.rejects(() => service.send(session.id, 'again'), /still answering/);

    service.stop(session.id);
    const result = await first;
    assert.strictEqual(result.stopped, true);
    const saved = service.get(session.id);
    assert.ok(saved.messages.some(m => m.role === 'note' && /Stopped/.test(m.text)));
    if (release) release();
  });

  it('will not change run settings while a turn is running', async () => {
    runnerImpl = ({ signal }) => new Promise(resolve => {
      const done = () => resolve({ ok: false, stopped: true });
      if (signal.aborted) done();
      else signal.addEventListener('abort', done, { once: true });
    });
    const session = service.create({ workingDir: project });
    const first = service.send(session.id, 'long job');
    await new Promise(resolve => setTimeout(resolve, 20));
    assert.throws(() => service.update(session.id, { permissionMode: 'bypassPermissions' }), /Stop the chat/);
    service.stop(session.id);
    await first;
  });

  it('does not leave a session file behind when a running chat is deleted', async () => {
    runnerImpl = ({ signal }) => new Promise(resolve => {
      const done = () => resolve({ ok: false, stopped: true });
      if (signal.aborted) done();
      else signal.addEventListener('abort', done, { once: true });
    });
    const session = service.create({ workingDir: project });
    const first = service.send(session.id, 'delete me while running');
    await new Promise(resolve => setTimeout(resolve, 20));
    service.remove(session.id);
    await first;
    assert.strictEqual(fs.existsSync(chatStore.sessionDir(env, session.id)), false);
    assert.strictEqual(service.get(session.id), null);
  });

  it('explains actions that Claude Code blocked', async () => {
    runnerImpl = async ({ onEvent }) => {
      onEvent({ type: 'delta', text: 'I cannot delete that.' });
      return {
        ok: true,
        result: {
          text: 'I cannot delete that.',
          permissionDenials: [
            { tool_name: 'PowerShell', tool_use_id: 'a', tool_input: {} },
            { tool_name: 'Bash', tool_use_id: 'b', tool_input: {} }
          ],
          usage: {},
          turns: 2
        }
      };
    };
    const session = service.create({ workingDir: project });
    const result = await service.send(session.id, 'delete the file');
    assert.strictEqual(result.ok, true);
    const saved = service.get(session.id);
    const note = saved.messages.find(m => m.role === 'note');
    assert.ok(note);
    assert.match(note.text, /blocked 2 actions/);
    assert.match(note.text, /PowerShell, Bash/);
    assert.match(note.text, /Full access/);
  });

  it('starts a fresh context when the saved Claude session is missing', async () => {
    let calls = 0;
    runnerImpl = async ({ session, onEvent }) => {
      calls += 1;
      if (calls === 1) {
        onEvent({ type: 'delta', text: 'partial answer' });
        return { ok: false, resumeMissing: true, error: 'not found' };
      }
      assert.strictEqual(session.claudeSessionId, null);
      onEvent({ type: 'delta', text: 'fresh answer' });
      return { ok: true, result: { text: 'fresh answer', usage: {}, turns: 1, claudeSessionId: SESSION_ID } };
    };
    const session = service.create({ workingDir: project });
    session.claudeSessionId = SESSION_ID;
    chatStore.saveSession(env, session);

    const result = await service.send(session.id, 'continue');
    assert.strictEqual(result.ok, true);
    assert.strictEqual(calls, 2);
    const saved = service.get(session.id);
    assert.deepStrictEqual(saved.messages.map(m => m.role), ['user', 'assistant', 'note', 'assistant']);
    assert.strictEqual(saved.messages[1].text, 'partial answer');
    assert.strictEqual(saved.messages[1].status, 'done');
    assert.match(saved.messages[2].text, /fresh context/);
    assert.strictEqual(saved.messages[3].text, 'fresh answer');
  });

  it('reports what this machine can use', async () => {
    const info = await service.info();
    assert.strictEqual(info.claude.available, false);
    assert.ok(info.profiles.some(p => p.id === 'subscription'));
    assert.ok(info.permissionModes.some(m => m.id === 'bypassPermissions'));
    assert.strictEqual(info.proxy.configured, false);
    assert.ok(info.defaultWorkingDir);
    assert.strictEqual(info.browser.mode, 'auto');
    assert.strictEqual(typeof info.browser.attachable, 'boolean');
    assert.strictEqual(info.browser.connectCommand, 'danavam browser connect');
  });
});

describe('chat API', () => {
  it('requires the dashboard token', async () => {
    assert.strictEqual((await fetch(base + '/api/chat/info')).status, 401);
    assert.strictEqual((await fetch(base + '/api/chat/sessions')).status, 401);
    const created = await fetch(base + '/api/chat/sessions', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    assert.strictEqual(created.status, 401);
  });

  it('creates, reads, lists, patches and deletes a chat', async () => {
    const created = await call('/api/chat/sessions', {
      method: 'POST',
      body: { workingDir: project, profile: 'danavam', permissionMode: 'default' }
    });
    assert.strictEqual(created.status, 201);
    const { session } = await created.json();
    assert.match(session.id, /^chat_/);

    const list = await (await call('/api/chat/sessions')).json();
    assert.ok(list.sessions.some(s => s.id === session.id));

    const one = await call('/api/chat/sessions/' + session.id);
    assert.strictEqual(one.status, 200);
    assert.strictEqual((await one.json()).session.workingDir, path.resolve(project));

    const patched = await call('/api/chat/sessions/' + session.id, { method: 'PATCH', body: { permissionMode: 'acceptEdits' } });
    assert.strictEqual(patched.status, 200);
    assert.strictEqual((await patched.json()).session.permissionMode, 'acceptEdits');

    const removed = await call('/api/chat/sessions/' + session.id, { method: 'DELETE' });
    assert.strictEqual(removed.status, 200);
    assert.strictEqual(service.get(session.id), null);
  });

  it('rejects bad folders, bad modes and empty messages', async () => {
    const relative = await call('/api/chat/sessions', { method: 'POST', body: { workingDir: 'relative' } });
    assert.strictEqual(relative.status, 400);
    assert.match((await relative.json()).error, /absolute/);

    const session = service.create({ workingDir: project });
    const badMode = await call('/api/chat/sessions/' + session.id, { method: 'PATCH', body: { permissionMode: 'whatever' } });
    assert.strictEqual(badMode.status, 400);

    const empty = await call('/api/chat/sessions/' + session.id + '/messages', { method: 'POST', body: { text: '  ' } });
    assert.strictEqual(empty.status, 400);

    const missing = await call('/api/chat/sessions/chat_notthere/messages', { method: 'POST', body: { text: 'hi' } });
    assert.strictEqual(missing.status, 404);
  });

  it('streams a turn as server-sent events and persists it', async () => {
    runnerImpl = defaultRunner;
    const session = service.create({ workingDir: project });
    const res = await call('/api/chat/sessions/' + session.id + '/messages', { method: 'POST', body: { text: 'Say hello' } });
    assert.strictEqual(res.status, 200);
    assert.match(res.headers.get('content-type'), /text\/event-stream/);

    const text = await res.text();
    assert.match(text, /event: user/);
    assert.match(text, /event: delta/);
    assert.match(text, /event: tool_start/);
    assert.match(text, /event: tool_end/);
    assert.match(text, /event: done/);

    const saved = service.get(session.id);
    assert.deepStrictEqual(saved.messages.map(m => m.role), ['user', 'assistant', 'tool']);
    assert.strictEqual(saved.messages[2].output, 'hi');
  });
});
