/**
 * extension.ts — run_command (terminal), web_fetch, web_search
 *
 * 非檔案類 extension 工具（對應 todo.md Stage 3）。
 * 安全：cwd 限制在 ROOT 內、timeout 上限、輸出大小上限、僅 http/https。
 */

import { exec } from 'node:child_process';
import { promisify } from 'node:util';
import { z } from 'zod';
import { resolveWithinRoot, traversalError } from '../security.js';
import { fail, structured } from '../types.js';

const execAsync = promisify(exec);

// ---------------------------------------------------------------------------
// Exa API（web_search / web_fetch 的優先引擎）
// Dual-mode：有 EXA_API_KEY → REST API；無 key → Exa MCP free tier（rate-limited）
// 兩者皆失敗時自動 fallback 到 DuckDuckGo / raw fetch
// ---------------------------------------------------------------------------

export interface SearchResult {
  title: string;
  url: string;
  snippet: string;
  publishedDate?: string;
  highlights?: string[];
}

export interface ExaSearchOptions {
  query: string;
  maxResults: number;
  maxChars?: number;
  searchType?: string; // auto | neural | keyword | deep | code
  category?: string;
  includeDomains?: string[];
  excludeDomains?: string[];
  startDate?: string;
  endDate?: string;
  highlights?: boolean;
}

// Exa MCP free tier（無需 API key，rate-limited）
const EXA_MCP_BASE = 'https://mcp.exa.ai/mcp?tools=web_search_exa,get_code_context_exa,web_fetch_exa';
const EXA_MCP_TOOLS = { search: 'web_search_exa', crawl: 'web_fetch_exa' };

// 並發控制：同時最多 2 個 MCP 請求，避免 429
let _inflight = 0;
const MAX_INFLIGHT = 2;
function waitForSlot(): Promise<void> {
  if (_inflight < MAX_INFLIGHT) { _inflight++; return Promise.resolve(); }
  return new Promise((resolve) => {
    const check = () => {
      if (_inflight < MAX_INFLIGHT) { _inflight++; resolve(); } else { setTimeout(check, 200); }
    };
    check();
  });
}
function releaseSlot() { _inflight = Math.max(0, _inflight - 1); }

/** Parse SSE (Server-Sent Events) response */
function parseSseResponse(text: string): any[] {
  const lines = text.split('\n');
  const events: any[] = [];
  let currentData = '';
  for (const line of lines) {
    if (line.startsWith('data: ')) {
      currentData += line.slice(6);
    } else if (line === '' && currentData) {
      try { events.push(JSON.parse(currentData)); } catch { /* skip */ }
      currentData = '';
    }
  }
  if (currentData) { try { events.push(JSON.parse(currentData)); } catch { /* skip */ } }
  return events;
}

/** Exa MCP free tier 呼叫（JSON-RPC，無需 API key；失敗回 ''） */
async function exaMcpCall(tool: string, args: Record<string, unknown>): Promise<string> {
  await waitForSlot();
  try {
    const resp = await fetch(EXA_MCP_BASE, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Accept': 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id: '1', method: 'tools/call', params: { name: tool, arguments: args } }),
      signal: AbortSignal.timeout(20_000),
    });
    if (!resp.ok) return '';
    const contentType = resp.headers.get('content-type') || '';
    const rawText = await resp.text();
    let data: any;
    if (contentType.includes('text/event-stream')) {
      const events = parseSseResponse(rawText);
      data = events.find((e) => e.id === '1') || events[0] || {};
    } else {
      try { data = JSON.parse(rawText); } catch { return ''; }
    }
    if (data.error) return '';
    const result = data.result || {};
    return (result.content || [])
      .filter((c: any) => c.type === 'text')
      .map((c: any) => c.text)
      .join('\n');
  } catch {
    return '';
  } finally {
    releaseSlot();
  }
}

/** Exa search：完整參數（有 key → REST；無 key → MCP free tier；失敗回 null） */
export async function exaSearch(opts: ExaSearchOptions): Promise<SearchResult[] | null> {
  const key = process.env.EXA_API_KEY ?? '';
  const numResults = Math.min(opts.maxResults, 100);
  const maxChars = opts.maxChars ?? 500;
  const isCode = opts.searchType === 'code';
  try {
    if (key) {
      // Mode 1: REST API（完整參數）
      const body: Record<string, unknown> = { query: opts.query, numResults };
      if (isCode) {
        body.type = 'code';
        body.code = { maxCharacters: maxChars };
      } else {
        if (opts.searchType && opts.searchType !== 'auto') body.type = opts.searchType;
        if (opts.category) body.category = opts.category;
        if (opts.includeDomains?.length) body.includeDomains = opts.includeDomains;
        if (opts.excludeDomains?.length) body.excludeDomains = opts.excludeDomains;
        if (opts.startDate) body.startPublishedDate = opts.startDate;
        if (opts.endDate) body.endPublishedDate = opts.endDate;
        body.contents = {
          text: { maxCharacters: maxChars },
          ...(opts.highlights
            ? { highlights: { numSentences: 2, highlightsPerUrl: 1, query: opts.query } }
            : {}),
        };
      }
      const res = await fetch('https://api.exa.ai/search', {
        method: 'POST',
        headers: { 'x-api-key': key, 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(20_000),
      });
      if (!res.ok) return null;
      const data = (await res.json()) as {
        results?: Array<{ title?: string; url?: string; text?: string; publishedDate?: string; highlights?: string[] }>;
      };
      return (data.results ?? [])
        .filter((r) => r.url && r.title)
        .map((r) => ({
          title: r.title!,
          url: r.url!,
          snippet: (r.text ?? '').slice(0, maxChars),
          publishedDate: r.publishedDate,
          highlights: r.highlights,
        }));
    }
    // Mode 2: MCP free tier（無 key；僅支援 query + numResults）
    const tool = isCode ? 'get_code_context_exa' : EXA_MCP_TOOLS.search;
    const text = await exaMcpCall(tool, { query: opts.query, numResults });
    if (!text) return null;
    // MCP free tier 回傳純文字（Title:/URL:/Published:/Highlights:，--- 分隔）
    const parsed = parseMcpTextResults(text);
    if (parsed.length > 0) return parsed;
    // 舊格式 fallback：JSON
    try {
      const data = JSON.parse(text) as {
        results?: Array<{ title?: string; url?: string; text?: string; highlight?: string; publishedDate?: string }>;
      };
      return (data.results ?? [])
        .filter((r) => r.url && r.title)
        .map((r) => ({
          title: r.title!,
          url: r.url!,
          snippet: (r.text ?? r.highlight ?? '').slice(0, maxChars),
          publishedDate: r.publishedDate,
        }));
    } catch {
      return null;
    }
  } catch {
    return null;
  }
}

/**
 * 解析 Exa MCP free tier 純文字搜尋結果。
 * 格式：每筆結果含 Title:/URL:/Published:/Author:/Highlights: 行，結果以 `---` 分隔。
 */
export function parseMcpTextResults(text: string): SearchResult[] {
  const results: SearchResult[] = [];
  const blocks = text.split(/\n---\n/);
  for (const block of blocks) {
    const title = block.match(/^Title:\s*(.+)$/m)?.[1]?.trim();
    const url = block.match(/^URL:\s*(.+)$/m)?.[1]?.trim();
    if (!title || !url) continue;
    const published = block.match(/^Published:\s*(.+)$/m)?.[1]?.trim();
    const hlMatch = block.match(/^(?:Code\/)?Highlights:\s*\n([\s\S]*)$/m);
    const snippet = (hlMatch?.[1] ?? '').trim().slice(0, 500);
    results.push({
      title,
      url,
      snippet,
      publishedDate: published && published !== 'N/A' ? published : undefined,
    });
  }
  return results;
}

/** 解析 Exa MCP free tier 抓取純文字（移除開頭的 `# Title\nURL: <url>\n\n` header；格式不符回 '' 觸發 fallback） */
export function parseMcpFetchText(text: string): string {
  const m = text.match(/^# .*\nURL: .*\n\n([\s\S]*)$/);
  if (!m) return ''; // 非純文字格式（JSON / 錯誤訊息）→ 讓呼叫端走 JSON fallback / raw fetch
  const content = m[1].trim();
  if (!content || /^Error fetching/i.test(content)) return '';
  return content;
}

export interface ExaFetchOptions {
  urls: string[];
  maxChars: number;
  render?: boolean; // livecrawl: 'always'（JS 渲染）
  includeHtml?: boolean; // 回傳原始 HTML（供 markdown 轉換）
}

export interface ExaFetchResult {
  url: string;
  title?: string;
  text: string;
}

/** Exa contents：抓取多頁 clean text（有 key → REST；無 key → MCP free tier；失敗回 null） */
export async function exaFetch(opts: ExaFetchOptions): Promise<ExaFetchResult[] | null> {
  const key = process.env.EXA_API_KEY ?? '';
  const { urls, maxChars, render, includeHtml } = opts;
  try {
    if (key) {
      // Mode 1: REST contents
      const body: Record<string, unknown> = {
        urls,
        text: { maxCharacters: maxChars, ...(includeHtml ? { includeHtml: true } : {}) },
      };
      if (render) body.livecrawl = 'always';
      const res = await fetch('https://api.exa.ai/contents', {
        method: 'POST',
        headers: { 'x-api-key': key, 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(20_000),
      });
      if (!res.ok) return null;
      const data = (await res.json()) as {
        results?: Array<{ url?: string; title?: string; text?: string }>;
      };
      const results = (data.results ?? [])
        .filter((r) => r.text)
        .map((r) => ({
          url: r.url ?? '',
          title: r.title,
          text: (r.text ?? '').slice(0, maxChars),
        }));
      return results.length > 0 ? results : null;
    }
    // Mode 2: MCP free tier（無 key）
    const text = await exaMcpCall(EXA_MCP_TOOLS.crawl, {
      urls,
      maxCharacters: maxChars,
      ...(render ? { livecrawl: 'always' } : {}),
    });
    if (!text) return null;
    // MCP free tier 回傳純文字（`# Title\nURL: <url>\n\n<content>`，多頁以 --- 分隔）
    const results = parseMcpFetchResults(text, maxChars);
    if (results.length > 0) return results;
    // 舊格式 fallback：JSON
    try {
      const data = JSON.parse(text) as {
        results?: Array<{ url?: string; title?: string; text?: string }>;
      };
      const results = (data.results ?? [])
        .filter((r) => r.text)
        .map((r) => ({ url: r.url ?? '', title: r.title, text: (r.text ?? '').slice(0, maxChars) }));
      return results.length > 0 ? results : null;
    } catch {
      return null;
    }
  } catch {
    return null;
  }
}

/** 解析 Exa MCP free tier 多頁抓取純文字（`# Title\nURL: <url>\n\n<content>`，頁間以 --- 分隔） */
export function parseMcpFetchResults(text: string, maxChars: number): ExaFetchResult[] {
  const results: ExaFetchResult[] = [];
  const blocks = text.split(/\n---\n/);
  for (const block of blocks) {
    const m = block.match(/^\s*# (.*)\nURL: (.*)\n\n([\s\S]*)$/);
    if (!m) continue;
    const title = m[1].trim();
    const url = m[2].trim();
    const content = m[3].trim();
    if (!url || !content || /^Error fetching/i.test(content)) continue;
    results.push({ url, title: title || undefined, text: content.slice(0, maxChars) });
  }
  return results;
}
/** run_command：執行 shell 指令（cwd 限制在 ROOT 內） */
export const runCommandSchema = z.object({
  command: z.string().min(1).describe('要執行的 shell 指令'),
  cwd: z.string().optional().describe('工作目錄（預設根目錄，必須在 ROOT 內）'),
  timeout_ms: z
    .number()
    .int()
    .positive()
    .max(120_000)
    .optional()
    .describe('逾時毫秒（預設 30000，上限 120000）'),
  env: z.record(z.string(), z.string()).optional().describe('額外環境變數'),
});

export async function runCommandHandler(args: z.infer<typeof runCommandSchema>) {
  const cwd = args.cwd ?? '.';
  const resolvedCwd = resolveWithinRoot(cwd);
  if (!resolvedCwd) return fail(traversalError(cwd));

  const timeoutMs = args.timeout_ms ?? 30_000;
  const execOpts = {
    cwd: resolvedCwd,
    timeout: timeoutMs,
    maxBuffer: 1024 * 1024, // 1MB 輸出上限
    env: { ...process.env, ...(args.env ?? {}) },
    windowsHide: true,
  };

  try {
    const { stdout, stderr } = await execAsync(args.command, execOpts);
    const text = [`$ ${args.command}`, stdout ? `\n${stdout}` : '', stderr ? `\n[stderr]\n${stderr}` : '', '\n(exit 0)'].join('');
    return structured(
      text,
      { command: args.command, cwd: resolvedCwd, stdout, stderr, exitCode: 0, timedOut: false },
      `run_command: ${args.command.slice(0, 40)}`
    );
  } catch (e) {
    const err = e as NodeJS.ErrnoException & { stdout?: string; stderr?: string; killed?: boolean; signal?: string };
    const timedOut = err.killed === true || err.signal === 'SIGTERM';
    const stdout = err.stdout ?? '';
    const stderr = err.stderr ?? '';
    const exitCode = timedOut ? null : typeof err.code === 'number' ? err.code : 1;
    const text = [
      `$ ${args.command}`,
      stdout ? `\n${stdout}` : '',
      stderr ? `\n[stderr]\n${stderr}` : '',
      timedOut ? '\n(逾時被終止)' : `\n(exit ${exitCode})`,
    ].join('');
    return structured(
      text,
      { command: args.command, cwd: resolvedCwd, stdout, stderr, exitCode, timedOut },
      `run_command: ${args.command.slice(0, 40)}`
    );
  }
}

// ---------------------------------------------------------------------------
// web_fetch（完整 exa_crawl 功能）
// ---------------------------------------------------------------------------

/** Caveman 壓縮等級 */
export type CompressLevel = 'none' | 'light' | 'semantic' | 'aggressive' | 'ultra';

/** web_fetch：完整 exa_crawl 功能（多 URL、clean/markdown/chunk/render、headers/cookie/retry、compress） */
export const webFetchSchema = z.object({
  url: z.string().optional().describe('單一 URL（與 urls 二選一；僅 http/https）'),
  urls: z.array(z.string()).optional().describe('多個 URL（與 url 二選一；僅 http/https）'),
  max_chars: z.number().int().positive().max(100_000).optional().describe('每個 URL 回傳內容上限字元數（預設 8000；extended:true 時上限 30000）'),
  clean: z.boolean().optional().describe('文章萃取：移除導覽/廣告/footer，保留正文（Exa 預設即 clean；raw fetch 時剝離 HTML 標籤）'),
  markdown: z.boolean().optional().describe('轉換為 Markdown（raw fetch 時做 HTML→Markdown 轉換）'),
  chunk: z.boolean().optional().describe('依標題切分為多段（配合 max_chunk_size）'),
  max_chunk_size: z.number().int().positive().optional().describe('每段上限字元數（chunk:true 時，預設 2000）'),
  render: z.boolean().optional().describe('JS 渲染（Exa livecrawl:always；raw fetch 無法渲染 JS，僅 Exa 有效）'),
  extended: z.boolean().optional().describe('長文模式：max_chars 上限提升至 30000'),
  format: z.enum(['text', 'json']).optional().describe('輸出格式：text=可讀（預設）、json=結構化 JSON'),
  headers: z.record(z.string(), z.string()).optional().describe('自訂 HTTP headers（raw fetch 用）'),
  cookie: z.string().optional().describe('Cookie 字串（raw fetch 用，例如 "session=abc; token=xyz"）'),
  referer: z.string().optional().describe('Referer header（raw fetch 用，繞過 hotlink 保護）'),
  user_agent: z.string().optional().describe('自訂 User-Agent（raw fetch 用）'),
  retry: z.number().int().min(0).max(10).optional().describe('429/5xx 重試次數（raw fetch 用，預設 0）'),
  retry_delay: z.number().int().positive().optional().describe('重試間隔毫秒（raw fetch 用，預設 1000，指數退避）'),
  timeout_ms: z.number().int().positive().max(120_000).optional().describe('傳輸逾時毫秒（raw fetch 用，預設 15000）'),
  connect_timeout_ms: z.number().int().positive().optional().describe('連線逾時毫秒（raw fetch 用，預設 5000）'),
  follow_redirects: z.boolean().optional().describe('是否跟隨轉址（raw fetch 用，預設 true）'),
  max_redirects: z.number().int().min(0).max(20).optional().describe('最大轉址跳數（raw fetch 用，預設 10）'),
  method: z.string().optional().describe('HTTP method（raw fetch 用，預設 GET）'),
  body: z.string().optional().describe('請求 body（raw fetch 用，POST/PUT 等）'),
  auth: z.string().optional().describe('Basic auth "user:pass"（raw fetch 用，自動轉 Authorization header）'),
  headers_only: z.boolean().optional().describe('僅取回應 headers（raw fetch 用，HEAD 請求）'),
  compress: z.enum(['none', 'light', 'semantic', 'aggressive', 'ultra']).optional().describe('Caveman 文字壓縮：none=不壓縮（預設）、light=去 stop words、semantic=去 filler、aggressive=詞形簡化、ultra=縮寫+箭頭'),
});

/** 驗證並正規化 URL 清單（僅 http/https）；回傳 null 表示全部無效 */
export function normalizeUrls(url?: string, urls?: string[]): string[] | null {
  const list = urls && urls.length > 0 ? urls : url ? [url] : [];
  if (list.length === 0) return null;
  const out: string[] = [];
  for (const raw of list) {
    let u: URL;
    try {
      u = new URL(raw);
    } catch {
      continue;
    }
    if (u.protocol !== 'http:' && u.protocol !== 'https:') continue;
    out.push(u.href);
  }
  return out.length > 0 ? out : null;
}

/** 剝離 HTML 標籤（raw fetch 的 clean 用） */
export function stripHtml(html: string): string {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<head[\s\S]*?<\/head>/gi, ' ')
    .replace(/<nav[\s\S]*?<\/nav>/gi, ' ')
    .replace(/<footer[\s\S]*?<\/footer>/gi, ' ')
    .replace(/<header[\s\S]*?<\/header>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** 簡易 HTML→Markdown 轉換（raw fetch 的 markdown 用） */
export function htmlToMarkdown(html: string): string {
  let s = html
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<style[\s\S]*?<\/style>/gi, '')
    .replace(/<head[\s\S]*?<\/head>/gi, '');
  // 標題
  s = s.replace(/<h1[^>]*>([\s\S]*?)<\/h1>/gi, (_, c) => `\n# ${innerText(c)}\n`);
  s = s.replace(/<h2[^>]*>([\s\S]*?)<\/h2>/gi, (_, c) => `\n## ${innerText(c)}\n`);
  s = s.replace(/<h3[^>]*>([\s\S]*?)<\/h3>/gi, (_, c) => `\n### ${innerText(c)}\n`);
  s = s.replace(/<h4[^>]*>([\s\S]*?)<\/h4>/gi, (_, c) => `\n#### ${innerText(c)}\n`);
  // 連結
  s = s.replace(/<a[^>]*href=["']([^"']*)["'][^>]*>([\s\S]*?)<\/a>/gi, (_, href, txt) => `[${innerText(txt)}](${href})`);
  // 粗體 / 斜體
  s = s.replace(/<strong[^>]*>([\s\S]*?)<\/strong>/gi, (_, c) => `**${innerText(c)}**`);
  s = s.replace(/<b[^>]*>([\s\S]*?)<\/b>/gi, (_, c) => `**${innerText(c)}**`);
  s = s.replace(/<em[^>]*>([\s\S]*?)<\/em>/gi, (_, c) => `*${innerText(c)}*`);
  s = s.replace(/<i[^>]*>([\s\S]*?)<\/i>/gi, (_, c) => `*${innerText(c)}*`);
  // 程式碼
  s = s.replace(/<code[^>]*>([\s\S]*?)<\/code>/gi, (_, c) => `\`${innerText(c)}\``);
  s = s.replace(/<pre[^>]*>([\s\S]*?)<\/pre>/gi, (_, c) => `\n\`\`\`\n${innerText(c)}\n\`\`\`\n`);
  // 列表
  s = s.replace(/<li[^>]*>([\s\S]*?)<\/li>/gi, (_, c) => `- ${innerText(c)}\n`);
  // 段落 / 換行
  s = s.replace(/<p[^>]*>([\s\S]*?)<\/p>/gi, (_, c) => `\n${innerText(c)}\n`);
  s = s.replace(/<br\s*\/?>/gi, '\n');
  s = s.replace(/<hr\s*\/?>/gi, '\n---\n');
  // 剩餘標籤
  s = s.replace(/<[^>]+>/g, '');
  s = s.replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'");
  s = s.replace(/\n{3,}/g, '\n\n').trim();
  return s;
}

function innerText(html: string): string {
  return html.replace(/<[^>]+>/g, '').trim();
}

/** 依標題（# / ## / ###）切分長文為多段 */
export function chunkByHeading(text: string, maxChunkSize: number): string[] {
  const parts = text.split(/\n(?=#{1,4} )/);
  const chunks: string[] = [];
  let current = '';
  for (const part of parts) {
    if (current && (current + '\n' + part).length > maxChunkSize) {
      chunks.push(current.trim());
      current = part;
    } else {
      current = current ? current + '\n' + part : part;
    }
  }
  if (current.trim()) chunks.push(current.trim());
  // 若單段仍過長，硬切
  const out: string[] = [];
  for (const c of chunks) {
    if (c.length <= maxChunkSize) { out.push(c); continue; }
    for (let i = 0; i < c.length; i += maxChunkSize) {
      out.push(c.slice(i, i + maxChunkSize));
    }
  }
  return out;
}

/** Caveman 文字壓縮（依等級） */
export function cavemanCompress(text: string, level: CompressLevel): string {
  if (level === 'none') return text;
  let s = text;
  if (level === 'light' || level === 'semantic' || level === 'aggressive' || level === 'ultra') {
    // 去 stop words（light 起）
    s = s.replace(/\b(the|a|an|and|or|but|of|to|in|on|for|with|by|at|from|is|are|was|were|be|been|being|it|its|this|that|these|those|as|into|than|then|so|such|can|could|will|would|shall|should|may|might|must|do|does|did|have|has|had|not|no|yes|very|just|also|too|about|over|under|between|through|during|before|after|above|below|again|further|once|here|there|when|where|why|how|all|any|both|each|few|more|most|other|some|such|only|own|same|which|who|whom|what|whose)\b/gi, ' ');
  }
  if (level === 'semantic' || level === 'aggressive' || level === 'ultra') {
    // 去 filler phrases
    s = s.replace(/\b(in order to|due to the fact that|at the end of the day|as a matter of fact|for all intents and purposes|in the event that|it is important to note that|needless to say|it goes without saying)\b/gi, ' ');
  }
  if (level === 'aggressive' || level === 'ultra') {
    // 詞形簡化：ing→、tion→、ment→（粗略）
    s = s.replace(/\b(\w{4,})ing\b/g, '$1');
    s = s.replace(/\b(\w{4,})tion\b/g, '$1');
    s = s.replace(/\b(\w{4,})ment\b/g, '$1');
  }
  if (level === 'ultra') {
    // 縮寫 + 箭頭
    s = s.replace(/\b(and)\b/gi, '&').replace(/\b(with)\b/gi, 'w/').replace(/\b(without)\b/gi, 'w/o').replace(/\b(because)\b/gi, 'b/c').replace(/\b(approximately)\b/gi, '~').replace(/\b(versus)\b/gi, 'vs').replace(/\b(leads to|results in|produces)\b/gi, '→');
  }
  return s.replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim();
}

/** raw fetch：完整參數（headers/cookie/referer/UA/method/body/auth/redirects/retry/timeout） */
export async function rawFetch(
  url: string,
  opts: {
    maxChars: number;
    headers?: Record<string, string>;
    cookie?: string;
    referer?: string;
    userAgent?: string;
    retry?: number;
    retryDelay?: number;
    timeoutMs?: number;
    connectTimeoutMs?: number;
    followRedirects?: boolean;
    maxRedirects?: number;
    method?: string;
    body?: string;
    auth?: string;
    headersOnly?: boolean;
  }
): Promise<{ url: string; status: number; contentType: string; text: string; truncated: boolean; headers: Record<string, string> }> {
  const maxChars = opts.maxChars;
  const retries = opts.retry ?? 0;
  const retryDelay = opts.retryDelay ?? 1000;
  const timeoutMs = opts.timeoutMs ?? 15_000;
  const followRedirects = opts.followRedirects ?? true;
  const method = (opts.method ?? (opts.headersOnly ? 'HEAD' : 'GET')).toUpperCase();

  const headers: Record<string, string> = { ...(opts.headers ?? {}) };
  if (opts.cookie) headers['Cookie'] = opts.cookie;
  if (opts.referer) headers['Referer'] = opts.referer;
  if (opts.userAgent) headers['User-Agent'] = opts.userAgent;
  if (opts.auth) headers['Authorization'] = 'Basic ' + Buffer.from(opts.auth).toString('base64');

  let lastErr: Error | null = null;
  for (let attempt = 0; attempt <= retries; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetch(url, {
        method,
        headers,
        body: opts.body,
        signal: controller.signal,
        redirect: followRedirects ? 'follow' : 'manual',
      });
      // 429 / 5xx → 重試
      if ((res.status === 429 || res.status >= 500) && attempt < retries) {
        const delay = retryDelay * Math.pow(2, attempt);
        await new Promise((r) => setTimeout(r, delay));
        continue;
      }
      const contentType = res.headers.get('content-type') ?? '';
      const headersObj: Record<string, string> = {};
      res.headers.forEach((v, k) => { headersObj[k] = v; });
      if (opts.headersOnly) {
        return { url: res.url || url, status: res.status, contentType, text: '', truncated: false, headers: headersObj };
      }
      const buf = await res.arrayBuffer();
      const text = new TextDecoder('utf-8', { fatal: false }).decode(buf).slice(0, maxChars);
      return {
        url: res.url || url,
        status: res.status,
        contentType,
        text,
        truncated: buf.byteLength > maxChars,
        headers: headersObj,
      };
    } catch (e) {
      lastErr = e as Error;
      if (attempt < retries) {
        const delay = retryDelay * Math.pow(2, attempt);
        await new Promise((r) => setTimeout(r, delay));
        continue;
      }
      throw lastErr;
    } finally {
      clearTimeout(timer);
    }
  }
  throw lastErr ?? new Error('fetch failed');
}

/** 依 compress 等級壓縮文字（none 原樣回傳） */
export function applyCompress(text: string, level: CompressLevel | undefined): string {
  return level && level !== 'none' ? cavemanCompress(text, level) : text;
}

/** 格式化單一抓取結果為可讀文字 */
export function formatFetchResult(
  r: { url: string; title?: string; status: number; contentType: string; text: string; truncated: boolean; source: string },
  maxChars: number
): string {
  const lines = [`URL: ${r.url}`, `Status: ${r.status}`, `Source: ${r.source}`];
  if (r.title) lines.push(`Title: ${r.title}`);
  if (r.contentType) lines.push(`Content-Type: ${r.contentType}`);
  if (r.truncated) lines.push(`(已截斷至 ${maxChars} 字元)`);
  lines.push('');
  lines.push(r.text);
  return lines.join('\n');
}

export async function webFetchHandler(args: z.infer<typeof webFetchSchema>) {
  const urls = normalizeUrls(args.url, args.urls);
  if (!urls) return fail('請提供 url 或 urls（僅 http/https）');

  const extended = args.extended ?? false;
  const maxChars = Math.min(args.max_chars ?? (extended ? 30_000 : 8000), extended ? 30_000 : 100_000);
  const format = args.format ?? 'text';
  const compress = args.compress ?? 'none';
  const chunkSize = args.max_chunk_size ?? 2000;

  // 依 chunk 設定切分結果（回傳含 chunks 陣列的結果物件）
  const finalize = (r: { url: string; title?: string; status: number; contentType: string; text: string; truncated: boolean; source: string }) => {
    const chunks = args.chunk ? chunkByHeading(r.text, chunkSize) : undefined;
    return { ...r, chunks };
  };

  // 優先 Exa contents（clean text、支援 JS 渲染、多 URL）；無 key / 失敗自動 fallback raw fetch
  const exa = await exaFetch({ urls, maxChars, render: args.render, includeHtml: args.markdown });
  if (exa) {
    const results = exa.map((r) => {
      let text = r.text;
      if (args.markdown) text = htmlToMarkdown(text);
      text = applyCompress(text, compress);
      return finalize({
        url: r.url,
        title: r.title,
        status: 200,
        contentType: 'text/plain',
        text,
        truncated: false,
        source: 'exa',
      });
    });
    if (format === 'json') {
      return structured(JSON.stringify({ results }, null, 2), { results }, `web_fetch: ${urls.length} URL`);
    }
    const text = results.map((r) => formatFetchResult(r, maxChars)).join('\n\n---\n\n');
    return structured(text, { results }, `web_fetch: ${urls.length} URL`);
  }

  // raw fetch fallback（逐 URL 抓取）
  const rawResults: Array<{ url: string; status: number; contentType: string; text: string; truncated: boolean; source: string }> = [];
  const errors: string[] = [];
  for (const u of urls) {
    try {
      const res = await rawFetch(u, {
        maxChars,
        headers: args.headers,
        cookie: args.cookie,
        referer: args.referer,
        userAgent: args.user_agent,
        retry: args.retry,
        retryDelay: args.retry_delay,
        timeoutMs: args.timeout_ms,
        connectTimeoutMs: args.connect_timeout_ms,
        followRedirects: args.follow_redirects,
        maxRedirects: args.max_redirects,
        method: args.method,
        body: args.body,
        auth: args.auth,
        headersOnly: args.headers_only,
      });
      let text = res.text;
      const ct = res.contentType.toLowerCase();
      const isHtml = ct.includes('html');
      if (args.markdown && isHtml) text = htmlToMarkdown(text);
      else if (args.clean && isHtml) text = stripHtml(text);
      text = applyCompress(text, compress);
      rawResults.push(finalize({ url: res.url, status: res.status, contentType: res.contentType, text, truncated: res.truncated, source: 'raw' }));
    } catch (e) {
      const msg = (e as Error).name === 'AbortError' ? '逾時' : (e as Error).message;
      errors.push(`${u}: ${msg}`);
    }
  }
  if (rawResults.length === 0) {
    return fail(`抓取失敗：${errors.join('; ') || '所有 URL 皆失敗'}`);
  }
  if (format === 'json') {
    return structured(JSON.stringify({ results: rawResults, errors }, null, 2), { results: rawResults, errors }, `web_fetch: ${urls.length} URL`);
  }
  const text = rawResults.map((r) => formatFetchResult(r, maxChars)).join('\n\n---\n\n');
  const errNote = errors.length ? `\n\n[部分失敗]\n${errors.join('\n')}` : '';
  return structured(text + errNote, { results: rawResults, errors }, `web_fetch: ${urls.length} URL`);
}

// ---------------------------------------------------------------------------
// web_search（DuckDuckGo，免費免 API key）
// ---------------------------------------------------------------------------

/** web_search：完整 Exa 語意搜尋（優先）或 DuckDuckGo（fallback）搜尋 */
export const webSearchSchema = z.object({
  query: z.string().min(1).describe('搜尋關鍵字（語意描述理想頁面，例如「blog post comparing React and Vue performance」而非「React vs Vue」）'),
  max_results: z.number().int().positive().max(100).optional().describe('最大結果數（預設 5，上限 100）'),
  max_chars: z.number().int().positive().max(10_000).optional().describe('每個結果的內容上限字元數（預設 500）'),
  search_type: z.enum(['auto', 'neural', 'keyword', 'deep', 'code']).optional().describe('搜尋類型：auto=自動（預設）、neural=語意、keyword=關鍵字、deep=深度多查詢、code=程式碼搜尋'),
  category: z.enum(['company', 'people', 'research paper', 'news', 'personal site', 'financial report', 'pdf', 'github']).optional().describe('結果類別過濾（例如 research paper、news、github）'),
  include_domains: z.array(z.string()).optional().describe('僅包含這些網域（例如 ["arxiv.org"]）'),
  exclude_domains: z.array(z.string()).optional().describe('排除這些網域'),
  start_date: z.string().optional().describe('發布日期起（ISO 8601，例如 2024-01-01）'),
  end_date: z.string().optional().describe('發布日期迄（ISO 8601）'),
  highlights: z.boolean().optional().describe('啟用 highlights 重點句摘要（每個結果回傳 1-2 句）'),
  format: z.enum(['text', 'json']).optional().describe('輸出格式：text=可讀列表（預設）、json=結構化 JSON'),
});

/** 解析 DuckDuckGo HTML 搜尋結果（獨立函式，供單元測試直接測試） */
export function parseDdgHtml(html: string): SearchResult[] {
  const results: SearchResult[] = [];
  const blockRe =
    /<a[^>]*class="result__a"[^>]*href="([^"]+)"[^>]*>(.*?)<\/a>[\s\S]*?<a[^>]*class="result__snippet"[^>]*>(.*?)<\/a>/g;
  let m: RegExpExecArray | null;
  while ((m = blockRe.exec(html)) !== null && results.length < 10) {
    const url = decodeDdgUrl(m[1]);
    const title = stripTags(m[2]);
    const snippet = stripTags(m[3]);
    if (url && title) results.push({ title, url, snippet });
  }
  return results;
}

function stripTags(s: string): string {
  return s
    .replace(/<[^>]+>/g, '')
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#x27;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .trim();
}

/** DuckDuckGo 以 //duckduckgo.com/l/?uddg=<encoded> 轉址，解出真實 URL */
function decodeDdgUrl(href: string): string {
  try {
    const u = new URL(href, 'https://duckduckgo.com');
    const uddg = u.searchParams.get('uddg');
    return uddg ? decodeURIComponent(uddg) : u.href;
  } catch {
    return href;
  }
}

export async function webSearchHandler(args: z.infer<typeof webSearchSchema>) {
  const opts: ExaSearchOptions = {
    query: args.query,
    maxResults: args.max_results ?? 5,
    maxChars: args.max_chars,
    searchType: args.search_type,
    category: args.category,
    includeDomains: args.include_domains,
    excludeDomains: args.exclude_domains,
    startDate: args.start_date,
    endDate: args.end_date,
    highlights: args.highlights,
  };
  const hasAdvanced = !!(
    args.search_type || args.category || args.include_domains?.length ||
    args.exclude_domains?.length || args.start_date || args.end_date || args.highlights
  );
  // 優先 Exa 完整搜尋
  const exaResults = await exaSearch(opts);
  if (exaResults && exaResults.length > 0) {
    const text = formatResults(args.query, exaResults, args.format === 'json');
    return structured(
      text,
      { query: args.query, results: exaResults, source: 'exa', params: opts },
      `web_search: ${args.query}`
    );
  }
  // 進階參數：Exa 失敗時不回退 DDG（DDG 無法套用過濾），直接報錯
  if (hasAdvanced) {
    return fail(`Exa 搜尋失敗（進階參數需 Exa 引擎）：${args.query}。請設定 EXA_API_KEY 或稍後重試。`);
  }
  // 基本查詢：fallback DuckDuckGo
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15_000);
  try {
    // 1) Instant Answer API（JSON，穩定）
    const apiUrl = `https://api.duckduckgo.com/?q=${encodeURIComponent(args.query)}&format=json&no_html=1&skip_disambig=1`;
    const apiRes = await fetch(apiUrl, { signal: controller.signal });
    if (apiRes.ok) {
      const data = (await apiRes.json()) as {
        AbstractText?: string;
        AbstractURL?: string;
        Heading?: string;
        RelatedTopics?: Array<{ Text?: string; FirstURL?: string; Topics?: Array<{ Text?: string; FirstURL?: string }> }>;
      };
      const results: SearchResult[] = [];
      if (data.AbstractText && data.AbstractURL) {
        results.push({ title: data.Heading ?? args.query, url: data.AbstractURL, snippet: data.AbstractText });
      }
      for (const t of data.RelatedTopics ?? []) {
        if (results.length >= opts.maxResults) break;
        if (t.Text && t.FirstURL) {
          results.push({ title: t.Text.split(' - ')[0] ?? t.Text, url: t.FirstURL, snippet: t.Text });
        } else if (t.Topics) {
          for (const sub of t.Topics) {
            if (results.length >= opts.maxResults) break;
            if (sub.Text && sub.FirstURL) {
              results.push({ title: sub.Text.split(' - ')[0] ?? sub.Text, url: sub.FirstURL, snippet: sub.Text });
            }
          }
        }
      }
      if (results.length > 0) {
        return structured(formatResults(args.query, results), { query: args.query, results }, `web_search: ${args.query}`);
      }
    }
    // 2) HTML 搜尋（fallback，真實結果）
    const htmlUrl = `https://html.duckduckgo.com/html/?q=${encodeURIComponent(args.query)}`;
    const htmlRes = await fetch(htmlUrl, {
      signal: controller.signal,
      headers: { 'User-Agent': 'Mozilla/5.0 (compatible; vscode-file-mcp/0.1)' },
    });
    const html = await htmlRes.text();
    const results = parseDdgHtml(html).slice(0, opts.maxResults);
    if (results.length > 0) {
      return structured(formatResults(args.query, results), { query: args.query, results }, `web_search: ${args.query}`);
    }
    return fail(`搜尋無結果：${args.query}`);
  } catch (e) {
    const msg = (e as Error).name === 'AbortError' ? '逾時（15s）' : (e as Error).message;
    return fail(`搜尋失敗：${msg}`);
  } finally {
    clearTimeout(timer);
  }
}

function formatResults(query: string, results: SearchResult[], json = false): string {
  if (json) return JSON.stringify({ query, results }, null, 2);
  const lines = results.map((r, i) => {
    const date = r.publishedDate ? ` (${r.publishedDate.slice(0, 10)})` : '';
    const hl = r.highlights?.length ? `\n   💡 ${r.highlights.join(' ')}` : '';
    return `${i + 1}. ${r.title}${date}\n   ${r.url}\n   ${r.snippet}${hl}`;
  });
  return `搜尋「${query}」：\n\n${lines.join('\n\n')}`;
}