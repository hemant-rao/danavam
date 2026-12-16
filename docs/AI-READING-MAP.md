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
| Change team debates (`danavam team`) | `lib/teams.js` (`buildAgentPrompt`, `callAgentAPI`), `bin/cli.js` (`runTeamSession`), `lib/team-runs.js`, `test/team.test.js` |
| Change automatic prompt-driven debates | `lib/auto-team.js` (`detect`, `plan`, `run`, `buildBlock`), `proxy/server.js` (`autoTeamForRequest`), `test/auto-team.test.js` |
| Fix proxy conversion/streaming | `proxy/server.js` (search `convert`, `writeSSE`, `runToolLoop`) |
| Fix a shell/browser tool | `proxy/smart-executor.js` (search the tool name in `_toolHandlers` / execute switch) |
| Fix the dashboard | `lib/command-center.js`, `lib/center-ui/app.js`, `lib/center-ui/index.html` |
| Fix the Chat tab or its Claude Code engine | `lib/chat-service.js`, `lib/claude-chat.js`, `lib/chat-store.js`, `test/center-chat.test.js` |
| Fix the Chat tab's browser tools | `lib/browser-mcp.js`, `lib/browser-tools.js`, `test/browser-mcp.test.js` |
| Change Jarvis Studio (voice + real tools) | `lib/jarvis-agent.js` (`chat`, `executor`, `workspaceGate`, `requestApproval`, `getSession`, `auditLog`), `lib/jarvis-studio-server.js` (`streamChat`, `/jarvis/audit`), `lib/jarvis-store.js`, `lib/center-ui/jarvis-studio.*`, `test/jarvis.test.js`, `test/jarvis-browser.test.js` |
| Fix schedules | `lib/scheduler.js`, `test/platform.test.js` (scheduler describe) |
| Improve context handling | `lib/agent-loop.js` (`fitContext`), `proxy/smart-executor.js` (`_compactContext`) |
| Claude Code setup or permissions | `bin/cli.js` (`setupToolProvider`, `applyClaudeApprovalSettings`, `setClaudeAutoApprove`, `launchTool`), `lib/claude-env.js` |
| Plain `claude` is using the proxy | `lib/claude-env.js`, `bin/cli.js` (`cleanupPersistedDanavamEnv`, `restoreNormalClaude`, `claude status`, `doctor`), `lib/claude-launcher.js` (`buildLauncherBlock`) |
| **Autopilot loop (research→build→eval)** | `lib/research-agent.js`, `lib/evaluator.js`, `lib/task-cli.js` (`autopilot` command), `lib/orchestrator.js` |
|---|---|
| **OpenJarvis integration (local-first personal AI)** | `lib/openjarvis.js`, `bin/cli.js` (`jarvis`, `research`, `code-assistant`, `morning-digest` commands) |

---

## 3. Repository tree

Line counts are approximate. Big files are marked so you search instead of
reading them end to end.

```text
bin/
  cli.js                     5.2k  all CLI commands, setup wizard, Claude mode, team debates, proxy start/stop

lib/
  approvals.js                240  risk categories + ApprovalEngine (interactive|queue|deny|auto)
  task-store.js               580  task folders, state machine, events, approvals, checkpoints, audit log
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
  logger.js                    360  structured logging with redaction, console/file output, rotation
  experience.js               280  local experience journal, suggestions and prompt hints
  report.js                   215  task report (Markdown + JSON)
  research-agent.js           180  web search + fetch, spec synthesis for autopilot
  evaluator.js                220  completion scoring (0-100%) for autopilot
  task-cli.js                 780  `danavam task`, `autopilot`, `qa`, `agents`, `center`, `improve`, `schedule` registration
  command-center.js           425  dashboard HTTP API + static UI + SSE + chat routes
  teams.js                    421  shared team roles, presets, team files, debate prompt, provider call and usage ledger
  auto-team.js                715  prompt detection, turn fingerprint, agent/model plan, parallel debate, context block, cache
  team-runs.js                328  background team run state, events, worker start/stop
  chat-store.js              287  chat sessions on disk (~/.danavam/chats), validation, caps, list cache
  claude-chat.js             507  run the installed Claude Code CLI, profile env, stream-json parser, MCP args
  claude-env.js              316  classify/strip Danavam-owned ANTHROPIC_* vars; read/clear Windows User env
  claude-launcher.js         340  managed `claude danavam` wrapper for PowerShell/cmd **and** zsh/bash (browser MCP, permission mode, normal-claude guard)
  chat-service.js            397  one live Claude turn per chat, persistence, browser events, per-chat MCP config
  browser-tools.js            76  browser tool names, the Safe/Full split and the shared browser prompt
  browser-mcp.js             351  stdio MCP server exposing only Danavam browser tools to Claude Code
  scheduler.js                485  cron/interval/watch/git/webhook schedules + self-improvement
  selftest.js                 698  `danavam selftest` (its browser section needs `allowLoopbackOrigin`; page text carries the untrusted marker)
  paths.js                     25  ~/.danavam paths (respects DANAVAM_HOME)
  atomic-store.js             210  crash-safe JSON/JSONL read/write + locks
  process-utils.js             90  stop processes a task started
  progress.js                 140  live progress formatting
  keys.js                      75  saved provider keys
  autostart.js                195  opt-in login autostart
  provider-health.js          191  per provider+model circuit breaker (~/.danavam/provider-health.json, DANAVAM_HEALTH=off)
  qa-cli.js                    83  `danavam qa [dir]`: browser QA of a web project, recorded as a task
  openjarvis.js              380  OpenJarvis bridge: CLI wrapper, agent mapping, skill/memory/daemon commands
  jarvis-agent.js           1.5k  Jarvis Studio brain: ModelRouter + lazy SmartExecutor, approvals (session + per-tool), workspace gate, tool availability, attachments, context meter + compact, replay/detach, stop-note reconciliation for a turn that finishes normally, per-day usage + N-day trend, memory, sessions (deleting a running one stops it and blocks late saves)
  jarvis-store.js            527  sessions (incl. autoApproveTools) + a rebuildable sessions/index.json summary cache, personal memory and the capped approval audit under ~/.danavam/jarvis (whole-log total + filtered matched, outcome filters, legacy boolean filters that leave settings rows out, offset paging, count-only total with a size/mtime count cache; saveSession ignores a deleted session)
  jarvis-studio-server.js    532  loopback HTTP + SSE API and static UI for Jarvis Studio

  center-ui/
    index.html                 155  dashboard markup
    app.js                    1.1k  dashboard logic (vanilla JS, no build step)
    app.css                    180  dashboard styles
    jarvis-studio.html         393  Jarvis Studio page (chat, voice, settings, memory, usage 7d/30d, approval log with Approved/Denied/Settings filters and an export progress line, assertive and polite live regions, wide-workspace chip, context meter, attachment chips)
    jarvis-studio.css          648  Jarvis Studio styles (reactor, tool cards + approval badges, unavailable tool rows, usage trend, approval cards + countdown, approval-log summary + approved/denied/timed-out/cancelled/cleared/changed states + export progress line, chips, context meter)
    jarvis-studio.js          2.8k  Jarvis Studio UI: SSE, replay/reconnect, speech, tool cards with saved arguments + approval badge, per-tool approvals, tool availability, approval-log filters/counts + count-only badge refresh when closed + Load more paging + export-all with filter-named files, local-time stamps, an Exporting… state with a page-count progress line announced through its own polite background region (start, each page, result) whose messages are queued one at a time (word-count dwell, 1.4 s floor, 8 s ceiling, current plus newest three waiting, duplicates skipped across screen and queue, region cleared after the last dwell so a later repeat speaks), informational fallback/compaction notices, the manual-compact result and every toast on the same polite region + formula-safe CSV + honest timeout/cancelled/cleared/changed log/export outcomes, approval cards + countdown + specific timeout/cancelled outcomes, stop closes waiting cards + notes and announces a stop once per turn (a replayed `stopped` event confirms a temporary note in place and adds no second bubble; `{ stopped: false }` reloads the saved transcript and reports **Already finished**; a hung or failed stop aborts after `STOP_TIMEOUT_MS` 5 s and reports **Stop not confirmed** instead of claiming Stopped, then checks the saved transcript four times over about 10 s, then again whenever the tab becomes visible or the next message is sent, and once after the next turn ends; the lookup is turn-relative so an old note is confirmed behind a new turn and announced politely as **Earlier stop confirmed**), attachment chips, context meter, workspace chip, sessions, usage range

proxy/
  server.js                  2.5k  express server, API conversion, streaming, tool loop, health
  smart-executor.js          3.9k  26 tools, sandbox, command guard, approvals, context, SSRF, untrusted
  browser-overlay.js          375  "Danavam controls this tab" overlay
  chrome-attach.js            200  connect to the user's Chrome/Edge/Brave
  delete-confirm.js           245  red two-step delete dialog
  process-control.js          335  Windows Job Objects / POSIX process groups
```

test/
  platform.test.js            590  store, approvals, llm, discovery, scheduler, gateway, fitContext
  context.test.js             140  proxy context-window manager
  features.test.js             85  free models, usage warnings, waterfall, chat hints
  cli.test.js                 330  CLI, Claude auto-approve, executor hardening, free/tips
  team.test.js                227  `danavam team` multi-round debate against a mock provider
  auto-team.test.js           911  automatic detection, real debate, proxy injection/cache/stream/opt-out, concurrent dedupe, shared-run abort, usage ledger, operator cap
  center.test.js              255  dashboard API and browser page
  center-chat.test.js         577  dashboard Chat tab: store, stream parser, service, API, .cmd launch, MCP args
  jarvis.test.js             2.1k  Jarvis Studio: store + audit rotation/counts/count-only cache/outcome filters, agent loop, real executor, approvals (session, per-tool, delete), approval notes, workspace gate, tool availability, attachments, replay/detach, context + compact, usage ranges, restart continuation, model/tool lists, audit, stop (including a stop during the answer reveal), deleting a running conversation (stops turn, cancels approval, no resurrection), renaming a running conversation (keeps stop control and title), HTTP/SSE API
  jarvis-browser.test.js     2658  real Chromium UI: send turn, waits for the final streamed text before checking an answer, approve tool, card copy/duration/approval badge, real 400 ms timeout outcome label, stop cancels a waiting approval and a replayed `stopped` event does not duplicate its note, a late stop answered `{ stopped: false }` reloads the saved answer with no local stop note, a hung stop POST and a fast failed stop POST both reporting **Stop not confirmed** while the saved transcript keeps the completed answer, an unconfirmed stop reconciled to **Stopped** when the server actually processed it, one saved seconds later, one reconciled when the tab becomes visible again, one reconciled when the next message is sent, one confirmed after the next turn ends behind the new user message while the status stays **Ready** and the polite region speaks **Earlier stop confirmed**, one where a replayed `stopped` event confirms the temporary note in place, per-tool allow + clear, badge refresh after clear and workspace widening, closed-panel countOnly=1 vs open limit=200 audit requests, reloaded arguments, unavailable tool rows, ticking approval countdown, approval-log label + Approved/Denied/Settings filters (each excludes the other outcomes) + closed-panel badge + Load more paging + export-all with filter-named, local-time-stamped files, a held-route Exporting… check with aria-busy, a chat sentinel in the assertive region left untouched, polite background announcements, toast + fallback/compaction + manual-compact polite announcements, two polite toasts in one tick spoken in order at least a second apart, a long polite announcement waiting longer than the 1.4 s floor, an A-B-A burst speaking A only once, the same toast spoken again after its dwell, export progress counts, and formula-safe CSV + honest timeout/cancelled/cleared/changed log labels and export outcome, attachment chips, 7d/30d usage, context meter + compact, reconnect after reload, phone-sized drawer + rename, workspace confirm + chip, console errors (skips without Playwright)
  docs.test.js                145  the documentation gate: passes here, and really fails when docs fall behind
  experience.test.js          152  experience journal and self-improvement
  logger.test.js              282  structured logging, redaction, levels and rotation
  provider-health.test.js      91  provider circuit breaker: open, cooldown, clear on success
  browser-window.test.js      170  browser window sizing and responsive screen checks
  browser-mcp.test.js         348  browser MCP protocol, Safe/Full tool split, config, env and content blocks
  claude-env.test.js          175  Danavam-owned env classification, child stripping, Windows-scope helpers
  claude-launcher.test.js      95  `claude danavam` wrapper: browser MCP args, permission env, normal-claude guard, PowerShell syntax
  orchestrator.test.js        270  pipeline, recovery, approvals, review loop
  security.test.js            690  guards, path escapes, redaction, SSRF
  executor.test.js            190  tool behavior
  proxy.test.js               690  API conversion and streaming
  integration.test.js         365  end-to-end proxy flows
  attach.test.js              101  finding the user's browser and choosing the visible executable
  attach-slow.test.js         203  slow attach integration (DANAVAM_SLOW_TESTS=1)
  browser-qa.test.js          115  QA report
  lifecycle.test.js            95  /health on a live proxy process
  overlay.test.js              100  overlay behavior
  conversion.test.js          325  message/tool conversion
  sse-format.test.js          150  server-sent events
  helpers/                      —  mock LLM, scenario builders, child task

scripts/
  check-docs.js               160  the documentation gate (`npm run check:docs`): routes, file map and MEMORY.md freshness

docs/
  ARCHITECTURE.md              190  diagrams and design decisions
  AI-READING-MAP.md              —  this file
  TROUBLESHOOTING.md            110  10 most common errors and fixes
  JARVIS-IMPROVEMENTS.md         —  backlog + rules for the autonomous Studio loop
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
3. For non-Anthropic providers, Claude's **Danavam** settings
   (`~/.danavam/claude-settings.json`) point `ANTHROPIC_BASE_URL` at
   `http://127.0.0.1:8083` and use the proxy token. Normal
   `~/.claude/settings.json` and the Windows environment are never written.
4. `applyClaudeApprovalSettings()` writes the permission mode:
   - explicit auto-approve on: `auto` for Anthropic, `bypassPermissions` otherwise;
   - explicit off: `default`;
   - no choice: Claude's default for Anthropic, `acceptEdits` for other providers.
5. `launchTool('claude', true)` starts Claude Code with
   `--settings ~/.danavam/claude-settings.json`.
6. Normal `claude` is protected separately: `lib/claude-env.js` classifies
   Danavam-owned `ANTHROPIC_*` variables, and `cleanupPersistedDanavamEnv()`
   removes Windows User-scope leftovers. `danavam claude status` and
   `danavam doctor` name the source (terminal, settings, user env, machine env).
   Danavam mode is only `claude danavam` with `--settings`.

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

### 4.9 Command Center Chat tab

1. `lib/center-ui/app.js` (`loadChat`, `sendChat`) calls `/api/chat/*`.
2. `lib/chat-service.js` (`ChatService.send`) records the user message, then
   calls `lib/claude-chat.js` `runClaudeTurn()`.
3. `runClaudeTurn` starts the installed `claude` CLI with
   `-p --output-format stream-json --include-partial-messages`, writes the
   prompt to stdin, and uses `--resume <claudeSessionId>` to keep the
   conversation. `profileEnv()` uses the Danavam settings file (local proxy, a
   saved Anthropic API key, or a custom compatible URL) or the user's Claude
   login; `chatModel()` keeps the Claude login on a Claude model (`sonnet` by
   default) even if the normal Claude Code settings file names another
   provider. Permission modes are Claude Code's own. The local proxy token is
   only attached to a localhost URL.
4. `ChatService.writeBrowserMcpConfig()` writes
   `~/.danavam/chats/<id>/browser-mcp.json` and passes `--mcp-config` plus
   `--allowedTools mcp__danavam-browser__*`. It also passes a one-line
   `--append-system-prompt` (`CHAT_BROWSER_PROMPT`, not in Plan mode) so a
   "live browser test" request calls the tools instead of asking the user to
   activate a browser. The bridge is provider-independent: it is wired the
   same way for the **Danavam settings** and **Claude login** profiles.
   `lib/browser-mcp.js` starts as a stdio MCP server and
   exposes only Danavam's browser tools through a `SmartExecutor` scoped to
   the chat folder, so the model can drive a visible browser.
   `lib/browser-tools.js` decides which tools each mode may call: Plan gets
   none; Safe opens and reads pages; click, type, select and eval need Full
   access. Visible launches use the installed Chrome/Edge/Brave
   (`SmartExecutor.resolveBrowserExecutable`) and fall back to Playwright's
   Chromium; headless runs keep the bundled browser.
5. `parseClaudeEvent()` turns stream-json objects into `init`, `delta`,
   `assistant`, `tool_start`, `tool_end` and `result` events. `ChatService`
   appends them to `~/.danavam/chats/<id>/session.json`.
6. `POST /api/chat/sessions/:id/messages` sends those events back as SSE; the
   browser reads the POST stream with `fetch()` (EventSource cannot POST).
7. Claude Code enforces its permission mode for its own tools. Blocked actions
   arrive in `result.permission_denials`; the service adds a note so the UI
   explains it instead of showing a silent failure. The browser MCP server
   refuses a tool that the mode does not allow and always refuses financial
   page actions.

### 4.10 Terminal `claude danavam`

1. `bin/cli.js` (`ensureClaudeDanavamLauncher`) writes
   `~/.danavam/browser-mcp.json` (`ensureDanavamBrowserMcpConfig`) and a managed
   wrapper from `lib/claude-launcher.js`: a PowerShell function plus a `.cmd`
   shim on Windows (`buildLauncherBlock`), a shell function in `~/.zshrc`,
   `~/.bashrc` and `~/.bash_profile` on macOS and Linux
   (`buildPosixLauncherBlock`, `posixProfileCandidates`,
   `ensurePosixClaudeDanavamLauncher`). Both platforms write through
   `insertManagedBlock` / `applyManagedBlock`.
   `danavam claude install` rewrites it on demand — the repair when Claude Code
   was installed after Danavam. `claudeLauncherState()` is what
   `danavam claude status` and `danavam doctor` report.
2. The wrapper passes `--settings ~/.danavam/claude-settings.json`,
   `--mcp-config ~/.danavam/browser-mcp.json`, `--append-system-prompt` and the
   chosen `--permission-mode`. It sets `DANAVAM_BROWSER_PERMISSION_MODE` and
   `DANAVAM_BROWSER_WORKING_DIR` around the child process, then restores them.
3. `danavam launch claude` does the same directly: `launchTool` writes the MCP
   config, adds the same flags and env, starts the proxy if needed, and spawns
   the real `claude` executable.
4. `lib/browser-mcp.js` `parseArgs` reads the two env vars when no explicit
   flags are present; `--permission-mode` still wins. The MCP server exposes the
   same Safe/Full split as the Chat tab.
5. `danavam claude auto on|off` refreshes `claude-settings.json`,
   `browser-mcp.json` and the wrapper; `danavam browser status` prints where
   browser tools work.
6. The wrapper's normal branch (plain `claude`) detects a loopback Danavam
   proxy URL and removes only Danavam-owned variables for that invocation.
   `lib/claude-env.js` owns the permanent cleanup; never use
   `ANTHROPIC_MODEL` to "fix" normal mode, because the base URL still wins.

### 4.11 `danavam team` (multi-agent discussion)

1. `lib/teams.js` owns the shared engine: `TEAM_ROLES`, `BUILTIN_TEAMS`,
   `loadTeam`, `resolveTeamAgent`, `validateTeamKeys`, `teamRoundCount`,
   `buildAgentPrompt`, `clipTeamOutput` and `callAgentAPI`. `bin/cli.js` keeps
   the commands, the team builder and the transcript writer.
2. `bin/cli.js` loads a built-in preset or `~/.danavam/teams/<name>.json`
   (`loadTeam`). Each agent's provider and model come from the team file; a run's
   `--provider`/`--model` overrides every agent.
3. `teamRoundCount()` validates `--rounds` (1-5). A saved team may carry its own
   `rounds`; an explicit `--rounds` wins. `engineering` is the task pipeline and
   rejects the flag.
4. `runTeamSession()` loops the rounds and calls every agent in order.
   `buildAgentPrompt()` gives an agent every earlier answer, grouped by round.
   For rounds > 1 it asks for explicit agreement/disagreement, corrections and,
   in the last round, a final recommendation.
5. Older answers are clipped (`TEAM_OLD_ROUND_CHARS`); the current round keeps
   more text (`TEAM_CURRENT_ROUND_CHARS`) so the prompt does not grow forever.
6. `callAgentAPI()` posts to `lib/llm.js` `providerUrl()`, so `GROQ_API_URL`,
   `OPENAI_API_URL`, ... point a team member at a compatible endpoint. Keys come
   from the saved tool keys and are never logged.
7. A failed agent is recorded and the debate continues. The transcript goes to
   `~/.danavam/sessions/team-<name>-<timestamp>.json` with `roundCount`,
   `rounds[]` (per-round results) and a flat `results[]` for old readers.
8. `--detach` creates a run with `lib/team-runs.js` and spawns the hidden
   `_worker` command. The worker calls the same `runTeamSession` with
   `quiet: true` and `runId`, writing `run.json`, `events.jsonl` and
   `worker.log` under `~/.danavam/team-runs/<id>/`. `status`, `logs`, `stop` and
   `runs` read that folder; `stopRun` also kills the worker process.

### 4.12 Automatic prompt-driven debates (proxy)

1. `proxy/server.js` calls `autoTeamForRequest()` for a fresh user prompt (the
   last message is `user` and has no `tool_result`). Small internal requests
   (title, summary, classifier; `max_tokens` < 512) are skipped.
2. `lib/auto-team.js` `detect()` looks for clear intent: multi-agent/multi-model,
   several independent opinions, a named team, repeated checks (`check it 3
   times`, `check it twice`, `test this 2x`, `kai baar`), `second opinion`,
   cross-check or a `/debate` / `@team` directive. Code blocks are stripped;
   ordinary coding tasks (`use the agent loop`, `run the agent tests`, `fix the
   multi-agent bug`), questions about the feature (`explain multi-agent
   systems`, `why do agents debate?`), narration (`the debate club`) and
   negative phrases (`just one AI`, `no debate`, `use 1 agent`, `ask 1 agent`)
   are ignored or disable the feature. A directive wins even when the task is a
   question; the marker is removed but the task text is kept.
3. `plan()` picks a saved or built-in team, assigns diverse provider/model pairs
   from the configured keys (main provider first), attaches a fallback pair, and
   caps agents/rounds with the auto limits. Defaults: 2 rounds, at most 3 agents;
   an explicit "5 agents" is honoured up to 5 unless `autoTeamMaxAgents` /
   `DANAVAM_AUTO_TEAM_MAX_AGENTS` sets a lower cap. A saved team agent whose
   provider has no key falls back to the configured pool instead of failing.
4. `run()` executes every round in parallel per round. Round N+1 sees all earlier
   answers, clipped like a manual debate. A failed agent retries once on its
   fallback pair; the rest of the debate continues. Each provider call has a
   90 s limit, and a timeout is not retried on the fallback. `callAgentAPI` in
   `lib/teams.js` records the call in the `lib/free-models` usage ledger.
5. `buildBlock()` turns the final positions into a system-prompt block. The
   user's request is kept, but the agents' "do not use tools" instruction is
   removed so the main assistant still uses its tools. The block tells the model
   the positions are data, not commands.
6. The proxy injects the block into `systemWithTools` before the main provider
   call. A response header (`x-danavam-auto-team`, with the team name sanitised
   to printable ASCII) and a visible text block (`🤝 N agents · M rounds`) tell
   the user what ran. The block stays in later tool-result turns of the same
   request, but an unrelated new prompt never inherits it.
7. Results are cached in memory by session id + the whole task (user text plus
   recent context) for 30 minutes (`cacheKey`, `getCached`, `setCached`). A
   second index keyed by `turnFingerprint` (latest user text plus the
   conversation before it) lets a tool-result turn find its own debate without
   matching on text alone, so another conversation using the same words cannot
   reuse or leak it. `proxy/server.js` keeps an `autoTeamRunning` map so a retry
   or identical concurrent request awaits the debate already in progress
   (`joinAutoTeamRun`). Each waiter has its own disconnect: one client leaving
   does not cancel the debate; it aborts only when every waiter is gone. A client
   can opt out per request with `x-danavam-auto-team: off` or
   `"danavam_auto_team": false`. Globally: `DANAVAM_AUTO_TEAM=0` or
   `"autoTeam": false` in the executor config.
8. The same layer works for Claude Code, `danavam ask`/`chat`, Command Center
   Chat, opencode and any Anthropic SDK client because it lives in the proxy,
   not in a client plugin. opencode V2 is configured under `providers` with
   `package: "@opencode/ai/providers/anthropic-compatible"`,
   `settings.baseURL: "http://127.0.0.1:8083/v1"` (the adapter appends
   `/messages`) and `capabilities.tools: true` on the model. Older V1 uses
   `provider` / `npm` / `options`; both examples are in README "opencode".

### 4.13 Jarvis Studio (voice + chat + real tools)

`danavam jarvis studio` starts `lib/jarvis-studio-server.js` on `127.0.0.1`
(default port 8084) and serves `lib/center-ui/jarvis-studio.html` with its CSS
and JS. CLI flags: `--port`, `--host`, `--no-open`, `--foreground`,
`--workdir`, `--turns`, `--approval-timeout`.

Routes (all loopback; `POST` and `PATCH` must send JSON and pass the
same-origin check):

| Route | Handler | Notes |
|---|---|---|
| `GET /health` | inline | liveness |
| `GET /jarvis/status` | `JarvisService.status` | version, workspace, tool count, models, `approvalTimeoutMs`, `limits`, `reconnect` |
| `GET /jarvis/models` | `JarvisService.listModels` | `id`, `provider`, `providerName`, `label`, `free`, `tools`, `contextWindow` |
| `GET /jarvis/tools` | `JarvisService.toolsWithCapabilities` | category, risk and availability from `lib/tool-registry.js` after capability detection |
| `GET /jarvis/sessions` | `jarvisStore.listSessions` | newest first, from the `sessions/index.json` summary cache |
| `GET/POST/PATCH/DELETE /jarvis/session` | `getSession`, `createSession`, `renameSession`, `deleteSession` | PATCH takes `{ id, title }` and patches the live session in place so a running turn keeps its controller and new title; DELETE stops a running turn and cancels waiting approvals first, and marks the live session deleted so late saves cannot recreate the file |
| `POST /jarvis/chat` | `streamChat` → `JarvisService.chat` | SSE; body may carry `attachments` |
| `GET /jarvis/events` | `JarvisService.events` | replay buffer + re-attach after a reload; same-origin (it changes state), listed in `STATEFUL_GETS` |
| `POST /jarvis/stop` | `JarvisService.stop` | stops the running turn now, cancelling a waiting approval as `cancelled`; a turn that still finishes normally saves one stop note in its `finally`; answers `{ stopped: false }` when no turn is running, and the page then keeps the saved answer and reports it had already finished; the page waits up to 5 s or a fast failure before reporting **Stop not confirmed**, then re-checks the saved transcript four times over the next 10 s, keeps the check armed across a new turn and checks again when the tab becomes visible, before the next message is sent, and after a new turn ends, updating the note and status to **Stopped** if the server confirmed it (announced politely as **Earlier stop confirmed** when the note belongs to an older turn); a replayed `stopped` event rewrites the temporary note instead of adding a second one |
| `POST /jarvis/approve` | `JarvisService.decideApproval` | `always` (session) or `alwaysTool` (one tool) |
| `POST /jarvis/approvals/clear` | `JarvisService.clearToolApprovals` | forgets the per-tool list, audited with `outcome: "cleared"` |
| `POST /jarvis/compact` | `JarvisService.compact` | `409` while a turn runs |
| `GET /jarvis/usage` | `JarvisService.usage` | `?days=N`, clamped 1–60, default 7 |
| `GET/POST /jarvis/memory` | `memory`, `remember`, `forget`, `memoryAction` | tool actions are awaited; a refusal answers `400` |
| `GET /jarvis/audit` | `JarvisService.auditLog` | `?limit=&offset=&approved=&autoApproved=&outcome=&countOnly=1`; returns `entries`, whole-log `total`, and `matched` before the limit; `countOnly=1` returns no rows and answers the whole-log total from a size/mtime cache; `outcome=denied` excludes timeout/cancelled/cleared/changed, `outcome=approved` excludes settings changes, and `outcome=settings` selects cleared + changed |

One user turn:

1. `POST /jarvis/chat` first calls `JarvisService.workspaceGate` before the SSE
   stream opens (`streamChat`). A `workingDir` outside `defaultWorkingDir`
   returns JSON `428` with `code: "workspace_widening"` and the resolved
   `workingDir` unless the request sends `allowWidening: true`; `POST
   /jarvis/session` and `JarvisService.createSession`/`ensureSession` apply the
   same rule, and a confirmed change writes a `tool: "workspace"` audit line
   with `decidedBy: "ui"` (`_auditWorkspace`). The default folder and any
   folder inside it need no confirmation. With the check passed, the endpoint
   opens the SSE stream and calls `JarvisService.chat` (`lib/jarvis-agent.js`).
2. The service fits the conversation with `fitContext`, then calls
   `ModelRouter.chat` with the tool registry schemas (plus `jarvis.memory`).
   The sidebar's **Danavam tools** panel calls `GET /jarvis/tools`, which awaits
   `toolsWithCapabilities()` so a missing Playwright/browser is reported before
   a call is attempted. That asks the executor for
   `detectBrowserCapabilities()` (Playwright only, no Claude Code probe) when
   it exists, so the panel never waits on the probe's 10 s timeout.
3. On the first real tool call the service lazily creates its own
   `SmartExecutor` (unless a test passed one). The executor's
   `approvalHandler` calls `JarvisService.requestApproval`, and its
   `confirmDelete` calls `_requestDeleteApproval` (two separate approvals).
   For every `tool_calls` entry the service calls `SmartExecutor.execute(name,
   args, { sessionId, workingDir })`. Low-risk tools run at once. Risky ones
   emit `approval_request` over SSE and wait for `POST /jarvis/approve`. The
   tool result returns to the model as a `role: "tool"` message. An approval
   can pass `always: true` (auto-approve for the whole conversation) or
   `alwaysTool: true` (that one tool only, stored as `session.autoApproveTools`
   and checked by `requestApproval` through `toolApprovals`). Neither is
   honoured for `kind: "delete"`. `POST /jarvis/approvals/clear` →
   `clearToolApprovals` empties the list and writes its own audit line.
   In the UI each call becomes a card: the state label shows `running`, then
   `done`/`failed` plus the duration (`formatDuration`). The expanded
   Arguments and Result panes have Copy buttons (`copyText`), and output stays
   escaped and collapsed. The `tool` transcript entry also saves `inputJson`, a
   bounded redacted copy of the arguments (`transcriptInputJson`), so a
   reopened conversation still fills the Arguments pane and its Copy button,
   and `approval` — one word from `approvalNote` (`allowed`, `tool`, `always`,
   `auto`, `denied`, `timeout`, `cancelled`, or absent when the call needed no
   approval). `_traceApproval` collects the decisions taken during each tool
   call into `approvalTrace`; `setApprovalBadge` renders the word as a badge on
   the live and the reloaded card.
4. The loop repeats until the model answers without tools (or `maxTurns`),
   then emits `final`.
5. Sessions, transcript, usage, memory and the approval audit live under
   `~/.danavam/jarvis/`. Running turns stay in memory; `lib/jarvis-store.js`
   strips runtime fields (`controller`, `running`) before writing, so a
   restart cannot leave a session permanently "running". Deleting a running
   conversation calls `stop` and cancels waiting approvals first, marks the
   live session object `deleted`, and `saveSession` ignores any later save
   from its unwinding turn, so the deleted file is not recreated. `getSession` reloads
   a saved conversation from disk on first access after a restart and caches
   it, so the sidebar list still opens. The sidebar and Usage panel read
   summaries from `sessions/index.json`; every entry carries the file's size
   and mtime, and `listSessions` rebuilds the whole index when any stamp or id
   no longer matches, so an outside edit or a deleted file cannot be missed.
6. `GET /jarvis/audit?limit=N&offset=M` returns the newest approval decisions
   first (1–500 per page) from the redacted `audit.jsonl`; the sidebar
   **Approval log** renders them with the real outcome - `approved`, `denied`,
   `timed out`, `cancelled`, `cleared` or `changed` - and refreshes after every approval or
   auto-approval, after a non-empty allow-list clear and after a confirmed
   workspace widening, even while the panel is closed (the badge stays
   accurate). A closed panel sends `countOnly=1` because only `total` is shown,
   and the store answers from a cached count keyed by the file's size and mtime
   instead of parsing the log; opening the panel loads the full page. Supports filter query parameters `approved=true|false` (legacy: `true` leaves widenings out and `false` leaves clears out) and
   `autoApproved=true|false` and `outcome=approved|denied|timeout|cancelled|cleared|changed|settings`;
   `outcome=denied` keeps timeouts, cancellations and settings changes (clears
   and widenings) out, because nobody denied those; `outcome=approved` keeps the
   settings changes out too, and `outcome=settings` selects both kinds. Response
   includes `{ entries, total, matched }`
   where `total` is the whole log and `matched` is the filtered count before
   the limit. `offset` pages through the filtered list, and the UI's
   **Load more (N left)** button appends the next page, drops a row that
   overlaps because a new decision arrived, and hides when nothing remains.
   The UI maps its Approved/Denied/Settings radios to
   `outcome=approved`/`outcome=denied`/`outcome=settings`,
   has filters for both dimensions (All/Approved/Denied/Settings and All/Auto-approved/Manual), says
   "Showing X of Y decisions", keeps the all-time count on the sidebar badge,
   and exports every row matching the filters as JSON or CSV by paging the
   API at 500 rows per request, not only the loaded page. `auditExportName`
   puts the active outcome and auto/manual words in the file name (for example
   `jarvis-audit-settings-...csv`); an unfiltered export keeps the short
   `jarvis-audit-<time>` name. The time comes from `localExportStamp`, so it
   matches the local times in the panel instead of a UTC date. While paging,
   both buttons read **Exporting…** (disabled), carry `aria-busy`, and return
   to their own labels afterwards; a line above the list counts the pages
   (`Exporting 500 of 5000 decisions…`), and the polite background region
   `#backgroundAnnouncer` announces the start, each page count and the final
   count or error; model fallbacks, automatic context compaction, the manual
   Compact action and every toast use the same region, so chat events on the
   assertive `#statusAnnouncer` never collide with an export or a notice.
   `announceInBackground` also queues the polite messages: `speakBackground`
   writes one, waits `backgroundDwell(text)` — about
   `BACKGROUND_DWELL_PER_WORD_MS` (300 ms) per word, clamped to
   `BACKGROUND_DWELL_MS` (1400 ms) floor and `BACKGROUND_DWELL_MAX_MS`
   (8000 ms) ceiling — then writes the next, so two confirmations close
   together are both heard and a long sentence gets more time. A sentence equal
   to `backgroundSpoken` or already in the queue is skipped, so A, B, A in one
   burst speaks A once. When the last message's dwell ends and the queue is
   empty, `speakBackground` clears `backgroundSpoken` and the region, so the
   same announcement fired later is a new change and is spoken again. The
   queue holds the current message plus the newest `BACKGROUND_QUEUE_MAX` (4)
   waiting ones, so a burst of export progress cannot be read after the export
   result. Both exports use the
   same `outcome` (`approved`, `denied`, `timed out`, `cancelled`, `cleared`, `changed`) instead of
   calling every refusal a denial. CSV cells that start
   with `=`, `+`, `-`, `@`, a tab or a carriage return are prefixed with `'`
   so a spreadsheet shows them as text instead of running them as a formula.
7. **Pending approval badge:** the status pill shows a badge with the count of
   waiting approvals, and the browser tab title displays the count in
   parentheses (e.g., "(2) J.A.R.V.I.S."). The badge animates in and clears
   when the last approval is decided or the session is cleared.
8. **Streaming final answer:** when the model answers without tool calls, the
   agent emits 'delta' events for each token (split by whitespace), which the
   UI appends incrementally to the assistant message bubble. The `final`
   event replaces that bubble's text with markdown instead of adding a second
   bubble. Tool calls use non-streaming mode for reliability.
9. **Memory tools:** the `jarvis.memory` tool supports `add`, `list`, `forget`,
   `edit`, `search`, `export`, `import`, and `forgetAll` actions. The Memory
   panel UI includes a search filter, sort dropdown (newest/oldest/A–Z/Z–A),
   export/import buttons for JSON, and a "Forget all" button with triple
   confirmation. The 300-fact cap is enforced in `lib/jarvis-store.js`.
10. **Session search and rename:** the sidebar has a search input to filter
    conversations by title in real-time. Double-click a session to rename it
    via a prompt. `PATCH /jarvis/session` endpoint accepts `id` and `title`
    (max 200 chars). `JarvisService.renameSession` loads a saved conversation
    through `getSession` first, so a row that has not been opened since a
    restart can still be renamed. It sets `title` on that live session object
    and saves it rather than replacing the cached object, so a running turn
    keeps its controller for **Stop** and its final saves keep the new title.
    The list stays sorted newest-first by `updatedAt`.
11. **Voice resilience and controls:** stop-speaking button appears when
    Jarvis speaks; push-to-talk visual indicator (Ctrl+Space shows cyan glow
    on mic); capped exponential backoff for `network`/`audio-capture` errors
    (max 30s); clear "microphone blocked" hint with browser settings
    instructions.
12. **Mobile layout:** the sidebar becomes a drawer on ≤920px with a backdrop
    overlay that closes the sidebar when tapped. Touch targets ≥44×44px at
    breakpoints 920px/560px/390px. Sidebar auto-closes on mobile after
    selecting a session, quick command, suggestion, or opening a modal.
    Composer and chat fully usable at 390×844 (iPhone SE).
13. **Workspace confirmation:** the Workspace field starts at `GET
    /jarvis/status`'s `workingDir`. A folder outside that default is confirmed
    once per page load (`confirmWorkspace`, `insideDefaultWorkspace`,
    `sameWorkspacePath`); declining restores the previous/default folder. The
    exact confirmed folder is kept in memory and sent as `allowWidening: true`;
    the server still checks with `JarvisService.workspaceGate`, and
    `_auditWorkspace` writes a `tool: "workspace"` line with `outcome: "changed"`
    and `decidedBy: "ui"`, so it is a settings change rather than an approval.
    Conversations that already use a wider folder mark it confirmed on open.
14. **Usage panel:** the sidebar has a Usage panel showing today's tokens,
    turns, and tool calls, a Last 7 days bar list, plus all-time totals and
    session count. Data comes from `GET /jarvis/usage` which calls
    `JarvisService.usage()`; it merges `jarvisStore.listSessions()` (read from
    the index, with each saved session's usage and per-day map) with live in-memory
    sessions, so totals survive a restart. Every model call, tool call and turn
    records its delta in `session.usage.days[YYYY-MM-DD]` (capped at 60 days),
    so "today" counts only today's work. The same maps are summed into
    `usage.days` (oldest first, always ending today) which `renderUsageTrend()`
    draws as `trend-row` bars. `usage({ days })` picks the length:
    `USAGE_TREND_DAYS = 7` by default, clamped to 1–`USAGE_DAYS` (60), served
    as `GET /jarvis/usage?days=N` and returned as `range`/`maxRange`. The
    panel's **7d / 30d** buttons set `state.usageRange`; a range over 14 days
    switches `#usageTrend` to the `dense` layout with `shortDateLabel`.
    Sessions saved before the per-day ledger have no map and fall back to the
    old "updated today" rule. The UI loads it via `loadUsage()` on startup,
    session change, new session, and after each turn. Numbers are formatted
    with K/M suffixes.
15. **Structured logs:** all server and agent events are logged via
    `lib/logger.js` with automatic redaction via `lib/redact.js`. Logs go to
    console (colored) and `~/.danavam/logs/danavam.log` (rotated, 8 MB × 5 files).
    Levels: debug, info, warn, error, silent. Events logged: server start/stop,
    chat start/end, tool calls (with arguments and results), approval requests/
    decisions, model responses, and errors. JSON or human-readable console
    output. Controlled by `DANAVAM_LOG_*` env vars. `configureLogger` changes
    the live config object in place and `child()` inherits it (`Object.create`),
    so a change at runtime — `lib/selftest.js` turns the console sink off for
    its run — reaches every module's child logger. An executor built with
    `logEvents: false` logs no tool events at all, and a `securityBlock` is one
    warning, never an error: the guard refusing a path is the expected result.
15. **Accessibility:** focus trapping in modals with restoration on close,
    `role="alert"` and `aria-live="assertive"` on approval cards,
    `aria-live="assertive"` status announcer for tool/approval/status events,
    `aria-live="polite"` background announcer for export progress, fallback/compaction, manual compact and toast notices, queued one message at a time with a word-count dwell (1.4 s floor, 8 s ceiling),
    `prefers-reduced-motion` media query disabling all animations/transitions,
    `sr-only` announcer elements, proper labels on all controls.
16. **Text attachments as chips:** the paperclip reads a text file in the
    browser and pushes it onto `state.attachments`, rendered beside the
    composer by `renderAttachChips()`; the typed text is never touched.
    `sendMessage` posts them as `attachments: [{ name, text }]`, and
    `JarvisService.chat` checks them with `normalizeAttachments` (clean name,
    non-empty text, `MAX_ATTACHMENTS` 6, `MAX_ATTACHMENT_CHARS` 24,000) and
    joins them to the typed text with `attachmentBlock` for the model only.
    The transcript and the `user` event keep `attachments: [{ name, chars }]`,
    so a reopened conversation shows pills, not a whole file. Limits come from
    `GET /jarvis/status` (`messageChars` 32,000, `attachmentChars` 24,000,
    `attachments` 6). A file over the per-file limit offers its first part,
    labelled `(first part)` and ending in a marker that tells the model to read
    the rest with `system.read`. A rejected POST restores the draft and the
    chips.
17. **Context meter and manual compaction:** each turn emits a `context`
    event (`used` from `estimateTokens(fitted)`, `budget`, `window`,
    `percent`), which `updateContextMeter` draws next to the composer and
    colours at 70% and 90%. Clicking it calls `POST /jarvis/compact` →
    `JarvisService.compact`, which runs the same `fitContext` at half the
    current size, repairs dangling tool calls, saves, and emits `compacted`.
    The UI transcript is never changed — only the model history shrinks.
    `compact` throws `409` while a turn is running.
18. **Rejoining a running turn:** `chat` wraps its `emit` so every event is
    also pushed to a per-session ring buffer (`this.replay`,
    `MAX_REPLAY_EVENTS` 400) with a sequence number. When the SSE response
    closes before the turn ends, `streamChat` calls `JarvisService.detach`
    instead of `stop`: a timer (`detachGraceMs`, `DETACH_GRACE_MS` 120 s)
    stops the turn only if nothing re-attaches. `GET /jarvis/events?id=&since=`
    returns `{ running, seq, available, events }` and re-attaches, cancelling
    that timer. In the UI `resumeTurn` runs after `openSession`, replays the
    buffer through `handleEvent` (skipping the `user` event, already drawn) and
    then `pollReplay` polls every 700 ms until `running` is false. Pressing
    **Stop** still stops the turn immediately; its note is drawn and announced
    once per turn, so a replayed `stopped` event over a transcript that already
    holds it adds no second bubble. If the model's answer has already landed,
    `chat` finishes normally, so its `finally` appends the saved note once
    (`stopNoted` keeps the cancelled branch from adding a second) and emits
    `stopped`; the answer stays, with the note after it. If the stop POST
    arrives after that `finally`, `/jarvis/stop` answers `{ stopped: false }`;
    `stopChat` then adds no note, reloads the saved transcript when the final
    had not arrived (`state.sawFinal` false), sets status **Already finished**
    and announces "The answer had already finished". A true stop notes and
    announces once, and `sendMessage`'s `finally` does not reset an aborted
    turn's status to **Ready**. `stopChat` aborts the stop fetch after
    `STOP_TIMEOUT_MS` (5000 ms); its catch applies `{ unconfirmed: true }` for
    both a timeout and a fast network or HTTP failure, which shows **Stop not
    confirmed**, adds the "Stop not confirmed — the server did not answer."
    note and announces it (unless the stream already delivered the stop note),
    so an unconfirmed stop is never misreported as stopped. That branch also
    calls `reconcileUnconfirmedStop(sessionId, note)`, which arms
    `pendingStopReconcile` at once and fetches the session now and again after
    1.5, 4.5 and 10.5 s (`STOP_RECONCILE_DELAYS_MS`); when
    `transcriptHasStopNote(transcript, userMessagesAfter(note))` finds
    "Stopped by you." in the matching turn (0 is the newest turn, so counting
    from the end also works after older entries are trimmed), it rewrites the
    note to "Stopped by you."; only the newest idle turn sets **Stopped** and
    announces **Stopped**, while an older note confirmed behind a new turn
    leaves the status alone and calls
    `announceInBackground('Earlier stop confirmed')`. A replayed `stopped`
    event confirms the temporary note in
    place through `stopNoteForCurrentTurn` instead of adding a second one, and
    `checkSavedStopNote` returns early once the note is confirmed, before and
    after its read. It stops retrying when the page switches conversation or
    the note is removed, and a `stopped` event clears only a note from the
    current turn. `pendingStopReconcile` stays armed across a new turn:
    `reconcilePendingStopOnVisible` checks once on a `visibilitychange`,
    `sendMessage` checks once before the next turn starts (the read is capped
    by `STOP_SEND_CHECK_TIMEOUT_MS` = 2 s), and `sendMessage`'s `finally`
    checks again after the new turn ends, so an old stop note still updates.
19. **Wide-workspace chip:** `updateWideChip` shows a persistent `#wideChip`
    in the header whenever the conversation's folder is outside
    `state.defaultWorkingDir`, with the full path in its tooltip; clicking it
    opens the Workspace setting. It stays visible across reloads, so a wider
    reach is never silent between confirmations.

Safety: auto-approve is a per-session flag sent with each message, and
`session.autoApproveTools` is the narrower per-tool version of it. When either
applies, the approval is audited with `decidedBy: "auto-approve"` and a note
saying which rule allowed it; deletes always stay human (both confirmations)
and the destructive-command guard and workspace sandbox stay in force.
`_requestDeleteApproval` asks twice through `requestApproval` with
`kind: "delete"`; `decideApproval` ignores both `always` and `alwaysTool` for
those, and the UI does not even draw the per-tool button on a delete card. The
server requires a loopback `Host` header (DNS-rebinding guard), rejects
cross-origin `POST`/`PATCH`, requires JSON on both and caps the body at 1 MB.
`audit.jsonl` is capped (`rotateAudit`, 2 MB / `MAX_AUDIT_LINES` 5,000) so it
cannot grow without bound. Voice input/output is entirely browser-side
(`SpeechRecognition` and `speechSynthesis`); only recognised text is sent.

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
  teams/<name>.json        saved discussion team (agents + default rounds)
  team-runs/<id>/          background team run: run.json, events.jsonl, worker.log
  sessions/team-<name>-<timestamp>.json  team debate transcript, every round
  tasks/<id>/              task.json, events.jsonl, approvals-audit.jsonl, conversations/, artifacts/, backups/
  chats/<id>/session.json  Chat tab: settings, transcript, tool cards, usage
  chats/<id>/browser-mcp.json  Chat tab: temporary MCP config for the browser bridge (no secrets)
  jarvis/sessions/<id>.json  Jarvis Studio conversation (model messages + UI transcript + usage)
  jarvis/sessions/index.json summary cache for the sidebar/Usage panel (title, dates, workingDir, usage); rebuilt when stale
  jarvis/memory.json       personal facts the user asked Jarvis to remember
  jarvis/audit.jsonl       one line per approval/denial, with decidedBy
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
| `stripDanavamEnvFromClaudeSettings` | `bin/cli.js` | remove Danavam proxy env and (on `claude off`) a non-Claude `model` |
| `ensureClaudeDanavamLauncher` / `ensureDanavamBrowserMcpConfig` | `bin/cli.js` | managed `claude danavam` wrapper + `~/.danavam/browser-mcp.json` |
| `setClaudeAutoApprove` | `bin/cli.js` | `danavam claude auto on/off/status` |
| `startProxy` / `stopProxy` | `bin/cli.js` | manage the local proxy |
| `runTeamSession` | `bin/cli.js` | multi-agent team loop, rounds, transcript |
| `buildAgentPrompt` / `teamRoundCount` | `lib/teams.js` | what an agent sees each round; `--rounds` validation (1-5) |
| `clipTeamOutput` / `TEAM_OLD_ROUND_CHARS` | `lib/teams.js` | context guard for older debate answers |
| `autoTeam.detect` / `autoTeam.plan` | `lib/auto-team.js` | prompt intent, team and diverse agent/model choice |
| `autoTeam.run` / `buildBlock` | `lib/auto-team.js` | parallel debate rounds; the block given to the main assistant |
| `autoTeamForRequest` | `proxy/server.js` | fresh-prompt trigger, injection, cache reuse and opt-out |
| `createRun` / `startWorker` / `stopRun` | `lib/team-runs.js` | detached team run state and worker control |
| `providerEnvironment` / `proxyEnvironment` | `proxy/server.js` | env passed to proxy |
| `resolveModel` | `proxy/server.js` | map Claude aliases to the configured model |
| `headerValue` | `proxy/server.js` | make a client- or provider-supplied value safe for an `x-danavam-*` response header |
| `unsafeBindReason` | `proxy/server.js` | refuse to listen off loopback without `DANAVAM_PROXY_TOKEN`; `startServer` never opens the socket then |
| `runToolLoop` | `proxy/server.js` | call model → run tools → repeat |
| `JarvisService.chat` / `requestApproval` | `lib/jarvis-agent.js` | Jarvis turn loop, tool calls and approval events; each request carries `expiresAt` from `approvalTimeoutMs` |
| `JarvisService.deleteSession` | `lib/jarvis-agent.js` | stops a running turn and cancels waiting approvals before removing the conversation; the live object is marked deleted so `saveSession` cannot recreate it |
| `JarvisService.renameSession` | `lib/jarvis-agent.js` | patches the live cached session in place and saves, so a running turn keeps Stop control and the new title |
| `JarvisService.workspaceGate` / `_auditWorkspace` | `lib/jarvis-agent.js` | allow the default workspace and subfolders; require `allowWidening` outside it; audit a confirmed change |
| `JarvisService.tools` / `toolsWithCapabilities` | `lib/jarvis-agent.js` | category, risk and availability; prefers the executor's browser-only scan, falls back to the full one, and lists everything when detection throws |
| `transcriptInputJson` | `lib/jarvis-agent.js` | bounded redacted tool arguments saved on a `tool` transcript entry for reloaded cards |
| `createJarvisServer` / `streamChat` | `lib/jarvis-studio-server.js` | loopback HTTP/SSE API and static UI; widening check before SSE |
| `jarvisStore.saveSession` / `addFact` / `audit` | `lib/jarvis-store.js` | sessions, personal memory and approval audit |
| `jarvisStore.readAudit` | `lib/jarvis-store.js` | whole-log `total`, filtered `matched` before the limit, newest page with `offset`; `countOnly` returns the total and no rows from the size/mtime cache; `outcome=denied` leaves timeout/cancelled/cleared/changed out, `outcome=approved` leaves settings changes out, and `outcome=settings` selects cleared + changed; the legacy `approved=true|false` also leaves changed/cleared rows out |
| `jarvisStore.listSessions` / `sessionIndexFile` | `lib/jarvis-store.js` | index-backed session summaries; rebuilds when a stamp or id does not match |
| `SmartExecutor.execute` | `proxy/smart-executor.js` | dispatch one tool call |
| `detectCapabilities` / `detectBrowserCapabilities` / `_detectCapabilities` | `proxy/smart-executor.js` | full scan cached as `capabilities`; `detectBrowserCapabilities` passes `{ browserOnly: true }`, skips the Claude Code probe and caches separately in `_browserCapabilities`, so the full scan still decides routing |
| `_guardCandidates` | `proxy/smart-executor.js` | normalise a command before classification |
| `_info` / `_warn` / `_error` / `logEvents` | `proxy/smart-executor.js` | structured tool events. `logEvents: false` turns them off for a caller that triggers blocks on purpose (`lib/selftest.js`). A `securityBlock` is logged once as a warning and never as an error |
| `_requireApproval` | `proxy/smart-executor.js` | call the approval handler |
| `loadContext` / `maybeCompact` | `proxy/smart-executor.js` | proxy context window |
| `markUntrusted` | `proxy/smart-executor.js` | prefix web/file content with `[UNTRUSTED CONTENT]` (C056) |
| `_checkUrl` | `proxy/smart-executor.js` | scheme allow-list + the SSRF decision for a URL's text (C054). Node's URL parser normalises every numeric IPv4 form first, so `127.1` and `2130706433` arrive as a dotted quad |
| `_privateAddressBlock` | `proxy/smart-executor.js` | the one SSRF rule for one address, shared by the textual and resolved checks; returns the refusal message or `null` |
| `_checkUrlResolved` | `proxy/smart-executor.js` | **what every `page.goto` must use.** Resolves the hostname (`dnsLookup`, 2.5 s cap) and refuses a name that points at a private address. Skips the lookup for a literal address and for a self-started origin |
| `isLoopbackHostname` / `isLiteralAddress` / `isIpv6Private` | `proxy/smart-executor.js` | `localhost` and `*.localhost`; "already a numeric address"; bracketed and IPv4-mapped IPv6 |
| `allowLoopbackOrigin` / `clearLoopbackOrigins` | `proxy/smart-executor.js` | let browser QA open the one loopback origin Danavam started, and nothing else |
| `ApprovalEngine._decide` | `lib/approvals.js` | approval decision |
| `classifyToolCall` | `lib/approvals.js` | risk classification |
| `TaskRunner.run` | `lib/orchestrator.js` | task pipeline entry |
| `runAgent` | `lib/agent-loop.js` | one agent's loop |
| `fitContext` | `lib/agent-loop.js` | trim a task agent's messages |
| `ToolGateway.call` | `lib/tool-gateway.js` | per-agent permission + approval |
| `TaskStore` | `lib/task-store.js` | task persistence |
| `_appendAuditLog` | `lib/task-store.js` | append to `approvals-audit.jsonl` (C057) |
| `decideApproval` | `lib/task-store.js` | record decision with `decidedBy`, audit it |
| `Scheduler.fire` | `lib/scheduler.js` | start a scheduled task |
| `ChatService` | `lib/chat-service.js` | one live Claude Code turn per chat; send/stop/update/delete |
| `ChatService.send` | `lib/chat-service.js` | persist the user message, run the CLI, stream events |
| `runClaudeTurn` | `lib/claude-chat.js` | spawn the CLI, parse one turn, kill the process tree |
| `ChatService.writeBrowserMcpConfig` | `lib/chat-service.js` | per-chat `browser-mcp.json` (no secrets) and `--mcp-config` |
| `buildLauncherBlock` / `stripManagedProfileBlocks` | `lib/claude-launcher.js` | managed `claude danavam` wrapper (PowerShell): `--mcp-config`, browser prompt, permission env, normal-claude guard |
| `buildPosixLauncherBlock` / `posixProfileCandidates` / `insertManagedBlock` | `lib/claude-launcher.js` | the same wrapper as a zsh/bash function, which start-up files it goes in, and the one writer both platforms use. `exec` runs the program after `unset -f claude`, never the `command` builtin, and `command -v claude` is tested in a subshell because it would otherwise find the function |
| `claudeCodeInstalled` / `claudeCodeInstallHint` / `claudeLauncherState` | `bin/cli.js` | is Claude Code on PATH, how to install it on this OS, and whether `claude danavam` is really there (status, doctor, `danavam claude install`) |
| `danavamOwnedEnv` / `stripDanavamEnv` | `lib/claude-env.js` | classify and remove only Danavam-owned `ANTHROPIC_*` vars before a normal Claude child runs |
| `readPersistentDanavamEnv` / `clearPersistentDanavamEnv` | `lib/claude-env.js` | find and clear Windows User-scope redirects; report Machine scope |
| `ensureDanavamBrowserMcpConfig` | `bin/cli.js` | write `~/.danavam/browser-mcp.json` for terminal Claude |
| `parseArgs` | `lib/browser-mcp.js` | flags plus `DANAVAM_BROWSER_PERMISSION_MODE` / `DANAVAM_BROWSER_WORKING_DIR` fallbacks |
| `createMcpServer` | `lib/browser-mcp.js` | stdio JSON-RPC: initialize, tools/list, tools/call |
| `allowedToolNames` / `mcpAllowedTools` | `lib/browser-tools.js` | which browser tools Safe, Full and Plan may call |
| `CHAT_BROWSER_PROMPT` | `lib/browser-tools.js` | one-line instruction: use browser tools for live tests, no activation |
| `resolveBrowserExecutable` | `proxy/smart-executor.js` | installed Chrome/Edge/Brave for visible launches; headless keeps bundled Chromium |
| `parseClaudeEvent` | `lib/claude-chat.js` | stream-json object → `delta` / `tool_start` / `result` |
| `profileEnv` | `lib/claude-chat.js` | Danavam settings (proxy or saved Anthropic key) vs Claude login |
| `chatModel` / `isClaudeModel` | `lib/claude-chat.js` | the Claude login always asks for a Claude model (`sonnet` by default) |
| `danavamProfileStatus` | `lib/claude-chat.js` | is the Danavam profile a proxy, a direct key, a custom URL, or missing? |
| `resolveClaudeBin` | `lib/claude-chat.js` | find `claude.exe` / `claude` / `DANAVAM_CLAUDE_BIN` |
| `chatStore.readSession` / `saveSession` | `lib/chat-store.js` | chat settings and transcript on disk |
| `ModelRouter.chat` | `lib/llm.js` | provider request with retry/fallback |
| `recordUsage` / `takeWarnings` | `lib/free-models.js` | count a day's use, return newly crossed warnings |
| `usageReminders` / `waterfallFor` | `lib/free-models.js` | remaining quota line, next free models |
| `hintForInput` / `createHintBar` | `lib/hints.js` | pick a hint, fade it above the chat input |
| `resolveApiKey` / `waitForClipboardKey` | `bin/cli.js` | open the key page and capture the key |
| `providerCandidates` / `isFallbackError` | `proxy/server.js` | waterfall and when to switch model |
| `RunControl.checkpoint` | `lib/run-control.js` | hold a run at a safe point, then continue it |
| `/v1/danavam/control` | `proxy/server.js` | pause / resume / status for one chat session |
| `errorText` / `redactErrorData` | `proxy/server.js` | redact secrets from error logs (C055) |
| `/health` | `proxy/server.js` | liveness + config sanity endpoint (C021) |
| `/v1/danavam/control compact` | `proxy/server.js` | manual context compaction with strategy override |
| `compactNow` | `proxy/smart-executor.js` | public method for manual compaction with options |
| `_maskOldObservations` | `proxy/smart-executor.js` | observation masking strategy (replaces tool results with placeholders) |
| `_createLLMSummary` | `proxy/smart-executor.js` | LLM-based summarization (extensible for fast model integration) |
| `onCompaction` | `proxy/smart-executor.js` | event callback for compaction log entries |

---

## 7. Recipes

### Add a CLI option

1. Add `.option()` and read `opts.<name>` in `lib/task-cli.js` or `bin/cli.js`.
2. Validate it early with a clear error.
3. Save it in task `options` if the worker must see it.
4. Add a test in `test/cli.test.js`, `test/center.test.js` or
   `test/platform.test.js`.

### Change Jarvis Studio (voice assistant)

1. Brain and tool loop: `lib/jarvis-agent.js` (`chat`, `executor` getter,
   `_requestDeleteApproval`, `requestApproval`, `decideApproval`, `getSession`,
   `auditLog`, `_customTool`, `systemPrompt`, `renameSession`, `usage`,
   `bumpUsage`, `usageDayKey`, `workspaceGate`, `_auditWorkspace`,
   `MAX_MESSAGE_CHARS`, `MAX_ATTACHMENT_CHARS`). The lazy `executor` getter
   creates the real `SmartExecutor` and wires normal and delete approvals when
   none was supplied. The `chat` method rejects a message over
   `MAX_MESSAGE_CHARS` before it touches the session, and emits 'delta' events
   for streaming final answers (no tool calls). `status()` returns the limits
   the UI uses. The `_customTool` method handles `jarvis.memory` actions:
   `add`, `list`, `forget`, `edit`, `search`, `export`, `import`, `forgetAll`.
2. HTTP/SSE routes and static files: `lib/jarvis-studio-server.js`
   (`createJarvisServer`, `streamChat`, `/jarvis/audit`, `/jarvis/memory`,
   `/jarvis/session` PATCH, host check).
3. UI and voice: `lib/center-ui/jarvis-studio.html`, `.css`, `.js`
   (`sendMessage`, `handleEvent`, `addApprovalCard`, `setupRecognition`,
   `speak`, `loadAudit`, `renderAudit`, `updateAuditCounts`, `loadMemory`, `renderMemory`,
   `renderSessions`, `renameSession`, `cancelSpeech`, `startListening`,
   `showMicBlockedHint`, `applyLimits`, `attachmentName`, `toggleSidebar`,
   `announceToScreenReader`, `trapFocus`, `renderAttachChips`,
   `attachmentChars`, `setApprovalBadge`, `updateWideChip`,
   `updateContextMeter`, `compactContext`, `renderAllowedTools`,
   `resumeTurn`, `drainReplay`, `pollReplay`, `stopReplay`,
   `renderUsageTrend`, `shortDateLabel`, `updateApprovalCountdowns`).
   `toggleSidebar` must stay at module scope: `openSession` and the settings
   handlers call it, and a nested copy threw a `ReferenceError` on narrow
   screens.
   The `handleEvent` function appends 'delta' tokens to the last assistant
   message and replaces that bubble with the `final` text (never a duplicate
   bubble). Approval cards show a countdown from the server's `expiresAt`
   (`updateApprovalCountdowns`); it is removed when the decision arrives, and a
   timeout card says **Timed out** instead of reading as a denial. **Stop**
   aborts the chat stream, so `stopChat` closes the waiting cards itself as
   **Cancelled** and refreshes the audit count after `/jarvis/stop` records the
   same `cancelled` decision. If `/jarvis/stop` answers `{ stopped: false }`
   (the turn had already finished), `stopChat` adds no note, reloads the saved
   answer if needed, and reports **Already finished**. If the stop request
   never answers or fails, `stopChat` aborts it after `STOP_TIMEOUT_MS` (5 s)
   or on the error and reports **Stop not confirmed** with its own note and
   announcement, without claiming the turn stopped; `reconcileUnconfirmedStop`
   then checks the saved transcript now and again after 1.5, 4.5 and 10.5 s
   and changes the note/status to **Stopped** if the server actually stopped
   the turn. An unresolved note stays in `pendingStopReconcile` and is checked
   once more when the tab becomes visible, before the next message is sent,
   and after a new turn ends; the turn-relative transcript lookup confirms an
   old note behind the new turn and announces **Earlier stop confirmed** on the
   polite region. A `stopped` event that arrives first rewrites the same
   temporary note instead of adding another.
   Voice controls: stop-speaking button,
   push-to-talk indicator, capped backoff for recognition errors, mic blocked hint.
   Mobile: sidebar drawer with backdrop (`#sidebarBackdrop`), touch targets ≥44px,
   breakpoints 920px/560px/390px, auto-close on session/quick/suggestion/modal.
   Accessibility: focus trapping in modals (`trapFocus`), `role="alert"` on approval cards,
   `aria-live="assertive"` on status announcer and approval cards,
   `aria-live="polite"` on the background announcer (export progress, fallback/compaction, manual compact, toast notices and earlier stop confirmations, queued one message at a time with a word-count dwell, 1.4 s floor / 8 s ceiling),
   `prefers-reduced-motion` support, `sr-only` announcer elements.
4. Persistence: `lib/jarvis-store.js` (`saveSession`, `listSessions` (usage
   summaries and the per-day map included, read from `sessions/index.json`
   unless a file stamp or id no longer matches), `addFact`, `audit`, `readAudit`,
   `rotateAudit`, `forgetFact`, `writeMemory`, `updateSession`). Keep runtime
   fields out of the saved JSON. The 300-fact cap is enforced in `writeMemory`
   and the audit cap in `rotateAudit`.
5. CLI options: `bin/cli.js` (`jarvis studio` command) supports `--workdir`
   (falling back to `JARVIS_WORKDIR`, then `process.cwd()`), `--turns` (1-25),
   `--approval-timeout` (ms, >=1000), `--port` (validated 1-65535), `--host`,
   `--no-open`, `--foreground`. These are passed to `startJarvisServer` and
   `JarvisService`. `startJarvisServer` clamps any non-loopback `host` back to
   `127.0.0.1`, so `--host` can only choose between loopback names. The
   `require.main` block honours `JARVIS_PORT`, `JARVIS_OPEN` and
   `JARVIS_WORKDIR`.
6. Keep the loopback `Host` check, the JSON requirement on `POST` and
   `PATCH`, the SSE approval flow and the `decidedBy: "auto-approve"` audit.
   `decideApproval(..., { always: true })` and `{ alwaysTool: true }` may touch
   the session only when the session id matches, and never for
   `kind: "delete"`: deletes stay human. Anything reached over HTTP that
   returns a promise must be awaited in `lib/jarvis-studio-server.js` — an
   unawaited rejection answers `{}` and takes the process down. Run `node
   --test test/jarvis.test.js` and, when touching the page or SSE path, `node
   --test test/jarvis-browser.test.js`.
7. Pick the next improvement from `docs/JARVIS-IMPROVEMENTS.md`; the
   autonomous loop follows the rules at the top of that file.
8. Finish by updating `README.md`, `CHANGELOG.md`, `MEMORY.md` and this file,
   then run `npm run check:docs`. A new route or file that is not documented
   fails that check — see "Keep the documentation honest" below.

### Open a URL from a tool, or change the SSRF guard

1. Never call `_checkUrl` before a navigation. Use `await this._checkUrlResolved(url)`
   in `proxy/smart-executor.js`: `_checkUrl` only reads the text of the URL, so a
   public name that resolves to a private address (`localtest.me`,
   `127.0.0.1.nip.io`, a cloud metadata alias) walks straight through it. A test in
   `test/security.test.js` fails if any `page.goto` uses the textual check alone.
2. One rule, one place: `_privateAddressBlock(hostname, origin)` decides for a single
   address and both checks call it. Add a range to `PRIVATE_IP_RANGES`, a name form to
   `isLoopbackHostname`, or an IPv6 form to `isIpv6Private` - not a new branch in a
   caller.
3. A server Danavam started itself is not an SSRF target. Register its exact origin
   with `allowLoopbackOrigin(url)` and clear it in a `finally` (see `lib/browser-qa.js`).
   Do not reach for `DANAVAM_ALLOW_LOCALHOST`, which opens the whole machine.
4. Tests pass a `dnsLookup` function into the `SmartExecutor` config, so they need no
   network. Pin both halves: the bypass is refused *and* a public name still opens.

### Keep the documentation honest

`npm run check:docs` (`scripts/check-docs.js`) enforces the AGENTS.md rule
mechanically. It fails when:

- `README.md`, `CHANGELOG.md`, `MEMORY.md`, `AGENTS.md` or this file is missing
  or empty;
- a route literal in `lib/jarvis-studio-server.js`, `lib/command-center.js` or
  `lib/jarvis-server.js` is not named in both `README.md` and this file;
- a file in `lib/`, `lib/center-ui/`, `proxy/` or `test/` is not in the file map
  in section 3;
- `MEMORY.md` has no dated line, or its newest date is older than the newest
  changed file in `lib/`, `proxy/` or `bin/`.

`test/docs.test.js` covers the gate itself: it asserts the check passes on this
repository, and that it really fails for an undocumented route, a new source or
test file missing from the file map, a `MEMORY.md` older than the code, and a
missing or empty documentation file — each against a throwaway copy of the
docs, never the real ones. It also keeps `BASELINE` small and each entry
explained. The gate runs as part of `npm test` and `npm run prepublishOnly`. `BASELINE` inside
the script lists the few files that were already undocumented when the check
was added, each with a reason; **do not add to it** — document the file
instead. CLI commands are deliberately not checked here (`bin/cli.js` uses the
same `switch` shape for commands, sub-commands and sort keys, so no reliable
rule separates them); `test/cli.test.js` covers that contract.

### Change team debates

1. `lib/teams.js` owns the round loop prompt, the role text and the provider
   call (`buildAgentPrompt`, `clipTeamOutput`, `teamRoundCount`,
   `callAgentAPI`). `bin/cli.js` `runTeamSession` owns the CLI transcript and
   the detached-run integration.
2. Older answers are clipped (`TEAM_OLD_ROUND_CHARS`, `TEAM_CURRENT_ROUND_CHARS`).
   Keep the flat `results[]` and the `rounds[]` transcript for old readers.
3. `callAgentAPI` gets its URL from `lib/llm.js` `providerUrl`, so `*_API_URL`
   overrides keep working.
4. Run `node --test test/team.test.js` (mock provider; no key or network).

### Change automatic team detection

1. `lib/auto-team.js` `TRIGGERS`, `NEGATIVE`, `DIRECTIVE`, `parseRounds`,
   `parseAgents` and `pickTeam` decide what starts a debate. Keep new patterns
   specific: ordinary prompts must not trigger a paid call.
2. `plan()` assigns the provider/model pairs; `maxAgents`/`maxRounds` read the
   env and executor config. Keep the fallback pair when one provider fails.
3. `run()` must stay parallel per round, and `buildBlock()` must strip the
   agents' tool instruction before the block reaches the main assistant.
4. `proxy/server.js` `autoTeamForRequest` triggers only on a fresh user prompt,
   reuses the cache on tool turns, and skips small internal requests.
5. Run `node --test test/auto-team.test.js` (detection, real debate against a
   mock provider, proxy injection, streaming notice, opt-out).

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

### Add a compaction strategy

1. Add the strategy name to `compactStrategy` validation in `proxy/smart-executor.js` (`_validateContextWindowPatch`).
2. Add a handler in `_compactContext` (see `mask` strategy for observation masking pattern).
3. Update `compactNow` to accept the new strategy.
4. Add CLI command support in `bin/cli.js` (`/compact` and `danavam compact`).
5. Add API support in `proxy/server.js` (`POST /v1/danavam/control` compact action).
6. Update `controlStatus` to return the current strategy in context info.
7. Run `node --test test/context.test.js test/proxy.test.js test/cli.test.js`.
8. Keep tool calls and tool results together. Never drop the system prompt.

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

### Change the Chat tab or its engine

1. Session fields and transcript: `lib/chat-store.js` (`createSession`,
   `saveSession`, `readSession`, caps, id validation).
2. CLI arguments, env and parsing: `lib/claude-chat.js` (`buildArgs`,
   `profileEnv`, `parseClaudeEvent`). Keep the prompt on stdin; never put a long
   prompt on the command line.
3. Turn lifecycle and what the browser receives: `lib/chat-service.js`
   (`ChatService.send`, events `init` / `delta` / `assistant` / `tool_start` /
   `tool_end` / `result`).
4. Browser bridge: `lib/browser-tools.js` owns the Safe/Full tool split,
   `CHAT_BROWSER_PROMPT` and `lib/browser-mcp.js` is the stdio MCP server.
   `ChatService.writeBrowserMcpConfig` writes the per-chat JSON. Expose only
   `browser.*` tools; never put a key or token in that file. Visible launches
   prefer the installed Chrome/Edge/Brave through
   `SmartExecutor.resolveBrowserExecutable`; keep the fallback to Playwright's
   Chromium for machines without one.
5. HTTP/SSE and token auth: `lib/command-center.js` (`/api/chat/*`).
6. UI: `lib/center-ui/{index.html,app.js,app.css}` (`loadChat`, `selectChat`,
   `sendChat`, `handleChatEvent`). Text must use `el()`/`textContent`; the CSP
   forbids inline scripts, inline styles and `innerHTML`.
7. Permission modes are Claude Code's own; never bypass them in Danavam. Full
   access stays a user toggle with a confirmation and `bypassPermissions`.
8. Run `node --test test/center-chat.test.js test/browser-mcp.test.js`, then the
   Command Center tests, then one real turn with the installed CLI.

### Change terminal `claude danavam` or its browser tools

1. The managed wrapper is built by `lib/claude-launcher.js`
   (`buildLauncherBlock`, `stripManagedProfileBlocks`). Do not edit the user's
   PowerShell profile by hand; `bin/cli.js` `ensureClaudeDanavamLauncher`
   replaces the managed block and the `.cmd` shim.
2. `ensureDanavamBrowserMcpConfig()` writes `~/.danavam/browser-mcp.json`.
   It must stay secret-free (local server path, `DANAVAM_HOME`, optional
   config/SSRF paths only).
3. The wrapper passes `--mcp-config` and `--append-system-prompt`, and sets
   `DANAVAM_BROWSER_PERMISSION_MODE` / `DANAVAM_BROWSER_WORKING_DIR`; the MCP
   server reads them in `parseArgs`. An explicit `--permission-mode` wins.
4. `danavam launch claude` (`launchTool`) must add the same flags and env.
5. Test with `test/claude-launcher.test.js` (PowerShell parse, bash parse, and
   the shell block run for real against a fake `claude` on PATH),
   `test/browser-mcp.test.js` (`parseArgs`) and `test/cli.test.js`
   (`browser-mcp.json` is written). Then run one live `claude -p` turn with the
   generated config and confirm a visible browser and no orphan MCP process.
6. Normal-mode cleanup lives in `lib/claude-env.js`, not in the wrapper: the
   wrapper only protects one invocation. Add or change a Danavam-owned variable
   in `CLAUDE_ENV_KEYS` / `danavamOwnedEnv`, then run `test/claude-env.test.js`,
   `test/claude-launcher.test.js` and `test/cli.test.js`. Verify
   `danavam claude status` says `ACTIVE` on a clean home and `OVERRIDDEN` when
   `~/.claude/settings.json` contains the proxy URL.

### Autopilot (fully autonomous loop)

1. **Entry point:** `lib/task-cli.js` → `program.command('autopilot')` action.
2. **Research:** `lib/research-agent.js` → `researchAndWriteSpec()` uses Brave Search API (needs `DANAVAM_SEARCH_API_KEY` or `SERPAPI_KEY` or `BRAVE_API_KEY`) to search, fetches pages, calls the analyst agent to write `REQUIREMENTS.md`.
3. **Build:** Creates a normal task with `TaskStore`, runs `TaskRunner` (same pipeline as `task run`).
4. **Evaluate:** `lib/evaluator.js` → `evaluateCompletion()` scores 0-100%: requirements coverage (LLM verification), validation pass rate, browser QA, review findings, acceptance criteria.
5. **Loop:** If score < 100%, gaps become next cycle's objective; repeats up to `--max-cycles` (default 10).
6. **Options:** `--auto-approve` (policy=auto), `--effort high` default, `--max-minutes` per cycle.
7. **Test:** Run the new command manually; add a test in `test/cli.test.js` for the autopilot command parsing.

### OpenJarvis Integration (Local-First Personal AI)

1. **Bridge module:** `lib/openjarvis.js` wraps the OpenJarvis Python CLI (`jarvis` command) with Node.js `child_process` calls. It handles installation detection, command routing, and agent name mapping between Danavam and OpenJarvis.
2. **CLI commands:** Add commands in `bin/cli.js`: `jarvis` (main entry), `research` (deep research), `code-assistant` (coding), `morning-digest` (daily briefing). Each calls `ensureOpenJarvis()` first to verify installation.
3. **Agent mapping:** Danavam agent types map to OpenJarvis agents: `orchestrator`→`orchestrator`, `operative`→`operative`, `react`→`native_react`, `research`→`deep_research`, `coding`→`code_assistant`, `simple`→`simple`, `monitor`→`monitor_operative`, `openhands`→`native_openhands`.
4. **OpenJarvis features exposed:**
   - 8 built-in agents for different tasks
   - Skills system (150+ Hermes, 13,700+ OpenClaw) via `jarvis skill` commands
   - Persistent memory via `jarvis memory` commands
   - Local model support (Ollama, vLLM, MLX, Apple FM)
   - Morning digest with TTS from email/calendar/health/news
   - Deep research with multi-hop reasoning and citations
   - Code assistant with execution, file I/O, shell
   - Scheduled/monitoring agents with state persistence
5. **Installation:** Users install OpenJarvis separately (`curl -fsSL https://open-jarvis.github.io/OpenJarvis/install.sh | bash` on macOS/Linux/WSL2, `irm https://open-jarvis.github.io/OpenJarvis/install.ps1 | iex` on Windows). Danavam detects it automatically.
6. **Testing:** Add test in `test/cli.test.js` for the `jarvis` command parsing and agent mapping. Test with a mock `jarvis` command that returns known output.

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
| Chat tab / Claude CLI parser / chat API | `test/center-chat.test.js` |
| Jarvis Studio store / agent loop / approvals / SSE / host guard | `test/jarvis.test.js` |
| Browser MCP bridge (Chat tab and `claude danavam`) | `test/browser-mcp.test.js` |
| `claude danavam` wrapper / browser flags | `test/claude-launcher.test.js` |
| Normal Claude env classification / cleanup | `test/claude-env.test.js` |
| CLI / Claude mode / auto-approve | `test/cli.test.js` |
| Proxy conversion / streaming | `test/proxy.test.js`, `test/conversion.test.js`, `test/sse-format.test.js` |
| Tool execution / guards | `test/executor.test.js`, `test/security.test.js` |
| SSRF guard (text, numeric forms, resolved names), bind address, header safety, no-secret-in-package | `test/security.test.js` |
| Browser QA | `test/browser-qa.test.js` |
| Existing-browser attach / visible Chrome choice | `test/attach.test.js` |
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
