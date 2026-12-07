/**
 * Runs the validation commands a project declares (lib/discovery.js) through
 * the shared executor, and classifies failures so the repair loop can give
 * the Developer agent focused evidence.
 *
 * Danavam never invents a validation command: if a project declares none,
 * validation reports "no commands" and verification must come from tests
 * the agents add, browser QA, or the QA agent's evidence review.
 */

const { redactText } = require('./redact');

const CLASSES = [
  ['missing-dependency', /Cannot find module|ERR_MODULE_NOT_FOUND|Module not found|ModuleNotFoundError|No module named|is not recognized as (?:an internal or external command|the name of a cmdlet)|command not found|could not determine executable to run|missing script:|ENOENT[^\n]*node_modules/i],
  ['syntax', /SyntaxError|Unexpected token|Parse error|ParseError|IndentationError|unterminated/i],
  ['type', /error TS\d{3,5}|TypeError: .* is not a function|type error|mypy: .*error|error: Type /i],
  ['lint', /\d+ problems? \(\d+ errors?|eslint|prettier|stylelint|ruff|flake8|✖ \d+ problems?/i],
  ['test-failure', /\bfail(?:ed|ing|ures?)?\b|AssertionError|assert\w*\(|Expected[\s\S]{0,80}Received|not ok \d+|✗|✕|Tests?:\s+\d+ failed/i],
  ['build', /Build failed|Failed to compile|ERROR in |error during build|Compilation failed|\[vite\]|webpack compiled with \d+ errors?/i],
  ['environment', /EADDRINUSE|EACCES|EPERM|ECONNREFUSED|out of memory|heap out of memory/i]
];

function classifyFailure({ stdout = '', stderr = '', timedOut = false, exitCode = null }) {
  if (timedOut) return 'timeout';
  const text = `${stderr}\n${stdout}`;
  for (const [name, re] of CLASSES) if (re.test(text)) return name;
  return exitCode === null ? 'error' : 'nonzero-exit';
}

/** The parts of a long output that explain a failure. */
function failureExcerpt({ stdout = '', stderr = '' }, maxChars = 6000) {
  const text = redactText(`${stderr}\n${stdout}`.replace(/\x1b\[[0-9;]*m/g, ''));
  const lines = text.split(/\r?\n/);
  const keep = new Set();
  lines.forEach((line, i) => {
    if (/error|fail|✖|✗|✕|not ok|assert|expected|received|exception|traceback|cannot|undefined|unexpected|warning: .*deprecated/i.test(line)) {
      for (let j = Math.max(0, i - 2); j <= Math.min(lines.length - 1, i + 6); j++) keep.add(j);
    }
  });
  let excerpt = keep.size
    ? [...keep].sort((a, b) => a - b).map((i, idx, arr) => (idx && i !== arr[idx - 1] + 1 ? '…\n' : '') + lines[i]).join('\n')
    : text;
  if (excerpt.length > maxChars) excerpt = excerpt.slice(0, maxChars / 3) + '\n…\n' + excerpt.slice(-(maxChars * 2) / 3);
  const tail = text.slice(-1500);
  return excerpt.includes(tail.trim().slice(-200)) ? excerpt : `${excerpt}\n…\n[last lines]\n${tail}`;
}

/**
 * Run validation commands one by one. Resolves
 * { ran, passed, failed, skipped, results: [{ id, kind, command, ok, exitCode, durationMs, failureClass, excerpt, logArtifact }] }
 */
async function runValidation({ executor, commands, task, workingDir, sessionId, label = 'validation', include = null, timeoutMs = 10 * 60 * 1000, env = { CI: '1', FORCE_COLOR: '0', NO_COLOR: '1' }, isCancelled = () => false }) {
  const results = [];
  for (const cmd of commands) {
    if (include && !include(cmd)) continue;
    if (isCancelled()) break;
    if (cmd.network && cmd.required === false && task?.read().options?.offline) {
      results.push({ ...cmd, ok: null, skipped: true, reason: 'offline' });
      continue;
    }
    const started = Date.now();
    task?.event('validation_start', { label, id: cmd.id, command: cmd.command }, { message: `Running ${cmd.command}` });
    let result;
    try {
      result = await executor.execute('system.exec', { command: cmd.command, timeout: timeoutMs }, { sessionId, workingDir, agent: 'validation', taskId: task?.id, env });
    } catch (error) {
      result = { stdout: '', stderr: error.message, exitCode: null, ok: false, blocked: Boolean(error.securityBlock || error.approvalDenied) };
    }
    const ok = result.ok === true && !result.timedOut;
    const couldNotVerify = Boolean(result.timedOut);
    const entry = {
      id: cmd.id,
      kind: cmd.kind,
      command: cmd.command,
      required: cmd.required !== false,
      ok,
      couldNotVerify,
      exitCode: result.exitCode ?? null,
      timedOut: Boolean(result.timedOut),
      durationMs: Date.now() - started,
      failureClass: ok ? null : classifyFailure(result),
      excerpt: ok ? null : failureExcerpt(result),
      logArtifact: null
    };
    if (task) {
      const name = `logs/${label}-${cmd.id}-${Date.now().toString(36)}.log`;
      entry.logArtifact = name;
      task.writeArtifact(name, redactText(`$ ${cmd.command}\n# exit ${result.exitCode} in ${entry.durationMs} ms${result.timedOut ? ' (timed out)' : ''}\n\n--- stdout ---\n${result.stdout || ''}\n--- stderr ---\n${result.stderr || ''}\n`));
      task.event('validation_end', { label, id: cmd.id, command: cmd.command, ok, exitCode: entry.exitCode, failureClass: entry.failureClass, durationMs: entry.durationMs, log: name }, { level: ok ? 'info' : 'warn', message: `${ok ? '✔' : '✖'} ${cmd.command}${ok ? '' : ' (' + entry.failureClass + ')'}` });
    }
    results.push(entry);
  }
  const ran = results.filter(r => !r.skipped);
  return {
    ran: ran.length,
    passed: ran.filter(r => r.ok).length,
    failed: ran.filter(r => !r.ok && r.required).length,
    skipped: results.filter(r => r.skipped).length,
    results
  };
}

/**
 * Compare a run with the baseline taken before Danavam changed anything:
 * regressions (passed before, fail now) and pre-existing failures.
 */
function compareWithBaseline(baseline, current) {
  const before = new Map((baseline?.results || []).map(r => [r.id, r]));
  const regressions = [];
  const stillFailing = [];
  const fixed = [];
  for (const r of current.results) {
    if (r.skipped || !r.required) continue;
    const b = before.get(r.id);
    if (!r.ok && (!b || b.ok)) regressions.push(r);
    else if (!r.ok && b && !b.ok) stillFailing.push(r);
    else if (r.ok && b && !b.ok) fixed.push(r);
  }
  return { regressions, stillFailing, fixed, allRequiredPass: current.results.every(r => r.skipped || !r.required || r.ok) };
}

module.exports = { runValidation, classifyFailure, failureExcerpt, compareWithBaseline };
