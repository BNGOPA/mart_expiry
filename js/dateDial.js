// 가로형 날짜 조정 다이얼 (줄자 모양)
//
//   ‹  ┆ 6  7  8 ┃ 9 ┃ 10 11 12 ┆  ›
//      금 토 일   월   화 수 목
//
// - 눈금 1칸 = 1일. 손가락을 왼쪽으로 끌면 날짜가 늘어난다 (줄자를 미는 방향, › 와 같은 방향).
// - 끄는 동안 한 칸 넘을 때마다 값이 바로 바뀌고 짧게 진동한다. 손을 떼면 가까운 눈금에 맞춘다.
// - 관성(튕기기)은 일부러 넣지 않았다: 손가락을 튕겨도 수십 일씩 미끄러지지 않게 (1일 단위 미세 조정용).
// - 눈금을 탭하면 그 날짜로 이동, ‹ › 는 -1일 / +1일.
// - 세로로 쓸면 페이지 스크롤 (touch-action: pan-y), 가로로 끌 때만 날짜 조정.
// - 키보드: ←/→ ±1일, PageUp/PageDown ±7일, Home 오늘.
// - 하한선(getMin, 예: 오늘): 그보다 과거로는 움직이지 않는다. 끝에 닿으면 한 번 진동,
//   ‹ 버튼 비활성, 과거 눈금은 흐리게 + 탭해도 무반응.
//
// 저장소·화면의 다른 부분과는 독립된 부품이다. 값이 바뀌면 onChange(iso)만 알린다.

import { addDays, isValidISODate, todayISO, daysBetween, parseISO, weekdayKo, ddayLabel } from './dateUtil.js';
import { vibrate } from './platform.js';

const RADIUS = 15; // 가운데 기준 좌우로 그릴 눈금 수
const DRAG_THRESHOLD = 6; // 이만큼 움직여야 끌기로 본다 (그보다 짧으면 탭)

/**
 * @param {HTMLElement} root 다이얼을 넣을 빈 요소
 * @param {object} opts
 * @param {(iso: string) => void} opts.onChange 사용자가 날짜를 바꿨을 때
 * @param {() => string} [opts.getToday] 오늘 날짜 (테스트·자정 넘김 대응)
 * @param {() => string|null} [opts.getMin] 하한 날짜 (이보다 과거로 못 감). null이면 제한 없음
 * @param {number} [opts.stepPx] 눈금 간격(px)
 */
export function createDateDial(root, { onChange, getToday = todayISO, getMin = null, stepPx = 34 } = {}) {
  let value = getToday();
  const minDate = () => getMin?.() ?? null;
  /** 하한선 아래면 하한선으로 */
  const clamp = (iso) => {
    const min = minDate();
    return min && iso < min ? min : iso;
  };

  root.classList.add('date-dial');
  root.style.setProperty('--dial-step', `${stepPx}px`);
  root.style.setProperty('--dial-radius', String(RADIUS));
  root.innerHTML = '';

  const prevBtn = makeStepButton(-1, '‹', '하루 빼기');
  const nextBtn = makeStepButton(1, '›', '하루 더하기');
  const windowEl = document.createElement('div');
  windowEl.className = 'dial-window';
  windowEl.tabIndex = 0;
  windowEl.setAttribute('role', 'slider');
  windowEl.setAttribute('aria-label', '유통기한 하루 단위 조정 다이얼');
  const track = document.createElement('div');
  track.className = 'dial-track';
  const center = document.createElement('div');
  center.className = 'dial-center';
  center.setAttribute('aria-hidden', 'true');
  windowEl.append(track, center);
  root.append(prevBtn, windowEl, nextBtn);

  function makeStepButton(delta, text, label) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'dial-step';
    b.textContent = text;
    b.setAttribute('aria-label', label);
    b.addEventListener('click', () => commit(addDays(value, delta)));
    return b;
  }

  /** 하한선에 닿았음을 손끝으로 알림 (끌기 한 번에 한 번만) */
  let bumped = false;
  function bump() {
    if (bumped) return;
    bumped = true;
    vibrate([0, 25]);
  }

  /* ---------------- 그리기 ---------------- */

  function render() {
    const today = getToday();
    const cells = [];
    for (let i = -RADIUS; i <= RADIUS; i++) {
      const iso = addDays(value, i);
      const p = parseISO(iso);
      const wd = weekdayKo(iso);
      const cell = document.createElement('div');
      cell.className = 'dial-cell';
      cell.dataset.offset = String(i);
      cell.dataset.date = iso;
      if (i === 0) cell.classList.add('is-center');
      if (iso === today) cell.classList.add('is-today');
      if (iso < today) cell.classList.add('is-past');
      const min = minDate();
      if (min && iso < min) cell.classList.add('is-disabled');
      if (wd === '토') cell.classList.add('is-sat');
      if (wd === '일') cell.classList.add('is-sun');

      const top = document.createElement('span');
      top.className = 'dial-month';
      top.textContent = p.day === 1 || i === -RADIUS ? `${p.month}월` : '';
      const tick = document.createElement('span');
      tick.className = 'dial-tick';
      const day = document.createElement('span');
      day.className = 'dial-day';
      day.textContent = String(p.day);
      const week = document.createElement('span');
      week.className = 'dial-week';
      week.textContent = wd;
      cell.append(top, tick, day, week);
      cells.push(cell);
    }
    track.replaceChildren(...cells);
    const min = minDate();
    prevBtn.disabled = Boolean(min) && value <= min;
    const days = daysBetween(today, value);
    windowEl.setAttribute('aria-valuenow', String(days));
    windowEl.setAttribute('aria-valuetext', `${value} ${wd(value)}요일, ${days === 0 ? '오늘' : ddayLabel(days)}`);
  }

  const wd = (iso) => weekdayKo(iso);

  function setOffset(px, animate = false) {
    track.style.transition = animate ? 'transform 160ms ease-out' : 'none';
    track.style.transform = `translateX(${px}px)`;
  }

  /** 사용자가 바꾼 값 반영 + 알림 (하한선 아래로는 못 감) */
  function commit(iso, { haptic = true } = {}) {
    if (!isValidISODate(iso)) return;
    if (clamp(iso) !== iso) {
      bump();
      iso = clamp(iso);
    }
    if (iso === value) return;
    value = iso;
    render();
    if (haptic) vibrate(8);
    onChange?.(value);
  }

  /* ---------------- 끌기 ---------------- */

  let drag = null; // { id, startX, startValue, moved, downTarget }

  windowEl.addEventListener('pointerdown', (e) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    drag = { id: e.pointerId, startX: e.clientX, startValue: value, moved: false, downTarget: e.target };
    bumped = false;
    try {
      windowEl.setPointerCapture(e.pointerId);
    } catch {
      /* 무시 */
    }
  });

  windowEl.addEventListener('pointermove', (e) => {
    if (!drag || e.pointerId !== drag.id) return;
    const dx = e.clientX - drag.startX;
    if (!drag.moved) {
      if (Math.abs(dx) < DRAG_THRESHOLD) return;
      drag.moved = true;
      windowEl.classList.add('is-dragging');
    }
    // 왼쪽으로 끌면(dx < 0) 날짜 증가
    const steps = Math.round(-dx / stepPx);
    const wanted = addDays(drag.startValue, steps);
    const next = clamp(wanted);
    if (next !== wanted) bump();
    if (next !== value) commit(next);
    // 다음 칸으로 넘어가기 전까지의 남은 거리만큼 눈금을 손가락에 붙여 움직인다.
    // 하한선에 막힌 경우엔 살짝만 늘어나게 (고무줄 느낌)
    const moved = daysBetween(drag.startValue, value);
    let residual = dx + moved * stepPx;
    if (next !== wanted) residual = Math.min(residual, stepPx * 0.3);
    setOffset(residual);
  });

  function endDrag(e, cancelled) {
    if (!drag || e.pointerId !== drag.id) return;
    const { moved, downTarget } = drag;
    drag = null;
    windowEl.classList.remove('is-dragging');
    setOffset(0, true);
    if (!moved && !cancelled) {
      // 탭: 누른 눈금 날짜로 이동
      const cell = downTarget?.closest?.('.dial-cell');
      if (cell && !cell.classList.contains('is-disabled')) commit(cell.dataset.date);
    }
  }
  windowEl.addEventListener('pointerup', (e) => endDrag(e, false));
  windowEl.addEventListener('pointercancel', (e) => endDrag(e, true));

  /* ---------------- 키보드 ---------------- */

  windowEl.addEventListener('keydown', (e) => {
    const map = { ArrowRight: 1, ArrowUp: 1, ArrowLeft: -1, ArrowDown: -1, PageUp: 7, PageDown: -7 };
    if (e.key in map) {
      e.preventDefault();
      commit(addDays(value, map[e.key]));
    } else if (e.key === 'Home') {
      e.preventDefault();
      commit(getToday());
    }
  });

  render();

  return {
    /**
     * 바깥에서 값 맞추기 (입력칸·버튼으로 바뀐 경우). onChange는 부르지 않는다.
     * (이미 만료된 재고를 수정할 때처럼 하한선보다 과거 값도 보여 줄 수는 있다.
     *  사용자가 다이얼을 움직이면 그때부터 하한선이 적용된다)
     */
    setValue(iso) {
      if (!isValidISODate(iso) || iso === value) return;
      value = iso;
      render();
    },
    getValue: () => value,
    /** 자정이 지나 "오늘" 표시가 바뀌었을 때 다시 그리기 */
    refresh: render,
  };
}
