# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added
- **Fully autonomous autopilot (`danavam autopilot`):** a single command that runs until requirements are 100% satisfied. Each cycle: RESEARCH (web search → writes `REQUIREMENTS.md`), PLAN, BUILD (implement, test, browser QA, review), EVALUATE (scores 0-100% on requirements coverage, test pass rate, browser QA, reviews, acceptance criteria). If score < 100%, gaps become the next cycle's objective. New files: `lib/research-agent.js` (web search + fetch, spec synthesis), `lib/evaluator.js` (completion scoring), CLI command in `lib/task-cli.js`. Options: `--max-cycles` (default 10), `--max-minutes` per cycle, `--auto-approve`, `--effort high` default. Files: `lib/research-agent.js`, `lib/evaluator.js`, `lib/task-cli.js`, `README.md`, `CHANGELOG.md`, `docs/AI-READING-MAP.md`.
- **Comprehensive structured logging system (`lib/logger.js`):** JSON logs to `~/.danavam/logs/danavam.log` with rotation (8 MB default, 5 files). Console output is colored and human-readable; file output is always full JSON. Levels: `debug`, `info`, `warn`, `error`, `silent`. Child loggers with bindings for modules. Environment variables: `DANAVAM_LOG_LEVEL`, `DANAVAM_LOG_CONSOLE`, `DANAVAM_LOG_FILE`, `DANAVAM_LOG_JSON_CONSOLE`, `DANAVAM_LOG_DIR`, `DANAVAM_LOG_MAX_SIZE`, `DANAVAM_LOG_MAX_FILES`. Integrated into CLI (`bin/cli.js`), proxy server (`proxy/server.js`), smart executor (`proxy/smart-executor.js`). All key events logged: startup, capabilities detection, tool execution with strategy and fallback chain, errors with context, graceful shutdown. Tests: `test/logger.test.js` (12 tests). Files: `lib/logger.js`, `test/logger.test.js`, `bin/cli.js`, `proxy/server.js`, `proxy/smart-executor.js`, `README.md`, `CHANGELOG.md`, `docs/AI-READING-MAP.md`.
- **Automatic prompt-driven team debates:** a prompt that clearly asks for several independent opinions (`check this 3 times`, `do a multi-agent debate`, `ask 3 different AI models`, `use the review team`, `second opinion`) now starts a real debate in the proxy before the main answer. The main assistant receives the final positions as expert input and still does the work with its own tools; text-only agents have no tools or approval rights. Defaults: 2 rounds, up to 3 agents; explicit counts are clamped (agents 2-5, rounds 1-5). Works with Claude Code, `danavam ask`/`chat`, Command Center Chat, opencode and any Anthropic SDK client pointed at the proxy. Disable with `DANAVAM_AUTO_TEAM=0`, `"autoTeam": false`, or per request with `x-danavam-auto-team: off` / `"danavam_auto_team": false`. The debate is cached for 30 minutes per session and whole user turn (text plus recent context), and identical requests that arrive together share one run; one client disconnecting does not cancel another client's debate. Team provider calls appear in `danavam usage`. New files: `lib/teams.js` (shared roles, presets, prompt and provider call), `lib/auto-team.js` (detection, planning, parallel rounds, context block, cache), `test/auto-team.test.js`; integration in `proxy/server.js`. `bin/cli.js` now reuses `lib/teams.js`. Docs include current opencode (V2: `providers`/`package`/`settings`) and older (V1: `provider`/`npm`/`options`) config examples.
- **Background team debates:** `danavam team run <name> --task "..." --detach` starts a detached worker and returns at once. Manage it with `danavam team status <id>`, `logs <id> [-f]`, `stop <id>` and `runs`, with `--json` support. State lives in `~/.danavam/team-runs/<id>/` (`run.json`, `events.jsonl`, `worker.log`); the full transcript is written when the run finishes. New file: `lib/team-runs.js`; CLI changes in `bin/cli.js`.
- **Multi-round team debates:** `danavam team run <name> --task "..." --rounds N` (1-5) makes every agent speak in every round. Each answer sees all earlier rounds, must agree or disagree explicitly, and refines its position; the last round ends with a final recommendation. Older answers are clipped (`TEAM_OLD_ROUND_CHARS`) so the prompt still fits the model window, while the transcript keeps every round (`roundCount`, `rounds[]`, flat `results[]`). `danavam team build` can save a default number of rounds for a team, and `--rounds` overrides it. Team providers now honour the usual `GROQ_API_URL` / `OPENAI_API_URL` / `NVIDIA_API_URL` / `OPENROUTER_API_URL` / `ANTHROPIC_API_URL` overrides, so an OpenAI-compatible gateway can join a team. Files: `bin/cli.js` (`runTeamSession`, `buildAgentPrompt`, `teamRoundCount`, `callAgentAPI`), `test/team.test.js`, `README.md`.
- **Expanded free provider documentation:** Added Google AI Studio (1,500+ req/day for Gemma, 200–500+ for Gemini Flash), Cloudflare Workers AI (10,000 Neurons/day ≈ 500–1,000+ req/day), and detailed Groq limits (1,000 req/day, 30 RPM, 200K tokens/day) to README.
- **Pro tips for near-unlimited free usage:** Documented OpenRouter $10 top-up trick (50 → 1,000 req/day for `:free` models) and LiteLLM/OpenRouter Auto-Router fallback chaining (2,500–3,000+ req/day combined).
- **Updated provider tables:** Added Google AI Studio and Cloudflare Workers AI to provider selection, free models table, waterfall order, limits.json example, and tool integration tables.
- **Quota transparency:** daily limits now show their source (`danavam-default` or `limits.json`) and an `estimated: true` flag. The in-answer warning says "Danavam's local daily estimate" instead of "free limit".
- **Silent limits:** add `"warn": false` to `~/.danavam/limits.json` per provider to turn off in-answer warnings without changing the limit.
- **Smarter waterfall:** providers whose local estimate is at 100% move to the end of the fallback list; the currently chosen model is always tried first.
- **Provider circuit breaker:** models that repeatedly fail (404, 429, 500, "model not usable") are put on a short cooldown so subsequent requests skip them. Controlled by `DANAVAM_HEALTH=on|off`.
- **Retry-After honouring:** short 429s (≤5 s) are waited once with jitter before falling back.
- **Vision / image reading:** `browser.screenshot` accepts `base64: true` and returns the image as a data URI. Vision-capable models (GPT-4o, Gemini, etc.) receive the screenshot as an image block in the tool result.
- **Better token accounting (C006-C007):** local ledger now includes system prompt + tool schemas; per-request budget guard warns before a single call eats the rest of the day.
- **Smarter context management (C008-C012):** old tool results pruned only after 70% warning; single compaction message with before/after tokens; token estimates cached; system prompt + newest user turn always preserved.
- **Smarter tool results (C013-C019):** results capped at 30K chars with truncation marker + offset/limit hints; duplicate calls are flagged but always run again; per-tool timeout (60s default) with clear error; `system.read` returns line-numbered preview with offset/limit hints; `system.exec` keeps tail (errors); browser tab reuse.
- **Reliability improvements (C022-C027):** provider error messages include provider's own text; upstream request aborted on client disconnect; SSE heartbeat (15s) keeps long streams alive; health endpoint shows provider reachability without leaking keys.
- **Idempotent retry (C023):** only network errors, 429 with Retry-After, and 5xx server errors are retried; 400/401/403/404/402 are never retried.
- **Graceful shutdown (C024):** stops accepting new requests, waits for in-flight requests (30s default), closes browser sessions, releases locks.
- **CLI improvements (C028-C035):** `danavam doctor --json` with exit codes (0=ok, 1=issues); doctor checks for disk space, clock skew, stale lock; actionable fixes for every error; `danavam ask --json` includes usage, model, provider, fallbacks, compaction, and tool calls; `--dry-run` for setup and schedule commands; Windows quoting for commands with spaces; setup is idempotent.
- **Command Center Chat tab:** a new **Chat** tab drives the installed Claude Code CLI from the browser, with Claude Code's own tools (Bash, PowerShell, Read, Write, Edit, Glob, Grep, WebFetch, WebSearch, subagents). Choose a project folder and engine auth (**Danavam settings** — local proxy or a saved Anthropic API key — or **Claude login**), then chat. Streaming answers and tool cards, Stop, Delete, `--resume` between messages, transcript saved under `~/.danavam/chats`, and a confirmed **Full access** toggle for `bypassPermissions`. Set `DANAVAM_CLAUDE_BIN` to use another Claude Code executable. New API: `/api/chat/*`.
- **Browser control in the Chat tab (C062):** Claude Code gets Danavam's browser tools through a local stdio MCP server (`lib/browser-mcp.js`), so it can open pages, read, click, type, select, hover, screenshot, wait, switch tabs, read console/network, change the viewport and run page JavaScript in a **visible** browser the user can watch. It opens a Danavam tab in the user's own Chrome/Edge/Brave when `danavam browser connect` has enabled remote debugging; otherwise it launches a separate visible Chrome/Edge window. Only `browser.*` tools are exposed; shell and file tools stay Claude Code's. Safe and Auto-accept edits can browse and read; click, type, select and page `eval` need Full access. Financial click actions are always refused. Each chat gets `~/.danavam/chats/<id>/browser-mcp.json` (no keys or tokens) and `--allowedTools mcp__danavam-browser__*`. Files: `lib/browser-mcp.js`, `lib/browser-tools.js`, `lib/chat-service.js`, `lib/claude-chat.js` (`buildArgs`), `lib/center-ui/*`, `test/browser-mcp.test.js`, `test/center-chat.test.js`.
- **Automatic live-browser tests (C063):** the Chat tab no longer needs a separate browser activation step. When the user asks for a live browser test, Claude Code is told to call the browser tools directly and a visible Chrome/Edge window opens automatically. Visible Chromium launches use the Chrome/Edge/Brave installed on the machine (`browserExecutable`, auto-detected; only known browser executable names are accepted) and fall back to Playwright's Chromium; headless runs keep the bundled browser. `danavam browser connect` is now optional and only for using your everyday browser profile. The same browser bridge works with the **Claude login** profile; it does not depend on the model provider. The Claude login also forces a Claude model (`sonnet` by default), so an NVIDIA/OpenAI model saved in the normal Claude Code settings cannot break it; a Claude plan-limit error now says it is Claude's limit, not Danavam. Files: `proxy/smart-executor.js` (`resolveBrowserExecutable`, `_getBrowserSession`), `lib/browser-tools.js` (`CHAT_BROWSER_PROMPT`), `lib/chat-service.js` (`browserInfo`, system prompt), `lib/claude-chat.js` (`buildArgs`, `appendSystemPrompt`, `chatModel`), `lib/center-ui/app.js`, `test/attach.test.js`, `test/center-chat.test.js`, `test/browser-mcp.test.js`.
- **Browser tools in terminal Claude (C065):** `claude danavam` now gets the same local browser MCP server as the Chat tab. Setup writes `~/.danavam/browser-mcp.json` and the managed wrapper passes `--mcp-config` plus the one-line browser prompt; `DANAVAM_BROWSER_PERMISSION_MODE` and `DANAVAM_BROWSER_WORKING_DIR` carry the chosen permission mode and project folder to the MCP server. `danavam claude auto on|off` and `danavam launch claude` refresh the config, and `danavam browser status` shows where it works. Existing setups: run `danavam claude auto on` once, then open a new terminal. Files: `lib/claude-launcher.js` (new), `lib/browser-mcp.js` (`parseArgs`), `bin/cli.js` (`ensureDanavamBrowserMcpConfig`, `ensureClaudeDanavamLauncher`, `launchTool`, `DANAVAM_MODE_ALLOW`), `test/claude-launcher.test.js` (new), `test/browser-mcp.test.js`, `test/cli.test.js`, `README.md`.
- **Composite fallback (C020):** when a multi-step browser tool (`composite.search_and_click`, `composite.fill_form`, `composite.scrape`, `composite.login`) fails partway, it returns the current page state and suggests individual browser tools to complete the task step by step.
- **Task improvements (C036-C043):**
  - Per-task token/call/time budgets enforced with clean stop and report line (C036)
  - Resume never replays non-idempotent tool calls; read-only calls are re-run automatically (C037)
  - Validation timeout returns "could not verify" instead of treating as failure (C039)
  - Task report includes model fallback count, context compaction count, and details (C041)
  - `danavam task clean` command with retention policies (`--older-than`, `--status`, `--dry-run`) (C042)
  - Review loop stops after the same finding appears twice (C040)
  - Corrupt task journal recovery from backup with warning event (C043)
- **Claude Code mode switching (C044):**
  - `danavam claude status` shows current mode (normal vs Danavam)
  - `danavam claude off` restores normal Claude Code (Anthropic subscription)
  - `danavam claude nvidia|groq|openai|...` configures Danavam mode
  - `claude-danavam` wrapper runs Danavam mode without changing default
  - Set `ANTHROPIC_MODEL=claude-opus-5` (permanent via PowerShell `$PROFILE`) for normal mode
  - Updated FAQ with complete switching instructions
- **Parallel discovery (C038):** `discoverProject` now runs Node/Python/PHP detection, route finding, and git info in parallel via `Promise.all`, reducing discovery time on large projects.
- **Usage dashboard (C045):** Command Center now shows today's tokens per provider with percentage bars, remaining requests/tokens, and the waterfall order after a limit.
- **Approval inbox (C046):** Keyboard shortcuts for approvals (Y=approve, N=reject, Arrow keys=navigate, Escape=unfocus) with visible focus ring.
- **SSE reconnection (C047):** Dashboard now uses EventSource with `Last-Event-ID` for automatic reconnection, 15s heartbeat, and token auth via query param. Polling reduced from 2s to 5s since EventSource handles real-time updates.
- **XSS hardening (C048):** Added `escapeHtml` utility and used it for all attribute values (title, alt) in the Command Center. All text continues to use `createTextNode` (safe by default); the escape function provides defense-in-depth if innerHTML is ever used.
- **Accessibility (C049):** Added skip link, ARIA labels/roles for tabs (tablist/tab/tabpanel), task list (listbox/option), live regions for dynamic content, keyboard navigation (Arrow keys, Home/End, Enter) for task list, improved contrast for muted text, and visually-hidden labels for form inputs.
- **Chat compaction improvements (C067):** Comprehensive context compaction features for long-running AI coding sessions based on industry best practices (JetBrains 2025, Cursor, Aider, OpenHands):
  - New `mask` strategy (observation masking): replaces old tool results with concise placeholders like `[MASKED BROWSER RESULT] 5,240 chars omitted`. Cheaper and faster than LLM summarization; preserves tool names and metadata. JetBrains research: 52% cost reduction, 2.6% solve rate improvement.
  - Manual compaction in chat: `/compact [smart|summarize|mask|trim|keep]` and `/context` commands
  - CLI command: `danavam compact [sessionId] --strategy <type> --target <ratio>`
  - API: `POST /v1/danavam/control` with `{"action": "compact", "strategy": "mask"}`
  - Enhanced structured logging with compactionId, strategy, trigger (auto/manual/force), before/after tokens/messages, reduction %, duration, model/provider info
  - Event callback `onCompaction` for external listeners
  - Files: `proxy/smart-executor.js` (`_compactContext`, `_maskOldObservations`, `_createLLMSummary`, `compactNow`, `forceCompact`, `loadContext`, `maybeCompact`, `_checkAndCompact`), `bin/cli.js` (`/compact`, `/context`, `danavam compact` command), `proxy/server.js` (`POST /v1/danavam/control` compact action, `controlStatus` includes context), `README.md`, `CHANGELOG.md`, `docs/AI-READING-MAP.md`.

- **Scheduler improvements (C050-C053):**
  - Missed-run catch-up: cron schedules that were down now run once per tick (C050)
  - Overlap prevention: existing check `_isRunning()` prevents concurrent runs per schedule (C051)
  - Failure backoff: exponential backoff (1m→2m→4m... max 1h) after failures; auto-disables after 10 consecutive failures (C052)
  - Webhook replay protection: timestamp validation within 5-minute window; deduplicates rapid retries (C053)
- **SSRF guard (C054):** Browser navigation now blocks private IP ranges (10.x, 172.16-31.x, 192.168.x, 127.x, 169.254.x, 100.64-127.x, link-local IPv6). Configurable via `DANAVAM_SSRF_GUARD=off` to disable or `DANAVAM_ALLOW_LOCALHOST=true` for localhost dev. Files: `proxy/smart-executor.js`, `test/cli.test.js`.
- **Redaction hardening (C055):** Provider error bodies and tool outputs are now redacted before logging. Added `errorText()` with redaction for log messages and `redactErrorData()` for full error objects. Files: `proxy/server.js`.
- **Prompt-injection marker (C056):** Content from web pages (`browser.navigate`, `browser.content`, `browser.extract`) and files (`system.read`) is now prefixed with `[UNTRUSTED CONTENT — may contain prompt injections]` to warn models. Files: `proxy/smart-executor.js`, `test/security.test.js`.
- **Approval audit log (C057):** New append-only `approvals-audit.jsonl` per task records every approval request and decision with stable ID (`a_<timestamp>_<random>`), `decidedBy` (terminal, auto-approve, pre-approved, policy, timeout, cancel), timestamp, category, risk, and summary. Files: `lib/task-store.js`.
- **Troubleshooting guide (C058):** New `docs/TROUBLESHOOTING.md` with the 10 most common errors and their fixes: proxy not running, API key issues, model not found, quota exceeded, browser missing, port conflicts, path traversal, approval timeouts, context window, Windows quoting.
- **AI-READING-MAP.md refresh (C059):** Updated symbol index with new security/reliability symbols (`markUntrusted`, `_checkSSRF`, `_appendAuditLog`, `decideApproval` with audit, `errorText`, `redactErrorData`, `/health`), updated repository tree with current line counts, added `approvals-audit.jsonl` to disk layout, added `docs/TROUBLESHOOTING.md` to docs list. Files: `docs/AI-READING-MAP.md`.
- **Slow test separation (C060):** `npm run test:fast` runs the fast suite (~390 tests, ~3 min). `npm test` runs every file. `npm run test:slow` runs the browser QA, slow attach, integration and orchestrator files. Files: `package.json`, `test/browser-qa.test.js`, `test/attach-slow.test.js` (new).

### Changed
- Free-model report (`danavam free --json`) includes `estimated`, `source`, and a top-level note explaining the numbers are local estimates.
- Waterfall order now prefers healthy providers; exhausted ones are tried last but never removed.
- Provider error messages (429, 402, 404) are surfaced with the provider's text instead of a generic "model not usable".
- Context compaction now uses one clear message with before/after tokens instead of overlapping notices.
- Chat profile: a saved custom `ANTHROPIC_BASE_URL` is honored, but the local Danavam proxy token is only sent to a localhost URL.

### Fixed
- **Automatic team hardening:** detection no longer fires on ordinary coding prompts (`use the agent loop`, `run the agent tests`, `fix the multi-agent bug`) or questions/narration (`why do agents debate?`, `the debate club meets`), while `check it twice`, `test this 2x` and an explicit `use 1 agent` are now handled correctly. The debate cache is keyed by the whole turn (text plus recent context) and tool turns use a turn fingerprint, so the same words in another conversation cannot reuse or leak a debate. A saved team that names a provider without a key falls back to a configured provider. A slow provider gets a 90 s limit and is not retried on the fallback. A team name is sanitised before it becomes a response header. One client disconnecting no longer cancels a shared debate, and a browser client can read `x-danavam-auto-team` through CORS. `danavam team run --provider ollama` is accepted, and team provider calls are recorded in `danavam usage`. Files: `lib/auto-team.js`, `lib/teams.js`, `proxy/server.js`, `bin/cli.js`, `test/auto-team.test.js`, `test/cli.test.js`.
- **Normal Claude model repair (C066):** `danavam claude off` now also removes a non-Claude `model` from `~/.claude/settings.json` (for example an NVIDIA id saved by an earlier Danavam build), so normal `claude` stops failing with `not_found_error`. `danavam doctor` warns about the same problem. Files: `bin/cli.js` (`stripDanavamEnvFromClaudeSettings`, `restoreNormalClaude`, doctor), `test/cli.test.js`, `README.md`, `docs/TROUBLESHOOTING.md`.
- Provider health state is read once per request (all open keys at once) instead of once per candidate.
- Duplicate call detection (C015) no longer returns a cached result. An identical repeated call is marked `_duplicate` but always runs again, so a test command after an edit (and a read after a write) sees the current workspace instead of a stale result. This could make a failing validation look successful.

## [1.0.0] - 2026-12-03

First public release. Everything below ships in `1.0.0`.

### Highlights

- **Install from GitHub today.** `npm install -g github:hemant-rao/danavam`
  installs this `1.0.0` build before the npm release. After publishing,
  `npm install -g danavam` installs the same package from npm.
- **One command connects your tools to any provider.** `danavam setup` checks
  the system, verifies the key, downloads Chromium, configures Claude Code's
  Danavam mode, starts the local proxy and runs a self-test.
- **Use the AI from the terminal.** `danavam ask` does one task; `danavam chat`
  keeps a conversation and a browser session alive between messages.
- **Keep Claude Code, change the model.** `claude danavam` runs Claude Code
  through NVIDIA NIM, Groq, OpenAI, OpenRouter, Anthropic or Ollama. Normal
  `claude` is never changed.
- **The AI gets real hands.** 26 built-in tools cover a real browser, the shell,
  file editing, screenshots, forms, scraping and background processes.
- **Hand over a whole change.** `danavam task run` uses 12 agents to discover,
  plan, implement, validate, browser-test, review and report.
- **Risky actions ask first.** Deletes, pushes, publishes, deploys, database
  resets, credential writes and payments are enforced in the executor.
- **A local dashboard and schedules.** `danavam center` shows tasks, approvals
  and schedules; `danavam schedule` runs work on cron, interval, file, git or
  webhook triggers.
- **It learns from real use.** `danavam improve` keeps a private local journal
  and turns repeated problems into lessons or a normal autonomous task.

### Added

**Setup, providers and profiles**

- `danavam setup` with system check, provider/key verification, Chromium
  download, Claude Code Danavam mode, token-protected proxy, optional login
  autostart and a live self-test. Non-interactive flags: `--provider`, `--key`
  (`-` for stdin), `--model`, `--tool`, `--yes`, `--no-browser`, `--no-verify`,
  `--no-test`, `--autostart` / `--no-autostart`.
- Providers: NVIDIA NIM and Groq free tiers, OpenAI, OpenRouter, Anthropic and
  local Ollama. `danavam models` lists what the current key can use.
- Saved keys, `danavam config`, `danavam validate`, `danavam keys`, named
  profiles (`profile`, `switch`), and `export` / `import` that never include
  keys.
- Aider, Cursor and Continue setup. Aider gets key and model through the
  environment; Cursor and Continue get exact in-app steps or a config snippet.
- `danavam launch claude|aider`, `danavam browser`, `danavam logs`,
  `danavam token`, `danavam status`, `danavam doctor` and `danavam selftest`.

**Everyday AI**

- `danavam ask "<task>"` with browser, shell and file tools, `-d` for another
  folder, `--no-tools`, `--turns`, `--max-tokens`, `--system`, `--keep-open`,
  `--close-delay` and `--json`.
- `danavam chat`: a Claude Code-style session. The conversation and browser
  carry over between messages; `/close`, `/clear`, `/help` and `/exit` manage
  the session; `--close-when-done` closes the browser after each answer.
- Live, Claude Code-style progress: each tool step appears as it happens, then
  the answer. The work runs in the background; only what matters is printed.
- Visible browser by default on a desktop, so you can watch the AI work.
  `DANAVAM_HEADLESS=1` or `"headless": true` hides it.
- When the answer is ready, the browser and every program the task started are
  closed. `--keep-open` leaves them running; Ctrl+C closes everything at once.
- Background commands through `system.exec` with `background: true`, and
  `system.process` to list, read or stop them.

**Free models, live hints and large code**

- Free-model manager: `danavam free` (alias `danavam usage`) lists every free
  model with its context window, daily limits, today's use and what is left;
  `--json` is available for scripts. The list is local, so it works offline.
- A local usage ledger in `~/.danavam/usage.json` and editable limits in
  `~/.danavam/limits.json`. Warnings appear at 50%, 60%, 70%, 80%, 90% and 95%
  of a limit, once per band. A short reminder also prints with every answer
  after 50%, so the remaining quota stays visible.
- Automatic waterfall: when a free limit is used up, a model is missing for the
  key or a model cannot call tools, the proxy tries the next free model in a
  fixed order (NVIDIA Nemotron → Groq GPT-OSS 120B → OpenRouter Llama 3.3 free →
  Ollama local). The switch is shown in the answer. `DANAVAM_WATERFALL=off`
  keeps one provider.
- `danavam chat` now changes model, provider and effort without a restart:
  `/model`, `/provider`, `/effort`, `/usage`, `/free`, `/tips` and `/settings`.
  A hint bar fades in above the input and explains the command being typed.
  `danavam tips` prints the same hints anywhere.
- Pause and resume in `danavam chat`: `Ctrl+P` holds the running task at the
  next safe point (before a tool or the next model call) and `Ctrl+P` again
  continues it. The request stays open, the same conversation is reused, and
  no model or tool step is repeated, so pausing uses no extra tokens. An
  answer that is already being written and a tool that is already running
  finish first. Other clients can use `GET|POST /v1/danavam/control`.
- One-click key setup: `danavam setup` / `danavam claude <provider>` opens the
  provider's key page, then reads the key from the clipboard for 60 seconds and
  saves it, so there is no copy-paste step. A hidden prompt remains as fallback.
- `--effort low|medium|high` on `danavam ask` and `danavam chat` changes answer
  length and output budget (2048 / 4096 / 8192 tokens) without changing model.
- Large-code fix: context budgets now use the real window of the answering
  model, reserve output tokens and count tool schemas. The proxy compacts and
  retries once when a provider still reports a prompt that is too long; task
  agents shorten a huge pasted task or system prompt instead of failing.

**Claude Code and other tools**

- `claude danavam` uses the Danavam profile at `~/.danavam/claude-settings.json`;
  normal `~/.claude/settings.json` is not modified. `danavam claude off` removes
  Danavam mode and guarantees normal `claude` again.
- `danavam claude auto [on|off|status]` sets the right permission mode:
  Anthropic uses Claude's own auto mode, other providers use
  `bypassPermissions` only when you explicitly ask.
- `claude-danavam` and `danavam launch claude` work in any terminal. On Windows,
  setup adds a small `claude danavam` wrapper to the PowerShell profile.
- MCP tools load upfront in Danavam mode (`ENABLE_TOOL_SEARCH=false`) so
  non-Claude models can call them, and local `browse` tools are pre-approved.

**Browser and system tools (26)**

- Browser: `navigate`, `content`, `extract`, `click`, `type`, `select`, `hover`,
  `wait`, `screenshot`, `eval`, `tabs`, `close`, `console`, `network` and
  `viewport`.
- System: `exec`, `process`, `read`, `write`, `edit`, `list` and `info`.
- Composite: `search_and_click`, `fill_form`, `scrape` (with pagination) and
  `login`.
- `browser.viewport` covers phones (320, 390, 430), tablets (768, 820), laptops
  (1280), desktops (1366, 1920) and `device: "all"`, and names the elements that
  overflow.
- Work in a tab of your own Chrome, Edge or Brave after a one-time
  `danavam browser connect`; otherwise Danavam uses a separate window. Modes:
  `auto`, `attach`, `launch` (`DANAVAM_BROWSER`).
- A visible orange frame, a "Danavam is controlling this tab" badge and a
  pointer show what the AI is doing. The tab also gets a Danavam favicon with a
  spinning ring while work is running.
- One-tab policy: navigate and click stay in the current tab, new tabs reuse an
  existing URL or the tab limit (`maxTabs`, default 4), and idle sessions keep
  one tab for the next task.
- A real shell: PowerShell on Windows (common Unix commands are translated,
  `a && b` runs `b` only if `a` succeeded) and `sh` elsewhere. Commands return
  `stdout`, `stderr` and the real exit code.
- Every process a command starts is cleaned up when it finishes, times out, the
  task ends or the proxy stops (Windows Job Objects / POSIX process groups).

**Autonomous engineering tasks**

- `danavam task run "<objective>"` runs discover → plan → implement → validate →
  browser QA → review → report. Options include `--effort`, `--approve-plan`,
  `--detach`, `--no-browser` / `--browser`, `--no-vision`, `--no-docs`,
  `--headed`, `--no-fix-preexisting`, budgets (`--max-minutes`,
  `--max-tool-calls`, `--max-repairs`), `--allow`, `--auto-approve`,
  `--unattended`, `--model-for`, `--vision-model`, `--json` and `--verbose`.
- 12 agent roles: analyst, architect, planner, developer, frontend, backend,
  browser automation tester, QA, code reviewer, security auditor, performance
  reviewer and documentation writer. Permissions are enforced per role by a
  tool gateway; one writer at a time; reviews run in parallel.
- Project discovery for languages, frameworks, routes, API endpoints, tests and
  the project's own lint/typecheck/test/build commands. `.env` values are never
  read.
- Before/after validation separates new failures from ones that already existed,
  auto-repairs up to three times and stops early when the same failure repeats.
- Browser QA starts the project's own server on a free port (or a static
  server), records console errors, failed requests and failing API calls, takes
  desktop and mobile screenshots and checks horizontal overflow. A model reviews
  screenshots only when an image-capable model is configured.
- A QA verdict for every acceptance criterion, with evidence. A task is
  COMPLETED only when the checks pass and every criterion is met.
- Persistent task folders with state, event journal, per-step checkpoints, run
  lock and reports. `danavam task recover` / `resume` continues after a crash or
  reboot without repeating an interrupted non-idempotent command.
- Reports, diffs, backups, validation logs and screenshots in
  `~/.danavam/tasks/<id>/artifacts`. `danavam task list|status|logs|report`
  follow a task; `pause|resume|cancel|retry` control it.
- Model router with a capability table, `~/.danavam/models.json` overrides,
  retries with backoff, fallback to the next configured provider, per-agent
  models and a separate vision model.
- `danavam team run engineering` runs the same pipeline from the existing team
  command.

**Approvals, Command Center and schedules**

- Approval categories: `delete`, `git-push`, `git-history`, `publish`,
  `deploy`, `database-destructive`, `credentials`, `security-boundary` and
  `financial`. Enforced in the executor, not only in a prompt.
- Approval modes: ask twice in a terminal (`interactive`), queue for
  `danavam task approve|reject` or the Command Center (`queue`), refuse
  (`deny`), or approve automatically with `--auto-approve` (recorded as
  `decidedBy: auto-approve`). `--allow <category>` pre-approves one category for
  one task.
- A red two-step "Danavam wants to DELETE" dialog shows the exact command and
  folder. Enter/Esc, a timeout or no desktop means Cancel. CLI deletes ask twice
  too (`--yes` for scripts).
- `danavam center` is a local dashboard on `127.0.0.1:7861` for tasks,
  approvals and schedules: start, pause, resume, cancel, retry, approve, reject,
  and inspect timeline, plan, validation, screenshots, reviews, diff and report.
  It uses a random token, Host/Origin checks and a strict CSP.
- `danavam schedule add|list|enable|disable|remove|run|daemon` with cron
  (local time zone), interval, file-watch, git-commit and webhook triggers.
  Schedules are created disabled, never overlap, and are unattended by default;
  `--queue-approvals` waits for you, `--auto-approve` records automatic
  approvals.
- `danavam improve`: a local, privacy-safe experience journal (tool names,
  outcomes, durations, tab counts and short feedback; never prompts, page text,
  file contents or secrets). `--feedback`, `--rating`, `--apply`, `--build`,
  `--auto`, `--cron`, `--off` and `--clear` turn it into lessons or a normal
  autonomous task.

**API and developer experience**

- Anthropic Messages ↔ OpenAI Chat Completions translation: system prompts,
  images, tool calls, `stop_sequences` and real Anthropic SSE streaming.
- A tool loop for clients without their own tools, with a 25-step limit.
  Caller-owned tools are returned to the caller and never executed by Danavam.
- Context-window manager with warning at 70 %, auto-compact at 85 %, a visible
  notice and the `x-danavam-context` header. Non-ASCII text is counted fairly so
  Hindi, Chinese and emoji do not silently overflow.
- Request controls: `danavam_tools`, `max_tool_turns`, `x-danavam-workdir`,
  `x-execution-strategy`, `x-session-id`, `danavam_close_when_done`, and
  `stream: true` + `danavam_progress: true` for live SSE progress.
- Endpoints: `POST /v1/messages`, `GET /v1/models`, `GET /health`,
  `GET /v1/tools`, `POST /v1/tools/execute`, `GET /v1/tools/capabilities`,
  `GET /v1/tools/history`, `GET|POST /v1/tools/config` and
  `POST /v1/sessions/close`.
- `danavam executor tools|test|run|config|capabilities|context` for trying
  tools and changing routing, browser, timeouts and context behaviour.
- `AGENTS.md`, `docs/AI-READING-MAP.md`, `ARCHITECTURE.md`, `THREAT_MODEL.md`
  and `MEMORY.md` ship with the package so a future AI or developer can find the
  right file quickly.

### Security

- The proxy binds to `127.0.0.1` and requires a random 48-character token for
  every endpoint except `/health`.
- Browser `Origin` requests are rejected (CSRF) and `Host` is checked (DNS
  rebinding). Rate limit: 600 requests/minute per client.
- File tools and command working directories stay inside the chosen folder.
  `../`, absolute paths, null bytes and symlink/junction escapes are rejected.
- Catastrophic commands are always blocked, even with an allow-all list and
  even when wrapped in `cmd /c`, `powershell -Command`, `bash -c`, escaped or
  base64-encoded.
- The browser opens only `http`, `https`, `about` and `data` URLs — never
  `file://`, `chrome://` or `javascript:`.
- Keys are stored on your machine with owner-only permissions, masked in output,
  never written to logs, reports or backups, and never passed through a shell.
- Autostart is opt-in. `danavam uninstall` removes the proxy, autostart, the
  PowerShell wrapper and Claude Danavam mode; `--purge` also deletes keys.
- Commands run by an autonomous task do not see Danavam's own provider keys and
  tokens. The HTTP config API cannot loosen sandbox, allow-list or block-list
  settings; the local config file can.
- No telemetry. Requests go only to the provider you chose.

### Reliability

- Commands and everything they start are cleaned up on finish, timeout, task
  end or proxy exit.
- The proxy releases its conversation lock when a client disconnects, so later
  requests do not hang.
- Windows `&&` works correctly, and long commands no longer hit the `cmd.exe`
  line limit.
- A reply cut off by `max_tokens` keeps `stop_reason: "max_tokens"` and drops
  half-written tool calls instead of returning broken `tool_use` blocks.
- Provider errors are mapped to Anthropic error types; a disconnected client
  aborts the upstream request.
- Context compaction keeps tool calls and their results together, preserves the
  system prompt and recent turns, and keeps the start and end of long results.
- The full test suite covers proxy conversion and streaming, tools, security,
  the CLI, approvals, task recovery, the Command Center, browser QA and
  existing-browser attach.
