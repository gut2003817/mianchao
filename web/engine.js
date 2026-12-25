// 載入 QR 解碼器。兩個函式庫都已內嵌在頁面裡，不會連線下載。
// WebAssembly 可能被瀏覽器或嵌入環境的安全政策擋掉，那時改用純 JavaScript 的 jsQR。

import { prepareZXingModule, readBarcodes } from 'zxing-wasm/reader';
import wasmBytes from 'zxing-wasm/reader/zxing_reader.wasm';
import jsQR from 'jsqr';
import { createJsQrReader, createZxingReader } from './scan.js';

export async function loadZxing() {
  await prepareZXingModule({ overrides: { wasmBinary: wasmBytes.buffer }, fireImmediately: true });
  return { name: 'zxing', read: createZxingReader(readBarcodes) };
}

export const loadJsQr = () => ({ name: 'jsqr', read: createJsQrReader(jsQR) });

let engine;
export function getEngine() {
  engine ??= loadZxing().catch(() => loadJsQr());
  return engine;
}

const MAX_SIDE = 4000;

/** 照片檔轉成像素。手機照片的方向資訊要套用，否則直拍會變橫的。 */
export async function fileToImageData(file) {
  const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
  const ratio = Math.min(1, MAX_SIDE / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(bitmap.width * ratio));
  canvas.height = Math.max(1, Math.round(bitmap.height * ratio));
  const context = canvas.getContext('2d', { willReadFrequently: true });
  // 透明背景的 PNG 會被當成黑色，先鋪白底。
  context.fillStyle = '#fff';
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  return context.getImageData(0, 0, canvas.width, canvas.height);
}
