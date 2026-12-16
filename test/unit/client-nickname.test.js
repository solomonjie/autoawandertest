import assert from 'node:assert/strict';
import test from 'node:test';
import { NICKNAME_MAX_CODE_POINTS, generateRandomNickname, normalizeNickname } from '../../public/js/nickname.js';

test('前端昵称校验：空值、长度边界与去空白', () => {
  assert.equal(NICKNAME_MAX_CODE_POINTS, 12);
  assert.deepEqual(normalizeNickname('小明'), { ok: true, value: '小明' });
  assert.deepEqual(normalizeNickname('  小明  '), { ok: true, value: '小明' });
  assert.deepEqual(normalizeNickname('a'), { ok: true, value: 'a' });
  assert.deepEqual(normalizeNickname('a'.repeat(12)), { ok: true, value: 'a'.repeat(12) });
  assert.deepEqual(normalizeNickname('😀'.repeat(12)), { ok: true, value: '😀'.repeat(12) });

  const empty = normalizeNickname('');
  assert.equal(empty.ok, false);
  assert.match(empty.error, /不能为空/);
  const blank = normalizeNickname('   ');
  assert.equal(blank.ok, false);
  assert.match(blank.error, /不能为空/);
  const tooLong = normalizeNickname('a'.repeat(13));
  assert.equal(tooLong.ok, false);
  assert.match(tooLong.error, /不能超过 12 个字符/);
  assert.equal(normalizeNickname('😀'.repeat(13)).ok, false);
  assert.equal(normalizeNickname('  ' + 'a'.repeat(12) + '  ').ok, true);
  assert.equal(normalizeNickname(null).ok, false);
  assert.equal(normalizeNickname(undefined).ok, false);
  assert.equal(normalizeNickname(123).ok, false);
});

test('随机昵称生成：任何随机值下均为 1–12 个字符的合法昵称', () => {
  for (const r of [0, 0.1, 0.25, 0.5, 0.75, 0.9999]) {
    const name = generateRandomNickname(() => r);
    assert.equal(typeof name, 'string');
    assert.ok(Array.from(name).length >= 1 && Array.from(name).length <= 12, name);
    assert.equal(normalizeNickname(name).ok, true, name);
  }
  let seed = 123456789;
  const lcg = () => {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    return seed / 2147483648;
  };
  const names = new Set();
  for (let i = 0; i < 200; i += 1) {
    const name = generateRandomNickname(lcg);
    assert.equal(normalizeNickname(name).ok, true, name);
    names.add(name);
  }
  assert.ok(names.size > 5);
  assert.equal(generateRandomNickname(() => -1).length > 0, true);
  assert.equal(generateRandomNickname(() => 2).length > 0, true);
});
