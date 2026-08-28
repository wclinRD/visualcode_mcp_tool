import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const serverPath = path.join(__dirname, 'dist', 'index.js');

const transport = new StdioClientTransport({
  command: 'node',
  args: [serverPath],
  cwd: __dirname,
});

const client = new Client({ name: 'test-client', version: '1.0.0' });
await client.connect(transport);

// 1. listTools
const tools = await client.listTools();
console.log('=== tools/list ===');
console.log('工具數量:', tools.tools.length);
console.log('工具名稱:', tools.tools.map((t) => t.name).join(', '));

// 2. 測試 read_file（先建立測試檔）
const testFile = path.join(__dirname, '_test_tmp.txt');
const { writeFileSync } = await import('node:fs');
writeFileSync(testFile, 'line1\nline2\nline3\n', 'utf8');

// 3. read_file
const readRes = await client.callTool({ name: 'read_file', arguments: { file_path: '_test_tmp.txt' } });
console.log('\n=== read_file ===');
console.log(JSON.stringify(readRes.content));

// 4. edit_file（read-before-edit 應通過，因為已 read）
const editRes = await client.callTool({ name: 'edit_file', arguments: { file_path: '_test_tmp.txt', old_string: 'line2', new_string: 'LINE2' } });
console.log('\n=== edit_file ===');
console.log(JSON.stringify(editRes.content));

// 5. 驗證 edit 結果
const readRes2 = await client.callTool({ name: 'read_file', arguments: { file_path: '_test_tmp.txt' } });
console.log('\n=== read_file (after edit) ===');
console.log(JSON.stringify(readRes2.content));

// 6. file_info
const infoRes = await client.callTool({ name: 'file_info', arguments: { path: '_test_tmp.txt' } });
console.log('\n=== file_info ===');
console.log(JSON.stringify(infoRes.structuredContent));

// 7. list_dir
const listRes = await client.callTool({ name: 'list_dir', arguments: {} });
console.log('\n=== list_dir ===');
console.log(JSON.stringify(listRes.structuredContent?.entries?.slice(0, 5)));

// 8. grep_file
const grepRes = await client.callTool({ name: 'grep_file', arguments: { pattern: 'LINE2', include: '_test_tmp.txt' } });
console.log('\n=== grep_file ===');
console.log(JSON.stringify(grepRes.structuredContent));

// 9. path traversal 測試（應被拒絕）
const travRes = await client.callTool({ name: 'read_file', arguments: { file_path: '../secret.txt' } });
console.log('\n=== path traversal (應被拒) ===');
console.log(JSON.stringify(travRes.content), 'isError:', travRes.isError);

// 10. read-before-edit 測試（未 read 直接 edit 應被拒）
const { writeFileSync: w2 } = await import('node:fs');
w2(path.join(__dirname, '_test_tmp2.txt'), 'hello\n', 'utf8');
const noReadEdit = await client.callTool({ name: 'edit_file', arguments: { file_path: '_test_tmp2.txt', old_string: 'hello', new_string: 'world' } });
console.log('\n=== read-before-edit (未 read 應被拒) ===');
console.log(JSON.stringify(noReadEdit.content), 'isError:', noReadEdit.isError);

// 11. delete（清理）
const delRes = await client.callTool({ name: 'delete', arguments: { path: '_test_tmp.txt' } });
console.log('\n=== delete ===');
console.log(JSON.stringify(delRes.content));
const delRes2 = await client.callTool({ name: 'delete', arguments: { path: '_test_tmp2.txt' } });
console.log(JSON.stringify(delRes2.content));

await client.close();
console.log('\n✅ 測試完成');
