# todo.md — VS Code File MCP

狀態：本檔與 `doc/plan.md` 同步。目前 **Stage 3（extension 工具）** 已完成，deliverable = `src/` 完整可編譯、可運作的 MCP server（16 個工具）。

## Stage 0 — Research & Design ✅（已完成）
- [x] **T1** 研究 Claude Code built-in tools（Read/Write/Edit/MultiEdit/Glob/Grep/LSP）
- [x] **T2** 研究 OpenCode built-in tools（read/write/edit/apply_patch/grep/glob/lsp）
- [x] **T3** 研究 Cursor built-in tools（read_file/write_file/edit_file/grep_search/run_command）
- [x] **T4** 歸納標準檔案工具清單（10 + batch / extension）
- [x] **T5** 設計 MCP tool schema（JSON Schema / Zod v4）
- [x] **T6** 撰寫 `doc/plan.md`（背景、比較表、schema、架構圖、實作階段）
- [x] **T6a** 整合優化 plan.md：補強套用到 VS Code（build/run/debug/inspector）、tool annotations、root/sandboxing/read-before-edit 機制、實作守則與 result shape

## Stage 1 — Scaffold & 核心實作 ✅（已完成）
- [x] **T7a** 建立實作計畫 `doc/plan-implementation.md`（harness / API / 安全設計 / 階段對照）
- [x] **T7** Scaffold：`package.json` + `tsconfig.json` + 依賴 `@modelcontextprotocol/server`、`zod/v4`（已升級 zod 至 v4.4.3、加入 @types/node）
- [x] **T8** `src/index.ts`：stdio transport + 註冊所有 file tool（13 個）
- [x] **T9** Core handlers：`read_file`, `write_file`/`create_file`
- [x] **T10** Edit handlers：`edit_file`, `multi_edit`, `apply_patch`（含 read-before-edit）
- [x] **T11** Search/meta：`list_dir/glob_file`, `grep_file`, `file_info`
- [x] **T12** Dangerous ops：`delete/move/copy`（含 permission rule + annotations + root constraint）
- [x] **T13** `.vscode/mcp.json` + README、handshake / tool-listing 驗證（`node test-mcp.mjs` 全數通過）

## 驗證結果（`node test-mcp.mjs`）
- ✅ 13 個工具全部註冊（read_file, write_file, create_file, edit_file, multi_edit, apply_patch, list_dir, glob_file, grep_file, file_info, delete, move, copy）
- ✅ read_file / edit_file / file_info / list_dir / grep_file 正常運作
- ✅ path traversal（`../secret.txt`）被拒絕（isError:true）
- ✅ read-before-edit 未讀取時被拒絕（isError:true）
- ✅ delete 正常運作

## Stage 2 — apply_patch 進階 ✅（已完成）
- [x] **T14** `apply_patch` 支援**多檔 patch**：解析 `diff --git a/... b/...` 分隔的多檔區塊，自動解析目標路徑（`file_path` 改為可選）
- [x] **T15** 強化 **context 行**支援：fuzz 比對（±3 行內定位）、`\ No newline at end of file` 標記忽略
- [x] **T16** 向後相容：單檔 patch 搭配 `file_path` 仍可套用
- [x] **T17** 多檔 read-before-edit：任一檔未 read 即拒絕
- [x] 新增單元測試（多檔 patch、context fuzz、\ No newline、多檔 read-before-edit）+ 系統測試多檔 patch

## 驗證結果（Stage 2）
- ✅ 單元測試：57 tests 全過（原 52 + 新增 5）
- ✅ 系統測試：16 cases 全過（含 apply_patch 多檔端到端）
- ✅ `npm run build` 編譯通過
## Stage 3 — Extension 工具 ✅（已完成）
- [x] **T18** `run_command`（terminal）：shell 執行，cwd 限制在 ROOT 內、timeout 上限（120s）、輸出 1MB 上限、可傳 env
- [x] **T19** `web_fetch`：抓取 URL（僅 http/https、15s 逾時、max_chars 截斷）
- [x] **T20** `web_search`：DuckDuckGo 搜尋（Instant Answer API 為主 + HTML fallback，免費免 API key）
- [x] 新增單元測試（run_command echo/cwd 越界/逾時/exit code/env、web_fetch 本地 server、parseDdgHtml fixture）+ 系統測試 extension 端到端
- [x] 修正 `test:unit` script：`node --test` → `tsx --test`（原生 TS 不重寫 `.js` → `.ts` specifier）

## 驗證結果（Stage 3）
- ✅ 單元測試：67 tests 全過（原 57 + 新增 10）
- ✅ 系統測試：20 cases 全過（原 16 + 新增 4：run_command、cwd 越界、web_fetch 本地 server、非 http/https 拒絕）
- ✅ `npm run build` 編譯通過

## 下一步（可選）
- ~~Stage 4：VS Code inspector 除錯設定~~ ✅ 已完成

## Stage 4 — VS Code Inspector 除錯設定 ✅（已完成）
- [x] **T21** `.vscode/mcp.json` 加入 `permissions.tools`：`run_command: ask`（需確認）、`web_fetch` / `web_search: allowed`
- [x] **T22** 建立 `.vscode/launch.json`：`MCP Inspector`（官方 npx inspector 啟動）+ `Debug MCP Server`（直接 debug dist/index.js，含 MCP_ROOT env）

## Stage 4.5 — read_file / grep_file 強化 ✅（已完成）
- [x] **T23** `read_file`：中繼資料 header（`(totalLines: N, offset: M, returnedLines: K)`）併入 text 開頭，任何 host 都直接顯示內容與行數
- [x] **T24** `grep_file`：
  - 絕對路徑 include 直接使用並驗證在 ROOT 內（修復 `path.join(ROOT, absPath)` 重複拼接 → count 0）
  - 新增 `regex: false` 選項做 literal 匹配（`escapeRegExp`）
  - `readLines()` 移除 `split('\n')` 尾端空元素（修復 `$` 匹配幽靈空行）
  - `glob_file` 同步加絕對 pattern 越界驗證
- [x] 新增 4 個回歸測試（絕對路徑 include、regex:false literal、$ 幽靈行、越界 include）
- [x] **T25** `read_file` 移除 structuredContent 回傳（VS Code bug #290063：有 structuredContent 就忽略 content[].text 只送 meta 給 model → 看不到檔案內容；meta 已併入 text header 不丟失）
- [x] **T26** `web_search` / `web_fetch` 引入 Exa 引擎（dual-mode）：有 `EXA_API_KEY` → REST API（search / contents）；無 key → **Exa MCP free tier**（`mcp.exa.ai/mcp` JSON-RPC，rate-limited，SSE/JSON 雙格式解析 + 429 retry + 並發控制 max 2）；兩者失敗自動 fallback DuckDuckGo / raw fetch。新增 9 個 Exa 單元測試（mock fetch：REST、MCP free tier、SSE、失敗）。單元 79/79 ✅ 系統 20/20 ✅

- [x] **T27** 唯讀白名單（解決 VS Code large tool result loop）：`security.ts` 新增 `READ_ONLY_ROOTS`（env `ALLOWED_READ_DIRS` + 自動偵測 VS Code workspaceStorage）+ `resolveReadPath`（讀取允許 ROOT+白名單）/ `resolveWithinRoot`（寫入僅 ROOT）；read_file/list_dir/glob/grep/file_info 改用 `resolveReadPath`，寫入 handler 維持 ROOT 限制。單元 80/80 ✅
- [x] **T28** read_file 智慧分層（對齊 smart_read）：`mode` 支援 auto/outline/signatures/full/range/symbol/batch；`max_chars`（預設 8000）截斷避免觸發 host large-result 暫存機制（直接回傳不繞臨時檔）；outline=宣告+行號、signatures=宣告+行範圍、symbol=抽函式/類別 body（大括號配對）、batch=一次讀多檔（越界檔標記不中斷）。新增 6 個測試。單元 87/87 ✅ 系統 20/20 ✅

## 驗證結果（Stage 4.5）
- ✅ 單元測試：80 tests 全過（原 79 + 新增 1 白名單）（原 76 + 新增 3：MCP free tier 解析、MCP 失敗、SSE 解析；另改寫 1 個無 key 測試）
- ✅ 系統測試：20 cases 全過
- ✅ `npm run build` 編譯通過

## Stage 4.6 — web_search 完整 Exa 功能 ✅（已完成）
- [x] **T29** `web_search` 強化為完整 Exa 語意搜尋（對齊 smart_exa_search）：
  - 新參數：`max_results`（上限 100）、`max_chars`（每結果內容上限）、`search_type`（auto/neural/keyword/deep/code）、`category`（8 類）、`include_domains`/`exclude_domains`、`start_date`/`end_date`（發布日期過濾）、`highlights`（重點句摘要）、`format`（text/json）
  - REST API（有 EXA_API_KEY）：完整 request body（type/category/includeDomains/excludeDomains/startPublishedDate/endPublishedDate/contents.text.maxCharacters/contents.highlights）；`search_type=code` → `type:code` + `code.maxCharacters`
  - MCP free tier（無 key）：修正純文字格式解析（`Title:/URL:/Published:/Highlights:`，`---` 分隔；code 搜尋用 `Code/Highlights:` 變體；web_fetch 用 `# Title\nURL:` header 格式），JSON 舊格式保留 fallback
  - 進階參數 + Exa 失敗 → 直接報錯（不回退 DDG，避免過濾參數被忽略）；基本查詢仍自動 fallback DuckDuckGo
  - 結果含 `publishedDate`（text 格式顯示日期）與 `highlights`（💡 重點句）
  - 新增 28 個測試（進階參數 body 驗證、code 搜尋 REST/MCP、純文字解析器、json 格式、進階不回退）。單元 115/115 ✅ 系統 20/20 ✅

## 驗證結果（Stage 4.6）
- ✅ 單元測試：115 tests 全過（原 87 + 新增 28）
- ✅ 系統測試：20 cases 全過
- ✅ `npm run build` 編譯通過
- ✅ 真實端到端驗證（無 API key）：基本查詢 / code 搜尋 / web_fetch 均走 MCP free tier 成功（source: exa）

## Stage 4.7 — web_fetch 完整 exa_crawl 功能 ✅（已完成）
- [x] **T30** `web_fetch` 強化為完整 exa_crawl 功能（對齊 smart_exa_crawl）：
  - **多 URL**：`urls` 陣列（與 `url` 二選一，向後相容）
  - **clean**：文章萃取（Exa 預設即 clean；raw fetch 剝離 HTML 標籤含 script/style/nav/footer）
  - **markdown**：HTML→Markdown 轉換（標題/連結/粗體/斜體/程式碼/列表/段落）
  - **chunk** + `max_chunk_size`：依標題切分多段（含過長硬切）
  - **render**：JS 渲染（Exa livecrawl:always）
  - **extended**：長文模式（max_chars 上限提升至 30000）
  - **format**：text/json
  - **headers/cookie/referer/user_agent**：自訂請求頭（raw fetch）
  - **retry/retry_delay**：429/5xx 指數退避重試
  - **timeout_ms/connect_timeout_ms**：逾時控制
  - **follow_redirects/max_redirects**：轉址控制
  - **method/body/auth**：HTTP method/body/Basic auth
  - **headers_only**：HEAD 請求僅取 headers
  - **compress**：Caveman 文字壓縮（none/light/semantic/aggressive/ultra）
  - `exaFetch` 升級為多 URL + render(livecrawl) + includeHtml；新增 `parseMcpFetchResults`（多頁純文字解析）、`rawFetch`（完整參數）、`stripHtml`/`htmlToMarkdown`/`chunkByHeading`/`cavemanCompress` helpers
  - 新增 25 個測試（多 URL、clean/markdown/chunk/render/headers/retry/compress/format/json）。單元 140/140 ✅ 系統 20/20 ✅

## 驗證結果（Stage 4.7）
- ✅ 單元測試：140 tests 全過（原 115 + 新增 25）
- ✅ 系統測試：20 cases 全過
- ✅ `npm run build` 編譯通過

## Stage 4.8 — thinking_breakdown 結構化推理工具 ✅（已完成）
- [x] **T31** 新增 `thinking_breakdown` 工具（對應 Smart MCP `smart_think`）：
  - 四種模式：`cit`（預設，BN-DP 自動分支）、`beam`（多路徑）、`forest`（多樹共識）、`structured`（五段式 GOAL/STATE/ALGO/EDGE/VERIFY）
  - 10 種引導模板：debug/refactor/feature/research/decision/analyze/plan_execute/retrospect/architecture/peer_review
  - `hypothesis` / `verification`：假設與驗證區塊（自動偵測 PASS/FAIL）
  - `branching_needed` / `branch_reasoning`：cit 模式分支判斷
  - `thought_number` / `total_thoughts`：思考進度追蹤
  - 純邏輯工具，無檔案操作，readOnly
- [x] 新增 `src/handlers/thinking.ts` + 註冊於 `src/index.ts`
- [x] 新增 12 個單元測試（`test/unit-thinking.ts`）+ 更新系統測試工具數量（17→18）

## 驗證結果（Stage 4.8）
- ✅ 單元測試：152 tests 全過（原 140 + 新增 12）
- ✅ 系統測試：20 cases 全過（工具數 17→18）
- ✅ `npm run build` 編譯通過
- ✅ 真實端到端驗證：cit / structured 模式、假設驗證 PASS/FAIL、分支判斷均正常
