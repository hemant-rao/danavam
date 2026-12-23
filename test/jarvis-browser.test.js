/**
 * Jarvis Studio real-browser UI test.
 *
 * Starts Jarvis Studio with a scripted router and a scripted executor, then
 * drives the real UI in Chromium: send a message, wait for the tool approval
 * card, approve it, and check the tool card, the final answer and the console.
 *
 * Skips cleanly when Playwright is not available.
 *
 * Run with: node --test test/jarvis-browser.test.js
 */

const { describe, it, before, after } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { JarvisService } = require('../lib/jarvis-agent');
const { startJarvisServer } = require('../lib/jarvis-studio-server');
const jarvisStore = require('../lib/jarvis-store');
const SmartExecutor = require('../proxy/smart-executor');

let root;
let env;
let project;

let playwrightAvailable = false;
let serverCounter = 0;

const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

// How long a small UI step may take. The whole suite runs in parallel with the
// rest of `npm test`, so a click -> fetch -> re-render can be starved for
// several seconds on a busy machine. 5s was enough alone and flaked in the
// full run; this only changes how long we wait, never what we assert.
const UI_WAIT = 20000;
// Playwright's default navigation budget is 30 s; see preparePage for why a
// full parallel run needs more than that to load the first page.
const NAV_WAIT = 60000;

/**
 * Wire one page for a studio test: a generous navigation budget and the
 * console/page error collector every test asserts on.
 *
 * Two things here exist because of what a full parallel `npm test` does to a
 * browser test, and both failed a run before this helper:
 *
 * - **Navigation budget.** Playwright's default is 30 s. Twenty suites loading
 *   Chromium at once push the first `page.goto` past it on a modest machine,
 *   which is a slow laptop, not a broken page, so the budget is `NAV_WAIT`.
 * - **The Edge voice 503 is not an error.** `POST /jarvis/tts` answers 503 with
 *   `code: "edge_unavailable"` whenever the Edge voice cannot be reached
 *   (`lib/jarvis-studio-server.js`), and the page is built to fall back to the
 *   browser's own voice - that fallback is tested on purpose in the cooldown
 *   tests. Chromium logs every non-2xx fetch as a console error, so any test
 *   whose answer happens to be spoken collected that 503 and failed its
 *   "no console errors" assertion offline or under load. Only that route and
 *   only 503 are dropped, matched on the request URL from
 *   `message.location()`: a 503 from any other route, and every other console
 *   error, still counts.
 */
function preparePage(page, errors) {
  page.setDefaultNavigationTimeout(NAV_WAIT);
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => {
    if (message.type() !== 'error') return;
    const text = message.text();
    const url = (message.location() || {}).url || '';
    if (/status of 503/.test(text) && /\/jarvis\/tts(\?|$)/.test(url)) return;
    errors.push(text);
  });
}

function toolCall(id, name, args = {}) {
  return {
    id,
    type: 'function',
    function: { name, arguments: JSON.stringify(args) }
  };
}

function modelResult(message) {
  return {
    message,
    usage: { promptTokens: 11, completionTokens: 7 },
    finishReason: 'stop',
    provider: 'test',
    model: 'fake-model',
    attempts: 1,
    fallbacks: []
  };
}

/**
 * One server + service per test. The router and executor are scripted, but
 * they go through the real JarvisService, real HTTP server and real UI.
 */
async function startTestServer(script, { approvalTimeoutMs = 10000, onExecute = null, sourceRoot = null } = {}) {
  // One fresh home per test so sessions, memory and audit logs cannot leak
  // from one browser test into the next.
  const testEnv = { ...env, DANAVAM_HOME: path.join(root, `home-${++serverCounter}`) };
  const calls = [];
  const router = {
    calls,
    defaultCandidates: () => [{ provider: 'test', model: 'fake-model' }],
    caps: () => ({ contextWindow: 32768, maxOutput: 2048, tools: true }),
    isConfigured: provider => provider === 'test',
    async chat(request) {
      calls.push(request);
      const step = script.shift();
      if (!step) return modelResult({ role: 'assistant', content: 'All done, Sir.' });
      return modelResult(typeof step === 'function' ? await step(request) : step.message);
    }
  };

  let service;
  const executor = {
    calls: [],
    // The real executor detects this from Playwright; the test makes it
    // deterministic so the sidebar always has an unavailable row to render.
    async detectCapabilities() { return { playwright: false }; },
    async execute(name, params, context) {
      executor.calls.push({ name, params, context });
      // A test can report desktop steps here, the way the desktop adapter does
      // while a task is running.
      if (onExecute) await onExecute(name, params, context);
      const approvalInfo = {
        kind: 'action',
        label: 'Run a command',
        risk: 'high',
        summary: `${name}: ${JSON.stringify(params)}`,
        tool: name
      };
      if (name === 'desktop.task') {
        approvalInfo.desktopProvider = params.provider || 'openrouter:test-vision';
        approvalInfo.desktopDecider = params.decider || 'local';
      }
      const approved = await service.requestApproval(context.sessionId, approvalInfo);
      if (!approved) throw new Error('The user did not approve this action');
      return { ok: true, stdout: 'hello', exitCode: 0 };
    }
  };

  service = new JarvisService({
    env: testEnv,
    router,
    executor,
    workingDir: project,
    approvalTimeoutMs
  });
  // These tests exercise their own flows, not the one-time first-start name
  // question; a saved name keeps the first test message from being consumed by it.
  service.saveProfile({ name: 'Sir', asked: true });

  const startOptions = { env: testEnv, port: 0, service, open: false };
  if (sourceRoot) startOptions.sourceRoot = sourceRoot;
  const { server, port } = await startJarvisServer(startOptions);
  return { server, base: `http://127.0.0.1:${port}`, service, router, executor };
}

async function closeTestServer(server, service) {
  try { service.stopAll(); } catch { /* already stopped */ }
  await new Promise(resolve => {
    server.close(resolve);
    if (typeof server.closeAllConnections === 'function') server.closeAllConnections();
  });
}

before(async () => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'danavam-jarvis-browser-'));
  env = { ...process.env, DANAVAM_HOME: path.join(root, 'home') };
  project = fs.mkdtempSync(path.join(root, 'project-'));
  try {
    const caps = await new SmartExecutor({ quiet: true }).detectCapabilities();
    playwrightAvailable = caps.playwright === true;
  } catch {
    playwrightAvailable = false;
  }
});

after(() => {
  try { fs.rmSync(root, { recursive: true, force: true }); } catch { /* files still open */ }
});

describe('Jarvis Studio real-browser UI', () => {
  it('sends a turn, approves a tool, renders the cards and has no console errors', async t => {
    if (!playwrightAvailable) return t.skip('Playwright browser not installed');

    const { chromium } = require('playwright');
    const script = [
      { message: { role: 'assistant', content: '', tool_calls: [toolCall('call_ui', 'system.exec', { command: 'echo hello' })] } },
      { message: { role: 'assistant', content: 'The command finished, Sir.' } }
    ];
    const { server, base, service, executor } = await startTestServer(script);
    const browser = await chromium.launch();
    const errors = [];

    try {
      const page = await browser.newPage();
      preparePage(page, errors);

      await page.addInitScript(() => {
        window.__copied = [];
        const writeText = async text => { window.__copied.push(String(text)); };
        try {
          Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
        } catch {
          try { navigator.clipboard.writeText = writeText; } catch { /* keep the real clipboard */ }
        }
      });
      await page.goto(`${base}/`, { waitUntil: 'domcontentloaded' });
      await page.waitForSelector('#input', { timeout: 15000 });
      await page.waitForSelector('#sendBtn', { timeout: 15000 });

      // The tool panel says which tools cannot run here, with the reason.
      await page.waitForFunction(
        () => document.querySelectorAll('#toolList .tool-row').length > 0,
        null,
        { timeout: 10000 }
      );
      const toolRows = await page.$$eval('#toolList .tool-row', rows => rows.map(row => ({
        name: row.querySelector('.name')?.textContent || '',
        category: row.querySelector('.cat')?.textContent || '',
        unavailable: row.classList.contains('unavailable'),
        title: row.getAttribute('title') || ''
      })));
      const browserRow = toolRows.find(row => row.name === 'browser.navigate');
      assert.ok(browserRow, 'browser tools are listed');
      assert.strictEqual(browserRow.unavailable, true, 'an unavailable tool is greyed');
      assert.strictEqual(browserRow.category, 'unavailable');
      assert.match(browserRow.title, /Playwright/);
      assert.strictEqual(toolRows.find(row => row.name === 'system.exec').unavailable, false);

      await page.fill('#input', 'Run a tool please');
      await page.click('#sendBtn');

      // The approval card is raised by the real service → SSE → UI path.
      await page.waitForSelector('.approval-card', { timeout: 20000 });
      const approvalCard = page.locator('.approval-card').first();
      assert.ok(await approvalCard.isVisible(), 'Approval card should be visible');
      assert.match(await approvalCard.innerText(), /Run a command/);

      // The card says how long is left, and the clock actually ticks.
      const countdown = approvalCard.locator('.approval-countdown');
      const firstCountdown = (await countdown.textContent()).trim();
      assert.match(firstCountdown, /^Expires in \d+:\d\d$/);
      await page.waitForTimeout(1200);
      assert.notStrictEqual((await countdown.textContent()).trim(), firstCountdown, 'the countdown ticks');

      await approvalCard.locator('.yes').click();
      await page.waitForFunction(() => !document.querySelector('.approval-countdown'), null, { timeout: UI_WAIT });

      // After approval the tool runs and its card turns from running to done.
      await page.waitForSelector('.tool-card.ok', { timeout: 20000 });
      const toolCard = page.locator('.tool-card').first();
      assert.ok(await toolCard.isVisible(), 'Tool card should be visible');
      assert.strictEqual(executor.calls.length, 1);
      assert.strictEqual(executor.calls[0].name, 'system.exec');

      // The completed card shows the duration and can copy its arguments/output.
      assert.match(await toolCard.locator('.state').textContent(), /^done · /);
      await toolCard.locator('details:not(.output) summary').click();
      assert.strictEqual(await toolCard.locator('details:not(.output) .copy-btn').count(), 1);
      const outputDetails = toolCard.locator('details.output');
      await outputDetails.locator('summary').click();
      await outputDetails.locator('.copy-btn').click();
      await page.waitForFunction(
        () => (window.__copied || []).some(text => String(text).includes('hello')),
        null,
        { timeout: UI_WAIT }
      );
      const copied = await page.waitForFunction(
        () => {
          const toastText = document.querySelector('#toast')?.textContent || '';
          const polite = document.querySelector('#backgroundAnnouncer')?.textContent.trim() || '';
          return /Result copied/.test(toastText) && polite === 'Result copied.'
            ? { toast: toastText, polite }
            : false;
        },
        null,
        { timeout: UI_WAIT }
      );
      // The polite region clears itself after its dwell, so catch the text
      // inside the wait instead of reading it once afterwards.
      const copiedText = await copied.jsonValue();
      assert.match(copiedText.toast, /Result copied/);
      assert.strictEqual(
        copiedText.polite,
        'Result copied.',
        'a toast is announced politely'
      );
      assert.ok(
        !(await page.textContent('#statusAnnouncer')).includes('Result copied'),
        'the toast does not use the assertive region'
      );

      // The final answer is streamed and then replaced, not duplicated.
      await page.waitForFunction(
        () => document.querySelector('#statusText')?.textContent === 'Ready',
        null,
        { timeout: 20000 }
      );
      assert.strictEqual(await page.locator('.message.assistant').count(), 1);
      assert.match(await page.locator('.message.assistant .content').first().innerText(), /command finished/);

      // Usage refreshes after the turn and includes the saved session.
      await page.waitForFunction(
        () => document.querySelector('#totalTokens')?.textContent === '36',
        null,
        { timeout: 10000 }
      );
      assert.strictEqual(await page.textContent('#totalTurns'), '1');
      assert.strictEqual(await page.textContent('#totalSessions'), '1');

      // The Usage panel shows a 7-day trend with today's saved tokens.
      await page.waitForFunction(
        () => document.querySelectorAll('#usageTrend .trend-row').length === 7,
        null,
        { timeout: 10000 }
      );
      const trendRows = page.locator('#usageTrend .trend-row');
      assert.strictEqual(await trendRows.count(), 7);
      assert.strictEqual((await trendRows.last().locator('.trend-label').textContent()).trim(), 'Today');
      assert.strictEqual((await trendRows.last().locator('.trend-value').textContent()).trim(), '36');

      // Reloading restores the saved arguments and their Copy button.
      await page.reload({ waitUntil: 'domcontentloaded' });
      await page.waitForSelector('.tool-card.ok', { timeout: 20000 });
      const reloadedCard = page.locator('.tool-card').first();
      await reloadedCard.locator('details:not(.output) summary').click();
      assert.match(await reloadedCard.locator('details:not(.output) pre').textContent(), /echo hello/);
      assert.strictEqual(await reloadedCard.locator('details:not(.output) .copy-btn').count(), 1);

      assert.deepStrictEqual(errors, [], `Console errors: ${errors.join(' | ')}`);
    } finally {
      await browser.close();
      await closeTestServer(server, service);
    }
  });

  it('attaches text as chips, enforces limits and keeps the draft', async t => {
    if (!playwrightAvailable) return t.skip('Playwright browser not installed');

    const { chromium } = require('playwright');
    const { server, base, service } = await startTestServer([]);
    const browser = await chromium.launch();
    const errors = [];

    try {
      const page = await browser.newPage();
      preparePage(page, errors);

      await page.addInitScript(() => {
        window.__copied = [];
        const writeText = async text => { window.__copied.push(String(text)); };
        try {
          Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
        } catch {
          try { navigator.clipboard.writeText = writeText; } catch { /* keep the real clipboard */ }
        }
      });
      await page.goto(`${base}/`, { waitUntil: 'domcontentloaded' });
      await page.waitForSelector('#input', { timeout: 15000 });

      // An attachment becomes a chip beside the composer; the typed text is
      // left alone and the file body never lands in the box.
      await page.setInputFiles('#fileInput', {
        name: 'notes.txt',
        mimeType: 'text/plain',
        buffer: Buffer.from('remember the milk')
      });
      await page.waitForSelector('.attach-chip', { timeout: UI_WAIT });
      assert.strictEqual(await page.locator('.attach-chip').count(), 1);
      assert.match(await page.locator('.attach-chip .chip-name').innerText(), /notes\.txt/);
      assert.strictEqual(await page.inputValue('#input'), '');

      // Removing the chip drops the attachment.
      await page.locator('.attach-chip .chip-remove').click();
      await page.waitForFunction(() => document.querySelectorAll('.attach-chip').length === 0, null, { timeout: UI_WAIT });

      // A file over the attachment limit offers its first part instead of
      // refusing outright; declining the prompt attaches nothing.
      let asked = '';
      page.once('dialog', async dialog => { asked = dialog.message(); await dialog.dismiss(); });
      await page.setInputFiles('#fileInput', {
        name: 'too-big.txt',
        mimeType: 'text/plain',
        buffer: Buffer.from('x'.repeat(24001))
      });
      await page.waitForFunction(() => Boolean(window.__askedOnce) || true, null, { timeout: 2000 }).catch(() => {});
      await delay(400);
      assert.match(asked, /24,000/);
      assert.strictEqual(await page.locator('.attach-chip').count(), 0);

      // Accepting it attaches a chip marked as the first part only.
      page.once('dialog', async dialog => { await dialog.accept(); });
      await page.setInputFiles('#fileInput', {
        name: 'too-big.txt',
        mimeType: 'text/plain',
        buffer: Buffer.from('x'.repeat(24001))
      });
      await page.waitForSelector('.attach-chip', { timeout: UI_WAIT });
      assert.match(await page.locator('.attach-chip .chip-name').innerText(), /first part/);
      await page.locator('.attach-chip .chip-remove').click();
      await page.waitForFunction(() => document.querySelectorAll('.attach-chip').length === 0, null, { timeout: UI_WAIT });

      // A typed message over the server limit is refused before it is sent,
      // and the draft stays in the composer instead of being lost.
      await page.fill('#input', 'y'.repeat(32001));
      await page.click('#sendBtn');
      await page.waitForFunction(() => {
        const el = document.querySelector('#toast');
        return el && !el.hidden && /32,000/.test(el.textContent);
      }, null, { timeout: UI_WAIT });
      assert.strictEqual((await page.inputValue('#input')).length, 32001);
      assert.strictEqual(await page.locator('.message.user').count(), 0);

      assert.deepStrictEqual(errors, [], `Console errors: ${errors.join(' | ')}`);
    } finally {
      await browser.close();
      await closeTestServer(server, service);
    }
  });

  it('says a timed-out approval was a timeout, not a denial', async t => {
    if (!playwrightAvailable) return t.skip('Playwright browser not installed');

    const { chromium } = require('playwright');
    const script = [
      { message: { role: 'assistant', content: '', tool_calls: [toolCall('p_timeout', 'system.exec', { command: 'echo slow' })] } },
      { message: { role: 'assistant', content: 'I could not run it.' } }
    ];
    // A short real timeout: the browser sees the server's approval_result
    // event, not a hand-made one.
    const { server, base, service } = await startTestServer(script, { approvalTimeoutMs: 400 });
    const browser = await chromium.launch();

    try {
      const page = await browser.newPage();
      await page.goto(`${base}/`, { waitUntil: 'domcontentloaded' });
      await page.waitForSelector('#input', { timeout: 15000 });
      await page.fill('#input', 'Run the slow command');
      await page.click('#sendBtn');

      await page.waitForSelector('.approval-card', { timeout: 20000 });
      const card = page.locator('.approval-card').first();
      const done = card.locator('.approval-done');
      await done.waitFor({ state: 'visible', timeout: UI_WAIT });
      assert.match(await done.innerText(), /^Timed out/);
      assert.doesNotMatch(await done.innerText(), /Denied/);
      assert.strictEqual(await card.locator('.approval-actions').count(), 0, 'nothing is left to answer');

      // The refused call ends the turn, so the composer is usable again.
      await page.waitForFunction(
        () => document.querySelector('#statusText')?.textContent === 'Ready',
        null,
        { timeout: UI_WAIT }
      );
    } finally {
      await browser.close();
      await closeTestServer(server, service);
    }
  });

  it('cancels a waiting approval when the message is stopped', async t => {
    if (!playwrightAvailable) return t.skip('Playwright browser not installed');

    const { chromium } = require('playwright');
    const script = [
      { message: { role: 'assistant', content: '', tool_calls: [toolCall('stop_approval', 'system.exec', { command: 'echo never' })] } },
      async request => {
        if (request.signal?.aborted) {
          const error = new Error('cancelled');
          error.errorClass = 'cancelled';
          throw error;
        }
        return { role: 'assistant', content: 'This should not run.' };
      }
    ];
    const { server, base, service } = await startTestServer(script);
    const browser = await chromium.launch();
    const errors = [];

    try {
      const page = await browser.newPage();
      preparePage(page, errors);
      await page.goto(`${base}/`, { waitUntil: 'domcontentloaded' });
      await page.waitForSelector('#input', { timeout: 15000 });
      await page.fill('#input', 'Run the command, then I will stop it');
      await page.click('#sendBtn');

      await page.waitForSelector('.approval-card', { timeout: 20000 });
      const card = page.locator('.approval-card').first();
      await page.click('#stopBtn');

      // Aborting the stream loses the server's approval_result, so the UI must
      // close the card itself instead of leaving live buttons behind.
      const done = card.locator('.approval-done');
      await done.waitFor({ state: 'visible', timeout: UI_WAIT });
      assert.match(await done.innerText(), /^Cancelled/);
      assert.doesNotMatch(await done.innerText(), /Denied/);
      assert.strictEqual(await card.locator('.approval-actions').count(), 0, 'nothing is left to answer');
      assert.strictEqual(await page.locator('#approvalBadge').isVisible(), false, 'no approval is pending');

      // The server records the same decision, so the log badge and the saved
      // audit agree with the card.
      await page.waitForFunction(
        () => document.querySelector('#auditCount')?.textContent === '1',
        null,
        { timeout: UI_WAIT }
      );
      const sessionId = await page.evaluate(() => localStorage.getItem('jarvis.studio.lastSession.v1'));
      const audit = await (await fetch(`${base}/jarvis/audit?limit=50`)).json();
      const cancelled = audit.entries.find(entry => entry.sessionId === sessionId && entry.approvalId);
      assert.ok(cancelled, 'the stop wrote an audit line');
      assert.strictEqual(cancelled.approved, false);
      assert.strictEqual(cancelled.decidedBy, 'cancelled');
      assert.match(String(cancelled.note), /stopped the message/i);

      // A stop is noted once. The live button adds it, and a page that rejoins
      // while the server is still finishing can replay a `stopped` event over
      // a transcript that already holds the note.
      const stopNotes = page.locator('.message.note', { hasText: 'Stopped by you.' });
      assert.strictEqual(await stopNotes.count(), 1, 'the live stop is noted once');

      let replayCalls = 0;
      let secondReplay;
      const secondReplayDone = new Promise(resolve => { secondReplay = resolve; });
      await page.route('**/jarvis/events**', async route => {
        replayCalls += 1;
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify(replayCalls === 1
            ? {
                running: true,
                seq: 1,
                available: true,
                events: [{ seq: 1, event: { type: 'stopped' } }]
              }
            : { running: false, seq: 1, available: true, events: [] })
        });
        if (replayCalls === 2) secondReplay();
      });

      await page.reload({ waitUntil: 'domcontentloaded' });
      await page.waitForFunction(
        () => document.querySelector('#stopBtn')?.hidden === false,
        null,
        { timeout: 20000 }
      );
      await secondReplayDone;
      await page.waitForFunction(
        () => document.querySelector('#stopBtn')?.hidden === true
          && Array.from(document.querySelectorAll('.message.note')).some(node => /Rejoining/.test(node.innerText)),
        null,
        { timeout: 20000 }
      );
      assert.strictEqual(
        await page.locator('.message.note', { hasText: 'Stopped by you.' }).count(),
        1,
        'a replayed stopped event does not add a second note'
      );

      assert.deepStrictEqual(errors, [], `Console errors: ${errors.join(' | ')}`);
    } finally {
      await browser.close();
      await closeTestServer(server, service);
    }
  });

  it('says the answer had already finished when a late stop finds no running turn', async t => {
    if (!playwrightAvailable) return t.skip('Playwright browser not installed');

    const { chromium } = require('playwright');
    let releaseModel;
    const modelGate = new Promise(resolve => { releaseModel = resolve; });
    const script = [
      async () => {
        await modelGate;
        return { role: 'assistant', content: 'Finished before the stop arrived, Sir.' };
      }
    ];
    const { server, base, service } = await startTestServer(script);
    const browser = await chromium.launch();
    const errors = [];
    let releaseStop;
    const stopGate = new Promise(resolve => { releaseStop = resolve; });

    try {
      const page = await browser.newPage();
      preparePage(page, errors);
      await page.goto(`${base}/`, { waitUntil: 'domcontentloaded' });
      await page.waitForSelector('#input', { timeout: 15000 });
      await page.fill('#input', 'Finish the answer, then I will press Stop');
      await page.click('#sendBtn');
      await page.waitForFunction(
        () => document.querySelector('#stopBtn')?.hidden === false,
        null,
        { timeout: UI_WAIT }
      );
      const sessionId = await page.evaluate(() => localStorage.getItem('jarvis.studio.lastSession.v1'));
      assert.strictEqual(service.getSession(sessionId).running, true);

      // Hold the stop request until the turn has actually finished on the
      // server, so `stop()` answers `{ stopped: false }` as in the race.
      let stopArrived;
      const stopSeen = new Promise(resolve => { stopArrived = resolve; });
      await page.route('**/jarvis/stop', async route => {
        stopArrived();
        await stopGate;
        await route.continue();
      });

      await page.click('#stopBtn');
      await stopSeen;
      releaseModel();
      for (let i = 0; i < 200 && service.getSession(sessionId).running; i++) await delay(25);
      assert.strictEqual(service.getSession(sessionId).running, false, 'the turn finished on the server');
      releaseStop();

      await page.waitForFunction(
        () => document.querySelector('#statusText')?.textContent === 'Already finished',
        null,
        { timeout: UI_WAIT }
      );
      await page.waitForFunction(
        () => Array.from(document.querySelectorAll('.message.assistant .content'))
          .some(node => /Finished before the stop arrived/.test(node.innerText)),
        null,
        { timeout: UI_WAIT }
      );
      assert.strictEqual(await page.locator('#statusAnnouncer').textContent(), 'The answer had already finished');
      assert.strictEqual(
        await page.locator('.message.note', { hasText: 'Stopped by you.' }).count(),
        0,
        'no local-only stop note is left behind'
      );

      const saved = await (await fetch(`${base}/jarvis/session?id=${encodeURIComponent(sessionId)}`)).json();
      assert.ok(saved.session.transcript.some(entry => entry.type === 'assistant' && /Finished before the stop arrived/.test(entry.text)));
      assert.ok(!saved.session.transcript.some(entry => entry.type === 'note' && entry.text === 'Stopped by you.'));
      assert.deepStrictEqual(errors, [], `Console errors: ${errors.join(' | ')}`);
    } finally {
      releaseModel();
      releaseStop();
      await browser.close();
      await closeTestServer(server, service);
    }
  });

  it('labels a hung stop request as unconfirmed instead of claiming Stopped', async t => {
    if (!playwrightAvailable) return t.skip('Playwright browser not installed');

    const { chromium } = require('playwright');
    let releaseModel;
    const modelGate = new Promise(resolve => { releaseModel = resolve; });
    const script = [
      async () => {
        await modelGate;
        return { role: 'assistant', content: 'This should have been stopped, Sir.' };
      }
    ];
    const { server, base, service } = await startTestServer(script);
    const browser = await chromium.launch();
    const errors = [];
    let releaseStop;
    const stopGate = new Promise(resolve => { releaseStop = resolve; });

    try {
      const page = await browser.newPage();
      preparePage(page, errors);
      await page.goto(`${base}/`, { waitUntil: 'domcontentloaded' });
      await page.waitForSelector('#input', { timeout: 15000 });
      await page.fill('#input', 'Wait until I press Stop');
      await page.click('#sendBtn');
      await page.waitForFunction(
        () => document.querySelector('#stopBtn')?.hidden === false,
        null,
        { timeout: UI_WAIT }
      );
      const sessionId = await page.evaluate(() => localStorage.getItem('jarvis.studio.lastSession.v1'));

      // Hold the stop POST forever. Meanwhile let the turn finish on the
      // server, so claiming Stopped would contradict the saved transcript.
      let stopArrived;
      const stopSeen = new Promise(resolve => { stopArrived = resolve; });
      await page.route('**/jarvis/stop', async route => {
        stopArrived();
        await stopGate;
        try { await route.continue(); } catch { /* page closed */ }
      });

      const clickedAt = Date.now();
      await page.click('#stopBtn');
      await stopSeen;
      releaseModel();
      for (let i = 0; i < 200 && service.getSession(sessionId).running; i++) await delay(25);
      assert.strictEqual(service.getSession(sessionId).running, false, 'the turn finished on the server');
      await page.waitForFunction(
        () => document.querySelector('#statusText')?.textContent === 'Stop not confirmed'
          && Array.from(document.querySelectorAll('.message.note'))
            .some(node => /Stop not confirmed/.test(node.innerText)),
        null,
        { timeout: UI_WAIT }
      );
      assert.ok(Date.now() - clickedAt >= 4000, 'the fallback waits for the stop timeout');
      assert.strictEqual(await page.locator('#statusAnnouncer').textContent(), 'Stop not confirmed');
      assert.strictEqual(
        await page.locator('.message.note', { hasText: 'Stopped by you.' }).count(),
        0,
        'a timed-out stop does not claim the turn was stopped'
      );
      assert.strictEqual(await page.locator('#stopBtn').isVisible(), false, 'the page is no longer busy');
      const saved = await (await fetch(`${base}/jarvis/session?id=${encodeURIComponent(sessionId)}`)).json();
      assert.ok(saved.session.transcript.some(entry => entry.type === 'assistant' && /This should have been stopped/.test(entry.text)));
      assert.ok(!saved.session.transcript.some(entry => entry.type === 'note' && entry.text === 'Stopped by you.'));
      assert.deepStrictEqual(errors, [], `Console errors: ${errors.join(' | ')}`);
    } finally {
      releaseModel();
      releaseStop();
      await browser.close();
      await closeTestServer(server, service);
    }
  });

  it('labels a failed stop request as unconfirmed instead of claiming Stopped', async t => {
    if (!playwrightAvailable) return t.skip('Playwright browser not installed');

    const { chromium } = require('playwright');
    let releaseModel;
    const modelGate = new Promise(resolve => { releaseModel = resolve; });
    const script = [
      async () => {
        await modelGate;
        return { role: 'assistant', content: 'This should have been stopped, Sir.' };
      }
    ];
    const { server, base, service } = await startTestServer(script);
    const browser = await chromium.launch();
    const errors = [];

    try {
      const page = await browser.newPage();
      preparePage(page, errors);
      await page.goto(`${base}/`, { waitUntil: 'domcontentloaded' });
      await page.waitForSelector('#input', { timeout: 15000 });
      await page.fill('#input', 'Wait until I press Stop');
      await page.click('#sendBtn');
      await page.waitForFunction(
        () => document.querySelector('#stopBtn')?.hidden === false,
        null,
        { timeout: UI_WAIT }
      );
      const sessionId = await page.evaluate(() => localStorage.getItem('jarvis.studio.lastSession.v1'));

      // Make the stop POST fail immediately like an offline server. The page
      // must not claim Stopped when the request never reached the server.
      await page.evaluate(() => {
        const original = window.fetch.bind(window);
        window.fetch = (url, options) => {
          if (String(url).includes('/jarvis/stop')) {
            return Promise.reject(new TypeError('Failed to fetch'));
          }
          return original(url, options);
        };
      });

      await page.click('#stopBtn');
      await page.waitForFunction(
        () => document.querySelector('#statusText')?.textContent === 'Stop not confirmed'
          && Array.from(document.querySelectorAll('.message.note'))
            .some(node => /Stop not confirmed/.test(node.innerText)),
        null,
        { timeout: UI_WAIT }
      );
      assert.strictEqual(await page.locator('#statusAnnouncer').textContent(), 'Stop not confirmed');
      assert.strictEqual(
        await page.locator('.message.note', { hasText: 'Stopped by you.' }).count(),
        0,
        'a failed stop does not claim the turn was stopped'
      );
      assert.strictEqual(await page.locator('#stopBtn').isVisible(), false, 'the page is no longer busy');

      releaseModel();
      for (let i = 0; i < 200 && service.getSession(sessionId).running; i++) await delay(25);
      assert.strictEqual(service.getSession(sessionId).running, false, 'the turn finished on the server');
      const saved = await (await fetch(`${base}/jarvis/session?id=${encodeURIComponent(sessionId)}`)).json();
      assert.ok(saved.session.transcript.some(entry => entry.type === 'assistant' && /This should have been stopped/.test(entry.text)));
      assert.ok(!saved.session.transcript.some(entry => entry.type === 'note' && entry.text === 'Stopped by you.'));
      assert.deepStrictEqual(errors, [], `Console errors: ${errors.join(' | ')}`);
    } finally {
      releaseModel();
      await browser.close();
      await closeTestServer(server, service);
    }
  });

  it('reconciles an unconfirmed stop when the server actually stopped the turn', async t => {
    if (!playwrightAvailable) return t.skip('Playwright browser not installed');

    const { chromium } = require('playwright');
    const script = [
      { message: { role: 'assistant', content: '', tool_calls: [toolCall('reconcile_stop', 'system.exec', { command: 'echo never' })] } },
      async request => {
        if (request.signal?.aborted) {
          const error = new Error('cancelled');
          error.errorClass = 'cancelled';
          throw error;
        }
        return { role: 'assistant', content: 'This should not run.' };
      }
    ];
    const { server, base, service } = await startTestServer(script);
    const browser = await chromium.launch();
    const errors = [];
    let releaseStop;
    const stopGate = new Promise(resolve => { releaseStop = resolve; });

    try {
      const page = await browser.newPage();
      preparePage(page, errors);
      await page.addInitScript(() => {
        window.__announced = [];
        document.addEventListener('DOMContentLoaded', () => {
          const region = document.getElementById('statusAnnouncer');
          if (!region) return;
          new MutationObserver(() => {
            const text = region.textContent.trim();
            if (text) window.__announced.push(text);
          }).observe(region, { childList: true, characterData: true, subtree: true });
        });
      });
      await page.goto(`${base}/`, { waitUntil: 'domcontentloaded' });
      await page.waitForSelector('#input', { timeout: 15000 });
      await page.fill('#input', 'Run the command, then I will stop it');
      await page.click('#sendBtn');
      await page.waitForSelector('.approval-card', { timeout: 20000 });
      const sessionId = await page.evaluate(() => localStorage.getItem('jarvis.studio.lastSession.v1'));

      // Let the server process the stop (so it saves "Stopped by you.") but
      // hold the response past the page's 5 s timeout, forcing an unconfirmed
      // outcome that must then be reconciled from the saved transcript.
      let stopProcessed;
      const stopSeen = new Promise(resolve => { stopProcessed = resolve; });
      await page.route('**/jarvis/stop', async route => {
        try {
          const response = await route.fetch();
          stopProcessed();
          await stopGate;
          await route.fulfill({ response });
        } catch { /* page closed or request aborted */ }
      });

      await page.click('#stopBtn');
      await stopSeen;
      for (let i = 0; i < 200 && service.getSession(sessionId).running; i++) await delay(25);
      assert.strictEqual(service.getSession(sessionId).running, false, 'the server stopped the turn');
      const savedBefore = await (await fetch(`${base}/jarvis/session?id=${encodeURIComponent(sessionId)}`)).json();
      assert.ok(savedBefore.session.transcript.some(entry => entry.type === 'note' && entry.text === 'Stopped by you.'));

      await page.waitForFunction(
        () => document.querySelector('#statusText')?.textContent === 'Stopped'
          && Array.from(document.querySelectorAll('.message.note'))
            .some(node => node.querySelector('.content')?.textContent.trim() === 'Stopped by you.'),
        null,
        { timeout: UI_WAIT }
      );
      assert.strictEqual(await page.locator('.message.note', { hasText: 'Stop not confirmed' }).count(), 0);
      assert.strictEqual(await page.locator('.message.note', { hasText: 'Stopped by you.' }).count(), 1);
      const announced = await page.evaluate(() => window.__announced || []);
      const unconfirmedAt = announced.indexOf('Stop not confirmed');
      const stoppedAt = announced.indexOf('Stopped', unconfirmedAt + 1);
      assert.ok(
        unconfirmedAt >= 0 && stoppedAt > unconfirmedAt,
        `the page first reports unconfirmed and then Stopped (saw ${JSON.stringify(announced)})`
      );
      assert.deepStrictEqual(errors, [], `Console errors: ${errors.join(' | ')}`);
    } finally {
      releaseStop();
      await browser.close();
      await closeTestServer(server, service);
    }
  });

  it('reconciles an unconfirmed stop that the server saves seconds later', async t => {
    if (!playwrightAvailable) return t.skip('Playwright browser not installed');

    const { chromium } = require('playwright');
    const script = [
      { message: { role: 'assistant', content: '', tool_calls: [toolCall('late_reconcile_stop', 'system.exec', { command: 'echo never' })] } },
      async request => {
        if (request.signal?.aborted) {
          const error = new Error('cancelled');
          error.errorClass = 'cancelled';
          throw error;
        }
        return { role: 'assistant', content: 'This should not run.' };
      }
    ];
    const { server, base, service } = await startTestServer(script);
    const browser = await chromium.launch();
    const errors = [];

    try {
      const page = await browser.newPage();
      preparePage(page, errors);
      await page.addInitScript(() => {
        window.__announced = [];
        document.addEventListener('DOMContentLoaded', () => {
          const region = document.getElementById('statusAnnouncer');
          if (!region) return;
          new MutationObserver(() => {
            const text = region.textContent.trim();
            if (text) window.__announced.push(text);
          }).observe(region, { childList: true, characterData: true, subtree: true });
        });
      });
      await page.goto(`${base}/`, { waitUntil: 'domcontentloaded' });
      await page.waitForSelector('#input', { timeout: 15000 });
      await page.fill('#input', 'Run the command, then I will stop it late');
      await page.click('#sendBtn');
      await page.waitForSelector('.approval-card', { timeout: 20000 });
      const sessionId = await page.evaluate(() => localStorage.getItem('jarvis.studio.lastSession.v1'));

      // Fail the stop request at once, so the page reports unconfirmed and runs
      // its first transcript check straight away. Hold the server's stop past
      // the old three-second window; only the later checks can then see the note.
      await page.evaluate(() => {
        const original = window.fetch.bind(window);
        window.fetch = (url, options) => {
          if (String(url).includes('/jarvis/stop')) {
            return Promise.reject(new TypeError('Failed to fetch'));
          }
          return original(url, options);
        };
      });
      const firstCheck = page.waitForResponse(
        response => response.url().includes('/jarvis/session?id=') && response.request().method() === 'GET',
        { timeout: UI_WAIT }
      );
      await page.click('#stopBtn');
      await page.waitForFunction(
        () => document.querySelector('#statusText')?.textContent === 'Stop not confirmed'
          && Array.from(document.querySelectorAll('.message.note'))
            .some(node => node.querySelector('.content')?.textContent.trim() === 'Stop not confirmed — the server did not answer.'),
        null,
        { timeout: UI_WAIT }
      );
      await firstCheck;
      await delay(4000);
      assert.strictEqual(service.getSession(sessionId).running, true, 'the server had not stopped yet');
      service.stop(sessionId);
      for (let i = 0; i < 200 && service.getSession(sessionId).running; i++) await delay(25);
      assert.strictEqual(service.getSession(sessionId).running, false, 'the server stopped the turn');
      const saved = await (await fetch(`${base}/jarvis/session?id=${encodeURIComponent(sessionId)}`)).json();
      assert.ok(
        saved.session.transcript.some(entry => entry.type === 'note' && entry.text === 'Stopped by you.'),
        'the stop note was saved long after the first page check'
      );

      await page.waitForFunction(
        () => document.querySelector('#statusText')?.textContent === 'Stopped'
          && Array.from(document.querySelectorAll('.message.note'))
            .some(node => node.querySelector('.content')?.textContent.trim() === 'Stopped by you.'),
        null,
        { timeout: UI_WAIT }
      );
      assert.strictEqual(await page.locator('.message.note', { hasText: 'Stop not confirmed' }).count(), 0);
      assert.strictEqual(await page.locator('.message.note', { hasText: 'Stopped by you.' }).count(), 1);
      const announced = await page.evaluate(() => window.__announced || []);
      const unconfirmedAt = announced.indexOf('Stop not confirmed');
      const stoppedAt = announced.indexOf('Stopped', unconfirmedAt + 1);
      assert.ok(
        unconfirmedAt >= 0 && stoppedAt > unconfirmedAt,
        `the page first reports unconfirmed and then Stopped (saw ${JSON.stringify(announced)})`
      );
      assert.deepStrictEqual(errors, [], `Console errors: ${errors.join(' | ')}`);
    } finally {
      await browser.close();
      await closeTestServer(server, service);
    }
  });

  it('reconciles an unconfirmed stop when the tab becomes visible again', async t => {
    if (!playwrightAvailable) return t.skip('Playwright browser not installed');

    const { chromium } = require('playwright');
    const script = [
      { message: { role: 'assistant', content: '', tool_calls: [toolCall('visible_reconcile_stop', 'system.exec', { command: 'echo never' })] } },
      async request => {
        if (request.signal?.aborted) {
          const error = new Error('cancelled');
          error.errorClass = 'cancelled';
          throw error;
        }
        return { role: 'assistant', content: 'This should not run.' };
      }
    ];
    const { server, base, service } = await startTestServer(script, { approvalTimeoutMs: 60000 });
    const browser = await chromium.launch();
    const errors = [];
    let sessionChecks = 0;

    try {
      const page = await browser.newPage();
      preparePage(page, errors);
      page.on('response', response => {
        if (response.url().includes('/jarvis/session?id=') && response.request().method() === 'GET') sessionChecks++;
      });
      await page.addInitScript(() => {
        window.__announced = [];
        document.addEventListener('DOMContentLoaded', () => {
          const region = document.getElementById('statusAnnouncer');
          if (!region) return;
          new MutationObserver(() => {
            const text = region.textContent.trim();
            if (text) window.__announced.push(text);
          }).observe(region, { childList: true, characterData: true, subtree: true });
        });
      });
      await page.goto(`${base}/`, { waitUntil: 'domcontentloaded' });
      await page.waitForSelector('#input', { timeout: 15000 });
      await page.fill('#input', 'Run the command, then I will stop it after the checks');
      await page.click('#sendBtn');
      await page.waitForSelector('.approval-card', { timeout: 20000 });
      const sessionId = await page.evaluate(() => localStorage.getItem('jarvis.studio.lastSession.v1'));

      // The stop request fails at once, so the page reports unconfirmed and
      // runs its timed checks. The server does not stop the turn until all of
      // them are over, so only returning to the tab can reconcile the note.
      await page.evaluate(() => {
        const original = window.fetch.bind(window);
        window.fetch = (url, options) => {
          if (String(url).includes('/jarvis/stop')) {
            return Promise.reject(new TypeError('Failed to fetch'));
          }
          return original(url, options);
        };
      });
      await page.click('#stopBtn');
      await page.waitForFunction(
        () => document.querySelector('#statusText')?.textContent === 'Stop not confirmed'
          && Array.from(document.querySelectorAll('.message.note'))
            .some(node => node.querySelector('.content')?.textContent.trim() === 'Stop not confirmed — the server did not answer.'),
        null,
        { timeout: UI_WAIT }
      );
      for (let i = 0; i < 300 && sessionChecks < 4; i++) await delay(100);
      assert.ok(sessionChecks >= 4, `all four timed checks ran (saw ${sessionChecks})`);
      await delay(250);
      assert.strictEqual(service.getSession(sessionId).running, true, 'the server had not stopped yet');
      service.stop(sessionId);
      for (let i = 0; i < 200 && service.getSession(sessionId).running; i++) await delay(25);
      assert.strictEqual(service.getSession(sessionId).running, false, 'the server stopped the turn');
      const saved = await (await fetch(`${base}/jarvis/session?id=${encodeURIComponent(sessionId)}`)).json();
      assert.ok(saved.session.transcript.some(entry => entry.type === 'note' && entry.text === 'Stopped by you.'));
      assert.strictEqual(await page.locator('#statusText').textContent(), 'Stop not confirmed');

      await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
      await page.waitForFunction(
        () => document.querySelector('#statusText')?.textContent === 'Stopped'
          && Array.from(document.querySelectorAll('.message.note'))
            .some(node => node.querySelector('.content')?.textContent.trim() === 'Stopped by you.'),
        null,
        { timeout: UI_WAIT }
      );
      assert.strictEqual(await page.locator('.message.note', { hasText: 'Stop not confirmed' }).count(), 0);
      assert.strictEqual(await page.locator('.message.note', { hasText: 'Stopped by you.' }).count(), 1);
      const announced = await page.evaluate(() => window.__announced || []);
      const unconfirmedAt = announced.indexOf('Stop not confirmed');
      const stoppedAt = announced.indexOf('Stopped', unconfirmedAt + 1);
      assert.ok(
        unconfirmedAt >= 0 && stoppedAt > unconfirmedAt,
        `the page first reports unconfirmed and then Stopped (saw ${JSON.stringify(announced)})`
      );
      assert.deepStrictEqual(errors, [], `Console errors: ${errors.join(' | ')}`);
    } finally {
      await browser.close();
      await closeTestServer(server, service);
    }
  });

  it('reconciles an unconfirmed stop when the next message is sent', async t => {
    if (!playwrightAvailable) return t.skip('Playwright browser not installed');

    const { chromium } = require('playwright');
    const script = [
      { message: { role: 'assistant', content: '', tool_calls: [toolCall('send_reconcile_stop', 'system.exec', { command: 'echo never' })] } },
      { message: { role: 'assistant', content: 'All done, Sir.' } }
    ];
    const { server, base, service } = await startTestServer(script, { approvalTimeoutMs: 60000 });
    const browser = await chromium.launch();
    const errors = [];
    let sessionChecks = 0;

    try {
      const page = await browser.newPage();
      preparePage(page, errors);
      page.on('response', response => {
        if (response.url().includes('/jarvis/session?id=') && response.request().method() === 'GET') sessionChecks++;
      });
      await page.addInitScript(() => {
        window.__announced = [];
        document.addEventListener('DOMContentLoaded', () => {
          const region = document.getElementById('statusAnnouncer');
          if (!region) return;
          new MutationObserver(() => {
            const text = region.textContent.trim();
            if (text) window.__announced.push(text);
          }).observe(region, { childList: true, characterData: true, subtree: true });
        });
      });
      await page.goto(`${base}/`, { waitUntil: 'domcontentloaded' });
      await page.waitForSelector('#input', { timeout: 15000 });
      await page.fill('#input', 'Run the command, then I will stop it before the next send');
      await page.click('#sendBtn');
      await page.waitForSelector('.approval-card', { timeout: 20000 });
      const sessionId = await page.evaluate(() => localStorage.getItem('jarvis.studio.lastSession.v1'));

      // The stop request fails at once, so the page reports unconfirmed and
      // runs its timed checks while the tab stays visible. The server stops
      // the turn only after those checks, so only a later user action can
      // reconcile the note.
      await page.evaluate(() => {
        const original = window.fetch.bind(window);
        window.fetch = (url, options) => {
          if (String(url).includes('/jarvis/stop')) {
            return Promise.reject(new TypeError('Failed to fetch'));
          }
          return original(url, options);
        };
      });
      await page.click('#stopBtn');
      await page.waitForFunction(
        () => document.querySelector('#statusText')?.textContent === 'Stop not confirmed'
          && Array.from(document.querySelectorAll('.message.note'))
            .some(node => node.querySelector('.content')?.textContent.trim() === 'Stop not confirmed — the server did not answer.'),
        null,
        { timeout: UI_WAIT }
      );
      for (let i = 0; i < 300 && sessionChecks < 4; i++) await delay(100);
      assert.ok(sessionChecks >= 4, `all four timed checks ran (saw ${sessionChecks})`);
      await delay(250);
      assert.strictEqual(service.getSession(sessionId).running, true, 'the server had not stopped yet');
      service.stop(sessionId);
      for (let i = 0; i < 200 && service.getSession(sessionId).running; i++) await delay(25);
      assert.strictEqual(service.getSession(sessionId).running, false, 'the server stopped the turn');
      const saved = await (await fetch(`${base}/jarvis/session?id=${encodeURIComponent(sessionId)}`)).json();
      assert.ok(saved.session.transcript.some(entry => entry.type === 'note' && entry.text === 'Stopped by you.'));
      assert.strictEqual(await page.locator('#statusText').textContent(), 'Stop not confirmed');

      // Sending the next message is the user action that checks the waiting
      // note before the new user entry makes the old one impossible to find.
      await page.fill('#input', 'What next?');
      await page.click('#sendBtn');
      await page.waitForFunction(
        () => document.querySelector('#statusText')?.textContent === 'Ready'
          && Array.from(document.querySelectorAll('.message.note'))
            .some(node => node.querySelector('.content')?.textContent.trim() === 'Stopped by you.'),
        null,
        { timeout: UI_WAIT }
      );
      assert.strictEqual(await page.locator('.message.note', { hasText: 'Stop not confirmed' }).count(), 0);
      assert.strictEqual(await page.locator('.message.note', { hasText: 'Stopped by you.' }).count(), 1);
      assert.strictEqual(await page.locator('.message.user', { hasText: 'What next?' }).count(), 1);
      assert.match(await page.locator('.message.assistant').last().innerText(), /All done, Sir\./);
      const announced = await page.evaluate(() => window.__announced || []);
      const unconfirmedAt = announced.indexOf('Stop not confirmed');
      const stoppedAt = announced.indexOf('Stopped', unconfirmedAt + 1);
      assert.ok(
        unconfirmedAt >= 0 && stoppedAt > unconfirmedAt,
        `the page first reports unconfirmed and then Stopped (saw ${JSON.stringify(announced)})`
      );
      assert.deepStrictEqual(errors, [], `Console errors: ${errors.join(' | ')}`);
    } finally {
      await browser.close();
      await closeTestServer(server, service);
    }
  });

  it('confirms an earlier unconfirmed stop after the next turn finishes', async t => {
    if (!playwrightAvailable) return t.skip('Playwright browser not installed');

    const { chromium } = require('playwright');
    const script = [
      { message: { role: 'assistant', content: '', tool_calls: [toolCall('old_reconcile_stop', 'system.exec', { command: 'echo never' })] } },
      { message: { role: 'assistant', content: 'All done, Sir.' } }
    ];
    const { server, base, service } = await startTestServer(script, { approvalTimeoutMs: 60000 });
    const browser = await chromium.launch();
    const errors = [];
    let sessionChecks = 0;

    try {
      const page = await browser.newPage();
      preparePage(page, errors);
      page.on('response', response => {
        if (response.url().includes('/jarvis/session?id=') && response.request().method() === 'GET') sessionChecks++;
      });
      await page.addInitScript(() => {
        window.__announced = [];
        window.__polite = [];
        document.addEventListener('DOMContentLoaded', () => {
          const region = document.getElementById('statusAnnouncer');
          if (region) {
            new MutationObserver(() => {
              const text = region.textContent.trim();
              if (text) window.__announced.push(text);
            }).observe(region, { childList: true, characterData: true, subtree: true });
          }
          const polite = document.getElementById('backgroundAnnouncer');
          if (polite) {
            new MutationObserver(() => {
              const text = polite.textContent.trim();
              if (text) window.__polite.push(text);
            }).observe(polite, { childList: true, characterData: true, subtree: true });
          }
        });
      });
      await page.goto(`${base}/`, { waitUntil: 'domcontentloaded' });
      await page.waitForSelector('#input', { timeout: 15000 });
      await page.fill('#input', 'Stop this turn, then ask again');
      await page.click('#sendBtn');
      await page.waitForSelector('.approval-card', { timeout: 20000 });
      const sessionId = await page.evaluate(() => localStorage.getItem('jarvis.studio.lastSession.v1'));

      // The stop request fails and the server does not stop the turn until
      // after all timed checks, so the page keeps the honest unconfirmed note.
      await page.evaluate(() => {
        const original = window.fetch.bind(window);
        window.fetch = (url, options) => {
          if (String(url).includes('/jarvis/stop')) {
            return Promise.reject(new TypeError('Failed to fetch'));
          }
          return original(url, options);
        };
      });
      await page.click('#stopBtn');
      await page.waitForFunction(
        () => document.querySelector('#statusText')?.textContent === 'Stop not confirmed'
          && Array.from(document.querySelectorAll('.message.note'))
            .some(node => node.querySelector('.content')?.textContent.trim() === 'Stop not confirmed — the server did not answer.'),
        null,
        { timeout: UI_WAIT }
      );
      for (let i = 0; i < 300 && sessionChecks < 4; i++) await delay(100);
      assert.ok(sessionChecks >= 4, `all four timed checks ran (saw ${sessionChecks})`);
      await delay(250);
      service.stop(sessionId);
      for (let i = 0; i < 200 && service.getSession(sessionId).running; i++) await delay(25);
      assert.strictEqual(service.getSession(sessionId).running, false, 'the server stopped the turn');

      // The next message starts a new turn even though the old stop note is
      // still unconfirmed: fail the send-time transcript read once so the page
      // cannot confirm it before the new user entry is saved.
      await page.evaluate(() => {
        const original = window.fetch.bind(window);
        let failSessionOnce = true;
        window.fetch = (url, options = {}) => {
          const target = String(url);
          if (target.includes('/jarvis/stop')) {
            return Promise.reject(new TypeError('Failed to fetch'));
          }
          if (failSessionOnce && target.includes('/jarvis/session?id=')
            && (!options.method || options.method === 'GET')) {
            failSessionOnce = false;
            return Promise.resolve(new Response(
              JSON.stringify({ error: 'temporarily unavailable' }),
              { status: 503, headers: { 'Content-Type': 'application/json' } }
            ));
          }
          return original(url, options);
        };
      });
      await page.fill('#input', 'What next?');
      await page.click('#sendBtn');
      await page.waitForFunction(
        () => document.querySelector('#statusText')?.textContent === 'Ready'
          && Array.from(document.querySelectorAll('.message.assistant'))
            .some(node => node.innerText.includes('All done, Sir.')),
        null,
        { timeout: UI_WAIT }
      );

      // After the new turn ends the waiting note is checked by its place in the
      // transcript, so the old turn's stop is confirmed behind the new turn.
      await page.waitForFunction(
        () => !Array.from(document.querySelectorAll('.message.note'))
          .some(node => node.querySelector('.content')?.textContent.trim() === 'Stop not confirmed — the server did not answer.')
          && Array.from(document.querySelectorAll('.message.note'))
            .some(node => node.querySelector('.content')?.textContent.trim() === 'Stopped by you.'),
        null,
        { timeout: UI_WAIT }
      );
      assert.strictEqual(await page.locator('.message.note', { hasText: 'Stopped by you.' }).count(), 1);
      assert.strictEqual(await page.locator('.message.note', { hasText: 'Stop not confirmed' }).count(), 0);
      assert.strictEqual(await page.locator('.message.user').count(), 2);
      const noteBeforeNewTurn = await page.evaluate(() => {
        const nodes = [...document.querySelectorAll('#messages .message')];
        const note = nodes.findIndex(node => node.classList.contains('note')
          && node.querySelector('.content')?.textContent.trim() === 'Stopped by you.');
        const lastUser = nodes.map(node => node.classList.contains('user')).lastIndexOf(true);
        return note >= 0 && note < lastUser;
      });
      assert.ok(noteBeforeNewTurn, 'the old stop note stays with its turn');
      assert.strictEqual(await page.locator('#statusText').textContent(), 'Ready');
      await page.waitForFunction(
        () => (window.__polite || []).includes('Earlier stop confirmed'),
        null,
        { timeout: UI_WAIT }
      );
      const announced = await page.evaluate(() => window.__announced || []);
      assert.ok(!announced.includes('Stopped'), `an old note does not take over the assertive region (saw ${JSON.stringify(announced)})`);
      const polite = await page.evaluate(() => window.__polite || []);
      assert.ok(polite.includes('Earlier stop confirmed'), `the earlier stop is confirmed politely (saw ${JSON.stringify(polite)})`);
      assert.deepStrictEqual(errors, [], `Console errors: ${errors.join(' | ')}`);
    } finally {
      await browser.close();
      await closeTestServer(server, service);
    }
  });

  it('replaces an unconfirmed stop note when a replayed stop event arrives', async t => {
    if (!playwrightAvailable) return t.skip('Playwright browser not installed');

    const { chromium } = require('playwright');
    const { server, base, service } = await startTestServer([]);
    const browser = await chromium.launch();
    const errors = [];

    try {
      const page = await browser.newPage();
      preparePage(page, errors);
      // The chat response is a stream this test controls. A failed stop then
      // leaves the fake stream readable, so a replayed `stopped` event can
      // arrive after the local "Stop not confirmed" note, exactly the race
      // that used to add a second note.
      await page.addInitScript(() => {
        const original = window.fetch.bind(window);
        window.fetch = async (url, options = {}) => {
          const target = String(url);
          if (target.includes('/jarvis/chat')) {
            const stream = new ReadableStream({
              start(controller) { window.__chatController = controller; }
            });
            return new Response(stream, {
              status: 200,
              headers: { 'Content-Type': 'text/event-stream' }
            });
          }
          if (target.includes('/jarvis/stop')) {
            return Promise.reject(new TypeError('Failed to fetch'));
          }
          return original(url, options);
        };
      });
      await page.goto(`${base}/`, { waitUntil: 'domcontentloaded' });
      await page.waitForSelector('#input', { timeout: 15000 });
      await page.fill('#input', 'Stop this turn before the event replays');
      await page.click('#sendBtn');
      await page.waitForFunction(() => Boolean(window.__chatController), null, { timeout: UI_WAIT });

      await page.click('#stopBtn');
      await page.waitForFunction(
        () => document.querySelector('#statusText')?.textContent === 'Stop not confirmed'
          && Array.from(document.querySelectorAll('.message.note'))
            .some(node => node.querySelector('.content')?.textContent.trim() === 'Stop not confirmed — the server did not answer.'),
        null,
        { timeout: UI_WAIT }
      );

      await page.evaluate(() => {
        window.__chatController.enqueue(new TextEncoder().encode('data: {"type":"stopped"}\n\n'));
      });
      await page.waitForFunction(
        () => Array.from(document.querySelectorAll('.message.note'))
          .some(node => node.querySelector('.content')?.textContent.trim() === 'Stopped by you.'),
        null,
        { timeout: UI_WAIT }
      );
      await delay(150);

      assert.strictEqual(
        await page.locator('.message.note', { hasText: 'Stop not confirmed' }).count(),
        0,
        'the local unconfirmed note is replaced'
      );
      assert.strictEqual(
        await page.locator('.message.note', { hasText: 'Stopped by you.' }).count(),
        1,
        'the replayed event adds no second note'
      );
      assert.strictEqual(await page.locator('#statusText').textContent(), 'Stopped');
      assert.deepStrictEqual(errors, [], `Console errors: ${errors.join(' | ')}`);
    } finally {
      await browser.close();
      await closeTestServer(server, service);
    }
  });

  it('asks once before a conversation uses a folder outside the workspace', async t => {
    if (!playwrightAvailable) return t.skip('Playwright browser not installed');

    const { chromium } = require('playwright');
    const outside = fs.mkdtempSync(path.join(root, 'outside-browser-'));
    const { server, base, service } = await startTestServer([]);
    const browser = await chromium.launch();
    const errors = [];
    const dialogs = [];

    try {
      const page = await browser.newPage();
      preparePage(page, errors);
      page.on('dialog', async dialog => {
        dialogs.push(dialog.message());
        await dialog.accept();
      });

      await page.goto(`${base}/`, { waitUntil: 'domcontentloaded' });
      await page.waitForSelector('#input', { timeout: 15000 });
      await page.waitForFunction(
        () => Boolean(localStorage.getItem('jarvis.studio.lastSession.v1')),
        null,
        { timeout: 15000 }
      );

      // Changing the workspace to a wider folder asks for confirmation.
      await page.click('#settingsBtn');
      await page.waitForSelector('#workingDirInput', { state: 'visible', timeout: UI_WAIT });
      await page.fill('#workingDirInput', outside);
      await page.dispatchEvent('#workingDirInput', 'change');
      assert.strictEqual(dialogs.length, 1);
      assert.ok(dialogs[0].includes(outside), `dialog should name the folder: ${dialogs[0]}`);
      await page.locator('#settingsModal [data-close="settingsModal"]').first().click();

      // A persistent chip in the header shows the wider reach between
      // confirmations, with the folder on hover.
      await page.waitForFunction(
        () => document.querySelector('#wideChip')?.hidden === false,
        null,
        { timeout: UI_WAIT }
      );
      assert.match(await page.textContent('#wideChipText'), /^Wide: /);
      assert.ok((await page.getAttribute('#wideChip', 'title')).includes(outside));

      await page.fill('#input', 'Use the wide folder');
      await page.click('#sendBtn');
      // The answer streams in, so wait for the final text instead of reading
      // the element as soon as it exists (which can be a partial word).
      await page.waitForFunction(
        () => /All done/.test(document.querySelector('.message.assistant .content')?.innerText || ''),
        null,
        { timeout: 20000 }
      );
      assert.match(await page.locator('.message.assistant .content').first().innerText(), /All done/);

      // The conversation really moved, and the automatic widening is audited.
      const sessionId = await page.evaluate(() => localStorage.getItem('jarvis.studio.lastSession.v1'));
      const session = service.getSession(sessionId);
      assert.ok(session);
      assert.strictEqual(session.workingDir, path.resolve(outside));

      const audit = await (await fetch(`${base}/jarvis/audit?limit=50`)).json();
      assert.ok(audit.entries.some(entry => (
        entry.sessionId === session.id && entry.tool === 'workspace' && entry.decidedBy === 'ui'
      )));

      // The widening wrote a workspace audit line, so the sidebar badge must
      // pick it up without waiting for the next approval decision.
      await page.waitForFunction(
        () => document.querySelector('#auditCount')?.textContent === '1',
        null,
        { timeout: UI_WAIT }
      );

      // The warning survives a reload: the wider reach is never silent.
      await page.reload({ waitUntil: 'domcontentloaded' });
      await page.waitForFunction(
        () => document.querySelector('#wideChip')?.hidden === false,
        null,
        { timeout: 15000 }
      );

      assert.deepStrictEqual(errors, [], `Console errors: ${errors.join(' | ')}`);
    } finally {
      await browser.close();
      await closeTestServer(server, service);
    }
  });


  it('shows why a call was allowed and remembers one tool for the conversation', async t => {
    if (!playwrightAvailable) return t.skip('Playwright browser not installed');

    const { chromium } = require('playwright');
    const script = [
      { message: { role: 'assistant', content: '', tool_calls: [toolCall('p1', 'system.exec', { command: 'echo one' })] } },
      { message: { role: 'assistant', content: '', tool_calls: [toolCall('p2', 'system.exec', { command: 'echo two' })] } },
      { message: { role: 'assistant', content: 'Both commands finished, Sir.' } }
    ];
    const { server, base, service, executor } = await startTestServer(script);
    const browser = await chromium.launch();
    const errors = [];

    try {
      const page = await browser.newPage();
      const auditRequests = [];
      page.on('request', request => {
        const url = request.url();
        if (url.includes('/jarvis/audit?')) auditRequests.push(url);
      });
      preparePage(page, errors);
      await page.goto(`${base}/`, { waitUntil: 'domcontentloaded' });
      await page.waitForSelector('#input', { timeout: 15000 });

      // The default workspace raises no warning chip.
      assert.strictEqual(await page.locator('#wideChip').isVisible(), false);

      await page.fill('#input', 'Run both commands');
      await page.click('#sendBtn');

      // The first card offers "Always allow system.exec" for this conversation.
      await page.waitForSelector('.approval-card', { timeout: 20000 });
      const card = page.locator('.approval-card').first();
      const perTool = card.locator('.always-tool');
      assert.strictEqual(await perTool.count(), 1);
      assert.match(await perTool.innerText(), /system\.exec/);
      await perTool.click();

      // The second call runs with no card at all, and the tool cards say why.
      await page.waitForFunction(
        () => document.querySelectorAll('.tool-card.ok').length === 2,
        null,
        { timeout: 20000 }
      );
      assert.strictEqual(await page.locator('.approval-card').count(), 1, 'the second call asked nothing');
      assert.strictEqual(executor.calls.length, 2);

      const badges = page.locator('.tool-card .approval');
      assert.strictEqual((await badges.nth(0).textContent()).trim(), 'tool allowed');
      assert.strictEqual((await badges.nth(1).textContent()).trim(), 'tool allowed');

      // A tool the user allowed on purpose does not spam the chat with a note
      // for every call; the badge and the Approval log are the record.
      assert.strictEqual(
        await page.locator('.message.note', { hasText: 'Auto-approved' }).count(),
        0,
        'a per-tool yes needs no bubble'
      );
      const audit = await (await fetch(`${base}/jarvis/audit?limit=50&autoApproved=true`)).json();
      assert.ok(audit.entries.some(entry => entry.tool === 'system.exec' && entry.decidedBy === 'auto-approve'));

      // The sidebar badge is visible while the log is closed, so a decision
      // must update it without opening the modal: one manual yes and one
      // auto-approval are two decisions.
      await page.waitForFunction(
        () => document.querySelector('#auditCount')?.textContent === '2',
        null,
        { timeout: UI_WAIT }
      );
      // With the panel closed only the badge total is needed, so the refresh
      // must ask for a count-only response, not a whole page.
      const closedAudit = auditRequests.find(url => /[?&]limit=1(&|$)/.test(url));
      assert.ok(closedAudit, 'the closed panel asks for one row');
      assert.match(closedAudit, /[?&]countOnly=1(&|$)/, 'the closed panel asks for a count-only response');

      // The log says "Showing X of Y decisions": X is the page of rows, Y is
      // how many match the filters. The sidebar badge keeps the whole-log count.
      await page.click('#auditBtn');
      await page.waitForSelector('#auditModal', { state: 'visible', timeout: UI_WAIT });
      await page.waitForFunction(
        () => document.querySelectorAll('#auditList .audit-item').length > 0,
        null,
        { timeout: UI_WAIT }
      );
      assert.ok(
        auditRequests.some(url => /[?&]limit=200(&|$)/.test(url)),
        'opening the panel asks for a full page'
      );
      const openAudit = auditRequests.find(url => /[?&]limit=200(&|$)/.test(url));
      assert.ok(!/[?&]countOnly=1(&|$)/.test(openAudit), 'the open panel needs its rows');
      const shownBefore = Number((await page.locator('#auditShown').textContent()).trim());
      const matchedBefore = Number((await page.locator('#auditMatched').textContent()).trim());
      const badgeBefore = Number((await page.locator('#auditCount').textContent()).trim());
      assert.ok(shownBefore > 0);
      assert.strictEqual(shownBefore, matchedBefore, 'without a filter every decision matches');
      assert.match(
        await page.locator('#auditSummary').innerText(),
        /Showing \d+ of \d+ decisions/,
        'the label says what the two numbers mean'
      );

      // Nothing here was denied, so the Denied filter empties the page and the
      // matching total together, while the badge still counts the whole log.
      await page.click('input[name="auditFilter"][value="denied"]');
      await page.waitForFunction(
        () => document.querySelector('#auditShown')?.textContent === '0',
        null,
        { timeout: UI_WAIT }
      );
      assert.strictEqual((await page.locator('#auditMatched').textContent()).trim(), '0');
      assert.strictEqual(Number((await page.locator('#auditCount').textContent()).trim()), badgeBefore);

      // Approved really filters too (the bug sent approved=approved, which
      // the API ignored).
      await page.click('input[name="auditFilter"][value="approved"]');
      await page.waitForFunction(
        () => Number(document.querySelector('#auditShown')?.textContent) > 0,
        null,
        { timeout: UI_WAIT }
      );
      assert.strictEqual(
        Number((await page.locator('#auditShown').textContent()).trim()),
        Number((await page.locator('#auditMatched').textContent()).trim()),
        'every visible decision is approved'
      );
      await page.click('[data-close="auditModal"]');
      await page.waitForSelector('#auditModal', { state: 'hidden', timeout: UI_WAIT });

      // Settings lists the allowed tool and can take it back.
      await page.click('#settingsBtn');
      await page.waitForSelector('#allowedToolsField', { state: 'visible', timeout: UI_WAIT });
      assert.match(await page.locator('#allowedToolsList').innerText(), /system\.exec/);

      await page.waitForFunction(
        () => document.querySelector('#statusText')?.textContent === 'Ready',
        null,
        { timeout: 20000 }
      );

      // A reloaded conversation still explains each call.
      await page.reload({ waitUntil: 'domcontentloaded' });
      await page.waitForFunction(
        () => document.querySelectorAll('.tool-card.ok').length === 2,
        null,
        { timeout: 20000 }
      );
      assert.strictEqual((await page.locator('.tool-card .approval').first().textContent()).trim(), 'tool allowed');

      // The allow list survives the reload and can be cleared.
      await page.click('#settingsBtn');
      await page.waitForSelector('#allowedToolsField', { state: 'visible', timeout: UI_WAIT });
      await page.click('#clearAllowedToolsBtn');
      await page.waitForFunction(
        () => document.querySelector('#allowedToolsField')?.hidden === true,
        null,
        { timeout: UI_WAIT }
      );
      // The clear writes its own audit line, so the badge moves with it.
      await page.waitForFunction(
        () => document.querySelector('#auditCount')?.textContent === '3',
        null,
        { timeout: UI_WAIT }
      );
      const sessionId = await page.evaluate(() => localStorage.getItem('jarvis.studio.lastSession.v1'));
      assert.deepStrictEqual(service.getSession(sessionId).autoApproveTools, []);

      assert.deepStrictEqual(errors, [], `Console errors: ${errors.join(' | ')}`);
    } finally {
      await browser.close();
      await closeTestServer(server, service);
    }
  });

  it('loads older approval decisions a page at a time', async t => {
    if (!playwrightAvailable) return t.skip('Playwright browser not installed');

    const { chromium } = require('playwright');
    const { server, base, service } = await startTestServer([]);
    // One full page is 200 rows, so 250 decisions leave 50 for Load more. The
    // oldest row starts with "=" so the CSV export must neutralize it: that row
    // is below the first page, so only export-all can reach it.
    for (let i = 0; i < 250; i++) {
      jarvisStore.audit(service.env, {
        approvalId: `ap_page_${String(i).padStart(3, '0')}`,
        approved: true,
        decidedBy: 'ui',
        tool: 'system.exec',
        summary: i === 0 ? '=HYPERLINK("https://example.test","open")' : `page entry ${i}`
      });
    }
    const browser = await chromium.launch();

    try {
      const page = await browser.newPage();
      // Keep the exported Blob so the CSV text can be read after the download.
      await page.addInitScript(() => {
        window.__jarvisBlobs = [];
        const create = URL.createObjectURL.bind(URL);
        URL.createObjectURL = blob => {
          window.__jarvisBlobs.push(blob);
          return create(blob);
        };
      });
      await page.goto(`${base}/`, { waitUntil: 'domcontentloaded' });
      await page.waitForFunction(
        () => document.querySelector('#auditCount')?.textContent === '250',
        null,
        { timeout: UI_WAIT }
      );

      await page.click('#auditBtn');
      await page.waitForFunction(
        () => document.querySelectorAll('#auditList .audit-item').length === 200,
        null,
        { timeout: UI_WAIT }
      );
      const more = page.locator('#auditMoreBtn');
      assert.strictEqual(await more.isVisible(), true, 'the rest of the log can be opened');
      assert.match(await more.textContent(), /50 left/);
      assert.strictEqual((await page.locator('#auditShown').textContent()).trim(), '200');

      // Export covers the whole filtered log, not only the loaded page.
      await page.click('#auditExportJson');
      await page.waitForFunction(
        () => document.querySelector('#toast')?.textContent === 'Exported 250 decisions as JSON.',
        null,
        { timeout: UI_WAIT }
      );

      // The CSV neutralizes a cell that starts with "=" so a spreadsheet
      // displays it as text instead of running it.
      await page.click('#auditExportCsv');
      await page.waitForFunction(
        () => document.querySelector('#toast')?.textContent === 'Exported 250 decisions as CSV.',
        null,
        { timeout: UI_WAIT }
      );
      const csv = await page.evaluate(async () => {
        const blobs = window.__jarvisBlobs || [];
        return blobs.length ? blobs[blobs.length - 1].text() : '';
      });
      assert.ok(csv.includes("'=HYPERLINK("), 'the formula is prefixed with an apostrophe');
      assert.ok(!csv.includes('"=HYPERLINK('), 'the formula never reaches the CSV cell unchanged');

      await more.click();
      await page.waitForFunction(
        () => document.querySelectorAll('#auditList .audit-item').length === 250,
        null,
        { timeout: UI_WAIT }
      );
      assert.strictEqual((await page.locator('#auditShown').textContent()).trim(), '250');
      assert.strictEqual(await more.isVisible(), false, 'nothing is left to load');
      assert.strictEqual((await page.locator('#auditCount').textContent()).trim(), '250');
    } finally {
      await browser.close();
      await closeTestServer(server, service);
    }
  });

  it('labels timeouts, cancellations, clears and widenings honestly in the log and export', async t => {
    if (!playwrightAvailable) return t.skip('Playwright browser not installed');

    const { chromium } = require('playwright');
    const { server, base, service } = await startTestServer([]);
    // Oldest first; the panel shows newest first. A timeout and a cancellation
    // are refusals but not denials, while a clear and a widening are settings
    // changes; none of them is an approved action. The panel and the export
    // use the same words.
    const decisions = [
      { label: 'Approved call', approved: true, decidedBy: 'ui' },
      { label: 'Denied call', approved: false, decidedBy: 'ui' },
      { label: 'Timed out call', approved: false, decidedBy: 'timeout' },
      { label: 'Cancelled call', approved: false, decidedBy: 'cancelled' },
      { label: 'Cleared call', approved: false, decidedBy: 'ui', outcome: 'cleared' },
      { label: 'Changed call', approved: true, decidedBy: 'ui', outcome: 'changed' }
    ];
    for (const decision of decisions) {
      jarvisStore.audit(service.env, {
        approvalId: `ap_${decision.label}`,
        tool: 'system.exec',
        summary: decision.label,
        ...decision
      });
    }
    const browser = await chromium.launch();
    const errors = [];

    try {
      // The export name uses local time. At the fixed instant below, UTC+14 is
      // already the next day, so a UTC stamp cannot pass these assertions.
      const context = await browser.newContext({ timezoneId: 'Pacific/Kiritimati' });
      const page = await context.newPage();
      await page.clock.install({ time: new Date('2026-12-14T23:30:00Z') });
      await page.clock.setFixedTime(new Date('2026-12-14T23:30:00Z'));
      preparePage(page, errors);
      // Keep the exported Blob and download name so the CSV text and file name
      // can be read after the download.
      await page.addInitScript(() => {
        window.__jarvisBlobs = [];
        window.__jarvisDownloads = [];
        window.__auditProgress = [];
        window.__announcements = [];
        document.addEventListener('DOMContentLoaded', () => {
          // Export announcements belong to the polite background region; keep
          // every message so the test can check the sequence.
          const background = document.getElementById('backgroundAnnouncer');
          if (background) {
            new MutationObserver(() => {
              if (background.textContent) window.__announcements.push(background.textContent);
            }).observe(background, { childList: true, characterData: true, subtree: true });
          }
          const progress = document.getElementById('auditExportProgress');
          if (!progress) return;
          new MutationObserver(() => {
            if (!progress.hidden) window.__auditProgress.push(progress.textContent);
          }).observe(progress, {
            childList: true,
            characterData: true,
            subtree: true,
            attributes: true,
            attributeFilter: ['hidden']
          });
        });
        const create = URL.createObjectURL.bind(URL);
        URL.createObjectURL = blob => {
          window.__jarvisBlobs.push(blob);
          return create(blob);
        };
        const click = HTMLAnchorElement.prototype.click;
        HTMLAnchorElement.prototype.click = function() {
          if (this.download) window.__jarvisDownloads.push(this.download);
          return click.call(this);
        };
      });
      await page.goto(`${base}/`, { waitUntil: 'domcontentloaded' });
      await page.waitForFunction(
        () => document.querySelector('#auditCount')?.textContent === '6',
        null,
        { timeout: UI_WAIT }
      );
      await page.click('#auditBtn');
      await page.waitForFunction(
        () => document.querySelectorAll('#auditList .audit-item').length === 6,
        null,
        { timeout: UI_WAIT }
      );

      const rows = await page.$$eval('#auditList .audit-item', items => items.map(item => ({
        state: item.querySelector('.audit-state')?.textContent.trim(),
        className: item.className,
        summary: item.querySelector('.audit-summary')?.textContent.trim()
      })));
      assert.deepStrictEqual(
        rows.map(row => row.state),
        ['changed', 'cleared', 'cancelled', 'timed out', 'denied', 'approved']
      );
      assert.ok(rows[0].className.includes('changed'));
      assert.ok(rows[1].className.includes('cleared'));
      assert.ok(rows[2].className.includes('cancelled'));
      assert.ok(rows[3].className.includes('timeout'));
      assert.ok(rows[4].className.includes('denied'));
      assert.ok(rows[5].className.includes('approved'));

      // The Denied radio asks for real denials only. The timeout and the
      // cancellation are refusals, but no person denied them.
      await page.click('input[name="auditFilter"][value="denied"]');
      await page.waitForFunction(
        () => document.querySelectorAll('#auditList .audit-item').length === 1,
        null,
        { timeout: UI_WAIT }
      );
      const deniedRows = await page.$$eval('#auditList .audit-item', items => items.map(item => ({
        state: item.querySelector('.audit-state')?.textContent.trim(),
        summary: item.querySelector('.audit-summary')?.textContent.trim()
      })));
      assert.deepStrictEqual(deniedRows, [{ state: 'denied', summary: 'Denied call' }]);
      assert.strictEqual((await page.locator('#auditMatched').textContent()).trim(), '1');

      // The changed row has approved=true, but it is a settings change, so the
      // Approved radio must not list it as an approved action.
      await page.click('input[name="auditFilter"][value="approved"]');
      // Both filters leave one row, so wait for the row itself, not just the
      // length, before reading it.
      await page.waitForFunction(
        () => {
          const items = document.querySelectorAll('#auditList .audit-item');
          return items.length === 1
            && items[0].querySelector('.audit-state')?.textContent.trim() === 'approved';
        },
        null,
        { timeout: UI_WAIT }
      );
      const approvedRows = await page.$$eval('#auditList .audit-item', items => items.map(item => ({
        state: item.querySelector('.audit-state')?.textContent.trim(),
        summary: item.querySelector('.audit-summary')?.textContent.trim()
      })));
      assert.deepStrictEqual(approvedRows, [{ state: 'approved', summary: 'Approved call' }]);
      assert.strictEqual((await page.locator('#auditMatched').textContent()).trim(), '1');

      // The Settings radio collects the clear and the widening, newest first.
      await page.click('input[name="auditFilter"][value="settings"]');
      await page.waitForFunction(
        () => document.querySelectorAll('#auditList .audit-item').length === 2,
        null,
        { timeout: UI_WAIT }
      );
      const settingsRows = await page.$$eval('#auditList .audit-item', items => items.map(item => ({
        state: item.querySelector('.audit-state')?.textContent.trim(),
        summary: item.querySelector('.audit-summary')?.textContent.trim()
      })));
      assert.deepStrictEqual(settingsRows, [
        { state: 'changed', summary: 'Changed call' },
        { state: 'cleared', summary: 'Cleared call' }
      ]);
      assert.strictEqual((await page.locator('#auditMatched').textContent()).trim(), '2');

      // A filtered export names the filter, so two files are easy to tell apart.
      // Hold the audit response so the in-progress label is observable.
      let releaseExport;
      let exportHandled;
      const exportGate = new Promise(resolve => { releaseExport = resolve; });
      const handledExport = new Promise(resolve => { exportHandled = resolve; });
      const auditRoute = '**/jarvis/audit**';
      await page.route(auditRoute, async route => {
        await exportGate;
        try {
          await route.continue();
        } finally {
          exportHandled();
        }
      });
      // A chat announcement already sits in the assertive region. The export
      // must leave it alone and speak through the polite background region.
      await page.evaluate(() => {
        document.getElementById('statusAnnouncer').textContent = 'chat status';
      });
      await page.click('#auditExportCsv');
      await page.waitForFunction(
        () => {
          const csv = document.querySelector('#auditExportCsv');
          const json = document.querySelector('#auditExportJson');
          return csv?.textContent === 'Exporting…' && csv.disabled
            && json?.textContent === 'Exporting…' && json.disabled
            && csv.getAttribute('aria-busy') === 'true'
            && json.getAttribute('aria-busy') === 'true'
            && document.querySelector('#backgroundAnnouncer')?.textContent === 'Exporting approval log';
        },
        null,
        { timeout: UI_WAIT }
      );
      assert.strictEqual(
        (await page.locator('#backgroundAnnouncer').textContent()).trim(),
        'Exporting approval log'
      );
      assert.strictEqual(
        (await page.locator('#statusAnnouncer').textContent()).trim(),
        'chat status',
        'the export must not replace a chat announcement'
      );
      releaseExport();
      await handledExport;
      await page.unroute(auditRoute);
      await page.waitForFunction(
        () => document.querySelector('#auditExportCsv')?.textContent === 'Export CSV',
        null,
        { timeout: UI_WAIT }
      );
      assert.strictEqual(await page.locator('#auditExportJson').textContent(), 'Export JSON');
      assert.strictEqual(await page.locator('#auditExportCsv').isEnabled(), true);
      assert.strictEqual(await page.locator('#auditExportJson').getAttribute('aria-busy'), null);
      assert.strictEqual(await page.locator('#auditExportCsv').getAttribute('aria-busy'), null);
      // The polite region speaks one message at a time, so the result arrives
      // after the start and progress lines instead of replacing them at once.
      await page.waitForFunction(
        () => document.querySelector('#backgroundAnnouncer')?.textContent === 'Exported 2 decisions as CSV.',
        null,
        { timeout: UI_WAIT }
      );
      assert.strictEqual(
        (await page.locator('#statusAnnouncer').textContent()).trim(),
        'chat status',
        'the export result must not replace a chat announcement'
      );
      assert.strictEqual(
        await page.locator('#toast').textContent(),
        'Exported 2 decisions as CSV.'
      );
      const filteredName = await page.evaluate(() => (window.__jarvisDownloads || []).slice(-1)[0] || '');
      assert.strictEqual(filteredName, 'jarvis-audit-settings-2026-12-15T13-30-00.csv');
      const progressTexts = await page.evaluate(() => window.__auditProgress || []);
      assert.ok(
        progressTexts.includes('Exporting 2 of 2 decisions…'),
        `the filtered export shows its progress (saw ${JSON.stringify(progressTexts)})`
      );
      const announcements = await page.evaluate(() => window.__announcements || []);
      assert.ok(
        announcements.includes('Exporting approval log')
          && announcements.includes('Exporting 2 of 2 decisions…')
          && announcements.includes('Exported 2 decisions as CSV.'),
        `the background region announces start, progress and result (saw ${JSON.stringify(announcements)})`
      );

      await page.click('input[name="auditFilter"][value="all"]');
      await page.waitForFunction(
        () => document.querySelectorAll('#auditList .audit-item').length === 6,
        null,
        { timeout: UI_WAIT }
      );

      // The export uses the same outcome, so a timeout is not written as a
      // denial into a file someone may keep and read later.
      await page.evaluate(() => { window.__announcements = []; });
      await page.click('#auditExportCsv');
      await page.waitForFunction(
        () => document.querySelector('#toast')?.textContent === 'Exported 6 decisions as CSV.',
        null,
        { timeout: UI_WAIT }
      );
      // Wait for the spoken result too; the toast is immediate but the polite
      // region may still be reading the previous lines.
      await page.waitForFunction(
        () => (window.__announcements || []).includes('Exported 6 decisions as CSV.'),
        null,
        { timeout: UI_WAIT }
      );
      const csv = await page.evaluate(async () => {
        const blobs = window.__jarvisBlobs || [];
        return blobs.length ? blobs[blobs.length - 1].text() : '';
      });
      assert.match(csv, /^at,outcome,decidedBy,/);
      assert.ok(csv.includes('"cleared","ui"'), 'a settings change keeps its own outcome');
      assert.ok(csv.includes('"changed","ui"'), 'a widening keeps its own outcome');
      assert.ok(csv.includes('"timed out","timeout"'), 'the timeout row keeps its own outcome');
      assert.ok(csv.includes('"cancelled","cancelled"'), 'the cancelled row keeps its own outcome');
      assert.ok(csv.includes('"denied","ui"'), 'a real denial stays denied');
      assert.ok(csv.includes('"approved","ui"'), 'an approval stays approved');

      // An unfiltered export keeps the short name, without a filter word, and
      // still uses local time rather than the UTC date.
      const fullName = await page.evaluate(() => (window.__jarvisDownloads || []).slice(-1)[0] || '');
      assert.strictEqual(fullName, 'jarvis-audit-2026-12-15T13-30-00.csv');
      const allProgressTexts = await page.evaluate(() => window.__auditProgress || []);
      assert.ok(
        allProgressTexts.includes('Exporting 6 of 6 decisions…'),
        `the full export shows its progress (saw ${JSON.stringify(allProgressTexts)})`
      );
      const allAnnouncements = await page.evaluate(() => window.__announcements || []);
      assert.ok(
        allAnnouncements.includes('Exporting 6 of 6 decisions…')
          && allAnnouncements.includes('Exported 6 decisions as CSV.'),
        `the background region announces progress and result (saw ${JSON.stringify(allAnnouncements)})`
      );
      assert.strictEqual(
        (await page.locator('#statusAnnouncer').textContent()).trim(),
        'chat status',
        'later exports also leave chat announcements alone'
      );

      assert.deepStrictEqual(errors, [], `Console errors: ${errors.join(' | ')}`);
    } finally {
      await browser.close();
      await closeTestServer(server, service);
    }
  });

  it('shows a 30-day usage range, a context meter and compacts on request', async t => {
    if (!playwrightAvailable) return t.skip('Playwright browser not installed');

    const { chromium } = require('playwright');
    const { server, base, service } = await startTestServer([
      { message: { role: 'assistant', content: 'Noted, Sir.' } }
    ]);
    const browser = await chromium.launch();
    const errors = [];

    try {
      const page = await browser.newPage();
      preparePage(page, errors);
      await page.goto(`${base}/`, { waitUntil: 'domcontentloaded' });
      await page.waitForSelector('#input', { timeout: 15000 });

      // Seven rows by default, thirty after the toggle, and the heading follows.
      await page.waitForFunction(
        () => document.querySelectorAll('#usageTrend .trend-row').length === 7,
        null,
        { timeout: 10000 }
      );
      await page.click('#usageRange30');
      await page.waitForFunction(
        () => document.querySelectorAll('#usageTrend .trend-row').length === 30,
        null,
        { timeout: 10000 }
      );
      assert.strictEqual(await page.textContent('#usageTrendTitle'), 'Last 30 days');
      assert.ok(await page.locator('#usageTrend.dense').count() === 1, 'a month uses the tight layout');
      assert.strictEqual((await page.locator('#usageTrend .trend-row').last().locator('.trend-label').textContent()).trim(), 'Today');

      await page.click('#usageRange7');
      await page.waitForFunction(
        () => document.querySelectorAll('#usageTrend .trend-row').length === 7,
        null,
        { timeout: 10000 }
      );

      // The context meter appears during a turn and can compact the history.
      await page.fill('#input', 'Remember this one thing');
      await page.click('#sendBtn');
      await page.waitForFunction(
        () => {
          const meter = document.querySelector('#contextMeter');
          return meter && !meter.hidden && /%/.test(meter.textContent);
        },
        null,
        { timeout: 20000 }
      );
      await page.waitForFunction(
        () => document.querySelector('#statusText')?.textContent === 'Ready',
        null,
        { timeout: 20000 }
      );

      const sessionId = await page.evaluate(() => localStorage.getItem('jarvis.studio.lastSession.v1'));
      const session = service.getSession(sessionId);
      for (let i = 0; i < 40; i++) {
        session.messages.push({ role: 'user', content: `step ${i} ${'x'.repeat(4000)}` });
        session.messages.push({ role: 'assistant', content: `answer ${i} ${'y'.repeat(4000)}` });
      }

      const notesBefore = await page.locator('.message.note').count();
      await page.click('#contextMeter');
      // Read the note and the polite announcement inside one wait. The region
      // clears itself after its 1.4 s dwell, so a later single read can race it
      // under load even though both happened.
      const compacted = await page.waitForFunction(
        count => {
          const notes = document.querySelectorAll('.message.note');
          if (notes.length <= count) return false;
          const note = notes[notes.length - 1].innerText.trim();
          const polite = document.querySelector('#backgroundAnnouncer')?.textContent.trim() || '';
          return /compacted/i.test(note) && polite === 'Context compacted' ? { note, polite } : false;
        },
        notesBefore,
        { timeout: UI_WAIT }
      );
      const seen = await compacted.jsonValue();
      assert.match(seen.note, /compacted/i);
      assert.strictEqual(seen.polite, 'Context compacted', 'the manual compact result is announced politely');
      assert.ok(session.messages.length < 81, 'the model history really shrank');

      assert.deepStrictEqual(errors, [], `Console errors: ${errors.join(' | ')}`);
    } finally {
      await browser.close();
      await closeTestServer(server, service);
    }
  });

  it('announces fallback and compaction politely, not assertively', async t => {
    if (!playwrightAvailable) return t.skip('Playwright browser not installed');

    const { chromium } = require('playwright');
    const script = [
      async request => {
        request.onEvent({
          type: 'llm_fallback',
          from: 'test:fake-model',
          to: 'test:backup-model',
          reason: 'rate limited'
        });
        return { role: 'assistant', content: 'Switched to the backup model, Sir.' };
      }
    ];
    const { server, base, service } = await startTestServer(script);
    const browser = await chromium.launch();
    const errors = [];

    try {
      const page = await browser.newPage();
      preparePage(page, errors);
      // Record what each live region says, so the test can prove which one
      // received the informational event.
      await page.addInitScript(() => {
        window.__backgroundAnnounced = [];
        window.__assertiveAnnounced = [];
        document.addEventListener('DOMContentLoaded', () => {
          const watch = (id, list) => {
            const region = document.getElementById(id);
            if (!region) return;
            new MutationObserver(() => {
              if (region.textContent) list.push(region.textContent);
            }).observe(region, { childList: true, characterData: true, subtree: true });
          };
          watch('backgroundAnnouncer', window.__backgroundAnnounced);
          watch('statusAnnouncer', window.__assertiveAnnounced);
        });
      });
      await page.goto(`${base}/`, { waitUntil: 'domcontentloaded' });
      await page.waitForSelector('#input', { timeout: 15000 });

      await page.fill('#input', 'Use a fallback model if you need one');
      await page.click('#sendBtn');
      await page.waitForFunction(
        () => (window.__backgroundAnnounced || []).includes('Switching to fallback model'),
        null,
        { timeout: UI_WAIT }
      );
      assert.ok(
        !(await page.evaluate(() => window.__assertiveAnnounced || []))
          .includes('Switching to fallback model'),
        'the fallback note is not assertive'
      );
      assert.match(await page.locator('.message.note').last().innerText(), /fallback/i);
      await page.waitForFunction(
        () => document.querySelector('#statusText')?.textContent === 'Ready',
        null,
        { timeout: UI_WAIT }
      );

      // A long history forces fitContext to compact during the next turn.
      const sessionId = await page.evaluate(() => localStorage.getItem('jarvis.studio.lastSession.v1'));
      const session = service.getSession(sessionId);
      for (let i = 0; i < 40; i++) {
        session.messages.push({ role: 'user', content: `step ${i} ${'x'.repeat(4000)}` });
        session.messages.push({ role: 'assistant', content: `answer ${i} ${'y'.repeat(4000)}` });
      }
      await page.fill('#input', 'Now answer one short question');
      await page.click('#sendBtn');
      await page.waitForFunction(
        () => (window.__backgroundAnnounced || []).includes('Context compacted'),
        null,
        { timeout: UI_WAIT }
      );
      assert.ok(
        !(await page.evaluate(() => window.__assertiveAnnounced || []))
          .includes('Context compacted'),
        'the compaction note is not assertive'
      );

      assert.deepStrictEqual(errors, [], `Console errors: ${errors.join(' | ')}`);
    } finally {
      await browser.close();
      await closeTestServer(server, service);
    }
  });

  it('speaks polite announcements one at a time', async t => {
    if (!playwrightAvailable) return t.skip('Playwright browser not installed');

    const { chromium } = require('playwright');
    const { server, base, service } = await startTestServer([
      { message: { role: 'assistant', content: 'Ready, Sir.' } }
    ]);
    const browser = await chromium.launch();
    const errors = [];

    try {
      const page = await browser.newPage();
      preparePage(page, errors);
      // Timestamp every change to the polite region so the test can see that a
      // second message waited instead of replacing the first immediately.
      await page.addInitScript(() => {
        window.__polite = [];
        document.addEventListener('DOMContentLoaded', () => {
          const region = document.getElementById('backgroundAnnouncer');
          if (!region) return;
          new MutationObserver(() => {
            const text = region.textContent.trim();
            if (text) window.__polite.push({ text, at: Date.now() });
          }).observe(region, { childList: true, characterData: true, subtree: true });
        });
      });
      await page.goto(`${base}/`, { waitUntil: 'domcontentloaded' });
      await page.waitForSelector('#input', { timeout: 15000 });

      // Two different confirmations back to back: turning auto-approve on is a
      // synchronous toast, and the refresh toast follows the local audit
      // request a few milliseconds later. Both use the polite region.
      await page.evaluate(() => {
        const auto = document.getElementById('autoApproveInput');
        auto.checked = true;
        auto.dispatchEvent(new Event('change'));
        document.getElementById('auditRefresh').click();
      });
      const autoToast = 'Auto-approve is ON for normal actions. Deletes still ask twice.';
      const refreshToast = 'Approval log refreshed.';
      await page.waitForFunction(
        text => (window.__polite || []).some(item => item.text === text),
        refreshToast,
        { timeout: UI_WAIT }
      );

      const spoken = await page.evaluate(() => window.__polite || []);
      const first = spoken.findIndex(item => item.text === autoToast);
      const second = spoken.findIndex(item => item.text === refreshToast);
      assert.ok(
        first >= 0 && second > first,
        `both messages are spoken in order (saw ${JSON.stringify(spoken)})`
      );
      assert.ok(
        spoken[second].at - spoken[first].at >= 1000,
        `the second message waits for the first (saw ${JSON.stringify(spoken)})`
      );

      assert.deepStrictEqual(errors, [], `Console errors: ${errors.join(' | ')}`);
    } finally {
      await browser.close();
      await closeTestServer(server, service);
    }
  });

  it('waits longer for a long polite announcement', async t => {
    if (!playwrightAvailable) return t.skip('Playwright browser not installed');

    const { chromium } = require('playwright');
    const { server, base, service } = await startTestServer([
      { message: { role: 'assistant', content: 'Ready, Sir.' } }
    ]);
    const browser = await chromium.launch();
    const errors = [];

    try {
      const page = await browser.newPage();
      preparePage(page, errors);
      await page.addInitScript(() => {
        window.__polite = [];
        document.addEventListener('DOMContentLoaded', () => {
          const region = document.getElementById('backgroundAnnouncer');
          if (!region) return;
          new MutationObserver(() => {
            const text = region.textContent.trim();
            if (text) window.__polite.push({ text, at: Date.now() });
          }).observe(region, { childList: true, characterData: true, subtree: true });
        });
      });
      await page.goto(`${base}/`, { waitUntil: 'domcontentloaded' });
      await page.waitForSelector('#input', { timeout: 15000 });

      // The auto-approve toast is a ten-word sentence (about 3 s of dwell at
      // 300 ms per word); the short refresh toast must wait for it.
      await page.evaluate(() => {
        const auto = document.getElementById('autoApproveInput');
        auto.checked = true;
        auto.dispatchEvent(new Event('change'));
        document.getElementById('auditRefresh').click();
      });
      const longToast = 'Auto-approve is ON for normal actions. Deletes still ask twice.';
      const shortToast = 'Approval log refreshed.';
      await page.waitForFunction(
        text => (window.__polite || []).some(item => item.text === text),
        shortToast,
        { timeout: UI_WAIT }
      );

      const spoken = await page.evaluate(() => window.__polite || []);
      const first = spoken.findIndex(item => item.text === longToast);
      const second = spoken.findIndex(item => item.text === shortToast);
      assert.ok(
        first >= 0 && second > first,
        `both messages are spoken in order (saw ${JSON.stringify(spoken)})`
      );
      assert.ok(
        spoken[second].at - spoken[first].at >= 2500,
        `the long message is given more time than the 1.4 s floor (saw ${JSON.stringify(spoken)})`
      );
      assert.deepStrictEqual(errors, [], `Console errors: ${errors.join(' | ')}`);
    } finally {
      await browser.close();
      await closeTestServer(server, service);
    }
  });

  it('deduplicates a repeated waiting polite announcement', async t => {
    if (!playwrightAvailable) return t.skip('Playwright browser not installed');

    const { chromium } = require('playwright');
    const { server, base, service } = await startTestServer([
      { message: { role: 'assistant', content: 'Ready, Sir.' } }
    ]);
    const browser = await chromium.launch();
    const errors = [];

    try {
      const page = await browser.newPage();
      preparePage(page, errors);
      await page.addInitScript(() => {
        window.__polite = [];
        document.addEventListener('DOMContentLoaded', () => {
          const region = document.getElementById('backgroundAnnouncer');
          if (!region) return;
          new MutationObserver(() => {
            const text = region.textContent.trim();
            if (text) window.__polite.push({ text, at: Date.now() });
          }).observe(region, { childList: true, characterData: true, subtree: true });
        });
      });
      await page.goto(`${base}/`, { waitUntil: 'domcontentloaded' });
      await page.waitForSelector('#input', { timeout: 15000 });

      // X is spoken immediately. While it is on screen, queue A, then B, then
      // A again in one tick. A is already waiting, so it must not be repeated
      // after B.
      await page.evaluate(() => {
        const model = document.getElementById('modelSelect');
        const option = document.createElement('option');
        option.value = 'mock-model';
        option.textContent = 'Mock model';
        model.appendChild(option);
        model.value = 'mock-model';
        model.dispatchEvent(new Event('change'));
        const dir = document.getElementById('workingDirInput');
        dir.dispatchEvent(new Event('change'));
        model.value = 'auto';
        model.dispatchEvent(new Event('change'));
        dir.dispatchEvent(new Event('change'));
      });
      const firstToast = 'Model selected.';
      const repeatToast = 'Workspace updated for the next message.';
      const secondToast = 'Using the free-model waterfall.';
      await page.waitForFunction(
        text => (window.__polite || []).some(item => item.text === text),
        secondToast,
        { timeout: UI_WAIT }
      );
      // Wait past secondToast's dwell so a queued duplicate would be spoken.
      await delay(1700);

      const spoken = await page.evaluate(() => window.__polite || []);
      const texts = spoken.map(item => item.text);
      assert.deepStrictEqual(
        texts,
        [firstToast, repeatToast, secondToast],
        `each waiting announcement is spoken once in order (saw ${JSON.stringify(spoken)})`
      );
      assert.deepStrictEqual(errors, [], `Console errors: ${errors.join(' | ')}`);
    } finally {
      await browser.close();
      await closeTestServer(server, service);
    }
  });

  it('speaks the same polite announcement again after it finishes', async t => {
    if (!playwrightAvailable) return t.skip('Playwright browser not installed');

    const { chromium } = require('playwright');
    const { server, base, service } = await startTestServer([
      { message: { role: 'assistant', content: 'Ready, Sir.' } }
    ]);
    const browser = await chromium.launch();
    const errors = [];

    try {
      const page = await browser.newPage();
      preparePage(page, errors);
      await page.addInitScript(() => {
        window.__polite = [];
        document.addEventListener('DOMContentLoaded', () => {
          const region = document.getElementById('backgroundAnnouncer');
          if (!region) return;
          new MutationObserver(() => {
            const text = region.textContent.trim();
            if (text) window.__polite.push({ text, at: Date.now() });
          }).observe(region, { childList: true, characterData: true, subtree: true });
        });
      });
      await page.goto(`${base}/`, { waitUntil: 'domcontentloaded' });
      await page.waitForSelector('#input', { timeout: 15000 });

      const message = 'Using the free-model waterfall.';
      const announce = () => page.evaluate(text => {
        const model = document.getElementById('modelSelect');
        model.value = 'auto';
        model.dispatchEvent(new Event('change'));
      });
      await announce();
      await page.waitForFunction(
        text => (window.__polite || []).some(item => item.text === text),
        message,
        { timeout: UI_WAIT }
      );
      // Wait past the 1.4 s dwell so the region and backgroundSpoken clear.
      await delay(1700);
      await announce();
      await page.waitForFunction(
        text => (window.__polite || []).filter(item => item.text === text).length === 2,
        message,
        { timeout: UI_WAIT }
      );

      const spoken = await page.evaluate(() => window.__polite || []);
      const times = spoken.filter(item => item.text === message).map(item => item.at);
      assert.strictEqual(times.length, 2, `the same toast is spoken twice (saw ${JSON.stringify(spoken)})`);
      assert.ok(times[1] - times[0] >= 1400, 'the second toast comes after the first dwell');
      assert.deepStrictEqual(errors, [], `Console errors: ${errors.join(' | ')}`);
    } finally {
      await browser.close();
      await closeTestServer(server, service);
    }
  });

  it('rejoins a turn that was still running when the page reloaded', async t => {
    if (!playwrightAvailable) return t.skip('Playwright browser not installed');

    const { chromium } = require('playwright');
    let release;
    const gate = new Promise(resolve => { release = resolve; });
    const script = [
      { message: { role: 'assistant', content: '', tool_calls: [toolCall('rc1', 'system.exec', { command: 'echo slow' })] } },
      async () => { await gate; return { role: 'assistant', content: 'Finished while you were away, Sir.' }; }
    ];
    const { server, base, service } = await startTestServer(script);
    const browser = await chromium.launch();
    const errors = [];

    try {
      const page = await browser.newPage();
      preparePage(page, errors);
      await page.goto(`${base}/`, { waitUntil: 'domcontentloaded' });
      await page.waitForSelector('#input', { timeout: 15000 });

      await page.fill('#input', 'Start something slow');
      await page.click('#sendBtn');
      await page.waitForSelector('.approval-card', { timeout: 20000 });
      await page.locator('.approval-card .yes').click();
      await page.waitForSelector('.tool-card.ok', { timeout: 20000 });

      const sessionId = await page.evaluate(() => localStorage.getItem('jarvis.studio.lastSession.v1'));
      assert.strictEqual(service.getSession(sessionId).running, true);

      // Reload mid-turn. The service keeps the turn and the page rejoins it.
      await page.reload({ waitUntil: 'domcontentloaded' });
      await page.waitForFunction(
        () => Array.from(document.querySelectorAll('.message.note')).some(node => /Rejoining/.test(node.innerText)),
        null,
        { timeout: 20000 }
      );
      assert.strictEqual(service.getSession(sessionId).running, true, 'the reload did not kill the turn');
      assert.strictEqual(await page.locator('#stopBtn').isVisible(), true, 'the UI knows it is still busy');

      release();
      await page.waitForFunction(
        () => Array.from(document.querySelectorAll('.message.assistant .content')).some(node => /Finished while you were away/.test(node.innerText)),
        null,
        { timeout: 20000 }
      );
      await page.waitForFunction(
        () => document.querySelector('#statusText')?.textContent === 'Ready',
        null,
        { timeout: 20000 }
      );
      // The reconnected page renders the saved transcript and then replays the
      // live events, so nothing may be drawn twice.
      assert.strictEqual(await page.locator('.message.user').count(), 1, 'the user bubble is not duplicated');
      assert.strictEqual(await page.locator('.tool-card').count(), 1, 'the tool card is not duplicated');
      assert.strictEqual(await page.locator('.message.assistant').count(), 1, 'the answer is not duplicated');

      assert.deepStrictEqual(errors, [], `Console errors: ${errors.join(' | ')}`);
    } finally {
      release();
      await browser.close();
      await closeTestServer(server, service);
    }
  });

  it('opens a conversation on a phone-sized screen without a script error', async t => {
    if (!playwrightAvailable) return t.skip('Playwright browser not installed');

    const { chromium } = require('playwright');
    const { server, base, service } = await startTestServer([
      { message: { role: 'assistant', content: 'First answer, Sir.' } },
      { message: { role: 'assistant', content: 'Second answer, Sir.' } }
    ]);
    const browser = await chromium.launch();
    const errors = [];

    try {
      const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
      preparePage(page, errors);
      await page.goto(`${base}/`, { waitUntil: 'domcontentloaded' });
      await page.waitForSelector('#input', { timeout: 15000 });

      await page.fill('#input', 'First message');
      await page.click('#sendBtn');
      await page.waitForSelector('.message.assistant .content', { timeout: 20000 });

      // A second conversation, then pick the first one from the drawer. This
      // is the narrow-screen path that used to throw on toggleSidebar.
      await page.click('#sidebarToggle');
      await page.waitForSelector('#sidebar.open', { timeout: UI_WAIT });
      await page.click('#newChatBtn');
      await page.waitForFunction(
        () => document.querySelector('#sidebar')?.classList.contains('open') === false,
        null,
        { timeout: UI_WAIT }
      );
      await page.fill('#input', 'Second message');
      await page.click('#sendBtn');
      await page.waitForSelector('.message.assistant .content', { timeout: 20000 });

      await page.click('#sidebarToggle');
      await page.waitForSelector('#sidebar.open', { timeout: UI_WAIT });
      await page.locator('.session-item .title', { hasText: 'First message' }).click();
      await page.waitForFunction(
        () => Array.from(document.querySelectorAll('.message.user')).some(node => /First message/.test(node.innerText)),
        null,
        { timeout: 10000 }
      );
      assert.strictEqual(
        await page.evaluate(() => document.querySelector('#sidebar').classList.contains('open')),
        false,
        'the drawer closes after a tap'
      );

      // Renaming from the drawer sends a real JSON PATCH.
      await page.click('#sidebarToggle');
      await page.waitForSelector('#sidebar.open', { timeout: UI_WAIT });
      page.once('dialog', async dialog => { await dialog.accept('Renamed on a phone'); });
      await page.locator('.session-item').first().dblclick();
      await page.waitForFunction(
        () => Array.from(document.querySelectorAll('.session-item .title')).some(node => node.textContent === 'Renamed on a phone'),
        null,
        { timeout: 10000 }
      );

      assert.deepStrictEqual(errors, [], `Console errors: ${errors.join(' | ')}`);
    } finally {
      await browser.close();
      await closeTestServer(server, service);
    }
  });

  it('loads the studio with no console errors', async t => {
    if (!playwrightAvailable) return t.skip('Playwright browser not installed');

    const { chromium } = require('playwright');
    const { server, base, service } = await startTestServer([]);
    const browser = await chromium.launch();
    const errors = [];

    try {
      const page = await browser.newPage();
      preparePage(page, errors);

      await page.addInitScript(() => {
        window.__copied = [];
        const writeText = async text => { window.__copied.push(String(text)); };
        try {
          Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
        } catch {
          try { navigator.clipboard.writeText = writeText; } catch { /* keep the real clipboard */ }
        }
      });
      await page.goto(`${base}/`, { waitUntil: 'domcontentloaded' });
      await page.waitForSelector('#input', { timeout: 15000 });
      await page.waitForSelector('#sendBtn', { timeout: 15000 });
      await delay(200);

      assert.deepStrictEqual(errors, [], `Console errors on load: ${errors.join(' | ')}`);
    } finally {
      await browser.close();
      await closeTestServer(server, service);
    }
  });

  it('shows desktop steps as they arrive and offers to answer the approval by voice', async t => {
    if (!playwrightAvailable) return t.skip('Playwright browser not installed');

    const { chromium } = require('playwright');
    const script = [
      { message: { role: 'assistant', content: '', tool_calls: [toolCall('call_desk', 'desktop.task', { task: 'open the report', provider: 'openrouter:vision-test', decider: 'local' })] } },
      { message: { role: 'assistant', content: 'The report is open, Sir.' } }
    ];
    // Report the steps a real desktop session reports, before the approval is
    // answered: the point of the feed is that it arrives while work is going on.
    const { server, base, service } = await startTestServer(script, {
      onExecute: async (name, params, context) => {
        context.onDesktopEvent({ type: 'ready', mode: 'dry-run', taskId: 'dt_ui' });
        context.onDesktopEvent({ type: 'frame', seq: 1, bytes: 8000, taskId: 'dt_ui' });
        context.onDesktopEvent({ type: 'commands', lines: ['move 400 300'], taskId: 'dt_ui' });
      }
    });
    const browser = await chromium.launch();
    const errors = [];

    try {
      const page = await browser.newPage();
      preparePage(page, errors);
      // Hands-free on, so the card offers the spoken answer. The microphone
      // itself is not available in a headless browser, which is why this test
      // checks what the page offers, not what it hears.
      await page.addInitScript(() => {
        localStorage.setItem('jarvis.studio.settings.v1', JSON.stringify({
          speak: false, handsFree: true, wakeWord: true, voiceApproval: true, announce: false
        }));
      });
      await page.goto(`${base}/`, { waitUntil: 'domcontentloaded' });
      await page.waitForSelector('#input', { timeout: 15000 });

      await page.fill('#input', 'Open the report on my screen');
      await page.click('#sendBtn');

      // The steps appear in one card while the approval is still waiting.
      await page.waitForSelector('.desktop-feed', { timeout: 20000 });
      await page.waitForFunction(
        () => document.querySelectorAll('.desktop-feed .desktop-line').length >= 2,
        null,
        { timeout: UI_WAIT }
      );
      const lines = await page.$$eval('.desktop-feed .desktop-line', nodes => nodes.map(node => node.textContent));
      assert.ok(lines.some(line => /ready/i.test(line)), `the session start is shown: ${JSON.stringify(lines)}`);
      assert.ok(lines.some(line => line.includes('move 400 300')), 'the mouse line is shown');
      assert.ok(!lines.some(line => /frame|bytes/i.test(line)), 'frames are not shown');
      assert.strictEqual(await page.locator('.desktop-feed .desktop-stop').count(), 1, 'a long task can be stopped from the card');

      // The waiting card says it can be answered out loud, and only allow-once
      // is on offer by voice: the other two buttons are still buttons.
      await page.waitForSelector('.approval-card', { timeout: 20000 });
      const card = page.locator('.approval-card').first();
      assert.match(await card.locator('.approval-voice').textContent(), /say "yes" twice/i);
      assert.strictEqual(
        (await card.locator('.approval-desktop').textContent()).trim(),
        'Freefall: provider openrouter:vision-test; decider local',
        'the card names the model that will see the screen before approval'
      );
      await card.locator('.yes').click();
      await page.waitForFunction(() => !document.querySelector('.approval-countdown'), null, { timeout: UI_WAIT });
      // Answering the card removes the spoken-answer hint with it.
      assert.strictEqual(await card.locator('.approval-voice').count(), 0);

      assert.deepStrictEqual(errors, [], `no console errors: ${errors.join(' | ')}`);
    } finally {
      await browser.close();
      await closeTestServer(server, service);
    }
  });

  it('keeps inline code literal while formatting the rest of an answer', async t => {
    if (!playwrightAvailable) return t.skip('Playwright browser not installed');

    const { chromium } = require('playwright');
    const answer = [
      'Run `a*b*c`, `**not bold**`, `[not a link](https://example.com)` and `https://example.org` as written.',
      '',
      'Outside **bold** and *italic* and [a link](https://example.com) and https://example.org render.',
      '',
      '## Heading `h*i`',
      '',
      '- item `m*n`'
    ].join('\n');
    const { server, base, service } = await startTestServer([
      { message: { role: 'assistant', content: answer } }
    ]);
    const browser = await chromium.launch();
    const errors = [];

    try {
      const page = await browser.newPage();
      preparePage(page, errors);
      await page.goto(`${base}/`, { waitUntil: 'domcontentloaded' });
      await page.waitForSelector('#input', { timeout: 15000 });
      await page.fill('#input', 'Show the formatting');
      await page.click('#sendBtn');
      await page.waitForFunction(
        () => document.querySelector('.message.assistant .content code') !== null,
        null,
        { timeout: UI_WAIT }
      );

      const rendered = await page.evaluate(() => {
        const content = document.querySelector('.message.assistant .content');
        return {
          code: Array.from(content.querySelectorAll('code')).map(node => ({
            text: node.textContent,
            children: node.children.length
          })),
          strong: Array.from(content.querySelectorAll('strong')).map(node => node.textContent),
          em: Array.from(content.querySelectorAll('em')).map(node => node.textContent),
          links: Array.from(content.querySelectorAll('a')).map(node => ({
            text: node.textContent,
            href: node.getAttribute('href')
          })),
          heading: content.querySelector('h3')?.textContent || '',
          listItem: content.querySelector('li')?.textContent || ''
        };
      });

      assert.deepStrictEqual(rendered.code, [
        { text: 'a*b*c', children: 0 },
        { text: '**not bold**', children: 0 },
        { text: '[not a link](https://example.com)', children: 0 },
        { text: 'https://example.org', children: 0 },
        { text: 'h*i', children: 0 },
        { text: 'm*n', children: 0 }
      ]);
      assert.deepStrictEqual(rendered.strong, ['bold']);
      assert.deepStrictEqual(rendered.em, ['italic']);
      assert.deepStrictEqual(rendered.links, [
        { text: 'a link', href: 'https://example.com' },
        { text: 'https://example.org', href: 'https://example.org' }
      ]);
      assert.strictEqual(rendered.heading, 'Heading h*i');
      assert.strictEqual(rendered.listItem, 'item m*n');
      assert.deepStrictEqual(errors, [], `Console errors: ${errors.join(' | ')}`);
    } finally {
      await browser.close();
      await closeTestServer(server, service);
    }
  });
  // ── listening while Jarvis thinks and talks ──────────────────
  //
  // The microphone used to close for the whole turn, so anything said while
  // Jarvis was thinking or speaking was simply lost. These two tests drive the
  // real page with a fake SpeechRecognition and check the two ways out of
  // that: a question is held and sent when the turn ends, and a spoken "stop"
  // stops the turn instead of becoming a message.

  /**
   * A fake `SpeechRecognition`, installed before the page's own script runs,
   * plus the voice settings the test needs. Speech output stays off: this is
   * about the microphone, and the Edge voices would need the network.
   */
  function installFakeMicrophone(page) {
    return page.addInitScript(() => {
      localStorage.setItem('jarvis.studio.settings.v1', JSON.stringify({
        speak: false,
        handsFree: true,
        wakeWord: false,
        announce: false,
        ttsEngine: 'browser',
        voiceApproval: false
      }));
      class FakeRecognition {
        constructor() {
          this.continuous = false;
          this.interimResults = false;
          this.lang = '';
          this.maxAlternatives = 1;
          window.__recognition = this;
        }
        start() {
          if (this.running) throw new Error('already started');
          this.running = true;
          if (this.onstart) this.onstart();
        }
        stop() {
          if (!this.running) return;
          this.running = false;
          if (this.onend) this.onend();
        }
        abort() { this.stop(); }
      }
      window.SpeechRecognition = FakeRecognition;
      // One final result, the way Chrome delivers it.
      window.__say = text => {
        const recognition = window.__recognition;
        if (!recognition || !recognition.onresult) throw new Error('nothing is listening');
        const alternatives = [{ transcript: text, confidence: 0.9 }];
        alternatives.isFinal = true;
        alternatives.length = 1;
        const results = [alternatives];
        results.length = 1;
        recognition.onresult({ resultIndex: 0, results });
      };
      window.__listening = () => Boolean(window.__recognition && window.__recognition.running);
    });
  }

  it('holds what you say while it is thinking, then sends it as the next message', async t => {
    if (!playwrightAvailable) return t.skip('Playwright browser not installed');

    const { chromium } = require('playwright');
    // The first turn hangs until the test lets it finish, so the page is busy
    // ("thinking") while the second question is spoken.
    let release;
    const held = new Promise(resolve => { release = resolve; });
    const script = [
      async () => {
        await held;
        return { role: 'assistant', content: 'The first answer, Sir.' };
      },
      { message: { role: 'assistant', content: 'The time is nine o\'clock, Sir.' } }
    ];
    const { server, base, service, router } = await startTestServer(script);
    const browser = await chromium.launch();
    const errors = [];

    try {
      const page = await browser.newPage();
      preparePage(page, errors);
      await installFakeMicrophone(page);
      await page.goto(`${base}/`, { waitUntil: 'domcontentloaded' });
      await page.waitForSelector('#input', { timeout: 15000 });

      await page.click('#micBtn');
      await page.waitForFunction(() => window.__listening(), null, { timeout: UI_WAIT });

      await page.evaluate(() => window.__say('what did you do'));
      await page.waitForFunction(
        () => document.querySelectorAll('.message.user').length === 1,
        null,
        { timeout: UI_WAIT }
      );
      // The turn is running and the microphone is still open: that is the fix.
      await page.waitForFunction(() => !document.getElementById('stopBtn').hidden, null, { timeout: UI_WAIT });
      assert.strictEqual(await page.evaluate(() => window.__listening()), true, 'the microphone stays on while Jarvis thinks');
      assert.strictEqual(await page.evaluate(() => document.getElementById('micBtn').disabled), false);

      await page.evaluate(() => window.__say('what is the time'));
      // It is held, not sent: there is still only one user message.
      await page.waitForFunction(
        () => /Heard: /.test(document.getElementById('liveText').textContent),
        null,
        { timeout: UI_WAIT }
      );
      assert.strictEqual(await page.$$eval('.message.user', nodes => nodes.length), 1);
      assert.strictEqual(router.calls.length, 1, 'the held question did not start a second turn');

      release();
      // When the turn ends the held words go out as the next message.
      await page.waitForFunction(
        () => document.querySelectorAll('.message.user').length === 2,
        null,
        { timeout: UI_WAIT }
      );
      const spoken = await page.$$eval('.message.user .content', nodes => nodes.map(node => node.textContent.trim()));
      assert.deepStrictEqual(spoken, ['what did you do', 'what is the time']);
      await page.waitForFunction(
        () => document.body.textContent.includes('The time is nine'),
        null,
        { timeout: UI_WAIT }
      );
      assert.deepStrictEqual(errors, [], `Console errors: ${errors.join(' | ')}`);
    } finally {
      release();
      await browser.close();
      await closeTestServer(server, service);
    }
  });

  it('treats a spoken "stop" as a stop, not as a message', async t => {
    if (!playwrightAvailable) return t.skip('Playwright browser not installed');

    const { chromium } = require('playwright');
    let release;
    const held = new Promise(resolve => { release = resolve; });
    const script = [
      async () => {
        await held;
        return { role: 'assistant', content: 'Finished, Sir.' };
      }
    ];
    const { server, base, service, router } = await startTestServer(script);
    const browser = await chromium.launch();

    try {
      const page = await browser.newPage();
      await installFakeMicrophone(page);
      await page.goto(`${base}/`, { waitUntil: 'domcontentloaded' });
      await page.waitForSelector('#input', { timeout: 15000 });
      await page.click('#micBtn');
      await page.waitForFunction(() => window.__listening(), null, { timeout: UI_WAIT });

      await page.evaluate(() => window.__say('run the build'));
      await page.waitForFunction(() => !document.getElementById('stopBtn').hidden, null, { timeout: UI_WAIT });

      await page.evaluate(() => window.__say('stop'));
      // The turn is stopped and nothing was queued or sent.
      await page.waitForFunction(() => document.getElementById('stopBtn').hidden, null, { timeout: UI_WAIT });
      assert.strictEqual(await page.$$eval('.message.user', nodes => nodes.length), 1, '"stop" is never a message');
      assert.strictEqual(router.calls.length, 1);
      // Hindi and Hinglish stops count too, and the microphone stays open.
      assert.strictEqual(await page.evaluate(() => window.__listening()), true);
    } finally {
      release();
      await browser.close();
      await closeTestServer(server, service);
    }
  });

  it('says when Edge voice falls back to the browser voice', async t => {
    if (!playwrightAvailable) return t.skip('Playwright browser not installed');

    const { chromium } = require('playwright');
    const script = [
      { message: { role: 'assistant', content: 'First answer, Sir.' } },
      { message: { role: 'assistant', content: 'Second answer, Sir.' } }
    ];
    const { server, base, service } = await startTestServer(script);
    const browser = await chromium.launch();
    const errors = [];
    let ttsRequests = 0;

    try {
      // Skip the first-start name question so the only speech is the answer under test.
      service.saveProfile({ name: 'Sir', asked: true });
      const page = await browser.newPage();
      preparePage(page, errors);
      await page.addInitScript(() => {
        localStorage.setItem('jarvis.studio.settings.v1', JSON.stringify({
          speak: true,
          ttsEngine: 'edge',
          handsFree: false,
          wakeWord: false,
          announce: false
        }));
        const spoken = [];
        window.__browserSpoken = spoken;
        class FakeUtterance {
          constructor(text) {
            this.text = text;
            this.onend = null;
            this.onerror = null;
          }
        }
        window.SpeechSynthesisUtterance = FakeUtterance;
        const fakeSynthesis = {
          getVoices() { return []; },
          addEventListener() {},
          cancel() {},
          speak(utterance) {
            spoken.push(utterance.text);
            setTimeout(() => { if (utterance.onend) utterance.onend(); }, 0);
          }
        };
        Object.defineProperty(window, 'speechSynthesis', { configurable: true, value: fakeSynthesis });
      });
      await page.route('**/jarvis/tts', async route => {
        ttsRequests += 1;
        await route.fulfill({
          status: 503,
          contentType: 'application/json',
          body: JSON.stringify({ error: 'Edge voice is not available', code: 'edge_unavailable', retried: true, fallback: 'browser' })
        });
      });
      await page.goto(`${base}/`, { waitUntil: 'domcontentloaded' });
      await page.waitForSelector('#input', { timeout: 15000 });

      await page.fill('#input', 'Say the first thing');
      await page.click('#sendBtn');
      const seen = await page.waitForFunction(
        () => {
          const toastText = document.querySelector('#toast')?.textContent || '';
          const polite = document.querySelector('#backgroundAnnouncer')?.textContent.trim() || '';
          const spoken = window.__browserSpoken || [];
          return toastText === 'Edge voice unavailable (Edge voice is not available). Using the browser voice.'
            && polite === toastText
            && spoken.some(text => text.includes('First answer'))
            ? { toast: toastText, polite, spoken }
            : false;
        },
        null,
        { timeout: UI_WAIT }
      );
      const fallback = await seen.jsonValue();
      assert.strictEqual(fallback.toast, 'Edge voice unavailable (Edge voice is not available). Using the browser voice.');
      assert.strictEqual(fallback.polite, 'Edge voice unavailable (Edge voice is not available). Using the browser voice.');
      assert.ok(fallback.spoken.some(text => text.includes('First answer')), 'the browser voice says the answer');
      await page.waitForFunction(
        () => document.querySelector('#statusText')?.textContent === 'Ready',
        null,
        { timeout: UI_WAIT }
      );
      assert.strictEqual(ttsRequests, 1);

      // The cooldown keeps the next answer on the browser voice without another 503.
      await page.fill('#input', 'Say the second thing');
      await page.click('#sendBtn');
      await page.waitForFunction(
        () => (window.__browserSpoken || []).some(text => text.includes('Second answer')),
        null,
        { timeout: UI_WAIT }
      );
      assert.strictEqual(ttsRequests, 1, 'the failed Edge voice is not tried again during its cooldown');
      await page.waitForFunction(
        () => document.querySelector('#statusText')?.textContent === 'Ready',
        null,
        { timeout: UI_WAIT }
      );
      // preparePage already drops the `/jarvis/tts` 503 that this test provokes
      // on purpose, so a plain assertion is enough here.
      assert.deepStrictEqual(errors, [], `Console errors: ${errors.join(' | ')}`);
    } finally {
      await browser.close();
      await closeTestServer(server, service);
    }
  });

  it('speaks an unfinished sentence when the model pauses mid-answer', async t => {
    if (!playwrightAvailable) return t.skip('Playwright browser not installed');

    const { chromium } = require('playwright');
    const { server, base, service } = await startTestServer([]);
    const browser = await chromium.launch();
    const errors = [];

    try {
      const page = await browser.newPage();
      preparePage(page, errors);
      await page.addInitScript(() => {
        localStorage.setItem('jarvis.studio.settings.v1', JSON.stringify({
          speak: true,
          ttsEngine: 'browser',
          handsFree: false,
          wakeWord: false,
          announce: false
        }));
        const spoken = [];
        window.__spokenAt = spoken;
        window.__finalAt = 0;
        class FakeUtterance {
          constructor(text) {
            this.text = text;
            this.onend = null;
            this.onerror = null;
          }
        }
        window.SpeechSynthesisUtterance = FakeUtterance;
        const fakeSynthesis = {
          getVoices() { return [{ voiceURI: 'fake-voice', name: 'Fake Voice', lang: 'en-IN', default: true }]; },
          addEventListener() {},
          cancel() {},
          speak(utterance) {
            spoken.push({ text: utterance.text, at: Date.now() });
            setTimeout(() => { if (utterance.onend) utterance.onend(); }, 0);
          }
        };
        Object.defineProperty(window, 'speechSynthesis', { configurable: true, value: fakeSynthesis });
        const realFetch = window.fetch.bind(window);
        window.fetch = (url, options) => {
          if (!String(url).includes('/jarvis/chat')) return realFetch(url, options);
          const encoder = new TextEncoder();
          const body = new ReadableStream({
            start(controller) {
              const send = event => controller.enqueue(encoder.encode(`data: ${JSON.stringify(event)}\n\n`));
              send({ type: 'delta', text: 'I am still checking the files on this mach' });
              setTimeout(() => {
                window.__finalAt = Date.now();
                send({ type: 'delta', text: 'ine and everything looks fine.' });
                send({ type: 'final', text: 'I am still checking the files on this machine and everything looks fine.' });
                send({ type: 'done' });
                controller.close();
              }, 4200);
            }
          });
          return Promise.resolve(new Response(body, {
            status: 200,
            headers: { 'Content-Type': 'text/event-stream' }
          }));
        };
      });
      await page.goto(`${base}/`, { waitUntil: 'domcontentloaded' });
      await page.waitForSelector('#input', { timeout: 15000 });
      await page.fill('#input', 'Check the files');
      await page.click('#sendBtn');
      const seen = await page.waitForFunction(
        () => {
          const items = window.__spokenAt || [];
          const first = items.find(item => item.text.includes('checking the files') && !item.text.includes('everything looks fine'));
          const second = items.find(item => item.text.includes('everything looks fine'));
          return first && second && window.__finalAt ? { items, finalAt: window.__finalAt } : false;
        },
        null,
        { timeout: UI_WAIT }
      );
      const { items, finalAt } = await seen.jsonValue();
      const first = items.find(item => item.text.includes('checking the files') && !item.text.includes('everything looks fine'));
      const second = items.find(item => item.text.includes('everything looks fine'));
      assert.ok(first, `the partial sentence is spoken: ${JSON.stringify(items)}`);
      assert.ok(!/mach/.test(first.text), `the partial chunk does not end mid-word: ${JSON.stringify(items)}`);
      assert.ok(/\bmachine\b/.test(second.text), `the paused word is spoken whole with the rest: ${JSON.stringify(items)}`);
      assert.ok(first.at < finalAt, `the partial sentence starts before the final arrives: ${JSON.stringify({ items, finalAt })}`);
      assert.ok(second.at >= finalAt, `the rest is spoken after the final arrives: ${JSON.stringify({ items, finalAt })}`);
      assert.deepStrictEqual(errors, [], `Console errors: ${errors.join(' | ')}`);
    } finally {
      await browser.close();
      await closeTestServer(server, service);
    }
  });

  it('ignores only the Edge voice 503, and still reports one from another route', async t => {
    if (!playwrightAvailable) return t.skip('Playwright browser not installed');

    // preparePage drops `POST /jarvis/tts` 503s because that is the page's
    // designed fallback to the browser voice. It must not drop a 503 from
    // anywhere else, or a broken route would pass every test in this file.
    const { chromium } = require('playwright');
    const { server, base, service } = await startTestServer([]);
    const browser = await chromium.launch();
    const errors = [];

    try {
      const page = await browser.newPage();
      preparePage(page, errors);
      await page.route('**/jarvis/tts', route => route.fulfill({
        status: 503,
        contentType: 'application/json',
        body: JSON.stringify({ error: 'Edge voice is not available', code: 'edge_unavailable', fallback: 'browser' })
      }));
      await page.route('**/jarvis/history*', route => route.fulfill({
        status: 503,
        contentType: 'application/json',
        body: JSON.stringify({ error: 'temporarily unavailable' })
      }));
      await page.goto(`${base}/`, { waitUntil: 'domcontentloaded' });
      await page.waitForSelector('#input', { timeout: 15000 });

      await page.evaluate(() => Promise.all([
        fetch('/jarvis/tts', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"text":"hello"}' }).catch(() => {}),
        fetch('/jarvis/history').catch(() => {})
      ]));
      // Wait for the route 503 to be reported, then settle: if the tts 503 were
      // also collected it would be here by now.
      for (let i = 0; i < 100 && !errors.length; i++) await delay(50);
      await delay(500);

      const refusals = errors.filter(text => /status of 503/.test(text));
      assert.strictEqual(refusals.length, 1, `only the non-tts 503 is collected: ${JSON.stringify(errors)}`);
    } finally {
      await browser.close();
      await closeTestServer(server, service);
    }
  });

  it('shows the build time and warns when Studio code changed on disk', async t => {
    if (!playwrightAvailable) return t.skip('Playwright browser not installed');

    const { chromium } = require('playwright');
    const fixtureRoot = fs.mkdtempSync(path.join(root, 'studio-build-'));
    fs.mkdirSync(path.join(fixtureRoot, 'lib', 'center-ui'), { recursive: true });
    const moduleFile = path.join(fixtureRoot, 'lib', 'jarvis-agent.js');
    const uiFile = path.join(fixtureRoot, 'lib', 'center-ui', 'jarvis-studio.js');
    fs.writeFileSync(moduleFile, '// server\n');
    fs.writeFileSync(uiFile, '// page\n');
    const baseTime = new Date(Date.now() - 24 * 60 * 60 * 1000);
    fs.utimesSync(moduleFile, baseTime, baseTime);
    fs.utimesSync(uiFile, baseTime, baseTime);
    const { server, base, service } = await startTestServer([], { sourceRoot: fixtureRoot });
    const browser = await chromium.launch();
    const errors = [];

    try {
      const page = await browser.newPage();
      preparePage(page, errors);
      await page.goto(`${base}/`, { waitUntil: 'domcontentloaded' });
      await page.waitForSelector('#input', { timeout: 15000 });

      assert.match(await page.getAttribute('#sideVersion', 'title') || '', /^Build /);
      assert.strictEqual(await page.locator('#codeBanner').isHidden(), true);

      // Edit the page asset after this tab loaded, then focus the window.
      await delay(40);
      const uiEdit = new Date();
      fs.utimesSync(uiFile, uiEdit, uiEdit);
      await page.evaluate(() => window.dispatchEvent(new Event('focus')));
      await page.waitForSelector('#codeBanner:not([hidden])', { timeout: UI_WAIT });
      assert.match(await page.textContent('#codeBannerText'), /page code changed on disk/);
      assert.match(await page.textContent('#codeBannerText'), /jarvis-studio\.js/);
      assert.strictEqual(await page.locator('#codeReloadBtn').isVisible(), true);

      // A reload picks up the fresh page, so the notice clears.
      await delay(20);
      await Promise.all([
        page.waitForNavigation({ waitUntil: 'domcontentloaded' }),
        page.click('#codeReloadBtn')
      ]);
      await page.waitForSelector('#input', { timeout: 15000 });
      await page.waitForFunction(() => document.querySelector('#codeBanner')?.hidden === true, null, { timeout: UI_WAIT });

      // Edit a server module after startup: the notice asks for a restart, not a reload.
      const moduleEdit = new Date();
      fs.utimesSync(moduleFile, moduleEdit, moduleEdit);
      await page.evaluate(() => window.dispatchEvent(new Event('focus')));
      await page.waitForSelector('#codeBanner:not([hidden])', { timeout: UI_WAIT });
      const text = await page.textContent('#codeBannerText');
      assert.match(text, /Restart Danavam Studio/);
      assert.match(text, /jarvis-agent\.js/);
      assert.strictEqual(await page.locator('#codeReloadBtn').isVisible(), false);
      assert.deepStrictEqual(errors, [], `Console errors: ${errors.join(' | ')}`);
    } finally {
      await browser.close();
      await closeTestServer(server, service);
      fs.rmSync(fixtureRoot, { recursive: true, force: true });
    }
  });
});
