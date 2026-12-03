import { initKb } from './kb.js';
import { initProto } from './proto-panel.js';
import { diffNodes, initPmDiff } from './pm-diff.js';
import { initCompliance } from './compliance.js';
import { initGrowth } from './growth.js';
import { initSkills } from './skills.js';
import { initData } from './data.js';
import { initWorkspace } from './workspace.js';
// 所有外部数据只通过 textContent 写入 DOM，链接只接受 http(s)
const $ = (id) => document.getElementById(id);
const TAB_VIEWS = ['intel', 'kb', 'pm', 'ws', 'growth', 'compliance', 'memory'];
/** 「情报」菜单下的子页面：动态（各主题的小结与趋势在这里）、数据（七要素指标）、信息源 */
const INTEL_TABS = [['feed', '动态'], ['data', '数据'], ['sources', '信息源']];
const isIntel = (v) => INTEL_TABS.some(([k]) => k === v);
// 旧版本把动态/简报/信息源存成三个菜单（简报已并入动态各主题下），迁移顺序时仍认得这些名字
const isLegacyIntel = (v) => isIntel(v) || v === 'brief';
let intelTab = 'feed';
// v2：默认顺序改为 情报、知识库、产品顾问、运营、合规、我的；旧键 opc.tabOrder 保存的顺序不再沿用，需要时重新拖动
const TAB_ORDER_KEY = 'opc.tabOrder.v2';

function savedTabOrder() {
  let saved = [];
  try { saved = JSON.parse(localStorage.getItem(TAB_ORDER_KEY) || '[]'); } catch { saved = []; }
  if (!Array.isArray(saved)) saved = [];
  const known = new Set(TAB_VIEWS);
  // 迁移为「情报」并取第一次出现的位置
  const clean = [...new Set(saved.map((v) => (isLegacyIntel(v) ? 'intel' : v)).filter((v) => known.has(v)))];
  return [...clean, ...TAB_VIEWS.filter((v) => !clean.includes(v))];
}

function tabButtons() {
  return Array.from(document.querySelectorAll('.tabs button'));
}

function applyTabOrder() {
  const buttons = tabButtons();
  const list = buttons[0]?.parentNode;
  if (!list) return;
  const byView = new Map(buttons.filter((b) => b?.dataset?.view).map((b) => [b.dataset.view, b]));
  for (const view of savedTabOrder()) {
    const b = byView.get(view);
    if (!b) continue;
    b.remove();
    list.append(b);
  }
}

let draggingTab = null;
let suppressTabClickUntil = 0;

function persistTabOrder() {
  try { localStorage.setItem(TAB_ORDER_KEY, JSON.stringify(tabButtons().map((b) => b.dataset.view))); } catch {}
}

function moveTab(button, reference, before) {
  if (!button || !reference || button === reference) return;
  const list = reference.parentNode;
  const next = list.children[Array.from(list.children).indexOf(reference) + 1] ?? null;
  button.remove();
  list.insertBefore(button, before ? reference : next);
  persistTabOrder();
}

function bindTabDrag() {
  for (const b of tabButtons()) {
    b.setAttribute('draggable', 'true');
    b.setAttribute('title', '拖动排序，或用 Alt+方向键调整');
    b.addEventListener('dragstart', (e) => {
      draggingTab = b;
      b.classList.add('dragging');
      if (e.dataTransfer) {
        e.dataTransfer.effectAllowed = 'move';
        e.dataTransfer.setData('text/plain', b.dataset.view);
      }
    });
    b.addEventListener('dragover', (e) => {
      if (!draggingTab || draggingTab === b) return;
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
      b.classList.add('drop-target');
    });
    b.addEventListener('dragleave', () => b.classList.remove('drop-target'));
    b.addEventListener('drop', (e) => {
      if (!draggingTab) return;
      e.preventDefault();
      moveTab(draggingTab, b, true);
      toast('菜单顺序已保存');
    });
    b.addEventListener('dragend', () => {
      draggingTab?.classList.remove('dragging');
      for (const x of tabButtons()) x.classList.remove('drop-target');
      draggingTab = null;
      suppressTabClickUntil = Date.now() + 250;
    });
    b.addEventListener('keydown', (e) => {
      if (!e.altKey || (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight')) return;
      e.preventDefault();
      const buttons = tabButtons();
      const i = buttons.indexOf(b);
      const j = e.key === 'ArrowLeft' ? i - 1 : i + 1;
      if (j < 0 || j >= buttons.length) return;
      moveTab(b, buttons[j], e.key === 'ArrowLeft');
      b.focus();
      toast('菜单顺序已保存');
      suppressTabClickUntil = Date.now() + 250;
    });
  }
}

function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'text') el.textContent = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else el.setAttribute(k, v === true ? '' : String(v));
  }
  for (const c of children.flat()) if (c != null && c !== false) el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  return el;
}

function safeHref(u) {
  try {
    const x = new URL(u);
    return x.protocol === 'https:' || x.protocol === 'http:' ? x.href : null;
  } catch {
    return null;
  }
}

function extLink(url, text) {
  const href = safeHref(url);
  return href ? h('a', { href, target: '_blank', rel: 'noopener noreferrer', text }) : h('span', { text });
}

async function api(path, opts = {}) {
  const res = await fetch(path, {
    method: opts.method || 'GET',
    credentials: 'same-origin',
    headers: opts.body !== undefined ? { 'content-type': 'application/json' } : {},
    body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
  });
  if (res.status === 401) {
    location.replace('/login');
    throw new Error('未登录');
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(data.error || data.message || `请求失败（${res.status}）`);
    err.status = res.status;
    err.data = data;
    throw err;
  }
  return data;
}

let toastTimer;
function toast(msg) {
  const t = $('toast');
  t.textContent = msg;
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (t.hidden = true), 3200);
}

function ago(ts) {
  const s = (Date.now() - ts) / 1000;
  if (s < 3600) return `${Math.max(1, Math.round(s / 60))} 分钟前`;
  if (s < 86400) return `${Math.round(s / 3600)} 小时前`;
  if (s < 86400 * 30) return `${Math.round(s / 86400)} 天前`;
  return new Date(ts).toLocaleDateString('zh-CN');
}

// ---------------- 状态 ----------------
const FOCUS = '*focus';
/** 「通用」那一行的「全部通用」：政策、楼市、财经股票等通用维度合在一起看 */
const GENERAL = '*general';
const state = { meta: null, topic: '', items: [], cursor: null, open: new Set(), loading: false, interests: { topics: [], minImportance: 3 } };
/** 阅读语言：「我的」里设置，默认中文；英文时标题与正文优先显示原文，不自动翻译 */
const readingZh = () => (state.meta?.user?.lang ?? 'zh') === 'zh';
const topicLabel = (id) => state.meta?.topics.find((t) => t.id === id)?.label ?? id;
/** 通用维度（所有身份共用）与当前身份自己的主题分开显示 */
const generalTopics = () => (state.meta?.topics ?? []).filter((t) => t.general);
const ownTopics = () => (state.meta?.topics ?? []).filter((t) => !t.general);
const isGeneralTopic = (id) => generalTopics().some((t) => t.id === id);

function filters() {
  const p = new URLSearchParams();
  let min = 0;
  if (state.topic === FOCUS) {
    p.set('topics', state.interests.topics.join(','));
    min = state.interests.minImportance;
  } else if (state.topic === GENERAL) p.set('scope', 'general');
  else if (state.topic) p.set('topic', state.topic);
  // 「全部」只看身份自己的源；搜索时仍在全部内容里找
  else if (!$('q').value.trim()) p.set('scope', 'own');
  if ($('grp').value) p.set('grp', $('grp').value);
  if ($('days').value) p.set('days', $('days').value);
  if ($('important').checked) min = 4;
  if (min) p.set('min', String(min));
  if ($('starred').checked) p.set('starred', '1');
  if ($('rel').checked) p.set('rel', '1');
  const q = $('q').value.trim();
  if (q) p.set('q', q);
  p.set('limit', '30');
  return p;
}

// ---------------- 动态 ----------------
function dots(n) {
  if (!n) return null;
  const el = h('span', { class: 'dots', title: `重要度 ${n}/5` });
  for (let i = 1; i <= 5; i++) el.append(h('span', { class: i <= n ? '' : 'off', text: '•' }));
  return el;
}

const relTag = (it) => (it.relevance >= 2 ? h('span', { class: 'rel', title: it.relevance_zh || '与你当前的项目或关注相关', text: '与你相关' }) : null);

/** 已渲染条目的标题节点，补译完成后就地替换文字（不重建列表，展开状态不丢） */
const titleEls = new Map();

function renderItem(it) {
  const zhTitle = readingZh() ? it.title_zh || it.title : it.title;
  const li = h('li', { class: 'item' });
  const a = h('a', { class: 'title', href: '#', title: readingZh() && it.title_zh ? it.title : undefined, onclick: (e) => { e.preventDefault(); toggleOpen(it.id, li); }, text: zhTitle });
  titleEls.set(it.id, a);
  li.append(
  ...[
    h('div', { class: 'meta' }, h('span', { text: it.source_name }), h('span', { text: '·' }), h('span', { text: ago(it.published_at) }), dots(it.importance), it.starred ? h('span', { text: '★' }) : null),
    h('div', { class: 'title-row' }, a, relTag(it)),
    it.summary_zh ? h('p', { class: 'summary', text: it.summary_zh }) : !it.analyzed ? h('p', { class: 'summary muted', text: it.analysis_error ? '分析失败，展开后可重试' : '待分析' }) : null,
    it.topics.length ? h('div', { class: 'tags' }, it.topics.map((t) => h('span', { class: isGeneralTopic(t) ? 'tag gen' : 'tag', title: isGeneralTopic(t) ? '通用维度' : null, text: topicLabel(t) }))) : null,
    alsoBlock(it),
  ].filter((x) => x != null && x !== false));
  if (state.open.has(it.id)) li.append(renderDetailShell(it, li));
  return li;
}

/** 列表统一显示中文：把还没译的英文标题按批补译（每批 20 条），译好后就地更新；阅读语言是英文时不译 */
const titleTried = new Set();
let titleBusy = false;
async function ensureTitles() {
  if (!readingZh() || !state.meta?.llm.enabled || titleBusy) return;
  const rows = state.items.filter((it) => it.lang !== 'zh' && !it.title_zh && !titleTried.has(it.id)).slice(0, 20);
  if (!rows.length) return;
  for (const r of rows) titleTried.add(r.id);
  titleBusy = true;
  try {
    const { titles } = await api('/api/items/translate-titles', { method: 'POST', body: { ids: rows.map((r) => r.id) } });
    for (const t of titles ?? []) {
      const it = state.items.find((x) => x.id === t.id);
      if (!it) continue;
      it.title_zh = t.title_zh;
      const el = titleEls.get(t.id);
      if (el) {
        el.textContent = t.title_zh;
        el.attrs.title = it.title;
      }
    }
  } catch {
    /* 翻译失败不影响阅读，保留原文标题；下一轮采集还会补 */
  } finally {
    titleBusy = false;
  }
}

/** 同一事件的其他报道：默认折叠成「另有 N 个来源」，展开后列出来源与链接 */
const alsoOpen = new Set();
function alsoBlock(it) {
  const list = it.also ?? [];
  if (!list.length) return null;
  const box = h('div', { class: 'also' });
  const draw = () => {
    const on = alsoOpen.has(it.id);
    const btn = h('button', { type: 'button', class: 'link also-toggle', text: `另有 ${list.length} 个来源 ${on ? '▴' : '▾'}`, 'aria-expanded': on ? 'true' : 'false', onclick: () => (on ? alsoOpen.delete(it.id) : alsoOpen.add(it.id), draw()) });
    const rows = on ? h('ul', { class: 'also-list' }, list.map((a) => h('li', {}, h('span', { class: 'muted', text: `${a.source_name} · ${ago(a.published_at)}　` }), extLink(a.url, a.title)))) : null;
    box.replaceChildren(...[btn, rows].filter(Boolean));
  };
  draw();
  return box;
}

function renderDetailShell(it, li) {
  const box = h('div', { class: 'detail', text: '加载中…' });
  loadDetail(it.id, box, li);
  return box;
}

async function loadDetail(id, box, li) {
  try {
    const { item } = await api(`/api/items/${id}`);
    box.replaceChildren(...detailChildren(item, box, li));
  } catch (e) {
    box.replaceChildren(h('p', { class: 'err', text: e.message }));
  }
}

/** 展开英文条目时自动译一次；结果按条缓存在服务端，之后再打开直接读 */
const translating = new Set();
async function autoTranslate(item, trBox) {
  if (translating.has(item.id)) return;
  translating.add(item.id);
  try {
    const { translation } = await api(`/api/items/${item.id}/translate`, { method: 'POST', body: {} });
    trBox.replaceChildren(h('div', { text: translation }));
    trBox.dataset.done = '1';
    // 已经译好，去掉「翻译成中文」按钮
    for (const b of trBox.parentNode?.querySelectorAll?.('button') ?? []) if (b.textContent === '翻译成中文') b.remove();
  } catch (e) {
    trBox.textContent = `自动翻译失败：${e.message}（可点下方「翻译成中文」重试）`;
  } finally {
    translating.delete(item.id);
  }
}

function detailChildren(item, box, li) {
  const out = [];
  if (item.relevance >= 2 && item.relevance_zh) out.push(h('div', { class: 'label', text: '与你相关' }), h('p', { class: 'rel-why', text: item.relevance_zh }));
  if (item.analysis.length) {
    out.push(h('div', { class: 'label', text: '分析' }), h('ul', {}, item.analysis.map((a) => h('li', { text: a }))));
  } else if (item.analysis_error) {
    out.push(h('p', { class: 'err', text: item.analysis_error }));
  }
  const trBox = h('div', { class: 'translation' });
  const origBox = (label, text) =>
    h('details', { class: 'orig-fold' }, h('summary', { class: 'muted', text: label }), h('div', { class: 'excerpt', text }));
  if (item.lang === 'zh') {
    if (item.content) out.push(h('div', { class: 'label', text: '原文摘录' }), h('div', { class: 'excerpt', text: item.content }));
  } else if (!readingZh()) {
    // 阅读语言是英文：直接看原文，不自动翻译
    if (item.content) out.push(h('div', { class: 'label', text: '原文' }), h('div', { class: 'excerpt', text: item.content }));
  } else if (item.translation_zh) {
    out.push(h('div', { class: 'label', text: '中文翻译' }), h('div', { class: 'translation', text: item.translation_zh }));
    if (item.content) out.push(origBox('原文（英文）', item.content));
  } else if (item.content) {
    // 页面统一中文：英文条目打开时自动译一次（结果存在服务端，下次直接读）
    out.push(h('div', { class: 'label', text: '中文翻译' }), trBox, origBox('原文（英文）', item.content));
    trBox.textContent = state.meta?.llm.enabled ? '翻译中…' : '未配置模型，暂时只能看原文';
    if (state.meta?.llm.enabled) autoTranslate(item, trBox);
  }
  const actions = h('div', { class: 'actions' });
  actions.append(extLink(item.url, '阅读原文 ↗'));
  if (readingZh() && item.lang !== 'zh' && !item.translation_zh && item.content) {
    actions.append(
      h('button', {
        class: 'link',
        text: '翻译成中文',
        onclick: async (e) => {
          const b = e.currentTarget;
          if (trBox.dataset.done) {
            b.remove();
            return;
          }
          b.disabled = true;
          b.textContent = '翻译中…';
          try {
            const { translation } = await api(`/api/items/${item.id}/translate`, { method: 'POST', body: {} });
            trBox.replaceChildren(h('div', { text: translation }));
            trBox.dataset.done = '1';
            b.remove();
          } catch (err) {
            toast(err.message);
            b.disabled = false;
            b.textContent = '翻译成中文';
          }
        },
      }),
    );
  }
  actions.append(
    h('button', {
      class: 'link',
      text: item.analyzed ? '重新分析' : '分析',
      onclick: async (e) => {
        const b = e.currentTarget;
        b.disabled = true;
        b.textContent = '分析中…';
        try {
          const { item: fresh } = await api(`/api/items/${item.id}/analyze`, { method: 'POST', body: {} });
          replaceItem(fresh, li);
        } catch (err) {
          toast(err.message);
          b.disabled = false;
          b.textContent = '重试分析';
        }
      },
    }),
    h('button', {
      class: 'link',
      text: item.starred ? '取消收藏' : '收藏',
      onclick: async () => {
        try {
          await api(`/api/items/${item.id}/star`, { method: 'POST', body: { starred: !item.starred } });
          replaceItem({ ...item, starred: !item.starred }, li);
        } catch (err) {
          toast(err.message);
        }
      },
    }),
    kb.button({ itemId: item.id }),
  );
  out.push(actions);
  return out;
}

function replaceItem(fresh, li) {
  const i = state.items.findIndex((x) => x.id === fresh.id);
  if (i >= 0) state.items[i] = { ...state.items[i], ...fresh };
  li.replaceWith(renderItem(state.items[i] ?? fresh));
}

/** 从知识库跳回动态：展开指定资讯（不在当前列表里时放到最前面） */
async function openItem(id) {
  show('feed');
  try {
    const { item } = await api(`/api/items/${id}`);
    if (!state.items.some((x) => x.id === id)) state.items.unshift(item);
    state.open.add(id);
    $('list').replaceChildren(...state.items.map(renderItem));
    $('empty').hidden = true;
    window.scrollTo({ top: 0, behavior: 'smooth' });
  } catch (e) {
    toast(e.message);
  }
}

function toggleOpen(id, li) {
  if (state.open.has(id)) state.open.delete(id);
  else state.open.add(id);
  const it = state.items.find((x) => x.id === id);
  if (it) li.replaceWith(renderItem(it));
}

async function loadItems(reset = true) {
  if (state.loading) return;
  state.loading = true;
  try {
    const p = filters();
    if (!reset && state.cursor) p.set('before', String(state.cursor));
    const { items } = await api(`/api/items?${p}`);
    if (reset) {
      state.items = [];
      titleEls.clear();
      $('list').replaceChildren();
    }
    state.items.push(...items);
    $('list').append(...items.map(renderItem));
    state.cursor = items.length ? items[items.length - 1].published_at : state.cursor;
    $('more').hidden = items.length < 30;
    $('empty').hidden = state.items.length > 0;
    void ensureTitles();
    const who = state.meta.profile?.name;
    $('empty').textContent =
      state.topic === FOCUS
        ? '关注方向下暂时没有符合条件的内容，可以放宽重点程度或时间范围。'
        : state.topic === GENERAL || isGeneralTopic(state.topic)
          ? '通用维度下暂时没有内容。可以在「信息源」底部的「通用」里检查政策、楼市、财经的信息源是否启用。'
          : who
          ? `「${who}」的信息源还没有抓到内容，点右上角「刷新」立即采集（每小时的自动采集也会补上）。`
          : '暂无内容。点右上角「刷新」开始采集。';
  } catch (e) {
    toast(e.message);
  } finally {
    state.loading = false;
  }
}

function selectTopic(id) {
  if (id === FOCUS && !state.interests.topics.length) {
    openFocusEditor();
    return;
  }
  state.topic = id;
  renderTopics();
  loadItems();
}

function renderTopics() {
  const chip = (t, extra = '') => h('button', { class: `chip${extra}${state.topic === t.id ? ' on' : ''}`, 'aria-pressed': state.topic === t.id ? 'true' : 'false', text: t.label, onclick: () => selectTopic(t.id) });
  // 第一行：我的关注、全部，以及当前身份自己的主题
  $('topics').replaceChildren(chip({ id: FOCUS, label: '★ 我的关注' }, ' focus'), chip({ id: '', label: '全部' }), ...ownTopics().map((t) => chip(t)));
  // 第二行：通用维度（政策、楼市、财经股票…），不属于任何身份，单独一行
  const gen = generalTopics();
  const row = $('gen-topics');
  row.hidden = !gen.length;
  row.replaceChildren(
    ...(gen.length
      ? [h('span', { class: 'gen-label', text: '通用' }), chip({ id: GENERAL, label: '全部通用' }, ' gen'), ...gen.map((t) => chip(t, ' gen'))]
      : []),
  );
  const p = state.meta.profile;
  $('scope-hint').replaceChildren(
    ...(p
      ? [h('span', { text: `身份「${p.name}」· 关注 ${p.focus.slice(0, 3).join('、')}${p.focus.length > 3 ? ' 等' : ''}` }), h('button', { class: 'link', text: '换身份', onclick: () => show('sources') })]
      : []),
  );
  const bar = $('focus-bar');
  bar.hidden = state.topic !== FOCUS;
  if (!bar.hidden) {
    const minText = { 0: '全部内容', 3: '重要度 ≥3', 4: '只看重要（≥4）' }[state.interests.minImportance];
    bar.replaceChildren(
      h('span', { text: `关注：${state.interests.topics.map(topicLabel).join('、')} · ${minText}` }),
      h('button', { class: 'link', text: '调整', onclick: openFocusEditor }),
    );
  }
  renderDigests();
}

// ---------------- 主题小结与趋势 ----------------
/** 「我的关注」的一张个人小结：近期相关更新、与项目的关联、建议 */
const DIGEST_FOCUS = 'focus';

/**
 * 选中某个主题时显示该主题的小结与趋势；「我的关注」下是一张个人化的小结（更新 / 与你的关系 / 建议）；
 * 「全部通用」下按通用维度各一张卡片（第一张展开，其余折叠，展开时才取数）
 */
function renderDigests() {
  if (state.topic === GENERAL) {
    $('digests').replaceChildren(...generalTopics().map((t, i) => digestCard(t.id, i === 0)));
    return;
  }
  const ids = state.topic === FOCUS ? (state.interests.topics.length ? [DIGEST_FOCUS] : []) : state.topic ? [state.topic] : [];
  $('digests').replaceChildren(...ids.map((id) => digestCard(id, true)));
}

/** 展开时才向服务端取；还没有时可以手动生成，已有的可以手动更新 */
function digestCard(topicId, startOpen) {
  const focusOn = topicId === DIGEST_FOCUS;
  const name = focusOn ? '我的关注' : topicLabel(topicId);
  const suffix = focusOn ? '更新、关联与建议' : '小结与趋势';
  let open = startOpen;
  let loaded = false;
  let busy = false;
  let digest = null;
  let err = '';
  let refsOpen = false;
  const head = h('div', { class: 'digest-head' });
  const body = h('div', { class: 'digest-body brief' });
  const card = h('section', { class: 'digest', 'aria-label': `${name} ${suffix}` }, head, body);
  const load = async () => {
    try {
      digest = (await api(`/api/digest?topic=${encodeURIComponent(topicId)}`)).digest;
    } catch (e) {
      err = e.message;
    }
    loaded = true;
    draw();
  };
  const refresh = async () => {
    busy = true;
    draw();
    try {
      digest = (await api('/api/digest', { method: 'POST', body: { topic: topicId } })).digest;
      err = '';
    } catch (e) {
      toast(e.message);
    } finally {
      busy = false;
      draw();
    }
  };
  function draw() {
    head.replaceChildren(
      ...[
        h('button', { type: 'button', class: 'digest-title', 'aria-expanded': open ? 'true' : 'false', text: `${open ? '▾' : '▸'} ${name} · ${suffix}`, onclick: () => { open = !open; if (open && !loaded) load(); draw(); } }),
        open && digest ? h('span', { class: 'muted', text: `基于近 ${digest.days} 天 ${digest.items.length} 条 · ${ago(digest.created_at)}更新` }) : null,
        h('span', { class: 'spacer' }),
        open && state.meta?.llm.enabled ? h('button', { type: 'button', class: 'link', disabled: busy, text: busy ? '生成中…' : digest ? '更新' : '生成', onclick: refresh }) : null,
      ].filter(Boolean),
    );
    body.hidden = !open;
    if (!open) return;
    if (!loaded) return body.replaceChildren(h('p', { class: 'muted', text: '加载中…' }));
    if (err) return body.replaceChildren(h('p', { class: 'muted', text: err }));
    if (!digest)
      return body.replaceChildren(
        h('p', {
          class: 'muted',
          text: focusOn
            ? '还没有小结。近 7 天有关注方向里已分析的资讯后可以随采集自动生成，也可以点「生成」，会结合你的项目与记忆写关联和建议。'
            : '还没有这个主题的小结。近 7 天已分析的条目达到 3 条后会随采集自动生成，也可以点「生成」。',
        }),
      );
    const nodes = renderMarkdown(digest.content, digest.items);
    const refs = nodes.length && nodes[nodes.length - 1].className === 'refs' ? nodes.pop() : null;
    if (refs) {
      refs.hidden = !refsOpen;
      nodes.push(h('button', { type: 'button', class: 'link', text: `${refsOpen ? '收起' : '查看'}来源（${digest.items.length}）`, onclick: () => { refsOpen = !refsOpen; draw(); } }), refs);
    }
    body.replaceChildren(...nodes);
  }
  if (open) load();
  draw();
  return card;
}

// ---------------- 我的关注 ----------------
let focusDraft = new Set();
function openFocusEditor() {
  focusDraft = new Set(state.interests.topics);
  const box = $('focus-topics');
  const chip = (t) =>
    h('button', {
      type: 'button',
      class: `chip${t.general ? ' gen' : ''}${focusDraft.has(t.id) ? ' on' : ''}`,
      'aria-pressed': focusDraft.has(t.id) ? 'true' : 'false',
      text: t.label,
      onclick: () => {
        if (focusDraft.has(t.id)) focusDraft.delete(t.id);
        else focusDraft.add(t.id);
        draw();
      },
    });
  // 身份的方向与通用维度分两组
  const group = (label, list) => (list.length ? [h('span', { class: 'gen-label', text: label }), ...list.map(chip), h('span', { class: 'chip-break' })] : []);
  const draw = () => box.replaceChildren(...group(state.meta.profile?.name ?? '身份', ownTopics()), ...group('通用', generalTopics()));
  draw();
  $('focus-min').value = String(state.interests.minImportance);
  $('focus-edit').hidden = false;
}

async function saveFocus(e) {
  e.preventDefault();
  if (!focusDraft.size) {
    toast('至少选择一个方向');
    return;
  }
  try {
    const { interests } = await api('/api/prefs/interests', { method: 'PUT', body: { topics: [...focusDraft], minImportance: Number($('focus-min').value) } });
    state.interests = interests;
    $('focus-edit').hidden = true;
    selectTopic(FOCUS);
    toast('已保存我的关注');
  } catch (err) {
    toast(err.message);
  }
}

// ---------------- 清理情报 ----------------
const dayStart = (v) => new Date(`${v}T00:00:00`).getTime();
const dayEnd = (v) => new Date(`${v}T23:59:59.999`).getTime();

async function regenerateToday(btn) {
  const t = new Date();
  const day = `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, '0')}-${String(t.getDate()).padStart(2, '0')}`;
  const body = { from: dayStart(day), to: dayEnd(day) };
  btn.disabled = true;
  try {
    const pre = await api('/api/regenerate', { method: 'POST', body: { ...body, dryRun: true } });
    const keep = [pre.keptStarred ? `${pre.keptStarred} 条已收藏` : '', pre.keptInKb ? `${pre.keptInKb} 条已存入知识库` : ''].filter(Boolean).join('、');
    const msg = [
      `将重新生成今天（${day}）的情报：`,
      pre.deleted ? `1. 删除今天发布的 ${pre.deleted} 条${keep ? `（${keep}的保留）` : ''}` : '1. 今天暂无可删除的条目',
      `2. 重新获取全部 ${pre.sources} 个信息源（忽略缓存）并重新分析`,
      '3. 重新生成各主题的小结与趋势',
      '已删除的条目无法恢复；信息源里已经下架的内容不会回来。继续？',
    ].join('\n');
    if (!confirm(msg)) return;
    const r = await api('/api/regenerate', { method: 'POST', body });
    toast(r.message);
    state.wasRunning = true;
    await refreshStatus();
  } catch (e) {
    toast(e.message);
  } finally {
    btn.disabled = false;
  }
}

function buildPurge() {
  const box = $('purge-box');
  const today = new Date();
  const iso = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  const mode = (value, text, on) => h('label', { class: 'check' }, h('input', { type: 'radio', name: 'purge-mode', value, checked: on }), ` ${text}`);
  const allRadio = mode('all', '全部情报', false);
  const rangeRadio = mode('range', '日期区间（按发布日期）', true);
  const from = h('input', { type: 'date', 'aria-label': '开始日期', max: iso(today) });
  const to = h('input', { type: 'date', 'aria-label': '结束日期', max: iso(today) });
  from.value = to.value = iso(today);
  const radios = [allRadio, rangeRadio].map((l) => l.children[0]);
  radios[1].checked = true;
  const isAll = () => radios[0].checked;
  const sync = () => {
    from.disabled = to.disabled = isAll();
  };
  for (const r of radios) r.addEventListener('change', sync);
  const autoLabel = h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: true }), ' 同时删除系统自动存入知识库的条目（Wiki 里对它们的引用会失效）');
  const dropAuto = autoLabel.children[0];
  dropAuto.checked = true;
  const go = h('button', { type: 'button', class: 'danger', text: '删除', onclick: () => run(go) });
  async function run(btn) {
    const range = isAll() ? { all: true } : { from: dayStart(from.value), to: dayEnd(to.value) };
    if (!isAll() && (!from.value || !to.value || Number.isNaN(range.from) || Number.isNaN(range.to))) return toast('请选择开始和结束日期');
    if (!isAll() && range.from > range.to) return toast('开始日期不能晚于结束日期');
    const drop = dropAuto.checked;
    const body = { ...range, dropAutoKb: drop };
    btn.disabled = true;
    try {
      const pre = await api('/api/items/purge', { method: 'POST', body: { ...body, dryRun: true } });
      if (!pre.deleted) {
        const hint = !drop && pre.autoKb ? `（其中 ${pre.autoKb} 条是系统自动存入的，勾选「同时删除系统自动存入知识库的条目」可一并清理）` : '';
        return toast(pre.matched ? `范围内 ${pre.matched} 条都是已收藏或已在知识库里的，没有可删除的${hint}` : '这个范围内没有情报');
      }
      const keep = [pre.keptStarred ? `${pre.keptStarred} 条已收藏` : '', pre.keptInKb ? `${pre.keptInKb} 条已存入知识库` : ''].filter(Boolean).join('、');
      const auto = drop && pre.autoKb ? `\n其中 ${pre.autoKb} 条是系统自动存入知识库的，会连同知识库资料一起删除。` : '';
      const what = isAll() ? '全部情报' : `${from.value} 至 ${to.value} 的情报`;
      if (!confirm(`将删除${what}共 ${pre.deleted} 条，无法恢复。${auto}${keep ? `\n${keep}的会保留。` : ''}\n删除后这些条目不会再被重新采集。继续？`)) return;
      const r = await api('/api/items/purge', { method: 'POST', body });
      toast(`已删除 ${r.deleted} 条${keep ? `，保留 ${keep}` : ''}`);
      box.hidden = true;
      state.open.clear();
      await loadItems();
      await refreshStatus();
    } catch (e) {
      toast(e.message);
    } finally {
      btn.disabled = false;
    }
  }
  box.replaceChildren(
    h('div', { class: 'purge-row' }, h('strong', { text: '清理情报' }), h('span', { class: 'muted', text: '已收藏的、手动存入知识库的条目会保留' })),
    h('div', { class: 'purge-row' }, allRadio, rangeRadio, from, h('span', { text: '至' }), to),
    h('div', { class: 'purge-row' }, autoLabel),
    h('div', { class: 'purge-row' }, go, h('button', { type: 'button', class: 'ghost', text: '取消', onclick: () => (box.hidden = true) })),
  );
  sync();
}

// ---------------- 状态与刷新 ----------------
let pollTimer;
async function refreshStatus() {
  try {
    const { state: st, stats } = await api('/api/status');
    const text = st.running ? `${st.phase}…` : `今日 ${stats.today} 条 · 待分析 ${stats.pending}`;
    $('status').textContent = state.meta?.llm.enabled ? text : `${text} · 未配置模型`;
    $('refresh').disabled = st.running;
    clearTimeout(pollTimer);
    if (st.running) {
      pollTimer = setTimeout(async () => {
        await refreshStatus();
      }, 3000);
      state.wasRunning = true;
    } else if (state.wasRunning) {
      state.wasRunning = false;
      toast(st.lastResult || '完成');
      loadItems();
    }
  } catch {
    /* 忽略 */
  }
}

// ---------------- Markdown 渲染 ----------------
/** 把模型输出的简化 Markdown 转为 DOM（全部 textContent，不解析 HTML）；[n] 映射为服务端给出的来源链接 */
/** opts（Wiki 用）：wikiLink(slug, 文字)、cite(doc, ord)、image(id, alt) 分别返回 [[链接]]、[^doc:ord] 引用、![](asset:id) 图片的节点；不传时行为不变 */
function renderMarkdown(content, refList = [], opts = {}) {
  const refs = new Map(refList.map((x) => [x.n, x]));
  const wikiMode = Boolean(opts.wikiLink || opts.cite || opts.image);
  const WIKI_RE = /!\[([^\]\n]*)\]\(asset:(\d{1,9})\)|\[\[([^[\]|\n]{1,120})(?:\|([^[\]\n]{0,120}))?\]\]|\[\^(\d{1,9}):(\d{1,6})\]/g;
  const inline = (text) => {
    const line = text.replace(/\*\*/g, '').replace(/`/g, '');
    if (!wikiMode) return refInline(line);
    const parts = [];
    let last = 0;
    for (const m of line.matchAll(WIKI_RE)) {
      parts.push(...refInline(line.slice(last, m.index)));
      if (m[2] !== undefined) parts.push(opts.image ? opts.image(Number(m[2]), m[1]) : m[1]);
      else if (m[3] !== undefined) parts.push(opts.wikiLink ? opts.wikiLink(m[3].trim(), (m[4] ?? '').trim()) : (m[4] || m[3]));
      else parts.push(opts.cite ? opts.cite(Number(m[5]), Number(m[6])) : m[0]);
      last = m.index + m[0].length;
    }
    parts.push(...refInline(line.slice(last)));
    return parts;
  };
  const refInline = (line) => {
    const parts = [];
    let last = 0;
    for (const m of line.matchAll(/\[(\d{1,3})\]/g)) {
      parts.push(line.slice(last, m.index));
      const r = refs.get(Number(m[1]));
      parts.push(r ? h('sup', {}, extLink(r.url, `${m[1]}`)) : m[0]);
      last = m.index + m[0].length;
    }
    parts.push(line.slice(last));
    return wikiMode ? parts.flatMap(linkify) : parts;
  };
  /** Wiki 页面里的裸 http(s) 网址（趋势页的「依据」）变成外链；只认 http/https，其余保持文字 */
  const linkify = (part) => {
    if (typeof part !== 'string') return [part];
    const out = [];
    let last = 0;
    for (const m of part.matchAll(/https?:\/\/[^\s<>"'（）()]+/g)) {
      out.push(part.slice(last, m.index), extLink(m[0], m[0]));
      last = m.index + m[0].length;
    }
    out.push(part.slice(last));
    return out.filter((x) => x !== '');
  };
  const cells = (line) => line.replace(/^\|/, '').replace(/\|$/, '').split('|').map((c) => c.trim());
  const nodes = [];
  let ul = null;
  let table = null;
  for (const raw of content.split('\n')) {
    const line = raw.trim();
    if (!line.startsWith('|')) table = null;
    if (!line) {
      ul = null;
      continue;
    }
    if (line.startsWith('|')) {
      ul = null;
      if (/^\|?[\s:|-]+\|?$/.test(line)) continue; // 表头分隔行
      if (!table) {
        table = h('tbody');
        nodes.push(h('div', { class: 'table-wrap' }, h('table', {}, table)));
        table.append(h('tr', {}, cells(line).map((c) => h('th', {}, inline(c)))));
      } else table.append(h('tr', {}, cells(line).map((c) => h('td', {}, inline(c)))));
    } else if (/^#{1,2}\s/.test(line)) {
      ul = null;
      nodes.push(h('h3', { text: line.replace(/^#+\s*/, '').replace(/\*\*/g, '') }));
    } else if (/^#{3,6}\s/.test(line)) {
      ul = null;
      nodes.push(h('h4', { text: line.replace(/^#+\s*/, '').replace(/\*\*/g, '') }));
    } else if (/^[-*•]\s|^\d+[.、)]\s/.test(line)) {
      if (!ul) nodes.push((ul = h('ul')));
      ul.append(h('li', {}, inline(line.replace(/^([-*•]|\d+[.、)])\s*/, ''))));
    } else if (/^-{3,}$/.test(line)) {
      ul = null;
    } else {
      ul = null;
      nodes.push(h('p', {}, inline(line)));
    }
  }
  // 新评审的正文自带「## 出处」（编号可点开原文），不再重复列来源
  if (refList.length && !/^## 出处\s*$/m.test(content)) {
    nodes.push(h('div', { class: 'refs' }, h('div', { text: '来源' }), h('ol', {}, refList.map((x) => h('li', {}, extLink(x.url, x.title), h('span', { text: ` · ${x.source}` }))))));
  }
  return nodes;
}

// ---------------- 信息源 ----------------
/** pane：'' 是当前身份的信息源；'general' 是全部通用源；'general:<大类>' 是某个通用大类 */
const srcState = { list: [], query: '', editing: null, profiles: [], active: '', general: null, showOthers: false, pane: '' };

/** 通用源（政策 / 楼市 / 财经股票）：按 profiles.json 里的分组列出，每组一次，没归组的放到「其它」 */
function generalGroups(rows) {
  const cats = srcState.general?.categories ?? [];
  const byId = new Map(rows.map((s) => [s.id, s]));
  const used = new Set();
  const out = cats.map((c) => {
    const list = (c.sourceIds ?? []).map((id) => byId.get(id)).filter((s) => s && !used.has(s.id));
    for (const s of list) used.add(s.id);
    return { label: c.label, list };
  });
  const rest = rows.filter((s) => !used.has(s.id));
  if (rest.length) out.push({ label: '其它', list: rest });
  return out.filter((g) => g.list.length);
}

/** 信息源页分两行：「我的身份」各身份，「通用」全部通用 + 各大类；两行同级，点哪个就只列哪部分的信息源 */
function renderProfiles() {
  const inGeneral = srcState.pane !== '';
  const cur = srcState.profiles.find((p) => p.id === srcState.active);
  const g = srcState.general;
  const idChip = (p) => {
    const active = p.id === srcState.active;
    const on = active && !inGeneral;
    return h('button', {
      type: 'button',
      class: `chip${on ? ' on' : ''}${active && inGeneral ? ' cur' : ''}`,
      title: `${p.who}\n关注点：${p.focus.join('、')}${active ? '\n（当前身份）' : ''}`,
      'aria-pressed': on ? 'true' : 'false',
      text: `${p.name}（${p.count}）`,
      onclick: () => (active ? showSrcPane('') : switchProfile(p)),
    });
  };
  const genChip = (pane, text) =>
    h('button', { type: 'button', class: `chip gen${srcState.pane === pane ? ' on' : ''}`, 'aria-pressed': srcState.pane === pane ? 'true' : 'false', text, onclick: () => showSrcPane(pane) });
  const nodes = [
    h('div', { class: 'profile-row' }, h('span', { class: 'muted row-label', text: '我的身份' }), h('div', { class: 'chips' }, srcState.profiles.map(idChip))),
  ];
  if (g) {
    nodes.push(
      h(
        'div',
        { class: 'profile-row gen-row', role: 'group', 'aria-label': g.name },
        h('span', { class: 'gen-label row-label', text: g.name }),
        h('div', { class: 'chips' }, genChip('general', `全部${g.name}（${g.count}）`), ...g.categories.map((c) => genChip(`general:${c.label}`, `${c.label}（${(c.sourceIds ?? []).length}）`))),
      ),
    );
  }
  if (inGeneral && g) {
    nodes.push(h('div', { class: 'profile-info' }, h('div', { text: `${g.name} · 所有身份共用` }), h('div', { class: 'muted', text: g.why })));
  } else if (cur) {
    nodes.push(
      h(
        'div',
        { class: 'profile-info' },
        h('div', { text: `适用：${cur.who}` }),
        h('div', { text: `关注点：${cur.focus.join('、')}` }),
        h('div', { class: 'muted', text: `为什么是这些源：${cur.why}` }),
        h('div', { class: 'muted', text: `共 ${cur.count} 个内置信息源、${cur.topicCount} 个主题（按钮上的数字是信息源数量）` }),
      ),
    );
  }
  $('profile-bar').replaceChildren(...nodes);
}

function showSrcPane(pane) {
  srcState.pane = pane;
  srcState.showOthers = false;
  srcState.editing = null;
  renderProfiles();
  renderSources();
}

/** 切换身份后重新取主题与关注：主题栏、「我的关注」都只保留当前身份的范围 */
async function reloadScope() {
  const [meta, prefs] = await Promise.all([api('/api/meta'), api('/api/prefs/interests')]);
  state.meta = meta;
  state.interests = prefs.interests;
  const ids = new Set(state.meta.topics.map((t) => t.id));
  if (state.topic === FOCUS) {
    if (!state.interests.topics.length) state.topic = '';
  } else if (state.topic === GENERAL) {
    if (!generalTopics().length) state.topic = '';
  } else if (state.topic && !ids.has(state.topic)) {
    state.topic = '';
  }
  renderTopics();
  await loadItems();
}

async function loadProfiles() {
  try {
    const r = await api('/api/profiles');
    srcState.profiles = r.profiles;
    srcState.active = r.active;
    srcState.general = r.general ?? null;
    renderProfiles();
    // 通用块的分组来自这里；信息源可能先到，补一次渲染
    if (srcState.list.length) renderSources();
  } catch (e) {
    toast(e.message);
  }
}

async function switchProfile(p) {
  if (p.id === srcState.active) return;
  const msg = `切换为「${p.name}」：启用该身份的 ${p.count} 个内置信息源，停用其它身份的内置信息源。\n你对内置源做过的启用 / 停用调整会被重置；通用信息源和自己添加的源不受影响，已抓取的条目会保留。继续？`;
  if (!confirm(msg)) return;
  try {
    const r = await api('/api/profiles/activate', { method: 'POST', body: { id: p.id } });
    toast(`已切换为「${r.name}」，启用 ${r.enabled} 个信息源${r.kept ? `，保留 ${r.kept} 个通用信息源` : ''}；下一轮采集（每小时）或点「刷新」后出现新内容`);
    srcState.showOthers = false;
    srcState.pane = '';
    await Promise.all([loadProfiles(), loadSources()]);
    await reloadScope();
    // 分析路径要用新身份的口径、主题和 skill（来自 /api/meta）
    renderAnalysisPath();
    renderSkillPanel();
  } catch (e) {
    toast(e.message);
  }
}

const srcMatches = (s, q) => {
  if (!q) return true;
  const hay = `${s.name} ${s.url} ${(state.meta?.groups ?? {})[s.grp] ?? s.grp}`.toLowerCase();
  return q
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean)
    .every((t) => hay.includes(t));
};

function sourceEditRow(s) {
  const name = h('input', { name: 'name', value: s.name, maxlength: '80', 'aria-label': '名称' });
  const url = h('input', { name: 'url', value: s.url, type: 'url', 'aria-label': '订阅地址' });
  const zh = h('input', { type: 'checkbox', checked: s.lang === 'zh' ? true : null });
  const filter = h('input', { type: 'checkbox', checked: s.filter ? true : null });
  const save = h('button', { type: 'button', text: '保存' });
  save.addEventListener('click', async () => {
    save.disabled = true;
    try {
      const r = await api(`/api/sources/${encodeURIComponent(s.id)}/update`, { method: 'POST', body: { name: name.value, url: url.value, lang: zh.checked ? 'zh' : 'en', filter: filter.checked } });
      toast(r.error ? `已保存，但抓取失败：${r.error}` : r.newItems ? `已保存，新增 ${r.newItems} 条` : '已保存');
      srcState.editing = null;
      loadSources();
    } catch (err) {
      toast(err.message);
      save.disabled = false;
    }
  });
  return h(
    'div',
    { class: 'src src-edit' },
    name,
    url,
    h('label', { class: 'check' }, zh, ' 中文'),
    h('label', { class: 'check' }, filter, ' 只保留关注主题'),
    save,
    h('button', { type: 'button', class: 'link', text: '取消', onclick: () => ((srcState.editing = null), renderSources()) }),
  );
}

/** 单个信息源一行：状态点、名称、抓取情况、启用开关；自定义源多出编辑 / 删除 */
function sourceRow(s) {
  if (srcState.editing === s.id) return sourceEditRow(s);
  const ok = s.last_ok_at && (!s.last_error || s.last_ok_at >= s.last_fetch_at);
  const info = s.last_error ? s.last_error : s.last_fetch_at ? `${ago(s.last_fetch_at)} · 共 ${s.item_count} 条` : '未抓取';
  return h(
    'div',
    { class: 'src' },
    h('span', { class: `dot ${s.last_error ? 'bad' : ok ? 'ok' : ''}`, title: s.last_error || '' }),
    h('span', { class: 'name' }, extLink(s.url, s.name)),
    h('span', { class: 'info', text: info }),
    h('input', {
      type: 'checkbox',
      checked: s.enabled ? true : null,
      title: '启用',
      onchange: async (e) => {
        try {
          await api(`/api/sources/${encodeURIComponent(s.id)}/toggle`, { method: 'POST', body: { enabled: e.target.checked } });
          s.enabled = e.target.checked ? 1 : 0;
        } catch (err) {
          toast(err.message);
          e.target.checked = !e.target.checked;
        }
      },
    }),
    s.custom ? h('button', { class: 'link', text: '编辑', onclick: () => ((srcState.editing = s.id), renderSources()) }) : null,
    s.custom
      ? h('button', {
          class: 'link',
          text: '删除',
          onclick: async () => {
            if (!confirm(`删除「${s.name}」及其全部条目？`)) return;
            try {
              await api(`/api/sources/${encodeURIComponent(s.id)}`, { method: 'DELETE' });
              loadSources();
            } catch (err) {
              toast(err.message);
            }
          },
        })
      : null,
  );
}

/** 通用视图：全部通用源按大类分组，或只列某个大类 */
function renderGeneralSources(general) {
  const g = srcState.general;
  const cat = srcState.pane.startsWith('general:') ? srcState.pane.slice('general:'.length) : '';
  const groups = generalGroups(general).filter((x) => !cat || x.label === cat);
  const rows = groups.flatMap((x) => x.list);
  const on = (l) => l.filter((s) => s.enabled).length;
  const summary = cat ? `${cat} ${rows.length} 个信息源，已启用 ${on(rows)} 个` : `${g?.name ?? '通用'}共 ${general.length} 个信息源，已启用 ${on(general)} 个`;
  const nodes = [h('div', { class: 'muted src-summary' }, summary)];
  if (!rows.length) nodes.push(h('p', { class: 'empty', text: '这里还没有信息源。' }));
  for (const x of groups) {
    if (!cat) nodes.push(h('div', { class: 'grp-title sub', text: x.label }));
    for (const s of x.list) nodes.push(sourceRow(s));
  }
  $('sources').replaceChildren(...nodes);
  renderAnalysisPath();
}

function renderSources() {
  const q = srcState.query.trim();
  // 自己添加的源不属于通用，通用视图下不显示添加表单
  $('add-source').hidden = srcState.pane !== '';
  // 通用源（政策 / 楼市 / 财经股票）不属于任何身份，在「通用」那一行单独查看；身份视图只显示当前身份的源与自定义源
  const general = srcState.list.filter((s) => s.general);
  if (!q && srcState.pane) return renderGeneralSources(general);
  const own = srcState.list.filter((s) => !s.general);
  const mine = own.filter((s) => s.in_profile !== false || s.enabled);
  const others = own.filter((s) => !mine.includes(s));
  const pool = q || srcState.showOthers ? own : mine;
  const shown = pool.filter((s) => srcMatches(s, q));
  // 搜索时在全部信息源里找，包括通用源
  const shownGeneral = q ? general.filter((s) => srcMatches(s, q)) : [];
  const cur = srcState.profiles.find((p) => p.id === srcState.active);
  const byGrp = new Map();
  for (const s of shown) {
    if (!byGrp.has(s.grp)) byGrp.set(s.grp, []);
    byGrp.get(s.grp).push(s);
  }
  const summary = q
    ? `在全部 ${srcState.list.length} 个信息源中匹配 ${shown.length + shownGeneral.length} 个`
    : `${cur ? `「${cur.name}」` : '当前'}的 ${mine.length} 个信息源，已启用 ${mine.filter((s) => s.enabled).length} 个${srcState.showOthers ? `；另含其它身份的 ${others.length} 个` : ''}`;
  const nodes = [
    h(
      'div',
      { class: 'muted src-summary' },
      summary,
      !q && others.length
        ? h('button', { type: 'button', class: 'link', text: srcState.showOthers ? '收起其它身份的信息源' : `显示其它身份的信息源（${others.length}）`, onclick: () => ((srcState.showOthers = !srcState.showOthers), renderSources()) })
        : null,
    ),
  ];
  if (!shown.length && !shownGeneral.length) nodes.push(h('p', { class: 'empty', text: q ? '没有匹配的信息源。' : '这个身份下还没有信息源。' }));
  for (const [grp, list] of byGrp) {
    nodes.push(h('div', { class: 'grp-title', text: state.meta.groups[grp] ?? grp }));
    for (const s of list) nodes.push(sourceRow(s));
  }
  // 搜索结果里的通用源：所有身份共用，切换身份不改这里的启用状态
  const g = srcState.general;
  if (g && shownGeneral.length) {
    nodes.push(h('div', { class: 'grp-title general' }, `${g.name} · 所有身份共用`));
    for (const cat of generalGroups(shownGeneral)) {
      nodes.push(h('div', { class: 'grp-title sub', text: cat.label }));
      for (const s of cat.list) nodes.push(sourceRow(s));
    }
  }
  $('sources').replaceChildren(...nodes);
  renderAnalysisPath();
}

async function loadSources() {
  try {
    const [{ sources }, sk] = await Promise.all([api('/api/sources'), api('/api/analysis-skills').catch(() => null)]);
    srcState.list = sources;
    if (sk) Object.assign(skillState, { list: sk.skills, limits: sk.limits });
    renderSources();
    renderSkillPanel();
  } catch (e) {
    toast(e.message);
  }
}

// ---------------- 分析路径 + 我的分析方法 ----------------
// 信息源页底部：只讲上面选中的那一块（某个身份、全部通用或某个通用大类）拿到信息后怎么分析，
// 每一步标明靠数据、规则、大模型还是方法库（skill）；内容与 packs/radar 的实际流程一致。读者可以加自己的分析方法。
const skillState = { list: [], limits: { max: 8, name: 40, body: 6000 }, editing: null };

const PATH_KINDS = { data: '数据', rule: '规则', llm: '大模型', skill: '方法库' };
/** 通用信息源三类的叫法（sources.json 的 grp） */
const GENERAL_KINDS = { reg: '官方数据与讲话', media: '专业媒体', blog: '经济学家与投资人专栏' };

function pathStep(k, ...body) {
  return h('li', {}, h('span', { class: `apath-k k-${k}`, text: PATH_KINDS[k] }), h('div', { class: 'apath-body' }, ...body));
}

function countBy(rows, names) {
  const n = new Map();
  for (const s of rows) n.set(s.grp, (n.get(s.grp) ?? 0) + 1);
  return [...n].sort((a, b) => b[1] - a[1]).map(([g, c]) => `${names[g] ?? g} ${c} 个`).join('、');
}

/** 适用于这些主题的读者方法（启用中；没勾主题的算所有主题） */
function userSkillsFor(topicIds) {
  return skillState.list.filter((s) => s.enabled && (!s.topics.length || s.topics.some((id) => topicIds.includes(id))));
}

function userSkillStep(topicIds) {
  const mine = userSkillsFor(topicIds);
  return pathStep(
    'skill',
    mine.length
      ? `你的方法：${mine.map((s) => `「${s.name}」`).join('、')}，会一起交给模型，用到的那一条注明方法名。`
      : '你的方法：还没有适用于这里的方法，可以在下面添加。',
  );
}

function frameBlock(title, text) {
  return h('div', { class: 'apath-frame' }, h('strong', { text: title }), h('p', { text }));
}

/** 当前身份的分析路径：信息源 → 打主题 → 按身份口径分析 → 按身份的分析思路和 skill 写小结 */
function profilePath() {
  const p = state.meta?.profile;
  if (!p) return [];
  const sources = srcState.list.filter((s) => !s.general && s.in_profile !== false && s.enabled);
  const topics = (state.meta.topics ?? []).filter((t) => !t.general);
  const ids = topics.map((t) => t.id);
  const skills = p.skills ?? [];
  const steps = [
    pathStep('data', `信息源：启用中的 ${sources.length} 个——${countBy(sources, state.meta.groups ?? {}) || '无'}。`),
    pathStep('rule', `打主题：标题和正文前 3000 字按「${topics.map((t) => t.label).join('、')}」这 ${topics.length} 个主题的关键词匹配；标了「只保留关注主题」的综合站点，没命中的条目直接丢弃。`),
    pathStep('llm', `单条分析：以${p.role}从业者的口径写中文标题、一句话摘要和要点；重要度按「${p.importance}」打分；填了所在城市或有记忆时，再判断与你的相关度。只依据原文，不编造。`),
    pathStep('llm', `主题小结：每个主题取近 7 天、重要度 ≥2 的 3–30 条，写「本期小结」和「趋势分析」，趋势分析重点讲${p.angle}；每条用 [编号] 指向原文，证据不足写「信号较弱」，不预测具体数字和日期。`),
    p.frame ? pathStep('skill', `分析思路：趋势分析按「${p.name}」自己的思路来写，每个身份各不相同。`, frameBlock(`${p.name}的分析思路`, p.frame)) : null,
    skills.length
      ? pathStep(
          'skill',
          '调用的 skill：写趋势分析时把下面这些开源 skill 的方法段落交给模型，只借框架和判断标准，跳过其中询问用户、跑脚本、按模板出文档的步骤；用到的那一条注明方法名。',
          h(
            'ul',
            { class: 'apath-skills' },
            skills.map((s) => h('li', {}, h('strong', { text: s.label }), h('span', { class: 'muted', text: ` ${s.lib} / ${s.skill}${s.loaded ? '' : ' · 本机没找到，暂未调用'}` }))),
          ),
        )
      : pathStep('skill', '调用的 skill：这个身份没有接入现成的 skill 库（本机的 pm-skills 面向产品与增长，marketingskills 面向营销），趋势分析只按上面的分析思路写；可以在下面添加你自己的方法。'),
    userSkillStep(ids),
    pathStep('data', '趋势预测：重要度 ≥3 的条目还会作为每周 Wiki 趋势预测的材料（按领域关键词筛选，写趋势判断和置信度，并与上一期对比）。'),
  ];
  return [h('h3', { text: `「${p.name}」的分析路径` }), h('ol', { class: 'apath-steps' }, steps)];
}

/** 通用维度的分析路径：pane 为 general（全部）或 general:<大类> */
function generalPath(pane) {
  const cat = pane.startsWith('general:') ? pane.slice('general:'.length) : '';
  const cats = (srcState.general?.categories ?? []).filter((c) => !cat || c.label === cat);
  const ids = cats.flatMap((c) => c.topics ?? []);
  const topics = (state.meta?.topics ?? []).filter((t) => ids.includes(t.id));
  const groups = generalGroups(srcState.list.filter((s) => s.general)).filter((x) => !cat || x.label === cat);
  const rows = groups.flatMap((x) => x.list);
  const on = rows.filter((s) => s.enabled);
  const name = cat || '通用维度';
  const steps = [
    pathStep('data', `信息源：${rows.length} 个，启用 ${on.length} 个——${countBy(on, GENERAL_KINDS) || '无'}。所有身份共用，切换身份不影响。`),
    pathStep('rule', `打主题：按「${topics.map((t) => t.label).join('、')}」的关键词匹配；内容杂的综合栏目只保留命中这些关键词的文章。`),
    pathStep('llm', '单条分析：和身份信息同一套，大模型写中文摘要和要点、打 1–5 分重要度，只依据原文。'),
    pathStep('llm', '主题小结：写给不懂行的读者，固定四节——这周发生了什么 → 放到历史里看 → 政策在释放什么信号 → 接下来可能怎么走。历史对照只用广为人知的史实，不编数字；不给买卖建议。'),
    pathStep(
      'skill',
      '「接下来可能怎么走」按下面的分析思路推演，每条推演附「看错的信号」：出现什么情况就说明这条判断不成立。通用维度不随身份变口吻，也不调用身份的 skill。',
      ...topics.filter((t) => t.frame).map((t) => frameBlock(`${t.label}的分析思路`, t.frame)),
    ),
    userSkillStep(ids),
  ];
  return [h('h3', { text: `「${name}」的分析路径` }), h('ol', { class: 'apath-steps' }, steps)];
}

function renderAnalysisPath() {
  const box = $('analysis-path');
  if (!box) return;
  const llm = state.meta?.llm;
  box.replaceChildren(
    ...(srcState.pane ? generalPath(srcState.pane) : profilePath()),
    h(
      'p',
      { class: 'muted apath-note' },
      '标签说明：数据是取哪些材料，规则是本地程序（结果确定），大模型是交给模型写，方法库是交给模型参考的分析思路和 skill。',
      llm ? (llm.enabled ? `当前模型：${llm.model}。` : '当前没有配置模型：采集和打主题照常，分析、小结和趋势预测会跳过。') : '',
    ),
  );
}

function skillScope(s) {
  if (!s.topics.length) return '所有主题';
  const label = new Map((state.meta?.topics ?? []).map((t) => [t.id, t.label]));
  return s.topics.map((id) => label.get(id) ?? id).join('、');
}

/** 新建方法时默认勾上当前选中那一块的主题 */
function paneTopicIds() {
  const pane = srcState.pane;
  if (!pane) return (state.meta?.topics ?? []).filter((t) => !t.general).map((t) => t.id);
  const cat = pane.startsWith('general:') ? pane.slice('general:'.length) : '';
  return (srcState.general?.categories ?? []).filter((c) => !cat || c.label === cat).flatMap((c) => c.topics ?? []);
}

async function saveSkills(list) {
  const r = await api('/api/analysis-skills', { method: 'PUT', body: { skills: list } });
  skillState.list = r.skills;
  return r.skills;
}

function refreshSkills() {
  renderSkillPanel();
  renderAnalysisPath();
}

function renderSkillPanel() {
  const box = $('my-skills');
  if (!box) return;
  const lim = skillState.limits;
  const rows = skillState.list.map((s) =>
    skillState.editing === s.id
      ? skillForm(s)
      : h(
          'div',
          { class: 'src uskill' },
          h('input', {
            type: 'checkbox',
            checked: s.enabled,
            'aria-label': `启用「${s.name}」`,
            onchange: async (e) => {
              try {
                await saveSkills(skillState.list.map((x) => (x.id === s.id ? { ...x, enabled: e.target.checked } : x)));
              } catch (err) {
                toast(err.message);
              }
              refreshSkills();
            },
          }),
          h('span', { class: 'name', text: s.name }),
          h('span', { class: 'info', text: `适用：${skillScope(s)} · ${s.body.length} 字` }),
          h('button', { type: 'button', class: 'link', text: '编辑', onclick: () => ((skillState.editing = s.id), renderSkillPanel()) }),
          h('button', {
            type: 'button',
            class: 'link',
            text: '删除',
            onclick: async () => {
              if (!confirm(`删除分析方法「${s.name}」？`)) return;
              try {
                await saveSkills(skillState.list.filter((x) => x.id !== s.id));
              } catch (err) {
                toast(err.message);
              }
              refreshSkills();
            },
          }),
        ),
  );
  const adding = skillState.editing === 'new';
  box.replaceChildren(
    h('h3', { text: '我的分析方法（skill）' }),
    h(
      'p',
      { class: 'muted apath-note' },
      `把你常用的分析框架写成一段方法，或直接粘贴一份 SKILL.md（会读取开头的 name 和 description），勾选用在哪些主题上。生成这些主题的小结时，方法会和内置的分析思路、skill 一起交给模型；方法只当思路，不当资讯来源，也改不了小结的格式和引用要求。最多 ${lim.max} 个，每个正文最多 ${lim.body} 字。保存后，下次自动更新小结时生效；想马上看效果，到动态页对应主题点「更新」。`,
    ),
    ...(rows.length ? rows : [h('p', { class: 'empty', text: '还没有自己的分析方法。' })]),
    adding
      ? skillForm(null)
      : !skillState.editing && skillState.list.length < lim.max
        ? h('button', { type: 'button', class: 'uskill-add', text: '添加分析方法', onclick: () => ((skillState.editing = 'new'), renderSkillPanel()) })
        : null,
  );
}

function skillForm(s) {
  const lim = skillState.limits;
  const topics = [...(state.meta?.topics ?? [])].sort((a, b) => Number(a.general) - Number(b.general));
  const picked = new Set(s ? s.topics : paneTopicIds());
  const counter = h('span', { class: 'muted', text: `${s?.body.length ?? 0} / ${lim.body} 字` });
  const body = h('textarea', { name: 'body', rows: '10', required: true, placeholder: '例如：\n1. 先判断处在周期的哪个阶段\n2. 再看政策是加码还是退坡\n3. 最后看市场是否已经计入' });
  body.value = s?.body ?? '';
  body.addEventListener('input', () => (counter.textContent = `${body.value.length} / ${lim.body} 字`));
  const form = h(
    'form',
    {
      class: 'uskill-form',
      autocomplete: 'off',
      onsubmit: async (e) => {
        e.preventDefault();
        const el = (n) => form.elements.namedItem(n);
        const chosen = [...form.querySelectorAll('input[name=topic]:checked')].map((x) => x.value);
        const item = { id: s?.id, name: el('name').value, body: body.value, topics: chosen, enabled: s?.enabled ?? true };
        const next = s ? skillState.list.map((x) => (x.id === s.id ? item : x)) : [...skillState.list, item];
        try {
          await saveSkills(next);
          skillState.editing = null;
          toast('已保存分析方法');
          refreshSkills();
        } catch (err) {
          toast(err.message);
        }
      },
    },
    h('input', { name: 'name', value: s?.name ?? '', maxlength: String(lim.name), placeholder: '名称（粘贴 SKILL.md 时可留空）', 'aria-label': '方法名称' }),
    h(
      'div',
      { class: 'uskill-topics' },
      h('span', { class: 'muted', text: '适用主题（都不勾 = 所有主题）：' }),
      ...topics.map((t) => h('label', { class: 'check' }, h('input', { type: 'checkbox', name: 'topic', value: t.id, checked: picked.has(t.id) }), ` ${t.label}`)),
    ),
    body,
    h(
      'div',
      { class: 'user-actions' },
      h('button', { type: 'submit', text: '保存' }),
      h('button', { type: 'button', class: 'ghost', text: '取消', onclick: () => ((skillState.editing = null), renderSkillPanel()) }),
      counter,
    ),
  );
  return form;
}

// ---------------- 产品顾问 ----------------
const pm = {
  meta: null,
  current: null,
  pollTimer: null,
  sel: { presets: [], skills: [] },
  openSeq: 0,
  review: null,
  view: { id: 0, n: 0 },
  verCache: new Map(),
  edit: null,
  diff: null,
  saved: null,
  att: { form: [], reply: [], replyFor: 0, replyEl: null, replySync: null },
  tabs: new Map(),
  draft: { id: 0, text: '', revise: false, skills: [], pick: false },
  dom: null,
  sig: {},
  /** 「范例与决定」展开着的评审 id，重绘后保持展开 */
  styleOpen: null,
};

const PM_TABS = [['doc', '文档'], ['chat', '对话'], ['proto', '原型']];
const PM_SIDE_KEY = 'opc.pmSide';
const TRUNC_NOTE = '输出达到上限，内容可能不完整';
const isNarrow = () => typeof window.matchMedia === 'function' && window.matchMedia('(max-width: 900px)').matches;

function setPmSide(collapsed, save = true) {
  $('pm-layout').classList.toggle('collapsed', collapsed);
  const t = $('pm-side-toggle');
  t.textContent = collapsed ? '展开列表' : '收起列表';
  t.setAttribute('aria-expanded', collapsed ? 'false' : 'true');
  if (save) {
    try { localStorage.setItem(PM_SIDE_KEY, collapsed ? 'collapsed' : 'open'); } catch {}
  }
}

function initPmSide() {
  let saved = null;
  try { saved = localStorage.getItem(PM_SIDE_KEY); } catch {}
  setPmSide(saved ? saved === 'collapsed' : isNarrow(), false);
}

/** 未打开评审时显示新建表单，打开后显示详情 */
function pmShowMode(r) {
  const open = !!r;
  $('pm-form').hidden = open;
  $('pm-result').hidden = !open;
  $('pm-new').hidden = !open;
  $('pm-crumb').textContent = open ? `#${r.id} ${clipText(r.input.replace(/\s+/g, ' '), 40)}` : '新建评审';
}

function markPmHistory() {
  for (const li of $('pm-history').children) li.classList?.toggle('on', Number(li.getAttribute?.('data-id')) === pm.current);
}

function newPmReview() {
  if (pm.edit && !confirm('放弃未保存的编辑？')) return false;
  clearTimeout(pm.pollTimer);
  pm.openSeq++;
  pm.current = null;
  pm.review = null;
  pm.edit = null;
  pm.diff = pm.saved = null;
  proto.leave();
  pmShowMode(null);
  markPmHistory();
  $('pm-input').focus();
  return true;
}

// ---------- 附件 ----------
const ATT_MAX = 8;
const ATT_FILE_MAX = 10 * 1024 * 1024;
const ATT_POLL_MS = 1500;
const ATT_ACCEPT = '.png,.jpg,.jpeg,.gif,.webp,.pdf,.doc,.docx,.docm,.rtf,.odt,.wps,.xls,.xlsx,.xlsm,.ods,.et,.ppt,.pptx,.pptm,.odp,.dps,.html,.htm,.xhtml,.txt,.md,.markdown,.csv,.tsv,.json,.log,.yaml,.yml,.xml';
const IMG_EXT = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp' };
let attSeq = 0;

function fmtSize(n) {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

function attGate(list) {
  if (list.some((a) => a.status === 'uploading' || a.status === 'processing')) return '附件处理中';
  if (list.some((a) => a.status === 'error')) return '请先移除失败的附件';
  return '';
}

const attIds = (list) => list.filter((a) => a.status === 'ready' && a.id).map((a) => a.id);

function attStatusText(a) {
  if (a.status === 'uploading') return '上传中';
  if (a.status === 'processing') return '处理中';
  if (a.status === 'error') return `失败：${a.error || '未知错误'}`;
  return a.truncated ? `已截取前 ${a.chars} 字` : '就绪';
}

function renderAttBar(list) {
  return list.map((a) =>
    h(
      'span',
      { class: `att-chip${a.status === 'error' ? ' err' : ''}` },
      h('span', { text: `${a.name} · ${fmtSize(a.size)} · ${attStatusText(a)}` }),
      h('button', { type: 'button', class: 'link', 'aria-label': `移除 ${a.name}`, title: '移除', text: '×', onclick: () => removeAtt(list, a.key) }),
    ),
  );
}

/** 附件状态变化后只重绘对应的附件栏与发送按钮 */
function refreshAtt(list) {
  if (list === pm.att.form) {
    $('pm-att').replaceChildren(...renderAttBar(list));
    syncPmSubmit();
  } else if (list === pm.att.reply) {
    pm.att.replySync?.();
  }
}

function syncPmSubmit() {
  const gate = attGate(pm.att.form);
  const btn = $('pm-submit');
  btn.disabled = !pm.meta?.enabled || !!gate;
  btn.title = gate;
}

function applyAtt(a, v) {
  Object.assign(a, { id: v.id, name: v.name, size: v.size, status: v.status, error: v.error || '', truncated: !!v.truncated, chars: v.chars || 0 });
}

async function uploadAtt(list, a, file) {
  let res;
  try {
    res = await fetch('/api/pm/uploads', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'content-type': 'application/octet-stream', 'x-file-name': encodeURIComponent(a.name) },
      body: file,
    });
  } catch {
    Object.assign(a, { status: 'error', error: '上传失败，请检查网络' });
    return refreshAtt(list);
  }
  if (res.status === 401) {
    location.replace('/login');
    return;
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.attachment) {
    Object.assign(a, { status: 'error', error: data.error || `上传失败（${res.status}）` });
    return refreshAtt(list);
  }
  // 上传期间已被移除：服务端的记录也删掉
  if (!list.includes(a)) {
    api(`/api/pm/uploads/${data.attachment.id}`, { method: 'DELETE' }).catch(() => {});
    return;
  }
  applyAtt(a, data.attachment);
  refreshAtt(list);
  pollAtt(list, a);
}

async function pollAtt(list, a) {
  while (a.status === 'processing' && list.includes(a)) {
    try {
      const { attachment } = await api(`/api/pm/uploads/${a.id}`);
      if (!list.includes(a)) return;
      applyAtt(a, attachment);
      refreshAtt(list);
    } catch (e) {
      if (!list.includes(a)) return;
      if (e.status === 404) {
        Object.assign(a, { status: 'error', error: '附件不存在' });
        return refreshAtt(list);
      }
    }
    if (a.status !== 'processing') return;
    await new Promise((r) => setTimeout(r, ATT_POLL_MS));
  }
}

async function addFiles(list, files) {
  files = [...files];
  if (!files.length) return;
  if (list.length + files.length > ATT_MAX) return toast(`一次最多 ${ATT_MAX} 个附件`);
  const todo = [];
  for (const f of files) {
    if (f.size > ATT_FILE_MAX) {
      toast(`${f.name} 超过 10MB`);
      continue;
    }
    const a = { key: ++attSeq, name: f.name, size: f.size, status: 'uploading', id: 0, error: '', truncated: false, chars: 0 };
    list.push(a);
    todo.push([a, f]);
  }
  refreshAtt(list);
  for (const [a, f] of todo) if (list.includes(a)) await uploadAtt(list, a, f);
}

async function removeAtt(list, key) {
  const i = list.findIndex((a) => a.key === key);
  if (i < 0) return;
  const a = list[i];
  if (a.id) await api(`/api/pm/uploads/${a.id}`, { method: 'DELETE' }).catch(() => {});
  const j = list.indexOf(a);
  if (j >= 0) list.splice(j, 1);
  refreshAtt(list);
}

/** 剪贴板里的图片：改名为「粘贴的图片-HHMMSS.ext」；没有图片时按普通粘贴处理 */
function onPasteFiles(e, list) {
  const imgs = [...(e.clipboardData?.files ?? [])].filter((f) => IMG_EXT[f.type]);
  if (!imgs.length) return;
  e.preventDefault();
  const d = new Date();
  const hms = [d.getHours(), d.getMinutes(), d.getSeconds()].map((x) => String(x).padStart(2, '0')).join('');
  addFiles(list, imgs.map((f) => new File([f], `粘贴的图片-${hms}.${IMG_EXT[f.type]}`, { type: f.type })));
}

function bindDrop(el, list) {
  el.addEventListener('dragover', (e) => e.preventDefault());
  el.addEventListener('drop', (e) => {
    e.preventDefault();
    addFiles(list(), e.dataTransfer?.files ?? []);
  });
}

/** 已发送的附件：图片缩略图在新标签打开，文档点击下载 */
function attList(atts) {
  if (!atts?.length) return null;
  return h(
    'div',
    { class: 'att-list' },
    atts.map((a) => {
      const href = `/api/pm/uploads/${a.id}/file`;
      if (a.kind === 'image') return h('a', { href, target: '_blank', rel: 'noopener', title: a.name }, h('img', { class: 'att-thumb', loading: 'lazy', alt: a.name, src: href }));
      return h('a', { class: 'att-file', href, download: true, text: `${a.name} · ${fmtSize(a.size)}` });
    }),
  );
}

async function initPm() {
  if (pm.meta) return;
  try {
    pm.meta = await api('/api/pm/meta');
  } catch (e) {
    toast(e.message);
    return;
  }
  renderPmPicker();
  if (!pm.meta.enabled) {
    $('pm-submit').disabled = true;
    $('pm-hint').textContent = !pm.meta.skillsFound ? '未找到 pm-skills：请在服务器上运行 scripts/setup-pm-skills.sh 后重启服务。' : '未配置 DEEPSEEK_API_KEY，无法生成反馈。';
  }
}

/** 多选：方案（预设组合）+ 自选框架；都不选 = 智能匹配 */
function pmMerged(sel = pm.sel) {
  const fromPresets = sel.presets.flatMap((id) => pm.meta.presets.find((p) => p.id === id)?.skills ?? []);
  return [...new Set([...fromPresets, ...sel.skills])];
}

function pmTry(next) {
  const n = pmMerged(next).length;
  if (n > pm.meta.maxSelected) {
    toast(`一次最多组合 ${pm.meta.maxSelected} 个框架（这样选会有 ${n} 个）`);
    return;
  }
  pm.sel = next;
  renderPmPicker();
}

function togglePreset(id) {
  if (id === 'auto') return pmTry({ presets: [], skills: [] });
  const on = pm.sel.presets.includes(id);
  pmTry({ ...pm.sel, presets: on ? pm.sel.presets.filter((x) => x !== id) : [...pm.sel.presets, id] });
}

function toggleSkill(name) {
  if (pm.sel.skills.includes(name)) return pmTry({ ...pm.sel, skills: pm.sel.skills.filter((x) => x !== name) });
  if (pmMerged().includes(name)) return toast('这个框架已包含在所选方案中');
  pmTry({ ...pm.sel, skills: [...pm.sel.skills, name] });
}

/** 框架中文名（服务端 catalog 提供），找不到时显示英文名 */
const skillLabel = (name) => pm.meta?.skills.find((s) => s.name === name)?.label || name;

function renderPmPicker() {
  const merged = new Set(pmMerged());
  const auto = merged.size === 0;
  $('pm-presets').replaceChildren(
    ...pm.meta.presets.map((p) => {
      const on = p.id === 'auto' ? auto : pm.sel.presets.includes(p.id);
      return h('button', {
        type: 'button',
        class: `chip${on ? ' on' : ''}`,
        'aria-pressed': on ? 'true' : 'false',
        title: p.id === 'auto' ? '不选任何方案时，按内容自动挑选 2-3 个框架' : `${p.label}\n框架：${p.skills.map(skillLabel).join('、')}`,
        text: p.short,
        onclick: () => togglePreset(p.id),
      });
    }),
  );
  const groups = new Map();
  for (const s of pm.meta.skills) {
    if (!groups.has(s.group)) groups.set(s.group, []);
    groups.get(s.group).push(s);
  }
  $('pm-skills').replaceChildren(
    ...[...groups].map(([g, list]) =>
      h(
        'div',
        { class: 'pm-skill-group' },
        h('div', { class: 'pm-skill-title', text: g }),
        h(
          'div',
          { class: 'chips wrap-chips' },
          list.map((s) => {
            const own = pm.sel.skills.includes(s.name);
            const via = !own && merged.has(s.name);
            return h('button', {
              type: 'button',
              class: `chip${own ? ' on' : ''}${via ? ' via' : ''}`,
              'aria-pressed': own ? 'true' : 'false',
              title: `${s.name}\n${via ? '已包含在所选方案中\n' : ''}${s.description}`,
              onclick: () => toggleSkill(s.name),
            }, s.label || s.name, s.label && s.label !== s.name ? h('span', { class: 'chip-en', text: s.name }) : null);
          }),
        ),
      ),
    ),
  );
  $('pm-custom-count').textContent = pm.sel.skills.length ? `已选 ${pm.sel.skills.length} 个` : '';
  if (!pm.meta.enabled) return;
  const list = [...merged];
  $('pm-hint').textContent = auto
    ? '未选择方案：将根据你的描述自动挑选 2-3 个最合适的框架。'
    : `将组合 ${list.length}/${pm.meta.maxSelected} 个框架：${list.map(skillLabel).join('、')}${list.length === 1 && list[0] === 'create-prd' ? '（输出 PRD 初稿）' : ''}`;
}

const SOURCE_LABEL = { ai_initial: '首版', ai_revise: 'AI 改写', manual: '手动' };
const hasRunningTurn = (r) => (r.messages || []).some((m) => m.status === 'running');

/** 当前查看版本的正文；最新版随详情返回，其余版本来自缓存 */
function viewedContent(r) {
  if (pm.view.n === r.latest) return r.content || '';
  return pm.verCache.get(`${r.id}:${pm.view.n}`) ?? null;
}

function renderHead(r) {
  return [
    h('div', { class: 'meta' }, h('span', { class: 'pm-mode', text: r.mode_label }), h('span', { text: '·' }), h('span', { text: new Date(r.created_at).toLocaleString('zh-CN') }), h('span', { text: '·' }), h('span', { text: `#${r.id}` })),
    h('details', { class: 'pm-input' }, h('summary', { text: r.input.length > 60 ? `${r.input.slice(0, 60)}…` : r.input }), h('div', { text: r.input })),
    attList(r.attachments),
    r.skills.length ? h('div', { class: 'tags' }, r.skills.map((s) => h('span', { class: 'tag', text: skillLabel(s), title: s }))) : null,
    r.status === 'done'
      ? h(
          'div',
          { class: 'actions' },
          h('button', {
            class: 'link',
            text: '用相同内容和框架再评一次',
            onclick: () => {
              if (!newPmReview()) return;
              $('pm-input').value = r.input;
              updatePmCount();
              const known = new Set(pm.meta?.skills.map((s) => s.name) ?? []);
              const skills = r.skills.filter((s) => known.has(s));
              if (pm.meta && skills.length && skills.length <= pm.meta.maxSelected) {
                pm.sel = { presets: [], skills };
                renderPmPicker();
              }
              window.scrollTo({ top: 0, behavior: 'smooth' });
            },
          }),
          kb.button({ reviewId: r.id }),
          h('button', {
            class: 'link',
            text: '做合规自查',
            title: '以这次评审的内容新建合规产品',
            onclick: () => {
              show('compliance', { skipLoad: true });
              cp.newFromReview(r.id);
            },
          }),
        )
      : null,
    r.status === 'done' ? renderStyle(r) : null,
    renderWorkspaceChip(r),
  ];
}

/** 跳到某个产品的工作区（顶部菜单 + 选中该产品） */
function goWorkspace(pid) {
  if (!pid) return show('ws');
  show('ws', { skipLoad: true });
  ws.open(pid);
}

/** 评审所属的产品工作区；没有挂载时不显示 */
function renderWorkspaceChip(r) {
  const w = r.workspace;
  if (!w) return null;
  return h('p', { class: 'pm-ws' },
    h('span', { class: 'muted', text: '所属产品：' }),
    h('button', { type: 'button', class: 'link', text: w.name, onclick: () => goWorkspace(w.id) }),
    w.alerts ? h('span', { class: 'ws-warn', text: ` · ${w.alerts} 条竞品动态待处理` }) : null,
  );
}

/** 范例与决定：把评审标为写作范例；记下评审里拍板的决定（存成「决定」记忆，之后的评审会对照） */
function renderStyle(r) {
  const ds = r.decisions || [];
  const sel = h(
    'select',
    { 'aria-label': '写作范例' },
    h('option', { value: '', text: '不作为范例' }),
    h('option', { value: 'prd', text: '标为 PRD 范例' }),
    h('option', { value: 'review', text: '标为评审范例' }),
  );
  sel.value = r.exemplar || '';
  sel.onchange = async () => {
    sel.disabled = true;
    try {
      await api(`/api/pm/reviews/${r.id}/exemplar`, { method: 'POST', body: { kind: sel.value || null } });
      toast(sel.value ? '已标为范例：之后写同类文档会参考它的结构和文风' : '已取消范例');
      await openReview(r.id);
    } catch (e) {
      toast(e.message);
      sel.value = r.exemplar || '';
      sel.disabled = false;
    }
  };
  const input = h('input', { type: 'text', maxlength: 160, placeholder: '记下拍板的决定，如：首版只做 iOS' });
  const add = async () => {
    const text = input.value.trim();
    if (!text) return input.focus();
    try {
      await api(`/api/pm/reviews/${r.id}/decisions`, { method: 'POST', body: { text } });
      pm.styleOpen = r.id;
      await openReview(r.id);
    } catch (e) {
      toast(e.message);
    }
  };
  input.onkeydown = (e) => {
    if (e.key === 'Enter' && !e.isComposing) {
      e.preventDefault();
      add();
    }
  };
  const list = ds.length
    ? h(
        'ul',
        { class: 'pm-decisions' },
        ds.map((d) =>
          h(
            'li',
            {},
            h('span', { text: d.content }),
            h('button', {
              type: 'button',
              class: 'link',
              text: '删除',
              onclick: async () => {
                if (!confirm(`删除这条决定？对应的记忆也会删除。\n${d.content}`)) return;
                try {
                  await api(`/api/pm/decisions/${d.memory_id}`, { method: 'DELETE' });
                  pm.styleOpen = r.id;
                  await openReview(r.id);
                } catch (e) {
                  toast(e.message);
                }
              },
            }),
          ),
        ),
      )
    : h('p', { class: 'muted', text: '还没有记下决定。记下的决定会存进记忆，之后的评审会对照，不再重复讨论或前后矛盾。' });
  const box = h(
    'details',
    { class: 'pm-style' },
    h('summary', { text: `范例与决定${r.exemplar ? ` · ${r.exemplar === 'prd' ? 'PRD 范例' : '评审范例'}` : ''}${ds.length ? ` · ${ds.length} 条决定` : ''}` }),
    h('div', { class: 'pm-style-row' }, h('span', { class: 'muted', text: '写作范例' }), sel),
    h('div', { class: 'pm-style-sub', text: '拍板的决定' }),
    list,
    h('div', { class: 'pm-style-row' }, input, h('button', { type: 'button', text: '记下', onclick: add })),
  );
  if (pm.styleOpen === r.id) box.open = true;
  box.ontoggle = () => {
    pm.styleOpen = box.open ? r.id : null;
  };
  return box;
}

function pmSkeleton() {
  if (pm.dom) return pm.dom;
  const head = h('div', { class: 'pm-head' });
  const status = h('div', { class: 'pm-status' });
  const tabs = h('div', { class: 'pm-tabs', role: 'tablist', 'aria-label': '评审内容' });
  const panes = {};
  for (const [k] of PM_TABS) panes[k] = h('div', { class: 'pm-pane', 'data-pane': k, role: 'tabpanel' });
  $('pm-result').replaceChildren(head, status, tabs, panes.doc, panes.chat, panes.proto);
  pm.dom = { head, status, tabs, panes, thread: null, reply: null };
  return pm.dom;
}

function renderPmTabs(r) {
  const d = pm.dom;
  const tab = pm.tabs.get(r.id) || 'doc';
  const turns = (r.messages || []).filter((m) => m.role === 'user').length;
  const badge = { doc: `v${r.latest}`, chat: turns ? String(turns) : '', proto: '' };
  d.tabs.replaceChildren(
    ...PM_TABS.map(([k, label]) =>
      h(
        'button',
        { type: 'button', role: 'tab', class: `pm-tab${k === tab ? ' on' : ''}`, 'aria-selected': k === tab ? 'true' : 'false', onclick: () => setPmTab(r.id, k) },
        label,
        badge[k] ? h('span', { class: 'pm-tab-n', text: ` ${badge[k]}` }) : null,
      ),
    ),
  );
  for (const [k] of PM_TABS) d.panes[k].hidden = k !== tab;
}

function setPmTab(id, tab) {
  pm.tabs.set(id, tab);
  if (pm.review?.id === id && pm.dom) renderPmTabs(pm.review);
}

/** 从对话跳到文档页并定位到指定版本开头 */
async function gotoDoc(id, n) {
  pm.tabs.set(id, 'doc');
  if (pm.edit) {
    toast('请先保存或取消编辑');
    if (pm.review) renderPmTabs(pm.review);
  } else {
    await selectVersion(id, n);
  }
  pm.dom?.tabs.scrollIntoView?.({ behavior: 'smooth', block: 'start' });
}

/** 进入版本对比：默认 v(n-1) → vn；会切到文档页 */
function startDiff(id, n, base = n - 1) {
  if (pm.edit) return toast('请先保存或取消编辑');
  if (!pm.review || pm.review.id !== id || n < 2) return;
  pm.tabs.set(id, 'doc');
  pm.saved = null;
  pm.diff = { id, n, base };
  renderReview(pm.review);
  pm.dom?.tabs.scrollIntoView?.({ behavior: 'smooth', block: 'start' });
}

function renderSaved(r) {
  const s = pm.saved;
  if (!s || s.id !== r.id || s.n !== pm.view.n || s.n < 2) return null;
  return h('p', { class: 'ver-note pm-saved' }, `已保存为 v${s.n}。`, h('button', { type: 'button', class: 'link', text: '查看改动', onclick: () => startDiff(r.id, s.n) }));
}

/** 局部刷新：各区块按内容签名判断是否重建，未变化的区块（滚动位置、焦点、草稿）保持原样 */
function renderReview(r) {
  pm.review = r;
  const d = pmSkeleton();
  pmShowMode(r);
  markPmHistory();
  const sigHead = JSON.stringify([r.id, r.status, r.stage, r.input, r.skills, r.mode_label, (r.attachments || []).map((a) => a.id), r.exemplar ?? null, (r.decisions || []).map((d) => [d.memory_id, d.content])]);
  if (pm.sig.head !== sigHead) {
    pm.sig.head = sigHead;
    d.head.replaceChildren(...renderHead(r).filter(Boolean));
  }
  if (r.status === 'running' || r.status === 'error' || !r.latest) {
    proto.leave();
    pm.sig.doc = pm.sig.thread = pm.sig.reply = null;
    d.tabs.hidden = true;
    for (const [k] of PM_TABS) d.panes[k].hidden = true;
    d.panes.doc.replaceChildren();
    d.panes.chat.replaceChildren();
    d.thread = d.reply = null;
    d.status.hidden = false;
    d.status.replaceChildren(
      r.status === 'running'
        ? h('div', { class: 'brief' }, h('p', { class: 'muted', text: `正在评审${r.stage_label ? `（${r.stage_label}）` : ''}…${r.stage ? '深度评审一般需要 3-6 分钟' : '一般需要 1-3 分钟'}，可以先去看看别的，回来在左侧「历史评审」里查看。` }))
        : h('div', { class: 'brief' }, h('p', { class: 'err', text: `评审失败：${r.error || '没有可用的文档'}` })),
    );
    return;
  }
  d.status.hidden = true;
  d.status.replaceChildren();
  d.tabs.hidden = false;
  renderPmTabs(r);

  const busy = hasRunningTurn(r);
  const content = viewedContent(r);
  const cur = r.versions.find((v) => v.n === pm.view.n);
  const diff = pm.diff?.id === r.id ? pm.diff : null;
  const saved = pm.saved?.id === r.id ? pm.saved.n : 0;
  const sigDoc = JSON.stringify([r.id, r.latest, pm.view.n, busy, pm.edit ? pm.edit.base : null, content == null ? -1 : content.length, r.versions.length, cur?.note ?? null, diff && [diff.n, diff.base], saved]);
  if (pm.sig.doc !== sigDoc) {
    pm.sig.doc = sigDoc;
    const onExit = () => {
      pm.diff = null;
      renderReview(pm.review);
    };
    const onChange = (n, base) => {
      pm.diff = { id: r.id, n, base };
      renderReview(pm.review);
    };
    d.panes.doc.replaceChildren(
      ...(diff
        ? [contextNote(r.context), pmDiff.view(r, diff, { onChange, onExit })]
        : [contextNote(r.context), renderVersions(r), renderSaved(r), renderVerNote(cur), renderCritique(r, cur), renderDoc(r)]
      ).filter(Boolean),
    );
  }

  const sigThread = JSON.stringify([r.id, busy, (r.messages || []).map((m) => [m.id, m.status, m.kind, m.version_n, (m.content || '').length, m.error, (m.attachments || []).length])]);
  const sigReply = JSON.stringify([r.id, busy || pm.edit != null]);
  if (pm.sig.thread !== sigThread || !d.thread) {
    pm.sig.thread = sigThread;
    const t = renderThread(r);
    if (d.thread && d.thread.parentNode === d.panes.chat) {
      d.panes.chat.insertBefore(t, d.thread);
      d.thread.remove();
    } else {
      d.panes.chat.insertBefore(t, d.panes.chat.children[0] ?? null);
    }
    d.thread = t;
  }
  if (pm.sig.reply !== sigReply || !d.reply) {
    pm.sig.reply = sigReply;
    const f = renderReply(r);
    if (d.reply && d.reply.parentNode === d.panes.chat) d.reply.remove();
    d.panes.chat.append(f);
    d.reply = f;
  }

  const panel = proto.panel(r, pm.view.n);
  for (const c of [...d.panes.proto.children]) if (c !== panel) c.remove();
  if (panel.parentNode !== d.panes.proto) d.panes.proto.append(panel);
}

const ISSUE_LABEL = { evidence: '证据', number: '数字', logic: '逻辑', missing: '遗漏', action: '可执行性' };

/** 深度评审的红队意见：挂在 v1（草稿）和修改出的版本上，可折叠 */
function renderCritique(r, v) {
  const c = r.critique;
  if (!c || !v || (v.n !== 1 && v.n !== c.revised)) return null;
  const title = c.issues.length ? `红队意见 ${c.issues.length} 条${c.model ? ` · ${c.model}` : ''}` : `红队没有提出需要修改的问题${c.model ? ` · ${c.model}` : ''}`;
  return h(
    'details',
    { class: 'pm-critique' },
    h('summary', { text: title }),
    c.verdict ? h('p', { class: 'muted', text: c.verdict }) : null,
    c.error ? h('p', { class: 'err', text: c.error }) : null,
    c.issues.length
      ? h(
          'ol',
          {},
          c.issues.map((x) =>
            h('li', {}, h('b', { text: `[${ISSUE_LABEL[x.type] || x.type}] ` }), x.quote ? h('q', { text: x.quote }) : null, h('span', { text: ` ${x.problem}` }), h('div', { class: 'muted', text: `修改：${x.fix}` })),
          ),
        )
      : null,
  );
}

function renderVerNote(v) {
  if (!v?.note) return null;
  return h('p', { class: `ver-note${v.note === TRUNC_NOTE ? ' warn' : ''}`, text: `本版说明：${v.note}` });
}

/** 「参考了 N 条记忆、M 次历史讨论、K 段知识库、J 个技能」：展开后列出记忆内容、可跳转的历史会话、知识库段落与技能名称 */
function contextNote(c, inline = false) {
  const ms = c?.memories ?? [];
  const rs = c?.reviews ?? [];
  const ks = c?.kb ?? [];
  const ss = c?.skills ?? [];
  const es = c?.exemplars ?? [];
  if (!ms.length && !rs.length && !ks.length && !ss.length && !es.length) return null;
  const kbLabel = (k) => (k.wiki ? `Wiki：${k.title}` : `知识库：${k.title}${k.heading ? ` › ${k.heading}` : ''}`);
  return h(
    'details',
    { class: `pm-ctx${inline ? ' inline' : ''}` },
    h('summary', { text: `参考了 ${ms.length} 条记忆、${rs.length} 次历史讨论${ks.length ? `、${ks.length} 段知识库` : ''}${ss.length ? `、${ss.length} 个技能` : ''}${es.length ? `、${es.length} 篇写作范例` : ''}` }),
    ms.length ? h('ul', {}, ms.map((m) => h('li', { text: `${MEM_LABEL[m.kind] ? `[${MEM_LABEL[m.kind]}] ` : ''}${m.content}` }))) : null,
    rs.length
      ? h(
          'ul',
          {},
          rs.map((x) =>
            h(
              'li',
              {},
              h('button', {
                type: 'button',
                class: 'link',
                text: `#${x.id} ${x.input}`,
                onclick: () => {
                  openReview(x.id);
                  window.scrollTo({ top: 0, behavior: 'smooth' });
                },
              }),
            ),
          ),
        )
      : null,
    ks.length
      ? h(
          'ul',
          {},
          ks.map((k) =>
            h(
              'li',
              {},
              k.exists
                ? h('button', { type: 'button', class: 'link', text: kbLabel(k), onclick: () => (k.wiki ? kb.openWiki?.(k.wiki) : kb.open(k.doc, k.ord)) })
                : h('span', { text: `${kbLabel(k)}（已删除）` }),
            ),
          ),
        )
      : null,
    ss.length ? h('ul', {}, ss.map((s) => h('li', { text: `技能：${s.name}` }))) : null,
    es.length
      ? h(
          'ul',
          {},
          es.map((e) =>
            h('li', {}, e.exists ? h('button', { type: 'button', class: 'link', text: `范例：${e.title}`, onclick: () => kb.open(e.doc) }) : h('span', { text: `范例：${e.title}（已删除）` })),
          ),
        )
      : null,
  );
}

function verLabel(v, r) {
  const t = new Date(v.created_at).toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
  return `v${v.n} · ${SOURCE_LABEL[v.source] ?? v.source} · ${t}${v.n === r.latest ? ' · 最新' : ''}`;
}

function renderVersions(r) {
  const n = pm.view.n;
  const busy = hasRunningTurn(r);
  const edit = h('button', { type: 'button', class: 'link', text: '编辑', title: busy ? '上一轮还在进行中' : '在 Markdown 原文上修改，保存为新版本', onclick: () => startEdit(pm.review) });
  edit.disabled = busy || pm.edit != null;
  const sel = h('select', {
    class: 'ver-select',
    'aria-label': '文档版本',
    onchange: (e) => selectVersion(r.id, Number(e.target.value)),
  });
  for (const v of [...r.versions].reverse()) sel.append(h('option', { value: String(v.n), text: verLabel(v, r) }));
  sel.value = String(n);
  sel.disabled = pm.edit != null;
  return h(
    'div',
    { class: 'pm-versions' },
    h('label', { class: 'ver-pick' }, h('span', { class: 'muted', text: `共 ${r.versions.length} 版` }), sel),
    h(
      'div',
      { class: 'ver-actions' },
      n >= 2
        ? h('button', { type: 'button', class: 'link', text: '对比上一版', title: `查看 v${n - 1} → v${n} 改了什么`, disabled: pm.edit != null, onclick: () => startDiff(r.id, n) })
        : null,
      h('button', {
        type: 'button',
        class: 'link',
        text: '复制全文',
        onclick: async () => {
          try {
            await navigator.clipboard.writeText(viewedContent(pm.review) ?? '');
            toast('已复制');
          } catch {
            toast('复制失败，请手动选择文本');
          }
        },
      }),
      h('a', { class: 'link', href: `/api/pm/reviews/${r.id}/versions/${n}/download`, download: '', text: '下载 .md' }),
      h('a', { class: 'link', href: `/print/pm/${r.id}/${n}`, target: '_blank', rel: 'noopener noreferrer', text: '打印 / PDF' }),
      edit,
    ),
  );
}

async function selectVersion(id, n) {
  if (pm.edit) return toast('请先保存或取消编辑');
  if (!pm.review || pm.review.id !== id) return;
  const key = `${id}:${n}`;
  if (n !== pm.review.latest && !pm.verCache.has(key)) {
    try {
      const { version } = await api(`/api/pm/reviews/${id}/versions/${n}`);
      pm.verCache.set(key, version.content);
    } catch (e) {
      return toast(e.message);
    }
    if (pm.review?.id !== id) return;
  }
  pm.view = { id, n };
  renderReview(pm.review);
}

function startEdit(r) {
  const n = pm.view.n;
  const content = viewedContent(r);
  if (content == null) return;
  if (n !== r.latest && !confirm(`将以 v${n} 为底稿生成 v${r.latest + 1}，确定吗？`)) return;
  pm.edit = { base: n, value: content };
  renderReview(r);
}

function renderDoc(r) {
  const box = h('div', { class: 'brief pm-doc' });
  if (!pm.edit) {
    const content = viewedContent(r);
    if (content == null) box.append(h('p', { class: 'muted', text: '加载中…' }));
    else box.append(...renderMarkdown(content, r.refs));
    return box;
  }
  const ta = h('textarea', { class: 'pm-edit', rows: '18', maxlength: '80000', 'aria-label': '编辑文档（Markdown）' });
  ta.value = pm.edit.value;
  ta.addEventListener('input', () => {
    if (pm.edit) pm.edit.value = ta.value;
  });
  const notice = h('div', { class: 'pm-conflict' });
  const save = h('button', {
    type: 'button',
    text: '保存为新版本',
    onclick: async () => {
      if (pm.edit) pm.edit.value = ta.value;
      save.disabled = true;
      try {
        const { n } = await api(`/api/pm/reviews/${r.id}/versions`, { method: 'POST', body: { content: ta.value, baseN: r.latest } });
        pm.edit = null;
        pm.view = { id: r.id, n };
        pm.saved = { id: r.id, n };
        toast(`已保存为 v${n}`);
        await openReview(r.id);
      } catch (e) {
        if (e.status !== 409) return toast(e.message);
        notice.replaceChildren(
          h('span', { class: 'err', text: `${e.message}，你的修改还在编辑框里，可以先复制保存。` }),
          h('button', {
            type: 'button',
            class: 'link',
            text: '查看最新',
            onclick: () => {
              pm.edit = null;
              pm.view = { id: r.id, n: 0 };
              openReview(r.id);
            },
          }),
        );
      } finally {
        save.disabled = false;
      }
    },
  });
  const cancel = h('button', {
    type: 'button',
    class: 'link',
    text: '取消',
    onclick: () => {
      pm.edit = null;
      renderReview(pm.review);
    },
  });
  box.append(h('p', { class: 'muted', text: `以 v${pm.edit.base} 为底稿编辑 Markdown 原文，保存后生成 v${r.latest + 1}` }), ta, notice, h('div', { class: 'row' }, save, cancel));
  return box;
}

function renderThread(r) {
  const msgs = r.messages || [];
  if (!msgs.length) return h('div', { class: 'pm-thread' }, h('p', { class: 'muted', text: '对结论有疑问，或想调整文档？在下面继续对话。' }));
  const busy = hasRunningTurn(r);
  return h(
    'div',
    { class: 'pm-thread' },
    msgs.map((m, i) => {
      if (m.role === 'user') {
        return h('div', { class: 'pm-msg user' }, h('div', { class: 'bubble', text: m.content }), attList(m.attachments), m.skills?.length ? h('small', { class: 'pm-add-note', text: `追加框架：${m.skills.map(skillLabel).join('、')}` }) : null, m.kind === 'revise' ? h('small', { class: 'muted', text: '要求改写文档' }) : null);
      }
      if (m.status === 'running') return h('div', { class: 'pm-msg assistant' }, h('p', { class: 'muted', text: '思考中…改写文档一般需要 1-2 分钟' }));
      if (m.status === 'error') {
        const prev = msgs.slice(0, i).reverse().find((x) => x.role === 'user');
        const last = i === msgs.length - 1;
        return h(
          'div',
          { class: 'pm-msg assistant' },
          h('span', { class: 'err', text: `这一轮失败：${m.error || '未知错误'}` }),
          // 附件已随那一轮关联，不能重复使用，只能重新上传
          prev && last && !busy
            ? prev.attachments?.length
              ? h('small', { class: 'muted', text: '请重新上传附件后再发送' })
              : h('button', { type: 'button', class: 'link', text: '重试', onclick: () => sendTurn(r.id, prev.content, prev.kind === 'revise' ? 'revise' : 'auto', [], prev.skills || []) })
            : null,
        );
      }
      if (m.kind === 'revise' && m.version_n) {
        return h(
          'div',
          { class: 'pm-event' },
          h('span', { class: 'pm-event-text', text: `已生成 v${m.version_n}：${m.content}` }),
          h('button', { type: 'button', class: 'link', text: '查看文档', onclick: () => gotoDoc(r.id, m.version_n) }),
          m.version_n >= 2 ? h('button', { type: 'button', class: 'link', text: '查看改动', onclick: () => startDiff(r.id, m.version_n) }) : null,
          contextNote(m.context, true),
        );
      }
      return h('div', { class: 'pm-msg assistant brief' }, ...renderMarkdown(m.content, r.refs), contextNote(m.context, true));
    }),
  );
}

function renderReply(r) {
  const busy = hasRunningTurn(r);
  const ta = h('textarea', { rows: '3', maxlength: '8000', 'aria-label': '继续对话', placeholder: '继续追问，或说明要怎么改（如：定价部分按 To B 年费重写）· Ctrl/⌘+Enter 发送' });
  const chk = h('input', { type: 'checkbox', 'aria-label': '改写文档', onchange: () => (pm.draft.revise = chk.checked) });
  if (pm.draft.id !== r.id) pm.draft = { id: r.id, text: '', revise: false, skills: [], pick: false };
  ta.value = pm.draft.text;
  chk.checked = pm.draft.revise;
  const count = h('span', { class: 'muted', text: `${[...pm.draft.text].length}/8000` });
  const btn = h('button', { type: 'submit', text: busy ? '进行中…' : '发送' });
  const blocked = busy || pm.edit != null;
  if (pm.att.replyFor !== r.id) {
    pm.att.reply = [];
    pm.att.replyFor = r.id;
  }
  let sending = false;
  const bar = h('div', { class: 'att-bar' });
  const sync = () => {
    const list = pm.att.reply;
    bar.replaceChildren(...renderAttBar(list));
    const gate = attGate(list);
    btn.disabled = blocked || sending || !!gate;
    btn.title = gate;
  };
  pm.att.replyEl = bar;
  pm.att.replySync = sync;
  ta.disabled = blocked;
  sync();
  ta.addEventListener('input', () => {
    pm.draft.text = ta.value;
    count.textContent = `${[...ta.value].length}/8000`;
  });
  ta.addEventListener('paste', (e) => onPasteFiles(e, pm.att.reply));
  const send = async () => {
    if (blocked || sending) return;
    const list = pm.att.reply;
    const text = ta.value.trim();
    if (!list.length && !pm.draft.skills.length && [...text].length < 2) return toast('请至少输入 2 个字');
    const gate = attGate(list);
    if (gate) return toast(gate);
    if (btn.disabled) return;
    sending = true;
    btn.disabled = true;
    const ok = await sendTurn(r.id, text, chk.checked ? 'revise' : 'auto', attIds(list), [...pm.draft.skills]);
    sending = false;
    if (!ok) sync();
  };
  ta.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      send();
    }
  });
  const file = h('input', {
    type: 'file',
    multiple: true,
    hidden: true,
    accept: ATT_ACCEPT,
    onchange: (e) => {
      addFiles(pm.att.reply, e.target.files ?? []);
      e.target.value = '';
    },
  });
  const picker = skillAdder(r, blocked);
  const attRow = h('div', { class: 'att-row' }, h('button', { type: 'button', class: 'link', text: '添加附件', disabled: blocked, onclick: () => file.click() }), picker.btn, file, bar);
  const form = h('form', { class: 'pm-reply', autocomplete: 'off' }, ta, attRow, picker.box, h('div', { class: 'row' }, h('label', { class: 'check', title: '不勾选时由顾问判断：提问就回答，提出修改就出新版' }, chk, ' 改写文档'), count, btn));
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    send();
  });
  if (!blocked) bindDrop(form, () => pm.att.reply);
  return form;
}

/** 追问区的「追加框架」：给历史评审补用新的框架，已在评审中的不能再选 */
function skillAdder(r, blocked) {
  const have = new Set(r.skills);
  const maxAdd = pm.meta?.maxAdd ?? 3;
  const maxAll = pm.meta?.maxReviewSkills ?? 12;
  const btn = h('button', { type: 'button', class: 'link', disabled: blocked || !pm.meta?.skills.length, 'aria-expanded': 'false' });
  const box = h('div', { class: 'pm-add-wrap' });
  const groups = h('div', { class: 'pm-add-groups' });
  const q = h('input', { type: 'search', class: 'pm-add-q', placeholder: '搜索框架（中文名或英文名）', 'aria-label': '搜索框架' });
  q.addEventListener('input', () => drawGroups());
  const toggle = (name) => {
    if (blocked || have.has(name)) return;
    const sel = pm.draft.skills;
    if (sel.includes(name)) pm.draft.skills = sel.filter((x) => x !== name);
    else if (sel.length >= maxAdd) return toast(`一次最多追加 ${maxAdd} 个框架`);
    else if (have.size + sel.length + 1 > maxAll) return toast(`一个评审最多使用 ${maxAll} 个框架（已有 ${have.size} 个）`);
    else pm.draft.skills = [...sel, name];
    draw();
  };
  function drawGroups() {
    const kw = q.value.trim().toLowerCase();
    const map = new Map();
    for (const s of pm.meta?.skills ?? []) {
      if (kw && !`${s.label || ''} ${s.name}`.toLowerCase().includes(kw)) continue;
      if (!map.has(s.group)) map.set(s.group, []);
      map.get(s.group).push(s);
    }
    groups.replaceChildren(
      ...(map.size ? [] : [h('p', { class: 'muted', text: '没有匹配的框架' })]),
      ...[...map].map(([g, list]) =>
        h('div', { class: 'pm-skill-group' }, h('div', { class: 'pm-skill-title', text: g }), h('div', { class: 'chips wrap-chips' }, list.map((s) => {
          const used = have.has(s.name);
          const on = pm.draft.skills.includes(s.name);
          return h('button', {
            type: 'button',
            class: `chip${on ? ' on' : ''}${used ? ' via' : ''}`,
            'aria-pressed': on ? 'true' : 'false',
            disabled: used || blocked,
            title: `${s.name}\n${used ? '已在本评审中\n' : ''}${s.description}`,
            onclick: () => toggle(s.name),
          }, s.label || s.name, s.label && s.label !== s.name ? h('span', { class: 'chip-en', text: s.name }) : null);
        }))),
      ),
    );
  }
  function draw() {
    const sel = pm.draft.skills;
    btn.textContent = sel.length ? `追加框架（${sel.length}）` : '追加框架';
    btn.setAttribute('aria-expanded', pm.draft.pick ? 'true' : 'false');
    const parts = [];
    if (sel.length) {
      parts.push(h('div', { class: 'pm-add-sel' }, h('span', { text: `本轮追加：${sel.map(skillLabel).join('、')}` }), h('span', { class: 'muted', text: '不写文字也可以直接发送，顾问会用新框架补充评审' }), h('button', { type: 'button', class: 'link', text: '清空', disabled: blocked, onclick: () => ((pm.draft.skills = []), draw()) })));
    }
    if (pm.draft.pick) {
      drawGroups();
      parts.push(h('div', { class: 'pm-add' }, h('div', { class: 'pm-add-top' }, q, h('span', { class: 'muted', text: `已用 ${have.size}/${maxAll} 个 · 每轮最多追加 ${maxAdd} 个` })), groups));
    }
    box.replaceChildren(...parts);
  }
  btn.addEventListener('click', () => {
    pm.draft.pick = !pm.draft.pick;
    draw();
    if (pm.draft.pick) q.focus();
  });
  draw();
  return { btn, box };
}

async function sendTurn(id, text, mode, attachmentIds = [], skills = []) {
  try {
    const body = { text, mode };
    if (attachmentIds.length) body.attachmentIds = attachmentIds;
    if (skills.length) body.skills = skills;
    await api(`/api/pm/reviews/${id}/messages`, { method: 'POST', body });
    if (attachmentIds.length) pm.att.reply = [];
    if (pm.draft.id === id) pm.draft = { id, text: '', revise: false, skills: [], pick: false };
    await openReview(id);
    return true;
  } catch (e) {
    toast(e.message);
    return false;
  }
}

async function openReview(id) {
  clearTimeout(pm.pollTimer);
  const seq = ++pm.openSeq;
  pm.current = id;
  try {
    const { review } = await api(`/api/pm/reviews/${id}`);
    if (seq !== pm.openSeq) return;
    const prev = pm.review?.id === id ? pm.review : null;
    if (!prev) {
      pm.edit = null;
      pm.diff = pm.saved = null;
      pm.sig = {};
      pm.view = { id, n: review.latest };
    } else if (review.latest > prev.latest || pm.view.n < 1 || pm.view.n > review.latest) {
      pm.view = { id, n: review.latest };
    }
    renderReview(review);
    if (review.status === 'running' || hasRunningTurn(review)) pm.pollTimer = setTimeout(() => openReview(id), 3000);
    else loadPmHistory();
  } catch (e) {
    if (seq === pm.openSeq) toast(e.message);
  }
}

async function loadPmHistory() {
  try {
    const { reviews } = await api('/api/pm/reviews');
    $('pm-history-empty').hidden = reviews.length > 0;
    $('pm-history-count').textContent = reviews.length ? String(reviews.length) : '';
    $('pm-history').replaceChildren(
      ...reviews.map((r) => {
        const info = r.status === 'running' ? '进行中' : r.status === 'error' ? '失败' : `${r.mode_label} · v${r.latest} · ${r.turns} 轮`;
        return h(
          'li',
          { class: `pm-row${r.id === pm.current ? ' on' : ''}${r.status === 'running' ? ' running' : r.status === 'error' ? ' failed' : ''}`, 'data-id': String(r.id) },
          h('a', {
            href: '#',
            title: r.input,
            text: clipText(r.input.replace(/\s+/g, ' '), 60),
            onclick: (e) => {
              e.preventDefault();
              if (pm.edit && pm.current !== r.id && !confirm('放弃未保存的编辑？')) return;
              if (isNarrow()) setPmSide(true, false);
              openReview(r.id);
              window.scrollTo({ top: 0, behavior: 'smooth' });
            },
          }),
          h(
            'div',
            { class: 'pm-row-foot' },
            h('span', { class: 'info', text: `${info} · ${ago(r.updated_at || r.created_at)}` }),
            r.status !== 'running'
              ? h('button', {
                  class: 'link pm-del',
                  text: '删除',
                  'aria-label': `删除评审 #${r.id}`,
                  onclick: async () => {
                    if (!confirm('删除这条评审及其所有版本和对话？')) return;
                    try {
                      await api(`/api/pm/reviews/${r.id}`, { method: 'DELETE' });
                      if (pm.current === r.id) {
                        pm.edit = null;
                        newPmReview();
                      }
                      loadPmHistory();
                    } catch (err) {
                      toast(err.message);
                    }
                  },
                })
              : null,
          ),
        );
      }),
    );
  } catch (e) {
    toast(e.message);
  }
}

function updatePmCount() {
  $('pm-count').textContent = `${[...$('pm-input').value].length}/8000`;
}

async function submitPm(e) {
  e.preventDefault();
  const gate = attGate(pm.att.form);
  if (gate) return toast(gate);
  const btn = $('pm-submit');
  btn.disabled = true;
  try {
    const ids = attIds(pm.att.form);
    const urls = $('pm-urls').value.split(/\s+/).map((x) => x.trim()).filter(Boolean);
    const body = { input: $('pm-input').value, presets: pm.sel.presets, skills: pm.sel.skills, useRadar: $('pm-radar').checked, deep: $('pm-deep').checked, ...(urls.length ? { urls } : {}) };
    const { id } = await api('/api/pm/reviews', { method: 'POST', body: ids.length ? { ...body, attachmentIds: ids } : body });
    // 原地清空，保持数组引用不变（refreshAtt 按引用区分表单与追问区）
    pm.att.form.length = 0;
    refreshAtt(pm.att.form);
    $('pm-input').value = '';
    $('pm-urls').value = '';
    updatePmCount();
    await openReview(id);
    loadPmHistory();
  } catch (err) {
    toast(err.message);
  } finally {
    syncPmSubmit();
  }
}

// ---------------- 我的（个人信息 + 记忆） ----------------
const USER_LANGS = [
  ['zh', '中文'],
  ['en', 'English'],
];
const USER_TZ = ['Asia/Shanghai', 'Asia/Hong_Kong', 'Asia/Tokyo', 'Europe/London', 'America/New_York', 'America/Los_Angeles', 'UTC'];

/** 个人信息卡片：阅读语言决定标题和正文的显示语言，城市与时区用于通用内容（政策、财经）的判断 */
let userPanelKey = '';
function renderUserPanel() {
  const u = state.meta?.user ?? { name: '', lang: 'zh', city: '', timezone: '' };
  // 数据没变就不重建，避免整理记忆时的轮询把正在输入的内容清掉
  const key = JSON.stringify(u);
  if (key === userPanelKey && $('user-panel').children.length) return;
  userPanelKey = key;
  const name = h('input', { name: 'name', maxlength: '40', value: u.name, placeholder: '例如 老王（可留空）', 'aria-label': '称呼' });
  const lang = h('select', { name: 'lang', 'aria-label': '阅读语言' });
  for (const [v, label] of USER_LANGS) lang.append(h('option', { value: v, text: label }));
  lang.value = u.lang;
  const city = h('input', { name: 'city', maxlength: '60', value: u.city, placeholder: '例如 深圳', 'aria-label': '所在城市' });
  const tz = h('input', { name: 'timezone', maxlength: '60', value: u.timezone, placeholder: '例如 Asia/Shanghai', 'aria-label': '时区', list: 'tz-list' });
  const tzs = h('datalist', { id: 'tz-list' }, ...USER_TZ.map((z) => h('option', { value: z, text: z })));
  const save = h('button', { type: 'button', text: '保存' });
  save.addEventListener('click', async () => {
    save.disabled = true;
    try {
      const r = await api('/api/user', { method: 'PUT', body: { name: name.value, lang: lang.value, city: city.value, timezone: tz.value } });
      state.meta.user = r.user;
      toast('已保存');
      renderMemory();
      loadItems();
    } catch (e) {
      toast(e.message);
    } finally {
      save.disabled = false;
    }
  });
  $('user-panel').replaceChildren(
    h('div', { class: 'grp-title', text: '个人信息' }),
    h('p', { class: 'muted mem-intro', text: '只存在本机。阅读语言决定标题与正文用哪种语言显示；城市和时区用来判断政策、楼市、财经这类通用内容与你有多相关。' }),
    h(
      'div',
      { class: 'user-grid' },
      h('label', { class: 'field' }, h('span', { class: 'muted', text: '称呼' }), name),
      h('label', { class: 'field' }, h('span', { class: 'muted', text: '阅读语言' }), lang),
      h('label', { class: 'field' }, h('span', { class: 'muted', text: '所在城市' }), city),
      h('label', { class: 'field' }, h('span', { class: 'muted', text: '时区' }), tz, tzs),
    ),
    h('div', { class: 'row user-actions' }, save),
  );
}

// ---------------- 我的记忆（画像、条目、变化、技能） ----------------
const MEM_KINDS = ['fact', 'preference', 'decision', 'interest'];
const MEM_LABEL = { fact: '事实', preference: '偏好', decision: '决定', interest: '关注' };
const OP_LABEL = { add: '新增', update: '修改', delete: '删除', profile: '画像' };
const SRC_LABEL = { auto: '自动整理', manual: '手动', undo: '撤销', evict: '超出上限淘汰' };
const mem = { data: null, editProfile: false, editItem: null, addKind: null, pollTimer: null, profileDraft: null, itemDraft: null, tab: 'mem' };

const clipText = (s, n = 200) => ([...s].length > n ? `${[...s].slice(0, n).join('')}…` : s);

/** poll=true 时是整理中的自动刷新：正在编辑时不重建画像和条目，避免打断输入 */
async function loadMemory(poll = false) {
  clearTimeout(mem.pollTimer);
  try {
    mem.data = await api('/api/memory');
    renderMemory(poll && (mem.editProfile || mem.editItem != null || mem.addKind != null));
    if (mem.data.running && !$('view-memory').hidden) mem.pollTimer = setTimeout(() => loadMemory(true), 3000);
  } catch (e) {
    toast(e.message);
  }
}

/** 写操作：成功后重新加载；失败提示并恢复按钮 */
async function memDo(btn, fn, after) {
  if (btn) btn.disabled = true;
  try {
    await fn();
    after?.();
  } catch (e) {
    toast(e.message);
    if (btn) btn.disabled = false;
    return;
  }
  await loadMemory();
}

function renderMemTabs() {
  const n = mem.data?.skills?.candidate ?? 0;
  const pend = mem.data?.skills?.pending ?? 0;
  const tabs = [
    ['mem', '记忆', 0],
    ['skills', '技能', n + pend],
    ['settings', '设置', 0],
  ];
  $('mem-tabs').replaceChildren(
    ...tabs.map(([k, label, badge]) =>
      h(
        'button',
        { type: 'button', role: 'tab', class: `pm-tab${k === mem.tab ? ' on' : ''}`, 'aria-selected': k === mem.tab ? 'true' : 'false', title: k === 'skills' && badge ? '有待你处理的候选或新版本' : null, onclick: () => showMemTab(k) },
        label,
        badge ? h('span', { class: 'pm-tab-n', text: String(badge) }) : null,
      ),
    ),
  );
}

function showMemTab(k) {
  mem.tab = k;
  renderMemTabs();
  $('mem-main').hidden = k !== 'mem';
  $('mem-skills').hidden = k !== 'skills';
  $('mem-settings').hidden = k !== 'settings';
  if (k === 'skills') sk.load();
  else sk.hide();
  if (k === 'settings') loadSettings();
}

/** 设置：目前只有「情报自动存入知识库」，默认关闭；切换即保存，失败时恢复 */
async function loadSettings() {
  try {
    const { settings } = await api('/api/settings');
    renderSettings(settings);
  } catch (e) {
    toast(e.message);
  }
}

function renderSettings(s) {
  const box = h('input', { type: 'checkbox', checked: s.kbFeed ? true : null });
  box.checked = !!s.kbFeed;
  box.addEventListener('change', async () => {
    const on = box.checked;
    box.disabled = true;
    try {
      const r = await api('/api/settings', { method: 'PUT', body: { kbFeed: on } });
      box.checked = r.settings.kbFeed;
      toast(r.settings.kbFeed ? '已开启：下一轮采集后开始存入知识库' : '已关闭：不再把情报存入知识库');
    } catch (e) {
      box.checked = !on;
      toast(e.message);
    } finally {
      box.disabled = false;
    }
  });
  $('mem-settings').replaceChildren(
    h('div', { class: 'grp-title', text: '情报 → 知识库' }),
    h('label', { class: 'check setting-row' }, box, ' 情报自动存入知识库'),
    h('p', {
      class: 'muted mem-intro',
      text: '开启后，每轮采集后把昨天的重要资讯汇成一份「情报日报」，并把与你相关的重要资讯单独存进知识库的「情报」目录（每天最多 10 份），再由 Wiki 编入。默认关闭。关闭后不再新增，已经存入的不受影响：可以在知识库「情报」目录里删除，或用情报的「清理…」连同条目一起删除。',
    }),
  );
}

function renderMemory(keepEditors = false) {
  const d = mem.data;
  if (!d) return;
  renderMemTabs();
  sk.renderProfileHistory(d.profileVersions ?? 0, d.profileRev ?? 0, d.profile?.content ?? '');
  const pend = d.running ? '正在整理…' : d.pending ? `还有 ${d.pending} 条交互待整理` : '交互都已整理';
  $('mem-pending').textContent = d.llm ? pend : `${pend} · 未配置模型，暂不自动整理`;
  $('mem-run').disabled = !d.llm || d.running;
  $('mem-clear').disabled = false;
  if (!keepEditors) {
    renderUserPanel();
    $('mem-profile').replaceChildren(...renderProfileBox(d.profile));
    $('mem-items').replaceChildren(...MEM_KINDS.map((k) => renderMemGroup(k, d.memories.filter((m) => m.kind === k))));
  }
  $('mem-changes').replaceChildren(...(d.changes.length ? d.changes.map(renderChange) : [h('li', { class: 'muted', text: '还没有变化。' })]));
}

function renderProfileBox(p) {
  if (mem.editProfile) {
    const ta = h('textarea', { rows: '8', maxlength: '1500', 'aria-label': '编辑画像', placeholder: '用几句话描述你自己：在做什么、目标用户、阶段、偏好的沟通方式…' });
    ta.value = mem.profileDraft ?? p.content;
    ta.addEventListener('input', () => (mem.profileDraft = ta.value));
    return [
      ta,
      h(
        'div',
        { class: 'row' },
        h('button', { type: 'button', text: '保存', onclick: (e) => memDo(e.currentTarget, () => api('/api/memory/profile', { method: 'PUT', body: { content: ta.value } }), () => ((mem.editProfile = false), (mem.profileDraft = null))) }),
        h('button', { type: 'button', class: 'link', text: '取消', onclick: () => ((mem.editProfile = false), (mem.profileDraft = null), renderMemory()) }),
      ),
    ];
  }
  const body = p.content ? h('div', { class: 'brief mem-md' }, ...renderMarkdown(p.content)) : h('p', { class: 'muted', text: '还没有画像。整理器会根据你的交互逐步生成，也可以自己写。' });
  return [
    body,
    h(
      'div',
      { class: 'row' },
      p.manual ? h('small', { class: 'muted', text: '手动编辑过' }) : null,
      h('button', { type: 'button', class: 'link', text: '编辑', onclick: () => ((mem.editProfile = true), renderMemory()) }),
    ),
  ];
}

function memEditor(value, save, done) {
  const input = h('input', { type: 'text', maxlength: '200', 'aria-label': '记忆内容', placeholder: '一句话，最多 200 字' });
  input.value = mem.itemDraft ?? value;
  input.addEventListener('input', () => (mem.itemDraft = input.value));
  const cancel = () => {
    mem.editItem = null;
    mem.addKind = null;
    mem.itemDraft = null;
    renderMemory();
  };
  const submit = (btn) => {
    const v = input.value.trim();
    if (!v) return toast('内容不能为空');
    memDo(btn, () => save(v), () => ((mem.itemDraft = null), done()));
  };
  const ok = h('button', { type: 'button', text: '保存', onclick: (e) => submit(e.currentTarget) });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      submit(ok);
    } else if (e.key === 'Escape') cancel();
  });
  return h('li', { class: 'mem-row editing' }, input, ok, h('button', { type: 'button', class: 'link', text: '取消', onclick: cancel }));
}

function renderMemGroup(k, list) {
  const rows = list.map((m) =>
    mem.editItem === m.id
      ? memEditor(m.content, (v) => api(`/api/memory/items/${m.id}`, { method: 'PUT', body: { content: v } }), () => (mem.editItem = null))
      : h(
          'li',
          { class: 'mem-row' },
          h('span', { class: 'mem-text', text: m.content }),
          m.manual ? h('span', { class: 'tag', text: '手动' }) : null,
          h('span', { class: 'info', text: m.last_used_at ? `最近使用 ${ago(m.last_used_at)}` : '尚未使用' }),
          h('button', { type: 'button', class: 'link', text: '编辑', onclick: () => ((mem.editItem = m.id), (mem.addKind = null), (mem.itemDraft = null), renderMemory()) }),
          h('button', {
            type: 'button',
            class: 'link',
            text: '删除',
            onclick: (e) => {
              if (!confirm(`删除这条记忆？\n${m.content}`)) return;
              memDo(e.currentTarget, () => api(`/api/memory/items/${m.id}`, { method: 'DELETE' }));
            },
          }),
        ),
  );
  if (mem.addKind === k) rows.push(memEditor('', (v) => api('/api/memory/items', { method: 'POST', body: { kind: k, content: v } }), () => (mem.addKind = null)));
  return h(
    'div',
    { class: 'mem-group', 'data-kind': k },
    h('div', { class: 'mem-group-title', text: MEM_LABEL[k] }),
    h('ul', { class: 'mem-list' }, rows.length ? rows : h('li', { class: 'muted mem-empty', text: '暂无' })),
    mem.addKind === k ? null : h('button', { type: 'button', class: 'link', text: '添加', onclick: () => ((mem.addKind = k), (mem.editItem = null), (mem.itemDraft = null), renderMemory()) }),
  );
}

function renderChange(c) {
  const text = (o) => (o && o.content != null ? clipText(String(o.content)) : '');
  const before = text(c.before);
  const after = text(c.after);
  const label = c.op === 'profile' ? OP_LABEL.profile : `${OP_LABEL[c.op] ?? c.op}${MEM_LABEL[c.kind] ? ` · ${MEM_LABEL[c.kind]}` : ''}`;
  const diff = h('div', { class: 'mem-diff' });
  if (before) diff.append(h('del', { text: before }));
  if (before && after) diff.append(h('span', { class: 'muted', text: ' → ' }));
  if (after) diff.append(h('ins', { text: after }));
  return h(
    'li',
    { class: `mem-change${c.undone_at ? ' undone' : ''}` },
    h(
      'div',
      { class: 'meta' },
      h('span', { class: 'tag', text: label }),
      h('span', { text: SRC_LABEL[c.source] ?? c.source }),
      h('span', { text: ago(c.at) }),
      c.undone_at ? h('span', { text: '已撤销' }) : null,
      c.undoable ? h('button', { type: 'button', class: 'link', text: '撤销', onclick: (e) => memDo(e.currentTarget, () => api(`/api/memory/changes/${c.id}/undo`, { method: 'POST', body: {} })) }) : null,
    ),
    diff,
    c.reason ? h('div', { class: 'muted mem-note', text: `理由：${c.reason}` }) : null,
    c.events.length ? h('div', { class: 'muted mem-note', text: `来源：${c.events.join('；')}` }) : null,
  );
}

async function runMemory(e) {
  await memDo(e.currentTarget, async () => {
    const r = await api('/api/memory/consolidate', { method: 'POST', body: {} });
    toast(r.started ? '已开始整理' : '没有待整理的交互');
  });
}

async function clearAllMemory(e) {
  if (!confirm('将删除画像、全部记忆、变化记录和待整理的交互，无法恢复。继续吗？')) return;
  const ans = prompt('请输入「清空」确认');
  if (ans !== '清空') {
    if (ans != null) toast('输入不匹配，没有清空');
    return;
  }
  await memDo(e.currentTarget, () => api('/api/memory', { method: 'DELETE', body: { confirm: '清空' } }), () => {
    mem.editProfile = false;
    mem.editItem = null;
    mem.addKind = null;
    mem.profileDraft = null;
    mem.itemDraft = null;
    toast('已清空');
  });
}

// ---------------- 视图切换与事件 ----------------
function renderIntelTabs() {
  $('intel-tabs').replaceChildren(
    ...INTEL_TABS.map(([k, label]) =>
      h('button', { type: 'button', role: 'tab', class: `pm-tab${k === intelTab ? ' on' : ''}`, 'aria-selected': k === intelTab ? 'true' : 'false', text: label, onclick: () => show(k) }),
    ),
  );
}

/** view 可以是顶部菜单（intel 回到上次的子页面），也可以直接是情报下的子页面 */
function show(view, opts = {}) {
  if (view === 'intel') view = intelTab;
  const top = isIntel(view) ? 'intel' : view;
  if (top === 'intel') {
    intelTab = view;
    renderIntelTabs();
  }
  $('intel-tabs').hidden = top !== 'intel';
  for (const b of document.querySelectorAll('.tabs button')) b.classList.toggle('on', b.dataset.view === top);
  for (const v of ['feed', 'data', 'pm', 'ws', 'compliance', 'growth', 'kb', 'memory', 'sources']) $(`view-${v}`).hidden = v !== view;
  $('q').hidden = view !== 'feed';
  if (view === 'kb' && !opts.skipLoad) kb.load();
  if (view === 'data') dt.load();
  if (view === 'sources') {
    loadProfiles();
    loadSources();
  }
  if (view === 'memory') {
    loadMemory();
    if (mem.tab === 'skills') sk.load();
    if (mem.tab === 'settings') loadSettings();
  } else sk.hide();
  if (view === 'compliance' && !opts.skipLoad) cp.load();
  if (view === 'ws' && !opts.skipLoad) ws.load();
  if (view === 'growth' && !opts.skipLoad) gr.load();
  if (view === 'pm') {
    initPm();
    loadPmHistory();
  }
}

async function init() {
  applyTabOrder();
  bindTabDrag();
  renderIntelTabs();
  const [meta, prefs] = await Promise.all([api('/api/meta'), api('/api/prefs/interests')]);
  state.meta = meta;
  state.interests = prefs.interests;
  if (state.interests.topics.length) state.topic = FOCUS;
  for (const [k, v] of Object.entries(state.meta.groups)) $('grp').append(h('option', { value: k, text: v }));
  renderTopics();
  $('focus-edit').addEventListener('submit', saveFocus);
  $('focus-cancel').addEventListener('click', () => ($('focus-edit').hidden = true));
  $('pm-form').addEventListener('submit', submitPm);
  initPmSide();
  $('pm-side-toggle').addEventListener('click', () => setPmSide(!$('pm-layout').classList.contains('collapsed')));
  $('pm-new').addEventListener('click', () => newPmReview());
  $('pm-input').addEventListener('input', updatePmCount);
  $('pm-input').addEventListener('paste', (e) => onPasteFiles(e, pm.att.form));
  $('pm-att-add').addEventListener('click', () => $('pm-att-file').click());
  $('pm-att-file').addEventListener('change', (e) => {
    addFiles(pm.att.form, e.target.files ?? []);
    e.target.value = '';
  });
  bindDrop($('pm-form'), () => pm.att.form);
  for (const b of tabButtons()) b.addEventListener('click', () => {
    if (Date.now() < suppressTabClickUntil) return;
    show(b.dataset.view);
  });
  for (const id of ['grp', 'days', 'important', 'starred', 'rel']) $(id).addEventListener('change', () => loadItems());
  $('regen-open').addEventListener('click', (e) => regenerateToday(e.currentTarget));
  $('purge-open').addEventListener('click', () => {
    if ($('purge-box').hidden) buildPurge();
    $('purge-box').hidden = !$('purge-box').hidden;
  });
  $('mem-run').addEventListener('click', runMemory);
  $('mem-clear').addEventListener('click', clearAllMemory);
  let qt;
  $('q').addEventListener('input', () => {
    clearTimeout(qt);
    qt = setTimeout(() => loadItems(), 300);
  });
  $('more').addEventListener('click', () => loadItems(false));
  $('refresh').addEventListener('click', async () => {
    try {
      const r = await api('/api/run', { method: 'POST', body: {} });
      toast(r.message);
      state.wasRunning = true;
      refreshStatus();
    } catch (e) {
      toast(e.message);
    }
  });
  $('logout').addEventListener('click', async () => {
    await api('/api/logout', { method: 'POST', body: {} }).catch(() => {});
    location.replace('/login');
  });
  $('src-search').addEventListener('input', (e) => {
    srcState.query = e.target.value;
    renderSources();
  });
  $('add-source').addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = e.currentTarget;
    const btn = f.querySelector('button');
    btn.disabled = true;
    try {
      const el = (n) => f.elements.namedItem(n);
      const r = await api('/api/sources', {
        method: 'POST',
        body: { name: el('name').value, url: el('url').value, lang: el('zh').checked ? 'zh' : 'en', filter: el('filter').checked },
      });
      toast(r.error ? `已添加，但抓取失败：${r.error}` : `已添加，新增 ${r.newItems} 条`);
      f.reset();
      loadSources();
    } catch (err) {
      toast(err.message);
    } finally {
      btn.disabled = false;
    }
  });
  loadItems();
  refreshStatus();
  setInterval(refreshStatus, 30000);
  cp.refreshBadge();
}

const kb = initKb({ h, api, toast, show, openReview, openItem, renderMarkdown });
const proto = initProto({ h, api, toast });
const pmDiff = initPmDiff({ h, api, verName: (v) => `v${v.n} · ${SOURCE_LABEL[v.source] ?? v.source}` });
const gr = initGrowth({ h, api, toast, diffNodes });
const sk = initSkills({ h, api, toast, diffNodes, onProfileChange: () => loadMemory() });
const dt = initData({ h, api, toast, extLink, ago });
const cp = initCompliance({
  h,
  api,
  toast,
  show,
  safeHref,
  renderMarkdown,
  openFeed: (grp) => {
    show('feed');
    $('grp').value = grp;
    loadItems();
  },
});

const ws = initWorkspace({
  h,
  api,
  toast,
  safeHref,
  openReview: (id) => {
    show('pm');
    openReview(id);
  },
  openCompliance: (pid) => {
    show('compliance', { skipLoad: true });
    cp.openProduct(pid);
  },
  openCampaign: (id) => {
    show('growth', { skipLoad: true });
    gr.open(id);
  },
});

init().catch((e) => toast(e.message));
