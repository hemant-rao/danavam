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
| Fix schedules | `lib/scheduler.js`, `test/platform.test.js` (scheduler describe) |
| Improve context handling | `lib/agent-loop.js` (`fitContext`), `proxy/smart-executor.js` (`_compactContext`) |
| Claude Code setup or permissions | `bin/cli.js` (`setupToolProvider`, `applyClaudeApprovalSettings`, `setClaudeAutoApprove`, `launchTool`) |
| **Autopilot loop (research→build→eval)** | `lib/research-agent.js`, `lib/evaluator.js`, `lib/task-cli.js` (`autopilot` command), `lib/orchestrator.js` |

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
  claude-launcher.js         120  managed `claude danavam` PowerShell/cmd wrapper (browser MCP + permission mode)
  chat-service.js            397  one live Claude turn per chat, persistence, browser events, per-chat MCP config
  browser-tools.js            76  browser tool names, the Safe/Full split and the shared browser prompt
  browser-mcp.js             351  stdio MCP server exposing only Danavam browser tools to Claude Code
  scheduler.js                485  cron/interval/watch/git/webhook schedules + self-improvement
  selftest.js                 685  `danavam selftest`
  paths.js                     25  ~/.danavam paths (respects DANAVAM_HOME)
  atomic-store.js             210  crash-safe JSON/JSONL read/write + locks
  process-utils.js             90  stop processes a task started
  progress.js                 140  live progress formatting
  keys.js                      75  saved provider keys
  autostart.js                195  opt-in login autostart

  center-ui/
    index.html                 155  dashboard markup
    app.js                    1.1k  dashboard logic (vanilla JS, no build step)
    app.css                    180  dashboard styles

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
  browser-mcp.test.js         348  browser MCP protocol, Safe/Full tool split, config, env and content blocks
  claude-launcher.test.js      72  `claude danavam` wrapper: browser MCP args, permission env, PowerShell syntax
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

docs/
  ARCHITECTURE.md              190  diagrams and design decisions
  AI-READING-MAP.md              —  this file
  TROUBLESHOOTING.md            110  10 most common errors and fixes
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
   PowerShell function / `.cmd` shim from `lib/claude-launcher.js`
   (`buildLauncherBlock`).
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
| `runToolLoop` | `proxy/server.js` | call model → run tools → repeat |
| `SmartExecutor.execute` | `proxy/smart-executor.js` | dispatch one tool call |
| `_guardCandidates` | `proxy/smart-executor.js` | normalise a command before classification |
| `_requireApproval` | `proxy/smart-executor.js` | call the approval handler |
| `loadContext` / `maybeCompact` | `proxy/smart-executor.js` | proxy context window |
| `markUntrusted` | `proxy/smart-executor.js` | prefix web/file content with `[UNTRUSTED CONTENT]` (C056) |
| `_checkSSRF` | `proxy/smart-executor.js` | block private IP ranges in URLs (C054) |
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
| `buildLauncherBlock` / `stripManagedProfileBlocks` | `lib/claude-launcher.js` | managed `claude danavam` wrapper: `--mcp-config`, browser prompt, permission env |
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
5. Test with `test/claude-launcher.test.js` (PowerShell parse + block content),
   `test/browser-mcp.test.js` (`parseArgs`) and `test/cli.test.js`
   (`browser-mcp.json` is written). Then run one live `claude -p` turn with the
   generated config and confirm a visible browser and no orphan MCP process.

### Autopilot (fully autonomous loop)

1. **Entry point:** `lib/task-cli.js` → `program.command('autopilot')` action.
2. **Research:** `lib/research-agent.js` → `researchAndWriteSpec()` uses Brave Search API (needs `DANAVAM_SEARCH_API_KEY` or `SERPAPI_KEY` or `BRAVE_API_KEY`) to search, fetches pages, calls the analyst agent to write `REQUIREMENTS.md`.
3. **Build:** Creates a normal task with `TaskStore`, runs `TaskRunner` (same pipeline as `task run`).
4. **Evaluate:** `lib/evaluator.js` → `evaluateCompletion()` scores 0-100%: requirements coverage (LLM verification), validation pass rate, browser QA, review findings, acceptance criteria.
5. **Loop:** If score < 100%, gaps become next cycle's objective; repeats up to `--max-cycles` (default 10).
6. **Options:** `--auto-approve` (policy=auto), `--effort high` default, `--max-minutes` per cycle.
7. **Test:** Run the new command manually; add a test in `test/cli.test.js` for the autopilot command parsing.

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
| Browser MCP bridge (Chat tab and `claude danavam`) | `test/browser-mcp.test.js` |
| `claude danavam` wrapper / browser flags | `test/claude-launcher.test.js` |
| CLI / Claude mode / auto-approve | `test/cli.test.js` |
| Proxy conversion / streaming | `test/proxy.test.js`, `test/conversion.test.js`, `test/sse-format.test.js` |
| Tool execution / guards | `test/executor.test.js`, `test/security.test.js` |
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
