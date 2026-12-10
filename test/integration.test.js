/**
 * Integration test with mock NVIDIA/OpenAI server
 * Run with: node test/integration.test.js
 */

const http = require('http');
const { spawn } = require('child_process');
const path = require('path');
const os = require('os');
const fs = require('fs');
const assert = require('node:assert');

const TEST_PORT = 18083;
const MOCK_PROVIDER_PORT = 18084;
const TEST_KEY_PATH = path.join(os.tmpdir(), 'danavam-test-key.txt');

let mockServer = null;
let proxyProcess = null;
let toolCallCount = 0;

const MOCK_RESPONSE = {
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

const MOCK_STREAM_CHUNKS = [
  { choices: [{ delta: { role: 'assistant' }, index: 0 }] },
  { choices: [{ delta: { content: 'Hello' }, index: 0 }] },
  { choices: [{ delta: { content: ' there!' }, index: 0 }] },
  { choices: [{ delta: {}, index: 0, finish_reason: 'stop' }] }
];

function writeTestKey() {
  fs.writeFileSync(TEST_KEY_PATH, 'nvapi-testkey12345678901234567890');
}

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

async function startMockProviderServer() {
  return new Promise((resolve) => {
    mockServer = http.createServer((req, res) => {
      if (req.url === '/v1/chat/completions' && req.method === 'POST') {
        let body = '';
        req.on('data', chunk => body += chunk);
        req.on('end', () => {
          const payload = JSON.parse(body);
          
          const auth = req.headers['authorization'];
          if (!auth || !auth.startsWith('Bearer nvapi-')) {
            res.writeHead(401, { 'Content-Type': 'application/json' });
            return res.end(JSON.stringify({ error: { message: 'Invalid API key' } }));
          }

          if (payload.stream) {
            res.writeHead(200, {
              'Content-Type': 'text/event-stream',
              'Cache-Control': 'no-cache',
              'Connection': 'keep-alive'
            });
            
            for (const chunk of MOCK_STREAM_CHUNKS) {
              res.write(`data: ${JSON.stringify({ ...chunk, model: payload.model })}\n\n`);
            }
            res.write('data: [DONE]\n\n');
            res.end();
          } else {
            if (payload.tools && payload.tools.length > 0) {
              // Check if tool results are in the conversation (meaning tool was already executed)
              const hasToolResults = payload.messages.some(m => m.role === 'tool');
              
              if (hasToolResults || toolCallCount >= 1) {
                // Tool already executed, return final response
                toolCallCount = 0; // Reset for next test
                res.writeHead(200, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify(MOCK_RESPONSE));
              } else {
                // First call - return tool call
                toolCallCount++;
                const testCommand = process.platform === 'win32' ? 'dir' : 'ls';
                res.writeHead(200, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({
                  ...MOCK_RESPONSE,
                  choices: [{
                    ...MOCK_RESPONSE.choices[0],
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
              res.end(JSON.stringify(MOCK_RESPONSE));
            }
          }
        });
      } else if (req.url === '/health') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ status: 'ok' }));
      } else {
        res.writeHead(404);
        res.end();
      }
    });
    
    mockServer.listen(MOCK_PROVIDER_PORT, '127.0.0.1', () => {
      console.log(`[Mock Provider] Listening on http://127.0.0.1:${MOCK_PROVIDER_PORT}`);
      resolve();
    });
  });
}

async function startProxyServer() {
  return new Promise((resolve, reject) => {
    const proxyScript = path.join(__dirname, '..', 'proxy', 'server.js');
    
    proxyProcess = spawn(process.execPath, [proxyScript], {
      env: { 
        ...process.env, 
        NVIDIA_API_URL: `http://127.0.0.1:${MOCK_PROVIDER_PORT}/v1/chat/completions`,
        NVIDIA_KEY_PATH: TEST_KEY_PATH,
        PORT: String(TEST_PORT),
        DANAVAM_NO_PID: '1'
      },
      stdio: ['ignore', 'pipe', 'pipe']
    });

    proxyProcess.stdout.on('data', (data) => {
      const msg = data.toString();
      console.log('[Proxy]', msg.trim());
      if (msg.includes('Proxy server started') || msg.includes('Listening on')) {
        resolve();
      }
    });
    
    proxyProcess.stderr.on('data', (data) => {
      console.error('[Proxy stderr]', data.toString().trim());
    });

    proxyProcess.on('error', reject);
    
    setTimeout(() => reject(new Error('Proxy start timeout')), 60000);
  });
}

async function stopServers() {
  if (proxyProcess && proxyProcess.exitCode === null) {
    const exited = new Promise(resolve => proxyProcess.on('close', resolve));
    proxyProcess.kill('SIGTERM');
    await Promise.race([
      exited,
      new Promise(resolve => setTimeout(resolve, 5000))
    ]);
  }
  if (mockServer) {
    await new Promise(resolve => mockServer.close(resolve));
  }
  cleanupTestKey();
  // Small delay to ensure port is released
  await new Promise(resolve => setTimeout(resolve, 1000));
}

function parseSSE(body) {
  return body
    .split('\n\n')
    .map(chunk => chunk.split('\n').find(line => line.startsWith('data:')))
    .filter(Boolean)
    .map(line => line.slice(5).trim())
    .filter(payload => payload && payload !== '[DONE]')
    .map(payload => JSON.parse(payload));
}

async function runIntegrationTests() {
  console.log('🧪 Starting Integration Tests\n');
  
  try {
    writeTestKey();
    await startMockProviderServer();
    await startProxyServer();
    
    console.log('\n⏳ Waiting for proxy to be ready...');
    await new Promise(r => setTimeout(r, 500));
    
    // Test 1: Health check
    console.log('\n📋 Test 1: Health check');
    const health = await httpRequest({
      hostname: '127.0.0.1',
      port: TEST_PORT,
      path: '/health',
      method: 'GET'
    });
    console.log('Status:', health.statusCode);
    const healthData = JSON.parse(health.body);
    console.log('Data:', healthData);
    assert.ok(health.statusCode === 200, 'Health check should return 200');
    assert.ok(healthData.provider_configured === true, 'Should have provider configured');
    console.log('✅ PASS');

    // Test 2: Non-streaming chat
    console.log('\n📋 Test 2: Non-streaming chat');
    const chat = await httpRequest({
      hostname: '127.0.0.1',
      port: TEST_PORT,
      path: '/v1/messages',
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-ai-provider': 'nvidia' }
    }, {
      model: 'meta/llama-3.1-405b-instruct',
      messages: [{ role: 'user', content: 'Hello' }],
      max_tokens: 100,
      stream: false
    });
    console.log('Status:', chat.statusCode);
    const chatData = JSON.parse(chat.body);
    console.log('Data:', JSON.stringify(chatData, null, 2));
    assert.ok(chat.statusCode === 200, 'Chat should return 200');
    assert.ok(chatData.type === 'message', 'Should be message type');
    assert.ok(chatData.role === 'assistant', 'Should be assistant role');
    assert.ok(chatData.content.some(c => c.type === 'text'), 'Should have text content');
    assert.ok(chatData.stop_reason === 'end_turn', 'Should be end_turn');
    console.log('✅ PASS');

    // Test 3: Streaming chat (SSE)
    console.log('\n📋 Test 3: Streaming chat (SSE)');
    const stream = await httpRequest({
      hostname: '127.0.0.1',
      port: TEST_PORT,
      path: '/v1/messages',
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Accept': 'text/event-stream', 'x-ai-provider': 'nvidia' }
    }, {
      model: 'meta/llama-3.1-405b-instruct',
      messages: [{ role: 'user', content: 'Hello' }],
      max_tokens: 100,
      stream: true
    });
    console.log('Status:', stream.statusCode);
    assert.ok(stream.statusCode === 200, 'Stream should return 200');
    assert.ok(stream.headers['content-type'].includes('text/event-stream'), 'Should be SSE');
    
    const events = parseSSE(stream.body);
    console.log(`Received ${events.length} SSE events:`);
    events.forEach((e, i) => console.log(`  ${i+1}. ${e.type}${e.delta ? ` (${e.delta.type})` : ''}`));
    
    const eventTypes = events.map(e => e.type);
    assert.ok(eventTypes.includes('message_start'), 'Should have message_start');
    assert.ok(eventTypes.filter(t => t === 'content_block_delta').length > 0, 'Should have content_block_delta');
    assert.ok(eventTypes.includes('message_stop'), 'Should have message_stop');
    console.log('✅ PASS');

    // Test 4: Tool calling (non-streaming)
    // No client tools are supplied, so the proxy auto-provides its built-ins.
    // This tests the full tool execution loop: LLM calls tool -> we execute -> LLM returns final result
    console.log('\n📋 Test 4: Tool calling (non-streaming, auto-provided tools)');
    const toolChat = await httpRequest({
      hostname: '127.0.0.1',
      port: TEST_PORT,
      path: '/v1/messages',
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-ai-provider': 'nvidia' }
    }, {
      model: 'meta/llama-3.1-405b-instruct',
      messages: [{ role: 'user', content: 'List files' }],
      max_tokens: 500,
      stream: false
    });
    console.log('Status:', toolChat.statusCode);
    const toolData = JSON.parse(toolChat.body);
    console.log('Data:', JSON.stringify(toolData, null, 2));
    assert.ok(toolChat.statusCode === 200, 'Tool chat should return 200');
    // After tool execution, LLM should return final text response
    assert.ok(toolData.type === 'message', 'Should be message type');
    assert.ok(toolData.role === 'assistant', 'Should be assistant role');
    assert.ok(toolData.content && toolData.content.length > 0, 'Should have content');
    // The final response should be text (result of tool execution)
    assert.ok(toolData.content.some(c => c.type === 'text'), 'Should have text content');
    console.log('✅ PASS');

    // Test 4b: Caller-owned tools must be returned to the caller, not executed
    // by the proxy. This is what keeps Claude Code's permissions in control.
    console.log('\n📋 Test 4b: Caller-owned tool passthrough');
    const clientToolChat = await httpRequest({
      hostname: '127.0.0.1',
      port: TEST_PORT,
      path: '/v1/messages',
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-ai-provider': 'nvidia' }
    }, {
      model: 'meta/llama-3.1-405b-instruct',
      messages: [{ role: 'user', content: 'Run the bash tool' }],
      tools: [{
        name: 'bash',
        description: 'Run bash command',
        input_schema: { type: 'object', properties: { command: { type: 'string' } }, required: ['command'] }
      }],
      max_tokens: 500,
      stream: false
    });
    console.log('Status:', clientToolChat.statusCode);
    const clientToolData = JSON.parse(clientToolChat.body);
    console.log('Data:', JSON.stringify(clientToolData, null, 2));
    assert.ok(clientToolChat.statusCode === 200, 'Caller-tool chat should return 200');
    assert.ok(clientToolData.stop_reason === 'tool_use', 'Should stop for client tool use');
    const passthroughTool = (clientToolData.content || []).find(c => c.type === 'tool_use');
    assert.ok(passthroughTool, 'Should return a tool_use block');
    assert.ok(passthroughTool.name === 'bash', 'Tool name should be preserved');
    assert.ok(passthroughTool.input?.command, 'Tool input should be preserved');
    assert.ok(!(clientToolData.content || []).some(c => c.type === 'text'),
      'Proxy must not execute caller-owned tools and continue the loop');
    console.log('✅ PASS');

    // Test 5: Models endpoint
    console.log('\n📋 Test 5: Models endpoint');
    const models = await httpRequest({
      hostname: '127.0.0.1',
      port: TEST_PORT,
      path: '/v1/models',
      method: 'GET',
      headers: { 'x-ai-provider': 'nvidia' }
    });
    console.log('Status:', models.statusCode);
    const modelsData = JSON.parse(models.body);
    console.log('Models count:', modelsData.data?.length);
    assert.ok(models.statusCode === 200, 'Models should return 200');
    assert.ok(Array.isArray(modelsData.data), 'Should have data array');
    assert.ok(modelsData.data.length > 0, 'Should have models');
    console.log('✅ PASS');

    console.log('\n🎉 All integration tests passed!');
    
  } catch (err) {
    console.error('\n❌ Test failed:', err);
    throw err;
  } finally {
    await stopServers();
  }
}

runIntegrationTests().catch(() => process.exit(1));