/**
 * dangerous.ts — delete, move, copy
 *
 * 破壞性/變更性操作：套用 root constraint + annotations（destructiveHint）。
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import { z } from 'zod';
import { resolveWithinRoot, traversalError, exists, isDirectory } from '../security.js';
import { ok, fail } from '../types.js';

/** delete：刪除檔案或目錄 */
export const deleteSchema = z.object({
  path: z.string().describe('要刪除的檔案或目錄路徑'),
  recursive: z.boolean().optional().describe('刪除目錄時是否遞迴（預設 false）'),
});

export async function deleteHandler(args: z.infer<typeof deleteSchema>) {
  const resolved = resolveWithinRoot(args.path);
  if (!resolved) return fail(traversalError(args.path));
  if (!exists(resolved)) return fail(`路徑不存在：${args.path}`);

  try {
    if (isDirectory(resolved)) {
      if (!args.recursive) {
        return fail(`'${args.path}' 是目錄，需設定 recursive:true 才能刪除。`);
      }
      fs.rmSync(resolved, { recursive: true, force: true });
    } else {
      fs.unlinkSync(resolved);
    }
    return ok(`已刪除 ${resolved}`, `delete: ${path.basename(resolved)}`);
  } catch (e) {
    return fail(`刪除失敗：${(e as Error).message}`);
  }
}

/** move：移動/重新命名檔案或目錄 */
export const moveSchema = z.object({
  source: z.string().describe('來源路徑'),
  destination: z.string().describe('目標路徑'),
});

export async function moveHandler(args: z.infer<typeof moveSchema>) {
  const src = resolveWithinRoot(args.source);
  if (!src) return fail(traversalError(args.source));
  const dst = resolveWithinRoot(args.destination);
  if (!dst) return fail(traversalError(args.destination));
  if (!exists(src)) return fail(`來源不存在：${args.source}`);

  try {
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    fs.renameSync(src, dst);
    return ok(`已移動 ${src} → ${dst}`, `move: ${path.basename(src)}`);
  } catch (e) {
    return fail(`移動失敗：${(e as Error).message}`);
  }
}

/** copy：複製檔案或目錄 */
export const copySchema = z.object({
  source: z.string().describe('來源路徑'),
  destination: z.string().describe('目標路徑'),
  recursive: z.boolean().optional().describe('複製目錄時是否遞迴（預設 false）'),
});

export async function copyHandler(args: z.infer<typeof copySchema>) {
  const src = resolveWithinRoot(args.source);
  if (!src) return fail(traversalError(args.source));
  const dst = resolveWithinRoot(args.destination);
  if (!dst) return fail(traversalError(args.destination));
  if (!exists(src)) return fail(`來源不存在：${args.source}`);

  try {
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    if (isDirectory(src)) {
      if (!args.recursive) {
        return fail(`'${args.source}' 是目錄，需設定 recursive:true 才能複製。`);
      }
      fs.cpSync(src, dst, { recursive: true });
    } else {
      fs.copyFileSync(src, dst);
    }
    return ok(`已複製 ${src} → ${dst}`, `copy: ${path.basename(src)}`);
  } catch (e) {
    return fail(`複製失敗：${(e as Error).message}`);
  }
}
