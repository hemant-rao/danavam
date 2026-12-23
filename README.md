# Danavam 🔥

[![version](https://img.shields.io/badge/version-1.4.0-blue?style=for-the-badge)](https://github.com/hemant-rao/danavam/releases)
[![GitHub stars](https://img.shields.io/github/stars/hemant-rao/danavam?style=for-the-badge&logo=github&color=444)](https://github.com/hemant-rao/danavam)
[![license: MIT](https://img.shields.io/badge/license-MIT-green?style=for-the-badge)](./LICENSE)
[![node >= 22.13](https://img.shields.io/badge/node-%3E%3D22.13-brightgreen?style=for-the-badge&logo=node.js)](https://nodejs.org)

**One Danavam. Infinite Execution.**

Danavam is a **local adapter and a pair of safe hands** for AI coding tools.

- It connects **Claude Code**, **Aider**, **Cursor** and **Continue** to the AI provider you choose: **NVIDIA NIM** and **Groq** (free tiers), **OpenAI**, **OpenRouter**, **Anthropic** or **Ollama** (local).
- It gives the AI **26 built-in tools**: a real browser, a shell and file editing, all confined to the folder you choose. The optional Freefall add-on (`danavam freefall install`) adds **5 desktop tools** (31 total) to see the screen, move the mouse and type, or hand a whole goal to Freefall's desktop agent (Windows preview).
- It can run a **whole engineering task** on its own: discover the project, plan, write code, run the project's tests, check the result in a browser, review it and report back with evidence.

You do not need to be an AI expert. If you can run two commands in a terminal, you can use Danavam.

Windows, macOS and Linux · Node.js **22.13+** · no telemetry · MIT

> **Sponsored by [Odio Book](https://odiobook.com)** — the all-in-one AI video & audio studio in your browser. **[Try it free →](https://odiobook.com)**

---

## Start here: what problem does Danavam solve?

| Without Danavam | With Danavam |
|---|---|
| Every AI tool needs its own provider, key and config file | `danavam setup` configures everything once |
| Free models often cannot use tools | Danavam gives them a browser, shell and file tools |
| The AI cannot see what is on a web page | It opens a real browser and reads or clicks the page |
| A risky command can run without warning | Deletes, pushes, deploys and payments ask first |
| Long jobs need constant babysitting | A task team plans, codes, tests and reviews on its own |

**The short version:** Danavam sits between your AI tool and your AI provider. It translates the conversation, runs the tools the AI asks for, and keeps everything inside the folder you chose.

```text
Claude Code / Aider / danavam ask / your own code
                    │
                    ▼
        Danavam (local, 127.0.0.1:8083)
        ├─ translates Anthropic ↔ OpenAI APIs
        ├─ runs 26 tools (browser, shell, files) + optional 5 desktop tools
        ├─ asks you before risky actions
        └─ saves tasks, logs and approvals
                    │
                    ▼
   NVIDIA · Groq · OpenAI · OpenRouter · Anthropic · Ollama
```

Nothing leaves your computer except the conversation you send to the provider you picked. There is no telemetry and no Danavam cloud.

---

## The main ways to use it

| You want to… | Use | What happens |
|---|---|---|
| Give one task and get an answer | `danavam ask "..."` | The AI uses tools and returns the result. |
| Work back and forth | `danavam chat` | The conversation and browser stay open between messages. |
| Work in a browser with Claude Code | `danavam center` → **Chat** | The installed Claude Code CLI works in the folder you pick. |
| Keep using Claude Code, but with another model | `claude danavam` | Claude Code runs through Danavam; normal `claude` is untouched. |
| Hand over a whole change | `danavam task run "..."` | A team plans, codes, tests, reviews and reports. |

Most people start with `danavam ask`, then try `danavam chat`, then use `claude danavam` for everyday coding.

---

## Quick start (2 minutes)

**1. Install** (once):

```bash
# From GitHub (available now)
npm install -g github:hemant-rao/danavam

# From npm (after the first public release)
npm install -g danavam
```

Both commands install the same `1.4.0` build.

**2. Set up** (once — one command does everything):

```bash
danavam setup
```

It asks for your provider and API key. NVIDIA NIM, Groq, Google AI Studio, and Cloudflare Workers AI are free: get a key at [build.nvidia.com](https://build.nvidia.com/settings/api-keys), [console.groq.com](https://console.groq.com/keys), [aistudio.google.com](https://aistudio.google.com/apikey), or [dash.cloudflare.com](https://dash.cloudflare.com/profile/api-tokens). When the key page opens, sign in, create a key and press **Copy**. Danavam reads it from your clipboard and saves it, so you do not paste anything. Then it automatically:

1. checks your system,
2. verifies the key with the provider,
3. downloads the browser engine (Chromium) for browser automation,
4. configures Claude Code's **Danavam mode** (`claude danavam`) and starts the local proxy — plain `claude` stays untouched,
5. offers to start the proxy automatically at login (optional),
6. runs a live self-test of every feature.

Everything is saved. You never have to set up again — not even after a reboot if you enabled autostart.

**3. Use it:**

```bash
danavam ask "open https://example.com and tell me the main heading"
danavam chat              # interactive session: give tasks one after another
claude danavam            # Claude Code through Danavam (your normal `claude` is untouched)
danavam jarvis studio --listen   # talk to Jarvis: its own window, microphone already on
```

`claude danavam` needs Claude Code itself. Install it on any OS with
`npm install -g @anthropic-ai/claude-code` (macOS/Linux also:
`curl -fsSL https://claude.ai/install.sh | bash`; Windows also:
`irm https://claude.ai/install.ps1 | iex`). If you install it **after**
`danavam setup`, run `danavam claude install` once and open a new terminal —
[details](#installing-claude-code).

That's it. Everything below is optional.

> **Not sure something works?** Run `danavam doctor` — it checks everything and prints the exact command to fix each problem.

---

## Your first 10 minutes

Follow this once. It teaches you the whole product.

| Minute | Do this | What you learn |
|---|---|---|
| 0–2 | Install Danavam (see above), then `danavam setup` | Install, key, browser and proxy |
| 2–4 | `danavam ask "open https://example.com and tell me the heading"` | One task plus the browser tool |
| 4–6 | `danavam chat`, then ask two follow-up questions | Conversation and shared browser |
| 6–8 | `claude danavam`, then ask it to explain a file | Claude Code through another provider |
| 8–10 | `danavam doctor` and `danavam status` | Check your setup at any time |

After that, pick the section you need from [Contents](#contents). You do not have to read the whole README.

---

## Words you will see

| Word | Plain meaning |
|---|---|
| **Provider** | The company or program that runs the AI model (NVIDIA, Groq, OpenAI…). |
| **Model** | The specific AI brain, such as `openai/gpt-oss-120b`. |
| **API key** | The password-like string that lets you use a provider. Keep it secret. |
| **Proxy** | A small local server on `127.0.0.1:8083` that translates requests. |
| **Tool** | An action the AI can ask Danavam to do: open a page, click, read a file, run a command. |
| **Session** | One conversation with its own browser and background commands. |
| **Workspace** | The folder the AI is allowed to touch. Default: the folder where you run the command. |
| **Approval** | A question Danavam asks before a risky action (delete, push, deploy…). |
| **Task** | A full autonomous job with a plan, code changes, tests and a report. |
| **Agent** | One role inside a task: planner, developer, reviewer… |
| **Command Center** | A local dashboard at `http://127.0.0.1:7861` for tasks and approvals. |
| **Schedule** | A task that runs later or repeatedly (cron, interval, file change, git commit, webhook). |

---

## Choose your path

| I want to… | Go to |
|---|---|
| Understand what Danavam can do | [What's in 1.4.0](#whats-in-140) |
| Give the AI one task | [Ask the AI to do things](#ask-the-ai-to-do-things-danavam-ask) |
| Work interactively | [Work interactively](#work-interactively-danavam-chat) |
| Use Claude Code with a free model | [Claude Code modes](#claude-code-normal-mode-vs-danavam-mode) |
| Use Aider, Cursor or Continue | [Other tools](#other-tools-aider-cursor-continue) |
| Copy a ready-made example | [Common recipes](#common-recipes) |
| Hand over a whole change | [Autonomous engineering tasks](#autonomous-engineering-tasks) |
| See every command | [Command reference](#command-reference) |
| Fix a problem | [Troubleshooting](#troubleshooting) |
| Build on the code | [For developers](#for-developers) |

---

## What's in 1.4.0

Everything below ships in `1.4.0`. [CHANGELOG.md](./CHANGELOG.md) lists what changed
since `1.3.0`: optional Freefall desktop automation, Jarvis Studio's voice and
`jarvis.code`, the Command Center Desktop tab, `danavam models --check`, and the
fix that stopped Jarvis claiming it had no browser while the browser worked.

| Area | What you get |
|---|---|
| **One-command setup** | System check, key verification, Chromium, Claude Code mode, proxy, optional autostart and a self-test. |
| **Providers** | NVIDIA NIM, Groq, Google AI Studio, Cloudflare Workers AI (free tiers), OpenAI, OpenRouter, Anthropic and local Ollama. |
| **Everyday AI** | `danavam ask` for one task, `danavam chat` for a session with live command hints. |
| **Free-model manager** | `danavam free` shows every free model, its limits and what is left; usage warnings and an automatic waterfall keep work going. |
| **Large code** | Model-aware context windows, tool-schema counting, automatic compaction and a retry when a prompt is too long. |
| **Claude Code** | `claude danavam` uses any provider on macOS, Linux and Windows; normal `claude` is never changed. `danavam claude install` writes the wrapper again when Claude Code is installed after Danavam. |
| **Other tools** | Aider, Cursor and Continue. |
| **26 built-in tools** | Browser, shell, files, screenshots, forms, scraping and background processes. With the optional Freefall add-on (`danavam freefall install`), 5 more desktop tools (`desktop.observe`, `desktop.act`, `desktop.task`, `desktop.stop`, `desktop.status`) bring the total to 31 on Windows. |
| **Autonomous tasks** | 12 agents discover, plan, implement, validate, browser-test, review and report. |
| **Approvals** | Deletes, pushes, publishes, deploys, database resets, credential writes and payments ask first. |
| **Command Center** | Local dashboard for tasks, approvals and schedules. |
| **Jarvis Studio** | Voice + chat assistant with the same free models and real tools, live tool cards with duration, copy buttons and arguments that survive a reload, a 7-day usage trend, approvals, a workspace-widening confirmation, memory and wake-word listening. |
| **Schedules** | Cron, interval, file-watch, git and webhook triggers. |
| **Learning** | `danavam improve` turns real use into lessons. |
| **Honest reporting** | `danavam doctor` and `danavam claude status` name Claude Code and the `claude danavam` wrapper separately, print the install command for this OS, and say when a shell (fish, nushell, csh) cannot load the wrapper. |
| **Safety** | Loopback-only proxy, token, file sandbox, command guard, two-step deletes, an SSRF guard that resolves names before opening them, and no telemetry. |

### New in 1.4.0

[CHANGELOG.md](./CHANGELOG.md) has the full list under `[1.4.0]`.

| Area | What you get |
|---|---|
| **Jarvis keeps listening** | The microphone stays open for the whole turn. Say **“stop”** (or “ruko”, “chup”, “band karo”, “cancel”, “bas”) to stop the voice and the running turn; ask something new while Jarvis is talking and it stops mid-sentence and answers (barge-in); ask while it is still working and the question is held and sent when the turn ends. Jarvis's own voice coming back through the speakers is ignored. |
| **Natural voices** | Replies are spoken with Microsoft Edge's neural voices (about 100 languages) through the new `GET /jarvis/voices` and `POST /jarvis/tts`, with the browser's own voices as the offline fallback. A failed Edge synthesis is retried once, and the page says why when it falls back. |
| **Asks what to call you** | On first start Jarvis asks what to call you once, keeps the name in `~/.danavam/jarvis/profile.json`, and uses it when speaking and addressing you. Change it in **Settings → What Jarvis calls you**. |
| **Speaks while it writes** | The answer is cut into sentences and spoken as it arrives, so the voice starts about a second after the model does instead of after the whole answer. The audio for the next sentence is fetched while the current one is playing. If the model pauses mid-sentence for 2.5 seconds, the words received so far are spoken so the screen never sits silent; a tiny fragment, an open code block or a word cut in half waits for more. |
| **Reads words, not punctuation** | What is spoken is cleaned first: markdown, code blocks, URLs, file paths, `--flags`, table pipes and emoji never reach the voice, `92%` is read as “92 percent” and `770/770` as “770 out of 770”, while a version number such as `1.3.0` keeps its dots. The text on screen is untouched. |
| **Sound that is blocked says so** | Chrome plays nothing until the window has had one click. Jarvis keeps the words, shows a speaker button that says them, and tells you why — instead of staying silent. |
| **Coding by voice** | Ask out loud for real project work and Jarvis hands the whole job to Claude Code in the working folder with the new `jarvis.code` tool: it plans, writes files, runs commands and tests, and reports back. It asks for approval first, `ask` mode turns every Claude Code permission prompt into an approval card you can answer by voice, and it continues the same Claude conversation on your next request. |
| **Your language** | **Settings → Spoken language** defaults to *Match the answer*: a Hindi reply gets a Hindi voice, a Tamil reply a Tamil voice. Hinglish stays in an Indian-English voice. |
| **Always-listening window** | `danavam jarvis studio --listen` opens the Studio in its own Chrome/Edge window with hands-free already on and the screen kept awake. |
| **Busy port is not an error** | `danavam jarvis studio` takes the next free port and prints the one it really used. |
| **Old code never surprises you** | The startup banner and sidebar tooltip show the build time, and an open page warns when Studio server code changed (restart) or a page asset changed (reload with one button). |
| **Desktop tools in Claude Code** | With the Freefall add-on, the five `desktop.*` tools reach `claude danavam` and the Chat tab's MCP bridge **only in Full access**, and every automatic approval is audited. |
| **Desktop panel in Command Center** | The new **Desktop** tab starts Freefall desktop tasks, shows the live screen and step feed, asks for mid-task approvals with **Approve** / **Refuse**, and has a **Stop** button. See [Desktop tab (Freefall)](#desktop-tab-freefall). |

Start it with `danavam jarvis studio` (page) or `danavam jarvis studio --listen`
(its own window, microphone on). Details: [Jarvis Studio](#jarvis-studio-voice--chat--real-tools).

---

## Contents

- [Start here](#start-here-what-problem-does-danavam-solve)
- [The main ways to use it](#the-main-ways-to-use-it)
- [Quick start](#quick-start-2-minutes)
- [Your first 10 minutes](#your-first-10-minutes)
- [Words you will see](#words-you-will-see)
- [Choose your path](#choose-your-path)
- [What's in 1.4.0](#whats-in-140)
- [Everyday use](#everyday-use)
  - [Ask the AI to do things](#ask-the-ai-to-do-things-danavam-ask)
  - [Work interactively](#work-interactively-danavam-chat)
  - [Claude Code: normal mode vs Danavam mode](#claude-code-normal-mode-vs-danavam-mode)
  - [Change provider or model](#change-provider-or-model)
  - [Other tools: Aider, Cursor, Continue](#other-tools-aider-cursor-continue)
- [Common recipes](#common-recipes)
- [Autonomous engineering tasks](#autonomous-engineering-tasks)
  - [Learning from real use](#learning-from-real-use-danavam-improve)
  - [Approvals](#approvals)
  - [Command Center](#command-center)
    - [Chat tab (real Claude Code in the browser)](#chat-tab-real-claude-code-in-the-browser)
    - [Desktop tab (Freefall)](#desktop-tab-freefall)
  - [Browser QA on its own](#browser-qa-on-its-own)
  - [Schedules](#schedules)
- [Command reference](#command-reference)
  - [Jarvis Studio: voice + chat + real tools](#jarvis-studio-voice--chat--real-tools)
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
- [Build on Danavam](#build-on-danavam--contributions-welcome)
- [Support, sponsor, author and license](#support-this-project)

---

## Everyday use

### Ask the AI to do things (`danavam ask`)

`danavam ask` sends a task to your AI. The AI can use **26 built-in tools** (31 with Freefall's desktop tools) — a real browser, the shell and file tools — and Danavam runs them for it. Files and commands stay inside the **current folder** (or the one you pass with `-d`).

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

Danavam works like Claude Code: the work happens in the background and you see only what matters — one line per step as it happens, then the answer:

```text
⏺ I'll open the page and read its heading.

⏺ browser.navigate(https://example.com)
  ⎿  Example Domain · 200 · https://example.com/ (1.2s)

⏺ browser.extract(h1)
  ⎿  Example Domain (40ms)

⏺ The main heading is "Example Domain".

✔ Done in 6.3s · nvidia/nemotron-… · 2 tool calls
```

- The **browser is visible** on a desktop, so you can watch the AI work live (Danavam's orange frame and pointer show what it is doing).
- When the answer is ready, **everything the task opened is closed**: the browser (after `--close-delay`, default 3 s), every program or window a command started, and any background command. `--keep-open` leaves them running.
- **Ctrl+C** cancels the task and closes all of it at once.

### Work interactively (`danavam chat`)

`danavam chat` is a session like Claude Code: type a task, watch the steps, then type the next one. The AI remembers the conversation and the browser stays open between messages, so follow-ups such as "now click Pricing" work on the same page.

```text
$ danavam chat
Danavam chat · nvidia/nemotron-… · C:\Users\you\project
❯ open https://example.com
⏺ browser.navigate(https://example.com)
  ⎿  Example Domain · 200 · https://example.com/ (1.2s)
⏺ The page "Example Domain" is open.
❯ what does its link point to?
```

| Key / command | What it does |
|---|---|
| `Ctrl+C` | Stops the task that is running (the command it runs is stopped); the chat goes on |
| `Ctrl+P` | Pauses or resumes the running task at the next safe step (see below) |
| `/model [id]` | Show or change the model without leaving the chat |
| `/provider [id]` | Show or change the provider (a saved key is required) |
| `/effort [low\|medium\|high]` | How hard the model works: answer length and checking |
| `/usage` or `/free` | Free models, today's limits and what is left |
| `/tips` | Show every hint again |
| `/context` | Show context window usage, compaction count, and strategy |
| `/compact [type]` | Manually compact context: `smart`, `summarize`, `mask`, `trim`, `keep` |
| `/close` | Closes the browser and background commands; the conversation continues |
| `/clear` | New conversation; closes the browser and background commands |
| `/help` | Lists the commands and the current settings |
| `/exit`, `Ctrl+D`, `Ctrl+C` twice | Quits and closes everything the chat opened |

A small hint bar fades in above the input and explains the command you are typing. It is drawn by Danavam, so it works with every model and provider. Claude Code, opencode and Aider draw their own full-screen input, so Danavam prints the same tips when they start; `danavam tips` prints the full list at any time.

`danavam chat` takes the same `-d`, `-m`, `-p`, `--no-tools`, `--turns`, `--max-tokens` and `--system` options as `danavam ask`, plus `--effort low|medium|high`. Add `--close-when-done` to close the browser after every answer instead of keeping it open for follow-ups.

**Pause and resume.** Press `Ctrl+P` while a task is running. Danavam finishes the current model answer, then waits at the next safe point: before a tool runs or before the next model call. A tool that is already running also finishes first. Press `Ctrl+P` again to continue. The request stays open and the same messages are reused, so no tool or model step is repeated and pausing costs no extra tokens. While paused, the run keeps its conversation slot, so other requests wait until you resume. With `--no-tools` there are no tool steps, so the single answer simply finishes. Autonomous tasks have the same idea across restarts: `danavam task pause <id>` and `danavam task resume <id>`.

**Options for both `ask` and `chat`:**

| Option | Meaning |
|---|---|
| `-d, --dir <path>` | Folder the AI may work in (default: current folder) |
| `-m, --model <id>` | Use a different model for this request |
| `-p, --provider <id>` | `nvidia`, `groq`, `openai` or `openrouter` |
| `--no-tools` | Plain chat, no browser/shell |
| `--turns <n>` | Max tool steps, 1–25 (default 12) |
| `--max-tokens <n>` | Max answer length (default 4096) |
| `--effort <level>` | `low`, `medium` or `high` (default `medium`); also changes the answer budget when `--max-tokens` is not set |
| `--system <text>` | Extra instructions |

**`ask` only:**

| Option | Meaning |
|---|---|
| `--keep-open` | Leave the browser and background commands running after the answer |
| `--close-delay <ms>` | How long the browser stays on screen after the answer (default 3000) |
| `--json` | Raw JSON response, without live progress |

**`chat` only:**

| Option | Meaning |
|---|---|
| `--close-when-done` | Close the browser after each answer (a fresh one opens on the next browser task) |

### Claude Code: normal mode vs Danavam mode

Danavam **never takes over** your normal `claude` command. The two modes live side by side:

| Command | What runs |
|---|---|
| `claude` | **Normal Claude Code** — your own login, model, settings and limits |
| `claude danavam` | **Danavam mode** — Claude Code through Danavam (NVIDIA, Groq, OpenAI, OpenRouter…) |
| `claude-danavam` | Same as `claude danavam`, for `cmd.exe` and shells without the PowerShell profile (Windows) |
| `danavam launch claude` | Same as `claude danavam`, in any terminal on any OS |
| `danavam claude install` | Puts the `claude danavam` command back — run it if you installed Claude Code **after** Danavam |
| `danavam claude status` | Shows whether Claude Code and `claude danavam` are both there, and whether plain `claude` is clean |
| `danavam claude off` | Removes Danavam mode and stale redirects; open a new terminal, then confirm with `danavam claude status`. Also clears a non-Claude model left in `~/.claude/settings.json` |

`claude danavam` starts the local proxy only when its health check is not `ok`; if the proxy is already running it starts Claude Code directly.

### Installing Claude Code

Danavam does not install Claude Code. Install it yourself, on any OS:

| OS | Command |
|---|---|
| macOS | `npm install -g @anthropic-ai/claude-code`  ·  or `curl -fsSL https://claude.ai/install.sh \| bash` |
| Linux | `npm install -g @anthropic-ai/claude-code`  ·  or `curl -fsSL https://claude.ai/install.sh \| bash` |
| Windows (PowerShell) | `npm install -g @anthropic-ai/claude-code`  ·  or `irm https://claude.ai/install.ps1 \| iex` |

Check it with `claude --version`. The npm way needs Node.js 18+ (Danavam needs 22.13+ anyway).

**Order does not matter.** If you installed Claude Code *after* `danavam setup`, run:

```bash
danavam claude install    # writes the `claude danavam` command
```

Then open a new terminal. `danavam claude status` and `danavam doctor` both report it when the command is missing.

### Where `claude danavam` lives

Setup writes a small wrapper so `claude danavam` works as a normal command:

| OS | File | Reload without a new terminal |
|---|---|---|
| Windows | PowerShell profile (`$PROFILE.CurrentUserAllHosts`), plus a `claude-danavam.cmd` shim | `. $PROFILE.CurrentUserAllHosts` |
| macOS | `~/.zshrc` (and `~/.bashrc` / `~/.bash_profile` if you have them) | `source ~/.zshrc` |
| Linux | `~/.bashrc` (and `~/.zshrc` / `~/.bash_profile` if you have them) | `source ~/.bashrc` |

If your shell is **fish, nushell, csh or tcsh**, it never loads a zsh/bash function, so `claude danavam` will not exist there. `danavam claude status` and `danavam doctor` say so, and `danavam launch claude` starts Danavam mode in any shell.

The wrapper only intercepts `claude danavam`; every other `claude` command goes straight to Claude Code. If you already have your own `claude` function or alias, Danavam leaves it alone and tells you to use `danavam launch claude` instead. `danavam uninstall` removes the wrapper; `danavam claude off` keeps it, because its normal branch is what protects plain `claude` from stale variables.

**Hard rule: plain `claude` must never call the Danavam proxy.** If it does, Claude Code can show a Claude model name while the request is answered by NVIDIA, Groq, OpenAI or OpenRouter. That is a configuration bug, not "normal Claude". Check it with:

```bash
danavam claude status     # must say: Normal (Anthropic): ACTIVE
danavam doctor            # "Normal Claude env" must be clean
```

Danavam writes proxy variables **only** to `~/.danavam/claude-settings.json`, which is passed with `--settings` to `claude danavam`. It never writes `ANTHROPIC_BASE_URL`, `ANTHROPIC_AUTH_TOKEN`, `ANTHROPIC_API_KEY` or a non-Claude `ANTHROPIC_MODEL` to `~/.claude/settings.json`, your PowerShell profile, or Windows user/machine environment variables.

`danavam claude off` removes them from `~/.claude/settings.json` and the Windows **user** environment, and refreshes the wrapper so the current terminal also ignores stale values. Shell-profile lines and machine-scope variables are outside Danavam's control: `danavam claude status` and `danavam doctor` report them; remove profile lines by hand and machine-scope variables as an administrator.

Danavam mode stores its settings in `~/.danavam/claude-settings.json` and its browser bridge in `~/.danavam/browser-mcp.json`; your `~/.claude/settings.json` is not modified. In Danavam mode, MCP tools load upfront (`ENABLE_TOOL_SEARCH=false`) so non-Claude models can call them, and the local `browse` and `danavam-browser` tools are pre-approved. `claude danavam` also gets Danavam's browser tools, so a live browser test opens a visible Chrome/Edge window without a separate activation step. With an Anthropic model, sessions keep Claude's own permission default (auto mode on new Claude Code versions). With other providers they start in `acceptEdits`.

To stop Claude permission prompts in Danavam mode:

```bash
danavam claude auto          # on (Anthropic: auto mode, other providers: bypassPermissions)
danavam claude auto status   # show the current choice
danavam claude auto off      # ask again
```

Start a new `claude danavam` session after changing it. In PowerShell, open a new terminal once so the `claude danavam` wrapper reloads. `danavam claude auto` also refreshes the wrapper and `~/.danavam/browser-mcp.json`; after upgrading Danavam, run it once so an existing `claude danavam` setup gets the browser tools. `bypassPermissions` means Claude runs tools without asking, so use it only in a project you trust. claude.ai connectors (Google Drive, Claude Docs) need normal `claude`.

<details>
<summary><b>Want normal Claude back?</b> (exact steps)</summary>

1. Exit the session: `/exit` (or `Ctrl+C` twice).
2. Run `danavam claude off`. This removes:
   - Danavam proxy variables from `~/.claude/settings.json`,
   - stale `ANTHROPIC_BASE_URL`, `ANTHROPIC_AUTH_TOKEN` and `ANTHROPIC_API_KEY` from the Windows user environment,
   - a non-Claude model left in `~/.claude/settings.json`,
   - and refreshes the `claude` wrapper.
3. Open a **new terminal** and run `claude`.
4. Confirm: `danavam claude status` says `Normal (Anthropic): ACTIVE`, and `echo $env:ANTHROPIC_BASE_URL` prints nothing.
5. If Claude says your login expired: `claude auth login` (that is Claude's own login, not Danavam).

If `claude` *still* goes through Danavam, an old variable survives somewhere outside Danavam's control. Check, in order:

| Where | Check (PowerShell) | Fix |
|---|---|---|
| Current terminal | `$env:ANTHROPIC_BASE_URL` | `Remove-Item Env:ANTHROPIC_BASE_URL, Env:ANTHROPIC_AUTH_TOKEN, Env:ANTHROPIC_API_KEY, Env:ANTHROPIC_MODEL -ErrorAction SilentlyContinue` |
| Shell profile | `Select-String -Path $PROFILE.CurrentUserAllHosts -Pattern 'ANTHROPIC_\|8083'` | delete lines you added yourself (Danavam's own block is safe) |
| User env vars | `danavam claude status` | `danavam claude off` (automatic) |
| Machine env vars | `danavam claude status` | remove them as administrator, then open a new terminal |

macOS/Linux: `unset ANTHROPIC_BASE_URL ANTHROPIC_AUTH_TOKEN ANTHROPIC_API_KEY ANTHROPIC_MODEL` and check `~/.bashrc` / `~/.zshrc`. Then close all terminals.

Inside a session, `/status` shows the API endpoint: `127.0.0.1:8083` means Danavam mode. `/model` only switches models *within* a mode.

**Do not "fix" this by setting `ANTHROPIC_MODEL=claude-opus-5`.** That only changes the name Claude Code displays. If `ANTHROPIC_BASE_URL` still points at `127.0.0.1:8083`, the request still goes to NVIDIA/Groq/OpenAI. Remove the base URL and token instead (step 2 above).

`danavam claude off` keeps a real Claude model such as `ANTHROPIC_MODEL=claude-opus-5`; that is a model choice, not a redirect. Remove it yourself only if you want Claude Code's own default model.
</details>

### Change provider or model

```bash
danavam models                                  # models your key can use (* = current)
danavam models --search kimi                    # filter
danavam models --check                          # ask each one for a token: which really work?
danavam claude nvidia -m moonshotai/kimi-k3.1-pro   # switch model, keep the saved key
danavam claude openrouter                       # switch provider (asks for the key once)
danavam claude groq                             # free Groq
danavam claude google                           # free Google AI Studio
danavam claude cloudflare                       # free Cloudflare Workers AI
danavam claude anthropic                        # your own Anthropic key, no proxy needed
```

Saved keys are reused automatically — you only type a key the first time. To keep keys out of your shell history, don't pass them as arguments; Danavam asks with a hidden prompt, or reads `DANAVAM_API_KEY`, or stdin: `danavam claude nvidia - < key.txt`.

| Provider | Cost | Default model | Key prefix | Get a key |
|---|---|---|---|---|
| **NVIDIA NIM** | free tier | `nvidia/nemotron-3.5-lightning-30b-a3b` | `nvapi-` | [build.nvidia.com](https://build.nvidia.com/settings/api-keys) |
| **Groq** | free tier | `openai/gpt-oss-120b` | `gsk_` | [console.groq.com](https://console.groq.com/keys) |
| **Google AI Studio** | free tier | `gemini-1.5-flash` | `AIza...` | [aistudio.google.com](https://aistudio.google.com/apikey) |
| **Cloudflare Workers AI** | free tier | `@cf/meta/llama-3.1-8b-instruct` | `CF_API_TOKEN` | [dash.cloudflare.com](https://dash.cloudflare.com/profile/api-tokens) |
| **OpenAI** | paid | `gpt-4o` | `sk-` | [platform.openai.com](https://platform.openai.com/api-keys) |
| **OpenRouter** | paid / some free models | `openai/gpt-4o` | `sk-or-` | [openrouter.ai](https://openrouter.ai/keys) |
| **Anthropic** | paid | `claude-sonnet-5-5` | `sk-ant-` | [console.anthropic.com](https://console.anthropic.com/settings/keys) |
| **Ollama** | free, local | `llama3.1` | none | [ollama.com](https://ollama.com) |

Provider catalogs change often — `danavam models` always shows what your key can use right now, and `danavam models --check` proves it by asking each one for a token.

### Free models, limits and the waterfall

Free tiers have daily limits, and providers change them without notice. Danavam keeps a local list and a local counter so the limit is never a surprise:

```bash
danavam free                  # free models, context size, limits, used today, what is left
danavam usage                 # same command
danavam free --json           # for scripts
```

Every answer also prints a short reminder once a provider is more than 50% used, for example `Groq: 60% used · 400 requests left`. The proxy warns at 50%, 60%, 70%, 80%, 90% and 95%, and shows that warning inside the answer for Claude Code and opencode too. **These warnings are Danavam's local estimates, not provider messages.** Turn them off in `limits.json` if they are noisy:

```json
{
  "nvidia": { "warn": false }
}
```

| Free provider | Default daily limit (safe default) | Example free models |
|---|---|---|
| **Groq** | 1,000 requests/day, 30 RPM, 200K tokens/day | `openai/gpt-oss-120b`, `openai/gpt-oss-20b`, `qwen/qwen3-27b` |
| **Google AI Studio** | 1,500+ req/day (Gemma), 200–500+ req/day (Gemini Flash/Flash-Lite) | `gemma-2-9b-it`, `gemini-1.5-flash`, `gemini-1.5-flash-8b` |
| **Cloudflare Workers AI** | ~500–1,000+ req/day (10,000 Neurons/day) | `@cf/meta/llama-3.1-8b-instruct`, `@cf/qwen/qwen2-7b-instruct` |
| **NVIDIA NIM** | 40 RPM (no daily cap) | `nvidia/nemotron-3.5-lightning-30b-a3b`, `nvidia/nemotron-3.5-super-vl-120b-a12b`, `qwen/qwen4-35b-a3b` |
| **OpenRouter** | 50 req/day (`:free` models) → **1,000 req/day after $10 top-up** | `meta-llama/llama-3.3-70b-instruct:free`, `google/gemma-2-9b-it:free` |
| **Ollama (local)** | no daily limit | `qwen2.5-coder`, `llama3.1`, `nemotron-mini` |

When a free limit is used up, or a model cannot answer (not available for your key, no tool support), the proxy tries the next free model in this order:

```text
NVIDIA Nemotron → Groq GPT-OSS 120B → Google AI Studio → Cloudflare Workers AI → OpenRouter Llama 3.3 free → Ollama (local)
```

The switch is printed as `↪ Switched to …` in `danavam ask` and `danavam chat`, and the answer comes from the new model. Your conversation stays the same. If you want one provider only, set `DANAVAM_WATERFALL=off` before starting the proxy.

#### When a free model does not answer for *your* key

A model can be listed as free on the provider's portal and still refuse your
key, or answer minutes late. This is normal on NVIDIA's free trial endpoint and
it is **not** a Danavam bug:

| What you see | What it means | What to do |
|---|---|---|
| HTTP 404, `Function '<uuid>': Not found for account '<id>'` | NVIDIA has not granted your organization the **Public API Endpoints** entitlement for that model. It is not the model id, the URL or Danavam: the model is listed by `GET /v1/models` for the same key, and other NVIDIA accounts call it fine. Which models it hits is decided per account - on [NVIDIA's forums](https://forums.developer.nvidia.com/c/accounts/) one user had 54 of 84 models refused while `nemotron-3-ultra-550b-a55b` worked for them. | Run `danavam models --check` and use a model that passed. To chase the entitlement: regenerate the key at [build.nvidia.com/settings/api-keys](https://build.nvidia.com/settings/api-keys), confirm the key's organization at [org.ngc.nvidia.com](https://org.ngc.nvidia.com), then ask NVIDIA to enable **Public API Endpoints** for your org (help@build.nvidia.com, or the Access/Accounts board on the developer forums). Only NVIDIA can grant it. |
| HTTP 410, `end of life` | The provider has retired the model for good. | Pick another model; Danavam no longer offers retired ones. |
| Nothing at all, then a fallback | The free tier queued your request behind other users. Danavam waits `DANAVAM_UPSTREAM_FIRST_BYTE_MS` (3 minutes) and then tries the next model. | Use one of the fast models, or raise the limit. |

**Find out in one command which models *your* key can use:**

```bash
danavam models --check                      # every model on the list, one token each
danavam models --check --search nemotron    # only the ones you care about
danavam models --check --timeout 10         # give up on a slow model after 10s
```

It asks each model Danavam offers for that provider for a single token with
your own saved key, and prints `OK` or `NO` with the time it took, the reason,
and the fix. This is the only check that tells the truth, because "free on the
portal" and "free for this account" are different things. `--timeout` is
seconds per model (default 30, range 5-300). It needs a saved key and does not
start the proxy.

`danavam doctor --online` also checks the model you actually chose, not just
the key: a valid key with an unusable model used to pass every check while
every request quietly fell back to another model. Danavam keeps such models
listed (they work on other accounts) and warns instead of hiding them; the
warning and its fix live in `MODEL_NOTES` in `lib/free-models.js`. The setup
wizard marks a model with a known catch in the picker, so you are told before
you choose it, and the proxy writes the explanation and its fix to the log the
first time it falls back past such a model instead of recovering in silence.

The NVIDIA models in `lib/free-models.js` are ordered by how fast the free
endpoint actually answered when they were last checked live, and each carries
a `verified` note saying what that check saw.

### Pro tips for "near-unlimited" free usage

**OpenRouter $10 top-up trick:** On OpenRouter, `:free` models default to 50 requests/day. A one-time $10 credit purchase (you don't need to spend it) raises the limit to **1,000 requests/day** for all `:free` models. This is the single highest-leverage step for free-tier users.

**LiteLLM / OpenRouter Auto-Router fallback:** Instead of relying on one provider, add multiple free API keys (Groq, Google AI Studio, Cloudflare, GitHub Models) to **LiteLLM** (open-source) or use **OpenRouter's Auto-Router**. When one provider hits its limit, requests automatically fail over to the next — giving you **2,500–3,000+ free requests/day** with zero downtime.

> **Note:** Cerebras replaced its always-free 1M token/day plan with a $5/30-day trial (card required). The providers above are better options for a fully free tier.

**Provider health / circuit breaker:** models that fail repeatedly (404, 429, 500, "model not usable") are put on a short cooldown so the next request skips them and goes straight to a working model. This is automatic and never blocks a provider permanently — the model is tried again after the cooldown. Disable with `DANAVAM_HEALTH=off`.

**Better token accounting (C006-C007):** When a provider doesn't return usage, Danavam now counts the system prompt, all messages, and tool schemas locally for a more accurate daily ledger. A per-request budget guard warns if a single call would use most of your remaining daily tokens.

**Smarter context management (C008-C012):** Old large tool results are only pruned after crossing the 70% warning threshold. Compaction uses a single clear message with before/after token counts. Token estimates are cached per message. The system prompt and the newest user turn are always preserved, even at 95% full.

**Smarter tool results (C013-C019):** Tool results are capped at 30K chars with a clear truncation marker and hint on how to get the rest (offset/limit for files, re-run with specific command for exec). Duplicate identical calls are marked, but they always run again so the result reflects the current workspace. Per-tool timeout (default 60s) returns a clear error instead of hanging. `system.read` returns line-numbered previews with `offset`/`limit` hints. `system.exec` keeps the tail where errors live. Browser tabs are reused automatically.

Usage is counted on this computer in `~/.danavam/usage.json` and resets at local midnight. Change the numbers in `~/.danavam/limits.json` if your account has different limits:

```json
{
  "groq": { "requestsPerDay": 1000 },
  "groq:openai/gpt-oss-120b": { "requestsPerDay": 1000, "tokensPerDay": 200000 },
  "google": { "requestsPerDay": 1500 },
  "google:gemini-1.5-flash": { "requestsPerDay": 500 },
  "cloudflare": { "neuronsPerDay": 10000 },
  "nvidia": { "requestsPerMinute": 40 },
  "openrouter": { "requestsPerDay": 50 },
  "openrouter:paid": { "requestsPerDay": 1000 }
}
```

### Other tools: Aider, Cursor, Continue

| Tool | Providers | How Danavam connects it |
|---|---|---|
| **Claude Code** | NVIDIA, Groq, Google AI Studio, Cloudflare, OpenAI, OpenRouter, Anthropic | `claude danavam` profile + local proxy |
| **Aider** | Anthropic, Groq, Google AI Studio, Cloudflare, OpenAI, OpenRouter | `danavam launch aider` passes key + model as env vars; Aider's config files are not touched |
| **Cursor** | Anthropic, OpenAI | prints the exact steps for Cursor's Settings → Models screen |
| **Continue** | Anthropic, Groq, Google AI Studio, Cloudflare, OpenAI, Ollama | prints the exact `config.yaml` snippet to paste |

```bash
danavam aider openrouter          # then: danavam launch aider
danavam aider groq                # free Groq key; Aider starts with groq/...
danavam aider google              # free Google AI Studio key
danavam aider cloudflare          # free Cloudflare Workers AI key
danavam cursor openai             # prints the Cursor steps
danavam continue ollama           # prints the Continue snippet (no key needed)
danavam continue google           # free Google AI Studio key
danavam continue cloudflare       # free Cloudflare Workers AI key
danavam setup --tool aider        # or use the full one-command setup
```

---

## Common recipes

Copy the recipe closest to your job. Replace the quoted text with your own. Start in the folder you want the AI to work in, and use git so you can review every change.

### Understand an unfamiliar project

```bash
danavam ask -d ./my-app "read the README and package.json, then explain the project structure in simple words"
```

### Fix a bug or a failing test

```bash
danavam task run "fix the failing test in src/auth.test.js" -d ./my-app
```

The task team finds the cause, changes the code, runs the project's own tests and reports what it did. Nothing is marked fixed unless the tests pass.

### Add a feature with tests

```bash
danavam task run "add a multiply(a, b) helper with tests and documentation" -d ./my-app
```

### Read or scrape a web page

```bash
danavam ask "open https://news.ycombinator.com and list the top 5 titles with their links"
```

### Fill a form (without submitting)

```bash
danavam ask "open https://example.com/signup, fill the name and email fields, and stop before clicking Submit"
```

### Check a website on a phone screen

```bash
danavam qa ./my-site
```

This starts the site, checks every discovered route at desktop and mobile sizes, records console and network errors, and saves screenshots. It does not change any files.

### Use a free model inside Claude Code

```bash
danavam claude groq          # one time; reuses your saved Groq key
claude danavam               # start Claude Code through Danavam
```

Your normal `claude` command still uses your own Anthropic login. `danavam claude off` removes Danavam mode at any time.

### Run the same job every night

```bash
danavam schedule add --name nightly --cron "0 2 * * *" --objective "run the tests and fix failures" -d ./my-app
danavam schedule enable nightly
danavam center               # keep this running so schedules can fire
```

### Hand over a bigger change

```bash
danavam task run "add a /health endpoint with tests" -d ./my-app --detach
danavam task logs <id> -f
danavam task report <id>
```

`--detach` runs the task in the background. The Command Center (`danavam center`) shows the same progress in a browser.

---

## Autonomous engineering tasks

`danavam task run` hands a whole change to a team of AI agents that plan it, implement it, run the project's own checks, test it in a real browser, review it and report back with evidence. Everything runs on your machine; the only network traffic is to the model provider you chose.

```bash
# Fully autonomous: research → plan → build → verify → repeat until 100%
danavam autopilot "build a blog with markdown posts and search"
danavam autopilot "REST API for todos with JWT auth" -d ./my-api --auto-approve
danavam autopilot "React dashboard with charts" --effort high --max-cycles 15

# Single autonomous task (one plan → build → verify cycle)
danavam task run "add a multiply() helper with tests" -d ./my-app
danavam task run "fix the failing tests" --effort low
danavam task run "add a /health endpoint" --detach      # background; follow with: danavam task logs <id> -f
danavam task run "add a /health endpoint" --auto-approve # approve risky actions automatically (recorded)
danavam task list
danavam task report <id>
```

**All `task run` options:**

| Option | Meaning |
|---|---|
| `-d, --dir <path>` | Project folder (default: current folder) |
| `-p, --provider <id>` | `nvidia`, `groq`, `openai`, `openrouter`, `ollama` or `anthropic` |
| `-m, --model <id>` | Model for every agent |
| `--model-for <agent=provider:model>` | Different model for one agent (repeatable) |
| `--vision-model <provider:model>` | Model for screenshot review (must accept images) |
| `--effort <level>` | `low`, `medium` or `high` (more agents and reviews at higher effort; default `medium`) |
| `--approve-plan` | Wait for your OK before any file changes |
| `--allow <categories...>` | Pre-approve categories for this task only |
| `--auto-approve` | Approve every risky action automatically (each approval is recorded) |
| `--unattended` | Refuse every action that needs approval |
| `--detach` | Run in the background; follow with `danavam task logs <id> -f` |
| `--no-browser` / `--browser` | Skip / require browser QA |
| `--no-vision` | Skip the screenshot review |
| `--no-docs` | Skip the documentation agent |
| `--headed` | Show the QA browser window |
| `--no-fix-preexisting` | Do not try to fix checks that were already failing |
| `--max-minutes <n>` | Time budget (default 60) |
| `--max-tool-calls <n>` | Tool-call budget (default 250) |
| `--max-repairs <n>` | Auto-repair attempts (default 3) |
| `-v, --verbose` | Show the agents' messages |
| `--json` | Print the final result as JSON |

**`danavam autopilot` options (runs until 100% or max cycles)**

| Option | Meaning |
|---|---|
| `-d, --dir <path>` | Project folder (default: current folder) |
| `-p, --provider <id>` | `nvidia`, `groq`, `openai`, `openrouter`, `ollama` or `anthropic` |
| `-m, --model <id>` | Model for every agent |
| `--effort <level>` | `low`, `medium` or `high` (default `high` for autopilot) |
| `--max-cycles <n>` | Maximum research/build cycles (default 10) |
| `--max-minutes <n>` | Time budget per cycle (default 60) |
| `--auto-approve` | Approve every risky action automatically (each approval is recorded) |
| `--no-browser` | Skip browser QA |
| `--headed` | Show the QA browser window |
| `-v, --verbose` | Show the agents' messages |
| `--json` | Print the final result as JSON |

**What autopilot does (repeats until 100%):**

1. **RESEARCH** — searches the web for similar projects, best practices, API specs, and writes `REQUIREMENTS.md` with structured, testable requirements.
2. **PLAN** — creates an implementation plan with acceptance criteria.
3. **BUILD** — implements, runs the project's tests, browser QA, and parallel reviews (same as `task run`).
4. **EVALUATE** — scores against requirements (0-100%): requirements coverage, test pass rate, browser QA, review findings, acceptance criteria.
5. **REPEAT** — if score < 100%, gaps become the next cycle's objective.

Each cycle is a full task with its own logs, approvals and report. The loop stops when the evaluator scores 100% or `--max-cycles` is reached.

**What a task does**

1. **Discover** the project: languages, frameworks (React, Vue 2/3, Angular, Next.js, Svelte, Express, Nest, Django, Flask, FastAPI, Laravel, WordPress, static sites…), routes, API endpoints, tests, and the lint/typecheck/test/build commands that are **declared in the project** (nothing is invented). `.env` values are never read.
2. **Plan:** analyst → architect (effort medium/high) → planner. The plan has acceptance criteria and steps with a dependency order; `--approve-plan` waits for your OK before any file changes.
3. **Implement** each step with the Developer, Frontend or Backend agent, one writer at a time. Every file is backed up before its first change, and files you had already changed (uncommitted git work) are flagged in the report.
4. **Verify:** run the project's checks before and after the change, separate new failures (regressions) from ones that already existed, and **auto-repair** with the failure output (default 3 attempts; it stops early when the same failure repeats).
5. **Browser QA** for web projects: start the project's own dev server on a free port (or a static server), load the pages, record console errors, failed requests and failing API calls, take desktop and mobile screenshots, and check for horizontal overflow on phones. A screenshot review by a model happens **only** when an image-capable model is configured; otherwise the report says "Visual verification: NOT performed".
6. **Review** in parallel (read-only): code reviewer, security auditor, and performance reviewer at `--effort high`. Blocking findings go back to the developer once; then the checks run again and each reviewer confirms whether its findings are really fixed.
7. **QA verdict:** each acceptance criterion is met or unmet, with evidence. The task is **COMPLETED only when the checks pass and every criterion is met**; otherwise it is FAILED with the reasons. Nothing is reported as passing that did not run.

Results are in `~/.danavam/tasks/<id>/artifacts`: `report.md` / `report.json`, `changes.diff`, `backups/`, validation logs, `browser-qa.json` and screenshots.

**Persistence and recovery.** Every task is a folder under `~/.danavam/tasks` with its state (`QUEUED → PLANNING → RUNNING → VERIFYING → COMPLETED/FAILED`, plus `APPROVAL_REQUIRED`, `PAUSED`, `CANCELLED`, `RECOVERING`), an event journal and a checkpoint per finished step. After a crash or reboot, `danavam task recover` lists interrupted tasks and `danavam task resume <id>` continues from the last checkpoint: finished agents are not asked again, a command that was cut off is **not** run a second time (the agent is told it was interrupted), and programs the task had started are stopped only after their start time confirms they are the same processes.

**Budgets:** `--max-minutes` (60), `--max-tool-calls` (250), `--max-repairs` (3). A task that hits a budget stops as FAILED with the reason.

**Agents** (`danavam agents` lists them with their permissions):

| Agent | May | Used |
|---|---|---|
| Project Analyst, Architect, Planner | read files; read-only commands (analyst) | planning |
| Developer, Frontend Engineer, Backend Engineer | read/write files, run project commands, background processes | implementation and repairs |
| Browser Automation Tester | drive the browser (no file writes, no commands) | user-flow checks (effort medium/high) |
| QA Engineer | read files, read-only commands and the project's checks | acceptance verdict |
| Code Reviewer, Security Auditor, Performance Reviewer | read files, read-only commands | parallel reviews |
| Documentation Writer | write documentation files only (`*.md`, `docs/`) | keeps docs in step |

Read-only commands are a fixed list of inspection commands (`git status/diff/log/show`, `grep`, `ls`, `cat`, `npm ls`, version checks…) with no `;`, `&&`, `|`, redirection or `$(…)`, and no absolute paths, `..` or environment variables, so they stay inside the project. Permissions are enforced by the tool gateway, not just requested in the prompt.

**Models.** `-p nvidia|groq|openai|openrouter|ollama|anthropic` and `-m <model>` for all agents; `--model-for reviewer=openai:gpt-4o` or `~/.danavam/agents.json` (`{ "models": { "reviewer": "openai:gpt-4o" } }`) per agent; `--vision-model openai:gpt-4o` for the screenshot review. Rate limits and server errors are retried with backoff; when a provider fails, the next configured one is tried. Model capabilities (tools, images, context size) come from a built-in table, `~/.danavam/models.json` overrides, and what providers report (a model that rejects tool calls is remembered). Keys are read from the same places as the rest of Danavam and never written to task files.

### Learning from real use (`danavam improve`)

Danavam keeps a local experience journal in `~/.danavam/experience`: tool names, outcomes, durations, browser tab counts and your short feedback. It never stores prompts, page text, file contents or secrets.

```bash
danavam improve                                # what it learned, and suggestions
danavam improve --feedback "too many tabs"     # teach the next run
danavam improve --feedback "clear answer" --rating 5
danavam improve --apply                        # keep the strongest suggestions as lessons
danavam improve --build -d .                   # let the task team implement the top one
danavam improve --auto                         # keep improving weekly, on its own
danavam improve --auto --cron "0 9 * * 5"      # every Friday 09:00
danavam improve --off                          # stop the automatic loop
danavam improve --clear                        # delete the journal
```

| Option | Meaning |
|---|---|
| `--days <n>` | How many days of history to read (default 30) |
| `--feedback <text>` | Record what worked or did not work; it becomes a lesson |
| `--rating <1-5>` | Optional rating for `--feedback` |
| `--apply` | Keep the strongest suggestions as lessons |
| `--build` | Start an autonomous task to implement the top suggestion |
| `-d, --dir <path>` | Project folder for `--build` / `--auto` |
| `--auto` / `--off` | Turn the weekly self-improvement schedule on / off |
| `--cron <expr>` | When `--auto` runs (default Monday 09:00) |
| `--auto-approve` | With `--build` / `--auto`, approve risky actions automatically |
| `--clear` | Delete the local experience journal |
| `--json` | JSON output |

Lessons are added to the agent's system prompt on later runs, so a repeated problem (too many tabs, a tool that keeps failing, slow waits) is less likely to come back. `--apply` only writes text; `--build` starts a normal autonomous task with the usual approvals.

`--auto` creates one `self-improve` schedule (weekly, Monday 09:00). While `danavam center` or `danavam schedule daemon` is running, Danavam reads the journal at that time, picks the strongest real problem, and starts a normal engineering task in the Danavam folder to fix it. Nothing is invented when the journal has no clear signal, and risky actions wait for your approval in the Command Center unless you add `--auto-approve`.

### Logging

Danavam writes structured JSON logs to `~/.danavam/logs/danavam.log` (and rotated files `danavam.log.1`, `danavam.log.2`, etc.). Each entry includes a timestamp, log level, component name, message, and structured context (tool name, strategy, duration, error details, etc.).

Console output is colored and human-readable by default. The log file always contains full JSON for analysis.

```bash
# View recent logs
danavam logs -n 50

# Follow live (Ctrl+C to stop)
danavam logs -f

# Filter by level
danavam logs -l error
```

**Environment variables:**

| Variable | Default | Purpose |
|---|---|---|
| `DANAVAM_LOG_LEVEL` | `info` | Log level: `debug`, `info`, `warn`, `error`, `silent` |
| `DANAVAM_LOG_CONSOLE` | `0` for the `danavam` CLI, `1` for the proxy server | `1` = also print structured log lines to the console. The CLI keeps them out of its own output, so `--version`, `--json` and the self-test report stay clean; the log file always has them |
| `DANAVAM_LOG_FILE` | `1` | `1` = log to file, `0` = disable file logging |
| `DANAVAM_LOG_JSON_CONSOLE` | `0` | `1` = output structured JSON to console |
| `DANAVAM_LOG_DIR` | `~/.danavam/logs` | Custom log directory |
| `DANAVAM_LOG_MAX_SIZE` | `8388608` | Max log file size in bytes (8 MB) |
| `DANAVAM_LOG_MAX_FILES` | `5` | Number of rotated log files to keep |

**Example: debug mode for troubleshooting**

```bash
DANAVAM_LOG_LEVEL=debug danavam ask "run the tests"
```

**Example: production mode (file only, no console)**

```bash
DANAVAM_LOG_CONSOLE=0 DANAVAM_LOG_FILE=1 danavam proxy start
```

The log file is safe for grep/jq analysis:

```bash
# Show all tool executions
jq 'select(.module=="smart-executor" and .tool)' ~/.danavam/logs/danavam.log

# Show errors
jq 'select(.level=="error")' ~/.danavam/logs/danavam.log

# Show strategy fallbacks
jq 'select(.message=="Falling back to next strategy")' ~/.danavam/logs/danavam.log
```

### Approvals

These actions **always** need your approval, whatever the agent or model, and are enforced in the executor that runs the tools:

| Category | Examples |
|---|---|
| `delete` | `rm`, `del`, `Remove-Item`, `git clean`, `rmtree` (also the red two-step delete window) |
| `git-push` · `git-history` | `git push`; `git reset --hard`, `git rebase`, `git branch -D`, force pushes |
| `publish` · `deploy` | `npm publish`, `twine upload`, `npm run deploy`, `vercel --prod`, `kubectl apply`, editing CI workflows |
| `database-destructive` | `DROP`, `TRUNCATE`, `DELETE` without `WHERE`, `prisma migrate reset` |
| `credentials` | writing `.env*`, keys and certificates, `gh auth`, `npm login` |
| `security-boundary` | `danavam executor config`, Danavam's own files in `~/.danavam`, `.git/config` and hooks, firewall rules, `chmod 777`, `icacls /grant`, `Set-ExecutionPolicy`, Defender exclusions, user accounts |
| `financial` | clicking "Pay", "Place order", "Subscribe"… in the browser |
| `desktop-control` | `desktop.act` (mouse/keyboard commands on the real desktop) and `desktop.task` (a whole desktop goal through Freefall); `desktop.observe`, `desktop.status` and `desktop.stop` need no approval |

How you answer depends on how the task runs: in a terminal Danavam asks twice; with `--detach`, from the Command Center or the dashboard, the request waits in `danavam task approvals` until you `danavam task approve <id>` / `reject`, or click in the Command Center (first decision wins). `--unattended` runs **refuse** them (fail closed). Scheduled runs refuse them too, unless you add `--queue-approvals` (wait for you) or `--auto-approve`. `--allow git-push` pre-approves a category for one task. `--auto-approve` approves every category automatically and records the approval in the task timeline; use it only when you trust the task and its project folder. A refused action is reported to the agent as refused, so it does not retry it in another form.

### Command Center

```bash
danavam center            # opens http://127.0.0.1:7861 in your browser
danavam center --port 8000 --no-open   # another port, do not open a browser
```

| Option | Meaning |
|---|---|
| `--port <n>` | Port to listen on (default 7861) |
| `--no-open` | Start the dashboard without opening a browser |
| `--no-scheduler` | Do not run schedules from this process |

A local dashboard of tasks, approvals and schedules: start, pause, resume, cancel, retry; approve or reject requests; inspect the timeline, plan, validation results, browser QA screenshots, reviews, the diff and the report. It listens on `127.0.0.1` only, needs a random token (`~/.danavam/center-token`, passed in the link it opens), rejects other `Host` headers and cross-site requests, serves a strict Content-Security-Policy and sends no telemetry.

#### Chat tab (real Claude Code in the browser)

Open `danavam center`, click **Chat**, then **+ New chat**. Choose the project folder and press **Start chat**. The AI in this tab is the **Claude Code CLI installed on this machine**, not Danavam's 26-tool executor: it has Claude Code's own tools (Bash, PowerShell, Read, Write, Edit, Glob, Grep, WebFetch, WebSearch, Task/subagents and skills). It also gets Danavam's browser tools, so it can open a visible Chrome/Edge window automatically when a live test needs it. It can read and change files, run commands and browse in the folder you pick, and it keeps the conversation between messages.

**What it needs**

- Claude Code installed: `npm install -g @anthropic-ai/claude-code`, then check `claude --version`. On Windows the usual install puts `claude.exe` in `~/.local/bin`. Set `DANAVAM_CLAUDE_BIN` to an absolute path to use a different executable.
- One engine auth:
  - **Danavam settings** - uses `danavam claude <provider>` (free models through the local proxy, or a saved Anthropic API key). A saved custom `ANTHROPIC_BASE_URL` is used as-is. For the built-in proxy, it must be running (`danavam proxy start`); if it is down, this option is disabled. The local proxy token is never sent to a non-local URL.
  - **Claude login** - your own Claude Code plan/login, without Danavam proxy variables. The Chat tab asks for a Claude model (`sonnet` by default), even if your normal `~/.claude/settings.json` points at another provider (Danavam mode can save an NVIDIA model there).

The new-chat form defaults to **Safe** and to **Danavam settings** when that profile is available; otherwise it uses Claude login. A message can be up to 32,000 characters. A turn stops after 30 minutes.

**Permission modes**

| Mode | What it can do |
|---|---|
| Safe | Claude Code's normal rules. Safe reads and commands run; actions that need approval are blocked and reported in the transcript. |
| Auto-accept edits | File edits are accepted automatically. |
| Full access | No prompts. Any command and any file this user can access. Off by default and behind a confirmation. |
| Plan only | Read-only planning; no changes. |

Claude Code enforces these modes itself. When it blocks an action, the transcript says how many actions were blocked and which tools asked, so a silent failure is visible. Turn on **Full access** only in a folder you trust.

**Browser control (visible browser)**

Claude Code has no browser tool of its own, so the Chat tab also starts a small local MCP server (`lib/browser-mcp.js`) that gives it Danavam's browser tools: open a page, read it, click, type, select, hover, take screenshots, wait, switch tabs, read the console and network, change the viewport and run page JavaScript. Only browser tools are exposed this way; shell, file and task tools stay Claude Code's own. Every action happens in a **visible browser you can watch**, with the orange frame and "Danavam is controlling this tab" badge. Terminal `claude danavam` uses the same server through `~/.danavam/browser-mcp.json`, so browser tools work in the dashboard and in the terminal.

- The browser opens **automatically** the first time Claude uses a browser tool. There is no setup or activation step: a visible Chrome/Edge window opens on this machine, with the Danavam overlay, and closes when the turn ends.
- **Optional:** to use the Chrome, Edge or Brave window you already have open (your logins and extensions), run `danavam browser connect` once and tick **"Allow remote debugging for this browser instance"**, then click **Allow**. Danavam opens its own tab there and never touches your other tabs. This is only needed if you want your everyday browser profile; live tests already work without it.
- The browser bridge is **local and provider-independent**: it works the same with **Danavam settings** (free model, Anthropic key or custom URL) and **Claude login**. The profile only chooses which model thinks; Danavam still opens and controls the browser on this machine.
- If your installed browser cannot start, Danavam falls back to Playwright's Chromium. Headless runs (CI, servers) always use the bundled browser.
- If Playwright has **no browser binary at all**, every `browser.*` and `composite.*` call fails immediately with the reason and the fix (`npx playwright install chromium`, or `danavam setup`), and names the `desktop.*` tools as the way through meanwhile. It is never handed to the Claude Code CLI, which has no browser of its own and would answer in prose. Availability is re-checked (at most once every 30 seconds) whenever a browser tool is wanted and the last answer was "no", so a browser installed while Danavam is running is picked up without a restart.
- The chat writes `~/.danavam/chats/<id>/browser-mcp.json` before each turn. It contains the local server command, the chat folder and the permission mode, never an API key or token. Terminal `claude danavam` uses `~/.danavam/browser-mcp.json` with the same local server; its permission mode comes from `claude-mode.json` (`default` = Safe, `bypassPermissions` = Full).
- **Safe** and **Auto-accept edits** can open pages, read content, take screenshots and inspect the page. **Click, type, select and page `eval` need Full access**, because they can submit forms or run JavaScript with your cookies. Payment clicks the executor can see (Pay, Place order, Subscribe) are always refused; `eval` is arbitrary page code, so treat Full access as full trust.

**Other controls**

- **Stop** ends the current turn and keeps the transcript.
- **Delete** removes the chat (two clicks). Deleting a running chat stops it first.
- The sidebar keeps every chat; the title is the first message.
- `--resume` continues the same Claude Code conversation on the next message.
- Switching chats or closing the browser does not kill a running turn. It keeps working and saves the transcript.

**Where it is stored**

The transcript is `~/.danavam/chats/<id>/session.json` (settings, messages, tool calls and usage). `browser-mcp.json` in the same folder is the temporary MCP config for the next turn. The Claude Code conversation itself is stored by Claude Code. A transcript is capped at about 4 MB and keeps the newest messages. The default folder is `~/.danavam/workspace`.

**API (for scripts and other UIs)**

`GET /api/chat/info`, `GET|POST /api/chat/sessions`, `GET|PATCH|DELETE /api/chat/sessions/:id`, `POST /api/chat/sessions/:id/messages` (server-sent events) and `POST /api/chat/sessions/:id/stop`. All need the Command Center bearer token, like every other dashboard API.

#### Desktop tab (Freefall)

Open `danavam center` and click **Desktop**. With the optional [Freefall add-on](#desktop-automation-optional-freefall-add-on) installed, the tab shows whether Freefall is ready (or why not), starts a desktop task, and follows it while it runs.

- **Start a task:** type the goal, pick a mode (**dry-run** plan only, the default; **guide** explains and points; **drive** takes the real mouse and keyboard) and press **Start desktop task**. Provider and decider are optional (for example `openai:gpt-4o-mini` and `local`). **Drive** needs its confirmation checkbox ticked, and the API requires `confirmDrive: true` for the same reason.
- **Watch:** the selected session shows the live screen frame (refreshed about once a second while it runs, cached for 700 ms and stopped when the task ends), the step feed (session ready, what the agent says, commands it ran, safety outcomes, errors and the task finishing) and a result summary with path, turns, commands, frames and duration. The session list and the selected session's header show the effective Freefall provider and decider (`Freefall: provider ...; decider ...`) as soon as the session reports them or the configured pair fills a missing half. A running Freefall v1 session reuses the frames it already captures for the brain, so the panel does not start a new bridge process for every poll; when no fresh session frame exists (for example the one-shot CLI fallback path), it falls back to a one-shot `desktop.observe` capture.
- **Approvals:** when Freefall asks before a risky step (send, delete, pay, credentials), a card shows what it wants to do and names the effective Freefall provider and decider (`Freefall: provider ...; decider ...`, taken from what the running session reports, the start options, or the configured pair) with **Approve** (two clicks) and **Refuse**. The decision is recorded with `decidedBy: "dashboard"`, first decision wins, and an unanswered question is refused when Freefall's countdown expires. Stopping a task or ending the server refuses its pending approvals. A red count badge on the **Desktop** tab shows waiting desktop approvals even while you are on another tab. The configured pair is read once through Freefall's bridge and cached until Freefall's config changes, so repeated cards and new sessions do not start a Python process each time. The step feed also shows the same `Freefall: provider ...; decider ...` note on each approval request and decision row, updating those rows when the pair arrives late, and decision rows name who decided (`by dashboard`, `by handler`, `by timeout`, `by session`, `by stop` or `by shutdown`; a refusal the session reports is `by timeout` when its `approval` event carries `timedOut: true`, falling back to the reason text for older events, otherwise `by session`).
- **Stop:** **Stop** ends the running task and refuses pending approvals; those refusals are recorded with `decidedBy: "stop"` (Ctrl+C shutdown uses `"shutdown"`, and an explicit dashboard Approve/Refuse uses `"dashboard"`). Pressing Ctrl+C in `danavam center` also stops every running desktop task.
- Sessions are listed with their status (up to 30 in memory, newest first). The last 20 finished sessions (`completed`, `failed` or `stopped`; summary plus their last 100 steps) are saved to `~/.danavam/desktop-sessions.json` (respects `DANAVAM_HOME`) when they end and reloaded when `danavam center` starts, so the list, result summary and step feed survive a restart. On each save a short-lived lock file (`~/.danavam/desktop-sessions.json.lock`, stale locks from a dead process taken over) is held around re-reading and merging the file (this process's row wins for the same id), so a second Command Center on the same `DANAVAM_HOME` keeps its newer finished sessions and two centers finishing at the same moment wait for each other instead of dropping a row; a save that cannot get the lock within 1 s skips the write rather than blocking the dashboard. A session that was still running when the server stopped is gone with its process and is not restored as running. Loaded rows and merged rows from disk are re-checked: only terminal statuses and `dc_...` ids are accepted, and text, provider/decider fields are cleaned and redacted again with `lib/redact.js`. History rows cannot be edited or stopped (stopping one answers `stopped: false`, its frame route answers 409 and it has no pending approvals), but **Clear finished** beside **Running & recent** removes them: the first click changes the button to **Really clear?** and the second calls `POST /api/desktop/history/clear`, which drops every finished session from the list and rewrites `~/.danavam/desktop-sessions.json` instead of merging the old rows back (running tasks stay; the answer is `{ ok: true, cleared }`). Step text, task summaries, errors and availability reasons are redacted with `lib/redact.js`; frames must be JPEG, PNG or WebP and at most 16 MiB.

**API (for scripts and other UIs):** `GET /api/desktop/status` (availability, version, modes and sessions, each session carrying `provider` and `decider` when known), `POST /api/desktop/tasks` (`{ task, mode, confirmDrive, provider, decider }`), `GET /api/desktop/sessions/:id` (session with `provider`/`decider` when known, events and pending approvals, each pending approval and `approval_request`/`approval_decision` event carrying `desktopProvider`/`desktopDecider` when known; a late configured-pair fill or a `ready` event updates the pending approval, its request and decision event rows and the session summary together), `GET /api/desktop/sessions/:id/frame` (cached image bytes while the session is running, preferring the running session's own captured frame and falling back to a one-shot capture when it is missing or stale), `POST /api/desktop/history/clear` (needs `Content-Type: application/json`; removes every finished session from memory and rewrites the history file, leaving running tasks alone and answering `{ ok: true, cleared }`; used by **Clear finished**), `POST /api/desktop/sessions/:id/approvals/:aid` (`{ approved: true | false }`) and `POST /api/desktop/sessions/:id/stop`. `GET /api/health` also includes `desktopPendingApprovals`, the total waiting across desktop sessions. They use the same bearer token, Host check, same-origin rule for state-changing calls and rate limit as the rest of the dashboard API.

### Browser QA on its own

```bash
danavam qa ./my-site                  # discovered routes
danavam qa . --route / /login --headed
danavam qa . --json                   # machine-readable report
```

| Option | Meaning |
|---|---|
| `--route <paths...>` | Routes to check (default: discovered automatically) |
| `--headed` | Show the browser while it checks |
| `--json` | Print the report as JSON |

Starts the project, checks each route in desktop and mobile size, and writes the same browser QA report, without changing anything.

### Schedules

```bash
danavam schedule add --name nightly --cron "0 2 * * *" --objective "run the tests and fix failures" -d ./app
danavam schedule add --name on-commit --git main --objective "review the latest commit" -d ./app
danavam schedule add --name morning-desk --cron "0 9 * * *" --desktop --objective "open the daily report"
danavam schedule enable nightly
danavam center                         # enabled schedules run while the Command Center (or `danavam schedule daemon`) runs
```

Triggers: cron (5 fields, **this computer's time zone**, or `@daily`/`@hourly`), `--every <minutes>`, `--watch` (file changes, debounced), `--git` (new commits), `--webhook` (`POST /hooks/<id>` to the Command Center with the `X-Danavam-Token` printed once). Schedules are **created disabled**, a schedule never starts a second run while its previous one is still active, and scheduled runs are unattended: anything that needs approval is refused unless you add `--queue-approvals` (wait for you) or `--auto-approve` (approve automatically).

| `schedule add` option | Meaning |
|---|---|
| `--name <name>` | Short name you can use instead of the id |
| `--objective <text>` | What the task should do (required) |
| `-d, --dir <path>` | Project folder (default: current folder) |
| `--cron <expr>` | Cron expression or `@daily` / `@hourly` |
| `--every <minutes>` | Run on an interval |
| `--watch [paths...]` | Run when files change (optionally only these sub-folders) |
| `--git [branch]` | Run on new commits (default: current branch) |
| `--webhook` | Run when the Command Center receives `POST /hooks/<id>` |
| `--effort <level>` | `low`, `medium` or `high` (default `medium`) |
| `--desktop` | Run the objective as a **desktop task** (Freefall) instead of a code task. It does not go through the task pipeline: there is nothing to plan, test or review, only a goal for the desktop agent |
| `--desktop-mode <mode>` | `dry-run` (plan only, the default), `drive` (real mouse and keyboard) or `guide`. `background` is refused: it needs a session bound to one app, which Danavam cannot promise yet |
| `--allow-drive` | Required for `--desktop-mode drive`. A scheduled run has nobody watching it, so taking the real mouse and keyboard must be asked for in so many words |
| `--desktop-provider <spec>` | Freefall provider spec for this schedule's desktop task |
| `--queue-approvals` | Queue risky actions for you instead of refusing them |
| `--auto-approve` | Approve risky actions automatically (recorded) |
| `--enable` | Enable the schedule immediately |

A scheduled **desktop** task runs in the scheduler itself rather than in a task worker, so it keeps its own promise not to overlap: a second trigger while the first run is still going is skipped and recorded, because two agents fighting over one mouse is worse than a missed run. Freefall's own safety questions (send, delete, pay, credentials) are **refused** during a scheduled run, since nobody is there to answer them; `--auto-approve` answers them automatically and every such approval is written to Danavam's log with `decidedBy: "auto-approve"`. When Freefall is not installed the run is skipped with that reason instead of failing.

Manage them with `danavam schedule list`, `enable <id>`, `disable <id>`, `remove <id>`, `run <id>` (once now) and `daemon` (run schedules without the dashboard). `danavam schedule run` on a **desktop** schedule waits for that run in the terminal and prints its result, because a desktop task runs in the command's own process; a code schedule still prints a task id and returns at once. The webhook route and the dashboard answer with the handle `desktop:<id>` for a desktop schedule, since there is no pipeline task id to give.

### `danavam team run engineering`

The existing `danavam team` command gets an `engineering` team that runs the same pipeline as `danavam task run`. The other team presets (`pair`, `review`, `feature`, `debug`, `research`, `full`) are unchanged.

### Desktop automation (optional Freefall add-on)

Danavam can control the real Windows desktop through the optional [Freefall](https://github.com/walidboulanouar/freefall) add-on (Freefall 0.3.0 Windows preview, Python 3.11+). The checkout tested with this build is upstream `main` at `1f002b4`, 15 commits past the 0.3.0 tag; `danavam freefall install --update` pulls a newer one into an existing checkout.

Danavam's own desktop code lives in **`lib/desktop/`** and ships with every npm install: `lib/desktop/index.js` is the adapter that `proxy/smart-executor.js` loads through one optional require hook, `lib/desktop/bridge.py` is the one-shot JSON bridge for screen capture and direct input, and `lib/desktop/install.js` fetches Freefall. Freefall itself is a **dependency**, not part of Danavam: a source checkout plus its virtualenv. Replacing or re-cloning that checkout never touches Danavam's integration. Without a checkout (or with `DANAVAM_FREEFALL_DISABLED=1`) the 26 built-in tools stay exactly as they are and no desktop tool is registered.

Install Freefall with one command:

```powershell
danavam freefall install              # clone + virtualenv + editable install
danavam freefall install --dry-run    # print the steps, download nothing
danavam freefall install --update     # pull a newer Freefall into the checkout
danavam freefall doctor
danavam freefall status
```

`danavam freefall install` writes to `~/.danavam/freefall` (or `--home <dir>` / `DANAVAM_FREEFALL_HOME`). It never writes into a `freefall/` folder that already sits inside the Danavam checkout: that is a developer's own clone, and Danavam finds it anyway. Use `--python <path>` when the Python 3.11+ to build the virtualenv with is not the first one on `PATH`. The install streams every step, and finishes by running the same probe `danavam freefall status` uses, so "ready" here means ready everywhere.

#### How a whole desktop task runs

`desktop.task` makes Danavam a real Freefall **v1 session client** (`lib/desktop/session.js`), the same protocol Freefall's own OS clients speak:

```
Danavam ── spawns ──> freefall serve                (the brain, loopback only)
Danavam ── spawns ──> lib/desktop/bridge.py --serve (capture + mouse/keyboard)
Danavam <─── WebSocket ───> ws://127.0.0.1:<free port>/v1/session
```

That path exists because the old one-shot path (`freefall run --live`) could not ask you anything: Freefall prints `[confirm] ... [y/N]` on a terminal, Danavam ran it with stdin closed, and every send, delete, pay or credentials step was answered **no** without you ever seeing the question. In a session the brain sends `confirm.request`, Danavam raises it as a normal `desktop-control` approval (the terminal asks you, the dashboard and Jarvis show an approval card), and answers `confirm.reply`. A refusal is a real refusal.

It also means progress is live. `task.updated`, `say`, `computer.commands` and the safety events arrive as they happen, so `danavam freefall task` prints each line as the agent runs it instead of showing a spinner for ten minutes.

Danavam starts the brain, so it is the **owner**: a random token goes to the brain as `FREEFALL_OWNER_TOKEN` (which the brain removes from its own environment), each session proves it with `HMAC-SHA256(token, "freefall owner app\n" + nonce)`, and Danavam checks the brain's answering proof over `"freefall owner brain\n" + nonce`. The token never crosses the socket, and a brain Danavam did not start is refused.

Modes for `desktop.task` (`mode`, or `--mode` on the CLI):

| Mode | What happens |
|---|---|
| `dry-run` | The agent looks and plans every line; nothing is sent to your apps. The default when `dryRun: true`. Run this first |
| `drive` | Full control: the real mouse and keyboard on the whole screen. Leave the screen alone while it runs |
| `guide` | The agent explains and points, and never acts |

**Which platforms can act.** Freefall sends mouse and keyboard input with pywin32 on Windows and Quartz on macOS; its Python package installs the Quartz bindings on macOS only and has no Linux input backend. Screen **capture** works everywhere (it uses `mss`), so on Linux and other platforms Danavam keeps `desktop.observe` and the `dry-run` and `guide` modes, and refuses `desktop.act` and `mode: "drive"` up front with that reason instead of letting the task fail inside Python after you have approved it. `danavam freefall status` prints `Mouse and keyboard: not supported on <platform>`, `desktop.status` and `GET /api/desktop/status` report `inputSupported`, and the Command Center leaves `drive` out of its mode list and answers 400 for it.

**Not available yet:** Freefall's Private mode (`target_app`) and its accessibility element tables (`press #12` instead of `click 640 360`). Both are promises a client makes about itself — that the pixels are one app's windows, that input reaches only that app's process, and that the table was read from that app alone. Danavam's bridge captures a whole display (Freefall's Python capture backends are display-level) and sends input globally, and it reads no accessibility tree, so Danavam declares neither instead of claiming them falsely. `mode: "background"` and `app` are refused with that reason. Until they are real, the agent works from pixels, so prefer `dry-run` first and keep tasks short.

The old one-shot path is still there as a fallback when the session cannot start (and can be forced with `DANAVAM_FREEFALL_SESSION=0`). A result says which path ran (`path: "session"` or `path: "cli"`, with `fellBackFrom`), and `danavam freefall status` prints `taskPath` and the modes it can run.

Danavam looks for the Freefall checkout in this order: `DANAVAM_FREEFALL_HOME`, then a sibling `freefall/` folder in the Danavam repo, then `~/.danavam/freefall`. Inside it, the `freefall` CLI and Python come from `DANAVAM_FREEFALL_PYTHON` / `DANAVAM_FREEFALL_BIN` if set, then `<checkout>/.venv` (`Scripts\` on Windows, `bin/` elsewhere), then `PATH`. `desktop.observe` and `desktop.act` work without a model key. `desktop.task` runs Freefall's own vision agent and needs a provider configured in Freefall or passed with `--provider` / `provider` and optionally `--decider` / `decider`.

Put the default provider in Freefall's trusted user config, `~/.config/freefall/config.toml` (`%USERPROFILE%\.config\freefall\config.toml` on Windows). A `freefall.toml` in the working folder cannot set `provider`, `base_urls` or `keys`. The secret is never stored in the config: Danavam's adapter passes keys it already saved (`~/.claude/nvidia-key.txt` and the other Danavam key files) to Freefall's child process as `NVIDIA_API_KEY`, `GROQ_API_KEY`, `OPENROUTER_API_KEY`, `ANTHROPIC_API_KEY` or `OPENAI_API_KEY` when that variable is not already set, and `[keys]` only names the variable. This working NVIDIA vision setup needs no exported environment variables:

```toml
provider = "openai-compatible:nvidia/nemotron-3.5-super-vl-120b-a12b"
decider = "local"

[base_urls]
"openai-compatible" = "https://integrate.api.nvidia.com/v1"

[keys]
"openai-compatible" = "NVIDIA_API_KEY"
```

Use a vision model for `desktop.task`: NVIDIA's text-only `nvidia/nemotron-3-ultra-550b-a55b` rejects screen images with "multimodal processing is not enabled". `danavam freefall status` prints the configured provider and decider; pass `--provider` / `--decider` (or tool parameters) to override for one run. Jarvis's approval card for `desktop.task` (and every mid-task confirmation) names the effective provider and decider before you allow it, so you can see which model will receive the screen. **Answer a mid-task confirmation quickly:** Freefall gives each of its own safety questions 60 seconds and then answers for itself, so the card counts down that window rather than Jarvis's longer approval timeout, and a card nobody answers in time is recorded as a timeout, not a denial. The configured pair is read through Freefall's bridge once and cached until its config files, `FREEFALL_PROVIDER`/`FREEFALL_DECIDER`, the working directory or the Freefall install change; concurrent lookups share one read, and a failed read is retried next time. The lookup uses the bridge's light `config` operation, which runs only Freefall's `load_config` (no capture backend import or display enumeration), so the approval card is not held up by display discovery and returns the pair instead of timing out. `desktop.status` and `danavam freefall status` use the same light `config` fallback: display enumeration (the slow part of the bridge `info` op) gets its own 5-second budget, and when it times out or fails the answer keeps the version, provider/decider, running tasks and `displaysError` (the CLI prints `Displays: unavailable (reason)`) instead of losing everything.

| Command | What it does |
|---|---|
| `danavam freefall install [--home <dir>] [--update] [--python <path>] [--dry-run]` | Clone Freefall into `~/.danavam/freefall` (or `--home`), build its virtualenv and install it editable. `--update` pulls into an existing checkout, `--dry-run` only prints the steps. Reports "already installed" instead of re-cloning |
| `danavam freefall status` | Is Freefall ready? Prints availability, version, Python/CLI paths, display geometry, cursor, provider/decider, which path `desktop.task` takes (`v1 session` or `one-shot CLI`), the modes it can run, and running desktop tasks. Display discovery has its own 5-second budget: if it is slow the command still prints the version, paths, provider/decider (read through the light `config` bridge op) and running tasks, and shows `Displays: unavailable (<reason>)` |
| `danavam freefall doctor` | Runs `freefall doctor` (dependencies, capture backend, input permissions, providers) |
| `danavam freefall observe [--save <path>]` | Capture the desktop once. `--save` writes the JPEG inside the current folder |
| `danavam freefall act "<line>" ["<line>" ...]` | Send mouse/keyboard lines such as `click 400 300`, `type "hello"` or `wait 500`; risky targets are refused by the safety check with exit code 1 |
| `danavam freefall task "<goal>" [--dry-run] [--mode <mode>] [--guide] [--quiet] [--provider <spec>] [--decider <spec>] [--max-turns <n>] [--timeout <seconds>]` | Run a whole goal with Freefall's vision agent, printing each step as it happens. `--dry-run` (or `--mode dry-run`) plans only and never injects input; `--mode drive` takes the real mouse and keyboard; `--guide` (or `--mode guide`) explains and points without acting; `--quiet` hides the step feed. A safety confirmation is asked at the terminal, and Ctrl+C stops the task. Default timeout 600 s |
| `danavam freefall stop [--task <id>] [--list]` | Stop this machine's running desktop tasks (or one task id), or list them (`--list` reads the task registry directly, without starting the Python bridge) |

Through Danavam's tool layer (proxy, `danavam ask` / `chat`, and Jarvis Studio) the same capability is five tools:

| Tool | Approval | What it does |
|---|---|---|
| `desktop.observe` | none | Screenshot the whole desktop as a JPEG. Returns a `data:image/jpeg;base64,...` image for vision models by default (`base64: false` returns only metadata and size); optional `path` saves inside the working folder and rejects path traversal. Non-vision proxy requests and text-only Jarvis turns get a short text summary instead of the image |
| `desktop.act` | `desktop-control` | Mouse/keyboard command lines: `move X Y`, `click X Y [left\|right\|middle] [xN]`, `double X Y`, `drag X1 Y1 X2 Y2`, `scroll X Y DX DY`, `type "text"`, `press KEY[+KEY]`, `hold KEY`, `release KEY`, `hold mouse`, `release mouse`, `wait MS`. Freefall's SafetyGate refuses risky targets (send, delete, pay, credentials, close/quit) with a `denied` security block, so the model must ask the user instead |
| `desktop.task` | `desktop-control` | Hand a goal to Freefall's own vision agent, which looks, clicks and types until done. Runs as a Freefall v1 session, so Freefall's own safety confirmations come back to the user as `desktop-control` approvals and progress is reported live. Supports `mode` (`dry-run`, `drive`, `guide`), `provider`, `decider`, `maxTurns`, `dryRun` and `timeoutMs` (default and max 600,000 ms). The result carries `path`, `mode`, `turns`, `commands`, `frames`, `notes` and every approval it asked for. Everything it started is killed on timeout, on `desktop.stop`, on session stop, or when the task's conversation is deleted. Its approval card and mid-task confirmations name the effective Freefall provider and decider (a per-call `provider`/`decider` wins over the configured pair) |
| `desktop.stop` | none | Stop running `desktop.task` jobs: this session's by default, every recorded Freefall task with `all: true`, or one `taskId`. A cross-process registry in the system temp folder (`danavam-freefall-tasks.json`) lets the CLI stop a task started by the proxy or Jarvis |
| `desktop.status` | none | Readiness, version, displays, cursor, configured provider/decider and running tasks; display discovery is bounded, so a slow capture backend reports `displaysError` while version, provider/decider and running tasks are still returned |

Safety: `desktop.act` and `desktop.task` are classified in the new `desktop-control` approval category (high risk) in `lib/approvals.js`, so they always ask first unless an explicit auto-approve rule applies; a refused approval is final and reported as a security block. `desktop.observe`, `desktop.status` and `desktop.stop` are read-only or cleanup and need no approval. `lib/tool-registry.js` gives desktop tools the new `desktop` permission, and no built-in agent role has that permission, so autonomous task-pipeline agents do not get desktop access by default. Desktop tools never fall back to the browser or shell engines. With Freefall ready, the five desktop tools are also exposed to Claude Code through the `danavam-browser` MCP bridge (Chat tab and terminal `claude danavam`), but only in **Full access** (`bypassPermissions`): Safe and Plan never list them, and a desktop approval in that bridge is auto-approved only in Full access and logged in Danavam's log with `decidedBy: "auto-approve"` (browser payment blocks stay refused in every mode). With Freefall ready, the "Danavam tools" panel in Jarvis and `GET /jarvis/tools` list the five desktop tools; `GET /health` exposes `capabilities.desktop` with Freefall's version or its unavailability reason, and the Jarvis tools list marks registered desktop tools unavailable with that reason if the executor reports Freefall not ready. Without a Freefall checkout (or with `DANAVAM_FREEFALL_DISABLED=1`) the five tools are not registered and the 26 base tools stay. Environment: `DANAVAM_FREEFALL_VERBOSE=1` prints the raw `desktop.task` output in the CLI.

---

## Command reference

Every command has examples: run `danavam <command> --help`.

**Getting started**

| Command | What it does |
|---|---|
| `danavam setup` | One-command setup (key, browser engine, proxy, Claude mode, self-test) |
| `danavam` | First run: starts setup. Afterwards: shows status and next steps |
| `danavam ask "<task>"` | Give the AI a task with browser + shell tools |
| `danavam chat` | Interactive session: several tasks, shared conversation and browser |
| `danavam selftest` | Live-test every feature on this machine (offline, ~30 s) |
| | Its Security checks ask for paths outside the sandbox on purpose. The refusals are the expected result and are no longer printed as WARN/ERROR lines |
| `danavam selftest --live` | …also test your key, streaming and tool use with the real AI |
| `danavam doctor` | Diagnose problems and print the fix for each (`--online` also tests keys) |
| `danavam status` | Configured tools, keys (masked), proxy and autostart state |

**Tools and providers**

| Command | What it does |
|---|---|
| `danavam claude <provider> [-m model]` | Configure Claude Code's Danavam mode |
| `danavam claude status` | Show whether plain `claude` is clean or redirected, and whether Claude Code and `claude danavam` are installed |
| `danavam claude install` | Write the `claude danavam` wrapper again (use it when Claude Code was installed after Danavam) |
| `danavam claude off` | Back to normal Claude; removes stale proxy variables from settings and the Windows user environment |
| `danavam aider\|cursor\|continue <provider>` | Configure another tool |
| `danavam configure` | Guided configuration for one tool |
| `danavam launch <claude\|aider>` | Start a tool with Danavam's settings |
| `danavam browser [status\|connect\|mode]` | Use your open Chrome/Edge/Brave, or Danavam's automatic visible window |
| `danavam models [-s text] [-p provider]` | List models your key can use |
| `danavam models --check [--timeout <s>]` | Ask each model for one token with your key and report which really answer |
| `danavam free` (`danavam usage`) | Free models, daily limits, today's use and what is left (`--json`) |
| `danavam tips` | Every chat command and tip, with a one-line meaning |
| `danavam freefall [install\|status\|doctor\|observe\|act\|task\|stop]` | Optional Freefall desktop automation: install the checkout, readiness, screenshot, mouse/keyboard lines, whole desktop task, stop |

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
| `danavam executor tools [-c browser\|desktop]` | List the **26 built-in tools** (31 with Freefall; `-c` filters by category) |
| `danavam executor test <tool> --params '<json>'` | Run one tool directly in the current folder |
| `danavam executor run` | Pick a tool and fill its parameters interactively |
| `danavam executor config` | Routing, browser, timeouts, allow/block lists |
| `danavam executor capabilities` | What this machine can do |
| `danavam executor context status\|config\|compact\|clear\|test` | Context-window manager |
| `danavam team list\|show\|run\|build\|delete\|status\|logs\|stop\|runs` | Multi-agent teams; `--rounds N` debates, `--detach` runs in the background |

**Autonomous engineering**

| Command | What it does |
|---|---|
| `danavam autopilot "<objective>" [-d dir]` | **Fully autonomous:** research → plan → build → verify → repeat until 100% |
| `danavam task run "<objective>" [-d dir]` | Plan, implement, validate, browser-check and review a change |
| `danavam task list` · `status <id>` · `logs <id> [-f]` · `report <id>` | Follow tasks and read their reports |
| `danavam task pause\|resume\|cancel\|retry <id>` | Control a task |
| `danavam task approvals` · `approve <id>` · `reject <id>` | Answer approval requests (approve asks twice) |
| `danavam task recover [--resume]` | Find tasks interrupted by a crash or reboot |
| `danavam agents` | The 12 agent roles, their permissions and models |
| `danavam qa [dir] [--route /a /b]` | Browser QA of a web project, no changes |
| `danavam improve [--feedback "..."] [--apply] [--build] [--auto|--off]` | What Danavam learned from your use; keep suggestions as lessons, implement the top one, or keep improving on a schedule |
| `danavam center` | Local Command Center dashboard |
| `danavam schedule add\|list\|enable\|disable\|remove\|run\|daemon` | Scheduled and triggered tasks (created disabled) |

### Jarvis Studio: voice + chat + real tools

| Command | What it does |
|---|---|
| `danavam jarvis studio [--port 8084] [--no-open] [--listen] [--workdir <path>] [--turns <n>] [--approval-timeout <ms>]` | Start the voice + chat assistant. It does not need OpenJarvis or the Danavam proxy. An invalid `--port` is refused instead of silently falling back to 8084. A **busy** port is not an error: Danavam tries the next 20 ports and then any free one, prints `Port: <n> (8084 was busy)`, and the printed URL always names the port it really took. |

`danavam jarvis studio` opens a local page where you can type or speak to Jarvis and hear the answer. It uses the same engine as the rest of Danavam:

- **Free models first.** The normal free-model waterfall picks the model. If one is rate-limited, Danavam moves to the next and shows a small note in the chat.
- **Real tools, not pretend tools.** Jarvis builds a real `SmartExecutor` on first use and calls the same 26 guarded `system.*`, `browser.*` and `composite.*` tools (31 with Freefall, adding the five `desktop.*` tools), plus `jarvis.memory` and `jarvis.code` (a whole coding job, handed to Claude Code), so it can read and write files, run commands, drive a visible browser and do multi-step research. With Freefall installed, `desktop.act` and `desktop.task` raise approval cards, screenshots are reduced to a text summary on text-only turns, and stopping or deleting a conversation stops its running desktop tasks. Each call appears as a live card with its arguments and output. A failed tool is reported back to the model instead of stopping the turn. The **Danavam tools** panel also shows what can run here: browser and composite rows are greyed out with the reason in their tooltip when Playwright or its browser is missing, instead of failing only when called. Jarvis is also **told** what works, in its system prompt, at the start of every turn: a "What your tools can really do right now" block naming each family (browser, desktop, shell and files) as WORKING or NOT WORKING, with the one-line fix when it is not, and the instruction that this block overrides anything said earlier in the conversation. A browser tool with no browser fails with that fix instead of being handed to a helper that cannot browse, and if an earlier turn did record a "there is no such tool" result, it is withdrawn from the conversation once the tool works again, with the correction repeated at the end of the context. The effect is that Jarvis never refuses a job it has a working tool for, and never keeps refusing after a tool comes back. That check looks for Playwright only, so the panel answers at once instead of waiting for the Claude Code probe. The tool card keeps a small redacted copy of the arguments (up to 2,000 characters), so a conversation reopened after a restart still shows the Arguments pane and its **Copy arguments** button; secrets are masked before the copy is saved. When a turn reaches the step limit (`--turns`, default 12), Jarvis asks the model for a short wrap-up without tools; that answer is shown, saved and kept in the conversation history, so the next message's model can see what was completed.
- **Answers render simple Markdown safely.** Bold, italic, web links, bare URLs, headings, lists and fenced code blocks are formatted after HTML is escaped. Inline code spans are held aside before those formatting passes, so `*`, `**` and URLs inside them stay exactly as written.
- **Approvals stay on.** Risky commands, pushes, publishes, deploys and deletes raise an approval card with **Allow once**, **Always allow `<tool>`**, **Allow everything** and **Deny**.
  - Each card shows **Expires in `m:ss`** and counts down, so an unanswered request is visible instead of silently blocking the turn. When time runs out the action is refused, the card says **Timed out**, and the decision is recorded as a `timeout`. The limit comes from `--approval-timeout <ms>` and defaults to 30 minutes.
  - A decision must carry the conversation that owns the card: `POST /jarvis/approve` answers `400` when `sessionId` is missing, and a `sessionId` that does not match the waiting approval (`404`) is ignored without deciding it, so one conversation cannot answer another's card. The card's id and conversation are generated by the service, so a tool's own `id` or `sessionId` cannot redirect it.
  - **Stop** cancels a waiting card: the page closes it as **Cancelled**, and the server records the same decision as `cancelled` in `/jarvis/audit`, because stopping aborts the stream that would otherwise carry the answer. The chat adds one **Stopped by you.** note and announces **Stopped**; a reload that replays the same event does not add a second note. If the model's answer has already arrived when the stop lands, the answer is kept and the note is saved after it, so a reload tells the same story. If the stop reaches the server after the turn has fully finished (`{ stopped: false }`), no note is added: the page reloads the saved answer if it had not arrived, shows **Already finished** and announces that the answer had already finished. If `/jarvis/stop` fails or does not answer within 5 seconds, the page aborts the request and shows **Stop not confirmed** with a **Stop not confirmed — the server did not answer.** note instead of claiming the turn stopped, because the request may never have reached the server or may have arrived after the answer finished. It then checks the saved transcript now and again after 1.5, 4.5 and 10.5 seconds: if the server did stop the turn, the note becomes **Stopped by you.**, the status changes to **Stopped**, and **Stopped** is announced; a replayed `stopped` event that arrives first confirms that same note in place instead of adding a second one. If the note is saved after those checks, returning to the tab checks the transcript once more, and sending the next message checks it again before the new turn starts. A note still unconfirmed when the new turn starts stays on screen and is checked again after that turn ends, plus on the next return or send; its place in the transcript identifies the old turn, so the old stop can be confirmed behind the new turn without changing the new turn's status or announcing **Stopped**; a screen-reader user then hears **Earlier stop confirmed** through the polite background region instead of being left with the earlier unconfirmed message.
  - **Allow once** approves just that call.
  - **Always allow `<tool>`** stops asking for that one tool in that one conversation. Every other tool still asks. The choice is saved on the conversation (`autoApproveTools`), survives a restart, is listed in **Settings → Tools allowed without asking**, and can be taken back there with one button (which writes its own audit line). Each automatic yes is still recorded with `decidedBy: "auto-approve"` and a note naming the tool.
  - **Allow everything** turns on the explicit full auto-approve flag for the conversation: normal actions then run without asking, every automatic yes is written to `~/.danavam/jarvis/audit.jsonl` with `decidedBy: "auto-approve"`, and the chat shows a note saying so.
  - The safety floor does not change: deletes still ask twice (two cards, 1 of 2 and 2 of 2) even with auto-approve on, and **neither** "always" button is offered or honoured for them; system-destroying commands (disk format, `rm -rf /`, shutdown, registry wipes) are always blocked; file tools stay inside the workspace folder and commands start there.
  - The **Approval log** panel in the sidebar shows the newest 200 decisions — time, tool, summary, the real outcome (`approved`, `denied`, `timed out`, `cancelled`, `cleared` or `changed`) and who decided — so automatic approvals are visible, not hidden. A **Load more** button pages through the rest of the log 200 at a time and says how many decisions are left, so a long history is not cut off at the first page. It has radio-button filters for **approved/denied/settings** and **auto-approved/manual** (both really filter; **Denied** means a person refused, so timed-out, cancelled and settings-change rows are not listed there; **Approved** leaves settings changes out too, and **Settings** collects the per-tool clears and workspace widenings), says **Showing X of Y decisions** where X is the rows on screen and Y is how many decisions match the filters, and the sidebar badge keeps the whole-log count even while a filter is on. The badge is refreshed by every approval or auto-approval, and when the per-tool allow list is cleared or a workspace widening is confirmed, so it stays accurate while the log panel is closed. While the panel is closed that refresh asks for a count-only response, which the server answers from a small cached total keyed by the file's size, so a busy turn updates the badge without downloading or parsing the log. It can export every decision matching the current filters as **JSON** or **CSV**, paging through the whole log rather than only the rows on screen. An export with a filter on puts the filter words in its file name (`jarvis-audit-settings-2026-...csv`), so two exports are easy to tell apart; an unfiltered export keeps the shorter `jarvis-audit-<time>` name. The time in the name is local time, the same time the panel shows. While a long export pages through the log, both buttons say **Exporting…** instead of only going grey and are marked busy for assistive technology, then return to their labels. A line above the list counts the pages (**Exporting 500 of 5000 decisions…**) as each one arrives. The start, each page count and the final row count are announced through a separate polite background region, so an export never interrupts a chat announcement or the reverse; model fallbacks, automatic context compaction and the manual Compact action use the same polite region instead of cutting into an approval or error. Toast notices (a copied result, a saved setting, a refused action) go through that region too, so every short confirmation is spoken without interrupting the chat. The region speaks one message at a time and waits longer for a long sentence — about 0.3 s per word, with a 1.4 s minimum and an 8 s maximum — so two confirmations close together do not cut each other off; a burst keeps the newest waiting messages and drops stale progress, so nothing is read after the work it describes has finished, and a message already waiting is not queued twice (A, B, A in one burst speaks A once). After the last message has had its reading time the region is cleared, so the same confirmation fired again later (for example clicking Refresh twice) is spoken again instead of being skipped as a duplicate. Both exports use an `outcome` field with the same word, so a timeout or a settings change is never saved as a denial. In the CSV, a cell that starts with `=`, `+`, `-`, `@`, a tab or a carriage return gets a leading `'` so a spreadsheet shows it as text instead of running it as a formula. The log file is capped: once `audit.jsonl` passes 2 MB the oldest decisions are dropped so it never grows without bound.
- **Every tool card says why it ran.** A finished card carries a small badge — `you approved`, `tool allowed`, `allow all`, `auto-approved`, `denied`, `timed out` or `cancelled` — and a card with no badge needed no approval at all. The badge is saved with the conversation, so a reopened chat still explains why each call was allowed.
- **Asks what to call you once.** On the first start Jarvis asks what to call you (or say “skip”); the answer is kept only on this machine in `~/.danavam/jarvis/profile.json`, and **Settings → What Jarvis calls you** can change or clear it later. A blank answer leaves the question marked as asked and Jarvis calls you “Sir”. The name is included in the model's context so answers can address you, and voice confirmations use it too.
- **Voice.** The microphone button uses the browser's speech recognition (Chrome or Edge). Replies are spoken with Microsoft Edge's neural voices by default (**Settings → Voice engine**), which sound far more natural than the browser's own and cover about 100 languages; the browser voices stay as the offline fallback, and Jarvis switches to them by itself when the Edge service cannot be reached, with a short on-page notice saying "Edge voice unavailable (<reason>). Using the browser voice." and the settings panel's voice status naming the last failure. The wake word makes Jarvis send only speech that starts with “Jarvis …” or “Danavam …”. If Chrome blocks audio until the page has had a click, Jarvis keeps the answer and shows a speaker button; clicking it unlocks sound and replays the answer.
- **Many languages, picked from the answer.** **Settings → Spoken language** is **Match the answer** by default: a reply written in Devanagari is spoken by a Hindi voice, one in Tamil by a Tamil voice, and Latin text stays with your recognition language, because Hinglish is written in Latin letters and sounds right in an Indian-English voice. Pick a fixed language instead if you always want the same one. **Jarvis voice** names one voice out of the full Edge list (grouped by language) and is used whenever the answer is in that voice's language; otherwise Jarvis picks a matching voice, preferring the gender set in **Voice to prefer**. **Recognition language** covers English, Hindi and ten more Indian languages plus Arabic, Spanish, French, German, Portuguese, Russian, Japanese, Korean and Chinese. The Jarvis brain is told to answer in the same language *and script* you wrote in, so the voice never has to guess.
- **It keeps listening while it thinks and while it talks.** The microphone no longer closes for the duration of a turn. While Jarvis is thinking, running tools or speaking, it still hears you:
  - **Say “stop”** (or “ruko”, “chup”, “band karo”, “cancel”, “bas”) and it stops talking, and stops the running turn, without that word becoming a message.
  - **Ask something new while it is talking** and it stops mid-sentence and answers the new question (barge-in).
  - **Ask something while it is still working** and the question is held — the live bar says `Heard: “…”` — and sent as your next message the moment the turn ends. Up to five are held; the sixth says so instead of being swallowed.
  - Jarvis's own voice coming back through the speakers is recognised and dropped, so an open microphone does not make it talk to itself. A wake word always gets through, so “Jarvis, stop” is never mistaken for an echo.
- **A whole coding job, by voice (`jarvis.code`).** For real project work - build this, add that feature, fix this bug, write the tests, refactor - Jarvis does not type the code itself: it hands the brief to **Claude Code** running in the conversation's working folder, through Danavam's own settings (the local proxy and its free models), and reports back what was done. Arguments: `task` (the whole brief in plain words, up to 8,000 characters), `mode` (`plan` changes nothing; `ask` writes and edits but turns each of Claude Code's own permission prompts into an approval card - **Allow once** can be answered by voice; `edits` writes and edits files without asking, the default; `full` is hands-off and also runs any command it needs), `timeoutMinutes` (1-120, default 20) and `fresh` (start a new Claude conversation instead of continuing this one's). Every run raises an approval card naming the mode and the folder, and a refusal is final for that call. In `ask` mode a nested card is scoped to the Claude tool (`jarvis.code.Bash`, `jarvis.code.Write`, ...), so **Always allow `<tool>`** remembers only that tool in this conversation, while **Allow everything** and the session's auto-approve switch keep their usual meaning and are recorded as `auto-approve` in the approval log; a refused prompt comes back to Claude Code as a denied action, not as a silent failure. The Claude conversation id is kept per Jarvis conversation, so "now add tests for that" continues the same work; if that conversation is gone, a fresh one is started once. Needs the Danavam proxy (`danavam proxy start`) and the `claude` CLI - without the proxy the tool says so at once instead of failing minutes later. Stopping the turn stops Claude Code with it.

- **The voice speaks while the answer is still being written.** The page cuts the stream into sentences (a sentence mark or a blank line; a run-on line is cut at a comma near 320 characters) and speaks each one as soon as it is complete, fetching the next sentence's audio while the current one plays. A short chunk such as `v1.3.0` is not mistaken for the end of a sentence. If the model pauses mid-sentence for 2.5 seconds, what has arrived is spoken as a partial chunk instead of waiting for the full stop, so a slow provider does not feel silent; a fragment under 20 readable characters or an open fenced code block waits for more text. If the pause lands inside a word, the unfinished word stays in the buffer and is spoken whole with the next chunk. Past about 4,000 spoken characters the rest is left on screen. What reaches the voice is cleaned first (`cleanForSpeech`): fenced code becomes “Code is on screen”, links are read as their words, addresses and e-mails are not read out, markdown marks, table pipes, bullet markers and emoji are dropped, a file path is read as its file name, `--listen` is read as “listen”, a dash between words becomes a pause, and `%`, `&`, `->` and `/` become words. Nothing on screen changes.

- **Silence always has a reason.** Chrome refuses both audio and speech until the window has had one real click, which an always-listening window never gets. Jarvis lifts that lock on the first click or key press (a 44-byte silent WAV and an empty utterance), and when sound was refused before that it keeps the words, shows a speaker button that says them and explains why once. If the Edge voice fails, the reason is named in the notice and in **Settings → Jarvis voice**, and the browser voice takes over; Chrome's own quirks are handled too — a voice list that arrives late, a request dropped right after `cancel()`, and the 15-second cut-off that needs a pause/resume nudge.

- **Optional Edge neural voices.** The Studio server also exposes `GET /jarvis/voices` (Edge's neural voice list, or a built-in offline list with `source: "builtin"` when unavailable; `?refresh=1` refreshes it) and `POST /jarvis/tts` (speak `{ text, voice?, lang?, gender?, rate?, pitch? }` as `audio/mpeg`, max 3,000 characters; `400` for missing text, `413` when too long; a failed synthesis is retried once, and if it still fails the route answers `503` with `{ error, code: "edge_unavailable", retried: true, fallback: "browser" }`). Voice entries carry short display names (`Aria`, not `Microsoft Aria Online (Natural) - English (United States)`). An unknown or malformed `voice` is ignored, falling back to the language picker or the default voice, and the `X-Jarvis-Voice` response header names the voice actually used. This uses Microsoft Edge's unofficial read-aloud endpoint and sends the spoken text to Microsoft, only when a caller asks for it; callers fall back to the browser's own voices.
- **Answering an approval by voice.** Asking for something on your laptop from across the room is pointless if you must walk over and click **Allow**, and every desktop action asks. So while a card is waiting and hands-free is on, the microphone answers it: say **“yes”** (or “haan”, “ok”, “go ahead”, “kar do”) and Jarvis reads the action back, then a second **“yes”** within 15 seconds allows it once; **“no”** (or “nahi”, “deny”, “stop”, “cancel”) denies it straight away, with no second word needed, because refusing is always safe. The rules that keep an overheard word from deciding anything: only **Allow once** can be spoken — **Allow everything**, **Always allow `<tool>`** and deletes still need a button; the whole utterance must be the answer, so “ok so delete the old ones” approves nothing; and anything that is not an answer is not sent as a new message either, since the turn is blocked on the card anyway. The card shows what it is waiting to hear, and the switch is **Settings → Answer approvals by voice** (on by default). A waiting card owns the microphone: the turn cannot move on until it is answered, so nothing said then is held as a message either.
- **A desktop task reports itself while it runs.** A `desktop.task` can hold the real mouse for minutes. Its steps now arrive on the page as they happen, in one growing **Desktop task** card with a **Stop** button — the session opening, what the agent says, each mouse and keyboard line (`→ move 400 300`), a safety outcome, a refusal, and the task finishing. Screen frames are dropped: they arrive several times a second and say nothing a person needs. The few lines that matter (the session is ready, what the agent says, a blocked safety check, a refusal, the task finishing) are also spoken, so hands-free use is not silent, and they never cut off the answer Jarvis is speaking. Before it starts, the `desktop.task` approval card shows `Freefall: provider <provider>; decider <decider>` for the provider and decider the task will really use, so you know which model receives the screen.
- **The startup banner says what really works.** `danavam jarvis studio` prints a `Browser:` line (`ready` with the Playwright version and browser, or `not ready` with the one-line fix) and a `Desktop:` line (`ready` with the Freefall version, or the reason it is not), beside the UI address, build, tool count, models and workspace. The banner used to say "browser" whatever the machine had, so a studio with no browser binary looked perfectly healthy until the first web question came back as a refusal.
- **An always-listening window.** `danavam jarvis studio --listen` opens the studio in its own Chrome or Edge window (`--app=`, so no tab strip and no address bar) at `?handsfree=1`, and that page turns hands-free on by itself and starts listening, keeping the screen awake while it does. Speech recognition is a browser API, so the page has to stay open for Jarvis to hear anything; this is the difference between a tab you must remember to open and an assistant that is awake. The first time, Chrome still needs the microphone button pressed once to grant access for this origin; after that the grant is remembered and the window starts listening on its own. Without Chrome or Edge installed it opens a normal tab and says so. A plain visit (no `?handsfree=1`) never switches the microphone on.
- **Memory and sessions.** Conversations and personal facts stay in `~/.danavam/jarvis/` (`sessions/`, `memory.json`, `audit.jsonl`). Say “remember that …” or use the Memory panel. Saved conversations reopen after a restart, and a message sent to a saved conversation continues it instead of quietly starting a new one. Deleting a conversation that is still running stops its turn and cancels any waiting approval first (audited as `cancelled`), and the unwinding turn cannot recreate the deleted conversation file. A tool that asks for approval after its conversation is deleted, or with no conversation id at all, is refused at once and audited as `cancelled`, instead of waiting for the approval timeout. The sidebar and Usage panel read a small `sessions/index.json` summary cache instead of parsing every conversation on each request; it is rewritten when a conversation is saved and rebuilt from the folder when a file changes, a conversation is deleted or the cache is missing or corrupt. The final answer is revealed word by word; the whole reveal is capped at about a second, so a long answer is never padded. A saved conversation can be renamed from the sidebar (double-click) without opening it first; renaming a running conversation patches the live session in place, so **Stop** still stops its turn and later saves keep the new title. A blank or whitespace-only title is refused with `400`, so the old name stays. The service method trims and caps the title too, so a direct caller cannot save an empty name. A blank or whitespace-only memory fact is refused with `400`, and editing a fact with blank new text keeps the old fact instead of deleting it and failing to save the replacement. A valid edit replaces the fact in one atomic write under the same id, date and source (or merges into a matching fact instead of storing a duplicate), so a crash or full disk cannot leave the old fact deleted with the replacement unsaved. Facts read from an older or hand-edited `memory.json` that lack an id (or share a duplicate id) are given a unique stable id once and the repaired list is written back, so the Memory panel can edit or forget each one individually. Importing memory validates the whole batch before saving anything, skips facts already stored or repeated in the same batch (case-insensitive), and writes the new facts once; a bad entry (null, non-object or blank text) answers `400` and leaves memory unchanged instead of partially importing the entries before it.
- **Usage, over a week or a month.** The Usage panel shows today's tokens, turns and tool calls, all-time totals, the number of conversations, and a bar list of recent days. The **7d / 30d** toggle switches the range; both come from the same per-day ledger each conversation already keeps (60 days), so no new storage format is involved. `GET /jarvis/usage?days=30` serves it; `days` is clamped to 1–60. Today's numbers come from that ledger, so reopening an older conversation does not inflate them.
- **A context meter and manual compaction.** The small meter next to the composer shows how much of the model's window the conversation is using, measured on each turn. Click it to compact the conversation now: old tool results are shortened and the oldest steps are dropped with the same `fitContext` the turn loop uses, and the chat you can read is left untouched. The result (or "Nothing to compact yet.") is announced through the polite live region, so a screen reader hears the same note. `POST /jarvis/compact` does the same; it refuses with `409` while a turn is running.
- **Text attachments as chips.** The paperclip puts each file beside the composer as a removable chip instead of pasting its text into the box, and `POST /jarvis/chat` carries them as a structured `attachments: [{ name, text }]` list. Up to 6 files, 24,000 characters per file and 32,000 characters per message (typed text plus attachments) — all three served by `GET /jarvis/status` and enforced again by the server. A file over the per-file limit offers to attach its first part, clearly marked as a beginning so Jarvis reads the rest from disk rather than treating it as whole. The transcript keeps only each file's name and size, so a reopened conversation does not replay a whole file into the chat. A refused send gives the draft and the chips back: `POST /jarvis/chat` checks the message, attachments and running state before opening the event stream and answers `400` or `409` JSON, so the page's normal error path removes the optimistic bubble and restores the text and attachments.
- **A reload no longer loses a running turn.** Each turn's events are also kept in a small in-memory replay buffer (last 400 events). If the page reloads or the stream drops, the service holds the turn for a grace period (2 minutes by default) and the reopened page rejoins it through `GET /jarvis/events?id=<session>&since=<seq>`: the answer, the tool cards and any waiting approval come back. Every rejoin read renews that grace period, so polling keeps the turn alive and closing the tab without another read lets it expire; the service then stops the turn itself, and pressing **Stop** still stops it immediately. Each streaming response is tied to the turn it started, so a late close from an older stream cannot detach or stop a newer turn on the same conversation. After a turn ends its buffer stays for 60 seconds; a newer turn gets its own buffer, and the previous turn's expiry timer cannot clear it.
- **Old code never surprises you.** Both startup banners print `Build: YYYY-MM-DD HH:mm (file)` naming the newest Studio source file when the server loaded, and the sidebar version tooltip shows the same build time. The server watches its own code (`lib/jarvis-*.js`), every `lib/` and `proxy/` module in its loaded require graph (`lib/llm.js`, `lib/agent-loop.js`, `lib/free-models.js`, `lib/tool-registry.js`, `lib/approvals.js`, `proxy/smart-executor.js`, and the rest), plus `lib/claude-chat.js` and `lib/edge-tts.js`, and the page assets (`lib/center-ui/jarvis-studio.*`). The graph is read again on every build check, so a shared module first loaded later (for example `lib/desktop/session.js` on the first desktop task) joins the watch list automatically. A narrow `Module._load` hook records the file's mtime at the moment it loads, and that load-time mtime is adopted when the module first appears, so first use is not reported as an edit and an edit made after it loaded (even before the next health check) is still reported. Load-time mtimes are keyed by resolved filename per build root, so a test server with its own `sourceRoot` keeps each fixture's own mtimes and never has to match the real files. A cached `require` leaves that record alone; clearing the cache and requiring the module again records its new mtime, so freshly loaded code is not reported as stale. When the last server for a fixture `sourceRoot` closes, its recorded load-time mtimes are pruned so a long-lived process that opens many fixture servers does not keep them; entries for the project root and other open roots stay. The pruned records for the 16 most recently closed fixture roots are remembered in a bounded cache and restored when that root is reopened, so an edit made while it was closed is still reported as needing a restart instead of being adopted as the loaded build. If a server module is edited while the Studio runs, `GET /health` and `GET /jarvis/status` report `build.restartRequired` and the changed files; the open page shows a banner naming them and asks you to restart Danavam Studio (then reload). If a page asset is edited after the tab loaded, the banner offers a **Reload page** button, which picks up the fresh file and clears the notice by itself because static files are served fresh. The page checks on load, whenever the window regains focus or becomes visible, and every 30 seconds.
- **Local only.** The studio binds to `127.0.0.1`, refuses non-loopback `Host` headers and cross-site requests (a malformed loopback `Host` or port, such as `localhost:abc`, answers `400` JSON instead of crashing the server), serves a Content-Security-Policy that allows scripts only from the Studio itself (`script-src 'self'`, so inline scripts and inline event handlers cannot run) and permits the inline silent `data:` WAV that unlocks browser audio, and sends nothing anywhere except your model provider.

The **Workspace folder** setting limits file and command tools to one folder. The default is the folder where you start the studio. A folder outside that default asks for confirmation once (when you change the field or start a new conversation); accepting the change writes a `workspace` line to `~/.danavam/jarvis/audit.jsonl` with `outcome: "changed"` and `decidedBy: "ui"`, and declining keeps the default. Conversations that already use a wider folder reopen without asking again. While a conversation is using a folder outside the default, a **Wide: `<folder>`** chip stays in the header (the full path is in its tooltip, and clicking it opens the setting), so the wider reach is visible between confirmations rather than only in the Approval log. The API enforces the same rule: `POST /jarvis/session` and `POST /jarvis/chat` return `428` with `code: "workspace_widening"` and the resolved `workingDir` unless the request also sends `allowWidening: true`. Choose a wider folder (for example `C:\`) only when you really want full system reach; approvals still apply.

Local HTTP API (loopback only; a malformed loopback `Host` or port answers `400` JSON; every state-changing request must send `Content-Type: application/json` and pass the same-origin check). `GET /jarvis/events` re-attaches a running turn, so it counts as state-changing and is same-origin too; every other `GET` only reads and stays open to the CLI:

| Route | What it does |
|---|---|
| `GET /health` | Liveness, plus the `build` object: `startedAt`, `time` and `file` (newest Studio source when the server loaded), `restartRequired` with the `changed` server modules since then (shared modules first loaded later are adopted at their load-time mtime, recorded per build root, and watched after that), and `ui` (newest `lib/center-ui/jarvis-studio.*` asset on disk now). |
| `GET /jarvis/status` | Version, default workspace, tool count, model list, approval timeout, limits (`messageChars`, `attachmentChars`, `attachments`, `usageDays`), reconnect settings, and the same `build` freshness object as `/health`. |
| `GET /jarvis/models` | The free-first model list, with provider name, label, free flag, tool support and context window. |
| `GET /jarvis/tools` | Every tool Jarvis can call, with its category, risk and availability (plus the reason an unavailable tool cannot run). |
| `GET /jarvis/sessions` | Recent conversations, newest first, from the `sessions/index.json` summary cache. |
| `GET /jarvis/session?id=` · `POST /jarvis/session` · `PATCH /jarvis/session` · `DELETE /jarvis/session?id=` | Read, create, rename (`{ id, title }`, 200 characters) and delete one conversation. Renaming a running one keeps the live session attached to **Stop** and keeps the new title. Deleting a running one stops its turn and cancels its waiting approvals first, and its final saves do not bring the file back. |
| `GET /jarvis/profile` · `POST /jarvis/profile` | Read or set what Jarvis calls you (`{ name, asked? }`), stored in `~/.danavam/jarvis/profile.json` (`name`, `askedAt`). A name must be 1-40 letters, spaces, `.`, `'` or `-`; an empty `name` with `asked: true` remembers that you skipped the question instead of asking again. Invalid names answer `400`. |
| `POST /jarvis/chat` | Run one turn and stream SSE events. Body: `sessionId`, `text`, optional `attachments`, `workingDir`, `autoApprove`, `model`, `allowWidening`. An empty or too-long message, a bad attachment or a conversation that is already running answers `400`/`409` JSON before the stream starts, so the page restores the draft and chips instead of losing them. Each stream is tied to the turn it starts, so a late close from an old stream cannot detach or stop a newer turn, and each turn ends with exactly one `done` event. |
| `GET /jarvis/events?id=&since=` | Replay a running turn's buffered events after a page reload, and re-attach to it. Every read renews the grace period, so a page that reconnects and is then closed still has its turn stopped after the grace. Same-origin only. |
| `POST /jarvis/stop` | Stop the running turn now and cancel a waiting approval (audited as `cancelled`). Answers `{ stopped: false }` when no turn is running; the page then keeps the saved answer and reports that it had already finished. If the request fails or does not answer within 5 seconds, the page aborts it, reports **Stop not confirmed**, and re-checks the saved transcript four times over the next 10 seconds, then once more whenever the tab becomes visible or the next message is sent, keeping the check armed across a new turn so an old note is confirmed after it ends (announced politely as **Earlier stop confirmed** rather than changing the new turn's status), to update the note and status to **Stopped** if the server did stop the turn; a replayed `stopped` event confirms the temporary note in place instead of adding a second one. |
| `POST /jarvis/approve` | Answer an approval card. Body: `sessionId`, `id`, `approved`, and optionally `alwaysTool` (this tool, this conversation) or `always` (everything). |
| `POST /jarvis/approvals/clear` | Forget the per-tool allow list for one conversation (audited as `cleared`). |
| `POST /jarvis/compact` | Compact one conversation's model history now. |
| `GET /jarvis/voices?refresh=1` | Edge neural voices (`voices`, `source`: `edge` or `builtin`, `defaultVoice`, `maxChars`), with short `friendlyName` labels; answers the built-in list when offline. |
| `POST /jarvis/tts` | Speak text with an Edge neural voice and return `audio/mpeg`. Body: `text` (required, ≤3,000 characters; `400`/`413` otherwise), optional `voice`, `lang`, `gender`, `rate`, `pitch`. An invalid `voice` is ignored and falls back to the language picker or default; `X-Jarvis-Voice` names the voice used. A failed synthesis is retried once with the same text and options; if the retry also fails, answers `503` `{ error, code: "edge_unavailable", retried: true, fallback: "browser" }`; sends the text to Microsoft's Edge read-aloud service. |
| `GET /jarvis/usage?days=N` | Totals plus an N-day trend (1–60, default 7). |
| `GET /jarvis/memory` · `POST /jarvis/memory` | Read facts, or run `add`, `list`, `forget`, `edit`, `search`, `export`, `import`, `forgetAll`. A refused action answers `400`; blank fact text is refused, a blank edit keeps the old fact, and a valid edit replaces the fact in one atomic write under the same id. A fact without a unique id is repaired with a stable id on read and written back. `import` validates and deduplicates the whole array before one write, so a bad entry leaves memory unchanged. |
| `GET /jarvis/audit?limit=&offset=&approved=&autoApproved=&outcome=&countOnly=` | The newest approval decisions first (1-500 per page), the whole-log `total`, and `matched` (decisions passing the filters before the limit). `outcome` is `approved`, `denied`, `timeout`, `cancelled`, `cleared`, `changed` or `settings`; `denied` leaves timeouts, cancellations and settings changes (clears and widenings) out, `approved` leaves settings changes out too, and `settings` selects both kinds of settings change. `approved` and `autoApproved` are legacy boolean filters; `approved=true` leaves settings changes out and `approved=false` leaves clears out, so prefer `outcome`. `offset` pages through the filtered list, newest first. `countOnly=1` returns no rows and only the whole-log total (the closed-panel badge refresh), answered from a cached count while `audit.jsonl` is unchanged. |

A second studio, or any other program holding the port, no longer stops the command: `startJarvisServer` tries the asked-for port, then the next 20, then port 0 (any free port), and reports `port`, `requestedPort`, `movedPort` and `build` (the loaded build time, file, changed server modules and newest page asset). Pass `autoPort: false` to insist on exactly one port — only then does a busy port fail, with `EADDRINUSE`.

Environment variables, honoured both by `danavam jarvis studio` and by running the server directly (`node lib/jarvis-studio-server.js`): `JARVIS_PORT` (default `8084`, and the same search applies), `JARVIS_OPEN=0` (do not open a browser), `JARVIS_LISTEN=1` (open the always-listening window), `JARVIS_WORKDIR` (default workspace). The CLI flags take precedence: `--port`, `--no-open`, `--listen`, `--workdir`, `--turns` (1–25), `--approval-timeout` (ms, ≥1000) and `--host` (loopback names only — anything else is clamped back to `127.0.0.1`).

On Windows, double-click `jarvis-start.bat`, or run `powershell -File jarvis-start.ps1`. Both start `danavam jarvis studio`.

OpenJarvis actions (`init`, `ask`, `gui`, `digest`, …) still need OpenJarvis installed. Jarvis Studio does not.

**OpenJarvis Integration (Local-First Personal AI)**

| Command | What it does |
|---|---|
| `danavam jarvis init --preset <name>` | Initialize OpenJarvis with a preset (morning-digest-mac, morning-digest-linux, morning-digest-minimal, deep-research, code-assistant, scheduled-monitor, chat-simple) |
| `danavam jarvis ask "<question>" [--agent <name>]` | Ask OpenJarvis a question (agents: orchestrator, operative, native_react, deep_research, code_assistant, simple, monitor_operative, native_openhands) |
| `danavam jarvis chat [--agent <name>]` | Interactive chat with OpenJarvis |
| `danavam jarvis gui [--port <n>]` | Start OpenJarvis web UI |
| `danavam jarvis digest [--fresh]` | Run morning digest (email, calendar, health, news) |
| `danavam jarvis doctor` | Check OpenJarvis installation and configuration |
| `danavam jarvis agent list` | List available OpenJarvis agents |
| `danavam jarvis skill install <name> [--source hermes|openclaw]` | Install a skill from Hermes (~150) or OpenClaw (~13,700) |
| `danavam jarvis skill sync <source> [--category <name>]` | Sync skills from a source |
| `danavam jarvis skill optimize [--policy dspy|gepa|ace]` | Optimize skills from trace history |
| `danavam jarvis connect <service>` | Connect to external services (gdrive, github, slack, etc.) |
| `danavam jarvis start|stop|status` | Manage OpenJarvis daemon |
| `danavam jarvis config [get|set]` | View or set OpenJarvis configuration |
| `danavam jarvis eval` | Run evaluations |
| `danavam jarvis bench` | Run benchmarks |
| `danavam jarvis model list` | List available models |
| `danavam jarvis serve [--port <n>]` | Start OpenJarvis API server |
| `danavam research "<query>"` | **Deep research** with multi-hop reasoning and citations |
| `danavam code-assistant "<task>"` | **Code assistant** with execution, file I/O, shell access |
| `danavam morning-digest [--fresh]` | **Morning briefing** from email, calendar, health, news |

OpenJarvis adds local-first personal AI to Danavam:
- **8 built-in agents** for different tasks (orchestrator, operative, native_react, deep_research, code_assistant, simple, monitor_operative, native_openhands)
- **Skills system** with 150+ from Hermes Agent and 13,700+ from OpenClaw
- **Persistent memory** and learning loop that improves from your usage
- **Local model support** via Ollama, vLLM, MLX, Apple Foundation Models
- **Morning digest** with TTS audio from email, calendar, health, news
- **Deep research** with multi-hop web and local document search
- **Code assistant** with code execution, file operations, and shell access
- **Scheduled/monitoring agents** with state persistence

Install OpenJarvis first:
```bash
# macOS/Linux/WSL2
curl -fsSL https://open-jarvis.github.io/OpenJarvis/install.sh | bash

# Windows
irm https://open-jarvis.github.io/OpenJarvis/install.ps1 | iex
```

PyPI's latest OpenJarvis release is 1.0.4; this build was tested against upstream
`main` (`1.0.5.dev338+g6b53aac`), installed with
`pip install --upgrade "openjarvis @ git+https://github.com/open-jarvis/OpenJarvis@main"`.
Either works - `danavam jarvis doctor` reports what is installed, and
`pip install openjarvis==1.0.4` goes back to the release.

Then use it through Danavam:
```bash
danavam jarvis init --preset chat-simple --force
danavam jarvis ask "What's the weather in Tokyo?" --agent orchestrator
danavam research "Compare Redis vs PostgreSQL for caching"
danavam code-assistant "Create a REST API with Express and TypeScript"
danavam morning-digest --fresh
```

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
| **Browser** | `browser.navigate`, `browser.content` (text, links, form fields), `browser.extract`, `browser.click`, `browser.type`, `browser.select`, `browser.hover`, `browser.wait`, `browser.screenshot` (**returns base64 for vision models with `base64: true`**), `browser.eval`, `browser.tabs`, `browser.close`, `browser.console` (console messages and page errors), `browser.network` (failed requests and API calls), `browser.viewport` (screen presets from 320px phones to 1920px desktops, `device: "all"` sweep, overflow + offending elements) |
| **System** | `system.exec` (foreground or `background: true`), `system.process` (list / output / kill background commands), `system.read`, `system.write`, `system.edit` (replace exact text in a file), `system.list`, `system.info` |
| **Composite** | `composite.search_and_click`, `composite.fill_form`, `composite.scrape` (with pagination), `composite.login` |
| **Desktop (Freefall, optional)** | `desktop.observe`, `desktop.act`, `desktop.task`, `desktop.stop`, `desktop.status` |

- **Browser:** the Chrome, Edge or Brave installed on this machine when Danavam can find one, otherwise Playwright's Chromium. One session per conversation. It is **visible by default** wherever there is a desktop (Windows, macOS, Linux with X11/Wayland) and headless in CI, over SSH and in containers; `"headless": true` in the executor config or `DANAVAM_HEADLESS=1` hides it. A visible window **fills the screen's work area** (maximized, never taller than the space above the taskbar); set `"windowMode": "viewport"` for a fixed size. `browser.viewport` tests phones, tablets and desktops and `device: "all"` checks every common screen in one call, then restores the window. It closes when the task is done (`danavam ask`), on `/exit` (chat), or after 10 idle minutes.
- **Works in the browser you already have open:** Danavam can open its own tab in your running Chrome, Edge or Brave (your logins, extensions and window) instead of a separate window. Turn it on once with `danavam browser connect`: it opens `chrome://inspect/#remote-debugging`, where you tick **"Allow remote debugging for this browser instance"**, then click **Allow** when the browser asks. Danavam only drives the tabs it opened (and pop-ups from them): it never reads, changes or closes your other tabs, and closing Danavam's browser closes only its tabs. **It works in one tab:** `browser.navigate` and `browser.click` stay in the current tab, `browser.tabs action=new` reuses it when the URL is already open or the tab limit (4, `maxTabs`) is reached, and a released session keeps one tab for the next task and closes the extras. Without it, Danavam opens a separate visible Chrome/Edge window automatically, so a live browser test never needs a setup step. `danavam browser` shows the current state; `danavam browser mode auto|attach|launch` chooses (`auto` = your browser when it allows it, else a separate window; `DANAVAM_BROWSER` does the same). `danavam browser connect --wait 120` changes how long the connect step waits for you (default 120 seconds).
- **Danavam tab icon:** a tab Danavam drives shows the Danavam icon as its favicon, with a spinning ring while Danavam is working on it, so you can find it in a full tab strip. The page's own icon comes back when Danavam hands the tab back.
- **You can see when Danavam is in control:** in a visible browser (`headless: false`), every tab Danavam drives has a glowing orange frame, a **"Danavam is controlling this tab"** badge at the top right showing the current action (Clicking, Typing…), and a pointer that glides to each element before it is clicked or typed into. The overlay ignores your mouse, is left out of page text and screenshots, and can be turned off with `"showOverlay": false` in the executor config.
- **Vision / image reading:** `browser.screenshot` can return the image as a base64 data URI (`base64: true`) so vision-capable models (GPT-4o, Gemini, etc.) can "see" the page. The model gets the screenshot as an image block in the tool result, not just a file path. Models without vision still get a text summary.
- **Shell:** PowerShell on Windows (common Unix commands such as `ls`, `cat`, `pwd`, `grep`, `rm`, `mkdir`, `touch` are translated; `a && b` runs `b` only if `a` succeeded), `sh` elsewhere. Commands return `stdout`, `stderr` and the real `exitCode`, and run without opening a console window.
- **Finished work is closed:** when a command finishes or times out, every program it started is stopped too — including windows opened with `start`, `Start-Process` or a detached child (a Windows Job Object; a process group on macOS/Linux). Servers and watchers run with `background: true`; the AI reads their output or stops them with `system.process`, and they stop when the task ends, when the proxy stops, or after 30 minutes (`backgroundMaxMs`).
- **Claude Code delegation:** if Claude Code is installed, composite tasks can be delegated to it.
- **Command Center Chat:** the browser Chat tab starts the installed Claude Code CLI. It runs Claude Code's own tools under Claude Code's permission mode, plus Danavam's browser tools through a local MCP server, so it can open a visible Chrome/Edge window automatically for live tests. **Full access** is a confirmed toggle; when Freefall is ready, Full access also adds the five `desktop.*` tools to that MCP server (Safe and Plan never get them). See [Chat tab](#chat-tab-real-claude-code-in-the-browser).
- **Desktop (Freefall, optional):** after `danavam freefall install`, the AI can see the whole desktop (`desktop.observe`), control mouse and keyboard (`desktop.act`), or hand a goal to Freefall's vision agent (`desktop.task`). `desktop.act` and `desktop.task` always ask for `desktop-control` approval, risky targets such as send/delete/pay are refused, screenshots are returned as images only to vision models and reduced to a text summary for text-only requests and Jarvis turns, and stopping a session or deleting a conversation kills its desktop tasks. Claude Code (`claude danavam` and the Chat tab) gets the same desktop tools in Full access and logs those auto-approvals with `decidedBy: "auto-approve"`. See [Desktop automation](#desktop-automation-optional-freefall-add-on).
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
| **Loopback only** | The proxy listens on `127.0.0.1:8083`; other computers can't reach it. `DANAVAM_BIND_HOST` can widen that, but then `DANAVAM_PROXY_TOKEN` is required and the proxy refuses to start without one |
| **Token required** | Proxies started by Danavam require a random 48-character token (`~/.danavam/proxy-token`, owner-only). Danavam mode and `danavam ask` use it automatically |
| **Web pages blocked** | Browser `Origin` requests are rejected (no CSRF from websites); `Host` is checked (no DNS rebinding) |
| **File sandbox** | File tools and command working directories stay inside the working folder. `../`, absolute paths and symlink/junction escapes are rejected |
| **Two confirmations before any delete** | Before the AI runs any command that deletes (`del`, `rm`, `rd`, `Remove-Item`, `git clean`, `rmtree`, `reg delete`…), a red **"Danavam wants to DELETE"** window shows the exact command and folder; it runs only if you click the red button in **both** steps. Enter/Esc = Cancel; no answer in 2 minutes, or no desktop, = Cancel. CLI deletes (`keys delete`, `team delete`, `profile --delete`, `uninstall --purge`) ask twice behind a red alert too (`--yes` for scripts) |
| **Command guard** | Catastrophic commands are always blocked, even with an allow-all list and even when wrapped in `cmd /c "…"`, `powershell -Command`, `bash -c`, escaped (`d^el`) or base64-encoded: recursive deletes of a drive, top-level folder or user profile, `diskpart`/`format`/`bcdedit`, deleting backups or registry hives, shutdown/restart. It is a safety net, not a sandbox: for untrusted use set an `allowedCommands` allow-list |
| **Safe URLs** | The browser opens only `http`, `https`, `about` and `data` URLs — never `file://`, `chrome://` or `javascript:` |
| **SSRF guard** | The browser tools refuse private, loopback and link-local addresses — every numeric form, and names that *resolve* there (`localtest.me`, `127.0.0.1.nip.io`, a cloud metadata alias), so a page cannot talk the AI into reading an internal service. Only a loopback server Danavam started itself is allowed, and only that exact origin. `DANAVAM_ALLOW_LOCALHOST=true` for local development, `DANAVAM_SSRF_GUARD=off` to disable |
| **No shell injection** | Prompts delegated to Claude Code go over stdin, never through a shell command line |
| **Keys** | Stored only on your machine with owner-only permissions; masked in output; never in backups or logs; passwords are never returned by `composite.login` |
| **Normal Claude isolation** | Danavam mode never writes proxy variables to `~/.claude/settings.json`, the PowerShell profile, or Windows user/machine environment variables. `danavam claude off` removes stale ones, and `danavam claude status` / `danavam doctor` detect a hidden redirect |
| **Opt-in autostart** | Nothing starts at login unless you say yes (`danavam autostart enable`) |
| **Rate limit** | 600 requests/minute per client by default |
| **Desktop control is opt-in and approved** | Without a Freefall checkout, Danavam has no desktop tools. With it, `desktop.act` and `desktop.task` always ask first (`desktop-control`), Freefall's SafetyGate refuses risky targets such as send, delete, pay and credentials, no task-pipeline agent role has the `desktop` permission, and `desktop.task` is killed with its child process tree on timeout, stop or conversation delete |
| **No telemetry** | No analytics, no cloud sync; requests go only to the provider you chose |

`danavam doctor` prints the live security posture. Report vulnerabilities privately — see [SECURITY.md](./SECURITY.md).

> **Remember:** the AI can do what you ask it to *inside its folder* — create, edit and delete files and run commands. Run `danavam ask` in the folder you want it to work in, and use git so you can review changes.

---

## Troubleshooting

Start with **`danavam doctor`** — it detects most problems and prints the fix.

Its **Disk space** check reads the volume your home folder is on with `fs.statfsSync`, so it needs no `wmic` (removed from Windows 11 24H2 and later) and no `df`. Its **Local proxy** check tries `/health` twice, 3 seconds then 10, so a busy machine does not get told to start a proxy that is already answering.

| Problem | Fix |
|---|---|
| `danavam: command not found` | The npm global folder isn't on `PATH`. Run `npm prefix -g`, add it (Windows) or its `bin` (macOS/Linux) to `PATH`, reopen the terminal |
| `claude danavam` not recognised | Open a new PowerShell window or run `. $PROFILE.CurrentUserAllHosts`; anywhere else use `danavam launch claude` |
| Proxy not running / connection refused | `claude danavam` now auto-starts it; or run `danavam proxy start`, then `danavam logs` |
| "Port 8083 is in use" | Another program uses it: `DANAVAM_PORT=8090 danavam proxy start` (set `DANAVAM_PORT` permanently) |
| 401 / "invalid token" in Danavam mode | The token changed (proxy restarted). Exit and restart `claude danavam` |
| Key rejected | `danavam validate claude nvidia`; create a new key and run `danavam claude nvidia` |
| Model not found (404) | `danavam models --check`, then `danavam claude nvidia -m <model-id>` |
| Rate-limited (429) | Free tiers have limits; wait a minute or pick another model |
| `claude danavam` says "command not found" (or Claude treats `danavam` as a prompt) | Install Claude Code, then run `danavam claude install` and open a new terminal. `danavam claude status` shows both. [Details](#installing-claude-code) |
| Browser tools unavailable | `danavam setup` (downloads Chromium) or `npx playwright install chromium`. In terminal Danavam mode, run `danavam claude auto on` once to refresh `claude danavam` and `~/.danavam/browser-mcp.json` |
| Chat tab opens a separate browser window | That is normal and automatic: the chat uses the installed Chrome/Edge with a Danavam overlay. To use your everyday Chrome profile instead, run `danavam browser connect` once, tick "Allow remote debugging for this browser instance", then click Allow |
| A browser tool says it needs Full access | Click, type, select and page `eval` are off in Safe mode. Tick **Full access** in the chat header (or start the chat with Full access) when you trust the folder and the page |
| First browser start takes ~1 minute (Windows) | Antivirus scans the browser on its first launch after install/update; later starts take ~1 s |
| "Path is outside the working directory" | Expected: the AI may only touch files in its folder. Run from that folder or use `danavam ask -d <folder>` |
| `claude` shows a Claude model but uses NVIDIA/Groq/OpenAI | `danavam claude off`, open a **new terminal**, run `claude`; confirm with `danavam claude status`. Do **not** set `ANTHROPIC_MODEL` — it hides the redirect instead of removing it. [Details](#claude-code-normal-mode-vs-danavam-mode) |
| `claude` says OAuth expired / weekly limit | That's normal Claude's own login/plan, not Danavam. `claude auth login`, or use `claude danavam` meanwhile. The Chat tab's Claude login also shows Claude's reset time; free Danavam settings still work |
| Google Drive / Claude Docs missing in Danavam mode | Expected — claude.ai connectors need normal `claude` |
| Site shows a captcha / bot check | The site's own protection; Danavam never bypasses captchas |
| Old `danavam-proxy.bat` in your Startup folder | Left by an early test build: `danavam autostart disable` removes it (`enable` replaces it with a hidden launcher) |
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
     NVIDIA NIM · Groq · OpenAI · OpenRouter
```

- Translates Anthropic Messages ↔ OpenAI Chat Completions: system prompts, images, tool calls, `stop_sequences`, and real Anthropic SSE streaming.
- Runs a tool loop (up to 25 steps) for clients without tools; streaming clients receive only the final answer, never internal `tool_use` blocks. The `x-danavam-tools` response header lists the tools used.
- Compacts long conversations before the model's limit, with a visible notice and an `x-danavam-context` header.
- Runs a real multi-agent debate automatically when the latest user prompt clearly asks for one (see [Automatic debates](#automatic-debates-in-any-client)), then gives the final positions to the main assistant. Clear requests only; off with `DANAVAM_AUTO_TEAM=0`.
- Maps provider errors to Anthropic error types (`authentication_error`, `rate_limit_error`, …) and aborts the upstream request when the client disconnects.
- Endpoints: `POST /v1/messages`, `GET /v1/models`, `GET /health` (no token), `GET|POST /v1/danavam/control`, `GET /v1/tools`, `POST /v1/tools/execute`, `GET /v1/tools/capabilities`, `GET /v1/tools/history`, `GET|POST /v1/tools/config`.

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
| `"danavam_auto_team": false` | Skip the automatic debate for this request (same as header `x-danavam-auto-team: off`) |
| `"max_tool_turns": 5` | Limit tool steps (1–25, default 10) |
| `tools: [...]` | Your own tools: returned to you as `tool_use`, never executed by Danavam |
| `x-danavam-workdir: <dir>` | Folder the tools work in (must exist) |
| `x-execution-strategy: shell\|playwright\|claude` | Force an engine for this request |
| `"stream": true, "danavam_progress": true` | Live progress: `danavam_progress` SSE events (`turn`, `text`, `tool_start`, `tool_end`, `pausing`, `paused`, `resumed`, `done`) while tools run, then the normal Anthropic events. Secrets are redacted; `: ping` comments keep a silent stream alive |
| `"danavam_close_when_done": 3000` | When the response ends, close this session's browser (after 3000 ms; `true` = at once) and stop its background commands. A cancelled request closes at once |
| `x-session-id: <id>` | Session for the browser and background commands (default `default`). A client that disconnects mid-task stops the command its session is running |

`POST /v1/sessions/close` with `{"sessionId":"<id>"}` closes a session's browser, background commands and running command on demand. `GET /health` reports `browser.headless`, `browser.open_sessions`, `background_processes` and `capabilities.desktop` (Freefall availability, version and reason when unavailable).

`GET /v1/danavam/control?sessionId=<id>` reports whether a run is active. `POST /v1/danavam/control` with `{"sessionId":"<id>","action":"pause"}`, `"resume"` or `"toggle"` pauses at the next safe point and continues the same request; a running model answer or tool finishes first. The HTTP response stays open while paused, so no step is repeated and no tokens are spent twice. `action: "status"` is the default.

### Executor configuration

`danavam executor config` edits `~/.danavam/executor-config.json`: preferred strategy, browser (chromium/firefox/webkit), headless, browser window mode (`windowMode`: `maximized` by default, or `viewport` for a fixed size), browser tab limit per session (`maxTabs`, default 4, 1-12), `showOverlay` (the "Danavam is controlling this tab" frame and pointer in a visible browser; default on), timeouts, `backgroundMaxMs` (longest a background command may run; default 30 min), working directory, `allowedCommands` (allow-list; `/regex/` supported), `blockedCommands`, fallback behaviour, and `autoTools` (set `false` to disable built-in tools in the proxy). It also accepts `autoTeam` (`false` disables automatic debates), `autoTeamMaxAgents` (2-5, default 3) and `autoTeamMaxRounds` (1-5). `browserExecutable` is an advanced path to Chrome, Edge or Brave for visible Chromium launches; auto-detected by default, and only known browser executables are accepted. Apply changes with `danavam proxy restart`.

Context window defaults: 100,000 tokens, warning at 70 %, auto-compact at 85 %, keep 5 recent turns, strategy `smart` (also `summarize`, `mask`, `trim-oldest`, `keep-recent`). Change with `danavam executor context config`.

**Compaction strategies:**
- `smart` (default): summarizes old turns, keeps recent turns and tool call/result pairs together
- `summarize`: same as smart but focuses on LLM-style narrative summaries
- `mask` (new): **observation masking** — replaces old tool results with concise placeholders (e.g. `[MASKED BROWSER RESULT] 5,240 characters omitted`). Cheaper and faster than summarization; preserves tool names and key metadata. Based on JetBrains 2025 research showing 52% cost reduction with better solve rates.
- `trim-oldest`: removes oldest complete conversation steps
- `keep-recent`: keeps only the most recent N turns

**Manual compaction:**
- In chat: `/compact [smart|summarize|mask|trim|keep]` — compact the current session
- CLI: `danavam compact [sessionId] --strategy <type> --target <ratio>` — compact any running session
- API: `POST /v1/danavam/control` with `{"action": "compact", "strategy": "mask"}`

### AI teams

Several AI roles work on one task in turn; each sees the task and the previous answers. Add `--rounds N` to turn it into a back-and-forth debate: every agent speaks in every round, sees every earlier round, and must agree or disagree before refining its position.

```bash
danavam team list
danavam team run review   --task "review src/auth.js for security bugs"
danavam team run research --task "Redis vs PostgreSQL for caching" --rounds 3
danavam team run feature  --task "add a /health endpoint" --model moonshotai/kimi-k3.1-pro
danavam team build        # your own team: roles, provider/model/effort, rounds
```

Presets: `pair`, `review`, `feature`, `debug`, `research`, `full`. They use your Danavam provider and model unless you pass `--provider`/`--model`. Teams are saved in `~/.danavam/teams/`, transcripts in `~/.danavam/sessions/`. The keyless local `ollama` provider also works for a team when its daemon is running (models default to `llama3.1`; set `OLLAMA_API_URL` or `OLLAMA_HOST` to another endpoint). Provider calls made by a team are recorded in `danavam usage`.

`--rounds` is 1-5 (default 1). Each round calls every agent again (3 agents × 3 rounds = 9 calls), and older answers are shortened in the prompt so a long debate still fits the model's window. The transcript keeps every round (`roundCount`, `rounds[]`, and a flat `results[]`). A saved team can set its own default rounds in `danavam team build`; `--rounds` overrides it.

A team member can also use an OpenAI-compatible endpoint through the usual `GROQ_API_URL`, `OPENAI_API_URL`, `NVIDIA_API_URL`, `OPENROUTER_API_URL` or `ANTHROPIC_API_URL` override, so another gateway or local router can join the team.

#### Background debates

`--detach` starts the debate in a background worker and returns at once. The terminal can close; the worker keeps going.

```bash
danavam team run research --task "Redis vs PostgreSQL" --rounds 3 --detach
danavam team status team-research-abc123
danavam team logs   team-research-abc123 -f
danavam team stop   team-research-abc123
danavam team runs
```

Runs live in `~/.danavam/team-runs/<id>/` (`run.json`, `events.jsonl`, `worker.log`), and the full transcript is written to `~/.danavam/sessions/` when the run finishes. `--json` works with `--detach`, `status`, `logs` and `runs` for scripts. `team stop` marks a run stopped and ends its worker at once; a run that already finished is returned unchanged. Discussion teams are text-only. For work that edits files, runs commands and needs approvals, use `danavam task run` instead.

#### Automatic debates in any client

You do not need to run a command. When the latest prompt clearly asks for several independent opinions, the proxy runs a real debate first, then gives the final positions to your normal assistant as expert input. The assistant still does the work with its own tools, so code changes, file edits and approvals behave exactly as before.

Clear requests trigger it, for example:

- `check this 3 times`, `check it twice`, `test this 2x`
- `do a multi-agent debate about this design`
- `ask 3 different AI models`
- `use the review team on this pull request`
- `second opinion on this`
- `from different perspectives`

The answer starts with `🤝 3 agents · 2 rounds` (the counts reflect the real run). By default it uses 2 rounds and at most 3 agents. An explicit count in the prompt wins up to 5 agents and 5 rounds; `DANAVAM_AUTO_TEAM_MAX_AGENTS` / `autoTeamMaxAgents` can set a lower operator cap. The debate is cached for 30 minutes per session and per whole user turn (the text plus its recent context), so later tool turns and retries do not pay for it twice. Two identical requests that arrive together share one debate instead of starting it twice; if one client disconnects, the other keeps its answer, and the debate stops only when every waiting request is gone.

This is deliberately conservative. Ordinary prompts such as `review this code` do not trigger it, code blocks are ignored, questions such as `explain multi-agent systems` are ignored, and `just one AI` / `no debate` / `use 1 agent` turn it off. Execution-style prompts like `run the tests 3 times`, `execute the script twice`, or `do 2 rounds of CI` do not trigger a debate — only clear inspection requests (`check`, `review`, `verify`, `audit`) with a count do. Debate agents are text-only: they have no tools and no approval rights.

Automatic debates send the current request and a short slice of recent conversation to every provider the chosen agents use. If your main model is Anthropic and you also configured NVIDIA or Groq, that text goes to those providers too. Team calls are recorded in the same `danavam usage` ledger as normal requests. If that sharing is not acceptable, turn the feature off or lower the agent cap.

**Provider selection:** Automatic debates prefer your configured free-tier models (sorted by quality) to minimize cost. The first agent uses your main provider/model when possible; remaining agents get diverse provider/model pairs from your configured keys, each with a fallback pair. If a saved team names a provider without a key on this machine, that agent falls back to the configured pool instead of failing.

It works in every client that sends requests through the Danavam proxy:

- Claude Code (`claude danavam` or Danavam mode)
- `danavam ask` and `danavam chat`
- the Command Center Chat tab
- opencode and any Anthropic SDK client pointed at the proxy

Turn it off globally with `DANAVAM_AUTO_TEAM=0` or `"autoTeam": false` in `~/.danavam/executor-config.json`. Lower the cost with `DANAVAM_AUTO_TEAM_MAX_AGENTS=2` and `DANAVAM_AUTO_TEAM_MAX_ROUNDS=2`. A single request can opt out with the header `x-danavam-auto-team: off` or `"danavam_auto_team": false` in the body. Internal title and summary requests never start a debate.

##### opencode

opencode speaks the Anthropic Messages API, so it can use the same proxy and gets automatic debates with no extra setup. Add a custom provider to `opencode.json` (global: `~/.config/opencode/opencode.json`, or per project). Current opencode uses `providers`, `package` and `settings`:

```json
{
  "$schema": "https://opencode.ai/config.json",
  "providers": {
    "danavam": {
      "name": "Danavam",
      "package": "@opencode/ai/providers/anthropic-compatible",
      "settings": {
        "baseURL": "http://127.0.0.1:8083/v1",
        "apiKey": "{file:~/.danavam/proxy-token}"
      },
      "models": {
        "claude-sonnet-5-5": {
          "name": "Danavam (configured model)",
          "capabilities": { "tools": true }
        }
      }
    }
  },
  "model": "danavam/claude-sonnet-5-5"
}
```

The `claude-sonnet-5-5` model name is a routing label: the proxy maps any `claude-*` model to the provider and model you chose in `danavam setup`. `capabilities.tools` keeps opencode's tool calls enabled. If you changed `DANAVAM_PORT`, change the URL too. Keep `/v1` in `baseURL`: the Anthropic adapter appends `/messages`. Start the proxy with `danavam proxy start` before opening opencode. Tool calls come back to opencode, which keeps its own permissions; the debate runs in the proxy before the first answer.

Older opencode (V1) reads the same file but uses `provider`, `npm` and `options`:

```json
{
  "$schema": "https://opencode.ai/config.json",
  "provider": {
    "danavam": {
      "npm": "@ai-sdk/anthropic",
      "name": "Danavam",
      "options": {
        "baseURL": "http://127.0.0.1:8083/v1",
        "apiKey": "{file:~/.danavam/proxy-token}"
      },
      "models": {
        "claude-sonnet-5-5": { "name": "Danavam (configured model)" }
      }
    }
  },
  "model": "danavam/claude-sonnet-5-5"
}
```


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
| `DANAVAM_HEADLESS` | visible on a desktop | `1` hides the browser, `0` shows it (the executor config's `headless` wins) |
| `DANAVAM_BROWSER` | `auto` | `auto` \| `attach` (your open browser) \| `launch` (Danavam's own window); same as `danavam browser mode` |
| `DANAVAM_CDP_URL` | detected | Local Chrome DevTools endpoint for `attach` mode |
| `DANAVAM_FREEFALL_HOME` | auto | The Freefall checkout Danavam drives (fallback: a sibling `freefall/` folder in the repo, then `~/.danavam/freefall`). Also the target of `danavam freefall install` |
| `DANAVAM_FREEFALL_PYTHON` | auto | Python interpreter for `lib/desktop/bridge.py` (fallback: `<checkout>/.venv`, then `PATH`) |
| `DANAVAM_FREEFALL_BIN` | auto | `freefall` CLI executable used by `desktop.task` (fallback: `<checkout>/.venv`, then `PATH`) |
| `DANAVAM_FREEFALL_DISABLED` | off | `1` / `true` hides the desktop tools and disables the adapter; the 26 base tools stay |
| `DANAVAM_FREEFALL_SESSION` | on | `0` / `false` makes `desktop.task` use the old one-shot `freefall run` path instead of a v1 session. That path cannot ask the user about a risky step and reports nothing until it exits |
| `DANAVAM_FREEFALL_VERBOSE` | off | `1` prints the raw `desktop.task` output in `danavam freefall task` |
| `DANAVAM_CACHE_DIR` | `~/.danavam/cache` | Where the Windows process-cleanup helper is cached |
| `DANAVAM_AUTO_TOOLS` | `1` | `0` disables built-in tools in the proxy |
| `DANAVAM_AUTO_TEAM` | `1` | `0` disables automatic prompt-driven team debates in the proxy |
| `DANAVAM_AUTO_TEAM_MAX_AGENTS` | `3` | Upper bound for automatic debate agents (2-5) |
| `DANAVAM_AUTO_TEAM_MAX_ROUNDS` | `5` | Upper bound for automatic debate rounds (1-5) |
| `DANAVAM_EXPERIENCE` | `1` | `0` disables the local experience journal and its learned hints |
| `DANAVAM_UPSTREAM_TIMEOUT_MS` | `600000` | Provider request timeout (the whole request, body included) |
| `DANAVAM_UPSTREAM_FIRST_BYTE_MS` | `180000` | How long a provider may take to send its **response headers** before Danavam gives up on that model and tries the next one. A queued free NIM can accept a request and then say nothing; without this cap the only limit was `DANAVAM_UPSTREAM_TIMEOUT_MS`, so a dead model meant ten minutes of silence. Raise it if you are happy to wait for a slow model; it is clamped to `DANAVAM_UPSTREAM_TIMEOUT_MS` |
| `DANAVAM_PROXY_TOKEN` | generated | Use your own token |
| `DANAVAM_BIND_HOST` | `127.0.0.1` | Interface to bind. Anything other than loopback **requires `DANAVAM_PROXY_TOKEN`**; without it the proxy refuses to start, because reaching the proxy means reaching the shell and browser tools |
| `DANAVAM_ALLOW_ORIGINS` | none | Browser origins allowed to call the proxy |
| `DANAVAM_ALLOWED_HOSTS` | localhost | Extra `Host` names (reverse proxies, containers) |
| `DANAVAM_RATE_LIMIT` | `600` | Requests per minute per client |
| `DANAVAM_SSRF_GUARD` | `on` | `off` lets the browser tools open private and loopback addresses |
| `DANAVAM_ALLOW_LOCALHOST` | `false` | `true` lets the browser tools open this machine (`localhost`, `127.0.0.1`, `::1`), including names that resolve there |
| `DANAVAM_PROXY_URL` | `http://127.0.0.1:8083` | Proxy URL the OpenJarvis bridge uses (`lib/openjarvis_patch.py`) |
| `DANAVAM_CONFIG_PATH` | `~/.danavam/executor-config.json` | Alternate executor config |
| `DANAVAM_SKIP_LAUNCHER` | — | `1` = don't edit the PowerShell profile |
| `DANAVAM_DEBUG` | — | `1` = print full error stacks |
| `DANAVAM_LOG_LEVEL` | `info` | Log level: `debug`, `info`, `warn`, `error`, `silent` |
| `DANAVAM_LOG_CONSOLE` | `0` for the `danavam` CLI, `1` for the proxy server | `1` = also print structured log lines to the console. The CLI keeps them out of its own output, so `--version`, `--json` and the self-test report stay clean; the log file always has them |
| `DANAVAM_LOG_FILE` | `1` | `1` = log to file, `0` = disable file logging |
| `DANAVAM_LOG_JSON_CONSOLE` | `0` | `1` = output structured JSON to console |
| `DANAVAM_LOG_DIR` | `~/.danavam/logs` | Custom log directory |
| `DANAVAM_LOG_MAX_SIZE` | `8388608` | Max log file size in bytes (8 MB) |
| `DANAVAM_LOG_MAX_FILES` | `5` | Number of rotated log files to keep |

Provider keys can also come from the standard `GROQ_API_KEY`, `NVIDIA_API_KEY`, `OPENAI_API_KEY`, `OPENROUTER_API_KEY` and `ANTHROPIC_API_KEY` variables. `GROQ_API_URL`, `NVIDIA_API_URL` and the other `*_API_URL` variables point a provider at a compatible endpoint.

### Non-interactive / scripted setup

| `setup` option | Meaning |
|---|---|
| `-p, --provider <id>` | `nvidia`, `groq`, `openai`, `openrouter` or `anthropic` |
| `-k, --key <key>` | API key; `-` reads it from stdin (or set `DANAVAM_API_KEY`) |
| `-m, --model <id>` | Model id (default: the provider's recommended model) |
| `-t, --tool <tool>` | Tool to configure: `claude`, `aider`, `cursor` or `continue` (default `claude`) |
| `--autostart` / `--no-autostart` | Start the proxy at login / do not ask about it |
| `--no-browser` | Skip the Chromium download (browser tools will be unavailable) |
| `--no-verify` | Do not test the key against the provider |
| `--no-test` | Skip the self-test at the end |
| `-y, --yes` | Never prompt; use defaults and saved values |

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

**Is Danavam free?** Yes (MIT). Your provider may charge; NVIDIA NIM and Groq have free tiers, and Ollama is free and local.

**Does Danavam send my code anywhere?** Only to the provider you chose, only what the conversation contains. No telemetry.

**Will it replace my normal `claude`?** No. `claude` stays normal; Danavam runs only with `claude danavam`.

**How do I run normal Claude Code (with my Anthropic subscription) after installing Danavam?**

Run this once:

```bash
danavam claude off
```

Then **open a new terminal** and run `claude`. That is normal Claude Code with your own Anthropic login.

`danavam claude off` removes every Danavam-owned redirect:

- proxy variables from `~/.claude/settings.json`,
- stale `ANTHROPIC_BASE_URL`, `ANTHROPIC_AUTH_TOKEN` and `ANTHROPIC_API_KEY` from the Windows user environment,
- a non-Claude model left in `~/.claude/settings.json`.

Verify with `danavam claude status` (must say `Normal (Anthropic): ACTIVE`) or `danavam doctor` (the `Normal Claude env` check must be clean).

**Do not use `ANTHROPIC_MODEL=claude-opus-5` as a fix.** It changes only the model name Claude Code shows. If `ANTHROPIC_BASE_URL` still points at `127.0.0.1:8083`, the request still goes to NVIDIA/Groq/OpenAI behind a Claude-looking UI. This was the cause of a real production bug: a persisted Windows user variable redirected every plain `claude` to Danavam's proxy.

To use Danavam again later:

```bash
danavam claude nvidia    # or groq, openai, etc.
claude danavam           # explicit Danavam mode
```

**Do I have to set up again after a reboot?** No. Settings are saved. The proxy restarts at login if you enabled autostart; otherwise `danavam ask` and `claude danavam` start it automatically when needed (or run `danavam proxy start` manually).

**Where are my keys?** In per-tool files under your home folder (owner-only). `danavam config` lists them masked.

**How do I update?** From GitHub: `npm install -g github:hemant-rao/danavam`. From npm after the first release: `npm update -g danavam`. Then run `danavam proxy restart`.

**Can it run in CI?** Yes with `danavam setup --yes --no-browser`; browser/shell tools are meant for developer machines.

---

## For developers

```
bin/cli.js                 the `danavam` command and setup wizard
lib/autostart.js           opt-in login autostart (Windows/macOS/Linux)
lib/selftest.js            `danavam selftest`: local test site, mock provider, live checks
proxy/server.js            Anthropic ↔ OpenAI proxy, tool loop, health, tool API
proxy/smart-executor.js    26 tools (+5 optional Freefall desktop tools), routing, sandbox, command guard, approvals, context manager
proxy/browser-overlay.js   "Danavam is controlling this tab" frame, badge, pointer and tab icon
proxy/chrome-attach.js     work in a new tab of the user's open Chrome/Edge/Brave
proxy/delete-confirm.js    red two-step "Danavam wants to DELETE" dialog
proxy/process-control.js   Windows Job Objects / process groups: nothing a command starts outlives it
lib/desktop/index.js       optional desktop adapter: finds the Freefall checkout, registers the five desktop.* tools, runs Freefall tasks
lib/desktop/bridge.py      one-shot Freefall bridge: screen capture + live mouse/keyboard input
lib/desktop/install.js     `danavam freefall install`: clone Freefall, build its virtualenv, verify with the same probe
lib/desktop/session.js     Danavam as a Freefall v1 client: owner proof, frames, commands, live progress, confirm.request -> Danavam approval

lib/agents.js              12 agent roles and their permissions
lib/approvals.js           which actions need a human, and how they are approved
lib/task-cli.js            `danavam task`, `agents`, `qa`, `improve`, `center`, `schedule`
lib/orchestrator.js        autonomous task pipeline (plan → implement → validate → QA → review)
lib/agent-loop.js          one agent turn: model call, tools, context fitting
lib/task-store.js          task state machine, journal, checkpoints, approvals (~/.danavam/tasks)
lib/discovery.js           project discovery: frameworks, routes, declared checks
lib/validation.js          runs the project's own lint/typecheck/test/build commands
lib/llm.js                 model router: providers, capabilities, retries, fallback
lib/tool-registry.js       every tool's permissions, risk, idempotency and timeout
lib/tool-gateway.js        per-agent permissions, backups, change manifest
lib/browser-qa.js          Playwright QA: dev server, console/network, screenshots, mobile
lib/experience.js          local experience journal, lessons and suggestions
lib/report.js              task reports, diffs and evidence
lib/redact.js              removes secrets from logs and reports
lib/command-center.js      local dashboard API (+ lib/center-ui/)
lib/chat-store.js          chat transcript and settings on disk (~/.danavam/chats)
lib/claude-chat.js         runs the installed Claude Code CLI and parses stream-json
lib/claude-launcher.js     the managed `claude danavam` PowerShell/cmd wrapper
lib/chat-service.js        one live Claude turn per chat, persistence, browser events
lib/browser-mcp.js         stdio MCP server: Danavam browser tools for Chat and `claude danavam`
lib/browser-tools.js       Safe/Full browser tool split for Chat and `claude danavam`
lib/scheduler.js           cron / interval / watch / git / webhook triggers
scripts/install.*          installers (Node.js check → npm install → danavam setup)
test/                      node:test suites (proxy, executor, security, CLI, platform, orchestration, browser QA, Command Center…)
```

```bash
npm install
npm test                 # unit + integration tests
npm run selftest         # live test on this machine
npm audit --omit=dev
npm run test:slow        # browser QA, slow attach, integration, orchestrator
npm pack --dry-run       # list the files that will ship

# Install this checkout exactly as npm will install it
npm pack                 # builds danavam-1.4.0.tgz
npm install -g ./danavam-1.3.0.tgz
danavam --version        # must print 1.3.0
```

`npm test` does **not** cover everything: `test/browser-qa.test.js` and
`test/attach-slow.test.js` register no tests unless `DANAVAM_SLOW_TESTS=1`, so a
run that says "0 skipped" has still not exercised browser QA. Run
`npm run test:slow` before a release.

`prepublishOnly` reruns the tests and the production audit. CI runs the full suite, `npm audit --omit=dev` and `npm pack --dry-run` on Node 22 and 24 for Linux, macOS and Windows (`.github/workflows/ci.yml`). See [PUBLISHING.md](./PUBLISHING.md) and [CHANGELOG.md](./CHANGELOG.md).

The `files` list in `package.json` ends with `"!**/__pycache__/**"` and
`"!**/*.pyc"`. The OpenJarvis helpers in `lib/` are Python, so running them
leaves bytecode next to them; `.gitignore` cannot keep that out of the
package, because npm's `files` whitelist overrides the ignore files for the
folders it names. Keep both negations, and check `npm pack --dry-run` for
`__pycache__` before publishing.

For AI agents and new developers, start with [AGENTS.md](./AGENTS.md) and [docs/AI-READING-MAP.md](./docs/AI-READING-MAP.md). They explain the code map, the flows and the shortest reading path. Both files ship with the npm package, so an AI assistant installed next to Danavam can read them.

> **Rule for every change:** update `README.md` and add a dated entry to `MEMORY.md` in the same change. Update `docs/AI-READING-MAP.md` when the file map changes, and `CHANGELOG.md` for user-visible changes. A future AI reads these files first, so nothing should have to be rediscovered. See [AGENTS.md](./AGENTS.md).

---

## Build on Danavam — contributions welcome

Danavam is a base you can build on. If you are a developer, a team or a company, you do not need permission to use this code, add features, or build a product on top of it.

If you build something useful, please send it back:

1. Fork the repo and create a branch.
2. Make a focused change. Add or update tests. Keep the existing style.
3. Run `npm test`.
4. Push the branch and open a pull request with a short explanation.

I will review good pull requests and merge them. Small fixes, new tools, better provider support, docs, tests, translations and real-world bug reports are all welcome. If you are planning a large change, open an issue first so we can agree on the direction.

Teams: if your company builds an internal tool, an integration or a product on Danavam, you are welcome to do that. A pull request back to the core project is appreciated, but not required by the MIT license.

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
