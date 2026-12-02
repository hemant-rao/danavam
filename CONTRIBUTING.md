# Contributing to Danavam

Thanks for helping make AI tooling easier to configure. This project handles
API keys and can execute shell/browser automation, so changes are held to a
high bar for security and test coverage.

## Development setup

```bash
git clone <your-fork-url>
cd danavam
npm install
npm link          # optional: makes `danavam` available globally
npm test
```

Node.js 22.13 or newer is required. CI runs Node 22 and 24 on Windows, macOS
and Linux.

## Useful commands

| Command | What it does |
|---------|--------------|
| `npm test` | Full suite (unit, integration, executor, security, SSE) |
| `npm run test:security` | Sandbox, command-guard and HTTP hardening tests |
| `npm run test:executor` | Tool contract and shell/file round-trips |
| `npm run test:proxy` | Proxy + mock-provider integration tests |
| `npm run audit` | Production dependency audit |
| `node bin/cli.js doctor` | Effective key, proxy and security posture |

Live provider tests are optional and need real credentials. Never commit keys,
`~/.danavam` contents, or proxy logs.

## What to change

- **Executor tools** — keep the advertised contract at 21 tools unless the docs,
  tests and CLI help are updated together. `test/executor.test.js` locks this.
- **Security defaults** — do not weaken the `workingDir` sandbox, the
  catastrophic-command guard, Host/Origin checks, or the config `0600` write.
  Add a regression test for every hardening fix.
- **Provider translation** — tool names must be sanitized at the provider
  boundary (`[a-zA-Z0-9_-]`, max 64) and mapped back before execution or
  response. Caller-supplied tools must be returned to the caller, never
  executed by the proxy.
- **Streaming** — preserve Anthropic event ordering: `message_start`,
  `content_block_start`, deltas, `content_block_stop`, `message_delta`,
  `message_stop`.
- **Docs** — update `README.md` and `CHANGELOG.md` for user-visible changes.

## Pull requests

1. Fork the repo and create a focused branch.
2. Add or update tests; the full suite must pass locally.
3. Keep commits small and describe the user-visible effect.
4. Open the PR with the problem, the change, and how you tested it.

## Reporting security issues

Please do **not** open a public issue for a vulnerability. Use GitHub's private
security advisory flow (Security → Advisories → Report a vulnerability) or
contact the maintainers directly. Include reproduction steps and the affected
version.

## Code style

- CommonJS, 2-space indentation, single quotes.
- Prefer small named helpers over deeply nested inline logic.
- No new runtime dependencies without a clear need and an audit check.
- Tests use `node:test` and `node:assert`.
