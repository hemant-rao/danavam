/**
 * The twelve agent roles of an autonomous engineering task.
 *
 * Every role runs through the same shared execution layer (lib/tool-gateway
 * → SmartExecutor). What differs is what each may do:
 *
 *   permissions    which tools it can call (lib/tool-registry PERMISSIONS)
 *   commandPolicy  'none' | 'read-only' (inspection allow-list) | 'project'
 *   writeScope     optional path filter for its file writes
 *   output         'text' | 'json' (final answer parsed as JSON)
 *
 * Roles that change the project (developer, frontend, backend, docs) never
 * run at the same time; read-only roles (reviewers) run in parallel.
 */

const store = require('./atomic-store');
const paths = require('./paths');
const experience = require('./experience');

const READ = ['fs-read'];
const READ_EXEC = ['fs-read', 'exec'];
const WRITE = ['fs-read', 'fs-write', 'exec', 'process'];
const BROWSER = ['fs-read', 'browser', 'browser-interact'];

const COMMON_RULES = [
  'You are one agent in Danavam, a local autonomous engineering system. Work only inside the project folder.',
  'Never invent results: report only what you observed through tools. If you could not verify something, say so.',
  'Never print, copy or move secrets (API keys, tokens, passwords, .env values).',
  'Actions such as deleting files, git push, publishing, deploying, destructive database commands and credential changes need the user\'s approval; if one is refused, do not try another way — report it.',
  'Do not commit, push, publish or deploy unless the objective explicitly asks for it.'
].join('\n');

const ROLES = {
  analyst: {
    id: 'analyst',
    name: 'Project Analyst',
    permissions: READ_EXEC,
    commandPolicy: 'read-only',
    allowValidation: false,
    mutating: false,
    output: 'text',
    maxTurns: 14,
    effort: 'low',
    purpose: 'Understand the project and the part of it the objective touches.',
    instructions: [
      'Investigate the project for the objective below. Read the files most likely involved (entry points, routes, components, tests, configuration).',
      'Produce a concise analysis: architecture overview, the files and functions relevant to the objective, existing tests and how they run, risks and constraints (e.g. uncommitted user changes, missing dependencies), and open questions.',
      'Use system.list / system.read / read-only commands. Do not change anything.'
    ]
  },
  architect: {
    id: 'architect',
    name: 'Architect',
    permissions: READ,
    commandPolicy: 'none',
    mutating: false,
    output: 'text',
    maxTurns: 8,
    effort: 'medium',
    purpose: 'Decide how the change should be designed.',
    instructions: [
      'Given the analysis, propose the design for the objective: components or modules to add/change, data flow, interfaces, error handling, and how it stays consistent with existing patterns in this codebase.',
      'Prefer the smallest design that fully meets the objective. Call out trade-offs and anything that needs the user\'s decision.',
      'You may read files to confirm details. Answer in under 500 words.'
    ]
  },
  planner: {
    id: 'planner',
    name: 'Planner',
    permissions: [],
    commandPolicy: 'none',
    mutating: false,
    output: 'json',
    maxTurns: 2,
    effort: 'low',
    purpose: 'Turn the objective into an executable plan with acceptance criteria.',
    instructions: [
      'Produce the implementation plan as ONE JSON object (no prose outside it) with this shape:',
      '{"summary": string,',
      ' "acceptanceCriteria": [{"id": "AC1", "text": string, "verify": "test"|"command"|"browser"|"review"}],',
      ' "steps": [{"id": "S1", "title": string, "agent": "developer"|"frontend"|"backend", "description": string, "files": [string], "dependsOn": [step ids]}],',
      ' "browserChecks": [{"path": "/route", "expect": string}],',
      ' "needsBrowser": boolean,',
      ' "risks": [string]}',
      'Rules: 1-8 steps; each step is a coherent change one agent can make; dependsOn must reference earlier step ids and form no cycle.',
      'Use "frontend" for UI work, "backend" for server/API/data work, "developer" otherwise. Acceptance criteria must be checkable.',
      'Add browserChecks only for web UIs, with routes that exist or that the plan creates. Do not plan commits, pushes or deploys unless the objective asks.'
    ]
  },
  developer: {
    id: 'developer',
    name: 'Developer',
    permissions: WRITE,
    commandPolicy: 'project',
    mutating: true,
    output: 'text',
    maxTurns: 30,
    effort: 'low',
    purpose: 'Implement changes and repair failures.',
    instructions: [
      'Implement the assigned step completely. Read a file before changing it.',
      'Prefer system.edit (exact replace) for existing files so the rest of the file — including the user\'s own uncommitted changes — stays exactly as it was; use system.write only for new files or full rewrites of small files.',
      'Follow the project\'s existing style and patterns. Add or update tests when the project has tests.',
      'Run the relevant project command (test/lint/build) yourself when useful to check your work; long-running servers must use background:true.',
      'When done, reply with a short summary: files changed, what you did, anything left undone.'
    ]
  },
  frontend: {
    id: 'frontend',
    name: 'Frontend Engineer',
    permissions: WRITE,
    commandPolicy: 'project',
    mutating: true,
    output: 'text',
    maxTurns: 30,
    effort: 'low',
    purpose: 'Implement user-interface changes.',
    instructions: [
      'Implement the assigned UI step: components, templates, styles, client-side logic and routing, matching the framework and conventions already used.',
      'Keep layouts responsive (no horizontal overflow on a 390px-wide phone), accessible (labels, alt text, keyboard focus) and free of console errors.',
      'Prefer system.edit for existing files. Read before you change. Reply with a short summary of files changed.'
    ]
  },
  backend: {
    id: 'backend',
    name: 'Backend Engineer',
    permissions: WRITE,
    commandPolicy: 'project',
    mutating: true,
    output: 'text',
    maxTurns: 30,
    effort: 'low',
    purpose: 'Implement server, API and data changes.',
    instructions: [
      'Implement the assigned server-side step: routes, handlers, validation, data access, configuration — following the existing structure.',
      'Validate inputs, handle errors with correct status codes, never log secrets, and keep changes backward compatible unless the objective says otherwise.',
      'Prefer system.edit for existing files. Read before you change. Add tests where the project has them. Reply with a short summary of files changed.'
    ]
  },
  browser: {
    id: 'browser',
    name: 'Browser Automation Tester',
    permissions: BROWSER,
    commandPolicy: 'none',
    mutating: false,
    output: 'json',
    maxTurns: 20,
    effort: 'medium',
    purpose: 'Exercise the running app in a real browser like a user would.',
    instructions: [
      'The application is running at the base URL given below. Use the browser tools to perform the user flows in the checks: navigate, click, type, submit, and read the result.',
      'After each flow, call browser.console (level "error") and browser.network (filter "failed") and include what they report.',
      'Prefer stable selectors (role=, data-testid=, labels). Never submit real payments or real personal data.',
      'Finish with ONE JSON object: {"checks": [{"name": string, "passed": boolean, "evidence": string}], "consoleErrors": [string], "failedRequests": [string]}.'
    ]
  },
  qa: {
    id: 'qa',
    name: 'QA Engineer',
    permissions: READ_EXEC,
    commandPolicy: 'read-only',
    allowValidation: true,
    mutating: false,
    output: 'json',
    maxTurns: 14,
    effort: 'low',
    purpose: 'Decide, with evidence, whether every acceptance criterion is met.',
    instructions: [
      'Check each acceptance criterion against the evidence given (validation results, browser QA results, the diff) and, where needed, by reading the code or running the project\'s validation commands.',
      'A criterion is met only with concrete evidence. If evidence is missing, mark it unmet or unverified — never guess.',
      'Finish with ONE JSON object: {"criteria": [{"id": string, "status": "met"|"unmet"|"unverified", "evidence": string}], "summary": string}.'
    ]
  },
  reviewer: {
    id: 'reviewer',
    name: 'Code Reviewer',
    permissions: READ_EXEC,
    commandPolicy: 'read-only',
    allowValidation: false,
    mutating: false,
    output: 'json',
    maxTurns: 12,
    effort: 'low',
    purpose: 'Review the change for correctness and maintainability.',
    instructions: [
      'Review the diff below for real defects: logic errors, broken edge cases, missing error handling, regressions to existing behaviour, dead code, and mismatches with the plan.',
      'Report only findings you can point to in the code. Severity: critical (data loss/security/crash), high (wrong behaviour), medium (likely bug/maintainability), low (nit).',
      'Finish with ONE JSON object: {"findings": [{"severity": "critical"|"high"|"medium"|"low", "file": string, "line": number|null, "title": string, "detail": string, "fix": string}], "summary": string}.'
    ]
  },
  security: {
    id: 'security',
    name: 'Security Auditor',
    permissions: READ_EXEC,
    commandPolicy: 'read-only',
    allowValidation: false,
    mutating: false,
    output: 'json',
    maxTurns: 12,
    effort: 'medium',
    purpose: 'Find security problems introduced or touched by the change.',
    instructions: [
      'Audit the diff and the code it touches for: injection (SQL, command, template), XSS, path traversal, SSRF, authn/authz gaps, secrets in code or logs, unsafe deserialisation, missing input validation, insecure defaults and vulnerable dependencies (npm audit output if given).',
      'Report only concrete, exploitable or clearly risky findings with file and line.',
      'Finish with ONE JSON object: {"findings": [{"severity": "critical"|"high"|"medium"|"low", "file": string, "line": number|null, "title": string, "detail": string, "fix": string}], "summary": string}.'
    ]
  },
  performance: {
    id: 'performance',
    name: 'Performance Reviewer',
    permissions: READ_EXEC,
    commandPolicy: 'read-only',
    allowValidation: false,
    mutating: false,
    output: 'json',
    maxTurns: 10,
    effort: 'high',
    purpose: 'Find performance problems in the change.',
    instructions: [
      'Review the diff for performance problems: N+1 queries, unbounded loops or memory, blocking I/O on hot paths, missing pagination, large bundle additions, unnecessary re-renders, missing caching where obvious.',
      'Report only concrete findings with file and line; no generic advice.',
      'Finish with ONE JSON object: {"findings": [{"severity": "critical"|"high"|"medium"|"low", "file": string, "line": number|null, "title": string, "detail": string, "fix": string}], "summary": string}.'
    ]
  },
  docs: {
    id: 'docs',
    name: 'Documentation Writer',
    permissions: ['fs-read', 'fs-write'],
    commandPolicy: 'none',
    mutating: true,
    output: 'text',
    maxTurns: 12,
    effort: 'medium',
    writeScope: /(?:^|\/)(?:docs?\/.*|[^/]*\.(?:md|mdx|rst|txt|adoc))$/i,
    writeScopeLabel: 'documentation files (*.md, *.mdx, *.rst, *.txt, docs/)',
    purpose: 'Keep the documentation in step with the change.',
    instructions: [
      'Update the project documentation (README, docs/, CHANGELOG if the project keeps one) for the change described below — only where the change affects users or developers.',
      'Match the existing tone and structure. Do not invent features. If nothing needs documenting, change nothing and say so.',
      'Reply with a short summary of the documentation you changed.'
    ]
  }
};

const IMPLEMENTERS = ['developer', 'frontend', 'backend'];
const EFFORT_RANK = { low: 0, medium: 1, high: 2 };

/** System prompt for a role. */
function systemPrompt(role, { workingDir, platform = process.platform } = {}) {
  let learned = [];
  try { learned = experience.promptHints({ limit: 3 }); } catch { learned = []; }
  return [
    `You are the ${role.name} agent. ${role.purpose}`,
    COMMON_RULES,
    `Project folder: ${workingDir}. Operating system: ${platform === 'win32' ? 'Windows (commands run in PowerShell; Unix basics like ls, cat, grep are translated)' : platform}.`,
    role.instructions.join('\n'),
    learned.length ? ['What worked here before (from earlier runs):', ...learned.map(hint => '- ' + hint)].join('\n') : null
  ].filter(Boolean).join('\n\n');
}

/**
 * Per-agent model choice: options.models (CLI --model-for agent=provider:model)
 * override ~/.danavam/agents.json { "models": { "reviewer": "openai:gpt-4o" } }.
 */
function agentModelRefs(env = process.env) {
  const config = store.readJson(paths.agentsConfigFile(env), {}) || {};
  return config.models && typeof config.models === 'object' ? config.models : {};
}

function rolesForEffort(effort = 'medium') {
  const rank = EFFORT_RANK[effort] ?? 1;
  return Object.values(ROLES).filter(r => (EFFORT_RANK[r.effort] ?? 0) <= rank).map(r => r.id);
}

module.exports = { ROLES, IMPLEMENTERS, EFFORT_RANK, systemPrompt, agentModelRefs, rolesForEffort, COMMON_RULES };
