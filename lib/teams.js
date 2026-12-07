/**
 * The shared multi-agent team engine.
 *
 * One place defines the roles, the built-in teams, the debate prompt and the
 * provider call. `danavam team` uses it, and the proxy's automatic team layer
 * (lib/auto-team.js) uses the same code, so a prompt-triggered debate behaves
 * exactly like one the user starts by hand.
 *
 * The module is deliberately free of CLI state: it only needs a provider key
 * (lib/keys.js), the Danavam home folder (lib/paths.js) and the provider URLs
 * (lib/llm.js).
 */

const fs = require('fs');
const path = require('path');

const { PROVIDERS, providerUrl } = require('./llm');
const { readKey, readDanavamMode } = require('./keys');
const { danavamHome } = require('./paths');
const { readJson } = require('./atomic-store');
const { redactText } = require('./redact');
const freeModels = require('./free-models');

// A debate calls every agent again in every round. Five rounds is plenty for a
// team to converge and keeps an accidental 50-round bill impossible.
const MAX_TEAM_ROUNDS = 5;

// An agent's answer from an older round is clipped before it goes back into the
// next prompt. The current round is kept almost in full so the back-and-forth
// stays accurate without letting the prompt grow without limit.
const TEAM_CURRENT_ROUND_CHARS = 8000;
const TEAM_OLD_ROUND_CHARS = 3000;

const TEAM_ROLES = {
  architect: { name: 'Architect', desc: 'System design, APIs, data models, tech decisions', emoji: '🏗️' },
  coder: { name: 'Coder', desc: 'Implementation, writing code, features, bug fixes', emoji: '💻' },
  reviewer: { name: 'Code Reviewer', desc: 'Code quality, bugs, best practices, standards', emoji: '🔍' },
  tester: { name: 'Tester', desc: 'Unit tests, integration tests, edge cases, coverage', emoji: '🧪' },
  debugger: { name: 'Debugger', desc: 'Root cause analysis, logs, reproducing issues', emoji: '🐛' },
  researcher: { name: 'Researcher', desc: 'Tech research, comparing options, feasibility', emoji: '🔬' },
  security: { name: 'Security', desc: 'Vulnerabilities, auth, encryption, compliance', emoji: '🛡️' },
  optimizer: { name: 'Optimizer', desc: 'Performance, memory, speed, complexity', emoji: '⚡' },
  documenter: { name: 'Documenter', desc: 'Docs, README, API docs, comments', emoji: '📝' },
  devops: { name: 'DevOps', desc: 'CI/CD, deployment, infra, monitoring', emoji: '🚀' },
  lead: { name: 'Team Lead', desc: 'Weighs the team input and makes the final decision', emoji: '🎯' },
  custom: { name: 'Custom Role', desc: 'Define your own', emoji: '✨' }
};

const EFFORT_LEVELS = {
  low: { name: 'Low (Quick)', desc: 'Fast, concise output, minimal reasoning', tokens: 1000 },
  medium: { name: 'Medium (Balanced)', desc: 'Good balance of depth and speed', tokens: 3000 },
  high: { name: 'High (Thorough)', desc: 'Deep analysis, comprehensive, detailed', tokens: 6000 },
  max: { name: 'Maximum (Exhaustive)', desc: 'Exhaustive, leave no stone unturned', tokens: 8000 }
};

const BUILTIN_TEAMS = {
  'pair': {
    name: 'Pair Programming',
    desc: 'Driver + Navigator - classic pair programming',
    agents: [
      { role: 'coder', title: 'Driver', effort: 'high' },
      { role: 'reviewer', title: 'Navigator', effort: 'medium' }
    ]
  },
  'review': {
    name: 'Code Review Squad',
    desc: 'Multi-angle code review: quality + security + performance',
    agents: [
      { role: 'reviewer', title: 'Quality Lead', effort: 'high' },
      { role: 'security', title: 'Security Auditor', effort: 'high' },
      { role: 'optimizer', title: 'Performance', effort: 'medium' }
    ]
  },
  'feature': {
    name: 'Feature Factory',
    desc: 'Full cycle: Design → Code → Test → Document',
    agents: [
      { role: 'architect', title: 'Architect', effort: 'high' },
      { role: 'coder', title: 'Developer', effort: 'high' },
      { role: 'tester', title: 'QA Engineer', effort: 'medium' },
      { role: 'documenter', title: 'Tech Writer', effort: 'low' }
    ]
  },
  'debug': {
    name: 'Debug Squad',
    desc: 'Collaborative debugging with fresh perspectives',
    agents: [
      { role: 'debugger', title: 'Primary Debugger', effort: 'high' },
      { role: 'reviewer', title: 'Fresh Eyes', effort: 'medium' },
      { role: 'architect', title: 'System Thinker', effort: 'high' }
    ]
  },
  'research': {
    name: 'Research Council',
    desc: 'Multiple researchers debate, lead decides',
    agents: [
      { role: 'researcher', title: 'Researcher A', effort: 'high' },
      { role: 'researcher', title: 'Researcher B', effort: 'high' },
      { role: 'lead', title: 'Decision Maker', effort: 'high' }
    ]
  },
  'full': {
    name: 'Full Dev Team',
    desc: 'Complete team: Architect → Code → Review → Test → Secure → Document',
    agents: [
      { role: 'architect', title: 'Lead Architect', effort: 'high' },
      { role: 'coder', title: 'Senior Dev', effort: 'high' },
      { role: 'reviewer', title: 'Code Reviewer', effort: 'medium' },
      { role: 'tester', title: 'QA Lead', effort: 'medium' },
      { role: 'security', title: 'Security Eng', effort: 'medium' },
      { role: 'documenter', title: 'Tech Writer', effort: 'low' }
    ]
  },
  // The generic team used when a prompt asks for independent opinions but
  // does not name a team. The main assistant is the lead: it reads the final
  // positions and decides what to do.
  'debate': {
    name: 'Independent Debate',
    desc: 'Three independent experts challenge the idea, then the main assistant decides',
    agents: [
      { role: 'architect', title: 'Proposer', effort: 'high' },
      { role: 'reviewer', title: 'Critic', effort: 'high' },
      { role: 'researcher', title: 'Researcher', effort: 'high' }
    ]
  }
};

function teamsDir(env = process.env) {
  return path.join(danavamHome(env), 'teams');
}

// Team names become file names: keep them to a safe character set so a
// name such as "../../x" can never point outside ~/.danavam/teams.
function teamSlug(name) {
  const slug = String(name || '').toLowerCase().trim().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 50);
  if (!slug) throw new Error('Team names may use letters, digits, "-" and "_".');
  return slug;
}

function getTeamPath(name, env = process.env) {
  return path.join(teamsDir(env), teamSlug(name) + '.json');
}

function loadTeam(name, env = process.env) {
  let teamPath;
  try { teamPath = getTeamPath(name, env); } catch { return null; }
  const team = readJson(teamPath, null);
  return team && Array.isArray(team.agents) ? team : null;
}

function saveTeam(name, team, env = process.env) {
  const dir = teamsDir(env);
  fs.mkdirSync(dir, { recursive: true });
  const file = getTeamPath(name, env);
  fs.writeFileSync(file, JSON.stringify(team, null, 2), { mode: 0o600 });
  if (process.platform !== 'win32') {
    try { fs.chmodSync(file, 0o600); } catch {}
  }
}

function listTeams(env = process.env) {
  let names = [];
  try { names = fs.readdirSync(teamsDir(env)); } catch { return []; }
  return names
    .filter(f => f.endsWith('.json'))
    .map(f => {
      const team = readJson(path.join(teamsDir(env), f), null);
      return team && Array.isArray(team.agents) ? { ...team, name: f.replace(/\.json$/, '') } : null;
    })
    .filter(Boolean);
}

/**
 * The provider/model chosen by `danavam setup`, with the same fallback the CLI
 * uses for older installs that only have claude-settings.json.
 */
function readMode(env = process.env) {
  const mode = readDanavamMode({ env });
  if (mode) return mode;
  try {
    const settings = readJson(path.join(danavamHome(env), 'claude-settings.json'), null);
    const settingsEnv = settings?.env || {};
    if (settingsEnv.ANTHROPIC_BASE_URL) return { provider: 'nvidia', model: settingsEnv.ANTHROPIC_MODEL || null };
    if (settingsEnv.ANTHROPIC_API_KEY) return { provider: 'anthropic', model: settingsEnv.ANTHROPIC_MODEL || null };
  } catch { /* no profile */ }
  return null;
}

// The provider used when a team member has none (built-in presets).
function defaultTeamProvider(env = process.env) {
  const mode = readMode(env);
  if (mode && PROVIDERS[mode.provider] &&
      (PROVIDERS[mode.provider].keyless || readKey(mode.provider, { env }))) {
    return mode.provider;
  }
  return Object.keys(PROVIDERS).find(id => id !== 'ollama' && readKey(id, { env })) || 'nvidia';
}

function resolveTeamAgent(agent, overrides = {}, env = process.env) {
  const provider = overrides.provider || agent.provider || defaultTeamProvider(env);
  const mode = readMode(env);
  const model = overrides.model || agent.model ||
    (mode?.provider === provider && mode.model ? mode.model : PROVIDERS[provider]?.defaultModel);
  return {
    ...agent,
    provider,
    model,
    role: TEAM_ROLES[agent.role] ? agent.role : 'custom',
    effort: EFFORT_LEVELS[agent.effort] ? agent.effort : 'medium',
    title: String(agent.title || TEAM_ROLES[agent.role]?.name || 'Agent').slice(0, 60)
  };
}

function validateTeamKeys(team, overrides = {}, env = process.env) {
  const missing = [];
  for (const raw of team.agents) {
    const agent = resolveTeamAgent(raw, overrides, env);
    const provider = PROVIDERS[agent.provider];
    if (!provider) {
      missing.push(agent.title + ' (unknown provider ' + agent.provider + ')');
      continue;
    }
    if (!provider.keyless && !readKey(agent.provider, { env })) {
      missing.push(agent.title + ' (' + provider.name + ')');
    }
  }
  return missing;
}

function teamRoundCount(value) {
  if (value === undefined || value === null || value === '') return 1;
  const rounds = Number(value);
  if (!Number.isInteger(rounds) || rounds < 1 || rounds > MAX_TEAM_ROUNDS) {
    throw new Error('--rounds must be a whole number from 1 to ' + MAX_TEAM_ROUNDS + '.');
  }
  return rounds;
}

function clipTeamOutput(text, limit) {
  const value = String(text == null ? '' : text);
  if (value.length <= limit) return value;
  return value.slice(0, limit) + '\n[... ' + (value.length - limit) + ' characters omitted to keep the debate prompt small]';
}

function buildAgentPrompt(agent, task, previousOutputs = [], { round = 1, rounds = 1 } = {}) {
  const roleInfo = TEAM_ROLES[agent.role] || TEAM_ROLES.custom;
  const effortInfo = EFFORT_LEVELS[agent.effort] || EFFORT_LEVELS.medium;
  const debate = rounds > 1;

  let prompt = 'You are ' + agent.title + ', a ' + roleInfo.name.toLowerCase() + '.\n';
  prompt += 'Role: ' + roleInfo.desc + '\n';
  prompt += 'Effort Level: ' + effortInfo.name + ' - ' + effortInfo.desc + '\n\n';
  prompt += 'TASK: ' + task + '\n\n';
  if (debate) {
    prompt += 'DEBATE: round ' + round + ' of ' + rounds + '. Every agent speaks once per round.\n\n';
  }

  if (previousOutputs.length > 0) {
    prompt += debate ? '=== DEBATE SO FAR ===\n\n' : '=== PREVIOUS TEAM MEMBERS\' WORK ===\n\n';
    if (debate) {
      let shownRound = null;
      for (const out of previousOutputs) {
        const outRound = Number.isInteger(out.round) ? out.round : 1;
        if (outRound !== shownRound) {
          shownRound = outRound;
          prompt += '--- Round ' + outRound + ' ---\n\n';
        }
        const limit = outRound === round ? TEAM_CURRENT_ROUND_CHARS : TEAM_OLD_ROUND_CHARS;
        prompt += '### ' + out.agentTitle + ' (' + out.role + ')\n' + clipTeamOutput(out.output, limit) + '\n\n';
      }
    } else {
      previousOutputs.forEach((out, idx) => {
        prompt += '--- ' + (idx + 1) + '. ' + out.agentTitle + ' (' + out.role + ') ---\n' + out.output + '\n\n';
      });
    }
    prompt += '=== YOUR TURN ===\n\n';
  }

  prompt += 'INSTRUCTIONS:\n';
  prompt += '- Apply your expertise as ' + roleInfo.name + '\n';
  prompt += '- Effort: ' + effortInfo.desc + '\n';
  prompt += '- Be specific, actionable, and production-ready\n';
  prompt += '- Output format: Clear sections with headers\n';
  if (debate) {
    prompt += '- This is a debate: say clearly where you agree and where you disagree, and why\n';
    prompt += '- Correct any mistake, including an earlier answer of your own\n';
    prompt += '- Add new information; do not repeat what was already said\n';
    prompt += round < rounds
      ? '- End with the concrete question or decision the next round must settle\n'
      : '- This is the last round: end with your final recommendation and the next action\n';
  }

  if (agent.customPrompt) {
    prompt += '\nADDITIONAL CONTEXT: ' + agent.customPrompt + '\n';
  }

  return prompt;
}

async function callAgentAPI(agent, prompt, { signal = null, timeoutMs = 10 * 60 * 1000, env = process.env } = {}) {
  const provider = PROVIDERS[agent.provider];
  if (!provider) throw new Error('Unknown provider: ' + agent.provider);

  const apiKey = agent.apiKey || readKey(agent.provider, { env });
  if (!apiKey && !provider.keyless) throw new Error('No API key for ' + provider.name + ' (run danavam setup)');

  const effortInfo = EFFORT_LEVELS[agent.effort] || EFFORT_LEVELS.medium;
  const roleName = (TEAM_ROLES[agent.role] || TEAM_ROLES.custom).name;
  let headers;
  let body;

  if (provider.kind === 'anthropic') {
    headers = { 'x-api-key': apiKey, 'anthropic-version': '2023-06-01', 'Content-Type': 'application/json' };
    body = {
      model: agent.model,
      max_tokens: effortInfo.tokens,
      system: 'You are ' + agent.title + ', a ' + roleName + '.',
      messages: [{ role: 'user', content: prompt }]
    };
  } else {
    headers = {
      'Content-Type': 'application/json',
      ...(provider.headers || {})
    };
    if (apiKey) headers.Authorization = 'Bearer ' + apiKey;
    body = {
      model: agent.model,
      max_tokens: effortInfo.tokens,
      messages: [
        { role: 'system', content: 'You are ' + agent.title + ', a ' + roleName + '.' },
        { role: 'user', content: prompt }
      ],
      temperature: 0.3
    };
  }

  const timeout = AbortSignal.timeout(timeoutMs);
  const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;
  let response;
  try {
    response = await fetch(providerUrl(agent.provider, env), {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal: combined
    });
  } catch (error) {
    if (signal?.aborted) throw error;
    const timedOut = error?.name === 'TimeoutError';
    const reason = timedOut ? 'the provider did not answer in time' : (error?.cause?.code || error?.message || 'network error');
    const wrapped = new Error(provider.name + ' request failed: ' + reason);
    // A timeout is not a rate limit: retrying a slow provider on its fallback
    // only doubles the delay before the user sees an answer.
    if (timedOut) wrapped.code = 'ETIMEDOUT';
    throw wrapped;
  }

  if (!response.ok) {
    const err = await response.json().catch(() => ({}));
    const detail = err.error?.message || err.detail || err.message || 'request failed';
    throw new Error(provider.name + ' API error ' + response.status + ': ' + redactText(detail));
  }

  let data;
  try {
    data = await response.json();
  } catch {
    throw new Error(provider.name + ' returned a response that is not JSON');
  }
  let output;
  if (provider.kind === 'anthropic') {
    output = (data.content || []).filter(b => b.type === 'text').map(b => b.text).join('\n') || '(empty answer)';
  } else {
    output = data.choices?.[0]?.message?.content || '(empty answer)';
  }

  // A debate is real provider work. Record it in the same usage ledger as the
  // proxy, so `danavam usage` and the daily limits see automatic and manual
  // team runs too. Never let accounting break the debate.
  try {
    const usage = data.usage || {};
    const system = 'You are ' + agent.title + ', a ' + roleName + '.';
    const inputTokens = Number(usage.prompt_tokens || usage.input_tokens || 0) ||
      freeModels.countTokens(system + prompt);
    const outputTokens = Number(usage.completion_tokens || usage.output_tokens || 0) ||
      freeModels.countTokens(output);
    freeModels.recordUsage({
      provider: agent.provider,
      model: agent.model,
      inputTokens,
      outputTokens
    }, env);
  } catch {
    // Usage accounting is best-effort.
  }

  return output;
}

module.exports = {
  MAX_TEAM_ROUNDS,
  TEAM_CURRENT_ROUND_CHARS,
  TEAM_OLD_ROUND_CHARS,
  TEAM_ROLES,
  EFFORT_LEVELS,
  BUILTIN_TEAMS,
  teamsDir,
  teamSlug,
  getTeamPath,
  loadTeam,
  saveTeam,
  listTeams,
  readMode,
  defaultTeamProvider,
  resolveTeamAgent,
  validateTeamKeys,
  teamRoundCount,
  clipTeamOutput,
  buildAgentPrompt,
  callAgentAPI
};
