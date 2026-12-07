'use strict';

/**
 * Provider health: a small circuit breaker for the local proxy.
 *
 * Why it exists: without it, a model whose key cannot use it (or a provider
 * that answers 429 for the rest of the day) is tried again on every single
 * request. In a real install that meant hundreds of failed calls a day, each
 * one adding latency before the working model was reached.
 *
 * The breaker is per provider + model, persisted in
 * ~/.danavam/provider-health.json, and it never overrides the provider: after
 * the cooldown the model is tried again. A success clears the entry at once.
 *
 * Disable with DANAVAM_HEALTH=off.
 */

const path = require('path');
const store = require('./atomic-store');
const paths = require('./paths');

const DAY_MS = 24 * 60 * 60 * 1000;

// How long a failure keeps a model out of the candidate list.
const COOLDOWN_MS = {
  400: 60 * 60 * 1000,        // usually "this model cannot use tools"
  402: 6 * 60 * 60 * 1000,    // quota / payment required
  404: 12 * 60 * 60 * 1000,   // retired model id
  429: 3 * 60 * 1000,         // rate limit: retry soon, it may be per-minute
  0: 30 * 1000,               // network error
  default: 60 * 1000
};

const MAX_ENTRIES = 40;
const STALE_MS = 7 * DAY_MS;

function enabled(env = process.env) {
  return String(env.DANAVAM_HEALTH || 'on').toLowerCase() !== 'off';
}

function stateFile(env = process.env) {
  return env.DANAVAM_HEALTH_FILE || path.join(paths.danavamHome(env), 'provider-health.json');
}

function key(provider, model) {
  return `${provider}:${model || '*'}`;
}

function readState(env = process.env) {
  const raw = store.readJson(stateFile(env), null);
  if (!raw || typeof raw !== 'object' || !raw.entries || typeof raw.entries !== 'object') {
    return { version: 1, entries: {} };
  }
  return { version: 1, entries: raw.entries };
}

function writeState(state, env = process.env) {
  try {
    const now = Date.now();
    const entries = Object.entries(state.entries)
      .filter(([, value]) => value && Number.isFinite(value.until) && now - Number(value.lastAt || 0) < STALE_MS)
      .sort((a, b) => Number(b[1].lastAt || 0) - Number(a[1].lastAt || 0))
      .slice(0, MAX_ENTRIES);
    store.writeJsonAtomic(stateFile(env), { version: 1, entries: Object.fromEntries(entries) });
  } catch { /* health tracking must never break a request */ }
}

function cooldownFor(status) {
  if (Object.prototype.hasOwnProperty.call(COOLDOWN_MS, status)) return COOLDOWN_MS[status];
  if (Number(status) >= 500) return COOLDOWN_MS.default;
  return COOLDOWN_MS[400];
}

/**
 * Record a failed call. Returns the new entry.
 * `status` 0 means the request never reached the provider.
 */
function noteFailure(provider, model, status = 0, message = '', env = process.env) {
  if (!enabled(env) || !provider) return null;
  const state = readState(env);
  const id = key(provider, model);
  const now = Date.now();
  const previous = state.entries[id] || { strikes: 0, since: now };
  const cooldown = cooldownFor(Number(status));
  const entry = {
    provider,
    model: model || null,
    status: Number(status) || 0,
    strikes: Number(previous.strikes || 0) + 1,
    since: previous.since || now,
    lastAt: now,
    until: now + cooldown,
    cooldownMs: cooldown,
    message: String(message || '').slice(0, 300)
  };
  state.entries[id] = entry;
  writeState(state, env);
  return entry;
}

/** A working call clears the breaker for that model. */
function noteSuccess(provider, model, env = process.env) {
  if (!enabled(env) || !provider) return false;
  const state = readState(env);
  const id = key(provider, model);
  if (!state.entries[id]) return false;
  delete state.entries[id];
  writeState(state, env);
  return true;
}

/** True while the breaker is open for this provider+model. */
function isDown(provider, model, env = process.env) {
  if (!enabled(env) || !provider) return false;
  const state = readState(env);
  const entry = state.entries[key(provider, model)];
  if (!entry) return false;
  return Number(entry.until || 0) > Date.now();
}

/**
 * All open breaker keys in one disk read. The proxy uses this per request so
 * a conversation with four candidates does not read the file four times.
 */
function openKeys(env = process.env) {
  if (!enabled(env)) return new Set();
  const state = readState(env);
  const now = Date.now();
  const keys = new Set();
  for (const [id, entry] of Object.entries(state.entries)) {
    if (entry && Number(entry.until || 0) > now) keys.add(id);
  }
  return keys;
}

function keyFor(provider, model) {
  return key(provider, model);
}

/** Why a model is down, for logs and the dashboard. Null when it is up. */
function reasonFor(provider, model, env = process.env) {
  if (!enabled(env) || !provider) return null;
  const state = readState(env);
  const entry = state.entries[key(provider, model)];
  if (!entry || Number(entry.until || 0) <= Date.now()) return null;
  return {
    status: entry.status,
    strikes: entry.strikes,
    until: entry.until,
    message: entry.message || ''
  };
}

/** Everything currently down, newest first. Safe to show in the dashboard. */
function snapshot(env = process.env) {
  const state = readState(env);
  const now = Date.now();
  return Object.entries(state.entries)
    .filter(([, entry]) => entry && Number(entry.until || 0) > now)
    .sort((a, b) => Number(b[1].until) - Number(a[1].until))
    .map(([id, entry]) => ({
      id,
      provider: entry.provider,
      model: entry.model,
      status: entry.status,
      strikes: entry.strikes,
      until: new Date(entry.until).toISOString(),
      cooldownMs: entry.cooldownMs,
      message: entry.message || ''
    }));
}

/** Forget everything. Used by `danavam doctor --reset-health`. */
function reset(env = process.env) {
  writeState({ version: 1, entries: {} }, env);
}

module.exports = {
  enabled,
  stateFile,
  cooldownFor,
  noteFailure,
  noteSuccess,
  isDown,
  openKeys,
  keyFor,
  reasonFor,
  snapshot,
  reset,
  COOLDOWN_MS
};
