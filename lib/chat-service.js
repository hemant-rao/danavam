/**
 * Chat service: one running Claude Code turn per chat session, the
 * transcript persisted after every meaningful step, and the small event
 * stream the Command Center sends to the browser.
 *
 * The service never exposes the child process. Stop is a normal method, so
 * the HTTP layer only has to call `stop(id)`.
 */

const path = require('path');
const chatStore = require('./chat-store');
const claude = require('./claude-chat');
const browserTools = require('./browser-tools');
const chromeAttach = require('../proxy/chrome-attach');
const paths = require('./paths');
const store = require('./atomic-store');

class ChatService {
  constructor({ env = process.env, runner = claude.runClaudeTurn, timeoutMs = claude.DEFAULT_TIMEOUT_MS } = {}) {
    this.env = env;
    this.runner = runner;
    this.timeoutMs = timeoutMs;
    this.runs = new Map();
    this._bin = null;
  }

  get bin() {
    if (!this._bin) this._bin = claude.resolveClaudeBin(this.env);
    return this._bin;
  }

  list() {
    return chatStore.listSessions(this.env);
  }

  get(id) {
    return chatStore.readSession(this.env, id);
  }

  isRunning(id) {
    return this.runs.has(id);
  }

  create(input = {}) {
    return chatStore.createSession(this.env, input);
  }

  update(id, patch = {}) {
    const session = this.get(id);
    if (!session) throw notFound();
    const changingRunSettings = patch.workingDir !== undefined || patch.profile !== undefined || patch.permissionMode !== undefined;
    if (changingRunSettings && this.isRunning(id)) {
      const error = new Error('Stop the chat before changing its folder, profile or permission mode');
      error.status = 409;
      throw error;
    }
    if (patch.title !== undefined) {
      const title = String(patch.title || '').replace(/\s+/g, ' ').trim().slice(0, 120);
      session.title = title || 'New chat';
    }
    if (patch.workingDir !== undefined) session.workingDir = chatStore.validateWorkingDir(patch.workingDir);
    if (patch.profile !== undefined) {
      if (!chatStore.PROFILES.includes(patch.profile)) {
        const error = new Error('profile must be danavam or subscription');
        error.status = 400;
        throw error;
      }
      session.profile = patch.profile;
    }
    if (patch.permissionMode !== undefined) {
      if (!chatStore.PERMISSION_MODES.includes(patch.permissionMode)) {
        const error = new Error('Unknown permission mode');
        error.status = 400;
        throw error;
      }
      session.permissionMode = patch.permissionMode;
    }
    chatStore.saveSession(this.env, session);
    return session;
  }

  remove(id) {
    // Mark the run first: its `finally` saves the session, and saving would
    // recreate the folder that is about to be deleted.
    const run = this.runs.get(id);
    if (run) run.deleted = true;
    this.stop(id);
    chatStore.deleteSession(this.env, id);
  }

  stop(id) {
    const run = this.runs.get(id);
    if (!run) return false;
    run.controller.abort();
    if (run.child) claude.killTree(run.child);
    return true;
  }

  stopAll() {
    for (const id of [...this.runs.keys()]) this.stop(id);
  }

  /** Where browser work will happen, for the new-chat hint. */
  browserInfo() {
    const configFile = this.env.DANAVAM_CONFIG_PATH ||
      path.join(paths.danavamHome(this.env), 'executor-config.json');
    const config = store.readJson(configFile, {});
    const fromEnv = String(this.env.DANAVAM_BROWSER || '').trim().toLowerCase();
    const mode = config && ['auto', 'attach', 'launch'].includes(config.browserMode)
      ? config.browserMode
      : ['auto', 'attach', 'launch'].includes(fromEnv) ? fromEnv : 'auto';
    let attachable = false;
    try {
      attachable = chromeAttach.findDebuggableBrowsers({ env: this.env }).length > 0;
    } catch { /* a missing browser is not an error */ }
    let installed = false;
    try {
      const browserType = config && config.browserType ? config.browserType : 'chromium';
      installed = browserType === 'chromium' && Boolean(chromeAttach.findBrowserExecutable({ env: this.env }));
    } catch { /* a missing browser is not an error */ }
    return { mode, attachable, installed, connectCommand: 'danavam browser connect' };
  }

  /**
   * Write the MCP config that gives Claude Code Danavam's browser tools.
   * The file lives in the chat folder and has no secrets: only the local
   * server path, the chat's working directory and its permission mode.
   */
  writeBrowserMcpConfig(session) {
    const file = path.join(chatStore.sessionDir(this.env, session.id), 'browser-mcp.json');
    const env = { DANAVAM_HOME: paths.danavamHome(this.env) };
    for (const key of ['DANAVAM_CONFIG_PATH', 'DANAVAM_CDP_URL', 'DANAVAM_SSRF_GUARD', 'DANAVAM_ALLOW_LOCALHOST']) {
      if (typeof this.env[key] === 'string' && this.env[key]) env[key] = this.env[key];
    }
    store.writeJsonAtomic(file, {
      mcpServers: {
        [browserTools.MCP_SERVER_NAME]: {
          command: process.execPath,
          args: [
            path.join(__dirname, 'browser-mcp.js'),
            '--working-dir', session.workingDir,
            '--permission-mode', session.permissionMode
          ],
          env
        }
      }
    }, { mode: 0o600 });
    return file;
  }

  async info() {
    const version = claude.claudeVersion(this.bin);
    const proxy = await claude.proxyStatus(this.env);
    const danavam = claude.danavamProfileStatus(this.env);
    const danavamAvailable = danavam.mode === 'proxy' ? proxy.ok : Boolean(danavam.mode);
    const danavamHint = !danavam.configured
      ? 'Run `danavam claude <provider>` once'
      : danavam.mode === 'proxy' && !proxy.ok
        ? 'Start it with `danavam proxy start`'
        : null;
    return {
      claude: { available: Boolean(version), version, bin: this.bin },
      proxy,
      browser: this.browserInfo(),
      defaultWorkingDir: chatStore.defaultWorkingDir(this.env),
      profiles: [
        { id: 'danavam', label: 'Danavam settings (proxy or saved Anthropic key)', available: danavamAvailable, hint: danavamHint },
        { id: 'subscription', label: 'Claude login (your plan)', available: true, hint: null }
      ],
      permissionModes: [
        { id: 'default', label: 'Safe (block actions that need approval)' },
        { id: 'acceptEdits', label: 'Auto-accept file edits' },
        { id: 'bypassPermissions', label: 'Full access (no prompts)' },
        { id: 'plan', label: 'Plan only (read-only)' }
      ]
    };
  }

  /**
   * Send one user message and run Claude Code until it stops.
   * Resolves { ok, stopped?, error?, usage?, result? }.
   */
  async send(id, text, { onEvent = () => {}, signal = null } = {}) {
    const session = this.get(id);
    if (!session) throw notFound();
    const clean = String(text || '').trim();
    if (!clean) {
      const error = new Error('Type a message first');
      error.status = 400;
      throw error;
    }
    try {
      chatStore.validateWorkingDir(session.workingDir);
    } catch (error) {
      error.status = 400;
      throw error;
    }
    if (clean.length > 32000) {
      const error = new Error('That message is too long (32,000 characters max). Put the long text in a file and ask Claude to read it.');
      error.status = 400;
      throw error;
    }
    if (this.runs.has(id)) {
      const error = new Error('This chat is still answering. Stop it first.');
      error.status = 409;
      throw error;
    }

    const controller = new AbortController();
    const run = { controller, child: null, startedAt: Date.now() };
    this.runs.set(id, run);
    const abort = () => controller.abort();
    if (signal) {
      if (signal.aborted) controller.abort();
      else signal.addEventListener('abort', abort, { once: true });
    }

    const emit = event => { try { onEvent(event); } catch { /* browser went away */ } };
    const save = () => {
      if (run.deleted) return;
      try { chatStore.saveSession(this.env, session); } catch { /* never lose the turn over a disk hiccup */ }
    };

    const turn = { assistantId: null, assistantText: '', tools: new Map(), sawText: false };

    const finishStream = () => {
      if (turn.assistantId) chatStore.updateMessage(session, turn.assistantId, { status: 'done' });
      turn.assistantId = null;
      turn.assistantText = '';
    };

    const handle = event => {
      switch (event.type) {
        case 'init': {
          if (event.claudeSessionId) session.claudeSessionId = event.claudeSessionId;
          if (event.model) session.model = event.model;
          save();
          emit(event);
          break;
        }
        case 'delta': {
          turn.sawText = true;
          turn.assistantText += event.text;
          if (!turn.assistantId) {
            const item = chatStore.appendMessage(session, { role: 'assistant', text: turn.assistantText, status: 'streaming' });
            turn.assistantId = item.id;
          } else {
            chatStore.updateMessage(session, turn.assistantId, { text: turn.assistantText });
          }
          emit({ type: 'delta', text: event.text, messageId: turn.assistantId });
          break;
        }
        case 'assistant': {
          turn.sawText = true;
          turn.assistantText = event.text;
          if (!turn.assistantId) {
            const item = chatStore.appendMessage(session, { role: 'assistant', text: event.text, status: 'streaming' });
            turn.assistantId = item.id;
          } else {
            chatStore.updateMessage(session, turn.assistantId, { text: event.text });
          }
          emit({ type: 'assistant', text: event.text, messageId: turn.assistantId });
          break;
        }
        case 'tool_start': {
          finishStream();
          const item = chatStore.appendMessage(session, { role: 'tool', name: event.name, toolId: event.id, input: event.input, status: 'running' });
          turn.tools.set(event.id, item.id);
          save();
          emit({ type: 'tool_start', id: event.id, name: event.name, input: event.input, messageId: item.id });
          break;
        }
        case 'tool_end': {
          const messageId = turn.tools.get(event.id) || null;
          if (messageId) {
            chatStore.updateMessage(session, messageId, {
              output: event.output,
              isError: event.isError,
              status: event.isError ? 'error' : 'done'
            });
          }
          save();
          emit({ type: 'tool_end', id: event.id, name: event.name, output: event.output, isError: event.isError, messageId });
          break;
        }
        default:
          emit(event);
      }
    };

    try {
      const user = chatStore.appendMessage(session, { role: 'user', text: clean });
      save();
      emit({ type: 'user', message: user });

      // Give Claude Code Danavam's browser tools. This is optional: if the
      // config cannot be written, the chat still works with Claude Code's own
      // tools.
      let mcpConfig = null;
      let allowedTools = [];
      try {
        mcpConfig = this.writeBrowserMcpConfig(session);
        allowedTools = browserTools.mcpAllowedTools(session.permissionMode);
      } catch (error) {
        mcpConfig = null;
        allowedTools = [];
      }
      const appendSystemPrompt = mcpConfig && session.permissionMode !== 'plan'
        ? browserTools.CHAT_BROWSER_PROMPT
        : null;

      let result = await this.runner({
        session,
        prompt: clean,
        env: this.env,
        signal: controller.signal,
        onEvent: handle,
        onSpawn: child => { run.child = child; },
        bin: this.bin,
        timeoutMs: this.timeoutMs,
        mcpConfig,
        allowedTools,
        appendSystemPrompt
      });

      if (result && result.resumeMissing && session.claudeSessionId) {
        session.claudeSessionId = null;
        save();
        // A failed resume can still have streamed a few tokens. Close that
        // bubble so the new answer does not continue inside it.
        finishStream();
        const note = chatStore.appendMessage(session, {
          role: 'note',
          text: 'The previous Claude conversation was not found. This message starts a fresh context.'
        });
        emit({ type: 'note', text: note.text });
        turn.assistantId = null;
        turn.assistantText = '';
        turn.sawText = false;
        turn.tools.clear();
        result = await this.runner({
          session: { ...session, claudeSessionId: null },
          prompt: clean,
          env: this.env,
          signal: controller.signal,
          onEvent: handle,
          onSpawn: child => { run.child = child; },
          bin: this.bin,
          timeoutMs: this.timeoutMs,
          mcpConfig,
          allowedTools,
          appendSystemPrompt
        });
      }

      if (result && result.stopped) {
        finishStream();
        chatStore.appendMessage(session, { role: 'note', text: 'Stopped by you.' });
        save();
        return { ok: false, stopped: true };
      }

      if (!result || !result.ok) {
        finishStream();
        let message = (result && result.error) || 'Claude Code did not finish.';
        if (session.profile === 'danavam' && /ECONNREFUSED|connection refused|fetch failed|connect ETIMEDOUT/i.test(message)) {
          message += ' Start the local proxy with `danavam proxy start`, then try again.';
        }
        if (session.profile === 'subscription' && /usage limit|weekly limit|rate_limit_error|resets/i.test(message)) {
          message += ' This is your Claude plan limit, not a Danavam problem. The browser tools are ready; ' +
            'use Danavam settings or try again after the reset.';
        }
        chatStore.appendMessage(session, { role: 'error', text: message });
        save();
        return { ok: false, error: message };
      }

      finishStream();
      if (result.result) {
        if (result.result.text && !turn.sawText) {
          const item = chatStore.appendMessage(session, { role: 'assistant', text: result.result.text });
          emit({ type: 'assistant', text: result.result.text, messageId: item.id });
        }
        if (result.result.claudeSessionId) session.claudeSessionId = result.result.claudeSessionId;
        chatStore.addUsage(session, {
          inputTokens: (result.result.usage && result.result.usage.input_tokens) || 0,
          outputTokens: (result.result.usage && result.result.usage.output_tokens) || 0,
          costUsd: result.result.costUsd || 0,
          turns: result.result.turns || 1
        });
        // Claude Code denies risky tools itself in the safer modes. Tell the
        // user why a command did not run instead of leaving a silent failure.
        const denials = Array.isArray(result.result.permissionDenials) ? result.result.permissionDenials : [];
        if (denials.length) {
          const names = [...new Set(denials.map(d => d && d.tool_name).filter(Boolean))];
          const note = 'Claude Code blocked ' + denials.length + ' ' +
            (denials.length === 1 ? 'action that needs approval' : 'actions that need approval') +
            (names.length ? ' (' + names.join(', ') + ')' : '') +
            '. Turn on Full access to allow every action.';
          chatStore.appendMessage(session, { role: 'note', text: note });
          emit({ type: 'note', text: note });
        }
      }
      save();
      return { ok: true, usage: session.usage, result: result.result || null };
    } catch (error) {
      finishStream();
      const message = error && error.message ? error.message : String(error);
      chatStore.appendMessage(session, { role: 'error', text: message });
      save();
      return { ok: false, error: message };
    } finally {
      this.runs.delete(id);
      if (signal) signal.removeEventListener('abort', abort);
      save();
    }
  }
}

function notFound() {
  const error = new Error('No such chat');
  error.status = 404;
  return error;
}

module.exports = { ChatService };
