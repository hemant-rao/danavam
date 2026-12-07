# Danavam improvement loop

This file is the shared plan for the 100-cycle improvement loop. Every cycle is
small enough to review, test and revert on its own. The loop never changes the
package version; that happens once, at release time.

## Rules for every cycle

1. **Research first.** Find the code path and the user-visible symptom. No
   change without a file and a symbol.
2. **Write the requirement in one sentence.** What the user can do after the
   change that they could not do before, or what stops hurting.
3. **Implement only in the cycle's own files.** Parallel cycles own disjoint
   files so two agents never edit the same file at the same time.
4. **Test.** Add or extend a test in the cycle's test file. Run that file, then
   the full suite at the end of the wave.
5. **Document.** README (user-visible behaviour), CHANGELOG (Unreleased),
   MEMORY (one line: date, what, why, where), and this file (status + notes).
6. **Safe defaults.** A cycle may not weaken approvals, sandboxing, redaction
   or the default `queue`/`deny` policy. New behaviour is opt-in unless it
   only removes wasted work.
7. **No new dependency, no version bump.** Node 22+, CommonJS.

## Status

- `todo` — planned
- `wip` — being implemented
- `done` — merged, tested, documented
- `hold` — needs a decision from the user

## Waves

A wave is 3–5 parallel cycles in disjoint files, followed by one full test run
and one docs update. A wave is only closed when the suite matches the baseline
or is better.

Baseline (recorded before cycle 1): see `MEMORY.md` entry for the date and the
`test/baseline` note in the cycle log. Browser-attach tests depend on a real
Chrome being available on the machine and are recorded separately.

## Backlog

| C001 | quota | Call the daily number an estimate, name who wrote it, and let `limits.json` turn warnings off (`warn: false`) | low | done |
| C002 | quota | `danavam usage` explains what is local and what is the provider; add `--json` friendly fields (`estimated`, `source`) | low | done |
| C003 | quota | Skip providers already over their local daily limit in the waterfall, keeping them as a last resort | low | done |
| C004 | quota | Circuit breaker: stop retrying a provider+model that keeps failing (`model not usable`, repeated 429) for a cooldown | med | done |
| C005 | quota | Honour `Retry-After` for short 429s (≤5 s) with jittered backoff before switching model | low | done |
| C006 | quota | Count system prompt and tool schemas in the local token estimate when the provider does not report usage | low | done |
| C007 | quota | Per-model daily budget guard: warn before a single very large request can eat the rest of the day | med | done |
| C008 | context | Prune old large tool results (head+tail preview) only after the context passes the warning threshold | med | done |
| C009 | context | Compact earlier for caller-owned (Claude Code) streams so the tail does not resend 80K tokens 50 times | med | done |
| C010 | context | One clear compaction message, with before/after tokens, instead of two overlapping notices | low | done |
| C011 | context | Estimate tokens per message once and cache it; avoid re-stringifying the whole history on every turn | low | done |
| C012 | context | Keep the system prompt and the newest user turn when trimming, even at 95% | low | done |
| C013 | tools | Cap a single tool result at a configurable size with a clear truncation marker | low | done |
| C014 | tools | Tell the model when a result was truncated and how to get the rest (offset/limit) | low | done |
| C015 | tools | Detect identical repeated tool calls and mark them, but always run again (the workspace may have changed) | med | done |
| C016 | tools | Per-tool timeout with a clear error shape instead of a hung request | med | done |
| C017 | tools | Browser tools: reuse the tab and avoid screenshots the model does not need | low | done |
| C018 | tools | `system.read` returns a line-addressed preview with a clear "use offset" hint for big files | low | done |
| C019 | tools | Command output cap that keeps the tail (where errors are) and names the cap | low | done |
| C020 | tools | A `composite.*` fallback when a multi-step browser flow fails halfway | low | done |
| C021 | tools | **Vision support**: `browser.screenshot` returns base64 for vision models | low | done |
| C022 | reliability | Provider error messages reach the user with the provider's own text, not just "model not usable" | low | done |
| C023 | reliability | Retry only idempotent failures; never replay a tool call whose result was recorded | low | done |
| C024 | reliability | Graceful shutdown: stop accepting, finish the stream, close the browser, release locks | med | done |
| C025 | reliability | Abort the upstream request when the client disconnects | low | done |
| C026 | reliability | SSE heartbeat so long tool turns do not look frozen | low | done |
| C027 | reliability | Health endpoint reports provider reachability without leaking keys | low | done |
| C028 | cli | `danavam doctor --json` and a non-zero exit code for scripts | low | done |
| C029 | cli | Doctor checks: proxy reachable, key valid, Chromium present, disk space, clock skew, stale lock | low | done |
| C030 | cli | One actionable next step for every common error (missing key, port busy, proxy down) | low | done |
| C031 | cli | `danavam ask --json` includes usage, model, fallbacks and tool calls | low | done |
| C032 | cli | `danavam free --json` includes `estimated`, `source`, `checked` and the real note | low | done |
| C033 | cli | Consistent `--dry-run` on setup/import/schedule changes | med | done |
| C034 | cli | Windows quoting and path handling for commands with spaces | med | done |
| C035 | cli | Setup is idempotent: re-running never duplicates or breaks a working config | med | done |
| C036 | task | Per-task token/call budget with a clean stop and a report line | med | done |
| C037 | task | Resume never replays a tool call that was already recorded | med | done |
| C038 | task | Parallel read-only discovery steps, with a single writer | med | done |
| C039 | task | Validation timeout and a clear "could not verify" state instead of a hang | low | done |
| C040 | task | Review loop stops on the same finding twice | low | done |
| C041 | task | Report includes tokens, calls, fallbacks and compaction count | low | done |
| C042 | task | Task store cleanup: retention and a `danavam task clean` command | low | done |
| C043 | task | Corrupt journal recovery with a warning and a backup copy | med | done |
| C044 | cli | Switch between normal Claude (Anthropic subscription) and Danavam mode | med | done |
| C045 | center | Dashboard shows today's tokens per provider and the waterfall state | low | done |
| C046 | center | Approval inbox: keyboard approve/deny and a focus ring | low | done |
| C047 | center | SSE reconnect with `Last-Event-ID` and a heartbeat | low | done |
| C048 | center | Escape task/model text before `innerHTML` (XSS hardening) | high | done |
| C049 | center | Accessible labels and contrast on the dashboard | low | done |
| C050 | sched | Missed-run catch-up with a cap and a clear log line | med | done |
| C051 | sched | Overlap prevention per schedule | low | done |
| C052 | sched | Failure backoff so a broken schedule does not spam | low | done |
| C053 | sched | Webhook auth token and replay protection | high | done |
| C054 | security | SSRF guard for browser fetch/navigate to private ranges (opt-out for localhost dev) | high | done |
| C055 | security | Redaction covers provider error bodies and tool output before logs | high | done |
| C056 | security | Prompt-injection marker for untrusted page/file text | med | done |
| C057 | security | Audit log of approvals with `decidedBy` and a stable id | med | done |
| C058 | docs | A single troubleshooting page with the 10 most common errors | low | done |
| C059 | docs | `docs/AI-READING-MAP.md` symbol index refreshed after the loop | low | done |
| C060 | tests | Split the slow browser suite behind an env flag, keep a fast default | med | done |
| C061 | center | Chat tab drives the installed Claude Code CLI with Claude's own tools, per-chat folder/profile/mode, SSE transcript and a confirmed Full access toggle | high | done |
| C062 | center | Browser tools in the Chat tab through a local stdio MCP server, with a Safe/Full split and visible browser | high | done |
| C063 | center | Live browser tests need no activation: installed Chrome/Edge opens automatically and Claude is told to use it | high | done |

The remaining 40 cycles are added after the research wave, in the same format.
They focus on: streaming correctness, multi-provider routing, browser session
reuse, file-edit safety, discovery accuracy, and end-to-end scenario tests.

## Cycle log

Newest first. One entry per completed cycle.

### Template

```text
### C0NN — title
Requirement: ...
Changed: path (symbol), path (symbol)
Tests: file (case names), full suite result
Docs: README §..., CHANGELOG ..., MEMORY ...
Notes: risk, rollback, follow-up
```
