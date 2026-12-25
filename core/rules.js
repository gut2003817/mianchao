// 報帳前的檢查。只提醒，不替使用者決定能不能報。
//   error：多半會被退，或資料缺漏
//   warn ：請對照紙本
//   info ：知道就好

import { checkTaxId } from './taxid.js';
import { invoicePeriod, isValidIsoDate } from './date.js';
import { KINDS, kindOf } from './kinds.js';

export const DEFAULT_SETTINGS = { buyer: '', from: '', to: '', maxAmount: 100000 };

// QR 金額欄是 8 碼十六進位。超過這個值等於最高位元是 1，常見原因是負數被硬塞進去。
const SIGN_BIT = 0x80000000;

/** 每次開啟都要讓使用者看到，QR 本身不含這些資訊。 */
export const QR_LIMITS_NOTICE =
  'QR 碼看不出發票有沒有作廢或開過折讓，也沒有店名。請以紙本和財政部電子發票整合服務平台的查詢結果為準。';

export const itemsSum = (items) => items.reduce((sum, i) => sum + i.qty * i.price, 0);

function checkFields(r, s) {
  const kind = kindOf(r);
  const isInvoice = kind === 'invoice';
  const found = [];
  const add = (level, field, message) => found.push({ level, field, message });
  // 已有讀取錯誤的欄位不重複抱怨同一件事。
  const alreadyReported = new Set(r.parseIssues.filter((i) => i.level === 'error').map((i) => i.field));

  if (isInvoice && !/^[A-Z]{2}\d{8}$/.test(r.number)) {
    add('error', 'number', r.number ? '發票號碼應該是 2 個大寫英文加 8 位數字' : '還沒填發票號碼');
  }

  if (!alreadyReported.has('date')) {
    if (!isValidIsoDate(r.date)) add('error', 'date', '日期空白或不存在');
    else if (s.from && r.date < s.from) add('error', 'date', `早於計畫開始日 ${s.from}`);
    else if (s.to && r.date > s.to) add('error', 'date', `晚於計畫結束日 ${s.to}`);
  }

  // 收據和車票通常不印買方統編，要不要寫抬頭各校規定不同，所以只有發票檢查。
  if (isInvoice && !alreadyReported.has('buyer')) {
    if (!r.buyer) add('error', 'buyer', '沒有買方統編');
    else {
      const check = checkTaxId(r.buyer);
      // 檢查碼只提醒：算法沒能對照官方原文，不該因此說一張發票有錯。
      if (!check.ok) add(check.reason === 'checksum' ? 'warn' : 'error', 'buyer', `買方${check.message}`);
      if (s.buyer && r.buyer !== s.buyer) add('error', 'buyer', `買方統編不是設定的 ${s.buyer}`);
    }
  }

  if (!alreadyReported.has('seller')) {
    if (!r.seller) {
      if (isInvoice) add('warn', 'seller', '沒有賣方統編');
    }
    else {
      const check = checkTaxId(r.seller);
      if (!check.ok) add('warn', 'seller', `賣方${check.message}`);
    }
  }

  if (!alreadyReported.has('total')) {
    if (r.total === null) add('error', 'total', '還沒填總計金額');
    else if (r.total === 0) add('error', 'total', '總計是 0 元');
    else if (r.total < 0 || r.total >= SIGN_BIT) add('error', 'total', '金額異常，可能是負數或 QR 內容有誤');
    else if (!Number.isInteger(r.total)) add('warn', 'total', '總計不是整數');
    else if (s.maxAmount && r.total > s.maxAmount) {
      add('warn', 'total', `超過你設定的單張 ${s.maxAmount.toLocaleString('en-US')} 元，請再確認`);
    }
  }
  if (r.sales && r.total && r.sales > r.total) add('warn', 'sales', '未稅銷售額比總計還大');

  for (const [field, message] of Object.entries(KINDS[kind].required ?? {})) if (!r[field]) add('error', field, message);
  if (kind === 'foreign') {
    const { foreignAmount, rate, total } = r;
    if (foreignAmount === null || rate === null) add('warn', 'rate', '沒填原幣金額或匯率，沒辦法核對台幣');
    else if (total !== null && Math.abs(foreignAmount * rate - total) > 1) {
      add('warn', 'total', `原幣乘匯率是 ${(Math.round(foreignAmount * rate * 100) / 100).toLocaleString('en-US')} 元，和總計不同，可能含手續費`);
    }
  }
  return found;
}

function checkItems(r) {
  if (!r.items.length || r.total === null) return [];
  const message = (text, level = 'warn') => [{ level, field: 'items', message: text }];

  if (r.totalCount > r.items.length) {
    return message(`品項只記了 ${r.items.length} 項，發票共 ${r.totalCount} 項，所以沒有比對合計`, 'info');
  }
  const sum = itemsSum(r.items);
  // 單價可能有小數，總額以元計，差 1 元以內當作四捨五入。
  const near = (amount) => Math.abs(sum - amount) <= 1;
  if (near(r.total)) return [];
  // 開給公司行號的發票，品項單價常是未稅價。
  if (r.sales && near(r.sales)) return [];

  const shown = Math.round(sum * 100) / 100;
  return message(
    `品項合計 ${shown.toLocaleString('en-US')} 元，和總計不同。可能是折扣、點數折抵沒寫進 QR，或單價為未稅價`,
  );
}

const numberKey = (r) => r.number.trim().toUpperCase();

/** 沒有號碼的單據，用類型、日期、金額和來源當作「長得一樣」的依據。資料不齊就不比。 */
function lookKey(r) {
  if (numberKey(r) || !r.date || !r.total) return '';
  const from = [r.vendor, r.seller, r.vehicle, r.origin, r.destination, r.person].map((v) => v ?? '').join('|');
  return from.replaceAll('|', '') ? [kindOf(r), r.date, r.total, from].join('|') : '';
}

function groupBy(list, keyOf) {
  const groups = new Map();
  list.forEach((item, index) => {
    const key = keyOf(item);
    if (!key) return;
    if (groups.has(key)) groups.get(key).push(index);
    else groups.set(key, [index]);
  });
  return groups;
}

const MAX_LISTED = 5;

/** 字軌會跨年度重複使用，所以號碼相同但期別不同，不能直接說是同一張。 */
function duplicateIssues(records, index, group) {
  if (group.length < 2) return [];
  const period = invoicePeriod(records[index].date);
  // 只列前幾列。同一張貼了上萬次時，每列都寫出上萬個列號會讓頁面當掉。
  const listed = { same: [], other: [] };
  const count = { same: 0, other: 0 };
  for (const i of group) {
    if (i === index) continue;
    const theirs = invoicePeriod(records[i].date);
    const bothInvoices = kindOf(records[index]) === 'invoice' && kindOf(records[i]) === 'invoice';
    const kind = !bothInvoices || (period && theirs && period !== theirs) ? 'other' : 'same';
    count[kind] += 1;
    if (listed[kind].length < MAX_LISTED) listed[kind].push(i + 1);
    // 已經確定是重複，而且列號列滿了，後面不用再看。
    if (listed.same.length === MAX_LISTED && group.length > 1000) {
      count.same = group.length - 1;
      break;
    }
  }
  const rows = (kind) => `${listed[kind].join('、')}${count[kind] > MAX_LISTED ? ' 等多' : ' '}列`;
  const found = [];
  if (count.same) found.push({ level: 'error', field: 'number', message: `和第 ${rows('same')}號碼相同，重複了` });
  if (count.other) {
    found.push({ level: 'warn', field: 'number', message: `和第 ${rows('other')}號碼相同${period && kindOf(records[index]) === 'invoice' ? '但期別不同，請確認日期' : '，請確認是不是同一張'}` });
  }
  return found;
}

const placeText = ({ project, batch, position }) => `「${project ? `${project}，` : ''}${batch}」第 ${position} 張`;

/** 和以前報過的比。同號碼還要看是不是同一期。 */
function pastIssues(record, sameNumber, sameLook) {
  const found = [];
  const period = invoicePeriod(record.date);
  const isOther = ({ record: old }) => {
    const theirs = invoicePeriod(old.date);
    // 收據、車票沒有「期」，流水號各家自編，號碼一樣只能請人看一下。
    if (kindOf(record) !== 'invoice' || kindOf(old) !== 'invoice') return true;
    return Boolean(period && theirs && period !== theirs);
  };
  const same = sameNumber.find((p) => !isOther(p));
  const other = sameNumber.find(isOther);
  if (same) found.push({ level: 'error', field: 'number', message: `在${placeText(same)}報過了，號碼相同` });
  else if (other) found.push({ level: 'warn', field: 'number', message: `和${placeText(other)}號碼相同，請確認是不是同一張` });
  if (sameLook.length) found.push({ level: 'warn', field: 'date', message: `和${placeText(sameLook[0])}的日期、金額、來源都一樣，請確認` });
  return found;
}

/**
 * @param {Array<{record, position, batch, project}>} past 其他批次的單據，用來找以前報過的
 * @returns {Array<Array<{level, field, message}>>} 與 records 同順序的問題清單
 */
export function checkRecords(records, settings = DEFAULT_SETTINGS, past = []) {
  const byNumber = groupBy(records, numberKey);
  const byLook = groupBy(records, lookKey);
  const pastGroups = (keyOf) =>
    new Map([...groupBy(past, (p) => keyOf(p.record))].map(([key, indexes]) => [key, indexes.map((i) => past[i])]));
  const pastByNumber = pastGroups(numberKey);
  const pastByLook = pastGroups(lookKey);
  return records.map((record, index) => {
    const twin = byLook.get(lookKey(record)) ?? [];
    const looksSame = twin.length > 1
      ? [{ level: 'warn', field: 'date', message: `和第 ${twin.filter((i) => i !== index).slice(0, MAX_LISTED).map((i) => i + 1).join('、')} 列的日期、金額、來源都一樣，請確認` }]
      : [];
    return [
      ...record.parseIssues,
      ...duplicateIssues(records, index, byNumber.get(numberKey(record)) ?? []),
      ...pastIssues(record, pastByNumber.get(numberKey(record)) ?? [], pastByLook.get(lookKey(record)) ?? []),
      ...looksSame,
      ...checkFields(record, settings),
      ...checkItems(record),
    ];
  });
}

export function worstLevel(issues) {
  for (const level of ['error', 'warn']) if (issues.some((i) => i.level === level)) return level;
  return 'ok';
}
