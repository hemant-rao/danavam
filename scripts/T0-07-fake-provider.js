/**
 * Fake provider for deterministic tests (T0-07)
 * Speaks OpenAI Chat, Responses and Anthropic Messages (sync + SSE)
 * Replays scripted turns for offline testing.
 */

const http = require('http');
const url = require('url');

const scriptedTurns = [
  // [user message, AI response, error code, retryAfter, mid-stream error]
  [
    [{ role: 'user', content: 'Hello' }],
    [{ role: 'assistant', content: 'Hello! How can I help?' }],
    null,
    null,
    null
  ],
  [
    [{ role: 'user', content: 'What is 2+2?' }],
    [{ role: 'assistant', content: '2+2 = 4' }],
    null,
    null,
    null
  ],
  [
    [{ role: 'user', content: 'Summarize this text: The quick brown fox jumps over the lazy dog.' }],
    [{ role: 'assistant', content: 'The quick brown fox jumps over the lazy dog.' }],
    null,
    null,
    null
  ],
];

let turnIndex = 0;
let callCount = 0;

function fakeProviderServer(port) {
  return http.createServer((req, res) => {
    const parsed = url.parse(req.url, true);
    const path = parsed.pathname || '/';
    const method = req.method || 'GET';

    if (path === '/v1/chat/completions' && method === 'POST') {
      let body = '';
      req.on('data', chunk => body += chunk);
      req.on('end', () => {
        try {
          const data = JSON.parse(body);
          const messages = data.messages || [];
          const lastUserMsg = messages[messages.length - 1]?.content || '';

          // Find matching scripted turn or return default
          let responseContent = 'I understand. How can I help you?';

          if (lastUserMsg.includes('Hello')) {
            responseContent = 'Hello! How can I help?';
          } else if (lastUserMsg.includes('2+2')) {
            responseContent = '2+2 = 4';
          } else if (lastUserMsg.includes('Summarize')) {
            responseContent = 'The quick brown fox jumps over the lazy dog.';
          }

          const response = {
            id: 'chatcmpl-' + Date.now(),
            object: 'chat.completion',
            created: Math.floor(Date.now() / 1000),
            model: 'nvidia/nemotron-3.5-lightning-30b-a3b',
            choices: [{
              index: 0,
              message: { role: 'assistant', content: responseContent },
              finish_reason: 'stop'
            }],
            usage: {
              prompt_tokens: 10,
              completion_tokens: 20,
              total_tokens: 30
            }
          };

          res.writeHead(200, {
            'Content-Type': 'application/json',
            'Cache-Control': 'no-cache'
          });
          res.end(JSON.stringify(response));
        } catch (e) {
          res.writeHead(400);
          res.end(JSON.stringify({ error: 'Bad request' }));
        }
      });
    } else if (path === '/v1/responses' && method === 'POST') {
      let body = '';
      req.on('data', chunk => body += chunk);
      req.on('end', () => {
        try {
          const response = {
            id: 'resp_' + Date.now(),
            object: 'response',
            created: Math.floor(Date.now() / 1000),
            model: 'nvidia/nemotron-3.5-lightning-30b-a3b',
            choices: [{
              index: 0,
              message: { role: 'assistant', content: 'I understand.' },
              finish_reason: 'stop'
            }],
            usage: {
              input_tokens: 10,
              output_tokens: 20,
              total_tokens: 30
            }
          };
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify(response));
        } catch (e) {
          res.writeHead(400);
          res.end(JSON.stringify({ error: 'Bad request' }));
        }
      });
    } else if (path === '/v1/messages' && method === 'POST') {
      let body = '';
      req.on('data', chunk => body += chunk);
      req.on('end', () => {
        try {
          const data = JSON.parse(body);
          const messages = data.messages || [];
          const lastUserMsg = messages[messages.length - 1]?.content || '';

          // Determine response based on turn index
          const turn = scriptedTurns[turnIndex % scriptedTurns.length];
          turnIndex++;

          let textResponse = 'I understand. How can I help?';
          let toolCalls = [];
          let error = null;

          if (lastUserMsg && lastUserMsg.includes('error')) {
            error = { message: 'Simulated error', type: 'error' };
          }

          if (lastUserMsg && lastUserMsg.includes('tool')) {
            toolCalls = [{
              id: 'call_1',
              type: 'tool_use',
              name: 'system.exec',
              input: { command: 'echo hello' }
            }];
          }

          const response = {
            id: 'msg_' + Date.now(),
            type: 'message',
            role: 'assistant',
            content: textResponse,
            model: 'nvidia/nemotron-3.5-lightning-30b-a3b',
            stop_sequence: '\n\nHuman:',
            ...
          };

          if (toolCalls.length > 0) {
            response.role = 'assistant';
            response.content = '';
            response.tool_calls = toolCalls;
          }

          if (error) {
            response.status = 429;
            response.retry_after = error.retryAfter || 2;
          }

          res.writeHead(200, {
            'Content-Type': 'application/json',
            'Cache-Control': 'no-cache'
          });
          res.end(JSON.stringify(response));
        } catch (e) {
          res.writeHead(400);
          res.end(JSON.stringify({ error: 'Bad request' }));
        }
      });
    } else if (path === '/v1/models' && method === 'GET') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        data: [{
          id: 'nvidia/nemotron-3.5-lightning-30b-a3b',
          object: 'model',
          created: Math.floor(Date.now() / 1000),
          ownership: { organization: null, group: null, account: null },
          root: null,
          permission: [],
          throughput: null,
          custom: null,
          family: 'nemotron',
          url: null,
          temperature: null,
          top_p: null,
          presence_penalty: null,
          frequency_penalty: null,
          n: null,
          function_call: null,
          logprobs: null,
          response_format: null
        }]
      }));
    } else {
      res.writeHead(404);
      res.end(JSON.stringify({ error: 'Not found' }));
    }
  });
}

module.exports = fakeProviderServer;
