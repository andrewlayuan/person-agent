// 情报 → 数据：七要素指标卡片与趋势图（SVG）。数值、标题、出处片段都只通过 textContent 写入，出处链接只接受 http(s)
export function initData({ h, api, toast, extLink, ago }) {
  const $ = (id) => document.getElementById(id);
  const SVG_NS = 'http://www.w3.org/2000/svg';
  const STATUS = { confirmed: ['多源一致', 'ok'], single: ['单一官方来源', ''], conflict: ['来源不一致', 'warn'] };
  const FREQ = { month: '月度', quarter: '季度', year: '年度' };
  const POLL_MS = 4000;
  /** factor：当前要素（all 为全部）；pick：各指标在图上点选的期（出处跟着切换） */
  const st = { year: null, view: null, factor: 'all', pick: new Map(), cards: new Map(), seq: 0, timer: 0 };

  const put = (el, ...xs) => el.replaceChildren(...xs.flat(Infinity).filter((x) => x != null && x !== false));

  function svg(tag, attrs = {}, ...kids) {
    const el = document.createElementNS(SVG_NS, tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (v == null) continue;
      if (k === 'text') el.textContent = v;
      else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
      else el.setAttribute(k, String(v));
    }
    for (const c of kids) if (c != null) el.append(c);
    return el;
  }

  const fmt = (v, dec = 1) => Number(v).toLocaleString('zh-CN', { minimumFractionDigits: dec, maximumFractionDigits: dec });
  const CN_Q = ['一', '二', '三', '四'];
  const CUM_Q = { 3: '一季度', 6: '上半年', 9: '前三季度', 12: '全年' };
  /** 期的写法与服务端 periodLabel 一致：季度写「三季度」，年初至今累计写「1—10 月」「前三季度」 */
  const periodText = (p, ind) => {
    if (p.length === 4) return `${p} 年`;
    const y = p.slice(0, 4);
    const m = Number(p.slice(5));
    if (ind?.freq === 'quarter') return `${y} 年${ind.cum ? CUM_Q[m] ?? `1—${m} 月` : `${CN_Q[Math.ceil(m / 3) - 1]}季度`}`;
    return ind?.cum && m > 1 ? `${y} 年 1—${m} 月` : `${y} 年 ${m} 月`;
  };

  async function load(year = st.year) {
    const seq = ++st.seq;
    clearTimeout(st.timer);
    let data;
    try {
      data = await api(`/api/data${year ? `?year=${year}` : ''}`);
    } catch (e) {
      if (seq === st.seq) put($('data'), h('p', { class: 'dt-err', text: `数据加载失败：${e.message}` }));
      return;
    }
    if (seq !== st.seq) return;
    if (data.year !== st.year) st.pick.clear();
    st.view = data;
    st.year = data.year;
    render();
    // 更新进行中：定时刷新，直到完成或离开本页
    if (data.state?.running) st.timer = setTimeout(() => !$('view-data').hidden && load(), POLL_MS);
  }

  async function runNow(btn) {
    btn.disabled = true;
    try {
      const r = await api('/api/data/run', { method: 'POST' });
      toast(r.message || '已开始更新');
      await load();
    } catch (e) {
      toast(e.message);
      btn.disabled = false;
    }
  }

  /** 吸顶栏：年份、更新、来源状态、导出 + 要素导航 */
  function header(v) {
    const years = [...new Set([...v.years, v.year])].sort((a, b) => b - a);
    const sel = h('select', { 'aria-label': '年份', onchange: (e) => load(Number(e.target.value)) }, ...years.map((y) => h('option', { value: String(y), text: `${y} 年` })));
    sel.value = String(v.year);
    const running = !!v.state?.running;
    const checked = v.state?.lastFinishedAt ? `最近检查 ${ago(v.state.lastFinishedAt)}${v.state.lastResult ? `（${v.state.lastResult}）` : ''}` : '';
    const chip = (id, label) =>
      h('button', { type: 'button', class: `chip${st.factor === id ? ' on' : ''}`, 'aria-pressed': st.factor === id ? 'true' : 'false', text: label, onclick: () => goto(id) });
    return h(
      'div',
      { class: 'dt-bar' },
      h(
        'div',
        { class: 'dt-tools' },
        sel,
        h('button', { type: 'button', class: 'ghost', disabled: running, text: running ? `正在更新${v.state.phase && v.state.phase !== 'idle' ? `：${v.state.phase}` : ''}…` : '立即更新', onclick: (e) => runNow(e.currentTarget) }),
        checked ? h('span', { class: 'muted dt-checked', text: checked }) : null,
        h('span', { class: 'spacer' }),
        sourceLine(v),
        h('span', { class: 'dt-exports' }, '导出 ', h('a', { class: 'dt-export', href: '/api/data/export?format=csv', text: 'CSV' }), ' · ', h('a', { class: 'dt-export', href: '/api/data/export?format=json', text: 'JSON' })),
      ),
      h('nav', { class: 'chips dt-chips', 'aria-label': '要素' }, chip('all', '概览'), ...v.factors.map((f) => chip(f.id, f.label))),
    );
  }

  /** 切换要素（all 为概览）；带 indicator 时滚到该指标卡片 */
  function goto(factor, indicator) {
    const same = st.factor === factor;
    st.factor = factor;
    render();
    const el = indicator ? st.cards.get(indicator) : null;
    if (el?.scrollIntoView) el.scrollIntoView({ block: 'center' });
    else if (!same && typeof window !== 'undefined' && window.scrollY > 200) window.scrollTo({ top: 0 });
  }

  /** 各来源的最近更新时间与提示；失败的来源标红 */
  function sourceLine(v) {
    const failed = (s) => s.last_run_at && s.last_ok_at !== s.last_run_at;
    const nFail = v.sources.filter(failed).length;
    return h(
      'details',
      { class: 'dt-sources' },
      h('summary', {}, `数据来源 ${v.sources.length} 个`, nFail ? h('span', { class: 'dt-fail', text: ` · ${nFail} 个最近失败` }) : null),
      h(
        'ul',
        {},
        ...v.sources.map((s) =>
          h(
            'li',
            {},
            h('strong', { text: s.label }),
            h('span', { class: 'muted', text: s.last_ok_at ? ` · ${ago(s.last_ok_at)}更新成功` : s.last_run_at ? ' · 尚未成功' : ' · 尚未运行' }),
            s.last_error ? h('div', { class: failed(s) ? 'dt-err' : 'muted dt-note', text: `${failed(s) ? '失败' : '提示'}：${s.last_error}` }) : null,
          ),
        ),
      ),
    );
  }

  /** 维度的分析总结：来源标签（模型分析 / 数据要点 / 待刷新）、一句话判断、要点、数据截至 */
  function summary(ins) {
    const made = ins.at ? `，${ago(ins.at)}生成` : '';
    const tag =
      ins.origin === 'model'
        ? h('span', { class: `dt-origin model${ins.stale ? ' stale' : ''}`, title: ins.stale ? `数据已更新，分析将在下一轮检查后刷新${made}` : `模型根据数据写的分析，其中的数字都已与数据核对${made}`, text: ins.stale ? '模型分析 · 待刷新' : '模型分析' })
        : h('span', { class: 'dt-origin', title: '按规则从数据整理的要点，不含判断', text: '数据要点' });
    return h(
      'div',
      { class: 'dt-sum' },
      h('div', { class: 'dt-sum-top' }, tag, ins.basis ? h('span', { class: 'muted', text: ins.basis }) : null),
      h('p', { class: 'dt-headline', text: ins.headline }),
      ins.points.length ? h('ul', { class: 'dt-points' }, ...ins.points.map((p) => h('li', { text: p }))) : null,
    );
  }

  /** 没有数据的维度合成一行：没有官方量化数据的写原因，有指标但所选年份没数据的写明 */
  function noData(f, ins) {
    const items = f.dims.filter((d) => !ins[d.name]).map((d) => (d.indicators?.length ? `${d.name}（${st.year} 年暂无数据）` : `${d.name}（${d.note ?? '暂无官方量化数据'}）`));
    return items.length ? h('p', { class: 'muted dt-nodata', text: `未纳入监测：${items.join('；')}` }) : null;
  }

  /** 概览里的关键数字：点击跳到该要素的指标卡片 */
  function keyRow(f, ind) {
    const dec = ind.decimals ?? 1;
    return h(
      'li',
      {},
      h(
        'button',
        { type: 'button', class: 'dt-key', title: '查看趋势图与出处', onclick: () => goto(f.id, ind.id) },
        h('span', { class: 'dt-key-label', text: ind.label }),
        h('span', { class: 'dt-key-val', text: `${fmt(ind.latest.value, dec)}${ind.unit}` }),
        h('span', { class: 'muted dt-key-period', text: periodText(ind.latest.period, ind) }),
      ),
    );
  }

  function overview(v, byId) {
    const insAll = v.insights ?? {};
    return v.factors.map((f) => {
      const ins = insAll[f.id] ?? {};
      const dims = f.dims.filter((d) => ins[d.name]);
      return h(
        'section',
        { class: 'dt-factor' },
        h('div', { class: 'dt-factor-head' }, h('h3', { text: f.label }), dims.length ? h('button', { type: 'button', class: 'link', text: '趋势图与出处 →', onclick: () => goto(f.id) }) : null),
        dims.length
          ? h(
              'div',
              { class: 'dt-ov-grid' },
              ...dims.map((d) => {
                const list = (d.indicators ?? []).map((id) => byId.get(id)).filter((i) => i?.latest);
                return h('article', { class: 'dt-ov' }, h('h4', { text: d.name }), summary(ins[d.name]), list.length ? h('ul', { class: 'dt-keys' }, ...list.map((i) => keyRow(f, i))) : null);
              }),
            )
          : null,
        noData(f, ins),
      );
    });
  }

  function factorView(v, byId) {
    const f = v.factors.find((x) => x.id === st.factor);
    if (!f) return null;
    const ins = v.insights?.[f.id] ?? {};
    return h(
      'section',
      { class: 'dt-factor' },
      h('div', { class: 'dt-factor-head' }, h('h3', { text: f.label })),
      f.dims
        .filter((d) => ins[d.name])
        .map((d) => {
          const list = (d.indicators ?? []).map((id) => byId.get(id)).filter(Boolean);
          return h(
            'div',
            { class: 'dt-dim' },
            h('div', { class: 'dt-dim-head' }, h('h4', { text: d.name }), d.note ? h('span', { class: 'muted', text: d.note }) : null),
            h('div', { class: 'dt-dim-body' }, summary(ins[d.name]), h('div', { class: 'dt-grid' }, ...list.map(card))),
          );
        }),
      noData(f, ins),
    );
  }

  /** 折线图：月度/季度指标横轴为所选年份 1–12 月，年度指标为最近 12 年；点可点选 */
  function chart(ind) {
    const W = 300;
    const H = 110;
    const L = 40;
    const R = 10;
    const T = 10;
    const B = 20;
    const year = st.year;
    const isYear = ind.freq === 'year';
    const slots = isYear ? Array.from({ length: 12 }, (_, i) => String(year - 11 + i)) : Array.from({ length: 12 }, (_, i) => `${year}-${String(i + 1).padStart(2, '0')}`);
    const pts = ind.points.filter((p) => slots.includes(p.period));
    if (!pts.length) return h('div', { class: 'dt-nochart muted', text: isYear ? '近 12 年暂无数据' : `${year} 年暂无数据` });
    const vals = pts.map((p) => p.value);
    let lo = Math.min(...vals);
    let hi = Math.max(...vals);
    if (lo <= 0 && hi >= 0) {
      lo = Math.min(lo, 0);
      hi = Math.max(hi, 0);
    }
    if (hi - lo < 1e-9) {
      const pad = Math.abs(hi) * 0.05 || 1;
      lo -= pad;
      hi += pad;
    }
    const x = (period) => L + (slots.indexOf(period) / (slots.length - 1)) * (W - L - R);
    const y = (v) => T + (1 - (v - lo) / (hi - lo)) * (H - T - B);
    const dec = ind.decimals ?? 1;
    const kids = [
      svg('line', { class: 'dt-axis', x1: L, x2: W - R, y1: H - B, y2: H - B }),
      svg('text', { class: 'dt-tick', x: L - 4, y: T + 4, 'text-anchor': 'end', text: fmt(hi, dec) }),
      svg('text', { class: 'dt-tick', x: L - 4, y: H - B, 'text-anchor': 'end', text: fmt(lo, dec) }),
    ];
    if (lo < 0 && hi > 0) kids.push(svg('line', { class: 'dt-zero', x1: L, x2: W - R, y1: y(0), y2: y(0) }));
    for (const i of [0, 5, 11]) kids.push(svg('text', { class: 'dt-tick', x: x(slots[i]), y: H - 5, 'text-anchor': i === 0 ? 'start' : i === 11 ? 'end' : 'middle', text: isYear ? slots[i] : `${i + 1}月` }));
    // 缺期处断开，不把相隔的点连成直线（季度指标按季度相连）
    const step = ind.freq === 'quarter' ? 3 : 1;
    let seg = [];
    const flush = () => {
      if (seg.length > 1) kids.push(svg('polyline', { class: 'dt-line', points: seg.map((p) => `${x(p.period).toFixed(1)},${y(p.value).toFixed(1)}`).join(' ') }));
      seg = [];
    };
    for (const p of pts) {
      const prev = seg.at(-1);
      if (prev && slots.indexOf(p.period) - slots.indexOf(prev.period) !== step) flush();
      seg.push(p);
    }
    flush();
    const picked = st.pick.get(ind.id) ?? ind.latest?.period;
    for (const p of pts) {
      kids.push(
        svg(
          'circle',
          {
            class: `dt-dot ${p.status}${p.period === picked ? ' on' : ''}`,
            cx: x(p.period).toFixed(1),
            cy: y(p.value).toFixed(1),
            r: p.period === picked ? 4 : 2.8,
            tabindex: '0',
            role: 'button',
            'aria-label': `${periodText(p.period, ind)} ${fmt(p.value, dec)}${ind.unit}`,
            onclick: () => pick(ind, p.period),
            onkeydown: (e) => (e.key === 'Enter' || e.key === ' ') && (e.preventDefault(), pick(ind, p.period)),
          },
          svg('title', { text: `${periodText(p.period, ind)}：${fmt(p.value, dec)}${ind.unit}（${STATUS[p.status][0]}）` }),
        ),
      );
    }
    return svg('svg', { class: 'dt-chart', viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': `${ind.label}趋势` }, ...kids);
  }

  function pick(ind, period) {
    st.pick.set(ind.id, period);
    const old = st.cards.get(ind.id);
    if (old) old.replaceWith(card(ind));
  }

  function delta(ind) {
    const { latest, prev } = ind;
    // 年初至今累计的水平量（如累计收入）和上一个累计期相比只是多累计了几个月，不显示
    if (!latest || !prev || (ind.cum && !/^[%‰]/.test(ind.unit))) return null;
    const d = latest.value - prev.value;
    const dec = ind.decimals ?? 1;
    const unit = ind.unit === '%' ? ' 个百分点' : ` ${ind.unit}`;
    const sign = d > 0 ? '+' : d < 0 ? '−' : '±';
    return h('span', { class: `dt-delta ${d > 0 ? 'up' : d < 0 ? 'down' : ''}`, text: `较上期（${periodText(prev.period, ind)}）${sign}${fmt(Math.abs(d), dec)}${unit}` });
  }

  /** 出处：点选的期（默认最新一期）各来源的数值、原文片段和链接 */
  function sources(ind) {
    const period = st.pick.get(ind.id) ?? ind.latest?.period;
    const p = ind.points.find((x) => x.period === period) ?? (ind.latest?.period === period ? ind.latest : null);
    if (!p) return null;
    const dec = ind.decimals ?? 1;
    return h(
      'details',
      { class: 'dt-src' },
      h('summary', { text: `${periodText(p.period, ind)} 出处（${p.sources.length} 个来源）` }),
      ...p.sources.map((s) =>
        h(
          'div',
          { class: 'dt-src-item' },
          h('div', {}, h('strong', { text: `${s.label}：${fmt(s.value, dec)}${ind.unit}` }), ' ', extLink(s.url, '原文')),
          s.snippet ? h('div', { class: 'muted dt-snip', text: `“${s.snippet}”` }) : null,
        ),
      ),
    );
  }

  function card(ind) {
    const dec = ind.decimals ?? 1;
    const st0 = ind.latest ? STATUS[ind.latest.status] : null;
    const el = h(
      'article',
      { class: 'dt-card', id: `dt-${ind.id}` },
      h(
        'div',
        { class: 'dt-head' },
        h('h4', { text: ind.label }),
        h('span', { class: 'tag', text: FREQ[ind.freq] ?? ind.freq }),
        ind.cum ? h('span', { class: 'tag', title: '年初至当期的累计值', text: '累计' }) : null,
      ),
      ind.latest
        ? h(
            'div',
            { class: 'dt-val' },
            h('span', { class: 'dt-num', text: fmt(ind.latest.value, dec) }),
            h('span', { class: 'dt-unit', text: ind.unit }),
            h('span', { class: 'muted dt-period', text: periodText(ind.latest.period, ind) }),
            st0 ? h('span', { class: `dt-badge ${st0[1]}`, text: st0[0] }) : null,
          )
        : h('div', { class: 'dt-val muted', text: '暂无数据' }),
      delta(ind),
      chart(ind),
      ind.note ? h('p', { class: 'muted dt-note', text: ind.note }) : null,
      sources(ind),
    );
    st.cards.set(ind.id, el);
    return el;
  }

  function render() {
    const v = st.view;
    if (!v) return;
    st.cards.clear();
    if (st.factor !== 'all' && !v.factors.some((f) => f.id === st.factor)) st.factor = 'all';
    const byId = new Map(v.indicators.map((i) => [i.id, i]));
    const how = v.llm ? '各维度的分析总结由模型根据数据生成，其中的数字都与数据核对过；数据更新后自动重写' : '未配置模型，各维度显示按规则整理的数据要点';
    put(
      $('data'),
      header(v),
      h('p', { class: 'muted dt-intro', text: `七要素监测：官方网站发布后自动更新（每小时检查），数值按规则从原文抽取，多个官方来源相互核对；${how}。` }),
      st.factor === 'all' ? overview(v, byId) : factorView(v, byId),
    );
  }

  return { load };
}
