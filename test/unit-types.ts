/** types.ts 單元測試 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ok, fail, structured } from '../src/types.ts';

test('ok：無 isError、含 content 與 title', () => {
  const r = ok('hello world', 'my-tool: name');
  assert.equal(r.isError, undefined);
  assert.deepEqual(r.content, [{ type: 'text', text: 'hello world' }]);
  assert.equal(r.title, 'my-tool: name');
});

test('ok：無 title 時仍成立', () => {
  const r = ok('plain');
  assert.equal(r.title, undefined);
  assert.ok(Array.isArray(r.content));
});

test('fail：isError:true、含 text', () => {
  const r = fail('boom occurred', 'error-title');
  assert.equal(r.isError, true);
  assert.deepEqual(r.content, [{ type: 'text', text: 'boom occurred' }]);
  assert.equal(r.title, 'error-title');
});

test('structured：含 structuredContent 資料', () => {
  const r = structured('text line', { count: 3, items: ['a'] }, 'meta-tool');
  assert.equal(r.isError, undefined);
  assert.deepEqual(r.structuredContent, { count: 3, items: ['a'] });
  assert.equal(r.title, 'meta-tool');
});
