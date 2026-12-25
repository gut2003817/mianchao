// 單據類型。欄位隨類型改變，畫面、檢查和匯出都看這一張表，要加新類型只改這裡。

export const FIELDS = {
  number: { label: '單據號碼' },
  date: { label: '日期', type: 'date' },
  total: { label: '總計（台幣）', amount: true },
  sales: { label: '未稅金額', amount: true },
  buyer: { label: '買方統編', inputmode: 'numeric' },
  seller: { label: '賣方統編', inputmode: 'numeric' },
  vendor: { label: '店家名稱' },
  vehicle: { label: '交通工具', placeholder: '高鐵、台鐵、客運' },
  origin: { label: '起站' },
  destination: { label: '到站' },
  person: { label: '搭乘人' },
  currency: { label: '幣別', placeholder: 'USD' },
  foreignAmount: { label: '原幣金額', amount: true },
  rate: { label: '匯率', amount: true },
};

export const KINDS = {
  invoice: {
    label: '發票', numberLabel: '發票號碼',
    fields: ['number', 'date', 'total', 'sales', 'buyer', 'seller', 'vendor'],
  },
  receipt: {
    label: '收據', numberLabel: '收據號碼（沒有可空白）',
    fields: ['vendor', 'date', 'total', 'seller', 'number'],
    required: { vendor: '還沒填店家名稱' },
  },
  transport: {
    label: '交通票', numberLabel: '票號（沒有可空白）',
    fields: ['vehicle', 'date', 'origin', 'destination', 'total', 'person', 'number'],
    required: { vehicle: '還沒填交通工具', origin: '還沒填起站', destination: '還沒填到站' },
  },
  foreign: {
    label: '國外單據', numberLabel: '單據號碼',
    fields: ['vendor', 'date', 'currency', 'foreignAmount', 'rate', 'total', 'number'],
    required: { vendor: '還沒填店家名稱', currency: '還沒填幣別' },
  },
  other: {
    label: '其他', numberLabel: '單據號碼（沒有可空白）',
    fields: ['vendor', 'date', 'total', 'number'],
  },
};

/** 舊資料和命令列沒有 kind，一律當發票。 */
export const kindOf = (record) => (Object.hasOwn(KINDS, record.kind ?? '') ? record.kind : 'invoice');

export const fieldLabel = (kind, field) => (field === 'number' ? KINDS[kind].numberLabel : FIELDS[field].label);

/** 一句話說明單據來自哪裡：店名、路線，或賣方統編。 */
export function sourceText(record) {
  if (kindOf(record) === 'transport') {
    const route = [record.origin, record.destination].filter(Boolean).join('到');
    return [record.vehicle, route].filter(Boolean).join(' ');
  }
  return record.vendor || (record.seller ? `統編 ${record.seller}` : '');
}

/** 清單和列印要顯示的內容。沒寫摘要時，用路線或店名代替。 */
export const describe = (record) => record.summary || sourceText(record);
