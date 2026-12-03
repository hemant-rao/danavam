# Danavam Baseline v1.0.0

## Test Baselines
- `npm test`: 332 tests, ~129s (329 pass, 3 fail):
  - `test/chat.test.js:118` - chat test failure (port collision)
  - `test/chat.test.js:132` - chat test failure (port collision)
  - `test/lifecycle.test.js:859` - lifecycle test failure (hardcoded 26)
- After M0 fixes: 0 failing tests on all CI OSes

## Performance Baselines
- `danavam --version`: 8356ms under load (Node 22.13.0)
- `startProxy`: 20000ms deadline hit (improved with configurable timeout)
- Proxy spawn → `/health`: p95 < 300ms target (after M0 fixes)
- Fake provider bench: < 5s for tool-loop, retry, fallback and streaming tests

## Node Version
- Current: `>=22.13.0`
- CI matrix: Node 22/24/26
- Target for M0: verified on all three versions

## Browser
- Chrome/Edge/Brave with DevTools active port detection
- Headless mode default (`DANAVAM_HEADLESS=1`)
- Attach works via `chrome://inspect` toggle route

## Tool Count
- `SmartExecutor.TOOL_DEFINITIONS.length`: 26 tools (generated from registry)
- Documentation now references generated count, not hardcoded 26

## Fake Provider
- Not yet implemented (T0-07)

## CI Matrix
- Not yet cross-OS (T0-08)
