/**
 * search.ts — list_dir, glob_file, grep_file, file_info
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import { z } from 'zod';
import { resolveReadPath, resolveWithinRoot, traversalError, exists, isDirectory, ROOT, READ_ONLY_ROOTS, isWithinAnyRoot } from '../security.js';
import { ok, fail, structured } from '../types.js';

/** list_dir：列出目錄內容 */
export const listDirSchema = z.object({
  path: z.string().optional().describe('要列出的目錄（預設根目錄）'),
});

export async function listDirHandler(args: z.infer<typeof listDirSchema>) {
  const target = args.path ?? '.';
  const resolved = resolveReadPath(target);
  if (!resolved) return fail(traversalError(target));
  if (!exists(resolved)) return fail(`路徑不存在：${target}`);
  if (!isDirectory(resolved)) return fail(`'${target}' 不是目錄。`);

  try {
    const entries = fs.readdirSync(resolved, { withFileTypes: true }).map((e) => ({
      name: e.name,
      type: e.isDirectory() ? 'directory' : e.isFile() ? 'file' : 'other',
    }));
    const text = entries
      .map((e) => `${e.type === 'directory' ? '[D]' : '   '} ${e.name}`)
      .join('\n');
    return structured(text, { path: resolved, entries }, `list_dir: ${resolved}`);
  } catch (e) {
    return fail(`列出失敗：${(e as Error).message}`);
  }
}

/** glob_file：以 glob pattern 搜尋檔案 */
export const globFileSchema = z.object({
  pattern: z.string().describe('glob pattern，例如 **/*.ts'),
  path: z.string().optional().describe('搜尋基準目錄（預設根目錄）'),
});

export async function globFileHandler(args: z.infer<typeof globFileSchema>) {
  const base = args.path ?? '.';
  const resolvedBase = resolveReadPath(base);
  if (!resolvedBase) return fail(traversalError(base));

  try {
    const { glob } = await import('node:fs/promises');
    // 使用 Node 內建 glob（Node 22+）
    const matches: string[] = [];
    const pattern = path.isAbsolute(args.pattern) ? args.pattern : path.join(resolvedBase, args.pattern);
    // 絕對 pattern 驗證在允許根目錄內（避免 path.join 拼接絕對路徑造成重複）
    const resolvedPattern = path.resolve(pattern);
    if (!isWithinAnyRoot(resolvedPattern, [ROOT, ...READ_ONLY_ROOTS])) {
      return fail(traversalError(args.pattern));
    }
    for await (const m of glob(pattern, { cwd: resolvedBase })) {
      matches.push(m);
    }
    // 過濾：確保在允許根目錄內
    const filtered = matches.filter((m) => {
      const r = path.resolve(m);
      return isWithinAnyRoot(r, [ROOT, ...READ_ONLY_ROOTS]);
    });
    const text = filtered.length ? filtered.join('\n') : '(無符合項目)';
    return structured(text, { matches: filtered, count: filtered.length }, `glob_file: ${args.pattern}`);
  } catch (e) {
    return fail(`glob 搜尋失敗：${(e as Error).message}`);
  }
}

/** grep_file：以 regex（或 literal）搜尋檔案內容 */
export const grepFileSchema = z.object({
  pattern: z.string().describe('搜尋 pattern（regex:false 時為 literal 字串）'),
  path: z.string().optional().describe('搜尋基準目錄（預設根目錄）'),
  include: z.string().optional().describe('glob include pattern 或單檔路徑（支援絕對路徑），例如 **/*.ts'),
  exclude: z.string().optional().describe('glob exclude pattern（逗號分隔多個），例如 **/node_modules/**,**/.git/**'),
  regex: z.boolean().optional().describe('pattern 是否為 regex（預設 true；false 時做 literal 匹配）'),
  ignore_case: z.boolean().optional().describe('忽略大小寫（預設 false）'),
  word: z.boolean().optional().describe('整字匹配：以 \\b 邊界包圍 pattern（預設 false）'),
  invert: z.boolean().optional().describe('反向匹配：回傳不符合 pattern 的行（預設 false）'),
  context: z.number().int().min(0).max(50).optional().describe('匹配行前後各 N 行（預設 0）'),
  count_only: z.boolean().optional().describe('只回傳每檔計數（預設 false）'),
  files_only: z.boolean().optional().describe('只回傳檔案清單（預設 false）'),
  max_results: z.number().int().positive().optional().describe('最大結果數（預設 100）'),
  max_file_size: z.number().int().positive().optional().describe('跳過超過此大小（bytes）的檔案（預設 5MB）'),
  sort: z.enum(['file', 'line']).optional().describe('結果排序：file=依檔案路徑（預設），line=依行號'),
});

/** 將 regex 特殊字元轉義為 literal（regex:false 時使用） */
function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** 讀取檔案行：移除 split('\\n') 產生的尾端空元素，避免 `$` 匹配幽靈空行 */
function readLines(file: string): string[] {
  const content = fs.readFileSync(file, 'utf8');
  const lines = content.split('\n');
  if (lines.length > 0 && lines[lines.length - 1] === '') lines.pop();
  return lines;
}

/** 預設排除目錄（避免掃到 .git / node_modules） */
const DEFAULT_EXCLUDES = ['**/.git/**', '**/node_modules/**'];
/** 平行處理 concurrency 上限 */
const GREP_CONCURRENCY = 8;
/** 預設單檔大小上限（5MB） */
const DEFAULT_MAX_FILE_SIZE = 5 * 1024 * 1024;

/** 偵測 binary：掃描前 8KB 是否含 NUL byte */
function isBinary(buf: Buffer): boolean {
  const len = Math.min(buf.length, 8192);
  for (let i = 0; i < len; i++) {
    if (buf[i] === 0) return true;
  }
  return false;
}

/** 平行處理（concurrency limit） */
async function mapLimit<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let next = 0;
  async function worker() {
    while (next < items.length) {
      const i = next++;
      results[i] = await fn(items[i]);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, () => worker()));
  return results;
}

export async function grepFileHandler(args: z.infer<typeof grepFileSchema>) {
  const base = args.path ?? '.';
  const resolvedBase = resolveReadPath(base);
  if (!resolvedBase) return fail(traversalError(base));

  const useRegex = args.regex ?? true;
  const flags = args.ignore_case ? 'i' : '';
  let regex: RegExp;
  try {
    const source = useRegex ? args.pattern : escapeRegExp(args.pattern);
    regex = new RegExp(args.word ? `\\b(?:${source})\\b` : source, flags);
  } catch (e) {
    return fail(`無效的 regex：${(e as Error).message}`);
  }

  const maxResults = args.max_results ?? 100;
  const context = args.context ?? 0;
  const countOnly = args.count_only ?? false;
  const filesOnly = args.files_only ?? false;
  const invert = args.invert ?? false;
  const maxFileSize = args.max_file_size ?? DEFAULT_MAX_FILE_SIZE;
  const sort = args.sort ?? 'file';

  const results: { file: string; line: number; text: string; before?: string[]; after?: string[] }[] = [];
  const counts = new Map<string, number>();
  const files: string[] = [];

  try {
    const { glob } = await import('node:fs/promises');
    // 預設 include 涵蓋隱藏檔（glob **/* 不匹配 dotfiles）：{**/*,**/.*,**/.*/**}
    const includePattern = args.include ?? '{**/*,**/.*,**/.*/**}';
    // 絕對路徑 include 直接使用（避免 path.join 拼接絕對路徑造成重複），並驗證在允許根目錄內
    const globPattern = path.isAbsolute(includePattern) ? includePattern : path.join(resolvedBase, includePattern);
    const resolvedGlob = path.resolve(globPattern);
    if (!isWithinAnyRoot(resolvedGlob, [ROOT, ...READ_ONLY_ROOTS])) {
      return fail(traversalError(includePattern));
    }

    // 收集候選檔案（glob exclude 排除 .git / node_modules / 自訂 exclude）
    const excludes = [...DEFAULT_EXCLUDES];
    if (args.exclude) {
      for (const ex of args.exclude.split(',')) {
        const trimmed = ex.trim();
        if (trimmed) excludes.push(trimmed);
      }
    }
    const candidates: string[] = [];
    for await (const m of glob(globPattern, { cwd: resolvedBase, exclude: excludes })) {
      const r = path.resolve(m);
      if (!isWithinAnyRoot(r, [ROOT, ...READ_ONLY_ROOTS])) continue;
      candidates.push(r);
    }

    // 平行處理檔案
    await mapLimit(candidates, GREP_CONCURRENCY, async (r) => {
      const limitReached = countOnly ? counts.size >= maxResults : filesOnly ? files.length >= maxResults : results.length >= maxResults;
      if (limitReached) return;
      let stat: fs.Stats;
      try {
        stat = fs.statSync(r);
      } catch {
        return;
      }
      if (!stat.isFile() || stat.size === 0 || stat.size > maxFileSize) return;

      const buf = fs.readFileSync(r);
      if (isBinary(buf)) return;

      const lines = buf.toString('utf8').split('\n');
      if (lines.length > 0 && lines[lines.length - 1] === '') lines.pop();

      let fileCount = 0;
      for (let i = 0; i < lines.length; i++) {
        regex.lastIndex = 0; // 修復 global/sticky flag 的 lastIndex 狀態問題
        const matched = regex.test(lines[i]);
        if (invert ? !matched : matched) {
          fileCount++;
          if (countOnly) continue;
          if (filesOnly) {
            files.push(r);
            break;
          }
          const entry: { file: string; line: number; text: string; before?: string[]; after?: string[] } = {
            file: r,
            line: i + 1,
            text: lines[i],
          };
          if (context > 0) {
            entry.before = lines.slice(Math.max(0, i - context), i);
            entry.after = lines.slice(i + 1, i + 1 + context);
          }
          results.push(entry);
          if (results.length >= maxResults) break;
        }
      }
      if (fileCount > 0) counts.set(r, fileCount);
    });

    // 排序
    if (sort === 'line') {
      results.sort((a, b) => a.line - b.line);
    } else {
      results.sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line);
    }
    if (results.length > maxResults) results.length = maxResults; // 平行 overshoot 保險

    // count_only 輸出
    if (countOnly) {
      const countEntries = [...counts.entries()].map(([file, count]) => ({ file, count }));
      const total = countEntries.reduce((s, e) => s + e.count, 0);
      const text = countEntries.length
        ? countEntries.map((e) => `${e.file}: ${e.count}`).join('\n')
        : '(無符合結果)（提示：grep 預設大小寫敏感，可嘗試 ignore_case:true 或確認 pattern 大小寫）';
      return structured(text, { counts: countEntries, total }, `grep_file: ${args.pattern}`);
    }

    // files_only 輸出
    if (filesOnly) {
      const text = files.length ? files.join('\n') : '(無符合結果)（提示：grep 預設大小寫敏感，可嘗試 ignore_case:true 或確認 pattern 大小寫）';
      return structured(text, { files, count: files.length }, `grep_file: ${args.pattern}`);
    }

    // 一般輸出（含 context）
    const text = results.length
      ? results
          .map((r) => {
            const hasCtx = (r.before?.length ?? 0) > 0 || (r.after?.length ?? 0) > 0;
            if (!hasCtx) return `${r.file}:${r.line}: ${r.text}`;
            const ctxLines = [
              ...(r.before ?? []).map((l, j) => `  ${r.line - (r.before?.length ?? 0) + j}| ${l}`),
              `> ${r.line}| ${r.text}`,
              ...(r.after ?? []).map((l, j) => `  ${r.line + 1 + j}| ${l}`),
            ];
            return `${r.file}:${r.line}: ${r.text}\n${ctxLines.join('\n')}`;
          })
          .join('\n')
      : '(無符合結果)（提示：grep 預設大小寫敏感，可嘗試 ignore_case:true 或確認 pattern 大小寫）';
    return structured(text, { results, count: results.length }, `grep_file: ${args.pattern}`);
  } catch (e) {
    return fail(`grep 搜尋失敗：${(e as Error).message}`);
  }
}

/** file_info：取得檔案/目錄的 stat 資訊 */
export const fileInfoSchema = z.object({
  path: z.string().describe('要查詢的路徑'),
});

export async function fileInfoHandler(args: z.infer<typeof fileInfoSchema>) {
  const resolved = resolveReadPath(args.path);
  if (!resolved) return fail(traversalError(args.path));
  if (!exists(resolved)) return fail(`路徑不存在：${args.path}`);

  try {
    const stat = fs.statSync(resolved);
    const info = {
      path: resolved,
      type: stat.isDirectory() ? 'directory' : stat.isFile() ? 'file' : 'other',
      size: stat.size,
      mode: stat.mode,
      created: stat.birthtime.toISOString(),
      modified: stat.mtime.toISOString(),
      isSymlink: stat.isSymbolicLink(),
    };
    const text = [
      `路徑: ${info.path}`,
      `類型: ${info.type}`,
      `大小: ${info.size} bytes`,
      `建立: ${info.created}`,
      `修改: ${info.modified}`,
      `符號連結: ${info.isSymlink}`,
    ].join('\n');
    return structured(text, info, `file_info: ${path.basename(resolved)}`);
  } catch (e) {
    return fail(`查詢失敗：${(e as Error).message}`);
  }
}
