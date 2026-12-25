// 「歷次」：所有批次，以及「這張報過沒」的搜尋。
import { batchName, pastRecords, removeBatch, reopenBatch, selectBatch, visibleBatches, visibleProjects } from '../core/state.js';
import { totals } from '../core/export.js';
import { describe, kindOf, KINDS, sourceText } from '../core/kinds.js';
import { formatMoney } from '../core/money.js';
import { h, pressTwice } from './dom.js';

const MAX_RESULTS = 50;

export function createHistoryView(app, root) {
  const search = h('input', { id: 'search', type: 'search', autocomplete: 'off', placeholder: '號碼、店名、品名或金額', oninput: () => showResults() });
  const results = h('div', { id: 'results', 'aria-live': 'polite' });
  const list = h('ul', { class: 'batches' });
  root.append(
    h('section', { class: 'search' }, h('label', { for: 'search' }, h('h2', {}, '這張報過沒')), search, results),
    h('section', {}, h('h2', {}, '所有批次'), list),
  );

  function showResults() {
    const word = search.value.trim().toLowerCase().replace(/,/g, '');
    if (!word) {
      results.replaceChildren();
      return;
    }
    const hits = pastRecords(app.state(), null).filter(({ record: r }) =>
      [r.number, r.summary, r.purpose, r.total, sourceText(r), ...r.items.map((i) => i.name)].some((v) => String(v ?? '').toLowerCase().includes(word)));
    results.replaceChildren(
      h('p', { class: 'soft' }, hits.length ? `找到 ${hits.length} 張${hits.length > MAX_RESULTS ? `，先列 ${MAX_RESULTS} 張` : ''}` : '沒找到，這裡沒有報過的紀錄'),
      h('ul', { class: 'hits' }, hits.slice(0, MAX_RESULTS).map(({ record: r, position, batch, project }) => h('li', {},
        h('b', {}, r.number || KINDS[kindOf(r)].label), h('span', {}, `${r.date || '沒有日期'}，${describe(r) || '沒有摘要'}`),
        h('span', { class: 'amount' }, r.total === null ? '未填' : formatMoney(r.total)),
        h('small', {}, `${project}，${batch}，第 ${position} 張`)))));
  }

  return {
    render({ state, batch: current }) {
      const names = new Map(visibleProjects(state).map((p) => [p.id, p.name]));
      const batches = visibleBatches(state).reverse();
      list.replaceChildren(...batches.map((b) => {
        const sum = totals(b.records);
        const closed = b.status === 'closed';
        return h('li', { 'data-id': b.id },
          h('div', { class: 'batch-title' }, h('b', {}, batchName(b)), h('span', { class: `tag ${closed ? '' : 'live'}` }, closed ? `${b.closedOn} 結` : '還沒結')),
          h('p', { class: 'soft' }, `${names.get(b.projectId)}，${b.records.length} 張${b.id === current.id ? '，正在看這一批' : ''}`),
          h('b', { class: 'amount' }, formatMoney(sum.total)),
          h('div', { class: 'actions' },
            h('button', { onclick: () => { app.look(selectBatch(app.state(), b)); app.show('batch'); } }, closed ? '看內容' : '繼續'),
            closed && h('button', { class: 'quiet', onclick: () => { app.update(reopenBatch(app.state(), b.id)); app.show('batch'); app.say(`「${batchName(b)}」重開了，改完記得再結一次`); } }, '重開'),
            pressTwice(h('button', { class: 'danger bare' }, '刪除'), '再按一次刪除', () => {
              app.update(removeBatch(app.state(), b.id));
              app.say(`「${batchName(b)}」刪掉了。到「這一批」可以按復原`);
            })));
      }));
      showResults();
    },
  };
}
