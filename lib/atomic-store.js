/**
 * Small, dependency-free persistence primitives:
 *
 * - writeJsonAtomic: write to a temp file, fsync, then rename over the
 *   target. A crash leaves either the old or the new file, never half of one.
 * - appendJsonl / readJsonl: append-only event logs. A torn last line (crash
 *   mid-write) is skipped when reading. Logs rotate at a size limit.
 * - acquireLock: an exclusive lock file holding the owner's pid and host. A
 *   lock whose owner process is gone is stale and may be taken over, which
 *   is how a crashed run is recovered without two runs ever overlapping.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const IS_WINDOWS = process.platform === 'win32';
const PROCESS_STARTED_AT = Date.now() - Math.round(process.uptime() * 1000);

function sleepSync(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/** Windows antivirus or indexers can hold a file briefly: retry renames. */
function renameWithRetry(from, to, attempts = 8) {
  for (let i = 0; ; i++) {
    try {
      fs.renameSync(from, to);
      return;
    } catch (error) {
      if (i >= attempts - 1 || !['EPERM', 'EACCES', 'EBUSY'].includes(error.code)) throw error;
      sleepSync(20 * (i + 1));
    }
  }
}

function writeFileAtomic(file, content, { mode = 0o600 } = {}) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temp = `${file}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  let fd;
  try {
    fd = fs.openSync(temp, 'w', mode);
    fs.writeSync(fd, content);
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = undefined;
    renameWithRetry(temp, file);
    if (!IS_WINDOWS) { try { fs.chmodSync(file, mode); } catch { /* best effort */ } }
  } catch (error) {
    if (fd !== undefined) { try { fs.closeSync(fd); } catch { /* ignore */ } }
    try { fs.unlinkSync(temp); } catch { /* ignore */ }
    throw error;
  }
}

function writeJsonAtomic(file, data, options) {
  writeFileAtomic(file, JSON.stringify(data, null, 2) + '\n', options);
}

/** Parse a JSON file. Missing or unreadable → fallback (never throws). */
function readJson(file, fallback = null) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^﻿/, ''));
  } catch {
    return fallback;
  }
}

function appendJsonl(file, record, { maxBytes = 8 * 1024 * 1024, keep = 3 } = {}) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  let prefix = '';
  try {
    const size = fs.statSync(file).size;
    if (size > maxBytes) rotate(file, keep);
    else if (size > 0) {
      // A crash can leave a half-written last line; start on a fresh line so
      // only that fragment is lost, never the next record.
      const fd = fs.openSync(file, 'r');
      const last = Buffer.alloc(1);
      try { fs.readSync(fd, last, 0, 1, size - 1); } finally { fs.closeSync(fd); }
      if (last[0] !== 0x0a) prefix = '\n';
    }
  } catch { /* no file yet */ }
  fs.appendFileSync(file, prefix + JSON.stringify(record) + '\n', { mode: 0o600 });
}

function rotate(file, keep) {
  for (let i = keep - 1; i >= 1; i--) {
    try { renameWithRetry(`${file}.${i}`, `${file}.${i + 1}`); } catch { /* gap */ }
  }
  try { renameWithRetry(file, `${file}.1`); } catch { /* ignore */ }
}

/**
 * Read JSON lines (current file only). Malformed lines, such as a line cut
 * off by a crash, are skipped.
 */
function readJsonl(file, { filter = null, limit = Infinity, after = null } = {}) {
  let text;
  try { text = fs.readFileSync(file, 'utf8'); } catch { return []; }
  const out = [];
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    let record;
    try { record = JSON.parse(line); } catch { continue; }
    if (after !== null && typeof record.seq === 'number' && record.seq <= after) continue;
    if (filter && !filter(record)) continue;
    out.push(record);
  }
  return Number.isFinite(limit) ? out.slice(-limit) : out;
}

/** True while a process with this pid exists on this machine. */
function isAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === 'EPERM';
  }
}

/**
 * Take an exclusive lock. Returns { release, takenOver, previous } or throws
 * an error with code 'ELOCKED' naming the live owner.
 */
function acquireLock(lockFile, { owner = {}, host = os.hostname() } = {}) {
  fs.mkdirSync(path.dirname(lockFile), { recursive: true });
  const record = { pid: process.pid, host, at: new Date().toISOString(), ...owner };
  let takenOver = false;
  let previous = null;

  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const fd = fs.openSync(lockFile, 'wx', 0o600);
      fs.writeSync(fd, JSON.stringify(record));
      fs.closeSync(fd);
      let released = false;
      return {
        takenOver,
        previous,
        release() {
          if (released) return;
          released = true;
          const current = readJson(lockFile, null);
          if (current && current.pid === record.pid && current.at === record.at) {
            try { fs.unlinkSync(lockFile); } catch { /* already gone */ }
          }
        }
      };
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
      const holder = readJson(lockFile, null);
      const sameHost = !holder || !holder.host || holder.host === host;
      // Our own pid in a lock written before this process started is a
      // leftover from an earlier process that had the same pid (reboot).
      const ownStale = holder && holder.pid === process.pid && Date.parse(holder.at) < PROCESS_STARTED_AT;
      const stale = !holder || (sameHost && holder.pid !== process.pid && !isAlive(holder.pid)) || ownStale;
      if (!stale) {
        const locked = new Error(`Locked by process ${holder.pid}${holder.host && holder.host !== host ? ' on ' + holder.host : ''} since ${holder.at}`);
        locked.code = 'ELOCKED';
        locked.holder = holder;
        throw locked;
      }
      // The owner is gone (crash, kill, reboot): take the lock over. If two
      // processes race here, only one wins the exclusive create above.
      previous = holder;
      takenOver = true;
      try { fs.unlinkSync(lockFile); } catch { /* someone else removed it */ }
    }
  }
  const error = new Error('Could not acquire lock ' + lockFile);
  error.code = 'ELOCKED';
  throw error;
}

/** Run fn while holding a short-lived lock (waits up to timeoutMs). */
function withLockSync(lockFile, fn, { timeoutMs = 5000 } = {}) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    let lock;
    try {
      lock = acquireLock(lockFile);
    } catch (error) {
      if (error.code !== 'ELOCKED' || Date.now() > deadline) throw error;
      sleepSync(15);
      continue;
    }
    try {
      return fn();
    } finally {
      lock.release();
    }
  }
}

module.exports = {
  writeFileAtomic,
  writeJsonAtomic,
  readJson,
  appendJsonl,
  readJsonl,
  acquireLock,
  withLockSync,
  isAlive,
  sleepSync
};
