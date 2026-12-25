import test from 'node:test';
import assert from 'node:assert/strict';
import { checkRecords, DEFAULT_SETTINGS, worstLevel } from '../core/rules.js';
import { COLUMNS, guardFormula, toCsv, toTsv, totals } from '../core/export.js';
import { createHistory, commit, undo, redo } from '../core/history.js';
import { emptyRecord } from '../core/record.js';

const good = {
  ...emptyRecord(), number: 'ZZ10000001', date: '2026-11-03', sales: 100, total: 105,
  buyer: '12345675', seller: '00000873', summary: '乾電池',
};
const settings = { ...DEFAULT_SETTINGS, buyer: '12345675', from: '2026-08-01', to: '2027-07-31' };
const check = (overrides) => checkRecords([{ ...good, ...overrides }], settings)[0];
const has = (issues, pattern) => assert.ok(issues.some((i) => pattern.test(i.message)), JSON.stringify(issues));

test('沒問題的發票不會有任何提醒', () => {
  assert.deepEqual(check({}), []);
});

test('重複：大小寫與空白不影響，兩列互相指出對方', () => {
  const result = checkRecords([good, { ...good, number: 'ZZ10000002' }, { ...good, number: ' zz10000001 ' }], settings);
  has(result[0], /第 3 列/);
  assert.deepEqual(result[1], []);
  has(result[2], /第 1 列/);
});

test('兩列都還沒填號碼，不算重複', () => {
  const result = checkRecords([emptyRecord(), emptyRecord()], settings);
  assert.ok(!result.flat().some((i) => /重複/.test(i.message)));
});

test('買方統編：空白、不同、檢查碼錯', () => {
  has(check({ buyer: '' }), /沒有買方統編/);
  has(check({ buyer: '00000873' }), /不是設定的 12345675/);
  has(check({ buyer: '12345672' }), /檢查碼不對/);
});

test('計畫期間含頭尾兩天', () => {
  assert.deepEqual(check({ date: '2026-08-01' }), []);
  assert.deepEqual(check({ date: '2027-07-31' }), []);
  has(check({ date: '2026-07-31' }), /早於/);
  has(check({ date: '2027-08-01' }), /晚於/);
});

test('金額：零、負數、溢位、超過上限、空白', () => {
  has(check({ total: 0 }), /0 元/);
  has(check({ total: -5 }), /異常/);
  has(check({ total: 0xffffff9c }), /異常/);
  has(check({ total: 100001, sales: null }), /超過/);
  assert.deepEqual(check({ total: 100000 }), []);
  has(check({ total: null }), /還沒填/);
});

test('品項合計：含稅、未稅、差 1 元都算符合', () => {
  const withItem = (price, qty = 1) => check({ items: [{ name: 'x', qty, price }] });
  assert.deepEqual(withItem(105), []);
  assert.deepEqual(withItem(100), []);
  assert.deepEqual(withItem(3.48, 30), []); // 104.4
  has(withItem(120), /品項合計 120 元.*折扣/);
});

test('品項沒記完整時只提示，不拿來比對', () => {
  const issues = check({ items: [{ name: 'x', qty: 1, price: 1 }], totalCount: 5 });
  assert.equal(issues[0].level, 'info');
  assert.equal(worstLevel(issues), 'ok');
});

test('已有讀取錯誤的欄位不會重複抱怨', () => {
  const issues = check({ date: '', parseIssues: [{ level: 'error', field: 'date', message: '日期不存在' }] });
  assert.equal(issues.filter((i) => i.field === 'date').length, 1);
});

test('公式注入：各種開頭都要擋，一般文字與數字不動', () => {
  for (const bad of ['=1+1', '+1', '-1', '@SUM(A1)', ' =1', '\t=1', '　=1', '＝1', '\r=1', '\n=1']) {
    assert.equal(guardFormula(bad)[0], "'", JSON.stringify(bad));
  }
  assert.equal(guardFormula('A4 影印紙'), 'A4 影印紙');
  assert.equal(guardFormula('3-5 月文具'), '3-5 月文具');
  assert.equal(guardFormula(-5), '-5');
});

test('CSV：逗號、引號、換行正確跳脫，惡意品名變文字', () => {
  const csv = toCsv([{ ...good, summary: '=IMPORTXML("http://x",1)', note: '第一行\n第二行' }], [[]]);
  assert.ok(csv.startsWith('\uFEFF期別,'));
  assert.ok(csv.includes(`"'=IMPORTXML(""http://x"",1)"`));
  assert.ok(csv.includes('"第一行\n第二行"'));
});

test('TSV：欄數固定，內容的 Tab 換行不會撐開表格，統編保留開頭的 0', () => {
  const lines = toTsv([{ ...good, summary: 'a\tb\nc', note: 'x\t=1' }], [[]]).split('\n');
  assert.equal(lines.length, 2);
  assert.equal(lines[1].split('\t').length, COLUMNS.length);
  assert.ok(lines[1].includes("'00000873"));
});

test('合計：沒填金額的列另外回報', () => {
  const result = totals([{ ...good, category: '文具' }, good, { ...good, total: null }]);
  assert.deepEqual(result, { total: 210, missing: 1, byCategory: [['文具', 105], ['未分類', 105]] });
});

test('復原與重做，復原後再改會丟掉重做', () => {
  let h = commit(commit(createHistory(1), 2), 3);
  h = undo(h);
  assert.equal(h.present, 2);
  assert.equal(redo(h).present, 3);
  assert.deepEqual(redo(commit(h, 9)).present, 9);
  assert.equal(undo(undo(undo(h))).present, 1);
});
