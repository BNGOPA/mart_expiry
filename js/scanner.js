// html5-qrcode 카메라 스캔 제어 모듈
//
// app.js 는 이 모듈의 함수만 부른다. html5-qrcode 라이브러리 사용법은 이 파일 안에만 있다.
//   startScanner(elementId, onBarcode)  후면 카메라 실행, 인식되면 1회 콜백 후 자동 정지
//   stopScanner()                       카메라 끄기
//   scanImageFile(file)                 사진 파일에서 바코드 읽기 (실시간 카메라 대안)
//   preloadScanner()                    라이브러리 미리 불러오기 (첫 스캔 대기 시간 줄이기)
//   getScannerEngineInfo()              어느 인식 엔진을 쓰는지 (크롬 내장 / ZXing)
//
// 오독 방지 (한두 자리가 틀리게 찍히는 문제 대응)
//   1) 체크숫자 검증: EAN-13/EAN-8/UPC-A 마지막 자리로 틀린 번호를 걸러낸다
//   2) 연속 일치 확인: 같은 번호가 연속 2번 읽혀야 확정 (중간에 다른 번호가 끼면 3번)
//   3) 고해상도 + 연속 초점 요청: 가는 막대가 뭉개지지 않게
//   4) 오독이 잦은 형식(UPC-E, CODE-128)은 인식 대상에서 제외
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

/* ------------------------------------------------------------------ */
/* 오독 방지 (순수 함수 — 단위 테스트 대상)                               */
/* ------------------------------------------------------------------ */

/**
 * 소매 상품 바코드(EAN-13, EAN-8, UPC-A) 체크숫자 검증.
 * 숫자 8/12/13자리이고 마지막 자리가 맞으면 true.
 */
export function isValidRetailBarcode(code) {
  const s = String(code ?? '');
  if (!/^(\d{8}|\d{12}|\d{13})$/.test(s)) return false;
  const digits = [...s].map(Number);
  const check = digits.pop();
  // 오른쪽(체크숫자 바로 앞)부터 가중치 3, 1, 3, 1 ...
  let sum = 0;
  for (let i = digits.length - 1, w = 3; i >= 0; i--, w = 4 - w) sum += digits[i] * w;
  return (10 - (sum % 10)) % 10 === check;
}

/**
 * 연속 일치 확인기.
 * push(번호)가 확정된 번호를 돌려주면 그 번호를 쓴다 (아직이면 null).
 * 같은 번호가 연속 required번 읽혀야 확정. 한 번이라도 다른 번호가 섞였으면
 * 흔들리는 상황이므로 requiredAfterConflict번으로 기준을 올린다.
 */
export function createReadConfirmer({ required = 2, requiredAfterConflict = 3 } = {}) {
  let last = null;
  let streak = 0;
  let conflict = false;
  return {
    push(code) {
      if (code === last) {
        streak += 1;
      } else {
        if (last !== null) conflict = true;
        last = code;
        streak = 1;
      }
      return streak >= (conflict ? requiredAfterConflict : required) ? code : null;
    },
    reset() {
      last = null;
      streak = 0;
      conflict = false;
    },
  };
}

/* ------------------------------------------------------------------ */
/* 인식 엔진 정보                                                        */
/* ------------------------------------------------------------------ */

let lastEngine = null; // 마지막으로 실제 인식에 쓰인 엔진 ('BarcodeDetector' | 'zxing-js')

const ENGINE_LABEL = {
  BarcodeDetector: '크롬 내장 인식기',
  'zxing-js': 'ZXing(라이브러리)',
};

function nativeDetectorAvailable() {
  return typeof globalThis.BarcodeDetector === 'function';
}

/** { expected: 이 기기에서 쓸 엔진 이름, lastUsed: 마지막으로 실제 읽은 엔진 이름 | null } */
export function getScannerEngineInfo() {
  const expected = nativeDetectorAvailable() ? 'BarcodeDetector' : 'zxing-js';
  return {
    expected: ENGINE_LABEL[expected],
    lastUsed: lastEngine ? (ENGINE_LABEL[lastEngine] ?? lastEngine) : null,
  };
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
  // 국내 상품은 대부분 880으로 시작하는 EAN-13.
  // UPC-E·CODE-128은 EAN-13 일부를 잘못 읽어 엉뚱한 번호를 만드는 경우가 있어 제외한다.
  return [F.EAN_13, F.EAN_8, F.UPC_A];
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
  const confirmer = createReadConfirmer();

  const onSuccess = (decodedText, decodedResult) => {
    if (session.done) return; // 확정 후 들어오는 프레임은 무시
    const code = String(decodedText ?? '').trim();
    if (!isValidRetailBarcode(code)) return; // 체크숫자가 틀린 오독은 버림
    lastEngine = decodedResult?.result?.debugData?.decoderName ?? lastEngine;
    if (confirmer.push(code) !== code) return; // 연속으로 같은 번호가 나올 때까지 대기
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
          fps: 15,
          // 해상도가 낮으면 가는 막대가 뭉개져 한두 자리가 틀리게 읽힌다.
          // 크롬 내장 인식기는 고해상도도 빠르게 처리하고, ZXing은 부담이 커서 한 단계 낮춘다.
          // (advanced 안의 focusMode는 지원하지 않는 폰에서는 그냥 무시된다)
          videoConstraints: {
            facingMode: { ideal: 'environment' },
            width: { ideal: nativeDetectorAvailable() ? 1920 : 1280 },
            height: { ideal: nativeDetectorAvailable() ? 1080 : 720 },
            advanced: [{ focusMode: 'continuous' }],
          },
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
    const text = String(await instance.scanFile(file, false)).trim();
    if (!isValidRetailBarcode(text)) {
      throw new Error(`체크숫자 불일치: ${text}`);
    }
    vibrate(80);
    return text;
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
