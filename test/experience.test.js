/**
 * Experience journal tests.
 *
 * The journal must stay local, redact secrets, never throw, and produce
 * useful suggestions from real patterns (tool failures, tab overuse,
 * feedback). Run: node --test test/experience.test.js
 */

const { describe, it, before, after } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const experience = require('../lib/experience');

const CLI = path.join(__dirname, '..', 'bin', 'cli.js');

let root;
let env;

before(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'danavam-experience-test-'));
  env = { DANAVAM_HOME: path.join(root, 'home'), DANAVAM_EXPERIENCE: '1' };
});

after(() => {
  try { fs.rmSync(root, { recursive: true, force: true }); } catch { /* Windows lock */ }
});

describe('Experience journal', () => {
  it('is off during tests unless the test opts in', () => {
    assert.strictEqual(experience.enabled({ NODE_TEST_CONTEXT: 'child' }), false);
    assert.strictEqual(experience.enabled({ NODE_TEST_CONTEXT: 'child', DANAVAM_EXPERIENCE: '1' }), true);
    assert.strictEqual(experience.enabled({ DANAVAM_EXPERIENCE: '0' }), false);
  });

  it('records tool outcomes and turns failures into suggestions', () => {
    experience.clear(env);
    for (let i = 0; i < 4; i++) {
      experience.record({ type: 'tool', tool: 'browser.click', ok: i !== 0, ms: 120 }, env);
    }
    for (let i = 0; i < 3; i++) experience.record({ type: 'tabs', opened: 1 }, env);

    const report = experience.summary({ days: 30, env });
    assert.strictEqual(report.totalCalls, 4);
    assert.strictEqual(report.failedCalls, 1);
    assert.strictEqual(report.tabs.opened, 3);
    assert.ok(report.tools['browser.click']);
    assert.ok(report.suggestions.some(item => item.id === 'tool:browser.click'));
  });

  it('flags tab overuse and prefers reuse', () => {
    experience.clear(env);
    for (let i = 0; i < 6; i++) experience.record({ type: 'tabs', opened: 1, closed: 0 }, env);
    const report = experience.summary({ days: 30, env });
    const tabs = report.suggestions.find(item => item.id === 'tabs');
    assert.ok(tabs);
    assert.strictEqual(tabs.priority, 'high');
    assert.match(tabs.text, /Reuse the current tab/);
  });

  it('redacts secrets in recorded errors and feedback', () => {
    experience.clear(env);
    experience.record({ type: 'tool', tool: 'system.exec', ok: false, error: 'API_KEY=sk-ant-abcdefghijklmnop failed' }, env);
    experience.feedback('the token ghp_abcdefghijklmnopqrstuvwxyz0123 leaked', { env });
    const text = fs.readFileSync(experience.eventsFile(env), 'utf8');
    assert.doesNotMatch(text, /sk-ant-abcdefghijklmnop/);
    assert.doesNotMatch(text, /ghp_abcdefghijklmnopqrstuvwxyz0123/);
  });

  it('keeps lessons and serves them as prompt hints', () => {
    experience.clear(env);
    assert.strictEqual(experience.addLesson('Open one browser tab, not five.', { tool: 'tabs' }, env), true);
    assert.strictEqual(experience.addLesson('Read the page after clicking.', {}, env), true);
    const hints = experience.promptHints({ env, limit: 3 });
    assert.deepStrictEqual(hints.slice(0, 2), [
      'Open one browser tab, not five.',
      'Read the page after clicking.'
    ]);
    assert.match(experience.summary({ days: 30, env }).lessons[0].text, /browser tab/);
  });

  it('validates feedback ratings', () => {
    experience.clear(env);
    assert.strictEqual(experience.feedback('', { env }), false);
    assert.strictEqual(experience.feedback('good', { rating: 6, env }), false);
    assert.strictEqual(experience.feedback('good', { rating: 5, env }), true);
    const report = experience.summary({ days: 30, env });
    assert.strictEqual(report.feedback.length, 1);
    assert.strictEqual(report.feedback[0].rating, 5);
  });

  it('clears the journal', () => {
    experience.record({ type: 'tool', tool: 'browser.navigate', ok: true }, env);
    assert.ok(fs.existsSync(experience.eventsFile(env)));
    assert.ok(experience.clear(env) >= 1);
    assert.strictEqual(fs.existsSync(experience.eventsFile(env)), false);
    assert.deepStrictEqual(experience.promptHints({ env }), []);
  });

  it('CLI records feedback and reports JSON', () => {
    experience.clear(env);
    const run = args => spawnSync(process.execPath, [CLI, ...args], {
      encoding: 'utf8',
      timeout: 60000,
      input: '',
      env: {
        ...process.env,
        HOME: path.join(root, 'home'),
        USERPROFILE: path.join(root, 'home'),
        DANAVAM_HOME: env.DANAVAM_HOME,
        DANAVAM_EXPERIENCE: '1',
        DANAVAM_API_KEY: '',
        FORCE_COLOR: '0',
        NO_COLOR: '1',
        NODE_TEST_CONTEXT: '1'
      }
    });

    const feedback = run(['improve', '--feedback', 'too many tabs opened', '--rating', '2', '--json']);
    assert.strictEqual(feedback.status, 0, feedback.stderr || feedback.stdout);
    const report = JSON.parse(feedback.stdout);
    assert.strictEqual(report.feedback.length, 1);
    assert.strictEqual(report.feedback[0].rating, 2);
    assert.match(report.lessons.at(-1).text, /too many tabs/);

    // Feedback mentioning tabs becomes a high-priority hint.
    assert.ok(experience.promptHints({ env }).some(hint => /tab/i.test(hint)));

    const applied = run(['improve', '--apply', '--json']);
    assert.strictEqual(applied.status, 0, applied.stderr || applied.stdout);
    const appliedReport = JSON.parse(applied.stdout);
    assert.ok(appliedReport.applied >= 1);
    assert.ok(experience.readLessons(env).some(lesson => /tabs|windows/i.test(lesson.text)));

    const auto = run(['improve', '--auto', '--json']);
    assert.strictEqual(auto.status, 0, auto.stderr || auto.stdout);
    const autoReport = JSON.parse(auto.stdout);
    assert.strictEqual(autoReport.selfImprove.enabled, true);
    assert.strictEqual(autoReport.selfImprove.cron, '0 9 * * 1');
    const schedules = JSON.parse(fs.readFileSync(path.join(env.DANAVAM_HOME, 'schedules.json'), 'utf8')).schedules;
    assert.ok(schedules.some(s => s.trigger.selfImprove && s.enabled));

    const off = run(['improve', '--off', '--json']);
    assert.strictEqual(off.status, 0, off.stderr || off.stdout);
    const offReport = JSON.parse(off.stdout);
    assert.strictEqual(offReport.selfImprove, false);
    assert.ok(offReport.schedule);
  });
});
