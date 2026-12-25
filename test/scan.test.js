// 用真的 QR 點陣畫成像素，走完「掃描 → 配對 → 解析」。
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { prepareZXingModule, readBarcodes } from 'zxing-wasm/reader';
import jsQRModule from 'jsqr';
import { createJsQrReader, createZxingReader, scanImage } from '../web/scan.js';
import { pairByPosition } from '../core/pair.js';
import { recordFromQr } from '../core/record.js';
import { buildPayload, qrMatrices } from '../tools/fixture.mjs';

prepareZXingModule({
  overrides: { wasmBinary: readFileSync(new URL('../node_modules/zxing-wasm/dist/reader/zxing_reader.wasm', import.meta.url)).buffer },
});
const zxing = createZxingReader(readBarcodes);
const jsqr = createJsQrReader(jsQRModule.default ?? jsQRModule);

function canvas(width, height) {
  return { width, height, data: new Uint8ClampedArray(width * height * 4).fill(255) };
}
function draw(image, matrix, x0, y0, cell) {
  for (let y = 0; y < matrix.size * cell; y += 1) {
    for (let x = 0; x < matrix.size * cell; x += 1) {
      if (matrix.bits[Math.floor(y / cell) * matrix.size + Math.floor(x / cell)] === '1') {
        const o = ((y0 + y) * image.width + x0 + x) * 4;
        image.data.fill(0, o, o + 3);
      }
    }
  }
}
const spec = (n) => ({
  number: `ZZ1000000${n}`, rocDate: '1151103', sales: 100, total: 100 + n, seller: '00000873',
  items: [['乾電池', 1, 50], ['A4 影印紙', 1, 50 + n]], splitAt: 1, // 切在「乾」字中間
});
const picture = (count) => {
  const image = canvas(620, 300 * count);
  for (let n = 0; n < count; n += 1) {
    qrMatrices(buildPayload(spec(n))).forEach((m, i) => draw(image, m, 40 + i * 290, 40 + n * 300, 5));
  }
  return image;
};

for (const [name, reader] of [['zxing', zxing], ['jsQR 備援', jsqr]]) {
  test(`${name}：一張照片兩張發票，左右不會配錯`, async () => {
    const { pairs, orphanRights } = await scanImage(picture(2), reader);
    const records = pairs.map((p) => recordFromQr(p).record).sort((a, b) => a.total - b.total);
    assert.equal(orphanRights, 0);
    assert.deepEqual(records.map((r) => r.total), [100, 101]);
    assert.deepEqual(records.map((r) => r.items.map((i) => i.price)), [[50, 50], [50, 51]]);
    assert.equal(records[0].items[0].name, '乾電池');
  });
}

for (const [name, reader] of [['zxing', zxing], ['jsQR 備援', jsqr]]) {
  test(`${name}：兩張發票買一樣的東西，右側 QR 內容相同，品項都要在`, async () => {
    const image = canvas(620, 600);
    for (const n of [0, 1]) {
      const qr = buildPayload({ ...spec(n), total: 100, items: [['乾電池', 2, 50]], splitAt: 0 });
      qrMatrices(qr).forEach((m, i) => draw(image, m, 40 + i * 290, 40 + n * 300, 5));
    }
    const { pairs } = await scanImage(image, reader);
    assert.deepEqual(pairs.map((p) => recordFromQr(p).record.items.length), [1, 1]);
  });
}

test('沒有 QR 的圖回傳空清單', async () => {
  assert.deepEqual(await scanImage(canvas(200, 200), zxing), { pairs: [], orphanRights: 0, others: 0, found: 0 });
});

const square = (x, y, angle = 0) => {
  const at = (dx, dy) => ({
    x: x + dx * Math.cos(angle) - dy * Math.sin(angle),
    y: y + dx * Math.sin(angle) + dy * Math.cos(angle),
  });
  return { topLeft: at(0, 0), topRight: at(10, 0), bottomLeft: at(0, 10), bottomRight: at(10, 10) };
};
const bytes = (s) => new TextEncoder().encode(s);
const left = bytes('ZZ10000001115110312340000000000000000');

test('配對：照片倒過來拍，右側 QR 會在左側的左邊', () => {
  const codes = [
    { bytes: left, position: square(100, 100, Math.PI) },
    { bytes: bytes('**a'), position: square(85, 100, Math.PI) },
  ];
  assert.equal(pairByPosition(codes).pairs[0].right, codes[1].bytes);
});

test('配對：位置不合理的右側 QR 不硬湊', () => {
  const codes = [
    { bytes: left, position: square(0, 0) },
    { bytes: bytes('**a'), position: square(0, 40) },
    { bytes: bytes('https://example.com'), position: square(60, 60) },
  ];
  const result = pairByPosition(codes);
  assert.equal(result.pairs[0].right, null);
  assert.equal(result.orphanRights, 1);
  assert.equal(result.others, 1);
});
