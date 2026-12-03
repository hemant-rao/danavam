/**
 * `danavam qa [dir]`: browser QA of a web project without an AI agent.
 * The run is recorded as a task (kind "qa"), so its screenshots, logs and
 * report are kept and visible in the Command Center.
 */

const chalk = require('chalk').default || require('chalk');
const paths = require('./paths');
const { TaskStore, STATES } = require('./task-store');
const { ApprovalEngine } = require('./approvals');
const { ModelRouter } = require('./llm');
const { discoverProject } = require('./discovery');
const { createTaskExecutor } = require('./tool-gateway');
const { runBrowserQA } = require('./browser-qa');
const { buildReport } = require('./report');

async function runQaCommand({ dir, routes = null, headless = true, env = process.env, router = null }) {
  const store = new TaskStore({ root: paths.tasksDir(env) });
  const task = store.create({ objective: `Browser QA of ${dir}`, title: `Browser QA: ${dir}`, workingDir: dir, kind: 'qa', options: { headless } });
  const lock = task.acquireRunLock();
  const approvals = new ApprovalEngine({ policy: 'deny', task });
  const executor = createTaskExecutor({ task, workingDir: dir, approvals, headless, env });
  let report;
  try {
    task.transition(STATES.PLANNING, 'discovering the project');
    const discovery = await discoverProject(dir);
    task.writeArtifact('discovery.json', discovery);
    task.transition(STATES.VERIFYING, 'browser QA');
    const realRouter = router || new ModelRouter({ env });
    const plan = { browserChecks: (routes || []).map(p => ({ path: p, expect: '' })), needsBrowser: true };
    report = await runBrowserQA({
      executor,
      router: realRouter,
      candidates: realRouter.defaultCandidates(),
      discovery: routes ? { ...discovery, routes: { ...discovery.routes, ui: [] } } : discovery,
      plan,
      task,
      workingDir: dir,
      objective: 'Check that every page loads without errors and looks correct on desktop and mobile.',
      sessionId: `${task.id}:browser-qa`
    });
    task.update(t => {
      t.result = {
        verdict: report.passed ? 'verified' : 'needs-attention',
        reasons: report.skipped ? [report.skipped] : report.issues.filter(i => i.severity === 'high').map(i => i.text).slice(0, 20),
        browser: report.skipped ? { skipped: report.skipped } : { passed: report.passed, app: report.app, routes: report.routes, visual: report.visual }
      };
      return t;
    });
    task.transition(report.passed ? STATES.COMPLETED : STATES.FAILED, report.passed ? 'all routes passed' : 'problems found');
  } catch (error) {
    task.update(t => { t.error = { kind: 'error', message: error.message }; return t; });
    task.transition(STATES.FAILED, error.message.slice(0, 200));
    report = report || { passed: false, issues: [{ severity: 'high', text: error.message }], routes: [], visual: { performed: false, reason: 'QA did not run' } };
  } finally {
    await executor.closeAllSessions().catch(() => {});
    const r = buildReport({ task: task.read(), events: task.events({ limit: 5000 }), artifacts: task.listArtifacts() });
    task.writeArtifact('report.md', r.markdown);
    task.writeArtifact('report.json', r.json);
    lock.release();
  }
  return { task, report };
}

function printQa({ task, report }) {
  if (report.skipped) {
    console.log(chalk.yellow('Browser QA did not run: ' + report.skipped));
    return;
  }
  console.log(chalk.bold('App: ') + (report.app?.baseUrl || chalk.red('did not start')));
  if (report.app?.error) console.log(chalk.red('  ' + report.app.error) + (report.app.output ? chalk.gray('\n' + String(report.app.output).slice(-1500)) : ''));
  for (const r of report.routes || []) {
    console.log(`${r.passed ? chalk.green('✔') : chalk.red('✖')} ${r.path.padEnd(24)} HTTP ${r.status ?? '—'}  ${r.title ? chalk.gray(String(r.title).slice(0, 50)) : ''}`);
    for (const i of r.issues) console.log(chalk[i.severity === 'high' ? 'red' : 'yellow'](`    ${i.severity}: ${i.text.slice(0, 200)}`));
  }
  console.log(report.visual?.performed
    ? chalk.green(`Visual review: performed on ${report.visual.reviews.length} screenshot(s)`)
    : chalk.yellow(`Visual review: NOT performed — ${report.visual?.reason || 'no vision model'}`));
  console.log(chalk.gray(`Screenshots and report: ${task.artifactsDir}`));
  console.log(report.passed ? chalk.green.bold('PASSED') : chalk.red.bold('PROBLEMS FOUND'));
}

module.exports = { runQaCommand, printQa };
