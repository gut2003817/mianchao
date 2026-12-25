"""在真的 Chrome 裡量解碼成功率。用法：python3 tools/bench.py 影像資料夾 結果.json

成功分兩級：
  表頭正確：號碼、日期、總計、買賣方統編全對（左側 QR）
  完整正確：表頭正確，且每個品項的品名、數量、單價全對（左右兩個 QR）
"""
import base64
import json
import statistics
import subprocess
import sys
import time
from collections import defaultdict
from pathlib import Path

from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parent.parent


def roc_to_iso(roc):
    return f"{int(roc[:3]) + 1911}-{roc[3:5]}-{roc[5:]}"


def judge(expected, records):
    for r in records:
        header = (r["number"], r["date"], r["total"], r["buyer"] or "00000000", r["seller"])
        if header == (expected["number"], roc_to_iso(expected["rocDate"]), expected["total"], expected["buyer"], expected["seller"]):
            items = [[i["name"], i["qty"], i["price"]] for i in r["items"]]
            return True, items == expected["items"]
    return False, False


def main(image_dir, out_path):
    image_dir = Path(image_dir)
    manifest = json.loads((image_dir / "manifest.json").read_text())
    bundle = image_dir / "bench.js"
    subprocess.run(["npx", "esbuild", "tools/bench_entry.js", "--bundle", "--loader:.wasm=binary",
                    "--external:module", "--log-level=error", f"--outfile={bundle}"], cwd=ROOT, check=True)
    result = {"date": time.strftime("%Y-%m-%d"), "images": len(manifest), "engines": {}}
    with sync_playwright() as p:
        browser = p.chromium.launch(executable_path="/usr/bin/google-chrome")
        result["chrome"] = browser.version
        page = browser.new_page()
        page.goto("about:blank")
        page.add_script_tag(path=str(bundle))
        for engine in ("zxing", "jsqr"):
            rows, times, wrong = defaultdict(lambda: [0, 0, 0]), [], 0
            details = {}
            # 備援很慢，每個條件只抽前 4 張。
            for m in [m for m in manifest if engine == "zxing" or int(m["file"][-6:-4]) < 4]:
                data = base64.b64encode((image_dir / m["file"]).read_bytes()).decode()
                got = page.evaluate("([e, d]) => benchScan(e, d)", [engine, data])
                times.append(got["ms"])
                details[m["condition"]] = m["detail"]
                known = {e["number"] for e in m["expected"]}
                wrong += sum(r["number"] not in known for r in got["records"])
                for e in m["expected"]:
                    header, full = judge(e, got["records"])
                    row = rows[m["condition"]]
                    row[0] += 1
                    row[1] += header
                    row[2] += full
            total = [sum(r[i] for r in rows.values()) for i in range(3)]
            result["engines"][engine] = {
                "invoices": total[0], "header": total[1], "full": total[2], "wrongNumbers": wrong,
                "medianMs": round(statistics.median(times)), "maxMs": round(max(times)),
                "byCondition": {k: {"detail": details[k], "invoices": v[0], "header": v[1], "full": v[2]} for k, v in rows.items()},
            }
            print(engine, total, "誤讀", wrong, "中位數 ms", round(statistics.median(times)), "最慢", round(max(times)))
            for k, v in rows.items():
                print("  ", k, v)
        browser.close()
    Path(out_path).write_text(json.dumps(result, ensure_ascii=False, indent=2) + "\n")


if __name__ == "__main__":
    main(*sys.argv[1:3])
