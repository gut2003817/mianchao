// 外面的環境提供的能力：Claude artifact 的私人雲端與下載。
// 沒有這個環境（例如直接打開檔案）時全部回 null，頁面照樣能用。

import { h } from './dom.js';

const use = async (name) => {
  try {
    return (await window.claude?.use?.(name)) ?? null;
  } catch {
    return null;
  }
};

/** 只有本人讀得到的集合。可能很久才有答案，呼叫端不要等它才開始畫。 */
export async function privateCollection() {
  const [db, user] = await Promise.all([use('db'), use('user')]);
  if (!db || !user) return null;
  try {
    const id = await user.id();
    return id ? db.collection(`data/users/${id}`) : null;
  } catch {
    return null;
  }
}

// 先在背景問，按下載時才不用等。
let downloads = null;
const asked = use('downloads').then((found) => { downloads = found; });

const FAILURES = {
  declined: '你取消了下載，檔案沒有存',
  rate_limited: '還有一個下載視窗沒處理，或剛剛試太多次，請等一下再按',
  too_large: '檔案太大，這裡存不了',
  host_unavailable: '這個 App 不能存檔，請改用電腦的瀏覽器打開',
};

/** @returns {Promise<string>} 要告訴使用者的話 */
export async function saveFile(filename, content, type) {
  const blob = new Blob([content], { type });
  if (!downloads && window.claude?.use) {
    await Promise.race([asked, new Promise((resolve) => { setTimeout(resolve, 1500); })]);
  }
  if (downloads) {
    try {
      await downloads.save({ filename, data: blob });
      return `已存成「${filename}」`;
    } catch (error) {
      return FAILURES[error?.code] ?? '這裡不能下載，請改用複製';
    }
  }
  try {
    const url = URL.createObjectURL(blob);
    h('a', { href: url, download: filename }).click();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
    return '已送出下載。沒看到檔案的話，請改用複製';
  } catch {
    return '這裡不能下載，請改用複製';
  }
}
