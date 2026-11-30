import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { openDb } from '../../packages/core/db.ts';
import type { DB } from '../../packages/core/db.ts';
import { DEFAULT_USER, UserPrefsError, getUserPrefs, setUserPrefs, userInfoLine } from './user.ts';

function tmp(): { db: DB; done: () => void } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'opc-user-'));
  const db = openDb(path.join(dir, 't.db'));
  return { db, done: () => (db.close(), fs.rmSync(dir, { recursive: true, force: true })) };
}

test('用户信息：没保存过时是默认值，阅读语言默认中文', () => {
  const { db, done } = tmp();
  assert.deepEqual(getUserPrefs(db), DEFAULT_USER);
  assert.equal(getUserPrefs(db).lang, 'zh');
  done();
});

test('用户信息：保存后读回一致，去掉首尾空白与多余空格', () => {
  const { db, done } = tmp();
  const saved = setUserPrefs(db, { name: '  老王 ', lang: 'en', city: ' 深圳 ', timezone: 'Asia/Shanghai' });
  assert.deepEqual(saved, { name: '老王', lang: 'en', city: '深圳', timezone: 'Asia/Shanghai' });
  assert.deepEqual(getUserPrefs(db), saved);
  done();
});

test('用户信息：部分字段保存时其它字段按空值处理；长度截断', () => {
  const { db, done } = tmp();
  assert.deepEqual(setUserPrefs(db, { city: '上海' }), { name: '', lang: 'zh', city: '上海', timezone: '' });
  const long = setUserPrefs(db, { name: 'x'.repeat(100), city: 'y'.repeat(100) });
  assert.equal(long.name.length, 40);
  assert.equal(long.city.length, 60);
  done();
});

test('用户信息：非法的阅读语言或时区报错，且不写入', () => {
  const { db, done } = tmp();
  for (const bad of [null, [], 'x', 1]) assert.throws(() => setUserPrefs(db, bad), UserPrefsError);
  assert.throws(() => setUserPrefs(db, { lang: 'fr' }), UserPrefsError);
  assert.throws(() => setUserPrefs(db, { timezone: '明天下午' }), UserPrefsError);
  assert.throws(() => setUserPrefs(db, { timezone: ' +8 ' }), UserPrefsError);
  assert.deepEqual(getUserPrefs(db), DEFAULT_USER, '报错时没有写入');
  done();
});

test('用户信息：时区接受 IANA 名与 UTC+8；控制字符被清掉', () => {
  const { db, done } = tmp();
  assert.equal(setUserPrefs(db, { timezone: 'UTC+8' }).timezone, 'UTC+8');
  assert.equal(setUserPrefs(db, { timezone: 'America/New_York' }).timezone, 'America/New_York');
  assert.equal(setUserPrefs(db, { name: '老\n王\u0000' }).name, '老 王');
  done();
});

test('用户信息：库里是损坏的 JSON 时回落默认值', () => {
  const { db, done } = tmp();
  db.prepare("INSERT INTO prefs(key, value, updated_at) VALUES ('user_info', '{oops', 1)").run();
  assert.deepEqual(getUserPrefs(db), DEFAULT_USER);
  done();
});

test('用户信息行：只拼非空字段，全空时为空串', () => {
  assert.equal(userInfoLine(DEFAULT_USER), '');
  assert.equal(userInfoLine({ name: '', lang: 'zh', city: '深圳', timezone: '' }), '所在城市：深圳');
  assert.equal(userInfoLine({ name: '老王', lang: 'zh', city: '深圳', timezone: 'Asia/Shanghai' }), '称呼：老王；所在城市：深圳；时区：Asia/Shanghai');
});
