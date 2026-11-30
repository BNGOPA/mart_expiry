import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  getChoseong,
  isChoseongOnly,
  matchName,
  rankProducts,
  splitHighlight,
} from '../../js/koreanSearch.js';

const P = (name, extra = {}) => ({
  id: name,
  barcode: null,
  name,
  updatedAt: '2026-11-01T00:00:00.000Z',
  ...extra,
});

const names = (list) => list.map((p) => p.name);

test('초성 추출', () => {
  assert.equal(getChoseong('신라면'), 'ㅅㄹㅁ');
  assert.equal(getChoseong('까르보 불닭볶음면'), 'ㄲㄹㅂ ㅂㄷㅂㅇㅁ');
  assert.equal(getChoseong('코카콜라 500ml'), 'ㅋㅋㅋㄹ 500ml');
  assert.ok(isChoseongOnly('ㅅㄹㅁ'));
  assert.ok(isChoseongOnly('ㅅ ㄹ ㅁ'));
  assert.ok(!isChoseongOnly('신ㄹㅁ'));
});

test('부분 일치: 라면 → 신라면', () => {
  assert.ok(matchName('신라면', '라면'));
  assert.ok(matchName('신라면', '신라'));
  assert.equal(matchName('신라면', '면라'), null);
});

test('초성 검색: ㅅㄹㅁ → 신라면', () => {
  assert.ok(matchName('신라면', 'ㅅㄹㅁ'));
  assert.ok(matchName('신라면', 'ㄹㅁ'));
  assert.ok(matchName('농심 신라면 120g', 'ㅅㄹㅁ'));
  assert.equal(matchName('신라면', 'ㅅㅁ'), null); // 연속이 아님
  assert.equal(matchName('진라면', 'ㅅㄹㅁ'), null);
});

test('글자 + 초성 혼합: 신ㄹㅁ, 신라ㅁ', () => {
  assert.ok(matchName('신라면', '신ㄹㅁ'));
  assert.ok(matchName('신라면', '신라ㅁ'));
  assert.equal(matchName('신라면', '진ㄹㅁ'), null);
});

test('입력 중인 마지막 글자', () => {
  assert.ok(matchName('신라면', '신라며'), '받침 입력 전');
  assert.ok(matchName('신라면', '신람'), '다음 글자 초성이 받침으로 붙은 상태');
  assert.ok(matchName('불닭볶음면', '불달'), '겹받침 앞 자음까지');
  assert.ok(matchName('달기농장', '닭'), '겹받침 뒤 자음이 다음 초성');
  assert.equal(matchName('신라면', '신랴'), null);
  // 중간 글자는 정확히 맞아야 함
  assert.equal(matchName('신라면', '시라면'), null);
});

test('예사소리 초성으로 된소리도 찾음 (한 방향)', () => {
  assert.ok(matchName('새우깡', 'ㅅㅇㄱ'));
  assert.ok(matchName('새우깡', 'ㅅㅇㄲ'));
  assert.ok(matchName('딸기우유', 'ㄷㄱ'));
  assert.ok(matchName('쌀과자', 'ㅅㄱ'));
  assert.equal(matchName('사과', 'ㅆㄱ'), null, 'ㅆ 으로는 ㅅ 을 찾지 않음');
});

test('공백·대소문자 무시', () => {
  assert.ok(matchName('신 라 면', '신라면'));
  assert.ok(matchName('신라면', '신 라면'));
  assert.ok(matchName('Coca Cola', 'cocacola'));
  assert.ok(matchName('코카콜라 ZERO', 'zero'));
});

test('NFD(자모 분리) 입력도 정규화', () => {
  const nfd = '신라면'.normalize('NFD');
  assert.ok(matchName(nfd, '라면'));
  assert.ok(matchName('신라면', nfd));
});

test('순위: 전체 일치 > 앞부분 > 중간, 최근 사용 우선', () => {
  const products = [
    P('짜파게티 신라면 세트'),
    P('신라면 블랙'),
    P('신라면'),
    P('신라면 컵', { updatedAt: '2026-11-29T00:00:00.000Z' }),
    P('진라면'),
  ];
  assert.deepEqual(names(rankProducts(products, '신라면')), [
    '신라면',
    '신라면 컵',
    '신라면 블랙',
    '짜파게티 신라면 세트',
  ]);
  assert.deepEqual(names(rankProducts(products, 'ㅅㄹㅁ')), [
    '신라면 컵', // 앞부분 일치 중 최근 사용
    '신라면',
    '신라면 블랙',
    '짜파게티 신라면 세트',
  ]);
});

test('순위: 완성 글자로 많이 맞힌 쪽 우선', () => {
  const products = [P('삼립호빵'), P('새로미'), P('신라면')];
  // "ㅅ라" → 신라면(라 정확 일치)이 위
  assert.deepEqual(names(rankProducts(products, 'ㅅ라')), ['신라면']);
  // 초성만 입력하면 셋 다 일치 → 같은 조건이면 짧은 이름, 가나다순
  assert.deepEqual(names(rankProducts(products, 'ㅅㄹ')), ['새로미', '신라면', '삼립호빵']);
});

test('숫자 검색어는 바코드 앞자리도 검색', () => {
  const products = [
    P('신라면', { barcode: '8801043014809' }),
    P('콜라 500', { barcode: '8801094000000' }),
  ];
  assert.deepEqual(names(rankProducts(products, '8801043')), ['신라면']);
  // 이름 일치가 바코드 일치보다 위
  assert.deepEqual(names(rankProducts(products, '500')), ['콜라 500']);
});

test('limit 과 빈 검색어', () => {
  const products = Array.from({ length: 20 }, (_, i) => P(`라면${i}`));
  assert.equal(rankProducts(products, '라면', 8).length, 8);
  assert.deepEqual(rankProducts(products, '   '), []);
  assert.deepEqual(rankProducts(products, ''), []);
});

test('하이라이트 조각', () => {
  assert.deepEqual(splitHighlight('신라면 블랙', 'ㄹㅁ'), [
    { text: '신', hit: false },
    { text: '라면', hit: true },
    { text: ' 블랙', hit: false },
  ]);
  assert.deepEqual(splitHighlight('신 라면', '신라'), [
    { text: '신 라', hit: true },
    { text: '면', hit: false },
  ]);
  assert.deepEqual(splitHighlight('신라면', '없음'), [{ text: '신라면', hit: false }]);
});
