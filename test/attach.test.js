/**
 * Working in the user's own open browser (proxy/chrome-attach.js).
 * Run with: node --test test/attach.test.js
 *
 * The "user's browser" here is a throwaway Chromium with remote debugging
 * on and a temporary profile; the real browser on this machine is never used.
 */

const { describe, it, before, after } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const chromeAttach = require('../proxy/chrome-attach');
const SmartExecutor = require('../proxy/smart-executor');

let chromium = null;
try {
  chromium = require('playwright').chromium;
  if (!fs.existsSync(chromium.executablePath())) chromium = null;
} catch {
  chromium = null;
}

const page = (title, body = '') => 'data:text/html,' + encodeURIComponent(
  `<!doctype html><html><head><title>${title}</title><link rel="icon" href="data:image/png;base64,iVBORw0KGgo="></head><body>${body}</body></html>`
);

describe('Finding the user\'s browser', () => {
  it('parses DevToolsActivePort files', () => {
    assert.deepStrictEqual(chromeAttach.parseDevToolsActivePort('9222\n/devtools/browser/abc-123\n'), { port: 9222, wsPath: '/devtools/browser/abc-123' });
    assert.deepStrictEqual(chromeAttach.parseDevToolsActivePort('9333'), { port: 9333, wsPath: '/devtools/browser' });
    assert.strictEqual(chromeAttach.parseDevToolsActivePort('nope'), null);
    assert.strictEqual(chromeAttach.parseDevToolsActivePort('70000\n/devtools/browser/x'), null);
    assert.strictEqual(chromeAttach.parseDevToolsActivePort('9222\n/../../evil'), null);
  });

  it('looks in Chrome, Edge and Brave profile folders and connects only to 127.0.0.1', () => {
    const home = path.join(os.tmpdir(), 'h');
    const files = {
      [path.join(home, 'AppData', 'Local', 'Microsoft', 'Edge', 'User Data', 'DevToolsActivePort')]: '9555\n/devtools/browser/e1'
    };
    const found = chromeAttach.findDebuggableBrowsers({
      platform: 'win32', home, env: {},
      readFile: file => { if (files[file]) return files[file]; throw new Error('ENOENT'); }
    });
    assert.strictEqual(found.length, 1);
    assert.strictEqual(found[0].id, 'msedge');
    assert.strictEqual(found[0].endpoint, 'ws://127.0.0.1:9555/devtools/browser/e1');
    const ids = chromeAttach.browserProfiles({ platform: 'darwin', home, env: {} }).map(p => p.id);
    assert.ok(ids.includes('chrome') && ids.includes('msedge') && ids.includes('brave'));
  });

  it('accepts only local endpoints', () => {
    assert.strictEqual(chromeAttach.normalizeCdpUrl('ws://127.0.0.1:9222/devtools/browser/x'), 'ws://127.0.0.1:9222/devtools/browser/x');
    assert.ok(chromeAttach.normalizeCdpUrl('http://localhost:9222'));
    assert.throws(() => chromeAttach.normalizeCdpUrl('ws://10.0.0.5:9222/devtools/browser/x'), /this computer/);
    assert.throws(() => chromeAttach.normalizeCdpUrl('file:///etc/passwd'), /ws:\/\/ or http:\/\//);
  });

  it('explains how to turn it on when no browser allows it', async () => {
    await assert.rejects(
      chromeAttach.attachToUserBrowser({ finder: () => [], cdpUrl: '' }),
      error => error.attachHint === true && /chrome:\/\/inspect\/#remote-debugging/.test(error.message)
    );
  });

  it('skips stale port files without hanging', async () => {
    const started = Date.now();
    await assert.rejects(
      chromeAttach.attachToUserBrowser({ finder: () => [{ name: 'Old Chrome', port: 1, endpoint: 'ws://127.0.0.1:1/devtools/browser/x' }] }),
      /Old Chrome: not running/
    );
    assert.ok(Date.now() - started < 3000);
  });

  it('browser mode defaults to auto and is validated', () => {
    assert.strictEqual(SmartExecutor.resolveBrowserMode(undefined, {}), 'auto');
    assert.strictEqual(SmartExecutor.resolveBrowserMode(undefined, { DANAVAM_BROWSER: 'launch' }), 'launch');
    assert.strictEqual(SmartExecutor.resolveBrowserMode('attach', { DANAVAM_BROWSER: 'launch' }), 'attach');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'danavam-mode-'));
    try {
      const ex = new SmartExecutor({ workingDir: dir, quiet: true });
      assert.throws(() => ex.updateConfig({ browserMode: 'tab' }), /browserMode must be/);
      assert.throws(() => ex.updateConfig({ cdpUrl: 'ws://example.com:9222/x' }), /this computer/);
      ex.updateConfig({ browserMode: 'launch' });
      assert.strictEqual(ex.getConfig().browserMode, 'launch');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('Working in a tab of the user\'s open browser', { skip: !chromium && 'Playwright Chromium not installed' }, () => {
  let proc;
  let profileDir;
  let workDir;
  let endpoint;
  let userBrowser; // the "user" looking at their own browser
  let userPage;
  let executor;
  const ctx = () => ({ sessionId: 'attach-test', workingDir: workDir });

  before(async () => {
    profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'danavam-userchrome-'));
    workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'danavam-attach-'));
    proc = spawn(chromium.executablePath(), [
      '--headless=new', '--no-sandbox', '--remote-debugging-port=0', `--user-data-dir=${profileDir}`,
      '--no-first-run', '--no-default-browser-check', 'about:blank'
    ], { stdio: 'ignore' });
    const portFile = path.join(profileDir, 'DevToolsActivePort');
    for (let i = 0; i < 400 && !fs.existsSync(portFile); i++) await new Promise(r => setTimeout(r, 100));
    const parsed = chromeAttach.parseDevToolsActivePort(fs.readFileSync(portFile, 'utf8'));
    endpoint = `ws://127.0.0.1:${parsed.port}${parsed.wsPath}`;

    userBrowser = await chromium.connectOverCDP(endpoint, { timeout: 90000 });
    userPage = userBrowser.contexts()[0].pages()[0] || await userBrowser.contexts()[0].newPage();
    await userPage.goto(page('My own tab', '<p>private</p>'), { waitUntil: 'load' });

    executor = new SmartExecutor({ workingDir: workDir, quiet: true, headless: false, browserMode: 'attach', cdpUrl: endpoint, enableFallback: false, tabRegistryFile: path.join(workDir, 'browser-tabs.json') });
  });

  after(async () => {
    if (executor) await executor.closeAllSessions().catch(() => {});
    if (userBrowser) await userBrowser.close().catch(() => {});
    if (proc) proc.kill();
    await new Promise(r => setTimeout(r, 300));
    for (const dir of [profileDir, workDir]) {
      try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* Chromium may still hold files */ }
    }
  });

  it('opens a new tab in the existing browser, not a new browser', async () => {
    const before = userBrowser.contexts()[0].pages().length;
    const result = await executor.execute('browser.navigate', { url: page('Danavam page', '<h1>Hello from Danavam</h1>') }, ctx());
    assert.strictEqual(result.title, 'Danavam page');
    assert.match(result.browser, /your browser/);
    const pages = userBrowser.contexts()[0].pages();
    assert.strictEqual(pages.length, before + 1);
    assert.ok(pages.includes(userPage), 'the user\'s tab is still there');
  });

  it('shows the Danavam tab icon, settled when the tool is done', async () => {
    const session = executor.sessions.get('attach-test');
    const info = await session.page.evaluate(() => {
      const ours = document.querySelector('link[data-danavam]');
      return {
        href: ours && ours.getAttribute('href'),
        last: document.head.lastElementChild === ours,
        parked: document.querySelectorAll('link[rel="danavam-parked-icon"]').length,
        busy: window.__danavamOverlay.isBusy()
      };
    });
    assert.match(info.href, /^data:image\/png;base64,/);
    assert.strictEqual(info.last, true);
    assert.strictEqual(info.parked, 1, 'the page\'s own icon is parked, not deleted');
    assert.strictEqual(info.busy, false);
  });

  it('spins the icon while busy and changes the frames', async () => {
    const session = executor.sessions.get('attach-test');
    const frames = await session.page.evaluate(async () => {
      window.__danavamOverlay.busy(true);
      const seen = new Set();
      for (let i = 0; i < 6; i++) {
        seen.add(document.querySelector('link[data-danavam]').getAttribute('href'));
        await new Promise(r => setTimeout(r, 130));
      }
      window.__danavamOverlay.busy(false);
      return seen.size;
    });
    assert.ok(frames > 2, `expected an animated icon, saw ${frames} frames`);
  });

  it('never puts the overlay on the user\'s own tabs', async () => {
    assert.strictEqual(await userPage.evaluate(() => !!window.__danavamOverlay), false);
    await userPage.reload({ waitUntil: 'load' });
    assert.strictEqual(await userPage.evaluate(() => !!window.__danavamOverlay), false);
    assert.strictEqual(await userPage.locator('danavam-overlay').count(), 0);
  });

  it('lists only Danavam\'s tabs', async () => {
    await executor.execute('browser.tabs', { action: 'new', url: page('Second') }, ctx());
    const { tabs } = await executor.execute('browser.tabs', { action: 'list' }, ctx());
    assert.deepStrictEqual(tabs.map(t => t.title), ['Danavam page', 'Second']);
    assert.ok(!tabs.some(t => t.title === 'My own tab'));
  });

  it('"close this tab" closes the current Danavam tab only', async () => {
    const result = await executor.execute('browser.tabs', { action: 'close' }, ctx());
    assert.strictEqual(result.tabsLeft, 1);
    assert.strictEqual(userPage.isClosed(), false);
    await assert.rejects(executor.execute('browser.tabs', { action: 'switch', index: 5 }, ctx()), /out of range/);
  });

  it('browser.close closes Danavam\'s tabs and leaves the browser and the user\'s tab open', async () => {
    const result = await executor.execute('browser.close', {}, ctx());
    assert.strictEqual(result.closedTabs, 1);
    assert.match(result.note, /stay open/);
    // A closing page can still be listed for a moment. Wait until only the
    // user's own tab is left, then read it.
    let pages = userBrowser.contexts()[0].pages();
    for (let i = 0; i < 50 && pages.length !== 1; i++) {
      await new Promise(resolve => setTimeout(resolve, 20));
      pages = userBrowser.contexts()[0].pages();
    }
    assert.strictEqual(pages.length, 1, 'only the user\'s tab should be left');
    const titles = await Promise.all(pages.map(p => p.title()));
    assert.deepStrictEqual(titles, ['My own tab']);
    assert.strictEqual(userBrowser.isConnected(), true);
  });

  it('releasing hands the tab back with its own icon', async () => {
    await executor.execute('browser.navigate', { url: page('Kept') }, ctx());
    const session = executor.sessions.get('attach-test');
    const kept = session.page;
    await executor.releaseSession('attach-test');
    assert.strictEqual(kept.isClosed(), false);
    const state = await kept.evaluate(() => ({
      overlay: document.querySelectorAll('danavam-overlay').length,
      ours: document.querySelectorAll('link[data-danavam]').length,
      icons: document.querySelectorAll('link[rel="icon"]').length
    }));
    assert.deepStrictEqual(state, { overlay: 0, ours: 0, icons: 1 });
    await kept.close();
  });

  it('reuses the tab when the same URL is opened again', async () => {
    const url = page('Same page');
    await executor.execute('browser.navigate', { url }, ctx());
    const before = userBrowser.contexts()[0].pages().length;
    const result = await executor.execute('browser.tabs', { action: 'new', url }, ctx());
    assert.strictEqual(result.reused, true);
    assert.strictEqual(result.reason, 'already-open');
    assert.strictEqual(userBrowser.contexts()[0].pages().length, before);
  });

  it('caps the number of tabs and reuses the current one at the limit', async () => {
    await executor.execute('browser.close', {}, ctx());
    const limit = 4;
    for (let i = 0; i < limit; i++) {
      await executor.execute('browser.tabs', { action: 'new', url: page('Tab ' + i) }, ctx());
    }
    const list = await executor.execute('browser.tabs', { action: 'list' }, ctx());
    assert.strictEqual(list.limit, limit);
    assert.strictEqual(list.tabs.length, limit);

    const extra = await executor.execute('browser.tabs', { action: 'new', url: page('Extra') }, ctx());
    assert.strictEqual(extra.reused, true);
    assert.strictEqual(extra.reason, 'tab-limit');
    const after = await executor.execute('browser.tabs', { action: 'list' }, ctx());
    assert.strictEqual(after.tabs.length, limit);
  });

  it('release keeps one tab and the next session reuses it', async () => {
    const before = userBrowser.contexts()[0].pages().length;
    await executor.releaseSession('attach-test');
    const keptPages = userBrowser.contexts()[0].pages();
    assert.strictEqual(keptPages.length, before - 3, 'extra Danavam tabs are closed');

    const keptCount = keptPages.length;
    await executor.execute('browser.navigate', { url: page('Reused by next session') }, { sessionId: 'attach-test-2', workingDir: workDir });
    assert.strictEqual(userBrowser.contexts()[0].pages().length, keptCount, 'no new tab is added');
    await executor.finishSession('attach-test-2');
  });

  it('a new executor reclaims the tab left by the previous run', async () => {
    await executor.execute('browser.navigate', { url: page('Before restart') }, ctx());
    await executor.releaseSession('attach-test');
    const before = userBrowser.contexts()[0].pages().length;

    const restarted = new SmartExecutor({
      workingDir: workDir,
      quiet: true,
      headless: false,
      browserMode: 'attach',
      cdpUrl: endpoint,
      enableFallback: false,
      tabRegistryFile: path.join(workDir, 'browser-tabs.json')
    });
    try {
      await restarted.execute('browser.navigate', { url: page('After restart') }, { sessionId: 'attach-test-2', workingDir: workDir });
      assert.strictEqual(userBrowser.contexts()[0].pages().length, before, 'the old Danavam tab is reused, not duplicated');
    } finally {
      await restarted.closeAllSessions().catch(() => {});
    }
  });
});
