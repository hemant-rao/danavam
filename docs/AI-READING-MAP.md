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
`proxy/smart-executor.js` (plus 5 optional `desktop.*` tools from
`lib/desktop/index.js` when a Freefall checkout is present and ready).
For autonomous tasks, `lib/orchestrator.js` runs a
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
| Change what happens when a tool family is unavailable | `proxy/smart-executor.js` (`refreshCapabilities`, `capabilityReport`, `_buildFallbackChain`, `_claudeRefusal`, the `needsBrowser` refusal in `execute`), `lib/jarvis-agent.js` (`liveCapabilities`, `_capabilityLines`, `_repairStaleToolResults`, `_staleRefusalReminder`) |
| Change desktop automation (Freefall) | `lib/desktop/index.js`, `lib/desktop/session.js`, `lib/desktop/bridge.py`, `lib/desktop/install.js`, `proxy/smart-executor.js` (`loadDesktopAdapter`, `_executeDesktop`, `_desktopApprovalDetails`, `stopSessionCommands`), `lib/approvals.js` (`desktop-control`), `lib/tool-registry.js`, `lib/browser-tools.js` / `lib/browser-mcp.js` (Full-access MCP desktop tools), `bin/cli.js` (`freefall`), `test/freefall.test.js` |
| Fix the dashboard | `lib/command-center.js`, `lib/center-ui/app.js`, `lib/center-ui/index.html`, `lib/center-ui/app.css`, `test/center.test.js` |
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
  command-center.js          1110  dashboard HTTP API + static UI + SSE + chat routes + Desktop panel routes (`/api/desktop/*`: desktop sessions with finished-session history persisted to `~/.danavam/desktop-sessions.json` (`persistDesktopHistory`/`loadDesktopHistory`/`cleanHistoryRow`, last 20 sessions, last 100 events each, running sessions never saved, loaded rows re-validated/redacted; each save holds `desktop-sessions.json.lock` through `store.withLockSync` with a 1 s timeout, re-reads and merges disk rows with local rows, local winning for the same id, stale dead-process locks taken over; `POST /api/desktop/history/clear` requires JSON and calls `persistDesktopHistory({ replace: true })` after dropping finished rows, leaving running tasks), dashboard approvals, live frame cache preferring the running session's `latestFrame` (5 s freshness) and falling back to one-shot `desktop.observe`, stop/shutdown cleanup; `desktopSummary` exposes the session's `provider`/`decider` when known; `applyPairToPending({ overwrite })` syncs a late configured-pair fill and the authoritative `ready` pair onto pending cards and `approval_request`/`approval_decision` event rows; `desktopDecisionPair` puts the effective pair on every `approval_decision` row; `desktopSessionDecisionBy` labels session-reported decisions (`handler` on approval, `timeout` from the event's `timedOut` flag or an older event's timeout reason, `session` otherwise); Stop refusals use `decidedBy: 'stop'` (`stopDesktopRecord` default), dashboard clicks `'dashboard'`, shutdown `'shutdown'`; `/api/health` includes `desktopPendingApprovals`)
  teams.js                    421  shared team roles, presets, team files, debate prompt, provider call and usage ledger
  auto-team.js                715  prompt detection, turn fingerprint, agent/model plan, parallel debate, context block, cache
  team-runs.js                328  background team run state, events, worker start/stop
  chat-store.js              287  chat sessions on disk (~/.danavam/chats), validation, caps, list cache
  claude-chat.js             652  run the installed Claude Code CLI, profile env, stream-json parser, MCP args, optional `onPermissionRequest` bridge (only then `--input-format stream-json --permission-prompt-tool stdio`: sends the prompt as a stream-json user message, keeps stdin open until the result, answers `can_use_tool` with allow (updatedInput/toolUseID) or deny (also on refusal/failure), sends an error reply for unknown control requests)
  claude-env.js              316  classify/strip Danavam-owned ANTHROPIC_* vars; read/clear Windows User env
  claude-launcher.js         340  managed `claude danavam` wrapper for PowerShell/cmd **and** zsh/bash (browser MCP, permission mode, normal-claude guard)
  chat-service.js            397  one live Claude turn per chat, persistence, browser events, per-chat MCP config
  browser-tools.js           ~120 browser tool names, the Safe/Full split, the shared browser prompt and (with Freefall ready) Full-access desktop tool names
  browser-mcp.js             ~380 stdio MCP server exposing only Danavam browser tools and, in Full access, optional Freefall desktop tools to Claude Code
  scheduler.js                ~590 cron/interval/watch/git/webhook schedules + self-improvement + desktop schedules (`fireDesktop`)
  selftest.js                 698  `danavam selftest` (its browser section needs `allowLoopbackOrigin`; page text carries the untrusted marker)
  paths.js                     24  ~/.danavam paths (respects DANAVAM_HOME; includes `desktopSessionsFile` for the Desktop panel history)
  atomic-store.js             210  crash-safe JSON/JSONL read/write + locks
  process-utils.js             90  stop processes a task started
  desktop/index.js           1.3k optional desktop adapter: find the Freefall checkout, probe, 5 desktop.* tool definitions, observe/act/task/stop/status, task registry, process-tree stop, Danavam-key child env, MCP Full-access gating and auto-approve audit, `latestFrame(sessionId)` over live v1 sessions for the Desktop panel, `providerInfo()` reading the configured Freefall provider/decider for approval cards through the bridge's light `config` op (only `load_config`, no capture import or display enumeration) and caching it per configuration (`providerInfoKey`: config-file content hashes, `FREEFALL_PROVIDER`/`FREEFALL_DECIDER`, cwd, install; concurrent callers share one read, failures are not cached), `status()` bounding display discovery to 5 s and falling back to `providerInfo()` for the pair with `displaysError`, and `running()` (registry read used by `stop --list` without spawning the bridge)
  desktop/bridge.py           554  one-shot/serve Python bridge: JPEG screen capture + live command lines through Freefall backends and SafetyGate, plus the light `config` op returning only the configured provider/decider from `load_config` (`info` also enumerates displays for status/doctor)
  desktop/install.js          ~300 `danavam freefall install`: plan/clone/update the checkout, build the virtualenv, editable install, verify with probe
  desktop/session.js          843  Danavam as a Freefall v1 client: free port, `freefall serve` + `bridge.py --serve`, owner HMAC proof both ways, frame pump (13-byte media header) keeping the newest frame for `latestFrame()`, computer.commands -> bridge exec -> results, confirm.request -> Danavam approval -> confirm.reply (approval events carry `approved`, `reason` and a structured `timedOut` flag), live events, stop
  progress.js                 140  live progress formatting
  keys.js                      75  saved provider keys
  autostart.js                195  opt-in login autostart
  provider-health.js          191  per provider+model circuit breaker (~/.danavam/provider-health.json, DANAVAM_HEALTH=off)
  qa-cli.js                    83  `danavam qa [dir]`: browser QA of a web project, recorded as a task
  openjarvis.js              380  OpenJarvis bridge: CLI wrapper, agent mapping, skill/memory/daemon commands
  edge-tts.js                614  optional Edge neural voices with no dependency: private https+WebSocket handshake, Sec-MS-GEC token, SSML/MP3 synthesis (3,000-char text cap, timeout, 12 MiB audio cap), `isVoiceName` validation, normalized short friendly names, cached voice list with built-in offline fallback, script-based language detection and voice picker; covered by offline tests in `test/jarvis.test.js`
  jarvis-agent.js           2.0k  Jarvis Studio brain: ModelRouter + lazy SmartExecutor, preferred-name context from the profile (`profile`/`saveProfile`), `validateChat` preflight (text, attachments, length, running) used before SSE, approvals (session + per-tool, late or conversation-less requests refused at once, decisions must match the card's conversation), workspace gate, tool availability, attachments, context meter + compact, replay/detach with per-turn expiry identity, renewed read lease on attach and per-stream turn ownership (`turnTokens`, `isCurrentTurn`), stop-note reconciliation for a turn that finishes normally, step-limit wrap-up kept in model history, per-day usage + N-day trend, memory (`edit` calls `editFact`, one atomic replace; a blank replacement keeps the old fact; `import` calls `importFacts`, one validated write), sessions (deleting a running one stops it and blocks late saves) Custom tools: `jarvis.memory` and `jarvis.code` (`_runClaudeCode` hands a whole coding job to Claude Code through `lib/claude-chat.js` in the conversation's folder: `CLAUDE_CODE_MODES` maps `plan`/`ask`/`edits`/`full` to `plan`/`default`/`acceptEdits`/`bypassPermissions`, `proxyStatus` is checked before anything runs, `requestApproval` asks once per run, in `ask` mode `_runClaudeCode` passes `onPermissionRequest` to `claudeChat.runClaudeTurn` and each Claude permission request becomes a `jarvis.code.<tool>` approval card (`codePermissionApproval`) so voice/per-tool/audited auto-approve paths apply, `codeStepLine` turns each Claude tool call into a spoken-length `status` line, the Claude conversation id is kept on `session.claudeCodeId` and restarted once when it is gone); `profile`/`saveProfile` read and write the preferred name, which `systemPrompt` turns into how the user is addressed. Live tool availability: `liveCapabilities` asks the executor (and makes it rescan when the answer is "no browser"), `_capabilityLines` writes a WORKING / NOT WORKING block into the system prompt every turn and says it overrides the conversation, `_repairStaleToolResults` withdraws a stored "there is no such tool" result once the tool works, and `_staleRefusalReminder` repeats the correction as a trailing system message, where the model actually weighs it.
  jarvis-store.js            684  sessions (incl. autoApproveTools) + a rebuildable sessions/index.json summary cache, personal memory (`addFact` rejects blank text with `status: 400`; `readMemory` repairs missing/duplicate fact ids once and writes them back; `importFacts` validates and deduplicates a whole import before one write; `editFact` replaces a fact in one atomic write keeping its id/date/source and merges duplicates), the preferred-name profile (`readProfile`/`saveProfile` in ~/.danavam/jarvis/profile.json with `cleanPreferredName` validation and `askedAt`), and the capped approval audit under ~/.danavam/jarvis (whole-log total + filtered matched, outcome filters, legacy boolean filters that leave settings rows out, offset paging, count-only total with a size/mtime count cache; saveSession ignores a deleted session)
  jarvis-studio-server.js   1021  loopback HTTP + SSE API and static UI for Jarvis Studio (`securityHeaders` sends `script-src 'self'` CSP so inline scripts and inline event handlers are blocked, plus frame denial, nosniff and no-referrer; `media-src` allows `data:` for the silent unlock WAV), plus optional Edge voice routes (`GET /jarvis/voices`, `POST /jarvis/tts` retrying one failed synthesis and then answering `503` `{ error, code: "edge_unavailable", retried: true, fallback: "browser" }` with `isVoiceName` validation) and `GET/POST /jarvis/profile` for the preferred name; `startJarvisServer` tries the asked-for port, the next 20 and then port 0 so a busy port never stops the studio (`listenOnce`, `movedPort`, `autoPort: false` to insist on one port); `streamChat` validates before opening the stream, tags each SSE response with a `turnToken` so a stale close cannot detach or stop a newer turn, sends at most one `done` event (the agent's, or a fallback only when `chat` throws before it), PATCH trims the title and refuses a blank one, approve requires `sessionId`, a malformed loopback `Host`/port is caught and answered `400` before `new URL` (no process crash); Studio build/freshness: `requiredStudioModules` walks the server's loaded require graph on every build check, a narrow `Module._load` hook records each lazily loaded `lib/`/`proxy/` module's mtime at load time (`LOADED_MODULE_MTIMES`, via `recordLoadedModule`) only on a cache miss (including a reload after clearing `require.cache`), `adoptLoadedModules` adopts that recorded load-time mtime without flagging first use and refreshes an adopted entry when a reload changes it, and `studioModuleFiles` watches every `lib/`/`proxy/` module in it plus a `lib/jarvis-*.js` scan and the explicit `lib/claude-chat.js` + `lib/edge-tts.js` entries, `studioUiFiles` scans `lib/center-ui/jarvis-studio.*`, `LOADED_BUILD` is captured at module load, `buildInfo` returns `startedAt`/`time`/`file`/`restartRequired`/`changed` server files/`ui` newest asset for `/health` and `/jarvis/status`, `startJarvisServer` returns `build`, `formatBuildLabel` prints the startup banner line, and `createJarvisServer({ sourceRoot })` can scan a fixture root in tests; releasing the last server for a fixture root prunes that root's `LOADED_MODULE_MTIMES` entries (`pruneLoadedModules`) while keeping the project root and other open roots, remembers up to 16 closed roots in `CLOSED_FIXTURE_MTIMES` (`rememberClosedFixtureMtimes`), and restores a reopened root's records via `restoreClosedFixtureMtimes`

  center-ui/
    index.html                 220  dashboard markup (Tasks, Chat, Desktop, Approvals, Usage, Schedules, New task tabs; Desktop form, session list with a `#desktopHistoryActions` clear-history slot, frame, steps, approvals, summary)
    app.js                    1.4k  dashboard logic (vanilla JS, no build step; Desktop view `loadDesktop`/`renderDesktopDetail`/`renderDesktopList`/`renderDesktopHistoryAction`/`refreshDesktopFrame` with polled steps, blob frame, two-step approvals and Stop, `desktopPairNote` `Freefall: provider ...; decider ...` line on approval cards, the selected session header, each session list item and the step feed's approval request/decision rows (`desktopApprovalNote` wraps it for approval fields; `stepsSig` includes `desktopProvider`/`desktopDecider` so a late fill re-renders those rows); `desktopDecisionBy` renders `by <decidedBy>` on decision rows beside that note in a right-aligned `.meta` wrapper, and `stepsSig` includes `decidedBy` too; `renderDesktopApprovalBadge` updates the Desktop tab's `#desktopApprovalCount` from health polls and desktop loads; `renderDesktopHistoryAction` shows a two-step `Clear finished` button only while finished sessions exist)
    app.css                    236  dashboard styles (incl. Desktop panel layout, list header/clear-history button, frame, step feed with the right-aligned `.meta`/`.by`/`.pair` notes, approvals)
    jarvis-studio.html         467  Jarvis Studio page (chat, build-change banner `#codeBanner` + `#codeReloadBtn`, voice, first-start preferred-name prompt and settings field, blocked-sound unlock button, voice status note, settings, memory, usage 7d/30d, approval log with Approved/Denied/Settings filters and an export progress line, assertive and polite live regions, wide-workspace chip, context meter, attachment chips)
    jarvis-studio.css          720  Jarvis Studio styles (reactor, build-change banner, tool cards + approval badges, unavailable tool rows, usage trend, approval cards + countdown, approval-log summary + approved/denied/timed-out/cancelled/cleared/changed states + export progress line, chips, context meter, preferred-name prompt, blocked-sound button)
    jarvis-studio.js          4.3k  Jarvis Studio UI: first-start preferred-name question (`loadProfile`/`askPreferredName`/`handleNameAnswer`), blocked-audio unlock (`unlockAudio`/`offerBlockedSpeech` with the silent WAV and speaker button), an always-open microphone (`maybeResumeListening` and `startListening` keep listening while a turn runs and while Jarvis speaks, `updateBusy` leaves the mic button enabled, `isSpokenEcho` drops Jarvis's own voice by word overlap with a wake-word exemption, `isStopCommand` stops speech and the running turn, `queueSpeech`/`renderPendingSpeech`/`flushPendingSpeech` hold up to five spoken messages during a turn and send them when it ends, `submitSpeech` barges in while Jarvis talks), Edge neural speech spoken while the answer is still being written (`speakStreamStart`/`speakStreamPush`/`speakStreamEnd` with `sentenceCut` cutting the stream into sentences, `flushPausedSpeech`/`pausedSpeechCut` speaking a partial sentence when the provider pauses for `SPEECH_PAUSE_MS` (2.5 s) with no new text while a fragment under `SPEECH_PARTIAL_MIN` (20) readable characters or an open code block waits and a word cut in half is left for the next chunk (cut back to the last space), one queue in `state.stream`, `enqueueSpeech` starting the next chunk's `fetchEdgeSpeech` while `playNextSpeech` plays the current one through `POST /jarvis/tts` and an `Audio` element, retrying a dropped socket or non-503 5xx once, `cleanForSpeech` dropping markdown, paths, flags, URLs, table pipes and emoji so the voice reads words and not punctuation, `sayWithBrowser` as the fallback and after `EDGE_RETRY_MS` (late voice list, dropped-request watchdog `SPEECH_START_TIMEOUT_MS`, pause/resume keep-alive for Chrome's 15-second cut-off) with `announceEdgeFallback` showing and politely announcing a notice with the failure reason when Edge fails or its audio cannot play and `renderVoiceStatus` noting it in Settings, `stopSpeechPlayback`/`finishSpeaking`, `detectSpeechLang` chooses the language from the answer's script, `loadEdgeVoices`/`renderEdgeVoices` group ~300 voices by language, voice engine / spoken language / Edge voice / preferred gender settings), safe Markdown (escape first; fenced and inline code spans protected before the emphasis/link/heading/list passes, so code stays literal), SSE, replay/reconnect, speech, tool cards with saved arguments + approval badge, per-tool approvals, tool availability, approval-log filters/counts + count-only badge refresh when closed + Load more paging + export-all with filter-named files, local-time stamps, an Exporting… state with a page-count progress line announced through its own polite background region (start, each page, result) whose messages are queued one at a time (word-count dwell, 1.4 s floor, 8 s ceiling, current plus newest three waiting, duplicates skipped across screen and queue, region cleared after the last dwell so a later repeat speaks), informational fallback/compaction notices, the manual-compact result and every toast on the same polite region + formula-safe CSV + honest timeout/cancelled/cleared/changed log/export outcomes, approval cards + countdown + `desktopApprovalSummary` line naming Freefall's provider/decider + specific timeout/cancelled outcomes, stop closes waiting cards + notes and announces a stop once per turn (a replayed `stopped` event confirms a temporary note in place and adds no second bubble; `{ stopped: false }` reloads the saved transcript and reports **Already finished**; a hung or failed stop aborts after `STOP_TIMEOUT_MS` 5 s and reports **Stop not confirmed** instead of claiming Stopped, then checks the saved transcript four times over about 10 s, then again whenever the tab becomes visible or the next message is sent, and once after the next turn ends; the lookup is turn-relative so an old note is confirmed behind a new turn and announced politely as **Earlier stop confirmed**), attachment chips, context meter, workspace chip, sessions, usage range, build freshness (`PAGE_LOADED_MS` navigation start, `BUILD_CHECK_MS` 30 s poll in `init`, `applyBuildInfo`/`refreshBuildInfo` on load, focus and visibility: sidebar `#sideVersion` build tooltip, `#codeBanner` asks for a restart when server modules changed or shows **Reload page** for page assets newer than the tab and clears after reload)

proxy/
  server.js                  2.5k  express server, API conversion, streaming, tool loop, health
  smart-executor.js          3.9k  26 base tools + optional 5 Freefall desktop tools, sandbox, command guard, approvals, context, SSRF, untrusted
  browser-overlay.js          375  "Danavam controls this tab" overlay
  chrome-attach.js            200  connect to the user's Chrome/Edge/Brave
  delete-confirm.js           245  red two-step delete dialog
  process-control.js          335  Windows Job Objects / POSIX process groups

freefall/                       a Freefall checkout, when a developer clones one here: a dependency, not Danavam code.
                                Danavam's own desktop code is lib/desktop/ and ships with npm. `danavam freefall install`
                                puts the checkout in ~/.danavam/freefall instead, and DANAVAM_FREEFALL_HOME overrides both.
```

test/
  platform.test.js            590  store, approvals, llm, discovery, scheduler, gateway, fitContext
  context.test.js             140  proxy context-window manager
  features.test.js             85  free models, usage warnings, waterfall, chat hints
  cli.test.js                 330  CLI, Claude auto-approve, executor hardening, free/tips
  team.test.js                227  `danavam team` multi-round debate against a mock provider
  auto-team.test.js           911  automatic detection, real debate, proxy injection/cache/stream/opt-out, concurrent dedupe, shared-run abort, usage ledger, operator cap
  center.test.js              1298  dashboard API and browser page; Desktop panel with a fake adapter (validation/availability, redaction, approval decisions and dedupe, `/api/health` `desktopPendingApprovals` count, effective provider/decider on session summaries, the status list, approval cards and `approval_request`/`approval_decision` event rows (dashboard, timeout, matched non-timeout refusal and matched handler approval, and unmatched session decisions, plus a dashboard Stop refusal recorded as `stop`) from explicit options, the ready event, configured-pair fallback (including late fills), finished-session history persisted across a restart with running sessions excluded and a hand-edited file sanitized, two centers sharing one `DANAVAM_HOME` merging their finished history instead of overwriting it, a child-process lock holder that snapshots the file and writes its row while the center finishes a task (the save waits, both rows survive and the lock file is removed), and then clearing it through the JSON-only `POST /api/desktop/history/clear` (415 without a JSON content type, a running task survives and finishes, the shared file is emptied and a repeat clear answers 0), including a deferred lookup that resolves after the request and a refusal were written, and a later ready event overwriting start options) and cleaned/redacted values, frame cache/errors, running-session frame reuse with stale fallback to `desktop.observe`, stop, shutdown) and a real-Chromium tray/approval test that checks the Desktop tab's pending-approval badge from another tab, its clearing, the session header/list `Freefall: provider ...; decider ...` line, the approval card's line, the step feed's pair on approval request/decision rows, the decision row's `by dashboard` note (and no `by` note on request rows) and a `late pair task` whose request row gains the pair after a deferred `providerInfo()` resolves (with no new event), then its decision shows `by dashboard`, and the two-step **Clear finished** button clearing the list and hiding itself
  center-chat.test.js         812  dashboard Chat tab: store, stream parser, service, API, .cmd launch, MCP args, permission bridge (`buildArgs` gate, stream-json prompt + allow round-trip + stdin lifecycle, deny/callback failure, unknown control error)
  jarvis.test.js             4.3k  Jarvis Studio: build time + restart-required/changed-module detection over HTTP (including shared require-graph modules, ignoring unrelated ones, a lazily loaded shared module whose load-time mtime is adopted per fixture build root, a lazy module edited after load but before the next health check (and a cache-cleared reload that updates its record), closing the last server for a fixture root prunes that root's load-time mtime records while another open or nested root and the project copy keep theirs, and reopening a closed fixture root restores its load-time records so an edit made while closed is still flagged across reopens while a fresh load adopts the new mtime, with a fixture `sourceRoot` and `formatBuildLabel`, a busy port moving to the next free one (and still failing with `autoPort: false`), store + audit rotation/counts/count-only cache/outcome filters, preferred-name store/service/system-prompt tests, agent loop, real executor, approvals (session, per-tool, delete, late request after delete, approval with no conversation id, decision from a missing or other conversation refused, tool-supplied card id cannot override, desktop approval event carries provider/decider), approval notes, workspace gate, tool availability, attachments, replay/detach (buffer survives previous turn's timer; rejoin polling renews the stop lease; a stale SSE close is ignored), context + compact, usage ranges, restart continuation, model/tool lists, audit, stop (including a stop during the answer reveal), deleting a running conversation (stops turn, cancels approval, no resurrection), renaming a running conversation (keeps stop control and title, blank title refused, direct rename blank title refused), step-limit wrap-up kept in history, memory edit is atomic and keeps its id/date/source, duplicate merge, blank edit keeps the old fact and blank add answers 400, id-less and duplicate-id facts are repaired and written back so edit/forget work, memory import validates the whole batch before one write and leaves memory unchanged on a bad entry, `jarvis.code` (four modes incl. `ask` → Claude `default`, permission cards `jarvis.code.<tool>`, per-tool remember, refusal and audited auto-approve), HTTP/SSE API, JSON 400/409 chat validation before SSE, CSP blocks inline scripts while allowing `data:` media, SSE ends with one `done` event, Edge TTS helpers with injected fetch/connect (SSML/controls, Sec-MS-GEC, binary frames, script detection, voice pick, voice-list cache/offline fallback and friendly names, synthesize success/errors/timeout) and `/jarvis/voices` + `/jarvis/profile` + `/jarvis/tts` routes with stubbed `edgeTts`, including one retry that recovers and failure after one retry, and a unit test for `pausedSpeechCut` (tiny fragment and open code block wait; a long unfinished sentence is spoken whole or cut back to the last space before its final word; a complete short sentence and a single long word stay whole) plus the `SPEECH_PAUSE_MS` timer wiring, and the `desktopApprovalSummary` helper (provider/decider line formatted and escaped in the card)
  jarvis-browser.test.js     3320  real Chromium UI: every page is wired by `preparePage(page, errors)`, which sets the 60 s `NAV_WAIT` navigation budget (Playwright's 30 s default times out under a full parallel run) and collects console/page errors minus the one expected non-2xx - a 503 whose `message.location().url` is `/jarvis/tts`, the Edge-voice fallback the page is built for; a 503 from any other route is still reported, which "ignores only the Edge voice 503, and still reports one from another route" pins by fulfilling both `/jarvis/tts` and `/jarvis/history` with 503 and asserting exactly one is collected. `startTestServer` seeds a saved preferred name so the one-time first-start name question never consumes the first test message; build-time sidebar tooltip, reload banner when a page asset changes after load (clears after clicking **Reload page**) and restart banner when a server module changes, a fake SpeechRecognition proving a question spoken while Jarvis thinks is held and sent when the turn ends and that a spoken "stop" stops the turn without becoming a message, send turn, waits for the final streamed text before checking an answer, speaks an unfinished sentence when the mocked stream pauses mid-answer (the partial chunk starts before the final arrives and the rest follows; a pause inside `machine` leaves `mach` for the second chunk because the first stops at the last space), inline code stays literal while Markdown outside it formats, approve tool, toast + manual-compact polite announcements caught with the note/toast inside one waitForFunction so they cannot miss the 1.4 s dwell, an Edge 503 fallback notice with the failure reason and the browser voice speaking the answer and no second Edge call during the cooldown (the test helper seeds a preferred name so the first-start name question is skipped), card copy/duration/approval badge, real 400 ms timeout outcome label, stop cancels a waiting approval and a replayed `stopped` event does not duplicate its note, a late stop answered `{ stopped: false }` reloads the saved answer with no local stop note, a hung stop POST and a fast failed stop POST both reporting **Stop not confirmed** while the saved transcript keeps the completed answer, an unconfirmed stop reconciled to **Stopped** when the server actually processed it, one saved seconds later, one reconciled when the tab becomes visible again, one reconciled when the next message is sent, one confirmed after the next turn ends behind the new user message while the status stays **Ready** and the polite region speaks **Earlier stop confirmed**, one where a replayed `stopped` event confirms the temporary note in place, per-tool allow + clear, badge refresh after clear and workspace widening, closed-panel countOnly=1 vs open limit=200 audit requests, reloaded arguments, unavailable tool rows, ticking approval countdown, approval-log label + Approved/Denied/Settings filters (each excludes the other outcomes) + closed-panel badge + Load more paging + export-all with filter-named, local-time-stamped files, a held-route Exporting… check with aria-busy, a chat sentinel in the assertive region left untouched, polite background announcements, toast + fallback/compaction + manual-compact polite announcements, two polite toasts in one tick spoken in order at least a second apart, a long polite announcement waiting longer than the 1.4 s floor, an A-B-A burst speaking A only once, the same toast spoken again after its dwell, export progress counts, and formula-safe CSV + honest timeout/cancelled/cleared/changed log labels and export outcome, attachment chips, 7d/30d usage, context meter + compact, reconnect after reload, phone-sized drawer + rename, workspace confirm + chip, desktop approval card naming the Freefall provider/decider, console errors (skips without Playwright)
  docs.test.js                145  the documentation gate: passes here, and really fails when docs fall behind
  freefall.test.js            1355  optional Freefall desktop adapter contract, desktop tools + approvals (desktop.task start/mid-task approval metadata with explicit provider/decider override and configured fallback, `providerInfo()` light `config` bridge read, `status()` bounded display discovery with the `config` fallback, cache reuse, config/env invalidation, shared concurrent reads, failure retry), provider-key child env, Full-access MCP desktop gating/auto-approve audit, session frame retention/forgetting, `latestFrame(sessionId)` lookup, and `approval` events carrying the structured `timedOut` flag (countdown timeout vs handler failure), live desktop checks (skipped without the adapter), Jarvis/proxy result summaries, stop/delete cleanup, CLI status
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
  sse-format.test.js          213  server-sent events
  upstream-timeout.test.js    135  a provider that accepts and never answers
  model-check.test.js         256  which models this key can really use, and the 404 that says so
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
   credentials, security-boundary, financial, desktop-control, or plan.
3. If a category matched, `ApprovalEngine.request(info)` decides:
   - `allow` list: approved, `decidedBy: pre-approved`;
   - `auto`: approved, `decidedBy: auto-approve`;
   - `deny`: refused (fail closed);
   - `interactive`: asks twice in the terminal;
   - `queue`: writes a pending approval and waits for the dashboard or
     `danavam task approve`.
   For `desktop.task`, `SmartExecutor` attaches `desktopProvider` and
   `desktopDecider` (explicit tool parameters win over the configured Freefall
   pair from `providerInfo()`); Jarvis's approval card shows that line, and
   mid-task confirmations reuse the same values. The Command Center Desktop
   tab's approval cards show the same line too (`cleanDesktopPair` /
   `desktopApprovalNote`): the session's `ready` event pair wins, then explicit
   start options, then one non-blocking `providerInfo()` read for a missing
   half that updates any pending card. `providerInfo()` caches the configured
   pair in the adapter keyed on the inputs Freefall reads (`providerInfoKey`),
   so only the first card or session after a config/environment change starts
   the Python bridge; that read uses the light `config` op (`op_config`, only
   `load_config()`, no capture backend import or display enumeration), so it
   returns the pair instead of hitting the 5 s timeout while displays are
   listed. Concurrent callers share that read and a failed read is retried
   next time.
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
- Desktop tab (`lib/center-ui/app.js` `loadDesktop`, `renderDesktopDetail`,
  `renderDesktopList`, `renderDesktopHistoryAction`, `refreshDesktopFrame`,
  `renderDesktopApprovalBadge`): polls `/api/desktop/*` and shows Freefall readiness, a
  task form (dry-run default, guide, drive with a confirmation checkbox), the
  session list with a two-step **Clear finished** button in `#desktopHistoryActions`
  (shown only while finished sessions exist), a live frame shown as a blob URL
  (`img-src 'self' blob:` CSP), the step feed, two-step Approve / Refuse cards
  and Stop. `GET /api/health`
  includes `desktopPendingApprovals` (total pending across desktop sessions);
  `renderDesktopApprovalBadge` updates `#desktopApprovalCount` on the Desktop
  tab from every health poll and `loadDesktop`, so waiting approvals show a
  red count while you are on another tab and clear when decided or ended. `createCenterApp`
  keeps desktop sessions in memory (max 30; 400 events each) and persists the
  last 20 finished sessions (terminal statuses only, summary plus last 100
  events) atomically to `~/.danavam/desktop-sessions.json` on finish/prune
  (`persistDesktopHistory`), reloading them on start (`loadDesktopHistory`).
  A deliberate replace save (`persistDesktopHistory({ replace: true })`) backs
  `POST /api/desktop/history/clear`: it needs `Content-Type: application/json`
  (415 otherwise), drops every inactive finished record from memory, leaves
  running tasks, rewrites the file without merging and answers
  `{ ok: true, cleared }`; the panel's two-step **Clear finished** button calls it.
  Each save holds a short-lived `desktop-sessions.json.lock` through
  `store.withLockSync` (1 s timeout; locks from dead processes are taken over),
  re-reads the file inside the lock, cleans its rows with `cleanHistoryRow`, merges
  them with this process's finished rows (the local row wins on an id
  collision), sorts by `finishedAt`, keeps the last 20 and writes; sequential
  stale-memory overwrites and simultaneous finishes between Command Centers
  sharing one `DANAVAM_HOME` are both covered (a save that cannot get the lock
  within 1 s is skipped rather than blocking the dashboard). Running sessions
  are never written, and loaded/merged rows are restricted to `dc_...` ids and
  terminal statuses and re-cleaned/redacted (`cleanHistoryEvent`). It accepts an
  injectable `desktopAdapter` (default `lib/desktop`), runs
  `desktop.execute('desktop.task', ...)` with `onDesktopEvent` and
  `confirmHandler`, records dashboard decisions as `decidedBy: "dashboard"` and
  dedupes the session's echoed approval event, labels a session-reported
  decision with `desktopSessionDecisionBy` (`"handler"` for an approval,
  `"timeout"` when the session's `approval` event carries `timedOut: true` or
  an older event's reason says it timed out, `"session"` otherwise, used on
  both matched and unmatched events), denies pending approvals on stop/end/shutdown as `decidedBy: "stop"`, `"session"` and
  `"shutdown"` respectively, validates/caches frames (JPEG/PNG/WebP, 16 MiB, 700 ms)
  and redacts text, summaries, errors and reasons. `desktopSummary` returns the
  session's effective `provider`/`decider`: the `ready` event pair wins over
  start options, a missing half is filled once per session through
  `desktop.providerInfo()` without blocking the card or task start, and a late
  fill updates the session summary, the session list/header, still-pending
  approval entries and their `approval_request`/`approval_decision` event rows;
  the authoritative `ready` pair overwrites provisional start-option values on
  pending cards and those event rows too (`applyPairToPending({ overwrite })`).
  Every `approval_decision` row carries the effective
  `desktopProvider`/`desktopDecider` from `desktopDecisionPair(record, entry)`
  (dashboard decisions, session-reported approvals, timeouts and stop/end/
  shutdown refusals), so an audit replay needs no join on `approvalId`. Pending approval cards name the effective
  `desktopProvider`/`desktopDecider`; both the card (`desktopApprovalNote`) and
  the header/list (`desktopPairNote`) in `lib/center-ui/app.js` render
  `Freefall: provider ...; decider ...`. `renderDesktopDetail` appends the same
  `desktopPairNote` text in a `.pair` span on every step-feed event carrying
  `desktopProvider`/`desktopDecider` (approval request and decision rows), and
  `stepsSig` includes both fields so a late fill re-renders those rows even
  though no new event was pushed. `desktopDecisionBy(decidedBy)` adds a muted
  `by dashboard`/`by handler`/`by timeout`/`by session`/`by stop`/`by shutdown`
  label
  (`.by`) inside a right-aligned `.meta` wrapper next to that pair note on
  decision rows; `stepsSig` includes `decidedBy` too. On a cache miss the frame
  route first asks `desktop.latestFrame(id)` for the running v1 session's own
  captured frame (used when it is at most 5 s old and valid), so the panel
  does not spawn a new capture process every second; it falls back to one-shot
  `desktop.observe` when no fresh session frame exists. `stopDesktopRecord` accepts
  the real adapter's `{ ok, stopped }` stop result, and
  `app.locals.desktop.stopAll()` runs on Ctrl+C.

| Route | Handler | Notes |
|---|---|---|
| `GET /api/desktop/status` | `createCenterApp` | Freefall availability/version/modes and sessions, newest first (each session summary carries `provider`/`decider` when known; includes finished-session history reloaded from `desktop-sessions.json`) |
| `POST /api/desktop/history/clear` | `createCenterApp` | requires `Content-Type: application/json` (415 otherwise); removes every finished desktop session from memory, leaves running tasks, rewrites the history file through `persistDesktopHistory({ replace: true })`, answers `{ ok: true, cleared }` |
| `POST /api/desktop/tasks` | `createCenterApp` | starts a desktop task (`{ task, mode?, confirmDrive?, provider?, decider? }`); `drive` needs `confirmDrive: true`; 503 when Freefall is unavailable; answers the session summary with `provider`/`decider` when known |
| `GET /api/desktop/sessions/:id` | `createCenterApp` | session summary (with `provider`/`decider` when known), events and pending approvals (each pending approval carries `desktopProvider`/`desktopDecider` when known, from the ready event, start options or `providerInfo()`; `approval_request` and `approval_decision` events carry the same fields, and a late pair fill or a `ready` event updates them along with the pending approval) |
| `GET /api/desktop/sessions/:id/frame` | `createCenterApp` | cached/fresh JPEG/PNG/WebP bytes while running (prefers a fresh `latestFrame(id)` from the running session, falls back to `desktop.observe`); 409 otherwise |
| `POST /api/desktop/sessions/:id/approvals/:aid` | `createCenterApp` | `{ approved: boolean }`; first decision wins, recorded as `decidedBy: "dashboard"` |
| `POST /api/desktop/sessions/:id/stop` | `createCenterApp` | stops this task through `desktop.stop({ all: false }, { sessionId })`, refuses pending approvals as `decidedBy: "stop"`, answers `{ ok, stopped }` |

All seven sit behind the `/api` bearer-token, Host and same-origin middleware.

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
   only attached to a localhost URL. With `onPermissionRequest` set (used by
   Jarvis `ask` mode), it also passes `--input-format stream-json
   --permission-prompt-tool stdio`, writes the prompt as one stream-json user
   message, answers each `control_request` (`can_use_tool` → allow with
   `updatedInput`/`toolUseID`, deny on refusal or callback failure, error for
   unknown subtypes) and closes stdin on `result` so the CLI exits.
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
   access. When Freefall is ready, the five `desktop.*` tools (`desktop_observe`,
   `desktop_act`, `desktop_task`, `desktop_stop`, `desktop_status`) join the
   list only in Full access (`bypassPermissions`); Safe and Plan never get
   them. Desktop approvals in this bridge are handled by the adapter's
   `approveMcpApproval`, which refuses outside Full access and in Full access
   logs `decidedBy: "auto-approve"`; browser financial actions stay refused.
   Visible launches use the installed Chrome/Edge/Brave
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
   same Safe/Full split as the Chat tab; with Freefall ready its Full access
   tool list also includes the five `desktop.*` tools (auto-approved and logged
   as `decidedBy: "auto-approve"`).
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

Every response carries `securityHeaders`: `Content-Security-Policy` with
`script-src 'self'` (the page has one external script and no inline handlers, so
inline scripts and inline event handlers are refused), `style-src 'self'
'unsafe-inline'`, `default-src 'self'`, `base-uri 'none'`, `form-action 'self'`
and `frame-ancestors 'none'`, plus `X-Frame-Options: DENY`,
`X-Content-Type-Options: nosniff` and `Referrer-Policy: no-referrer`.

Routes (all loopback; a malformed loopback `Host` or port answers `400` JSON
before URL parsing; `POST` and `PATCH` must send JSON and pass the same-origin
check):

| Route | Handler | Notes |
|---|---|---|
| `GET /health` | inline | liveness plus `build` (`startedAt`, `time`, `file`, `restartRequired`, `changed` server modules, `ui` newest page asset) |
| `GET /jarvis/status` | `JarvisService.status` | version, workspace, tool count, models, `approvalTimeoutMs`, `limits`, `reconnect`, and the same `build` freshness object as `/health` |
| `GET /jarvis/models` | `JarvisService.listModels` | `id`, `provider`, `providerName`, `label`, `free`, `tools`, `contextWindow` |
| `GET /jarvis/tools` | `JarvisService.toolsWithCapabilities` | category, risk and availability from `lib/tool-registry.js` after capability detection |
| `GET /jarvis/sessions` | `jarvisStore.listSessions` | newest first, from the `sessions/index.json` summary cache |
| `GET/POST/PATCH/DELETE /jarvis/session` | `getSession`, `createSession`, `renameSession`, `deleteSession` | PATCH takes `{ id, title }`, trims it, caps it at 200 characters and refuses a blank or non-string title with `400`, then patches the live session in place so a running turn keeps its controller and new title; DELETE stops a running turn and cancels waiting approvals first, and marks the live session deleted so late saves cannot recreate the file |
| `GET/POST /jarvis/profile` | `JarvisService.profile`, `saveProfile` | read or set `{ name, asked? }` stored in `~/.danavam/jarvis/profile.json` (`name`, `askedAt`); a name is 1-40 letters, spaces, `.`, `'` or `-` and an invalid one answers `400`; an empty name with `asked: true` remembers that the question was answered without a name |
| `POST /jarvis/chat` | `streamChat` → `JarvisService.chat` | SSE; body may carry `attachments`. `validateChat` runs before the stream opens: empty/too-long/bad attachment answers JSON `400`, a running conversation answers JSON `409`. Each response gets a `turnToken`; a late close from an older stream is ignored so it cannot detach or stop a newer turn. A turn carries exactly one `done` event: the one from `JarvisService.chat`, or a fallback from `streamChat` only if `chat` throws before emitting it |
| `GET /jarvis/events` | `JarvisService.events` | replay buffer + re-attach after a reload; each read renews the grace period (a lease), so polling keeps the turn alive and a reconnected page that is then closed still has its turn stopped after the grace; same-origin (it changes state), listed in `STATEFUL_GETS` |
| `POST /jarvis/stop` | `JarvisService.stop` | stops the running turn now, cancelling a waiting approval as `cancelled`; a turn that still finishes normally saves one stop note in its `finally`; answers `{ stopped: false }` when no turn is running, and the page then keeps the saved answer and reports it had already finished; the page waits up to 5 s or a fast failure before reporting **Stop not confirmed**, then re-checks the saved transcript four times over the next 10 s, keeps the check armed across a new turn and checks again when the tab becomes visible, before the next message is sent, and after a new turn ends, updating the note and status to **Stopped** if the server confirmed it (announced politely as **Earlier stop confirmed** when the note belongs to an older turn); a replayed `stopped` event rewrites the temporary note instead of adding a second one |
| `POST /jarvis/approve` | `JarvisService.decideApproval` | requires `sessionId` (`400` when missing); the id must match the waiting card's conversation or the card stays pending (`404`); `always` (session) or `alwaysTool` (one tool) |
| `POST /jarvis/approvals/clear` | `JarvisService.clearToolApprovals` | forgets the per-tool list, audited with `outcome: "cleared"` |
| `POST /jarvis/compact` | `JarvisService.compact` | `409` while a turn runs |
| `GET /jarvis/voices` | `edgeTts.listVoices` | `?refresh=1` refetches; returns `voices` with short `friendlyName` labels, `source` (`edge` or `builtin`), `defaultVoice`, `maxChars`; a failure is cached for 60 s, never throws |
| `POST /jarvis/tts` | `edgeTts.synthesize` | body `text` (required, ≤3,000 chars; `400`/`413`), optional `voice`, `lang`, `gender`, `rate`, `pitch`; a valid `voice` must pass `edgeTts.isVoiceName` or it is ignored; picks a voice for `lang`/`gender` when `voice` is absent; returns `audio/mpeg` with `X-Jarvis-Voice` naming the voice actually used; one failed synthesis is retried once with the same options, then a failure answers `503` `{ error, code: "edge_unavailable", retried: true, fallback: "browser" }`; sends text to Microsoft's Edge read-aloud service |
| `GET /jarvis/usage` | `JarvisService.usage` | `?days=N`, clamped 1–60, default 7 |
| `GET/POST /jarvis/memory` | `memory`, `remember`, `forget`, `memoryAction` | tool actions are awaited; a refusal (including blank fact text or a blank edit replacement, which keeps the old fact) answers `400`; a valid edit replaces the fact in one atomic write under the same id; reading repairs facts without a unique id and writes them back once; `import` validates and deduplicates the whole array before one write, so a bad entry leaves memory unchanged |
| `GET /jarvis/audit` | `JarvisService.auditLog` | `?limit=&offset=&approved=&autoApproved=&outcome=&countOnly=1`; returns `entries`, whole-log `total`, and `matched` before the limit; `countOnly=1` returns no rows and answers the whole-log total from a size/mtime cache; `outcome=denied` excludes timeout/cancelled/cleared/changed, `outcome=approved` excludes settings changes, and `outcome=settings` selects cleared + changed |

Build freshness: `lib/jarvis-studio-server.js` captures `LOADED_BUILD` when the
module loads. `requiredStudioModules` walks the server's loaded require graph
on every build check, and `studioModuleFiles` watches every `lib/` and `proxy/`
source module in it, plus a `lib/jarvis-*.js` scan and the explicit
`lib/claude-chat.js` and `lib/edge-tts.js` entries; unrelated modules are not
watched. When a shared module is first required lazily after startup, a narrow
`Module._load` hook records its mtime just before Node reads it
(`LOADED_MODULE_MTIMES`, keyed by resolved absolute filename); `adoptLoadedModules`
puts that load-time mtime in the snapshot without reporting it as a change, so
first use is clean and any edit after it loaded (even before the next build
check) sets `restartRequired`. Only a cache miss records a new mtime, so a cached
`require` keeps the loaded record while clearing `require.cache` and loading new
code updates the snapshot. A fixture `sourceRoot` is registered in
`FIXTURE_BUILD_ROOTS` while its server is open (`retainBuildRoot`), so the hook
records each open root's own copy at that moment and fixture tests use their own
mtimes instead of the real files'. When the last server for a fixture root
closes, `retainBuildRoot` removes the root and `pruneLoadedModules` deletes the
`LOADED_MODULE_MTIMES` entries under it; entries under the project root or
another still-open fixture root (including a nested root) are kept. The pruned
entries are saved in the bounded `CLOSED_FIXTURE_MTIMES` cache (the last 16
closed roots) by `rememberClosedFixtureMtimes`, and `retainBuildRoot` restores
them on the first reopen with `restoreClosedFixtureMtimes` without overwriting
a newer live record, so a module still in `require.cache` is compared with its
original load-time mtime and an edit made while the root was closed still sets
`restartRequired`; a cache-cleared reload while open records and adopts the new
mtime. It reports the newest `lib/center-ui/jarvis-studio.*` asset
mtime as `build.ui` on every `/health` and `/jarvis/status` read. A server
module changed after load sets `restartRequired` and lists it in `changed`;
`startJarvisServer` returns the same `build` object and both startup banners
print `Build: YYYY-MM-DD HH:mm (file)` through `formatBuildLabel`. The page
compares `build.ui.time` with its navigation start (`PAGE_LOADED_MS`), checks
`/health` on load, on focus or visibility and every 30 s, and shows
`#codeBanner` with a restart message for changed server modules or a **Reload
page** button for newer page assets. `createJarvisServer({ sourceRoot })`
captures a fixture root and keeps it registered while open so tests can edit
files without touching the repo and still record lazy loads per root.

One user turn:

1. `POST /jarvis/chat` first calls `JarvisService.workspaceGate` and then
   `JarvisService.validateChat` before the SSE stream opens (`streamChat`).
   `workspaceGate` refuses a `workingDir` outside `defaultWorkingDir` with JSON
   `428`, `code: "workspace_widening"`, and the resolved `workingDir` unless
   the request sends `allowWidening: true`; `POST /jarvis/session` and
   `JarvisService.createSession`/`ensureSession` apply the same rule, and a
   confirmed change writes a `tool: "workspace"` audit line with
   `decidedBy: "ui"` (`_auditWorkspace`). The default folder and any folder
   inside it need no confirmation. `validateChat` then checks the text,
   attachments, `MAX_MESSAGE_CHARS` and `session.running` without changing
   anything and throws errors with `status` `400` or `409`, which `streamChat`
   returns as JSON so the page's non-OK path restores the draft and chips.
   With both checks passed, the endpoint opens the SSE stream and calls
   `JarvisService.chat` (`lib/jarvis-agent.js`), which uses the pieces
   `validateChat` parsed.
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
   card's `id` and `sessionId` are generated by the service and override any
   values in the tool's `info`, so a tool cannot point its card at another
   approval or conversation. The
   decision must carry the card's `sessionId`; a missing or different
   conversation id is refused and leaves the card waiting. The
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
   then emits `final`. At `maxTurns`, `_forceFinal`'s wrap-up answer is also
   pushed to `session.messages` and saved, so the next turn's model sees its
   own final answer.
5. Sessions, transcript, usage, memory and the approval audit live under
   `~/.danavam/jarvis/`. Running turns stay in memory; `lib/jarvis-store.js`
   strips runtime fields (`controller`, `running`) before writing, so a
   restart cannot leave a session permanently "running". Deleting a running
   conversation calls `stop` and cancels waiting approvals first, marks the
   live session object `deleted`, and `saveSession` ignores any later save
   from its unwinding turn, so the deleted file is not recreated. A tool that
   asks for approval after its session is gone, or with no conversation id at
   all, is refused at once and audited
   as `cancelled`, so it cannot hold the turn for the approval timeout.
   `getSession` reloads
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
   bubble. `renderMarkdown` escapes HTML first and pulls out fenced code blocks
   and inline code spans before the bold, italic, link and bare-URL passes, so
   characters inside code stay literal; restores them after headings/lists and
   newline-to-`<br>`. Tool calls use non-streaming mode for reliability.
9. **Memory tools:** the `jarvis.memory` tool supports `add`, `list`, `forget`,
   `edit`, `search`, `export`, `import`, and `forgetAll` actions. `edit` goes
   through `editFact`, which validates the replacement before anything is
   written, updates the text in one atomic write keeping the id, date, source
   and place (merging into a matching fact), and leaves the old fact intact for
   a blank replacement. `readMemory` gives every valid fact a unique stable id
   (repairing older or hand-edited files without one and splitting duplicates)
   and writes the repaired list back once, so the Memory panel can edit and
   forget each fact individually. `import` goes through `importFacts`, which
   validates every entry (object with non-blank text) before reading or writing,
   skips existing facts and duplicates in the batch, keeps valid dates/sources,
   and writes once; a bad entry answers `400` with memory unchanged. The Memory
   panel UI includes a search filter, sort dropdown (newest/oldest/A–Z/Z–A),
   export/import buttons for JSON, and a "Forget all" button with triple
   confirmation. The 300-fact cap is enforced in `lib/jarvis-store.js`.
10. **Session search and rename:** the sidebar has a search input to filter
    conversations by title in real-time. Double-click a session to rename it
    via a prompt. `PATCH /jarvis/session` endpoint accepts `id` and `title`,
    trims it, caps it at 200 chars and refuses a blank or non-string title with
    `400`, so an empty name is never saved. `JarvisService.renameSession` loads
    a saved conversation
    through `getSession` first, so a row that has not been opened since a
    restart can still be renamed. It sets `title` on that live session object
    and saves it rather than replacing the cached object, so a running turn
    keeps its controller for **Stop** and its final saves keep the new title.
    The service method trims and caps the title itself and returns `null` for
    a blank or non-string title, so a direct caller cannot clear the name.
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
    `MAX_REPLAY_EVENTS` 400) with a sequence number. When a turn ends its
    buffer is kept for `REPLAY_TTL_MS` (60 s); the expiry timer deletes only
    when `this.replay.get(session.id)` is still that turn's buffer, so a quick
    next turn's buffer is not cleared by the previous turn's timer. Each SSE
    response gets a random `turnToken`, passed to `chat` and stored in
    `turnTokens` for that turn. When the SSE response closes before the turn
    ends, `streamChat` first checks `isCurrentTurn(sessionId, turnToken)` so a
    late close from an older stream does nothing, then calls
    `JarvisService.detach(sessionId, undefined, turnToken)` instead of `stop`:
    a timer (`detachGraceMs`, `DETACH_GRACE_MS` 120 s) stops the turn only if
    nothing re-attaches. `detach` also rejects a mismatched token. `GET /jarvis/events?id=&since=`
    returns `{ running, seq, available, events }` and re-attaches, restarting
    that timer through `_armDetach`; each read is a lease, so `pollReplay`'s
    reads keep the turn alive and a closed tab lets the timer fire. In the UI
    `resumeTurn` runs after `openSession`, replays the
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
server requires a loopback `Host` header (DNS-rebinding guard; a malformed
loopback `Host` or port is caught at URL parsing and answered `400` JSON
instead of throwing out of the async handler), rejects cross-origin
`POST`/`PATCH`, requires JSON on both and caps the body at 1 MB.
`audit.jsonl` is capped (`rotateAudit`, 2 MB / `MAX_AUDIT_LINES` 5,000) so it
cannot grow without bound. Voice input/output is entirely browser-side
(`SpeechRecognition` and `speechSynthesis`); only recognised text is sent.

Jarvis also exposes the optional Freefall desktop tools when the adapter is
ready: `desktop.act` and `desktop.task` raise approval cards, screenshots are
stripped to a text summary for text-only turns (`withoutImageData`), and
`JarvisService.stop` stops the conversation's desktop tasks through
`SmartExecutor.stopSessionCommands` (also called by `deleteSession`).

### 4.14 Desktop automation (Freefall, optional)

1. Danavam's desktop code is `lib/desktop/` and ships with npm; the Freefall
   checkout it drives is a dependency. `proxy/smart-executor.js` loads
   `lib/desktop/index.js` through `loadDesktopAdapter()` inside a try/catch at
   module load (`SmartExecutor.DESKTOP_ADAPTER`). If no checkout is found,
   `DANAVAM_FREEFALL_DISABLED=1` is set, or `adapter.probe()` fails, the 5
   `desktop.*` definitions are not appended and the base 26 tools stay.
   Re-cloning or deleting the Freefall checkout never removes the adapter.
2. `probe()` is cheap and synchronous (no spawn). `freefallHome()` picks the
   checkout: `DANAVAM_FREEFALL_HOME`, then a sibling `freefall/` folder in the
   repo, then `~/.danavam/freefall`. When none of them holds a checkout it
   answers with the `~/.danavam/freefall` candidate (the one
   `danavam freefall install` writes), not the first one, so the reason never
   names a `freefall/` folder inside `node_modules`; an explicit
   `DANAVAM_FREEFALL_HOME` is still answered as given. Inside it `probe()` checks
   `DANAVAM_FREEFALL_PYTHON` / `DANAVAM_FREEFALL_BIN`, then `<checkout>/.venv`
   (`Scripts/` on Windows, `bin/` on POSIX), then `PATH`, and requires
   `lib/desktop/bridge.py`. `_detectCapabilities()` runs this in both the
   full and the browser-only scan and stores `caps.desktop`;
   `lib/tool-registry.js` uses it for availability and `unavailableReason`, and
   `GET /health` exposes it.
   `probe()` also reports `inputSupported` (`inputSupported()`: win32 and
   darwin only). Freefall's `act/backend.py` picks `WindowsBackend` on win32
   and `QuartzBackend` otherwise, and its `pyproject.toml` gates every pyobjc
   wheel on `sys_platform == 'darwin'`, so there is no Linux input backend at
   all - capture (`mss`) still works. `requireInputSupport()` therefore refuses
   `desktop.act` and `task()` with `mode: "drive"` before anything spawns,
   `status()` drops `drive` from `modes`, `showFreefallStatus` in `bin/cli.js`
   prints it, and `desktopInfo()` in `lib/command-center.js` mirrors both
   (`POST /api/desktop/tasks` answers 400 for drive). On macOS and Linux
   `probe()` asks for `python3` before `python`; Windows keeps the reverse
   order, because its installer provides `python` and no `python3`.
3. `_executeDesktop()` runs the adapter. `desktop.observe` and `desktop.act`
   spawn `lib/desktop/index.js` -> `lib/desktop/bridge.py` (one JSON request
   on stdin, one JSON response on stdout): `observe` returns a JPEG data URI
   unless `base64: false`; `act` runs Freefall command lines live and refuses
   risky targets through a deny-on-confirm SafetyGate (`denied: true`,
   `securityBlock: true`). `desktop.act` and `desktop.task` are classified
   `desktop-control` in `lib/approvals.js`; the other three need no approval.
   `desktop.observe` saves `path` only inside the working folder
   (`resolveSafeSavePath`). `proxy/server.js` (`stripImageData`) and
   `lib/jarvis-agent.js` (`withoutImageData`) replace the image with a text
   summary for non-vision / text-only turns.
   `desktop.status` and `danavam freefall status` call `status()` in
   `lib/desktop/index.js`: the heavy `info` bridge read (capture import +
   display enumeration) gets its own 5 s budget (`displaysTimeoutMs`); when it
   fails or times out the answer keeps the probe's version/platform/Python/CLI
   paths and the running list, reads `provider`/`decider` through the cached
   light `config` op (`providerInfo()`), and reports `displaysError` instead
   of a fatal `error` (the CLI prints `Displays: unavailable (reason)`).
   `danavam freefall stop --list` calls `running()` (the task registry only, no
   bridge process).
4. `desktop.task` spawns the `freefall` CLI (`run --quiet --live --yes-live` or
   `--dry-run`, `--provider=`, `--decider=`, `--max-turns=`, `--text=`), kills
   the process tree (`taskkill /pid <pid> /T /F` on Windows, process group on
   POSIX) on timeout or stop, and records the task in
   `os.tmpdir()/danavam-freefall-tasks.json` so `danavam freefall stop` can stop
   it across processes. `desktop.stop` stops this session's tasks; `all: true`
   or `taskId` stops recorded ones. `SmartExecutor.stopSessionCommands` /
   `closeAllSessions` and `JarvisService.stop` stop desktop tasks with the
   session; deleting a Jarvis conversation calls `stop` first.
4a. **`desktop.task` runs as a Freefall v1 session** (`lib/desktop/session.js`),
   which is the path that makes desktop automation usable. `task()` in
   `lib/desktop/index.js` prefers it (`sessionPathEnabled`, off with
   `DANAVAM_FREEFALL_SESSION=0`) and falls back to `cliTask` only when the
   session cannot start. `DesktopSession.start()` asks the OS for a free
   loopback port, spawns `freefall serve --host 127.0.0.1 --port N` with a
   random `FREEFALL_OWNER_TOKEN`, spawns `bridge.py --serve` (one long-lived
   process: `ping`, `frame`, `exec`, `state`, `release`), opens
   `ws://127.0.0.1:N/v1/session`, and sends `session.create` with
   `owner_nonce` + `HMAC(token, "freefall owner app\n" + nonce)`.
   `_onCreated` verifies the brain's answering proof over the **brain** role
   label with `timingSafeEqual` and tears the session down if it does not
   match. Then `runTask` sends `input.text.append`, pumps frames (binary
   `>BdI` header then `media.frame.meta`; the JPEG must come first), keeps
   the newest captured frame for a live viewer (`latestFrame()`, cleared on
   stop; `lib/desktop/index.js` `latestFrame(sessionId)` finds it across
   `runningSessions` for the Command Center frame route), runs
   `computer.commands` through the bridge and answers
   `computer.command.results`, and turns `confirm.request` into a
   `desktop-control` approval through `context.confirmHandler`
   (`SmartExecutor._requestDesktopConfirm`) before answering `confirm.reply`.
   Each `approval` event carries `approved`, `reason` and a structured
   `timedOut` flag: true only when `_withTimeout` rejected with
   `APPROVAL_TIMEOUT`, false for normal decisions, no handler and handler
   errors (the latter now say `approval handler failed (...)`).
   `_onConfirm` passes Freefall's own `timeoutMs` (from `countdown_s`, 60 s in
   `freefall/src/freefall/server/dispatch.py`, which Freefall enforces itself)
   to the handler, `_requestDesktopConfirm` carries it into the approval
   payload, `JarvisService.requestApproval` uses it for the card's timer and
   `expiresAt` (capped by its own `approvalTimeoutMs`), and the Command Center
   `confirmHandler` sets `expiresAt` on the pending card and refuses it with
   `decidedBy: 'timeout'` when the window closes. Without that the card
   claimed 30 minutes and a late Allow was reported as approved while Freefall
   had already answered for itself.
   `task.updated` with `done`/`stopped` ends the task; a brain `error` that is
   not an audio one ends it as `failed` instead of waiting out the timeout.
   **Never emit an `error` event from this class** — an EventEmitter throws
   when nothing listens, so it is emitted as `failure` and recorded as type
   `error`. `target_app`, `capture: "app"` and `ax.elements` are deliberately
   **not** declared: the bridge captures a display and injects globally and
   reads no accessibility tree, so `mode: "background"` and `app` are refused
   rather than claimed falsely (Phase 1b in docs/JARVIS-IMPROVEMENTS.md).
4b. `lib/desktop/install.js` backs `danavam freefall install`. `plan()`
   returns the ordered steps (clone or `git pull --ff-only`, `venv`, pip
   upgrade, `pip install -e .`) and `install()` runs them, streaming output
   line by line, then verifies with the same `probe()` the rest of Danavam
   uses. `--dry-run` prints the plan and writes nothing, which is what
   `test/freefall.test.js` exercises: nothing is cloned in tests.
4c. Jarvis sees screenshots when its model can: `lib/jarvis-agent.js`
   (`imageDataUri`, `withoutImageData`, `showImageTo`) keeps the metadata in
   the tool message (a tool message cannot carry an image) and pushes the
   picture as an `image_url` part in a following user message when
   `caps.vision` is set, keeping only the newest one. The pictures are
   collected in `pendingImages` and pushed **after** the whole tool-call loop:
   an assistant message with `tool_calls` must be followed by one tool message
   per `tool_call_id`, so pushing an image between them made a turn that
   called `desktop.observe` alongside another tool invalid and the provider
   refused the next request.
4d. A schedule can run a desktop task instead of a pipeline task:
   `addSchedule({ kind: 'desktop', desktop: { mode, allowDrive, provider } })`
   and `Scheduler.fireDesktop` in `lib/scheduler.js`. `fireDesktop` returns the
   **promise** for the run, and `Scheduler.fire` turns that into the string
   handle `desktop:<id>` (or null when skipped), because its three callers -
   the webhook route, `POST /api/schedules/:id/run` and `danavam schedule run`
   - treat the value as a task id and put it in JSON or print it. The CLI
   awaits the run itself, since a desktop task runs in that process. It calls
   the adapter directly (no task store, no worker), skips a second fire while its own run
   is still going (`desktopRuns`, because `_isRunning` cannot see a task with
   no id), refuses Freefall's mid-task confirmations unless the schedule has
   `approvalPolicy: 'auto'`, and audits every automatic approval with
   `decidedBy: 'auto-approve'`. `mode: 'drive'` needs `allowDrive` /
   `--allow-drive`: a scheduled run is unattended.
5. `bin/cli.js` adds `danavam freefall install|status|doctor|observe|act|task|stop`,
   lists the `desktop` category in `danavam executor tools` and shows Freefall
   readiness in `danavam executor capabilities`; `stop --list` reads
   `adapter.running()` and `status` prints `Displays: unavailable (reason)` when
   display discovery did not answer. `test/freefall.test.js` covers
   the contract and live checks (skipped without the adapter).
5a. Voice drives the desktop through Jarvis Studio:
   `lib/center-ui/jarvis-studio.js` hears the task (`handleSpeechFinal`),
   `lib/jarvis-agent.js` runs `desktop.task` and forwards the session's events
   with `onDesktopEvent` (formatted by `desktopStepLine`, which drops frames and
   marks the few lines worth speaking), and the page renders them in one card
   (`addDesktopStep`) and says them with `speakProgress`, which never cancels the
   answer. A waiting approval is answered by voice in `handleApprovalSpeech`:
   whole-utterance match only, two utterances to allow, one to deny, never a
   policy change and never a delete; `resumeListeningForApproval` turns the
   microphone back on, which `maybeResumeListening` will not do while the turn is
   busy. `danavam jarvis studio --listen` opens the page as `?handsfree=1` in a
   Chromium app window (`findChromium`, `openBrowser(url, { appWindow })` in
   `lib/jarvis-studio-server.js`) and `startAlwaysListening` does the rest.
5b. `danavam doctor` reports desktop readiness in its System section:
   version, which path `desktop.task` takes and the checkout's location, or
   the reason it is unavailable (always a warning, never a failure: desktop
   automation is optional).
6. Provider defaults come from Freefall's trusted user config
   `~/.config/freefall/config.toml` (`provider`, `decider`, `[base_urls]`,
   `[keys]`); a project `freefall.toml` cannot set those. The adapter's
   `childEnv()` reads Danavam's saved keys (for example
   `~/.claude/nvidia-key.txt` through `lib/keys.js`) into `NVIDIA_API_KEY`,
   `GROQ_API_KEY`, `OPENROUTER_API_KEY`, `ANTHROPIC_API_KEY` and
   `OPENAI_API_KEY` for the Freefall child when unset, so `[keys]` only names
   the variable and no secret is stored in config or exported to the user
   environment. The same five desktop tools are exposed through
   `lib/browser-tools.js` / `lib/browser-mcp.js` to Claude Code (Chat tab and
   `claude danavam`) in Full access only; `approveMcpApproval` refuses in Safe /
   Plan and auto-approves in Full access with a `decidedBy: "auto-approve"`
   audit log entry.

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
  desktop-sessions.json    last 20 finished Command Center Desktop sessions (summary + last 100 events each; never running sessions)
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

`os.tmpdir()/danavam-freefall-tasks.json` is the transient Freefall task
registry (running `desktop.task` pids, max 50 records, stale entries dropped
after 6 hours) so `danavam freefall stop` and `desktop.stop` work across
processes. It is not part of `~/.danavam`.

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
| `JarvisService.chat` / `requestApproval` | `lib/jarvis-agent.js` | Jarvis turn loop, tool calls and approval events; each request carries `expiresAt` from `approvalTimeoutMs`; at `maxTurns`, `_forceFinal`'s wrap-up answer is pushed to `session.messages` as an assistant reply; a request with no `sessionId`, or a `sessionId` that is not in the live map or is marked `deleted`, is refused at once as `cancelled`; the generated card `id` and `sessionId` override anything in the tool's `info` |
| `JarvisService.decideApproval` | `lib/jarvis-agent.js` | decides one waiting card; refuses a missing or mismatched `sessionId` without touching the pending approval; honours `always`/`alwaysTool` except for deletes |
| `JarvisService.validateChat` | `lib/jarvis-agent.js` | preflight check of text, attachments, `MAX_MESSAGE_CHARS` and `session.running`; called by `chat` and by `streamChat` before SSE so errors are JSON `400`/`409` |
| `REPLAY_TTL_MS` / `replayTtlMs` | `lib/jarvis-agent.js` | replay buffer lifetime (60 s); each turn's expiry timer clears only its own buffer |
| `JarvisService.detach` / `attach` / `_armDetach` / `isCurrentTurn` | `lib/jarvis-agent.js` | arm, renew or clear the grace timer that stops an unwatched turn; `detach` accepts a `turnToken` and ignores a mismatch; `isCurrentTurn` checks the running turn's owner; `attach` re-arms instead of cancelling so each `GET /jarvis/events` read is a lease |
| `JarvisService.deleteSession` | `lib/jarvis-agent.js` | stops a running turn and cancels waiting approvals before removing the conversation; the live object is marked deleted so `saveSession` cannot recreate it, and later approval requests are refused at once |
| `JarvisService.renameSession` | `lib/jarvis-agent.js` | patches the live cached session in place and saves, so a running turn keeps Stop control and the new title; trims and caps the title itself and returns `null` for a blank or non-string title, and the HTTP route refuses it with `400` |
| `JarvisService.workspaceGate` / `_auditWorkspace` | `lib/jarvis-agent.js` | allow the default workspace and subfolders; require `allowWidening` outside it; audit a confirmed change |
| `JarvisService.profile` / `saveProfile` | `lib/jarvis-agent.js`, `lib/jarvis-store.js` | read/set the preferred name in `~/.danavam/jarvis/profile.json`; `cleanPreferredName` caps it at 1-40 name characters; `askedAt` marks the first-start question as answered |
| `JarvisService.tools` / `toolsWithCapabilities` | `lib/jarvis-agent.js` | category, risk and availability; prefers the executor's browser-only scan, falls back to the full one, and lists everything when detection throws |
| `transcriptInputJson` | `lib/jarvis-agent.js` | bounded redacted tool arguments saved on a `tool` transcript entry for reloaded cards |
| `createJarvisServer` / `streamChat` | `lib/jarvis-studio-server.js` | loopback HTTP/SSE API and static UI; `securityHeaders` sends a `script-src 'self'` CSP so inline scripts and inline event handlers are refused and allows `data:` media for the silent unlock WAV; malformed loopback `Host`/port answers `400` JSON at URL parsing instead of crashing the async handler; widening check and `validateChat` before SSE (JSON `400`/`409`); PATCH trims the title and refuses a blank one; each SSE stream carries a `turnToken` and a stale close cannot detach or stop a newer turn; `streamChat` sends exactly one `done` event (the agent's, or a fallback only if `chat` threw before emitting it); `server.buildInfo()` / `sourceRoot` expose build freshness |
| `retainBuildRoot` / `pruneLoadedModules` / `rememberClosedFixtureMtimes` / `restoreClosedFixtureMtimes` / `recordLoadedModule` / `adoptLoadedModules` / `studioModuleFiles` / `studioUiFiles` / `captureBuild` / `buildInfo` / `formatBuildLabel` | `lib/jarvis-studio-server.js` | loaded Studio build snapshot at module load; `requiredStudioModules` re-walks the server's loaded require graph on every check for shared `lib/`/`proxy/` source modules; a narrow `Module._load` hook calls `recordLoadedModule` to store each open build root's resolved filename and mtime just before Node loads a module in `LOADED_MODULE_MTIMES`, only on a cache miss so a cached require cannot absorb a disk edit; `retainBuildRoot` registers/unregisters fixture roots (`FIXTURE_BUILD_ROOTS`) and when the last server for one closes, `pruneLoadedModules` removes its `LOADED_MODULE_MTIMES` entries while keeping the project root and still-open roots (including nested ones); pruned entries go into the bounded 16-root `CLOSED_FIXTURE_MTIMES` cache (`rememberClosedFixtureMtimes`) and `retainBuildRoot` restores them on the first reopen (`restoreClosedFixtureMtimes`) without overwriting newer live records; `adoptLoadedModules` adds a module first loaded after startup to the snapshot at that root's load-time mtime so first use is clean and later edits are flagged, and updates an adopted entry when a cache-cleared reload records a new mtime; `buildInfo` reports restart-required edit detection (`changed`) and newest page-asset mtime (`ui`); `formatBuildLabel` makes the `Build:` banner label; `LOADED_BUILD` is the production snapshot; `_internal.loadedModuleMtimes()` / `fixtureBuildRoots()` return snapshots for tests |
| `jarvisStore.saveSession` / `readMemory` / `addFact` / `importFacts` / `editFact` / `audit` | `lib/jarvis-store.js` | sessions, personal memory and approval audit; `addFact` cleans text and rejects a blank fact with `status: 400`; `readMemory` repairs missing/duplicate fact ids once and writes the list back; `importFacts` validates and deduplicates the whole batch then writes once; `editFact` validates first and replaces text in one atomic write keeping id/date/source (or merges a duplicate) |
| `jarvisStore.readAudit` | `lib/jarvis-store.js` | whole-log `total`, filtered `matched` before the limit, newest page with `offset`; `countOnly` returns the total and no rows from the size/mtime cache; `outcome=denied` leaves timeout/cancelled/cleared/changed out, `outcome=approved` leaves settings changes out, and `outcome=settings` selects cleared + changed; the legacy `approved=true|false` also leaves changed/cleared rows out |
| `jarvisStore.listSessions` / `sessionIndexFile` | `lib/jarvis-store.js` | index-backed session summaries; rebuilds when a stamp or id does not match |
| `SmartExecutor.execute` | `proxy/smart-executor.js` | dispatch one tool call |
| `detectCapabilities` / `detectBrowserCapabilities` / `_detectCapabilities` | `proxy/smart-executor.js` | full scan cached as `capabilities`; `detectBrowserCapabilities` passes `{ browserOnly: true }`, skips the Claude Code probe and caches separately in `_browserCapabilities`, so the full scan still decides routing |
| `refreshCapabilities` | `proxy/smart-executor.js` | rescan when the cached answer says a tool cannot run: drops Playwright's `require.cache` entries, clears every capability cache, throttled to `CAPABILITY_REFRESH_MS` (30 s). Called by `execute` before refusing a browser tool and by `JarvisService.liveCapabilities` |
| `capabilityReport` / `_browserGapReason` | `proxy/smart-executor.js` | one true line per tool family (browser, desktop, shell, files) with the fix when it is missing; used by the Jarvis system prompt and the studio startup banner |
| `_claudeRefusal` | `proxy/smart-executor.js` | `claude -p` exits 0 even when it refuses. For a browser/composite tool, a result with none of `url`/`status`/`text`/`success`/`data`/… is prose, so the call fails instead of storing a refusal as a successful tool result |
| `_guardCandidates` | `proxy/smart-executor.js` | normalise a command before classification |
| `_info` / `_warn` / `_error` / `logEvents` | `proxy/smart-executor.js` | structured tool events. `logEvents: false` turns them off for a caller that triggers blocks on purpose (`lib/selftest.js`). A `securityBlock` is logged once as a warning and never as an error |
| `_requireApproval` | `proxy/smart-executor.js` | call the approval handler |
| `loadDesktopAdapter` / `DESKTOP_ADAPTER` | `proxy/smart-executor.js` | optional require hook for `freefall/danavam-adapter.js`; null when absent, disabled or not ready |
| `_executeDesktop` | `proxy/smart-executor.js` | route `desktop.*` to the Freefall adapter, save observer paths only inside the working folder, preserve `securityBlock` / `denied` |
| `stopSessionCommands` / `closeAllSessions` | `proxy/smart-executor.js` | stop a session's background commands and desktop tasks on stop/close/delete |
| `probe` / `execute` / `status` / `running` / `latestFrame` / `latestFrameFrom` / `providerInfo` | `lib/desktop/index.js` | synchronous executable lookup (no spawn), `desktop.*` operations, task registry and process-tree stop; `status()` calls the bridge `info` op with a 5 s display budget and on failure/timeout falls back to `providerInfo()` for the pair and returns `displaysError` instead of losing the answer; `running()` is the task-registry list (`stop --list`); `latestFrame(sessionId)` returns the newest frame from a running v1 session for that caller id (`latestFrameFrom` in `_internal` is the pure lookup); `providerInfo()` reads Freefall's configured provider/decider through the bridge's light `config` op (only `load_config`, no capture import or display enumeration) and caches it per `providerInfoKey` (config-file hashes, `FREEFALL_PROVIDER`/`FREEFALL_DECIDER`, cwd, install), sharing one in-flight read and retrying failures (`providerInfoKey`/`clearProviderInfoCache` in `_internal` are for tests) |
| `DesktopSession.latestFrame` / `_sendFrame` | `lib/desktop/session.js` | one long-lived bridge per session captures frames; `_sendFrame` keeps the newest JPEG (`at`, `buffer`, `mime`, `width`, `height`, `seq`) for the Desktop panel and `latestFrame()` returns it (null once stopped), so the panel does not spawn a capture process per poll |
| `DesktopSession._onConfirm` / `_withTimeout` | `lib/desktop/session.js` | asks through the approval handler within the brain's countdown and answers `confirm.reply` (default deny); the recorded `approval` event carries `approved`, `reason` and `timedOut`, true only when `_withTimeout`'s `APPROVAL_TIMEOUT` error fires; handler errors are refused with `approval handler failed (...)` and `timedOut: false` |
| `childEnv` | `freefall/danavam-adapter.js` | child env for Freefall: fills provider key env vars from Danavam's saved keys when unset (no secret on disk) |
| `mcpToolNames` / `mcpPrompt` / `approveMcpApproval` | `freefall/danavam-adapter.js` | Full-access-only MCP desktop tool list and prompt; desktop-control approval gating with `decidedBy: "auto-approve"` log |
| `op_observe` / `op_act` / `op_config` | `freefall/danavam_bridge.py` | one-shot JPEG capture / live Freefall command lines with deny-on-confirm SafetyGate / configured provider+decider only via `load_config()` (used by `providerInfo()`) |
| `persistDesktopHistory` / `loadDesktopHistory` / `cleanHistoryRow` / `cleanHistoryEvent` | `lib/command-center.js` | finished Command Center Desktop sessions saved atomically to `~/.danavam/desktop-sessions.json` (last 20, last 100 events each) on finish or prune and reloaded when `createCenterApp` starts; each save (normal or `{ replace: true }` for `POST /api/desktop/history/clear`) holds `desktop-sessions.json.lock` via `store.withLockSync` with a 1 s timeout (stale dead-process locks taken over; skipped on timeout) around the read-merge-write, re-reading and merging disk rows with local rows (local wins the same id); running sessions are never saved; loaded and merged rows accept only `dc_...` ids and terminal statuses and re-clean/redact text and provider/decider fields |
| `desktopSessionDecisionBy` | `lib/command-center.js` | `decidedBy` label for a decision the desktop session reports itself: `handler` when approved; otherwise `timeout` when the event's boolean `timedOut` is true, or for older events without it when the reason says it timed out (`no answer in time`, `timed out`, `timeout`); `session` otherwise; used for matched pending approvals and unmatched session events |
| `stripImageData` / `withoutImageData` | `proxy/server.js`, `lib/jarvis-agent.js` | replace image data URIs with a short text summary for non-vision proxy requests and text-only Jarvis turns |
| `desktop-control` | `lib/approvals.js` | high-risk approval category for `desktop.act` and `desktop.task` |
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
| `runClaudeTurn` | `lib/claude-chat.js` | spawn the CLI, parse one turn, kill the process tree; with `onPermissionRequest` opens the stream-json control protocol and answers `can_use_tool` (allow/deny, never implicit allow) |
| `ChatService.writeBrowserMcpConfig` | `lib/chat-service.js` | per-chat `browser-mcp.json` (no secrets) and `--mcp-config` |
| `buildLauncherBlock` / `stripManagedProfileBlocks` | `lib/claude-launcher.js` | managed `claude danavam` wrapper (PowerShell): `--mcp-config`, browser prompt, permission env, normal-claude guard |
| `buildPosixLauncherBlock` / `posixProfileCandidates` / `insertManagedBlock` | `lib/claude-launcher.js` | the same wrapper as a zsh/bash function, which start-up files it goes in, and the one writer both platforms use. `exec` runs the program after `unset -f claude`, never the `command` builtin, and `command -v claude` is tested in a subshell because it would otherwise find the function |
| `claudeCodeInstalled` / `claudeCodeInstallHint` / `claudeLauncherState` | `bin/cli.js` | is Claude Code on PATH, how to install it on this OS, and whether `claude danavam` is really there (status, doctor, `danavam claude install`) |
| `danavamOwnedEnv` / `stripDanavamEnv` | `lib/claude-env.js` | classify and remove only Danavam-owned `ANTHROPIC_*` vars before a normal Claude child runs |
| `readPersistentDanavamEnv` / `clearPersistentDanavamEnv` | `lib/claude-env.js` | find and clear Windows User-scope redirects; report Machine scope |
| `ensureDanavamBrowserMcpConfig` | `bin/cli.js` | write `~/.danavam/browser-mcp.json` for terminal Claude |
| `parseArgs` | `lib/browser-mcp.js` | flags plus `DANAVAM_BROWSER_PERMISSION_MODE` / `DANAVAM_BROWSER_WORKING_DIR` fallbacks |
| `createMcpServer` / `createExecutor` | `lib/browser-mcp.js` | stdio JSON-RPC: initialize, tools/list, tools/call; passes permission mode to the desktop approval handler |
| `allowedToolNames` / `mcpAllowedTools` | `lib/browser-tools.js` | which browser (and Full-access desktop) tools Safe, Full and Plan may call |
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

1. Brain and tool loop: `lib/jarvis-agent.js` (`chat`, `validateChat`, `_forceFinal`, `executor` getter,
   `_requestDeleteApproval`, `requestApproval`, `decideApproval`, `getSession`,
   `auditLog`, `_customTool`, `systemPrompt`, `renameSession`, `usage`,
   `bumpUsage`, `usageDayKey`, `workspaceGate`, `_auditWorkspace`,
   `MAX_MESSAGE_CHARS`, `MAX_ATTACHMENT_CHARS`, `REPLAY_TTL_MS`). The lazy `executor` getter
   creates the real `SmartExecutor` and wires normal and delete approvals when
   none was supplied. `validateChat` rejects an empty, bad or oversized
   message and a running conversation without touching state, and `chat` uses
   its parsed pieces; `streamChat` calls the same check before opening the SSE
   stream so refusals are JSON. `chat` emits 'delta' events
   for streaming final answers (no tool calls). `status()` returns the limits
   the UI uses. The `_customTool` method handles `jarvis.memory` actions:
   `add`, `list`, `forget`, `edit`, `search`, `export`, `import`, `forgetAll`;
   `edit` goes through `editFact`, which validates `newText` before writing and
   replaces the fact in one atomic write, so a blank replacement cannot lose
   the memory and the id, date and source stay the same. The `jarvis.code` custom tool
   runs Claude Code through `_runClaudeCode`; `CLAUDE_CODE_MODES` maps mode
   `ask` to Claude's `default` and `codePermissionApproval` turns each bridged
   `can_use_tool` request into a `jarvis.code.<safeTool>` approval card.
2. HTTP/SSE routes and static files: `lib/jarvis-studio-server.js`
   (`createJarvisServer`, `streamChat`, `buildInfo`, `formatBuildLabel`,
   `requiredStudioModules`, `retainBuildRoot`, `pruneLoadedModules`, `rememberClosedFixtureMtimes`, `restoreClosedFixtureMtimes`, `recordLoadedModule`, `adoptLoadedModules`, `studioModuleFiles`, `studioUiFiles`, `/jarvis/audit`, `/jarvis/memory`,
   `/jarvis/profile`, `/jarvis/voices`, `/jarvis/tts`, `/jarvis/session` PATCH,
   host check; a malformed loopback `Host`/port is caught around `new URL` and
   answered `400` JSON; the CSP allows `data:` media for the silent unlock WAV;
   `streamChat` ends a live stream with one `done` event; `/health` and
   `/jarvis/status` return `build` and both startup banners print `Build:`).
3. UI and voice: `lib/center-ui/jarvis-studio.html`, `.css`, `.js`
   (`sendMessage`, `handleEvent`, `addApprovalCard`, `setupRecognition`,
   `speak`, `loadAudit`, `renderAudit`, `updateAuditCounts`, `loadMemory`, `renderMemory`,
   `renderSessions`, `renameSession`, `cancelSpeech`, `startListening`,
   `showMicBlockedHint`, `applyLimits`, `attachmentName`, `toggleSidebar`,
   `announceToScreenReader`, `trapFocus`, `renderAttachChips`,
   `attachmentChars`, `setApprovalBadge`, `updateWideChip`,
   `updateContextMeter`, `compactContext`, `renderAllowedTools`,
   `resumeTurn`, `drainReplay`, `pollReplay`, `stopReplay`,
   `renderUsageTrend`, `shortDateLabel`, `updateApprovalCountdowns`,
   `applyBuildInfo`, `refreshBuildInfo`).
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
   unless a file stamp or id no longer matches), `readMemory` (repairs missing
   or duplicate fact ids once and writes the list back), `addFact` (blank text
   throws `status: 400`), `importFacts` (validates and deduplicates the whole
   batch before one write), `editFact` (one atomic replace, keeps id/date/source,
   merges a duplicate), `audit`, `readAudit`, `rotateAudit`, `forgetFact`,
   `writeMemory`, `updateSession`). Keep runtime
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

### Change desktop automation (Freefall)

1. Keep Freefall-only code inside `freefall/`: `danavam-adapter.js` (tool
   definitions, probe, task spawn, stop registry) and `danavam_bridge.py`
   (observe/act). Danavam core has one optional require hook in
   `proxy/smart-executor.js` (`loadDesktopAdapter`) plus `_executeDesktop`;
   deleting `freefall/` must leave the 26 base tools unchanged.
2. Tool metadata lives in `lib/tool-registry.js` (`desktop` category and
   `desktop` permission, granted to no role) and `lib/approvals.js`
   (`desktop-control` for `desktop.act` / `desktop.task`; keep `desktop.observe`,
   `desktop.status` and `desktop.stop` approval-free).
3. Keep the Claude Code MCP bridge in step: `lib/browser-tools.js`
   (`DESKTOP_TOOL_NAMES`, `allowedToolNames`) and the adapter's
   `mcpToolNames` / `approveMcpApproval` expose desktop tools only in Full
   access; Safe and Plan never list them and desktop auto-approvals log
   `decidedBy: "auto-approve"`. Keep provider/key wiring in `childEnv()`.
4. Never let a `desktop.observe` `path` leave the working folder
   (`resolveSafeSavePath`), and strip images for non-vision models
   (`stripImageData` in `proxy/server.js`, `withoutImageData` in
   `lib/jarvis-agent.js`).
5. Run `node --test test/freefall.test.js test/executor.test.js
   test/jarvis.test.js`; live checks skip when Freefall is absent or disabled.
   `DANAVAM_FREEFALL_DISABLED=1` must still give exactly 26 tools.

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
| A provider that accepts a request and never answers (first-byte deadline) | `test/upstream-timeout.test.js` |
| `danavam models --check`, and what the proxy says about a 404 the account caused | `test/model-check.test.js` |
| Tool execution / guards | `test/executor.test.js`, `test/security.test.js` |
| Desktop automation (Freefall adapter, desktop tools, approvals, live capture/act, task dry-run, CLI) | `test/freefall.test.js` |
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
