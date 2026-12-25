// 第一次打開看到的範例。全部虛構，不會存檔也不會上傳。
import { recordFromQr, emptyRecord } from '../core/record.js';
import { demoState } from '../core/state.js';
import { SAMPLE_QR, SAMPLE_CATEGORIES } from './samples.js';

const PURPOSES = ['感測器原型材料', '', '', '研討會識別證', '', ''];
const SOURCE = '虛構範例';
const manual = (record) => ({ ...emptyRecord(), source: SOURCE, ...record });

export const makeDemo = () => demoState({
  project: {
    name: '示範計畫', code: 'DEMO-115-001', buyer: '12345675', from: '2026-08-01', to: '2027-07-31',
    budgets: [
      { category: '材料費', amount: 6000 }, { category: '印刷費', amount: 1300 },
      { category: '差旅費', amount: 4000 }, { category: '雜支', amount: 1500 },
    ],
  },
  past: [
    manual({ number: 'ZZ10000686', date: '2026-10-08', total: 2480, sales: 2362, buyer: '12345675', seller: '00005238', summary: '開發板等 2 項', category: '材料費', purpose: '感測器原型材料' }),
    manual({ number: 'ZZ10000549', date: '2026-12-05', total: 210, sales: 200, buyer: '12345675', seller: '00006790', summary: '瓶裝水', category: '雜支', purpose: '工作會議茶水' }),
    manual({ kind: 'receipt', vendor: '虛構影印社', date: '2026-11-12', total: 860, summary: '講義裝訂', category: '印刷費', purpose: '工作坊講義' }),
  ],
  records: [
    ...SAMPLE_QR.map((qr, i) => ({
      ...recordFromQr(qr, SOURCE).record, category: SAMPLE_CATEGORIES[i], purpose: PURPOSES[i],
    })),
    manual({ kind: 'transport', vehicle: '高鐵', origin: '台北', destination: '台中', date: '2026-12-10', total: 700, category: '差旅費', purpose: '計畫工作會議' }),
  ],
});
