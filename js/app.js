// 앱 시작점: 하단 탭 전환, 뒤로가기, 설정(백업·복원), 자동 업데이트, 자정 넘김 처리
//
// 화면별 코드는 js/views/ 에 있다.
//   registerView  ① 재고 등록 (홈): 빠른 등록 폼 + 요약 현황판
//   inventoryView ② 재고 현황: 접이식 상태별 목록 + 재고 수정 창
//   productsView  ③ 제품 관리: 상품 사전 검색·수정·삭제
//
// 규칙: 데이터는 반드시 StorageRepo(js/storage.js)를 통해서만 읽고 쓴다 (localStorage 직접 접근 금지).

import { StorageRepo } from './storage.js';
import { isScanning, preloadScanner, getScannerEngineInfo } from './scanner.js';
import * as D from './dateUtil.js';
import {
  platform,
  saveTextFile,
  readTextFile,
  requestPersistentStorage,
  onAppVisible,
  onAppHidden,
  onVirtualKeyboard,
  registerServiceWorker,
  checkForAppUpdate,
} from './platform.js';
import { $, toast, initToast, handleError } from './ui/dom.js';
import { createBackNavigation } from './ui/backNav.js';
import { createRegisterView } from './views/registerView.js';
import { createInventoryView } from './views/inventoryView.js';
import { createProductsView } from './views/productsView.js';

export const APP_VERSION = '0.3.0';

const TABS = ['register', 'inventory', 'products'];
const HOME = 'register';

const app = {
  today: D.todayISO(),
  inventory: [],
  tab: HOME,
  scroll: {}, // 탭별 스크롤 위치
  updateReady: false,
  exitHintUntil: 0,
};

/* ------------------------------------------------------------------ */
/* 화면들이 같이 쓰는 도구 (ctx)                                          */
/* ------------------------------------------------------------------ */

const ctx = {
  repo: StorageRepo,
  getToday: () => app.today,
  getInventory: () => app.inventory,
  /** 재고를 다시 읽고 모든 화면을 갱신 */
  async refreshAll() {
    app.inventory = await StorageRepo.listInventory();
    views.register.render();
    views.inventory.render();
    if (app.tab === 'products') await views.products.render();
  },
  showTab,
  onScannerToggle: () => nav?.sync(),
  onDialogClosed: () => maybeApplyUpdate(),
  onRegistered: () => setTimeout(maybeApplyUpdate, 1500), // 등록 알림을 잠깐 보여 준 뒤
};

const views = {};
let nav = null;

/* ------------------------------------------------------------------ */
/* 탭 전환                                                               */
/* ------------------------------------------------------------------ */

function showTab(name, { section } = {}) {
  if (!TABS.includes(name)) name = HOME;
  if (name !== app.tab) app.scroll[app.tab] = window.scrollY;
  const changed = name !== app.tab;
  app.tab = name;

  for (const t of TABS) $(`tab-${t}`).hidden = t !== name;
  document.querySelectorAll('#bottom-nav [data-tab]').forEach((b) => {
    const on = b.dataset.tab === name;
    b.classList.toggle('is-active', on);
    if (on) b.setAttribute('aria-current', 'page');
    else b.removeAttribute('aria-current');
  });
  nav?.replaceUrl(`#${name}`);

  if (name === 'products') views.products.render();
  if (name === 'inventory' && section) {
    views.inventory.expandSection(section);
  } else if (changed) {
    window.scrollTo(0, app.scroll[name] ?? 0);
  }
  if (name !== HOME && views.register.isScannerOpen()) views.register.closeScanner();
  nav?.sync();
}

/* ------------------------------------------------------------------ */
/* 뒤로가기                                                              */
/* ------------------------------------------------------------------ */

function handleBack() {
  // 1) 열린 창 닫기 (크롬은 보통 스스로 닫지만, 아닌 브라우저 대비)
  const dialog = document.querySelector('dialog[open]');
  if (dialog) {
    dialog.close();
    return;
  }
  // 2) 카메라 화면 닫기
  if (views.register.isScannerOpen()) {
    views.register.closeScanner();
    return;
  }
  // 3) 다른 탭 → 홈
  if (app.tab !== HOME) {
    showTab(HOME);
    return;
  }
  // 4) 홈 → 한 번 더 누르면 종료
  if (Date.now() < app.exitHintUntil) {
    window.history.back();
    return;
  }
  app.exitHintUntil = Date.now() + 2000;
  toast('한 번 더 누르면 종료됩니다', { duration: 2000 });
}

/* ------------------------------------------------------------------ */
/* 설정: 백업 · 복원                                                      */
/* ------------------------------------------------------------------ */

async function openSettings() {
  try {
    const [products, inventory] = await Promise.all([StorageRepo.listProducts(), StorageRepo.listInventory()]);
    $('stat-products').textContent = String(products.length);
    $('stat-items').textContent = String(inventory.length);
    $('stat-qty').textContent = String(inventory.reduce((sum, it) => sum + it.quantity, 0));
  } catch (err) {
    handleError(err);
  }
  const engine = getScannerEngineInfo();
  $('app-info').textContent =
    `버전 ${APP_VERSION} · ${platform.isAndroid ? 'Android' : platform.isIOS ? 'iOS' : '기타'}` +
    `${platform.isStandalone ? ' · 앱 모드' : ''} · 인식 엔진: ${engine.lastUsed ?? engine.expected}`;
  const dialog = $('settings-dialog');
  if (!dialog.open) dialog.showModal();
}

async function onExport() {
  try {
    const data = await StorageRepo.exportAll();
    const filename = `mart-backup-${D.todayISO()}.json`;
    await saveTextFile(filename, JSON.stringify(data, null, 2));
    toast(`백업 파일을 저장했습니다 (${filename})`, { type: 'success' });
  } catch (err) {
    handleError(err, '백업 파일을 만들지 못했습니다.');
  }
}

async function onImportFile() {
  const input = $('import-file');
  const file = input.files?.[0];
  input.value = '';
  if (!file) return;
  try {
    const text = await readTextFile(file);
    let parsed;
    try {
      parsed = JSON.parse(text);
    } catch {
      toast('JSON 파일을 읽을 수 없습니다.', { type: 'error' });
      return;
    }
    const nP = Array.isArray(parsed?.products) ? parsed.products.length : 0;
    const nI = Array.isArray(parsed?.inventory) ? parsed.inventory.length : 0;
    const when = typeof parsed?.exportedAt === 'string' ? parsed.exportedAt.slice(0, 10) : '날짜 미상';
    const ok = window.confirm(
      `백업 파일(${when})의 상품 ${nP}개, 재고 ${nI}건으로 현재 데이터를 바꿉니다.\n` +
        `현재 데이터: 상품 ${$('stat-products').textContent}개, 재고 ${$('stat-items').textContent}건\n\n계속할까요?`,
    );
    if (!ok) return;
    const result = await StorageRepo.importAll(parsed);
    await ctx.refreshAll();
    await openSettings();
    toast(`복원 완료: 상품 ${result.products}개, 재고 ${result.inventory}건`, { type: 'success' });
  } catch (err) {
    handleError(err, '백업 파일을 불러오지 못했습니다.');
  }
}

/* ------------------------------------------------------------------ */
/* 자동 업데이트 · 자정 넘김                                               */
/* ------------------------------------------------------------------ */

function isBusy() {
  return Boolean(views.register.isBusy() || document.querySelector('dialog[open]') || isScanning());
}

/** 새 버전이 받아져 있으면, 입력 중이 아닐 때 바로 새로고침해서 적용 */
function maybeApplyUpdate() {
  if (!app.updateReady || isBusy()) return;
  app.updateReady = false;
  window.location.reload();
}

function checkDateRollover() {
  const t = D.todayISO();
  if (t === app.today) return;
  app.today = t;
  views.register.onDateRollover();
  views.inventory.onDateRollover();
}

/* ------------------------------------------------------------------ */
/* 시작                                                                 */
/* ------------------------------------------------------------------ */

async function init() {
  initToast();
  views.register = createRegisterView(ctx);
  views.inventory = createInventoryView(ctx);
  views.products = createProductsView(ctx);

  // 하단 탭
  $('bottom-nav').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-tab]');
    if (!b) return;
    if (b.dataset.tab === app.tab) window.scrollTo({ top: 0, behavior: 'smooth' });
    else showTab(b.dataset.tab);
  });

  // 키보드가 올라오면 하단 탭 숨김 (입력 공간 확보)
  onVirtualKeyboard((open) => document.body.classList.toggle('keyboard-open', open));

  // 설정
  $('btn-settings').addEventListener('click', openSettings);
  $('btn-export').addEventListener('click', onExport);
  $('import-file').addEventListener('change', onImportFile);
  const settings = $('settings-dialog');
  settings.addEventListener('click', (e) => {
    if (e.target === settings) settings.close();
  });
  settings.addEventListener('close', () => maybeApplyUpdate());

  // 뒤로가기: 홈 1칸, 다른 탭·카메라 화면 2칸 보호
  nav = createBackNavigation({
    wantedDepth: () => (app.tab !== HOME || views.register.isScannerOpen() ? 2 : 1),
    onBack: handleBack,
  });

  onAppVisible(() => {
    checkDateRollover();
    checkForAppUpdate(); // 백그라운드에서 돌아올 때 새 버전 확인
    maybeApplyUpdate();
  });
  onAppHidden(() => {
    if (isScanning()) views.register.closeScanner();
  });
  setInterval(checkDateRollover, 60 * 1000);

  try {
    await ctx.refreshAll();
  } catch (err) {
    handleError(err);
  }
  showTab(window.location.hash.slice(1) || HOME);

  requestPersistentStorage();
  registerServiceWorker('sw.js', {
    // 새 버전이 받아지면: 입력 중이 아니면 바로 적용, 입력 중이면 등록·초기화 후 적용
    onUpdated: () => {
      app.updateReady = true;
      if (isBusy()) {
        toast('새 버전이 있습니다. 입력을 마치면 자동으로 적용됩니다.', {
          action: '지금 적용',
          onAction: () => window.location.reload(),
          duration: 6000,
        });
      } else {
        maybeApplyUpdate();
      }
    },
  });
  // 첫 스캔 대기 시간을 줄이기 위해 여유 있을 때 스캐너 라이브러리를 미리 불러둔다
  const idle = window.requestIdleCallback ?? ((fn) => setTimeout(fn, 1500));
  idle(() => preloadScanner());
  document.documentElement.dataset.ready = 'true';
}

init();
