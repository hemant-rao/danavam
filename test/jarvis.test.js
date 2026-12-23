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
const { createJarvisServer, formatBuildLabel, _internal: studioInternals } = require('../lib/jarvis-studio-server');
const edgeTts = require('../lib/edge-tts');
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

function serviceWith({ router, executor, approvalTimeoutMs = 4000, maxTurns = 12 } = {}) {
  return new JarvisService({
    env,
    router: router || createRouter(),
    executor: executor || createExecutor(),
    workingDir: project,
    approvalTimeoutMs,
    maxTurns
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

  it('edits a fact in one place and keeps its id, date and source', () => {
    const first = jarvisStore.addFact(env, 'Likes tea.', { source: 'import', createdAt: '2025-03-04T05:06:07.000Z' });
    const second = jarvisStore.addFact(env, 'Lives in Pune.');
    const edited = jarvisStore.editFact(env, { id: first.id, text: '  Likes   green tea.  ' });
    assert.strictEqual(edited.fact.id, first.id);
    assert.strictEqual(edited.fact.text, 'Likes green tea.');
    assert.strictEqual(edited.fact.createdAt, first.createdAt);
    assert.strictEqual(edited.fact.source, 'import');
    assert.strictEqual(edited.merged, false);
    assert.strictEqual(edited.changed, true);
    const facts = jarvisStore.readMemory(env);
    assert.deepStrictEqual(facts.map(f => f.id), [first.id, second.id], 'keeps its id and place');
    assert.strictEqual(facts[0].text, 'Likes green tea.');

    // A blank or missing replacement is refused before anything is written.
    assert.throws(
      () => jarvisStore.editFact(env, { id: first.id, text: '   ' }),
      error => error.status === 400 && /Memory text is required/.test(error.message)
    );
    assert.throws(
      () => jarvisStore.editFact(env, { id: 'mem_nope', text: 'x' }),
      error => error.status === 400 && /not found/i.test(error.message)
    );
    assert.strictEqual(jarvisStore.readMemory(env)[0].text, 'Likes green tea.');

    // Editing to text another fact already has merges instead of duplicating.
    const merged = jarvisStore.editFact(env, { id: first.id, text: 'Lives in Pune.' });
    assert.strictEqual(merged.merged, true);
    assert.strictEqual(merged.fact.id, second.id);
    assert.deepStrictEqual(jarvisStore.readMemory(env).map(f => f.id), [second.id]);

    jarvisStore.forgetFact(env, { id: second.id });
  });

  it('repairs facts without a unique id so they can be edited and forgotten', () => {
    const isolated = { ...env, DANAVAM_HOME: path.join(root, `home-memory-repair-${Date.now()}`) };
    const file = jarvisStore.memoryFile(isolated);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify([
      { text: 'Hand-edited fact.' },
      { id: '', text: 'Another old fact.', createdAt: '2025-03-04T05:06:07.000Z', source: 'import' },
      { id: 'mem_same', text: 'First copy.' },
      { id: 'mem_same', text: 'Second copy.' },
      { text: '   ' }
    ]));

    const facts = jarvisStore.readMemory(isolated);
    assert.strictEqual(facts.length, 4);
    assert.ok(facts.every(f => /^mem_/.test(f.id)), 'every fact gets an id');
    assert.strictEqual(new Set(facts.map(f => f.id)).size, 4, 'duplicate ids are split');
    assert.strictEqual(facts[1].createdAt, '2025-03-04T05:06:07.000Z');
    assert.strictEqual(facts[1].source, 'import');

    // The repaired ids are written back, so later reads and mutations agree.
    assert.deepStrictEqual(jarvisStore.readMemory(isolated).map(f => f.id), facts.map(f => f.id));
    const edited = jarvisStore.editFact(isolated, { id: facts[0].id, text: 'Edited hand-edited fact.' });
    assert.strictEqual(edited.fact.id, facts[0].id);
    assert.strictEqual(edited.fact.text, 'Edited hand-edited fact.');
    const forgotten = jarvisStore.forgetFact(isolated, { id: facts[2].id });
    assert.strictEqual(forgotten.removed, 1, 'forgetting one duplicate leaves the other');
    assert.deepStrictEqual(jarvisStore.readMemory(isolated).map(f => f.text), [
      'Edited hand-edited fact.',
      'Another old fact.',
      'Second copy.'
    ]);
  });

  it('imports memory facts in one batch and refuses a bad entry before saving', () => {
    const isolated = { ...env, DANAVAM_HOME: path.join(root, `home-memory-import-${Date.now()}`) };
    const existing = jarvisStore.addFact(isolated, 'Existing fact.');

    // A valid entry before a blank or null one must not be saved on its own.
    assert.throws(
      () => jarvisStore.importFacts(isolated, [{ text: 'Partial before blank.' }, { text: '   ' }]),
      error => error.status === 400 && /Memory text is required/.test(error.message)
    );
    assert.throws(
      () => jarvisStore.importFacts(isolated, [{ text: 'Partial before null.' }, null]),
      error => error.status === 400 && /must be an object with text/.test(error.message)
    );
    assert.throws(
      () => jarvisStore.importFacts(isolated, null),
      error => error.status === 400 && /facts array/.test(error.message)
    );
    assert.deepStrictEqual(jarvisStore.readMemory(isolated), [existing], 'nothing was written by a failed import');

    const result = jarvisStore.importFacts(isolated, [
      { text: ' existing   fact. ' },
      { text: '  First   imported.  ', source: 'import', createdAt: '2025-03-04T05:06:07.000Z' },
      { text: 'First imported.' },
      { text: 'Second imported.', createdAt: 'not a date' }
    ]);
    assert.strictEqual(result.imported, 2, 'existing facts and duplicates in the batch are skipped');
    assert.strictEqual(result.facts.length, 3);
    const facts = jarvisStore.readMemory(isolated);
    assert.deepStrictEqual(facts.map(f => f.text), ['Existing fact.', 'First imported.', 'Second imported.']);
    assert.strictEqual(facts[0].id, existing.id, 'the existing fact keeps its id');
    assert.strictEqual(facts[1].source, 'import');
    assert.strictEqual(facts[1].createdAt, '2025-03-04T05:06:07.000Z');
    assert.ok(!Number.isNaN(new Date(facts[2].createdAt).getTime()), 'a bad date falls back to now');
    assert.strictEqual(new Set(facts.map(f => f.id)).size, 3);

    const again = jarvisStore.importFacts(isolated, [{ text: 'First imported.' }]);
    assert.strictEqual(again.imported, 0);
    assert.strictEqual(again.facts.length, 3);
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

  it('shows a screenshot to a vision model only after every tool message of the turn', async () => {
    // An assistant message with tool_calls must be followed by one tool
    // message per tool_call_id. The screenshot goes to the model as an image
    // part in a user message, so pushing it between the two tool messages made
    // the provider reject the next request outright. It must come last.
    const uri = 'data:image/jpeg;base64,' + Buffer.alloc(600, 3).toString('base64');
    const router = {
      calls: [],
      defaultCandidates: () => [{ provider: 'test', model: 'fake-vision' }],
      caps: () => ({ contextWindow: 32768, maxOutput: 2048, tools: true, vision: true }),
      isConfigured: provider => provider === 'test',
      chat: async request => {
        router.calls.push(request);
        if (router.calls.length === 1) {
          return {
            message: {
              role: 'assistant',
              content: 'Looking at the screen and the folder.',
              tool_calls: [
                { id: 'call_shot', function: { name: 'desktop.observe', arguments: '{}' } },
                { id: 'call_list', function: { name: 'system.list', arguments: '{"path":"."}' } }
              ]
            },
            usage: { promptTokens: 5, completionTokens: 5 },
            finishReason: 'tool_calls',
            provider: 'test',
            model: 'fake-vision',
            attempts: 1,
            fallbacks: []
          };
        }
        return {
          message: { role: 'assistant', content: 'Seen it, Sir.' },
          usage: { promptTokens: 5, completionTokens: 5 },
          finishReason: 'stop',
          provider: 'test',
          model: 'fake-vision',
          attempts: 1,
          fallbacks: []
        };
      }
    };
    const executor = createExecutor(name => (name === 'desktop.observe'
      ? { base64: uri, width: 1280, height: 720, size: 600 }
      : { ok: true, entries: [] }));
    const service = new JarvisService({
      env: { ...env, DANAVAM_HOME: path.join(root, `home-image-order-${Date.now()}`) },
      router,
      executor,
      workingDir: project
    });
    const session = service.createSession({ workingDir: project, autoApprove: true });
    const events = [];
    await service.chat({ sessionId: session.id, text: 'Look at my screen', onEvent: e => events.push(e) });

    const shape = session.messages.map(m => `${m.role}${m.tool_calls ? '+tool_calls' : ''}${Array.isArray(m.content) ? '+image' : ''}`);
    const start = shape.indexOf('assistant+tool_calls');
    assert.ok(start >= 0, 'the assistant turn with tool calls is kept');
    assert.deepStrictEqual(shape.slice(start, start + 4), [
      'assistant+tool_calls', 'tool', 'tool', 'user+image'
    ], 'both tool messages come before the picture');
    // Every tool_call_id is answered before anything else is pushed.
    assert.deepStrictEqual(
      session.messages.slice(start + 1, start + 3).map(m => m.tool_call_id),
      ['call_shot', 'call_list']
    );
    // The picture itself is the screenshot, and the tool message only has its
    // metadata.
    const picture = session.messages[start + 3];
    assert.strictEqual(picture.content[1].image_url.url, uri);
    const toolBody = JSON.parse(session.messages[start + 1].content);
    assert.strictEqual(toolBody.base64, undefined);
    assert.strictEqual(toolBody.imageOmitted, true);
    assert.strictEqual(events.filter(e => e.type === 'image').length, 1);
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

  it('keeps the step-limit wrap-up answer in the conversation history', async () => {
    const router = createRouter([
      { message: { role: 'assistant', content: 'Checking.', tool_calls: [toolCall('call_limit', 'system.info')] } },
      { message: { role: 'assistant', content: 'Step limit wrap-up, Sir.' } },
      { message: { role: 'assistant', content: 'Following up, Sir.' } }
    ]);
    const service = serviceWith({
      router,
      executor: createExecutor(() => ({ platform: 'win32' })),
      maxTurns: 1
    });
    const session = service.createSession({ workingDir: project });
    const events = [];

    const first = await service.chat({
      sessionId: session.id,
      text: 'Run a long task',
      onEvent: event => events.push(event)
    });

    assert.strictEqual(first.ok, true);
    assert.strictEqual(first.text, 'Step limit wrap-up, Sir.');
    const final = events.find(event => event.type === 'final');
    assert.strictEqual(final.limitReached, true);
    assert.strictEqual(router.calls.length, 2, 'one tool turn plus the wrap-up call');
    const wrapUp = session.messages[session.messages.length - 1];
    assert.strictEqual(wrapUp.role, 'assistant');
    assert.strictEqual(wrapUp.content, 'Step limit wrap-up, Sir.');

    await service.chat({ sessionId: session.id, text: 'What did you find?' });

    assert.strictEqual(router.calls.length, 3);
    assert.ok(
      router.calls[2].messages.some(message => message.role === 'assistant' && message.content === 'Step limit wrap-up, Sir.'),
      'the next turn sees its own wrap-up answer'
    );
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

  it('carries the Freefall provider and decider on a desktop approval event', async () => {
    const service = serviceWith({ approvalTimeoutMs: 60000 });
    const session = service.createSession({ workingDir: project });
    const events = [];
    service.emitters.set(session.id, event => events.push(event));
    const waiting = service.requestApproval(session.id, {
      kind: 'action',
      category: 'desktop-control',
      label: 'Control the mouse and keyboard on the real desktop',
      risk: 'high',
      summary: 'desktop.task: open the report',
      tool: 'desktop.task',
      desktopProvider: 'openrouter:vision-model',
      desktopDecider: 'local'
    });
    const card = await waitFor(() => events.find(event => event.type === 'approval_request'));
    assert.strictEqual(card.desktopProvider, 'openrouter:vision-model');
    assert.strictEqual(card.desktopDecider, 'local');
    assert.strictEqual(service.decideApproval(session.id, card.id, false, { by: 'ui' }), true);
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

  it('refuses an approval requested after its conversation is deleted without waiting for the timeout', async () => {
    const service = serviceWith({ approvalTimeoutMs: 60000 });
    const session = service.createSession({ workingDir: project });
    const events = [];
    service.emitters.set(session.id, event => events.push(event));
    assert.strictEqual(service.deleteSession(session.id), true);

    const waiting = service.requestApproval(session.id, {
      kind: 'action', label: 'Run a late command', risk: 'high', summary: 'npm test', tool: 'system.exec'
    });
    const outcome = await Promise.race([
      waiting,
      delay(300).then(() => 'waited for the timeout')
    ]);

    assert.strictEqual(outcome, false, 'a deleted conversation refuses immediately');
    assert.ok(![...service.approvals.values()].some(item => item.sessionId === session.id), 'no pending approval is left behind');
    assert.ok(events.some(event => event.type === 'approval_result' && event.approved === false && event.decidedBy === 'cancelled'));
    const audit = jarvisStore.readAudit(env, { limit: 500 });
    assert.ok(audit.entries.some(entry => entry.sessionId === session.id && entry.decidedBy === 'cancelled' && /deleted/i.test(entry.note)));
  });

  it('refuses an approval with no conversation id without waiting for the timeout', async () => {
    const service = serviceWith({ approvalTimeoutMs: 60000 });
    const waiting = service.requestApproval(null, {
      kind: 'action', label: 'Run a detached command', risk: 'high', summary: 'npm test', tool: 'system.exec'
    });
    const outcome = await Promise.race([
      waiting,
      delay(300).then(() => 'waited for the timeout')
    ]);

    assert.strictEqual(outcome, false, 'an approval with no conversation refuses immediately');
    assert.strictEqual(service.approvals.size, 0, 'no pending approval is left behind');
    const audit = jarvisStore.readAudit(env, { limit: 500 });
    const entry = audit.entries.find(item => item.sessionId === null && item.label === 'Run a detached command');
    assert.ok(entry, 'the refusal is audited');
    assert.strictEqual(entry.approved, false);
    assert.strictEqual(entry.decidedBy, 'cancelled');
    assert.match(entry.note, /no conversation/i);
  });

  it('refuses an approval decision that is missing or from another conversation', async () => {
    const service = serviceWith({ approvalTimeoutMs: 60000 });
    const session = service.createSession({ workingDir: project });
    const other = service.createSession({ workingDir: project });
    const waiting = service.requestApproval(session.id, {
      kind: 'action', label: 'Run the tests', risk: 'high', summary: 'npm test', tool: 'system.exec'
    });
    const pending = await waitFor(() => [...service.approvals.values()].find(item => item.sessionId === session.id));

    assert.strictEqual(service.decideApproval(null, pending.id, true), false, 'a missing session id cannot approve');
    assert.strictEqual(service.decideApproval(undefined, pending.id, true), false, 'an undefined session id cannot approve');
    assert.strictEqual(service.decideApproval(other.id, pending.id, true, { always: true }), false, 'another conversation cannot approve');
    assert.ok(service.approvals.has(pending.id), 'the card is still waiting');
    assert.strictEqual(other.autoApprove, false, 'no setting leaks to another conversation');

    assert.strictEqual(service.decideApproval(session.id, pending.id, false, { by: 'ui' }), true);
    assert.strictEqual(await waiting, false);
  });

  it('keeps the generated approval id and session id when the tool supplies its own', async () => {
    const service = serviceWith({ approvalTimeoutMs: 60000 });
    const session = service.createSession({ workingDir: project });
    const events = [];
    service.emitters.set(session.id, event => events.push(event));
    const waiting = service.requestApproval(session.id, {
      kind: 'action',
      label: 'Run the tests',
      risk: 'high',
      summary: 'npm test',
      tool: 'system.exec',
      id: 'ap_from_the_tool',
      sessionId: 'jv_someone_else'
    });
    const pending = await waitFor(() => [...service.approvals.values()].find(item => item.sessionId === session.id));
    const card = events.find(event => event.type === 'approval_request');

    assert.ok(card, 'the card was emitted');
    assert.strictEqual(card.id, pending.id, 'the card carries the real approval id');
    assert.strictEqual(card.sessionId, session.id, 'the card carries the real conversation id');
    assert.notStrictEqual(card.id, 'ap_from_the_tool');

    assert.strictEqual(service.decideApproval(session.id, card.id, false, { by: 'ui' }), true);
    assert.strictEqual(await waiting, false);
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

  it('refuses a blank or non-string title when renaming directly', () => {
    const service = serviceWith();
    const session = service.createSession({ workingDir: project });
    service.renameSession(session.id, 'Original name');

    assert.strictEqual(service.renameSession(session.id, ''), null);
    assert.strictEqual(service.renameSession(session.id, '   '), null);
    assert.strictEqual(service.renameSession(session.id, 42), null);
    assert.strictEqual(service.getSession(session.id).title, 'Original name');
    assert.strictEqual(jarvisStore.readSession(env, session.id).title, 'Original name');

    const renamed = service.renameSession(session.id, '  New name  ');
    assert.strictEqual(renamed.title, 'New name');
    assert.strictEqual(jarvisStore.readSession(env, session.id).title, 'New name');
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

  it("does not let an old turn's replay timer delete the next turn's buffer", async () => {
    const router = createRouter([
      { message: { role: 'assistant', content: 'First answer.' } },
      async () => {
        await delay(500);
        return { message: { role: 'assistant', content: 'Second answer.' } };
      }
    ]);
    const service = serviceWith({ router });
    service.replayTtlMs = 2000;
    const session = service.createSession({ workingDir: project });

    await service.chat({ sessionId: session.id, text: 'First' });
    await service.chat({ sessionId: session.id, text: 'Second' });

    // The first turn's timer fires before the second turn's timer. Without the
    // buffer identity check it deletes the second turn's buffer.
    await delay(1600);
    const replay = service.events(session.id);
    assert.strictEqual(replay.available, true, "the second turn still has its replay buffer");
    assert.ok(replay.events.some(item => item.event.type === 'final' && item.event.text === 'Second answer.'));

    await delay(600);
    assert.strictEqual(service.events(session.id).available, false, "the second buffer expires on its own timer");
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
    // Keep the first timers long, so a slow event loop in a full parallel run
    // cannot expire them between two assertions. The expiry itself is checked
    // below with a short timer and a generous wait.
    service.detachGraceMs = 500;
    const session = service.createSession({ workingDir: project });

    const turn = service.chat({ sessionId: session.id, text: 'Keep going' });
    await waitFor(() => session.running === true);

    // The page came back inside the grace period: a read renews the lease.
    assert.strictEqual(service.detach(session.id), true);
    const firstTimer = service.detached.get(session.id);
    assert.ok(firstTimer, 'detach arms a stop timer');
    assert.strictEqual(service.attach(session.id), true);
    const secondTimer = service.detached.get(session.id);
    assert.ok(secondTimer && secondTimer !== firstTimer, 'a reconnect renews the grace period');
    assert.strictEqual(session.running, true, 'a reconnect keeps the turn alive');
    assert.strictEqual(service.attach(session.id), true, 'a later read renews the grace period');
    const thirdTimer = service.detached.get(session.id);
    assert.ok(thirdTimer && thirdTimer !== secondTimer, 'polling renews the grace period again');
    assert.strictEqual(session.running, true, 'polling keeps the turn alive');

    // The page goes away for good: the renewed grace period expires and the
    // service stops the turn itself.
    service.detachGraceMs = 50;
    assert.strictEqual(service.attach(session.id), true);
    await waitFor(() => service.stopped.has(session.id) || session.running === false, 5000);
    release();
    const result = await turn;
    assert.strictEqual(result.stopped, true);
  });

  it('stops a rejoined turn when the page stops polling', async () => {
    let release;
    const gate = new Promise(resolve => { release = resolve; });
    const router = createRouter([request => new Promise((resolve, reject) => {
      gate.then(() => resolve({ message: { role: 'assistant', content: 'Still here.' } }));
      request.signal.addEventListener('abort', () => {
        const error = new Error('Stopped by the user');
        error.errorClass = 'cancelled';
        reject(error);
      }, { once: true });
    })]);
    const service = serviceWith({ router });
    // Long enough that an overloaded event loop cannot fire it between two
    // synchronous checks; the final expiry uses a short timer and a generous wait.
    service.detachGraceMs = 500;
    const session = service.createSession({ workingDir: project });

    const turn = service.chat({ sessionId: session.id, text: 'Keep going' });
    await waitFor(() => session.running === true);

    // The first stream dropped and the reloaded page rejoined through
    // /jarvis/events. Each read is a lease; polling keeps the turn alive.
    assert.strictEqual(service.detach(session.id), true);
    const firstTimer = service.detached.get(session.id);
    assert.ok(firstTimer, 'detach arms a stop timer');
    service.events(session.id);
    const secondTimer = service.detached.get(session.id);
    assert.ok(secondTimer && secondTimer !== firstTimer, 'rejoining arms a fresh lease');
    service.events(session.id);
    const thirdTimer = service.detached.get(session.id);
    assert.ok(thirdTimer && thirdTimer !== secondTimer, 'continued polling renews the lease');
    assert.strictEqual(session.running, true, 'continued polling keeps the turn alive');

    // The tab is closed, so the lease must run out instead of leaving the
    // turn running unwatched.
    service.detachGraceMs = 50;
    service.events(session.id);
    const deadline = Date.now() + 5000;
    while (session.running && Date.now() < deadline) await delay(10);
    const stopped = session.running === false;
    release();
    const result = await turn;
    assert.strictEqual(stopped, true, 'a rejoined turn is stopped once polling stops');
    assert.strictEqual(result.stopped, true);
  });

  it('ignores a stale SSE close once a newer turn takes over', async () => {
    const router = createRouter([
      request => new Promise((resolve, reject) => {
        request.signal.addEventListener('abort', () => {
          const error = new Error('Stopped by the user');
          error.errorClass = 'cancelled';
          reject(error);
        }, { once: true });
      }),
      request => new Promise((resolve, reject) => {
        request.signal.addEventListener('abort', () => {
          const error = new Error('Stopped by the user');
          error.errorClass = 'cancelled';
          reject(error);
        }, { once: true });
      })
    ]);
    const service = serviceWith({ router });
    service.detachGraceMs = 30;
    const session = service.createSession({ workingDir: project });

    const oldTurn = service.chat({ sessionId: session.id, text: 'Old', turnToken: 'stream-old' });
    await waitFor(() => session.running === true);
    service.stop(session.id);
    await oldTurn;

    const newTurn = service.chat({ sessionId: session.id, text: 'New', turnToken: 'stream-new' });
    await waitFor(() => session.running === true);
    assert.strictEqual(service.isCurrentTurn(session.id, 'stream-new'), true);
    assert.strictEqual(service.isCurrentTurn(session.id, 'stream-old'), false, 'a finished stream no longer owns the turn');
    assert.strictEqual(service.detach(session.id, 30, 'stream-old'), false, 'a stale close is ignored');
    await delay(80);
    assert.strictEqual(session.running, true, 'the newer turn keeps running');
    assert.strictEqual(service.detached.has(session.id), false, 'no stop timer was armed for the newer turn');

    service.stop(session.id);
    await newTurn;
    assert.strictEqual(service.isCurrentTurn(session.id, 'stream-new'), false, 'a finished turn has no owner');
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

    const desktop = tools.find(tool => tool.name === 'desktop.observe');
    if (desktop) {
      assert.strictEqual(desktop.available, false, 'desktop tools report unavailable without Freefall');
      assert.ok(desktop.unavailableReason);
    }

    const ready = service.tools({ playwright: true, browsers: ['chromium'], desktop: { available: true, version: '0.3.0' } });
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

  it('reports the Studio build time and notices code edited after startup', async () => {
    const fixture = fs.mkdtempSync(path.join(root, 'studio-build-'));
    fs.mkdirSync(path.join(fixture, 'lib', 'center-ui'), { recursive: true });
    const moduleFile = path.join(fixture, 'lib', 'jarvis-agent.js');
    const uiFile = path.join(fixture, 'lib', 'center-ui', 'jarvis-studio.js');
    fs.writeFileSync(moduleFile, '// module\n');
    fs.writeFileSync(uiFile, '// ui\n');
    const t1 = new Date('2026-12-19T10:00:00.000Z');
    const t2 = new Date('2026-12-19T10:05:00.000Z');
    fs.utimesSync(moduleFile, t1, t1);
    fs.utimesSync(uiFile, t2, t2);

    const buildServer = createJarvisServer({ env, service, sourceRoot: fixture });
    await new Promise(resolve => buildServer.listen(0, '127.0.0.1', resolve));
    const buildBase = `http://127.0.0.1:${buildServer.address().port}`;
    try {
      const health = await (await fetch(`${buildBase}/health`)).json();
      assert.strictEqual(health.build.time, t2.toISOString(), 'build time is the newest Studio file');
      assert.strictEqual(health.build.file, 'lib/center-ui/jarvis-studio.js');
      assert.strictEqual(health.build.restartRequired, false);
      assert.deepStrictEqual(health.build.changed, []);
      assert.strictEqual(health.build.ui.time, t2.toISOString());
      assert.strictEqual(health.build.ui.file, 'lib/center-ui/jarvis-studio.js');
      assert.match(health.build.startedAt, /^\d{4}-\d{2}-\d{2}T/);
      assert.match(formatBuildLabel(health.build), /^\d{4}-\d{2}-\d{2} \d{2}:\d{2} \(lib\/center-ui\/jarvis-studio\.js\)$/);
      assert.strictEqual(formatBuildLabel(null), 'unknown');

      const status = await (await fetch(`${buildBase}/jarvis/status`)).json();
      assert.strictEqual(status.build.time, health.build.time);
      assert.strictEqual(status.build.file, health.build.file);
      assert.strictEqual(status.build.restartRequired, false);

      // A server module edited after startup keeps the loaded build time and
      // flags the file for a restart.
      const t3 = new Date('2026-12-19T10:10:00.000Z');
      fs.utimesSync(moduleFile, t3, t3);
      const afterServer = await (await fetch(`${buildBase}/health`)).json();
      assert.strictEqual(afterServer.build.restartRequired, true);
      assert.deepStrictEqual(afterServer.build.changed, [{ file: 'lib/jarvis-agent.js', modifiedAt: t3.toISOString() }]);
      assert.strictEqual(afterServer.build.time, t2.toISOString(), 'the loaded build time stays fixed');

      // A page asset edited later is reported with its new mtime for the open page.
      const t4 = new Date('2026-12-19T10:15:00.000Z');
      fs.utimesSync(uiFile, t4, t4);
      const afterUi = await (await fetch(`${buildBase}/jarvis/status`)).json();
      assert.strictEqual(afterUi.build.ui.time, t4.toISOString());
      assert.strictEqual(afterUi.build.ui.file, 'lib/center-ui/jarvis-studio.js');
      assert.strictEqual(afterUi.build.restartRequired, true, 'the module edit still needs a restart');

      // A new jarvis-*.js module is noticed too.
      const added = path.join(fixture, 'lib', 'jarvis-extra.js');
      fs.writeFileSync(added, '// extra\n');
      const t5 = new Date('2026-12-19T10:20:00.000Z');
      fs.utimesSync(added, t5, t5);
      const afterNew = await (await fetch(`${buildBase}/health`)).json();
      assert.ok(afterNew.build.changed.some(item => item.file === 'lib/jarvis-extra.js'));
    } finally {
      await new Promise(resolve => {
        buildServer.close(resolve);
        if (typeof buildServer.closeAllConnections === 'function') buildServer.closeAllConnections();
      });
      fs.rmSync(fixture, { recursive: true, force: true });
    }
  });

  it('watches shared modules in the Studio require graph and ignores unrelated ones', async () => {
    const fixture = fs.mkdtempSync(path.join(root, 'studio-graph-'));
    fs.mkdirSync(path.join(fixture, 'lib', 'center-ui'), { recursive: true });
    fs.mkdirSync(path.join(fixture, 'proxy'), { recursive: true });
    const files = {
      agent: path.join(fixture, 'lib', 'jarvis-agent.js'),
      approvals: path.join(fixture, 'lib', 'approvals.js'),
      executor: path.join(fixture, 'proxy', 'smart-executor.js'),
      unrelated: path.join(fixture, 'lib', 'command-center.js')
    };
    for (const file of Object.values(files)) fs.writeFileSync(file, '// fixture\n');
    const baseTime = new Date('2026-12-19T09:00:00.000Z');
    for (const file of Object.values(files)) fs.utimesSync(file, baseTime, baseTime);

    const graphServer = createJarvisServer({ env, service, sourceRoot: fixture });
    await new Promise(resolve => graphServer.listen(0, '127.0.0.1', resolve));
    const graphBase = `http://127.0.0.1:${graphServer.address().port}`;
    const health = async () => (await fetch(`${graphBase}/health`)).json();
    try {
      const initial = await health();
      assert.strictEqual(initial.build.restartRequired, false);
      assert.deepStrictEqual(initial.build.changed, []);

      // A lib module the Studio never loads is not watched.
      const t1 = new Date('2026-12-19T09:05:00.000Z');
      fs.utimesSync(files.unrelated, t1, t1);
      const afterUnrelated = await health();
      assert.strictEqual(afterUnrelated.build.restartRequired, false);
      assert.deepStrictEqual(afterUnrelated.build.changed, []);

      // Shared modules reachable through the require graph are watched.
      const t2 = new Date('2026-12-19T09:10:00.000Z');
      fs.utimesSync(files.approvals, t2, t2);
      const afterApprovals = await health();
      assert.strictEqual(afterApprovals.build.restartRequired, true);
      assert.deepStrictEqual(afterApprovals.build.changed, [{ file: 'lib/approvals.js', modifiedAt: t2.toISOString() }]);

      const t3 = new Date('2026-12-19T09:15:00.000Z');
      fs.utimesSync(files.executor, t3, t3);
      const afterExecutor = await health();
      assert.deepStrictEqual(
        afterExecutor.build.changed.map(item => item.file),
        ['lib/approvals.js', 'proxy/smart-executor.js']
      );
    } finally {
      await new Promise(resolve => {
        graphServer.close(resolve);
        if (typeof graphServer.closeAllConnections === 'function') graphServer.closeAllConnections();
      });
      fs.rmSync(fixture, { recursive: true, force: true });
    }
  });

  it('watches a shared module first loaded after startup and adopts its per-root mtime', async () => {
    const fixture = fs.mkdtempSync(path.join(root, 'studio-lazy-'));
    const other = fs.mkdtempSync(path.join(root, 'studio-lazy-other-'));
    fs.mkdirSync(path.join(fixture, 'lib', 'desktop'), { recursive: true });
    fs.mkdirSync(path.join(other, 'lib', 'desktop'), { recursive: true });
    const lazyFile = path.join(fixture, 'lib', 'desktop', 'session.js');
    const otherLazyFile = path.join(other, 'lib', 'desktop', 'session.js');
    fs.writeFileSync(lazyFile, '// fixture session\n');
    fs.writeFileSync(otherLazyFile, '// other fixture session\n');
    // A fixture copy can use any mtime: the load-time record is kept per build
    // root, not matched against the real file's mtime.
    const loadedAt = new Date('2026-12-19T11:00:00.000Z');
    const otherLoadedAt = new Date('2026-12-19T11:01:00.000Z');
    fs.utimesSync(lazyFile, loadedAt, loadedAt);
    fs.utimesSync(otherLazyFile, otherLoadedAt, otherLoadedAt);

    const lazyServer = createJarvisServer({ env, service, sourceRoot: fixture });
    const otherServer = createJarvisServer({ env, service, sourceRoot: other });
    await new Promise(resolve => lazyServer.listen(0, '127.0.0.1', resolve));
    await new Promise(resolve => otherServer.listen(0, '127.0.0.1', resolve));
    const lazyBase = `http://127.0.0.1:${lazyServer.address().port}`;
    const otherBase = `http://127.0.0.1:${otherServer.address().port}`;
    const health = async (base = lazyBase) => (await fetch(`${base}/health`)).json();
    try {
      assert.strictEqual(require.cache[require.resolve('../lib/desktop/session')], undefined, 'session module starts unloaded');
      const before = await health();
      assert.strictEqual(before.build.restartRequired, false);
      assert.deepStrictEqual(before.build.changed, []);
      const otherBefore = await health(otherBase);
      assert.strictEqual(otherBefore.build.restartRequired, false);
      assert.deepStrictEqual(otherBefore.build.changed, []);

      // Editing a shared module that has not loaded yet is not watched.
      const t2 = new Date('2026-12-19T11:05:00.000Z');
      fs.utimesSync(lazyFile, t2, t2);
      const stillUnloaded = await health();
      assert.strictEqual(stillUnloaded.build.restartRequired, false);
      assert.deepStrictEqual(stillUnloaded.build.changed, []);
      fs.utimesSync(lazyFile, loadedAt, loadedAt);

      // Loading it through the real lazy require path adopts each root's own
      // fixture mtime at that moment.
      const desktop = require('../lib/desktop');
      assert.strictEqual(desktop._internal.resolveMode({ mode: 'dry-run' }), 'dry-run');
      for (const base of [lazyBase, otherBase]) {
        const afterLoad = await health(base);
        assert.strictEqual(afterLoad.build.restartRequired, false, 'first use is not an edit');
        assert.deepStrictEqual(afterLoad.build.changed, []);
      }

      // An edit after it loaded needs a restart in that build root only.
      const t3 = new Date('2026-12-19T11:10:00.000Z');
      fs.utimesSync(lazyFile, t3, t3);
      const afterEdit = await health();
      assert.strictEqual(afterEdit.build.restartRequired, true);
      assert.deepStrictEqual(afterEdit.build.changed, [{ file: 'lib/desktop/session.js', modifiedAt: t3.toISOString() }]);
      const otherAfterEdit = await health(otherBase);
      assert.strictEqual(otherAfterEdit.build.restartRequired, false);
      assert.deepStrictEqual(otherAfterEdit.build.changed, []);
    } finally {
      await new Promise(resolve => {
        lazyServer.close(resolve);
        if (typeof lazyServer.closeAllConnections === 'function') lazyServer.closeAllConnections();
      });
      await new Promise(resolve => {
        otherServer.close(resolve);
        if (typeof otherServer.closeAllConnections === 'function') otherServer.closeAllConnections();
      });
      fs.rmSync(fixture, { recursive: true, force: true });
      fs.rmSync(other, { recursive: true, force: true });
    }
  });

  it('records a lazy module mtime at load time, so an edit before the next health check is still reported', async () => {
    const fixture = fs.mkdtempSync(path.join(root, 'studio-load-time-'));
    fs.mkdirSync(path.join(fixture, 'proxy'), { recursive: true });
    const lazyFile = path.join(fixture, 'proxy', 'delete-confirm.js');
    fs.writeFileSync(lazyFile, '// fixture delete confirm\n');
    const loadedAt = new Date('2026-12-19T11:20:00.000Z');
    fs.utimesSync(lazyFile, loadedAt, loadedAt);

    const lazyServer = createJarvisServer({ env, service, sourceRoot: fixture });
    await new Promise(resolve => lazyServer.listen(0, '127.0.0.1', resolve));
    const lazyBase = `http://127.0.0.1:${lazyServer.address().port}`;
    const health = async () => (await fetch(`${lazyBase}/health`)).json();
    try {
      assert.strictEqual(require.cache[require.resolve('../proxy/delete-confirm')], undefined, 'delete-confirm starts unloaded');
      const before = await health();
      assert.strictEqual(before.build.restartRequired, false);
      assert.deepStrictEqual(before.build.changed, []);

      // SmartExecutor's constructor lazily requires proxy/delete-confirm.js.
      const SmartExecutor = require('../proxy/smart-executor');
      const executor = new SmartExecutor({
        workingDir: project,
        quiet: true,
        logEvents: false,
        sessionFile: path.join(root, 'executor-session.json')
      });
      assert.strictEqual(typeof executor.confirmDeleteHandler, 'function');

      // Edit it after it loaded, before any health check sees the new module.
      const t2 = new Date('2026-12-19T11:25:00.000Z');
      fs.utimesSync(lazyFile, t2, t2);
      // A cached require does not reload the file, so the edit still counts.
      assert.strictEqual(typeof require('../proxy/delete-confirm').confirmDeleteTwice, 'function');
      const afterEdit = await health();
      assert.strictEqual(afterEdit.build.restartRequired, true);
      assert.deepStrictEqual(afterEdit.build.changed, [{ file: 'proxy/delete-confirm.js', modifiedAt: t2.toISOString() }]);

      // Loading the module again after clearing the cache records its new
      // load-time mtime, so the fresh code is not reported as stale.
      delete require.cache[require.resolve('../proxy/delete-confirm')];
      assert.strictEqual(typeof require('../proxy/delete-confirm').confirmDeleteTwice, 'function');
      const afterReload = await health();
      assert.strictEqual(afterReload.build.restartRequired, false);
      assert.deepStrictEqual(afterReload.build.changed, []);

      // An edit after the reload is reported again.
      const t3 = new Date('2026-12-19T11:30:00.000Z');
      fs.utimesSync(lazyFile, t3, t3);
      const afterSecondEdit = await health();
      assert.strictEqual(afterSecondEdit.build.restartRequired, true);
      assert.deepStrictEqual(afterSecondEdit.build.changed, [{ file: 'proxy/delete-confirm.js', modifiedAt: t3.toISOString() }]);
    } finally {
      await new Promise(resolve => {
        lazyServer.close(resolve);
        if (typeof lazyServer.closeAllConnections === 'function') lazyServer.closeAllConnections();
      });
      fs.rmSync(fixture, { recursive: true, force: true });
    }
  });

  it('prunes load-time mtimes for a fixture root when its last server closes', async () => {
    const fixture = fs.mkdtempSync(path.join(root, 'studio-prune-'));
    const nested = path.join(fixture, 'nested');
    for (const base of [fixture, nested]) {
      fs.mkdirSync(path.join(base, 'proxy'), { recursive: true });
      fs.writeFileSync(path.join(base, 'proxy', 'delete-confirm.js'), '// fixture delete confirm\n');
    }
    const fixtureFile = path.join(fixture, 'proxy', 'delete-confirm.js');
    const nestedFile = path.join(nested, 'proxy', 'delete-confirm.js');
    const fixtureTime = new Date('2026-12-19T12:00:00.000Z');
    const nestedTime = new Date('2026-12-19T12:01:00.000Z');
    fs.utimesSync(fixtureFile, fixtureTime, fixtureTime);
    fs.utimesSync(nestedFile, nestedTime, nestedTime);

    const servers = [
      createJarvisServer({ env, service, sourceRoot: fixture }),
      createJarvisServer({ env, service, sourceRoot: fixture }),
      createJarvisServer({ env, service, sourceRoot: nested })
    ];
    const open = new Set(servers);
    const close = srv => new Promise(resolve => {
      open.delete(srv);
      srv.close(resolve);
      if (typeof srv.closeAllConnections === 'function') srv.closeAllConnections();
    });
    try {
      for (const srv of servers) await new Promise(resolve => srv.listen(0, '127.0.0.1', resolve));
      assert.strictEqual(studioInternals.fixtureBuildRoots().get(fixture), 2);
      assert.strictEqual(studioInternals.fixtureBuildRoots().get(nested), 1);

      const realDeleteConfirm = require.resolve('../proxy/delete-confirm');
      delete require.cache[realDeleteConfirm];
      require('../proxy/delete-confirm');
      const recorded = studioInternals.loadedModuleMtimes();
      assert.strictEqual(recorded.get(fixtureFile), fixtureTime.getTime());
      assert.strictEqual(recorded.get(nestedFile), nestedTime.getTime());
      assert.ok(recorded.has(realDeleteConfirm), 'the project copy stays tracked');

      // Closing one of two servers for the fixture root keeps its record.
      await close(servers[0]);
      assert.strictEqual(studioInternals.fixtureBuildRoots().get(fixture), 1);
      assert.strictEqual(studioInternals.loadedModuleMtimes().get(fixtureFile), fixtureTime.getTime());

      // Closing the last server for the fixture root prunes its files, but
      // leaves a nested open root and the project copy alone.
      await close(servers[1]);
      assert.strictEqual(studioInternals.fixtureBuildRoots().has(fixture), false);
      assert.strictEqual(studioInternals.loadedModuleMtimes().has(fixtureFile), false);
      assert.strictEqual(studioInternals.loadedModuleMtimes().get(nestedFile), nestedTime.getTime());
      assert.ok(studioInternals.loadedModuleMtimes().has(realDeleteConfirm));

      await close(servers[2]);
      assert.strictEqual(studioInternals.loadedModuleMtimes().has(nestedFile), false);
      assert.ok(studioInternals.loadedModuleMtimes().has(realDeleteConfirm));
    } finally {
      for (const srv of [...open]) await close(srv);
      fs.rmSync(fixture, { recursive: true, force: true });
    }
  });

  it('reopening a closed fixture root still flags an edit made while it was closed', async () => {
    const fixture = fs.mkdtempSync(path.join(root, 'studio-reopen-'));
    fs.mkdirSync(path.join(fixture, 'proxy'), { recursive: true });
    const fixtureFile = path.join(fixture, 'proxy', 'delete-confirm.js');
    fs.writeFileSync(fixtureFile, '// fixture delete confirm\n');
    const loadedAt = new Date('2026-12-19T12:10:00.000Z');
    const editedClosed = new Date('2026-12-19T12:15:00.000Z');
    const editedOpen = new Date('2026-12-19T12:20:00.000Z');
    fs.utimesSync(fixtureFile, loadedAt, loadedAt);
    const realDeleteConfirm = require.resolve('../proxy/delete-confirm');

    const open = new Set();
    const openServer = async () => {
      const srv = createJarvisServer({ env, service, sourceRoot: fixture });
      open.add(srv);
      await new Promise(resolve => srv.listen(0, '127.0.0.1', resolve));
      return { srv, base: `http://127.0.0.1:${srv.address().port}` };
    };
    const close = srv => new Promise(resolve => {
      open.delete(srv);
      srv.close(resolve);
      if (typeof srv.closeAllConnections === 'function') srv.closeAllConnections();
    });
    const health = async base => (await fetch(`${base}/health`)).json();
    let current = null;
    try {
      delete require.cache[realDeleteConfirm];
      assert.strictEqual(require.cache[realDeleteConfirm], undefined, 'delete-confirm starts unloaded');
      current = await openServer();
      assert.strictEqual((await health(current.base)).build.restartRequired, false);
      assert.strictEqual(typeof require('../proxy/delete-confirm').confirmDeleteTwice, 'function');
      const loadedHealth = await health(current.base);
      assert.strictEqual(loadedHealth.build.restartRequired, false);

      // The last server closing prunes the fixture's mtime record.
      await close(current.srv);
      current = null;
      assert.strictEqual(studioInternals.loadedModuleMtimes().has(fixtureFile), false);

      // Reopening without an edit stays clean.
      current = await openServer();
      const unchangedReopen = await health(current.base);
      assert.strictEqual(unchangedReopen.build.restartRequired, false);
      assert.deepStrictEqual(unchangedReopen.build.changed, []);
      await close(current.srv);
      current = null;

      // Edit while closed. Reopening must compare with the load-time mtime,
      // not adopt the newer disk mtime, even across another close and reopen.
      fs.utimesSync(fixtureFile, editedClosed, editedClosed);
      current = await openServer();
      const afterReopen = await health(current.base);
      assert.strictEqual(afterReopen.build.restartRequired, true);
      assert.deepStrictEqual(afterReopen.build.changed, [{ file: 'proxy/delete-confirm.js', modifiedAt: editedClosed.toISOString() }]);
      await close(current.srv);
      current = null;

      current = await openServer();
      const afterSecondReopen = await health(current.base);
      assert.strictEqual(afterSecondReopen.build.restartRequired, true);
      assert.deepStrictEqual(afterSecondReopen.build.changed, [{ file: 'proxy/delete-confirm.js', modifiedAt: editedClosed.toISOString() }]);

      // A fresh load while the root is open adopts the current fixture mtime.
      delete require.cache[realDeleteConfirm];
      require('../proxy/delete-confirm');
      const afterReload = await health(current.base);
      assert.strictEqual(afterReload.build.restartRequired, false);
      assert.deepStrictEqual(afterReload.build.changed, []);

      // A later edit is reported again.
      fs.utimesSync(fixtureFile, editedOpen, editedOpen);
      const afterEdit = await health(current.base);
      assert.strictEqual(afterEdit.build.restartRequired, true);
      assert.deepStrictEqual(afterEdit.build.changed, [{ file: 'proxy/delete-confirm.js', modifiedAt: editedOpen.toISOString() }]);
    } finally {
      if (current) await close(current.srv);
      for (const srv of [...open]) await close(srv);
      fs.rmSync(fixture, { recursive: true, force: true });
    }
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
    assert.strictEqual(events.filter(e => e.type === 'done').length, 1, 'one turn ends with one done event');
  });

  it('ignores a close from an older SSE stream without stopping the newer turn', async () => {
    const tokens = [];
    const detachCalls = [];
    const stopped = [];
    const releases = [];
    let currentToken = 'newer-turn';
    const fakeService = {
      workspaceGate() {},
      validateChat() {},
      chat({ turnToken }) {
        tokens.push(turnToken);
        if (tokens.length === 2) currentToken = turnToken;
        return new Promise(resolve => { releases.push(resolve); });
      },
      isCurrentTurn(_sessionId, token) { return token === currentToken; },
      detach(_sessionId, _grace, token) {
        detachCalls.push(token);
        return token === currentToken;
      },
      stop(sessionId) { stopped.push(sessionId); return true; }
    };
    const fakeServer = createJarvisServer({ env, service: fakeService });
    await new Promise(resolve => fakeServer.listen(0, '127.0.0.1', resolve));
    const port = fakeServer.address().port;
    const openStream = () => new Promise((resolve, reject) => {
      const req = http.request({
        host: '127.0.0.1',
        port,
        method: 'POST',
        path: '/jarvis/chat',
        headers: { 'Content-Type': 'application/json' }
      }, res => {
        res.on('error', () => {});
        res.resume();
        resolve(req);
      });
      req.on('error', () => {});
      req.end(JSON.stringify({ sessionId: 'jv_fake', text: 'Hi' }));
    });

    try {
      const oldStream = await openStream();
      await waitFor(() => tokens.length === 1);
      assert.ok(tokens[0], 'the stream passes a turn token to chat');
      assert.strictEqual(fakeService.isCurrentTurn('jv_fake', tokens[0]), false);
      oldStream.destroy();
      await delay(100);
      assert.strictEqual(detachCalls.length, 0, 'a stale close does not detach the newer turn');
      assert.strictEqual(stopped.length, 0, 'a stale close does not stop the newer turn');

      const currentStream = await openStream();
      await waitFor(() => tokens.length === 2);
      assert.ok(tokens[1] && tokens[1] !== tokens[0], 'each stream gets its own token');
      assert.strictEqual(fakeService.isCurrentTurn('jv_fake', tokens[1]), true);
      currentStream.destroy();
      await waitFor(() => detachCalls.length === 1);
      assert.strictEqual(detachCalls[0], tokens[1], 'the active stream detaches its own turn');
      assert.strictEqual(stopped.length, 0, 'an active stream detaches instead of stopping');
    } finally {
      for (const release of releases) release();
      await delay(20);
      fakeServer.closeAllConnections?.();
      await new Promise(resolve => fakeServer.close(resolve));
    }
  });

  it('refuses an invalid or busy chat with JSON before the SSE stream starts', async () => {
    const created = await (await call('/jarvis/session', { method: 'POST', body: { workingDir: project } })).json();
    const sessionId = created.session.id;

    const empty = await call('/jarvis/chat', { method: 'POST', body: { sessionId, text: '   ' } });
    assert.strictEqual(empty.status, 400);
    assert.match(empty.headers.get('content-type'), /application\/json/);
    assert.strictEqual((await empty.json()).error, 'Type a message first');

    const tooLong = await call('/jarvis/chat', { method: 'POST', body: { sessionId, text: 'x'.repeat(32001) } });
    assert.strictEqual(tooLong.status, 400);
    assert.match(tooLong.headers.get('content-type'), /application\/json/);
    assert.match((await tooLong.json()).error, /too long/);

    const untouched = await (await call(`/jarvis/session?id=${encodeURIComponent(sessionId)}`)).json();
    assert.strictEqual(untouched.session.messages.length, 0, 'a refused message is not recorded');

    // A second message while a turn is running is a JSON 409, not a 200 stream.
    let release;
    const gate = new Promise(resolve => { release = resolve; });
    const busyRouter = createRouter([async () => {
      await gate;
      return { message: { role: 'assistant', content: 'First answer.' } };
    }]);
    const busyService = serviceWith({ router: busyRouter, executor: createExecutor() });
    const busyServer = createJarvisServer({ env, service: busyService });
    await new Promise(resolve => busyServer.listen(0, '127.0.0.1', resolve));
    const busyBase = `http://127.0.0.1:${busyServer.address().port}`;
    const post = (pathname, body) => fetch(busyBase + pathname, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    });

    try {
      const busySession = await (await post('/jarvis/session', { workingDir: project })).json();
      const first = await post('/jarvis/chat', { sessionId: busySession.session.id, text: 'First' });
      assert.strictEqual(first.status, 200);
      assert.match(first.headers.get('content-type'), /text\/event-stream/);
      await waitFor(() => busyService.getSession(busySession.session.id).running === true);

      const second = await post('/jarvis/chat', { sessionId: busySession.session.id, text: 'Second' });
      assert.strictEqual(second.status, 409);
      assert.match(second.headers.get('content-type'), /application\/json/);
      assert.match((await second.json()).error, /still working/);

      release();
      const events = await collectSse(first);
      assert.ok(events.some(event => event.type === 'final' && event.text === 'First answer.'));

      const read = await (await fetch(`${busyBase}/jarvis/session?id=${encodeURIComponent(busySession.session.id)}`)).json();
      assert.strictEqual(
        read.session.transcript.filter(item => item.type === 'user').length,
        1,
        'the refused second message was not recorded'
      );
    } finally {
      release();
      await new Promise(resolve => busyServer.close(resolve));
    }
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
    const missingSession = await call('/jarvis/approve', {
      method: 'POST',
      body: { id: pending.id, approved: true, always: true }
    });
    assert.strictEqual(missingSession.status, 400, 'sessionId is required on the approve route');
    const wrongSession = await call('/jarvis/approve', {
      method: 'POST',
      body: { sessionId: 'jv_other_conversation', id: pending.id, approved: true, always: true }
    });
    assert.strictEqual(wrongSession.status, 404);
    assert.ok(service.approvals.has(pending.id), 'a missing or wrong conversation id cannot decide the card');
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

  it('keeps a memory fact when an edit is blank and answers 400 for blank facts', async () => {
    const added = await (await call('/jarvis/memory', { method: 'POST', body: { action: 'add', text: 'Keep this fact.' } })).json();

    // A whitespace-only edit used to pass the truthy check, delete the old
    // fact, and then fail in addFact, losing the memory.
    const blankEdit = await call('/jarvis/memory', { method: 'POST', body: { action: 'edit', id: added.fact.id, newText: '   ' } });
    assert.strictEqual(blankEdit.status, 400);
    assert.match((await blankEdit.json()).error, /Memory text is required/);
    const listed = await (await call('/jarvis/memory')).json();
    assert.ok(listed.facts.some(fact => fact.id === added.fact.id && fact.text === 'Keep this fact.'));

    // Adding a blank fact is a bad request, not an internal server error.
    const blankAdd = await call('/jarvis/memory', { method: 'POST', body: { action: 'add', text: '   ' } });
    assert.strictEqual(blankAdd.status, 400);
    assert.match((await blankAdd.json()).error, /Memory text is required/);

    await call('/jarvis/memory', { method: 'POST', body: { action: 'forget', id: added.fact.id } });
  });

  it('imports memory atomically over HTTP without saving a failed batch', async () => {
    const before = await (await call('/jarvis/memory')).json();

    const blank = await call('/jarvis/memory', {
      method: 'POST',
      body: { action: 'import', facts: [{ text: 'Partial import before blank.' }, { text: '   ' }] }
    });
    assert.strictEqual(blank.status, 400);
    assert.match((await blank.json()).error, /Memory text is required/);
    let listed = await (await call('/jarvis/memory')).json();
    assert.ok(!listed.facts.some(fact => fact.text === 'Partial import before blank.'));

    const badEntry = await call('/jarvis/memory', {
      method: 'POST',
      body: { action: 'import', facts: [{ text: 'Partial import before null.' }, null] }
    });
    assert.strictEqual(badEntry.status, 400);
    assert.match((await badEntry.json()).error, /must be an object with text/);
    listed = await (await call('/jarvis/memory')).json();
    assert.ok(!listed.facts.some(fact => fact.text === 'Partial import before null.'));
    assert.strictEqual(listed.facts.length, before.facts.length, 'failed imports changed nothing');

    const response = await call('/jarvis/memory', {
      method: 'POST',
      body: {
        action: 'import',
        facts: [
          { text: 'Imported fact one.', createdAt: '2025-03-04T05:06:07.000Z' },
          { text: 'Imported fact one.' },
          { text: 'Imported fact two.' }
        ]
      }
    });
    assert.strictEqual(response.status, 200);
    const body = await response.json();
    assert.strictEqual(body.ok, true);
    assert.strictEqual(body.imported, 2);
    assert.strictEqual(body.count, before.facts.length + 2);
    const one = body.facts.find(fact => fact.text === 'Imported fact one.');
    assert.ok(one && /^mem_/.test(one.id));
    assert.strictEqual(one.createdAt, '2025-03-04T05:06:07.000Z');
    assert.strictEqual(one.source, 'import');
    assert.ok(body.facts.some(fact => fact.text === 'Imported fact two.'));

    for (const fact of body.facts.filter(fact => /^Imported fact /.test(fact.text))) {
      await call('/jarvis/memory', { method: 'POST', body: { action: 'forget', id: fact.id } });
    }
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

  it('blocks inline scripts with its Content-Security-Policy', async () => {
    const page = await call('/');
    assert.strictEqual(page.status, 200);
    const csp = page.headers.get('content-security-policy') || '';
    const directives = csp.split(';').map(part => part.trim());
    assert.ok(directives.includes("script-src 'self'"), `script-src must not allow inline scripts: ${csp}`);
    assert.doesNotMatch(csp, /script-src[^;]*unsafe-inline/);
    // The silent WAV that unlocks browser audio is a data: URL.
    assert.ok(directives.some(part => part.startsWith('media-src ') && /\bdata:/.test(part)), `media-src must allow the silent data: WAV: ${csp}`);

    // The page only needs the external script file and sets no inline handlers.
    const html = await page.text();
    const scripts = html.match(/<script\b[^>]*>/gi) || [];
    assert.strictEqual(scripts.length, 1);
    assert.match(scripts[0], /\bsrc="jarvis-studio\.js"/);
    assert.doesNotMatch(html, /\son[a-z]+\s*=/i);
  });

  it('serves the Edge voice list and speaks through the TTS route', async () => {
    const originalListVoices = edgeTts.listVoices;
    const originalSynthesize = edgeTts.synthesize;
    const listCalls = [];
    const synthCalls = [];
    const voices = [
      { shortName: 'hi-IN-MadhurNeural', locale: 'hi-IN', gender: 'Male', friendlyName: 'Madhur' },
      { shortName: 'hi-IN-SwaraNeural', locale: 'hi-IN', gender: 'Female', friendlyName: 'Swara' }
    ];
    edgeTts.listVoices = async options => {
      listCalls.push(options);
      return { voices, source: 'edge' };
    };
    edgeTts.synthesize = async options => {
      synthCalls.push(options);
      return Buffer.from('mp3-bytes');
    };
    try {
      const listed = await call('/jarvis/voices?refresh=1');
      assert.strictEqual(listed.status, 200);
      const listBody = await listed.json();
      assert.deepStrictEqual(listBody.voices, voices);
      assert.strictEqual(listBody.source, 'edge');
      assert.strictEqual(listBody.defaultVoice, edgeTts.DEFAULT_VOICE);
      assert.strictEqual(listBody.maxChars, edgeTts.MAX_TEXT_CHARS);
      assert.deepStrictEqual(listCalls, [{ force: true }]);

      await (await call('/jarvis/voices')).json();
      assert.deepStrictEqual(listCalls[1], { force: false });

      const spoken = await call('/jarvis/tts', {
        method: 'POST',
        body: { text: '  नमस्ते  ', lang: 'hi-IN', gender: 'Female', rate: 1.25, pitch: 4 }
      });
      assert.strictEqual(spoken.status, 200);
      assert.strictEqual(spoken.headers.get('content-type'), 'audio/mpeg');
      assert.strictEqual(spoken.headers.get('content-length'), '9');
      assert.strictEqual(spoken.headers.get('cache-control'), 'no-store');
      assert.strictEqual(spoken.headers.get('x-jarvis-voice'), 'hi-IN-SwaraNeural');
      assert.strictEqual(Buffer.from(await spoken.arrayBuffer()).toString(), 'mp3-bytes');
      assert.deepStrictEqual(synthCalls[0], {
        text: 'नमस्ते',
        voice: 'hi-IN-SwaraNeural',
        rate: 1.25,
        pitch: 4
      });

      const explicit = await call('/jarvis/tts', {
        method: 'POST',
        body: { text: 'hello', voice: 'en-US-AriaNeural' }
      });
      assert.strictEqual(explicit.status, 200);
      assert.strictEqual(explicit.headers.get('x-jarvis-voice'), 'en-US-AriaNeural');
      assert.strictEqual(synthCalls[1].voice, 'en-US-AriaNeural');
      await explicit.arrayBuffer();

      // A malformed voice must not reach the response header or be echoed back.
      const invalid = await call('/jarvis/tts', {
        method: 'POST',
        body: { text: 'hello', voice: 'en-US-AriaNeural\r\nX-Evil: 1' }
      });
      assert.strictEqual(invalid.status, 200);
      assert.strictEqual(invalid.headers.get('x-jarvis-voice'), edgeTts.DEFAULT_VOICE);
      assert.strictEqual(synthCalls[2].voice, edgeTts.DEFAULT_VOICE);
      await invalid.arrayBuffer();
    } finally {
      edgeTts.listVoices = originalListVoices;
      edgeTts.synthesize = originalSynthesize;
    }
  });

  it('refuses empty, oversized and unavailable Edge speech', async () => {
    const originalSynthesize = edgeTts.synthesize;
    let attempts = 0;
    edgeTts.synthesize = async () => { attempts += 1; throw new Error('offline'); };
    try {
      const empty = await call('/jarvis/tts', { method: 'POST', body: { text: '   ' } });
      assert.strictEqual(empty.status, 400);
      assert.strictEqual((await empty.json()).error, 'text is required');

      const long = await call('/jarvis/tts', {
        method: 'POST',
        body: { text: 'x'.repeat(edgeTts.MAX_TEXT_CHARS + 1) }
      });
      assert.strictEqual(long.status, 413);
      assert.match((await long.json()).error, /3000/);
      assert.strictEqual(attempts, 0, 'input errors are refused before synthesis');

      const offline = await call('/jarvis/tts', { method: 'POST', body: { text: 'hello' } });
      assert.strictEqual(offline.status, 503);
      assert.deepStrictEqual(await offline.json(), {
        error: 'offline',
        code: 'edge_unavailable',
        retried: true,
        fallback: 'browser'
      });
      assert.strictEqual(attempts, 2, 'a failed synthesis is retried once before falling back');
    } finally {
      edgeTts.synthesize = originalSynthesize;
    }
  });

  it('retries one failed Edge synthesis and speaks when the retry works', async () => {
    const originalSynthesize = edgeTts.synthesize;
    const calls = [];
    edgeTts.synthesize = async options => {
      calls.push(options);
      if (calls.length === 1) throw new Error('socket dropped');
      return Buffer.from('ID3-retry-ok');
    };
    try {
      const response = await call('/jarvis/tts', { method: 'POST', body: { text: 'hello' } });
      assert.strictEqual(response.status, 200);
      assert.strictEqual(response.headers.get('x-jarvis-voice'), edgeTts.DEFAULT_VOICE);
      assert.strictEqual(Buffer.from(await response.arrayBuffer()).toString(), 'ID3-retry-ok');
      assert.strictEqual(calls.length, 2);
      assert.deepStrictEqual(calls[1], calls[0], 'the retry uses the same voice and options');
    } finally {
      edgeTts.synthesize = originalSynthesize;
    }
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

  it('refuses a non-loopback or malformed Host header without crashing', async () => {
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

    // A malformed loopback Host used to reach `new URL` outside the try block
    // and take the whole process down with an unhandled ERR_INVALID_URL.
    const badPort = await request('localhost:abc');
    assert.strictEqual(badPort.status, 400);
    assert.match(JSON.parse(badPort.body).error, /Invalid request URL/);
    assert.strictEqual((await request('127.0.0.1:99999')).status, 400);
    assert.strictEqual((await request(`127.0.0.1:${server.address().port}`)).status, 200, 'the server survived');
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
    assert.strictEqual(editedBody.id, id, 'editing keeps the fact id');
    assert.strictEqual(editedBody.remembered, 'The user likes a dark theme.');
    assert.ok(editedBody.facts.some(fact => fact.id === id && fact.text === 'The user likes a dark theme.'));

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
    // A whitespace-only title is refused instead of being trimmed to an empty
    // name and saved, and the old title is still there.
    assert.strictEqual((await call('/jarvis/session', { method: 'PATCH', body: { id: created.session.id, title: '   ' } })).status, 400);
    assert.strictEqual((await call('/jarvis/session', { method: 'PATCH', body: { id: created.session.id, title: 42 } })).status, 400);
    const afterBlank = await (await call(`/jarvis/session?id=${created.session.id}`)).json();
    assert.strictEqual(afterBlank.session.title, 'Morning brief');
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
    assert.strictEqual(refused.status, 400, 'a bad attachment is a JSON 400, not a 200 stream');
    assert.match(refused.headers.get('content-type'), /application\/json/);
    assert.match((await refused.json()).error, /no text/);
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

// ──────────────────────────────────────────────────────────────────────────
// Voice-driven desktop work: hearing a task, hearing its progress, and
// answering its approvals without touching the laptop.
// ──────────────────────────────────────────────────────────────────────────

describe('desktop progress lines for voice and page', () => {
  const { desktopStepLine } = require('../lib/jarvis-agent');

  it('drops frames and keeps the lines a person needs', () => {
    assert.strictEqual(desktopStepLine({ type: 'frame', seq: 9, bytes: 12000 }), null, 'frames are noise');
    assert.strictEqual(desktopStepLine({ type: 'unknown-thing' }), null);
    assert.strictEqual(desktopStepLine({ type: 'label', label: '' }), null, 'an empty label says nothing');

    const ready = desktopStepLine({ type: 'ready', mode: 'dry-run' });
    assert.match(ready.text, /ready/i);
    assert.match(ready.text, /dry-run/);
    assert.strictEqual(ready.speak, true);

    const commands = desktopStepLine({ type: 'commands', lines: ['move 400 300', 'click left'] });
    assert.strictEqual(commands.text, '→ move 400 300; → click left');
    assert.strictEqual(commands.speak, false, 'reading every mouse move out loud is unusable');

    assert.strictEqual(desktopStepLine({ type: 'say', text: 'opening the report' }).speak, true);
    assert.strictEqual(desktopStepLine({ type: 'label', label: 'Working' }).speak, false);
  });

  it('speaks what a person must act on, and stays quiet otherwise', () => {
    assert.strictEqual(desktopStepLine({ type: 'safety', phase: 'started' }), null, 'only the outcome matters');
    assert.strictEqual(desktopStepLine({ type: 'safety', phase: 'finished', outcome: 'allowed' }).speak, false);
    assert.strictEqual(desktopStepLine({ type: 'safety', phase: 'finished', outcome: 'blocked' }).speak, true);

    const refused = desktopStepLine({ type: 'approval', summary: 'send the email', approved: false });
    assert.match(refused.text, /Refused: send the email/);
    assert.strictEqual(refused.speak, true, 'a refusal must be heard: the task will not do what was asked');
    assert.strictEqual(desktopStepLine({ type: 'approval', summary: 'click ok', approved: true }).speak, false);

    assert.strictEqual(desktopStepLine({ type: 'task', state: 'active' }), null);
    assert.strictEqual(desktopStepLine({ type: 'task', state: 'done' }).speak, true);
    assert.match(desktopStepLine({ type: 'error', message: 'the brain exited' }).text, /Desktop problem/);
    assert.strictEqual(desktopStepLine({ type: 'closed', reason: 'session closed' }).speak, false);
  });

  it('clips a long line instead of reading a paragraph aloud', () => {
    const line = desktopStepLine({ type: 'say', text: 'x'.repeat(900) });
    assert.ok(line.text.length <= 244, `a spoken line stays short, got ${line.text.length}`);
  });
});

describe('a desktop task reports its steps while it runs', () => {
  it('turns session events into page events as they happen, not at the end', async () => {
    const router = createRouter([
      { message: { role: 'assistant', content: 'On it.', tool_calls: [toolCall('call_d1', 'desktop.task', { task: 'open the report' })] } },
      { message: { role: 'assistant', content: 'The report is open, Sir.' } }
    ]);
    // Stand in for the desktop adapter: report a few steps, then finish. A real
    // task takes minutes, which is exactly why the steps must not wait.
    const executor = createExecutor((name, params, context) => {
      assert.strictEqual(typeof context.onDesktopEvent, 'function', 'Jarvis must offer the hook');
      context.onDesktopEvent({ type: 'ready', mode: 'dry-run', taskId: 'dt_1' });
      context.onDesktopEvent({ type: 'frame', seq: 1, bytes: 9000, taskId: 'dt_1' });
      context.onDesktopEvent({ type: 'commands', lines: ['move 400 300'], taskId: 'dt_1' });
      context.onDesktopEvent({ type: 'say', text: 'the report is open', taskId: 'dt_1' });
      context.onDesktopEvent({ type: 'task', state: 'done', taskId: 'dt_1' });
      return { ok: true, status: 'done', summary: 'the report is open', path: 'session', turns: 2, commands: 1 };
    });
    const service = serviceWith({ router, executor });
    const session = service.createSession({ workingDir: project });
    const events = [];

    const result = await service.chat({ sessionId: session.id, text: 'Open the report on my screen', onEvent: event => events.push(event) });
    assert.strictEqual(result.ok, true);

    const steps = events.filter(event => event.type === 'desktop');
    assert.deepStrictEqual(steps.map(step => step.step), ['ready', 'commands', 'say', 'task'], 'frames are dropped, the rest arrive in order');
    assert.ok(steps.every(step => step.taskId === 'dt_1'));
    assert.match(steps[1].text, /move 400 300/);
    assert.strictEqual(steps[1].say, false, 'mouse moves are shown, not spoken');
    assert.strictEqual(steps[2].say, true, 'what the agent says is spoken');

    // They must arrive before the tool finishes, or they are just a log.
    const firstStep = events.findIndex(event => event.type === 'desktop');
    const toolEnd = events.findIndex(event => event.type === 'tool_end');
    assert.ok(firstStep > -1 && firstStep < toolEnd, 'steps arrive during the task');
  });

  it('shows the steps in one growing card the user can stop', () => {
    const page = fs.readFileSync(path.join(__dirname, '..', 'lib', 'center-ui', 'jarvis-studio.js'), 'utf8');
    assert.match(page, /case 'desktop':\n\s+addDesktopStep\(event\);/);
    assert.match(page, /function addDesktopStep/);
    // One card per task, not a bubble per step, and it is capped.
    assert.match(page, /DESKTOP_FEED_MAX_LINES\s*=\s*\d+/);
    assert.match(page, /while \(lines\.children\.length > DESKTOP_FEED_MAX_LINES\)/);
    // A long task must be stoppable from the card itself.
    assert.match(page, /'\/jarvis\/stop', \{ sessionId: state\.sessionId \}/);
    // Progress must not cut off the answer Jarvis is speaking.
    assert.match(page, /function speakProgress/);
    assert.match(page, /if \(state\.speaking\) return;/);
    const css = fs.readFileSync(path.join(__dirname, '..', 'lib', 'center-ui', 'jarvis-studio.css'), 'utf8');
    assert.match(css, /\.desktop-feed \{/);
    assert.match(css, /\.desktop-feed-lines \{/);
  });

  it('survives a listener that throws and a step it does not understand', async () => {
    const router = createRouter([
      { message: { role: 'assistant', content: 'Trying.', tool_calls: [toolCall('call_d2', 'desktop.task', { task: 'do a thing' })] } },
      { message: { role: 'assistant', content: 'Done, Sir.' } }
    ]);
    const executor = createExecutor((name, params, context) => {
      context.onDesktopEvent({ type: 'nonsense' });
      context.onDesktopEvent({ type: 'say', text: '' });
      context.onDesktopEvent({ type: 'task', state: 'done' });
      return { ok: true, status: 'done', summary: 'done' };
    });
    const service = serviceWith({ router, executor });
    const session = service.createSession({ workingDir: project });
    const result = await service.chat({ sessionId: session.id, text: 'Do a thing on screen' });
    assert.strictEqual(result.ok, true, 'an unknown step must not break the turn');
  });
});

describe('answering an approval by voice', () => {
  const page = fs.readFileSync(path.join(__dirname, '..', 'lib', 'center-ui', 'jarvis-studio.js'), 'utf8');

  it('only reaches "allow once", never a policy change or a delete', () => {
    // Two separate utterances, with the action read back between them.
    assert.match(page, /VOICE_APPROVAL_WINDOW_MS\s*=\s*15000/);
    assert.match(page, /state\.armedApproval = \{ id: entry\.id, until: Date\.now\(\) \+ VOICE_APPROVAL_WINDOW_MS \}/);
    // Voice can only ever call decideApproval with the plain "allow once" form:
    // no `always`, no `alwaysTool`.
    const voiceBlock = page.slice(page.indexOf('function handleApprovalSpeech'), page.indexOf('function setApprovalHint'));
    assert.ok(voiceBlock.includes('decideApproval(event, entry.card, true)'), 'voice can allow once');
    assert.ok(voiceBlock.includes('decideApproval(event, entry.card, false)'), 'voice can deny');
    assert.ok(!voiceBlock.includes('always'), 'voice must never reach "allow everything" or "always allow <tool>"');
    // A delete already asks twice on purpose.
    assert.match(page, /const voiceAnswerable = event\.kind !== 'delete'/);
  });

  it('needs the whole utterance to be the answer', () => {
    // Set membership, not a substring search: "ok so delete the old ones" must
    // not approve anything.
    assert.match(page, /VOICE_APPROVE\.has\(spoken\)/);
    assert.match(page, /VOICE_DENY\.has\(spoken\)/);
    assert.ok(!/VOICE_APPROVE[\s\S]{0,400}includes\(/.test(page), 'no substring matching of approval words');
  });

  it('refuses in one word and never turns a sentence into a new message', () => {
    const voiceBlock = page.slice(page.indexOf('function handleApprovalSpeech'), page.indexOf('function setApprovalHint'));
    // Deny comes first and takes no second confirmation: saying no is safe.
    assert.ok(voiceBlock.indexOf('VOICE_DENY.has(spoken)') < voiceBlock.indexOf('VOICE_APPROVE.has(spoken)'));
    // An utterance that is not an answer is swallowed, because the turn is
    // blocked on this approval and cannot take a new message anyway.
    assert.match(page, /if \(state\.approvalCards\.size && handleApprovalSpeech\(text\)\) return;/);
  });

  it('turns the microphone back on for a waiting approval', () => {
    // maybeResumeListening refuses while the turn is busy, and an approval is
    // exactly that moment, so there is a separate path.
    assert.match(page, /function resumeListeningForApproval/);
    assert.match(page, /resumeListeningForApproval\(\);/);
    assert.match(page, /state\.settings\.handsFree \|\| !state\.settings\.voiceApproval/);
  });

  it('is a setting the user can see and turn off', () => {
    const html = fs.readFileSync(path.join(__dirname, '..', 'lib', 'center-ui', 'jarvis-studio.html'), 'utf8');
    assert.match(html, /id="voiceApprovalInput"/);
    assert.match(html, /Answer approvals by voice/);
    assert.match(page, /voiceApproval: true/);
    assert.match(page, /\$\('voiceApprovalInput'\)\.checked/);
  });
});

describe('edge tts helpers', () => {
  const audioFrame = (pathName, audio) => {
    const header = Buffer.from(`Path:${pathName}\r\nContent-Type:audio/mpeg\r\n`, 'utf8');
    const prefix = Buffer.alloc(2);
    prefix.writeUInt16BE(header.length, 0);
    return Buffer.concat([prefix, header, audio]);
  };

  it('escapes SSML and clamps speech controls', () => {
    assert.strictEqual(edgeTts.escapeXml(`<a href="x">&'`), '&lt;a href=&quot;x&quot;&gt;&amp;&apos;');
    assert.strictEqual(edgeTts.escapeXml('ok\u0000\u0007\n\t'), 'ok  \n\t');
    assert.strictEqual(edgeTts.localeOf('hi-IN-MadhurNeural'), 'hi-IN');
    assert.strictEqual(edgeTts.localeOf('bad'), '');
    assert.strictEqual(edgeTts.localeOf(null), '');

    assert.strictEqual(edgeTts.ratePercent(1.25), '+25%');
    assert.strictEqual(edgeTts.ratePercent(0.9), '-10%');
    assert.strictEqual(edgeTts.ratePercent(5), '+100%');
    assert.strictEqual(edgeTts.ratePercent(0.1), '-50%');
    assert.strictEqual(edgeTts.ratePercent('not a number'), '+0%');
    assert.strictEqual(edgeTts.pitchHz(12.6), '+13Hz');
    assert.strictEqual(edgeTts.pitchHz(-80), '-50Hz');
    assert.strictEqual(edgeTts.pitchHz(80), '+50Hz');
    assert.strictEqual(edgeTts.pitchHz(undefined), '+0Hz');

    const ssml = edgeTts.buildSSML({
      text: '5 < 6 & "yes"',
      voice: 'en-US-AriaNeural',
      rate: 1.25,
      pitch: 5
    });
    assert.match(ssml, /^<speak version='1\.0' xmlns='http:\/\/www\.w3\.org\/2001\/10\/synthesis' xml:lang='en-US'>/);
    assert.match(ssml, /<voice name='en-US-AriaNeural'>/);
    assert.match(ssml, /<prosody pitch='\+5Hz' rate='\+25%' volume='\+0%'>/);
    assert.match(ssml, /5 &lt; 6 &amp; &quot;yes&quot;<\/prosody><\/voice><\/speak>$/);
  });

  it('derives the Sec-MS-GEC token on a five-minute boundary', () => {
    const base = 1700000400000;
    assert.strictEqual(
      edgeTts.secMsGec(base),
      'CA2F7F35ACEB51738EEE9E9FEF6A5E9E6165A29E7FDE395479BB9F57DABB7086'
    );
    assert.strictEqual(edgeTts.secMsGec(base + 299999), edgeTts.secMsGec(base));
    assert.strictEqual(
      edgeTts.secMsGec(base + 300000),
      '30633CDB70E511B740952B359423B84DF4C613CB215915423C11BE2C124B69CF'
    );
  });

  it('parses binary audio frames and drops metadata', () => {
    const audio = Buffer.from([1, 2, 3, 4]);
    const header = Buffer.from('Path:audio\r\nContent-Type:audio/mpeg\r\n', 'utf8');
    const prefix = Buffer.alloc(2);
    prefix.writeUInt16BE(header.length, 0);
    const parsed = edgeTts.parseBinaryFrame(Buffer.concat([prefix, header, audio]));
    assert.strictEqual(parsed.header, header.toString('utf8'));
    assert.deepStrictEqual(parsed.audio, audio);

    const meta = Buffer.from('Path:turn.start\r\n', 'utf8');
    const metaPrefix = Buffer.alloc(2);
    metaPrefix.writeUInt16BE(meta.length, 0);
    const dropped = edgeTts.parseBinaryFrame(Buffer.concat([metaPrefix, meta, audio]));
    assert.strictEqual(dropped.audio.length, 0);

    assert.strictEqual(edgeTts.parseBinaryFrame(Buffer.from([1])).audio.length, 0);
    assert.strictEqual(edgeTts.parseBinaryFrame(prefix.subarray(0, 1)).audio.length, 0);
    const truncated = edgeTts.parseBinaryFrame(Buffer.concat([Buffer.from([0, 50]), Buffer.from('short')]));
    assert.strictEqual(truncated.audio.length, 0);
  });

  it('detects scripts and keeps Latin text on the fallback', () => {
    assert.strictEqual(edgeTts.detectLanguage('नमस्ते दुनिया'), 'hi-IN');
    assert.strictEqual(edgeTts.detectLanguage('আমি ভালো আছি'), 'bn-IN');
    assert.strictEqual(edgeTts.detectLanguage('こんにちは世界'), 'ja-JP');
    assert.strictEqual(edgeTts.detectLanguage('你好世界'), 'zh-CN');
    assert.strictEqual(edgeTts.detectLanguage('مرحبا بالعالم'), 'ar-SA');
    assert.strictEqual(edgeTts.detectLanguage('Привет мир'), 'ru-RU');
    assert.strictEqual(edgeTts.detectLanguage('Hello world, this is Hinglish'), 'en-IN');
    assert.strictEqual(edgeTts.detectLanguage('Hello world', 'en-US'), 'en-US');
    assert.strictEqual(edgeTts.detectLanguage('क', 'en-US'), 'en-US');
    assert.strictEqual(edgeTts.detectLanguage('', 'hi-IN'), 'hi-IN');
  });

  it('picks a voice by locale, gender and language, with a built-in fallback', () => {
    const voices = [
      { shortName: 'en-US-Male', locale: 'en-US', gender: 'Male' },
      { shortName: 'en-US-Female', locale: 'en-US', gender: 'Female' },
      { shortName: 'en-GB-Female', locale: 'en-GB', gender: 'Female' },
      { shortName: 'hi-IN-Male', locale: 'hi-IN', gender: 'Male' }
    ];
    assert.strictEqual(edgeTts.pickVoice(voices, 'en-US', { gender: 'Female' }), 'en-US-Female');
    assert.strictEqual(edgeTts.pickVoice(voices, 'en-US'), 'en-US-Male');
    assert.strictEqual(edgeTts.pickVoice(voices, 'en-US', { gender: 'Neutral' }), 'en-US-Male');
    assert.strictEqual(edgeTts.pickVoice(voices, 'en-CA', { gender: 'Female' }), 'en-US-Female');
    assert.strictEqual(edgeTts.pickVoice(voices, 'ja-JP'), null);
    assert.strictEqual(edgeTts.pickVoice(voices, ''), null);
    assert.strictEqual(edgeTts.pickVoice([], 'hi-IN', { gender: 'Female' }), 'hi-IN-SwaraNeural');
  });

  it('falls back to built-in voices offline and backs off before retrying', async () => {
    const now = 1700000000000;
    let fetchCalls = 0;
    let captured = null;
    const failingFetch = async (url, options) => {
      fetchCalls += 1;
      captured = { url, options };
      return { ok: false, status: 503 };
    };
    const first = await edgeTts.listVoices({ fetchImpl: failingFetch, now: () => now, force: true });
    assert.strictEqual(first.source, 'builtin');
    assert.deepStrictEqual(first.voices, edgeTts.BUILTIN_VOICES);
    assert.strictEqual(fetchCalls, 1);
    assert.match(captured.url, /[?&]TrustedClientToken=/);
    assert.match(captured.url, /[?&]Sec-MS-GEC=/);
    assert.strictEqual(captured.options.headers.Origin, 'chrome-extension://jdiccldimpdaibmpdkjnbmckianbfold');
    assert.match(captured.options.headers['User-Agent'], /Edg\/130/);
    assert.match(captured.options.headers.Accept, /application\/json/);

    const cached = await edgeTts.listVoices({
      fetchImpl: async () => { fetchCalls += 1; throw new Error('must not retry yet'); },
      now: () => now + 30000
    });
    assert.strictEqual(cached.source, 'builtin');
    assert.strictEqual(fetchCalls, 1);

    // The short failure cache expires, and an empty list is still offline.
    const retried = await edgeTts.listVoices({
      fetchImpl: async () => {
        fetchCalls += 1;
        return { ok: true, json: async () => [] };
      },
      now: () => now + 61000
    });
    assert.strictEqual(retried.source, 'builtin');
    assert.strictEqual(fetchCalls, 2);

    const noFetch = await edgeTts.listVoices({ fetchImpl: null, force: true });
    assert.strictEqual(noFetch.source, 'builtin');
    assert.deepStrictEqual(noFetch.voices, edgeTts.BUILTIN_VOICES);
    assert.strictEqual(fetchCalls, 2);
  });

  it('caches fetched voices and cleans their friendly names', async () => {
    const now = 1800000000000;
    const edgeVoices = [
      {
        ShortName: 'en-US-AriaNeural',
        Locale: 'en-US',
        Gender: 'Female',
        FriendlyName: 'Microsoft Aria Online (Natural) - English (United States)'
      },
      {
        ShortName: 'hi-IN-SwaraNeural',
        Locale: 'hi-IN',
        Gender: 'Female',
        FriendlyName: 'Microsoft Swara Online (Natural) - Hindi (India)'
      }
    ];
    let calls = 0;
    const fetched = await edgeTts.listVoices({
      fetchImpl: async () => {
        calls += 1;
        return { ok: true, json: async () => edgeVoices };
      },
      now: () => now,
      force: true
    });
    assert.strictEqual(fetched.source, 'edge');
    assert.deepStrictEqual(fetched.voices, [
      { shortName: 'en-US-AriaNeural', locale: 'en-US', gender: 'Female', friendlyName: 'Aria' },
      { shortName: 'hi-IN-SwaraNeural', locale: 'hi-IN', gender: 'Female', friendlyName: 'Swara' }
    ]);
    assert.strictEqual(calls, 1);

    const cached = await edgeTts.listVoices({
      fetchImpl: async () => { calls += 1; throw new Error('should use the cache'); },
      now: () => now + 1000
    });
    assert.strictEqual(cached.source, 'edge');
    assert.strictEqual(calls, 1);

    const refreshed = await edgeTts.listVoices({
      fetchImpl: async () => {
        calls += 1;
        return {
          ok: true,
          json: async () => [{
            ShortName: 'en-GB-SoniaNeural',
            Locale: 'en-GB',
            Gender: 'Female',
            FriendlyName: 'Microsoft Sonia Online (Natural) - English (United Kingdom)'
          }]
        };
      },
      now: () => now + 2000,
      force: true
    });
    assert.strictEqual(calls, 2);
    assert.strictEqual(refreshed.source, 'edge');
    assert.strictEqual(refreshed.voices.length, 1);
    assert.strictEqual(refreshed.voices[0].friendlyName, 'Sonia');
  });

  it('synthesizes audio over an injected connection and sends SSML', async () => {
    const sent = [];
    const headers = {};
    let connectedUrl = '';
    let closed = false;
    const audio = Buffer.from('mp3 audio bytes');
    const connect = (url, requestHeaders, handlers) => {
      connectedUrl = url;
      Object.assign(headers, requestHeaders);
      const socket = {
        send(text) { sent.push(text); },
        close() { closed = true; }
      };
      setImmediate(() => {
        handlers.onOpen();
        setImmediate(() => {
          handlers.onBinary(audioFrame('audio', audio));
          handlers.onText('X-RequestId:1\r\nPath:turn.end\r\n\r\n');
        });
      });
      return socket;
    };
    const result = await edgeTts.synthesize({
      text: '  Hello <Jarvis> & "friends"  ',
      voice: 'en-US-AriaNeural',
      rate: 1.25,
      pitch: -3,
      connect,
      now: () => 1700000400000
    });
    assert.deepStrictEqual(result, audio);
    assert.match(connectedUrl, /^wss:\/\/api\.msedgeservices\.com\/tts\/cognitiveservices\/websocket\/v1\?/);
    assert.match(connectedUrl, /Ocp-Apim-Subscription-Key=/);
    assert.match(connectedUrl, /Sec-MS-GEC=/);
    assert.match(connectedUrl, /ConnectionId=[0-9a-f]{32}/);
    assert.strictEqual(headers.Origin, 'chrome-extension://jdiccldimpdaibmpdkjnbmckianbfold');
    assert.strictEqual(sent.length, 2);
    assert.match(sent[0], /Path:speech\.config/);
    assert.match(sent[0], /audio-24khz-48kbitrate-mono-mp3/);
    assert.match(sent[1], /Path:ssml/);
    assert.match(sent[1], /<voice name='en-US-AriaNeural'>/);
    assert.match(sent[1], /pitch='-3Hz' rate='\+25%'/);
    assert.match(sent[1], /Hello &lt;Jarvis&gt; &amp; &quot;friends&quot;/);
    assert.strictEqual(closed, true);
  });

  it('ignores an invalid voice name in the SSML request', async () => {
    const sent = [];
    const audio = Buffer.from([1, 2]);
    const connect = (url, headers, handlers) => {
      const socket = {
        send(text) {
          sent.push(text);
          if (sent.length === 2) {
            setImmediate(() => {
              handlers.onBinary(audioFrame('audio', audio));
              handlers.onText('Path:turn.end\r\n\r\n');
            });
          }
        },
        close() {}
      };
      setImmediate(() => handlers.onOpen());
      return socket;
    };
    const result = await edgeTts.synthesize({ text: 'hi', voice: 'en-US-AriaNeural\r\nInjected', connect });
    assert.deepStrictEqual(result, audio);
    assert.match(sent[1], /<voice name='en-IN-PrabhatNeural'>/);
    assert.strictEqual(edgeTts.isVoiceName('en-US-AriaNeural'), true);
    assert.strictEqual(edgeTts.isVoiceName('bad voice'), false);
  });

  it('refuses bad input and reports connection, timeout and empty answers', async () => {
    let attempted = 0;
    const connect = () => { attempted += 1; return { send() {}, close() {} }; };
    await assert.rejects(edgeTts.synthesize({ text: '   ', connect }), /Nothing to speak/);
    await assert.rejects(
      edgeTts.synthesize({ text: 'x'.repeat(edgeTts.MAX_TEXT_CHARS + 1), connect }),
      /longer than 3000/
    );
    assert.strictEqual(attempted, 0);

    const earlyClose = (url, headers, handlers) => {
      setImmediate(() => handlers.onError(new Error('refused')));
      return { send() {}, close() {} };
    };
    await assert.rejects(edgeTts.synthesize({ text: 'hi', connect: earlyClose }), /refused/);

    const noAudio = (url, headers, handlers) => {
      const socket = { send() {}, close() {} };
      setImmediate(() => {
        handlers.onOpen();
        setImmediate(() => handlers.onText('Path:turn.end\r\n\r\n'));
      });
      return socket;
    };
    await assert.rejects(edgeTts.synthesize({ text: 'hi', connect: noAudio }), /returned no audio/);

    let timedOutClosed = false;
    const silent = () => ({ send() {}, close() { timedOutClosed = true; } });
    await assert.rejects(edgeTts.synthesize({ text: 'hi', timeoutMs: 20, connect: silent }), /timed out after 20ms/);
    assert.strictEqual(timedOutClosed, true);
  });
});

describe('always-listening window', () => {
  const { findChromium, startJarvisServer } = require('../lib/jarvis-studio-server');

  it('finds a Chromium browser or says it cannot', () => {
    const found = findChromium(process.env);
    assert.ok(found === null || typeof found === 'string');
    if (found) assert.ok(fs.existsSync(found), 'a reported browser path exists');
    // An empty environment must not crash the lookup on Windows, where the
    // candidates are built from environment variables.
    assert.doesNotThrow(() => findChromium({}));
  });

  it('asks the page to start hands-free, without opening a browser in a test', async () => {
    const started = await startJarvisServer({ port: 0, open: false, listen: true, env: process.env });
    try {
      assert.match(started.openUrl, /\?handsfree=1$/);
      assert.ok(!started.url.includes('handsfree'), 'the plain URL stays plain');
      assert.ok(started.build && typeof started.build.time === 'string', 'the startup result names the build time');
      // Any studio source may be the newest one: the set includes
      // proxy/smart-executor.js as well as lib/jarvis-*.js.
      assert.match(started.build.file, /^(?:lib|proxy)\/[\w./-]+$/);
      assert.strictEqual(started.build.restartRequired, false);
    } finally {
      started.jarvis.stopAll();
      await new Promise(resolve => started.server.close(resolve));
    }
  });

  it('starts listening by itself only when asked, and keeps the screen awake', () => {
    const page = fs.readFileSync(path.join(__dirname, '..', 'lib', 'center-ui', 'jarvis-studio.js'), 'utf8');
    assert.match(page, /function startAlwaysListening/);
    assert.match(page, /get\('handsfree'\)/);
    assert.match(page, /if \(asked !== '1'\) return;/, 'a plain visit must not switch the microphone on');
    assert.match(page, /navigator\.wakeLock\.request\('screen'\)/);
    assert.match(page, /releaseWakeLock/);
  });
});

describe('a busy port does not stop the studio', () => {
  const { startJarvisServer } = require('../lib/jarvis-studio-server');

  it('moves to the next free port and says which one it took', async () => {
    const first = await startJarvisServer({ port: 0, open: false, env: process.env });
    // Ask for the port that is now taken. The studio must start anyway, so
    // `danavam jarvis studio --listen` never fails with "port busy".
    const second = await startJarvisServer({ port: first.port, open: false, env: process.env });
    try {
      assert.strictEqual(first.movedPort, false, 'a free port is taken as asked');
      assert.strictEqual(second.requestedPort, first.port);
      assert.notStrictEqual(second.port, first.port);
      assert.strictEqual(second.movedPort, true);
      assert.ok(second.port > first.port, 'the next ports are tried in order');
      assert.ok(second.url.includes(String(second.port)), 'the URL names the port that was really taken');

      // Both are real, reachable servers.
      for (const started of [first, second]) {
        const response = await fetch(`http://127.0.0.1:${started.port}/health`);
        assert.strictEqual(response.status, 200);
        assert.strictEqual((await response.json()).service, 'jarvis-studio');
      }
    } finally {
      for (const started of [first, second]) {
        started.jarvis.stopAll();
        await new Promise(resolve => {
          started.server.close(resolve);
          if (typeof started.server.closeAllConnections === 'function') started.server.closeAllConnections();
        });
      }
    }
  });

  it('still refuses a busy port when the caller insists on one', async () => {
    const first = await startJarvisServer({ port: 0, open: false, env: process.env });
    try {
      await assert.rejects(
        () => startJarvisServer({ port: first.port, open: false, autoPort: false, env: process.env }),
        error => error.code === 'EADDRINUSE'
      );
    } finally {
      first.jarvis.stopAll();
      await new Promise(resolve => {
        first.server.close(resolve);
        if (typeof first.server.closeAllConnections === 'function') first.server.closeAllConnections();
      });
    }
  });
});


// ─── the spoken voice ──────────────────────────────────────────────────

describe('what the voice is given to say', () => {
  const page = fs.readFileSync(path.join(__dirname, '..', 'lib', 'center-ui', 'jarvis-studio.js'), 'utf8');

  /** Lift one page function out of the IIFE and run it here. */
  function pageFunction(name, extra = '') {
    const start = page.indexOf(`  function ${name}(`);
    assert.ok(start > -1, `${name} is in the page`);
    const end = page.indexOf('\n  }\n', start) + 4;
    // eslint-disable-next-line no-new-func
    return new Function(`${extra}\n${page.slice(start, end)}\nreturn ${name};`)();
  }

  const cleanForSpeech = pageFunction('cleanForSpeech');
  const sentenceCut = pageFunction('sentenceCut', 'const SPEECH_MIN_CHUNK = 40; const SPEECH_MAX_CHUNK = 320;');
  const pausedSpeechCut = pageFunction('pausedSpeechCut', 'const SPEECH_PARTIAL_MIN = 20;');

  it('never reads markdown, paths, flags or addresses out loud', () => {
    const spoken = cleanForSpeech([
      '## Done, Sir',
      '',
      'I changed **lib/center-ui/jarvis-studio.js** and ran `npm run check:docs`.',
      '',
      '- Added the `--listen` flag',
      '- See [the notes](https://example.com/notes) or https://example.com/x',
      '',
      '```js',
      'const x = 1;',
      '```'
    ].join('\n'));
    assert.ok(!/[*#`|]/.test(spoken), `no markdown marks: ${spoken}`);
    assert.ok(!spoken.includes('https'), 'no addresses');
    assert.ok(!spoken.includes('lib/center-ui'), `no path separators: ${spoken}`);
    assert.ok(/listen/.test(spoken) && !/--listen/.test(spoken), `a flag is read as a word: ${spoken}`);
    assert.ok(/[Cc]ode is on screen/.test(spoken), 'code is not read out');
    assert.ok(/the notes/.test(spoken), 'the words of a link are kept');
  });

  it('turns a table row, a dash and a symbol into words', () => {
    assert.match(cleanForSpeech('| Tests | 770 passed |'), /Tests, 770 passed/);
    assert.match(cleanForSpeech('It is ready - almost.'), /ready, almost/);
    assert.match(cleanForSpeech('Coverage is 92%'), /92 percent/);
    assert.match(cleanForSpeech('yes/no'), /yes no/);
    assert.match(cleanForSpeech('a & b'), /a and b/);
    assert.strictEqual(cleanForSpeech('\u2705 \ud83c\udf89'), '');
  });

  it('cuts the stream into sentences, and waits when one is not finished yet', () => {
    assert.strictEqual(sentenceCut('I am looking at the file'), 0, 'an unfinished sentence waits');
    assert.strictEqual(sentenceCut('Version 1.3.0'), 0, 'a version number is not a sentence end');
    const text = 'I have read the whole file and it looks correct. Now the tests';
    const cut = sentenceCut(text);
    assert.ok(cut > 40 && text.slice(0, cut).trim().endsWith('correct.'), `cut at the sentence: ${cut}`);
    const long = `${'word '.repeat(90)}and on it goes`;
    assert.ok(sentenceCut(long) > 40 && sentenceCut(long) <= 320, 'a long line is cut anyway');
    assert.ok(sentenceCut('Line one.\n\nLine two.') > 0, 'a blank line ends a chunk');
  });

  it('speaks an unfinished sentence when the model pauses mid-sentence', () => {
    assert.strictEqual(pausedSpeechCut(''), 0);
    assert.strictEqual(pausedSpeechCut('I am still'), 0, 'a tiny fragment waits for more words');
    assert.strictEqual(pausedSpeechCut('```js\nconst answer = 42;'), 0, 'an open code block waits for its end');
    const partial = 'I am still checking the files on this machine';
    const cut = pausedSpeechCut(partial);
    assert.strictEqual(cut, partial.lastIndexOf(' '), 'a pause after a word leaves that word for the next chunk');
    assert.strictEqual(partial.slice(cut), ' machine');
    assert.strictEqual(
      pausedSpeechCut('I am still checking the report and updat'),
      'I am still checking the report and'.length,
      'a pause in the middle of a word cuts back to the last space'
    );
    assert.strictEqual(pausedSpeechCut('The report is ready.'), 'The report is ready.'.length, 'a complete short sentence is said whole');
    assert.strictEqual(pausedSpeechCut('I am still checking the files '), 'I am still checking the files '.length, 'trailing whitespace is already a boundary');
    assert.strictEqual(pausedSpeechCut('abcdefghijklmnopqrstuvwxyz'), 26, 'a long single word with no space is still spoken');
    assert.match(page, /const SPEECH_PAUSE_MS = 2500;/);
    assert.match(page, /stream\.pauseTimer = setTimeout\(\(\) => flushPausedSpeech\(generation\), SPEECH_PAUSE_MS\);/);
    assert.match(page, /function flushPausedSpeech\(generation\)/);
    assert.match(page, /clearSpeechPause\(stream\);/);
    assert.match(page, /clearSpeechPause\(state\.stream\);/);
  });

  it('speaks the answer while it is still being written', () => {
    assert.match(page, /case 'delta':[\s\S]{0,400}speakStreamPush\(event\.text\)/);
    assert.match(page, /item\.fetching = fetchEdgeSpeech\(clean\)/);
    assert.match(page, /if \(item\.fetching\) await item\.fetching;/);
    assert.match(page, /if \(state\.streamSpeaking && state\.stream[\s\S]{0,200}speakStreamEnd\(event\.text\)/);
  });

  it('never leaves silence without saying why', () => {
    assert.match(page, /function unlockAudio/);
    assert.match(page, /function offerBlockedSpeech/);
    assert.match(page, /getVoices\(\)\.length && attempt < 3/);
    assert.match(page, /SPEECH_START_TIMEOUT_MS/);
    assert.match(page, /speechSynthesis\.pause\(\);\s*\n\s*window\.speechSynthesis\.resume\(\);/);
    assert.match(page, /function noteEdgeFailure/);
    assert.match(page, /function renderVoiceStatus/);
    const html = fs.readFileSync(path.join(__dirname, '..', 'lib', 'center-ui', 'jarvis-studio.html'), 'utf8');
    assert.match(html, /id="soundUnlockBtn"/);
    assert.match(html, /id="voiceStatusNote"/);
  });
});

// the desktop approval card names the model that will see the screen

describe('the desktop approval card names the model', () => {
  const page = fs.readFileSync(path.join(__dirname, '..', 'lib', 'center-ui', 'jarvis-studio.js'), 'utf8');
  const start = page.indexOf('  function desktopApprovalSummary(');
  assert.ok(start > -1, 'desktopApprovalSummary is in the page');
  const end = page.indexOf('\n  }\n', start) + 4;
  // eslint-disable-next-line no-new-func
  const desktopApprovalSummary = new Function(`${page.slice(start, end)}\nreturn desktopApprovalSummary;`)();

  it('shows the provider and decider, and stays empty without them', () => {
    assert.strictEqual(desktopApprovalSummary({}), '');
    assert.strictEqual(desktopApprovalSummary({ desktopProvider: '  ' }), '');
    assert.strictEqual(desktopApprovalSummary({ desktopProvider: 'openrouter:vision' }), 'Freefall: provider openrouter:vision');
    assert.strictEqual(
      desktopApprovalSummary({ desktopProvider: 'openrouter:vision', desktopDecider: 'local' }),
      'Freefall: provider openrouter:vision; decider local'
    );
    assert.ok(page.includes('const desktopNote = desktopApprovalSummary(event);'));
    assert.ok(page.includes('<p class="approval-desktop">${escapeHtml(desktopNote)}</p>'));
  });
});

// ─── what Jarvis calls the user ────────────────────────────────────────

describe('the preferred name', () => {
  it('is asked once, saved, and read back', () => {
    const home = { ...env, DANAVAM_HOME: path.join(root, 'profile-home') };
    assert.deepStrictEqual(jarvisStore.readProfile(home), { name: '', askedAt: null });
    const saved = jarvisStore.saveProfile(home, { name: ' Hemant  Rao ', asked: true });
    assert.strictEqual(saved.name, 'Hemant Rao');
    assert.ok(saved.askedAt, 'the question is marked as asked');
    assert.strictEqual(jarvisStore.readProfile(home).name, 'Hemant Rao');
    const cleared = jarvisStore.saveProfile(home, { name: '', asked: true });
    assert.strictEqual(cleared.name, '');
    assert.ok(cleared.askedAt);
  });

  it('refuses anything that is not a name', () => {
    const home = { ...env, DANAVAM_HOME: path.join(root, 'profile-bad') };
    for (const bad of ['../etc/passwd', '<script>', 'a'.repeat(41), 'C:\\Windows']) {
      assert.throws(() => jarvisStore.saveProfile(home, { name: bad }), /does not look like a name/, bad);
    }
  });

  it('is in the prompt, and the question is asked on the first start only', () => {
    const home = { ...env, DANAVAM_HOME: path.join(root, 'profile-prompt') };
    const service = new JarvisService({ env: home, router: createRouter(), executor: createExecutor(), workingDir: project });
    const session = service.createSession({ workingDir: project });
    assert.match(service.systemPrompt(session), /Address them as "Sir"/);
    service.saveProfile({ name: 'Hemant', asked: true });
    assert.match(service.systemPrompt(session), /wants to be called "Hemant"/);
    const page = fs.readFileSync(path.join(__dirname, '..', 'lib', 'center-ui', 'jarvis-studio.js'), 'utf8');
    assert.match(page, /if \(!state\.profileName && !\(profile && profile\.askedAt\)\) askPreferredName\(\);/);
    assert.match(page, /if \(state\.awaitingName && text\)/);
  });
});

// ─── a whole coding job, through Claude Code ───────────────────────────

describe('jarvis.code', () => {
  const claudeChat = require('../lib/claude-chat');

  function stubClaude({ proxyOk = true, run = null } = {}) {
    const original = { proxyStatus: claudeChat.proxyStatus, runClaudeTurn: claudeChat.runClaudeTurn };
    const calls = [];
    claudeChat.proxyStatus = async () => (proxyOk
      ? { ok: true, configured: true, baseUrl: 'http://127.0.0.1:8083', status: 200 }
      : { ok: false, configured: true, baseUrl: 'http://127.0.0.1:8083', error: 'connection refused' });
    claudeChat.runClaudeTurn = async options => {
      calls.push(options);
      return run
        ? run(options)
        : { ok: true, result: { text: 'Added the feature and the tests pass.', turns: 4, claudeSessionId: 'c0ffee00-1111-2222-3333-444455556666' } };
    };
    return { calls, restore: () => Object.assign(claudeChat, original) };
  }

  function codeService({ autoApprove = true } = {}) {
    const service = serviceWith({ router: createRouter(), executor: createExecutor() });
    const session = service.createSession({ workingDir: project });
    session.autoApprove = autoApprove;
    return { service, session };
  }

  it('is offered to the model as a tool', () => {
    const { service } = codeService();
    const tool = service.tools().find(entry => entry.name === 'jarvis.code');
    assert.ok(tool, 'the tool is in the list the model sees');
    assert.deepStrictEqual(tool.parameters.required, ['task']);
    assert.deepStrictEqual(tool.parameters.properties.mode.enum, ['plan', 'ask', 'edits', 'full']);
  });

  it('runs the job in the conversation\u2019s folder and reports back', async () => {
    const stub = stubClaude();
    const { service, session } = codeService();
    try {
      const result = await service._runClaudeCode({ task: 'Add a health route and a test for it' }, session);
      assert.strictEqual(result.ok, true);
      assert.match(result.report, /Added the feature/);
      assert.strictEqual(result.mode, 'edits');
      assert.strictEqual(result.workingDir, project);
      assert.strictEqual(stub.calls.length, 1);
      const passed = stub.calls[0];
      assert.strictEqual(passed.session.profile, 'danavam', 'Danavam\u2019s own settings, not the user\u2019s login');
      assert.strictEqual(passed.session.permissionMode, 'acceptEdits');
      assert.strictEqual(passed.session.workingDir, project);
      assert.strictEqual(passed.prompt, 'Add a health route and a test for it');
      // The next request continues the same Claude conversation.
      await service._runClaudeCode({ task: 'Now add the tests' }, session);
      assert.strictEqual(stub.calls[1].session.claudeSessionId, 'c0ffee00-1111-2222-3333-444455556666');
      // Unless the model asks for a clean start.
      await service._runClaudeCode({ task: 'Start again', fresh: true }, session);
      assert.strictEqual(stub.calls[2].session.claudeSessionId, null);
    } finally {
      stub.restore();
    }
  });

  it('maps the four modes, and only "full" is hands-off', async () => {
    const stub = stubClaude();
    const { service, session } = codeService();
    try {
      await service._runClaudeCode({ task: 'Plan it', mode: 'plan' }, session);
      await service._runClaudeCode({ task: 'Ask me first', mode: 'ask' }, session);
      await service._runClaudeCode({ task: 'Build it', mode: 'full' }, session);
      await service._runClaudeCode({ task: 'Nonsense mode', mode: 'whatever' }, session);
      assert.deepStrictEqual(stub.calls.map(call => call.session.permissionMode), ['plan', 'default', 'bypassPermissions', 'acceptEdits']);
      assert.strictEqual(typeof stub.calls[1].onPermissionRequest, 'function', 'ask mode bridges Claude Code permission prompts');
      for (const index of [0, 2, 3]) {
        assert.ok(!stub.calls[index].onPermissionRequest, 'other modes run without the permission bridge');
      }
    } finally {
      stub.restore();
    }
  });

  it('bridges each Claude permission prompt to a Jarvis approval card in ask mode', async () => {
    const stub = stubClaude({
      run: async options => {
        const bash = await options.onPermissionRequest({
          requestId: 'r1', toolName: 'Bash', displayName: 'Bash',
          input: { command: 'npm test' }, description: 'Run the test suite', toolUseId: 't1'
        });
        const write = await options.onPermissionRequest({
          requestId: 'r2', toolName: 'Write', displayName: 'Write',
          input: { file_path: path.join(project, 'src', 'new-file.js'), content: 'x' }, toolUseId: 't2'
        });
        return {
          ok: true,
          result: {
            text: 'done', turns: 2, claudeSessionId: 'c0ffee00-1111-2222-3333-444455556666',
            permissionDenials: write ? [] : [{ tool_name: 'Write', tool_use_id: 't2' }]
          }
        };
      }
    });
    const { service, session } = codeService({ autoApprove: false });
    const asked = [];
    service.requestApproval = async (id, info) => {
      asked.push(info);
      if (info.tool === 'jarvis.code') return true;
      return info.tool === 'jarvis.code.Bash';
    };
    try {
      const result = await service._runClaudeCode({ task: 'Run the tests and add a file', mode: 'ask' }, session);
      assert.strictEqual(result.ok, true);
      assert.strictEqual(result.mode, 'ask');
      assert.strictEqual(result.deniedActions, 1, 'a refused Claude tool is reported as a denied action');
      assert.strictEqual(asked.length, 3, 'the job card plus two permission cards');
      const bash = asked.find(info => info.tool === 'jarvis.code.Bash');
      assert.ok(bash, 'the prompt is scoped to the Claude tool for per-tool approval');
      assert.strictEqual(bash.kind, 'action');
      assert.strictEqual(bash.category, 'code');
      assert.strictEqual(bash.label, 'Claude Code wants to use Bash');
      assert.strictEqual(bash.summary, 'npm test');
      assert.strictEqual(bash.command, 'npm test');
      assert.strictEqual(bash.workingDir, project);
      const write = asked.find(info => info.tool === 'jarvis.code.Write');
      assert.ok(write);
      assert.strictEqual(write.label, 'Claude Code wants to use Write');
      assert.strictEqual(write.summary, path.join(project, 'src', 'new-file.js'));
    } finally {
      stub.restore();
    }
  });

  it('answers Claude permission prompts through the real card, remembering a tool and denying another', async () => {
    const stub = stubClaude({
      run: async options => {
        const first = await options.onPermissionRequest({
          requestId: 'r1', toolName: 'Bash', displayName: 'Bash',
          input: { command: 'echo one' }, toolUseId: 't1'
        });
        const second = await options.onPermissionRequest({
          requestId: 'r2', toolName: 'Bash', displayName: 'Bash',
          input: { command: 'echo two' }, toolUseId: 't2'
        });
        const third = await options.onPermissionRequest({
          requestId: 'r3', toolName: 'Write', displayName: 'Write',
          input: { file_path: path.join(project, 'blocked.txt') }, toolUseId: 't3'
        });
        return {
          ok: true,
          result: {
            text: 'done', turns: 3, claudeSessionId: 'c0ffee00-1111-2222-3333-444455556666',
            permissionDenials: third ? [] : [{ tool_name: 'Write', tool_use_id: 't3' }]
          }
        };
      }
    });
    const { service, session } = codeService({ autoApprove: false });
    const waitFor = async predicate => {
      const deadline = Date.now() + 3000;
      while (Date.now() < deadline) {
        const found = predicate();
        if (found) return found;
        await new Promise(resolve => setTimeout(resolve, 5));
      }
      throw new Error('timed out waiting for approval');
    };
    try {
      const running = service._runClaudeCode({ task: 'Do two commands and a write', mode: 'ask' }, session);
      const job = await waitFor(() => [...service.approvals.values()].find(entry => entry.info.tool === 'jarvis.code'));
      assert.ok(job);
      assert.match(job.info.label, /Claude Code \(ask\)/);
      assert.strictEqual(service.decideApproval(session.id, job.id, true, { by: 'ui' }), true);

      const bash = await waitFor(() => [...service.approvals.values()].find(entry => entry.info.tool === 'jarvis.code.Bash'));
      assert.strictEqual(bash.info.summary, 'echo one');
      assert.strictEqual(service.decideApproval(session.id, bash.id, true, { by: 'ui', alwaysTool: true }), true);
      assert.deepStrictEqual(session.autoApproveTools, ['jarvis.code.Bash']);

      // The second Bash call is covered by the per-tool approval, with no card.
      const write = await waitFor(() => [...service.approvals.values()].find(entry => entry.info.tool === 'jarvis.code.Write'));
      assert.strictEqual(write.info.summary, path.join(project, 'blocked.txt'));
      assert.strictEqual(service.decideApproval(session.id, write.id, false, { by: 'ui' }), true);

      const result = await running;
      assert.strictEqual(result.ok, true);
      assert.strictEqual(result.deniedActions, 1);
      const audit = jarvisStore.readAudit(env, { limit: 20 }).entries;
      const bashAudits = audit.filter(entry => entry.tool === 'jarvis.code.Bash');
      assert.ok(bashAudits.some(entry => entry.approved === true && entry.decidedBy === 'ui'));
      const auto = bashAudits.find(entry => entry.decidedBy === 'auto-approve');
      assert.ok(auto, 'the remembered tool is auto-approved through the audited path');
      assert.strictEqual(auto.approved, true);
      const denied = audit.find(entry => entry.tool === 'jarvis.code.Write');
      assert.ok(denied);
      assert.strictEqual(denied.approved, false);
      assert.strictEqual(denied.decidedBy, 'ui');
    } finally {
      stub.restore();
    }
  });

  it('auto-approves ask-mode permission prompts only through the audited auto-approve path', async () => {
    let allowed = false;
    const stub = stubClaude({
      run: async options => {
        allowed = await options.onPermissionRequest({
          requestId: 'r1', toolName: 'Bash', displayName: 'Bash',
          input: { command: 'npm run build' }, toolUseId: 't1'
        });
        return { ok: true, result: { text: 'built', turns: 1, claudeSessionId: 'c0ffee00-1111-2222-3333-444455556666' } };
      }
    });
    const { service, session } = codeService({ autoApprove: true });
    try {
      const result = await service._runClaudeCode({ task: 'Build it', mode: 'ask' }, session);
      assert.strictEqual(result.ok, true);
      assert.strictEqual(allowed, true);
      const entry = jarvisStore.readAudit(env, { limit: 20 }).entries
        .find(item => item.tool === 'jarvis.code.Bash' && item.approved === true);
      assert.ok(entry, 'the automatic approval is recorded');
      assert.strictEqual(entry.decidedBy, 'auto-approve');
    } finally {
      stub.restore();
    }
  });

  it('asks first, and a refusal stops it', async () => {
    const stub = stubClaude();
    const { service, session } = codeService({ autoApprove: false });
    try {
      const asked = [];
      service.requestApproval = async (id, info) => { asked.push(info); return false; };
      await assert.rejects(
        () => service._runClaudeCode({ task: 'Delete everything and start over' }, session),
        /refused the coding task/
      );
      assert.strictEqual(stub.calls.length, 0, 'nothing runs without approval');
      assert.strictEqual(asked.length, 1);
      assert.strictEqual(asked[0].tool, 'jarvis.code');
      assert.match(asked[0].label, /Claude Code \(edits\)/);
      assert.ok(asked[0].label.includes(project), 'the card names the folder');
    } finally {
      stub.restore();
    }
  });

  it('says what is wrong instead of failing minutes later', async () => {
    const noProxy = stubClaude({ proxyOk: false });
    const { service, session } = codeService();
    try {
      await assert.rejects(
        () => service._runClaudeCode({ task: 'Build it' }, session),
        /needs the Danavam proxy/
      );
      assert.strictEqual(noProxy.calls.length, 0);
      await assert.rejects(() => service._runClaudeCode({ task: '  ' }, session), /task is required/);
    } finally {
      noProxy.restore();
    }
  });

  it('starts a fresh conversation when the old one is gone, and passes a stop on', async () => {
    let attempt = 0;
    const stub = stubClaude({
      run: () => {
        attempt += 1;
        if (attempt === 1) return { ok: false, resumeMissing: true, error: 'The previous Claude conversation was not found.' };
        return { ok: true, result: { text: 'Done.', turns: 1, claudeSessionId: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee' } };
      }
    });
    const { service, session } = codeService();
    try {
      session.claudeCodeId = 'deadbeef-0000-1111-2222-333344445555';
      const result = await service._runClaudeCode({ task: 'Carry on' }, session);
      assert.strictEqual(result.ok, true);
      assert.strictEqual(stub.calls.length, 2);
      assert.strictEqual(stub.calls[1].session.claudeSessionId, null, 'the second run starts clean');
    } finally {
      stub.restore();
    }

    const stopped = stubClaude({ run: () => ({ ok: false, stopped: true }) });
    const second = codeService();
    try {
      const result = await second.service._runClaudeCode({ task: 'Build it' }, second.session);
      assert.strictEqual(result.ok, false);
      assert.strictEqual(result.stopped, true);
    } finally {
      stopped.restore();
    }
  });

  it('tells the model when to use it', () => {
    const { service, session } = codeService();
    const prompt = service.systemPrompt(session);
    assert.match(prompt, /jarvis\.code/);
    assert.match(prompt, /may take some minutes/);
  });
});

describe('the first-start name question never eats a real request', () => {
  const page = fs.readFileSync(path.join(__dirname, '..', 'lib', 'center-ui', 'jarvis-studio.js'), 'utf8');
  const start = page.indexOf('  function isNameAnswer(');
  const end = page.indexOf('\n  }\n', start) + 4;
  // eslint-disable-next-line no-new-func
  const isNameAnswer = new Function(`${page.slice(start, end)}\nreturn isNameAnswer;`)();

  it('takes a name, a phrasing or a refusal, and nothing else', () => {
    for (const yes of ['Hemant', 'call me Hemant', 'My name is Hemant Rao', 'mera naam Hemant hai', 'skip', 'nahi']) {
      assert.ok(isNameAnswer(yes), yes);
    }
    for (const no of ['System status', 'Open Hacker News', 'Run the command, then I will stop it', 'What can you do?', '']) {
      assert.ok(!isNameAnswer(no), no);
    }
  });

  it('sends the request and stops asking when the answer is a request', () => {
    assert.match(page, /if \(isNameAnswer\(text\)\) \{/);
    assert.match(page, /state\.awaitingName = false;\n\s+api\('\/jarvis\/profile', \{ method: 'POST', body: JSON\.stringify\(\{ name: '', asked: true \}\) \}\)/);
  });
});

// ─── the tools really available ────────────────────────────────────────

describe('Jarvis is told what its tools can really do', () => {
  // Regression, from a real conversation: a `browser.navigate` call was
  // answered in prose by a helper with no browser ("there's no
  // browser.navigate tool in this session"), that prose was stored as a
  // successful tool result, and Jarvis refused every web request for the rest
  // of the conversation - including an hour later, with the browser working.

  const workingCaps = {
    playwright: true,
    playwrightVersion: '1.65.1',
    browsers: ['chromium'],
    desktop: { available: true, version: '0.3.0' }
  };

  const executorWithCaps = (caps, handler = null) => {
    const executor = createExecutor(handler);
    const SmartExecutor = require('../proxy/smart-executor');
    executor.capabilityReport = SmartExecutor.prototype.capabilityReport.bind(executor);
    executor._browserGapReason = SmartExecutor.prototype._browserGapReason.bind(executor);
    executor.detectBrowserCapabilities = async () => caps;
    executor.detectCapabilities = async () => caps;
    return executor;
  };

  const poisoned = () => ([
    { role: 'user', content: 'aaj ka gold price batao' },
    { role: 'assistant', content: null, tool_calls: [{ id: 'c1', type: 'function', function: { name: 'browser.navigate', arguments: '{"url":"https://example.com"}' } }] },
    { role: 'tool', tool_call_id: 'c1', content: JSON.stringify({ output: "There's no `browser.navigate` tool in this session - I have no browser-automation tooling at all." }) },
    { role: 'assistant', content: 'Browser tool is session mein available nahi hai, Sir.' },
    { role: 'user', content: 'gold ka price kya hai INR batao' }
  ]);

  it('states the live capabilities in the system prompt', async () => {
    const service = serviceWith({ executor: executorWithCaps(workingCaps) });
    const session = service.createSession({ workingDir: project });

    const prompt = service.systemPrompt(session, await service.liveCapabilities());

    assert.match(prompt, /Browser: WORKING/);
    assert.match(prompt, /1\.65\.1/);
    assert.match(prompt, /overrides anything said earlier in this conversation/);
  });

  it('names the fix, not just the fault, when the browser cannot run', async () => {
    const service = serviceWith({
      executor: executorWithCaps({ playwright: false, playwrightVersion: '1.66.1', browsers: [], desktop: { available: true, version: '0.3.0' } })
    });
    const session = service.createSession({ workingDir: project });

    const prompt = service.systemPrompt(session, await service.liveCapabilities());

    assert.match(prompt, /Browser: NOT WORKING/);
    assert.match(prompt, /playwright install chromium/);
    // With no browser, the desktop is the way through - that is the point of
    // having Freefall at all.
    assert.match(prompt, /desktop\.task can open the browser/);
  });

  it('claims nothing when detection failed', () => {
    const service = serviceWith();
    const session = service.createSession({ workingDir: project });

    const prompt = service.systemPrompt(session, null);

    assert.ok(!prompt.includes('What your tools can really do right now'));
  });

  it('withdraws a stale "no such tool" result and answers it where the model is reading', async () => {
    const service = serviceWith({ executor: executorWithCaps(workingCaps) });
    const session = service.createSession({ workingDir: project });
    session.messages = poisoned();

    const caps = await service.liveCapabilities();
    assert.strictEqual(service._repairStaleToolResults(session, caps), 1);

    const repaired = JSON.parse(session.messages[2].content);
    assert.strictEqual(repaired.withdrawn, true);
    assert.match(repaired.error, /withdrawn/);
    assert.match(repaired.error, /browser tools work/);

    // The correction also goes at the end of the context: the model weighs the
    // end of the conversation far above the system prompt, which is exactly
    // why the poisoned result won in the first place.
    const reminder = service._staleRefusalReminder(session, caps);
    assert.match(reminder, /That was wrong/);
    assert.match(reminder, /browser\.navigate/);
  });

  it('leaves a true refusal alone while the browser is genuinely missing', async () => {
    const service = serviceWith({
      executor: executorWithCaps({ playwright: false, playwrightVersion: null, browsers: [], desktop: null })
    });
    const session = service.createSession({ workingDir: project });
    session.messages = poisoned();
    const before = session.messages[2].content;

    const caps = await service.liveCapabilities();

    assert.strictEqual(service._repairStaleToolResults(session, caps), 0);
    assert.strictEqual(session.messages[2].content, before);
    assert.strictEqual(service._staleRefusalReminder(session, caps), null);
  });

  it('sends the correction to the model with the poisoned turn', async () => {
    const router = createRouter([{ message: { role: 'assistant', content: 'Sone ka bhav nikal raha hoon, Sir.' } }]);
    const service = serviceWith({ router, executor: executorWithCaps(workingCaps) });
    const session = service.createSession({ workingDir: project });
    session.messages = poisoned();

    await service.chat({ sessionId: session.id, text: 'gold ka price kya hai INR batao' });

    const sent = router.calls[0].messages;
    const last = sent[sent.length - 1];
    assert.strictEqual(last.role, 'system');
    assert.match(last.content, /The browser works right now/);
    // …and the withdrawn result travelled with it.
    assert.ok(sent.some(m => m.role === 'tool' && /withdrawn/.test(m.content || '')));
  });
});
