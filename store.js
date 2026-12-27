// Shared data model + a localStorage-backed store (used when Firebase isn't configured).

export const STATUSES = ['todo', 'wip', 'scheduled', 'done'];
export const STATUS_LABELS = { todo: 'To do', wip: 'WIP', scheduled: 'Scheduled', done: 'Done' };

export const DEFAULT_CONTEXTS = [
  { id: 'home', name: 'Home', color: '#4f7cff' },
  { id: 'work', name: 'Work', color: '#e5484d' },
  { id: 'computer', name: 'Computer', color: '#8e4ec6' },
  { id: 'errands', name: 'Errands', color: '#30a46c' },
];

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export function newId() {
  const raw = globalThis.crypto?.randomUUID
    ? crypto.randomUUID().replace(/-/g, '')
    : Math.random().toString(36).slice(2) + Date.now().toString(36);
  return raw.slice(0, 20);
}

/** Task shape:
 *  { id, title, notes, status: todo|wip|scheduled|done, contexts: [contextId, ...],
 *    pinnedDates: ['YYYY-MM-DD', ...], urgent: boolean, createdAt, updatedAt, completedAt } */
export function normalizeTask(t = {}) {
  const now = Date.now();
  return {
    id: t.id,
    title: String(t.title ?? ''),
    notes: String(t.notes ?? ''),
    status: STATUSES.includes(t.status) ? t.status : 'todo',
    // `contexts` (array) replaced the older single `context` field; old tasks are read as one context.
    contexts: Array.isArray(t.contexts)
      ? [...new Set(t.contexts.filter((c) => typeof c === 'string' && c))]
      : typeof t.context === 'string' && t.context ? [t.context] : [],
    pinnedDates: Array.isArray(t.pinnedDates)
      ? [...new Set(t.pinnedDates.filter((d) => DATE_RE.test(d)))].sort()
      : [],
    urgent: !!t.urgent,
    createdAt: Number(t.createdAt) || now,
    updatedAt: Number(t.updatedAt) || Number(t.createdAt) || now,
    completedAt: t.completedAt ? Number(t.completedAt) : null,
  };
}

export function normalizeContexts(list) {
  if (!Array.isArray(list)) return DEFAULT_CONTEXTS.slice();
  return list
    .filter((c) => c && c.id && c.name)
    .map((c) => ({
      id: String(c.id),
      name: String(c.name),
      color: c.color || '#888888',
      ...(c.parent ? { parent: String(c.parent) } : {}), // sub-context of another context
    }));
}

/** Strip id + unknown keys before persisting. */
export function taskFields(t) {
  const { id, ...rest } = normalizeTask(t);
  return rest;
}

// ── Local store ──────────────────────────────────────────────
const KEY = 'taskkeeper.local.v1';

export function createLocalStore() {
  let state;
  try {
    state = JSON.parse(localStorage.getItem(KEY)) || null;
  } catch {
    state = null;
  }
  if (!state) state = { tasks: {}, contexts: DEFAULT_CONTEXTS.slice() };

  const listeners = new Set();
  const snapshot = () => ({
    tasks: Object.values(state.tasks).map(normalizeTask),
    contexts: normalizeContexts(state.contexts),
  });
  const emit = () => {
    try {
      localStorage.setItem(KEY, JSON.stringify(state));
    } catch (e) {
      store.onError?.(e);
    }
    const snap = snapshot();
    listeners.forEach((fn) => fn(snap));
  };

  // Keep several open tabs in sync
  const onStorage = (e) => {
    if (e.key !== KEY || !e.newValue) return;
    try {
      state = JSON.parse(e.newValue);
      const snap = snapshot();
      listeners.forEach((fn) => fn(snap));
    } catch {}
  };
  window.addEventListener('storage', onStorage);

  const store = {
    mode: 'local',
    onError: null,
    subscribe(fn) {
      listeners.add(fn);
      fn(snapshot());
      return () => listeners.delete(fn);
    },
    addTask(data) {
      const id = data.id || newId();
      const now = Date.now();
      state.tasks[id] = { ...taskFields({ createdAt: now, ...data, updatedAt: now }), id };
      emit();
      return id;
    },
    updateTask(id, patch) {
      if (!state.tasks[id]) return;
      state.tasks[id] = { ...state.tasks[id], ...patch, id, updatedAt: Date.now() };
      emit();
    },
    deleteTask(id) {
      delete state.tasks[id];
      emit();
    },
    saveContexts(contexts) {
      state.contexts = normalizeContexts(contexts);
      emit();
    },
    close() {
      window.removeEventListener('storage', onStorage);
      listeners.clear();
    },
  };
  return store;
}
