// ① 재고 등록 탭 (메인 홈): 빠른 등록 폼 + 상태 요약 현황판
//
// 흐름: 상품명(초성·연관검색어) → 유통기한(다이얼·누적 버튼) → 수량 → 등록
// 데이터는 ctx.repo(StorageRepo)로만 다룬다.

import { QUANTITY_MIN, QUANTITY_MAX, nameKey } from '../storage.js';
import { splitHighlight } from '../koreanSearch.js';
import * as D from '../dateUtil.js';
import { focusField } from '../platform.js';
import { $, h, toast, handleError, canAdjust } from '../ui/dom.js';
import { SECTIONS, groupProducts, badgeText } from '../ui/status.js';
import { createExpiryPicker } from '../ui/expiryPicker.js';

/**
 * @param {object} ctx  app.js가 넘겨주는 공용 도구
 *   ctx.repo, ctx.getToday(), ctx.getInventory(), ctx.refreshAll(), ctx.showTab(name, opts), ctx.onRegistered()
 */
export function createRegisterView(ctx) {
  const { repo } = ctx;
  const el = {
    form: $('register-form'),
    name: $('name'),
    nameHint: $('name-hint'),
    suggestions: $('suggestions'),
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
    suggestions: [],
    activeSuggestion: -1,
    searchSeq: 0,
    submitting: false,
  };

  const expiry = createExpiryPicker({
    input: el.expiry,
    hint: $('expiry-hint'),
    dialRoot: $('date-dial'),
    quickRoot: $('quick-dates'),
    getToday: ctx.getToday,
    mode: 'register',
  });

  /* ---------------- 상품명 ---------------- */

  function setNameHint(text, tone = 'muted') {
    el.nameHint.textContent = text;
    el.nameHint.dataset.tone = tone;
  }

  /** 상품이 정해진 뒤: 키패드를 닫고 유통기한(다이얼·버튼)이 보이게 */
  function showExpiryStep() {
    focusField(el.expiry, { keyboard: false });
  }

  async function onNameInput() {
    const q = el.name.value;
    const seq = ++state.searchSeq;
    if (!q.trim()) {
      hideSuggestions();
      setNameHint('');
      return;
    }
    try {
      const results = await repo.searchProducts(q, { limit: 8 });
      if (seq !== state.searchSeq) return; // 더 최근 입력이 있음
      // 이미 있는 제품인지 알려 준다 (오타로 비슷한 새 제품이 생기는 것 방지)
      if (results.some((p) => nameKey(p.name) === nameKey(q))) {
        setNameHint('등록된 상품입니다. 유통기한만 맞추세요.', 'ok');
      } else {
        setNameHint('새 상품입니다. 등록하면 제품 목록에 추가됩니다.', 'new');
      }
      renderSuggestions(results, q);
    } catch (err) {
      handleError(err);
    }
  }

  function renderSuggestions(results, query) {
    state.suggestions = results;
    state.activeSuggestion = -1;
    // 입력과 똑같은 이름 하나뿐이면 굳이 띄우지 않는다
    if (results.length === 0 || (results.length === 1 && nameKey(results[0].name) === nameKey(query))) {
      hideSuggestions(false);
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
      ),
    );
    el.suggestions.replaceChildren(...items);
    el.suggestions.hidden = false;
    el.name.setAttribute('aria-expanded', 'true');
  }

  /** @param {boolean} [cancelSearch] 진행 중인 검색 결과도 버릴지 */
  function hideSuggestions(cancelSearch = true) {
    if (cancelSearch) state.searchSeq += 1;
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
    el.name.value = '';
    expiry.reset(); // 기본값: 오늘
    state.quantity = 1;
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
      const { item, merged } = await repo.registerStock({ name, expiryDate: check.value, quantity });
      const label = badgeText(D.daysUntil(item.expiryDate, ctx.getToday()));
      toast(
        merged
          ? `${item.productName} ${quantity}개 추가 → 같은 유통기한 총 ${item.quantity}개 (${label})`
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

  /* ---------------- 요약 현황판 (상품 수) ---------------- */

  function render() {
    const groups = groupProducts(ctx.getInventory(), ctx.getToday());
    let total = 0;
    el.summaryCards.replaceChildren(
      ...SECTIONS.map((sec) => {
        const count = groups[sec.key].length;
        total += count;
        return h(
          'button',
          {
            type: 'button',
            class: `summary-card ${sec.summary}${count === 0 ? ' is-empty' : ''}`,
            dataset: { section: sec.key },
            'aria-label': `${sec.label} ${count}건, 재고 현황에서 보기`,
          },
          h(
            'span',
            { class: 'flex items-center gap-1.5 text-sm font-bold' },
            h('span', { class: `h-2.5 w-2.5 rounded-full ${sec.dot}`, 'aria-hidden': 'true' }),
            sec.label,
          ),
          h(
            'span',
            { class: `mt-1 block text-3xl font-extrabold tabular-nums ${sec.count}` },
            String(count),
            h('span', { class: 'ml-0.5 text-base font-bold', text: '건' }),
          ),
        );
      }),
    );
    el.summaryTotal.textContent = `전체 ${total}개 상품`;
  }

  /* ---------------- 이벤트 ---------------- */

  el.form.addEventListener('submit', onSubmit);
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
      return Boolean(el.name.value.trim() || expiry.isTouched() || state.quantity !== 1 || state.submitting);
    },
    onDateRollover() {
      expiry.onDateRollover();
      render();
    },
  };
}
