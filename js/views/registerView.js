// ① 재고 등록 탭 (메인 홈): 빠른 등록 폼 + 상태 요약 현황판
//
// 흐름: 상품명(초성·연관검색어) → 유통기한(다이얼·누적 버튼) → 수량 → 등록
// 등록이 되면 유통기한~수량 영역을 덮는 '등록 완료' 팝업을 1초 띄운다 (상품명 칸은 가리지 않음).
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
    done: $('register-done'),
    doneName: $('register-done-name'),
    doneDetail: $('register-done-detail'),
    doneMerged: $('register-done-merged'),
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

  /* ---------------- 등록 완료 팝업 ---------------- */
  // 유통기한~수량 영역(#register-lower)을 덮는 큰 팝업. 1초 또렷하게 보인 뒤 0.2초 흐려지며 사라진다.
  // 다음 상품을 바로 입력할 수 있게, 상품명 칸·팝업·등록 카드 안 다른 곳을 누르면 타이머를 취소하고 바로 닫는다.

  const DONE_SHOW_MS = 1000;
  const DONE_FADE_MS = 200;
  const done = { seq: 0, showTimer: 0, fadeTimer: 0, releaseTimer: 0 };

  function clearDoneTimers() {
    clearTimeout(done.showTimer);
    clearTimeout(done.fadeTimer);
    clearTimeout(done.releaseTimer);
  }

  /** @param item 저장 결과 재고, @param quantity 이번에 등록한 수량, @param merged 같은 날짜 재고에 더했는지 */
  function showDone(item, quantity, merged) {
    clearDoneTimers();
    const days = D.daysUntil(item.expiryDate, ctx.getToday());
    el.doneName.textContent = item.productName;
    // 연도까지 보여 줘서 잘못 친 날짜(예: 271205)도 바로 눈에 띄게
    el.doneDetail.textContent = `${item.expiryDate} (${D.weekdayKo(item.expiryDate)}) · ${badgeText(days)} · ${quantity}개`;
    el.doneMerged.hidden = !merged;
    el.doneMerged.textContent = merged ? `같은 유통기한 재고와 합침 → 총 ${item.quantity}개` : '';
    el.expiry.classList.remove('field-attention'); // 유통기한 칸 안내 반짝임이 팝업 가장자리로 비치지 않게
    el.done.classList.remove('is-fading', 'is-gone', 'is-in');
    el.done.hidden = false;
    void el.done.offsetWidth; // 연속 등록이면 나타나는 효과를 처음부터 다시
    el.done.classList.add('is-in');
    el.done.dataset.seq = String(++done.seq);
    done.showTimer = setTimeout(() => {
      el.done.classList.add('is-fading');
      done.fadeTimer = setTimeout(dismissDone, DONE_FADE_MS);
    }, DONE_SHOW_MS);
  }

  /** 바로 닫기 (애니메이션 없이) */
  function dismissDone() {
    clearDoneTimers();
    if (el.done.hidden) return;
    el.done.hidden = true;
    el.done.classList.remove('is-fading', 'is-gone', 'is-in');
  }

  /**
   * 팝업을 눌렀을 때: 그 순간 화면에서 안 보이게 하고, 손을 뗄 때까지는 팝업이 터치를 받아 둔다.
   * (바로 치워 버리면 같은 터치가 아래에 있던 +1일·수량 버튼을 누르거나 유통기한 칸에 키패드를 띄울 수 있음)
   */
  function onDonePointerDown() {
    clearDoneTimers();
    el.done.classList.add('is-gone');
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
      showDone(item, quantity, merged);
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

  // 등록 완료 팝업 즉시 해제: 상품명 칸을 누르는 순간 (손가락이 닿을 때가 가장 빠름, 키보드·접근성용 focus·click도)
  el.name.addEventListener('pointerdown', dismissDone);
  el.name.addEventListener('touchstart', dismissDone, { passive: true });
  el.name.addEventListener('focus', dismissDone);
  el.name.addEventListener('click', dismissDone);
  // 팝업을 누르면: 바로 안 보이게 → 손을 떼면 치움 (스크롤로 바뀌면 그때 치움)
  el.done.addEventListener('pointerdown', onDonePointerDown);
  el.done.addEventListener('click', dismissDone);
  el.done.addEventListener('pointercancel', dismissDone);
  el.done.addEventListener('pointerup', () => {
    done.releaseTimer = setTimeout(dismissDone, 400); // click이 오지 않는 경우(길게 누름 등) 대비
  });
  // 등록 카드 안 다른 곳([초기화]·[등록] 등)을 눌러도 바로 닫기
  el.form.addEventListener('pointerdown', (e) => {
    if (!el.done.contains(e.target)) dismissDone();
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
    /** 등록 완료 팝업 바로 닫기 */
    dismissDone,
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
