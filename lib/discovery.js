/**
 * Project discovery (the Project Analyst's deterministic toolkit).
 *
 * Reads a project folder and reports what it is: languages, frameworks,
 * package manager, scripts, entry points, UI routes, API endpoints,
 * components, tests, environment files (names only — never values) and git
 * state. It also lists the validation and dev-server commands the project
 * itself declares; it never invents a command the project does not define.
 *
 * Bounded: at most `maxFiles` files are listed and only small source files
 * are scanned, so a huge repository costs the same as a small one.
 */

const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');

const IGNORE_DIRS = new Set([
  'node_modules', '.git', '.hg', '.svn', 'dist', 'build', 'out', '.next', '.nuxt', '.output', '.svelte-kit',
  'coverage', '.nyc_output', 'vendor', 'venv', '.venv', '__pycache__', '.pytest_cache', '.mypy_cache', '.ruff_cache',
  '.tox', 'target', 'obj', '.idea', '.vscode', '.cache', '.parcel-cache', '.turbo', 'storybook-static', '.angular',
  '.gradle', '.danavam', 'bower_components', 'jspm_packages', '.terraform', 'test-results', 'playwright-report'
]);

const LANGUAGES = {
  '.js': 'JavaScript', '.mjs': 'JavaScript', '.cjs': 'JavaScript', '.jsx': 'JavaScript',
  '.ts': 'TypeScript', '.tsx': 'TypeScript', '.mts': 'TypeScript', '.cts': 'TypeScript',
  '.vue': 'Vue', '.svelte': 'Svelte', '.py': 'Python', '.php': 'PHP', '.rb': 'Ruby', '.go': 'Go',
  '.rs': 'Rust', '.java': 'Java', '.kt': 'Kotlin', '.cs': 'C#', '.cpp': 'C++', '.cc': 'C++', '.c': 'C',
  '.h': 'C/C++', '.swift': 'Swift', '.dart': 'Dart', '.html': 'HTML', '.htm': 'HTML', '.css': 'CSS',
  '.scss': 'SCSS', '.sass': 'Sass', '.less': 'Less', '.sql': 'SQL', '.sh': 'Shell', '.ps1': 'PowerShell'
};

const SOURCE_EXT = new Set(['.js', '.mjs', '.cjs', '.jsx', '.ts', '.tsx', '.vue', '.svelte', '.py', '.php', '.rb', '.html', '.htm']);
const TEST_FILE = /(?:^|\/)(?:__tests__|tests?|spec|specs|e2e|cypress)\/|\.(?:test|spec)\.[cm]?[jt]sx?$|(?:^|\/)test_[^/]+\.py$|_test\.(?:py|go)$|Test\.php$/i;
const NPM_DEFAULT_TEST = /no test specified/i;

function walk(root, { maxFiles = 6000, maxDepth = 12 } = {}) {
  const files = [];
  let truncated = false;
  const visit = (dir, rel, depth) => {
    if (files.length >= maxFiles) { truncated = true; return; }
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (files.length >= maxFiles) { truncated = true; return; }
      const relPath = rel ? `${rel}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        if (IGNORE_DIRS.has(entry.name) || depth >= maxDepth) continue;
        // Python virtual environments under any name
        if (fs.existsSync(path.join(dir, entry.name, 'pyvenv.cfg'))) continue;
        visit(path.join(dir, entry.name), relPath, depth + 1);
      } else if (entry.isFile()) {
        files.push(relPath);
      }
    }
  };
  visit(root, '', 0);
  return { files, truncated };
}

function readText(file, maxBytes = 200 * 1024) {
  try {
    const stat = fs.statSync(file);
    if (!stat.isFile() || stat.size > maxBytes) return null;
    return fs.readFileSync(file, 'utf8');
  } catch {
    return null;
  }
}

function readJsonSafe(file) {
  const text = readText(file, 2 * 1024 * 1024);
  if (!text) return null;
  try { return JSON.parse(text.replace(/^﻿/, '')); } catch { return null; }
}

function majorVersion(range) {
  const match = /(\d+)/.exec(String(range || ''));
  return match ? Number(match[1]) : null;
}

function gitInfo(root, timeoutMs = 10000) {
  const run = (args) => new Promise(resolve => {
    execFile('git', args, { cwd: root, timeout: timeoutMs, windowsHide: true, maxBuffer: 4 * 1024 * 1024 }, (error, stdout) => {
      resolve(error ? null : String(stdout));
    });
  });
  return (async () => {
    const inside = await run(['rev-parse', '--is-inside-work-tree']);
    if (!inside || inside.trim() !== 'true') return { isRepo: false };
    const [status, head, top] = await Promise.all([
      run(['status', '--porcelain=v1', '-b', '--untracked-files=all']),
      run(['log', '-1', '--format=%h %s']),
      run(['rev-parse', '--show-toplevel'])
    ]);
    const lines = (status || '').split(/\r?\n/).filter(Boolean);
    const branchLine = lines[0] && lines[0].startsWith('## ') ? lines.shift().slice(3) : null;
    const changes = lines.map(line => {
      const code = line.slice(0, 2);
      let file = line.slice(3);
      if (file.includes(' -> ')) file = file.split(' -> ').pop();
      file = file.replace(/^"|"$/g, '');
      return { code: code.trim() || code, file };
    });
    return {
      isRepo: true,
      branch: branchLine ? branchLine.split('...')[0] : null,
      head: head ? head.trim() : null,
      root: top ? path.resolve(top.trim()) : null,
      changes: changes.slice(0, 500),
      changedCount: changes.length,
      clean: changes.length === 0
    };
  })();
}

function detectNode(root, files, pkg) {
  const deps = { ...(pkg.dependencies || {}), ...(pkg.devDependencies || {}), ...(pkg.peerDependencies || {}) };
  const has = name => Object.prototype.hasOwnProperty.call(deps, name);
  const frameworks = [];
  const add = (name, extra = {}) => frameworks.push({ name, ...extra });

  if (has('vue')) {
    const major = majorVersion(deps.vue);
    add(major === 2 ? 'Vue 2' : major === 3 ? 'Vue 3' : 'Vue', { version: deps.vue, kind: 'frontend' });
  }
  if (has('nuxt') || has('nuxt3')) add('Nuxt', { version: deps.nuxt || deps.nuxt3, kind: 'fullstack' });
  if (has('react')) add('React', { version: deps.react, kind: 'frontend' });
  if (has('next')) add('Next.js', { version: deps.next, kind: 'fullstack' });
  if (has('react-scripts')) add('Create React App', { kind: 'build' });
  if (has('@angular/core')) add('Angular', { version: deps['@angular/core'], kind: 'frontend' });
  if (has('svelte')) add(has('@sveltejs/kit') ? 'SvelteKit' : 'Svelte', { kind: 'frontend' });
  if (has('solid-js')) add('Solid', { kind: 'frontend' });
  if (has('express')) add('Express', { version: deps.express, kind: 'backend' });
  if (has('koa')) add('Koa', { kind: 'backend' });
  if (has('fastify')) add('Fastify', { kind: 'backend' });
  if (has('@nestjs/core')) add('NestJS', { kind: 'backend' });
  if (has('@hapi/hapi')) add('hapi', { kind: 'backend' });
  if (has('electron')) add('Electron', { kind: 'desktop' });
  if (has('vite')) add('Vite', { kind: 'build' });
  if (has('webpack')) add('webpack', { kind: 'build' });

  const scriptsText = JSON.stringify(pkg.scripts || {});
  const testFrameworks = ['jest', 'vitest', 'mocha', 'ava', 'tap', 'jasmine', 'karma', '@playwright/test', 'cypress', 'uvu']
    .filter(has)
    .concat(/node\s+--test/.test(scriptsText) ? ['node:test'] : []);
  const linters = ['eslint', 'prettier', 'typescript', 'stylelint', '@biomejs/biome', 'xo', 'standard'].filter(has);

  let packageManager = 'npm';
  if (typeof pkg.packageManager === 'string') packageManager = pkg.packageManager.split('@')[0];
  else if (files.includes('pnpm-lock.yaml')) packageManager = 'pnpm';
  else if (files.includes('yarn.lock')) packageManager = 'yarn';
  else if (files.includes('bun.lockb') || files.includes('bun.lock')) packageManager = 'bun';

  const lockfile = ['package-lock.json', 'pnpm-lock.yaml', 'yarn.lock', 'bun.lockb', 'bun.lock', 'npm-shrinkwrap.json'].find(f => files.includes(f)) || null;
  const entryPoints = [];
  if (typeof pkg.main === 'string') entryPoints.push(pkg.main);
  if (typeof pkg.module === 'string') entryPoints.push(pkg.module);
  if (typeof pkg.bin === 'string') entryPoints.push(pkg.bin);
  else if (pkg.bin && typeof pkg.bin === 'object') entryPoints.push(...Object.values(pkg.bin).filter(v => typeof v === 'string'));
  for (const candidate of ['src/main.js', 'src/main.ts', 'src/index.js', 'src/index.ts', 'src/index.jsx', 'src/index.tsx', 'src/main.jsx', 'src/main.tsx', 'server.js', 'app.js', 'index.js', 'src/app.js', 'src/server.js', 'src/app.ts', 'src/server.ts']) {
    if (files.includes(candidate) && !entryPoints.includes(candidate)) entryPoints.push(candidate);
  }

  return {
    name: pkg.name || null,
    version: pkg.version || null,
    frameworks,
    testFrameworks,
    linters,
    packageManager,
    lockfile,
    nodeModulesInstalled: null,
    scripts: pkg.scripts && typeof pkg.scripts === 'object' ? pkg.scripts : {},
    entryPoints,
    dependencies: Object.keys(pkg.dependencies || {}).slice(0, 200),
    devDependencies: Object.keys(pkg.devDependencies || {}).slice(0, 200)
  };
}

function detectPython(root, files) {
  const reqFiles = files.filter(f => /^(?:requirements[\w.-]*\.txt|pyproject\.toml|setup\.py|setup\.cfg|Pipfile)$/i.test(f));
  if (!reqFiles.length && !files.some(f => f.endsWith('.py'))) return null;
  const text = reqFiles.map(f => readText(path.join(root, f)) || '').join('\n').toLowerCase();
  const frameworks = [];
  if (/\bdjango\b/.test(text) || files.includes('manage.py')) frameworks.push({ name: 'Django', kind: 'fullstack' });
  if (/\bflask\b/.test(text)) frameworks.push({ name: 'Flask', kind: 'backend' });
  if (/\bfastapi\b/.test(text)) frameworks.push({ name: 'FastAPI', kind: 'backend' });
  const pytest = /\bpytest\b/.test(text) || files.includes('pytest.ini') || files.some(f => /(?:^|\/)conftest\.py$/.test(f)) || /\[tool\.pytest/.test(text);
  return {
    frameworks,
    requirementFiles: reqFiles,
    testFrameworks: pytest ? ['pytest'] : [],
    linters: [/\[tool\.ruff|\bruff\b/.test(text) || files.includes('ruff.toml') ? 'ruff' : null, /\[tool\.mypy|\bmypy\b/.test(text) || files.includes('mypy.ini') ? 'mypy' : null].filter(Boolean),
    entryPoints: ['manage.py', 'app.py', 'main.py', 'wsgi.py', 'asgi.py', 'run.py', 'src/app.py'].filter(f => files.includes(f))
  };
}

function detectPhp(root, files) {
  const composer = files.includes('composer.json') ? readJsonSafe(path.join(root, 'composer.json')) : null;
  const wordpress = files.includes('wp-config.php') || files.includes('wp-config-sample.php') || files.some(f => f.startsWith('wp-content/')) ||
    files.some(f => /(?:^|\/)style\.css$/.test(f) && /Theme Name:/i.test(readText(path.join(root, f), 20000) || '')) ||
    files.filter(f => f.endsWith('.php') && !f.includes('/')).some(f => /Plugin Name:/i.test(readText(path.join(root, f), 20000) || ''));
  if (!composer && !wordpress && !files.some(f => f.endsWith('.php'))) return null;
  const requires = { ...(composer?.require || {}), ...(composer?.['require-dev'] || {}) };
  const frameworks = [];
  if (wordpress) frameworks.push({ name: 'WordPress', kind: 'fullstack' });
  if (requires['laravel/framework']) frameworks.push({ name: 'Laravel', kind: 'fullstack' });
  if (Object.keys(requires).some(k => k.startsWith('symfony/'))) frameworks.push({ name: 'Symfony', kind: 'fullstack' });
  return {
    frameworks,
    composerScripts: composer?.scripts && typeof composer.scripts === 'object' ? composer.scripts : {},
    testFrameworks: requires['phpunit/phpunit'] || files.includes('phpunit.xml') || files.includes('phpunit.xml.dist') ? ['phpunit'] : [],
    entryPoints: ['index.php', 'public/index.php', 'artisan', 'wp-config.php'].filter(f => files.includes(f))
  };
}

const ROUTE_PATTERNS = [
  // Express / Koa router / Fastify / hapi style: app.get('/x', ...)
  { kind: 'endpoint', re: /\b(?:app|router|server|api|routes?)\.(get|post|put|patch|delete|all|options|head)\(\s*['"`](\/[^'"`]*)['"`]/g, method: 1, path: 2 },
  // Flask / FastAPI decorators
  { kind: 'endpoint', re: /@\w+\.route\(\s*['"]([^'"]+)['"](?:[^)]*methods\s*=\s*\[([^\]]*)\])?/g, path: 1, methods: 2 },
  { kind: 'endpoint', re: /@\w+\.(get|post|put|patch|delete)\(\s*['"]([^'"]+)['"]/g, method: 1, path: 2 },
  // Django urls.py
  { kind: 'endpoint', re: /\b(?:re_)?path\(\s*r?['"]([^'"]*)['"]/g, path: 1, files: /urls\.py$/ },
  // Laravel
  { kind: 'endpoint', re: /Route::(get|post|put|patch|delete|any)\(\s*['"]([^'"]+)['"]/g, method: 1, path: 2 },
  // Vue Router / Angular / React Router object routes: { path: '/x' }
  { kind: 'ui', re: /\bpath\s*:\s*['"`]([^'"`]*)['"`]/g, path: 1, files: /(?:^|\/)(?:router|routes|routing)(?:\/[^/]+|[^/]*)\.[jt]sx?$|app\.routes\.ts$/i },
  // React Router JSX: <Route path="/x"
  { kind: 'ui', re: /<Route\b[^>]*\bpath=["'{`]+([^"'}`]+)/g, path: 1 }
];

function findRoutes(root, files, { maxScan = 400 } = {}) {
  const ui = new Map();
  const endpoints = new Map();
  const sources = files.filter(f => SOURCE_EXT.has(path.extname(f).toLowerCase()) && !TEST_FILE.test(f)).slice(0, maxScan);
  for (const file of sources) {
    const text = readText(path.join(root, file), 150 * 1024);
    if (!text) continue;
    for (const pattern of ROUTE_PATTERNS) {
      if (pattern.files && !pattern.files.test(file)) continue;
      pattern.re.lastIndex = 0;
      let match;
      let count = 0;
      while ((match = pattern.re.exec(text)) && count++ < 100) {
        let routePath = match[pattern.path];
        if (routePath === undefined) continue;
        if (pattern.kind === 'ui') {
          if (routePath.length > 120 || /\s/.test(routePath)) continue;
          const key = routePath.startsWith('/') || routePath === '' || routePath === '*' ? (routePath || '/') : '/' + routePath;
          if (!ui.has(key)) ui.set(key, { path: key, file });
        } else {
          if (!routePath.startsWith('/') && !/urls\.py$/.test(file)) continue;
          if (/urls\.py$/.test(file)) routePath = '/' + routePath.replace(/^\^/, '').replace(/\$$/, '');
          const methods = pattern.method ? [match[pattern.method].toUpperCase()]
            : pattern.methods && match[pattern.methods] ? match[pattern.methods].replace(/['"\s]/g, '').toUpperCase().split(',').filter(Boolean)
              : ['ANY'];
          for (const method of methods) {
            const key = `${method} ${routePath}`;
            if (!endpoints.has(key)) endpoints.set(key, { method, path: routePath, file });
          }
        }
      }
    }
  }
  // File-system routes: Next.js pages/ and app/, static HTML pages, PHP pages
  for (const file of files) {
    let route = null;
    const next = /^(?:src\/)?pages\/(.+)\.(?:jsx?|tsx?|vue)$/.exec(file);
    const appRouter = /^(?:src\/)?app\/(.*)page\.(?:jsx?|tsx?)$/.exec(file);
    if (next && !/^api\//.test(next[1]) && !/^_/.test(path.basename(next[1]))) route = '/' + next[1].replace(/(?:^|\/)index$/, '');
    else if (appRouter) route = '/' + appRouter[1].replace(/\/$/, '');
    else if (/\.html?$/i.test(file) && !file.includes('/') && !/^(?:404|500)\.html?$/i.test(file)) route = file === 'index.html' ? '/' : '/' + file;
    if (route !== null && !ui.has(route)) ui.set(route, { path: route || '/', file });
  }
  return {
    ui: [...ui.values()].slice(0, 200),
    endpoints: [...endpoints.values()].slice(0, 300)
  };
}

function scriptCommand(packageManager, name) {
  if (name === 'test' && packageManager === 'npm') return 'npm test';
  if (packageManager === 'yarn') return `yarn ${name}`;
  if (packageManager === 'pnpm') return `pnpm run ${name}`;
  if (packageManager === 'bun') return `bun run ${name}`;
  return `npm run ${name}`;
}

/**
 * Validation commands the project itself declares, in the order they run:
 * lint → format check → typecheck → test → build (→ audit, optional).
 */
function validationCommands(discovery) {
  const out = [];
  const node = discovery.node;
  if (node) {
    const scripts = node.scripts;
    const first = names => names.find(n => typeof scripts[n] === 'string' && scripts[n].trim());
    const add = (id, kind, name, extra = {}) => {
      if (!name) return;
      out.push({ id, kind, command: scriptCommand(node.packageManager, name), source: `package.json scripts.${name}`, required: true, ...extra });
    };
    add('lint', 'lint', first(['lint', 'lint:check', 'eslint']));
    // Only check-only formatting scripts: "format" usually rewrites files.
    add('format', 'format', first(['format:check', 'prettier:check', 'check-format', 'fmt:check', 'lint:format']));
    add('typecheck', 'typecheck', first(['typecheck', 'type-check', 'check-types', 'tsc', 'types', 'check:types']));
    const test = first(['test', 'test:unit', 'unit']);
    if (test && !NPM_DEFAULT_TEST.test(scripts[test])) add('test', 'test', test);
    add('build', 'build', first(['build']));
    if (node.lockfile && ['npm', 'pnpm'].includes(node.packageManager)) {
      out.push({ id: 'audit', kind: 'audit', command: node.packageManager === 'pnpm' ? 'pnpm audit --prod' : 'npm audit --omit=dev', source: node.lockfile, required: false, network: true });
    }
  }
  const py = discovery.python;
  if (py) {
    if (py.linters.includes('ruff')) out.push({ id: 'py-lint', kind: 'lint', command: 'python -m ruff check .', source: 'ruff configuration', required: true });
    if (py.linters.includes('mypy')) out.push({ id: 'py-typecheck', kind: 'typecheck', command: 'python -m mypy .', source: 'mypy configuration', required: true });
    if (py.testFrameworks.includes('pytest')) out.push({ id: 'py-test', kind: 'test', command: 'python -m pytest -q', source: 'pytest configuration', required: true });
    else if (discovery.files.includes('manage.py')) out.push({ id: 'py-test', kind: 'test', command: 'python manage.py test', source: 'manage.py (Django)', required: true });
  }
  const php = discovery.php;
  if (php) {
    if (typeof php.composerScripts.test === 'string' || Array.isArray(php.composerScripts.test)) out.push({ id: 'php-test', kind: 'test', command: 'composer test', source: 'composer.json scripts.test', required: true });
    else if (php.testFrameworks.includes('phpunit') && discovery.files.includes('vendor/bin/phpunit')) out.push({ id: 'php-test', kind: 'test', command: 'vendor/bin/phpunit', source: 'phpunit.xml', required: true });
  }
  if (!out.some(c => c.kind === 'test') && discovery.makefileTargets.includes('test')) {
    out.push({ id: 'make-test', kind: 'test', command: 'make test', source: 'Makefile', required: true });
  }
  return out;
}

/** How to run the app for browser testing, if the project says. */
function devServerCommand(discovery) {
  const node = discovery.node;
  if (node) {
    for (const name of ['dev', 'start', 'serve', 'preview']) {
      const script = node.scripts[name];
      if (typeof script === 'string' && script.trim()) {
        return { command: scriptCommand(node.packageManager, name), source: `package.json scripts.${name}`, script };
      }
    }
  }
  if (discovery.python) {
    if (discovery.files.includes('manage.py')) return { command: 'python manage.py runserver 127.0.0.1:{PORT} --noreload', source: 'manage.py (Django)', portArg: true };
    if (discovery.frameworks.some(f => f.name === 'Flask') && discovery.files.includes('app.py')) {
      return { command: 'python -m flask --app app run --host 127.0.0.1 --port {PORT}', source: 'app.py (Flask)', portArg: true };
    }
  }
  if (discovery.static) return { command: null, source: 'static files (served by Danavam)', static: true };
  return null;
}

function relevantFiles(discovery, objective, limit = 30) {
  const stop = new Set(['the', 'and', 'for', 'with', 'that', 'this', 'make', 'add', 'fix', 'all', 'from', 'into', 'test', 'tests', 'should', 'please', 'every', 'when', 'then', 'also', 'into', 'verify', 'browser', 'improve', 'update', 'issues', 'issue', 'code', 'app', 'application', 'system']);
  const tokens = [...new Set(String(objective || '').toLowerCase().match(/[a-z][a-z0-9_-]{2,}/g) || [])].filter(t => !stop.has(t));
  if (!tokens.length) return [];
  const scored = [];
  for (const file of discovery.files) {
    const lower = file.toLowerCase();
    let score = 0;
    for (const t of tokens) {
      if (lower.includes(t)) score += path.basename(lower).includes(t) ? 3 : 1;
      if (t.endsWith('s') && lower.includes(t.slice(0, -1))) score += 1;
    }
    if (score > 0) scored.push({ file, score: score + (SOURCE_EXT.has(path.extname(lower)) ? 1 : 0) });
  }
  return scored.sort((a, b) => b.score - a.score || a.file.localeCompare(b.file)).slice(0, limit).map(s => s.file);
}

/**
 * Discover a project. Resolves a plain JSON-serialisable object.
 * C038: Parallel read-only discovery steps with a single writer.
 */
async function discoverProject(root, { maxFiles = 6000, git = true } = {}) {
  const dir = path.resolve(root);
  if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) throw new Error('Not a directory: ' + dir);
  const started = Date.now();
  const { files, truncated } = walk(dir, { maxFiles });

  const languageCounts = {};
  for (const f of files) {
    const lang = LANGUAGES[path.extname(f).toLowerCase()];
    if (lang) languageCounts[lang] = (languageCounts[lang] || 0) + 1;
  }
  const languages = Object.entries(languageCounts).sort((a, b) => b[1] - a[1]).map(([name, count]) => ({ name, files: count }));

  const pkg = files.includes('package.json') ? readJsonSafe(path.join(dir, 'package.json')) : null;

  // C038: Parallel read-only discovery steps
  // Define 'others' first since it's used after Promise.all
  const others = [];
  if (files.includes('go.mod')) others.push({ name: 'Go modules', kind: 'backend' });
  if (files.includes('Cargo.toml')) others.push({ name: 'Rust (Cargo)', kind: 'backend' });
  if (files.includes('pom.xml') || files.some(f => /(?:^|\/)build\.gradle(?:\.kts)?$/.test(f))) others.push({ name: 'JVM (Maven/Gradle)', kind: 'backend' });
  if (files.some(f => f.endsWith('.csproj'))) others.push({ name: '.NET', kind: 'backend' });

  const [node, python, php, routes, gitData] = await Promise.all([
    Promise.resolve(pkg ? detectNode(dir, files, pkg) : null),
    Promise.resolve(detectPython(dir, files)),
    Promise.resolve(detectPhp(dir, files)),
    Promise.resolve(findRoutes(dir, files)),
    Promise.resolve(git ? gitInfo(dir) : { isRepo: null })
  ]);

  if (node) node.nodeModulesInstalled = fs.existsSync(path.join(dir, 'node_modules'));
  if (files.includes('Gemfile')) others.push({ name: /rails/.test(readText(path.join(dir, 'Gemfile')) || '') ? 'Ruby on Rails' : 'Ruby', kind: 'backend' });

  const frameworks = [...(node?.frameworks || []), ...(python?.frameworks || []), ...(php?.frameworks || []), ...others];
  const isStatic = !node && !python?.frameworks.length && !php && files.some(f => /^index\.html?$/i.test(f));
  if (isStatic) frameworks.push({ name: 'Static HTML/CSS/JavaScript', kind: 'frontend' });

  const makefile = files.includes('Makefile') ? readText(path.join(dir, 'Makefile')) || '' : '';
  const makefileTargets = [...makefile.matchAll(/^([a-zA-Z][\w-]*):/gm)].map(m => m[1]).slice(0, 50);

  const tests = files.filter(f => TEST_FILE.test(f)).slice(0, 300);
  const components = files.filter(f => /\.(?:vue|svelte)$/.test(f) || /\.component\.ts$/.test(f) ||
    (/(?:^|\/)components?\//.test(f) && /\.[jt]sx?$/.test(f) && !TEST_FILE.test(f))).slice(0, 300);

  const envFiles = files.filter(f => /(?:^|\/)\.env(?:\.[\w.-]+)?$/.test(f));
  const envExample = envFiles.find(f => /\.env\.(?:example|sample|template|dist)$/.test(f));
  const envKeys = envExample
    ? [...(readText(path.join(dir, envExample), 64 * 1024) || '').matchAll(/^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=/gm)].map(m => m[1]).slice(0, 100)
    : [];

  const discovery = {
    root: dir,
    scannedAt: new Date().toISOString(),
    fileCount: files.length,
    truncated,
    files,
    languages,
    primaryLanguage: languages[0]?.name || null,
    frameworks,
    static: isStatic,
    node,
    python,
    php,
    makefileTargets,
    routes,  // C038: from parallel Promise.all
    components,
    tests,
    entryPoints: [...(node?.entryPoints || []), ...(python?.entryPoints || []), ...(php?.entryPoints || [])],
    env: { files: envFiles, exampleKeys: envKeys },
    git: gitData,  // C038: from parallel Promise.all
    durationMs: 0
  };
  discovery.commands = { validation: validationCommands(discovery), dev: devServerCommand(discovery) };
  discovery.durationMs = Date.now() - started;
  return discovery;
}

/** A compact text description for prompts (no file dumps). */
function describeProject(d, { maxFiles = 120 } = {}) {
  const lines = [];
  lines.push(`Root: ${d.root}`);
  lines.push(`Files: ${d.fileCount}${d.truncated ? '+ (listing truncated)' : ''}; languages: ${d.languages.slice(0, 6).map(l => `${l.name} (${l.files})`).join(', ') || 'none detected'}`);
  lines.push(`Frameworks: ${d.frameworks.map(f => f.name + (f.version ? ' ' + f.version : '')).join(', ') || 'none detected'}`);
  if (d.node) {
    lines.push(`Node package: ${d.node.name || '(unnamed)'}; package manager: ${d.node.packageManager}; node_modules installed: ${d.node.nodeModulesInstalled ? 'yes' : 'no'}`);
    lines.push(`Scripts: ${Object.entries(d.node.scripts).map(([k, v]) => `${k}=${String(v).slice(0, 80)}`).join(' | ') || 'none'}`);
    if (d.node.testFrameworks.length) lines.push(`Test frameworks: ${d.node.testFrameworks.join(', ')}`);
  }
  if (d.python) lines.push(`Python: ${d.python.requirementFiles.join(', ') || 'no requirement files'}; tests: ${d.python.testFrameworks.join(', ') || 'none detected'}`);
  if (d.php) lines.push(`PHP: ${d.php.frameworks.map(f => f.name).join(', ') || 'plain PHP'}`);
  if (d.entryPoints.length) lines.push(`Entry points: ${d.entryPoints.join(', ')}`);
  if (d.routes.ui.length) lines.push(`UI routes: ${d.routes.ui.slice(0, 30).map(r => r.path).join(', ')}`);
  if (d.routes.endpoints.length) lines.push(`API endpoints: ${d.routes.endpoints.slice(0, 40).map(r => `${r.method} ${r.path}`).join(', ')}`);
  if (d.components.length) lines.push(`Components (${d.components.length}): ${d.components.slice(0, 30).join(', ')}`);
  lines.push(`Tests (${d.tests.length}): ${d.tests.slice(0, 20).join(', ') || 'none found'}`);
  lines.push(`Validation commands: ${d.commands.validation.map(c => c.command).join(' ; ') || 'none declared by the project'}`);
  lines.push(`Dev server: ${d.commands.dev ? (d.commands.dev.command || d.commands.dev.source) : 'none declared'}`);
  if (d.env.files.length) lines.push(`Env files (values never read): ${d.env.files.join(', ')}${d.env.exampleKeys.length ? '; example keys: ' + d.env.exampleKeys.join(', ') : ''}`);
  if (d.git.isRepo) lines.push(`Git: branch ${d.git.branch || '?'}, HEAD ${d.git.head || '?'}, ${d.git.clean ? 'clean' : d.git.changedCount + ' uncommitted change(s): ' + d.git.changes.slice(0, 15).map(c => c.code + ' ' + c.file).join(', ')}`);
  else lines.push('Git: not a repository');
  const listed = d.files.slice(0, maxFiles);
  lines.push(`File list${d.files.length > listed.length ? ` (first ${listed.length})` : ''}:\n  ${listed.join('\n  ')}`);
  return lines.join('\n');
}

module.exports = { discoverProject, describeProject, validationCommands, devServerCommand, relevantFiles, walk, gitInfo, IGNORE_DIRS, TEST_FILE };
