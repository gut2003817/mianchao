// 和 Claude artifact 的私人雲端同步。
//
// 雲端是一個集合：main 放計畫、記住的用途和簽核欄位，每個批次另外一份 batch-<id>。
// 三個原則：
//   1. 還沒讀到雲端的確定內容之前，一個字都不寫。逾時或只有快取，不代表雲端是空的。
//   2. 不管讀到什麼都用合併，不用取代。
//   3. 一次只寫一份文件，寫完才寫下一份。

import { canonical, mergeStates } from './merge.js';
import { hasUserData, reviveState, savableBatches } from './state.js';

// 平台上限是 256 KiB。留一點空間給平台自己的欄位。
export const MAX_DOC_BYTES = 250_000;
const batchDocId = (id) => `batch-${id}`;

/** 把狀態拆成一份一份的雲端文件。照片從來不在狀態裡，所以也不會出現在這裡。 */
export function toDocs(state) {
  const docs = new Map();
  if (!hasUserData(state)) return docs;
  const { clearedAt, projects, memory, prefs } = state;
  docs.set('main', { version: 2, clearedAt, projects, memory, prefs });
  for (const batch of savableBatches(state)) docs.set(batchDocId(batch.id), batch);
  return docs;
}

export function fromDocs(docs) {
  const main = docs.find((d) => d.id === 'main')?.data ?? {};
  return reviveState({
    ...main,
    projects: Array.isArray(main.projects) ? main.projects : [],
    batches: docs.filter((d) => d.id.startsWith('batch-')).map((d) => d.data),
  });
}

const RETRY_DELAYS = [2000, 8000, 30000];
// 這幾種錯誤再試也不會成功。
const FATAL = new Set(['invalid_argument', 'quota_exceeded', 'revoked', 'not_granted', 'capability_disabled', 'capability_removed', 'transform_error']);

/**
 * @param {object} options
 *   collection：雲端集合；getState、adopt：讀取與換掉畫面上的狀態；
 *   onStatus(status, detail)：connecting、slow、saving、saved、retrying、toobig、failed
 *   timers：測試時可以換成假的
 */
export function createSync({ collection, getState, adopt, onStatus, timers = globalThis, debounce = 800, slowAfter = 10_000 }) {
  const known = new Map(); // 雲端目前的內容，canonical 字串
  const tooBig = new Set();
  let confirmed = false;
  let stopped = false;
  let writing = null;
  let timer = null;
  let attempts = 0;

  onStatus('connecting');
  const slow = timers.setTimeout(() => { if (!confirmed && !stopped) onStatus('slow'); }, slowAfter);

  function fail(code) {
    stop();
    onStatus('failed', code);
  }

  const unsubscribe = collection.onSnapshot((snap) => {
    if (stopped) return;
    const docs = snap.docs.filter((d) => d.exists !== false).map((d) => ({ id: d.id, data: d.data() }));
    const fresh = !snap.metadata?.fromCache;
    if (fresh) {
      confirmed = true;
      timers.clearTimeout(slow);
      known.clear();
      for (const d of docs) known.set(d.id, canonical(d.data));
    }
    // 快取裡「有」的東西可以先合併進來，合併不會弄丟本機的資料。快取說「沒有」就不能信。
    if (docs.length) {
      const cloud = fromDocs(docs);
      const local = getState();
      const merged = mergeStates(local.demo ? { ...local, demo: false, demoProject: undefined, projects: [], batches: [], memory: [], prefs: { ...local.prefs, updatedAt: 0 } } : local, cloud);
      if (local.demo ? hasUserData(merged) : canonical([...toDocs(merged)]) !== canonical([...toDocs(local)])) adopt(merged);
    }
    if (fresh) schedule(0);
  }, (error) => { if (!stopped) fail(error?.code ?? 'unavailable'); });

  function schedule(delay = debounce) {
    if (stopped || !confirmed) return;
    timers.clearTimeout(timer);
    timer = timers.setTimeout(flush, delay);
  }

  function nextDirty() {
    tooBig.clear();
    let found = null;
    for (const [id, data] of toDocs(getState())) {
      const text = canonical(data);
      if (known.get(id) === text) continue;
      if (new TextEncoder().encode(text).length > MAX_DOC_BYTES) tooBig.add(id);
      else found ??= { id, data: JSON.parse(text), text };
    }
    return found;
  }

  async function flush() {
    if (writing || stopped || !confirmed) return writing;
    writing = (async () => {
      for (let doc = nextDirty(); doc && !stopped; doc = nextDirty()) {
        onStatus('saving');
        try {
          await collection.doc(doc.id).set(doc.data);
          known.set(doc.id, doc.text);
          attempts = 0;
        } catch (error) {
          if (stopped) return;
          if (FATAL.has(error?.code)) {
            fail(error.code);
            return;
          }
          onStatus('retrying');
          const delay = RETRY_DELAYS[Math.min(attempts, RETRY_DELAYS.length - 1)];
          attempts += 1;
          timers.clearTimeout(timer);
          timer = timers.setTimeout(flush, delay);
          return;
        }
      }
      if (!stopped) onStatus(tooBig.size ? 'toobig' : 'saved');
    })();
    try {
      await writing;
    } finally {
      writing = null;
    }
    return null;
  }

  function stop() {
    if (stopped) return;
    stopped = true;
    timers.clearTimeout(slow);
    timers.clearTimeout(timer);
    // 訂閱函式可能在回傳前就同步呼叫 error，那時還沒有 unsubscribe。
    queueMicrotask(() => unsubscribe?.());
  }

  /** 刪掉雲端所有批次，main 只留「幾點清掉的」，讓其他裝置知道要一起清。 */
  async function eraseCloud(clearedAt) {
    if (!confirmed) throw Object.assign(new Error('還沒連上雲端'), { code: 'unavailable' });
    const ids = [...known.keys()].filter((id) => id !== 'main');
    stop();
    await writing;
    await collection.doc('main').set({ version: 2, clearedAt, projects: [], memory: [] });
    for (const id of ids) await collection.doc(id).delete();
  }

  return { changed: () => schedule(), flush, stop, eraseCloud, get confirmed() { return confirmed; } };
}
