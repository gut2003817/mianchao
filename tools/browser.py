"""瀏覽器檢查共用的小工具，以及一個假的 Claude 環境。"""
import json
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
HTML = (ROOT / "dist/index.html").read_bytes()
URL = "https://miancao.test/"
CHROME = "/usr/bin/google-chrome"


def wait(page, condition, seconds=30):
    # 頁面的安全政策禁止 eval，Playwright 的 wait_for_function 不能用，自己輪詢。
    deadline = time.time() + seconds
    while time.time() < deadline:
        if page.evaluate(condition):
            return
        page.wait_for_timeout(40)
    raise AssertionError(f"等不到：{condition}，狀態：{page.inner_text('#status')}")


def serve(context, requests):
    """用 https 網域回應首頁，其餘請求記下來再擋掉，才像真的部署。"""
    def handle(route):
        if route.request.url == URL:
            route.fulfill(body=HTML, content_type="text/html; charset=utf-8")
        else:
            requests.append(route.request.url)
            route.abort()
    context.route("**/*", handle)


def tab(page, name):
    page.click(f"nav [data-view={name}]")
    wait(page, f"!document.querySelector('#view-{name}').hidden")


# 假的 window.claude。行為照平台文件：use 可能很久或回 null，data() 是凍結的，快照有 fromCache。
FAKE = """(() => {
  const MODE = __MODE__;
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const freeze = (o) => { if (o && typeof o === 'object') { Object.values(o).forEach(freeze); Object.freeze(o) } return o };
  const call = async (...args) => JSON.parse(await window.__cloud(...args));
  const collection = (path) => {
    if (path.split('/').length % 2 !== 1) throw new TypeError('集合路徑要是奇數段');
    return {
      onSnapshot(next, error) {
        let seen = null, on = true;
        const snap = (docs, fromCache) => ({ metadata: { fromCache, hasPendingWrites: false },
          docs: Object.entries(docs).map(([id, d]) => ({ id, exists: true, data: () => freeze(structuredClone(d)) })) });
        if (MODE.cacheFirst) next(snap({}, true));
        (async () => {
          await sleep(MODE.readDelay || 0);
          while (on) {
            const r = await call('read', path, '');
            if (r.revoked) { on = false; error({ code: 'revoked' }); return }
            if (r.version !== seen) { seen = r.version; if (on) next(snap(r.docs, false)) }
            await sleep(60);
          }
        })();
        return () => { on = false };
      },
      doc: (id) => ({
        set: async (data) => { await sleep(MODE.writeDelay || 0); const r = await call('set', path + '/' + id, JSON.stringify(data)); if (r.code) throw r },
        delete: async () => { const r = await call('delete', path + '/' + id, ''); if (r.code) throw r },
      }),
    };
  };
  const have = {
    db: { collection }, user: { id: async () => 'u1' },
    downloads: { save: async ({ filename, data }) => {
      const bytes = new Uint8Array(await data.arrayBuffer());
      let s = ''; for (let i = 0; i < bytes.length; i += 9000) s += String.fromCharCode(...bytes.subarray(i, i + 9000));
      const r = await call('download', filename, btoa(s)); if (r.code) throw r; return { status: 'saved' } } },
  };
  window.claude = { use: async (name) => { await sleep(MODE.useDelay || 0); return (MODE.missing || []).includes(name) ? null : have[name] ?? null } };
})()"""


class Cloud:
    """所有假裝置共用的雲端。"""

    def __init__(self):
        self.docs, self.version, self.writes, self.files = {}, 0, 0, {}
        self.reject = self.reject_download = None
        self.revoked = False

    def __call__(self, op, path, body):
        import base64
        if op == "download":
            if self.reject_download:
                return json.dumps({"code": self.reject_download})
            self.files[path] = base64.b64decode(body)
        elif op == "read":
            inside = {k.rsplit("/", 1)[1]: v for k, v in self.docs.items() if k.startswith(path + "/")}
            return json.dumps({"docs": inside, "version": self.version, "revoked": self.revoked})
        elif self.reject:
            return json.dumps({"code": self.reject})
        else:
            assert len(path.split("/")) % 2 == 0, path
            self.writes += 1
            self.version += 1
            if op == "set":
                assert len(body.encode()) <= 256 * 1024
                self.docs[path] = json.loads(body)
            else:
                self.docs.pop(path, None)
        return "{}"

    def attach(self, context, **mode):
        context.expose_function("__cloud", self)
        context.add_init_script(FAKE.replace("__MODE__", json.dumps(mode)))
