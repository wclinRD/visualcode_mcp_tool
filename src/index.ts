/**
 * index.ts — VS Code File MCP server 入口
 *
 * stdio transport + McpServer 註冊所有 file tool。
 * 注意：stdout 是 protocol channel，所有日誌一律 console.error。
 */

import { McpServer } from '@modelcontextprotocol/server';
import { StdioServerTransport } from '@modelcontextprotocol/server/stdio';
import { ROOT } from './security.js';
import {
  readFileSchema,
  readFileHandler,
  writeFileSchema,
  writeFileHandler,
  createFileSchema,
  createFileHandler,
  createDirectorySchema,
  createDirectoryHandler,
} from './handlers/read.js';
import {
  editFileSchema,
  editFileHandler,
  multiEditSchema,
  multiEditHandler,
  applyPatchSchema,
  applyPatchHandler,
} from './handlers/edit.js';
import {
  listDirSchema,
  listDirHandler,
  globFileSchema,
  globFileHandler,
  grepFileSchema,
  grepFileHandler,
  fileInfoSchema,
  fileInfoHandler,
} from './handlers/search.js';
import {
  deleteSchema,
  deleteHandler,
  moveSchema,
  moveHandler,
  copySchema,
  copyHandler,
} from './handlers/dangerous.js';
import {
  runCommandSchema,
  runCommandHandler,
  webFetchSchema,
  webFetchHandler,
  webSearchSchema,
  webSearchHandler,
} from './handlers/extension.js';
import {
  thinkingBreakdownSchema,
  thinkingBreakdownHandler,
} from './handlers/thinking.js';

const server = new McpServer({
  name: 'vscode-file-mcp',
  version: '0.1.0',
});

// ---- Core: read / write / create ----
server.registerTool(
  'read_file',
  {
    title: 'Read File',
    description: '讀取檔案內容，可選行範圍。',
    inputSchema: readFileSchema,
    annotations: { readOnlyHint: true },
  },
  readFileHandler as never
);

server.registerTool(
  'write_file',
  {
    title: 'Write File',
    description: '覆寫檔案內容（不存在則建立）。',
    inputSchema: writeFileSchema,
    annotations: { destructiveHint: true },
  },
  writeFileHandler as never
);

server.registerTool(
  'create_file',
  {
    title: 'Create File',
    description: '建立新檔案（若已存在則失敗）。',
    inputSchema: createFileSchema,
    annotations: { destructiveHint: true },
  },
  createFileHandler as never
);

server.registerTool(
  'create_directory',
  {
    title: 'Create Directory',
    description: '建立目錄（recursive:true 時遞迴建立父目錄）。',
    inputSchema: createDirectorySchema,
    annotations: { destructiveHint: true },
  },
  createDirectoryHandler as never
);

// ---- Edit ----
server.registerTool(
  'edit_file',
  {
    title: 'Edit File',
    description: '單筆取代（old_string 需唯一，需先 read_file）。',
    inputSchema: editFileSchema,
    annotations: { destructiveHint: true },
  },
  editFileHandler as never
);

server.registerTool(
  'multi_edit',
  {
    title: 'Multi Edit',
    description: '多筆取代（依序套用，需先 read_file）。',
    inputSchema: multiEditSchema,
    annotations: { destructiveHint: true },
  },
  multiEditHandler as never
);

server.registerTool(
  'apply_patch',
  {
    title: 'Apply Patch',
    description: '以 unified diff 格式套用 patch（需先 read_file）。',
    inputSchema: applyPatchSchema,
    annotations: { destructiveHint: true },
  },
  applyPatchHandler as never
);

// ---- Search / meta ----
server.registerTool(
  'list_dir',
  {
    title: 'List Directory',
    description: '列出目錄內容。',
    inputSchema: listDirSchema,
    annotations: { readOnlyHint: true },
  },
  listDirHandler as never
);

server.registerTool(
  'glob_file',
  {
    title: 'Glob File',
    description: '以 glob pattern 搜尋檔案。',
    inputSchema: globFileSchema,
    annotations: { readOnlyHint: true },
  },
  globFileHandler as never
);

server.registerTool(
  'grep_file',
  {
    title: 'Grep File',
    description: '以 regex 搜尋檔案內容。',
    inputSchema: grepFileSchema,
    annotations: { readOnlyHint: true },
  },
  grepFileHandler as never
);

server.registerTool(
  'file_info',
  {
    title: 'File Info',
    description: '取得檔案/目錄的 stat 資訊。',
    inputSchema: fileInfoSchema,
    annotations: { readOnlyHint: true },
  },
  fileInfoHandler as never
);

// ---- Dangerous ops ----
server.registerTool(
  'delete',
  {
    title: 'Delete',
    description: '刪除檔案或目錄（需 recursive 才能刪目錄）。',
    inputSchema: deleteSchema,
    annotations: { destructiveHint: true },
  },
  deleteHandler as never
);

server.registerTool(
  'move',
  {
    title: 'Move',
    description: '移動/重新命名檔案或目錄。',
    inputSchema: moveSchema,
    annotations: { destructiveHint: true },
  },
  moveHandler as never
);

server.registerTool(
  'copy',
  {
    title: 'Copy',
    description: '複製檔案或目錄。',
    inputSchema: copySchema,
    annotations: { destructiveHint: true },
  },
  copyHandler as never
);

// ---- Extension: terminal / web ----
server.registerTool(
  'run_command',
  {
    title: 'Run Command',
    description: '執行 shell 指令（cwd 限制在根目錄內，含逾時）。',
    inputSchema: runCommandSchema,
    annotations: { destructiveHint: true },
  },
  runCommandHandler as never
);

server.registerTool(
  'web_fetch',
  {
    title: 'Web Fetch',
    description: '抓取 URL 內容（僅 http/https，15s 逾時）。',
    inputSchema: webFetchSchema,
    annotations: { readOnlyHint: true },
  },
  webFetchHandler as never
);

server.registerTool(
  'web_search',
  {
    title: 'Web Search',
    description: '網頁搜尋：完整 Exa 語意搜尋（search_type/category/domain 過濾/日期/highlights/code 搜尋），無 EXA_API_KEY 時自動 fallback DuckDuckGo。',
    inputSchema: webSearchSchema,
    annotations: { readOnlyHint: true },
  },
  webSearchHandler as never
);

// ---- Extension: thinking / reasoning ----
server.registerTool(
  'thinking_breakdown',
  {
    title: 'Thinking Breakdown',
    description: '結構化逐步推理引擎（對應 smart_think）：支援 cit/beam/forest/structured 四種模式、10 種引導模板、假設/驗證、分支判斷。用於除錯、重構、決策、分析等需要系統化思考的任務。',
    inputSchema: thinkingBreakdownSchema,
    annotations: { readOnlyHint: true },
  },
  thinkingBreakdownHandler as never
);

async function main() {
  console.error(`[vscode-file-mcp] 啟動，根目錄: ${ROOT}`);
  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error('[vscode-file-mcp] 已連線，等待請求…');
}

main().catch((e) => {
  console.error('[vscode-file-mcp] 啟動失敗:', e);
  process.exit(1);
});
