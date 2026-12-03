/* Danavam Command Center — plain DOM, no external code, all text inserted as text. */
(() => {
  'use strict';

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

  const state = { view: 'tasks', selected: null, sub: 'timeline', lastSeq: 0, events: [], detail: null };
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
    document.querySelectorAll('.tab').forEach(x => x.classList.toggle('active', x === t));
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
    put(ul, ...tasks.map(t => el('li', { class: t.id === state.selected ? 'active' : '', onclick: () => select(t.id) },
      el('div', { class: 'title', title: t.title }, t.title),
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

  // ── task detail ──
  async function loadDetail(full = false) {
    if (!state.selected) return;
    const id = state.selected;
    const [{ task, live, interrupted, approvals, artifacts }, { events }] = await Promise.all([
      api(`/api/tasks/${id}`),
      api(`/api/tasks/${id}/events?after=${state.lastSeq}&limit=2000`)
    ]);
    if (id !== state.selected) return;
    for (const e of events) { state.events.push(e); state.lastSeq = Math.max(state.lastSeq, e.seq || 0); }
    if (state.events.length > 3000) state.events = state.events.slice(-3000);
    state.detail = { task, live, interrupted, approvals, artifacts };
    // Re-render only when something changed, so the scroll position, an
    // armed two-step button and loaded screenshots survive the 2 s poll.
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
    return el('div', { class: 'card alert' },
      el('h3', {}, '🔴 ' + a.label),
      el('div', { class: 'mono' }, a.summary),
      el('div', { class: 'muted' }, `${a.agent ? 'requested by ' + a.agent + ' · ' : ''}${a.risk} risk · ${ago(a.requestedAt)} · task ${taskId.slice(-6)}`),
      el('div', { class: 'actions' },
        confirmButton('Approve', 'Really approve?', () => post(`/api/tasks/${taskId}/approvals/${a.id}`, { approved: true }), 'ok'),
        el('button', { class: 'btn danger', onclick: () => post(`/api/tasks/${taskId}/approvals/${a.id}`, { approved: false }).then(() => { flash(result, 'Rejected'); refresh(); }, e => flash(result, e.message, false)) }, 'Reject'),
        result));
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
          return el('figure', {}, el('img', { src, alt: a.name, loading: 'lazy' }), el('figcaption', {}, a.name.replace('screenshots/', '')));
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

  // ── polling ──
  let busy = false;
  async function refresh() {
    if (busy) return;
    busy = true;
    try {
      await api('/api/health');
      const c = $('#conn');
      c.textContent = 'connected';
      c.className = 'conn ok';
      if (state.view === 'tasks') { await loadTasks(); await loadDetail(); }
      else if (state.view === 'approvals') { await loadTasks(); await loadApprovals(); }
      else if (state.view === 'schedules') await loadSchedules();
    } catch (e) {
      alertLine(e.message === 'Failed to fetch' ? 'Command Center is not reachable' : e.message);
    } finally { busy = false; }
  }
  refresh();
  setInterval(refresh, 2000);
})();
