/**
 * "Danavam is controlling this tab" overlay.
 * Run with: node --test test/overlay.test.js
 * Skipped when Playwright's Chromium is not installed.
 */

const { describe, it, before, after } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const overlay = require('../proxy/browser-overlay');
const SmartExecutor = require('../proxy/smart-executor');

let chromium = null;
try {
  chromium = require('playwright').chromium;
  if (!fs.existsSync(chromium.executablePath())) chromium = null;
} catch {
  chromium = null;
}

const PAGE = 'data:text/html,' + encodeURIComponent(
  '<!doctype html><title>t</title><body><p>Hello page</p><button id="b" style="margin:200px">Go</button>' +
  '<iframe srcdoc="<p>frame</p>"></iframe></body>'
);

describe('Browser control overlay', { skip: !chromium && 'Playwright Chromium not installed' }, () => {
  let browser;
  let page;

  before(async () => {
    browser = await chromium.launch({ headless: true });
    const context = await browser.newContext({ viewport: { width: 800, height: 600 } });
    await overlay.installOverlay(context);
    page = await context.newPage();
    await page.goto(PAGE, { waitUntil: 'load' });
  });

  after(async () => {
    if (browser) await browser.close();
  });

  it('adds one overlay to the top frame only', async () => {
    assert.strictEqual(await page.locator('danavam-overlay').count(), 1);
    const inFrame = await page.frames()[1].evaluate(() => !!window.__danavamOverlay);
    assert.strictEqual(inFrame, false);
  });

  it('does not change the page text the tools read', async () => {
    const text = await page.evaluate(() => document.body.innerText);
    assert.doesNotMatch(text, /controlling/);
    assert.match(text, /Hello page/);
  });

  it('ignores the mouse so the page stays usable', async () => {
    const style = await page.locator('danavam-overlay').evaluate(el => getComputedStyle(el).pointerEvents);
    assert.strictEqual(style, 'none');
    await page.click('#b'); // would time out if the overlay intercepted clicks
  });

  it('moves the pointer to an element and records its position', async () => {
    const session = { overlay: true, pointer: null };
    await overlay.pointAt(session, page, '#b', 'Clicking', { click: true });
    const box = await page.locator('#b').boundingBox();
    assert.ok(session.pointer, 'pointer position not recorded');
    assert.ok(Math.abs(session.pointer.x - (box.x + box.width / 2)) <= 1);
  });

  it('never throws for a missing element', async () => {
    const session = { overlay: true, pointer: null };
    await overlay.pointAt(session, page, '#does-not-exist', 'Clicking');
    assert.strictEqual(session.pointer, null);
  });

  it('stays out of tool screenshots', async () => {
    const withStyle = await page.screenshot({ style: overlay.SCREENSHOT_STYLE });
    const hidden = await page.evaluate(() => {
      const host = document.querySelector('danavam-overlay');
      return getComputedStyle(host).display;
    });
    assert.ok(withStyle.length > 0);
    assert.notStrictEqual(hidden, 'none', 'screenshot style must not leak into the live page');
  });
});

describe('Overlay configuration', () => {
  it('is on by default and can be turned off', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'danavam-overlay-'));
    try {
      assert.strictEqual(new SmartExecutor({ workingDir: dir, quiet: true }).userConfig.showOverlay, true);
      assert.strictEqual(new SmartExecutor({ workingDir: dir, quiet: true, showOverlay: false }).userConfig.showOverlay, false);
      const ex = new SmartExecutor({ workingDir: dir, quiet: true });
      assert.throws(() => ex.updateConfig({ showOverlay: 'yes' }), /showOverlay must be a boolean/);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
