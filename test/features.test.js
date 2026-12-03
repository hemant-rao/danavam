/**
 * Tests for the free-model limits, the waterfall and the chat hint bar.
 * Run with: node --test test/features.test.js
 */

const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const freeModels = require('../lib/free-models');
const hints = require('../lib/hints');

describe('free models and the waterfall', () => {
  let home;

  beforeEach(() => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), 'danavam-free-models-'));
  });

  afterEach(() => {
    try { fs.rmSync(home, { recursive: true, force: true }); } catch { /* best effort */ }
  });

  const env = () => ({ DANAVAM_HOME: home });

  it('lists free models with their context window and daily limits', () => {
    const data = freeModels.report(env());
    assert.ok(data.models.length >= 15, 'should list every known free model');
    const nvidia = data.models.find(m => m.model === 'nvidia/nemotron-3.5-lightning-30b-a3b');
    assert.ok(nvidia);
    assert.strictEqual(nvidia.contextWindow, 262144);
    assert.strictEqual(nvidia.requestsPerDay, 1000);
    assert.ok(data.waterfall.length >= 3);
    assert.strictEqual(data.waterfall[0].provider, 'nvidia');
  });

  it('warns at 50% and again at each higher 10% band, once per band', () => {
    const e = env();
    freeModels.recordUsage({ provider: 'groq', model: 'openai/gpt-oss-120b', requests: 500 }, e);
    const first = freeModels.takeWarnings(e);
    assert.ok(first.some(w => w.provider === 'groq' && w.band === 50), 'expected a 50% warning');
    assert.strictEqual(freeModels.takeWarnings(e).length, 0, 'the same warning must not repeat');

    freeModels.recordUsage({ provider: 'groq', requests: 300 }, e);
    const second = freeModels.takeWarnings(e);
    assert.ok(second.some(w => w.provider === 'groq' && w.band === 80), 'expected an 80% warning');
  });

  it('uses limits.json overrides and resets usage on a new day', () => {
    const e = env();
    fs.writeFileSync(path.join(home, 'limits.json'), JSON.stringify({
      groq: { requestsPerDay: 10, tokensPerDay: null }
    }));
    freeModels.recordUsage({ provider: 'groq', requests: 5 }, e);
    const row = freeModels.report(e).providers.find(p => p.provider === 'groq');
    assert.strictEqual(row.requestsPerDay, 10);
    assert.strictEqual(row.percent, 50);
    assert.strictEqual(row.remainingRequests, 5);

    const usagePath = path.join(home, 'usage.json');
    const usage = JSON.parse(fs.readFileSync(usagePath, 'utf8'));
    usage.day = '2000-01-01';
    fs.writeFileSync(usagePath, JSON.stringify(usage));
    assert.strictEqual(freeModels.readUsage(e).providers.groq, undefined);
  });

  it('puts the current model first and skips providers without a key', () => {
    const steps = freeModels.waterfallFor('nvidia', 'nvidia/test-model', {
      env: env(),
      configured: id => id !== 'groq'
    });
    assert.deepStrictEqual(steps[0], { provider: 'nvidia', model: 'nvidia/test-model' });
    assert.ok(!steps.some(s => s.provider === 'groq'));
    assert.ok(steps.some(s => s.provider === 'openrouter'));
  });

  it('reports no warning for a local provider with no daily limit', () => {
    const e = env();
    freeModels.recordUsage({ provider: 'ollama', model: 'qwen2.5-coder', requests: 1000 }, e);
    assert.ok(!freeModels.takeWarnings(e).some(w => w.provider === 'ollama'));
  });

  it('keeps the remaining quota visible after 50% is used', () => {
    const e = env();
    freeModels.recordUsage({ provider: 'groq', requests: 600 }, e);
    const reminders = freeModels.usageReminders(e);
    assert.ok(reminders.some(line => /Groq: 60% used/.test(line)));
    assert.ok(reminders.some(line => /400 requests left/.test(line)));
    assert.strictEqual(freeModels.usageReminders(e).length, reminders.length, 'the reminder can repeat on every answer');
  });
});

describe('chat hints', () => {
  it('explains a command while it is typed', () => {
    const hint = hints.hintForInput('/model');
    assert.strictEqual(hint.kind, 'command');
    assert.match(hint.text, /model/i);
    assert.match(hints.hintForInput('/').text, /Type a command/);
    assert.match(hints.hintForInput('fix the tests').text, /Press Enter/);
  });

  it('has a short meaning for every chat command', () => {
    const wanted = ['/help', '/model', '/provider', '/effort', '/usage', '/free', '/close', '/clear', '/exit'];
    const text = hints.formatHintList();
    for (const command of wanted) {
      const entry = hints.CHAT_COMMANDS.find(item => item.command === command);
      assert.ok(entry, command + ' is missing');
      assert.ok(entry.meaning.length > 10, command + ' has no useful meaning');
      assert.ok(text.includes(command), command + ' is missing from `danavam tips`');
    }
  });

  it('fades a tip in and out over several frames', () => {
    const bar = hints.createHintBar({ enabled: true, color: false });
    assert.match(bar.render(), /^  Tip: /);
    let repainted = false;
    for (let i = 0; i < 80; i++) repainted = bar.tick() || repainted;
    assert.strictEqual(repainted, true, 'the bar should repaint while it animates');
  });

  it('switches to the command hint as soon as the command is typed', () => {
    const bar = hints.createHintBar({ enabled: true, color: false });
    assert.strictEqual(bar.setInput('/provider groq'), true);
    assert.match(bar.text, /provider/i);
    assert.strictEqual(bar.setInput('/provider groq'), false, 'the same hint should not repaint');
  });

  it('does not animate when the terminal is not interactive', () => {
    const bar = hints.createHintBar({ enabled: false });
    assert.strictEqual(bar.tick(), false);
    assert.match(bar.render(), /^  Tip: /);
  });

  it('tells the user how to pause a running task', () => {
    assert.ok(hints.GENERAL_TIPS.some(tip => /Ctrl\+P/.test(tip)));
    assert.match(hints.formatHintList(), /Ctrl\+P/);
  });
});
