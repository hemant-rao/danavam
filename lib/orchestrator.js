/**
 * The autonomous engineering pipeline for one task.
 *
 *   PLANNING   discover → analyse → design → plan (→ APPROVAL_REQUIRED: plan approval)
 *   RUNNING    baseline validation → implement each plan step (one mutating agent at a time)
 *              → documentation
 *   VERIFYING  validation ⇄ bounded auto-repair → browser QA (⇄ fix) → parallel reviews
 *              (→ fix blocking findings → re-verify) → acceptance check by QA
 *   COMPLETED  only when the evidence says the work is verified; otherwise FAILED
 *              with the reasons. PAUSED / CANCELLED on request; RECOVERING on resume.
 *
 * Every step is checkpointed in the task. Resuming (after a crash, pause or
 * reboot) skips finished steps, resumes an agent mid-conversation and never
 * repeats an interrupted non-idempotent tool call blindly.
 */

const fs = require('fs');
const path = require('path');

const { STATES, TERMINAL } = require('./task-store');
const { ApprovalEngine } = require('./approvals');
const { ModelRouter, parseModelRef } = require('./llm');
const { discoverProject, describeProject, relevantFiles, gitInfo } = require('./discovery');
const { ROLES, IMPLEMENTERS, EFFORT_RANK, systemPrompt, agentModelRefs } = require('./agents');
const { runAgent, ControlInterrupt, BudgetExceeded } = require('./agent-loop');
const { ToolGateway, createTaskExecutor } = require('./tool-gateway');
const { runValidation, compareWithBaseline } = require('./validation');
const { runBrowserQA } = require('./browser-qa');
const { unifiedDiff } = require('./diff');
const { cleanupRecordedProcesses } = require('./process-utils');
const { buildReport } = require('./report');
const { redactText } = require('./redact');

const RUNNING_HERE = new Set();

const clip = (text, max) => {
  const s = String(text || '');
  return s.length > max ? s.slice(0, max) + `\n… [${s.length - max} more characters]` : s;
};

/** Check and normalise the planner's JSON. */
function normalizeFindings(list, reviewer) {
  return list.filter(f => f && typeof f === 'object').slice(0, 30).map(f => ({
    severity: ['critical', 'high', 'medium', 'low'].includes(f.severity) ? f.severity : 'medium',
    file: f.file ? String(f.file).slice(0, 300) : null,
    line: Number.isInteger(f.line) ? f.line : null,
    title: String(f.title || '').slice(0, 300),
    detail: String(f.detail || '').slice(0, 1500),
    fix: String(f.fix || '').slice(0, 1000),
    reviewer
  }));
}

function validatePlan(json) {
  const errors = [];
  if (!json || typeof json !== 'object') return { plan: null, errors: ['The plan is not a JSON object.'] };
  const steps = Array.isArray(json.steps) ? json.steps : [];
  if (!steps.length) errors.push('The plan has no steps.');
  if (steps.length > 12) errors.push('The plan has more than 12 steps.');
  const ids = new Set();
  const clean = steps.slice(0, 12).map((s, i) => {
    const id = typeof s?.id === 'string' && /^[A-Za-z0-9_-]{1,20}$/.test(s.id) ? s.id : `S${i + 1}`;
    if (ids.has(id)) errors.push(`Duplicate step id ${id}.`);
    ids.add(id);
    return {
      id,
      title: String(s?.title || `Step ${i + 1}`).slice(0, 200),
      agent: IMPLEMENTERS.includes(s?.agent) ? s.agent : 'developer',
      description: String(s?.description || s?.title || '').slice(0, 4000),
      files: Array.isArray(s?.files) ? s.files.filter(f => typeof f === 'string').slice(0, 30) : [],
      dependsOn: Array.isArray(s?.dependsOn) ? s.dependsOn.filter(d => typeof d === 'string') : []
    };
  });
  for (const s of clean) {
    for (const d of s.dependsOn) if (!ids.has(d)) errors.push(`Step ${s.id} depends on unknown step ${d}.`);
  }
  // Topological order; a cycle is an error.
  const order = [];
  const state = new Map();
  const visit = (s, trail) => {
    if (state.get(s.id) === 'done') return;
    if (state.get(s.id) === 'visiting') { errors.push(`Dependency cycle: ${[...trail, s.id].join(' → ')}.`); return; }
    state.set(s.id, 'visiting');
    for (const d of s.dependsOn) { const dep = clean.find(x => x.id === d); if (dep) visit(dep, [...trail, s.id]); }
    state.set(s.id, 'done');
    order.push(s);
  };
  for (const s of clean) visit(s, []);
  const criteria = (Array.isArray(json.acceptanceCriteria) ? json.acceptanceCriteria : []).slice(0, 20).map((c, i) => ({
    id: typeof c?.id === 'string' && c.id ? c.id.slice(0, 20) : `AC${i + 1}`,
    text: String(typeof c === 'string' ? c : c?.text || '').slice(0, 1000),
    verify: ['test', 'command', 'browser', 'review'].includes(c?.verify) ? c.verify : 'review'
  })).filter(c => c.text);
  if (!criteria.length) errors.push('The plan has no acceptance criteria.');
  const browserChecks = (Array.isArray(json.browserChecks) ? json.browserChecks : []).slice(0, 10)
    .filter(c => c && typeof c.path === 'string').map(c => ({ path: c.path.slice(0, 200), expect: String(c.expect || '').slice(0, 500) }));
  return {
    plan: {
      summary: String(json.summary || '').slice(0, 3000),
      acceptanceCriteria: criteria,
      steps: order,
      browserChecks,
      needsBrowser: json.needsBrowser === true || browserChecks.length > 0,
      risks: (Array.isArray(json.risks) ? json.risks : []).map(r => String(r).slice(0, 500)).slice(0, 10)
    },
    errors
  };
}

class TaskRunner {
  /**
   * store       TaskStore
   * task        TaskHandle
   * router      ModelRouter (default: a real one; tests pass a mock)
   * prompt      interactive approval prompt (terminal), optional
   * log         function(line) for live progress, optional
   */
  constructor({ store, task, router = null, prompt = null, log = null, env = process.env, executorFactory = createTaskExecutor }) {
    this.store = store;
    this.task = task;
    this.env = env;
    this.prompt = prompt;
    this.log = typeof log === 'function' ? log : () => {};
    this.executorFactory = executorFactory;
    this.routerOverride = router;
    this.controller = new AbortController();
    this.control = null;
  }

  // ─── control ────────────────────────────────────────────────────────

  _pollControl() {
    if (this.control) return this.control;
    const c = this.task.readControl();
    if (c && (c.command === 'cancel' || c.command === 'pause')) {
      this.control = c;
      this.controller.abort();
      if (c.command === 'cancel' && this.executor) {
        for (const id of this._sessions()) this.executor.stopSessionCommands(id).catch(() => {});
      }
    }
    return this.control;
  }

  _checkControl() {
    const c = this._pollControl();
    if (c) throw new ControlInterrupt(c.command, c.by);
    const over = this.task.budgetExceeded();
    if (over) throw new BudgetExceeded(over);
  }

  _sessions() {
    return [...Object.keys(ROLES), 'validation', 'browser-qa'].map(a => `${this.task.id}:${a}`);
  }

  _setState(state, reason) {
    const current = this.task.read().state;
    if (current !== state) this.task.transition(state, reason);
  }

  _phase(phase) {
    this.task.update(t => { t.phase = phase; return t; });
    this.log({ type: 'phase', phase });
  }

  async _step(id, fn, { summarize = null } = {}) {
    const cp = this.task.checkpoint(id);
    if (cp && cp.status === 'done') return cp.output;
    this._checkControl();
    this.task.setCheckpoint(id, { status: 'running' });
    const output = await fn();
    this.task.setCheckpoint(id, { status: 'done', output: output === undefined ? null : output, summary: summarize ? summarize(output) : null });
    return output;
  }

  // ─── models ─────────────────────────────────────────────────────────

  _candidates(agentId) {
    const opts = this.options;
    const base = this.router.defaultCandidates({ provider: opts.provider || null, model: opts.model || null });
    const refs = { ...agentModelRefs(this.env), ...(opts.models || {}) };
    const own = refs[agentId] ? parseModelRef(refs[agentId], opts.provider || null) : null;
    return own ? [own, ...base.filter(c => !(c.provider === own.provider && c.model === own.model))] : base;
  }

  _visionCandidates() {
    const own = this.options.visionModel ? parseModelRef(this.options.visionModel, this.options.provider || null) : null;
    const base = this._candidates('browser');
    return own ? [own, ...base] : base;
  }

  async _agent(roleId, key, userText, { useTools = true, maxTurns = null } = {}) {
    const role = ROLES[roleId];
    const budgets = this.task.read().options.budgets || {};
    this.log({ type: 'agent', agent: role.name, key });
    const result = await runAgent({
      router: this.router,
      candidates: this._candidates(roleId),
      role,
      gateway: useTools ? this.gateway : null,
      task: this.task,
      key,
      systemText: systemPrompt(role, { workingDir: this.workingDir }),
      userText,
      maxTurns: Math.min(maxTurns || role.maxTurns, budgets.maxAgentTurns || 30),
      signal: this.controller.signal,
      checkControl: () => this._pollControl(),
      useTools
    });
    this.task.update(t => {
      t.agents = t.agents || {};
      const a = t.agents[roleId] || { runs: 0, turns: 0, toolCalls: 0, models: [] };
      a.runs += result.resumed ? 0 : 1;
      a.turns += result.resumed ? 0 : result.turns;
      a.toolCalls += result.resumed ? 0 : result.toolCalls;
      const m = result.provider ? `${result.provider}:${result.model}` : null;
      if (m && !a.models.includes(m)) a.models.push(m);
      t.agents[roleId] = a;
      return t;
    });
    return result;
  }

  // ─── evidence helpers ──────────────────────────────────────────────

  _projectBrief(maxFiles = 150) {
    return describeProject(this.discovery, { maxFiles });
  }

  _dirtyNote() {
    const dirty = this.dirtyFiles;
    return dirty.length
      ? `Files with the user's own uncommitted changes (keep their edits; prefer system.edit; a backup is taken automatically): ${dirty.slice(0, 40).join(', ')}`
      : 'The working tree had no uncommitted changes when the task started.';
  }

  _commandsNote() {
    const cmds = this.discovery.commands.validation;
    return cmds.length ? `Project validation commands: ${cmds.map(c => c.command).join(' ; ')}` : 'The project declares no lint/test/build commands.';
  }

  _changesDiff(maxChars = 60000) {
    const changes = this.task.read().changes || {};
    const parts = [];
    const stats = [];
    for (const [rel, info] of Object.entries(changes)) {
      const full = path.join(this.workingDir, rel);
      let before = null;
      let after = null;
      try { if (info.backup) before = fs.readFileSync(this.task.artifactPath(info.backup), 'utf8'); } catch { /* none */ }
      try { after = fs.readFileSync(full, 'utf8'); } catch { /* deleted */ }
      if (!info.existedBefore) before = null;
      const d = unifiedDiff(before, after, { oldName: 'a/' + rel, newName: 'b/' + rel });
      if (!d.text) continue;
      parts.push(d.text);
      stats.push({ path: rel, added: d.added, removed: d.removed, created: !info.existedBefore, deleted: after === null, dirtyBefore: info.dirtyBefore, backup: info.backup });
    }
    const text = parts.join('\n');
    return { text, clipped: clip(text, maxChars), stats };
  }

  _validationSummary(v) {
    if (!v) return 'not run';
    if (!v.results.length) return 'no validation commands';
    return v.results.map(r => `${r.ok ? 'PASS' : r.skipped ? 'SKIP' : 'FAIL'} ${r.command}${r.ok ? '' : ` [${r.failureClass}]`}`).join('\n');
  }

  _compactValidation(v) {
    return {
      ran: v.ran, passed: v.passed, failed: v.failed, skipped: v.skipped,
      results: v.results.map(r => ({ id: r.id, kind: r.kind, command: r.command, required: r.required, ok: r.ok, skipped: r.skipped || false, couldNotVerify: r.couldNotVerify || false, exitCode: r.exitCode, timedOut: r.timedOut, durationMs: r.durationMs, failureClass: r.failureClass, excerpt: r.excerpt ? r.excerpt.slice(0, 4000) : null, logArtifact: r.logArtifact }))
    };
  }

  async _validate(label) {
    return this._step(`validate:${label}`, async () => {
      const v = await runValidation({
        executor: this.executor,
        commands: this.discovery.commands.validation.filter(c => !(c.kind === 'audit' && this.options.audit === false)),
        task: this.task,
        workingDir: this.workingDir,
        sessionId: `${this.task.id}:validation`,
        label,
        isCancelled: () => Boolean(this._pollControl())
      });
      this._checkControl();
      return this._compactValidation(v);
    }, { summarize: v => `${v.passed}/${v.ran} passed` });
  }

  // ─── the pipeline ──────────────────────────────────────────────────

  async _discover() {
    const cached = this.task.checkpoint('discover');
    if (cached && cached.status === 'done') {
      try {
        this.discovery = JSON.parse(fs.readFileSync(this.task.artifactPath('discovery.json'), 'utf8'));
        this.dirtyFiles = cached.output.dirtyFiles || [];
        return;
      } catch { /* re-discover below */ }
    }
    await this._step('discover', async () => {
      const discovery = await discoverProject(this.workingDir);
      this.task.writeArtifact('discovery.json', discovery);
      const dirtyFiles = discovery.git.isRepo && discovery.git.root
        ? discovery.git.changes.map(c => path.relative(this.workingDir, path.join(discovery.git.root, c.file)).split(path.sep).join('/')).filter(f => f && !f.startsWith('..'))
        : [];
      this.discovery = discovery;
      this.dirtyFiles = dirtyFiles;
      this.task.event('discovery', {
        frameworks: discovery.frameworks.map(f => f.name), languages: discovery.languages.slice(0, 5).map(l => l.name),
        validation: discovery.commands.validation.map(c => c.command), dev: discovery.commands.dev?.command || null,
        dirtyFiles: dirtyFiles.length
      }, { agent: 'analyst', message: `Project: ${discovery.frameworks.map(f => f.name).join(', ') || discovery.primaryLanguage || 'unknown'}; ${discovery.commands.validation.length} validation command(s)` });
      return { dirtyFiles, frameworks: discovery.frameworks.map(f => f.name) };
    }, { summarize: o => `frameworks: ${o.frameworks.join(', ') || 'none'}` });
  }

  /** A UI someone opens in a browser (not an API-only server). */
  _isWebProject() {
    const d = this.discovery;
    if (!d.commands.dev) return false;
    if (d.frameworks.some(f => f.kind === 'frontend' || f.kind === 'fullstack')) return true;
    return d.files.some(f => /(?:^|\/)(?:public|static|views|templates|www)\/.*\.(?:html?|ejs|hbs|pug|njk|jinja2?|twig)$/i.test(f));
  }

  async _plan() {
    const objective = this.task.read().objective;
    const effort = this.options.effort || 'medium';
    const hints = relevantFiles(this.discovery, objective);
    const analysis = await this._step('analyze', async () => {
      const r = await this._agent('analyst', 'analyst', [
        `Objective:\n${objective}`,
        `Project overview:\n${this._projectBrief()}`,
        hints.length ? `Files whose names match the objective: ${hints.join(', ')}` : '',
        this._dirtyNote()
      ].filter(Boolean).join('\n\n'));
      return clip(r.text, 12000);
    }, { summarize: t => t.slice(0, 200) });

    const design = EFFORT_RANK[effort] >= EFFORT_RANK.medium
      ? await this._step('design', async () => {
        const r = await this._agent('architect', 'architect', [
          `Objective:\n${objective}`, `Analysis:\n${clip(analysis, 8000)}`, `Project overview:\n${this._projectBrief(60)}`
        ].join('\n\n'));
        return clip(r.text, 8000);
      }, { summarize: t => t.slice(0, 200) })
      : null;

    return this._step('plan', async () => {
      let feedback = '';
      for (let attempt = 1; attempt <= 2; attempt++) {
        const r = await this._agent('planner', `planner-${attempt}`, [
          `Objective:\n${objective}`,
          `Analysis:\n${clip(analysis, 8000)}`,
          design ? `Design:\n${clip(design, 6000)}` : '',
          `Project overview:\n${this._projectBrief(60)}`,
          this._commandsNote(),
          this._isWebProject() ? `This is a web project; the app can be started with: ${this.discovery.commands.dev.command || 'a static server'}.` : 'This is not a web UI project (no browser checks needed).',
          feedback
        ].filter(Boolean).join('\n\n'), { useTools: false });
        const { plan, errors } = validatePlan(r.json);
        if (plan && !errors.length) {
          this.task.writeArtifact('plan.json', plan);
          this.task.event('plan', { steps: plan.steps.map(s => `${s.id} ${s.agent}: ${s.title}`), criteria: plan.acceptanceCriteria.map(c => c.text) }, { agent: 'planner', message: `Plan: ${plan.steps.length} step(s), ${plan.acceptanceCriteria.length} acceptance criteria` });
          return plan;
        }
        feedback = `Your previous plan was invalid: ${errors.join(' ')} Fix these problems.`;
        this.task.event('plan_invalid', { attempt, errors }, { agent: 'planner', level: 'warn', message: 'The plan was invalid: ' + errors.join(' ') });
      }
      // Planner failed twice: a single, honest step with the objective as its criterion.
      const fallback = validatePlan({
        summary: 'Fallback plan (the planner did not produce a valid plan).',
        acceptanceCriteria: [{ id: 'AC1', text: objective, verify: 'review' }],
        steps: [{ id: 'S1', title: 'Implement the objective', agent: 'developer', description: objective }]
      }).plan;
      this.task.writeArtifact('plan.json', fallback);
      return fallback;
    }, { summarize: p => `${p.steps.length} steps` });
  }

  async _approvePlan(plan) {
    if (!this.options.approvePlan) return;
    await this._step('approve-plan', async () => {
      const summary = `${plan.summary}\nSteps: ${plan.steps.map(s => `${s.id} ${s.title}`).join('; ')}\nAcceptance: ${plan.acceptanceCriteria.map(c => c.text).join('; ')}`;
      const decision = await this.approvals.request({ category: 'plan', summary, tool: 'plan', agent: 'planner' });
      if (!decision.approved) {
        const error = new Error('The plan was not approved: ' + (decision.reason || 'rejected'));
        error.planRejected = true;
        throw error;
      }
      return { approvedBy: decision.by };
    });
  }

  async _implement(plan) {
    const objective = this.task.read().objective;
    const done = [];
    for (const step of plan.steps) {
      const summary = await this._step(`implement:${step.id}`, async () => {
        this._phase(`implement:${step.id}`);
        const r = await this._agent(step.agent, `implement-${step.id}`, [
          `Objective:\n${objective}`,
          `Plan summary: ${plan.summary}`,
          `Acceptance criteria:\n${plan.acceptanceCriteria.map(c => `- ${c.id}: ${c.text}`).join('\n')}`,
          `YOUR STEP ${step.id}: ${step.title}\n${step.description}${step.files.length ? `\nLikely files: ${step.files.join(', ')}` : ''}`,
          done.length ? `Steps already done:\n${done.map(d => `- ${d}`).join('\n')}` : '',
          `Analysis (excerpt):\n${clip(this.analysis, 4000)}`,
          this._dirtyNote(),
          this._commandsNote(),
          `Project overview:\n${this._projectBrief(80)}`
        ].filter(Boolean).join('\n\n'));
        return clip(r.text, 3000);
      }, { summarize: t => t.slice(0, 200) });
      done.push(`${step.id} ${step.title}: ${String(summary).slice(0, 400)}`);
    }
    return done;
  }

  /**
   * Validation ⇄ repair. Returns the last validation and the repair history.
   */
  async _verifyAndRepair(label, baseline) {
    const budgets = this.task.read().options.budgets || {};
    const maxRepairs = Number.isInteger(budgets.maxRepairAttempts) ? budgets.maxRepairAttempts : 3;
    const history = [];
    let lastSignature = null;
    for (let attempt = 0; ; attempt++) {
      this._setState(STATES.VERIFYING, `validation (${label}${attempt ? ', after repair ' + attempt : ''})`);
      this._phase(`verify:${label}:${attempt}`);
      const v = await this._validate(`${label}-${attempt}`);
      const cmp = compareWithBaseline(baseline, v);
      const fixPreexisting = this.options.fixPreexisting !== false;
      // C039: Skip timeouts ("could not verify") from repair targets - they're not actionable failures
      const actionableTargets = [...cmp.regressions, ...(fixPreexisting ? cmp.stillFailing : [])].filter(t => !t.couldNotVerify);
      const targets = actionableTargets;
      if (!targets.length) return { validation: v, comparison: cmp, history, exhausted: false };
      if (attempt >= maxRepairs) {
        this.task.event('repair_exhausted', { label, attempts: attempt, failing: targets.map(t => t.command) }, { level: 'warn', message: `Still failing after ${attempt} repair attempt(s): ${targets.map(t => t.command).join(', ')}` });
        return { validation: v, comparison: cmp, history, exhausted: true };
      }
      const signature = targets.map(t => `${t.id}:${t.failureClass}:${String(t.excerpt || '').slice(0, 300)}`).join('|');
      const sameAsBefore = signature === lastSignature;
      lastSignature = signature;
      this._setState(STATES.RUNNING, `repairing ${targets.length} failing command(s)`);
      const note = await this._step(`repair:${label}:${attempt + 1}`, async () => {
        this._phase(`repair:${label}:${attempt + 1}`);
        const r = await this._agent('developer', `repair-${label}-${attempt + 1}`, [
          `Objective:\n${this.task.read().objective}`,
          'These project checks fail. Find the root cause and fix it in the code (do not weaken, skip or delete tests, and do not change the check commands).',
          ...targets.map(t => `Command: ${t.command}\nFailure type: ${t.failureClass}${cmp.regressions.includes(t) ? ' (passed before Danavam\'s changes — a regression)' : ' (already failing before Danavam\'s changes)'}\nOutput excerpt:\n${t.excerpt}`),
          history.length ? `Earlier repair attempts:\n${history.map(h => `- attempt ${h.attempt}: ${h.summary}`).join('\n')}` : '',
          sameAsBefore ? 'IMPORTANT: the previous attempt did not change the failure at all. Re-read the failing code and the full error, and try a different approach.' : '',
          this._dirtyNote(),
          'Run the failing command yourself to confirm your fix before you finish.'
        ].filter(Boolean).join('\n\n'));
        return clip(r.text, 1500);
      }, { summarize: t => t.slice(0, 200) });
      history.push({ attempt: attempt + 1, failing: targets.map(t => t.command), summary: String(note).slice(0, 400) });
    }
  }

  async _browserQA(plan, round = 0) {
    const enabled = this.options.browser === true || (this.options.browser !== false && this._isWebProject() && plan.needsBrowser !== false);
    if (!enabled) return { skipped: this._isWebProject() ? 'Browser QA was turned off.' : 'Not a web UI project (no browser QA needed).' };
    return this._step(round ? `browser-qa:${round}` : 'browser-qa', async () => {
      this._setState(STATES.VERIFYING, 'browser QA');
      this._phase('browser-qa');
      const interactive = round === 0 && plan.browserChecks.some(c => c.expect) && EFFORT_RANK[this.options.effort || 'medium'] >= EFFORT_RANK.medium
        ? async (app) => {
          const r = await this._agent('browser', 'browser-flows', [
            `Base URL of the running app: ${app.baseUrl}`,
            `Objective that was implemented:\n${this.task.read().objective}`,
            `Checks to perform:\n${plan.browserChecks.map(c => `- ${c.path}: ${c.expect || 'loads correctly'}`).join('\n')}`,
            `Acceptance criteria:\n${plan.acceptanceCriteria.filter(c => c.verify === 'browser').map(c => `- ${c.id}: ${c.text}`).join('\n') || '(none specific to the browser)'}`
          ].join('\n\n'));
          const json = r.json || {};
          return { checks: Array.isArray(json.checks) ? json.checks.slice(0, 20) : [], consoleErrors: json.consoleErrors || [], failedRequests: json.failedRequests || [], finished: r.finished, text: r.json ? null : clip(r.text, 2000) };
        }
        : null;
      const report = await runBrowserQA({
        executor: this.executor,
        router: this.router,
        candidates: this._visionCandidates(),
        discovery: this.discovery,
        plan,
        task: this.task,
        workingDir: this.workingDir,
        objective: this.task.read().objective,
        sessionId: `${this.task.id}:browser-qa`,
        signal: this.controller.signal,
        isCancelled: () => Boolean(this._pollControl()),
        vision: this.options.vision !== false,
        interactive
      });
      this._checkControl();
      return report;
    }, { summarize: r => r.skipped || `${(r.routes || []).filter(x => x.passed).length}/${(r.routes || []).length} routes passed` });
  }

  async _fixBrowserIssues(qa, attempt) {
    const issues = (qa.issues || []).filter(i => i.severity === 'high' || i.severity === 'medium');
    if (!issues.length) return null;
    this._setState(STATES.RUNNING, 'fixing browser QA findings');
    return this._step(`qa-fix:${attempt}`, async () => {
      const implementer = this.discovery.frameworks.some(f => f.kind === 'frontend') ? 'frontend' : 'developer';
      const r = await this._agent(implementer, `qa-fix-${attempt}`, [
        `Objective:\n${this.task.read().objective}`,
        'Browser QA of the running app found these problems. Fix their root causes in the code:',
        issues.slice(0, 25).map(i => `- [${i.severity}] ${i.text}${i.evidence ? `\n  evidence: ${clip(i.evidence, 800)}` : ''}`).join('\n'),
        qa.app?.output ? `App output:\n${clip(qa.app.output, 3000)}` : '',
        this._dirtyNote(),
        this._commandsNote()
      ].filter(Boolean).join('\n\n'));
      return clip(r.text, 1500);
    });
  }

  async _reviews(plan, diffText) {
    const effort = this.options.effort || 'medium';
    const reviewers = ['reviewer', 'security', 'performance'].filter(id => EFFORT_RANK[ROLES[id].effort] <= EFFORT_RANK[effort]);
    const audit = (this.finalValidation?.results || []).find(r => r.kind === 'audit');
    return this._step('review', async () => {
      this._setState(STATES.VERIFYING, 'reviews');
      this._phase('review');
      // Read-only reviewers run in parallel; their tools cannot change anything.
      const outputs = await Promise.all(reviewers.map(async id => {
        const r = await this._agent(id, `review-${id}`, [
          `Objective:\n${this.task.read().objective}`,
          `Plan: ${plan.summary}\nAcceptance criteria:\n${plan.acceptanceCriteria.map(c => `- ${c.id}: ${c.text}`).join('\n')}`,
          `The change (unified diff of every file Danavam changed):\n${diffText || '(no file changes)'}`,
          id === 'security' && audit ? `Dependency audit (${audit.command}): ${audit.ok ? 'no vulnerabilities reported' : clip(audit.excerpt, 3000)}` : ''
        ].filter(Boolean).join('\n\n'));
        const findings = Array.isArray(r.json?.findings) ? normalizeFindings(r.json.findings, id) : [];
        return { reviewer: id, findings, summary: r.json?.summary ? String(r.json.summary).slice(0, 1500) : clip(r.text, 1500), parsed: Boolean(r.json) };
      }));
      return outputs;
    }, { summarize: o => o.map(x => `${x.reviewer}: ${x.findings.length}`).join(', ') });
  }

  _blockingFindings(findings) {
    return findings.filter(f => f.severity === 'critical' || f.severity === 'high' || (this.options.effort === 'high' && f.severity === 'medium'));
  }

  async _fixFindings(findings) {
    const blocking = this._blockingFindings(findings);
    if (!blocking.length) return null;
    this._setState(STATES.RUNNING, 'fixing review findings');
    return this._step('review-fix', async () => {
      this._phase('review-fix');
      const r = await this._agent('developer', 'review-fix', [
        `Objective:\n${this.task.read().objective}`,
        'Reviewers found these problems in your change. Fix each one that is real; if one is wrong, explain why in your summary instead of changing code.',
        blocking.map(f => `- [${f.severity}] (${f.reviewer}) ${f.title} — ${f.file || '?'}${f.line ? ':' + f.line : ''}\n  ${f.detail}\n  suggested fix: ${f.fix}`).join('\n'),
        this._dirtyNote(),
        this._commandsNote()
      ].join('\n\n'));
      return { summary: clip(r.text, 2000), addressed: blocking.length };
    });
  }

  /**
   * After the developer's fix, the reviewers who raised blocking findings
   * look again. A finding counts as fixed only when its reviewer no longer
   * reports it; an answer that cannot be read keeps the findings open.
   * C040: Stop if the same finding appears twice (same file, title, severity).
   */
  async _recheckFindings(blocking, diffText, recheckCount = 1) {
    const byReviewer = new Map();
    for (const f of blocking) {
      if (!byReviewer.has(f.reviewer)) byReviewer.set(f.reviewer, []);
      byReviewer.get(f.reviewer).push(f);
    }
    return this._step(`review-recheck-${recheckCount}`, async () => {
      this._setState(STATES.VERIFYING, 'checking the review fixes');
      this._phase('review');
      const results = await Promise.all([...byReviewer].map(async ([id, list]) => {
        const r = await this._agent(id, `review-recheck-${id}-${recheckCount}`, [
          `Objective:\n${this.task.read().objective}`,
          'RECHECK. You reported the problems below in an earlier review. The developer has changed the code since. Check each one against the current change. In "findings", report only the problems that are STILL present (same severity), plus any new critical or high problem the fix introduced. Return an empty findings list if every problem is fixed.',
          list.map(f => `- [${f.severity}] ${f.title} — ${f.file || '?'}${f.line ? ':' + f.line : ''}\n  ${f.detail}`).join('\n'),
          `The change now (unified diff of every file Danavam changed):\n${diffText || '(no file changes)'}`
        ].join('\n\n'));
        const parsed = Array.isArray(r.json?.findings);
        return {
          reviewer: id,
          findings: parsed ? normalizeFindings(r.json.findings, id) : list,
          summary: r.json?.summary ? String(r.json.summary).slice(0, 1500) : clip(r.text, 1500),
          parsed
        };
      }));
      // C040: Check if any finding appears twice (same file, title, severity)
      const prevRecheck = this.task.checkpoint(`review-recheck-${recheckCount - 1}`);
      if (prevRecheck && prevRecheck.output && recheckCount > 1) {
        const prevFindings = prevRecheck.output.flatMap(r => r.findings);
        const currentFindings = results.flatMap(r => r.findings);
        for (const curr of currentFindings) {
          const match = prevFindings.find(p =>
            p.file === curr.file &&
            p.title === curr.title &&
            p.severity === curr.severity
          );
          if (match) {
            this.task.event('review_stalled', {
              reviewer: curr.reviewer,
              finding: { file: curr.file, title: curr.title, severity: curr.severity },
              recheckCount
            }, { level: 'warn', message: `Review stalled: same finding reported ${recheckCount} times: ${curr.title} (${curr.file})` });
            // Return the results but mark that we've stalled
            return results.map(r => ({ ...r, stalled: true }));
          }
        }
      }
      return results;
    }, { summarize: o => o.map(x => `${x.reviewer}: ${x.findings.length} open`).join(', ') });
  }

  async _acceptance(plan, evidence) {
    return this._step('acceptance', async () => {
      this._setState(STATES.VERIFYING, 'acceptance check');
      this._phase('acceptance');
      const r = await this._agent('qa', 'acceptance', [
        `Objective:\n${this.task.read().objective}`,
        `Acceptance criteria:\n${plan.acceptanceCriteria.map(c => `- ${c.id} [verify by ${c.verify}]: ${c.text}`).join('\n')}`,
        `Validation results (final):\n${this._validationSummary(evidence.validation)}`,
        evidence.browser ? `Browser QA: ${evidence.browser}` : 'Browser QA: not run',
        `Review findings still open:\n${evidence.openFindings.length ? evidence.openFindings.map(f => `- [${f.severity}] ${f.title} (${f.file || '?'})`).join('\n') : 'none'}`,
        `Files changed: ${evidence.files.map(f => `${f.path} (+${f.added}/-${f.removed})`).join(', ') || 'none'}`,
        `The change:\n${clip(evidence.diff, 30000) || '(no file changes)'}`
      ].join('\n\n'));
      const byId = new Map((Array.isArray(r.json?.criteria) ? r.json.criteria : []).map(c => [String(c.id), c]));
      return {
        criteria: plan.acceptanceCriteria.map(c => {
          const verdict = byId.get(c.id);
          const status = ['met', 'unmet', 'unverified'].includes(verdict?.status) ? verdict.status : 'unverified';
          return { ...c, status, evidence: verdict ? String(verdict.evidence || '').slice(0, 1500) : 'The QA agent gave no verdict for this criterion.' };
        }),
        summary: r.json?.summary ? String(r.json.summary).slice(0, 2000) : clip(r.text, 2000),
        parsed: Boolean(r.json)
      };
    });
  }

  async _docs(plan, diffText) {
    if (EFFORT_RANK[this.options.effort || 'medium'] < EFFORT_RANK.medium || this.options.docs === false) return null;
    if (!diffText) return null;
    return this._step('docs', async () => {
      this._phase('docs');
      const r = await this._agent('docs', 'docs', [
        `Objective:\n${this.task.read().objective}`,
        `Plan: ${plan.summary}`,
        `The change:\n${clip(diffText, 20000)}`,
        `Documentation files in the project: ${this.discovery.files.filter(f => /\.(?:md|mdx|rst)$/i.test(f)).slice(0, 40).join(', ') || 'none'}`
      ].join('\n\n'));
      return clip(r.text, 1500);
    });
  }

  // ─── run ───────────────────────────────────────────────────────────

  async run() {
    const task = this.task;
    if (RUNNING_HERE.has(task.id)) throw new Error(`Task ${task.id} is already running in this process`);
    let lock;
    try {
      lock = task.acquireRunLock();
    } catch (error) {
      if (error.code === 'ELOCKED') throw new Error(`Task ${task.id} is already running (${error.message}).`);
      throw error;
    }
    RUNNING_HERE.add(task.id);
    let watcher = null;
    try {
      let t = task.read();
      if (TERMINAL.has(t.state)) return t;
      this.options = t.options || {};
      this.workingDir = t.workingDir;
      if (!fs.existsSync(this.workingDir)) throw new Error('The project folder no longer exists: ' + this.workingDir);

      // A previous pause/cancel request was for the previous run.
      const pending = task.readControl();
      if (pending && pending.command === 'pause') task.clearControl();
      if (pending && pending.command === 'cancel') {
        task.clearControl();
        task.transition(STATES.CANCELLED, `cancelled by ${pending.by || 'user'} before it ran`);
        return task.read();
      }

      if (t.state !== STATES.QUEUED) {
        task.transition(STATES.RECOVERING, lock.takenOver ? `previous run (pid ${lock.previous?.pid}) stopped unexpectedly` : `resuming from ${t.state}`);
        const leftovers = await cleanupRecordedProcesses(t.processes);
        for (const p of leftovers) if (p.action !== 'not-ours') task.markProcessEnded(p.pid, { cleanup: p.action });
        task.event('recovery', { takenOver: lock.takenOver, previousOwner: lock.previous || null, processes: leftovers }, { level: 'warn', message: `Recovering: ${leftovers.filter(p => p.action === 'stopped').length} leftover process(es) stopped` });
        // Any checkpoint still "running" was interrupted: it runs again (its
        // agent resumes from its saved conversation).
        task.update(x => {
          for (const cp of Object.values(x.checkpoints || {})) if (cp.status === 'running') cp.status = 'interrupted';
          return x;
        });
      }

      this.router = this.routerOverride || new ModelRouter({
        env: this.env,
        onEvent: e => task.event(e.type, e, { agent: e.agent || null, level: e.type === 'llm_error' ? 'warn' : 'info' })
      });
      const approvalPolicy = this.options.approvalPolicy || 'queue';
      this.approvals = new ApprovalEngine({
        policy: approvalPolicy,
        allow: this.options.allow || [],
        task,
        prompt: this.prompt,
        timeoutMs: this.options.approvalTimeoutMs || 30 * 60 * 1000,
        isCancelled: () => Boolean(this._pollControl()),
        onStateChange: async () => {
          const before = task.read().state;
          if (before !== STATES.APPROVAL_REQUIRED) task.transition(STATES.APPROVAL_REQUIRED, 'waiting for approval');
          return async () => {
            const now = task.read().state;
            if (now === STATES.APPROVAL_REQUIRED && before !== STATES.APPROVAL_REQUIRED) task.transition(before, 'approval answered');
          };
        }
      });
      this.executor = this.executorFactory({ task, workingDir: this.workingDir, approvals: this.approvals, headless: this.options.headless !== false, env: this.env });
      watcher = setInterval(() => this._pollControl(), 400);
      if (watcher.unref) watcher.unref();

      await this._pipeline();
      return task.read();
    } catch (error) {
      return this._finishWithError(error);
    } finally {
      if (watcher) clearInterval(watcher);
      if (this.executor) {
        try { await this.executor.closeAllSessions(); } catch { /* best effort */ }
      }
      // Background processes are stopped above; mark any the task still lists.
      try {
        const leftover = (task.read().processes || []).filter(p => !p.endedAt);
        for (const p of leftover) task.markProcessEnded(p.pid, { cleanup: 'stopped at task end' });
      } catch { /* ignore */ }
      RUNNING_HERE.delete(task.id);
      lock.release();
    }
  }

  _finishWithError(error) {
    const task = this.task;
    const state = task.read().state;
    if (TERMINAL.has(state)) return task.read();
    if (error instanceof ControlInterrupt) {
      task.clearControl();
      if (error.kind === 'pause') {
        task.transition(STATES.PAUSED, `paused by ${error.by || 'user'}`);
      } else {
        task.update(t => { t.result = { ...(t.result || {}), verdict: 'cancelled' }; return t; });
        task.transition(STATES.CANCELLED, `cancelled by ${error.by || 'user'}`);
        this._writeReport('cancelled');
      }
      return task.read();
    }
    const message = redactText(error.message || String(error));
    const kind = error instanceof BudgetExceeded ? 'budget' : error.planRejected ? 'plan-rejected' : error.errorClass ? `provider:${error.errorClass}` : 'error';
    task.update(t => { t.error = { kind, message: message.slice(0, 2000), at: new Date().toISOString() }; t.result = { ...(t.result || {}), verdict: 'failed' }; return t; });
    task.event('error', { kind, message }, { level: 'error', message: `Task failed: ${message}` });
    task.transition(STATES.FAILED, message.slice(0, 300));
    this._writeReport('failed');
    return task.read();
  }

  _writeReport(verdict) {
    try {
      const { markdown, json } = buildReport({ task: this.task.read(), events: this.task.events({ limit: 5000 }), artifacts: this.task.listArtifacts(), verdictOverride: verdict });
      this.task.writeArtifact('report.md', markdown);
      this.task.writeArtifact('report.json', json);
    } catch (error) {
      this.task.event('report_error', { message: error.message }, { level: 'warn' });
    }
  }

  async _pipeline() {
    const task = this.task;
    // ── PLANNING ──
    this._setState(STATES.PLANNING, 'analysing the project');
    this._phase('discover');
    await this._discover();
    // Every agent tool call goes through this gateway (permissions, backups, journal).
    this.gateway = new ToolGateway({
      executor: this.executor,
      task,
      workingDir: this.workingDir,
      dirtyFiles: this.dirtyFiles,
      env: { CI: '1', FORCE_COLOR: '0' },
      validationCommands: this.discovery.commands.validation.map(c => c.command),
      isCancelled: () => this._pollControl()?.command === 'cancel'
    });
    this._phase('plan');
    this.analysis = (task.checkpoint('analyze') || {}).output || '';
    const plan = await this._plan();
    this.analysis = (task.checkpoint('analyze') || {}).output || '';
    await this._approvePlan(plan);

    // ── RUNNING ──
    this._setState(STATES.RUNNING, 'implementing the plan');
    this._phase('baseline');
    const baseline = await this._validate('baseline');
    await this._implement(plan);
    let diff = this._changesDiff();
    await this._docs(plan, diff.clipped);

    // ── VERIFYING ──
    let verification = await this._verifyAndRepair('post-change', baseline);
    this.finalValidation = verification.validation;

    let qa = await this._browserQA(plan);
    const budgets = task.read().options.budgets || {};
    const qaFixLimit = Math.min(2, budgets.maxRepairAttempts ?? 3);
    for (let attempt = 1; qa && !qa.skipped && !qa.passed && attempt <= qaFixLimit; attempt++) {
      const fixed = await this._fixBrowserIssues(qa, attempt);
      if (!fixed) break;
      verification = await this._verifyAndRepair(`post-qa-${attempt}`, baseline);
      this.finalValidation = verification.validation;
      // A fresh QA run after the fix (its own checkpoint, so resume is exact).
      qa = await this._browserQA(plan, attempt);
    }

    diff = this._changesDiff();
    const isBlocking = f => f.severity === 'critical' || f.severity === 'high';

    const reviews = await this._reviews(plan, diff.clipped);
    const findings = reviews.flatMap(r => r.findings);
    const fix = await this._fixFindings(findings);
    let recheck = null;
    let recheckCount = 1;
    if (fix) {
      verification = await this._verifyAndRepair('post-review', baseline);
      this.finalValidation = verification.validation;
      diff = this._changesDiff();
      // C040: Loop rechecks up to 2 times, stop if same finding appears twice
      while (recheckCount <= 2) {
        recheck = await this._recheckFindings(this._blockingFindings(findings), diff.clipped, recheckCount);
        const stalled = recheck?.some(r => r.stalled);

        if (stalled) {
          this.task.event('review_loop_stalled', { recheckCount, findings: recheck.flatMap(r => r.findings) }, { level: 'warn', message: `Review loop stalled after ${recheckCount} recheck(s) - same finding(s) persist` });
          break;
        }
        const blocking = recheck.flatMap(r => r.findings).filter(isBlocking);
        if (!blocking.length) break; // All fixed
        if (recheckCount === 1) {
          // Fix again for second recheck
          await this._fixFindings(findings);
          diff = this._changesDiff();
          verification = await this._verifyAndRepair(`post-review-recheck-${recheckCount}`, baseline);
          this.finalValidation = verification.validation;
        }
        recheckCount++;
      }
    }
    const blockingOpen = recheck ? recheck.flatMap(r => r.findings).filter(isBlocking) : findings.filter(isBlocking);

    const browserSummary = qa && !qa.skipped
      ? `${qa.passed ? 'PASSED' : 'FAILED'} — app ${qa.app?.baseUrl || 'not started'}; ${(qa.routes || []).map(r => `${r.path}: ${r.passed ? 'ok' : r.issues.map(i => i.text).join('; ')}`).join(' | ')}; visual verification ${qa.visual?.performed ? 'performed' : 'NOT performed (' + (qa.visual?.reason || 'unknown') + ')'}${qa.interactive ? '; flows: ' + qa.interactive.checks.map(c => `${c.name}=${c.passed ? 'pass' : 'FAIL'}`).join(', ') : ''}`
      : qa?.skipped || null;
    const acceptance = await this._acceptance(plan, { validation: this.finalValidation, browser: browserSummary, openFindings: blockingOpen, files: diff.stats, diff: diff.text });

    // ── verdict ──
    const cmp = verification.comparison;
    const reasons = [];
    if (cmp.regressions.length) reasons.push(`checks that passed before now fail: ${cmp.regressions.map(r => r.command).join(', ')}`);
    if (cmp.stillFailing.length && this.options.fixPreexisting !== false) reasons.push(`checks still failing: ${cmp.stillFailing.map(r => r.command).join(', ')}`);
    if (qa && !qa.skipped && !qa.passed) reasons.push('browser QA found problems');
    if (qa && qa.skipped && this.options.browser === true) reasons.push('browser QA was required but could not run: ' + qa.skipped);
    if (blockingOpen.length) reasons.push(`${blockingOpen.length} blocking review finding(s) open`);
    const unmet = acceptance.criteria.filter(c => c.status !== 'met');
    if (unmet.length) reasons.push(`acceptance criteria not verified: ${unmet.map(c => `${c.id} (${c.status})`).join(', ')}`);
    const verified = reasons.length === 0;

    task.update(t => {
      t.result = {
        verdict: verified ? 'verified' : 'needs-attention',
        reasons,
        plan: { summary: plan.summary, steps: plan.steps.map(s => ({ id: s.id, title: s.title, agent: s.agent })) },
        acceptance: acceptance.criteria,
        acceptanceSummary: acceptance.summary,
        validation: { baseline: this._compactValidation(baseline), final: this.finalValidation, regressions: cmp.regressions.map(r => r.command), stillFailing: cmp.stillFailing.map(r => r.command), fixed: cmp.fixed.map(r => r.command), repairs: verification.history, exhausted: verification.exhausted },
        browser: qa ? (qa.skipped ? { skipped: qa.skipped } : { passed: qa.passed, app: qa.app, routes: (qa.routes || []).map(r => ({ path: r.path, status: r.status, passed: r.passed, issues: r.issues, screenshots: r.screenshots, overflowMobile: r.overflowMobile, consoleErrors: r.consoleErrors, failedRequests: r.failedRequests })), visual: qa.visual, interactive: qa.interactive || null }) : null,
        reviews: reviews.map(r => ({ reviewer: r.reviewer, summary: r.summary, findings: r.findings })),
        reviewFix: fix,
        reviewRecheck: recheck,
        openFindings: blockingOpen,
        files: diff.stats,
        finishedAt: new Date().toISOString()
      };
      return t;
    });
    task.writeArtifact('changes.diff', diff.text || '');
    // Files changed by commands (formatters, installs) rather than by Danavam's file tools.
    const git = await gitInfo(this.workingDir).catch(() => ({ isRepo: false }));
    if (git.isRepo) {
      const known = new Set([...this.dirtyFiles, ...Object.keys(task.read().changes || {})]);
      const other = git.changes.map(c => path.relative(this.workingDir, path.join(git.root, c.file)).split(path.sep).join('/')).filter(f => f && !f.startsWith('..') && !known.has(f));
      task.update(t => { t.result.otherChangedFiles = other.slice(0, 200); return t; });
    }
    task.event('verdict', { verified, reasons }, { level: verified ? 'info' : 'warn', message: verified ? 'Verified: every check passed' : `Needs attention: ${reasons.join('; ')}` });
    task.transition(verified ? STATES.COMPLETED : STATES.FAILED, verified ? 'verified' : reasons.join('; ').slice(0, 300));
    this._writeReport(null);
  }
}

module.exports = { TaskRunner, validatePlan, RUNNING_HERE };
