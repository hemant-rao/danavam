# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [1.2.0] - 2026-12-10

### Security
- **A real credential was about to be published.** `lib/openjarvis_patch.py` hardcoded this machine's `~/.danavam/proxy-token` as the default `ANTHROPIC_API_KEY`, and `lib/` is inside package.json's `files` whitelist — so `npm publish` would have shipped one user's token *and* given every install the same "secret", which is no secret at all. The patch now reads the token at run time (`_danavam_proxy_token`): `ANTHROPIC_API_KEY`, `ANTHROPIC_AUTH_TOKEN` or `DANAVAM_PROXY_TOKEN` from the environment, then `~/.danavam/proxy-token`, and nothing is embedded. `ANTHROPIC_BASE_URL` now follows `DANAVAM_PROXY_URL` instead of a fixed `http://127.0.0.1:8083`. A new test walks every file the `files` whitelist would publish and fails on anything that looks like a credential, including this machine's actual token. Files: `lib/openjarvis_patch.py`, `test/security.test.js`.
- **The SSRF guard read the URL, not the destination.** It blocked literal private addresses but never resolved a name, so `http://127.0.0.1.nip.io`, `http://localtest.me` and `http://169.254.169.254.nip.io/latest/meta-data/` all passed — the standard SSRF bypass. A page the model was told to read could therefore reach a loopback admin service or a cloud metadata endpoint and feed the answer back into the conversation (confirmed live: the navigation completed). `SmartExecutor._checkUrlResolved` now resolves the hostname and applies the same rules to every address it gets, and every `browser.*` navigation goes through it. A numeric address is not looked up (Node's URL parser already normalises `127.1`, `2130706433` and `0177.0.0.1` to a dotted quad), nor is an origin Danavam started itself, so browser QA is unaffected. A lookup that fails or takes longer than 2.5 s does not block — the navigation then fails with the real DNS error. The resolver is injectable (`dnsLookup`) so the tests need no network. Files: `proxy/smart-executor.js` (`isLiteralAddress`, `_privateAddressBlock`, `_checkUrlResolved`, `DNS_LOOKUP_TIMEOUT_MS`), `test/security.test.js`.
- **`DANAVAM_BIND_HOST` could expose the tools to the network with no password.** Reaching the proxy means reaching the shell and browser tools, but a non-loopback bind address was accepted while `DANAVAM_PROXY_TOKEN` stayed optional, and the Host-header check cannot help because an attacker picks their own Host. `startServer` now refuses to listen at all when the bind address is not loopback and no token is set, and prints what to do. The default (`127.0.0.1`, no token) is unchanged. Files: `proxy/server.js` (`unsafeBindReason`, `LOOPBACK_BIND_HOSTS`, `startServer`), `test/security.test.js`.
- **A model name from the request body no longer breaks the answer.** `x-danavam-model-replaced` echoed the requested model straight into a response header, so a name holding a CR/LF made Node refuse the header: a valid request came back `502` and the log filled with `ERR_INVALID_CHAR` (no response splitting — Node blocks that — but no answer either). Provider-supplied model names reach the same headers. Every dynamic `x-danavam-*` value now goes through `headerValue()`: one line, printable ASCII, bounded length. Files: `proxy/server.js` (`headerValue`), `test/security.test.js`.
- **Jarvis asks before widening the workspace.** `POST /jarvis/session` and `POST /jarvis/chat` used to accept any `workingDir` from a same-origin request, so a typed path could silently give the file and shell tools reach outside the Studio's default folder. `JarvisService.workspaceGate` now allows the default folder and any folder inside it; an outside folder throws `428` with `code: "workspace_widening"` and the resolved `workingDir` unless the request sends `allowWidening: true`. A confirmed change is written to the approval audit as `tool: "workspace"`, `decidedBy: "ui"`, so it appears in the Approval log. The chat endpoint checks before the SSE stream starts, so the UI gets JSON instead of a half-open stream. The UI asks once per page load (`confirmWorkspace`), reverts to the default on decline, marks the exact folder it confirmed, and only sends `allowWidening` for that folder. Conversations already using a wider folder reopen without asking again. Files: `lib/jarvis-agent.js` (`isInsideWorkspace`, `sameWorkspace`, `workspaceWideningError`, `workspaceGate`, `_auditWorkspace`, `createSession`, `ensureSession`, `chat`), `lib/jarvis-studio-server.js` (`POST /jarvis/session`, `streamChat` pre-check), `lib/center-ui/jarvis-studio.js` (`confirmWorkspace`, `insideDefaultWorkspace`, `sameWorkspacePath`, `newSession`, `sendMessage`, workspace input), `test/jarvis.test.js`, `test/jarvis-browser.test.js`.

### Added
- **Jarvis Approval log exports the whole filtered log, not just the visible page.** The Export JSON/CSV buttons serialized `state.audit`, which is one 200-row page until **Load more** is pressed, so a long or filtered history exported silently incomplete. `fetchAllAudit` now pages `GET /jarvis/audit` at 500 rows per request up to the reported `matched` count, passes the current approved/auto-approved filters through `auditParams`, and deduplicates rows that shift when a new decision arrives between pages. Both buttons are disabled during the export, the toast reports how many decisions were written, and an empty filter result says so instead of writing a file. Files: `lib/center-ui/jarvis-studio.js` (`AUDIT_PAGE_MAX`, `auditParams`, `fetchAllAudit`, `exportAudit`), `test/jarvis-browser.test.js`.
- **Jarvis Approval log pages past the newest 200 decisions.** `GET /jarvis/audit` accepted only `limit`, so the panel's "Showing 200 of 812 decisions" was honest but the other 612 could not be opened from the UI. `readAudit` now accepts `offset`, applied after the filters and before the limit, and `GET /jarvis/audit?offset=` passes it through; `JarvisService.auditLog` clamps both. The panel adds a **Load more (N left)** button that appends the next 200 rows, deduplicates an overlapping row when a new decision arrives between pages, and hides itself when nothing matches beyond the loaded rows; a newer refresh (filter change, decision, refresh button) cancels an older response. Files: `lib/jarvis-store.js` (`readAudit`), `lib/jarvis-agent.js` (`auditLog`), `lib/jarvis-studio-server.js` (`GET /jarvis/audit`), `lib/center-ui/jarvis-studio.*` (`AUDIT_PAGE`, `mergeAudit`, `loadAudit`, `updateAuditCounts`), `test/jarvis.test.js`, `test/jarvis-browser.test.js`.
- **Jarvis approval cards count down.** An unanswered card used to block the turn silently for `approvalTimeoutMs` (30 minutes by default). `requestApproval` now puts an `expiresAt` deadline on the event, and `JarvisService.status()` returns `approvalTimeoutMs`, so a reloaded page or a different timeout starts from the real remaining time. The card shows `Expires in m:ss` (or `h:mm:ss`), ticks once a second, switches to `Time is up` at zero, and the line disappears when the decision arrives. Files: `lib/jarvis-agent.js` (`requestApproval`, `status`), `lib/center-ui/jarvis-studio.js` (`updateApprovalCountdowns`, `addApprovalCard`, `finishApproval`), `.css`, `test/jarvis.test.js`, `test/jarvis-browser.test.js`.
- **Jarvis shows which tools can actually run.** The **Danavam tools** panel used to list every `browser.*` and `composite.*` tool even when Playwright or a browser was missing, so the first call failed. `JarvisService.tools(capabilities)` now passes the registry's `available` / `unavailableReason` through, and `toolsWithCapabilities()` asks the executor's cached `detectCapabilities()` once for `GET /jarvis/tools`. The route awaits it, the UI greys out unavailable rows, replaces the category with `unavailable`, and puts the reason in the row tooltip and a screen-reader-only span. Detection is best-effort: if it fails, the tool list stays usable and nothing is marked unavailable. Files: `lib/jarvis-agent.js` (`tools`, `toolsWithCapabilities`), `lib/jarvis-studio-server.js` (`GET /jarvis/tools`), `lib/center-ui/jarvis-studio.js` (`renderTools`), `.html`, `.css`, `test/jarvis.test.js`, `test/jarvis-browser.test.js`.
- **Jarvis keeps a small session index.** `jarvisStore.listSessions` used to read and parse every conversation file on each call, so `GET /jarvis/sessions` and `GET /jarvis/usage` got linearly slower with every chat. The store now keeps `sessions/index.json` (version, file size/mtime stamps and one summary per conversation: title, dates, working folder and usage including the per-day map). `saveSession` updates it, `listSessions` uses it while every stamp still matches, and a missing, corrupt or out-of-date index is rebuilt from the folder once. A file edited outside the store, a deleted conversation or a lost update all trigger the rebuild, so the cache can never hide a conversation. Files: `lib/jarvis-store.js` (`sessionIndexFile`, `summarizeSession`, `readSessionIndex`, `indexCovers`, `rebuildSessionIndex`, `updateSessionIndex`, `saveSession`, `listSessions`, `deleteSession`), `test/jarvis.test.js`.
- **Documentation gate (`npm run check:docs`).** AGENTS.md's "document every change" rule is now enforced instead of only written. `scripts/check-docs.js` fails when a documentation file is missing, when an HTTP route in `lib/jarvis-studio-server.js`, `lib/command-center.js` or `lib/jarvis-server.js` is not named in both `README.md` and `docs/AI-READING-MAP.md`, when a file in `lib/`, `lib/center-ui/`, `proxy/` or `test/` is missing from the file map, or when `MEMORY.md`'s newest dated line is older than the newest changed source file. It runs first in `npm test` and `npm run prepublishOnly`, and `test/docs.test.js` covers the gate itself — that it passes here, and that it really fails for an undocumented route, an unlisted source or test file, a stale `MEMORY.md` and a missing documentation file. A small `BASELINE` inside the script grandfathers the in-progress OpenJarvis files, with reasons; nothing may be added to it. AGENTS.md now carries a 7-point **Definition of done**. Files: `scripts/check-docs.js`, `package.json`, `AGENTS.md`, `docs/AI-READING-MAP.md`. Closing the gaps the gate found also documented `lib/provider-health.js`, `lib/qa-cli.js`, `test/experience.test.js`, `test/logger.test.js`, `test/provider-health.test.js`, `test/browser-window.test.js` and every `/jarvis/*` route for the first time.
- **Jarvis per-tool approvals.** An approval card now offers **Always allow `<tool>`** beside **Allow once**, **Allow everything** and **Deny**. The choice is stored as `session.autoApproveTools`, applies to that one tool in that one conversation, survives a restart, is listed in **Settings → Tools allowed without asking**, and is cleared by `POST /jarvis/approvals/clear` (which writes its own audit line). Every automatic yes is still audited with `decidedBy: "auto-approve"` and a note naming the rule. Deletes never get either "always" button: the per-tool button is not even drawn on a delete card, and `decideApproval` ignores both flags for `kind: "delete"`. Files: `lib/jarvis-agent.js` (`requestApproval`, `decideApproval`, `clearToolApprovals`, `toolApprovals`), `lib/jarvis-store.js` (`newSession`), `lib/jarvis-studio-server.js`, `lib/center-ui/jarvis-studio.*`, `test/jarvis.test.js`, `test/jarvis-browser.test.js`.
- **Jarvis tool cards say why a call was allowed.** Each `tool` transcript entry keeps an `approval` word from `approvalNote` (`allowed`, `tool`, `always`, `auto`, `denied`, `timeout`, `cancelled`), collected per tool call by `_traceApproval`. The card shows it as a badge, live and after a reload; a call that needed no approval shows nothing. Files: `lib/jarvis-agent.js`, `lib/center-ui/jarvis-studio.js` (`setApprovalBadge`), `.css`, `test/jarvis.test.js`, `test/jarvis-browser.test.js`.
- **Jarvis usage over 7 or 30 days.** `JarvisService.usage({ days })` builds the trend for any length from 1 to 60 out of the per-day ledger each conversation already keeps, served as `GET /jarvis/usage?days=N` with `range`/`maxRange`. The Usage panel has a **7d / 30d** toggle, and a month uses a tighter layout with date labels. No new storage format. Files: `lib/jarvis-agent.js`, `lib/jarvis-studio-server.js`, `lib/center-ui/jarvis-studio.html`, `.css`, `.js` (`renderUsageTrend`, `shortDateLabel`), `test/jarvis.test.js`, `test/jarvis-browser.test.js`.
- **Jarvis context meter and manual compaction.** Each turn emits a `context` event (used, budget, window, percent) and the composer shows a small meter that warns at 70% and 90%. Clicking it calls `POST /jarvis/compact`, which runs the same `fitContext` the turn loop uses at half the current size, repairs dangling tool calls and reports before/after; the visible chat is untouched and only the model history shrinks. It refuses with `409` while a turn is running. Files: `lib/jarvis-agent.js` (`compact`), `lib/jarvis-studio-server.js`, `lib/center-ui/jarvis-studio.*`, `test/jarvis.test.js`, `test/jarvis-browser.test.js`.
- **Jarvis attachment chips and a structured attachments field.** `POST /jarvis/chat` now takes `attachments: [{ name, text }]`, checked by `normalizeAttachments` (clean name, non-empty text, 6 files, 24,000 characters each, 32,000 per joined message). The paperclip puts each file beside the composer as a removable chip instead of pasting its text into the box, the model still receives a delimited block per file, and the transcript keeps only `{ name, chars }` — so a reopened conversation no longer replays a whole file into the chat. A file over the per-file limit offers its first part, marked as a beginning that tells Jarvis to read the rest with `system.read`. A refused send gives back the draft *and* the chips. `GET /jarvis/status` now also reports `limits.attachments` and `limits.usageDays`. Files: `lib/jarvis-agent.js`, `lib/jarvis-studio-server.js`, `lib/center-ui/jarvis-studio.*`, `test/jarvis.test.js`, `test/jarvis-browser.test.js`.
- **Jarvis rejoins a turn after a page reload.** Each turn's events are also kept in a bounded in-memory replay buffer (400 events, with sequence numbers). A dropped stream now calls `JarvisService.detach` instead of stopping the turn: the service holds it for a grace period (120 s) and `GET /jarvis/events?id=&since=` replays the missed events and re-attaches, so the answer, the tool cards and a waiting approval all come back. If nobody rejoins in time the service stops the turn itself, and **Stop** still stops it at once. Files: `lib/jarvis-agent.js` (`events`, `detach`, `attach`), `lib/jarvis-studio-server.js` (`streamChat`), `lib/center-ui/jarvis-studio.js` (`resumeTurn`, `drainReplay`, `pollReplay`), `test/jarvis.test.js`, `test/jarvis-browser.test.js`.
- **Jarvis wide-workspace warning chip.** While a conversation works outside the Studio's default folder, a **Wide: `<folder>`** chip stays in the header with the full path in its tooltip; clicking it opens the Workspace setting. It survives a reload and stays visible on a phone, so the wider reach is never silent between confirmations. Files: `lib/center-ui/jarvis-studio.html`, `.css`, `.js` (`updateWideChip`), `test/jarvis-browser.test.js`.

### Changed
- **The Jarvis tools panel no longer waits for the Claude Code probe.** `toolsWithCapabilities()` called `SmartExecutor.detectCapabilities()`, which also runs `claude --version` with a 10 s timeout, so the first `GET /jarvis/tools` of a session could stall for seconds although the panel only needs to know whether Playwright and a browser are present. `SmartExecutor.detectBrowserCapabilities()` runs the same scan with `{ browserOnly: true }`, skipping the probe, and caches the partial result in `_browserCapabilities` — never as `capabilities` — so the full scan still runs before a tool executes and Claude Code routing is unaffected. Concurrent panel requests share one in-flight scan, and a full scan already in cache is returned instead. `toolsWithCapabilities()` uses the browser-only method when the executor has one and falls back to `detectCapabilities()` otherwise; detection failure still lists every tool. Files: `proxy/smart-executor.js` (`detectBrowserCapabilities`, `_detectCapabilities`, `_browserCapabilities`), `lib/jarvis-agent.js` (`toolsWithCapabilities`), `test/executor.test.js`, `test/jarvis.test.js`.
- **The closed Approval log asks for one row, not a page.** Every decision, allow-list clear and workspace widening refreshed the sidebar badge through `loadAudit()`, which always fetched 200 rows even while the panel was hidden and only `total` was shown. `loadAudit` now checks whether the modal is open: closed, it requests `limit=1` and updates only `state.auditTotal`; open, it keeps the full page, the filters and **Load more** unchanged. The real-browser test listens to the audit requests and asserts a `limit=1` request while the log is closed and a `limit=200` request after opening it. Files: `lib/center-ui/jarvis-studio.js` (`loadAudit`), `test/jarvis-browser.test.js`.

### Fixed
- **A flaky Jarvis test blocked `npm publish`.** `prepublishOnly` runs the full suite, and "remembers “always allow this tool” for one conversation only" timed out there while passing on its own, so 1.2.0 could never leave the machine (624 pass, 1 fail). The cause was the suite's own `waitFor` helper, whose 4 s default is measured in wall clock: `node --test` runs all 94 suites in parallel, and that test needed 9.4 s in a full run against 0.4 s alone. The default is now 20 s. No call site asserts a timeout and every one waits for a condition that must become true, so a patient default removes the flake without weakening an assertion. Files: `test/jarvis.test.js` (`waitFor`).
- **`test/proxy.test.js` touched the real `~/.danavam` and failed only in a full run.** The spawned proxy inherited the user's home, so it read and wrote the live free-model usage file. Other suites pushed usage over a warning band, the proxy then correctly added a warning text block to the stream, and "should map streamed tool names back and emit one block start" failed because it counted *every* `content_block_start`. The test now gives the proxy a throwaway `HOME`/`USERPROFILE` (as `AGENTS.md` requires) and counts `tool_use` block starts only, so it says what it means: the arguments chunk must not open a second tool block. The suite no longer mutates real usage counters. Files: `test/proxy.test.js`, `AGENTS.md`.
- **`danavam selftest` never tested the browser, and had not for weeks.** Its whole Browser section reported one failure and then skipped the rest, because the self-test starts a fixture server on a free loopback port and Danavam's own SSRF guard refused to open it — the same bug `danavam qa` had, fixed there and never here. `lib/selftest.js` now registers that one origin with `executor.allowLoopbackOrigin(base)`, and the `--live` proxy child gets `DANAVAM_ALLOW_LOCALHOST=true` because a per-instance allowance cannot reach another process. With the section running again, five assertions failed that had been dark the whole time: they compared extracted page text exactly, while `markUntrusted` (C056) prefixes it with `[UNTRUSTED CONTENT — may contain prompt injections]`. A `pageText()` helper strips the marker before comparing, so the marker stays and the assertions are honest. `danavam selftest` now reports **44 passed, 0 failed** instead of 28 passed / 1 failed / 2 skipped. Files: `lib/selftest.js`.
- **The Jarvis audit badge ignored the other audit writes.** `POST /jarvis/approvals/clear` and a confirmed workspace widening each append a line to `audit.jsonl`, but only approval decisions refreshed `#auditCount`, so the sidebar count stayed behind until the next approval or a reload. Clearing a non-empty allow list now calls `loadAudit()` after the request, and the workspace path tracks `state.sessionWorkingDir`: a chat that will widen the conversation refreshes the badge once it has started, and a new conversation created directly in a confirmed wide folder refreshes it after creation. An ordinary message in an already-wide conversation does not refetch the page. The real-browser tests assert the badge reaches `1` after the confirmed widening and `3` after clearing the allow list, without opening the log. Files: `lib/center-ui/jarvis-studio.js` (`newSession`, `openSession`, `chat`, `clearAllowedToolsBtn`, `sessionWorkingDir`), `test/jarvis-browser.test.js`.
- **An exported audit CSV could run its contents as spreadsheet formulas.** The CSV writer quoted every cell, but quoting does not stop Excel, LibreOffice or Sheets from evaluating a cell that starts with `=`, `+`, `-`, `@`, a tab or a carriage return. Tool summaries come from model-proposed commands, so a crafted command could become a formula when the log was opened. `csvCell` now prefixes those cells with `'`, which the spreadsheet treats as "text, not a formula"; JSON exports are unchanged, ordinary cells are byte-for-byte the same, and a leading negative number or flag in a summary is shown literally. The real-browser paging test seeds a summary of `=HYPERLINK(...)`, exports the whole 250-row log as CSV while only 200 rows are loaded, reads the Blob text and asserts the apostrophe is present and the bare formula is not. Files: `lib/center-ui/jarvis-studio.js` (`csvCell`, `exportAudit`), `test/jarvis-browser.test.js`.
- **`danavam qa` could not open the app it had just started, so browser QA never worked.** Browser QA starts the user's project on a free loopback port and then navigates to it, but the SSRF guard blocks private addresses - including the server Danavam itself had launched. Every route came back `status: null` with a high-severity `Could not load /: URL blocked by SSRF guard`, so the command was unusable for everyone and always reported failure. `SmartExecutor` now keeps an allowlist of exact loopback origins it started itself (`allowLoopbackOrigin`, `clearLoopbackOrigins`), and `lib/browser-qa.js` registers the app's base URL after `startApp` and clears it in the same `finally` that stops the app. The allowance is deliberately narrow: one exact origin, only for that run. Another loopback port, another private address and a guessed URL all stay blocked, so this is not a blanket localhost pass. Files: `proxy/smart-executor.js`, `lib/browser-qa.js`, `test/security.test.js`.
- **The SSRF guard missed loopback by name and every literal IPv6 form.** `isPrivateIp` only matches a dotted-quad address, so `http://localhost:PORT` was never checked at all - and the guard's own `hostname === 'localhost'` branch could never run, which showed it was meant to be caught. The same went for IPv6: `new URL('http://[::1]/').hostname` is `'[::1]'`, brackets included, so the `hostname === '::1'` comparison never matched either. Now blocked: `localhost` and any `*.localhost` (RFC 6761), case-insensitively and with a trailing dot; `0.0.0.0/8` (RFC 1122 "this host"); bracketed literals such as `[::1]`, `[fe80::1]` and `[::]`; and IPv4-mapped IPv6 in both the dotted and the hex-normalised form Node produces (`[::ffff:127.0.0.1]` -> `[::ffff:7f00:1]`). Public addresses are unaffected, including public IPv6 and a mapped *public* IPv4 address, which the tests pin so the guard cannot start over-blocking. Files: `proxy/smart-executor.js` (`isLoopbackHostname`, `isIpv6Private`, `PRIVATE_IP_RANGES`, `_checkUrl`), `test/security.test.js`.
- **`npm run test:slow` reported success while tests failed.** The script ran `spawnSync` and then ignored its result, so the command exited 0 with three failing browser-QA tests. It now exits with the child's status (and 1 if it was killed by a signal), so a slow-suite regression can actually fail a release or a CI job. This is how the `danavam qa` break above stayed invisible. Files: `package.json`.
- **The Jarvis Approval log badge stayed stale until the log was opened.** The two decision handlers refreshed the log only when the audit modal was already visible, so a manual or automatic approval made with the panel closed left the sidebar count behind until the next open or reload. Both handlers now call `loadAudit()` unconditionally; it updates the badge from the whole-log `total` and re-renders the list only when the panel is open. The real-browser test makes one manual and one per-tool automatic decision with the panel closed and waits for the badge to read `2`. Files: `lib/center-ui/jarvis-studio.js` (`approval_auto`, `approval_result`), `test/jarvis-browser.test.js`.
- **The default log level filtered nothing, so every install logged at `debug`.** `DEFAULTS.level` in `lib/logger.js` was the string `'info'`, but `log()` filters with `level < config.level` against the numeric `LEVELS`. `0 < 'info'` is `NaN`-false, so no line was ever dropped: a plain `danavam --version` printed its own DEBUG lines, and every command wrote debug detail to the console and to `~/.danavam/logs/danavam.log`, filling the 8 MB rotation far faster than intended. README already documented the default as `info`; the code now matches it. The default is numeric, and `createLogger` and `configureLogger` put any level through `parseLevel`, so a name (`'warn'`) and a number (`LogLevel.WARN`) behave the same. Only the default changed - `DANAVAM_LOG_LEVEL=debug` worked before and still does. Two tests cover it: the default must drop a `debug` line, and a level given as a name must be stored as a number. The old suite missed this because every test passed a numeric `LogLevel` and none exercised the default. Files: `lib/logger.js`, `test/logger.test.js`.
- **Three browser-window tests skipped on every default run, so that code shipped untested.** `test/browser-window.test.js` serves its own fixture from `127.0.0.1`, which Danavam's SSRF guard blocks - correctly. The test caught the refusal and reported it as "Playwright browser is not available", so `npm test` showed 3 skips and nobody saw that `browser.viewport`, `finishSession` and `scheduleSessionClose` were never exercised. The suite's own executor now passes the guard's existing per-instance `allowLocalhost: true`, so it can reach only its own fixture; the default deny is unchanged everywhere else, and no environment variable is needed. A new `isMissingBrowser` helper means a test may now skip **only** for a genuinely absent browser - any other error fails, so a wrong skip reason can never hide broken code from a release again. The suite goes from 5 passing with 3 skipped to **8 passing with 0 skipped**, and the full `npm test` run reports no skips at all. Files: `test/browser-window.test.js`.
- **Compiled Python bytecode would have shipped to npm.** `npm pack` included `lib/__pycache__/openjarvis_patch.cpython-311.pyc`, a machine-specific build artifact of the OpenJarvis helper scripts. Adding `__pycache__/` and `*.pyc` to `.gitignore` is not enough on its own: npm's `files` whitelist overrides the ignore files for the folders it lists, and `files` lists `lib/`. The whitelist now ends with `"!**/__pycache__/**"` and `"!**/*.pyc"`. The package goes from 83 to 82 files. Files: `package.json`, `.gitignore`, `README.md`.
- **A Jarvis browser test flaked in the full suite and so failed `npm test`.** "shows why a call was allowed and remembers one tool for the conversation" gave a click -> fetch -> re-render of the Approval log only 5 s; that is plenty for the suite on its own (8/8 pass) but not while the other 33 suites share the CPU, so `npm test` reported 1 failure and `prepublishOnly` would have refused the release. The file's twenty short UI waits now use one `UI_WAIT` constant (20 s). Only the patience changed; every assertion is the same. Files: `test/jarvis-browser.test.js`.
- **The Jarvis Approval log compared two different numbers, and its Approved/Denied filter did nothing.** The panel showed the visible rows against the whole audit file, and the radio sent `approved=approved` / `approved=denied` while `GET /jarvis/audit` accepts only `true` / `false`, so the server ignored the filter. `readAudit` now returns `total` (the whole log) and `matched` (the decisions that pass the filters, before `limit`); `GET /jarvis/audit` passes both. The panel says **Showing X of Y decisions**, where X is the rows on screen and Y is the matching count, while the sidebar badge keeps the whole-log count. The UI maps Approved/Denied to `true`/`false`, so both filters work. Files: `lib/jarvis-store.js` (`readAudit`), `lib/jarvis-studio-server.js` (`GET /jarvis/audit`), `lib/center-ui/jarvis-studio.js` (`loadAudit`, `updateAuditCounts`), `.html`, `.css`, `test/jarvis.test.js`, `test/jarvis-browser.test.js`.
- **Jarvis memory actions over HTTP answered `{}` and could crash the server.** `POST /jarvis/memory` called the `edit`, `search`, `export`, `import` and `forgetAll` tool actions without `await`, so the response serialised a pending promise and a rejection (editing a missing fact, `forgetAll` without `confirm`) became an unhandled rejection — fatal on Node 22. The server now awaits `JarvisService.memoryAction` and answers `400` with the reason. Files: `lib/jarvis-studio-server.js`, `lib/jarvis-agent.js` (`memoryAction`), `test/jarvis.test.js`.
- **Jarvis lost a saved conversation's history on the first message after a restart.** `ensureSession` looked only in memory, so a message sent to a conversation that had not been reopened started a brand-new one. It now goes through `getSession`, which loads from disk. Files: `lib/jarvis-agent.js`, `test/jarvis.test.js`.
- **Renaming a Jarvis conversation never worked.** The UI sent the PATCH body as an object, so `fetch` posted `[object Object]` and the server answered `400 Invalid JSON`. Files: `lib/center-ui/jarvis-studio.js` (`renameSession`), `test/jarvis-browser.test.js`.
- **Jarvis threw a script error on narrow screens.** `toggleSidebar` was declared inside `bindEvents` but called from `openSession` and the settings handlers, so opening a conversation at ≤920px wide raised `ReferenceError: toggleSidebar is not defined`. It is now at module scope, and a phone-sized browser test covers the drawer path. Files: `lib/center-ui/jarvis-studio.js`, `test/jarvis-browser.test.js`.
- **The Jarvis model dropdown showed `undefined`.** `ModelRouter` has no `listModels`, so the fallback built entries without the `label`, `providerName`, `free` or `tools` fields the UI renders. `JarvisService.listModels` now returns all of them (labels from `lib/free-models.js`, capabilities from the router), and `tools()` returns each tool's `category` and `risk` so the sidebar risk dots work. `GET /jarvis/status` also returns the package `version`, so the sidebar no longer reads "Jarvis Studio · v". Files: `lib/jarvis-agent.js`, `lib/center-ui/jarvis-studio.js`, `test/jarvis.test.js`.
- **The Jarvis approval badge never cleared and the modal count never updated.** `finishApproval` left decided cards in `state.approvalCards`, so the pending count and the tab title kept counting them, and `id="auditCount"` appeared twice in the page, so the Approval log's "X of Y" updated the sidebar badge instead. Files: `lib/center-ui/jarvis-studio.html` (`auditShown`), `.js`.
- **The Jarvis modal focus trap never ran.** It looked for `.modal` among the backdrop's ancestors, which do not include it, so Tab escaped the dialog; Escape and backdrop clicks also hid modals directly, leaking the keydown listener and losing focus restoration. Both now go through `closeModal`. Files: `lib/center-ui/jarvis-studio.js` (`trapFocus`, `bindEvents`).
- **A long Jarvis answer was padded by seconds.** The word-by-word reveal slept 10 ms per token with no cap, adding ~6 s to a 600-word answer. The whole reveal is now capped at 1.2 s. Files: `lib/jarvis-agent.js`.
- **`GET /jarvis/events` changed state but skipped the same-origin check.** It re-attaches a running turn, which cancels a pending stop, so a page on another site could have kept an abandoned turn alive by guessing a session id (it could never read the reply: the server sends no `Access-Control-Allow-Origin`). Such routes are now listed in `STATEFUL_GETS` and checked like a `POST`; read-only `GET`s are unchanged and still work from the CLI. Files: `lib/jarvis-studio-server.js`, `test/jarvis.test.js`.
- **`JARVIS_WORKDIR` and `--host` were documented but ignored by the Studio.** The CLI hardcoded `127.0.0.1` and `process.cwd()`, and the `require.main` block never read `JARVIS_WORKDIR`. Both are honoured now; `startJarvisServer` still clamps any non-loopback host back to `127.0.0.1`, so `--host` can only choose between loopback names. Files: `bin/cli.js`, `lib/jarvis-studio-server.js`, `README.md`.
- **`PATCH` requests skipped the JSON check.** Only `POST` required `Content-Type: application/json`, and `PATCH` was missing from `Access-Control-Allow-Methods`. Files: `lib/jarvis-studio-server.js`, `test/jarvis.test.js`.
- **`audit.jsonl` grew without bound and was re-read whole on every request.** `rotateAudit` now caps it at 2 MB / 5,000 lines, keeping the newest decisions, and only rewrites when the file is actually over the threshold. An imported memory fact also keeps its own `createdAt` instead of being stamped with today. Files: `lib/jarvis-store.js`, `test/jarvis.test.js`.
- **Jarvis Usage panel shows a 7-day trend.** The panel now draws a small **Last 7 days** bar list from the per-day usage ledger. `JarvisService.usage()` returns `days` (oldest first, exactly 7 local dates, always ending today) with tokens, turns and tool calls per day; the UI renders it via `renderUsageTrend()` with weekday labels, a `Today` label and K/M values. Sessions saved before the per-day ledger still fall back to the "updated today" rule. No new endpoint or dependency. Files: `lib/jarvis-agent.js` (`usageDayKeys`, `addUsage`, `usage`), `lib/center-ui/jarvis-studio.html` (`usageTrend`), `lib/center-ui/jarvis-studio.js` (`renderUsageTrend`, `weekdayLabel`), `lib/center-ui/jarvis-studio.css` (`.usage-trend`, `.trend-*`), `test/jarvis.test.js`, `test/jarvis-browser.test.js`.
- **Jarvis tool cards show duration and copy buttons.** A finished tool card now reads `done · 240 ms` (or `failed · …`) using the duration the agent already measured. The expanded Arguments and Result panes have small Copy buttons that copy the exact text shown; a short toast confirms. Output remains escaped, collapsed by default, and capped as before. Files: `lib/center-ui/jarvis-studio.js` (`formatDuration`, `copyText`, `addToolCard`, `updateToolCard`, `renderTranscript`), `lib/center-ui/jarvis-studio.css` (`.tool-actions`, `.copy-btn`), `test/jarvis-browser.test.js`.
- **Jarvis Studio now runs real tools by default.** `JarvisService` builds a lazy `SmartExecutor` when the CLI or server does not pass one, so `danavam jarvis studio` can actually use shell, file, browser and composite tools instead of failing with a null executor. The executor is wired to the Studio approval flow: normal risky actions ask once, deletes ask twice, and "Always allow" never covers deletes. Files: `lib/jarvis-agent.js` (`executor` getter, `_requestDeleteApproval`, `decideApproval`), `test/jarvis.test.js`.
- **Real-browser Jarvis UI test.** `test/jarvis-browser.test.js` starts a scripted Studio, drives Chromium through a tool call and approval, checks the tool card and final answer, and verifies the page has no console errors. Skips cleanly when Playwright is unavailable. The Studio page now has an inline favicon so the load test is quiet.
- **Jarvis Studio structured logs.** Integrated `lib/logger.js` with redaction into `lib/jarvis-studio-server.js` and `lib/jarvis-agent.js` for server start/stop, chat start/end, tool calls, approval requests/decisions, and model responses. All logging uses `lib/redact.js` for automatic secret redaction. Files: `lib/logger.js`, `lib/redact.js`, `lib/jarvis-studio-server.js`, `lib/jarvis-agent.js`.
- **Jarvis Studio usage panel.** New sidebar panel showing today's token usage, turns, and tool calls, plus all-time totals and session count. Added `GET /jarvis/usage` endpoint, `JarvisService.usage()` method, and `loadUsage()` in UI with auto-refresh on session changes. Files: `lib/jarvis-agent.js`, `lib/jarvis-studio-server.js`, `lib/center-ui/jarvis-studio.html`, `.css`, `.js`.
- **Jarvis Studio CLI and env options.** Added `--workdir`, `--turns`, `--approval-timeout` to `danavam jarvis studio`; port validation now rejects invalid ports with a clear error; all options passed to JarvisService and the server. Files: `bin/cli.js`, `lib/jarvis-agent.js`, `lib/jarvis-studio-server.js`.
- **Jarvis Studio accessibility pass.** Added focus trapping in modals with restoration on close, `role="alert"` and `aria-live="assertive"` on approval cards, `aria-live="assertive"` status announcer for tool/approval/status events, `prefers-reduced-motion` media query disabling all animations/transitions, `sr-only` status announcer, proper labels on all controls. Files: `lib/center-ui/jarvis-studio.html`, `.css`, `.js`.
- **Jarvis Studio mobile layout.** The sidebar now functions as a drawer on mobile (≤920px) with a backdrop overlay that closes the sidebar when tapped. Touch targets enlarged to 44×44px minimum at breakpoints 920px/560px/390px. Sidebar auto-closes on mobile after selecting a session, quick command, suggestion, or opening a modal. Composer and chat fully usable at 390×844 (iPhone SE). Files: `lib/center-ui/jarvis-studio.html`, `.css`, `.js`.
- **Jarvis Studio voice resilience and controls.** Added a stop-speaking button (appears next to mic when Jarvis speaks), push-to-talk visual indicator (Ctrl+Space shows cyan glow on mic button), capped exponential backoff for network/audio-capture recognition errors (max 30s delay), and a clear "microphone blocked" hint with browser settings instructions. Files: `lib/center-ui/jarvis-studio.html`, `.css`, `.js`.
- **Jarvis Studio session search and rename.** The sidebar now has a search input to filter conversations by title in real-time. Double-click a session to rename it via a prompt. Added `PATCH /jarvis/session` endpoint with title validation (max 200 characters). The conversation list stays sorted newest-first by `updatedAt`. Files: `lib/jarvis-store.js` (`updateSession`), `lib/jarvis-agent.js` (`renameSession`), `lib/jarvis-studio-server.js` (PATCH endpoint), `lib/center-ui/jarvis-studio.html`, `.css`, `.js`.
- **Jarvis Studio memory tools.** The `jarvis.memory` tool now supports `edit`, `search`, `export`, `import`, and `forgetAll` actions. The Memory panel in the UI includes a search filter, sort dropdown (newest/oldest/A–Z/Z–A), export/import buttons for JSON, and a "Forget all" button with triple confirmation (confirm dialog → "Are you sure?" → type "DELETE ALL"). The 300-fact cap remains enforced. Files: `lib/jarvis-agent.js` (tool handler), `lib/jarvis-studio-server.js` (HTTP endpoints), `lib/center-ui/jarvis-studio.html`, `.css`, `.js`.
- **Jarvis Studio streaming final answer.** The agent now emits 'delta' events for each token of the final answer (when no tool calls are needed), which the UI appends incrementally to the assistant message bubble. Tool calls continue to use non-streaming mode for reliability. Files: `lib/jarvis-agent.js`, `lib/center-ui/jarvis-studio.js`.
- **Jarvis Studio stabilization and bug fixes.** Fixed session ID generation in `createSession`, added missing utility functions (`friendlyError`, `summarizeToolResult`, `safeStringify`, `oneLine`), fixed `listModels` to return proper model IDs with `id` field, fixed `status` endpoint to return `workingDir` and models array, fixed session persistence to disk in `createSession`. All 24 Jarvis tests now pass. Files: `lib/jarvis-agent.js`, `lib/jarvis-store.js`, `lib/jarvis-studio-server.js`, `test/jarvis.test.js`.
- **Jarvis Studio pending approval badge.** The status pill now shows a badge with the number of waiting approvals, and the browser tab title displays the count in parentheses (e.g., "(2) J.A.R.V.I.S. · Danavam Studio"). The badge appears with a pop-in animation and clears automatically when the last approval is decided or when the session is cleared. Files: `lib/center-ui/jarvis-studio.html`, `.css`, `.js`.
- **Jarvis Studio approval log filters and export.** The audit log now supports filtering by approved/denied and auto-approved/manual via query parameters (`approved=true|false`, `autoApproved=true|false`). The response includes a `total` field showing the total matching decisions (not just the limited page). The sidebar panel has radio button filters for both dimensions and shows "X of Y" counts. Export buttons download the currently visible filtered rows as JSON or CSV. Files: `lib/jarvis-store.js` (`readAudit`), `lib/jarvis-agent.js` (`auditLog`), `lib/jarvis-studio-server.js`, `lib/center-ui/jarvis-studio.html`, `.css`, `.js`, `test/jarvis.test.js`.
- **Jarvis Studio "Always allow" approvals.** Approval cards now offer **Allow once**, **Always allow** and **Deny**. Always allow turns on the existing explicit auto-approve flag for that session, records the decision, and shows a warning note in the chat; later automatic approvals keep `decidedBy: "auto-approve"`. The first button is focused and Esc denies. Safety: auto-approve never covers deletes (both confirmations stay human), system-destroying commands remain blocked and the workspace sandbox is unchanged. `POST /jarvis/approve` accepts `always: true` and returns `autoApprove`. Files: `lib/jarvis-agent.js` (`requestApproval`, `decideApproval`), `lib/jarvis-studio-server.js`, `lib/center-ui/jarvis-studio.html`, `.css`, `.js`, `test/jarvis.test.js`.
- **Jarvis Studio approval log.** `GET /jarvis/audit` returns the most recent approval decisions, newest first, with the count clamped to 1–500. The sidebar **Approval log** panel shows the time, tool, summary, approved/denied state and `decidedBy`, including auto-approved and timed-out rows. It refreshes when an approval is decided and when the panel opens. Command text is still redacted when written to `~/.danavam/jarvis/audit.jsonl`. Files: `lib/jarvis-agent.js` (`auditLog`), `lib/jarvis-studio-server.js`, `lib/center-ui/jarvis-studio.html`, `.css`, `.js`, `test/jarvis.test.js`.
- **Jarvis Studio (`danavam jarvis studio`): voice + chat + real system tools.** A local assistant page that can speak and listen, not just chat. It uses the existing free-model waterfall (`lib/llm.js`) and the same 26 guarded tools as the proxy (`proxy/smart-executor.js`), so Jarvis can read and write files, run shell commands, drive a visible browser, research across pages and remember facts. Tool calls become live cards with arguments and output; risky actions raise an approval card in the chat. Deletes still ask twice. **Full auto-approve** is an explicit per-session toggle and every automatic approval is written to `~/.danavam/jarvis/audit.jsonl` with `decidedBy: "auto-approve"`. Voice uses the browser's `SpeechRecognition` and `speechSynthesis` (Chrome/Edge) with hands-free listening, a “Jarvis …” wake word, voice/rate/language settings and spoken replies. Sessions and memory live under `~/.danavam/jarvis/` (`sessions/`, `memory.json`, `audit.jsonl`). New files: `lib/jarvis-agent.js`, `lib/jarvis-store.js`, `lib/jarvis-studio-server.js`, `lib/center-ui/jarvis-studio.html`, `.css`, `.js`, `test/jarvis.test.js`. CLI action in `bin/cli.js`; `jarvis-start.ps1` and `jarvis-start.bat` now launch the studio and no longer need Python or OpenJarvis. Security: loopback-only binding, non-loopback `Host` headers rejected (DNS rebinding), cross-origin POSTs refused, 1 MB JSON body limit, and session ids validated against traversal. Docs: README, `docs/AI-READING-MAP.md`, MEMORY.md.
- **Documentation: version bump to 1.1.0:** Updated README.md version badge, Quick start section, "What's in" section header, table of contents link, and developer npm pack commands from 1.0.0 to 1.1.0 (package.json was already 1.1.0). Files: README.md, MEMORY.md.
- **OpenJarvis integration (`danavam jarvis`, `danavam research`, `danavam code-assistant`, `danavam morning-digest`):** Danavam now bridges to OpenJarvis, a local-first personal AI framework from Stanford Hazy Research. OpenJarvis provides 8 built-in agents (orchestrator, operative, native_react, deep_research, code_assistant, simple, monitor_operative, native_openhands), a skills system with 150+ skills from Hermes Agent and 13,700+ from OpenClaw, persistent memory with automatic fact extraction, a learning loop (DSPy, GEPA, ACE optimizers), and local model support (Ollama, vLLM, MLX, Apple Foundation Models). New file: `lib/openjarvis.js`. CLI commands in `bin/cli.js`. Installation: `curl -fsSL https://open-jarvis.github.io/OpenJarvis/install.sh | bash` (macOS/Linux/WSL2) or `irm https://open-jarvis.github.io/OpenJarvis/install.ps1 | iex` (Windows). Files: `lib/openjarvis.js`, `bin/cli.js`, `README.md`, `CHANGELOG.md`, `docs/AI-READING-MAP.md`.
- **Jarvis tool arguments survive a reload.** A saved tool card used to lose its arguments because `tool` transcript entries stored only the result summary, so reopening a conversation showed an empty Arguments pane and no Copy button. `JarvisService.chat` now stores `inputJson`, a bounded (2,000-character) pretty-printed copy of the arguments after `redactValue`, and skips the field for empty arguments. `addToolCard` accepts that saved string, so `renderTranscript` restores the Arguments pane and the button; old sessions without it still render. Files: `lib/jarvis-agent.js` (`MAX_TRANSCRIPT_INPUT_CHARS`, `transcriptInputJson`, `chat`), `lib/center-ui/jarvis-studio.js` (`addToolCard`, `renderTranscript`), `test/jarvis.test.js`, `test/jarvis-browser.test.js`.
- **Normal `claude` can no longer stay redirected to Danavam.** Why: `danavam claude off` only cleaned `~/.claude/settings.json`, so a Windows User-scope `ANTHROPIC_BASE_URL` and proxy token survived and every plain `claude` silently reached the local proxy. The proxy answered with NVIDIA/Groq/OpenAI while Claude Code still displayed a Claude model name. New `lib/claude-env.js` classifies only Danavam-owned variables (loopback proxy URL, proxy or legacy token, non-Claude model ids, Danavam-only switches), strips them from child environments, and reads/clears the Windows User scope via PowerShell; Machine-scope values are reported, never edited, and a real Claude model id is kept. `danavam claude off` now cleans settings and persisted variables, `danavam claude status` and `danavam doctor` name the source (terminal, settings file, user env, machine env), `danavam launch claude` ignores stale variables, and the managed PowerShell wrapper protects both the normal and Danavam branches. The proxy adds `x-danavam-provider` / `x-danavam-model` headers, logs one warning when a Claude model name is answered by another provider, and `/health` reports `provider_name` + `active_model`. Reusing a healthy proxy now also refreshes `~/.danavam/proxy.pid`, and the lifecycle test sets `DANAVAM_NO_PID=1`, so `danavam doctor` stops reporting a false stale lock. Tests: `test/claude-env.test.js` (new), `test/claude-launcher.test.js`, `test/cli.test.js`. Files: `lib/claude-env.js`, `bin/cli.js` (`cleanupPersistedDanavamEnv`, `readPersistedDanavamEnvSafe`, `restoreNormalClaude`, `launchTool`, `claude status`, doctor), `lib/claude-launcher.js`, `proxy/server.js`, `README.md`, `AGENTS.md`.
- **Jarvis “today” usage is exact.** Today’s totals used to count the whole lifetime usage of every conversation updated today, so opening or continuing an old chat could make “today” jump by hundreds of thousands of tokens. Each session now keeps a small per-day map (`usage.days`, capped at 60 days) written on every model call, tool call and turn; `GET /jarvis/usage` sums only the current day from it. Sessions saved before this change have no map and keep the old rule, so an upgrade does not reset the panel to zero. Files: `lib/jarvis-agent.js` (`usageDayKey`, `usageDelta`, `bumpUsage`, `usage`), `lib/jarvis-store.js` (`listSessions` includes the day map), `test/jarvis.test.js`.
- **Jarvis usage and rename after a restart.** `GET /jarvis/usage` now reads saved conversations from disk, so today/all-time totals and the session count are complete after a restart instead of counting only conversations opened in this run. Renaming a saved conversation from the sidebar (`PATCH /jarvis/session`) loads it from disk first, so it no longer returns 404 before the conversation is opened. The Usage panel also refreshes after each turn. Files: `lib/jarvis-agent.js` (`usage`, `renameSession`), `lib/jarvis-store.js` (`listSessions` includes usage), `lib/center-ui/jarvis-studio.js` (`sendMessage`), `test/jarvis.test.js`, `test/jarvis-browser.test.js`.
- **Jarvis attachments now match the real message limit.** The paperclip accepted files up to 200 KB, but the service rejects messages over 32,000 characters, so a 40 KB text file failed after the composer was cleared and the prompt was lost. The UI now uses the same limits the server reports (`GET /jarvis/status`): 24,000 characters per attached file and 32,000 per message. Oversized files and messages are refused with an explanation and the suggestion to ask Jarvis to read the file from disk. A rejected send removes the optimistic bubble and restores the draft. Files: `lib/jarvis-agent.js` (`MAX_MESSAGE_CHARS`, `MAX_ATTACHMENT_CHARS`, `status`), `lib/center-ui/jarvis-studio.js` (`applyLimits`, `attachmentName`, file input handler, `sendMessage`), `lib/center-ui/jarvis-studio.html`, `test/jarvis.test.js`, `test/jarvis-browser.test.js`.
- **Jarvis sessions reopen after a restart.** `GET /jarvis/session?id=` now reloads a saved conversation from `~/.danavam/jarvis/sessions/` when it is not in memory, instead of returning 404 for the list shown in the sidebar. Files: `lib/jarvis-agent.js` (`getSession`), `test/jarvis.test.js`.
- **Jarvis final answer appears once.** The UI replaces the streamed assistant bubble with the final text instead of adding a duplicate bubble after the `final` event. Files: `lib/center-ui/jarvis-studio.js` (`handleEvent`).
- **Jarvis Studio voice and request handling:** hands-free mode pauses the microphone while Jarvis answers, waits for the spoken reply to finish, then listens again, so the reply is never cut off and Jarvis does not record its own voice. A manual mic press still interrupts (`barge-in`). The HTTP body guard now drains an oversized request so the client receives a real `413` instead of a connection reset. The Windows launchers (`jarvis-start.bat`, `jarvis-start.ps1`) work from any folder, check the key locations Danavam really uses, and print clean ASCII. Files: `lib/center-ui/jarvis-studio.js` (`speak`, `maybeResumeListening`, `setupRecognition`), `lib/jarvis-studio-server.js` (`readBody`), `jarvis-start.bat`, `jarvis-start.ps1`, `test/jarvis.test.js`.

## [1.1.0] - 2026-12-07

These entries were released as 1.1.0 but stayed under "Unreleased" until
1.2.0 gave them their own heading.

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
