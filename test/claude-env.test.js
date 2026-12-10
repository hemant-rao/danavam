/**
 * Normal `claude` must never inherit Danavam proxy variables.
 *
 * These tests are pure: they never read or write the real Windows environment.
 * Run with: node --test test/claude-env.test.js
 */

const { describe, it } = require('node:test');
const assert = require('node:assert');

const claudeEnv = require('../lib/claude-env');

const TOKEN = 'a'.repeat(48);

describe('isDanavamProxyUrl', () => {
  it('matches loopback URLs on Danavam ports', () => {
    for (const url of [
      'http://127.0.0.1:8083',
      'http://127.0.0.1:8083/',
      'http://localhost:8083/v1',
      'http://[::1]:8083',
      'https://127.0.0.1:8083'
    ]) {
      assert.strictEqual(claudeEnv.isDanavamProxyUrl(url), true, url);
    }
  });

  it('matches a custom DANAVAM_PORT when it is passed', () => {
    assert.strictEqual(claudeEnv.isDanavamProxyUrl('http://127.0.0.1:9090', [9090]), true);
    assert.strictEqual(claudeEnv.isDanavamProxyUrl('http://127.0.0.1:9090'), false);
  });

  it('rejects remote URLs, other ports and non-http values', () => {
    for (const url of [
      'https://api.anthropic.com',
      'http://127.0.0.1:9999',
      'http://192.168.1.5:8083',
      'file:///tmp/settings.json',
      'not a url',
      '',
      null,
      undefined
    ]) {
      assert.strictEqual(claudeEnv.isDanavamProxyUrl(url), false, String(url));
    }
  });
});

describe('isClaudeModelName', () => {
  it('accepts Claude aliases and ids', () => {
    for (const model of ['sonnet', 'opus', 'haiku', 'claude-opus-5', 'claude-sonnet-5-5', 'anthropic/claude-opus-5']) {
      assert.strictEqual(claudeEnv.isClaudeModelName(model), true, model);
    }
  });

  it('rejects provider model ids', () => {
    for (const model of ['nvidia/nemotron-3.5-lightning-30b-a3b', 'gpt-4o', 'openai/gpt-oss-120b', '']) {
      assert.strictEqual(claudeEnv.isClaudeModelName(model), false, model);
    }
  });
});

describe('danavamOwnedEnv', () => {
  it('finds the stale variables that redirect plain claude', () => {
    const env = {
      ANTHROPIC_BASE_URL: 'http://127.0.0.1:8083',
      ANTHROPIC_API_KEY: TOKEN,
      ANTHROPIC_MODEL: 'claude-opus-5',
      CLAUDE_CODE_MAX_CONTEXT_TOKENS: '262144',
      KEEP_ME: 'yes'
    };
    const owned = claudeEnv.danavamOwnedEnv(env, { token: TOKEN });
    const keys = owned.map(item => item.key);
    assert.deepStrictEqual(keys.sort(), [
      'ANTHROPIC_API_KEY',
      'ANTHROPIC_BASE_URL',
      'CLAUDE_CODE_MAX_CONTEXT_TOKENS'
    ]);
    assert.ok(!keys.includes('ANTHROPIC_MODEL'), 'a real Claude model id must survive');
    assert.ok(!keys.includes('KEEP_ME'));
  });

  it('removes a non-Claude model and Danavam-only switches', () => {
    const env = {
      ANTHROPIC_BASE_URL: 'http://127.0.0.1:8083',
      ANTHROPIC_MODEL: 'nvidia/nemotron-3.5-lightning-30b-a3b',
      ANTHROPIC_SMALL_FAST_MODEL: 'openai/gpt-4o-mini',
      ENABLE_TOOL_SEARCH: 'false',
      CLAUDE_CODE_AUTO_MODE_SERVER: '0',
      CLAUDE_CODE_MAX_CONTEXT_TOKENS: '131072'
    };
    const keys = claudeEnv.danavamOwnedEnv(env).map(item => item.key);
    assert.ok(keys.includes('ANTHROPIC_MODEL'));
    assert.ok(keys.includes('ANTHROPIC_SMALL_FAST_MODEL'));
    assert.ok(keys.includes('ENABLE_TOOL_SEARCH'));
    assert.ok(keys.includes('CLAUDE_CODE_AUTO_MODE_SERVER'));
    assert.ok(keys.includes('CLAUDE_CODE_MAX_CONTEXT_TOKENS'));
  });

  it('keeps a real Anthropic key when only the base URL is Danavam', () => {
    const env = {
      ANTHROPIC_BASE_URL: 'http://127.0.0.1:8083',
      ANTHROPIC_API_KEY: 'sk-ant-real-key'
    };
    const keys = claudeEnv.danavamOwnedEnv(env, { token: TOKEN }).map(item => item.key);
    assert.deepStrictEqual(keys, ['ANTHROPIC_BASE_URL']);
  });

  it('never touches a custom gateway or a normal Anthropic setup', () => {
    const env = {
      ANTHROPIC_BASE_URL: 'https://gateway.example.com/v1',
      ANTHROPIC_AUTH_TOKEN: 'gateway-token',
      ANTHROPIC_API_KEY: 'sk-ant-real-key',
      ANTHROPIC_MODEL: 'claude-opus-5'
    };
    assert.deepStrictEqual(claudeEnv.danavamOwnedEnv(env, { token: TOKEN }), []);
  });

  it('recognises the legacy sentinel token', () => {
    const env = { ANTHROPIC_AUTH_TOKEN: 'nvidia-local-proxy' };
    const keys = claudeEnv.danavamOwnedEnv(env, { token: TOKEN }).map(item => item.key);
    assert.deepStrictEqual(keys, ['ANTHROPIC_AUTH_TOKEN']);
  });

  it('matches a token even when no URL is set', () => {
    const env = { ANTHROPIC_API_KEY: TOKEN, ANTHROPIC_MODEL: 'nvidia/model' };
    const keys = claudeEnv.danavamOwnedEnv(env, { token: TOKEN }).map(item => item.key);
    assert.deepStrictEqual(keys.sort(), ['ANTHROPIC_API_KEY', 'ANTHROPIC_MODEL']);
  });
});

describe('stripDanavamEnv', () => {
  it('returns a clean copy without mutating the caller', () => {
    const env = {
      ANTHROPIC_BASE_URL: 'http://127.0.0.1:8083',
      ANTHROPIC_API_KEY: TOKEN,
      ANTHROPIC_MODEL: 'claude-opus-5',
      PATH: '/bin'
    };
    const result = claudeEnv.stripDanavamEnv(env, { token: TOKEN });
    assert.strictEqual(result.env.ANTHROPIC_BASE_URL, undefined);
    assert.strictEqual(result.env.ANTHROPIC_API_KEY, undefined);
    assert.strictEqual(result.env.ANTHROPIC_MODEL, 'claude-opus-5');
    assert.strictEqual(result.env.PATH, '/bin');
    assert.strictEqual(env.ANTHROPIC_BASE_URL, 'http://127.0.0.1:8083', 'input was mutated');
    assert.strictEqual(result.removed.length, 2);
  });
});

describe('persistent environment helpers', () => {
  it('reports unsupported on non-Windows instead of guessing', () => {
    assert.deepStrictEqual(
      claudeEnv.readPersistentDanavamEnv({ platform: 'linux', token: TOKEN }),
      { supported: false, user: [], machine: [], errors: [] }
    );
    assert.deepStrictEqual(
      claudeEnv.clearPersistentDanavamEnv({ platform: 'darwin', token: TOKEN }),
      { supported: false, removed: [], machineRemaining: [], error: null }
    );
  });

  it('does not create a token or touch the environment for an empty scope', () => {
    // clearWindowsEnv is a no-op when no keys are given, before calling PowerShell.
    const result = claudeEnv.clearWindowsEnv('User', []);
    assert.strictEqual(result.ok, true);
    assert.strictEqual(result.error, null);
  });

  it('returns empty User/Machine maps when the platform is not Windows', () => {
    assert.deepStrictEqual(
      claudeEnv.readWindowsEnvScopes(['User', 'Machine'], { platform: 'linux' }),
      { supported: false, env: { User: {}, Machine: {} }, error: null }
    );
  });
});
