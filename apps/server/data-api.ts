// 「情报 → 数据」接口：七要素指标视图、手动更新、导出。调用方已完成登录与同源校验
import type http from 'node:http';
import type { DB } from '../../packages/core/db.ts';
import type { DataMonitor } from '../../packs/data/service.ts';
import { beijingDate } from '../../packs/data/service.ts';
import { insightsView } from '../../packs/data/insights.ts';
import { dataView, exportCsv, exportRows } from '../../packs/data/store.ts';
import { HttpError, contentDisposition, sendJson } from './http.ts';

export interface DataDeps {
  db: DB;
  monitor: DataMonitor;
  /** 模型可用时，数据更新后还没刷新的分析照常显示（标「待刷新」）；不可用时改显示数据要点 */
  llmEnabled: boolean;
}

function send(res: http.ServerResponse, body: string, type: string, name: string): void {
  const data = Buffer.from(body);
  res.writeHead(200, { 'content-type': type, 'cache-control': 'no-store', 'content-disposition': contentDisposition(name, false), 'content-length': data.length });
  res.end(data);
}

export async function handleDataApi(deps: DataDeps, _req: http.IncomingMessage, res: http.ServerResponse, method: string, url: URL): Promise<boolean> {
  const p = url.pathname;
  if (p === '/api/data' && method === 'GET') {
    const thisYear = Number(beijingDate(Date.now()).slice(0, 4));
    const raw = url.searchParams.get('year');
    const year = raw ? Number(raw) : thisYear;
    if (!Number.isInteger(year) || year < 2000 || year > thisYear) throw new HttpError(400, '年份不对');
    sendJson(res, 200, {
      ...dataView(deps.db, year, deps.monitor.sources),
      insights: insightsView(deps.db, year, { modelOk: deps.llmEnabled }),
      llm: deps.llmEnabled,
      state: deps.monitor.state,
    });
    return true;
  }
  if (p === '/api/data/run' && method === 'POST') {
    if (deps.monitor.state.running) {
      sendJson(res, 202, { message: '数据更新已在进行' });
      return true;
    }
    void deps.monitor.run({ force: true }).catch((e) => console.error('[data] 手动更新出错', e));
    sendJson(res, 202, { message: '已开始更新' });
    return true;
  }
  if (p === '/api/data/export' && method === 'GET') {
    const format = url.searchParams.get('format') ?? 'csv';
    const day = beijingDate(Date.now());
    if (format === 'csv') send(res, exportCsv(deps.db), 'text/csv; charset=utf-8', `七要素数据-${day}.csv`);
    else if (format === 'json') send(res, JSON.stringify({ exportedAt: new Date().toISOString(), insights: { year: Number(day.slice(0, 4)), byFactor: insightsView(deps.db, Number(day.slice(0, 4)), { modelOk: deps.llmEnabled }) }, rows: exportRows(deps.db) }, null, 2), 'application/json; charset=utf-8', `七要素数据-${day}.json`);
    else throw new HttpError(400, '格式只支持 csv 或 json');
    return true;
  }
  return false;
}
