// 同一張照片可能有好幾張發票，要知道哪個右側 QR 屬於哪個左側 QR。
//
// 規格要求兩個 QR 並排、上緣對齊、大小一致，所以右側 QR 應該落在
// 「左側 QR 的上緣往右延伸」的方向上。用左側 QR 自己的座標系算，照片轉歪也不影響。

import { classifyQr } from './invoice.js';

const center = (p) => ({
  x: (p.topLeft.x + p.topRight.x + p.bottomLeft.x + p.bottomRight.x) / 4,
  y: (p.topLeft.y + p.topRight.y + p.bottomLeft.y + p.bottomRight.y) / 4,
});

/** 把 target 的中心換算成「往右幾個 QR 寬、往下幾個 QR 高」。 */
function offsetInLeftFrame(left, target) {
  const c = center(left);
  const t = center(target);
  const right = { x: left.topRight.x - left.topLeft.x, y: left.topRight.y - left.topLeft.y };
  const down = { x: left.bottomLeft.x - left.topLeft.x, y: left.bottomLeft.y - left.topLeft.y };
  const d = { x: t.x - c.x, y: t.y - c.y };
  const det = right.x * down.y - right.y * down.x;
  if (!det) return null;
  return {
    across: (d.x * down.y - d.y * down.x) / det,
    down: (right.x * d.y - right.y * d.x) / det,
  };
}

/**
 * @param {Array<{bytes: Uint8Array, position: object}>} codes
 * @returns {{pairs: Array<{left, right}>, orphanRights: number, others: number}}
 */
export function pairByPosition(codes) {
  const lefts = codes.filter((c) => classifyQr(c.bytes) === 'left');
  const rights = codes.filter((c) => classifyQr(c.bytes) === 'right');
  const others = codes.length - lefts.length - rights.length;

  const options = [];
  for (const left of lefts) {
    for (const right of rights) {
      const offset = offsetInLeftFrame(left.position, right.position);
      if (!offset) continue;
      const { across, down } = offset;
      // 寬 57mm 的紙上放兩個 15mm 以上的 QR，中心距離大約 1.1 到 2.8 個 QR 寬。
      if (across > 0.9 && across < 3.2 && Math.abs(down) < 0.6) {
        options.push({ left, right, cost: Math.abs(across - 1.5) + Math.abs(down) * 2 });
      }
    }
  }

  // 從最像的開始配，每個 QR 只用一次。
  options.sort((a, b) => a.cost - b.cost);
  const partner = new Map();
  const used = new Set();
  for (const { left, right } of options) {
    if (partner.has(left) || used.has(right)) continue;
    partner.set(left, right);
    used.add(right);
  }

  return {
    pairs: lefts.map((left) => ({ left: left.bytes, right: partner.get(left)?.bytes ?? null })),
    orphanRights: rights.length - used.size,
    others,
  };
}
