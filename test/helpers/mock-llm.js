/**
 * A scripted, OpenAI-compatible model for end-to-end tests.
 *
 * It is plugged into the real ModelRouter as its fetch implementation, so
 * the whole stack runs for real (router → agent loop → tool gateway →
 * SmartExecutor → shell/files/browser); only the model's decisions are
 * scripted. The agent is recognised from the system prompt
 * ("You are the Developer agent.").
 */

const path = require('path');
const fs = require('fs');

function safeParse(text) {
  try { return JSON.parse(text); } catch { return text; }
}

function createMockFetch(scenario, { log = [], delayMs = 0, onCall = null } = {}) {
  let callN = 0;
  const fetchImpl = async (url, init = {}) => {
    const body = JSON.parse(init.body);
    if (init.signal?.aborted) throw Object.assign(new Error('aborted'), { name: 'AbortError' });
    if (delayMs) {
      await new Promise((resolve, reject) => {
        const timer = setTimeout(resolve, delayMs);
        init.signal?.addEventListener('abort', () => { clearTimeout(timer); reject(Object.assign(new Error('aborted'), { name: 'AbortError' })); }, { once: true });
      });
    }
    const system = (body.messages.find(m => m.role === 'system') || {}).content || '';
    const agent = (/You are the (.+?) agent\./.exec(system) || [])[1] || (body.messages.some(m => Array.isArray(m.content)) ? 'vision' : 'unknown');
    const firstUser = body.messages.find(m => m.role === 'user');
    const user = typeof firstUser?.content === 'string' ? firstUser.content : JSON.stringify(firstUser?.content || '');
    const turn = body.messages.filter(m => m.role === 'assistant').length;
    const toolResults = body.messages.filter(m => m.role === 'tool');
    const lastResult = toolResults.length ? safeParse(toolResults[toolResults.length - 1].content) : null;
    const handler = scenario[agent] || scenario.default;
    if (!handler) throw new Error(`mock-llm: no script for agent "${agent}"`);
    const out = await handler({ agent, user, turn, messages: body.messages, tools: (body.tools || []).map(t => t.function.name), lastResult, toolResults, body, url });
    if (out && out.httpStatus) {
      return new Response(JSON.stringify(out.body || { error: { message: 'mock error' } }), { status: out.httpStatus, headers: { 'content-type': 'application/json', ...(out.headers || {}) } });
    }
    const message = { role: 'assistant', content: out?.content ?? null };
    if (out?.tool_calls?.length) {
      message.tool_calls = out.tool_calls.map(tc => ({ id: `call_${++callN}`, type: 'function', function: { name: tc.name.replace(/\./g, '_'), arguments: JSON.stringify(tc.args || {}) } }));
    }
    log.push({ agent, turn, tools: (message.tool_calls || []).map(t => t.function.name), content: message.content });
    if (onCall) onCall({ agent, turn, message });
    return new Response(JSON.stringify({
      choices: [{ index: 0, message, finish_reason: message.tool_calls ? 'tool_calls' : 'stop' }],
      usage: { prompt_tokens: 120, completion_tokens: 30 }
    }), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  return fetchImpl;
}

const json = obj => ({ content: '```json\n' + JSON.stringify(obj, null, 2) + '\n```' });
const call = (name, args) => ({ tool_calls: [{ name, args }] });

/** A tiny Node project whose tests run with `node --test`. */
function makeCalcFixture(dir) {
  fs.mkdirSync(path.join(dir, 'src'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'test'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'fixture-calc', version: '1.0.0', private: true, scripts: { test: 'node --test' } }, null, 2) + '\n');
  fs.writeFileSync(path.join(dir, 'src', 'math.js'), 'function add(a, b) {\n  return a + b;\n}\n\nmodule.exports = { add };\n');
  fs.writeFileSync(path.join(dir, 'test', 'math.test.js'), "const test = require('node:test');\nconst assert = require('node:assert');\nconst { add } = require('../src/math');\n\ntest('add', () => {\n  assert.strictEqual(add(2, 3), 5);\n});\n");
  fs.writeFileSync(path.join(dir, 'README.md'), '# fixture-calc\n\nA tiny calculator library.\n');
}

/**
 * Scenario for "Add multiply(a, b)": the Developer first writes a buggy
 * implementation (so the test fails), the repair loop fixes it.
 */
function calcScenario({ buggyFirst = true } = {}) {
  return {
    'Project Analyst': ({ turn }) => turn === 0
      ? call('system.read', { path: 'src/math.js' })
      : { content: 'src/math.js exports add(a, b). Tests live in test/ and run with node --test. multiply should be added next to add and exported.' },
    Architect: () => ({ content: 'Add a pure multiply(a, b) function in src/math.js, export it, and add test/multiply.test.js.' }),
    Planner: () => json({
      summary: 'Add and test multiply(a, b).',
      acceptanceCriteria: [{ id: 'AC1', text: 'multiply(a, b) is exported from src/math.js and returns the product', verify: 'test' }, { id: 'AC2', text: 'The test suite passes', verify: 'command' }],
      steps: [{ id: 'S1', title: 'Implement multiply with a test', agent: 'developer', description: 'Add multiply to src/math.js and a test file.', files: ['src/math.js', 'test/multiply.test.js'], dependsOn: [] }],
      browserChecks: [],
      needsBrowser: false,
      risks: []
    }),
    Developer: ({ user, turn }) => {
      if (user.includes('These project checks fail')) {
        if (turn === 0) return call('system.read', { path: 'src/math.js' });
        if (turn === 1) return call('system.edit', { path: 'src/math.js', oldText: 'return a + b; // multiply', newText: 'return a * b;' });
        if (turn === 2) return call('system.exec', { command: 'npm test' });
        return { content: 'Fixed multiply: it added instead of multiplying. npm test passes.' };
      }
      if (turn === 0) {
        return call('system.edit', {
          path: 'src/math.js',
          oldText: 'module.exports = { add };',
          newText: `function multiply(a, b) {\n  return ${buggyFirst ? 'a + b; // multiply' : 'a * b;'}\n}\n\nmodule.exports = { add, multiply };`
        });
      }
      if (turn === 1) {
        return call('system.write', { path: 'test/multiply.test.js', content: "const test = require('node:test');\nconst assert = require('node:assert');\nconst { multiply } = require('../src/math');\n\ntest('multiply', () => {\n  assert.strictEqual(multiply(2, 3), 6);\n});\n" });
      }
      return { content: 'Added multiply(a, b) to src/math.js and test/multiply.test.js.' };
    },
    'Documentation Writer': () => ({ content: 'No user-facing documentation needs to change.' }),
    'Code Reviewer': () => json({ findings: [], summary: 'The change is small and correct.' }),
    'Security Auditor': () => json({ findings: [], summary: 'No security impact.' }),
    'Performance Reviewer': () => json({ findings: [], summary: 'No performance impact.' }),
    'QA Engineer': ({ user }) => {
      const pass = /PASS npm test/.test(user) && !/FAIL npm test/.test(user);
      return json({
        criteria: [
          { id: 'AC1', status: pass ? 'met' : 'unmet', evidence: pass ? 'test/multiply.test.js asserts multiply(2,3) === 6 and npm test passes' : 'npm test fails' },
          { id: 'AC2', status: pass ? 'met' : 'unmet', evidence: pass ? 'Final validation: PASS npm test' : 'npm test fails' }
        ],
        summary: pass ? 'All criteria met with test evidence.' : 'Tests fail.'
      });
    }
  };
}

module.exports = { createMockFetch, makeCalcFixture, calcScenario, json, call };
