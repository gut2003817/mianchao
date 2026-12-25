// 合併兩台裝置（或兩個分頁）的資料。純函式，不碰網路。
//
// 作法：每筆資料有 id 和 updatedAt，同一筆比誰新。刪除不是拿掉，而是留一個「已刪除」記號，
// 否則另一台還留著舊的，一合併又會跑回來。
// 不管誰併誰、併幾次，結果都要一樣，兩台裝置才會停在相同的內容。

import { DEFAULT_PROJECT_ID, emptyBatch, emptyPrefs } from './state.js';

/** 欄位順序固定的 JSON。雲端存回來的欄位順序可能不同，直接比字串會誤判成有改過。 */
export function canonical(value) {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value).filter((k) => value[k] !== undefined).sort().map((k) => `${JSON.stringify(k)}:${canonical(value[k])}`).join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}

const withoutStamp = ({ updatedAt, records, ...rest }) => rest;
export const sameContent = (a, b) => canonical(withoutStamp(a)) === canonical(withoutStamp(b));

function newer(a, b) {
  if (a === b) return a;
  if (a.updatedAt !== b.updatedAt) return a.updatedAt > b.updatedAt ? a : b;
  // 時間完全相同時也要有固定答案，不能看誰先誰後。
  return canonical(withoutStamp(a)) >= canonical(withoutStamp(b)) ? a : b;
}

const byOrder = (a, b) => (a.order ?? 0) - (b.order ?? 0) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

function mergeList(a, b, clearedAt, combine = newer) {
  const found = new Map(a.map((item) => [item.id, item]));
  for (const item of b) found.set(item.id, found.has(item.id) ? combine(found.get(item.id), item) : item);
  return [...found.values()].filter((item) => item.updatedAt > clearedAt || item.records?.length).sort(byOrder);
}

export function mergeStates(a, b) {
  // 使用者按過「連雲端一起刪除」。那之前的資料，不管哪台還留著都不要。
  const clearedAt = Math.max(a.clearedAt ?? 0, b.clearedAt ?? 0);
  // 批次本身是清除前的，單據卻是清除後才加的：單據留下，批次換成固定的空白外殼。
  // 外殼不能沿用舊的名稱或刪除記號，否則合併的先後順序會影響結果。
  const trim = (batch) => ({
    ...(batch.updatedAt > clearedAt ? batch : emptyBatch(DEFAULT_PROJECT_ID, { id: batch.id, updatedAt: 1 })),
    records: mergeList(batch.records, [], clearedAt),
  });
  const mergeBatch = (x, y) => ({ ...newer(x, y), records: mergeList(x.records, y.records, clearedAt) });
  const prefs = newer(a.prefs, b.prefs);
  return {
    ...a,
    clearedAt,
    projects: mergeList(a.projects, b.projects, clearedAt),
    batches: mergeList(a.batches.map(trim), b.batches.map(trim), clearedAt, mergeBatch),
    memory: mergeList(a.memory, b.memory, clearedAt),
    prefs: prefs.updatedAt > clearedAt ? prefs : emptyPrefs(),
  };
}

function stampList(before, after, now, stampNested) {
  const old = new Map(before.map((item) => [item.id, item]));
  const result = after.map((item) => {
    const previous = old.get(item.id);
    old.delete(item.id);
    if (item === previous) return item;
    const nested = stampNested ? { records: stampNested(previous?.records ?? [], item.records) } : {};
    if (!previous) return { ...item, ...nested, updatedAt: item.updatedAt ?? now };
    // 比看過的版本至少大 1。這台的時鐘就算慢了，剛改的也不會輸給舊的。
    const changed = !sameContent(previous, item);
    return { ...item, ...nested, updatedAt: changed ? Math.max(now, previous.updatedAt + 1) : previous.updatedAt };
  });
  for (const gone of old.values()) {
    result.push(gone.deleted && !gone.records?.length ? gone : tombstone(gone, now));
  }
  return result.sort(byOrder);
}

/** 批次的記號留著名稱：別台如果在離線時加了新單據，那一批要能完整救回來。 */
function tombstone(item, now) {
  const updatedAt = Math.max(now, item.updatedAt + 1);
  if (!item.records) return item.deleted ? item : { id: item.id, order: item.order ?? 0, deleted: true, updatedAt };
  return {
    ...item, deleted: true, updatedAt: item.deleted ? item.updatedAt : updatedAt,
    records: item.records.map((r) => tombstone(r, now)),
  };
}

/**
 * 每次修改、復原、重做後都過這一關：比對前後差異，改過的蓋上時間，不見的留下記號。
 * 這樣復原也是一次「新的修改」，不會被雲端的舊動作蓋回去。
 */
export function restamp(before, after, now) {
  if (before === after) return after;
  const records = (x, y) => (x === y ? y : stampList(x, y, now));
  return {
    ...after,
    clearedAt: Math.max(before.clearedAt ?? 0, after.clearedAt ?? 0),
    projects: before.projects === after.projects ? after.projects : stampList(before.projects, after.projects, now),
    batches: before.batches === after.batches ? after.batches : stampList(before.batches, after.batches, now, records),
    memory: before.memory === after.memory ? after.memory : stampList(before.memory, after.memory, now),
    prefs: before.prefs === after.prefs || sameContent(before.prefs, after.prefs)
      ? before.prefs
      : { ...after.prefs, updatedAt: Math.max(now, before.prefs.updatedAt + 1) },
  };
}
