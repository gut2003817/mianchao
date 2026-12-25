import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildPayload } from '../tools/fixture.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const run = (...args) => spawnSync(process.execPath, [join(root, 'bin/miancao.js'), ...args], { encoding: 'utf8' });

test('範例檔：輸出 CSV、問題清單，有問題時結束代碼是 1', () => {
  const dir = mkdtempSync(join(tmpdir(), 'miancao-'));
  try {
    const out = join(dir, 'a.csv');
    const issues = join(dir, 'a.txt');
    const result = run(join(root, 'examples/qr.txt'), '--buyer', '12345675', '--out', out, '--issues', issues);
    assert.equal(result.status, 1);
    assert.equal(readFileSync(out, 'utf8').trim().split('\r\n').length, 7);
    const report = readFileSync(issues, 'utf8');
    assert.match(report, /重複了/);
    assert.match(report, /作廢/);
  } finally {
    rmSync(dir, { recursive: true });
  }
});

test('Big5 檔案、CRLF、讀不懂的行，都不會被默默吃掉', () => {
  const dir = mkdtempSync(join(tmpdir(), 'miancao-'));
  try {
    const { left } = buildPayload({
      number: 'ZZ10000001', rocDate: '1151103', sales: 100, total: 105, buyer: '12345675', seller: '00000873',
      items: [['電池', 1, 105]], encoding: '0', encodeName: () => Uint8Array.from([0xb9, 0x71, 0xa6, 0xc0]), splitAt: 100,
    });
    const file = join(dir, 'in.txt');
    writeFileSync(file, Buffer.concat([Buffer.from(left), Buffer.from('\r\n**\r\n亂七八糟\r\n')]));
    const result = run(file);
    assert.match(result.stdout, /電池/);
    assert.match(result.stderr, /\[讀不到\] 第 3 行/);
    assert.equal(result.status, 1);
  } finally {
    rmSync(dir, { recursive: true });
  }
});

test('參數錯誤有說明，結束代碼是 2', () => {
  assert.equal(run().status, 2);
  assert.match(run('x.txt', '--from', '2026-02-30').stderr, /日期要存在/);
  assert.match(run('不存在.txt').stderr, /讀不到檔案/);
  assert.equal(run('x.txt', '--what').status, 2);
});
