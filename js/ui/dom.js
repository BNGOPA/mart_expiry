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
  const ms = duration ?? (action ? 5000 : type === 'error' ? 4500 : 2500);
  toastTimer = setTimeout(hideToast, ms);
}

export function hideToast() {
  clearTimeout(toastTimer);
  $('toast').hidden = true;
  toastActionHandler = null;
}

export function initToast() {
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
