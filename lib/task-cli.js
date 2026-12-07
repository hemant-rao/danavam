/**
 * CLI commands for autonomous engineering tasks:
 *
 *   danavam task run|list|status|logs|resume|pause|cancel|retry|approvals|approve|reject|report|recover
 *   danavam qa      browser QA of a project (no AI needed)
 *   danavam agents  the agent roles, their permissions and models
 *   danavam center  the local Command Center dashboard (+ scheduler)
 *   danavam schedule add|list|remove|enable|disable|run
 *
 * Registered by bin/cli.js; existing commands are unchanged.
 */

const fs = require('fs');
const path = require('path');
const readline = require('readline');
const { spawn } = require('child_process');
const chalk = require('chalk').default || require('chalk');

const paths = require('./paths');
const experience = require('./experience');
const { TaskStore, STATES, TERMINAL, ACTIVE } = require('./task-store');
const { CATEGORIES } = require('./approvals');
const { ROLES, agentModelRefs } = require('./agents');
const { PROVIDERS, parseModelRef } = require('./llm');
const { duration } = require('./report');
const { cleanupRecordedProcesses } = require('./process-utils');

const CLI_PATH = path.join(__dirname, '..', 'bin', 'cli.js');

// Replaced by the CLI's own DanavamError in register(), so messages print cleanly.
let CliError = class CliError extends Error {};

function getStore() {
  return new TaskStore({ root: paths.tasksDir() });
}

function openTask(ref) {
  const task = getStore().resolve(ref);
  if (!task) throw new CliError(`No task "${ref}". List them with: danavam task list`);
  return task;
}

const stateColor = s => ({ COMPLETED: chalk.green, FAILED: chalk.red, CANCELLED: chalk.gray, PAUSED: chalk.yellow, APPROVAL_REQUIRED: chalk.magenta, RUNNING: chalk.cyan, VERIFYING: chalk.cyan, PLANNING: chalk.blue, RECOVERING: chalk.yellow, QUEUED: chalk.white }[s] || chalk.white)(s);

function time(ts) {
  try { return new Date(ts).toLocaleTimeString(); } catch { return ts; }
}

/** One event as a terminal line, or null for noise. */
function formatEvent(e, { verbose = false } = {}) {
  const who = e.agent ? chalk.cyan(`[${e.agent}] `) : '';
  const d = e.data || {};
  switch (e.type) {
    case 'state': return chalk.bold(`● ${d.from} → ${stateColor(d.to)}`) + (d.reason ? chalk.gray(`  ${d.reason}`) : '');
    case 'agent_start': return who + chalk.gray('started');
    case 'agent_resume': return who + chalk.yellow(e.message || 'resumed');
    case 'agent_end': return who + (d.finished ? chalk.gray(`finished (${d.turns} turns, ${d.toolCalls} tool calls)`) : chalk.yellow(e.message));
    case 'agent_turn': return verbose && d.text ? who + chalk.white(String(d.text).replace(/\s+/g, ' ').slice(0, 200)) : null;
    case 'tool_start': {
      const a = d.args || {};
      const detail = a.command || a.path || a.url || a.selector || a.searchText || a.action || a.device || '';
      return who + chalk.gray('→ ') + d.tool + (detail ? chalk.gray(' ' + String(detail).slice(0, 120)) : '');
    }
    case 'tool_end': return d.ok ? null : who + chalk.yellow(`  ✖ ${d.tool} ${d.kind}: ${String(d.error || '').slice(0, 200)}`);
    case 'validation_end': return (d.ok ? chalk.green('  ✔ ') : chalk.red('  ✖ ')) + d.command + (d.ok ? '' : chalk.red(` (${d.failureClass})`)) + chalk.gray(` ${duration(d.durationMs)}`);
    case 'approval_request': return chalk.bgRed.white.bold(' APPROVAL NEEDED ') + ' ' + chalk.red(`${d.label}: ${d.summary}`) + chalk.gray(`\n   approve: danavam task approve ${e.taskId.slice(-6)} ${d.id}   reject: danavam task reject ${e.taskId.slice(-6)} ${d.id}`);
    case 'approval_decision': return (d.status === 'approved' ? chalk.green('  ✔ approved ') : chalk.yellow(`  ⛔ ${d.status} `)) + chalk.gray(`${d.label}: ${String(d.summary).slice(0, 120)}`);
    case 'llm_error': return who + chalk.yellow(`model error (${d.errorClass}${d.status ? ' ' + d.status : ''}) on ${d.provider}:${d.model} — ${String(d.message).slice(0, 160)}`);
    case 'llm_call': return null;
    case 'checkpoint': return d.status === 'done' ? chalk.gray(`  ✓ ${d.step}${d.summary ? ' — ' + String(d.summary).slice(0, 100) : ''}`) : chalk.yellow(`  ! ${d.step} ${d.status}`);
    case 'created': return null;
    default: return e.message ? who + (e.level === 'warn' || e.level === 'error' ? chalk.yellow(e.message) : e.message) : (verbose ? who + chalk.gray(e.type) : null);
  }
}

/** Two-step terminal approval (a red alert, then a final confirmation). */
function terminalPrompt(info) {
  return new Promise(resolve => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stderr });
    const ask = q => new Promise(r => rl.question(q, a => r(String(a).trim().toLowerCase())));
    (async () => {
      process.stderr.write('\n' + chalk.bgRed.white.bold(' 🔴 APPROVAL NEEDED ') + ' ' + chalk.red.bold(`[${info.risk}] ${info.label}`) + '\n');
      process.stderr.write(chalk.white(`   ${info.summary}`) + chalk.gray(`${info.agent ? `\n   requested by the ${info.agent} agent` : ''}${info.cwd ? ` in ${info.cwd}` : ''}`) + '\n');
      const first = await ask(chalk.yellow('   Allow this? Type "yes" to continue, anything else refuses: '));
      if (first !== 'yes' && first !== 'y') return false;
      const second = await ask(chalk.red.bold('   FINAL CONFIRMATION — really allow it? (yes/no): '));
      return second === 'yes' || second === 'y';
    })().then(answer => { rl.close(); resolve(answer); }, () => { rl.close(); resolve(false); });
  });
}

function parseAllow(values) {
  const list = [].concat(values || []).flatMap(v => String(v).split(',')).map(v => v.trim()).filter(Boolean);
  for (const c of list) {
    if (!CATEGORIES[c] || c === 'plan') throw new CliError(`Unknown approval category "${c}". Use: ${Object.keys(CATEGORIES).filter(k => k !== 'plan').join(', ')}`);
  }
  return list;
}

function parseModelFor(values) {
  const out = {};
  for (const v of [].concat(values || [])) {
    const [agent, ref] = String(v).split('=');
    if (!ROLES[agent] || !ref) throw new CliError(`--model-for expects agent=provider:model with agent one of: ${Object.keys(ROLES).join(', ')}`);
    if (!parseModelRef(ref)) throw new CliError(`Unknown model reference "${ref}". Use provider:model, provider one of: ${Object.keys(PROVIDERS).join(', ')}`);
    out[agent] = ref;
  }
  return out;
}

function positiveInt(value, name) {
  if (value === undefined) return undefined;
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) throw new CliError(`${name} must be a positive number`);
  return n;
}

/** Human-readable `danavam improve` report. */
function printImprove(report, { applied = 0 } = {}) {
  const pct = report.totalCalls ? Math.round((report.failedCalls / report.totalCalls) * 100) : 0;
  console.log(chalk.cyan.bold(`\n🧪 Danavam experience — last ${report.days} day(s)\n`));
  console.log(`  ${report.totalCalls} tool calls · ${report.failedCalls} failed (${pct}%) · ${report.cancelled} cancelled`);
  const tabs = report.tabs;
  console.log(`  browser tabs: ${tabs.opened} opened · ${tabs.reused} reused · ${tabs.closed} closed · ${tabs.popupsClosed} pop-ups closed`);
  console.log(`  feedback notes: ${report.feedback.length}`);

  const tools = Object.entries(report.tools)
    .sort((a, b) => b[1].calls - a[1].calls)
    .slice(0, 6);
  if (tools.length) {
    console.log(chalk.bold('\nTools'));
    for (const [name, tool] of tools) {
      const avg = tool.avgMs >= 1000 ? `${(tool.avgMs / 1000).toFixed(1)} s` : `${tool.avgMs} ms`;
      console.log(`  ${name.padEnd(22)} ${String(tool.calls).padStart(3)} calls · ${tool.failed} failed · avg ${avg}`);
    }
  }

  console.log(chalk.bold('\nSuggestions'));
  for (const item of report.suggestions) {
    console.log(`  ${chalk.yellow('[' + item.priority + ']')} ${item.text}`);
  }

  if (report.lessons.length) {
    console.log(chalk.bold('\nLessons the agent follows'));
    for (const lesson of report.lessons) console.log(chalk.gray('  - ' + lesson.text));
  }
  if (applied) console.log(chalk.green(`\n✔ Saved ${applied} suggestion(s) as lessons. The next run uses them.`));
  console.log(chalk.gray(`\nSaved in ${experience.dir()} (local only: no prompts, page text or secrets).`));
  console.log(chalk.gray('  danavam improve --feedback "..."   record what worked or did not work'));
  console.log(chalk.gray('  danavam improve --apply            keep the best suggestions as lessons'));
  console.log(chalk.gray('  danavam improve --build            let the engineering team implement the top one'));
  console.log(chalk.gray('  danavam improve --auto             keep improving on a schedule (weekly)'));
  console.log(chalk.gray('  danavam improve --off              stop the schedule\n'));
}

/** Start a detached worker process for a task (survives this terminal). */
/**
 * Start a detached worker for a task. `expectState` (for a task that was
 * just queued) makes the worker stop if the task was paused or cancelled
 * before it got going, instead of running it anyway.
 */
function spawnWorker(task, { expectState = null } = {}) {
  const logFile = path.join(task.dir, 'worker.log');
  const out = fs.openSync(logFile, 'a');
  const args = [CLI_PATH, 'task', 'resume', task.id, '--worker'];
  if (expectState) args.push('--expect-state', expectState);
  const child = spawn(process.execPath, args, {
    detached: true,
    stdio: ['ignore', out, out],
    windowsHide: true,
    env: { ...process.env, DANAVAM_TASK_WORKER: '1' }
  });
  child.unref();
  fs.closeSync(out);
  return { pid: child.pid, logFile };
}

/** Run a task in this process, printing its progress. */
async function runForeground(task, { verbose = false, json = false } = {}) {
  const { TaskRunner } = require('./orchestrator');
  const interactive = process.stdin.isTTY && process.stderr.isTTY && !process.env.DANAVAM_TASK_WORKER;
  const options = task.read().options || {};
  if (interactive && (!options.approvalPolicy || options.approvalPolicy === 'queue') && !options.unattended) {
    task.update(t => { t.options.approvalPolicy = 'interactive'; return t; });
  }
  if (!json) {
    task.on('event', e => {
      const line = formatEvent(e, { verbose });
      if (line) console.log(chalk.gray(time(e.ts) + ' ') + line);
    });
  }
  let interrupts = 0;
  const onSigint = () => {
    interrupts++;
    if (interrupts === 1) {
      console.error(chalk.yellow('\n⏸  Pausing at the next safe point… (Ctrl+C again to stop immediately; resume with: danavam task resume ' + task.id.slice(-6) + ')'));
      task.requestControl('pause', 'terminal');
    } else {
      process.exit(130);
    }
  };
  process.on('SIGINT', onSigint);
  try {
    const runner = new TaskRunner({ store: getStore(), task, prompt: interactive ? terminalPrompt : null });
    const final = await runner.run();
    if (json) console.log(JSON.stringify(summaryOf(final), null, 2));
    else printFinal(task, final);
    if (final.state !== STATES.COMPLETED && final.state !== STATES.PAUSED) process.exitCode = 1;
    return final;
  } finally {
    process.removeListener('SIGINT', onSigint);
  }
}

function summaryOf(t) {
  return { id: t.id, state: t.state, verdict: t.result?.verdict || null, reasons: t.result?.reasons || (t.error ? [t.error.message] : []), usage: t.usage, report: path.join(paths.tasksDir(), t.id, 'artifacts', 'report.md') };
}

function printFinal(task, t) {
  console.log();
  console.log(chalk.bold(`Task ${t.id}: `) + stateColor(t.state) + (t.result?.verdict ? chalk.gray(` (${t.result.verdict})`) : ''));
  for (const r of t.result?.reasons || []) console.log(chalk.yellow('  • ' + r));
  if (t.error) console.log(chalk.red('  ' + t.error.message));
  const report = task.artifactPath('report.md');
  if (fs.existsSync(report)) console.log(chalk.gray('  Report: ') + report);
  if (t.state === STATES.PAUSED) console.log(chalk.gray(`  Resume with: danavam task resume ${t.id.slice(-6)}`));
}

function printStatus(task) {
  const t = task.read();
  const owner = task.liveOwner();
  console.log(chalk.bold(t.title));
  console.log(`  id        ${t.id}`);
  console.log(`  state     ${stateColor(t.state)}${t.phase ? chalk.gray('  phase ' + t.phase) : ''}${owner ? chalk.gray(`  (running in pid ${owner.pid})`) : ACTIVE.has(t.state) ? chalk.yellow('  (no live process — interrupted; resume it)') : ''}`);
  console.log(`  project   ${t.workingDir}`);
  console.log(`  created   ${t.createdAt}`);
  console.log(`  usage     ${t.usage.llmCalls} model calls, ${t.usage.promptTokens + t.usage.completionTokens} tokens, ${t.usage.toolCalls} tool calls`);
  const cps = Object.entries(t.checkpoints || {});
  if (cps.length) {
    console.log('  steps');
    for (const [id, cp] of cps) console.log(`    ${cp.status === 'done' ? chalk.green('✓') : cp.status === 'running' ? chalk.cyan('…') : chalk.yellow('!')} ${id}${cp.summary ? chalk.gray(' — ' + String(cp.summary).slice(0, 90)) : ''}`);
  }
  const pending = task.listApprovals({ status: 'pending' });
  if (pending.length) {
    console.log(chalk.magenta('  pending approvals'));
    for (const a of pending) console.log(`    ${a.id}  ${chalk.red(a.label)}: ${String(a.summary).slice(0, 120)}`);
  }
  if (t.result?.verdict) console.log(`  verdict   ${t.result.verdict}${(t.result.reasons || []).length ? chalk.yellow(' — ' + t.result.reasons.join('; ')) : ''}`);
  if (t.error) console.log(chalk.red(`  error     ${t.error.message}`));
}

function resetForRetry(task) {
  task.update(t => {
    t.checkpoints = {};
    t.result = null;
    t.error = null;
    t.phase = null;
    t.retries = (t.retries || 0) + 1;
    return t;
  });
  try { fs.rmSync(task.conversationsDir, { recursive: true, force: true }); } catch { /* none */ }
  task.transition(STATES.QUEUED, 'retry');
}

function register(program, { examples = (lines) => '\nExamples:\n' + lines.map(l => '  ' + l).join('\n') + '\n', DanavamError = null } = {}) {
  if (DanavamError) CliError = DanavamError;
  const task = program
    .command('task')
    .description('🧠 Autonomous engineering tasks: plan, implement, test, browser-check and review a change')
    .addHelpText('after', examples([
      'danavam task run "add a dark-mode toggle to the settings page"',
      'danavam task run "fix the failing tests" -d ./my-app --effort low',
      'danavam task run "add /health endpoint" --auto-approve      # approve risky actions automatically',
      'danavam task run "add /health endpoint" --detach            # keeps running in the background',
      'danavam task list',
      'danavam task logs 3f528e --follow',
      'danavam task approve 3f528e',
      'danavam task resume 3f528e',
      'danavam task report 3f528e'
    ]) + `
Tasks are saved in ~/.danavam/tasks and survive crashes and reboots (resume them).
Deletes, git push, publishing, deploys, destructive database commands and
credential changes normally need your approval. --auto-approve allows them
automatically (each one is recorded); --unattended refuses them.
`);

  task.command('run')
    .description('Start a task in a project folder')
    .argument('<objective...>', 'What you want done')
    .option('-d, --dir <path>', 'Project folder (default: current folder)')
    .option('-p, --provider <id>', 'Provider: ' + Object.keys(PROVIDERS).join(', '))
    .option('-m, --model <id>', 'Model for every agent')
    .option('--model-for <agent=provider:model...>', 'Model for one agent, e.g. reviewer=openai:gpt-4o')
    .option('--vision-model <provider:model>', 'Model for screenshot review (must accept images)')
    .option('--effort <level>', 'low | medium | high (more agents and reviews)', 'medium')
    .option('--approve-plan', 'Ask for approval of the plan before any file changes')
    .option('--allow <categories...>', 'Pre-approve categories for this task: ' + Object.keys(CATEGORIES).filter(k => k !== 'plan').join(', '))
    .option('--auto-approve', 'Approve every risky action automatically (each approval is recorded)')
    .option('--unattended', 'Refuse every action that needs approval (for scheduled/CI runs)')
    .option('--detach', 'Run in the background; follow with `danavam task logs <id> -f`')
    .option('--no-browser', 'Skip browser QA')
    .option('--browser', 'Require browser QA')
    .option('--no-vision', 'Skip the screenshot review by a vision model')
    .option('--no-docs', 'Skip the documentation agent')
    .option('--headed', 'Show the QA browser window')
    .option('--no-fix-preexisting', 'Do not try to fix checks that were already failing before the task')
    .option('--max-minutes <n>', 'Time budget (default 60)')
    .option('--max-tool-calls <n>', 'Tool-call budget (default 250)')
    .option('--max-repairs <n>', 'Auto-repair attempts (default 3)')
    .option('-v, --verbose', 'Show the agents\' messages')
    .option('--json', 'Print the final result as JSON')
    .action(async (objectiveParts, opts) => {
      const objective = objectiveParts.join(' ').trim();
      const workingDir = path.resolve(opts.dir || process.cwd());
      if (!fs.existsSync(workingDir) || !fs.statSync(workingDir).isDirectory()) throw new CliError('Not a folder: ' + workingDir);
      if (opts.provider && !PROVIDERS[opts.provider]) throw new CliError('Unknown provider. Use: ' + Object.keys(PROVIDERS).join(', '));
      if (!['low', 'medium', 'high'].includes(opts.effort)) throw new CliError('--effort must be low, medium or high');
      if (opts.unattended && opts.approvePlan) throw new CliError('--unattended cannot wait for plan approval; drop one of them');
      if (opts.unattended && opts.autoApprove) throw new CliError('--unattended refuses approvals and --auto-approve allows them; pick one');
      if (opts.autoApprove && opts.approvePlan) throw new CliError('--approve-plan waits for you, so it cannot be combined with --auto-approve');
      const budgets = {};
      const minutes = positiveInt(opts.maxMinutes, '--max-minutes');
      if (minutes) budgets.maxDurationMs = minutes * 60 * 1000;
      const calls = positiveInt(opts.maxToolCalls, '--max-tool-calls');
      if (calls) budgets.maxToolCalls = calls;
      if (opts.maxRepairs !== undefined) {
        const n = Number(opts.maxRepairs);
        if (!Number.isInteger(n) || n < 0 || n > 10) throw new CliError('--max-repairs must be 0-10');
        budgets.maxRepairAttempts = n;
      }
      const options = {
        provider: opts.provider || null,
        model: opts.model || null,
        models: parseModelFor(opts.modelFor),
        visionModel: opts.visionModel || null,
        effort: opts.effort,
        approvePlan: Boolean(opts.approvePlan),
        allow: parseAllow(opts.allow),
        approvalPolicy: opts.unattended ? 'deny' : opts.autoApprove ? 'auto' : 'queue',
        autoApprove: Boolean(opts.autoApprove),
        unattended: Boolean(opts.unattended),
        browser: opts.browser === true ? true : opts.browser === false ? false : null,
        vision: opts.vision !== false,
        docs: opts.docs !== false,
        headless: !opts.headed,
        fixPreexisting: opts.fixPreexisting !== false,
        budgets
      };
      const handle = getStore().create({ objective, workingDir, options, source: 'cli' });
      if (opts.autoApprove && !opts.json) {
        console.log(chalk.yellow('⚠️  Auto-approve is on: risky actions will run without asking.'));
        console.log(chalk.gray('    Every automatic approval is recorded in the task timeline.'));
      }
      if (opts.detach) {
        const worker = spawnWorker(handle, { expectState: STATES.QUEUED });
        if (opts.json) console.log(JSON.stringify({ id: handle.id, pid: worker.pid, log: worker.logFile }));
        else {
          console.log(chalk.green('▶ Task started in the background: ') + chalk.bold(handle.id));
          console.log(chalk.gray(`  follow:  danavam task logs ${handle.id.slice(-6)} -f\n  status:  danavam task status ${handle.id.slice(-6)}\n  stop:    danavam task cancel ${handle.id.slice(-6)}`));
        }
        return;
      }
      if (!opts.json) console.log(chalk.cyan.bold('🧠 Danavam task ') + chalk.bold(handle.id) + chalk.gray(` in ${workingDir}`));
      await runForeground(handle, { verbose: opts.verbose, json: opts.json });
    });

  task.command('list')
    .description('List tasks (newest first)')
    .option('-s, --status <states>', 'Filter by state, e.g. FAILED or RUNNING,PAUSED')
    .option('--since <date>', 'Created on or after this date')
    .option('--text <text>', 'Search titles and objectives')
    .option('-n, --limit <n>', 'How many', '20')
    .option('--json', 'JSON output')
    .action(opts => {
      const store = getStore();
      const list = store.list({ status: opts.status, since: opts.since, text: opts.text, limit: Number(opts.limit) || 20 });
      if (opts.json) return console.log(JSON.stringify(list, null, 2));
      if (!list.length) return console.log(chalk.gray('No tasks yet. Start one with: danavam task run "what you want done"'));
      for (const t of list) {
        const live = ACTIVE.has(t.state) && !store.open(t.id).liveOwner() ? chalk.yellow(' (interrupted)') : '';
        console.log(`${chalk.gray(t.id)}  ${stateColor(t.state).padEnd(28)} ${t.title.slice(0, 70)}${live}`);
      }
    });

  task.command('status').description('Show a task').argument('<id>', 'Task id (or its last 6 characters)').option('--json', 'JSON output')
    .action((id, opts) => {
      const handle = openTask(id);
      if (opts.json) return console.log(JSON.stringify({ ...handle.read(), liveOwner: handle.liveOwner(), approvals: handle.listApprovals() }, null, 2));
      printStatus(handle);
    });

  task.command('logs').description('Show a task\'s event timeline').argument('<id>', 'Task id')
    .option('-f, --follow', 'Keep printing new events')
    .option('--agent <id>', 'Only this agent')
    .option('--type <types>', 'Only these event types (comma list)')
    .option('-v, --verbose', 'Include agent messages')
    .option('--json', 'Raw JSON lines')
    .action(async (id, opts) => {
      const handle = openTask(id);
      let last = 0;
      const print = () => {
        for (const e of handle.events({ after: last, agent: opts.agent, type: opts.type })) {
          last = Math.max(last, e.seq || 0);
          if (opts.json) { console.log(JSON.stringify(e)); continue; }
          const line = formatEvent(e, { verbose: opts.verbose });
          if (line) console.log(chalk.gray(time(e.ts) + ' ') + line);
        }
      };
      print();
      if (!opts.follow) return;
      await new Promise(resolve => {
        const timer = setInterval(() => {
          print();
          const t = handle.read();
          if (TERMINAL.has(t.state) || (t.state === STATES.PAUSED && !handle.liveOwner())) {
            clearInterval(timer);
            console.log(chalk.bold('Task ' + stateColor(t.state)));
            resolve();
          }
        }, 700);
        process.once('SIGINT', () => { clearInterval(timer); resolve(); });
      });
    });

  task.command('resume').description('Resume a paused or interrupted task').argument('<id>', 'Task id')
    .option('--detach', 'Resume in the background')
    .option('--worker', 'Internal: run as a background worker')
    .option('--expect-state <state>', 'Internal: only start if the task is still in this state')
    .option('-v, --verbose', 'Show agent messages')
    .action(async (id, opts) => {
      const handle = openTask(id);
      const t = handle.read();
      if (opts.expectState && t.state !== opts.expectState) {
        return console.log(`Task is ${t.state}, not ${opts.expectState}: it was paused or cancelled before this worker started. Not starting.`);
      }
      if (TERMINAL.has(t.state)) throw new CliError(`Task is ${t.state}. Start it again with: danavam task retry ${handle.id.slice(-6)}`);
      const owner = handle.liveOwner();
      if (owner) throw new CliError(`Task is already running (pid ${owner.pid}).`);
      if (opts.detach) {
        const worker = spawnWorker(handle);
        return console.log(chalk.green('▶ Resumed in the background') + chalk.gray(` (pid ${worker.pid}). Follow: danavam task logs ${handle.id.slice(-6)} -f`));
      }
      await runForeground(handle, { verbose: opts.verbose });
    });

  task.command('pause').description('Pause a running task at the next safe point').argument('<id>', 'Task id')
    .action(id => {
      const handle = openTask(id);
      const t = handle.read();
      if (TERMINAL.has(t.state) || t.state === STATES.PAUSED) throw new CliError(`Task is already ${t.state}.`);
      if (handle.liveOwner()) {
        handle.requestControl('pause', 'cli');
        return console.log(chalk.yellow('⏸  Pause requested; the task stops at the next safe point.'));
      }
      handle.transition(STATES.PAUSED, 'paused while not running');
      console.log(chalk.yellow('⏸  Paused.'));
    });

  task.command('cancel').description('Cancel a task (running commands and its app are stopped)').argument('<id>', 'Task id')
    .action(async id => {
      const handle = openTask(id);
      const t = handle.read();
      if (TERMINAL.has(t.state)) throw new CliError(`Task is already ${t.state}.`);
      if (handle.liveOwner()) {
        handle.requestControl('cancel', 'cli');
        return console.log(chalk.yellow('⏹  Cancel requested; the task stops within seconds.'));
      }
      const leftovers = await cleanupRecordedProcesses(t.processes);
      for (const p of leftovers) if (p.action !== 'not-ours') handle.markProcessEnded(p.pid, { cleanup: p.action });
      handle.transition(STATES.CANCELLED, 'cancelled by cli');
      console.log(chalk.yellow('⏹  Cancelled.') + (leftovers.some(p => p.action === 'stopped') ? chalk.gray(` Stopped ${leftovers.filter(p => p.action === 'stopped').length} leftover process(es).`) : ''));
    });

  task.command('retry').description('Run a finished, failed or cancelled task again').argument('<id>', 'Task id')
    .option('--detach', 'Run in the background')
    .action(async (id, opts) => {
      const handle = openTask(id);
      const t = handle.read();
      if (!TERMINAL.has(t.state)) throw new CliError(`Task is ${t.state}; resume it instead: danavam task resume ${handle.id.slice(-6)}`);
      resetForRetry(handle);
      if (opts.detach) {
        spawnWorker(handle, { expectState: STATES.QUEUED });
        return console.log(chalk.green('▶ Retrying in the background.'));
      }
      await runForeground(handle, {});
    });

  task.command('approvals').description('List approval requests').argument('[id]', 'Task id (default: every task with pending requests)')
    .option('--all', 'Include decided requests')
    .action((id, opts) => {
      const handles = id ? [openTask(id)] : getStore().ids().map(x => getStore().open(x)).filter(Boolean);
      let shown = 0;
      for (const h of handles) {
        for (const a of h.listApprovals(opts.all ? {} : { status: 'pending' })) {
          shown++;
          console.log(`${chalk.gray(h.id)}  ${a.id}  ${a.status === 'pending' ? chalk.magenta('pending') : a.status}  ${chalk.red(a.label)}: ${String(a.summary).slice(0, 140)}`);
        }
      }
      if (!shown) console.log(chalk.gray('No ' + (opts.all ? '' : 'pending ') + 'approval requests.'));
    });

  const decide = approved => async (id, approvalId, opts) => {
    const handle = openTask(id);
    let target = approvalId;
    if (!target) {
      const pending = handle.listApprovals({ status: 'pending' });
      if (pending.length !== 1) throw new CliError(pending.length ? `Several requests are pending; name one: ${pending.map(a => a.id).join(', ')}` : 'No pending approval request for this task.');
      target = pending[0].id;
    }
    const request = handle.listApprovals().find(a => a.id === target);
    if (!request) throw new CliError('No approval request ' + target);
    if (approved && !opts.yes) {
      const ok = await terminalPrompt(request);
      if (!ok) return console.log(chalk.gray('Not approved.'));
    }
    handle.decideApproval(target, approved, 'cli', opts.note || '');
    console.log(approved ? chalk.green(`✔ Approved: ${request.label}`) : chalk.yellow(`⛔ Rejected: ${request.label}`));
  };
  task.command('approve').description('Approve a pending request (asks twice)').argument('<id>', 'Task id').argument('[approvalId]', 'Request id (default: the only pending one)')
    .option('--note <text>', 'Note for the log').option('-y, --yes', 'Skip the confirmation prompts').action(decide(true));
  task.command('reject').description('Reject a pending request').argument('<id>', 'Task id').argument('[approvalId]', 'Request id')
    .option('--note <text>', 'Note for the log').action(decide(false));

  task.command('report').description('Print a task\'s report').argument('<id>', 'Task id').option('--json', 'JSON report')
    .action((id, opts) => {
      const handle = openTask(id);
      const file = handle.artifactPath(opts.json ? 'report.json' : 'report.md');
      if (!fs.existsSync(file)) {
        const { buildReport } = require('./report');
        const r = buildReport({ task: handle.read(), events: handle.events({ limit: 5000 }), artifacts: handle.listArtifacts() });
        return console.log(opts.json ? JSON.stringify(r.json, null, 2) : r.markdown);
      }
      console.log(fs.readFileSync(file, 'utf8'));
    });

  task.command('recover').description('Find tasks interrupted by a crash or reboot (and resume them)')
    .option('--resume', 'Resume every interrupted task in the background')
    .action(opts => {
      const store = getStore();
      const list = store.interrupted();
      if (!list.length) return console.log(chalk.green('No interrupted tasks.'));
      for (const t of list) {
        console.log(`${chalk.gray(t.id)}  ${stateColor(t.state)}  ${t.title.slice(0, 70)}`);
        if (opts.resume) {
          const w = spawnWorker(store.open(t.id));
          console.log(chalk.green(`   ▶ resumed (pid ${w.pid})`));
        }
      }
      if (!opts.resume) console.log(chalk.gray('\nResume one with: danavam task resume <id>   or all with: danavam task recover --resume'));
    });

  // C042: Task store cleanup with retention
  task.command('clean').description('Clean up old task data (retention)')
    .option('--older-than <days>', 'Delete tasks older than N days (default 30)', '30')
    .option('--status <states>', 'Only clean tasks in these states (comma list, default: COMPLETED,FAILED,CANCELLED)', 'COMPLETED,FAILED,CANCELLED')
    .option('--dry-run', 'Show what would be deleted without deleting')
    .option('--json', 'JSON output')
    .action(async (opts) => {
      const store = getStore();
      const olderThanMs = Number(opts.olderThan) * 24 * 60 * 60 * 1000;
      if (!Number.isFinite(olderThanMs) || olderThanMs < 0) throw new CliError('--older-than must be a positive number');
      const allowedStates = new Set(String(opts.status).toUpperCase().split(',').map(s => s.trim()).filter(Boolean));
      const cutoff = Date.now() - olderThanMs;
      const tasks = store.ids().map(id => {
        const handle = store.open(id);
        if (!handle || !handle.exists()) return null;
        try { return handle.read(); } catch { return null; }
      }).filter(Boolean);
      const toDelete = tasks.filter(t => {
        if (allowedStates.size && !allowedStates.has(t.state)) return false;
        const created = Date.parse(t.createdAt);
        return Number.isFinite(created) && created < cutoff;
      });
      if (opts.dryRun || opts.json) {
        const out = toDelete.map(t => ({ id: t.id, title: t.title, state: t.state, createdAt: t.createdAt }));
        if (opts.json) return console.log(JSON.stringify({ wouldDelete: out.length, tasks: out }, null, 2));
        if (!out.length) return console.log(chalk.green('Nothing to clean.'));
        console.log(chalk.yellow(`Would delete ${out.length} task(s) older than ${opts.olderThan} day(s) with state(s): ${Array.from(allowedStates).join(', ')}`));
        for (const t of out) console.log(`  ${chalk.gray(t.id)}  ${stateColor(t.state)}  ${t.title.slice(0, 70)}  ${t.createdAt}`);
        return;
      }
      let deleted = 0;
      for (const t of toDelete) {
        try {
          const handle = store.open(t.id);
          const dir = handle.dir;
          // Remove the task directory recursively
          fs.rmSync(dir, { recursive: true, force: true });
          deleted++;
        } catch (error) {
          console.error(chalk.red(`Failed to delete ${t.id}: ${error.message}`));
        }
      }
      console.log(chalk.green(`✔ Cleaned ${deleted} task(s) older than ${opts.olderThan} day(s).`));
    });

  program.command('agents')
    .description('🧑‍💻 The agent roles of a task: what each may do and which model it uses')
    .option('--json', 'JSON output')
    .action(opts => {
      const models = agentModelRefs();
      const rows = Object.values(ROLES).map(r => ({ id: r.id, name: r.name, purpose: r.purpose, permissions: r.permissions, commands: r.commandPolicy, mutates: r.mutating, effort: r.effort, model: models[r.id] || 'default' }));
      if (opts.json) return console.log(JSON.stringify(rows, null, 2));
      for (const r of rows) {
        console.log(chalk.bold(r.name.padEnd(26)) + chalk.gray(` ${r.id.padEnd(12)} from effort ${r.effort.padEnd(7)} `) + (r.mutates ? chalk.yellow('changes files') : chalk.green('read-only')));
        console.log(chalk.gray(`   ${r.purpose}  tools: ${r.permissions.join(', ') || 'none'}; commands: ${r.commands}; model: ${r.model}`));
      }
      console.log(chalk.gray(`\nPer-agent models: ${paths.agentsConfigFile()} → { "models": { "reviewer": "openai:gpt-4o" } } or --model-for reviewer=openai:gpt-4o`));
    });

  program.command('qa')
    .description('🌐 Browser QA of a web project: start it, load its pages, check console, network and mobile layout, take screenshots')
    .argument('[dir]', 'Project folder', '.')
    .option('--route <paths...>', 'Routes to check (default: discovered)')
    .option('--headed', 'Show the browser')
    .option('--json', 'JSON output')
    .action(async (dir, opts) => {
      const result = await require('./qa-cli').runQaCommand({ dir: path.resolve(dir), routes: opts.route, headless: !opts.headed });
      if (opts.json) console.log(JSON.stringify(result.report, null, 2));
      else require('./qa-cli').printQa(result);
      if (!result.report.passed) process.exitCode = 1;
    });

  program.command('center')
    .description('🖥  Command Center: a local dashboard of your tasks, approvals and schedules')
    .option('--port <n>', 'Port (default 7861)', '7861')
    .option('--no-open', 'Do not open the browser')
    .option('--no-scheduler', 'Do not run schedules from this process')
    .action(async opts => {
      const { startCommandCenter } = require('./command-center');
      await startCommandCenter({ port: Number(opts.port), open: opts.open !== false, scheduler: opts.scheduler !== false, spawnWorker });
    });

  program.command('improve')
    .description('🧪 See what Danavam learned from your use and turn it into better behaviour')
    .option('--days <n>', 'Days to look back (default 30)', '30')
    .option('--json', 'JSON output')
    .option('--feedback <text>', 'Record what worked or did not work; it becomes a lesson for later runs')
    .option('--rating <1-5>', 'Optional rating for --feedback')
    .option('--apply', 'Turn the strongest suggestions into lessons the agent follows')
    .option('--build', 'Start an autonomous task to implement the top suggestion')
    .option('-d, --dir <path>', 'Project folder (default: the Danavam folder for --auto, the current folder for --build)')
    .option('--auto', 'Keep improving on a schedule (weekly by default)')
    .option('--cron <expr>', 'With --auto: when it runs (default "0 9 * * 1", Monday 09:00)')
    .option('--off', 'Turn the scheduled self-improvement off')
    .option('--auto-approve', 'With --build or --auto: approve risky actions automatically (each is recorded)')
    .option('--clear', 'Delete the local experience journal')
    .action(async opts => {
      if (opts.rating !== undefined) {
        const rating = Number(opts.rating);
        if (!Number.isInteger(rating) || rating < 1 || rating > 5) throw new CliError('--rating must be 1-5');
        opts.rating = rating;
      }
      if (opts.cron && !opts.auto) throw new CliError('--cron is only used with --auto');
      if (opts.clear) {
        const removed = experience.clear();
        if (!opts.json) console.log(chalk.green(`🧹 Cleared the experience journal (${removed} file(s)).`));
        else console.log(JSON.stringify({ cleared: removed }));
        return;
      }

      const { ensureSelfImproveSchedule, findSelfImproveSchedule, describeTrigger, nextCronRun } = require('./scheduler');
      if (opts.off) {
        const schedule = ensureSelfImproveSchedule({ enabled: false });
        if (opts.json) console.log(JSON.stringify({ selfImprove: false, schedule: schedule ? schedule.id : null }));
        else if (schedule) console.log(chalk.green('✔ Self-improvement schedule is off.'));
        else console.log(chalk.gray('No self-improvement schedule was set up.'));
        return;
      }

      let autoSchedule = null;
      if (opts.auto) {
        const existing = findSelfImproveSchedule();
        const cron = opts.cron || existing?.trigger?.cron || '0 9 * * 1';
        const workingDir = path.resolve(opts.dir || path.join(__dirname, '..'));
        if (!opts.dir && !opts.json && !fs.existsSync(path.join(workingDir, '.git'))) {
          console.log(chalk.yellow('Note: this Danavam install is not a git checkout. Pass -d <Danavam source folder> if changes should survive an upgrade.'));
        }
        autoSchedule = ensureSelfImproveSchedule({
          workingDir,
          cron,
          enabled: true,
          approvalPolicy: opts.autoApprove ? 'auto' : 'queue'
        });
        if (!opts.json) {
          console.log(chalk.green('✔ Self-improvement is on: ') + chalk.bold(describeTrigger(autoSchedule.trigger)));
          console.log(chalk.gray(`  Next run: ${nextCronRun(cron).toLocaleString()} · folder: ${workingDir}`));
          console.log(chalk.gray('  It starts a normal task while `danavam center` or `danavam schedule daemon` runs.'));
          console.log(chalk.gray(opts.autoApprove
            ? '  Auto-approve is on: risky actions run without asking (each is recorded).'
            : '  Risky actions wait for your approval in the Command Center.'));
        }
      }

      if (opts.feedback) {
        const saved = experience.feedback(opts.feedback, { rating: opts.rating });
        if (!saved) throw new CliError('Could not save the feedback (is it empty?)');
        // Record it now so the very next run follows it.
        experience.addLesson('User feedback: ' + opts.feedback);
      }

      const days = Number(opts.days);
      if (!Number.isFinite(days) || days < 1 || days > 365) throw new CliError('--days must be 1-365');
      const report = experience.summary({ days });
      let applied = 0;
      if (opts.apply) {
        const existing = new Set(experience.readLessons().map(lesson => lesson.text));
        for (const suggestion of report.suggestions) {
          if (suggestion.priority === 'low' || existing.has(suggestion.text)) continue;
          if (experience.addLesson(suggestion.text, { tool: suggestion.id })) applied++;
        }
      }

      if (opts.json) {
        console.log(JSON.stringify({
          ...report,
          applied,
          selfImprove: autoSchedule ? { enabled: true, schedule: autoSchedule.id, cron: autoSchedule.trigger.cron } : undefined
        }, null, 2));
        if ((opts.feedback || opts.auto) && !opts.build) return;
      } else if (!opts.auto || opts.build) {
        printImprove(report, { applied });
      }

      if (opts.build) {
        const suggestion = report.suggestions.find(item => item.priority !== 'low') || report.suggestions[0];
        if (!suggestion) throw new CliError('No suggestion to build yet. Run a few tasks first.');
        const workingDir = path.resolve(opts.dir || '.');
        const objective = experience.improvementObjective(report, { workingDir }) || [
          'Improve Danavam from real use, based on this evidence:',
          `- ${suggestion.text}`,
          '',
          `Project folder: ${workingDir}`,
          'Find the responsible code, make the smallest safe change, add or update tests,',
          'and run the relevant test files. Keep the change in the existing style.'
        ].join('\n');
        const handle = getStore().create({
          objective,
          workingDir,
          options: {
            effort: 'medium',
            approvalPolicy: opts.autoApprove ? 'auto' : 'queue',
            autoApprove: Boolean(opts.autoApprove),
            models: {},
            allow: [],
            budgets: {}
          },
          source: 'improve'
        });
        console.log(chalk.cyan.bold('\n🛠  Self-improvement task ') + chalk.bold(handle.id));
        if (opts.autoApprove) console.log(chalk.yellow('Auto-approve is on: risky actions run without asking (each is recorded).'));
        return runForeground(handle, {});
      }
    });

  // ─── autopilot ────────────────────────────────────────────────────────
  program.command('autopilot')
    .description('🤖 Fully autonomous: research → plan → build → verify → repeat until 100%')
    .argument('<objective...>', 'What you want built (e.g. "a REST API for todo lists with auth")')
    .option('-d, --dir <path>', 'Project folder (default: current folder)')
    .option('-p, --provider <id>', 'Provider: ' + Object.keys(PROVIDERS).join(', '))
    .option('-m, --model <id>', 'Model for every agent')
    .option('--effort <level>', 'low | medium | high', 'high')
    .option('--max-cycles <n>', 'Maximum research/build cycles (default 10)', '10')
    .option('--max-minutes <n>', 'Time budget per cycle (default 60)', '60')
    .option('--auto-approve', 'Approve risky actions automatically (each recorded)')
    .option('--no-browser', 'Skip browser QA')
    .option('--headed', 'Show the QA browser window')
    .option('-v, --verbose', 'Show agent messages')
    .option('--json', 'Print final result as JSON')
    .addHelpText('after', examples([
      'danavam autopilot "build a blog with markdown posts and search"',
      'danavam autopilot "REST API for todos with JWT auth" -d ./my-api --auto-approve',
      'danavam autopilot "React dashboard with charts" --effort high --max-cycles 15'
    ]) + `
Autopilot runs until the evaluator scores 100%:
  1. RESEARCH — searches web, writes REQUIREMENTS.md
  2. PLAN — creates implementation plan
  3. BUILD — implements, tests, browser-checks, reviews
  4. EVALUATE — scores against requirements (0-100)
  5. REPEAT — if < 100%, gaps become the next cycle's objective

Each cycle is a full task with its own logs, approvals and report.
Use --auto-approve for unattended runs (every approval recorded).
`)
    .action(async (objectiveParts, opts) => {
      const objective = objectiveParts.join(' ').trim();
      const workingDir = path.resolve(opts.dir || process.cwd());
      if (!fs.existsSync(workingDir) || !fs.statSync(workingDir).isDirectory()) throw new CliError('Not a folder: ' + workingDir);
      if (opts.provider && !PROVIDERS[opts.provider]) throw new CliError('Unknown provider. Use: ' + Object.keys(PROVIDERS).join(', '));
      if (!['low', 'medium', 'high'].includes(opts.effort)) throw new CliError('--effort must be low, medium or high');

      const maxCycles = positiveInt(opts.maxCycles, '--max-cycles') || 10;
      const minutes = positiveInt(opts.maxMinutes, '--max-minutes') || 60;
      const budgets = { maxDurationMs: minutes * 60 * 1000, maxToolCalls: 250, maxRepairAttempts: 3, maxAgentTurns: 30 };

      const baseOptions = {
        provider: opts.provider || null,
        model: opts.model || null,
        models: {},
        visionModel: null,
        effort: opts.effort,
        approvePlan: false,
        allow: [],
        approvalPolicy: opts.autoApprove ? 'auto' : 'queue',
        autoApprove: Boolean(opts.autoApprove),
        unattended: Boolean(opts.autoApprove),
        browser: opts.browser === false ? false : null,
        vision: true,
        docs: true,
        headless: !opts.headed,
        fixPreexisting: true,
        budgets
      };

      if (opts.autoApprove && !opts.json) {
        console.log(chalk.yellow('⚠️  Auto-approve is on: risky actions will run without asking.'));
        console.log(chalk.gray('    Every automatic approval is recorded in the task timeline.'));
      }

      console.log(chalk.cyan.bold('\n🤖 AUTOPILOT STARTING') + chalk.gray(` — ${objective}`));
      console.log(chalk.gray(`  Working dir: ${workingDir}`));
      console.log(chalk.gray(`  Max cycles: ${maxCycles} | Effort: ${opts.effort} | Budget: ${minutes}min/cycle`));

      const { researchAndWriteSpec } = require('./research-agent');
      const { evaluateCompletion, MIN_SCORE_FOR_DONE } = require('./evaluator');
      const { TaskRunner } = require('./orchestrator');
      const { ModelRouter } = require('./llm');
      const { TaskStore, STATES } = require('./task-store');

      const store = getStore();
      const router = new ModelRouter({ env: process.env });
      let cycle = 0;
      let currentObjective = objective;
      let finalResult = null;

      while (cycle < maxCycles) {
        cycle++;
        console.log(chalk.cyan.bold(`\n═══ CYCLE ${cycle}/${maxCycles} ═══`));
        console.log(chalk.bold(`Objective: ${currentObjective}`));

        // 1. RESEARCH
        console.log(chalk.blue('\n📚 RESEARCHING...'));
        const researchTask = store.create({ objective: `Research for: ${currentObjective}`, workingDir, options: { ...baseOptions, approvalPolicy: 'deny' }, source: 'autopilot-research' });
        try {
          await researchAndWriteSpec({ objective: currentObjective, workingDir, router, signal: new AbortController().signal, log: m => opts.verbose && console.log(chalk.gray('  ' + JSON.stringify(m))) });
          console.log(chalk.green('  ✓ REQUIREMENTS.md written'));
        } catch (error) {
          console.log(chalk.yellow('  ⚠ Research failed, continuing with objective only: ' + error.message));
        }

        // 2. PLAN + BUILD (full task pipeline)
        console.log(chalk.blue('\n🔨 BUILDING...'));
        const buildTask = store.create({ objective: currentObjective, workingDir, options: baseOptions, source: 'autopilot-build' });
        if (opts.detach) {
          // Not supported for autopilot yet - run in foreground
        }
        const runner = new TaskRunner({ store, task: buildTask, router, log: m => {
          if (opts.verbose) console.log(chalk.gray('  ' + (m.message || m.phase || JSON.stringify(m))));
        }});
        const result = await runner.run();
        finalResult = result;

        // 3. EVALUATE
        console.log(chalk.blue('\n📊 EVALUATING...'));
        const evalResult = await evaluateCompletion({
          task: buildTask,
          workingDir,
          router,
          signal: new AbortController().signal,
          log: m => opts.verbose && console.log(chalk.gray('  ' + JSON.stringify(m))),
          discovery: runner.discovery,
          executor: runner.executor,
          plan: buildTask.checkpoint('plan')?.output,
          visionCandidates: runner._visionCandidates(),
          isWebProject: runner._isWebProject()
        });

        console.log(chalk.bold(`\n  SCORE: ${evalResult.score}/100 ${evalResult.done ? chalk.green('✓ DONE') : chalk.red('✗ CONTINUE')}`));
        if (evalResult.gaps.length) {
          console.log(chalk.yellow('  Gaps:'));
          for (const gap of evalResult.gaps.slice(0, 10)) console.log(chalk.gray(`    - ${gap}`));
        }

        if (evalResult.done) {
          console.log(chalk.green.bold('\n🎉 AUTOPILOT COMPLETE — 100% requirements satisfied!'));
          break;
        }

        // 4. Next cycle objective = gaps
        currentObjective = 'Fix these remaining gaps from the previous cycle:\n' + evalResult.gaps.map(g => `- ${g}`).join('\n');
        console.log(chalk.gray(`\n  Next cycle will address ${evalResult.gaps.length} gap(s).`));
      }

      if (!finalResult || finalResult.state !== STATES.COMPLETED) {
        console.log(chalk.red('\n❌ Autopilot stopped after ' + cycle + ' cycle(s) without reaching 100%.'));
        console.log(chalk.gray('  Run again with same objective to continue, or increase --max-cycles.'));
        if (opts.json && finalResult) console.log(JSON.stringify(summaryOf(finalResult), null, 2));
        process.exitCode = 1;
      } else if (opts.json) {
        console.log(JSON.stringify(summaryOf(finalResult), null, 2));
      }
    });

  require('./scheduler').registerScheduleCommands(program, { spawnWorker, CliError, examples, getStore });
}

/** `danavam team run engineering --task "..."` delegates here. */
async function runFromTeam(objective, { provider = null, model = null } = {}) {
  const handle = getStore().create({ objective, workingDir: process.cwd(), options: { provider, model, effort: 'medium', approvalPolicy: 'queue', models: {}, allow: [], budgets: {} }, source: 'team' });
  console.log(chalk.cyan.bold('🧠 Engineering team (autonomous task) ') + chalk.bold(handle.id));
  return runForeground(handle, {});
}

module.exports = { register, runFromTeam, formatEvent, spawnWorker, CliError, getStore, resetForRetry, terminalPrompt, printImprove };
