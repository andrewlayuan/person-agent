import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { AssessResult } from '../compliance/rules.ts';
import { RISK_HEADING, itemName, normWatch, regHits, riskSection, upsertSection, watchHits } from './rules.ts';

const result: AssessResult = {
  version: 1,
  items: [
    { id: 'genai_filing', level: 'required', reasons: ['使用生成式 AI 对外提供服务'], order: 1 },
    { id: 'privacy_policy', level: 'maybe', reasons: ['收集个人信息'], order: 2 },
    { id: 'minor_protect', level: 'na', reasons: [], order: 3 },
  ],
  social: { value: false, reason: '' },
  notes: [],
};

test('regHits：只匹配适用（required/maybe）的事项', () => {
  const a = regHits('生成式人工智能服务管理办法修订', result);
  assert.deepEqual(a.items, ['genai_filing']);
  assert.ok(a.terms.includes('生成式人工智能'));
  assert.deepEqual(regHits('个人信息保护合规审计管理办法', result).items, ['privacy_policy']);
  assert.deepEqual(regHits('未成年人网络保护条例', result).items, []);
});

test('regHits：没有判定时不命中', () => {
  assert.deepEqual(regHits('生成式人工智能', null), { items: [], terms: [] });
});

test('normWatch：去重、去空白、校验长度和数量', () => {
  assert.deepEqual(normWatch(['  Notion ', 'notion', '飞书', '  ']), ['Notion', '飞书']);
  assert.throws(() => normWatch(['a']), /2–30/);
  assert.throws(() => normWatch(['x'.repeat(31)]), /2–30/);
  assert.throws(() => normWatch(Array.from({ length: 11 }, (_, i) => `词${i}x`)), /最多 10/);
  assert.throws(() => normWatch('Notion'), /数组/);
  assert.throws(() => normWatch([1]), /文字/);
});

test('watchHits：英文按词边界，中文按子串', () => {
  assert.deepEqual(watchHits('Notional launches a fund', ['Notion']), []);
  assert.deepEqual(watchHits('notion launches AI', ['Notion']), ['Notion']);
  assert.deepEqual(watchHits('飞书发布新功能', ['飞书', '钉钉']), ['飞书']);
  assert.deepEqual(watchHits('C++ 20 released', ['C++']), ['C++']);
});

test('riskSection：列出必须办理与可能需要，带判定日期，不含 URL', () => {
  const s = riskSection(result, Date.UTC(2026, 11, 1, 0, 0), '测试产品');
  assert.ok(s.startsWith(RISK_HEADING));
  assert.ok(s.includes('### 必须办理'));
  assert.ok(s.includes('### 可能需要'));
  assert.ok(s.includes(`- ${itemName('genai_filing')}：使用生成式 AI 对外提供服务`));
  assert.ok(s.includes('2026-12-01'));
  assert.ok(s.includes('测试产品'));
  assert.ok(!/https?:/.test(s));
});

test('upsertSection：放在出处之前；再次写入整节替换；没有出处时放末尾', () => {
  const sec1 = `${RISK_HEADING}\n- 旧内容`;
  const sec2 = `${RISK_HEADING}\n- 新内容`;
  const doc = '# 标题\n\n## 背景\n正文\n\n## 出处\n[1] 来源\n';
  const a = upsertSection(doc, sec1);
  assert.ok(a.indexOf(RISK_HEADING) < a.indexOf('## 出处'));
  assert.ok(a.indexOf('## 背景') < a.indexOf(RISK_HEADING));
  const b = upsertSection(a, sec2);
  assert.equal(b.split(RISK_HEADING).length - 1, 1);
  assert.ok(b.includes('新内容') && !b.includes('旧内容'));
  assert.ok(b.includes('## 出处\n[1] 来源'));
  const c = upsertSection('# 标题\n\n## 背景\n正文\n', sec1);
  assert.ok(c.endsWith('- 旧内容'));
  const d = upsertSection(`# 标题\n\n${sec1}\n\n## 其他\n内容\n`, sec2);
  assert.ok(d.includes('新内容') && d.includes('## 其他\n内容'));
});
