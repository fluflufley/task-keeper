import { firebaseConfig, WEEK_STARTS_ON } from './firebase-config.js';
import { createLocalStore, normalizeTask, normalizeContexts, newId, STATUSES, STATUS_LABELS } from './store.js';

// ── Helpers ──────────────────────────────────────────────────
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const esc = (s) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

const pad = (n) => String(n).padStart(2, '0');
const ymd = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const parseYmd = (s) => {
  const [y, m, d] = s.split('-').map(Number);
  return new Date(y, m - 1, d);
};
const addDays = (s, n) => {
  const d = parseYmd(s);
  d.setDate(d.getDate() + n);
  return ymd(d);
};
const addMonths = (ym, n) => {
  const [y, m] = ym.split('-').map(Number);
  const d = new Date(y, m - 1 + n, 1);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}`;
};
const today = () => ymd(new Date());
const startOfWeek = (s) => addDays(s, -((parseYmd(s).getDay() - WEEK_STARTS_ON + 7) % 7));
const fmt = (s, o) => new Intl.DateTimeFormat('en-GB', o).format(parseYmd(s));
const fmtShort = (s) => fmt(s, { weekday: 'short', day: 'numeric', month: 'short' });
const fmtLong = (s) => fmt(s, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
const fmtMonth = (ym) => fmt(`${ym}-01`, { month: 'long', year: 'numeric' });
function relLabel(s) {
  const t = today();
  if (s === t) return 'Today';
  if (s === addDays(t, 1)) return 'Tomorrow';
  if (s === addDays(t, -1)) return 'Yesterday';
  return null;
}
const weekdayNames = () =>
  Array.from({ length: 7 }, (_, i) => fmt(addDays('2026-12-13' /* a Sunday */, WEEK_STARTS_ON + i), { weekday: 'short' }));

const ls = {
  get(k, d) {
    try {
      const v = localStorage.getItem(k);
      return v == null ? d : JSON.parse(v);
    } catch {
      return d;
    }
  },
  set(k, v) {
    try {
      localStorage.setItem(k, JSON.stringify(v));
    } catch {}
  },
};

// ── State ────────────────────────────────────────────────────
const ui = {
  view: ls.get('tk.view', 'day'),
  ctx: ls.get('tk.ctx', 'all'),
  day: today(),
  month: today().slice(0, 7),
  statuses: ls.get('tk.statuses', ['wip', 'todo', 'scheduled']),
  search: '',
  drafts: {},
  calSide: ls.get('tk.calSide', true), // task panel beside the calendar
  calSideMode: ls.get('tk.calSideMode', 'unplanned'), // unplanned | open | all
  calQ: '',
  calSel: null, // task picked in the panel; clicking days toggles its pins
};
let dragInfo = null; // { id, from } while dragging a task
let lastToday = today();
let store = null;
let auth = null;
let user = null;
let data = { tasks: [], contexts: [] };
let ready = false;

const ctxById = (id) => data.contexts.find((c) => c.id === id);
// Contexts can have one level of sub-contexts (e.g. Friends › Dana) via `parent`.
const ctxParent = (c) => (c?.parent ? ctxById(c.parent) || null : null);
const topCtxs = () => data.contexts.filter((c) => !ctxParent(c));
const subCtxs = (pid) => data.contexts.filter((c) => c.parent === pid);
const ctxEffColor = (c) => (ctxParent(c) || c).color;
const ctxLabel = (c) => (ctxParent(c) ? `${ctxParent(c).name} › ${c.name}` : c.name);
const taskCtxs = (t) => t.contexts.map(ctxById).filter(Boolean); // known contexts, in order
const hasCtx = (t) => taskCtxs(t).length > 0;
const ctxColor = (t, fallback = 'transparent') => (taskCtxs(t)[0] ? ctxEffColor(taskCtxs(t)[0]) : fallback);
/** Does task t belong to context id — directly, or through one of its sub-contexts? */
const ctxMatches = (t, id) => t.contexts.some((x) => x === id || ctxById(x)?.parent === id);
const inCtx = (t) => ui.ctx === 'all' || (ui.ctx === 'none' ? !hasCtx(t) : ctxMatches(t, ui.ctx));
const ctxTags = (t, skip) =>
  taskCtxs(t)
    .filter((c) => c.id !== skip)
    .map(
      (c) =>
        `<span class="ctx-tag" style="--c:${esc(ctxEffColor(c))}" title="${esc(ctxLabel(c))}">${
          ctxParent(c) && ctxParent(c).id !== skip ? `${esc(ctxParent(c).name)} › ` : ''
        }${esc(c.name)}</span>`,
    )
    .join('');
const openCount = (id) => data.tasks.filter((t) => t.status !== 'done' && ctxMatches(t, id)).length;
/** Find or create a sub-context by name under parent pid; returns its id. */
function ensureSub(pid, name) {
  name = name.trim();
  const parent = ctxById(pid);
  if (!name || !parent) return null;
  const existing = subCtxs(pid).find((c) => c.name.toLowerCase() === name.toLowerCase());
  if (existing) return existing.id;
  const id = newId().slice(0, 10);
  store.saveContexts([...data.contexts, { id, name, color: parent.color, parent: pid }]);
  return id;
}
function askSub(pid) {
  const p = ctxById(pid);
  const name = p && prompt(`New context under ${p.name}:`);
  return name ? ensureSub(pid, name) : null;
}
const taskById = (id) => data.tasks.find((t) => t.id === id);
const STATUS_ORDER = { wip: 0, todo: 1, scheduled: 2, done: 3 };
/** Sort helper: urgent tasks first. */
const byUrgent = (a, b) => (b.urgent ? 1 : 0) - (a.urgent ? 1 : 0);
const URGENT_BADGE = '<span class="urgent-badge" title="Urgent" aria-label="Urgent">!</span>';
const nextPin = (t) => t.pinnedDates.find((d) => d >= today()) || null;

// ── Boot ─────────────────────────────────────────────────────

async function boot() {
  bindChrome();
  if (!firebaseConfig.apiKey) {
    startStore(createLocalStore());
    renderAccount();
    return;
  }
  try {
    const { initFirebase } = await import('./firebase.js');
    auth = await initFirebase(firebaseConfig);
  } catch (e) {
    $('#view').innerHTML = `<div class="empty big">Couldn't load Firebase.<br><small>${esc(e.message)}</small></div>`;
    return;
  }
  auth.onUser((u) => {
    user = u;
    store?.close();
    store = null;
    ready = false;
    if (u) startStore(auth.createStore(u.uid));
    else showSignIn();
    renderAccount();
  });
}

function startStore(s) {
  store = s;
  store.onError = (e) => {
    console.error(e);
    toast(e.code === 'permission-denied' ? 'Permission denied — check firestore.rules' : `Sync error: ${e.message}`);
  };
  document.body.classList.remove('signed-out');
  $('#view').innerHTML = '<div class="loading">Loading…</div>';
  store.subscribe((snap) => {
    data = snap;
    ready = true;
    sweepPastScheduled();
    render();
    if (ed) renderEditorDynamic();
  });
}

function showSignIn() {
  document.body.classList.add('signed-out');
  $('#ctxbar').innerHTML = '';
  $('#view').innerHTML = `
    <div class="signin">
      <img src="icons/icon.svg" alt="" width="64" height="64" />
      <h1>Task Keeper</h1>
      <p>Sign in to sync your tasks across your phone and computer.</p>
      <button class="btn primary" data-action="sign-in">Sign in with Google</button>
    </div>`;
}

// ── Rendering ────────────────────────────────────────────────
function render() {
  if (!ready) return;
  $$('.tabs [data-view]').forEach((b) => b.classList.toggle('on', b.dataset.view === ui.view));
  document.body.dataset.view = ui.view;
  renderCtxBar();

  const active = document.activeElement;
  const keep =
    active && active.id && $('#view').contains(active)
      ? { id: active.id, s: active.selectionStart, e: active.selectionEnd }
      : null;

  const html = ui.view === 'tasks' ? viewTasks() : ui.view === 'calendar' ? viewCalendar() : viewDay();
  $('#view').innerHTML = html;

  if (keep) {
    const el = document.getElementById(keep.id);
    if (el) {
      el.focus();
      try {
        el.setSelectionRange(keep.s, keep.e);
      } catch {}
    }
  }
}

function renderCtxBar() {
  if (ui.ctx !== 'all' && ui.ctx !== 'none' && !ctxById(ui.ctx)) ui.ctx = 'all';
  const none = data.tasks.filter((t) => t.status !== 'done' && !hasCtx(t)).length;
  const cur = ctxById(ui.ctx);
  const activeTop = cur ? ctxParent(cur) || cur : null;
  const chip = (id, label, color, n, on, extra = '') =>
    `<button class="ctx-chip ${on ? 'on' : ''} ${extra}" data-action="ctx" data-ctx="${esc(id)}" ${color ? `style="--c:${esc(color)}"` : ''}>${
      color ? '<span class="dot"></span>' : ''
    }${esc(label)}${n ? `<span class="n">${n}</span>` : ''}</button>`;

  let html =
    '<div class="ctx-row">' +
    chip('all', 'All', null, 0, ui.ctx === 'all') +
    topCtxs()
      .map((c) => chip(c.id, c.name, c.color, openCount(c.id), activeTop?.id === c.id, subCtxs(c.id).length ? 'has-subs' : ''))
      .join('') +
    (none || ui.ctx === 'none' ? chip('none', 'No context', '#9a9a9a', none, ui.ctx === 'none') : '') +
    `<button class="ctx-chip ghost" data-action="manage-contexts" title="Edit contexts">Edit</button></div>`;

  // Sub-context row: only for the selected context, and only sub-contexts that have open tasks
  if (activeTop && subCtxs(activeTop.id).length) {
    const subs = subCtxs(activeTop.id);
    const shown = subs.filter((s) => s.id === ui.ctx || openCount(s.id) > 0);
    const hidden = subs.length - shown.length;
    html +=
      `<div class="ctx-row sub" style="--c:${esc(activeTop.color)}"><span class="sub-arrow">↳</span>` +
      chip(activeTop.id, `All ${activeTop.name}`, null, 0, ui.ctx === activeTop.id) +
      shown.map((s) => chip(s.id, s.name, null, openCount(s.id), ui.ctx === s.id)).join('') +
      `<button class="ctx-chip ghost" data-action="sub-more" data-parent="${esc(activeTop.id)}" title="Show or add ${esc(activeTop.name)}">＋${
        hidden ? ` ${hidden} more` : ''
      }</button></div>`;
  }
  const bar = $('#ctxbar');
  bar.innerHTML = html;
  document.documentElement.style.setProperty('--ctx-h', `${bar.offsetHeight}px`);
}

function renderAccount() {
  const b = $('#account');
  if (!store && !auth) return;
  if (!auth) {
    b.textContent = 'Local';
    b.className = 'account local';
    b.title = 'Local mode — data is stored in this browser only';
  } else if (user) {
    const initial = (user.displayName || user.email || '?').trim()[0].toUpperCase();
    b.className = 'account';
    b.innerHTML = user.photoURL
      ? `<img src="${esc(user.photoURL)}" alt="" referrerpolicy="no-referrer" />`
      : `<span>${esc(initial)}</span>`;
    b.title = user.email || '';
  } else {
    b.innerHTML = '';
    b.className = 'account hidden';
  }
}

function dateChips(t) {
  if (!t.pinnedDates.length) return '';
  const t0 = today();
  const upcoming = t.pinnedDates.filter((d) => d >= t0);
  const past = t.pinnedDates.filter((d) => d < t0).reverse();
  const shown = [...upcoming, ...past].slice(0, 3);
  const more = t.pinnedDates.length - shown.length;
  return (
    shown
      .map(
        (d) =>
          `<span class="date-chip ${d < t0 ? 'past' : ''} ${d === t0 ? 'today' : ''}">${esc(relLabel(d) || fmtShort(d))}</span>`,
      )
      .join('') + (more > 0 ? `<span class="date-chip more">+${more}</span>` : '')
  );
}

function taskRow(t, opts = {}) {
  return `<li class="task s-${t.status} ${t.urgent ? 'urgent' : ''}" style="--c:${esc(ctxColor(t))}">
    <button class="check" data-action="toggle-done" data-id="${t.id}" aria-label="${
      t.status === 'done' ? 'Mark not done' : 'Mark done'
    }"><svg viewBox="0 0 24 24"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg></button>
    <div class="task-main" data-action="open" data-id="${t.id}">
      <div class="task-title">${t.urgent ? URGENT_BADGE : ''}${esc(t.title)}</div>
      <div class="task-meta">
        ${ctxTags(t, ui.ctx)}
        ${opts.dates === false ? '' : dateChips(t)}
        ${t.notes ? '<span class="note-ind" title="Has notes">≡</span>' : ''}
      </div>
    </div>
    ${opts.action || ''}
    <button class="status-pill s-${t.status}" data-action="status-menu" data-id="${t.id}">${STATUS_LABELS[t.status]}</button>
  </li>`;
}

function section(title, tasks, opts = {}) {
  if (!tasks.length && !opts.showEmpty) return '';
  return `<section class="group ${opts.cls || ''}">
    <h3>${esc(title)} <span class="count">${tasks.length}</span>${opts.extra || ''}</h3>
    ${tasks.length ? `<ul class="task-list">${tasks.map((t) => taskRow(t, opts.row?.(t) || {})).join('')}</ul>` : `<div class="empty">${opts.emptyText || 'Nothing here.'}</div>`}
  </section>`;
}

function quickAdd(id, placeholder, mode) {
  return `<form class="quick-add" data-form="quick-add" data-mode="${mode}">
    <input id="${id}" data-keep autocomplete="off" enterkeyhint="done" placeholder="${esc(placeholder)}" value="${esc(ui.drafts[id] || '')}" />
    <button class="btn primary" type="submit">Add</button>
  </form>`;
}

function ctxHint() {
  const c = ctxById(ui.ctx);
  return c ? ` in ${ctxLabel(c)}` : '';
}

// ── Tasks view ───────────────────────────────────────────────
function viewTasks() {
  const q = ui.search.trim().toLowerCase();
  const pool = data.tasks.filter(inCtx).filter((t) => !q || t.title.toLowerCase().includes(q) || t.notes.toLowerCase().includes(q));
  const by = Object.fromEntries(STATUSES.map((s) => [s, []]));
  pool.forEach((t) => by[t.status].push(t));
  // Open urgent tasks get their own group at the top (still subject to the status filters)
  const urgent = pool.filter((t) => t.urgent && t.status !== 'done' && ui.statuses.includes(t.status));

  const sortOpen = (a, b) => {
    const na = nextPin(a),
      nb = nextPin(b);
    if (na !== nb) return !na ? 1 : !nb ? -1 : na < nb ? -1 : 1;
    return b.createdAt - a.createdAt;
  };
  ['wip', 'todo', 'scheduled'].forEach((s) => by[s].sort(sortOpen));
  urgent.sort((a, b) => STATUS_ORDER[a.status] - STATUS_ORDER[b.status] || sortOpen(a, b));
  const notUrgent = (l) => l.filter((t) => !t.urgent);
  by.done.sort((a, b) => (b.completedAt || b.updatedAt) - (a.completedAt || a.updatedAt));

  const filters = ['wip', 'todo', 'scheduled', 'done']
    .map(
      (s) =>
        `<button class="filter s-${s} ${ui.statuses.includes(s) ? 'on' : ''}" data-action="toggle-filter" data-status="${s}">${
          STATUS_LABELS[s]
        } <span>${by[s].length}</span></button>`,
    )
    .join('');

  const shown = ['wip', 'todo', 'scheduled', 'done'].filter((s) => ui.statuses.includes(s));
  const body =
    section('Urgent', urgent, { cls: 'urgent-group' }) +
    shown.map((s) => section(STATUS_LABELS[s], s === 'done' ? by.done.slice(0, 200) : notUrgent(by[s]))).join('');

  return `<div class="pane">
    <div class="pane-head">
      <h2>All tasks${esc(ctxHint())}</h2>
    </div>
    ${quickAdd('qa-tasks', `Add a task${ctxHint()}…  (tip: @home  ! = urgent)`, 'tasks')}
    <div class="toolbar">
      <div class="filters">${filters}</div>
      <input id="search" class="search" type="search" placeholder="Search" value="${esc(ui.search)}" autocomplete="off" />
    </div>
    ${body || `<div class="empty big">${pool.length ? 'No tasks match these filters.' : 'No tasks yet. Add one above.'}</div>`}
  </div>`;
}

// ── Day view ─────────────────────────────────────────────────
function viewDay() {
  const d = ui.day;
  const t0 = today();
  const pool = data.tasks.filter(inCtx);

  const ws = startOfWeek(d);
  const strip = Array.from({ length: 7 }, (_, i) => {
    const day = addDays(ws, i);
    const n = pool.filter((t) => t.status !== 'done' && t.pinnedDates.includes(day)).length;
    return `<button class="wk-day ${day === d ? 'on' : ''} ${day === t0 ? 'today' : ''}" data-action="goto-day" data-date="${day}">
      <span class="wd">${esc(fmt(day, { weekday: 'short' }))}</span>
      <span class="dn">${parseYmd(day).getDate()}</span>
      <span class="wn">${n ? n : ''}</span>
    </button>`;
  }).join('');

  const pinned = pool.filter((t) => t.pinnedDates.includes(d));
  const open = pinned.filter((t) => t.status !== 'done').sort((a, b) => byUrgent(a, b) || STATUS_ORDER[a.status] - STATUS_ORDER[b.status] || a.createdAt - b.createdAt);
  const done = pinned.filter((t) => t.status === 'done');

  let carry = [];
  let wip = [];
  if (d === t0) {
    carry = pool.filter((t) => t.status !== 'done' && t.pinnedDates.length && t.pinnedDates.every((x) => x < t0)).sort(byUrgent);
    wip = pool.filter((t) => t.status === 'wip' && !t.pinnedDates.includes(d) && !carry.includes(t)).sort(byUrgent);
  }
  const unpinBtn = (t) => ({
    dates: t.pinnedDates.length > 1,
    action: `<button class="icon-btn" data-action="unpin" data-id="${t.id}" data-date="${d}" title="Unpin from this day" aria-label="Unpin from this day">✕</button>`,
  });
  const toTodayBtn = (t) => ({
    action: `<button class="mini-btn" data-action="pin-day" data-id="${t.id}" data-date="${d}" title="Pin to today">→ Today</button>`,
  });

  const rel = relLabel(d);
  return `<div class="pane">
    <div class="pane-head day-head">
      <button class="icon-btn" data-action="day-shift" data-n="-1" aria-label="Previous day">‹</button>
      <div class="day-title">
        <h2>${esc(rel || fmt(d, { weekday: 'long' }))}</h2>
        <div class="sub">${esc(rel ? fmtLong(d) : fmt(d, { day: 'numeric', month: 'long', year: 'numeric' }))}</div>
      </div>
      <button class="icon-btn" data-action="day-shift" data-n="1" aria-label="Next day">›</button>
      ${d !== t0 ? '<button class="btn small" data-action="day-today">Today</button>' : ''}
    </div>
    <div class="week-strip">
      <button class="icon-btn" data-action="day-shift" data-n="-7" aria-label="Previous week">«</button>
      ${strip}
      <button class="icon-btn" data-action="day-shift" data-n="7" aria-label="Next week">»</button>
    </div>
    ${quickAdd('qa-day', `Add to ${rel ? rel.toLowerCase() : fmtShort(d)}${ctxHint()}…`, 'day')}
    ${section(`Pinned to ${rel ? rel.toLowerCase() : 'this day'}`, open, {
      showEmpty: true,
      emptyText: `Nothing pinned here yet. <button class="link" data-action="pick-existing">Pin an existing task</button>`,
      extra: open.length ? `<button class="link right" data-action="pick-existing">+ Pin existing</button>` : '',
      row: unpinBtn,
    })}
    ${section('Carried over', carry, { cls: 'carry', row: toTodayBtn })}
    ${section('Also in progress', wip, { row: toTodayBtn })}
    ${section('Done', done, { cls: 'done-group', row: unpinBtn })}
  </div>`;
}

// ── Calendar view ────────────────────────────────────────────
function viewCalendar() {
  const ym = ui.month;
  const first = `${ym}-01`;
  const start = startOfWeek(first);
  const [y, m] = ym.split('-').map(Number);
  const dim = new Date(y, m, 0).getDate();
  const offset = Math.round((parseYmd(first) - parseYmd(start)) / 864e5);
  const cells = Math.ceil((offset + dim) / 7) * 7;
  const t0 = today();
  const sel = ui.calSel ? taskById(ui.calSel) : null;
  if (!sel) ui.calSel = null;

  const byDate = {};
  for (const t of data.tasks) {
    if (!inCtx(t)) continue;
    for (const d of t.pinnedDates) (byDate[d] ||= []).push(t);
  }
  Object.values(byDate).forEach((l) =>
    l.sort((a, b) => (a.status === 'done') - (b.status === 'done') || byUrgent(a, b) || STATUS_ORDER[a.status] - STATUS_ORDER[b.status]),
  );

  const head = weekdayNames().map((n) => `<div class="cal-wd">${esc(n)}</div>`).join('');
  let grid = '';
  for (let i = 0; i < cells; i++) {
    const d = addDays(start, i);
    const list = byDate[d] || [];
    const out = d.slice(0, 7) !== ym;
    const MAX = 4;
    const chips = list
      .slice(0, MAX)
      .map((t) => {
        return `<div class="cal-chip s-${t.status} ${t.urgent ? 'urgent' : ''}" draggable="true" data-action="open" data-id="${t.id}" data-from="${d}" style="--c:${esc(ctxColor(t, '#9a9a9a'))}" title="${esc(t.title)}${t.urgent ? ' (urgent)' : ''}">${t.urgent ? '<b class="u">!</b>' : ''}${esc(t.title)}</div>`;
      })
      .join('');
    const dots = list
      .slice(0, 5)
      .map((t) => `<i class="${t.status === 'done' ? 'd' : ''}" style="--c:${esc(ctxColor(t, '#9a9a9a'))}"></i>`)
      .join('');
    grid += `<div class="cal-cell ${out ? 'out' : ''} ${d === t0 ? 'today' : ''} ${sel?.pinnedDates.includes(d) ? 'sel-on' : ''}" data-action="goto-day" data-date="${d}" data-drop="${d}">
      <div class="cal-num">${parseYmd(d).getDate()}</div>
      <div class="cal-items">${chips}${list.length > MAX ? `<div class="cal-more">+${list.length - MAX} more</div>` : ''}</div>
      <div class="cal-dots">${dots}</div>
    </div>`;
  }

  const banner = sel
    ? `<div class="sel-banner"><span>Pick days to pin <b>${esc(sel.title)}</b> — pick a pinned day again to unpin it.</span>
        <button class="btn small primary" data-action="cal-select-done">Done</button></div>`
    : '';
  return `<div class="pane wide ${ui.calSide ? 'with-side' : ''}">
   <div class="cal-layout">
    ${ui.calSide ? calSidePanel(sel) : ''}
    <div class="cal-main ${sel ? 'selecting' : ''}">
    <div class="pane-head day-head">
      ${ui.calSide ? '' : '<button class="btn small" data-action="cal-side-toggle" title="Show the task panel">☰ Tasks</button>'}
      <button class="icon-btn" data-action="cal-shift" data-n="-1" aria-label="Previous month">‹</button>
      <div class="day-title"><h2>${esc(fmtMonth(ym))}</h2><div class="sub">${esc(ctxHint().replace(' in ', '') || 'All contexts')}</div></div>
      <button class="icon-btn" data-action="cal-shift" data-n="1" aria-label="Next month">›</button>
      ${ym !== t0.slice(0, 7) ? '<button class="btn small" data-action="cal-today">Today</button>' : ''}
    </div>
    ${banner}
    <div class="cal">${head}${grid}</div>
    <p class="hint desktop-only">Drag tasks from the panel onto days. Drag a task between days to move it — hold <kbd>Alt</kbd> or <kbd>Ctrl</kbd> to pin it to the new day as well — or drag it back to the panel to unpin it.</p>
    </div>
   </div>
  </div>`;
}

function calSidePanel(sel) {
  const t0 = today();
  const q = ui.calQ.trim().toLowerCase();
  const mode = ui.calSideMode;
  const list = data.tasks
    .filter(inCtx)
    .filter((t) => mode === 'all' || t.status !== 'done')
    .filter((t) => mode !== 'unplanned' || !t.pinnedDates.some((d) => d >= t0))
    .filter((t) => !q || t.title.toLowerCase().includes(q) || t.notes.toLowerCase().includes(q))
    .sort((a, b) => byUrgent(a, b) || STATUS_ORDER[a.status] - STATUS_ORDER[b.status] || b.createdAt - a.createdAt);
  const modes = [
    ['unplanned', 'Unplanned'],
    ['open', 'Open'],
    ['all', 'All'],
  ]
    .map(([m, label]) => `<button class="${mode === m ? 'on' : ''}" data-action="cal-side-mode" data-mode="${m}">${label}</button>`)
    .join('');
  const items = list
    .map(
      (t) => `<li class="side-task s-${t.status} ${t.urgent ? 'urgent' : ''} ${sel?.id === t.id ? 'sel' : ''}" draggable="true" data-action="cal-select" data-id="${t.id}" style="--c:${esc(ctxColor(t))}">
        <div class="side-body">
          <div class="side-title">${t.urgent ? URGENT_BADGE : ''}${esc(t.title)}</div>
          <div class="task-meta">${ctxTags(t, ui.ctx)}<span class="status-pill s-${t.status}">${STATUS_LABELS[t.status]}</span>${dateChips(t)}</div>
        </div>
        <button class="icon-btn" data-action="open" data-id="${t.id}" title="Edit" aria-label="Edit">✎</button>
      </li>`,
    )
    .join('');
  const empty = mode === 'unplanned' ? 'Everything open is planned. 🎉' : 'No tasks here.';
  return `<aside class="cal-side" data-drop-unpin>
    <div class="side-head">
      <h3>Tasks <span class="count">${list.length}</span></h3>
      <button class="icon-btn" data-action="cal-side-toggle" title="Hide the task panel" aria-label="Hide the task panel">«</button>
    </div>
    ${quickAdd('qa-cal', `New task${ctxHint()}…`, 'tasks')}
    <div class="seg mini">${modes}</div>
    <input id="cal-search" class="search" type="search" placeholder="Search" value="${esc(ui.calQ)}" autocomplete="off" />
    <ul class="side-list">${items || `<li class="empty">${empty}</li>`}</ul>
    <p class="hint">Drag a task onto a day — or tap a task, then tap days.</p>
  </aside>`;
}

// ── Mutations ────────────────────────────────────────────────
function statusPatch(t, status) {
  return { status, completedAt: status === 'done' ? t.completedAt || Date.now() : null };
}
function setStatus(id, status) {
  const t = taskById(id);
  if (!t || t.status === status) return;
  store.updateTask(id, statusPatch(t, status));
}
function toggleUrgent(id) {
  const t = taskById(id);
  if (t) store.updateTask(id, { urgent: !t.urgent });
}
function toggleDone(id) {
  const t = taskById(id);
  if (!t) return;
  if (t.status === 'done') setStatus(id, hasUpcoming(t.pinnedDates) ? 'scheduled' : 'todo');
  else {
    setStatus(id, 'done');
    toast(`Done: ${t.title}`, { label: 'Undo', fn: () => store.updateTask(id, { status: t.status, completedAt: null }) });
  }
}
/** "Scheduled" means pinned to today or a later day:
 *  pinning a "to do" task to an upcoming day schedules it; once it has no upcoming day it's "to do" again. */
const hasUpcoming = (dates) => dates.some((d) => d >= today());
function withPins(t, pinnedDates) {
  const patch = { pinnedDates: [...new Set(pinnedDates)].sort() };
  const upcoming = hasUpcoming(patch.pinnedDates);
  if (t.status === 'todo' && upcoming && !hasUpcoming(t.pinnedDates)) patch.status = 'scheduled';
  if (t.status === 'scheduled' && !upcoming) patch.status = 'todo';
  return patch;
}
/** Scheduled tasks whose pinned days have all passed go back to "to do" (runs on load, on sync and at day change). */
let sweeping = false;
function sweepPastScheduled() {
  if (!store || sweeping) return;
  sweeping = true;
  try {
    for (const t of data.tasks) {
      if (t.status === 'scheduled' && t.pinnedDates.length && !hasUpcoming(t.pinnedDates)) store.updateTask(t.id, { status: 'todo' });
    }
  } finally {
    sweeping = false;
  }
}
function pinDay(id, d) {
  const t = taskById(id);
  if (!t || t.pinnedDates.includes(d)) return;
  store.updateTask(id, withPins(t, [...t.pinnedDates, d]));
}
function unpinDay(id, d) {
  const t = taskById(id);
  if (!t) return;
  store.updateTask(id, withPins(t, t.pinnedDates.filter((x) => x !== d)));
  toast(`Unpinned from ${relLabel(d)?.toLowerCase() || fmtShort(d)}`, { label: 'Undo', fn: () => store.updateTask(id, { pinnedDates: t.pinnedDates, status: t.status }) });
}
function moveDay(id, from, to, copy) {
  const t = taskById(id);
  if (!t || from === to) return;
  if (!from) {
    // dragged from the task panel: add a pin
    if (t.pinnedDates.includes(to)) return toast(`Already pinned to ${fmtShort(to)}`);
    store.updateTask(id, withPins(t, [...t.pinnedDates, to]));
    return toast(`Pinned to ${fmtShort(to)}`, { label: 'Undo', fn: () => store.updateTask(id, { pinnedDates: t.pinnedDates, status: t.status }) });
  }
  let dates = t.pinnedDates.filter((x) => copy || x !== from);
  dates.push(to);
  store.updateTask(id, withPins(t, dates));
  toast(copy ? `Also pinned to ${fmtShort(to)}` : `Moved to ${fmtShort(to)}`, { label: 'Undo', fn: () => store.updateTask(id, { pinnedDates: t.pinnedDates, status: t.status }) });
}
function deleteTask(id) {
  const t = taskById(id);
  if (!t) return;
  store.deleteTask(id);
  toast(`Deleted: ${t.title}`, { label: 'Undo', fn: () => store.addTask(t) });
}
function parseQuick(text) {
  // "@work @phone call the bank" → contexts [work, phone]
  const contexts = [];
  const unknown = [];
  let urgent = false;
  const title = text
    .replace(/(^|\s)!(urgent)?(?=\s|$)/gi, (m, sp) => {
      urgent = true; // "call the bank !" or "!urgent call the bank"
      return sp;
    })
    .replace(/(^|\s)([@#])(\S+)/g, (m, sp, mark, rawName) => {
      // "@home" and "#home" both work. "@home," / "#home." (keyboards often add punctuation) → "home"
      const name = rawName.replace(/[.,;:!?)\]]+$/, '');
      if (!name || (mark === '#' && /^\d+$/.test(name))) return m; // "#123" is a number, not a context
      // Match by the name you see only — never by internal id (renamed contexts keep their old id)
      const norm = (s) => s.toLowerCase().replace(/[\s_-]+/g, '');
      const find = (n, list) => list.find((x) => norm(x.name) === norm(n));
      let id = null;
      const [pName, sName] = name.split('/');
      if (sName !== undefined) {
        const p = find(pName, topCtxs());
        if (p) {
          // "@friends/dana" → "Dana" (typed capitals are kept)
          const nice = sName.replace(/_/g, ' ').replace(/^\p{Ll}/u, (ch) => ch.toUpperCase());
          id = sName ? ensureSub(p.id, nice) : p.id;
        }
      } else {
        id = find(name, topCtxs())?.id || find(name, data.contexts)?.id || null;
      }
      if (id) {
        const c = ctxById(id);
        // a sub-context replaces its parent
        for (let i = contexts.length - 1; i >= 0; i--) if (contexts[i] === c?.parent) contexts.splice(i, 1);
        if (!contexts.includes(id) && !(c && !c.parent && contexts.some((x) => ctxById(x)?.parent === id))) contexts.push(id);
        return sp;
      }
      unknown.push(mark + name);
      return m;
    })
    .replace(/\s+/g, ' ')
    .trim();
  return { title, contexts, urgent, unknown };
}

/** The title without any @/#context tokens (no side effects) — used to skip empty quick-adds. */
parseQuick.dry = (text) => text.replace(/(^|\s)([@#](?!\d+(\s|$))\S+|!(urgent)?(?=\s|$))/gi, ' ').trim();

// ── Popover (status menu, account menu) ─────────────────────
let pop = null;
function closePopover() {
  pop?.remove();
  pop = null;
}
function openPopover(anchor, html, onClick) {
  closePopover();
  pop = document.createElement('div');
  pop.className = 'popover';
  pop.innerHTML = html;
  document.body.append(pop);
  const r = anchor.getBoundingClientRect();
  const w = pop.offsetWidth,
    h = pop.offsetHeight;
  let top = r.bottom + 6;
  if (top + h > innerHeight - 8) top = Math.max(8, r.top - h - 6);
  pop.style.top = `${top}px`;
  pop.style.left = `${Math.min(Math.max(8, r.right - w), innerWidth - w - 8)}px`;
  pop.addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (b) {
      onClick(b);
      closePopover();
    }
  });
}

// ── Editor ───────────────────────────────────────────────────
let ed = null; // { id, draft, month }

function openEditor(id, preset = {}) {
  let draft;
  if (id) {
    const t = taskById(id);
    if (!t) return;
    draft = structuredClone(t);
  } else {
    const ctx = ui.ctx !== 'all' && ui.ctx !== 'none' ? ui.ctx : '';
    draft = normalizeTask({ title: '', contexts: ctx ? [ctx] : [], ...preset });
  }
  const anchor = draft.pinnedDates.find((d) => d >= today()) || draft.pinnedDates[0] || preset.anchor || today();
  ed = { id, draft, month: anchor.slice(0, 7) };
  const dlg = $('#editor');
  dlg.innerHTML = `
    <form method="dialog" class="sheet-body" id="ed-form">
      <div class="sheet-head">
        <h2>${id ? 'Edit task' : 'New task'}</h2>
        <button type="button" class="icon-btn" data-ed="close" aria-label="Close">✕</button>
      </div>
      <input id="ed-title" class="title-input" placeholder="What needs doing?" value="${esc(draft.title)}" autocomplete="off" required />
      <textarea id="ed-notes" placeholder="Notes" rows="3">${esc(draft.notes)}</textarea>
      <div class="field-row"><label class="field-label">Status</label><span id="ed-urgent"></span></div>
      <div class="seg" id="ed-status"></div>
      <label class="field-label">Contexts</label>
      <div class="ctx-pick" id="ed-ctx"></div>
      <label class="field-label">Pinned days</label>
      <div id="ed-pins"></div>
      <div class="sheet-foot">
        ${id ? '<button type="button" class="btn danger" data-ed="delete">Delete</button>' : ''}
        <span class="spacer"></span>
        <button type="button" class="btn" data-ed="close">Cancel</button>
        <button type="submit" class="btn primary" data-ed="save">${id ? 'Save' : 'Add task'}</button>
      </div>
    </form>`;
  renderEditorDynamic();
  $('#ed-title', dlg).addEventListener('input', (e) => (ed.draft.title = e.target.value));
  $('#ed-notes', dlg).addEventListener('input', (e) => (ed.draft.notes = e.target.value));
  dlg.showModal();
  if (!id) $('#ed-title', dlg).focus();
  else dlg.querySelector('[data-ed="close"]').focus();
}

function renderEditorDynamic() {
  if (!ed) return;
  const dlg = $('#editor');
  const d = ed.draft;
  $('#ed-urgent', dlg).innerHTML = `<button type="button" class="urgent-toggle ${d.urgent ? 'on' : ''}" data-ed="urgent" aria-pressed="${!!d.urgent}">! Urgent</button>`;
  $('#ed-status', dlg).innerHTML = STATUSES.map(
    (s) => `<button type="button" class="s-${s} ${d.status === s ? 'on' : ''}" data-ed="status" data-status="${s}">${STATUS_LABELS[s]}</button>`,
  ).join('');

  const tops = topCtxs();
  const onTop = (c) => d.contexts.includes(c.id) || d.contexts.some((x) => ctxById(x)?.parent === c.id);
  const ctxChip = (c, on) =>
    `<button type="button" class="ctx-chip ${on ? 'on' : ''}" style="--c:${esc(ctxEffColor(c))}" data-ed="toggle-ctx" data-ctx="${esc(c.id)}" aria-pressed="${on}">${
      c.parent ? '' : '<span class="dot"></span>'
    }${esc(c.name)}</button>`;
  $('#ed-ctx', dlg).innerHTML = tops.length
    ? `<div class="ctx-pick">${tops.map((c) => ctxChip(c, onTop(c))).join('')}</div>` +
      tops
        .filter((p) => onTop(p) && subCtxs(p.id).length) // sub-row only where sub-contexts exist
        .map(
          (p) => `<div class="ctx-pick sub" style="--c:${esc(p.color)}"><span class="sub-label">${esc(p.name)} ›</span>${subCtxs(p.id)
            .map((s) => ctxChip(s, d.contexts.includes(s.id)))
            .join('')}<button type="button" class="ctx-chip ghost" data-ed="new-sub" data-ctx="${esc(p.id)}">＋ New</button></div>`,
        )
        .join('')
    : '<span class="muted">No contexts yet — add some with “Edit” in the top bar.</span>';

  // mini multi-select calendar
  const ym = ed.month;
  const first = `${ym}-01`;
  const start = startOfWeek(first);
  const t0 = today();
  let cells = weekdayNames().map((n) => `<span class="mc-wd">${esc(n.slice(0, 2))}</span>`).join('');
  for (let i = 0; i < 42; i++) {
    const day = addDays(start, i);
    cells += `<button type="button" class="mc-day ${day.slice(0, 7) !== ym ? 'out' : ''} ${day === t0 ? 'today' : ''} ${
      d.pinnedDates.includes(day) ? 'on' : ''
    }" data-ed="toggle-day" data-date="${day}">${parseYmd(day).getDate()}</button>`;
  }
  const chips = d.pinnedDates
    .map((x) => `<span class="pin-chip ${x < t0 ? 'past' : ''}">${esc(relLabel(x) || fmtShort(x))}<button type="button" data-ed="toggle-day" data-date="${x}" aria-label="Remove">✕</button></span>`)
    .join('');
  $('#ed-pins', dlg).innerHTML = `
    <div class="pin-quick">
      <button type="button" class="mini-btn" data-ed="add-day" data-date="${t0}">+ Today</button>
      <button type="button" class="mini-btn" data-ed="add-day" data-date="${addDays(t0, 1)}">+ Tomorrow</button>
      ${d.pinnedDates.length ? '<button type="button" class="mini-btn" data-ed="clear-days">Clear all</button>' : ''}
    </div>
    <div class="pin-chips">${chips || '<span class="muted">Not pinned to any day — tap days below to pin (you can pick several).</span>'}</div>
    <div class="minical">
      <div class="mc-head">
        <button type="button" class="icon-btn" data-ed="month" data-n="-1" aria-label="Previous month">‹</button>
        <span>${esc(fmtMonth(ym))}</span>
        <button type="button" class="icon-btn" data-ed="month" data-n="1" aria-label="Next month">›</button>
      </div>
      <div class="mc-grid">${cells}</div>
    </div>`;
}

function editorPins(dates) {
  const d = ed.draft;
  const patch = withPins(d, dates);
  Object.assign(d, patch);
  renderEditorDynamic();
}

function onEditorClick(e) {
  const b = e.target.closest('[data-ed]');
  if (!b || !ed) return;
  const d = ed.draft;
  switch (b.dataset.ed) {
    case 'close':
      closeEditor();
      break;
    case 'status':
      d.status = b.dataset.status;
      renderEditorDynamic();
      break;
    case 'urgent':
      d.urgent = !d.urgent;
      renderEditorDynamic();
      break;
    case 'toggle-ctx': {
      const c = ctxById(b.dataset.ctx);
      if (!c) break;
      const p = ctxParent(c);
      if (!p) {
        // top-level: on (itself or via a sub-context) → remove it and its subs; off → add it
        const on = d.contexts.includes(c.id) || d.contexts.some((x) => ctxById(x)?.parent === c.id);
        d.contexts = on ? d.contexts.filter((x) => x !== c.id && ctxById(x)?.parent !== c.id) : [...d.contexts, c.id];
      } else if (d.contexts.includes(c.id)) {
        // removing the last sub-context keeps the task in the parent
        d.contexts = d.contexts.filter((x) => x !== c.id);
        if (!d.contexts.some((x) => ctxById(x)?.parent === p.id)) d.contexts.push(p.id);
      } else {
        d.contexts = [...d.contexts.filter((x) => x !== p.id), c.id];
      }
      renderEditorDynamic();
      break;
    }
    case 'new-sub': {
      const pid = b.dataset.ctx;
      const id = askSub(pid);
      if (id && !d.contexts.includes(id)) d.contexts = [...d.contexts.filter((x) => x !== pid), id];
      renderEditorDynamic();
      break;
    }
    case 'toggle-day': {
      const x = b.dataset.date;
      editorPins(d.pinnedDates.includes(x) ? d.pinnedDates.filter((y) => y !== x) : [...d.pinnedDates, x]);
      break;
    }
    case 'add-day':
      editorPins([...d.pinnedDates, b.dataset.date]);
      break;
    case 'clear-days':
      editorPins([]);
      break;
    case 'month':
      ed.month = addMonths(ed.month, Number(b.dataset.n));
      renderEditorDynamic();
      break;
    case 'delete': {
      const id = ed.id;
      closeEditor();
      deleteTask(id);
      break;
    }
  }
}

function saveEditor() {
  const d = ed.draft;
  d.title = d.title.trim();
  if (!d.title) {
    $('#ed-title').focus();
    return;
  }
  if (ed.id) {
    const t = taskById(ed.id);
    const patch = {
      title: d.title,
      urgent: !!d.urgent,
      notes: d.notes,
      contexts: d.contexts.filter(ctxById),
      pinnedDates: d.pinnedDates,
      ...statusPatch(t || d, d.status),
    };
    store.updateTask(ed.id, patch);
  } else {
    store.addTask({ ...d, completedAt: d.status === 'done' ? Date.now() : null });
    toast('Task added');
  }
  closeEditor();
}

function closeEditor() {
  ed = null;
  if ($('#editor').open) $('#editor').close();
}

// ── Contexts manager ─────────────────────────────────────────
let ctxDraft = null;
const PALETTE = ['#4f7cff', '#e5484d', '#8e4ec6', '#30a46c', '#f5a524', '#12a594', '#d6409f', '#6e6e6e'];

function openContexts() {
  ctxDraft = data.contexts.map((c) => ({ ...c }));
  renderContexts();
  $('#contexts').showModal();
}
const openUsage = (id) => data.tasks.filter((t) => t.status !== 'done' && t.contexts.includes(id)).length;
const draftEmptySubs = () => ctxDraft.filter((c) => c.parent && ctxDraft.some((p) => p.id === c.parent) && !openUsage(c.id));
function renderContexts() {
  const tops = ctxDraft.map((c, i) => [c, i]).filter(([c]) => !c.parent || !ctxDraft.some((p) => p.id === c.parent));
  const row = (c, i, child) => `<li class="${child ? 'child' : ''}" ${child ? `style="--c:${esc(ctxDraft.find((p) => p.id === c.parent)?.color || '#888')}"` : ''}>
          ${child ? '<span class="sub-dot"></span>' : `<input type="color" value="${esc(c.color)}" data-cx-color="${i}" aria-label="Colour" />`}
          <input value="${esc(c.name)}" data-cx-name="${i}" placeholder="${child ? 'Sub-context name' : 'Name'}" />
          <span class="muted small" title="Open tasks">${openUsage(c.id) || ''}</span>
          <button type="button" class="icon-btn" data-cx="del" data-i="${i}" aria-label="Delete">✕</button>
        </li>`;
  const empties = draftEmptySubs().length;
  $('#contexts').innerHTML = `
    <form method="dialog" class="sheet-body" id="ctx-form">
      <div class="sheet-head"><h2>Contexts</h2><button type="button" class="icon-btn" data-cx="close" aria-label="Close">✕</button></div>
      <p class="muted">Where or in what mode you'd look at a task — e.g. Home, Work, Errands. Add sub-contexts for things like individual friends under Friends; ones with no open tasks stay out of the top bar.</p>
      <ul class="ctx-edit">
        ${tops
          .map(
            ([c, i]) =>
              row(c, i, false) +
              ctxDraft
                .map((s, j) => [s, j])
                .filter(([s]) => s.parent === c.id)
                .map(([s, j]) => row(s, j, true))
                .join('') +
              `<li class="child add"><button type="button" class="link small" data-cx="add-sub" data-pid="${esc(c.id)}">+ Add under ${esc(c.name || 'this')}</button></li>`,
          )
          .join('')}
      </ul>
      <div class="ctx-actions">
        <button type="button" class="btn" data-cx="add">+ Add context</button>
        ${empties ? `<button type="button" class="btn" data-cx="prune">Remove ${empties} sub-context${empties > 1 ? 's' : ''} with no open tasks</button>` : ''}
      </div>
      <div class="sheet-foot"><span class="spacer"></span>
        <button type="button" class="btn" data-cx="close">Cancel</button>
        <button type="submit" class="btn primary">Save</button>
      </div>
    </form>`;
}
function onContextsClick(e) {
  const b = e.target.closest('[data-cx]');
  if (!b) return;
  if (b.dataset.cx === 'close') $('#contexts').close();
  if (b.dataset.cx === 'add') {
    ctxDraft.push({ id: newId().slice(0, 8), name: '', color: PALETTE[ctxDraft.length % PALETTE.length] });
    renderContexts();
    $$('[data-cx-name]').at(-1)?.focus();
  }
  if (b.dataset.cx === 'add-sub') {
    const p = ctxDraft.find((c) => c.id === b.dataset.pid);
    ctxDraft.push({ id: newId().slice(0, 10), name: '', color: p?.color || '#888888', parent: b.dataset.pid });
    renderContexts();
    $(`[data-cx-name="${ctxDraft.length - 1}"]`)?.focus();
  }
  if (b.dataset.cx === 'prune') {
    const drop = new Set(draftEmptySubs().map((c) => c.id));
    ctxDraft = ctxDraft.filter((c) => !drop.has(c.id));
    renderContexts();
  }
  if (b.dataset.cx === 'del') {
    const i = Number(b.dataset.i);
    const c = ctxDraft[i];
    const ids = new Set([c.id, ...ctxDraft.filter((s) => s.parent === c.id).map((s) => s.id)]);
    const n = data.tasks.filter((t) => t.status !== 'done' && t.contexts.some((x) => ids.has(x))).length;
    const subs = ids.size - 1;
    if ((n || subs) && !confirm(`Delete "${c.name}"${subs ? ` and its ${subs} sub-context${subs > 1 ? 's' : ''}` : ''}?${n ? ` ${n} open task(s) will lose it.` : ''}`)) return;
    ctxDraft = ctxDraft.filter((x) => !ids.has(x.id));
    renderContexts();
  }
}

// ── Picker: pin an existing task to the current day ─────────
function openPicker() {
  ui.pickQ = '';
  renderPicker();
  $('#picker').showModal();
  $('#pick-q').focus();
}
function renderPicker() {
  const d = ui.day;
  const q = (ui.pickQ || '').toLowerCase();
  const list = data.tasks
    .filter((t) => inCtx(t) && t.status !== 'done' && !t.pinnedDates.includes(d) && (!q || t.title.toLowerCase().includes(q)))
    .sort((a, b) => byUrgent(a, b) || STATUS_ORDER[a.status] - STATUS_ORDER[b.status] || b.createdAt - a.createdAt);
  const rows = list
    .map((t) => {
      return `<li><button type="button" class="pick-row" data-pick="${t.id}" style="--c:${esc(ctxColor(t))}">
        <span class="pick-title">${t.urgent ? URGENT_BADGE : ''}${esc(t.title)}</span>
        <span class="task-meta">${ctxTags(t)}<span class="status-pill s-${t.status}">${STATUS_LABELS[t.status]}</span>${dateChips(t)}</span>
      </button></li>`;
    })
    .join('');
  const html = `
    <div class="sheet-head"><h2>Pin to ${esc(relLabel(d)?.toLowerCase() || fmtShort(d))}</h2><button type="button" class="icon-btn" data-pick-close aria-label="Close">✕</button></div>
    <input id="pick-q" class="search" type="search" placeholder="Search open tasks${esc(ctxHint())}" value="${esc(ui.pickQ || '')}" autocomplete="off" />
    <ul class="pick-list">${rows || '<li class="empty">No open tasks to pin.</li>'}</ul>`;
  const dlg = $('#picker');
  if (!dlg.firstElementChild) dlg.innerHTML = `<div class="sheet-body"></div>`;
  const body = dlg.firstElementChild;
  const focused = document.activeElement?.id === 'pick-q';
  body.innerHTML = html;
  if (focused) {
    const i = $('#pick-q');
    i.focus();
    i.setSelectionRange(i.value.length, i.value.length);
  }
}

// ── Toast ────────────────────────────────────────────────────
let toastTimer;
function toast(msg, action) {
  const el = $('#toast');
  el.innerHTML = `<span>${esc(msg)}</span>${action ? `<button>${esc(action.label)}</button>` : ''}`;
  if (action) el.querySelector('button').onclick = () => {
    action.fn();
    el.classList.remove('show');
  };
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), action ? 5000 : 2500);
}

// ── Export / import ──────────────────────────────────────────
function exportJson() {
  const blob = new Blob([JSON.stringify({ app: 'task-keeper', exportedAt: new Date().toISOString(), contexts: data.contexts, tasks: data.tasks }, null, 2)], {
    type: 'application/json',
  });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `task-keeper-${today()}.json`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
async function importJson(file) {
  try {
    const json = JSON.parse(await file.text());
    const tasks = Array.isArray(json.tasks) ? json.tasks : [];
    const incoming = normalizeContexts(json.contexts || []);
    const merged = [...data.contexts];
    incoming.forEach((c) => {
      if (!merged.some((m) => m.id === c.id)) merged.push(c);
    });
    store.saveContexts(merged);
    tasks.forEach((t) => store.addTask(normalizeTask({ ...t, id: t.id || newId() })));
    toast(`Imported ${tasks.length} task(s)`);
  } catch (e) {
    toast(`Import failed: ${e.message}`);
  }
}

// ── Events ───────────────────────────────────────────────────
function setView(v) {
  ui.view = v;
  ls.set('tk.view', v);
  closePopover();
  render();
  window.scrollTo(0, 0);
}

function bindChrome() {
  $$('.tabs [data-view]').forEach((b) => b.addEventListener('click', () => setView(b.dataset.view)));

  $('#fab').addEventListener('click', () => {
    if (!store) return;
    openEditor(null, ui.view === 'day' ? { pinnedDates: [ui.day], status: 'scheduled', anchor: ui.day } : {});
  });

  $('#account').addEventListener('click', (e) => {
    const items = [];
    if (auth && user) items.push(`<div class="pop-info">${esc(user.email || user.displayName || '')}</div>`);
    if (!auth) items.push(`<div class="pop-info">Local mode: data lives in this browser only.<br>Add your Firebase config to sync.</div>`);
    items.push('<button data-acc="export">Export JSON</button>', '<button data-acc="import">Import JSON</button>');
    if (auth && user) items.push('<button data-acc="signout">Sign out</button>');
    openPopover(e.currentTarget, items.join(''), (b) => {
      if (b.dataset.acc === 'export') exportJson();
      if (b.dataset.acc === 'import') $('#import-file').click();
      if (b.dataset.acc === 'signout') auth.signOut();
    });
    e.stopPropagation();
  });
  $('#import-file').addEventListener('change', (e) => {
    const f = e.target.files[0];
    if (f) importJson(f);
    e.target.value = '';
  });

  // Context bar
  $('#ctxbar').addEventListener('click', (e) => {
    const b = e.target.closest('[data-action]');
    if (!b) return;
    if (b.dataset.action === 'ctx') {
      ui.ctx = b.dataset.ctx;
      ls.set('tk.ctx', ui.ctx);
      render();
    }
    if (b.dataset.action === 'manage-contexts') openContexts();
    if (b.dataset.action === 'sub-more') {
      e.stopPropagation();
      const pid = b.dataset.parent;
      const hidden = subCtxs(pid).filter((s) => s.id !== ui.ctx && openCount(s.id) === 0);
      openPopover(
        b,
        (hidden.length ? `<div class="pop-info">No open tasks</div>` : '') +
          hidden.map((s) => `<button data-sub="${esc(s.id)}">${esc(s.name)}</button>`).join('') +
          `<button data-new="1">＋ New ${esc(ctxById(pid)?.name || '')} context…</button>`,
        (x) => {
          const id = x.dataset.sub || (x.dataset.new && askSub(pid));
          if (id) {
            ui.ctx = id;
            ls.set('tk.ctx', ui.ctx);
            render();
          }
        },
      );
    }
  });

  // Main view: delegated actions
  const view = $('#view');
  view.addEventListener('click', (e) => {
    const b = e.target.closest('[data-action]');
    if (!b) return;
    const { action, id, date } = b.dataset;
    switch (action) {
      case 'sign-in':
        auth.signIn().catch((err) => toast(`Sign-in failed: ${err.code || err.message}`));
        break;
      case 'open':
        openEditor(id);
        break;
      case 'toggle-done':
        toggleDone(id);
        break;
      case 'status-menu':
        e.stopPropagation();
        openPopover(
          b,
          STATUSES.map(
            (s) => `<button data-s="${s}" class="${taskById(id)?.status === s ? 'on' : ''}"><span class="sdot s-${s}"></span>${STATUS_LABELS[s]}</button>`,
          ).join('') +
            `<div class="pop-sep"></div><button data-u="1" class="pop-urgent">${taskById(id)?.urgent ? '✕ Not urgent' : '! Mark urgent'}</button>`,
          (x) => (x.dataset.u ? toggleUrgent(id) : setStatus(id, x.dataset.s)),
        );
        break;
      case 'toggle-filter': {
        const s = b.dataset.status;
        ui.statuses = ui.statuses.includes(s) ? ui.statuses.filter((x) => x !== s) : [...ui.statuses, s];
        ls.set('tk.statuses', ui.statuses);
        render();
        break;
      }
      case 'goto-day':
        if (ui.view === 'calendar' && ui.calSel) {
          const t = taskById(ui.calSel);
          if (t) store.updateTask(t.id, withPins(t, t.pinnedDates.includes(date) ? t.pinnedDates.filter((x) => x !== date) : [...t.pinnedDates, date]));
          break;
        }
        ui.day = date;
        if (ui.view !== 'day') setView('day');
        else render();
        break;
      case 'day-shift':
        ui.day = addDays(ui.day, Number(b.dataset.n));
        render();
        break;
      case 'day-today':
        ui.day = today();
        render();
        break;
      case 'cal-shift':
        ui.month = addMonths(ui.month, Number(b.dataset.n));
        render();
        break;
      case 'cal-today':
        ui.month = today().slice(0, 7);
        render();
        break;
      case 'unpin':
        unpinDay(id, date);
        break;
      case 'pin-day':
        pinDay(id, date);
        break;
      case 'pick-existing':
        openPicker();
        break;
      case 'cal-select':
        ui.calSel = ui.calSel === id ? null : id;
        render();
        if (ui.calSel && matchMedia('(max-width: 720px)').matches) $('.cal')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
        break;
      case 'cal-select-done':
        ui.calSel = null;
        render();
        break;
      case 'cal-side-toggle':
        ui.calSide = !ui.calSide;
        ls.set('tk.calSide', ui.calSide);
        render();
        break;
      case 'cal-side-mode':
        ui.calSideMode = b.dataset.mode;
        ls.set('tk.calSideMode', ui.calSideMode);
        render();
        break;
    }
  });

  view.addEventListener('submit', (e) => {
    const form = e.target.closest('[data-form="quick-add"]');
    if (!form) return;
    e.preventDefault();
    const input = form.querySelector('input');
    const raw = input.value;
    if (!parseQuick.dry(raw)) return;
    ui.drafts[input.id] = '';
    input.value = '';
    const { title, contexts, urgent, unknown } = parseQuick(raw);
    if (!title) return;
    const current = ui.ctx !== 'all' && ui.ctx !== 'none' ? [ui.ctx] : [];
    // Only fall back to the selected context when no @context was typed at all
    const ctxs = contexts.length || unknown.length ? contexts : current;
    const isDay = form.dataset.mode === 'day';
    store.addTask({ title, contexts: ctxs, urgent, status: isDay ? 'scheduled' : 'todo', pinnedDates: isDay ? [ui.day] : [] });
    ui.drafts[input.id] = '';
    input.value = '';
    if (unknown.length) toast(`No context called ${unknown.join(', ')} — left it in the title`);
    else if (current.length && contexts.length && !contexts.some((id) => id === ui.ctx || ctxById(id)?.parent === ui.ctx))
      toast(`Added to ${contexts.map((id) => ctxLabel(ctxById(id))).join(', ')}`);
  });

  view.addEventListener('input', (e) => {
    const t = e.target;
    if (t.id === 'search') {
      ui.search = t.value;
      render();
    } else if (t.id === 'cal-search') {
      ui.calQ = t.value;
      render();
    } else if (t.dataset.keep !== undefined) ui.drafts[t.id] = t.value;
  });

  // Calendar drag & drop: panel → day (pin), day → day (move / Alt-Ctrl copy), day → panel (unpin)
  const dropTarget = (e) => {
    const el = e.target.closest?.('[data-drop], [data-drop-unpin]');
    if (!el || !dragInfo) return null;
    if (el.hasAttribute('data-drop-unpin') && !dragInfo.from) return null; // panel → panel: nothing to do
    return el;
  };
  const clearDrop = (except) => $$('.drop').forEach((c) => c !== except && c.classList.remove('drop'));
  view.addEventListener('dragstart', (e) => {
    const el = e.target.closest?.('.cal-chip, .side-task');
    if (!el) return;
    dragInfo = { id: el.dataset.id, from: el.dataset.from || null };
    e.dataTransfer.setData('text/plain', el.dataset.id);
    e.dataTransfer.effectAllowed = 'copyMove';
    el.classList.add('dragging');
    document.body.classList.add('is-dragging');
  });
  view.addEventListener('dragend', (e) => {
    e.target.closest?.('.cal-chip, .side-task')?.classList.remove('dragging');
    document.body.classList.remove('is-dragging');
    clearDrop();
    dragInfo = null;
  });
  view.addEventListener('dragover', (e) => {
    const el = dropTarget(e);
    if (!el) return;
    e.preventDefault();
    const copy = !dragInfo.from || e.altKey || e.ctrlKey || e.metaKey;
    e.dataTransfer.dropEffect = el.hasAttribute('data-drop-unpin') ? 'move' : copy ? 'copy' : 'move';
    clearDrop(el);
    el.classList.add('drop');
  });
  view.addEventListener('dragleave', (e) => {
    const el = e.target.closest?.('[data-drop], [data-drop-unpin]');
    if (el && !el.contains(e.relatedTarget)) el.classList.remove('drop');
  });
  view.addEventListener('drop', (e) => {
    const el = dropTarget(e);
    if (!el) return;
    e.preventDefault();
    const { id, from } = dragInfo;
    clearDrop();
    if (el.hasAttribute('data-drop-unpin')) unpinDay(id, from);
    else moveDay(id, from, el.dataset.drop, e.altKey || e.ctrlKey || e.metaKey);
  });

  // Dialogs
  const editor = $('#editor');
  editor.addEventListener('click', (e) => {
    if (e.target === editor) return closeEditor(); // backdrop
    onEditorClick(e);
  });
  editor.addEventListener('submit', (e) => {
    e.preventDefault();
    saveEditor();
  });
  editor.addEventListener('close', () => (ed = null));
  editor.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
      e.preventDefault();
      saveEditor();
    }
  });

  const cx = $('#contexts');
  cx.addEventListener('click', (e) => (e.target === cx ? cx.close() : onContextsClick(e)));
  cx.addEventListener('input', (e) => {
    const t = e.target;
    if (t.dataset.cxName !== undefined) ctxDraft[Number(t.dataset.cxName)].name = t.value;
    if (t.dataset.cxColor !== undefined) ctxDraft[Number(t.dataset.cxColor)].color = t.value;
  });
  cx.addEventListener('submit', (e) => {
    e.preventDefault();
    const kept = ctxDraft.filter((c) => c.name.trim());
    const ids = new Set(kept.map((c) => c.id));
    store.saveContexts(kept.filter((c) => !c.parent || ids.has(c.parent)).map((c) => ({ ...c, name: c.name.trim() })));
    cx.close();
  });

  const picker = $('#picker');
  picker.addEventListener('click', (e) => {
    if (e.target === picker || e.target.closest('[data-pick-close]')) return picker.close();
    const row = e.target.closest('[data-pick]');
    if (row) {
      pinDay(row.dataset.pick, ui.day);
      toast('Pinned');
      picker.close();
    }
  });
  picker.addEventListener('input', (e) => {
    if (e.target.id === 'pick-q') {
      ui.pickQ = e.target.value;
      renderPicker();
    }
  });

  // Global
  document.addEventListener('click', (e) => {
    if (pop && !pop.contains(e.target)) closePopover();
  });
  window.addEventListener('scroll', closePopover, { passive: true });
  window.addEventListener('resize', closePopover);

  document.addEventListener('keydown', (e) => {
    if (!store || document.querySelector('dialog[open]')) return;
    const tag = e.target.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || e.metaKey || e.ctrlKey || e.altKey) return;
    if (e.key === 'Escape') {
      closePopover();
      if (ui.calSel) {
        ui.calSel = null;
        render();
      }
    }
    if (e.key === 'n') {
      e.preventDefault();
      $('#fab').click();
    }
    if (e.key === '1') setView('tasks');
    if (e.key === '2') setView('day');
    if (e.key === '3') setView('calendar');
    if (e.key === 't') {
      ui.day = today();
      ui.month = ui.day.slice(0, 7);
      render();
    }
    if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
      const n = e.key === 'ArrowLeft' ? -1 : 1;
      if (ui.view === 'day') ui.day = addDays(ui.day, n);
      else if (ui.view === 'calendar') ui.month = addMonths(ui.month, n);
      else return;
      render();
    }
  });

  // Roll over to the new day if the app stays open past midnight
  const checkDayChange = () => {
    const t = today();
    if (t === lastToday) return;
    if (ui.day === lastToday) ui.day = t;
    lastToday = t;
    sweepPastScheduled();
    render();
  };
  document.addEventListener('visibilitychange', () => document.visibilityState === 'visible' && checkDayChange());
  setInterval(checkDayChange, 60 * 1000);

  if ('serviceWorker' in navigator && location.protocol === 'https:') {
    navigator.serviceWorker.register('sw.js').catch(() => {});
  }
}

boot();
