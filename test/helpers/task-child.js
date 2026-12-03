/**
 * Runs one task in a separate process with a scripted model, so a test can
 * kill it like a crash (TerminateProcess / SIGKILL) and then resume it.
 *
 *   node task-child.js <DANAVAM_HOME> <taskId> <scenario>
 */

const path = require('path');
const { TaskStore } = require('../../lib/task-store');
const { TaskRunner } = require('../../lib/orchestrator');
const { ModelRouter } = require('../../lib/llm');
const { createMockFetch } = require('./mock-llm');
const scenarios = require('./scenarios');

const [home, taskId, name] = process.argv.slice(2);
const env = { ...process.env, DANAVAM_HOME: home };
const store = new TaskStore({ root: path.join(home, 'tasks') });
const task = store.open(taskId);
const router = new ModelRouter({ env, fetchImpl: createMockFetch(scenarios[name]()), keyReader: p => (p === 'nvidia' ? 'nvapi-child-test-key-00000000000' : null), baseDelayMs: 1 });
new TaskRunner({ store, task, router, env }).run().then(t => {
  process.stdout.write(JSON.stringify({ state: t.state }) + '\n');
}, error => {
  process.stderr.write(String(error && error.stack || error) + '\n');
  process.exitCode = 1;
});
