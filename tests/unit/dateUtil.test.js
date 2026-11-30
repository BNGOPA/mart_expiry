import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as D from '../../js/dateUtil.js';

test('6자리 YYMMDD → YYYY-MM-DD', () => {
  assert.equal(D.parseCompactDate('261205'), '2026-12-05');
  assert.equal(D.parseCompactDate('270101'), '2027-01-01');
  assert.equal(D.parseCompactDate('280229'), '2028-02-29'); // 윤년
});

test('8자리 YYYYMMDD 도 허용', () => {
  assert.equal(D.parseCompactDate('20261205'), '2026-12-05');
});

test('없는 날짜·잘못된 자릿수는 null', () => {
  for (const v of ['260230', '261301', '260001', '261200', '270229', '2612', '26120', '2612051', '', 'abcdef']) {
    assert.equal(D.parseCompactDate(v), null, v);
  }
});

test('ISO 날짜 검증', () => {
  assert.ok(D.isValidISODate('2026-12-05'));
  assert.ok(!D.isValidISODate('2026-02-30'));
  assert.ok(!D.isValidISODate('2026-1-5'));
  assert.ok(!D.isValidISODate(null));
});

test('+N일 (월·연도 넘김 포함)', () => {
  assert.equal(D.addDays('2026-11-30', 3), '2026-12-03');
  assert.equal(D.addDays('2026-12-30', 7), '2027-01-06');
  assert.equal(D.addDays('2028-02-28', 1), '2028-02-29');
  assert.equal(D.addDays('2026-03-01', -1), '2026-02-28');
});

test('+1달: 말일 보정', () => {
  assert.equal(D.addMonths('2026-11-30', 1), '2026-12-30');
  assert.equal(D.addMonths('2027-01-31', 1), '2027-02-28');
  assert.equal(D.addMonths('2028-01-31', 1), '2028-02-29');
  assert.equal(D.addMonths('2026-12-15', 1), '2027-01-15');
  assert.equal(D.addMonths('2026-03-31', 1), '2026-04-30');
});

test('남은 일수와 상태 경계값', () => {
  const today = '2026-11-30';
  const cases = [
    ['2026-11-28', -2, 'expired', 'D+2'],
    ['2026-11-29', -1, 'expired', 'D+1'],
    ['2026-11-30', 0, 'today', 'D-Day'],
    ['2026-12-01', 1, 'soon', 'D-1'],
    ['2026-12-03', 3, 'soon', 'D-3'],
    ['2026-12-04', 4, 'ok', 'D-4'],
    ['2027-11-30', 365, 'ok', 'D-365'],
  ];
  for (const [exp, days, status, label] of cases) {
    const d = D.daysUntil(exp, today);
    assert.equal(d, days, exp);
    assert.equal(D.expiryStatus(d), status, exp);
    assert.equal(D.ddayLabel(d), label, exp);
  }
});

test('오늘 날짜는 현지 시간 기준', () => {
  // 한국 시간 2026-12-01 00:30 (= UTC 2026-11-30 15:30) 를 현지 Date로 만든 경우
  const local = new Date(2026, 11, 1, 0, 30);
  assert.equal(D.todayISO(local), '2026-12-01');
});
