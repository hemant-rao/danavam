/**
 * Finding the user's browser and choosing the visible browser executable
 * (proxy/chrome-attach.js, proxy/smart-executor.js).
 * Run with: node --test test/attach.test.js
 *
 * These are fast unit tests. The integration tests that start a throwaway
 * Chromium with remote debugging live in test/attach-slow.test.js.
 */

const { describe, it } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const chromeAttach = require('../proxy/chrome-attach');
const SmartExecutor = require('../proxy/smart-executor');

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
      assert.throws(() => ex.updateConfig({ browserExecutable: 'C:\\Windows\\System32\\cmd.exe' }), /browserExecutable must/);
      ex.updateConfig({ browserMode: 'launch' });
      assert.strictEqual(ex.getConfig().browserMode, 'launch');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('uses an installed Chromium for a visible launch, but never an arbitrary binary', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'danavam-exe-'));
    try {
      const chrome = path.join(dir, 'chrome.exe');
      fs.writeFileSync(chrome, '');
      assert.strictEqual(
        SmartExecutor.resolveBrowserExecutable(chrome, { headless: false }),
        chrome,
        'a real Chrome path is accepted'
      );

      const node = path.join(dir, 'node.exe');
      fs.writeFileSync(node, '');
      assert.strictEqual(
        SmartExecutor.resolveBrowserExecutable(node, { headless: true }),
        '',
        'a config file cannot point the browser at any executable'
      );
      assert.strictEqual(
        SmartExecutor.resolveBrowserExecutable('', { headless: true }),
        '',
        'headless runs keep Playwright\'s bundled browser'
      );
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
