/** search handlers 單元測試（search.ts） */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as path from 'node:path';
import { listDirHandler, globFileHandler, grepFileHandler, fileInfoHandler } from '../src/handlers/search.ts';
import { READ_ONLY_ROOTS, resolveReadPath, resolveWithinRoot, isWithinAnyRoot } from '../src/security.ts';
import { writeTmp, cleanup } from './_util.ts';

test.before(cleanup);
test.after(() => { try { cleanup(); } catch {} });

function structuredOf(r: any): any { return r.structuredContent; }
// writeTmp 回傳 ROOT-relative 路徑，handler path / include 適用。
const w = (rel: string, content = '') => writeTmp(rel.replace(/^test\/_tmp\//,''), content);

test('listDirHandler：列出目录 entries', async () => {
  const f = w('sub/a.txt', 'x'); // returns test/_tmp/sub/a.txt
  const dir = path.dirname(path.resolve(f)); // <ROOT>/test/_tmp/sub (abs)
  const r = await listDirHandler({ path: dir });
  assert.equal(r.isError, undefined);
  const entries = structuredOf(r).entries as Array<{ name: string }>;
  assert.ok(entries.some((e) => e.name === 'a.txt'));
});

test('listDirHandler：非目錄 → isError', async () => {
  const f = w('one.txt', 'x');
  const r = await listDirHandler({ path: f });
  assert.equal(r.isError, true);
});

test('globFileHandler：pattern 匹配 .ts', async () => {
  const r = await globFileHandler({ pattern: '**/*.ts' });
  assert.equal(r.isError, undefined);
  const matches = structuredOf(r).matches as string[];
  assert.ok(matches.length > 0);
});

test('globFileHandler：無匹配 → count:0', async () => {
  const r = await globFileHandler({ pattern: '**/*.no_such_ext_xyz' });
  assert.equal(r.isError, undefined);
  assert.equal(structuredOf(r).count, 0);
});

test('grepFileHandler：regex 命中', async () => {
  const f = w('g1.txt', 'foo\nbar\nbaz');
  const r = await grepFileHandler({ pattern: '^ba', include: f });
  assert.equal(r.isError, undefined);
  const results = structuredOf(r).results as Array<{ text: string }>;
  assert.ok(results.some((x) => /bar/.test(x.text)));
});

test('grepFileHandler：invalid regex → isError', async () => {
  const r = await grepFileHandler({ pattern: '([' }); // invalid regex
  assert.equal(r.isError, true);
});

test('grepFileHandler：max_results 上限', async () => {
  const f = w('g2.txt', 'hit\nhit\nhit');
  const r = await grepFileHandler({ pattern: 'hit', include: f, max_results: 1 });
  assert.equal(structuredOf(r).count, 1);
});

test('grepFileHandler：絕對路徑 include 單檔', async () => {
  // 回歸：path.join(ROOT, absPath) 會重複拼接 → count 0
  const f = w('g3.txt', 'alpha\nbeta');
  const abs = path.resolve(f);
  const r = await grepFileHandler({ pattern: 'alpha', include: abs });
  assert.equal(r.isError, undefined);
  assert.equal(structuredOf(r).count, 1);
});

test('grepFileHandler：regex:false literal 匹配', async () => {
  // 回歸：regex 模式 . 會匹配任意字元（foo.bar 命中 fooXbar）
  const f = w('g4.txt', 'foo.bar\nfooXbar');
  const r = await grepFileHandler({ pattern: 'foo.bar', include: f, regex: false });
  assert.equal(r.isError, undefined);
  const results = structuredOf(r).results as Array<{ line: number }>;
  assert.deepEqual(results.map((x) => x.line), [1]);
});

test('grepFileHandler：$ 不匹配幽靈空行', async () => {
  // 回歸：split('\n') 尾端空元素讓 $ 多匹配 1 行
  const f = w('g5.txt', 'a\nb\nc');
  const r = await grepFileHandler({ pattern: '$', include: f });
  assert.equal(r.isError, undefined);
  assert.equal(structuredOf(r).count, 3);
});

test('grepFileHandler：越界絕對路徑 include → isError', async () => {
  const r = await grepFileHandler({ pattern: 'x', include: '/etc/passwd' });
  assert.equal(r.isError, true);
});

test('fileInfoHandler：stat size/type', async () => {
  const f = w('info.txt', '12345'); // 5 bytes
  const r = await fileInfoHandler({ path: f });
  assert.equal(r.isError, undefined);
  const info = structuredOf(r);
  assert.ok(info.size >= 5);
});

test('fileInfoHandler：不存在 → isError', async () => {
  const r = await fileInfoHandler({ path: 'no_such_file_xyz.txt' });
  assert.equal(r.isError, true);
});

test('fileInfoHandler：traversal → isError', async () => {
  const r = await fileInfoHandler({ path: '../outside.txt' });
  assert.equal(r.isError, true);
});

test('唯讀白名單：resolveReadPath 允許、resolveWithinRoot 拒絕', () => {
  const whitelist = '/tmp/vscode-file-mcp-whitelist-test';
  READ_ONLY_ROOTS.push(whitelist);
  try {
    // 白名單內：讀取允許
    assert.equal(resolveReadPath(whitelist + '/large-result.txt'), whitelist + '/large-result.txt');
    // 白名單內：寫入仍拒絕
    assert.equal(resolveWithinRoot(whitelist + '/large-result.txt'), null);
    // ROOT 內：兩者皆允許
    const rootPath = resolveReadPath('test/_tmp/whitelist.txt');
    assert.ok(rootPath);
    assert.ok(resolveWithinRoot('test/_tmp/whitelist.txt'));
    // 完全越界：兩者皆拒絕
    assert.equal(resolveReadPath('/etc/passwd'), null);
    assert.equal(resolveWithinRoot('/etc/passwd'), null);
    // isWithinAnyRoot 純函式
    assert.equal(isWithinAnyRoot(whitelist + '/x', [whitelist]), true);
    assert.equal(isWithinAnyRoot('/etc/passwd', [whitelist]), false);
  } finally {
    READ_ONLY_ROOTS.pop();
  }
});

// ---- grep_file 強化測試 ----

test('grepFileHandler：ignore_case 忽略大小寫', async () => {
  const f = w('g6.txt', 'Foo\nbar\nBAZ');
  const r = await grepFileHandler({ pattern: 'foo', include: f, ignore_case: true });
  assert.equal(structuredOf(r).count, 1);
  const r2 = await grepFileHandler({ pattern: 'foo', include: f });
  assert.equal(structuredOf(r2).count, 0);
});

test('grepFileHandler：word 整字匹配', async () => {
  const f = w('g7.txt', 'cat\nconcatenate\ncat!');
  const r = await grepFileHandler({ pattern: 'cat', include: f, word: true });
  assert.equal(structuredOf(r).count, 2); // cat 與 cat!（\b 在 ! 前成立）
});

test('grepFileHandler：invert 反向匹配', async () => {
  const f = w('g8.txt', 'keep\nskip\nkeep');
  const r = await grepFileHandler({ pattern: 'skip', include: f, invert: true });
  const results = structuredOf(r).results as Array<{ line: number }>;
  assert.deepEqual(results.map((x) => x.line), [1, 3]);
});

test('grepFileHandler：context 前後行', async () => {
  const f = w('g9.txt', 'a\nb\nHIT\nc\nd');
  const r = await grepFileHandler({ pattern: 'HIT', include: f, context: 1 });
  const results = structuredOf(r).results as Array<{ before: string[]; after: string[] }>;
  assert.deepEqual(results[0].before, ['b']);
  assert.deepEqual(results[0].after, ['c']);
});

test('grepFileHandler：count_only 計數', async () => {
  const f = w('g10.txt', 'hit\nmiss\nhit\nhit');
  const r = await grepFileHandler({ pattern: 'hit', include: f, count_only: true });
  const counts = structuredOf(r).counts as Array<{ count: number }>;
  assert.equal(counts[0].count, 3);
  assert.equal(structuredOf(r).total, 3);
});

test('grepFileHandler：files_only 檔案清單', async () => {
  const f1 = w('g11a.txt', 'needle');
  w('g11b.txt', 'nothing');
  const r = await grepFileHandler({ pattern: 'needle', include: '**/g11*.txt', files_only: true });
  const files = structuredOf(r).files as string[];
  assert.equal(files.length, 1);
  assert.ok(files[0].endsWith('g11a.txt'));
});

test('grepFileHandler：exclude 排除目錄', async () => {
  w('keep/g12.txt', 'needle');
  w('skip/g12.txt', 'needle');
  const r = await grepFileHandler({ pattern: 'needle', include: '**/g12.txt', exclude: '**/skip/**' });
  const results = structuredOf(r).results as Array<{ file: string }>;
  assert.equal(results.length, 1);
  assert.ok(results[0].file.includes('keep'));
});

test('grepFileHandler：max_file_size 跳過大檔', async () => {
  w('g13.txt', 'needle\n' + 'x'.repeat(1000));
  const r = await grepFileHandler({ pattern: 'needle', include: '**/g13.txt', max_file_size: 100 });
  assert.equal(structuredOf(r).count, 0);
});

test('grepFileHandler：global flag regex 不跳行（bug 修復）', async () => {
  const f = w('g14.txt', 'hit\nhit\nhit\nhit');
  const r = await grepFileHandler({ pattern: 'hit', include: f, regex: true });
  // 若 lastIndex 未重置，global regex 會跳行 → 只匹配 2 行
  assert.equal(structuredOf(r).count, 4);
});

test('grepFileHandler：sort=line 依行號排序', async () => {
  const f = w('g15.txt', 'z\nhit\na\nhit');
  const r = await grepFileHandler({ pattern: 'hit', include: f, sort: 'line' });
  const results = structuredOf(r).results as Array<{ line: number }>;
  assert.deepEqual(results.map((x) => x.line), [2, 4]);
});

test('grepFileHandler：預設 include 涵蓋隱藏檔（bug 修復）', async () => {
  // 回歸：glob **/* 不匹配 dotfiles → 隱藏檔 grep 不到
  w('.hidden.txt', 'secret_needle');
  const r = await grepFileHandler({ pattern: 'secret_needle', files_only: true });
  assert.equal(r.isError, undefined);
  const files = structuredOf(r).files as string[];
  assert.ok(files.some((x) => x.endsWith('.hidden.txt')), '應匹配到隱藏檔 .hidden.txt');
});
