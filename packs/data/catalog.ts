// 「情报 → 数据」的指标目录：七要素 → 维度（来自读者给的七要素框架）→ 指标。
// 能从官方渠道按期取到数值的维度挂指标；没有官方量化数据的维度写明原因，不编造代理数据。

/** 数据来源。同一指标有多个来源时按 Indicator.sources 的顺序取主值，其余用于交叉验证 */
export type SourceId = 'nbs' | 'nbs-sum' | 'nbs-gb' | 'mof' | 'mee' | 'cfets' | 'wb' | 'oecd';

export const SOURCE_LABELS: Record<SourceId, string> = {
  nbs: '国家统计局·专项发布',
  'nbs-sum': '国家统计局·国民经济运行',
  'nbs-gb': '国家统计局·统计公报',
  mof: '财政部·财政收支情况',
  mee: '生态环境部·空气质量状况',
  cfets: '中国货币网（外汇交易中心）',
  wb: '世界银行',
  oecd: 'OECD',
};

export type Freq = 'month' | 'quarter' | 'year';

export interface Indicator {
  id: string;
  label: string;
  unit: string;
  /** month：期 = YYYY-MM；quarter：期 = 季末月 YYYY-03/06/09/12；year：期 = YYYY */
  freq: Freq;
  /** 年初至当期的累计值（1—2 月合并发布的记在 2 月） */
  cum?: boolean;
  sources: SourceId[];
  /** 合理范围，超出视为解析错误，不入库 */
  range: [number, number];
  /** 交叉验证容差：绝对值（默认 0.05，即一位小数四舍五入的差）；tolRel 为相对值 */
  tol?: number;
  tolRel?: number;
  decimals?: number;
  /** 计算方法、口径说明 */
  note?: string;
  /** 当期值随日更新（如月均价的当月），不作为分析总结「数据截至」的依据 */
  live?: boolean;
}

export interface Dimension {
  name: string;
  indicators?: string[];
  /** 没有官方量化数据，或指标只是代理时的说明 */
  note?: string;
}

export interface Factor {
  id: string;
  label: string;
  dims: Dimension[];
}

const pct = (lo = -50, hi = 100): [number, number] => [lo, hi];

export const INDICATORS: Indicator[] = [
  // ---------- 人口 ----------
  { id: 'population', label: '年末全国人口', unit: '万人', freq: 'year', sources: ['nbs-gb', 'wb'], range: [100000, 200000], tolRel: 0.005, decimals: 0, note: '统计局为年末常住人口，世界银行为年中估计，相差 0.5% 以内视为一致' },
  { id: 'pop_density', label: '人口密度', unit: '人/平方公里', freq: 'year', sources: ['wb'], range: [10, 1000], decimals: 1 },
  { id: 'urbanization', label: '常住人口城镇化率', unit: '%', freq: 'year', sources: ['nbs-gb'], range: [20, 100], decimals: 2 },
  { id: 'age65_share', label: '65 岁及以上人口占比', unit: '%', freq: 'year', sources: ['nbs-gb'], range: [0, 60], decimals: 1 },
  { id: 'age0_14_share', label: '0–14 岁人口占比', unit: '%', freq: 'year', sources: ['wb'], range: [0, 60], decimals: 1 },
  { id: 'birth_rate', label: '出生率', unit: '‰', freq: 'year', sources: ['nbs-gb'], range: [0, 40], decimals: 2 },
  { id: 'fertility', label: '总和生育率', unit: '孩/妇女', freq: 'year', sources: ['wb'], range: [0, 8], decimals: 2 },
  { id: 'income_pc', label: '居民人均可支配收入', unit: '元', freq: 'quarter', cum: true, sources: ['nbs'], range: [1000, 500000], decimals: 0 },
  { id: 'income_real_yoy', label: '人均可支配收入实际增长', unit: '%', freq: 'quarter', cum: true, sources: ['nbs'], range: pct(-30, 40), decimals: 1 },
  { id: 'income_median_ratio', label: '收入中位数 / 平均数', unit: '%', freq: 'quarter', cum: true, sources: ['nbs'], range: [30, 100], decimals: 1, note: '越低说明收入越向高收入人群集中' },
  { id: 'urban_rural_ratio', label: '城乡居民收入比', unit: '倍', freq: 'quarter', cum: true, sources: ['nbs'], range: [1, 6], decimals: 2, note: '城镇居民人均可支配收入 ÷ 农村居民人均可支配收入' },
  { id: 'gini', label: '基尼系数', unit: '', freq: 'year', sources: ['wb'], range: [15, 80], decimals: 1, note: '世界银行口径（0–100）' },

  // ---------- 经济 ----------
  { id: 'gdp_yoy', label: 'GDP 实际增速', unit: '%', freq: 'quarter', cum: true, sources: ['nbs-sum'], range: pct(-30, 40), decimals: 1 },
  { id: 'ip_yoy', label: '规上工业增加值同比', unit: '%', freq: 'month', sources: ['nbs', 'nbs-sum'], range: pct(-40, 60), decimals: 1 },
  { id: 'pmi_mfg', label: '制造业 PMI', unit: '%', freq: 'month', sources: ['nbs', 'nbs-sum'], range: [20, 80], decimals: 1, note: '50 为荣枯线' },
  { id: 'pmi_nonmfg', label: '非制造业商务活动指数', unit: '%', freq: 'month', sources: ['nbs'], range: [20, 80], decimals: 1, note: '50 为荣枯线' },
  { id: 'retail_yoy', label: '社会消费品零售总额同比', unit: '%', freq: 'month', sources: ['nbs', 'nbs-sum'], range: pct(-40, 60), decimals: 1 },
  { id: 'fai_yoy', label: '固定资产投资累计同比', unit: '%', freq: 'month', cum: true, sources: ['nbs', 'nbs-sum'], range: pct(-40, 60), decimals: 1 },
  { id: 'cpi_yoy', label: 'CPI 同比', unit: '%', freq: 'month', sources: ['nbs', 'nbs-sum', 'oecd'], range: pct(-15, 30), decimals: 1 },
  { id: 'cpi_core_yoy', label: '核心 CPI 同比', unit: '%', freq: 'month', sources: ['nbs'], range: pct(-15, 30), decimals: 1, note: '不包括食品和能源' },
  { id: 'ppi_yoy', label: 'PPI 同比', unit: '%', freq: 'month', sources: ['nbs'], range: pct(-30, 40), decimals: 1 },
  { id: 'saving_rate', label: '居民储蓄率（估算）', unit: '%', freq: 'quarter', cum: true, sources: ['nbs'], range: [0, 90], decimals: 1, note: '1 − 人均消费支出 ÷ 人均可支配收入，按统计局住户调查计算' },
  { id: 'gross_saving_gdp', label: '国内总储蓄率', unit: '% GDP', freq: 'year', sources: ['wb'], range: [0, 90], decimals: 1 },
  { id: 'lpr_1y', label: '1 年期 LPR', unit: '%', freq: 'month', sources: ['cfets'], range: [0, 15], decimals: 2 },
  { id: 'lpr_5y', label: '5 年期以上 LPR', unit: '%', freq: 'month', sources: ['cfets'], range: [0, 15], decimals: 2 },
  { id: 'deposit_rate', label: '存款利率', unit: '%', freq: 'year', sources: ['wb'], range: [0, 20], decimals: 2 },
  { id: 'tax_rev_yoy', label: '全国税收收入累计同比', unit: '%', freq: 'month', cum: true, sources: ['mof'], range: pct(-60, 80), decimals: 1 },
  { id: 'tax_gdp', label: '税收收入占 GDP', unit: '%', freq: 'year', sources: ['wb'], range: [0, 60], decimals: 1 },
  { id: 'fiscal_rev_yoy', label: '一般公共预算收入累计同比', unit: '%', freq: 'month', cum: true, sources: ['mof'], range: pct(-60, 80), decimals: 1 },
  { id: 'fiscal_exp_yoy', label: '一般公共预算支出累计同比', unit: '%', freq: 'month', cum: true, sources: ['mof'], range: pct(-60, 80), decimals: 1 },
  { id: 'fiscal_balance', label: '一般公共预算收支差额', unit: '亿元', freq: 'month', cum: true, sources: ['mof'], range: [-500000, 500000], decimals: 0, note: '收入 − 支出，负数为赤字（不含调入资金与结转结余）' },
  { id: 'trade_balance', label: '货物贸易差额', unit: '亿元', freq: 'month', cum: true, sources: ['nbs-sum'], range: [-300000, 300000], decimals: 0, note: '出口 − 进口（人民币计价），正数为顺差' },
  { id: 'current_account_gdp', label: '经常账户差额占 GDP', unit: '%', freq: 'year', sources: ['wb'], range: [-30, 30], decimals: 1 },

  // ---------- 政策法律 ----------
  { id: 'pit_yoy', label: '个人所得税累计同比', unit: '%', freq: 'month', cum: true, sources: ['mof'], range: pct(-80, 120), decimals: 1 },
  { id: 'cit_yoy', label: '企业所得税累计同比', unit: '%', freq: 'month', cum: true, sources: ['mof'], range: pct(-80, 120), decimals: 1 },

  // ---------- 社会文化环境 ----------
  { id: 'unemployment', label: '全国城镇调查失业率', unit: '%', freq: 'month', sources: ['nbs-sum'], range: [0, 30], decimals: 1 },
  { id: 'work_hours', label: '企业就业人员周平均工作时间', unit: '小时', freq: 'month', sources: ['nbs-sum'], range: [20, 80], decimals: 1 },
  { id: 'emp_services', label: '服务业就业占比', unit: '%', freq: 'year', sources: ['wb'], range: [0, 100], decimals: 1, note: '国际劳工组织模型估计' },
  { id: 'emp_industry', label: '工业就业占比', unit: '%', freq: 'year', sources: ['wb'], range: [0, 100], decimals: 1, note: '国际劳工组织模型估计' },
  { id: 'emp_agri', label: '农业就业占比', unit: '%', freq: 'year', sources: ['wb'], range: [0, 100], decimals: 1, note: '国际劳工组织模型估计' },
  { id: 'tertiary_enroll', label: '高等教育毛入学率', unit: '%', freq: 'year', sources: ['wb'], range: [0, 150], decimals: 1 },
  { id: 'social_exp_yoy', label: '社会保障和就业支出累计同比', unit: '%', freq: 'month', cum: true, sources: ['mof'], range: pct(-60, 80), decimals: 1 },
  { id: 'online_share', label: '实物商品网上零售额占社零比重', unit: '%', freq: 'month', cum: true, sources: ['nbs-sum'], range: [0, 80], decimals: 1, note: '网上商品零售额 ÷ 社会消费品零售总额（均为年初累计）' },
  { id: 'service_retail_yoy', label: '服务零售额累计同比', unit: '%', freq: 'month', cum: true, sources: ['nbs-sum'], range: pct(-40, 60), decimals: 1 },
  { id: 'female_lfp', label: '女性劳动参与率', unit: '%', freq: 'year', sources: ['wb'], range: [0, 100], decimals: 1, note: '国际劳工组织模型估计，15 岁以上女性' },

  // ---------- 自然环境 ----------
  { id: 'env_tax_yoy', label: '环境保护税累计同比', unit: '%', freq: 'month', cum: true, sources: ['mof'], range: pct(-80, 150), decimals: 1 },
  { id: 'energy_exp_yoy', label: '节能环保支出累计同比', unit: '%', freq: 'month', cum: true, sources: ['mof'], range: pct(-80, 150), decimals: 1 },
  { id: 'thermal_yoy', label: '规上火电发电量同比', unit: '%', freq: 'month', sources: ['nbs'], range: pct(-60, 80), decimals: 1 },
  { id: 'water_pc', label: '人均可再生内陆淡水资源', unit: '立方米', freq: 'year', sources: ['wb'], range: [100, 100000], decimals: 0 },
  { id: 'aqi_good', label: '地级及以上城市空气优良天数比例', unit: '%', freq: 'month', sources: ['mee'], range: [0, 100], decimals: 1 },
  { id: 'pm25', label: 'PM2.5 平均浓度', unit: 'μg/m³', freq: 'month', sources: ['mee'], range: [0, 300], decimals: 1 },
  { id: 'co2_pc', label: '人均二氧化碳排放', unit: '吨', freq: 'year', sources: ['wb'], range: [0, 50], decimals: 2 },
  { id: 'wind_yoy', label: '规上风电发电量同比', unit: '%', freq: 'month', sources: ['nbs'], range: pct(-80, 200), decimals: 1 },
  { id: 'solar_yoy', label: '规上太阳能发电量同比', unit: '%', freq: 'month', sources: ['nbs'], range: pct(-80, 200), decimals: 1 },
  { id: 'renewable_share', label: '可再生能源占终端能源消费比重', unit: '%', freq: 'year', sources: ['wb'], range: [0, 100], decimals: 1 },
  { id: 'power_yoy', label: '规上工业发电量同比', unit: '%', freq: 'month', sources: ['nbs'], range: pct(-60, 80), decimals: 1 },
  { id: 'coal_yoy', label: '规上原煤产量同比', unit: '%', freq: 'month', sources: ['nbs'], range: pct(-60, 80), decimals: 1 },
  { id: 'crude_yoy', label: '规上原油产量同比', unit: '%', freq: 'month', sources: ['nbs'], range: pct(-60, 80), decimals: 1 },
  { id: 'gas_yoy', label: '规上天然气产量同比', unit: '%', freq: 'month', sources: ['nbs'], range: pct(-60, 80), decimals: 1 },

  // ---------- 技术 ----------
  { id: 'hitech_mfg_yoy', label: '高技术制造业增加值同比', unit: '%', freq: 'month', sources: ['nbs-sum'], range: pct(-40, 80), decimals: 1, note: '季度首月发布时为季度累计' },
  { id: 'patents', label: '居民专利申请量', unit: '万件', freq: 'year', sources: ['wb'], range: [0, 1000], decimals: 1 },
  { id: 'hitech_inv_yoy', label: '高技术产业投资累计同比', unit: '%', freq: 'month', cum: true, sources: ['nbs', 'nbs-sum'], range: pct(-60, 80), decimals: 1 },
  { id: 'hitech_export_share', label: '高技术产品出口占制成品出口', unit: '%', freq: 'year', sources: ['wb'], range: [0, 100], decimals: 1 },
  { id: 'rd_gdp', label: '研发经费投入强度（R&D / GDP）', unit: '%', freq: 'year', sources: ['nbs-gb', 'wb'], range: [0, 10], decimals: 2 },
  { id: 'sci_exp_yoy', label: '财政科学技术支出累计同比', unit: '%', freq: 'month', cum: true, sources: ['mof'], range: pct(-60, 80), decimals: 1 },

  // ---------- 全球化 ----------
  { id: 'export_yoy', label: '出口累计同比（人民币）', unit: '%', freq: 'month', cum: true, sources: ['nbs-sum'], range: pct(-60, 80), decimals: 1 },
  { id: 'import_yoy', label: '进口累计同比（人民币）', unit: '%', freq: 'month', cum: true, sources: ['nbs-sum'], range: pct(-60, 80), decimals: 1 },
  { id: 'pmi_export', label: '新出口订单指数', unit: '%', freq: 'month', sources: ['nbs'], range: [20, 80], decimals: 1, note: '制造业 PMI 分项，50 为荣枯线' },
  { id: 'usdcny', label: '美元兑人民币中间价（月均）', unit: '元', freq: 'month', sources: ['cfets'], range: [4, 12], decimals: 4, note: '当月为截至最近交易日的均值', live: true },
  { id: 'trade_gdp', label: '贸易依存度（进出口 / GDP）', unit: '%', freq: 'year', sources: ['wb'], range: [0, 200], decimals: 1 },
  { id: 'fdi_gdp', label: '外商直接投资净流入占 GDP', unit: '%', freq: 'year', sources: ['wb'], range: [-20, 30], decimals: 2 },
];

export const INDICATOR_BY_ID: Map<string, Indicator> = new Map(INDICATORS.map((i) => [i.id, i]));

export const FACTORS: Factor[] = [
  {
    id: 'population',
    label: '人口',
    dims: [
      { name: '人口总量', indicators: ['population'] },
      { name: '人口密度', indicators: ['pop_density'] },
      { name: '地理分布', indicators: ['urbanization'], note: '用城镇化率看人口在城乡之间的分布' },
      { name: '种族构成', note: '民族构成只在人口普查和 1% 人口抽样调查中公布，没有年度或月度序列，不做趋势监测' },
      { name: '年龄结构', indicators: ['age65_share', 'age0_14_share', 'birth_rate', 'fertility'] },
      { name: '收入分配', indicators: ['income_pc', 'income_real_yoy', 'income_median_ratio', 'urban_rural_ratio', 'gini'] },
    ],
  },
  {
    id: 'economy',
    label: '经济',
    dims: [
      { name: 'GDP 水平', indicators: ['gdp_yoy', 'ip_yoy', 'pmi_mfg', 'pmi_nonmfg', 'retail_yoy', 'fai_yoy'], note: 'GDP 按季度发布，月度用工业、PMI、消费、投资看景气' },
      { name: '通货膨胀率', indicators: ['cpi_yoy', 'cpi_core_yoy', 'ppi_yoy'] },
      { name: '个人存款率', indicators: ['saving_rate', 'gross_saving_gdp'] },
      { name: '商业存款率', note: '企业存款由中国人民银行按月发布，人民银行网站禁止自动抓取，本模块不采集' },
      { name: '利率', indicators: ['lpr_1y', 'lpr_5y', 'deposit_rate'] },
      { name: '税率', indicators: ['tax_rev_yoy', 'tax_gdp'], note: '法定税率很少变动，用税收收入和宏观税负看实际税负' },
      { name: '预算赤字的盈余', indicators: ['fiscal_balance', 'fiscal_rev_yoy', 'fiscal_exp_yoy'] },
      { name: '贸易赤字的盈余', indicators: ['trade_balance', 'current_account_gdp'] },
    ],
  },
  {
    id: 'policy',
    label: '政策法律',
    dims: [
      { name: '税收', indicators: ['tax_rev_yoy', 'pit_yoy', 'cit_yoy'] },
      { name: '反垄断', note: '执法以案件和规章形式出现，没有官方量化序列；动态见情报「中国政策」维度' },
      { name: '劳动法', note: '法规变化见情报「中国政策」维度；劳动状况的量化数据见「社会文化环境」的失业率和周平均工作时间' },
      { name: '放松行业的管制及态度', note: '没有官方量化序列；动态见情报「中国政策」维度' },
    ],
  },
  {
    id: 'society',
    label: '社会文化环境',
    dims: [
      { name: '劳动力的构成', indicators: ['emp_services', 'emp_industry', 'emp_agri', 'unemployment'] },
      { name: '工作质量', indicators: ['tertiary_enroll'], note: '用高等教育毛入学率看劳动力受教育程度，是代理指标' },
      { name: '强调工作和生活的平衡', indicators: ['work_hours'] },
      { name: '强调民生', indicators: ['social_exp_yoy'] },
      { name: '工作习惯（是否推崇 996）', indicators: ['work_hours'], note: '996 本身没有官方统计；周平均工作时间是唯一按月发布的工时数据，长期在 48 小时以上说明加班普遍' },
      { name: '工作态度', note: '没有官方量化数据' },
      { name: '消费者产品服务偏好', indicators: ['online_share', 'service_retail_yoy'] },
      { name: '男女平等', indicators: ['female_lfp'] },
    ],
  },
  {
    id: 'nature',
    label: '自然环境',
    dims: [
      { name: '环境友好型 / 污染型产业', indicators: ['env_tax_yoy', 'energy_exp_yoy', 'thermal_yoy'], note: '环境保护税按污染物排放征收，可反映污染型产业的排放规模' },
      { name: '应季可用水资源', indicators: ['water_pc'], note: '水资源公报按年发布，暂未接入；这里用世界银行的年度数据' },
      { name: '企业的生态', indicators: ['aqi_good', 'pm25', 'co2_pc'] },
      { name: '可再生能源', indicators: ['wind_yoy', 'solar_yoy', 'renewable_share'] },
      { name: '能源', indicators: ['power_yoy', 'coal_yoy', 'crude_yoy', 'gas_yoy'] },
    ],
  },
  {
    id: 'tech',
    label: '技术',
    dims: [
      { name: '产品创新', indicators: ['hitech_mfg_yoy', 'patents'] },
      { name: '技术应用', indicators: ['hitech_inv_yoy'] },
      { name: '新技术的知识溢出', indicators: ['hitech_export_share'] },
      { name: '私人和政府支持的研发焦点差异', indicators: ['rd_gdp', 'sci_exp_yoy'], note: '研发经费投入强度反映全社会（以企业为主）的投入，财政科学技术支出反映政府投入' },
    ],
  },
  {
    id: 'global',
    label: '全球化',
    dims: [
      { name: '关键的全球市场', indicators: ['export_yoy', 'import_yoy', 'pmi_export', 'usdcny', 'trade_gdp', 'fdi_gdp'] },
      { name: '重要的政治事件', note: '事件类信息不做量化，见情报里的政策类维度' },
      { name: '新兴工业化国家不同文化的制度属性差异', note: '没有统一的官方量化序列，暂不监测' },
    ],
  },
];

/** 目录自检：维度引用的指标都存在，指标都被至少一个维度引用 */
export function catalogErrors(): string[] {
  const errs: string[] = [];
  const used = new Set<string>();
  for (const f of FACTORS) for (const d of f.dims) for (const id of d.indicators ?? []) {
    used.add(id);
    if (!INDICATOR_BY_ID.has(id)) errs.push(`${f.label}/${d.name} 引用了不存在的指标 ${id}`);
  }
  for (const i of INDICATORS) if (!used.has(i.id)) errs.push(`指标 ${i.id} 没有挂在任何维度下`);
  if (INDICATOR_BY_ID.size !== INDICATORS.length) errs.push('指标 id 重复');
  return errs;
}
