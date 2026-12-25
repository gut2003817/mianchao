// 狀態、批次、舊版搬家、合併與同步。
import test from 'node:test';
import assert from 'node:assert/strict';
import * as S from '../core/state.js';
import { canonical, mergeStates, restamp } from '../core/merge.js';
import { createSync, fromDocs, toDocs } from '../core/sync.js';
import { emptyRecord } from '../core/record.js';
import { checkRecords } from '../core/rules.js';
import { KEY, OLD_KEY, load, save, wipe } from '../web/store.js';

const rec = (over = {}) => ({ ...emptyRecord(), number: 'ZZ10000001', date: '2026-12-01', total: 100, ...over });
const numbers = (state) => S.currentBatch(state).records.map((r) => r.number);
const allNumbers = (state) => S.visibleBatches(state).flatMap((b) => b.records.map((r) => r.number)).sort();
/** 模擬使用者做一件事：改完蓋時間。 */
const act = (state, change, now) => restamp(state, change(state), now);
const add = (number, over) => (s) => S.addRecords(s, [rec({ number, ...over })]);

// ---------- 範例與批次 ----------

const demo = () => S.demoState({
  project: { name: '示範', buyer: '12345675', from: '2026-08-01', budgets: [{ category: '材料費', amount: 9 }] },
  past: [rec({ number: 'ZZ00000009' })], records: [rec()],
});

test('加入真的單據時清掉範例，保留使用者改過的設定', () => {
  const plain = S.addRecords(demo(), [rec({ number: 'ZZ99999999' })]);
  assert.equal(plain.demo, false);
  assert.deepEqual(allNumbers(plain), ['ZZ99999999']);
  assert.equal(S.currentProject(plain).from, '');
  const edited = S.changeProject(demo(), 'p-default', { buyer: '00000873' });
  assert.equal(S.currentProject(S.addRecords(edited, [rec()])).buyer, '00000873');
  assert.deepEqual(allNumbers(S.addRecords(demo(), [rec({ number: 'ZZ2' })], { keepDemo: true })).length, 3);
});

test('結批、開新批、和以前的批次比對、重開', () => {
  let s = act(S.emptyState(), add('ZZ10000001'), 10);
  s = act(s, (x) => S.closeBatch(x, '2026-12-25'), 20);
  assert.equal(S.currentBatch(s).name, '12 月第 1 批');
  // 結掉之後加單據，會自動開新的一批，不會跑進結好的那批
  s = act(s, add('ZZ10000001'), 30);
  assert.equal(S.visibleBatches(s).length, 2);
  const batch = S.currentBatch(s);
  assert.equal(batch.status, 'open');
  const [issues] = checkRecords(batch.records, undefined, S.pastRecords(s, batch.id));
  assert.match(issues[0].message, /12 月第 1 批」第 1 張報過了/);
  s = act(s, (x) => S.closeBatch(x, '2026-12-26'), 40);
  assert.equal(S.currentBatch(s).name, '12 月第 2 批');
  const first = S.visibleBatches(s)[0];
  s = act(s, (x) => S.reopenBatch(x, first.id), 50);
  assert.equal(S.currentBatch(s).id, first.id);
  assert.equal(S.currentBatch(s).status, 'open');
});

test('不同計畫的批次也會互相比對', () => {
  let s = act(S.emptyState(), add('ZZ10000001'), 10);
  s = act(s, (x) => S.addProject(x, '乙計畫'), 20);
  assert.equal(S.currentProject(s).name, '乙計畫');
  s = act(s, add('ZZ10000001'), 30);
  assert.equal(S.pastRecords(s, S.currentBatch(s).id)[0].project, '我的計畫');
  assert.equal(S.canRemoveProject(s, S.currentProject(s).id), false, '有單據的計畫不能刪');
});

test('科目改名，單據和記憶一起改；改成已有的名稱不動', () => {
  let s = act(S.emptyState(), add('ZZ1', { category: '雜支' }), 10);
  const id = S.currentProject(s).id;
  assert.equal(S.renameCategory(s, id, '雜支', '餐費'), s);
  s = S.renameCategory(s, id, '雜支', '業務費');
  assert.equal(S.currentBatch(s).records[0].category, '業務費');
  assert.ok(S.categoriesOf(S.currentProject(s)).includes('業務費'));
});

// ---------- 搬家與存檔 ----------

function fakeStorage(limit = Infinity) {
  const map = new Map();
  return {
    map, limit,
    getItem: (k) => map.get(k) ?? null,
    removeItem: (k) => { map.delete(k); },
    setItem(k, v) {
      const others = [...map].reduce((n, [key, value]) => n + (key === k ? 0 : value.length), 0);
      if (others + v.length > this.limit) throw Object.assign(new Error('full'), { name: 'QuotaExceededError' });
      map.set(k, v);
    },
  };
}

const V1 = JSON.stringify({
  demo: false,
  records: [
    { number: 'ZZ10000001', date: '2026-11-03', sales: 460, total: 483, buyer: '12345675', seller: '00005238', summary: '杜邦線等 2 項', category: '材料費', note: '備註', items: [{ name: '杜邦線', qty: 2, price: 40 }], recordedCount: 1, totalCount: 2, parseIssues: [{ level: 'warn', field: 'items', message: '少一項' }], source: 'a.jpg' },
    { number: 'ZZ10000138', date: '2026-11-15', total: 285, category: '已刪的科目' },
  ],
  settings: { buyer: '12345675', from: '2026-08-01', to: '2027-07-31', maxAmount: 5000 },
  categories: ['材料費', '雜支'],
});

test('舊版清單自動搬進新版：每個欄位都在，存好才刪舊的', () => {
  const storage = fakeStorage();
  storage.setItem(OLD_KEY, V1);
  const s = load(storage, 1000);
  const old = JSON.parse(V1);
  const records = S.currentBatch(s).records;
  for (const [i, r] of old.records.entries()) for (const [k, v] of Object.entries(r)) assert.deepEqual(records[i][k], v, k);
  const { buyer, from, to, maxAmount } = S.currentProject(s);
  assert.deepEqual({ buyer, from, to, maxAmount }, old.settings);
  assert.deepEqual(S.categoriesOf(S.currentProject(s)), old.categories);
  assert.ok(storage.map.has(OLD_KEY), '還沒存新版，舊的不能刪');
  assert.equal(save(s, storage).status, 'saved');
  assert.deepEqual([...storage.map.keys()], [KEY]);
  assert.deepEqual(allNumbers(load(storage)), ['ZZ10000001', 'ZZ10000138']);
});

test('搬家時空間不夠：舊清單留著，下次重搬不會變成兩份', () => {
  const storage = fakeStorage();
  storage.setItem(OLD_KEY, V1);
  storage.limit = V1.length + 100;
  const s = load(storage, 1000);
  assert.equal(save(s, storage).status, 'full');
  assert.equal(storage.getItem(OLD_KEY), V1);
  const again = load(storage, 9000);
  assert.equal(canonical(again.batches), canonical(s.batches));
  assert.equal(allNumbers(mergeStates(s, again)).length, 2);
});

test('新舊版同時有資料：合併，兩邊都在。兩台不同的舊清單也都留著', () => {
  const storage = fakeStorage();
  save(act(S.emptyState(), add('ZZ77777777'), 10), storage);
  storage.setItem(OLD_KEY, V1);
  assert.deepEqual(allNumbers(load(storage, 20)), ['ZZ10000001', 'ZZ10000138', 'ZZ77777777']);
  const a = S.migrateV1(JSON.parse(V1), 5);
  const b = S.migrateV1({ ...JSON.parse(V1), records: [{ number: 'ZZ3' }] }, 5);
  assert.equal(allNumbers(mergeStates(a, b)).length, 3);
  assert.equal(mergeStates(a, b).projects.length, 1, '設定一樣，算同一個計畫');
  wipe(storage);
});

test('舊版只有設定、沒有單據，設定也要搬', () => {
  const s = S.ensureWorkspace(S.migrateV1({ records: [], settings: { buyer: '12345675' }, categories: ['X'] }, 5));
  assert.equal(S.currentProject(s).buyer, '12345675');
  assert.ok(S.hasUserData(s));
});

test('存檔壞掉或型別不對，不會讓頁面掛掉', () => {
  for (const bad of [null, 5, [], {}, { projects: 1, batches: [] }]) assert.equal(S.reviveState(bad), null);
  assert.equal(S.migrateV1({ records: 5 }, 1), null);
  const s = S.ensureWorkspace(S.reviveState({
    projects: [{ id: 'p', budgets: [{ category: 'A', amount: 'x' }, { category: 'A' }, 3] }, { id: 7 }, null],
    batches: [{ id: 'b', projectId: 'p', records: [{ id: 'r', number: 5, total: 'x', kind: 'constructor', items: [{ name: 'a' }] }, 7] }],
    memory: 'x', prefs: { signers: [1, '甲'], perPage: 9 },
  }));
  const [r] = S.currentBatch(s).records;
  assert.deepEqual([r.number, r.total, r.kind, r.items[0].qty], ['', null, 'other', 0]);
  assert.deepEqual(S.currentProject(s).budgets, [{ category: 'A', amount: null }]);
  assert.deepEqual([s.prefs.signers, s.prefs.perPage], [['甲'], 1]);
  assert.doesNotThrow(() => checkRecords(S.currentBatch(s).records));
});

test('兩個分頁輪流存：後存的不會蓋掉先存的', () => {
  const storage = fakeStorage();
  const start = act(S.emptyState(), add('ZZ1'), 10);
  save(start, storage);
  const other = act(start, add('ZZ2'), 20);
  storage.setItem(KEY, JSON.stringify(other)); // 另一個分頁直接寫進來
  const { state } = save(act(start, add('ZZ3'), 30), storage);
  assert.deepEqual(allNumbers(state), ['ZZ1', 'ZZ2', 'ZZ3']);
  assert.deepEqual(allNumbers(load(storage)), ['ZZ1', 'ZZ2', 'ZZ3']);
  wipe(storage);
});

// ---------- 合併 ----------

const same = (a, b) => assert.equal(canonical([...toDocs(a)]), canonical([...toDocs(b)]));

test('兩台各加各的：都留下，誰併誰結果都一樣', () => {
  const start = act(S.emptyState(), add('ZZ1'), 10);
  const a = act(start, add('ZZ2'), 20);
  const b = act(start, add('ZZ3'), 25);
  assert.deepEqual(allNumbers(mergeStates(a, b)), ['ZZ1', 'ZZ2', 'ZZ3']);
  same(mergeStates(a, b), mergeStates(b, a));
  same(mergeStates(mergeStates(a, b), b), mergeStates(a, b));
});

test('同一張：晚改的贏；不同張互不影響', () => {
  const start = act(S.emptyState(), (s) => S.addRecords(s, [rec({ number: 'ZZ1' }), rec({ number: 'ZZ2' })]), 10);
  const { id: batchId, records: [r1, r2] } = S.currentBatch(start);
  const set = (id, total) => (s) => S.changeRecord(s, batchId, id, (r) => ({ ...r, total }));
  const a = act(act(start, set(r1.id, 111), 20), set(r2.id, 222), 21);
  const b = act(start, set(r1.id, 999), 30);
  assert.deepEqual(S.currentBatch(mergeStates(a, b)).records.map((r) => r.total), [999, 222]);
});

test('刪除不會從另一台復活；刪除後又被改過的會留下', () => {
  const start = act(S.emptyState(), (s) => S.addRecords(s, [rec({ number: 'ZZ1' }), rec({ number: 'ZZ2' })]), 10);
  const batch = S.currentBatch(start);
  const gone = act(start, (s) => S.removeRecord(s, batch.id, batch.records[0].id), 20);
  assert.deepEqual(allNumbers(mergeStates(gone, start)), ['ZZ2']);
  const edited = act(start, (s) => S.changeRecord(s, batch.id, batch.records[0].id, (r) => ({ ...r, note: 'x' })), 30);
  assert.deepEqual(allNumbers(mergeStates(gone, edited)), ['ZZ1', 'ZZ2']);
});

test('刪了整批，另一台離線時加的新單據要救回來', () => {
  const start = act(act(S.emptyState(), add('ZZ1'), 10), (s) => S.changeBatch(s, S.currentBatch(s).id, { name: '甲批' }), 11);
  const id = S.currentBatch(start).id;
  const gone = act(start, (s) => S.removeBatch(s, id), 20);
  assert.equal(allNumbers(gone).length, 0);
  const merged = mergeStates(gone, act(start, add('ZZ2'), 30));
  assert.deepEqual(allNumbers(merged), ['ZZ2'], '舊的照刪，新的留下');
  assert.equal(S.visibleBatches(merged).find((b) => b.records.length).name, '甲批');
});

test('計畫在別台刪了，還有單據的批次不能跟著消失', () => {
  let s = act(S.emptyState(), (x) => S.addProject(x, '乙'), 10);
  s = act(s, (x) => S.addProject(x, '丙'), 11);
  const gone = act(s, (x) => S.removeProject(x, S.currentProject(x).id), 20);
  const merged = S.ensureWorkspace(mergeStates(gone, act(s, add('ZZ1'), 30)));
  const names = S.visibleProjects(merged).map((p) => p.name);
  assert.ok(names.includes('找不到名稱的計畫'), names.join());
  assert.deepEqual(allNumbers(merged), ['ZZ1']);
});

test('復原也算新的修改，合併後不會被蓋回去；時鐘比較慢的那台也不會輸', () => {
  const start = act(S.emptyState(), add('ZZ1'), 10);
  const batch = S.currentBatch(start);
  const gone = act(start, (s) => S.removeRecord(s, batch.id, batch.records[0].id), 5000);
  const back = restamp(gone, start, 100); // 這台時鐘慢了
  assert.deepEqual(allNumbers(mergeStates(back, gone)), ['ZZ1']);
});

test('隨機操作：合併符合交換律、結合律、冪等', () => {
  let seed = 7;
  const random = (n) => { seed = (seed * 48271) % 2147483647; return seed % n; };
  const mutate = (s) => {
    const batch = S.currentBatch(s);
    const target = batch.records[random(Math.max(1, batch.records.length))];
    return [
      () => S.addRecords(s, [rec({ number: `ZZ${random(1e6)}` })]),
      () => (target ? S.changeRecord(s, batch.id, target.id, (r) => ({ ...r, total: random(9) }), { learn: true }) : s),
      () => (target ? S.removeRecord(s, batch.id, target.id) : s),
      () => S.closeBatch(s, '2026-12-01'),
      () => S.openNewBatch(s),
      () => S.removeBatch(s, batch.id),
      () => S.changeProject(s, S.currentProject(s).id, { code: String(random(5)) }),
      () => S.addProject(s, `P${random(5)}`),
      () => S.changePrefs(s, { unit: String(random(3)) }),
      () => ({ ...s, clearedAt: random(8) === 0 ? random(60) : s.clearedAt }),
    ][random(10)]();
  };
  for (let round = 0; round < 1000; round += 1) {
    const start = act(S.emptyState(), add('ZZ1'), 5);
    const branch = () => {
      let s = start;
      for (let i = 0; i < 12; i += 1) s = act(s, mutate, 10 + random(80));
      return s;
    };
    const [a, b, c] = [branch(), branch(), branch()];
    const view = (s) => canonical({ ...s, ui: null });
    assert.equal(view(mergeStates(a, b)), view(mergeStates(b, a)), `交換律 ${round}`);
    assert.equal(view(mergeStates(mergeStates(a, b), c)), view(mergeStates(a, mergeStates(b, c))), `結合律 ${round}`);
    const once = mergeStates(a, b);
    assert.equal(view(mergeStates(once, b)), view(once), `冪等 ${round}`);
    // 存檔再讀回來也不能變
    assert.equal(view(S.reviveState(JSON.parse(JSON.stringify(once)))), view(once), `存取 ${round}`);
  }
});

test('清除雲端：之前的資料兩台都清掉，之後新增的留下', () => {
  const old = act(act(S.emptyState(), add('ZZ1'), 10), (s) => S.changePrefs(s, { unit: '甲' }), 12);
  const later = act(old, add('ZZ2'), 200);
  const cleared = { ...S.emptyState(), clearedAt: 100, projects: [], batches: [] };
  const merged = S.ensureWorkspace(mergeStates(later, cleared));
  assert.deepEqual(allNumbers(merged), ['ZZ2']);
  assert.equal(S.currentProject(merged).name, '我的計畫');
  assert.equal(merged.prefs.unit, '');
  assert.equal(allNumbers(S.ensureWorkspace(mergeStates(old, cleared))).length, 0);
});

test('新裝置接上雲端後，開場的空計畫和空批次不會留下來', () => {
  let cloud = act(S.emptyState(), (s) => S.addProject(s, '乙計畫'), 10);
  cloud = act(cloud, add('ZZ1'), 11);
  const joined = S.ensureWorkspace(mergeStates(S.emptyState(), S.reviveState(JSON.parse(JSON.stringify(cloud)))));
  assert.deepEqual(S.visibleProjects(joined).map((p) => p.name), ['乙計畫']);
  assert.equal(S.visibleBatches(joined).length, 1);
  // 對方也還在用沒改過名字的預設計畫時，要看到對方的單據，不是停在自己的空批次
  const plain = S.ensureWorkspace(mergeStates(S.emptyState(), act(S.emptyState(), add('ZZ2'), 10)));
  assert.deepEqual(numbers(plain), ['ZZ2']);
});

test('剛打開、什麼都沒做時，沒有東西可以上傳', () => {
  assert.equal(toDocs(S.emptyState()).size, 0);
  assert.equal(toDocs(demo()).size, 0);
  assert.equal(S.hasUserData(S.emptyState()), false);
});

// ---------- 同步 ----------

const tick = (ms = 5) => new Promise((r) => { setTimeout(r, ms); });
/** 等到條件成立。機器忙的時候，固定等幾毫秒會誤判成失敗。 */
async function until(condition) {
  for (const end = Date.now() + 10_000; Date.now() < end;) {
    if (condition()) return;
    await tick(3);
  }
  assert.fail(`等不到：${condition}`);
}
const settled = (...devices) => until(() => devices.every((d) => d.log.at(-1) === 'saved'));

/** 假的雲端。可以延遲、拒絕、給快取，並記下同時有幾個寫入。 */
function fakeCloud() {
  const docs = new Map();
  const listeners = new Set();
  const cloud = {
    docs, listeners, sets: [], reject: null, delay: 1, writing: 0, maxWriting: 0,
    snap: (fromCache = false) => ({
      docs: [...docs].map(([id, json]) => ({ id, exists: true, data: () => JSON.parse(json) })), metadata: { fromCache, hasPendingWrites: false },
    }),
    emit(fromCache) { for (const l of listeners) l.next(cloud.snap(fromCache)); },
    collection: () => ({
      onSnapshot(next, error) {
        const l = { next, error };
        listeners.add(l);
        return () => listeners.delete(l);
      },
      doc: (id) => ({
        async set(data) {
          cloud.writing += 1;
          cloud.maxWriting = Math.max(cloud.maxWriting, cloud.writing);
          await tick(cloud.delay);
          cloud.writing -= 1;
          if (cloud.reject) throw { code: cloud.reject };
          docs.set(id, JSON.stringify(data));
          cloud.sets.push(id);
          cloud.emit(false);
        },
        async delete() { docs.delete(id); cloud.emit(false); },
      }),
    }),
  };
  return cloud;
}

function device(cloud, state, options = {}) {
  const d = { state, log: [] };
  d.sync = createSync({
    collection: cloud.collection(), getState: () => d.state, adopt: (s) => { d.state = S.ensureWorkspace(s); },
    onStatus: (status, code) => d.log.push(code ? `${status}:${code}` : status), debounce: 1, ...options,
  });
  d.do = (change, now) => { d.state = act(d.state, change, now); d.sync.changed(); };
  return d;
}

test('同步：讀到雲端之前不寫；快取說沒有，也不寫', async () => {
  const cloud = fakeCloud();
  const d = device(cloud, act(S.emptyState(), add('ZZ1'), 10), { slowAfter: 10 });
  d.do(add('ZZ2'), 20);
  await tick(20);
  cloud.emit(true);
  await d.sync.flush();
  await tick(20);
  assert.equal(cloud.sets.length, 0);
  assert.deepEqual(d.log, ['connecting', 'slow']);
  cloud.emit(false);
  await settled(d);
  assert.deepEqual(allNumbers(fromDocs([...cloud.docs].map(([id, j]) => ({ id, data: JSON.parse(j) })))), ['ZZ1', 'ZZ2']);
  d.sync.stop();
});

test('同步：空的新裝置不會蓋掉雲端，範例也不會上傳', async () => {
  for (const fresh of [S.emptyState, demo]) {
    const cloud = fakeCloud();
    for (const [id, data] of toDocs(act(S.emptyState(), add('ZZ1'), 10))) cloud.docs.set(id, JSON.stringify(data));
    const before = canonical([...cloud.docs]);
    const d = device(cloud, fresh());
    cloud.emit(false);
    await until(() => allNumbers(d.state)[0] === 'ZZ1');
    await tick(20);
    assert.equal(d.state.demo, false);
    assert.equal(canonical([...cloud.docs]), before);
    d.sync.stop();
  }
});

test('同步：兩台同時改，最後內容相同，而且會停下來', async () => {
  const cloud = fakeCloud();
  cloud.delay = 3;
  const start = act(S.emptyState(), add('ZZ1'), 10);
  const [a, b] = [device(cloud, start), device(cloud, start)];
  cloud.emit(false);
  a.do(add('ZZ2'), 20);
  b.do(add('ZZ3'), 21);
  await tick(5);
  a.do((s) => S.closeBatch(s, '2026-12-01'), 30);
  await until(() => allNumbers(a.state).length === 3 && canonical([...toDocs(a.state)]) === canonical([...toDocs(b.state)]));
  await settled(a, b);
  await tick(30);
  assert.deepEqual(allNumbers(a.state), ['ZZ1', 'ZZ2', 'ZZ3']);
  same(a.state, b.state);
  const writes = cloud.sets.length;
  await tick(60);
  assert.equal(cloud.sets.length, writes, '不能一直互相覆寫');
  a.sync.stop();
  b.sync.stop();
});

test('同步：一次只寫一份，每個批次一份文件', async () => {
  const cloud = fakeCloud();
  let s = act(S.emptyState(), add('ZZ1'), 10);
  s = act(s, (x) => S.closeBatch(x, '2026-12-01'), 11);
  s = act(s, add('ZZ2'), 12);
  const d = device(cloud, s);
  cloud.emit(false);
  await tick(5);
  d.do(add('ZZ3'), 20);
  await until(() => [...cloud.docs.values()].some((json) => json.includes('ZZ3')));
  await settled(d);
  assert.equal(cloud.maxWriting, 1);
  assert.equal(cloud.docs.size, 3);
  d.sync.stop();
});

test('同步：暫時失敗會重試；空間滿了就停下來並說明', async () => {
  const instant = { setTimeout: (f, ms) => setTimeout(f, Math.min(ms, 5)), clearTimeout };
  const cloud = fakeCloud();
  cloud.reject = 'unavailable';
  const d = device(cloud, act(S.emptyState(), add('ZZ1'), 10), { timers: instant });
  cloud.emit(false);
  await until(() => d.log.includes('retrying'));
  assert.equal(cloud.docs.size, 0);
  cloud.reject = null;
  await settled(d);
  cloud.reject = 'quota_exceeded';
  d.do(add('ZZ2'), 20);
  await until(() => d.log.at(-1) === 'failed:quota_exceeded');
  assert.equal(allNumbers(d.state).length, 2, '本機資料不受影響');
});

test('同步：太大的批次不上傳，其他照存', async () => {
  const cloud = fakeCloud();
  const big = Array.from({ length: 1500 }, (_, i) => rec({ number: `ZZ${i}`, summary: '很長的品名'.repeat(5) }));
  let s = act(S.emptyState(), (x) => S.addRecords(x, big), 10);
  s = act(act(s, (x) => S.closeBatch(x, '2026-12-01'), 11), add('ZZ9'), 12);
  const d = device(cloud, s);
  cloud.emit(false);
  await until(() => d.log.at(-1) === 'toobig');
  assert.equal(cloud.docs.size, 2);
  d.sync.stop();
});

test('同步：連雲端一起刪除，另一台的舊資料也會清掉', async () => {
  const cloud = fakeCloud();
  const [a, b] = [device(cloud, act(S.emptyState(), add('ZZ1'), 10)), device(cloud, S.emptyState())];
  cloud.emit(false);
  await until(() => allNumbers(b.state).length === 1);
  await settled(a, b);
  await a.sync.eraseCloud(100);
  await until(() => allNumbers(b.state).length === 0);
  await settled(b);
  assert.ok(![...cloud.docs.values()].some((json) => json.includes('ZZ1')), '雲端不能留下號碼');
  b.sync.stop();
});

test('同步：訂閱被撤銷時停下來，不再寫', async () => {
  const cloud = fakeCloud();
  const d = device(cloud, S.emptyState());
  cloud.emit(false);
  for (const l of cloud.listeners) l.error({ code: 'revoked' });
  await tick(5);
  assert.equal(d.log.at(-1), 'failed:revoked');
  assert.equal(cloud.listeners.size, 0);
  d.do(add('ZZ1'), 20);
  await tick(20);
  assert.equal(cloud.sets.length, 0);
});
