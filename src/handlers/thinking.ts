/**
 * thinking.ts — thinking_breakdown（結構化推理引擎）
 *
 * 對應 Smart MCP 的 smart_think：對話式逐步推理，支援多種模式。
 * 純邏輯工具，無檔案操作，readOnly。
 *
 * 模式：
 *  - cit        預設。BN-DP 自動分支：僅在需要時分支，節省 token。
 *  - beam       高風險多路徑探索（2-3 條路徑 + 信心分數）。
 *  - forest     多樹推理 + 共識投票（多角度交叉驗證）。
 *  - structured 五段式 GOAL/STATE/ALGO/EDGE/VERIFY（省 50-70% 思考 token）。
 */

import { z } from 'zod';
import { ok } from '../types.js';

/** 思考模式 */
export const thinkingModeSchema = z
  .enum(['cit', 'beam', 'forest', 'structured'])
  .describe('思考模式：cit（預設，自動分支）、beam（多路徑）、forest（多樹共識）、structured（五段式）');

/** 引導模板 */
export const thinkingTemplateSchema = z
  .enum([
    'debug',
    'refactor',
    'feature',
    'research',
    'decision',
    'analyze',
    'plan_execute',
    'retrospect',
    'architecture',
    'peer_review',
  ])
  .optional()
  .describe('引導模板，提供結構化思考方向');

/** thinking_breakdown：結構化逐步推理 */
export const thinkingBreakdownSchema = z.object({
  thought: z
    .string()
    .min(1)
    .describe('當前思考步驟的內容（必填）。描述你正在推理的這一步。'),
  next_thought_needed: z
    .boolean()
    .describe('是否還需要更多思考步驟。true = 繼續推理；false = 已達結論，結束。'),
  mode: thinkingModeSchema.optional().describe('思考模式（預設 cit）'),
  thought_number: z.number().int().positive().optional().describe('當前思考步驟編號（預設 1）'),
  total_thoughts: z.number().int().positive().optional().describe('預估總思考步驟數（預設 1）'),
  template: thinkingTemplateSchema.describe('引導模板，提供結構化思考方向（可選）'),
  hypothesis: z
    .string()
    .optional()
    .describe('產生一個可測試的假設（觸發結構化假設輸出區塊）'),
  verification: z
    .string()
    .optional()
    .describe('驗證先前的假設（自動偵測 pass/fail，觸發結構化驗證輸出區塊）'),
  branching_needed: z
    .boolean()
    .optional()
    .describe('cit 模式：是否需要分支探索多條路徑（true=分支，false=單鏈）'),
  branch_reasoning: z
    .string()
    .optional()
    .describe('cit 模式：為何需要/不需要分支的推理說明'),
  goal: z.string().optional().describe('structured 模式：一句話目標'),
  state: z.string().optional().describe('structured 模式：已知資訊與情境'),
  algo: z.string().optional().describe('structured 模式：推理路徑與方法'),
  edge: z.string().optional().describe('structured 模式：邊界條件與限制'),
  verify: z.string().optional().describe('structured 模式：自我驗證邏輯'),
});

export type ThinkingBreakdownArgs = z.infer<typeof thinkingBreakdownSchema>;

/** 各模式的引導提示 */
const MODE_GUIDE: Record<string, string> = {
  cit: 'cit（Chain-in-Thought，BN-DP 自動分支）：預設模式。僅在需要時分支，例行推理走單鏈，最省 token。',
  beam: 'beam（Beam Search）：同時探索 2-3 條替代路徑並給信心分數。用於高風險決策、安全修復、重構。',
  forest: 'forest（Forest-of-Thought）：多棵推理樹 + 跨樹共識投票。用於複雜多角度問題、交叉驗證。',
  structured:
    'structured（Grammar-Constrained CoT）：五段式 GOAL/STATE/ALGO/EDGE/VERIFY，省 50-70% 思考 token。',
};

/** 各模板的引導提示 */
const TEMPLATE_GUIDE: Record<string, string> = {
  debug: '除錯：重現 → 定位 root cause → 假設 → 驗證 → 修復 → 回歸測試。',
  refactor: '重構：現況 → 目標 → 影響範圍 → 遷移步驟 → 驗證。',
  feature: '新功能：需求 → 規格 → 設計 → 實作 → 測試。',
  research: '研究：問題 → 文獻/資料 → 分析 → 結論。',
  decision: '決策：選項 → 權衡 → 風險 → 建議。',
  analyze: '分析：拆解 → 各面向 → 交叉驗證 → 總結。',
  plan_execute: '計畫執行：目標 → 步驟 → 執行 → 驗證。',
  retrospect: '回顧：做了什麼 → 學到什麼 → 下一步。',
  architecture: '架構：需求 → 約束 → 方案 → 取捨 → 決策。',
  peer_review: '同儕審查：主張 → 證據 → 反方 → 結論。',
};

/** 產生結構化輸出文字 */
function renderStructured(args: ThinkingBreakdownArgs): string {
  const lines: string[] = [];
  const s = args;
  if (s.goal) lines.push(`🎯 GOAL（目標）：${s.goal}`);
  if (s.state) lines.push(`📌 STATE（已知）：${s.state}`);
  if (s.algo) lines.push(`🧭 ALGO（方法）：${s.algo}`);
  if (s.edge) lines.push(`🚧 EDGE（邊界）：${s.edge}`);
  if (s.verify) lines.push(`✅ VERIFY（驗證）：${s.verify}`);
  return lines.join('\n');
}

/** thinking_breakdown handler */
export async function thinkingBreakdownHandler(args: ThinkingBreakdownArgs) {
  const mode = args.mode ?? 'cit';
  const thoughtNumber = args.thought_number ?? 1;
  const totalThoughts = args.total_thoughts ?? 1;

  const out: string[] = [];
  out.push(`🧠 thinking_breakdown — 模式: ${mode}（第 ${thoughtNumber}/${totalThoughts} 步）`);
  out.push('');
  out.push(MODE_GUIDE[mode] ?? '');
  if (args.template) {
    out.push(`📋 模板: ${args.template} — ${TEMPLATE_GUIDE[args.template] ?? ''}`);
  }
  out.push('');
  out.push(`💭 思考內容:`);
  out.push(args.thought);

  // 假設 / 驗證區塊
  if (args.hypothesis) {
    out.push('');
    out.push('🔬 假設（Hypothesis）:');
    out.push(args.hypothesis);
  }
  if (args.verification) {
    const v = args.verification.toLowerCase();
    const passed = /pass|通過|確認|confirm|met|符合|正確|true/i.test(v);
    const rejected = /fail|失敗|reject|拒絕|不符|錯誤|false/i.test(v);
    out.push('');
    if (passed) {
      out.push('✅ 驗證結果: PASS（假設成立）');
    } else if (rejected) {
      out.push('❌ 驗證結果: FAIL（假設被推翻）');
    } else {
      out.push('🔎 驗證結果: 待確認');
    }
    out.push(args.verification);
  }

  // cit 分支判斷
  if (mode === 'cit' && args.branching_needed !== undefined) {
    out.push('');
    if (args.branching_needed) {
      out.push('🌿 分支判斷: 需要分支（探索多條路徑）');
    } else {
      out.push('➡️ 分支判斷: 單鏈（不需分支，省 token）');
    }
    if (args.branch_reasoning) {
      out.push(`   理由: ${args.branch_reasoning}`);
    }
  }

  // structured 五段式
  if (mode === 'structured') {
    const structuredText = renderStructured(args);
    if (structuredText) {
      out.push('');
      out.push(structuredText);
    }
  }

  // 進度與下一步
  out.push('');
  if (args.next_thought_needed) {
    out.push(`⏭️ 下一步: 繼續推理（第 ${thoughtNumber + 1} 步）。請提供下一步的 thought。`);
  } else {
    out.push('🏁 已完成: 推理結束，已達結論。');
  }

  return ok(out.join('\n'), `thinking_breakdown (${mode})`);
}
