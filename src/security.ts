/**
 * security.ts — 安全防護層
 *
 * 三重防護（對應 doc/plan.md §5）：
 *  1. root / path traversal 約束：所有檔案路徑 handler 開頭做 resolve + 前綴比對。
 *  2. read-before-edit session state：Edit/Write handler 檢查該 session 是否成功 read 過目標檔。
 *  3. host sandboxing 由 .vscode/mcp.json 設定（Stage 6），此層負責前兩者。
 */

import * as path from 'node:path';
import * as fs from 'node:fs';

/** 專案根目錄（預設為 process.cwd()，可被 VS Code 以 workspaceFolder 覆寫） */
export const ROOT = path.resolve(process.env.MCP_ROOT ?? process.cwd());

/**
 * 將使用者提供的相對/絕對路徑解析到 ROOT 底下，並拒絕 path traversal。
 * @returns 解析後的絕對路徑；越界時回傳 null。
 */
/**
 * 唯讀白名單根目錄（read_file / list_dir / glob / grep / file_info 允許讀取，寫入仍拒絕）。
 * 來源：
 *  1. 環境變數 ALLOWED_READ_DIRS（逗號分隔絕對路徑）
 *  2. 自動偵測 VS Code workspaceStorage（large tool result 暫存檔所在，避免「結果寫到沙箱外 → 讀回被拒」loop）
 */
function detectReadOnlyRoots(): string[] {
  const dirs: string[] = [];
  const envDirs = (process.env.ALLOWED_READ_DIRS ?? '').split(',').map((s) => s.trim()).filter(Boolean);
  for (const d of envDirs) dirs.push(path.resolve(d));
  const home = process.env.HOME;
  if (home) {
    const candidates = [
      path.join(home, 'Library/Application Support/Code/User/workspaceStorage'),
      path.join(home, 'Library/Application Support/Code - Insiders/User/workspaceStorage'),
      path.join(home, 'Library/Application Support/Cursor/User/workspaceStorage'),
      path.join(home, 'Library/Application Support/Windsurf/User/workspaceStorage'),
    ];
    for (const c of candidates) {
      if (fs.existsSync(c)) dirs.push(c);
    }
  }
  return dirs;
}

export const READ_ONLY_ROOTS: string[] = detectReadOnlyRoots();

/** 是否位於任一允許根目錄（ROOT 或唯讀白名單）內 */
export function isWithinAnyRoot(resolved: string, roots: string[]): boolean {
  return roots.some((r) => resolved === r || resolved.startsWith(r + path.sep));
}

/**
 * 將使用者提供的相對/絕對路徑解析到允許的根目錄底下，並拒絕 path traversal。
 * 讀取用：允許 ROOT + 唯讀白名單（VS Code workspaceStorage 等）。
 * @returns 解析後的絕對路徑；越界時回傳 null。
 */
export function resolveReadPath(p: string): string | null {
  const resolved = path.resolve(ROOT, p);
  if (isWithinAnyRoot(resolved, [ROOT, ...READ_ONLY_ROOTS])) {
    return resolved;
  }
  return null;
}

/**
 * 將使用者提供的相對/絕對路徑解析到 ROOT 底下，並拒絕 path traversal。
 * 寫入用：僅允許 ROOT（唯讀白名單不可寫入）。
 * @returns 解析後的絕對路徑；越界時回傳 null。
 */
export function resolveWithinRoot(p: string): string | null {
  const resolved = path.resolve(ROOT, p);
  if (resolved === ROOT || resolved.startsWith(ROOT + path.sep)) {
    return resolved;
  }
  return null;
}

/** 錯誤訊息（供 handler 回傳 isError:true） */
export function traversalError(p: string): string {
  return `路徑越界被拒絕：'${p}' 不在允許的根目錄 '${ROOT}' 內。`;
}

/**
 * read-before-edit session state。
 * 以 sessionId（或 client key）維護「已成功讀取的路徑集合」。
 * Edit/Write handler 需先確認目標檔已被該 session read 過，避免盲目覆寫。
 */
class ReadState {
  private readonly readBySession = new Map<string, Set<string>>();

  /** 記錄某 session 已成功讀取某路徑 */
  markRead(sessionId: string, filePath: string): void {
    const key = path.resolve(filePath);
    let set = this.readBySession.get(sessionId);
    if (!set) {
      set = new Set();
      this.readBySession.set(sessionId, set);
    }
    set.add(key);
  }

  /** 檢查某 session 是否已讀取某路徑 */
  hasRead(sessionId: string, filePath: string): boolean {
    const set = this.readBySession.get(sessionId);
    return set ? set.has(path.resolve(filePath)) : false;
  }

  /** 移除某 session 的狀態（session 結束時呼叫） */
  clearSession(sessionId: string): void {
    this.readBySession.delete(sessionId);
  }
}

export const readState = new ReadState();

/** 從 handler context 取得 sessionId（SDK v2 提供 ctx.sessionId） */
export function getSessionId(ctx: { sessionId?: string } | undefined): string {
  return ctx?.sessionId ?? 'default';
}

/** 檢查目標檔是否存在 */
export function exists(p: string): boolean {
  return fs.existsSync(p);
}

/** 檢查是否為目錄 */
export function isDirectory(p: string): boolean {
  try {
    return fs.statSync(p).isDirectory();
  } catch {
    return false;
  }
}
