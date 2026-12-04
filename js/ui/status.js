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

/**
 * 같은 상품의 유통기한별 재고를 하나로 묶는다 (재고 현황 카드·요약 현황판용).
 * 저장 데이터는 유통기한별 항목 그대로이고, 화면에서만 묶는다.
 *
 *  - 묶음 기준: 같은 제품 (productId. 이름이 곧 제품이라 같은 상품명 = 같은 묶음)
 *  - 묶음의 상태(만료/당일/임박/여유)·배지: 가장 이른(임박한) 유통기한 기준
 *  - 묶음 안 항목: 유통기한 오름차순
 *  - 구역 안 순서: 가장 이른 유통기한 → 상품명 가나다순
 *
 * → { expired: [group], today: [...], soon: [...], ok: [...] }
 *   group = { productId, name, lots: [{ item, days, status }], total, days, status }
 */
export function groupProducts(inventory, today) {
  const byProduct = new Map();
  for (const item of inventory) {
    const days = D.daysUntil(item.expiryDate, today);
    const lot = { item, days, status: D.expiryStatus(days) };
    const g = byProduct.get(item.productId);
    if (g) {
      g.lots.push(lot);
      g.total += item.quantity;
    } else {
      byProduct.set(item.productId, { productId: item.productId, name: item.productName, lots: [lot], total: item.quantity });
    }
  }
  const groups = Object.fromEntries(SECTIONS.map((s) => [s.key, []]));
  for (const g of byProduct.values()) {
    g.lots.sort((a, b) => a.item.expiryDate.localeCompare(b.item.expiryDate));
    g.days = g.lots[0].days;
    g.status = g.lots[0].status;
    groups[g.status].push(g);
  }
  for (const list of Object.values(groups)) {
    list.sort((a, b) => a.days - b.days || a.name.localeCompare(b.name, 'ko'));
  }
  return groups;
}

/** 날짜 짧게: 올해면 "12/05", 다른 해면 "2027/01/05" */
export function shortDate(iso, today) {
  const [y, m, d] = iso.split('-');
  return y === today.slice(0, 4) ? `${m}/${d}` : `${y}/${m}/${d}`;
}

/** 유통기한 항목 상태별 작은 점 색 */
export const LOT_DOT = {
  expired: 'bg-red-500',
  today: 'bg-red-500',
  soon: 'bg-yellow-400',
  ok: 'bg-emerald-500',
};
