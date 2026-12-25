// 存取瀏覽器儲存空間。這裡只管讀寫，資料長什麼樣在 core/state.js。

import { ensureWorkspace, hasUserData, migrateV1, reviveState } from '../core/state.js';
import { mergeStates } from '../core/merge.js';

export const KEY = 'miancao.v2';
export const OLD_KEY = 'miancao.v1';
const MOVED_AT_KEY = 'miancao.v1.movedAt';
const SYNC_KEY = 'miancao.sync';

const parse = (json) => {
  try {
    return JSON.parse(json);
  } catch {
    return null;
  }
};

/** 舊清單第一次搬家的時間。固定下來，萬一要重搬，才不會蓋掉搬完之後的修改。 */
function movedAt(storage, now) {
  const saved = Number(storage.getItem(MOVED_AT_KEY));
  if (saved > 0) return saved;
  try {
    storage.setItem(MOVED_AT_KEY, String(now));
  } catch {
    // 空間滿了也要能繼續搬
  }
  return now;
}

// 這個分頁最後一次看到的存檔內容，用來發現別的分頁改過。
let lastSeen = null;

/** 讀出存檔。舊版清單還在的話併進來。什麼都沒有時回傳 null。 */
export function load(storage = globalThis.localStorage, now = Date.now()) {
  const json = storage.getItem(KEY);
  const current = json ? reviveState(parse(json)) : null;
  const oldJson = storage.getItem(OLD_KEY);
  const old = oldJson ? migrateV1(parse(oldJson), movedAt(storage, now)) : null;
  lastSeen = json;
  if (current && old) return ensureWorkspace(mergeStates(current, old));
  return current || old ? ensureWorkspace(current ?? old) : null;
}

/**
 * @returns {{status: 'saved'|'full', state: object}}
 *   別的分頁先存過的話，會合併後再存，並回傳合併結果讓畫面跟上。
 */
export function save(state, storage = globalThis.localStorage) {
  if (state.demo || !hasUserData(state)) return { status: 'saved', state };
  let next = state;
  const stored = storage.getItem(KEY);
  if (stored && stored !== lastSeen) {
    const other = reviveState(parse(stored));
    if (other) next = ensureWorkspace(mergeStates(state, other));
  }
  const json = JSON.stringify(next);
  if (json !== stored) {
    try {
      storage.setItem(KEY, json);
    } catch (error) {
      if (error?.name === 'QuotaExceededError') return { status: 'full', state: next };
      throw error;
    }
  }
  lastSeen = json;
  // 新版確定寫進去、讀得回來，才拿掉舊版那一份。
  if (storage.getItem(OLD_KEY) !== null && storage.getItem(KEY) === json) {
    storage.removeItem(OLD_KEY);
    storage.removeItem(MOVED_AT_KEY);
  }
  return { status: 'saved', state: next };
}

export function wipe(storage = globalThis.localStorage) {
  for (const key of [KEY, OLD_KEY, MOVED_AT_KEY]) storage.removeItem(key);
  lastSeen = null;
}

export const syncEnabled = (storage = globalThis.localStorage) => storage.getItem(SYNC_KEY) !== 'off';
export function setSyncEnabled(on, storage = globalThis.localStorage) {
  if (on) storage.removeItem(SYNC_KEY);
  else storage.setItem(SYNC_KEY, 'off');
}

// 無痕模式或沙盒頁面可能一碰 localStorage 就丟例外，畫面那層統一用這個包起來。
export function attempt(action, fallback) {
  try {
    return action();
  } catch {
    return fallback;
  }
}
