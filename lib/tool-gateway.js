/**
 * Tool gateway: the one door every agent tool call goes through during a
 * task. On top of the SmartExecutor's own sandbox, command guard and
 * approvals it adds what a multi-agent run needs:
 *
 *   - per-agent permissions (a reviewer cannot write files or run builds)
 *   - per-agent command policies (read-only roles: an allow-list of
 *     inspection commands, no shell chaining or redirection)
 *   - per-agent write scopes (the Documentation agent writes docs only)
 *   - serialised mutation: one file write / command at a time per task,
 *     while read-only tools of parallel reviewers run concurrently
 *   - a backup of every existing file before Danavam first changes it, and a
 *     change manifest (files that already had the user's uncommitted edits
 *     are flagged), so nothing the user wrote is lost
 *   - a journal (tool_start / tool_end events) used for crash recovery: a
 *     non-idempotent call that was interrupted is never replayed blindly
 *   - budget accounting (tool-call count)
 */

const fs = require('fs');
const path = require('path');
const SmartExecutor = require('../proxy/smart-executor');
const registry = require('./tool-registry');
const { redactValue, redactText } = require('./redact');
const store = require('./atomic-store');
const paths = require('./paths');
const { KEY_ENV, KEY_PATH_ENV } = require('./keys');

const READ_ONLY_COMMANDS = [
  /^git(?:\s+--no-pager)?\s+(?:status|diff|log|show|blame|ls-files|rev-parse|grep|describe|shortlog|branch(?:\s+(?:--list|-a|-r|-v{1,2}))*\s*$|remote\s+-v\s*$)/i,
  /^(?:rg|grep|findstr)\s/i,
  /^(?:ls|dir|tree)(?:\s|$)/i,
  /^(?:cat|type|head|tail|wc)\s/i,
  /^(?:node|npm|npx|pnpm|yarn|python3?|php|composer|pip3?|git)\s+(?:--version|-v|-V)\s*$/i,
  /^npm\s+(?:ls|list|outdated|view|explain|why)\b/i,
  /^npm\s+audit(?:\s+--(?:json|omit=dev|production|audit-level=\w+))*\s*$/i,
  /^(?:pnpm|yarn)\s+(?:list|ls|outdated|why)\b/i,
  /^(?:pnpm|yarn)\s+audit(?:\s+--(?:json|prod|groups\s+\w+))*\s*$/i,
  /^pip3?\s+(?:list|show|check)\b/i,
  /^(?:Get-ChildItem|Get-Content|Select-String)\s/i
];
const SHELL_META = /[;&|`<>\r\n]|\$\(|--output\b/;
// Paths that leave the project: drive or UNC roots, home, parent folders,
// POSIX absolute paths (a second "/" keeps Windows switches like /s legal),
// and environment variables.
const OUTSIDE_PATH = /(?:^|[\s'"=])[a-z]:|(?:^|[\s'"=:])(?:\\\\|~(?=[\\/\s]|$)|\/[^\s/]+\/)|(?:^|[\s'"=:\\/])\.\.(?=[\\/\s'"]|$)|\$env:|\$\{?(?:home|userprofile)\b|%[a-z_]+%/i;

// Danavam's own credentials never reach the project's commands.
const HIDDEN_FROM_COMMANDS = [
  ...Object.values(KEY_ENV), ...Object.values(KEY_PATH_ENV),
  'ANTHROPIC_AUTH_TOKEN', 'DANAVAM_PROXY_TOKEN', 'DANAVAM_CENTER_TOKEN', 'OLLAMA_API_KEY'
];

const NEVER_WRITE = /(?:^|\/)(?:\.git|node_modules|\.danavam)(?:\/|$)/i;

function relInside(root, target) {
  const rel = path.relative(root, target);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return null;
  return rel.split(path.sep).join('/');
}

function loadExecutorConfig(env = process.env) {
  const file = env.DANAVAM_CONFIG_PATH || path.join(paths.danavamHome(env), 'executor-config.json');
  const config = store.readJson(file, {}) || {};
  return typeof config === 'object' ? config : {};
}

/**
 * The executor a task uses. It honours the user's executor config (command
 * allow/block lists, background limits) but always keeps the sandbox on,
 * launches its own browser (never attaches to the user's) and routes every
 * delete / risky-action question through the task's approval engine.
 */
function createTaskExecutor({ task, workingDir, approvals, headless = true, env = process.env, onProcess = null }) {
  const user = loadExecutorConfig(env);
  return new SmartExecutor({
    allowedCommands: user.allowedCommands,
    blockedCommands: user.blockedCommands,
    backgroundMaxMs: user.backgroundMaxMs,
    viewport: user.viewport,
    windowMode: user.windowMode,
    browserType: user.browserType,
    workingDir,
    allowOutsideWorkingDir: false,
    headless,
    showOverlay: !headless,
    browserMode: 'launch',
    quiet: true,
    confirmDeletes: true,
    requireApprovals: true,
    confirmDelete: async info => (await approvals.request({ ...info, category: 'delete', summary: info.command, tool: 'system.exec' })).approved,
    approvalHandler: async info => approvals.request(info),
    hiddenEnv: HIDDEN_FROM_COMMANDS,
    onBackgroundProcess: (phase, info) => {
      try {
        if (phase === 'start') task.recordProcess({ pid: info.pid, id: info.id, sessionId: info.sessionId, command: redactText(String(info.command || '')).slice(0, 300), cwd: info.cwd, startedAt: info.startedAt });
        else task.markProcessEnded(info.pid, { exitCode: info.exitCode });
        if (onProcess) onProcess(phase, info);
      } catch { /* bookkeeping never breaks a command */ }
    }
  });
}

class Mutex {
  constructor() { this._tail = Promise.resolve(); }
  run(fn) {
    const result = this._tail.then(fn, fn);
    this._tail = result.catch(() => {});
    return result;
  }
}

class ToolGateway {
  /**
   * executor      SmartExecutor (createTaskExecutor)
   * task          TaskHandle
   * workingDir    project root (the sandbox)
   * dirtyFiles    project-relative paths with uncommitted user changes at start
   * env           extra command environment (CI=1 ...)
   * validationCommands  exact commands read-only roles may also run
   */
  constructor({ executor, task, workingDir, dirtyFiles = [], env = {}, validationCommands = [], maxResultChars = 12000, isCancelled = () => false }) {
    this.executor = executor;
    this.task = task;
    this.root = path.resolve(workingDir);
    this.dirty = new Set(dirtyFiles.map(f => f.replace(/\\/g, '/')));
    this.env = env;
    this.validationCommands = new Set(validationCommands.map(c => c.trim()));
    this.maxResultChars = maxResultChars;
    this.isCancelled = isCancelled;
    this.mutex = new Mutex();
    this._callSeq = 0;
  }

  sessionId(agentId) {
    return `${this.task.id}:${agentId}`;
  }

  /** Tool definitions an agent may call (dotted names). */
  definitionsFor(role) {
    return registry.functionDefinitions(registry.toolsForPermissions(role.permissions));
  }

  _permissionError(message) {
    const error = new Error(message);
    error.permissionDenied = true;
    return error;
  }

  _checkCommand(role, params) {
    const command = [params.command, ...(Array.isArray(params.args) ? params.args : [])].filter(Boolean).join(' ').trim();
    if (role.commandPolicy === 'none') throw this._permissionError(`The ${role.name} agent may not run commands.`);
    if (role.commandPolicy === 'read-only') {
      if (this.validationCommands.has(command) && role.allowValidation) return;
      if (params.background === true || params.background === 'true') throw this._permissionError(`The ${role.name} agent may not start background commands.`);
      if (OUTSIDE_PATH.test(command)) {
        throw this._permissionError(`The ${role.name} agent is read-only and confined to the project folder: no absolute paths, parent folders (..) or environment variables in its commands. Use system.read for files. Not allowed: ${command}`);
      }
      if (SHELL_META.test(command) || !READ_ONLY_COMMANDS.some(re => re.test(command))) {
        throw this._permissionError(
          `The ${role.name} agent is read-only: it may run inspection commands only (git status/diff/log/show, grep, ls, cat, npm ls/audit, version checks${role.allowValidation ? ', and the project\'s validation commands' : ''}), without chaining or redirection. Not allowed: ${command}`
        );
      }
    }
  }

  _checkWrite(role, params) {
    const target = path.resolve(this.root, String(params.path || ''));
    const rel = relInside(this.root, target);
    if (rel && NEVER_WRITE.test(rel)) throw this._permissionError(`Danavam does not write inside .git, node_modules or .danavam: ${rel}`);
    if (role.writeScope && rel && !role.writeScope.test(rel)) {
      throw this._permissionError(`The ${role.name} agent may only change ${role.writeScopeLabel || 'its own files'}; not ${rel}.`);
    }
    return rel;
  }

  /** Back up an existing file before Danavam changes it the first time. */
  _recordChange(rel, agentId) {
    if (!rel) return;
    const task = this.task.read();
    if (task.changes && task.changes[rel]) return;
    const full = path.join(this.root, rel);
    let existed = false;
    let backup = null;
    try {
      if (fs.statSync(full).isFile()) {
        existed = true;
        backup = 'backups/' + rel;
        fs.mkdirSync(path.dirname(this.task.artifactPath(backup)), { recursive: true });
        fs.copyFileSync(full, this.task.artifactPath(backup));
      }
    } catch { /* new file */ }
    const dirtyBefore = this.dirty.has(rel);
    this.task.update(t => {
      t.changes = t.changes || {};
      if (!t.changes[rel]) t.changes[rel] = { existedBefore: existed, dirtyBefore, backup, firstChangedBy: agentId, firstChangedAt: new Date().toISOString() };
      return t;
    });
    if (dirtyBefore) {
      this.task.event('protected_file', { path: rel, backup }, { agent: agentId, level: 'warn', message: `${rel} had uncommitted changes of yours; a copy was saved before Danavam edited it (${backup}).` });
    }
  }

  _shape(result) {
    // Screenshots are data for a vision model, not for a JSON string that
    // would immediately be truncated; keep the metadata and a short note.
    let shaped = result;
    if (result && typeof result === 'object' && !Array.isArray(result) && typeof result.base64 === 'string' && result.base64.startsWith('data:')) {
      const { base64, ...rest } = result;
      shaped = { ...rest, imageOmitted: true, note: 'Image data omitted from the text result. Save it with the path parameter to keep the JPEG.' };
    }
    let text;
    try { text = JSON.stringify(shaped); } catch { text = String(shaped); }
    text = redactText(text);
    if (text.length > this.maxResultChars) {
      text = text.slice(0, this.maxResultChars) + `… [truncated ${text.length - this.maxResultChars} characters; ask for less, e.g. a smaller maxBytes or a narrower selector]`;
    }
    return text;
  }

  /**
   * Run one tool call for an agent. Resolves { ok, content (string for the
   * model), result?, error? }. Permission and approval refusals are normal
   * results (the model must adapt); a cancelled task rejects.
   */
  async call(role, name, params, { callId = null, agentId = role.id } = {}) {
    if (this.isCancelled()) {
      const error = new Error('Task cancelled');
      error.cancelled = true;
      throw error;
    }
    const mapped = this.executor._mapToolName(name);
    const meta = registry.META[mapped];
    const id = callId || `c${++this._callSeq}`;
    const started = Date.now();
    const args = params && typeof params === 'object' && !Array.isArray(params) ? params : {};
    const journalArgs = redactValue(mapped === 'system.write' || mapped === 'system.edit'
      ? { ...args, content: args.content === undefined ? undefined : `[${String(args.content).length} chars]`, newText: args.newText === undefined ? undefined : `[${String(args.newText).length} chars]`, oldText: args.oldText === undefined ? undefined : `[${String(args.oldText).length} chars]` }
      : args);
    this.task.event('tool_start', { callId: id, tool: mapped, args: journalArgs }, { agent: agentId });
    this.task.addUsage({ toolCalls: 1 });

    const finish = (ok, payload, extra = {}) => {
      this.task.event('tool_end', { callId: id, tool: mapped, ok, ms: Date.now() - started, ...extra }, { agent: agentId, level: ok ? 'info' : 'warn' });
      return payload;
    };

    try {
      if (!meta) throw this._permissionError(`Unknown tool: ${name}`);
      const missing = meta.permissions.filter(p => !role.permissions.includes(p));
      if (missing.length) throw this._permissionError(`The ${role.name} agent is not allowed to use ${mapped} (needs ${missing.join(', ')}).`);
      let rel = null;
      if (mapped === 'system.exec') this._checkCommand(role, args);
      if (mapped === 'system.write' || mapped === 'system.edit') rel = this._checkWrite(role, args);

      const context = { sessionId: this.sessionId(agentId), workingDir: this.root, agent: agentId, taskId: this.task.id, env: this.env };
      const readOnlyExec = mapped === 'system.exec' && role.commandPolicy === 'read-only';
      // Desktop actions and tasks are serialised too, so two agents never
      // fight over the same mouse. desktop.stop stays immediate so it can
      // cancel a long-running task.
      const serialise = meta.mutates && !readOnlyExec &&
        (mapped.startsWith('system.') || (mapped.startsWith('desktop.') && mapped !== 'desktop.stop'));
      const run = async () => {
        if (rel) this._recordChange(rel, agentId);
        return this.executor.execute(mapped, args, context);
      };
      const result = serialise ? await this.mutex.run(run) : await run();
      const extra = {};
      if (mapped === 'system.exec') Object.assign(extra, { exitCode: result.exitCode ?? null, timedOut: result.timedOut || false, background: Boolean(result.id) });
      if (rel) extra.path = rel;
      return finish(true, { ok: true, content: this._shape(result), result }, extra);
    } catch (error) {
      if (error.cancelled) throw error;
      const message = redactText(error.message || String(error));
      const kind = error.permissionDenied ? 'permission' : error.approvalDenied ? 'approval-denied' : error.securityBlock ? 'security' : 'error';
      return finish(false, { ok: false, content: JSON.stringify({ error: message, kind }), error: message, kind }, { error: message.slice(0, 500), kind });
    }
  }

  /** Every file Danavam changed in this task (from the manifest). */
  changes() {
    return this.task.read().changes || {};
  }
}

module.exports = { ToolGateway, createTaskExecutor, loadExecutorConfig, READ_ONLY_COMMANDS, OUTSIDE_PATH, HIDDEN_FROM_COMMANDS, Mutex };
