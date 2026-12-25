// 「這一批」：單據清單、合計和剩餘預算。
import { editRecord } from '../core/record.js';
import { worstLevel } from '../core/rules.js';
import { totals } from '../core/export.js';
import { invoicePeriod } from '../core/date.js';
import { FIELDS, KINDS, describe, fieldLabel, kindOf, sourceText } from '../core/kinds.js';
import { suggest } from '../core/suggest.js';
import { categoriesOf, changeRecord, removeRecord } from '../core/state.js';
import { formatMoney } from '../core/money.js';
import { h, parseAmount } from './dom.js';

const $ = (id) => document.getElementById(id);
const LEVEL_TEXT = { ok: '沒發現問題', warn: '請確認', error: '要處理' };
// 一次只畫一頁。上萬列全部畫出來，瀏覽器會停住很久。
const PAGE_SIZE = 200;

const cleaners = {
  // 發票號碼常寫成 AB-12345678。收據和國外單據的橫線是號碼的一部分，不能拿掉。
  number: (v, kind) => (kind === 'invoice' ? v.normalize('NFKC').toUpperCase().replace(/[\s-]/g, '') : v.trim()),
  buyer: (v) => v.normalize('NFKC').replace(/\s/g, ''),
  seller: (v) => v.normalize('NFKC').replace(/\s/g, ''),
  currency: (v) => v.trim().toUpperCase(),
};
const LEARNED = new Set(['category', 'purpose']);

export function createBatchView(app) {
  let page = 0;
  let openId = null;

  function edit(ctx, record, field, input) {
    let value = cleaners[field]?.(input.value, kindOf(record)) ?? input.value;
    if (FIELDS[field]?.amount) {
      const amount = parseAmount(input.value);
      if (!amount.ok) {
        app.say(`「${input.value}」不是金額，已改回原本的數字`);
        input.value = record[field] ?? '';
        return;
      }
      value = amount.value;
    }
    // 用 id 找，不用第幾列。雲端資料進來後列的順序可能已經變了。
    app.update(changeRecord(app.state(), ctx.batch.id, record.id, (r) => editRecord(r, field, value), { learn: LEARNED.has(field) && value !== '' }));
  }

  function fieldBox(ctx, record, index, name, extra = {}) {
    const spec = FIELDS[name] ?? {};
    const id = `f-${index}-${name}`;
    return h('div', { class: `field ${extra.wide ? 'wide' : ''}` },
      h('label', { for: id }, extra.label ?? fieldLabel(kindOf(record), name)),
      h('input', {
        id, 'data-edit': true, type: spec.type ?? 'text', inputmode: spec.amount ? 'decimal' : spec.inputmode,
        placeholder: spec.placeholder, autocomplete: 'off', disabled: ctx.locked, value: record[name] ?? '',
        'aria-invalid': ctx.checked[index].some((i) => i.field === name && i.level === 'error') ? 'true' : null,
        onchange: (e) => edit(ctx, record, name, e.target),
      }));
  }

  function categorySelect(ctx, record, index) {
    const categories = categoriesOf(ctx.project);
    // 科目被刪掉時，已分類的單據仍保留原本的科目，不要默默變成空白。
    const options = record.category && !categories.includes(record.category) ? [...categories, record.category] : categories;
    return h('select', {
      id: `f-${index}-category`, disabled: ctx.locked, 'aria-label': `第 ${index + 1} 張的經費科目`,
      onchange: (e) => edit(ctx, record, 'category', e.target),
    }, h('option', { value: '' }, '未分類'),
    options.map((c) => h('option', { value: c, selected: c === record.category }, c)));
  }

  function itemTable(record) {
    if (!record.items.length) return null;
    return h('div', { class: 'items' }, h('table', {},
      h('caption', {}, 'QR 裡的品項'),
      h('thead', {}, h('tr', {}, h('th', { scope: 'col' }, '品名'), h('th', { scope: 'col' }, '數量'), h('th', { scope: 'col' }, '單價'))),
      h('tbody', {}, record.items.map((i) => h('tr', {}, h('td', {}, i.name || '沒有品名'), h('td', {}, String(i.qty)), h('td', {}, String(i.price)))))));
  }

  const applySuggestion = (state, ctx, record, idea) =>
    changeRecord(state, ctx.batch.id, record.id, (r) => ({ ...r, category: r.category || idea.category, purpose: r.purpose || idea.purpose }), { learn: true });

  function suggestionLine(ctx, record, index) {
    const idea = ctx.ideas[index];
    if (!idea) return null;
    const parts = [idea.category && `科目「${idea.category}」`, idea.purpose && `用途「${idea.purpose}」`].filter(Boolean).join('，');
    return h('div', { class: 'idea' },
      h('span', {}, `建議${parts}`, h('small', {}, idea.why)),
      h('button', { id: `idea-${index}`, class: 'quiet', onclick: () => app.update(applySuggestion(app.state(), ctx, record, idea)) }, '套用'));
  }

  function editPanel(ctx, record, index) {
    const kind = kindOf(record);
    return h('div', { class: 'edit panel', id: `edit-${index}` },
      h('div', { class: 'field wide' },
        h('label', { for: `f-${index}-kind` }, '單據類型'),
        h('select', { id: `f-${index}-kind`, disabled: ctx.locked, onchange: (e) => edit(ctx, record, 'kind', e.target) },
          Object.entries(KINDS).map(([value, { label }]) => h('option', { value, selected: value === kind }, label)))),
      KINDS[kind].fields.map((name) => fieldBox(ctx, record, index, name)),
      fieldBox(ctx, record, index, 'summary', { wide: true, label: '摘要，買了什麼' }),
      fieldBox(ctx, record, index, 'purpose', { wide: true, label: '用途，為什麼買' }),
      fieldBox(ctx, record, index, 'note', { wide: true, label: '備註' }),
      itemTable(record),
      h('div', { class: 'foot' },
        h('span', { class: 'soft' }, `來源：${record.source || '手動輸入'}`),
        !ctx.locked && h('button', {
          id: `delete-${index}`, class: 'danger',
          onclick: () => {
            openId = null;
            app.update(removeRecord(app.state(), ctx.batch.id, record.id));
            app.say('已刪除，可以按復原');
          },
        }, '刪除這張')));
  }

  function row(ctx, record, index) {
    const issues = ctx.checked[index];
    const level = worstLevel(issues);
    const isOpen = openId === record.id;
    const kind = kindOf(record);
    return h('li', { class: 'row', 'data-level': level },
      h('div', { class: 'line' },
        h('span', { class: 'index' }, String(index + 1)),
        h('div', { class: 'who' },
          h('b', {}, kind === 'invoice' ? record.number || '沒有號碼' : KINDS[kind].label),
          h('span', {}, record.date || '沒有日期'),
          h('span', {}, kind === 'invoice' ? invoicePeriod(record.date) : record.number)),
        h('div', { class: 'what' }, describe(record) || '還沒寫摘要',
          record.purpose ? h('small', {}, record.purpose) : record.summary && kind !== 'invoice' && h('small', {}, sourceText(record))),
        categorySelect(ctx, record, index),
        h('b', { class: 'amount' }, record.total === null ? '未填' : formatMoney(record.total)),
        h('button', {
          id: `toggle-${index}`, class: 'quiet', 'aria-expanded': String(isOpen), 'aria-controls': `edit-${index}`,
          'aria-label': `${isOpen ? '收起' : ctx.locked ? '查看' : '修改'}第 ${index + 1} 張`,
          onclick: () => { openId = isOpen ? null : record.id; app.redraw(); },
        }, isOpen ? '收起' : ctx.locked ? '查看' : '修改')),
      h('div', { class: 'verdict' },
        h('span', { class: 'mark' }, LEVEL_TEXT[level]),
        issues.length ? h('ul', {}, issues.map((i) => h('li', {}, i.message))) : null),
      suggestionLine(ctx, record, index),
      isOpen && editPanel(ctx, record, index));
  }

  function renderSlip({ records, checked }) {
    const sum = totals(records);
    const pending = checked.filter((issues) => worstLevel(issues) !== 'ok').length;
    $('total').textContent = formatMoney(sum.total);
    $('slip-lines').replaceChildren(
      ...sum.byCategory.map(([name, amount]) => h('div', {}, h('dt', {}, name), h('dd', {}, formatMoney(amount)))),
    );
    $('slip-note').textContent = sum.missing ? `有 ${sum.missing} 張沒填金額，沒算進去` : `共 ${records.length} 張單據`;
    const stamp = $('stamp');
    stamp.hidden = !records.length;
    stamp.dataset.level = pending ? 'wait' : 'ok';
    stamp.replaceChildren(...(pending ? [h('span', {}, '先看'), h('span', {}, `${pending} 張`)] : [h('span', {}, '沒有'), h('span', {}, '提醒')]));
  }

  $('page-prev').addEventListener('click', () => turn(-1));
  $('page-next').addEventListener('click', () => turn(1));
  function turn(step) {
    page += step;
    openId = null;
    app.redraw();
    $('list').scrollIntoView();
  }

  let latest = null;
  $('apply-all').addEventListener('click', () => {
    const ctx = latest;
    let state = app.state();
    ctx.records.forEach((record, i) => { if (ctx.ideas[i]) state = applySuggestion(state, ctx, record, ctx.ideas[i]); });
    app.update(state);
    app.say('建議都填進去了，請看過一遍。不對的直接改，下次會記得');
  });

  return {
    open: (id) => { openId = id; },
    render(base) {
      const { records, project, state, locked } = base;
      const categories = categoriesOf(project);
      const memory = state.memory.filter((m) => !m.deleted);
      const ideas = records.map((r) => (locked ? null : suggest(r, categories, memory)));
      const ctx = { ...base, ideas };
      latest = ctx;

      const pages = Math.max(1, Math.ceil(records.length / PAGE_SIZE));
      const openIndex = openId === null ? -1 : records.findIndex((r) => r.id === openId);
      if (openIndex < 0) openId = null;
      page = Math.min(openIndex < 0 ? page : Math.floor(openIndex / PAGE_SIZE), pages - 1);
      const first = page * PAGE_SIZE;
      $('list').replaceChildren(...records.slice(first, first + PAGE_SIZE).map((r, i) => row(ctx, r, first + i)));
      $('pager').hidden = pages === 1;
      $('page-text').textContent = `第 ${page + 1} 頁，共 ${pages} 頁`;
      $('page-prev').disabled = page === 0;
      $('page-next').disabled = page === pages - 1;
      $('empty').hidden = records.length > 0;
      const count = ideas.filter(Boolean).length;
      $('apply-all').hidden = count < 2;
      $('apply-all').textContent = `套用全部 ${count} 個建議`;
      renderSlip(ctx);
      return ctx;
    },
  };
}
