// 建立 DOM 的小工具。文字一律走 textContent，品名裡就算有 HTML 也只會被當成文字。
export function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (value === undefined || value === null || value === false) continue;
    if (key.startsWith('on')) el.addEventListener(key.slice(2), value);
    else if (key === 'value') el.value = value;
    else el.setAttribute(key, value === true ? '' : value);
  }
  el.append(...children.flat().filter((c) => c !== null && c !== undefined && c !== false));
  return el;
}

export async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    // 嵌在別的頁面裡時剪貼簿 API 常被擋，改用舊方法。
    const area = h('textarea', { value: text, 'aria-hidden': 'true', style: 'position:fixed;opacity:0' });
    document.body.append(area);
    area.select();
    let done = false;
    try {
      done = document.execCommand('copy');
    } catch {
      done = false;
    }
    area.remove();
    return done;
  }
}

/** 沙盒頁面不能用 confirm，所以用「再按一次」確認。 */
export function pressTwice(button, question, action) {
  const label = button.textContent;
  let timer = null;
  button.addEventListener('click', () => {
    if (timer === null) {
      button.textContent = question;
      timer = setTimeout(() => { timer = null; button.textContent = label; }, 4000);
      return;
    }
    clearTimeout(timer);
    timer = null;
    button.textContent = label;
    action();
  });
  return button;
}

/** 使用者打的金額。空白代表沒填，看不懂時 ok 為 false。 */
export function parseAmount(text) {
  const clean = text.normalize('NFKC').replace(/[,\s]/g, '');
  if (clean === '') return { ok: true, value: null };
  return /^-?\d+(\.\d+)?$/.test(clean) ? { ok: true, value: Number(clean) } : { ok: false };
}
