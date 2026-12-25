// 量測專用入口：和正式網頁用同一份掃描程式，只是可以指定解碼器。
import { fileToImageData, loadJsQr, loadZxing } from '../web/engine.js';
import { scanImage } from '../web/scan.js';
import { recordFromQr } from '../core/record.js';

const engines = {};
window.benchScan = async (engineName, base64) => {
  engines[engineName] ??= engineName === 'zxing' ? await loadZxing() : loadJsQr();
  const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
  const start = performance.now();
  const image = await fileToImageData(new Blob([bytes], { type: 'image/jpeg' }));
  const { pairs } = await scanImage(image, engines[engineName].read);
  const records = pairs.map((p) => recordFromQr(p).record).filter(Boolean);
  return { ms: performance.now() - start, records };
};
