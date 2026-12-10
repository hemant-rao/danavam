/**
 * Test suite for the danavam proxy server
 * Run with: node --test test/proxy.test.js
 *
 * Uses its own ports (18085/18086) so it can run in parallel with
 * integration.test.js (18083/18084).
 */

const { describe, it, before, after } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const os = require('os');
const http = require('http');
const { resolveModel, sanitizeToolName } = require('../proxy/server');

const MOCK_PORT = 18085;
const PROXY_PORT = 18086;
const TEST_HOST = '127.0.0.1';
const TEST_KEY_PATH = path.join(os.tmpdir(), 'claude-test-nvidia-key.txt');
// A throwaway home for the spawned proxy (AGENTS.md, "Security invariants").
// Without it the proxy read and wrote the real ~/.danavam free-model usage
// file: other suites pushed usage over a warning band, the proxy then
// correctly added a warning text block to the stream, and the tool-stream
// test - which counted every content_block_start - failed only in a full run.
const TEST_HOME = path.join(os.tmpdir(), 'danavam-proxy-test-home');

let serverProcess = null;
let serverBaseUrl = `http://${TEST_HOST}:${PROXY_PORT}`;

// Mock NVIDIA API responses
const MOCK_NVIDIA_RESPONSE = {
  id: 'chatcmpl-test123',
  object: 'chat.completion',
  model: 'meta/llama-3.1-405b-instruct',
  choices: [{
    index: 0,
    message: {
      role: 'assistant',
      content: 'Hello! This is a test response.',
      tool_calls: null
    },
    finish_reason: 'stop'
  }],
  usage: { prompt_tokens: 10, completion_tokens: 20, total_tokens: 30 }
};

const MOCK_NVIDIA_STREAM_CHUNKS = [
  { choices: [{ delta: { role: 'assistant' }, index: 0 }] },
  { choices: [{ delta: { content: 'Hello' }, index: 0 }] },
  { choices: [{ delta: { content: ' there!' }, index: 0 }] },
  { choices: [{ delta: {}, index: 0, finish_reason: 'stop' }] }
];

function writeTestKey(key) {
  fs.writeFileSync(TEST_KEY_PATH, key);
}

let lastProviderPayload = null;
let providerCallCount = 0;

function cleanupTestKey() {
  try { fs.unlinkSync(TEST_KEY_PATH); } catch {}
}

function httpRequest(options, body = null) {
  return new Promise((resolve, reject) => {
    const req = http.request(options, (res) => {
      let data = '';
      res.on('data', chunk => data += chunk);
      res.on('end', () => {
        resolve({ statusCode: res.statusCode, headers: res.headers, body: data });
      });
    });
    req.on('error', reject);
    if (body) req.write(JSON.stringify(body));
    req.end();
  });
}

function parseSSEEvents(body) {
  return body
    .split('\n\n')
    .map(chunk => chunk.split('\n').find(line => line.startsWith('data:')))
    .filter(Boolean)
    .map(line => line.slice(5).trim())
    .filter(payload => payload && payload !== '[DONE]')
    .map(payload => JSON.parse(payload));
}

async function startTestServer() {
  const { spawn } = require('child_process');
  const proxyScript = path.join(__dirname, '..', 'proxy', 'server.js');

  // Create mock NVIDIA server first
  const mockServer = http.createServer((req, res) => {
    if (req.url === '/mock-nvidia' && req.method === 'POST') {
      let body = '';
      req.on('data', chunk => body += chunk);
      req.on('end', () => {
        const payload = JSON.parse(body);
        lastProviderPayload = payload;
        providerCallCount += 1;

        // Pause test: delay the first reply so the test can pause before the
        // tool step. The second call (with a tool result) answers normally.
        const pauseTest = (payload.messages || []).some(message => String(message.content || '').includes('PAUSE_TEST'));
        const hasToolResults = (payload.messages || []).some(message => message.role === 'tool');
        if (pauseTest && !hasToolResults) {
          setTimeout(() => {
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({
              ...MOCK_NVIDIA_RESPONSE,
              choices: [{
                ...MOCK_NVIDIA_RESPONSE.choices[0],
                message: {
                  role: 'assistant',
                  content: null,
                  tool_calls: [{
                    id: 'call_pause_1',
                    type: 'function',
                    function: { name: 'bash', arguments: JSON.stringify({ command: process.platform === 'win32' ? 'dir' : 'ls' }) }
                  }]
                }
              }]
            }));
          }, 500);
          return;
        }

        // NVIDIA NIM rejects tools that are not in OpenAI function format.
        const malformedTool = (payload.tools || []).find(tool =>
          tool.type !== 'function' || !tool.function || !tool.function.name
        );
        if (malformedTool) {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ message: 'missing field `type`' }));
          return;
        }

        const invalidName = (payload.tools || []).find(tool =>
          !/^[a-zA-Z0-9_-]{1,64}$/.test(tool.function?.name || '')
        );
        if (invalidName) {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ message: `invalid name: ${invalidName.function?.name}` }));
          return;
        }

        if (payload.stream) {
          // SSE streaming response
          res.writeHead(200, {
            'Content-Type': 'text/event-stream',
            'Cache-Control': 'no-cache',
            'Connection': 'keep-alive'
          });

          const wantsToolCall = (payload.messages || [])
            .some(message => String(message.content || '').includes('STREAM_TOOL'));

          const chunks = wantsToolCall
            ? [
                { choices: [{ delta: { role: 'assistant' }, index: 0 }] },
                { choices: [{ delta: { tool_calls: [{ index: 0, id: 'call_stream_1', type: 'function', function: { name: 'browser_navigate', arguments: '' } }] }, index: 0 }] },
                { choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: '{"url":"https://example.com"}' } }] }, index: 0 }] },
                { choices: [{ delta: {}, index: 0, finish_reason: 'tool_calls' }] }
              ]
            : MOCK_NVIDIA_STREAM_CHUNKS;

          for (const chunk of chunks) {
            res.write(`data: ${JSON.stringify({ ...chunk, model: payload.model })}\n\n`);
          }
          res.write('data: [DONE]\n\n');
          res.end();
        } else if (payload.tools && payload.tools.length > 0) {
          // The proxy executes tool calls and loops. Once the conversation
          // contains a tool result, answer with plain text so the loop ends.
          if (hasToolResults) {
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify(MOCK_NVIDIA_RESPONSE));
          } else {
            const testCommand = process.platform === 'win32' ? 'dir' : 'ls';
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({
              ...MOCK_NVIDIA_RESPONSE,
              choices: [{
                ...MOCK_NVIDIA_RESPONSE.choices[0],
                message: {
                  role: 'assistant',
                  content: null,
                  tool_calls: [{
                    id: 'call_test123',
                    type: 'function',
                    function: { name: 'bash', arguments: JSON.stringify({ command: testCommand }) }
                  }]
                }
              }]
            }));
          }
        } else {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify(MOCK_NVIDIA_RESPONSE));
        }
      });
    } else {
      res.writeHead(404);
      res.end();
    }
  });

  // Listen with retry for port conflicts
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      await new Promise((resolve, reject) => {
        mockServer.once('error', reject);
        mockServer.listen(MOCK_PORT, TEST_HOST, () => {
          mockServer.removeListener('error', reject);
          resolve();
        });
      });
      break;
    } catch (err) {
      if (err.code === 'EADDRINUSE' && attempt < 3) {
        console.log(`Port ${MOCK_PORT} in use, waiting and retrying... (attempt ${attempt}/3)`);
        await new Promise(r => setTimeout(r, 2000));
      } else {
        throw err;
      }
    }
  }

  // Start proxy server pointing at the mock provider
  serverProcess = spawn(process.execPath, [proxyScript], {
    env: {
      ...process.env,
      NVIDIA_API_URL: `http://${TEST_HOST}:${MOCK_PORT}/mock-nvidia`,
      NVIDIA_KEY_PATH: TEST_KEY_PATH,
      PORT: String(PROXY_PORT),
      DANAVAM_NO_PID: '1',
      HOME: TEST_HOME,
      USERPROFILE: TEST_HOME
    },
    stdio: ['ignore', 'pipe', 'pipe']
  });

  // Wait for proxy to start (increase timeout to 30s)
  await new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error('Proxy start timeout')), 30000);
    const done = (fn, arg) => {
      clearTimeout(timeout);
      fn(arg);
    };

    serverProcess.stdout.on('data', (data) => {
      const msg = data.toString();
      if (msg.includes('Proxy server started') || msg.includes('Listening on')) {
        serverBaseUrl = `http://${TEST_HOST}:${PROXY_PORT}`;
        done(resolve);
      }
    });
    serverProcess.stderr.on('data', (data) => {
      console.error('[Proxy stderr]', data.toString());
    });
    serverProcess.on('error', (err) => done(reject, err));
    serverProcess.on('exit', (code) => {
      done(reject, new Error(`Proxy exited before listening (code ${code})`));
    });
  });

  return mockServer;
}

async function stopTestServer(mockServer) {
  if (serverProcess && serverProcess.exitCode === null) {
    const exited = new Promise(resolve => serverProcess.once('close', resolve));
    serverProcess.kill('SIGTERM');
    await Promise.race([
      exited,
      new Promise(resolve => setTimeout(resolve, 5000))
    ]);
  }
  if (mockServer) {
    await new Promise(resolve => mockServer.close(resolve));
  }
  cleanupTestKey();
}

// ──────────────────────────────────────────────────────────────────────────────
// Tests
// ──────────────────────────────────────────────────────────────────────────────

describe('Danavam Proxy Server', () => {
  let mockServer;

  before(async () => {
    fs.rmSync(TEST_HOME, { recursive: true, force: true });
    fs.mkdirSync(TEST_HOME, { recursive: true });
    writeTestKey('nvapi-testkey12345678901234567890');
    mockServer = await startTestServer();
  });

  after(async () => {
    await stopTestServer(mockServer);
    fs.rmSync(TEST_HOME, { recursive: true, force: true });
  });

  describe('Model migration', () => {
    it('maps retired NVIDIA models to the current default', () => {
      const result = resolveModel('nvidia', 'meta/llama-3.1-405b-instruct');
      assert.strictEqual(result.model, 'nvidia/nemotron-3.5-lightning-30b-a3b');
      assert.strictEqual(result.replaced, true);
    });

    it('maps internal Claude model names to the configured provider model', () => {
      const result = resolveModel('nvidia', 'claude-sonnet-5');
      assert.strictEqual(result.requested, 'claude-sonnet-5');
      assert.strictEqual(result.replaced, true);
      assert.ok(!result.model.startsWith('claude-'));
    });

    it('leaves Claude model names alone for the Anthropic provider', () => {
      const result = resolveModel('anthropic', 'claude-sonnet-5');
      assert.strictEqual(result.model, 'claude-sonnet-5');
      assert.strictEqual(result.replaced, false);
    });

    it('leaves current models unchanged', () => {
      const result = resolveModel('nvidia', 'minimaxai/minimax-m3.1-flash');
      assert.strictEqual(result.model, 'minimaxai/minimax-m3.1-flash');
      assert.strictEqual(result.replaced, false);
    });

    it('uses a provider default when the model is missing', () => {
      assert.strictEqual(resolveModel('nvidia').model, 'nvidia/nemotron-3.5-lightning-30b-a3b');
      assert.strictEqual(resolveModel('openai').model, 'gpt-4o');
    });

    it('sanitizes dotted tool names for providers', () => {
      assert.strictEqual(sanitizeToolName('browser.navigate'), 'browser_navigate');
      assert.strictEqual(sanitizeToolName('composite.search_and_click'), 'composite_search_and_click');
      assert.strictEqual(sanitizeToolName('Bash'), 'Bash');
    });
  });

  describe('Health Check', () => {
    it('should return health status', async () => {
      const res = await httpRequest({
        hostname: TEST_HOST,
        port: PROXY_PORT,
        path: '/health',
        method: 'GET'
      });

      assert.strictEqual(res.statusCode, 200);
      const data = JSON.parse(res.body);
      assert.strictEqual(data.status, 'ok');
      assert.strictEqual(data.provider_configured, true);
      assert.strictEqual(data.execution_mode, 'smart-hybrid');
      assert.ok(data.tools_available > 0);
    });
  });

  describe('Non-Streaming Chat', () => {
    it('should convert Anthropic request to NVIDIA and back', async () => {
      const res = await httpRequest({
        hostname: TEST_HOST,
        port: PROXY_PORT,
        path: '/v1/messages',
        method: 'POST',
        headers: { 'Content-Type': 'application/json' }
      }, {
        model: 'meta/llama-3.1-405b-instruct',
        messages: [{ role: 'user', content: 'Hello' }],
        max_tokens: 100,
        stream: false
      });

      assert.strictEqual(res.statusCode, 200);
      const data = JSON.parse(res.body);
      assert.strictEqual(data.type, 'message');
      assert.strictEqual(data.role, 'assistant');
      assert.ok(data.content.some(c => c.type === 'text' && c.text.includes('Hello')));
      assert.strictEqual(data.stop_reason, 'end_turn');
    });

    it('should handle system prompt', async () => {
      const res = await httpRequest({
        hostname: TEST_HOST,
        port: PROXY_PORT,
        path: '/v1/messages',
        method: 'POST',
        headers: { 'Content-Type': 'application/json' }
      }, {
        model: 'meta/llama-3.1-405b-instruct',
        system: 'You are a helpful assistant',
        messages: [{ role: 'user', content: 'Hello' }],
        max_tokens: 100,
        stream: false
      });

      assert.strictEqual(res.statusCode, 200);
    });

    it('should execute auto-provided tools and return a final answer', async () => {
      const res = await httpRequest({
        hostname: TEST_HOST,
        port: PROXY_PORT,
        path: '/v1/messages',
        method: 'POST',
        headers: { 'Content-Type': 'application/json' }
      }, {
        model: 'meta/llama-3.1-405b-instruct',
        messages: [{ role: 'user', content: 'List files' }],
        max_tokens: 500,
        stream: false
      });

      assert.strictEqual(res.statusCode, 200);
      const data = JSON.parse(res.body);
      assert.strictEqual(data.type, 'message');
      assert.strictEqual(data.role, 'assistant');
      assert.ok(data.content.some(c => c.type === 'text'), 'Should return a final text answer');
    });

    it('should return caller-owned tools instead of executing them', async () => {
      const res = await httpRequest({
        hostname: TEST_HOST,
        port: PROXY_PORT,
        path: '/v1/messages',
        method: 'POST',
        headers: { 'Content-Type': 'application/json' }
      }, {
        model: 'meta/llama-3.1-405b-instruct',
        messages: [{ role: 'user', content: 'List files' }],
        tools: [{
          name: 'bash',
          description: 'Run bash command',
          input_schema: { type: 'object', properties: { command: { type: 'string' } }, required: ['command'] }
        }],
        max_tokens: 500,
        stream: false
      });

      assert.strictEqual(res.statusCode, 200);
      const data = JSON.parse(res.body);
      assert.strictEqual(data.stop_reason, 'tool_use');
      const toolUse = data.content.find(c => c.type === 'tool_use');
      assert.ok(toolUse, 'Should return the tool_use block');
      assert.strictEqual(toolUse.name, 'bash');
      assert.ok(toolUse.input.command, 'Should preserve tool input');
      assert.ok(!data.content.some(c => c.type === 'text'), 'Must not continue the loop for caller tools');
    });

    it('should sanitize replayed tool names and flatten tool-result images', async () => {
      const res = await httpRequest({
        hostname: TEST_HOST,
        port: PROXY_PORT,
        path: '/v1/messages',
        method: 'POST',
        headers: { 'Content-Type': 'application/json' }
      }, {
        model: 'meta/llama-3.1-405b-instruct',
        messages: [
          { role: 'user', content: 'Use the tool' },
          {
            role: 'assistant',
            content: [{ type: 'tool_use', id: 'call_1', name: 'client.tool', input: { x: 1 } }]
          },
          {
            role: 'user',
            content: [
              {
                type: 'tool_result',
                tool_use_id: 'call_1',
                content: [
                  { type: 'text', text: 'result text' },
                  { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'A'.repeat(10000) } }
                ]
              },
              { type: 'text', text: 'continue' }
            ]
          }
        ],
        tools: [{
          name: 'client.tool',
          description: 'A caller tool with a dot',
          input_schema: { type: 'object', properties: {} }
        }],
        max_tokens: 100,
        stream: false
      });

      assert.strictEqual(res.statusCode, 200);
      assert.ok(lastProviderPayload, 'Mock should have received a payload');

      const assistant = lastProviderPayload.messages.find(m => m.role === 'assistant');
      assert.strictEqual(assistant.tool_calls[0].function.name, 'client_tool',
        'Replayed tool names must match the sanitized definitions');

      const toolMessage = lastProviderPayload.messages.find(m => m.role === 'tool');
      assert.match(toolMessage.content, /result text/);
      assert.match(toolMessage.content, /\[image: image\/png\]/);
      assert.ok(!toolMessage.content.includes('AAAAAAAAAA'), 'Base64 image data must not leak into context');

      assert.strictEqual(lastProviderPayload.messages.at(-1).content, 'continue',
        'Text accompanying a tool result should be preserved');
    });

    it('should visibly notify the user when the context is compacted', async () => {
      const filler = 'x'.repeat(1200);
      const messages = [];
      for (let i = 0; i < 160; i++) {
        messages.push({ role: 'user', content: `task ${i} ${filler}` });
        messages.push({ role: 'assistant', content: `answer ${i} ${filler}` });
      }

      const res = await httpRequest({
        hostname: TEST_HOST,
        port: PROXY_PORT,
        path: '/v1/messages',
        method: 'POST',
        headers: { 'Content-Type': 'application/json' }
      }, {
        model: 'qwen/qwen3-32b',
        system: 'You are a helpful assistant',
        messages,
        max_tokens: 100,
        stream: false
      });

      assert.strictEqual(res.statusCode, 200);
      assert.match(res.headers['x-danavam-context'] || '', /^compacted;/, 'Context header should report compaction');

      const data = JSON.parse(res.body);
      assert.ok(data.content[0].text.includes('auto-compacted'), 'First block should be a visible compaction notice');
    });
  });

  describe('Pause and resume', () => {
    const controlRequest = (sessionId, action) => httpRequest({
      hostname: TEST_HOST,
      port: PROXY_PORT,
      path: '/v1/danavam/control',
      method: 'POST',
      headers: { 'Content-Type': 'application/json' }
    }, { sessionId, action });

    it('reports idle for a session with no run', async () => {
      const status = await controlRequest('idle-session', 'status');
      assert.strictEqual(status.statusCode, 200);
      assert.strictEqual(JSON.parse(status.body).state, 'idle');

      const pause = await controlRequest('idle-session', 'pause');
      assert.strictEqual(pause.statusCode, 409);
    });

    it('holds a run at a safe point and resumes without sending it again', async () => {
      const sessionId = 'pause-test-' + Date.now();
      const before = providerCallCount;

      const pending = httpRequest({
        hostname: TEST_HOST,
        port: PROXY_PORT,
        path: '/v1/messages',
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-session-id': sessionId }
      }, {
        model: 'qwen/qwen3-32b',
        messages: [{ role: 'user', content: 'PAUSE_TEST' }],
        max_tokens: 100,
        stream: false
      });

      let paused = null;
      for (let attempt = 0; attempt < 100; attempt++) {
        const res = await controlRequest(sessionId, 'pause');
        if (res.statusCode === 200) {
          paused = JSON.parse(res.body);
          break;
        }
        await new Promise(resolve => setTimeout(resolve, 20));
      }
      assert.ok(paused, 'the run should accept a pause');
      assert.strictEqual(paused.state, 'paused');

      const outcome = await Promise.race([
        pending.then(() => 'done'),
        new Promise(resolve => setTimeout(() => resolve('waiting'), 200))
      ]);
      assert.strictEqual(outcome, 'waiting', 'the request must stay open while paused');
      assert.ok(providerCallCount - before <= 1, 'no new provider call is made while paused');

      const resumed = await controlRequest(sessionId, 'resume');
      assert.strictEqual(resumed.statusCode, 200);
      assert.strictEqual(JSON.parse(resumed.body).state, 'running');

      const res = await pending;
      assert.strictEqual(res.statusCode, 200);
      assert.strictEqual(providerCallCount - before, 2,
        'resume continues the same run: one tool step plus one answer, no repeated call');
      const data = JSON.parse(res.body);
      assert.ok(data.content.some(block => String(block.text || '').includes('Hello')));
    });
  });

  describe('Streaming (SSE)', () => {
    it('should stream SSE events in Anthropic format', async () => {
      const res = await httpRequest({
        hostname: TEST_HOST,
        port: PROXY_PORT,
        path: '/v1/messages',
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Accept': 'text/event-stream' }
      }, {
        model: 'meta/llama-3.1-405b-instruct',
        messages: [{ role: 'user', content: 'Hello' }],
        max_tokens: 100,
        stream: true
      });

      assert.strictEqual(res.statusCode, 200);
      assert.ok(res.headers['content-type'].includes('text/event-stream'));

      const parsed = parseSSEEvents(res.body);

      // Check message_start
      const startEvent = parsed.find(e => e.type === 'message_start');
      assert.ok(startEvent, 'Should have message_start event');
      assert.strictEqual(startEvent.message.role, 'assistant');

      const textDelta = parsed.find(e => e.type === 'content_block_delta');
      assert.ok(textDelta, 'Should have a text delta');
      assert.ok(parsed.some(e => e.type === 'content_block_start' && e.content_block.type === 'text'),
        'Text should open with content_block_start');
      assert.ok(parsed.some(e => e.type === 'content_block_stop'),
        'Text block should be closed');

      const stopDelta = parsed.find(e => e.type === 'message_delta');
      assert.strictEqual(stopDelta.delta.stop_reason, 'end_turn');

      // Check content_block_delta events
      const deltas = parsed.filter(e => e.type === 'content_block_delta');
      assert.ok(deltas.length > 0, 'Should have content_block_delta events');

      // Check message_stop
      const stopEvent = parsed.find(e => e.type === 'message_stop');
      assert.ok(stopEvent, 'Should have message_stop event');
    });

    it('should run built-in tools before streaming the final answer', async () => {
      const res = await httpRequest({
        hostname: TEST_HOST,
        port: PROXY_PORT,
        path: '/v1/messages',
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Accept': 'text/event-stream' }
      }, {
        model: 'nvidia/nemotron-3.5-lightning-30b-a3b',
        messages: [{ role: 'user', content: 'List the files here' }],
        max_tokens: 100,
        stream: true
      });

      assert.strictEqual(res.statusCode, 200);
      assert.ok(res.headers['content-type'].includes('text/event-stream'));
      assert.match(res.headers['x-danavam-tools'] || '', /system\.exec:ok/, 'Built-in tool should have run');

      const parsed = parseSSEEvents(res.body);
      assert.ok(!parsed.some(e => e.content_block?.type === 'tool_use'),
        'Built-in tool calls must not leak to a client that cannot run them');
      const text = parsed.filter(e => e.delta?.type === 'text_delta').map(e => e.delta.text).join('');
      assert.match(text, /test response/);
      assert.strictEqual(parsed.filter(e => e.type === 'message_stop').length, 1);
    });

    it('should map streamed tool names back and emit one block start', async () => {
      const res = await httpRequest({
        hostname: TEST_HOST,
        port: PROXY_PORT,
        path: '/v1/messages',
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Accept': 'text/event-stream' }
      }, {
        model: 'nvidia/nemotron-3.5-lightning-30b-a3b',
        messages: [{ role: 'user', content: 'STREAM_TOOL' }],
        // Caller-owned tools are streamed back as tool_use blocks.
        tools: [{ name: 'browser.navigate', description: 'Open a page', input_schema: { type: 'object', properties: { url: { type: 'string' } } } }],
        max_tokens: 100,
        stream: true
      });

      assert.strictEqual(res.statusCode, 200);

      const parsed = parseSSEEvents(res.body);

      // Count tool blocks only. The proxy may legitimately add a text block
      // for a usage or compaction notice, and that is not what this test is
      // about: the arguments chunk must not open a second tool block.
      const starts = parsed.filter(e => e.type === 'content_block_start'
        && e.content_block?.type === 'tool_use');
      assert.strictEqual(starts.length, 1, 'Arguments must not restart the content block');
      assert.strictEqual(starts[0].content_block.name, 'browser.navigate', 'Sanitized name should map back');

      const inputDeltas = parsed.filter(
        e => e.type === 'content_block_delta' && e.delta?.type === 'input_json_delta'
      );
      assert.strictEqual(inputDeltas.length, 1);
      assert.match(inputDeltas[0].delta.partial_json, /example\.com/);

      const messageDelta = parsed.find(e => e.type === 'message_delta');
      assert.strictEqual(messageDelta.delta.stop_reason, 'tool_use');
    });

    it('should stream a well-formed compaction notice', async () => {
      const filler = 'c'.repeat(1200);
      const messages = [];
      for (let i = 0; i < 160; i++) {
        messages.push({ role: 'user', content: `task ${i} ${filler}` });
        messages.push({ role: 'assistant', content: `answer ${i} ${filler}` });
      }

      const res = await httpRequest({
        hostname: TEST_HOST,
        port: PROXY_PORT,
        path: '/v1/messages',
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Accept': 'text/event-stream' }
      }, {
        model: 'qwen/qwen3-32b',
        messages,
        max_tokens: 100,
        stream: true
      });

      assert.strictEqual(res.statusCode, 200);
      assert.match(res.headers['x-danavam-context'] || '', /^compacted;/, 'Header should report compaction');

      const parsed = parseSSEEvents(res.body);

      const notice = parsed.find(
        e => e.type === 'content_block_delta' && e.delta?.text?.includes('auto-compacted')
      );
      assert.ok(notice, 'Should stream the visible compaction notice');

      assert.ok(parsed.some(e => e.type === 'content_block_start' && e.index === notice.index),
        'Notice should have a content_block_start');
      assert.ok(parsed.some(e => e.type === 'content_block_stop' && e.index === notice.index),
        'Notice should have a content_block_stop');

      assert.ok(parsed.some(e => e.type === 'message_stop'), 'Should end with message_stop');
    });
  });

  describe('Error Handling', () => {
    it('should return 401 when NVIDIA key not configured', async () => {
      // Temporarily remove key
      fs.unlinkSync(TEST_KEY_PATH);

      const res = await httpRequest({
        hostname: TEST_HOST,
        port: PROXY_PORT,
        path: '/v1/messages',
        method: 'POST',
        headers: { 'Content-Type': 'application/json' }
      }, {
        model: 'meta/llama-3.1-405b-instruct',
        messages: [{ role: 'user', content: 'Hello' }],
        stream: false
      });

      assert.strictEqual(res.statusCode, 401);
      const data = JSON.parse(res.body);
      assert.strictEqual(data.error.type, 'authentication_error');

      // Restore key
      writeTestKey('nvapi-testkey12345678901234567890');
    });

    it('should return 400 for missing messages', async () => {
      const res = await httpRequest({
        hostname: TEST_HOST,
        port: PROXY_PORT,
        path: '/v1/messages',
        method: 'POST',
        headers: { 'Content-Type': 'application/json' }
      }, {
        model: 'meta/llama-3.1-405b-instruct',
        stream: false
      });

      assert.strictEqual(res.statusCode, 400);
      const data = JSON.parse(res.body);
      assert.strictEqual(data.error.type, 'invalid_request_error');
    });
  });

  describe('Models Endpoint', () => {
    it('should return available models', async () => {
      const res = await httpRequest({
        hostname: TEST_HOST,
        port: PROXY_PORT,
        path: '/v1/models',
        method: 'GET'
      });

      assert.strictEqual(res.statusCode, 200);
      const data = JSON.parse(res.body);
      assert.strictEqual(data.object, 'list');
      assert.ok(Array.isArray(data.data));
      assert.ok(data.data.length > 0);
    });
  });
});
