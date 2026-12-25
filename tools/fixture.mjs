// 產生虛構發票的 QR 內容。測試、範例與樣張圖片共用。
// 號碼一律用 ZZ 字軌開頭，賣方統編用 0000 開頭，避免看起來像真的發票。

import QRCode from 'qrcode';

const utf8 = (s) => new TextEncoder().encode(s);
const hex = (n) => n.toString(16).toUpperCase().padStart(8, '0');

export const SELLERS = [
  ['00000873', '假想文具行'], ['00001649', '不存在五金'], ['00002231', '虛構咖啡'],
  ['00003977', '示範書店'], ['00005238', '樣張電子材料'], ['00006790', '測試便利站'],
];

/** 品項用 Uint8Array 相接，才能模擬中文字被切在兩個 QR 之間。 */
export function buildPayload({
  number, rocDate, sales, total, buyer = '00000000', seller, items,
  encoding = '1', totalCount = items.length, encodeName = utf8, splitAt = null, signature,
}) {
  const header = `${number}${rocDate}1234${hex(sales)}${hex(total)}${buyer}${seller}${signature ?? 'TESTSAMPLETESTSAMPLE00=='}`;
  const head = utf8(`${header}:**********:${items.length}:${totalCount}:${encoding}:`);
  const body = Uint8Array.from(
    items.flatMap(([name, qty, price], i) => [...(i ? utf8(':') : []), ...encodeName(name), ...utf8(`:${qty}:${price}`)]),
  );
  const cut = splitAt ?? Math.min(body.length, Math.max(0, 130 - head.length));
  return {
    left: Uint8Array.from([...head, ...body.slice(0, cut)]),
    right: Uint8Array.from([...utf8('**'), ...body.slice(cut)]),
  };
}

/** 規格要求版本 6 以上、容錯 L 以上，左右大小一致。 */
export function qrMatrices({ left, right }) {
  const make = (bytes, version) =>
    QRCode.create([{ data: bytes, mode: 'byte' }], { errorCorrectionLevel: 'L', version });
  const needed = Math.max(...[left, right].map((b) => QRCode.create([{ data: b, mode: 'byte' }], { errorCorrectionLevel: 'L' }).version), 6);
  return [left, right].map((bytes) => {
    const { modules } = make(bytes, needed);
    return { size: modules.size, bits: Array.from(modules.data, (v) => (v ? 1 : 0)).join('') };
  });
}
