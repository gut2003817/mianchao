#!/usr/bin/env node
// 用法：miancao <QR文字檔> [--buyer 統編] [--from YYYY-MM-DD] [--to YYYY-MM-DD] [--out 清單.csv] [--issues 問題.txt]
// 檔案每行一個 QR 內容，右側 QR 放在左側 QR 的下一行。空行與 # 開頭的行會跳過。

import { readFileSync, writeFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { recordFromQr, pairInOrder } from '../core/record.js';
import { checkRecords, DEFAULT_SETTINGS, QR_LIMITS_NOTICE } from '../core/rules.js';
import { toCsv, totals } from '../core/export.js';
import { isValidIsoDate } from '../core/date.js';
import { checkTaxId } from '../core/taxid.js';

const USAGE =
  '用法：miancao <QR文字檔> [--buyer 統編] [--from YYYY-MM-DD] [--to YYYY-MM-DD] [--max 金額] [--out 清單.csv] [--issues 問題.txt]';

function fail(message) {
  console.error(`${message}\n${USAGE}`);
  process.exit(2);
}

/** 用位元組切行，品名是 Big5 的檔案才不會先被當成 UTF-8 弄壞。 */
function splitLines(buffer) {
  let start = buffer.subarray(0, 3).equals(Buffer.from([0xef, 0xbb, 0xbf])) ? 3 : 0;
  const lines = [];
  for (let i = start; i <= buffer.length; i += 1) {
    if (i === buffer.length || buffer[i] === 0x0a) {
      const end = i > start && buffer[i - 1] === 0x0d ? i - 1 : i;
      lines.push(buffer.subarray(start, end));
      start = i + 1;
    }
  }
  return lines;
}

let args;
try {
  args = parseArgs({
    allowPositionals: true,
    options: {
      buyer: { type: 'string' }, from: { type: 'string' }, to: { type: 'string' }, max: { type: 'string' },
      out: { type: 'string' }, issues: { type: 'string' }, help: { type: 'boolean', short: 'h' },
    },
  });
} catch (error) {
  fail(`參數有誤：${error.message}`);
}
const { values, positionals } = args;
if (values.help) {
  console.log(USAGE);
  process.exit(0);
}
if (positionals.length !== 1) fail('請給一個 QR 文字檔');
const buyerCheck = values.buyer ? checkTaxId(values.buyer) : { ok: true };
if (buyerCheck.reason === 'format') fail(buyerCheck.message);
for (const key of ['from', 'to']) {
  if (values[key] && !isValidIsoDate(values[key])) fail(`--${key} 要寫成 YYYY-MM-DD，而且日期要存在`);
}
if (values.from && values.to && values.from > values.to) fail('--from 不能晚於 --to');
if (values.max && !/^\d+$/.test(values.max)) fail('--max 要是整數');

let buffer;
try {
  buffer = readFileSync(positionals[0]);
} catch (error) {
  fail(`讀不到檔案：${error.message}`);
}

const entries = splitLines(buffer)
  .map((data, i) => ({ data, label: `第 ${i + 1} 行` }))
  .filter(({ data }) => data.toString('latin1').trim() && data[0] !== 0x23);

const { pairs, problems } = pairInOrder(entries);
const records = [];
for (const { left, right, label } of pairs) {
  const { record, issues } = recordFromQr({ left, right }, label);
  if (record) records.push(record);
  else problems.push(...issues.map((i) => `${label}：${i.message}`));
}

const settings = {
  ...DEFAULT_SETTINGS,
  buyer: values.buyer ?? '', from: values.from ?? '', to: values.to ?? '',
  maxAmount: values.max ? Number(values.max) : DEFAULT_SETTINGS.maxAmount,
};
const checked = checkRecords(records, settings);
const LEVEL = { error: '要處理', warn: '請確認', info: '提示' };
const report = [
  `讀到 ${records.length} 張發票，總計 ${totals(records).total.toLocaleString('en-US')} 元`,
  ...(buyerCheck.ok ? [] : [`[請確認] --buyer：${buyerCheck.message}`]),
  ...problems.map((p) => `[讀不到] ${p}`),
  ...records.flatMap((r, i) => checked[i].map((x) => `[${LEVEL[x.level]}] 第 ${i + 1} 列 ${r.number}（${r.source}）：${x.message}`)),
  `注意：${QR_LIMITS_NOTICE}`,
].join('\n');

const csv = toCsv(records, checked);
if (values.out) writeFileSync(values.out, csv);
else process.stdout.write(csv);
if (values.issues) writeFileSync(values.issues, `${report}\n`);
else console.error(report);

// 有東西要處理就回傳 1，方便接在腳本裡。
process.exitCode = problems.length || checked.some((c) => c.some((i) => i.level === 'error')) ? 1 : 0;
