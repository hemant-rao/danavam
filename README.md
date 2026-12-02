# Danavam 🔥

[![npm version](https://img.shields.io/npm/v/danavam.svg?style=for-the-badge)](https://www.npmjs.com/package/danavam)
[![npm total downloads](https://img.shields.io/npm/dt/danavam.svg?style=for-the-badge)](https://www.npmjs.com/package/danavam)
[![license: MIT](https://img.shields.io/npm/l/danavam.svg?style=for-the-badge)](./LICENSE)
[![node >= 22.13](https://img.shields.io/node/v/danavam.svg?style=for-the-badge)](https://nodejs.org)

**One Danavam. Infinite Execution.**

Danavam connects **Claude Code**, **Aider**, **Cursor** and **Continue** to **NVIDIA NIM (free tier)**, **OpenAI**, **OpenRouter**, **Anthropic** or **Ollama** — with **one command**. It also runs a secure local proxy that lets *any* model **drive a real browser and your shell**, so even a free model can open websites, fill forms, read files and run commands for you.

Windows, macOS and Linux · Node.js **22.13+** · no telemetry · MIT

> **Sponsored by [Odio Book](https://odiobook.com)** — the all-in-one AI video & audio studio in your browser. **[Try it free →](https://odiobook.com)**

---

## Quick start (2 minutes)

**1. Install** (once):

```bash
npm install -g danavam
```

**2. Set up** (once — one command does everything):

```bash
danavam setup
```

It asks for your provider and API key (NVIDIA NIM is free: get a key at [build.nvidia.com](https://build.nvidia.com/settings/api-keys)), then automatically:

1. checks your system,
2. verifies the key with the provider,
3. downloads the browser engine (Chromium) for browser automation,
4. configures Claude Code's **Danavam mode** and starts the local proxy,
5. offers to start the proxy automatically at login (optional),
6. runs a live self-test of every feature.

Everything is saved. You never have to set up again — not even after a reboot if you enabled autostart.

**3. Use it:**

```bash
danavam ask "open https://example.com and tell me the main heading"
claude danavam            # Claude Code through Danavam (your normal `claude` is untouched)
```

That's it. Everything below is optional.

> **Not sure something works?** Run `danavam doctor` — it checks everything and prints the exact command to fix each problem.

---

## Contents

- [Everyday use](#everyday-use)
  - [Ask the AI to do things](#ask-the-ai-to-do-things-danavam-ask)
  - [Claude Code: normal mode vs Danavam mode](#claude-code-normal-mode-vs-danavam-mode)
  - [Change provider or model](#change-provider-or-model)
  - [Other tools: Aider, Cursor, Continue](#other-tools-aider-cursor-continue)
- [Command reference](#command-reference)
- [Browser and system control](#browser-and-system-control)
- [Security](#security)
- [Troubleshooting](#troubleshooting)
- [Advanced](#advanced)
  - [The local proxy](#the-local-proxy)
  - [Use the proxy from your own code](#use-the-proxy-from-your-own-code)
  - [Executor configuration](#executor-configuration)
  - [AI teams](#ai-teams)
  - [Profiles, backup and restore](#profiles-backup-and-restore)
  - [Environment variables](#environment-variables)
  - [Non-interactive / scripted setup](#non-interactive--scripted-setup)
- [FAQ](#faq)
- [For developers](#for-developers)
- [Support, sponsor, author and license](#support-this-project)

---

## Everyday use

### Ask the AI to do things (`danavam ask`)

`danavam ask` sends a task to your AI. The AI can use **21 built-in tools** — a real browser, the shell and file tools — and Danavam runs them for it. Files and commands stay inside the **current folder** (or the one you pass with `-d`).

```bash
# Web
danavam ask "open https://news.ycombinator.com and list the top 5 titles"
danavam ask "search the docs at https://nodejs.org for fs.cp and summarise it"

# Files and commands in the current folder
danavam ask "read package.json and list the scripts"
danavam ask "create notes/todo.md with three tasks for today"
danavam ask "which Node.js and npm versions are installed?"

# Another folder
danavam ask -d ./my-app "find TODO comments in src and list them"

# Plain chat, no tools
danavam ask --no-tools "explain a reverse proxy in two lines"

# Long prompt from a file
cat prompt.txt | danavam ask           # macOS/Linux
type prompt.txt | danavam ask          # Windows
```

After each answer Danavam prints which tools were used, for example `Tools used: browser.navigate → browser.content`.

| Option | Meaning |
|---|---|
| `-d, --dir <path>` | Folder the AI may work in (default: current folder) |
| `-m, --model <id>` | Use a different model for this request |
| `-p, --provider <id>` | `nvidia`, `openai` or `openrouter` |
| `--no-tools` | Plain chat, no browser/shell |
| `--turns <n>` | Max tool steps, 1–25 (default 12) |
| `--max-tokens <n>` | Max answer length (default 4096) |
| `--system <text>` | Extra instructions |
| `--json` | Raw JSON response |

### Claude Code: normal mode vs Danavam mode

Danavam **never takes over** your normal `claude` command. The two modes live side by side:

| Command | What runs |
|---|---|
| `claude` | **Normal Claude Code** — your own login, model, settings and limits |
| `claude danavam` | **Danavam mode** — Claude Code through Danavam (NVIDIA, OpenAI, OpenRouter…) |
| `claude-danavam` | Same as `claude danavam`, for `cmd.exe` and shells without the PowerShell profile |
| `danavam launch claude` | Same as `claude danavam`, in any terminal on any OS |
| `danavam claude off` | Removes Danavam mode; `claude` is guaranteed normal again |

On Windows, setup adds a small `claude danavam` wrapper to your PowerShell profile — open a new PowerShell window once (or run `. $PROFILE`). On macOS/Linux use `danavam launch claude`.

Danavam mode stores its settings in `~/.danavam/claude-settings.json`; your `~/.claude/settings.json` is not modified. In Danavam mode, MCP tools load upfront (`ENABLE_TOOL_SEARCH=false`) so non-Claude models can call them, the local `browse` MCP tools are pre-approved, and sessions start in `acceptEdits` because auto mode needs an Anthropic model. claude.ai connectors (Google Drive, Claude Docs) need normal `claude`.

<details>
<summary><b>Want normal Claude back?</b> (exact steps)</summary>

1. Exit the session: `/exit` (or `Ctrl+C` twice).
2. Run `danavam claude off`.
3. Open a **new terminal** and run `claude`.
4. If Claude says your login expired: `claude auth login` (that is Claude's own login, not Danavam).

If `claude` *still* goes through Danavam, an old variable survives somewhere. Check, in order:

| Where | Check (PowerShell) | Fix |
|---|---|---|
| Claude settings | `(Get-Content "$HOME\.claude\settings.json" -Raw \| ConvertFrom-Json).env` | `danavam claude off` |
| Current terminal | `$env:ANTHROPIC_BASE_URL` | `Remove-Item Env:ANTHROPIC_BASE_URL, Env:ANTHROPIC_AUTH_TOKEN, Env:ANTHROPIC_MODEL -ErrorAction SilentlyContinue` |
| Shell profile | `Select-String -Path $PROFILE.CurrentUserAllHosts -Pattern 'ANTHROPIC_\|8083'` | delete lines you added yourself (Danavam's own block is safe) |
| User env vars | `[Environment]::GetEnvironmentVariable('ANTHROPIC_BASE_URL','User')` | `[Environment]::SetEnvironmentVariable('ANTHROPIC_BASE_URL',$null,'User')` |

macOS/Linux: `unset ANTHROPIC_BASE_URL ANTHROPIC_AUTH_TOKEN ANTHROPIC_MODEL` and check `~/.bashrc` / `~/.zshrc`. Then close all terminals.

Inside a session, `/status` shows the API endpoint: `127.0.0.1:8083` means Danavam mode. `/model` only switches models *within* a mode.
</details>

### Change provider or model

```bash
danavam models                                  # models your key can use (* = current)
danavam models --search kimi                    # filter
danavam claude nvidia -m moonshotai/kimi-k3.1-pro   # switch model, keep the saved key
danavam claude openrouter                       # switch provider (asks for the key once)
danavam claude anthropic                        # your own Anthropic key, no proxy needed
```

Saved keys are reused automatically — you only type a key the first time. To keep keys out of your shell history, don't pass them as arguments; Danavam asks with a hidden prompt, or reads `DANAVAM_API_KEY`, or stdin: `danavam claude nvidia - < key.txt`.

| Provider | Cost | Default model | Key prefix | Get a key |
|---|---|---|---|---|
| **NVIDIA NIM** | free tier | `nvidia/nemotron-3.5-lightning-30b-a3b` | `nvapi-` | [build.nvidia.com](https://build.nvidia.com/settings/api-keys) |
| **OpenAI** | paid | `gpt-4o` | `sk-` | [platform.openai.com](https://platform.openai.com/api-keys) |
| **OpenRouter** | paid / some free models | `openai/gpt-4o` | `sk-or-` | [openrouter.ai](https://openrouter.ai/keys) |
| **Anthropic** | paid | `claude-sonnet-5-5` | `sk-ant-` | [console.anthropic.com](https://console.anthropic.com/settings/keys) |
| **Ollama** | free, local | `llama3.1` | none | [ollama.com](https://ollama.com) |

Provider catalogs change often — `danavam models` always shows what your key can use right now.

### Other tools: Aider, Cursor, Continue

| Tool | Providers | How Danavam connects it |
|---|---|---|
| **Claude Code** | NVIDIA, OpenAI, OpenRouter, Anthropic | `claude danavam` profile + local proxy |
| **Aider** | Anthropic, OpenAI, OpenRouter | `danavam launch aider` passes key + model as env vars; Aider's config files are not touched |
| **Cursor** | Anthropic, OpenAI | prints the exact steps for Cursor's Settings → Models screen |
| **Continue** | Anthropic, OpenAI, Ollama | prints the exact `config.yaml` snippet to paste |

```bash
danavam aider openrouter          # then: danavam launch aider
danavam cursor openai             # prints the Cursor steps
danavam continue ollama           # prints the Continue snippet (no key needed)
danavam setup --tool aider        # or use the full one-command setup
```

---

## Command reference

Every command has examples: run `danavam <command> --help`.

**Getting started**

| Command | What it does |
|---|---|
| `danavam setup` | One-command setup (key, browser engine, proxy, Claude mode, self-test) |
| `danavam` | First run: starts setup. Afterwards: shows status and next steps |
| `danavam ask "<task>"` | Give the AI a task with browser + shell tools |
| `danavam selftest` | Live-test every feature on this machine (offline, ~30 s) |
| `danavam selftest --live` | …also test your key, streaming and tool use with the real AI |
| `danavam doctor` | Diagnose problems and print the fix for each (`--online` also tests keys) |
| `danavam status` | Configured tools, keys (masked), proxy and autostart state |

**Tools and providers**

| Command | What it does |
|---|---|
| `danavam claude <provider> [-m model]` | Configure Claude Code's Danavam mode |
| `danavam claude off` | Back to normal Claude |
| `danavam aider\|cursor\|continue <provider>` | Configure another tool |
| `danavam configure` | Guided configuration for one tool |
| `danavam launch <claude\|aider>` | Start a tool with Danavam's settings |
| `danavam models [-s text] [-p provider]` | List models your key can use |

**Proxy**

| Command | What it does |
|---|---|
| `danavam proxy start\|stop\|restart\|status` | Control the background proxy |
| `danavam proxy run` | Run the proxy in this terminal (Ctrl+C stops it) |
| `danavam proxy restart -p openrouter` | Restart with another provider |
| `danavam logs [-n 200] [-f]` | Show / follow the proxy log |
| `danavam token` | Print the proxy token (for your own scripts) |
| `danavam autostart enable\|disable\|status` | Start the proxy at login (opt-in) |

**Keys, profiles, backup**

| Command | What it does |
|---|---|
| `danavam config [--show claude:nvidia]` | List saved keys (masked) / reveal one |
| `danavam validate <tool> <provider>` | Test a saved key with the provider |
| `danavam keys list` · `danavam keys delete <tool:provider>` | Manage keys |
| `danavam profile --save <name>` · `danavam profile <name>` · `danavam switch <name>` | Save / switch setups (provider + model per tool) |
| `danavam profile --list` · `--delete <name>` | List / delete profiles |
| `danavam export [file]` · `danavam import <file>` | Back up / restore settings (never includes keys) |

**Power features**

| Command | What it does |
|---|---|
| `danavam executor tools [-c browser]` | List the 21 built-in tools |
| `danavam executor test <tool> --params '<json>'` | Run one tool directly in the current folder |
| `danavam executor run` | Pick a tool and fill its parameters interactively |
| `danavam executor config` | Routing, browser, timeouts, allow/block lists |
| `danavam executor capabilities` | What this machine can do |
| `danavam executor context status\|config\|compact\|clear\|test` | Context-window manager |
| `danavam team list\|show\|run\|build\|delete` | Multi-agent teams |

**Removing Danavam**

| Command | What it does |
|---|---|
| `danavam uninstall` | Stop the proxy, remove autostart, the PowerShell wrapper and Claude Danavam mode (keeps keys) |
| `danavam uninstall --purge` | …and delete `~/.danavam` and saved keys |
| `npm uninstall -g danavam` | Remove the package |

---

## Browser and system control

The AI gets these tools whenever it talks through Danavam (`danavam ask`, or any client that doesn't send its own tools):

| Category | Tools |
|---|---|
| **Browser** | `browser.navigate`, `browser.content` (text, links, form fields), `browser.extract`, `browser.click`, `browser.type`, `browser.select`, `browser.hover`, `browser.wait`, `browser.screenshot`, `browser.eval`, `browser.tabs`, `browser.close` |
| **System** | `system.exec`, `system.read`, `system.write`, `system.list`, `system.info` |
| **Composite** | `composite.search_and_click`, `composite.fill_form`, `composite.scrape` (with pagination), `composite.login` |

- **Browser:** a real Chromium via Playwright, one session per conversation, closed automatically after 10 idle minutes. Watch it with `danavam selftest --headed`.
- **You can see when Danavam is in control:** in a visible browser (`headless: false`), every tab Danavam drives has a glowing orange frame, a **"Danavam is controlling this tab"** badge at the top right showing the current action (Clicking, Typing…), and a pointer that glides to each element before it is clicked or typed into. The overlay ignores your mouse, is left out of page text and screenshots, and can be turned off with `"showOverlay": false` in the executor config.
- **Shell:** PowerShell on Windows (common Unix commands such as `ls`, `cat`, `pwd`, `grep`, `rm`, `mkdir`, `touch` are translated), `sh` elsewhere. Commands return `stdout`, `stderr` and the real `exitCode`.
- **Claude Code delegation:** if Claude Code is installed, composite tasks can be delegated to it.
- **Caller-owned tools stay caller-owned:** if a client sends its own `tools` (Claude Code, Aider…), Danavam forwards them and the client runs them with its own permission prompts.

Try a tool directly:

```bash
danavam executor test system.info
danavam executor test browser.navigate --params '{"url":"https://example.com"}'
# PowerShell needs escaped inner quotes:
danavam executor test system.exec --params '{\"command\":\"node --version\"}'
```

---

## Security

Danavam is built to be safe by default. Nothing needs to be configured.

| Protection | What it means |
|---|---|
| **Loopback only** | The proxy listens on `127.0.0.1:8083`; other computers can't reach it |
| **Token required** | Proxies started by Danavam require a random 48-character token (`~/.danavam/proxy-token`, owner-only). Danavam mode and `danavam ask` use it automatically |
| **Web pages blocked** | Browser `Origin` requests are rejected (no CSRF from websites); `Host` is checked (no DNS rebinding) |
| **File sandbox** | File tools and command working directories stay inside the working folder. `../`, absolute paths and symlink/junction escapes are rejected |
| **Two confirmations before any delete** | Before the AI runs any command that deletes (`del`, `rm`, `rd`, `Remove-Item`, `git clean`, `rmtree`, `reg delete`…), a red **"Danavam wants to DELETE"** window shows the exact command and folder; it runs only if you click the red button in **both** steps. Enter/Esc = Cancel; no answer in 2 minutes, or no desktop, = Cancel. CLI deletes (`keys delete`, `team delete`, `profile --delete`, `uninstall --purge`) ask twice behind a red alert too (`--yes` for scripts) |
| **Command guard** | Catastrophic commands are always blocked, even with an allow-all list and even when wrapped in `cmd /c "…"`, `powershell -Command`, `bash -c`, escaped (`d^el`) or base64-encoded: recursive deletes of a drive, top-level folder or user profile, `diskpart`/`format`/`bcdedit`, deleting backups or registry hives, shutdown/restart. It is a safety net, not a sandbox: for untrusted use set an `allowedCommands` allow-list |
| **Safe URLs** | The browser opens only `http`, `https`, `about` and `data` URLs — never `file://`, `chrome://` or `javascript:` |
| **No shell injection** | Prompts delegated to Claude Code go over stdin, never through a shell command line |
| **Keys** | Stored only on your machine with owner-only permissions; masked in output; never in backups or logs; passwords are never returned by `composite.login` |
| **Opt-in autostart** | Nothing starts at login unless you say yes (`danavam autostart enable`) |
| **Rate limit** | 600 requests/minute per client by default |
| **No telemetry** | No analytics, no cloud sync; requests go only to the provider you chose |

`danavam doctor` prints the live security posture. Report vulnerabilities privately — see [SECURITY.md](./SECURITY.md).

> **Remember:** the AI can do what you ask it to *inside its folder* — create, edit and delete files and run commands. Run `danavam ask` in the folder you want it to work in, and use git so you can review changes.

---

## Troubleshooting

Start with **`danavam doctor`** — it detects most problems and prints the fix.

| Problem | Fix |
|---|---|
| `danavam: command not found` | The npm global folder isn't on `PATH`. Run `npm prefix -g`, add it (Windows) or its `bin` (macOS/Linux) to `PATH`, reopen the terminal |
| `claude danavam` not recognised | Open a new PowerShell window or run `. $PROFILE`; anywhere else use `danavam launch claude` |
| Proxy not running / connection refused | `danavam proxy start`, then `danavam logs` |
| "Port 8083 is in use" | Another program uses it: `DANAVAM_PORT=8090 danavam proxy start` (set `DANAVAM_PORT` permanently) |
| 401 / "invalid token" in Danavam mode | The token changed (proxy restarted). Exit and restart `claude danavam` |
| Key rejected | `danavam validate claude nvidia`; create a new key and run `danavam claude nvidia` |
| Model not found (404) | `danavam models`, then `danavam claude nvidia -m <model-id>` |
| Rate-limited (429) | Free tiers have limits; wait a minute or pick another model |
| Browser tools unavailable | `danavam setup` (downloads Chromium) or `npx playwright install chromium` |
| First browser start takes ~1 minute (Windows) | Antivirus scans Chromium on its first launch after install/update; later starts take ~1 s |
| "Path is outside the working directory" | Expected: the AI may only touch files in its folder. Run from that folder or use `danavam ask -d <folder>` |
| `claude` uses NVIDIA, want normal Claude | `danavam claude off`, new terminal, `claude` — [details](#claude-code-normal-mode-vs-danavam-mode) |
| `claude` says OAuth expired / weekly limit | That's normal Claude's own login/plan, not Danavam. `claude auth login`, or use `claude danavam` meanwhile |
| Google Drive / Claude Docs missing in Danavam mode | Expected — claude.ai connectors need normal `claude` |
| Site shows a captcha / bot check | The site's own protection; Danavam never bypasses captchas |
| Old `danavam-proxy.bat` in your Startup folder | Left by danavam 1.0.0: `danavam autostart disable` removes it (`enable` replaces it with a hidden launcher) |
| Anything else | `DANAVAM_DEBUG=1 danavam <command>` shows the full error; open an issue with `danavam --version`, your OS and `danavam logs -n 100` |

---

## Advanced

### The local proxy

```
Claude Code / danavam ask / your app      (Anthropic Messages API)
                 │
                 ▼
     Danavam proxy 127.0.0.1:8083  ── runs browser/shell tools when the client has none
                 │                (OpenAI Chat Completions API)
                 ▼
     NVIDIA NIM · OpenAI · OpenRouter
```

- Translates Anthropic Messages ↔ OpenAI Chat Completions: system prompts, images, tool calls, `stop_sequences`, and real Anthropic SSE streaming.
- Runs a tool loop (up to 25 steps) for clients without tools; streaming clients receive only the final answer, never internal `tool_use` blocks. The `x-danavam-tools` response header lists the tools used.
- Compacts long conversations before the model's limit, with a visible notice and an `x-danavam-context` header.
- Maps provider errors to Anthropic error types (`authentication_error`, `rate_limit_error`, …) and aborts the upstream request when the client disconnects.
- Endpoints: `POST /v1/messages`, `GET /v1/models`, `GET /health` (no token), `GET /v1/tools`, `POST /v1/tools/execute`, `GET /v1/tools/capabilities`, `GET /v1/tools/history`, `GET|POST /v1/tools/config`.

The working folder for tools is `~/.danavam/workspace` unless a request sets one (`danavam ask` sends the current folder).

### Use the proxy from your own code

```bash
TOKEN=$(danavam token)
curl http://127.0.0.1:8083/v1/messages \
  -H "Authorization: Bearer $TOKEN" \
  -H "content-type: application/json" \
  -H "x-danavam-workdir: $PWD" \
  -d '{"model":"nvidia/nemotron-3.5-lightning-30b-a3b","max_tokens":512,
       "messages":[{"role":"user","content":"list the files here"}]}'
```

Any Anthropic SDK works — point `base_url` at `http://127.0.0.1:8083` and use the token as the API key.

| Request field / header | Effect |
|---|---|
| `"danavam_tools": false` | Plain chat, no built-in tools |
| `"max_tool_turns": 5` | Limit tool steps (1–25, default 10) |
| `tools: [...]` | Your own tools: returned to you as `tool_use`, never executed by Danavam |
| `x-danavam-workdir: <dir>` | Folder the tools work in (must exist) |
| `x-execution-strategy: shell\|playwright\|claude` | Force an engine for this request |

### Executor configuration

`danavam executor config` edits `~/.danavam/executor-config.json`: preferred strategy, browser (chromium/firefox/webkit), headless, `showOverlay` (the "Danavam is controlling this tab" frame and pointer in a visible browser; default on), timeouts, working directory, `allowedCommands` (allow-list; `/regex/` supported), `blockedCommands`, fallback behaviour, and `autoTools` (set `false` to disable built-in tools in the proxy). Apply changes with `danavam proxy restart`.

Context window defaults: 100,000 tokens, warning at 70 %, auto-compact at 85 %, keep 5 recent turns, strategy `smart` (also `summarize`, `trim-oldest`, `keep-recent`). Change with `danavam executor context config`.

### AI teams

Several AI roles work on one task in turn; each sees the task and the previous answers.

```bash
danavam team list
danavam team run review   --task "review src/auth.js for security bugs"
danavam team run feature  --task "add a /health endpoint" --model moonshotai/kimi-k3.1-pro
danavam team run research --task "Redis vs PostgreSQL for caching" --provider openrouter
danavam team build        # your own team: roles, provider/model/effort per agent
```

Presets: `pair`, `review`, `feature`, `debug`, `research`, `full`. They use your Danavam provider and model unless you pass `--provider`/`--model`. Teams are saved in `~/.danavam/teams/`, transcripts in `~/.danavam/sessions/`.

### Profiles, backup and restore

```bash
danavam profile --save free          # remembers provider + model for each tool
danavam claude anthropic
danavam profile --save work
danavam switch free                  # back in one command
danavam export ~/danavam-backup.json   # settings only — never keys
danavam import ~/danavam-backup.json
```

### Environment variables

| Variable | Default | Purpose |
|---|---|---|
| `DANAVAM_API_KEY` | — | Key for `setup` / `danavam <tool> <provider>` without typing it |
| `DANAVAM_PORT` | `8083` | Proxy port |
| `DANAVAM_WORKSPACE` | `~/.danavam/workspace` | Default folder for tools |
| `DANAVAM_AUTO_TOOLS` | `1` | `0` disables built-in tools in the proxy |
| `DANAVAM_UPSTREAM_TIMEOUT_MS` | `600000` | Provider request timeout |
| `DANAVAM_PROXY_TOKEN` | generated | Use your own token |
| `DANAVAM_BIND_HOST` | `127.0.0.1` | Interface to bind (keep loopback unless you know why) |
| `DANAVAM_ALLOW_ORIGINS` | none | Browser origins allowed to call the proxy |
| `DANAVAM_ALLOWED_HOSTS` | localhost | Extra `Host` names (reverse proxies, containers) |
| `DANAVAM_RATE_LIMIT` | `600` | Requests per minute per client |
| `DANAVAM_CONFIG_PATH` | `~/.danavam/executor-config.json` | Alternate executor config |
| `DANAVAM_SKIP_LAUNCHER` | — | `1` = don't edit the PowerShell profile |
| `DANAVAM_DEBUG` | — | `1` = print full error stacks |

### Non-interactive / scripted setup

```bash
# Reuse a saved key, no questions
danavam setup --provider nvidia --yes

# Key from an environment variable or stdin (stays out of shell history)
DANAVAM_API_KEY=nvapi-xxxx danavam setup --yes
echo "$NVIDIA_KEY" | danavam setup --key - --yes --autostart

# CI / servers: skip the browser download and the self-test
danavam setup --provider openai --yes --no-browser --no-test --no-autostart
```

Installer scripts (install Node.js if needed, then `danavam setup`): `scripts/install.ps1` (Windows) and `scripts/install.sh` (macOS/Linux).

---

## FAQ

**Is Danavam free?** Yes (MIT). Your provider may charge; NVIDIA NIM has a free tier and Ollama is free and local.

**Does Danavam send my code anywhere?** Only to the provider you chose, only what the conversation contains. No telemetry.

**Will it replace my normal `claude`?** No. `claude` stays normal; Danavam runs only with `claude danavam`.

**Do I have to set up again after a reboot?** No. Settings are saved. The proxy restarts at login if you enabled autostart; otherwise `danavam ask` and `claude danavam` start it when needed (or run `danavam proxy start`).

**Where are my keys?** In per-tool files under your home folder (owner-only). `danavam config` lists them masked.

**How do I update?** `npm update -g danavam`, then `danavam proxy restart`.

**Can it run in CI?** Yes with `danavam setup --yes --no-browser`; browser/shell tools are meant for developer machines.

---

## For developers

```
bin/cli.js                 the `danavam` command
lib/autostart.js           opt-in login autostart (Windows/macOS/Linux)
lib/selftest.js            `danavam selftest`: local test site, mock provider, live checks
proxy/server.js            Anthropic ↔ OpenAI proxy, tool loop, health, tool API
proxy/smart-executor.js    21 tools, routing, sandbox, command guard, context manager
proxy/browser-overlay.js   "Danavam is controlling this tab" frame, badge and pointer
proxy/delete-confirm.js    red two-step "Danavam wants to DELETE" dialog
scripts/install.*          installers (Node.js check → npm install → danavam setup)
test/                      node:test suites (proxy, executor, security, CLI, context…)
```

```bash
npm install
npm test                 # unit + integration tests
npm run selftest         # live test on this machine
npm audit --omit=dev
npm pack --dry-run
```

`prepublishOnly` reruns the tests and the production audit. See [PUBLISHING.md](./PUBLISHING.md) and [CHANGELOG.md](./CHANGELOG.md).

---

## Support this project

Danavam is free and MIT-licensed, built and maintained in my own time. If it saved you a day of work — or your company ships it in production — you can back its maintenance:

[![Sponsor on GitHub](https://img.shields.io/badge/Sponsor-%E2%9D%A4-db61a2?style=for-the-badge&logo=githubsponsors&logoColor=white)](https://github.com/sponsors/hemant-rao)
&nbsp;
[![Star on GitHub](https://img.shields.io/github/stars/hemant-rao/danavam?style=for-the-badge&logo=github&color=444)](https://github.com/hemant-rao/danavam)

**[Become a sponsor](https://github.com/sponsors/hemant-rao)** — one-time or monthly, any amount. Starring the repo and reporting issues helps just as much.

---

## Sponsor: Odio Book

Maintenance of this package is sponsored by **[Odio Book](https://odiobook.com)**, built by the same developer.

**[Odio Book](https://odiobook.com) is an all-in-one AI video & audio studio that runs in your browser** — describe the edit in plain English and it happens. No install, no watermarks, and your files never leave the tab.

| | |
| --- | --- |
| **[AI Video Editor](https://odiobook.com)** | Plain-English editing instead of a timeline |
| **[AI Subtitles](https://odiobook.com)** | Auto-generate and burn in subtitles |
| **[AI Scene Detection](https://odiobook.com)** | Find cuts, export clips, chapters or a cut list |
| **[AI Voice Generator](https://odiobook.com)** | Natural speech in 7 languages, plus text-to-speech |
| **[Voice Studio](https://odiobook.com)** | Multi-character scripts into finished audio |
| **Manual toolkit** | Trim, merge, convert, resize, compress, stabilize, add music |

**[Start free at odiobook.com](https://odiobook.com)**

---

## Author and license

Made by **Hemant Rao**.

- npm: https://www.npmjs.com/~mrhrao
- GitHub: https://github.com/hemant-rao/
- Issues: https://github.com/hemant-rao/danavam/issues

Danavam is an independent open-source project, not a company product. Sponsorship from [Odio Book](https://odiobook.com) and [GitHub Sponsors](https://github.com/sponsors/hemant-rao) funds its maintenance.

MIT — see [LICENSE](./LICENSE).
