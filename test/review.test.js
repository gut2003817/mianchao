// 審查時補的測試：開發時沒想到的輸入。
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkTaxId } from '../core/taxid.js';
import { invoicePeriod, parseRocDate } from '../core/date.js';
import { parseInvoice } from '../core/invoice.js';
import { pairInOrder, recordFromQr, emptyRecord } from '../core/record.js';
import { checkRecords, DEFAULT_SETTINGS, worstLevel } from '../core/rules.js';
import { toCsv, toTsv } from '../core/export.js';
import { buildPayload } from '../tools/fixture.mjs';

const base = {
  number: 'ZZ10000001', rocDate: '1151103', sales: 100, total: 105, buyer: '12345675', seller: '00000873',
  items: [['乾電池', 1, 105]],
};
const text = (b) => new TextDecoder().decode(b);
const payload = (o = {}) => buildPayload({ ...base, ...o });
const parse = (o) => parseInvoice(payload(o));
const has = (issues, pattern, level) =>
  assert.ok(issues.some((i) => pattern.test(i.message) && (!level || i.level === level)), JSON.stringify(issues));

const good = { ...emptyRecord(), number: 'ZZ10000001', date: '2026-11-03', sales: 100, total: 105, buyer: '12345675', seller: '00000873' };

// 前三個是「檢查碼邏輯修正說明」附件（信託公會網站轉載）的範例。
// 後四個是台積電、鴻海、聯發科、中華電信，憑既有知識填的，沒有逐一對照官網。
const REAL = ['04595257', '10458575', '19312376', '22099131', '04541302', '84149961', '96979933'];

test('統編：附件範例與大型公司的統編都通過舊規則', () => {
  for (const id of REAL) assert.deepEqual(checkTaxId(id), { ok: true, rule: 'both' }, id);
});

test('統編：故意改錯一碼。放寬後一定有漏網的，但多數抓得到', () => {
  assert.equal(checkTaxId('22099132').reason, 'checksum');
  assert.equal(checkTaxId('04541303').reason, 'checksum');
  let caught = 0;
  let tried = 0;
  for (const id of REAL) {
    for (let i = 0; i < 8; i += 1) {
      for (let d = 0; d < 10; d += 1) {
        if (String(d) === id[i]) continue;
        tried += 1;
        caught += checkTaxId(id.slice(0, i) + d + id.slice(i + 1)).ok ? 0 : 1;
      }
    }
  }
  assert.equal(tried, 504);
  assert.ok(caught / tried > 0.75 && caught < tried, `${caught}/${tried}`);
});

test('統編：檢查碼不對只提醒，格式不對才算要處理', () => {
  const [checksum] = checkRecords([{ ...good, buyer: '22099132' }]);
  assert.equal(worstLevel(checksum), 'warn');
  const [format] = checkRecords([{ ...good, buyer: '2209913' }]);
  assert.equal(worstLevel(format), 'error');
});

test('行首有空白、Tab 或 BOM，文字和位元組都認得出來', () => {
  const { left, right } = payload({ splitAt: 0 });
  for (const lead of ['  ', '\t', '\uFEFF', ' \uFEFF ']) {
    const asText = pairInOrder([{ data: lead + text(left), label: 'a' }, { data: lead + text(right), label: 'b' }]);
    const asBytes = pairInOrder([left, right].map((b) => ({ data: Buffer.concat([Buffer.from(lead), b]), label: 'c' })));
    for (const { pairs, problems } of [asText, asBytes]) {
      assert.deepEqual(problems, []);
      assert.equal(recordFromQr(pairs[0]).record.items[0].name, '乾電池', JSON.stringify(lead));
    }
  }
});

test('結尾有空白或換行，品項不受影響', () => {
  const { left, right } = payload({ splitAt: 0 });
  for (const tail of [' ', '\n', '\r\n', '\t ']) {
    const { invoice, issues } = parseInvoice({ left: text(left), right: text(right) + tail });
    assert.deepEqual(invoice.items, [{ name: '乾電池', qty: 1, price: 105 }]);
    assert.deepEqual(issues, []);
  }
});

test('Big5 的「聽」剛好是合法 UTF-8，仍要讀成中文', () => {
  const { invoice } = parse({ items: [['聽', 1, 105]], encoding: '0', encodeName: () => Uint8Array.from([0xc5, 0xa5]) });
  assert.equal(invoice.items[0].name, '聽');
});

test('標示 UTF-8 的歐洲字母品名不會被改成 Big5', () => {
  assert.equal(parse({ items: [['Café', 1, 105]] }).invoice.items[0].name, 'Café');
});

test('標示 Base64 但品名沒編碼，照原文保留', () => {
  assert.equal(parse({ items: [['Pen', 1, 105]], encoding: '2' }).invoice.items[0].name, 'Pen');
});

test('數量與單價可以是負數或小數，折扣列會算進合計', () => {
  const { record } = recordFromQr(payload({ items: [['汽油', 3.5, 32], ['折扣', 1, -7], ['退瓶', -1, 0]] }));
  assert.deepEqual(record.items.map((i) => [i.qty, i.price]), [[3.5, 32], [1, -7], [-1, 0]]);
  assert.deepEqual(checkRecords([record])[0], []);
});

test('民國 99 與 100 年的邊界、2 月 29 日', () => {
  assert.equal(parseRocDate('0991231').iso, '2010-12-31');
  assert.equal(parseRocDate('1000101').iso, '2011-01-01');
  assert.equal(invoicePeriod('2010-12-31'), '99年11-12月');
  assert.equal(invoicePeriod('2011-01-01'), '100年01-02月');
  assert.equal(parseRocDate('1000229').ok, false); // 民國整百年不等於西元整百年
  assert.equal(parseRocDate('1010229').iso, '2012-02-29');
});

test('只有右側 QR：不建立發票，並說明原因', () => {
  const { pairs, problems } = pairInOrder([{ data: '**乾電池:1:105', label: '第 1 行' }]);
  assert.equal(pairs.length, 0);
  assert.match(problems[0], /沒有對應的左側/);
});

test('同號碼：不同期只請人確認，同期或日期空白才算重複', () => {
  const pair = (date) => checkRecords([good, { ...good, date }])[0];
  has(pair('2024-11-03'), /第 2 列號碼相同但期別不同/, 'warn');
  assert.equal(worstLevel(pair('2024-11-03')), 'warn');
  has(pair('2026-12-31'), /重複了/, 'error');
  has(pair(''), /重複了/, 'error');
});

test('總額 0 與買方 00000000', () => {
  const { record } = recordFromQr(payload({ sales: 0, total: 0, buyer: '00000000', items: [['贈品', 1, 0]] }));
  const [issues] = checkRecords([record]);
  has(issues, /0 元/, 'error');
  has(issues, /沒有買方統編/, 'error');
  has(checkRecords([{ ...good, buyer: '00000000' }])[0], /8 個 0/, 'error');
});

test('十萬行：同一張重複五萬次，也要在合理時間內檢查完', () => {
  const { left, right } = payload({ splitAt: 0 });
  const entries = Array.from({ length: 100_000 }, (_, i) => ({ data: text(i % 2 ? right : left), label: `第 ${i + 1} 行` }));
  const start = performance.now();
  const records = pairInOrder(entries).pairs.map((p) => recordFromQr(p).record);
  const checked = checkRecords(records, DEFAULT_SETTINGS);
  assert.equal(records.length, 50_000);
  assert.match(checked[0][0].message, /^和第 2、3、4、5、6 等多列號碼相同/);
  assert.ok(performance.now() - start < 20_000);
});

test('匯出：QR 裡的惡意品名，各種開頭在 CSV 與 TSV 都變成文字', () => {
  for (const name of ['=1+1', '+1', '-1', '@SUM(A1)', '\t=1', '\r=1']) {
    const { record } = recordFromQr(payload({ items: [[name, 1, 105]] }));
    // 解析會去掉前後空白，所以另外用沒去空白的摘要再試一次。
    for (const summary of [record.summary, name]) {
      const row = { ...record, summary };
      assert.ok(toCsv([row], [[]]).includes("'"), JSON.stringify(summary));
      assert.match(toTsv([row], [[]]).split('\n')[1].split('\t')[5], /^'/, JSON.stringify(summary));
    }
  }
});

test('TSV：開頭是雙引號的品名，不能靠試算表拆引號變回公式', () => {
  for (const summary of ['"=1+1"', '"沒有成對', ' "=1']) {
    assert.match(toTsv([{ ...good, summary }], [[]]).split('\n')[1].split('\t')[5], /^'/);
  }
});

test('品名含換行與引號：解析保留，CSV 跳脫，TSV 不多出一列', () => {
  const { record } = recordFromQr(payload({ items: [['3.5" 硬碟\n盒裝', 1, 105]] }));
  assert.equal(record.items[0].name, '3.5" 硬碟\n盒裝');
  assert.ok(toCsv([record], [[]]).includes('"3.5"" 硬碟\n盒裝"'));
  assert.equal(toTsv([record], [[]]).split('\n').length, 2);
});

test('命令列：--buyer 檢查碼不對只提醒，行首有空白也能讀', () => {
  const dir = mkdtempSync(join(tmpdir(), 'miancao-'));
  try {
    const { left, right } = payload({ splitAt: 0 });
    const file = join(dir, 'in.txt');
    writeFileSync(file, `\uFEFF  ${text(left)}\r\n\t${text(right)}\r\n`);
    const cli = fileURLToPath(new URL('../bin/miancao.js', import.meta.url));
    const run = (buyer) => spawnSync(process.execPath, [cli, file, '--buyer', buyer], { encoding: 'utf8' });
    const result = run('22099132');
    assert.match(result.stderr, /\[請確認\] --buyer.*檢查碼不對/);
    assert.match(result.stdout, /乾電池/);
    assert.equal(run('12345675').status, 0);
    assert.equal(run('123').status, 2);
  } finally {
    rmSync(dir, { recursive: true });
  }
});
