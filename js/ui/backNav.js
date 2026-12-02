// 안드로이드 뒤로가기 처리
//
//  - 수정 창(dialog)이 열려 있으면 → 창 닫기 (크롬은 dialog를 자체적으로 닫고, 아니면 아래 onBack에서 닫음)
//  - 다른 탭이면 → 재고 등록(홈)으로
//  - 홈이면 → "한 번 더 누르면 종료됩니다" 알림, 연속으로 한 번 더 누르면 종료
//
// 방법: 브라우저 방문 기록에 "보호용 칸"을 쌓아 두고, 뒤로가기로 그 칸이 빠질 때(popstate) 앱이 처리한다.
//   홈에서는 1칸, 다른 탭이나 카메라 화면에서는 2칸을 유지한다.
//   보호용 칸이 다 빠진 상태에서 한 번 더 누르면 브라우저 기본 동작(앱 종료)이 일어난다.
//
// 주의: 크롬은 사용자 조작 없이 쌓은 방문 기록을 뒤로가기에서 건너뛴다(뒤로가기 가두기 방지).
//   그래서 보호용 칸은 반드시 화면을 만지거나 키를 누를 때(pointerup/keydown)만 쌓는다.

const KEY = 'martGuard';

/**
 * @param {object} o
 * @param {() => number} o.wantedDepth  지금 필요한 보호용 칸 수 (홈 1, 그 외 2)
 * @param {() => void} o.onBack          뒤로가기가 눌렸을 때 앱이 할 일
 */
export function createBackNavigation({ wantedDepth, onBack }) {
  let depth = 0;
  let ignorePops = 0;

  const stateDepth = () => {
    const s = window.history.state;
    return s && typeof s[KEY] === 'number' ? s[KEY] : 0;
  };

  // 새로고침(자동 업데이트 포함)으로 다시 시작한 경우, 그 전에 쌓아 둔 보호용 칸이 방문 기록에 남아 있다.
  // 그 칸 수를 이어받아야 첫 뒤로가기가 조용히 사라지지 않는다.
  if (typeof window.history.state?.[KEY] === 'number') {
    depth = window.history.state[KEY];
  } else {
    window.history.replaceState({ ...(window.history.state ?? {}), [KEY]: 0 }, '', window.location.href);
  }

  /** 부족한 보호용 칸 채우기 (사용자 조작 중에만 부를 것) */
  function topUp() {
    const want = wantedDepth();
    while (depth < want) {
      depth += 1;
      window.history.pushState({ [KEY]: depth }, '', window.location.href);
    }
  }

  /** 남는 보호용 칸 줄이기 (예: 탭 버튼으로 홈에 왔을 때) */
  function trim() {
    const want = wantedDepth();
    if (depth > want) {
      const n = depth - want;
      depth = want;
      ignorePops += 1;
      window.history.go(-n);
    }
  }

  window.addEventListener('popstate', () => {
    const now = stateDepth();
    if (ignorePops > 0) {
      ignorePops -= 1;
      depth = now;
      return;
    }
    const wentBack = now < depth;
    depth = now;
    if (wentBack) onBack();
  });

  for (const type of ['pointerup', 'keydown']) {
    window.addEventListener(type, topUp, { capture: true, passive: true });
  }

  return {
    /** 화면 상태가 바뀐 뒤 칸 수 맞추기 (탭 전환·카메라 열고 닫기) */
    sync() {
      if (depth > wantedDepth()) trim();
      else if (navigator.userActivation?.isActive !== false) topUp();
    },
    /** 주소 끝(#탭)만 바꾸기 (방문 기록은 늘리지 않음) */
    replaceUrl(url) {
      window.history.replaceState(window.history.state, '', url);
    },
    /** 테스트용: 현재 보호용 칸 수 */
    get depth() {
      return depth;
    },
  };
}
