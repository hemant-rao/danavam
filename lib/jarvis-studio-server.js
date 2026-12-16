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
 *   GET  /jarvis/memory         personal memory facts
 *   POST /jarvis/memory         add/forget a fact
 *   GET  /jarvis/audit          recent approval decisions, newest first
 *   GET  /jarvis/usage?days=N   totals plus an N-day trend (1-60, default 7)
 *   GET  /jarvis/events?id=     replay a running turn after a page reload
 *   POST /jarvis/compact        compact one conversation by hand
 *   POST /jarvis/approvals/clear  forget the per-tool allow list
 *
 * Safety: loopback only, same-origin checks, JSON-only POST bodies, a body
 * size limit, and no directory traversal in static files. The dangerous
 * part (tools) stays behind Danavam's SmartExecutor guard and approvals.
 */

const http = require('http');
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { JarvisService } = require('./jarvis-agent');
const jarvisStore = require('./jarvis-store');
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

function securityHeaders(res) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Content-Security-Policy',
    "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; " +
    "img-src 'self' data: blob:; connect-src 'self'; font-src 'self' data:; media-src 'self' blob:; " +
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

function createJarvisServer({ env = process.env, service = null, workdir = null, maxTurns = 12, approvalTimeoutMs = 30 * 60 * 1000 } = {}) {
  const logger = getLogger({ logger: 'jarvis-studio' });
  const jarvis = service || new JarvisService({ env, workingDir: workdir, maxTurns, approvalTimeoutMs });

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

    const parsed = new URL(req.url || '/', `http://${req.headers.host || '127.0.0.1'}`);
    const pathname = parsed.pathname;

    if (pathname === '/health') {
      return json(res, 200, { status: 'ok', service: 'jarvis-studio', time: new Date().toISOString() });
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
        return json(res, 200, { ...jarvis.status(), memory: jarvis.memory().length, sessions: jarvis.listSessions().length });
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
        const title = body.title;
        if (!id) return json(res, 400, { error: 'id is required' });
        if (!title || typeof title !== 'string') return json(res, 400, { error: 'title is required' });
        const updated = jarvis.renameSession(id, title.trim().slice(0, 200));
        if (!updated) return json(res, 404, { error: 'No such session' });
        return json(res, 200, { session: updated });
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

  server.jarvis = jarvis;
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

  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no'
  });
  res.flushHeaders?.();

  const controller = new AbortController();
  let closed = false;
  const heartbeat = setInterval(() => {
    if (!closed && !res.writableEnded) {
      try { res.write(': ping\n\n'); } catch { /* client gone */ }
    }
  }, 15000);
  if (heartbeat.unref) heartbeat.unref();

  const send = event => {
    if (closed || res.writableEnded) return;
    try { res.write(`data: ${JSON.stringify(event)}\n\n`); } catch { closed = true; }
  };

  res.on('close', () => {
    closed = true;
    clearInterval(heartbeat);
    if (res.writableFinished) return;
    // The page went away mid-turn. Do not kill the work straight away: a
    // reload can rejoin it through GET /jarvis/events. If nobody comes back
    // inside the grace period the service stops the turn itself.
    if (typeof jarvis.detach === 'function' && jarvis.detach(sessionId)) return;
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
      onEvent: send,
      signal: controller.signal
    });
  } catch (error) {
    send({ type: 'error', message: error.message || 'Jarvis failed to answer' });
  } finally {
    clearInterval(heartbeat);
    send({ type: 'done' });
    if (!res.writableEnded) res.end();
  }
}

function openBrowser(url) {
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
    child.unref();
  } catch { /* opening a browser is optional */ }
}

function startJarvisServer({ port = 8084, host = '127.0.0.1', env = process.env, service = null, open = false, workdir = null, maxTurns = 12, approvalTimeoutMs = 30 * 60 * 1000 } = {}) {
  // This server controls the user's computer. It must never listen on a
  // public interface, whatever the caller asks for.
  const bindHost = ['127.0.0.1', '::1', 'localhost'].includes(String(host)) ? String(host) : '127.0.0.1';
  return new Promise((resolve, reject) => {
    const server = createJarvisServer({ env, service, workdir, maxTurns, approvalTimeoutMs });
    server.once('error', reject);
    server.listen(port, bindHost, () => {
      const address = server.address();
      const actualPort = typeof address === 'object' && address ? address.port : port;
      const urlHost = bindHost === '::1' ? '[::1]' : bindHost;
      const url = `http://${urlHost}:${actualPort}/`;
      if (open) openBrowser(url);
      resolve({ server, url, port: actualPort, jarvis: server.jarvis });
    });
  });
}

if (require.main === module) {
  const port = Number.parseInt(process.env.JARVIS_PORT || '8084', 10);
  const open = String(process.env.JARVIS_OPEN || '1').toLowerCase() !== '0';
  // JARVIS_WORKDIR is documented, so honour it here too; without it the
  // workspace is the folder the server was started from.
  const workdir = process.env.JARVIS_WORKDIR ? path.resolve(process.env.JARVIS_WORKDIR) : null;
  startJarvisServer({ port: Number.isFinite(port) ? port : 8084, open, workdir })
    .then(({ server, url, jarvis }) => {
      console.log('');
      console.log('  J.A.R.V.I.S.  ·  Danavam Studio');
      console.log('  ─────────────────────────────────────────────');
      console.log(`  UI:        ${url}`);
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
      if (error.code === 'EADDRINUSE') console.error('Another program is already using that port. Set JARVIS_PORT to a free port.');
      process.exit(1);
    });
}

module.exports = { createJarvisServer, startJarvisServer, openBrowser };
