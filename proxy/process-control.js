/**
 * Process lifecycle control: every program a tool starts is closed when its
 * work is done.
 *
 * - Foreground commands: when the command finishes (or times out), every
 *   process it started is stopped too, including windows it opened with
 *   `start`, `Start-Process` or a detached child.
 *     Windows: the PowerShell wrapper puts itself into a Job Object with
 *              KILL_ON_JOB_CLOSE, so Windows closes the whole tree (even
 *              orphans whose parent already exited) the moment it exits.
 *     macOS/Linux: the command runs in its own process group, which is
 *              killed when the command returns.
 * - Background commands (dev servers, watchers) keep running until they are
 *   stopped, their session ends, the proxy stops, or they reach their
 *   maximum lifetime.
 *
 * The command text never appears on a command line: it reaches PowerShell
 * through an environment variable that is removed before the command runs.
 */

const { spawn, execFile } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const IS_WINDOWS = process.platform === 'win32';
const OUTPUT_CAP_BYTES = 10 * 1024 * 1024;
const JOB_ASSEMBLY_VERSION = 'v1';

// Win32 Job Object with JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE (0x2000).
// The job handle belongs to the PowerShell wrapper; when the wrapper exits
// for any reason the handle closes and Windows terminates every process in
// the job. Child processes join the job automatically.
const JOB_SOURCE = String.raw`
using System;
using System.Runtime.InteropServices;
public static class DanavamJob {
  [StructLayout(LayoutKind.Sequential)] struct BASIC { public long a; public long b; public uint LimitFlags; public UIntPtr c; public UIntPtr d; public uint e; public UIntPtr f; public uint g; public uint h; }
  [StructLayout(LayoutKind.Sequential)] struct IO { public ulong a, b, c, d, e, f; }
  [StructLayout(LayoutKind.Sequential)] struct EXT { public BASIC Basic; public IO Io; public UIntPtr p1, p2, p3, p4; }
  [DllImport("kernel32.dll", SetLastError = true)] static extern IntPtr CreateJobObject(IntPtr a, string n);
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool SetInformationJobObject(IntPtr j, int c, ref EXT i, uint l);
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool AssignProcessToJobObject(IntPtr j, IntPtr p);
  [DllImport("kernel32.dll")] static extern IntPtr GetCurrentProcess();
  public static IntPtr Handle;
  public static bool Enter() {
    Handle = CreateJobObject(IntPtr.Zero, null);
    if (Handle == IntPtr.Zero) return false;
    EXT info = new EXT();
    info.Basic.LimitFlags = 0x2000;
    if (!SetInformationJobObject(Handle, 9, ref info, (uint)Marshal.SizeOf(typeof(EXT)))) return false;
    return AssignProcessToJobObject(Handle, GetCurrentProcess());
  }
}
`;

// Runs the command held in DANAVAM_COMMAND inside the job. Exit codes of
// native programs are forwarded through $LASTEXITCODE.
const WINDOWS_WRAPPER = String.raw`
$ProgressPreference = 'SilentlyContinue'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$__danavamJob = $false
if ($env:DANAVAM_JOB_DLL) {
  try { [void][Reflection.Assembly]::LoadFrom($env:DANAVAM_JOB_DLL); $__danavamJob = [DanavamJob]::Enter() } catch { $__danavamJob = $false }
}
$__danavamCommand = $env:DANAVAM_COMMAND
Remove-Item Env:DANAVAM_COMMAND, Env:DANAVAM_JOB_DLL -ErrorAction SilentlyContinue
try { $__danavamBlock = [ScriptBlock]::Create($__danavamCommand) } catch {
  $inner = $_.Exception.InnerException
  [Console]::Error.WriteLine($(if ($inner) { $inner.Message } else { $_.Exception.Message }))
  exit 1
}
Remove-Variable __danavamCommand
$ErrorActionPreference = 'Stop'
$global:LASTEXITCODE = $null
. $__danavamBlock
if ($null -ne $global:LASTEXITCODE) { exit $global:LASTEXITCODE }
`;
const WINDOWS_WRAPPER_ENCODED = Buffer.from(WINDOWS_WRAPPER, 'utf16le').toString('base64');

function cacheDir() {
  return process.env.DANAVAM_CACHE_DIR || path.join(os.homedir(), '.danavam', 'cache');
}

let jobAssemblyPromise = null;

/**
 * Compile the Job Object helper once and cache it (about 4 s the first
 * time, about 0.1 s to load afterwards). Resolves with its path, or null
 * when it cannot be built; commands then still run, and a timeout still
 * kills the whole tree with taskkill.
 */
function ensureJobAssembly() {
  if (!IS_WINDOWS) return Promise.resolve(null);
  if (jobAssemblyPromise) return jobAssemblyPromise;

  jobAssemblyPromise = new Promise(resolve => {
    const target = path.join(cacheDir(), `danavam-job-${JOB_ASSEMBLY_VERSION}.dll`);
    try {
      if (fs.statSync(target).size > 0) return resolve(target);
    } catch { /* not built yet */ }

    try { fs.mkdirSync(path.dirname(target), { recursive: true }); } catch { return resolve(null); }
    const temp = `${target}.${process.pid}.${Date.now()}.tmp`;
    const script = "$ErrorActionPreference='Stop'; Add-Type -TypeDefinition $env:DANAVAM_JOB_SOURCE -OutputAssembly $env:DANAVAM_JOB_OUT -OutputType Library";
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script], {
      windowsHide: true,
      timeout: 60000,
      env: { ...process.env, DANAVAM_JOB_SOURCE: JOB_SOURCE, DANAVAM_JOB_OUT: temp }
    }, error => {
      try {
        if (error || !fs.statSync(temp).size) throw error || new Error('empty assembly');
        fs.renameSync(temp, target);
        resolve(target);
      } catch {
        try { fs.unlinkSync(temp); } catch {}
        // Another process may have finished the build first.
        resolve(fs.existsSync(target) ? target : null);
      }
    });
  });
  return jobAssemblyPromise;
}

/** True while a process with this pid exists. */
function isAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err.code === 'EPERM';
  }
}

/**
 * Stop a process and everything it started. Resolves when the kill command
 * has run; never rejects.
 */
function killTree(pid, { group = !IS_WINDOWS } = {}) {
  return new Promise(resolve => {
    if (!Number.isInteger(pid) || pid <= 0) return resolve(false);
    if (IS_WINDOWS) {
      execFile('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true, timeout: 15000 }, () => resolve(true));
      return;
    }
    let sent = false;
    if (group) {
      try { process.kill(-pid, 'SIGKILL'); sent = true; } catch { /* no such group */ }
    }
    try { process.kill(pid, 'SIGKILL'); sent = true; } catch { /* already gone */ }
    resolve(sent);
  });
}

// Commands still running. If this Node process exits for any reason (crash,
// process.exit, end of a CLI command), they are stopped with it. On Windows
// Node's own job object already does this; on macOS/Linux each command is
// its own process group, which would otherwise outlive us.
const liveCommands = new Set();
let exitHookInstalled = false;

function installExitHook() {
  if (exitHookInstalled) return;
  exitHookInstalled = true;
  process.once('exit', () => {
    if (IS_WINDOWS) return;
    for (const pid of liveCommands) {
      try { process.kill(-pid, 'SIGKILL'); } catch { /* group gone */ }
      try { process.kill(pid, 'SIGKILL'); } catch { /* already gone */ }
    }
  });
}

/** Number of commands started here that are still running. */
function liveCommandCount() {
  return liveCommands.size;
}

/** Keep the last `cap` bytes of a stream. */
class OutputBuffer {
  constructor(cap = OUTPUT_CAP_BYTES) {
    this.cap = cap;
    this.chunks = [];
    this.size = 0;
    this.dropped = 0;
    this.total = 0;
  }

  push(chunk) {
    this.chunks.push(chunk);
    this.size += chunk.length;
    this.total += chunk.length;
    while (this.size > this.cap && this.chunks.length > 1) {
      const first = this.chunks.shift();
      this.size -= first.length;
      this.dropped += first.length;
    }
  }

  text() {
    return Buffer.concat(this.chunks).toString('utf8');
  }

  /** Output written after absolute byte `offset` (skips what was dropped). */
  since(offset) {
    const start = Math.max(0, offset - this.dropped);
    return Buffer.concat(this.chunks).subarray(start).toString('utf8');
  }
}

/**
 * Start a shell command.
 *   Windows: PowerShell (the caller translates Unix syntax first).
 *   Others:  /bin/sh -c.
 * Returns { child, pid, stdout, stderr, done } where `done` resolves with
 * { exitCode, timedOut, killed } once the command and everything it started
 * have stopped.
 *
 * @param {string} command
 * @param {{cwd: string, timeout?: number, background?: boolean, env?: object, outputCap?: number}} options
 */
/** Remove variables by name (case-insensitive: Windows names are). */
function withoutVariables(env, names) {
  if (!Array.isArray(names) || !names.length) return env;
  const drop = new Set(names.map(n => String(n).toUpperCase()));
  for (const key of Object.keys(env)) if (drop.has(key.toUpperCase())) delete env[key];
  return env;
}

async function startCommand(command, options) {
  const { cwd, timeout = 0, background = false } = options;
  const stdout = new OutputBuffer(options.outputCap);
  const stderr = new OutputBuffer(Math.min(options.outputCap || OUTPUT_CAP_BYTES, 1024 * 1024));

  let child;
  if (IS_WINDOWS) {
    const jobDll = await ensureJobAssembly();
    const env = withoutVariables({ ...process.env, ...options.env }, options.unsetEnv);
    env.DANAVAM_COMMAND = command;
    // Node's test runner marks its own children with NODE_TEST_CONTEXT; a
    // project's `node --test` must never inherit it (it would report to a
    // parent that is not listening and look like a pass).
    delete env.NODE_TEST_CONTEXT;
    if (jobDll) env.DANAVAM_JOB_DLL = jobDll;
    else delete env.DANAVAM_JOB_DLL;
    child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', WINDOWS_WRAPPER_ENCODED], {
      cwd,
      env,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe']
    });
  } else {
    const env = withoutVariables({ ...process.env, ...options.env }, options.unsetEnv);
    delete env.NODE_TEST_CONTEXT;
    child = spawn('/bin/sh', ['-c', command], {
      cwd,
      env,
      detached: true, // own process group, so the whole group can be stopped
      stdio: ['ignore', 'pipe', 'pipe']
    });
  }

  const state = { timedOut: false, killed: false, exited: false };
  if (child.pid) {
    installExitHook();
    liveCommands.add(child.pid);
  }
  child.stdout.on('data', chunk => stdout.push(chunk));
  child.stderr.on('data', chunk => stderr.push(chunk));

  const done = new Promise(resolve => {
    let timer = null;
    let settled = false;
    const finish = (exitCode) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      liveCommands.delete(child.pid);
      // Close leftovers that escaped through a detached child (POSIX). On
      // Windows the job already did this when the wrapper exited.
      if (!IS_WINDOWS && child.pid) killTree(child.pid, { group: true });
      resolve({ exitCode, timedOut: state.timedOut, killed: state.killed });
    };

    if (timeout > 0 && !background) {
      timer = setTimeout(() => {
        state.timedOut = true;
        killTree(child.pid);
      }, timeout);
    }

    child.on('error', err => {
      stderr.push(Buffer.from(String(err.message || err)));
      finish(127);
    });
    child.on('exit', (code, signal) => {
      state.exited = true;
      const exitCode = typeof code === 'number' ? code : (signal ? 1 : 0);
      // Normally 'close' follows at once. If a leftover still holds the
      // pipes, stop waiting for it.
      const grace = setTimeout(() => {
        try { child.stdout.destroy(); child.stderr.destroy(); } catch {}
        finish(exitCode);
      }, 1500);
      child.once('close', () => { clearTimeout(grace); finish(exitCode); });
    });
  });

  return {
    child,
    pid: child.pid,
    stdout,
    stderr,
    done,
    state,
    kill: async () => {
      if (state.exited) return false;
      state.killed = true;
      await killTree(child.pid);
      return true;
    }
  };
}

module.exports = {
  startCommand,
  killTree,
  isAlive,
  liveCommandCount,
  ensureJobAssembly,
  OutputBuffer,
  JOB_SOURCE,
  WINDOWS_WRAPPER,
  OUTPUT_CAP_BYTES
};
