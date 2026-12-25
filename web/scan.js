// 從影像像素找出 QR 碼。這一層不碰 DOM，所以 Node 測試和瀏覽器跑的是同一份。

import { classifyQr } from '../core/invoice.js';
import { pairByPosition } from '../core/pair.js';

/** @typedef {{bytes: Uint8Array, position: object}} Code */

/** 主要的解碼器：zxing-cpp 的 WebAssembly 版，一次能找出多個 QR。 */
export function createZxingReader(readBarcodes) {
  return async (image) => {
    const results = await readBarcodes(image, {
      formats: ['QRCode'],
      tryHarder: true,
      tryRotate: true,
      tryInvert: false,
      tryDownscale: true,
      maxNumberOfSymbols: 60,
    });
    return results.filter((r) => r.isValid).map((r) => ({ bytes: r.bytes, position: r.position }));
  };
}

/**
 * 備援：純 JavaScript 的 jsQR。
 * 它假設畫面裡只有一個 QR。發票有左右兩個，六個定位點混在一起，整張丟進去連清楚的照片都讀不到。
 * 所以改用重疊的小方塊逐格掃，讓每一格大致只裝得下一個 QR。
 */
export function createJsQrReader(jsQR) {
  return async (image) => {
    const codes = [];
    for (const fraction of [0.4, 0.25]) {
      const size = Math.round(image.width * fraction);
      for (const tile of tiles(image, size)) {
        const hit = jsQR(tile.data, tile.width, tile.height, { inversionAttempts: 'dontInvert' });
        if (!hit?.binaryData.length) continue;
        const move = (point) => ({ x: point.x + tile.x, y: point.y + tile.y });
        const { topLeftCorner, topRightCorner, bottomLeftCorner, bottomRightCorner } = hit.location;
        const bytes = Uint8Array.from(hit.binaryData);
        addCode(codes, {
          bytes,
          position: {
            topLeft: move(topLeftCorner), topRight: move(topRightCorner),
            bottomLeft: move(bottomLeftCorner), bottomRight: move(bottomRightCorner),
          },
        });
      }
      if (isComplete(codes)) break;
    }
    return codes;
  };
}

function* tiles(image, size) {
  const step = Math.max(1, Math.round(size / 3));
  // 最後一格貼齊邊界，邊緣才不會漏掉。
  const starts = (length) => {
    const list = [];
    for (let v = 0; v + size < length; v += step) list.push(v);
    return [...list, Math.max(0, length - size)];
  };
  for (const y of starts(image.height)) {
    for (const x of starts(image.width)) {
      const width = Math.min(size, image.width - x);
      const height = Math.min(size, image.height - y);
      const data = new Uint8ClampedArray(width * height * 4);
      for (let row = 0; row < height; row += 1) {
        const from = ((y + row) * image.width + x) * 4;
        data.set(image.data.subarray(from, from + width * 4), row * width * 4);
      }
      yield { data, width, height, x, y };
    }
  }
}

/** 放大並轉灰階。小圖裡每個黑白格不到 2 像素時，放大後比較容易辨識。 */
export function enlarge(image, factor) {
  const width = Math.round(image.width * factor);
  const height = Math.round(image.height * factor);
  const gray = new Float32Array(image.width * image.height);
  for (let i = 0; i < gray.length; i += 1) {
    gray[i] = image.data[i * 4] * 0.299 + image.data[i * 4 + 1] * 0.587 + image.data[i * 4 + 2] * 0.114;
  }
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y += 1) {
    const sy = Math.max(0, Math.min(image.height - 1, (y + 0.5) / factor - 0.5));
    const y0 = Math.floor(sy);
    const y1 = Math.min(image.height - 1, y0 + 1);
    const fy = sy - y0;
    for (let x = 0; x < width; x += 1) {
      const sx = Math.max(0, Math.min(image.width - 1, (x + 0.5) / factor - 0.5));
      const x0 = Math.floor(sx);
      const x1 = Math.min(image.width - 1, x0 + 1);
      const fx = sx - x0;
      const top = gray[y0 * image.width + x0] * (1 - fx) + gray[y0 * image.width + x1] * fx;
      const bottom = gray[y1 * image.width + x0] * (1 - fx) + gray[y1 * image.width + x1] * fx;
      const v = top * (1 - fy) + bottom * fy;
      const o = (y * width + x) * 4;
      data[o] = v;
      data[o + 1] = v;
      data[o + 2] = v;
      data[o + 3] = 255;
    }
  }
  return { data, width, height };
}

const middle = ({ topLeft: a, bottomRight: b }) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);

/**
 * 重複掃描會多次讀到同一個 QR，只留一個。
 * 內容和位置都相同才算同一個：兩張發票買一樣的東西時，右側 QR 的內容會完全相同，
 * 只比內容就會讓其中一張少掉品項。
 */
function addCode(codes, code) {
  const { topLeft, bottomRight } = code.position;
  const near = distance(topLeft, bottomRight) / 3;
  const seen = codes.some((c) =>
    c.bytes.length === code.bytes.length
    && distance(middle(c.position), middle(code.position)) < near
    && c.bytes.every((b, i) => b === code.bytes[i]));
  if (!seen) codes.push(code);
}

const scalePosition = (position, factor) =>
  Object.fromEntries(
    ['topLeft', 'topRight', 'bottomLeft', 'bottomRight'].map((k) => [
      k,
      { x: position[k].x / factor, y: position[k].y / factor },
    ]),
  );

const MAX_ENLARGED_PIXELS = 12_000_000;

/**
 * 先用原圖掃。左右沒湊齊才放大再掃，多數照片只要一次就好。
 * @returns {Promise<{pairs, orphanRights, others, found}>}
 */
export async function scanImage(image, reader) {
  const codes = [];
  const collect = (list, factor) => {
    for (const { bytes, position } of list) addCode(codes, { bytes, position: scalePosition(position, factor) });
  };
  collect(await reader(image), 1);

  if (!isComplete(codes)) {
    for (const factor of [2, 3]) {
      if (image.width * image.height * factor * factor > MAX_ENLARGED_PIXELS) break;
      collect(await reader(enlarge(image, factor)), factor);
      if (isComplete(codes)) break;
    }
  }
  return { ...pairByPosition(codes), found: codes.length };
}

function isComplete(codes) {
  const lefts = codes.filter((c) => classifyQr(c.bytes) === 'left').length;
  const rights = codes.filter((c) => classifyQr(c.bytes) === 'right').length;
  return lefts > 0 && lefts === rights;
}
