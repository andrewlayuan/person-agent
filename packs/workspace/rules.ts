// 产品工作区的规则（纯函数）：新规影响哪些合规事项、合规风险写回 PRD 的段落、竞品关注词匹配
import type { AssessResult } from '../compliance/rules.ts';
import { CATALOG } from '../compliance/rules.ts';

/** 合规事项的识别词：新规标题或摘要命中其中任一，且该事项对产品适用（required / maybe）时，提示重新判定 */
export const REG_TERMS: Record<string, string[]> = {
  icp_filing: ['ICP', '互联网信息服务管理办法', '非经营性互联网信息服务'],
  icp_license: ['增值电信', '经营许可', 'ICP 许可', '电信业务经营'],
  app_filing: ['APP 备案', 'App 备案', '应用程序备案', '小程序备案', '移动互联网应用程序'],
  psb_filing: ['公安联网备案', '国际联网安全保护', '网安备案'],
  mlps: ['等级保护', '等保', '网络安全等级'],
  genai_register: ['生成式人工智能', '大模型登记', '已备案信息', '大模型'],
  genai_filing: ['生成式人工智能', '大模型备案', '深度合成', '大模型'],
  algo_filing: ['算法推荐', '算法备案', '深度合成', '新技术新应用备案'],
  security_assess: ['安全评估', '舆论属性', '社会动员能力', '新技术新应用'],
  model_disclosure: ['生成式人工智能', '备案号', '公示'],
  aigc_label: ['人工智能生成合成内容', '生成合成内容标识', '内容标识', 'AIGC', 'AI 生成内容'],
  anthro_selfcheck: ['拟人化', '情感陪伴', '角色扮演', '虚拟人'],
  anthro_assess: ['拟人化', '情感陪伴', '角色扮演'],
  privacy_policy: ['个人信息', '隐私政策', 'App 违法违规收集', 'SDK'],
  pia: ['个人信息保护影响评估', '敏感个人信息', '个人信息保护'],
  cross_border: ['数据出境', '跨境', '个人信息出境', '标准合同'],
  minor_protect: ['未成年人', '防沉迷', '未成年人模式'],
};

const NAME = new Map(CATALOG.map((c) => [c.id, c.name]));
export const itemName = (id: string): string => NAME.get(id) ?? id;

/** 新规与产品的关联：返回命中的适用事项（id）和命中的词；没有命中时为空 */
export function regHits(text: string, result: AssessResult | null): { items: string[]; terms: string[] } {
  if (!result) return { items: [], terms: [] };
  const hay = text.toLowerCase();
  const items: string[] = [];
  const terms = new Set<string>();
  for (const it of result.items) {
    if (it.level === 'na') continue;
    const hit = (REG_TERMS[it.id] ?? []).filter((t) => hay.includes(t.toLowerCase()));
    if (!hit.length) continue;
    items.push(it.id);
    for (const t of hit) terms.add(t);
  }
  return { items, terms: [...terms] };
}

export const WATCH_LIMITS = { terms: 10, min: 2, max: 30 };

/** 关注词：去空白、去重（不分大小写），每个 2–30 字，最多 10 个；不合法时报错 */
export function normWatch(x: unknown): string[] {
  if (!Array.isArray(x)) throw new Error('关注词须为数组');
  const out: string[] = [];
  const seen = new Set<string>();
  for (const v of x) {
    if (typeof v !== 'string') throw new Error('关注词须为文字');
    const t = v.replace(/\s+/g, ' ').trim();
    if (!t) continue;
    const n = [...t].length;
    if (n < WATCH_LIMITS.min || n > WATCH_LIMITS.max) throw new Error(`每个关注词 ${WATCH_LIMITS.min}–${WATCH_LIMITS.max} 字`);
    const k = t.toLowerCase();
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(t);
  }
  if (out.length > WATCH_LIMITS.terms) throw new Error(`关注词最多 ${WATCH_LIMITS.terms} 个`);
  return out;
}

/** 英文词按词边界匹配（避免 Notion 命中 Notional），中文按子串 */
export function watchHits(text: string, terms: string[]): string[] {
  return terms.filter((t) => {
    if (/^[\x20-\x7e]+$/.test(t)) {
      const esc = t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      return new RegExp(`(?<![A-Za-z0-9])${esc}(?![A-Za-z0-9])`, 'i').test(text);
    }
    return text.includes(t);
  });
}

export const RISK_HEADING = '## 合规风险与上线前事项';

/**
 * 合规判定写回 PRD 的段落：必须办、可能需要的事项及依据，加上判定说明。
 * 用判定时间标注，方便看出是否过期；不含 URL（文档规则不允许 URL）
 */
export function riskSection(result: AssessResult, assessedAt: number, product: string): string {
  const line = (id: string, reasons: string[]) => `- ${itemName(id)}${reasons.length ? `：${reasons.slice(0, 2).join('；')}` : ''}`;
  const req = result.items.filter((i) => i.level === 'required');
  const maybe = result.items.filter((i) => i.level === 'maybe');
  const date = new Date(assessedAt + 8 * 3600_000).toISOString().slice(0, 10);
  const parts = [RISK_HEADING, `来自「合规」页对「${product}」的自查（${date}，规则版本 ${result.version}），以属地主管部门口径为准。`];
  parts.push('### 必须办理', ...(req.length ? req.map((i) => line(i.id, i.reasons)) : ['- 无']));
  if (maybe.length) parts.push('### 可能需要（建议咨询属地主管部门）', ...maybe.map((i) => line(i.id, i.reasons)));
  if (result.social.value) parts.push(`- 具有舆论属性或社会动员能力：${result.social.reason}`);
  for (const n of result.notes) parts.push(`- 说明：${n}`);
  return parts.join('\n');
}

/** 把段落写进文档：已有同名小节时整节替换，否则放到「## 出处」之前（没有出处时放在末尾） */
export function upsertSection(doc: string, section: string): string {
  const lines = doc.replace(/\s+$/, '').split('\n');
  const head = section.split('\n')[0].trim();
  const at = lines.findIndex((l) => l.trim() === head);
  if (at >= 0) {
    const end = lines.findIndex((l, i) => i > at && /^##\s/.test(l));
    return [...lines.slice(0, at), ...section.split('\n'), ...(end < 0 ? [] : ['', ...lines.slice(end)])].join('\n');
  }
  const src = lines.findIndex((l) => l.trim() === '## 出处');
  if (src >= 0) return [...lines.slice(0, src), ...section.split('\n'), '', ...lines.slice(src)].join('\n');
  return `${lines.join('\n')}\n\n${section}`;
}
