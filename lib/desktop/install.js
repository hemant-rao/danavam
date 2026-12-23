/**
 * Install or update the Freefall checkout that `lib/desktop` drives.
 *
 * Danavam's own desktop code (the adapter and the Python bridge) lives in
 * `lib/desktop` and ships with Danavam. Freefall itself is a dependency: a
 * source checkout plus its virtualenv. This module is the one documented way
 * to put that checkout on a machine, so `danavam freefall install` is a real
 * answer when `danavam freefall status` says Freefall is missing.
 *
 * Install target, in order:
 *   1. --home / DANAVAM_FREEFALL_HOME
 *   2. ~/.danavam/freefall
 *
 * A sibling `freefall/` folder inside the Danavam repo is never written to:
 * that is a developer's own checkout, and `lib/desktop/index.js` already finds
 * it. Installing writes somewhere else so nobody's working tree is touched.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, spawnSync } = require('child_process');

const IS_WIN = process.platform === 'win32';

/** Where Freefall comes from. Overridable so a fork or a mirror can be used. */
const DEFAULT_REPO = 'https://github.com/walidboulanouar/freefall.git';
const MIN_PYTHON = [3, 11];

function isFile(file) {
  try { return fs.statSync(file).isFile(); } catch { return false; }
}

function isDir(dir) {
  try { return fs.statSync(dir).isDirectory(); } catch { return false; }
}

/** True when `dir` already holds a Freefall source tree. */
function isCheckout(dir) {
  return isFile(path.join(dir, 'src', 'freefall', '__init__.py'));
}

/** Expand a leading `~` the way a shell would. */
function expandHome(value, env = process.env) {
  const text = String(value || '').trim();
  if (!text) return '';
  if (text === '~' || text.startsWith('~/') || text.startsWith('~\\')) {
    const home = env.HOME || env.USERPROFILE || os.homedir();
    return path.join(home, text.slice(1));
  }
  return path.resolve(text);
}

/** The folder `install` writes to when none is given. */
function defaultHome(env = process.env) {
  const configured = expandHome(env.DANAVAM_FREEFALL_HOME, env);
  if (configured) return configured;
  const danavamHome = env.DANAVAM_HOME
    ? expandHome(env.DANAVAM_HOME, env)
    : path.join(env.HOME || env.USERPROFILE || os.homedir(), '.danavam');
  return path.join(danavamHome, 'freefall');
}

/** The venv's python and freefall executables for a checkout. */
function venvPaths(home) {
  const venv = path.join(home, '.venv');
  return {
    venv,
    python: IS_WIN ? path.join(venv, 'Scripts', 'python.exe') : path.join(venv, 'bin', 'python'),
    bin: IS_WIN ? path.join(venv, 'Scripts', 'freefall.exe') : path.join(venv, 'bin', 'freefall')
  };
}

function parseVersion(output) {
  const match = String(output || '').match(/(\d+)\.(\d+)\.(\d+)/);
  if (!match) return null;
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

function versionAtLeast(version, minimum) {
  if (!Array.isArray(version)) return false;
  for (let i = 0; i < minimum.length; i++) {
    const have = Number(version[i] || 0);
    if (have > minimum[i]) return true;
    if (have < minimum[i]) return false;
  }
  return true;
}

/**
 * A Python 3.11+ interpreter for building the virtualenv, or null. Candidates
 * are tried in order and the first one new enough wins; `py -3.11` is included
 * because that is how Windows installs name a specific version.
 */
function findPython(explicit = null, env = process.env) {
  const candidates = [];
  if (explicit) candidates.push({ file: expandHome(explicit, env), args: [] });
  candidates.push({ file: 'python3', args: [] });
  candidates.push({ file: 'python', args: [] });
  if (IS_WIN) {
    candidates.push({ file: 'py', args: ['-3.13'] });
    candidates.push({ file: 'py', args: ['-3.12'] });
    candidates.push({ file: 'py', args: ['-3.11'] });
  }
  for (const candidate of candidates) {
    try {
      const res = spawnSync(candidate.file, [...candidate.args, '--version'], {
        encoding: 'utf8',
        windowsHide: true,
        timeout: 15000
      });
      if (res.error || res.status !== 0) continue;
      const version = parseVersion(`${res.stdout || ''}${res.stderr || ''}`);
      if (versionAtLeast(version, MIN_PYTHON)) {
        return { file: candidate.file, args: candidate.args, version: version.join('.') };
      }
    } catch { /* try the next candidate */ }
  }
  return null;
}

/** True when `git` can be run at all. */
function hasGit() {
  try {
    const res = spawnSync('git', ['--version'], { encoding: 'utf8', windowsHide: true, timeout: 15000 });
    return !res.error && res.status === 0;
  } catch { return false; }
}

/**
 * Run one step, streaming its output line by line to `onLine` so a long
 * install never looks frozen. Resolves with the exit code; never throws for a
 * non-zero exit (the caller decides what a failed step means).
 */
function runStep(file, args, { cwd, env, onLine, timeoutMs = 20 * 60 * 1000 } = {}) {
  return new Promise((resolve, reject) => {
    let child;
    try {
      child = spawn(file, args, {
        cwd: cwd || process.cwd(),
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
        env: env || process.env
      });
    } catch (error) {
      reject(new Error(`Could not run ${file}: ${error.message}`));
      return;
    }
    let pending = '';
    let settled = false;
    const emit = chunk => {
      if (typeof onLine !== 'function') return;
      pending += chunk.toString('utf8');
      const lines = pending.split(/\r?\n/);
      pending = lines.pop() || '';
      for (const line of lines) if (line.trim()) onLine(line.trimEnd());
    };
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      try { child.kill(); } catch { /* already gone */ }
      reject(new Error(`${file} ${args.join(' ')} timed out after ${timeoutMs}ms`));
    }, timeoutMs);
    if (typeof timer.unref === 'function') timer.unref();
    child.stdout.on('data', emit);
    child.stderr.on('data', emit);
    child.on('error', error => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(new Error(`Could not run ${file}: ${error.message}`));
    });
    child.on('close', code => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (pending.trim() && typeof onLine === 'function') onLine(pending.trimEnd());
      resolve(code);
    });
  });
}

/**
 * The exact steps `install` would run, in order. Returned by `plan` and used
 * by `install`, so what the user is shown is what actually runs.
 */
function plan({ home, repo = DEFAULT_REPO, python = null, update = false, env = process.env } = {}) {
  const target = home ? expandHome(home, env) : defaultHome(env);
  const paths = venvPaths(target);
  const present = isCheckout(target);
  const steps = [];
  if (!present) {
    steps.push({
      id: 'clone',
      title: `Clone Freefall into ${target}`,
      file: 'git',
      args: ['clone', '--depth', '1', repo, target],
      cwd: path.dirname(target)
    });
  } else if (update) {
    steps.push({
      id: 'update',
      title: `Update the Freefall checkout in ${target}`,
      file: 'git',
      args: ['pull', '--ff-only'],
      cwd: target
    });
  }
  const interpreter = python ? { file: expandHome(python, env), args: [] } : null;
  steps.push({
    id: 'venv',
    title: `Create the virtualenv in ${paths.venv}`,
    file: interpreter ? interpreter.file : '<python3.11+>',
    args: [...(interpreter ? interpreter.args : []), '-m', 'venv', paths.venv],
    cwd: target,
    skipIf: 'the virtualenv already exists'
  });
  steps.push({
    id: 'pip',
    title: 'Upgrade pip inside the virtualenv',
    file: paths.python,
    args: ['-m', 'pip', 'install', '--upgrade', 'pip'],
    cwd: target
  });
  steps.push({
    id: 'freefall',
    title: 'Install Freefall into the virtualenv (editable)',
    file: paths.python,
    args: ['-m', 'pip', 'install', '-e', '.'],
    cwd: target
  });
  return { home: target, repo, present, update: Boolean(update), venv: paths.venv, steps };
}

/**
 * Install (or update) Freefall. Streams every step's output through `onLine`.
 * Returns `{ ok, home, version, steps, reason }`. `dryRun` prints the plan and
 * changes nothing, so it is safe to run anywhere, CI included.
 */
async function install({
  home,
  repo = DEFAULT_REPO,
  python = null,
  update = false,
  dryRun = false,
  onLine = null,
  env = process.env
} = {}) {
  const chosen = plan({ home, repo, python, update, env });
  const say = line => { if (typeof onLine === 'function') onLine(line); };
  const done = [];

  if (dryRun) {
    for (const step of chosen.steps) say(`${step.title}\n    ${step.file} ${step.args.join(' ')}`);
    return { ok: true, dryRun: true, home: chosen.home, steps: chosen.steps, version: null, reason: null };
  }

  const needsGit = chosen.steps.some(step => step.id === 'clone' || step.id === 'update');
  if (needsGit && !hasGit()) {
    return { ok: false, home: chosen.home, steps: done, version: null, reason: 'git was not found on PATH. Install Git, then run this again.' };
  }

  const interpreter = findPython(python, env);
  if (!interpreter) {
    return {
      ok: false,
      home: chosen.home,
      steps: done,
      version: null,
      reason: `Python ${MIN_PYTHON.join('.')}+ was not found. Install it, or pass --python <path>.`
    };
  }

  const paths = venvPaths(chosen.home);
  const childEnv = { ...process.env, PYTHONIOENCODING: 'utf-8', PYTHONUTF8: '1' };

  for (const step of chosen.steps) {
    let file = step.file;
    let args = step.args;
    if (step.id === 'venv') {
      if (isFile(paths.python)) { say(`Skipping: ${paths.venv} already exists.`); done.push({ ...step, skipped: true }); continue; }
      file = interpreter.file;
      args = [...interpreter.args, '-m', 'venv', paths.venv];
    }
    if (step.id === 'clone') fs.mkdirSync(path.dirname(chosen.home), { recursive: true });
    if (step.cwd && !isDir(step.cwd) && step.id !== 'clone') {
      return { ok: false, home: chosen.home, steps: done, version: null, reason: `Missing folder ${step.cwd}. The clone step did not finish.` };
    }
    say(`\n> ${step.title}`);
    const code = await runStep(file, args, { cwd: step.cwd, env: childEnv, onLine });
    done.push({ ...step, exitCode: code });
    if (code !== 0) {
      return { ok: false, home: chosen.home, steps: done, version: null, reason: `${step.title} failed (exit ${code}).` };
    }
  }

  // Verify with the same probe the rest of Danavam uses, so a "done" here
  // means `danavam freefall status` will agree.
  const adapter = require('./index');
  const info = adapter.probe({ ...env, DANAVAM_FREEFALL_HOME: chosen.home });
  if (!info.available) {
    return { ok: false, home: chosen.home, steps: done, version: info.version || null, reason: info.reason || 'Freefall is still not available after the install.' };
  }
  return { ok: true, home: chosen.home, steps: done, version: info.version || null, reason: null };
}

module.exports = {
  DEFAULT_REPO,
  MIN_PYTHON,
  defaultHome,
  expandHome,
  isCheckout,
  venvPaths,
  findPython,
  hasGit,
  plan,
  install,
  _internal: { parseVersion, versionAtLeast, runStep }
};
