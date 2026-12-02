# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Planned

- Web UI for team management
- Plugin system for custom tools
- Shared team configs via cloud sync
- Cost tracking per provider/model
- VS Code extension
- Telemetry opt-in

## [1.1.0] - 2026-12-02

### Highlights

- **`danavam setup` — one command sets up everything:** system check, provider + key (verified with the provider), model, Chromium download, Claude Code Danavam mode, token-protected proxy, optional login autostart and a live self-test. Non-interactive with `--yes`, `--key -` (stdin) or `DANAVAM_API_KEY`.
- **`danavam ask "<task>"`** — give the AI a task from the terminal; it can browse the web and run commands/files inside the current folder (`-d` for another folder).
- **`danavam selftest`** — live-tests every feature on your machine against a local test website and a mock provider (40 checks: system tools, sandbox, command guard, all browser + composite tools, proxy auth/CSRF/DNS-rebinding, translation, streaming, tool loop). `--live` adds real-provider checks: answer, streaming, file tool use and browser tool use.
- **`danavam doctor`** rewritten — prints a numbered list of exact fix commands; `--online` tests every saved key.

### Added

- **Two confirmations before any delete:** a command from the AI that deletes anything now opens a red "Danavam wants to DELETE" dialog twice (step 1/2, then a FINAL WARNING) showing the exact command and folder; it runs only if you approve both. Cancel is the default, and a timeout or missing desktop counts as no. CLI deletes (`keys delete`, `team delete`, `profile --delete`, `uninstall --purge`, `executor context clear`) also ask twice behind a red alert (`--yes` skips for scripts).
- **See when Danavam is in control:** in a visible browser every driven tab gets a glowing frame, a "Danavam is controlling this tab" badge with the current action, and an animated pointer that moves to each element before clicking, typing, hovering or selecting. Hidden from screenshots and page text; `showOverlay: false` turns it off.
- New tools: `browser.content` (page text, links, form fields), `browser.select`, `browser.hover`, `browser.tabs`, `browser.close`, `system.info` — 21 tools in total, with richer descriptions so models call them correctly.
- Built-in tools now work for streaming clients: the proxy runs the tool loop, then streams the final answer (internal `tool_use` blocks never leak). `x-danavam-tools` header lists the tools used.
- Commands: `proxy start|stop|restart|status|run`, `logs [-f]`, `token`, `models [--search]`, `autostart enable|disable|status`, `launch <tool>`, `uninstall [--purge]`.
- `-m/--model` on tool commands (`danavam claude nvidia -m <model>`); a model id typed where the key goes is detected.
- Profiles remember the model as well as the provider. `team run --provider/--model`; presets use your Danavam provider. New "Team Lead" role. The custom team builder now actually adds agents.
- Every command has an Examples section in `--help`. Friendly errors everywhere (no stack traces; `DANAVAM_DEBUG=1` for details).
- `DANAVAM_PORT`, `DANAVAM_WORKSPACE`, `DANAVAM_AUTO_TOOLS`, `DANAVAM_UPSTREAM_TIMEOUT_MS`, `DANAVAM_API_KEY`, `x-danavam-workdir` header, `danavam_tools` / `max_tool_turns` request fields.
- Aider is launched with key + model via environment (`danavam launch aider`); Cursor and Continue get exact in-app steps instead of files they never read.

### Security

- **Proxy token on by default** for proxies started by the CLI (random, owner-only file, synced into Claude's Danavam profile).
- **No more silent autostart:** the `postinstall` script is gone; autostart is opt-in and the 1.0.0 `danavam-proxy.bat` is removed by `danavam autostart enable|disable`. Windows autostart now uses a hidden launcher.
- Fixed shell injection in Claude Code delegation (prompt now passed on stdin).
- Browser blocks `file://`, `chrome://`, `javascript:` URLs (could read files outside the sandbox).
- `system.exec` `cwd` is now confined to the sandbox; null bytes rejected in paths.
- Chromium sandbox stays enabled (`--no-sandbox` only as root on Linux).
- Passwords are never returned by `composite.login` and are redacted from logs and delegated prompts.
- Keys are no longer encouraged on the command line (hidden prompt, stdin, env or saved key); Aider/Continue/Cursor config files no longer receive plaintext keys.
- Team names are sanitised (no path traversal); imported backups are validated.
- Additional destructive-command patterns (Format-Volume, Clear-Disk, Stop-/Restart-Computer).
- **Command guard rewritten:** it previously missed deletes wrapped in a quoted launcher (`cmd /c "del /s /q C:\*"` ran) and `diskpart`. It now unwraps `cmd /c`, `powershell -Command`, `bash -c`, `Start-Process`, `iex`, `sudo` and others, removes `^`/backtick/quote escapes, decodes `-EncodedCommand`, and protects top-level folders, user profiles and environment folders as well as drive roots. Also blocks `diskpart`, `bcdedit`, `cipher /w`, shadow-copy/backup deletion, registry-hive deletion, recursive `takeown`/`icacls`/`chmod` of a root, and killing critical system processes. 60+ new guard tests.
- In the restricted allow-list mode, a single `&` now also separates commands, so every chained segment must be allowed.
- A reply cut off by `max_tokens` now keeps `stop_reason: "max_tokens"` and drops half-written tool calls instead of returning them as `tool_use` with empty input.

### Fixed

- Windows: proxy PID detection always reported "running"; command exit codes were lost; `touch` truncated files; the shell call blocked the event loop.
- Proxy start now waits for a healthy server and reports port conflicts; stop/restart are reliable.
- `browser.extract` returned nothing by default; PNG screenshots failed with a quality error.
- Provider-sanitised tool names (`browser_navigate`) are mapped back; unknown tools give a clear error.
- Anthropic errors use the correct shape and types; client disconnects abort the upstream request; plain streams without a trailing space after `data:` work.
- Key validation distinguishes "rejected" from "network problem" and uses the right Anthropic headers.
- `danavam executor test` rejects bad `--params` JSON with an example instead of crashing and runs in the current folder; context-config saving no longer overwrites other executor settings.
- Installers: Node.js 22.13 check, PowerShell 5.1 parse errors, no false "autostart configured" message; both now finish with `danavam setup`.
- Updated default models (Anthropic `claude-sonnet-5-5`, OpenRouter `openai/gpt-4o`).

### Removed

- `postinstall` script and the unused `conf` and `@playwright/test` dependencies.

## [1.0.0] - 2026-12-02

### ✨ Added

- **Smart Hybrid Executor** — 15 built-in tools in three categories:
  - `browser.*`: navigate, click, type, extract, screenshot, wait, eval
  - `system.*`: exec, read, write, list
  - `composite.*`: search_and_click, fill_form, scrape, login
- **Automatic capability detection** — Playwright browsers, Claude Code version, platform, shell, and display
- **Intelligent routing with fallback** — Playwright for browser work, Claude Code for complex multi-step tasks, shell for files/commands; each engine falls back to the next on failure
- **Per-request strategy override** via `x-execution-strategy: shell | playwright | claude`
- **Context-window manager** — estimates tokens and auto-compacts at 85% (warning at 70%), preserving the system prompt, recent turns, and tool results
- **Visible compaction notices** in chat responses plus an `x-danavam-context` response header
- **Executor CLI** — `danavam executor capabilities|tools|test|run|config|context`
- **Tool API endpoints** — `/v1/tools`, `/v1/tools/functions`, `/v1/tools/execute`, `/v1/tools/history`, `/v1/tools/capabilities`, `/v1/tools/config`
- **Health capability report** — `/health` now reports Playwright/Claude Code availability and tool count
- **Context tests** — `test/context.test.js` covers thresholds, preservation, and tool-pair ordering
- **Configurable key paths** — `NVIDIA_KEY_PATH`, `OPENROUTER_KEY_PATH`, `OPENAI_KEY_PATH` env overrides for testing and custom installs
- **`doctor` security posture** — reports bind host, token auth, allowed origins/hosts, file-sandbox state and command-guard status, and flags network exposure without a token
- **Separate Claude modes** — normal `claude` keeps your own login and settings; `claude danavam` loads the Danavam-only profile at `~/.danavam/claude-settings.json`; `danavam claude off` removes old Danavam proxy variables and restores normal Claude
- **Claude context-window hint** — the NVIDIA profile sets `CLAUDE_CODE_MAX_CONTEXT_TOKENS` so Claude Code does not assume a 1M window for the default 256K model
- **MCP tools in Danavam mode** — the Danavam-only Claude profile sets `ENABLE_TOOL_SEARCH=false` so local MCP tool schemas (such as `browse`) load upfront, and pre-approves `mcp__browse__*`; non-Claude models that skip Claude Code's `ToolSearch` step can call the browser tools without a permission stall, while normal Claude keeps deferred loading
- **Auto mode disabled in Danavam profile** — `disableAutoMode: "disable"` and `permissions.defaultMode: "acceptEdits"` avoid Claude Code's Anthropic-only classifier, which returned 404s and blocked tools with a "Stage 2 classifier error"; the proxy also maps internal `claude-*` model names to the configured provider model

### 🔒 Security

- **File-tool sandbox** — `system.read`, `system.write`, `system.list` and screenshots are confined to `workingDir`; `../` traversal, absolute-path escapes and symlink/junction escapes are rejected. Opt out only with `allowOutsideWorkingDir: true`.
- **Destructive-command guard** — root deletes, drive formatting, `mkfs`, raw device writes, power-state changes, fork bombs and recursive drive-root deletes are blocked even when `allowedCommands` is `["*"]`.
- **Full-command validation** — appended `args` are now validated with the command, closing the `{command:"echo", args:["x; shutdown"]}` bypass.
- **Restricted allowlists** — every chained segment must match an allowed prefix; `/regex/flags` entries are supported in `blockedCommands`.
- **Local API hardening** — Host allowlist defeats DNS rebinding, browser Origins are denied unless allowlisted, optional bearer auth via `DANAVAM_PROXY_TOKEN`, 600 req/min rate limit, `nosniff`/`DENY`/`no-store` headers, `x-powered-by` removed.
- **Config validation** — type/range checks, threshold ordering, prototype-pollution keys ignored, config files written with `0600`.
- **Dependency security** — upgraded `express` to 4.22.3 and `inquirer` to 14.3.1, removed the unused `@anthropic-ai/claude-code` dependency; `npm audit` reports **0 vulnerabilities**.
- **Security test suite** — `test/security.test.js` (45 tests) covers traversal, symlink escape, command-guard bypasses, Host/Origin attacks, token auth, config validation and rate limiting.

### 🔧 Changed

- **Danavam rebrand** — the package and CLI are now **danavam**; configuration lives in `~/.danavam` and environment variables use the `DANAVAM_*` prefix.
- **Caller-owned tools stay caller-owned** — when a request includes `tools` (Claude Code, Aider, etc.), Danavam forwards them and returns `tool_use` blocks without executing anything. Only requests with no `tools` get the 15 built-ins auto-executed (up to 10 turns), so agent permission prompts remain in control.
- **Anthropic-correct streaming** — real `event:` names plus ordered `content_block_start` → `content_block_delta` → `content_block_stop` → `message_delta` → `message_stop` events; text blocks now open and close correctly.
- **Safe concurrency** — Messages requests own the shared compaction window one at a time; streaming releases it immediately after taking a local snapshot, so parallel conversations cannot overwrite each other's context.
- **Vision passthrough** — user images are converted to OpenAI `image_url` parts instead of being silently dropped; tool-result images are summarized so base64 never floods the context.
- The proxy auto-executes its built-in tools for requests without caller-owned tools and feeds results back to the model; any OpenAI-compatible model can drive browser/system automation through a plain chat client
- `proxy/tool-registry.js` replaced by `proxy/smart-executor.js`
- **Retired model migration** — stale NVIDIA model names are mapped to the current default and reported via `x-danavam-model` / `x-danavam-model-replaced`
- **Faster startup** — capability detection checks installed browser binaries instead of launching three browsers, concurrent `/health` polls share one scan, and health answers within a short grace period even when `claude --version` is slow on a cold Windows start
- **Windows shell support** — common Unix commands (`ls`, `cat`, `pwd`, `rm`, `grep`, `head`, `tail`, `&&`) are translated to PowerShell; `system.*` tools no longer fall back to Playwright/Claude
- **Executor test suite** — `test/executor.test.js` (20 tests) locks the 15-tool contract, name mapping, Windows translation and file round-trips

### 🐛 Fixed

- **NVIDIA tool schema rejection** — tools are now sent as `{type:"function", function:{…}}`; the flat Anthropic shape failed with ``missing field `type` ``
- **Provider-safe tool names** — dots and other invalid characters are sanitized (`browser.navigate` → `browser_navigate`) at the provider boundary and mapped back before execution and in responses, fixing NVIDIA's "invalid name" error
- **Replayed tool names** — assistant history is sanitized consistently, so client tools with dots still match their definitions on later turns
- **Tool-result images** — binary blocks are summarized as `[image: type]` instead of dumping base64 into the context window; accompanying text is preserved
- **`max_tokens` stop reason** — provider `finish_reason: "length"` now maps to Anthropic `max_tokens`
- **NVIDIA default model** — replaced the retired `meta/llama-3.1-405b-instruct` with `nvidia/nemotron-3.5-lightning-30b-a3b` (the old default returned 404 on the free tier)
- **Live model discovery** — `/v1/models` now queries the provider and caches results, with an offline fallback; stale hardcoded NVIDIA models were removed
- **Composite tool names** — `composite.search_and_click`, `composite.fill_form`, `composite.scrape`, `composite.login` are no longer mangled into `composite.search.and.click` etc.
- **Browser MCP permission stall** — Danavam mode now pre-approves the local `browse` MCP server, so opening a page no longer stops on a tool permission or auto-mode classifier error
- **Startup health timeout** — `/health` no longer waits indefinitely for `claude --version`; a slow or lingering version probe cannot make the proxy look offline
- **Canonical tool diagnostics** — `x-danavam-tools` reports the built-in tool that actually ran (for example `system.exec`) instead of the model's alias (`bash`)
- **Chalk ESM import** in the executor — compaction crashed with `chalk.yellow is not a function`
- **Tool ordering during compaction** — tool call/result pairs are no longer separated, and system prompts are always preserved
- **Test port collision** — `test/proxy.test.js` now uses ports 18085/18086 so it can run in parallel with `test/integration.test.js` (18083/18084)
- **Stale mock tool call** — integration tool-loop mock now returns a final answer after the tool result
- **Proxy test cleanup** — servers and temp keys are always closed, preventing hung test runs
- **Inquirer v14 prompts** — replaced the removed `list` prompt type with `select`, fixing the setup wizard's `UnknownPromptTypeError`
- **BOM-safe settings** — Claude/JSON config files saved with a UTF‑8 BOM are now parsed correctly
- **Normal Claude restored** — Danavam no longer writes proxy variables into `~/.claude/settings.json`; legacy values are removed by `danavam claude off` without touching hooks or plugins

---

**Note**: This project follows [Semantic Versioning](https://semver.org/).
