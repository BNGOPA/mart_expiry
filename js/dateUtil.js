// 날짜 유틸리티 (순수 함수, DOM·저장소 접근 없음)
// 모든 날짜는 "YYYY-MM-DD" 문자열로 다룬다.
// 계산은 UTC 자정 기준 정수 일수로만 하므로 시간대·서머타임 때문에 하루가 밀리지 않는다.

const ISO_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const DAY_MS = 86400000;

const pad2 = (n) => String(n).padStart(2, '0');

function daysInMonth(year, month) {
  // month: 1~12
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

export function toISO(year, month, day) {
  return `${String(year).padStart(4, '0')}-${pad2(month)}-${pad2(day)}`;
}

/** "YYYY-MM-DD" → { year, month, day } (실제 존재하는 날짜만), 아니면 null */
export function parseISO(iso) {
  if (typeof iso !== 'string') return null;
  const m = ISO_RE.exec(iso);
  if (!m) return null;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  if (year < 1900 || year > 2999) return null;
  if (month < 1 || month > 12) return null;
  if (day < 1 || day > daysInMonth(year, month)) return null;
  return { year, month, day };
}

export function isValidISODate(iso) {
  return parseISO(iso) !== null;
}

/** 기기의 현지 날짜 기준 오늘 */
export function todayISO(now = new Date()) {
  return toISO(now.getFullYear(), now.getMonth() + 1, now.getDate());
}

/**
 * 숫자 키패드 입력 → "YYYY-MM-DD"
 *   6자리 YYMMDD   "261205"   → "2026-12-05" (20YY로 해석)
 *   8자리 YYYYMMDD "20261205" → "2026-12-05"
 * 없는 날짜(예: 260230)나 자릿수가 다르면 null
 */
export function parseCompactDate(input) {
  if (typeof input !== 'string') return null;
  const digits = input.replace(/\D/g, '');
  let iso = null;
  if (digits.length === 6) {
    iso = `20${digits.slice(0, 2)}-${digits.slice(2, 4)}-${digits.slice(4, 6)}`;
  } else if (digits.length === 8) {
    iso = `${digits.slice(0, 4)}-${digits.slice(4, 6)}-${digits.slice(6, 8)}`;
  }
  return iso && isValidISODate(iso) ? iso : null;
}

function toDayNumber(iso) {
  const p = parseISO(iso);
  if (!p) throw new RangeError(`잘못된 날짜: ${iso}`);
  return Math.round(Date.UTC(p.year, p.month - 1, p.day) / DAY_MS);
}

function fromDayNumber(n) {
  const d = new Date(n * DAY_MS);
  return toISO(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate());
}

export function addDays(iso, n) {
  return fromDayNumber(toDayNumber(iso) + n);
}

/** n개월 뒤 같은 날. 그 날이 없으면 그 달 말일 (1/31 + 1달 → 2/28) */
export function addMonths(iso, n) {
  const p = parseISO(iso);
  if (!p) throw new RangeError(`잘못된 날짜: ${iso}`);
  const total = p.year * 12 + (p.month - 1) + n;
  const year = Math.floor(total / 12);
  const month = (total % 12) + 1;
  const day = Math.min(p.day, daysInMonth(year, month));
  return toISO(year, month, day);
}

/** to - from (일). 음수면 to가 과거 */
export function daysBetween(fromISO, toISOValue) {
  return toDayNumber(toISOValue) - toDayNumber(fromISO);
}

/** 유통기한까지 남은 일수. 0 = 오늘, 음수 = 만료 지남 */
export function daysUntil(expiryISO, today = todayISO()) {
  return daysBetween(today, expiryISO);
}

/** 'expired'(만료) | 'today'(D-Day) | 'soon'(D-1~D-3) | 'ok'(D-4 이상) */
export function expiryStatus(days) {
  if (days < 0) return 'expired';
  if (days === 0) return 'today';
  if (days <= 3) return 'soon';
  return 'ok';
}

/** 0 → "D-Day", 5 → "D-5", -2 → "D+2" */
export function ddayLabel(days) {
  if (days === 0) return 'D-Day';
  return days > 0 ? `D-${days}` : `D+${-days}`;
}

/**
 * 재고 배지 문구
 *   만료(유통기한 < 오늘)  → "만료 D+2"
 *   당일(유통기한 = 오늘)  → "당일"      (당일까지는 판매 가능 → 만료와 구분)
 *   임박(D-1 ~ D-3)        → "임박 D-2"
 *   여유(D-4 이상)         → "D-12"
 */
export function expiryBadgeText(days) {
  const status = expiryStatus(days);
  if (status === 'expired') return `만료 ${ddayLabel(days)}`;
  if (status === 'today') return '당일';
  if (status === 'soon') return `임박 ${ddayLabel(days)}`;
  return ddayLabel(days);
}

const WEEKDAYS_KO = ['일', '월', '화', '수', '목', '금', '토'];

/** "2026-12-02" → "수" */
export function weekdayKo(iso) {
  const p = parseISO(iso);
  if (!p) return '';
  return WEEKDAYS_KO[new Date(Date.UTC(p.year, p.month - 1, p.day)).getUTCDay()];
}
