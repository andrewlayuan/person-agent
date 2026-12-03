// 产品工作区页：左侧产品列表，右侧提醒、挂载的评审与 PRD、原型、合规概况、投放与竞品关注词。
// 用户与模型文本只通过 textContent 写入，链接只接受 http(s)
export function initWorkspace({ h, api, toast, safeHref, openReview, openCompliance, openCampaign }) {
  const $ = (id) => document.getElementById(id);
  const DAY = 86_400_000;
  /** list 为产品列表；pid 为当前产品；ws 为该产品的聚合视图；seq 防串页 */
  const st = { list: [], open: 0, pid: null, ws: null, seq: 0, watchDraft: null, reviewSel: '', alertSel: {}, all: [], badge: null };
  const clip = (s, n) => { const a = [...String(s ?? '').replace(/\s+/g, ' ').trim()]; return a.length > n ? a.slice(0, n).join('') + '…' : a.join(''); };
  const when = (ts) => (ts ? new Date(ts).toLocaleString('zh-CN', { hour12: false }) : '');
  const kids = (...xs) => xs.flat().filter((x) => x != null && x !== false);
  const STATUS = { running: '进行中', done: '已完成', error: '失败' };
  const KIND = { reg: '新规', competitor: '竞品' };

  function renderSide() {
    $('ws-side').replaceChildren(
      h('div', { class: 'cp-side-head' },
        h('span', { class: 'cp-side-title', text: '产品' }),
        h('button', { type: 'button', class: 'link', text: '去合规页新建', title: '在「合规」页新建产品并完成自查', onclick: () => openCompliance(null) }),
      ),
      st.list.length
        ? h('ol', { class: 'cp-list' }, ...st.list.map((p) =>
            h('li', {},
              h('button', { type: 'button', class: `cp-prod${p.id === st.pid ? ' on' : ''}`, onclick: () => open(p.id) },
                h('span', { class: 'cp-prod-name', text: p.name }),
                h('span', { class: 'cp-prod-meta' },
                  `评审 ${p.reviews} · 必须办 ${p.required}`,
                  p.ws_alerts ? h('span', { class: 'cp-alert', text: String(p.ws_alerts), title: `${p.ws_alerts} 条未处理的提醒` }) : null,
                ),
              ),
            ),
          ))
        : h('p', { class: 'muted cp-empty', text: '还没有产品。先在「合规」页新建一个产品并完成自查，这里就会汇总它的评审、原型、投放和情报。' }),
    );
  }

  async function reloadList() {
    const r = await api('/api/workspace/products');
    st.list = r.products;
    st.open = r.open;
    renderSide();
    renderBadge();
  }

  function renderBadge() {
    const btn = Array.from(document.querySelectorAll('.tabs button')).find((b) => b.dataset.view === 'ws');
    st.badge?.remove();
    st.badge = null;
    if (!btn || st.open <= 0) return;
    st.badge = h('span', { class: 'tab-badge', text: String(st.open), title: `${st.open} 条未处理的工作区提醒` });
    btn.append(st.badge);
  }

  async function load() {
    try {
      await reloadList();
      if (st.pid && !st.list.some((p) => p.id === st.pid)) st.pid = null;
      if (!st.pid) st.pid = st.list[0]?.id ?? null;
      if (st.pid) await open(st.pid, { keep: true });
      else renderMain();
    } catch (e) {
      toast(e.message);
    }
  }

  async function open(pid, o = {}) {
    st.pid = pid;
    if (!o.keep) st.watchDraft = null;
    renderSide();
    const seq = ++st.seq;
    try {
      const [ws, all] = await Promise.all([
        api(`/api/workspace/products/${pid}`),
        api('/api/pm/reviews').then((r) => r.reviews ?? [], () => []),
      ]);
      if (seq !== st.seq) return;
      st.ws = ws;
      st.all = all;
      st.watchDraft ??= ws.watch.join('，');
      renderMain();
    } catch (e) {
      if (seq === st.seq) toast(e.message);
    }
  }

  function renderMain() {
    const ws = st.ws;
    if (!ws || ws.product.id !== st.pid) {
      $('ws-main').replaceChildren(h('p', { class: 'muted cp-empty', text: '选择一个产品查看工作区。' }));
      return;
    }
    $('ws-main').replaceChildren(
      ...kids(
        header(ws),
        alerts(ws),
        reviews(ws),
        compliance(ws),
        campaigns(ws),
        watch(ws),
      ),
    );
  }

  function header(ws) {
    const p = ws.product;
    return h('div', { class: 'ws-head' },
      h('div', {},
        h('h1', { class: 'cp-title', text: p.name }),
        p.description ? h('p', { class: 'muted ws-desc', text: clip(p.description, 400) }) : h('p', { class: 'muted', text: '没有描述，可在「合规」页补充。' }),
      ),
      h('div', { class: 'cp-actions' },
        h('button', { type: 'button', class: 'ghost', text: '合规判定与台账', onclick: () => openCompliance(p.id) }),
      ),
    );
  }

  function alerts(ws) {
    const list = ws.alerts;
    if (!list.length) return h('section', { class: 'ws-sec' }, h('h2', { class: 'ws-h', text: '提醒' }), h('p', { class: 'muted', text: '暂无提醒。新规命中产品的适用事项、或情报命中竞品关注词时会出现在这里。' }));
    return h('section', { class: 'ws-sec' },
      h('h2', { class: 'ws-h', text: `提醒（${list.length}）` }),
      h('ul', { class: 'ws-alerts' }, ...list.map((a) => alertRow(ws, a))),
    );
  }

  function alertRow(ws, a) {
    const link = safeHref(a.url);
    const meta = [when(a.published_at), a.source_id].filter(Boolean).join(' · ');
    const sel = h('select', { class: 'kb-select ws-sel', 'aria-label': '选择要更新的评审' },
      h('option', { value: '', text: '选择评审…' }),
      ...ws.reviews.map((r) => h('option', { value: String(r.id), text: `#${r.id} ${clip(r.input, 28)}` })),
    );
    sel.value = String(st.alertSel[a.id] ?? '');
    sel.addEventListener('change', () => { st.alertSel[a.id] = Number(sel.value) || ''; });
    const act = async (fn) => {
      try {
        await fn();
      } catch (e) {
        toast(e.message);
      }
    };
    const dismiss = h('button', { type: 'button', class: 'link', text: '忽略', onclick: () => act(async () => {
      await api(`/api/workspace/alerts/${a.id}/dismiss`, { method: 'POST', body: {} });
      delete st.alertSel[a.id];
      await refresh();
    }) });
    const action = a.kind === 'reg'
      ? h('button', { type: 'button', class: 'ghost', text: '去重新判定', title: '重新做一遍合规问卷，完成后这条提醒自动关闭', onclick: () => openCompliance(ws.product.id) })
      : h('span', { class: 'ws-apply' },
          sel,
          h('button', { type: 'button', class: 'ghost', text: '让评审更新假设', onclick: () => {
            if (!sel.value) return toast('先选择要更新的评审');
            act(async () => {
              const r = await api(`/api/workspace/alerts/${a.id}/apply`, { method: 'POST', body: { reviewId: Number(sel.value) } });
              delete st.alertSel[a.id];
              await refresh();
              toast('已让评审对照这条动态检查关键假设');
              if (r.messageId) openReview(Number(sel.value));
            });
          } }),
        );
    return h('li', { class: 'ws-alert' },
      h('div', { class: 'ws-alert-main' },
        h('div', { class: 'ws-alert-head' },
          h('span', { class: `ws-kind ws-kind-${a.kind}`, text: KIND[a.kind] }),
          link ? h('a', { href: link, target: '_blank', rel: 'noopener noreferrer', class: 'ws-alert-title', text: a.title }) : h('span', { class: 'ws-alert-title', text: a.title }),
        ),
        h('div', { class: 'muted ws-alert-meta', text: [a.reason, meta].filter(Boolean).join(' · ') }),
      ),
      h('div', { class: 'ws-alert-act' }, action, dismiss),
    );
  }

  function reviews(ws) {
    const have = new Set(ws.reviews.map((r) => r.id));
    const choices = st.all.filter((x) => !have.has(x.id));
    const options = h('select', { class: 'kb-select ws-sel', 'aria-label': '选择要挂载的评审' },
      h('option', { value: '', text: '选择评审…' }),
      ...choices.map((r) => h('option', { value: String(r.id), text: `#${r.id} ${clip(r.input, 40)}` })),
    );
    options.value = String(st.reviewSel ?? '');
    options.addEventListener('change', () => { st.reviewSel = Number(options.value) || ''; });
    const mount = h('button', { type: 'button', class: 'ghost', text: '挂载评审', onclick: async () => {
      if (!options.value) return toast('先选择评审');
      try {
        st.ws = await api(`/api/workspace/products/${ws.product.id}/reviews`, { method: 'POST', body: { reviewId: Number(options.value) } });
        st.reviewSel = '';
        await reloadList();
        await open(ws.product.id, { keep: true });
      } catch (e) {
        toast(e.message);
      }
    } });

    const rows = ws.reviews.map((r) => {
      const unmount = h('button', { type: 'button', class: 'link', text: '解绑', onclick: async () => {
        try {
          await api(`/api/workspace/products/${ws.product.id}/reviews/${r.id}`, { method: 'DELETE' });
          await reloadList();
          await open(ws.product.id, { keep: true });
        } catch (e) {
          toast(e.message);
        }
      } });
      const risk = r.status === 'done'
        ? h('button', { type: 'button', class: 'link', text: '把合规风险写进 PRD', title: '把最近一次合规判定的必须办与可能需要事项写成 PRD 的「合规风险与上线前事项」小节（新存一版）', onclick: async () => {
            try {
              const n = (await api(`/api/workspace/products/${ws.product.id}/reviews/${r.id}/risk`, { method: 'POST', body: {} })).version;
              toast(`已写入 v${n}`);
              openReview(r.id);
            } catch (e) {
              toast(e.message);
            }
          } })
        : null;
      return h('li', { class: 'ws-review' },
        h('div', { class: 'ws-review-main' },
          h('button', { type: 'button', class: 'link ws-review-title', text: `#${r.id} ${clip(r.input, 60)}`, onclick: () => openReview(r.id) }),
          h('div', { class: 'muted ws-alert-meta', text: [STATUS[r.status] ?? r.status, `最新 v${r.latest_n || 1}`, r.protos ? `原型 ${r.protos} 个` : '', when(r.updated_at)].filter(Boolean).join(' · ') }),
        ),
        h('div', { class: 'ws-alert-act' }, risk, unmount),
      );
    });

    return h('section', { class: 'ws-sec' },
      h('h2', { class: 'ws-h', text: `评审与 PRD（${ws.reviews.length}）` }),
      rows.length ? h('ul', { class: 'ws-reviews' }, ...rows) : h('p', { class: 'muted', text: '还没有挂载评审。挂载后可以在这里把合规风险写进 PRD，竞品提醒也能交给评审更新假设。' }),
      h('div', { class: 'ws-mount' }, options, mount, h('span', { class: 'muted', text: '一个评审只能属于一个产品；已挂在别的产品下的评审会被改挂过来。' })),
    );
  }

  function compliance(ws) {
    const a = ws.assessment;
    const l = ws.ledger;
    return h('section', { class: 'ws-sec' },
      h('h2', { class: 'ws-h', text: '合规' }),
      a
        ? h('div', { class: 'ws-kv' },
            h('span', { text: `最近判定 ${when(a.created_at)}` }),
            h('span', { text: `必须办 ${a.required} 项` }),
            h('span', { text: `可能需要 ${a.maybe} 项` }),
            h('span', { text: `台账未办结 ${l.open}/${l.total}` }),
            l.stale ? h('span', { class: 'ws-warn', text: `${l.stale} 项因判定变化需确认` }) : null,
          )
        : h('p', { class: 'muted', text: '还没有合规判定，去「合规」页完成问卷。' }),
      h('div', { class: 'cp-actions' }, h('button', { type: 'button', class: 'ghost', text: '打开合规台账', onclick: () => openCompliance(ws.product.id) })),
    );
  }

  function campaigns(ws) {
    if (!ws.campaigns.length) return h('section', { class: 'ws-sec' }, h('h2', { class: 'ws-h', text: '投放文案' }), h('p', { class: 'muted', text: '还没有以这个产品建过投放。' }));
    return h('section', { class: 'ws-sec' },
      h('h2', { class: 'ws-h', text: `投放文案（${ws.campaigns.length}）` }),
      h('ul', { class: 'ws-camps' }, ...ws.campaigns.map((c) =>
        h('li', {},
          h('button', { type: 'button', class: 'link', text: c.name, onclick: () => openCampaign(c.id) }),
          h('span', { class: 'muted', text: ` 文案 ${c.copies} 条，已定稿 ${c.finals} · ${when(c.updated_at)}` }),
        ),
      )),
    );
  }

  function watch(ws) {
    const input = h('input', { class: 'kb-input ws-watch', maxlength: 400, autocomplete: 'off', placeholder: '竞品或关键词，用逗号分隔，最多 10 个（例如：Notion，飞书）', value: st.watchDraft ?? '' });
    input.addEventListener('input', () => (st.watchDraft = input.value));
    const save = h('button', { type: 'button', class: 'ghost', text: '保存关注词', onclick: async () => {
      const terms = input.value.split(/[,，、]/).map((x) => x.trim()).filter(Boolean);
      try {
        st.ws = await api(`/api/workspace/products/${ws.product.id}/watch`, { method: 'PUT', body: { terms } });
        st.watchDraft = st.ws.watch.join('，');
        await reloadList();
        await open(ws.product.id, { keep: true });
        toast(terms.length ? '已保存，命中最近两周情报的会出现在提醒里' : '已清空关注词');
      } catch (e) {
        toast(e.message);
      }
    } });
    return h('section', { class: 'ws-sec' },
      h('h2', { class: 'ws-h', text: '竞品关注' }),
      h('p', { class: 'muted', text: ws.watch_at ? `从 ${when(ws.watch_at)} 开始关注；此后发布的情报命中关注词时提醒（英文按整词匹配）。` : '设置后，之后发布的雷达情报命中关注词时会在这里提醒，并可交给评审更新假设。' }),
      h('div', { class: 'ws-watch-row' }, input, save),
      ws.watch.length ? h('div', { class: 'tags' }, ...ws.watch.map((t) => h('span', { class: 'tag', text: t }))) : null,
    );
  }

  async function refresh() {
    try {
      await reloadList();
      if (st.pid) await open(st.pid, { keep: true });
    } catch (e) {
      toast(e.message);
    }
  }

  return { load, open, refresh, renderBadge, openCount: () => st.open };
}
