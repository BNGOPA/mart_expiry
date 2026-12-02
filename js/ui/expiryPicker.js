// 유통기한 입력 묶음: 입력칸 + 가로 날짜 다이얼 + 누적 버튼 [오늘][+1일][+7일][+1달]
// 등록 폼과 재고 수정 창이 같이 쓴다.
//
// 규칙
//  - 오늘 이전(과거) 날짜는 고를 수 없다: 다이얼은 오늘에서 멈추고, 직접 입력하면 "만료된 날짜" 오류.
//  - 예외: 재고 수정 창에서 이미 만료된 재고의 "원래 날짜"는 바꾸지 않으면 그대로 저장 가능 (수량만 고치는 경우).
//  - [+1일][+7일][+1달]은 지금 칸의 날짜에 누적. 칸이 비었거나 과거면 오늘 기준.

import * as D from '../dateUtil.js';
import { createDateDial } from '../dateDial.js';

const ISO_FULL = /^\d{4}-\d{2}-\d{2}$/;
const QUICK = [
  { label: '오늘', action: 'today' },
  { label: '+1일', days: 1 },
  { label: '+7일', days: 7 },
  { label: '+1달', months: 1 },
];

/**
 * @param {object} o
 * @param {HTMLInputElement} o.input  유통기한 입력칸
 * @param {HTMLElement} o.hint        안내 문구
 * @param {HTMLElement} o.dialRoot    다이얼을 넣을 빈 요소
 * @param {HTMLElement} o.quickRoot   누적 버튼을 넣을 빈 요소
 * @param {() => string} o.getToday
 * @param {'register'|'edit'} [o.mode]
 */
export function createExpiryPicker({ input, hint, dialRoot, quickRoot, getToday, mode = 'register' }) {
  let touched = false; // 사용자가 기본값을 바꿨는지
  let allowedPast = null; // 수정 창: 과거여도 허용되는 원래 날짜
  const verb = mode === 'register' ? '등록' : '저장';

  quickRoot.classList.add('grid', 'grid-cols-4', 'gap-2');
  quickRoot.replaceChildren(
    ...QUICK.map((q) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = q.action === 'today' ? 'chip chip-today' : 'chip';
      b.textContent = q.label;
      if (q.action) b.dataset.action = q.action;
      if (q.days) b.dataset.days = String(q.days);
      if (q.months) b.dataset.months = String(q.months);
      return b;
    }),
  );

  const dial = createDateDial(dialRoot, {
    getToday,
    getMin: getToday, // 과거로는 못 감
    onChange: (iso) => set(iso),
  });

  /** 입력칸 값 → "YYYY-MM-DD" (미완성·틀린 값이면 null) */
  function current() {
    const v = input.value.trim();
    if (ISO_FULL.test(v)) return D.isValidISODate(v) ? v : null;
    return D.parseCompactDate(v);
  }

  function set(iso, { touched: t = true } = {}) {
    input.value = iso;
    touched = t;
    update();
  }

  function update() {
    const today = getToday();
    const iso = current();
    const digits = input.value.replace(/\D/g, '');
    let text = '';
    let tone = 'muted';
    if (iso) {
      const days = D.daysUntil(iso, today);
      const date = `${iso} (${D.weekdayKo(iso)})`;
      if (days < 0 && iso === allowedPast) {
        text = `${date} · 만료된 재고입니다 (${D.expiryBadgeText(days)}). 날짜를 바꾸지 않으면 그대로 저장됩니다.`;
        tone = 'warn';
      } else if (days < 0) {
        text = `${date} · 이미 만료된 날짜입니다 (${D.expiryBadgeText(days)}). 오늘 이후 날짜만 ${verb}할 수 있습니다.`;
        tone = 'error';
      } else if (days === 0) {
        text =
          mode === 'register'
            ? `${date} · 오늘 날짜(당일)로 등록됩니다. 다르면 아래 다이얼이나 버튼으로 바꾸세요.`
            : `${date} · 당일`;
        tone = 'warn';
      } else {
        text = `${date} · ${D.ddayLabel(days)}`;
        tone = 'ok';
      }
      dial.setValue(iso);
    } else if (digits.length === 6 || digits.length === 8) {
      text = '없는 날짜입니다. 다시 확인해 주세요.';
      tone = 'error';
    } else if (digits.length > 0) {
      text = `${6 - Math.min(digits.length, 6)}자리 더 입력하세요 (YYMMDD)`;
    }
    hint.textContent = text;
    hint.dataset.tone = tone;
  }

  function onInput() {
    touched = true;
    const raw = input.value;
    if (!ISO_FULL.test(raw)) {
      let digits = raw.replace(/\D/g, '');
      // "2026-12-05"에서 지우기 시작하면 다시 6자리 입력 상태로 되돌린다
      if (raw.includes('-') && digits.length >= 7 && digits.startsWith('20')) digits = digits.slice(2);
      digits = digits.slice(0, 8);
      const iso = digits.length === 6 || digits.length === 8 ? D.parseCompactDate(digits) : null;
      input.value = iso ?? digits;
    }
    update();
  }

  input.addEventListener('input', onInput);
  // 칸을 탭하면 전체 선택 → 바로 6자리를 치면 덮어써진다
  // (탭한 위치에 커서가 놓이며 선택이 풀리는 폰이 있어 한 번 더 선택)
  input.addEventListener('focus', () => {
    input.select();
    setTimeout(() => {
      if (document.activeElement === input) input.select();
    }, 0);
  });

  quickRoot.addEventListener('click', (e) => {
    const btn = e.target.closest('button');
    if (!btn) return;
    const today = getToday();
    if (btn.dataset.action === 'today') {
      set(today, { touched: false });
      return;
    }
    let base = current() ?? today;
    if (base < today) base = today; // 과거 날짜에서 누적하지 않는다
    if (btn.dataset.days) set(D.addDays(base, Number(btn.dataset.days)));
    else if (btn.dataset.months) set(D.addMonths(base, Number(btn.dataset.months)));
  });

  return {
    /** 지금 값 (올바른 날짜가 아니면 null) */
    value: current,
    /** 저장 가능한지 → { ok, value, message } */
    validate() {
      const iso = current();
      if (!iso) {
        return { ok: false, value: null, message: '유통기한을 입력해 주세요. (숫자 6자리 또는 다이얼·버튼)' };
      }
      if (iso < getToday() && iso !== allowedPast) {
        return {
          ok: false,
          value: iso,
          message: `이미 만료된 날짜입니다. 오늘 이후 날짜만 ${verb}할 수 있습니다.`,
        };
      }
      return { ok: true, value: iso, message: '' };
    },
    /** 값 초기화 (기본: 오늘). allowPast: 과거여도 허용할 원래 날짜 */
    reset(iso = getToday(), { allowPast = null } = {}) {
      allowedPast = allowPast;
      input.value = iso;
      touched = false;
      update();
    },
    isTouched: () => touched,
    /** 자정이 지났을 때: 손대지 않은 기본값은 새 오늘로 */
    onDateRollover() {
      if (mode === 'register' && !touched) input.value = getToday();
      dial.refresh();
      update();
    },
    showError(message) {
      hint.textContent = message;
      hint.dataset.tone = 'error';
    },
  };
}
