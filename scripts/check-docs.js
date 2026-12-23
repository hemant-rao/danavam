#!/usr/bin/env node
/**
 * Documentation gate.
 *
 * AGENTS.md says a change is not finished until the documentation is
 * updated. This script turns that rule into a check, so "I will document it
 * later" fails instead of shipping.
 *
 * It checks the things that can be checked mechanically:
 *
 *   1. The documentation files exist and are not empty.
 *   2. Every HTTP route the servers answer is named in `README.md` and in
 *      `docs/AI-READING-MAP.md`.
 *   3. Every module in `lib/` and `proxy/` appears in the file map in
 *      `docs/AI-READING-MAP.md`.
 *   4. Every test file appears in the file map too.
 *   5. `MEMORY.md` has at least one dated line, and its newest line is not
 *      older than the newest file in `lib/`, `proxy/` or `bin/`.
 *
 * `BASELINE` holds the few files that were already undocumented when this
 * check was added, with the reason. Nothing may be added to it: a new file or
 * route must be documented in the same change.
 *
 * Run with: npm run check:docs
 */

const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const problems = [];
const notes = [];

function read(file) {
  try { return fs.readFileSync(path.join(ROOT, file), 'utf8'); } catch { return null; }
}

function listFiles(dir, filter = () => true) {
  try {
    return fs.readdirSync(path.join(ROOT, dir))
      .filter(name => filter(name))
      .sort();
  } catch {
    return [];
  }
}

// ── 1. the documentation files themselves ──────────────────────────────

const REQUIRED_DOCS = ['README.md', 'CHANGELOG.md', 'MEMORY.md', 'AGENTS.md', 'docs/AI-READING-MAP.md'];
const docs = {};
for (const file of REQUIRED_DOCS) {
  const text = read(file);
  if (!text || !text.trim()) {
    problems.push(`${file} is missing or empty. AGENTS.md requires it.`);
    continue;
  }
  docs[file] = text;
}
if (problems.length) finish();

const readme = docs['README.md'];
const map = docs['docs/AI-READING-MAP.md'];
const memory = docs['MEMORY.md'];

// ── 2. HTTP routes ─────────────────────────────────────────────────────

// Routes are written as string literals in the servers, for example
// `pathname === '/jarvis/usage'`.
const ROUTE_SOURCES = ['lib/jarvis-studio-server.js', 'lib/command-center.js', 'lib/jarvis-server.js'];
const routes = new Set();
for (const file of ROUTE_SOURCES) {
  const source = read(file);
  if (!source) continue;
  for (const match of source.matchAll(/pathname\s*===\s*'(\/[A-Za-z0-9/_-]+)'/g)) routes.add(match[1]);
  for (const match of source.matchAll(/pathname\.startsWith\('(\/[A-Za-z0-9/_-]+?)\/?'\)/g)) {
    // A prefix is a namespace, not a route; the concrete routes are listed above.
    notes.push(`namespace ${match[1]} in ${file}`);
  }
}
for (const route of [...routes].sort()) {
  if (!readme.includes(route)) problems.push(`Route ${route} is not documented in README.md.`);
  if (!map.includes(route)) problems.push(`Route ${route} is not in docs/AI-READING-MAP.md.`);
}

// ── 3 + 4. the file map ────────────────────────────────────────────────

/**
 * Known gaps from before this check existed. Each entry needs a reason and a
 * plan. Do not add to this list — document the file instead.
 */
const BASELINE = new Map([
  // The OpenJarvis bridge is a separate, in-progress feature. Its own change
  // documents these files; this check only guards everything else.
  ['lib/jarvis-server.js', 'OpenJarvis bridge server, documented by the OpenJarvis change'],
  ['lib/center-ui/jarvis-ui.html', 'OpenJarvis bridge page, documented by the OpenJarvis change'],
  ['test/openjarvis.test.js', 'OpenJarvis bridge tests, documented by the OpenJarvis change']
]);

const SKIP_MODULES = new Set([
  // Generated or vendored; not part of the hand-written map.
  '__pycache__'
]);
const modules = [
  ...listFiles('lib', name => name.endsWith('.js')).map(name => ({ file: name, dir: 'lib' })),
  ...listFiles('lib/center-ui', name => /\.(js|css|html)$/.test(name)).map(name => ({ file: name, dir: 'lib/center-ui' })),
  // Danavam's own desktop code (the Freefall adapter, its Python bridge and
  // the installer). The Freefall checkout it drives is a dependency and is
  // deliberately not scanned here.
  ...listFiles('lib/desktop', name => /\.(js|py)$/.test(name)).map(name => ({ file: name, dir: 'lib/desktop' })),
  ...listFiles('proxy', name => name.endsWith('.js')).map(name => ({ file: name, dir: 'proxy' })),
  ...listFiles('test', name => name.endsWith('.test.js')).map(name => ({ file: name, dir: 'test' }))
];
for (const item of modules) {
  if (SKIP_MODULES.has(item.file)) continue;
  const key = `${item.dir}/${item.file}`;
  if (map.includes(item.file)) continue;
  if (BASELINE.has(key)) {
    notes.push(`${key}: known gap (${BASELINE.get(key)})`);
    continue;
  }
  problems.push(`${key} is not in the file map in docs/AI-READING-MAP.md.`);
}

// CLI commands are deliberately not checked here: `bin/cli.js` uses the same
// `switch` shape for commands, sub-commands and sort keys, so no reliable rule
// separates them. The CLI contract is covered by `test/cli.test.js` instead.

// ── 5. MEMORY.md is current ────────────────────────────────────────────

const dates = [...memory.matchAll(/^- \[(\d{4}-\d{2}-\d{2})\]/gm)].map(match => match[1]);
if (!dates.length) {
  problems.push('MEMORY.md has no dated line. Every change must add one: `- [YYYY-MM-DD] what changed, why, where to look`.');
} else {
  const newestNote = dates.slice().sort().pop();
  let newestCode = null;
  for (const dir of ['lib', 'lib/center-ui', 'lib/desktop', 'proxy', 'bin']) {
    for (const name of listFiles(dir, file => /\.(js|css|html)$/.test(file))) {
      try {
        const when = fs.statSync(path.join(ROOT, dir, name)).mtime.toISOString().slice(0, 10);
        if (!newestCode || when > newestCode) newestCode = when;
      } catch { /* unreadable file */ }
    }
  }
  if (newestCode && newestCode > newestNote) {
    problems.push(
      `MEMORY.md's newest line is ${newestNote} but code changed on ${newestCode}. ` +
      'Add a dated line for the change (AGENTS.md, "update README and MEMORY after every change").');
  }
}

finish();

function finish() {
  if (!problems.length) {
    console.log(`Documentation check passed: ${routes.size || 0} routes and ${modules.length || 0} files are documented.`);
    for (const note of notes.filter(item => item.includes('known gap'))) console.log(`  note: ${note}`);
    process.exit(0);
  }
  console.error('Documentation check failed. A change is not done until the docs are updated (AGENTS.md).\n');
  for (const problem of problems) console.error(`  - ${problem}`);
  console.error('\nUpdate README.md, CHANGELOG.md, MEMORY.md and docs/AI-READING-MAP.md, then run `npm run check:docs` again.');
  process.exit(1);
}
