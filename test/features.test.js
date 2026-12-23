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

  it('says the daily number is Danavam\'s estimate, not a provider message', () => {
    const e = env();
    freeModels.recordUsage({ provider: 'nvidia', model: 'nvidia/test', requests: 600 }, e);
    const warning = freeModels.takeWarnings(e).find(w => w.provider === 'nvidia');
    assert.ok(warning);
    assert.match(warning.message, /local daily estimate/i);
    assert.match(warning.message, /Not a provider message/i);
    assert.strictEqual(warning.estimated, true);
  });

  it('turns the warning off with "warn": false and keeps the limits', () => {
    const e = env();
    fs.writeFileSync(path.join(home, 'limits.json'), JSON.stringify({
      nvidia: { warn: false }
    }));
    freeModels.recordUsage({ provider: 'nvidia', requests: 900 }, e);
    assert.strictEqual(freeModels.takeWarnings(e).length, 0);
    const row = freeModels.report(e).providers.find(p => p.provider === 'nvidia');
    assert.strictEqual(row.warn, false);
    assert.strictEqual(row.requestsPerDay, 1000, 'the limit itself must stay');
    assert.strictEqual(row.source, 'limits.json (provider)');
  });

  it('moves an exhausted provider to the end of the waterfall', () => {
    const e = env();
    freeModels.recordUsage({ provider: 'nvidia', requests: 1000 }, e);
    const steps = freeModels.waterfallFor('groq', 'openai/gpt-oss-120b', {
      env: e,
      configured: () => true
    });
    assert.strictEqual(steps[0].provider, 'groq');
    assert.strictEqual(steps[1].provider, 'openrouter', 'a healthy provider comes before an exhausted one');
    assert.strictEqual(steps[steps.length - 1].provider, 'nvidia', 'it stays as a last resort');

    const chosen = freeModels.waterfallFor('nvidia', 'nvidia/test-model', { env: e, configured: () => true });
    assert.deepStrictEqual(chosen[0], { provider: 'nvidia', model: 'nvidia/test-model' }, 'the chosen model is still tried first');

    const oldOrder = freeModels.waterfallFor('groq', 'g', { env: e, configured: () => true, skipExhausted: false });
    assert.strictEqual(oldOrder[1].provider, 'nvidia', 'skipExhausted:false keeps the old order');
  });

  it('reports where every limit came from', () => {
    const e = env();
    const data = freeModels.report(e);
    assert.strictEqual(data.estimated, true);
    assert.match(data.note, /estimates/i);
    assert.ok(data.providers.every(row => row.source && typeof row.estimated === 'boolean'));
  });

  it('reports no warning for a local provider with no daily limit', () => {
    const e = env();
    freeModels.recordUsage({ provider: 'ollama', model: 'qwen2.5-coder', requests: 1000 }, e);
    assert.ok(!freeModels.takeWarnings(e).some(w => w.provider === 'ollama'));
  });

  // A model can be free on the provider's portal and still refuse a given
  // key, or answer two minutes late. Danavam keeps such a model listed and
  // warns instead, so a working account is never denied it.
  it('keeps a known-awkward model listed and explains the catch', () => {
    const ultra = 'nvidia/nemotron-3-ultra-550b-a55b';
    assert.ok(
      freeModels.FREE_MODELS.some(m => m.provider === 'nvidia' && m.model === ultra),
      'a free portal model must stay in the list even when one key cannot use it'
    );
    const note = freeModels.modelNote('nvidia', ultra);
    assert.strictEqual(note.kind, 'account');
    // Checked live on 2026-12-22: the id and URL match NVIDIA's own API
    // reference and the model is in GET /v1/models for the same key, so the
    // note must blame the account entitlement, not the model or the id.
    assert.match(note.fix, /Public API Endpoints/,
      'the fix names the entitlement only NVIDIA can grant');
    assert.ok(!/Get API Key/.test(note.fix),
      'a key from the model\'s own page is not the fix: that was never the cause');
  });

  // The 404 is decided per account and hits a different subset of models for
  // each one (one forum user: 54 of 84), so the explanation cannot live only
  // in a per-model table.
  it('explains an account 404 for a model it has no note about', () => {
    const detail = "Function '8c5526a6-7ce6-4d65-b5d6-62c72144cf15': Not found for account 'abc'";
    const hint = freeModels.accountErrorHint('nvidia', detail);
    assert.ok(hint && hint.includes('Public API Endpoints'));
    assert.strictEqual(freeModels.accountErrorHint('nvidia', 'rate limited'), null,
      'only the provider\'s account wording triggers the account explanation');
    assert.strictEqual(freeModels.accountErrorHint('groq', detail), null,
      'this is NVIDIA\'s entitlement, not every provider\'s');
    assert.strictEqual(freeModels.accountErrorHint('nvidia', null), null);
  });

  it('marks a retired model as retired and drops it from the list', () => {
    const retired = 'mistralai/mistral-large-4-1t-a52b';
    assert.ok(!freeModels.FREE_MODELS.some(m => m.model === retired), 'an end-of-life model must not be offered');
    assert.strictEqual(freeModels.modelNote('nvidia', retired).kind, 'retired');
  });

  it('has no note for a model that works', () => {
    assert.strictEqual(freeModels.modelNote('nvidia', 'nvidia/nemotron-3.5-lightning-30b-a3b'), null);
  });

  it('does not apply a provider-specific note to another provider', () => {
    assert.strictEqual(freeModels.modelNote('groq', 'moonshotai/kimi-k3.1-pro'), null);
    assert.ok(freeModels.modelNote('nvidia', 'moonshotai/kimi-k3.1-pro'));
  });

  it('puts a model Danavam has verified at the head of the NVIDIA list', () => {
    const nvidia = freeModels.FREE_MODELS.filter(m => m.provider === 'nvidia');
    assert.ok(nvidia.length >= 4);
    assert.ok(nvidia[0].verified, 'the first NVIDIA model must be one that was checked live');
    assert.strictEqual(freeModels.modelNote('nvidia', nvidia[0].model), null, 'the first model must have no known catch');
  });

  // FREE_MODELS is what the user is shown; lib/llm.js MODEL_TABLE is what the
  // proxy plans the context with. When they disagree, a 1M-context model is
  // compacted to 32K on every request and nobody sees why.
  it('agrees with the capability table about every NVIDIA context window', () => {
    const { CapabilityStore } = require('../lib/llm');
    const caps = new CapabilityStore({ env: env() });
    for (const entry of freeModels.FREE_MODELS.filter(m => m.provider === 'nvidia')) {
      assert.strictEqual(
        caps.get(entry.provider, entry.model).contextWindow,
        entry.contextWindow,
        `${entry.model}: FREE_MODELS and MODEL_TABLE disagree about the context window`
      );
    }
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
