/**
 * Browser window sizing and responsive screen checks.
 * Run with: node --test test/browser-window.test.js
 */

const { describe, it, before, after } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');

const SmartExecutor = require('../proxy/smart-executor');

/**
 * Only a genuinely missing browser may skip a test here. Any other error -
 * a blocked URL, a sandbox refusal, a real regression - has to fail, because
 * a skip that explains itself wrongly hides broken code from a release.
 */
function isMissingBrowser(error) {
  const text = String((error && error.message) || error);
  return /playwright/i.test(text)
    || /executable doesn'?t exist/i.test(text)
    || /browserType\.launch/i.test(text)
    || /Cannot find module/i.test(text)
    || /npx playwright install/i.test(text);
}

describe('Browser window sizing', () => {
  it('fills a visible Chromium window by default', () => {
    const options = SmartExecutor.browserWindowOptions({
      headless: false,
      browserType: 'chromium',
      windowMode: undefined,
      viewport: { width: 1280, height: 720 }
    });
    assert.strictEqual(options.fitWindow, true);
    assert.deepStrictEqual(options.contextOptions, { viewport: null });
    assert.ok(options.launchArgs.includes('--start-maximized'));
  });

  it('keeps a fixed viewport when headless or when the user asks for it', () => {
    const headless = SmartExecutor.browserWindowOptions({
      headless: true,
      browserType: 'chromium',
      windowMode: 'maximized',
      viewport: { width: 1024, height: 768 }
    });
    assert.strictEqual(headless.fitWindow, false);
    assert.deepStrictEqual(headless.contextOptions, { viewport: { width: 1024, height: 768 } });
    assert.deepStrictEqual(headless.launchArgs, []);

    const fixed = SmartExecutor.browserWindowOptions({
      headless: false,
      browserType: 'chromium',
      windowMode: 'viewport',
      viewport: { width: 900, height: 700 }
    });
    assert.strictEqual(fixed.fitWindow, false);
    assert.deepStrictEqual(fixed.contextOptions, { viewport: { width: 900, height: 700 } });
  });

  it('only maximizes Chromium (Firefox and WebKit keep their viewport)', () => {
    const firefox = SmartExecutor.browserWindowOptions({
      headless: false,
      browserType: 'firefox',
      windowMode: 'maximized',
      viewport: { width: 1280, height: 720 }
    });
    assert.strictEqual(firefox.fitWindow, false);
    assert.strictEqual(SmartExecutor.resolveWindowMode('nonsense'), 'maximized');
    assert.strictEqual(SmartExecutor.resolveWindowMode('viewport'), 'viewport');
  });

  it('validates windowMode in the public config API', () => {
    const executor = new SmartExecutor({ workingDir: os.tmpdir(), headless: true, quiet: true });
    assert.throws(() => executor.updateConfig({ windowMode: 'fullscreen' }), /windowMode must be/);
    executor.updateConfig({ windowMode: 'viewport' });
    assert.strictEqual(executor.getConfig().windowMode, 'viewport');
  });
});

describe('Responsive screen checks', () => {
  let server;
  let executor;
  let workDir;
  let baseUrl;

  before(async () => {
    workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'danavam-viewport-'));
    server = http.createServer((req, res) => {
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.end('<!doctype html><html><head><meta name="viewport" content="width=device-width"></head>' +
        '<body><div id="wide" style="width:1400px;height:20px">wide banner</div>' +
        '<p>Responsive test page</p></body></html>');
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    baseUrl = `http://127.0.0.1:${server.address().port}/`;
    executor = new SmartExecutor({
      workingDir: workDir,
      headless: true,
      browserMode: 'launch',
      enableFallback: false,
      quiet: true,
      // The fixture above is served from 127.0.0.1, which the SSRF guard
      // blocks by default and should keep blocking. This is the per-instance
      // opt-in the guard already provides, so only this test's executor can
      // reach its own fixture; the default stays deny everywhere else.
      allowLocalhost: true,
      viewport: { width: 1024, height: 768 }
    });
  });

  after(async () => {
    try { await executor.closeAllSessions(); } catch { /* best effort */ }
    await new Promise(resolve => server.close(resolve));
    try { fs.rmSync(workDir, { recursive: true, force: true }); } catch { /* best effort */ }
  });

  it('tests every common screen, names the overflowing elements and restores the window', async (t) => {
    try {
      await executor.execute('browser.navigate', { url: baseUrl }, { sessionId: 'viewport-test' });
    } catch (error) {
      if (!isMissingBrowser(error)) throw error;
      t.skip('Playwright browser is not available: ' + error.message);
      return;
    }

    const result = await executor.execute('browser.viewport', { device: 'all' }, { sessionId: 'viewport-test' });
    assert.strictEqual(result.tested, 8);
    assert.strictEqual(result.results.length, 8);

    const mobile = result.results.find(entry => entry.device === 'mobile');
    assert.strictEqual(mobile.horizontalOverflow, true);
    assert.ok(mobile.offenders.some(item => item.selector.includes('wide')));
    assert.ok(result.failures.some(item => item.device === 'mobile'));

    const wide = result.results.find(entry => entry.device === 'desktop-lg');
    assert.strictEqual(wide.horizontalOverflow, false);

    // The real window size comes back after the sweep.
    assert.strictEqual(result.width, 1024);
    assert.strictEqual(result.height, 768);
    const restored = await executor.execute('browser.viewport', { device: 'window' }, { sessionId: 'viewport-test' });
    assert.strictEqual(restored.width, 1024);
    assert.strictEqual(restored.height, 768);
    assert.strictEqual(restored.restored, true);
  });

  it('rejects unknown devices and impossible sizes', async () => {
    await assert.rejects(
      () => executor.execute('browser.viewport', { device: 'watch' }, { sessionId: 'viewport-test' }),
      /device \(/
    );
    await assert.rejects(
      () => executor.execute('browser.viewport', { width: 100, height: 100 }, { sessionId: 'viewport-test' }),
      /width 280-7680/
    );
  });

  it('closes its own browser when the work is finished', async (t) => {
    const sessionId = 'finish-test';
    try {
      await executor.execute('browser.navigate', { url: baseUrl }, { sessionId });
    } catch (error) {
      if (!isMissingBrowser(error)) throw error;
      t.skip('Playwright browser is not available: ' + error.message);
      return;
    }
    assert.ok(executor.sessions.get(sessionId)?.browser.isConnected());
    const closed = await executor.finishSession(sessionId);
    assert.strictEqual(closed.browser, true);
    assert.strictEqual(executor.sessions.has(sessionId), false);
  });

  it('closes the browser automatically after the close delay', async (t) => {
    const sessionId = 'auto-close-test';
    try {
      await executor.execute('browser.navigate', { url: baseUrl }, { sessionId });
    } catch (error) {
      if (!isMissingBrowser(error)) throw error;
      t.skip('Playwright browser is not available: ' + error.message);
      return;
    }
    executor.scheduleSessionClose(sessionId, 50);
    const deadline = Date.now() + 5000;
    while (executor.sessions.has(sessionId) && Date.now() < deadline) {
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    assert.strictEqual(executor.sessions.has(sessionId), false);
  });
});
