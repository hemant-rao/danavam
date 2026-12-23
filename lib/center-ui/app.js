/* Danavam Command Center — plain DOM, no external code, all text inserted as text. */
(() => {
  'use strict';

  // C048: XSS hardening — escape HTML special chars. Used for defense-in-depth
  // if any text ever goes into innerHTML or attribute contexts. The `el()` helper
  // already uses createTextNode (safe), but this is available for any edge cases.
  function escapeHtml(value) {
    return String(value ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#039;');
  }

  const fromHash = new URLSearchParams(location.hash.slice(1)).get('token');
  if (fromHash) {
    sessionStorage.setItem('danavamToken', fromHash);
    history.replaceState(null, '', location.pathname);
  }
  const token = sessionStorage.getItem('danavamToken');
  const $ = sel => document.querySelector(sel);
  const el = (tag, attrs = {}, ...children) => {
    const node = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (v === null || v === undefined || v === false) continue;
      if (k === 'class') node.className = v;
      else if (k.startsWith('on')) node.addEventListener(k.slice(2), v);
      else node.setAttribute(k, v === true ? '' : v);
    }
    for (const c of children.flat()) if (c !== null && c !== undefined && c !== false) node.append(c instanceof Node ? c : document.createTextNode(String(c)));
    return node;
  };
  // replaceChildren() would print null/undefined as text; skip them like el() does.
  const put = (node, ...children) => {
    node.replaceChildren(...children.flat(Infinity).filter(c => c !== null && c !== undefined && c !== false));
  };

  if (!token) {
    $('#tokenGate').classList.remove('hidden');
    $('#app').classList.add('hidden');
    return;
  }

  async function api(pathname, options = {}) {
    const res = await fetch(pathname, {
      ...options,
      headers: { Authorization: 'Bearer ' + token, ...(options.body ? { 'Content-Type': 'application/json' } : {}) }
    });
    const ct = res.headers.get('content-type') || '';
    const body = ct.includes('json') ? await res.json() : await res.text();
    if (!res.ok) throw new Error((body && body.error) || ('HTTP ' + res.status));
    return body;
  }
  const post = (p, body = {}) => api(p, { method: 'POST', body: JSON.stringify(body) });
  // Screenshots are fetched once per task and kept as blob URLs; they are
  // released when another task is selected.
  const blobUrls = new Map();
  const artifactUrl = async (id, name) => {
    const key = id + '/' + name;
    if (blobUrls.has(key)) return blobUrls.get(key);
    const res = await fetch(`/api/tasks/${id}/artifacts/${encodeURIComponent(name)}`, { headers: { Authorization: 'Bearer ' + token } });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const url = URL.createObjectURL(await res.blob());
    blobUrls.set(key, url);
    return url;
  };
  const rendered = new Map();
  const unchanged = (key, data) => {
    const sig = JSON.stringify(data);
    if (rendered.get(key) === sig) return true;
    rendered.set(key, sig);
    return false;
  };
  const releaseBlobs = () => { for (const url of blobUrls.values()) URL.revokeObjectURL(url); blobUrls.clear(); };
  const artifactText = async (id, name) => {
    const res = await fetch(`/api/tasks/${id}/artifacts/${encodeURIComponent(name)}`, { headers: { Authorization: 'Bearer ' + token } });
    return res.ok ? res.text() : null;
  };

  const state = { view: 'tasks', selected: null, sub: 'timeline', lastSeq: 0, events: [], detail: null, eventSource: null };
  const chatState = { info: null, infoAt: 0, sessions: [], session: null, running: false, controller: null, streamEl: null, streamText: '', newChat: false, listSig: '', lastSafePermission: 'default' };
  const desktopState = { info: null, sessions: [], selected: null, detail: null, listSig: '', approvalsSig: '', stepsSig: '', frameUrl: null, frameFor: null, frameAt: 0, frameFailedAt: 0, frameBusy: false };
  const CHAT_PERMISSION_LABELS = { default: 'Safe (blocks risky actions)', acceptEdits: 'Auto-accept edits', bypassPermissions: 'Full access', plan: 'Plan only' };
  const CHAT_PROFILE_LABELS = { danavam: 'Danavam settings', subscription: 'Claude login' };
  const badge = s => el('span', { class: 'badge s-' + s }, s.replace('_', ' '));
  const time = ts => { try { return new Date(ts).toLocaleTimeString(); } catch { return ts; } };
  const ago = ts => {
    const s = Math.round((Date.now() - Date.parse(ts)) / 1000);
    return s < 60 ? s + 's ago' : s < 3600 ? Math.round(s / 60) + 'm ago' : s < 86400 ? Math.round(s / 3600) + 'h ago' : new Date(ts).toLocaleDateString();
  };
  const flash = (node, text, ok = true) => { node.textContent = text; node.className = ok ? 'ok-t' : 'bad-t'; };

  /** Two-step button: the first click arms it, the second (within 5 s) runs it. */
  function confirmButton(label, armedLabel, action, cls = '') {
    const btn = el('button', { class: 'btn ' + cls, type: 'button' }, label);
    let timer = null;
    btn.addEventListener('click', async () => {
      if (!btn.classList.contains('armed')) {
        btn.classList.add('armed');
        btn.textContent = armedLabel;
        timer = setTimeout(() => { btn.classList.remove('armed'); btn.textContent = label; }, 5000);
        return;
      }
      clearTimeout(timer);
      btn.disabled = true;
      try { await action(); } catch (e) { alertLine(e.message); }
      btn.disabled = false;
      btn.classList.remove('armed');
      btn.textContent = label;
      refresh();
    });
    return btn;
  }
  function alertLine(text) {
    const c = $('#conn');
    c.textContent = text;
    c.className = 'conn bad';
  }

  // ── navigation ──
  document.querySelectorAll('.tab').forEach(t => t.addEventListener('click', () => {
    document.querySelectorAll('.tab').forEach(x => {
      x.classList.toggle('active', x === t);
      x.setAttribute('aria-selected', x === t ? 'true' : 'false');
    });
    state.view = t.dataset.view;
    document.querySelectorAll('.view').forEach(v => v.classList.toggle('hidden', v.id !== 'view-' + state.view));
    refresh();
  }));
  $('#search').addEventListener('input', () => loadTasks());
  $('#stateFilter').addEventListener('change', () => loadTasks());

  // ── task list ──
  async function loadTasks() {
    const q = new URLSearchParams();
    if ($('#search').value) q.set('text', $('#search').value);
    if ($('#stateFilter').value) q.set('status', $('#stateFilter').value);
    const { tasks } = await api('/api/tasks?' + q);
    const ul = $('#taskList');
    put(ul, ...tasks.map(t => el('li', { 
      class: t.id === state.selected ? 'active' : '', 
      onclick: () => select(t.id),
      role: 'option',
      'aria-selected': t.id === state.selected ? 'true' : 'false',
      tabindex: t.id === state.selected ? '0' : '-1'
    },
      el('div', { class: 'title', title: escapeHtml(t.title) }, t.title),
      el('div', { class: 'meta' }, badge(t.state), t.live ? el('span', { class: 'live' }, 'live') : null,
        t.interrupted ? el('span', { class: 'warn-t' }, 'interrupted') : null,
        t.pendingApprovals ? el('span', { class: 'pill' }, t.pendingApprovals + ' approval') : null,
        el('span', {}, ago(t.createdAt)), t.verdict ? el('span', {}, t.verdict) : null)
    )));
    if (!tasks.length) put(ul, el('li', { class: 'muted' }, 'No tasks yet. Start one in "New task" or with `danavam task run`.'));
    const pending = tasks.reduce((n, t) => n + t.pendingApprovals, 0);
    $('#approvalCount').textContent = pending;
    $('#approvalCount').classList.toggle('hidden', !pending);
  }

  function select(id) {
    if (state.selected !== id) { state.selected = id; state.lastSeq = 0; state.events = []; state.sub = 'timeline'; state.signature = null; releaseBlobs(); }
    loadTasks();
    loadDetail(true);
  }

  // Keyboard navigation for task list
  document.addEventListener('keydown', (e) => {
    if (state.view !== 'tasks') return;
    if (e.target.tagName === 'INPUT' || e.target.tagName === 'SELECT' || e.target.tagName === 'TEXTAREA') return;
    
    const items = $('#taskList').querySelectorAll('li[role="option"]');
    if (!items.length) return;
    
    const currentIndex = Array.from(items).findIndex(item => item.classList.contains('active'));
    let newIndex = currentIndex;
    
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      newIndex = (currentIndex + 1) % items.length;
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      newIndex = (currentIndex - 1 + items.length) % items.length;
    } else if (e.key === 'Home') {
      e.preventDefault();
      newIndex = 0;
    } else if (e.key === 'End') {
      e.preventDefault();
      newIndex = items.length - 1;
    } else if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      if (currentIndex >= 0) items[currentIndex].click();
      return;
    } else {
      return;
    }
    
    if (newIndex >= 0) {
      items[newIndex].click();
      items[newIndex].focus();
    }
  });

  // ── task detail ──
  function closeEventSource() {
    if (state.eventSource) {
      state.eventSource.close();
      state.eventSource = null;
    }
  }
  
  async function loadDetail(full = false) {
    if (!state.selected) return;
    const id = state.selected;
    
    // Close existing EventSource
    closeEventSource();
    
    // Initial load
    const [{ task, live, interrupted, approvals, artifacts }, { events }] = await Promise.all([
      api(`/api/tasks/${id}`),
      api(`/api/tasks/${id}/events?after=${state.lastSeq}&limit=2000`)
    ]);
    if (id !== state.selected) return;
    for (const e of events) { state.events.push(e); state.lastSeq = Math.max(state.lastSeq, e.seq || 0); }
    if (state.events.length > 3000) state.events = state.events.slice(-3000);
    state.detail = { task, live, interrupted, approvals, artifacts };
    
    // Re-render only when something changed
    const signature = JSON.stringify([task.updatedAt, task.state, task.phase, live, interrupted, approvals.map(a => a.id + a.status), artifacts.length]);
    if (full || signature !== state.signature) {
      state.signature = signature;
      const scroller = $('#detail');
      const top = scroller.scrollTop;
      renderDetail();
      if (!full) scroller.scrollTop = top;
    } else if (events.length && state.sub === 'timeline' && state.subView) {
      renderSub(state.subView, task, artifacts).catch(() => {});
    }
    
    // C047: Start EventSource for real-time updates with Last-Event-ID reconnection
    if (live || ['PLANNING', 'RUNNING', 'VERIFYING', 'APPROVAL_REQUIRED', 'RECOVERING'].includes(task.state)) {
      const lastEventId = state.lastSeq;
      const url = `/api/tasks/${id}/stream${lastEventId ? `?lastEventId=${lastEventId}&token=${encodeURIComponent(token)}` : `?token=${encodeURIComponent(token)}`}`;
      const es = new EventSource(url);
      
      es.onmessage = (event) => {
        try {
          const data = JSON.parse(event.data);
          if (data.seq && data.seq > state.lastSeq) {
            state.events.push(data);
            state.lastSeq = data.seq;
            if (state.events.length > 3000) state.events = state.events.slice(-3000);
            if (state.sub === 'timeline' && state.subView) {
              renderSub(state.subView, task, artifacts).catch(() => {});
            }
          }
        } catch (e) {
          console.warn('Failed to parse SSE message:', e);
        }
      };
      
      es.addEventListener('event', (event) => {
        try {
          const data = JSON.parse(event.data);
          if (data.seq && data.seq > state.lastSeq) {
            state.events.push(data);
            state.lastSeq = data.seq;
            if (state.events.length > 3000) state.events = state.events.slice(-3000);
            if (state.sub === 'timeline' && state.subView) {
              renderSub(state.subView, task, artifacts).catch(() => {});
            }
          }
        } catch (e) {
          console.warn('Failed to parse SSE event:', e);
        }
      });
      
      es.onerror = (err) => {
        // EventSource automatically reconnects with Last-Event-ID header
        console.debug('SSE connection error, will reconnect:', err);
      };
      
      state.eventSource = es;
    }
  }

  function actionButtons(task, live) {
    const id = task.id;
    const terminal = ['COMPLETED', 'FAILED', 'CANCELLED'].includes(task.state);
    const out = [];
    if (!terminal && task.state !== 'PAUSED') out.push(el('button', { class: 'btn', onclick: () => post(`/api/tasks/${id}/pause`).then(refresh, e => alertLine(e.message)) }, '⏸ Pause'));
    if (!terminal && !live) out.push(el('button', { class: 'btn ok', onclick: () => post(`/api/tasks/${id}/resume`).then(refresh, e => alertLine(e.message)) }, '▶ Resume'));
    if (!terminal) out.push(confirmButton('⏹ Cancel', 'Click again to cancel', () => post(`/api/tasks/${id}/cancel`), 'danger'));
    if (terminal) out.push(el('button', { class: 'btn', onclick: () => post(`/api/tasks/${id}/retry`).then(refresh, e => alertLine(e.message)) }, '↻ Retry'));
    return out;
  }

  function approvalCard(taskId, a) {
    const result = el('span');
    const card = el('div', { class: 'card alert', tabindex: '0', 'data-task-id': taskId, 'data-approval-id': a.id },
      el('h3', {}, '🔴 ' + a.label),
      el('div', { class: 'mono' }, a.summary),
      el('div', { class: 'muted' }, `${a.agent ? 'requested by ' + a.agent + ' · ' : ''}${a.risk} risk · ${ago(a.requestedAt)} · task ${taskId.slice(-6)}`),
      el('div', { class: 'actions' },
        confirmButton('Approve (Y)', 'Really approve?', () => approveAction(taskId, a.id, true), 'ok'),
        el('button', { class: 'btn danger', onclick: () => approveAction(taskId, a.id, false) }, 'Reject (N)'),
        result));
    return card;
  }

  function approveAction(taskId, approvalId, approved) {
    const url = `/api/tasks/${taskId}/approvals/${approvalId}`;
    if (approved) {
      return post(url, { approved: true }).then(refresh, e => alertLine(e.message));
    } else {
      return post(url, { approved: false }).then(() => { refresh(); }, e => alertLine(e.message));
    }
  }

  function renderDetail() {
    const { task, live, interrupted, approvals, artifacts } = state.detail;
    const r = task.result || {};
    const pending = approvals.filter(a => a.status === 'pending');
    const subtabs = ['timeline', 'plan', 'validation', 'browser', 'reviews', 'changes', 'report'];
    const body = el('div');
    const view = el('div', { class: 'panel' });
    const detail = $('#detail');
    put(detail, 
      el('div', { class: 'head' },
        el('h2', {}, task.title),
        el('div', { class: 'meta' }, badge(task.state), ' ', live ? el('span', { class: 'live' }, 'running') : interrupted ? el('span', { class: 'warn-t' }, 'interrupted — resume it') : null,
          task.phase ? el('span', { class: 'muted' }, ' · phase ' + task.phase) : null, r.verdict ? el('span', { class: 'muted' }, ' · ' + r.verdict) : null)),
      el('div', { class: 'actions' }, actionButtons(task, live)),
      el('dl', { class: 'kv' },
        el('dt', {}, 'Objective'), el('dd', {}, task.objective),
        el('dt', {}, 'Project'), el('dd', { class: 'mono' }, task.workingDir),
        el('dt', {}, 'Task id'), el('dd', { class: 'mono' }, task.id),
        el('dt', {}, 'Usage'), el('dd', {}, `${task.usage.llmCalls} model calls · ${task.usage.promptTokens + task.usage.completionTokens} tokens · ${task.usage.toolCalls} tool calls`),
        (r.reasons || []).length ? [el('dt', {}, 'Needs attention'), el('dd', { class: 'warn-t' }, r.reasons.join(' · '))] : null,
        task.error ? [el('dt', {}, 'Error'), el('dd', { class: 'bad-t' }, task.error.message)] : null),
      pending.length ? el('div', { class: 'cards' }, pending.map(a => approvalCard(task.id, a))) : null,
      el('div', { class: 'subtabs' }, subtabs.map(s => el('button', { class: 'subtab' + (s === state.sub ? ' active' : ''), onclick: () => { state.sub = s; renderDetail(); } }, s[0].toUpperCase() + s.slice(1)))),
      body);
    body.append(view);
    state.subView = view;
    renderSub(view, task, artifacts).catch(e => put(view, el('div', { class: 'bad-t' }, e.message)));
  }

  async function renderSub(view, task, artifacts) {
    const r = task.result || {};
    if (['changes', 'report', 'browser'].includes(state.sub) && !view.childElementCount) put(view, el('p', { class: 'muted' }, 'Loading…'));
    switch (state.sub) {
      case 'timeline': {
        const agents = [...new Set(state.events.map(e => e.agent).filter(Boolean))];
        const sel = el('select', { 'aria-label': 'Agent filter', onchange: () => { view.dataset.agent = sel.value; renderSub(view, task, artifacts); } },
          el('option', { value: '' }, 'All agents'), agents.map(a => el('option', { value: a, selected: view.dataset.agent === a }, a)));
        const shown = state.events.filter(e => (!view.dataset.agent || e.agent === view.dataset.agent) && !['llm_call', 'agent_turn'].includes(e.type) || (e.type === 'agent_turn' && e.data && e.data.text)).slice(-600);
        put(view, el('div', { class: 'filters' }, sel), el('ul', { class: 'timeline' }, shown.map(e => el('li', {},
          el('span', { class: 'ts' }, time(e.ts)), el('span', { class: 'agent' }, e.agent || e.type),
          el('span', { class: e.level === 'warn' ? 'warn' : e.level === 'error' ? 'error' : '' }, describe(e))))));
        break;
      }
      case 'plan': {
        const plan = r.plan || (task.checkpoints.plan && task.checkpoints.plan.output);
        if (!plan) return put(view, 'No plan yet.');
        put(view, el('p', {}, plan.summary || ''),
          el('table', {}, el('tr', {}, el('th', {}, 'Step'), el('th', {}, 'Agent'), el('th', {}, 'Title'), el('th', {}, 'Status')),
            (plan.steps || []).map(s => el('tr', {}, el('td', {}, s.id), el('td', {}, s.agent), el('td', {}, s.title), el('td', {}, (task.checkpoints['implement:' + s.id] || {}).status || 'pending')))),
          el('h4', {}, 'Acceptance criteria'),
          el('table', {}, el('tr', {}, el('th', {}, 'ID'), el('th', {}, 'Criterion'), el('th', {}, 'Status'), el('th', {}, 'Evidence')),
            (r.acceptance || plan.acceptanceCriteria || []).map(c => el('tr', {}, el('td', {}, c.id), el('td', {}, c.text),
              el('td', { class: c.status === 'met' ? 'ok-t' : c.status === 'unmet' ? 'bad-t' : 'warn-t' }, c.status || '—'), el('td', {}, c.evidence || '')))));
        break;
      }
      case 'validation': {
        const v = r.validation;
        const rows = (v && v.final ? v.final.results : Object.entries(task.checkpoints).filter(([k]) => k.startsWith('validate:')).flatMap(([k, cp]) => (cp.output && cp.output.results || []).map(x => ({ ...x, label: k }))));
        put(view, 
          rows.length ? el('table', {}, el('tr', {}, el('th', {}, 'Command'), el('th', {}, 'Result'), el('th', {}, 'Time'), el('th', {}, 'Log')),
            rows.map(x => el('tr', {}, el('td', { class: 'mono' }, x.command), el('td', { class: x.ok ? 'ok-t' : 'bad-t' }, x.ok ? 'pass' : (x.failureClass || 'fail')), el('td', {}, Math.round((x.durationMs || 0) / 1000) + 's'),
              el('td', {}, x.logArtifact ? el('button', { class: 'btn', onclick: async () => { const t = await artifactText(task.id, x.logArtifact); view.append(el('pre', { class: 'report' }, t || 'missing')); } }, 'view') : '')))) : 'No validation has run yet (or the project declares no commands).',
          v && v.repairs && v.repairs.length ? el('div', {}, el('h4', {}, 'Auto-repair attempts'), el('ul', {}, v.repairs.map(h => el('li', {}, `#${h.attempt} (${h.failing.join(', ')}): ${h.summary}`)))) : null);
        break;
      }
      case 'browser': {
        const b = r.browser;
        const shots = artifacts.filter(a => /^screenshots\/.*\.png$/.test(a.name));
        const figures = await Promise.all(shots.slice(0, 24).map(async a => {
          let src = '';
          try { src = await artifactUrl(task.id, a.name); } catch { /* missing */ }
          return el('figure', {}, el('img', { src, alt: escapeHtml(a.name), loading: 'lazy' }), el('figcaption', {}, a.name.replace('screenshots/', '')));
        }));
        put(view, 
          !b ? el('p', {}, 'Browser QA has not run.') : b.skipped ? el('p', {}, 'Not run: ' + b.skipped) : el('div', {},
            el('p', {}, `App ${b.app && b.app.baseUrl || 'did not start'} · `, el('b', { class: b.passed ? 'ok-t' : 'bad-t' }, b.passed ? 'passed' : 'problems found')),
            el('p', { class: b.visual && b.visual.performed ? 'ok-t' : 'warn-t' }, b.visual && b.visual.performed ? `Visual verification performed (${b.visual.reviews.length} screenshots)` : 'Visual verification NOT performed: ' + (b.visual && b.visual.reason || '')),
            el('table', {}, el('tr', {}, el('th', {}, 'Route'), el('th', {}, 'HTTP'), el('th', {}, 'Result'), el('th', {}, 'Issues')),
              (b.routes || []).map(x => el('tr', {}, el('td', {}, x.path), el('td', {}, x.status ?? '—'), el('td', { class: x.passed ? 'ok-t' : 'bad-t' }, x.passed ? 'ok' : 'fail'), el('td', {}, (x.issues || []).map(i => i.text).join(' · ') || '—'))))),
          figures.length ? el('div', { class: 'shots' }, figures) : null);
        break;
      }
      case 'reviews': {
        const reviews = r.reviews || [];
        put(view, reviews.length ? el('div', {}, reviews.map(rv => el('div', { class: 'panel' }, el('h4', {}, `${rv.reviewer} — ${rv.findings.length} finding(s)`), el('p', { class: 'muted' }, rv.summary),
          el('ul', {}, rv.findings.map(f => el('li', {}, el('b', { class: f.severity === 'critical' || f.severity === 'high' ? 'bad-t' : 'warn-t' }, f.severity), ` ${f.title} — `, el('span', { class: 'mono' }, `${f.file || '?'}${f.line ? ':' + f.line : ''}`), el('div', { class: 'muted' }, f.detail))))))) : 'No reviews yet.');
        break;
      }
      case 'changes': {
        const diff = await artifactText(task.id, 'changes.diff');
        const files = r.files || [];
        const pre = el('pre', { class: 'diff' });
        for (const line of (diff || 'No diff yet (it is written when verification finishes).').split('\n')) {
          pre.append(el('span', { class: line.startsWith('+') && !line.startsWith('+++') ? 'add' : line.startsWith('-') && !line.startsWith('---') ? 'del' : line.startsWith('@@') ? 'hunk' : '' }, line + '\n'));
        }
        put(view, files.length ? el('ul', {}, files.map(f => el('li', {}, el('span', { class: 'mono' }, f.path), ` +${f.added}/-${f.removed}`, f.dirtyBefore ? el('span', { class: 'warn-t' }, ` · had your uncommitted changes (original: ${f.backup})`) : ''))) : null, pre);
        break;
      }
      case 'report': {
        const text = await artifactText(task.id, 'report.md');
        put(view, el('pre', { class: 'report' }, text || 'The report is written when the task finishes.'));
        break;
      }
    }
  }

  function describe(e) {
    const d = e.data || {};
    switch (e.type) {
      case 'state': return `${d.from} → ${d.to}${d.reason ? ' — ' + d.reason : ''}`;
      case 'tool_start': { const a = d.args || {}; return `→ ${d.tool} ${a.command || a.path || a.url || a.selector || a.action || ''}`; }
      case 'tool_end': return `${d.ok ? '✔' : '✖'} ${d.tool}${d.ok ? '' : ' ' + d.kind + ': ' + (d.error || '')} (${d.ms} ms)`;
      case 'agent_turn': return d.text ? '💬 ' + d.text : `turn ${d.turn}`;
      case 'validation_end': return `${d.ok ? '✔' : '✖'} ${d.command}${d.ok ? '' : ' (' + d.failureClass + ')'}`;
      case 'llm_error': return `model error ${d.errorClass} ${d.provider}:${d.model} — ${d.message}`;
      default: return e.message || e.type;
    }
  }

  // ── approvals view ──
  let approvalFocusIndex = -1;
  
  async function loadApprovals() {
    const { tasks } = await api('/api/tasks?limit=200');
    const withPending = tasks.filter(t => t.pendingApprovals);
    const pending = [];
    for (const t of withPending) {
      const { approvals } = await api(`/api/tasks/${t.id}`);
      for (const a of approvals.filter(x => x.status === 'pending')) pending.push([t.id, a]);
    }
    // Unchanged list: keep the cards (and any armed two-step button).
    if (unchanged('approvals', pending.map(([id, a]) => id + a.id))) return;
    const cards = pending.map(([id, a]) => approvalCard(id, a));
    put($('#approvalList'), ...(cards.length ? cards : [el('p', { class: 'muted' }, 'Nothing waiting for you.')]));
    setupApprovalKeyboard();
  }

  function setupApprovalKeyboard() {
    const container = $('#approvalList');
    if (!container) return;
    
    const cards = container.querySelectorAll('.card.alert[tabindex="0"]');
    if (!cards.length) { approvalFocusIndex = -1; return; }
    
    // Remove old listeners
    container.removeEventListener('keydown', handleApprovalKeydown);
    
    // Focus first card if none focused
    if (approvalFocusIndex === -1) {
      approvalFocusIndex = 0;
      cards[0].focus();
      cards[0].classList.add('focused');
    }
    
    // Clamp index
    approvalFocusIndex = Math.max(0, Math.min(approvalFocusIndex, cards.length - 1));
    cards[approvalFocusIndex].focus();
    cards[approvalFocusIndex].classList.add('focused');
    
    // Add keydown listener
    container.addEventListener('keydown', handleApprovalKeydown);
  }
  
  function handleApprovalKeydown(e) {
    const container = $('#approvalList');
    if (!container) return;
    
    const cards = container.querySelectorAll('.card.alert[tabindex="0"]');
    if (!cards.length) return;
    
    // Only handle when approvals view is active
    if (state.view !== 'approvals') return;
    
    switch (e.key) {
      case 'ArrowDown':
      case 'Tab':
        if (e.key === 'Tab' && e.shiftKey) {
          // Shift+Tab handled by browser focus
          return;
        }
        e.preventDefault();
        approvalFocusIndex = (approvalFocusIndex + 1) % cards.length;
        updateApprovalFocus(cards);
        break;
      case 'ArrowUp':
      case 'Shift':
        if (e.key === 'Shift') return; // Don't handle shift alone
        if (e.key === 'Tab' && !e.shiftKey) return; // Normal Tab handled by browser
        e.preventDefault();
        approvalFocusIndex = (approvalFocusIndex - 1 + cards.length) % cards.length;
        updateApprovalFocus(cards);
        break;
      case 'y':
      case 'Y':
        e.preventDefault();
        triggerApproval(cards[approvalFocusIndex], true);
        break;
      case 'n':
      case 'N':
        e.preventDefault();
        triggerApproval(cards[approvalFocusIndex], false);
        break;
      case 'Escape':
        cards[approvalFocusIndex].blur();
        cards[approvalFocusIndex].classList.remove('focused');
        approvalFocusIndex = -1;
        break;
    }
  }
  
  function updateApprovalFocus(cards) {
    cards.forEach((card, i) => {
      if (i === approvalFocusIndex) {
        card.classList.add('focused');
        card.focus();
      } else {
        card.classList.remove('focused');
      }
    });
  }
  
  function triggerApproval(card, approved) {
    const taskId = card.dataset.taskId;
    const approvalId = card.dataset.approvalId;
    if (!taskId || !approvalId) return;
    
    approveAction(taskId, approvalId, approved).then(() => {
      // After approval, refresh the list
      approvalFocusIndex = -1;
      refresh();
    });
  }

  // ── schedules view ──
  async function loadSchedules() {
    const { schedules, timeZone, schedulerRunning } = await api('/api/schedules');
    if (unchanged('schedules', [schedules, schedulerRunning])) return;
    $('#scheduleNote').textContent = `Times are in ${timeZone}. ${schedulerRunning ? 'The scheduler runs in this Command Center.' : 'The scheduler is not running here (started with --no-scheduler).'} Create schedules with \`danavam schedule add\`; they start disabled.`;
    put($('#scheduleList'), ...(schedules.length ? schedules.map(s => el('div', { class: 'card' },
      el('h3', {}, (s.enabled ? '● ' : '○ ') + s.name),
      el('div', {}, s.describe, s.nextRunAt ? el('span', { class: 'muted' }, ' · next ' + new Date(s.nextRunAt).toLocaleString()) : null),
      el('div', { class: 'muted' }, s.task.objective),
      el('div', { class: 'muted mono' }, s.task.workingDir),
      s.lastRunAt ? el('div', { class: 'muted' }, `last run ${new Date(s.lastRunAt).toLocaleString()} → ${s.lastTaskId}`) : null,
      el('div', { class: 'actions' },
        el('button', { class: 'btn', onclick: () => post(`/api/schedules/${s.id}/${s.enabled ? 'disable' : 'enable'}`).then(refresh, e => alertLine(e.message)) }, s.enabled ? 'Disable' : 'Enable'),
        el('button', { class: 'btn', onclick: () => post(`/api/schedules/${s.id}/run`).then(refresh, e => alertLine(e.message)) }, 'Run now')))) : [el('p', { class: 'muted' }, 'No schedules.')]));
  }

  // C045: Usage view
  async function loadUsage() {
    const data = await api('/api/free-models');
    // Providers
    const providerCards = data.providers.map(p => {
      if (p.percent === null) return null;
      const level = p.percent >= 90 ? 'critical' : p.percent >= 70 ? 'warn' : p.percent >= 50 ? 'info' : '';
      const left = [];
      if (p.remainingRequests !== null) left.push(`${freeModels.formatNumber(p.remainingRequests)} requests`);
      if (p.remainingTokens !== null) left.push(`${freeModels.formatNumber(p.remainingTokens)} tokens`);
      return el('div', { class: 'card' + (level ? ' alert' : '') },
        el('div', { class: 'card-head' },
          el('span', { class: 'badge s-' + (p.percent >= 90 ? 'critical' : p.percent >= 70 ? 'warn' : p.percent >= 50 ? 'warn' : 'info') }, p.percent + '%'),
          el('strong', {}, p.name),
          p.estimated && el('span', { class: 'muted' }, '(estimate)')
        ),
        el('div', { class: 'muted' },
          `Tokens: ${freeModels.formatNumber(p.tokens)}/${freeModels.formatNumber(p.tokensPerDay)} · ` +
          `Requests: ${p.requests}/${p.requestsPerDay || '∞'}`
        ),
        left.length ? el('div', { class: 'muted' }, left.join(', ') + ' left') : null
      );
    }).filter(Boolean);
    put($('#usageProviders'), ...(providerCards.length ? providerCards : [el('p', { class: 'muted' }, 'No providers with daily limits.')]));

    // Waterfall
    const wf = data.waterfall.map(s => `${s.provider}:${s.model}`).join('  →  ');
    $('#usageWaterfall').textContent = wf + '  (local Ollama has no daily limit)';
  }

  // ── chat view: the real Claude Code CLI, streamed ──
  async function loadChat() {
    if (!chatState.info || Date.now() - (chatState.infoAt || 0) > 15000) {
      try {
        chatState.info = await api('/api/chat/info');
        chatState.infoAt = Date.now();
      } catch (e) { alertLine(e.message); return; }
    }
    const { sessions } = await api('/api/chat/sessions');
    chatState.sessions = sessions;
    renderChatList();
    if (chatState.session) {
      const fresh = sessions.find(s => s.id === chatState.session.id);
      if (!fresh) { chatState.session = null; showNewChat(); return; }
      const wasRunning = chatState.running;
      chatState.running = Boolean(fresh.running);
      updateChatControls();
      if (!chatState.running && (wasRunning || fresh.updatedAt !== chatState.session.updatedAt)) {
        await selectChat(fresh.id);
      }
      return;
    }
    if (chatState.newChat) return;
    const wanted = localStorage.getItem('danavamChat');
    const found = sessions.find(s => s.id === wanted) || sessions[0];
    if (found) await selectChat(found.id);
    else showNewChat();
  }

  async function loadChatListOnly() {
    const { sessions } = await api('/api/chat/sessions');
    chatState.sessions = sessions;
    chatState.listSig = '';
    renderChatList();
  }

  function renderChatList() {
    const list = $('#chatList');
    if (!list) return;
    const sig = JSON.stringify(chatState.sessions.map(s => [s.id, s.title, s.updatedAt, s.running]));
    if (sig === chatState.listSig) return;
    chatState.listSig = sig;
    put(list, ...chatState.sessions.map(s => el('li', {
      class: (chatState.session && chatState.session.id === s.id ? 'active' : '') + (s.running ? ' running' : ''),
      role: 'option',
      'aria-selected': chatState.session && chatState.session.id === s.id ? 'true' : 'false',
      tabindex: '0',
      onclick: () => selectChat(s.id),
      onkeydown: ev => { if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); selectChat(s.id); } }
    },
      el('div', { class: 'title' }, s.title),
      el('div', { class: 'meta' },
        s.running ? el('span', { class: 'live' }, 'answering') : null,
        el('span', {}, ago(s.updatedAt)),
        s.model ? el('span', { class: 'mono' }, String(s.model).split('/').pop()) : null))));
    if (!chatState.sessions.length) put(list, el('li', { class: 'muted' }, 'No chats yet.'));
  }

  function showNewChat() {
    chatState.newChat = true;
    chatState.session = null;
    chatState.running = false;
    chatState.listSig = '';
    renderChatList();
    updateChatControls();
    $('#chatPanel').classList.add('hidden');
    $('#chatEmpty').classList.add('hidden');
    $('#chatNew').classList.remove('hidden');
    const info = chatState.info;
    if (!info) return;
    $('#chatWorkingDir').value = localStorage.getItem('danavamChatDir') || info.defaultWorkingDir || '';
    const profile = $('#chatProfile');
    const usable = info.profiles.filter(p => p.available !== false);
    const previousProfile = profile.value;
    put(profile, ...info.profiles.map(p => el('option', {
      value: p.id,
      disabled: p.available === false
    }, p.label + (p.available === false ? ' - not available' : ''))));
    const keep = usable.find(p => p.id === previousProfile);
    const fallback = usable.find(p => p.id === 'danavam') || usable[0];
    profile.value = (keep || fallback || { id: '' }).id;
    const permission = $('#chatPermission');
    if (!permission.options.length) {
      for (const m of info.permissionModes) {
        // Full access is a deliberate toggle inside a chat, not a quiet default.
        if (m.id === 'bypassPermissions') continue;
        permission.append(el('option', { value: m.id }, m.label));
      }
      permission.value = 'default';
    }
    updateChatProfileHint();
    updateChatBrowserHint();
  }

  function updateChatBrowserHint() {
    const info = chatState.info;
    const hint = $('#chatBrowserHint');
    if (!info || !hint) return;
    const browser = info.browser || {};
    const mode = browser.mode || 'auto';
    if (mode !== 'launch' && browser.attachable) {
      hint.textContent = 'Browser tools open a Danavam tab in your open Chrome/Edge automatically. You can watch every step. ' +
        'Clicking and typing need Full access.';
      hint.className = 'muted chat-browser-hint';
      return;
    }
    if (mode === 'attach') {
      hint.textContent = 'This chat is set to use your open Chrome/Edge, but it is not connected yet. ' +
        'Run `danavam browser connect` once and click Allow.';
      hint.className = 'muted chat-browser-hint';
      return;
    }
    hint.textContent = `Browser tools open a visible ${browser.installed ? 'Chrome/Edge' : 'Chromium'} window automatically when needed. You can watch every step. ` +
      'Clicking and typing need Full access. Optional: to use your own browser profile, run `danavam browser connect` once and click Allow.';
    hint.className = 'muted chat-browser-hint';
  }

  function updateChatProfileHint() {
    const info = chatState.info;
    const hint = $('#chatProfileHint');
    if (!info || !hint) return;
    const selected = $('#chatProfile').value;
    const chosen = (info.profiles || []).find(p => p.id === selected);
    if (!info.claude.available) {
      hint.textContent = 'Claude Code CLI was not found. Install it with `npm install -g @anthropic-ai/claude-code`, then restart the Command Center.';
      hint.className = 'bad-t';
    } else if (chosen && chosen.available === false) {
      hint.textContent = chosen.hint || 'This profile is not available.';
      hint.className = 'warn-t';
    } else {
      const note = chatState.info.browser ? ' Browser tools work with this profile.' : '';
      hint.textContent = 'Claude Code ' + (info.claude.version || '') + ' · ' + (CHAT_PROFILE_LABELS[selected] || selected) + note;
      hint.className = 'muted';
    }
  }

  async function selectChat(id) {
    try {
      const { session, running } = await api('/api/chat/sessions/' + encodeURIComponent(id));
      chatState.session = session;
      chatState.running = Boolean(running);
      chatState.newChat = false;
      chatState.streamEl = null;
      chatState.streamText = '';
      localStorage.setItem('danavamChat', id);
      $('#chatNew').classList.add('hidden');
      $('#chatEmpty').classList.add('hidden');
      $('#chatPanel').classList.remove('hidden');
      renderChatHeader();
      renderChatTranscript();
      chatState.listSig = '';
      renderChatList();
    } catch (e) {
      alertLine(e.message);
    }
  }

  function renderChatHeader() {
    const s = chatState.session;
    if (!s) return;
    $('#chatTitle').textContent = s.title || 'Chat';
    const bits = [
      s.workingDir,
      CHAT_PROFILE_LABELS[s.profile] || s.profile,
      CHAT_PERMISSION_LABELS[s.permissionMode] || s.permissionMode
    ];
    if (s.model) bits.push(s.model);
    if (s.usage && s.usage.turns) bits.push(s.usage.turns + ' turn' + (s.usage.turns === 1 ? '' : 's'));
    $('#chatMeta').textContent = bits.join(' · ');
    if (s.permissionMode !== 'bypassPermissions') chatState.lastSafePermission = s.permissionMode;
    $('#chatFullAccess').checked = s.permissionMode === 'bypassPermissions';
    updateChatControls();
  }

  function updateChatControls() {
    const running = chatState.running;
    const has = Boolean(chatState.session);
    $('#chatStop').classList.toggle('hidden', !running);
    $('#chatSend').disabled = running || !has;
    $('#chatInput').disabled = running || !has;
    $('#chatFullAccess').disabled = running || !has;
    $('#chatStatus').textContent = running ? 'Claude is working…' : '';
    $('#chatStatus').className = running ? 'muted live' : 'muted';
  }

  function renderChatTranscript() {
    const s = chatState.session;
    if (!s) return;
    const box = $('#chatTranscript');
    put(box, ...(s.messages.length
      ? s.messages.map(chatMessageNode)
      : [el('div', { class: 'chat-note' }, 'Ask anything. Claude Code can read files, edit code, run commands, search the web and drive a visible Chrome window in ' + s.workingDir + '.')]));
    chatState.streamEl = null;
    chatState.streamText = '';
    scrollChat(true);
  }

  function chatMessageNode(m) {
    if (m.role === 'user') return el('div', { class: 'chat-msg user' }, el('div', { class: 'bubble' }, m.text));
    if (m.role === 'assistant') return el('div', { class: 'chat-msg assistant' }, el('div', { class: 'bubble' + (m.status === 'streaming' ? ' streaming' : '') }, m.text || '…'));
    if (m.role === 'tool') return chatToolNode(m);
    if (m.role === 'error') return el('div', { class: 'chat-msg error' }, el('div', { class: 'bubble' }, '⚠ ' + m.text));
    return el('div', { class: 'chat-note' }, m.text);
  }

  function chatToolLabel(name) {
    const text = String(name || 'tool');
    const browser = /^mcp__danavam-browser__browser_(.+)$/.exec(text);
    return browser ? 'browser.' + browser[1] : text;
  }

  function chatToolNode(m) {
    const input = m.input ? JSON.stringify(m.input, null, 2) : '';
    const status = m.status === 'running' ? ' · running' : m.isError ? ' · failed' : '';
    const label = chatToolLabel(m.name);
    const icon = label.startsWith('browser.') ? '🌐' : '🔧';
    return el('div', { class: 'chat-msg tool' },
      el('details', {
        class: 'chat-tool' + (m.isError ? ' error' : '') + (m.status === 'running' ? ' running' : ''),
        'data-tool-id': m.toolId || m.id || '',
        open: m.status === 'running' ? true : null
      },
        el('summary', {}, icon + ' ' + label + status),
        input ? el('pre', {}, input) : null,
        m.output ? el('pre', { class: 'tool-output' }, m.output) : null));
  }

  function scrollChat(force = false) {
    const box = $('#chatTranscript');
    if (!box) return;
    const near = box.scrollHeight - box.scrollTop - box.clientHeight < 140;
    if (force || near) box.scrollTop = box.scrollHeight;
  }

  function appendChatDelta(text) {
    const box = $('#chatTranscript');
    if (!chatState.streamEl) {
      const bubble = el('div', { class: 'bubble streaming' });
      box.append(el('div', { class: 'chat-msg assistant' }, bubble));
      chatState.streamEl = bubble;
      chatState.streamText = '';
    }
    chatState.streamText += text;
    chatState.streamEl.textContent = chatState.streamText;
    scrollChat();
  }

  function setChatStreamText(text) {
    if (!chatState.streamEl) {
      const bubble = el('div', { class: 'bubble streaming' });
      $('#chatTranscript').append(el('div', { class: 'chat-msg assistant' }, bubble));
      chatState.streamEl = bubble;
    }
    chatState.streamText = text;
    chatState.streamEl.textContent = text;
    scrollChat();
  }

  function finishChatStream() {
    if (!chatState.streamEl) return;
    chatState.streamEl.classList.remove('streaming');
    chatState.streamEl = null;
    chatState.streamText = '';
  }

  function handleChatSse(block, sessionId) {
    let event = 'message';
    const dataLines = [];
    for (const line of block.split('\n')) {
      if (line.startsWith('event:')) event = line.slice(6).trim();
      else if (line.startsWith('data:')) dataLines.push(line.slice(5).trimStart());
    }
    if (!dataLines.length) return;
    let data;
    try { data = JSON.parse(dataLines.join('\n')); } catch { return; }
    handleChatEvent(event, data, sessionId);
  }

  function handleChatEvent(event, data, sessionId) {
    // The user can open another chat while this one is still answering. Its
    // stream must not paint into the other chat's transcript.
    if (!chatState.session || chatState.session.id !== sessionId) return;
    if (event === 'init') {
      if (chatState.session) {
        if (data.claudeSessionId) chatState.session.claudeSessionId = data.claudeSessionId;
        if (data.model) chatState.session.model = data.model;
        renderChatHeader();
      }
      return;
    }
    if (event === 'delta') { appendChatDelta(data.text || ''); return; }
    if (event === 'assistant') { setChatStreamText(data.text || ''); return; }
    if (event === 'tool_start') {
      finishChatStream();
      $('#chatTranscript').append(chatToolNode({ role: 'tool', name: data.name, input: data.input, toolId: data.id, status: 'running', isError: false }));
      scrollChat();
      return;
    }
    if (event === 'tool_end') {
      const box = $('#chatTranscript');
      const cards = [...box.querySelectorAll('.chat-tool')];
      const card = cards.find(c => c.dataset.toolId === data.id) || [...cards].reverse().find(c => c.classList.contains('running'));
      if (card) {
        card.classList.remove('running');
        card.classList.toggle('error', Boolean(data.isError));
        const summary = card.querySelector('summary');
        const label = chatToolLabel(data.name);
        if (summary) summary.textContent = (label.startsWith('browser.') ? '🌐 ' : '🔧 ') + label + (data.isError ? ' · failed' : '');
        if (data.output && !card.querySelector('.tool-output')) card.append(el('pre', { class: 'tool-output' }, data.output));
      }
      scrollChat();
      return;
    }
    if (event === 'note') {
      $('#chatTranscript').append(el('div', { class: 'chat-note' }, data.text));
      scrollChat();
      return;
    }
    if (event === 'stopped') {
      $('#chatTranscript').append(el('div', { class: 'chat-note' }, 'Stopped by you.'));
      scrollChat();
      return;
    }
    if (event === 'error') {
      $('#chatTranscript').append(el('div', { class: 'chat-msg error' }, el('div', { class: 'bubble' }, '⚠ ' + (data.error || 'Claude Code failed.'))));
      scrollChat();
    }
  }

  async function sendChat(ev) {
    ev.preventDefault();
    const s = chatState.session;
    if (!s || chatState.running) return;
    const sessionId = s.id;
    const input = $('#chatInput');
    const text = input.value.trim();
    if (!text) return;
    input.value = '';
    chatState.running = true;
    chatState.streamEl = null;
    chatState.streamText = '';
    updateChatControls();
    $('#chatTranscript').append(el('div', { class: 'chat-msg user' }, el('div', { class: 'bubble' }, text)));
    scrollChat(true);
    const controller = new AbortController();
    chatState.controller = controller;
    try {
      const res = await fetch(`/api/chat/sessions/${encodeURIComponent(s.id)}/messages`, {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
        body: JSON.stringify({ text }),
        signal: controller.signal
      });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body.error || ('HTTP ' + res.status));
      }
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buf = '';
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        let index;
        while ((index = buf.indexOf('\n\n')) !== -1) {
          const block = buf.slice(0, index);
          buf = buf.slice(index + 2);
          handleChatSse(block, sessionId);
        }
      }
    } catch (error) {
      if (error.name !== 'AbortError') {
        $('#chatTranscript').append(el('div', { class: 'chat-msg error' }, el('div', { class: 'bubble' }, '⚠ ' + error.message)));
        scrollChat();
      }
    } finally {
      if (chatState.session && chatState.session.id === sessionId) {
        chatState.running = false;
        chatState.controller = null;
        finishChatStream();
        updateChatControls();
        await selectChat(sessionId).catch(() => {});
      }
      await loadChatListOnly().catch(() => {});
    }
  }

  async function stopChat() {
    const s = chatState.session;
    if (!s) return;
    if (chatState.controller) chatState.controller.abort();
    try { await post(`/api/chat/sessions/${encodeURIComponent(s.id)}/stop`); } catch (e) { alertLine(e.message); }
    chatState.running = false;
    finishChatStream();
    updateChatControls();
    $('#chatTranscript').append(el('div', { class: 'chat-note' }, 'Stopping…'));
    scrollChat();
  }

  async function deleteChat() {
    const s = chatState.session;
    if (!s) return;
    const btn = $('#chatDelete');
    if (!btn.classList.contains('armed')) {
      btn.classList.add('armed');
      btn.textContent = 'Click again to delete';
      setTimeout(() => { btn.classList.remove('armed'); btn.textContent = 'Delete'; }, 5000);
      return;
    }
    btn.classList.remove('armed');
    btn.textContent = 'Delete';
    try {
      await api('/api/chat/sessions/' + encodeURIComponent(s.id), { method: 'DELETE' });
      chatState.session = null;
      chatState.listSig = '';
      localStorage.removeItem('danavamChat');
      await loadChatListOnly();
      showNewChat();
    } catch (e) { alertLine(e.message); }
  }

  $('#newChat').addEventListener('click', showNewChat);
  $('#chatProfile').addEventListener('change', updateChatProfileHint);
  $('#chatStop').addEventListener('click', stopChat);
  $('#chatDelete').addEventListener('click', deleteChat);
  $('#chatForm').addEventListener('submit', sendChat);
  $('#chatInput').addEventListener('keydown', ev => {
    if (ev.key === 'Enter' && !ev.shiftKey && !ev.isComposing) { ev.preventDefault(); $('#chatForm').requestSubmit(); }
  });
  $('#chatNew').addEventListener('submit', async ev => {
    ev.preventDefault();
    const out = $('#chatNewResult');
    try {
      const workingDir = $('#chatWorkingDir').value.trim();
      localStorage.setItem('danavamChatDir', workingDir);
      const { session } = await post('/api/chat/sessions', {
        workingDir,
        profile: $('#chatProfile').value,
        permissionMode: $('#chatPermission').value
      });
      chatState.newChat = false;
      await selectChat(session.id);
      await loadChatListOnly();
    } catch (e) { flash(out, e.message, false); }
  });
  $('#chatFullAccess').addEventListener('change', async ev => {
    const s = chatState.session;
    if (!s) return;
    const enabled = ev.target.checked;
    if (enabled && !window.confirm('Full access lets Claude run any command and change any file without asking. Only use it in a folder you trust. Continue?')) {
      ev.target.checked = false;
      return;
    }
    try {
      const { session } = await api('/api/chat/sessions/' + encodeURIComponent(s.id), {
        method: 'PATCH',
        body: JSON.stringify({ permissionMode: enabled ? 'bypassPermissions' : (chatState.lastSafePermission || 'default') })
      });
      chatState.session = session;
      renderChatHeader();
    } catch (e) {
      ev.target.checked = !enabled;
      alertLine(e.message);
    }
  });

  // ── desktop view: Freefall tasks, live frame, steps and approvals ──
  function clearDesktopFrame(note) {
    if (desktopState.frameUrl) {
      URL.revokeObjectURL(desktopState.frameUrl);
      desktopState.frameUrl = null;
    }
    desktopState.frameFor = null;
    desktopState.frameAt = 0;
    desktopState.frameFailedAt = 0;
    const img = $('#desktopFrame');
    if (img) { img.removeAttribute('src'); img.classList.add('hidden'); }
    if (note !== undefined) {
      const caption = $('#desktopFrameNote');
      if (caption) caption.textContent = note;
    }
  }

  function desktopBadge(status) {
    return el('span', { class: 'badge d-' + status }, status);
  }

  function renderDesktopApprovalBadge(pending) {
    const count = Math.max(0, Number(pending) || 0);
    const badge = $('#desktopApprovalCount');
    if (!badge) return;
    badge.textContent = String(count);
    badge.classList.toggle('hidden', !count);
  }

  function renderDesktopList(sessions) {
    const sig = JSON.stringify(sessions.map(s => [s.id, s.task, s.mode, s.status, s.pendingApprovals, s.finishedAt, s.provider || '', s.decider || '']));
    if (sig === desktopState.listSig) return;
    desktopState.listSig = sig;
    const items = sessions.map(s => {
      const pairNote = desktopPairNote(s.provider, s.decider);
      return el('li', {
        class: s.id === desktopState.selected ? 'active' : '',
        role: 'option',
        'aria-selected': s.id === desktopState.selected ? 'true' : 'false',
        tabindex: '0',
        onclick: () => selectDesktop(s.id),
        onkeydown: ev => { if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); selectDesktop(s.id); } }
      },
        el('div', { class: 'title', title: s.task }, s.task),
        el('div', { class: 'meta' },
          desktopBadge(s.status),
          el('span', {}, s.mode),
          s.pendingApprovals ? el('span', { class: 'pill' }, s.pendingApprovals + ' approval') : null,
          el('span', {}, time(s.startedAt))),
        pairNote ? el('div', { class: 'meta desktop-pair' }, pairNote) : null);
    });
    put($('#desktopList'), ...(items.length ? items : [el('li', { class: 'muted' }, 'No desktop tasks yet.')]));
  }

  function desktopPairNote(provider, decider) {
    const p = typeof provider === 'string' ? provider.trim() : '';
    const d = typeof decider === 'string' ? decider.trim() : '';
    if (!p && !d) return '';
    const parts = [];
    if (p) parts.push(`provider ${p}`);
    if (d) parts.push(`decider ${d}`);
    return `Freefall: ${parts.join('; ')}`;
  }

  function desktopApprovalNote(approval) {
    return desktopPairNote(approval.desktopProvider, approval.desktopDecider);
  }

  function desktopDecisionBy(decidedBy) {
    const value = typeof decidedBy === 'string' ? decidedBy.trim().slice(0, 40) : '';
    return value ? `by ${value}` : '';
  }

  function renderDesktopDetail(detail) {
    const session = detail.session;
    $('#desktopEmpty').classList.add('hidden');
    $('#desktopPanel').classList.remove('hidden');
    $('#desktopTitle').textContent = session.task;
    const pairNote = desktopPairNote(session.provider, session.decider);
    $('#desktopMeta').textContent = `${session.mode} · ${session.status} · started ${new Date(session.startedAt).toLocaleTimeString()}${pairNote ? ` · ${pairNote}` : ''}`;
    const running = session.status === 'running';
    $('#desktopStop').classList.toggle('hidden', !running);
    $('#desktopStop').disabled = !running;

    const approvals = detail.approvals || [];
    const approvalsSig = JSON.stringify(approvals.map(a => [a.id, a.summary, a.desktopProvider || '', a.desktopDecider || '']));
    if (approvalsSig !== desktopState.approvalsSig) {
      desktopState.approvalsSig = approvalsSig;
      put($('#desktopApprovals'), ...approvals.map(a => {
        const base = `/api/desktop/sessions/${encodeURIComponent(session.id)}/approvals/${encodeURIComponent(a.id)}`;
        const providerNote = desktopApprovalNote(a);
        return el('div', { class: 'card alert', 'data-approval-id': a.id },
          el('h3', {}, '🔴 Desktop approval needed'),
          el('div', { class: 'mono' }, a.summary),
          providerNote ? el('div', { class: 'muted desktop-approval-note' }, providerNote) : null,
          el('div', { class: 'muted' }, `requested ${ago(a.requestedAt)} · session ${session.id.slice(-6)}`),
          el('div', { class: 'actions' },
            confirmButton('Approve', 'Really approve?', () => post(base, { approved: true }), 'ok'),
            el('button', { class: 'btn danger', type: 'button', onclick: () => post(base, { approved: false }).then(() => loadDesktop(), e => alertLine(e.message)) }, 'Refuse')));
      }));
    }

    const events = detail.events || [];
    // The pair and who decided are part of the signature: a late configured-
    // pair fill changes only the fields, not the text, so the row must still
    // re-render.
    const stepsSig = JSON.stringify(events.map(e => [
      e.seq, e.type, e.text, e.desktopProvider || null, e.desktopDecider || null, e.decidedBy || null
    ]));
    if (stepsSig !== desktopState.stepsSig) {
      desktopState.stepsSig = stepsSig;
      const box = $('#desktopSteps');
      const nearBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 30;
      put(box, ...events.map(e => {
        const pairNote = desktopPairNote(e.desktopProvider, e.desktopDecider);
        const byNote = desktopDecisionBy(e.decidedBy);
        return el('div', { class: 'desktop-step step-' + (e.type || 'step') },
          el('span', { class: 'ts' }, time(e.at)),
          el('span', { class: 'msg' }, e.text),
          byNote || pairNote ? el('span', { class: 'meta' },
            byNote ? el('span', { class: 'by' }, byNote) : null,
            pairNote ? el('span', { class: 'pair' }, pairNote) : null) : null);
      }));
      if (nearBottom) box.scrollTop = box.scrollHeight;
    }

    const summary = $('#desktopSummary');
    if (session.status === 'running' || session.status === 'stopping') {
      summary.classList.add('hidden');
      put(summary);
    } else {
      summary.classList.remove('hidden');
      const meta = [
        session.path ? 'path ' + session.path : null,
        session.turns != null ? `${session.turns} turn(s)` : null,
        session.commands != null ? `${session.commands} command(s)` : null,
        session.frames != null ? `${session.frames} frame(s)` : null,
        session.durationMs != null ? `${Math.round(session.durationMs / 1000)} s` : null
      ].filter(Boolean).join(' · ');
      put(summary,
        el('h3', {}, session.status === 'completed' ? 'Finished' : session.status === 'stopped' ? 'Stopped' : 'Failed'),
        el('div', {}, session.summary || session.error || 'Desktop task ended.'),
        meta ? el('div', { class: 'muted' }, meta) : null);
    }

    if (session.status === 'running') {
      const frameDue = desktopState.frameFor !== session.id || Date.now() - desktopState.frameAt >= 1000;
      const retryOk = !desktopState.frameFailedAt || Date.now() - desktopState.frameFailedAt >= 5000;
      if (!desktopState.frameBusy && frameDue && retryOk) {
        if (desktopState.frameFor !== session.id) $('#desktopFrameNote').textContent = 'Loading live frame…';
        refreshDesktopFrame(session);
      }
    } else if (desktopState.frameUrl || desktopState.frameFor || desktopState.frameFailedAt) {
      clearDesktopFrame('Live frame stops when the task ends.');
    }
  }

  async function refreshDesktopFrame(session) {
    if (desktopState.frameBusy) return;
    desktopState.frameBusy = true;
    try {
      const res = await fetch(`/api/desktop/sessions/${encodeURIComponent(session.id)}/frame`, {
        headers: { Authorization: 'Bearer ' + token }
      });
      if (!res.ok) {
        let message = 'HTTP ' + res.status;
        try { const body = await res.json(); if (body && body.error) message = body.error; } catch { /* not JSON */ }
        throw new Error(message);
      }
      const blob = await res.blob();
      if (desktopState.selected !== session.id) return;
      const url = URL.createObjectURL(blob);
      if (desktopState.frameUrl) URL.revokeObjectURL(desktopState.frameUrl);
      desktopState.frameUrl = url;
      desktopState.frameFor = session.id;
      desktopState.frameAt = Date.now();
      desktopState.frameFailedAt = 0;
      const img = $('#desktopFrame');
      img.src = url;
      img.classList.remove('hidden');
      $('#desktopFrameNote').textContent = `Live frame · ${new Date().toLocaleTimeString()}`;
    } catch (e) {
      if (desktopState.selected === session.id) {
        desktopState.frameFailedAt = Date.now();
        $('#desktopFrame').classList.add('hidden');
        $('#desktopFrameNote').textContent = 'Live frame unavailable: ' + e.message;
      }
    } finally {
      desktopState.frameBusy = false;
    }
  }

  function renderDesktopHistoryAction(sessions) {
    const finished = sessions.filter(s => s.finishedAt).length;
    const host = $('#desktopHistoryActions');
    if (host.dataset.finished === String(finished)) return;
    host.dataset.finished = String(finished);
    put(host, finished
      ? confirmButton('Clear finished', 'Really clear?', async () => {
        const result = await post('/api/desktop/history/clear');
        flash($('#desktopResult'), result.cleared
          ? `Cleared ${result.cleared} finished desktop session${result.cleared === 1 ? '' : 's'}.`
          : 'No finished desktop history to clear.');
      }, 'danger')
      : null);
  }

  async function loadDesktop() {
    const status = await api('/api/desktop/status');
    desktopState.info = status;
    desktopState.sessions = status.sessions || [];
    renderDesktopHistoryAction(desktopState.sessions);
    $('#desktopInfo').textContent = status.available
      ? `Freefall desktop automation is ready${status.version ? ' (version ' + status.version + ')' : ''}. Risk confirmations wait for you here.`
      : `Freefall desktop automation is not available: ${status.reason || 'unknown reason'}`;
    $('#desktopStart').disabled = !status.available;
    let selected = desktopState.selected;
    if (!selected || !desktopState.sessions.some(s => s.id === selected)) {
      selected = desktopState.sessions.length ? desktopState.sessions[0].id : null;
      desktopState.selected = selected;
      desktopState.approvalsSig = '';
      desktopState.stepsSig = '';
      clearDesktopFrame('No live frame yet.');
    }
    renderDesktopList(desktopState.sessions);
    renderDesktopApprovalBadge(desktopState.sessions.reduce((n, s) => n + (Number(s.pendingApprovals) || 0), 0));
    if (!selected) {
      $('#desktopPanel').classList.add('hidden');
      $('#desktopEmpty').classList.remove('hidden');
      return;
    }
    const detail = await api('/api/desktop/sessions/' + encodeURIComponent(selected));
    if (desktopState.selected !== selected) return;
    desktopState.detail = detail;
    renderDesktopDetail(detail);
  }

  function selectDesktop(id) {
    if (!id) return;
    if (desktopState.selected !== id) {
      desktopState.selected = id;
      desktopState.detail = null;
      desktopState.listSig = '';
      desktopState.approvalsSig = '';
      desktopState.stepsSig = '';
      clearDesktopFrame('No live frame yet.');
      loadDesktop().catch(e => alertLine(e.message));
    }
  }

  $('#desktopForm').addEventListener('submit', async ev => {
    ev.preventDefault();
    const out = $('#desktopResult');
    const body = {
      task: $('#desktopTask').value.trim(),
      mode: $('#desktopMode').value,
      confirmDrive: $('#desktopConfirmDrive').checked
    };
    const provider = $('#desktopProvider').value.trim();
    const decider = $('#desktopDecider').value.trim();
    if (provider) body.provider = provider;
    if (decider) body.decider = decider;
    const btn = $('#desktopStart');
    btn.disabled = true;
    try {
      const { id } = await post('/api/desktop/tasks', body);
      flash(out, 'Started desktop task.');
      $('#desktopTask').value = '';
      desktopState.selected = id;
      desktopState.detail = null;
      desktopState.listSig = '';
      desktopState.approvalsSig = '';
      desktopState.stepsSig = '';
      clearDesktopFrame('No live frame yet.');
      await loadDesktop();
    } catch (e) { flash(out, e.message, false); }
    finally { btn.disabled = !(desktopState.info && desktopState.info.available); }
  });

  $('#desktopStop').addEventListener('click', async () => {
    const s = desktopState.detail && desktopState.detail.session;
    if (!s) return;
    const btn = $('#desktopStop');
    btn.disabled = true;
    try {
      await post(`/api/desktop/sessions/${encodeURIComponent(s.id)}/stop`);
      await loadDesktop();
    } catch (e) { alertLine(e.message); }
  });

  $('#desktopMode').addEventListener('change', () => {
    const drive = $('#desktopMode').value === 'drive';
    $('#desktopConfirmDrive').disabled = !drive;
    if (!drive) $('#desktopConfirmDrive').checked = false;
  });
  $('#desktopConfirmDrive').disabled = true;

  // ── new task ──
  // These two ask for opposite things, so keep exactly one selected.
  $('#autoApprove').addEventListener('change', () => {
    if ($('#autoApprove').checked) $('#approvePlan').checked = false;
  });
  $('#approvePlan').addEventListener('change', () => {
    if ($('#approvePlan').checked) $('#autoApprove').checked = false;
  });
  $('#newTask').addEventListener('submit', async ev => {
    ev.preventDefault();
    const out = $('#newResult');
    try {
      const browser = $('#browser').value;
      const { id } = await post('/api/tasks', { objective: $('#objective').value, workingDir: $('#workingDir').value, effort: $('#effort').value, approvePlan: $('#approvePlan').checked, autoApprove: $('#autoApprove').checked, browser: browser === '' ? null : browser === 'true' });
      flash(out, 'Started ' + id);
      document.querySelector('.tab[data-view="tasks"]').click();
      select(id);
    } catch (e) { flash(out, e.message, false); }
  });

  // ── polling (fallback for task list, etc.) ──
  let busy = false;
  async function refresh() {
    if (busy) return;
    busy = true;
    try {
      const health = await api('/api/health');
      const c = $('#conn');
      c.textContent = 'connected';
      c.className = 'conn ok';
      renderDesktopApprovalBadge(health && health.desktopPendingApprovals);
      if (state.view === 'tasks') { await loadTasks(); await loadDetail(); }
      else if (state.view === 'chat') await loadChat();
      else if (state.view === 'desktop') await loadDesktop();
      else if (state.view === 'approvals') { await loadTasks(); await loadApprovals(); }
      else if (state.view === 'usage') await loadUsage();
      else if (state.view === 'schedules') await loadSchedules();
    } catch (e) {
      alertLine(e.message === 'Failed to fetch' ? 'Command Center is not reachable' : e.message);
    } finally { busy = false; }
  }
  
  // Close EventSource when view changes
  document.querySelectorAll('.tab').forEach(t => t.addEventListener('click', () => {
    closeEventSource();
  }));
  
  refresh();
  // Poll less frequently since EventSource handles real-time updates for active tasks
  setInterval(refresh, 5000);
  // The desktop panel needs quick polls for steps, approvals and the live frame.
  setInterval(() => { if (state.view === 'desktop') refresh(); }, 1200);
})();
