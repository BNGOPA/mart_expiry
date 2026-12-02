// 기기·브라우저별 차이를 모아 두는 곳 (플랫폼 어댑터)
//
// 지금은 안드로이드 크롬 기준으로 동작한다.
// 아이폰(iOS 사파리) 대응이 필요해지면 이 파일 안의 함수만 고치면 된다.
// app.js / scanner.js 는 브라우저 차이가 나는 API를 직접 부르지 않고 여기 함수만 부른다.
//
// 원칙: 가능하면 기능 감지(feature detection)로 분기하고,
//       감지할 방법이 없는 동작(키패드 자동 표시 등)만 기기 판별(isIOS 등)을 쓴다.

const nav = globalThis.navigator ?? {};
const ua = nav.userAgent ?? '';

export const platform = Object.freeze({
  isAndroid: /Android/i.test(ua),
  // iPadOS 13+ 는 맥으로 표시되므로 터치 지원 여부로 구분
  isIOS: /iPad|iPhone|iPod/.test(ua) || (nav.platform === 'MacIntel' && nav.maxTouchPoints > 1),
  isStandalone:
    globalThis.matchMedia?.('(display-mode: standalone)').matches === true || nav.standalone === true,
  isSecureContext: globalThis.isSecureContext === true,
});

/** 짧은 진동 (지원 기기만, 아이폰은 미지원이라 조용히 무시) */
export function vibrate(pattern = 60) {
  try {
    if (typeof nav.vibrate === 'function') nav.vibrate(pattern);
  } catch {
    /* 무시 */
  }
}

/**
 * 입력칸으로 포커스 이동 + 잠깐 강조 표시.
 * 안드로이드 크롬: 포커스와 함께 키패드가 올라온다.
 * [iOS 대응 지점] 아이폰 사파리는 사용자 탭 없이 포커스를 주면 키패드가 안 뜰 수 있다.
 *   → 강조 표시로 "여기를 탭하세요"를 보여 주는 방식으로 이미 대비해 둠.
 *     실기기에서 부족하면 이 함수 안에서만 방식을 바꾼다.
 */
export function focusField(el, { select = false, keyboard = true } = {}) {
  if (!el) return;
  try {
    if (keyboard) {
      el.focus({ preventScroll: true });
      if (select && typeof el.select === 'function') el.select();
    } else {
      // 키패드 없이 위치만 안내 (열려 있던 키패드는 닫는다)
      document.activeElement?.blur?.();
    }
  } catch {
    /* 무시 */
  }
  el.scrollIntoView?.({ block: 'center', behavior: 'smooth' });
  el.classList.remove('field-attention');
  void el.offsetWidth; // 애니메이션 재시작
  el.classList.add('field-attention');
  setTimeout(() => el.classList.remove('field-attention'), 1600);
}

/** 카메라를 쓸 수 있는 환경인지 확인 → { ok, reason } */
export function cameraSupport() {
  if (!platform.isSecureContext) {
    return { ok: false, reason: 'INSECURE', message: '카메라는 HTTPS 주소에서만 사용할 수 있습니다.' };
  }
  if (!nav.mediaDevices || typeof nav.mediaDevices.getUserMedia !== 'function') {
    return { ok: false, reason: 'NO_CAMERA_API', message: '이 브라우저는 카메라를 지원하지 않습니다.' };
  }
  return { ok: true, reason: null, message: '' };
}

/**
 * 텍스트 파일 저장 (JSON 백업 내보내기).
 * 안드로이드 크롬: 다운로드 폴더에 저장된다.
 * [iOS 대응 지점] 아이폰에서 저장 위치가 불편하면 여기서 navigator.share(파일 공유)로 바꾼다.
 */
export async function saveTextFile(filename, text, mime = 'application/json') {
  const blob = new Blob([text], { type: mime });
  const url = URL.createObjectURL(blob);
  try {
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.rel = 'noopener';
    document.body.appendChild(a);
    a.click();
    a.remove();
  } finally {
    setTimeout(() => URL.revokeObjectURL(url), 10000);
  }
}

/** 선택한 파일을 텍스트로 읽기 (JSON 불러오기) */
export function readTextFile(file) {
  if (typeof file.text === 'function') return file.text();
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result));
    r.onerror = () => reject(r.error);
    r.readAsText(file);
  });
}

/**
 * 브라우저에 "이 사이트 데이터는 지우지 말아 달라"고 요청 (지원 브라우저만).
 * 안드로이드 크롬: 홈 화면에 추가했거나 자주 쓰면 승인되는 경우가 많다.
 * [iOS 대응 지점] 아이폰은 7일 미사용 시 데이터 삭제 정책이 있어 홈 화면 추가 + 백업 안내가 필요.
 */
export async function requestPersistentStorage() {
  try {
    if (nav.storage && typeof nav.storage.persist === 'function') {
      if (await nav.storage.persisted?.()) return true;
      return await nav.storage.persist();
    }
  } catch {
    /* 무시 */
  }
  return false;
}

/** 앱이 다시 화면에 보일 때 (탭 전환·화면 켜짐·뒤로가기 복귀 포함) */
export function onAppVisible(callback) {
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') callback();
  });
  // 사파리 뒤로가기 캐시(bfcache) 복귀 대비
  window.addEventListener('pageshow', (e) => {
    if (e.persisted) callback();
  });
}

/** 앱이 화면에서 사라질 때 (홈 버튼·화면 꺼짐·다른 앱 전환) */
export function onAppHidden(callback) {
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') callback();
  });
  window.addEventListener('pagehide', callback);
}

/**
 * 화면 키보드가 올라왔는지 알려 준다 (하단 탭을 숨겨 입력 공간 확보).
 * 글자 입력칸에 포커스가 있고, 화면 높이가 평소보다 크게 줄었으면 "열림"으로 본다.
 * [iOS 대응 지점] 아이폰은 레이아웃 높이 대신 visualViewport만 줄어든다 → 같은 방식으로 동작.
 */
export function onVirtualKeyboard(callback) {
  const vv = window.visualViewport;
  if (!vv) return;
  let maxHeight = vv.height;
  let last = false;
  const isTextField = (n) =>
    n instanceof HTMLElement &&
    (n.tagName === 'TEXTAREA' ||
      (n.tagName === 'INPUT' && !['button', 'checkbox', 'radio', 'file', 'submit', 'range'].includes(n.type)));
  const check = () => {
    maxHeight = Math.max(maxHeight, vv.height);
    const open = isTextField(document.activeElement) && vv.height < maxHeight * 0.78;
    if (open !== last) {
      last = open;
      callback(open);
    }
  };
  vv.addEventListener('resize', check);
  window.addEventListener('orientationchange', () => {
    maxHeight = 0;
    setTimeout(check, 400);
  });
  document.addEventListener('focusin', check);
  document.addEventListener('focusout', () => setTimeout(check, 50));
}

let swRegistration = null;

/** 서비스 워커 등록 (오프라인 사용). 새 버전이 활성화되면 onUpdated 호출 */
export function registerServiceWorker(url, { onUpdated } = {}) {
  if (!('serviceWorker' in nav) || !platform.isSecureContext) return;
  const hadController = Boolean(nav.serviceWorker.controller);
  nav.serviceWorker.addEventListener('controllerchange', () => {
    if (hadController) onUpdated?.();
  });
  const register = () =>
    nav.serviceWorker
      .register(url)
      .then((reg) => {
        swRegistration = reg;
      })
      .catch(() => {
        /* 오프라인 캐시는 부가 기능이므로 실패해도 앱은 동작 */
      });
  if (document.readyState === 'complete') register();
  else window.addEventListener('load', register);
}

/**
 * 서버에 새 버전이 있는지 확인 요청.
 * 홈 화면 앱은 껐다 켜지 않고 백그라운드에서 돌아오는 경우가 많아, 돌아올 때마다 부른다.
 */
export function checkForAppUpdate() {
  swRegistration?.update().catch(() => {
    /* 오프라인 등 → 다음에 다시 */
  });
}
