/**
 * read.ts — read_file, write_file/create_file, create_directory
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import { z } from 'zod';
import {
  resolveReadPath,
  resolveWithinRoot,
  traversalError,
  readState,
  getSessionId,
  exists,
  isDirectory,
} from '../security.js';
import { ok, fail } from '../types.js';

/** read_file：讀取檔案內容（可選行範圍） */
export const readFileSchema = z.object({
  file_path: z.string().optional().describe('要讀取的檔案路徑（相對或絕對，需在根目錄內；batch 模式用 files）'),
  files: z.array(z.string()).optional().describe('batch 模式：一次讀多檔（每檔各自 max_chars 截斷）'),
  offset: z.number().int().nonnegative().optional().describe('起始行（1-indexed，預設 1；range 模式用）'),
  limit: z.number().int().positive().optional().describe('要讀取的行數上限（range 模式用）'),
  mode: z.enum(['auto', 'outline', 'signatures', 'full', 'range', 'symbol', 'batch']).optional().describe('讀取模式：auto=依檔案大小自動（<50KB 全文、≥50KB outline）、outline=只列宣告+行號、signatures=宣告+簽名+行範圍、full=全文、range=指定行範圍（offset/limit）、symbol=抽特定函式/類別 body、batch=一次讀多檔（files）'),
  symbol: z.string().optional().describe('symbol 模式：要抽取的函式/類別名稱'),
  max_chars: z.number().int().positive().optional().describe('回傳內容上限（預設 8000，避免觸發 host 的 large-result 暫存機制）'),
});

/** 掃描宣告行：回傳 { line, text }[]（outline / signatures 共用） */
function scanDeclarations(lines: string[]): { line: number; text: string }[] {
  const DECL_RE = /^\s*(export\s+|default\s+|async\s+|public\s+|private\s+|protected\s+|static\s+)*(function|class|interface|type|enum|const|let|var|import|def|struct|impl|fn|module|trait)\s+/;
  const out: { line: number; text: string }[] = [];
  for (let i = 0; i < lines.length; i++) {
    const t = lines[i];
    if (DECL_RE.test(t)) out.push({ line: i + 1, text: t.trim().slice(0, 120) });
  }
  return out;
}

/** 從宣告行開始找大括號區塊結束行（symbol 模式用）；無大括號則到下一個宣告或檔尾 */
function findBlockEnd(lines: string[], startIdx: number, nextDeclIdx: number): number {
  let depth = 0;
  let started = false;
  for (let i = startIdx; i < lines.length; i++) {
    for (const ch of lines[i]) {
      if (ch === '{') { depth++; started = true; }
      else if (ch === '}') { depth--; if (started && depth === 0) return i; }
    }
    if (started && depth === 0) return i;
  }
  return nextDeclIdx > startIdx ? nextDeclIdx - 1 : lines.length - 1;
}

/** 依宣告行計算行範圍（signatures 模式用） */
function declRanges(lines: string[], decls: { line: number; text: string }[]): { line: number; text: string; endLine: number }[] {
  return decls.map((d, i) => {
    const next = i + 1 < decls.length ? decls[i + 1].line - 1 : lines.length;
    const endLine = findBlockEnd(lines, d.line - 1, next);
    return { ...d, endLine: endLine + 1 };
  });
}

/** 找 symbol 定義的起始行（symbol 模式用）；找不到回 -1 */
function findSymbolLine(lines: string[], symbol: string): number {
  const re = new RegExp(`^\\s*(export\\s+|default\\s+|async\\s+|public\\s+|private\\s+|protected\\s+|static\\s+)*(function|class|interface|type|enum|const|let|var|def|struct|impl|fn|module|trait)\\s+${symbol.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`);
  for (let i = 0; i < lines.length; i++) {
    if (re.test(lines[i])) return i;
  }
  return -1;
}

export async function readFileHandler(args: z.infer<typeof readFileSchema>, ctx: { sessionId?: string }) {
  const mode = args.mode ?? 'auto';
  const maxChars = args.max_chars ?? 8000;

  // batch 模式：一次讀多檔（每檔各自截斷）
  if (mode === 'batch') {
    const files = args.files ?? [];
    if (files.length === 0) return fail('batch 模式需要 files 參數');
    const parts: string[] = [];
    for (const f of files) {
      const resolved = resolveReadPath(f);
      if (!resolved) { parts.push(`=== ${f} ===\n❌ 路徑越界被拒絕`); continue; }
      if (!exists(resolved)) { parts.push(`=== ${f} ===\n❌ 檔案不存在`); continue; }
      if (isDirectory(resolved)) { parts.push(`=== ${f} ===\n❌ 是目錄`); continue; }
      try {
        const content = fs.readFileSync(resolved, 'utf8');
        const lines = content.split('\n');
        readState.markRead(getSessionId(ctx), resolved);
        let text = lines.join('\n');
        if (text.length > maxChars) text = text.slice(0, maxChars) + `\n⚠️ 已截斷（max_chars: ${maxChars}）`;
        parts.push(`=== ${f} (${lines.length} lines) ===\n${text}`);
      } catch (e) {
        parts.push(`=== ${f} ===\n❌ 讀取失敗：${(e as Error).message}`);
      }
    }
    return {
      content: [{ type: 'text' as const, text: parts.join('\n\n') }],
      title: `read_file: batch (${files.length} files)`,
    };
  }

  // 單檔模式
  if (!args.file_path) return fail('需要 file_path（或 batch 模式用 files）');
  const resolved = resolveReadPath(args.file_path);
  if (!resolved) return fail(traversalError(args.file_path));
  if (!exists(resolved)) return fail(`檔案不存在：${args.file_path}`);
  if (isDirectory(resolved)) return fail(`'${args.file_path}' 是目錄，不是檔案。`);

  try {
    const content = fs.readFileSync(resolved, 'utf8');
    const lines = content.split('\n');
    const totalLines = lines.length;

    // 記錄已讀，供 read-before-edit 檢查
    readState.markRead(getSessionId(ctx), resolved);

    // symbol 模式：抽特定函式/類別 body
    if (mode === 'symbol') {
      if (!args.symbol) return fail('symbol 模式需要 symbol 參數');
      const startIdx = findSymbolLine(lines, args.symbol);
      if (startIdx === -1) return fail(`找不到 symbol：${args.symbol}`);
      const decls = scanDeclarations(lines);
      const nextDeclIdx = decls.find((d) => d.line > startIdx + 1)?.line ?? lines.length;
      const endIdx = findBlockEnd(lines, startIdx, nextDeclIdx - 1);
      const text = lines.slice(startIdx, endIdx + 1).join('\n');
      const header = `(symbol: ${args.symbol}, lines: ${startIdx + 1}-${endIdx + 1})\n`;
      return {
        content: [{ type: 'text' as const, text: header + text }],
        title: `read_file: ${path.basename(resolved)} (symbol: ${args.symbol})`,
      };
    }

    // outline / signatures 模式（或 auto 且檔案 ≥50KB → outline）
    if (mode === 'outline' || mode === 'signatures' || (mode === 'auto' && content.length >= 50 * 1024)) {
      const decls = scanDeclarations(lines);
      if (mode === 'signatures') {
        const ranges = declRanges(lines, decls);
        const text = ranges.length
          ? ranges.map((d) => `${d.line}-${d.endLine}: ${d.text}`).join('\n')
          : '(無可識別的宣告)';
        const header = `(totalLines: ${totalLines}, mode: signatures, declarations: ${ranges.length})\n`;
        return {
          content: [{ type: 'text' as const, text: header + text }],
          title: `read_file: ${path.basename(resolved)} (signatures)`,
        };
      }
      const text = decls.length
        ? decls.map((d) => `${d.line}: ${d.text}`).join('\n')
        : '(無可識別的宣告；可用 mode:"full" + offset/limit 分段讀取)';
      const header = `(totalLines: ${totalLines}, mode: outline, declarations: ${decls.length})\n`;
      return {
        content: [{ type: 'text' as const, text: header + text }],
        title: `read_file: ${path.basename(resolved)} (outline)`,
      };
    }

    // full / range 模式：讀取內容（配合 offset/limit）
    const offset = args.offset ?? 1;
    const limit = args.limit ?? lines.length;
    const slice = lines.slice(offset - 1, offset - 1 + limit);
    let text = slice.join('\n');

    // 超過 max_chars 截斷（避免觸發 host 的 large-result 暫存機制）
    let truncated = false;
    if (text.length > maxChars) {
      text = text.slice(0, maxChars);
      truncated = true;
    }

    const meta = {
      path: resolved,
      totalLines,
      offset,
      returnedLines: slice.length,
      truncated,
    };
    // 中繼資料併入 text 開頭（header），確保任何 host 都直接顯示內容與行數
    let header = `(totalLines: ${meta.totalLines}, offset: ${meta.offset}, returnedLines: ${meta.returnedLines}${truncated ? ', ⚠️ 已截斷' : ''})\n`;
    if (truncated) {
      const consumedLines = text.split('\n').length;
      header += `⚠️ 超過 max_chars(${maxChars})，續讀請用 offset: ${offset + consumedLines}\n`;
    }
    // 不回 structuredContent：VS Code bug #290063 會忽略 content[].text 只送 structuredContent 給 model
    // （read_file 的 structuredContent 只有 meta 不含內容 → model 完全看不到檔案文字）
    return {
      content: [{ type: 'text' as const, text: header + text }],
      title: `read_file: ${path.basename(resolved)}`,
    };
  } catch (e) {
    return fail(`讀取失敗：${(e as Error).message}`);
  }
}

/** write_file：覆寫檔案內容（不存在則建立） */
export const writeFileSchema = z.object({
  file_path: z.string().describe('要寫入的檔案路徑'),
  content: z.string().describe('要寫入的完整內容'),
});

export async function writeFileHandler(args: z.infer<typeof writeFileSchema>, ctx: { sessionId?: string }) {
  const resolved = resolveWithinRoot(args.file_path);
  if (!resolved) return fail(traversalError(args.file_path));
  if (isDirectory(resolved)) return fail(`'${args.file_path}' 是目錄，不能寫入。`);

  try {
    fs.mkdirSync(path.dirname(resolved), { recursive: true });
    fs.writeFileSync(resolved, args.content, 'utf8');
    readState.markRead(getSessionId(ctx), resolved);
    return ok(`已寫入 ${resolved}（${Buffer.byteLength(args.content, 'utf8')} bytes）`, `write_file: ${path.basename(resolved)}`);
  } catch (e) {
    return fail(`寫入失敗：${(e as Error).message}`);
  }
}

/** create_file：建立新檔案（若已存在則失敗，避免覆寫） */
export const createFileSchema = z.object({
  file_path: z.string().describe('要建立的檔案路徑'),
  content: z.string().describe('檔案內容'),
});

export async function createFileHandler(args: z.infer<typeof createFileSchema>, ctx: { sessionId?: string }) {
  const resolved = resolveWithinRoot(args.file_path);
  if (!resolved) return fail(traversalError(args.file_path));
  if (exists(resolved)) return fail(`檔案已存在，拒絕覆寫：${args.file_path}（如需覆寫請用 write_file）`);

  try {
    fs.mkdirSync(path.dirname(resolved), { recursive: true });
    fs.writeFileSync(resolved, args.content, 'utf8');
    readState.markRead(getSessionId(ctx), resolved);
    return ok(`已建立 ${resolved}`, `create_file: ${path.basename(resolved)}`);
  } catch (e) {
    return fail(`建立失敗：${(e as Error).message}`);
  }
}

/** create_directory：建立目錄（可遞迴） */
export const createDirectorySchema = z.object({
  path: z.string().describe('要建立的目錄路徑'),
  recursive: z.boolean().optional().describe('遞迴建立父目錄（mkdir -p；預設 false）'),
});

export async function createDirectoryHandler(args: z.infer<typeof createDirectorySchema>) {
  const resolved = resolveWithinRoot(args.path);
  if (!resolved) return fail(traversalError(args.path));
  if (exists(resolved)) {
    return fail(isDirectory(resolved)
      ? `目錄已存在：${args.path}`
      : `路徑已存在且不是目錄：${args.path}`);
  }

  try {
    fs.mkdirSync(resolved, { recursive: args.recursive ?? false });
    return ok(`已建立目錄 ${resolved}`, `create_directory: ${path.basename(resolved)}`);
  } catch (e) {
    return fail(`建立目錄失敗：${(e as Error).message}`);
  }
}
