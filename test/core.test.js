import test from 'node:test';
import assert from 'node:assert/strict';
import { checkTaxId } from '../core/taxid.js';
import { invoicePeriod, isValidIsoDate, parseRocDate } from '../core/date.js';
import { classifyQr, parseHexAmount, parseInvoice } from '../core/invoice.js';
import { editRecord, pairInOrder, recordFromQr } from '../core/record.js';
import { buildPayload } from '../tools/fixture.mjs';

const base = {
  number: 'ZZ10000001', rocDate: '1151103', sales: 100, total: 105, buyer: '12345675', seller: '00000873',
  items: [['乾電池', 1, 105]],
};
const parse = (overrides = {}) => parseInvoice(buildPayload({ ...base, ...overrides }));
const text = (bytes) => new TextDecoder().decode(bytes);

test('統編：舊規則與放寬後的規則', () => {
  assert.deepEqual(checkTaxId('00000022'), { ok: true, rule: 'both' }); // 2×4+2 = 10
  assert.deepEqual(checkTaxId('00000013'), { ok: false, reason: 'checksum', message: '統一編號 00000013 的檢查碼不對，可能抄錯一碼' }); // 7
  assert.deepEqual(checkTaxId('00000011'), { ok: true, rule: 'new-only' }); // 5，只有放寬後才算對
});

test('統編：倒數第二碼是 7 時，兩種總和有一種通過就好', () => {
  assert.equal(checkTaxId('00000079').rule, 'both'); // 1 + 9 = 10
  assert.equal(checkTaxId('00000070').rule, 'both'); // 0
  assert.equal(checkTaxId('00000074').rule, 'new-only'); // 1 + 4 = 5
  assert.equal(checkTaxId('00000072').ok, false); // 2 或 3
});

test('統編：放寬規則的代價，抄錯一碼不一定抓得到', () => {
  assert.equal(checkTaxId('12345675').ok, true);
  assert.equal(checkTaxId('12345670').ok, true);
});

test('統編：長度、非數字與 8 個 0 都不算有效', () => {
  for (const id of ['', '1234567', '123456789', '1234567a', '１２３４５６７５', '00000000']) {
    assert.equal(checkTaxId(id).ok, false, id);
  }
});

test('民國日期：閏年與不存在的日期', () => {
  assert.deepEqual(parseRocDate('1130229'), { ok: true, iso: '2024-02-29' });
  assert.equal(parseRocDate('1140229').ok, false);
  assert.equal(parseRocDate('1151301').ok, false);
  assert.equal(parseRocDate('1150431').ok, false);
  assert.equal(parseRocDate('115110').ok, false);
  assert.equal(parseRocDate('0990101').iso, '2010-01-01');
  assert.equal(isValidIsoDate('2100-02-29'), false);
});

test('期別：單數月開始，兩個月一期，跨年不出錯', () => {
  assert.equal(invoicePeriod('2026-11-01'), '115年11-12月');
  assert.equal(invoicePeriod('2026-12-31'), '115年11-12月');
  assert.equal(invoicePeriod('2027-01-01'), '116年01-02月');
  assert.equal(invoicePeriod('壞掉'), '');
});

test('十六進位金額', () => {
  assert.equal(parseHexAmount('0000016B').value, 363);
  assert.equal(parseHexAmount('0000016b').value, 363);
  assert.equal(parseHexAmount('00000000').value, 0);
  assert.equal(parseHexAmount('0000016G').ok, false);
  assert.equal(parseHexAmount('16B').ok, false);
});

test('左 QR：各欄位都放對位置', () => {
  const { invoice, issues } = parse();
  assert.deepEqual(issues, []);
  assert.equal(invoice.number, 'ZZ10000001');
  assert.equal(invoice.date, '2026-11-03');
  assert.equal(invoice.randomCode, '1234');
  assert.equal(invoice.sales, 100);
  assert.equal(invoice.total, 105);
  assert.equal(invoice.buyer, '12345675');
  assert.equal(invoice.seller, '00000873');
  assert.deepEqual(invoice.items, [{ name: '乾電池', qty: 1, price: 105 }]);
});

test('買方 8 個 0 轉成空白', () => {
  assert.equal(parse({ buyer: undefined }).invoice.buyer, '');
});

test('太短、不是發票、誤掃右側，都有各自的說明', () => {
  assert.match(parseInvoice({ left: 'ZZ100000011151103' }).issues[0].message, /77 碼，這段只有 17 碼/);
  assert.match(parseInvoice({ left: 'https://example.com/'.padEnd(90, 'x') }).issues[0].message, /不是發票號碼/);
  assert.match(parseInvoice({ left: '**乾電池:1:105' }).issues[0].message, /右側 QR/);
  assert.equal(parseInvoice({ left: '' }).invoice, null);
});

test('單一欄位壞掉時，其他欄位照樣讀出來並指出是哪一欄', () => {
  const left = text(buildPayload(base).left);
  const broken = `${left.slice(0, 10)}1151332${left.slice(17, 29)}0000ZZZZ${left.slice(37)}`;
  const { invoice, issues } = parseInvoice({ left: broken });
  assert.equal(invoice.date, '');
  assert.equal(invoice.total, null);
  assert.equal(invoice.seller, '00000873');
  assert.deepEqual(issues.filter((i) => i.level === 'error').map((i) => i.field), ['date', 'total']);
});

const manyItems = [['乾電池', 2, 10], ['杜邦線', 1, 45.5], ['麵包板', 3, 65]];
const expectedItems = manyItems.map(([name, qty, price]) => ({ name, qty, price }));

test('右 QR：切在任何一個位元組都能接回來，包含中文字中間', () => {
  const bodyLength = new TextEncoder().encode('乾電池:2:10:杜邦線:1:45.5:麵包板:3:65').length;
  for (let splitAt = 0; splitAt <= bodyLength; splitAt += 1) {
    const { invoice } = parse({ items: manyItems, splitAt });
    assert.deepEqual(invoice.items, expectedItems, `切在第 ${splitAt} 個位元組`);
  }
});

test('右 QR：切在欄位邊界而且兩邊都沒放冒號', () => {
  const left = text(buildPayload({ ...base, items: manyItems, splitAt: 0 }).left);
  const { invoice } = parseInvoice({ left: `${left}乾電池:2:10`, right: '**杜邦線:1:45.5:麵包板:3:65' });
  assert.deepEqual(invoice.items, expectedItems);
});

test('右 QR：開頭多一個冒號、結尾有空白填充也能讀', () => {
  const left = text(buildPayload({ ...base, items: manyItems, splitAt: 0 }).left);
  const { invoice } = parseInvoice({ left: `${left}乾電池:2:10:`, right: '**:杜邦線:1:45.5:麵包板:3:65     ' });
  assert.deepEqual(invoice.items, expectedItems);
});

test('沒有右側 QR 時，說出少了幾項', () => {
  const { left } = buildPayload({ ...base, items: manyItems, splitAt: 20 });
  const { issues } = parseInvoice({ left });
  assert.match(issues[0].message, /QR 說有 3 項，只讀到 1 項，可能是右側 QR 沒拍清楚/);
});

test('右側 QR 只有 ** 是正常的', () => {
  const left = text(buildPayload({ ...base, splitAt: 100 }).left);
  assert.deepEqual(parseInvoice({ left, right: '**' }).issues, []);
});

test('Big5 品名：電池兩字，切在字中間也能還原', () => {
  const big5 = { 電池: [0xb9, 0x71, 0xa6, 0xc0] };
  const encodeName = (name) => Uint8Array.from(big5[name]);
  for (const splitAt of [0, 1, 3, 4, 8]) {
    const { invoice, issues } = parse({ items: [['電池', 1, 105]], encoding: '0', encodeName, splitAt });
    assert.equal(invoice.items[0].name, '電池');
    assert.deepEqual(issues, []);
  }
});

test('標示 Big5 但實際放 UTF-8，仍讀得懂', () => {
  assert.equal(parse({ encoding: '0' }).invoice.items[0].name, '乾電池');
});

test('Base64：只有品名編碼，或右側整段編碼', () => {
  const b64 = (s) => Buffer.from(s).toString('base64');
  const left = text(buildPayload({ ...base, items: manyItems, encoding: '2', splitAt: 0 }).left);
  const perName = `${left}${b64('乾電池')}:2:10:${b64('杜邦線')}:1:45.5:${b64('麵包板')}:3:65`;
  assert.deepEqual(parseInvoice({ left: perName }).invoice.items, expectedItems);
  const block = { left: `${left}${b64('乾電池')}:2:10:`, right: `**${b64('杜邦線:1:45.5:麵包板:3:65')}` };
  assert.deepEqual(parseInvoice(block).invoice.items, expectedItems);
});

test('境外電商：讀出原幣金額，並提醒沒有幣別', () => {
  const header = text(buildPayload(base).left).slice(0, 77);
  const { invoice, issues } = parseInvoice({ left: `${header}:**********:1:1:3:0000000000:0000016B63:Cloud plan:1:363.99` });
  assert.equal(invoice.foreign.total, 363.99);
  assert.deepEqual(invoice.items, [{ name: 'Cloud plan', qty: 1, price: 363.99 }]);
  assert.match(issues[0].message, /原幣金額 363.99.*沒有幣別/);
});

test('自行使用區裡有冒號也不會切錯', () => {
  const left = text(buildPayload(base).left).replace('**********', 'A:1:2:3:4:');
  assert.equal(parseInvoice({ left }).invoice.items[0].name, '乾電池');
});

test('所有品項之後的補充說明會保留，不會變成品項', () => {
  const left = `${text(buildPayload({ ...base, splitAt: 100 }).left)}:謝謝光臨`;
  const { invoice } = parseInvoice({ left });
  assert.equal(invoice.items.length, 1);
  assert.equal(invoice.extra, '謝謝光臨');
});

test('分辨左、右與其他 QR', () => {
  assert.equal(classifyQr(text(buildPayload(base).left)), 'left');
  assert.equal(classifyQr('**'), 'right');
  assert.equal(classifyQr('https://example.com'), 'other');
});

test('清單不保留隨機碼與驗證碼', () => {
  const { record } = recordFromQr(buildPayload(base));
  assert.equal(JSON.stringify(record).includes('TESTSAMPLE'), false);
  assert.equal('randomCode' in record, false);
});

test('改了欄位，那一欄的讀取錯誤就消失，其他的留著', () => {
  const record = { ...recordFromQr(buildPayload(base)).record, parseIssues: [{ field: 'date' }, { field: 'total' }] };
  assert.deepEqual(editRecord(record, 'date', '2026-01-01').parseIssues, [{ field: 'total' }]);
});

test('文字輸入：右側接在左側後面，落單的右側會回報', () => {
  const { left, right } = buildPayload(base);
  const entries = [right, left, right, right].map((data, i) => ({ data, label: `第 ${i + 1} 行` }));
  const { pairs, problems } = pairInOrder(entries);
  assert.equal(pairs.length, 1);
  assert.equal(problems.length, 2);
  assert.match(problems[0], /^第 1 行/);
});
