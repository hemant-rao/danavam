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

- [x] 2026-12-19 — **A spoken request can now build a whole project.** `jarvis.code`
  gives Claude Code the brief and the working folder, asks once, and reports back;
  `claude danavam` work no longer needs a terminal. Result: 7 new tests in
  `test/jarvis.test.js` cover the modes, the approval, the missing proxy, the
  restart of a lost Claude conversation and a stop.
- [x] 2026-12-19 — **The voice starts a second after the model, not a minute.**
  The answer is cut into sentences and each one is spoken while the next one's
  audio is already being fetched (`sentenceCut`, `state.stream`). The text is
  cleaned first, so markdown, paths, `--flags`, table pipes and emoji are no
  longer read out loud.
- [x] 2026-12-19 — **"Edge voice unavailable" and then silence is fixed.** The real
  cause was Chrome refusing all sound before the window is clicked, which an
  always-listening window never is: `unlockAudio`, the speaker button and
  `renderVoiceStatus` now handle it, the browser fallback itself was repaired
  (late voice list, dropped request, 15-second cut-off), and the reason is always
  named. `POST /jarvis/tts` retries one failed synthesis.
- [x] 2026-12-19 — **Jarvis asks what to call you, once.** Kept in
  `~/.danavam/jarvis/profile.json`, answered in the page without a model call,
  and used by the system prompt and the spoken confirmations.
- [x] 2026-12-19 — **The voice no longer waits for a full stop when the model pauses.** Done 2026-12-19: after 2.5 s with no new text `speakStreamPush` calls `flushPausedSpeech` and speaks the buffered partial sentence (unless it is under 20 readable characters or inside an open code block), leaving the rest for the next chunk; see the Done entry below.
- [x] 2026-12-19 — **`jarvis.code` can now answer Claude Code's own permission
  prompts, so `default` mode works by voice.** New `ask` mode maps to Claude
  Code's `default`; `lib/claude-chat.js` bridges each `can_use_tool` control
  request to `onPermissionRequest` (allow with `updatedInput` and `toolUseID`,
  deny on a refusal or failure, error reply for unknown controls), and
  `lib/jarvis-agent.js` turns each one into a `jarvis.code.<tool>` approval
  card that uses the existing voice, per-tool and audited auto-approve paths.
  Done 2026-12-19: see the Done entry below.
- [x] 2026-12-19 — **Jarvis chat SSE streams end with exactly one `done` event.** Done 2026-12-19: `streamChat` tracks `doneSent` and adds its own `done` only if `JarvisService.chat` throws before emitting one; see the Done entry below.
- [x] 2026-12-19 — **Verified the voice work on a real machine and made it
  visible in the README.** Full `npm test` 769/770 (the one skip is the
  macOS/Linux-only `claude danavam` test on `win32`), `danavam doctor` green,
  `danavam selftest` 44/0/1 with a throwaway HOME, and a live Studio on port
  8099: Edge's real voice list, a real Hindi MP3 from `POST /jarvis/tts`, and a
  streamed Hindi answer from `nvidia/nemotron-3-ultra-550b-a55b`. README gained
  a "New since 1.3.0 (unreleased)" table and `danavam jarvis studio --listen`
  in Quick start. Noted while testing, not bugs: the chat body field is `text`
  (not `message`) and a turn legitimately ends with **two** `done` events
  (`lib/jarvis-agent.js:1017` and `streamChat`'s `finally`); the page ignores
  the second. Worth fixing one day: send `done` once, so a future client
  cannot double-count a turn.
- [x] 2026-12-19 — **A long-running Studio now says which build it is running and warns when edited code is not loaded.** The startup banner prints `Build: YYYY-MM-DD HH:mm (file)` and the sidebar version tooltip shows the time; `GET /health` and `GET /jarvis/status` return `build` (`startedAt`, `time`, `file`, `restartRequired`, `changed` server files, newest `ui` asset). Editing a server module (`lib/jarvis-*.js`, `lib/claude-chat.js`, `lib/edge-tts.js`) shows a restart banner naming the file; editing a page asset (`lib/center-ui/jarvis-studio.*`) shows **Reload page**, and the notice clears by itself after the reload. Done 2026-12-19: `studioModuleFiles`/`studioUiFiles`/`LOADED_BUILD`/`buildInfo`/`formatBuildLabel` in `lib/jarvis-studio-server.js`, `#codeBanner` + `#codeReloadBtn` in `lib/center-ui/jarvis-studio.*`, banner lines in both startup paths; tests in `test/jarvis.test.js` and `test/jarvis-browser.test.js`. Result: the server scans a fixture `sourceRoot` in tests, so edits are proven without touching real files, and the real-Chromium test checks both the reload and restart notices. Noticed while working, not fixed: shared modules the Studio requires but does not own (`lib/llm.js`, `lib/agent-loop.js`, `lib/free-models.js`, `lib/tool-registry.js`, `lib/approvals.js`, `proxy/smart-executor.js`) are not in the watched list, so editing one still needs an unannounced restart; fixed by the next entry.
- [x] 2026-12-19 — **The stale-code warning now covers the shared modules the Studio loads.** `requiredStudioModules` walks the server's loaded module tree at startup and `studioModuleFiles` adds every `lib/` and `proxy/` source module in it, so editing `lib/llm.js`, `lib/agent-loop.js`, `lib/free-models.js`, `lib/tool-registry.js`, `lib/approvals.js`, `proxy/smart-executor.js` or the desktop bridge now raises `build.restartRequired` and names the file in the page banner. Unrelated modules are not watched. Done 2026-12-19: fixture test `watches shared modules in the Studio require graph and ignores unrelated ones` in `test/jarvis.test.js` proves shared edits are reported and an unrelated `lib/command-center.js` edit is ignored; README, CHANGELOG and AI-READING-MAP updated. Result: the watch list follows the real require graph, so a future shared dependency is covered when the server loads it, without editing a hand-kept list.
- [x] 2026-12-19 — **A shared module first loaded after startup is now watched without a false alarm.** The watch list used to be captured once when the studio loaded, so a module first required lazily (for example `lib/desktop/session.js` on the first desktop task) was never watched and edits to it still needed an unannounced restart. `requiredStudioModules()` is now re-walked on every build check, and `adoptLoadedModules` records a newly loaded module's current mtime in the snapshot without reporting that first use as an edit; later edits set `build.restartRequired` and name the file in the page banner. Done 2026-12-19: fixture test `watches a shared module first loaded after startup and adopts its mtime` in `test/jarvis.test.js` loads the real lazy `lib/desktop/session.js` require path and proves first use is clean and a later edit is reported. Result: the watch list now follows the require graph as the Studio uses it, so lazily loaded shared modules need no hand-kept entry. Files: `lib/jarvis-studio-server.js`, `test/jarvis.test.js`, `README.md`, `CHANGELOG.md`, `MEMORY.md`, `docs/AI-READING-MAP.md`.
- [x] 2026-12-19 — **A lazy module's mtime is now recorded when Node loads it, closing the adoption window.** The watcher used to adopt a module first loaded after startup at the next `/health` or `/jarvis/status` check, so an edit made after it loaded but before that check was missed. `lib/jarvis-studio-server.js` installs a narrow `Module._load` hook that records the mtime of project `lib/`/`proxy/` source modules just before Node loads them (`LOADED_MODULE_MTIMES`, `recordLoadedModule`), and `adoptLoadedModules` adopts that load-time mtime instead of the disk mtime at check time; source stamps use `stat.mtime.getTime()` so milliseconds survive a `utimesSync` round-trip. Done 2026-12-19: new fixture test `records a lazy module mtime at load time, so an edit before the next health check is still reported` in `test/jarvis.test.js` lazily loads `proxy/delete-confirm.js` through `SmartExecutor` and edits the fixture before any health check; the existing `lib/desktop/session.js` lazy test starts its fixture at the real file's mtime. Result: first use stays clean and an edit at any time after load raises `build.restartRequired` and names the file in the page banner. Files: `lib/jarvis-studio-server.js`, `test/jarvis.test.js`, `README.md`, `CHANGELOG.md`, `MEMORY.md`, `docs/AI-READING-MAP.md`.
- [x] 2026-12-19 — **Load-time mtimes are now keyed by resolved filename per build root, so fixture `sourceRoot` tests no longer copy the real lazy file's mtime.** `LOADED_MODULE_MTIMES` in `lib/jarvis-studio-server.js` is keyed by resolved absolute filename instead of project-relative path; `createJarvisServer({ sourceRoot })` registers a fixture root with `retainBuildRoot` until the server closes (`FIXTURE_BUILD_ROOTS`), and the `Module._load` hook records each open root's copy mtime at the moment Node loads a module. `adoptLoadedModules` looks up the build root's resolved filename, falling back to its disk stat. Done 2026-12-19: `test/jarvis.test.js` gives fixtures arbitrary mtimes — the lazy-session test runs two fixture roots at different mtimes and proves each adopts its own and an edit flags only that root, and the load-time window test no longer matches the real `proxy/delete-confirm.js` mtime. Result: fixture tests are independent of real file mtimes and per-root records cannot collide. Files: `lib/jarvis-studio-server.js`, `test/jarvis.test.js`, `README.md`, `CHANGELOG.md`, `MEMORY.md`, `docs/AI-READING-MAP.md`.
- [x] 2026-12-19 — **Reloading a cleared module now updates its load-time mtime, and a cached `require` no longer risks clearing an edit warning.** `LOADED_MODULE_MTIMES` kept the first load of a resolved filename, so dropping a module from `require.cache` and loading its new code still left the old mtime in the snapshot and kept reporting `restartRequired`. The `Module._load` hook in `lib/jarvis-studio-server.js` now records a fresh mtime only on a cache miss (`freshLoad`), overwrites the stored record on each load, and `adoptLoadedModules` updates an already-adopted snapshot entry when that record changes; a cache hit leaves the record alone so an edit on disk cannot be absorbed without Node reloading the file. Done 2026-12-19: `test/jarvis.test.js` re-requires the edited `proxy/delete-confirm.js` (still flagged), clears its cache entry and reloads it (clean), then edits it once more (flagged). Result: hot-reloading a module updating its required file no longer leaves a permanent stale-code warning. Files: `lib/jarvis-studio-server.js`, `test/jarvis.test.js`, `README.md`, `CHANGELOG.md`, `MEMORY.md`, `docs/AI-READING-MAP.md`.
- [x] Prune `LOADED_MODULE_MTIMES` entries under a fixture root when the last server for that root closes; today `retainBuildRoot` only releases `FIXTURE_BUILD_ROOTS`, so a long-lived process that creates many fixture servers keeps their recorded mtimes. Done 2026-12-19: `lib/jarvis-studio-server.js` adds `pruneLoadedModules`, called by the `retainBuildRoot` release function only when the fixture root's server count reaches zero; it removes entries under that root while keeping entries watched by the project root or another open fixture root (including nested ones), and `_internal` exposes snapshot readers used by the new `test/jarvis.test.js` test. Result: closing the last server for a fixture `sourceRoot` frees its recorded load-time mtimes; `test/jarvis.test.js` covers two servers on one root, a nested open root and the project copy, and all 138/138 `test/jarvis.test.js` tests pass (full `npm test` 809 tests, 799 pass, 0 fail, 10 skipped).
- [x] Reusing a closed fixture `sourceRoot`: after its load-time records are pruned, a module still in `require.cache` falls back to the current disk mtime in `adoptLoadedModules`, so an edit made while the fixture root was closed could be adopted instead of flagged. Done 2026-12-20: `lib/jarvis-studio-server.js` keeps pruned load-time mtimes in a bounded 16-root `CLOSED_FIXTURE_MTIMES` cache (`rememberClosedFixtureMtimes`), restores them on the first reopen in `retainBuildRoot` (`restoreClosedFixtureMtimes`) without overwriting newer live records, and leaves a module still in `require.cache` compared against its original load-time mtime. Result: an unchanged reopen stays clean, an edit made while the root was closed is flagged across repeated reopens, and a cache-cleared reload while open adopts the fresh mtime; new test in `test/jarvis.test.js`, `test/jarvis.test.js` 139/139, `test/docs.test.js` 6/6, full `npm test` 810 tests / 800 pass / 0 fail / 10 skipped, docs gate passed (18 routes, 100 files), `git diff --check` clean. The cache is capped at 16 roots, so a root closed longer ago than that still falls back to the disk mtime on reopen (recorded under Noticed, not fixed).
- [x] **A desktop task's approval card now names the Freefall provider and decider before the user allows it.** A `desktop.task` prompt can send the screen to whichever configured vision model Freefall uses, but the card only showed the task summary. `lib/desktop/index.js` adds `providerInfo()` (bridge `info` read with a 5 s timeout, never throws); `proxy/smart-executor.js` adds `_desktopApprovalDetails(params)` (cleaned and capped explicit `provider`/`decider` win over the configured pair, missing halves filled from the adapter, cached per call in `_desktopApprovalMeta`) and merges `desktopProvider`/`desktopDecider` into the start approval and every mid-task `_requestDesktopConfirm`; `lib/center-ui/jarvis-studio.js` adds `desktopApprovalSummary(event)` and renders an escaped `Freefall: provider ...; decider ...` line in `addApprovalCard`, styled in `lib/center-ui/jarvis-studio.css`. Done 2026-12-20: tests in `test/freefall.test.js` (override/configured fallback, one lookup per call, live bridge read), `test/jarvis.test.js` (approval event fields, summary helper) and `test/jarvis-browser.test.js` (real card shows the line before Allow); 52/52 `test/freefall.test.js`, 141/141 `test/jarvis.test.js`, 35/35 `test/executor.test.js`, 33/33 `test/jarvis-browser.test.js`, 6/6 `test/docs.test.js`, full `npm test` 817 tests / 807 pass / 0 fail / 10 skipped, docs gate passed (18 routes, 100 files), `git diff --check` clean. Result: a Jarvis user sees which model will receive the screen before approving a desktop task, including mid-task confirmations; the Command Center Desktop tab's cards still show only the summary (recorded under Noticed).
- [x] **Command Center Desktop sessions now show the effective Freefall provider and decider on session summaries, the session list and the header, not only on waiting approval cards.** `desktopSummary()` in `lib/command-center.js` returns `provider`/`decider` (filled by the session `ready` event, explicit start options or the non-blocking once-per-session `providerInfo()` lookup), so `/api/desktop/status`, `POST /api/desktop/tasks` and `GET /api/desktop/sessions/:id` carry the pair before, during and after approvals. `lib/center-ui/app.js` adds `desktopPairNote(provider, decider)` (with `desktopApprovalNote` wrapping it for approval fields), appends the escaped `Freefall: provider ...; decider ...` line to the selected session's `#desktopMeta` header, renders it under each session in the list and includes both fields in the list re-render signature; `lib/center-ui/app.css` wraps long pair text. Done 2026-12-20: tests in `test/center.test.js` check the summary fields before any approval, the status list, configured-pair fallback, cleaned/redacted summary values and the real-Chromium header/list text. Result: checking which model an approved or running dashboard session uses no longer needs a pending card or Freefall's config; 21/21 `test/center.test.js`, 141/141 `test/jarvis.test.js`, 6/6 `test/docs.test.js`, docs gate passed (18 routes, 100 files), `git diff --check` clean; full `npm test` not run under the current machine load. Noticed: an `approval_request` step row written before a late configured-pair fill keeps no provider/decider while the pending card and summary update.
- [x] **The configured Freefall provider/decider pair is now cached, so repeated approval cards and Command Center sessions do not start a Python bridge each time.** `providerInfo()` in `lib/desktop/index.js` keys a process-level cache on everything Freefall's `load_config` reads: the content hashes of `~/.config/freefall/config.toml` and `./freefall.toml`, `FREEFALL_PROVIDER`/`FREEFALL_DECIDER`, the working directory and the selected install/version/python/bridge paths (`providerInfoKey`). Concurrent callers with the same key share one in-flight `runInfo` read, a failed or empty read is not cached so the next card retries, and `clearProviderInfoCache()` resets both (both exported through `_internal` for tests). `runBridge` accepts an `env` option so `providerInfo({ env, runInfo })` can be tested without spawning. Done 2026-12-20: tests in `test/freefall.test.js` cover cache reuse across calls, invalidation on a config edit and on `FREEFALL_PROVIDER`, one shared read for concurrent lookups and retry after a failed read. Result: a second `desktop.task` approval or a new Desktop panel session reuses the configured pair instead of paying another bridge start (up to the 5 s timeout); 54/54 `test/freefall.test.js`, 141/141 `test/jarvis.test.js`, 35/35 `test/executor.test.js`, 21/21 `test/center.test.js`, 6/6 `test/docs.test.js`, docs gate passed (18 routes, 100 files), `git diff --check` clean; full `npm test` not run under the current machine load. The first lookup after a config change can still wait up to 5 s (recorded under Noticed).
- [x] **Desktop `approval_request` event rows now learn the effective Freefall provider/decider when they arrive late or a `ready` event replaces start options.** `lib/command-center.js` only synced the pair onto pending approval entries and the session summary, so an `approval_request` event written before the configured-pair `providerInfo()` lookup resolved (or before a `ready` event) kept its old or missing `desktopProvider`/`desktopDecider`; replaying the event feed alone missed the model for that request. `applyPairToPending({ overwrite })` now fills pending entries and matching `approval_request` events together: a late lookup fills only missing halves, and the authoritative `ready` pair overwrites provisional start-option values (the `ready` handler calls it with `{ overwrite: true }`). Done 2026-12-20: `test/center.test.js` holds the fake `providerInfo()` open with a deferred promise to prove the event row starts empty and learns both halves when the lookup resolves, then starts a task with explicit options and proves a later `ready` event replaces the pair on the pending card, summary and event row. Result: the event feed and pending cards now tell the same model story after either late fill; 21/21 `test/center.test.js`, 141/141 `test/jarvis.test.js`, 6/6 `test/docs.test.js`, docs gate passed (18 routes, 100 files), `git diff --check` clean; full `npm test` not run under the current machine load. Noticed: `approval_decision` events still carry no provider/decider and must be joined to their request by `approvalId`.
- [x] **The first `desktop.task` approval after a Freefall config or environment change no longer spends 5 seconds waiting on display enumeration.** `providerInfo()` called the bridge's `info` operation, which imports the capture backend and calls `list_displays()`/`cursor_position()`; on Windows that took about 19 seconds, so the 5-second lookup timed out and the approval card got no provider/decider. `lib/desktop/bridge.py` adds a light `config` operation (`op_config`) that calls only Freefall's `load_config()` and returns `provider`/`decider` (same TOML, env and untrusted working-directory rules); `providerInfo()` in `lib/desktop/index.js` sends `{ op: 'config' }` through the same cache (`providerInfoKey`) and shared in-flight read, while `danavam freefall status`/doctor still use `info` for version, platform, displays and cursor. `test/freefall.test.js` now asserts the lookup sends `{ op: 'config' }`; the live bridge test reads the pair through the new op. Done 2026-12-20: the new op returned the configured pair in ~2.2 s here where `info` took ~18.8 s and the 5 s lookup timed out; 54/54 `test/freefall.test.js`, 141/141 `test/jarvis.test.js`, 35/35 `test/executor.test.js`, 6/6 `test/docs.test.js`, docs gate passed (18 routes, 100 files), `git diff --check` clean; full `npm test` not run. Result: the first approval card after a config change gets the configured pair promptly instead of waiting 5 s and showing none.
- [x] **A dashboard **Stop** refusal on a pending desktop approval is now recorded with `decidedBy: "stop"` instead of `"dashboard"`.** `POST /api/desktop/sessions/:id/stop` called `stopDesktopRecord(record, 'dashboard')`, so the `approval_decision` row (and the feed's `by dashboard` label) was identical to an explicit Refuse click. `lib/command-center.js` now passes `'stop'` from the stop route and defaults `stopDesktopRecord` to `'stop'`; explicit dashboard Approve/Refuse stays `"dashboard"`, `stopAll` (Ctrl+C) stays `"shutdown"`, and session end stays `"session"`. Done 2026-12-20: `test/center.test.js`'s stop case asserts `decidedBy === 'stop'` with the stop reason, while the dashboard approval cases still assert `"dashboard"`; the step feed shows `by stop` through `desktopDecisionBy`. Result: the audit feed and API distinguish a Stop from an approval click; 21/21 `test/center.test.js`, 141/141 `test/jarvis.test.js`, 6/6 `test/docs.test.js`, docs gate passed (18 routes, 100 files), `git diff --check` clean; full `npm test` not run. Noticed: a matched session-reported refusal is still always labelled `'timeout'` (`approved ? 'handler' : 'timeout'`) even if Freefall's reason were another kind of refusal.
- [x] **The Desktop step feed now shows who decided each approval (`by dashboard`, `by handler`, `by timeout`, `by session`, `by stop`, `by shutdown`).** `approval_decision` rows rendered only `Approved:`/`Refused:` text, so `decidedBy` stayed API-only. `lib/center-ui/app.js` adds `desktopDecisionBy(decidedBy)` returning `by <value>` (trimmed, capped at 40 characters), renders it in a `.by` span beside the pair note inside a right-aligned `.meta` wrapper via `renderDesktopDetail`, and includes `decidedBy` in `stepsSig`; `lib/center-ui/app.css` styles `.meta` and the non-wrapping `.by` while keeping `.pair` right-aligned. Done 2026-12-20: the real-Chromium Desktop test in `test/center.test.js` asserts the decision row's `.by` is `by dashboard`, request rows have no `.by`, and the late-pair task's decision row shows `by dashboard`. Result: provenance is visible in the panel as well as the API; 21/21 `test/center.test.js`, 141/141 `test/jarvis.test.js`, 6/6 `test/docs.test.js`, docs gate passed (18 routes, 100 files), `git diff --check` clean; a first full-suite pass hit env-only temp-folder failures that passed standalone and on re-run; full `npm test` not run. Noticed: a dashboard **Stop** refusal is recorded as `decidedBy: 'dashboard'`, the same label as an explicit approval decision; a `stop` value would separate them in the feed.
- [x] **The Desktop step feed now shows the Freefall provider/decider on each approval request and decision row, and updates those rows when the pair arrives late.** `lib/center-ui/app.js` (`renderDesktopDetail`) appends an escaped `Freefall: provider ...; decider ...` span (`.pair`) to every event row that carries `desktopProvider`/`desktopDecider` using `desktopPairNote`, and includes both fields in `stepsSig` so a late configured-pair fill (which adds no event) re-renders the rows; `lib/center-ui/app.css` right-aligns the muted note. Done 2026-12-20: the real-Chromium test in `test/center.test.js` asserts the pair on the first task's request and decision rows, then runs a `late pair task` whose `providerInfo()` is held open: the feed row starts without `Freefall:`, the test resolves the pair, and the same row shows the pair with no new event before approving and checking the decision row. Result: the audit trail is visible in the panel as well as the API; 21/21 `test/center.test.js`, 141/141 `test/jarvis.test.js`, 6/6 `test/docs.test.js`, docs gate passed (18 routes, 100 files), `git diff --check` clean; full `npm test` not run under the current machine load. Noticed: the feed's decision rows still do not show `decidedBy` (dashboard / handler / timeout / stop), so provenance is API-only.
- [x] **Desktop `approval_decision` events now carry the effective Freefall provider/decider, and a late pair fill or `ready` event updates them too.** `desktopDecisionPair(record, entry)` in `lib/command-center.js` attaches the pair to every decision row: dashboard decisions, session-reported `approval` events (matched or not), timeout/handler decisions and stop/end/shutdown refusals (`denyPendingDesktop`). `applyPairToPending({ overwrite })` now fills matching `approval_decision` rows as well as `approval_request` rows, so a refusal written before the deferred configured-pair lookup resolved, or under provisional start options later replaced by `ready`, ends up with the same pair as the pending card and summary. Done 2026-12-20: `test/center.test.js` checks the pair on dashboard, timeout and unmatched session decision rows and holds `providerInfo()` open to prove an early decision row starts empty and learns both halves, with the ready-overwrite case asserting the brain pair on the decision row. Result: the decision audit feed is self-contained without joining on `approvalId`; 21/21 `test/center.test.js`, 141/141 `test/jarvis.test.js`, 6/6 `test/docs.test.js`, docs gate passed (18 routes, 100 files), `git diff --check` clean; full `npm test` not run under the current machine load. Noticed: the Desktop step feed renders only `event.text`, so the pair on decision rows is visible through the API, not yet in the feed.
- [x] **A provider pause in the middle of a word no longer splits that word into two spoken chunks.** `pausedSpeechCut` in `lib/center-ui/jarvis-studio.js` returned the whole buffer after 2.5 s without new text, so `"mach"` and `"ine"` went to the voice as separate chunks. It now cuts back to the last whitespace before the final token when the buffer ends in a word (`[\p{L}\p{N}\p{M}_]$`) and the readable text before that space still reaches `SPEECH_PARTIAL_MIN`; the unfinished word stays in the buffer and joins the next chunk. A buffer ending in punctuation, trailing whitespace, or one long unbroken word is still spoken whole, and tiny fragments and open code blocks still wait. Done 2026-12-20: unit test in `test/jarvis.test.js` covers the mid-word cut-back, remainder, complete short sentence, trailing space and a long single word; `test/jarvis-browser.test.js` pauses inside `machine` and checks the first chunk has no `mach` and the second says `machine` whole. Result: a paused word is spoken once and whole instead of being clipped across two chunks; 141/141 `test/jarvis.test.js`, 33/33 `test/jarvis-browser.test.js`, 6/6 `test/docs.test.js`, docs gate passed (18 routes, 100 files), `git diff --check` clean; full `npm test` was attempted but two unrelated browser tests timed out under load, both passed standalone and the browser suite alone passed 33/33 (details in `MEMORY.md`). The deferred-word tradeoff and the matching `sentenceCut` edge are recorded under Noticed.

### Freefall full desktop automation (plan of 2026-12-18)

The desktop add-on works, but Danavam drives Freefall's weakest door
(`freefall run --live`): full-screen capture, pixel guessing, confirmations
that dead-end on an ignored stdin, and no live progress. Freefall's real
automation path is `freefall serve` (the v1 brain on
`ws://127.0.0.1:8765/v1/session`) plus an OS client (`clients/windows`), which
carries the accessibility element table, app-scoped capture, background mode
and a `confirm.request` / `confirm.reply` round-trip.

- [x] **Phase 0 - the integration cannot be deleted any more.** Moved the
  adapter and bridge from the untracked Freefall checkout into
  `lib/desktop/index.js` and `lib/desktop/bridge.py`, added `freefallHome()`,
  `lib/desktop/install.js` and `danavam freefall install`, and extended
  `scripts/check-docs.js` to scan `lib/desktop`. Done 2026-12-18: desktop code
  now ships with npm (85 files in the package include all three), a Freefall
  re-clone no longer destroys it, and 24/24 `test/freefall.test.js` pass.
- [x] **Phase 1a - join the v1 session (the core work).** Done 2026-12-18:
  `lib/desktop/session.js` takes a free loopback port, spawns `freefall serve`
  plus a persistent `bridge.py --serve`, proves ownership both ways with HMAC,
  pumps frames, runs `computer.commands` through the bridge, turns
  `confirm.request` into a real `desktop-control` approval and answers
  `confirm.reply`, and streams `task.updated` / `say` / safety events. New
  `mode` (dry-run | drive | guide), `path` reported in results and `taskPath`
  in `desktop.status`, `freefall run` kept as a fallback
  (`DANAVAM_FREEFALL_SESSION=0`). Verified end to end against the real brain
  with `provider: fake:demo`.
- [ ] **Phase 1b - app scoping and element tables (what makes it reliable).**
  Freefall's Private mode (`target_app`, `capture: "app"`) and `ax.elements`
  are promises about the client: these pixels are one app's windows, this
  input reaches only that app's process, this table was read from that app
  alone. Danavam's bridge captures a whole display (Freefall's Python capture
  backends are display-level) and injects globally through SendInput, and
  reads no accessibility tree, so `session.js` declares neither and refuses
  `app` and `mode: "background"` instead of claiming them. Making them real
  needs window-scoped capture plus UI Automation in `lib/desktop/bridge.py`
  (Windows: `comtypes`/IUIAutomation, as `clients/windows/src/uia.rs` does),
  or driving Freefall's own Rust client. Until then the agent works from
  pixels and guesses coordinates: this is the single biggest remaining
  reliability gap, and `press #12` / `type #7 "x"` is what closes it.
- [x] **Phase 2a - live progress and a model that can see.** Done 2026-12-18:
  `danavam freefall task` prints each step as it happens (`--mode`, `--guide`,
  `--quiet`, terminal confirmations, Ctrl+C stops), and `lib/jarvis-agent.js`
  (`showImageTo`) hands the screenshot to a vision-capable model as an
  `image_url` part instead of always stripping it.
- [x] **Phase 2b - a Desktop panel in Command Center.** Live frame, step feed,
  pending approvals with Approve/Refuse, Stop button, running sessions.
  Done 2026-12-19: `lib/command-center.js` keeps in-memory desktop sessions
  (max 30) with `/api/desktop/status`, `POST /api/desktop/tasks`,
  `GET /api/desktop/sessions/:id`, `.../frame` (JPEG/PNG/WebP, 16 MiB, 700 ms
  cache), `.../approvals/:aid` (`decidedBy: "dashboard"`, first decision wins,
  echoes deduped) and `.../stop` (pending approvals refused; Ctrl+C stops all).
  Tasks default to dry-run and drive needs `confirmDrive: true`. The new
  **Desktop** tab in `lib/center-ui/{index.html,app.js,app.css}` starts tasks,
  shows the live frame as a blob URL, steps, approval cards with two-step
  Approve/Refuse, Stop and the session list. Result: a desktop task can now be
  started, watched and approved from the Command Center; `test/center.test.js`
  19/19 (4 new API/shutdown tests with a fake adapter + 1 Chromium UI test).
  Full `npm test`: 808 tests, 798 pass, 0 fail, 10 skipped (expected).
- [x] **Desktop tab pending-approval badge.** Done 2026-12-20:
  `GET /api/health` returns `desktopPendingApprovals` (total waiting across
  in-memory desktop sessions), `#desktopApprovalCount` sits on the Desktop tab,
  and `renderDesktopApprovalBadge` updates it from every health poll and
  `loadDesktop`, so a waiting desktop approval shows a red count while you are
  on another tab and clears when decided, stopped or finished. Result:
  `test/center.test.js` 19/19 passes, including the health-count assertions and
  a real-Chromium test that switches to Tasks while an approval waits, sees the
  badge, then approves and sees it hide.
- [x] **Desktop panel live-frame polls reuse the running session's frame stream.** Done 2026-12-20: `GET /api/desktop/sessions/:id/frame` no longer starts a fresh `desktop.observe` bridge process on every cache miss. `DesktopSession._sendFrame` keeps the newest JPEG (`latestFrame()`, cleared on stop) and `lib/desktop/index.js` exposes `latestFrame(sessionId)` over `runningSessions`; the route uses that frame when it is at most 5 s old and valid, keeps its 700 ms response cache, and still falls back to one-shot `desktop.observe` when no fresh session frame exists. Result: `test/center.test.js` proves the session frame serves without `desktop.observe`, stays cached, and a stale frame falls back to one capture; `test/freefall.test.js` checks frame retention/clearing, the newest-frame lookup and a live scripted task exposing its frame. Result: `test/center.test.js` + `test/freefall.test.js` + `test/jarvis.test.js` 209/209, `test/docs.test.js` 6/6, full `npm test` 813 tests / 803 pass / 0 fail / 10 skipped, docs gate passed (18 routes, 100 files).
- [x] **Desktop panel history: finished sessions now survive a Command Center restart.** Done 2026-12-20: `persistDesktopHistory()` in `lib/command-center.js` writes the last 20 finished sessions (`completed`/`failed`/`stopped`, summary plus their last 100 steps) atomically to `~/.danavam/desktop-sessions.json` (`paths.desktopSessionsFile`) whenever a session finishes or older history is pruned, and `loadDesktopHistory()` reloads them when `createCenterApp` starts, so the session list, result summary and step feed are still there after a restart. Running sessions are never written; loaded rows are treated as untrusted file input restricted to `dc_...` ids and terminal statuses and re-cleaned/redacted (`cleanHistoryEvent`). `test/center.test.js` covers persistence, running-session exclusion, a hand-edited file and read-only history routes. Result: center.test.js 22/22, jarvis.test.js 141/141, docs.test.js 6/6, docs gate passed (18 routes, 100 files), `git diff --check` clean; full `npm test` not run. Remaining: this is bounded panel history, not Phase 3b's task-store journal, resume and frame artifacts.
- [x] **Phase 3a - scheduled desktop tasks.** Done 2026-12-18:
  `danavam schedule add --desktop` with `--desktop-mode`, `--allow-drive` and
  `--desktop-provider`; `Scheduler.fireDesktop` runs the adapter directly,
  guards overlap with its own `desktopRuns` map, refuses confirmations in an
  unattended run unless the schedule auto-approves, and audits every automatic
  approval.
- [ ] **Phase 3b - desktop tasks in the task store.** Journal, checkpoints,
  frame artifacts and resume, so a desktop run shows up in `danavam task` like
  any other and survives a crash. Also `danavam freefall notes` for Freefall's
  per-app instructions (`freefall notes add Mail "..."`), which the brain
  already sends to the model when `app_notes` is on.
- [x] **Voice to desktop.** Done 2026-12-18: approvals answered by voice
  (allow-once only, two utterances, never a delete or a policy change), live
  desktop steps on the page and in speech, and `--listen` for an
  always-listening app window. What is still missing: Chrome needs the mic
  button pressed once per origin before a window can start listening on its
  own, and the wake word is still the browser's, so the page must stay open.
  A Node-side wake word would need a new dependency (Vosk, Porcupine) and has
  not been taken.
- [x] **Phase 4 - ship and verify.** Done 2026-12-18: desktop code ships with
  npm (it is inside the `lib/` whitelist), `danavam doctor` reports desktop
  readiness, `danavam freefall status` reports the task path and modes, and
  `test/freefall.test.js` pins the loopback-only socket, the two-way owner
  proof, and the refusal to claim an app binding or element table.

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

- [x] **A whitespace-only title clears a conversation name.** `PATCH
  /jarvis/session` checks `!title` before trimming, so `{ "id": "...", "title":
  "   " }` passes, trims to an empty string and saves an empty title. Trim
  first (or refuse when nothing is left) and add a test.
  Done 2026-12-18: the route trims and caps the title at 200 characters first
  and answers `400` when nothing is left; a non-string title is refused the
  same way. The new checks send a blank and a numeric title, assert `400` for
  both, and read the conversation back to prove the old title is still saved.
- [x] **`renameSession` has no title guard of its own.** The HTTP route trims
  and refuses a blank title, but a future direct caller of
  `JarvisService.renameSession` could still save an empty name. Move the same
  trim/refusal into the service method if a second caller appears.
  Done 2026-12-18: `renameSession` now trims and caps the title at 200
  characters and returns `null` for a blank or non-string title, so the old
  name stays; the route still answers `400`. A new test renames directly,
  tries `''`, whitespace and a number, checks the saved title is unchanged,
  then checks the trimmed new title.
- [x] **Caller-supplied `info` fields can override the approval id and session
  id in the card event.** `requestApproval` builds `base = { id, sessionId:
  sessionId || null, ...info }`, so an `info.id` or `info.sessionId` from the
  executor would replace the generated id in the SSE `approval_request` (the
  audit and pending map still use the real id), making the card unanswerable or
  pointing at the wrong conversation. Spread `info` first and set `id` and
  `sessionId` after it, with a test that passes its own `info.id`.
  Done 2026-12-18: the event is now `{ ...info, id, sessionId: sessionId ||
  null }`, so the generated values win; a new test passes `id:
  'ap_from_the_tool'` and a foreign `sessionId`, checks the card carries the
  real pending id and session id, and then decides the real id.
- [x] **The step-limit wrap-up answer is missing from the next turn's history.**
  At `maxTurns`, `_forceFinal`'s answer is appended to the transcript and saved
  but never pushed to `session.messages`, so the next turn's model cannot see
  its own final answer. Push it like a normal assistant reply and test it.
  Done 2026-12-17: `chat` pushes `{ role: 'assistant', content: finalText }`
  before saving when `turn === this.maxTurns`; a new test runs a one-turn limit
  and asserts the next turn's request includes the wrap-up answer.
- [x] **An old turn's replay-expiry timer can delete the next turn's buffer.**
  The 60 s timer that clears a finished turn's replay buffer runs `if
  (!session.running) this.replay.delete(session.id)`; if a newer turn starts
  and finishes inside that minute, the old timer deletes the new buffer early.
  Capture the buffer and delete only when `this.replay.get(session.id)` is
  still the same object.
  Done 2026-12-18: `chat` keeps its per-turn buffer in `REPLAY_TTL_MS`
  (`replayTtlMs`) and the timer deletes only when `this.replay.get(session.id)`
  is still that buffer; a new test runs two turns and checks the second
  turn's buffer survives the first turn's timer.
- [x] **An approval with no conversation id still waits for the timeout.**
  `requestApproval(null, ...)` skips the deleted-session refusal and
  `_emitToSession(null)` does nothing, so no card can be answered. Refuse at
  once when `sessionId` is missing, or make the executor require one.
  Done 2026-12-18: `requestApproval` now refuses at once when `sessionId` is
  missing as well as when the session is missing or `deleted`, audits
  `decidedBy: 'cancelled'` with the note `No conversation is linked to this
  action.` and resolves `false`; a new test calls `requestApproval(null, ...)`
  and checks it answers before a 300 ms guard with no pending approval and a
  `cancelled` audit row.
- [x] **An approval requested after its conversation is deleted hangs until the
  timeout.** `deleteSession` stops the turn and cancels approvals that are
  already pending, but a tool that calls `requestApproval` after the session
  left `this.sessions` gets no session, emits to nobody and waits until
  `approvalTimeoutMs`. Refuse and audit as `cancelled` when the session is
  gone or marked deleted.
  Done 2026-12-18: `requestApproval` refuses at once when its `sessionId` is
  missing from the live map or marked `deleted`, audits `cancelled`, emits the
  cancellation and resolves `false`; a new test deletes a conversation, asks
  for approval and asserts it answers before a 300 ms guard.

- [x] **Let Jarvis use the optional Freefall desktop tools.** With the
  `freefall/` folder present, Jarvis gets `desktop.observe`, `desktop.act`,
  `desktop.task`, `desktop.stop` and `desktop.status`; `desktop.act` and
  `desktop.task` must raise approval cards under the new `desktop-control`
  category, screenshots must become a text summary on text-only turns, and
  stopping or deleting a conversation must kill its running desktop tasks.
  Done 2026-12-18: `lib/jarvis-agent.js` now strips image data URIs
  (`withoutImageData`), summarizes desktop results, mentions desktop tools in
  the system prompt and calls `SmartExecutor.stopSessionCommands(id)` from
  `stop()` (which `deleteSession` always calls). `lib/tool-registry.js` marks
  desktop tools unavailable with Freefall's reason and no role gets the new
  `desktop` permission (no role gets it) and uses `capabilities.desktop` for
  availability/reason. Also done 2026-12-18: the same five tools are exposed
  to Claude Code through the `danavam-browser` MCP bridge in Full access only
  (`lib/browser-tools.js`, `lib/browser-mcp.js`), desktop auto-approvals there
  log `decidedBy: "auto-approve"`, and the adapter fills Freefall's provider
  key variables from Danavam's saved keys so a configured `desktop.task`
  works without exporting a secret. Tests: `test/freefall.test.js` 15/15
  (live observe, act, SafetyGate denial, dry-run task, stop/delete cleanup,
  provider-key child env, Full-access MCP gating/audit) and
  `test/jarvis.test.js` pass.
- [x] **A turn rejoined after a page reload keeps running forever when that page is closed again.**
  `GET /jarvis/events` called `attach`, which cleared the pending stop timer,
  and nothing re-armed it while `pollReplay` kept reading. If the reconnected
  tab was then closed, the turn kept running unwatched until the model, a tool
  or an approval timeout ended it. Each `events` read now renews the same grace
  timer as `detach` (`_armDetach`), so polling is a lease and the turn stops
  after the grace period once the reads stop.
  Done 2026-12-18: `lib/jarvis-agent.js` (`_armDetach`, `detach`, `attach`)
  shares one timer arm; `attach` restarts the grace period instead of
  cancelling it. New test: `test/jarvis.test.js` joins a held turn through
  `events` twice, stops polling, and asserts the turn is stopped and returns
  `{ stopped: true }`; the existing grace-period test now checks that a
  reconnect renews the timer. 75/75 `test/jarvis.test.js`.
- [x] **A stale SSE close could detach or stop a newer Jarvis turn.**
  `streamChat`'s `res.on('close')` called `jarvis.detach(sessionId)` without
  proving the response belonged to the running turn. If an old response closed
  after another tab started a new turn on the same conversation, it armed a
  stop timer for the newer turn (or fell through to `stop()`), which could be
  stopped after the grace period while someone was watching. Each SSE response
  now gets a `turnToken`, `chat` records it in `turnTokens`, and a close first
  checks `isCurrentTurn` and passes the token to `detach`; a stale close does
  nothing.
  Done 2026-12-18: `lib/jarvis-studio-server.js` (`streamChat`) generates a
  `turnToken` with `crypto.randomUUID()`, passes it to `chat`, and ignores a
  close when `JarvisService.isCurrentTurn` is false before passing the token to
  `detach`; `lib/jarvis-agent.js` (`turnTokens`, `chat`, `detach`,
  `isCurrentTurn`) tracks ownership and clears it on turn end, stop and delete.
  New tests: the agent test starts a second tagged turn and asserts the old
  token's `detach` returns `false` and arms no timer; the server test destroys
  an old stream's socket and checks no `detach`/`stop` reaches the newer turn,
  then destroys the current stream and checks it still detaches with its own
  token. 77/77 `test/jarvis.test.js`; `test/jarvis-browser.test.js` 25/26 in
  the full run (the reload/rejoin test timed out on the approval click under
  load and passed alone).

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

## Full review pass (2026-12-23)

A complete end-to-end review of the unreleased 1.3.0+ work: every changed
library file read, cross-platform behaviour audited, the missing-software paths
exercised by hand, and the Jarvis -> Freefall chain driven live. Seven real
defects were found and fixed; see `MEMORY.md` [2026-12-23] for the evidence and
`CHANGELOG.md` for the user-facing wording.

- [x] A screenshot pushed between a turn's tool messages made any parallel tool
      call invalid for the provider (`pendingImages` in `lib/jarvis-agent.js`).
- [x] Freefall's 60-second confirmation window now reaches the card, in Jarvis
      and in the Command Center, instead of a 30-minute claim.
- [x] A clear in one Command Center is now seen by the others
      (`persistDesktopHistory` loads the payload it writes).
- [x] `Scheduler.fire` answers with a handle, not a promise, so
      `danavam schedule run` on a desktop schedule no longer throws.
- [x] `drive` mode and `desktop.act` are refused where Freefall has no input
      backend (Linux) instead of failing inside Python after approval.
- [x] The three browser openers no longer end the process on a machine with no
      `xdg-open`.
- [x] `danavam doctor` reads free space with `fs.statfsSync` (no `wmic`, no
      `df`) and gives `/health` a second, longer try.

## "It says it has no browser" (2026-12-23, from a real session)

Reported from voice use: `danavam jarvis studio --listen`, asked for the gold
price in INR, answered *"is session mein browser tool available hi nahi hai"*
and told the user to go and look it up. The browser, Playwright and Freefall
were all installed and working at the time.

- [x] Traced end to end in `~/.danavam/logs/danavam.log` and the saved session
      `jv_20261218221050_6190153b`, not guessed. The studio started at 06:28Z
      while `playwright` was 1.66.1 with `browsers: []`, so `browser.navigate`
      routed `playwright → claude`; Claude Code has no browser and answered in
      prose, which was stored as `ok: true`. An `npm install` at 06:50Z restored
      Playwright 1.65.1 with chromium, and the 08:15Z turn still refused with
      **zero tool calls**: the model was reading the poisoned result out of its
      own transcript, not testing anything.
- [x] Fixed in four places rather than one: no Claude Code in the browser
      fallback chain, prose rejected as a failure (`_claudeRefusal`),
      capabilities rescanned instead of trusted for the life of the process
      (`refreshCapabilities`), and the live WORKING / NOT WORKING block written
      into the prompt every turn, with the stale result withdrawn in place and
      the correction repeated at the end of the context. Verified by replaying
      the user's exact poisoned history: it now browses and answers with real
      rates. See `CHANGELOG.md` and `MEMORY.md` [2026-12-23].
- [ ] **Say it in the UI too.** The studio banner now prints `Browser:` and
      `Desktop:` readiness, but the Jarvis page itself only greys out tool rows
      in the panel. A short "browser not ready - run `npx playwright install
      chromium`" line in the composer area would reach a voice user, who never
      sees the terminal.
- [ ] **Pin Playwright, or install its browser with it.** The whole incident
      started with `playwright` resolving to a version whose browser had never
      been downloaded. `danavam doctor` should check
      `playwright.chromium.executablePath()` exists, not just that the package
      is installed, and offer to run the download.
- [ ] **Widen the withdrawal to other tool families.** `_repairStaleToolResults`
      only corrects browser refusals. The same lie is possible for `desktop.*`
      once Freefall comes and goes, and the pattern and report are already
      general enough to cover it.

## Upstream refresh (2026-12-23)

Freefall pulled to upstream `1f002b4` (15 commits past the 0.3.0 tag) and
OpenJarvis upgraded to `1.0.5.dev338+g6b53aac` from `main`, so the unreleased
work is tested against current upstreams; `danavam` is `npm link`ed to this
checkout. See `MEMORY.md` [2026-12-23] for the commands and the rollback.

- [x] Freefall's new `WireCommand.confirmed` / `secure_field` protocol entries
      reviewed: additive, and Danavam's client declares no accessibility
      capability, so the brain never sends it a password-field line. Real
      `secure_field` support belongs with the UI Automation work in Phase 1b
      below.
- [x] The three `test/jarvis-browser.test.js` failures from the full run after
      the refresh were fixed at their root, not papered over: `preparePage`
      drops only the `/jarvis/tts` 503 the page is designed to fall back from,
      and sets a 60 s navigation budget. A new test keeps the filter narrow.

### Noticed in the refresh, not fixed

- Twenty-eight browser tests asserted "no console errors" while the suite had
  no shared page helper, so the same expected 503 would have broken any of them
  on an offline machine. `preparePage` now covers that; the remaining smell is
  that `test/jarvis-browser.test.js` is one 3.3k-line file with 30 near-identical
  setups. Splitting it per feature area would make the next such bug local.

### Noticed in that pass, not fixed

- **The Studio server monkeypatches `Module._load` globally, for ever.** It is
  installed at require time purely so the build banner can tell a changed
  server module from a changed page asset, and it adds a
  `Module._resolveFilename` to every relative require in that process. A
  `require.cache` walk on each build check, or a `fs.watch` on the few folders,
  would do the same job without touching Node's loader.
- **`lib/edge-tts.js` talks an undocumented Microsoft endpoint with a
  hand-rolled WebSocket.** It is opt-in and falls back to the browser voice, but
  it will break without warning when Microsoft changes the host, the token
  derivation or the framing, and nothing watches for that.
- **`task()` still falls back from the v1 session to the one-shot CLI in drive
  mode.** On that path no mid-task question can reach the user, so Freefall
  refuses every risky step: safe, but the user approved a session that can ask
  and silently got one that cannot. Consider refusing the fallback for `drive`
  the way `guide` already is.
- **A test starts PowerShell with no `APPDATA`.** That is what wrote the stray
  `Microsoft/Windows/PowerShell/` folder into the repo root (now in
  `.gitignore`). The throwaway-home helper should set `APPDATA` and
  `LOCALAPPDATA` too.
- **Freefall writes its session journal into the current folder** (`runs/*.jsonl`).
  A desktop task started in a user's project leaves files there. Point it at
  `~/.danavam` or a temp folder instead.
- **`danavam setup` can still choose a model this account cannot call.** The
  picker marks it now, and `danavam doctor` warns afterwards, but the saved
  `ANTHROPIC_MODEL` is not re-checked when `danavam models --check` proves it
  dead. Offer to switch it.

### Noticed, not fixed

- **Desktop frame reuse falls back to a one-shot capture after 5 seconds without a new session frame.** If the brain's capture pump stalls (or a session runs on the one-shot CLI path), the Desktop tab's frame route starts `desktop.observe` again per poll; frames cached at 700 ms make that about once a second, same as before this change. A persistent bridge for the fallback path would avoid it, but the v1 path now covers normal Freefall sessions.
- **Progress lines are still spoken by the browser voice.** `speakProgress`
  ("Running a command") deliberately uses `speechSynthesis` so a tool call does
  not cost a network round-trip, so with the Edge engine on, the cue and the
  answer are two different voices. **Announce actions** is off by default, so
  few people hear it. Either synthesize the handful of cues through Edge and
  cache them, or leave it and say so in the setting's description.
- **Held speech is sent as one joined message.** Everything said while a turn
  runs is queued and joined with ". " when the turn ends, so three separate
  questions become one message. That is better than losing them, but the right
  behaviour may be one turn per question, in order. Needs a decision about what
  happens when the first answer makes the later questions pointless.
- **Edge voices send the answer text to Microsoft.** `POST /jarvis/tts` is the
  default voice engine, so the spoken answer leaves the machine exactly as
  Edge's own read-aloud does. It is documented in the settings panel and the
  README, and `Browser voices` stays offline, but a user who assumes the whole
  studio is local would be surprised. Consider making the first use say so.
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
- **Live `desktop.task` needed a Freefall provider key - fixed for the normal
  setup 2026-12-18.** `desktop.observe` and `desktop.act` work without a model
  key, but a live `desktop.task` used Freefall's default provider (no key).
  The adapter now fills Freefall's provider key variables from Danavam's saved
  keys, and the README documents a trusted `~/.config/freefall/config.toml`
  with a vision provider, `decider = "local"`, `[base_urls]` and a `[keys]`
  variable name.
- **Show the configured Freefall provider/decider in the approval card or tool card before the user approves a task - fixed for Jarvis approval cards 2026-12-20 and for Command Center Desktop cards and session summaries 2026-12-20.** Jarvis Studio's `desktop.task` card and mid-task confirmations show `Freefall: provider ...; decider ...`; the Command Center Desktop tab's approval cards, session list and header now show the same line from the session ready event, start options or configured pair (see below).
- **A paused partial chunk is cut at the exact received character - fixed 2026-12-20.** `pausedSpeechCut` now leaves a final word in the buffer and cuts back to the last space when the pause lands inside or right after a word (a complete short sentence ending in punctuation, trailing whitespace, or a single long word with no space is still spoken whole), so the resumed text begins on a whole word. The browser pause test now pauses in the middle of "machine" to prove it. Remaining tradeoff: a complete final word with no trailing space is deferred to the next chunk because it cannot be told apart from a mid-word pause (noted below).
- **Closed fixture load-time records expire after 16 closed roots.** `CLOSED_FIXTURE_MTIMES` in `lib/jarvis-studio-server.js` keeps only the 16 most recently closed fixture `sourceRoot` snapshots so memory stays bounded; reopening an older closed root still falls back to the disk mtime. Fixture-only, and clearing `require.cache` and reloading while the root is open restores a clean baseline.
- **The Command Center Desktop tab's approval cards now name the provider/decider - fixed 2026-12-20.** `lib/command-center.js` captures the effective `desktopProvider`/`desktopDecider` from the session's `ready` event, keeps explicit start options as the fallback, and fills a missing half once per session through `desktop.providerInfo()` without blocking the card or task start (`cleanDesktopPair` cleans, caps at 160 characters and redacts the values; later fills update pending approvals and their `approval_request` row). `GET /api/desktop/sessions/:id` returns `desktopProvider`/`desktopDecider` per pending approval, and `desktopApprovalNote` in `lib/center-ui/app.js` renders the escaped `Freefall: provider ...; decider ...` line in the card before **Approve**. Tests: new `test/center.test.js` cases cover the ready pair (no configured lookup), a missing half from the configured pair, and redaction/control-character cleaning, and the real-Chromium Desktop test checks the card text before Approve. Result: dashboard users see which Freefall model and decider the session uses before allowing a risky step; 21/21 `test/center.test.js`, 141/141 `test/jarvis.test.js`, 52/52 `test/freefall.test.js`, 6/6 `test/docs.test.js`, docs gate passed (18 routes, 100 files), `git diff --check` clean; full `npm test` not run under the current machine load. The session list/summary still does not show the pair and each session without a ready pair may run one `providerInfo()` bridge read (recorded under Noticed).
- **Command Center Desktop sessions show the provider/decider on summaries, the list and the header - fixed 2026-12-20.** `desktopSummary()` in `lib/command-center.js` returns `provider`/`decider` (ready event, start options or the once-per-session `providerInfo()` fill), so `/api/desktop/status`, `POST /api/desktop/tasks` and `GET /api/desktop/sessions/:id` keep the pair before, during and after approvals. `lib/center-ui/app.js` adds `desktopPairNote(provider, decider)` (with `desktopApprovalNote` wrapping it for approval fields), appends `Freefall: provider ...; decider ...` to `#desktopMeta`, renders it under each session in the list (and includes the pair in the list re-render signature), and `lib/center-ui/app.css` wraps long pairs. Result: a dashboard user can see which Freefall model and decider a session uses even after approving or while it runs; tests cover the summary, status list, fallback, redaction and real-Chromium header/list text.
- **An `approval_request` event written before a late configured-pair fill or a `ready` event now learns the effective provider/decider - fixed 2026-12-20.** `applyPairToPending({ overwrite })` in `lib/command-center.js` updates pending entries and matching `approval_request` event rows together: a late `providerInfo()` lookup fills missing halves, and the `ready` event's pair overwrites provisional start-option values on the pending card, summary and event row. Tests: deferred-pair and ready-overwrite cases in `test/center.test.js`.
- **`approval_decision` events now carry the provider/decider - fixed 2026-12-20.** `desktopDecisionPair` adds `desktopProvider`/`desktopDecider` to every decision row (dashboard, session-reported, timeout, stop/end/shutdown refusals), and `applyPairToPending({ overwrite })` updates decision rows on a late configured-pair fill or `ready` override just like `approval_request` rows. Result: an audit replay of decision rows names the model without a join on `approvalId`.
- **The Desktop step feed renders only `event.text`, so `desktopProvider`/`desktopDecider` on `approval_request`/`approval_decision` events are API-only - fixed 2026-12-20.** `renderDesktopDetail` now renders `desktopPairNote` in a `.pair` span on rows carrying the fields, and `stepsSig` includes both fields so a late configured-pair fill re-renders the row (proved in the real-Chromium `late pair task`).
- **Desktop step decision rows now show `decidedBy` - fixed 2026-12-20.** `desktopDecisionBy` renders `by <value>` in a `.by` span beside the pair note for rows carrying `decidedBy` (`dashboard`, `handler`, `timeout`, `session`, `shutdown`), and `stepsSig` includes the field. Tested in the real-Chromium Desktop test.
- **A dashboard Stop refusal now uses its own `decidedBy: 'stop'` value - fixed 2026-12-20.** `POST /api/desktop/sessions/:id/stop` passes `'stop'` to `stopDesktopRecord` (and the function defaults to it), while explicit dashboard Approve/Refuse stays `'dashboard'`, Ctrl+C stays `'shutdown'` and session end stays `'session'`; the step feed renders `by stop` automatically.
- **A matched session-reported refusal is now labelled from its reason - fixed 2026-12-21.** `desktopSessionDecisionBy(approved, reason)` in `lib/command-center.js` returns `'handler'` for a session-reported approval, `'timeout'` for a refusal whose reason says it timed out (`no answer in time`, `timed out`, `timeout`), and `'session'` for any other refusal; both the matched pending-card branch and the unmatched branch use it instead of the hardcoded `approved ? 'handler' : 'timeout'` and `approved ? 'handler' : 'session'`. `test/center.test.js` adds a matched non-timeout refusal (`decidedBy: 'session'`) and a matched approval (`decidedBy: 'handler'`) to the approval-flow test. Result: a session refusal that is not a timeout no longer shows `by timeout` in the audit feed. Tests: 23/23 `test/center.test.js`, 141/141 `test/jarvis.test.js`, 6/6 `test/docs.test.js`, docs gate passed (18 routes, 100 files), `git diff --check` clean; full `npm test` not run. Files: `lib/command-center.js`, `test/center.test.js`, `README.md`, `CHANGELOG.md`, `MEMORY.md`, `docs/AI-READING-MAP.md`, `docs/JARVIS-IMPROVEMENTS.md`.
- **A Command Center desktop session without a ready pair no longer pays its own `providerInfo()` bridge read - fixed 2026-12-20.** `providerInfo()` in `lib/desktop/index.js` caches the configured pair per configuration (`providerInfoKey`), so `lookupPair`'s once-per-session read is a memory hit after the first card or session and concurrent sessions share one bridge read; a failed read is still retried next time.
- **A `desktop.task` approval no longer waits for the provider lookup on every call - fixed 2026-12-20.** The configured pair from `providerInfo()` is cached until Freefall's config files, `FREEFALL_PROVIDER`/`FREEFALL_DECIDER`, working directory or install change, so only the first approval after a change runs `bridge.py info`; the remaining first-lookup pause is recorded under Noticed.
- **The first `desktop.task` approval after a Freefall config or environment change no longer waits on display enumeration - fixed 2026-12-20.** `op_info` imports the capture backend and enumerates displays (about 19 s on Windows here), so the 5 s `providerInfo()` lookup timed out; `op_config` in `lib/desktop/bridge.py` returns only `provider`/`decider` from `load_config()` (about 2.2 s, mostly Python start-up) and `providerInfo()` uses it. Remaining: that first lookup still starts the Python bridge once before the approval card appears; reading the top-level config keys in JS before spawning would remove the last start-up wait.
- **`danavam freefall status` and `desktop.status` no longer lose the whole answer when display discovery is slow - fixed 2026-12-21.** `status()` in `lib/desktop/index.js` now gives the `info` op (capture import + display enumeration) its own 5 s budget (`displaysTimeoutMs`); when it fails or times out, `status()` falls back to the cached light `config` op (`providerInfo()`, 5 s) for `provider`/`decider`, keeps the probe's version/Python/CLI paths and running tasks, and returns `displaysError` instead of setting a fatal `error`. `danavam freefall status` prints `Displays: unavailable (<reason>)`, and `danavam freefall stop --list` now calls the exported `running()` registry read (no Python bridge). `doctor` was not using the bridge `info` op: it runs `freefall doctor` with its own 90 s timeout, unchanged. Test: `test/freefall.test.js` injects bridge reads for the timeout-then-config fallback and a successful `info` answer. Result: 55/55 `test/freefall.test.js`, 35/35 `test/executor.test.js`, 32/33 `test/cli.test.js` (1 skipped), 141/141 `test/jarvis.test.js`, 6/6 `test/docs.test.js`, docs gate passed (18 routes, 100 files), `git diff --check` clean; full `npm test` not run.
- **A complete final word with no trailing space is deferred when the stream pauses.** `pausedSpeechCut` cannot tell `"machine"` from the start of `"machinery"` without a trailing space or punctuation, so a buffer ending on a bare word leaves that word in the buffer for the next chunk (at most one word is delayed until the next text or the end of the answer).
- **`sentenceCut` still cuts a very long run-on chunk at exactly `SPEECH_MAX_CHUNK` when there is no space or comma after `SPEECH_MIN_CHUNK`.** The same word-boundary guard `pausedSpeechCut` just gained could be applied there if a provider ever streams a >320-character token without breaks.
- **Two Command Centers sharing one `DANAVAM_HOME` overwrote each other's `desktop-sessions.json` - fixed 2026-12-21.** `persistDesktopHistory()` in `lib/command-center.js` now re-reads the file on every save, cleans disk rows with `cleanHistoryRow()` (the validation/redaction split out of `loadDesktopHistory()`), merges them with this process's finished sessions (local wins for the same id), sorts by `finishedAt` and keeps the last 20 before the atomic write. `test/center.test.js` starts two centers on one temp home, lets the second load history before the first finishes, finishes both, and checks both rows survive in the file and after a third center restarts. Result: 23/23 `test/center.test.js`, 141/141 `test/jarvis.test.js`, 6/6 `test/docs.test.js`, docs gate passed (18 routes, 100 files), `git diff --check` clean; full `npm test` not run. Sequential stale-process overwrites no longer drop a row; simultaneous finishes remain unlocked.
- **Desktop panel history now has a clear control - fixed 2026-12-21.** `persistDesktopHistory({ replace = false })` in `lib/command-center.js` gained a deliberate replace write for clearing; the new `POST /api/desktop/history/clear` route (requires `Content-Type: application/json`, 415 otherwise) drops every inactive finished record from memory, leaves running tasks alone, rewrites `desktop-sessions.json` without merging and answers `{ ok: true, cleared }`. `lib/center-ui/index.html` wraps **Running & recent** in `.desktop-list-head` with `#desktopHistoryActions`, `app.css` styles it, and `app.js` `renderDesktopHistoryAction` shows a two-step **Clear finished** / **Really clear?** button only while finished sessions exist. `test/center.test.js` checks the 415 refusal, clearing two shared rows while a running task survives and finishes, the repeat clear answering 0, and the button in the real-Chromium Desktop test. Result: users and scripts can clear finished desktop history without deleting the file or restarting; clearing is all-at-once (no per-row delete yet).
- **Clearing desktop history in one Command Center does not clear another running center's memory, and there is no per-row delete.** The new route rewrites `desktop-sessions.json`, but a second Command Center sharing the same `DANAVAM_HOME` keeps its loaded finished rows in memory and re-adds them on its next history save; a shared history generation/tombstone (or reloading history after a clear) would close that gap, and a per-row delete route would need its own replace save.
- **Two Command Centers finishing a desktop task at the exact same moment no longer drop one history row - fixed 2026-12-21.** `persistDesktopHistory()` in `lib/command-center.js` now wraps its read-merge-write (normal and replace saves) in `store.withLockSync(\`${historyFile}.lock\`, ..., { timeoutMs: 1000 })` from `lib/atomic-store.js`; a concurrent save waits, reads the other's row and merges both, stale locks from dead processes are taken over, and the lock file is released after the write. `test/center.test.js` adds `waits for the desktop history lock and keeps a concurrent writer row`: a child process holds the lock, snapshots the file, waits 300 ms, writes its own finished row and releases while the center finishes a task, then asserts both rows survive and the lock file is gone. Result: simultaneous finishes from two Command Centers sharing one `DANAVAM_HOME` serialize instead of one overwriting the other's row.
- **A desktop history save skipped on lock timeout is only in memory.** If another live process holds `desktop-sessions.json.lock` for more than 1 s, `persistDesktopHistory` gives up and the finished session is not written to disk; a short retry queue (or retrying on the next save or status) would recover that rare case.
- **Freefall per-app notes cannot reach the model through Danavam yet.** `DesktopSession` sends `app_notes: true` and `frontmost_app: null` (app binding is refused until Phase 1b), while Freefall only looks up notes for the node's `target_app` or a reported frontmost app. A `danavam freefall notes` wrapper added before app scoping would store notes that the brain never sends, so it belongs with the Phase 3b app-scoping work.
- **A desktop session running when `danavam center` exits may be missing from history.** Running sessions are deliberately never persisted, and a Ctrl+C stop only reaches `finish()` if the adapter's stop promise resolves before the process exits; the session then simply is not in the history rather than showing as stopped.
- **`desktop.status` and `danavam freefall status` still wait up to 5 s for display discovery before reporting it unavailable.** A separate light `displays` op or a shorter budget would return faster in the common timeout case, and status still starts a fresh Python bridge on every call (display geometry is not cached the way `providerInfo()` caches the pair). The fallback `config` read starts a second Python process when displays time out (up to ~10 s total worst case on a cold machine).
- **Session-reported approval decisions now carry a structured timeout flag - fixed 2026-12-21.** `DesktopSession._withTimeout` in `lib/desktop/session.js` now tags its timeout error with `code: 'APPROVAL_TIMEOUT'`, and `_onConfirm` records `timedOut` on the `approval` event: true only for that timeout, false for normal decisions, no handler and handler errors; a handler error is now worded `approval handler failed (...)` instead of `no answer in time (...)`. `desktopSessionDecisionBy(approved, reason, timedOut)` in `lib/command-center.js` uses the boolean when present and only falls back to reason-text matching for older events, on both matched and unmatched branches. `test/freefall.test.js` asserts `timedOut` on all four paths and the handler-failed reason; `test/center.test.js` adds a `timedOut: true` event with another reason (`decidedBy: 'timeout'`) and a `timedOut: false` event with old "no answer in time" wording (`decidedBy: 'session'`). Result: the Command Center no longer has to infer a timeout from wording, and an approval handler failure is not shown or worded as a timeout. Files: `lib/desktop/session.js`, `lib/command-center.js`, `test/freefall.test.js`, `test/center.test.js`, `README.md`, `CHANGELOG.md`, `MEMORY.md`, `docs/AI-READING-MAP.md`, `docs/JARVIS-IMPROVEMENTS.md`.

- **A custom `desktopAdapter` that emits `approval` events without the boolean `timedOut` flag still gets reason-text matching in `desktopSessionDecisionBy`.** `DesktopSession` always sends the flag now, but a fake or future adapter that omits it falls back to the old `no answer in time` / `timed out` / `timeout` wording check.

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

- [x] 2026-12-19 - **`jarvis.code` can now ask before each Claude Code action, answerable by voice.** Claude Code's `default` permission mode sends a `can_use_tool` `control_request` over stdio and waits for a `control_response`, which `runClaudeTurn` never spoke, so `jarvis.code` was limited to `plan`, `edits` and `full`. New `ask` mode maps to `default`; `buildArgs({ permissionBridge: true })` adds `--input-format stream-json --permission-prompt-tool stdio` and is used only when `onPermissionRequest` is a function, so the Chat tab and the other modes keep the old args. The prompt is sent as one stream-json user line with stdin left open until `result` (closing early made the CLI abort its permission request), then closed. `handleControlRequest`/`writeControl` answer allow with `{ behavior: 'allow', updatedInput, toolUseID }`, deny with the caller's message (or `The user refused this action.`) on any non-true decision, throw/rejection, or unknown control subtype via an error `control_response`; it never allows implicitly. `_runClaudeCode` passes the callback only in `default` mode and `codePermissionApproval` builds a `jarvis.code.<safeTool>` / `category: 'code'` card (`Claude Code wants to use <tool>`, summary from command/file_path/path/pattern/url/description), so **Allow once** works by voice, **Always allow** remembers only that Claude tool (`session.autoApproveTools`), and auto-approve writes `decidedBy: 'auto-approve'` through the existing `requestApproval`. Tests: 4 new permission-bridge tests in `test/center-chat.test.js` (args gate, allow round-trip with stream-json input and stdin lifecycle, deny/throw never allow, unknown control error) and 3 new `jarvis.code` tests in `test/jarvis.test.js` (four-mode mapping, approval card shape, real card allow/always/deny with audit, audited auto-approve); a real Claude Code 2.1.353 smoke with a mock SSE server verified allow writes a file and a follow-up resumes the same session. Tests: 133/133 `test/jarvis.test.js`, 31/31 `test/center-chat.test.js`, `test/jarvis-browser.test.js` and `test/docs.test.js` passed, docs gate passed; full `npm test` not run. Backlog: next unchecked item is the Studio old-code/dev reload item, then Freefall Phases 1b/2b/3b; noticed that a Claude `control_request` other than `can_use_tool` is answered with an error, and a long `ask` run can raise many cards in sequence without a per-run summary.
- [x] 2026-12-19 - **A slow model that pauses mid-sentence no longer leaves the voice silent.** Streaming speech waited for a full stop before speaking, so a provider that went quiet for several seconds mid-sentence kept the user watching a silent cursor. `lib/center-ui/jarvis-studio.js` adds `SPEECH_PAUSE_MS` (2.5 s) and `SPEECH_PARTIAL_MIN` (20 readable characters); `speakStreamPush` arms a per-stream `pauseTimer` that calls `flushPausedSpeech`, which uses `pausedSpeechCut` to speak the buffered partial sentence after the pause unless it is a tiny fragment or inside an open fenced code block (triple backticks or `~~~`), leaving the remainder in the buffer for the next chunk; the timer is cleared on new text, on `speakStreamEnd` and in `stopSpeechPlayback`. New unit test `speaks an unfinished sentence when the model pauses mid-sentence` in `test/jarvis.test.js` checks `pausedSpeechCut` (empty and tiny fragments wait, an open code block waits, a long unfinished sentence is spoken) and the timer wiring; the new real-Chromium test `speaks an unfinished sentence when the model pauses mid-answer` in `test/jarvis-browser.test.js` serves a mocked SSE stream that sends a partial sentence, waits 4.2 s, sends the rest, and asserts the first chunk is spoken before the final arrives and the rest after it. Tests: 130/130 `test/jarvis.test.js`, 32/32 `test/jarvis-browser.test.js`, 6/6 `test/docs.test.js`, docs gate passed (18 routes, 100 files); full `npm test` not run. Backlog: next unchecked items are the `jarvis.code` permission-prompt bridge, the startup build-time/development reload, and Freefall phases 1b/2b/3b; noticed that a paused partial chunk cut mid-word can sound clipped where it resumes, and `/jarvis/profile` HTTP routes still lack a request-level test.
- [x] 2026-12-19 - **Jarvis chat SSE streams now end with exactly one `done` event, and the failing baseline plus the new audio-unlock CSP are fixed.** `JarvisService.chat` emits `done` in its `finally` and `streamChat` sent another in its own `finally`, so every live `POST /jarvis/chat` stream carried two and a future client counting end events could double-count a turn. `lib/jarvis-studio-server.js` now records `doneSent` in `streamChat`'s `send()` and sends its fallback `done` only when `chat` throws before emitting one; the SSE test in `test/jarvis.test.js` asserts exactly one `done`. The baseline `test/jarvis.test.js` failure from the in-tree `/jarvis/tts` retry is fixed: the test counts two synthesis attempts and expects `{ error: 'offline', code: 'edge_unavailable', retried: true, fallback: 'browser' }`, and a new test proves one failed synthesis succeeds on the retry with the same options. The new `unlockAudio` silent `data:audio/wav` was blocked by the Studio CSP `media-src 'self' blob:`, logging a console error on every first click, so `securityHeaders` now allows `media-src 'self' blob: data:` and the CSP test asserts it. The real-browser Edge fallback test expects the failure reason in the toast, and `startTestServer` in `test/jarvis-browser.test.js` seeds the profile (`saveProfile({ name: 'Sir', asked: true })`) so the first-start name question does not capture the first test message. Docs now cover `/jarvis/profile`, the TTS retry and 503 payload, single `done`, and `media-src data:`. Tests: 127/127 `test/jarvis.test.js`, 31/31 `test/jarvis-browser.test.js`, 6/6 `test/docs.test.js`, docs gate passed (18 routes, 100 files); full `npm test` not run. Noticed: the `/jarvis/profile` store and system-prompt behavior now have unit tests in `test/jarvis.test.js`, but its HTTP GET/POST route has no request-level test; any real-browser test that stubs `/jarvis/tts` must seed the profile so the first-start name question does not consume the first speech request; the build-time/reload backlog item at line 45 remains open, as do Freefall phases 1b/2b/3b.
- [x] 2026-12-19 - **Jarvis Studio now says when Edge voices fall back to the browser voice.** When `/jarvis/tts` failed (including the `503` when Microsoft's unofficial endpoint is unreachable) or the returned MP3 failed to play, `speakWithEdge` and `playSpeechBlob` in `lib/center-ui/jarvis-studio.js` silently switched to `speechSynthesis`, so the flat browser voice looked like Jarvis's new voice with no explanation. New `announceEdgeFallback` shows a toast **Edge voice unavailable. Using the browser voice.** (also sent to the polite `#backgroundAnnouncer`) from both fallback paths, while the existing two-minute cooldown still stops later answers from retrying Edge on every turn. The new real-browser test `says when Edge voice falls back to the browser voice` stubs `/jarvis/tts` to `503`, asserts the toast and polite notice and that the browser voice speaks the answer, then sends a second message and asserts only one `/jarvis/tts` request. Tests: 31/31 `test/jarvis-browser.test.js`, 111/111 `test/jarvis.test.js`, 6/6 `test/docs.test.js`, docs gate passed (17 routes, 100 files); full `npm test` not run. Backlog: no Studio item was unchecked other than the three large Freefall phases (1b app scope/element tables, 2b Command Center Desktop panel, 3b task-store desktop runs); Phase 2b is the next product-sized item, or audit the Studio again. Noticed: the remaining Noticed items (progress lines use the browser voice, held speech is sent as one joined message, Edge text leaves the machine, `system.exec` wording, optional loopback proxy token, Freefall provider/decider shown before approval) remain.
- [x] 2026-12-19 - **The real-browser polite-announcer assertions no longer race the 1.4 s dwell timer under load.** `test/jarvis-browser.test.js` waited for the copy toast or the compact note, then read `#backgroundAnnouncer.textContent` once; a loaded full-suite run could clear the polite region between the two calls, so the manual-compact test failed with `''` (the one failure in the last full `npm test`) even though the note and announcement had happened. The copy-toast assertion and the manual-compact test in `test/jarvis-browser.test.js` now catch the toast/note and the exact polite text together inside one `page.waitForFunction` and assert the captured values, so no later single read can miss the dwell window. No product code changed. Tests: 30/30 `test/jarvis-browser.test.js`, 111/111 `test/jarvis.test.js`, 6/6 `test/docs.test.js`, docs gate passed (17 routes, 100 files); full `npm test` not run. Backlog: no unchecked Studio items (Freefall phases 1b/2b/3b remain); next run should audit the Studio again. Noticed: optional loopback proxy token and showing the Freefall provider/decider before approval remain in Noticed.
- [x] 2026-12-19 - **Jarvis hears you while it thinks and while it talks, speaks with Edge neural voices in ~100 languages, and no longer dies on a busy port.** Reported by the user as four problems. (1) The microphone closed for the whole turn: `maybeResumeListening`, `startListening` and `updateBusy` in `lib/center-ui/jarvis-studio.js` now keep it open while Jarvis thinks, runs tools and speaks. `isSpokenEcho` drops Jarvis's own voice (word overlap against the sentence being spoken, wake word exempt), `isStopCommand` turns "stop"/"ruko"/"chup"/"band karo"/"bas" into a stop of the speech and of the turn, `queueSpeech`/`flushPendingSpeech` hold up to five spoken messages during a turn and send them when it ends (also from the replay path), and `submitSpeech` cancels speech for barge-in. (2) Voice quality: `lib/edge-tts.js` (no new dependency) plus `GET /jarvis/voices` and `POST /jarvis/tts`; `speakWithEdge` plays the MP3 and `speakWithBrowser` is the fallback, retried after `EDGE_RETRY_MS`. Synthesis had to move to `wss://api.msedgeservices.com/tts/cognitiveservices/websocket/v1` with the public token as `Ocp-Apim-Subscription-Key`, while the voice list stays on `speech.platform.bing.com`. (3) Many languages: `detectSpeechLang` picks the voice from the answer's script (Latin text keeps the recognition language so Hinglish stays Indian-English), the settings panel gained voice engine / spoken language / Edge voice / preferred gender, and recognition covers twelve Indian languages plus nine more. (4) Port: `startJarvisServer` tries the asked-for port, the next 20, then port 0, reporting `movedPort`; `autoPort: false` keeps the strict behaviour. Also made the brain stricter about answering in the user's language **and script** and about checking instead of guessing (`systemPrompt`). Tests: new `a busy port does not stop the studio` (2/2) in `test/jarvis.test.js`, two real-Chromium tests in `test/jarvis-browser.test.js` with a fake `SpeechRecognition` (held question sent after the turn; spoken "stop" stops the turn and is not a message), existing `edge tts helpers` 10/10 and the two Edge route tests still pass; docs gate passed (17 routes, 100 files); full `npm test` not run in this change. Noticed: speech held during a turn is sent as one joined message; the first browser test takes ~40 s.
- [x] 2026-12-19 - **The optional Edge TTS helpers and routes now have offline tests, and the two bugs those tests exposed are fixed.** `lib/edge-tts.js` and the `GET /jarvis/voices` + `POST /jarvis/tts` routes had no tests. Writing them found two real defects: `normalizeVoice` left the language suffix attached when it contained parentheses (`Microsoft Aria Online (Natural) - English (United States)` became `Aria - English (United States)` instead of `Aria`), and `POST /jarvis/tts` echoed a raw `voice` value into the `X-Jarvis-Voice` header, so a malformed name could reach the header or disagree with the voice actually synthesized. `isVoiceName` is exported and used in both `synthesize` and the route; an invalid `voice` is ignored and falls back to the language picker or `DEFAULT_VOICE`. New offline tests in `test/jarvis.test.js` use injected `fetchImpl`/`connect` and stubbed `edgeTts` for SSML escaping and controls, the Sec-MS-GEC token, binary frames, script detection, voice picking, voice-list caching/offline fallback/friendly-name cleanup, `synthesize` success/error/timeout paths, and both HTTP routes including empty/oversized/unavailable speech and invalid voices. Tests: 109/109 `test/jarvis.test.js`, 6/6 `test/docs.test.js`, docs gate passed (17 routes, 100 files); full `npm test` not run. Backlog: no unchecked Studio items (Freefall phases 1b/2b/3b remain); next run should audit the Studio again. Noticed: the manual-compact browser test still races the polite announcer's dwell under load; optional loopback proxy token and showing the Freefall provider/decider before approval remain in Noticed.
- [x] 2026-12-19 - **Jarvis Studio's Content-Security-Policy now blocks inline scripts and inline event handlers.** `securityHeaders` in `lib/jarvis-studio-server.js` sent `script-src 'self' 'unsafe-inline'`, so an injected inline `<script>` or inline event handler could run if an escaping path were ever missed. The page loads one external script (`jarvis-studio.js`) and has no inline `on...=` attributes, so the policy now sends `script-src 'self'`; `style-src` is unchanged. A new HTTP test in `test/jarvis.test.js` gets `/`, asserts the CSP has `script-src 'self'` without `unsafe-inline`, and checks the HTML has only the external script and no inline event handler attributes. Tests: 97/97 `test/jarvis.test.js`, 28/28 `test/jarvis-browser.test.js`, 6/6 `test/docs.test.js`, docs gate passed (17 routes, 100 files); full `npm test` not run. Backlog: no unchecked Studio items (Freefall phases 1b/2b/3b remain); next run should audit the Studio again. Noticed: the optional Edge TTS routes/helpers still have no tests; the manual-compact browser test still races the polite announcer's dwell under load; optional loopback proxy token and showing the Freefall provider/decider before approval remain in Noticed.
- [x] 2026-12-19 - **Inline code in a Jarvis chat answer is no longer rewritten by the formatting passes.** `renderMarkdown` in `lib/center-ui/jarvis-studio.js` turned `` `...` `` into `<code>` before running the bold, italic, link and bare-URL replacements, so `` `a*b*c` `` became `a<em>b</em>c` inside the code span and a Markdown link or bare URL inside code became an anchor. Inline code spans are now extracted into placeholders before those passes and restored after headings, lists and newline conversion, the same way fenced blocks are protected, so code text stays literal while bold, italic, links, headings and lists outside code still render. The new browser test in `test/jarvis-browser.test.js` checks `*`, `**`, a Markdown link and a bare URL inside code plus formatting, a heading and a list outside it. Tests: 96/96 `test/jarvis.test.js`, 28/28 `test/jarvis-browser.test.js`, 6/6 `test/docs.test.js`, docs gate passed (17 routes, 100 files). Backlog: no unchecked Studio items; next run should audit the Studio again. Noticed: the optional Edge TTS routes/helpers (`GET /jarvis/voices`, `POST /jarvis/tts`, `lib/edge-tts.js`) have no tests yet (also documented while running the docs gate); the manual-compact browser test announcer dwell race, optional loopback proxy token, CSP `unsafe-inline`, and Freefall provider shown before approval remain in Noticed.
- [x] 2026-12-18 - **Jarvis memory import is now one validated atomic batch.** `_customTool` `import` looped over `args.facts` and called `addFact` for each entry, so a blank entry after valid ones answered `400` (and a `null` answered `500`) after the earlier facts were already saved. `lib/jarvis-store.js` adds `importFacts`, which validates every entry (object with non-blank text) before reading or writing, deduplicates case-insensitively against existing facts and within the batch, preserves valid `createdAt`/`source`, and writes the list once; `lib/jarvis-agent.js` (`_customTool` `import`) calls it. New tests cover the store batch (failed imports write nothing, dedup, metadata) and the HTTP import path (blank/null entries leave memory unchanged, valid duplicate batch imports once). Tests: 82/82 `test/jarvis.test.js`, 6/6 `test/docs.test.js`, docs gate passed, 27/27 `test/jarvis-browser.test.js`; full `npm test` 751 tests / 740 pass / 1 fail / 10 skipped (the one failure, the manual-compact announcer assertion in `jarvis-browser.test.js`, passes alone and the whole browser suite passes alone; load-related timing flake recorded in Noticed). Backlog: no unchecked Studio items; next run should audit the Studio again. Noticed: inline code spans in `renderMarkdown` still get bold/italic/link rewrites; the manual-compact browser test reads the polite announcer once after another locator call and can race its 1.4 s dwell under load.
- [x] 2026-12-18 - **Jarvis memory facts without an id or with a duplicate id are now editable and forgettable.** `readMemory` mapped a missing id to `''`, so in the Memory panel **Forget** sent an empty id that `forgetFact` skipped (nothing removed, no error) and **Edit** answered `400 edit requires id and newText`; duplicate ids also made one forget remove every copy. `readMemory` in `lib/jarvis-store.js` now trims each existing id, gives every valid fact a unique id via the shared `newFactId()` (also used by `addFact`) when it is missing or duplicated, saves the repaired list once, and returns it. The new store test in `test/jarvis.test.js` seeds facts with no id, an empty id, a duplicate id and a blank entry, asserts four unique ids and the preserved date/source, checks a second read returns the same ids, then edits one fact and forgets one duplicate successfully. Tests: 80/80 `test/jarvis.test.js`, 6/6 `test/docs.test.js`, docs gate passed, full `npm test` 735 tests / 725 pass / 0 fail / 10 skipped. Backlog: no unchecked Studio items; next run should audit the Studio again. Noticed: memory import writes one fact per `addFact` call so a bad entry after valid ones leaves a partial import; `renderMarkdown` does not protect inline code spans from bold/italic/link rewrites.
- [x] 2026-12-18 - **Editing a Jarvis memory fact is now one atomic replace that keeps its id, date and source.** `_customTool` `edit` called `forgetFact` and then `addFact` as two separate atomic writes, so a crash or full disk between them lost the fact (the old fact was deleted and the replacement was never written); every successful edit also changed the fact's id, `createdAt` and `source`. `lib/jarvis-store.js` adds `editFact` and shared `cleanFactText`: blank text is refused with `status: 400` before anything is written, editing to text another fact already has merges into that fact as before, and otherwise the fact is updated in place and `memory.json` is written once. `lib/jarvis-agent.js` (`_customTool` `edit`) calls it. The new store test pins the same id/date/source/order, the no-duplicate behavior and the blank/missing refusals; the HTTP memory test now asserts an edit keeps its `id`. Tests: 79/79 `test/jarvis.test.js`; browser suite and full `npm test` not run (no UI/SSE code changed). Backlog: no unchecked Studio items; next run should audit the Studio for another concrete bug.
- [x] 2026-12-18 - **A blank Jarvis memory edit no longer deletes the fact it was meant to change.** `_customTool` checked only that `newText` was truthy, so `newText: "   "` passed, `forgetFact` removed the old fact, and `addFact` then rejected the cleaned empty text: the API answered `400` but the memory was gone (reproduced before the fix: `facts after = []`). The edit action now cleans and validates the replacement before removing anything, so a blank edit leaves the old fact in place; `addFact` marks its blank-text error with `status: 400`, so adding a blank fact answers `400` instead of `500`. The new test in `test/jarvis.test.js` adds a fact, sends a whitespace-only edit, asserts `400` and that the original fact is still listed, then sends a blank add and asserts `400`. Tests: 78/78 `test/jarvis.test.js`; browser suite and full `npm test` not run (no UI/SSE code changed). Backlog: no unchecked items; next run should audit the Studio for another concrete bug. Noted: the edit still removes and re-adds in two writes.
- [x] 2026-12-18 - **A malformed Jarvis Studio `Host` header can no longer crash the server.** `Host: localhost:abc` (or an out-of-range port such as `127.0.0.1:99999`) passed `isLoopbackHost` because it only splits on `:` and checks the name, then `new URL(req.url, 'http://' + host)` threw outside the request handler's `try` block; as an async handler that was an unhandled rejection (`ERR_INVALID_URL`) that exited the whole Studio process (reproduced before the fix: exit 1). `createJarvisServer` now catches the URL parse and answers `400` `{ error: 'Invalid request URL' }`, so the server stays alive. The test in `test/jarvis.test.js` sends malformed and out-of-range loopback `Host` values, asserts `400` and the error, and checks `/health` still answers `200`. Tests: 77/77 `test/jarvis.test.js`; browser suite 25/26 in the full run (the first test's `page.goto` hit its 30 s timeout under load and passed alone in 9.8 s; only the server URL parse path changed); docs gate passes; full `npm test` not run. Backlog: no unchecked items; next run should audit the Studio for another concrete bug.
- [x] 2026-12-18 - **A direct `renameSession` call can no longer save a blank title.** The HTTP route trimmed and refused a blank title, but `JarvisService.renameSession` accepted any value, so a direct caller could overwrite the name with `''`, whitespace or a non-string. The method now trims and caps the title at 200 characters and returns `null` when nothing is left; the route's `400` behavior is unchanged. The new test in `test/jarvis.test.js` renames to `Original name`, tries `''`, `'   '` and `42`, asserts the stored title is unchanged, then renames to `'  New name  '` and checks the trimmed title. Tests: 74/74 `test/jarvis.test.js` (browser suite and full `npm test` not run; only the service rename guard changed). Backlog: no unchecked items; next run should audit the Studio for a concrete bug.
- [x] 2026-12-18 - **A tool-supplied id or session id can no longer redirect its approval card.** `requestApproval` built the SSE event as `{ id, sessionId, ...info }`, so a tool's `info.id` replaced the generated id while the pending map and audit kept the real one (the card could not be answered), and `info.sessionId` could point the card at another conversation. The event is now `{ ...info, id, sessionId: sessionId || null }`. The new test in `test/jarvis.test.js` passes `id: 'ap_from_the_tool'` and a foreign `sessionId`, asserts the card carries the real pending id and session id, and decides the real id. Tests: 73/73 `test/jarvis.test.js` (browser suite and full `npm test` not run; only the approval event shape changed). Remaining backlog: `renameSession` has no title guard of its own.
- [x] 2026-12-18 - **An approval decision without the card's conversation id could decide it.** `decideApproval` skipped its session check when `sessionId` was missing, and `POST /jarvis/approve` did not require one, so a body with only the approval id could decide a waiting card. `decideApproval` now refuses a missing or mismatched `sessionId` and leaves the card pending; the route answers `400` when `sessionId` is absent. The new unit test tries `null`, `undefined` and another conversation's id and asserts the card is still pending; the HTTP approval test checks the `400` and `404` refusals before the real approval. Tests: 72/72 `test/jarvis.test.js` (browser suite and full `npm test` not run; only the approval decision check changed). Remaining backlog: `renameSession` has no title guard of its own.
- [x] 2026-12-18 - **An approval with no conversation id is refused at once instead of waiting for the timeout.** `requestApproval(null, ...)` skipped the deleted-session guard and `_emitToSession(null)` did nothing, so no card could be answered and the turn waited until `approvalTimeoutMs` (30 minutes by default). `requestApproval` now refuses when `sessionId` is missing as well as when the session is missing or `deleted`, audits `decidedBy: 'cancelled'` with the note `No conversation is linked to this action.`, and resolves `false`. The new test in `test/jarvis.test.js` calls `requestApproval(null, ...)` and asserts it answers before a 300 ms guard with no pending approval and a `cancelled` audit row. Tests: 71/71 `test/jarvis.test.js` (browser suite and full `npm test` not run; only the approval refusal guard changed). Remaining backlog: `renameSession` has no title guard of its own.
- [x] 2026-12-18 - **A whitespace-only title no longer clears a conversation name.** `PATCH /jarvis/session` checked `!title` before trimming, so `{ "title": "   " }` passed and saved an empty title. The route now trims and caps the title at 200 characters first and answers `400` when nothing is left; a non-string title is refused the same way. The new checks in `test/jarvis.test.js` send a blank and a numeric title, assert `400` for both, and read the conversation back to prove the old title is still saved. Tests: 70/70 `test/jarvis.test.js` (browser suite and full `npm test` not run; only the PATCH title path changed). Remaining backlog: an approval with no conversation id waits for the timeout; `renameSession` has no title guard of its own.
- [x] 2026-12-18 - **A quick second turn no longer loses its replay buffer to the previous turn's expiry timer.** Each finished turn scheduled a 60 s timer that cleared the session's replay buffer whenever `!session.running`; if a newer turn started and finished inside that minute, the old timer deleted the newer buffer. `chat` now deletes only when `this.replay.get(session.id)` is still the buffer that scheduled the timer, with the lifetime in `REPLAY_TTL_MS` (`replayTtlMs`). The new test in `test/jarvis.test.js` runs two turns, waits past the first timer, and asserts the second turn's final event is still replayable before its own timer clears it. Tests: 70/70 `test/jarvis.test.js` (browser suite and full `npm test` not run; only the replay expiry path changed). Remaining backlog: whitespace-only title clears a name; an approval with no conversation id waits for the timeout.
- [x] 2026-12-18 - **An approval requested after its conversation is deleted is refused at once.** `deleteSession` stopped the turn and cancelled pending approvals, but a tool already running could ask for approval after the session left `this.sessions`; no card could be shown or answered, so it waited until `approvalTimeoutMs` (30 minutes by default). `requestApproval` now refuses when its `sessionId` is missing from the live map or marked `deleted`, writes a `cancelled` audit line, emits `approval_result` and resolves `false`. The new test in `test/jarvis.test.js` deletes a conversation, asks for approval and asserts it answers before a 300 ms guard with no pending approval and a `cancelled` audit. Tests: 69/69 `test/jarvis.test.js` (browser suite and full `npm test` not run; only the approval path changed). Remaining backlog: whitespace-only title clears a name; an old turn's replay-expiry timer can delete the next buffer.
- [x] 2026-12-17 - **The step-limit wrap-up answer stays in the next turn's history.** At `maxTurns`, `_forceFinal`'s answer was appended to the transcript and saved but never pushed to `session.messages`, so the next turn's model could not see its own final answer. `chat` now pushes `{ role: 'assistant', content: finalText }` before saving. The new test in `test/jarvis.test.js` runs `maxTurns: 1` with a tool call, checks the `final` event has `limitReached: true`, and asserts the next turn's router request includes the wrap-up answer. Tests: 68/68 `test/jarvis.test.js` (browser suite and full `npm test` not run; only the turn loop history changed). Remaining backlog: whitespace-only title clears a name; an old turn's replay-expiry timer can delete the next buffer; an approval requested after its session is deleted hangs until the timeout.
- [x] 2026-12-17 - **A refused Jarvis message now gets a JSON error before the SSE stream, so the draft is restored.** `streamChat` opened `200 text/event-stream` before `chat` checked the message, so an empty or too-long message, a bad attachment or a message sent while a turn was running arrived as a 200 stream with an `error` event; the page kept its optimistic bubble and lost the typed text and chips instead of taking its `!response.ok` rollback. `JarvisService.validateChat` now owns the text, attachment, length and running checks, `chat` uses its parsed pieces, and `streamChat` calls it before `writeHead`, answering JSON `400` or `409`. The new server test covers empty, too-long and busy (409) messages and checks the refused message was not recorded; the existing bad-attachment test now expects JSON `400`. Tests: 67/67 `test/jarvis.test.js` (browser suite and full `npm test` not run; no UI or page code changed). New backlog items: whitespace-only title clears a name, `_forceFinal` answer missing from the next turn's history, an old turn's replay-expiry timer can delete the next buffer, an approval requested after its session is deleted hangs until the timeout.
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
