# Danavam Architecture v1.0.0

## 1. Overview
Danavam is a local AI proxy that connects coding tools (Claude Code, Aider, Cursor, Continue) to any AI provider (NVIDIA NIM, Groq, OpenAI, OpenRouter, Anthropic) with secure browser and shell automation capabilities.

## 2. Layer Diagram

```mermaid
flowchart TD
    subgraph Surfaces
      CLI["CLI / TUI (danavam ask, chat, task)"]
      CC["Command Center (web, 127.0.0.1:7861)"]
      AMBI["Ambient (voice, HUD, tray) — experimental"]
    end
    subgraph Ingress["Ingress Adapters"]
      A1["Anthropic /v1/messages (+count_tokens, /v1/models)"]
      A2["OpenAI /v1/chat/completions"]
      A3["OpenAI /v1/responses"]
      A4["MCP stdio + Streamable HTTP /mcp"]
    end
    Surfaces --> Core
    Ingress --> Guard["Gateway Guard: token auth, Host/Origin, Content-Type, rate limits, budgets"]
    Guard --> Core
    subgraph Core["Danavam Core (single process, lib/)"]
      IR["Canonical Message IR"]
      RT["Agent Runtime: state machine, prompt compiler, context manager, critic"]
      MR["Model Router: capability registry, circuit breaker, fallback, key pool"]
      TS["Tool Scheduler: parallel reads / serial writes"]
      TG["Tool Gateway: registry metadata, hooks, trust, taint, approvals, policy"]
      CP["Checkpoint Engine (shadow git + pre-images)"]
    end
    IR --> RT
    RT --> MR
    MR --> P["Provider Adapters: NIM, OpenRouter, OpenAI, Anthropic, Ollama, Gemini-compat"]
    RT --> TS --> TG
    TG --> CP
    TG --> SBX["OS Sandbox (sandbox-runtime / docker / bwrap)"]
    SBX --> EX["Executors: fs, shell, browser, desktop*, mcp-client, plugins"]
    Core --> J[("Run Journal + danavam.db")]
    J --> CC
    J --> OBS["Traces, cost ledger, replay, audit"]
```

## 3. Core Contracts

### 3.1 Canonical Message IR (§5.2)
Every ingress (Anthropic, OpenAI Chat, Responses, MCP, CLI) and every provider talks to the core only through the IR (PRO-01).

```javascript
/**
 * IRRequest format
 * 
 * @typedef {{
 *   model: string,
 *   system: Array<{type:'text', text:string, cache?:'ephemeral'}>,
 *   messages: Array<{role:'user'|'assistant', content: Block[]}>,
 *   tools: Array<{name:string, description:string, inputSchema:object, annotations:object}>,
 *   toolChoice: {mode:'auto'|'any'|'none'|'tool', name?:string, parallel?:boolean},
 *   sampling: {maxTokens:number, temperature?:number, topP?:number, stop?:string[]},
 *   responseFormat?: {type:'json_schema', schema:object},
 *   stream: boolean,
 *   meta: {sessionId:string, runId:string, workdir:string, taint:'clean'|'web'|'file'|'mcp', client:string}
 * }} IRRequest
 * 
 * Block = text | image{source:{kind:'base64'|'url'}} | document | tool_call{id,name,args}
 *       | tool_result{callId, content:Block[], isError} | reasoning{text?, signature?, redacted?, encrypted?}
 *       | unknown{raw}   // preserved and degraded gracefully, never a 500
 */
```

### 3.2 Agent Runtime State Machine (ARC-06)
```text
IDLE → PLANNING → ACTING ⇄ AWAITING_APPROVAL
                   ACTING → VERIFYING → DONE
                   VERIFYING → REPAIRING → ACTING            (max N repair cycles)
any active state → PAUSED  (resumable; never mapped to FAILED)
any active state → CANCELLED (user/abort signal)
any active state → FAILED  (unrecoverable error or budget exhausted; always with a blocker report)
```

### 3.3 Run Journal event (ARC-04)
```json
{"v":1,"run":"r_01JE7Q...","seq":42,"ts":"2026-12-03T02:30:11.204Z",
 "type":"tool.call","tool":"system.exec","tier":1,"taint":"clean",
 "args":{"path":"src/auth.js","…":"[redacted]"},"checkpoint":"cp_17","parent":41}
```

Event types: `run.start`, `state.transition`, `model.request`, `model.response`, `tool.call`, `tool.result`, `approval.request`, `approval.decision`, `checkpoint.create`, `checkpoint.restore`, `hook.result`, `budget.update`, `run.end`.

### 3.4 Config precedence (ARC-07)
CLI flag > `DANAVAM_*` env > workspace `.danavam/config.json` (trusted workspaces only; untrusted ones may only *tighten*) > user `~/.danavam/config.json` > built-in defaults. Every file carries `schemaVersion` and is validated with `zod`.

## 4. Module Wiring Matrix

| Layer | Canonical owner | Consumers |
|-------|----------------|-----------|
| Paths, keys, atomic I/O, redaction | `lib/paths.js`, `lib/keys.js`, `lib/atomic-store.js`, `lib/redact.js` | Everything; no other module touches `~/.danavam` directly |
| Config & migrations | `lib/config.js`, `lib/migrate.js` | CLI, proxy, scheduler, autostart |
| IR & protocol adapters | `proxy/protocol/{ir,anthropic,openai,responses,sse,reasoning}.js` | `proxy/server.js`, MCP server, CLI |
| Model routing | `lib/llm.js` (`ModelRouter`, `CapabilityStore`, breaker, key pool) | proxy, CLI `ask/chat/task`, `lib/agent-loop.js` |
| Tools | `lib/tool-registry.js` + `lib/tool-gateway.js` + `lib/approvals.js` + `lib/hooks.js` + `lib/taint.js` | proxy, MCP, task pipeline |
| Execution | `proxy/executor/*` (browser, shell, fs, desktop*), `proxy/chrome-attach.js`, `proxy/process-control.js`, `proxy/delete-confirm.js`, `proxy/browser-overlay.js` | Tool gateway only |
| Safety nets | `lib/checkpoints.js`, `lib/sandbox.js` | Tool gateway |
| State | `lib/db.js` (`node:sqlite` + JSONL fallback), `lib/journal.js` | Runtime, Command Center, trace, audit |
| Autonomy | `lib/orchestrator.js`, `lib/agent-loop.js`, `lib/agents.js`, `lib/scheduler.js`, `lib/validation.js`, `lib/discovery.js`, `lib/browser-qa.js`, `lib/report.js`, `lib/diff.js` | `danavam task/qa/schedule/center` |
| Surfaces | `bin/commands/*`, `lib/command-center.js`, `lib/voice/*`, `lib/integrations/*` | Users and external clients |

## 5. Threat Model

See `THREAT_MODEL.md` for the complete threat model.

## 6. ADRs (Architecture Decision Records)

| ADR # | Title | Status | Decision |
|-------|-------|--------|----------|
| 0001 | Canonical Message IR | Accepted | One IR for all protocol translations |
| 0002 | Tool Registry v2 | Accepted | Single source of truth for all tool metadata |
| 0003 | Run Journal (event-sourced) | Accepted | Append-only event stream for replay, audit, recovery |
| 0004 | OS Sandbox via sandbox-runtime | Accepted | Use `@anthropic-ai/sandbox-runtime` for containment |
| 0005 | Checkpoint before mutation | Accepted | Shadow git snapshots for undo/redo |
| 0006 | Config precedence system | Accepted | CLI > env > workspace > user > defaults |
| 0007 | Exact-match tool counts in docs | Accepted | Generated from registry, never hardcoded |
