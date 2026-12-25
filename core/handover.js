// 要交出去的東西：總表的數字、Excel 活頁簿、列印用的報帳包。

import { KINDS, describe, fieldLabel, kindOf, sourceText } from './kinds.js';
import { formatMoney, toChineseAmount } from './money.js';
import { totals } from './export.js';
import { buildXlsx } from './xlsx.js';
import { UNCATEGORIZED } from './budget.js';

export const NOT_OFFICIAL = '這不是官方表格。格式、附件和簽核順序，以你們學校或單位的主計規定為準。';

const periodText = ({ from, to }) => (from || to ? `${from || '不限'} 到 ${to || '不限'}` : '');

function summary(records) {
  const { total, missing, byCategory } = totals(records);
  const count = new Map();
  for (const r of records) if (r.total !== null) count.set(r.category || UNCATEGORIZED, (count.get(r.category || UNCATEGORIZED) ?? 0) + 1);
  return { total, missing, rows: byCategory.map(([name, amount]) => ({ name, amount, count: count.get(name) })) };
}

const missingText = (n) => `有 ${n} 張還沒填金額，沒有算進合計`;

// ---------- Excel ----------

const DETAIL = [
  ['序號', 6, (r, i) => i + 1],
  ['日期', 13, (r) => r.date],
  ['單據', 10, (r) => KINDS[kindOf(r)].label],
  ['號碼', 15, (r) => r.number],
  ['店家或路線', 20, (r) => sourceText(r)],
  ['摘要', 28, (r) => r.summary],
  ['用途', 24, (r) => r.purpose],
  ['經費科目', 14, (r) => r.category || UNCATEGORIZED],
  ['未稅金額', 12, (r) => r.sales || null],
  ['總計', 12, (r) => r.total],
  ['賣方統編', 12, (r) => r.seller],
  ['買方統編', 12, (r) => r.buyer],
  ['幣別', 8, (r) => r.currency],
  ['原幣金額', 12, (r) => r.foreignAmount],
  ['匯率', 10, (r) => r.rate],
  ['備註', 24, (r) => r.note],
  ['待確認', 40, (r, i, issues) => issues.filter((x) => x.level !== 'info').map((x) => x.message).join('；')],
];

// 匯率和有小數的金額不能套「整數千分位」，不然 32.155 會顯示成 32。
const numberCell = (value) => (typeof value === 'number' && !Number.isInteger(value) ? { value, style: 'decimal' } : value);

export function toXlsx({ project, name, records, issues, printedOn }) {
  const s = summary(records);
  const head = (cells) => cells.map((value) => ({ value, style: 'head' }));
  const rows = [
    [{ value: '報帳總表', style: 'title' }],
    ['計畫名稱', project.name],
    ...(project.code ? [['計畫編號', project.code]] : []),
    ...(periodText(project) ? [['計畫期間', periodText(project)]] : []),
    ['批次', name],
    ['製表日期', printedOn],
    [],
    head(['經費科目', '張數', '金額']),
    ...s.rows.map((r) => [r.name, r.count, numberCell(r.amount)]),
    [{ value: '合計', style: 'strong' }, { value: records.length - s.missing, style: 'strongNumber' }, { value: s.total, style: 'strongNumber' }],
    ['中文大寫', toChineseAmount(s.total)],
    ...(s.missing ? [[{ value: missingText(s.missing), style: 'note' }]] : []),
    [],
    [{ value: NOT_OFFICIAL, style: 'note' }],
  ];
  return buildXlsx([
    { name: '總表', widths: [16, 34, 16], rows },
    {
      name: '明細', widths: DETAIL.map(([, width]) => width), freeze: 1,
      rows: [head(DETAIL.map(([label]) => label)), ...records.map((r, i) => DETAIL.map(([, , read]) => numberCell(read(r, i, issues[i] ?? []))))],
    },
  ]);
}

// ---------- 列印 ----------

const escapeHtml = (value) =>
  String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

/** 標記樣板：插進去的值一律先跳脫。品名是店家寫的，不能信任。陣列代表已經處理過的片段。 */
const html = (strings, ...values) =>
  ({ raw: strings.reduce((out, part, i) => out + toHtml(values[i - 1]) + part) });
function toHtml(value) {
  if (Array.isArray(value)) return value.map(toHtml).join('');
  if (value && typeof value === 'object' && 'raw' in value) return value.raw;
  return value === null || value === undefined || value === false ? '' : escapeHtml(value);
}

const moneyText = (n) => (n === null ? '未填' : formatMoney(n));

function summaryPage({ project, name, records, prefs, printedOn }) {
  const s = summary(records);
  const facts = [['計畫名稱', project.name], ['計畫編號', project.code], ['計畫期間', periodText(project)], ['批次', name], ['製表日期', printedOn]];
  return html`<section class="page cover">
    ${prefs.unit && html`<p class="unit">${prefs.unit}</p>`}
    <h1>報帳總表</h1>
    <dl class="facts">${facts.filter(([, v]) => v).map(([k, v]) => html`<div><dt>${k}</dt><dd>${v}</dd></div>`)}</dl>
    <table class="sums"><thead><tr><th>經費科目</th><th class="n">張數</th><th class="n">金額（元）</th></tr></thead>
      <tbody>${s.rows.map((r) => html`<tr><td>${r.name}</td><td class="n">${r.count}</td><td class="n">${formatMoney(r.amount)}</td></tr>`)}</tbody>
      <tbody class="total"><tr><th>合計</th><td class="n">${records.length - s.missing}</td><td class="n">${formatMoney(s.total)}</td></tr>
      <tr><th>新台幣大寫</th><td colspan="2" class="words">${toChineseAmount(s.total)}</td></tr></tbody></table>
    ${s.missing > 0 && html`<p class="missing">${missingText(s.missing)}</p>`}
    ${prefs.signers.length > 0 && html`<div class="signs">${prefs.signers.map((label) => html`<div><span>${label}</span></div>`)}</div>`}
    <h2>單據明細</h2>
    <table class="detail"><thead><tr><th class="n">序號</th><th>日期</th><th>單據與號碼</th><th>內容</th><th>科目</th><th class="n">金額</th></tr></thead>
      <tbody>${records.map((r, i) => html`<tr><td class="n">${i + 1}</td><td class="keep">${r.date || '未填'}</td><td>${KINDS[kindOf(r)].label}<br>${r.number}</td>
        <td>${describe(r)}${r.purpose && html`<br><small>${r.purpose}</small>`}</td><td>${r.category || UNCATEGORIZED}</td><td class="n keep">${moneyText(r.total)}</td></tr>`)}</tbody></table>
    <p class="disclaimer">${NOT_OFFICIAL}</p>
  </section>`;
}

function pasteSlip(record, index, count) {
  const kind = kindOf(record);
  const foreign = kind === 'foreign' && record.foreignAmount !== null
    ? `${record.currency} ${formatMoney(record.foreignAmount)}${record.rate === null ? '' : `，匯率 ${record.rate}`}` : '';
  const facts = [
    ['科目', record.category || UNCATEGORIZED],
    ['日期', record.date || '未填'],
    [kind === 'invoice' ? fieldLabel(kind, 'number') : '單據', kind === 'invoice' ? record.number || '未填' : [KINDS[kind].label, record.number].filter(Boolean).join(' ')],
    ['來源', sourceText(record) === describe(record) ? '' : sourceText(record)],
    ['搭乘人', kind === 'transport' ? record.person : ''],
    ['原幣', foreign],
  ];
  return html`<article class="slip-page">
    <header><span class="no">${index + 1}</span><div class="sum"><small>金額（元）</small><b>${moneyText(record.total)}</b></div></header>
    <dl class="facts">${facts.filter(([, v]) => v).map(([k, v]) => html`<div><dt>${k}</dt><dd>${v}</dd></div>`)}
      <div class="wide"><dt>內容</dt><dd class="clip">${describe(record) || '未填'}</dd></div>
      <div class="wide"><dt>用途</dt><dd class="clip">${record.purpose || '未填'}</dd></div></dl>
    <div class="paste"><span>單據貼在這個框裡，不要蓋到上面的字</span></div>
    <footer>第 ${index + 1} 張，共 ${count} 張</footer>
  </article>`;
}

/** 列印包的內容。畫面預覽和下載的檔案用同一份，看到什麼就印什麼。 */
export function packBody(input) {
  const { records, prefs } = input;
  const size = prefs.perPage === 2 ? 2 : 1;
  const pages = [];
  for (let i = 0; i < records.length; i += size) {
    pages.push(html`<section class="page paste-page per${size}">${records.slice(i, i + size).map((r, j) => pasteSlip(r, i + j, records.length))}</section>`);
  }
  return `<div class="pack">${toHtml(summaryPage(input))}${toHtml(pages)}</div>`;
}

// A4 是 210 × 297 mm，四邊各留 12 mm，可用 186 × 273。
// 黏貼頁高度設 270，留一點餘裕，避免四捨五入多出一張空白頁。
export const PAGE_CSS = '@page { size: A4 portrait; margin: 12mm; }';
export const PACK_CSS = `
.pack { color: #111; font: 11pt/1.5 "PingFang TC", "Noto Sans TC", "Noto Sans CJK TC", "Microsoft JhengHei", sans-serif; }
.pack * { box-sizing: border-box; min-width: 0; }
.pack h1, .pack h2, .pack p, .pack dl, .pack dd { margin: 0; }
.pack .page { width: 210mm; min-height: 297mm; padding: 12mm; margin: 0 auto 8mm; background: #fff; box-shadow: 0 1px 6px #0003; }
.pack .unit { font-size: 12pt; }
.pack h1 { font-size: 22pt; line-height: 1.3; }
.pack h2 { font-size: 13pt; margin: 9mm 0 2mm; break-after: avoid; }
.pack .facts { display: grid; grid-template-columns: 1fr 1fr; gap: 1mm 8mm; margin: 4mm 0; border: 0; }
.pack .facts div { display: grid; grid-template-columns: 5.5em minmax(0, 1fr); border: 0; padding: 0; }
.pack .facts .wide { grid-column: 1 / -1; }
.pack dt { color: #555; }
.pack dd { font: inherit; overflow-wrap: anywhere; }
.pack .clip { display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; overflow: hidden; }
.pack table { width: 100%; border-collapse: collapse; font-size: 11pt; }
.pack th, .pack td { border: .3mm solid #777; padding: 1.4mm 2mm; text-align: left; vertical-align: top; overflow-wrap: anywhere; }
.pack thead { display: table-header-group; }
.pack thead th { background: #eef2f0; font-weight: 600; }
.pack tr { break-inside: avoid; }
.pack .n { text-align: right; font-variant-numeric: tabular-nums; }
.pack .keep { white-space: nowrap; }
.pack .total th, .pack .total td { font-weight: 700; }
.pack .words { letter-spacing: .06em; }
.pack .sums th:first-child { width: 40%; }
.pack .detail { font-size: 9.5pt; table-layout: fixed; }
.pack .detail th:nth-child(1) { width: 12mm; } .pack .detail th:nth-child(2) { width: 24mm; }
.pack .detail th:nth-child(3) { width: 30mm; } .pack .detail th:nth-child(5) { width: 26mm; }
.pack .detail th:nth-child(6) { width: 24mm; }
.pack small { font-size: 9.5pt; color: #444; }
.pack .missing { margin-top: 2mm; font-weight: 600; }
.pack .signs { display: grid; grid-template-columns: repeat(auto-fit, minmax(33mm, 1fr)); margin-top: 6mm; border: solid #777; border-width: .3mm 0 0 .3mm; break-inside: avoid; }
.pack .signs div { height: 24mm; padding: 1.4mm 2mm; border: solid #777; border-width: 0 .3mm .3mm 0; }
.pack .disclaimer { margin-top: 5mm; font-size: 9.5pt; color: #444; }
.pack .paste-page { display: grid; grid-auto-rows: 1fr; gap: 6mm; height: 297mm; }
.pack .slip-page { display: flex; flex-direction: column; min-height: 0; }
.pack .slip-page + .slip-page { border-top: .3mm dashed #999; padding-top: 5mm; }
.pack .slip-page header { display: flex; justify-content: space-between; align-items: flex-start; border-bottom: .5mm solid #111; padding-bottom: 1mm; }
.pack .no { font-size: 24pt; font-weight: 700; line-height: 1.2; }
.pack .sum { text-align: right; line-height: 1.2; }
.pack .sum small { display: block; }
.pack .sum b { font-size: 18pt; }
.pack .slip-page .facts { margin: 2.5mm 0; gap: .6mm 8mm; }
.pack .paste { flex: 1; border: .3mm dashed #888; display: grid; place-items: center; color: #999; font-size: 10pt; min-height: 0; }
.pack .slip-page footer { padding: 1.5mm 0 0; margin: 0; max-width: none; text-align: right; font-size: 9.5pt; color: #555; }
@media print {
  .pack .page { width: auto; min-height: 0; padding: 0 .3mm; margin: 0; box-shadow: none; }
  .pack .paste-page { height: 270mm; break-before: page; break-inside: avoid; }
}
`;

/** 可以單獨打開的列印檔。沒有外部資源，也禁止任何連線。 */
export function packDocument(input) {
  return `<!DOCTYPE html>
<html lang="zh-Hant-TW"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'">
<title>${escapeHtml(`${input.project.name} ${input.name}`)}</title>
<style>${PAGE_CSS}${PACK_CSS}
body { margin: 0; background: #ddd; }
.bar { padding: 14px; text-align: center; font: 16px/1.6 "PingFang TC", "Noto Sans TC", "Microsoft JhengHei", sans-serif; }
.bar button { font: inherit; min-height: 44px; padding: 8px 28px; }
@media print { .bar { display: none; } body { background: #fff; } }
</style></head><body>
<div class="bar"><button onclick="print()">列印</button><p>紙張選 A4，縮放選 100%，邊界用預設值。</p></div>
${packBody(input)}
</body></html>`;
}
