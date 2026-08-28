/** read handlers 單元測試（read.ts） */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { readFileHandler, writeFileHandler, createFileHandler, createDirectoryHandler } from '../src/handlers/read.ts';
import { writeTmp, freshRel, cleanup } from './_util.ts';

test.before(cleanup);
test.after(() => { try { cleanup(); } catch {} });

// 輔助：從 content[0].text 取文字
function textOf(r: any): string { return r.content?.[0]?.text ?? ''; }
// 剝離 read_file 的 header 行，取純檔案內容
function bodyOf(r: any): string {
  return textOf(r).replace(/^\(totalLines: \d+, offset: \d+, returnedLines: \d+\)\n/, '');
}
// 寫入 temp 檔並回傳 ROOT-relative 路徑（handler file_path）
const w = (rel: string, content: string) => writeTmp(rel.replace(/^test\/_tmp\//,''), content);

test('readFileHandler：讀全文', async () => {
  const p = w('r1.txt', 'alpha\nbeta\ngamma'); // 無尾端換行 → split 得 3 段
  const r = await readFileHandler({ file_path: p }, {});
  assert.equal(r.isError, undefined);
  // 不回 structuredContent（VS Code bug #290063：有 structuredContent 就忽略 text）
  assert.equal(r.structuredContent, undefined);
  // 中繼資料在 text header
  assert.match(textOf(r), /^\(totalLines: 3, offset: 1, returnedLines: 3\)\n/);
  assert.ok(textOf(r).includes('alpha\nbeta\ngamma'));
});

test('readFileHandler：offset + limit 切片', async () => {
  const p = w('slice.txt', 'l1\nl2\nl3\nl4');
  const r = await readFileHandler({ file_path: p, offset: 2, limit: 2 });
  assert.equal(r.isError, undefined);
  assert.equal(bodyOf(r), 'l2\nl3');
});

test('readFileHandler：mode=outline 只列宣告+行號', async () => {
  const p = w('outline.ts', 'const a = 1;\nfunction foo() {}\nclass Bar {}\nconsole.log("not a decl");\ninterface Baz {}');
  const r = await readFileHandler({ file_path: p, mode: 'outline' });
  assert.equal(r.isError, undefined);
  const body = bodyOf(r);
  assert.match(body, /mode: outline/);
  assert.match(body, /1: const a = 1/);
  assert.match(body, /2: function foo/);
  assert.match(body, /3: class Bar/);
  assert.match(body, /5: interface Baz/);
  assert.doesNotMatch(body, /console\.log/);
});

test('readFileHandler：超過 max_chars 截斷 + 提示續讀 offset', async () => {
  const p = w('big.txt', Array.from({ length: 50 }, (_, i) => `line-${i}-${'x'.repeat(200)}`).join('\n'));
  const r = await readFileHandler({ file_path: p, max_chars: 1000 });
  assert.equal(r.isError, undefined);
  const body = bodyOf(r);
  assert.match(body, /已截斷/);
  assert.match(body, /續讀請用 offset: \d+/);
  // 回傳長度受 max_chars 控制（含 header）
  assert.ok(body.length < 2000);
});

test('readFileHandler：mode=signatures 含行範圍', async () => {
  const p = w('sig.ts', 'function foo() {\n  const x = 1;\n}\nclass Bar {\n  method() {}\n}\nconst c = 3;');
  const r = await readFileHandler({ file_path: p, mode: 'signatures' });
  assert.equal(r.isError, undefined);
  const body = bodyOf(r);
  assert.match(body, /mode: signatures/);
  assert.match(body, /1-3: function foo/);
  assert.match(body, /4-6: class Bar/);
  assert.match(body, /7-7: const c = 3/);
});

test('readFileHandler：mode=symbol 抽函式 body', async () => {
  const p = w('sym.ts', 'function alpha() {\n  return 1;\n}\nfunction beta() {\n  return 2;\n}');
  const r = await readFileHandler({ file_path: p, mode: 'symbol', symbol: 'beta' });
  assert.equal(r.isError, undefined);
  const body = bodyOf(r);
  assert.match(body, /\(symbol: beta, lines: 4-6\)/);
  assert.match(body, /function beta/);
  assert.match(body, /return 2/);
  assert.doesNotMatch(body, /alpha/);
});

test('readFileHandler：mode=symbol 找不到 → isError', async () => {
  const p = w('sym2.ts', 'function alpha() {}');
  const r = await readFileHandler({ file_path: p, mode: 'symbol', symbol: 'nope' });
  assert.equal(r.isError, true);
});

test('readFileHandler：mode=batch 一次讀多檔', async () => {
  const p1 = w('b1.txt', 'one');
  const p2 = w('b2.txt', 'two');
  const r = await readFileHandler({ mode: 'batch', files: [p1, p2] });
  assert.equal(r.isError, undefined);
  const body = bodyOf(r);
  assert.match(body, /=== .*b1\.txt \(1 lines\) ===/);
  assert.match(body, /one/);
  assert.match(body, /two/);
});

test('readFileHandler：mode=batch 含越界檔 → 標記不中斷', async () => {
  const p = w('b3.txt', 'three');
  const r = await readFileHandler({ mode: 'batch', files: [p, '../outside.txt'] });
  assert.equal(r.isError, undefined);
  const body = bodyOf(r);
  assert.match(body, /three/);
  assert.match(body, /❌ 路徑越界被拒絕/);
});
test('readFileHandler：不存在 → isError', async () => {
  const r = await readFileHandler({ file_path: 'nope_missing.txt' }, {});
  assert.equal(r.isError, true);
});

test('readFileHandler：目錄 → isError', async () => {
  const r = await readFileHandler({ file_path: 'src' }, {});
  assert.equal(r.isError, true);
});

test('readFileHandler：traversal → isError', async () => {
  const r = await readFileHandler({ file_path: '../outside.txt' }, {});
  assert.equal(r.isError, true);
});

test('writeFileHandler：建立新檔 + byte length', async () => {
  const p = w('w1.txt', 'hello');
  const r = await writeFileHandler({ file_path: p, content: 'hello' }, {});
  assert.equal(r.isError, undefined);
  // 寫入後應可再 read（markRead）
  const r2 = await readFileHandler({ file_path: p }, {});
  assert.equal(bodyOf(r2), 'hello');
});

test('writeFileHandler：traversal → isError', async () => {
  const r = await writeFileHandler({ file_path: '../escape.txt', content: 'x' }, {});
  assert.equal(r.isError, true);
});

test('createFileHandler：建立成功', async () => {
  const p = freshRel(); // 尚不存在的 ROOT-relative 路徑，勿預寫
  const r = await createFileHandler({ file_path: p, content: 'brand new' }, {});
  assert.equal(r.isError, undefined);
});

test('createFileHandler：已存在 → 不覆寫，isError', async () => {
  const p = w('c2.txt', 'original'); // writeTmp 已建立該檔
  const r = await createFileHandler({ file_path: p, content: 'OVERWRITTEN' }, {});
  assert.equal(r.isError, true);
  // 內容未被覆寫
  const r2 = await readFileHandler({ file_path: p }, {});
  assert.equal(bodyOf(r2), 'original');
});

// ---- create_directory 測試 ----

function isDir(p: string): boolean {
  const abs = path.resolve(p);
  return fs.existsSync(abs) && fs.statSync(abs).isDirectory();
}

test('createDirectoryHandler：建立單層目錄', async () => {
  const p = freshRel(); // 尚不存在的路徑
  const r = await createDirectoryHandler({ path: p });
  assert.equal(r.isError, undefined);
  assert.ok(isDir(p), '目錄應已建立');
});

test('createDirectoryHandler：recursive 建立多層', async () => {
  const p = freshRel() + '/sub/deep';
  const r = await createDirectoryHandler({ path: p, recursive: true });
  assert.equal(r.isError, undefined);
  assert.ok(isDir(p), '多層目錄應已建立');
});

test('createDirectoryHandler：recursive:false 父目錄不存在 → isError', async () => {
  const p = freshRel() + '/sub/deep';
  const r = await createDirectoryHandler({ path: p });
  assert.equal(r.isError, true);
});

test('createDirectoryHandler：目錄已存在 → isError', async () => {
  const p = freshRel();
  await createDirectoryHandler({ path: p });
  const r = await createDirectoryHandler({ path: p });
  assert.equal(r.isError, true);
});

test('createDirectoryHandler：路徑是檔案 → isError', async () => {
  const p = w('cd-file.txt', 'x');
  const r = await createDirectoryHandler({ path: p });
  assert.equal(r.isError, true);
});

test('createDirectoryHandler：traversal → isError', async () => {
  const r = await createDirectoryHandler({ path: '../escape' });
  assert.equal(r.isError, true);
});
