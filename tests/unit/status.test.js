import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  groupProducts,
  shortDate,
  allGroups,
  filterGroups,
  sortByName,
  categoryTabs,
  ALL_CATEGORIES,
} from '../../js/ui/status.js';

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

/* ---------------- 재고 현황: 검색 · 카테고리·품목별 ---------------- */

const sample = () => [
  lot('p1', '빙그레)바나나맛 우유', '2026-12-10', 2),
  lot('p1', '빙그레)바나나맛 우유', '2026-12-05', 1),
  lot('p2', '비비고)고기만두', '2026-12-03', 3),
  lot('p3', '새우깡', '2026-12-20', 1),
  lot('p4', '코카콜라', '2026-12-04', 6),
];

test('카테고리는 제품에서 찾고, 없으면 식품', () => {
  const cat = { p3: '과자', p4: '음료' };
  const all = allGroups(groupProducts(sample(), T, (id) => cat[id]));
  assert.deepEqual(
    Object.fromEntries(all.map((g) => [g.name, g.category])),
    { '비비고)고기만두': '식품', 코카콜라: '음료', '빙그레)바나나맛 우유': '식품', 새우깡: '과자' },
  );
  assert.ok(allGroups(groupProducts(sample(), T)).every((g) => g.category === '식품'), 'categoryOf 없으면 모두 식품');
  assert.deepEqual(allGroups(groupProducts(sample(), T)).map((g) => g.name), [
    '비비고)고기만두', // 만료
    '코카콜라', // 당일
    '빙그레)바나나맛 우유', // 임박 (12/05)
    '새우깡', // 여유
  ], '유통기한 구역 순서');
});

test('검색: 부분 일치·초성·된소리, 빈 검색어는 전체', () => {
  const all = allGroups(groupProducts(sample(), T));
  const names = (q) => filterGroups(all, q).map((g) => g.name);
  assert.deepEqual(names('바나나'), ['빙그레)바나나맛 우유']);
  assert.deepEqual(names('ㅂㄴㄴ'), ['빙그레)바나나맛 우유']);
  assert.deepEqual(names('ㅅㅇㄲ'), ['새우깡']);
  assert.deepEqual(names('ㅅㅇㄱ'), ['새우깡'], '예사소리로 된소리도');
  assert.deepEqual(names('비비고'), ['비비고)고기만두']);
  assert.deepEqual(names('없는상품'), []);
  assert.equal(filterGroups(all, '  ').length, 4);
});

test('카테고리·품목별: 가나다순, 필터 버튼은 전체 + 식품 + 재고 있는 카테고리 (숫자는 검색 결과 기준)', () => {
  const cat = { p3: '과자', p4: '음료' };
  const all = allGroups(groupProducts(sample(), T, (id) => cat[id]));
  assert.deepEqual(sortByName(all).map((g) => g.name), ['비비고)고기만두', '빙그레)바나나맛 우유', '새우깡', '코카콜라']);

  assert.deepEqual(categoryTabs(all), [
    { key: ALL_CATEGORIES, label: '전체', count: 4 },
    { key: '식품', label: '식품', count: 2 },
    { key: '과자', label: '과자', count: 1 },
    { key: '음료', label: '음료', count: 1 },
  ]);
  const shown = filterGroups(all, 'ㅂ');
  assert.deepEqual(
    categoryTabs(all, shown).map((t) => [t.label, t.count]),
    [['전체', 2], ['식품', 2], ['과자', 0], ['음료', 0]],
    '검색 중에도 버튼은 그대로, 숫자만 바뀜',
  );
  assert.deepEqual(categoryTabs([]).map((t) => t.label), ['전체', '식품'], '재고가 없어도 기본 버튼');
});
