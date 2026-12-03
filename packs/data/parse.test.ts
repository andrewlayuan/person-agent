// 解析器夹具取自 2026 年官方发布的原文（经 pageText 压成一行后的样子）
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { catalogErrors } from './catalog.ts';
import {
  csvRow, nbsKind, pageText, parseFxMonth, parseLinks, parseLpr, parseMeeRelease, parseMofRelease, parseNbsRelease, parseOecdCpi, parseWorldBank,
  previousMonth, splitShare, titleCumPeriod, titleMonth,
} from './parse.ts';
import type { Obs } from './parse.ts';

const val = (obs: Obs[], id: string, period?: string) => obs.find((o) => o.indicator === id && (!period || o.period === period))?.value;

test('目录：维度引用的指标都存在，每个指标都挂在维度下', () => {
  assert.deepEqual(catalogErrors(), []);
});

test('pageText：去标签、脚本、注释，解码实体，删空白', () => {
  const html = '<html><script>var x="9.9%"</script><style>p{}</style><!-- 1.0% --><p>10月份，全国城镇调查失业率为<span>5.1</span>%，</p>&nbsp;R&amp;D&#65288;</html>';
  assert.equal(pageText(html), '10月份，全国城镇调查失业率为5.1%，R&D（');
});

test('parseLinks：只认 tYYYYMMDD_数字.html，取 title 属性，同一链接取完整标题', () => {
  const html = `
    <a href="./202611/t20261116_1961234.html" title="10月份国民经济运行总体平稳、向新向优">10月份国民经济运行...</a>
    <a href="./202611/t20261116_1961234.html">10月份国民经济运行...</a>
    <a href="https://www.stats.gov.cn/xxgk/t20230101_1.html">联系我们</a>
    <a href="/sj/zxfb/index_1.html">下一页</a>
    <a href="javascript:void(0)">x</a>`;
  const ls = parseLinks(html, 'https://www.stats.gov.cn/sj/zxfb/');
  assert.equal(ls.length, 2);
  assert.deepEqual(ls[0], { url: 'https://www.stats.gov.cn/sj/zxfb/202611/t20261116_1961234.html', title: '10月份国民经济运行总体平稳、向新向优', date: '2026-11-16' });
  assert.equal(ls[1].date, '2023-01-01', '页脚链接也带日期，由 crawl 的 within 目录过滤');
});

test('标题里的期', () => {
  assert.deepEqual(titleMonth('2026年10月份居民消费价格同比上涨0.7%'), { year: 2026, month: 10 });
  assert.deepEqual(titleMonth('2026年1—2月份全国固定资产投资同比增长1.8%'), { year: 2026, month: 2 });
  assert.equal(titleMonth('2026年上半年社会消费品零售总额增长1.3%'), null);
  assert.deepEqual(titleCumPeriod('2026年上半年社会消费品零售总额增长1.3%'), { year: 2026, month: 6 });
  assert.deepEqual(titleCumPeriod('2026年前三季度财政收支情况'), { year: 2026, month: 9 });
  assert.deepEqual(titleCumPeriod('2026年1-10月财政收支情况'), { year: 2026, month: 10 });
  assert.deepEqual(titleCumPeriod('2025年全国固定资产投资基本情况'), { year: 2025, month: 12 });
  assert.deepEqual(previousMonth('2026-01-19'), { year: 2025, month: 12 });
  assert.deepEqual(previousMonth('2026-11-16'), { year: 2026, month: 10 });
});

test('nbsKind：月度、季度、年度国民经济稿都认，专项发布不误认', () => {
  const cases: [string, string | null][] = [
    ['10月份国民经济运行总体平稳、向新向优', 'summary'],
    ['1—2月份国民经济起步有力、开局良好', 'summary'],
    ['上半年经济运行在合理区间 新动能快速成长', 'summary'],
    ['前三季度经济运行总体平稳 高质量发展取得新成效', 'summary'],
    ['2025年经济发展向新向优 预期目标圆满实现', 'summary'],
    ['2025年经济发展新动能指数增长12.5%', null],
    ['2026年三季度全国规模以上工业产能利用率为73.1%', null],
    ['2026年三季度国内生产总值初步核算结果', null],
    ['中华人民共和国2025年国民经济和社会发展统计公报', 'gb'],
    ['2026年10月份居民消费价格同比上涨0.7%', 'cpi'],
    ['2026年3月份工业生产者出厂价格同比由降转涨 环比涨幅扩大', 'ppi'],
    ['2026年11月份中国采购经理指数运行情况', 'pmi'],
    ['2026年前三季度居民收入和消费支出情况', 'income'],
    ['2026年10月份能源生产情况', 'energy'],
    ['2026年10月份70个大中城市商品住宅销售价格变动情况', null],
  ];
  for (const [t, k] of cases) assert.equal(nbsKind(t), k, t);
});

test('国民经济运行（月度）：发布日期的上月；就业、工时、外贸、网上零售占比', () => {
  const text =
    '10月份，全国规模以上工业增加值同比增长4.8%，环比增长0.3%。' +
    '1—10月份，社会消费品零售总额416464亿元，同比增长3.7%。其中，网上商品零售额107274亿元，增长2.0%。10月份，社会消费品零售总额46463亿元，同比增长0.4%；' +
    '服务零售额同比增长5.0%。1—10月份，全国固定资产投资（不含农户）364824亿元，同比下降8.1%；高技术产业投资同比增长4.0%，' +
    '1—10月份，货物进出口总额448100亿元，同比增长20.0%。其中，出口259866亿元，增长17.6%；进口188234亿元，增长23.6%。' +
    '10月份，全国城镇调查失业率为5.1%，比上月下降0.1个百分点。全国企业就业人员周平均工作时间为48.3小时。' +
    '10月份，全国居民消费价格（CPI）同比上涨0.7%，环比持平。10月份，制造业采购经理指数为49.0%。';
  const r = parseNbsRelease('summary', '10月份国民经济运行总体平稳、向新向优', text, '2026-11-16');
  assert.equal(r.source, 'nbs-sum');
  const o = r.obs;
  assert.ok(o.every((x) => x.period === '2026-10'));
  assert.equal(val(o, 'ip_yoy'), 4.8);
  assert.equal(val(o, 'retail_yoy'), 0.4, '取当月数，不取 1—10 月累计');
  assert.equal(val(o, 'fai_yoy'), -8.1);
  assert.equal(val(o, 'export_yoy'), 17.6);
  assert.equal(val(o, 'import_yoy'), 23.6);
  assert.equal(val(o, 'trade_balance'), 259866 - 188234);
  assert.equal(val(o, 'online_share'), 25.8);
  assert.equal(val(o, 'unemployment'), 5.1);
  assert.equal(val(o, 'work_hours'), 48.3);
  assert.equal(val(o, 'cpi_yoy'), 0.7);
  assert.equal(val(o, 'pmi_mfg'), 49.0);
  assert.equal(val(o, 'gdp_yoy'), undefined, '月度稿没有 GDP');
  assert.match(o.find((x) => x.indicator === 'unemployment')!.snippet, /全国城镇调查失业率为5\.1%/);
  const ip = parseNbsRelease('ip', '2026年1—2月份规模以上工业增加值增长6.3%', '小中大|分享到：1—2月份，规模以上工业增加值同比实际增长6.3%（增加值', '2026-03-16').obs;
  assert.equal(ip[0].snippet, '1—2月份，规模以上工业增加值同比实际增长6.3%（增加值', '片段不带页面上的「分享到」');
});

test('国民经济运行（1—2 月）：CPI 拆出 1 月、2 月，合并平均数不当 2 月数', () => {
  const text =
    '1—2月份，全国规模以上工业增加值同比增长6.3%。1—2月份，全国居民消费价格（CPI）同比上涨0.8%，其中1月份上涨0.2%，2月份上涨1.3%。分类别看，1—2月份，食品烟酒价格同比上涨0.6%。';
  const o = parseNbsRelease('summary', '1—2月份国民经济起步有力、开局良好', text, '2026-03-16').obs;
  assert.equal(val(o, 'cpi_yoy', '2026-02'), 1.3);
  assert.equal(val(o, 'cpi_yoy', '2026-01'), 0.2);
  assert.equal(val(o, 'ip_yoy', '2026-02'), 6.3, '工业只发布 1—2 月合并数，记在 2 月');
});

test('国民经济运行（季度）：GDP 只在季末月取', () => {
  const text = '初步核算，前三季度国内生产总值1071071亿元，按不变价格计算，同比增长4.6%。9月份，全国城镇调查失业率为5.2%，';
  const o = parseNbsRelease('summary', '前三季度经济运行总体平稳 高质量发展取得新成效', text, '2026-10-19').obs;
  assert.equal(val(o, 'gdp_yoy', '2026-09'), 4.6);
  assert.equal(val(o, 'unemployment', '2026-09'), 5.2);
  const wrong = parseNbsRelease('summary', 'x', text, '2026-11-16').obs;
  assert.equal(val(wrong, 'gdp_yoy'), undefined, '期对不上季末时不取');
});

test('价格、工业、能源月度发布', () => {
  const ppi = parseNbsRelease('ppi', '2026年3月份工业生产者出厂价格同比由降转涨 环比涨幅扩大', '3月份，全国工业生产者出厂价格同比由上月下降0.9%转为上涨0.5%；环比上涨1.0%。', '2026-04-10');
  assert.deepEqual(ppi.obs.map((x) => [x.indicator, x.period, x.value]), [['ppi_yoy', '2026-03', 0.5]], '「由上月…转为…」取转为后的当月数');
  const ppi2 = parseNbsRelease('ppi', '2026年10月份工业生产者出厂价格', '2026年10月份，全国工业生产者出厂价格同比下降2.1%，环比上涨0.1%。', '2026-11-10');
  assert.equal(val(ppi2.obs, 'ppi_yoy', '2026-10'), -2.1);
  const cpi = parseNbsRelease('cpi', '2026年10月份居民消费价格同比上涨0.7%', '10月份，全国居民消费价格同比持平。…其中：不包括食品和能源0.00.81.1按', '2026-11-10');
  assert.equal(val(cpi.obs, 'cpi_yoy'), 0);
  assert.equal(val(cpi.obs, 'cpi_core_yoy'), 0.8);
  const en = parseNbsRelease(
    'energy',
    '2026年10月份能源生产情况',
    '10月份，规上工业原煤产量3.8亿吨，同比下降5.8%，降幅比上月收窄。1—10月份，规上工业原煤产量39.1亿吨，同比增长1.0%。规上工业太阳能发电增长31.0%，',
    '2026-11-14',
  );
  assert.equal(val(en.obs, 'coal_yoy'), -5.8, '取当月，不取累计');
  assert.equal(val(en.obs, 'solar_yoy'), 31);
  const retail = parseNbsRelease('retail', '2026年上半年社会消费品零售总额增长1.3%', '6月份，社会消费品零售总额42287亿元，同比增长0.9%。', '2026-07-15');
  assert.equal(val(retail.obs, 'retail_yoy', '2026-06'), 0.9, '季度稿标题只有累计期');
  const fai = parseNbsRelease('fai', '2025年全国固定资产投资基本情况', '2025年，全国固定资产投资（不含农户）481234亿元，比上年下降3.2%。', '2026-01-19');
  assert.equal(val(fai.obs, 'fai_yoy', '2025-12'), -3.2);
});

test('PMI：当月数与表里近 13 个月的历史', () => {
  const text = '11月份，制造业采购经理指数（PMI）为49.4%，比上月上升0.4个百分点。非制造业商务活动指数为50.1%。中国制造业PMI及构成指数（经季节调整）单位：%PMI2025年11月49.22025年12月50.12026年1月49.3';
  const o = parseNbsRelease('pmi', '2026年11月份中国采购经理指数运行情况', text, '2026-11-30').obs;
  assert.equal(val(o, 'pmi_mfg', '2026-11'), 49.4);
  assert.equal(val(o, 'pmi_nonmfg', '2026-11'), 50.1);
  assert.equal(val(o, 'pmi_mfg', '2025-12'), 50.1);
  assert.equal(val(o, 'pmi_mfg', '2026-01'), 49.3);
});

test('居民收入：累计期、实际增速、中位数比、城乡比、储蓄率', () => {
  const text =
    '前三季度，全国居民人均可支配收入34230元，比上年同期名义增长5.3%，扣除价格因素，实际增长4.4%。分城乡看，城镇居民人均可支配收入44500元，农村居民人均可支配收入17900元。' +
    '前三季度，全国居民人均可支配收入中位数28388元，增长4.6%，中位数是平均数的82.9%。前三季度，全国居民人均消费支出22354元，比上年同期名义增长4.0%。';
  const o = parseNbsRelease('income', '2026年前三季度居民收入和消费支出情况', text, '2026-10-19').obs;
  assert.ok(o.every((x) => x.period === '2026-09'));
  assert.equal(val(o, 'income_pc'), 34230);
  assert.equal(val(o, 'income_real_yoy'), 4.4);
  assert.equal(val(o, 'income_median_ratio'), 82.9);
  assert.equal(val(o, 'urban_rural_ratio'), 2.49);
  assert.equal(val(o, 'saving_rate'), 34.7);
});

test('统计公报：人口、城镇化率、出生率、R&D、65 岁占比（表格里数和占比粘连）', () => {
  const text =
    '年末全国人口[5]140489万人，比上年末减少339万人。其中：65周岁及以上2236515.9年末全国常住人口城镇化率为67.89%，出生人口792万人，出生率为5.63‰；' +
    '全年研究与试验发展（R&D）经费支出39262亿元，比上年增长8.1%，与国内生产总值之比为2.80%，';
  const o = parseNbsRelease('gb', '中华人民共和国2025年国民经济和社会发展统计公报', text, '2026-02-28').obs;
  assert.ok(o.every((x) => x.period === '2025'));
  assert.equal(val(o, 'population'), 140489);
  assert.equal(val(o, 'urbanization'), 67.89);
  assert.equal(val(o, 'birth_rate'), 5.63);
  assert.equal(val(o, 'rd_gdp'), 2.8);
  assert.equal(val(o, 'age65_share'), 15.9);
  assert.equal(splitShare('2236515.9', 140489), 15.9);
  assert.equal(splitShare('123', 140489), null);
});

test('财政部：累计同比与收支差', () => {
  const text = '1-10月，全国一般公共预算收入195671亿元，同比增长4.9%。其中，全国税收收入160000亿元，同比增长3.0%。4.个人所得税16428亿元，同比增长22.9%。1-10月，全国一般公共预算支出228042亿元，同比增长1%。科学技术支出8000亿元，同比下降1.5%。';
  const o = parseMofRelease('2026年1-10月财政收支情况', text);
  assert.ok(o.every((x) => x.period === '2026-10'));
  assert.equal(val(o, 'fiscal_rev_yoy'), 4.9);
  assert.equal(val(o, 'pit_yoy'), 22.9);
  assert.equal(val(o, 'fiscal_exp_yoy'), 1);
  assert.equal(val(o, 'sci_exp_yoy'), -1.5);
  assert.equal(val(o, 'fiscal_balance'), 195671 - 228042);
  assert.deepEqual(parseMofRelease('关于做好财政工作的通知', text), []);
});

test('生态环境部：只取标题所指月份', () => {
  const text = '1—10月，全国339个地级及以上城市平均空气质量优良天数比例为87.0%。10月，全国339个地级及以上城市平均空气质量优良天数比例为90.1%，同比下降1.2个百分点。10月，全国339个地级及以上城市PM2.5平均浓度为23.4微克/立方米';
  const o = parseMeeRelease('生态环境部公布2026年10月全国环境空气质量状况', text);
  assert.equal(val(o, 'aqi_good', '2026-10'), 90.1);
  assert.equal(val(o, 'pm25', '2026-10'), 23.4);
});

test('中国货币网：LPR、汇率月均', () => {
  const lpr = parseLpr({ records: [{ showDateCN: '2026-10-20', '1Y': '3.00', '5Y': '3.50' }, { showDateCN: 'x', '1Y': '1' }] });
  assert.deepEqual(lpr.map((x) => [x.indicator, x.period, x.value]), [['lpr_1y', '2026-10', 3], ['lpr_5y', '2026-10', 3.5]]);
  const fx = parseFxMonth({ records: [{ date: '2026-10-09', values: ['7.1000'] }, { date: '2026-10-08', values: ['7.1100'] }, { date: '2026-09-30', values: ['9'] }] }, '2026-10');
  assert.equal(fx.length, 1);
  assert.equal(fx[0].value, 7.105);
  assert.match(fx[0].snippet, /2026-10-08 至 2026-10-09 共 2 个交易日/);
  assert.deepEqual(parseFxMonth({ records: [] }, '2026-10'), []);
});

test('世界银行与 OECD', () => {
  const wb = parseWorldBank([{ page: 1 }, [{ date: '2024', value: 1408975000, indicator: { value: 'Population, total' } }, { date: '2025', value: null }]], 'population', 1e-4);
  assert.deepEqual(wb.map((x) => [x.period, x.value]), [['2024', 140897.5]]);
  assert.throws(() => parseWorldBank([{ message: [{ value: 'Invalid value' }] }], 'x'), /Invalid value/);
  const csv = 'STRUCTURE,"Reference area, label",TIME_PERIOD,OBS_VALUE\r\nDF,"China, People\'s Republic of",2026-09,0.3\r\nDF,"China",2026-10,\r\n';
  assert.deepEqual(parseOecdCpi(csv).map((x) => [x.period, x.value]), [['2026-09', 0.3]]);
  assert.deepEqual(csvRow('a,"b,""c""",d'), ['a', 'b,"c"', 'd']);
  assert.throws(() => parseOecdCpi('<html>error</html>'), /不是预期的 CSV/);
});
