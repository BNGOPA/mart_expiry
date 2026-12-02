// 유통기한 상태 구역 정의 (만료 / 당일 / 임박 / 여유) — 요약 현황판과 재고 현황이 함께 쓴다.
import * as D from '../dateUtil.js';

/** 상태별 배지·카드 색 */
export const STATUS = {
  expired: { badge: 'bg-red-600 text-white', card: 'border-red-500 bg-red-50' },
  // 당일은 만료와 글자로 구분하되, 주의 수준은 같아서 같은 빨간색
  today: { badge: 'bg-red-600 text-white', card: 'border-red-500 bg-red-50' },
  soon: { badge: 'bg-yellow-300 text-yellow-950', card: 'border-yellow-400 bg-white' },
  ok: { badge: 'bg-emerald-600 text-white', card: 'border-emerald-500 bg-white' },
};

/** 구역 (위에서 아래 순서) */
export const SECTIONS = [
  {
    key: 'expired',
    id: 'sec-expired',
    label: '만료',
    title: '만료 · 폐기 대상',
    head: 'text-red-700',
    dot: 'bg-red-500',
    summary: 'border-red-200 bg-red-50 text-red-800',
    count: 'text-red-700',
    defaultOpen: true,
  },
  {
    key: 'today',
    id: 'sec-today',
    label: '당일',
    title: '당일 · 오늘까지 판매',
    head: 'text-red-700',
    dot: 'bg-red-500',
    summary: 'border-red-200 bg-red-50 text-red-800',
    count: 'text-red-700',
    defaultOpen: true,
  },
  {
    key: 'soon',
    id: 'sec-soon',
    label: '임박',
    title: '임박 D-1 ~ D-3',
    head: 'text-yellow-700',
    dot: 'bg-yellow-400',
    summary: 'border-yellow-300 bg-yellow-50 text-yellow-900',
    count: 'text-yellow-700',
    defaultOpen: true,
  },
  {
    key: 'ok',
    id: 'sec-ok',
    label: '여유',
    title: '여유 D-4 이상',
    head: 'text-emerald-700',
    dot: 'bg-emerald-500',
    summary: 'border-emerald-200 bg-emerald-50 text-emerald-900',
    count: 'text-emerald-700',
    defaultOpen: false,
  },
];

/** 재고를 구역별로 나눈다 → { expired: [{ item, days, status }], today: [...], soon: [...], ok: [...] } */
export function groupByStatus(inventory, today) {
  const groups = Object.fromEntries(SECTIONS.map((s) => [s.key, []]));
  for (const item of inventory) {
    const days = D.daysUntil(item.expiryDate, today);
    const status = D.expiryStatus(days);
    groups[status].push({ item, days, status });
  }
  return groups;
}

export const badgeText = (days) => D.expiryBadgeText(days);
