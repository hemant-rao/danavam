/**
 * Helpers for cleaning up processes a crashed task left behind.
 *
 * A pid alone is not proof: after a crash or reboot the operating system
 * may have given the same pid to an unrelated program. Danavam only stops a
 * recorded process when its start time still matches the time Danavam
 * recorded when it started it.
 */

const fs = require('fs');
const { execFile } = require('child_process');
const processControl = require('../proxy/process-control');

const IS_WINDOWS = process.platform === 'win32';

function run(file, args, timeoutMs = 10000) {
  return new Promise(resolve => {
    execFile(file, args, { timeout: timeoutMs, windowsHide: true, maxBuffer: 1024 * 1024 }, (error, stdout) => {
      resolve(error ? null : String(stdout).trim());
    });
  });
}

/** Start time of a live process in ms since the epoch, or null. */
async function processStartTime(pid) {
  if (!Number.isInteger(pid) || pid <= 0 || !processControl.isAlive(pid)) return null;
  if (IS_WINDOWS) {
    const out = await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
      `$p = Get-Process -Id ${pid} -ErrorAction SilentlyContinue; if ($p) { [DateTimeOffset]::new($p.StartTime).ToUnixTimeMilliseconds() }`]);
    const ms = Number(out);
    return Number.isFinite(ms) && ms > 0 ? ms : null;
  }
  if (process.platform === 'linux') {
    try {
      const stat = fs.readFileSync(`/proc/${pid}/stat`, 'utf8');
      const fields = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
      const startTicks = Number(fields[19]);
      const uptime = Number(fs.readFileSync('/proc/uptime', 'utf8').split(' ')[0]);
      const ticksPerSecond = 100;
      return Date.now() - (uptime - startTicks / ticksPerSecond) * 1000;
    } catch {
      return null;
    }
  }
  const out = await run('ps', ['-o', 'lstart=', '-p', String(pid)]);
  const ms = out ? Date.parse(out) : NaN;
  return Number.isFinite(ms) ? ms : null;
}

/**
 * Is `pid` still the process recorded at `startedAt` (ISO)? The recorded
 * time is taken just after spawn, so the real start is a little earlier.
 */
async function isSameProcess(pid, startedAt, { toleranceMs = 15000 } = {}) {
  const recorded = Date.parse(startedAt);
  if (!Number.isFinite(recorded)) return false;
  const actual = await processStartTime(pid);
  if (actual === null) return false;
  return actual <= recorded + 2000 && actual >= recorded - toleranceMs;
}

/**
 * Stop the leftover processes of a task. Returns one entry per recorded
 * process: { pid, action: 'stopped' | 'already-ended' | 'not-ours' | 'failed' }.
 */
async function cleanupRecordedProcesses(processes) {
  const results = [];
  for (const p of processes || []) {
    if (!p || !Number.isInteger(p.pid) || p.endedAt) continue;
    if (!processControl.isAlive(p.pid)) {
      results.push({ pid: p.pid, id: p.id || null, action: 'already-ended' });
      continue;
    }
    if (!(await isSameProcess(p.pid, p.startedAt))) {
      results.push({ pid: p.pid, id: p.id || null, action: 'not-ours' });
      continue;
    }
    try {
      processControl.killTree(p.pid);
      // Give the OS a moment, then confirm.
      for (let i = 0; i < 20 && processControl.isAlive(p.pid); i++) await new Promise(r => setTimeout(r, 150));
      results.push({ pid: p.pid, id: p.id || null, action: processControl.isAlive(p.pid) ? 'failed' : 'stopped' });
    } catch {
      results.push({ pid: p.pid, id: p.id || null, action: 'failed' });
    }
  }
  return results;
}

module.exports = { processStartTime, isSameProcess, cleanupRecordedProcesses };
