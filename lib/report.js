/**
 * The task report (report.md + report.json): what was asked, what was
 * done, the evidence for every claim, and what still needs attention.
 * Everything here comes from the task record and its event log; nothing is
 * inferred.
 */

const { redactText } = require('./redact');

const esc = s => String(s ?? '').replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');

function duration(ms) {
  if (!Number.isFinite(ms) || ms < 0) return '?';
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  return m < 60 ? `${m}m ${s % 60}s` : `${Math.floor(m / 60)}h ${m % 60}m`;
}

function buildReport({ task, events = [], artifacts = [], verdictOverride = null }) {
  const r = task.result || {};
  const verdict = verdictOverride || r.verdict || (task.state === 'COMPLETED' ? 'verified' : task.state.toLowerCase());
  const created = Date.parse(task.createdAt);
  const ended = Date.parse(task.updatedAt);
  const approvals = events.filter(e => e.type === 'approval_decision').map(e => e.data);
  const processes = task.processes || [];
  const llmModels = [...new Set(events.filter(e => e.type === 'llm_call').map(e => `${e.data.provider}:${e.data.model}`))];
  const llmErrors = events.filter(e => e.type === 'llm_error').map(e => e.data);
  const recoveries = events.filter(e => e.type === 'recovery').map(e => e.data);
  const notReplayed = events.filter(e => e.type === 'tool_not_replayed').map(e => e.data);
  const toolFailures = events.filter(e => e.type === 'tool_end' && !e.data.ok).map(e => ({ agent: e.agent, tool: e.data.tool, kind: e.data.kind, error: e.data.error }));
  // C041: Count fallbacks and context compactions
  const fallbackEvents = events.filter(e => e.type === 'llm_fallback').map(e => e.data);
  const compactionEvents = events.filter(e => e.type === 'context_compacted').map(e => e.data);

  const json = {
    schema: 1,
    taskId: task.id,
    title: task.title,
    objective: task.objective,
    workingDir: task.workingDir,
    state: task.state,
    verdict,
    reasons: r.reasons || (task.error ? [task.error.message] : []),
    createdAt: task.createdAt,
    finishedAt: task.updatedAt,
    wallTimeMs: Number.isFinite(ended - created) ? ended - created : null,
    activeMs: (task.activeMs || 0) + (task.runStartedAt ? Date.now() - Date.parse(task.runStartedAt) : 0) || null,
    usage: task.usage,
    models: llmModels,
    agents: task.agents || {},
    plan: r.plan || null,
    acceptance: r.acceptance || [],
    validation: r.validation || null,
    browser: r.browser || null,
    reviews: r.reviews || [],
    files: r.files || [],
    otherChangedFiles: r.otherChangedFiles || [],
    approvals,
    processes,
    recoveries,
    interruptedCallsNotReplayed: notReplayed,
    toolFailures: toolFailures.slice(0, 100),
    providerErrors: llmErrors.slice(0, 50),
    // C041: Add fallback and compaction info
    fallbacks: fallbackEvents.slice(0, 50),
    compactionCount: compactionEvents.length,
    compactionDetails: compactionEvents.slice(0, 20),
    error: task.error || null,
    artifacts
  };

  const L = [];
  const icon = { verified: '✅', 'needs-attention': '⚠️', failed: '❌', cancelled: '⏹' }[verdict] || 'ℹ️';
  L.push(`# Danavam task report — ${task.title}`);
  L.push('');
  L.push(`${icon} **${verdict.toUpperCase()}** · state \`${task.state}\` · task \`${task.id}\``);
  L.push('');
  L.push(`- **Objective:** ${task.objective.replace(/\n+/g, ' ').slice(0, 1500)}`);
  L.push(`- **Project:** \`${task.workingDir}\``);
  L.push(`- **Time:** ${duration(json.wallTimeMs)} wall clock, ${duration(json.activeMs)} active · started ${task.createdAt}`);
  L.push(`- **Usage:** ${task.usage?.llmCalls || 0} model calls, ${(task.usage?.promptTokens || 0) + (task.usage?.completionTokens || 0)} tokens, ${task.usage?.toolCalls || 0} tool calls`);
  L.push(`- **Models:** ${llmModels.join(', ') || 'none'}`);
  // C041: Show fallback and compaction counts
  if (json.fallbacks?.length) L.push(`- **Fallbacks:** ${json.fallbacks.length} (${json.fallbacks.map(f => `${f.from} → ${f.to}`).join(', ')})`);
  if (json.compactionCount) L.push(`- **Context compactions:** ${json.compactionCount}`);
  if (json.reasons.length) {
    L.push('');
    L.push('## Needs attention');
    for (const reason of json.reasons) L.push(`- ${reason}`);
  }
  if (task.error) {
    L.push('');
    L.push(`**Error (${task.error.kind}):** ${task.error.message}`);
  }

  if (r.plan) {
    L.push('');
    L.push('## Plan');
    L.push(r.plan.summary || '');
    L.push('');
    for (const s of r.plan.steps) {
      const cp = (task.checkpoints || {})[`implement:${s.id}`];
      L.push(`- **${s.id}** (${s.agent}) ${s.title} — ${cp ? cp.status : 'not started'}`);
    }
  }

  if (json.acceptance.length) {
    L.push('');
    L.push('## Acceptance criteria');
    L.push('| ID | Criterion | Status | Evidence |');
    L.push('|---|---|---|---|');
    for (const c of json.acceptance) L.push(`| ${esc(c.id)} | ${esc(c.text)} | ${c.status === 'met' ? '✅ met' : c.status === 'unmet' ? '❌ unmet' : '❔ unverified'} | ${esc(String(c.evidence).slice(0, 400))} |`);
    if (r.acceptanceSummary) { L.push(''); L.push(r.acceptanceSummary); }
  }

  if (r.validation) {
    const v = r.validation;
    L.push('');
    L.push('## Validation (project commands)');
    if (!v.final?.results?.length) {
      L.push('The project declares no lint, typecheck, test or build commands, so none were run.');
    } else {
      L.push('| Command | Before | After | Notes |');
      L.push('|---|---|---|---|');
      const before = new Map((v.baseline?.results || []).map(x => [x.id, x]));
      for (const x of v.final.results) {
        const b = before.get(x.id);
        const mark = y => !y ? '—' : y.skipped ? 'skipped' : y.ok ? '✅ pass' : `❌ ${y.failureClass}`;
        L.push(`| \`${esc(x.command)}\` | ${mark(b)} | ${mark(x)} | ${x.logArtifact ? `log: ${x.logArtifact}` : ''} |`);
      }
    }
    if (v.repairs?.length) {
      L.push('');
      L.push(`**Auto-repair:** ${v.repairs.length} attempt(s)${v.exhausted ? ' — limit reached, still failing' : ''}`);
      for (const h of v.repairs) L.push(`- attempt ${h.attempt} (${h.failing.join(', ')}): ${h.summary.replace(/\n+/g, ' ').slice(0, 300)}`);
    }
    if (v.fixed?.length) L.push(`\nFixed checks that were failing before: ${v.fixed.join(', ')}`);
  }

  if (r.browser) {
    L.push('');
    L.push('## Browser QA (real browser)');
    if (r.browser.skipped) {
      L.push(`Not run: ${r.browser.skipped}`);
    } else {
      L.push(`App: ${r.browser.app?.baseUrl || 'did not start'}${r.browser.app?.error ? ` — ${r.browser.app.error}` : ''} · result: ${r.browser.passed ? '✅ passed' : '❌ problems found'}`);
      L.push('');
      L.push('| Route | HTTP | Result | Mobile overflow | Issues | Screenshots |');
      L.push('|---|---|---|---|---|---|');
      for (const x of r.browser.routes || []) {
        L.push(`| ${esc(x.path)} | ${x.status ?? '—'} | ${x.passed ? '✅' : '❌'} | ${x.overflowMobile === null ? '—' : x.overflowMobile ? 'yes' : 'no'} | ${esc(x.issues.map(i => i.text).join('; ').slice(0, 300)) || '—'} | ${[x.screenshots?.desktop, x.screenshots?.mobile].filter(Boolean).map(p => '`' + p.split(/[\\/]/).slice(-1)[0] + '`').join(' ')} |`);
      }
      L.push('');
      if (r.browser.visual?.performed) {
        L.push(`**Visual verification: performed** on ${r.browser.visual.reviews.length} screenshot(s) by ${[...new Set(r.browser.visual.reviews.map(v => v.model))].join(', ')}.`);
        for (const v of r.browser.visual.reviews) L.push(`- ${v.route} (${v.view}): ${v.looksBroken ? '❌ looks broken' : 'no visible defect reported'} — ${esc(v.description).slice(0, 300)}`);
      } else {
        L.push(`**Visual verification: NOT performed.** ${r.browser.visual?.reason || ''} The checks above are automated (HTTP status, rendered text, console, network, overflow), not a visual judgement.`);
      }
      if (r.browser.interactive) {
        L.push('');
        L.push('User flows (Browser Automation agent):');
        for (const c of r.browser.interactive.checks || []) L.push(`- ${c.passed ? '✅' : '❌'} ${c.name} — ${esc(c.evidence).slice(0, 300)}`);
      }
    }
  }

  if (json.reviews.length) {
    L.push('');
    L.push('## Reviews');
    for (const rv of json.reviews) {
      L.push(`**${rv.reviewer}:** ${rv.findings.length} finding(s). ${rv.summary.replace(/\n+/g, ' ').slice(0, 400)}`);
      for (const f of rv.findings) L.push(`- [${f.severity}] ${f.title} — \`${f.file || '?'}${f.line ? ':' + f.line : ''}\``);
    }
    if (r.reviewFix) L.push(`\nBlocking findings were sent back to the Developer (${r.reviewFix.addressed}); validation re-ran afterwards.`);
    if (Array.isArray(r.reviewRecheck)) {
      for (const rc of r.reviewRecheck) {
        L.push(`**Recheck by ${rc.reviewer}:** ${rc.parsed ? (rc.findings.length ? `${rc.findings.length} still open` : 'all fixed') : 'answer could not be read, findings kept open'}.`);
        for (const f of rc.findings) L.push(`- [${f.severity}] ${f.title} — \`${f.file || '?'}${f.line ? ':' + f.line : ''}\``);
      }
    }
  }

  L.push('');
  L.push('## Files changed');
  if (!json.files.length) L.push('No files were changed by Danavam\'s file tools.');
  for (const f of json.files) {
    L.push(`- \`${f.path}\` (+${f.added}/-${f.removed})${f.created ? ' · new' : ''}${f.deleted ? ' · deleted' : ''}${f.dirtyBefore ? ' · ⚠ had your uncommitted changes — original saved as `' + f.backup + '`' : f.backup ? ' · original: `' + f.backup + '`' : ''}`);
  }
  if (json.otherChangedFiles.length) {
    L.push('');
    L.push(`Also changed by commands (installs, formatters, builds): ${json.otherChangedFiles.slice(0, 30).map(f => '`' + f + '`').join(', ')}`);
  }
  L.push('');
  L.push('The full diff is in `artifacts/changes.diff`. Danavam did not commit or push anything.');

  if (approvals.length) {
    L.push('');
    L.push('## Approvals');
    for (const a of approvals) L.push(`- ${a.status === 'approved' ? '✅' : '⛔'} ${a.label}: \`${esc(String(a.summary).slice(0, 200))}\` — ${a.status}${a.decidedBy ? ' by ' + a.decidedBy : ''}`);
  }

  if (processes.length || recoveries.length) {
    L.push('');
    L.push('## Processes and recovery');
    for (const p of processes) L.push(`- pid ${p.pid} \`${esc(p.command || p.id || '')}\` started ${p.startedAt}${p.endedAt ? `, ended ${p.endedAt}${p.cleanup ? ' (' + p.cleanup + ')' : ''}` : ' — still running?'}`);
    for (const rec of recoveries) L.push(`- Recovered after ${rec.takenOver ? 'an unexpected stop' : 'a pause'}: ${(rec.processes || []).map(p => `pid ${p.pid} ${p.action}`).join(', ') || 'no leftover processes'}`);
    for (const n of notReplayed) L.push(`- Interrupted call \`${n.tool}\` was not repeated automatically`);
  }

  if (toolFailures.length) {
    L.push('');
    L.push(`## Tool calls refused or failed (${toolFailures.length})`);
    for (const f of toolFailures.slice(0, 20)) L.push(`- ${f.agent}: ${f.tool} — ${f.kind}: ${esc(String(f.error || '').slice(0, 200))}`);
  }

  L.push('');
  L.push(`_Generated by Danavam from the task record. Event log: \`events.jsonl\`; artifacts: ${artifacts.length}._`);
  return { markdown: redactText(L.join('\n')) + '\n', json };
}

module.exports = { buildReport, duration };
