// 每個科目用了多少、還剩多少。只算數字，不判斷能不能流用或追加。

import { addMoney } from './money.js';

export const UNCATEGORIZED = '未分類';
const NEARLY = 0.9;

/**
 * @param {{budgets: Array<{category, amount}>}} project
 * @param {Array<{id, records}>} batches 這個計畫的所有批次，包含還沒結的
 * @param {string} currentId 正在看的批次，另外算它佔多少
 */
export function budgetUsage(project, batches, currentId = '') {
  const rows = new Map(project.budgets.map((b) => [b.category, { category: b.category, approved: b.amount, used: 0, current: 0 }]));
  let missing = 0;
  for (const batch of batches) {
    for (const record of batch.records) {
      if (record.total === null) {
        missing += 1;
        continue;
      }
      const name = record.category || UNCATEGORIZED;
      // 科目被刪掉後，舊單據還在用它。照樣列出來，不能讓那筆錢消失。
      if (!rows.has(name)) rows.set(name, { category: name, approved: null, used: 0, current: 0 });
      const row = rows.get(name);
      row.used = addMoney(row.used, record.total);
      if (batch.id === currentId) row.current = addMoney(row.current, record.total);
    }
  }
  const list = [...rows.values()].map((row) => {
    if (row.approved === null) return { ...row, left: null, level: 'none' };
    const left = addMoney(row.approved, -row.used);
    const level = left < 0 ? 'over' : row.used > 0 && row.used >= row.approved * NEARLY ? 'near' : 'ok';
    return { ...row, left, level };
  });
  const approved = list.reduce((sum, r) => addMoney(sum, r.approved ?? 0), 0);
  const used = list.reduce((sum, r) => addMoney(sum, r.used), 0);
  return { rows: list, approved, used, missing };
}
