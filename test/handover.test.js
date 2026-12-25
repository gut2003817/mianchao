// 要交出去的東西：大寫金額、預算、建議、Excel、列印包。
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { addMoney, toChineseAmount } from '../core/money.js';
import { budgetUsage } from '../core/budget.js';
import { remember, suggest } from '../core/suggest.js';
import { buildXlsx, columnName, crc32 } from '../core/xlsx.js';
import { NOT_OFFICIAL, packBody, packDocument, toXlsx } from '../core/handover.js';
import { checkRecords, DEFAULT_SETTINGS } from '../core/rules.js';
import { emptyRecord } from '../core/record.js';
import { emptyPrefs, emptyProject } from '../core/state.js';
import { toTsv } from '../core/export.js';

const record = (over) => ({ ...emptyRecord(), date: '2026-12-01', total: 100, ...over });
const project = emptyProject({ name: '測試計畫', code: '115-001', from: '2026-08-01', to: '2027-07-31', buyer: '00000873' });
const has = (issues, pattern, level) =>
  assert.ok(issues.some((i) => pattern.test(i.message) && (!level || i.level === level)), JSON.stringify(issues));

test('大寫金額：手寫範例', () => {
  const cases = {
    0: '零元整', 5: '伍元整', 10: '壹拾元整', 105: '壹佰零伍元整', 1050: '壹仟零伍拾元整', 10001: '壹萬零壹元整',
    100000: '壹拾萬元整', 1000500: '壹佰萬零伍佰元整', 20300: '貳萬零參佰元整', 12345678: '壹仟貳佰參拾肆萬伍仟陸佰柒拾捌元整',
    100000001: '壹億零壹元整', 100010000: '壹億零壹萬元整',
  };
  for (const [amount, words] of Object.entries(cases)) assert.equal(toChineseAmount(Number(amount)), words, amount);
  assert.equal(toChineseAmount(12.5), '壹拾貳元伍角整');
  assert.equal(toChineseAmount(12.05), '壹拾貳元零伍分');
  assert.equal(toChineseAmount(-30), '負參拾元整');
  assert.equal(toChineseAmount(1e300), '');
});

/** 反過來把大寫讀回數字，用另一種算法確認沒有寫錯。 */
function readBack(words) {
  let total = 0;
  let section = 0;
  let digit = 0;
  for (const c of words.replace('元整', '')) {
    if ('零壹貳參肆伍陸柒捌玖'.includes(c)) digit = '零壹貳參肆伍陸柒捌玖'.indexOf(c);
    else if ('拾佰仟'.includes(c)) { section += digit * 10 ** ('拾佰仟'.indexOf(c) + 1); digit = 0; } else {
      total += (section + digit) * (c === '萬' ? 1e4 : 1e8);
      section = 0;
      digit = 0;
    }
  }
  return total + section + digit;
}

test('大寫金額：十萬個數字都能讀回原本的值，沒有連續的零', () => {
  const check = (n) => {
    const words = toChineseAmount(n);
    assert.equal(readBack(words), n, words);
    assert.ok(!/零零/.test(words) && !(n && words.includes('零元')), words);
  };
  for (let n = 0; n < 50_000; n += 1) check(n);
  for (let i = 0; i < 50_000; i += 1) check((i * 7_919_317) % 99_999_999_999);
});

test('加總小數不會有浮點誤差', () => assert.equal([0.1, 0.2, 0.3].reduce(addMoney, 0), 0.6));

test('預算：跨批次累計、超支、接近上限、沒有核定金額、科目被刪掉', () => {
  const p = { budgets: [{ category: 'A', amount: 1000 }, { category: 'B', amount: 100 }, { category: 'C', amount: null }, { category: 'D', amount: 0 }] };
  const { rows, approved, used, missing } = budgetUsage(p, [
    { id: '1', records: [record({ category: 'A', total: 500 }), record({ category: 'B', total: 150 }), record({ total: null })] },
    { id: '2', records: [record({ category: 'A', total: 400 }), record({ category: 'C' }), record({ category: '舊科目' }), record()] },
  ], '2');
  const pick = (name) => rows.find((r) => r.category === name);
  assert.deepEqual(pick('A'), { category: 'A', approved: 1000, used: 900, current: 400, left: 100, level: 'near' });
  assert.equal(pick('B').left, -50);
  assert.equal(pick('B').level, 'over');
  assert.equal(pick('C').level, 'none');
  assert.equal(pick('D').level, 'ok', '核定 0 元又沒用，不必提醒');
  assert.equal(pick('舊科目').used, 100, '刪掉的科目，錢不能消失');
  assert.equal(pick('未分類').used, 100);
  assert.deepEqual([approved, used, missing], [1100, 1350, 1]);
});

test('建議：依品項找科目，科目表裡沒有的不建議', () => {
  const paper = record({ summary: 'A4 影印紙' });
  assert.deepEqual(suggest(paper, ['材料費', '雜支']), { category: '雜支', purpose: '計畫辦公用文具', why: '看到「影印紙」' });
  assert.equal(suggest(paper, ['設備費']).category, '');
  assert.equal(suggest(record({ summary: '黑白影印' }), ['印刷費']).category, '印刷費');
  assert.equal(suggest(record({ kind: 'transport' }), ['國內差旅費']).category, '國內差旅費');
  assert.equal(suggest(record({ summary: '看不懂的東西' }), ['雜支']), null);
  assert.equal(suggest(record({ summary: 'Capital 書架' }), ['雜支']), null, 'capital 裡有 api，不能算');
});

test('建議：填過的欄位不動，記住使用者的選擇', () => {
  const paper = record({ summary: 'A4 影印紙', seller: '00000873' });
  assert.equal(suggest({ ...paper, category: '雜支', purpose: 'x' }, ['雜支']), null);
  assert.equal(suggest({ ...paper, purpose: '自己寫的' }, ['雜支']).purpose, '');
  const memory = remember([], { ...paper, category: '材料費', purpose: '問卷用紙' });
  assert.deepEqual(suggest(paper, ['材料費', '雜支'], memory), { category: '材料費', purpose: '問卷用紙', why: '你上次這樣填' });
  // 同一家店買別的東西：字詞規則先，沒有規則才用店家的習慣
  assert.equal(suggest(record({ summary: '便當', seller: '00000873' }), ['材料費', '餐費'], memory).category, '餐費');
  assert.equal(suggest(record({ summary: '神祕物品', seller: '00000873' }), ['材料費'], memory).category, '材料費');
  assert.equal(suggest(paper, ['雜支'], memory).category, '雜支', '記住的科目在這個計畫沒有，改用規則');
  assert.equal(remember(memory, paper), memory, '兩格都空白時不記');
});

test('記憶超過 500 筆，丟掉最舊的', () => {
  let memory = Array.from({ length: 500 }, (_, i) => ({ id: `n:${i}`, category: 'A', purpose: '', updatedAt: 1000 - i }));
  memory = remember(memory, record({ summary: '新的', category: 'B' }));
  assert.equal(memory.length, 500);
  assert.ok(memory.some((m) => m.id === 'n:新的') && !memory.some((m) => m.id === 'n:499'));
});

test('單據類型：必填欄位不同，收據和車票不查買方統編', () => {
  const check = (over) => checkRecords([record(over)], { ...DEFAULT_SETTINGS, buyer: '12345675' })[0];
  assert.deepEqual(check({ kind: 'receipt', vendor: '影印店' }), []);
  has(check({ kind: 'receipt' }), /店家名稱/, 'error');
  assert.deepEqual(check({ kind: 'transport', vehicle: '高鐵', origin: '台北', destination: '台中' }), []);
  has(check({ kind: 'transport', vehicle: '高鐵' }), /起站/, 'error');
  const foreign = { kind: 'foreign', vendor: 'Example', currency: 'USD', foreignAmount: 20, rate: 32.155 };
  assert.deepEqual(check({ ...foreign, total: 643 }), []);
  has(check({ ...foreign, total: 660 }), /643\.1 元/, 'warn');
  has(check({ ...foreign, rate: null }), /匯率/, 'warn');
});

test('跨批次重複：發票同號碼要擋，不同期或收據流水號只請人確認', () => {
  const invoice = record({ number: 'ZZ10000001', buyer: '12345675', seller: '00000873' });
  const past = (over) => [{ record: { ...invoice, ...over }, position: 3, batch: '12 月第 1 批', project: '甲計畫' }];
  const check = (r, p) => checkRecords([r], DEFAULT_SETTINGS, p)[0];
  has(check(invoice, past({})), /「甲計畫，12 月第 1 批」第 3 張報過了/, 'error');
  has(check(invoice, past({ date: '2024-12-01' })), /請確認/, 'warn');
  assert.deepEqual(check(invoice, past({ number: 'ZZ10000002' })), []);
  const receipt = record({ kind: 'receipt', vendor: '影印店' });
  has(check(receipt, past({ ...receipt })), /日期、金額、來源都一樣/, 'warn');
  assert.deepEqual(check(receipt, past({ ...receipt, total: 101 })), []);
  has(checkRecords([receipt, receipt])[1], /第 1 列的日期、金額、來源都一樣/, 'warn');
});

test('xlsx：欄名、CRC，以及控制字元不會弄壞檔案', () => {
  assert.deepEqual([0, 25, 26, 701, 702].map(columnName), ['A', 'Z', 'AA', 'ZZ', 'AAA']);
  assert.equal(crc32(new TextEncoder().encode('123456789')), 0xcbf43926); // 公開的標準檢查值
  const bytes = buildXlsx([{ name: 'a', rows: [['\u0000\u0008x\ud800<&>']] }]);
  const text = new TextDecoder().decode(bytes);
  assert.ok(text.includes('x\ufffd&lt;&amp;&gt;') && !text.includes('\u0008x'));
});

const hasOpenpyxl = spawnSync('python3', ['-I', '-c', 'import openpyxl']).status === 0;
test('xlsx：用 openpyxl 打開，統編不掉 0，金額是數字，惡意品名不是公式', { skip: !hasOpenpyxl && '沒有 openpyxl' }, () => {
  const records = [
    record({ number: 'ZZ10000001', seller: '00000873', buyer: '00001649', summary: '=1+1', category: '雜支', sales: 95 }),
    record({ kind: 'receipt', number: '000123', vendor: '影印店', total: 2500.5, category: '印刷費' }),
    record({ kind: 'foreign', currency: 'USD', foreignAmount: 20, rate: 32.155, total: null }),
  ];
  const bytes = toXlsx({ project, name: '12 月第 1 批', records, issues: checkRecords(records), printedOn: '2026-12-25' });
  const dir = mkdtempSync(join(tmpdir(), 'miancao-xlsx-'));
  try {
    const file = join(dir, 'a.xlsx');
    writeFileSync(file, bytes);
    const script = `import json,sys,openpyxl
wb=openpyxl.load_workbook(sys.argv[1])
print(json.dumps({s.title:[[[c.value,c.data_type,c.number_format] for c in row] for row in s.iter_rows()] for s in wb}))`;
    const book = JSON.parse(execFileSync('python3', ['-I', '-c', script, file], { encoding: 'utf8' }));
    assert.deepEqual(Object.keys(book), ['總表', '明細']);
    const [head, first, second, third] = book['明細'];
    const at = (row, name) => row[head.findIndex(([v]) => v === name)];
    assert.deepEqual(at(first, '賣方統編'), ['00000873', 's', '@']);
    assert.deepEqual(at(first, '買方統編'), ['00001649', 's', '@']);
    assert.deepEqual(at(second, '號碼'), ['000123', 's', '@']);
    assert.deepEqual(at(first, '摘要').slice(0, 2), ['=1+1', 's']);
    assert.deepEqual(at(first, '總計'), [100, 'n', '#,##0']);
    assert.deepEqual(at(second, '總計').slice(0, 2), [2500.5, 'n']);
    assert.deepEqual(at(third, '匯率'), [32.155, 'n', 'General']);
    const sheet = new Map(book['總表'].map((r) => [r[0][0], r]));
    assert.equal(sheet.get('合計')[2][0], 2600.5);
    assert.equal(sheet.get('合計')[1][0], 2);
    assert.equal(sheet.get('中文大寫')[1][0], '貳仟陸佰元伍角整');
  } finally {
    rmSync(dir, { recursive: true });
  }
});

test('列印包：惡意文字全部跳脫，檔案本身禁止連線', () => {
  const evil = '<img src=x onerror=alert(1)>"\'&';
  const records = [record({ summary: evil, purpose: evil, vendor: evil, category: evil, number: evil, date: evil, kind: 'receipt' })];
  const input = { project: { ...project, name: evil, code: evil }, name: evil, records, prefs: { ...emptyPrefs(), unit: evil, signers: [evil] }, printedOn: '2026-12-25' };
  const page = packDocument(input);
  assert.ok(!page.includes('<img') && !/alert\(1\)>"/.test(page));
  assert.ok(page.includes("default-src 'none'") && !/https?:/.test(page));
  assert.ok(page.includes(NOT_OFFICIAL));
});

test('列印包：每張都有黏貼框，一頁兩張時頁數減半，簽核欄可以不印', () => {
  const records = Array.from({ length: 5 }, (_, i) => record({ number: `ZZ1000000${i}`, total: i === 4 ? null : 100 }));
  const make = (prefs) => packBody({ project, name: 'x', records, prefs: { ...emptyPrefs(), ...prefs }, printedOn: '2026-12-25' });
  const count = (text, word) => text.split(word).length - 1;
  assert.equal(count(make({}), 'class="paste"'), 5);
  assert.equal(count(make({}), 'paste-page'), 5);
  assert.equal(count(make({ perPage: 2 }), 'paste-page'), 3);
  assert.equal(count(make({ perPage: 2 }), 'class="paste"'), 5);
  assert.ok(make({}).includes('有 1 張還沒填金額'));
  assert.ok(!make({ signers: [] }).includes('class="signs"'));
});

test('貼到試算表：數字開頭的收據號碼也標成文字', () => {
  const cells = toTsv([record({ kind: 'receipt', number: '000123' })], [[]]).split('\n')[1].split('\t');
  assert.equal(cells[2], "'000123");
});
