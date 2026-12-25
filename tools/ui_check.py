"""用真的 Chrome 從一疊發票走到可以交出去：加入、整理、結批、比對、匯出、列印，並截圖。
用法：npm run build 之後 python3 tools/ui_check.py 樣張資料夾 [輸出資料夾]"""
import re
import subprocess
import sys
from pathlib import Path

import openpyxl
from playwright.sync_api import sync_playwright

from browser import CHROME, HTML, ROOT, URL, serve, tab, wait

IMAGES = Path(sys.argv[1])
OUT = Path(sys.argv[2] if len(sys.argv) > 2 else "/tmp/receipts-work/out")
OUT.mkdir(parents=True, exist_ok=True)
DOCS = ROOT / "docs"
LINES = [s for s in (ROOT / "examples/qr.txt").read_text().splitlines() if not s.startswith("#")]

no_overflow = "document.documentElement.scrollWidth <= innerWidth"
SMALL = """[...document.querySelectorAll('button,.button,input:not([type=file]),select,summary')]
  .filter(e => e.offsetParent && e.getBoundingClientRect().height < 43.5).map(e => e.id || e.textContent)"""


def pdf_pages(path):
    info = subprocess.run(["pdfinfo", str(path)], capture_output=True, text=True, check=True).stdout
    assert "(A4)" in info, info
    return int(re.search(r"Pages:\s+(\d+)", info)[1])


def pdf_text(path, page):
    return subprocess.run(["pdftotext", "-f", str(page), "-l", str(page), "-layout", str(path), "-"], capture_output=True, text=True).stdout


with sync_playwright() as p:
    browser = p.chromium.launch(executable_path=CHROME)
    errors, requests = [], []

    def new_page(context):
        page = context.new_page()
        page.on("console", lambda m: errors.append(m.text) if m.type == "error" else None)
        page.on("pageerror", lambda e: errors.append(str(e)))
        return page

    context = browser.new_context(viewport={"width": 1200, "height": 900}, accept_downloads=True)
    context.grant_permissions(["clipboard-read", "clipboard-write"], origin=URL.rstrip("/"))
    serve(context, requests)
    page = new_page(context)
    status = lambda: page.inner_text("#status")
    rows = lambda: page.locator(".row").count()
    row = lambda i: page.locator(".row").nth(i).inner_text()

    def save_as(button, name):
        with page.expect_download() as got:
            page.click(button)
        got.value.save_as(OUT / name)
        return got.value.suggested_filename

    page.goto(URL)
    assert page.is_visible("#demo") and rows() == 7
    page.click("#try-photo")
    wait(page, "document.querySelectorAll('.row').length === 10")
    assert page.is_visible("#demo"), "樣張不該離開範例模式"

    # 計畫與預算先填好。範例的核定金額不能混進來
    page.set_input_files("#photos", [str(IMAGES / "00-00.jpg"), str(IMAGES / "multi-00.jpg"), str(ROOT / "package.json")])
    wait(page, "document.querySelector('#status').textContent.startsWith('加入')")
    assert rows() == 3 and not page.is_visible("#demo")
    assert "package.json" in page.inner_text("#failures")
    tab(page, "budget")
    page.fill("#project-name", "測試計畫甲")
    page.fill("#project-code", "115-TEST-001")
    page.fill("#set-buyer", "00000873")
    page.fill("#set-from", "2026-08-01")
    page.fill("#set-to", "2027-07-31")
    page.fill("#cat-0", "耗材費")
    page.press("#cat-0", "Tab")
    wait(page, "document.querySelector('#cat-0').value === '耗材費' && document.activeElement.id === 'cat-amount-0'")
    page.fill("#cat-amount-0", "1,000")
    page.fill("#cat-new", "國內差旅費")
    page.click("#cat-add")
    wait(page, "document.querySelector('#cat-4')?.value === '國內差旅費'")
    page.fill("#cat-amount-4", "5000")
    page.fill("#cat-amount-1", "亂打")
    page.press("#cat-amount-1", "Tab")
    assert "不是可以用的金額" in status() and page.input_value("#cat-amount-1") == ""
    page.fill("#cat-1", "耗材費")
    page.press("#cat-1", "Tab")
    assert "已經有" in status() and page.input_value("#cat-1") == "印刷費"
    page.wait_for_timeout(80)
    assert page.input_value("#cat-amount-0") == "1,000"
    print("計畫、科目、核定金額可以填，錯的會說明")

    # 分科目：超支要提醒，改欄位後直接按按鈕要有效
    tab(page, "batch")
    page.click("#toggle-0")
    page.fill("#f-0-total", "1,234")
    page.click("#toggle-1")
    page.wait_for_selector("#edit-1")
    assert "1,234" in row(0)
    page.select_option("#f-0-category", "耗材費")
    wait(page, "document.querySelector('#meters').innerText.includes('超支 234')")
    page.click("#undo")
    wait(page, "!document.querySelector('#meters').innerText.includes('超支')")
    page.click("#redo")
    wait(page, "document.querySelector('#meters').innerText.includes('超支 234')")
    print("超支會提醒，復原和重做正確")

    # 手動輸入：欄位隨類型改變
    page.click("#manual-transport")
    wait(page, "document.activeElement.id === 'f-3-vehicle'")
    for key, value in (("vehicle", "高鐵"), ("date", "2026-12-10"), ("origin", "台北"), ("destination", "台中"), ("total", "700"), ("person", "王測試")):
        page.fill(f"#f-3-{key}", value)
    page.press("#f-3-person", "Tab")
    wait(page, "document.querySelectorAll('.row')[3].innerText.includes('高鐵 台北到台中')")
    assert page.locator("#f-3-buyer").count() == 0 and "建議科目「國內差旅費」" in row(3)
    page.click("#idea-3")
    wait(page, "document.querySelector('#f-3-category').value === '國內差旅費'")
    page.click("#manual-receipt")
    wait(page, "document.activeElement.id === 'f-4-vendor'")
    page.fill("#f-4-vendor", "=虛構影印社<b>")
    page.fill("#f-4-date", "2026-12-11")
    page.fill("#f-4-total", "860")
    page.fill("#f-4-number", "000123")
    page.fill("#f-4-summary", "講義影印")
    page.press("#f-4-summary", "Tab")
    wait(page, "document.querySelectorAll('.row')[4].innerText.includes('印刷費」')")
    page.select_option("#f-4-category", "雜支")
    page.fill("#f-4-purpose", "工作坊講義")
    page.press("#f-4-purpose", "Tab")
    page.wait_for_timeout(80)
    assert page.locator(".row b b").count() == 0
    page.click("#manual-foreign")
    wait(page, "document.activeElement.id === 'f-5-vendor'")
    for key, value in (("vendor", "Example Cloud"), ("date", "2026-12-12"), ("currency", "usd"), ("foreignAmount", "20"), ("rate", "32.155"), ("total", "643"), ("number", "INV-1")):
        page.fill(f"#f-5-{key}", value)
    page.press("#f-5-number", "Tab")
    wait(page, "document.querySelectorAll('.row')[5].innerText.includes('Example Cloud')")
    assert "沒發現問題" in row(5) and page.input_value("#f-5-currency") == "USD"
    print("交通票、收據、國外單據各有自己的欄位，建議按了才套用")

    # 貼文字：惡意品名只能是文字
    page.click("#paste-open")
    page.fill("#paste-text", LINES[0] + "\n" + LINES[1] + "<img src=x onerror=alert(1)>:1:483\n亂七八糟")
    page.click("#paste-add")
    wait(page, "document.querySelectorAll('.row').length === 7")
    assert page.locator(".row img").count() == 0 and "第 3 行" in page.inner_text("#failures")

    # 結批，下一批再出現同一張
    page.fill("#batch-name", "十二月測試/批")
    page.click("#close-batch")
    wait(page, "document.querySelector('#status').textContent.includes('結好了')")
    wait(page, "document.querySelector('#drop').hidden && document.querySelector('#f-0-category').disabled")
    page.click("#new-batch")
    wait(page, "document.querySelectorAll('.row').length === 0")
    page.fill("#paste-text", LINES[0] + "\n" + LINES[1])
    page.click("#paste-add")
    wait(page, "document.querySelector('.row')?.innerText.includes('「測試計畫甲，十二月測試/批」第 7 張報過了')")
    page.click("#manual-receipt")
    wait(page, "document.activeElement.id === 'f-1-vendor'")
    page.fill("#f-1-vendor", "別家")
    page.fill("#f-1-summary", "講義影印")
    page.press("#f-1-summary", "Tab")
    wait(page, "document.querySelectorAll('.row')[1].innerText.includes('你上次這樣填')")
    assert "雜支" in page.locator(".row").nth(1).locator(".idea").inner_text()
    print("跨批次抓到重複，也記得上次改的科目")

    # 歷次：搜尋、重開、刪除後復原
    tab(page, "history")
    assert page.locator(".batches li").count() == 2
    page.fill("#search", "000123")
    assert "找到 1 張" in page.inner_text("#results")
    page.fill("#search", "沒有這種東西")
    assert "沒找到" in page.inner_text("#results")
    page.fill("#search", "")
    first = page.locator(".batches li").nth(1)
    first.get_by_text("重開").click()
    wait(page, "document.querySelectorAll('.row').length === 7")
    assert page.is_visible("#drop")
    page.click("#close-batch")
    wait(page, "document.querySelector('#reopen') !== null")

    # 重新整理，全部都在
    page.reload()
    assert rows() == 7 and page.input_value("#batch-name") == "十二月測試/批"

    # Excel：用 openpyxl 打開
    name = save_as("#xlsx", "清單.xlsx")
    assert name == "報帳清單_測試計畫甲_十二月測試 批.xlsx", name
    book = openpyxl.load_workbook(OUT / "清單.xlsx")
    head, *detail = [[c.value for c in r] for r in book["明細"].iter_rows()]
    col = {name: i for i, name in enumerate(head)}
    assert len(detail) == 7 and detail[4][col["號碼"]] == "000123" and detail[4][col["總計"]] == 860
    assert detail[5][col["號碼"]] == "INV-1", "國外單據號碼的橫線不能掉"
    assert all(isinstance(r[col["總計"]], (int, float)) for r in detail)
    assert all(isinstance(r[col["賣方統編"]], str) and len(r[col["賣方統編"]]) == 8 for r in detail[:3])
    total = sum(r[col["總計"]] for r in detail)
    assert any(r[0].value == "合計" and r[2].value == total for r in book["總表"].iter_rows())
    assert page.inner_text("#total") == f"{total:,}"
    subprocess.run(["libreoffice", "--headless", "--convert-to", "pdf", "--outdir", str(OUT), str(OUT / "清單.xlsx")], capture_output=True, timeout=180, check=True)
    print("Excel 用 openpyxl 打開，張數、合計、統編、號碼都對，LibreOffice 也打得開")

    page.click("#copy")
    wait(page, "document.querySelector('#status').textContent.startsWith('已複製')")
    tsv = page.evaluate("navigator.clipboard.readText()")
    assert "\t'000123\t" in tsv and "\t'=虛構影印社<b>\t" in tsv and len(tsv.splitlines()) == 8
    save_as("#download", "清單.csv")

    # 列印：預覽、下載檔、直接列印
    page.click("#to-print")
    page.wait_for_selector("#preview .pack")
    assert page.locator("#preview .slip-page").count() == 7 and page.locator("#preview b b").count() == 0
    page.fill("#print-unit", "虛構大學")
    page.fill("#print-signers", "經手人、計畫主持人、主計")
    page.press("#print-signers", "Tab")
    wait(page, "document.querySelector('#preview').shadowRoot.querySelectorAll('.signs div').length === 3")
    assert save_as("#print-file", "一頁一張.html").endswith(".html")
    page.pdf(path=OUT / "直接列印.pdf", prefer_css_page_size=True, print_background=True)
    page.select_option("#print-size", "2")
    wait(page, "document.querySelector('#preview').shadowRoot.querySelectorAll('.per2').length === 4")
    save_as("#print-file", "一頁兩張.html")
    # 用沒有 Playwright 的 Chrome headless 印，跟使用者自己打開列印檔一樣
    for stem in ("一頁一張", "一頁兩張"):
        subprocess.run([CHROME, "--headless", "--no-sandbox", "--disable-gpu", "--no-pdf-header-footer", f"--print-to-pdf={OUT / (stem + '.pdf')}", (OUT / f"{stem}.html").as_uri()], capture_output=True, timeout=120, check=True)
    counts = {stem: pdf_pages(OUT / f"{stem}.pdf") for stem in ("一頁一張", "一頁兩張", "直接列印")}
    assert counts == {"一頁一張": 8, "一頁兩張": 5, "直接列印": 8}, counts
    assert "第 1 張，共 7 張" in pdf_text(OUT / "一頁一張.pdf", 2) and "主計" in pdf_text(OUT / "一頁一張.pdf", 1)
    assert "不是官方表格" in pdf_text(OUT / "一頁一張.pdf", 1).replace(" ", "")
    print("列印：7 張單據，一頁一張 8 頁，一頁兩張 5 頁，都是 A4，沒有多出空白頁")

    # README 用的列印樣張：總表和第一張黏貼頁並排
    from PIL import Image
    subprocess.run(["pdftoppm", "-r", "72", "-l", "2", "-png", str(OUT / "一頁兩張.pdf"), str(OUT / "pack")], check=True)
    pair = [Image.open(OUT / f"pack-{n}.png") for n in (1, 2)]
    sheet = Image.new("RGB", (pair[0].width * 2 + 72, pair[0].height + 48), "#cdd6d3")
    for i, image in enumerate(pair):
        sheet.paste(image, (24 + i * (image.width + 24), 24))
    sheet.save(DOCS / "pack.png")

    # 備份、清除、讀回
    with page.expect_download() as got:
        page.click("#backup")
    got.value.save_as(OUT / "備份.json")
    page.click("#clear")
    page.click("#clear")
    wait(page, "document.querySelectorAll('.row').length === 0")
    assert page.is_disabled("#undo") and page.evaluate("localStorage.length") == 0
    page.set_input_files("#restore", str(ROOT / "package.json"))
    wait(page, "document.querySelector('#status').textContent.includes('不是免抄的備份檔')")
    page.set_input_files("#restore", str(OUT / "備份.json"))
    wait(page, "document.querySelector('#status').textContent.includes('備份併進來了')")
    tab(page, "history")
    assert page.locator(".batches li").count() == 2
    print("備份、清除、讀回正確")

    page.evaluate("""() => { const dt = new DataTransfer();
      dt.items.add(new File(['x'], '不是圖.txt'));
      document.querySelector('#drop').dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true })) }""")
    wait(page, "document.querySelector('#failures').textContent.includes('不是圖.txt')")
    outside = [u for u in requests if not u.startswith(("blob:", "data:"))]
    assert outside == [], outside
    context.close()

    # 截圖。每個畫面、兩種寬度、兩種深淺
    for width, device in ((1200, "desktop"), (390, "mobile")):
        for theme in ("light", "dark"):
            context = browser.new_context(viewport={"width": width, "height": 900}, color_scheme=theme)
            serve(context, requests)
            page = new_page(context)
            page.goto(URL)
            for view in ("batch", "budget", "history", "print"):
                tab(page, view)
                page.mouse.move(0, 0)
                page.wait_for_timeout(120)
                assert page.evaluate(no_overflow), f"{device} {view} 有水平捲動"
                assert page.evaluate(SMALL) == [], page.evaluate(SMALL)
                target = DOCS / f"{device}-{theme}.png" if view == "batch" else OUT / f"{view}-{device}-{theme}.png"
                if theme == "light" and device == "desktop" and view != "batch":
                    target = DOCS / f"{view}.png"
                page.screenshot(path=target, full_page=True)
            tab(page, "batch")
            page.click("#toggle-6")
            page.wait_for_selector("#edit-6")
            assert page.evaluate(no_overflow)
            page.screenshot(path=OUT / f"open-{device}-{theme}.png", full_page=True)
            context.close()

    # 沙盒 iframe：沒有 localStorage、不能下載，也不能掛掉
    wrapper = OUT / "wrap.html"
    (OUT / "index.html").write_bytes(HTML)
    wrapper.write_text("<iframe sandbox='allow-scripts' src='index.html' style='width:900px;height:800px'></iframe>")
    page = browser.new_page()
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.goto(wrapper.as_uri())
    frame = page.frame_locator("iframe")
    frame.locator("#try-photo").click()
    frame.locator(".row").nth(9).wait_for()
    frame.locator("#manual").click()
    frame.locator("#saved", has_text="不能存檔").wait_for(timeout=15000)
    frame.locator("#to-print").click()
    frame.locator("#print-file").wait_for()
    assert frame.locator("#print-now").is_hidden(), "沙盒裡 print() 無效，不該出現按鈕"
    print("沙盒 iframe 可以讀樣張，會說明不能存檔，也不顯示直接列印")

    # 禁掉 WebAssembly，確認會改用 jsQR
    blocked = OUT / "nowasm.html"
    assert b" 'wasm-unsafe-eval'" in HTML
    blocked.write_bytes(HTML.replace(b" 'wasm-unsafe-eval'", b"", 1))
    page = browser.new_page()
    page.goto(blocked.as_uri())
    page.set_input_files("#photos", str(IMAGES / "00-00.jpg"))
    wait(page, "document.querySelector('#status').textContent.startsWith('加入 1 張')", 90)
    print("WebAssembly 被擋時，備援解碼器可以用")
    assert not errors, errors
    print("全部流程通過，沒有 console 錯誤，沒有任何對外連線")
    browser.close()
