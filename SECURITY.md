# Security policy

Danavam is a local developer tool. It stores API keys on your machine, runs a loopback proxy, and lets an AI model drive a browser and run shell commands on your behalf. Those capabilities are intentional. This file describes exactly what Danavam does, how it is protected, and how to report a problem.

## Supported versions

| Version | Supported |
|---|---|
| 1.0.x | Yes — first public release (2026-12-03) |

Only builds published on npm from 2026-12-03 onward are supported. Development snapshots made before the public release are not supported; run `npm install -g danavam` to get the released build.

## Reporting a vulnerability

Please **do not open a public issue** for a security problem. Use GitHub's private vulnerability reporting:

<https://github.com/hemant-rao/danavam/security/advisories/new>

Include the affected version (`danavam --version`), OS and Node.js version, reproduction steps or a proof of concept, and the impact you see. Reports are acknowledged on a best-effort basis; a fix and disclosure timeline will be agreed with the reporter.

## What Danavam does

- Saves provider keys in per-tool files under your home folder and `~/.danavam/` with owner-only permissions (`0600` where the OS supports it). Keys are masked in all output, never written to logs and never included in `danavam export`.
- Runs a local proxy on `127.0.0.1:8083` that forwards requests **only** to the provider you selected.
- Stores profiles, teams, sessions, logs and executor config in `~/.danavam/`.
- When a client sends no tools of its own (`danavam ask`, plain API calls), lets the model use **26 built-in tools**: a Playwright browser, shell commands and file read/write/edit.
- Runs autonomous engineering tasks (`danavam task`) on your request: AI agents read and change files in the project folder you choose and run its commands. Task state, events, backups and reports are stored in `~/.danavam/tasks` (owner-only where the OS supports it).
- Runs a local Command Center (`danavam center`) and scheduled tasks **only** when you start or enable them.
- On Windows, adds a marked `claude danavam` block to your PowerShell profile (skip with `DANAVAM_SKIP_LAUNCHER=1`; removed by `danavam claude off` / `danavam uninstall`).
- Creates a login autostart entry **only** when you choose it (`danavam setup` asks; `danavam autostart enable|disable`).

## Protections (all on by default)

| Area | Protection |
|---|---|
| Network | Binds to `127.0.0.1`. `Host` header must be localhost (DNS-rebinding defence). Browser `Origin` requests are rejected unless allow-listed (CSRF defence). Rate limit 600 req/min per client. Security headers on every response. |
| Authentication | Proxies started by the CLI require a random 48-hex-character token stored in `~/.danavam/proxy-token` (owner-only). Only `/health` is reachable without it. |
| Files | Tool file access and command working directories are confined to the working folder. `../`, absolute paths, null bytes and symlink/junction escapes are rejected. |
| Commands | Catastrophic commands are blocked even with an allow-all list: recursive or wildcard deletes of a drive root, a top-level folder, a user profile, `%USERPROFILE%`/`~`/`$HOME` or two levels above the working folder; `diskpart`, `format`, `Format-Volume`, `Clear-Disk`, `bcdedit`, `cipher /w`, `mkfs`, raw `dd`; deleting shadow copies, backups or registry hives; recursive `takeown`/`icacls`/`chmod` of a root; shutdown/restart; killing critical system processes; fork bombs. The guard also inspects commands smuggled through arguments, chaining (`;`, `&`, `&&`, `\|`), launchers (`cmd /c "…"`, `powershell -Command`, `bash -c`, `Start-Process`, `iex`, `sudo`), escape characters (`d^el`, `` s`hutdown ``) and `-EncodedCommand`. Optional allow-list and custom block-list (`/regex/` supported). Output is size-limited; commands time out. |
| Deletes | Every command that deletes (`del`/`erase`, `rm`, `rd`/`rmdir`, `Remove-Item`/`ri`, `rimraf`, `shred`, `git rm`/`git clean`, `reg delete`, `robocopy /MIR`, `find -delete`, `rmtree`/`rmSync`/`os.remove`/`[IO.File]::Delete`…, also inside `cmd /c`, `powershell -Command` etc.) waits for two confirmations in a red desktop dialog (Windows Forms, macOS alert, zenity/kdialog on Linux). Cancel is the default; a timeout (2 min), a missing desktop or any error means "no", and the model is told not to retry. Dialogs are shown one at a time. The command reaches the dialog through an environment variable or argv, never a shell line. `confirmDeletes: false` in the executor config file turns this off (for unattended machines); the HTTP config API cannot. CLI deletes ask twice in the terminal (`--yes` to skip in scripts). |
| Browser | Only `http`, `https`, `about` and `data` URLs can be opened — no `file://`, `chrome://` or `javascript:`. Screenshots are saved inside the working folder. Chromium's sandbox stays on (disabled only when running as root on Linux, where it cannot work). In your own browser (`danavam browser connect`) Danavam connects only to a DevTools endpoint on 127.0.0.1 (a remote `cdpUrl` is refused), the browser asks you to Allow the connection, and Danavam drives only the tabs it opened: your other tabs are never read, changed or closed, and disconnecting never closes your browser. While remote debugging is on, other programs running as you on this computer could also ask to connect (the browser asks you to Allow each one); turn it off at `chrome://inspect/#remote-debugging` when you do not need it, or use `danavam browser mode launch`. |
| Process lifecycle | Everything a command starts is stopped when it finishes or times out (Windows Job Object with kill-on-close, POSIX process group), so nothing keeps running unseen. The command text reaches PowerShell through an environment variable that is removed before it runs, never a command line. Background commands pass the same guard and delete confirmation, are capped (8 running, 30 min each), are visible and stoppable only from their own session, and stop when the task, the session or the proxy ends. |
| Live progress | `danavam_progress` events carry tool names, shortened inputs with password/secret/token/API-key fields redacted, and one-line result summaries. They are sent only to a client that asks for them on its own authenticated request. |
| Claude Code delegation | The prompt is passed on stdin, never interpolated into a shell command line. A timed-out delegation is stopped with its whole process tree. |
| Secrets in results | `composite.login` never returns the password; passwords are redacted from delegated prompts and tool logs. |
| Caller-owned tools | If a client supplies its own `tools`, Danavam returns `tool_use` blocks to the client and never executes them. |
| Approvals | Deletes, `git push` and history rewrites, publishing, deploys (including CI workflow edits), destructive database commands, credential files and logins, security-boundary changes and payment buttons need explicit approval. The check runs in the executor before the action, for every agent and model. In a terminal Danavam asks twice; queued requests are answered with `danavam task approve/reject` or in the Command Center (first decision wins); unattended and scheduled runs refuse them. `--auto-approve` is an explicit opt-in that approves every category and records `decidedBy: auto-approve` in the task timeline; use it only for a trusted task and project. A refusal is reported to the model as final. Classification is pattern-based and is a safety net: an `allowedCommands` allow-list remains the strict option. |
| Claude Code permissions | Danavam keeps its Claude profile in `~/.danavam/claude-settings.json` and never edits `~/.claude/settings.json` for this. With Anthropic, Claude's own permission default is kept (auto mode on new versions). With other providers the profile starts in `acceptEdits`. `danavam claude auto` is an explicit opt-in: Anthropic uses Claude's classifier (`auto`), non-Anthropic providers use `bypassPermissions` because their models cannot run that classifier. `danavam claude auto off` restores asking. Start a new `claude danavam` session after changing it. |
| Agent permissions | Each task agent gets only the tools of its role. Reviewers, QA and security agents cannot write files; their commands are limited to an inspection allow-list without chaining, redirection, absolute paths, `..` or environment variables. The documentation agent can write only documentation files. No agent writes inside `.git`, `node_modules` or `.danavam`. Files are backed up before their first change, and files with your uncommitted changes are flagged. |
| Task data | Task events, logs and reports are redacted (API keys, bearer tokens, passwords, registered secrets) before they are written. Provider keys are never stored in task files. Commands run by a task do not see Danavam's own credentials (`NVIDIA_API_KEY`, `OPENAI_API_KEY`, `OPENROUTER_API_KEY`, `ANTHROPIC_API_KEY`, `ANTHROPIC_AUTH_TOKEN`, `DANAVAM_PROXY_TOKEN`, the `*_KEY_PATH` variables, and any variable holding a key Danavam loaded); the rest of your environment is passed through so project tools keep working. Command output sent back to the model is redacted the same way. `.env` values are never read by project discovery. |
| Command Center | Listens on `127.0.0.1` only. Every API call needs a random 64-hex token (`~/.danavam/center-token`, owner-only) that reaches the page in the URL fragment (printed once in the terminal link), never in a query string, request log or task file. Foreign `Host` headers are refused (421), cross-site requests are refused (403), a strict Content-Security-Policy forbids inline and remote scripts, and artifacts are served only from inside a task's artifacts folder. Webhooks need their own per-schedule token, compared in constant time. |
| Schedules | Created disabled; run only while `danavam center` or `danavam schedule daemon` runs; never overlap; unattended by default (approvals refused unless `--queue-approvals` or the explicit `--auto-approve`). |
| Crash recovery | A resumed task stops leftover processes only after their recorded start time matches, so an unrelated process that reused the pid is never touched. |

Trust model: anyone who holds the proxy token can make the proxy run tools, and may choose the working folder with the `x-danavam-workdir` header. The token is readable only by your user account — treat it like an API key.

The command guard is a safety net, not a sandbox. `system.exec` runs with your user account's rights, its working directory is confined but its arguments are not, and no pattern list can recognise every harmful command. When the model or its instructions are not fully trusted, set an `allowedCommands` allow-list (every chained segment must match), or `DANAVAM_AUTO_TOOLS=0` to turn the built-in tools off. Keep backups (File History / Time Machine) on any machine where an AI can run commands.

## What Danavam does not do

- No telemetry, analytics, or prompt/code upload; no cloud sync.
- No remote access by default (loopback only unless you change `DANAVAM_BIND_HOST`).
- No `postinstall` script: installing the package runs no code.
- No overwriting of a settings file it cannot parse.
- No control of desktop applications (mouse and keyboard on native apps): it was evaluated and left out because it cannot be confined to a project folder.

## Hardening options

| Variable | Default | Purpose |
|---|---|---|
| `DANAVAM_PROXY_TOKEN` | generated | Use your own token |
| `DANAVAM_BIND_HOST` | `127.0.0.1` | Interface to bind. Never expose the proxy to a network without a token |
| `DANAVAM_ALLOW_ORIGINS` | none | Browser origins allowed to call the proxy |
| `DANAVAM_ALLOWED_HOSTS` | localhost | Extra `Host` values for reverse proxies or containers |
| `DANAVAM_RATE_LIMIT` | `600` | Requests per minute per client |
| `DANAVAM_AUTO_TOOLS` | `1` | `0` disables the built-in browser/shell tools entirely |

`danavam doctor` prints the live security posture and flags risky settings, such as a network-exposed proxy without a token or a disabled file sandbox.

## Release integrity

`prepublishOnly` reruns the full test suite and the production dependency audit before a publish can succeed. Verify a release with:

```bash
npm view danavam@<version> dist.tarball
npm audit --omit=dev
```

## Third-party scores

Scores such as Socket's "Supply Chain Security" are capability signals, not vulnerability reports. Danavam's shell, browser and filesystem access are intentional and described above.
