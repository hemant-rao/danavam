# AGENTS.md — start here

This file is for AI agents and new contributors. Read it before opening large
files. It should save you most of the tokens needed to understand the repo.

## Non-negotiable: document every change, in the same change

Every change must update the documentation in the same change. This is a hard
rule, not a suggestion, and it is **enforced**: `npm run check:docs` fails the
build when a new route or file is undocumented, or when `MEMORY.md` is older
than the code. `npm test` and `npm run prepublishOnly` run it first.

### Definition of done

A change is **not complete** until every line below is true. Work through it
as a checklist before you say you are finished.

1. **`README.md` is updated** with everything a user or an AI reading the
   package can notice: commands, options, defaults, limits, HTTP routes,
   files, folders, environment variables, behavior and new features. If it
   changed, say it. A new HTTP route must be named here.
2. **`MEMORY.md` gets a new line** in the form
   `- [YYYY-MM-DD] What changed, why, and where to look (files/symbols).`
   This is the shared memory for later sessions, so nothing has to be
   rediscovered. Convert relative dates to absolute ones.
3. **`docs/AI-READING-MAP.md` is updated** when the file map, a flow, a symbol
   or an "edit recipe" changes. A new file in `lib/`, `lib/center-ui/`,
   `proxy/` or `test/` must appear in the file map in section 3, and a new
   route in the route table for its server.
4. **`CHANGELOG.md` is updated** under `## [Unreleased]` for every
   user-visible change, naming the files touched.
5. **Tests exist and pass** for the behavior you added or fixed, and you ran
   the suite for every area you touched (see "Commands").
6. **`npm run check:docs` passes.** If it fails, fix the documentation — never
   the check. `BASELINE` inside `scripts/check-docs.js` lists the few files
   that were already undocumented when the check was added; do not add to it.
7. **The feature backlog is updated.** For Jarvis Studio that is
   `docs/JARVIS-IMPROVEMENTS.md`: tick what you finished, add one line about
   the result, and record any new idea or bug you noticed but did not fix.

Do not leave documentation for "later". Do not assume the next AI will read the
diff. It reads `README.md`, `MEMORY.md` and this file first.

## What Danavam is

Danavam is a Node.js 22+ CLI and local proxy. It connects AI coding tools
(Claude Code, Aider, Cursor, Continue) to many model providers and lets an AI
use a real browser and the local shell safely.

Main parts:

1. `bin/cli.js` — the `danavam` command and setup wizard.
2. `proxy/server.js` — Anthropic Messages API ↔ OpenAI-compatible API proxy.
3. `proxy/smart-executor.js` — the 26 built-in tools, guard, approvals, context window.
4. `lib/orchestrator.js` — autonomous task pipeline (plan → code → test → review).
5. `lib/approvals.js` — which actions need a human, and how they are approved.
6. `lib/task-store.js` — task state, journal, checkpoints, approvals on disk.
7. `lib/command-center.js` + `lib/center-ui/` — local dashboard.
8. `lib/scheduler.js` — cron, interval, file-watch, git and webhook triggers.
9. `lib/auto-team.js` + `lib/teams.js` — prompt-driven and manual multi-agent debates.
10. `lib/jarvis-agent.js` + `lib/jarvis-studio-server.js` + `lib/center-ui/jarvis-studio.*` — Jarvis Studio: voice + chat with the same free models and real tools.

## Read in this order

For a small change, read only these:

1. `AGENTS.md` (this file).
2. `docs/AI-READING-MAP.md` — the file map, flows and recipes.
3. The one or two files your change touches.
4. The matching test file.

Do **not** read these unless the task needs them:

- `package-lock.json`, `node_modules/`, generated screenshots, task artifacts.
- All of `bin/cli.js` (3.8k lines). Search for the command or function first.
- All of `proxy/smart-executor.js` (2.9k lines). Search for the method name.
- Old plans: `IMPLEMENTATION_PLAN.md`, `IMPROVEMENT_PLAN.md`, `BASELINE.md`.

## Commands

```bash
npm install
npm run check:docs                    # the documentation gate (also first in npm test)
node --test test/docs.test.js         # the gate itself: passes here, fails when docs fall behind
node --test test/platform.test.js     # approvals, store, scheduler, agent loop
node --test test/context.test.js      # proxy context-window manager
node --test test/center.test.js       # dashboard API + UI
node --test test/center-chat.test.js  # Command Center Chat: store, parser, API
node --test test/jarvis.test.js       # Jarvis Studio: store, agent loop, approvals, SSE
node --test test/jarvis-browser.test.js # Jarvis Studio in real Chromium (skips without Playwright)
node --test test/cli.test.js          # CLI, Claude mode, auto-approve
node --test test/team.test.js         # multi-round team debate (mock provider)
node --test test/auto-team.test.js    # automatic debates: detection, proxy, cache
node --test test/orchestrator.test.js # task pipeline
node --test test/experience.test.js   # experience journal + self-improvement
npm test                              # full suite (slow, ~6 min)
```

Use `npm test` before a pull request. It runs `npm run check:docs` first and
stops there if the documentation is behind the code. If you only changed one
area, run its test file first, then the full suite.

## Code rules

- CommonJS (`require` / `module.exports`), Node 22, no new dependency without a strong reason.
- Keep user-facing text in simple English. Short sentences. No Hinglish.
- Match the surrounding style. Tests use `node:test` and `node:assert`.
- Never log API keys, tokens or passwords. Use `lib/redact.js`.
- A new risky action must be classified in `lib/approvals.js` and enforced in
  the executor or tool gateway, never only in a prompt.
- Anything reachable over HTTP that returns a promise must be `await`ed in the
  handler. An unawaited rejection answers `{}` and then takes the process down.
- Auto-approve must stay explicit (`--auto-approve` or a dashboard checkbox).
  Every automatic approval must be recorded with `decidedBy: 'auto-approve'`.
- Do not weaken the default `queue` / `deny` behavior.

## Where the important behavior lives

| You want to change… | Open |
|---|---|
| A CLI command or option | `bin/cli.js`, `lib/task-cli.js`, `lib/scheduler.js` |
| Which actions need approval | `lib/approvals.js` |
| How approvals are answered | `lib/approvals.js`, `lib/orchestrator.js`, `lib/tool-gateway.js` |
| A team debate | `lib/teams.js`, `bin/cli.js` (`runTeamSession`), `lib/team-runs.js` |
| An automatic prompt-driven debate | `lib/auto-team.js`, `proxy/server.js` (`autoTeamForRequest`) |
| Task state or recovery | `lib/task-store.js`, `lib/orchestrator.js` |
| An AI agent's role or tools | `lib/agents.js`, `lib/tool-registry.js`, `lib/tool-gateway.js` |
| Prompt/context trimming | `lib/agent-loop.js` (`fitContext`) |
| Proxy request/response conversion | `proxy/server.js` |
| Shell/browser tool behavior | `proxy/smart-executor.js` |
| Dashboard page or API | `lib/command-center.js`, `lib/center-ui/` |
| Jarvis Studio (voice + tools) | `lib/jarvis-agent.js`, `lib/jarvis-studio-server.js`, `lib/center-ui/jarvis-studio.*` |
| What Danavam learns from use | `lib/experience.js`, `lib/scheduler.js` (`selfImprove`), `lib/task-cli.js` (`improve`) |
| Claude Code settings | `bin/cli.js` (`setupToolProvider`, `applyClaudeApprovalSettings`), `lib/claude-env.js` |
| The documentation gate | `scripts/check-docs.js` (`npm run check:docs`) |

## Security invariants

- The proxy binds to localhost and requires its token. `DANAVAM_PROXY_TOKEN` is
  off by default only because the bind address is loopback: a non-loopback
  `DANAVAM_BIND_HOST` makes the token mandatory and `startServer`
  (`unsafeBindReason` in `proxy/server.js`) refuses to open the socket without
  one. The `Host` check cannot stand in for it - an attacker picks their own Host.
- The browser tools never open a private, loopback or link-local address, and
  that decision is made on the **resolved** address, not the URL's text
  (`_checkUrlResolved`). Only an exact loopback origin Danavam started itself is
  allowed, through `allowLoopbackOrigin`.
- Nothing inside package.json's `files` whitelist may contain a credential.
  `test/security.test.js` walks the publishable tree and fails on one.
- **Plain `claude` must never use the Danavam proxy.** Danavam mode is opt-in
  (`claude danavam` / `--settings ~/.danavam/claude-settings.json`). Never write
  `ANTHROPIC_BASE_URL`, `ANTHROPIC_AUTH_TOKEN`, `ANTHROPIC_API_KEY` or a
  non-Claude `ANTHROPIC_MODEL` to `~/.claude/settings.json`, a shell profile, or
  Windows user/machine environment variables. `lib/claude-env.js` owns the
  classification and cleanup; `danavam claude status` and `danavam doctor` must
  report a redirect, and `danavam claude off` must remove every redirect Danavam
  can own (settings plus Windows User environment) and report shell-profile or
  machine-scope leftovers it cannot edit.
- Jarvis Studio binds to loopback, rejects non-loopback `Host` headers, and audits every automatic approval with `decidedBy: 'auto-approve'`.
- `system.exec` is confined to the working directory; deletes ask twice.
- Caller-owned tools are returned to the caller, not executed by Danavam.
- A refused approval is final for that call; the model is told not to retry.
- `bypassPermissions` / `auto` for Claude Code is opt-in and printed with a warning.
- Test with a throwaway home: set `HOME` and `USERPROFILE` to a temp folder.
  This is not only hygiene: a suite that lets a spawned proxy use the real
  `~/.danavam` reads and writes the live free-model usage file, so other suites
  can push usage over a warning band and change what the proxy streams. That
  made `test/proxy.test.js` fail only in a full run.

## Need more detail?

Open `docs/AI-READING-MAP.md`. It has the full flow map, symbol index and
"how to add X" recipes.
