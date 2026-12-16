/**
 * Jarvis Studio: chat sessions and memory on disk, the tool-calling agent
 * loop, approvals (UI, auto and timeout), stopping a turn, and the local
 * HTTP + SSE API.
 *
 * No real provider or browser is used. A scripted router returns the exact
 * messages a model would return, and a fake executor records the calls.
 *
 * Run with: node --test test/jarvis.test.js
 */

const { describe, it, before, after } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');

const jarvisStore = require('../lib/jarvis-store');
const { JarvisService, MAX_TRANSCRIPT_INPUT_CHARS, MAX_ATTACHMENT_CHARS, MAX_ATTACHMENTS } = require('../lib/jarvis-agent');
const { createJarvisServer } = require('../lib/jarvis-studio-server');
const { ProviderError } = require('../lib/llm');

let root;
let env;
let project;

const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

// 4 s was not enough: `node --test` runs all 94 suites in parallel, and the
// per-tool approval test needed 9.4 s of wall clock in a full run while passing
// in 0.4 s alone. Every call site waits for a condition that must become true,
// and no test asserts the timeout, so a patient default only removes flakiness.
async function waitFor(check, timeoutMs = 20000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    const value = check();
    if (value) return value;
    await delay(5);
  }
  throw new Error('Timed out waiting for a condition');
}

function toolCall(id, name, args = {}) {
  return {
    id,
    type: 'function',
    function: { name, arguments: JSON.stringify(args) }
  };
}

function createRouter(script = []) {
  const calls = [];
  return {
    calls,
    defaultCandidates: () => [{ provider: 'test', model: 'fake-model' }],
    caps: () => ({ contextWindow: 32768, maxOutput: 2048, tools: true }),
    isConfigured: provider => provider === 'test',
    async chat(request) {
      calls.push(request);
      const step = script.shift();
      const value = typeof step === 'function' ? await step(request) : step;
      if (value) {
        return {
          message: value.message,
          usage: value.usage || { promptTokens: 11, completionTokens: 7 },
          finishReason: value.finishReason || 'stop',
          provider: 'test',
          model: 'fake-model',
          attempts: 1,
          fallbacks: []
        };
      }
      return {
        message: { role: 'assistant', content: 'All done, Sir.' },
        usage: { promptTokens: 3, completionTokens: 4 },
        finishReason: 'stop',
        provider: 'test',
        model: 'fake-model',
        attempts: 1,
        fallbacks: []
      };
    }
  };
}

function createExecutor(handler = null) {
  const calls = [];
  return {
    calls,
    async execute(name, params, context) {
      calls.push({ name, params, context });
      if (handler) return handler(name, params, context);
      return { ok: true, output: `${name} complete` };
    }
  };
}

function serviceWith({ router, executor, approvalTimeoutMs = 4000 } = {}) {
  return new JarvisService({
    env,
    router: router || createRouter(),
    executor: executor || createExecutor(),
    workingDir: project,
    approvalTimeoutMs
  });
}

before(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'danavam-jarvis-'));
  env = { ...process.env, DANAVAM_HOME: path.join(root, 'home') };
  project = fs.mkdtempSync(path.join(root, 'project-'));
});

after(() => {
  try { fs.rmSync(root, { recursive: true, force: true }); } catch { /* files still open */ }
});

// ─── store ─────────────────────────────────────────────────────────────

describe('jarvis store', () => {
  it('saves, lists, reads and deletes a session', () => {
    const session = jarvisStore.newSession({ id: 'jv_storetest', workingDir: project });
    session.title = 'Store test';
    jarvisStore.saveSession(env, session);
    assert.ok(fs.existsSync(jarvisStore.jarvisHome(env)));
    assert.ok(fs.existsSync(path.join(jarvisStore.sessionsDir(env), 'jv_storetest.json')));

    const listed = jarvisStore.listSessions(env);
    assert.ok(listed.some(item => item.id === 'jv_storetest'));
    assert.ok(fs.existsSync(jarvisStore.sessionIndexFile(env)), 'the small session index is written');
    const index = JSON.parse(fs.readFileSync(jarvisStore.sessionIndexFile(env), 'utf8'));
    assert.ok(index.sessions.some(item => item.id === 'jv_storetest'));
    const loaded = jarvisStore.readSession(env, 'jv_storetest');
    assert.strictEqual(loaded.title, 'Store test');
    assert.strictEqual(jarvisStore.deleteSession(env, 'jv_storetest'), true);
    assert.strictEqual(jarvisStore.readSession(env, 'jv_storetest'), null);
    assert.ok(!jarvisStore.listSessions(env).some(item => item.id === 'jv_storetest'));
  });

  it('uses the session index and rebuilds it when files change', () => {
    const isolated = { ...env, DANAVAM_HOME: path.join(root, `home-index-${Date.now()}`) };
    const dir = jarvisStore.sessionsDir(isolated);
    const indexFile = jarvisStore.sessionIndexFile(isolated);
    const save = (id, title) => {
      const session = jarvisStore.newSession({ id, workingDir: project });
      session.title = title;
      jarvisStore.saveSession(isolated, session);
    };
    save('jv_index_a', 'Alpha');
    save('jv_index_b', 'Bravo');

    const index = JSON.parse(fs.readFileSync(indexFile, 'utf8'));
    assert.strictEqual(index.version, 1);
    assert.deepStrictEqual(index.sessions.map(item => item.id).sort(), ['jv_index_a', 'jv_index_b']);

    // The second list reads the small index, not the session files.
    const original = fs.readFileSync;
    let sessionReads = 0;
    fs.readFileSync = function (file, ...args) {
      const name = path.basename(String(file));
      if (path.dirname(String(file)) === dir && name.endsWith('.json') && name !== 'index.json') sessionReads++;
      return original.call(fs, file, ...args);
    };
    try {
      assert.strictEqual(jarvisStore.listSessions(isolated).length, 2);
    } finally {
      fs.readFileSync = original;
    }
    assert.strictEqual(sessionReads, 0, 'a matching index avoids reading whole conversations');

    // An edit outside the store changes the size, so the next list rebuilds.
    const changed = jarvisStore.readSession(isolated, 'jv_index_a');
    changed.title = 'Alpha changed on disk';
    fs.writeFileSync(path.join(dir, 'jv_index_a.json'), JSON.stringify(changed));
    assert.strictEqual(
      jarvisStore.listSessions(isolated).find(item => item.id === 'jv_index_a').title,
      'Alpha changed on disk'
    );
    assert.strictEqual(
      JSON.parse(fs.readFileSync(indexFile, 'utf8')).sessions.find(item => item.id === 'jv_index_a').title,
      'Alpha changed on disk'
    );

    // A deleted file disappears even though the old index listed it.
    fs.unlinkSync(path.join(dir, 'jv_index_b.json'));
    assert.ok(!jarvisStore.listSessions(isolated).some(item => item.id === 'jv_index_b'));

    // A corrupt index is rebuilt instead of hiding every conversation.
    fs.writeFileSync(indexFile, '{not json');
    assert.strictEqual(jarvisStore.listSessions(isolated).length, 1);
  });

  it('never persists runtime fields or a stuck running flag', () => {
    const session = jarvisStore.newSession({ id: 'jv_runtime' });
    session.running = true;
    session.controller = new AbortController();
    jarvisStore.saveSession(env, session);
    const saved = jarvisStore.readSession(env, 'jv_runtime');
    assert.strictEqual(saved.running, false);
    assert.ok(!('controller' in saved));
  });

  it('rejects unsafe session ids', () => {
    assert.throws(() => jarvisStore.safeId('../secret'), /Invalid session id/);
    assert.throws(() => jarvisStore.readSession(env, '..\\secret'), /Invalid session id/);
    assert.throws(() => jarvisStore.readSession(env, 'a/b'), /Invalid session id/);
  });

  it('remembers a fact once and forgets it by id', () => {
    const first = jarvisStore.addFact(env, 'The user works from Pune.');
    const second = jarvisStore.addFact(env, '  The user works from Pune.  ');
    assert.strictEqual(first.id, second.id);
    const facts = jarvisStore.readMemory(env);
    assert.strictEqual(facts.filter(f => /Pune/.test(f.text)).length, 1);
    const result = jarvisStore.forgetFact(env, { id: first.id });
    assert.strictEqual(result.removed, 1);
    assert.ok(!jarvisStore.readMemory(env).some(f => f.id === first.id));
  });

  it('keeps an imported fact\'s own date', () => {
    const fact = jarvisStore.addFact(env, 'Imported from last year.', { source: 'import', createdAt: '2025-03-04T05:06:07.000Z' });
    assert.strictEqual(fact.createdAt, '2025-03-04T05:06:07.000Z');
    assert.strictEqual(fact.source, 'import');
    const nonsense = jarvisStore.addFact(env, 'Bad date.', { createdAt: 'not a date' });
    assert.ok(!Number.isNaN(new Date(nonsense.createdAt).getTime()), 'a bad date falls back to now');
    jarvisStore.forgetFact(env, { id: fact.id });
    jarvisStore.forgetFact(env, { id: nonsense.id });
  });

  it('rotates the audit log instead of growing it forever', () => {
    const isolated = { ...env, DANAVAM_HOME: path.join(root, `home-audit-${Date.now()}`) };
    const file = jarvisStore.auditFile(isolated);
    // One line is ~9 KB, so 300 of them pass the 2 MB rotation threshold.
    const filler = 'x'.repeat(9000);
    const count = 300;
    for (let i = 0; i < count; i++) {
      jarvisStore.audit(isolated, { approvalId: `ap_${i}`, approved: true, decidedBy: 'ui', summary: filler });
    }
    const lines = fs.readFileSync(file, 'utf8').split(/\r?\n/).filter(Boolean);
    assert.ok(lines.length < count, `rotation dropped old lines (kept ${lines.length} of ${count})`);
    assert.ok(fs.statSync(file).size < 2 * 1024 * 1024, 'the file stays under the threshold');
    // The newest decisions survive; the oldest are the ones dropped.
    const { entries } = jarvisStore.readAudit(isolated, { limit: 1 });
    assert.strictEqual(entries[0].approvalId, `ap_${count - 1}`);
    assert.ok(!lines.some(line => JSON.parse(line).approvalId === 'ap_0'), 'the oldest line is gone');
    const counted = jarvisStore.readAudit(isolated, { limit: 1, countOnly: true });
    assert.strictEqual(counted.total, lines.length, 'the cached total matches the rotated file');
    assert.deepStrictEqual(counted.entries, []);
  });

  it('counts the audit log without reading its rows', () => {
    const isolated = { ...env, DANAVAM_HOME: path.join(root, `home-audit-count-${Date.now()}`) };
    jarvisStore.audit(isolated, { approvalId: 'ap_count_1', approved: true, decidedBy: 'ui' });
    jarvisStore.audit(isolated, { approvalId: 'ap_count_2', approved: false, decidedBy: 'ui' });
    const first = jarvisStore.readAudit(isolated, { limit: 1, countOnly: true });
    assert.deepStrictEqual(first.entries, [], 'a count-only request returns no rows');
    assert.strictEqual(first.total, 2);
    assert.strictEqual(first.matched, 2);
    const filtered = jarvisStore.readAudit(isolated, {
      limit: 1, countOnly: true, filter: { approved: true }
    });
    assert.strictEqual(filtered.total, 2, 'count-only is the whole-log badge count');

    // This process's next append updates the cached count.
    jarvisStore.audit(isolated, { approvalId: 'ap_count_3', approved: true, decidedBy: 'ui' });
    assert.strictEqual(jarvisStore.readAudit(isolated, { limit: 1, countOnly: true }).total, 3);

    // A write outside the store changes the file signature, so the count is
    // rebuilt from the file instead of trusting the stale number.
    fs.appendFileSync(
      jarvisStore.auditFile(isolated),
      JSON.stringify({ approvalId: 'ap_count_4', approved: true, decidedBy: 'ui' }) + '\n'
    );
    assert.strictEqual(jarvisStore.readAudit(isolated, { limit: 1, countOnly: true }).total, 4);
  });

  it('writes an audit line with the decision', () => {
    jarvisStore.audit(env, { approvalId: 'ap_test', approved: true, decidedBy: 'auto-approve', label: 'Test' });
    const { entries } = jarvisStore.readAudit(env, 10);
    assert.ok(entries.some(line => line.approvalId === 'ap_test' && line.decidedBy === 'auto-approve'));
  });

  it('counts matching audit decisions before the limit', () => {
    const isolated = { ...env, DANAVAM_HOME: path.join(root, `home-audit-count-${Date.now()}`) };
    jarvisStore.audit(isolated, { approvalId: 'ap_a', approved: true, decidedBy: 'ui' });
    jarvisStore.audit(isolated, { approvalId: 'ap_b', approved: true, decidedBy: 'auto-approve' });
    jarvisStore.audit(isolated, { approvalId: 'ap_c', approved: false, decidedBy: 'ui' });

    const all = jarvisStore.readAudit(isolated, { limit: 2 });
    assert.strictEqual(all.total, 3, 'total is the whole log');
    assert.strictEqual(all.matched, 3, 'without a filter every decision matches');
    assert.strictEqual(all.entries.length, 2, 'the limit still caps the rows');

    const approved = jarvisStore.readAudit(isolated, { limit: 10, filter: { approved: true } });
    assert.strictEqual(approved.total, 3, 'total ignores the filter');
    assert.strictEqual(approved.matched, 2, 'matched counts the filter');
    assert.strictEqual(approved.entries.length, 2);

    const manual = jarvisStore.readAudit(isolated, { limit: 1, filter: { approved: false, autoApproved: false } });
    assert.strictEqual(manual.total, 3);
    assert.strictEqual(manual.matched, 1);
    assert.strictEqual(manual.entries.length, 1);
    assert.strictEqual(manual.entries[0].approvalId, 'ap_c');
  });

  it('keeps timeouts, cancellations and clears out of the denied outcome', () => {
    const isolated = { ...env, DANAVAM_HOME: path.join(root, `home-audit-outcome-${Date.now()}`) };
    jarvisStore.audit(isolated, { approvalId: 'ap_yes', approved: true, decidedBy: 'ui' });
    jarvisStore.audit(isolated, { approvalId: 'ap_no', approved: false, decidedBy: 'ui' });
    jarvisStore.audit(isolated, { approvalId: 'ap_timeout', approved: false, decidedBy: 'timeout' });
    jarvisStore.audit(isolated, { approvalId: 'ap_cancelled', approved: false, decidedBy: 'cancelled' });
    jarvisStore.audit(isolated, { approvalId: 'ap_cleared', approved: false, decidedBy: 'ui', outcome: 'cleared', label: 'Per-tool approvals cleared' });
    jarvisStore.audit(isolated, { approvalId: 'ap_legacy_clear', approved: false, decidedBy: 'ui', label: 'Per-tool approvals cleared' });
    jarvisStore.audit(isolated, { approvalId: 'ap_changed', approved: true, decidedBy: 'ui', outcome: 'changed', label: 'Workspace widened' });
    jarvisStore.audit(isolated, { approvalId: 'ap_legacy_changed', approved: true, decidedBy: 'ui', label: 'Workspace widened' });

    const denied = jarvisStore.readAudit(isolated, { limit: 10, filter: { outcome: 'denied' } });
    assert.deepStrictEqual(denied.entries.map(entry => entry.approvalId), ['ap_no']);
    assert.strictEqual(denied.matched, 1, 'only a person\'s refusal is a denial');
    assert.strictEqual(denied.total, 8, 'the whole-log total ignores the filter');

    const timeout = jarvisStore.readAudit(isolated, { limit: 10, filter: { outcome: 'timeout' } });
    assert.deepStrictEqual(timeout.entries.map(entry => entry.approvalId), ['ap_timeout']);
    const cancelled = jarvisStore.readAudit(isolated, { limit: 10, filter: { outcome: 'cancelled' } });
    assert.deepStrictEqual(cancelled.entries.map(entry => entry.approvalId), ['ap_cancelled']);
    const cleared = jarvisStore.readAudit(isolated, { limit: 10, filter: { outcome: 'cleared' } });
    assert.deepStrictEqual(cleared.entries.map(entry => entry.approvalId), ['ap_legacy_clear', 'ap_cleared']);
    const changed = jarvisStore.readAudit(isolated, { limit: 10, filter: { outcome: 'changed' } });
    assert.deepStrictEqual(changed.entries.map(entry => entry.approvalId), ['ap_legacy_changed', 'ap_changed']);
    const settings = jarvisStore.readAudit(isolated, { limit: 10, filter: { outcome: 'settings' } });
    assert.deepStrictEqual(
      settings.entries.map(entry => entry.approvalId),
      ['ap_legacy_changed', 'ap_changed', 'ap_legacy_clear', 'ap_cleared'],
      'the settings outcome collects clears and widenings'
    );
    assert.strictEqual(settings.matched, 4);
    const approved = jarvisStore.readAudit(isolated, { limit: 10, filter: { outcome: 'approved' } });
    assert.deepStrictEqual(approved.entries.map(entry => entry.approvalId), ['ap_yes'],
      'a settings change is not an approved action');

    // The legacy boolean filter agrees with the outcome labels: a widening is
    // not an approval and a clear is not a denial.
    const legacyApproved = jarvisStore.readAudit(isolated, { limit: 10, filter: { approved: true } });
    assert.deepStrictEqual(legacyApproved.entries.map(entry => entry.approvalId), ['ap_yes'],
      'approved=true leaves settings changes out');
    const legacyDenied = jarvisStore.readAudit(isolated, { limit: 10, filter: { approved: false } });
    assert.ok(
      !legacyDenied.entries.some(entry => entry.approvalId === 'ap_cleared'
        || entry.approvalId === 'ap_legacy_clear'),
      'approved=false leaves clears out'
    );
  });

  it('pages through the audit log with offset', () => {
    const isolated = { ...env, DANAVAM_HOME: path.join(root, `home-audit-page-${Date.now()}`) };
    for (let i = 1; i <= 5; i++) {
      jarvisStore.audit(isolated, { approvalId: `ap_${i}`, approved: i % 2 === 1, decidedBy: 'ui' });
    }

    const first = jarvisStore.readAudit(isolated, { limit: 2 });
    assert.deepStrictEqual(first.entries.map(entry => entry.approvalId), ['ap_5', 'ap_4']);
    assert.strictEqual(first.total, 5);

    const second = jarvisStore.readAudit(isolated, { limit: 2, offset: 2 });
    assert.deepStrictEqual(second.entries.map(entry => entry.approvalId), ['ap_3', 'ap_2']);
    assert.strictEqual(second.matched, 5, 'the offset does not change the match count');

    const filtered = jarvisStore.readAudit(isolated, { limit: 1, offset: 1, filter: { approved: true } });
    assert.deepStrictEqual(
      filtered.entries.map(entry => entry.approvalId),
      ['ap_3'],
      'the offset applies after the filter'
    );
    assert.strictEqual(filtered.matched, 3);

    const past = jarvisStore.readAudit(isolated, { limit: 2, offset: 99 });
    assert.deepStrictEqual(past.entries, []);
    const negative = jarvisStore.readAudit(isolated, { limit: 2, offset: -3 });
    assert.deepStrictEqual(negative.entries.map(entry => entry.approvalId), ['ap_5', 'ap_4']);
  });
});

// ─── agent loop ────────────────────────────────────────────────────────

describe('jarvis agent', () => {
  it('reloads a saved session after a restart', () => {
    const first = serviceWith({ router: createRouter(), executor: createExecutor() });
    const session = first.createSession({ workingDir: project });
    session.title = 'Survives a restart';
    session.messages.push({ role: 'user', content: 'remember this' });
    jarvisStore.saveSession(env, session);

    const restarted = serviceWith({ router: createRouter(), executor: createExecutor() });
    assert.strictEqual(restarted.sessions.has(session.id), false, 'not loaded in memory yet');
    const loaded = restarted.getSession(session.id);
    assert.strictEqual(loaded.id, session.id);
    assert.strictEqual(loaded.title, 'Survives a restart');
    assert.ok(loaded.messages.some(message => message.content === 'remember this'));
    assert.strictEqual(restarted.getSession(session.id), loaded, 'the second read is cached');
  });

  it('counts and renames a saved session after a restart', async () => {
    const isolatedEnv = { ...env, DANAVAM_HOME: path.join(root, `home-usage-${Date.now()}`) };
    const makeService = () => new JarvisService({
      env: isolatedEnv,
      router: createRouter([
        { message: { role: 'assistant', content: 'Counted.' }, usage: { promptTokens: 21, completionTokens: 9 } }
      ]),
      executor: createExecutor(),
      workingDir: project
    });

    const first = makeService();
    const session = first.createSession({ workingDir: project });
    await first.chat({ sessionId: session.id, text: 'Count this turn' });
    assert.strictEqual(first.usage().total.totalTokens, 30);

    const now = new Date();
    const todayKey = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
    assert.deepStrictEqual(session.usage.days[todayKey], {
      inputTokens: 21,
      outputTokens: 9,
      turns: 1,
      toolCalls: 0
    });

    const restarted = makeService();
    assert.strictEqual(restarted.sessions.has(session.id), false, 'not loaded in memory yet');
    const usage = restarted.usage();
    assert.strictEqual(usage.sessions, 1);
    assert.strictEqual(usage.total.inputTokens, 21);
    assert.strictEqual(usage.total.outputTokens, 9);
    assert.strictEqual(usage.total.totalTokens, 30);
    assert.strictEqual(usage.total.turns, 1);
    assert.strictEqual(usage.today.totalTokens, 30);

    const renamed = restarted.renameSession(session.id, 'Renamed after restart');
    assert.ok(renamed);
    assert.strictEqual(renamed.title, 'Renamed after restart');
    assert.strictEqual(jarvisStore.readSession(isolatedEnv, session.id).title, 'Renamed after restart');
  });

  it('counts only today\'s work in the today totals', async () => {
    const isolatedEnv = { ...env, DANAVAM_HOME: path.join(root, `home-days-${Date.now()}`) };
    const now = new Date();
    const todayKey = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
    const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
    const yesterdayKey = `${yesterday.getFullYear()}-${String(yesterday.getMonth() + 1).padStart(2, '0')}-${String(yesterday.getDate()).padStart(2, '0')}`;

    // A conversation started on an earlier day. Lifetime totals are large,
    // but only a small slice happened today.
    const started = jarvisStore.newSession({ id: 'jv_days_started' });
    started.usage = {
      inputTokens: 100,
      outputTokens: 50,
      turns: 5,
      toolCalls: 2,
      days: {
        '2000-01-01': { inputTokens: 74, outputTokens: 36, turns: 3, toolCalls: 2 },
        [yesterdayKey]: { inputTokens: 5, outputTokens: 5, turns: 1, toolCalls: 0 },
        [todayKey]: { inputTokens: 21, outputTokens: 9, turns: 1, toolCalls: 0 }
      }
    };
    jarvisStore.saveSession(isolatedEnv, started);

    // A session saved before the per-day ledger has no day map. It keeps the
    // old rule so an upgrade does not reset the panel to zero.
    const legacy = jarvisStore.newSession({ id: 'jv_days_legacy' });
    legacy.usage = { inputTokens: 3, outputTokens: 4, turns: 1, toolCalls: 0 };
    jarvisStore.saveSession(isolatedEnv, legacy);

    const service = new JarvisService({
      env: isolatedEnv,
      router: createRouter([]),
      executor: createExecutor(),
      workingDir: project
    });
    const usage = service.usage();
    assert.strictEqual(usage.today.inputTokens, 24);
    assert.strictEqual(usage.today.outputTokens, 13);
    assert.strictEqual(usage.today.totalTokens, 37);
    assert.strictEqual(usage.today.turns, 2);
    assert.strictEqual(usage.total.inputTokens, 103);
    assert.strictEqual(usage.total.outputTokens, 54);
    assert.strictEqual(usage.total.totalTokens, 157);
    assert.strictEqual(usage.total.turns, 6);
    assert.strictEqual(usage.sessions, 2);

    // The panel trend is oldest-first, covers exactly 7 local days, and only
    // the last entry is today. The legacy session follows the today rule.
    assert.strictEqual(usage.days.length, 7);
    assert.strictEqual(usage.days[0].totalTokens, 0);
    assert.strictEqual(usage.days[5].date, yesterdayKey);
    assert.strictEqual(usage.days[5].totalTokens, 10);
    assert.strictEqual(usage.days[6].date, todayKey);
    assert.strictEqual(usage.days[6].totalTokens, 37);
  });

  it('requires confirmation before a session uses a folder outside the workspace', () => {
    const outside = fs.mkdtempSync(path.join(root, 'outside-'));
    const service = serviceWith();

    assert.throws(
      () => service.createSession({ workingDir: outside }),
      error => error.status === 428 && error.code === 'workspace_widening' && error.workingDir === path.resolve(outside)
    );
    assert.strictEqual(service.sessions.size, 0, 'a refused session is not created');

    // A subfolder of the default workspace needs no confirmation.
    const inside = path.join(project, 'nested');
    const narrow = service.createSession({ workingDir: inside });
    assert.strictEqual(narrow.workingDir, path.resolve(inside));

    // A confirmed wider folder creates the conversation and writes one line.
    const wide = service.createSession({ workingDir: outside, allowWidening: true });
    assert.strictEqual(wide.workingDir, path.resolve(outside));
    let entries = jarvisStore.readAudit(env, 500).entries
      .filter(entry => entry.sessionId === wide.id && entry.tool === 'workspace');
    assert.strictEqual(entries.length, 1);
    assert.strictEqual(entries[0].approved, true);
    assert.strictEqual(entries[0].outcome, 'changed', 'a widening is a settings change');
    assert.strictEqual(entries[0].decidedBy, 'ui');
    assert.match(entries[0].summary, /Workspace changed/);

    // The same folder again is fine. Switching to another wider folder asks,
    // and a confirmed switch is audited again.
    assert.strictEqual(service.ensureSession(wide.id, { workingDir: outside }).workingDir, path.resolve(outside));
    const other = fs.mkdtempSync(path.join(root, 'outside-other-'));
    assert.throws(() => service.ensureSession(wide.id, { workingDir: other }), /outside the Studio workspace/);
    assert.strictEqual(service.ensureSession(wide.id, { workingDir: other, allowWidening: true }).workingDir, path.resolve(other));
    entries = jarvisStore.readAudit(env, 500).entries
      .filter(entry => entry.sessionId === wide.id && entry.tool === 'workspace');
    assert.strictEqual(entries.length, 2);
  });

  it('refuses an unconfirmed wider workspace before the turn starts', async () => {
    const outside = fs.mkdtempSync(path.join(root, 'outside-chat-'));
    const service = serviceWith({ router: createRouter(), executor: createExecutor() });
    const session = service.createSession({ workingDir: project });

    await assert.rejects(
      service.chat({ sessionId: session.id, text: 'Hello', workingDir: outside }),
      error => error.status === 428 && error.code === 'workspace_widening'
    );
    assert.ok(!session.running, 'the refused turn did not start');
    assert.strictEqual(session.workingDir, project);
    assert.strictEqual(session.messages.length, 0, 'no user message was recorded');

    await service.chat({ sessionId: session.id, text: 'Hello', workingDir: outside, allowWidening: true });
    assert.strictEqual(session.workingDir, path.resolve(outside));
    const entries = jarvisStore.readAudit(env, 500).entries
      .filter(entry => entry.sessionId === session.id && entry.tool === 'workspace');
    assert.strictEqual(entries.length, 1);
  });

  it('runs a tool, feeds the result back and returns the final answer', async () => {
    const router = createRouter([
      { message: { role: 'assistant', content: 'Checking the machine.', tool_calls: [toolCall('call_1', 'system.info')] } },
      { message: { role: 'assistant', content: 'Your system is ready, Sir.' } }
    ]);
    const executor = createExecutor(() => ({ platform: 'win32', shell: 'PowerShell' }));
    const service = serviceWith({ router, executor });
    const session = service.createSession({ workingDir: project });
    const events = [];

    const result = await service.chat({ sessionId: session.id, text: 'System check', onEvent: event => events.push(event) });

    assert.strictEqual(result.ok, true);
    assert.strictEqual(result.text, 'Your system is ready, Sir.');
    assert.strictEqual(executor.calls.length, 1);
    assert.strictEqual(executor.calls[0].name, 'system.info');
    assert.strictEqual(executor.calls[0].context.sessionId, session.id);
    assert.strictEqual(executor.calls[0].context.workingDir, project);

    assert.ok(events.some(e => e.type === 'tool_start' && e.name === 'system.info'));
    assert.ok(events.some(e => e.type === 'tool_end' && e.ok === true));
    const final = events.find(e => e.type === 'final');
    assert.ok(final && /ready/.test(final.text));

    // The second model request must contain the tool result.
    assert.strictEqual(router.calls.length, 2);
    const toolMessage = router.calls[1].messages.find(m => m.role === 'tool');
    assert.ok(toolMessage && toolMessage.tool_call_id === 'call_1');
    assert.ok(/win32/.test(toolMessage.content));

    const stored = service.getSession(session.id);
    assert.ok(stored.transcript.some(entry => entry.type === 'user' && entry.text === 'System check'));
    const toolEntry = stored.transcript.find(entry => entry.type === 'tool' && entry.name === 'system.info');
    assert.ok(toolEntry);
    assert.strictEqual(toolEntry.inputJson, undefined, 'empty arguments are not stored');
    assert.ok(stored.transcript.some(entry => entry.type === 'assistant' && /ready/.test(entry.text)));
    assert.strictEqual(stored.usage.toolCalls, 1);
    const today = new Date();
    const todayKey = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;
    assert.strictEqual(stored.usage.days[todayKey].toolCalls, 1);
  });

  it('saves a bounded, redacted copy of tool arguments for reloaded cards', async () => {
    const secret = 'sk-ant-abcdefghijklmnopqrstuvwxyz';
    const router = createRouter([
      { message: { role: 'assistant', content: 'Writing.', tool_calls: [toolCall('call_args', 'system.write', { apiKey: secret, path: 'notes.txt', text: 'x'.repeat(6000) })] } },
      { message: { role: 'assistant', content: 'Saved.' } }
    ]);
    const executor = createExecutor(() => ({ success: true }));
    const service = serviceWith({ router, executor });
    const session = service.createSession({ workingDir: project });

    await service.chat({ sessionId: session.id, text: 'Write the notes' });

    const entry = service.getSession(session.id).transcript.find(item => item.type === 'tool' && item.id === 'call_args');
    assert.ok(entry);
    assert.match(entry.inputJson, /notes\.txt/);
    assert.match(entry.inputJson, /\[redacted\]/);
    assert.ok(!entry.inputJson.includes(secret), 'saved arguments never contain the raw key');
    assert.ok(entry.inputJson.length <= MAX_TRANSCRIPT_INPUT_CHARS + 20, 'saved arguments stay small');
    assert.match(entry.inputJson, /truncated/);

    // A restarted service reads the same saved copy from disk.
    const restarted = serviceWith({ router: createRouter(), executor: createExecutor() });
    const read = restarted.getSession(session.id).transcript.find(item => item.type === 'tool' && item.id === 'call_args');
    assert.strictEqual(read.inputJson, entry.inputJson);
  });

  it('rejects an oversized message before it reaches the model', async () => {
    const router = createRouter();
    const service = serviceWith({ router });
    const session = service.createSession({ workingDir: project });

    await assert.rejects(
      () => service.chat({ sessionId: session.id, text: 'x'.repeat(32001) }),
      error => error.status === 400 && /32,000 characters/.test(error.message)
    );

    assert.strictEqual(router.calls.length, 0);
    assert.strictEqual(service.getSession(session.id).messages.length, 0);
    assert.strictEqual(service.getSession(session.id).usage.turns, 0);
  });

  it('reports a tool failure to the model and still finishes', async () => {
    const router = createRouter([
      { message: { role: 'assistant', content: '', tool_calls: [toolCall('call_fail', 'system.exec', { command: 'nope' })] } },
      { message: { role: 'assistant', content: 'That command is blocked.' } }
    ]);
    const executor = createExecutor(() => { throw new Error('Command not allowed'); });
    const service = serviceWith({ router, executor });
    const session = service.createSession({ workingDir: project });
    const events = [];

    const result = await service.chat({ sessionId: session.id, text: 'Run nope', onEvent: event => events.push(event) });

    assert.strictEqual(result.ok, true);
    const toolEnd = events.find(e => e.type === 'tool_end');
    assert.strictEqual(toolEnd.ok, false);
    const toolMessage = router.calls[1].messages.find(m => m.role === 'tool');
    assert.ok(/Command not allowed/.test(toolMessage.content));
    assert.strictEqual(events.find(e => e.type === 'final').text, 'That command is blocked.');
  });

  it('auto-approves when the session allows it and audits the decision', async () => {
    let service;
    const executor = createExecutor(async (name, params, context) => {
      const approved = await service.requestApproval(context.sessionId, {
        kind: 'action', label: 'Install a package', risk: 'high', summary: 'npm install example', tool: name
      });
      return { approved };
    });
    const router = createRouter([
      { message: { role: 'assistant', content: '', tool_calls: [toolCall('call_auto', 'system.exec', { command: 'npm install example' })] } },
      { message: { role: 'assistant', content: 'Installed.' } }
    ]);
    service = serviceWith({ router, executor });
    const session = service.createSession({ workingDir: project, autoApprove: true });
    const events = [];

    await service.chat({ sessionId: session.id, text: 'Install it', onEvent: event => events.push(event) });

    const auto = events.find(e => e.type === 'approval_auto');
    assert.ok(auto && auto.approved === true && auto.decidedBy === 'auto-approve');
    const { entries: audit } = jarvisStore.readAudit(env, 50);
    assert.ok(audit.filter(line => line.sessionId === session.id).some(line => line.approved === true && line.decidedBy === 'auto-approve'));
    const toolMessage = router.calls[1].messages.find(m => m.role === 'tool');
    assert.strictEqual(JSON.parse(toolMessage.content).approved, true);
  });

  it('waits for a UI approval and honours a denial', async () => {
    let service;
    const executor = createExecutor(async (name, params, context) => {
      const approved = await service.requestApproval(context.sessionId, {
        kind: 'action', label: 'Push to production', risk: 'high', summary: 'git push origin main', tool: name
      });
      if (!approved) throw new Error('The user did NOT approve this action');
      return { pushed: true };
    });
    const router = createRouter([
      { message: { role: 'assistant', content: '', tool_calls: [toolCall('call_ui', 'system.exec', { command: 'git push origin main' })] } },
      { message: { role: 'assistant', content: 'I did not push, Sir.' } }
    ]);
    service = serviceWith({ router, executor });
    const session = service.createSession({ workingDir: project });
    const events = [];

    const turn = service.chat({ sessionId: session.id, text: 'Push it', onEvent: event => events.push(event) });
    const request = await waitFor(() => events.find(e => e.type === 'approval_request'));
    assert.strictEqual(request.sessionId, session.id);
    assert.strictEqual(service.decideApproval(session.id, request.id, false, { by: 'ui' }), true);

    const result = await turn;
    assert.strictEqual(result.ok, true);
    assert.ok(events.some(e => e.type === 'approval_result' && e.approved === false));
    const toolEnd = events.find(e => e.type === 'tool_end');
    assert.strictEqual(toolEnd.ok, false);
    const { entries: audit } = jarvisStore.readAudit(env, 50);
    assert.ok(audit.filter(line => line.sessionId === session.id).some(line => line.approvalId === request.id && line.approved === false && line.decidedBy === 'ui'));
  });

  it('puts the approval deadline on the request and in status', async () => {
    const service = serviceWith({ approvalTimeoutMs: 5000 });
    const session = service.createSession({ workingDir: project });
    const events = [];
    service.emitters.set(session.id, event => events.push(event));

    const waiting = service.requestApproval(session.id, {
      kind: 'action', label: 'Check the deadline', risk: 'high', summary: 'npm test', tool: 'system.exec'
    });
    const request = events.find(event => event.type === 'approval_request');
    assert.ok(request, 'the UI receives the request');
    const remaining = Date.parse(request.expiresAt) - Date.now();
    assert.ok(remaining > 3000 && remaining <= 5000, `deadline matches the configured timeout (${remaining} ms left)`);
    assert.strictEqual(service.status().approvalTimeoutMs, 5000);

    assert.strictEqual(service.decideApproval(session.id, request.id, false), true);
    assert.strictEqual(await waiting, false);
  });

  it('always allow turns on auto-approve for the rest of the session', async () => {
    const agentService = serviceWith({ router: createRouter(), executor: createExecutor() });
    const session = agentService.createSession({ workingDir: project });

    const waiting = agentService.requestApproval(session.id, {
      kind: 'action', label: 'Run a command', risk: 'high', summary: 'npm test', tool: 'system.exec'
    });
    const requestId = [...agentService.approvals.values()].find(item => item.sessionId === session.id).id;
    assert.strictEqual(agentService.decideApproval(session.id, requestId, true, { by: 'ui', always: true }), true);
    assert.strictEqual(await waiting, true);

    assert.strictEqual(jarvisStore.readSession(env, session.id).autoApprove, true);
    assert.strictEqual(agentService.getSession(session.id).autoApprove, true);

    const automatic = await agentService.requestApproval(session.id, {
      kind: 'action', label: 'Run the next command', risk: 'high', summary: 'npm run build', tool: 'system.exec'
    });
    assert.strictEqual(automatic, true);
    assert.ok(![...agentService.approvals.values()].some(item => item.sessionId === session.id));

    const { entries: audit } = jarvisStore.readAudit(env, 50);
    assert.ok(audit.filter(line => line.sessionId === session.id).some(line => line.approvalId === requestId && line.approved === true && line.note === 'allowed every action for this session'));
    assert.ok(audit.some(line => line.approved === true && line.decidedBy === 'auto-approve'));

    // Auto-approve must never skip a delete confirmation.
    const deleteSession = agentService.createSession({ workingDir: project, autoApprove: true });
    const deleteWait = agentService.requestApproval(deleteSession.id, {
      kind: 'delete', step: 1, steps: 2, label: 'Delete files', risk: 'high', summary: 'rm -rf dist', tool: 'system.exec'
    });
    const pendingDelete = [...agentService.approvals.values()].find(item => item.sessionId === deleteSession.id);
    assert.ok(pendingDelete, 'a delete must still wait for a human');
    agentService.decideApproval(deleteSession.id, pendingDelete.id, true, { by: 'ui' });
    assert.strictEqual(await deleteWait, true);
    const { entries: deleteAudit } = jarvisStore.readAudit(env, 50);
    assert.ok(deleteAudit.filter(line => line.sessionId === deleteSession.id).every(line => line.decidedBy !== 'auto-approve'));

    const denied = agentService.createSession({ workingDir: project });
    const deniedWait = agentService.requestApproval(denied.id, {
      kind: 'action', label: 'Delete the build', risk: 'high', summary: 'rm -rf dist', tool: 'system.exec'
    });
    const deniedId = [...agentService.approvals.values()].find(item => item.sessionId === denied.id).id;
    agentService.decideApproval(denied.id, deniedId, false, { by: 'ui', always: true });
    assert.strictEqual(await deniedWait, false);
    assert.strictEqual(agentService.getSession(denied.id).autoApprove, false);
  });

  it('builds a real executor and wires normal and delete approvals to the UI', async () => {
    const service = new JarvisService({ env, router: createRouter(), workingDir: project, approvalTimeoutMs: 4000 });
    assert.ok(service.executor, 'the default service must have a real executor');
    assert.strictEqual(typeof service.executor.execute, 'function');
    assert.strictEqual(service.executor.userConfig.workingDir, project);
    assert.strictEqual(typeof service.executor.approvalHandler, 'function');
    assert.strictEqual(typeof service.executor.confirmDeleteHandler, 'function');

    const session = service.createSession({ workingDir: project });
    const action = service.executor.approvalHandler({
      sessionId: session.id,
      category: 'package',
      label: 'Install a package',
      risk: 'high',
      summary: 'npm install example',
      tool: 'system.exec'
    });
    const request = await waitFor(() => [...service.approvals.values()].find(item => item.sessionId === session.id));
    assert.strictEqual(request.info.kind, 'action');
    assert.strictEqual(service.decideApproval(session.id, request.id, true, { by: 'ui' }), true);
    assert.strictEqual(await action, true);

    const deleteSession = service.createSession({ workingDir: project });
    const deleting = service.executor.confirmDeleteHandler({
      sessionId: deleteSession.id,
      command: 'rm -rf dist',
      cwd: project,
      label: 'Delete files'
    });
    const first = await waitFor(() => [...service.approvals.values()].find(item => item.sessionId === deleteSession.id));
    assert.strictEqual(first.info.kind, 'delete');
    assert.match(first.info.label, /1 of 2/);
    service.decideApproval(deleteSession.id, first.id, true, { by: 'ui', always: true });

    const second = await waitFor(() => [...service.approvals.values()]
      .find(item => item.sessionId === deleteSession.id && item.info.step === 2));
    assert.match(second.info.label, /2 of 2/);
    service.decideApproval(deleteSession.id, second.id, false, { by: 'ui' });
    assert.strictEqual(await deleting, false, 'a delete needs both answers');
    assert.strictEqual(service.getSession(deleteSession.id).autoApprove, false, 'always allow must not cover deletes');
  });

  it('stops a turn on request and repairs dangling tool calls', async () => {
    const router = {
      defaultCandidates: () => [{ provider: 'test', model: 'fake-model' }],
      caps: () => ({ contextWindow: 32768, tools: true }),
      isConfigured: () => true,
      chat(request) {
        return new Promise((resolve, reject) => {
          request.signal.addEventListener('abort', () => reject(new ProviderError('cancelled', 'The request was cancelled')), { once: true });
        });
      }
    };
    const service = serviceWith({ router, executor: createExecutor() });
    const session = service.createSession({ workingDir: project });
    const events = [];

    const turn = service.chat({ sessionId: session.id, text: 'Think forever', onEvent: event => events.push(event) });
    await delay(30);
    assert.strictEqual(service.stop(session.id), true);
    const result = await turn;

    assert.strictEqual(result.stopped, true);
    assert.ok(events.some(e => e.type === 'stopped'));

    const dangling = {
      messages: [
        { role: 'user', content: 'go' },
        {
          role: 'assistant',
          content: null,
          tool_calls: [toolCall('done_call', 'system.info'), toolCall('missing_call', 'system.info')]
        },
        { role: 'tool', tool_call_id: 'done_call', content: '{}' }
      ]
    };
    service._repairDanglingToolCalls(dangling);
    const toolResults = dangling.messages.filter(m => m.role === 'tool');
    assert.strictEqual(toolResults.length, 2);
    assert.ok(toolResults.some(m => m.tool_call_id === 'missing_call'));
    service._repairDanglingToolCalls(dangling);
    assert.strictEqual(dangling.messages.filter(m => m.role === 'tool').length, 2);
  });

  it('stops a running turn and cancels its approval when its conversation is deleted', async () => {
    let service;
    const events = [];
    const executor = createExecutor(async (name, params, context) => {
      const approved = await service.requestApproval(context.sessionId, {
        kind: 'action', label: 'Deploy the site', risk: 'high', summary: 'deploy now', tool: name
      });
      if (!approved) throw new Error('Denied');
      return { deployed: true };
    });
    const scripted = createRouter([
      { message: { role: 'assistant', content: '', tool_calls: [toolCall('del_wait', 'system.exec', { command: 'deploy now' })] } },
      { message: { role: 'assistant', content: 'This turn should have stopped.' } }
    ]);
    const router = {
      ...scripted,
      async chat(request) {
        // A model call made after the delete sees the abort, like a real
        // provider would; without the fix it returns a final answer and the
        // deleted file is written again.
        if (request.signal?.aborted) throw new ProviderError('cancelled', 'The request was cancelled');
        return scripted.chat(request);
      }
    };
    service = serviceWith({ router, executor, approvalTimeoutMs: 1000 });
    const session = service.createSession({ workingDir: project });
    const file = path.join(jarvisStore.sessionsDir(env), `${session.id}.json`);
    assert.ok(fs.existsSync(file));

    const turn = service.chat({ sessionId: session.id, text: 'Deploy it', onEvent: event => events.push(event) });
    const pending = await waitFor(() => [...service.approvals.values()].find(item => item.sessionId === session.id));
    assert.ok(pending);

    assert.strictEqual(service.deleteSession(session.id), true);
    const result = await turn;

    assert.strictEqual(result.stopped, true, 'deleting a conversation stops its running turn');
    assert.ok(events.some(event => event.type === 'approval_result' && event.id === pending.id && event.decidedBy === 'cancelled'));
    assert.ok(!service.approvals.has(pending.id), 'no approval stays pending for a deleted conversation');
    assert.ok(!fs.existsSync(file), 'the running turn does not recreate the deleted session file');
    assert.strictEqual(service.getSession(session.id), null);
    assert.ok(!service.listSessions().some(item => item.id === session.id));
    const audit = jarvisStore.readAudit(env, { limit: 500 });
    assert.ok(audit.entries.some(entry => entry.sessionId === session.id && entry.approvalId === pending.id && entry.decidedBy === 'cancelled'));
  });

  it('keeps stop control and the new title when a running conversation is renamed', async () => {
    let service;
    const executor = createExecutor(async (name, params, context) => {
      const approved = await service.requestApproval(context.sessionId, {
        kind: 'action', label: 'Deploy the site', risk: 'high', summary: 'deploy now', tool: name
      });
      if (!approved) throw new Error('Denied');
      return { deployed: true };
    });
    const scripted = createRouter([
      { message: { role: 'assistant', content: '', tool_calls: [toolCall('rename_wait', 'system.exec', { command: 'deploy now' })] } },
      { message: { role: 'assistant', content: 'This turn should have stopped.' } }
    ]);
    const router = {
      ...scripted,
      async chat(request) {
        if (request.signal?.aborted) throw new ProviderError('cancelled', 'The request was cancelled');
        return scripted.chat(request);
      }
    };
    service = serviceWith({ router, executor, approvalTimeoutMs: 1000 });
    const session = service.createSession({ workingDir: project });
    const turn = service.chat({ sessionId: session.id, text: 'Deploy it' });
    await waitFor(() => [...service.approvals.values()].find(item => item.sessionId === session.id));

    const renamed = service.renameSession(session.id, 'Renamed while running');
    const live = service.getSession(session.id);
    const stillLive = live === session;
    const wasRunning = Boolean(live && live.running);
    const stopAccepted = service.stop(session.id);
    const result = await turn;

    assert.strictEqual(renamed.title, 'Renamed while running');
    assert.ok(stillLive, 'renaming keeps the live running session object');
    assert.strictEqual(wasRunning, true, 'the conversation still reports its running turn');
    assert.strictEqual(stopAccepted, true, 'Stop still reaches the running turn after a rename');
    assert.strictEqual(result.stopped, true);
    assert.strictEqual(jarvisStore.readSession(env, session.id).title, 'Renamed while running');
    assert.strictEqual(session.title, 'Renamed while running');
  });

  it('notes a stop that lands while the last answer is being revealed', async () => {
    const answer = Array.from({ length: 80 }, (_, i) => `word${i}`).join(' ');
    const router = createRouter([{ message: { role: 'assistant', content: answer } }]);
    const service = serviceWith({ router, executor: createExecutor() });
    const session = service.createSession({ workingDir: project });
    const events = [];

    const turn = service.chat({ sessionId: session.id, text: 'Answer, then I will stop', onEvent: event => events.push(event) });
    // The model has already returned; the answer is only being revealed. The
    // turn therefore takes the normal path instead of the cancelled branch.
    await waitFor(() => events.some(e => e.type === 'delta'), 2000);
    assert.strictEqual(service.stop(session.id), true);
    const result = await turn;

    assert.strictEqual(result.ok, true, 'the turn still returns normally');
    assert.ok(events.some(e => e.type === 'final'));
    assert.ok(events.some(e => e.type === 'stopped'), 'the stop is emitted');
    assert.ok(
      events.findIndex(e => e.type === 'final') < events.findIndex(e => e.type === 'stopped'),
      'the answer is saved before the stop note'
    );
    const notes = session.transcript.filter(entry => entry.type === 'note' && entry.text === 'Stopped by you.');
    assert.strictEqual(notes.length, 1, 'the stop is in the saved transcript exactly once');
    assert.strictEqual(session.transcript[session.transcript.length - 1].text, 'Stopped by you.');
    assert.strictEqual(session.running, false);
  });

  it('turns provider failures into a friendly message', async () => {
    const router = createRouter([() => { throw new ProviderError('rate_limit', '429 from provider'); }]);
    const service = serviceWith({ router, executor: createExecutor() });
    const session = service.createSession({ workingDir: project });
    const events = [];

    const result = await service.chat({ sessionId: session.id, text: 'Hi', onEvent: event => events.push(event) });

    assert.strictEqual(result.ok, false);
    assert.ok(/rate-limited/.test(result.error));
    assert.ok(events.some(e => e.type === 'error'));
  });

  // ─── per-tool approval memory ────────────────────────────────────────

  it('remembers "always allow this tool" for one conversation only', async () => {
    const router = createRouter([
      { message: { role: 'assistant', content: null, tool_calls: [toolCall('c1', 'system.exec', { command: 'dir' })] } },
      { message: { role: 'assistant', content: null, tool_calls: [toolCall('c2', 'system.exec', { command: 'dir /b' })] } },
      { message: { role: 'assistant', content: null, tool_calls: [toolCall('c3', 'system.write', { path: 'a.txt' })] } },
      { message: { role: 'assistant', content: 'Done, Sir.' } }
    ]);
    const executor = {
      calls: [],
      async execute(name, params, context) {
        this.calls.push(name);
        const approved = await this.approvalHandler({ sessionId: context.sessionId, tool: name, category: 'system', label: `Run ${name}`, summary: params.command || params.path || name });
        if (!approved) throw new Error('Refused by the user');
        return { ok: true };
      }
    };
    const service = serviceWith({ router, executor });
    executor.approvalHandler = info => service.requestApproval(info.sessionId, { ...info, kind: 'action' });
    const session = service.createSession({ workingDir: project });
    const events = [];

    const turn = service.chat({ sessionId: session.id, text: 'Run things', onEvent: event => events.push(event) });

    // First card: allow this tool for the whole conversation.
    const first = await waitFor(() => events.find(e => e.type === 'approval_request'));
    assert.strictEqual(service.decideApproval(session.id, first.id, true, { alwaysTool: true }), true);
    assert.deepStrictEqual(session.autoApproveTools, ['system.exec']);

    // The second system.exec needs no card at all.
    const auto = await waitFor(() => events.find(e => e.type === 'approval_auto'));
    assert.strictEqual(auto.tool, 'system.exec');
    assert.strictEqual(auto.decidedBy, 'auto-approve');
    assert.strictEqual(auto.perTool, true, 'the UI can tell a per-tool yes from the session switch');

    // A different tool still asks.
    const second = await waitFor(() => events.filter(e => e.type === 'approval_request')[1]);
    assert.strictEqual(second.tool, 'system.write');
    assert.strictEqual(service.decideApproval(session.id, second.id, true), true);

    await turn;

    const { entries } = jarvisStore.readAudit(service.env, { limit: 50 });
    const autoLine = entries.find(entry => entry.tool === 'system.exec' && entry.decidedBy === 'auto-approve');
    assert.ok(autoLine, 'the automatic approval is audited');
    assert.match(String(autoLine.note), /allowed system\.exec for this Jarvis conversation/);

    // The saved session keeps the list; clearing it asks again.
    const reloaded = jarvisStore.readSession(service.env, session.id);
    assert.deepStrictEqual(reloaded.autoApproveTools, ['system.exec']);
    const cleared = service.clearToolApprovals(session.id);
    assert.deepStrictEqual(cleared.cleared, ['system.exec']);
    assert.deepStrictEqual(service.getSession(session.id).autoApproveTools, []);
  });

  it('never remembers a delete, for one tool or for the session', async () => {
    const service = serviceWith();
    const session = service.createSession({ workingDir: project });
    const pending = service.requestApproval(session.id, { tool: 'system.exec', kind: 'delete', label: 'Delete files (1 of 2)' });
    const card = await waitFor(() => [...service.approvals.values()][0]);
    assert.strictEqual(service.decideApproval(session.id, card.id, true, { alwaysTool: true, always: true }), true);
    assert.strictEqual(await pending, true);
    assert.strictEqual(session.autoApprove, false, 'a delete never turns on auto-approve');
    assert.deepStrictEqual(session.autoApproveTools, [], 'a delete is never on the per-tool list');
  });

  // ─── approval decision in the transcript ─────────────────────────────

  it('records on the tool entry why the call was allowed', async () => {
    const cases = [
      { decide: (service, session, id) => service.decideApproval(session.id, id, true), expected: 'allowed' },
      { decide: (service, session, id) => service.decideApproval(session.id, id, true, { alwaysTool: true }), expected: 'tool' },
      { decide: (service, session, id) => service.decideApproval(session.id, id, true, { always: true }), expected: 'always' },
      { decide: (service, session, id) => service.decideApproval(session.id, id, false), expected: 'denied' }
    ];

    for (const scenario of cases) {
      const router = createRouter([
        { message: { role: 'assistant', content: null, tool_calls: [toolCall('t1', 'system.exec', { command: 'echo hi' })] } },
        { message: { role: 'assistant', content: 'Finished.' } }
      ]);
      const executor = {
        async execute(name, params, context) {
          const approved = await service.requestApproval(context.sessionId, { tool: name, kind: 'action', category: 'system', label: `Run ${name}`, summary: params.command });
          if (!approved) throw new Error('Refused by the user');
          return { ok: true };
        }
      };
      const service = serviceWith({ router, executor });
      const session = service.createSession({ workingDir: project });
      const events = [];
      const turn = service.chat({ sessionId: session.id, text: 'Run it', onEvent: event => events.push(event) });
      const card = await waitFor(() => events.find(e => e.type === 'approval_request'));
      scenario.decide(service, session, card.id);
      await turn;

      const entry = session.transcript.find(item => item.type === 'tool');
      assert.strictEqual(entry.approval, scenario.expected, `approval note for ${scenario.expected}`);
      const end = events.find(e => e.type === 'tool_end');
      assert.strictEqual(end.approval, scenario.expected);
    }
  });

  it('marks an auto-approved call and leaves a free call unmarked', async () => {
    const router = createRouter([
      { message: { role: 'assistant', content: null, tool_calls: [toolCall('a1', 'system.exec', { command: 'echo hi' })] } },
      { message: { role: 'assistant', content: null, tool_calls: [toolCall('a2', 'system.info', {})] } },
      { message: { role: 'assistant', content: 'Finished.' } }
    ]);
    const executor = {
      async execute(name, params, context) {
        // system.info needs no approval at all; system.exec asks.
        if (name === 'system.exec') {
          const approved = await service.requestApproval(context.sessionId, { tool: name, kind: 'action', label: 'Run a command', summary: params.command });
          if (!approved) throw new Error('Refused');
        }
        return { ok: true };
      }
    };
    const service = serviceWith({ router, executor });
    const session = service.createSession({ workingDir: project, autoApprove: true });
    await service.chat({ sessionId: session.id, text: 'Run both' });

    const entries = session.transcript.filter(item => item.type === 'tool');
    assert.strictEqual(entries[0].approval, 'auto');
    assert.strictEqual(entries[1].approval, undefined, 'a call that needed no approval carries no note');
  });

  // ─── attachments ─────────────────────────────────────────────────────

  it('sends attachments to the model and keeps only names in the transcript', async () => {
    const router = createRouter([{ message: { role: 'assistant', content: 'Read it.' } }]);
    const service = serviceWith({ router });
    const session = service.createSession({ workingDir: project });
    const events = [];

    await service.chat({
      sessionId: session.id,
      text: 'What does this say?',
      attachments: [{ name: '../../etc/notes.txt', text: 'line one\nline two' }],
      onEvent: event => events.push(event)
    });

    const sent = router.calls[0].messages.find(message => message.role === 'user').content;
    assert.match(sent, /What does this say\?/);
    assert.match(sent, /--- Attached file: notes\.txt ---/);
    assert.match(sent, /line two/);

    const entry = session.transcript.find(item => item.type === 'user');
    assert.strictEqual(entry.text, 'What does this say?');
    assert.deepStrictEqual(entry.attachments, [{ name: 'notes.txt', chars: 17 }]);
    assert.ok(!JSON.stringify(entry).includes('line two'), 'the file body never reaches the transcript');

    const userEvent = events.find(e => e.type === 'user');
    assert.deepStrictEqual(userEvent.attachments, [{ name: 'notes.txt', chars: 17 }]);
  });

  it('refuses bad, oversized or too many attachments', async () => {
    const service = serviceWith();
    const session = service.createSession({ workingDir: project });
    const send = attachments => service.chat({ sessionId: session.id, text: 'hi', attachments });

    await assert.rejects(() => send('not-a-list'), /attachments must be a list/);
    await assert.rejects(() => send([{ name: 'a.txt', text: '   ' }]), /has no text/);
    await assert.rejects(() => send([{ name: 'a.txt', text: 'x'.repeat(MAX_ATTACHMENT_CHARS + 1) }]), /The limit is/);
    await assert.rejects(() => send(Array.from({ length: MAX_ATTACHMENTS + 1 }, () => ({ name: 'a.txt', text: 'x' }))), /Too many attachments/);
    await assert.rejects(
      () => send(Array.from({ length: 2 }, (unused, index) => ({ name: `f${index}.txt`, text: 'x'.repeat(MAX_ATTACHMENT_CHARS) }))),
      /too long/);
    // An attachment on its own, with no typed text, is a valid message.
    const result = await service.chat({ sessionId: session.id, text: '', attachments: [{ name: 'only.txt', text: 'hello' }] });
    assert.strictEqual(result.ok, true);
  });

  // ─── reconnect a running turn ────────────────────────────────────────

  it('replays a running turn so a reloaded page can rejoin it', async () => {
    let release;
    const gate = new Promise(resolve => { release = resolve; });
    const router = createRouter([
      { message: { role: 'assistant', content: null, tool_calls: [toolCall('r1', 'system.info', {})] } },
      async () => { await gate; return { message: { role: 'assistant', content: 'Back with you, Sir.' } }; }
    ]);
    const service = serviceWith({ router, executor: createExecutor() });
    const session = service.createSession({ workingDir: project });

    const turn = service.chat({ sessionId: session.id, text: 'Take your time' });
    await waitFor(() => service.events(session.id).events.some(item => item.event.type === 'tool_end'));

    const first = service.events(session.id);
    assert.strictEqual(first.running, true);
    assert.strictEqual(first.available, true);
    assert.ok(first.events.some(item => item.event.type === 'user'));
    assert.ok(first.events.every(item => item.seq > 0));

    // `since` only returns what the page has not seen.
    const later = service.events(session.id, { since: first.seq });
    assert.deepStrictEqual(later.events, []);

    release();
    await turn;

    const after = service.events(session.id, { since: first.seq });
    assert.strictEqual(after.running, false);
    assert.ok(after.events.some(item => item.event.type === 'final'));
    assert.strictEqual(service.events('jv_unknown_session').available, false);
  });

  it('keeps a turn alive for a short grace period when the page goes away', async () => {
    let release;
    const gate = new Promise(resolve => { release = resolve; });
    // The scripted model waits for the gate, and fails if the turn is aborted,
    // exactly as a real provider call would.
    const router = createRouter([request => new Promise((resolve, reject) => {
      gate.then(() => resolve({ message: { role: 'assistant', content: 'Still here.' } }));
      request.signal.addEventListener('abort', () => {
        const error = new Error('Stopped by the user');
        error.errorClass = 'cancelled';
        reject(error);
      }, { once: true });
    })]);
    const service = serviceWith({ router });
    service.detachGraceMs = 60;
    const session = service.createSession({ workingDir: project });

    const turn = service.chat({ sessionId: session.id, text: 'Keep going' });
    await waitFor(() => session.running === true);

    // The page came back inside the grace period: the turn survives.
    assert.strictEqual(service.detach(session.id), true);
    assert.strictEqual(service.attach(session.id), true);
    await delay(120);
    assert.strictEqual(session.running, true, 'a reconnect cancels the pending stop');

    // Nobody came back: the service stops the turn itself.
    assert.strictEqual(service.detach(session.id), true);
    await waitFor(() => service.stopped.has(session.id) || session.running === false, 2000);
    release();
    const result = await turn;
    assert.strictEqual(result.stopped, true);
  });

  // ─── context meter and manual compaction ─────────────────────────────

  it('reports the context size and compacts a conversation on request', async () => {
    const router = createRouter([{ message: { role: 'assistant', content: 'Noted.' } }]);
    const service = serviceWith({ router });
    const session = service.createSession({ workingDir: project });
    const events = [];
    await service.chat({ sessionId: session.id, text: 'Hello', onEvent: event => events.push(event) });

    const meter = events.find(e => e.type === 'context');
    assert.ok(meter, 'the turn reports the context size');
    assert.ok(meter.used > 0 && meter.budget > meter.used);
    assert.ok(meter.percent >= 0 && meter.percent <= 100);

    // A long conversation shrinks; the chat transcript is untouched.
    for (let i = 0; i < 40; i++) {
      session.messages.push({ role: 'user', content: `step ${i} ${'x'.repeat(4000)}` });
      session.messages.push({ role: 'assistant', content: `answer ${i} ${'y'.repeat(4000)}` });
    }
    const transcriptBefore = session.transcript.length;
    const result = service.compact(session.id);
    assert.ok(result.before > result.after, `compaction shrank ${result.before} -> ${result.after}`);
    assert.strictEqual(result.removed, result.before - result.after);
    assert.strictEqual(session.transcript.length, transcriptBefore, 'the visible transcript is not touched');
    assert.strictEqual(service.compact('jv_nothing_here'), null);
  });

  it('refuses to compact while a turn is running', async () => {
    let release;
    const gate = new Promise(resolve => { release = resolve; });
    const router = createRouter([async () => { await gate; return { message: { role: 'assistant', content: 'done' } }; }]);
    const service = serviceWith({ router });
    const session = service.createSession({ workingDir: project });
    const turn = service.chat({ sessionId: session.id, text: 'Wait' });
    await waitFor(() => session.running === true);
    assert.throws(() => service.compact(session.id), /still working/);
    release();
    await turn;
  });

  // ─── usage range ─────────────────────────────────────────────────────

  it('returns a 7-day trend by default and up to 60 days on request', async () => {
    const isolated = { ...env, DANAVAM_HOME: path.join(root, `home-range-${Date.now()}`) };
    const service = new JarvisService({
      env: isolated,
      router: createRouter([{ message: { role: 'assistant', content: 'ok' }, usage: { promptTokens: 5, completionTokens: 5 } }]),
      executor: createExecutor(),
      workingDir: project
    });
    const session = service.createSession({ workingDir: project });
    await service.chat({ sessionId: session.id, text: 'Count me' });

    const week = service.usage();
    assert.strictEqual(week.days.length, 7);
    assert.strictEqual(week.range, 7);

    const month = service.usage({ days: 30 });
    assert.strictEqual(month.days.length, 30);
    assert.strictEqual(month.range, 30);
    assert.strictEqual(month.days[29].date, week.days[6].date, 'both ranges end today');
    assert.strictEqual(month.days[29].totalTokens, 10);
    assert.strictEqual(month.days[0].totalTokens, 0);

    // Out-of-range values are clamped and nonsense falls back to the default.
    assert.strictEqual(service.usage({ days: 9999 }).days.length, 60);
    assert.strictEqual(service.usage({ days: -5 }).days.length, 1);
    assert.strictEqual(service.usage({ days: 0 }).days.length, 7);
    assert.strictEqual(service.usage({ days: 'abc' }).days.length, 7);
  });

  // ─── restart and model list ──────────────────────────────────────────

  it('continues a saved conversation after a restart instead of starting a new one', async () => {
    const isolated = { ...env, DANAVAM_HOME: path.join(root, `home-continue-${Date.now()}`) };
    const makeService = () => new JarvisService({
      env: isolated,
      router: createRouter([{ message: { role: 'assistant', content: 'Still here, Sir.' } }]),
      executor: createExecutor(),
      workingDir: project
    });

    const first = makeService();
    const session = first.createSession({ workingDir: project });
    await first.chat({ sessionId: session.id, text: 'First message' });

    const restarted = makeService();
    assert.strictEqual(restarted.sessions.has(session.id), false);
    const result = await restarted.chat({ sessionId: session.id, text: 'Second message' });
    assert.strictEqual(result.ok, true);

    const saved = jarvisStore.readSession(isolated, session.id);
    assert.strictEqual(saved.id, session.id);
    assert.ok(saved.transcript.some(item => item.type === 'user' && item.text === 'First message'));
    assert.ok(saved.transcript.some(item => item.type === 'user' && item.text === 'Second message'));
    assert.strictEqual(jarvisStore.listSessions(isolated).length, 1, 'no second conversation was created');
  });

  it('lists models and tools with the fields the UI shows', () => {
    const service = new JarvisService({
      env,
      router: {
        defaultCandidates: () => [{ provider: 'nvidia', model: 'nvidia/nemotron-3.5-lightning-30b-a3b' }],
        caps: () => ({ contextWindow: 262144, tools: true }),
        isConfigured: () => false
      },
      executor: createExecutor(),
      workingDir: project
    });

    const [model] = service.listModels();
    assert.strictEqual(model.id, 'nvidia:nvidia/nemotron-3.5-lightning-30b-a3b');
    assert.strictEqual(model.providerName, 'NVIDIA NIM');
    assert.strictEqual(model.label, 'Nemotron 3.5 Lightning 30B');
    assert.strictEqual(model.free, true);
    assert.strictEqual(model.tools, true);
    assert.ok(model.contextWindow > 0);

    const exec = service.tools().find(tool => tool.name === 'system.exec');
    assert.strictEqual(exec.category, 'system');
    assert.strictEqual(exec.risk, 'high');
    const memory = service.tools().find(tool => tool.name === 'jarvis.memory');
    assert.strictEqual(memory.risk, 'low');
  });

  it('marks browser tools unavailable when Playwright is missing', async () => {
    const executor = createExecutor();
    let scans = 0;
    executor.detectCapabilities = async () => {
      scans++;
      return { playwright: false };
    };
    const service = serviceWith({ router: createRouter(), executor });

    const tools = await service.toolsWithCapabilities();
    assert.strictEqual(scans, 1, 'capabilities are detected for the tool list');
    const browser = tools.find(tool => tool.name === 'browser.navigate');
    assert.strictEqual(browser.available, false);
    assert.match(browser.unavailableReason, /Playwright/);
    assert.strictEqual(tools.find(tool => tool.name === 'system.exec').available, true);
    assert.strictEqual(tools.find(tool => tool.name === 'jarvis.memory').available, true);

    const ready = service.tools({ playwright: true, browsers: ['chromium'] });
    assert.ok(ready.every(tool => tool.available === true));
  });

  it('asks for the browser-only scan when the executor offers one', async () => {
    const executor = createExecutor();
    const calls = [];
    executor.detectBrowserCapabilities = async () => {
      calls.push('browser');
      return { playwright: false };
    };
    executor.detectCapabilities = async () => {
      calls.push('full');
      return { playwright: true, browsers: ['chromium'] };
    };
    const service = serviceWith({ router: createRouter(), executor });

    const tools = await service.toolsWithCapabilities();
    // The panel needs Playwright only, and the full scan also probes the
    // Claude Code binary, which can take seconds to time out.
    assert.deepStrictEqual(calls, ['browser']);
    assert.strictEqual(tools.find(tool => tool.name === 'browser.navigate').available, false);
    assert.strictEqual(tools.find(tool => tool.name === 'system.exec').available, true);
  });

  it('lists every tool when capability detection throws', async () => {
    const executor = createExecutor();
    executor.detectBrowserCapabilities = async () => { throw new Error('probe failed'); };
    const service = serviceWith({ router: createRouter(), executor });

    const tools = await service.toolsWithCapabilities();
    assert.ok(tools.length > 0);
    assert.ok(tools.every(tool => tool.available !== false), 'nothing is marked unavailable');
  });
});

// ─── HTTP + SSE API ────────────────────────────────────────────────────

function collectSse(response, onEvent = null) {
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  const events = [];
  let buffer = '';
  return (async () => {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let boundary;
      while ((boundary = buffer.indexOf('\n\n')) >= 0) {
        const chunk = buffer.slice(0, boundary);
        buffer = buffer.slice(boundary + 2);
        for (const line of chunk.split(/\r?\n/)) {
          if (!line.startsWith('data:')) continue;
          let event;
          try { event = JSON.parse(line.slice(5).trim()); } catch { continue; }
          events.push(event);
          if (onEvent) await onEvent(event);
        }
      }
    }
    return events;
  })();
}

describe('jarvis studio server', () => {
  let server;
  let base;
  let service;
  let router;

  before(async () => {
    router = createRouter();
    router.defaultCandidates = () => [{ provider: 'test', model: 'fake-model' }];
    const executor = createExecutor(() => ({ ok: true, answer: 42 }));
    executor.detectCapabilities = async () => ({ playwright: false });
    service = serviceWith({ router, executor });
    server = createJarvisServer({ env, service });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    base = `http://127.0.0.1:${server.address().port}`;
  });

  after(async () => {
    if (server) await new Promise(resolve => server.close(resolve));
  });

  const call = (pathname, { method = 'GET', body, headers = {} } = {}) => fetch(base + pathname, {
    method,
    headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...headers },
    body: body ? JSON.stringify(body) : undefined
  });

  it('serves health, status, models and tools', async () => {
    assert.strictEqual((await call('/health')).status, 200);

    const status = await (await call('/jarvis/status')).json();
    assert.strictEqual(status.service, 'jarvis-studio');
    assert.strictEqual(status.workingDir, project);
    assert.ok(Array.isArray(status.models));
    assert.ok(status.tools >= 20);
    assert.deepStrictEqual(status.limits, { messageChars: 32000, attachmentChars: 24000, attachments: 6, usageDays: 60 });
    assert.ok(status.reconnect.graceMs > 0);
    assert.ok(status.reconnect.bufferedEvents > 0);
    assert.strictEqual(status.approvalTimeoutMs, 4000);

    const models = await (await call('/jarvis/models')).json();
    assert.ok(models.models.some(model => model.id === 'test:fake-model'));

    const tools = await (await call('/jarvis/tools')).json();
    assert.ok(tools.tools.some(tool => tool.name === 'system.exec'));
    assert.ok(tools.tools.some(tool => tool.name === 'jarvis.memory'));
    const browserTool = tools.tools.find(tool => tool.name === 'browser.navigate');
    assert.strictEqual(browserTool.available, false, 'the route detects capabilities');
    assert.match(browserTool.unavailableReason, /Playwright/);
    assert.strictEqual(tools.tools.find(tool => tool.name === 'system.exec').available, true);
  });

  it('creates, reads, lists and deletes a conversation', async () => {
    const created = await (await call('/jarvis/session', { method: 'POST', body: { workingDir: project, autoApprove: false } })).json();
    assert.match(created.session.id, /^jv_/);
    assert.strictEqual(created.session.workingDir, project);

    const read = await (await call(`/jarvis/session?id=${encodeURIComponent(created.session.id)}`)).json();
    assert.strictEqual(read.session.id, created.session.id);

    const list = await (await call('/jarvis/sessions')).json();
    assert.ok(list.sessions.some(item => item.id === created.session.id));

    const deleted = await call(`/jarvis/session?id=${encodeURIComponent(created.session.id)}`, { method: 'DELETE' });
    assert.strictEqual(deleted.status, 200);
    assert.strictEqual((await call(`/jarvis/session?id=${encodeURIComponent(created.session.id)}`)).status, 404);
  });

  it('requires a confirmation before a conversation widens its workspace', async () => {
    const outside = fs.mkdtempSync(path.join(root, 'outside-http-'));
    const refused = await call('/jarvis/session', { method: 'POST', body: { workingDir: outside } });
    assert.strictEqual(refused.status, 428);
    const denied = await refused.json();
    assert.strictEqual(denied.code, 'workspace_widening');
    assert.strictEqual(denied.workingDir, path.resolve(outside));

    const allowed = await call('/jarvis/session', { method: 'POST', body: { workingDir: outside, allowWidening: true } });
    assert.strictEqual(allowed.status, 201);
    const created = await allowed.json();
    assert.strictEqual(created.session.workingDir, path.resolve(outside));

    const audit = await (await call('/jarvis/audit?limit=500')).json();
    const entry = audit.entries.find(item => item.sessionId === created.session.id && item.tool === 'workspace');
    assert.ok(entry);
    assert.strictEqual(entry.approved, true);
    assert.strictEqual(entry.decidedBy, 'ui');

    // A chat that tries to widen without the flag is refused before SSE starts.
    const plain = await (await call('/jarvis/session', { method: 'POST', body: { workingDir: project } })).json();
    const chatRefused = await call('/jarvis/chat', {
      method: 'POST',
      body: { sessionId: plain.session.id, text: 'Hello', workingDir: outside }
    });
    assert.strictEqual(chatRefused.status, 428);
    assert.strictEqual((await chatRefused.json()).code, 'workspace_widening');

    const chatAllowed = await call('/jarvis/chat', {
      method: 'POST',
      body: { sessionId: plain.session.id, text: 'Hello', workingDir: outside, allowWidening: true }
    });
    assert.strictEqual(chatAllowed.status, 200);
    await collectSse(chatAllowed);
    const read = await (await call(`/jarvis/session?id=${encodeURIComponent(plain.session.id)}`)).json();
    assert.strictEqual(read.session.workingDir, path.resolve(outside));
  });

  it('streams chat events as SSE', async () => {
    const created = await (await call('/jarvis/session', { method: 'POST', body: { workingDir: project } })).json();
    const response = await call('/jarvis/chat', { method: 'POST', body: { sessionId: created.session.id, text: 'Hello' } });
    assert.strictEqual(response.status, 200);
    assert.match(response.headers.get('content-type'), /text\/event-stream/);
    const events = await collectSse(response);
    assert.ok(events.some(e => e.type === 'user' && e.text === 'Hello'));
    assert.ok(events.some(e => e.type === 'final' && e.text === 'All done, Sir.'));
    assert.ok(events.some(e => e.type === 'done'));
  });

  it('sends an approval card over SSE and continues after the UI approves', async () => {
    let chatService;
    const executor = createExecutor(async (name, params, context) => {
      const approved = await chatService.requestApproval(context.sessionId, {
        kind: 'action', label: 'Deploy the site', risk: 'high', summary: 'deploy now', tool: name
      });
      if (!approved) throw new Error('Denied');
      return { deployed: true };
    });
    const approvalRouter = createRouter([
      { message: { role: 'assistant', content: '', tool_calls: [toolCall('call_sse', 'system.exec', { command: 'deploy now' })] } },
      { message: { role: 'assistant', content: 'Deployed, Sir.' } }
    ]);
    chatService = serviceWith({ router: approvalRouter, executor });
    const chatServer = createJarvisServer({ env, service: chatService });
    await new Promise(resolve => chatServer.listen(0, '127.0.0.1', resolve));
    const chatBase = `http://127.0.0.1:${chatServer.address().port}`;

    try {
      const created = await (await fetch(chatBase + '/jarvis/session', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ workingDir: project })
      })).json();

      const response = await fetch(chatBase + '/jarvis/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sessionId: created.session.id, text: 'Deploy it' })
      });

      const events = await collectSse(response, async event => {
        if (event.type !== 'approval_request') return;
        const answer = await fetch(chatBase + '/jarvis/approve', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ sessionId: created.session.id, id: event.id, approved: true })
        });
        assert.strictEqual(answer.status, 200);
      });

      assert.ok(events.some(e => e.type === 'approval_request'));
      assert.ok(events.some(e => e.type === 'approval_result' && e.approved === true));
      assert.ok(events.some(e => e.type === 'final' && e.text === 'Deployed, Sir.'));
    } finally {
      await new Promise(resolve => chatServer.close(resolve));
    }
  });

  it('allows every action for the session from one approval', async () => {
    const created = await (await call('/jarvis/session', { method: 'POST', body: { workingDir: project } })).json();
    const waiting = service.requestApproval(created.session.id, {
      kind: 'action', label: 'Run the tests', risk: 'high', summary: 'npm test', tool: 'system.exec'
    });
    const pending = [...service.approvals.values()].find(item => item.sessionId === created.session.id);
    const answer = await call('/jarvis/approve', {
      method: 'POST',
      body: { sessionId: created.session.id, id: pending.id, approved: true, always: true }
    });
    assert.strictEqual(answer.status, 200);
    assert.deepStrictEqual(await answer.json(), { ok: true, autoApprove: true, autoApproveTools: [] });
    assert.strictEqual(await waiting, true);

    const read = await (await call(`/jarvis/session?id=${encodeURIComponent(created.session.id)}`)).json();
    assert.strictEqual(read.session.autoApprove, true);
  });

  it('adds and forgets personal memory over HTTP', async () => {
    const added = await (await call('/jarvis/memory', { method: 'POST', body: { action: 'add', text: 'My project is Danavam.' } })).json();
    assert.ok(added.fact.id);
    const list = await (await call('/jarvis/memory')).json();
    assert.ok(list.facts.some(fact => /Danavam/.test(fact.text)));

    await call('/jarvis/memory', { method: 'POST', body: { action: 'forget', id: added.fact.id } });
    const after = await (await call('/jarvis/memory')).json();
    assert.ok(!after.facts.some(fact => fact.id === added.fact.id));
  });

  it('shows recent approval decisions, newest first, with redacted text', async () => {
    const auto = service.createSession({ workingDir: project, autoApprove: true });
    const allowed = await service.requestApproval(auto.id, {
      kind: 'action', label: 'Publish the site', risk: 'high',
      summary: 'deploy with sk-abcdefghijklmnopqrstuvwx', tool: 'system.exec'
    });
    assert.strictEqual(allowed, true);

    const manual = service.createSession({ workingDir: project });
    const waiting = service.requestApproval(manual.id, {
      kind: 'action', label: 'Push to main', risk: 'high', summary: 'git push origin main', tool: 'system.exec'
    });
    const approvalId = [...service.approvals.keys()].pop();
    assert.strictEqual(service.decideApproval(manual.id, approvalId, false, { by: 'ui', note: 'later' }), true);
    assert.strictEqual(await waiting, false);

    const response = await call('/jarvis/audit?limit=2');
    assert.strictEqual(response.status, 200);
    const { entries, total, matched } = await response.json();
    assert.strictEqual(entries.length, 2);
    assert.ok(total >= 2);
    assert.strictEqual(matched, total, 'no filter matches the whole log');

    const [denied, automatic] = entries;
    assert.strictEqual(denied.approved, false);
    assert.strictEqual(denied.decidedBy, 'ui');
    assert.strictEqual(denied.tool, 'system.exec');
    assert.strictEqual(denied.summary, 'git push origin main');
    assert.strictEqual(denied.note, 'later');
    assert.match(denied.at, /^\d{4}-\d{2}-\d{2}T/);

    assert.strictEqual(automatic.approved, true);
    assert.strictEqual(automatic.decidedBy, 'auto-approve');
    assert.strictEqual(automatic.label, 'Publish the site');
    assert.strictEqual(automatic.summary, 'deploy with [redacted]');

    const single = await (await call('/jarvis/audit?limit=1')).json();
    assert.strictEqual(single.entries.length, 1);
    assert.strictEqual(single.entries[0].approvalId, denied.approvalId);

    const counted = await (await call('/jarvis/audit?countOnly=1')).json();
    assert.deepStrictEqual(counted.entries, [], 'a count-only request returns no rows');
    assert.strictEqual(counted.total, total);
    assert.strictEqual(counted.matched, total);

    const older = await (await call('/jarvis/audit?limit=1&offset=1')).json();
    assert.strictEqual(older.entries.length, 1);
    assert.strictEqual(older.entries[0].approvalId, automatic.approvalId, 'offset continues the newest-first list');
    assert.strictEqual(older.total, total);

    const badOffset = await (await call('/jarvis/audit?limit=1&offset=nonsense')).json();
    assert.strictEqual(badOffset.entries[0].approvalId, denied.approvalId, 'a bad offset starts at the first page');
    const negativeOffset = await (await call('/jarvis/audit?limit=1&offset=-4')).json();
    assert.strictEqual(negativeOffset.entries[0].approvalId, denied.approvalId, 'a negative offset is clamped to zero');

    const nonsense = await call('/jarvis/audit?limit=nonsense');
    assert.strictEqual(nonsense.status, 200);
    assert.ok(Array.isArray((await nonsense.json()).entries));
  });

  it('filters audit log by approved status and auto-approved, returns total', async () => {
    // Filter by approved=true
    const approvedResp = await call('/jarvis/audit?approved=true');
    assert.strictEqual(approvedResp.status, 200);
    const approvedData = await approvedResp.json();
    assert.ok(typeof approvedData.total === 'number');
    assert.ok(typeof approvedData.matched === 'number');
    assert.ok(approvedData.matched <= approvedData.total);
    assert.ok(approvedData.matched >= approvedData.entries.length);
    assert.ok(Array.isArray(approvedData.entries));
    for (const entry of approvedData.entries) {
      assert.strictEqual(entry.approved, true);
    }

    // Filter by approved=false
    const deniedResp = await call('/jarvis/audit?approved=false');
    assert.strictEqual(deniedResp.status, 200);
    const deniedData = await deniedResp.json();
    assert.ok(typeof deniedData.total === 'number');
    assert.ok(typeof deniedData.matched === 'number');
    for (const entry of deniedData.entries) {
      assert.strictEqual(entry.approved, false);
    }

    // The Denied panel filter uses `outcome`, which leaves timeouts and
    // cancellations out although they are also approved=false.
    jarvisStore.audit(env, { approvalId: 'ap_filter_timeout', approved: false, decidedBy: 'timeout' });
    jarvisStore.audit(env, { approvalId: 'ap_filter_cancelled', approved: false, decidedBy: 'cancelled' });
    jarvisStore.audit(env, { approvalId: 'ap_filter_cleared', approved: false, decidedBy: 'ui', outcome: 'cleared', label: 'Per-tool approvals cleared' });
    jarvisStore.audit(env, { approvalId: 'ap_filter_changed', approved: true, decidedBy: 'ui', outcome: 'changed', label: 'Workspace widened' });
    const outcomeResp = await call('/jarvis/audit?outcome=denied&limit=500');
    assert.strictEqual(outcomeResp.status, 200);
    const outcomeData = await outcomeResp.json();
    assert.ok(outcomeData.matched >= 1);
    assert.ok(!outcomeData.entries.some(entry => entry.approvalId === 'ap_filter_timeout'));
    assert.ok(!outcomeData.entries.some(entry => entry.approvalId === 'ap_filter_cancelled'));
    assert.ok(!outcomeData.entries.some(entry => entry.approvalId === 'ap_filter_cleared'));
    assert.ok(!outcomeData.entries.some(entry => entry.approvalId === 'ap_filter_changed'));
    for (const entry of outcomeData.entries) {
      assert.strictEqual(entry.approved, false);
      assert.notStrictEqual(entry.decidedBy, 'timeout');
      assert.notStrictEqual(entry.decidedBy, 'cancelled');
      assert.notStrictEqual(entry.outcome, 'cleared');
    }

    const timeoutResp = await call('/jarvis/audit?outcome=timeout&limit=500');
    assert.strictEqual(timeoutResp.status, 200);
    const timeoutData = await timeoutResp.json();
    assert.ok(timeoutData.entries.some(entry => entry.approvalId === 'ap_filter_timeout'));
    for (const entry of timeoutData.entries) assert.strictEqual(entry.decidedBy, 'timeout');

    const cancelledResp = await call('/jarvis/audit?outcome=cancelled&limit=500');
    assert.strictEqual(cancelledResp.status, 200);
    const cancelledData = await cancelledResp.json();
    assert.ok(cancelledData.entries.some(entry => entry.approvalId === 'ap_filter_cancelled'));
    for (const entry of cancelledData.entries) assert.strictEqual(entry.decidedBy, 'cancelled');

    const clearedResp = await call('/jarvis/audit?outcome=cleared&limit=500');
    assert.strictEqual(clearedResp.status, 200);
    const clearedData = await clearedResp.json();
    assert.ok(clearedData.entries.some(entry => entry.approvalId === 'ap_filter_cleared'));
    for (const entry of clearedData.entries) {
      assert.ok(entry.outcome === 'cleared' || entry.label === 'Per-tool approvals cleared');
    }

    const changedResp = await call('/jarvis/audit?outcome=changed&limit=500');
    assert.strictEqual(changedResp.status, 200);
    const changedData = await changedResp.json();
    assert.ok(changedData.entries.some(entry => entry.approvalId === 'ap_filter_changed'));
    for (const entry of changedData.entries) {
      assert.ok(entry.outcome === 'changed' || entry.label === 'Workspace widened');
    }

    const settingsResp = await call('/jarvis/audit?outcome=settings&limit=500');
    assert.strictEqual(settingsResp.status, 200);
    const settingsData = await settingsResp.json();
    assert.ok(settingsData.entries.some(entry => entry.approvalId === 'ap_filter_cleared'));
    assert.ok(settingsData.entries.some(entry => entry.approvalId === 'ap_filter_changed'));
    for (const entry of settingsData.entries) {
      assert.ok(
        entry.outcome === 'cleared' || entry.outcome === 'changed'
        || entry.label === 'Per-tool approvals cleared' || entry.label === 'Workspace widened'
      );
    }
    assert.ok(!settingsData.entries.some(entry => entry.approvalId === 'ap_filter_timeout'));
    assert.ok(!settingsData.entries.some(entry => entry.approvalId === 'ap_filter_cancelled'));

    const approvedOutcomeResp = await call('/jarvis/audit?outcome=approved&limit=500');
    assert.strictEqual(approvedOutcomeResp.status, 200);
    const approvedOutcomeData = await approvedOutcomeResp.json();
    assert.ok(!approvedOutcomeData.entries.some(entry => entry.approvalId === 'ap_filter_changed'));

    // The legacy boolean parameters agree with the outcome labels: a widening
    // is not an approval and a clear is not a denial.
    const legacyApprovedResp = await call('/jarvis/audit?approved=true&limit=500');
    assert.strictEqual(legacyApprovedResp.status, 200);
    const legacyApprovedData = await legacyApprovedResp.json();
    assert.ok(!legacyApprovedData.entries.some(entry => entry.approvalId === 'ap_filter_changed'));
    assert.ok(!legacyApprovedData.entries.some(entry => entry.label === 'Workspace widened'));
    const legacyDeniedResp = await call('/jarvis/audit?approved=false&limit=500');
    assert.strictEqual(legacyDeniedResp.status, 200);
    const legacyDeniedData = await legacyDeniedResp.json();
    assert.ok(!legacyDeniedData.entries.some(entry => entry.approvalId === 'ap_filter_cleared'));
    assert.ok(!legacyDeniedData.entries.some(entry => entry.label === 'Per-tool approvals cleared'));

    // Filter by autoApproved=true
    const autoResp = await call('/jarvis/audit?autoApproved=true');
    assert.strictEqual(autoResp.status, 200);
    const autoData = await autoResp.json();
    assert.ok(typeof autoData.total === 'number');
    assert.ok(typeof autoData.matched === 'number');
    for (const entry of autoData.entries) {
      assert.strictEqual(entry.decidedBy, 'auto-approve');
    }

    // Filter by autoApproved=false
    const manualResp = await call('/jarvis/audit?autoApproved=false');
    assert.strictEqual(manualResp.status, 200);
    const manualData = await manualResp.json();
    assert.ok(typeof manualData.total === 'number');
    assert.ok(typeof manualData.matched === 'number');
    for (const entry of manualData.entries) {
      assert.notStrictEqual(entry.decidedBy, 'auto-approve');
    }

    // Combined filter
    const combinedResp = await call('/jarvis/audit?approved=true&autoApproved=true');
    assert.strictEqual(combinedResp.status, 200);
    const combinedData = await combinedResp.json();
    assert.ok(typeof combinedData.total === 'number');
    assert.ok(typeof combinedData.matched === 'number');
    for (const entry of combinedData.entries) {
      assert.strictEqual(entry.approved, true);
      assert.strictEqual(entry.decidedBy, 'auto-approve');
    }
  });

  it('refuses cross-origin, non-JSON and invalid requests', async () => {
    const crossOrigin = await call('/jarvis/session', { method: 'POST', body: { workingDir: project }, headers: { Origin: 'http://evil.example' } });
    assert.strictEqual(crossOrigin.status, 403);

    const wrongType = await fetch(base + '/jarvis/session', { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: 'hi' });
    assert.strictEqual(wrongType.status, 415);

    const badJson = await fetch(base + '/jarvis/session', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{oops' });
    assert.strictEqual(badJson.status, 400);

    const missing = await (await call('/jarvis/chat', { method: 'POST', body: {} })).json();
    assert.match(missing.error, /sessionId/);

    assert.strictEqual((await call('/package.json')).status, 404);
  });

  it('refuses a cross-origin GET /jarvis/events, which re-attaches a turn', async () => {
    // Every other GET only reads, so it stays open to the CLI with no Origin.
    // This one cancels a pending stop, so a page on another site must not
    // reach it even though it can never read the reply.
    const made = await (await call('/jarvis/session', { method: 'POST', body: { workingDir: project } })).json();
    const id = made.session.id;

    const hostile = await call(`/jarvis/events?id=${id}`, { headers: { Origin: 'http://evil.example' } });
    assert.strictEqual(hostile.status, 403);
    assert.strictEqual((await hostile.json()).error, 'Cross-origin request refused');

    // The studio's own page, and the CLI with no Origin at all, still work.
    assert.strictEqual((await call(`/jarvis/events?id=${id}`, { headers: { Origin: base } })).status, 200);
    assert.strictEqual((await call(`/jarvis/events?id=${id}`)).status, 200);

    // A read-only GET is unaffected by the stricter rule.
    assert.strictEqual((await call('/jarvis/status', { headers: { Origin: 'http://evil.example' } })).status, 200);
    assert.strictEqual((await call('/jarvis/usage', { headers: { Origin: 'http://evil.example' } })).status, 200);
  });

  it('refuses a non-loopback Host header (DNS rebinding)', async () => {
    const request = hostHeader => new Promise((resolve, reject) => {
      const req = http.request({
        host: '127.0.0.1',
        port: server.address().port,
        path: '/health',
        headers: { Host: hostHeader }
      }, response => {
        let body = '';
        response.on('data', chunk => { body += chunk; });
        response.on('end', () => resolve({ status: response.statusCode, body }));
      });
      req.on('error', reject);
      req.end();
    });

    assert.strictEqual((await request('evil.example:8084')).status, 403);
    assert.strictEqual((await request(`127.0.0.1:${server.address().port}`)).status, 200);
    assert.strictEqual((await request(`localhost:${server.address().port}`)).status, 200);
  });

  it('rejects an oversized body with 413', async () => {
    const big = 'x'.repeat(1024 * 1024 + 64);
    const response = await call('/jarvis/session', { method: 'POST', body: { text: big } });
    assert.strictEqual(response.status, 413);
  });


  it('answers every memory action and keeps running after a bad one', async () => {
    const added = await (await call('/jarvis/memory', { method: 'POST', body: { action: 'add', text: 'The user likes dark themes.' } })).json();
    const id = added.fact.id;

    const edited = await call('/jarvis/memory', { method: 'POST', body: { action: 'edit', id, newText: 'The user likes a dark theme.' } });
    assert.strictEqual(edited.status, 200);
    const editedBody = await edited.json();
    assert.strictEqual(editedBody.ok, true, 'the awaited result reaches the client');
    assert.strictEqual(editedBody.remembered, 'The user likes a dark theme.');
    assert.ok(editedBody.facts.some(fact => fact.text === 'The user likes a dark theme.'));

    const found = await (await call('/jarvis/memory', { method: 'POST', body: { action: 'search', query: 'dark' } })).json();
    assert.ok(found.count >= 1);

    const exported = await (await call('/jarvis/memory', { method: 'POST', body: { action: 'export' } })).json();
    assert.ok(Array.isArray(exported.facts));

    // A rejected action answers 400 and the server must still be alive: this
    // used to be an unhandled rejection.
    const missing = await call('/jarvis/memory', { method: 'POST', body: { action: 'edit', id: 'mem_nope', newText: 'x' } });
    assert.strictEqual(missing.status, 400);
    assert.match((await missing.json()).error, /not found/i);

    const unconfirmed = await call('/jarvis/memory', { method: 'POST', body: { action: 'forgetAll' } });
    assert.strictEqual(unconfirmed.status, 400);

    const bad = await call('/jarvis/memory', { method: 'POST', body: { action: 'nonsense' } });
    assert.strictEqual(bad.status, 400);
    assert.strictEqual((await call('/health')).status, 200, 'the server survived every refusal');

    const wiped = await (await call('/jarvis/memory', { method: 'POST', body: { action: 'forgetAll', confirm: true } })).json();
    assert.strictEqual(wiped.count, 0);
  });

  it('renames a conversation over PATCH and refuses a non-JSON PATCH', async () => {
    const created = await (await call('/jarvis/session', { method: 'POST', body: { workingDir: project } })).json();
    const renamed = await call('/jarvis/session', { method: 'PATCH', body: { id: created.session.id, title: '  Morning brief  ' } });
    assert.strictEqual(renamed.status, 200);
    assert.strictEqual((await renamed.json()).session.title, 'Morning brief');

    const listed = await (await call('/jarvis/sessions')).json();
    assert.ok(listed.sessions.some(item => item.id === created.session.id && item.title === 'Morning brief'));

    assert.strictEqual((await call('/jarvis/session', { method: 'PATCH', body: { id: created.session.id } })).status, 400);
    assert.strictEqual((await call('/jarvis/session', { method: 'PATCH', body: { id: 'jv_missing_one', title: 'x' } })).status, 404);

    const noJson = await fetch(`${base}/jarvis/session`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'text/plain' },
      body: 'id=1'
    });
    assert.strictEqual(noJson.status, 415, 'a state-changing request must send JSON');
  });

  it('serves a usage range, a replay buffer and manual compaction', async () => {
    const week = await (await call('/jarvis/usage')).json();
    assert.strictEqual(week.days.length, 7);
    assert.strictEqual(week.range, 7);

    const month = await (await call('/jarvis/usage?days=30')).json();
    assert.strictEqual(month.days.length, 30);
    assert.strictEqual(month.maxRange, 60);
    assert.strictEqual((await (await call('/jarvis/usage?days=99999')).json()).days.length, 60);

    const created = await (await call('/jarvis/session', { method: 'POST', body: { workingDir: project } })).json();
    const sessionId = created.session.id;

    assert.strictEqual((await call('/jarvis/events')).status, 400);
    const empty = await (await call(`/jarvis/events?id=${sessionId}`)).json();
    assert.strictEqual(empty.running, false);
    assert.strictEqual(empty.available, false);

    const chat = await call('/jarvis/chat', { method: 'POST', body: { sessionId, text: 'Say hello' } });
    await collectSse(chat);

    const replay = await (await call(`/jarvis/events?id=${sessionId}`)).json();
    assert.strictEqual(replay.running, false);
    assert.ok(replay.events.some(item => item.event.type === 'final'));
    const tail = await (await call(`/jarvis/events?id=${sessionId}&since=${replay.seq}`)).json();
    assert.deepStrictEqual(tail.events, []);

    const compacted = await call('/jarvis/compact', { method: 'POST', body: { sessionId } });
    assert.strictEqual(compacted.status, 200);
    const body = await compacted.json();
    assert.ok(body.before >= body.after);
    assert.strictEqual((await call('/jarvis/compact', { method: 'POST', body: {} })).status, 400);
    assert.strictEqual((await call('/jarvis/compact', { method: 'POST', body: { sessionId: 'jv_missing_two' } })).status, 404);
  });

  it('allows one tool for a conversation and clears the list again', async () => {
    const created = await (await call('/jarvis/session', { method: 'POST', body: { workingDir: project } })).json();
    const sessionId = created.session.id;

    const waiting = service.requestApproval(sessionId, { tool: 'browser.content', kind: 'action', label: 'Read the page', summary: 'read https://example.com' });
    const pending = await waitFor(() => [...service.approvals.values()].find(item => item.sessionId === sessionId));

    const answer = await call('/jarvis/approve', {
      method: 'POST',
      body: { sessionId, id: pending.id, approved: true, alwaysTool: true }
    });
    assert.strictEqual(answer.status, 200);
    const decided = await answer.json();
    assert.strictEqual(decided.autoApprove, false, 'one tool is not the whole session');
    assert.deepStrictEqual(decided.autoApproveTools, ['browser.content']);
    assert.strictEqual(await waiting, true);

    // The same tool now runs without a card; another tool still asks.
    assert.strictEqual(await service.requestApproval(sessionId, { tool: 'browser.content', kind: 'action', label: 'Read again' }), true);
    const second = service.requestApproval(sessionId, { tool: 'system.exec', kind: 'action', label: 'Run a command' });
    const stillAsking = await waitFor(() => [...service.approvals.values()].find(item => item.info.tool === 'system.exec'));
    assert.ok(stillAsking);
    service.decideApproval(sessionId, stillAsking.id, false);
    assert.strictEqual(await second, false);

    const cleared = await call('/jarvis/approvals/clear', { method: 'POST', body: { sessionId } });
    assert.strictEqual(cleared.status, 200);
    assert.deepStrictEqual((await cleared.json()).cleared, ['browser.content']);
    assert.strictEqual((await call('/jarvis/approvals/clear', { method: 'POST', body: {} })).status, 400);

    const { entries } = jarvisStore.readAudit(env, { limit: 100 });
    assert.ok(entries.some(entry => entry.tool === 'browser.content' && entry.decidedBy === 'auto-approve'));
    const clearedLine = entries.find(entry => entry.label === 'Per-tool approvals cleared');
    assert.ok(clearedLine);
    assert.strictEqual(clearedLine.outcome, 'cleared');
  });

  it('accepts structured attachments and refuses a bad one', async () => {
    const created = await (await call('/jarvis/session', { method: 'POST', body: { workingDir: project } })).json();
    const sessionId = created.session.id;

    const response = await call('/jarvis/chat', {
      method: 'POST',
      body: { sessionId, text: 'Summarise this', attachments: [{ name: 'report.md', text: '# Report\nAll clear.' }] }
    });
    const events = await collectSse(response);
    const userEvent = events.find(event => event.type === 'user');
    assert.strictEqual(userEvent.text, 'Summarise this');
    assert.deepStrictEqual(userEvent.attachments, [{ name: 'report.md', chars: 19 }]);

    const read = await (await call(`/jarvis/session?id=${encodeURIComponent(sessionId)}`)).json();
    const entry = read.session.transcript.find(item => item.type === 'user');
    assert.deepStrictEqual(entry.attachments, [{ name: 'report.md', chars: 19 }]);
    assert.ok(!JSON.stringify(read.session.transcript).includes('All clear.'), 'the file body is not in the transcript');

    const refused = await call('/jarvis/chat', {
      method: 'POST',
      body: { sessionId, text: 'And this', attachments: [{ name: 'empty.txt', text: '' }] }
    });
    const refusedEvents = await collectSse(refused);
    assert.ok(refusedEvents.some(event => event.type === 'error' && /no text/.test(event.message)));
  });

  it('serves the studio UI', async () => {
    const response = await call('/');
    assert.strictEqual(response.status, 200);
    const html = await response.text();
    assert.match(html, /J\.A\.R\.V\.I\.S\./);
    assert.match(html, /jarvis-studio\.js/);
    assert.match(html, /id="auditBtn"/);
    assert.match(html, /id="auditModal"/);
  });
});
