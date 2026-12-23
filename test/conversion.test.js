/**
 * Unit tests for Anthropic ↔ OpenAI message/response conversion.
 * These exercise the real functions exported by proxy/server.js.
 */

const { describe, it } = require('node:test');
const assert = require('node:assert');

const {
  convertMessages,
  stringifyToolResult,
  convertResponseToAnthropic
} = require('../proxy/server');

describe('Anthropic → OpenAI message conversion', () => {
  it('converts simple string content', () => {
    const out = convertMessages('System prompt', [
      { role: 'user', content: 'Hello' },
      { role: 'assistant', content: 'Hi there!' }
    ]);

    assert.deepStrictEqual(out, [
      { role: 'system', content: 'System prompt' },
      { role: 'user', content: 'Hello' },
      { role: 'assistant', content: 'Hi there!' }
    ]);
  });

  it('converts multi-part content with tool_use', () => {
    const out = convertMessages(null, [{
      role: 'assistant',
      content: [
        { type: 'text', text: "I'll run that command" },
        { type: 'tool_use', id: 'call_123', name: 'bash', input: { command: 'ls' } }
      ]
    }]);

    assert.strictEqual(out.length, 1);
    assert.strictEqual(out[0].role, 'assistant');
    assert.strictEqual(out[0].content, "I'll run that command");
    assert.deepStrictEqual(out[0].tool_calls[0], {
      id: 'call_123',
      type: 'function',
      function: { name: 'bash', arguments: '{"command":"ls"}' }
    });
  });

  it('converts tool results into tool messages', () => {
    const out = convertMessages(null, [{
      role: 'user',
      content: [{
        type: 'tool_result',
        tool_use_id: 'call_123',
        content: 'file1.txt\nfile2.txt'
      }]
    }]);

    assert.deepStrictEqual(out, [{
      role: 'tool',
      tool_call_id: 'call_123',
      content: 'file1.txt\nfile2.txt'
    }]);
  });

  it('keeps text that accompanies a tool result after the tool message', () => {
    const out = convertMessages(null, [{
      role: 'user',
      content: [
        { type: 'tool_result', tool_use_id: 'call_123', content: 'output' },
        { type: 'text', text: 'continue' }
      ]
    }]);

    assert.strictEqual(out.length, 2);
    assert.strictEqual(out[0].role, 'tool');
    assert.strictEqual(out[1].role, 'user');
    assert.strictEqual(out[1].content, 'continue');
  });

  it('sanitizes replayed tool names consistently', () => {
    const out = convertMessages(null, [{
      role: 'assistant',
      content: [{ type: 'tool_use', id: 'call_1', name: 'client.tool', input: {} }]
    }]);

    assert.strictEqual(out[0].tool_calls[0].function.name, 'client_tool');
  });

  it('joins system arrays', () => {
    const out = convertMessages([{ text: 'System 1' }, { text: 'System 2' }], [
      { role: 'user', content: 'Hello' }
    ]);

    assert.deepStrictEqual(out[0], { role: 'system', content: 'System 1\nSystem 2' });
  });

  it('skips messages without a role', () => {
    const out = convertMessages(null, [
      { content: 'no role' },
      { role: 'user', content: 'Hello' }
    ]);

    assert.strictEqual(out.length, 1);
    assert.strictEqual(out[0].content, 'Hello');
  });

  it('normalizes null content to an empty string', () => {
    const out = convertMessages(null, [{ role: 'assistant', content: null }]);
    assert.deepStrictEqual(out, [{ role: 'assistant', content: '' }]);
  });

  it('preserves user images as OpenAI image parts', () => {
    const out = convertMessages(null, [{
      role: 'user',
      content: [
        { type: 'text', text: 'look at this' },
        { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: 'abc123' } }
      ]
    }]);

    assert.strictEqual(out.length, 1);
    assert.strictEqual(out[0].role, 'user');
    assert.deepStrictEqual(out[0].content, [
      { type: 'text', text: 'look at this' },
      { type: 'image_url', image_url: { url: 'data:image/jpeg;base64,abc123' } }
    ]);
  });

  it('preserves URL-based images', () => {
    const out = convertMessages(null, [{
      role: 'user',
      content: [{ type: 'image', source: { type: 'url', url: 'https://example.com/a.png' } }]
    }]);

    assert.deepStrictEqual(out[0].content, [
      { type: 'image_url', image_url: { url: 'https://example.com/a.png' } }
    ]);
  });
});

describe('Tool-result content normalization', () => {
  it('flattens text and summarizes images without base64', () => {
    const content = [
      { type: 'text', text: 'result text' },
      {
        type: 'image',
        source: { type: 'base64', media_type: 'image/png', data: 'A'.repeat(5000) }
      }
    ];

    const out = stringifyToolResult(content);
    assert.strictEqual(out, 'result text\n[image: image/png]');
    assert.ok(!out.includes('AAAA'));
  });

  it('passes strings through unchanged', () => {
    assert.strictEqual(stringifyToolResult('plain output'), 'plain output');
  });

  it('returns an empty string for missing content', () => {
    assert.strictEqual(stringifyToolResult(null), '');
    assert.strictEqual(stringifyToolResult(undefined), '');
  });
});

describe('OpenAI → Anthropic response conversion', () => {
  it('converts a simple text response', () => {
    const out = convertResponseToAnthropic({
      id: 'chatcmpl_123',
      model: 'test-model',
      choices: [{
        message: { role: 'assistant', content: 'Hello!' },
        finish_reason: 'stop'
      }],
      usage: { prompt_tokens: 10, completion_tokens: 20 }
    });

    assert.strictEqual(out.type, 'message');
    assert.strictEqual(out.role, 'assistant');
    assert.strictEqual(out.stop_reason, 'end_turn');
    assert.deepStrictEqual(out.content, [{ type: 'text', text: 'Hello!' }]);
    assert.deepStrictEqual(out.usage, { input_tokens: 10, output_tokens: 20 });
  });

  it('converts tool calls into tool_use blocks', () => {
    const out = convertResponseToAnthropic({
      id: 'chatcmpl_456',
      model: 'test-model',
      choices: [{
        message: {
          role: 'assistant',
          content: null,
          tool_calls: [{
            id: 'call_789',
            type: 'function',
            function: { name: 'bash', arguments: '{"command":"ls"}' }
          }]
        },
        finish_reason: 'tool_calls'
      }]
    });

    assert.strictEqual(out.stop_reason, 'tool_use');
    assert.deepStrictEqual(out.content[0], {
      type: 'tool_use',
      id: 'call_789',
      name: 'bash',
      input: { command: 'ls' }
    });
  });

  // Nemotron, Qwen 4 and GLM answer with reasoning_content plus content. If
  // the output budget runs out while the model is still thinking, content is
  // null and the client used to render an empty, silent message.
  it('explains an answer that was all reasoning and no content', () => {
    const out = convertResponseToAnthropic({
      choices: [{
        message: { role: 'assistant', content: null, reasoning_content: 'Step 1. Step 2.' },
        finish_reason: 'length'
      }]
    });

    assert.strictEqual(out.stop_reason, 'max_tokens');
    assert.strictEqual(out.content.length, 1);
    assert.match(out.content[0].text, /reasoning/i);
    assert.match(out.content[0].text, /max_tokens/);
  });

  it('keeps reasoning_content out of an answer that has content', () => {
    const out = convertResponseToAnthropic({
      choices: [{
        message: { role: 'assistant', content: 'The answer is 4.', reasoning_content: 'two plus two' },
        finish_reason: 'stop'
      }]
    });

    assert.deepStrictEqual(out.content, [{ type: 'text', text: 'The answer is 4.' }]);
  });

  it('does not add the reasoning notice to a tool call', () => {
    const out = convertResponseToAnthropic({
      choices: [{
        message: {
          role: 'assistant',
          content: null,
          reasoning_content: 'I should read the file',
          tool_calls: [{ id: 'c1', type: 'function', function: { name: 'read', arguments: '{}' } }]
        },
        finish_reason: 'tool_calls'
      }]
    });

    assert.strictEqual(out.content.length, 1);
    assert.strictEqual(out.content[0].type, 'tool_use');
  });

  it('maps sanitized provider names back to internal names', () => {
    const map = new Map([['browser_navigate', 'browser.navigate']]);
    const out = convertResponseToAnthropic({
      choices: [{
        message: {
          role: 'assistant',
          tool_calls: [{
            id: 'call_1',
            type: 'function',
            function: { name: 'browser_navigate', arguments: '{"url":"https://example.com"}' }
          }]
        },
        finish_reason: 'tool_calls'
      }]
    }, map);

    assert.strictEqual(out.content[0].name, 'browser.navigate');
  });

  it('keeps text alongside tool calls', () => {
    const out = convertResponseToAnthropic({
      choices: [{
        message: {
          role: 'assistant',
          content: 'Let me check that',
          tool_calls: [{
            id: 'call_abc',
            type: 'function',
            function: { name: 'read', arguments: '{"path":"file.txt"}' }
          }]
        },
        finish_reason: 'tool_calls'
      }]
    });

    assert.strictEqual(out.content.length, 2);
    assert.strictEqual(out.content[0].type, 'text');
    assert.strictEqual(out.content[1].type, 'tool_use');
  });

  it('maps finish_reason length to max_tokens', () => {
    const out = convertResponseToAnthropic({
      choices: [{
        message: { role: 'assistant', content: 'partial' },
        finish_reason: 'length'
      }]
    });

    assert.strictEqual(out.stop_reason, 'max_tokens');
  });

  it('keeps max_tokens and drops a half-written tool call when the reply is cut off', () => {
    const out = convertResponseToAnthropic({
      choices: [{
        message: {
          role: 'assistant',
          tool_calls: [
            { id: 'call_ok', type: 'function', function: { name: 'get_weather', arguments: '{"city":"Paris"}' } },
            { id: 'call_cut', type: 'function', function: { name: 'get_weather', arguments: '{"city":"Lon' } }
          ]
        },
        finish_reason: 'length'
      }]
    });

    assert.strictEqual(out.stop_reason, 'max_tokens');
    assert.deepStrictEqual(out.content.map(b => b.id), ['call_ok']);
  });

  it('tolerates malformed tool arguments', () => {
    const out = convertResponseToAnthropic({
      choices: [{
        message: {
          role: 'assistant',
          tool_calls: [{
            id: 'call_bad',
            type: 'function',
            function: { name: 'bash', arguments: 'not-json' }
          }]
        },
        finish_reason: 'tool_calls'
      }]
    });

    assert.deepStrictEqual(out.content[0].input, {});
  });
});

describe('Browser hint for clients that bring their own tools', () => {
  const { clientBrowserHint, withClientBrowserHint } = require('../proxy/server');

  it('steers "open this website" to real-browser tools instead of WebFetch', () => {
    const hint = clientBrowserHint([{ name: 'WebFetch' }, { name: 'mcp__browse__execute' }, { name: 'mcp__browse__tabs' }]);
    assert.match(hint, /mcp__browse__\*/);
    assert.match(hint, /not WebFetch/);
    assert.match(hint, /close the tab/);
  });

  it('adds nothing when no browser tools are offered', () => {
    assert.strictEqual(clientBrowserHint([{ name: 'Bash' }, { name: 'WebFetch' }]), '');
    const system = [{ type: 'text', text: 'You are Claude Code' }];
    assert.strictEqual(withClientBrowserHint(system, [{ name: 'Bash' }]), system);
  });

  it('keeps the client system blocks and appends the hint', () => {
    const out = withClientBrowserHint([{ type: 'text', text: 'sys' }], [{ type: 'function', function: { name: 'mcp__claude-in-chrome__navigate' } }]);
    assert.strictEqual(out.length, 2);
    assert.strictEqual(out[0].text, 'sys');
    assert.match(out[1].text, /mcp__claude-in-chrome__\*/);
    assert.match(withClientBrowserHint('sys', [{ name: 'mcp__browse__tabs' }]), /^sys\n\nBrowser:/);
  });
});
