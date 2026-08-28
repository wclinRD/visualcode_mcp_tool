/** security.ts 單元測試 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as path from 'node:path';
import { resolveWithinRoot, traversalError, readState, exists, isDirectory } from '../src/security.ts';

test('resolveWithinRoot：ROOT 內相對路徑回傳絕對路徑', () => {
  const r = resolveWithinRoot('src/index.ts');
  assert.ok(r);
  assert.equal(path.isAbsolute(r!), true);
  assert.equal(r!.startsWith(path.resolve(process.cwd()) + path.sep), true);
});

test('resolveWithinRoot：ROOT 本身回傳 ROOT', () => {
  const root = path.resolve(process.cwd());
  assert.equal(resolveWithinRoot('.'), root);
});

test('resolveWithinRoot：../ traversal 出界回傳 null', () => {
  assert.equal(resolveWithinRoot('../secret.txt'), null);
});

test('resolveWithinRoot：絕對路徑出界回傳 null', () => {
  assert.equal(resolveWithinRoot('/etc/passwd'), null);
});

test('traversalError：訊息含被拒路徑與 ROOT', () => {
  const msg = traversalError('../x');
  assert.match(msg, /../);
  assert.ok(msg.includes(path.resolve(process.cwd())));
});

test('ReadState：markRead → hasRead 為 true', () => {
  const sid = 's1';
  readState.markRead(sid, path.resolve(process.cwd(), 'a.txt'));
  assert.equal(readState.hasRead(sid, a_txt()), true);
});

test('ReadState：未 read 回傳 false', () => {
  const sid = 's2';
  assert.equal(readState.hasRead(sid, '/tmp/never.txt'), false);
});

test('ReadState：clearSession 後狀態清除', () => {
  const sid = 's3';
  readState.markRead(sid, path.resolve(process.cwd(), 'b.txt'));
  assert.equal(readState.hasRead(sid, b_txt()), true);
  readState.clearSession(sid);
  assert.equal(readState.hasRead(sid, b_txt()), false);
});

test('ReadState：多 session 隔離', () => {
  readState.markRead('sa', path.resolve(process.cwd(), 'c.txt'));
  assert.equal(readState.hasRead('sb', c_txt()), false);
});

function a_txt() { return path.resolve(process.cwd(), 'a.txt'); }
function b_txt() { return path.resolve(process.cwd(), 'b.txt'); }
function c_txt() { return path.resolve(process.cwd(), 'c.txt'); }

test('exists：存在檔 true / 不存在 false', () => {
  assert.equal(exists(path.resolve(process.cwd(), 'package.json')), true);
  assert.equal(exists('/no/such/file.xyz'), false);
});

test('isDirectory：目錄 true / 檔 false', () => {
  assert.equal(isDirectory(path.resolve(process.cwd(), 'src')), true);
  assert.equal(isDirectory(path.resolve(process.cwd(), 'package.json')), false);
});
