"""把虛構發票畫成樣張，再加上拍照常見的狀況。

樣張刻意不像真的發票：沒有財政部標誌，滿版印「測試樣張」，號碼是 ZZ 字軌。
尺寸以 10 像素 = 1 公釐為基準，QR 依規格做成 15 公釐以上。
"""
import json
import sys
from pathlib import Path

import cv2
import numpy as np
from PIL import Image, ImageDraw, ImageFont

FONT = "/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc"
TC = 3  # NotoSansCJK 字型集裡的繁體中文
PX = 10
rng = np.random.default_rng(20261224)


def font(size):
    return ImageFont.truetype(FONT, size, index=TC)


def draw_qr(matrix, side):
    n = matrix["size"]
    bits = np.array([int(c) for c in matrix["bits"]], np.uint8).reshape(n, n)
    img = np.where(bits == 1, 25, 255).astype(np.uint8)
    return Image.fromarray(cv2.resize(img, (side, side), interpolation=cv2.INTER_NEAREST))


def draw_receipt(inv, qr_mm=17):
    img = Image.new("RGB", (57 * PX, 90 * PX), "white")
    d = ImageDraw.Draw(img)
    for y in range(-20, 900, 150):
        d.text((285, y + 60), "測試樣張　測試樣張", font=font(46), fill=(222, 222, 222), anchor="mm")
    d.text((285, 50), inv["shop"], font=font(44), fill="black", anchor="mm")
    d.text((285, 120), "測試樣張 不是發票", font=font(48), fill="black", anchor="mm")
    d.text((285, 190), f'{inv["number"][:2]}-{inv["number"][2:]}', font=font(54), fill="black", anchor="mm")
    d.text((40, 250), f'{inv["rocDate"]}　虛構資料', font=font(28), fill="black")
    d.text((40, 300), f'總計 {inv["total"]}', font=font(28), fill="black")
    side = qr_mm * PX
    # 間距至少留各 2 公釐的空白，兩個 QR 上緣對齊。
    left_x = (570 - side * 2) // 3
    for i, m in enumerate(inv["matrices"]):
        img.paste(draw_qr(m, side).convert("RGB"), (left_x + i * (side + left_x), 430))
    d.text((285, 430 + side + 60), "程式產生的測試圖，不能報帳", font=font(28), fill="black", anchor="mm")
    return np.array(img)


def on_desk(receipt, pad=90):
    """放到有紋理的桌面上，QR 周圍才不會永遠是乾淨白底。"""
    h, w = receipt.shape[:2]
    canvas = np.full((h + pad * 2, w + pad * 2, 3), rng.integers(70, 190, 3), np.float32)
    grain = cv2.GaussianBlur(rng.normal(0, 60, canvas.shape[:2]).astype(np.float32), (0, 0), 5)
    canvas += grain[..., None]
    canvas = np.clip(canvas, 0, 255).astype(np.uint8)
    canvas[pad:pad + h, pad:pad + w] = receipt
    return canvas


def warp(img, corners):
    h, w = img.shape[:2]
    src = np.float32([[0, 0], [w, 0], [w, h], [0, h]])
    dst = np.float32(corners)
    dst -= dst.min(0)
    size = tuple(int(v) + 1 for v in dst.max(0))
    return cv2.warpPerspective(img, cv2.getPerspectiveTransform(src, dst), size, borderValue=(110, 110, 110))


def rotate(img, deg):
    h, w = img.shape[:2]
    a = np.deg2rad(deg)
    r = np.array([[np.cos(a), -np.sin(a)], [np.sin(a), np.cos(a)]])
    return warp(img, np.array([[0, 0], [w, 0], [w, h], [0, h]]) @ r.T)


def perspective(img, amount):
    h, w = img.shape[:2]
    a = amount
    return warp(img, [[w * a, h * a * 0.4], [w * (1 - a * 0.3), 0], [w, h], [0, h * (1 - a * 0.2)]])


def blur(img, sigma):
    return cv2.GaussianBlur(img, (0, 0), sigma)


def motion(img, length):
    k = np.zeros((length, length), np.float32)
    k[length // 2] = 1 / length
    return cv2.filter2D(img, -1, k)


def shadow(img, strength):
    h, w = img.shape[:2]
    y, x = np.mgrid[0:h, 0:w].astype(np.float32)
    edge = 1 / (1 + np.exp(-(x / w + y / h * 0.6 - rng.uniform(0.6, 1.0)) * 14))
    return np.clip(img * (1 - strength * edge)[..., None], 0, 255).astype(np.uint8)


def scale(img, factor):
    return cv2.resize(img, None, fx=factor, fy=factor, interpolation=cv2.INTER_AREA)


def fade(img, contrast):
    """感熱紙褪色：黑色變淺灰。"""
    return np.clip(255 - (255 - img.astype(np.float32)) * contrast, 0, 255).astype(np.uint8)


def noise(img, sigma):
    return np.clip(img + rng.normal(0, sigma, img.shape), 0, 255).astype(np.uint8)


def hard(img):
    img = perspective(rotate(img, rng.uniform(-25, 25)), 0.1)
    return noise(blur(shadow(scale(img, 0.6), 0.45), 0.8), 6)


CONDITIONS = [
    # 名稱, 說明, 變化, JPEG 品質
    ("清楚正拍", "原圖", lambda i: i, 92),
    ("小角度旋轉", "正負 5 到 20 度", lambda i: rotate(i, rng.choice([-1, 1]) * rng.uniform(5, 20)), 90),
    ("大角度旋轉", "40 到 320 度", lambda i: rotate(i, rng.uniform(40, 320)), 90),
    ("輕微透視", "上緣縮 10%", lambda i: perspective(i, 0.10), 90),
    ("明顯透視", "上緣縮 22%", lambda i: perspective(i, 0.22), 90),
    ("輕微失焦", "高斯模糊 0.12 公釐", lambda i: blur(i, 1.2), 90),
    ("明顯失焦", "高斯模糊 0.22 公釐", lambda i: blur(i, 2.2), 90),
    ("手震", "水平晃動 0.5 公釐", lambda i: motion(i, 5), 90),
    ("陰影", "最暗處剩 40% 亮度", lambda i: shadow(i, 0.6), 90),
    ("感熱紙褪色", "對比剩 35%", lambda i: fade(i, 0.35), 90),
    ("低解析度", "每公釐 4 像素", lambda i: scale(i, 0.4), 90),
    ("極低解析度", "每公釐 2.8 像素", lambda i: scale(i, 0.28), 90),
    ("重度 JPEG 壓縮", "每公釐 6 像素，品質 15", lambda i: scale(i, 0.6), 15),
    ("綜合惡劣", "旋轉、透視、陰影、模糊、雜訊、每公釐 6 像素", hard, 60),
]
PER_CONDITION = 12


def main(payload_path, out_dir):
    invoices = json.loads(Path(payload_path).read_text())
    out = Path(out_dir)
    out.mkdir(parents=True, exist_ok=True)
    manifest = []

    def save(img, name, condition, detail, quality, used):
        cv2.imwrite(str(out / name), cv2.cvtColor(img, cv2.COLOR_RGB2BGR), [cv2.IMWRITE_JPEG_QUALITY, quality])
        manifest.append({
            "file": name, "condition": condition, "detail": detail,
            "expected": [{k: v[k] for k in ("number", "rocDate", "total", "buyer", "seller", "items")} for v in used],
        })

    for c, (name, detail, change, quality) in enumerate(CONDITIONS):
        for i in range(PER_CONDITION):
            inv = invoices[(c * 5 + i) % len(invoices)]
            save(change(on_desk(draw_receipt(inv, qr_mm=[15, 17, 20][i % 3]))), f"{c:02d}-{i:02d}.jpg", name, detail, quality, [inv])

    # 一張照片多張發票：兩張到四張並排，各自歪一點。
    for i in range(PER_CONDITION):
        count = 2 + i % 3
        used = [invoices[(i * 4 + k) % len(invoices)] for k in range(count)]
        tiles = [rotate(on_desk(draw_receipt(v), 40), rng.uniform(-8, 8)) for v in used]
        height = max(t.shape[0] for t in tiles)
        tiles = [cv2.copyMakeBorder(t, 0, height - t.shape[0], 0, 0, cv2.BORDER_CONSTANT, value=(110, 110, 110)) for t in tiles]
        save(scale(np.hstack(tiles), 0.7), f"multi-{i:02d}.jpg", "一張照片多張發票", "2 到 4 張並排，每公釐 7 像素", 88, used)

    (out / "manifest.json").write_text(json.dumps(manifest, ensure_ascii=False))
    print(f"{len(manifest)} 張樣張寫到 {out}")


if __name__ == "__main__":
    main(*sys.argv[1:3])
