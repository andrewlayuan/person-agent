import assert from 'node:assert/strict';
import { test } from 'node:test';
import { acceptRevision, critiqueMessages, critiqueNote, issuesText, outlineMessages, parseCritique, parseStoredCritique, reviseInstruction } from './critique.ts';
import type { Evidence } from './evidence.ts';

const EV: Evidence[] = [{ n: 1, kind: 'radar', title: '销量翻倍', source: 'OpenAI News', date: '2026-12-01', url: 'https://a', text: '摘要', id: 3 }];
const DRAFT = '## 一句话结论\n值得做 [1]\n## 机会与价值\n- 事实：竞品月活 350 万 〔待核实：350〕\n- 建议：先做 B 端';

test('红队：quote 逐字出现在草稿里（忽略空白）才保留；遗漏类可以不带 quote；类型、问题、修改缺一丢弃；最多 8 条', () => {
  const r = parseCritique(
    {
      verdict: '  数字没有出处，B 端判断缺依据  ',
      issues: [
        { type: 'number', quote: '竞品月活 350 万', problem: '数字没有出处', fix: '删掉或写明估算' },
        { type: 'logic', quote: '「先做  B 端」', problem: '和结论矛盾', fix: '说明为什么先做 B 端' },
        { type: 'missing', quote: '', problem: '没提隐私合规', fix: '补一条风险' },
        { type: 'evidence', quote: '草稿里没有这句话', problem: 'x', fix: 'y' },
        { type: 'style', quote: '值得做', problem: '措辞', fix: '改' },
        { type: 'action', quote: '先做 B 端', problem: '', fix: '改' },
        { type: 'evidence', problem: '缺 quote', fix: '改' },
        'junk',
      ],
    },
    DRAFT,
  );
  assert.equal(r.verdict, '数字没有出处，B 端判断缺依据');
  assert.deepEqual(r.issues.map((x) => [x.type, x.quote]), [['number', '竞品月活 350 万'], ['logic', '先做 B 端'], ['missing', '']]);
  assert.equal(r.dropped, 5);
  const many = parseCritique({ issues: Array.from({ length: 12 }, () => ({ type: 'missing', problem: 'p', fix: 'f' })) }, DRAFT);
  assert.equal(many.issues.length, 8);
  assert.deepEqual(parseCritique(null, DRAFT), { verdict: '', issues: [], dropped: 0 });
  assert.equal(parseCritique({ issues: [{ type: 'missing', problem: 'x'.repeat(500), fix: 'f' }] }, DRAFT).issues[0].problem.length, 161);
});

test('红队：提示词带证据与草稿；没有证据时写明；修改说明逐条列出意见', () => {
  const m = critiqueMessages({ request: '老人 AI 眼镜', evidence: EV, draft: DRAFT, prd: false });
  assert.match(m[0].content, /产品评审报告/);
  assert.match(m[1].content, /<evidence>\n\[1\] \(雷达情报｜OpenAI News｜2026-12-01\) 销量翻倍/);
  assert.match(m[1].content, /<draft>\n## 一句话结论/);
  assert.match(critiqueMessages({ request: 'x', evidence: [], draft: 'd', prd: true })[1].content, /本次没有可引用的证据/);
  assert.match(critiqueMessages({ request: 'x', evidence: [], draft: 'd', prd: true })[0].content, /PRD 初稿/);
  const o = outlineMessages({ request: 'r', evidence: EV, structure: '## 一句话结论', frameworks: ['精益画布'] });
  assert.match(o[1].content, /要运用的框架：精益画布/);
  assert.match(o[1].content, /拟引用的证据编号/);
  const issues = [
    { type: 'number' as const, quote: '350 万', problem: '没出处', fix: '写明估算' },
    { type: 'missing' as const, quote: '', problem: '漏了隐私', fix: '补风险' },
  ];
  assert.equal(issuesText(issues), '1. [数字] 原文「350 万」：没出处\n   修改：写明估算\n2. [遗漏]：漏了隐私\n   修改：补风险');
  assert.match(reviseInstruction(issues), /<critique>\n1\. \[数字\]/);
  assert.match(reviseInstruction(issues), /不要写「出处」小节/);
});

test('红队：修改稿不到草稿一半视为写坏；版本说明按类型计数；存储读回容错', () => {
  assert.ok(acceptRevision('一二三四五六', '一二三'));
  assert.ok(!acceptRevision('一二三四五六', '一二'));
  assert.equal(critiqueNote({ issues: [] }), '红队没有提出需要修改的问题');
  assert.equal(
    critiqueNote({ issues: [{ type: 'number', quote: '', problem: 'a', fix: 'b' }, { type: 'logic', quote: '', problem: 'a', fix: 'b' }, { type: 'number', quote: '', problem: 'a', fix: 'b' }] }),
    '按红队意见修改 3 处（数字 2、逻辑 1）',
  );
  assert.deepEqual(parseStoredCritique(JSON.stringify({ model: 'kimi-k3.1-pro', verdict: 'v', issues: [{ type: 'logic', quote: '', problem: 'p', fix: 'f' }, { type: 'bad' }], revised: 2 })), {
    model: 'kimi-k3.1-pro',
    verdict: 'v',
    issues: [{ type: 'logic', quote: '', problem: 'p', fix: 'f' }],
    revised: 2,
  });
  assert.equal(parseStoredCritique(JSON.stringify({ issues: [], revised: null, error: '红队批评失败' }))!.error, '红队批评失败');
  assert.equal(parseStoredCritique('not json'), null);
  assert.equal(parseStoredCritique(null), null);
});
