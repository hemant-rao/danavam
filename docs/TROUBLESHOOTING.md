# Troubleshooting Danavam

This page covers the 10 most common errors and their fixes.

---

## 1. "Proxy not running" / "Connection refused"

**Symptom:** `danavam ask` or `claude danavam` fails with connection errors.

**Fix:**
```bash
danavam proxy start
```
Or restart everything:
```bash
danavam proxy restart
```

**Check status:**
```bash
danavam doctor --json
```

---

## 2. "API key not configured" / "Invalid API key"

**Symptom:** Provider returns 401/403 errors.

**Fix:**
```bash
# Re-run setup to configure keys
danavam setup
```

**Or manually add a key:**
```bash
danavam keys set nvidia YOUR_API_KEY
```

**Verify keys:**
```bash
danavam doctor --json
```

---

## 3. "Model not available" / "Model not found"

**Symptom:** Provider returns 404 for the model.

**Fix:**
```bash
# List available models for your provider
danavam models nvidia
# or
danavam models groq
```

Then update your config:
```bash
danavam config --show
# Edit ~/.danavam/config.json to use an available model
```

---

## 4. "Daily limit exceeded" / "Quota exceeded"

**Symptom:** Warning about "Danavam's local daily estimate" at 100%.

**Fix options:**

**A. Wait for reset** (midnight local time)

**B. Override limits in `~/.danavam/limits.json`:**
```json
{
  "nvidia": { "requestsPerDay": 2000, "tokensPerDay": 10000000 },
  "groq": { "requestsPerDay": 5000, "tokensPerDay": 20000000 }
}
```

**C. Disable warnings (not recommended):**
```json
{
  "nvidia": { "warn": false }
}
```

**D. Check current usage:**
```bash
danavam free --json
```

---

## 5. "Browser not found" / "Chromium not installed"

**Symptom:** Playwright fails to launch browser.

**Fix:**
```bash
# Install Chromium via Playwright
npx playwright install chromium

# Or let Danavam install it
danavam doctor --json
# If it shows "Chromium: missing", run:
danavam selftest --live
```

**On Linux, you may also need:**
```bash
npx playwright install-deps chromium
```

Visible runs prefer the Chrome, Edge or Brave already installed on the machine and fall back to Playwright's Chromium, so installing Chromium is mainly needed for headless runs, CI and servers.

---

## 6. "Port already in use" / "EADDRINUSE"

**Symptom:** Proxy fails to start on port 18591 (default).

**Fix:**
```bash
# Find and kill the process using the port
# Windows:
netstat -ano | findstr :18591
taskkill /PID <pid> /F

# macOS/Linux:
lsof -i :18591
kill -9 <pid>

# Or use a different port:
DANAVAM_PORT=18592 danavam proxy start
```

---

## 7. "Outside working directory" / "Path traversal blocked"

**Symptom:** `system.read` or `system.exec` fails with "outside the working directory".

**Fix:**
```bash
# Run from the project directory
cd /path/to/your/project
danavam ask "read package.json"

# Or allow outside access (use carefully):
danavam config set allowOutsideWorkingDir true
```

---

## 8. "Approval timeout" / "Nobody approved in time"

**Symptom:** Task waits for approval and times out (default 30 minutes).

**Fix:**
```bash
# Approve from another terminal
danavam task approve <task-id> <approval-id>

# Or increase timeout:
danavam task run --approval-timeout-ms 3600000 "your task"

# Or use queue mode (default):
danavam task run --queue-approvals "your task"
# Then approve via dashboard: danavam center
```

---

## 9. "Context window exceeded" / "Too many tokens"

**Symptom:** Model returns context length errors.

**Fix:**
```bash
# Enable compaction (default on):
danavam config set contextWindow.enabled true

# Or reduce max tokens:
danavam config set contextWindow.maxTokens 50000

# Check current usage:
danavam ask --json "your task" | jq '.usage'
```

---

## 10. "Windows quoting issues" / "Command not found"

**Symptom:** Commands with spaces or special characters fail on Windows.

**Fix:**
```powershell
# Use PowerShell quoting:
danavam ask "run 'dir \"C:\Program Files\"'"

# Or use --dry-run to preview:
danavam task run --dry-run --objective "build the project" -d .
```

---

## 11. Chat tab: Claude login says "model not found" or "weekly limit"

**Symptom:** In the Chat tab's **Claude login** profile, Claude Code reports `not_found_error` for an NVIDIA/OpenAI model, or `usage_limit_reached`.

**Why:** Your normal `~/.claude/settings.json` can contain a `model` saved by Danavam mode. The Chat tab now asks the Claude login for `sonnet` by default, so a foreign model is ignored. A `usage_limit_reached` error is your Claude plan's weekly limit, not Danavam; the message shows the reset time.

**Fix:**
- Update Danavam and start a new chat. The browser tools work with both **Danavam settings** and **Claude login**; the browser is opened by Danavam, not by the model.
- Wait for the reset shown in the message, or use **Danavam settings** with a free model or your Anthropic API key.
- If you want normal `claude` to use Claude again, run `danavam claude off` (it clears the foreign model) or remove the `model` line from `~/.claude/settings.json`.

---

## 12. `claude danavam` does not see the browser tools

**Symptom:** In terminal Danavam mode, Claude asks you to connect or enable a browser, or the `browser.*` tools are missing.

**Why:** The `claude danavam` wrapper installed by an earlier Danavam version did not pass `--mcp-config`. The browser MCP file and the wrapper are refreshed when you configure Danavam mode or change auto-approve.

**Fix:**
- Run `danavam claude auto on` once (or `danavam claude <provider>`), then open a new terminal.
- Check `danavam browser status`; it prints the browser and says it works with the Chat tab and `claude danavam`.
- In `cmd.exe`, use `claude-danavam` or `danavam launch claude`.
- The browser opens automatically; do not run `danavam browser connect` unless you want your everyday browser profile.

---

## Getting More Help

**Run diagnostics:**
```bash
danavam doctor --json
```

**View task logs:**
```bash
danavam task logs <task-id> -f
```

**Open the dashboard:**
```bash
danavam center
```

**Report issues:**
```bash
danavam report
```

---

## Common Environment Variables

| Variable | Purpose | Default |
|----------|---------|---------|
| `DANAVAM_PORT` | Proxy port | 18591 |
| `DANAVAM_HEALTH` | Circuit breaker | `on` |
| `DANAVAM_SSRF_GUARD` | SSRF protection | `on` |
| `DANAVAM_ALLOW_LOCALHOST` | Allow localhost in SSRF | `false` |
| `DANAVAM_WATERFALL` | Provider fallback | `on` |
| `ANTHROPIC_MODEL` | Normal Claude model | (unset) |