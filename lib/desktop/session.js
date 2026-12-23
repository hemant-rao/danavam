/**
 * Danavam as a real Freefall v1 client.
 *
 * `desktop.task` used to run `freefall run --live --yes-live` as a one-shot
 * child with its stdin ignored. That path is full-screen only, guesses pixel
 * coordinates, buffers all output until exit, and — worst of all — dead-ends
 * every safety confirmation: Freefall asks `[confirm] ... [y/N]` on a terminal
 * that is not there, `ask_line` fails, and the answer is a silent **no**. The
 * user never sees the question, so "send", "delete" and "pay" steps simply
 * never happen and the task looks broken.
 *
 * This module instead speaks Freefall's v1 session protocol
 * (`freefall/protocol/freefall-protocol.v1.json`), which is the path Freefall's
 * own OS clients use:
 *
 *   Danavam  --spawn-->  `freefall serve`            (the brain, loopback WS)
 *   Danavam  --spawn-->  `bridge.py --serve`         (capture + input)
 *   Danavam  <--WS-->    ws://127.0.0.1:<port>/v1/session
 *
 * What that buys, all of which the one-shot path cannot do:
 *
 * - **Confirmations reach the user.** `confirm.request` arrives as an event,
 *   Danavam asks through its own `desktop-control` approval, and answers with
 *   `confirm.reply`. A refusal is a real refusal, not a timeout.
 * - **Live progress.** `task.updated`, `say`, `computer.commands` and the
 *   safety events are emitted as they happen, not after ten minutes.
 * - **One session, many turns**, instead of a process per task.
 *
 * What it does **not** yet do, and why it does not pretend to: Freefall's
 * Private mode (`target_app` with `capture: "app"`) and its accessibility
 * element tables (`press #12` instead of `click 640 360`) are promises about
 * the client. A client that sends them says: these pixels are one app's
 * windows, this input goes to that app's process alone, and this table was
 * read from that app only. Danavam's bridge captures a whole display
 * (Freefall's Python backends are display-level: ScreenCaptureKit on macOS,
 * MSS elsewhere) and injects input globally through SendInput, and it reads no
 * accessibility tree. So this client declares neither, and `background` mode —
 * which the brain only allows for a client that really is bound to one app —
 * is refused here rather than claimed falsely. Making them real needs
 * window-scoped capture plus UI Automation in the bridge (or Freefall's own
 * Rust client); see docs/JARVIS-IMPROVEMENTS.md, Phase 1b.
 *
 * Danavam is the app that starts the brain, so it holds the owner token: a
 * random secret passed through `FREEFALL_OWNER_TOKEN` (which the brain removes
 * from its own environment) and proved per session with
 * `HMAC-SHA256(token, "freefall owner app\n" + nonce)`. The brain answers with
 * its own proof over `"freefall owner brain\n" + nonce`, and this client
 * verifies it: the token never crosses the socket and neither side's proof can
 * be replayed as the other's. Without that proof the session is torn down, so
 * a brain somebody else started cannot be driven by mistake.
 *
 * Everything binds to loopback. The WebSocket URL is built from
 * `127.0.0.1` and a port this process chose; no host from anywhere else is
 * used.
 */

const crypto = require('crypto');
const net = require('net');
const { EventEmitter } = require('events');
const { spawn } = require('child_process');

const LOOPBACK = '127.0.0.1';
const CLIENT_NAME = 'Danavam';

/** v1 session modes. `drive` is full control; `background` acts only on the bound app. */
const MODES = Object.freeze(['dry-run', 'background', 'drive', 'guide']);
/** Modes that post nothing, whatever the brain sends. */
const QUIET_MODES = Object.freeze(['dry-run', 'guide']);

const OWNER_APP_ROLE = 'freefall owner app\n';
const OWNER_BRAIN_ROLE = 'freefall owner brain\n';

// Binary media frames: 13-byte big-endian header (kind:uint8, ts:float64,
// seq:uint32) followed by the payload. Kind 1 is a JPEG screen frame.
const MEDIA_HEADER_BYTES = 13;
const MEDIA_KIND_SCREEN = 1;

const DEFAULT_FPS = 1.5;
const MAX_FPS = 6;
const BRAIN_START_TIMEOUT_MS = 60000;
const BRIDGE_START_TIMEOUT_MS = 60000;
const HANDSHAKE_TIMEOUT_MS = 30000;
const DEFAULT_TASK_TIMEOUT_MS = 600000;
const MAX_EVENTS_KEPT = 400;
const BRIDGE_REQUEST_TIMEOUT_MS = 60000;

function ownerProof(token, role, nonce) {
  return crypto.createHmac('sha256', token).update(role + nonce).digest('hex');
}

/** A free loopback TCP port, asked of the OS so two sessions never collide. */
function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.on('error', reject);
    server.listen(0, LOOPBACK, () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

/** Resolve once the port accepts a loopback connection, or reject on timeout. */
function waitForPort(port, timeoutMs, isAlive = () => true) {
  const deadline = Date.now() + timeoutMs;
  return new Promise((resolve, reject) => {
    const attempt = () => {
      if (!isAlive()) {
        reject(new Error('The Freefall brain exited before it was listening.'));
        return;
      }
      const socket = net.connect({ host: LOOPBACK, port });
      socket.setTimeout(2000);
      const retry = () => {
        socket.destroy();
        if (Date.now() >= deadline) {
          reject(new Error(`The Freefall brain did not listen on ${LOOPBACK}:${port} within ${timeoutMs}ms.`));
          return;
        }
        setTimeout(attempt, 200).unref?.();
      };
      socket.once('connect', () => { socket.destroy(); resolve(); });
      socket.once('timeout', retry);
      socket.once('error', retry);
    };
    attempt();
  });
}

/**
 * The long-lived `bridge.py --serve` child: newline-delimited JSON in, one
 * reply per request out, matched by id. One process for the whole session, so
 * a frame costs a write and a read instead of a Python start-up.
 */
class BridgeClient {
  constructor({ python, bridge, mode, env, onStderr = null }) {
    this.python = python;
    this.bridge = bridge;
    this.mode = mode;
    this.env = env;
    this.onStderr = onStderr;
    this.child = null;
    this.ready = false;
    this._nextId = 1;
    this._pending = new Map();
    this._buffer = '';
    this._closedReason = null;
  }

  async start(timeoutMs = BRIDGE_START_TIMEOUT_MS) {
    this.child = spawn(this.python, [this.bridge, '--serve', '--mode', this.mode], {
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
      env: this.env
    });
    this.child.stdout.setEncoding('utf8');
    this.child.stdout.on('data', chunk => this._onData(chunk));
    this.child.stderr.setEncoding('utf8');
    this.child.stderr.on('data', chunk => { if (this.onStderr) this.onStderr(String(chunk)); });
    this.child.on('error', error => this._fail(`the desktop bridge could not start: ${error.message}`));
    this.child.on('close', code => this._fail(`the desktop bridge exited (code ${code})`));
    this.child.stdin.on('error', () => { /* the child may exit first */ });

    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`the desktop bridge did not become ready within ${timeoutMs}ms`)), timeoutMs);
      if (typeof timer.unref === 'function') timer.unref();
      this._readyResolve = value => { clearTimeout(timer); resolve(value); };
      this._readyReject = error => { clearTimeout(timer); reject(error); };
    });
    this.ready = true;
  }

  _onData(chunk) {
    this._buffer += chunk;
    let index = this._buffer.indexOf('\n');
    while (index >= 0) {
      const line = this._buffer.slice(0, index).trim();
      this._buffer = this._buffer.slice(index + 1);
      if (line) this._onLine(line);
      index = this._buffer.indexOf('\n');
    }
  }

  _onLine(line) {
    let message;
    try { message = JSON.parse(line); } catch { return; }
    if (message && message.ready === true && this._readyResolve) {
      const resolve = this._readyResolve;
      this._readyResolve = null;
      this._readyReject = null;
      resolve(message);
      return;
    }
    if (!message || message.id === undefined || message.id === null) return;
    const pending = this._pending.get(message.id);
    if (!pending) return;
    this._pending.delete(message.id);
    clearTimeout(pending.timer);
    pending.resolve(message);
  }

  _fail(reason) {
    if (!this._closedReason) this._closedReason = reason;
    if (this._readyReject) {
      const reject = this._readyReject;
      this._readyResolve = null;
      this._readyReject = null;
      reject(new Error(reason));
    }
    for (const [, pending] of this._pending) {
      clearTimeout(pending.timer);
      pending.reject(new Error(reason));
    }
    this._pending.clear();
  }

  request(op, params = {}, { timeoutMs = BRIDGE_REQUEST_TIMEOUT_MS } = {}) {
    if (this._closedReason) return Promise.reject(new Error(this._closedReason));
    if (!this.child || !this.child.stdin.writable) return Promise.reject(new Error('the desktop bridge is not running'));
    const id = this._nextId++;
    const payload = JSON.stringify({ ...params, id, op }) + '\n';
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this._pending.delete(id);
        reject(new Error(`the desktop bridge did not answer ${op} within ${timeoutMs}ms`));
      }, timeoutMs);
      if (typeof timer.unref === 'function') timer.unref();
      this._pending.set(id, { resolve, reject, timer });
      try { this.child.stdin.write(payload); } catch (error) {
        this._pending.delete(id);
        clearTimeout(timer);
        reject(new Error(`could not reach the desktop bridge: ${error.message}`));
      }
    });
  }

  stop() {
    this._closedReason = this._closedReason || 'the desktop bridge was stopped';
    this._fail(this._closedReason);
    if (!this.child) return;
    try { this.child.stdin.end(); } catch { /* already closed */ }
    try { this.child.kill(); } catch { /* already gone */ }
    this.child = null;
  }
}

/**
 * One Freefall v1 session: a brain, a bridge and the WebSocket between them.
 *
 * Events (all also pushed onto `events` for a caller that polls):
 *   ready      session.created, with brain, provider and decider
 *   task       task.updated: state active | queued | done | stopped
 *   say        a line the agent wants said or shown
 *   label      computer.label.updated: what it is doing now
 *   commands   the lines the brain asked for, after they ran
 *   safety     computer.safety.started / finished
 *   approval   a confirm.request and what Danavam answered
 *   frame      a frame was sent (seq, size)
 *   failure    a brain `error` event or a transport failure (recorded as type
 *              `error`; the emitted name is `failure` because Node throws on
 *              an `error` event that nobody is listening for, and a desktop
 *              session must never take the process down with it)
 *   closed     the session ended
 */
class DesktopSession extends EventEmitter {
  /**
   * @param {object} options
   * @param {object} options.info      adapter.probe() result (bin, python, bridge)
   * @param {string} [options.mode]    dry-run (default) | background | drive | guide
   * @param {string} [options.app]     bind capture and input to this app (needed for background)
   * @param {function} [options.approvalHandler] async ({tool, category, summary}) => boolean | {approved}
   * @param {number} [options.fps]     frames per second to send (default 1.5, max 6)
   */
  constructor(options = {}) {
    super();
    const info = options.info;
    if (!info || !info.bin || !info.python || !info.bridge) {
      throw new Error('A Freefall probe with bin, python and bridge is required.');
    }
    this.info = info;
    this.mode = MODES.includes(options.mode) ? options.mode : 'dry-run';
    // No app binding yet: see the note at the top of this file. Danavam must
    // not tell the brain a session is scoped to one app while the bridge is
    // still capturing a display and injecting globally.
    this.app = null;
    if (options.app) {
      throw new Error(
        'Binding a desktop session to one app is not available yet: Danavam\'s bridge captures a whole display ' +
        'and sends input globally, so it cannot promise Freefall that only that app is seen or touched. ' +
        'Run the task without app, or use dry-run first to check the plan.'
      );
    }
    if (this.mode === 'background') {
      throw new Error(
        'Background mode needs a session bound to one app, which Danavam cannot promise yet (its bridge captures ' +
        'a whole display and sends input globally). Use mode "drive" for full control, or "guide" to be shown what to do.'
      );
    }
    this.provider = options.provider || null;
    this.decider = options.decider || null;
    this.appNotes = options.appNotes !== false;
    this.confirmations = options.confirmations !== false;
    this.approvalHandler = typeof options.approvalHandler === 'function' ? options.approvalHandler : null;
    this.sessionId = options.sessionId || 'desktop';
    this.workingDir = options.workingDir || process.cwd();
    this.childEnv = options.childEnv || process.env;
    this.fps = Math.min(Math.max(Number(options.fps) || DEFAULT_FPS, 0.2), MAX_FPS);
    this.platform = options.platform
      || (process.platform === 'win32' ? 'windows' : process.platform === 'darwin' ? 'macos' : 'linux');

    this.live = !QUIET_MODES.includes(this.mode);
    this.port = null;
    this.brain = null;
    this.bridge = null;
    this.ws = null;
    this.session = null;
    this.brainName = null;
    this.events = [];
    this.stopped = false;
    this.started = false;
    this._ownerToken = crypto.randomBytes(32).toString('hex');
    this._nonce = crypto.randomBytes(24).toString('hex');
    this._frameTimer = null;
    this._frameSeq = 0;
    this._lastFrame = null;
    this._sending = false;
    this._brainOutput = '';
    this._closeReason = null;
    this._taskWaiters = [];
    this._pendingConfirms = new Map();
    this._commandCount = 0;
    this._turnCount = 0;
    this._lastSay = null;
    this._lastLabel = null;
    this._tasks = new Map();
  }

  /** Everything a caller needs to show the session's state. */
  get status() {
    return {
      mode: this.mode,
      app: this.app,
      live: this.live,
      started: this.started,
      stopped: this.stopped,
      port: this.port,
      session: this.session,
      brain: this.brainName,
      frames: this._frameSeq,
      commands: this._commandCount,
      turns: this._turnCount,
      label: this._lastLabel,
      lastSay: this._lastSay
    };
  }

  _record(type, data) {
    const entry = { type, at: Date.now(), ...data };
    this.events.push(entry);
    if (this.events.length > MAX_EVENTS_KEPT) this.events.splice(0, this.events.length - MAX_EVENTS_KEPT);
    // Never emit 'error': an EventEmitter throws when an 'error' event has no
    // listener, so one brain message could kill the whole Danavam process.
    this.emit(type === 'error' ? 'failure' : type, entry);
    this.emit('event', entry);
    return entry;
  }

  // ── start ────────────────────────────────────────────────────────────

  async start() {
    if (this.started) return this.status;
    this.port = await freePort();
    await this._startBrain();
    await this._startBridge();
    await this._connect();
    this.started = true;
    return this.status;
  }

  async _startBrain() {
    const args = ['serve', '--host', LOOPBACK, '--port', String(this.port)];
    if (this.provider) args.push('--provider', this.provider);
    if (this.decider) args.push('--decider', this.decider);
    // The brain pops FREEFALL_OWNER_TOKEN from its own environment, so it is
    // never visible to anything the brain later starts.
    const env = { ...this.childEnv, FREEFALL_OWNER_TOKEN: this._ownerToken };
    this.brain = spawn(this.info.bin, args, {
      cwd: this.workingDir,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
      env
    });
    let exited = false;
    this.brain.on('close', code => {
      exited = true;
      if (!this.stopped) this._record('error', { source: 'brain', message: `The Freefall brain exited (code ${code}).` });
    });
    this.brain.on('error', error => {
      exited = true;
      this._record('error', { source: 'brain', message: `The Freefall brain could not start: ${error.message}` });
    });
    const keep = chunk => {
      this._brainOutput = (this._brainOutput + chunk.toString('utf8')).slice(-8000);
    };
    this.brain.stdout.on('data', keep);
    this.brain.stderr.on('data', keep);
    try {
      await waitForPort(this.port, BRAIN_START_TIMEOUT_MS, () => !exited);
    } catch (error) {
      const tail = this._brainOutput.trim().split(/\r?\n/).slice(-4).join(' | ');
      throw new Error(`${error.message}${tail ? ` Brain output: ${tail}` : ''}`);
    }
  }

  async _startBridge() {
    this.bridge = new BridgeClient({
      python: this.info.python,
      bridge: this.info.bridge,
      mode: this.mode,
      env: this.childEnv,
      onStderr: text => {
        const line = text.trim().split(/\r?\n/).filter(Boolean).pop();
        if (line) this._record('error', { source: 'bridge', message: line.slice(0, 500) });
      }
    });
    await this.bridge.start();
  }

  async _connect() {
    const url = `ws://${LOOPBACK}:${this.port}/v1/session`;
    const ws = new WebSocket(url);
    ws.binaryType = 'arraybuffer';
    this.ws = ws;
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`the Freefall brain did not accept a session within ${HANDSHAKE_TIMEOUT_MS}ms`)), HANDSHAKE_TIMEOUT_MS);
      if (typeof timer.unref === 'function') timer.unref();
      ws.addEventListener('open', () => { clearTimeout(timer); resolve(); }, { once: true });
      ws.addEventListener('error', () => { clearTimeout(timer); reject(new Error('could not open the Freefall session socket')); }, { once: true });
    });
    ws.addEventListener('message', event => this._onMessage(event));
    ws.addEventListener('close', () => {
      if (!this.stopped) this._record('closed', { reason: this._closeReason || 'the Freefall session closed' });
      this._settleTask({ status: 'stopped', reason: this._closeReason || 'the session closed' });
    });

    const info = await this.bridge.request('info');
    const displays = Array.isArray(info.displays) ? info.displays : [];
    // Only what this client can actually do. `ax.elements` is deliberately
    // absent: Danavam reads no accessibility tree, so it must not offer a
    // table the brain would then plan `press #N` lines against.
    const capabilities = [];

    this._send('session.create', {
      client: `${CLIENT_NAME}/${this.info.version || '0'}`,
      displays: displays.map(d => ({
        id: Number(d.display_id ?? d.id ?? 1),
        width_pt: Number(d.width_pt ?? 0),
        height_pt: Number(d.height_pt ?? 0),
        scale: Number(d.scale ?? 1),
        origin: [Number(d.x ?? 0), Number(d.y ?? 0)]
      })),
      modes: this.mode === 'dry-run' ? ['dry-run'] : ['dry-run', this.mode],
      mode: this.mode,
      input_backend: this.live ? 'danavam-bridge' : 'dry-run',
      target_app: null,
      capture: 'screen',
      capabilities,
      confirmations: this.confirmations,
      app_notes: this.appNotes,
      platform: this.platform,
      drive_consent: this.mode === 'drive' ? true : undefined,
      owner_nonce: this._nonce,
      owner_proof: ownerProof(this._ownerToken, OWNER_APP_ROLE, this._nonce)
    });

    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('the Freefall brain did not answer session.create')), HANDSHAKE_TIMEOUT_MS);
      if (typeof timer.unref === 'function') timer.unref();
      this._createdResolve = () => { clearTimeout(timer); resolve(); };
      this._createdReject = error => { clearTimeout(timer); reject(error); };
    });
  }

  // ── wire ─────────────────────────────────────────────────────────────

  _send(type, data) {
    if (!this.ws || this.ws.readyState !== 1) return false;
    const envelope = { type, data: {} };
    for (const [key, value] of Object.entries(data || {})) {
      if (value !== undefined) envelope.data[key] = value;
    }
    try { this.ws.send(JSON.stringify(envelope)); return true; } catch { return false; }
  }

  _onMessage(event) {
    if (typeof event.data !== 'string') return; // brain audio: not used here
    let envelope;
    try { envelope = JSON.parse(event.data); } catch { return; }
    const type = envelope && envelope.type;
    const data = (envelope && envelope.data) || {};
    switch (type) {
      case 'session.created': return this._onCreated(data);
      case 'computer.commands': return void this._onCommands(data);
      case 'confirm.request': return void this._onConfirm(data);
      case 'task.updated': return this._onTask(data);
      case 'say': {
        this._lastSay = String(data.text || '');
        this._record('say', { text: this._lastSay });
        return;
      }
      case 'computer.label.updated': {
        this._lastLabel = String(data.label || '');
        this._record('label', { label: this._lastLabel, detail: data.detail || null });
        return;
      }
      case 'computer.safety.started':
      case 'computer.safety.finished':
        this._record('safety', {
          phase: type === 'computer.safety.started' ? 'started' : 'finished',
          cmdId: data.cmd_id || null,
          risk: data.risk ?? null,
          outcome: data.outcome || null,
          reason: data.reason || null
        });
        return;
      case 'error': {
        const code = data.code ? String(data.code) : null;
        const message = String(data.message || 'brain error');
        this._record('error', { source: 'brain', code, message });
        // Audio errors belong to voice input, which this client never sends.
        // Everything else (dry_run_only, missing_key, timeout, task, a provider
        // failure) ends the task: without this the caller would wait out the
        // whole timeout for an answer that is never coming.
        if (!code || !code.startsWith('audio')) {
          this._settleTask({ status: 'failed', reason: message, code });
        }
        return;
      }
      default:
        return;
    }
  }

  _onCreated(data) {
    this.session = data.session || null;
    this.brainName = data.brain || null;
    // Mutual proof: the brain answers over its own role label, so its reply
    // cannot be our own proof played back at us.
    const expected = ownerProof(this._ownerToken, OWNER_BRAIN_ROLE, this._nonce);
    const proof = typeof data.owner_proof === 'string' ? data.owner_proof : '';
    const ok = proof.length === expected.length
      && crypto.timingSafeEqual(Buffer.from(proof, 'utf8'), Buffer.from(expected, 'utf8'));
    if (!ok) {
      const error = new Error('The Freefall brain did not prove it is the one Danavam started; the session was refused.');
      this._closeReason = error.message;
      this._record('error', { source: 'brain', message: error.message });
      if (this._createdReject) { const reject = this._createdReject; this._createdResolve = null; this._createdReject = null; reject(error); }
      this.stop('owner proof mismatch').catch(() => {});
      return;
    }
    this._record('ready', {
      session: this.session,
      brain: this.brainName,
      provider: data.provider || null,
      decider: data.decider || null,
      mode: this.mode,
      app: this.app
    });
    if (this._createdResolve) { const resolve = this._createdResolve; this._createdResolve = null; this._createdReject = null; resolve(); }
  }

  /** Run the lines the brain asked for and report every result back. */
  async _onCommands(data) {
    const cmds = Array.isArray(data.cmds) ? data.cmds : [];
    if (!cmds.length) return;
    this._turnCount++;
    const lines = cmds
      .filter(cmd => cmd && typeof cmd.line === 'string')
      .map(cmd => ({ cmd_id: String(cmd.cmd_id ?? ''), line: cmd.line }));
    let results = [];
    try {
      const reply = await this.bridge.request('exec', { cmds: lines });
      results = Array.isArray(reply.results) ? reply.results : [];
    } catch (error) {
      this._record('error', { source: 'bridge', message: error.message });
      results = lines.map(cmd => ({ cmd_id: cmd.cmd_id, ok: false, at: 0, error: 'bad_command' }));
    }
    this._commandCount += results.filter(result => result && result.ok).length;
    this._record('commands', {
      turn: data.turn || null,
      lines: lines.map(cmd => cmd.line),
      results: results.map(result => ({ cmdId: result.cmd_id, ok: result.ok === true, error: result.error || null }))
    });
    this._send('computer.command.results', { results });
    await this._sendState();
  }

  /**
   * A safety confirmation from the brain. This is the question that used to be
   * swallowed: it is asked through Danavam's approval system and answered
   * within the countdown the brain gave.
   */
  async _onConfirm(data) {
    const confirmId = String(data.confirm_id || '');
    if (!confirmId) return;
    const summary = String(data.summary || 'a desktop action');
    const countdown = Number(data.countdown_s);
    const timeoutMs = Number.isFinite(countdown) && countdown > 0
      ? Math.max(Math.round(countdown * 1000) - 500, 1000)
      : 30000;
    let approved = false;
    let timedOut = false;
    let reason = 'No approval handler: desktop confirmations are refused by default.';
    if (this.approvalHandler) {
      try {
        const decision = await this._withTimeout(this.approvalHandler({
          tool: 'desktop.task',
          category: 'desktop-control',
          summary: `Freefall asks before: ${summary}`,
          sessionId: this.sessionId,
          mode: this.mode,
          app: this.app,
          cmdId: data.cmd_id || null,
          // Freefall enforces this countdown itself: after it the brain moves
          // on and a later "Allow" changes nothing. The handler is told, so the
          // card it shows counts down the real window instead of its own much
          // longer approval timeout and silently going stale.
          timeoutMs
        }), timeoutMs);
        if (decision === true) { approved = true; reason = 'approved'; }
        else if (decision && typeof decision === 'object') {
          approved = decision.approved === true;
          reason = decision.reason || (approved ? 'approved' : 'refused');
        } else { approved = false; reason = 'refused'; }
      } catch (error) {
        approved = false;
        timedOut = Boolean(error && error.code === 'APPROVAL_TIMEOUT');
        const detail = error && error.message ? error.message : String(error || 'unknown error');
        reason = timedOut ? `no answer in time (${detail})` : `approval handler failed (${detail})`;
      }
    }
    this._record('approval', { confirmId, summary, approved, reason, timedOut, cmdId: data.cmd_id || null });
    this._send('confirm.reply', { confirm_id: confirmId, approved });
  }

  _withTimeout(promise, timeoutMs) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
      const error = new Error(`timed out after ${timeoutMs}ms`);
      error.code = 'APPROVAL_TIMEOUT';
      reject(error);
    }, timeoutMs);
      if (typeof timer.unref === 'function') timer.unref();
      Promise.resolve(promise).then(
        value => { clearTimeout(timer); resolve(value); },
        error => { clearTimeout(timer); reject(error); }
      );
    });
  }

  _onTask(data) {
    const taskId = data.task_id;
    const state = String(data.state || '');
    const notes = Array.isArray(data.notes) ? data.notes.map(String) : [];
    this._tasks.set(taskId, { state, title: String(data.title || ''), notes });
    this._record('task', { taskId, state, title: String(data.title || ''), notes, origin: data.origin || null });
    if (state === 'done' || state === 'stopped') {
      this._settleTask({
        status: state,
        taskId,
        title: String(data.title || ''),
        notes
      });
    }
  }

  /** The newest screen frame this session captured, or null while stopped. */
  latestFrame() {
    if (this.stopped || !this._lastFrame) return null;
    return { ...this._lastFrame };
  }

  // ── frames ───────────────────────────────────────────────────────────

  _startFrames() {
    if (this._frameTimer) return;
    const period = Math.max(Math.round(1000 / this.fps), 120);
    const tick = async () => {
      if (this.stopped || this._sending) return;
      this._sending = true;
      try { await this._sendFrame(); } catch (error) {
        this._record('error', { source: 'capture', message: error.message });
      } finally { this._sending = false; }
    };
    this._frameTimer = setInterval(tick, period);
    if (typeof this._frameTimer.unref === 'function') this._frameTimer.unref();
    tick();
  }

  _stopFrames() {
    if (!this._frameTimer) return;
    clearInterval(this._frameTimer);
    this._frameTimer = null;
  }

  /** One JPEG frame, then its metadata. The brain needs the pixels first. */
  async _sendFrame() {
    if (!this.ws || this.ws.readyState !== 1) return;
    const reply = await this.bridge.request('frame', {});
    if (!reply || reply.ok !== true || !reply.jpeg) return;
    const jpeg = Buffer.from(String(reply.jpeg), 'base64');
    if (!jpeg.length) return;
    this._frameSeq = Number(reply.seq) || this._frameSeq + 1;
    const header = Buffer.alloc(MEDIA_HEADER_BYTES);
    header.writeUInt8(MEDIA_KIND_SCREEN, 0);
    header.writeDoubleBE(Date.now() / 1000, 1);
    header.writeUInt32BE(this._frameSeq, 9);
    try { this.ws.send(Buffer.concat([header, jpeg])); } catch { return; }
    const display = reply.display || {};
    this._send('media.frame.meta', {
      seq: this._frameSeq,
      width: Number(reply.width) || undefined,
      height: Number(reply.height) || undefined,
      display: Number.isInteger(display.id) ? display.id : undefined,
      scale: Number(display.scale) || undefined
    });
    this._lastFrame = {
      at: Date.now(),
      buffer: jpeg,
      mime: String(reply.mime || 'image/jpeg').toLowerCase(),
      width: Number(reply.width) || null,
      height: Number(reply.height) || null,
      seq: this._frameSeq
    };
    this._record('frame', { seq: this._frameSeq, bytes: jpeg.length, width: reply.width, height: reply.height });
  }

  async _sendState() {
    try {
      const state = await this.bridge.request('state', {});
      this._send('client.state', {
        held: Array.isArray(state.held) ? state.held : [],
        pointer: state.pointer || { x: 0, y: 0 },
        frontmost_app: this.app || null
      });
    } catch { /* state is a hint, never worth failing a turn for */ }
  }

  // ── tasks ────────────────────────────────────────────────────────────

  /**
   * Give the session a goal and wait for the brain to finish it.
   * Resolves with `{ ok, status, summary, turns, commands, notes, events }`.
   */
  async runTask(goal, { timeoutMs = DEFAULT_TASK_TIMEOUT_MS } = {}) {
    if (!this.started) throw new Error('The desktop session has not started.');
    const text = String(goal || '').trim();
    if (!text) throw new Error('A desktop task needs a goal.');
    const limit = Math.min(Math.max(Math.round(Number(timeoutMs) || DEFAULT_TASK_TIMEOUT_MS), 10000), DEFAULT_TASK_TIMEOUT_MS);
    const startedAt = Date.now();

    this._startFrames();
    await this._sendState();

    const settled = new Promise(resolve => { this._taskWaiters.push(resolve); });
    const timer = setTimeout(() => {
      this._settleTask({ status: 'timeout', reason: `the desktop task did not finish within ${limit}ms` });
    }, limit);
    if (typeof timer.unref === 'function') timer.unref();

    this._send('input.text.append', { text });
    const outcome = await settled;
    clearTimeout(timer);
    this._stopFrames();

    const notes = Array.isArray(outcome.notes) ? outcome.notes : [];
    this._lastErrorCode = outcome.code || null;
    const summary = outcome.reason
      || notes[notes.length - 1]
      || this._lastSay
      || (outcome.status === 'done' ? 'Desktop task finished.' : `Desktop task ${outcome.status}.`);
    return {
      ok: outcome.status === 'done',
      status: outcome.status,
      code: outcome.code || null,
      summary,
      mode: this.mode,
      app: this.app,
      turns: this._turnCount,
      commands: this._commandCount,
      frames: this._frameSeq,
      notes,
      durationMs: Date.now() - startedAt,
      events: this.events.slice(-100)
    };
  }

  _settleTask(outcome) {
    if (!this._taskWaiters.length) return;
    const waiters = this._taskWaiters;
    this._taskWaiters = [];
    for (const resolve of waiters) resolve(outcome);
  }

  // ── stop ─────────────────────────────────────────────────────────────

  /** Stop everything: the agent's input, the socket, the bridge and the brain. */
  async stop(reason = 'stopped by the user') {
    if (this.stopped) return { ok: true, stopped: true };
    this.stopped = true;
    this._closeReason = reason;
    this._stopFrames();
    this._lastFrame = null;
    // Esc twice: the brain drops every pending line and releases what is held.
    this._send('computer.input.nack', { scope: 'escape', cmd_ids: [], released: true });
    this._settleTask({ status: 'stopped', reason });
    if (this.bridge && this.bridge.ready) {
      try { await this.bridge.request('release', {}, { timeoutMs: 5000 }); } catch { /* best effort */ }
    }
    if (this.ws) { try { this.ws.close(); } catch { /* already closing */ } this.ws = null; }
    if (this.bridge) { this.bridge.stop(); this.bridge = null; }
    if (this.brain) {
      const child = this.brain;
      this.brain = null;
      try { child.kill(); } catch { /* already gone */ }
      const killer = setTimeout(() => { try { child.kill('SIGKILL'); } catch { /* gone */ } }, 3000);
      if (typeof killer.unref === 'function') killer.unref();
    }
    this._record('closed', { reason });
    return { ok: true, stopped: true, reason };
  }
}

module.exports = {
  DesktopSession,
  BridgeClient,
  MODES,
  QUIET_MODES,
  MEDIA_HEADER_BYTES,
  MEDIA_KIND_SCREEN,
  DEFAULT_FPS,
  ownerProof,
  freePort,
  waitForPort,
  OWNER_APP_ROLE,
  OWNER_BRAIN_ROLE
};
