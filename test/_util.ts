/**
 * test/_util.ts — 單元測試共用輔助（temp file 管理）
 *
 * ROOT = path.resolve(process.env.MCP_ROOT ?? process.cwd())，跑測試時 cwd 即專案根。
 * handler 以 ROOT（cwd）為基準解析相對路徑，因此 writeTmp(rel, content) 實際把檔案寫在
 * <ROOT>/test/_tmp/<uuid>/<rel>，並回傳「相對於 ROOT」的相對路徑 `test/_tmp/<uuid>/<rel>`。
 * cleanup() 再只刪除本檔的 `<ROOT>/test/_tmp/<uuid>/`。
 *
 * 每個 process（node --test test/unit-*.ts 會為各檔案開獨立子行程）使用唯一的 uuid
 * subdirectory，避免多個測試檔並行時共用同一個 _tmp 造成競態（EINVAL / ENOTEMPTY）。
 */

import { mkdtempSync, rmSync } from 'node:fs';
import path from 'node:path';

// 每個 process（檔案）獨享的 temp base，避免多檔並行共用 _tmp。
const UUID = Math.random().toString(36).slice(2) + Date.now().toString(36);
const BASE = path.resolve(process.cwd(), 'test', '_tmp', UUID);

/** 建立唯一 temp 子目錄，回傳其相對於 ROOT 的相對路徑（handler 適用） */
export function freshTmp(): string {
  return mkdtempSync(path.join(BASE, 'dir-'));
}

/**
 * 回傳一个「尚不存在」的 ROOT-relative 路徑（供 createFileHandler / move destination
 * 等「檔不存在才成功」的 handler）。不會實際建立檔案。
 */
export function freshRel(): string {
  return `test/_tmp/${UUID}/created_${Date.now()}_${Math.floor(Math.random()*1e6)}.txt`;
}

/**
 * 寫入 temp 檔並回傳其「相對於 ROOT」的相對路徑（handler file_path / path 適用）。
 * @param rel 檔名/子目錄，相對於 <ROOT>/test/_tmp/<UUID>/
 * @param content 檔案內容（預設空字串）
 * @returns ROOT-relative 路徑，例如 `test/_tmp/<UUID>/<rel>`
 */
export function writeTmp(rel: string, content = ''): string {
  mkdirSync(path.dirname(path.join(BASE, rel)), { recursive: true });
  writeFileSync(path.join(BASE, rel), content, 'utf8');
  return `test/_tmp/${UUID}/${rel}`;
}

/** cleanup：刪除本檔的 _tmp 子目錄（含已寫入的 temp 檔） */
export function cleanup(): void {
  rmSync(path.resolve(process.cwd(), 'test', '_tmp', UUID), { recursive: true, force: true });
}

import { mkdirSync } from 'node:fs';
import { writeFileSync } from 'node:fs';
