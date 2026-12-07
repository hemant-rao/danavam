/**
 * Tests for the provider circuit breaker.
 * Run with: node --test test/provider-health.test.js
 */

const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const health = require('../lib/provider-health');

describe('provider health breaker', () => {
  let home;
  let env;

  beforeEach(() => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), 'danavam-health-'));
    env = { DANAVAM_HOME: home };
  });

  afterEach(() => {
    try { fs.rmSync(home, { recursive: true, force: true }); } catch { /* best effort */ }
  });

  it('opens after a model is not usable and remembers why', () => {
    assert.strictEqual(health.isDown('groq', 'openai/gpt-oss-120b', env), false);
    health.noteFailure('groq', 'openai/gpt-oss-120b', 404, 'model not found', env);
    assert.strictEqual(health.isDown('groq', 'openai/gpt-oss-120b', env), true);
    assert.strictEqual(health.isDown('groq', 'openai/gpt-oss-20b', env), false, 'other models stay up');

    const reason = health.reasonFor('groq', 'openai/gpt-oss-120b', env);
    assert.strictEqual(reason.status, 404);
    assert.strictEqual(reason.strikes, 1);
    assert.match(reason.message, /model not found/);
  });

  it('uses a short cooldown for 429 and a long one for a retired model', () => {
    assert.ok(health.cooldownFor(429) <= 5 * 60 * 1000);
    assert.ok(health.cooldownFor(404) >= 60 * 60 * 1000);
    assert.ok(health.cooldownFor(402) >= 60 * 60 * 1000);
  });

  it('clears the breaker on the next success', () => {
    health.noteFailure('nvidia', 'm', 500, '', env);
    assert.strictEqual(health.isDown('nvidia', 'm', env), true);
    assert.strictEqual(health.noteSuccess('nvidia', 'm', env), true);
    assert.strictEqual(health.isDown('nvidia', 'm', env), false);
    assert.strictEqual(health.noteSuccess('nvidia', 'm', env), false, 'nothing to clear');
  });

  it('expires the entry when the cooldown is over', () => {
    health.noteFailure('nvidia', 'm', 429, '', env);
    const file = health.stateFile(env);
    const state = JSON.parse(fs.readFileSync(file, 'utf8'));
    state.entries['nvidia:m'].until = Date.now() - 1;
    fs.writeFileSync(file, JSON.stringify(state));
    assert.strictEqual(health.isDown('nvidia', 'm', env), false);
    assert.strictEqual(health.snapshot(env).length, 0);
  });

  it('reads every open key in one pass', () => {
    health.noteFailure('a', 'm1', 429, '', env);
    health.noteFailure('b', 'm2', 404, '', env);
    const keys = health.openKeys(env);
    assert.ok(keys.has(health.keyFor('a', 'm1')));
    assert.ok(keys.has(health.keyFor('b', 'm2')));
    assert.strictEqual(keys.size, 2);
  });

  it('can be switched off completely', () => {
    const off = { ...env, DANAVAM_HEALTH: 'off' };
    health.noteFailure('a', 'm', 429, '', off);
    assert.strictEqual(health.isDown('a', 'm', off), false);
    assert.strictEqual(health.openKeys(off).size, 0);
  });

  it('resets everything on request', () => {
    health.noteFailure('a', 'm', 429, '', env);
    health.reset(env);
    assert.strictEqual(health.isDown('a', 'm', env), false);
    assert.strictEqual(health.snapshot(env).length, 0);
  });

  it('never grows past the entry cap', () => {
    for (let i = 0; i < 60; i++) health.noteFailure('p' + i, 'm', 429, '', env);
    const stored = JSON.parse(fs.readFileSync(health.stateFile(env), 'utf8'));
    assert.ok(Object.keys(stored.entries).length <= 40);
  });
});
