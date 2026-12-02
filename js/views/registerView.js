// ① 재고 등록 탭 (메인 홈): 빠른 등록 폼 + 상태 요약 현황판
//
// 데이터는 ctx.repo(StorageRepo)로만 다룬다.

import { QUANTITY_MIN, QUANTITY_MAX } from '../storage.js';
import { splitHighlight } from '../koreanSearch.js';
import {
  startScanner,
  stopScanner,
  scanImageFile,
  isScanning,
  isValidRetailBarcode,
  getScannerEngineInfo,
} from '../scanner.js';
import * as D from '../dateUtil.js';
import { focusField } from '../platform.js';
import { $, h, toast, handleError, canAdjust } from '../ui/dom.js';
import { SECTIONS, groupByStatus, badgeText } from '../ui/status.js';
import { createExpiryPicker } from '../ui/expiryPicker.js';

/**
 * @param {object} ctx  app.js가 넘겨주는 공용 도구
 *   ctx.repo, ctx.getToday(), ctx.getInventory(), ctx.refreshAll(), ctx.showTab(name, opts), ctx.onScannerToggle()
 */
export function createRegisterView(ctx) {
  const { repo } = ctx;
  const el = {
    form: $('register-form'),
    name: $('name'),
    nameHint: $('name-hint'),
    suggestions: $('suggestions'),
    barcode: $('barcode'),
    btnScan: $('btn-scan'),
    scannerPanel: $('scanner-panel'),
    scannerMsg: $('scanner-msg'),
    btnScanClose: $('btn-scan-close'),
    scanFile: $('scan-file'),
    expiry: $('expiry'),
    qty: $('qty'),
    qtyControls: $('qty-controls'),
    btnReset: $('btn-reset'),
    btnSubmit: $('btn-submit'),
    summaryCards: $('summary-cards'),
    summaryTotal: $('summary-total'),
  };

  const state = {
    quantity: 1,
    knownProduct: null, // 바코드로 찾았거나 자동완성에서 고른 상품
    nameAutoFilled: false,
    suggestions: [],
    activeSuggestion: -1,
    searchSeq: 0,
    submitting: false,
    lookedUpBarcode: null, // 같은 바코드 중복 조회 방지
  };

  const expiry = createExpiryPicker({
    input: el.expiry,
    hint: $('expiry-hint'),
    dialRoot: $('date-dial'),
    quickRoot: $('quick-dates'),
    getToday: ctx.getToday,
    mode: 'register',
  });

  /* ---------------- 상품명 안내 ---------------- */

  function setNameHint(text, tone = 'muted') {
    el.nameHint.textContent = text;
    el.nameHint.dataset.tone = tone;
  }

  /** 상품이 정해진 뒤: 키패드를 닫고 유통기한(다이얼·버튼)이 보이게 */
  function showExpiryStep() {
    focusField(el.expiry, { keyboard: false });
  }

  /* ---------------- 바코드 ---------------- */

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
        setNameHint('등록된 상품입니다. 유통기한만 맞추세요.', 'ok');
        showExpiryStep();
        return;
      }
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
      if (el.name.value.trim()) showExpiryStep();
      else focusField(el.name);
    } catch (err) {
      handleError(err);
    }
  }

  function onBarcodeInput() {
    state.lookedUpBarcode = null;
    const v = el.barcode.value.replace(/\s+/g, '');
    if (v === '') {
      if (state.nameAutoFilled) el.name.value = '';
      state.knownProduct = null;
      state.nameAutoFilled = false;
      setNameHint('');
      return;
    }
    // 13자리(국내 상품 EAN-13)를 다 치면 Enter 없이 바로 조회.
    // 8·12자리는 13자리를 치는 도중일 수 있어 Enter나 칸 벗어날 때 조회한다.
    if (/^\d{13}$/.test(v)) handleBarcode(v);
  }

  function onBarcodeKeydown(e) {
    if (e.key !== 'Enter') return;
    e.preventDefault();
    const v = el.barcode.value.replace(/\s+/g, '');
    if (v && v !== state.lookedUpBarcode) handleBarcode(v);
    else if (!el.name.value.trim()) focusField(el.name);
    else showExpiryStep();
  }

  /* ---------------- 카메라 (보조) ---------------- */

  function setScannerMessage(text, isError = false) {
    el.scannerMsg.textContent = text;
    el.scannerMsg.dataset.tone = isError ? 'error' : 'muted';
  }

  async function openScanner() {
    el.scannerPanel.hidden = false;
    el.btnScan.disabled = true;
    ctx.onScannerToggle();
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
      setScannerMessage(
        `${err.message ?? '카메라를 시작하지 못했습니다.'} (사진으로 스캔하거나 바코드 숫자를 직접 입력할 수 있습니다)`,
        true,
      );
    } finally {
      el.btnScan.disabled = false;
    }
  }

  function closeScannerPanel() {
    if (el.scannerPanel.hidden) return;
    el.scannerPanel.hidden = true;
    el.btnScan.disabled = false;
    ctx.onScannerToggle();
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

  /* ---------------- 상품명 자동완성 ---------------- */

  async function onNameInput() {
    state.nameAutoFilled = false;
    const q = el.name.value;
    if (state.knownProduct && q.trim() !== state.knownProduct.name) {
      setNameHint(el.barcode.value.trim() ? '상품명을 바꾸면 이 바코드의 상품명도 함께 수정됩니다.' : '', 'muted');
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
        { id: `sugg-${i}`, role: 'option', class: 'suggestion', dataset: { index: String(i) }, 'aria-selected': 'false' },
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
    setNameHint('등록된 상품입니다. 유통기한만 맞추세요.', 'ok');
    hideSuggestions();
    showExpiryStep();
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
        showExpiryStep();
      }
    }
  }

  /* ---------------- 수량 · 등록 · 초기화 ---------------- */

  function renderQuantity() {
    el.qty.textContent = String(state.quantity);
    el.qtyControls.querySelectorAll('button[data-qty]').forEach((b) => {
      b.disabled = !canAdjust(state.quantity, Number(b.dataset.qty), QUANTITY_MIN, QUANTITY_MAX);
    });
  }

  function onQtyClick(e) {
    const btn = e.target.closest('button[data-qty]');
    if (!btn) return;
    const delta = Number(btn.dataset.qty);
    if (canAdjust(state.quantity, delta, QUANTITY_MIN, QUANTITY_MAX)) {
      state.quantity += delta;
      renderQuantity();
    }
  }

  function resetForm() {
    el.barcode.value = '';
    state.lookedUpBarcode = null;
    el.name.value = '';
    expiry.reset(); // 기본값: 오늘
    state.quantity = 1;
    state.knownProduct = null;
    state.nameAutoFilled = false;
    setNameHint('');
    hideSuggestions();
    renderQuantity();
  }

  async function onSubmit(e) {
    e.preventDefault();
    if (state.submitting) return;
    hideSuggestions();

    const name = el.name.value.trim();
    if (!name) {
      setNameHint('상품명을 입력해 주세요.', 'error');
      focusField(el.name);
      return;
    }
    const check = expiry.validate();
    if (!check.ok) {
      expiry.showError(check.message);
      focusField(el.expiry, { keyboard: false });
      toast(check.message, { type: 'error' });
      return;
    }

    state.submitting = true;
    el.btnSubmit.disabled = true;
    try {
      const quantity = state.quantity;
      const { item, merged } = await repo.registerStock({
        barcode: el.barcode.value,
        name,
        expiryDate: check.value,
        quantity,
      });
      const label = badgeText(D.daysUntil(item.expiryDate, ctx.getToday()));
      toast(
        merged
          ? `${item.productName} ${quantity}개 추가 → 총 ${item.quantity}개 (${label})`
          : `${item.productName} ${quantity}개 등록 (${label})`,
        { type: 'success' },
      );
      resetForm();
      document.activeElement?.blur?.(); // 키패드 닫기
      await ctx.refreshAll();
      ctx.onRegistered?.();
    } catch (err) {
      handleError(err);
    } finally {
      state.submitting = false;
      el.btnSubmit.disabled = false;
    }
  }

  /* ---------------- 요약 현황판 ---------------- */

  function render() {
    const inventory = ctx.getInventory();
    const groups = groupByStatus(inventory, ctx.getToday());
    el.summaryCards.replaceChildren(
      ...SECTIONS.map((sec) => {
        const rows = groups[sec.key];
        const qty = rows.reduce((sum, r) => sum + r.item.quantity, 0);
        return h(
          'button',
          {
            type: 'button',
            class: `summary-card ${sec.summary}${rows.length === 0 ? ' is-empty' : ''}`,
            dataset: { section: sec.key },
            'aria-label': `${sec.label} ${rows.length}건, 재고 현황에서 보기`,
          },
          h('span', { class: 'flex items-center gap-1.5 text-sm font-bold' },
            h('span', { class: `h-2.5 w-2.5 rounded-full ${sec.dot}`, 'aria-hidden': 'true' }),
            sec.label,
          ),
          h('span', { class: `mt-1 block text-3xl font-extrabold tabular-nums ${sec.count}` },
            String(rows.length),
            h('span', { class: 'ml-0.5 text-base font-bold', text: '건' }),
          ),
          h('span', { class: 'block text-xs opacity-80', text: rows.length ? `총 ${qty}개` : '없음' }),
        );
      }),
    );
    el.summaryTotal.textContent = `전체 ${inventory.length}건`;
  }

  /* ---------------- 이벤트 ---------------- */

  el.form.addEventListener('submit', onSubmit);
  el.btnScan.addEventListener('click', openScanner);
  el.btnScanClose.addEventListener('click', closeScanner);
  el.scanFile.addEventListener('change', onScanFile);

  el.barcode.addEventListener('input', onBarcodeInput);
  el.barcode.addEventListener('keydown', onBarcodeKeydown);
  // 숫자를 직접 치고 다른 칸으로 넘어간 경우에도 조회 (이미 조회했으면 생략)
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

  el.qtyControls.addEventListener('click', onQtyClick);
  el.btnReset.addEventListener('click', () => {
    resetForm();
    focusField(el.name);
    ctx.onRegistered?.();
  });

  el.summaryCards.addEventListener('click', (e) => {
    const card = e.target.closest('button[data-section]');
    if (card) ctx.showTab('inventory', { section: card.dataset.section });
  });

  resetForm();

  return {
    render,
    /** 등록 폼에 입력 중인 내용이 있는지 (자동 업데이트 보류 판단) */
    isBusy() {
      return Boolean(
        el.name.value.trim() ||
          el.barcode.value.trim() ||
          expiry.isTouched() ||
          state.quantity !== 1 ||
          state.submitting ||
          isScanning() ||
          !el.scannerPanel.hidden,
      );
    },
    isScannerOpen: () => !el.scannerPanel.hidden,
    closeScanner,
    onDateRollover() {
      expiry.onDateRollover();
      render();
    },
  };
}
