// 依品項與賣方建議科目和用途。全部在本機比對字詞，沒有用 AI。
// 這裡只提出建議。要不要套用，一律由使用者按。

import { kindOf } from './kinds.js';

// hints 是科目名稱可能包含的字，依序找。各校科目名稱不同，找不到就不建議科目。
// 順序有意義：排前面的先比對，所以「影印紙」要排在「影印」之前。
const RULES = [
  { words: ['掛號', '郵資', '郵票', '郵寄', '快捷', '宅配', '宅急便', '運費', '包裹'], hints: ['郵', '雜支', '業務'], purpose: '寄送計畫文件或物品' },
  { words: ['影印紙', '原子筆', '中性筆', '鉛筆', '白板筆', '螢光筆', '資料夾', '便利貼', '筆記本', '膠帶', '訂書', '證件套', '修正帶', '文具', '信封'], hints: ['文具', '耗材', '雜支', '業務'], purpose: '計畫辦公用文具' },
  { words: ['影印', '列印', '印刷', '裝訂', '海報', '輸出'], hints: ['印刷', '雜支', '業務'], purpose: '印製計畫資料' },
  { words: ['碳粉', '墨水匣', '電池', '隨身碟', '延長線', '滑鼠', '鍵盤', '記憶卡'], hints: ['耗材', '材料', '雜支', '業務'], purpose: '計畫用電腦耗材' },
  { words: ['杜邦線', '麵包板', '傳輸線', '感測', '開發板', '電阻', '模組', '線材', '焊'], hints: ['材料', '耗材', '業務'], purpose: '計畫實作用材料' },
  { words: ['便當', '餐盒', '餐飲', '咖啡', '點心', '茶', '瓶裝水', '礦泉水', '午餐', '晚餐', '餐'], hints: ['餐', '雜支', '業務'], purpose: '會議誤餐或茶水' },
  { words: ['高鐵', '台鐵', '臺鐵', '客運', '捷運', '計程車', '車票', '機票'], hints: ['差旅', '交通', '旅運', '業務'], purpose: '計畫出差交通' },
  { words: ['書籍', '圖書', '專書', '教科書'], hints: ['圖書', '書籍', '材料', '業務'], purpose: '計畫參考書籍' },
  { words: ['cloud', 'hosting', '雲端', '主機', '網域', 'api', 'subscription', '訂閱', '授權'], hints: ['軟體', '雲端', '資訊', '業務', '雜支'], purpose: '計畫用雲端或軟體服務' },
  { words: ['報名費', '註冊費', 'registration'], hints: ['報名', '註冊', '業務', '雜支'], purpose: '參加研討會' },
];

const normalize = (text) => String(text ?? '').toLowerCase().replace(/等 \d+ 項$/, '').replace(/[\s\u3000]+/g, '');

/** 記憶的鍵：品名一把，賣方一把。用固定字首分開，才不會互相撞到。 */
export function memoryKeys(record) {
  const name = normalize(record.items?.[0]?.name || record.summary);
  const shop = normalize(record.seller || record.vendor);
  return { name: name ? `n:${name}` : '', shop: shop ? `s:${shop}` : '' };
}

function matchRule(record) {
  const text = [
    record.summary, record.vendor, record.vehicle,
    ...(record.items ?? []).map((i) => i.name),
    kindOf(record) === 'transport' ? '車票' : '',
  ].join('\n').toLowerCase();
  for (const rule of RULES) {
    // api 這類英文短字要整個字相符，否則 paper、capital 裡面也有。
    const word = rule.words.find((w) => (/^[a-z]+$/.test(w) ? new RegExp(`\\b${w}\\b`).test(text) : text.includes(w)));
    if (word) return { rule, word };
  }
  return null;
}

/**
 * @param {Array<{id, category, purpose}>} memory 使用者以前選過的
 * @returns {{category: string, purpose: string, why: string}|null}
 *   只回傳還空著的欄位。都填好了，或沒有想法，就回傳 null。
 */
export function suggest(record, categories, memory = []) {
  if (record.category && record.purpose) return null;
  const keys = memoryKeys(record);
  const recall = (key) => (key ? memory.find((m) => m.id === key && !m.deleted) : undefined);
  const byName = recall(keys.name);
  const byShop = recall(keys.shop);
  const hit = matchRule(record);
  const byRule = hit && {
    category: hit.rule.hints.map((hint) => categories.find((c) => c.includes(hint))).find(Boolean) ?? '',
    purpose: hit.rule.purpose,
  };

  // 同品名最準。同一家店可能什麼都賣，所以排在字詞規則後面。
  const sources = [[byName, '你上次這樣填'], [byRule, `看到「${hit?.word}」`], [byShop, '同一家店你上次這樣填']];
  const result = { category: '', purpose: '', why: '' };
  for (const [source, why] of sources) {
    if (!source) continue;
    for (const field of ['category', 'purpose']) {
      if (record[field] || result[field] || !source[field]) continue;
      // 換了計畫，科目可能不存在，不能建議一個選不到的。
      if (field === 'category' && !categories.includes(source.category)) continue;
      result[field] = source[field];
      result.why ||= why;
    }
  }
  return result.category || result.purpose ? result : null;
}

const MAX_MEMORY = 500;

/** 記住使用者的選擇。空白不記，免得「清空一格」被當成偏好。 */
export function remember(memory, record) {
  if (!record.category && !record.purpose) return memory;
  const keys = Object.values(memoryKeys(record)).filter(Boolean);
  let next = memory;
  for (const id of keys) {
    const old = next.find((m) => m.id === id && !m.deleted);
    const entry = { id, category: record.category || old?.category || '', purpose: record.purpose || old?.purpose || '' };
    if (old && old.category === entry.category && old.purpose === entry.purpose) continue;
    next = [...next.filter((m) => m.id !== id), entry];
  }
  if (next.length <= MAX_MEMORY) return next;
  // 太多時丟掉最久沒更新的。剛加的還沒有時間，算最新。
  const age = (m) => m.updatedAt ?? Infinity;
  const cutoff = next.map(age).sort((a, b) => b - a)[MAX_MEMORY - 1];
  return next.filter((m) => age(m) >= cutoff);
}
