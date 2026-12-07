/**
 * End-to-end tests of `danavam ask` and `danavam chat` as a user runs them: the
 * real CLI, the real proxy it starts, and a mock AI provider. Every run uses
 * a throwaway home folder and port, so the real ~/.danavam, keys and running
 * proxy are never touched.
 */

const { describe, it, before, after } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { spawn, spawnSync } = require('child_process');

const CLI = path.join(__dirname, '..', 'bin', 'cli.js');
const PROXY_PORT = 18597;
const PROVIDER_PORT = 18598;

let home;
let workDir;
let env;
let provider;
const calls = [];

function lastUser(messages) {
  const users = messages.filter(m => m.role === 'user');
  const last = users[users.length - 1];
  return typeof last?.content === 'string' ? last.content : JSON.stringify(last?.content ?? '');
}

function reply(res, message) {
  res.writeHead(200, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({
    id: 'chatcmpl-chat', model: 'mock-model',
    choices: [{ index: 0, message, finish_reason: message.tool_calls ? 'tool_calls' : 'stop' }],
    usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 }
  }));
}

// The mock model: "run node" → calls system.exec once; anything else is
// answered with what it heard and how many user messages it remembers.
function mockProvider(req, res) {
  let body = '';
  req.on('data', c => { body += c; });
  req.on('end', () => {
    const payload = JSON.parse(body);
    calls.push(payload);
    const text = lastUser(payload.messages);
    const userCount = payload.messages.filter(m => m.role === 'user').length;
    const toolResult = payload.messages.filter(m => m.role === 'tool').pop();
    if (/run node/i.test(text) && !toolResult) {
      return reply(res, {
        role: 'assistant',
        content: 'I will check the Node.js version.',
        tool_calls: [{ id: 'call_1', type: 'function', function: { name: 'system_exec', arguments: JSON.stringify({ command: 'node --version' }) } }]
      });
    }
    const content = toolResult
      ? 'Node.js is ' + (JSON.parse(toolResult.content).stdout || '').trim() + '.'
      : `You said: ${text}. I remember ${userCount} message(s).`;
    reply(res, { role: 'assistant', content });
  });
}

function runCli(args, input, timeout = 90000) {
  return new Promise(resolve => {
    const child = spawn(process.execPath, [CLI, ...args], { env, cwd: workDir, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    let out = '';
    child.stdout.on('data', d => { out += d; });
    child.stderr.on('data', d => { out += d; });
    const timer = setTimeout(() => { child.kill(); resolve({ code: 'timeout', out }); }, timeout);
    child.on('exit', code => { clearTimeout(timer); resolve({ code, out }); });
    if (input !== undefined) child.stdin.end(input);
    else child.stdin.end();
  });
}

async function health() {
  const res = await fetch(`http://127.0.0.1:${PROXY_PORT}/health`);
  return res.json();
}

before(async () => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'danavam-chat-test-'));
  workDir = path.join(home, 'work');
  fs.mkdirSync(workDir, { recursive: true });
  fs.mkdirSync(path.join(home, '.claude'), { recursive: true });
  fs.writeFileSync(path.join(home, '.claude', 'nvidia-key.txt'), 'nvapi-chat-test-key-0000000000000000');

  provider = http.createServer(mockProvider);
  await new Promise(r => provider.listen(PROVIDER_PORT, '127.0.0.1', r));

  env = {
    ...process.env,
    HOME: home,
    USERPROFILE: home,
    APPDATA: path.join(home, 'AppData', 'Roaming'),
    DANAVAM_PORT: String(PROXY_PORT),
    DANAVAM_SKIP_LAUNCHER: '1',
    DANAVAM_API_KEY: '',
    DANAVAM_HEADLESS: '1',
    NVIDIA_API_URL: `http://127.0.0.1:${PROVIDER_PORT}/v1/chat/completions`,
    NVIDIA_KEY_PATH: '',
    FORCE_COLOR: '0',
    NO_COLOR: '1',
    NODE_TEST_CONTEXT: '1'
  };
  delete env.NVIDIA_KEY_PATH;
});

after(async () => {
  spawnSync(process.execPath, [CLI, 'proxy', 'stop'], { env, timeout: 30000, windowsHide: true });
  await new Promise(r => provider.close(r));
  try { fs.rmSync(home, { recursive: true, force: true }); } catch {}
});

describe('danavam ask (live, end to end)', () => {
  it('shows each step live, then the answer', async () => {
    const { code, out } = await runCli(['ask', 'run node and tell me the version']);
    assert.strictEqual(code, 0, out);
    assert.match(out, /⏺ I will check the Node\.js version\./);
    assert.match(out, /⏺ system\.exec\(node --version\)/);
    assert.match(out, new RegExp('⎿ {2}exit 0 · ' + process.version.replace(/\./g, '\\.')));
    assert.match(out, new RegExp('⏺ Node\\.js is ' + process.version.replace(/\./g, '\\.')));
    assert.match(out, /✔ Done in [\d.]+s · .* · 1 tool call/);
    // Order: the step is printed before the answer.
    assert.ok(out.indexOf('system.exec(') < out.indexOf('Node.js is v'));
    // Only what matters: no raw JSON or internal log lines.
    assert.ok(!/\{"stdout"|\[ToolExecutor\]|\[SmartExecutor\]/.test(out), out);
  });

  it('runs the command in the folder it was started in', async () => {
    const last = calls.filter(c => c.tools).pop();
    const system = last.messages.find(m => m.role === 'system').content;
    assert.ok(system.includes(workDir), 'working directory not passed to the AI');
  });

  it('--json prints the raw response instead of live steps', async () => {
    const { code, out } = await runCli(['ask', '--json', 'hello there']);
    assert.strictEqual(code, 0, out);
    const data = JSON.parse(out);
    assert.strictEqual(data.status, 200);
    assert.match(data.response.content[0].text, /You said: hello there/);
  });

  it('refuses an empty task (negative)', async () => {
    const { code, out } = await runCli(['ask'], '');
    assert.notStrictEqual(code, 0);
    assert.match(out, /Tell Danavam what to do/);
  });

  it('refuses a folder that does not exist (negative)', async () => {
    const { code, out } = await runCli(['ask', '-d', path.join(home, 'nope'), 'hi']);
    assert.notStrictEqual(code, 0);
    assert.match(out, /Not a directory/);
  });

  it('closes what the task opened once it is done', async () => {
    const h = await health();
    assert.strictEqual(h.background_processes, 0);
    assert.strictEqual(h.browser.open_sessions, 0);
  });
});

describe('danavam chat (interactive, end to end)', () => {
  it('runs several tasks in one session and remembers the conversation', async () => {
    const input = ['hello', 'run node please', 'what did I say first?', '/help', '/bogus', '/clear', 'fresh start', '/exit', ''].join('\n');
    const { code, out } = await runCli(['chat'], input);
    assert.strictEqual(code, 0, out);
    assert.match(out, /Danavam chat · .* · /);
    assert.match(out, /⏺ You said: hello\. I remember 1 message\(s\)\./);
    assert.match(out, /⏺ system\.exec\(node --version\)/);
    assert.match(out, /⏺ Node\.js is v/);
    // Third message: the model received all three user messages.
    assert.match(out, /You said: what did I say first\?\. I remember 3 message\(s\)\./);
    assert.match(out, /\/clear\s+start a new conversation/);
    assert.match(out, /Unknown command: \/bogus/);
    assert.match(out, /New conversation/);
    // After /clear the history starts again.
    assert.match(out, /You said: fresh start\. I remember 1 message\(s\)\./);
    assert.match(out, /Bye\. The browser and everything the chat started were closed\./);
  });

  it('sends earlier answers back as context', () => {
    const chatCalls = calls.filter(c => c.messages.some(m => m.role === 'user' && m.content === 'what did I say first?'));
    const roles = chatCalls[0].messages.filter(m => m.role !== 'system').map(m => m.role);
    assert.deepStrictEqual(roles, ['user', 'assistant', 'user', 'assistant', 'user']);
  });

  it('ends cleanly on end of input (Ctrl+D) and closes its session', async () => {
    const { code, out } = await runCli(['chat'], 'hello\n');
    assert.strictEqual(code, 0, out);
    assert.match(out, /Bye\./);
    const h = await health();
    assert.strictEqual(h.browser.open_sessions, 0);
    assert.strictEqual(h.background_processes, 0);
  });

  it('keeps going after a failed task (negative)', async () => {
    // A provider error for one message must not end the chat.
    const failing = http.createServer((req, res) => { res.writeHead(500); res.end('{}'); });
    await new Promise(r => provider.close(r));
    await new Promise(r => failing.listen(PROVIDER_PORT, '127.0.0.1', r));
    try {
      const { code, out } = await runCli(['chat'], 'first\nsecond\n/exit\n');
      assert.strictEqual(code, 0, out);
      assert.strictEqual((out.match(/✖ .*unavailable/g) || []).length, 2, out);
      assert.match(out, /Bye\./);
    } finally {
      await new Promise(r => failing.close(r));
      provider = http.createServer(mockProvider);
      await new Promise(r => provider.listen(PROVIDER_PORT, '127.0.0.1', r));
    }
  });

  it('is listed in the help', () => {
    const result = spawnSync(process.execPath, [CLI, 'chat', '--help'], { env, encoding: 'utf8', timeout: 30000 });
    assert.strictEqual(result.status, 0);
    assert.match(result.stdout, /Ctrl\+C stops the running task/);
  });
});
