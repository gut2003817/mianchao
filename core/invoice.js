// 解析電子發票證明聯的左、右 QR 碼。
// 依據：財政部財政資訊中心「電子發票證明聯一維及二維條碼規格說明」Ver 1.9。
//
// 輸入可以是字串（貼上的文字）或 Uint8Array（解碼器給的原始位元組）。
// 能拿到位元組就用位元組：品名可能是 Big5，而且一個中文字可能被切在兩個 QR 之間，
// 先各自轉成文字再相接，那個字就救不回來了。

import { parseRocDate } from './date.js';
import { NO_TAX_ID } from './taxid.js';

export const HEADER_LENGTH = 77;

const ENCODING_NAMES = { 0: 'Big5', 1: 'UTF-8', 2: 'Base64', 3: '境外電商（UTF-8）' };

// 前 77 碼是固定長度欄位，依序切開。
const HEADER_FIELDS = [
  ['number', 10],
  ['date', 7],
  ['randomCode', 4],
  ['sales', 8],
  ['total', 8],
  ['buyer', 8],
  ['seller', 8],
  ['signature', 24],
];

const utf8 = new TextEncoder();

const toBytes = (input) => (typeof input === 'string' ? utf8.encode(input) : Uint8Array.from(input));

// 規格中的分隔符號與數字都是 ASCII，用 latin1 逐位元組看，不會動到中文。
const toLatin1 = (bytes) => Array.from(bytes, (b) => String.fromCharCode(b)).join('');

function concat(...parts) {
  return Uint8Array.from(parts.flatMap((p) => [...p]));
}

function tryDecode(bytes, label) {
  try {
    return new TextDecoder(label, { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
}

/** 判斷一段 QR 內容是左、右，還是不相干的東西。 */
export function classifyQr(input) {
  const head = toLatin1(toBytes(input).slice(0, 21));
  if (head.startsWith('**')) return 'right';
  if (/^[A-Z]{2}\d{15}/.test(head)) return 'left';
  return 'other';
}

/** 8 碼十六進位金額。 */
export function parseHexAmount(raw) {
  if (!/^[0-9a-fA-F]{8}$/.test(raw)) {
    return { ok: false, message: `金額應該是 8 碼十六進位，讀到「${raw}」` };
  }
  return { ok: true, value: parseInt(raw, 16) };
}

// 境外電商專用的 10 碼：前 8 碼整數、後 2 碼小數，各自轉十六進位。
function parseForeignAmount(raw) {
  if (!/^[0-9a-fA-F]{10}$/.test(raw ?? '')) return null;
  const cents = parseInt(raw.slice(8), 16);
  return cents > 99 ? null : parseInt(raw.slice(0, 8), 16) + cents / 100;
}

const isNumeric = (s) => /^-?\d+(\.\d+)?$/.test(s.trim());

/**
 * 把「品名:數量:單價:品名:數量:單價」切成品項。
 * problems 是讀不懂的段落數，用來比較哪一種接法比較合理。
 */
function splitItems(text) {
  const fields = text.replace(/^:/, '').replace(/:\s*$/, '').split(':');
  if (fields.length === 1 && fields[0].trim() === '') return { items: [], problems: 0, extra: '' };

  const items = [];
  let i = 0;
  while (i + 2 < fields.length && isNumeric(fields[i + 1]) && isNumeric(fields[i + 2])) {
    items.push({ name: fields[i].trim(), qty: Number(fields[i + 1]), price: Number(fields[i + 2]) });
    i += 3;
  }
  // 規格允許在所有品項之後加「補充說明」，所以剩下的先留著，交給呼叫端判斷。
  const extra = fields.slice(i).join(':').trim();
  return { items, problems: extra ? 1 : 0, extra };
}

function decodeBase64(text) {
  const clean = text.trim();
  if (clean.length < 4 || clean.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(clean)) return null;
  const bytes = Uint8Array.from(atob(clean), (c) => c.charCodeAt(0));
  return tryDecode(bytes, 'utf-8') ?? tryDecode(bytes, 'big5');
}

// 官方範例裡，左邊只有品名是 Base64，右邊則是一整段 Base64，兩種都要處理。
const expandBase64Block = (text) => (text.replace(/:$/, '').includes(':') ? text : (decodeBase64(text) ?? text));

function decodeItemText(bytes, encoding) {
  // 有些系統標示 Big5 卻放 UTF-8。中文的 Big5 很少剛好也是合法 UTF-8，所以先試 UTF-8。
  const asUtf8 = tryDecode(bytes, 'utf-8');
  // 少數例外：「聽」的 Big5 剛好也是合法 UTF-8，會變成 ť。標示 Big5 又只解出這類
  // 歐洲字母、沒有半個中文時，相信標示。
  const looksEuropean = asUtf8 !== null && /[\u0080-\u07ff]/.test(asUtf8) && !/[\u0800-\uffff]/.test(asUtf8);
  if (encoding === '0' && looksEuropean) {
    const declared = tryDecode(bytes, 'big5');
    if (declared !== null) return { text: declared, garbled: false };
  }
  if (asUtf8 !== null) return { text: asUtf8, garbled: asUtf8.includes('\uFFFD') };
  const asBig5 = tryDecode(bytes, 'big5');
  if (asBig5 !== null) return { text: asBig5, garbled: encoding !== '0' };
  return { text: new TextDecoder(encoding === '0' ? 'big5' : 'utf-8').decode(bytes), garbled: true };
}

const COLON = 0x3a;

function parseItems(leftBody, rightWhole, encoding, recordedCount) {
  // 左邊以冒號結尾、右邊又以冒號開頭時，只留一個，否則會多出一個空欄位讓後面全部錯位。
  const doubled = leftBody.at(-1) === COLON && rightWhole[0] === COLON;
  const rightBody = doubled ? rightWhole.slice(1) : rightWhole;

  // 規格沒寫左右在哪裡切斷，實務上切點可能在欄位中間，也可能在欄位邊界卻省略冒號。
  // 兩種接法都試，選品項數與 QR 自己宣告的筆數最接近的。
  const joins = rightBody.length
    ? [concat(leftBody, rightBody), concat(leftBody, utf8.encode(':'), rightBody)]
    : [leftBody];

  const texts = joins.map((bytes) => decodeItemText(bytes, encoding));
  if (encoding === '2') {
    const left = expandBase64Block(toLatin1(leftBody)).replace(/:$/, '');
    const right = expandBase64Block(toLatin1(rightBody)).replace(/^:/, '');
    texts.push({ text: right ? `${left}:${right}` : left, garbled: false });
  }

  const candidates = texts.map(({ text, garbled }) => {
    const parsed = splitItems(encoding === '2' ? expandBase64Block(text) : text);
    const distance = Math.abs(parsed.items.length - recordedCount);
    return { ...parsed, garbled, score: distance * 10 + parsed.problems + (garbled ? 5 : 0) };
  });
  const best = candidates.reduce((a, b) => (b.score < a.score ? b : a));

  if (encoding === '2') {
    best.items = best.items.map((item) => ({ ...item, name: decodeBase64(item.name) ?? item.name }));
  }
  return best;
}

const issue = (field, message) => ({ level: 'error', field, message });
const warn = (field, message) => ({ level: 'warn', field, message });

/**
 * @param {{left: string|Uint8Array, right?: string|Uint8Array|null}} qr
 * @returns {{invoice: object|null, issues: Array<{level, field, message}>}}
 *   完全不是發票時 invoice 為 null。個別欄位壞掉時仍回傳其餘欄位，壞的留空，
 *   並在 issues 說明，讓使用者對照紙本補上。
 */
export function parseInvoice({ left, right = null }) {
  const leftBytes = toBytes(left);
  const leftRaw = toLatin1(leftBytes);

  if (leftRaw.startsWith('**')) {
    return { invoice: null, issues: [issue('qr', '這是右側 QR，只有品項。請再掃左側那一個')] };
  }
  if (leftRaw.length < HEADER_LENGTH) {
    return {
      invoice: null,
      issues: [issue('qr', `左側 QR 至少要 77 碼，這段只有 ${leftRaw.length} 碼，可能沒有複製完整`)],
    };
  }

  const raw = {};
  let offset = 0;
  for (const [name, length] of HEADER_FIELDS) {
    raw[name] = leftRaw.slice(offset, offset + length);
    offset += length;
  }

  if (!/^[A-Z]{2}\d{8}$/.test(raw.number)) {
    return {
      invoice: null,
      issues: [issue('number', `開頭不是發票號碼（2 個大寫英文加 8 位數字），讀到「${raw.number}」`)],
    };
  }

  const issues = [];
  const invoice = {
    number: raw.number,
    date: '',
    randomCode: raw.randomCode,
    sales: null,
    total: null,
    buyer: '',
    seller: '',
    items: [],
    recordedCount: null,
    totalCount: null,
    encoding: null,
    extra: '',
    foreign: null,
  };

  const date = parseRocDate(raw.date);
  if (date.ok) invoice.date = date.iso;
  else issues.push(issue('date', date.message));

  for (const [field, label] of [['sales', '銷售額'], ['total', '總計']]) {
    const amount = parseHexAmount(raw[field]);
    if (amount.ok) invoice[field] = amount.value;
    else issues.push(issue(field, `${label}讀不懂：${amount.message}`));
  }

  for (const [field, label] of [['buyer', '買方統編'], ['seller', '賣方統編']]) {
    if (!/^\d{8}$/.test(raw[field])) {
      issues.push(issue(field, `${label}應該是 8 位數字，讀到「${raw[field]}」`));
    } else if (raw[field] !== NO_TAX_ID) {
      invoice[field] = raw[field];
    }
  }

  parseExtension(leftBytes, leftRaw, right, invoice, issues);
  return { invoice, issues };
}

// 第 77 碼之後：:自行使用區:已記載筆數:總筆數:編碼參數:品項
function parseExtension(leftBytes, leftRaw, right, invoice, issues) {
  if (leftRaw.length === HEADER_LENGTH) {
    issues.push(warn('items', 'QR 裡沒有品項資料，請自行填寫品名'));
    return;
  }
  // 自行使用區固定 10 碼，用長度比對，內容就算有冒號也不會切錯。
  const m = /^:([\s\S]{10}):(\d+):(\d+):([0-3])(?::|$)/.exec(leftRaw.slice(HEADER_LENGTH));
  if (!m) {
    issues.push(warn('items', '第 77 碼之後的格式不符規格，品項略過，請自行填寫品名'));
    return;
  }
  invoice.recordedCount = Number(m[2]);
  invoice.totalCount = Number(m[3]);
  invoice.encoding = ENCODING_NAMES[m[4]];
  let bodyStart = HEADER_LENGTH + m[0].length;

  if (m[4] === '3') {
    // 規格把兩個外幣金額排在編碼參數之後，但沒有給完整範例，位置是依欄位順序推得。
    const foreign = /^([0-9a-fA-F]{10}):([0-9a-fA-F]{10})(?::|$)/.exec(leftRaw.slice(bodyStart));
    const total = parseForeignAmount(foreign?.[2]);
    if (foreign) bodyStart += foreign[0].length;
    invoice.foreign = { total };
    issues.push(
      warn(
        'total',
        total === null
          ? '境外電商發票的外幣金額讀不出來，請依紙本填寫'
          : `境外電商發票，原幣金額 ${total}。QR 沒有幣別也沒有台幣金額，請自行換算填寫`,
      ),
    );
  }

  let rightBytes = right ? toBytes(right) : new Uint8Array();
  if (rightBytes.length) {
    if (toLatin1(rightBytes.slice(0, 2)) === '**') rightBytes = rightBytes.slice(2);
    else {
      issues.push(warn('items', '右側 QR 應該以 ** 開頭，這段不是，已略過'));
      rightBytes = new Uint8Array();
    }
  }

  // 沒有補字的右側 QR 常會用空白填滿，去掉才不會被當成品名。
  const parsed = parseItems(leftBytes.slice(bodyStart), trimPadding(rightBytes), m[4], invoice.recordedCount);
  invoice.items = parsed.items;

  // 右側沒讀到時，最後一個字被切一半是正常的，下面會說明少了幾項，不必再說亂碼。
  const missingRight = !rightBytes.length && parsed.items.length < invoice.recordedCount;
  if (parsed.garbled && !missingRight) issues.push(warn('items', '品名編碼無法正確還原，請對照紙本'));

  if (parsed.items.length < invoice.recordedCount) {
    issues.push(
      warn(
        'items',
        `QR 說有 ${invoice.recordedCount} 項，只讀到 ${parsed.items.length} 項` +
          (rightBytes.length ? '，有些品項格式讀不懂' : '，可能是右側 QR 沒拍清楚'),
      ),
    );
  } else {
    invoice.extra = parsed.extra;
  }
}

function trimPadding(bytes) {
  let start = 0;
  let end = bytes.length;
  while (start < end && bytes[start] === 0x20) start += 1;
  while (end > start && (bytes[end - 1] === 0x20 || bytes[end - 1] === 0x00)) end -= 1;
  return bytes.slice(start, end);
}
