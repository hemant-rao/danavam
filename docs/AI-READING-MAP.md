# Danavam AI reading map

This map is for AI agents and new developers. It explains where everything is,
how a request flows, and which files to open for a change. Read this instead of
the whole repository. Search for a symbol before reading a big file.

---

## 1. The one-paragraph model

Danavam is a local bridge. A user runs `danavam setup` once. Then `claude
danavam`, `danavam ask`, `danavam chat` or `danavam task run` sends model
requests to `proxy/server.js`. The proxy translates Anthropic Messages API
requests to OpenAI-compatible providers. If the caller did not provide tools,
the proxy gives the model Danavam's 26 built-in tools, which run in
`proxy/smart-executor.js`. For autonomous tasks, `lib/orchestrator.js` runs a
team of agents through `lib/agent-loop.js`, and every risky tool call goes
through `lib/approvals.js`.

If you are new to the **product** rather than the code, read `README.md` first:
it has a 10-minute tutorial, a plain-language glossary and copy-ready recipes.

---

## 2. Fast path by task

| Task | Read |
|---|---|
| Fix a CLI option | `lib/task-cli.js` or the matching command in `bin/cli.js`, then the test |
| Change what needs approval | `lib/approvals.js`, `lib/tool-gateway.js`, `proxy/smart-executor.js` (search `approvalHandler`) |
| Fix a task-pipeline bug | `lib/orchestrator.js`, `lib/agent-loop.js`, `lib/agents.js` |
| Fix proxy conversion/streaming | `proxy/server.js` (search `convert`, `writeSSE`, `runToolLoop`) |
| Fix a shell/browser tool | `proxy/smart-executor.js` (search the tool name in `_toolHandlers` / execute switch) |
| Fix the dashboard | `lib/command-center.js`, `lib/center-ui/app.js`, `lib/center-ui/index.html` |
| Fix schedules | `lib/scheduler.js`, `test/platform.test.js` (scheduler describe) |
| Improve context handling | `lib/agent-loop.js` (`fitContext`), `proxy/smart-executor.js` (`_compactContext`) |
| Claude Code setup or permissions | `bin/cli.js` (`setupToolProvider`, `applyClaudeApprovalSettings`, `setClaudeAutoApprove`, `launchTool`) |

---

## 3. Repository tree

Line counts are approximate. Big files are marked so you search instead of
reading them end to end.

```text
bin/
  cli.js                     4.3k  all CLI commands, setup wizard, Claude mode, proxy start/stop

lib/
  approvals.js                240  risk categories + ApprovalEngine (interactive|queue|deny|auto)
  task-store.js               560  task folders, state machine, events, approvals, checkpoints
  orchestrator.js             860  autonomous task pipeline and agent coordination
  agent-loop.js              390  one agent's tool loop, context fitting, JSON extraction
  agents.js                   270  agent roles, prompts, permissions, model references
  tool-registry.js            110  tool names → risk, permissions, idempotent reads
  tool-gateway.js             270  per-agent permission check, backups, approval handoff
  llm.js                      520  providers, model capabilities, retries, fallback, usage
  free-models.js              240  free model catalog, limits, usage ledger, warnings, waterfall
  hints.js                    175  chat/CLI command hints and the fading hint bar
  run-control.js              132  pause/resume at safe points (no repeated calls)
  discovery.js                475  detect languages/frameworks/commands in a project
  validation.js               120  run project checks, classify failures, compare baseline
  browser-qa.js               300  start dev server, load pages, screenshots, console errors
  diff.js                      95  unified diffs
  redact.js                    90  masks keys/tokens/passwords before logs
  experience.js               280  local experience journal, suggestions and prompt hints
  report.js                   215  task report (Markdown + JSON)
  task-cli.js                 720  `danavam task`, `qa`, `agents`, `center`, `improve`, `schedule` registration
  command-center.js           260  dashboard HTTP API + static UI + SSE
  scheduler.js                485  cron/interval/watch/git/webhook schedules + self-improvement
  selftest.js                 685  `danavam selftest`
  paths.js                     25  ~/.danavam paths (respects DANAVAM_HOME)
  atomic-store.js             210  crash-safe JSON/JSONL read/write + locks
  process-utils.js             90  stop processes a task started
  progress.js                 140  live progress formatting
  keys.js                      75  saved provider keys
  autostart.js                195  opt-in login autostart

  center-ui/
    index.html                 80  dashboard markup
    app.js                    380  dashboard logic (vanilla JS, no build step)
    app.css                    95  dashboard styles

proxy/
  server.js                  1.8k  express server, API conversion, streaming, tool loop
  smart-executor.js          3.2k  26 tools, sandbox, command guard, approvals, context manager
  browser-overlay.js          375  "Danavam controls this tab" overlay
  chrome-attach.js            200  connect to the user's Chrome/Edge/Brave
  delete-confirm.js           245  red two-step delete dialog
  process-control.js          335  Windows Job Objects / POSIX process groups

test/
  platform.test.js            590  store, approvals, llm, discovery, scheduler, gateway, fitContext
  context.test.js             140  proxy context-window manager
  features.test.js             85  free models, usage warnings, waterfall, chat hints
  cli.test.js                 330  CLI, Claude auto-approve, executor hardening, free/tips
  center.test.js              255  dashboard API and browser page
  orchestrator.test.js        270  pipeline, recovery, approvals, review loop
  security.test.js            690  guards, path escapes, redaction, SSRF
  executor.test.js            190  tool behavior
  proxy.test.js               690  API conversion and streaming
  integration.test.js         365  end-to-end proxy flows
  attach.test.js              220  existing-browser attach
  browser-qa.test.js          115  QA report
  lifecycle.test.js            95  /health on a live proxy process
  overlay.test.js              100  overlay behavior
  conversion.test.js          325  message/tool conversion
  sse-format.test.js          150  server-sent events
  helpers/                      —  mock LLM, scenario builders, child task

docs/
  ARCHITECTURE.md              190  diagrams and design decisions
  AI-READING-MAP.md              —  this file
  adr/                           —  architecture decision records

bin/cli.js and proxy/smart-executor.js are large because they hold many
commands and tools. Use `grep`/search for the exact command or tool name.
```

---

## 4. Main flows

### 4.1 Setup

1. `bin/cli.js` parses `danavam setup`, `danavam claude <provider>`, etc.
2. `setupToolProvider()` saves the key under `~/.danavam/keys/` and writes the
   tool's own profile:
   - Claude Code: `~/.danavam/claude-settings.json` and
     `~/.danavam/claude-mode.json`.
   - Aider/Cursor/Continue: `~/.danavam/tools.json`.
3. For non-Anthropic providers, Claude's settings point
   `ANTHROPIC_BASE_URL` at `http://127.0.0.1:8083` and use the proxy token.
4. `applyClaudeApprovalSettings()` writes the permission mode:
   - explicit auto-approve on: `auto` for Anthropic, `bypassPermissions` otherwise;
   - explicit off: `default`;
   - no choice: Claude's default for Anthropic, `acceptEdits` for other providers.
5. `launchTool('claude', true)` starts Claude Code with
   `--settings ~/.danavam/claude-settings.json`.

### 4.2 `danavam ask` / `danavam chat`

1. `bin/cli.js` builds the request and ensures the proxy is running.
2. `proxy/server.js` receives an Anthropic Messages API request.
3. If the caller supplied tools, the proxy only translates and returns
   `tool_use` blocks. Danavam does not run caller-owned tools.
4. If the caller supplied no tools, the proxy adds its own tools and calls
   `runToolLoop()` → `executeToolCalls()` → `SmartExecutor.execute()`.
5. Tool results go back to the model until it answers or hits the turn limit.

### 4.3 `danavam task run`

1. `lib/task-cli.js` validates options and creates a task in `TaskStore`.
   Default approval policy is `queue`; a terminal run changes it to
   `interactive`; `--auto-approve` sets `auto`; `--unattended` sets `deny`.
2. `lib/orchestrator.js` runs the pipeline:
   discover → plan → implement → validate → browser QA → review → report.
3. Each agent gets a role from `lib/agents.js` and a restricted tool set from
   `lib/tool-gateway.js`.
4. `lib/agent-loop.js` runs one agent: call model, execute tools, append
   results, fit the context, repeat.
5. State, events, checkpoints and approvals are written by
   `lib/task-store.js` under `~/.danavam/tasks/<id>/`.
6. On crash, `danavam task recover` / `resume` continues from the last
   checkpoint. Interrupted non-idempotent tool calls are not repeated.

### 4.4 Approval flow

1. A tool call reaches `SmartExecutor.execute()` or `ToolGateway.call()`.
2. `lib/approvals.js` classifies it (`classifyToolCall`) into a category:
   delete, git-push, git-history, publish, deploy, database-destructive,
   credentials, security-boundary, financial, or plan.
3. If a category matched, `ApprovalEngine.request(info)` decides:
   - `allow` list: approved, `decidedBy: pre-approved`;
   - `auto`: approved, `decidedBy: auto-approve`;
   - `deny`: refused (fail closed);
   - `interactive`: asks twice in the terminal;
   - `queue`: writes a pending approval and waits for the dashboard or
     `danavam task approve`.
4. A refusal is returned to the model as a tool result. It must not retry the
   same action in another form.

### 4.5 Context fitting

There are two separate context managers:

- `lib/agent-loop.js` → `fitContext()`: used by task agents. The budget is
  `max(2000, 68% of the model window - output tokens - tool schema tokens)`. It
  shortens old tool results in stages, drops the oldest complete steps, and
  inserts a short note with the tools, recent commands/paths and the last
  assistant note. As a last resort it shortens a huge pasted task or system
  prompt, so the request does not keep failing.
- `proxy/smart-executor.js` → `loadContext()` / `maybeCompact()`: used by the
  proxy tool loop and at request start. `loadContext` accepts
  `{ maxTokens, extraTokens, model, provider }`, so the real window of the
  answering model is used and tool schemas are counted. It compacts at
  `compactThreshold` (default 0.85), preserves system messages and recent turns,
  and keeps tool call/result pairs together. `forceCompact({ targetRatio })`
  makes more room after a provider says the prompt is too long.
- `proxy/server.js` → `planContext()` builds a context plan per provider
  candidate. A context error compacts harder and retries once (`streamAttemptLoop`
  before SSE headers, `runToolLoop` for tool turns). A quota or unsupported-model
  error moves to the next waterfall model; a bad key or malformed request does
  not.

Token estimates count non-ASCII text as roughly one token per character so
Hindi, Chinese and emoji do not silently overflow the window.

### 4.6 Free models, limits and hints

- `lib/free-models.js` owns `FREE_MODELS`, `PROVIDER_LIMITS`, `WATERFALL` and
  `WARNING_BANDS`. It keeps a local ledger at `~/.danavam/usage.json` (resets at
  local midnight) and reads overrides from `~/.danavam/limits.json`.
  `recordUsage()` counts a call, `takeWarnings()` returns each newly crossed
  band once, `usageReminders()` repeats the remaining quota after 50%, and
  `waterfallFor()` builds the next-model order. Limits are safe defaults, not a
  promise from the provider; edit `limits.json` when an account differs.
- `lib/llm.js` appends the waterfall to `defaultCandidates()` and emits
  `usage_warning` events after each call. `proxy/server.js` → `providerCandidates()`
  does the same for the proxy and honours `DANAVAM_WATERFALL=off`.
- `lib/hints.js` owns `CHAT_COMMANDS`, `CLI_COMMANDS` and `GENERAL_TIPS`.
  `hintForInput()` picks the hint from what is being typed, and
  `createHintBar()` fades it in/out with a small frame loop. `bin/cli.js`
  (`runChat`) drives the bar; Claude Code/opencode draw their own input, so they
  get the same tips at launch and through `danavam tips`.

### 4.7 Pause and resume

- `lib/run-control.js` (`RunControl`, `createRunControl`) pauses only at safe
  points: before a model call, after the model answers and before its tools,
  and after the tools. It never aborts a provider call, because that would
  throw away tokens already paid for.
- `proxy/server.js` keeps one control per chat session in `runControls` and
  exposes `GET/POST /v1/danavam/control` (`status`, `pause`, `resume`,
  `toggle`). `runToolLoop` calls `control.checkpoint(signal)` at each safe
  point. The request stays open while paused; resume continues the same
  `currentMessages`, so no model call or tool step is repeated and no extra
  tokens are spent.
- `bin/cli.js` (`runChat`) sends `toggle` when the user presses Ctrl+P and
  ignores the key when no task is running. `lib/progress.js` renders `pausing`,
  `paused` and `resumed`. An answer that is already streaming finishes first;
  the next safe point holds.
- A paused run keeps the proxy's message slot, so other requests wait until it
  resumes. This is deliberate: the context manager is shared and resuming must
  continue the exact same window.

### 4.8 Dashboard and schedules

- `lib/command-center.js` starts an express app with `/api/*`, serves
  `lib/center-ui/`, and sends events over SSE.
- The API token lives in `~/.danavam/center-token`; it reaches the page in the
  URL fragment, not a query string.
- `lib/scheduler.js` runs only while `danavam center` or
  `danavam schedule daemon` runs. Schedules are created disabled. A scheduled
  task defaults to `deny`; `--queue-approvals` uses `queue`; `--auto-approve`
  uses `auto`.

---

## 5. Data on disk

```text
~/.danavam/
  claude-settings.json     Claude Danavam profile (env + permissions)
  claude-mode.json         provider, model, autoApprove choice
  tools.json               Aider/Cursor/Continue choices
  keys/<tool>/<provider>   saved API keys (owner-only)
  proxy-token              local proxy bearer token
  proxy.pid, proxy.log     proxy process + log
  center-token             dashboard API token
  executor-config.json     SmartExecutor settings (local file only)
  models.json              operator overrides for model capabilities
  agents.json              per-agent model overrides
  tasks/<id>/              task.json, events.jsonl, conversations/, artifacts/, backups/
  schedules.json           schedules
```

Test with a throwaway home: set `HOME` and `USERPROFILE` to a temp folder.
`lib/paths.js` respects `DANAVAM_HOME`.

---

## 6. Key symbols

| Symbol | File | Meaning |
|---|---|---|
| `PROVIDERS` | `bin/cli.js` | setup-time provider list |
| `setupToolProvider` | `bin/cli.js` | write a tool's provider profile |
| `applyClaudeApprovalSettings` | `bin/cli.js` | write Claude permission mode |
| `setClaudeAutoApprove` | `bin/cli.js` | `danavam claude auto on/off/status` |
| `startProxy` / `stopProxy` | `bin/cli.js` | manage the local proxy |
| `providerEnvironment` / `proxyEnvironment` | `proxy/server.js` | env passed to proxy |
| `resolveModel` | `proxy/server.js` | map Claude aliases to the configured model |
| `runToolLoop` | `proxy/server.js` | call model → run tools → repeat |
| `SmartExecutor.execute` | `proxy/smart-executor.js` | dispatch one tool call |
| `_guardCandidates` | `proxy/smart-executor.js` | normalise a command before classification |
| `_requireApproval` | `proxy/smart-executor.js` | call the approval handler |
| `loadContext` / `maybeCompact` | `proxy/smart-executor.js` | proxy context window |
| `ApprovalEngine._decide` | `lib/approvals.js` | approval decision |
| `classifyToolCall` | `lib/approvals.js` | risk classification |
| `TaskRunner.run` | `lib/orchestrator.js` | task pipeline entry |
| `runAgent` | `lib/agent-loop.js` | one agent's loop |
| `fitContext` | `lib/agent-loop.js` | trim a task agent's messages |
| `ToolGateway.call` | `lib/tool-gateway.js` | per-agent permission + approval |
| `TaskStore` | `lib/task-store.js` | task persistence |
| `Scheduler.fire` | `lib/scheduler.js` | start a scheduled task |
| `ModelRouter.chat` | `lib/llm.js` | provider request with retry/fallback |
| `recordUsage` / `takeWarnings` | `lib/free-models.js` | count a day's use, return newly crossed warnings |
| `usageReminders` / `waterfallFor` | `lib/free-models.js` | remaining quota line, next free models |
| `hintForInput` / `createHintBar` | `lib/hints.js` | pick a hint, fade it above the chat input |
| `resolveApiKey` / `waitForClipboardKey` | `bin/cli.js` | open the key page and capture the key |
| `providerCandidates` / `isFallbackError` | `proxy/server.js` | waterfall and when to switch model |
| `RunControl.checkpoint` | `lib/run-control.js` | hold a run at a safe point, then continue it |
| `/v1/danavam/control` | `proxy/server.js` | pause / resume / status for one chat session |

---

## 7. Recipes

### Add a CLI option

1. Add `.option()` and read `opts.<name>` in `lib/task-cli.js` or `bin/cli.js`.
2. Validate it early with a clear error.
3. Save it in task `options` if the worker must see it.
4. Add a test in `test/cli.test.js`, `test/center.test.js` or
   `test/platform.test.js`.

### Add a new approval category

1. Add the category to `CATEGORIES` in `lib/approvals.js` with a risk level.
2. Add command/write/browser patterns to the matching rule list.
3. Add a classification test in `test/platform.test.js`.
4. Make sure `interactive`, `queue`, `deny` and `auto` all handle it through
   `ApprovalEngine`; do not add a separate bypass.

### Add a new built-in tool

1. Add the tool in `lib/tool-registry.js` (name, risk, permissions, schemas).
2. Add the handler in `proxy/smart-executor.js` (`execute` switch or helper).
3. If it can change files or run commands, route it through the same
   `_safeExec` / approval path.
4. Add it to `getFunctionDefinitions()` if the model should see it.
5. Add tests in `test/executor.test.js` and, for risk, `test/security.test.js`.

### Add a task agent role

1. Add the role to `ROLES` in `lib/agents.js` (tools, output, max turns).
2. Add its prompt/step in `lib/orchestrator.js` if it takes part in the pipeline.
3. Add a model reference example in README if needed.
4. Add a permission test in `test/platform.test.js`.

### Change context behavior

1. Task agents: `lib/agent-loop.js` → `fitContext` and `estimateTokens`.
2. Proxy: `proxy/smart-executor.js` → `_estimateTokens`, `_checkAndCompact`,
   `_compactContext`, `_smartCompact`, `_shrinkToBudget`.
3. Run `node --test test/context.test.js test/platform.test.js`.
4. Keep tool calls and tool results together. Never drop the system prompt.

### Change the free-model list, a limit or the waterfall

1. Edit `FREE_MODELS`, `PROVIDER_LIMITS`, `WATERFALL` or `WARNING_BANDS` in
   `lib/free-models.js`. Keep the day reset at local midnight.
2. If a new provider joins the waterfall, add it to `lib/llm.js` `PROVIDERS`
   and the proxy provider table in `proxy/server.js`.
3. Run `node --test test/features.test.js test/platform.test.js`.
4. Keep the local-ledger wording: limits are safe defaults, not a promise from
   the provider. Users can override them in `~/.danavam/limits.json`.

### Change a chat hint or the hint animation

1. Edit `CHAT_COMMANDS` / `GENERAL_TIPS` in `lib/hints.js`; keep the meaning
   short and in simple English.
2. The bar is drawn in `bin/cli.js` `runChat` (`printHint`, the timer and
   `setInput`). Do not print it when the input is not a terminal.
3. Run `node --test test/features.test.js test/cli.test.js` and check
   `danavam tips`.

### Change the API-key setup flow

1. `resolveApiKey()` opens the provider URL with `openUrl()`, then waits up to
   60 seconds in `waitForClipboardKey()`. Keep the hidden prompt as fallback.
2. Never print the key. Save it through `lib/keys.js`.
3. Test with a throwaway `HOME` and `DANAVAM_HOME`.

### Change pause / resume behavior

1. `lib/run-control.js` owns the state machine and `checkpoint()`; keep pause
   at safe points only. Never kill a provider call to pause: that loses paid
   tokens and makes resume repeat work.
2. `proxy/server.js` → `runToolLoop` decides where the safe points are and
   passes the control in `toolContext`. The endpoint lives at
   `/v1/danavam/control`; it is token-protected like every other route.
3. `bin/cli.js` → `runChat` sends `toggle` on Ctrl+P. `lib/progress.js` shows
   the three events. Update `README.md`, `lib/hints.js` and `danavam tips`.
4. Run `node --test test/run-control.test.js` and the pause tests in
   `test/proxy.test.js`.

### Add a Claude permission mode

1. Edit `applyClaudeApprovalSettings()` in `bin/cli.js`.
2. Keep the tri-state: on / off / no explicit choice.
3. For non-Anthropic providers remember that Claude's auto classifier is not
   available; `bypassPermissions` is the explicit opt-in.
4. Test with a temp `HOME` in `test/cli.test.js`.

---

## 8. Test map

| Area | Test file |
|---|---|
| Approval engine + categories | `test/platform.test.js` |
| Task store, recovery, budgets | `test/platform.test.js`, `test/lifecycle.test.js` |
| Task pipeline / agents | `test/orchestrator.test.js` |
| Context window (proxy) | `test/context.test.js` |
| Context fitting (task agents) | `test/platform.test.js` (agent helpers) |
| Free models, limits, waterfall, chat hints | `test/features.test.js` |
| Pause / resume state machine | `test/run-control.test.js` |
| Pause / resume proxy endpoint | `test/proxy.test.js` (Pause and resume) |
| Dashboard API / page | `test/center.test.js` |
| CLI / Claude mode / auto-approve | `test/cli.test.js` |
| Proxy conversion / streaming | `test/proxy.test.js`, `test/conversion.test.js`, `test/sse-format.test.js` |
| Tool execution / guards | `test/executor.test.js`, `test/security.test.js` |
| Browser QA | `test/browser-qa.test.js` |
| Existing-browser attach | `test/attach.test.js` |
| End-to-end proxy | `test/integration.test.js` |

Run one file while working, then `npm test` before a pull request.

---

## 9. Token-saving rules for AI agents

1. Start here, then open only the file that owns the change.
2. In big files, search for the command/method name; do not read the whole file.
3. Read the test file for the area; it is usually shorter than the source.
4. Do not read `package-lock.json`, `node_modules/`, screenshots, task
   artifacts, or old planning documents.
5. Prefer `grep` for a symbol, then read ±40 lines around the match.
6. When editing, change the smallest block and keep the existing style.
7. Run the targeted test first. Run the full suite only after it passes.
