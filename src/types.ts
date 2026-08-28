/**
 * types.ts — 工具回傳 shape 與共用型別
 *
 * MCP tool result shape（SDK v2）：
 *   { content: [{ type:'text', text }], structuredContent?, isError?, title? }
 */

/** 成功結果 */
export function ok(text: string, title?: string) {
  return { content: [{ type: 'text' as const, text }], title };
}

/** 失敗結果（isError:true，host 會顯示為錯誤） */
export function fail(text: string, title?: string) {
  return { content: [{ type: 'text' as const, text }], isError: true, title };
}

/** 帶 structuredContent 的結果（供 list_dir / file_info 等結構化輸出） */
export function structured<T>(text: string, data: T, title?: string) {
  return {
    content: [{ type: 'text' as const, text }],
    structuredContent: data,
    title,
  };
}
