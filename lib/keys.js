/**
 * Read provider API keys from the places `danavam setup` saves them, in the
 * same order the CLI uses. Keys are returned to the caller only; they are
 * registered with the redactor so they can never appear in logs or events.
 *
 * Order: explicit *_KEY_PATH env var (tests, custom installs) → per-tool key
 * files (~/.claude/<provider>-key.txt first) → Danavam's Claude profile →
 * the provider's standard environment variable.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { registerSecret } = require('./redact');
const { danavamHome } = require('./paths');

const TOOL_DIRS = [
  ['claude', '.claude', ['nvidia', 'groq', 'anthropic', 'openai', 'openrouter']],
  ['aider', '.aider', ['anthropic', 'groq', 'openai', 'openrouter']],
  ['cursor', '.cursor', ['anthropic', 'openai']],
  ['continue', 'continue', ['anthropic', 'groq', 'openai', 'ollama']]
];

const KEY_PATH_ENV = { nvidia: 'NVIDIA_KEY_PATH', groq: 'GROQ_KEY_PATH', openrouter: 'OPENROUTER_KEY_PATH', openai: 'OPENAI_KEY_PATH', anthropic: 'ANTHROPIC_KEY_PATH' };
const KEY_ENV = { nvidia: 'NVIDIA_API_KEY', groq: 'GROQ_API_KEY', openrouter: 'OPENROUTER_API_KEY', openai: 'OPENAI_API_KEY', anthropic: 'ANTHROPIC_API_KEY' };
const SETTINGS_ENV = { anthropic: 'ANTHROPIC_API_KEY', groq: 'GROQ_API_KEY', openai: 'OPENAI_API_KEY', openrouter: 'OPENROUTER_API_KEY' };

function readTrimmed(file) {
  try {
    const value = fs.readFileSync(file, 'utf8').replace(/^﻿/, '').trim();
    return value || null;
  } catch {
    return null;
  }
}

/** The key for a provider, or null. Ollama needs none (returns ''). */
function readKey(providerId, { env = process.env, home = os.homedir() } = {}) {
  if (providerId === 'ollama') return '';
  if (!KEY_ENV[providerId]) return null;
  let key = null;
  const explicit = env[KEY_PATH_ENV[providerId]];
  if (explicit) {
    key = readTrimmed(explicit);
  } else {
    for (const [, dir, providers] of TOOL_DIRS) {
      if (!providers.includes(providerId)) continue;
      key = readTrimmed(path.join(home, dir, `${providerId}-key.txt`));
      if (key) break;
    }
    if (!key && SETTINGS_ENV[providerId]) {
      try {
        const settings = JSON.parse(fs.readFileSync(path.join(danavamHome(env), 'claude-settings.json'), 'utf8').replace(/^﻿/, ''));
        const value = settings?.env?.[SETTINGS_ENV[providerId]];
        if (typeof value === 'string' && value.trim()) key = value.trim();
      } catch { /* no profile */ }
    }
    if (!key && typeof env[KEY_ENV[providerId]] === 'string' && env[KEY_ENV[providerId]].trim()) {
      key = env[KEY_ENV[providerId]].trim();
    }
  }
  if (key) registerSecret(key);
  return key;
}

/** The provider and model chosen with `danavam setup` / `danavam claude <provider>`. */
function readDanavamMode({ env = process.env } = {}) {
  try {
    const mode = JSON.parse(fs.readFileSync(path.join(danavamHome(env), 'claude-mode.json'), 'utf8').replace(/^﻿/, ''));
    return mode && typeof mode.provider === 'string' ? mode : null;
  } catch {
    return null;
  }
}

module.exports = { readKey, readDanavamMode, KEY_ENV, KEY_PATH_ENV };
