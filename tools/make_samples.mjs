// 產生頁面一打開就看到的虛構範例，寫進 web/samples.js。
import { writeFileSync } from 'node:fs';
import { buildPayload } from './fixture.mjs';

const buyer = '12345675';
const specs = [
  { number: 'ZZ10000001', rocDate: '1151103', sales: 460, total: 483, buyer, seller: '00005238',
    items: [['杜邦線一排', 2, 40], ['麵包板', 3, 65], ['USB 傳輸線', 1, 208]] },
  { number: 'ZZ10000138', rocDate: '1151115', sales: 271, total: 285, buyer, seller: '00000873', items: [['A4 影印紙', 3, 95]] },
  { number: 'ZZ10000275', rocDate: '1151120', sales: 171, total: 180, seller: '00002231', items: [['美式咖啡', 3, 60]] },
  { number: 'ZZ10000412', rocDate: '1150722', sales: 333, total: 350, buyer, seller: '00003977', items: [['證件套', 10, 35]] },
  { number: 'ZZ10000549', rocDate: '1151205', sales: 200, total: 210, buyer, seller: '00006790', items: [['瓶裝水', 12, 20]] },
  { number: 'ZZ10000138', rocDate: '1151115', sales: 271, total: 285, buyer, seller: '00000873', items: [['A4 影印紙', 3, 95]] },
];
const text = (bytes) => new TextDecoder().decode(bytes);
// 範例要用文字存，所以切在 ASCII 的位置，讓左右都是完整文字。
const qr = specs.map((s) => {
  const { left, right } = buildPayload({ ...s, splitAt: 0 });
  return { left: text(left), right: text(right) };
});
const categories = ['材料費', '', '雜支', '印刷費', '雜支', ''];

writeFileSync('web/samples.js',
  `// 由 tools/make_samples.mjs 產生，全部是虛構資料。\nexport const SAMPLE_QR = ${JSON.stringify(qr, null, 2)};\n\nexport const SAMPLE_CATEGORIES = ${JSON.stringify(categories)};\n`);
writeFileSync('examples/qr.txt', `# 虛構資料。每行一個 QR，右側接在左側下一行。\n${qr.map((q) => `${q.left}\n${q.right}`).join('\n')}\n`);
