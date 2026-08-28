# VS Code File MCP — 實作計畫（Plan → Execute）

> **狀態**：Stage 0（設計）已完成，deliverable = `doc/plan.md`。本檔為實作階段的執行計畫與驗證方式，對應 `todo.md` 的 T7–T13。
> **建立日期**：2026-08-28

## Harness（執行環境與約束）
| 項目 | 內容 |
|---|---|
| Host | VS Code（≥1.99）含 GitHub Copilot，或 Claude Code / Cursor 等任意 MCP host |
| Language / Build | Node.js v26.x + TypeScript，`tsc` 編譯到 `dist/` |
| Transport | stdio（JSON-RPC）。**stdout 是 protocol channel，日誌一律 `console.error`** |
| SDK / Schema | `@modelcontextprotocol/server` v2.0.0 + `zod/v4` |
| Tool 簽章 | `server.registerTool(name, { description, inputSchema?, outputSchema?, annotations? }, handler)` |
| Result shape | `{ content: [{ type:'text', text }], structuredContent?, isError? , title? }` |
| Annotations 欄位 | `readOnlyHint`, `destructiveHint`, `idempotentHint`（只給 host UX，不影響執行） |
| 範圍 | 僅限檔案編輯/操作工具；terminal / web_fetch / web_search 列為 extension（本實作不涵蓋） |

## SDK API 重點（已查官方 v2 docs 確認）
1. `inputSchema` = Zod object schema，SDK 自動推導 JSON Schema、handler 引数型別。
2. 參數驗證失敗 → SDK 回傳 `isError:true` result，handler **不會執行**。
3. `outputSchema` + 回傳 `structuredContent` → SDK 在離開 server 前驗證（供 list_dir / file_info）。
4. `annotations`：host 據此決定 auto-approve（readOnly）或要求確認（destructive）。

## 安全設計（三重防護，plan.md §5）
1. **rule key**：tool name 直接對應 VS Code/Claude permission rule（Read/Edit/...）。
2. **root / path traversal 約束**：所有 `file_path`／`source`／`destination` handler 開頭做 `path.resolve(root, p)`，比對 `resolved === root || resolved.startsWith(root + sep)`；越界回傳 `isError:true`。
3. **read-before-edit session state**：server 以 sessionId（或 client key）維護「已讀路徑集合」，Edit/Write handler 檢查該 session 是否成功 read 過目標檔。
4. **host sandboxing**：`.vscode/mcp.json` 設 `sandboxEnabled:true` + `filesystem.allowWrite:[${workspaceFolder}]`（Stage 6）。

## 實作階段與驗證
| Stage | todo | 內容 | 完成標準（done） |
|---|---|---|---|
| 1 | T7 | `package.json` + `tsconfig.json` + deps（@modelcontextprotocol/server, zod） | `npm install` 成功、`tsc --version` OK |
| 2 | T8-T9 | `src/index.ts`（stdio + McpServer）+ core handlers：read_file, write_file/create_file | `npm run build` 編譯通過、tools/list 可列 tool |
| 3 | T10 | edit handlers：edit_file, multi_edit, apply_patch（含 read-before-edit） | 單筆/多笔替换、patch 套入測試通過 |
| 4 | T11 | search/meta：list_dir/glob_file, grep_file, file_info（outputSchema） | 列目錄、glob、regex search、stat 測試通過 |
| 5 | T12 | dangerous ops：delete/move/copy（annotations + root constraint）| 破壞性工具回傳 annotations、path traversal 被拒 |
| 6 | T13 | `.vscode/mcp.json` + README、handshake / tool-listing 驗證 | `npx tsx src/index.ts` 印出 stderr、tools/list/call OK |

## 目錄結構（規劃）
```
test/
├── package.json
├── tsconfig.json
├── .vscode/mcp.json          # Stage 6
├── README.md                 # Stage 6
└── src/
    ├── index.ts              # stdio transport + McpServer 註冊所有 tool（Stage 2）
    ├── security.ts           # root/path traversal + read-before-edit session state（Stage 2/3）
    ├── handlers/
    │   ├── read.ts           # Stage 2: read_file, write_file/create_file
    │   ├── edit.ts           # Stage 3: edit_file, multi_edit, apply_patch
    │   ├── search.ts         # Stage 4: list_dir/glob_file, grep_file, file_info
    │   └── dangerous.ts      # Stage 5: delete/move/copy
    └── types.ts              # tool result shape（Stage 2）
```
