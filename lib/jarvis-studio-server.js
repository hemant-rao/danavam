/**
 * Jarvis Studio server.
 *
 * Serves the voice + chat UI and a small local API on 127.0.0.1:
 *
 *   GET  /                      the studio UI
 *   GET  /health                process + engine status
 *   GET  /jarvis/status         provider, model, tool and platform info
 *   GET  /jarvis/models         the free-first model list
 *   GET  /jarvis/tools          every tool Jarvis can call
 *   GET  /jarvis/sessions       recent conversations
 *   POST /jarvis/session        create a conversation
 *   GET  /jarvis/session?id=    read one conversation
 *   DEL  /jarvis/session?id=    delete one conversation
 *   POST /jarvis/chat           run one turn; streams SSE events
 *   POST /jarvis/stop           stop the running turn
 *   POST /jarvis/approve        approve/deny a risky tool call
 *   GET  /jarvis/profile        what Jarvis calls the user
 *   POST /jarvis/profile        set or clear that name
 *   GET  /jarvis/memory         personal memory facts
 *   POST /jarvis/memory         add/forget a fact
 *   GET  /jarvis/audit          recent approval decisions, newest first
 *   GET  /jarvis/usage?days=N   totals plus an N-day trend (1-60, default 7)
 *   GET  /jarvis/events?id=     replay a running turn after a page reload
 *   POST /jarvis/compact        compact one conversation by hand
 *   POST /jarvis/approvals/clear  forget the per-tool allow list
 *   GET  /jarvis/voices         Edge neural voices, grouped by language
 *   POST /jarvis/tts            speak one answer with an Edge voice (MP3)
 *
 * Safety: loopback only, same-origin checks, JSON-only POST bodies, a body
 * size limit, and no directory traversal in static files. The dangerous
 * part (tools) stays behind Danavam's SmartExecutor guard and approvals.
 */

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const Module = require('module');
const { spawn } = require('child_process');
const { JarvisService } = require('./jarvis-agent');
const jarvisStore = require('./jarvis-store');
const edgeTts = require('./edge-tts');
const { getLogger } = require('./logger');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon'
};

const MAX_BODY_BYTES = 1024 * 1024;
// Memory actions that are handled by the same tool the model calls.
const MEMORY_TOOL_ACTIONS = ['edit', 'search', 'export', 'import', 'forgetAll'];
const STATIC_ROOT = path.join(__dirname, 'center-ui');
const PROJECT_ROOT = path.resolve(__dirname, '..');
// The Studio's own code. A change to a server module needs a restart; a
// change to a page asset only needs a reload, because static files are read
// fresh for every request.
const STUDIO_EXTRA_MODULES = ['lib/claude-chat.js', 'lib/edge-tts.js'];

// Walk the modules this server has loaded so shared code the Studio uses
// (llm, agent loop, approvals, executor, desktop bridge) also raises the
// restart notice when edited. Only lib/ and proxy/ source modules count.
// Called again on every build check, so a module first required later (for
// example lib/desktop/session.js on the first desktop task) joins the watch
// list too.
function studioModuleRelative(filename) {
  if (typeof filename !== 'string' || !path.isAbsolute(filename)) return null;
  const relative = path.relative(PROJECT_ROOT, filename).split(path.sep).join('/');
  if (!/^(lib|proxy)\/.+\.js$/.test(relative) || relative.startsWith('lib/center-ui/')) return null;
  return relative;
}

function requiredStudioModules() {
  const files = new Set();
  const seen = new Set();
  const visit = mod => {
    if (!mod || typeof mod.filename !== 'string' || seen.has(mod.filename)) return;
    seen.add(mod.filename);
    const relative = studioModuleRelative(mod.filename);
    if (relative) files.add(relative);
    for (const child of mod.children || []) visit(child);
  };
  visit(module);
  return [...files];
}

function studioModuleFiles(root) {
  const files = new Set([...STUDIO_EXTRA_MODULES, ...requiredStudioModules()]);
  try {
    for (const name of fs.readdirSync(path.join(root, 'lib'))) {
      if (/^jarvis-[A-Za-z0-9_-]+\.js$/.test(name)) files.add(`lib/${name}`);
    }
  } catch { /* a trimmed tree has no lib/ */ }
  return [...files].sort();
}

function studioUiFiles(root) {
  const files = new Set();
  try {
    for (const name of fs.readdirSync(path.join(root, 'lib', 'center-ui'))) {
      if (/^jarvis-studio\.[A-Za-z0-9._-]+$/.test(name)) files.add(`lib/center-ui/${name}`);
    }
  } catch { /* a trimmed tree has no center-ui/ */ }
  return [...files].sort();
}

function stampSources(root, files) {
  const entries = [];
  for (const file of files) {
    try {
      const stat = fs.statSync(path.join(root, file));
      if (!stat.isFile()) continue;
      const mtimeMs = stat.mtime.getTime();
      entries.push({ file, mtimeMs, modifiedAt: new Date(mtimeMs).toISOString() });
    } catch { /* a source file may be absent in a trimmed install */ }
  }
  let newest = null;
  for (const entry of entries) {
    if (!newest || entry.mtimeMs > newest.mtimeMs) newest = entry;
  }
  return { entries, newest };
}

function captureBuild(root) {
  const modules = stampSources(root, studioModuleFiles(root));
  const ui = stampSources(root, studioUiFiles(root));
  const all = [...modules.entries, ...ui.entries].sort((a, b) => b.mtimeMs - a.mtimeMs || a.file.localeCompare(b.file));
  return {
    root,
    time: all[0] ? all[0].modifiedAt : null,
    file: all[0] ? all[0].file : null,
    modules: new Map(modules.entries.map(entry => [entry.file, entry.mtimeMs]))
  };
}

// Captured when this module loads, so an edit made while the studio is running
// compares against the code the process is actually serving, not the disk.
const LOADED_BUILD = captureBuild(PROJECT_ROOT);

// Record a lazy module's mtime at the moment Node loads it, not at the next
// health check. An edit made in between is then still reported instead of
// being adopted as the code the process loaded.
function readSourceMtime(filename) {
  try {
    const stat = fs.statSync(filename);
    return stat.isFile() ? stat.mtime.getTime() : null;
  } catch { return null; }
}

const LOADED_MODULE_MTIMES = new Map();
// Build roots whose files are being watched. PROJECT_ROOT is always watched;
// a server with a fixture `sourceRoot` adds its own root while it is open, so
// the load-time map is keyed by resolved filename per build root.
const FIXTURE_BUILD_ROOTS = new Map();
// Load-time mtimes removed when a fixture root closes are kept briefly so a
// reopened root still compares against the code Node loaded, not an edit made
// while it was closed. The cache is bounded so many closed fixtures cannot
// grow it without limit.
const CLOSED_FIXTURE_MTIMES = new Map();
const MAX_CLOSED_FIXTURE_MTIMES = 16;
function rememberClosedFixtureMtimes(root, entries) {
  if (!entries.size) return;
  CLOSED_FIXTURE_MTIMES.delete(root);
  CLOSED_FIXTURE_MTIMES.set(root, entries);
  while (CLOSED_FIXTURE_MTIMES.size > MAX_CLOSED_FIXTURE_MTIMES) {
    const oldest = CLOSED_FIXTURE_MTIMES.keys().next().value;
    CLOSED_FIXTURE_MTIMES.delete(oldest);
  }
}
function restoreClosedFixtureMtimes(root) {
  const entries = CLOSED_FIXTURE_MTIMES.get(root);
  if (!entries) return;
  CLOSED_FIXTURE_MTIMES.delete(root);
  for (const [filename, mtime] of entries) {
    if (!LOADED_MODULE_MTIMES.has(filename)) LOADED_MODULE_MTIMES.set(filename, mtime);
  }
}
function pruneLoadedModules(root) {
  const prefix = root.endsWith(path.sep) ? root : root + path.sep;
  // Keep entries that the project root or another open fixture root still
  // watches, including when open fixture roots are nested under this one.
  const keep = [PROJECT_ROOT, ...FIXTURE_BUILD_ROOTS.keys()];
  const pruned = new Map();
  for (const [filename, mtime] of [...LOADED_MODULE_MTIMES]) {
    if (!filename.startsWith(prefix)) continue;
    if (keep.some(other => filename.startsWith(other.endsWith(path.sep) ? other : other + path.sep))) continue;
    LOADED_MODULE_MTIMES.delete(filename);
    pruned.set(filename, mtime);
  }
  rememberClosedFixtureMtimes(root, pruned);
}
function retainBuildRoot(root) {
  if (root === PROJECT_ROOT) return () => {};
  if (!FIXTURE_BUILD_ROOTS.get(root)) restoreClosedFixtureMtimes(root);
  FIXTURE_BUILD_ROOTS.set(root, (FIXTURE_BUILD_ROOTS.get(root) || 0) + 1);
  let released = false;
  return () => {
    if (released) return;
    released = true;
    const count = (FIXTURE_BUILD_ROOTS.get(root) || 0) - 1;
    if (count > 0) {
      FIXTURE_BUILD_ROOTS.set(root, count);
      return;
    }
    FIXTURE_BUILD_ROOTS.delete(root);
    pruneLoadedModules(root);
  };
}
function recordLoadedModule(filename, mtime) {
  if (!filename || mtime === null) return;
  LOADED_MODULE_MTIMES.set(filename, mtime);
}

const originalModuleLoad = Module._load;
Module._load = function trackLoadedStudioModule(request, parent, isMain) {
  // Project source is always required by a relative or absolute path, so
  // builtins and packages can skip the extra resolution.
  if (typeof request !== 'string' || (!request.startsWith('.') && !path.isAbsolute(request))) {
    return originalModuleLoad.apply(this, arguments);
  }
  let filename = null;
  try {
    filename = Module._resolveFilename(request, parent, isMain);
  } catch { /* let the real loader report the failure */ }
  const relative = filename ? studioModuleRelative(filename) : null;
  // Only a cache miss makes Node read the file again. A cached require must
  // not turn an edit on disk into the "loaded" mtime.
  const freshLoad = Boolean(relative && filename && !require.cache[filename]);
  // Read the mtime before Node reads and compiles the file, so an edit made
  // while or right after it loads is still seen as newer than the loaded code.
  const loaded = [];
  if (freshLoad) {
    for (const root of [PROJECT_ROOT, ...FIXTURE_BUILD_ROOTS.keys()]) {
      const target = path.resolve(root, relative);
      const mtime = readSourceMtime(target);
      if (mtime !== null) loaded.push([target, mtime]);
    }
  }
  const result = originalModuleLoad.apply(this, arguments);
  for (const [target, mtime] of loaded) recordLoadedModule(target, mtime);
  return result;
};

// A module first loaded after startup already holds the code on disk when we
// first see it. Take the mtime recorded at load time into the snapshot, so
// using a feature for the first time never looks like stale code; edits from
// then on do. A module loaded again after its cache entry was cleared gets its
// new load-time mtime here too, so freshly loaded code is not flagged.
function adoptLoadedModules(build) {
  for (const file of requiredStudioModules()) {
    const filename = path.resolve(build.root, file);
    const loadedAt = LOADED_MODULE_MTIMES.get(filename);
    if (loadedAt !== undefined) {
      if (build.modules.get(file) !== loadedAt) build.modules.set(file, loadedAt);
      continue;
    }
    if (build.modules.has(file)) continue;
    try {
      const stat = fs.statSync(filename);
      if (stat.isFile()) build.modules.set(file, stat.mtime.getTime());
    } catch { /* absent from a fixture or trimmed install */ }
  }
}

function buildInfo(build, startedAt = new Date().toISOString()) {
  adoptLoadedModules(build);
  const current = stampSources(build.root, studioModuleFiles(build.root));
  const changed = [];
  for (const entry of current.entries) {
    const loaded = build.modules.get(entry.file);
    if (loaded === undefined || entry.mtimeMs !== loaded) {
      changed.push({ file: entry.file, modifiedAt: entry.modifiedAt });
    }
  }
  const ui = stampSources(build.root, studioUiFiles(build.root));
  return {
    startedAt,
    time: build.time,
    file: build.file,
    restartRequired: changed.length > 0,
    changed,
    ui: {
      time: ui.newest ? ui.newest.modifiedAt : null,
      file: ui.newest ? ui.newest.file : null
    }
  };
}

function formatBuildLabel(build) {
  if (!build || !build.time) return 'unknown';
  const date = new Date(build.time);
  if (Number.isNaN(date.getTime())) return String(build.time);
  const pad = value => String(value).padStart(2, '0');
  const stamp = `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
  return build.file ? `${stamp} (${build.file})` : stamp;
}

function securityHeaders(res) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Content-Security-Policy',
    "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; " +
    "img-src 'self' data: blob:; connect-src 'self'; font-src 'self' data:; media-src 'self' blob: data:; " +
    "base-uri 'none'; form-action 'self'; frame-ancestors 'none'");
}

function json(res, status, data) {
  if (res.writableEnded) return;
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store'
  });
  res.end(body);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    let tooLarge = false;
    const chunks = [];
    req.on('data', chunk => {
      if (tooLarge) return;
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        tooLarge = true;
        chunks.length = 0;
        const error = new Error('Request body is too large');
        error.status = 413;
        reject(error);
        // Drain the rest instead of destroying the socket, so the client
        // actually receives the 413 answer.
        req.removeAllListeners('data');
        req.resume();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      if (!raw.trim()) return resolve({});
      try {
        const value = JSON.parse(raw);
        resolve(value && typeof value === 'object' ? value : {});
      } catch {
        const error = new Error('Invalid JSON');
        error.status = 400;
        reject(error);
      }
    });
    req.on('error', reject);
  });
}

function hostnameOf(value) {
  const text = String(value || '').trim();
  if (!text) return '';
  if (text.startsWith('[')) {
    const end = text.indexOf(']');
    return end > 0 ? text.slice(1, end).toLowerCase() : '';
  }
  return text.split(':')[0].toLowerCase();
}

/**
 * DNS-rebinding and cross-site protection: only answer when the browser was
 * asked for a loopback name, and (when an Origin is sent) when that Origin
 * matches the Host. A malicious page cannot send these headers.
 */
function isLoopbackHost(value) {
  return ['127.0.0.1', 'localhost', '::1'].includes(hostnameOf(value));
}

// GET routes that change something, and so need the same-origin check.
const STATEFUL_GETS = new Set(['/jarvis/events']);

function sameOrigin(req) {
  if (!isLoopbackHost(req.headers.host)) return false;
  const origin = req.headers.origin;
  if (!origin) return true; // CLI / curl
  const host = req.headers.host;
  return origin === `http://${host}` || origin === `https://${host}`;
}

function staticFile(req, res, pathname) {
  const name = pathname === '/' ? 'jarvis-studio.html' : pathname.replace(/^\/+/, '');
  // Only the studio's own files. No nested paths, no traversal.
  if (!/^[A-Za-z0-9._-]+$/.test(name) || name.startsWith('.')) {
    return json(res, 404, { error: 'Not found' });
  }
  const file = path.join(STATIC_ROOT, name);
  if (!file.startsWith(STATIC_ROOT + path.sep)) return json(res, 404, { error: 'Not found' });
  fs.readFile(file, (error, data) => {
    if (error) return json(res, error.code === 'ENOENT' ? 404 : 500, { error: error.code === 'ENOENT' ? 'Not found' : 'Server error' });
    const ext = path.extname(file).toLowerCase();
    res.writeHead(200, {
      'Content-Type': MIME[ext] || 'application/octet-stream',
      'Content-Length': data.length,
      'Cache-Control': 'no-store'
    });
    res.end(data);
  });
}

function createJarvisServer({ env = process.env, service = null, workdir = null, maxTurns = 12, approvalTimeoutMs = 30 * 60 * 1000, sourceRoot = PROJECT_ROOT } = {}) {
  const logger = getLogger({ logger: 'jarvis-studio' });
  const jarvis = service || new JarvisService({ env, workingDir: workdir, maxTurns, approvalTimeoutMs });
  const buildRoot = path.resolve(sourceRoot);
  const build = buildRoot === PROJECT_ROOT ? LOADED_BUILD : captureBuild(buildRoot);
  const startedAt = new Date().toISOString();
  const buildStatus = () => buildInfo(build, startedAt);

  const server = http.createServer(async (req, res) => {
    securityHeaders(res);
    if (!isLoopbackHost(req.headers.host)) {
      return json(res, 403, { error: 'Jarvis Studio only answers on localhost' });
    }
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PATCH, DELETE, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-Jarvis');

    if (req.method === 'OPTIONS') {
      res.writeHead(204);
      return res.end();
    }

    // A malformed Host (for example `localhost:abc`) passes the loopback-name
    // check but makes `new URL` throw. Catch it here: an uncaught throw in an
    // async request handler is an unhandled rejection and kills the studio.
    let parsed;
    try {
      parsed = new URL(req.url || '/', `http://${req.headers.host || '127.0.0.1'}`);
    } catch {
      return json(res, 400, { error: 'Invalid request URL' });
    }
    const pathname = parsed.pathname;

    if (pathname === '/health') {
      return json(res, 200, { status: 'ok', service: 'jarvis-studio', time: new Date().toISOString(), build: buildStatus() });
    }

    if (!pathname.startsWith('/jarvis/')) {
      if (req.method !== 'GET' && req.method !== 'HEAD') return json(res, 405, { error: 'Method not allowed' });
      return staticFile(req, res, pathname);
    }

    // GET /jarvis/events re-attaches a running turn, so it changes state and
    // needs the same-origin check too. Every other GET only reads.
    const changesState = req.method !== 'GET' && req.method !== 'HEAD';
    if ((changesState || STATEFUL_GETS.has(pathname)) && !sameOrigin(req)) {
      return json(res, 403, { error: 'Cross-origin request refused' });
    }
    if ((req.method === 'POST' || req.method === 'PATCH') && !/^application\/json\b/i.test(String(req.headers['content-type'] || ''))) {
      return json(res, 415, { error: 'Use Content-Type: application/json' });
    }

    try {
      if (req.method === 'GET' && pathname === '/jarvis/status') {
        logger.debug('GET /jarvis/status');
        return json(res, 200, { ...jarvis.status(), build: buildStatus(), memory: jarvis.memory().length, sessions: jarvis.listSessions().length });
      }

      if (req.method === 'GET' && pathname === '/jarvis/usage') {
        logger.debug('GET /jarvis/usage');
        const days = parsed.searchParams.get('days');
        return json(res, 200, jarvis.usage(days ? { days } : {}));
      }

      if (req.method === 'GET' && pathname === '/jarvis/events') {
        const id = parsed.searchParams.get('id') || parsed.searchParams.get('sessionId');
        if (!id) return json(res, 400, { error: 'id is required' });
        return json(res, 200, jarvis.events(id, { since: parsed.searchParams.get('since') || 0 }));
      }

      if (req.method === 'GET' && pathname === '/jarvis/models') {
        return json(res, 200, { models: jarvis.listModels(), auto: true });
      }

      if (req.method === 'GET' && pathname === '/jarvis/tools') {
        // Capability detection is async (Playwright/browser check). The route
        // must await it or an unavailable browser tool would look usable.
        return json(res, 200, { tools: await jarvis.toolsWithCapabilities() });
      }

      if (req.method === 'GET' && pathname === '/jarvis/sessions') {
        return json(res, 200, { sessions: jarvis.listSessions() });
      }

      if (req.method === 'GET' && pathname === '/jarvis/session') {
        const id = parsed.searchParams.get('id');
        if (!id) return json(res, 400, { error: 'id is required' });
        const session = jarvis.getSession(id);
        if (!session) return json(res, 404, { error: 'No such session' });
        return json(res, 200, { session });
      }

      if (req.method === 'POST' && pathname === '/jarvis/session') {
        const body = await readBody(req);
        const session = jarvis.createSession({
          workingDir: body.workingDir || undefined,
          autoApprove: body.autoApprove === true,
          model: body.model || null,
          allowWidening: body.allowWidening === true
        });
        logger.info('Session created', { sessionId: session.id, workingDir: session.workingDir });
        return json(res, 201, { session });
      }

      if (req.method === 'DELETE' && pathname === '/jarvis/session') {
        const id = parsed.searchParams.get('id');
        if (!id) return json(res, 400, { error: 'id is required' });
        const deleted = jarvis.deleteSession(id);
        logger.info('Session deleted', { sessionId: id, deleted });
        return json(res, deleted ? 200 : 404, { deleted });
      }

      if (req.method === 'PATCH' && pathname === '/jarvis/session') {
        const body = await readBody(req);
        const id = body.id;
        // Trim before the emptiness check: a whitespace-only title must not
        // pass and save an empty name over the old one.
        const title = typeof body.title === 'string' ? body.title.trim().slice(0, 200) : '';
        if (!id) return json(res, 400, { error: 'id is required' });
        if (!title) return json(res, 400, { error: 'title is required' });
        const updated = jarvis.renameSession(id, title);
        if (!updated) return json(res, 404, { error: 'No such session' });
        return json(res, 200, { session: updated });
      }

      if (req.method === 'GET' && pathname === '/jarvis/profile') {
        return json(res, 200, jarvis.profile());
      }

      if (req.method === 'POST' && pathname === '/jarvis/profile') {
        const body = await readBody(req);
        // `name: ""` with `asked: true` is "I would rather not say": the
        // question is marked as asked so it is never put again.
        try {
          const saved = jarvis.saveProfile({
            name: typeof body.name === 'string' ? body.name : null,
            asked: body.asked === true
          });
          return json(res, 200, saved);
        } catch (error) {
          return json(res, 400, { error: error.message || 'That name cannot be saved' });
        }
      }

      if (req.method === 'GET' && pathname === '/jarvis/memory') {
        return json(res, 200, { facts: jarvis.memory() });
      }

      if (req.method === 'POST' && pathname === '/jarvis/memory') {
        const body = await readBody(req);
        const action = String(body.action || 'add');
        if (action === 'add') {
          const fact = jarvis.remember(body.text);
          return json(res, 201, { fact, facts: jarvis.memory() });
        }
        if (action === 'forget') {
          const result = jarvis.forget({ id: body.id || null, text: body.text || null });
          return json(res, 200, { removed: result.removed, facts: result.facts });
        }
        if (action === 'list') return json(res, 200, { facts: jarvis.memory() });
        if (MEMORY_TOOL_ACTIONS.includes(action)) {
          // These run through the same tool the model uses. The call is
          // awaited: an unawaited promise answered `{}` and a rejection would
          // have taken the whole server down.
          try {
            const result = await jarvis.memoryAction(action, body);
            return json(res, 200, { ...result, facts: jarvis.memory() });
          } catch (error) {
            return json(res, 400, { error: error.message || 'Memory action failed' });
          }
        }
        return json(res, 400, { error: 'action must be add, list, forget, edit, search, export, import, or forgetAll' });
      }

      if (req.method === 'GET' && pathname === '/jarvis/audit') {
        const limit = parsed.searchParams.get('limit');
        const offset = parsed.searchParams.get('offset');
        const approved = parsed.searchParams.get('approved');
        const autoApproved = parsed.searchParams.get('autoApproved');
        const outcome = parsed.searchParams.get('outcome');
        const countOnly = parsed.searchParams.get('countOnly') === '1';
        const filter = {};
        if (approved === 'true') filter.approved = true;
        else if (approved === 'false') filter.approved = false;
        if (autoApproved === 'true') filter.autoApproved = true;
        else if (autoApproved === 'false') filter.autoApproved = false;
        // `outcome` is the panel filter: denied means a person refused, while
        // timeout, cancelled, cleared and changed keep their own values.
        // `settings` selects the clears and widenings together.
        if (outcome === 'approved') filter.outcome = 'approved';
        else if (outcome === 'denied') filter.outcome = 'denied';
        else if (outcome === 'timeout') filter.outcome = 'timeout';
        else if (outcome === 'cancelled') filter.outcome = 'cancelled';
        else if (outcome === 'cleared') filter.outcome = 'cleared';
        else if (outcome === 'changed') filter.outcome = 'changed';
        else if (outcome === 'settings') filter.outcome = 'settings';
        const { entries, total, matched } = jarvis.auditLog({ limit, offset, filter, countOnly });
        return json(res, 200, { entries, total, matched });
      }

      if (req.method === 'POST' && pathname === '/jarvis/chat') {
        const body = await readBody(req);
        logger.info('Chat request', { sessionId: body?.sessionId });
        return await streamChat(req, res, jarvis, body);
      }

      if (req.method === 'GET' && pathname === '/jarvis/voices') {
        // Never throws: offline it answers the built-in list with
        // `source: "builtin"`, so the settings panel still works.
        const result = await edgeTts.listVoices({ force: parsed.searchParams.get('refresh') === '1' });
        return json(res, 200, {
          voices: result.voices,
          source: result.source,
          defaultVoice: edgeTts.DEFAULT_VOICE,
          maxChars: edgeTts.MAX_TEXT_CHARS
        });
      }

      if (req.method === 'POST' && pathname === '/jarvis/tts') {
        const body = await readBody(req);
        const text = typeof body.text === 'string' ? body.text.trim() : '';
        if (!text) return json(res, 400, { error: 'text is required' });
        if (text.length > edgeTts.MAX_TEXT_CHARS) {
          return json(res, 413, { error: `text must be ${edgeTts.MAX_TEXT_CHARS} characters or fewer` });
        }
        // `lang` is what the page detected for this answer. When it asks for a
        // language rather than a voice, pick the best voice for it here.
        // Ignore a malformed voice name so it cannot reach the response header
        // or make the browser reject the reply.
        const requestedVoice = typeof body.voice === 'string' ? body.voice.trim() : '';
        let voice = edgeTts.isVoiceName(requestedVoice) ? requestedVoice : '';
        if (!voice && body.lang) {
          const { voices } = await edgeTts.listVoices();
          voice = edgeTts.pickVoice(voices, body.lang, { gender: body.gender || 'Male' }) || '';
        }
        try {
          // Edge drops a WebSocket now and then, and its one-time token can
          // expire between two answers. One retry turns most of those into a
          // normal answer instead of a flat browser voice.
          let audio;
          try {
            audio = await edgeTts.synthesize({
              text,
              voice: voice || edgeTts.DEFAULT_VOICE,
              rate: Number(body.rate) || 1,
              pitch: Number(body.pitch) || 0
            });
          } catch (first) {
            logger.debug('Edge voice failed once, retrying', { reason: first.message });
            audio = await edgeTts.synthesize({
              text,
              voice: voice || edgeTts.DEFAULT_VOICE,
              rate: Number(body.rate) || 1,
              pitch: Number(body.pitch) || 0
            });
          }
          logger.debug('Spoke with an Edge voice', { voice: voice || edgeTts.DEFAULT_VOICE, chars: text.length, bytes: audio.length });
          res.writeHead(200, {
            'Content-Type': 'audio/mpeg',
            'Content-Length': audio.length,
            'Cache-Control': 'no-store',
            'X-Jarvis-Voice': voice || edgeTts.DEFAULT_VOICE
          });
          return res.end(audio);
        } catch (error) {
          // The page falls back to the browser's own voice on 503, so this is
          // a normal outcome offline and is not logged as an error.
          logger.debug('Edge voice unavailable', { reason: error.message });
          return json(res, 503, {
            error: error.message || 'Edge voice is not available',
            code: 'edge_unavailable',
            retried: true,
            fallback: 'browser'
          });
        }
      }

      if (req.method === 'POST' && pathname === '/jarvis/compact') {
        const body = await readBody(req);
        if (!body.sessionId) return json(res, 400, { error: 'sessionId is required' });
        const result = jarvis.compact(body.sessionId);
        if (!result) return json(res, 404, { error: 'No such session' });
        logger.info('Context compacted', { sessionId: body.sessionId, before: result.before, after: result.after });
        return json(res, 200, result);
      }

      if (req.method === 'POST' && pathname === '/jarvis/approvals/clear') {
        const body = await readBody(req);
        if (!body.sessionId) return json(res, 400, { error: 'sessionId is required' });
        const result = jarvis.clearToolApprovals(body.sessionId);
        if (!result) return json(res, 404, { error: 'No such session' });
        logger.info('Per-tool approvals cleared', { sessionId: body.sessionId, cleared: result.cleared.length });
        return json(res, 200, result);
      }

      if (req.method === 'POST' && pathname === '/jarvis/stop') {
        const body = await readBody(req);
        logger.info('Stop request', { sessionId: body.sessionId });
        const stopped = jarvis.stop(body.sessionId);
        return json(res, 200, { stopped });
      }

      if (req.method === 'POST' && pathname === '/jarvis/approve') {
        const body = await readBody(req);
        if (!body.sessionId) return json(res, 400, { error: 'sessionId is required' });
        logger.info('Approval decision', { sessionId: body.sessionId, approvalId: body.id, approved: body.approved === true, always: body.always === true, alwaysTool: body.alwaysTool === true });
        const found = jarvis.decideApproval(body.sessionId, body.id, body.approved === true, {
          by: 'ui',
          note: body.note || '',
          always: body.always === true,
          alwaysTool: body.alwaysTool === true
        });
        if (!found) return json(res, 404, { ok: false });
        const session = body.sessionId ? jarvis.getSession(body.sessionId) : null;
        return json(res, 200, {
          ok: true,
          autoApprove: session ? session.autoApprove === true : false,
          autoApproveTools: session && Array.isArray(session.autoApproveTools) ? session.autoApproveTools : []
        });
      }

      return json(res, 404, { error: 'Not found' });
    } catch (error) {
      const status = error.status || 500;
      if (status >= 500) console.error('[Jarvis]', error.message);
      const payload = { error: error.message || 'Server error' };
      if (error.code) payload.code = error.code;
      if (error.workingDir) payload.workingDir = error.workingDir;
      return json(res, status, payload);
    }
  });

  const releaseBuildRoot = retainBuildRoot(buildRoot);
  server.once('close', releaseBuildRoot);
  server.jarvis = jarvis;
  server.buildInfo = buildStatus;
  return server;
}

async function streamChat(req, res, jarvis, body) {
  const sessionId = body?.sessionId;
  if (!sessionId) return json(res, 400, { error: 'sessionId is required' });

  // Refuse a wider workspace before the SSE stream starts, so the UI gets a
  // normal JSON 428 and can ask for confirmation.
  try {
    jarvis.workspaceGate(sessionId, body.workingDir, { allowWidening: body.allowWidening === true });
  } catch (error) {
    return json(res, error.status || 428, { error: error.message, code: error.code, workingDir: error.workingDir });
  }

  // Validate the message and the running flag before the SSE stream starts
  // too. Otherwise a 400 (empty or too long) or 409 (turn already running)
  // would be sent as a 200 stream, so the page kept its optimistic bubble and
  // lost the draft instead of restoring it.
  try {
    jarvis.validateChat({ sessionId, text: body.text, attachments: body.attachments });
  } catch (error) {
    return json(res, error.status || 400, { error: error.message || 'Invalid message' });
  }

  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no'
  });
  res.flushHeaders?.();

  const controller = new AbortController();
  // Tie this response to the turn it starts, so a late close from an older
  // stream cannot detach a newer turn on the same conversation.
  const turnToken = crypto.randomUUID();
  let closed = false;
  let doneSent = false;
  const heartbeat = setInterval(() => {
    if (!closed && !res.writableEnded) {
      try { res.write(': ping\n\n'); } catch { /* client gone */ }
    }
  }, 15000);
  if (heartbeat.unref) heartbeat.unref();

  const send = event => {
    if (closed || res.writableEnded) return;
    if (event && event.type === 'done') doneSent = true;
    try { res.write(`data: ${JSON.stringify(event)}\n\n`); } catch { closed = true; }
  };

  res.on('close', () => {
    closed = true;
    clearInterval(heartbeat);
    if (res.writableFinished) return;
    // A late close from an older stream must not touch the newer turn that
    // replaced it, either by arming a timer or by falling through to stop().
    if (typeof jarvis.isCurrentTurn === 'function' && !jarvis.isCurrentTurn(sessionId, turnToken)) return;
    // The page went away mid-turn. Do not kill the work straight away: a
    // reload can rejoin it through GET /jarvis/events. If nobody comes back
    // inside the grace period the service stops the turn itself.
    if (typeof jarvis.detach === 'function' && jarvis.detach(sessionId, undefined, turnToken)) return;
    controller.abort();
    try { jarvis.stop(sessionId); } catch { /* already stopped */ }
  });

  try {
    await jarvis.chat({
      sessionId,
      text: body.text,
      attachments: body.attachments,
      workingDir: body.workingDir,
      autoApprove: body.autoApprove === true,
      model: body.model || null,
      allowWidening: body.allowWidening === true,
      turnToken,
      onEvent: send,
      signal: controller.signal
    });
  } catch (error) {
    send({ type: 'error', message: error.message || 'Jarvis failed to answer' });
  } finally {
    clearInterval(heartbeat);
    // JarvisService.chat already ends its own stream with `done`. Send a
    // fallback only if it threw before that, so a client counts one end.
    if (!doneSent) send({ type: 'done' });
    if (!res.writableEnded) res.end();
  }
}

/**
 * Chrome or Edge, for an app window. A Chromium browser started with `--app=`
 * gives a window with no tab strip and no address bar, which is what an
 * always-listening assistant needs: speech recognition is a browser API, so the
 * page has to stay open, and a stray tab is closed by accident.
 *
 * Returns null when neither browser is found; the caller then opens a tab.
 */
function findChromium(env = process.env) {
  const candidates = [];
  if (process.platform === 'win32') {
    const roots = [env.LOCALAPPDATA, env['PROGRAMFILES'], env['PROGRAMFILES(X86)']].filter(Boolean);
    for (const root of roots) {
      candidates.push(path.join(root, 'Google', 'Chrome', 'Application', 'chrome.exe'));
      candidates.push(path.join(root, 'Microsoft', 'Edge', 'Application', 'msedge.exe'));
    }
  } else if (process.platform === 'darwin') {
    candidates.push('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome');
    candidates.push('/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge');
  } else {
    candidates.push('/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/microsoft-edge');
  }
  for (const candidate of candidates) {
    try {
      if (fs.existsSync(candidate)) return candidate;
    } catch { /* keep looking */ }
  }
  return null;
}

function openBrowser(url, { appWindow = false, env = process.env } = {}) {
  if (appWindow) {
    const browser = findChromium(env);
    if (browser) {
      try {
        const child = spawn(browser, [`--app=${url}`], { detached: true, stdio: 'ignore', windowsHide: true });
        // spawn reports a missing or unrunnable program through an async
        // 'error' event, which an EventEmitter throws when nobody listens:
        // without this a vanished browser would take the studio down.
        child.on('error', () => {});
        child.unref();
        return;
      } catch { /* fall through to a normal tab */ }
    }
  }
  try {
    let command;
    let args;
    if (process.platform === 'win32') {
      command = 'cmd';
      args = ['/c', 'start', '', url];
    } else if (process.platform === 'darwin') {
      command = 'open';
      args = [url];
    } else {
      command = 'xdg-open';
      args = [url];
    }
    const child = spawn(command, args, { detached: true, stdio: 'ignore', windowsHide: true });
    // A machine with no xdg-open (a minimal Linux install) answers with an
    // async ENOENT 'error' event, not a throw. Swallow it: opening a browser
    // is optional, and the URL was already printed.
    child.on('error', () => {});
    child.unref();
  } catch { /* opening a browser is optional */ }
}

/** How many ports after the asked-for one are tried before any free port. */
const PORT_SEARCH_RANGE = 20;

/** One listen attempt. Resolves with the port, or rejects with the error. */
function listenOnce(server, port, bindHost) {
  return new Promise((resolve, reject) => {
    const onError = error => {
      server.removeListener('listening', onListening);
      reject(error);
    };
    const onListening = () => {
      server.removeListener('error', onError);
      const address = server.address();
      resolve(typeof address === 'object' && address ? address.port : port);
    };
    server.once('error', onError);
    server.once('listening', onListening);
    server.listen(port, bindHost);
  });
}

/**
 * Start the studio.
 *
 * When the port is busy the next ports are tried, and then any free port, so
 * a second studio — or anything else holding 8084 — never stops the command.
 * Pass `autoPort: false` to insist on exactly one port. The resolved `port`
 * and `url` always name the port that was really taken.
 */
async function startJarvisServer({ port = 8084, host = '127.0.0.1', env = process.env, service = null, open = false, workdir = null, maxTurns = 12, approvalTimeoutMs = 30 * 60 * 1000, listen = false, autoPort = true, sourceRoot = null } = {}) {
  // This server controls the user's computer. It must never listen on a
  // public interface, whatever the caller asks for.
  const bindHost = ['127.0.0.1', '::1', 'localhost'].includes(String(host)) ? String(host) : '127.0.0.1';
  const server = createJarvisServer({ env, service, workdir, maxTurns, approvalTimeoutMs, sourceRoot: sourceRoot || undefined });
  const wanted = Number(port) || 0;
  // The ports to try, in order: the one that was asked for, the next few, then
  // 0, which lets the operating system pick any free port.
  const candidates = [wanted];
  if (autoPort && wanted > 0) {
    for (let step = 1; step <= PORT_SEARCH_RANGE; step++) {
      const next = wanted + step;
      if (next < 65536) candidates.push(next);
    }
    candidates.push(0);
  }

  let actualPort = null;
  let lastError = null;
  for (const candidate of candidates) {
    try {
      actualPort = await listenOnce(server, candidate, bindHost);
      lastError = null;
      break;
    } catch (error) {
      lastError = error;
      // Only a busy or forbidden port is worth another try; anything else
      // (a bad host, for example) is a real failure.
      if (error.code !== 'EADDRINUSE' && error.code !== 'EACCES') break;
    }
  }
  if (lastError) {
    server.jarvis?.stopAll?.();
    throw lastError;
  }

  const urlHost = bindHost === '::1' ? '[::1]' : bindHost;
  const url = `http://${urlHost}:${actualPort}/`;
  // `listen` asks the page to start hands-free by itself, in its own window,
  // so the assistant is awake the moment it opens.
  const openUrl = listen ? `${url}?handsfree=1` : url;
  if (open) openBrowser(openUrl, { appWindow: listen, env });
  // Port 0 means "any free port", so taking one is not a move.
  return { server, url, openUrl, port: actualPort, requestedPort: wanted, movedPort: wanted > 0 && actualPort !== wanted, jarvis: server.jarvis, build: server.buildInfo() };
}

if (require.main === module) {
  const port = Number.parseInt(process.env.JARVIS_PORT || '8084', 10);
  const open = String(process.env.JARVIS_OPEN || '1').toLowerCase() !== '0';
  // JARVIS_WORKDIR is documented, so honour it here too; without it the
  // workspace is the folder the server was started from.
  const workdir = process.env.JARVIS_WORKDIR ? path.resolve(process.env.JARVIS_WORKDIR) : null;
  const listen = String(process.env.JARVIS_LISTEN || '0').toLowerCase() === '1';
  startJarvisServer({ port: Number.isFinite(port) ? port : 8084, open, workdir, listen })
    .then(({ server, url, jarvis, movedPort, port: actualPort, build }) => {
      console.log('');
      console.log('  J.A.R.V.I.S.  ·  Danavam Studio');
      console.log('  ─────────────────────────────────────────────');
      console.log(`  UI:        ${url}`);
      console.log(`  Build:     ${formatBuildLabel(build)}`);
      if (movedPort) console.log(`  Port:      ${actualPort} (${port} was busy)`);
      console.log(`  Tools:     ${jarvis.tools().length}`);
      console.log(`  Models:    ${jarvis.listModels().length} configured (free models first)`);
      console.log(`  Workspace: ${jarvis.defaultWorkingDir}`);
      console.log('');
      console.log('  Say "Jarvis ..." or type. Ctrl+C stops the studio.');
      const close = () => {
        console.log('\n  Stopping Jarvis Studio…');
        jarvis.stopAll();
        // Let the event loop empty naturally; an immediate process.exit()
        // can trip a libuv assertion while Playwright handles are closing.
        server.close(() => { process.exitCode = 0; });
        if (typeof server.closeAllConnections === 'function') server.closeAllConnections();
      };
      process.once('SIGINT', close);
      process.once('SIGTERM', close);
    })
    .catch(error => {
      console.error(`[Jarvis] Could not start: ${error.message}`);
      if (error.code === 'EADDRINUSE') console.error('That port and the ports after it are all in use. Set JARVIS_PORT to a free port.');
      process.exit(1);
    });
}

module.exports = {
  createJarvisServer,
  startJarvisServer,
  openBrowser,
  findChromium,
  formatBuildLabel,
  _internal: {
    loadedModuleMtimes: () => new Map(LOADED_MODULE_MTIMES),
    fixtureBuildRoots: () => new Map(FIXTURE_BUILD_ROOTS)
  }
};
