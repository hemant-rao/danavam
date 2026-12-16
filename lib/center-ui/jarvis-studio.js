/* Jarvis Studio — chat + voice + Danavam tools. */
(() => {
  'use strict';

  const SETTINGS_KEY = 'jarvis.studio.settings.v1';
  const LAST_SESSION_KEY = 'jarvis.studio.lastSession.v1';
  // One page of the approval log; GET /jarvis/audit accepts up to 500.
  const AUDIT_PAGE = 200;
  const AUDIT_PAGE_MAX = 500;
  // A stop request that never answers or fails is labeled unconfirmed after this.
  const STOP_TIMEOUT_MS = 5000;
  // The server can save its stop note only when a slow provider lets go, so
  // an unconfirmed stop is checked again with a growing gap (about 10.5 s).
  const STOP_RECONCILE_DELAYS_MS = [0, 1500, 3000, 6000];
  // A waiting note is checked once before the next send; a slow read must not
  // hold the message for more than this.
  const STOP_SEND_CHECK_TIMEOUT_MS = 2000;
  // The note a confirmed stop leaves, and the temporary one while the server
  // has not answered. Both are looked up after the last user message.
  const STOP_NOTE = 'Stopped by you.';
  const STOP_UNCONFIRMED_NOTE = 'Stop not confirmed — the server did not answer.';
  const DEFAULTS = {
    speak: true,
    voiceURI: '',
    rate: 1.0,
    lang: 'en-IN',
    handsFree: false,
    wakeWord: true,
    announce: false,
    autoApprove: false,
    workingDir: '',
    model: 'auto'
  };

  const $ = id => document.getElementById(id);
  const state = {
    settings: loadSettings(),
    sessionId: null,
    sessions: [],
    models: [],
    tools: [],
    memory: [],
    audit: [],
    auditFilter: { approved: 'all', auto: 'all' },
    // `auditTotal` is the whole log (the sidebar badge); `auditMatched` is how
    // many decisions pass the current filters, so the panel can say "X of Y".
    auditTotal: 0,
    auditMatched: 0,
    busy: false,
    chatController: null,
    recognition: null,
    listening: false,
    keepListening: false,
    autoStart: false,
    speaking: false,
    speechGeneration: 0,
    resumeTimer: null,
    armedUntil: 0,
    voices: [],
    toolCards: new Map(),
    approvalCards: new Map(),
    sawFinal: false,
    activeModel: '',
    // Matches the server default; `loadConfig` replaces it with the real value.
    approvalTimeoutMs: 30 * 60 * 1000,
    limits: { messageChars: 32000, attachmentChars: 24000, attachments: 6 },
    defaultWorkingDir: '',
    // Attachments stay next to the typed text as chips until the message is
    // sent; the server receives them as a structured list.
    attachments: [],
    usageRange: 7,
    // "Always allow this tool" choices the server reports for this session.
    autoApproveTools: [],
    context: null,
    // Replay: the last event sequence number this page handled.
    replaySeq: 0,
    replayTimer: null,
    // The exact wide folder the user confirmed in this page load. Kept out of
    // localStorage so a reload asks once more; the server audits every use.
    wideningConfirmed: '',
    // The folder the current conversation is using on the server. Compared
    // before a message so the workspace audit line can refresh the badge.
    sessionWorkingDir: '',
    booted: false
  };

  // ── small helpers ─────────────────────────────────────────

  function loadSettings() {
    try {
      const saved = JSON.parse(localStorage.getItem(SETTINGS_KEY) || '{}');
      return { ...DEFAULTS, ...(saved && typeof saved === 'object' ? saved : {}) };
    } catch {
      return { ...DEFAULTS };
    }
  }

  function saveSettings() {
    try { localStorage.setItem(SETTINGS_KEY, JSON.stringify(state.settings)); } catch { /* private mode */ }
  }

  function escapeHtml(value) {
    return String(value === undefined || value === null ? '' : value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function formatTime(value) {
    const date = value ? new Date(value) : new Date();
    if (Number.isNaN(date.getTime())) return '';
    return date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  }

  function relativeTime(value) {
    const date = value ? new Date(value) : null;
    if (!date || Number.isNaN(date.getTime())) return '';
    const diff = Date.now() - date.getTime();
    if (diff < 60000) return 'now';
    if (diff < 3600000) return `${Math.floor(diff / 60000)}m`;
    if (diff < 86400000) return `${Math.floor(diff / 3600000)}h`;
    return date.toLocaleDateString([], { month: 'short', day: 'numeric' });
  }

  function toast(message, ms = 2800) {
    const el = $('toast');
    el.textContent = message;
    el.hidden = false;
    // The toast is visual only; the polite region speaks it once without
    // interrupting a chat announcement. Do not also mark #toast as live.
    announceInBackground(message);
    clearTimeout(toast._timer);
    toast._timer = setTimeout(() => { el.hidden = true; }, ms);
  }

  function applyLimits(limits = {}) {
    const messageChars = Number(limits.messageChars);
    const attachmentChars = Number(limits.attachmentChars);
    const attachments = Number(limits.attachments);
    if (Number.isFinite(messageChars) && messageChars >= 1000) state.limits.messageChars = Math.floor(messageChars);
    if (Number.isFinite(attachmentChars) && attachmentChars >= 1000) state.limits.attachmentChars = Math.floor(attachmentChars);
    if (Number.isFinite(attachments) && attachments >= 1) state.limits.attachments = Math.floor(attachments);
    const button = $('attachBtn');
    if (button) {
      button.title = `Attach a text file (up to ${state.limits.attachments} files, ${state.limits.attachmentChars.toLocaleString()} characters each; a larger file can be attached as its first part)`;
    }
  }

  function attachmentName(name) {
    const base = String(name || 'file').split(/[\\/]/).pop() || 'file';
    return base
      .replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 120) || 'file';
  }

  function showMicBlockedHint() {
    const hint = 'Microphone access blocked. Click the lock icon in the address bar → allow microphone → reload.';
    const el = $('voiceHint');
    if (el) {
      el.textContent = hint;
      el.style.color = 'var(--red)';
      setTimeout(() => {
        if (state.listening) return;
        el.textContent = state.settings.handsFree
          ? 'Hands-free on · click the mic to start'
          : 'Voice: off · click the mic';
        el.style.color = '';
      }, 15000);
    }
  }

  async function api(path, options = {}) {
    const response = await fetch(path, {
      ...options,
      headers: { 'Content-Type': 'application/json', ...(options.headers || {}) }
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      const error = new Error(data.error || `HTTP ${response.status}`);
      error.status = response.status;
      if (data.code) error.code = data.code;
      if (data.workingDir) error.workingDir = data.workingDir;
      throw error;
    }
    return data;
  }

  function post(path, body, options = {}) {
    return api(path, { method: 'POST', body: JSON.stringify(body || {}), ...options });
  }

  function normalizeWorkspacePath(value) {
    const text = String(value || '').replace(/\\/g, '/').replace(/\/+$/, '');
    return /^[a-zA-Z]:\//.test(text) ? text.toLowerCase() : text;
  }

  function sameWorkspacePath(a, b) {
    return Boolean(a) && Boolean(b) && normalizeWorkspacePath(a) === normalizeWorkspacePath(b);
  }

  function insideDefaultWorkspace(value) {
    if (!state.defaultWorkingDir || !value) return true;
    const base = normalizeWorkspacePath(state.defaultWorkingDir);
    const candidate = normalizeWorkspacePath(value);
    return candidate === base || candidate.startsWith(base.endsWith('/') ? base : `${base}/`);
  }

  // Ask once for a folder outside the default workspace. Returning false must
  // leave the caller no path to send: the server enforces the same rule.
  function confirmWorkspace(folder) {
    const target = String(folder || '').trim();
    if (insideDefaultWorkspace(target) || sameWorkspacePath(target, state.wideningConfirmed)) return true;
    const base = state.defaultWorkingDir || 'the default workspace';
    const ok = window.confirm(`Jarvis tools normally stay inside ${base}.\n\nAllow Jarvis to use ${target}? File and shell tools will be able to work there.`);
    if (!ok) return false;
    state.wideningConfirmed = target;
    return true;
  }

  // ── markdown (safe: escape first) ─────────────────────────

  function renderMarkdown(input) {
    let text = escapeHtml(input);
    const codeBlocks = [];
    text = text.replace(/```([\w.+-]*)[ \t]*\n?([\s\S]*?)```/g, (match, language, code) => {
      codeBlocks.push(`<pre><code>${code.replace(/\n$/, '')}</code></pre>`);
      return `\n\u0000CODE${codeBlocks.length - 1}\u0000\n`;
    });

    text = text.replace(/`([^`\n]+)`/g, '<code>$1</code>');
    text = text.replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>');
    text = text.replace(/(^|[\s(])\*([^*\n]+)\*(?=[\s).,;:!?]|$)/g, '$1<em>$2</em>');
    text = text.replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>');

    // Bare links, but never inside an existing tag.
    text = text.replace(/(^|[\s(])(https?:\/\/[^\s<)]+)/g, '$1<a href="$2" target="_blank" rel="noopener noreferrer">$2</a>');

    text = text.replace(/^###?\s+(.+)$/gm, '<h3>$1</h3>');
    text = text.replace(/(?:^|\n)((?:[-*] .+(?:\n|$))+)/g, (match, block) => {
      const items = block.trim().split(/\n/).map(line => `<li>${line.replace(/^[-*]\s+/, '')}</li>`).join('');
      return `\n<ul>${items}</ul>`;
    });
    text = text.replace(/(?:^|\n)((?:\d+\. .+(?:\n|$))+)/g, (match, block) => {
      const items = block.trim().split(/\n/).map(line => `<li>${line.replace(/^\d+\.\s+/, '')}</li>`).join('');
      return `\n<ol>${items}</ol>`;
    });

    text = text.replace(/\n/g, '<br>');
    text = text.replace(/<br>\s*(<(?:ul|ol|h3|pre)>)/g, '$1');
    text = text.replace(/(<\/(?:ul|ol|h3|pre)>)\s*<br>/g, '$1');
    text = text.replace(/\u0000CODE(\d+)\u0000/g, (match, index) => codeBlocks[Number(index)] || '');
    return text;
  }

  // ── status / chrome ───────────────────────────────────────

  function setStatus(kind, text) {
    const pill = $('statusPill');
    pill.className = `status-pill ${kind}`;
    $('statusText').textContent = text;
  }

  function updateBusy() {
    $('sendBtn').hidden = state.busy;
    $('stopBtn').hidden = !state.busy;
    $('sendBtn').disabled = state.busy;
    $('micBtn').disabled = state.busy;
    $('voiceHint').textContent = state.listening
      ? 'Listening… say "Jarvis …"'
      : state.settings.handsFree
        ? 'Hands-free on · click the mic to start'
        : 'Voice: off · click the mic';
  }

  function updateApprovalBadge() {
    const count = state.approvalCards.size;
    const badge = $('approvalBadge');
    if (count > 0) {
      badge.textContent = count > 9 ? '9+' : String(count);
      badge.hidden = false;
      document.title = `(${count}) J.A.R.V.I.S. · Danavam Studio`;
    } else {
      badge.hidden = true;
      document.title = 'J.A.R.V.I.S. · Danavam Studio';
    }
  }

  function updateWorkspaceHint() {
    const text = state.settings.workingDir || 'Default workspace';
    $('workspaceHint').textContent = `◇ ${text}`;
    $('workspaceHint').title = text;
    updateWideChip();
  }

  // A persistent warning whenever this conversation can reach outside the
  // Studio's default folder. The Approval log records each confirmation; this
  // chip makes the wider reach visible between them.
  function updateWideChip() {
    const chip = $('wideChip');
    if (!chip) return;
    const folder = state.settings.workingDir || '';
    const wide = Boolean(folder) && !insideDefaultWorkspace(folder);
    chip.hidden = !wide;
    if (!wide) return;
    const label = folder.split(/[\\/]/).filter(Boolean).pop() || folder;
    $('wideChipText').textContent = `Wide: ${label}`;
    chip.title = `Jarvis tools can work in ${folder}, outside the default ${state.defaultWorkingDir || 'workspace'}. Click to change it in Settings.`;
  }

  function updateContextMeter(info) {
    if (info) state.context = info;
    const meter = $('contextMeter');
    if (!meter) return;
    const current = state.context;
    if (!current || !current.budget) {
      meter.hidden = true;
      return;
    }
    const percent = Math.max(0, Math.min(100, Number(current.percent) || 0));
    meter.hidden = false;
    meter.classList.toggle('warn', percent >= 70 && percent < 90);
    meter.classList.toggle('full', percent >= 90);
    $('contextFill').style.width = `${percent}%`;
    $('contextText').textContent = `${percent}%`;
    meter.title = `Conversation uses about ${Number(current.used || 0).toLocaleString()} of ${Number(current.budget).toLocaleString()} tokens. Click to compact it now.`;
  }

  function renderAllowedTools() {
    const field = $('allowedToolsField');
    const list = $('allowedToolsList');
    if (!field || !list) return;
    const tools = Array.isArray(state.autoApproveTools) ? state.autoApproveTools : [];
    field.hidden = tools.length === 0;
    list.innerHTML = tools.map(name => `<span>${escapeHtml(name)}</span>`).join('');
  }

  async function compactContext() {
    if (!state.sessionId) return;
    if (state.busy) {
      toast('Jarvis is still working. Wait for the answer or press Stop.');
      return;
    }
    try {
      const result = await post('/jarvis/compact', { sessionId: state.sessionId });
      if (result.before === result.after) {
        toast('Nothing to compact yet.');
        return;
      }
      addMessage('note', `Conversation compacted: about ${Number(result.before).toLocaleString()} → ${Number(result.after).toLocaleString()} tokens. The chat above is unchanged; only what the model carries forward is smaller.`);
      // The visible note is silent to a screen reader; say the result politely.
      announceInBackground('Context compacted');
      if (state.context) updateContextMeter({ ...state.context, used: result.after, percent: Math.min(100, Math.round(result.after / state.context.budget * 100)) });
    } catch (error) {
      toast(`Could not compact: ${error.message}`);
    }
  }

  function updateModelChip() {
    const chip = $('modelChip');
    if (!state.settings.model || state.settings.model === 'auto') {
      chip.textContent = state.activeModel ? `Auto · ${shortModel(state.activeModel)}` : 'Auto · free first';
      chip.title = 'Danavam chooses the best available free model and falls back automatically.';
      return;
    }
    const model = state.models.find(item => item.id === state.settings.model);
    chip.textContent = model ? `${model.label}${model.free ? ' · free' : ''}` : shortModel(state.settings.model);
    chip.title = model ? `${model.providerName} · ${model.model}` : state.settings.model;
  }

  function shortModel(id) {
    const value = String(id || '');
    const slash = value.lastIndexOf('/');
    const base = slash >= 0 ? value.slice(slash + 1) : value;
    return base.length > 26 ? base.slice(0, 26) + '…' : base;
  }

  function scrollBottom() {
    const el = $('messages');
    el.scrollTop = el.scrollHeight;
  }

  // ── messages ──────────────────────────────────────────────

  function attachmentPills(list) {
    if (!Array.isArray(list) || !list.length) return '';
    const items = list.map(item => {
      const chars = Number(item && item.chars);
      const size = Number.isFinite(chars) && chars > 0 ? ` · ${formatNumber(chars)} chars` : '';
      return `<span title="${escapeHtml(item && item.name)}">◇ ${escapeHtml(item && item.name)}${escapeHtml(size)}</span>`;
    });
    return `<div class="bubble-attachments">${items.join('')}</div>`;
  }

  function addMessage(role, text, meta = {}) {
    const wrap = document.createElement('div');
    wrap.className = `message ${role}`;
    const avatar = role === 'user' ? 'YOU' : role === 'error' ? '!' : role === 'note' ? 'i' : 'J';
    const tag = role === 'user' ? 'You' : role === 'error' ? 'Error' : role === 'note' ? 'System' : (meta.tag || 'Jarvis');
    const model = meta.model ? `<span>${escapeHtml(shortModel(meta.model))}</span>` : '';
    wrap.innerHTML = `
      <div class="avatar">${avatar}</div>
      <div class="bubble">
        <div class="meta"><span class="tag">${escapeHtml(tag)}</span><span>${formatTime(meta.at)}</span>${model}</div>
        <div class="content">${renderMarkdown(text)}</div>
        ${attachmentPills(meta.attachments)}
        <div class="time">${formatTime(meta.at)}</div>
      </div>`;
    $('messages').appendChild(wrap);
    scrollBottom();
    return wrap;
  }

  function appendToLastAssistant(token) {
    const messages = $('messages');
    const lastMessage = messages.lastElementChild;
    if (!lastMessage || !lastMessage.classList.contains('assistant')) {
      addMessage('assistant', token);
      return;
    }
    const content = lastMessage.querySelector('.content');
    if (content) {
      content.textContent += token;
      scrollBottom();
    }
  }

  function renderAttachChips() {
    const box = $('attachChips');
    if (!box) return;
    box.innerHTML = '';
    box.hidden = state.attachments.length === 0;
    state.attachments.forEach((file, index) => {
      const chip = document.createElement('div');
      chip.className = 'attach-chip';
      chip.innerHTML = `
        <span class="chip-name" title="${escapeHtml(file.name)}">◇ ${escapeHtml(file.name)}</span>
        <span class="chip-size">${escapeHtml(formatNumber(file.text.length))}</span>
        <button type="button" class="chip-remove" aria-label="Remove ${escapeHtml(file.name)}">✕</button>`;
      chip.querySelector('.chip-remove').addEventListener('click', () => {
        state.attachments.splice(index, 1);
        renderAttachChips();
      });
      box.appendChild(chip);
    });
  }

  /** Characters the attachments add to the message the server assembles. */
  function attachmentChars() {
    return state.attachments.reduce((sum, file) => sum + file.text.length + file.name.length * 2 + 48, 0);
  }

  function clearChat() {
    $('messages').innerHTML = '';
    state.toolCards.clear();
    state.approvalCards.clear();
    updateApprovalBadge();
  }

  function renderWelcome() {
    clearChat();
    const el = document.createElement('div');
    el.className = 'welcome';
    el.innerHTML = `
      <div class="halo"><span></span></div>
      <h2>Good to see you, Sir.</h2>
      <p>I am connected to Danavam's free-model engine and its real tools: your shell, your files, your browser, and multi-step research. Speak or type.</p>
      <div class="suggestions">
        <button class="suggestion" data-prompt="Give me a quick system status: operating system, CPU, memory, disk space, current folder, and anything unusual.">System status</button>
        <button class="suggestion" data-prompt="Research the latest AI news and summarize the most important stories with links.">Research the news</button>
        <button class="suggestion" data-prompt="Open Hacker News in the browser and summarize the top stories.">Open Hacker News</button>
        <button class="suggestion" data-prompt="Show me what you can do with Danavam's tools, in a short list.">What can you do?</button>
      </div>`;
    $('messages').appendChild(el);
    el.querySelectorAll('.suggestion').forEach(button => {
      button.addEventListener('click', () => {
        const text = button.dataset.prompt;
        $('input').value = text;
        autoResize();
        $('input').focus();
        if (text.endsWith('.')) sendMessage(text);
        if (window.innerWidth <= 920) toggleSidebar(false);
      });
    });
  }

  function hasConversation() {
    return !$('messages').querySelector('.welcome') && $('messages').children.length > 0;
  }

  // ── tool cards ────────────────────────────────────────────

  function toolGlyph(name) {
    if (name.startsWith('system.exec') || name === 'system.process') return '⌘';
    if (name.startsWith('system.')) return '▤';
    if (name.startsWith('browser.') || name.startsWith('composite.')) return '◍';
    if (name === 'jarvis.memory') return '✶';
    return '•';
  }

  function summarizeArgs(input) {
    if (!input || typeof input !== 'object') return '';
    const pick = input.command || input.path || input.url || input.selector || input.query || input.text || input.action;
    if (pick) return String(pick).replace(/\s+/g, ' ').slice(0, 180);
    try {
      return JSON.stringify(input).replace(/\s+/g, ' ').slice(0, 180);
    } catch {
      return '';
    }
  }

  function formatDuration(ms) {
    const value = Number(ms);
    if (!Number.isFinite(value) || value < 0) return '';
    if (value < 1000) return `${Math.round(value)} ms`;
    if (value < 60000) return `${(value / 1000).toFixed(1)} s`;
    const minutes = Math.floor(value / 60000);
    const seconds = Math.round((value % 60000) / 1000);
    return `${minutes}m ${seconds}s`;
  }

  async function copyText(text, label) {
    try {
      await navigator.clipboard.writeText(String(text));
      toast(`${label} copied.`);
    } catch {
      toast('Could not copy. Select the text and press Ctrl+C.', 4200);
    }
  }

  function addToolCard(event) {
    // A reconnecting page renders the saved transcript first and then replays
    // the live events, so the same tool id can arrive twice. Reuse the card.
    const existing = event.id ? state.toolCards.get(event.id) : null;
    if (existing) return existing;
    const card = document.createElement('div');
    card.className = 'tool-card';
    card.dataset.toolId = event.id;
    const inputJson = typeof event.inputJson === 'string' && event.inputJson.trim()
      ? event.inputJson
      : (() => { try { return JSON.stringify(event.input || {}, null, 2); } catch { return ''; } })();
    const hasInput = Boolean(inputJson) && inputJson !== '{}';
    card.innerHTML = `
      <div class="tool-head">
        <span class="glyph">${toolGlyph(event.name)}</span>
        <span class="name">${escapeHtml(event.name)}</span>
        <span class="approval" hidden></span>
        <span class="state">running</span>
      </div>
      <div class="tool-input">${escapeHtml(summarizeArgs(event.input))}</div>
      <details><summary>Arguments</summary><pre>${escapeHtml(inputJson)}</pre>${hasInput ? '<div class="tool-actions"><button type="button" class="copy-btn" data-label="Arguments">Copy arguments</button></div>' : ''}</details>`;
    card.addEventListener('click', click => {
      const button = click.target.closest ? click.target.closest('.copy-btn') : null;
      if (!button) return;
      const pre = button.closest('details')?.querySelector('pre');
      if (pre) copyText(pre.textContent, button.dataset.label || 'Text');
    });
    $('messages').appendChild(card);
    state.toolCards.set(event.id, card);
    scrollBottom();
    return card;
  }

  function updateToolCard(event) {
    let card = state.toolCards.get(event.id);
    if (!card) card = addToolCard({ id: event.id, name: event.name, input: {} });
    card.classList.toggle('ok', Boolean(event.ok));
    card.classList.toggle('fail', !event.ok);
    const stateEl = card.querySelector('.state');
    if (stateEl) {
      const duration = formatDuration(event.ms);
      stateEl.textContent = `${event.ok ? 'done' : 'failed'}${duration ? ` · ${duration}` : ''}`;
    }
    setApprovalBadge(card, event.approval);
    const summaryEl = card.querySelector('.tool-input');
    if (summaryEl && event.summary) summaryEl.textContent = event.summary;
    if (event.output) {
      let details = card.querySelector('details.output');
      if (!details) {
        details = document.createElement('details');
        details.className = 'output';
        details.innerHTML = '<summary>Result</summary><pre></pre><div class="tool-actions"><button type="button" class="copy-btn" data-label="Result">Copy result</button></div>';
        card.appendChild(details);
      }
      details.querySelector('pre').textContent = event.output;
    }
    scrollBottom();
  }

  // Why a tool call was allowed. Shown on the live card and kept in the
  // transcript, so a reopened conversation explains itself.
  const APPROVAL_LABELS = {
    auto: { text: 'auto-approved', title: 'Auto-approve was on for this conversation.' },
    always: { text: 'allow all', title: 'You chose "Allow everything" on the approval card.' },
    tool: { text: 'tool allowed', title: 'You allowed this tool for this conversation.' },
    allowed: { text: 'you approved', title: 'You approved this call once.' },
    denied: { text: 'denied', title: 'You denied this call.' },
    timeout: { text: 'timed out', title: 'Nobody answered the approval in time, so it was refused.' },
    cancelled: { text: 'cancelled', title: 'The approval was cancelled when the message stopped.' }
  };

  function setApprovalBadge(card, approval) {
    const badge = card.querySelector('.approval');
    if (!badge) return;
    const info = approval ? APPROVAL_LABELS[approval] : null;
    if (!info) {
      badge.hidden = true;
      badge.className = 'approval';
      badge.textContent = '';
      return;
    }
    badge.hidden = false;
    badge.className = `approval ${approval}`;
    badge.textContent = info.text;
    badge.title = info.title;
  }

  // ── approvals ─────────────────────────────────────────────

  // One interval updates every visible approval card and stops itself when no
  // countdown is left. The deadline comes from the server event, so a page
  // that rejoins a running turn shows the real remaining time.
  let approvalTicker = null;

  function formatApprovalRemaining(ms) {
    const seconds = Math.max(0, Math.ceil(ms / 1000));
    const hours = Math.floor(seconds / 3600);
    const minutes = Math.floor((seconds % 3600) / 60);
    const rest = seconds % 60;
    return hours > 0
      ? `${hours}:${String(minutes).padStart(2, '0')}:${String(rest).padStart(2, '0')}`
      : `${minutes}:${String(rest).padStart(2, '0')}`;
  }

  function updateApprovalCountdowns() {
    const nodes = document.querySelectorAll('.approval-countdown');
    for (const node of nodes) {
      const expires = Number(node.dataset.expires);
      if (!Number.isFinite(expires)) continue;
      const left = expires - Date.now();
      if (left > 0) {
        node.textContent = `Expires in ${formatApprovalRemaining(left)}`;
        node.classList.remove('expired');
      } else {
        node.textContent = 'Time is up — the action will be refused.';
        node.classList.add('expired');
      }
    }
    if (!nodes.length && approvalTicker) {
      clearInterval(approvalTicker);
      approvalTicker = null;
    }
  }

  function startApprovalCountdown(node) {
    const expires = Number(node.dataset.expires);
    if (!Number.isFinite(expires)) return;
    node.title = `Expires at ${new Date(expires).toLocaleTimeString()}. If nobody answers, the action is refused and recorded as a timeout.`;
    updateApprovalCountdowns();
    if (expires > Date.now() && !approvalTicker) {
      approvalTicker = setInterval(updateApprovalCountdowns, 1000);
    }
  }

  function addApprovalCard(event) {
    const card = document.createElement('div');
    card.className = 'approval-card';
    card.dataset.approvalId = event.id;
    card.setAttribute('role', 'alert');
    card.setAttribute('aria-live', 'assertive');
    const step = event.steps ? ` · step ${event.step}/${event.steps}` : '';
    // Deletes never get an "always" shortcut: both confirmations stay human.
    const perTool = event.kind !== 'delete' && Boolean(event.tool);
    // Prefer the server's deadline; fall back to the configured limit for an
    // event from an older page or a missing field.
    const parsed = event.expiresAt ? Date.parse(event.expiresAt) : NaN;
    const fallback = Number(state.approvalTimeoutMs) || 30 * 60 * 1000;
    const expires = Number.isFinite(parsed) ? parsed : Date.now() + fallback;
    card.innerHTML = `
      <div class="approval-head">
        <span class="shield" aria-hidden="true">⚠</span>
        <span class="label">${escapeHtml(event.label || 'Approval needed')}${step}</span>
        <span class="risk">${escapeHtml(event.risk || 'high')}</span>
      </div>
      <p>Jarvis wants to run an action that needs your permission.</p>
      <pre>${escapeHtml(event.summary || event.tool || '')}</pre>
      <div class="approval-countdown" data-expires="${expires}">Expires in ${formatApprovalRemaining(expires - Date.now())}</div>
      <div class="approval-actions">
        <button class="yes" type="button">Allow once</button>
        ${perTool ? `<button class="always-tool" type="button" title="Approve, and stop asking for ${escapeHtml(event.tool)} in this conversation only. Other tools still ask.">Always allow ${escapeHtml(event.tool)}</button>` : ''}
        <button class="always" type="button" title="Approve and stop asking for every normal action in this conversation. Deletes still ask twice.">Allow everything</button>
        <button class="no" type="button">Deny</button>
      </div>`;
    const yes = card.querySelector('.yes');
    const alwaysToolBtn = card.querySelector('.always-tool');
    const alwaysBtn = card.querySelector('.always');
    const no = card.querySelector('.no');
    yes.addEventListener('click', () => decideApproval(event, card, true));
    if (alwaysToolBtn) alwaysToolBtn.addEventListener('click', () => decideApproval(event, card, true, { alwaysTool: true }));
    alwaysBtn.addEventListener('click', () => decideApproval(event, card, true, { always: true }));
    no.addEventListener('click', () => decideApproval(event, card, false));
    card.addEventListener('keydown', key => {
      if (key.key !== 'Escape' || !no || no.disabled) return;
      key.preventDefault();
      key.stopPropagation();
      decideApproval(event, card, false);
    });
    $('messages').appendChild(card);
    state.approvalCards.set(event.id, card);
    const countdown = card.querySelector('.approval-countdown');
    if (countdown) startApprovalCountdown(countdown);
    scrollBottom();
    yes.focus({ preventScroll: true });
    if (state.settings.announce) speak(event.label || 'Approval needed');
  }

  async function decideApproval(event, card, approved, { always = false, alwaysTool = false } = {}) {
    const actions = card.querySelector('.approval-actions');
    if (actions) {
      actions.querySelectorAll('button').forEach(button => { button.disabled = true; });
      const note = document.createElement('span');
      note.className = 'approval-done';
      note.textContent = approved ? (always || alwaysTool ? 'Allowing…' : 'Approving…') : 'Denying…';
      actions.appendChild(note);
    }
    try {
      const result = await post('/jarvis/approve', { sessionId: state.sessionId, id: event.id, approved, always, alwaysTool });
      if (Array.isArray(result.autoApproveTools)) {
        state.autoApproveTools = result.autoApproveTools;
        renderAllowedTools();
      }
      if (always && result.autoApprove) {
        state.settings.autoApprove = true;
        saveSettings();
        syncSettingsUI();
        addMessage('note', 'Auto-approve is ON for this session. Normal actions now run without asking; deletes still ask twice. Every decision is recorded in the Approval log. Turn it off in Settings.');
        toast('Auto-approve is ON for normal actions. Deletes still ask twice.', 5000);
      } else if (alwaysTool && event.tool && state.autoApproveTools.includes(event.tool)) {
        addMessage('note', `${event.tool} now runs without asking in this conversation. Every other tool still asks, deletes still ask twice, and each automatic approval is recorded in the Approval log. Undo it in Settings.`);
        toast(`${event.tool} is allowed for this conversation.`, 4600);
      }
    } catch (error) {
      toast(`Approval failed: ${error.message}`);
      if (actions) actions.querySelectorAll('button').forEach(button => { button.disabled = false; });
    }
  }

  function finishApproval(event) {
    const card = state.approvalCards.get(event.id);
    if (!card) return;
    state.approvalCards.delete(event.id);
    const actions = card.querySelector('.approval-actions');
    if (actions) actions.remove();
    const countdown = card.querySelector('.approval-countdown');
    if (countdown) countdown.remove();
    let note = card.querySelector('.approval-done');
    if (!note) {
      note = document.createElement('div');
      note.className = 'approval-done';
      card.appendChild(note);
    }
    const by = event.decidedBy ? ` (${event.decidedBy})` : '';
    if (event.approved) {
      note.textContent = `Approved${by}.`;
    } else if (event.decidedBy === 'cancelled') {
      // The turn was stopped before anyone answered. The card must not look
      // like a refusal the user never made.
      note.textContent = 'Cancelled — the message was stopped before anyone answered.';
    } else if (event.decidedBy === 'timeout') {
      // Nobody said no; the deadline passed. Say so, in the same words as the
      // countdown, instead of reporting a denial that never happened.
      note.textContent = 'Timed out — nobody answered, so the action was refused.';
    } else {
      note.textContent = `Denied${by}.`;
    }
    note.style.color = event.approved ? 'var(--green)' : 'var(--red)';
    updateApprovalCountdowns();
  }

  // ── sessions ──────────────────────────────────────────────

  async function loadSessions() {
    try {
      const data = await api('/jarvis/sessions');
      state.sessions = data.sessions || [];
      renderSessions();
    } catch (error) {
      console.warn('Could not load sessions', error);
    }
  }

  function renderSessions() {
    const list = $('sessionList');
    list.innerHTML = '';
    if (!state.sessions.length) {
      list.innerHTML = '<div class="side-empty">No conversations yet.</div>';
      return;
    }
    const searchQuery = ($('sessionSearch')?.value || '').toLowerCase();
    const filtered = state.sessions.filter(s => 
      (s.title || 'New chat').toLowerCase().includes(searchQuery)
    );
    if (!filtered.length) {
      list.innerHTML = searchQuery 
        ? '<div class="side-empty">No conversations match your search.</div>'
        : '<div class="side-empty">No conversations yet.</div>';
      return;
    }
    for (const session of filtered) {
      const item = document.createElement('div');
      item.className = `session-item${session.id === state.sessionId ? ' active' : ''}`;
      item.dataset.id = session.id;
      item.innerHTML = `
        <span class="title" title="${escapeHtml(session.title || 'New chat')}">${escapeHtml(session.title || 'New chat')}</span>
        <span class="when">${relativeTime(session.updatedAt)}</span>
        <button class="del" type="button" title="Delete conversation">✕</button>`;
      item.addEventListener('click', event => {
        if (event.target.closest('.del')) return;
        openSession(session.id);
      });
      item.addEventListener('dblclick', async event => {
        event.stopPropagation();
        await renameSession(session.id);
      });
      item.querySelector('.del').addEventListener('click', async event => {
        event.stopPropagation();
        if (!confirm(`Delete “${session.title || 'this conversation'}”?`)) return;
        try {
          await api(`/jarvis/session?id=${encodeURIComponent(session.id)}`, { method: 'DELETE' });
          if (session.id === state.sessionId) await newSession(false);
          await loadSessions();
          toast('Conversation deleted.');
        } catch (error) {
          toast(`Could not delete: ${error.message}`);
        }
      });
      list.appendChild(item);
    }
  }

  async function renameSession(sessionId) {
    const session = state.sessions.find(s => s.id === sessionId);
    if (!session) return;
    const newTitle = prompt('Rename conversation:', session.title || 'New chat');
    if (!newTitle || !newTitle.trim() || newTitle.trim() === session.title) return;
    try {
      const response = await api('/jarvis/session', {
        method: 'PATCH',
        body: JSON.stringify({ id: sessionId, title: newTitle.trim().slice(0, 200) })
      });
      if (response.session) {
        const idx = state.sessions.findIndex(s => s.id === sessionId);
        if (idx >= 0) state.sessions[idx] = response.session;
        await loadSessions();
        toast('Conversation renamed.');
      }
    } catch (error) {
      toast(`Could not rename: ${error.message}`);
    }
  }

  async function newSession(announce = true, allowWidening = false) {
    if (state.busy) stopChat();
    try {
      const data = await post('/jarvis/session', {
        workingDir: state.settings.workingDir || undefined,
        autoApprove: state.settings.autoApprove,
        model: state.settings.model,
        allowWidening: allowWidening || sameWorkspacePath(state.settings.workingDir, state.wideningConfirmed)
      });
      state.sessionId = data.session.id;
      state.sessionWorkingDir = data.session.workingDir || '';
      localStorage.setItem(LAST_SESSION_KEY, state.sessionId);
      // A conversation created in a confirmed wide folder writes a workspace
      // audit line; refresh the sidebar badge now, not after the next decision.
      if (!insideDefaultWorkspace(state.sessionWorkingDir)) loadAudit();
      state.autoApproveTools = [];
      state.context = null;
      state.replaySeq = 0;
      stopReplay();
      renderAllowedTools();
      updateContextMeter(null);
      renderWelcome();
      await loadSessions();
      loadUsage();
      setStatus('ready', 'Ready');
      if (announce) toast('New conversation.');
      $('input').focus();
    } catch (error) {
      if (error.code === 'workspace_widening') {
        const folder = error.workingDir || state.settings.workingDir;
        if (confirmWorkspace(folder)) {
          state.wideningConfirmed = folder;
          return newSession(announce, true);
        }
        state.settings.workingDir = state.defaultWorkingDir || '';
        saveSettings();
        syncSettingsUI();
        toast('Workspace kept inside the default folder.');
        return;
      }
      toast(`Could not create a conversation: ${error.message}`);
    }
  }

  async function openSession(id) {
    if (!id || state.busy) return;
    try {
      const data = await api(`/jarvis/session?id=${encodeURIComponent(id)}`);
      const session = data.session;
      state.sessionId = session.id;
      state.sessionWorkingDir = session.workingDir || '';
      localStorage.setItem(LAST_SESSION_KEY, session.id);
      state.settings.workingDir = session.workingDir || state.settings.workingDir;
      state.settings.autoApprove = session.autoApprove === true;
      state.autoApproveTools = Array.isArray(session.autoApproveTools) ? session.autoApproveTools : [];
      state.context = null;
      state.replaySeq = 0;
      stopReplay();
      renderAllowedTools();
      updateContextMeter(null);
      // A session already using a wider folder was confirmed when it was
      // created; do not ask again just because the page reloaded.
      if (state.settings.workingDir && !insideDefaultWorkspace(state.settings.workingDir)) {
        state.wideningConfirmed = state.settings.workingDir;
      }
      saveSettings();
      syncSettingsUI();
      updateWorkspaceHint();
      clearChat();
      renderTranscript(session.transcript || []);
      renderSessions();
      loadUsage();
      setStatus('ready', 'Ready');
      scrollBottom();
      // Close sidebar on mobile after selecting a session
      if (window.innerWidth <= 920) toggleSidebar(false);
      // A turn may still be running in the service: rejoin it instead of
      // losing the answer and any approval card.
      await resumeTurn(session.id);
    } catch (error) {
      toast(`Could not open the conversation: ${error.message}`);
    }
  }

  function renderTranscript(transcript) {
    if (!transcript.length) {
      renderWelcome();
      return;
    }
    for (const entry of transcript) {
      if (entry.type === 'user') addMessage('user', entry.text, { at: entry.at, attachments: entry.attachments });
      else if (entry.type === 'assistant') addMessage('assistant', entry.text, { at: entry.at });
      else if (entry.type === 'note') addMessage('note', entry.text, { at: entry.at });
      else if (entry.type === 'error') addMessage('error', entry.text, { at: entry.at });
      else if (entry.type === 'tool') {
        const card = addToolCard({ id: entry.id, name: entry.name, inputJson: entry.inputJson || '' });
        updateToolCard({ id: entry.id, name: entry.name, ok: entry.ok, summary: entry.summary, output: entry.output, ms: entry.ms, approval: entry.approval || null });
        if (card) {
          const inputEl = card.querySelector('.tool-input');
          if (inputEl) inputEl.textContent = entry.summary || '';
        }
      }
    }
  }

  // ── chat transport ────────────────────────────────────────

  async function sendMessage(explicitText) {
    const input = $('input');
    const text = String(explicitText !== undefined ? explicitText : input.value).trim();
    // An explicit send (a quick command, a spoken turn) carries no chips.
    const files = explicitText === undefined ? state.attachments.slice() : [];
    if (!text && !files.length) return;
    if (state.busy) {
      toast('Jarvis is still working. Wait for the answer or press Stop.');
      return;
    }
    // The next message is the next user action, so check a stop note that the
    // timed loop could not confirm yet. It must happen before the new user
    // entry reaches the server, or the old stop note is no longer found.
    if (pendingStopReconcile) {
      await Promise.race([
        reconcilePendingStop(),
        new Promise(resolve => setTimeout(resolve, STOP_SEND_CHECK_TIMEOUT_MS))
      ]);
    }
    const totalChars = text.length + (explicitText === undefined ? attachmentChars() : 0);
    if (totalChars > state.limits.messageChars) {
      toast(`That message is about ${totalChars.toLocaleString()} characters with its attachments. The limit is ${state.limits.messageChars.toLocaleString()}. Remove some text or an attachment, or ask Jarvis to read a large file from disk.`, 5600);
      return;
    }
    if (!state.sessionId) {
      await newSession(false);
      if (!state.sessionId) return;
    }

    if (!confirmWorkspace(state.settings.workingDir)) {
      state.settings.workingDir = state.defaultWorkingDir || '';
      saveSettings();
      syncSettingsUI();
      toast('Workspace kept inside the default folder.');
      return;
    }

    if ($('messages').querySelector('.welcome')) clearChat();
    const chips = files.map(file => ({ name: file.name, chars: file.text.length }));
    const userBubble = addMessage('user', text || chips.map(chip => chip.name).join(', '), { attachments: chips });
    input.value = '';
    if (files.length) {
      state.attachments = [];
      renderAttachChips();
    }
    autoResize();
    state.busy = true;
    state.replaySeq = 0;
    stopReplay();
    state.sawFinal = false;
    state.activeModel = '';
    updateBusy();
    setStatus('thinking', 'Thinking…');
    cancelSpeech();

    const controller = new AbortController();
    state.chatController = controller;

    try {
      const widening = sameWorkspacePath(state.settings.workingDir, state.wideningConfirmed);
      const willWiden = widening && !sameWorkspacePath(state.settings.workingDir, state.sessionWorkingDir);
      const response = await fetch('/jarvis/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Jarvis': '1' },
        body: JSON.stringify({
          sessionId: state.sessionId,
          text,
          ...(files.length ? { attachments: files.map(file => ({ name: file.name, text: file.text })) } : {}),
          workingDir: state.settings.workingDir || undefined,
          autoApprove: state.settings.autoApprove,
          model: state.settings.model,
          allowWidening: widening
        }),
        signal: controller.signal
      });
      if (!response.ok) {
        const data = await response.json().catch(() => ({}));
        // The turn never started, so remove the optimistic bubble and give
        // the user their message back instead of losing it.
        userBubble.remove();
        if (explicitText === undefined && !input.value.trim()) {
          input.value = text;
          autoResize();
        }
        if (files.length && !state.attachments.length) {
          state.attachments = files;
          renderAttachChips();
        }
        if (data.code === 'workspace_widening') {
          // The folder changed after the pre-send check, or the server uses a
          // different default. Revert instead of retrying silently.
          state.settings.workingDir = state.defaultWorkingDir || '';
          saveSettings();
          syncSettingsUI();
          const error = new Error('That workspace folder is outside the Studio default. Choose it again in Settings to confirm.');
          error.status = 428;
          throw error;
        }
        const error = new Error(data.error || `HTTP ${response.status}`);
        error.status = response.status;
        throw error;
      }
      // Keep any unconfirmed stop note waiting: it now sits before this new
      // user entry, and the turn-relative check still finds it in the saved
      // transcript without touching the new turn's status.
      if (!response.body) throw new Error('This browser does not support streaming.');
      // The server stored the folder this turn used, and a widening writes a
      // workspace audit line. Keep the local copy and the badge in step.
      state.sessionWorkingDir = state.settings.workingDir || state.sessionWorkingDir;
      if (willWiden) loadAudit();

      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let boundary;
        while ((boundary = buffer.indexOf('\n\n')) >= 0) {
          const chunk = buffer.slice(0, boundary);
          buffer = buffer.slice(boundary + 2);
          handleSseChunk(chunk);
        }
      }
      if (buffer.trim()) handleSseChunk(buffer);
      if (!state.sawFinal && !controller.signal.aborted) {
        addMessage('note', 'The stream ended before a final answer arrived. Try again.');
      }
      state.replaySeq = 0;
    } catch (error) {
      if (error.name !== 'AbortError') {
        if (error.status && error.status < 500) {
          addMessage('error', error.message);
          setStatus('ready', 'Ready');
        } else {
          addMessage('error', `Could not reach Jarvis: ${error.message}. Is the Jarvis Studio server running?`);
          setStatus('error', 'Connection error');
        }
      }
    } finally {
      state.busy = false;
      state.chatController = null;
      updateBusy();
      // A user stop sets its own outcome (Stopped or Already finished); do
      // not let the aborted stream overwrite it with a plain Ready.
      if (!state.sawFinal && !controller.signal.aborted) setStatus('ready', 'Ready');
      if (pendingStopReconcile) reconcilePendingStop();
      loadSessions();
      loadUsage();
      loadMemory();
      maybeResumeListening();
    }
  }

  // ── rejoin a running turn ─────────────────────────────────
  //
  // A page reload drops the SSE stream, but the service keeps the turn alive
  // for a short grace period and buffers its events. Poll that buffer so the
  // answer, the tool cards and any waiting approval come back.

  function stopReplay() {
    if (state.replayTimer) {
      clearTimeout(state.replayTimer);
      state.replayTimer = null;
    }
  }

  async function resumeTurn(sessionId) {
    stopReplay();
    if (!sessionId || state.busy) return;
    let data;
    try {
      data = await api(`/jarvis/events?id=${encodeURIComponent(sessionId)}&since=0`);
    } catch {
      return; // no buffer for this conversation; nothing to rejoin
    }
    if (!data.running || !Array.isArray(data.events) || !data.events.length) return;
    state.busy = true;
    state.sawFinal = false;
    state.replaySeq = 0;
    updateBusy();
    addMessage('note', 'Rejoining the message that was still running.');
    drainReplay(data, { catchUp: true });
    pollReplay(sessionId);
  }

  // The saved transcript already holds these, so the first catch-up must not
  // draw them again. Later polls carry events that happened after the reload,
  // which the transcript cannot contain, so nothing is skipped then.
  const REPLAYED_BY_TRANSCRIPT = new Set(['user', 'assistant_note', 'error', 'delta']);

  function drainReplay(data, { catchUp = false } = {}) {
    for (const item of data.events || []) {
      if (!item || !item.event || item.seq <= state.replaySeq) continue;
      state.replaySeq = item.seq;
      if (catchUp && REPLAYED_BY_TRANSCRIPT.has(item.event.type)) continue;
      handleEvent(item.event);
    }
  }

  function pollReplay(sessionId) {
    stopReplay();
    state.replayTimer = setTimeout(async () => {
      if (!state.busy || state.sessionId !== sessionId) return;
      let data;
      try {
        data = await api(`/jarvis/events?id=${encodeURIComponent(sessionId)}&since=${state.replaySeq}`);
      } catch {
        state.busy = false;
        updateBusy();
        setStatus('ready', 'Ready');
        return;
      }
      drainReplay(data);
      if (data.running) {
        pollReplay(sessionId);
        return;
      }
      state.busy = false;
      state.replayTimer = null;
      updateBusy();
      if (!state.sawFinal) setStatus('ready', 'Ready');
      loadSessions();
      loadUsage();
    }, 700);
  }

  function handleSseChunk(chunk) {
    const lines = chunk.split(/\r?\n/).filter(line => line.startsWith('data:'));
    if (!lines.length) return;
    const raw = lines.map(line => line.slice(5).trim()).join('\n');
    if (!raw) return;
    let event;
    try { event = JSON.parse(raw); } catch { return; }
    handleEvent(event);
  }

  function announceToScreenReader(message) {
    const announcer = $('statusAnnouncer');
    if (announcer) {
      announcer.textContent = message;
    }
  }

  // Polite announcements: background work (an approval-log export), fallbacks,
  // compaction and toast messages. They must not interrupt the assertive
  // announcements for chat events.
  //
  // A screen reader speaks a live region when its text changes, so writing a
  // second message while the first is still being read cuts the first one off.
  // Write one message at a time and wait long enough for it to be read before
  // the next. A burst (export progress, then its result) keeps the current
  // message and the newest waiting ones, so stale progress is dropped instead
  // of read after the work has finished. Short toasts use the floor; longer
  // sentences get about 300 ms per word, capped so the queue cannot stall.
  const BACKGROUND_DWELL_MS = 1400;
  const BACKGROUND_DWELL_PER_WORD_MS = 300;
  const BACKGROUND_DWELL_MAX_MS = 8000;
  const BACKGROUND_QUEUE_MAX = 4;
  const backgroundQueue = [];
  let backgroundTimer = null;
  let backgroundSpoken = '';

  function backgroundDwell(text) {
    const words = String(text || '').trim().split(/\s+/).filter(Boolean).length;
    return Math.min(
      BACKGROUND_DWELL_MAX_MS,
      Math.max(BACKGROUND_DWELL_MS, words * BACKGROUND_DWELL_PER_WORD_MS)
    );
  }

  function announceInBackground(message) {
    const text = String(message || '').trim();
    const announcer = $('backgroundAnnouncer');
    if (!announcer || !text) return;
    // The same sentence is already on screen or waiting to be spoken; a live
    // region only speaks on a change, so queueing it again would add a silent
    // duplicate (A, B, A in one burst should speak A only once).
    if (text === backgroundSpoken || backgroundQueue.includes(text)) return;
    backgroundQueue.push(text);
    if (backgroundQueue.length > BACKGROUND_QUEUE_MAX) {
      backgroundQueue.splice(0, backgroundQueue.length - BACKGROUND_QUEUE_MAX);
    }
    speakBackground();
  }

  function speakBackground() {
    if (backgroundTimer || !backgroundQueue.length) return;
    const announcer = $('backgroundAnnouncer');
    if (!announcer) return;
    const text = backgroundQueue.shift();
    backgroundSpoken = text;
    announcer.textContent = text;
    backgroundTimer = setTimeout(() => {
      backgroundTimer = null;
      // Once the message has had its reading time and nothing is waiting,
      // clear the region so the identical announcement fired later is a real
      // change again instead of being skipped as a duplicate.
      if (!backgroundQueue.length) {
        backgroundSpoken = '';
        announcer.textContent = '';
      }
      speakBackground();
    }, backgroundDwell(text));
  }

  // The notes after the last user message. A stop is noted once per turn: the
  // local Stop button may have added the temporary unconfirmed note before the
  // server's `stopped` event, and a reload renders the saved transcript before
  // replaying that event, so the event must not add a second bubble.
  function currentTurnNotes() {
    const messages = [...$('messages').children];
    let lastUser = -1;
    for (let i = messages.length - 1; i >= 0; i--) {
      if (messages[i].classList.contains('user')) { lastUser = i; break; }
    }
    return messages.slice(lastUser + 1).filter(node => node.classList.contains('note'));
  }

  function noteText(node) {
    return node.querySelector('.content')?.textContent.trim() || '';
  }

  // How many user messages were sent after this note. A temporary stop note
  // starts with none; once the next turn begins the count identifies which
  // turn in the saved transcript the note still belongs to.
  function userMessagesAfter(node) {
    let count = 0;
    for (let next = node.nextElementSibling; next; next = next.nextElementSibling) {
      if (next.classList.contains('user')) count++;
    }
    return count;
  }

  function hasStopNoteForCurrentTurn() {
    return currentTurnNotes().some(node => noteText(node) === STOP_NOTE);
  }

  function stopNoteForCurrentTurn() {
    return currentTurnNotes().find(node => (
      noteText(node) === STOP_NOTE || noteText(node) === STOP_UNCONFIRMED_NOTE
    )) || null;
  }

  // Find "Stopped by you." in the transcript turn that has `laterUsers` more
  // user messages after it. 0 is the newest turn. Counting from the end also
  // works when the server has trimmed older transcript entries.
  function transcriptHasStopNote(transcript, laterUsers = 0) {
    const entries = Array.isArray(transcript) ? transcript : [];
    let usersLeft = Math.max(0, laterUsers);
    let scanning = usersLeft === 0;
    for (let i = entries.length - 1; i >= 0; i--) {
      const entry = entries[i];
      if (entry.type === 'user') {
        if (scanning) return false;
        usersLeft -= 1;
        if (usersLeft === 0) scanning = true;
        continue;
      }
      if (scanning && entry.type === 'note' && entry.text === STOP_NOTE) return true;
    }
    return false;
  }

  // An unconfirmed stop may still reach the server later. One check reads the
  // saved transcript and reports whether the page moved on, the check should
  // be retried, or the stop note was found and applied.
  async function checkSavedStopNote(sessionId, note) {
    if (state.sessionId !== sessionId || !note.isConnected) return 'moved';
    // A replayed `stopped` event already confirmed this note; do not fetch the
    // transcript or announce the same stop a second time.
    if (noteText(note) === STOP_NOTE) return 'done';
    let data;
    try {
      data = await api(`/jarvis/session?id=${encodeURIComponent(sessionId)}`);
    } catch {
      return 'retry';
    }
    if (state.sessionId !== sessionId || !note.isConnected) return 'moved';
    if (noteText(note) === STOP_NOTE) return 'done';
    const laterUsers = userMessagesAfter(note);
    if (!transcriptHasStopNote(data.session && data.session.transcript, laterUsers)) return 'retry';
    const content = note.querySelector('.content');
    if (content) content.textContent = STOP_NOTE;
    // Only the newest, idle turn owns the assertive status. An older note
    // confirmed behind a new turn updates quietly, but still tells a screen
    // reader who heard the earlier "Stop not confirmed" that it is settled.
    if (laterUsers === 0 && !state.busy) {
      setStatus('ready', 'Stopped');
      announceToScreenReader('Stopped');
    } else {
      announceInBackground('Earlier stop confirmed');
    }
    return 'done';
  }

  // The note that is still awaiting confirmation. It is tracked from the first
  // timed check, so a send or visibility check made during those checks also
  // sees it. It stays armed when the next turn starts; the turn-relative
  // lookup above still finds the old stop note after the new user entry.
  let pendingStopReconcile = null;

  async function reconcileUnconfirmedStop(sessionId, note) {
    const pending = { sessionId, note };
    pendingStopReconcile = pending;
    for (const wait of STOP_RECONCILE_DELAYS_MS) {
      if (wait) {
        await new Promise(resolve => setTimeout(resolve, wait));
      }
      if (pendingStopReconcile !== pending) return;
      const outcome = await checkSavedStopNote(sessionId, note);
      if (outcome !== 'retry') {
        if (pendingStopReconcile === pending) pendingStopReconcile = null;
        return;
      }
    }
  }

  async function reconcilePendingStop() {
    const pending = pendingStopReconcile;
    if (!pending) return;
    const outcome = await checkSavedStopNote(pending.sessionId, pending.note);
    if (pendingStopReconcile !== pending) return;
    if (outcome !== 'retry'
      || state.sessionId !== pending.sessionId
      || !pending.note.isConnected
      || noteText(pending.note) === STOP_NOTE) {
      pendingStopReconcile = null;
    }
  }

  function reconcilePendingStopOnVisible() {
    if (document.hidden) return;
    return reconcilePendingStop();
  }

  document.addEventListener('visibilitychange', reconcilePendingStopOnVisible);

  function handleEvent(event) {
    switch (event.type) {
      case 'status':
        setStatus(event.state === 'working' ? 'working' : event.state === 'idle' ? 'ready' : 'thinking', event.text || 'Working…');
        if (event.text) announceToScreenReader(event.text);
        break;
      case 'session':
        if (event.id) {
          state.sessionId = event.id;
          localStorage.setItem(LAST_SESSION_KEY, event.id);
        }
        break;
      case 'assistant_note':
        addMessage('note', event.text);
        break;
      case 'tool_start':
        addToolCard(event);
        if (state.settings.announce) speak(`Running ${event.name.replace(/[._]/g, ' ')}`);
        announceToScreenReader(`Started ${event.name.replace(/[._]/g, ' ')}`);
        break;
      case 'tool_end':
        updateToolCard(event);
        if (!event.ok) announceToScreenReader(`${event.name} failed`);
        break;
      case 'approval_request':
        addApprovalCard(event);
        updateApprovalBadge();
        announceToScreenReader(`Approval needed: ${event.label || 'Action required'}`);
        break;
      case 'approval_auto':
        // A tool the user allowed on purpose does not need a bubble for every
        // call: the card badge and the Approval log already record it. The
        // session-wide switch is wider, so it keeps saying so each time.
        if (!event.perTool) addMessage('note', `Auto-approved: ${event.label || event.tool || 'action'}.`);
        // The sidebar badge is visible even when the log is closed, so refresh
        // it for every decision. `loadAudit` re-renders the list only when the
        // modal is open.
        loadAudit();
        updateApprovalBadge();
        announceToScreenReader(event.perTool ? `${event.tool || 'Action'} ran without asking, as you allowed` : 'Action auto-approved');
        break;
      case 'approval_result':
        finishApproval(event);
        if (Array.isArray(event.autoApproveTools)) {
          state.autoApproveTools = event.autoApproveTools;
          renderAllowedTools();
        }
        loadAudit();
        updateApprovalBadge();
        announceToScreenReader(event.approved
          ? 'Approved'
          : event.decidedBy === 'timeout'
            ? 'Timed out'
            : event.decidedBy === 'cancelled' ? 'Cancelled' : 'Denied');
        break;
      case 'model':
        state.activeModel = event.model || '';
        updateModelChip();
        break;
      case 'model_fallback':
        addMessage('note', `Free-model fallback: ${shortModel(event.from)} → ${shortModel(event.to)}${event.reason ? ` (${event.reason})` : ''}.`);
        // Informational, not urgent: do not interrupt an approval or error.
        announceInBackground('Switching to fallback model');
        break;
      case 'compacted':
        addMessage('note', `Context compacted to fit the model window (${event.before} → ${event.after} tokens).`);
        announceInBackground('Context compacted');
        break;
      case 'context':
        updateContextMeter(event);
        break;
      case 'memory':
        $('memoryCount').textContent = String(event.count || 0);
        break;
      case 'delta':
        appendToLastAssistant(event.text);
        break;
      case 'final': {
        state.sawFinal = true;
        // The answer was already streamed token by token. Replace its text
        // with the final version instead of adding a second bubble.
        const last = $('messages').lastElementChild;
        const streamed = last && last.classList.contains('assistant') ? last.querySelector('.content') : null;
        if (streamed) streamed.innerHTML = renderMarkdown(event.text);
        else addMessage('assistant', event.text, { model: event.model });
        speak(event.text);
        setStatus('ready', 'Ready');
        if (event.limitReached) toast('Step limit reached. Ask Jarvis to continue if needed.');
        break;
      }
      case 'stopped': {
        // A replay can reach a page that already added the temporary
        // "Stop not confirmed" note. Confirm that note in place instead of
        // adding a second one.
        const note = stopNoteForCurrentTurn();
        if (!note) {
          addMessage('note', STOP_NOTE);
          announceToScreenReader('Stopped');
        } else if (noteText(note) !== STOP_NOTE) {
          const content = note.querySelector('.content');
          if (content) content.textContent = STOP_NOTE;
          setStatus('ready', 'Stopped');
          announceToScreenReader('Stopped');
        }
        // An event for the newest turn confirms only a note from that turn;
        // keep an older waiting note armed behind the new user entry.
        if (pendingStopReconcile
          && userMessagesAfter(pendingStopReconcile.note) === 0) {
          pendingStopReconcile = null;
        }
        break;
      }
      case 'error':
        addMessage('error', event.message || 'Jarvis failed.');
        announceToScreenReader(`Error: ${event.message || 'Unknown error'}`);
        break;
      case 'done':
        break;
      default:
        break;
    }
  }

  function stopChat() {
    if (!state.busy) return;
    stopReplay();
    const sessionId = state.sessionId;
    // Aborting the chat stream also closes the SSE response, so the server's
    // approval_result for a waiting card cannot reach this page. Close the
    // cards here; the stop request records the same cancelled decision.
    const waiting = [...state.approvalCards.keys()];
    for (const id of waiting) finishApproval({ id, approved: false, decidedBy: 'cancelled' });
    if (waiting.length) {
      updateApprovalBadge();
      announceToScreenReader('Approval cancelled');
    }
    try { state.chatController?.abort(); } catch { /* already gone */ }
    state.busy = false;
    updateBusy();
    const apply = data => {
      // The page moved on while the stop request was in flight; do not touch
      // the new turn or another conversation.
      if (state.sessionId !== sessionId || state.busy) return;
      if (data && data.unconfirmed) {
        // A timed-out or failed stop may never have reached the server, or the
        // turn may have finished first. Do not claim Stopped.
        if (hasStopNoteForCurrentTurn()) {
          setStatus('ready', 'Stopped');
          return;
        }
        setStatus('ready', 'Stop not confirmed');
        const note = addMessage('note', STOP_UNCONFIRMED_NOTE);
        announceToScreenReader('Stop not confirmed');
        reconcileUnconfirmedStop(sessionId, note);
        return;
      }
      if (data && data.stopped === false) {
        // The turn finished before the stop reached the server, so no stop
        // note was saved. Keep the answer and say it had already finished
        // instead of leaving a local-only "Stopped by you." note.
        const done = () => {
          if (state.sessionId !== sessionId || state.busy) return;
          setStatus('ready', 'Already finished');
          announceToScreenReader('The answer had already finished');
        };
        if (!state.sawFinal) Promise.resolve(openSession(sessionId)).then(done);
        else done();
        return;
      }
      setStatus('ready', 'Stopped');
      if (!hasStopNoteForCurrentTurn()) {
        addMessage('note', STOP_NOTE);
        // The aborted stream may never deliver the server's `stopped` event,
        // so say it here; the event handler skips a note already in.
        announceToScreenReader('Stopped');
      }
    };
    const stopController = new AbortController();
    const stopTimer = setTimeout(() => stopController.abort(), STOP_TIMEOUT_MS);
    post('/jarvis/stop', { sessionId }, { signal: stopController.signal })
      .then(data => {
        clearTimeout(stopTimer);
        if (waiting.length) loadAudit();
        apply(data);
      })
      .catch(() => {
        clearTimeout(stopTimer);
        if (waiting.length) loadAudit();
        // A hung or failed stop request never proves the server stopped the
        // turn, so report it as unconfirmed instead of claiming Stopped.
        apply({ unconfirmed: true });
      });
  }

  // ── models / tools / memory ───────────────────────────────

  async function loadConfig() {
    try {
      const status = await api('/jarvis/status');
      state.models = status.models || [];
      state.defaultWorkingDir = status.workingDir || '';
      state.approvalTimeoutMs = Number(status.approvalTimeoutMs) || state.approvalTimeoutMs;
      applyLimits(status.limits || {});
      if (!state.settings.workingDir) {
        state.settings.workingDir = status.workingDir || '';
        saveSettings();
      }
      $('sideVersion').textContent = status.version ? `Jarvis Studio · v${status.version}` : 'Jarvis Studio';
      renderModels();
      updateModelChip();
      updateWorkspaceHint();
      const tools = await api('/jarvis/tools');
      state.tools = tools.tools || [];
      renderTools();
      $('memoryCount').textContent = String(status.memory || 0);
    } catch (error) {
      addMessage('error', `The Jarvis engine is not reachable: ${error.message}`);
      setStatus('error', 'Offline');
    }
  }

  function renderModels() {
    const select = $('modelSelect');
    select.innerHTML = '<option value="auto">Auto · best free model (recommended)</option>';
    const groups = new Map();
    for (const model of state.models) {
      const key = model.provider;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(model);
    }
    for (const [provider, models] of groups) {
      const group = document.createElement('optgroup');
      group.label = models[0].providerName || provider;
      for (const model of models) {
        const option = document.createElement('option');
        option.value = model.id;
        option.textContent = `${model.label}${model.free ? ' · free' : ''}${model.tools ? '' : ' · no tools'}`;
        group.appendChild(option);
      }
      select.appendChild(group);
    }
    select.value = state.models.some(item => item.id === state.settings.model) ? state.settings.model : 'auto';
    if (select.value !== state.settings.model) {
      state.settings.model = select.value;
      saveSettings();
    }
  }

  function renderTools() {
    const list = $('toolList');
    $('toolCount').textContent = String(state.tools.length);
    list.innerHTML = state.tools.map(tool => {
      const unavailable = tool.available === false;
      const reason = unavailable ? (tool.unavailableReason || 'Not available on this machine') : '';
      const title = unavailable
        ? `${tool.description || tool.name} — ${reason}`
        : (tool.description || '');
      return `
      <div class="tool-row${unavailable ? ' unavailable' : ''}" title="${escapeHtml(title)}">
        <span class="risk ${escapeHtml(tool.risk || 'low')}"></span>
        <span class="name">${escapeHtml(tool.name)}</span>
        <span class="cat">${escapeHtml(unavailable ? 'unavailable' : (tool.category || ''))}</span>
        ${unavailable ? `<span class="sr-only"> ${escapeHtml(reason)}</span>` : ''}
      </div>`;
    }).join('');
  }

  async function loadMemory() {
    try {
      const data = await api('/jarvis/memory');
      state.memory = data.facts || [];
      $('memoryCount').textContent = String(state.memory.length);
      if (!$('memoryModal').hidden) renderMemory();
    } catch { /* memory is optional */ }
  }

  async function loadUsage() {
    try {
      const data = await api(`/jarvis/usage?days=${encodeURIComponent(state.usageRange)}`);
      if (data) {
        const today = data.today || {};
        const total = data.total || {};
        $('todayTokens').textContent = formatNumber(today.totalTokens || 0);
        $('todayTurns').textContent = formatNumber(today.turns || 0);
        $('todayToolCalls').textContent = formatNumber(today.toolCalls || 0);
        $('totalTokens').textContent = formatNumber(total.totalTokens || 0);
        $('totalTurns').textContent = formatNumber(total.turns || 0);
        $('totalToolCalls').textContent = formatNumber(total.toolCalls || 0);
        $('totalSessions').textContent = formatNumber(data.sessions || 0);
        renderUsageTrend(data.days, data.range || state.usageRange);
      }
    } catch { /* usage is optional */ }
  }

  function weekdayLabel(dateKey) {
    const parts = String(dateKey || '').split('-').map(Number);
    if (parts.length !== 3 || parts.some(part => !Number.isFinite(part))) return String(dateKey || '');
    return new Date(parts[0], parts[1] - 1, parts[2]).toLocaleDateString([], { weekday: 'short' });
  }

  function shortDateLabel(dateKey) {
    const parts = String(dateKey || '').split('-').map(Number);
    if (parts.length !== 3 || parts.some(part => !Number.isFinite(part))) return String(dateKey || '');
    return new Date(parts[0], parts[1] - 1, parts[2]).toLocaleDateString([], { month: 'short', day: 'numeric' });
  }

  function renderUsageTrend(days, range = state.usageRange) {
    const container = $('usageTrend');
    if (!container) return;
    container.innerHTML = '';
    // A month of rows needs a tighter layout and a date label, not a weekday.
    const dense = Number(range) > 14;
    container.classList.toggle('dense', dense);
    const title = $('usageTrendTitle');
    if (title) title.textContent = `Last ${Number(range) || state.usageRange} days`;
    if (!Array.isArray(days) || !days.length) {
      container.innerHTML = '<div class="side-empty">No usage yet.</div>';
      return;
    }
    const todayKey = (() => {
      const now = new Date();
      return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
    })();
    const max = Math.max(1, ...days.map(day => Number(day.totalTokens) || 0));
    for (const day of days) {
      const tokens = Number(day.totalTokens) || 0;
      const row = document.createElement('div');
      row.className = 'trend-row';
      row.title = `${day.date}: ${tokens.toLocaleString()} tokens`;
      const label = document.createElement('span');
      label.className = 'trend-label';
      label.textContent = day.date === todayKey ? 'Today' : (dense ? shortDateLabel(day.date) : weekdayLabel(day.date));
      const bar = document.createElement('span');
      bar.className = 'trend-bar';
      const fill = document.createElement('span');
      fill.className = 'trend-fill';
      fill.style.width = `${tokens ? Math.max(4, Math.round(tokens / max * 100)) : 0}%`;
      bar.appendChild(fill);
      const value = document.createElement('span');
      value.className = 'trend-value';
      value.textContent = formatNumber(tokens);
      row.append(label, bar, value);
      container.appendChild(row);
    }
  }

  function formatNumber(num) {
    if (num >= 1000000) return (num / 1000000).toFixed(1) + 'M';
    if (num >= 1000) return (num / 1000).toFixed(1) + 'K';
    return String(num);
  }

  function renderMemory() {
    const list = $('memoryList');
    const search = $('memorySearch')?.value?.toLowerCase() || '';
    const sort = $('memorySort')?.value || 'newest';
    let facts = [...state.memory];

    // Filter by search query
    if (search) {
      facts = facts.filter(f => f.text.toLowerCase().includes(search));
    }

    // Sort
    if (sort === 'newest') facts.sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
    else if (sort === 'oldest') facts.sort((a, b) => new Date(a.createdAt) - new Date(b.createdAt));
    else if (sort === 'az') facts.sort((a, b) => a.text.localeCompare(b.text));
    else if (sort === 'za') facts.sort((a, b) => b.text.localeCompare(a.text));

    if (!facts.length) {
      list.innerHTML = state.memory.length ? '<div class="memory-empty">No facts match your search.</div>' : '<div class="memory-empty">Nothing remembered yet.</div>';
      return;
    }
    list.innerHTML = '';
    for (const fact of facts) {
      const item = document.createElement('div');
      item.className = 'memory-item';
      item.innerHTML = `
        <div class="text">${escapeHtml(fact.text)}<small>${relativeTime(fact.createdAt)}</small></div>
        <div class="memory-actions">
          <button type="button" class="edit-btn" title="Edit">✎</button>
          <button type="button" class="delete-btn" title="Forget">✕</button>
        </div>`;
      item.querySelector('.delete-btn').addEventListener('click', async () => {
        try {
          await post('/jarvis/memory', { action: 'forget', id: fact.id });
          await loadMemory();
          renderMemory();
        } catch (error) {
          toast(`Could not forget: ${error.message}`);
        }
      });
      item.querySelector('.edit-btn').addEventListener('click', async () => {
        const newText = prompt('Edit fact:', fact.text);
        if (newText !== null && newText.trim() !== '' && newText !== fact.text) {
          try {
            await post('/jarvis/memory', { action: 'edit', id: fact.id, newText: newText.trim() });
            await loadMemory();
            renderMemory();
            toast('Fact updated.');
          } catch (error) {
            toast(`Could not edit: ${error.message}`);
          }
        }
      });
      list.appendChild(item);
    }
  }

  async function addMemory() {
    const input = $('memoryInput');
    const text = input.value.trim();
    if (!text) return;
    try {
      await post('/jarvis/memory', { action: 'add', text });
      input.value = '';
      await loadMemory();
      renderMemory();
      toast('Remembered.');
    } catch (error) {
      toast(`Could not save: ${error.message}`);
    }
  }

  // ── approval log ──────────────────────────────────────────

  let auditRequest = 0;

  function auditKey(entry) {
    return [entry.at, entry.approvalId, entry.tool, entry.summary, entry.decidedBy].join('|');
  }

  // New decisions arrive at the front of the log, so an offset-based next page
  // can overlap the rows already on screen. Keep the first copy of each one.
  function mergeAudit(existing, incoming) {
    const seen = new Set(existing.map(auditKey));
    const merged = existing.slice();
    for (const entry of incoming) {
      const key = auditKey(entry);
      if (seen.has(key)) continue;
      seen.add(key);
      merged.push(entry);
    }
    return merged;
  }

  async function loadAudit({ append = false } = {}) {
    const request = ++auditRequest;
    try {
      // A closed panel only needs the whole-log total for the badge, so ask
      // for a count-only response instead of a page. Opening the panel loads
      // the rows.
      const panelOpen = !$('auditModal').hidden;
      const offset = append ? state.audit.length : 0;
      const limit = panelOpen ? AUDIT_PAGE : 1;
      const params = auditParams(limit, offset);
      if (!panelOpen) params.set('countOnly', '1');
      const data = await api('/jarvis/audit?' + params.toString());
      // A newer refresh (the next page, a decision or a filter change) wins.
      if (request !== auditRequest) return;
      const page = data.entries || [];
      state.auditTotal = Number.isFinite(Number(data.total)) ? Number(data.total) : state.audit.length;
      if (panelOpen) {
        state.audit = append ? mergeAudit(state.audit, page) : page;
        state.auditMatched = Number.isFinite(Number(data.matched)) ? Number(data.matched) : state.audit.length;
      }
      updateAuditCounts();
      if (panelOpen) renderAudit();
    } catch (error) {
      if (request === auditRequest) toast(`Could not load the approval log: ${error.message}`);
    }
  }

  function auditParams(limit, offset) {
    const { approved, auto } = state.auditFilter;
    const params = new URLSearchParams({
      limit: String(limit),
      offset: String(offset)
    });
    // The radios use approved/denied/settings; the API's `outcome` keeps
    // timeouts, cancellations and settings changes out of a denial (and a
    // widening is never an approval).
    if (approved !== 'all') params.set('outcome', approved);
    if (auto !== 'all') params.set('autoApproved', auto === 'auto' ? 'true' : 'false');
    return params;
  }

  // Export covers every decision matching the filters, not only the page on
  // screen. The audit file is capped, so 500 rows per request needs only a few
  // requests. New decisions can shift the offset and repeat a row; auditKey
  // keeps the export free of duplicates without skipping anything.
  async function fetchAllAudit(onProgress) {
    const rows = [];
    const seen = new Set();
    let offset = 0;
    let matched = Infinity;
    while (offset < matched) {
      const data = await api('/jarvis/audit?' + auditParams(AUDIT_PAGE_MAX, offset).toString());
      const page = data.entries || [];
      if (!page.length) break;
      matched = Number.isFinite(Number(data.matched)) ? Number(data.matched) : page.length;
      for (const entry of page) {
        const key = auditKey(entry);
        if (seen.has(key)) continue;
        seen.add(key);
        rows.push(entry);
      }
      offset += page.length;
      if (onProgress) onProgress({ loaded: rows.length, total: matched });
    }
    return rows;
  }

  function updateAuditCounts() {
    const shown = $('auditShown');
    const badge = $('auditCount');
    const matchedEl = $('auditMatched');
    const summary = $('auditSummary');
    const more = $('auditMoreBtn');
    if (shown) shown.textContent = String(state.audit.length);
    if (badge) badge.textContent = String(state.auditTotal);
    if (matchedEl) matchedEl.textContent = String(state.auditMatched);
    if (summary) {
      summary.title = `${state.audit.length} shown, ${state.auditMatched} match the current filters, `
        + `${state.auditTotal} decisions in the whole log.`;
    }
    if (more) {
      const remaining = Math.max(0, state.auditMatched - state.audit.length);
      more.hidden = remaining === 0;
      more.textContent = `Load more (${remaining} left)`;
      more.title = `${remaining} more decision${remaining === 1 ? '' : 's'} match the current filters.`;
    }
  }

  function auditTime(value) {
    const date = new Date(value || '');
    if (Number.isNaN(date.getTime())) return '';
    return date.toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
  }

  // The audit log stores a boolean plus who decided. A timeout, a
  // cancellation or a settings change is not a denial: no person said no.
  // Use one outcome in the panel and in an export.
  function auditState(entry) {
    if (entry.outcome === 'cleared' || entry.label === 'Per-tool approvals cleared') {
      return { text: 'cleared', className: 'cleared' };
    }
    if (entry.outcome === 'changed' || entry.label === 'Workspace widened') {
      return { text: 'changed', className: 'changed' };
    }
    if (entry.approved === true) return { text: 'approved', className: 'approved' };
    if (entry.decidedBy === 'timeout') return { text: 'timed out', className: 'timeout' };
    if (entry.decidedBy === 'cancelled') return { text: 'cancelled', className: 'cancelled' };
    return { text: 'denied', className: 'denied' };
  }

  function renderAudit() {
    const list = $('auditList');
    if (!state.audit.length) {
      list.innerHTML = '<div class="audit-empty">No approval decisions yet. Risky actions ask here first.</div>';
      return;
    }
    list.innerHTML = state.audit.map(entry => {
      const outcome = auditState(entry);
      const by = String(entry.decidedBy || 'unknown');
      const byLabel = by === 'auto-approve' ? '<span class="auto">auto-approved</span>' : escapeHtml(by);
      const meta = [];
      if (entry.label) meta.push(escapeHtml(entry.label));
      if (entry.category) meta.push(escapeHtml(entry.category));
      meta.push(byLabel);
      const summary = String(entry.summary || entry.label || 'Risky action');
      const shown = summary.length > 500 ? `${summary.slice(0, 500)}…` : summary;
      return `
        <div class="audit-item ${outcome.className}">
          <div class="audit-head">
            <span class="audit-state">${outcome.text}</span>
            ${entry.tool ? `<span class="audit-tool">${escapeHtml(entry.tool)}</span>` : ''}
            <span class="audit-when" title="${escapeHtml(entry.at || '')}">${escapeHtml(auditTime(entry.at))}</span>
          </div>
          <div class="audit-summary">${escapeHtml(shown)}</div>
          <div class="audit-meta">${meta.join(' · ')}</div>
        </div>`;
    }).join('');
  }

  let auditExporting = false;

  // Excel, LibreOffice and Sheets treat these leading characters as a formula
  // even inside a quoted CSV cell. A leading apostrophe keeps the text literal.
  function csvCell(value) {
    const text = String(value ?? '');
    return /^[=+\-@\t\r]/.test(text) ? `'${text}` : text;
  }

  // The panel shows local times, so the file name uses local time too. A UTC
  // stamp could disagree with the rows inside the file around midnight.
  function localExportStamp(date = new Date()) {
    const pad = value => String(value).padStart(2, '0');
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
      + `T${pad(date.getHours())}-${pad(date.getMinutes())}-${pad(date.getSeconds())}`;
  }

  // The file name carries the active filters so two exports are easy to tell
  // apart. An unfiltered export keeps the short `jarvis-audit-<stamp>` shape.
  function auditExportName(format) {
    const { approved, auto } = state.auditFilter;
    const parts = ['jarvis', 'audit'];
    if (approved !== 'all') parts.push(approved);
    if (auto !== 'all') parts.push(auto);
    parts.push(localExportStamp());
    return `${parts.join('-')}.${format}`;
  }

  async function exportAudit(format) {
    if (auditExporting) return;
    const buttons = [$('auditExportJson'), $('auditExportCsv')];
    const labels = buttons.map(button => button.textContent);
    const progressEl = $('auditExportProgress');
    auditExporting = true;
    // A full log takes several requests; say so instead of leaving two greyed
    // buttons that look stalled. The export uses the polite background region
    // so its progress cannot interrupt a chat announcement, while aria-busy
    // marks the controls as busy.
    for (const button of buttons) {
      button.disabled = true;
      button.setAttribute('aria-busy', 'true');
      button.textContent = 'Exporting…';
    }
    if (progressEl) {
      progressEl.hidden = false;
      progressEl.textContent = 'Exporting approval log…';
    }
    announceInBackground('Exporting approval log');
    try {
      const entries = await fetchAllAudit(({ loaded, total }) => {
        const text = `Exporting ${loaded} of ${total} decisions…`;
        if (progressEl) progressEl.textContent = text;
        announceInBackground(text);
      });
      if (!entries.length) {
        toast('No approval decisions match the current filters.');
        return;
      }
      const rows = entries.map(entry => ({
        at: entry.at || '',
        outcome: auditState(entry).text,
        decidedBy: entry.decidedBy || 'unknown',
        tool: entry.tool || '',
        category: entry.category || '',
        label: entry.label || '',
        summary: entry.summary || '',
        note: entry.note || ''
      }));
      if (format === 'json') {
        const blob = new Blob([JSON.stringify(rows, null, 2)], { type: 'application/json' });
        downloadBlob(blob, auditExportName('json'));
      } else {
        const header = ['at', 'outcome', 'decidedBy', 'tool', 'category', 'label', 'summary', 'note'];
        const lines = [header.join(',')];
        for (const row of rows) {
          lines.push(header.map(h => '"' + csvCell(row[h]).replace(/"/g, '""') + '"').join(','));
        }
        const blob = new Blob([lines.join('\n')], { type: 'text/csv' });
        downloadBlob(blob, auditExportName('csv'));
      }
      const message = `Exported ${rows.length} decisions as ${format.toUpperCase()}.`;
      toast(message);
    } catch (error) {
      toast(`Could not export the approval log: ${error.message}`);
    } finally {
      auditExporting = false;
      if (progressEl) {
        progressEl.hidden = true;
        progressEl.textContent = '';
      }
      buttons.forEach((button, index) => {
        button.disabled = false;
        button.removeAttribute('aria-busy');
        button.textContent = labels[index];
      });
    }
  }

  function downloadBlob(blob, filename) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.click();
    URL.revokeObjectURL(url);
  }

  // ── speech output ─────────────────────────────────────────

  function cleanForSpeech(text) {
    return String(text || '')
      .replace(/```[\s\S]*?```/g, ' code block. ')
      .replace(/`([^`]+)`/g, '$1')
      .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
      .replace(/https?:\/\/\S+/g, 'link')
      .replace(/[*_#>|]/g, '')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function setupVoices() {
    if (!('speechSynthesis' in window)) return;
    const populate = () => {
      const voices = window.speechSynthesis.getVoices();
      if (!voices.length) return;
      state.voices = voices;
      const select = $('voiceSelect');
      const previous = state.settings.voiceURI;
      select.innerHTML = '<option value="">System default</option>';
      const sorted = [...voices].sort((a, b) => {
        const score = voice => {
          let value = 0;
          if (/en-GB/i.test(voice.lang)) value += 4;
          if (/en-IN/i.test(voice.lang)) value += 3;
          if (/^en/i.test(voice.lang)) value += 1;
          if (/george|ryan|daniel|david|mark|guy|christopher|james/i.test(voice.name)) value += 5;
          if (/zira|susan|hazel|female/i.test(voice.name)) value -= 2;
          if (voice.localService) value += 1;
          return value;
        };
        return score(b) - score(a);
      });
      for (const voice of sorted) {
        const option = document.createElement('option');
        option.value = voice.voiceURI;
        option.textContent = `${voice.name} (${voice.lang})${voice.localService ? '' : ' · online'}`;
        select.appendChild(option);
      }
      if (previous && voices.some(voice => voice.voiceURI === previous)) select.value = previous;
      else {
        select.value = sorted[0]?.voiceURI || '';
        state.settings.voiceURI = select.value;
        saveSettings();
      }
    };
    populate();
    window.speechSynthesis.addEventListener('voiceschanged', populate);
  }

  function speak(text) {
    if (!state.settings.speak || !('speechSynthesis' in window)) {
      maybeResumeListening();
      return;
    }
    const clean = cleanForSpeech(text);
    if (!clean) {
      maybeResumeListening();
      return;
    }
    window.speechSynthesis.cancel();
    const generation = ++state.speechGeneration;
    state.speaking = true;
    $('stopSpeakBtn').hidden = false;
    const parts = [];
    let remaining = clean.length > 2600 ? clean.slice(0, 2600) + '. The rest is on screen.' : clean;
    while (remaining.length) {
      const cut = remaining.slice(0, 230);
      const lastStop = Math.max(cut.lastIndexOf('. '), cut.lastIndexOf('? '), cut.lastIndexOf('! '));
      const end = remaining.length <= 230 ? remaining.length : (lastStop > 80 ? lastStop + 1 : 230);
      parts.push(remaining.slice(0, end).trim());
      remaining = remaining.slice(end).trim();
    }
    let pending = parts.length;
    const done = () => {
      pending -= 1;
      if (pending > 0 || generation !== state.speechGeneration) return;
      state.speaking = false;
      $('stopSpeakBtn').hidden = true;
      // Hands-free mode resumes the microphone only after the reply is heard,
      // so Jarvis never records its own voice or cuts its own answer short.
      maybeResumeListening();
    };
    const voice = state.voices.find(item => item.voiceURI === state.settings.voiceURI);
    for (const part of parts) {
      const utterance = new SpeechSynthesisUtterance(part);
      utterance.rate = Number(state.settings.rate) || 1;
      utterance.pitch = 0.92;
      utterance.volume = 1;
      if (voice) utterance.voice = voice;
      else utterance.lang = state.settings.lang || 'en-IN';
      utterance.onend = done;
      utterance.onerror = done;
      window.speechSynthesis.speak(utterance);
    }
    if (!pending) {
      state.speaking = false;
      $('stopSpeakBtn').hidden = true;
      maybeResumeListening();
    }
  }

  function cancelSpeech() {
    state.speechGeneration += 1;
    state.speaking = false;
    $('stopSpeakBtn').hidden = true;
    if ('speechSynthesis' in window) window.speechSynthesis.cancel();
  }

  function maybeResumeListening() {
    if (!state.settings.handsFree || state.busy || state.listening || state.speaking) return;
    clearTimeout(state.resumeTimer);
    state.resumeTimer = setTimeout(() => {
      if (!state.settings.handsFree || state.busy || state.listening || state.speaking) return;
      startListening(true);
    }, 500);
  }

  // ── speech input ──────────────────────────────────────────

  function setupRecognition() {
    const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SpeechRecognition) {
      $('micBtn').disabled = true;
      $('micBtn').title = 'Voice input needs Chrome or Edge';
      $('voiceHint').textContent = 'Voice input needs Chrome or Edge';
      return;
    }
    const recognition = new SpeechRecognition();
    recognition.continuous = true;
    recognition.interimResults = true;
    recognition.lang = state.settings.lang || 'en-IN';
    recognition.maxAlternatives = 1;

    recognition.onstart = () => {
      state.listening = true;
      state.recognitionBackoff = 1; // Reset backoff on successful start
      $('micBtn').classList.add('listening');
      $('liveBar').hidden = false;
      $('liveText').textContent = state.settings.wakeWord ? 'Listening… say "Jarvis …"' : 'Listening…';
      setStatus('listening', 'Listening');
      updateBusy();
      // A manual mic press interrupts Jarvis ("barge-in"). An automatic
      // hands-free restart must not cancel the answer being spoken.
      if (!state.autoStart) cancelSpeech();
      beep(620, 0.05);
    };

    recognition.onresult = event => {
      let interim = '';
      let finalText = '';
      for (let i = event.resultIndex; i < event.results.length; i++) {
        const transcript = event.results[i][0].transcript;
        if (event.results[i].isFinal) finalText += transcript + ' ';
        else interim += transcript;
      }
      if (interim) $('liveText').textContent = interim;
      if (finalText.trim()) {
        $('liveText').textContent = finalText.trim();
        handleSpeechFinal(finalText.trim());
      }
    };

    recognition.onerror = event => {
      if (event.error === 'aborted') return;
      if (event.error === 'no-speech') return;
      if (event.error === 'not-allowed' || event.error === 'service-not-allowed') {
        state.keepListening = false;
        state.settings.handsFree = false;
        saveSettings();
        syncSettingsUI();
        toast('Microphone permission was denied. Allow it in the browser settings.');
        showMicBlockedHint();
      } else if (event.error === 'network' || event.error === 'audio-capture') {
        // Capped exponential backoff for transient errors
        state.recognitionBackoff = Math.min((state.recognitionBackoff || 1) * 2, 30);
        const delay = Math.min(state.recognitionBackoff * 1000, 30000);
        toast(`Voice input error: ${event.error}. Retrying in ${Math.ceil(delay / 1000)}s…`);
        setTimeout(() => {
          if (state.keepListening && state.settings.handsFree && !state.busy) {
            startListening(true);
          }
        }, delay);
      } else {
        toast(`Voice input error: ${event.error}`);
      }
      state.listening = false;
      $('micBtn').classList.remove('listening');
      $('liveBar').hidden = true;
      setStatus('ready', 'Ready');
      updateBusy();
    };

    recognition.onend = () => {
      state.listening = false;
      $('micBtn').classList.remove('listening');
      $('liveBar').hidden = true;
      if (!state.busy) setStatus('ready', 'Ready');
      updateBusy();
      if (state.keepListening && state.settings.handsFree && !state.busy) {
        maybeResumeListening();
      }
    };

    state.recognition = recognition;
  }

  function startListening(auto = false) {
    if (!state.recognition) return;
    if (state.busy) {
      if (!auto) toast('Wait for Jarvis to finish, or press Stop.');
      return;
    }
    if (state.listening) return;
    state.keepListening = state.settings.handsFree || !auto;
    state.autoStart = auto;
    try {
      state.recognition.lang = state.settings.lang || 'en-IN';
      state.recognition.start();
    } catch {
      // Chrome throws if start() is called twice; ignore.
    }
  }

  function stopListening() {
    state.keepListening = false;
    try { state.recognition?.stop(); } catch { /* already stopped */ }
    state.listening = false;
    $('micBtn').classList.remove('listening');
    $('liveBar').hidden = true;
    setStatus('ready', 'Ready');
    updateBusy();
  }

  function handleSpeechFinal(text) {
    const wake = /\b(?:hey\s+|ok\s+|hello\s+)?(jarvis|danavam)\b[\s,.:;!-]*(.*)/i;
    const match = text.match(wake);
    if (state.settings.wakeWord) {
      if (match) {
        const rest = (match[2] || '').trim();
        if (rest) {
          state.armedUntil = 0;
          submitSpeech(rest);
        } else {
          state.armedUntil = Date.now() + 15000;
          beep(880, 0.07);
          $('liveText').textContent = 'Yes, Sir? Listening…';
          speak('Yes, Sir?');
        }
        return;
      }
      if (Date.now() < state.armedUntil) {
        state.armedUntil = 0;
        submitSpeech(text);
        return;
      }
      $('liveText').textContent = 'Say “Jarvis …” to send.';
      return;
    }
    submitSpeech(text);
  }

  function submitSpeech(text) {
    const clean = String(text || '').trim();
    if (!clean) return;
    if (state.settings.handsFree) {
      // Pause the microphone while the answer is produced.
      state.keepListening = false;
      try { state.recognition.stop(); } catch { /* already stopped */ }
    }
    sendMessage(clean);
  }

  // ── tiny audio cue ────────────────────────────────────────

  function beep(frequency, duration) {
    try {
      const AudioContext = window.AudioContext || window.webkitAudioContext;
      if (!AudioContext) return;
      const context = new AudioContext();
      const oscillator = context.createOscillator();
      const gain = context.createGain();
      oscillator.type = 'sine';
      oscillator.frequency.value = frequency;
      gain.gain.value = 0.035;
      oscillator.connect(gain);
      gain.connect(context.destination);
      oscillator.start();
      oscillator.stop(context.currentTime + duration);
      oscillator.onended = () => context.close().catch(() => {});
    } catch { /* audio is optional */ }
  }

  // ── settings UI ───────────────────────────────────────────

  function syncSettingsUI() {
    $('speakInput').checked = state.settings.speak !== false;
    $('handsFreeInput').checked = state.settings.handsFree === true;
    $('wakeWordInput').checked = state.settings.wakeWord !== false;
    $('announceInput').checked = state.settings.announce === true;
    $('autoApproveInput').checked = state.settings.autoApprove === true;
    $('langSelect').value = state.settings.lang || 'en-IN';
    $('rateInput').value = String(state.settings.rate || 1);
    $('rateValue').textContent = `${Number(state.settings.rate || 1).toFixed(2).replace(/0$/, '')}×`;
    $('voiceSelect').value = state.settings.voiceURI || '';
    $('workingDirInput').value = state.settings.workingDir || '';
    $('voiceToggle').classList.toggle('off', state.settings.speak === false);
    $('voiceToggle').title = state.settings.speak === false ? 'Voice replies are off' : 'Voice replies are on';
    updateBusy();
    updateWorkspaceHint();
    renderAllowedTools();
  }

  function bindSettings() {
    $('modelSelect').addEventListener('change', event => {
      state.settings.model = event.target.value || 'auto';
      saveSettings();
      updateModelChip();
      toast(state.settings.model === 'auto' ? 'Using the free-model waterfall.' : 'Model selected.');
    });

    $('workingDirInput').addEventListener('change', event => {
      const next = event.target.value.trim();
      const previous = state.settings.workingDir;
      if (!confirmWorkspace(next)) {
        event.target.value = previous || state.defaultWorkingDir || '';
        toast('Workspace unchanged.');
        return;
      }
      state.settings.workingDir = next;
      saveSettings();
      updateWorkspaceHint();
      toast('Workspace updated for the next message.');
    });

    $('autoApproveInput').addEventListener('change', event => {
      state.settings.autoApprove = event.target.checked;
      saveSettings();
      if (state.settings.autoApprove) {
        toast('Auto-approve is ON for normal actions. Deletes still ask twice.', 5000);
      }
    });

    $('langSelect').addEventListener('change', event => {
      state.settings.lang = event.target.value;
      saveSettings();
      if (state.recognition) state.recognition.lang = state.settings.lang;
    });

    $('voiceSelect').addEventListener('change', event => {
      state.settings.voiceURI = event.target.value;
      saveSettings();
      speak('Voice selected.');
    });

    $('rateInput').addEventListener('input', event => {
      state.settings.rate = Number(event.target.value);
      $('rateValue').textContent = `${state.settings.rate.toFixed(2).replace(/0$/, '')}×`;
      saveSettings();
    });

    $('speakInput').addEventListener('change', event => {
      state.settings.speak = event.target.checked;
      saveSettings();
      syncSettingsUI();
      if (!state.settings.speak) cancelSpeech();
      else speak('Voice replies on.');
    });

    $('handsFreeInput').addEventListener('change', event => {
      state.settings.handsFree = event.target.checked;
      saveSettings();
      if (state.settings.handsFree) startListening(true);
      else stopListening();
      updateBusy();
    });

    $('wakeWordInput').addEventListener('change', event => {
      state.settings.wakeWord = event.target.checked;
      saveSettings();
    });

    $('announceInput').addEventListener('change', event => {
      state.settings.announce = event.target.checked;
      saveSettings();
    });

    $('clearAllowedToolsBtn').addEventListener('click', async () => {
      if (!state.sessionId) return;
      try {
        const result = await post('/jarvis/approvals/clear', { sessionId: state.sessionId });
        state.autoApproveTools = [];
        renderAllowedTools();
        // Clearing a non-empty list writes its own audit line.
        if (result.cleared && result.cleared.length) await loadAudit();
        toast(result.cleared && result.cleared.length
          ? `Jarvis will ask again for ${result.cleared.join(', ')}.`
          : 'No tools were on the allow list.');
      } catch (error) {
        toast(`Could not clear the list: ${error.message}`);
      }
    });

    $('settingsDone').addEventListener('click', () => closeModal('settingsModal'));
    $('settingsBtn').addEventListener('click', () => { syncSettingsUI(); openModal('settingsModal'); $('modelSelect').focus(); if (window.innerWidth <= 920) toggleSidebar(false); });
    $('modelChip').addEventListener('click', () => { syncSettingsUI(); openModal('settingsModal'); $('modelSelect').focus(); if (window.innerWidth <= 920) toggleSidebar(false); });
    $('voiceToggle').addEventListener('click', () => {
      state.settings.speak = state.settings.speak === false;
      saveSettings();
      syncSettingsUI();
      if (state.settings.speak) speak('Voice replies on.');
      else cancelSpeech();
    });

    $('memoryBtn').addEventListener('click', async () => {
      await loadMemory();
      renderMemory();
      openModal('memoryModal');
      $('memoryInput').focus();
      if (window.innerWidth <= 920) toggleSidebar(false);
    });
    $('memoryAddBtn').addEventListener('click', addMemory);
    $('memoryInput').addEventListener('keydown', event => {
      if (event.key === 'Enter') { event.preventDefault(); addMemory(); }
    });
    $('memorySearch').addEventListener('input', () => renderMemory());
    $('memorySort').addEventListener('change', () => renderMemory());
    $('memoryExportBtn').addEventListener('click', async () => {
      try {
        const data = await api('/jarvis/memory?action=export');
        const blob = new Blob([JSON.stringify(data.facts, null, 2)], { type: 'application/json' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `jarvis-memory-${new Date().toISOString().slice(0, 10)}.json`;
        a.click();
        URL.revokeObjectURL(url);
        toast('Memory exported.');
      } catch (error) {
        toast(`Export failed: ${error.message}`);
      }
    });
    $('memoryImportBtn').addEventListener('click', () => {
      const input = document.createElement('input');
      input.type = 'file';
      input.accept = '.json';
      input.onchange = async e => {
        const file = e.target.files[0];
        if (!file) return;
        try {
          const text = await file.text();
          const facts = JSON.parse(text);
          if (!Array.isArray(facts)) throw new Error('Invalid JSON format: expected array');
          await post('/jarvis/memory', { action: 'import', facts });
          await loadMemory();
          renderMemory();
          toast('Memory imported.');
        } catch (error) {
          toast(`Import failed: ${error.message}`);
        }
      };
      input.click();
    });
    $('memoryForgetAllBtn').addEventListener('click', async () => {
      if (!confirm('Delete ALL facts from memory? This cannot be undone.')) return;
      if (!confirm('Are you absolutely sure? Type "DELETE ALL" to confirm.')) return;
      const input = prompt('Type DELETE ALL to confirm:');
      if (input !== 'DELETE ALL') return toast('Cancelled.');
      try {
        await post('/jarvis/memory', { action: 'forgetAll', confirm: true });
        await loadMemory();
        renderMemory();
        toast('All facts forgotten.');
      } catch (error) {
        toast(`Could not forget all: ${error.message}`);
      }
    });

    $('auditBtn').addEventListener('click', async () => {
      openModal('auditModal');
      await loadAudit();
      renderAudit();
      if (window.innerWidth <= 920) toggleSidebar(false);
    });
    $('auditMoreBtn').addEventListener('click', async event => {
      const button = event.currentTarget;
      button.disabled = true;
      try {
        await loadAudit({ append: true });
      } finally {
        button.disabled = false;
      }
    });
    $('auditRefresh').addEventListener('click', async () => {
      await loadAudit();
      renderAudit();
      toast('Approval log refreshed.');
    });
    $('auditExportJson').addEventListener('click', () => exportAudit('json'));
    $('auditExportCsv').addEventListener('click', () => exportAudit('csv'));
    // Filter radio buttons
    document.querySelectorAll('input[name="auditFilter"]').forEach(input => {
      input.addEventListener('change', () => {
        state.auditFilter.approved = input.value;
        loadAudit();
      });
    });
    document.querySelectorAll('input[name="auditAutoFilter"]').forEach(input => {
      input.addEventListener('change', () => {
        state.auditFilter.auto = input.value;
        loadAudit();
      });
    });
  }

  let lastFocusedElement = null;

  function openModal(id) {
    const modal = $(id);
    modal.hidden = false;
    // Store the currently focused element to restore later
    lastFocusedElement = document.activeElement;
    // Find the first focusable element in the modal
    const focusable = modal.querySelector('button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])');
    if (focusable) {
      focusable.focus();
    }
    // Trap focus within the modal
    modal.addEventListener('keydown', trapFocus);
  }

  function closeModal(id) {
    const modal = $(id);
    modal.hidden = true;
    modal.removeEventListener('keydown', trapFocus);
    // Restore focus to the element that had it before the modal opened
    if (lastFocusedElement && typeof lastFocusedElement.focus === 'function') {
      lastFocusedElement.focus();
    }
    lastFocusedElement = null;
  }

  function trapFocus(event) {
    if (event.key !== 'Tab') return;
    const modal = event.currentTarget.querySelector('.modal') || event.currentTarget;
    if (!modal) return;
    const focusableElements = modal.querySelectorAll('button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])');
    const firstElement = focusableElements[0];
    const lastElement = focusableElements[focusableElements.length - 1];
    if (event.shiftKey) {
      if (document.activeElement === firstElement) {
        event.preventDefault();
        lastElement.focus();
      }
    } else {
      if (document.activeElement === lastElement) {
        event.preventDefault();
        firstElement.focus();
      }
    }
  }

  // ── wiring ────────────────────────────────────────────────

  // Shared by the sidebar button, the backdrop and every place that closes the
  // drawer after a tap. It must stay at module scope: it is called from
  // openSession and the settings handlers too.
  function toggleSidebar(open) {
    const sidebar = $('sidebar');
    const backdrop = $('sidebarBackdrop');
    if (typeof open === 'boolean') {
      sidebar.classList.toggle('open', open);
      backdrop.classList.toggle('visible', open);
    } else {
      sidebar.classList.toggle('open');
      backdrop.classList.toggle('visible');
    }
  }

  function autoResize() {
    const input = $('input');
    input.style.height = 'auto';
    input.style.height = `${Math.min(input.scrollHeight, 190)}px`;
  }

  function bindEvents() {
    $('sendBtn').addEventListener('click', () => sendMessage());
    $('stopBtn').addEventListener('click', stopChat);
    $('stopSpeakBtn').addEventListener('click', cancelSpeech);
    $('micBtn').addEventListener('click', () => {
      if (state.listening) stopListening();
      else startListening(false);
    });
    $('liveCancel').addEventListener('click', stopListening);
    $('input').addEventListener('keydown', event => {
      if (event.key === 'Enter' && !event.shiftKey) {
        event.preventDefault();
        sendMessage();
      }
    });
    $('input').addEventListener('input', autoResize);
    $('newChatBtn').addEventListener('click', () => {
      newSession(true);
      if (window.innerWidth <= 920) toggleSidebar(false);
    });
    $('sessionSearch').addEventListener('input', () => renderSessions());
    $('sidebarToggle').addEventListener('click', () => toggleSidebar());
    $('contextMeter').addEventListener('click', compactContext);
    $('wideChip').addEventListener('click', () => {
      syncSettingsUI();
      openModal('settingsModal');
      $('workingDirInput').focus();
      if (window.innerWidth <= 920) toggleSidebar(false);
    });
    document.querySelectorAll('.range-btn').forEach(button => {
      button.addEventListener('click', () => {
        const days = Number(button.dataset.days) || 7;
        if (days === state.usageRange) return;
        state.usageRange = days;
        document.querySelectorAll('.range-btn').forEach(other => other.classList.toggle('active', other === button));
        loadUsage();
      });
    });
    $('sidebarBackdrop').addEventListener('click', () => toggleSidebar(false));

    document.querySelectorAll('[data-close]').forEach(button => {
      button.addEventListener('click', () => closeModal(button.dataset.close));
    });
    document.querySelectorAll('.modal-backdrop').forEach(backdrop => {
      backdrop.addEventListener('click', event => {
        if (event.target === backdrop) closeModal(backdrop.id);
      });
    });
    document.addEventListener('keydown', event => {
      if (event.key === 'Escape') {
        document.querySelectorAll('.modal-backdrop').forEach(backdrop => {
          if (!backdrop.hidden) closeModal(backdrop.id);
        });
        toggleSidebar(false);
      }
      if ((event.ctrlKey || event.metaKey) && event.key === ' ') {
        event.preventDefault();
        if (state.listening) stopListening();
        else startListening(false);
      }
      // Push-to-talk visual indicator
      if (event.key === ' ' && (event.ctrlKey || event.metaKey)) {
        $('micBtn').classList.add('push-to-talk');
      }
    });
    document.addEventListener('keyup', event => {
      if (event.key === ' ' && (event.ctrlKey || event.metaKey)) {
        $('micBtn').classList.remove('push-to-talk');
      }
    });

    document.querySelectorAll('.quick').forEach(button => {
      button.addEventListener('click', () => {
        if (button.dataset.send) {
          sendMessage(button.dataset.send);
          return;
        }
        $('input').value = button.dataset.prompt || '';
        autoResize();
        $('input').focus();
        if (window.innerWidth <= 920) toggleSidebar(false);
      });
    });

    $('attachBtn').addEventListener('click', () => $('fileInput').click());
    $('fileInput').addEventListener('change', async event => {
      const file = event.target.files?.[0];
      if (!file) return;
      try {
        if (file.size > 2 * 1024 * 1024) {
          toast('That file is larger than 2 MB. Ask Jarvis to read it from disk instead.', 5200);
          return;
        }
        const text = await file.text();
        if (text.includes('\u0000')) {
          toast('That looks like a binary file. Ask Jarvis to read it from disk instead.');
          return;
        }
        if (state.attachments.length >= state.limits.attachments) {
          toast(`You can attach ${state.limits.attachments} files at a time. Remove one first.`, 4600);
          return;
        }
        let body = text;
        let truncated = false;
        if (text.length > state.limits.attachmentChars) {
          // Nothing is written to disk, so the whole file cannot be sent.
          // Offer the start of it rather than refusing outright, and say so
          // in the attachment itself so the model never treats it as whole.
          const ok = window.confirm(
            `${attachmentName(file.name)} is ${text.length.toLocaleString()} characters; an attachment can hold ${state.limits.attachmentChars.toLocaleString()}.\n\n` +
            'Attach the first part only? Jarvis will be told it is a beginning, and can read the rest from disk with its file tools if you give it the path.');
          if (!ok) return;
          body = `${text.slice(0, state.limits.attachmentChars - 200)}\n\n[... truncated: the first ${(state.limits.attachmentChars - 200).toLocaleString()} of ${text.length.toLocaleString()} characters. Ask the user for the full path and read the rest with system.read.]`;
          truncated = true;
        }
        const name = attachmentName(file.name);
        const input = $('input');
        const total = input.value.length + attachmentChars() + body.length + name.length * 2 + 48;
        if (total > state.limits.messageChars) {
          toast(`That file would make the message about ${total.toLocaleString()} characters. The limit is ${state.limits.messageChars.toLocaleString()}. Remove some text or an attachment, or ask Jarvis to read the file from disk.`, 5600);
          return;
        }
        // The file stays beside the box as a chip. The typed text is yours;
        // the server joins the two and the transcript keeps only the name.
        state.attachments.push({ name: truncated ? `${name} (first part)` : name, text: body });
        renderAttachChips();
        if (truncated) toast('Attached the first part of the file. Give Jarvis the path to read the rest.', 5200);
        input.focus();
      } catch (error) {
        toast(`Could not read the file: ${error.message}`);
      } finally {
        event.target.value = '';
      }
    });

    window.addEventListener('beforeunload', () => {
      // Only the stream is dropped. The service keeps the turn alive for a
      // short while so the reloaded page can rejoin it.
      try { state.chatController?.abort(); } catch { /* page is leaving */ }
      stopReplay();
      cancelSpeech();
      stopListening();
    });
  }

  async function init() {
    bindEvents();
    bindSettings();
    setupVoices();
    setupRecognition();
    syncSettingsUI();
    updateModelChip();
    renderWelcome();
    setStatus('ready', 'Ready');
    await loadConfig();
    await loadSessions();
    await loadMemory();
    await loadUsage();
    await loadAudit();

    renderAttachChips();
    const last = localStorage.getItem(LAST_SESSION_KEY);
    if (last && state.sessions.some(session => session.id === last)) {
      await openSession(last);
    } else if (state.sessions.length) {
      await openSession(state.sessions[0].id);
    } else {
      await newSession(false);
    }
    state.booted = true;
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
