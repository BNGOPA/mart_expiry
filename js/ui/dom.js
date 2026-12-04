// 화면 공통 도우미: DOM 생성, 알림(토스트), 오류 안내
// (저장소 접근 없음)

export const $ = (id) => document.getElementById(id);

/** 작은 DOM 생성 도우미. 문자열은 항상 textContent로 넣어 XSS를 막는다. */
export function h(tag, props = {}, ...children) {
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

/* ---------------- 토스트 ---------------- */

let toastTimer = null;
let toastActionHandler = null;

export function toast(message, { type = 'info', action, onAction, duration } = {}) {
  const el = $('toast');
  clearTimeout(toastTimer);
  el.dataset.type = type;
  $('toast-text').textContent = message;
  toastActionHandler = onAction ?? null;
  const btn = $('toast-action');
  btn.hidden = !action;
  btn.textContent = action ?? '';
  el.hidden = false;
  placeToast();
  const ms = duration ?? (action ? 5000 : type === 'error' ? 4500 : 2500);
  toastTimer = setTimeout(hideToast, ms);
}

export function hideToast() {
  clearTimeout(toastTimer);
  const el = $('toast');
  try {
    if (el.matches?.(':popover-open')) el.hidePopover();
  } catch {
    /* 무시 */
  }
  el.hidden = true;
  toastActionHandler = null;
}

/**
 * 알림 위치 잡기.
 * 수정·폐기 창(모달)이 열려 있으면 창 바깥은 눌리지 않으므로(inert) 알림을 열린 창 안으로 옮기고,
 * 최상위(popover)로 띄워 창 위에 보이게 한다. 창이 닫히면 다시 본문으로 돌려놓는다.
 */
function placeToast() {
  const el = $('toast');
  const parent = [...document.querySelectorAll('dialog[open]')].at(-1) ?? document.body;
  if (el.parentElement !== parent) parent.appendChild(el); // 옮기면 popover는 닫히므로 아래에서 다시 띄움
  if (el.hidden || typeof el.showPopover !== 'function') return;
  try {
    if (el.matches(':popover-open')) el.hidePopover();
    el.showPopover();
  } catch {
    /* popover 미지원 → 일반 표시 */
  }
}

export function initToast() {
  // 창이 닫히면 (그 안에 있던) 알림을 본문으로 돌려놓는다. close 이벤트는 버블링되지 않아 캡처로 받는다.
  document.addEventListener(
    'close',
    (e) => {
      if (e.target instanceof HTMLDialogElement) setTimeout(placeToast, 0);
    },
    true,
  );
  $('toast-action').addEventListener('click', () => {
    const fn = toastActionHandler;
    hideToast();
    fn?.();
  });
}

/* ---------------- 오류 ---------------- */

export function showBanner(message) {
  const el = $('storage-banner');
  el.textContent = message;
  el.hidden = false;
}

export function handleError(err, fallback = '처리 중 문제가 발생했습니다.') {
  if (err && (err.name === 'StorageError' || err.name === 'ScannerError')) {
    toast(err.message, { type: 'error' });
    if (err.code === 'UNAVAILABLE' || err.code === 'CORRUPTED_DATA') showBanner(err.message);
  } else {
    console.error(err);
    toast(fallback, { type: 'error' });
  }
}

/** 요소를 잠깐 반짝여 눈에 띄게 */
export function flash(el) {
  if (!el) return;
  el.classList.remove('card-flash');
  void el.offsetWidth;
  el.classList.add('card-flash');
}

/** 수량 조절 버튼 활성 여부 */
export function canAdjust(quantity, delta, min = 1, max = 9999) {
  const next = quantity + delta;
  return next >= min && next <= max;
}
