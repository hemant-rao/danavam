/**
 * Approval engine: which tool calls need a human "yes", and how that yes is
 * obtained. Enforcement happens in the execution layer (SmartExecutor and
 * the orchestrator's tool gateway), never only in a prompt.
 *
 * Categories that always need approval:
 *   delete, git-push, git-history, publish, deploy, database-destructive,
 *   credentials, security-boundary, financial, desktop-control
 *
 * Classification is pattern based. It catches the ordinary ways a model
 * expresses these actions (including launcher wrappers and escapes, through
 * the executor's guard normalisation), but like the command guard it is a
 * safety net, not a sandbox. For untrusted work combine it with an
 * allowedCommands allow-list or the per-agent command policies.
 */

const CATEGORIES = Object.freeze({
  delete: { label: 'Delete files or data', risk: 'high' },
  'git-push': { label: 'Push commits to a git remote', risk: 'high' },
  'git-history': { label: 'Discard or rewrite git history / uncommitted work', risk: 'high' },
  publish: { label: 'Publish a package, image or release', risk: 'critical' },
  deploy: { label: 'Deploy or change a production system', risk: 'critical' },
  'database-destructive': { label: 'Destructive database operation', risk: 'critical' },
  credentials: { label: 'Create, change or store credentials', risk: 'high' },
  'security-boundary': { label: 'Change a security boundary (sandbox, firewall, permissions)', risk: 'critical' },
  financial: { label: 'Payment, purchase or other irreversible external action', risk: 'critical' },
  'desktop-control': { label: 'Control the mouse and keyboard on the real desktop', risk: 'high' },
  // Not a tool action: the orchestrator asks before an approved plan runs
  // (danavam task run --approve-plan).
  plan: { label: 'Approve the plan before Danavam changes any file', risk: 'medium' }
});

// Command patterns are matched against every "guard candidate" of a command
// (as written, with quotes/escapes removed, decoded -EncodedCommand).
const SEG = String.raw`[^;&|\n]*`;
// `git`, then only git's own global options, then the subcommand — so a
// commit message that mentions "push" is not mistaken for a push.
const GIT = String.raw`\bgit(?:\.exe)?(?:\s+(?:-C|-c)\s+\S+|\s+--?[a-z][\w-]*(?:=\S+)?)*\s+`;
const COMMAND_RULES = [
  ['git-push', new RegExp(GIT + String.raw`push\b`, 'i')],
  ['git-history', new RegExp(GIT + String.raw`(?:reset\s+${SEG}--hard|clean\s+-[a-z]*[fdx]|checkout\s+(?:--\s+)?\.(?:\s|$)|restore\s+(?:--staged\s+)?\.(?:\s|$)|stash\s+(?:drop|clear)|branch\s+-D|filter-branch|filter-repo|rebase\b|push\s${SEG}(?:--force|-f\b|--mirror|--delete))`, 'i')],
  ['publish', /\b(?:npm|pnpm|yarn|bun)\s+(?:publish|unpublish|deprecate|dist-tag\s+(?:add|rm))\b|\btwine\s+upload\b|\bcargo\s+publish\b|\bgem\s+push\b|\bdocker\s+(?:image\s+)?push\b|\bpodman\s+push\b|\bgh\s+release\s+(?:create|upload|edit|delete)\b|\bvsce\s+publish\b|\bovsx\s+publish\b|\bpoetry\s+publish\b|\bflit\s+publish\b|\bdotnet\s+nuget\s+push\b/i],
  ['publish', /\b(?:npm|pnpm|yarn|bun)\s+(?:run(?:-script)?\s+)?(?:release|publish|semantic-release)(?::[\w-]+)?(?=\s|$)|\bmake\s+(?:release|publish)\b|\bnpx\s+(?:semantic-release|changeset\s+publish|np)\b/i],
  ['deploy', /\b(?:npm|pnpm|yarn|bun)\s+(?:run(?:-script)?\s+)?deploy(?::[\w-]+)?(?=\s|$)|\bmake\s+deploy\b|(?:^|[\s/\\])deploy(?:\.sh|\.ps1|\.cmd|\.bat)(?=\s|$)|\b(?:vercel|netlify)\b[^;&|\n]*(?:--prod\b|\bdeploy\b)|\bfirebase\s+deploy\b|\bkubectl\s+(?:apply|delete|create|replace|rollout|scale|drain|cordon|patch|set)\b|\bhelm\s+(?:install|upgrade|uninstall|rollback|delete)\b|\bterraform\s+(?:apply|destroy|import|taint)\b|\btofu\s+(?:apply|destroy)\b|\bpulumi\s+(?:up|destroy)\b|\b(?:serverless|sls)\s+(?:deploy|remove)\b|\bheroku\s+\S+|\bfly(?:ctl)?\s+deploy\b|\bgcloud\b[^;&|\n]*\b(?:deploy|delete)\b|\baws\b[^;&|\n]*\b(?:deploy|delete-stack|create-stack|update-stack|terminate-instances|s3\s+rm|s3\s+sync|s3\s+rb)\b|\baz\b[^;&|\n]*\b(?:deploy|delete|create)\b|\bansible-playbook\b|\beb\s+deploy\b|\bwrangler\s+(?:deploy|publish)\b|\bcdk\s+(?:deploy|destroy)\b|\bdocker\s+(?:stack\s+deploy|service\s+(?:update|rm))\b/i],
  ['database-destructive', /\bdrop\s+(?:table|database|schema|collection|index)\b|\btruncate\s+(?:table\s+)?\w|\bdelete\s+from\s+[\w."`\[\]]+\s*(?:;|"|'|$)|\bdropdb\b|\bmongo(?:sh)?\b[^;&|\n]*dropDatabase|\bdropDatabase\s*\(|\bdb\.\w+\.(?:drop|deleteMany|remove)\s*\(|\bflushall\b|\bflushdb\b|\bmigrate:(?:fresh|reset|rollback)\b|\bprisma\s+(?:migrate\s+reset|db\s+push\s+[^;&|\n]*--force-reset)|\bdb:(?:drop|reset|schema:load)\b|\bmanage\.py\s+(?:flush|reset_db)\b|\bsequelize\s+db:drop\b|\balembic\s+downgrade\b/i],
  ['credentials', /\bgit\s+config\b[^;&|\n]*\bcredential|\bgit\s+credential\b|\b(?:npm|yarn|pnpm)\s+(?:login|adduser|logout|token)\b|\bgh\s+auth\b|\bdocker\s+login\b|\baws\s+configure\b|\bgcloud\s+auth\b|\baz\s+login\b|\bsetx\b[^;&|\n]*(?:key|token|secret|pass)|\[environment\]::setenvironmentvariable\([^)]*(?:key|token|secret|pass)|\bssh-keygen\b|\bssh-add\b|\bssh-copy-id\b|\bgpg\b[^;&|\n]*--(?:gen-key|full-generate-key|import|delete-secret)|\bcmdkey\b|\bsecurity\s+(?:add|delete)-(?:generic|internet)-password\b|\bdanavam\s+(?:keys|setup|claude|config\s+--show)\b|\bkeytool\b[^;&|\n]*-(?:genkey|import|delete)/i],
  ['security-boundary', /\bdanavam\s+(?:executor\s+config|autostart|browser\s+(?:connect|mode))\b|\/v1\/tools\/config\b|executor-config\.json|\bset-executionpolicy\b|\bnetsh\s+(?:advfirewall|firewall)\b|\bufw\s+(?:disable|allow|delete|reset)\b|\biptables\b|\bfirewall-cmd\b|\bchmod\s+(?:-r\s+)?(?:[0-7]?777|a\+rwx|o\+w)\b|\bicacls\b[^;&|\n]*\/grant\b|\bset-mppreference\b|\badd-mppreference\b|\bsetenforce\s+0\b|\bvisudo\b|\busermod\b|\bnet\s+(?:user|localgroup)\b|\badd-localgroupmember\b|\bcsrutil\b|\bspctl\s+--master-disable\b|\breg\s+add\b[^;&|\n]*\bhklm\b/i],
  ['financial', /\bstripe\s+(?:charges|payment_intents|transfers|payouts|refunds)\s+create\b|\bpaypal\b[^;&|\n]*\bpay/i]
];

// Files whose change alters credentials, CI/CD or Danavam's own security setup.
const WRITE_RULES = [
  ['credentials', /(?:^|[\\/])\.env(?:\.[\w.-]+)?$|\.(?:pem|key|p12|pfx|jks|keystore|ppk)$|(?:^|[\\/])(?:id_rsa|id_ed25519|id_ecdsa|id_dsa)(?:\.pub)?$|(?:^|[\\/])\.(?:npmrc|pypirc|netrc|pgpass|git-credentials|dockercfg)$|(?:^|[\\/])(?:credentials|secrets?)(?:\.[\w-]+)?\.(?:json|ya?ml|toml|ini|xml)$|(?:^|[\\/])\.(?:aws|ssh|gnupg|docker|kube)[\\/]/i],
  ['deploy', /(?:^|[\\/])\.github[\\/]workflows[\\/]|(?:^|[\\/])\.gitlab-ci\.ya?ml$|(?:^|[\\/])\.circleci[\\/]|(?:^|[\\/])azure-pipelines\.ya?ml$|(?:^|[\\/])Jenkinsfile$|(?:^|[\\/])(?:vercel\.json|netlify\.toml|fly\.toml|app\.yaml|serverless\.ya?ml|Procfile)$|\.tf$/i],
  ['security-boundary', /(?:^|[\\/])\.danavam[\\/]|executor-config\.json$|(?:^|[\\/])\.git[\\/](?:config|hooks[\\/])/i]
];

// Visible text / selectors of buttons that spend money or cannot be undone.
const FINANCIAL_TEXT = /\b(?:buy(?:\s+now)?|purchase|pay(?:\s+now)?|checkout|check\s+out|place\s+(?:my\s+)?order|order\s+now|complete\s+(?:order|purchase|payment)|confirm\s+(?:order|purchase|payment)|subscribe|upgrade\s+plan|start\s+(?:paid\s+)?subscription|donate|send\s+money|transfer\s+funds|wire|withdraw|delete\s+(?:my\s+)?account|close\s+(?:my\s+)?account|deactivate\s+account|cancel\s+subscription)\b/i;

const severity = { critical: 3, high: 2, medium: 1, low: 0 };

/**
 * Categories a shell command falls into. `candidates` are the normalised
 * forms from SmartExecutor#_guardCandidates (or just [command]).
 */
function classifyCommand(command, candidates = null) {
  const forms = Array.isArray(candidates) && candidates.length ? candidates : [String(command || '')];
  const hits = [];
  for (const [category, pattern] of COMMAND_RULES) {
    if (!hits.includes(category) && forms.some(form => pattern.test(form))) hits.push(category);
  }
  return hits;
}

function classifyWritePath(filePath) {
  const p = String(filePath || '');
  return WRITE_RULES.filter(([, pattern]) => pattern.test(p)).map(([category]) => category);
}

function classifyBrowserAction(toolName, params = {}) {
  const texts = [];
  if (['browser.click', 'browser.hover'].includes(toolName)) texts.push(params.selector);
  if (toolName === 'browser.type' && params.pressEnter) texts.push(params.selector);
  if (toolName === 'composite.search_and_click') texts.push(params.searchText, params.selector);
  if (toolName === 'composite.fill_form' && params.submit) {
    texts.push(params.submitSelector);
    for (const f of Array.isArray(params.fields) ? params.fields : []) texts.push(f && f.selector);
  }
  if (toolName === 'browser.hover') return [];
  return texts.some(t => typeof t === 'string' && FINANCIAL_TEXT.test(t.replace(/[-_]/g, ' '))) ? ['financial'] : [];
}

/**
 * Classify one tool call. Returns null (no approval needed) or
 * { category, categories, risk, label, summary }.
 */
function classifyToolCall(toolName, params = {}, { candidates = null } = {}) {
  let categories = [];
  let summary = '';
  if (toolName === 'system.exec') {
    const command = [params.command, ...(Array.isArray(params.args) ? params.args : [])].filter(Boolean).join(' ');
    categories = classifyCommand(command, candidates);
    summary = command;
  } else if (toolName === 'system.write' || toolName === 'system.edit') {
    categories = classifyWritePath(params.path);
    summary = `${toolName === 'system.edit' ? 'edit' : params.append ? 'append to' : 'write'} ${params.path}`;
  } else if (toolName.startsWith('browser.') || toolName.startsWith('composite.')) {
    categories = classifyBrowserAction(toolName, params);
    summary = `${toolName} ${params.searchText || params.selector || params.submitSelector || ''}`.trim();
  } else if (toolName === 'desktop.act' || toolName === 'desktop.task') {
    // Every direct desktop action and every desktop task needs a human yes.
    categories = ['desktop-control'];
    if (toolName === 'desktop.task') {
      summary = `desktop.task: ${params.task || ''}`.trim();
    } else {
      const lines = Array.isArray(params.lines) ? params.lines : (typeof params.lines === 'string' ? [params.lines] : []);
      summary = `desktop.act: ${lines.join(' ; ')}`.trim();
    }
  }
  if (!categories.length) return null;
  categories.sort((a, b) => severity[CATEGORIES[b].risk] - severity[CATEGORIES[a].risk]);
  const top = categories[0];
  return { category: top, categories, risk: CATEGORIES[top].risk, label: CATEGORIES[top].label, summary: String(summary).slice(0, 2000) };
}

/**
 * Decides approval requests for one task.
 *
 * policy:
 *   'interactive' — ask the person at the terminal (prompt function). With no
 *                   terminal it falls back to 'queue' when a task store is
 *                   attached, else denies.
 *   'queue'       — record a pending request (dashboard / `danavam task approve`)
 *                   and wait for a decision, up to timeoutMs.
 *   'deny'        — unattended runs: every request is refused (fail closed).
 *   'auto'        — approve every request automatically and record who approved
 *                   it. Use only when the user explicitly trusts the task.
 * allow: categories pre-approved for this task (explicit opt-in, e.g. --allow git-push).
 */
class ApprovalEngine {
  constructor({ policy = 'queue', allow = [], task = null, prompt = null, timeoutMs = 30 * 60 * 1000, pollMs = 500, onStateChange = null, isCancelled = () => false } = {}) {
    if (!['interactive', 'queue', 'deny', 'auto'].includes(policy)) throw new Error('approval policy must be interactive|queue|deny|auto');
    this.policy = policy;
    this.allow = new Set((allow || []).filter(c => CATEGORIES[c]));
    this.task = task;
    this.prompt = typeof prompt === 'function' ? prompt : null;
    this.timeoutMs = timeoutMs;
    this.pollMs = pollMs;
    this.onStateChange = onStateChange;
    this.isCancelled = isCancelled;
    this._queue = Promise.resolve();
  }

  /** Requests are handled one at a time, like the delete dialogs. */
  request(info) {
    const run = () => this._decide(info);
    const result = this._queue.then(run, run);
    this._queue = result.catch(() => {});
    return result;
  }

  async _decide(info) {
    const category = CATEGORIES[info.category] ? info.category : 'security-boundary';
    const base = {
      category,
      risk: CATEGORIES[category].risk,
      label: CATEGORIES[category].label,
      summary: String(info.summary || info.command || '').slice(0, 2000),
      tool: info.tool || null,
      agent: info.agent || null,
      cwd: info.cwd || null
    };
    const record = (status, extra = {}) => {
      if (!this.task) return null;
      const req = this.task.createApproval({ ...base, policy: this.policy });
      this.task.updateApproval(req.id, { status, decidedAt: new Date().toISOString(), ...extra });
      this.task.event('approval_decision', { id: req.id, ...base, status, ...extra }, { agent: base.agent, level: status === 'approved' ? 'info' : 'warn' });
      return req.id;
    };

    if (this.allow.has(category)) {
      const id = record('approved', { decidedBy: 'pre-approved (--allow ' + category + ')' });
      return { approved: true, id, by: 'pre-approved' };
    }
    if (this.policy === 'auto') {
      const id = record('approved', { decidedBy: 'auto-approve', note: 'automatic approval was enabled for this task' });
      return { approved: true, id, by: 'auto-approve' };
    }
    if (this.policy === 'deny') {
      const id = record('rejected', { decidedBy: 'policy', note: 'unattended run: approvals fail closed' });
      return { approved: false, id, by: 'policy', reason: 'This run is unattended (approval policy "deny"), so actions that need approval are refused.' };
    }
    if (this.policy === 'interactive' && this.prompt) {
      let approved = false;
      try { approved = (await this.prompt(base)) === true; } catch { approved = false; }
      const id = record(approved ? 'approved' : 'rejected', { decidedBy: 'terminal' });
      return { approved, id, by: 'terminal', reason: approved ? null : 'The user said no at the terminal.' };
    }
    if (!this.task) {
      return { approved: false, id: null, by: 'policy', reason: 'No way to ask for approval here, so the action was refused.' };
    }
    return this._waitForDecision(base);
  }

  async _waitForDecision(base) {
    const req = this.task.createApproval({ ...base, policy: 'queue', expiresAt: new Date(Date.now() + this.timeoutMs).toISOString() });
    this.task.event('approval_request', { id: req.id, ...base }, { agent: base.agent, level: 'warn', message: `Approval needed: ${base.label} — ${base.summary}` });
    const restore = this.onStateChange ? await this.onStateChange('waiting', req) : null;
    const deadline = Date.now() + this.timeoutMs;
    try {
      for (;;) {
        const decision = this.task.readDecision(req.id);
        if (decision) {
          const status = decision.approved ? 'approved' : 'rejected';
          this.task.updateApproval(req.id, { status, decidedBy: decision.by, decidedAt: decision.at, note: decision.note || '' });
          this.task.event('approval_decision', { id: req.id, ...base, status, decidedBy: decision.by }, { agent: base.agent });
          return { approved: decision.approved === true, id: req.id, by: decision.by, reason: decision.approved ? null : 'The user rejected this action.' };
        }
        if (this.isCancelled()) {
          this.task.updateApproval(req.id, { status: 'expired', note: 'task cancelled' });
          return { approved: false, id: req.id, by: 'cancel', reason: 'The task was cancelled while waiting for approval.' };
        }
        if (Date.now() > deadline) {
          this.task.updateApproval(req.id, { status: 'expired' });
          this.task.event('approval_decision', { id: req.id, ...base, status: 'expired' }, { agent: base.agent, level: 'warn' });
          return { approved: false, id: req.id, by: 'timeout', reason: 'Nobody approved the action in time, so it was refused.' };
        }
        await new Promise(r => setTimeout(r, this.pollMs));
      }
    } finally {
      if (typeof restore === 'function') await restore();
    }
  }
}

module.exports = {
  CATEGORIES,
  COMMAND_RULES,
  FINANCIAL_TEXT,
  classifyCommand,
  classifyWritePath,
  classifyBrowserAction,
  classifyToolCall,
  ApprovalEngine
};
