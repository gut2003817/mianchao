// 匯出成 CSV（檔案）與 TSV（貼進 Google 試算表）。
//
// 公式注入：品名由店家決定，如果是 =IMPORTXML(...) 這類內容，
// 試算表會當公式執行，把旁邊的資料送出去。前面加一個單引號就會被當成文字。

import { invoicePeriod } from './date.js';
import { KINDS, kindOf, sourceText } from './kinds.js';
import { addMoney } from './money.js';

// 只擋最前面的危險字元。空白開頭也要看，因為試算表可能先去掉空白再判斷。
const DANGEROUS = /^[\s\u3000]*[=+\-@＝＋－＠]/;

export function guardFormula(value) {
  if (typeof value === 'number') return String(value); // 真的數字（含負數）不會被當公式
  const text = String(value ?? '');
  return DANGEROUS.test(text) || /^[\t\r\n]/.test(text) ? `'${text}` : text;
}

export const COLUMNS = [
  ['期別', (r) => (kindOf(r) === 'invoice' ? invoicePeriod(r.date) : '')],
  ['發票日期', (r) => r.date],
  ['發票號碼', (r) => r.number],
  ['賣方統編', (r) => r.seller],
  ['買方統編', (r) => r.buyer],
  ['摘要', (r) => r.summary],
  ['經費科目', (r) => r.category],
  ['未稅金額', (r) => r.sales || ''],
  ['總計', (r) => r.total ?? ''],
  ['備註', (r) => r.note],
  ['單據', (r) => KINDS[kindOf(r)].label],
  ['店家或路線', (r) => sourceText(r)],
  ['用途', (r) => r.purpose ?? ''],
  ['待確認', (r, issues) => issues.filter((i) => i.level !== 'info').map((i) => i.message).join('；')],
];

const TEXT_COLUMNS = new Set(['賣方統編', '買方統編']);

const toRows = (records, issuesByRecord) =>
  records.map((record, i) => COLUMNS.map(([, read]) => read(record, issuesByRecord[i] ?? [])));

const quoteCsv = (text) => (/[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text);

export function toCsv(records, issuesByRecord) {
  const rows = [COLUMNS.map(([name]) => name), ...toRows(records, issuesByRecord)];
  // 開頭的 BOM 讓 Excel 知道這是 UTF-8，否則中文會變亂碼。
  return `\uFEFF${rows.map((row) => row.map((v) => quoteCsv(guardFormula(v))).join(',')).join('\r\n')}\r\n`;
}

export function toTsv(records, issuesByRecord) {
  const clean = (value, columnName) => {
    const flat = typeof value === 'string' ? value.replace(/[\t\r\n]+/g, ' ') : value;
    // 統編可能是 0 開頭，貼進試算表會變成數字而少一碼，用單引號標成文字。
    // 收據號碼也常是 000123 這樣。發票號碼有英文字頭，不必加。
    if ((TEXT_COLUMNS.has(columnName) && flat) || (columnName === '發票號碼' && /^\d/.test(flat))) return `'${flat}`;
    // 開頭是雙引號時，試算表貼上會先拆掉引號，"=1+1" 就變回公式，
    // 沒有成對的引號還會把後面好幾格吞進來。所以也標成文字。
    if (typeof flat === 'string' && /^\s*"/.test(flat)) return `'${flat}`;
    return guardFormula(flat);
  };
  const header = COLUMNS.map(([name]) => name).join('\t');
  const body = toRows(records, issuesByRecord).map((row) => row.map((v, i) => clean(v, COLUMNS[i][0])).join('\t'));
  return [header, ...body].join('\n');
}

/** 各科目小計與總計。金額空白的列不計入，另外回報有幾列。 */
export function totals(records) {
  const byCategory = new Map();
  let total = 0;
  let missing = 0;
  for (const r of records) {
    if (r.total === null) {
      missing += 1;
      continue;
    }
    total = addMoney(total, r.total);
    const key = r.category || '未分類';
    byCategory.set(key, addMoney(byCategory.get(key) ?? 0, r.total));
  }
  return { total, missing, byCategory: [...byCategory] };
}
