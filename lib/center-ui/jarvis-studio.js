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
  // Edge voices are tried again this long after a failed attempt, so one
  // network blip does not keep the flat browser voice for the whole session.
  const EDGE_RETRY_MS = 120000;
  // A 44-byte silent WAV. Playing it on the first real click is what lifts
  // Chrome's "no sound before the user interacts" rule for this window.
  const SILENT_WAV = 'data:audio/wav;base64,UklGRiQAAABXQVZFZm10IBAAAAABAAEAQB8AAIA+AAACABAAZGF0YQAAAAA=';
  // Chrome stops a long utterance after about 15 seconds unless it is nudged.
  const SPEECH_KEEPALIVE_MS = 9000;
  // Nothing started talking after this long: the request was dropped or refused.
  const SPEECH_START_TIMEOUT_MS = 1600;
  // How the answer is cut into spoken chunks while it is still being written.
  // A chunk is a sentence; below the minimum Jarvis waits for more words
  // (so "v1.3.0" is not read as the end of a sentence), above the maximum it
  // cuts at a comma, because one run-on line must not hold up the voice.
  const SPEECH_MIN_CHUNK = 40;
  const SPEECH_MAX_CHUNK = 320;
  // A slow model can pause mid-sentence. After this long with no new words,
  // speak what has arrived so the user does not watch a silent cursor.
  const SPEECH_PAUSE_MS = 2500;
  const SPEECH_PARTIAL_MIN = 20;
  // One request to the Edge voice. The server's own limit is 3000 characters.
  const SPEECH_CHUNK_CHARS = 1200;
  // Past this, the rest of a very long answer is left on screen.
  const SPEECH_ANSWER_CHARS = 4000;
  // Spoken words that arrive while Jarvis is talking or thinking and only ask
  // it to be quiet. They stop the speech (and the turn) instead of becoming a
  // new message. English, Hindi and Hinglish, because the whole utterance has
  // to be one of these to count.
  const STOP_WORDS = [
    'stop', 'stop it', 'stop stop', 'quiet', 'be quiet', 'shut up', 'cancel', 'abort', 'enough',
    'ruko', 'ruk jao', 'rukho', 'chup', 'chup ho ja', 'chup karo', 'band karo', 'bas', 'bas karo', 'rehne do'
  ];
  // How many spoken messages are held while a turn runs. Older ones are kept,
  // the newest extra is dropped, so a long monologue cannot fill the next
  // message with minutes of speech.
  const SPEECH_QUEUE_MAX = 5;
  // How often an open page asks /health whether its code changed on disk.
  const BUILD_CHECK_MS = 30000;
  const DEFAULTS = {
    speak: true,
    ttsEngine: 'edge',
    edgeVoice: '',
    speakLang: 'auto',
    voiceGender: 'Male',
    voiceURI: '',
    rate: 1.0,
    lang: 'en-IN',
    handsFree: false,
    wakeWord: true,
    voiceApproval: true,
    announce: false,
    autoApprove: false,
    workingDir: '',
    model: 'auto'
  };

  const $ = id => document.getElementById(id);
  // Navigation start, so a page asset edited after this tab loaded is seen as
  // newer than the code this page is running.
  const PAGE_LOADED_MS = (typeof performance !== 'undefined' && Number.isFinite(performance.timeOrigin))
    ? performance.timeOrigin
    : Date.now();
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
    // True while the answer being written is also being spoken sentence by
    // sentence, so `final` ends that run instead of saying it all again.
    streamSpeaking: false,
    // What Jarvis is saying right now, lower-cased. The microphone stays on
    // while it talks, so this is what tells its own voice from the user's.
    speakingText: '',
    // Edge neural voices, and when the last attempt to use them failed.
    edgeVoices: [],
    edgeVoiceSource: '',
    edgeFailedAt: 0,
    ttsAudio: null,
    ttsUrl: '',
    // Chrome plays no sound at all - neither an MP3 nor a browser voice -
    // until the window has had one real click or key press. The hands-free
    // window opens without either, so the first answer can be refused. The
    // words are kept here and the speaker button offers them.
    audioUnlocked: false,
    blockedSpeech: '',
    speechKeepAlive: null,
    // The answer being spoken: its chunks, the audio being fetched for the
    // next one, and what is left to cut into chunks.
    stream: null,
    noVoiceWarned: false,
    // Why the Edge voice last failed, shown in the settings panel.
    edgeFailReason: '',
    // What Jarvis calls the user, asked once on the first start and kept by
    // the server in ~/.danavam/jarvis/profile.json.
    profileName: '',
    awaitingName: false,
    // Words heard while a turn was still running. They are sent as the next
    // message the moment Jarvis is free.
    pendingSpeech: [],
    resumeTimer: null,
    armedUntil: 0,
    voices: [],
    toolCards: new Map(),
    approvalCards: new Map(),
    approvalEvents: new Map(),
    desktopFeed: null,
    // The approval the user has started to answer by voice: the first "yes"
    // only arms it, a second one inside the window allows it.
    armedApproval: null,
    wakeLock: null,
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
    build: null,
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

  // ── build freshness ───────────────────────────────────────
  // The server reports the newest Studio source file when it loaded, plus any
  // server module changed since then and the newest page asset on disk now.
  // A changed server module needs a restart; a page asset newer than this tab
  // only needs a reload (static files are served fresh on every request).
  function applyBuildInfo(build) {
    if (!build || typeof build !== 'object') return;
    state.build = build;
    const versionEl = $('sideVersion');
    if (versionEl && build.time) {
      const date = new Date(build.time);
      const stamp = Number.isNaN(date.getTime()) ? String(build.time) : date.toLocaleString();
      versionEl.title = `Build ${stamp}${build.file ? ` · ${build.file}` : ''}`;
    }
    const banner = $('codeBanner');
    const text = $('codeBannerText');
    const button = $('codeReloadBtn');
    if (!banner || !text || !button) return;
    const changed = Array.isArray(build.changed) ? build.changed : [];
    if (build.restartRequired === true || changed.length > 0) {
      const named = changed.map(item => item && item.file).filter(Boolean);
      const which = named.length ? ` (${named.slice(0, 2).join(', ')}${named.length > 2 ? ', …' : ''})` : '';
      text.textContent = `Studio code changed on disk${which}. Restart Danavam Studio, then reload this page.`;
      button.hidden = true;
      banner.hidden = false;
      return;
    }
    const uiTime = build.ui && build.ui.time ? Date.parse(build.ui.time) : NaN;
    if (Number.isFinite(uiTime) && uiTime > PAGE_LOADED_MS) {
      const file = build.ui && build.ui.file ? ` (${build.ui.file})` : '';
      text.textContent = `Studio page code changed on disk${file}. Reload this page to use it.`;
      button.hidden = false;
      banner.hidden = false;
      return;
    }
    banner.hidden = true;
    button.hidden = true;
  }

  async function refreshBuildInfo() {
    try {
      const health = await api('/health');
      if (health && health.build) applyBuildInfo(health.build);
    } catch { /* a stopped or restarting studio is not a code warning */ }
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

    // Inline code is pulled out before the formatting passes so `*`, `**` and
    // URLs inside a code span stay literal; fenced blocks were pulled out above.
    const inlineCode = [];
    text = text.replace(/`([^`\n]+)`/g, (match, code) => {
      inlineCode.push(`<code>${code}</code>`);
      return `\u0000INLINE${inlineCode.length - 1}\u0000`;
    });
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
    text = text.replace(/\u0000INLINE(\d+)\u0000/g, (match, index) => inlineCode[Number(index)] || '');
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
    // The microphone stays usable while Jarvis thinks and talks. What is said
    // then is either a stop, or the next message, held until this turn ends.
    $('micBtn').disabled = !state.recognition;
    $('voiceHint').textContent = state.listening
      ? (state.busy ? 'Listening… say "stop" to interrupt' : 'Listening… say "Jarvis …"')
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

  // ── desktop step feed ─────────────────────────────────────
  //
  // A desktop task can run for minutes while the mouse moves on its own. Its
  // steps go into one growing card instead of a bubble each, so a twenty-step
  // task does not bury the conversation, and the few lines that matter are
  // spoken as well, so hands-free use is not silent.

  const DESKTOP_FEED_MAX_LINES = 60;

  function addDesktopStep(event) {
    const text = String(event.text || '').trim();
    if (!text) return;
    let feed = state.desktopFeed;
    if (!feed || !feed.isConnected) {
      feed = document.createElement('div');
      feed.className = 'desktop-feed';
      feed.setAttribute('aria-label', 'Desktop task steps');
      feed.innerHTML = `
        <div class="desktop-feed-head">
          <span class="dot" aria-hidden="true"></span>
          <span class="label">Desktop task</span>
          <button class="desktop-stop" type="button" title="Stop the desktop task">Stop</button>
        </div>
        <div class="desktop-feed-lines"></div>`;
      feed.querySelector('.desktop-stop').addEventListener('click', () => stopDesktopTask(feed));
      $('messages').appendChild(feed);
      state.desktopFeed = feed;
    }
    const lines = feed.querySelector('.desktop-feed-lines');
    const line = document.createElement('div');
    line.className = `desktop-line step-${escapeHtml(event.step || 'info')}`;
    line.textContent = text;
    lines.appendChild(line);
    while (lines.children.length > DESKTOP_FEED_MAX_LINES) lines.removeChild(lines.firstChild);
    if (event.step === 'task' || event.step === 'closed' || event.step === 'error') {
      feed.classList.add('finished');
      const stop = feed.querySelector('.desktop-stop');
      if (stop) stop.disabled = true;
      // The next task gets a fresh card.
      state.desktopFeed = null;
    }
    scrollBottom();
    if (event.say) speakProgress(text);
    else announceToScreenReader(text);
  }

  async function stopDesktopTask(feed) {
    const stop = feed.querySelector('.desktop-stop');
    if (stop) { stop.disabled = true; stop.textContent = 'Stopping…'; }
    try {
      await post('/jarvis/stop', { sessionId: state.sessionId });
      toast('Stopping the desktop task.');
    } catch (error) {
      toast(`Could not stop: ${error.message}`);
      if (stop) { stop.disabled = false; stop.textContent = 'Stop'; }
    }
  }

  /**
   * Say one short progress line. Unlike `speak` it never cancels what is being
   * said and never resumes the microphone: the answer owns both of those.
   */
  function speakProgress(text) {
    if (!state.settings.speak || state.settings.announce === false) return;
    if (!('speechSynthesis' in window)) return;
    if (state.speaking) return;
    const clean = cleanForSpeech(text);
    if (!clean) return;
    const utterance = new SpeechSynthesisUtterance(clean.slice(0, 180));
    utterance.rate = Number(state.settings.rate) || 1;
    utterance.pitch = 0.92;
    const voice = state.voices.find(item => item.voiceURI === state.settings.voiceURI);
    if (voice) utterance.voice = voice;
    else utterance.lang = state.settings.lang || 'en-IN';
    try { window.speechSynthesis.speak(utterance); } catch { /* speech is optional */ }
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
    state.approvalEvents.clear();
    state.armedApproval = null;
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

  /**
   * One line naming the Freefall provider and decider a desktop task will use,
   * so the user knows which model receives the screen before allowing it.
   */
  function desktopApprovalSummary(event = {}) {
    const provider = typeof event.desktopProvider === 'string' ? event.desktopProvider.trim() : '';
    const decider = typeof event.desktopDecider === 'string' ? event.desktopDecider.trim() : '';
    if (!provider && !decider) return '';
    const parts = [];
    if (provider) parts.push(`provider ${provider}`);
    if (decider) parts.push(`decider ${decider}`);
    return `Freefall: ${parts.join('; ')}`;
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
    const desktopNote = desktopApprovalSummary(event);
    card.innerHTML = `
      <div class="approval-head">
        <span class="shield" aria-hidden="true">⚠</span>
        <span class="label">${escapeHtml(event.label || 'Approval needed')}${step}</span>
        <span class="risk">${escapeHtml(event.risk || 'high')}</span>
      </div>
      <p>Jarvis wants to run an action that needs your permission.</p>
      <pre>${escapeHtml(event.summary || event.tool || '')}</pre>
      ${desktopNote ? `<p class="approval-desktop">${escapeHtml(desktopNote)}</p>` : ''}
      <div class="approval-countdown" data-expires="${expires}">Expires in ${formatApprovalRemaining(expires - Date.now())}</div>
      <div class="approval-actions">
        <button class="yes" type="button">Allow once</button>
        ${perTool ? `<button class="always-tool" type="button" title="Approve, and stop asking for ${escapeHtml(event.tool)} in this conversation only. Other tools still ask.">Always allow ${escapeHtml(event.tool)}</button>` : ''}
        <button class="always" type="button" title="Approve and stop asking for every normal action in this conversation. Deletes still ask twice.">Allow everything</button>
        <button class="no" type="button">Deny</button>
      </div>`;
    // A delete already asks twice on purpose, so it is never answered by voice.
    const voiceAnswerable = event.kind !== 'delete';
    card.dataset.voiceAnswerable = voiceAnswerable ? 'yes' : 'no';
    const hint = document.createElement('div');
    hint.className = 'approval-voice';
    hint.textContent = state.settings.voiceApproval && state.settings.handsFree
      ? (voiceAnswerable ? 'Say "yes" twice to allow once, or "no" to deny.' : 'This one needs a button, not your voice.')
      : '';
    card.appendChild(hint);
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
    state.approvalEvents.set(event.id, event);
    state.armedApproval = null;
    if (state.settings.announce) speak(event.label || 'Approval needed');
    // Hands-free has to keep hearing the user here, whatever the turn is doing.
    resumeListeningForApproval();
  }

  // ── answering an approval by voice ────────────────────────
  //
  // Saying "do this on my laptop" from across the room is pointless if you must
  // walk over and click Allow, and every desktop action asks. So the microphone
  // may answer a pending approval, under rules that keep an overheard word from
  // deciding anything:
  //   * only "Allow once" is reachable by voice. "Allow everything" and
  //     "Always allow <tool>" change policy for the whole conversation and stay
  //     a click, as does a delete, which already asks twice.
  //   * the whole utterance must be the answer. "ok so delete the old ones" is
  //     not an answer, it is a sentence with "ok" in it.
  //   * allowing takes two separate utterances inside VOICE_APPROVAL_WINDOW_MS,
  //     with the action read back in between. Refusing takes one: saying no is
  //     always safe.
  const VOICE_APPROVE = new Set([
    'yes', 'yeah', 'yep', 'yup', 'ok', 'okay', 'approve', 'approved', 'allow', 'allow it', 'allow once',
    'go ahead', 'do it', 'confirm', 'confirmed', 'proceed',
    'haan', 'haan ji', 'ha ji', 'theek hai', 'thik hai', 'kar do', 'karo', 'bilkul'
  ]);
  const VOICE_DENY = new Set([
    'no', 'nope', 'deny', 'denied', 'dont', "don't", 'do not', 'stop', 'cancel', 'abort', 'refuse', 'never',
    'nahi', 'nahin', 'nahi ji', 'mat karo', 'ruko', 'rehne do', 'band karo', 'rok do'
  ]);
  const VOICE_APPROVAL_WINDOW_MS = 15000;

  function normalizeSpoken(text) {
    return String(text || '')
      .toLowerCase()
      .replace(/[.,!?;:\u2026]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  /** The oldest card still waiting, so two in a row are answered in order. */
  function pendingApprovalEntry() {
    for (const [id, card] of state.approvalCards) {
      if (card && card.isConnected) return { id, card };
    }
    return null;
  }

  function voiceApprovalAllowed(card) {
    if (!state.settings.voiceApproval) return false;
    return card.dataset.voiceAnswerable === 'yes';
  }

  /**
   * Try to answer a waiting approval with what was just said.
   * Returns true when the utterance was handled, so it is not also sent to
   * Jarvis as a new message.
   */
  function handleApprovalSpeech(text) {
    const entry = pendingApprovalEntry();
    if (!entry) {
      state.armedApproval = null;
      return false;
    }
    const spoken = normalizeSpoken(text);
    if (!spoken) return true;
    const event = state.approvalEvents.get(entry.id);
    if (!event) return false;

    if (VOICE_DENY.has(spoken)) {
      state.armedApproval = null;
      setApprovalHint(entry.card, 'Denying, as you said.');
      decideApproval(event, entry.card, false);
      return true;
    }

    if (!VOICE_APPROVE.has(spoken)) {
      // The turn is waiting for this answer, so a sentence that is not an
      // answer cannot become the next message either. Say what is needed.
      setApprovalHint(entry.card, voiceApprovalAllowed(entry.card)
        ? 'Say "yes" to allow or "no" to deny — or use the buttons.'
        : 'This one needs a button.');
      return true;
    }

    if (!voiceApprovalAllowed(entry.card)) {
      state.armedApproval = null;
      setApprovalHint(entry.card, 'This one needs a button, not your voice.');
      speakProgress('This one needs a click.');
      return true;
    }

    const armed = state.armedApproval;
    if (armed && armed.id === entry.id && Date.now() < armed.until) {
      state.armedApproval = null;
      setApprovalHint(entry.card, 'Allowing once, as you said.');
      decideApproval(event, entry.card, true);
      return true;
    }

    state.armedApproval = { id: entry.id, until: Date.now() + VOICE_APPROVAL_WINDOW_MS };
    const label = event.summary || event.label || 'this action';
    setApprovalHint(entry.card, `Say "yes" once more to allow: ${label}`);
    beep(660, 0.07);
    speakProgress(`${label}. Say yes again to allow.`);
    return true;
  }

  function setApprovalHint(card, text) {
    const hint = card.querySelector('.approval-voice');
    if (hint) hint.textContent = text;
  }

  /**
   * Turn the microphone back on for an approval. `maybeResumeListening` will
   * not: the turn is busy, which is true and normally right, but a waiting
   * approval is exactly the moment hands-free has to keep hearing you.
   */
  function resumeListeningForApproval() {
    if (!state.settings.handsFree || !state.settings.voiceApproval) return;
    if (state.listening || state.speaking) return;
    clearTimeout(state.resumeTimer);
    state.resumeTimer = setTimeout(() => {
      if (!state.approvalCards.size || state.listening || state.speaking) return;
      startListening(true);
    }, 500);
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
    state.approvalEvents.delete(event.id);
    if (state.armedApproval && state.armedApproval.id === event.id) state.armedApproval = null;
    const hint = card.querySelector('.approval-voice');
    if (hint) hint.remove();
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
    // The first-start question is answered here, without troubling the model.
    if (state.awaitingName && text) {
      if (isNameAnswer(text)) {
        if (explicitText === undefined) {
          input.value = '';
          autoResize();
        }
        await handleNameAnswer(text);
        return;
      }
      // Not an answer but a real request: send it, and never ask again.
      state.awaitingName = false;
      api('/jarvis/profile', { method: 'POST', body: JSON.stringify({ name: '', asked: true }) })
        .catch(() => { /* the name is a convenience, never a blocker */ });
    }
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
    state.streamSpeaking = false;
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
      // Anything said while this turn was running goes out now. When the
      // answer is still being spoken, `finishSpeaking` does it instead.
      flushPendingSpeech();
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
    state.streamSpeaking = false;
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
      maybeResumeListening();
      flushPendingSpeech();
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
      case 'desktop':
        addDesktopStep(event);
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
        // Speak the answer while it is still being written: the first sentence
        // is said while the rest is still arriving, instead of after it all.
        if (!state.streamSpeaking) {
          state.streamSpeaking = true;
          speakStreamStart();
        }
        speakStreamPush(event.text);
        break;
      case 'final': {
        state.sawFinal = true;
        // The answer was already streamed token by token. Replace its text
        // with the final version instead of adding a second bubble.
        const last = $('messages').lastElementChild;
        const streamed = last && last.classList.contains('assistant') ? last.querySelector('.content') : null;
        if (streamed) streamed.innerHTML = renderMarkdown(event.text);
        else addMessage('assistant', event.text, { model: event.model });
        // The sentences already said are not repeated; a turn that never
        // streamed (a replay, or an answer that arrived in one piece) is
        // spoken whole.
        if (state.streamSpeaking && state.stream && state.stream.generation === state.speechGeneration) {
          speakStreamEnd(event.text);
        } else {
          speak(event.text);
        }
        state.streamSpeaking = false;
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
      applyBuildInfo(status.build);
      renderModels();
      updateModelChip();
      updateWorkspaceHint();
      // The voice list is not needed to chat, so a slow or offline fetch must
      // not hold up the page.
      loadEdgeVoices();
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

  /**
   * Written text → words worth hearing.
   *
   * An answer is written to be read: it carries markdown, file paths, flags,
   * URLs and punctuation that a voice should never spell out. Reading
   * "star star note star star, see slash home slash user slash file dot J S"
   * aloud is what makes a speaking assistant unbearable, so each of those is
   * either dropped or turned into the words a person would actually say.
   *
   * The text on screen is untouched: this is only what the voice is given.
   */
  function cleanForSpeech(text) {
    let out = String(text || '');
    out = out
      // Fenced code is never read out: it is on screen.
      .replace(/```[\s\S]*?(```|$)/g, ' Code is on screen. ')
      .replace(/~~~[\s\S]*?(~~~|$)/g, ' Code is on screen. ')
      // Links: say the words, not the address.
      .replace(/!?\[([^\]]*)\]\(([^)]*)\)/g, '$1')
      .replace(/<(https?:\/\/[^>]+)>/g, ' link ')
      .replace(/https?:\/\/\S+/g, ' link ')
      .replace(/\b[\w.-]+@[\w.-]+\.\w{2,}\b/g, ' an email address ')
      // Inline code and emphasis: keep what is inside.
      .replace(/`{1,2}([^`]+)`{1,2}/g, '$1')
      .replace(/\*\*([^*]+)\*\*/g, '$1')
      .replace(/\*([^*\n]+)\*/g, '$1')
      .replace(/(^|\s)_([^_\n]+)_(?=\s|$)/g, '$1$2')
      .replace(/~~([^~]+)~~/g, '$1');

    const lines = out.split(/\r?\n/).map(line => {
      let text = line
        // Headings, quotes, task boxes and horizontal rules are layout.
        .replace(/^\s{0,3}#{1,6}\s*/, '')
        .replace(/^\s*>\s?/, '')
        .replace(/^\s*[-*+]\s+\[[ xX]\]\s*/, '')
        .replace(/^\s*[-*+•]\s+/, '')
        .replace(/^\s{0,3}([-*_=])\1{2,}\s*$/, '')
        // A table's separator row is layout, not content.
        .replace(/^\s*\|?[\s:|-]*-[\s:|-]*\|[\s:|-]*$/, '')
        // A table row reads as a list, not as a row of pipes.
        .replace(/^\s*\|(.+)\|\s*$/, (match, cells) => cells.split('|').map(cell => cell.trim()).filter(Boolean).join(', '));
      // "1." at the start of a line is a real spoken "one.".
      text = text.replace(/^\s*(\d{1,2})[.)]\s+/, '$1. ');
      return text.trim();
    });
    // A list reads better with a short pause between items than as one breath.
    out = lines.map(line => (line && !/[.!?:,;\u0964]$/.test(line) ? `${line}.` : line)).join(' ');

    out = out
      // A path says the file, not every separator - but "yes/no" is not a
      // path, so a single slash between two plain words is left alone.
      .replace(/(?:[A-Za-z]:)?[\\/]?(?:[\w.@-]+[\\/]){1,8}[\w.@-]+/g, match => {
        const isPath = /^[A-Za-z]:|^[\\/]/.test(match)
          || (match.match(/[\\/]/g) || []).length > 1
          || /\.[A-Za-z]\w{0,4}$/.test(match);
        if (!isPath) return match;
        const parts = match.split(/[\\/]+/).filter(Boolean);
        return ` ${parts[parts.length - 1]} `;
      })
      // "README.md" is read as two words, not as "README dot md"; a version
      // number such as 1.3.0 keeps its dots.
      .replace(/([A-Za-z])\.([A-Za-z]{1,4})\b/g, '$1 $2')
      .replace(/(\d)\/(\d)/g, '$1 out of $2')
      // --flag and -x are read as the word, not as dashes.
      .replace(/(^|\s)--?([A-Za-z][\w-]*)/g, '$1$2')
      // A dash between words is a pause; inside a word it is a space.
      .replace(/\s+[-–—]\s+/g, ', ')
      .replace(/(\w)[-–—](\w)/g, '$1 $2')
      // snake_case and the leftovers of markdown.
      .replace(/(\w)_(\w)/g, '$1 $2')
      .replace(/[*#>|~^`]/g, ' ')
      .replace(/\s\/\s/g, ' or ')
      .replace(/([A-Za-z])\/([A-Za-z])/g, '$1 $2')
      // Symbols a reader sees but a listener needs as words.
      .replace(/\s&\s/g, ' and ')
      .replace(/(\d)\s*%/g, '$1 percent')
      .replace(/\s\+\s/g, ' plus ')
      .replace(/\s=\s/g, ' equals ')
      .replace(/\s->\s|\s=>\s|\u2192/g, ' then ')
      .replace(/\.{3,}|\u2026/g, '.')
      // Emoji and the other pictures in an answer have no spoken form.
      .replace(/[\u2190-\u21ff\u2300-\u27bf\u2b00-\u2bff\ufe0f]/g, ' ')
      .replace(/[\u{1f000}-\u{1faff}]/gu, ' ')
      // Tidy what the rules above left behind.
      // Tidy the spacing around punctuation, but never inside a number: a
      // space after the dot in "1.3.0" would be read as three numbers.
      .replace(/\s*([,;:!?])\s*/g, '$1 ')
      .replace(/\s*\.\s+/g, '. ')
      .replace(/\s+\./g, '.')
      .replace(/([,.;:!?])\1+/g, '$1')
      .replace(/\(\s*\)|\[\s*\]/g, ' ')
      .replace(/\s+/g, ' ')
      .replace(/^[\s,.;:]+/, '')
      .trim();
    return out;
  }

  /**
   * The Edge neural voice list, from the studio server. It never fails: with
   * no network the server answers a small built-in list, so the settings panel
   * always offers a choice of languages.
   */
  async function loadEdgeVoices() {
    try {
      const data = await api('/jarvis/voices');
      state.edgeVoices = Array.isArray(data.voices) ? data.voices : [];
      state.edgeVoiceSource = data.source || '';
    } catch {
      state.edgeVoices = [];
      state.edgeVoiceSource = '';
    }
    renderEdgeVoices();
  }

  /** `hi-IN` → "हिन्दी (India)" where the browser can say it, else `hi-IN`. */
  function languageName(locale) {
    try {
      const names = new Intl.DisplayNames([locale, navigator.language || 'en'], { type: 'language' });
      const name = names.of(locale);
      if (name && name !== locale) return `${name} · ${locale}`;
    } catch { /* an old browser: the tag alone is still clear */ }
    return locale;
  }

  function renderEdgeVoices() {
    const voiceSelect = $('edgeVoiceSelect');
    const langSelect = $('speakLangSelect');
    if (!voiceSelect || !langSelect) return;
    const voices = state.edgeVoices;
    const locales = [...new Set(voices.map(voice => voice.locale))].sort();

    langSelect.innerHTML = '<option value="auto">Match the answer (recommended)</option>';
    for (const locale of locales) {
      const option = document.createElement('option');
      option.value = locale;
      option.textContent = languageName(locale);
      langSelect.appendChild(option);
    }
    langSelect.value = locales.includes(state.settings.speakLang) ? state.settings.speakLang : 'auto';
    if (langSelect.value === 'auto' && state.settings.speakLang !== 'auto') {
      state.settings.speakLang = 'auto';
      saveSettings();
    }

    voiceSelect.innerHTML = '<option value="">Pick automatically for the language</option>';
    // Group by language so a list of ~300 voices is still readable.
    const groups = new Map();
    for (const voice of voices) {
      if (!groups.has(voice.locale)) groups.set(voice.locale, []);
      groups.get(voice.locale).push(voice);
    }
    for (const locale of locales) {
      const group = document.createElement('optgroup');
      group.label = languageName(locale);
      for (const voice of groups.get(locale)) {
        const option = document.createElement('option');
        option.value = voice.shortName;
        option.textContent = `${voice.friendlyName} · ${voice.gender || 'voice'}`;
        group.appendChild(option);
      }
      voiceSelect.appendChild(group);
    }
    if (state.settings.edgeVoice && voices.some(voice => voice.shortName === state.settings.edgeVoice)) {
      voiceSelect.value = state.settings.edgeVoice;
    } else {
      voiceSelect.value = '';
      if (state.settings.edgeVoice) {
        state.settings.edgeVoice = '';
        saveSettings();
      }
    }
    const note = $('edgeVoiceNote');
    if (note && state.edgeVoiceSource === 'builtin') {
      note.textContent = 'Microsoft\u2019s voice list could not be reached, so this is the short built-in list. Reopen these settings once you are online for every voice.';
    }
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

  /**
   * Guess the language of an answer from its script, so a Hindi reply is
   * spoken by a Hindi voice without changing a setting. Latin text keeps the
   * chosen language: Hinglish is written in Latin letters and sounds right in
   * an Indian-English voice. The server has the same table for the voices it
   * picks itself.
   */
  function detectSpeechLang(text) {
    const sample = String(text || '');
    const tests = [
      [/[\u0900-\u097f]/g, 'hi-IN'],
      [/[\u0980-\u09ff]/g, 'bn-IN'],
      [/[\u0a00-\u0a7f]/g, 'pa-IN'],
      [/[\u0a80-\u0aff]/g, 'gu-IN'],
      [/[\u0b80-\u0bff]/g, 'ta-IN'],
      [/[\u0c00-\u0c7f]/g, 'te-IN'],
      [/[\u0c80-\u0cff]/g, 'kn-IN'],
      [/[\u0d00-\u0d7f]/g, 'ml-IN'],
      [/[\u0600-\u06ff]/g, 'ar-SA'],
      [/[\u0400-\u04ff]/g, 'ru-RU'],
      [/[\u3040-\u30ff]/g, 'ja-JP'],
      [/[\uac00-\ud7af]/g, 'ko-KR'],
      [/[\u4e00-\u9fff]/g, 'zh-CN'],
      [/[\u0e00-\u0e7f]/g, 'th-TH']
    ];
    for (const [pattern, locale] of tests) {
      const hits = sample.match(pattern);
      // Two characters, so one stray glyph in an English answer does not
      // switch the whole voice.
      if (hits && hits.length >= 2) return locale;
    }
    return state.settings.lang && /^[a-z]{2}-[A-Z]{2}$/.test(state.settings.lang) ? state.settings.lang : 'en-IN';
  }

  /** Can the Edge voices be used right now? */
  function edgeVoicesReady() {
    if (state.settings.ttsEngine === 'browser') return false;
    if (!state.edgeFailedAt) return true;
    return Date.now() - state.edgeFailedAt > EDGE_RETRY_MS;
  }

  // Falling back silently looks like Jarvis simply chose the flat browser voice.
  // A toast (spoken politely through the background region) explains why, and
  // names the reason so the cause is never a guess.
  function announceEdgeFallback(reason) {
    toast(`Edge voice unavailable${reason ? ` (${reason})` : ''}. Using the browser voice.`, 5200);
  }

  /**
   * Chrome refuses both `audio.play()` and `speechSynthesis.speak()` until the
   * user has interacted with the window. One silent sound and one empty
   * utterance, sent from a real click or key press, lift both locks for good.
   */
  function unlockAudio() {
    if (state.audioUnlocked) return;
    state.audioUnlocked = true;
    try {
      const silent = new Audio(SILENT_WAV);
      silent.volume = 0;
      const played = silent.play();
      if (played && typeof played.catch === 'function') played.catch(() => { state.audioUnlocked = false; });
    } catch { state.audioUnlocked = false; }
    if ('speechSynthesis' in window) {
      try {
        const warm = new SpeechSynthesisUtterance(' ');
        warm.volume = 0;
        window.speechSynthesis.speak(warm);
      } catch { /* this browser simply has no speech voice */ }
    }
  }

  /**
   * The browser made no sound because the window has had no click yet. Keep
   * the words, show the speaker button and say so once; the answer is on
   * screen either way, so this is never a lost message.
   */
  function offerBlockedSpeech(clean, generation) {
    state.audioUnlocked = false;
    state.blockedSpeech = clean;
    const button = $('soundUnlockBtn');
    if (button) button.hidden = false;
    toast('Sound is blocked until this window is clicked. Press the speaker button to hear Jarvis.', 7000);
    renderVoiceStatus();
    finishSpeaking(generation);
  }

  function hideSoundPrompt() {
    const button = $('soundUnlockBtn');
    if (button) button.hidden = true;
  }

  function stopSpeechKeepAlive() {
    if (!state.speechKeepAlive) return;
    clearInterval(state.speechKeepAlive);
    state.speechKeepAlive = null;
  }

  /** One line in the settings panel about the voice that is actually in use. */
  function renderVoiceStatus() {
    const note = $('voiceStatusNote');
    if (!note) return;
    if (state.blockedSpeech) {
      note.textContent = 'Sound is blocked by the browser. Click this window (or the speaker button) once.';
      return;
    }
    if (state.settings.ttsEngine === 'browser') {
      note.textContent = 'Using the browser\u2019s own voice.';
      return;
    }
    if (state.edgeFailReason && !edgeVoicesReady()) {
      note.textContent = `Edge voice failed: ${state.edgeFailReason}. The browser voice is being used; Edge is tried again a few minutes from now.`;
      return;
    }
    note.textContent = state.edgeFailReason
      ? `Edge voice in use. Last failure: ${state.edgeFailReason}.`
      : 'Edge voice in use.';
  }

  /**
   * The Edge voice for one answer: the chosen voice when its language fits the
   * answer, otherwise none, and the server picks the right one for the
   * language this answer is written in.
   */
  function edgeVoiceFor(lang) {
    const chosen = state.settings.edgeVoice;
    if (!chosen) return '';
    const base = String(lang || '').split('-')[0].toLowerCase();
    const voiceBase = String(chosen).split('-')[0].toLowerCase();
    return base && voiceBase && base !== voiceBase ? '' : chosen;
  }

  /** What Jarvis calls the user out loud. */
  function addressName() {
    return state.profileName || 'Sir';
  }

  /**
   * The name the user wants to be called. It is asked once, on the very first
   * start, because being called by the wrong name all day is worse than one
   * question - and the answer is kept on this machine only.
   */
  async function loadProfile() {
    let profile = null;
    try {
      profile = await api('/jarvis/profile');
    } catch {
      return; // An older server has no profile route: carry on with "Sir".
    }
    state.profileName = profile && profile.name ? String(profile.name) : '';
    const nameInput = $('preferredNameInput');
    if (nameInput) nameInput.value = state.profileName;
    if (!state.profileName && !(profile && profile.askedAt)) askPreferredName();
  }

  function askPreferredName() {
    state.awaitingName = true;
    addMessage('note', 'Before we start: what should I call you? Say or type the name, or say "skip".');
    $('liveText').textContent = 'What should I call you?';
    speak('Before we start, what should I call you?');
  }

  /**
   * Is this message an answer to "what should I call you?", or a real request?
   * Only an explicit phrasing, a single plain word, or "skip" counts: someone
   * who ignores the question and types "System status" must get an answer, not
   * a new name.
   */
  function isNameAnswer(text) {
    const clean = String(text || '').trim();
    if (!clean) return false;
    if (/^(skip|no|nothing|nahi|koi nahi|rehne do|later|baad mein)$/i.test(clean)) return true;
    if (/^(please\s+)?(you\s+can\s+)?(call|bulao|bulaiye|bula)\s+me\b/i.test(clean)) return true;
    if (/^(my\s+name\s+is|mera\s+naam|mujhe|i\s+am|i'm)\b/i.test(clean)) return true;
    return /^[\p{L}\p{M}][\p{L}\p{M}.'\u2019-]{0,19}$/u.test(clean);
  }

  // "call me Hemant", "mera naam Hemant hai", "I am Hemant" -> "Hemant".
  function nameFromAnswer(text) {
    let clean = String(text || '')
      .replace(/[.!?,]+$/g, '')
      .replace(/^\s*(please\s+)?(you\s+can\s+)?(call|bulao|bulaiye|bula)\s+me\s+/i, '')
      .replace(/^\s*(mujhe|mujhko)\s+/i, '')
      .replace(/^\s*(my\s+name\s+is|mera\s+naam|naam)\s+/i, '')
      .replace(/^\s*(i\s+am|i'm|im|this\s+is)\s+/i, '')
      .replace(/\s+(bulao|bulaiye|bula\s+sakte\s+ho|hai|hoon|he)\s*$/i, '')
      .trim();
    if (/^(skip|no|nothing|nahi|koi nahi|rehne do|later|baad mein)$/i.test(clean)) return '';
    return clean;
  }

  /**
   * The first message after the question is the answer, not a task. Saving it
   * needs no model call, so the name costs nothing.
   */
  async function handleNameAnswer(text) {
    const name = nameFromAnswer(text);
    state.awaitingName = false;
    try {
      const saved = await api('/jarvis/profile', {
        method: 'POST',
        body: JSON.stringify({ name, asked: true })
      });
      state.profileName = saved.name || '';
    } catch (error) {
      // A name the server will not accept: ask again rather than guess.
      state.awaitingName = true;
      addMessage('note', `I could not save that: ${error.message}. What should I call you?`);
      speak('I could not save that. What should I call you?');
      return;
    }
    const nameInput = $('preferredNameInput');
    if (nameInput) nameInput.value = state.profileName;
    if (state.profileName) {
      addMessage('note', `Noted. I will call you ${state.profileName}. You can change it in Settings.`);
      speak(`Noted, ${state.profileName}. How can I help?`);
    } else {
      addMessage('note', 'As you wish — I will not ask again. You can set a name in Settings.');
      speak('As you wish, Sir.');
    }
  }

  /**
   * Say an answer. Everything spoken goes through one queue, so a sentence
   * that is still being fetched never talks over the one being played.
   *
   * `speak` is for a whole, finished line (a greeting, a confirmation).
   * A streamed answer uses speakStreamStart/Push/End instead, which speaks
   * each sentence while the rest is still being written.
   */
  function speak(text) {
    speakStreamStart();
    speakStreamPush(text);
    speakStreamEnd(text);
  }

  /** A new answer begins: drop whatever was queued and start a fresh run. */
  function speakStreamStart() {
    stopSpeechPlayback();
    const generation = ++state.speechGeneration;
    state.stream = { generation, buffer: '', queue: [], playing: false, done: false, spoke: false, chars: 0, pauseTimer: null };
    if (!state.settings.speak) return generation;
    state.speaking = true;
    $('stopSpeakBtn').hidden = false;
    return generation;
  }

  /**
   * More of the answer has arrived. Complete sentences are handed to the queue
   * at once - that is what makes Jarvis start talking a second after the model
   * starts writing, instead of after the whole answer is finished.
   */
  function speakStreamPush(text) {
    const stream = state.stream;
    if (!stream || stream.generation !== state.speechGeneration) return;
    if (!state.settings.speak) return;
    if (stream.chars > SPEECH_ANSWER_CHARS) return; // a very long answer is read on screen
    clearSpeechPause(stream);
    stream.buffer += String(text || '');
    for (;;) {
      const cut = sentenceCut(stream.buffer);
      if (!cut) break;
      const sentence = stream.buffer.slice(0, cut);
      stream.buffer = stream.buffer.slice(cut);
      stream.chars += sentence.length;
      enqueueSpeech(sentence);
      if (stream.chars > SPEECH_ANSWER_CHARS) {
        stream.buffer = '';
        enqueueSpeech('The rest is on screen.');
        break;
      }
    }
    // If the provider goes quiet mid-sentence, flushPausedSpeech says what has
    // arrived instead of leaving the user in silence until the full stop.
    if (!stream.done && stream.buffer.trim() && stream.chars <= SPEECH_ANSWER_CHARS) {
      const generation = stream.generation;
      stream.pauseTimer = setTimeout(() => flushPausedSpeech(generation), SPEECH_PAUSE_MS);
    }
  }

  /**
   * The answer is complete. Anything left in the buffer is spoken, and a turn
   * that streamed nothing at all (a replay, or voice switched on mid-answer)
   * falls back to saying the final text in one go.
   */
  function speakStreamEnd(finalText) {
    const stream = state.stream;
    if (!stream || stream.generation !== state.speechGeneration) return;
    clearSpeechPause(stream);
    if (!state.settings.speak) {
      maybeResumeListening();
      return;
    }
    if (stream.buffer.trim()) {
      stream.chars += stream.buffer.length;
      enqueueSpeech(stream.buffer);
      stream.buffer = '';
    }
    stream.done = true;
    if (!stream.spoke) {
      // Nothing was speakable: markdown only, or an empty answer.
      const clean = cleanForSpeech(finalText);
      if (clean) {
        stream.spoke = true;
        enqueueSpeech(clean);
      } else {
        finishSpeaking(stream.generation);
        return;
      }
    }
    playNextSpeech();
  }

  /**
   * Where the next spoken chunk ends, or 0 while the buffer holds no complete
   * sentence yet. A chunk ends at a sentence mark (including Hindi's danda) or
   * a blank line; a very long sentence is cut at a comma or a space so one
   * run-on line cannot hold up the whole answer.
   */
  function sentenceCut(buffer) {
    const text = String(buffer || '');
    if (!text.trim()) return 0;
    const mark = text.search(/[.!?\u0964\u2026]["')\]]?(\s|$)|\n\s*\n/);
    if (mark >= 0) {
      const end = text.indexOf('\n\n', mark) === mark ? mark + 2 : mark + 1;
      const after = text.slice(end).match(/^["')\]\s]*/);
      const cut = end + (after ? after[0].length : 0);
      // "v1.3.0" and "e.g." are not the end of a sentence: wait for more text
      // unless the chunk is already long enough to say on its own.
      if (cut >= SPEECH_MIN_CHUNK || /[\n]/.test(text.slice(0, cut))) return cut;
      if (text.length > SPEECH_MAX_CHUNK) return cut;
      return 0;
    }
    if (text.length < SPEECH_MAX_CHUNK) return 0;
    const slice = text.slice(0, SPEECH_MAX_CHUNK);
    const comma = Math.max(slice.lastIndexOf(', '), slice.lastIndexOf('; '), slice.lastIndexOf(' - '));
    if (comma > SPEECH_MIN_CHUNK) return comma + 1;
    const space = slice.lastIndexOf(' ');
    return space > SPEECH_MIN_CHUNK ? space + 1 : SPEECH_MAX_CHUNK;
  }

  /** Cancel the timer that watches a streaming sentence for a provider pause. */
  function clearSpeechPause(stream) {
    if (stream && stream.pauseTimer) {
      clearTimeout(stream.pauseTimer);
      stream.pauseTimer = null;
    }
  }

  /**
   * How much of a paused, unfinished sentence can be said now, or 0 to wait.
   * A tiny fragment or an open code block stays on screen until more arrives.
   */
  function pausedSpeechCut(buffer) {
    const text = String(buffer || '');
    if (!text.trim()) return 0;
    const clean = text.replace(/[*#>|~^`]/g, ' ').replace(/\s+/g, ' ').trim();
    if (clean.length < SPEECH_PARTIAL_MIN) return 0;
    if ((text.match(/```/g) || []).length % 2 === 1) return 0;
    if ((text.match(/~~~/g) || []).length % 2 === 1) return 0;
    // The provider can pause in the middle of a word ("check" then "ing").
    // When the buffer ends in a word, leave that word in the buffer and cut
    // back to the last space, so the resumed text does not start mid-word.
    if (/[\p{L}\p{N}\p{M}_]$/u.test(text)) {
      const space = text.search(/\s+\S*$/);
      if (space > 0) {
        const head = text.slice(0, space);
        const cleanHead = head.replace(/[*#>|~^`]/g, ' ').replace(/\s+/g, ' ').trim();
        if (cleanHead.length >= SPEECH_PARTIAL_MIN) return space;
      }
    }
    return text.length;
  }

  /** The provider paused mid-sentence: say what has arrived rather than wait. */
  function flushPausedSpeech(generation) {
    const stream = state.stream;
    if (!stream || stream.generation !== generation || stream.generation !== state.speechGeneration) return;
    stream.pauseTimer = null;
    if (stream.done || !state.settings.speak) return;
    if (stream.chars > SPEECH_ANSWER_CHARS) return;
    const cut = pausedSpeechCut(stream.buffer);
    if (!cut) return;
    const partial = stream.buffer.slice(0, cut);
    stream.buffer = stream.buffer.slice(cut);
    stream.chars += partial.length;
    enqueueSpeech(partial);
    if (stream.chars > SPEECH_ANSWER_CHARS) {
      stream.buffer = '';
      enqueueSpeech('The rest is on screen.');
    }
  }

  /**
   * One chunk joins the queue, and its Edge audio starts downloading now -
   * while the chunk before it is still being played - so the voice runs on
   * without gaps.
   */
  function enqueueSpeech(raw) {
    const stream = state.stream;
    if (!stream || stream.generation !== state.speechGeneration) return;
    const clean = cleanForSpeech(raw);
    if (!clean) return;
    stream.spoke = true;
    const item = { clean, blob: null, error: null };
    if (edgeVoicesReady()) {
      item.fetching = fetchEdgeSpeech(clean)
        .then(blob => { item.blob = blob; })
        .catch(error => { item.error = error; });
    }
    stream.queue.push(item);
    playNextSpeech();
  }

  /** Play the queue, one chunk at a time, in the order the answer was written. */
  async function playNextSpeech() {
    const stream = state.stream;
    if (!stream || stream.playing || stream.generation !== state.speechGeneration) return;
    const item = stream.queue[0];
    if (!item) {
      if (stream.done) finishSpeaking(stream.generation);
      return;
    }
    stream.playing = true;
    // The microphone keeps running while Jarvis talks, so remember the words
    // it is saying and ignore them when they come back through the mic. The
    // chunk before this one is kept too: speech recognition lags, so the tail
    // of the last sentence often arrives while the next one is playing.
    const previous = (stream.spokenTail || '').slice(-400);
    state.speakingText = `${previous} ${item.clean}`.trim().toLowerCase();
    stream.spokenTail = `${previous} ${item.clean}`.slice(-400);
    try {
      if (item.fetching) await item.fetching;
      if (stream.generation !== state.speechGeneration) return;
      if (item.blob) {
        await playSpeechBlob(item.blob, stream.generation);
      } else {
        if (item.error) noteEdgeFailure(item.error);
        await sayWithBrowser(item.clean, stream.generation);
      }
    } catch (error) {
      if (stream.generation !== state.speechGeneration) return;
      if (error && error.blocked) {
        // No sound at all until this window is clicked. Keep the rest of the
        // answer so the speaker button can say it.
        const rest = [item, ...stream.queue.slice(1)].map(entry => entry.clean).join(' ');
        stream.queue.length = 0;
        stream.playing = false;
        offerBlockedSpeech(rest, stream.generation);
        return;
      }
      // The Edge audio would not play: say this chunk with the browser voice.
      noteEdgeFailure(error);
      try {
        await sayWithBrowser(item.clean, stream.generation);
      } catch (second) {
        if (second && second.blocked) {
          stream.playing = false;
          offerBlockedSpeech(item.clean, stream.generation);
          return;
        }
      }
    } finally {
      if (stream.generation === state.speechGeneration && stream.queue[0] === item) {
        stream.queue.shift();
        stream.playing = false;
        playNextSpeech();
      }
    }
  }

  /** Remember why Edge failed, once, and say so in the toast and settings. */
  function noteEdgeFailure(error) {
    const reason = error && error.reason ? String(error.reason) : (error && error.message) || '';
    const first = !state.edgeFailReason;
    state.edgeFailedAt = Date.now();
    state.edgeFailReason = reason.slice(0, 160);
    renderVoiceStatus();
    if (first) announceEdgeFallback(state.edgeFailReason);
  }

  /** The end of one spoken answer, whichever voice said it. */
  function finishSpeaking(generation) {
    if (generation !== state.speechGeneration) return;
    state.speaking = false;
    state.speakingText = '';
    $('stopSpeakBtn').hidden = true;
    stopSpeechKeepAlive();
    // Hands-free mode resumes the microphone if it ever stopped, and anything
    // said while Jarvis was talking is sent now.
    maybeResumeListening();
    flushPendingSpeech();
  }

  /**
   * Microsoft Edge's neural voices, through the studio server. They sound far
   * better than the browser's built-in voices and cover ~100 languages. A
   * failure (offline, a refused service, a studio server that is reloading)
   * falls back to the browser's own voice, so speech never simply stops.
   */
  async function fetchEdgeSpeech(clean, attempt = 0) {
    const text = clean.length > SPEECH_CHUNK_CHARS ? `${clean.slice(0, SPEECH_CHUNK_CHARS)}…` : clean;
    const lang = state.settings.speakLang && state.settings.speakLang !== 'auto'
      ? state.settings.speakLang
      : detectSpeechLang(text);
    let response;
    try {
      response = await fetch('/jarvis/tts', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          text,
          lang,
          voice: edgeVoiceFor(lang),
          gender: state.settings.voiceGender || 'Male',
          rate: Number(state.settings.rate) || 1
        })
      });
    } catch {
      // The studio server did not answer: usually a reload or a dropped
      // socket, so try once more before giving up on the good voice.
      if (attempt === 0) return fetchEdgeSpeech(clean, 1);
      throw speechError('the studio server did not answer');
    }
    if (!response.ok) {
      let reason = `the server answered ${response.status}`;
      try {
        const body = await response.json();
        if (body && body.error) reason = String(body.error);
      } catch { /* not JSON: the status is reason enough */ }
      // 503 is Microsoft refusing or no network, and the server has already
      // retried; any other 5xx is worth one more try.
      if (attempt === 0 && response.status >= 500 && response.status !== 503) return fetchEdgeSpeech(clean, 1);
      throw speechError(reason);
    }
    const blob = await response.blob();
    if (!blob || !blob.size) throw speechError('the audio was empty');
    if (state.edgeFailReason) {
      state.edgeFailReason = '';
      renderVoiceStatus();
    }
    return blob;
  }

  function speechError(reason, extra = {}) {
    const error = new Error(reason);
    error.reason = reason;
    return Object.assign(error, extra);
  }

  function releaseSpeechAudio() {
    if (state.ttsUrl) {
      try { URL.revokeObjectURL(state.ttsUrl); } catch { /* already gone */ }
      state.ttsUrl = '';
    }
    state.ttsAudio = null;
  }

  /** Play one chunk of Edge audio. Resolves when it has finished playing. */
  function playSpeechBlob(blob, generation) {
    return new Promise((resolve, reject) => {
      const url = URL.createObjectURL(blob);
      const audio = new Audio(url);
      state.ttsAudio = audio;
      state.ttsUrl = url;
      let settled = false;
      const done = () => {
        if (settled) return;
        settled = true;
        releaseSpeechAudio();
        resolve();
      };
      const failed = error => {
        if (settled) return;
        settled = true;
        releaseSpeechAudio();
        if (generation !== state.speechGeneration) return resolve();
        // A refused play is the window having had no click yet, not a bad
        // voice: the browser voice would be refused in the same way.
        if (error && (error.name === 'NotAllowedError' || error.name === 'SecurityError')) {
          return reject(speechError('sound is blocked until the window is clicked', { blocked: true }));
        }
        reject(speechError('the audio could not be played here'));
      };
      audio.addEventListener('ended', done);
      audio.addEventListener('error', () => failed(new Error('audio error')));
      const played = audio.play();
      if (played && typeof played.catch === 'function') played.catch(failed);
    });
  }

  /**
   * The browser's own voice. Offline and instant, but flat. Chrome needs three
   * workarounds here: its voice list arrives late, it drops a request made
   * right after `cancel()`, and it cuts a long utterance off after about 15
   * seconds unless it is nudged.
   */
  function sayWithBrowser(clean, generation, attempt = 0) {
    return new Promise((resolve, reject) => {
      if (!('speechSynthesis' in window)) {
        // No Edge voice and no browser voice: silence would look like a bug.
        if (!state.noVoiceWarned) {
          state.noVoiceWarned = true;
          toast('This browser has no speech voice, so Jarvis cannot speak here. The answer is on screen.', 6000);
        }
        return resolve();
      }
      if (!window.speechSynthesis.getVoices().length && attempt < 3) {
        setTimeout(() => {
          if (generation !== state.speechGeneration) return resolve();
          sayWithBrowser(clean, generation, attempt + 1).then(resolve, reject);
        }, 300);
        return;
      }
      window.speechSynthesis.cancel();
      stopSpeechKeepAlive();
      const parts = splitForBrowserVoice(clean);
      let pending = parts.length;
      let settled = false;
      if (!pending) return resolve();
      const finishPart = () => {
        pending -= 1;
        if (pending > 0) return;
        settled = true;
        stopSpeechKeepAlive();
        resolve();
      };
      const voice = state.voices.find(item => item.voiceURI === state.settings.voiceURI);
      for (const part of parts) {
        const utterance = new SpeechSynthesisUtterance(part);
        utterance.rate = Number(state.settings.rate) || 1;
        utterance.pitch = 0.92;
        utterance.volume = 1;
        if (voice) utterance.voice = voice;
        else utterance.lang = state.settings.lang || 'en-IN';
        utterance.onstart = () => { settled = true; };
        utterance.onend = finishPart;
        utterance.onerror = event => {
          const why = event && event.error ? String(event.error) : '';
          if (why === 'not-allowed') {
            settled = true;
            pending = 0;
            stopSpeechKeepAlive();
            window.speechSynthesis.cancel();
            return reject(speechError('sound is blocked until the window is clicked', { blocked: true }));
          }
          // "canceled" and "interrupted" are Jarvis being stopped, not a fault.
          finishPart();
        };
        window.speechSynthesis.speak(utterance);
      }
      state.speechKeepAlive = setInterval(() => {
        if (!state.speaking || generation !== state.speechGeneration) {
          stopSpeechKeepAlive();
          return;
        }
        try {
          window.speechSynthesis.pause();
          window.speechSynthesis.resume();
        } catch {
          stopSpeechKeepAlive();
        }
      }, SPEECH_KEEPALIVE_MS);
      // Nothing started and nothing is queued: Chrome dropped the request. Try
      // once more, then say so rather than leaving silence behind.
      setTimeout(() => {
        if (settled || generation !== state.speechGeneration) return;
        if (window.speechSynthesis.speaking || window.speechSynthesis.pending) return;
        stopSpeechKeepAlive();
        if (attempt < 1) {
          sayWithBrowser(clean, generation, attempt + 1).then(resolve, reject);
          return;
        }
        reject(speechError('the browser voice did not start', { blocked: true }));
      }, SPEECH_START_TIMEOUT_MS);
    });
  }

  /** Chrome speaks a short utterance more reliably: cut on sentence ends. */
  function splitForBrowserVoice(clean) {
    const parts = [];
    let remaining = clean;
    while (remaining.length) {
      const cut = remaining.slice(0, 230);
      const lastStop = Math.max(cut.lastIndexOf('. '), cut.lastIndexOf('? '), cut.lastIndexOf('! '));
      const end = remaining.length <= 230 ? remaining.length : (lastStop > 80 ? lastStop + 1 : 230);
      const part = remaining.slice(0, end).trim();
      if (part) parts.push(part);
      remaining = remaining.slice(end).trim();
    }
    return parts;
  }

  /** Silence whatever is playing, without touching the queued speech. */
  function stopSpeechPlayback() {
    stopSpeechKeepAlive();
    if (state.stream) {
      clearSpeechPause(state.stream);
      state.stream.queue.length = 0;
      state.stream.buffer = '';
      state.stream.playing = false;
    }
    if (state.ttsAudio) {
      try { state.ttsAudio.pause(); } catch { /* already stopped */ }
    }
    releaseSpeechAudio();
    if ('speechSynthesis' in window) window.speechSynthesis.cancel();
  }

  function cancelSpeech() {
    state.speechGeneration += 1;
    state.speaking = false;
    state.speakingText = '';
    $('stopSpeakBtn').hidden = true;
    stopSpeechPlayback();
  }

  /**
   * Hands-free mode keeps the microphone open the whole time: while Jarvis
   * thinks, while it runs tools and while it talks. That is what makes it an
   * assistant rather than a walkie-talkie — a question can be asked, or an
   * answer cut short, at any moment.
   *
   * Two things make that safe. Jarvis's own voice is recognised and dropped
   * (`isSpokenEcho`), and words heard during a running turn are queued and
   * sent when it ends (`queueSpeech`), because the server runs one turn per
   * conversation.
   */
  function maybeResumeListening() {
    if (!state.settings.handsFree || state.listening) return;
    clearTimeout(state.resumeTimer);
    state.resumeTimer = setTimeout(() => {
      if (!state.settings.handsFree || state.listening) return;
      startListening(true);
    }, 400);
  }

  /** Normalised words, for comparing what was heard with what is being said. */
  function speechWords(text) {
    return String(text || '')
      .toLowerCase()
      .replace(/[^\p{L}\p{N}\s]/gu, ' ')
      .split(/\s+/)
      .filter(Boolean);
  }

  /**
   * Is this the microphone picking up Jarvis's own voice through the speakers?
   *
   * The test is deliberately strict in one direction: a few words that all
   * appear in the sentence being spoken are an echo, but anything with words
   * of its own is the user and must get through. A wake word always gets
   * through, so "Jarvis, stop" is never mistaken for an echo.
   */
  function isSpokenEcho(text) {
    if (!state.speaking || !state.speakingText) return false;
    const heard = speechWords(text);
    if (!heard.length) return true;
    if (/\b(jarvis|danavam)\b/i.test(text)) return false;
    const spoken = new Set(speechWords(state.speakingText));
    if (!spoken.size) return false;
    const matched = heard.filter(word => spoken.has(word)).length;
    return matched / heard.length >= 0.7;
  }

  /** Was the whole utterance just "stop"? */
  function isStopCommand(text) {
    const clean = String(text || '').toLowerCase().replace(/[^\p{L}\s]/gu, ' ').replace(/\s+/g, ' ').trim();
    if (!clean) return false;
    const withoutWake = clean.replace(/^(hey |ok |hello )?(jarvis|danavam)[\s,]*/i, '').trim();
    return STOP_WORDS.includes(clean) || STOP_WORDS.includes(withoutWake);
  }

  /**
   * Hold what was said while a turn is running. The server answers one message
   * at a time, so the alternative was to lose the words — which is exactly
   * what made Jarvis look deaf while it was thinking.
   */
  function queueSpeech(text) {
    if (state.pendingSpeech.length >= SPEECH_QUEUE_MAX) {
      toast('Already holding five messages. Jarvis will send them when it finishes.');
      return;
    }
    state.pendingSpeech.push(text);
    beep(520, 0.05);
    renderPendingSpeech();
    announceInBackground(`Heard. Jarvis will answer that after this one: ${text}`);
  }

  function renderPendingSpeech() {
    const count = state.pendingSpeech.length;
    if (!count) return;
    $('liveBar').hidden = false;
    $('liveText').textContent = count === 1
      ? `Heard: “${state.pendingSpeech[0]}” · sending when Jarvis finishes`
      : `Heard ${count} messages · sending when Jarvis finishes`;
  }

  /** Send what was heard during the turn, now that Jarvis is free. */
  function flushPendingSpeech() {
    if (!state.pendingSpeech.length || state.busy || state.speaking) return;
    const text = state.pendingSpeech.join('. ');
    state.pendingSpeech = [];
    if (state.listening) $('liveText').textContent = 'Listening…';
    sendMessage(text);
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
      // A message heard during the running turn is still waiting; say so
      // instead of hiding it behind "Listening…".
      if (state.pendingSpeech.length) renderPendingSpeech();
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
          if (state.keepListening && state.settings.handsFree) startListening(true);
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
      if (state.keepListening && state.settings.handsFree) {
        maybeResumeListening();
      }
    };

    state.recognition = recognition;
  }

  function startListening(auto = false) {
    if (!state.recognition) return;
    // A running turn no longer closes the microphone: anything said now is
    // either a spoken "stop" or the next message, held until this one ends.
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
    // Jarvis's own voice, coming back through the speakers. The microphone now
    // stays open while it talks, so this has to be dropped here.
    if (isSpokenEcho(text)) return;
    // "Stop" is never a message: it silences the answer and, during a turn,
    // stops the turn itself. This is checked before the approval and wake-word
    // routing so it always works.
    if (isStopCommand(text)) {
      const wasSpeaking = state.speaking;
      cancelSpeech();
      state.pendingSpeech = [];
      if (state.busy) {
        stopChat();
        $('liveText').textContent = 'Stopped.';
      } else if (wasSpeaking) {
        $('liveText').textContent = 'Quiet.';
      }
      return;
    }
    // An approval that is waiting owns the microphone: the turn cannot move on
    // until it is answered, so nothing said now should become a new message.
    if (state.approvalCards.size && handleApprovalSpeech(text)) return;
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
          $('liveText').textContent = `Yes, ${addressName()}? Listening…`;
          speak(`Yes, ${addressName()}?`);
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
    // Jarvis is still working on the last message. Hold this one and send it
    // the moment the turn ends, instead of dropping it.
    if (state.busy) {
      queueSpeech(clean);
      return;
    }
    // Barge-in: a new question while Jarvis is still talking stops the speech
    // and is answered instead of waiting for the end of the old answer.
    if (state.speaking) cancelSpeech();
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
    $('voiceApprovalInput').checked = state.settings.voiceApproval !== false;
    $('announceInput').checked = state.settings.announce === true;
    $('autoApproveInput').checked = state.settings.autoApprove === true;
    $('langSelect').value = state.settings.lang || 'en-IN';
    $('ttsEngineSelect').value = state.settings.ttsEngine === 'browser' ? 'browser' : 'edge';
    $('voiceGenderSelect').value = state.settings.voiceGender === 'Female' ? 'Female' : 'Male';
    $('speakLangSelect').value = state.settings.speakLang || 'auto';
    $('edgeVoiceSelect').value = state.settings.edgeVoice || '';
    $('rateInput').value = String(state.settings.rate || 1);
    $('rateValue').textContent = `${Number(state.settings.rate || 1).toFixed(2).replace(/0$/, '')}×`;
    $('voiceSelect').value = state.settings.voiceURI || '';
    $('workingDirInput').value = state.settings.workingDir || '';
    $('voiceToggle').classList.toggle('off', state.settings.speak === false);
    $('voiceToggle').title = state.settings.speak === false ? 'Voice replies are off' : 'Voice replies are on';
    renderVoiceStatus();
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

    $('ttsEngineSelect').addEventListener('change', event => {
      state.settings.ttsEngine = event.target.value === 'browser' ? 'browser' : 'edge';
      // A deliberate switch back to Edge clears the "it failed" cooldown, so
      // the next answer really tries it again.
      state.edgeFailedAt = 0;
      state.edgeFailReason = '';
      saveSettings();
      renderVoiceStatus();
      cancelSpeech();
      speak(state.settings.ttsEngine === 'edge' ? `Edge voice selected, ${addressName()}.` : 'Browser voice selected.');
    });

    $('preferredNameInput').addEventListener('change', async event => {
      const name = String(event.target.value || '').trim();
      try {
        const saved = await api('/jarvis/profile', { method: 'POST', body: JSON.stringify({ name, asked: true }) });
        state.profileName = saved.name || '';
        event.target.value = state.profileName;
        state.awaitingName = false;
        toast(state.profileName ? `Jarvis will call you ${state.profileName}.` : 'Jarvis will not use a name.');
      } catch (error) {
        event.target.value = state.profileName;
        toast(error.message || 'That name cannot be saved');
      }
    });

    $('speakLangSelect').addEventListener('change', event => {
      state.settings.speakLang = event.target.value || 'auto';
      saveSettings();
      cancelSpeech();
      speak(state.settings.speakLang === 'auto' ? 'I will answer in the language you use.' : 'Language selected.');
    });

    $('edgeVoiceSelect').addEventListener('change', event => {
      state.settings.edgeVoice = event.target.value || '';
      saveSettings();
      cancelSpeech();
      speak('This is how I sound, Sir.');
    });

    $('voiceGenderSelect').addEventListener('change', event => {
      state.settings.voiceGender = event.target.value === 'Female' ? 'Female' : 'Male';
      saveSettings();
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
      if (state.settings.handsFree) {
        requestWakeLock();
        startListening(true);
      } else {
        releaseWakeLock();
        stopListening();
      }
      updateBusy();
    });

    $('wakeWordInput').addEventListener('change', event => {
      state.settings.wakeWord = event.target.checked;
      saveSettings();
    });

    $('voiceApprovalInput').addEventListener('change', event => {
      state.settings.voiceApproval = event.target.checked;
      state.armedApproval = null;
      saveSettings();
      for (const card of state.approvalCards.values()) {
        setApprovalHint(card, state.settings.voiceApproval && card.dataset.voiceAnswerable === 'yes'
          ? 'Say "yes" twice to allow once, or "no" to deny.'
          : '');
      }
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
    $('codeReloadBtn').addEventListener('click', () => window.location.reload());
    window.addEventListener('focus', () => { refreshBuildInfo(); });
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') refreshBuildInfo();
    });
    // The first real click or key press in this window is what allows sound
    // at all. Listen once, on the window, so any interaction counts.
    for (const type of ['pointerdown', 'keydown', 'touchend']) {
      window.addEventListener(type, unlockAudio, { once: false, passive: true });
    }
    $('soundUnlockBtn').addEventListener('click', () => {
      const words = state.blockedSpeech;
      state.blockedSpeech = '';
      hideSoundPrompt();
      unlockAudio();
      renderVoiceStatus();
      // Say the answer that was refused, so nothing is lost.
      if (words) speak(words);
      else speak(`Sound is on, ${addressName()}.`);
    });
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
    setInterval(refreshBuildInfo, BUILD_CHECK_MS);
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
    startAlwaysListening();
    // Last, so the first-start question lands under a page that is ready.
    await loadProfile();
  }

  /**
   * `danavam jarvis studio --listen` opens this page as ?handsfree=1 in its own
   * window. Speech recognition is a browser API, so the page has to stay open
   * for the assistant to hear anything; this makes that window start listening
   * by itself, which is the difference between "a tab I must remember to open"
   * and "an assistant that is awake".
   *
   * Chrome only starts the microphone without a click once the user has already
   * granted it for this origin. The first time, the mic button still has to be
   * pressed once; after that the grant is remembered and this works on its own.
   */
  function startAlwaysListening() {
    const asked = new URLSearchParams(window.location.search).get('handsfree');
    if (asked !== '1') return;
    if (!state.recognition) {
      $('voiceHint').textContent = 'Always-listening mode needs Chrome or Edge.';
      return;
    }
    state.settings.handsFree = true;
    saveSettings();
    syncSettingsUI();
    requestWakeLock();
    startListening(true);
    $('liveText').textContent = state.settings.wakeWord
      ? 'Always listening\u2026 say “Jarvis …”'
      : 'Always listening\u2026';
  }

  /**
   * Keep the screen awake while hands-free is on. A sleeping machine hears
   * nothing, and the point of this mode is to be heard from across the room.
   * The lock is released as soon as hands-free goes off.
   */
  async function requestWakeLock() {
    if (!('wakeLock' in navigator) || state.wakeLock) return;
    try {
      state.wakeLock = await navigator.wakeLock.request('screen');
      state.wakeLock.addEventListener('release', () => { state.wakeLock = null; });
    } catch { /* a wake lock is a nicety, not a requirement */ }
  }

  // A browser drops a screen wake lock whenever the page is hidden, so take it
  // again when the window comes back and hands-free is still on.
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible') return;
    if (state.settings.handsFree) requestWakeLock();
  });

  function releaseWakeLock() {
    const lock = state.wakeLock;
    state.wakeLock = null;
    if (lock) lock.release().catch(() => {});
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
