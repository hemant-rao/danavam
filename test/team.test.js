/**
 * End-to-end tests of `danavam team run` as a user runs it: the real CLI, a
 * throwaway home and a mock OpenAI-compatible provider. No real key or network
 * is used, so the multi-round debate loop can be checked exactly.
 */

const { describe, it, before, after } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { spawn } = require('child_process');

const CLI = path.join(__dirname, '..', 'bin', 'cli.js');

let home;
let workDir;
let env;
let provider;
const calls = [];

function mockProvider(req, res) {
  let body = '';
  req.on('data', c => { body += c; });
  req.on('end', () => {
    const payload = JSON.parse(body);
    const prompt = payload.messages
      .filter(m => m.role === 'system' || m.role === 'user')
      .map(m => (typeof m.content === 'string' ? m.content : ''))
      .join('\n\n');
    calls.push({ payload, prompt });
    const match = /DEBATE: round (\d+) of (\d+)/.exec(prompt);
    const round = match ? Number(match[1]) : 1;
    const content = payload.model === 'mock-long'
      ? 'Long answer '.repeat(750)
      : payload.model + ' speaks in round ' + round;
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({
      id: 'chatcmpl-team',
      model: payload.model,
      choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 }
    }));
  });
}

function runCli(args, timeout = 60000) {
  return new Promise(resolve => {
    const child = spawn(process.execPath, [CLI, ...args], {
      env,
      cwd: workDir,
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true
    });
    let out = '';
    child.stdout.on('data', d => { out += d; });
    child.stderr.on('data', d => { out += d; });
    const timer = setTimeout(() => {
      child.kill();
      resolve({ code: 'timeout', out });
    }, timeout);
    child.on('exit', code => {
      clearTimeout(timer);
      resolve({ code, out });
    });
    child.stdin.end();
  });
}

function writeTeam(name, team) {
  fs.writeFileSync(path.join(home, '.danavam', 'teams', name + '.json'), JSON.stringify(team, null, 2));
}

function latestTranscript(slug) {
  const dir = path.join(home, '.danavam', 'sessions');
  const files = fs.readdirSync(dir)
    .filter(f => f.startsWith('team-' + slug + '-') && f.endsWith('.json'))
    .sort();
  assert.ok(files.length, 'no transcript was written for ' + slug);
  return JSON.parse(fs.readFileSync(path.join(dir, files[files.length - 1]), 'utf8'));
}

before(async () => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'danavam-team-test-'));
  workDir = path.join(home, 'work');
  fs.mkdirSync(workDir, { recursive: true });
  fs.mkdirSync(path.join(home, '.claude'), { recursive: true });
  fs.mkdirSync(path.join(home, '.danavam', 'teams'), { recursive: true });

  // The mock key only passes the local key check; the mock provider ignores it.
  fs.writeFileSync(path.join(home, '.claude', 'groq-key.txt'), 'gsk_team_test_key_000000000000000000');
  writeTeam('debate', {
    name: 'debate',
    desc: 'Two researchers discuss one question',
    agents: [
      { role: 'researcher', title: 'Researcher A', provider: 'groq', model: 'mock-a', effort: 'low' },
      { role: 'researcher', title: 'Researcher B', provider: 'groq', model: 'mock-b', effort: 'low' }
    ]
  });
  writeTeam('saved-rounds', {
    name: 'saved-rounds',
    desc: 'A saved debate default',
    rounds: 2,
    agents: [
      { role: 'researcher', title: 'Researcher A', provider: 'groq', model: 'mock-a', effort: 'low' },
      { role: 'researcher', title: 'Researcher B', provider: 'groq', model: 'mock-b', effort: 'low' }
    ]
  });
  writeTeam('long-debate', {
    name: 'long-debate',
    desc: 'Answers too long for the next prompt',
    agents: [
      { role: 'researcher', title: 'Researcher A', provider: 'groq', model: 'mock-long', effort: 'low' },
      { role: 'researcher', title: 'Researcher B', provider: 'groq', model: 'mock-long', effort: 'low' }
    ]
  });

  provider = http.createServer(mockProvider);
  await new Promise(r => provider.listen(0, '127.0.0.1', r));
  const port = provider.address().port;

  env = {
    ...process.env,
    HOME: home,
    USERPROFILE: home,
    APPDATA: path.join(home, 'AppData', 'Roaming'),
    DANAVAM_SKIP_LAUNCHER: '1',
    DANAVAM_API_KEY: '',
    GROQ_API_URL: 'http://127.0.0.1:' + port + '/v1/chat/completions',
    FORCE_COLOR: '0',
    NO_COLOR: '1'
  };
  delete env.GROQ_API_KEY;
});

after(async () => {
  await new Promise(r => provider.close(r));
  try { fs.rmSync(home, { recursive: true, force: true }); } catch {}
});

describe('danavam team run (multi-round debate)', () => {
  it('keeps the old one-pass behaviour by default', async () => {
    calls.length = 0;
    const { code, out } = await runCli(['team', 'run', 'debate', '--task', 'pick a database']);
    assert.strictEqual(code, 0, out);
    assert.strictEqual(calls.length, 2, out);
    assert.doesNotMatch(calls[0].prompt, /DEBATE: round/);
    assert.match(out, /TEAM OUTPUT/);

    const data = latestTranscript('debate');
    assert.strictEqual(data.roundCount, 1);
    assert.strictEqual(data.results.length, 2);
  });

  it('sends every earlier answer back in the next round', async () => {
    calls.length = 0;
    const { code, out } = await runCli(['team', 'run', 'debate', '--task', 'pick a database', '--rounds', '2']);
    assert.strictEqual(code, 0, out);
    assert.strictEqual(calls.length, 4, out);

    assert.match(calls[0].prompt, /DEBATE: round 1 of 2/);
    assert.doesNotMatch(calls[0].prompt, /--- Round 1 ---/);

    const secondRound = calls[2].prompt;
    assert.match(secondRound, /DEBATE: round 2 of 2/);
    assert.match(secondRound, /--- Round 1 ---/);
    assert.match(secondRound, /mock-a speaks in round 1/);
    assert.match(secondRound, /mock-b speaks in round 1/);
    assert.match(secondRound, /This is the last round/);
    assert.match(out, /Round 2 of 2 · FINAL/);

    const data = latestTranscript('debate');
    assert.strictEqual(data.roundCount, 2);
    assert.strictEqual(data.rounds.length, 2);
    assert.strictEqual(data.rounds[0].results.length, 2);
    assert.strictEqual(data.rounds[1].results.length, 2);
    assert.strictEqual(data.results.length, 4);
    assert.ok(data.results.every(r => r.round >= 1 && r.round <= 2), 'every result has its round');
  });

  it('uses a saved team default and shows it', async () => {
    calls.length = 0;
    const { code, out } = await runCli(['team', 'run', 'saved-rounds', '--task', 'pick a database']);
    assert.strictEqual(code, 0, out);
    assert.strictEqual(calls.length, 4, out);
    assert.match(out, /Round 2 of 2/);

    const show = await runCli(['team', 'show', 'saved-rounds']);
    assert.strictEqual(show.code, 0, show.out);
    assert.match(show.out, /Rounds: 2 \(debate\)/);

    calls.length = 0;
    const override = await runCli(['team', 'run', 'saved-rounds', '--task', 'pick a database', '--rounds', '1']);
    assert.strictEqual(override.code, 0, override.out);
    assert.strictEqual(calls.length, 2, override.out);
  });

  it('clips older-round answers so the next prompt stays small', async () => {
    calls.length = 0;
    const { code, out } = await runCli(['team', 'run', 'long-debate', '--task', 'compare notes', '--rounds', '2']);
    assert.strictEqual(code, 0, out);
    assert.strictEqual(calls.length, 4, out);

    // Each round 1 answer is 9000 chars; only 3000 go into the round 2 prompt.
    const secondRound = calls[2].prompt;
    assert.match(secondRound, /\[\.\.\. 6000 characters omitted to keep the debate prompt small\]/);
    assert.doesNotMatch(secondRound, /(Long answer ){800}/);
    assert.ok(secondRound.length < 8000, 'round 2 prompt was ' + secondRound.length + ' chars');
  });

  it('rejects a bad --rounds before calling a provider', async () => {
    calls.length = 0;
    for (const value of ['0', '6', 'abc']) {
      const { code, out } = await runCli(['team', 'run', 'debate', '--task', 'x', '--rounds', value]);
      assert.strictEqual(code, 1, out);
      assert.match(out, /whole number from 1 to 5/);
    }
    assert.strictEqual(calls.length, 0);
  });

  it('refuses --rounds for the autonomous engineering team', async () => {
    const { code, out } = await runCli(['team', 'run', 'engineering', '--task', 'x', '--rounds', '2']);
    assert.strictEqual(code, 1, out);
    assert.match(out, /--rounds is for discussion teams/);
  });
});
