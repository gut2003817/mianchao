// 進入點：保管狀態，把輸入、畫面、存檔和雲端接起來。
import { recordFromQr, pairInOrder, emptyRecord } from '../core/record.js';
import { checkRecords, QR_LIMITS_NOTICE } from '../core/rules.js';
import { toCsv, toTsv } from '../core/export.js';
import { budgetUsage } from '../core/budget.js';
import { toXlsx } from '../core/handover.js';
import { KINDS } from '../core/kinds.js';
import { createHistory, commit, undo, redo } from '../core/history.js';
import { canonical, mergeStates, restamp } from '../core/merge.js';
import { createSync, toDocs } from '../core/sync.js';
import {
  addRecords, batchName, changeBatch, closeBatch, currentBatch, currentProject, emptyState, ensureWorkspace, hasUserData, newId,
  openNewBatch, pastRecords, reopenBatch, reviveState, selectBatch, selectProject, settingsOf, visibleBatches, visibleProjects,
} from '../core/state.js';
import { getEngine, fileToImageData } from './engine.js';
import { scanImage } from './scan.js';
import { KEY, attempt, load, save, setSyncEnabled, syncEnabled, wipe } from './store.js';
import { makeDemo } from './demo.js';
import { privateCollection, saveFile } from './platform.js';
import { createBatchView } from './view-batch.js';
import { createBudgetView, renderMeters } from './view-budget.js';
import { createHistoryView } from './view-history.js';
import { createPrintView } from './view-print.js';
import samplePhoto from './sample-photo.jpg';
import { h, copyText, pressTwice } from './dom.js';

const $ = (id) => document.getElementById(id);

let history = createHistory(attempt(() => load(), null) ?? makeDemo());
let view = 'batch';
let saved = 'saved';
let ctx = null;
// 每次清除加一。清除前就開始讀的照片，讀完後不能再把資料放回來。
let session = 0;

/** 使用者那邊的今天。不用 toISOString，那是格林威治時間，台灣早上八點前會差一天。 */
function today() {
  const d = new Date();
  return [d.getFullYear(), d.getMonth() + 1, d.getDate()].map((n) => String(n).padStart(2, '0')).join('-');
}

// ---------- 狀態更新 ----------

function setPresent(state) {
  history = { ...history, present: state };
}

function persist() {
  const result = attempt(() => save(history.present), { status: 'blocked', state: history.present });
  saved = result.status;
  if (result.state !== history.present) adopt(result.state, { store: false });
  scheduleRender();
}

/** 使用者的修改：蓋時間、記成一步復原、存檔、排隊上傳。 */
function update(next) {
  const before = history.present;
  if (next === before) {
    scheduleRender();
    return;
  }
  if (before.demo && !next.demo) {
    // 離開範例。範例不是真的資料，不能留下「已刪除」記號，也不能復原回去。
    history = createHistory(restamp({ ...emptyState(), batches: [] }, next, Date.now()));
  } else {
    history = commit(history, restamp(before, next, Date.now()));
  }
  persist();
  sync?.changed();
}

/** 只是換地方看，不算修改。 */
function look(state) {
  setPresent(state);
  persist();
}

/** 別的分頁或雲端來的內容。已經是合併好的，直接換上。 */
function adopt(state, { store = true } = {}) {
  // 本機還是空的時候，直接跳到最近用過的那一批。
  const hadData = hasUserData(history.present);
  let next = ensureWorkspace(state);
  if (!hadData) {
    const latest = visibleBatches(next).filter((b) => b.status === 'open').reduce((a, b) => (!a || b.updatedAt > a.updatedAt ? b : a), null);
    if (latest) next = selectBatch(next, latest);
  }
  // 舊的復原步驟不知道別台改了什麼，按下去會把別台的修改還原掉，所以清掉。
  history = createHistory(next);
  if (store) persist();
  else scheduleRender();
}

function step(move) {
  const before = history.present;
  history = move(history);
  if (history.present !== before) setPresent(restamp(before, history.present, Date.now()));
  persist();
  sync?.changed();
}

// 使用者改完欄位直接去按按鈕時，瀏覽器的順序是「欄位 change → 按鈕 click」。
// 如果 change 當下就重畫，按鈕會在 click 之前被換掉，那一下就白按了。所以等手放開再畫。
let pointerDown = false;
let renderPending = false;
// 欄位打到一半時（照片剛好讀完、雲端剛好更新）重畫，會把還沒送出的字洗掉。所以也等離開欄位再畫。
let typing = false;
function scheduleRender() {
  renderPending = true;
  setTimeout(flushRender, 0);
}
function flushRender() {
  if (!renderPending || pointerDown || typing) return;
  renderPending = false;
  render();
}
addEventListener('input', (e) => { if (e.target.matches?.('input[data-edit]')) typing = true; }, true);
for (const type of ['change', 'focusout']) {
  addEventListener(type, () => { typing = false; setTimeout(flushRender, 0); }, true);
}
addEventListener('pointerdown', () => { pointerDown = true; }, true);
for (const type of ['pointerup', 'pointercancel', 'dragend']) {
  addEventListener(type, () => { pointerDown = false; setTimeout(flushRender, 0); }, true);
}

function say(message) {
  $('status').textContent = message;
}

const app = {
  state: () => history.present,
  update,
  look,
  say,
  today,
  redraw: scheduleRender,
  show,
  canUndo: () => history.past.length > 0,
  undo: () => { step(undo); say('已復原上一步'); },
  saveFile: async (label, extension, content, type) => {
    // 檔名不能有這些字，Windows 會拒收。
    const name = `${label}_${ctx.project.name}_${ctx.name}`.replace(/[\\/:*?"<>|\u0000-\u001f]/g, ' ').slice(0, 80).trim();
    say(await saveFile(`${name}.${extension}`, content, type));
  },
};
const views = {
  batch: createBatchView(app),
  budget: createBudgetView(app, $('view-budget')),
  history: createHistoryView(app, $('view-history')),
  print: createPrintView(app),
};

function show(name) {
  view = name;
  scheduleRender();
}

// ---------- 輸入 ----------

async function addPhotos(files, { sample = false } = {}) {
  const images = [...files];
  if (!images.length) return;
  const records = [];
  const failures = [];
  const startedIn = session;
  const { read } = await getEngine();
  for (const [index, file] of images.entries()) {
    if (startedIn !== session) return;
    say(`正在讀第 ${index + 1} 張照片，共 ${images.length} 張`);
    // 讓畫面有機會更新，不然一次丟很多張會像當掉。
    await new Promise((resolve) => { setTimeout(resolve, 0); });
    let image;
    try {
      image = await fileToImageData(file);
    } catch {
      failures.push(`${file.name}：瀏覽器打不開這個檔案。可能是檔案壞了、圖太大，或是 HEIC，請轉成 JPG 再試`);
      continue;
    }
    try {
      const { pairs, orphanRights, others } = await scanImage(image, read);
      for (const pair of pairs) {
        const { record, issues } = recordFromQr(pair, file.name);
        if (record) records.push(record);
        else failures.push(`${file.name}：${issues.map((i) => i.message).join('；')}`);
      }
      if (orphanRights) failures.push(`${file.name}：有 ${orphanRights} 個右側 QR 找不到對應的左側 QR，請重拍`);
      if (!pairs.length && !orphanRights) {
        failures.push(`${file.name}：${others ? '有 QR，但不是電子發票證明聯' : '找不到發票的 QR，請靠近一點、對焦後重拍，或自己填'}`);
      }
    } catch {
      failures.push(`${file.name}：讀取時出錯，請換一張照片`);
    }
  }
  if (startedIn === session) finishAdding(records, failures, sample);
}

function addPastedText(text) {
  const entries = text
    .split(/\r?\n/)
    .map((data, i) => ({ data, label: `第 ${i + 1} 行` }))
    .filter(({ data }) => data.trim());
  if (!entries.length) {
    say('還沒貼上內容');
    return false;
  }
  const { pairs, problems } = pairInOrder(entries);
  const records = [];
  const failures = [...problems];
  for (const { left, right, label } of pairs) {
    const { record, issues } = recordFromQr({ left, right }, '貼上文字');
    if (record) records.push(record);
    else failures.push(`${label}：${issues.map((i) => i.message).join('；')}`);
  }
  finishAdding(records, failures);
  return records.length > 0;
}

function finishAdding(records, failures, keepDemo = false) {
  if (records.length) {
    update(addRecords(app.state(), records, { keepDemo }));
    show('batch');
  }
  say(records.length ? `加入 ${records.length} 張發票${failures.length ? `，另外有 ${failures.length} 件沒讀成功` : ''}` : '沒有加入任何發票');
  $('failures').hidden = !failures.length;
  const shown = failures.slice(0, 100);
  if (failures.length > shown.length) shown.push(`還有 ${failures.length - shown.length} 件沒有列出來`);
  $('failure-list').replaceChildren(...shown.map((f) => h('li', {}, f)));
}

function addByHand(kind) {
  const id = newId();
  update(addRecords(app.state(), [{ ...emptyRecord(), kind, id }]));
  views.batch.open(id);
  say(`加了一張空白的${KINDS[kind].label}，填完會自動存`);
  const index = currentBatch(app.state()).records.length - 1;
  setTimeout(() => $(`f-${index}-${KINDS[kind].fields[0]}`)?.focus(), 30);
}

// ---------- 畫面 ----------

const SAVED_TEXT = {
  saved: '清單存在這台裝置的瀏覽器。清掉瀏覽器資料，這一份就會不見。',
  full: '清單太大，瀏覽器存不下。這次的修改沒有存到，請先匯出或下載備份。',
  blocked: '這個環境不能存檔，關掉分頁清單就會消失。請記得匯出或下載備份。',
};
const CLOUD_TEXT = {
  none: '這裡沒有雲端同步。要換電腦用，請下載備份檔，到另一台讀回來。',
  off: '雲端同步關著。之後的修改只留在這台，之前上傳的還在雲端。',
  connecting: '正在連你的 Claude 私人雲端。這段時間的修改先存在這台。',
  slow: '雲端還沒回應。照常用就好，修改先存在這台，連上後會自動合併。',
  saving: '正在存到你的 Claude 私人雲端。',
  saved: '也存在你的 Claude 私人雲端，換裝置打開會自動合併。別人打開這個頁面看不到你的資料。',
  retrying: '剛剛沒存進雲端，等一下會自動再試。修改已經先存在這台。',
  toobig: '有一批太大，超過雲端一份文件的上限，那一批只存在這台。請把它拆成兩批。',
  failed: '雲端現在不能用，修改只存在這台。重新整理頁面會再連一次。',
  quota: '雲端空間滿了，新的修改只存在這台。',
};
const IN_CLOUD = new Set(['saving', 'saved', 'retrying', 'toobig']);

function renderStorage(state) {
  const demoNote = '範例不會存起來。';
  $('saved').textContent = state.demo ? demoNote : SAVED_TEXT[saved];
  $('cloud').textContent = CLOUD_TEXT[cloud];
  const available = cloud !== 'none';
  $('sync-toggle').hidden = !available;
  $('sync-toggle').textContent = cloud === 'off' ? '開啟雲端同步' : '關閉雲端同步';
  $('clear-cloud').hidden = !IN_CLOUD.has(cloud);
  $('backup').disabled = !hasUserData(state);
  $('privacy').textContent = `照片不存也不上傳。清單${IN_CLOUD.has(cloud) ? '會同步到你的 Claude 私人雲端' : cloud === 'connecting' || cloud === 'slow' ? '先存在這個瀏覽器，正在連雲端' : '只存在這個瀏覽器'}。`;
}

function renderPickers(state, project, batch) {
  const option = (value, label, selected) => h('option', { value, selected }, label);
  $('pick-project').replaceChildren(...visibleProjects(state).map((p) => option(p.id, p.name, p.id === project.id)));
  $('pick-batch').replaceChildren(...visibleBatches(state, project.id).reverse().map((b) => option(b.id, `${batchName(b)}${b.status === 'closed' ? '（已結）' : ''}`, b.id === batch.id)));
  for (const tab of $('tabs').children) {
    const active = tab.dataset.view === view;
    if (active) tab.setAttribute('aria-current', 'page');
    else tab.removeAttribute('aria-current');
  }
  for (const name of Object.keys(views)) $(`view-${name}`).hidden = name !== view;
}

function renderBatchHead(batch, locked) {
  $('batch-name').value = batch.name;
  $('batch-name').placeholder = '空白的話，結批時自動取名';
  $('drop').hidden = locked;
  $('batch-actions').replaceChildren(...(locked
    ? [h('span', { class: 'tag' }, `${batch.closedOn} 結`),
      h('button', { id: 'reopen', onclick: () => { update(reopenBatch(app.state(), batch.id)); say('重開了，改完記得再結一次'); } }, '重開'),
      h('button', { id: 'new-batch', class: 'main', onclick: startNewBatch }, '開新的一批')]
    : [h('button', { id: 'close-batch', disabled: !batch.records.length, onclick: finishBatch }, '結成一批')]));
}

function finishBatch() {
  const errors = ctx.checked.filter((issues) => issues.some((i) => i.level === 'error')).length;
  update(closeBatch(app.state(), today()));
  say(`「${batchName(currentBatch(app.state()))}」結好了，之後的單據都會和它比對重複。${errors ? `裡面還有 ${errors} 張標著「要處理」。` : ''}`);
}

function startNewBatch() {
  // 已經有空的進行中批次就用它，不要越開越多。
  const spare = visibleBatches(app.state(), currentProject(app.state()).id).find((b) => b.status === 'open' && !b.records.length);
  if (spare) look(selectBatch(app.state(), spare));
  else update(openNewBatch(app.state()));
  say('新的一批，開始吧');
}

function render() {
  const state = app.state();
  const focusId = document.activeElement?.id;
  const project = currentProject(state);
  const batch = currentBatch(state);
  const locked = batch.status === 'closed';
  const { records } = batch;
  const checked = checkRecords(records, settingsOf(project), pastRecords(state, batch.id));
  ctx = { state, project, batch, records, checked, locked, name: batchName(batch) };

  $('demo').hidden = !state.demo;
  renderPickers(state, project, batch);
  renderStorage(state);
  if (view === 'batch') {
    renderBatchHead(batch, locked);
    renderMeters($('meters'), budgetUsage(project, visibleBatches(state, project.id), batch.id));
    $('undo').disabled = !history.past.length;
    $('redo').disabled = !history.future.length;
    for (const id of ['to-print', 'xlsx', 'copy', 'copy-csv', 'download']) $(id).disabled = !records.length;
  }
  views[view].render(ctx);
  if (focusId && document.activeElement?.id !== focusId) $(focusId)?.focus({ preventScroll: true });
}

// ---------- 事件 ----------

$('tabs').addEventListener('click', (e) => {
  const tab = e.target.closest('button');
  if (tab) show(tab.dataset.view);
});
$('to-print').addEventListener('click', () => { show('print'); scrollTo(0, 0); });
$('pick-project').addEventListener('change', (e) => look(selectProject(app.state(), e.target.value)));
$('pick-batch').addEventListener('change', (e) => {
  const state = app.state();
  look(selectBatch(state, visibleBatches(state).find((b) => b.id === e.target.value)));
});
$('batch-name').addEventListener('change', (e) => update(changeBatch(app.state(), ctx.batch.id, { name: e.target.value.trim() })));
$('kinds').append(...Object.entries(KINDS).map(([kind, { label }]) =>
  h('button', { id: kind === 'invoice' ? 'manual' : `manual-${kind}`, onclick: () => addByHand(kind) }, label)));

for (const id of ['photos', 'camera']) {
  $(id).addEventListener('change', async (e) => {
    const files = [...e.target.files];
    e.target.value = ''; // 清掉才能重選同一個檔案
    await addPhotos(files);
  });
}
$('try-photo').addEventListener('click', () =>
  addPhotos([new File([samplePhoto], '測試樣張.jpg', { type: 'image/jpeg' })], { sample: true }));

const drop = $('drop');
addEventListener('dragover', (e) => { e.preventDefault(); drop.classList.add('over'); });
addEventListener('dragleave', (e) => { if (!e.relatedTarget) drop.classList.remove('over'); });
addEventListener('drop', (e) => {
  e.preventDefault();
  drop.classList.remove('over');
  addPhotos(e.dataTransfer.files);
});

const isTyping = (el) => /^(INPUT|TEXTAREA|SELECT)$/.test(el?.tagName ?? '');
addEventListener('paste', (e) => {
  if (e.clipboardData.files.length) {
    e.preventDefault();
    addPhotos(e.clipboardData.files);
  } else if (!isTyping(e.target)) {
    addPastedText(e.clipboardData.getData('text'));
  }
});
addEventListener('keydown', (e) => {
  if (!(e.ctrlKey || e.metaKey) || e.key.toLowerCase() !== 'z' || isTyping(e.target)) return;
  e.preventDefault();
  $(e.shiftKey ? 'redo' : 'undo').click();
});

$('paste-open').addEventListener('click', () => {
  const panel = $('paste-panel');
  panel.hidden = !panel.hidden;
  $('paste-open').setAttribute('aria-expanded', String(!panel.hidden));
  if (!panel.hidden) $('paste-text').focus();
});
$('paste-add').addEventListener('click', () => {
  if (addPastedText($('paste-text').value)) $('paste-text').value = '';
});

$('undo').addEventListener('click', app.undo);
$('redo').addEventListener('click', () => { step(redo); say('已重做'); });

async function copy(text, done) {
  if (await copyText(text)) {
    say(done);
    $('manual-copy').hidden = true;
    return;
  }
  say('瀏覽器不讓網頁複製，請從下面的框自己複製');
  $('manual-copy').hidden = false;
  $('manual-copy').value = text;
  $('manual-copy').select();
}
$('copy').addEventListener('click', () => copy(toTsv(ctx.records, ctx.checked), '已複製，到 Google 試算表點一格貼上'));
$('copy-csv').addEventListener('click', () => copy(toCsv(ctx.records, ctx.checked), '已複製 CSV 文字'));
$('download').addEventListener('click', () => app.saveFile('單據清單', 'csv', toCsv(ctx.records, ctx.checked), 'text/csv'));
$('xlsx').addEventListener('click', () => app.saveFile('報帳清單', 'xlsx',
  toXlsx({ project: ctx.project, name: ctx.name, records: ctx.records, issues: ctx.checked, printedOn: today() }),
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'));

// ---------- 備份與清除 ----------

$('backup').addEventListener('click', async () =>
  say(await saveFile(`免抄備份_${today()}.json`, JSON.stringify(app.state()), 'application/json')));
$('restore').addEventListener('change', async (e) => {
  const [file] = e.target.files;
  e.target.value = '';
  if (!file) return;
  let backup = null;
  try {
    backup = reviveState(JSON.parse(await file.text()));
  } catch {
    // 不是 JSON，下面會說明
  }
  if (!backup) {
    say('這不是免抄的備份檔，沒有動到你的資料');
    return;
  }
  const now = app.state().demo ? emptyState() : app.state();
  adopt(mergeStates(now, backup));
  sync?.changed();
  say('備份併進來了。同一張單據以比較新的為準');
});

function resetTo(state) {
  // 連復原紀錄一起丟掉，否則在共用電腦上按復原又會跑回來。
  session += 1;
  typing = false;
  history = createHistory(state);
  $('failures').hidden = true;
  $('failure-list').replaceChildren();
  $('paste-text').value = '';
  $('manual-copy').value = '';
  $('manual-copy').hidden = true;
  saved = attempt(() => { wipe(); return 'saved'; }, 'blocked');
  view = 'batch';
  render();
}

pressTwice($('clear'), '再按一次，清掉這台的資料', () => {
  const hadCloud = cloud !== 'none' && cloud !== 'off';
  if (hadCloud) stopSync('off'); // 不關同步的話，清完馬上又會從雲端抓回來
  resetTo(emptyState());
  say(hadCloud ? '這台的資料和復原紀錄清掉了，雲端同步也關了。雲端那份還在' : '清單、設定和復原紀錄都清掉了');
});
pressTwice($('clear-cloud'), '再按一次，全部刪除救不回來', async () => {
  const running = sync;
  // 這台時鐘可能比別台慢，所以取看過的最大時間，才蓋得住所有舊資料。
  const state = app.state();
  const stamps = [...state.projects, ...state.batches, ...state.batches.flatMap((b) => b.records), ...state.memory].map((x) => x.updatedAt);
  const clearedAt = stamps.reduce((a, b) => Math.max(a, b), Date.now());
  say('正在刪除雲端的資料');
  try {
    await running.eraseCloud(clearedAt);
  } catch {
    say('雲端沒有刪成功，資料都還在。請等一下再試');
    startSync();
    return;
  }
  resetTo(ensureWorkspace({ ...emptyState(), clearedAt, projects: [], batches: [] }));
  persist();
  say('雲端和這台都刪掉了。其他裝置下次連上時也會清掉');
  startSync();
});

// ---------- 雲端與其他分頁 ----------

let sync = null;
let cloud = 'none';
let collection = null;

function startSync() {
  if (!collection) return;
  sync = createSync({
    collection,
    getState: app.state,
    adopt,
    onStatus: (status, code) => {
      cloud = status === 'failed' && code === 'quota_exceeded' ? 'quota' : status;
      renderStorage(app.state());
    },
  });
}
function stopSync(status) {
  sync?.stop();
  sync = null;
  cloud = status;
  if (status === 'off') attempt(() => setSyncEnabled(false));
}
$('sync-toggle').addEventListener('click', () => {
  if (cloud === 'off') {
    attempt(() => setSyncEnabled(true));
    startSync();
    say('雲端同步打開了，兩邊的資料會合併');
  } else {
    stopSync('off');
    say('雲端同步關了。之前上傳的還在雲端，要刪請先開啟再按「連雲端一起刪除」');
  }
  renderStorage(app.state());
});

addEventListener('storage', (e) => {
  if (e.key !== KEY && e.key !== null) return;
  if (!e.newValue) {
    if (!app.state().demo) resetTo(emptyState());
    return;
  }
  const other = attempt(() => load(), null);
  if (!other) return;
  const mine = app.state();
  const merged = mine.demo ? other : mergeStates(mine, other);
  if (mine.demo || canonical([...toDocs(merged)]) !== canonical([...toDocs(mine)])) adopt(merged);
});

$('limits').textContent = QR_LIMITS_NOTICE;
// 舊版清單搬進來後馬上存成新格式。
persist();
render();
// 不等雲端。可能一分多鐘才有答案，也可能沒有。
privateCollection().then((found) => {
  collection = found;
  if (!found) return;
  if (attempt(() => syncEnabled(), true)) startSync();
  else cloud = 'off';
  renderStorage(app.state());
});
