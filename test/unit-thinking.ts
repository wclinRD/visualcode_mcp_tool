/** thinking.ts 單元測試 — thinking_breakdown 結構化推理引擎 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { thinkingBreakdownHandler } from '../src/handlers/thinking.ts';

test('cit 預設模式：基本呼叫回傳思考內容與下一步', async () => {
  const r = await thinkingBreakdownHandler({
    thought: '這個 bug 可能是快取未失效',
    next_thought_needed: true,
  });
  assert.equal(r.isError, undefined);
  const text = r.content[0].text;
  assert.match(text, /cit/);
  assert.match(text, /這個 bug 可能是快取未失效/);
  assert.match(text, /下一步/);
  assert.match(text, /第 2 步/);
});

test('next_thought_needed=false 時顯示已完成', async () => {
  const r = await thinkingBreakdownHandler({
    thought: '已達結論',
    next_thought_needed: false,
  });
  assert.match(r.content[0].text, /已完成/);
  assert.match(r.content[0].text, /已達結論/);
});

test('beam / forest 模式顯示對應引導', async () => {
  const beam = await thinkingBreakdownHandler({ thought: 'x', next_thought_needed: true, mode: 'beam' });
  assert.match(beam.content[0].text, /beam/);
  assert.match(beam.content[0].text, /替代路徑/);

  const forest = await thinkingBreakdownHandler({ thought: 'x', next_thought_needed: true, mode: 'forest' });
  assert.match(forest.content[0].text, /forest/);
  assert.match(forest.content[0].text, /共識/);
});

test('template 引導顯示對應說明', async () => {
  const r = await thinkingBreakdownHandler({
    thought: '除錯中',
    next_thought_needed: true,
    template: 'debug',
  });
  assert.match(r.content[0].text, /debug/);
  assert.match(r.content[0].text, /root cause/);
});

test('hypothesis 觸發假設區塊', async () => {
  const r = await thinkingBreakdownHandler({
    thought: '分析',
    next_thought_needed: true,
    hypothesis: 'Context 已足夠',
  });
  assert.match(r.content[0].text, /假設/);
  assert.match(r.content[0].text, /Context 已足夠/);
});

test('verification 偵測 PASS', async () => {
  const r = await thinkingBreakdownHandler({
    thought: '驗證',
    next_thought_needed: true,
    verification: 'pass：測試通過',
  });
  assert.match(r.content[0].text, /PASS/);
});

test('verification 偵測 FAIL', async () => {
  const r = await thinkingBreakdownHandler({
    thought: '驗證',
    next_thought_needed: true,
    verification: 'fail：結果不符',
  });
  assert.match(r.content[0].text, /FAIL/);
});

test('cit 分支判斷：branching_needed=true 顯示分支', async () => {
  const r = await thinkingBreakdownHandler({
    thought: '高風險決策',
    next_thought_needed: true,
    mode: 'cit',
    branching_needed: true,
    branch_reasoning: '需要探索多條路徑',
  });
  assert.match(r.content[0].text, /需要分支/);
  assert.match(r.content[0].text, /需要探索多條路徑/);
});

test('cit 分支判斷：branching_needed=false 顯示單鏈', async () => {
  const r = await thinkingBreakdownHandler({
    thought: '例行任務',
    next_thought_needed: true,
    mode: 'cit',
    branching_needed: false,
  });
  assert.match(r.content[0].text, /單鏈/);
});

test('structured 模式：五段式 GOAL/STATE/ALGO/EDGE/VERIFY', async () => {
  const r = await thinkingBreakdownHandler({
    thought: '評估',
    next_thought_needed: false,
    mode: 'structured',
    goal: '決定是否引入新函式庫',
    state: '目前用 Context',
    algo: '比較取捨',
    edge: '團隊熟悉度',
    verify: 'Context 夠用則不引入',
  });
  const text = r.content[0].text;
  assert.match(text, /GOAL/);
  assert.match(text, /STATE/);
  assert.match(text, /ALGO/);
  assert.match(text, /EDGE/);
  assert.match(text, /VERIFY/);
});

test('thought_number / total_thoughts 顯示進度', async () => {
  const r = await thinkingBreakdownHandler({
    thought: '第 2 步',
    next_thought_needed: true,
    thought_number: 2,
    total_thoughts: 5,
  });
  assert.match(r.content[0].text, /第 2\/5 步/);
});

test('title 含模式名稱', async () => {
  const r = await thinkingBreakdownHandler({ thought: 'x', next_thought_needed: true, mode: 'structured' });
  assert.match(r.title ?? '', /structured/);
});
