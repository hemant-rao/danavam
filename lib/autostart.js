/**
 * Opt-in autostart for the Danavam proxy.
 *
 * Nothing here runs at install time: the user enables it explicitly with
 * `danavam autostart enable` (or answers "yes" during `danavam setup`).
 *
 * - Windows: a hidden-window VBScript in the user's Startup folder
 * - macOS:   a LaunchAgent (~/Library/LaunchAgents/com.danavam.proxy.plist)
 * - Linux:   a systemd user service (~/.config/systemd/user/danavam-proxy.service)
 *
 * Each entry runs `node <danavam>/bin/cli.js proxy run`, which loads the proxy
 * token and settings exactly like `danavam proxy start` does.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const CLI_SCRIPT = path.join(__dirname, '..', 'bin', 'cli.js');

function homeDir() {
  return os.homedir();
}

function windowsStartupDir() {
  const appData = process.env.APPDATA || path.join(homeDir(), 'AppData', 'Roaming');
  return path.join(appData, 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Startup');
}

function paths() {
  return {
    windowsScript: path.join(windowsStartupDir(), 'danavam-proxy.vbs'),
    // Created by danavam 1.0.0's postinstall; removed on enable/disable.
    windowsLegacyBat: path.join(windowsStartupDir(), 'danavam-proxy.bat'),
    macPlist: path.join(homeDir(), 'Library', 'LaunchAgents', 'com.danavam.proxy.plist'),
    linuxService: path.join(homeDir(), '.config', 'systemd', 'user', 'danavam-proxy.service')
  };
}

function xmlEscape(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function systemdQuote(value) {
  return '"' + String(value).replace(/\\/g, '\\\\').replace(/"/g, '\\"') + '"';
}

function removeLegacyWindowsBat() {
  const { windowsLegacyBat } = paths();
  try {
    if (fs.existsSync(windowsLegacyBat) && /Danavam Proxy/i.test(fs.readFileSync(windowsLegacyBat, 'utf8'))) {
      fs.unlinkSync(windowsLegacyBat);
      return true;
    }
  } catch { /* best-effort */ }
  return false;
}

function status() {
  const p = paths();
  if (process.platform === 'win32') {
    return {
      platform: 'windows',
      enabled: fs.existsSync(p.windowsScript),
      file: p.windowsScript,
      legacy: fs.existsSync(p.windowsLegacyBat) ? p.windowsLegacyBat : null
    };
  }
  if (process.platform === 'darwin') {
    return { platform: 'macos', enabled: fs.existsSync(p.macPlist), file: p.macPlist };
  }
  if (process.platform === 'linux') {
    return { platform: 'linux', enabled: fs.existsSync(p.linuxService), file: p.linuxService };
  }
  return { platform: process.platform, enabled: false, file: null, unsupported: true };
}

function enable() {
  const p = paths();
  const nodeExec = process.execPath;
  const logPath = path.join(homeDir(), '.danavam', 'proxy.log');
  fs.mkdirSync(path.dirname(logPath), { recursive: true });

  if (process.platform === 'win32') {
    removeLegacyWindowsBat();
    fs.mkdirSync(path.dirname(p.windowsScript), { recursive: true });
    // VBScript strings escape quotes by doubling them.
    const q = (s) => '""' + String(s).replace(/"/g, '""') + '""';
    const command = `${q(nodeExec)} ${q(CLI_SCRIPT)} proxy run`;
    const vbs = [
      "' Danavam Proxy autostart (created by `danavam autostart enable`)",
      "' Remove with: danavam autostart disable",
      'Set shell = CreateObject("WScript.Shell")',
      `shell.Run "${command}", 0, False`,
      ''
    ].join('\r\n');
    fs.writeFileSync(p.windowsScript, vbs);
    return { enabled: true, file: p.windowsScript };
  }

  if (process.platform === 'darwin') {
    fs.mkdirSync(path.dirname(p.macPlist), { recursive: true });
    const plist = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
    <key>Label</key>
    <string>com.danavam.proxy</string>
    <key>ProgramArguments</key>
    <array>
        <string>${xmlEscape(nodeExec)}</string>
        <string>${xmlEscape(CLI_SCRIPT)}</string>
        <string>proxy</string>
        <string>run</string>
    </array>
    <key>RunAtLoad</key>
    <true/>
    <key>KeepAlive</key>
    <dict>
        <key>SuccessfulExit</key>
        <false/>
    </dict>
    <key>StandardOutPath</key>
    <string>${xmlEscape(logPath)}</string>
    <key>StandardErrorPath</key>
    <string>${xmlEscape(logPath)}</string>
</dict>
</plist>
`;
    fs.writeFileSync(p.macPlist, plist);
    try { execFileSync('launchctl', ['load', p.macPlist], { stdio: 'ignore' }); } catch { /* loads at next login */ }
    return { enabled: true, file: p.macPlist };
  }

  if (process.platform === 'linux') {
    fs.mkdirSync(path.dirname(p.linuxService), { recursive: true });
    const service = `[Unit]
Description=Danavam Proxy
After=network-online.target

[Service]
Type=simple
ExecStart=${systemdQuote(nodeExec)} ${systemdQuote(CLI_SCRIPT)} proxy run
Restart=on-failure
RestartSec=5
StandardOutput=append:${logPath}
StandardError=append:${logPath}

[Install]
WantedBy=default.target
`;
    fs.writeFileSync(p.linuxService, service);
    try {
      execFileSync('systemctl', ['--user', 'daemon-reload'], { stdio: 'ignore' });
      execFileSync('systemctl', ['--user', 'enable', 'danavam-proxy'], { stdio: 'ignore' });
    } catch { /* systemd may be unavailable (WSL, containers) */ }
    return { enabled: true, file: p.linuxService };
  }

  throw new Error(`Autostart is not supported on ${process.platform}`);
}

function disable() {
  const p = paths();
  const removed = [];
  const remove = (file) => {
    try {
      if (fs.existsSync(file)) { fs.unlinkSync(file); removed.push(file); }
    } catch { /* best-effort */ }
  };

  if (process.platform === 'win32') {
    remove(p.windowsScript);
    if (removeLegacyWindowsBat()) removed.push(p.windowsLegacyBat);
  } else if (process.platform === 'darwin') {
    if (fs.existsSync(p.macPlist)) {
      try { execFileSync('launchctl', ['unload', p.macPlist], { stdio: 'ignore' }); } catch {}
    }
    remove(p.macPlist);
  } else if (process.platform === 'linux') {
    try {
      execFileSync('systemctl', ['--user', 'disable', 'danavam-proxy'], { stdio: 'ignore' });
    } catch {}
    remove(p.linuxService);
    try { execFileSync('systemctl', ['--user', 'daemon-reload'], { stdio: 'ignore' }); } catch {}
  }
  return { enabled: false, removed };
}

module.exports = { status, enable, disable, paths };
