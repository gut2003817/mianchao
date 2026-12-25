"""審查用：在真的 Chrome 裡查儲存、清除、對外連線、壞圖、大圖與儲存空間被擋的情況。
用法：python3 tools/review_check.py 樣張資料夾（先 npm run build）"""
import sys
import tempfile
import time
from pathlib import Path

from PIL import Image
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parent.parent
IMAGES = Path(sys.argv[1])
HTML = (ROOT / "dist/index.html").read_bytes()
URL = "https://miancao.test/"
LINES = [s for s in (ROOT / "examples/qr.txt").read_text().splitlines() if not s.startswith("#")]


def wait(page, condition, seconds=60):
    deadline = time.time() + seconds
    while time.time() < deadline:
        if page.evaluate(condition):
            return
        page.wait_for_timeout(50)
    raise AssertionError(f"等不到：{condition}，狀態：{page.inner_text('#status')}")


def paste(page, text):
    if not page.is_visible("#paste-panel"):
        page.click("#paste-open")
    page.evaluate("t => { document.querySelector('#paste-text').value = t }", text)
    page.click("#paste-add")


def rows(page):
    page.wait_for_timeout(80)
    return page.locator(".row").count()


with sync_playwright() as p, tempfile.TemporaryDirectory() as tmp:
    browser = p.chromium.launch(executable_path="/usr/bin/google-chrome")
    requests, errors = [], []

    def new_context():
        context = browser.new_context(viewport={"width": 1200, "height": 900})
        # 首頁由這裡回應，其餘請求一律記下來再擋掉。用 https 網域才像真的部署。
        def handle(route):
            if route.request.url == URL:
                route.fulfill(body=HTML, content_type="text/html; charset=utf-8")
            else:
                requests.append(route.request.url)
                route.abort()
        context.route("**/*", handle)
        return context

    def open_page(context):
        page = context.new_page()
        page.on("pageerror", lambda e: errors.append(str(e)))
        page.on("websocket", lambda w: requests.append(w.url))
        page.goto(URL)
        return page

    context = new_context()
    page = open_page(context)

    # 另一個分頁停在範例，不能弄丟這個分頁存的清單
    other = open_page(context)
    page.set_input_files("#photos", str(IMAGES / "00-00.jpg"))
    wait(page, "document.querySelector('#status').textContent.startsWith('加入 1 張')")
    page.wait_for_timeout(100)
    other.click("#toggle-0")
    other.wait_for_selector("#edit-0")
    page.reload()
    assert rows(page) == 1 and not page.is_visible("#demo")
    print("重新整理後資料還在，停在範例的分頁不會清掉它")
    other.close()

    # 照片讀完時正好在打字，打到一半的字不能被洗掉
    page.click("#toggle-0")
    page.click("#f-0-note")
    page.set_input_files("#photos", str(IMAGES / "00-01.jpg"))
    page.keyboard.type("打到一半")
    wait(page, "document.querySelector('#status').textContent.startsWith('加入 1 張')")
    page.wait_for_timeout(200)
    assert page.input_value("#f-0-note") == "打到一半"
    page.keyboard.press("Tab")
    assert rows(page) == 2 and page.input_value("#f-0-note") == "打到一半"
    page.click("#undo")
    page.click("#undo")
    assert rows(page) == 1
    print("打字時照片讀完，字還在")

    # 儲存內容不含照片、隨機碼、驗證碼
    saved = page.evaluate("JSON.stringify({ ...localStorage })")
    assert "TESTSAMPLE" not in saved and "data:image" not in saved and "randomCode" not in saved
    assert page.evaluate("sessionStorage.length") == 0
    assert page.evaluate("indexedDB.databases().then(d => d.length)") == 0

    # 復原與重做：加入、改設定、刪除逐步退回
    paste(page, "\n".join(LINES[0:4]))
    assert rows(page) == 3
    page.click("nav [data-view=budget]")
    page.fill("#set-max", "abc")
    page.press("#set-max", "Tab")
    page.wait_for_timeout(80)
    assert page.input_value("#set-max") == "100000"
    page.click("nav [data-view=batch]")
    page.wait_for_timeout(80)
    if not page.is_visible("#delete-0"):  # 復原後，剛剛打開的那張仍然開著
        page.click("#toggle-0")
    page.click("#delete-0")
    assert rows(page) == 2
    page.click("#undo")
    assert rows(page) == 3
    page.click("#undo")
    assert rows(page) == 1, "填錯的上限不該占一步復原"
    page.click("#redo")
    page.click("#redo")
    assert rows(page) == 2
    page.click("nav [data-view=budget]")
    page.fill("#set-buyer", "22099132")
    page.press("#set-buyer", "Tab")
    page.wait_for_timeout(80)
    assert "檢查碼對不上" in page.inner_text("#view-budget")
    page.click("nav [data-view=batch]")
    page.wait_for_timeout(80)
    assert page.is_enabled("#copy")
    print("復原與重做正確，統編檢查碼不對只提醒")

    # 讀照片讀到一半按清除，讀完後資料不能跑回來
    page.set_input_files("#photos", [str(f) for f in sorted(IMAGES.glob("multi-*.jpg"))])
    page.evaluate("() => { const b = document.querySelector('#clear'); b.click(); b.click() }")
    page.wait_for_timeout(4000)
    assert rows(page) == 0 and page.is_disabled("#undo") and page.is_disabled("#redo")
    assert page.evaluate("localStorage.length") == 0
    page.reload()
    assert page.is_visible("#demo") and page.evaluate("localStorage.length") == 0
    print("清除後清單、復原紀錄和儲存空間都是空的，讀到一半的照片也不會跑回來")

    # 壞圖與超大圖
    tmp = Path(tmp)
    good = (IMAGES / "00-00.jpg").read_bytes()
    (tmp / "空檔.jpg").write_bytes(b"")
    (tmp / "截斷.jpg").write_bytes(good[:400])
    (tmp / "假的.png").write_bytes(b"\x89PNG\r\n\x1a\n" + b"x" * 500)
    Image.new("1", (30000, 30000), 1).save(tmp / "九億像素.png")
    big = Image.open(IMAGES / "00-00.jpg")
    big.resize((big.width * 9000 // big.height, 9000)).save(tmp / "大圖.jpg", quality=85)
    size = Image.open(tmp / "大圖.jpg").size
    start = time.time()
    page.set_input_files("#photos", [str(tmp / n) for n in ("空檔.jpg", "截斷.jpg", "假的.png", "九億像素.png", "大圖.jpg")])
    wait(page, "document.querySelector('#status').textContent.startsWith('加入 1 張')", 120)
    failed = page.inner_text("#failure-list")
    assert all(n in failed for n in ("空檔", "截斷", "假的", "九億像素")) and "大圖" not in failed, failed
    print(f"壞圖與 9 億像素的圖有說明，{size[0]}x{size[1]} 的圖讀得到，共 {time.time() - start:.1f} 秒")

    # 十萬行
    page.click("#clear")
    page.click("#clear")
    bulk = [LINES[(i % 2)].replace("ZZ10000001", f"ZZ{20000000 + i // 2}") for i in range(100_000)]
    start = time.time()
    paste(page, "\n".join(bulk))
    wait(page, "document.querySelector('#status').textContent.startsWith('加入 50000 張')", 120)
    assert rows(page) == 200 and "共 250 頁" in page.inner_text("#pager")
    print(f"貼上十萬行 {time.time() - start:.1f} 秒：", page.inner_text("#saved"))
    page.click("#page-next")
    page.wait_for_selector("#toggle-200")
    page.click("#manual")
    wait(page, "document.activeElement.id === 'f-50000-number'")
    page.click("#clear")
    page.click("#clear")
    assert rows(page) == 0 and page.evaluate("localStorage.length") == 0

    # 安全政策真的會擋，不只是程式沒有連線
    page.evaluate("""() => { window.blocked = [];
      document.addEventListener('securitypolicyviolation', e => blocked.push(e.effectiveDirective));
      fetch('https://example.com/x').catch(() => {});
      new Image().src = 'https://example.com/y.png';
      navigator.sendBeacon('https://example.com/z', 'a') }""")
    page.wait_for_timeout(500)
    blocked = page.evaluate("window.blocked")
    assert "connect-src" in blocked and "img-src" in blocked, blocked
    outside = [u for u in requests if not u.startswith(("blob:", "data:"))]
    assert outside == [], outside
    print("全程對外請求 0 個。故意呼叫 fetch、sendBeacon 和外部圖片，也被安全政策擋下：", blocked)
    context.close()

    # localStorage 一碰就丟例外
    context = new_context()
    context.add_init_script("Object.defineProperty(window, 'localStorage', { get() { throw new DOMException('no', 'SecurityError') } })")
    page = open_page(context)
    paste(page, "\n".join(LINES[0:2]))
    assert rows(page) == 1 and "不能存檔" in page.inner_text("#saved")
    page.click("#clear")
    page.click("#clear")
    assert rows(page) == 0
    print("localStorage 不可用時照常運作，也會說明")
    assert not errors, errors
    browser.close()
