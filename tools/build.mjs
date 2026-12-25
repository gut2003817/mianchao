// 把網頁打包成一個檔案：dist/index.html。沒有任何外部連線。
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { build } from 'esbuild';

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

const { outputFiles } = await build({
  entryPoints: ['web/app.js'],
  bundle: true,
  minify: true,
  format: 'iife',
  target: 'es2022',
  loader: { '.wasm': 'binary', '.jpg': 'binary' },
  external: ['module'], // zxing-wasm 只在 Node 才用得到
  legalComments: 'inline',
  write: false,
});

const escapeHtml = (s) => s.replaceAll('&', '&amp;').replaceAll('<', '&lt;');
const licenses = [
  '免抄：MIT License',
  `zxing-wasm 3.1.9（MIT）\n\n${read('node_modules/zxing-wasm/LICENSE')}`,
  'zxing-cpp（Apache License 2.0，全文同下），包含在 zxing-wasm 的 WebAssembly 裡\nhttps://github.com/zxing-cpp/zxing-cpp',
  `jsQR 1.4.0（Apache License 2.0）\nhttps://github.com/cozmo/jsQR\n\n${read('node_modules/jsqr/LICENSE')}`,
].join('\n\n----\n\n');

// 用函式當取代值，避免程式碼裡的 $& 被 replace 當成特殊符號。
const html = read('web/index.html')
  .replace('<!-- STYLE -->', () => `<style>\n${read('web/style.css')}</style>`)
  .replace('<!-- LICENSES -->', () => escapeHtml(licenses))
  .replace('<!-- SCRIPT -->', () => `<script>${outputFiles[0].text.replaceAll('</script', '<\\/script')}</script>`);

mkdirSync('dist', { recursive: true });
writeFileSync('dist/index.html', html);
console.log(`dist/index.html ${(html.length / 1024).toFixed(0)} KB`);
