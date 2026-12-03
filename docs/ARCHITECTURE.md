# Danavam architecture

Danavam has two layers that share one executor:

1. **The connector** (`bin/cli.js`, `proxy/server.js`): a local Anthropic ⇄ OpenAI proxy on `127.0.0.1:8083`. It lets Claude Code, Aider, Cursor and Continue use NVIDIA, Groq, OpenAI, OpenRouter and Ollama models, and gives tool-less clients (`danavam ask`, `danavam chat`) 26 built-in tools.
2. **The autonomous engineering platform** (`lib/`): `danavam task`, `danavam qa`, `danavam center` and `danavam schedule`. They run a whole change (plan, implement, validate, browser QA, review, verdict) as a persistent, recoverable task.

Both layers run every tool through `proxy/smart-executor.js`, so the sandbox, the command guard, the delete confirmation and the approval checks apply the same way to every caller.

```
 danavam task run / center / schedule
        │
        ▼
 lib/orchestrator.js ── TaskRunner: one task, one process, one run lock
   │   │
   │   ├── lib/llm.js            ModelRouter: providers, capabilities, retries, fallback
   │   ├── lib/agent-loop.js     one agent: messages ⇄ tool calls, saved after every step
   │   │      └── lib/agents.js  12 roles: instructions, permissions, output format
   │   ├── lib/tool-gateway.js   per-role permission checks, write mutex, backups, journal
   │   │      └── proxy/smart-executor.js   the 26 tools, sandbox, guard, approvals
   │   │             ├── proxy/process-control.js   Job Object / process group per command
   │   │             └── lib/approvals.js           what needs approval; ApprovalEngine
   │   ├── lib/discovery.js      frameworks, routes, declared validation and dev commands
   │   ├── lib/validation.js     run checks, classify failures, compare with the baseline
   │   ├── lib/browser-qa.js     dev server + Playwright route checks + optional vision review
   │   └── lib/report.js         report.md / report.json from the task's own records
   │
   └── lib/task-store.js ── ~/.danavam/tasks/<id>/   (lib/atomic-store.js: atomic files, locks)
```

## Task lifecycle

```
QUEUED → PLANNING → [APPROVAL_REQUIRED] → RUNNING → VERIFYING → COMPLETED
                                                              ↘ FAILED
any active state → PAUSED | CANCELLED | FAILED
PAUSED / interrupted → RECOVERING → (back where it was)
COMPLETED | FAILED | CANCELLED → QUEUED   (retry)
```

The allowed transitions live in `TRANSITIONS` in `lib/task-store.js`; an invalid one throws. Every transition is recorded in `stateHistory` and as an event.

### Pipeline (lib/orchestrator.js)

Each step is checkpointed under a stable id. A resumed task skips every step whose checkpoint is `done`:

| Phase | Step ids | What happens |
|---|---|---|
| PLANNING | `discover` | `discoverProject()`: files, frameworks, routes, endpoints, tests, git state, **declared** validation commands |
| | `analyze` | Project Analyst (read-only) |
| | `design` | Architect (effort medium and up) |
| | `plan` | Planner returns JSON; `validatePlan()` checks ids, agents and dependencies, rejects cycles and sorts the steps topologically. If the plan is invalid it is asked again once, then a single-step fallback plan is used |
| | `approve-plan` | Only with `--approve-plan`: an approval of category `plan` |
| RUNNING | `validate:baseline` | The project's checks before any change |
| | `implement:<step>` | Developer / Frontend / Backend agent per step, in dependency order, one at a time |
| | `docs` | Documentation Writer (effort medium and up, unless `--no-docs`) |
| VERIFYING | `validate:post-change-N` ⇄ `repair:…:N` | Checks after the change; regressions and (optionally) checks that already failed are sent back to the developer with the failure output. Bounded by `maxRepairAttempts`; stops early when the same failure repeats |
| | `browser-qa` ⇄ `qa-fix:N` → `browser-qa:N` | Web projects only: see below. Up to 2 fix rounds |
| | `review` | Code Reviewer, Security Auditor and (effort high) Performance Reviewer **in parallel**; they are read-only |
| | `review-fix` | Blocking findings (critical/high; also medium at effort high) go to the developer once, then validation runs again |
| | `review-recheck` | Each reviewer who raised a blocking finding checks the fixed code again. Only what they still report, plus new critical/high problems, stays open. An unreadable answer keeps the findings open |
| | `acceptance` | QA Engineer marks every acceptance criterion met / unmet with evidence |

**Verdict:** COMPLETED only when all of these hold:

- no check that passed before the task fails now (no regressions);
- no required check still fails (unless `--no-fix-preexisting` accepted failures that existed before the task);
- browser QA passed, or was not applicable, or was skipped without `--browser`;
- no critical or high review finding is open after the recheck;
- every acceptance criterion is met.

Anything else is FAILED, with the reasons in `result.reasons`. The report is built from the task's recorded events and artifacts, not from what an agent says.

### Persistence (`~/.danavam/tasks/<id>/`)

| File | Contents | Written by |
|---|---|---|
| `task.json` | objective, options, state, history, checkpoints, usage, changes, processes, result | atomic write (temp file, fsync, rename with retry) |
| `events.jsonl` | ordered events (`seq`), redacted, rotated at 8 MB | append; a half-written line from a crash is skipped on read and the next append starts on a new line |
| `run.lock` | pid, host and time of the process running the task | exclusive create; taken over only if that process is gone |
| `control.json` | pending pause / cancel request | CLI, Command Center |
| `approvals/<id>.json`, `<id>.decision.json` | request and decision | decision created exclusively: the first decision wins |
| `conversations/<agent-key>.json` | each agent's message history | saved after every model reply and tool result |
| `artifacts/` | `report.md`, `report.json`, `changes.diff`, `backups/`, `logs/`, `browser-qa.json`, `screenshots/` | `artifactPath()` refuses names that leave the folder |

### Recovery

`TaskRunner.run()` on a task that is not QUEUED:

1. Takes over the run lock if its owner is dead (or refuses if it is alive).
2. Moves to RECOVERING and stops processes recorded by the previous run. `lib/process-utils.js` compares the process's start time with the recorded one first, so a pid reused by another program is left alone.
3. Marks checkpoints that were `running` as interrupted and continues the pipeline: `done` steps are skipped.
4. In an agent whose conversation ends with a tool call that has no result, `lib/agent-loop.js` replays the call only if `lib/tool-registry.js` marks it idempotent (reads, listings, screenshots). Otherwise it inserts an "INTERRUPTED, not repeated" result and records a `tool_not_replayed` event.

Pause and cancel are requests in `control.json`, polled every 400 ms. They take effect at the next safe point (between model replies and tool calls), stop the task's running commands and background processes, and leave the task resumable (PAUSED) or finished (CANCELLED).

## Agents and permissions

`lib/agents.js` defines each role's instructions, output format (text or JSON with a schema), turn limit, the effort level from which it runs, and its permissions:

| Permission | Tools |
|---|---|
| `fs-read` | `system.read`, `system.list`, `system.info` |
| `fs-write` | `system.write`, `system.edit` |
| `exec` | `system.exec` (subject to the role's command policy) |
| `process` | `system.process` |
| `browser` / `browser-interact` | `browser.*` read-only tools / clicks, typing, forms |

`lib/tool-gateway.js` enforces them on every call (the model only ever sees the tools its role has). It also enforces:

- **Command policy:** `none`; `read-only`, which allows a fixed inspection allow-list without chaining, redirection, absolute paths, `..` or environment variables (QA may also run the project's declared checks); or `project`.
- **Write scope:** the Documentation Writer may only write documentation files. No agent may write in `.git`, `node_modules` or `.danavam`.
- **Serialized mutations:** a mutex around every mutating call, so parallel agents never write at the same time.
- **Backups and change manifest:** before the first change to a file it is copied to `artifacts/backups/`, and `task.changes` records it. Files that had uncommitted changes before the task are flagged (`dirtyBefore`) and reported.
- **Journal:** `tool_start` / `tool_end` events with redacted arguments.

Refusals (permission, approval) come back to the agent as tool results that say the action was refused and must not be retried another way.

## Approvals (lib/approvals.js)

`classifyToolCall(tool, params)` returns the categories an action falls into: `delete`, `git-push`, `git-history`, `publish`, `deploy`, `database-destructive`, `credentials`, `security-boundary`, `financial` (and `plan` for plan approval). It sees through `cmd /c`, `powershell -Command`, `bash -c`, escapes and encoded commands, using the executor's guard candidates. `SmartExecutor.execute()` calls it before the action runs, and calls `approvalHandler`. Without an approval, the action does not run.

`ApprovalEngine` answers the handler:

| Policy | Used by | Behaviour |
|---|---|---|
| `interactive` | `danavam task run` in a terminal | two-step prompt in the terminal |
| `queue` | `--detach`, Command Center | writes `approvals/<id>.json`, moves the task to APPROVAL_REQUIRED, waits for a decision file (CLI or dashboard) |
| `deny` | `--unattended`, schedules | refuses (fail closed) |
| `auto` | `--auto-approve`, dashboard checkbox, `schedule add --auto-approve` | approves and records `decidedBy: auto-approve` |

`--allow <category>` pre-approves a category for one task. `auto` covers every category and is only set by an explicit user choice. Deletes also go through the existing red two-step dialog path (`confirmDelete`), which a task routes to the same engine.

## Model router (lib/llm.js)

- **Providers:** NVIDIA, Groq, OpenAI, OpenRouter and Ollama via the OpenAI chat-completions format; Anthropic via the Messages API, with conversion both ways. Tool names are sanitised at the provider boundary and mapped back.
- **Capabilities** (tools, vision, JSON, context window, output limit): a built-in table, then `~/.danavam/models.json` overrides, then what was learned from provider errors (`~/.danavam/model-capabilities.json`).
- **Errors** are classified: `auth`, `rate_limit`, `context_length`, `not_found`, `tools_unsupported`, `vision_unsupported`, `bad_request`, `timeout`, `server`, `network`, `cancelled`. Rate limits, timeouts, network and server errors are retried with exponential backoff (honouring `Retry-After`); then the next candidate model or provider is tried. Auth and bad-request errors are not retried with the same model.
- **Keys** come from `lib/keys.js` (the same files and variables as the rest of Danavam) and are registered with the redactor, so they are masked wherever they would be written.
- `analyzeImage()` returns `{ performed: false, reason }` when no configured model accepts images. Browser QA reports that as "Visual verification: NOT performed".

## Browser QA (lib/browser-qa.js)

1. **Start the app:** the dev command found by discovery (`dev`, `start`, `serve`, `preview`, Django/Flask) on a free port, with `PORT`, `HOST=127.0.0.1` and `BROWSER=none`. It is ready when its output shows a local URL or an HTTP probe answers. Plain HTML gets a built-in static server.
2. **Check routes:** discovered routes (or `--route`), each loaded in a launched Chromium. The checks are HTTP status, blank page, console errors and page errors, failed requests and failing API calls (graded by type), desktop and mobile screenshots, and mobile horizontal overflow.
3. **Visual review:** screenshots are sent to an image-capable model if one is configured.
4. **Interactive flows:** the Browser Automation agent can exercise the plan's browser checks with the browser tools.
5. **Clean-up:** the app and the browser are always stopped, also on failure or cancel.

## Command Center (lib/command-center.js, lib/center-ui/)

An Express app on `127.0.0.1` (default port 7861):

- **Access control:** `Host` must be loopback (421 otherwise). Every `/api` call needs the bearer token from `~/.danavam/center-token`, compared in constant time. Non-GET requests with a foreign `Origin` are refused (403). Rate limited.
- **Page security:** the UI is static files with a strict Content-Security-Policy (no inline or remote scripts). The token reaches the page in the URL fragment and is kept in `sessionStorage`.
- **Workers:** starting or resuming a task spawns a detached worker (`danavam task resume <id> --worker`), so the dashboard can close while tasks run.
- **Webhooks:** `POST /hooks/<id>` authenticates with the schedule's own token.

## Scheduler (lib/scheduler.js)

Schedules live in `~/.danavam/schedules.json` and are created **disabled**. Triggers:

- 5-field cron in the local time zone (or `@daily` / `@hourly`)
- an interval in minutes
- `fs.watch` with debounce (ignores `.git`, `node_modules`, `.danavam`)
- polling the git HEAD of a branch
- webhooks

A schedule does not start a new run while its previous task is active. Scheduled tasks use the `deny` approval policy unless `--queue-approvals` is set. Schedules run inside `danavam center` or `danavam schedule daemon`.

## Desktop automation: evaluated, not implemented

Controlling native desktop applications (Windows UI Automation, AppleScript, xdotool) was evaluated against the platform's guarantees and left out:

- It cannot be confined to a project folder.
- Its actions cannot be classified reliably for approvals: a click in an arbitrary app has no command text to inspect.
- It cannot be undone from backups.
- It is fragile across application versions and screen layouts.

Web applications are covered by Playwright, and command-line tools by the shell. Revisit only with a per-application allow-list and a separate approval for every action.

## Tests

| Suite | Covers |
|---|---|
| `test/platform.test.js` | atomic store, task state machine, approvals, redaction, model router (mocked fetch), discovery fixtures, validation, scheduler, tool registry, tool gateway |
| `test/orchestrator.test.js` | the whole pipeline with a scripted model (`test/helpers/`): autonomous change with auto-repair, crash and resume in a killed child process, leftover-process cleanup, pause, resume, cancel, permission and approval enforcement, multi-agent ordering and parallel reviews |
| `test/browser-qa.test.js` | real Playwright against a static site and a Node server: console and page errors, failed requests and API calls, mobile overflow, screenshots, server shutdown, the vision path |
| `test/center.test.js` | Command Center authentication, Host and Origin checks, artifact confinement, controls, approvals, webhooks; CLI backward compatibility |
| existing suites | proxy conversion and streaming, executor tools, security guard, CLI, lifecycle, chat, browser attach |
