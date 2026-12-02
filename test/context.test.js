/**
 * Tests for the context-window manager (auto-compaction)
 * Run with: node --test test/context.test.js
 */

const { describe, it } = require('node:test');
const assert = require('node:assert');

const SmartExecutor = require('../proxy/smart-executor');

function makeExecutor(overrides = {}) {
  return new SmartExecutor({
    contextWindow: {
      maxTokens: 1000,
      warningThreshold: 0.7,
      compactThreshold: 0.85,
      preserveRecentTurns: 2,
      compactStrategy: 'smart',
      ...overrides
    }
  });
}

function conversation(pairs = 12, chars = 200) {
  const filler = 'x'.repeat(chars);
  const messages = [{ role: 'system', content: 'SYSTEM PROMPT KEEP ME' }];
  for (let i = 0; i < pairs; i++) {
    messages.push({ role: 'user', content: `task ${i} ${filler}` });
    messages.push({ role: 'assistant', content: `answer ${i} ${filler}` });
  }
  return messages;
}

describe('Context Window Manager', () => {
  it('compacts when the threshold is reached', () => {
    const ex = makeExecutor();
    const result = ex.loadContext(conversation());

    assert.strictEqual(result.compacted, true);
    assert.strictEqual(result.status.compactCount, 1);
    assert.ok(result.status.totalTokens < 1000, 'should be under the limit after compaction');
  });

  it('preserves the system prompt and the latest user turn', () => {
    const ex = makeExecutor();
    ex.loadContext(conversation());
    const out = ex.getContextMessages();

    assert.ok(out.some(m => m.content === 'SYSTEM PROMPT KEEP ME'), 'system prompt must survive');
    const lastUser = [...out].reverse().find(m => m.role === 'user');
    assert.ok(lastUser, 'should keep at least one user turn');
    assert.match(lastUser.content, /task 11/);
    assert.ok(out[0].content.includes('[CONTEXT COMPACTED]'), 'notice should be first');
  });

  it('never separates a tool call from its tool result', () => {
    const ex = makeExecutor();
    const messages = conversation(12);
    messages.push({
      role: 'assistant',
      content: null,
      tool_calls: [{
        id: 'call_1',
        type: 'function',
        function: { name: 'bash', arguments: JSON.stringify({ command: 'dir' }) }
      }]
    });
    messages.push({ role: 'tool', tool_call_id: 'call_1', content: 'files listed' });
    messages.push({ role: 'user', content: 'final question' });

    ex.loadContext(messages);
    const out = ex.getContextMessages();

    const callIndex = out.findIndex(m => m.tool_calls);
    assert.ok(callIndex >= 0, 'recent tool call should be kept');
    assert.strictEqual(out[callIndex + 1].role, 'tool');
    assert.strictEqual(out[callIndex + 1].tool_call_id, 'call_1');
    assert.strictEqual(out[out.length - 1].content, 'final question');
  });

  it('warns without compacting below the threshold', () => {
    const ex = makeExecutor({ maxTokens: 1100 });
    const result = ex.loadContext(conversation(8));

    assert.strictEqual(result.compacted, false);
    assert.strictEqual(result.warning, true);
    assert.strictEqual(result.status.compactCount, 0);
  });

  it('does nothing when context management is disabled', () => {
    const ex = makeExecutor({ enabled: false });
    const messages = conversation(20);
    const result = ex.loadContext(messages);

    assert.strictEqual(result.compacted, false);
    assert.strictEqual(ex.getContextMessages().length, messages.length);
  });

  it('strips internal metadata before sending messages to a provider', () => {
    const ex = makeExecutor({ maxTokens: 100000 });
    ex.addToContext({ role: 'user', content: 'hello' }, { meta: { internal: true } });
    const [message] = ex.getContextMessages();

    assert.deepStrictEqual(message, { role: 'user', content: 'hello' });
  });
});
