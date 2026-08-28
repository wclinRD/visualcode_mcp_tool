/**
 * edit.ts — edit_file, multi_edit, apply_patch
 *
 * 所有編輯操作都套用 read-before-edit：若該 session 未先 read 過目標檔，回傳錯誤。
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import { z } from 'zod';
import {
  resolveWithinRoot,
  traversalError,
  readState,
  getSessionId,
  exists,
  isDirectory,
} from '../security.js';
import { ok, fail } from '../types.js';

/** 檢查 read-before-edit 前置條件 */
function requireRead(sessionId: string, resolved: string, filePath: string) {
  if (!exists(resolved)) return fail(`檔案不存在：${filePath}`);
  if (isDirectory(resolved)) return fail(`'${filePath}' 是目錄，不是檔案。`);
  if (!readState.hasRead(sessionId, resolved)) {
    return fail(
      `read-before-edit 檢查未通過：尚未讀取 '${filePath}'。請先呼叫 read_file 讀取該檔，再進行編輯，以避免盲目覆寫。`
    );
  }
  return null;
}

/** 單一取代（old_string 必須唯一） */
function applySingleReplace(content: string, oldString: string, newString: string): { content: string; count: number } | { error: string } {
  const idx = content.indexOf(oldString);
  if (idx === -1) return { error: `找不到要取代的文字：\n${oldString}` };
  const second = content.indexOf(oldString, idx + 1);
  if (second !== -1) return { error: `old_string 出現多次（不唯一），請提供更多上下文。` };
  return { content: content.slice(0, idx) + newString + content.slice(idx + oldString.length), count: 1 };
}

/** 單筆取代的輸入欄位（old_string + new_string） */
const singleEditFields = {
  old_string: z.string().optional().describe('要被取代的原文（需唯一）'),
  new_string: z.string().optional().describe('取代後的新文字'),
};

/** 多筆取代的輸入欄位（edits array） */
const editsArrayField = {
  edits: z
    .array(
      z.object({
        old_string: z.string(),
        new_string: z.string(),
      })
    )
    .min(1)
    .optional()
    .describe('依序套用的取代清單（與 old_string/new_string 二選一）'),
};

/** edit_file：單筆取代或 edits array 多筆取代（read-before-edit） */
export const editFileSchema = z
  .object({
    file_path: z.string().describe('要編輯的檔案路徑'),
    ...singleEditFields,
    ...editsArrayField,
  })
  .refine(
    (v) => {
      const hasSingle = v.old_string !== undefined || v.new_string !== undefined;
      const hasEdits = v.edits !== undefined;
      // 單筆必須同時提供 old_string 與 new_string
      if (hasSingle && !(v.old_string !== undefined && v.new_string !== undefined)) {
        return false;
      }
      // 必須提供其中一種（單筆或 edits），且不可同時提供兩者
      return (hasSingle || hasEdits) && !(hasSingle && hasEdits);
    },
    {
      message:
        'edit_file 需提供 old_string + new_string（單筆）或 edits array（多筆），且兩者擇一，不可同時提供。',
    }
  );

export async function editFileHandler(args: z.infer<typeof editFileSchema>, ctx: { sessionId?: string }) {
  const resolved = resolveWithinRoot(args.file_path);
  if (!resolved) return fail(traversalError(args.file_path));
  const sessionId = getSessionId(ctx);
  const pre = requireRead(sessionId, resolved, args.file_path);
  if (pre) return pre;

  try {
    const original = fs.readFileSync(resolved, 'utf8');
    let content = original;
    let applied = 0;

    if (args.edits) {
      // 多筆取代（edits array）
      for (const edit of args.edits) {
        const result = applySingleReplace(content, edit.old_string, edit.new_string);
        if ('error' in result) {
          return fail(`第 ${applied + 1} 筆取代失敗：${result.error}`);
        }
        content = result.content;
        applied++;
      }
    } else {
      // 單筆取代（old_string + new_string）
      const result = applySingleReplace(content, args.old_string!, args.new_string!);
      if ('error' in result) return fail(result.error);
      content = result.content;
      applied = 1;
    }

    fs.writeFileSync(resolved, content, 'utf8');
    readState.markRead(sessionId, resolved);
    return ok(`已取代 ${applied} 處於 ${resolved}`, `edit_file: ${path.basename(resolved)}`);
  } catch (e) {
    return fail(`編輯失敗：${(e as Error).message}`);
  }
}

/** multi_edit：多筆取代（依序套用，任一失敗則中止） */
export const multiEditSchema = z.object({
  file_path: z.string().describe('要編輯的檔案路徑'),
  edits: z
    .array(
      z.object({
        old_string: z.string(),
        new_string: z.string(),
      })
    )
    .min(1)
    .describe('依序套用的取代清單'),
});

export async function multiEditHandler(args: z.infer<typeof multiEditSchema>, ctx: { sessionId?: string }) {
  const resolved = resolveWithinRoot(args.file_path);
  if (!resolved) return fail(traversalError(args.file_path));
  const sessionId = getSessionId(ctx);
  const pre = requireRead(sessionId, resolved, args.file_path);
  if (pre) return pre;

  try {
    let content = fs.readFileSync(resolved, 'utf8');
    let applied = 0;
    for (const edit of args.edits) {
      const result = applySingleReplace(content, edit.old_string, edit.new_string);
      if ('error' in result) {
        return fail(`第 ${applied + 1} 筆取代失敗：${result.error}`);
      }
      content = result.content;
      applied++;
    }
    fs.writeFileSync(resolved, content, 'utf8');
    readState.markRead(sessionId, resolved);
    return ok(`已套用 ${applied} 筆取代於 ${resolved}`, `multi_edit: ${path.basename(resolved)}`);
  } catch (e) {
    return fail(`編輯失敗：${(e as Error).message}`);
  }
}

/** apply_patch：以 unified diff 格式套用 patch */
/** apply_patch：以 unified diff 格式套用 patch（支援多檔 + context 行） */
export const applyPatchSchema = z.object({
  file_path: z
    .string()
    .optional()
    .describe('要套用 patch 的檔案路徑（可選；若 patch 含 diff --git / --- +++ 標頭則自動解析多檔路徑）'),
  patch: z.string().describe('unified diff / git patch 內容（可含多檔區塊）'),
});

/** 單一 hunk：oldStart（1-indexed）、oldLines（被移除+context）、newLines（新增+context） */
interface Hunk {
  oldStart: number;
  oldLines: string[];
  newLines: string[];
}

/** 單一檔案區塊：目標路徑（patch 內解析）與其 hunks */
interface FilePatch {
  filePath: string;
  hunks: Hunk[];
}

/** 從 diff 標頭行解析目標檔案路徑（處理 a/ b/ 前綴與 /dev/null） */
function parseTargetPath(header: string): string | null {
  // 支援：--- a/foo.txt、+++ b/foo.txt、diff --git a/foo.txt b/foo.txt
  const m = header.match(/^(?:---|\+\+\+)\s+(?:a\/|b\/)?(.+)$/);
  if (m) {
    const p = m[1].trim();
    if (p === '/dev/null') return null;
    return p;
  }
  const dg = header.match(/^diff --git a\/(.+) b\/(.+)$/);
  if (dg) return dg[2].trim();
  return null;
}

/**
 * 解析 unified diff / git patch 成多檔區塊。
 * 支援：
 *  - `diff --git a/... b/...` 分隔多檔
 *  - `--- a/...` / `+++ b/...` 標頭
 *  - `@@ -a,b +c,d @@` hunk（含 context 行，前導空格）
 *  - `\ No newline at end of file` 標記（忽略）
 */
function parsePatch(patch: string): FilePatch[] {
  const files: FilePatch[] = [];
  let currentFile: FilePatch | null = null;
  let currentHunk: Hunk | null = null;
  let pendingPath: string | null = null;

  const lines = patch.split('\n');
  for (const raw of lines) {
    const line = raw;

    // 檔案分隔標頭
    if (line.startsWith('diff --git ')) {
      if (currentFile && currentFile.hunks.length > 0) files.push(currentFile);
      const p = parseTargetPath(line);
      currentFile = p ? { filePath: p, hunks: [] } : null;
      currentHunk = null;
      pendingPath = null;
      continue;
    }

    // --- / +++ 標頭：設定目標路徑（若尚未由 diff --git 決定）
    if (line.startsWith('--- ') || line.startsWith('+++ ')) {
      const p = parseTargetPath(line);
      if (p) {
        if (currentFile && currentFile.hunks.length === 0 && currentFile.filePath === '') {
          currentFile.filePath = p;
        } else if (!currentFile) {
          currentFile = { filePath: p, hunks: [] };
        } else if (currentFile.hunks.length === 0) {
          // 已由 diff --git 決定路徑，忽略
        }
      }
      pendingPath = null;
      continue;
    }

    // hunk 標頭
    const hunkMatch = line.match(/^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/);
    if (hunkMatch) {
      if (!currentFile) currentFile = { filePath: '', hunks: [] };
      currentHunk = { oldStart: parseInt(hunkMatch[1], 10), oldLines: [], newLines: [] };
      currentFile.hunks.push(currentHunk);
      continue;
    }

    if (!currentFile || !currentHunk) continue;

    // \ No newline at end of file → 忽略
    if (line.startsWith('\\ ')) continue;

    if (line.startsWith('-')) currentHunk.oldLines.push(line.slice(1));
    else if (line.startsWith('+')) currentHunk.newLines.push(line.slice(1));
    else if (line.startsWith(' ')) {
      currentHunk.oldLines.push(line.slice(1));
      currentHunk.newLines.push(line.slice(1));
    }
  }

  if (currentFile && currentFile.hunks.length > 0) files.push(currentFile);
  return files;
}

/**
 * 將單一檔案的一組 hunks 套用到內容行陣列。
 * 由後往前套用避免行號位移；context 行以精確比對為主，允許 fuzz（前後各 1 行內）定位。
 */
function applyHunksToLines(lines: string[], hunks: Hunk[]): { lines: string[]; applied: number } | { error: string } {
  let result = lines;
  let applied = 0;
  for (let i = hunks.length - 1; i >= 0; i--) {
    const hunk = hunks[i];
    const startIdx = hunk.oldStart - 1; // 0-indexed

    // 精確比對：oldLines 與原文相符
    let matched = true;
    for (let j = 0; j < hunk.oldLines.length; j++) {
      if (result[startIdx + j] !== hunk.oldLines[j]) {
        matched = false;
        break;
      }
    }

    if (!matched) {
      // fuzz 比對：在 ±fuzz 行範圍內尋找符合 oldLines 的位置
      const fuzz = 3;
      let foundIdx = -1;
      const lo = Math.max(0, startIdx - fuzz);
      const hi = Math.min(result.length - hunk.oldLines.length, startIdx + fuzz);
      for (let k = lo; k <= hi; k++) {
        let ok = true;
        for (let j = 0; j < hunk.oldLines.length; j++) {
          if (result[k + j] !== hunk.oldLines[j]) { ok = false; break; }
        }
        if (ok) { foundIdx = k; break; }
      }
      if (foundIdx === -1) {
        return { error: `patch 第 ${i + 1} 個 hunk 與原文不符（預期第 ${startIdx + 1} 行起，fuzz 範圍內亦無匹配）。` };
      }
      const before = result.slice(0, foundIdx);
      const after = result.slice(foundIdx + hunk.oldLines.length);
      result = [...before, ...hunk.newLines, ...after];
    } else {
      const before = result.slice(0, startIdx);
      const after = result.slice(startIdx + hunk.oldLines.length);
      result = [...before, ...hunk.newLines, ...after];
    }
    applied++;
  }
  return { lines: result, applied };
}

export async function applyPatchHandler(args: z.infer<typeof applyPatchSchema>, ctx: { sessionId?: string }) {
  const sessionId = getSessionId(ctx);

  try {
    const files = parsePatch(args.patch);
    if (files.length === 0) return fail('無法解析 patch：找不到 @@ hunk 標頭或檔案標頭。');

    // 決定目標檔案集合：若提供 file_path 且 patch 為單檔，則強制套用到該檔；否則用 patch 內解析的路徑
    let targets: { filePath: string; hunks: Hunk[] }[];
    if (args.file_path && files.length === 1 && files[0].filePath === '') {
      targets = [{ filePath: args.file_path, hunks: files[0].hunks }];
    } else if (args.file_path && files.length === 1) {
      // 單檔 patch 但 file_path 明確指定 → 以 file_path 為準
      targets = [{ filePath: args.file_path, hunks: files[0].hunks }];
    } else {
      targets = files;
    }

    const results: string[] = [];
    let totalHunks = 0;

    for (const target of targets) {
      const resolved = resolveWithinRoot(target.filePath);
      if (!resolved) return fail(traversalError(target.filePath));
      const pre = requireRead(sessionId, resolved, target.filePath);
      if (pre) return pre;

      const original = fs.readFileSync(resolved, 'utf8');
      const originalLines = original.split('\n');
      const applied = applyHunksToLines(originalLines, target.hunks);
      if ('error' in applied) return fail(`${target.filePath}: ${applied.error}`);
      fs.writeFileSync(resolved, applied.lines.join('\n'), 'utf8');
      readState.markRead(sessionId, resolved);
      results.push(`${target.filePath}（${applied.applied} hunk）`);
      totalHunks += applied.applied;
    }

    return ok(
      `已套用 ${totalHunks} 個 hunk 於 ${results.length} 個檔案：${results.join('、')}`,
      `apply_patch: ${results.length} 檔`
    );
  } catch (e) {
    return fail(`套用 patch 失敗：${(e as Error).message}`);
  }
}


