# 測試計畫（testing plan）

狀態：與 `test/todo.md` 同步。全部單元 + 系統測試**已通過**。

## Harness（執行環境與約束）
- **Node.js v26.7.0**，TypeScript（target ES2022、module/moduleResolution NodeNext）。
- **ESM**：`"type": "module"`，`.ts → .js` 匯入需 tsx loader。
- **框架**：Node built-in `node:test` + `assert/strict`，無第三方依賴。
- **執行**：`node --test --import tsx test/unit-*.ts`（unit）／`node --test test/system.mjs`（system）。
- **ROOT 約束**：handler 以 `path.resolve(process.env.MCP_ROOT ?? process.cwd())` 為基準解析相對路徑，所有測試檔寫在 `<ROOT>/test/_tmp/<uuid>/<rel>` 並回傳 ROOT-relative `test/_tmp/<uuid>/<rel>`。

## Unit vs System 範圍
| 檔案 | Handler / Module | 涵蓋重點 |
| --- | --- | --- |
| `test/unit-types.ts` | 結果 shape（ok/fail/structured） | isError / content[0].text / structuredContent 慣例 |
| `test/unit-security.ts` | security.ts（resolveWithinRoot / traversalError / ReadState） | ROOT 內／出界 null、traversal message、markRead/hasRead/clearSession/multi-session |
| `test/unit-read.ts` | read handlers（readFile/writeFile/createFile） | 讀全文／offset+limit切片／不存在→isError／dir→isError、建立新檔 byte length、read-before-edit |
| `test/unit-edit.ts` | edit handlers（editFile/multiEdit/applyPatch） | 唯一 old_string、多次出現→isError、atomic multi-edit、hunk parsing（context 行需前導空格）、多檔 patch（diff --git）、context fuzz、\ No newline |
| `test/unit-search.ts` | search handlers（listDir/globFile/grepFile/fileInfo） | entries／matches／regex 命中／invalid regex→isError／max_results／stat size/type |
| `test/unit-dangerous.ts` | dangerous handlers（delete/move/copy） | 刪／移／複製成功、目錄需 recursive→isError、source 不存在→isError |
| `test/system.mjs` | **端到端**（StdioClientTransport → dist/index.js） | 13 tools listTools、write→read、edit/multi/patch/list/glob/grep/file_info、move/delete、path traversal 被拒、read-before-edit 被拒 |

## 關鍵設計決策
1. **writeTmp / freshTmp**（`test/_util.ts`）：handler 以 ROOT 解析相對路徑，故寫入 `<ROOT>/test/_tmp/<uuid>/<rel>` 並回傳 ROOT-relative `test/_tmp/<uuid>/<rel>`。
2. **唯一 uuid subdirectory**：`node --test test/unit-*.ts` 為各檔案開獨立子行程，共用同一 `_tmp/` 會造成競態（EINVAL / ENOTEMPTY）。故每個 process 使用 `<ROOT>/test/_tmp/<uuid>`，避免碰撞。
3. **hunk parsing**：`applyPatchHandler.parsePatch()` 要求 unified diff——context/unchanged 行需**前導空格**，移除以 `-`、新增以 `+`；支援 `diff --git` 多檔分隔、`\ No newline` 標記、context fuzz 比對（±3 行）。
4. **listDirHandler 測試**：用 `writeTmp('sub/a.txt')` + `path.dirname(path.resolve(f))` 取得 ROOT 內真正目錄絕對路徑（handler resolveWithinRoot 適用）。

## 最終驗證結果
- **Unit**：`node --test --import tsx test/unit-*.ts` → 57 tests / **全過**（含 Stage 2 多檔 patch、context fuzz、\ No newline）。
- **System**：`node --test test/system.mjs` → 16 cases / **全過**（含 apply_patch 多檔端到端）。
- 執行：先 `npm run build`（產生 dist/），再跑 system.mjs。
