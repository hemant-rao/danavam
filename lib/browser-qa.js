/**
 * Real-browser QA of a web project (Playwright through the shared executor).
 *
 *  1. Start the app: the project's own dev/start script (or a built-in
 *     static server for plain HTML sites) on a free localhost port, as a
 *     background process tracked by the task (pid + start time).
 *  2. Wait until it answers (readiness from its output URL or the port).
 *  3. For each route: load it, record HTTP status, title, blank-page
 *     detection, console errors, page errors, failed / erroring requests,
 *     a desktop and a mobile screenshot, and horizontal overflow on mobile.
 *  4. Visual review only when a configured model accepts images; otherwise
 *     the report says plainly that visual verification was not performed.
 *  5. Stop the app and close the browser (also on failure or cancel).
 */

const fs = require('fs');
const http = require('http');
const net = require('net');
const path = require('path');
const { extractJson } = require('./agent-loop');

const URL_IN_OUTPUT = /https?:\/\/(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1?\])(?::\d{2,5})?(?:\/[^\s'"\x1b]*)?/i;

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

function httpProbe(url, timeoutMs = 3000) {
  return new Promise(resolve => {
    const req = http.get(url, { timeout: timeoutMs }, res => {
      res.resume();
      resolve(res.statusCode || 0);
    });
    req.on('timeout', () => { req.destroy(); resolve(0); });
    req.on('error', () => resolve(0));
  });
}

const TYPES = {
  '.html': 'text/html; charset=utf-8', '.htm': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.json': 'application/json',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif',
  '.webp': 'image/webp', '.ico': 'image/x-icon', '.woff': 'font/woff', '.woff2': 'font/woff2', '.txt': 'text/plain; charset=utf-8',
  '.map': 'application/json', '.wasm': 'application/wasm'
};

/** A read-only static file server for plain HTML projects (localhost only). */
function startStaticServer(root, port) {
  const base = fs.realpathSync(path.resolve(root));
  const server = http.createServer((req, res) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405); return res.end(); }
    let rel;
    try { rel = decodeURIComponent(new URL(req.url, 'http://x').pathname); } catch { res.writeHead(400); return res.end(); }
    let file = path.resolve(base, '.' + rel);
    const inside = p => { const r = path.relative(base, p); return r === '' || (!r.startsWith('..') && !path.isAbsolute(r)); };
    try {
      if (!inside(file)) throw new Error('outside');
      if (fs.statSync(file).isDirectory()) file = path.join(file, 'index.html');
      const real = fs.realpathSync(file);
      if (!inside(real) || /(?:^|[\\/])\.(?:git|env|danavam)(?:[\\/]|$)/i.test(path.relative(base, real))) throw new Error('hidden');
      const body = fs.readFileSync(real);
      res.writeHead(200, { 'Content-Type': TYPES[path.extname(real).toLowerCase()] || 'application/octet-stream', 'Cache-Control': 'no-store' });
      res.end(req.method === 'HEAD' ? undefined : body);
    } catch {
      res.writeHead(404, { 'Content-Type': 'text/plain' });
      res.end('Not found');
    }
  });
  return new Promise((resolve, reject) => {
    server.on('error', reject);
    server.listen(port, '127.0.0.1', () => resolve(server));
  });
}

/**
 * Start the app. Resolves { baseUrl, stop(), kind, processId?, pid?, output }.
 * Rejects with a readable error (and the server output) if it never answers.
 */
async function startApp({ executor, discovery, task, sessionId, workingDir, readyTimeoutMs = 120000, isCancelled = () => false }) {
  const dev = discovery.commands.dev;
  if (!dev) throw Object.assign(new Error('The project declares no way to start it (no dev/start/serve script).'), { qaSkip: true });
  const port = await freePort();

  if (dev.static) {
    const server = await startStaticServer(workingDir, port);
    const baseUrl = `http://127.0.0.1:${port}`;
    task?.event('app_started', { kind: 'static', baseUrl }, { message: `Serving static files at ${baseUrl}` });
    return { kind: 'static', baseUrl, output: '', stop: () => new Promise(r => server.close(() => r())) };
  }

  const command = dev.command.replace(/\{PORT\}/g, String(port));
  const env = { PORT: String(port), HOST: '127.0.0.1', HOSTNAME: '127.0.0.1', BROWSER: 'none', CI: '1', FORCE_COLOR: '0', NO_COLOR: '1' };
  const started = await executor.execute('system.exec', { command, background: true }, { sessionId, workingDir, agent: 'browser-qa', taskId: task?.id, env });
  const id = started.id;
  let output = `${started.stdout || ''}${started.stderr || ''}`;
  const stop = async () => {
    try { await executor.execute('system.process', { action: 'kill', id }, { sessionId, workingDir }); } catch { /* already gone */ }
  };
  task?.event('app_starting', { command, port, processId: id, pid: started.pid }, { message: `Starting the app: ${command}` });

  const deadline = Date.now() + readyTimeoutMs;
  let candidate = null;
  while (Date.now() < deadline) {
    if (isCancelled()) { await stop(); throw Object.assign(new Error('Task cancelled'), { cancelled: true }); }
    const status = await executor.execute('system.process', { action: 'output', id, waitMs: 700 }, { sessionId, workingDir });
    output += `${status.stdout || ''}${status.stderr || ''}`;
    if (!status.running) {
      const error = new Error(`The app exited (code ${status.exitCode}) before it was ready.`);
      error.output = output.slice(-6000);
      throw error;
    }
    const match = URL_IN_OUTPUT.exec(output.replace(/\x1b\[[0-9;]*m/g, ''));
    if (match) candidate = match[0].replace('0.0.0.0', '127.0.0.1').replace(/\/+$/, '');
    const urls = [candidate, `http://127.0.0.1:${port}`].filter(Boolean);
    for (const url of urls) {
      const code = await httpProbe(url);
      if (code > 0) {
        const origin = new URL(url);
        const baseUrl = `${origin.protocol}//${origin.host}${origin.pathname === '/' ? '' : origin.pathname}`;
        task?.event('app_started', { kind: 'command', baseUrl, processId: id, pid: started.pid, probeStatus: code }, { message: `App is answering at ${baseUrl}` });
        return { kind: 'command', baseUrl, processId: id, pid: started.pid, output, stop };
      }
    }
  }
  await stop();
  const error = new Error(`The app did not answer within ${Math.round(readyTimeoutMs / 1000)} s.`);
  error.output = output.slice(-6000);
  throw error;
}

/** Routes worth loading: the plan's checks first, then simple discovered UI routes. */
function pickRoutes(discovery, plan, max = 8) {
  const out = [];
  const add = (p, expect = null, source = 'discovered') => {
    if (typeof p !== 'string') return;
    let route = p.trim() || '/';
    if (!route.startsWith('/')) route = '/' + route;
    if (/[:*[\]{}()]/.test(route) || route.length > 200) return;
    if (!out.some(r => r.path === route)) out.push({ path: route, expect, source });
  };
  add('/', null, 'default');
  for (const check of plan?.browserChecks || []) add(check.path, check.expect || null, 'plan');
  for (const r of discovery.routes?.ui || []) add(r.path);
  return out.slice(0, max);
}

const isError = m => m.type === 'error' || m.type === 'pageerror';
const IGNORABLE_REQUEST = /\/favicon\.ico(?:$|\?)|\/__vite_ping|\/sockjs-node|hot-update|\/_next\/webpack-hmr|\/@vite\/client/i;

/**
 * Load every route and collect evidence. Resolves the QA report object.
 */
async function checkRoutes({ executor, task, sessionId, baseUrl, routes, screenshotDir, isCancelled = () => false }) {
  const ctx = { sessionId, agent: 'browser-qa', taskId: task?.id };
  const shotCtx = { ...ctx, workingDir: screenshotDir };
  const results = [];
  await executor.execute('browser.viewport', { device: 'desktop' }, ctx).catch(() => {});
  for (const [index, route] of routes.entries()) {
    if (isCancelled()) break;
    const url = new URL(route.path.replace(/^\//, ''), baseUrl.replace(/\/?$/, '/')).href;
    const entry = { path: route.path, url, expect: route.expect, status: null, title: null, blank: null, consoleErrors: [], warnings: [], failedRequests: [], overflowMobile: null, screenshots: {}, error: null };
    try {
      await executor.execute('browser.console', { clear: true, limit: 1 }, ctx).catch(() => {});
      await executor.execute('browser.network', { clear: true, limit: 1 }, ctx).catch(() => {});
      const nav = await executor.execute('browser.navigate', { url, waitUntil: 'load', timeout: 45000 }, ctx);
      entry.status = nav.status;
      entry.title = nav.title;
      await executor.execute('browser.wait', { for: 'navigation', state: 'networkidle', timeout: 8000 }, ctx).catch(() => {});
      const content = await executor.execute('browser.content', { maxChars: 4000 }, ctx);
      const visible = String(content.text || '').replace(/\s+/g, ' ').trim();
      entry.textSample = visible.slice(0, 300);
      entry.blank = visible.length < 20 && !(content.inputs || []).length && !(content.links || []).length;
      const desktop = await executor.execute('browser.screenshot', { path: `route-${index + 1}-desktop.png`, fullPage: true }, shotCtx);
      entry.screenshots.desktop = desktop.path;
      const mobile = await executor.execute('browser.viewport', { device: 'mobile' }, ctx);
      entry.overflowMobile = mobile.horizontalOverflow;
      const mshot = await executor.execute('browser.screenshot', { path: `route-${index + 1}-mobile.png`, fullPage: false }, shotCtx);
      entry.screenshots.mobile = mshot.path;
      await executor.execute('browser.viewport', { device: 'desktop' }, ctx);
      const consoleLog = await executor.execute('browser.console', { level: 'warning', limit: 50, clear: true }, ctx);
      // "Failed to load resource" console lines duplicate the network log.
      entry.consoleErrors = consoleLog.messages.filter(m => isError(m) && !/^Failed to load resource/i.test(m.text)).map(m => `${m.type}: ${m.text}${m.source ? ' (' + m.source + ')' : ''}`).slice(0, 20);
      entry.warnings = consoleLog.messages.filter(m => m.type === 'warning').map(m => m.text).slice(0, 10);
      const network = await executor.execute('browser.network', { filter: 'failed', limit: 50, clear: true }, ctx);
      entry.failedRequests = network.requests.map(r => `${r.method} ${r.url} → ${r.kind === 'failed' ? r.error : r.status}`).slice(0, 20);
      entry.requestDetails = network.requests.slice(0, 20);
    } catch (error) {
      entry.error = error.message;
    }
    const realFailures = (entry.requestDetails || []).filter(r => !IGNORABLE_REQUEST.test(r.url));
    delete entry.requestDetails;
    entry.issues = [];
    if (entry.error) entry.issues.push({ severity: 'high', text: `Could not load ${route.path}: ${entry.error}` });
    if (entry.status && entry.status >= 400) entry.issues.push({ severity: 'high', text: `${route.path} answered HTTP ${entry.status}` });
    if (entry.blank) entry.issues.push({ severity: 'high', text: `${route.path} rendered a blank page` });
    for (const e of entry.consoleErrors) entry.issues.push({ severity: 'high', text: `Console error on ${route.path}: ${e}` });
    for (const r of realFailures) {
      // A page or API call that fails breaks the app; a missing asset is a defect.
      const api = r.resourceType === 'xhr' || r.resourceType === 'fetch';
      const severe = r.resourceType === 'document' || (api && (r.kind === 'failed' || r.status >= 500));
      entry.issues.push({ severity: severe ? 'high' : 'medium', text: `${api ? 'API call' : 'Request'} failed on ${route.path}: ${r.method} ${r.url} → ${r.kind === 'failed' ? r.error : r.status}` });
    }
    if (entry.overflowMobile) entry.issues.push({ severity: 'medium', text: `${route.path} overflows horizontally on a 390px-wide phone` });
    entry.passed = !entry.issues.some(i => i.severity === 'high');
    results.push(entry);
    task?.event('qa_route', { path: route.path, status: entry.status, passed: entry.passed, issues: entry.issues.map(i => i.text).slice(0, 10) }, { agent: 'browser-qa', level: entry.passed ? 'info' : 'warn', message: `${entry.passed ? '✔' : '✖'} ${route.path}${entry.issues.length ? ' — ' + entry.issues[0].text : ''}` });
  }
  return results;
}

/** Visual review of screenshots, only with a model that accepts images. */
async function visualReview({ router, candidates, routes, objective, signal, task, maxImages = 4 }) {
  const shots = [];
  for (const r of routes) {
    if (r.screenshots.desktop) shots.push({ route: r.path, view: 'desktop', file: r.screenshots.desktop, expect: r.expect });
    if (r.screenshots.mobile) shots.push({ route: r.path, view: 'mobile', file: r.screenshots.mobile, expect: r.expect });
  }
  if (!shots.length) return { performed: false, reason: 'No screenshots were taken.' };
  const reviews = [];
  for (const shot of shots.slice(0, maxImages)) {
    const prompt = `This is a ${shot.view} screenshot of the route ${shot.route} of a web app.` +
      (shot.expect ? ` Expected: ${shot.expect}.` : '') +
      ` The current objective was: ${String(objective).slice(0, 500)}\n` +
      'List visible defects only (broken layout, overlapping or cut-off elements, unreadable text, missing images, error messages, empty areas that should have content). ' +
      'Answer with ONE JSON object: {"looksBroken": boolean, "issues": [{"severity": "high"|"medium"|"low", "description": string}], "description": string}.';
    const result = await router.analyzeImage({ candidates, image: shot.file, prompt, signal, onEvent: e => task?.event(e.type, e, { agent: 'browser-qa', level: e.type === 'llm_error' ? 'warn' : 'info' }) });
    if (!result.performed) {
      task?.event('qa_visual', { performed: false, reason: result.reason }, { agent: 'browser-qa', level: 'warn', message: 'Visual verification was not performed: ' + result.reason });
      return { performed: false, reason: result.reason };
    }
    const json = extractJson(result.text) || {};
    reviews.push({ ...shot, model: `${result.provider}:${result.model}`, looksBroken: json.looksBroken === true, issues: Array.isArray(json.issues) ? json.issues.slice(0, 10) : [], description: json.description || result.text.slice(0, 800) });
    if (result.usage && task) task.addUsage({ promptTokens: result.usage.promptTokens, completionTokens: result.usage.completionTokens, llmCalls: 1 });
  }
  task?.event('qa_visual', { performed: true, images: reviews.length, broken: reviews.filter(r => r.looksBroken).map(r => `${r.route} (${r.view})`) }, { agent: 'browser-qa', message: `Visual review of ${reviews.length} screenshot(s) done` });
  return { performed: true, reviews, skippedImages: Math.max(0, shots.length - maxImages) };
}

/**
 * Full browser QA. Always stops the app and closes the browser session.
 */
async function runBrowserQA({ executor, router, candidates, discovery, plan, task, workingDir, objective, sessionId, signal = null, isCancelled = () => false, vision = true, maxRoutes = 8, interactive = null }) {
  const screenshotDir = task.artifactPath('screenshots');
  fs.mkdirSync(screenshotDir, { recursive: true });
  const report = { startedAt: new Date().toISOString(), app: null, routes: [], visual: { performed: false, reason: 'not attempted' }, passed: false, issues: [] };
  let app = null;
  try {
    const caps = await executor.detectCapabilities();
    if (!caps.playwright) {
      report.skipped = 'Playwright or its browser is not installed (run `danavam setup`), so browser QA could not run.';
      return report;
    }
    try {
      app = await startApp({ executor, discovery, task, sessionId, workingDir, isCancelled });
    } catch (error) {
      if (error.cancelled) throw error;
      if (error.qaSkip) { report.skipped = error.message; return report; }
      report.app = { error: error.message, output: error.output || null };
      report.issues.push({ severity: 'high', text: `The app could not be started: ${error.message}`, evidence: (error.output || '').slice(-3000) });
      return report;
    }
    report.app = { kind: app.kind, baseUrl: app.baseUrl, pid: app.pid || null };
    // Danavam started this server itself, on a loopback port it chose, so the
    // SSRF guard has to let the browser open it. Without this every route came
    // back "Could not load /: URL blocked by SSRF guard". Scoped to this one
    // origin and cleared in the finally below.
    executor.allowLoopbackOrigin?.(app.baseUrl);
    const routes = pickRoutes(discovery, plan, maxRoutes);
    report.routes = await checkRoutes({ executor, task, sessionId, baseUrl: app.baseUrl, routes, screenshotDir, isCancelled });
    if (vision && router) {
      report.visual = await visualReview({ router, candidates, routes: report.routes, objective, signal, task });
    } else {
      report.visual = { performed: false, reason: 'Visual review was turned off for this task.' };
    }
    // User flows driven by the Browser Automation agent while the app runs.
    if (interactive) {
      report.interactive = await interactive(app);
      for (const check of report.interactive?.checks || []) {
        if (check.passed === false) report.issues.push({ severity: 'high', text: `Flow "${check.name}" failed: ${String(check.evidence || '').slice(0, 300)}` });
      }
    }
    for (const r of report.routes) report.issues.push(...r.issues);
    if (report.visual.performed) {
      for (const v of report.visual.reviews) {
        for (const i of v.issues) report.issues.push({ severity: i.severity === 'high' && v.looksBroken ? 'high' : 'medium', text: `Visual (${v.route}, ${v.view}): ${i.description}` });
      }
    }
    report.passed = report.routes.length > 0 && report.routes.every(r => r.passed) && !report.issues.some(i => i.severity === 'high');
    return report;
  } finally {
    if (app) await app.stop().catch(() => {});
    executor.clearLoopbackOrigins?.();
    await executor.finishSession(sessionId).catch(() => {});
    report.finishedAt = new Date().toISOString();
    task.writeArtifact('browser-qa.json', report);
  }
}

module.exports = { runBrowserQA, startApp, checkRoutes, visualReview, pickRoutes, startStaticServer, freePort };
