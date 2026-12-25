// 金額的加總、顯示與中文大寫。

const DIGITS = '零壹貳參肆伍陸柒捌玖';
const SMALL = ['', '拾', '佰', '仟'];
const BIG = ['', '萬', '億', '兆'];

/** 小數直接相加會有 0.1 + 0.2 的誤差，每次都收到分。 */
export const addMoney = (a, b) => Math.round((a + b) * 100) / 100;

export const formatMoney = (n) => n.toLocaleString('en-US');

/** 四位一組。前面有補零時由呼叫端處理。 */
function group(n) {
  let text = '';
  let gap = false;
  for (let i = 3; i >= 0; i -= 1) {
    const digit = Math.floor(n / 10 ** i) % 10;
    if (digit === 0) {
      gap = text !== '';
      continue;
    }
    text += `${gap ? '零' : ''}${DIGITS[digit]}${SMALL[i]}`;
    gap = false;
  }
  return text;
}

/** 1050 變成「壹仟零伍拾元整」。超出能精確表示的範圍時回傳空字串，不要印出錯的字。 */
export function toChineseAmount(amount) {
  const cents = Math.round(Math.abs(amount) * 100);
  if (!Number.isSafeInteger(cents)) return '';
  let yuan = Math.floor(cents / 100);
  const groups = [];
  while (yuan > 0) {
    groups.push(yuan % 10000);
    yuan = Math.floor(yuan / 10000);
  }
  let text = '';
  let gap = false;
  for (let i = groups.length - 1; i >= 0; i -= 1) {
    if (groups[i] === 0) {
      gap = true;
      continue;
    }
    // 中間整組是零，或這一組不滿四位，都要補一個「零」。
    if (text && (gap || groups[i] < 1000)) text += '零';
    text += group(groups[i]) + BIG[i];
    gap = false;
  }
  const jiao = Math.floor(cents / 10) % 10;
  const fen = cents % 10;
  let tail = '整';
  if (jiao || fen) tail = `${jiao ? `${DIGITS[jiao]}角` : '零'}${fen ? `${DIGITS[fen]}分` : '整'}`;
  return `${amount < 0 && cents ? '負' : ''}${text || '零'}元${tail}`;
}
