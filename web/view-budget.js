// 「計畫預算」：計畫資料、科目與核定金額。
import { budgetUsage, UNCATEGORIZED } from '../core/budget.js';
import { checkTaxId } from '../core/taxid.js';
import { formatMoney } from '../core/money.js';
import {
  addProject, canRemoveProject, categoriesOf, changeProject, forgetMemory, removeProject, renameCategory, visibleBatches, visibleProjects,
} from '../core/state.js';
import { h, parseAmount, pressTwice } from './dom.js';

export function meterText(row) {
  if (row.category === UNCATEGORIZED) return '還沒選科目';
  if (row.approved === null) return '沒填核定金額';
  if (row.level === 'over') return `超支 ${formatMoney(-row.left)}`;
  return `剩 ${formatMoney(row.left)}`;
}

/** 長條只表示用了幾成。超支時填滿並換顏色，另外一定有文字，不只靠顏色。 */
export function meter(row) {
  const percent = row.approved ? Math.max(0, Math.min(100, (row.used / row.approved) * 100)) : row.level === 'over' ? 100 : 0;
  return h('div', { class: 'meter', 'data-level': row.level, 'aria-hidden': 'true' }, h('i', { style: `width:${percent}%` }));
}

export const renderMeters = (target, usage) =>
  target.replaceChildren(...usage.rows.map((row) => h('div', { class: 'meter-row', 'data-level': row.level },
    h('div', {}, h('span', {}, row.category), h('b', {}, meterText(row))),
    row.approved !== null && meter(row),
    h('small', {}, `已用 ${formatMoney(row.used)}${row.current ? `，這批 ${formatMoney(row.current)}` : ''}`))));

export function createBudgetView(app, root) {
  const input = (id, label, value, onchange, props = {}) =>
    h('div', { class: `field ${props.wide ? 'wide' : ''}` }, h('label', { for: id }, label),
      h('input', { id, 'data-edit': true, autocomplete: 'off', value, onchange, type: props.type ?? 'text', inputmode: props.inputmode }));

  function amountInput(e, old, apply) {
    const amount = parseAmount(e.target.value);
    if (amount.ok && (amount.value === null || amount.value >= 0)) apply(amount.value);
    else {
      app.say(`「${e.target.value}」不是可以用的金額，已改回原本的數字`);
      e.target.value = old ?? '';
    }
  }

  return {
    render({ state, project, batch }) {
      const usage = budgetUsage(project, visibleBatches(state, project.id), batch.id);
      const set = (patch) => app.update(changeProject(app.state(), project.id, patch));
      // 連續改兩格時，第二格送出的當下畫面可能還沒重畫。所以每次都從最新的狀態拿科目表，
      // 用畫面上那份舊的，會把第一格剛改的金額蓋掉。
      const budgets = () => visibleProjects(app.state()).find((p) => p.id === project.id).budgets;
      const setBudget = (category, patch) => set({ budgets: budgets().map((b) => (b.category === category ? { ...b, ...patch } : b)) });
      const halfTyped = document.getElementById('cat-new')?.value ?? '';
      const taxId = project.buyer ? checkTaxId(project.buyer) : { ok: true };
      const badRange = project.from && project.to && project.from > project.to;

      const budgetRow = (row, i) => {
        const planned = project.budgets.some((b) => b.category === row.category);
        return h('li', { class: 'budget-row', 'data-level': row.level },
          planned
            ? h('input', {
              id: `cat-${i}`, 'data-edit': true, value: row.category, 'aria-label': `第 ${i + 1} 個科目的名稱`, autocomplete: 'off',
              onchange: (e) => {
                const name = e.target.value.trim();
                if (!name || (name !== row.category && categoriesOf(project).includes(name))) {
                  app.say(name ? `已經有「${name}」這個科目了` : '科目名稱不能空白');
                  e.target.value = row.category;
                  return;
                }
                app.update(renameCategory(app.state(), project.id, row.category, name));
              },
            })
            : h('span', { class: 'loose' }, row.category),
          planned
            ? h('input', {
              id: `cat-amount-${i}`, 'data-edit': true, inputmode: 'decimal', autocomplete: 'off', placeholder: '核定金額',
              'aria-label': `${row.category}的核定金額`, value: row.approved === null ? '' : formatMoney(row.approved),
              onchange: (e) => amountInput(e, row.approved, (amount) => setBudget(row.category, { amount })),
            })
            : h('span', { class: 'soft' }, '不在科目表裡'),
          h('div', { class: 'budget-now' },
            h('div', {}, h('span', {}, `已用 ${formatMoney(row.used)}`), h('b', {}, meterText(row))),
            row.approved !== null && meter(row)),
          planned && h('button', {
            id: `cat-del-${i}`, class: 'quiet', 'aria-label': `移除${row.category}`,
            onclick: () => {
              set({ budgets: budgets().filter((b) => b.category !== row.category) });
              app.say(row.used ? `「${row.category}」移除了，已經歸到它的單據不會變。可以按復原` : '已移除，可以按復原');
            },
          }, '移除'));
      };

      root.replaceChildren(h('div', { class: 'budget-layout' },
        h('section', { 'aria-label': '計畫資料' },
          h('h2', {}, '計畫資料'),
          h('div', { class: 'edit' },
            input('project-name', '計畫名稱', project.name, (e) => set({ name: e.target.value.trim() || '沒有名稱的計畫' }), { wide: true }),
            input('project-code', '計畫編號', project.code, (e) => set({ code: e.target.value.trim() })),
            input('set-buyer', '你們的統編', project.buyer, (e) => set({ buyer: e.target.value.normalize('NFKC').replace(/\s/g, '') }), { inputmode: 'numeric' }),
            input('set-from', '開始日', project.from, (e) => set({ from: e.target.value }), { type: 'date' }),
            input('set-to', '結束日', project.to, (e) => set({ to: e.target.value }), { type: 'date' }),
            input('set-max', '單張超過多少要提醒', project.maxAmount || '', (e) => amountInput(e, project.maxAmount, (n) => set({ maxAmount: n ?? 0 })), { inputmode: 'numeric' }),
            !taxId.ok && h('p', { class: 'warn-text wide' }, taxId.reason === 'checksum' ? '統編的檢查碼對不上，請再看一次' : taxId.message),
            badRange && h('p', { class: 'warn-text wide' }, '開始日比結束日晚，每張單據都會被標出來')),
          h('div', { class: 'actions' },
            h('button', {
              id: 'project-add',
              onclick: () => {
                app.update(addProject(app.state(), '新計畫'));
                setTimeout(() => document.getElementById('project-name')?.select(), 30);
              },
            }, '新增計畫'),
            canRemoveProject(state, project.id) && pressTwice(h('button', { id: 'project-del', class: 'danger' }, '刪除這個計畫'), '再按一次刪除', () => {
              app.update(removeProject(app.state(), project.id));
              app.say('計畫刪掉了，可以按復原');
            }))),
        h('section', { 'aria-label': '科目與預算' },
          h('div', { class: 'list-head flat' }, h('h2', {}, '科目與核定金額'),
            h('div', {}, h('button', { class: 'quiet', disabled: !app.canUndo(), onclick: () => app.undo() }, '復原'))),
          h('p', { class: 'budget-total' }, h('b', {}, formatMoney(usage.used)), usage.approved ? ` 已用，核定共 ${formatMoney(usage.approved)}` : ' 已用，還沒填核定金額'),
          h('ul', { class: 'budget-list' }, usage.rows.map(budgetRow)),
          h('div', { class: 'add-category' },
            h('input', { id: 'cat-new', 'aria-label': '新科目的名稱', placeholder: '新科目，例如 國外差旅費', 'data-edit': true, value: halfTyped, autocomplete: 'off', onkeydown: (e) => { if (e.key === 'Enter' && !e.isComposing) addCategory(); } }),
            h('button', { id: 'cat-add', onclick: () => addCategory() }, '加科目')),
          usage.missing > 0 && h('p', { class: 'warn-text' }, `有 ${usage.missing} 張單據沒填金額，沒算進來`),
          h('p', { class: 'soft' }, '預設科目只是例子，請改成你們主計單位用的名稱。這裡只幫你加減，不判斷經費能不能流用。'),
          h('p', { class: 'soft' }, '統編檢查碼依公開資料實作，未能對照官方原文，所以只提醒。'),
          state.memory.some((m) => !m.deleted) && h('div', { class: 'memory' },
            h('p', { class: 'soft' }, `記住了 ${state.memory.filter((m) => !m.deleted).length} 個科目和用途的習慣。`),
            h('button', { id: 'forget', class: 'quiet', onclick: () => { app.update(forgetMemory(app.state())); app.say('都忘掉了，可以按復原'); } }, '全部忘掉')))));

      function addCategory() {
        const box = document.getElementById('cat-new');
        const name = box.value.trim();
        if (!name) return;
        if (budgets().some((b) => b.category === name)) {
          app.say(`已經有「${name}」這個科目了`);
          return;
        }
        box.value = '';
        set({ budgets: [...budgets(), { category: name, amount: null }] });
      }
    },
  };
}
