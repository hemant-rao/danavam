/**
 * Command Center: a local dashboard for tasks, approvals and schedules.
 *
 * Security:
 *   - listens on 127.0.0.1 only; requests whose Host is not localhost are
 *     refused (DNS-rebinding protection)
 *   - every /api call needs the bearer token from ~/.danavam/center-token
 *     (created once, mode 0600); the browser receives it in the URL fragment,
 *     which is never sent to a server or written to a log
 *   - state-changing calls must come from the dashboard's own origin
 *   - per-client rate limit; strict Content-Security-Policy; no external
 *     resources, no telemetry
 *   - webhooks (/hooks/<id>) are authenticated by the schedule's own token
 *
 * The dashboard never runs tasks itself: it starts background workers
 * (`danavam task resume <id> --worker`) and talks to running tasks through
 * their control and decision files, exactly like the CLI.
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const express = require('express');

const paths = require('./paths');
const store = require('./atomic-store');
const { TaskStore, STATES, TERMINAL, ACTIVE, summarize } = require('./task-store');
const freeModels = require('./free-models');
const { cleanupRecordedProcesses } = require('./process-utils');
const { Scheduler, loadSchedules, updateSchedule, findSchedule, describeTrigger, nextCronRun } = require('./scheduler');
const { registerSecret } = require('./redact');
const { ChatService } = require('./chat-service');

const DEFAULT_PORT = 7861;
const ARTIFACT_TYPES = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.md': 'text/plain; charset=utf-8', '.log': 'text/plain; charset=utf-8', '.diff': 'text/plain; charset=utf-8', '.json': 'application/json; charset=utf-8', '.txt': 'text/plain; charset=utf-8' };

function centerToken(env = process.env) {
  const file = paths.centerTokenFile(env);
  let token = null;
  try { token = fs.readFileSync(file, 'utf8').trim(); } catch { /* create */ }
  if (!token || token.length < 32) {
    token = crypto.randomBytes(32).toString('hex');
    store.writeFileAtomic(file, token + '\n', { mode: 0o600 });
  }
  registerSecret(token);
  return token;
}

function safeEqual(a, b) {
  const x = Buffer.from(String(a || ''));
  const y = Buffer.from(String(b || ''));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

function rateLimiter({ windowMs = 60000, max = 600 } = {}) {
  const hits = new Map();
  return (req, res, next) => {
    const key = req.socket.remoteAddress || 'local';
    const now = Date.now();
    const entry = hits.get(key) || { start: now, count: 0 };
    if (now - entry.start > windowMs) { entry.start = now; entry.count = 0; }
    entry.count++;
    hits.set(key, entry);
    if (entry.count > max) return res.status(429).json({ error: 'Too many requests' });
    next();
  };
}

function createCenterApp({ env = process.env, spawnWorker, scheduler = null, token = centerToken(env), port = DEFAULT_PORT, chatService = null }) {
  const app = express();
  const tasks = () => new TaskStore({ root: paths.tasksDir(env) });
  const chat = chatService || new ChatService({ env });
  app.locals.chat = chat;
  const allowedHosts = new Set([`127.0.0.1:${port}`, `localhost:${port}`, `[::1]:${port}`]);
  const allowedOrigins = new Set([...allowedHosts].map(h => `http://${h}`));

  app.disable('x-powered-by');
  app.use((req, res, next) => {
    if (!allowedHosts.has(String(req.headers.host || '').toLowerCase())) return res.status(421).send('Wrong host');
    res.set({
      'Content-Security-Policy': "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' blob:; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
      'X-Content-Type-Options': 'nosniff',
      'X-Frame-Options': 'DENY',
      'Referrer-Policy': 'no-referrer',
      'Cache-Control': 'no-store'
    });
    next();
  });
  app.use(rateLimiter());
  app.use(express.json({ limit: '256kb' }));

  // ── static dashboard (no data in it) ──
  const ui = path.join(__dirname, 'center-ui');
  app.get('/', (req, res) => res.type('html').send(fs.readFileSync(path.join(ui, 'index.html'), 'utf8')));
  app.get('/app.js', (req, res) => res.type('application/javascript').send(fs.readFileSync(path.join(ui, 'app.js'), 'utf8')));
  app.get('/app.css', (req, res) => res.type('text/css').send(fs.readFileSync(path.join(ui, 'app.css'), 'utf8')));

  // ── webhooks (schedule token, not the dashboard token) ──
  app.post('/hooks/:id', (req, res) => {
    if (!scheduler) return res.status(503).json({ error: 'scheduler not running in this Command Center' });
    const out = scheduler.webhook(req.params.id, req.get('x-danavam-token'));
    res.status(out.status).json(out.body);
  });

  // ── API auth ──
  app.use('/api', (req, res, next) => {
    const header = req.get('authorization') || '';
    const given = header.startsWith('Bearer ') ? header.slice(7) : '';
    if (!safeEqual(given, token)) return res.status(401).json({ error: 'Missing or wrong dashboard token. Open the link printed by `danavam center`.' });
    if (req.method !== 'GET') {
      const origin = req.get('origin');
      if (origin && !allowedOrigins.has(origin)) return res.status(403).json({ error: 'Cross-origin request refused' });
    }
    next();
  });

  const open = (req, res) => {
    const handle = tasks().resolve(req.params.id);
    if (!handle) { res.status(404).json({ error: 'No such task' }); return null; }
    return handle;
  };
  const wrap = fn => async (req, res) => {
    try { await fn(req, res); } catch (error) { res.status(error.status || 400).json({ error: error.message }); }
  };

  app.get('/api/health', (req, res) => res.json({ ok: true, version: require('../package.json').version, scheduler: Boolean(scheduler), tasksDir: paths.tasksDir(env) }));

  app.get('/api/tasks', wrap((req, res) => {
    const s = tasks();
    const list = s.list({ status: req.query.status || null, text: req.query.text || null, limit: Math.min(Number(req.query.limit) || 100, 500) })
      .map(t => {
        const h = s.open(t.id);
        const live = Boolean(h && h.liveOwner());
        return { ...t, live, interrupted: ACTIVE.has(t.state) && !live, pendingApprovals: h ? h.listApprovals({ status: 'pending' }).length : 0 };
      });
    res.json({ tasks: list });
  }));

  app.post('/api/tasks', wrap((req, res) => {
    const { objective, workingDir, effort = 'medium', approvePlan = false, autoApprove = false, browser = null } = req.body || {};
    if (typeof objective !== 'string' || !objective.trim()) throw new Error('objective is required');
    if (typeof workingDir !== 'string' || !path.isAbsolute(workingDir)) throw new Error('workingDir must be an absolute folder path');
    if (!['low', 'medium', 'high'].includes(effort)) throw new Error('effort must be low, medium or high');
    if (autoApprove === true && approvePlan === true) throw new Error('Auto-approve and plan approval cannot be used together');
    const handle = tasks().create({ objective, workingDir, source: 'dashboard', options: { effort, approvePlan: approvePlan === true, autoApprove: autoApprove === true, browser: browser === true ? true : browser === false ? false : null, approvalPolicy: autoApprove === true ? 'auto' : 'queue', models: {}, allow: [], budgets: {} } });
    const worker = spawnWorker(handle, { expectState: STATES.QUEUED });
    res.status(201).json({ id: handle.id, pid: worker.pid });
  }));

  app.get('/api/tasks/:id', wrap((req, res) => {
    const h = open(req, res);
    if (!h) return;
    const t = h.read();
    const live = h.liveOwner();
    res.json({ task: t, live: Boolean(live), interrupted: ACTIVE.has(t.state) && !live, approvals: h.listApprovals(), artifacts: h.listArtifacts() });
  }));

  app.get('/api/tasks/:id/events', wrap((req, res) => {
    const h = open(req, res);
    if (!h) return;
    const after = req.query.after ? Number(req.query.after) : null;
    const events = h.events({ after, agent: req.query.agent || null, type: req.query.type || null, limit: Math.min(Number(req.query.limit) || 500, 5000) });
    res.json({ events });
  }));

  // C047: SSE endpoint for real-time task updates with Last-Event-ID reconnection
  // Accepts token via query param for EventSource (which can't send custom headers)
  app.get('/api/tasks/:id/stream', (req, res) => {
    // Allow token via query param for EventSource connections
    const queryToken = req.query.token;
    if (queryToken) {
      if (!safeEqual(queryToken, token)) return res.status(401).json({ error: 'Invalid token' });
    } else {
      // Standard header auth for direct API calls
      const header = req.get('authorization') || '';
      const given = header.startsWith('Bearer ') ? header.slice(7) : '';
      if (!safeEqual(given, token)) return res.status(401).json({ error: 'Missing or wrong dashboard token' });
    }
    
    const h = open(req, res);
    if (!h) return;
    
    // Check Last-Event-ID header for reconnection
    const lastEventId = req.get('last-event-id') || req.query.lastEventId || null;
    const after = lastEventId ? Number(lastEventId) : (req.query.after ? Number(req.query.after) : null);
    
    // SSE headers
    res.set({
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      'Connection': 'keep-alive',
      'X-Accel-Buffering': 'no'
    });
    res.flushHeaders();
    
    // Send initial connection event
    const sendEvent = (data, event = 'message') => {
      res.write(`event: ${event}\n`);
      if (typeof data === 'object') {
        res.write(`data: ${JSON.stringify(data)}\n`);
      } else {
        res.write(`data: ${data}\n`);
      }
      res.write('\n');
    };
    
    // Send initial state if reconnecting
    if (after) {
      const events = h.events({ after, limit: 100 });
      for (const e of events) {
        sendEvent(e, e.type || 'event');
      }
    }
    
    // Heartbeat
    const heartbeatInterval = setInterval(() => {
      if (res.writableEnded || res.destroyed) {
        clearInterval(heartbeatInterval);
        return;
      }
      res.write(': heartbeat\n\n');
    }, 15000);
    if (heartbeatInterval.unref) heartbeatInterval.unref();
    
    // Listen for new events
    const listener = (event) => {
      if (res.writableEnded || res.destroyed) return;
      sendEvent(event, event.type || 'event');
    };
    h.on('event', listener);
    
    // Cleanup on close
    req.on('close', () => {
      clearInterval(heartbeatInterval);
      h.off('event', listener);
    });
  });

  app.get(/^\/api\/tasks\/([^/]+)\/artifacts\/(.+)$/, wrap((req, res) => {
    req.params.id = req.params[0];
    const h = open(req, res);
    if (!h) return;
    const file = h.artifactPath(decodeURIComponent(req.params[1]));
    if (!fs.existsSync(file) || !fs.statSync(file).isFile()) return res.status(404).json({ error: 'No such artifact' });
    res.type(ARTIFACT_TYPES[path.extname(file).toLowerCase()] || 'application/octet-stream');
    res.set('Content-Disposition', 'inline');
    fs.createReadStream(file).pipe(res);
  }));

  app.post('/api/tasks/:id/:action(pause|resume|cancel|retry)', wrap(async (req, res) => {
    const h = open(req, res);
    if (!h) return;
    const t = h.read();
    const live = h.liveOwner();
    switch (req.params.action) {
      case 'pause':
        if (TERMINAL.has(t.state) || t.state === STATES.PAUSED) throw new Error(`Task is already ${t.state}`);
        if (live) h.requestControl('pause', 'dashboard'); else h.transition(STATES.PAUSED, 'paused from the dashboard');
        return res.json({ ok: true, requested: Boolean(live) });
      case 'cancel':
        if (TERMINAL.has(t.state)) throw new Error(`Task is already ${t.state}`);
        if (live) { h.requestControl('cancel', 'dashboard'); return res.json({ ok: true, requested: true }); }
        for (const p of await cleanupRecordedProcesses(t.processes)) if (p.action !== 'not-ours') h.markProcessEnded(p.pid, { cleanup: p.action });
        h.transition(STATES.CANCELLED, 'cancelled from the dashboard');
        return res.json({ ok: true });
      case 'resume':
        if (TERMINAL.has(t.state)) throw new Error(`Task is ${t.state}; use retry`);
        if (live) throw new Error('Task is already running');
        return res.json({ ok: true, pid: spawnWorker(h).pid });
      case 'retry': {
        if (!TERMINAL.has(t.state)) throw new Error(`Task is ${t.state}; resume it instead`);
        require('./task-cli').resetForRetry(h);
        return res.json({ ok: true, pid: spawnWorker(h, { expectState: STATES.QUEUED }).pid });
      }
      default: throw new Error('Unknown action');
    }
  }));

  app.post('/api/tasks/:id/approvals/:aid', wrap((req, res) => {
    const h = open(req, res);
    if (!h) return;
    const { approved, note = '' } = req.body || {};
    if (typeof approved !== 'boolean') throw new Error('approved must be true or false');
    res.json(h.decideApproval(req.params.aid, approved, 'dashboard', String(note).slice(0, 500)));
  }));

  app.get('/api/schedules', wrap((req, res) => {
    res.json({
      schedules: loadSchedules(env).map(s => {
        let next = null;
        if (s.enabled && s.trigger.type === 'cron') { try { next = nextCronRun(s.trigger.cron, new Date(s.lastRunAt || Date.now())).toISOString(); } catch { /* invalid */ } }
        return { ...s, trigger: { ...s.trigger, secret: undefined }, describe: describeTrigger(s.trigger), nextRunAt: next };
      }),
      timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      schedulerRunning: Boolean(scheduler)
    });
  }));

  // C045: Free models usage and waterfall state
  app.get('/api/free-models', wrap((req, res) => {
    const data = freeModels.report(env);
    res.json(data);
  }));

  app.post('/api/schedules/:id/:action(enable|disable|run)', wrap((req, res) => {
    const s = findSchedule(req.params.id, env);
    if (!s) return res.status(404).json({ error: 'No such schedule' });
    if (req.params.action === 'run') {
      const runner = scheduler || new Scheduler({ env, spawnWorker });
      return res.json({ taskId: runner.fire(s, 'dashboard') });
    }
    const enabled = req.params.action === 'enable';
    updateSchedule(s.id, x => { x.enabled = enabled; if (enabled) x.enabledAt = new Date().toISOString(); }, env);
    res.json({ ok: true, enabled });
  }));

  // ── chat: the real Claude Code CLI, streamed to the browser ──
  app.get('/api/chat/info', wrap(async (req, res) => res.json(await chat.info())));

  app.get('/api/chat/sessions', wrap((req, res) => {
    res.json({ sessions: chat.list().map(s => ({ ...s, running: chat.isRunning(s.id) })) });
  }));

  app.post('/api/chat/sessions', wrap((req, res) => {
    const { title, workingDir, profile, permissionMode } = req.body || {};
    const session = chat.create({ title, workingDir, profile, permissionMode });
    res.status(201).json({ session, running: false });
  }));

  app.get('/api/chat/sessions/:id', wrap((req, res) => {
    const session = chat.get(req.params.id);
    if (!session) return res.status(404).json({ error: 'No such chat' });
    res.json({ session, running: chat.isRunning(session.id) });
  }));

  app.patch('/api/chat/sessions/:id', wrap((req, res) => {
    const session = chat.update(req.params.id, req.body || {});
    res.json({ session, running: chat.isRunning(session.id) });
  }));

  app.delete('/api/chat/sessions/:id', wrap((req, res) => {
    chat.remove(req.params.id);
    res.json({ ok: true });
  }));

  app.post('/api/chat/sessions/:id/stop', wrap((req, res) => {
    res.json({ ok: true, stopped: chat.stop(req.params.id) });
  }));

  // POST (not EventSource) so the message travels in the body and the answer
  // can stream back. The browser reads the SSE stream with fetch().
  app.post('/api/chat/sessions/:id/messages', async (req, res) => {
    const id = req.params.id;
    const session = chat.get(id);
    if (!session) return res.status(404).json({ error: 'No such chat' });
    const text = req.body && typeof req.body.text === 'string' ? req.body.text : '';
    if (!text.trim()) return res.status(400).json({ error: 'Type a message first' });
    if (chat.isRunning(id)) return res.status(409).json({ error: 'This chat is still answering. Stop it first.' });

    res.set({
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache, no-transform',
      'Connection': 'keep-alive',
      'X-Accel-Buffering': 'no'
    });
    res.flushHeaders();

    let closed = false;
    res.on('close', () => { closed = true; });
    res.on('error', () => { closed = true; });
    const send = (event, data) => {
      if (closed || res.writableEnded) return;
      res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    };
    // A tool can run for minutes with no output. A comment line keeps the
    // connection alive without creating a browser event.
    const heartbeat = setInterval(() => {
      if (closed || res.writableEnded) return;
      res.write(': ping\n\n');
    }, 15000);
    if (heartbeat.unref) heartbeat.unref();

    try {
      const result = await chat.send(id, text, { onEvent: event => send(event.type, event) });
      if (result.stopped) send('stopped', { ok: false, stopped: true });
      else if (result.ok) send('done', { ok: true, usage: result.usage });
      else send('error', { ok: false, error: result.error });
    } catch (error) {
      send('error', { ok: false, error: error.message });
    } finally {
      clearInterval(heartbeat);
      if (!res.writableEnded) res.end();
    }
  });

  app.use((req, res) => res.status(404).json({ error: 'Not found' }));
  return app;
}

async function startCommandCenter({ port = DEFAULT_PORT, open = true, scheduler: runScheduler = true, spawnWorker, env = process.env, log = console.log }) {
  if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error('--port must be 1024-65535');
  const token = centerToken(env);
  const scheduler = runScheduler ? new Scheduler({ env, spawnWorker, log: m => log('[scheduler] ' + m) }) : null;
  const app = createCenterApp({ env, spawnWorker, scheduler, token, port });
  const server = await new Promise((resolve, reject) => {
    const s = app.listen(port, '127.0.0.1', () => resolve(s));
    s.on('error', error => reject(error.code === 'EADDRINUSE' ? new Error(`Port ${port} is in use (is the Command Center already running?). Use --port.`) : error));
  });
  if (scheduler) scheduler.start();
  const url = `http://127.0.0.1:${port}/#token=${token}`;
  log(`🖥  Danavam Command Center: http://127.0.0.1:${port}/`);
  log(`   Open (contains your private access token — do not share): ${url}`);
  if (scheduler) log(`   Scheduler: running ${loadSchedules(env).filter(s => s.enabled).length} enabled schedule(s). Ctrl+C stops both.`);
  if (open) {
    const { spawn } = require('child_process');
    const opener = process.platform === 'win32' ? ['rundll32', ['url.dll,FileProtocolHandler', url]] : process.platform === 'darwin' ? ['open', [url]] : ['xdg-open', [url]];
    try { spawn(opener[0], opener[1], { detached: true, stdio: 'ignore', windowsHide: true }).unref(); } catch { /* print only */ }
  }
  await new Promise(resolve => process.once('SIGINT', resolve));
  if (scheduler) scheduler.stop();
  if (app.locals.chat) app.locals.chat.stopAll();
  await new Promise(resolve => server.close(resolve));
}

module.exports = { createCenterApp, startCommandCenter, centerToken, DEFAULT_PORT, summarize };
