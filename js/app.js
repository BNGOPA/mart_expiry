// UI 렌더링 및 이벤트 처리
// - 데이터는 반드시 StorageRepo를 통해서만 읽고 쓴다 (localStorage 직접 접근 금지).
// - 기기별 차이가 나는 기능은 platform.js 함수를 통해서만 쓴다.

import { StorageRepo, StorageError, QUANTITY_MIN, QUANTITY_MAX } from './storage.js';
import { splitHighlight } from './koreanSearch.js';
import {
  startScanner,
  stopScanner,
  scanImageFile,
  preloadScanner,
  isScanning,
  isValidRetailBarcode,
  getScannerEngineInfo,
} from './scanner.js';
import * as D from './dateUtil.js';
import {
  platform,
  focusField,
  saveTextFile,
  readTextFile,
  requestPersistentStorage,
  onAppVisible,
  onAppHidden,
  registerServiceWorker,
} from './platform.js';

export const APP_VERSION = '0.1.1';

const repo = StorageRepo;

/* ------------------------------------------------------------------ */
/* DOM                                                                 */
/* ------------------------------------------------------------------ */

const $ = (id) => document.getElementById(id);
const el = {
  banner: $('storage-banner'),
  register: $('register'),
  form: $('register-form'),
  btnScan: $('btn-scan'),
  scannerPanel: $('scanner-panel'),
  scannerMsg: $('scanner-msg'),
  btnScanClose: $('btn-scan-close'),
  scanFile: $('scan-file'),
  barcode: $('barcode'),
  name: $('name'),
  nameHint: $('name-hint'),
  suggestions: $('suggestions'),
  expiry: $('expiry'),
  expiryHint: $('expiry-hint'),
  quickDates: $('quick-dates'),
  qty: $('qty'),
  qtyControls: $('qty-controls'),
  btnReset: $('btn-reset'),
  btnSubmit: $('btn-submit'),
  summary: $('summary'),
  list: $('inventory-list'),
  empty: $('empty-state'),
  fab: $('fab-scan'),
  toast: $('toast'),
  toastText: $('toast-text'),
  toastAction: $('toast-action'),
  settings: $('settings-dialog'),
  btnSettings: $('btn-settings'),
  btnExport: $('btn-export'),
  importFile: $('import-file'),
  statProducts: $('stat-products'),
  statItems: $('stat-items'),
  statQty: $('stat-qty'),
  appInfo: $('app-info'),
};

/** 작은 DOM 생성 도우미. 문자열은 항상 textContent로 넣어 XSS를 막는다. */
function h(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v == null || v === false) continue;
    if (k === 'class') node.className = v;
    else if (k === 'dataset') Object.assign(node.dataset, v);
    else if (k === 'text') node.textContent = v;
    else node.setAttribute(k, v === true ? '' : String(v));
  }
  for (const c of children.flat()) {
    if (c == null || c === false) continue;
    node.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return node;
}

/* ------------------------------------------------------------------ */
/* 상태                                                                 */
/* ------------------------------------------------------------------ */

const state = {
  today: D.todayISO(),
  inventory: [],
  quantity: 1,
  knownProduct: null, // 바코드로 찾았거나 자동완성에서 고른 상품
  nameAutoFilled: false, // 상품명이 자동 입력된 값인지
  suggestions: [],
  activeSuggestion: -1,
  searchSeq: 0,
  submitting: false,
  lookedUpBarcode: null, // 마지막으로 조회한 바코드 (같은 값 중복 조회 방지)
  pending: new Set(), // 처리 중인 재고 id (버튼 연타 방지)
};

const STATUS = {
  expired: {
    badge: 'bg-red-600 text-white',
    card: 'border-red-500 bg-red-50',
  },
  today: {
    badge: 'bg-red-600 text-white',
    card: 'border-red-500 bg-red-50',
  },
  soon: {
    badge: 'bg-amber-400 text-amber-950',
    card: 'border-amber-400 bg-white',
  },
  ok: {
    badge: 'bg-emerald-600 text-white',
    card: 'border-emerald-500 bg-white',
  },
};

const SECTIONS = [
  {
    key: 'urgent',
    id: 'sec-urgent',
    title: '만료 · 오늘',
    statuses: ['expired', 'today'],
    head: 'text-red-700',
    dot: 'bg-red-500',
    chip: 'bg-red-600 text-white',
    chipLabel: '만료',
  },
  {
    key: 'soon',
    id: 'sec-soon',
    title: '임박 D-1 ~ D-3',
    statuses: ['soon'],
    head: 'text-amber-700',
    dot: 'bg-amber-400',
    chip: 'bg-amber-400 text-amber-950',
    chipLabel: '임박',
  },
  {
    key: 'ok',
    id: 'sec-ok',
    title: '여유 D-4 이상',
    statuses: ['ok'],
    head: 'text-emerald-700',
    dot: 'bg-emerald-500',
    chip: 'bg-emerald-600 text-white',
    chipLabel: '여유',
  },
];

function badgeText(days) {
  return days < 0 ? `만료 ${D.ddayLabel(days)}` : D.ddayLabel(days);
}

/* ------------------------------------------------------------------ */
/* 토스트 · 오류                                                         */
/* ------------------------------------------------------------------ */

let toastTimer = null;
let toastActionHandler = null;

function toast(message, { type = 'info', action, onAction, duration } = {}) {
  clearTimeout(toastTimer);
  el.toast.dataset.type = type;
  el.toastText.textContent = message;
  toastActionHandler = onAction ?? null;
  el.toastAction.hidden = !action;
  el.toastAction.textContent = action ?? '';
  el.toast.hidden = false;
  const ms = duration ?? (action ? 5000 : type === 'error' ? 4500 : 2500);
  toastTimer = setTimeout(hideToast, ms);
}

function hideToast() {
  clearTimeout(toastTimer);
  el.toast.hidden = true;
  toastActionHandler = null;
}

function handleError(err, fallback = '처리 중 문제가 발생했습니다.') {
  if (err && (err.name === 'StorageError' || err.name === 'ScannerError')) {
    toast(err.message, { type: 'error' });
    if (err instanceof StorageError && (err.code === 'UNAVAILABLE' || err.code === 'CORRUPTED_DATA')) {
      showBanner(err.message);
    }
  } else {
    console.error(err);
    toast(fallback, { type: 'error' });
  }
}

function showBanner(message) {
  el.banner.textContent = message;
  el.banner.hidden = false;
}

/* ------------------------------------------------------------------ */
/* 재고 목록 (대시보드)                                                   */
/* ------------------------------------------------------------------ */

async function refreshInventory() {
  state.inventory = await repo.listInventory();
  renderInventory();
}

function groupInventory() {
  const groups = Object.fromEntries(SECTIONS.map((s) => [s.key, []]));
  for (const item of state.inventory) {
    const days = D.daysUntil(item.expiryDate, state.today);
    const status = D.expiryStatus(days);
    const section = SECTIONS.find((s) => s.statuses.includes(status));
    groups[section.key].push({ item, days, status });
  }
  return groups;
}

function renderInventory() {
  const groups = groupInventory();
  const fragments = [];

  for (const sec of SECTIONS) {
    const rows = groups[sec.key];
    if (rows.length === 0) continue;
    fragments.push(
      h(
        'section',
        { id: sec.id, class: 'inv-section mt-3', 'aria-label': sec.title },
        h(
          'h3',
          { class: `section-head ${sec.head}` },
          h('span', { class: `h-2.5 w-2.5 rounded-full ${sec.dot}`, 'aria-hidden': 'true' }),
          sec.title,
          h('span', { class: 'ml-auto font-medium text-slate-500', text: `${rows.length}건` }),
        ),
        h('ul', { class: 'space-y-2' }, rows.map(renderCard)),
      ),
    );
  }

  el.list.replaceChildren(...fragments);
  el.empty.hidden = state.inventory.length > 0;
  renderSummary(groups);
}

function renderCard({ item, days, status }) {
  const st = STATUS[status];
  const meta = [item.expiryDate, item.barcode].filter(Boolean).join(' · ');
  return h(
    'li',
    {
      class: `inv-card ${st.card}`,
      dataset: { id: item.id, status },
    },
    h(
      'div',
      { class: 'flex items-start gap-2' },
      h('span', { class: `badge ${st.badge}`, text: badgeText(days) }),
      h(
        'div',
        { class: 'min-w-0 flex-1' },
        h('p', { class: 'truncate font-semibold leading-6', text: item.productName }),
        h('p', { class: 'truncate text-xs text-slate-500 tabular-nums', text: meta }),
      ),
      h('button', {
        type: 'button',
        class: 'btn-remove',
        dataset: { action: 'remove' },
        'aria-label': `${item.productName} 폐기/완료 처리`,
        text: '폐기/완료',
      }),
    ),
    h(
      'div',
      { class: 'mt-2 flex items-center justify-between gap-1.5' },
      qtyButton(item, -5),
      qtyButton(item, -1),
      h(
        'span',
        { class: 'qty-display' },
        h('span', { class: 'qty-value', text: String(item.quantity) }),
        h('span', { class: 'ml-0.5 text-sm font-medium text-slate-500', text: '개' }),
      ),
      qtyButton(item, 1),
      qtyButton(item, 5),
    ),
  );
}

function qtyButton(item, delta) {
  const label = delta > 0 ? `+${delta}` : String(delta);
  return h('button', {
    type: 'button',
    class: 'qty-btn flex-1',
    dataset: { action: 'adjust', delta: String(delta) },
    disabled: !canAdjust(item.quantity, delta),
    'aria-label': `${item.productName} 수량 ${Math.abs(delta)}개 ${delta > 0 ? '더하기' : '빼기'}`,
    text: label,
  });
}

function canAdjust(quantity, delta) {
  const next = quantity + delta;
  return next >= QUANTITY_MIN && next <= QUANTITY_MAX;
}

function renderSummary(groups = groupInventory()) {
  const chips = SECTIONS.filter((s) => groups[s.key].length > 0).map((s) =>
    h(
      'button',
      {
        type: 'button',
        class: `summary-chip ${s.chip}`,
        dataset: { target: s.id },
        'aria-label': `${s.title} ${groups[s.key].length}건으로 이동`,
      },
      `${s.chipLabel} ${groups[s.key].length}`,
    ),
  );
  el.summary.replaceChildren(...chips);
}

function updateCard(item) {
  const card = el.list.querySelector(`li[data-id="${CSS.escape(item.id)}"]`);
  if (!card) return renderInventory();
  card.querySelector('.qty-value').textContent = String(item.quantity);
  card.querySelectorAll('button[data-action="adjust"]').forEach((b) => {
    b.disabled = !canAdjust(item.quantity, Number(b.dataset.delta));
  });
}

function flashCard(id) {
  const card = el.list.querySelector(`li[data-id="${CSS.escape(id)}"]`);
  if (!card) return;
  card.classList.remove('card-flash');
  void card.offsetWidth;
  card.classList.add('card-flash');
}

async function onListClick(e) {
  const btn = e.target.closest('button[data-action]');
  if (!btn) return;
  const card = btn.closest('li[data-id]');
  const id = card?.dataset.id;
  if (!id || state.pending.has(id)) return;

  state.pending.add(id);
  try {
    if (btn.dataset.action === 'adjust') {
      const updated = await repo.adjustQuantity(id, Number(btn.dataset.delta));
      const idx = state.inventory.findIndex((it) => it.id === id);
      if (idx >= 0) state.inventory[idx] = updated;
      updateCard(updated);
    } else if (btn.dataset.action === 'remove') {
      const removed = await repo.removeInventory(id);
      state.inventory = state.inventory.filter((it) => it.id !== id);
      renderInventory();
      toast(`${removed.productName} ${removed.quantity}개 폐기/완료 처리`, {
        action: '되돌리기',
        onAction: () => undoRemove(removed),
      });
    }
  } catch (err) {
    handleError(err);
    await refreshInventory().catch(() => {});
  } finally {
    state.pending.delete(id);
  }
}

async function undoRemove(removed) {
  try {
    const restored = await repo.restoreInventory(removed);
    await refreshInventory();
    flashCard(restored.id);
    toast(`${restored.productName} 되돌렸습니다`, { type: 'success' });
  } catch (err) {
    handleError(err);
  }
}

function onSummaryClick(e) {
  const chip = e.target.closest('button[data-target]');
  if (!chip) return;
  document.getElementById(chip.dataset.target)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

/* ------------------------------------------------------------------ */
/* 등록 폼: 바코드                                                        */
/* ------------------------------------------------------------------ */

function setNameHint(text, tone = 'muted') {
  el.nameHint.textContent = text;
  el.nameHint.dataset.tone = tone;
}

async function handleBarcode(rawCode) {
  const code = String(rawCode ?? '').replace(/\s+/g, '');
  if (!code) return;
  el.barcode.value = code;
  state.lookedUpBarcode = code;
  try {
    const product = await repo.getProductByBarcode(code);
    if (el.barcode.value !== code) return; // 그 사이 다른 값으로 바뀜
    hideSuggestions();
    if (product) {
      state.knownProduct = product;
      state.nameAutoFilled = true;
      el.name.value = product.name;
      setNameHint('등록된 상품입니다. 유통기한만 입력하세요.', 'ok');
      focusField(el.expiry);
    } else {
      if (state.nameAutoFilled) el.name.value = '';
      state.knownProduct = null;
      state.nameAutoFilled = false;
      // 손으로 친 번호가 체크숫자와 안 맞으면 오타일 가능성이 크다 (스캔 결과는 이미 검증됨)
      if (/^(\d{8}|\d{12}|\d{13})$/.test(code) && !isValidRetailBarcode(code)) {
        setNameHint('바코드 번호가 올바르지 않을 수 있습니다 (체크숫자 불일치). 번호를 다시 확인해 주세요.', 'warn');
        focusField(el.barcode);
        return;
      }
      setNameHint('처음 보는 바코드입니다. 상품명을 한 번만 입력하면 다음부터 자동으로 채워집니다.', 'new');
      focusField(el.name.value.trim() ? el.expiry : el.name);
    }
  } catch (err) {
    handleError(err);
  }
}

function onBarcodeInput() {
  state.lookedUpBarcode = null;
  if (el.barcode.value.trim() === '') {
    if (state.nameAutoFilled) el.name.value = '';
    state.knownProduct = null;
    state.nameAutoFilled = false;
    setNameHint('');
  }
}

function onBarcodeKeydown(e) {
  if (e.key === 'Enter') {
    e.preventDefault();
    if (el.barcode.value.trim()) handleBarcode(el.barcode.value);
    else focusField(el.name);
  }
}

/* ------------------------------------------------------------------ */
/* 등록 폼: 카메라 스캔                                                   */
/* ------------------------------------------------------------------ */

function setScannerMessage(text, isError = false) {
  el.scannerMsg.textContent = text;
  el.scannerMsg.dataset.tone = isError ? 'error' : 'muted';
}

async function openScanner() {
  el.scannerPanel.hidden = false;
  el.btnScan.disabled = true;
  setScannerMessage('카메라를 켜는 중…');
  try {
    await startScanner('scanner-view', (code) => {
      closeScannerPanel();
      handleBarcode(code);
    });
    if (!el.scannerPanel.hidden) {
      setScannerMessage(`바코드를 네모 칸 안에 맞춰 주세요. (인식 엔진: ${getScannerEngineInfo().expected})`);
    }
  } catch (err) {
    setScannerMessage(`${err.message ?? '카메라를 시작하지 못했습니다.'} (사진으로 스캔하거나 바코드 숫자를 직접 입력할 수 있습니다)`, true);
  } finally {
    el.btnScan.disabled = false;
  }
}

function closeScannerPanel() {
  el.scannerPanel.hidden = true;
  el.btnScan.disabled = false;
}

async function closeScanner() {
  closeScannerPanel();
  await stopScanner();
}

async function onScanFile() {
  const file = el.scanFile.files?.[0];
  el.scanFile.value = '';
  if (!file) return;
  setScannerMessage('사진에서 바코드를 찾는 중…');
  await stopScanner();
  try {
    const code = await scanImageFile(file, 'scan-file-work');
    closeScannerPanel();
    await handleBarcode(code);
  } catch (err) {
    setScannerMessage(err.message ?? '사진에서 바코드를 찾지 못했습니다.', true);
  }
}

/* ------------------------------------------------------------------ */
/* 등록 폼: 상품명 자동완성                                                */
/* ------------------------------------------------------------------ */

async function onNameInput() {
  state.nameAutoFilled = false;
  const q = el.name.value;
  if (state.knownProduct && q.trim() !== state.knownProduct.name) {
    setNameHint(
      el.barcode.value.trim()
        ? '상품명을 바꾸면 이 바코드의 상품명도 함께 수정됩니다.'
        : '',
      'muted',
    );
    if (!el.barcode.value.trim()) state.knownProduct = null;
  }
  const seq = ++state.searchSeq;
  if (!q.trim()) {
    hideSuggestions();
    return;
  }
  try {
    const results = await repo.searchProducts(q, { limit: 8 });
    if (seq !== state.searchSeq) return; // 더 최근 입력이 있음
    renderSuggestions(results, q);
  } catch (err) {
    handleError(err);
  }
}

function renderSuggestions(results, query) {
  state.suggestions = results;
  state.activeSuggestion = -1;
  if (results.length === 0) {
    hideSuggestions();
    return;
  }
  const items = results.map((p, i) =>
    h(
      'li',
      {
        id: `sugg-${i}`,
        role: 'option',
        class: 'suggestion',
        dataset: { index: String(i) },
        'aria-selected': 'false',
      },
      h(
        'span',
        { class: 'block truncate' },
        splitHighlight(p.name, query).map((part) =>
          part.hit ? h('mark', { class: 'sugg-hit', text: part.text }) : part.text,
        ),
      ),
      p.barcode ? h('span', { class: 'block text-xs text-slate-400 tabular-nums', text: p.barcode }) : null,
    ),
  );
  el.suggestions.replaceChildren(...items);
  el.suggestions.hidden = false;
  el.name.setAttribute('aria-expanded', 'true');
}

function hideSuggestions() {
  state.searchSeq += 1;
  el.suggestions.hidden = true;
  el.suggestions.replaceChildren();
  el.name.setAttribute('aria-expanded', 'false');
  el.name.removeAttribute('aria-activedescendant');
  state.activeSuggestion = -1;
}

function setActiveSuggestion(i) {
  const items = [...el.suggestions.children];
  if (items.length === 0) return;
  state.activeSuggestion = (i + items.length) % items.length;
  items.forEach((li, idx) => li.setAttribute('aria-selected', String(idx === state.activeSuggestion)));
  el.name.setAttribute('aria-activedescendant', items[state.activeSuggestion].id);
  items[state.activeSuggestion].scrollIntoView({ block: 'nearest' });
}

function chooseSuggestion(index) {
  const p = state.suggestions[index];
  if (!p) return;
  el.name.value = p.name;
  state.knownProduct = p;
  state.nameAutoFilled = true;
  // 이미 스캔한 바코드가 있으면 그 바코드를 우선한다 (상품 사전에 새 바코드로 학습)
  if (!el.barcode.value.trim() && p.barcode) el.barcode.value = p.barcode;
  setNameHint('등록된 상품입니다. 유통기한만 입력하세요.', 'ok');
  hideSuggestions();
  focusField(el.expiry);
}

function onNameKeydown(e) {
  const open = !el.suggestions.hidden;
  if (e.key === 'ArrowDown' && open) {
    e.preventDefault();
    setActiveSuggestion(state.activeSuggestion + 1);
  } else if (e.key === 'ArrowUp' && open) {
    e.preventDefault();
    setActiveSuggestion(state.activeSuggestion - 1);
  } else if (e.key === 'Escape' && open) {
    hideSuggestions();
  } else if (e.key === 'Enter' && !e.isComposing) {
    e.preventDefault();
    if (open && state.activeSuggestion >= 0) chooseSuggestion(state.activeSuggestion);
    else {
      hideSuggestions();
      focusField(el.expiry);
    }
  }
}

/* ------------------------------------------------------------------ */
/* 등록 폼: 유통기한                                                      */
/* ------------------------------------------------------------------ */

const ISO_FULL = /^\d{4}-\d{2}-\d{2}$/;

/** 현재 입력값을 "YYYY-MM-DD"로 (아직 완성 안 됐거나 틀리면 null) */
function currentExpiry() {
  const v = el.expiry.value.trim();
  if (ISO_FULL.test(v)) return D.isValidISODate(v) ? v : null;
  return D.parseCompactDate(v);
}

function onExpiryInput() {
  const raw = el.expiry.value;
  if (!ISO_FULL.test(raw)) {
    let digits = raw.replace(/\D/g, '');
    // "2026-12-05"에서 지우기 시작하면 다시 6자리 입력 상태로 되돌린다
    if (raw.includes('-') && digits.length >= 7 && digits.startsWith('20')) digits = digits.slice(2);
    digits = digits.slice(0, 8);
    const iso = digits.length === 6 || digits.length === 8 ? D.parseCompactDate(digits) : null;
    el.expiry.value = iso ?? digits;
  }
  updateExpiryHint();
}

function updateExpiryHint() {
  const iso = currentExpiry();
  const digits = el.expiry.value.replace(/\D/g, '');
  let text = '';
  let tone = 'muted';
  if (iso) {
    const days = D.daysUntil(iso, state.today);
    if (days < 0) {
      text = `${iso} · 이미 지난 날짜입니다 (${badgeText(days)}). 맞으면 그대로 등록하세요.`;
      tone = 'warn';
    } else {
      text = `${iso} · ${D.ddayLabel(days)}`;
      tone = 'ok';
    }
  } else if (digits.length === 6 || digits.length === 8) {
    text = '없는 날짜입니다. 다시 확인해 주세요.';
    tone = 'error';
  } else if (digits.length > 0) {
    text = `${6 - Math.min(digits.length, 6)}자리 더 입력하세요 (YYMMDD)`;
  }
  el.expiryHint.textContent = text;
  el.expiryHint.dataset.tone = tone;

  // 퀵 버튼과 같은 날짜면 버튼 강조
  el.quickDates.querySelectorAll('button').forEach((b) => {
    b.classList.toggle('chip-active', Boolean(iso) && quickDateValue(b) === iso);
  });
}

function quickDateValue(btn) {
  if (btn.dataset.days) return D.addDays(state.today, Number(btn.dataset.days));
  if (btn.dataset.months) return D.addMonths(state.today, Number(btn.dataset.months));
  return null;
}

function onQuickDate(e) {
  const btn = e.target.closest('button');
  if (!btn) return;
  el.expiry.value = quickDateValue(btn);
  updateExpiryHint();
}

/* ------------------------------------------------------------------ */
/* 등록 폼: 수량 · 등록 · 초기화                                           */
/* ------------------------------------------------------------------ */

function renderQuantity() {
  el.qty.textContent = String(state.quantity);
  el.qtyControls.querySelectorAll('button[data-qty]').forEach((b) => {
    b.disabled = !canAdjust(state.quantity, Number(b.dataset.qty));
  });
}

function onQtyClick(e) {
  const btn = e.target.closest('button[data-qty]');
  if (!btn) return;
  const next = state.quantity + Number(btn.dataset.qty);
  if (next >= QUANTITY_MIN && next <= QUANTITY_MAX) {
    state.quantity = next;
    renderQuantity();
  }
}

function resetForm() {
  el.barcode.value = '';
  state.lookedUpBarcode = null;
  el.name.value = '';
  el.expiry.value = '';
  state.quantity = 1;
  state.knownProduct = null;
  state.nameAutoFilled = false;
  setNameHint('');
  hideSuggestions();
  updateExpiryHint();
  renderQuantity();
}

async function onSubmit(e) {
  e.preventDefault();
  if (state.submitting) return;
  hideSuggestions();

  const name = el.name.value.trim();
  const expiryDate = currentExpiry();
  if (!name) {
    setNameHint('상품명을 입력해 주세요.', 'error');
    focusField(el.name);
    return;
  }
  if (!expiryDate) {
    el.expiryHint.textContent = '유통기한을 입력해 주세요. (숫자 6자리 또는 아래 버튼)';
    el.expiryHint.dataset.tone = 'error';
    focusField(el.expiry);
    return;
  }

  state.submitting = true;
  el.btnSubmit.disabled = true;
  try {
    const quantity = state.quantity;
    const { item, merged } = await repo.registerStock({
      barcode: el.barcode.value,
      name,
      expiryDate,
      quantity,
    });
    const label = badgeText(D.daysUntil(item.expiryDate, state.today));
    toast(
      merged
        ? `${item.productName} ${quantity}개 추가 → 총 ${item.quantity}개 (${label})`
        : `${item.productName} ${quantity}개 등록 (${label})`,
      { type: 'success' },
    );
    resetForm();
    document.activeElement?.blur?.(); // 키패드 닫기
    await refreshInventory();
    flashCard(item.id);
  } catch (err) {
    handleError(err);
  } finally {
    state.submitting = false;
    el.btnSubmit.disabled = false;
  }
}

/* ------------------------------------------------------------------ */
/* 설정: 백업 · 복원                                                      */
/* ------------------------------------------------------------------ */

async function openSettings() {
  try {
    const [products, inventory] = await Promise.all([repo.listProducts(), repo.listInventory()]);
    el.statProducts.textContent = String(products.length);
    el.statItems.textContent = String(inventory.length);
    el.statQty.textContent = String(inventory.reduce((sum, it) => sum + it.quantity, 0));
  } catch (err) {
    handleError(err);
  }
  const engine = getScannerEngineInfo();
  el.appInfo.textContent =
    `버전 ${APP_VERSION} · ${platform.isAndroid ? 'Android' : platform.isIOS ? 'iOS' : '기타'}` +
    `${platform.isStandalone ? ' · 앱 모드' : ''} · 인식 엔진: ${engine.lastUsed ?? engine.expected}`;
  if (!el.settings.open) el.settings.showModal();
}

async function onExport() {
  try {
    const data = await repo.exportAll();
    const filename = `mart-backup-${D.todayISO()}.json`;
    await saveTextFile(filename, JSON.stringify(data, null, 2));
    toast(`백업 파일을 저장했습니다 (${filename})`, { type: 'success' });
  } catch (err) {
    handleError(err, '백업 파일을 만들지 못했습니다.');
  }
}

async function onImportFile() {
  const file = el.importFile.files?.[0];
  el.importFile.value = '';
  if (!file) return;
  try {
    const text = await readTextFile(file);
    let parsed;
    try {
      parsed = JSON.parse(text);
    } catch {
      toast('JSON 파일을 읽을 수 없습니다.', { type: 'error' });
      return;
    }
    const nP = Array.isArray(parsed?.products) ? parsed.products.length : 0;
    const nI = Array.isArray(parsed?.inventory) ? parsed.inventory.length : 0;
    const when = typeof parsed?.exportedAt === 'string' ? parsed.exportedAt.slice(0, 10) : '날짜 미상';
    const ok = window.confirm(
      `백업 파일(${when})의 상품 ${nP}개, 재고 ${nI}건으로 현재 데이터를 바꿉니다.\n` +
        `현재 데이터: 상품 ${el.statProducts.textContent}개, 재고 ${el.statItems.textContent}건\n\n계속할까요?`,
    );
    if (!ok) return;
    const result = await repo.importAll(parsed);
    await refreshInventory();
    await openSettings();
    toast(`복원 완료: 상품 ${result.products}개, 재고 ${result.inventory}건`, { type: 'success' });
  } catch (err) {
    handleError(err, '백업 파일을 불러오지 못했습니다.');
  }
}

/* ------------------------------------------------------------------ */
/* 날짜 변경 감지 · 빠른 스캔 버튼                                          */
/* ------------------------------------------------------------------ */

function checkDateRollover() {
  const t = D.todayISO();
  if (t === state.today) return;
  state.today = t;
  renderInventory();
  updateExpiryHint();
}

function setupFab() {
  if (!('IntersectionObserver' in window)) return;
  const io = new IntersectionObserver(([entry]) => {
    el.fab.hidden = entry.isIntersecting;
  });
  io.observe(el.register);
  el.fab.addEventListener('click', () => {
    window.scrollTo({ top: 0, behavior: 'smooth' });
    openScanner();
  });
}

/* ------------------------------------------------------------------ */
/* 시작                                                                 */
/* ------------------------------------------------------------------ */

function bindEvents() {
  el.form.addEventListener('submit', onSubmit);
  el.btnScan.addEventListener('click', openScanner);
  el.btnScanClose.addEventListener('click', closeScanner);
  el.scanFile.addEventListener('change', onScanFile);

  el.barcode.addEventListener('input', onBarcodeInput);
  el.barcode.addEventListener('keydown', onBarcodeKeydown);
  // 숫자를 직접 치고 다른 칸으로 넘어간 경우에도 조회 (Enter로 이미 조회했으면 생략)
  el.barcode.addEventListener('change', () => {
    const v = el.barcode.value.replace(/\s+/g, '');
    if (v && v !== state.lookedUpBarcode) handleBarcode(v);
  });

  el.name.addEventListener('input', onNameInput);
  el.name.addEventListener('keydown', onNameKeydown);
  // 입력칸을 벗어나면 드롭다운 닫기. 그 사이 다시 입력칸으로 돌아왔으면 닫지 않는다.
  el.name.addEventListener('blur', () =>
    setTimeout(() => {
      if (document.activeElement !== el.name) hideSuggestions();
    }, 150),
  );
  // 터치/클릭 시 입력칸 포커스를 잃지 않게 해서 바로 선택되도록
  el.suggestions.addEventListener('pointerdown', (e) => e.preventDefault());
  el.suggestions.addEventListener('click', (e) => {
    const li = e.target.closest('li[data-index]');
    if (li) chooseSuggestion(Number(li.dataset.index));
  });

  el.expiry.addEventListener('input', onExpiryInput);
  el.quickDates.addEventListener('click', onQuickDate);
  el.qtyControls.addEventListener('click', onQtyClick);
  el.btnReset.addEventListener('click', () => {
    resetForm();
    focusField(el.barcode);
  });

  el.list.addEventListener('click', onListClick);
  el.summary.addEventListener('click', onSummaryClick);

  el.toastAction.addEventListener('click', () => {
    const fn = toastActionHandler;
    hideToast();
    fn?.();
  });

  el.btnSettings.addEventListener('click', openSettings);
  el.btnExport.addEventListener('click', onExport);
  el.importFile.addEventListener('change', onImportFile);
  // 바깥(어두운 배경) 탭하면 설정 닫기
  el.settings.addEventListener('click', (e) => {
    if (e.target === el.settings) el.settings.close();
  });

  onAppVisible(checkDateRollover);
  onAppHidden(() => {
    if (isScanning()) closeScanner();
  });
  setInterval(checkDateRollover, 60 * 1000);
}

async function init() {
  bindEvents();
  setupFab();
  renderQuantity();
  updateExpiryHint();
  try {
    await refreshInventory();
  } catch (err) {
    handleError(err);
  }
  requestPersistentStorage();
  registerServiceWorker('sw.js', {
    onUpdated: () =>
      toast('새 버전이 준비되었습니다.', {
        action: '새로고침',
        onAction: () => window.location.reload(),
        duration: 10000,
      }),
  });
  // 첫 스캔 대기 시간을 줄이기 위해 여유 있을 때 스캐너 라이브러리를 미리 불러둔다
  const idle = window.requestIdleCallback ?? ((fn) => setTimeout(fn, 1500));
  idle(() => preloadScanner());
  document.documentElement.dataset.ready = 'true';
}

init();
