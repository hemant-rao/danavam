/**
 * The documentation gate.
 *
 * AGENTS.md says a change is not done until the documentation is updated, and
 * `scripts/check-docs.js` enforces that. A check nobody tests is a check
 * nobody can trust, so this file proves it passes on the repository as it
 * stands and that it really fails when documentation falls behind.
 *
 * Every case runs against a throwaway copy of the repository's documentation,
 * never against the real files.
 *
 * Run with: node --test test/docs.test.js
 */

const { describe, it } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const SCRIPT = path.join(ROOT, 'scripts', 'check-docs.js');

// The script resolves the repository from its own location, so a sandbox run
// must use the sandbox's own copy of it.
function run(dir = ROOT) {
  const script = path.join(dir, 'scripts', 'check-docs.js');
  const result = spawnSync(process.execPath, [script], { cwd: dir, encoding: 'utf8' });
  return { code: result.status, out: `${result.stdout || ''}${result.stderr || ''}` };
}

/**
 * A copy of the repository with only what the check reads: the documentation,
 * the sources it scans for routes, and the folders it walks for the file map.
 */
function sandbox() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'danavam-docs-'));
  fs.mkdirSync(path.join(dir, 'scripts'));
  fs.copyFileSync(SCRIPT, path.join(dir, 'scripts', 'check-docs.js'));
  for (const file of ['README.md', 'CHANGELOG.md', 'MEMORY.md', 'AGENTS.md']) {
    fs.copyFileSync(path.join(ROOT, file), path.join(dir, file));
  }
  fs.mkdirSync(path.join(dir, 'docs'));
  fs.copyFileSync(path.join(ROOT, 'docs', 'AI-READING-MAP.md'), path.join(dir, 'docs', 'AI-READING-MAP.md'));
  for (const folder of ['lib', 'lib/center-ui', 'proxy', 'test', 'bin']) {
    fs.mkdirSync(path.join(dir, folder), { recursive: true });
  }
  // Only the files the route scan reads need real content.
  for (const name of ['jarvis-studio-server.js', 'command-center.js', 'jarvis-server.js']) {
    const from = path.join(ROOT, 'lib', name);
    if (fs.existsSync(from)) fs.copyFileSync(from, path.join(dir, 'lib', name));
  }
  // The map lists these, so the file-map rule is satisfied by their presence.
  fs.writeFileSync(path.join(dir, 'lib', 'center-ui', 'jarvis-ui.html'), '');
  fs.writeFileSync(path.join(dir, 'test', 'openjarvis.test.js'), '');
  return dir;
}

function edit(dir, file, change) {
  const target = path.join(dir, file);
  fs.writeFileSync(target, change(fs.readFileSync(target, 'utf8')));
}

describe('documentation gate', () => {
  it('passes on this repository', () => {
    const { code, out } = run();
    assert.strictEqual(code, 0, out);
    assert.match(out, /Documentation check passed/);
    assert.match(out, /routes and \d+ files are documented/);
  });

  it('fails when a route is missing from the README or the reading map', () => {
    const dir = sandbox();
    try {
      edit(dir, 'lib/jarvis-studio-server.js', text => text.replace(
        "pathname === '/jarvis/models'",
        "pathname === '/jarvis/brand-new-route'"));
      const { code, out } = run(dir);
      assert.strictEqual(code, 1);
      assert.match(out, /\/jarvis\/brand-new-route is not documented in README\.md/);
      assert.match(out, /\/jarvis\/brand-new-route is not in docs\/AI-READING-MAP\.md/);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('fails when a new source or test file is missing from the file map', () => {
    const dir = sandbox();
    try {
      fs.writeFileSync(path.join(dir, 'lib', 'brand-new-module.js'), '// new\n');
      fs.writeFileSync(path.join(dir, 'test', 'brand-new.test.js'), '// new\n');
      const { code, out } = run(dir);
      assert.strictEqual(code, 1);
      assert.match(out, /lib\/brand-new-module\.js is not in the file map/);
      assert.match(out, /test\/brand-new\.test\.js is not in the file map/);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('fails when MEMORY.md is behind the code, or has no dated line', () => {
    const dir = sandbox();
    try {
      // A source file changed "tomorrow" while MEMORY.md stayed where it is.
      const file = path.join(dir, 'lib', 'jarvis-studio-server.js');
      const ahead = new Date(Date.now() + 3 * 24 * 60 * 60 * 1000);
      fs.utimesSync(file, ahead, ahead);
      const stale = run(dir);
      assert.strictEqual(stale.code, 1);
      assert.match(stale.out, /MEMORY\.md's newest line is .* but code changed on /);

      const now = new Date();
      fs.utimesSync(file, now, now);
      edit(dir, 'MEMORY.md', () => '# Danavam memory\n\nNo log yet.\n');
      const undated = run(dir);
      assert.strictEqual(undated.code, 1);
      assert.match(undated.out, /MEMORY\.md has no dated line/);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('fails when a required documentation file is missing or empty', () => {
    const dir = sandbox();
    try {
      fs.writeFileSync(path.join(dir, 'CHANGELOG.md'), '   \n');
      const empty = run(dir);
      assert.strictEqual(empty.code, 1);
      assert.match(empty.out, /CHANGELOG\.md is missing or empty/);

      fs.rmSync(path.join(dir, 'docs', 'AI-READING-MAP.md'));
      const gone = run(dir);
      assert.strictEqual(gone.code, 1);
      assert.match(gone.out, /docs\/AI-READING-MAP\.md is missing or empty/);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('keeps the grandfathered list small and explained', () => {
    const source = fs.readFileSync(SCRIPT, 'utf8');
    const baseline = source.slice(source.indexOf('const BASELINE'), source.indexOf('const SKIP_MODULES'));
    const entries = [...baseline.matchAll(/\['([^']+)',\s*'([^']+)'\]/g)];
    assert.ok(entries.length > 0, 'the baseline should be explicit, not empty-by-accident');
    assert.ok(entries.length <= 5, `the baseline must shrink, not grow (it holds ${entries.length})`);
    for (const [, file, reason] of entries) {
      assert.ok(reason.trim().length > 10, `${file} needs a real reason, not "${reason}"`);
    }
  });
});
