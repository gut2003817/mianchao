// 清單裡的一列。由 QR 或手動輸入建立，之後都走同一套規則。

import { parseInvoice, classifyQr } from './invoice.js';

export const emptyRecord = () => ({
  kind: 'invoice',
  number: '',
  date: '',
  sales: null,
  total: null,
  buyer: '',
  seller: '',
  summary: '',
  category: '',
  purpose: '',
  vendor: '',
  vehicle: '',
  origin: '',
  destination: '',
  person: '',
  currency: '',
  foreignAmount: null,
  rate: null,
  note: '',
  items: [],
  recordedCount: null,
  totalCount: null,
  parseIssues: [],
  source: '',
});

/** 用品名組出摘要。QR 裡沒有店名，這是最接近「買了什麼」的資訊。 */
export function summarize(items, totalCount) {
  const named = items.filter((item) => item.name);
  if (!named.length) return '';
  const count = Math.max(totalCount ?? 0, items.length);
  return count > 1 ? `${named[0].name}等 ${count} 項` : named[0].name;
}

export function recordFromQr(qr, source = '') {
  const { invoice, issues } = parseInvoice(qr);
  if (!invoice) return { record: null, issues };
  // 隨機碼與驗證碼刻意不留：報帳用不到，留著反而讓別人能拿去查發票明細。
  const { number, date, sales, total, buyer, seller, items, recordedCount, totalCount } = invoice;
  const record = {
    ...emptyRecord(),
    number, date, sales, total, buyer, seller, items, recordedCount, totalCount,
    summary: summarize(items, totalCount),
    parseIssues: issues,
    source,
  };
  return { record, issues };
}

/** 使用者改了某一欄，就不再需要那一欄的讀取錯誤。 */
export function editRecord(record, field, value) {
  return {
    ...record,
    [field]: value,
    parseIssues: record.parseIssues.filter((i) => i.field !== field),
  };
}

/** 去掉行首的空白與 BOM。從文件或試算表複製時常會帶進來，留著就認不出是發票。 */
function trimLead(data) {
  if (typeof data === 'string') return data.trimStart(); // 也會去掉 BOM
  let start = 0;
  for (;;) {
    if ([0x20, 0x09, 0x00].includes(data[start])) start += 1;
    else if (data[start] === 0xef && data[start + 1] === 0xbb && data[start + 2] === 0xbf) start += 3;
    else return data.slice(start);
  }
}

/**
 * 文字輸入沒有位置資訊，約定右側 QR 緊跟在它的左側 QR 後面。
 * @param {Array<{data: string|Uint8Array, label: string}>} entries
 */
export function pairInOrder(entries) {
  const pairs = [];
  const problems = [];
  for (const { data: raw, label } of entries) {
    const data = trimLead(raw);
    const kind = classifyQr(data);
    const last = pairs.at(-1);
    if (kind === 'right') {
      if (last && !last.right) last.right = data;
      else problems.push(`${label}：右側 QR 前面沒有對應的左側 QR，已略過`);
    } else {
      // other 也送去解析，讓使用者看到為什麼不行，而不是默默丟掉。
      pairs.push({ left: data, right: null, label });
    }
  }
  return { pairs, problems };
}
