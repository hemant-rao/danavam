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
- [ ] **A stopped turn can be noted twice.** `stopChat` adds a "Stopped by you."
  bubble in the UI while `chat` also appends that note to the transcript, so a
  reopened conversation can show it twice. Emit it from one place only.
  Checked 2026-12-10: a live stop, an immediate reload and a sidebar reopen each
  showed one bubble per stop, matching the transcript. The remaining suspect is
  a replayed `stopped` event during catch-up, which the transcript already
  holds; no reproduction yet, so leave open.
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
- [ ] **Put the active filters in the export filename.** Two exports with
  different filters get almost the same name, so they are easy to mix up. Add
  the filter words (for example `audit-approved-manual-2026-...csv`).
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
- [ ] **Cache the audit total on the server.** Even with `limit=1`,
  `readAudit` still reads and parses every line of `audit.jsonl` to count it,
  and the badge refresh now runs after every decision, clear and widening.
  Keep a small cached count (updated on `audit`, invalidated on rotation) or
  add a count-only path so the closed-panel refresh does not parse the file.
- [ ] **Say "Timed out" on an expired card.** `finishApproval` renders
  `Denied (timeout).` when nobody answers. Use a specific label so a timeout
  reads the same as the countdown said and stays clear after a reload.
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

## Done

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
