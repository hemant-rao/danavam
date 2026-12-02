# Security policy

Danavam is a local developer tool. It stores API keys on your machine, runs a loopback proxy, and lets an AI model drive a browser and run shell commands on your behalf. Those capabilities are intentional. This file describes exactly what Danavam does, how it is protected, and how to report a problem.

## Supported versions

| Version | Supported |
|---|---|
| 1.1.x | Yes |
| 1.0.x | Please upgrade: 1.0.0 created a login autostart entry without asking and ran the proxy without a token |

## Reporting a vulnerability

Please **do not open a public issue** for a security problem. Use GitHub's private vulnerability reporting:

<https://github.com/hemant-rao/danavam/security/advisories/new>

Include the affected version (`danavam --version`), OS and Node.js version, reproduction steps or a proof of concept, and the impact you see. Reports are acknowledged on a best-effort basis; a fix and disclosure timeline will be agreed with the reporter.

## What Danavam does

- Saves provider keys in per-tool files under your home folder and `~/.danavam/` with owner-only permissions (`0600` where the OS supports it). Keys are masked in all output, never written to logs and never included in `danavam export`.
- Runs a local proxy on `127.0.0.1:8083` that forwards requests **only** to the provider you selected.
- Stores profiles, teams, sessions, logs and executor config in `~/.danavam/`.
- When a client sends no tools of its own (`danavam ask`, plain API calls), lets the model use 21 built-in tools: a Playwright browser, shell commands and file read/write.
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
| Browser | Only `http`, `https`, `about` and `data` URLs can be opened — no `file://`, `chrome://` or `javascript:`. Screenshots are saved inside the working folder. Chromium's sandbox stays on (disabled only when running as root on Linux, where it cannot work). |
| Claude Code delegation | The prompt is passed on stdin, never interpolated into a shell command line. |
| Secrets in results | `composite.login` never returns the password; passwords are redacted from delegated prompts and tool logs. |
| Caller-owned tools | If a client supplies its own `tools`, Danavam returns `tool_use` blocks to the client and never executes them. |

Trust model: anyone who holds the proxy token can make the proxy run tools, and may choose the working folder with the `x-danavam-workdir` header. The token is readable only by your user account — treat it like an API key.

The command guard is a safety net, not a sandbox. `system.exec` runs with your user account's rights, its working directory is confined but its arguments are not, and no pattern list can recognise every harmful command. When the model or its instructions are not fully trusted, set an `allowedCommands` allow-list (every chained segment must match), or `DANAVAM_AUTO_TOOLS=0` to turn the built-in tools off. Keep backups (File History / Time Machine) on any machine where an AI can run commands.

## What Danavam does not do

- No telemetry, analytics, or prompt/code upload; no cloud sync.
- No remote access by default (loopback only unless you change `DANAVAM_BIND_HOST`).
- No `postinstall` script: installing the package runs no code.
- No overwriting of a settings file it cannot parse.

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
