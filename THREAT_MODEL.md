# Danavam Threat Model v1.0.0

## Assets
- User source code and uncommitted work
- Secrets (provider keys, vault credentials, cookies, `.env`)
- User's real browser session
- OS control
- Money (paid API spend, browser payments)
- Reputation (git pushes, emails, messages)

## Adversaries
- Malicious web pages (visited by the user *or* by Danavam)
- Malicious repositories and their config/rules files
- Malicious or compromised MCP servers and plugins
- Compromised npm dependencies or a hijacked publish pipeline
- Other local processes/users on the same machine
- Ambient audio (TV, videos) in voice mode
- A weak model making honest mistakes

## Trust Boundaries
- browser ↔ localhost proxy
- proxy ↔ provider
- agent ↔ tool executors
- Danavam ↔ repository content
- Danavam ↔ MCP servers/plugins
- voice/desktop ↔ OS

## Threat Summary

| # | Threat | Vector | Impact | Mitigation (IDs) |
|---|--------|--------|--------|------------------|
| T1 | Drive-by localhost RCE | Web page sends `text/plain` POST (no CORS preflight) or uses DNS rebinding to `127.0.0.1:8083`, `/mcp`, Command Center | Arbitrary tool execution as the user | SEC-01, SEC-02, SEC-18 |
| T2 | Malicious repository | `.danavam/hooks.json`, `policy.yml`, `DANAVAM.md`/`AGENTS.md`/`CLAUDE.md` rules, `.danavam/skills/` and `.agents/mcp_config.json` | Code execution, loosened policy, prompt injection | SEC-03, SEC-17 |
| T3 | Indirect prompt injection | Hidden instructions in web pages, files, tool output, MCP results | Destructive exec, data exfiltration | SEC-14, SEC-07, SEC-08, Prompt I |
| T4 | Secret exfiltration | `echo $NVIDIA_API_KEY` in exec; logs; screenshots; reports; URL query exfil | Key theft, billing abuse | SEC-09, SEC-13, SEC-15, SEC-19, SEC-14 |
| T5 | Sandbox escape | Dangling symlinks, `..` tricks, Windows cross-drive relative paths, UNC, ADS, 8.3 names, TOCTOU swaps | Writes outside workspace | SEC-04, SEC-05, SEC-07 |
| T6 | Guard bypass | Newlines, encoding, aliases, interpreters (`python -c`, `node -e`), `find -delete`, `git clean -fdx` | Data loss | SEC-06 (tripwire), SEC-07 (containment), SEC-08 (undo) |
| T7 | SSRF | `browser.navigate`/`api.call` to `169.254.169.254`, proxy port, internal services, rebinding hosts | Credential theft from cloud metadata, self-attack | SEC-10 |
| T8 | Unapproved high-impact web actions | Clicking a "Pay"/"Delete account" button via a neutral selector or `browser.eval` | Financial/account loss | SEC-11, BRW-05, SEC-16 |
| T9 | Approval spoofing | CSRF against Command Center approve endpoint; replayed remote approvals | Destructive action approved without the user | SEC-18, SEC-12 |
| T10 | Supply-chain compromise | Malicious dependency version; stolen publish credentials; CI OIDC token theft | Every Danavam user compromised | SUP-01, SUP-02, SUP-03 |
| T11 | MCP/plugin poisoning | Malicious tool descriptions; "rug-pull" (descriptions change after approval) | Model manipulation, exfiltration | ECO-10, ARC-13 |
| T12 | Voice injection & mishearing | Wake word + command spoken by a video/TV; "get push" vs "git push" | Unintended actions | AMB-02, AMB-04 |
| T13 | Desktop mis-targeting | Focus stolen mid-typing; typing into password manager | Data leak, wrong action | AMB-06 |
| T14 | Local multi-user / other processes | Another local user or process calls the proxy or reads `~/.danavam` | Key theft, tool abuse | SEC-01, SEC-19 |
| T15 | Resource exhaustion | `yes` flood, 20 MB eval payloads, browser leaks, runaway loops | Proxy OOM, spend blowout | REL-08, REL-02, AGT-18 |
| T16 | Browser CSRF / DNS rebinding | Any website can POST to `127.0.0.1:8083` | Arbitrary tool execution | SEC-01, SEC-02 |
| T17 | API key leakage into child processes | `system.exec` children inherit proxy env | Key theft, billing abuse | SEC-09 |
| T18 | Voice command injection | Ambient audio triggering commands | Unintended actions | AMB-02, AMB-04 |

## Security Review Gate
Any PR touching `proxy/server.js` auth, `lib/tool-gateway.js`, `lib/approvals.js`, `proxy/executor/command-guard.js`, `proxy/executor/file-sandbox.js`, `lib/sandbox.js`, `lib/redact.js` or the MCP server requires:
1. A new or updated test in the red-team suite (SEC-20)
2. The mutation score for that module not decreasing (QA-04)
3. A line in this file if a boundary changed

## Key Directories and Their Protection

### `~/.danavam/`
- Created with `0700` permissions (owner-only ACL on Windows)
- Keys/tokens stored with `0600` permissions
- Journal, traces, screenshots, checkpoints have TTLs and size caps (config)
- Optional at-rest encryption for the journal
- `danavam purge [--older-than 30d] [--all]` prunes old runs

### `~/.danavam/vault.enc`
- Encrypted local store (`~/.danavam/vault.enc`, key in OS keychain)
- Windows: Credential Manager
- macOS: Keychain via `security`
- Linux: `libsecret` fallback to passphrase-derived key

### `~/.danavam/proxy-token`
- Random 32-byte random value, file mode `0600`, owner-only ACL on Windows
- Required as `Authorization: Bearer` or `x-api-key` on `/v1/*`, `/mcp`, admin routes and Command Center APIs
- Auto-generated if `DANAVAM_API_KEY` does not exist

### `~/.danavam/trust.json`
- Stores workspace trust decisions keyed by realpath + content hash
- Changes re-prompt
- Untrusted workspaces: hooks disabled, workspace policy may only **tighten**, rule files injected inside the untrusted envelope (Prompt I), skills and MCP configs ignored

## Mitigation IDs Reference
- SEC-01: Lock proxy against browser CSRF and DNS rebinding
- SEC-02: Restrict client-chosen working directories
- SEC-03: Workspace trust for repo-provided configuration
- SEC-04: Path sandbox hardening
- SEC-05: Tool Gateway hardening
- SEC-06: Command guard v2 (tripwire, not boundary)
- SEC-07: OS sandbox mode (`--sandbox`)
- SEC-08: Auto-checkpoint before every mutation
- SEC-09: Scrub secrets from child-process environments
- SEC-10: Browser SSRF and URL policy
- SEC-11: Approvals v2: DOM-verified financial and credential guard
- SEC-12: Delete-confirm dialog edge cases and headless fallback
- SEC-13: Redaction v2
- SEC-14: Prompt-injection taint firewall and exfiltration controls
- SEC-15: Screenshot and vision privacy
- SEC-16: Credential vault and zero-leak login
- SEC-17: Repo policy-as-code (`.danavam/policy.yml`)
- SEC-18: Command Center and remote approval security
- SEC-19: Local data protection and retention
- SEC-20: Red-team and security regression suite
- SUP-01: Secure publishing pipeline
- SUP-02: Dependency policy
- SUP-03: SBOM and reproducible tarballs
- SUP-04: Versioning, changelog and channels
- SUP-05: Node support policy
- AGT-01: Code search, glob and git tools; edit-first policy
- AGT-02: `system.read` v2: line ranges, binary guard, document extraction
- AGT-03: `system.apply_patch`: atomic multi-file transactions
- AGT-04: Self-healing verification loop
- AGT-05: Critic gate (pre-action and pre-final)
- AGT-06: Live steering and intervention
- AGT-07: `agent.ask`: structured clarifying questions
- AMB-02: Human-in-the-loop gate for CAPTCHA, 2FA and login walls
- AMB-06: Desktop mis-targeting prevention
- BRW-05: Human-in-the-loop gate for CAPTCHA, 2FA and login walls
- REL-08: Backpressure and flood protection
- OBS-06: Verifiable privacy (`danavam privacy-check`)
