# VS Code File MCP — 測試計畫（plan-testing.md）

> **目標**：為 `src/` 下的所有 file tool handler 與安全層設計並實作「單元測試」＋「系統（整合）測試」。
> 本文件對應 `doc/plan.md` §5 的三重防護（root constraint / read-before-edit / host sandboxing）。

- **建立日期**：2026-08-28
- **Harness（執行環境與約束）**：Node.js v26、TypeScript (ESM / NodeNext)、`@modelcontextprotocol/server & client`。
- **測試框架**：Node 內建 `node:test` + `node:assert/strict`（零額外依賴，無需安裝）。
- **範圍**：單元測試針對 `src/handlers/*` 與 `src/security.ts / types.ts`；系統測試透過官方 MCP client（StdioClientTransport）端到端走訪全部 13 個 tool。

---

## 1. 測試策略總覽

| 層級 | 目標檔案 | 手法 | Done 定義 |
|------|----------|------|-----------|
| 單元 | `security.ts`、`types.ts` | 直接呼叫函式，斷言回傳值 / error shape | 各函式邊界條件皆覆蓋 |
| 單元 | `handlers/read.ts`、`edit.ts`、`search.ts`、`dangerous.ts` | 以 temp dir（`os.tmpdir()`）建立檔案，呼叫 handler、斷言結果 | 正常 / traversal / read-before-edit / 錯誤路徑皆覆蓋 |
| 系統/整合 | `src/index.ts`（整個 server） | StdioClientTransport → listTools / callTool 端到端 | 全部 tool 可註冊、呼叫、回傳預期 shape |

### 1.1 Handler 的「結果形状」約定
所有 handler 回傳同一種 shape（見 `src/types.ts`）：

```ts
// 成功
{ content: [{ type: 'text', text }], structuredContent?, title? }
// 失敗（isError:true）
{ content: [{ type: 'text', text }], isError: true, title? }
```

單元測試以 `result.isError` 與 `result.structuredContent / result.content[0].text` 作為斷言依據。

### 1.2 ROOT / path traversal 約束
- `ROOT = path.resolve(process.env.MCP_ROOT ?? process.cwd())`。
- 所有 handler 開頭呼叫 `resolveWithinRoot(p)`，越界回傳 `null` → handler 以 `fail(traversalError(...))` 回應（`isError:true`）。
- **單元測試重點**：相對於 ROOT 的 traversal（如 `../x`、絕對路徑出界）必須被拒。

### 1.3 read-before-edit session state
- `readState`（`src/security.ts`）以 `sessionId → Set<resolvedPath>` 維護「已成功讀取的路徑」。
- Edit/Write handler 呼叫 `requireRead(sessionId, resolved, file_path)`：未讀過 → `fail(...)`（`isError:true`）。
- **單元測試重點**：先呼叫 `readFileHandler`（會 `markRead`）再調 edit handler 應通過；未 read 直接 edit 被拒。

---

## 2. 單元測試清單（對應每個 handler）

### security.ts
- `resolveWithinRoot`：ROOT 內回傳絕對路徑；越界（`../`、出 ROOT）回傳 `null`。
- `traversalError`：訊息含被拒路徑與 ROOT。
- `ReadState`：markRead → hasRead 為 true；clearSession 後 false；多 session 隔離。
- `exists` / `isDirectory`：存在檔 / 目錄 / 不存在路徑。

### types.ts
- `ok`：無 isError、含 content / title。
- `fail`：isError:true、含 text。
- `structured`：含 structuredContent 資料。

### read handlers（read.ts）
- `readFileHandler`：讀全文 / offset+limit 切片；不存在 → isError；目錄 → isError。
- `writeFileHandler`：建立新檔 / 覆寫 + byte length；traversal → isError。
- `createFileHandler`：建立成功 / 已存在 → isError（不覆寫）。

### edit handlers（edit.ts）
- `editFileHandler`：唯一 old_string 取代成功；old_string 不存在 → isError；多次出現（不唯一）→ isError。
- `multiEditHandler`：多筆依序套用成功；任一失敗則中止並回傳第 N 筆錯誤。
- `applyPatchHandler`：解析 hunk、由後往前套用；hunk 與原文不符 → isError；無 hunk → isError。
- **read-before-edit**：未 read 直接 edit/multi_edit/apply_patch → isError。

### search handlers（search.ts）
- `listDirHandler`：列出目錄 entries / 非目录 → isError。
- `globFileHandler`：pattern 匹配；越界 pattern → 過濾。
- `grepFileHandler`：regex 命中 / max_results 上限 / invalid regex → isError。
- `fileInfoHandler`：stat size/mtime/type；不存在 / traversal → isError。

### dangerous handlers（dangerous.ts）
- `deleteHandler`：刪檔 / 目錄需 recursive / 不存在 → isError。
- `moveHandler`：移動成功；source 不存在 / traversal → isError。
- `copyHandler`：複製檔 / 目錄需 recursive；source 不存在 → isError。

---

## 3. 系統 / 整合測試（`test/system.mjs`）
以官方 `@modelcontextprotocol/client` 透過 StdioClientTransport 啟動整個 server（先 build → `dist/index.js`）：

1. **listTools**：全部 13 個工具可註冊。
2. **端到端流程**（在 temp dir）：write_file → read_file 驗證內容 → edit_file（read-before-edit 通過）→ apply_patch → multi_edit → list_dir / glob_file / grep_file / file_info。
3. **安全路徑**：path traversal 被拒、read-before-edit 未讀取被拒。
4. **dangerous ops**：delete / move / copy 走訪並清理 temp。

---

## 4. npm scripts
```jsonc
"test": "npm run build && node --test test/system.mjs",   // 系統測試（需先 build）
"test:unit": "node --test test/unit/**/*.mjs",            // 單元測試（直接跑 .mjs，import src TS via tsx）
```

> 註：單元測試以 `.mjs`（ESM）撰寫，透過 `tsx`（已有 devDep）執行以直接 import `.ts` 來源；系統測試走 build-out `dist/`。

---

## 5. 驗證方式
- 單元測試：`npm run test:unit` → `node --test` 回報各 case pass/fail。
- 系統測試：`npm run test` → StdioClientTransport 端到端全數通過。
- CI / 人工皆可透過 `node --test` 的 exit code（0 = 全過）判斷。
