/**
 * Unit tests for OpenAI → Anthropic SSE chunk conversion.
 * These exercise the real function exported by proxy/server.js.
 */

const { describe, it } = require('node:test');
const assert = require('node:assert');

const { convertStreamChunkToAnthropic } = require('../proxy/server');

function newState() {
  return {
    toolBlocks: new Map(),
    nextBlockIndex: 0,
    openBlocks: new Set(),
    textBlockIndex: null,
    finishSent: false
  };
}

function asArray(events) {
  return Array.isArray(events) ? events : [events];
}

describe('SSE chunk conversion', () => {
  it('emits message_start for the first chunk', () => {
    const out = convertStreamChunkToAnthropic(
      { model: 'test-model', choices: [{ delta: { role: 'assistant' } }] },
      true,
      'msg_test123'
    );

    assert.strictEqual(out.type, 'message_start');
    assert.strictEqual(out.message.id, 'msg_test123');
    assert.strictEqual(out.message.role, 'assistant');
    assert.strictEqual(out.message.model, 'test-model');
  });

  it('opens a text block once and reuses its index', () => {
    const state = newState();

    const first = asArray(convertStreamChunkToAnthropic(
      { choices: [{ delta: { content: 'Hello' } }] }, false, null, null, state
    ));
    assert.strictEqual(first.length, 2);
    assert.strictEqual(first[0].type, 'content_block_start');
    assert.strictEqual(first[0].content_block.type, 'text');
    assert.strictEqual(first[0].index, 0);
    assert.strictEqual(first[1].type, 'content_block_delta');
    assert.strictEqual(first[1].index, 0);

    const second = asArray(convertStreamChunkToAnthropic(
      { choices: [{ delta: { content: ' there!' } }] }, false, null, null, state
    ));
    assert.strictEqual(second.length, 1);
    assert.strictEqual(second[0].type, 'content_block_delta');
    assert.strictEqual(second[0].index, 0);
    assert.strictEqual(second[0].delta.text, ' there!');
  });

  it('keeps the legacy single-delta shape without stream state', () => {
    const out = convertStreamChunkToAnthropic({
      choices: [{ delta: { content: 'Hello' } }]
    });

    assert.strictEqual(out.type, 'content_block_delta');
    assert.strictEqual(out.index, 0);
    assert.strictEqual(out.delta.text, 'Hello');
  });

  it('opens one tool block and streams argument deltas into it', () => {
    const state = newState();

    const start = asArray(convertStreamChunkToAnthropic({
      choices: [{
        delta: {
          tool_calls: [{
            index: 0,
            id: 'call_123',
            type: 'function',
            function: { name: 'browser_navigate', arguments: '' }
          }]
        }
      }]
    }, false, null, new Map([['browser_navigate', 'browser.navigate']]), state));

    assert.strictEqual(start.length, 1);
    assert.strictEqual(start[0].type, 'content_block_start');
    assert.strictEqual(start[0].content_block.name, 'browser.navigate');

    const args = asArray(convertStreamChunkToAnthropic({
      choices: [{
        delta: {
          tool_calls: [{ index: 0, function: { arguments: '{"url":"https://example.com"}' } }]
        }
      }]
    }, false, null, null, state));

    assert.strictEqual(args.length, 1);
    assert.strictEqual(args[0].type, 'content_block_delta');
    assert.strictEqual(args[0].index, start[0].index);
    assert.strictEqual(args[0].delta.type, 'input_json_delta');
  });

  it('closes open blocks and emits message_delta on finish', () => {
    const state = newState();

    convertStreamChunkToAnthropic(
      { choices: [{ delta: { content: 'Hello' } }] }, false, null, null, state
    );

    const events = asArray(convertStreamChunkToAnthropic(
      { choices: [{ delta: {}, finish_reason: 'stop' }], usage: { completion_tokens: 50 } },
      false, null, null, state
    ));

    const stop = events.find(e => e.type === 'content_block_stop');
    const delta = events.find(e => e.type === 'message_delta');
    assert.ok(stop, 'Open text block should be closed');
    assert.strictEqual(stop.index, 0);
    assert.strictEqual(delta.delta.stop_reason, 'end_turn');
    assert.strictEqual(delta.usage.output_tokens, 50);
    assert.strictEqual(state.finishSent, true);
    assert.strictEqual(state.openBlocks.size, 0);
  });

  it('maps finish_reason tool_calls to tool_use', () => {
    const out = convertStreamChunkToAnthropic({
      choices: [{ delta: {}, finish_reason: 'tool_calls' }]
    });

    assert.strictEqual(out.type, 'message_delta');
    assert.strictEqual(out.delta.stop_reason, 'tool_use');
  });

  it('maps finish_reason length to max_tokens', () => {
    const out = convertStreamChunkToAnthropic({
      choices: [{ delta: {}, finish_reason: 'length' }]
    });

    assert.strictEqual(out.delta.stop_reason, 'max_tokens');
  });

  // NVIDIA Nemotron ends a stream with one chunk that carries both the last
  // text and finish_reason. Handling only the text lost the stop reason, and
  // the end-of-stream fallback then reported end_turn for every answer.
  it('keeps the stop reason when text and finish_reason share a chunk', () => {
    const state = newState();
    const out = asArray(convertStreamChunkToAnthropic(
      { choices: [{ delta: { content: 'OK' }, finish_reason: 'stop' }] },
      false, null, null, state
    ));

    assert.deepStrictEqual(out.map(e => e.type), [
      'content_block_start', 'content_block_delta', 'content_block_stop', 'message_delta'
    ]);
    assert.strictEqual(out[1].delta.text, 'OK');
    assert.strictEqual(out[3].delta.stop_reason, 'end_turn');
    assert.strictEqual(state.finishSent, true);
  });

  it('reports max_tokens when a truncated answer and finish_reason share a chunk', () => {
    const state = newState();
    const out = asArray(convertStreamChunkToAnthropic(
      { choices: [{ delta: { content: 'half' }, finish_reason: 'length' }], usage: { completion_tokens: 40 } },
      false, null, null, state
    ));
    const finish = out.find(e => e.type === 'message_delta');

    assert.strictEqual(finish.delta.stop_reason, 'max_tokens');
    assert.strictEqual(finish.usage.output_tokens, 40);
  });

  it('reports tool_use when a tool call and finish_reason share a chunk', () => {
    const state = newState();
    const out = asArray(convertStreamChunkToAnthropic(
      {
        choices: [{
          delta: { tool_calls: [{ index: 0, id: 'call_1', function: { name: 'Read', arguments: '{}' } }] },
          finish_reason: 'tool_calls'
        }]
      },
      false, null, null, state
    ));
    const finish = out.find(e => e.type === 'message_delta');

    assert.ok(out.some(e => e.type === 'content_block_start' && e.content_block.type === 'tool_use'));
    assert.strictEqual(finish.delta.stop_reason, 'tool_use');
    assert.strictEqual(state.openBlocks.size, 0);
  });

  // Reasoning models stream their chain of thought in reasoning_content.
  // It is not part of the answer, so nothing may reach the client.
  it('drops reasoning_content deltas', () => {
    const state = newState();
    const out = convertStreamChunkToAnthropic(
      { choices: [{ delta: { reasoning_content: 'thinking out loud' }, finish_reason: null }] },
      false, null, null, state
    );

    assert.strictEqual(out, null);
    assert.strictEqual(state.textBlockIndex, null);
  });

  it('returns null for empty/role-only deltas', () => {
    const state = newState();
    const out = convertStreamChunkToAnthropic(
      { choices: [{ delta: { role: 'assistant' } }] }, false, null, null, state
    );

    assert.strictEqual(out, null);
  });
});
