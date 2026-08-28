/** dangerous handlers 單元測試（dangerous.ts） */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as path from 'node:path';
import { deleteHandler, moveHandler, copyHandler } from '../src/handlers/dangerous.ts';
import { writeTmp, cleanup } from './_util.ts';

test.before(cleanup);
test.after(() => { try { cleanup(); } catch {} });

function textOf(r: any): string { return r.content?.[0]?.text ?? ''; }
// writeTmp 回傳 ROOT-relative 路徑，handler path / source / destination 適用。
const w = (rel: string, content = '') => writeTmp(rel.replace(/^test\/_tmp\//,''), content);
// 取得某檔所在目錄的絕對路徑（handler path / source 適用）
const dirOf = (rel: string) => path.dirname(path.resolve(w(rel)));

test('deleteHandler：刪檔成功', async () => {
  const p = w('d1.txt', 'x'); // test/_tmp/d1.txt
  const r = await deleteHandler({ path: p });
  assert.equal(r.isError, undefined);
});

test('deleteHandler：目錄需 recursive', async () => {
  const p = w('d2dir/sub.txt', 'x'); // test/_tmp/d2dir/sub.txt
  const r = await deleteHandler({ path: dirOf('d2dir/sub.txt') }); // recursive unset → false, not empty
  assert.equal(r.isError, true);
});

test('deleteHandler：不存在 → isError', async () => {
  const r = await deleteHandler({ path: 'no_such_delete.txt' });
  assert.equal(r.isError, true);
});

test('moveHandler：移動成功', async () => {
  const src = w('mv_src.txt', 'data'); // test/_tmp/mv_src.txt
  const r = await moveHandler({ source: src, destination: 'mv_dst_fixed.txt' });
  assert.equal(r.isError, undefined);
});

test('moveHandler：source 不存在 → isError', async () => {
  const r = await moveHandler({ source: 'nope_src.txt', destination: 'x_out.txt' });
  assert.equal(r.isError, true);
});

test('moveHandler：destination traversal → isError', async () => {
  const src = w('mv_ok.txt', 'data'); // test/_tmp/mv_ok.txt
  const r = await moveHandler({ source: src, destination: '../escape_moved.txt' });
  assert.equal(r.isError, true);
});

test('copyHandler：複製檔成功', async () => {
  const src = w('cp_src.txt', 'payload'); // test/_tmp/cp_src.txt
  const r = await copyHandler({ source: src, destination: 'cp_dst_fixed.txt' });
  assert.equal(r.isError, undefined);
});

test('copyHandler：目錄需 recursive', async () => {
  const src = w('cpdir/a.txt', 'x'); // test/_tmp/cpdir/a.txt
  const r = await copyHandler({ source: dirOf('cpdir/a.txt'), destination: 'cpdir_copy' }); // recursive unset
  assert.equal(r.isError, true);
});

test('copyHandler：source 不存在 → isError', async () => {
  const r = await copyHandler({ source: 'nope_src.txt', destination: 'x_out2.txt' });
  assert.equal(r.isError, true);
});
