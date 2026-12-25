"""用假的 window.claude 檢查雲端同步與下載：延遲、沒有、拒絕、撤銷、兩台裝置衝突、舊版搬家。
用法：npm run build 之後 python3 tools/cloud_check.py"""
import json
import time

from playwright.sync_api import sync_playwright

from browser import CHROME, ROOT, Cloud, URL, serve, tab, wait

LINES = [s for s in (ROOT / "examples/qr.txt").read_text().splitlines() if not s.startswith("#")]
CLOUD = lambda text: f"document.querySelector('#cloud').textContent.includes('{text}')"
ROWS = lambda n: f"document.querySelectorAll('.row').length === {n}"

V1 = {"demo": False, "categories": ["耗材費", "雜支"],
      "settings": {"buyer": "12345675", "from": "2026-08-01", "to": "2027-07-31", "maxAmount": 5000},
      "records": [{"number": "ZZ20000001", "date": "2026-11-03", "sales": 100, "total": 105, "buyer": "12345675", "seller": "00000873",
                   "summary": "舊版的電池", "category": "耗材費", "note": "舊備註", "items": [], "parseIssues": [], "source": "a.jpg"}]}

with sync_playwright() as p:
    browser = p.chromium.launch(executable_path=CHROME)
    errors, requests = [], []

    def device(cloud=None, before="", **mode):
        context = browser.new_context(viewport={"width": 1200, "height": 900}, accept_downloads=True)
        serve(context, requests)
        if cloud:
            cloud.attach(context, **mode)
        if before:
            context.add_init_script(before)
        page = context.new_page()
        page.on("pageerror", lambda e: errors.append(str(e)))
        page.on("console", lambda m: errors.append(m.text) if m.type == "error" else None)
        page.goto(URL)
        return page

    def paste(page, number, left=LINES[0]):
        if not page.is_visible("#paste-text"):
            page.click("#paste-open")
        page.fill("#paste-text", left.replace("ZZ10000001", number) + "\n" + LINES[1])
        page.click("#paste-add")

    in_cloud = lambda cloud: json.dumps(cloud.docs, ensure_ascii=False)

    def until(check, page, seconds=30):
        deadline = time.time() + seconds
        while time.time() < deadline:
            if check():
                return
            page.wait_for_timeout(50)
        raise AssertionError("等不到")

    # 舊版清單自動搬家（沒有雲端）
    old = f"if (!sessionStorage.seeded) {{ sessionStorage.seeded = 1; localStorage.setItem('miancao.v1', {json.dumps(json.dumps(V1))}) }}"
    page = device(before=old)
    assert page.locator(".row").count() == 1 and "舊版的電池" in page.inner_text(".row")
    assert page.input_value("#f-0-category") == "耗材費"
    keys = page.evaluate("Object.keys(localStorage)")
    assert keys == ["miancao.v2"], keys
    page.reload()
    assert "舊版的電池" in page.inner_text(".row")
    tab(page, "budget")
    assert page.input_value("#set-buyer") == "12345675" and page.input_value("#set-max") == "5000"
    print("舊版清單搬進新版，單據、設定、科目都在，重新整理也在")

    # use 回 null：照本機運作，不出現同步按鈕
    page = device(Cloud(), missing=["db"])
    paste(page, "ZZ30000001")
    wait(page, ROWS(1))
    assert page.is_hidden("#sync-toggle") and "沒有雲端同步" in page.inner_text("#cloud")

    # 雲端很慢：先能用，讀到之前一個字都不寫
    cloud = Cloud()
    slow = device(cloud, useDelay=1500, readDelay=3000, cacheFirst=True)
    paste(slow, "ZZ30000001")
    wait(slow, ROWS(1))
    wait(slow, CLOUD("正在連"))
    slow.wait_for_timeout(1200)
    assert cloud.writes == 0, "快取說沒有，不能當成雲端是空的"
    wait(slow, CLOUD("也存在你的 Claude"))
    assert "ZZ30000001" in in_cloud(cloud) and all(k.startswith("data/users/u1/") for k in cloud.docs)
    assert "會同步到你的 Claude 私人雲端" in slow.inner_text("#privacy")
    print(f"雲端延遲 4.5 秒，讀到之前寫入 0 次，之後才上傳。文件：{sorted(k.split('/')[-1][:9] for k in cloud.docs)}")

    # 第二台：開場是範例，不能蓋掉雲端
    before = in_cloud(cloud)
    second = device(cloud)
    wait(second, ROWS(1))
    assert second.is_hidden("#demo") and second.locator("#pick-project option").count() == 1
    second.wait_for_timeout(1200)
    assert in_cloud(cloud) == before, "新裝置打開不該改到雲端"

    # 兩台同時改：不同單據都留，同一張以晚改的為準
    paste(slow, "ZZ30000002")
    paste(second, "ZZ30000003")
    wait(slow, ROWS(3))
    wait(second, ROWS(3))
    slow.click("#toggle-0")
    slow.fill("#f-0-total", "111")
    slow.press("#f-0-total", "Tab")
    slow.wait_for_timeout(30)
    second.click("#toggle-0")
    second.fill("#f-0-total", "222")
    second.press("#f-0-total", "Tab")
    for page in (slow, second):
        wait(page, "document.querySelector('.row .amount').textContent === '222'")
    slow.wait_for_timeout(1500)
    writes = cloud.writes
    slow.wait_for_timeout(2500)
    assert cloud.writes == writes, "兩台不能一直互相覆寫"
    print(f"兩台同時改，都留下 3 張，同一張以晚改的為準，之後停止寫入（共 {writes} 次）")

    # 打字打到一半，雲端資料進來，字不能被洗掉
    second.click("#f-0-note")
    second.keyboard.type("打到一半")
    slow.click("#close-batch")
    wait(slow, "document.querySelector('#reopen') !== null")
    second.wait_for_timeout(2000)
    assert second.input_value("#f-0-note") == "打到一半"
    second.keyboard.press("Tab")
    wait(second, "document.querySelector('#reopen') !== null")
    assert "打到一半" in second.evaluate("localStorage.getItem('miancao.v2')")
    print("打字時雲端更新，字沒有被洗掉")

    # 關閉同步：之後的修改不上傳。清這台不影響雲端
    second.click("#sync-toggle")
    wait(second, CLOUD("雲端同步關著"))
    second.click("#new-batch")
    wait(second, ROWS(0))
    paste(second, "ZZ30000009")
    wait(second, ROWS(1))
    second.wait_for_timeout(1500)
    assert "ZZ30000009" not in in_cloud(cloud)
    second.reload()
    wait(second, CLOUD("雲端同步關著"))
    second.click("#sync-toggle")
    until(lambda: "ZZ30000009" in in_cloud(cloud), second)
    second.click("#clear")
    second.click("#clear")
    wait(second, ROWS(0))
    second.wait_for_timeout(1200)
    assert "ZZ30000009" in in_cloud(cloud) and "ZZ3" not in second.evaluate("JSON.stringify({ ...localStorage })")
    print("可以關閉同步，清這台不會動到雲端")

    # 連雲端一起刪除：雲端和另一台都清掉
    second.click("#sync-toggle")
    wait(second, CLOUD("也存在你的 Claude"))
    second.click("#clear-cloud")
    second.click("#clear-cloud")
    until(lambda: "ZZ3" not in in_cloud(cloud), second)
    wait(slow, ROWS(0))
    assert "ZZ3" not in slow.evaluate("JSON.stringify({ ...localStorage })")
    assert sorted(cloud.docs) == ["data/users/u1/main"], sorted(cloud.docs)
    paste(slow, "ZZ30000010")
    wait(second, ROWS(1))
    print("連雲端一起刪除後，另一台也清掉，之後還能正常使用")

    # 拒絕寫入：本機照存，恢復後自動補上。空間滿了要說明
    cloud.reject = "unavailable"
    paste(slow, "ZZ30000011")
    wait(slow, CLOUD("剛剛沒存進雲端"))
    assert "ZZ30000011" in slow.evaluate("localStorage.getItem('miancao.v2')")
    cloud.reject = None
    until(lambda: "ZZ30000011" in in_cloud(cloud), slow, 40)
    cloud.reject = "quota_exceeded"
    paste(slow, "ZZ30000012")
    wait(slow, CLOUD("雲端空間滿了"))
    cloud.reject, cloud.revoked = None, True
    wait(second, CLOUD("雲端現在不能用"))
    print("雲端拒絕時資料留在本機，恢復後自動補上，空間滿和被撤銷都有說明")

    # 下載：走 downloads 能力，取消要接住
    slow.click("#xlsx")
    until(lambda: any(f.endswith(".xlsx") for f in cloud.files), slow)
    assert next(v for k, v in cloud.files.items() if k.endswith(".xlsx"))[:2] == b"PK"
    wait(slow, "document.querySelector('#status').textContent.startsWith('已存成')")
    cloud.reject_download = "declined"
    slow.click("#download")
    wait(slow, "document.querySelector('#status').textContent.includes('你取消了下載')")
    print("下載走 Claude 的下載能力，取消會說明")

    # 同一個瀏覽器兩個分頁
    context = browser.new_context()
    serve(context, requests)
    tabs = [context.new_page() for _ in range(2)]
    for t in tabs:
        t.goto(URL)
    paste(tabs[0], "ZZ40000001")
    wait(tabs[1], ROWS(1))
    paste(tabs[1], "ZZ40000002")
    wait(tabs[0], ROWS(2))
    tabs[0].click("#clear")
    tabs[0].click("#clear")
    wait(tabs[1], ROWS(0))
    assert tabs[0].evaluate("localStorage.length") == 0
    print("兩個分頁會互相更新，一邊清除另一邊也清掉")

    outside = [u for u in requests if not u.startswith(("blob:", "data:"))]
    assert outside == [] and not errors, (outside, errors)
    print("全部通過，沒有 console 錯誤，沒有其他對外連線")
    browser.close()
