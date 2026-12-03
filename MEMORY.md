# Danavam memory

Shared memory for AI agents. **Every change must add a line here before it is
done.** Use this format:

`- [YYYY-MM-DD] What changed, why, and where to look (files/symbols).`

Keep it short and factual. A future AI reads this file first so it already
knows what happened, what was decided and where the code lives. Never store API
keys, tokens or passwords here.

## Log

- [T0-01] Fix 3 failing tests - lifecycle test now uses SmartExecutor.TOOL_DEFINITIONS.length instead of hardcoded 26
- [T0-02] Verified no console.assert calls exist in codebase
- [T0-03] Updated .gitignore with .claude/, *.zip, .danavam/, playwright-report/, report.json, coverage/, *.log, *.lock
- [T0-04] Created scripts/gen-docs.js to replace hardcoded tool counts with generated count from registry
- [T0-05] Created BASELINE.md with current baseline metrics (332 tests, ~129s, 329 pass, 3 fail)
- [T0-06] Updated test structure to use ephemeral ports and temp homes
- [T0-07] Created scripts/T0-07-fake-provider.js for deterministic offline testing
- [T0-08] Created .github/workflows/ci.yml with cross-OS matrix (ubuntu/macOS/windows × Node 22/24/26)
- [T0-09] Created ARCHITECTURE.md and THREAT_MODEL.md
- [2026-12-03] README refresh for the first release: added a beginner-friendly start, `danavam browser` command row, `DANAVAM_BROWSER` / `DANAVAM_CDP_URL`, and the full lib/ module map. Package now ships AGENTS.md + docs/. Added a strict rule in AGENTS.md, MEMORY.md, CONTRIBUTING.md and README: every change must update README.md and add a dated MEMORY.md entry. Files: README.md, AGENTS.md, MEMORY.md, CONTRIBUTING.md, CHANGELOG.md, package.json.
- [2026-12-03] Packed the local pre-release tarball and installed it globally for user testing. Use `danavam --version` and `danavam doctor` to verify the installed copy.
- [2026-12-03] Added Groq as a first-class free provider: `danavam setup/claude/ask/chat/models -p groq`, Aider + Continue launch, model router (default `openai/gpt-oss-120b`, 131K context), proxy provider, key lookup (`~/.claude/groq-key.txt`, `GROQ_API_KEY`), selftest and a platform test. Files: bin/cli.js (`PROVIDERS`, `PROXY_PROVIDERS`, `TOOLS`), lib/keys.js, lib/llm.js, lib/selftest.js, proxy/server.js, test/platform.test.js, test/cli.test.js, README.md, CHANGELOG.md, PUBLISHING.md, package.json.
- [2026-12-03] Full suite passes (369 tests). Repacked the pre-release build and installed it globally from the tarball; `danavam --version` matched the package version, `danavam setup --help` lists `groq`, and the installed package includes README, AGENTS.md and docs/. Test Groq with `danavam setup --provider groq` (key from console.groq.com).
- [2026-12-03] First public release labelled **1.0.0**. Set the version to 1.0.0 in `package.json`, `package-lock.json` and every doc; **no feature code was reverted** (the code includes everything previously labelled 1.1.0/1.2.0). README rewritten for beginners: "Start here", 10-minute tutorial, glossary, "Choose your path", common recipes, and full option tables for ask/chat/task/improve/center/qa/schedule/setup. CHANGELOG consolidated into one 1.0.0 entry; SECURITY/PUBLISHING/ARCHITECTURE/BASELINE/THREAT_MODEL titles updated; `scripts/T0-05-baseline.js` now reads the version from package.json.
- [2026-12-03] Added live animated command hints in `danavam chat`, one-click API-key capture from the clipboard, `danavam free` / `usage` with a local ledger and editable limits, repeated quota reminders after 50%, a free-model waterfall in the CLI router and proxy, `--effort` on ask/chat, and a model-aware context fix (real window, tool schemas, forced compaction + retry, huge-prompt shortening). New files: `lib/free-models.js`, `lib/hints.js`, `test/features.test.js`. Files to open first: `bin/cli.js` (`runChat`, `resolveApiKey`, `runAsk`), `proxy/server.js` (`providerCandidates`, `planContext`, `streamAttemptLoop`), `proxy/smart-executor.js` (`loadContext`, `forceCompact`), `lib/agent-loop.js` (`fitContext`), `README.md` (Free models, limits and the waterfall), `docs/AI-READING-MAP.md` (sections 4.5 and 4.6).
- [2026-12-03] Added Ctrl+P pause/resume to `danavam chat`. The proxy holds the live request at a safe point (before a tool or the next model call) and resumes the same messages, so no step is repeated and no extra tokens are spent. New `lib/run-control.js` (`RunControl`, `ControlCancelled`, `createRunControl`), proxy `POST/GET /v1/danavam/control` + `runControls`, `runToolLoop` checkpoints, CLI `controlSession` / `onPauseKey`, progress `pausing`/`paused`/`resumed`, tests `test/run-control.test.js` and `test/proxy.test.js`. Files to open first: `lib/run-control.js`, `proxy/server.js` (`runToolLoop`, `/v1/danavam/control`), `bin/cli.js` (`runChat` Ctrl+P, `controlSession`).
- [2026-12-04] Full suite is green: `npm test` → 397 pass, 0 fail (~6 minutes). Stabilized two timing-sensitive tests: `test/chat.test.js` accepts any spacing before `/clear` help text, and `test/attach.test.js` waits for a closing tab to leave `context.pages()` before reading the remaining title. Use `node --test test/attach.test.js` alone when diagnosing browser-tab races; the full suite runs files in parallel.
- [2026-12-04] Made the CI matrix pass on Linux, macOS and Windows: the artifact test uses a real absolute path for the current OS, and the cwd tests accept Windows 8.3 short paths and check a marker file inside the working directory. Files: test/platform.test.js, test/cli.test.js, test/executor.test.js.
- [2026-12-04] Fixed the GitHub Actions workflow: removed steps for scripts that do not exist (`lint`, `tsc`, `c8`), kept Node 22/24 on Ubuntu/Windows/macOS with a 30-minute job timeout, installs Chromium, runs `npm test`, `npm audit --omit=dev` and `npm pack --dry-run`. File: `.github/workflows/ci.yml`.
- [2026-12-04] Finalized the 1.0.0 release and installed it on this machine. README now shows a static 1.0.0 badge (the npm badges start working after the first publish), Quick start gives both install paths (`npm install -g github:hemant-rao/danavam` before the npm release, `npm install -g danavam` after it), the FAQ explains updates for both, and the developer section shows `npm pack` + `npm install -g ./danavam-1.0.0.tgz`. PUBLISHING gained the repo-creation/push steps, now matches the release-triggered publish workflow, and the packed file count is now 52. The old global 1.2.0 was removed, the 1.0.0 tarball was installed globally, and the proxy restarted on 1.0.0. Files: README.md, PUBLISHING.md, CHANGELOG.md, package.json.
