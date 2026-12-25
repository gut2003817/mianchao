// 日期一律存成 YYYY-MM-DD 字串。
// 不用 Date 物件保存，是因為時區換算會讓發票日期差一天。

const pad = (n, width = 2) => String(n).padStart(width, '0');

const isLeap = (y) => (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;

function daysInMonth(year, month) {
  if (month === 2) return isLeap(year) ? 29 : 28;
  return [4, 6, 9, 11].includes(month) ? 30 : 31;
}

export function isValidIsoDate(iso) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso ?? '');
  if (!m) return false;
  const [year, month, day] = m.slice(1).map(Number);
  return month >= 1 && month <= 12 && day >= 1 && day <= daysInMonth(year, month);
}

/** 民國年月日 7 碼，例如 1151103，轉成 2026-11-03。 */
export function parseRocDate(raw) {
  if (!/^\d{7}$/.test(raw)) {
    return { ok: false, message: `日期應該是 7 位數字，讀到「${raw}」` };
  }
  const iso = `${pad(Number(raw.slice(0, 3)) + 1911, 4)}-${raw.slice(3, 5)}-${raw.slice(5, 7)}`;
  if (!isValidIsoDate(iso)) {
    return { ok: false, message: `日期「${raw}」不存在，請對照紙本` };
  }
  return { ok: true, iso };
}

/** 統一發票兩個月一期，單數月開始。 */
export function invoicePeriod(iso) {
  if (!isValidIsoDate(iso)) return '';
  const rocYear = Number(iso.slice(0, 4)) - 1911;
  const month = Number(iso.slice(5, 7));
  const start = month % 2 === 1 ? month : month - 1;
  return `${rocYear}年${pad(start)}-${pad(start + 1)}月`;
}
