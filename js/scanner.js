// html5-qrcode 카메라 스캔 제어 모듈
//
// app.js 는 이 모듈의 함수만 부른다. html5-qrcode 라이브러리 사용법은 이 파일 안에만 있다.
//   startScanner(elementId, onBarcode)  후면 카메라 실행, 인식되면 1회 콜백 후 자동 정지
//   stopScanner()                       카메라 끄기
//   scanImageFile(file)                 사진 파일에서 바코드 읽기 (실시간 카메라 대안)
//   preloadScanner()                    라이브러리 미리 불러오기 (첫 스캔 대기 시간 줄이기)
//
// 라이브러리(약 370KB)는 앱 시작 속도를 위해 필요할 때 불러온다.

import { cameraSupport, vibrate } from './platform.js';

const LIB_URL = new URL('../vendor/html5-qrcode.min.js', import.meta.url).href;

export class ScannerError extends Error {
  constructor(code, message, cause) {
    super(message);
    this.name = 'ScannerError';
    this.code = code; // INSECURE | NO_CAMERA_API | LIB_LOAD_FAILED | PERMISSION_DENIED | NO_CAMERA | CAMERA_BUSY | NOT_FOUND | UNKNOWN
    if (cause !== undefined) this.cause = cause;
  }
}

let libPromise = null;
let active = null; // { instance, stopping }
let startToken = 0;

function getLib() {
  return window.__Html5QrcodeLibrary__ ?? null;
}

/** html5-qrcode 스크립트를 한 번만 불러온다 */
function loadLibrary() {
  if (getLib()) return Promise.resolve(getLib());
  if (libPromise) return libPromise;
  libPromise = new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = LIB_URL;
    s.async = true;
    s.onload = () => (getLib() ? resolve(getLib()) : reject(new Error('라이브러리 초기화 실패')));
    s.onerror = () => reject(new Error('스크립트 로드 실패'));
    document.head.appendChild(s);
  }).catch((e) => {
    libPromise = null;
    throw new ScannerError(
      'LIB_LOAD_FAILED',
      '스캐너를 불러오지 못했습니다. 인터넷 연결을 확인한 뒤 다시 시도해 주세요.',
      e,
    );
  });
  return libPromise;
}

export function preloadScanner() {
  loadLibrary().catch(() => {
    /* 실제 스캔할 때 다시 시도 */
  });
}

function formats(lib) {
  const F = lib.Html5QrcodeSupportedFormats;
  // 국내 상품은 대부분 880으로 시작하는 EAN-13
  return [F.EAN_13, F.EAN_8, F.UPC_A, F.UPC_E, F.CODE_128];
}

function createInstance(lib, elementId) {
  return new lib.Html5Qrcode(elementId, {
    formatsToSupport: formats(lib),
    verbose: false,
    // 안드로이드 크롬은 브라우저 내장 바코드 인식기를 사용해 더 빠르게 읽는다
    // (지원하지 않는 브라우저는 자동으로 라이브러리 자체 인식기 사용)
    experimentalFeatures: { useBarCodeDetectorIfSupported: true },
  });
}

/** 카메라 오류 메시지 → 사용자 안내 */
function toScannerError(err) {
  const text = String(err?.name ?? '') + ' ' + String(err?.message ?? err ?? '');
  if (/NotAllowed|Permission|denied/i.test(text)) {
    return new ScannerError(
      'PERMISSION_DENIED',
      '카메라 권한이 거부되었습니다. 브라우저 주소창의 자물쇠 아이콘 → 권한에서 카메라를 허용해 주세요.',
      err,
    );
  }
  if (/NotFound|Overconstrained|Requested device not found|no camera/i.test(text)) {
    return new ScannerError('NO_CAMERA', '사용할 수 있는 카메라를 찾지 못했습니다.', err);
  }
  if (/NotReadable|TrackStart|Could not start/i.test(text)) {
    return new ScannerError(
      'CAMERA_BUSY',
      '카메라를 시작할 수 없습니다. 다른 앱이 카메라를 쓰고 있는지 확인해 주세요.',
      err,
    );
  }
  return new ScannerError('UNKNOWN', '카메라를 시작하지 못했습니다.', err);
}

/**
 * 후면 카메라로 스캔 시작.
 * 바코드를 인식하면 카메라를 끄고 onBarcode(바코드 문자열)를 1번 호출한다.
 */
export async function startScanner(elementId, onBarcode) {
  const support = cameraSupport();
  if (!support.ok) throw new ScannerError(support.reason, support.message);

  await stopScanner();
  const token = ++startToken;
  const lib = await loadLibrary();
  if (token !== startToken) return; // 그 사이 닫기를 눌렀음

  const instance = createInstance(lib, elementId);
  const session = { instance, started: null, stopping: null, done: false };
  active = session;

  const onSuccess = (decodedText) => {
    if (session.done) return; // 같은 바코드 연속 인식 방지
    const code = String(decodedText ?? '').trim();
    if (!code) return;
    session.done = true;
    vibrate(80);
    stopScanner().finally(() => onBarcode(code));
  };

  try {
    // 카메라가 완전히 켜지기 전에 닫기를 눌러도 안전하게 끌 수 있도록 시작 작업을 기억해 둔다.
    // html5-qrcode의 start()는 영상 재생이 실제로 시작되기 전에 끝나므로, 재생 시작까지 기다린다.
    session.started = instance
      .start(
        { facingMode: 'environment' },
        {
          fps: 12,
          // 바코드는 가로로 길어서 가로로 넓은 인식 영역을 쓴다
          qrbox: (w, h) => ({
            width: Math.max(120, Math.floor(w * 0.86)),
            height: Math.max(80, Math.floor(Math.min(w, h) * 0.42)),
          }),
          disableFlip: true,
        },
        onSuccess,
        () => {
          /* 프레임마다 "못 찾음" 콜백 → 무시 */
        },
      )
      .then(() => waitForVideoPlaying(elementId));
    await session.started;
  } catch (err) {
    if (active === session) active = null;
    if (!session.stopping) {
      try {
        instance.clear();
      } catch {
        /* 무시 */
      }
    }
    // 시작 도중 사용자가 닫은 경우는 오류로 알리지 않는다
    if (token !== startToken) return;
    throw toScannerError(err);
  }

  // start가 끝나기 전에 닫기를 눌렀다면 바로 끈다
  if (token !== startToken || active !== session) {
    await stopInstance(session);
  }
}

/** 카메라 영상이 실제로 재생되기 시작할 때까지 대기 (최대 timeoutMs) */
function waitForVideoPlaying(elementId, timeoutMs = 4000) {
  return new Promise((resolve) => {
    const video = document.getElementById(elementId)?.querySelector('video');
    if (!video || (!video.paused && video.readyState >= 2)) {
      resolve();
      return;
    }
    const done = () => {
      clearTimeout(timer);
      video.removeEventListener('playing', done);
      resolve();
    };
    const timer = setTimeout(done, timeoutMs);
    video.addEventListener('playing', done);
  });
}

async function stopInstance(session) {
  if (session.stopping) return session.stopping;
  session.stopping = (async () => {
    // 카메라가 켜지는 중이면 다 켜질 때까지 기다렸다가 끈다
    // (도중에 화면에서 영상 요소를 지우면 브라우저가 play() 중단 오류를 낸다)
    try {
      await session.started;
    } catch {
      return; // 시작 자체가 실패 → 끌 것이 없음
    }
    try {
      const lib = getLib();
      const state = session.instance.getState?.();
      const States = lib?.Html5QrcodeScannerState;
      if (!States || state === States.SCANNING || state === States.PAUSED) {
        await session.instance.stop();
      }
    } catch {
      /* 이미 꺼져 있음 */
    }
    try {
      session.instance.clear();
    } catch {
      /* 무시 */
    }
  })();
  return session.stopping;
}

/** 카메라 끄기 (여러 번 불러도 안전) */
export async function stopScanner() {
  startToken += 1;
  const session = active;
  active = null;
  if (session) await stopInstance(session);
}

export function isScanning() {
  return active !== null;
}

/**
 * 사진 파일에서 바코드 읽기.
 * @param {File} file 이미지 파일
 * @param {string} elementId 화면에 보이지 않는 작업용 div의 id
 */
export async function scanImageFile(file, elementId) {
  const lib = await loadLibrary();
  const instance = createInstance(lib, elementId);
  try {
    const text = await instance.scanFile(file, false);
    vibrate(80);
    return String(text).trim();
  } catch (err) {
    throw new ScannerError(
      'NOT_FOUND',
      '사진에서 바코드를 찾지 못했습니다. 바코드가 크고 선명하게 나오도록 다시 찍어 주세요.',
      err,
    );
  } finally {
    try {
      instance.clear();
    } catch {
      /* 무시 */
    }
  }
}
