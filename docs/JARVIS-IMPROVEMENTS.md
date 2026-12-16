# Jarvis Studio improvement backlog

This file drives the autonomous improvement loop for Jarvis Studio. One run
does **one** complete improvement, then stops. The order is a guide: a real
bug or a clearly better idea wins over the next unchecked item.

## Rules for every run

- Read `AGENTS.md`, `MEMORY.md`, `docs/AI-READING-MAP.md` and this file first.
  Run `git status --short` and never revert or overwrite unrelated user work.
- If `node --test test/jarvis.test.js` fails at the start, fix that first.
- Keep the safety invariants: loopback-only server, loopback `Host` check,
  JSON-only state-changing requests, approvals, two-step deletes, and
  auto-approve audited with `decidedBy: "auto-approve"`. Never weaken the
  default deny/queue behaviour and never log secrets.
- CommonJS, Node 22, no new dependency without a strong reason.
- Add or update tests. Run `node --test test/jarvis.test.js` plus every suite
  for the code you touched. Run `npm test` when practical; otherwise say what
  was not run.
- Update `README.md`, `CHANGELOG.md`, `MEMORY.md` and
  `docs/AI-READING-MAP.md` whenever behaviour, files or commands change, and
  tick the item here. This is enforced: **`npm run check:docs` must pass**
  (it is the first step of `npm test`). A new route or file that is not
  documented fails the build. Fix the documentation, never the check.
  See AGENTS.md, "Definition of done".
- Do not commit. Do not delete unrelated files. If a change cannot pass tests
  quickly, revert only your own edits for that run and record why.
- Finish with a short report and the next 2-3 backlog items. No questions;
  make a reasonable decision.

## Backlog

- [x] **Approval audit viewer.** Add `GET /jarvis/audit` (last N decisions,
  redacted) and a panel that shows time, tool, summary, approved/denied and
  `decidedBy`. Auto-approve is only trustworthy when the user can see it.
  Done 2026-12-09: newest first, limit 1–500, sidebar panel, auto-approved
  rows marked, refreshes after approval events. Tests cover order, redaction
  and the limit.
- [x] **Approval log filters and export.** Filter by approved/denied and
  auto-approved, show the total number of decisions (not just the loaded
  page), and export the visible rows as JSON or CSV.
  Done 2026-12-09: filter by approved/denied and auto-approved/manual, total
  count displayed, export buttons for JSON and CSV. Tests cover all filter
  combinations and total field.
- [x] **Approval UX.** Approve once / always allow this tool for this session
  / deny; focus the newest card; Enter approves, Esc denies; show a pending
  badge. Keep the plain default (ask every time) unless "always" is chosen.
  Done 2026-12-09: Allow once / Always allow / Deny, first button focused,
  Esc denies (Enter follows the focused button). "Always allow" turns on the
  existing session auto-approve flag and shows a warning note. Still open:
  per-tool approval memory (below).
- [x] **Pending approval badge.** Show the number of waiting approvals in the
  status pill and the tab title, and clear it when the last one is decided.
  Done 2026-12-09: badge on status pill with pop-in animation, tab title shows
  count in parentheses, clears on approval decision or session change. Tests:
  24/24 Jarvis tests pass.
- [x] **Stream the final answer.** Investigate `ModelRouter` streaming. Stream
  tokens into the bubble and speak sentence by sentence. If this is too large,
  split it into small steps in this file.
  Done 2026-12-09: implemented simulated streaming for final answers (no tool calls).
  The agent emits 'delta' events for each token/word, which the UI appends to the
  last assistant message. Tool calls still use non-streaming mode for reliability.
  All 24 Jarvis tests pass.
- [x] **Memory tools.** Edit a fact, search facts, export/import, and a
  confirmed "forget all". Keep the existing 300-fact cap.
  Done 2026-12-09: added edit, search, export, import, and forgetAll actions to the jarvis.memory tool. UI now has search filter, sort dropdown, export/import buttons, and a "Forget all" button with triple confirmation. The 300-fact cap remains enforced. All 24 Jarvis tests pass.
- [x] **Session search and rename.** Search titles and transcripts, rename a
  conversation, and keep the newest-first list.
  Done 2026-12-09: added search input in sidebar to filter conversations by title in real-time. Double-click a session to rename it. PATCH /jarvis/session endpoint with title validation (max 200 chars). The list remains sorted newest-first by updatedAt. All 24 Jarvis tests pass.
- [x] **Voice resilience and controls.** Add a stop-speaking button, a
  push-to-talk shortcut, capped backoff for `network` and `audio-capture`
  errors, and a clear "microphone blocked" hint.
  Done 2026-12-09: added stop-speaking button next to mic button (appears when Jarvis speaks), push-to-talk visual indicator (Ctrl+Space shows cyan glow on mic), capped exponential backoff for network/audio-capture errors (max 30s), and clear "microphone blocked" hint with instructions. All 24 Jarvis tests pass.
- [x] **Mobile layout.** Turn the sidebar into a drawer, keep the composer
  usable at 390x844, and check touch target sizes.
  Done 2026-12-09: added sidebar backdrop overlay, touch-friendly targets (44x44px min), responsive breakpoints at 920px/560px/390px, sidebar closes on mobile after selecting session/quick command/suggestion/modal, composer and chat fully usable at 390x844. All 24 Jarvis tests pass.
- [x] **Accessibility pass.** Focus management for modals and approval cards,
  labels for every control, `aria-live` for tool/approval events, and reduced
  motion support.
  Done 2026-12-09: added focus trapping in modals with restoration on close, `role="alert"` and `aria-live="assertive"` on approval cards, `aria-live="assertive"` status announcer for tool/approval/status events, `prefers-reduced-motion` media query disabling all animations/transitions, `sr-only` status announcer, proper labels on all controls. All 24 Jarvis tests pass.
- [x] **CLI and env options.** Add `--workdir`, `--turns` and
  `--approval-timeout`; reject an invalid `--port` instead of silently using
  8084; document and test them.
  Done 2026-12-09: added `--workdir`, `--turns`, `--approval-timeout` to `danavam jarvis studio`; port validation rejects invalid ports; all options passed to JarvisService. All 24 Jarvis tests pass.
- [x] **Usage panel.** Show session tokens, tool calls and turns, plus today's
  totals, using the usage already stored in each session.
  Done 2026-12-09: added Usage panel in sidebar showing today's tokens/turns/tool calls, all-time totals, and session count. Added GET /jarvis/usage endpoint, usage method in JarvisService, and loadUsage in UI. All 24 Jarvis tests pass.
- [x] **Structured logs.** Use `lib/logger.js` with redaction for server start
  and stop, chat start and end, tool failures and approval decisions. Never
  write keys or tokens.
  Done 2026-12-09: integrated `lib/logger.js` into `lib/jarvis-studio-server.js` and `lib/jarvis-agent.js` for server start/stop, chat start/end, tool calls, approval requests/decisions, and model responses. All logging uses `lib/redact.js` for automatic secret redaction. All 24 Jarvis tests pass.
- [x] **Real-browser UI test.** A Playwright test that starts a scripted
  service, loads the page, sends a turn, approves a tool and checks the cards
  with no console errors. Skip cleanly when Playwright is unavailable.
  Done 2026-12-09: `test/jarvis-browser.test.js` starts the real server, drives
  Chromium through a tool call and approval, checks the tool card and final
  answer, and fails on console errors. It found three real bugs, all fixed:
  the default service had no executor, saved sessions 404'd after a restart,
  and the final answer appeared twice. 2/2 browser tests and 26/26 Jarvis tests
  pass.
- [x] **Auto-approve safety for deletes.** Decided 2026-12-09: the second
  delete confirmation always stays human. Auto-approve never covers
  `kind: "delete"`; both confirmations still appear. The destructive-command
  guard and workspace sandbox are unchanged. Docs, warning text and tests
  updated.
- [x] **File attachments through the server.** Safely support larger text
  attachments (type and size checks, no writes outside the workspace), or keep
  the client-side limit and explain it in the UI.
  Done 2026-12-09: kept attachments client-side (nothing is written to disk)
  and fixed the real mismatch — the UI accepted 200 KB while the service
  rejects messages over 32,000 characters, so most attachments failed after
  the composer was cleared. Limits now come from `GET /jarvis/status`
  (24,000 characters per file, 32,000 per message), are enforced again in
  `JarvisService.chat`, and oversized input is refused with a toast that
  suggests asking Jarvis to read the file from disk. A rejected send restores
  the draft. Tests: service limit, status limits, real-browser
  attach/limit/draft; 27/27 Jarvis and 3/3 browser tests pass.
- [x] **Usage trend.** The per-day ledger now holds up to 60 days per session;
  show a small 7-day bar chart or list in the Usage panel (no new endpoint, use
  the day maps already returned by `GET /jarvis/sessions`).
  Done 2026-12-09: `JarvisService.usage()` now sums the day maps into a
  `days` array (oldest first, exactly 7 entries, always ending today), and the
  Usage panel draws a **Last 7 days** bar list with weekday labels and K/M
  values. Legacy sessions without a day map still count under the old
  "updated today" rule. No new endpoint or dependency. Tests: 7-entry array and
  values, real-browser 7 rows with the last labelled `Today`.
- [x] **Longer usage range.** The server already computes 7 days from the
  60-day ledger; add a 7/30-day toggle (or a `/jarvis/usage?days=30` query)
  so a month of work can be reviewed without a new storage format.
  Done 2026-12-10: `usage({ days })` clamps to 1–60 and returns `range` /
  `maxRange`; `GET /jarvis/usage?days=N` serves it; the panel has **7d / 30d**
  buttons and a tighter `dense` layout with date labels past 14 days. No new
  storage. Tests: default 7, 30 entries ending today, clamping, browser toggle.
- [x] **Attachment chips and transcript summary.** Keep attachments separate
  from the typed text as removable chips, and store a short name + size note
  in the transcript instead of showing the whole file in the user bubble. Needs
  a structured `attachments` field on `POST /jarvis/chat`.
  Done 2026-12-10: `POST /jarvis/chat` takes `attachments: [{ name, text }]`,
  checked by `normalizeAttachments` (clean name, non-empty text, 6 files,
  24,000 chars each, 32,000 joined). The composer shows removable chips, the
  model still gets a delimited block per file, and the transcript keeps only
  `{ name, chars }`, rendered as pills. A refused send restores the draft and
  the chips. `GET /jarvis/status` reports `limits.attachments`.
- [~] **Large-file read pipeline.** For a file over 24,000 characters, offer a
  server-side workspace read (same sandbox as the file tools) that returns the
  first chunk and a continuation handle, so a big log can be paged instead of
  refused. Keep the default client-side limit when the path is unavailable.
  Partly done 2026-12-10: an oversized file is no longer refused outright — the
  UI offers to attach its first part, labelled `(first part)` and ending in a
  marker that tells Jarvis to read the rest with `system.read`. The real paging
  pipeline is still open and **blocked by the browser**: a `<input type=file>`
  gives no usable path, so the server cannot open the same file. It needs
  either a path field ("read this file from the workspace") or the File System
  Access API. Left unticked for that reason.
- [x] **Per-day usage ledger.** Today's totals count the whole usage of every
  session updated today, so a long conversation started yesterday can overstate
  today's numbers. Record a small per-turn/day delta (or a bounded
  `usage.jsonl`) and sum today's entries so the Usage panel is exact.
  Done 2026-12-09: each session stores `usage.days[YYYY-MM-DD]` (capped at 60
  days); every model call, tool call and turn adds its delta there and
  `usage()` sums only today's entry. Legacy sessions without a map keep the old
  "updated today" rule. Tests: per-turn delta, older-conversation today/total,
  legacy fallback. 29/29 Jarvis tests pass.
- [x] **Tool card polish.** Copy command/output, collapse long output by
  default, show duration, and keep the existing escaping.
  Done 2026-12-09: finished cards show `done · 240 ms` / `failed · …`; the
  Arguments and Result panes have Copy buttons with a toast; reloaded
  transcript cards show the stored duration too. Output stays escaped,
  collapsed and capped. Tests: real-browser card duration, both copy buttons,
  clipboard text and toast.
- [x] **Tool input in transcripts.** A reloaded tool card cannot show or copy
  the arguments because transcript entries store only the result summary.
  Store a bounded (for example 2,000-character) copy of the redacted input on
  the `tool` transcript entry and pass it to `addToolCard`.
  Done 2026-12-10: `chat` saves `inputJson` (pretty-printed after
  `redactValue`, capped at 2,000 characters with a `… [truncated]` marker) and
  skips empty arguments. `renderTranscript` passes it to `addToolCard`, so a
  reopened conversation shows the Arguments pane and its **Copy arguments**
  button again. Old sessions without the field still render. Secrets are
  masked before the copy is written to disk. Tests: bounded/redacted unit,
  restart read, real-browser reload with `echo hello` and the copy button.
- [x] **Approval decision in the saved transcript.** A reloaded tool card shows
  what ran, but not whether it ran automatically, after one approval, or after
  **Always allow**. Store a small approval note on the tool entry (or link the
  matching audit line) so a reopened conversation explains why the call was
  allowed.
  Done 2026-12-10: `_traceApproval` collects the decisions each tool call
  triggers and `approvalNote` reduces them to one word (`allowed`, `tool`,
  `always`, `auto`, `denied`, `timeout`, `cancelled`), saved as `approval` on
  the `tool` entry and emitted on `tool_end`. `setApprovalBadge` shows it on
  the live and the reloaded card; a call that needed no approval shows nothing.
- [x] **Context controls.** Show a small context meter and a manual compact
  action using the existing compaction event and `fitContext`.
  Done 2026-12-10: each turn emits a `context` event (used, budget, window,
  percent) and the composer meter warns at 70% and 90%. Clicking it calls
  `POST /jarvis/compact` → `JarvisService.compact`, which runs the same
  `fitContext` at half the current size, repairs dangling tool calls and
  reports before/after. The visible chat is untouched; `409` while running.
- [x] **Per-tool approval memory.** "Always allow this tool" for one session
  (for example `browser.*` reads) instead of only the whole-session auto-approve
  switch. Keep deletes and destructive commands excluded and audit each automatic
  decision with `decidedBy: "auto-approve"`.
  Done 2026-12-10: the card offers **Always allow `<tool>`** beside **Allow
  once**, **Allow everything** and **Deny**. The choice lives in
  `session.autoApproveTools`, survives a restart, is listed in Settings and is
  cleared by `POST /jarvis/approvals/clear` (audited). `requestApproval`
  honours it only for `kind !== "delete"`, each automatic yes is audited with
  `decidedBy: "auto-approve"` and a note naming the tool, and the per-tool
  button is not even drawn on a delete card. The destructive-command guard and
  workspace sandbox are unchanged.
- [x] **Reconnect a running turn.** After a page reload or a dropped stream, the
  UI cannot rejoin a turn that is still running in the service. Add a small
  `GET /jarvis/events` replay buffer (bounded, last N events) so the answer and
  approval cards are not lost.
  Done 2026-12-10: `chat` mirrors every event into a per-session ring buffer
  (400 events, sequence-numbered). A closed stream now calls
  `JarvisService.detach` instead of `stop`, holding the turn for 120 s;
  `GET /jarvis/events?id=&since=` replays what the page missed and re-attaches,
  cancelling the pending stop. `resumeTurn` runs after `openSession` and
  `pollReplay` polls until the turn ends. Nobody rejoining still stops the
  turn, and **Stop** stops it at once.
- [x] **Approval gate for widening the workspace.** Changing the session
  workspace to a folder outside the Studio's default should ask once and write
  an audit line. The UI setting is explicit today, but the session API accepts
  any folder from a same-origin request. Keep the default workspace behaviour.
  Done 2026-12-09: `JarvisService.workspaceGate` allows the default folder and
  subfolders; an outside folder returns `428 workspace_widening` with the
  resolved path unless the request sends `allowWidening: true`, which writes a
  `tool: "workspace"` audit line with `decidedBy: "ui"`. The chat endpoint
  checks before SSE starts. The UI asks once per page load (workspace field,
  send, or new conversation), reverts on decline, and marks the exact folder it
  confirmed; an already-wider saved conversation reopens without asking. Tests:
  service refusal/allow/audit, unconfirmed chat not starting, HTTP 428 + SSE,
  real-browser confirm + audit.
- [x] **Wide-workspace warning chip.** When a conversation runs outside the
  Studio's default folder, show a small persistent chip in the header (with
  the folder on hover) so the wider reach is visible between confirmations,
  not only in the Approval log.
  Done 2026-12-10: `updateWideChip` shows **Wide: `<folder>`** whenever the
  conversation's folder is outside the default, with the full path in the
  tooltip; clicking it opens the Workspace setting. It survives a reload and
  stays visible on a phone (the label collapses, the warning does not).

## New (found during the 2026-12-10 production pass)

- [x] **Security + vulnerability pass before the 1.2.0 release.** Four real
  findings, each reproduced on this machine before it was fixed, each pinned by
  a test. Done 2026-12-10:
  1. This machine's `~/.danavam/proxy-token` was hardcoded in
     `lib/openjarvis_patch.py`, which `npm pack` includes. It now reads the
     token at run time (`_danavam_proxy_token`), and a test walks every file
     the `files` whitelist would publish and fails on any credential - or on
     this machine's own token.
  2. The SSRF guard never resolved a hostname, so `http://localtest.me` and
     `http://169.254.169.254.nip.io` were allowed (proved: `browser.navigate`
     reached the local proxy). `SmartExecutor._checkUrlResolved` resolves the
     name and every `page.goto` uses it.
  3. `DANAVAM_BIND_HOST` accepted a public interface while
     `DANAVAM_PROXY_TOKEN` stayed optional. `startServer` now refuses to open
     the socket.
  4. A CR/LF in the request's model name turned a valid request into a `502`.
     Every dynamic `x-danavam-*` header goes through `headerValue()`.
  Suites: `npm test` 620/620, `npm run test:slow` 27/27, `npm audit` clean.

### Noticed, not fixed

- **`system.exec` is not a jail, and the docs imply it is.** The command runs
  with its cwd inside the working folder, but `cd / && dir` lists the drive
  root and `curl http://169.254.169.254/...` is not SSRF-guarded at all - only
  the browser tools are. That is inherent to giving an agent a shell, and the
  real controls are the destructive-command guard, the blocked-command list and
  the two-step deletes. Either narrow the wording in `AGENTS.md` ("`system.exec`
  is confined to the working directory") and `README.md`, or add an opt-in
  stricter mode. Decide before anyone relies on the stronger reading.
- **The proxy token is still optional on loopback.** `AGENTS.md` states "The
  proxy binds to localhost and requires its token", but `DANAVAM_PROXY_TOKEN`
  is off by default so old installs keep working. Any local process can call
  the proxy and use the tools. Worth making the generated token the default and
  keeping an explicit escape hatch.
- **The Jarvis Studio CSP keeps `script-src 'unsafe-inline'`.** Every
  `innerHTML` interpolation is escaped today (checked), so there is no live XSS,
  but moving the inline handlers out would turn the CSP into a real second line
  of defence.

- [x] **Session index for the list and usage panels.** `jarvisStore.listSessions`
  reads and `JSON.parse`s *every* session file, and `JarvisService.usage()`
  calls it on each request — so `GET /jarvis/sessions` and `GET /jarvis/usage`
  get linearly slower with every conversation, and each file is read whole just
  for its title and usage. Keep a small `sessions/index.json` (id, title,
  updatedAt, usage, per-day map) written next to each `saveSession`, and rebuild
  it from the folder when it is missing or stale.
  Done 2026-12-10: `lib/jarvis-store.js` keeps `sessions/index.json` (version 1:
  a size/mtime stamp per file plus a summary per conversation with title,
  dates, working folder, usage and the per-day map). `saveSession` calls
  `updateSessionIndex`; `listSessions` serves the cache only when `indexCovers`
  matches every file stamp and every conversation id, otherwise
  `rebuildSessionIndex` reads the folder once; `deleteSession` drops the index.
  A missing, corrupt or stale index, an outside edit and a lost update all
  rebuild, so no conversation can hide. `JarvisService.usage()` gets the same
  speed-up unchanged. Test: the second list reads zero session files, and an
  external edit, a deleted file and a corrupt index each rebuild correctly.
- [x] **Show which tools cannot run.** `lib/tool-registry.js` already reports
  `available: false` with a reason when Playwright or its browser is missing,
  but `JarvisService.tools()` never passes the executor's capabilities, so the
  sidebar lists `browser.*` and `composite.*` tools that will fail. Pass the
  detected capabilities and grey the unavailable rows with their reason.
  Done 2026-12-10: `JarvisService.tools(capabilities)` now includes `available`
  and `unavailableReason` from the registry, and `toolsWithCapabilities()` waits
  for the executor's cached `detectCapabilities()` before `GET /jarvis/tools`
  answers. The sidebar greys unavailable rows, shows `unavailable` in place of
  the category, and puts the reason in the tooltip plus a screen-reader span.
  Detection failure leaves the list usable and marks nothing unavailable.
- [x] **Approval countdown on the card.** `approvalTimeoutMs` defaults to 30
  minutes, and an unanswered card silently blocks the turn for that long with
  nothing on screen to say so. Show the remaining time on the card (and let the
  CLI value through to the UI via `GET /jarvis/status`).
  Done 2026-12-10: `requestApproval` carries an `expiresAt` deadline on the
  event, `status()` returns `approvalTimeoutMs`, and the card ticks
  `Expires in m:ss`, turns into a red `Time is up` at zero, and drops the line
  when the decision arrives. A reloaded page uses the server deadline instead
  of restarting the clock.
- [x] **"X of Y" in the Approval log is comparing two different things.**
  `readAudit` returns `total` as the *unfiltered* line count, so with a filter
  on, the UI reads "3 of 812". Decide which number is meant — matching rows or
  all decisions — and make both the field and the label say it.
  Done 2026-12-10: `readAudit` now returns the whole-log `total` plus `matched`
  (filtered before `limit`); the panel says "Showing X of Y decisions" from the
  page and `matched`, and the sidebar badge keeps `total`. Found while testing:
  the Approved/Denied radios sent `approved=approved` / `denied`, which the API
  ignored; the UI now maps them to `true` / `false`, so both filters work.
- [x] **The browser UI test flaked in the full suite.** "shows why a call was
  allowed and remembers one tool for the conversation" failed `npm test` on a
  5 s wait for the Approval log's Denied filter, while the same suite passed
  8/8 on its own. Found 2026-12-10 during repeated pre-deploy runs.
  Done 2026-12-10: the twenty short waits in `test/jarvis-browser.test.js` now
  share one `UI_WAIT = 20000` constant. Only the patience changed. If this
  suite flakes again, prefer waiting on a real signal over a longer timeout.
- [x] **A stopped turn can be noted twice.** `stopChat` adds a "Stopped by you."
  bubble in the UI while `chat` also appends that note to the transcript, so a
  reopened conversation can show it twice. Emit it from one place only.
  Checked 2026-12-10: a live stop, an immediate reload and a sidebar reopen each
  showed one bubble per stop, matching the transcript. The remaining suspect is
  a replayed `stopped` event during catch-up, which the transcript already
  holds; no reproduction yet, so leave open.
  Done 2026-12-15: `hasStopNoteForCurrentTurn` finds a stop note after the last
  user message, so `handleEvent('stopped')` adds no second one when the live
  button or a rendered transcript already has it. `stopChat` announces
  "Stopped" itself because the aborted stream may never deliver the event. The
  browser test makes the mock router honour the abort (so the transcript holds
  the note), replays `stopped` on reload and checks exactly one note; it saw
  two before the fix.
- [x] **A stop that races the last model answer can vanish after reload.** If
  the turn completes just before the abort reaches the server, `chat` takes the
  normal return instead of the cancelled branch, so only the page's local note
  exists. The audit still records the cancelled approval. Reconcile the
  transcript note in `stop`, or keep the local note when the stream closes.
  Done 2026-12-15: `chat` tracks `stopNoted`; when `this.stopped` holds the
  session but the turn finished normally, its `finally` appends one
  "Stopped by you." note after the answer and emits `stopped`. The new agent
  test stops a long answer mid-reveal and checks the normal `{ ok: true }`
  return, `final` before `stopped`, and one saved note at the end.
- [x] **A stop posted after the turn fully ended still leaves a local-only
  note.** If `/jarvis/stop` arrives after `chat`'s `finally`, `stop()` returns
  false and the page keeps its "Stopped by you." note while the saved transcript
  has only the finished answer. Use the `{ stopped: false }` response to say the
  answer had already finished instead of claiming a stop that never happened.
  Done 2026-12-15: `stopChat` now waits for `/jarvis/stop`'s response; on
  `{ stopped: false }` it adds no note, reloads the saved transcript when the
  final had not reached the page, sets status **Already finished** and
  announces "The answer had already finished". A true stop still notes and
  announces once, and the aborted stream no longer overwrites the stop status
  with **Ready**. The new browser test holds the stop request until the turn
  finishes on the server, then releases it and checks the answer, no local or
  saved stop note, and the announcement.
- [x] **Load older approval decisions.** The panel always asks for the newest
  200 rows, so "Showing 200 of 812 decisions" is honest but the rest cannot be
  opened without calling the API. Add a **Load more** button or paging.
  Done 2026-12-10: `readAudit`/`auditLog`/`GET /jarvis/audit` accept `offset`,
  and the panel's **Load more (N left)** button appends the next 200 rows,
  deduplicates overlap from decisions that arrived between pages, and hides
  when nothing remains. Store, HTTP and real-browser paging tests cover it.
- [x] **Refresh the Approval log badge after a decision.** `auditCount` is only
  refreshed by `loadAudit`, which runs when the log modal is open. A decision
  made while it is closed can leave the badge behind until the log is opened.
  Done 2026-12-10: `approval_auto` and `approval_result` now call `loadAudit()`
  whether or not the panel is open, so the badge picks up the new whole-log
  `total` at once. The browser test waits for the badge to read `2` after one
  manual and one automatic decision with the panel closed.
- [x] **Export every matching decision, not only the loaded page.** The Export
  JSON/CSV buttons write `state.audit`, which is now one page until **Load
  more** is pressed, so exporting a long or filtered log silently leaves rows
  out. Either page through the API on export or say clearly that only loaded
  rows are included.
  Done 2026-12-10: `fetchAllAudit` pages `GET /jarvis/audit` at 500 rows and
  keeps the current filters, so Export writes every matching decision (250 in
  the browser test while only 200 were loaded), deduplicates overlap, disables
  both buttons while it runs, and toasts the row count.
- [x] **Guard CSV exports against spreadsheet formulas.** `exportAudit` quotes
  every cell but a summary that starts with `=`, `+`, `-` or `@` is still a
  formula when the CSV opens in Excel. Prefix such cells with `'` (JSON is
  unaffected).
  Done 2026-12-10: `csvCell` prefixes `=`, `+`, `-`, `@`, tab and carriage
  return with `'`; the 250-row browser test exports the oldest
  `=HYPERLINK(...)` row with only 200 loaded, reads the Blob and asserts the
  formula is neutralized.
- [x] **Put the active filters in the export filename.** Two exports with
  different filters get almost the same name, so they are easy to mix up. Add
  the filter words (for example `audit-approved-manual-2026-...csv`).
  Done 2026-12-14: `auditExportName` inserts the outcome word and the
  auto/manual word when they are not `all` (for example
  `jarvis-audit-settings-2026-...csv`); an unfiltered export keeps the old
  short name. JSON and CSV both use it. The browser test performs a
  Settings-only export, checks the captured download name, then checks the
  full export has no filter word.
- [x] **The export filename timestamp is UTC, not local time.** The panel shows
  local times, but `toISOString()` names the file in UTC, so an export made
  near midnight can carry a date that differs from the rows inside it. Use a
  local timestamp for the file name.
  Done 2026-12-14: `localExportStamp` builds the name from local date and time,
  and `auditExportName` uses it for JSON and CSV. The browser test fixes the
  clock at 23:30 UTC in UTC+14 and asserts the next local day in both names.
- [x] **A large export shows no progress.** It pages the API at 500 rows per
  request (up to ten for a capped 5000-row log) while both export buttons are
  disabled, and nothing appears until the final toast. Show "Exporting…" or the
  loaded count so a slower export does not look stalled.
  Done 2026-12-14: `exportAudit` saves both labels, shows **Exporting…** on the
  disabled buttons, and restores them in `finally` on success, an empty result
  or an error. The browser test holds one audit response with `page.route`,
  checks the in-progress label and disabled state, then releases it and checks
  the labels and enabled state return.
- [x] **The Exporting… state is visual only.** The buttons change text while the
  export pages, but no `aria-busy` or live region announces it, so a
  screen-reader user gets no signal that the export started or finished. Add
  `aria-busy="true"` while paging and announce the final count.
  Done 2026-12-14: `exportAudit` sets `aria-busy="true"` on both buttons while
  paging, announces "Exporting approval log" through `statusAnnouncer`, and
  announces the final "Exported N decisions as CSV." (or the empty/error
  message). `finally` removes `aria-busy` and restores the labels. The browser
  test holds the audit route, checks both busy attributes and the start
  announcement, then checks the final announcement and cleared attributes.
- [x] **The status announcer is assertive and shared.** Export progress now uses
  the same `statusAnnouncer` as chat events, so a screen reader can be
  interrupted mid-sentence by an export (or the export by a chat event). Give
  background tasks a separate polite live region.
  Done 2026-12-14: `#backgroundAnnouncer` is a second `sr-only` region with
  `aria-live="polite"` and `aria-atomic="true"`; `announceInBackground` writes
  to it, and `exportAudit` sends its start, page counts and result there. The
  browser test parks a "chat status" message in `#statusAnnouncer`, holds the
  audit route, and checks it survives both export announcements.
- [x] **The Denied filter still includes timeouts and cancellations.** The API
  filters on `approved=false`, so choosing **Denied** also shows rows the panel
  now labels `timed out` or `cancelled`. Add an outcome filter (or make Denied
  exclude those two) so the filter matches its label.
  Done 2026-12-14: `readAudit` accepts `filter.outcome` (`approved`, `denied`,
  `timeout`, `cancelled`); `denied` requires `approved === false` and excludes
  `decidedBy: 'timeout'` and `'cancelled'`. `GET /jarvis/audit` accepts
  `outcome=`, and the panel's Approved/Denied radios send it. The old
  `approved`/`autoApproved` parameters still work. The browser test clicks
  Denied with all four outcomes present and sees only the real denial.
- [x] **Per-tool approval clears still read as "denied".** `clearToolApprovals`
  writes `approved: false` with `decidedBy: 'ui'`, so the "Per-tool approvals
  cleared" row appears under **Denied** even though it is a settings change, not
  a refused action. Give it its own outcome or a non-denial flag.
  Done 2026-12-14: `clearToolApprovals` writes `outcome: 'cleared'`;
  `readAudit` supports `filter.outcome: 'cleared'` and keeps cleared rows out of
  `denied`; the panel renders them as `cleared` in cyan. The known old
  label-only audit lines are recognised too, so an existing log reads right.
  The browser outcome test now seeds five rows and confirms the clear is not
  under Denied.
- [x] **A workspace widening still reads as "approved".** `_auditWorkspace`
  writes `approved: true` with `decidedBy: 'ui'`, so a folder change appears
  under **Approved** although it is a settings change. Consider a `changed`
  outcome, the same way the per-tool clear now uses `cleared`.
  Done 2026-12-14: `_auditWorkspace` writes `outcome: 'changed'`; `readAudit`
  supports `outcome=changed` and keeps changed rows out of `approved` and
  `denied`; the panel renders them as `changed` in gold, and old label-only
  `Workspace widened` lines are recognised. The browser outcome test seeds six
  rows and confirms Approved and Denied each show only their real row.
- [x] **The Approval log cannot filter for settings changes.** The API supports
  `outcome=cleared` and `outcome=changed`, but the panel only offers
  All/Approved/Denied. Add a **Settings** radio (or two separate filters) so a
  clear or a widening can be read without scrolling the whole log.
  Done 2026-12-14: `readAudit` supports `filter.outcome: 'settings'` (cleared
  or changed), `GET /jarvis/audit` parses `outcome=settings`, and the panel's
  first filter group now has a **Settings** radio. The browser six-outcome test
  clicks it and sees the changed + cleared rows in order, and the HTTP test
  confirms it excludes decisions, timeouts and cancellations.
- [x] **The legacy `approved` audit parameter still counts a widening as
  approved.** `GET /jarvis/audit?approved=true` filters the raw boolean for
  compatibility, so a third-party client using it can still list a `changed`
  row under Approved. Mark it legacy in the README (prefer `outcome=approved`)
  and, if a version allows, exclude settings rows from it too.
  Done 2026-12-14: `readAudit` leaves `changed` rows out of `approved=true` and
  `cleared` rows out of `approved=false`, matching the outcome labels; the
  README calls the boolean filters legacy and prefers `outcome`. The store test
  covers new-style and label-only rows, and the HTTP test checks both sides.
- [x] **Refresh the badge after the other audit writes.** `POST
  /jarvis/approvals/clear` and a confirmed workspace widening append lines to
  `audit.jsonl` but do not refresh `auditCount`; only the next decision does.
  Done 2026-12-10: the clear handler refreshes after a non-empty list, and the
  new `sessionWorkingDir` tracking refreshes after a session is created wide or
  a chat widens it. The browser tests read `1` and `3` with the log closed.
- [x] **Make the closed-panel badge refresh cheap.** Every decision, clear and
  widening now calls `loadAudit()`, which fetches a full 200-row page even when
  the modal is closed and only `total` is needed. When the panel is closed,
  request `limit=1` (and skip `matched`) so a busy turn does not parse the
  whole page for a number.
  Done 2026-12-10: `loadAudit` requests `limit=1` and updates only
  `auditTotal` while `#auditModal` is hidden; opening the panel still loads
  the full 200-row page. The browser test observes the request URLs.
- [x] **Cache the audit total on the server.** Even with `limit=1`,
  `readAudit` still reads and parses every line of `audit.jsonl` to count it,
  and the badge refresh now runs after every decision, clear and widening.
  Keep a small cached count (updated on `audit`, invalidated on rotation) or
  add a count-only path so the closed-panel refresh does not parse the file.
  Done 2026-12-14: `readAudit` accepts `countOnly`, answered by `auditTotal`
  from a count cached beside the file's size and mtime. `audit` increments it
  after an append, `rotateAudit` returns the kept total, and a size/mtime
  mismatch recomputes from the file. The closed panel sends `countOnly=1`;
  opening the panel still loads the page. The store test covers rotation, an
  append and an outside write, the HTTP test checks the empty rows + total, and
  the browser test checks the closed request carries `countOnly=1` and the open
  one does not.
- [x] **A large export could show its progress count.** `fetchAllAudit` knows
  the whole-log `total` from its first page but only announces the start and
  the finish. Use it to say "Exporting 500 of 5000…" or fill the button label,
  so a long export shows how far it has gone.
  Done 2026-12-14: `fetchAllAudit` reports `{ loaded, total }` after each page,
  and `exportAudit` writes "Exporting N of M decisions…" into the new
  `#auditExportProgress` line above the list, hiding and clearing it in
  `finally`. The browser outcome test observes the line and checks "2 of 2"
  for the filtered export and "6 of 6" for the full one.
- [x] **The export progress line is visual only.** Sighted users see
  "Exporting 500 of 5000 decisions…", but a screen-reader user only hears the
  start and the final count. A throttled polite announcement (for example after
  each complete page) would give progress without flooding the assertive status
  announcer.
  Done 2026-12-14: the existing `fetchAllAudit` progress callback now calls
  `announceInBackground` with the same "Exporting N of M decisions…" text after
  each page, so the polite region carries start, progress and result. The
  browser test records the region's messages and checks "2 of 2" and "6 of 6".
- [x] **Non-urgent chat events still use the assertive announcer.** Model
  fallback and context compacted are informational, but they call
  `announceToScreenReader` and can cut off an approval or error. Route them
  through the new polite background region.
  Done 2026-12-14: `handleEvent` now calls `announceInBackground` for both
  events. The new browser test emits a fallback from the mock router and forces
  a real automatic compaction with a long history, records both live regions,
  and checks each message appears only in the polite one.
- [x] **The manual Compact button is silent to screen readers.** Clicking the
  context meter adds a visible "Conversation compacted" note but announces
  nothing. Say the same thing through the polite region after the request
  succeeds.
  Done 2026-12-14: `compactContext` now calls `announceInBackground` with the
  result, "Nothing to compact yet" or the error. The context browser test
  asserts `#backgroundAnnouncer` holds "Context compacted" after a real compact.
- [x] **Toast messages are silent to screen readers.** `toast()` writes text
  into `#toast`, which has no `role` or `aria-live`, so every notice that only
  uses a toast is unheard. That includes the Compact refusal while a turn is
  running. Give the toast a polite live role, or announce each toast through
  `announceInBackground`, and add a browser check.
  Done 2026-12-15: `toast()` now sends its text to `announceInBackground`, and
  the duplicate explicit export/compact announcements were removed. The copy
  step in the main browser test checks the polite region speaks the toast and
  the assertive region does not.
- [x] **Two polite announcements can overwrite each other.**
  `announceInBackground` replaces the live region's text each time, so a toast
  during an export, or two events close together, can cut the earlier sentence
  off. Consider a small queue that writes one message at a time.
  Done 2026-12-15: `announceInBackground` queues and `speakBackground` writes one
  message, waits `BACKGROUND_DWELL_MS` (1400 ms), then writes the next. The
  queue keeps the current message plus the newest `BACKGROUND_QUEUE_MAX` (4),
  so a burst of export progress is dropped instead of read after the result; an
  immediate repeat of the sentence already on screen is skipped. The new
  browser test fires an auto-approve toast and an audit-refresh toast in one
  tick and asserts both are spoken in order at least a second apart (6 ms
  before the fix). The export test now waits for the spoken result.
- [x] **The polite gap is the same for a short toast and a long result.**
  `BACKGROUND_DWELL_MS` is fixed, so a long sentence may still be read when the
  next message is written. Estimate the dwell from the word count, with a floor
  and a ceiling, and add a test with a long announcement.
  Done 2026-12-15: `backgroundDwell(text)` uses about 300 ms per word
  (`BACKGROUND_DWELL_PER_WORD_MS`), clamped to the 1.4 s floor
  (`BACKGROUND_DWELL_MS`) and 8 s ceiling (`BACKGROUND_DWELL_MAX_MS`).
  `speakBackground` waits that long before the next queued message. The new
  browser test plays a ten-word auto-approve toast then the short refresh toast
  and asserts the gap is at least 2.5 s (1.4 s before the fix).
- [x] **A stop request that never answers leaves no outcome.** `stopChat` clears
  busy immediately but adds the note, sets **Stopped** / **Already finished**
  and announces only when `/jarvis/stop` settles; if the POST hangs, the page
  keeps its old status and no stop note appears. Add a short timeout fallback
  that still notes the stop.
  Done 2026-12-15: `STOP_TIMEOUT_MS` (5000 ms) aborts the stop request through
  an `AbortController`; `post` forwards fetch options. (Updated 2026-12-15:
  the timeout branch now reports **Stop not confirmed** instead of claiming
  **Stopped**; see the next item.) The browser test holds `/jarvis/stop`
  forever and checks the outcome appears after the timeout.
- [x] **A timed-out stop can still disagree with the server.** If the stop POST
  was only slow and the turn had already finished, the local fallback says
  **Stopped** while the saved transcript has only the answer. Reconcile the
  note when the conversation is next opened, or label the timeout as
  unconfirmed.
  Done 2026-12-15: `stopChat` applies `{ unconfirmed: true }` in the catch.
  Unless the stream already delivered the stop note, that branch sets **Stop
  not confirmed**, adds a "Stop not confirmed — the server did not answer."
  note and announces it, instead of claiming **Stopped**. The browser test
  holds `/jarvis/stop`, lets the turn finish on the server, and asserts the
  unconfirmed status/note/announcement with the saved answer intact.
- [x] **A fast stop network error still claims Stopped.** A failed POST uses
  the same `apply(null)` path as a real stop, so an offline server also says
  **Stopped** even when it never received the request. Reuse the unconfirmed
  outcome for immediate failures too, or clearly separate "local only" stops.
  Done 2026-12-15: `stopChat`'s catch now always applies `{ unconfirmed: true }`
  (replacing the separate `stopTimedOut`/`timedOut` flag), so a timeout and an
  immediate network/HTTP failure both report **Stop not confirmed** with its
  note and announcement, unless the stream already delivered the stop note.
  The new browser test stubs `window.fetch` to reject `/jarvis/stop`
  immediately, lets the turn finish on the server, and asserts **Stop not
  confirmed**, no "Stopped by you." note, and the saved answer intact.
- [x] **A, B, A queued in one burst repeats A.** `announceInBackground` skips
  only the sentence currently on screen (`backgroundSpoken`) and an identical
  last queued entry, so a third message equal to an earlier waiting one is
  queued again. Deduplicate against the whole pending queue as well.
  Done 2026-12-15: `announceInBackground` returns early when the text matches
  `backgroundSpoken` or any entry already in `backgroundQueue`. The new browser
  test fires X, A, B, A in one tick and asserts the polite region speaks
  exactly X, A, B (A's duplicate would have followed B after its dwell).
- [x] **An unconfirmed stop is never reconciled if the server did stop.** When a stop POST times out or reports a network failure after the server actually processed it, the saved transcript can gain "Stopped by you." while the open page stays on **Stop not confirmed** until a reload. Re-check the session transcript after an unconfirmed stop and update the note/status if the server confirmed it.
  Done 2026-12-15: `reconcileUnconfirmedStop(sessionId, note)` fetches
  `/jarvis/session` once from the unconfirmed branch and uses
  `transcriptHasStopNote` (last user entry onward). If confirmed and the page
  is still on that idle session with the note attached, it rewrites the note
  to "Stopped by you.", sets **Stopped**, and announces **Stopped**. The new
  browser test makes the server process `/jarvis/stop` via `route.fetch()` but
  holds the response past the 5 s timeout, then asserts the page announced
  **Stop not confirmed** then **Stopped** with one stop note.
- [x] **The same polite announcement later is never spoken again.** After a message finishes, `backgroundSpoken` and `#backgroundAnnouncer` keep its text, so firing the identical toast again later (for example clicking Refresh twice) returns early and the live region has no change to announce. Clear the region after the dwell or rewrite it when the same text returns.
  Done 2026-12-15: when the last message's dwell ends and `backgroundQueue` is
  empty, `speakBackground` clears `backgroundSpoken` and the region, so the
  next identical announcement is a real change and is spoken. A queued message
  still writes the next text as before. The new browser test fires the same
  model toast twice 1.7 s apart and asserts both were spoken at least 1.4 s
  apart (only once before the fix).
- [x] **Unconfirmed stop reconciliation checks only once.** If the server saves "Stopped by you." just after the single transcript check, the page still stays on **Stop not confirmed** until a reload. A short follow-up check (or checking after the next replay/idle) would catch a stop that finishes a moment later.
  Done 2026-12-15: `reconcileUnconfirmedStop` now checks immediately and twice
  more 1.5 s apart (`STOP_RECONCILE_RETRY_MS`, `STOP_RECONCILE_ATTEMPTS`) and
  stops early when the page switches conversation, becomes busy, or the note is
  removed. The new browser test fails `/jarvis/stop` at once, waits for the
  first transcript check to answer, then stops the server turn, so only a retry
  finds the note; it asserts **Stop not confirmed** then **Stopped** and times
  out when a single attempt is enabled.
- [x] **Stop reconciliation gives up after about 3 seconds.** The three checks cover the usual late save, but a server that saves "Stopped by you." after them still leaves the page on **Stop not confirmed** until a reload. A recheck after the next replay or idle would close that gap without polling forever.
  Done 2026-12-15: `reconcileUnconfirmedStop` now loops over
  `STOP_RECONCILE_DELAYS_MS` (`[0, 1500, 3000, 6000]`, checks at 0, 1.5, 4.5
  and 10.5 s) and still stops early when the page switches conversation,
  becomes busy, or the note is removed. The browser test holds the server's
  stop until four seconds after the first check, so only the later checks find
  the note; it asserts **Stop not confirmed** then **Stopped** and times out
  with the old 3 s window.
- [x] **Stop reconciliation still ends after about 10 seconds.** A provider that ignores the abort signal for longer can let the turn save "Stopped by you." after the last check, leaving the page on **Stop not confirmed** until a reload. Recheck once when the page becomes visible again or after the next user action, instead of extending the fixed window.
  Done 2026-12-15: `reconcileUnconfirmedStop` keeps an unresolved note in
  `pendingStopReconcile`, and `reconcilePendingStopOnVisible` (on
  `visibilitychange`) checks the saved transcript once whenever the tab is
  visible again, re-arming while the note still waits. The timed loop and the
  tab-return check share `checkSavedStopNote`, which returns `retry`, `moved`
  or `done`. The new browser test waits for all four timed checks, stops the
  server turn only then, confirms the page is still **Stop not confirmed**,
  dispatches `visibilitychange`, and asserts **Stopped** with one stop note.
- [x] **The tab-return check needs the tab to hide and return.** A stop note saved after the timed checks while the page stays in the foreground still leaves **Stop not confirmed** until a reload; rechecking after the next send or user action would cover that without a timer.
  Done 2026-12-15: `sendMessage` now calls the shared `reconcilePendingStop`
  once before the new turn starts, while the old stop note is still the newest
  turn, and gives the read at most `STOP_SEND_CHECK_TIMEOUT_MS` (2 s) so a slow
  transcript cannot hold the message. Once the new turn is running it clears
  the wait, because the old note can no longer be found behind the newest user
  entry. The visibility handler and the send path share one implementation.
  The new browser test waits for all four timed checks, stops the server turn,
  confirms **Stop not confirmed**, sends another message, and asserts
  **Stopped by you.** with one stop note and the new answer; it times out
  without the send check.
- [x] **A stop note still unconfirmed when the next turn starts stays on screen.** The send check now clears the wait once the new turn runs, because the old note can no longer be found behind the newest user entry. Decide whether to leave the honest note, or replace it with a short marker that a later stop can update.
  Done 2026-12-15: kept the honest note and kept `pendingStopReconcile`
  armed across the next turn instead of shortening or dropping it.
  `userMessagesAfter` counts the user messages after the note, and
  `transcriptHasStopNote(transcript, laterUsers)` finds the matching turn by
  counting from the end of the transcript, so an old note behind a new user
  entry is still found and trimmed history does not shift it. `sendMessage`
  no longer clears the wait on `response.ok`, and its `finally` checks it once
  more when the new turn ends. A note from an older turn is confirmed quietly
  (no status change or **Stopped** announcement); only the newest idle turn
  sets **Stopped** and announces it. The wait is armed from the first timed
  check, so a send during those checks also sees it, and a `stopped` event
  clears only a note from the current turn. The new browser test fails the
  send-time session read once, lets the next turn finish, and asserts the old
  note becomes **Stopped by you.** before the new user message while the
  status stays **Ready** and **Stopped** is not announced.
- [x] **A stop note confirmed behind a new turn is silent to a screen reader.** The old note changes from **Stop not confirmed** to **Stopped by you.** after the next turn ends, which is right, but a screen-reader user who heard the first announcement never hears that the stop was confirmed. A polite announcement could mention it without interrupting the current turn.
  Done 2026-12-15: when `checkSavedStopNote` confirms a note that is not
  the newest idle turn's note, it still leaves the status and assertive region
  alone, but calls `announceInBackground('Earlier stop confirmed')` so the
  polite region tells a screen-reader user who heard the earlier
  **Stop not confirmed** that it is settled without interrupting the current
  turn. The browser test records both live regions and asserts the old note
  updates, the assertive region stays free of **Stopped**, and the polite
  region speaks **Earlier stop confirmed**.
- [x] **A replayed stop event during reconciliation can add a second stop note.** If a `stopped` event reaches the page after the local "Stop not confirmed" note, `handleEvent` adds "Stopped by you." and a later retry rewrites the local note too. Skip reconciliation when a stop note is already on screen, or replace the local note instead of adding a second one.
  Done 2026-12-15: `case 'stopped'` now finds the note after the last user
  message and rewrites the temporary unconfirmed note to **Stopped by you.**,
  sets the status to **Stopped** and announces it once, instead of adding a
  second note. `checkSavedStopNote` returns early when the note is already
  confirmed (before and after the transcript read), so a check in flight does
  not announce it again or re-arm the wait. The new browser test controls the
  chat stream, fails `/jarvis/stop` so the temporary note appears, then pushes
  a replayed `stopped` event into the still-readable stream; it asserts no
  unconfirmed note, one **Stopped by you.** note and the **Stopped** status.
- [x] **Say "Timed out" on an expired card.** `finishApproval` renders
  `Denied (timeout).` when nobody answers. Use a specific label so a timeout
  reads the same as the countdown said and stays clear after a reload.
  Done 2026-12-14: `finishApproval` now renders `Timed out — nobody answered, so
  the action was refused.` for `decidedBy: 'timeout'`, and the screen reader
  announces "Timed out". The new browser test uses a real 400 ms
  `approvalTimeoutMs`; approved and denied cards are unchanged.
- [x] **Label a cancelled approval as cancelled, not denied.** The same
  `finishApproval` branch still renders `Denied (cancelled).` when a stop
  cancels a waiting card, although the transcript badge already says
  `cancelled`. Use an outcome-specific note.
  Done 2026-12-14: `finishApproval` renders `Cancelled - the message was
  stopped before anyone answered.` for `decidedBy: 'cancelled'`. Because
  `stopChat` aborts the stream before the server event arrives, it now closes
  each waiting card itself, clears the pending badge and refreshes the audit
  count after `/jarvis/stop` records the same `cancelled` line. The new browser
  test checks the note, the removed buttons, the badge and the audit row.
- [x] **The Approval log calls a timeout or cancellation "denied".**
  `renderAudit` prints the state from `entry.approved` alone, so a
  `decidedBy: 'timeout'` or `'cancelled'` row reads `denied` with a meta word.
  Show `timed out` / `cancelled` as the state so the log agrees with the card
  and the transcript.
  Done 2026-12-14: `auditState` maps each entry to `approved`, `denied`,
  `timed out` or `cancelled`; the panel uses its label and class (timeout and
  cancelled amber, not denial red). JSON/CSV exports replace the old `approved`
  text column with `outcome`, so a saved file agrees with the panel. The new
  browser test seeds all four outcomes and checks the labels, classes and CSV.
- [x] **Browser-only capability check for the tools panel.** The new
  `toolsWithCapabilities()` calls `SmartExecutor.detectCapabilities`, which also
  probes the Claude Code binary; the sidebar only needs Playwright. A browser-only
  option (or exposing the cached capabilities without the Claude probe) would make
  the first `GET /jarvis/tools` answer instant.
  Done 2026-12-10: `SmartExecutor.detectBrowserCapabilities()` runs
  `_detectCapabilities({ browserOnly: true })`, which skips the Claude Code
  probe, and caches it in `_browserCapabilities` only - never as
  `capabilities`, so routing still sees a full scan later.
  `toolsWithCapabilities()` prefers it and falls back to the full scan.

- [x] **Renaming a running conversation breaks Stop and can lose the new title.** `renameSession` calls `jarvisStore.updateSession`, which reads the saved file (with `running: false` and no `controller`) and replaces the cached object in `this.sessions` while the running turn still holds the old one. After a rename, `stop(id)` finds no controller, and the turn's next save writes the old title back over the rename. Patch the live object in place (or refuse with 409 while `session.running`) and add a test.
  Done 2026-12-15: `renameSession` now sets `title` on the live session
  returned by `getSession` and calls `jarvisStore.saveSession` (which strips
  runtime fields for disk) instead of replacing the cached object with a disk
  copy through `updateSession`. The new unit test renames while an approval is
  waiting and asserts the live object stays cached and reports running, `stop`
  returns true, the turn stops, and the new title survives its final save.

## Done

- [x] 2026-12-15 - **Renaming a running conversation no longer breaks Stop or loses its new title.** `renameSession` replaced the cached live session with a disk copy (`running: false`, no controller), so `stop(id)` missed the running turn and the old object's next save overwrote the title. It now patches the live session in place and saves it through `saveSession`. The new unit test renames while an approval is waiting and asserts the same live object stays cached, Stop stops the turn, and the new title stays on disk. Tests: 66/66 `test/jarvis.test.js` (browser suite and full `npm test` not run).
- [x] 2026-12-15 - **Deleting a running conversation now stops its turn and stays deleted.** `deleteSession` used to remove the cached session and its file while `chat` still held the session object, leaving pending approvals live and letting the turn's catch/finally saves recreate the deleted file. It now calls `stop` (aborts and cancels waiting approvals as `cancelled`), marks the live session `deleted`, and `saveSession` ignores late saves. The new unit test deletes while an approval is waiting and asserts `stopped: true`, the cancellation audit, no pending approval, and no recreated file. Tests: 65/65 `test/jarvis.test.js` (browser suite and full `npm test` not run). Found new idea: renaming a running conversation replaces the live cached object and loses stop control.
- [x] 2026-12-15 - **A stop note confirmed behind a new turn is announced politely to screen readers.** The old note changed from **Stop not confirmed** to **Stopped by you.** after the next turn ended, but a screen-reader user who heard the first announcement never heard the update. `checkSavedStopNote` now calls `announceInBackground('Earlier stop confirmed')` for an older note while keeping the newest idle turn's assertive **Stopped** path unchanged. The browser test records both live regions and asserts the old note is updated, the polite region speaks the confirmation, and **Stopped** stays out of the assertive region. Tests: 64/64 `test/jarvis.test.js`, 26/26 `test/jarvis-browser.test.js`.
- [x] 2026-12-15 - **An unconfirmed stop note is confirmed after the next turn starts too.** The send-time check cleared the wait when the new turn began, so a stop saved later for the old turn left **Stop not confirmed** on screen forever. `userMessagesAfter` and the turn-relative `transcriptHasStopNote(transcript, laterUsers)` find the old turn's saved stop note from the end of the transcript, even behind a new user entry and after trimmed history. `pendingStopReconcile` is armed from the first timed check, survives the next send, and is checked again from `sendMessage`'s `finally` after the new turn ends. An older note updates quietly without changing the new turn's status or announcing **Stopped**; a `stopped` event clears only a note from the current turn. The new browser test fails the send-time transcript read once, lets the next turn finish, and asserts the old note becomes **Stopped by you.** before the new user message while the status stays **Ready** and **Stopped** is not announced. Tests: 64/64 `test/jarvis.test.js`, 26/26 `test/jarvis-browser.test.js`, full `npm test` 645 pass, 0 fail, 0 skipped.
- [x] 2026-12-15 - **A replayed stop event confirms the unconfirmed stop note instead of adding a second one.** The page kept the temporary **Stop not confirmed** note after a failed stop, and a `stopped` event that arrived later added **Stopped by you.** beside it; a later transcript check rewrote the temporary note too, leaving two. `case 'stopped'` now looks for the note after the last user message: it rewrites the temporary note in place, sets the status to **Stopped** and announces it once, and clears `pendingStopReconcile`. `checkSavedStopNote` returns early when the note is already confirmed, before and after its transcript read, so an in-flight check does not announce again. The new browser test controls the chat stream, fails `/jarvis/stop`, then pushes a replayed `stopped` event into the still-readable stream and asserts one note and the **Stopped** status. Tests: 64/64 `test/jarvis.test.js`, 25/25 `test/jarvis-browser.test.js`, full `npm test` 644 pass, 0 fail, 0 skipped.
- [x] 2026-12-15 - **An unconfirmed stop is reconciled when the next message is sent.** A stop note saved after the timed checks still left **Stop not confirmed** when the page stayed in the foreground, because only a later visibility change or reload rechecked the transcript. `reconcilePendingStop` is now shared by the visibility handler and `sendMessage`, which checks the waiting note once before the new turn starts (capped at 2 s by `STOP_SEND_CHECK_TIMEOUT_MS`) and clears the wait once that turn is running, since the old note can no longer be found behind the newest user entry. The new browser test waits for all four timed checks, stops the server turn, confirms **Stop not confirmed**, sends another message, and asserts **Stopped by you.** with one stop note and the new answer; it fails without the send check. Tests: 64/64 `test/jarvis.test.js`, 24/24 `test/jarvis-browser.test.js`, full `npm test` 643 pass, 0 fail, 0 skipped.
- [x] 2026-12-15 - **An unconfirmed stop is reconciled when the tab becomes visible again.** After the timed checks ended, the page kept **Stop not confirmed**, so a provider that let go of the aborted turn later still needed a full reload. `checkSavedStopNote` now reports `retry`, `moved` or `done`; `reconcileUnconfirmedStop` keeps an unresolved note in `pendingStopReconcile`, and `reconcilePendingStopOnVisible` checks once on `visibilitychange` and re-arms while the note waits. The new browser test waits for all four timed checks, stops the server turn, confirms the page is still unconfirmed, dispatches `visibilitychange`, and asserts **Stopped** with one stop note; it fails without the listener. Tests: 64/64 `test/jarvis.test.js`, 23/23 `test/jarvis-browser.test.js`, full `npm test` 642 pass, 0 fail, 0 skipped.
- [x] 2026-12-15 - **An unconfirmed stop is rechecked for about ten seconds.** The checks ran at 0, 1.5 and 3 s, but a provider that ignores an abort can take seconds to let the turn finish, so a stop note saved after 3 s still left the page on **Stop not confirmed** until a reload. `reconcileUnconfirmedStop` now uses `STOP_RECONCILE_DELAYS_MS` (`[0, 1500, 3000, 6000]` = checks at 0, 1.5, 4.5 and 10.5 s) and stops early when the page moves on. The browser test holds the server's stop until four seconds after the first check, then asserts **Stop not confirmed** then **Stopped** with one stop note; it fails with the old 3 s window. Tests: 64/64 `test/jarvis.test.js`, 22/22 `test/jarvis-browser.test.js`, full `npm test` 641 pass, 0 fail, 0 skipped.
- [x] 2026-12-15 - **An unconfirmed stop is rechecked for a few seconds.** `reconcileUnconfirmedStop` fetched the saved session once, so a stop the server saved just after that request still left the page on **Stop not confirmed** until a reload. It now checks immediately and twice more 1.5 s apart, giving up early if the page switched conversation, is busy, or the note was removed. The new browser test rejects `/jarvis/stop`, waits for the first session check to answer, then stops the server turn so only a retry can find the saved note; it asserts **Stop not confirmed** then **Stopped** with one stop note and fails with a single attempt. Tests: 64/64 `test/jarvis.test.js`, 22/22 `test/jarvis-browser.test.js`, full `npm test` 641 pass, 0 fail, 0 skipped.
- [x] 2026-12-15 - **The same polite announcement is spoken again when it happens later.** After the queue emptied, `backgroundSpoken` and the live region kept the last text, so an identical toast fired later was skipped and the live region had no change to announce. `speakBackground` now clears both when the last message's dwell ends with nothing waiting; a queued message still writes the next text. The new browser test fires the same toast twice 1.7 s apart and asserts the polite region recorded it twice at least 1.4 s apart. Tests: 64/64 `test/jarvis.test.js`, 21/21 `test/jarvis-browser.test.js`, full `npm test` 640 pass, 0 fail, 0 skipped.
- [x] 2026-12-15 - **An unconfirmed stop now reconciles with the saved transcript.** If `/jarvis/stop` timed out or failed after the server really stopped the turn, the page stayed on **Stop not confirmed** until a reload even though the transcript held "Stopped by you." `reconcileUnconfirmedStop` now checks the saved session once and, when `transcriptHasStopNote` confirms the stop while the page is still on that idle session, rewrites the note to "Stopped by you.", sets **Stopped**, and announces **Stopped**. The new browser test lets the server process `/jarvis/stop` but holds its response past the 5 s timeout, then asserts the page announced **Stop not confirmed** then **Stopped** with one stop note. Tests: 64/64 `test/jarvis.test.js`, 20/20 `test/jarvis-browser.test.js`, full `npm test` 639 pass, 0 fail, 0 skipped.
- [x] 2026-12-15 - **A repeated waiting polite announcement is no longer queued twice.** `announceInBackground` skipped only the on-screen sentence and identical last queued entry, so A, B, A in one burst while another message was showing queued A again and spoke it after B. It now skips any text already on screen or in the pending queue. The new browser test fires X, A, B, A in one tick and asserts the polite region spoke exactly [X, A, B]. Tests: 64/64 `test/jarvis.test.js`, 19/19 `test/jarvis-browser.test.js`, full `npm test` 638 pass, 0 fail, 0 skipped.
- [x] 2026-12-15 - **Failed stop requests now report "Stop not confirmed" instead of claiming Stopped.** The catch path used to apply `null` for an immediate network or HTTP failure, falling into the success branch and adding "Stopped by you." even though the server never received the stop. `stopChat`'s catch now always applies `{ unconfirmed: true }`, shared with the timeout case; unless the stream already delivered the stop note, it shows **Stop not confirmed** with its note and announcement. The new browser test rejects `/jarvis/stop` immediately via a stubbed `window.fetch`, lets the turn finish on the server, and asserts the unconfirmed outcome with no local stop note and the saved answer intact. Tests: 64/64 `test/jarvis.test.js`, 18/18 `test/jarvis-browser.test.js`, full `npm test` 637 pass, 0 fail, 0 skipped.
- [x] 2026-12-15 - **A timed-out stop now reports "Stop not confirmed" instead of claiming Stopped.** The 5 s timeout used to fall into the network-error fallback, adding "Stopped by you." even when the slow request may have reached a finished turn. `stopChat` now applies `{ unconfirmed: true }` in the catch, showing **Stop not confirmed** with its own note and announcement (unless the stream already delivered the stop note); a fast failure now uses the same unconfirmed path. The browser test holds `/jarvis/stop`, lets the turn finish on the server, and asserts the unconfirmed outcome with no local stop note and the saved answer intact. Tests: 64/64 `test/jarvis.test.js`, 17/17 `test/jarvis-browser.test.js`, full `npm test` 636 pass, 0 fail, 0 skipped.
- [x] 2026-12-15 - **A hung stop request now gets a local outcome.** If `/jarvis/stop` never answered, `stopChat` left the old status and no stop note. `STOP_TIMEOUT_MS` (5000 ms) now aborts the stop fetch via `AbortController`; the abort reaches the catch fallback, which adds the local "Stopped by you." note and announces **Stopped** once. The new browser test holds the stop request forever and asserts the fallback appears after the timeout. Tests: 64/64 `test/jarvis.test.js`, 17/17 `test/jarvis-browser.test.js`, full `npm test` 636 pass, 0 fail, 0 skipped.
- [x] 2026-12-15 - **The polite announcement gap now grows with the message length.** `speakBackground` used a fixed 1.4 s wait, which could cut off a long sentence. `backgroundDwell(text)` now allows about 300 ms per word, with a 1.4 s floor and an 8 s ceiling; the new browser test plays a ten-word toast followed by a short one and asserts the second waits at least 2.5 s (1.4 s before the fix). Tests: 64/64 `test/jarvis.test.js`, 16/16 `test/jarvis-browser.test.js`, full `npm test` 635 pass, 0 fail, 0 skipped.
- [x] 2026-12-15 - **A late Stop no longer leaves a local-only stop note.** When `/jarvis/stop` arrived after `chat`'s `finally`, `stop()` returned false but `stopChat` had already added "Stopped by you." locally while the saved transcript had only the answer. `stopChat` now applies the outcome after the POST: `{ stopped: false }` keeps the answer, reloads the saved transcript when the final had not arrived, sets **Already finished** and announces "The answer had already finished"; a true stop notes and announces once, and the aborted stream no longer overwrites the stop status with **Ready**. The new browser test holds the stop request until the turn finishes on the server, releases it for `{ stopped: false }`, and checks the answer, no local or saved stop note, and the announcement. Tests: 64/64 `test/jarvis.test.js`, 15/15 `test/jarvis-browser.test.js`, full `npm test` 634 pass, 0 fail, 0 skipped.
- [x] 2026-12-15 - **A stop that lands during the last answer is now saved.** If the model's answer had already arrived, `chat` took the normal return and the cancelled branch never noted the stop, so a reload lost the page's local "Stopped by you." note. `chat` now sets `stopNoted` in the cancelled branch and its `finally` appends one note (after the answer) and emits `stopped` when `this.stopped` holds the session but the turn finished normally. The new agent test stops an 80-word answer mid-reveal, asserts the normal `{ ok: true }` return, `final` before `stopped`, and exactly one saved note at the end. Tests: 64/64 `test/jarvis.test.js`, 14/14 `test/jarvis-browser.test.js`, full `npm test` 633 pass, 0 fail, 0 skipped.
- [x] 2026-12-15 - **Polite announcements are spoken one at a time.** `announceInBackground` replaced `#backgroundAnnouncer` on every call, so a toast during an export or two close events cut the earlier sentence off. It now queues, keeps the current message plus the newest four waiting ones, and `speakBackground` writes one message then waits 1.4 s before the next; a burst of export progress is dropped instead of read after the result. The new browser test fires two toasts in one tick and asserts an in-order gap of at least a second (6 ms before the fix); the export test waits for the spoken result. Tests: 63/63 `test/jarvis.test.js`, 14/14 `test/jarvis-browser.test.js`, full `npm test` 632 pass, 0 fail, 0 skipped.
- [x] 2026-12-15 - **A stopped turn is noted and announced once.** The Stop button added the note, the server’s cancelled branch appended it, and a catch-up replay could add another after a reload. `handleEvent('stopped')` now draws a note only when the current turn has none after its last user message, so a replayed event over the saved transcript is harmless; `stopChat` announces "Stopped" itself. The browser test makes the mock router honour the abort (so the transcript really holds the note), replays `stopped` on reload and asserts one note; it saw two before the fix. Tests: 63/63 `test/jarvis.test.js`, 13/13 `test/jarvis-browser.test.js`, full `npm test` 631 pass, 0 fail, 0 skipped.
- [x] 2026-12-15 - **Toast messages are now spoken politely.** `#toast` had no role or live setting, so copy/save/refusal confirmations were silent to screen readers. `toast()` now sends the same text to `announceInBackground`, and the duplicate explicit export/compact announcements were removed. The copy step in the main browser test checks the polite region holds "Result copied." and the assertive region does not. Tests: 63/63 `test/jarvis.test.js`, 13/13 `test/jarvis-browser.test.js`, full `npm test` 631 pass, 0 fail, 0 skipped.
- [x] 2026-12-15 - **The workspace browser test no longer races the streamed answer.** It waited only for the assistant content element, then read its text, so a full run could see a partial word ("All") while the answer was still streaming. It now waits for the final `All done` text before asserting. Tests: 13/13 `test/jarvis-browser.test.js`, full `npm test` 631 pass, 0 fail, 0 skipped.
- [x] 2026-12-14 - **The manual Compact action now speaks its result.** Clicking the context meter added a visible note but nothing reached a screen reader. `compactContext` now sends "Context compacted", "Nothing to compact yet" or "Could not compact the conversation" through the polite background region. The context browser test checks the polite region after a real compact. Tests: 63/63 `test/jarvis.test.js`, 13/13 `test/jarvis-browser.test.js`, full `npm test` 631 pass, 0 fail, 0 skipped.
- [x] 2026-12-14 - **Model-fallback and compaction notices no longer interrupt chat.** `handleEvent` announced both through the assertive `#statusAnnouncer`, so an informational message could cut off an approval request or error. Both now use `announceInBackground` and the polite region. The new browser test emits a fallback from the mock router, forces a real automatic compaction with a long history, records both regions and checks each message is only polite. Tests: 63/63 `test/jarvis.test.js`, 13/13 `test/jarvis-browser.test.js`, full `npm test` 631 pass, 0 fail, 0 skipped.
- [x] 2026-12-14 - **The legacy `approved` audit filter no longer lists settings changes.** `GET /jarvis/audit?approved=true` filtered the raw boolean, so a `changed` widening appeared under Approved, and `approved=false` listed a `cleared` per-tool clear under Denied. `readAudit` now leaves `changed` rows out of `approved=true` and `cleared` rows out of `approved=false`; the `outcome` filters are unchanged and remain preferred. The store outcome test asserts both sides for new-style and label-only rows, and the HTTP audit test checks `approved=true` hides `ap_filter_changed` and `approved=false` hides `ap_filter_cleared`. Tests: 63/63 `test/jarvis.test.js`, full `npm test` 630 pass, 0 fail, 0 skipped.
- [x] 2026-12-14 - **Export announcements have their own polite live region.** `exportAudit` used the assertive `#statusAnnouncer` shared with tool, approval and error events, so it could interrupt a chat sentence (or the reverse), and its page counts were visual only. `#backgroundAnnouncer` (`sr-only`, `aria-live="polite"`, `aria-atomic="true"`) and `announceInBackground` now carry the export start, every "Exporting N of M decisions…" page count and the result. The browser outcome test sets a "chat status" sentinel in `#statusAnnouncer`, holds the audit route, checks it survives both announcements, and records the polite region's messages to assert start, progress and result for the filtered (2 of 2) and full (6 of 6) exports. Tests: 63/63 `test/jarvis.test.js`, 12/12 `test/jarvis-browser.test.js`, full `npm test` 630 pass, 0 fail, 0 skipped.
- [x] 2026-12-14 - **A long Approval log export shows its progress.** `fetchAllAudit` paged at 500 rows with identical "Exporting…" labels and no count, so a multi-page export looked stuck. It now reports `{ loaded, total }` after each page, and `exportAudit` writes "Exporting N of M decisions…" into the new gold `#auditExportProgress` line above the list, hiding and clearing it in `finally`. The screen-reader start/finish announcements are unchanged. The browser outcome test observes the line and checks "2 of 2" for the filtered export and "6 of 6" for the full one. Tests: 63/63 `test/jarvis.test.js`, 12/12 `test/jarvis-browser.test.js`, full `npm test` 630 pass, 0 fail, 0 skipped.
- [x] 2026-12-14 - **The closed Approval log badge no longer parses the whole audit file.** Every decision, clear and widening refreshes the badge, and even `limit=1` made `readAudit` read and JSON-parse every line (up to the 5000-line cap) to count it. `readAudit` now accepts `countOnly`; `auditTotal` answers from a count cached beside the file's size and mtime, updated on this process's appends and after rotation, and recomputed when an outside write changes the signature. The closed panel sends `countOnly=1`, while opening it still loads the rows. The store test covers rotation, append and outside-write invalidation, the HTTP test checks the empty rows + total, and the browser test checks the closed/open request difference. Tests: 63/63 `test/jarvis.test.js`, 12/12 `test/jarvis-browser.test.js`, full `npm test` 630 pass, 0 fail, 0 skipped.
- [x] 2026-12-14 - **Approval-log export progress is announced to screen readers.** The Exporting… state changed the buttons but no live region or `aria-busy` told a screen-reader user that the export had started or finished. `exportAudit` now sets `aria-busy="true"` on both buttons, announces the start and the final row count (or empty/error message) through the existing `statusAnnouncer`, and removes `aria-busy` with the labels in `finally`. The browser test holds one audit response and checks the busy attributes, the start announcement, then the final announcement and cleared attributes. Tests: 62/62 `test/jarvis.test.js`, 12/12 `test/jarvis-browser.test.js`, full `npm test` 629 pass, 0 fail, 0 skipped.
- [x] 2026-12-14 - **A long Approval log export now says it is working.** `exportAudit` disabled both buttons but left them looking idle while it paged the API at 500 rows per request. Both now read **Exporting…** (disabled) during the export and return to **Export JSON**/**Export CSV** in `finally`, whether the export succeeds, finds nothing or fails. The browser test holds one `/jarvis/audit` response with `page.route`, checks the in-progress label and disabled state on both buttons, then releases it and checks the labels and enabled state return. Tests: 62/62 `test/jarvis.test.js`, 12/12 `test/jarvis-browser.test.js`, full `npm test` 629 pass, 0 fail, 0 skipped.
- [x] 2026-12-14 - **Jarvis audit export names now use local time.** `auditExportName` used `toISOString()`, so an export made near midnight could carry a UTC date that disagreed with the local times shown in the panel and stored in the rows. `localExportStamp` now builds the name from local date and time for both JSON and CSV. The browser test fixes the clock at 23:30 UTC in UTC+14 and asserts `2026-12-15T13-30-00` in the filtered and full names, so a UTC implementation fails. Tests: 62/62 `test/jarvis.test.js`, 12/12 `test/jarvis-browser.test.js`, full `npm test` 629 pass, 0 fail, 0 skipped.
- [x] 2026-12-14 - **The Approval log export names its filters.** Every export was `jarvis-audit-<time>.csv`/`.json`, so an approved-only or settings-only file was easy to mix up with a full log. `auditExportName` now adds the active outcome and auto/manual words (for example `jarvis-audit-settings-2026-...csv`), while an unfiltered export keeps the short name; JSON and CSV both use it. The browser outcome test makes a Settings-only export, reads the captured download name, then checks the full export has no filter word. Tests: 62/62 `test/jarvis.test.js`, 12/12 `test/jarvis-browser.test.js`, full `npm test` 629 pass, 0 fail, 0 skipped.
- [x] 2026-12-14 - **The Approval log can show settings changes only.** The panel offered All/Approved/Denied, so a per-tool clear or workspace widening could only be found by scanning the whole log. `readAudit` now accepts `outcome=settings` (cleared or changed), `GET /jarvis/audit` parses it, and the first filter group has a **Settings** radio. The browser six-outcome test clicks it and expects the changed + cleared rows in order; the store and HTTP tests check the grouping and that decisions, timeouts and cancellations stay out. Tests: 62/62 `test/jarvis.test.js`, 12/12 `test/jarvis-browser.test.js`, full `npm test` 629 pass, 0 fail, 0 skipped.
- [x] 2026-12-14 - **A confirmed workspace widening is now logged as "changed", not "approved".** `_auditWorkspace` wrote `approved: true` with `decidedBy: "ui"`, so a folder change appeared under **Approved** and in the CSV as an approved action. New lines carry `outcome: "changed"`; `readAudit` supports `outcome=changed`, keeps changed rows out of `approved` and `denied`, and `auditState` renders `changed` in gold. Old `Workspace widened` lines are recognised too. The real-browser outcome test seeds six rows, checks the changed label/class, confirms Approved and Denied each show only their real row, and finds the changed row in the CSV. Tests: 62/62 `test/jarvis.test.js`, 12/12 `test/jarvis-browser.test.js`, full `npm test` 629 pass, 0 fail, 0 skipped.
- [x] 2026-12-14 - **A per-tool approval clear is now logged as "cleared", not "denied".** `clearToolApprovals` wrote `approved: false` with `decidedBy: "ui"`, so the "Per-tool approvals cleared" row appeared under **Denied** and in the CSV as a denial. New lines carry `outcome: "cleared"`; `readAudit` supports `outcome=cleared` and keeps cleared rows out of `denied`, and `auditState` renders `cleared` in cyan. Old label-only lines are recognised too. The real-browser outcome test seeds five rows, checks the cleared label/class, confirms Denied still shows only the real denial, and finds the cleared row in the CSV. Tests: 62/62 `test/jarvis.test.js`, 12/12 `test/jarvis-browser.test.js`, full `npm test` 629 pass, 0 fail, 0 skipped.
- [x] 2026-12-14 - **The Approval log's Denied filter now matches its name.** The panel sent `approved=false`, so choosing **Denied** also showed rows labelled `timed out` or `cancelled`. `readAudit` now accepts `filter.outcome` (`approved`, `denied`, `timeout`, `cancelled`), with `denied` excluding the two non-human refusals; `GET /jarvis/audit` parses `outcome=`, and the panel's Approved/Denied radios send it while the old parameters keep working. The store/HTTP tests cover the new filter, and the real-browser outcome test clicks Denied and asserts only the real denial remains. Tests: 62/62 `test/jarvis.test.js`, 12/12 `test/jarvis-browser.test.js`, full `npm test` 629 pass, 0 fail, 0 skipped.
- [x] 2026-12-14 - **The Approval log tells a timeout or cancellation from a denial.** `renderAudit` and the export read only `entry.approved`, so a `decidedBy: 'timeout'` or `'cancelled'` row said `denied` although no person said no. New `auditState` returns `approved`, `denied`, `timed out` or `cancelled`; the panel uses it for the label and colour, and JSON/CSV carry an `outcome` field instead of the old `approved` text column. The browser test seeds all four outcomes, checks the panel order/labels/classes and reads the exported CSV. Tests: 61/61 `test/jarvis.test.js`, 12/12 `test/jarvis-browser.test.js`, full `npm test` 628 pass, 0 fail, 0 skipped.
- [x] 2026-12-14 - **Stopping a turn cancels its waiting approval.** **Stop** aborted the chat stream, so the server's `approval_result` (`decidedBy: 'cancelled'`) never reached the page: the card kept its Allow/Deny buttons and the pending badge, and answering it then failed. `finishApproval` now renders `Cancelled - the message was stopped before anyone answered.`, and `stopChat` closes each waiting card locally, clears the badge and refreshes the audit count after `/jarvis/stop` records the same `cancelled` line. The browser test clicks **Stop** at a real approval card, asserts the cancelled note, no buttons and no pending badge, then finds the `cancelled` row through `GET /jarvis/audit`. Tests: 61/61 `test/jarvis.test.js`, 11/11 `test/jarvis-browser.test.js`, full `npm test` 627 pass, 0 fail, 0 skipped.
- [x] 2026-12-14 - **A timed-out approval is labelled a timeout.** `finishApproval` rendered `Denied (timeout).`, which reads like a person refused the call. It now says `Timed out - nobody answered, so the action was refused.` and the screen reader says "Timed out"; the transcript badge already said `timed out`. The browser test runs with a real 400 ms `approvalTimeoutMs`, waits for the server's `approval_result`, and asserts the note starts with "Timed out", never says "Denied", and leaves no buttons. Tests: 61/61 `test/jarvis.test.js`, 10/10 `test/jarvis-browser.test.js`, full `npm test` 626 pass, 0 fail, 0 skipped.
- [x] 2026-12-10 - **Unblocked the 1.2.0 publish.** The full suite is the `prepublishOnly` gate, and the per-tool approval test timed out only in a full run, so the release could not be published at all. `waitFor` in `test/jarvis.test.js` measured a 4 s budget in wall clock while `node --test` ran 94 suites in parallel; the default is 20 s now. New bug noticed and not fixed: `waitFor` at `test/jarvis.test.js:1038` still passes an explicit 2 s for the detach-grace stop, which is 33x the 60 ms grace but is the same wall-clock trap under load. New idea noticed: the suite has no shared test helper module, so each file re-invents `waitFor` and this class of flake can come back elsewhere. Tests: 61/61 `test/jarvis.test.js`.

- [x] 2026-12-10 - **Browser-only capability check for the tools panel.** `detectBrowserCapabilities()` skips the `claude --version` probe (10 s timeout) that the panel never needed, shares one in-flight scan between concurrent requests, returns the full set when it is already cached, and stores its partial result separately so Claude Code routing is untouched. New idea noticed while testing: the Studio could refresh the panel once the full scan lands, so a row greyed out by a cold scan updates without a reload. Tests: three `Capability detection` cases in `test/executor.test.js` (no probe + `capabilities` stays `null`, one scan for three callers with `{ browserOnly: true }`, full cache preferred) and two in `test/jarvis.test.js` (browser-only method preferred, every tool listed when detection throws). Tests: 31/31 `test/executor.test.js`, 61/61 `test/jarvis.test.js`.

- [x] 2026-12-10 - **Cheap closed-panel badge refresh.** `loadAudit` asks for `limit=1` while `#auditModal` is hidden and updates only `auditTotal`; the open panel still loads 200 rows with filters and Load more. The browser test asserts a `limit=1` request while closed and `limit=200` after opening. Tests: 59/59 `test/jarvis.test.js`, 9/9 `test/jarvis-browser.test.js`.
- [x] 2026-12-10 - **Badge refresh for the other audit writes.** Clearing the per-tool allow list and a confirmed workspace widening now call `loadAudit()`; `state.sessionWorkingDir` tracks the conversation's server folder so only a real widening refreshes. Browser tests assert the closed-panel badge reads `1` after the widening and `3` after the clear. Tests: 59/59 `test/jarvis.test.js`, 9/9 `test/jarvis-browser.test.js`; full `npm test` 602 pass, 0 fail, 0 skipped.
- [x] 2026-12-10 - **Formula-safe audit CSV.** `csvCell` prefixes `=`, `+`, `-`, `@`, tab and carriage return with `'` before quoting, so a summary like `=HYPERLINK(...)` opens as text. The real-browser export test seeds that row on the oldest decision, exports CSV with only 200 of 250 rows loaded, captures the Blob and asserts the formula is neutralized. Tests: 59/59 `test/jarvis.test.js`, 9/9 `test/jarvis-browser.test.js`; full `npm test` 602 pass, 0 fail, 0 skipped.
- [x] 2026-12-10 - **Approval log export covers the whole filtered log.** `fetchAllAudit` pages `GET /jarvis/audit` at 500 rows until `matched`, reusing the panel's filters and deduplicating rows that shift between pages; `exportAudit` disables both buttons while it runs and toasts the count. The 250-row browser test exports with only 200 rows loaded and waits for `Exported 250 decisions as JSON.` Tests: 59/59 `test/jarvis.test.js`, 9/9 `test/jarvis-browser.test.js`; full `npm test` 602 pass, 0 fail, 0 skipped.
- [x] 2026-12-10 - **Approval log paging.** `readAudit` takes `offset` after the filters, `auditLog` clamps it, and `GET /jarvis/audit` accepts `offset=`. The panel's **Load more (N left)** button appends the next 200 rows, deduplicates an overlap caused by a new decision, and hides at the end; a request counter stops an older response from overwriting a newer view. Tests: store offset/filter/clamp cases, HTTP offset, and a real-browser 250-decision log that loads 200 then 50. Tests: 59/59 `test/jarvis.test.js`, 9/9 `test/jarvis-browser.test.js`; full `npm test` 602 pass, 0 fail, 0 skipped.
- [x] 2026-12-10 - **Approval log badge refresh.** `approval_auto` and `approval_result` now call `loadAudit()` even when the panel is closed, so the sidebar `auditCount` picks up the new whole-log total at once. The browser test makes one manual and one automatic decision with the panel closed and waits for `2`. Tests: 58/58 `test/jarvis.test.js`, 8/8 `test/jarvis-browser.test.js`; full `npm test` 596 pass, 0 fail, 0 skipped.
- [x] 2026-12-10 - **Approval log counts and filters.** `readAudit` returns whole-log `total` plus `matched` (filtered before `limit`), and `GET /jarvis/audit` passes both. The panel says "Showing X of Y decisions" and the sidebar badge keeps the whole-log count. The Approved/Denied radios now map to `true`/`false` instead of sending `approved=approved` / `denied`, so the filter works. Tests: store-level counts before the limit, HTTP response fields, and a real-browser label plus Approved/Denied filters (Denied empties the page while the badge stays put). Tests: 58/58 `test/jarvis.test.js`, 8/8 `test/jarvis-browser.test.js`; full `npm test` 591 pass, 0 fail, 3 skipped (594 tests).
- [x] 2026-12-10 — **Approval countdown on the card.** `requestApproval` adds `expiresAt` from `approvalTimeoutMs` to the `approval_request` event, and `status()` reports the timeout so a reloaded page uses the real remaining time. The card shows `Expires in m:ss`, ticks once a second, turns red at zero, and removes the line when the decision arrives. Tests: event deadline + status field, and a real-browser tick/disappear check. Tests: 57/57 `test/jarvis.test.js`, 8/8 `test/jarvis-browser.test.js`; full `npm test` 590 pass, 0 fail, 3 skipped (593 tests).
- [x] 2026-12-10 — **Tool availability in the sidebar.** `JarvisService.tools(capabilities)` now carries `available` and `unavailableReason` from `lib/tool-registry.js`; `toolsWithCapabilities()` awaits the executor's cached `detectCapabilities()` and `GET /jarvis/tools` awaits it. The **Danavam tools** panel greys unavailable rows, replaces the category with `unavailable`, and puts the reason in the tooltip and a screen-reader span. Detection failure leaves the list usable. Tests: availability flags and one detection call, the HTTP route with stubbed capabilities, and a real-browser `browser.navigate` (greyed) vs `system.exec` (normal) check. Tests: 56/56 `test/jarvis.test.js`, 8/8 `test/jarvis-browser.test.js`; full `npm test` 589 pass, 0 fail, 3 skipped (592 tests).
- [x] 2026-12-10 — **Session index for the list and Usage panels.** `lib/jarvis-store.js` keeps `sessions/index.json` (version 1) with one summary per conversation (title, dates, working folder, usage and the per-day map) plus a size/mtime stamp per file. `saveSession` updates it; `listSessions` serves it only when every stamp and id still matches, otherwise it rebuilds once from the folder; `deleteSession` drops it. `JarvisService.usage()` gets the speed-up unchanged. Test: a second list reads zero session files, and an external edit, a deleted file and a corrupt index each rebuild correctly. Tests: 55/55 `test/jarvis.test.js`, 8/8 `test/jarvis-browser.test.js`; full `npm test` 588 pass, 0 fail, 3 skipped (591 tests).
- [x] 2026-12-10 — **Production pass: the rest of the backlog plus eleven real bugs.**
  Features: per-tool approvals (**Always allow `<tool>`**, `session.autoApproveTools`,
  `POST /jarvis/approvals/clear`, never for deletes); an `approval` word saved on each
  tool entry and shown as a card badge, live and after a reload; `usage({ days })` and
  `GET /jarvis/usage?days=N` behind a **7d / 30d** toggle; a context meter plus
  `POST /jarvis/compact`; structured `attachments` with composer chips and a
  name-and-size transcript entry; a replay buffer and 120 s grace period so a reloaded
  page rejoins a running turn (`GET /jarvis/events`); and a persistent wide-workspace
  header chip. Bugs: unawaited memory tool actions (answered `{}`, a rejection killed
  the process), `ensureSession` losing a saved conversation's history after a restart,
  rename sending `[object Object]`, `toggleSidebar` throwing at ≤920px, an "undefined"
  model dropdown and missing tool category/risk, a missing `version`, an approval badge
  that never cleared, a duplicate `auditCount` id, a focus trap that never ran, an
  uncapped word-by-word reveal, `PATCH` skipping the JSON check, an unbounded
  `audit.jsonl`, and imported facts losing their date. Documentation is now enforced by
  `npm run check:docs`. Tests: 53/53 `test/jarvis.test.js`, 8/8 `test/jarvis-browser.test.js`.
- [x] 2026-12-10 — Tool arguments in transcripts: tool entries now keep a bounded, redacted `inputJson` (2,000 characters, `… [truncated]` marker) and `renderTranscript` gives it to `addToolCard`. A reopened conversation shows the Arguments pane and its Copy button again; empty arguments store nothing, secrets are masked before disk, and old sessions still render. Tests: 33/33 Jarvis and 4/4 real-browser tests pass; full `npm test` 556 pass, 0 fail, 3 skipped (559 tests).
- [x] 2026-12-09 — Workspace widening gate: `POST /jarvis/session` and `/jarvis/chat` refuse a folder outside the Studio default with `428 workspace_widening` unless it is explicitly confirmed; a confirmed change is audited with `tool: "workspace"` / `decidedBy: "ui"`. Subfolders of the default need no prompt, the chat check runs before SSE, and the UI asks once per page load, reverts on decline, and trusts an already-wider saved conversation. Tests: 32/32 Jarvis and 4/4 real-browser tests pass; full `npm test` 555 pass, 0 fail, 3 skipped (558 tests).
- [x] 2026-12-09 — Usage trend: `JarvisService.usage()` returns a 7-entry `days` array (oldest first, ending today) summed from each session's per-day map, and the Usage panel draws a **Last 7 days** bar list with weekday/`Today` labels and K/M values. Legacy sessions without a day map still use the "updated today" rule; no new endpoint or dependency. Tests: 29/29 Jarvis and 3/3 browser tests pass; full `npm test` 533 pass, 0 fail, 3 skipped (536 tests).
- [x] 2026-12-09 — Tool card polish: finished cards show the measured duration (`done · 240 ms`), the Arguments and Result panes have Copy buttons with a toast, reloaded cards show `entry.ms`, and output remains escaped and collapsed. The browser test stubs the clipboard, opens both panes, copies the result and checks the clipboard text and toast. 29/29 Jarvis + 3/3 browser tests pass; full `npm test` 533 pass, 0 fail, 3 skipped (536 tests).
- [x] 2026-12-09 — Per-day usage: `usage()` counted a session's whole lifetime usage whenever it was touched today, so continuing an old chat inflated today's totals. Each session now keeps `usage.days[YYYY-MM-DD]` (60-day cap), `bumpUsage` records every model call, tool call and turn, and today sums only the current day. Legacy sessions without the map keep the old rule. Added tests for the day delta, an older conversation, and the fallback. 29/29 Jarvis + 3/3 browser tests pass; full `npm test` 533 pass, 0 fail, 3 skipped (536 tests).
- [x] 2026-12-09 — Restart-safe usage and rename: `usage()` now merges saved sessions from disk with live sessions, so today/all-time totals and the session count are complete after a restart; `renameSession` loads a saved conversation before updating it, so double-click rename works on any sidebar row; the Usage panel refreshes after each turn. Added a restart unit test and a browser assertion. 28/28 Jarvis + 3/3 browser tests pass; full `npm test` 532 pass, 0 fail, 3 skipped (535 tests).
- [x] 2026-12-09 — Attachment limits: fixed the 200 KB vs 32,000-character mismatch, exposed limits through `GET /jarvis/status`, rejected oversized files/messages with clear toasts and the disk-read path, and restored the draft on a rejected send. 27/27 Jarvis + 3/3 real-browser tests pass; full `npm test` 531 pass, 3 skipped, 0 fail.
- [x] 2026-12-09 — Real tools + restart-safe sessions: `JarvisService` now lazily creates a real `SmartExecutor` and wires normal approvals (ask once) and deletes (ask twice) to the UI; "Always allow" is ignored for deletes. Saved conversations reload from disk after a restart. The streamed final answer is replaced once, not duplicated. Added a real Chromium test and unit tests. 26/26 Jarvis + 2/2 browser tests pass; platform/CLI/center 85/85; full `npm test` 529 pass, 3 skipped, 0 fail.
- [x] 2026-12-09 — Structured logs: integrated `lib/logger.js` into `lib/jarvis-studio-server.js` and `lib/jarvis-agent.js` for server start/stop, chat start/end, tool calls, approval requests/decisions, and model responses. All logging uses `lib/redact.js` for automatic secret redaction. All 24 Jarvis tests pass.
- [x] 2026-12-09 — Usage panel: sidebar panel showing today's tokens/turns/tool calls, all-time totals, and session count. Added GET /jarvis/usage endpoint, usage method in JarvisService, and loadUsage in UI. All 24 Jarvis tests pass.
- [x] 2026-12-09 — CLI and env options: added `--workdir`, `--turns`, `--approval-timeout` to `danavam jarvis studio`; port validation rejects invalid ports; all options passed to JarvisService. All 24 Jarvis tests pass.
- [x] 2026-12-09 — Accessibility pass: focus trapping in modals with restoration on close, `role="alert"` and `aria-live="assertive"` on approval cards, `aria-live="assertive"` status announcer for tool/approval/status events, `prefers-reduced-motion` media query disabling all animations/transitions, `sr-only` status announcer, proper labels on all controls. All 24 Jarvis tests pass.
- [x] 2026-12-09 — Mobile layout: sidebar drawer with backdrop overlay, touch-friendly targets (44x44px min), responsive breakpoints at 920px/560px/390px, sidebar auto-closes on mobile after selecting session/quick command/suggestion/modal, composer and chat fully usable at 390x844. All 24 Jarvis tests pass.
- [x] 2026-12-09 — Voice resilience and controls: stop-speaking button next to mic button (appears when Jarvis speaks), push-to-talk visual indicator (Ctrl+Space shows cyan glow on mic), capped exponential backoff for network/audio-capture errors (max 30s), and clear "microphone blocked" hint with instructions. All 24 Jarvis tests pass.
- [x] 2026-12-09 — Session search and rename: search input in sidebar filters conversations by title in real-time. Double-click a session to rename it. PATCH /jarvis/session endpoint with title validation (max 200 chars). The list remains sorted newest-first by updatedAt. All 24 Jarvis tests pass.
- [x] 2026-12-09 — Memory tools: edit, search, export, import, and forgetAll actions
  for the jarvis.memory tool. UI includes search filter, sort dropdown, export/import
  buttons, and "Forget all" button with triple confirmation. The 300-fact cap remains
  enforced. All 24 Jarvis tests pass.
- [x] 2026-12-09 — Stream the final answer: simulated streaming for final answers
  (no tool calls). The agent emits 'delta' events for each token/word, which the
  UI appends to the last assistant message. Tool calls use non-streaming mode.
  All 24 Jarvis tests pass.
- [x] 2026-12-09 — Jarvis Studio stabilization: fixed session ID generation,
  added missing utility functions (friendlyError, summarizeToolResult, safeStringify,
  oneLine), fixed listModels to return proper model IDs, fixed status endpoint
  to return workingDir and models array, fixed session persistence to disk.
  All 24 Jarvis tests pass.
- [x] 2026-12-09 — Pending approval badge: badge on status pill with pop-in
  animation, tab title shows count in parentheses, clears on approval decision
  or session change. 24/24 Jarvis tests pass.
- [x] 2026-12-09 — Approval log filters and export: filter by approved/denied
  and auto-approved/manual, total count displayed, export buttons for JSON and
  CSV. Tests cover all filter combinations and total field; 24/24 Jarvis tests
  pass.
- [x] 2026-12-09 — "Always allow" approvals: Allow once / Always allow / Deny,
  focus + Esc, session auto-approve through `POST /jarvis/approve`, warning
  note. Safety: deletes still ask twice and destructive commands stay blocked.
  Tests: 23/23 Jarvis tests pass.
- [x] 2026-12-09 — Approval audit viewer: `GET /jarvis/audit?limit=N` (newest
  first, 1–500), sidebar **Approval log** with time, tool, summary, status and
  `decidedBy`, auto-approved rows marked, refresh on approval events. Tests:
  newest-first order, redaction and limit; 21/21 Jarvis tests pass.
- [x] 2026-12-09 — Initial Jarvis Studio: voice + chat, free-model waterfall,
  27 tools, approvals, memory, sessions, audit, 20 passing tests, real-browser
  smoke test, docs and Windows launchers.
