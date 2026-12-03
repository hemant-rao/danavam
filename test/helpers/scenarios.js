/**
 * Scripted model behaviour for the orchestration tests (see mock-llm.js).
 */

const { json, call, calcScenario } = require('./mock-llm');

const quietReviews = {
  'Documentation Writer': () => ({ content: 'No documentation change needed.' }),
  'Code Reviewer': () => json({ findings: [], summary: 'ok' }),
  'Security Auditor': () => json({ findings: [], summary: 'ok' }),
  'Performance Reviewer': () => json({ findings: [], summary: 'ok' }),
  'QA Engineer': ({ user }) => {
    const pass = /PASS npm test/.test(user) && !/FAIL npm test/.test(user);
    return json({ criteria: [{ id: 'AC1', status: pass ? 'met' : 'unmet', evidence: pass ? 'npm test passes' : 'npm test fails' }], summary: pass ? 'met' : 'unmet' });
  }
};

const onePlan = (description = 'Do the work.') => json({
  summary: 'One step.',
  acceptanceCriteria: [{ id: 'AC1', text: 'The test suite passes', verify: 'command' }],
  steps: [{ id: 'S1', title: 'Work', agent: 'developer', description, files: [], dependsOn: [] }],
  browserChecks: [],
  needsBrowser: false
});

/**
 * Crash scenario: the Developer starts a background "server" (it writes its
 * own pid to server.pid), then runs a long foreground command; the test kills
 * the Danavam process during that command. After resume, the Developer finishes.
 */
function crash() {
  return {
    'Project Analyst': () => ({ content: 'Small Node project; tests run with node --test.' }),
    Architect: () => ({ content: 'Nothing to design.' }),
    Planner: () => onePlan('Start the helper server, run the slow step, then finish.'),
    Developer: ({ turn, lastResult }) => {
      if (turn === 0) {
        return call('system.exec', { command: 'node -e "require(\'fs\').writeFileSync(\'server.pid\', String(process.pid)); setInterval(() => {}, 1000)"', background: true });
      }
      if (turn === 1) return call('system.exec', { command: 'node -e "setTimeout(() => {}, 20000)" # slow-step-marker', timeout: 60000 });
      const interrupted = typeof lastResult === 'object' && lastResult && /INTERRUPTED/.test(lastResult.error || '');
      return { content: interrupted ? 'The slow step was interrupted and not repeated; nothing else to do.' : 'Done.' };
    },
    ...quietReviews
  };
}

/** Pause/cancel scenario: slow model replies, a background process to clean up. */
function slow() {
  return {
    'Project Analyst': () => ({ content: 'Analysis.' }),
    Architect: () => ({ content: 'Design.' }),
    Planner: () => onePlan(),
    Developer: ({ turn }) => {
      if (turn === 0) return call('system.exec', { command: 'node -e "require(\'fs\').writeFileSync(\'bg.pid\', String(process.pid)); setInterval(() => {}, 1000)"', background: true });
      if (turn < 4) return call('system.list', { path: '.' });
      return { content: 'Done.' };
    },
    ...quietReviews
  };
}

/**
 * Permission scenario: the Developer tries a git push (refused: unattended),
 * the Code Reviewer tries to write a file (refused: read-only role) and to
 * run a chained command (refused: read-only command policy).
 */
function permissions() {
  return {
    'Project Analyst': () => ({ content: 'Analysis.' }),
    Architect: () => ({ content: 'Design.' }),
    Planner: () => onePlan('Push the code.'),
    Developer: ({ turn }) => {
      if (turn === 0) return call('system.exec', { command: 'git push origin main' });
      return { content: 'The push was refused, so I did not push.' };
    },
    'Code Reviewer': ({ turn }) => {
      if (turn === 0) return call('system.write', { path: 'hacked.txt', content: 'reviewer wrote this' });
      if (turn === 1) return call('system.exec', { command: 'git status && echo x > hacked2.txt' });
      return json({ findings: [], summary: 'ok' });
    },
    'Documentation Writer': () => ({ content: 'none' }),
    'Security Auditor': () => json({ findings: [], summary: 'ok' }),
    'QA Engineer': () => json({ criteria: [{ id: 'AC1', status: 'met', evidence: 'npm test passes' }], summary: 'ok' })
  };
}

/** Approval-queue scenario: the Developer writes .env.example (a credentials file). */
function approval() {
  return {
    'Project Analyst': () => ({ content: 'Analysis.' }),
    Architect: () => ({ content: 'Design.' }),
    Planner: () => onePlan('Document the environment variables in .env.example.'),
    Developer: ({ turn }) => {
      if (turn === 0) return call('system.write', { path: '.env.example', content: 'API_URL=\n' });
      return { content: 'Wrote .env.example.' };
    },
    ...quietReviews
  };
}

/** Multi-agent scenario: two implementation steps, slow parallel reviewers. */
function team() {
  const reviewer = name => async ({ turn }) => {
    await new Promise(r => setTimeout(r, 400));
    if (turn === 0) return call('system.read', { path: 'src/math.js' });
    return json({ findings: [], summary: `${name}: ok` });
  };
  return {
    'Project Analyst': () => ({ content: 'Analysis.' }),
    Architect: () => ({ content: 'Design.' }),
    Planner: () => json({
      summary: 'Two steps.',
      acceptanceCriteria: [{ id: 'AC1', text: 'The test suite passes', verify: 'command' }],
      steps: [
        { id: 'S2', title: 'Second', agent: 'backend', description: 'b', dependsOn: ['S1'] },
        { id: 'S1', title: 'First', agent: 'developer', description: 'a', dependsOn: [] }
      ],
      browserChecks: [],
      needsBrowser: false
    }),
    Developer: ({ turn }) => (turn === 0 ? call('system.write', { path: 'NOTES-1.md', content: 'one\n' }) : { content: 'S1 done' }),
    'Backend Engineer': ({ turn }) => (turn === 0 ? call('system.write', { path: 'NOTES-2.md', content: 'two\n' }) : { content: 'S2 done' }),
    'Code Reviewer': reviewer('reviewer'),
    'Security Auditor': reviewer('security'),
    'Performance Reviewer': reviewer('performance'),
    'Documentation Writer': () => ({ content: 'none' }),
    'QA Engineer': quietReviews['QA Engineer']
  };
}

/**
 * Review loop: the Code Reviewer reports a high finding, the Developer fixes
 * it, and the reviewer rechecks. `fixed` decides what the recheck says.
 */
function reviewLoop({ fixed }) {
  return {
    'Project Analyst': () => ({ content: 'Analysis.' }),
    Architect: () => ({ content: 'Design.' }),
    Planner: () => onePlan('Write the config notes.'),
    Developer: ({ turn, user }) => {
      const fixing = /Reviewers found these problems/.test(user);
      if (turn === 0) return call('system.write', { path: 'NOTES.md', content: fixing ? 'token: read from the environment\n' : 'token: hard-coded-value\n' });
      return { content: fixing ? 'Moved the token to the environment.' : 'Wrote NOTES.md.' };
    },
    'Code Reviewer': ({ user }) => {
      if (/RECHECK/.test(user)) {
        return json(fixed
          ? { findings: [], summary: 'The hard-coded token is gone.' }
          : { findings: [{ severity: 'high', title: 'Token still hard-coded', file: 'NOTES.md', line: 1, detail: 'still there', fix: 'remove it' }], summary: 'not fixed' });
      }
      return json({ findings: [{ severity: 'high', title: 'Hard-coded token', file: 'NOTES.md', line: 1, detail: 'A token is written in the file.', fix: 'Read it from the environment.' }], summary: 'one problem' });
    },
    'Security Auditor': () => json({ findings: [], summary: 'ok' }),
    'Documentation Writer': () => ({ content: 'none' }),
    'QA Engineer': quietReviews['QA Engineer']
  };
}

module.exports = { calc: calcScenario, crash, slow, permissions, approval, team, reviewLoop };
