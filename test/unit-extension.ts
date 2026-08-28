/** extension handlers 單元測試（extension.ts） */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as http from 'node:http';
import { runCommandHandler, webFetchHandler, parseDdgHtml, exaSearch, exaFetch, webSearchHandler, parseMcpTextResults, parseMcpFetchText, normalizeUrls, stripHtml, htmlToMarkdown, chunkByHeading, cavemanCompress, rawFetch, parseMcpFetchResults, formatFetchResult } from '../src/handlers/extension.ts';
import { cleanup } from './_util.ts';

test.before(cleanup);
test.after(() => { try { cleanup(); } catch {} });

function structuredOf(r: any): any { return r.structuredContent; }

// ---- run_command ----
test('runCommandHandler：echo 執行成功', async () => {
  const r = await runCommandHandler({ command: 'echo hello' });
  assert.equal(r.isError, undefined);
  const s = structuredOf(r);
  assert.equal(s.exitCode, 0);
  assert.match(s.stdout, /hello/);
});

test('runCommandHandler：cwd 越界 → isError', async () => {
  const r = await runCommandHandler({ command: 'pwd', cwd: '../outside' });
  assert.equal(r.isError, true);
});

test('runCommandHandler：逾時 → timedOut:true', async () => {
  const r = await runCommandHandler({ command: 'sleep 5', timeout_ms: 500 });
  assert.equal(r.isError, undefined);
  assert.equal(structuredOf(r).timedOut, true);
});

test('runCommandHandler：非零 exit code', async () => {
  const r = await runCommandHandler({ command: 'exit 3' });
  assert.equal(r.isError, undefined);
  assert.equal(structuredOf(r).exitCode, 3);
});

test('runCommandHandler：env 傳遞', async () => {
  const r = await runCommandHandler({ command: 'echo $FOO', env: { FOO: 'bar' } });
  assert.match(structuredOf(r).stdout, /bar/);
});

// ---- web_fetch（本地 http server，不依賴網路）----
let server: http.Server;
let baseUrl = '';
test.before(async () => {
  server = http.createServer((_req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/plain' });
    res.end('hello from local server');
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address() as { port: number };
  baseUrl = `http://127.0.0.1:${addr.port}/`;
});
test.after(() => { server?.close(); try { cleanup(); } catch {} });

test('webFetchHandler：抓取本地 server', async () => {
  const r = await webFetchHandler({ url: baseUrl });
  assert.equal(r.isError, undefined);
  const s = structuredOf(r);
  assert.equal(s.results[0].status, 200);
  assert.match(s.results[0].text, /hello from local server/);
});

test('webFetchHandler：非 http/https → isError', async () => {
  const r = await webFetchHandler({ url: 'file:///etc/passwd' });
  assert.equal(r.isError, true);
});

test('webFetchHandler：無效 URL → isError', async () => {
  const r = await webFetchHandler({ url: 'not a url' });
  assert.equal(r.isError, true);
});

// ---- parseDdgHtml（純函式，fixture 測試）----
test('parseDdgHtml：解析結果區塊 + 解 uddg 轉址', () => {
  const encoded = encodeURIComponent('https://example.com/page?x=1');
  const html = `<div class="result">
    <a class="result__a" href="//duckduckgo.com/l/?uddg=${encoded}">Example &amp; Page</a>
    <a class="result__snippet" href="//duckduckgo.com/l/?uddg=${encoded}">A <b>snippet</b> here</a>
  </div>`;
  const results = parseDdgHtml(html);
  assert.equal(results.length, 1);
  assert.equal(results[0].title, 'Example & Page');
  assert.equal(results[0].url, 'https://example.com/page?x=1');
  assert.match(results[0].snippet, /snippet/);
});

test('parseDdgHtml：無結果 → 空陣列', () => {
  assert.deepEqual(parseDdgHtml('<html><body>no results</body></html>'), []);
});

// ---- Exa（mock fetch，不依賴真實 API key / 網路）----
function mockFetchOnce(body: unknown, status = 200) {
  const orig = globalThis.fetch;
  globalThis.fetch = (async () => new Response(JSON.stringify(body), { status })) as typeof fetch;
  return orig;
}

function withKey<T>(fn: () => Promise<T>): Promise<T> {
  const origKey = process.env.EXA_API_KEY;
  process.env.EXA_API_KEY = 'test-key';
  return fn().finally(() => {
    if (origKey === undefined) delete process.env.EXA_API_KEY;
    else process.env.EXA_API_KEY = origKey;
  });
}

test('exaSearch：解析 Exa response', async () => {
  await withKey(async () => {
    const origFetch = mockFetchOnce({ results: [{ title: 'T1', url: 'https://a.com', text: 'snippet text' }] });
    try {
      const r = await exaSearch({ query: 'q', maxResults: 5 });
      assert.equal(r?.length, 1);
      assert.equal(r?.[0].title, 'T1');
      assert.equal(r?.[0].url, 'https://a.com');
      assert.match(r?.[0].snippet ?? '', /snippet/);
    } finally {
      globalThis.fetch = origFetch;
    }
  });
});

test('exaSearch：無 key → MCP free tier 解析', async () => {
  const origKey = process.env.EXA_API_KEY;
  delete process.env.EXA_API_KEY;
  const mcpText = JSON.stringify({ results: [{ title: 'Free T1', url: 'https://free.example', text: 'free snippet' }] });
  const origFetch = mockFetchOnce({ jsonrpc: '2.0', id: '1', result: { content: [{ type: 'text', text: mcpText }] } });
  try {
    const r = await exaSearch({ query: 'q', maxResults: 5 });
    assert.equal(r?.length, 1);
    assert.equal(r?.[0].title, 'Free T1');
    assert.equal(r?.[0].url, 'https://free.example');
  } finally {
    globalThis.fetch = origFetch;
    if (origKey !== undefined) process.env.EXA_API_KEY = origKey;
  }
});

test('exaSearch：無 key + MCP 失敗 → null', async () => {
  const origKey = process.env.EXA_API_KEY;
  delete process.env.EXA_API_KEY;
  const origFetch = mockFetchOnce({ error: 'boom' }, 500);
  try {
    assert.equal(await exaSearch({ query: 'q', maxResults: 5 }), null);
  } finally {
    globalThis.fetch = origFetch;
    if (origKey !== undefined) process.env.EXA_API_KEY = origKey;
  }
});

test('exaSearch：API 錯誤 → null', async () => {
  await withKey(async () => {
    const origFetch = mockFetchOnce({ error: 'boom' }, 500);
    try {
      assert.equal(await exaSearch({ query: 'q', maxResults: 5 }), null);
    } finally {
      globalThis.fetch = origFetch;
    }
  });
});

test('exaFetch：解析 Exa response', async () => {
  await withKey(async () => {
    const origFetch = mockFetchOnce({ results: [{ url: 'https://a.com', text: 'page content here' }] });
    try {
      const r = await exaFetch({ urls: ['https://a.com'], maxChars: 8000 });
      assert.equal(r?.[0].text, 'page content here');
      assert.equal(r?.[0].url, 'https://a.com');
    } finally {
      globalThis.fetch = origFetch;
    }
  });
});

test('exaFetch：無 key → MCP free tier', async () => {
  const origKey = process.env.EXA_API_KEY;
  delete process.env.EXA_API_KEY;
  const mcpText = JSON.stringify({ results: [{ url: 'https://a.com', text: 'mcp page content' }] });
  const origFetch = mockFetchOnce({ jsonrpc: '2.0', id: '1', result: { content: [{ type: 'text', text: mcpText }] } });
  try {
    const r = await exaFetch({ urls: ['https://a.com'], maxChars: 8000 });
    assert.equal(r?.[0].text, 'mcp page content');
  } finally {
    globalThis.fetch = origFetch;
    if (origKey !== undefined) process.env.EXA_API_KEY = origKey;
  }
});

test('exaSearch：無 key + SSE response 解析', async () => {
  const origKey = process.env.EXA_API_KEY;
  delete process.env.EXA_API_KEY;
  const mcpText = JSON.stringify({ results: [{ title: 'SSE T', url: 'https://sse.example', text: 'sse snippet' }] });
  const sse = `event: message\ndata: ${JSON.stringify({ jsonrpc: '2.0', id: '1', result: { content: [{ type: 'text', text: mcpText }] } })}\n\n`;
  const origFetch = globalThis.fetch;
  globalThis.fetch = (async () => new Response(sse, { status: 200, headers: { 'Content-Type': 'text/event-stream' } })) as typeof fetch;
  try {
    const r = await exaSearch({ query: 'q', maxResults: 5 });
    assert.equal(r?.[0].title, 'SSE T');
  } finally {
    globalThis.fetch = origFetch;
    if (origKey !== undefined) process.env.EXA_API_KEY = origKey;
  }
});

test('webSearchHandler：有 key 時優先 Exa（source: exa）', async () => {
  await withKey(async () => {
    const origFetch = mockFetchOnce({ results: [{ title: 'Exa Hit', url: 'https://exa.example', text: 'exa snippet' }] });
    try {
      const r = await webSearchHandler({ query: 'test' });
      assert.equal(r.isError, undefined);
      const s = structuredOf(r);
      assert.equal(s.source, 'exa');
      assert.equal(s.results[0].title, 'Exa Hit');
    } finally {
      globalThis.fetch = origFetch;
    }
  });
});

// ---- 完整 Exa 功能（進階參數 / code 搜尋 / highlights / json / 不回退）----

/** 捕捉 fetch 請求 body 的 mock（驗證 REST 參數） */
function mockFetchCapture(capture: (url: string, init: RequestInit) => void, body: unknown, status = 200) {
  const orig = globalThis.fetch;
  globalThis.fetch = (async (url: any, init?: any) => {
    capture(String(url), init ?? {});
    return new Response(JSON.stringify(body), { status });
  }) as typeof fetch;
  return orig;
}

test('exaSearch：進階參數 → REST body 含 type/category/domains/dates/highlights', async () => {
  await withKey(async () => {
    let captured: RequestInit | undefined;
    const origFetch = mockFetchCapture((_url, init) => { captured = init; }, {
      results: [{ title: 'T', url: 'https://arxiv.org/abs/1', text: 'x', publishedDate: '2024-01-15T00:00:00Z', highlights: ['key point'] }],
    });
    try {
      const r = await exaSearch({
        query: 'LLM survey',
        maxResults: 20,
        maxChars: 1000,
        searchType: 'neural',
        category: 'research paper',
        includeDomains: ['arxiv.org'],
        excludeDomains: ['wikipedia.org'],
        startDate: '2024-01-01',
        endDate: '2024-12-31',
        highlights: true,
      });
      const body = JSON.parse(String(captured?.body));
      assert.equal(body.type, 'neural');
      assert.equal(body.category, 'research paper');
      assert.deepEqual(body.includeDomains, ['arxiv.org']);
      assert.deepEqual(body.excludeDomains, ['wikipedia.org']);
      assert.equal(body.startPublishedDate, '2024-01-01');
      assert.equal(body.endPublishedDate, '2024-12-31');
      assert.equal(body.numResults, 20);
      assert.equal(body.contents.text.maxCharacters, 1000);
      assert.ok(body.contents.highlights);
      // 結果含 publishedDate + highlights
      assert.equal(r?.[0].publishedDate, '2024-01-15T00:00:00Z');
      assert.deepEqual(r?.[0].highlights, ['key point']);
    } finally {
      globalThis.fetch = origFetch;
    }
  });
});

test('exaSearch：searchType=code → REST body 用 type:code + code.maxCharacters', async () => {
  await withKey(async () => {
    let captured: RequestInit | undefined;
    const origFetch = mockFetchCapture((_url, init) => { captured = init; }, {
      results: [{ title: 'Code Snippet', url: 'https://github.com/x/y', text: 'const a = 1;' }],
    });
    try {
      const r = await exaSearch({ query: 'React useState example', maxResults: 5, searchType: 'code', maxChars: 800 });
      const body = JSON.parse(String(captured?.body));
      assert.equal(body.type, 'code');
      assert.deepEqual(body.code, { maxCharacters: 800 });
      assert.equal(r?.[0].title, 'Code Snippet');
    } finally {
      globalThis.fetch = origFetch;
    }
  });
});

test('exaSearch：searchType=code + 無 key → MCP get_code_context_exa', async () => {
  const origKey = process.env.EXA_API_KEY;
  delete process.env.EXA_API_KEY;
  const mcpText = JSON.stringify({ results: [{ title: 'Code T', url: 'https://github.com/a/b', text: 'code here' }] });
  const origFetch = mockFetchOnce({ jsonrpc: '2.0', id: '1', result: { content: [{ type: 'text', text: mcpText }] } });
  try {
    const r = await exaSearch({ query: 'python requests post', maxResults: 5, searchType: 'code' });
    assert.equal(r?.[0].title, 'Code T');
  } finally {
    globalThis.fetch = origFetch;
    if (origKey !== undefined) process.env.EXA_API_KEY = origKey;
  }
});

test('webSearchHandler：進階參數 + Exa 失敗 → isError（不回退 DDG）', async () => {
  await withKey(async () => {
    const origFetch = mockFetchOnce({ error: 'boom' }, 500);
    try {
      const r = await webSearchHandler({ query: 'test', category: 'news', start_date: '2024-01-01' });
      assert.equal(r.isError, true);
      assert.match(r.content[0].text, /Exa 搜尋失敗/);
    } finally {
      globalThis.fetch = origFetch;
    }
  });
});

test('webSearchHandler：format=json → text 為 JSON 字串', async () => {
  await withKey(async () => {
    const origFetch = mockFetchOnce({ results: [{ title: 'J', url: 'https://j.example', text: 'json snippet' }] });
    try {
      const r = await webSearchHandler({ query: 'test', format: 'json' });
      assert.equal(r.isError, undefined);
      const parsed = JSON.parse(r.content[0].text);
      assert.equal(parsed.query, 'test');
      assert.equal(parsed.results[0].title, 'J');
    } finally {
      globalThis.fetch = origFetch;
    }
  });
});

// ---- MCP free tier 純文字解析器 ----

test('parseMcpTextResults：解析 Highlights: 純文字格式（--- 分隔）', () => {
  const text = [
    'Title: First Result',
    'URL: https://a.com',
    'Published: 2026-04-09T00:00:00.000Z',
    'Author: N/A',
    'Highlights:',
    'First highlight content here.',
    '',
    '---',
    '',
    'Title: Second Result',
    'URL: https://b.com',
    'Published: N/A',
    'Author: N/A',
    'Highlights:',
    'Second content.',
  ].join('\n');
  const r = parseMcpTextResults(text);
  assert.equal(r.length, 2);
  assert.equal(r[0].title, 'First Result');
  assert.equal(r[0].url, 'https://a.com');
  assert.equal(r[0].publishedDate, '2026-04-09T00:00:00.000Z');
  assert.match(r[0].snippet, /First highlight/);
  assert.equal(r[1].publishedDate, undefined); // N/A → undefined
});

test('parseMcpTextResults：支援 Code/Highlights: 變體（code 搜尋）', () => {
  const text = [
    'Title: Code Result',
    'URL: https://stackoverflow.com/q/1',
    'Code/Highlights:',
    'const x = 1;',
  ].join('\n');
  const r = parseMcpTextResults(text);
  assert.equal(r.length, 1);
  assert.equal(r[0].title, 'Code Result');
  assert.match(r[0].snippet, /const x = 1/);
});

test('parseMcpTextResults：無 Title/URL → 跳過', () => {
  assert.deepEqual(parseMcpTextResults('some random text'), []);
});

test('parseMcpFetchText：解析純文字格式（移除 header）', () => {
  const text = '# Example Domain\nURL: https://example.com\n\nExample content here.\nMore content.';
  assert.equal(parseMcpFetchText(text), 'Example content here.\nMore content.');
});

test('parseMcpFetchText：JSON 格式 → 空字串（觸發 fallback）', () => {
  assert.equal(parseMcpFetchText('{"results":[{"text":"x"}]}'), '');
});

test('parseMcpFetchText：錯誤訊息 → 空字串（觸發 raw fetch fallback）', () => {
  assert.equal(parseMcpFetchText('Error fetching URL(s): http://x/: UNSUPPORTED_URL'), '');
});
// ---- web_fetch 完整 exa_crawl 功能（多 URL / clean / markdown / chunk / render / headers / retry / compress）----

test('normalizeUrls：單一 url', () => {
  assert.deepEqual(normalizeUrls('https://a.com', undefined), ['https://a.com/']);
});

test('normalizeUrls：多個 urls 優先於 url', () => {
  assert.deepEqual(normalizeUrls('https://a.com', ['https://b.com', 'https://c.com']), ['https://b.com/', 'https://c.com/']);
});

test('normalizeUrls：過濾非 http/https 與無效 URL', () => {
  assert.deepEqual(normalizeUrls(undefined, ['https://a.com', 'file:///etc/passwd', 'not a url']), ['https://a.com/']);
});

test('normalizeUrls：全部無效 → null', () => {
  assert.equal(normalizeUrls(undefined, ['file:///etc/passwd']), null);
  assert.equal(normalizeUrls(undefined, undefined), null);
});

test('stripHtml：移除 script/style/nav/footer + 標籤', () => {
  const html = '<html><head><title>x</title></head><body><nav>nav</nav><p>Hello <b>world</b></p><footer>foot</footer></body></html>';
  const out = stripHtml(html);
  assert.match(out, /Hello world/);
  assert.doesNotMatch(out, /nav/);
  assert.doesNotMatch(out, /foot/);
  assert.doesNotMatch(out, /<[a-z]+/);
});

test('htmlToMarkdown：標題/連結/粗體/列表轉換', () => {
  const html = '<h1>Title</h1><p>Para with <a href="https://x.com">link</a> and <strong>bold</strong></p><ul><li>item1</li><li>item2</li></ul>';
  const md = htmlToMarkdown(html);
  assert.match(md, /^# Title/);
  assert.match(md, /\[link\]\(https:\/\/x\.com\)/);
  assert.match(md, /\*\*bold\*\*/);
  assert.match(md, /- item1/);
  assert.match(md, /- item2/);
});

test('chunkByHeading：依標題切分', () => {
  const text = '# A\ncontent a\n## B\ncontent b\n### C\ncontent c';
  const chunks = chunkByHeading(text, 1000);
  assert.equal(chunks.length, 1); // 全部小於 1000 → 單段
  const small = chunkByHeading(text, 10);
  assert.ok(small.length >= 3);
});

test('chunkByHeading：單段過長硬切', () => {
  const text = 'x'.repeat(100);
  const chunks = chunkByHeading(text, 30);
  assert.equal(chunks.length, 4); // 100/30 → 4 段
});

test('cavemanCompress：none 原樣', () => {
  const t = 'The quick brown fox jumps over the lazy dog';
  assert.equal(cavemanCompress(t, 'none'), t);
});

test('cavemanCompress：light 去 stop words', () => {
  const out = cavemanCompress('The quick brown fox jumps over the lazy dog', 'light');
  assert.doesNotMatch(out, /\bthe\b/);
  assert.match(out, /quick/);
});

test('cavemanCompress：ultra 縮寫 + 箭頭', () => {
  const out = cavemanCompress('X produces Y', 'ultra');
  assert.match(out, /→/);
});

test('rawFetch：headers/cookie/referer/UA/auth 傳遞', async () => {
  let captured: RequestInit | undefined;
  const orig = globalThis.fetch;
  globalThis.fetch = (async (_url: any, init?: any) => {
    captured = init;
    return new Response('ok', { status: 200, headers: { 'Content-Type': 'text/html' } });
  }) as typeof fetch;
  try {
    await rawFetch('https://a.com', {
      maxChars: 100,
      headers: { 'X-Custom': 'v' },
      cookie: 'session=abc',
      referer: 'https://ref.com',
      userAgent: 'test-agent',
      auth: 'user:pass',
    });
    const h = captured?.headers as Record<string, string>;
    assert.equal(h['X-Custom'], 'v');
    assert.equal(h['Cookie'], 'session=abc');
    assert.equal(h['Referer'], 'https://ref.com');
    assert.equal(h['User-Agent'], 'test-agent');
    assert.equal(h['Authorization'], 'Basic ' + Buffer.from('user:pass').toString('base64'));
  } finally {
    globalThis.fetch = orig;
  }
});

test('rawFetch：headers_only → HEAD + 空 text', async () => {
  let capturedMethod: string | undefined;
  const orig = globalThis.fetch;
  globalThis.fetch = (async (_url: any, init?: any) => {
    capturedMethod = init?.method;
    return new Response('', { status: 200, headers: { 'Content-Type': 'text/html', 'X-H': '1' } });
  }) as typeof fetch;
  try {
    const r = await rawFetch('https://a.com', { maxChars: 100, headersOnly: true });
    assert.equal(capturedMethod, 'HEAD');
    assert.equal(r.text, '');
    assert.equal(r.headers['x-h'], '1');
  } finally {
    globalThis.fetch = orig;
  }
});

test('rawFetch：429 重試後成功', async () => {
  let calls = 0;
  const orig = globalThis.fetch;
  globalThis.fetch = (async () => {
    calls++;
    if (calls === 1) return new Response('', { status: 429 });
    return new Response('ok', { status: 200 });
  }) as typeof fetch;
  try {
    const r = await rawFetch('https://a.com', { maxChars: 100, retry: 2, retryDelay: 1 });
    assert.equal(calls, 2);
    assert.equal(r.status, 200);
  } finally {
    globalThis.fetch = orig;
  }
});

test('rawFetch：method/body 傳遞', async () => {
  let captured: RequestInit | undefined;
  const orig = globalThis.fetch;
  globalThis.fetch = (async (_url: any, init?: any) => {
    captured = init;
    return new Response('ok', { status: 200 });
  }) as typeof fetch;
  try {
    await rawFetch('https://a.com', { maxChars: 100, method: 'POST', body: 'payload' });
    assert.equal(captured?.method, 'POST');
    assert.equal(captured?.body, 'payload');
  } finally {
    globalThis.fetch = orig;
  }
});

test('parseMcpFetchResults：多頁純文字解析', () => {
  const text = [
    '# Page One',
    'URL: https://a.com',
    '',
    'Content A',
    '',
    '---',
    '',
    '# Page Two',
    'URL: https://b.com',
    '',
    'Content B',
  ].join('\n');
  const r = parseMcpFetchResults(text, 8000);
  assert.equal(r.length, 2);
  assert.equal(r[0].url, 'https://a.com');
  assert.equal(r[0].title, 'Page One');
  assert.match(r[0].text, /Content A/);
  assert.equal(r[1].url, 'https://b.com');
});

test('parseMcpFetchResults：錯誤頁跳過', () => {
  const text = '# Err\nURL: https://a.com\n\nError fetching URL(s): UNSUPPORTED_URL';
  assert.deepEqual(parseMcpFetchResults(text, 8000), []);
});

test('formatFetchResult：含 title/source/truncated 標記', () => {
  const out = formatFetchResult(
    { url: 'https://a.com', title: 'T', status: 200, contentType: 'text/plain', text: 'body', truncated: true, source: 'exa' },
    8000
  );
  assert.match(out, /URL: https:\/\/a\.com/);
  assert.match(out, /Title: T/);
  assert.match(out, /Source: exa/);
  assert.match(out, /已截斷至 8000 字元/);
  assert.match(out, /body/);
});

test('webFetchHandler：多 URL raw fetch（本地 server）', async () => {
  // 用本地 server 提供兩個路徑
  const srv = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html' });
    res.end(`<h1>${req.url}</h1><p>content for ${req.url}</p>`);
  });
  await new Promise<void>((resolve) => srv.listen(0, '127.0.0.1', resolve));
  const addr = srv.address() as { port: number };
  const base = `http://127.0.0.1:${addr.port}`;
  try {
    const r = await webFetchHandler({ urls: [`${base}/a`, `${base}/b`], markdown: true });
    assert.equal(r.isError, undefined);
    const s = structuredOf(r);
    assert.equal(s.results.length, 2);
    assert.match(s.results[0].text, /# \/a/);
    assert.match(s.results[1].text, /# \/b/);
  } finally {
    srv.close();
  }
});

test('webFetchHandler：clean + compress 套用（raw fetch）', async () => {
  const srv = http.createServer((_req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html' });
    res.end('<nav>nav junk</nav><p>The quick brown fox</p><footer>foot</footer>');
  });
  await new Promise<void>((resolve) => srv.listen(0, '127.0.0.1', resolve));
  const addr = srv.address() as { port: number };
  const base = `http://127.0.0.1:${addr.port}`;
  try {
    const r = await webFetchHandler({ url: base, clean: true, compress: 'light' });
    assert.equal(r.isError, undefined);
    const s = structuredOf(r);
    assert.match(s.results[0].text, /quick brown fox/);
    assert.doesNotMatch(s.results[0].text, /nav junk/);
    assert.doesNotMatch(s.results[0].text, /foot/);
  } finally {
    srv.close();
  }
});

test('webFetchHandler：chunk 產生 chunks 陣列', async () => {
  const srv = http.createServer((_req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html' });
    res.end('<h1>One</h1><p>aaaa</p><h2>Two</h2><p>bbbb</p>');
  });
  await new Promise<void>((resolve) => srv.listen(0, '127.0.0.1', resolve));
  const addr = srv.address() as { port: number };
  const base = `http://127.0.0.1:${addr.port}`;
  try {
    const r = await webFetchHandler({ url: base, markdown: true, chunk: true, max_chunk_size: 5 });
    assert.equal(r.isError, undefined);
    const s = structuredOf(r);
    assert.ok(Array.isArray(s.results[0].chunks));
    assert.ok(s.results[0].chunks.length >= 2);
  } finally {
    srv.close();
  }
});

test('webFetchHandler：format=json → JSON 字串', async () => {
  const srv = http.createServer((_req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/plain' });
    res.end('plain body');
  });
  await new Promise<void>((resolve) => srv.listen(0, '127.0.0.1', resolve));
  const addr = srv.address() as { port: number };
  const base = `http://127.0.0.1:${addr.port}`;
  try {
    const r = await webFetchHandler({ url: base, format: 'json' });
    assert.equal(r.isError, undefined);
    const parsed = JSON.parse(r.content[0].text);
    assert.equal(parsed.results[0].text, 'plain body');
  } finally {
    srv.close();
  }
});

test('webFetchHandler：無 url/urls → isError', async () => {
  const r = await webFetchHandler({});
  assert.equal(r.isError, true);
});

test('webFetchHandler：全部 URL 失敗 → isError', async () => {
  const r = await webFetchHandler({ url: 'http://127.0.0.1:1/nonexistent', timeout_ms: 500 });
  assert.equal(r.isError, true);
});

test('webFetchHandler：exaFetch 多 URL + render 參數傳遞（有 key）', async () => {
  await withKey(async () => {
    let captured: RequestInit | undefined;
    const origFetch = mockFetchCapture((_url, init) => { captured = init; }, {
      results: [
        { url: 'https://a.com', title: 'A', text: 'content a' },
        { url: 'https://b.com', title: 'B', text: 'content b' },
      ],
    });
    try {
      const r = await webFetchHandler({ urls: ['https://a.com', 'https://b.com'], render: true });
      const body = JSON.parse(String(captured?.body));
      assert.equal(body.livecrawl, 'always');
      assert.deepEqual(body.urls, ['https://a.com/', 'https://b.com/']);
      assert.equal(r.isError, undefined);
      const s = structuredOf(r);
      assert.equal(s.results.length, 2);
      assert.equal(s.results[0].source, 'exa');
    } finally {
      globalThis.fetch = origFetch;
    }
  });
});
