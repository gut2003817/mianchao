// 產生樣張用的虛構發票資料與 QR 點陣，給 make_images.py 畫圖。
import { mkdirSync, writeFileSync } from 'node:fs';
import { buildPayload, qrMatrices, SELLERS } from './fixture.mjs';

const GOODS = [
  ['乾電池三號四入', 89], ['A4 影印紙', 95], ['白板筆', 25], ['杜邦線一排', 40], ['麵包板', 65],
  ['便利貼', 35], ['資料夾', 18], ['瓶裝水', 20], ['USB 傳輸線', 150], ['熱熔膠條', 55], ['美式咖啡', 60],
];

// 固定種子，每次產生的樣張都一樣，量測才能重現。
let seed = 20261224;
const random = () => {
  seed = (seed * 1103515245 + 12345) % 2147483648;
  return seed / 2147483648;
};
const pick = (list) => list[Math.floor(random() * list.length)];

const invoices = Array.from({ length: 40 }, (_, i) => {
  const [seller, shop] = pick(SELLERS);
  const items = Array.from({ length: 1 + Math.floor(random() * 6) }, () => {
    const [name, price] = pick(GOODS);
    return [name, 1 + Math.floor(random() * 4), price];
  });
  const total = items.reduce((sum, [, qty, price]) => sum + qty * price, 0);
  const month = 1 + Math.floor(random() * 12);
  const day = 1 + Math.floor(random() * 28);
  const spec = {
    number: `ZZ${String(10000001 + i * 137)}`,
    rocDate: `115${String(month).padStart(2, '0')}${String(day).padStart(2, '0')}`,
    sales: Math.round(total / 1.05),
    total,
    buyer: random() < 0.7 ? '12345675' : '00000000',
    seller,
    items,
  };
  const payload = buildPayload(spec);
  return { ...spec, shop, matrices: qrMatrices(payload) };
});

const out = process.argv[2] ?? 'bench/payloads.json';
mkdirSync(out.replace(/\/[^/]*$/, ''), { recursive: true });
writeFileSync(out, JSON.stringify(invoices));
console.log(`${invoices.length} 張虛構發票寫到 ${out}`);
