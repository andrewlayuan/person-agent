// 产品评审的取证适配：七要素官方数据、用户指定的网页。advisor 只通过 hooks 调用这里，不直接依赖数据模块和网络
import type { DB } from '../../packages/core/db.ts';
import { htmlToText } from '../../packages/core/feed.ts';
import { allowHost, assertPublicAndRobotsAllowed, politeFetch } from '../../packages/core/net.ts';
import { cleanMarkdown } from '../../packages/core/reach.ts';
import type { Reach } from '../../packages/core/reach.ts';
import { INDICATOR_BY_ID } from '../data/catalog.ts';
import { factOf, factText } from '../data/insights.ts';
import { seriesOf } from '../data/store.ts';
import { EVIDENCE_LIMITS } from './evidence.ts';
import type { EvidenceDraft } from './evidence.ts';

/** 已有数据的指标（id、名称、单位），供选指标步骤挑选 */
export function dataCatalog(db: DB): { id: string; label: string }[] {
  const ids = (db.prepare('SELECT DISTINCT indicator FROM data_points').all() as { indicator: string }[]).map((r) => r.indicator);
  return ids
    .map((id) => INDICATOR_BY_ID.get(id))
    .filter((d): d is NonNullable<typeof d> => Boolean(d))
    .map((d) => ({ id: d.id, label: d.unit ? `${d.label}（${d.unit}）` : d.label }));
}

/** 指标的最新事实（取该指标最新一期所在的年份），一条指标一条证据；没有数据的跳过 */
export function dataEvidence(db: DB, ids: string[]): EvidenceDraft[] {
  const out: EvidenceDraft[] = [];
  for (const id of ids.slice(0, EVIDENCE_LIMITS.data)) {
    const def = INDICATOR_BY_ID.get(id);
    if (!def) continue;
    const list = seriesOf(db, id);
    const last = list.at(-1);
    if (!last) continue;
    const f = factOf(def, list, Number(last.period.slice(0, 4)));
    if (!f) continue;
    out.push({
      kind: 'data',
      title: def.label,
      source: last.sources.map((s) => s.label).join('、'),
      date: f.latest.label,
      url: last.sources[0]?.url ?? '',
      text: factText(f).replace(/\n\s*/g, ' ').replace(/^-\s*/, ''),
      indicator: id,
    });
  }
  return out;
}

const titleOf = (html: string) => (html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] ?? '').replace(/\s+/g, ' ').trim();

/**
 * 读取用户指定的网页（竞品官网、应用商店页）。Agent-Reach 可用时交给它读（先查 robots.txt 和内网）；
 * 否则直接抓取：把该域名加入外发白名单后走 politeFetch（同样受 robots.txt、限速和大小上限约束）。
 */
export function webReader(reach: Pick<Reach, 'enabled' | 'run'> | null): (url: string) => Promise<{ title: string; text: string }> {
  return async (url) => {
    let title = '';
    let text = '';
    if (reach?.enabled) {
      await assertPublicAndRobotsAllowed(url);
      const items = await reach.run(['web', 'read', url], 60000);
      title = items[0]?.title ?? '';
      text = cleanMarkdown(items[0]?.text ?? '', 20000);
    } else {
      allowHost(new URL(url).hostname);
      const r = await politeFetch(url);
      if (r.status >= 400) throw new Error(`HTTP ${r.status}`);
      title = titleOf(r.text);
      text = /html/i.test(r.contentType) || /<html/i.test(r.text.slice(0, 2000)) ? htmlToText(r.text, 20000) : r.text.slice(0, 20000);
    }
    text = text.replace(/^[ \t]*•[ \t]*$/gm, '').replace(/\n{3,}/g, '\n\n').trim();
    if (!text) throw new Error('页面没有可读的正文');
    return { title, text };
  };
}
