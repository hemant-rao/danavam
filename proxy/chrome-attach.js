/**
 * Attach to the Chrome (or Edge / Brave) window the user already has open,
 * so Danavam works in a new tab there instead of in a separate browser.
 *
 * How it works: since Chrome 144 the user can turn on remote debugging for
 * their normal browser at chrome://inspect/#remote-debugging ("Allow remote
 * debugging for this browser instance"). Chrome then writes a
 * DevToolsActivePort file into its user-data folder, and asks the user to
 * Allow each new connection. Danavam reads that file and connects with
 * Playwright's connectOverCDP.
 *
 * Safety: Danavam only drives the tabs it opened itself (plus pop-ups those
 * tabs open). It never reads, changes or closes the user's other tabs, and
 * disconnecting never closes the user's browser.
 */

const fs = require('fs');
const net = require('net');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const SETTINGS_URL = 'chrome://inspect/#remote-debugging';

/** Browsers Danavam can attach to, in the order they are tried. */
function browserProfiles({ env = process.env, platform = process.platform, home = os.homedir() } = {}) {
  const local = env.LOCALAPPDATA || path.join(home, 'AppData', 'Local');
  const mac = (...parts) => path.join(home, 'Library', 'Application Support', ...parts);
  const linuxConfig = env.CHROME_CONFIG_HOME || env.XDG_CONFIG_HOME || path.join(home, '.config');
  const linux = (...parts) => path.join(linuxConfig, ...parts);
  const table = [
    { id: 'chrome', name: 'Google Chrome', win32: path.join(local, 'Google', 'Chrome', 'User Data'), darwin: mac('Google', 'Chrome'), linux: linux('google-chrome') },
    { id: 'msedge', name: 'Microsoft Edge', win32: path.join(local, 'Microsoft', 'Edge', 'User Data'), darwin: mac('Microsoft Edge'), linux: linux('microsoft-edge') },
    { id: 'brave', name: 'Brave', win32: path.join(local, 'BraveSoftware', 'Brave-Browser', 'User Data'), darwin: mac('BraveSoftware', 'Brave-Browser'), linux: linux('BraveSoftware', 'Brave-Browser') },
    { id: 'chrome-beta', name: 'Chrome Beta', win32: path.join(local, 'Google', 'Chrome Beta', 'User Data'), darwin: mac('Google', 'Chrome Beta'), linux: linux('google-chrome-beta') },
    { id: 'chrome-canary', name: 'Chrome Canary', win32: path.join(local, 'Google', 'Chrome SxS', 'User Data'), darwin: mac('Google', 'Chrome Canary'), linux: linux('google-chrome-canary') },
    { id: 'chromium', name: 'Chromium', win32: path.join(local, 'Chromium', 'User Data'), darwin: mac('Chromium'), linux: linux('chromium') }
  ];
  return table
    .filter(entry => entry[platform])
    .map(entry => ({ id: entry.id, name: entry.name, userDataDir: entry[platform] }));
}

/** Parse a DevToolsActivePort file: "<port>\n/devtools/browser/<id>". */
function parseDevToolsActivePort(contents) {
  const [portLine, pathLine] = String(contents || '').trim().split(/\r?\n/);
  const port = Number.parseInt(portLine, 10);
  if (!Number.isInteger(port) || port <= 0 || port > 65535) return null;
  const wsPath = (pathLine || '').trim();
  if (wsPath && !/^\/devtools\/browser\/[\w-]+$/.test(wsPath)) return null;
  return { port, wsPath: wsPath || '/devtools/browser' };
}

/**
 * Browsers that have remote debugging switched on, as connectable endpoints.
 * Only the loopback address is ever used.
 */
function findDebuggableBrowsers(options = {}) {
  const readFile = options.readFile || (file => fs.readFileSync(file, 'utf8'));
  const found = [];
  for (const profile of browserProfiles(options)) {
    const file = path.join(profile.userDataDir, 'DevToolsActivePort');
    let contents;
    try { contents = readFile(file); } catch { continue; }
    const parsed = parseDevToolsActivePort(contents);
    if (!parsed) continue;
    found.push({
      ...profile,
      file,
      port: parsed.port,
      endpoint: `ws://127.0.0.1:${parsed.port}${parsed.wsPath}`
    });
  }
  return found;
}

/**
 * A user-supplied endpoint (config `cdpUrl` or DANAVAM_CDP_URL). Only local
 * addresses are accepted: a remote browser would put the user's session in
 * someone else's hands.
 */
function normalizeCdpUrl(value) {
  if (typeof value !== 'string' || !value.trim()) return null;
  let url;
  try { url = new URL(value.trim()); } catch { throw new Error(`cdpUrl is not a valid URL: ${value}`); }
  if (!['ws:', 'http:'].includes(url.protocol)) throw new Error('cdpUrl must start with ws:// or http://');
  if (!['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)) {
    throw new Error('cdpUrl must point at this computer (127.0.0.1 or localhost)');
  }
  return url.href;
}

/** Is something listening on 127.0.0.1:port? (Skips stale port files fast.) */
function isPortOpen(port, timeoutMs = 700) {
  return new Promise(resolve => {
    const socket = net.connect({ host: '127.0.0.1', port });
    const done = open => { socket.destroy(); resolve(open); };
    socket.setTimeout(timeoutMs, () => done(false));
    socket.once('connect', () => done(true));
    socket.once('error', () => done(false));
  });
}

function hintText() {
  return 'To let Danavam work in the browser you already have open: go to ' + SETTINGS_URL +
    ' in Chrome (or Edge/Brave), turn on "Allow remote debugging for this browser instance",' +
    ' then click Allow when the browser asks. Run `danavam browser connect` to open that page.';
}

/**
 * Connect to the user's browser. Resolves { browser, context, target } or
 * throws an error whose message says how to turn the feature on.
 */
async function attachToUserBrowser({ playwright, cdpUrl, timeoutMs = 60000, log = () => {}, finder = findDebuggableBrowsers, portCheck = isPortOpen } = {}) {
  const pw = playwright || require('playwright');
  const candidates = [];
  const explicit = normalizeCdpUrl(cdpUrl || process.env.DANAVAM_CDP_URL || '');
  if (explicit) candidates.push({ id: 'custom', name: 'your browser', endpoint: explicit, port: Number(new URL(explicit).port) || 80 });
  else candidates.push(...finder());

  if (candidates.length === 0) {
    const error = new Error('No open browser has remote debugging turned on. ' + hintText());
    error.attachHint = true;
    throw error;
  }

  const failures = [];
  for (const target of candidates) {
    if (!(await portCheck(target.port))) {
      failures.push(`${target.name}: not running (port ${target.port} closed)`);
      continue;
    }
    log(`[Browser] 🔗 Connecting to ${target.name}. If it asks "Allow remote debugging?", click Allow.`);
    try {
      const browser = await pw.chromium.connectOverCDP(target.endpoint, { timeout: timeoutMs });
      const context = browser.contexts()[0];
      if (!context) {
        await browser.close().catch(() => {});
        failures.push(`${target.name}: no browser window`);
        continue;
      }
      return { browser, context, target };
    } catch (error) {
      failures.push(`${target.name}: ${String(error.message || error).split('\n')[0]}`);
    }
  }
  const error = new Error('Could not connect to your open browser (' + failures.join('; ') + '). ' + hintText());
  error.attachHint = true;
  throw error;
}

/** Where a browser's program lives, for opening the settings page. */
function findBrowserExecutable({ env = process.env, platform = process.platform, exists = fs.existsSync } = {}) {
  const candidates = [];
  if (platform === 'win32') {
    const roots = [env.PROGRAMFILES, env['PROGRAMFILES(X86)'], env.LOCALAPPDATA].filter(Boolean);
    for (const root of roots) {
      candidates.push(path.join(root, 'Google', 'Chrome', 'Application', 'chrome.exe'));
      candidates.push(path.join(root, 'Microsoft', 'Edge', 'Application', 'msedge.exe'));
      candidates.push(path.join(root, 'BraveSoftware', 'Brave-Browser', 'Application', 'brave.exe'));
    }
  } else if (platform === 'darwin') {
    candidates.push('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome');
    candidates.push('/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge');
    candidates.push('/Applications/Brave Browser.app/Contents/MacOS/Brave Browser');
  } else {
    for (const dir of ['/usr/bin', '/usr/local/bin', '/snap/bin']) {
      for (const name of ['google-chrome', 'google-chrome-stable', 'microsoft-edge', 'brave-browser', 'chromium', 'chromium-browser']) {
        candidates.push(path.join(dir, name));
      }
    }
  }
  return candidates.find(file => exists(file)) || null;
}

/**
 * Open chrome://inspect/#remote-debugging in the user's browser (a new tab
 * in the running window). chrome:// pages cannot be opened by a link, so
 * the URL is passed to the browser program itself.
 */
function openRemoteDebuggingSettings(options = {}) {
  const executable = options.executable || findBrowserExecutable(options);
  if (!executable) return { opened: false, url: SETTINGS_URL };
  const child = (options.spawn || spawn)(executable, [SETTINGS_URL], { detached: true, stdio: 'ignore', windowsHide: false });
  if (child && typeof child.unref === 'function') child.unref();
  if (child && typeof child.on === 'function') child.on('error', () => {});
  return { opened: true, url: SETTINGS_URL, executable };
}

module.exports = {
  SETTINGS_URL,
  browserProfiles,
  parseDevToolsActivePort,
  findDebuggableBrowsers,
  normalizeCdpUrl,
  isPortOpen,
  attachToUserBrowser,
  findBrowserExecutable,
  openRemoteDebuggingSettings,
  hintText
};
