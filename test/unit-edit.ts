/** edit handlers 單元測試（edit.ts） */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { editFileHandler, multiEditHandler, applyPatchHandler } from '../src/handlers/edit.ts';
import { readFileHandler } from '../src/handlers/read.ts';
import { writeTmp, cleanup } from './_util.ts';

test.before(cleanup);
test.after(() => { try { cleanup(); } catch {} });

function textOf(r: any): string { return r.content?.[0]?.text ?? ''; }

// 剝離 read_file 的 header 行（(totalLines: N, ...)），取純檔案內容
function bodyOf(r: any): string {
  return textOf(r).replace(/^\(totalLines: \d+, offset: \d+, returnedLines: \d+\)\n/, '');
}

// 寫入 temp 檔並回傳 ROOT-relative 路徑（handler file_path）
const w = (rel: string, content: string) => writeTmp(rel.replace(/^test\/_tmp\//,''), content);

// 輔助：先 read（markRead）再 edit，模擬正常流程
async function setupSession(relPath: string, sessionId = 's'): Promise<string> {
  await readFileHandler({ file_path: relPath }, { sessionId });
  return sessionId;
}

test('editFileHandler：唯一 old_string 取代成功', async () => {
  const p = w('e1.txt', 'one\ntwo\nthree');
  const sid = await setupSession(p);
  const r = await editFileHandler({ file_path: p, old_string: 'two', new_string: 'TWO' }, { sessionId: sid });
  assert.equal(r.isError, undefined);
  const r2 = await readFileHandler({ file_path: p }, { sessionId: sid });
  assert.equal(bodyOf(r2), 'one\nTWO\nthree');
});

test('editFileHandler：old_string 不存在 → isError', async () => {
  const p = w('e2.txt', 'abc');
  const sid = await setupSession(p);
  const r = await editFileHandler({ file_path: p, old_string: 'zzz', new_string: 'x' }, { sessionId: sid });
  assert.equal(r.isError, true);
});

test('editFileHandler：old_string 多次出現（不唯一）→ isError', async () => {
  const p = w('e3.txt', 'dup\ndup');
  const sid = await setupSession(p);
  const r = await editFileHandler({ file_path: p, old_string: 'dup', new_string: 'X' }, { sessionId: sid });
  assert.equal(r.isError, true);
});

test('editFileHandler：未 read（read-before-edit）→ isError', async () => {
  const p = w('e4.txt', 'hello');
  const r = await editFileHandler({ file_path: p, old_string: 'hello', new_string: 'hi' }, { sessionId: 'never-read-sid' });
  assert.equal(r.isError, true);
});

test('multiEditHandler：多筆依序套用成功', async () => {
  const p = w('m1.txt', 'a\nb\nc');
  const sid = await setupSession(p);
  const r = await multiEditHandler(
    { file_path: p, edits: [ { old_string: 'a', new_string: 'A' }, { old_string: 'c', new_string: 'C' } ] },
    { sessionId: sid }
  );
  assert.equal(r.isError, undefined);
  const r2 = await readFileHandler({ file_path: p }, { sessionId: sid });
  assert.equal(bodyOf(r2), 'A\nb\nC');
});

test('multiEditHandler：任一筆失敗則中止並回報第 N 筆', async () => {
  const p = w('m2.txt', 'a\nb\nc');
  const sid = await setupSession(p);
  const r = await multiEditHandler(
    { file_path: p, edits: [ { old_string: 'a', new_string: 'A' }, { old_string: 'NOPE', new_string: 'Z' } ] },
    { sessionId: sid }
  );
  assert.equal(r.isError, true);
  // 第一筆未寫入（整體 atomic）：原文仍為 a\nb\nc
  const r2 = await readFileHandler({ file_path: p }, { sessionId: sid });
  assert.equal(bodyOf(r2), 'a\nb\nc');
});

test('applyPatchHandler：解析 hunk 並套用', async () => {
  const p = w('p1.txt', 'line1\nline2\nline3');
  const sid = await setupSession(p);
  // unified diff：context/unchanged 行需前導空格，移除以 '-'、新增以 '+'
  const patch = [
    '--- a/p1.txt',
    '+++ b/p1.txt',
    '@@ -1,3 +1,3 @@',
    ' line1',   // context 行（帶前導空格）→ oldLines + newLines
    '-line2',   // 移除 → oldLines
    '+LINE2',   // 新增 → newLines
  ].join('\n');
  const r = await applyPatchHandler({ file_path: p, patch }, { sessionId: sid });
  assert.equal(r.isError, undefined);
  const r2 = await readFileHandler({ file_path: p }, { sessionId: sid });
  assert.equal(bodyOf(r2), 'line1\nLINE2\nline3');
});

test('applyPatchHandler：hunk 與原文不符 → isError', async () => {
  const p = w('p2.txt', 'line1\nline2');
  const sid = await setupSession(p);
  // context 行 'lineX' 與原文 line1 不符 → hunk mismatch
  const patch = [
    '@@ -1,2 +1,2 @@',
    ' lineX',   // 與原文 line1 不符（帶前導空格，故被視為 context）
    '-line2',
    '+LINE2',
  ].join('\n');
  const r = await applyPatchHandler({ file_path: p, patch }, { sessionId: sid });
  assert.equal(r.isError, true);
});

test('applyPatchHandler：無 hunk → isError', async () => {
  const p = w('p3.txt', 'hello');
  const sid = await setupSession(p);
  const r = await applyPatchHandler({ file_path: p, patch: 'no hunk here' }, { sessionId: sid });
  assert.equal(r.isError, true);
});

// ---- Stage 2：多檔 patch + context 行進階 ----

test('applyPatchHandler：多檔 patch（diff --git 分隔）自動解析路徑', async () => {
  // 兩個檔案都先 read（markRead）
  const p1 = w('mp1.txt', 'a1\nb1\nc1');
  const p2 = w('mp2.txt', 'x1\ny1\nz1');
  const sid = 'multi-file-sid';
  await readFileHandler({ file_path: p1 }, { sessionId: sid });
  await readFileHandler({ file_path: p2 }, { sessionId: sid });

  // 不提供 file_path，patch 內含 diff --git 分隔兩檔
  const patch = [
    'diff --git a/' + p1 + ' b/' + p1,
    '--- a/' + p1,
    '+++ b/' + p1,
    '@@ -1,3 +1,3 @@',
    ' a1',
    '-b1',
    '+B1',
    ' c1',
    'diff --git a/' + p2 + ' b/' + p2,
    '--- a/' + p2,
    '+++ b/' + p2,
    '@@ -1,3 +1,3 @@',
    ' x1',
    '-y1',
    '+Y1',
    ' z1',
  ].join('\n');

  const r = await applyPatchHandler({ patch }, { sessionId: sid });
  assert.equal(r.isError, undefined);

  const r1 = await readFileHandler({ file_path: p1 }, { sessionId: sid });
  assert.equal(bodyOf(r1), 'a1\nB1\nc1');
  const r2 = await readFileHandler({ file_path: p2 }, { sessionId: sid });
  assert.equal(bodyOf(r2), 'x1\nY1\nz1');
});

test('applyPatchHandler：多檔 patch 任一檔未 read → isError（read-before-edit）', async () => {
  const p1 = w('mp3.txt', 'a\nb\nc');
  const p2 = w('mp4.txt', 'x\ny\nz');
  const sid = 'multi-file-no-read-sid';
  // 只 read p1，未 read p2
  await readFileHandler({ file_path: p1 }, { sessionId: sid });

  const patch = [
    'diff --git a/' + p1 + ' b/' + p1,
    '--- a/' + p1,
    '+++ b/' + p1,
    '@@ -1,3 +1,3 @@',
    ' a',
    '-b',
    '+B',
    ' c',
    'diff --git a/' + p2 + ' b/' + p2,
    '--- a/' + p2,
    '+++ b/' + p2,
    '@@ -1,3 +1,3 @@',
    ' x',
    '-y',
    '+Y',
    ' z',
  ].join('\n');

  const r = await applyPatchHandler({ patch }, { sessionId: sid });
  assert.equal(r.isError, true);
  // 錯誤訊息應指出未讀取的檔案
  assert.ok(textOf(r).includes(p2));
});

test('applyPatchHandler：單檔 patch 搭配 file_path（向後相容）', async () => {
  const p = w('mp5.txt', 'l1\nl2\nl3');
  const sid = await setupSession(p);
  // 無 diff --git，只有 ---/+++ 與 hunk，但提供 file_path
  const patch = [
    '--- a/' + p,
    '+++ b/' + p,
    '@@ -1,3 +1,3 @@',
    ' l1',
    '-l2',
    '+L2',
    ' l3',
  ].join('\n');
  const r = await applyPatchHandler({ file_path: p, patch }, { sessionId: sid });
  assert.equal(r.isError, undefined);
  const r2 = await readFileHandler({ file_path: p }, { sessionId: sid });
  assert.equal(bodyOf(r2), 'l1\nL2\nl3');
});

test('applyPatchHandler：context 行 fuzz 比對（行號略偏移仍可定位）', async () => {
  const p = w('mp6.txt', 'head\nctx1\nctx2\nctx3\ntarget\nctx4\nctx5\nctx6\ntail');
  const sid = await setupSession(p);
  // hunk 標頭聲稱從第 1 行開始，但實際 target 在第 5 行；context 行可 fuzz 定位
  const patch = [
    '@@ -1,6 +1,6 @@',
    ' ctx2',
    ' ctx3',
    '-target',
    '+TARGET',
    ' ctx4',
    ' ctx5',
  ].join('\n');
  const r = await applyPatchHandler({ file_path: p, patch }, { sessionId: sid });
  assert.equal(r.isError, undefined);
  const r2 = await readFileHandler({ file_path: p }, { sessionId: sid });
  assert.equal(bodyOf(r2), 'head\nctx1\nctx2\nctx3\nTARGET\nctx4\nctx5\nctx6\ntail');
});

test('applyPatchHandler：\\ No newline at end of file 標記被忽略', async () => {
  const p = w('mp7.txt', 'line1\nline2');
  const sid = await setupSession(p);
  const patch = [
    '@@ -1,2 +1,2 @@',
    ' line1',
    '-line2',
    '+LINE2',
    '\\ No newline at end of file',
  ].join('\n');
  const r = await applyPatchHandler({ file_path: p, patch }, { sessionId: sid });
  assert.equal(r.isError, undefined);
  const r2 = await readFileHandler({ file_path: p }, { sessionId: sid });
  assert.equal(bodyOf(r2), 'line1\nLINE2');
});
