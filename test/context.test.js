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
    assert.ok(result.status.totalTokens <= 750, 'compaction should leave real headroom, not sit at the trigger');
  });

  it('preserves the system prompt and the latest user turn', () => {
    const ex = makeExecutor();
    ex.loadContext(conversation());
    const out = ex.getContextMessages();

    assert.ok(out.some(m => m.content === 'SYSTEM PROMPT KEEP ME'), 'system prompt must survive');
    const lastUser = [...out].reverse().find(m => m.role === 'user');
    assert.ok(lastUser, 'should keep at least one user turn');
    assert.match(lastUser.content, /task 11/);
    // Compaction notices are internal - they should NOT be sent to the provider
    assert.ok(!out.some(m => m.content?.includes('[CONTEXT COMPACTED]')), 'compaction notice should be stripped');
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

  it('uses the context window of the model that answers this request', () => {
    const ex = makeExecutor({ maxTokens: 100000 });
    const result = ex.loadContext(conversation(12), {
      maxTokens: 3000,
      extraTokens: 200,
      model: 'qwen/qwen3-32b',
      provider: 'groq'
    });

    assert.strictEqual(result.status.maxTokens, 3000);
    assert.strictEqual(result.status.model, 'qwen/qwen3-32b');
    assert.strictEqual(result.status.provider, 'groq');
    assert.strictEqual(result.status.extraTokens, 200);
    assert.ok(result.status.totalTokens >= 200, 'tool schema tokens should be counted');
    assert.ok(result.status.totalTokens <= 3000);
  });

  it('counts tool schemas against the window and compacts early', () => {
    const ex = makeExecutor({ maxTokens: 3000 });
    const result = ex.loadContext(conversation(12), { extraTokens: 2500 });
    assert.strictEqual(result.compacted, true);
  });

  it('forceCompact creates real room after a provider says the prompt is too long', () => {
    const ex = makeExecutor({ maxTokens: 20000 });
    ex.loadContext(conversation(80));
    const before = ex.getContextStatus().totalTokens;
    const result = ex.forceCompact({ targetRatio: 0.2 });
    const after = ex.getContextStatus().totalTokens;

    assert.strictEqual(result.compacted, true);
    assert.ok(after < before, 'forced compaction should reduce the conversation');
  });

  it('counts non-ASCII text as about one token per character', () => {
    const ex = makeExecutor();
    assert.strictEqual(ex._estimateTokens('abcd'), 1);
    const hindi = 'नमस्ते दुनिया';
    assert.strictEqual(ex._estimateTokens(hindi), hindi.length);
  });

  it('keeps the start and end of a long tool result when it shortens', () => {
    const ex = makeExecutor();
    const text = 'START\n' + 'x'.repeat(20000) + '\nTHE-END';
    const out = ex._shrinkToBudget([
      { role: 'system', content: 'sys' },
      { role: 'user', content: 'read it' },
      { role: 'tool', tool_call_id: 'c1', content: text }
    ], 2000, ex.userConfig.contextWindow);
    const tool = out.find(m => m.role === 'tool');
    assert.ok(tool.content.length < text.length, 'the result should be shortened');
    assert.match(tool.content, /^START/);
    assert.match(tool.content, /THE-END$/);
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
