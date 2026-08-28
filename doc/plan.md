# VS Code File MCP — 設計文件（plan.md）

> **目標**：設計一個專為 VS Code 打造的 MCP (Model Context Protocol) server，提供「標準的檔案編輯 / 操作工具」（read、write、edit …）。
> 本文件先聚焦於 **研究與設計**（deliverable = `doc/plan.md`），實作階段列於文末。

- **建立日期**：2026-08-28
- **Harness（執行環境與約束）**：VS Code 作為 host，MCP server 以 Node.js / TypeScript、透過 `stdio` transport（JSON-RPC）溝通；tool schema 採用官方 SDK `@modelcontextprotocol/server`（Zod v4）定義。
- **範圍**：僅限「檔案編輯 / 操作」類工具；網路、terminal shell 列為 extension（可選）。

---

## 1. 為什麼要做這個？

OpenCode、Claude Code、Cursor 等 AI coding agent 都內建一套「檔案編輯 / 操作」工具，讓模型能讀取、修改、搜尋程式碼。它們的 tool **名稱與語義高度相似**，但 schema 細節不同。

把這些工具標準化為一個 **VS Code MCP server**，可以：

1. 讓任何支援 MCP 的 VS Code agent（含 Copilot Chat）使用統一的檔案操作介面。
2. 透過 MCP 的 `inputSchema`（Zod）強制參數驗證與安全邊界。
3. 對應 VS Code / Claude Code 的 **permission rule**（`Read(...)`, `Edit(...)`, `Glob(...)`），實現精細存取控制。

---

## 2. 三個工具的檔案工具比較（研究結果）

### 2.1 Claude Code built-in tools（`https://code.claude.com/docs/en/tools`）

| Tool | 用途 | Permission Required（workspace 內） | Key parameters |
|------|------|:---:|------|
| `Read` | 讀文件內容（含 images/PDF/notebook） | No | `file_path`, `offset`, `count` / `pages` |
| `Write` | 建立或覆寫檔案（需先 read） | Yes | `file_path`, `content` |
| `Edit` | 精確字串替換（exact string replacement） | Yes | `file_path`, `old_string`, `new_string`, `replace_all` |
| `MultiEdit`（legacy） | 多筆 edit array | Yes (inherit from Edit) | `file_path`, `edits: []` |
| `NotebookEdit` | 編輯 Jupyter cell（by `cell_id`） | Yes (inherit from Edit) | `notebook_path`, `cell_id`, `new_code` |
| `Glob` | 檔案 pattern matching（`**/*.ts`, `src/**`） | No | `pattern` |
| `Grep` | ripgrep regex 內容搜尋 | No | `path`, `pattern`, `regex`, `context`, `max_results` … |
| `LSP` | 語言伺服器（definition/references/hover/diagnostics/code_action/apply_edit） | No | — |

**重要安全機制（read-before-edit）**：Edit / Write 在編輯前必須先在對話中讀過該檔；`old_string` 需**逐字、唯一**匹配，否則需用更長上下文或 `replace_all: true`。

### 2.2 OpenCode built-in tools（`https://opencode.ai/docs/tools/`）

| Category | Tools | 用途 |
|----------|-------|------|
| File I/O | `read`, `edit`, `write`, `apply_patch` | 讀內容、字串替換、覆寫、套 git patch |
| Search | `grep`, `glob`, `lsp` | ripgrep 搜尋、pattern matching、LSP |
| Network | `webfetch`, `websearch` | 抓網頁 / web search（非檔案，排除） |
| Task & Workflow | `task`, `skill` | 子 agent / skill（非檔案，排除） |

**OpenCode schema 細節：**
- `read`：`file_path`, `offset`, `count`, `pages`, `range: [start, end]`, `encoding`
- `write`：`file_path`, `content`, `atomic_append: bool`, `create_missing_dirs: bool`
- `edit`：單筆 string replacement（old/new/replace_all）；另有 **multi_edit** = `edits: []` 多筆
- `apply_patch`：套 git diff（`diff`, `patch`）

### 2.3 Cursor built-in tools（`https://cursor.com/docs/agent/overview`）

| 分類 | Tool | 用途 |
|------|------|------|
| Read files | `read_file` | 讀文件內容（含 images，vision models） |
| Edit files | `edit_file` / `write_file` | 自動套用 edit（semantic diff）／建立或覆寫 |
| Search | `file_search`, `grep_search`、Instant Grep（自訂引擎，優于 ripgrep） | 檔案名 / 內容 regex 搜尋 |
| Terminal | `run_command` | 執行 shell（超出檔案範圍） |

**Cursor 的 apply-model 機制**：主 agent 產生「semantic diff」，由另一個較便宜的 **apply model** 實際寫入檔案並過 linter；主 agent 可呼叫 `reapply`（換更強 model）修正 apply error。

### 2.4 歸納：標準檔案工具清單（本 MCP 實作）

| # | Tool name (snake_case) | 來源概念 | 核心參數（schema） |
|---|------------------------|----------|--------------------|
| 1 | `read_file` | Read / read_file | `file_path`, `offset?`, `count?`, `range?[start,end]`, `encoding?`（**實測：帶 offset/count 才返回文字，未帶時只回中繼資料**）|
| 2 | `write_file` / `create_file` | Write / write_file | `file_path`, `content`, `append?`, `create_missing_dirs?` |
| 3 | `edit_file` / `multi_edit` | Edit / MultiEdit / edit + multi_edit | `file_path`, `old_string`, `new_string`, `replace_all?`（single）；或 `edits: []` |
| 4 | `apply_patch` / `diff_apply` | apply_patch (OpenCode) | `file_path`, `patch`（git diff）|
| 5 | `delete_file` / `remove_dir` | —（安全操作） | `file_path`, `recursive?` |
| 6 | `move_file` / `rename_file` | move/rename | `source`, `destination` |
| 7 | `copy_file` / `copy_dir` | copy（recursive） | `source`, `destination`, `recursive?` |
| 8 | `list_dir` / `glob_file` | list_directory + Glob | `path`, `pattern?`, `with_sizes?` |
| 9 | `grep_file` / `search_content` | Grep / grep_search | `pattern`, `path?`, `regex?`, `context?`, `max_results?` |
| 10 | `file_info` / `stat_file` | get_file_info | `path`（size, mtime, type …）|

**進階 / batch（harness engineering 建議）**：
- `read_multiple_files`、`write_multiple_files`（一次多檔，減少往返）
- `notebook_edit_cell`（Claude Code NotebookEdit 概念）

**非檔案、列為 extension（本 plan 不實作）**：`run_command`(terminal)、`web_fetch`、`web_search`。

---

## 3. MCP Tool Schema（JSON Schema / Zod）

官方 SDK：`@modelcontextprotocol/server`，使用 `server.registerTool(name, { description, inputSchema }, handler)`。
以下以 **JSON Schema**（`type: object`, `required[]`, properties）描述，落地時轉為 Zod v4。

### 3.1 `read_file`
```jsonc
{
  "type": "object",
  "properties": {
    "file_path":   { "type": "string" },          // 絕對或 workspace-relative
    "offset":      { "type": "integer", "minimum": 0 }, // 起始行（1-based，可選）
    "count":       { "type": "integer", "minimum": 1 }, // 行數（可選）
    "range":       { "type": "array", "items": {"type":"integer"}, "minLength":2, "maxLength":2 }, // [start,end]
    "encoding":    { "type": "string", "default": "utf8" }
  },
  "required": ["file_path"]
}
```

> **實測行為（2026-08-28）**：帶入 `offset`／`count`（或不限範圍）時，回傳檔案實際文字；**未帶任何範圍參數時僅回檔中繼資料**（totalLines、returnedLines 等）。落地 handler 時，若省略範圍參數應明確回傳錯誤或預設讀全文，避免只吐 meta 造成誤判。

### 3.2 `write_file` / `create_file`
```jsonc
{
  "type": "object",
  "properties": {
    "file_path":        { "type": "string" },
    "content":          { "type": "string" },
    "append":           { "type": "boolean", "default": false },
    "create_missing_dirs": { "type": "boolean", "default": true }
  },
  "required": ["file_path", "content"]
}
```

### 3.3 `edit_file`（單筆）／`multi_edit`（多筆）
```jsonc
// edit_file — 單筆 exact string replacement
{ "type": "object",
  "properties": {
    "file_path":   {"type":"string"},
    "old_string":  {"type":"string"},          // 需逐字、唯一（或用更長上下文）
    "new_string":  {"type":"string"},
    "replace_all":{"type":"boolean","default":false}
  },
  "required": ["file_path", "old_string", "new_string"] }

// multi_edit — 多筆 edits array（等同 Claude MultiEdit / OpenCode edit）
{ "type": "object",
  "properties": {
    "file_path": {"type":"string"},
    "edits": {
      "type": "array",
      "items": {
        "type":"object",
        "properties": {"old_string":{"type":"string"}, "new_string":{"type":"string"}},
        "required": ["old_string","new_string"]
      }
    }
  },
  "required": ["file_path", "edits"] }
```

### 3.4 `apply_patch` / `diff_apply`（套 git patch）
```jsonc
{ "type": "object",
  "properties": {
    "file_path": {"type":"string"},
    "patch":     {"type":"string"}            // unified diff / git patch 內容
  },
  "required": ["file_path", "patch"] }
```

### 3.5 `delete_file` / `remove_dir`（安全操作）
```jsonc
{ "type": "object",
  "properties": {
    "file_path": {"type":"string"},
    "recursive": {"type":"boolean","default":true}   // 刪除目錄時遞迴
  },
  "required": ["file_path"] }
```

### 3.6 `move_file` / `rename_file`、`copy_file`
```jsonc
{ "type": "object",
  "properties": {
    "source":      {"type":"string"},
    "destination": {"type":"string"}
  },
  "required": ["source", "destination"] }
```

### 3.7 `list_dir` / `glob_file`（pattern matching）
```jsonc
{ "type": "object",
  "properties": {
    "path":        {"type":"string"},          // directory（list_dir）或 pattern（glob_file）
    "pattern":     {"type":"string"},          // glob，如 **/*.ts（可選）
    "with_sizes":  {"type":"boolean","default":false}
  },
  "required": ["path"] }
```

### 3.8 `grep_file` / `search_content`（ripgrep regex）
```jsonc
{ "type": "object",
  "properties": {
    "pattern":     {"type":"string"},          // 搜尋字串 / regex（plain or regex）
    "path":        {"type":"string"},          // 搜尋根目錄（可選）
    "regex":       {"type":"boolean","default":false},
    "context":     {"type":"integer"},         // 上下文行數（可選）
    "max_results": {"type":"integer","default":100}
  },
  "required": ["pattern"] }
```

### 3.9 `file_info` / `stat_file`（元數據）
```jsonc
{ "type": "object",
  "properties": { "path": {"type":"string"} },
  "required": ["path"] }
```

---

## 4. VS Code MCP 註冊（`.vscode/mcp.json`）

```jsonc
{
  "servers": {
    "file-mcp": {
      "type": "stdio",
      "command": "node",
      "args": ["dist/index.js"],
      "cwd": "${workspaceFolder}"
    }
  }
}
```

> **注意**：VS Code 用 `"servers": {}`（非 Claude Desktop / Cursor 的 `mcpServers`）。相對路徑解析依賴 `"cwd": "${workspaceFolder}"`，務必設定。

### 4.1 套用到 VS Code（build → run → debug）

| 步驟 | 命令 / 動作 | 說明 |
|---|---|---|
| build | `npm run build`（tsc）→ 輸出到 `dist/` | package.json bin/main 指向編譯後的 JS |
| run（正式） | `.vscode/mcp.json` 設 `command: node, args:["dist/index.js"]` | VS Code spawn child process，stdio 溝通 |
| run（開發/debug） | `command: npx, args:["-y","@modelcontextprotocol/inspector"]` | inspector 直接對任何 stdio server handshake、列 tool |
| list tools | Command Palette → `MCP: List Servers` | 確認 server 已註冊 |

> inspector（`@modelcontextprotocol/inspector`）是官方提供的調試器，可在無 host 的情況下對任何 stdio server 做 handshake、`tools/list`、`tools/call`，是實作階段驗證的最佳工具。

註冊後，於 VS Code Command Palette → `MCP: List Servers` 即可看見 server。模型會根據 tool **名稱、描述與 inputSchema** 自動選擇並呼叫對應工具（`tools/call`）。

### 4.2 Tool annotations（影響 Permission UX，重要）
每個 tool config 應標註 `annotations`：只讀工具設 `{ "readOnly": true }`，破壞性操作（delete/move/copy）標 `{ "destructive": true }`。VS Code / Claude 等 host **靠 annotations（而非 tool name）決定是否自動核准**——只讀工具可 auto-approve，破壞性操作則要求確認。這與第 5.1 permission rule **互補**：rule key（`Read/Edit/...`)管「路徑層級」，annotations 管「操作屬性」。

---

## 5. 安全與 Permission 對應設計（VS Code / Claude Code permission rule）

MCP tool name = VS Code/Claude 的 **permission rule key**，因此可直接對應：

| MCP Tool | VS Code / Claude permission rule 範例 |
|----------|--------------------------------------|
| `read_file` / `grep_file` / `list_dir`(Glob) | `Read(./.env)`、`Read(~/.secrets/**)`（path pattern）|
| `write_file` / `edit_file`(Edit) | `Edit(/src/**)`（Edit allow 同時授予該路徑讀權）|
| `delete_file` / `move_file`(dangerous) | 預設 `ask`，或依 path pattern deny |

**read-before-edit**：Edit / Write handler 在修改前，先呼叫內部 `read_file`（若對話未讀過），確保 `old_string` 匹配的是**目前磁碟內容**。見 §4.2 annotations。

### 5.1 Root / path traversal 約束（必要）
所有 tool 的 `file_path`／`source`／`destination` **必須解析後落在 workspace root（或使用者指定的 base-dir）內**；以 `../` 逃離者一律拒絕並回傳 `isError: true`。建議在 handler 開頭統一做 path normalization（`path.resolve(root, p)`）後比對 `resolved.startsWith(root + sep)`。

### 5.2 VS Code 原生 sandboxing（macOS/Linux）
在 `.vscode/mcp.json` server config 設 `"sandboxEnabled": true`，並以頂層 `sandbox.{filesystem.allowWrite, network.allowedDomains}` 精細約束：

```jsonc
{
  "servers": { "file-mcp": {
    "type": "stdio", "command": "node",
    "args": ["dist/index.js"],
    "sandboxEnabled": true
  }},
  "sandbox": {
    "filesystem": { "allowWrite": ["${workspaceFolder}"] },
    "network":     { "allowedDomains": [] }
  }
}
```

對「檔案操作 server」而言，這是**最直接的強制安全邊界**：server 無法寫出 workspace、無法連網，即使 handler bug 也不會外洩。建議與 §5.1 root 約束、§4.2 permission rule **三重防護**（rule key + root 約束 + sandboxing）。

### 5.3 read-before-edit 的強制機制（設計重點）
MCP stdio server **本質無狀態**，無法記住「哪個 client 讀過哪檔」。要落實 read-before-edit，需在 server config 以 `sessionId`（或 client key）維護一個 **已讀路徑集合**：Edit/Write handler 開頭檢查該 session 是否曾成功呼叫 `read_file` 讀過目標檔，未讀則拒絕並提示「請先 read」。這取代 plan 早期模糊的宣稱，改為明確的狀態機設計。

---

## 6. 實作階段（Plan → Execute）

> ⚠️ 本 plan.md **僅為設計文件**。以下是建議的實作階段（Stage），待使用者確認後再進入 `todo` 與 coding。

```mermaid
flowchart TD
    A["Stage 0: Research & Design (本文件)"] --> B["Stage 1: Scaffold<br/>package.json + tsconfig + @modelcontextprotocol/server"]
    B --> C["Stage 2: Core file tools<br/>read_file, write_file/create_file"]
    C --> D["Stage 3: Edit tools<br/>edit_file, multi_edit, apply_patch"]
    D --> E["Stage 4: Search & meta<br/>list_dir/glob_file, grep_file, file_info"]
    E --> F["Stage 5: Dangerous ops<br/>delete/move/copy (with permission rules)"]
    F --> G["Stage 6: .vscode/mcp.json + README<br/>handshake test"]
```

### 建議 todo（Stage 1+）
1. `package.json`：依賴 `@modelcontextprotocol/server`、`zod/v4`；設定 bin / 輸出。
2. `src/index.ts`：stdio transport + `McpServer`，註冊所有 file tool。
3. 各工具 handler（Node `fs/promises`）：read/write/edit/grep/list/info/delete/move/copy。
4. **安全層**：root/path traversal 約束、read-before-edit session state、tool annotations（readOnly/destructive）。
5. `.vscode/mcp.json` 註冊（含 `cwd: "${workspaceFolder}"`、sandboxing）+ README（使用與 permission 說明）。
6. handshake / tool-listing 驗證。

---

## 7. 實作守則（SDK / transport）—— LLM 與 host 如何互動

落地時務必遵守以下實務，避免常见雷區：

1. **stdout 是 protocol channel**——所有日誌用 `console.error`，任何 `console.log`（含 SDK 內部）都會破壞 JSON-RPC 串流。
2. **唯一要寫的 schema = `inputSchema`**（Zod v4）。SDK 據此推導 JSON Schema、在 handler 執行前驗證參數，並反推 handler 引数型別；無参 tool 省略 `inputSchema`。
3. **建議加 `outputSchema` + `structuredContent`**：讓 `list_dir`、`file_info` 回傳機器可讀 JSON（validated before leaving server）。結果格式統一為 `{ content: [{ type, text }], structuredContent?, isError? }`。
4. **失敗回傳 `isError: true`**（非 throw）：參數驗證失败、path 越界、檔案不存在皆以 `isError` result 回傳，handler never runs。
5. **結果 shape**：建議所有 tool 統一 `{ content: [{ type: 'text', text }], structuredContent?, isError? , title? }`，讓 LLM 可穩定解析回傳內容。

---

## 8. 引用來源

- Claude Code Tools & Permissions：`https://code.claude.com/docs/en/tools`、`/docs/en/permissions`
- OpenCode Built-in Tools：`https://opencode.ai/docs/tools/`、`https://dev.opencode.ai/docs/permissions/`
- Cursor Agent / Tools：`https://cursor.com/docs/agent/overview`、`/docs/agent/tools/search`
- MCP TypeScript SDK（server / transport）：`https://ts.sdk.modelcontextprotocol.io/v2/get-started/real-host.html`
- VS Code MCP 設定（`.vscode/mcp.json`）：`https://github.com/microsoft/vscode-docs/blob/main/docs/copilot/reference/mcp-configuration.md`
