# VS Code File MCP

標準化的檔案讀取/編輯/操作 MCP server，透過 stdio 提供 `read_file`、`write_file`、`edit_file`、`grep_file`、`list_dir` 等工具給 VS Code（含 GitHub Copilot）、Claude Code、Cursor 等任意 MCP host。

## 功能

| 類別 | 工具 | 說明 |
|---|---|---|
| Core | `read_file` | 讀取檔案（可選行範圍） |
| Core | `write_file` | 覆寫檔案（不存在則建立） |
  | Core | `create_file` | 建立新檔案（已存在則失敗） |
  | Core | `create_directory` | 建立目錄（recursive:true 遞迴建立父目錄） |
| Edit | `edit_file` | 單筆取代（old_string 需唯一） |
| Edit | `multi_edit` | 多筆取代（依序套用） |
| Edit | `apply_patch` | 以 unified diff 套用 patch（支援多檔 + context 行） |
| Search | `list_dir` | 列出目錄內容 |
| Search | `glob_file` | 以 glob pattern 搜尋檔案 |
  | Search | `grep_file` | 以 regex/literal 搜尋檔案內容（支援 ignore_case、word、invert、context、count_only、files_only、exclude、max_file_size、sort） |
| Search | `file_info` | 取得檔案/目錄 stat 資訊 |
| Dangerous | `delete` | 刪除檔案/目錄 |
| Dangerous | `move` | 移動/重新命名 |
| Dangerous | `copy` | 複製檔案/目錄 |
| Extension | `run_command` | 執行 shell 指令（cwd 限制在根目錄內、含逾時） |
| Extension | `web_fetch` | 抓取 URL 內容（完整 exa_crawl：多 URL、clean/markdown/chunk/render、headers/cookie/retry、compress） |
| Extension | `web_search` | 完整 Exa 語意搜尋（search_type/category/domain/日期/highlights/code），無 key 自動 fallback DuckDuckGo |
| Extension | `thinking_breakdown` | 結構化逐步推理引擎（對應 smart_think）：cit/beam/forest/structured 四模式、10 種引導模板、假設/驗證、分支判斷 |

## 安裝與建置

```bash
npm install
npm run build        # 編譯到 dist/
npm run dev          # 開發模式（tsx 直接執行）
npm start            # 執行 dist/index.js
```

## 在 VS Code 使用

`.vscode/mcp.json` 已設定好 server。在 VS Code 開啟專案後，MCP server 會自動啟動。

## 安全設計（三重防護）

1. **root / path traversal 約束**：所有路徑 handler 開頭做 `path.resolve` + 前綴比對，越界回傳 `isError:true`。
2. **read-before-edit session state**：Edit/Write handler 檢查該 session 是否成功 read 過目標檔，避免盲目覆寫。
3. **host sandboxing**：`.vscode/mcp.json` 設 `sandboxEnabled:true` + `filesystem.allowWrite:[${workspaceFolder}]`。

## 測試

```bash
node test-mcp.mjs
```

測試涵蓋：handshake、tool-listing、read/write/edit、grep、path traversal 拒絕、read-before-edit 拒絕、delete。

## 目錄結構

```
├── src/
│   ├── index.ts              # stdio transport + McpServer 註冊所有 tool
│   ├── security.ts           # root/path traversal + read-before-edit session state
│   ├── types.ts              # tool result shape
│   └── handlers/
  │       ├── read.ts           # read_file, write_file, create_file, create_directory
│       ├── edit.ts           # edit_file, multi_edit, apply_patch
│       ├── search.ts         # list_dir, glob_file, grep_file, file_info
│       ├── dangerous.ts      # delete, move, copy
│       ├── extension.ts      # run_command, web_fetch, web_search
│       └── thinking.ts       # thinking_breakdown（結構化推理）
├── .vscode/mcp.json          # VS Code MCP 設定
└── test-mcp.mjs              # 整合測試
```
