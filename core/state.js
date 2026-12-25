// 全部資料的樣子，以及「使用者做一件事，資料怎麼變」。都是純函式，回傳新的物件。
//
// 計畫 projects ─┬ 科目與核定金額 budgets
//                └ 批次 batches ─ 單據 records
//
// 每一筆都有 id、order（排序用）和 updatedAt（合併用，由 merge.js 蓋上）。

import { emptyRecord } from './record.js';
import { KINDS } from './kinds.js';
import { remember } from './suggest.js';

export const DEFAULT_CATEGORIES = ['材料費', '印刷費', '餐費', '雜支'];
export const DEFAULT_SIGNERS = ['承辦人', '計畫主持人', '單位主管', '主計單位', '機關首長'];
export const DEFAULT_MAX = 100000;
export const DEFAULT_PROJECT_ID = 'p-default';

export function newId() {
  const bytes = crypto.getRandomValues(new Uint8Array(9));
  return Array.from(bytes, (b) => b.toString(36).padStart(2, '0')).join('');
}

const budgetsFrom = (names) => names.map((category) => ({ category, amount: null }));

export const emptyProject = (over = {}) => ({
  id: newId(), order: 0, name: '新計畫', code: '', from: '', to: '', buyer: '', maxAmount: DEFAULT_MAX,
  budgets: budgetsFrom(DEFAULT_CATEGORIES), ...over,
});

export const emptyBatch = (projectId, over = {}) => ({
  id: newId(), order: 0, projectId, name: '', status: 'open', closedOn: '', records: [], ...over,
});

export const emptyPrefs = () => ({ unit: '', signers: [...DEFAULT_SIGNERS], perPage: 1, updatedAt: 0 });

const blank = () => ({
  version: 2, demo: false, clearedAt: 0, projects: [], batches: [], memory: [], prefs: emptyPrefs(),
  ui: { projectId: '', batchId: '' },
});

// ---------- 讀取 ----------

// 已刪除的批次裡如果還有活著的單據，代表另一台在刪除之後又加了東西，要讓使用者看得到。
const isLive = (batch) => !batch.deleted || batch.records.some((r) => !r.deleted);
export const liveRecords = (batch) => batch.records.filter((r) => !r.deleted);

export function visibleBatches(state, projectId) {
  return state.batches
    .filter((b) => isLive(b) && (projectId === undefined || b.projectId === projectId))
    .map((b) => ({ ...b, records: liveRecords(b) }));
}

export function visibleProjects(state) {
  const live = state.projects.filter((p) => !p.deleted);
  const known = new Set(live.map((p) => p.id));
  // 計畫在別台被刪掉，但還有批次屬於它。補一個空殼，單據才不會跟著消失。
  for (const batch of state.batches) {
    if (known.has(batch.projectId) || !isLive(batch)) continue;
    known.add(batch.projectId);
    const shell = batch.projectId === DEFAULT_PROJECT_ID ? { name: '我的計畫' } : { name: '找不到名稱的計畫', budgets: [] };
    live.push(emptyProject({ id: batch.projectId, order: Number.MAX_SAFE_INTEGER, ...shell }));
  }
  return live;
}

export const currentProject = (state) => {
  const all = visibleProjects(state);
  return all.find((p) => p.id === state.ui.projectId) ?? all[0];
};
export const currentBatch = (state) => {
  const all = visibleBatches(state, currentProject(state).id);
  return all.find((b) => b.id === state.ui.batchId) ?? all.findLast((b) => b.status === 'open') ?? all.at(-1);
};
export const categoriesOf = (project) => project.budgets.map((b) => b.category);
export const settingsOf = ({ buyer, from, to, maxAmount }) => ({ buyer, from, to, maxAmount });
export const batchName = (batch) => batch.name || (batch.status === 'open' ? '進行中的這一批' : '沒有名稱的批次');

/** 其他批次的所有單據，不分計畫。同一張發票報到兩個計畫一樣是重複。 */
export function pastRecords(state, exceptBatchId) {
  const names = new Map(visibleProjects(state).map((p) => [p.id, p.name]));
  return visibleBatches(state)
    .filter((b) => b.id !== exceptBatchId)
    .flatMap((b) => b.records.map((record, i) => ({ record, position: i + 1, batch: batchName(b), project: names.get(b.projectId) })));
}

// ---------- 開場的空白計畫 ----------

// 剛打開時自動給的計畫和批次。使用者沒動過就不算資料，不存也不上傳，
// 否則每台新裝置都會往雲端塞一個空計畫。
const pristineStamp = (state) => state.clearedAt + 1;
const isPristine = (item, state) => item.updatedAt <= pristineStamp(state) && !item.records?.length;

/** 保證至少有一個計畫，而且它至少有一批。 */
export function ensureWorkspace(state) {
  let next = state;
  const stamp = pristineStamp(state);
  const real = next.projects.filter((p) => !p.deleted && !isPristine(p, state));
  const used = new Set(next.batches.filter((b) => isLive(b) && !isPristine(b, state)).map((b) => b.projectId));
  if (real.length || used.size) {
    // 真的資料到了，開場的空計畫就功成身退。有批次掛在上面的不能丟。
    const projects = next.projects.filter((p) => p.deleted || !isPristine(p, state) || used.has(p.id));
    // 開場的空批次也一樣。只在它的計畫還在、又沒有別的批次時才留。
    const kept = new Set(projects.filter((p) => !p.deleted).map((p) => p.id));
    const batches = next.batches.filter((b) => !isPristine(b, state) || (kept.has(b.projectId) && !used.has(b.projectId)));
    next = { ...next, projects, batches };
  }
  if (!visibleProjects(next).length) {
    const project = emptyProject({ id: DEFAULT_PROJECT_ID, name: '我的計畫', updatedAt: stamp });
    next = { ...next, projects: [...next.projects.filter((p) => p.id !== project.id), project] };
  }
  const project = currentProject(next);
  if (!visibleBatches(next, project.id).length) {
    next = { ...next, batches: [...next.batches, emptyBatch(project.id, { updatedAt: stamp })] };
  }
  const batch = currentBatch(next);
  if (next.ui.projectId === project.id && next.ui.batchId === batch.id) return next;
  return { ...next, ui: { projectId: project.id, batchId: batch.id } };
}

export const emptyState = () => ensureWorkspace(blank());

/** 值得存檔或上傳的批次。 */
export const savableBatches = (state) => state.batches.filter((b) => !isPristine(b, state));
export const hasUserData = (state) =>
  !state.demo && (savableBatches(state).length > 0 || state.memory.length > 0 || state.prefs.updatedAt > 0
    || state.clearedAt > 0 || state.projects.some((p) => !isPristine(p, state)));

// ---------- 修改 ----------

const patchItem = (list, id, patch) => list.map((item) => (item.id === id ? { ...item, ...patch } : item));

export const selectBatch = (state, batch) => ({ ...state, ui: { projectId: batch.projectId, batchId: batch.id } });
export const selectProject = (state, projectId) => ensureWorkspace({ ...state, ui: { projectId, batchId: '' } });

export function addRecords(state, records, { keepDemo = false } = {}) {
  let base = keepDemo ? state : leaveDemo(state);
  let batch = currentBatch(base);
  // 結掉的批次不能再加東西，自動開新的一批。
  if (batch.status !== 'open') {
    base = openNewBatch(base);
    batch = currentBatch(base);
  }
  const last = base.batches.find((b) => b.id === batch.id).records.reduce((max, r) => Math.max(max, r.order), 0);
  const added = records.map((r, i) => ({ ...r, id: r.id ?? newId(), order: last + i + 1 }));
  return {
    ...base,
    batches: base.batches.map((b) => (b.id === batch.id ? { ...b, records: [...b.records, ...added] } : b)),
  };
}

/** 改一張單據。learn 為 true 時記住科目和用途，下次同樣的東西就能建議。 */
export function changeRecord(state, batchId, recordId, change, { learn = false } = {}) {
  let memory = state.memory;
  const batches = state.batches.map((b) => (b.id !== batchId ? b : {
    ...b,
    records: b.records.map((r) => {
      if (r.id !== recordId) return r;
      const next = change(r);
      if (learn) memory = remember(memory, next);
      return next;
    }),
  }));
  return { ...state, batches, memory };
}

export const removeRecord = (state, batchId, recordId) => ({
  ...state,
  batches: state.batches.map((b) => (b.id === batchId ? { ...b, records: b.records.filter((r) => r.id !== recordId) } : b)),
});

export const changeBatch = (state, id, patch) => ({ ...state, batches: patchItem(state.batches, id, patch) });

function nextOrder(list) {
  return list.reduce((max, item) => Math.max(max, item.order ?? 0), 0) + 1;
}

export function openNewBatch(state) {
  const batch = emptyBatch(currentProject(state).id, { order: nextOrder(state.batches) });
  return selectBatch({ ...state, batches: [...state.batches, batch] }, batch);
}

/** 建議的批次名稱，例如「12 月第 2 批」。月份看結批當天。 */
export function suggestBatchName(state, today) {
  const month = Number(today.slice(5, 7));
  const taken = new Set(visibleBatches(state, currentProject(state).id).map((b) => b.name));
  let n = 1;
  while (taken.has(`${month} 月第 ${n} 批`)) n += 1;
  return `${month} 月第 ${n} 批`;
}

export function closeBatch(state, today) {
  const batch = currentBatch(state);
  return changeBatch(state, batch.id, { status: 'closed', closedOn: today, name: batch.name || suggestBatchName(state, today) });
}

export function reopenBatch(state, id) {
  const next = changeBatch(state, id, { status: 'open', closedOn: '' });
  return selectBatch(next, next.batches.find((b) => b.id === id));
}

export const removeBatch = (state, id) => ensureWorkspace({ ...state, batches: state.batches.filter((b) => b.id !== id) });

export function addProject(state, name) {
  const project = emptyProject({ name, order: nextOrder(state.projects) });
  return selectProject({ ...state, projects: [...state.projects, project] }, project.id);
}

export const changeProject = (state, id, patch) => {
  // 空殼計畫不在清單裡，改它就等於把它建回來。
  if (state.projects.some((p) => p.id === id && !p.deleted)) return { ...state, projects: patchItem(state.projects, id, patch) };
  const shell = visibleProjects(state).find((p) => p.id === id);
  return { ...state, projects: [...state.projects.filter((p) => p.id !== id), { ...shell, order: nextOrder(state.projects), ...patch }] };
};

/** 還有單據的計畫不能刪，要先處理批次。 */
export const canRemoveProject = (state, id) =>
  visibleProjects(state).length > 1 && visibleBatches(state, id).every((b) => !b.records.length);

export const removeProject = (state, id) =>
  canRemoveProject(state, id)
    ? ensureWorkspace({
      ...state,
      projects: state.projects.filter((p) => p.id !== id),
      batches: state.batches.filter((b) => b.projectId !== id || b.deleted),
      ui: { projectId: '', batchId: '' },
    })
    : state;

/** 科目改名時，已經歸到舊名稱的單據要一起改，不然預算會對不起來。 */
export function renameCategory(state, projectId, from, to) {
  const project = visibleProjects(state).find((p) => p.id === projectId);
  if (!to || from === to || categoriesOf(project).includes(to)) return state;
  const next = changeProject(state, projectId, {
    budgets: project.budgets.map((b) => (b.category === from ? { ...b, category: to } : b)),
  });
  return {
    ...next,
    batches: next.batches.map((b) => (b.projectId !== projectId ? b : {
      ...b, records: b.records.map((r) => (r.category === from ? { ...r, category: to } : r)),
    })),
    memory: next.memory.map((m) => (m.category === from ? { ...m, category: to } : m)),
  };
}

export const changePrefs = (state, patch) => ({ ...state, prefs: { ...state.prefs, ...patch } });
export const forgetMemory = (state) => ({ ...state, memory: state.memory.filter((m) => m.deleted) });

// ---------- 範例 ----------

const DEMO_FIELDS = ['name', 'code', 'from', 'to', 'buyer', 'maxAmount', 'budgets'];

/** @param {{project: object, past: object[], records: object[]}} sample 全部虛構 */
export function demoState({ project, past, records }) {
  const base = { ...blank(), demo: true };
  const withIds = (list, prefix) => list.map((r, i) => ({ ...r, id: `${prefix}${i}`, order: i + 1, updatedAt: 1 }));
  const demoProject = emptyProject({ ...project, id: DEFAULT_PROJECT_ID, updatedAt: 1 });
  return ensureWorkspace({
    ...base,
    demoProject,
    projects: [demoProject],
    batches: [
      emptyBatch(demoProject.id, { id: 'demo-past', order: 1, name: '12 月第 1 批', status: 'closed', closedOn: '2026-12-08', updatedAt: 1, records: withIds(past, 'p') }),
      emptyBatch(demoProject.id, { id: 'demo-now', order: 2, updatedAt: 1, records: withIds(records, 'n') }),
    ],
    ui: { projectId: demoProject.id, batchId: 'demo-now' },
  });
}

/** 離開範例時清掉虛構資料，但保留使用者已經改過的設定。 */
export function leaveDemo(state) {
  if (!state.demo) return state;
  const fresh = emptyState();
  const edited = state.projects.find((p) => p.id === DEFAULT_PROJECT_ID);
  const patch = {};
  for (const field of DEMO_FIELDS) {
    if (edited && JSON.stringify(edited[field]) !== JSON.stringify(state.demoProject[field])) patch[field] = edited[field];
  }
  // 核定金額是範例的，只留使用者改過的科目和金額。
  if (patch.budgets) {
    const demo = new Map(state.demoProject.budgets.map((b) => [b.category, b.amount]));
    patch.budgets = patch.budgets.map((b) => (demo.get(b.category) === b.amount ? { ...b, amount: null } : b));
  }
  const withPrefs = state.prefs.updatedAt ? { ...fresh, prefs: state.prefs } : fresh;
  return Object.keys(patch).length ? changeProject(withPrefs, DEFAULT_PROJECT_ID, patch) : withPrefs;
}

// ---------- 讀回存檔 ----------

const isObject = (v) => typeof v === 'object' && v !== null && !Array.isArray(v);
const text = (v) => (typeof v === 'string' ? v : '');
const amount = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const list = (v) => (Array.isArray(v) ? v.filter(isObject) : []);
const stamp = (v) => (Number.isSafeInteger(v) && v > 0 ? v : 1);
const base = (v) => ({ id: v.id, order: amount(v.order) ?? 0, updatedAt: stamp(v.updatedAt), ...(v.deleted === true ? { deleted: true } : {}) });
const withId = (v) => list(v).filter((item) => typeof item.id === 'string' && item.id);

const RECORD_TEXT = ['number', 'date', 'buyer', 'seller', 'summary', 'category', 'purpose', 'note', 'source',
  'vendor', 'vehicle', 'origin', 'destination', 'person', 'currency'];
const RECORD_AMOUNT = ['sales', 'total', 'recordedCount', 'totalCount', 'foreignAmount', 'rate'];

function reviveRecord(r) {
  return {
    ...emptyRecord(),
    ...Object.fromEntries(RECORD_TEXT.map((k) => [k, text(r[k])])),
    ...Object.fromEntries(RECORD_AMOUNT.map((k) => [k, amount(r[k])])),
    kind: Object.hasOwn(KINDS, text(r.kind) || 'invoice') ? text(r.kind) || 'invoice' : 'other',
    items: list(r.items).map((i) => ({ name: text(i.name), qty: amount(i.qty) ?? 0, price: amount(i.price) ?? 0 })),
    parseIssues: list(r.parseIssues).map((i) => ({
      level: i.level === 'error' ? 'error' : 'warn', field: text(i.field), message: text(i.message),
    })),
  };
}

export function reviveBatch(b) {
  return {
    ...base(b), projectId: text(b.projectId), name: text(b.name), status: b.status === 'closed' ? 'closed' : 'open', closedOn: text(b.closedOn),
    records: withId(b.records).map((r) => (r.deleted === true ? base(r) : { ...reviveRecord(r), ...base(r) })),
  };
}

function reviveProject(p) {
  if (p.deleted === true) return base(p);
  const seen = new Set();
  const budgets = list(p.budgets)
    .map((b) => ({ category: text(b.category).trim(), amount: amount(b.amount) }))
    .filter((b) => b.category && !seen.has(b.category) && seen.add(b.category));
  return {
    ...base(p), name: text(p.name), code: text(p.code), from: text(p.from), to: text(p.to), buyer: text(p.buyer),
    maxAmount: amount(p.maxAmount) ?? DEFAULT_MAX, budgets,
  };
}

/** 存檔、備份檔和雲端資料都可能是舊版或被改壞，逐項檢查，不合的就用預設值。 */
export function reviveState(data) {
  if (!isObject(data) || !Array.isArray(data.projects) || !Array.isArray(data.batches)) return null;
  const prefs = isObject(data.prefs) ? data.prefs : {};
  const ui = isObject(data.ui) ? data.ui : {};
  return {
    ...blank(),
    clearedAt: Math.max(0, amount(data.clearedAt) ?? 0),
    projects: withId(data.projects).map(reviveProject),
    batches: withId(data.batches).map(reviveBatch),
    memory: withId(data.memory).map((m) => (m.deleted === true ? base(m) : { ...base(m), category: text(m.category), purpose: text(m.purpose) })),
    prefs: {
      unit: text(prefs.unit),
      signers: Array.isArray(prefs.signers) ? prefs.signers.filter((s) => typeof s === 'string' && s) : [...DEFAULT_SIGNERS],
      perPage: prefs.perPage === 2 ? 2 : 1,
      updatedAt: Math.max(0, amount(prefs.updatedAt) ?? 0),
    },
    ui: { projectId: text(ui.projectId), batchId: text(ui.batchId) },
  };
}

// 短雜湊（cyrb53），只用來產生固定的 id，不是拿來保密。
function hash(value) {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    h1 = Math.imul(h1 ^ code, 2654435761);
    h2 = Math.imul(h2 ^ code, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36);
}

/**
 * 把 0.1 版的單一清單搬成一個計畫加一個批次。
 * id 由內容算出來：同一份舊清單搬兩次會得到一樣的 id，合併時不會變成兩份；
 * 兩台裝置各有不同的舊清單，id 就不同，合併時兩份都留著。
 */
export function migrateV1(data, now) {
  if (!isObject(data) || !Array.isArray(data.records)) return null;
  const s = isObject(data.settings) ? data.settings : {};
  const names = Array.isArray(data.categories) ? [...new Set(data.categories.map((c) => text(c).trim()).filter(Boolean))] : DEFAULT_CATEGORIES;
  const project = emptyProject({
    name: '我的計畫', buyer: text(s.buyer), from: text(s.from), to: text(s.to), maxAmount: amount(s.maxAmount) ?? DEFAULT_MAX,
    budgets: budgetsFrom(names), updatedAt: now,
  });
  project.id = `v1-p-${hash(JSON.stringify([project.buyer, project.from, project.to, project.maxAmount, names]))}`;
  const records = list(data.records);
  const batchId = `v1-b-${hash(JSON.stringify([project.id, records]))}`;
  const batch = emptyBatch(project.id, {
    id: batchId, order: 1, name: '舊版清單', updatedAt: now,
    records: records.map((r, i) => ({ ...reviveRecord(r), id: `${batchId}-${i}`, order: i + 1, updatedAt: now })),
  });
  return { ...blank(), projects: [project], batches: records.length ? [batch] : [], ui: { projectId: project.id, batchId: records.length ? batchId : '' } };
}
