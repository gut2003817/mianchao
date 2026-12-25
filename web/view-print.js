// 「列印」：預覽報帳包。預覽和下載的檔案用同一份 HTML。
import { PACK_CSS, packBody, packDocument } from '../core/handover.js';
import { changePrefs } from '../core/state.js';
import { worstLevel } from '../core/rules.js';

const $ = (id) => document.getElementById(id);
const PAGE_WIDTH = (210 / 25.4) * 96;
const PREVIEW_LIMIT = 60;

export function createPrintView(app) {
  // 放進 shadow DOM，網頁的樣式和列印的樣式才不會互相影響。
  const shadow = $('preview').attachShadow({ mode: 'open' });
  const canPrint = window.parent === window; // 嵌在別的頁面裡時，瀏覽器會忽略 print()
  let latest = null;

  const fit = () => {
    const zoom = Math.min(1, $('preview').clientWidth / PAGE_WIDTH);
    $('preview').style.setProperty('--zoom', String(zoom || 1));
  };
  new ResizeObserver(fit).observe($('preview'));

  $('print-unit').addEventListener('change', (e) => app.update(changePrefs(app.state(), { unit: e.target.value.trim() })));
  $('print-size').addEventListener('change', (e) => app.update(changePrefs(app.state(), { perPage: Number(e.target.value) })));
  $('print-signers').addEventListener('change', (e) =>
    app.update(changePrefs(app.state(), { signers: e.target.value.split(/[、,，\n]/).map((s) => s.trim()).filter(Boolean).slice(0, 10) })));
  $('print-now').addEventListener('click', () => window.print());
  $('print-file').addEventListener('click', () => app.saveFile('報帳包', 'html', packDocument(latest), 'text/html'));

  return {
    render({ state, project, records, checked, name }) {
      latest = { project, name, records, prefs: state.prefs, printedOn: app.today() };
      $('print-unit').value = state.prefs.unit;
      $('print-size').value = String(state.prefs.perPage);
      $('print-signers').value = state.prefs.signers.join('、');
      $('print-file').disabled = !records.length;
      // 預覽只畫前面幾張，所以張數多時不能直接印這一頁，會少印。
      $('print-now').hidden = !canPrint || !records.length || records.length > PREVIEW_LIMIT;

      const pending = checked.filter((issues) => worstLevel(issues) === 'error').length;
      const notes = [
        !records.length && '這一批還沒有單據',
        pending > 0 && `還有 ${pending} 張標著「要處理」，建議先看完再印`,
        records.length > PREVIEW_LIMIT && `預覽只顯示前 ${PREVIEW_LIMIT} 張，下載的檔案有全部 ${records.length} 張`,
      ].filter(Boolean);
      $('print-warning').hidden = !notes.length;
      $('print-warning').textContent = notes.join('。');

      // packBody 會跳脫所有插進去的值，見 core/handover.js 與它的測試。
      shadow.innerHTML = `<style>${PACK_CSS} .pack { zoom: var(--zoom, 1); } @media print { .pack { zoom: 1; } }</style>${packBody({ ...latest, records: records.slice(0, PREVIEW_LIMIT) })}`;
      fit();
    },
  };
}
