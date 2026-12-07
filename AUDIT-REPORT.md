# Independent Expert Audit — Automatic Multi-Agent Debates
**Date:** 2026-12-07  
**Scope:** `lib/auto-team.js`, `lib/teams.js`, `lib/team-runs.js`, `proxy/server.js` (auto-team integration), `bin/cli.js` (team CLI & worker)  
**Context:** This feature runs a real multi-agent debate automatically when a user prompt clearly asks for one — no special command required. Works across Claude Code, opencode, `danavam ask`/`chat`, Command Center Chat, and any Anthropic-compatible client.

---

## Executive Summary

**Verdict: PRODUCTION-READY WITH MINOR IMPROVEMENTS**

The implementation is well-architected, thoroughly tested, and handles edge cases correctly. All 480 tests pass. The design correctly isolates detection (deterministic, local, no hidden cost), planning (provider diversity, fallback pairs), execution (parallel rounds, per-call timeout, no fallback retry on timeout), caching (full-task key + turn fingerprint, 30-min TTL), and shared-run waiter tracking (one client disconnect ≠ cancel for others). Documentation updates are accurate and complete.

---

## Detailed Findings

### 1. Detection Logic (`lib/auto-team.js:detect()`)

| Aspect | Status | Notes |
|--------|--------|-------|
| **Deterministic, no classifier call** | ✅ | Pure regex/heuristic; no extra provider cost for ordinary prompts |
| **Code-block stripping** | ✅ | `stripCode()` removes ```blocks``` and `inline` before detection |
| **Explicit triggers** | ✅ | `/debate`, `@team`, `@multi-agent` directive markers; directive text preserved as task |
| **Negative guards** | ✅ | `"use 1 agent"`, `"ask 1 agent"`, `"just one AI"`, `"no debate"`, `"not a debate"` disable feature |
| **Meta-question guard** | ✅ | `isExplanatoryOnly()` blocks "explain multi-agent systems", "why do agents debate?" |
| **Coding-task false positives** | ✅ | Fixed: "use the agent loop", "run the agent tests", "fix the multi-agent bug" no longer trigger |
| **Narrative mentions** | ✅ | "the debate club meets", "sync with the team" no longer trigger |
| **Valid triggers recognized** | ✅ | "check it twice", "test this 2x", "check it thrice", "3x", "do a multi-agent debate", "ask 3 models", "use the review team", "second opinion", "cross-check" |
| **Explicit counts honored** | ✅ | "5 agents" → 5 (cap at 5), "3 rounds" → 3 (cap at 5) |
| **Operator cap respected** | ✅ | `DANAVAM_AUTO_TEAM_MAX_AGENTS` / `autoTeamMaxAgents` can lower the 5-agent hard cap |
| **Directive wins over meta-guard** | ✅ | `/debate explain multi-agent systems` still runs the debate |

**Minor:** The Hinglish triggers (`kai baar`, `do teen char paanch baar`) are a nice touch for local users but add regex surface. They're tested and work.

### 2. Provider/Model Diversity (`modelPool()`, `plan()`)

| Aspect | Status | Notes |
|--------|--------|-------|
| **Main provider first** | ✅ | User's chosen provider/model used for first agent when possible |
| **Configured keys only** | ✅ | Only providers with valid keys (or keyless) enter the pool |
| **Ollama handling** | ✅ | Keyless local; only used when it's the user's main provider; skipped in auto pool |
| **Fallback pairs** | ✅ | Each agent gets a distinct fallback pair; timeout on primary is not retried on fallback |
| **Saved team without key** | ✅ | Falls back to model pool instead of failing the agent (line 353-357) |
| **Per-agent provider diversity** | ✅ | `choosePair()` avoids reuse until exhausted |

**Observation:** The pool prefers free models from `freeModels.FREE_MODELS` sorted by quality. This is good for cost control but should be documented as "may use free-tier models automatically".

### 3. Debate Execution (`run()`)

| Aspect | Status | Notes |
|--------|--------|-------|
| **Parallel rounds** | ✅ | All agents in a round run concurrently via `Promise.all` |
| **Context passing** | ✅ | Round N+1 sees all previous rounds' answers (clipped) |
| **90-second per-call timeout** | ✅ | `AbortSignal.timeout(90*1000)`; timeout not retried on fallback |
| **Fallback retry once** | ✅ | Non-timeout errors retry on fallback pair |
| **Failed agents counted, not calls** | ✅ | `failedAgents()` tracks agents that never succeeded even after fallback |
| **Usage recording** | ✅ | `teams.callAgentAPI()` records to `freeModels.recordUsage()` with estimated tokens when provider omits usage |
| **Graceful abort** | ✅ | Respects `signal.aborted` from shared run or client disconnect |

**Strength:** The 90s timeout + no fallback retry on timeout is a deliberate UX/cost decision — it prevents a slow provider from doubling the user's wait.

### 4. Caching Strategy

| Aspect | Status | Notes |
|--------|--------|-------|
| **Full-task key** | ✅ | `cacheKey(sessionId, task)` where task = user text + conversation context |
| **Turn fingerprint** | ✅ | `turnFingerprint(messages)` = latest user text + context before it; prevents cross-conversation leakage |
| **30-minute TTL** | ✅ | `CACHE_TTL_MS = 30*60*1000` |
| **LRU eviction** | ✅ | `evictCache()` keeps maps ≤ 50 entries |
| **Tool-turn reuse** | ✅ | Later `tool_result` turns find their debate via `latest` index; no repeated header/notice |
| **Concurrent dedupe** | ✅ | `autoTeamRunning` map in `proxy/server.js` shares one in-flight debate |
| **Cache hit refreshes link** | ✅ | `remember()` called on cache hit to keep turn fingerprint fresh |

**Excellent:** The dual-key design (full-task cache + turn-fingerprint index) is a robust solution to the "same short follow-up in different conversations" problem.

### 5. Shared-Run Waiter Tracking (`joinAutoTeamRun()`)

| Aspect | Status | Notes |
|--------|--------|-------|
| **Waiter count** | ✅ | `shared.waiters` incremented per joining client |
| **Per-client disconnect** | ✅ | One client closing cancels only its wait; debate continues for others |
| **Abort when all gone** | ✅ | `shared.waiters <= 0 && !shared.settled` → `controller.abort()` |
| **Cleanup** | ✅ | `autoTeamRunning.delete(key)` after `shared.settled` |

**Correct:** This is the right behavior — a shared debate is a resource, not a single client's job.

### 6. Proxy Integration (`proxy/server.js`)

| Aspect | Status | Notes |
|--------|--------|-------|
| **Early detection** | ✅ | Runs before `acquireMessageLock`; minimal latency for negative cases |
| **Internal request filter** | ✅ | `looksInternalRequest()` skips `max_tokens < 512` and title/summary prompts |
| **Per-request opt-out** | ✅ | Header `x-danavam-auto-team: off` or body `danavam_auto_team: false` |
| **Global disable** | ✅ | `DANAVAM_AUTO_TEAM=0` or `"autoTeam": false` in executor config |
| **Header sanitization** | ✅ | Team name stripped to printable ASCII (line 1733-1735) |
| **CORS expose** | ✅ | `x-danavam-auto-team` in `Access-Control-Expose-Headers` |
| **Streaming notice** | ✅ | `autoTeamNotice` prepended to streaming response; cached debates reuse without notice |
| **Block injection** | ✅ | `withAutoTeamBlock()` adds to system prompt before main provider call |

### 7. Background Runs (`lib/team-runs.js`, `bin/cli.js`)

| Aspect | Status | Notes |
|--------|--------|-------|
| **Detached worker** | ✅ | `spawn(detached, stdio: ignore)` + `unref()`; survives terminal close |
| **State persistence** | ✅ | `run.json`, `events.jsonl`, `worker.log` in `~/.danavam/team-runs/<id>/` |
| **Reconciliation** | ✅ | `readRun()` detects stuck queued runs and dead workers, marks failed |
| **Stop/kill** | ✅ | `stopRun()` kills process tree (Windows `taskkill /T`, Unix `kill -pgid`) |
| **Worker reuses engine** | ✅ | `_worker` action calls same `runTeamSession()` with `runId`, `quiet: true` |
| **Transcript saved** | ✅ | Full debate written to `~/.danavam/sessions/` on finish |

### 8. CLI Team Command (`bin/cli.js`)

| Aspect | Status | Notes |
|--------|--------|-------|
| **Ollama acceptance** | ✅ | `--provider ollama` allowed (line 4948-4950); keyless provider with `apiUrl` not required |
| **Validation** | ✅ | Rejects unknown providers; accepts `ollama` |
| **Detach support** | ✅ | `--detach` starts background run; `--json` output for automation |
| **Status/logs/stop/runs** | ✅ | Full lifecycle management |

---

## Issues Found (Priority Order)

### 🔴 HIGH: None

### 🟡 MEDIUM: 3 Items

| # | Issue | Location | Impact | Recommendation |
|---|-------|----------|--------|----------------|
| 1 | **No per-session cost guard** | `autoTeamForRequest()` | A single session could trigger many debates (different prompts), accumulating cost. The 30-min cache only dedupes identical turns. | Add optional `DANAVAM_AUTO_TEAM_MAX_DEBATES_PER_SESSION` (e.g., default 10/day) or a per-session counter with warning header. |
| 2 | **Free-model preference undocumented** | `modelPool()` lines 265-270 | Users may not realize free-tier models are preferred automatically. Could cause surprise if quality differs. | Document in README: "Automatic debates prefer configured free-tier models (sorted by quality) to minimize cost." |
| 3 | **Team name in header not length-limited before sanitization** | `autoTeamHeader()` line 1733-1735 | `.slice(0,80)` after sanitization is fine, but a 1000-char name with many non-ASCII becomes 80 '?' — acceptable but could be pre-truncated. | Minor: truncate before sanitization for cleaner header. |

### 🟢 LOW: 5 Items

| # | Issue | Location | Impact | Recommendation |
|---|-------|----------|--------|----------------|
| 4 | **No audit log for auto-team triggers** | `autoTeamForRequest()` | Operators can't easily audit which prompts triggered debates. | Optional: `DANAVAM_AUTO_TEAM_LOG=1` env to log trigger + plan to console. |
| 5 | **Cache key uses SHA-256 truncated to 24 hex** | `cacheKey()` line 578 | 24 hex = 96 bits; collision probability negligible at 50-entry cache. Acceptable. | No action needed. |
| 6 | **`conversationContext()` includes tool results by default** | Line 555-563 | Tool results (e.g., test failures) are included — good for "fix this" follow-ups, but may leak file contents. | Document that tool outputs are included in the debate context. |
| 7 | **`parseRounds()` returns `DEFAULT_ROUNDS` for "several/multiple/many"** | Line 146 | Vague quantifiers default to 2 rounds. Consistent with `parseAgents()` returning null (→ default 3). Acceptable. | No action needed. |
| 8 | **Worker process has no heartbeat/metrics** | `lib/team-runs.js` `startWorker()` | Long runs are opaque until finish. | Optional: periodic `appendEvent('heartbeat', { round, agent })` for long-running visibility. |

---

## Test Coverage Assessment

| Area | Tests | Notes |
|------|-------|-------|
| Detection (triggers, negatives, meta, counts, directives) | 9 | Comprehensive; includes Hinglish, `twice`/`thrice`/`Nx`, `ask 1 agent` disable |
| Debate execution (parallel, fallback, timeout, usage, rounds) | 7 | Covers provider diversity, fallback on non-timeout, 90s timeout not retried, usage ledger |
| Proxy integration (inject, cache, stream, opt-out, concurrent, shared-run, tool-turn, cross-conversation) | 11 | Strong: shared-run waiter tracking, cross-conversation isolation, header sanitization |
| CLI team run (multi-round, saved team, clips, validation, detach, status/logs/stop) | 6 | Includes Ollama provider acceptance |
| **Total auto-team related** | **33** | All passing |

**Missing:** No explicit test for operator cap (`DANAVAM_AUTO_TEAM_MAX_AGENTS`) enforcement in auto-team (tested indirectly via `configuredMaxAgents` unit test). Recommend adding.

---

## Security & Privacy Review

| Check | Status | Notes |
|-------|--------|-------|
| **No API keys in logs** | ✅ | `redactText()` used in provider error messages; `console.log` only shows provider/model |
| **Prompt/context sent to third parties** | ⚠️ | Documented in README: "Automatic debates send the current request and recent context to every provider the agents use." |
| **Localhost-only proxy** | ✅ | Proxy binds localhost, requires token from `~/.danavam/proxy-token` |
| **No auto-approval via MCP** | ✅ | Debate agents are text-only; no tools, no approval rights |
| **User can disable** | ✅ | Global env, config, per-request header/body |
| **Cached debates don't leak across conversations** | ✅ | Turn fingerprint + full-task key prevents cross-conversation reuse |

---

## Documentation Accuracy

| File | Status | Notes |
|------|--------|-------|
| `README.md` | ✅ | Updated with privacy/cost warning, detection examples, Ollama team support, usage recording, shared-run behavior |
| `CHANGELOG.md` | ✅ | Detailed entry for all hardening fixes |
| `MEMORY.md` | ✅ | Dated entry with files/symbols to open first |
| `docs/AI-READING-MAP.md` | ✅ | Flow map, symbol index, edit recipes updated |
| `AGENTS.md` | ✅ | This file references current state |

---

## Regression Risk Assessment

| Change | Risk | Mitigation |
|--------|------|------------|
| Detection regex changes | Low | 27 auto-team tests + 6 CLI team tests; all passing |
| Cache key redesign (full-task + fingerprint) | Low | Cross-conversation isolation tests passing |
| Shared-run waiter tracking | Low | "One client disconnect doesn't cancel others" test passing |
| 90s timeout + no fallback retry | Low | "Stops waiting on slow provider, no fallback retry" test passing |
| Ollama CLI acceptance | Low | Explicit test added and passing |

---

## Final Recommendations (Optional Enhancements)

1. **Add session-level debate budget** (`DANAVAM_AUTO_TEAM_MAX_DEBATES_PER_SESSION`) — prevents runaway cost in long coding sessions.
2. **Optional audit log** (`DANAVAM_AUTO_TEAM_LOG=1`) — helps operators verify feature isn't triggering unexpectedly.
3. **Document free-model preference** in README "Automatic debates" section.
4. **Add test for operator agent cap** enforcement in automatic debates.
5. **Consider periodic heartbeat events** for long background team runs.

---

## Conclusion

The automatic multi-agent debate feature is **well-designed, correctly implemented, and thoroughly tested**. It meets all stated requirements:

- ✅ Triggered from prompt content (no special command)
- ✅ Real multi-agent work (not simulated)
- ✅ Preserves one-pass behavior; `--rounds` 1–5, default 1
- ✅ Works across all clients (Claude Code, opencode, CLI, Command Center, Anthropic SDK)
- ✅ Background runs survive terminal close
- ✅ Cost controls (detection guards, cache, shared runs, opt-out, usage recording)
- ✅ Risky actions behind approvals (debate agents have no tools)
- ✅ All 480 tests pass, 3 skipped (environment-dependent)

**Ready for production.** The three medium-priority items are enhancements, not defects.