/**
 * system.mjs — 系統 / 整合測試（端到端）
 *
 * 透過官方 @modelcontextprotocol/client + StdioClientTransport 啟動整個 server（dist/index.js），
 * 走訪全部 tool，驗證「註冊 → listTools → callTool」端到端流程與安全路徑。
 * 需先 `npm run build`（產生 dist/）。
 */

import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { mkdtempSync, rmSync } from 'node:fs';
import http from 'node:http';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const serverPath = path.join(__dirname, '..', 'dist', 'index.js');

// 建立 temp root（落在 ROOT = cwd 內）
const tmpRoot = mkdtempSync(path.join(process.cwd(), 'test', '_sys-'));

const transport = new StdioClientTransport({
  command: 'node',
  args: [serverPath],
  cwd: process.cwd(), // ROOT = workspace root, tmpRoot 在其下
});

const client = new Client({ name: 'system-test', version: '1.0.0' });
await client.connect(transport);

let passed = 0;
function check(name, cond) {
  if (cond) { passed++; console.log(`  ✅ ${name}`); }
  else throw new Error('FAILED: ' + name);
}

// ---- 1. listTools：全部 tool 可註冊 ----
const tools = await client.listTools();
  check('listTools：18 個工具全部註冊', tools.tools.length === 18);
  const names = tools.tools.map((t) => t.name).sort();
  check('工具名稱含預期', ['apply_patch','copy','create_directory','create_file','delete','edit_file','file_info','grep_file','list_dir','move','multi_edit','read_file','run_command','thinking_breakdown','web_fetch','web_search','write_file'].every((n) => names.includes(n)));

// ---- 2. write → read（端到端）----
const rel = 'sys_sample.txt';
await client.callTool({ name: 'write_file', arguments: { file_path: rel, content: 'alpha\nbeta\ngamma\n' } });
const readRes = await client.callTool({ name: 'read_file', arguments: { file_path: rel } });
check('write→read：內容正確', readRes.content[0].text.includes('beta'));

// ---- 3. edit_file（read-before-edit 通過）----
const editRes = await client.callTool({ name: 'edit_file', arguments: { file_path: rel, old_string: 'beta', new_string: 'BETA' } });
check('edit_file：isError=false', editRes.isError !== true);

// ---- 4. multi_edit（端到端）----
await client.callTool({ name: 'write_file', arguments: { file_path: rel, content: 'x\ny\nz\n' } });
await client.callTool({ name: 'read_file', arguments: { file_path: rel } }); // markRead
const multiRes = await client.callTool({ name: 'multi_edit', arguments: { file_path: rel, edits: [ { old_string: 'x', new_string: 'X' }, { old_string: 'z', new_string: 'Z' } ] } });
check('multi_edit：isError=false', multiRes.isError !== true);

// ---- 4b. edit_file 支援 edits array（多筆取代）----
await client.callTool({ name: 'write_file', arguments: { file_path: rel, content: 'p\nq\nr\n' } });
await client.callTool({ name: 'read_file', arguments: { file_path: rel } }); // markRead
const editEditsRes = await client.callTool({ name: 'edit_file', arguments: { file_path: rel, edits: [ { old_string: 'p', new_string: 'P' }, { old_string: 'r', new_string: 'R' } ] } });
check('edit_file 支援 edits array：isError=false', editEditsRes.isError !== true);
const editEditsRead = await client.callTool({ name: 'read_file', arguments: { file_path: rel } });
check('edit_file 支援 edits array：內容正確套用', editEditsRead.content[0].text.includes('P') && editEditsRead.content[0].text.includes('R'));

// ---- 4c. edit_file 同時提供 old_string 與 edits 應被拒（二選一）----
await client.callTool({ name: 'write_file', arguments: { file_path: rel, content: 'a\nb\n' } });
await client.callTool({ name: 'read_file', arguments: { file_path: rel } });
const bothRes = await client.callTool({ name: 'edit_file', arguments: { file_path: rel, old_string: 'a', new_string: 'A', edits: [ { old_string: 'b', new_string: 'B' } ] } });
check('edit_file 同時提供 old_string+edits 被拒（isError=true）', bothRes.isError === true);

// ---- 5. apply_patch（端到端）----
await client.callTool({ name: 'write_file', arguments: { file_path: rel, content: 'l1\nl2\n' } });
await client.callTool({ name: 'read_file', arguments: { file_path: rel } });
const patch = ['--- a/' + rel, '+++ b/' + rel, '@@ -1,2 +1,2 @@', ' l1', '-l2', '+L2'].join('\n');
const patchRes = await client.callTool({ name: 'apply_patch', arguments: { file_path: rel, patch } });
check('apply_patch：isError=false', patchRes.isError !== true);

// ---- 5b. apply_patch 多檔（diff --git 分隔，自動解析路徑）----
const relA = 'sys_multi_a.txt';
const relB = 'sys_multi_b.txt';
await client.callTool({ name: 'write_file', arguments: { file_path: relA, content: 'a1\na2\na3\n' } });
await client.callTool({ name: 'write_file', arguments: { file_path: relB, content: 'b1\nb2\nb3\n' } });
await client.callTool({ name: 'read_file', arguments: { file_path: relA } });
await client.callTool({ name: 'read_file', arguments: { file_path: relB } });
const multiPatch = [
  'diff --git a/' + relA + ' b/' + relA,
  '--- a/' + relA,
  '+++ b/' + relA,
  '@@ -1,3 +1,3 @@',
  ' a1',
  '-a2',
  '+A2',
  ' a3',
  'diff --git a/' + relB + ' b/' + relB,
  '--- a/' + relB,
  '+++ b/' + relB,
  '@@ -1,3 +1,3 @@',
  ' b1',
  '-b2',
  '+B2',
  ' b3',
].join('\n');
const multiPatchRes = await client.callTool({ name: 'apply_patch', arguments: { patch: multiPatch } });
check('apply_patch 多檔：isError=false', multiPatchRes.isError !== true);
const readA = await client.callTool({ name: 'read_file', arguments: { file_path: relA } });
const readB = await client.callTool({ name: 'read_file', arguments: { file_path: relB } });
check('apply_patch 多檔：兩檔皆正確套用', readA.content[0].text.includes('A2') && readB.content[0].text.includes('B2'));

// ---- 6. list_dir / glob_file / grep_file / file_info（端到端）----
const listRes = await client.callTool({ name: 'list_dir', arguments: {} });
check('list_dir：回傳 entries（含 sys_sample.txt）', (listRes.structuredContent?.entries ?? []).some((e) => e.name === rel));

const globRes = await client.callTool({ name: 'glob_file', arguments: { pattern: '**/*.ts' } });
check('glob_file：matches.length > 0', (globRes.structuredContent?.count ?? 0) > 0);

const grepRes = await client.callTool({ name: 'grep_file', arguments: { pattern: '^L2$', include: rel } });
check('grep_file：命中 L2', (grepRes.structuredContent?.count ?? 0) >= 1);

const infoRes = await client.callTool({ name: 'file_info', arguments: { path: rel } });
check('file_info：type=file、size>0', infoRes.structuredContent?.type === 'file' && (infoRes.structuredContent.size ?? 0) > 0);

// ---- 7. dangerous ops（端到端）----
await client.callTool({ name: 'write_file', arguments: { file_path: rel, content: 'data' } });
const moveRes = await client.callTool({ name: 'move', arguments: { source: rel, destination: 'sys_moved.txt' } });
check('move：isError=false', moveRes.isError !== true);
const delRes = await client.callTool({ name: 'delete', arguments: { path: 'sys_moved.txt' } });
check('delete：isError=false', delRes.isError !== true);

// ---- 8. 安全路徑（system level）----
const travRes = await client.callTool({ name: 'read_file', arguments: { file_path: '../outside_root.txt' } });
check('path traversal 被拒（isError=true）', travRes.isError === true);

const noReadEdit = await client.callTool({ name: 'edit_file', arguments: { file_path: rel, old_string: 'data', new_string: 'X' } });
check('read-before-edit 未讀取被拒（isError=true）', noReadEdit.isError === true);

// ---- 9. extension tools（端到端）----
const cmdRes = await client.callTool({ name: 'run_command', arguments: { command: 'echo sys-ok' } });
check('run_command：exitCode=0 且輸出含 sys-ok', cmdRes.structuredContent?.exitCode === 0 && /sys-ok/.test(cmdRes.structuredContent?.stdout ?? ''));

const cmdCwdRes = await client.callTool({ name: 'run_command', arguments: { command: 'pwd', cwd: '../outside' } });
check('run_command：cwd 越界被拒（isError=true）', cmdCwdRes.isError === true);

const srv = http.createServer((_req, res) => { res.writeHead(200, { 'Content-Type': 'text/plain' }); res.end('sys-web-ok'); });
await new Promise((resolve) => srv.listen(0, '127.0.0.1', resolve));
const { port } = srv.address();
const fetchRes = await client.callTool({ name: 'web_fetch', arguments: { url: `http://127.0.0.1:${port}/` } });
check('web_fetch：status=200 且內容正確', fetchRes.structuredContent?.results?.[0]?.status === 200 && /sys-web-ok/.test(fetchRes.structuredContent?.results?.[0]?.text ?? ''));
srv.close();

const badFetch = await client.callTool({ name: 'web_fetch', arguments: { url: 'file:///etc/passwd' } });
check('web_fetch：非 http/https 被拒（isError=true）', badFetch.isError === true);

await client.close();
rmSync(tmpRoot, { recursive: true, force: true });

console.log(`\n✅ 系統測試通過 ${passed} cases`);
process.exit(0);
