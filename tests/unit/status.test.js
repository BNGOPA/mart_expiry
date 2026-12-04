import { test } from 'node:test';
import assert from 'node:assert/strict';
import { groupProducts, shortDate } from '../../js/ui/status.js';

const T = '2026-12-04';
let n = 0;
const lot = (productId, productName, expiryDate, quantity) => ({
  id: `i${++n}`,
  productId,
  productName,
  expiryDate,
  quantity,
  createdAt: '2026-12-01T00:00:00.000Z',
});

test('같은 상품의 유통기한별 재고를 하나로 묶고, 가장 이른 날짜로 구역을 정한다', () => {
  const g = groupProducts(
    [
      lot('p1', '신라면', '2026-12-16', 3),
      lot('p1', '신라면', '2026-12-03', 2), // 만료 → 신라면 전체가 만료 구역
      lot('p2', '두부', '2026-12-06', 1),
      lot('p3', '우유', '2026-12-04', 4),
      lot('p4', '콜라', '2026-12-20', 6),
    ],
    T,
  );
  assert.deepEqual(g.expired.map((x) => x.name), ['신라면']);
  assert.deepEqual(g.today.map((x) => x.name), ['우유']);
  assert.deepEqual(g.soon.map((x) => x.name), ['두부']);
  assert.deepEqual(g.ok.map((x) => x.name), ['콜라']);

  const shin = g.expired[0];
  assert.equal(shin.total, 5);
  assert.equal(shin.days, -1);
  assert.deepEqual(
    shin.lots.map((l) => [l.item.expiryDate, l.item.quantity, l.status]),
    [
      ['2026-12-03', 2, 'expired'],
      ['2026-12-16', 3, 'ok'],
    ],
    '날짜 오름차순, 날짜마다 자기 상태',
  );
});

test('가장 이른 항목을 지우면 남은 항목 기준으로 구역이 바뀐다', () => {
  const items = [lot('p1', '신라면', '2026-12-03', 2), lot('p1', '신라면', '2026-12-16', 3)];
  assert.equal(groupProducts(items, T).expired.length, 1);
  const after = groupProducts(items.slice(1), T);
  assert.equal(after.expired.length, 0);
  assert.deepEqual(after.ok.map((x) => [x.name, x.total]), [['신라면', 3]]);
});

test('구역 안 순서: 가장 이른 유통기한 → 이름', () => {
  const g = groupProducts(
    [lot('a', '하', '2026-12-10', 1), lot('b', '가', '2026-12-10', 1), lot('c', '나', '2026-12-08', 1)],
    T,
  );
  assert.deepEqual(g.ok.map((x) => x.name), ['나', '가', '하']);
});

test('날짜 짧게 표시', () => {
  assert.equal(shortDate('2026-12-05', T), '12/05');
  assert.equal(shortDate('2027-01-05', T), '2027/01/05');
});
