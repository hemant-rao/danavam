# AGENTS.md — start here

This file is for AI agents and new contributors. Read it before opening large
files. It should save you most of the tokens needed to understand the repo.

## Non-negotiable: update README and MEMORY after every change

Every change must update the documentation in the same change. This is a hard
rule, not a suggestion. A change is **not complete** until all of these are
true:

1. **`README.md` is updated** with everything a user or an AI reading the
   package can notice: commands, options, defaults, limits, files, folders,
   environment variables, behavior and new features. If it changed, say it.
2. **`MEMORY.md` gets a new line** with the date, what changed, why, and the
   files or symbols a future AI should open first. This is the shared memory
   for later sessions, so nothing has to be rediscovered.
3. **`docs/AI-READING-MAP.md` is updated** when the file map, a flow, a symbol
   or an "edit recipe" changes.
4. **`CHANGELOG.md` is updated** for user-visible changes.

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
node --test test/platform.test.js     # approvals, store, scheduler, agent loop
node --test test/context.test.js      # proxy context-window manager
node --test test/center.test.js       # dashboard API + UI
node --test test/center-chat.test.js  # Command Center Chat: store, parser, API
node --test test/cli.test.js          # CLI, Claude mode, auto-approve
node --test test/team.test.js         # multi-round team debate (mock provider)
node --test test/auto-team.test.js    # automatic debates: detection, proxy, cache
node --test test/orchestrator.test.js # task pipeline
node --test test/experience.test.js   # experience journal + self-improvement
npm test                              # full suite (slow, ~6 min)
```

Use `npm test` before a pull request. If you only changed one area, run its
test file first, then the full suite.

## Code rules

- CommonJS (`require` / `module.exports`), Node 22, no new dependency without a strong reason.
- Keep user-facing text in simple English. Short sentences. No Hinglish.
- Match the surrounding style. Tests use `node:test` and `node:assert`.
- Never log API keys, tokens or passwords. Use `lib/redact.js`.
- A new risky action must be classified in `lib/approvals.js` and enforced in
  the executor or tool gateway, never only in a prompt.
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
| What Danavam learns from use | `lib/experience.js`, `lib/scheduler.js` (`selfImprove`), `lib/task-cli.js` (`improve`) |
| Claude Code settings | `bin/cli.js` (`setupToolProvider`, `applyClaudeApprovalSettings`) |

## Security invariants

- The proxy binds to localhost and requires its token.
- `system.exec` is confined to the working directory; deletes ask twice.
- Caller-owned tools are returned to the caller, not executed by Danavam.
- A refused approval is final for that call; the model is told not to retry.
- `bypassPermissions` / `auto` for Claude Code is opt-in and printed with a warning.
- Test with a throwaway home: set `HOME` and `USERPROFILE` to a temp folder.

## Need more detail?

Open `docs/AI-READING-MAP.md`. It has the full flow map, symbol index and
"how to add X" recipes.
