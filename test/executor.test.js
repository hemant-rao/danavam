/**
 * Smart Executor behaviour tests
 * Run with: node --test test/executor.test.js
 */

const { describe, it, before, after } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const SmartExecutor = require('../proxy/smart-executor');

let sandboxDir;
let executor;

const EXPECTED_TOOLS = [
  'browser.navigate',
  'browser.click',
  'browser.type',
  'browser.extract',
  'browser.screenshot',
  'browser.wait',
  'browser.eval',
  'browser.content',
  'browser.hover',
  'browser.select',
  'browser.tabs',
  'browser.close',
  'browser.console',
  'browser.network',
  'browser.viewport',
  'system.exec',
  'system.process',
  'system.info',
  'system.read',
  'system.write',
  'system.edit',
  'system.list',
  'composite.search_and_click',
  'composite.fill_form',
  'composite.scrape',
  'composite.login'
];

before(() => {
  sandboxDir = fs.mkdtempSync(path.join(os.tmpdir(), 'danavam-executor-'));
  executor = new SmartExecutor({ workingDir: sandboxDir });
});

after(async () => {
  if (executor) {
    try { await executor.closeAllSessions(); } catch {}
  }
  try { fs.rmSync(sandboxDir, { recursive: true, force: true }); } catch {}
});

describe('Tool contract', () => {
  it('advertises the 26 documented tools (plus desktop.* only when Freefall is installed)', () => {
    const desktopTools = SmartExecutor.DESKTOP_ADAPTER
      ? ['desktop.observe', 'desktop.act', 'desktop.task', 'desktop.stop', 'desktop.status']
      : [];
    const names = executor.getFunctionDefinitions().map(tool => tool.name).sort();
    assert.deepStrictEqual(names, [...EXPECTED_TOOLS, ...desktopTools].sort());

    // Disabling (or deleting) Freefall leaves exactly the 26 base tools.
    const child = spawnSync(process.execPath, [
      '-e',
      "const SE=require('./proxy/smart-executor');process.stdout.write(JSON.stringify(SE.TOOL_DEFINITIONS.map(t=>t.name)))"
    ], {
      cwd: path.join(__dirname, '..'),
      env: { ...process.env, DANAVAM_FREEFALL_DISABLED: '1' },
      encoding: 'utf8'
    });
    assert.strictEqual(child.status, 0, child.stderr);
    assert.deepStrictEqual(JSON.parse(child.stdout).sort(), [...EXPECTED_TOOLS].sort());
  });

  it('keeps composite tool names intact', () => {
    const names = executor.getFunctionDefinitions().map(tool => tool.name);
    assert.ok(names.includes('composite.search_and_click'));
    assert.ok(names.includes('composite.fill_form'));
    assert.ok(!names.some(name => name.includes('search.and.click')));
  });

  it('gives every tool a description and parameters', () => {
    for (const tool of executor.getFunctionDefinitions()) {
      assert.ok(tool.description, `${tool.name} is missing a description`);
      assert.strictEqual(tool.parameters?.type, 'object', `${tool.name} has invalid parameters`);
    }
  });

  it('maps common LLM tool names to internal tools', () => {
    assert.strictEqual(executor._mapToolName('bash'), 'system.exec');
    assert.strictEqual(executor._mapToolName('shell'), 'system.exec');
    assert.strictEqual(executor._mapToolName('read'), 'system.read');
    assert.strictEqual(executor._mapToolName('write_file'), 'system.write');
    assert.strictEqual(executor._mapToolName('click'), 'browser.click');
    assert.strictEqual(executor._mapToolName('browser.navigate'), 'browser.navigate');
  });
});

describe('Shell execution', () => {
  it('runs a simple command in the configured working directory', async () => {
    const marker = `danavam-${Date.now()}`;
    const result = await executor._safeExec({ command: `echo ${marker}` });
    assert.match(result.stdout, new RegExp(marker));
    assert.strictEqual(result.exitCode, 0);
  });

  it('applies the working directory to shell commands', async () => {
    const result = await executor._safeExec({ command: 'pwd' });
    const output = result.stdout.toLowerCase();
    const expected = [sandboxDir, fs.realpathSync.native(sandboxDir)].map(p => p.toLowerCase());
    assert.ok(expected.some(p => output.includes(p)), `Expected ${sandboxDir} in: ${result.stdout}`);
  });

  it('rejects an empty command', async () => {
    await assert.rejects(() => executor._safeExec({ command: '' }), /command is required/);
    await assert.rejects(() => executor._safeExec({ command: 42 }), /command is required/);
  });

  it('returns output and exit code for a failing command instead of throwing', async () => {
    const result = await executor._safeExec({ command: `node -e "console.error(String.fromCharCode(98,111,111,109)); process.exit(3)"` });
    assert.strictEqual(result.exitCode, 3);
    assert.strictEqual(result.ok, false);
    assert.match(result.stderr, /boom/);
  });

  it('does not block the event loop while a command runs', async () => {
    let ticks = 0;
    const timer = setInterval(() => ticks++, 20);
    await executor._safeExec({ command: 'node -e "setTimeout(() => {}, 600)"' });
    clearInterval(timer);
    assert.ok(ticks >= 5, `event loop was blocked (ticks=${ticks})`);
  });

  it('describes the system with system.info', async () => {
    const info = await executor.execute('system.info', {}, { sessionId: 'executor-test' });
    assert.strictEqual(info.platform, process.platform);
    assert.strictEqual(info.workingDir, sandboxDir);
  });

  it('rejects unknown tools with a clear message', async () => {
    await assert.rejects(() => executor.execute('does.not_exist', {}), /Unknown tool/);
  });
});

describe('Unix → PowerShell translation', { skip: process.platform !== 'win32' }, () => {
  const cases = [
    ['ls', /^Get-ChildItem/],
    ['ls -la', /^Get-ChildItem -Force/],
    ['pwd', /^Get-Location$/],
    ['cat package.json', /^Get-Content package\.json$/],
    ['rm -rf ./dist', /^Remove-Item -Recurse -Force \.\/dist$/],
    ['mkdir -p app/logs', /^New-Item -ItemType Directory -Force -Path app\/logs$/],
    ['which node', /^\(Get-Command node\)\.Source$/],
    ['head -n 3 package.json', /^Get-Content package\.json -TotalCount 3$/],
    ['tail -n 2 package.json', /^Get-Content package\.json -Tail 2$/],
    ['echo a && echo b', /^echo a; if \(\$\?\) \{ echo b \}$/],
    ['ls && pwd', /^Get-ChildItem; if \(\$\?\) \{ Get-Location \}$/],
    ['echo a && echo b && echo c', /^echo a; if \(\$\?\) \{ echo b; if \(\$\?\) \{ echo c \} \}$/],
    ['node -e "a && b"', /^node -e "a && b"$/],
    ['grep "name" package.json', /^Select-String -Pattern "name" -Path package\.json$/]
  ];

  for (const [input, expected] of cases) {
    it(`translates: ${input}`, () => {
      assert.match(executor._translateUnixCommand(input), expected);
    });
  }

  it('leaves PowerShell and unknown commands untouched', () => {
    assert.strictEqual(executor._translateUnixCommand('Get-ChildItem'), 'Get-ChildItem');
    assert.strictEqual(executor._translateUnixCommand('node --version'), 'node --version');
  });
});

describe('File tool round-trip', () => {
  it('writes, lists and reads a file through public execution', async () => {
    const relative = 'nested/example.txt';
    const content = 'hello from danavam';

    const write = await executor.execute(
      'system.write',
      { path: relative, content },
      { sessionId: 'executor-test' }
    );
    assert.strictEqual(write.success, true);

    const list = await executor.execute(
      'system.list',
      { path: 'nested' },
      { sessionId: 'executor-test' }
    );
    assert.ok(list.files.some(entry => entry.name === 'example.txt' && entry.type === 'file'));

    const read = await executor.execute(
      'system.read',
      { path: relative },
      { sessionId: 'executor-test' }
    );
    // C056: Content from files is marked as untrusted
    assert.match(read.content, /^\[UNTRUSTED CONTENT/);
    assert.match(read.content, /hello from danavam/);
  });

  it('re-runs an identical call instead of reusing a stale result', async () => {
    const relative = 'cache-check.txt';
    await executor.execute('system.write', { path: relative, content: 'first value' }, { sessionId: 'cache-test' });
    const firstRead = await executor.execute('system.read', { path: relative }, { sessionId: 'cache-test' });
    assert.match(firstRead.content, /first value/);

    await executor.execute('system.write', { path: relative, content: 'second value' }, { sessionId: 'cache-test' });
    const secondRead = await executor.execute('system.read', { path: relative }, { sessionId: 'cache-test' });
    assert.match(secondRead.content, /second value/);
    assert.strictEqual(secondRead._duplicate, true);

    const command = `node -e "console.log(require('fs').readFileSync('${relative}','utf8').trim())"`;
    const firstExec = await executor.execute('system.exec', { command }, { sessionId: 'cache-test' });
    assert.match(firstExec.stdout, /second value/);
    await executor.execute('system.write', { path: relative, content: 'third value' }, { sessionId: 'cache-test' });
    const secondExec = await executor.execute('system.exec', { command }, { sessionId: 'cache-test' });
    assert.match(secondExec.stdout, /third value/);
  });
});

describe('Tool timeout timer', () => {
  // The per-tool timeout used to stay armed after the call settled, so every
  // tool call left a 60 s timer behind: a short command, and the self-test's
  // helper processes, could not exit for a minute after the work was done.
  it('clears the timeout once the call settles', async () => {
    const ex = new SmartExecutor({ workingDir: sandboxDir, quiet: true, logEvents: false, timeout: 60000 });
    ex.capabilities = { playwright: false, browsers: [], claudeCode: false, claudeCodeVersion: null };

    const before = process.getActiveResourcesInfo().filter(r => r === 'Timeout').length;
    await ex.execute('system.write', { path: 'timer.txt', content: 'x' }, { sessionId: 'timer' });
    await ex.execute('system.read', { path: 'timer.txt' }, { sessionId: 'timer' });
    const after = process.getActiveResourcesInfo().filter(r => r === 'Timeout').length;

    assert.ok(after <= before, `two calls left ${after - before} timer(s) armed`);
  });

  it('still times out a command that runs too long', async () => {
    const ex = new SmartExecutor({ workingDir: sandboxDir, quiet: true, logEvents: false, timeout: 500, enableFallback: false });
    ex.capabilities = { playwright: false, browsers: [], claudeCode: false, claudeCodeVersion: null };

    await assert.rejects(
      () => ex.execute('system.exec', { command: 'node -e "setTimeout(() => {}, 10000)"' }, { sessionId: 'timer' }),
      /timed out after 500ms/
    );
  });
});

describe('Security block logging', () => {
  // A refusal by the working-directory guard is the correct result, not a
  // fault. It used to print three lines (Strategy failed / Security block -
  // not retrying / All strategies failed) at WARN and ERROR, so a healthy
  // install — and the self-test, which probes the guard on purpose — looked
  // broken. It must now be one WARN line, and none at all with logEvents off.
  function capture(ex) {
    const lines = [];
    for (const level of ['_info', '_warn', '_error']) {
      const real = ex[level].bind(ex);
      ex[level] = (message, context) => { lines.push({ level, message }); real(message, context); };
    }
    return lines;
  }

  it('logs one warning for a blocked path and no error', async () => {
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'danavam-outside-'));
    fs.writeFileSync(path.join(outside, 'secret.txt'), 'outside');
    const ex = new SmartExecutor({ workingDir: sandboxDir, quiet: true });
    const lines = capture(ex);

    await assert.rejects(
      () => ex.execute('system.read', { path: path.join(outside, 'secret.txt') }, { sessionId: 'guard' }),
      /outside the working directory/
    );

    const errors = lines.filter(l => l.level === '_error');
    const warns = lines.filter(l => l.level === '_warn');
    assert.deepStrictEqual(errors, [], 'a working guard must not log an error');
    assert.strictEqual(warns.length, 1, `expected one warning, got ${JSON.stringify(warns)}`);
    assert.match(warns[0].message, /Blocked by the security guard/);
    fs.rmSync(outside, { recursive: true, force: true });
  });

  it('prints nothing on the console when logEvents is off (self-test mode)', () => {
    // The self-test probes the guard on purpose, so its executor must stay
    // silent. Checked in a child process with the console sink on, because
    // that is exactly what a user saw during `danavam setup`.
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'danavam-outside-'));
    const script = path.join(outside, 'probe.js');
    fs.writeFileSync(script, `
      const SmartExecutor = require(${JSON.stringify(path.join(__dirname, '..', 'proxy', 'smart-executor'))});
      const ex = new SmartExecutor({ workingDir: process.argv[2], quiet: true, logEvents: process.argv[3] === 'on' });
      // Skip the capability probe: this checks logging, not detection.
      ex.capabilities = { playwright: false, browsers: [], claudeCode: false, claudeCodeVersion: null };
      ex.execute('system.read', { path: process.argv[4] }, { sessionId: 'guard' }).catch(() => {});
    `);
    const env = { ...process.env, DANAVAM_LOG_CONSOLE: '1', DANAVAM_LOG_FILE: 'false' };
    const target = path.join(outside, 'secret.txt');
    fs.writeFileSync(target, 'outside');

    const silent = spawnSync(process.execPath, [script, sandboxDir, 'off', target], { env, encoding: 'utf8' });
    assert.strictEqual((silent.stdout + silent.stderr).trim(), '', `expected no output, got: ${silent.stdout}${silent.stderr}`);

    const loud = spawnSync(process.execPath, [script, sandboxDir, 'on', target], { env, encoding: 'utf8' });
    const output = loud.stdout + loud.stderr;
    assert.match(output, /Blocked by the security guard/);
    assert.ok(!/\[ERROR\]/.test(output), `a working guard must not log an error: ${output}`);

    fs.rmSync(outside, { recursive: true, force: true });
  });
});

describe('Capability detection', () => {
  it('skips the Claude Code probe in a browser-only scan and keeps it out of the full cache', async () => {
    const probe = new SmartExecutor({ workingDir: sandboxDir, quiet: true });
    const caps = await probe.detectBrowserCapabilities();

    // The browser-only scan never runs the Claude Code probe, so it reports
    // the default `false` even on a machine where Claude Code is installed.
    assert.strictEqual(caps.claudeCode, false);
    assert.strictEqual(caps.claudeCodeVersion, null);
    assert.strictEqual(typeof caps.playwright, 'boolean');
    // It must not be stored as the full capability set: routing would then
    // believe Claude Code is missing for the rest of the process.
    assert.strictEqual(probe.capabilities, null);
  });

  it('runs the browser-only scan once and shares an in-flight scan', async () => {
    const probe = new SmartExecutor({ workingDir: sandboxDir, quiet: true });
    const options = [];
    probe._detectCapabilities = async opts => {
      options.push(opts);
      return { playwright: true, browsers: ['chromium'], claudeCode: false };
    };

    const [first, second] = await Promise.all([
      probe.detectBrowserCapabilities(),
      probe.detectBrowserCapabilities()
    ]);
    const third = await probe.detectBrowserCapabilities();

    assert.strictEqual(options.length, 1, 'one scan for three callers');
    assert.deepStrictEqual(options[0], { browserOnly: true });
    assert.strictEqual(first, second);
    assert.strictEqual(third, first);
  });

  it('prefers the full capability set once it exists', async () => {
    const probe = new SmartExecutor({ workingDir: sandboxDir, quiet: true });
    const full = { playwright: true, browsers: ['chromium'], claudeCode: true, claudeCodeVersion: '9.9.9' };
    probe.capabilities = full;
    probe._detectCapabilities = async () => { throw new Error('should not scan again'); };

    assert.strictEqual(await probe.detectBrowserCapabilities(), full);
  });

  it('scans again when the cached answer says there is no browser', async () => {
    const probe = new SmartExecutor({ workingDir: sandboxDir, quiet: true });
    let scans = 0;
    probe._detectCapabilities = async () => {
      scans++;
      return { playwright: scans > 1, browsers: scans > 1 ? ['chromium'] : [], claudeCode: false };
    };

    const stale = await probe.detectCapabilities();
    assert.strictEqual(stale.playwright, false);

    // A browser installed after the startup scan must become visible.
    const fresh = await probe.refreshCapabilities();
    assert.strictEqual(fresh.playwright, true);
    assert.strictEqual(scans, 2);

    // …but not by re-probing on every single call.
    await probe.refreshCapabilities();
    assert.strictEqual(scans, 2, 'the re-probe is throttled');
  });

  it('reports what each tool family can really do', () => {
    const probe = new SmartExecutor({ workingDir: sandboxDir, quiet: true });

    const ready = probe.capabilityReport({
      playwright: true, playwrightVersion: '1.65.1', browsers: ['chromium'],
      desktop: { available: true, version: '0.3.0' }
    });
    assert.strictEqual(ready.browser.available, true);
    assert.match(ready.browser.detail, /1\.65\.1/);
    assert.strictEqual(ready.desktop.available, true);
    assert.strictEqual(ready.shell.available, true);

    // A gap has to name the fix, not just the fault.
    const gap = probe.capabilityReport({ playwright: false, playwrightVersion: '1.66.1', browsers: [], desktop: null });
    assert.strictEqual(gap.browser.available, false);
    assert.match(gap.browser.detail, /playwright install chromium/);
    assert.strictEqual(gap.desktop.available, false);
  });
});

describe('A browser tool never answers without a browser', () => {
  // Regression: `browser.navigate` used to fall back to the Claude Code CLI,
  // which has no browser of its own. It replied in prose ("there's no
  // browser.navigate tool in this session"), that prose was stored as a
  // successful tool result, and Jarvis then told the user it had no browser
  // for the rest of the conversation - hours after the browser was working.

  it('fails with the reason and the fix instead of delegating', async () => {
    const probe = new SmartExecutor({ workingDir: sandboxDir, quiet: true, requireApprovals: false });
    probe.capabilities = {
      playwright: false, playwrightVersion: '1.66.1', browsers: [], claudeCode: true,
      desktop: { available: true, version: '0.3.0' }
    };
    probe._lastCapabilityRefreshAt = Date.now();
    probe._detectCapabilities = async () => { throw new Error('should not scan again'); };
    probe._executeClaudeCode = async () => { throw new Error('Claude Code must not be asked to browse'); };

    await assert.rejects(
      () => probe.execute('browser.navigate', { url: 'https://example.com' }),
      error => {
        assert.strictEqual(error.capabilityGap, 'browser');
        assert.match(error.message, /needs a real browser/);
        assert.match(error.message, /playwright install chromium/);
        // The desktop tools are the way through while the browser is missing.
        assert.match(error.message, /desktop\.task/);
        return true;
      }
    );
  });

  it('keeps Claude Code out of the browser fallback chain', () => {
    const probe = new SmartExecutor({ workingDir: sandboxDir, quiet: true });
    const caps = { playwright: true, claudeCode: true };

    assert.deepStrictEqual(probe._buildFallbackChain('playwright', caps, 'browser.navigate', 'browser'), ['playwright']);
    assert.deepStrictEqual(probe._buildFallbackChain('playwright', caps, 'composite.scrape', 'composite'), ['playwright']);
    // Still honoured when a caller asks for it on purpose.
    assert.deepStrictEqual(probe._buildFallbackChain('claude', caps, 'browser.navigate', 'browser'), ['claude']);
  });

  it('treats prose from Claude Code as a failure, not a result', () => {
    const probe = new SmartExecutor({ workingDir: sandboxDir, quiet: true });

    const refusal = probe._claudeRefusal('browser.navigate', {
      output: "There's no `browser.navigate` tool in this session - I have no browser-automation tooling at all."
    });
    assert.match(refusal, /cannot run browser\.navigate/);

    // A real result passes through untouched…
    assert.strictEqual(probe._claudeRefusal('browser.navigate', { url: 'https://example.com', status: 200 }), null);
    // …and a non-browser tool is none of this check's business.
    assert.strictEqual(probe._claudeRefusal('system.exec', { output: 'hello' }), null);
  });
});
