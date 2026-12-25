// 統一編號檢查碼。
//
// 算法：八碼分別乘上 1 2 1 2 1 2 4 1，每個乘積把十位數與個位數相加，再全部加總。
// 舊規則要求總和能被 10 整除。統編號碼快用完，新規則放寬成能被 5 整除，
// 所以能通過舊規則的號碼，一定也能通過新規則。
//
// 倒數第二碼（第七碼）是 7 時比較特別：7 × 4 = 28，2 + 8 = 10，
// 這個 10 可以算成 1 或 0，兩種總和只要有一種通過就算對。
//
// 依公開資料實作，未能在財政部網站對照官方原文（見 README「規格依據」），
// 所以檢查碼不對只提醒使用者看紙本，不會擋下匯出。

const WEIGHTS = [1, 2, 1, 2, 1, 2, 4, 1];

export const NO_TAX_ID = '00000000';

const digitSum = (n) => Math.floor(n / 10) + (n % 10);

/**
 * @param {string} id
 * @returns {{ok: true, rule: 'both'|'new-only'} | {ok: false, reason: 'format'|'checksum', message: string}}
 *   rule 為 new-only 表示只符合放寬後的規則，舊系統可能會拒收。
 */
export function checkTaxId(id) {
  if (!/^\d{8}$/.test(id)) {
    return { ok: false, reason: 'format', message: `統一編號要剛好 8 位數字，現在是「${id}」` };
  }
  if (id === NO_TAX_ID) {
    return { ok: false, reason: 'format', message: '8 個 0 代表沒有統一編號，不是有效號碼' };
  }

  const products = [...id].map((digit, i) => Number(digit) * WEIGHTS[i]);
  // 第七碼是 7 時，先當作 0 計，再補上「當作 1」的另一種總和。
  const seventhIsSeven = id[6] === '7';
  if (seventhIsSeven) products[6] = 0;
  const base = products.reduce((sum, p) => sum + digitSum(p), 0);
  const candidates = seventhIsSeven ? [base, base + 1] : [base];

  if (candidates.some((sum) => sum % 10 === 0)) return { ok: true, rule: 'both' };
  if (candidates.some((sum) => sum % 5 === 0)) return { ok: true, rule: 'new-only' };
  return { ok: false, reason: 'checksum', message: `統一編號 ${id} 的檢查碼不對，可能抄錯一碼` };
}
