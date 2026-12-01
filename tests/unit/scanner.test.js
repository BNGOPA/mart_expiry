import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isValidRetailBarcode, createReadConfirmer } from '../../js/scanner.js';

test('체크숫자 검증: 올바른 EAN-13 / EAN-8 / UPC-A', () => {
  assert.ok(isValidRetailBarcode('8801043014809')); // EAN-13
  assert.ok(isValidRetailBarcode('8801234567893')); // EAN-13
  assert.ok(isValidRetailBarcode('96385074')); // EAN-8
  assert.ok(isValidRetailBarcode('036000291452')); // UPC-A
});

test('체크숫자 검증: 한 자리만 틀려도 거부', () => {
  const good = '8801043014809';
  for (let i = 0; i < good.length; i++) {
    const d = Number(good[i]);
    const bad = good.slice(0, i) + ((d + 1) % 10) + good.slice(i + 1);
    assert.equal(isValidRetailBarcode(bad), false, bad);
  }
});

test('체크숫자 검증: 형식이 다르면 거부', () => {
  for (const v of ['', '123', '880104301480', 'ABCDEFGH', '88010430148091', null, undefined]) {
    assert.equal(isValidRetailBarcode(v), false, String(v));
  }
});

test('연속 일치: 같은 번호 2번 연속이면 확정', () => {
  const c = createReadConfirmer();
  assert.equal(c.push('A'), null);
  assert.equal(c.push('A'), 'A');
});

test('연속 일치: 다른 번호가 섞이면 3번 연속 필요', () => {
  const c = createReadConfirmer();
  assert.equal(c.push('A'), null);
  assert.equal(c.push('B'), null); // 흔들림 발생
  assert.equal(c.push('A'), null);
  assert.equal(c.push('A'), null);
  assert.equal(c.push('A'), 'A');
});

test('연속 일치: 번갈아 읽히면 확정하지 않음', () => {
  const c = createReadConfirmer();
  for (let i = 0; i < 10; i++) assert.equal(c.push(i % 2 ? 'A' : 'B'), null);
});

test('연속 일치: reset 후 다시 2번 기준', () => {
  const c = createReadConfirmer();
  c.push('A');
  c.push('B');
  c.reset();
  assert.equal(c.push('B'), null);
  assert.equal(c.push('B'), 'B');
});
