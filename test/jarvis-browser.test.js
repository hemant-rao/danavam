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
async function startTestServer(script) {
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
      const approved = await service.requestApproval(context.sessionId, {
        kind: 'action',
        label: 'Run a command',
        risk: 'high',
        summary: `${name}: ${JSON.stringify(params)}`,
        tool: name
      });
      if (!approved) throw new Error('The user did not approve this action');
      return { ok: true, stdout: 'hello', exitCode: 0 };
    }
  };

  service = new JarvisService({
    env: testEnv,
    router,
    executor,
    workingDir: project,
    approvalTimeoutMs: 10000
  });

  const { server, port } = await startJarvisServer({ env: testEnv, port: 0, service, open: false });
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
      page.on('pageerror', error => errors.push(error.message));
      page.on('console', message => {
        if (message.type() === 'error') errors.push(message.text());
      });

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
      assert.match(await page.textContent('#toast'), /Result copied/);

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
      page.on('pageerror', error => errors.push(error.message));
      page.on('console', message => {
        if (message.type() === 'error') errors.push(message.text());
      });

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
      page.on('pageerror', error => errors.push(error.message));
      page.on('console', message => {
        if (message.type() === 'error') errors.push(message.text());
      });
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
      await page.waitForSelector('.message.assistant .content', { timeout: 20000 });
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
      page.on('pageerror', error => errors.push(error.message));
      page.on('console', message => {
        if (message.type() === 'error') errors.push(message.text());
      });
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
      // must ask for one row, not a whole page.
      assert.ok(
        auditRequests.some(url => /[?&]limit=1(&|$)/.test(url)),
        'the closed panel asks for one row'
      );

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
      page.on('pageerror', error => errors.push(error.message));
      page.on('console', message => {
        if (message.type() === 'error') errors.push(message.text());
      });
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
      await page.waitForFunction(
        count => document.querySelectorAll('.message.note').length > count,
        notesBefore,
        { timeout: 10000 }
      );
      assert.match(await page.locator('.message.note').last().innerText(), /compacted/i);
      assert.ok(session.messages.length < 81, 'the model history really shrank');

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
      page.on('pageerror', error => errors.push(error.message));
      page.on('console', message => {
        if (message.type() === 'error') errors.push(message.text());
      });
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
      page.on('pageerror', error => errors.push(error.message));
      page.on('console', message => {
        if (message.type() === 'error') errors.push(message.text());
      });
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
      page.on('pageerror', error => errors.push(error.message));
      page.on('console', message => {
        if (message.type() === 'error') errors.push(message.text());
      });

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
});
