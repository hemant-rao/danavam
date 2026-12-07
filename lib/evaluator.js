/**
 * Completion Evaluator: scores a task's output against requirements (0-100%).
 *
 * Checks:
 * 1. Requirements coverage (from REQUIREMENTS.md)
 * 2. Test pass rate (validation commands)
 * 3. Lint/type-check pass
 * 4. Browser QA pass (if web project)
 * 5. Review findings (blocking = deductions)
 * 6. Acceptance criteria met
 *
 * Returns { score: 0-100, done: boolean, gaps: string[], details: object }
 */

const fs = require('fs');
const path = require('path');
const { runValidation, compareWithBaseline } = require('./validation');
const { runBrowserQA } = require('./browser-qa');
const { describeProject, relevantFiles } = require('./discovery');
const { TaskRunner } = require('./orchestrator');
const { redactText } = require('./redact');

const MIN_SCORE_FOR_DONE = 100; // Must be 100% to stop

/**
 * Compute diff from task changes (replicates TaskRunner._changesDiff logic).
 */
function computeDiff(task, workingDir) {
  const changes = task.read().changes || {};
  const parts = [];
  const stats = [];
  for (const [rel, info] of Object.entries(changes)) {
    const full = path.join(workingDir, rel);
    let before = null;
    let after = null;
    try { if (info.backup) before = fs.readFileSync(task.artifactPath(info.backup), 'utf8'); } catch { /* none */ }
    try { after = fs.readFileSync(full, 'utf8'); } catch { /* deleted */ }
    if (!info.existedBefore) before = null;
    const { unifiedDiff } = require('./diff');
    const d = unifiedDiff(before, after, { oldName: 'a/' + rel, newName: 'b/' + rel });
    if (!d.text) continue;
    parts.push(d.text);
    stats.push({ path: rel, added: d.added, removed: d.removed, created: !info.existedBefore, deleted: after === null, dirtyBefore: info.dirtyBefore, backup: info.backup });
  }
  const text = parts.join('\n');
  const clip = (text, max) => {
    const s = String(text || '');
    return s.length > max ? s.slice(0, max) + `\n… [${s.length - max} more characters]` : s;
  };
  return { text, clipped: clip(text, 60000), stats };
}

/**
 * Parse REQUIREMENTS.md into structured requirements.
 */
function parseRequirements(content) {
  const requirements = { functional: [], nonFunctional: [], acceptanceTests: [], edgeCases: [], constraints: [] };
  let currentSection = null;

  for (const line of content.split('\n')) {
    const trimmed = line.trim();
    // Section headers
    if (/^##?\s+(FUNCTIONAL|FUNCTIONAL REQUIREMENTS)/i.test(trimmed)) { currentSection = 'functional'; continue; }
    if (/^##?\s+(NON.FUNCTIONAL|NON-FUNCTIONAL REQUIREMENTS)/i.test(trimmed)) { currentSection = 'nonFunctional'; continue; }
    if (/^##?\s+(ACCEPTANCE|ACCEPTANCE TESTS)/i.test(trimmed)) { currentSection = 'acceptanceTests'; continue; }
    if (/^##?\s+(EDGE|EDGE CASES)/i.test(trimmed)) { currentSection = 'edgeCases'; continue; }
    if (/^##?\s+(TECHNICAL|CONSTRAINTS|TECHNICAL CONSTRAINTS)/i.test(trimmed)) { currentSection = 'constraints'; continue; }
    if (/^##?\s+(OUT OF SCOPE)/i.test(trimmed)) { currentSection = null; continue; }

    // Numbered or bullet items
    const match = trimmed.match(/^(\d+\.|[-*])\s+(.+)$/);
    if (match && currentSection) {
      requirements[currentSection].push(match[2].trim());
    }
  }
  return requirements;
}

/**
 * Check if a requirement is satisfied by examining the codebase and test results.
 * Uses an LLM agent for semantic verification.
 */
async function verifyRequirement(req, context, { router, signal, workingDir }) {
  const prompt = [
    `REQUIREMENT TO VERIFY:\n${req}`,
    '',
    `PROJECT CONTEXT:\n${context.projectBrief}`,
    `VALIDATION RESULTS:\n${context.validationSummary}`,
    `BROWSER QA:\n${context.browserSummary || 'Not run'}`,
    `REVIEW FINDINGS:\n${context.reviewSummary || 'None'}`,
    `FILES CHANGED:\n${context.filesChanged.join(', ') || 'None'}`,
    `DIFF (clipped):\n${context.diffClipped || '(no changes)'}`,
    '',
    'Does the current implementation satisfy this requirement?',
    'Answer with JSON only:',
    '{ "met": true|false, "evidence": "specific evidence from code/tests/qa", "confidence": 0-100 }'
  ].join('\n');

  const result = await runAgent({
    router,
    candidates: [{ provider: 'nvidia', model: 'nvidia/nemotron-3.5-lightning-30b-a3b' }],
    role: { name: 'QA', id: 'qa', purpose: 'Verify requirements', permissions: [], commandPolicy: 'none', mutating: false, maxTurns: 1, effort: 'low' },
    gateway: null,
    task: { read: () => ({ workingDir }) },
    key: 'verify-req',
    systemText: 'You are a precise QA engineer. Output only the JSON requested.',
    userText: prompt,
    maxTurns: 1,
    signal,
    checkControl: () => signal?.aborted,
    useTools: false
  });

  try {
    const parsed = JSON.parse(result.text.match(/\{[\s\S]*\}/)?.[0] || '{}');
    return {
      met: parsed.met === true,
      evidence: String(parsed.evidence || '').slice(0, 500),
      confidence: Number(parsed.confidence) || 0
    };
  } catch {
    return { met: false, evidence: 'Could not parse verification', confidence: 0 };
  }
}

/**
 * Run all validation commands and return pass/fail summary.
 */
async function runProjectValidation(executor, discovery, task, workingDir) {
  const result = await runValidation({
    executor,
    commands: discovery.commands.validation,
    task,
    workingDir,
    sessionId: `${task.id}:eval-validation`,
    label: 'evaluation',
    isCancelled: () => false
  });
  return {
    passed: result.passed,
    failed: result.failed,
    total: result.ran,
    results: result.results.map(r => ({ command: r.command, ok: r.ok, skipped: r.skipped, failureClass: r.failureClass }))
  };
}

/**
 * Main evaluation function.
 * Returns { score, done, gaps, details }
 * All required data is passed explicitly to avoid depending on private methods.
 */
async function evaluateCompletion({
  task,
  workingDir,
  router,
  signal,
  log = () => {},
  discovery,
  executor,
  plan,
  visionCandidates,
  isWebProject
}) {
  const taskData = task.read();

  // Compute diff using the same logic as orchestrator
  const diff = computeDiff(task, workingDir);

  // 1. Load REQUIREMENTS.md if exists
  const reqPath = path.join(workingDir, 'REQUIREMENTS.md');
  let requirements = { functional: [], nonFunctional: [], acceptanceTests: [], edgeCases: [], constraints: [] };
  if (fs.existsSync(reqPath)) {
    requirements = parseRequirements(fs.readFileSync(reqPath, 'utf8'));
  } else if (plan?.acceptanceCriteria) {
    // Fallback to plan's acceptance criteria
    requirements.functional = plan.acceptanceCriteria.map(c => c.text);
  }

  // 2. Run validation
  log({ type: 'eval', phase: 'validation', message: 'Running project validation...' });
  const validation = await runProjectValidation(executor, discovery, task, workingDir);

  // 3. Browser QA (if web project)
  let browserQA = { passed: true, skipped: 'Not a web project' };
  if (isWebProject) {
    log({ type: 'eval', phase: 'browser-qa', message: 'Running browser QA...' });
    const qa = await runBrowserQA({
      executor,
      router,
      candidates: visionCandidates,
      discovery,
      plan: plan || { browserChecks: [], acceptanceCriteria: [], needsBrowser: true },
      task,
      workingDir,
      objective: taskData.objective,
      sessionId: `${task.id}:eval-browser`,
      signal,
      isCancelled: () => false,
      vision: true
    });
    browserQA = { passed: qa.passed, routes: qa.routes, issues: qa.issues, app: qa.app };
  }

  // 4. Review findings (from orchestrator)
  const reviews = task.checkpoint('review')?.output || [];
  const blockingFindings = reviews.flatMap(r => r.findings || []).filter(f => f.severity === 'critical' || f.severity === 'high');

  // 5. Acceptance criteria from plan
  const acceptanceCriteria = plan?.acceptanceCriteria || [];
  const acceptanceCheck = task.checkpoint('acceptance')?.output;
  const acceptanceMet = acceptanceCheck?.criteria?.filter(c => c.status === 'met').length || 0;
  const acceptanceTotal = acceptanceCriteria.length;

  // 6. Verify each functional requirement with LLM
  log({ type: 'eval', phase: 'verify', message: `Verifying ${requirements.functional.length} requirements...` });
  const projectBrief = describeProject(discovery, { maxFiles: 80 });
  const context = {
    projectBrief,
    validationSummary: `${validation.passed}/${validation.total} passed`,
    browserSummary: browserQA.skipped || `${browserQA.passed ? 'PASSED' : 'FAILED'}`,
    reviewSummary: blockingFindings.length ? `${blockingFindings.length} blocking` : 'None',
    filesChanged: diff.stats.map(s => s.path),
    diffClipped: diff.clipped
  };

  const reqResults = [];
  for (const req of requirements.functional) {
    if (signal?.aborted) break;
    const verified = await verifyRequirement(req, context, { router, signal, workingDir });
    reqResults.push({ requirement: req, ...verified });
  }

  // 7. Calculate score
  const weights = {
    functional: 35,        // Requirements met
    validation: 25,        // Tests pass
    browser: 15,           // Browser QA
    acceptance: 15,        // Acceptance criteria
    reviews: 10            // No blocking findings
  };

  const functionalMet = reqResults.filter(r => r.met).length;
  const functionalTotal = reqResults.length || 1;
  const functionalScore = (functionalMet / functionalTotal) * weights.functional;

  const validationScore = validation.total > 0 ? (validation.passed / validation.total) * weights.validation : weights.validation;
  const browserScore = browserQA.skipped ? weights.browser : (browserQA.passed ? weights.browser : 0);
  const acceptanceScore = acceptanceTotal > 0 ? (acceptanceMet / acceptanceTotal) * weights.acceptance : weights.acceptance;
  const reviewScore = blockingFindings.length === 0 ? weights.reviews : Math.max(0, weights.reviews - blockingFindings.length * 2);

  const totalScore = Math.round(functionalScore + validationScore + browserScore + acceptanceScore + reviewScore);
  const done = totalScore >= MIN_SCORE_FOR_DONE;

  // 8. Collect gaps
  const gaps = [];
  for (const r of reqResults) if (!r.met) gaps.push(`Requirement not met: ${r.requirement} — ${r.evidence}`);
  for (const v of validation.results) if (!v.ok && !v.skipped) gaps.push(`Validation failed: ${v.command} (${v.failureClass})`);
  if (!browserQA.passed && !browserQA.skipped) gaps.push('Browser QA failed');
  for (const f of blockingFindings) gaps.push(`Blocking review: [${f.severity}] ${f.title} (${f.file || '?'})`);
  for (const c of acceptanceCheck?.criteria || []) if (c.status !== 'met') gaps.push(`Acceptance unmet: ${c.id} (${c.status})`);

  const details = {
    functional: { met: functionalMet, total: functionalTotal, score: Math.round(functionalScore), results: reqResults },
    validation: { passed: validation.passed, total: validation.total, score: Math.round(validationScore), results: validation.results },
    browser: { passed: browserQA.passed, skipped: browserQA.skipped, score: Math.round(browserScore), routes: browserQA.routes },
    acceptance: { met: acceptanceMet, total: acceptanceTotal, score: Math.round(acceptanceScore) },
    reviews: { blocking: blockingFindings.length, score: Math.round(reviewScore) },
    totalScore,
    done
  };

  log({ type: 'eval', phase: 'done', message: `Score: ${totalScore}/100 ${done ? '✓ DONE' : '✗ CONTINUE'}`, details });
  return { score: totalScore, done, gaps, details };
}

module.exports = {
  parseRequirements,
  evaluateCompletion,
  runProjectValidation,
  verifyRequirement,
  MIN_SCORE_FOR_DONE
};