# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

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
