// 화면 E2E 테스트: 안드로이드 폰(Pixel 7) 크기의 크로미움에서 실제 앱을 조작한다.
//   npm run test:e2e
// 스크린샷은 SCREENSHOT_DIR 환경변수가 있으면 그 폴더에 저장한다.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdtemp, readFile, writeFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from '../../scripts/serve.js';
import * as D from '../../js/dateUtil.js';

const require = createRequire(import.meta.url);
const { chromium, devices } = require('playwright');

const SHOTS = process.env.SCREENSHOT_DIR;
const START_PAGE = 'data:text/html,<title>start</title>start';

let server;
let baseUrl;
let browser;
let context;
let page;
let workDir;
const errors = [];

const today = D.todayISO();
const day = (n) => D.addDays(today, n);
const yymmdd = (iso) => iso.slice(2).replace(/-/g, '');
/** 카드·선택 창에 보이는 짧은 날짜 (올해면 MM/DD) */
const short = (iso) => (iso.slice(0, 4) === today.slice(0, 4) ? iso.slice(5).replace('-', '/') : iso.replace(/-/g, '/'));

/** v1(바코드 포함) 시절 데이터 — 자동 변환 확인용 */
function v1Data() {
  return {
    products: [
      { id: 'p1', barcode: '8801043014809', name: '신라면', updatedAt: '2026-11-30T01:00:00.000Z' },
      { id: 'p2', barcode: '8801043000000', name: '신라면 ', updatedAt: '2026-12-01T01:00:00.000Z' },
      { id: 'p3', barcode: null, name: '두부', updatedAt: '2026-11-30T01:00:00.000Z' },
    ],
    inventory: [
      { id: 'i1', productId: 'p1', productName: '신라면', barcode: '8801043014809', expiryDate: day(10), quantity: 2, createdAt: '2026-11-30T01:00:00.000Z' },
      { id: 'i2', productId: 'p2', productName: '신라면', barcode: '8801043000000', expiryDate: day(10), quantity: 3, createdAt: '2026-12-01T01:00:00.000Z' },
      { id: 'i3', productId: 'p1', productName: '신라면', barcode: '8801043014809', expiryDate: day(2), quantity: 1, createdAt: '2026-11-30T02:00:00.000Z' },
      { id: 'i4', productId: 'p3', productName: '두부', barcode: null, expiryDate: day(5), quantity: 4, createdAt: '2026-11-30T03:00:00.000Z' },
    ],
  };
}

before(async () => {
  workDir = await mkdtemp(join(tmpdir(), 'mart-e2e-'));
  server = createServer();
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  baseUrl = `http://localhost:${server.address().port}/`;
  browser = await chromium.launch();
  context = await browser.newContext({ ...devices['Pixel 7'], locale: 'ko-KR', acceptDownloads: true });
  page = await context.newPage();
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(`console: ${m.text()}`);
  });
  // 앱 이전 페이지를 하나 두어 "뒤로가기로 앱 종료"를 확인할 수 있게 한다
  await page.goto(START_PAGE);
  await page.goto(baseUrl);
  await page.waitForSelector('html[data-ready="true"]');
});

after(async () => {
  await browser?.close();
  await new Promise((r) => server?.close(r));
});

/* ---------------- 도우미 ---------------- */

async function reload() {
  await page.reload();
  await page.waitForSelector('html[data-ready="true"]');
}

const currentTab = () => page.$eval('#bottom-nav [aria-current="page"]', (b) => b.dataset.tab).catch(() => null);
const tab = (name) => page.click(`#bottom-nav button[data-tab="${name}"]`);

async function waitToast(text) {
  await page.waitForFunction(
    (t) => !document.getElementById('toast').hidden && document.getElementById('toast-text').textContent.includes(t),
    text,
  );
  return page.textContent('#toast-text');
}

/** 등록 완료 팝업 번호 (등록할 때마다 1씩 늘어남) */
const doneSeq = (p = page) => p.$eval('#register-done', (el) => Number(el.dataset.seq || 0));

/** 등록 완료 팝업이 새로 떴는지 기다린다 (prevSeq: 등록 전 번호) → 팝업 글자 */
async function waitDone(p, prevSeq, text) {
  await p.waitForFunction(
    ([s, t]) => {
      const el = document.getElementById('register-done');
      return Number(el.dataset.seq || 0) > s && el.textContent.includes(t);
    },
    [prevSeq, text],
  );
  return p.textContent('#register-done');
}

/** 재고 현황 상품 카드 (화면 순서, 접힌 구역 포함) */
function cards() {
  return page.$$eval('#inventory-list li[data-product]', (lis) =>
    lis.map((li) => ({
      product: li.dataset.product,
      section: li.closest('section').id,
      visible: !li.closest('ul').hidden,
      name: li.querySelector('p').textContent,
      badge: li.querySelector('.badge').textContent,
      badgeClass: li.querySelector('.badge').className,
      total: Number(li.querySelector('.qty-value').textContent),
      lots: [...li.querySelectorAll('.lot-chip')].map((c) => [c.dataset.date, Number(c.dataset.qty)]),
      lotText: [...li.querySelectorAll('.lot-chip')].map((c) => c.textContent),
      buttons: [...li.querySelectorAll('button')].map((b) => b.textContent),
    })),
  );
}

const cardBy = async (name) => (await cards()).find((c) => c.name === name);

async function clickCard(name, action) {
  const c = await cardBy(name);
  assert.ok(c, `${name} 카드 없음`);
  if (!c.visible) await page.click(`#inventory-list .section-toggle[data-toggle="${c.section.replace('sec-', '')}"]`);
  await page.click(`li[data-product="${c.product}"] button[data-action="${action}"]`);
}

/** 카테고리·품목별 카드 (화면 순서) */
function catalogCards() {
  return page.$$eval('#catalog-list li[data-product]', (lis) =>
    lis.map((li) => ({
      product: li.dataset.product,
      name: li.querySelector('p').textContent,
      category: li.querySelector('.cat-badge').textContent,
      total: Number(li.querySelector('.qty-value').textContent),
      lots: [...li.querySelectorAll('.lot-chip')].map((c) => [c.dataset.date, Number(c.dataset.qty)]),
      buttons: [...li.querySelectorAll('button')].map((b) => b.textContent),
    })),
  );
}

/** 카테고리 필터 버튼: [이름, 상품 수, 눌림] */
const filterChips = () =>
  page.$$eval('#catalog-filter button', (bs) =>
    bs.map((b) => [b.firstChild.textContent, b.querySelector('.filter-count').textContent, b.getAttribute('aria-pressed')]),
  );

/** 재고 현황 보기 전환: 'expiry' | 'catalog' */
const viewMode = (m) => page.click(`#inventory-modes [data-mode="${m}"]`);
const activeMode = () => page.$eval('#inventory-modes [aria-selected="true"]', (b) => b.dataset.mode);

const sectionOpen = () =>
  page.$$eval('#inventory-list .section-toggle', (bs) =>
    Object.fromEntries(bs.map((b) => [b.dataset.toggle, b.getAttribute('aria-expanded') === 'true'])),
  );

/** 선택 창 목록 줄: [배지, 날짜, 수량] */
const sheetRows = (listId) =>
  page.$$eval(`#${listId} .pick-row`, (rows) =>
    rows.map((r) => [r.querySelector('.badge').textContent, ...[...r.querySelectorAll('.min-w-0 > span')].map((s) => s.textContent)]),
  );

async function typeExpiry(iso, input = '#expiry') {
  await page.click(input);
  await page.type(input, yymmdd(iso));
}

const quick = (label, root = '#quick-dates') => page.click(`${root} button:text-is("${label}")`);

/** 상품명으로 등록. expiry: 'default'(오늘) | ISO(6자리 타이핑) | { quick: [...] } */
async function register(name, expiry = 'default', qtyPlus = 0) {
  if ((await currentTab()) !== 'register') await tab('register');
  await page.fill('#name', name);
  await page.press('#name', 'Escape');
  if (typeof expiry === 'string' && expiry !== 'default') await typeExpiry(expiry);
  if (expiry?.quick) for (const q of expiry.quick) await quick(q);
  for (let i = 0; i < qtyPlus; i++) await page.click('#qty-controls button[data-qty="1"]');
  const seq = await doneSeq();
  await page.click('#btn-submit');
  await waitDone(page, seq, name.replace(/\s+/g, ' ').trim()); // 팝업에는 정리된 이름 (앞뒤·연속 공백 정리)
}

async function dragDial(px, root = '#date-dial') {
  const box = await page.locator(`${root} .dial-window`).boundingBox();
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + px / 2, y, { steps: 6 });
  await page.mouse.move(x + px, y, { steps: 6 });
  await page.mouse.up();
}

/** 저장소에 직접 넣기 (화면에서는 못 넣는 과거 날짜 재고 준비용) */
async function seedStock(name, expiryDate, quantity = 1) {
  await page.evaluate(
    async ([n, e, q]) => {
      const { StorageRepo } = await import('./js/storage.js');
      await StorageRepo.registerStock({ name: n, expiryDate: e, quantity: q });
    },
    [name, expiryDate, quantity],
  );
}

/* ---------------- 바코드 제거 · 자동 변환 ---------------- */

test('예전(v1, 바코드 포함) 데이터 자동 변환: 바코드 삭제, 같은 이름 제품 합치기, v1 원본 보관', async () => {
  const ctx2 = await browser.newContext({ ...devices['Pixel 7'] });
  const p2 = await ctx2.newPage();
  await p2.goto(`${baseUrl}manifest.webmanifest`); // 같은 주소에서 앱을 열기 전에 v1 데이터 심기
  const v1 = v1Data();
  await p2.evaluate((d) => {
    localStorage.setItem('martExpiry.v1.products', JSON.stringify(d.products));
    localStorage.setItem('martExpiry.v1.inventory', JSON.stringify(d.inventory));
  }, v1);
  await p2.goto(baseUrl);
  await p2.waitForSelector('html[data-ready="true"]');
  const stored = await p2.evaluate(() => ({
    products: JSON.parse(localStorage.getItem('martExpiry.v2.products')),
    inventory: JSON.parse(localStorage.getItem('martExpiry.v2.inventory')),
    v1Kept: localStorage.getItem('martExpiry.v1.inventory') !== null,
  }));
  assert.deepEqual(stored.products.map((p) => p.name).sort(), ['두부', '신라면']);
  assert.ok(stored.products.every((p) => !('barcode' in p)));
  assert.ok(stored.inventory.every((i) => !('barcode' in i)));
  assert.equal(stored.inventory.find((i) => i.expiryDate === day(10)).quantity, 5, '같은 날짜 2+3');
  assert.equal(stored.v1Kept, true);

  await p2.click('#bottom-nav button[data-tab="inventory"]');
  const shin = await p2.$eval('#inventory-list li[data-product]', (li) => li.querySelector('p').textContent);
  assert.equal(shin, '신라면');
  assert.equal(await p2.locator('#inventory-list li[data-product]').count(), 2, '신라면 카드는 하나');
  await ctx2.close();
});

test('카테고리가 없는 예전(0.4.0) 데이터: 앱을 열면 모든 제품이 식품으로 자동 보정', async () => {
  const ctx2 = await browser.newContext({ ...devices['Pixel 7'] });
  const p2 = await ctx2.newPage();
  await p2.goto(`${baseUrl}manifest.webmanifest`);
  await p2.evaluate(
    ([d5, d9]) => {
      localStorage.setItem(
        'martExpiry.v2.products',
        JSON.stringify([
          { id: 'p1', name: '빙그레)바나나맛 우유', updatedAt: '2026-12-01T00:00:00.000Z' },
          { id: 'p2', name: '두부', updatedAt: '2026-12-02T00:00:00.000Z' },
        ]),
      );
      localStorage.setItem(
        'martExpiry.v2.inventory',
        JSON.stringify([
          { id: 'i1', productId: 'p1', productName: '빙그레)바나나맛 우유', expiryDate: d5, quantity: 2, createdAt: '2026-12-01T00:00:00.000Z' },
          { id: 'i2', productId: 'p2', productName: '두부', expiryDate: d9, quantity: 1, createdAt: '2026-12-02T00:00:00.000Z' },
        ]),
      );
    },
    [day(5), day(9)],
  );
  await p2.goto(baseUrl);
  await p2.waitForSelector('html[data-ready="true"]');
  const stored = await p2.evaluate(() => JSON.parse(localStorage.getItem('martExpiry.v2.products')));
  assert.deepEqual(stored.map((p) => [p.name, p.category]), [['빙그레)바나나맛 우유', '식품'], ['두부', '식품']]);
  await p2.click('#bottom-nav button[data-tab="inventory"]');
  await p2.click('#inventory-modes [data-mode="catalog"]');
  assert.deepEqual(await p2.$$eval('#catalog-list .cat-badge', (bs) => bs.map((b) => b.textContent)), ['식품', '식품']);
  await ctx2.close();
});

test('첫 화면: 바코드 칸·스캔 버튼 없음, 상품명 → 유통기한 → 수량 → 등록, 요약 현황판(상품 수)', async () => {
  assert.equal(await currentTab(), 'register');
  assert.equal(await page.$('#barcode'), null);
  assert.equal(await page.$('#btn-scan'), null);
  assert.equal(await page.$('script[src*="html5-qrcode"]'), null);
  const order = await page.evaluate(() =>
    ['name', 'expiry', 'date-dial', 'quick-dates', 'qty-controls', 'btn-submit'].map(
      (id) => document.getElementById(id).getBoundingClientRect().top,
    ),
  );
  assert.deepEqual(order, [...order].sort((a, b) => a - b));
  assert.equal(await page.inputValue('#expiry'), today);
  const summary = await page.$$eval('#summary-cards button', (bs) => bs.map((b) => b.textContent.replace(/\s+/g, '')));
  assert.deepEqual(summary, ['만료0건', '당일0건', '임박0건', '여유0건']);
});

test('새 상품 등록: "새 상품" 안내 → 6자리 날짜 → 수량 → 등록', async () => {
  await page.fill('#name', '신라면');
  await page.waitForFunction(() => document.getElementById('name-hint').textContent.includes('새 상품'));
  await page.press('#name', 'Enter');
  await typeExpiry(day(5));
  await page.click('#qty-controls button[data-qty="5"]');
  const seq = await doneSeq();
  await page.click('#btn-submit');
  await waitDone(page, seq, '신라면');
  assert.equal(await page.textContent('#register-done-name'), '신라면');
  assert.equal(await page.textContent('#register-done-detail'), `${day(5)} (${D.weekdayKo(day(5))}) · D-5 · 6개`);
  assert.equal(await page.inputValue('#expiry'), today, '초기화 후 다시 오늘');
});

test('새로고침 후에도 유지', async () => {
  await reload();
  await tab('inventory');
  if (!(await sectionOpen()).ok) await page.click('#inventory-list .section-toggle[data-toggle="ok"]');
  assert.equal((await cardBy('신라면')).total, 6);
  await tab('register');
});

test('등록된 상품: 초성 자동완성 선택 + "등록된 상품" 안내', async () => {
  await page.fill('#name', 'ㅅㄹ');
  await page.waitForSelector('#suggestions li');
  await page.click('#suggestions li:has-text("신라면")');
  assert.equal(await page.inputValue('#name'), '신라면');
  assert.match(await page.textContent('#name-hint'), /등록된 상품/);
  await page.fill('#name', '신라면');
  await page.waitForFunction(() => document.getElementById('name-hint').textContent.includes('등록된 상품'));
  await page.click('#btn-reset');
});

test('누적 버튼과 다이얼(오늘 이전 불가)', async () => {
  await quick('+7일');
  for (let i = 0; i < 3; i++) await quick('+1일');
  assert.equal(await page.inputValue('#expiry'), day(10));
  await quick('오늘');
  assert.equal(await page.inputValue('#expiry'), today);
  await dragDial(34 * 3);
  assert.equal(await page.inputValue('#expiry'), today, '과거 방향은 오늘에서 멈춤');
  await dragDial(-34 * 2);
  assert.equal(await page.inputValue('#expiry'), day(2));
  assert.equal(await page.isDisabled('#date-dial .dial-step[aria-label="하루 빼기"]'), false);
  await page.click('#btn-reset');
  assert.equal(await page.isDisabled('#date-dial .dial-step[aria-label="하루 빼기"]'), true);
});

test('과거 날짜 직접 입력은 "만료된 날짜" 안내 후 등록 차단', async () => {
  await page.fill('#name', '새우깡');
  await page.press('#name', 'Escape');
  await typeExpiry(day(-1));
  assert.match(await page.textContent('#expiry-hint'), /이미 만료된 날짜입니다/);
  await page.click('#btn-submit');
  await waitToast('이미 만료된 날짜입니다');
  await page.click('#btn-reset');
});

/* ---------------- 등록 완료 팝업 (따로 연 창에서: 위 재고 데이터에 영향 없음) ---------------- */

async function openFreshPage() {
  const ctx2 = await browser.newContext({ ...devices['Pixel 7'], locale: 'ko-KR' });
  const p2 = await ctx2.newPage();
  p2.on('pageerror', (e) => errors.push(`pageerror(팝업): ${e.message}`));
  await p2.goto(baseUrl);
  await p2.waitForSelector('html[data-ready="true"]');
  return { ctx2, p2 };
}

async function registerOn(p2, name, quickLabels = [], qtyPlus5 = 0) {
  await p2.fill('#name', name);
  await p2.press('#name', 'Escape');
  for (const q of quickLabels) await p2.click(`#quick-dates button:text-is("${q}")`);
  for (let i = 0; i < qtyPlus5; i++) await p2.click('#qty-controls button[data-qty="5"]');
  const seq = await doneSeq(p2);
  await p2.click('#btn-submit');
  return waitDone(p2, seq, name);
}

const doneState = (p2) =>
  p2.$eval('#register-done', (el) => ({ hidden: el.hidden, gone: el.classList.contains('is-gone'), fading: el.classList.contains('is-fading') }));

test('등록 완료 팝업: 유통기한~수량 영역에 "등록 완료"·상품명·유통기한·수량, 상품명 칸은 가리지 않음, 1초 뒤 사라짐', async () => {
  const { ctx2, p2 } = await openFreshPage();
  try {
    await registerOn(p2, '빙그레)바나나맛 우유', ['+7일'], 1);
    const shownAt = Date.now();
    assert.equal(await p2.textContent('#register-done .reg-done-title'), '등록 완료');
    assert.equal(await p2.textContent('#register-done-name'), '빙그레)바나나맛 우유');
    assert.equal(await p2.textContent('#register-done-detail'), `${day(7)} (${D.weekdayKo(day(7))}) · D-7 · 6개`);
    assert.equal(await p2.isVisible('#register-done-merged'), false);
    assert.equal(await p2.isVisible('#toast'), false, '성공은 작은 알림 대신 팝업으로');

    // 크기는 나타나는 효과(살짝 커지기)와 상관없는 배치 값으로 잰다
    const layout = await p2.evaluate(() => {
      const $ = (id) => document.getElementById(id);
      const r = (id) => $(id).getBoundingClientRect();
      const name = r('name');
      const hit = document.elementFromPoint(name.left + name.width / 2, name.top + name.height / 2);
      const done = $('register-done');
      const lower = $('register-lower');
      return {
        nameOnTop: hit?.id === 'name',
        coversLower: done.offsetParent === lower && done.offsetTop === 0 && done.offsetHeight === lower.offsetHeight && done.offsetWidth === lower.offsetWidth,
        lower: r('register-lower'),
        hint: r('name-hint'),
        expiry: r('expiry'),
        qty: r('qty-controls'),
        submit: r('btn-submit'),
      };
    });
    assert.equal(layout.nameOnTop, true, '팝업이 떠 있어도 상품명 칸은 그대로 보이고 눌림');
    assert.equal(layout.coversLower, true, '팝업 = 유통기한~수량 묶음 크기');
    assert.ok(layout.lower.top >= layout.hint.bottom, '상품명 칸·안내 줄 아래부터');
    assert.ok(layout.lower.top <= layout.expiry.top && layout.lower.bottom >= layout.qty.bottom, '유통기한 ~ 수량 영역을 덮음');
    assert.ok(layout.lower.bottom <= layout.submit.top, '[등록] 버튼은 덮지 않음');

    if (Date.now() - shownAt < 700) assert.equal((await doneState(p2)).hidden, false, '아직 떠 있음');
    await p2.waitForSelector('#register-done', { state: 'hidden', timeout: 4000 });
    const elapsed = Date.now() - shownAt;
    assert.ok(elapsed >= 700 && elapsed <= 2500, `약 1초 뒤 사라짐 (${elapsed}ms)`);
  } finally {
    await ctx2.close();
  }
});

test('등록 완료 팝업: 상품명 칸을 누르면 1초 전이라도 바로 닫히고 바로 입력 가능, 같은 날짜 합치기는 총 수량 표시', async () => {
  const { ctx2, p2 } = await openFreshPage();
  try {
    await registerOn(p2, '삼립)단팥호빵', ['+1일']);
    await p2.waitForSelector('#register-done', { state: 'hidden', timeout: 4000 });
    await registerOn(p2, '삼립)단팥호빵', ['+1일'], 1);
    assert.equal(await p2.textContent('#register-done-merged'), '같은 유통기한 재고와 합침 → 총 7개');
    assert.equal(await p2.textContent('#register-done-detail'), `${day(1)} (${D.weekdayKo(day(1))}) · 임박 D-1 · 6개`);

    await p2.tap('#name'); // 손가락으로 상품명 칸 누르기
    assert.deepEqual(await doneState(p2), { hidden: true, gone: false, fading: false }, '타이머를 기다리지 않고 애니메이션 없이 바로');
    await p2.keyboard.type('ㅅㄹ');
    assert.equal(await p2.inputValue('#name'), 'ㅅㄹ');
  } finally {
    await ctx2.close();
  }
});

test('등록 완료 팝업: 팝업을 누르면 바로 사라지고, 그 아래 버튼(+1일)은 눌리지 않음', async () => {
  const { ctx2, p2 } = await openFreshPage();
  try {
    await registerOn(p2, '풀무원)두부');
    const box = await p2.locator('#quick-dates button:text-is("+1일")').boundingBox();
    await p2.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2); // 팝업 위, +1일 버튼 자리
    const st = await doneState(p2);
    assert.ok(st.hidden || st.gone, '누르는 순간 안 보임');
    await p2.waitForSelector('#register-done', { state: 'hidden', timeout: 1000 });
    assert.equal(await p2.inputValue('#expiry'), today, '아래 +1일 버튼은 눌리지 않음');
    assert.notEqual(await p2.evaluate(() => document.activeElement?.id), 'expiry');

    // 다른 탭으로 가면 바로 닫힘
    await registerOn(p2, '풀무원)두부');
    await p2.click('#bottom-nav button[data-tab="inventory"]');
    assert.equal((await doneState(p2)).hidden, true);
  } finally {
    await ctx2.close();
  }
});

test('재고 준비: 같은 상품 다른 유통기한, 당일, 여유, 만료(저장소에 직접)', async () => {
  await register('신라면', { quick: ['+1일', '+1일', '+1일'] }); // 신라면: D-3(1) + D-5(6)
  await register('서울우유 1L'); // 당일
  await register('비비고)고기만두', { quick: ['+7일'] }, 2); // D-7, 3개
  await register('새우깡', day(10)); // 여유 1개
  await seedStock('새우깡', day(-1), 2); // 만료 2개 → 새우깡 카드는 만료 구역
  await register('진라면', day(4));
  await register('진라면', day(6), 1);
  await reload();
  const s = (k) => page.$eval(`#summary-cards [data-section="${k}"]`, (b) => b.textContent.replace(/\s+/g, ''));
  assert.equal(await s('expired'), '만료1건');
  assert.equal(await s('today'), '당일1건');
  assert.equal(await s('soon'), '임박1건');
  assert.equal(await s('ok'), '여유2건');
  assert.equal(await page.textContent('#summary-total'), '전체 5개 상품');
});

test('재고 현황: 같은 상품은 카드 하나, 가장 이른 유통기한으로 구역 판정, 날짜별 수량 표시', async () => {
  await tab('inventory');
  const list = await cards();
  assert.deepEqual(
    list.map((c) => [c.name, c.section, c.badge, c.total]),
    [
      ['새우깡', 'sec-expired', '만료 D+1', 3],
      ['서울우유 1L', 'sec-today', '당일', 1],
      ['신라면', 'sec-soon', '임박 D-3', 7],
      ['진라면', 'sec-ok', 'D-4', 3],
      ['비비고)고기만두', 'sec-ok', 'D-7', 3],
    ],
  );
  assert.equal(list.filter((c) => c.name === '신라면').length, 1, '신라면 카드는 하나');
  const shin = await cardBy('신라면');
  assert.deepEqual(shin.lots, [[day(3), 1], [day(5), 6]], '날짜 오름차순');
  assert.deepEqual(shin.lotText, [`${short(day(3))} (1개)`, `${short(day(5))} (6개)`]);
  assert.deepEqual(shin.buttons, ['수정', '폐기/완료']);
  assert.deepEqual((await cardBy('새우깡')).lots, [[day(-1), 2], [day(10), 1]]);
  assert.match(await page.textContent('#inventory-total'), /상품 5개/);
});

test('요약 현황판 카드 → 재고 현황 해당 구역 펼침', async () => {
  await tab('register');
  await page.click('#summary-cards [data-section="ok"]');
  assert.equal(await currentTab(), 'inventory');
  assert.equal((await sectionOpen()).ok, true);
});

test('[수정] 유통기한 1개: 고르기 없이 바로 수정 폼', async () => {
  await clickCard('비비고)고기만두', 'edit');
  await page.waitForSelector('#inv-edit-dialog[open]');
  assert.equal(await page.isVisible('#inv-pick-step'), false);
  assert.equal(await page.isVisible('#inv-edit-form'), true);
  assert.equal(await page.isVisible('#inv-edit-back'), false);
  assert.equal(await page.textContent('#inv-edit-qty'), '3');
  await page.click('#inv-edit-qty-controls button[data-qty="1"]');
  await quick('+1일', '#inv-edit-quick');
  await page.click('#inv-edit-save');
  await waitToast(`비비고)고기만두 수정: ${day(8)} 4개`);
  assert.deepEqual((await cardBy('비비고)고기만두')).lots, [[day(8), 4]]);
});

test('[수정] 유통기한 2개 이상: 고르기 창 → 수정 폼 (뒤로 고르기), 같은 날짜로 바꾸면 합쳐지고 구역 이동', async () => {
  await clickCard('신라면', 'edit');
  await page.waitForSelector('#inv-edit-dialog[open]');
  assert.equal(await page.isVisible('#inv-pick-step'), true);
  assert.equal(await page.isVisible('#inv-edit-form'), false);
  assert.deepEqual(await sheetRows('inv-pick-list'), [
    ['임박 D-3', `${short(day(3))} (${D.weekdayKo(day(3))})`, '1개'],
    ['D-5', `${short(day(5))} (${D.weekdayKo(day(5))})`, '6개'],
  ]);

  await page.click(`#inv-pick-list button[data-pick-id]:has-text("${short(day(5))}")`);
  assert.equal(await page.isVisible('#inv-edit-form'), true);
  assert.equal(await page.isVisible('#inv-edit-back'), true);
  assert.equal(await page.inputValue('#inv-edit-expiry'), day(5));
  await page.click('#inv-edit-back');
  assert.equal(await page.isVisible('#inv-pick-step'), true);

  await page.click(`#inv-pick-list button[data-pick-id]:has-text("${short(day(3))}")`);
  assert.equal(await page.inputValue('#inv-edit-expiry'), day(3));
  await quick('+1일', '#inv-edit-quick');
  await quick('+1일', '#inv-edit-quick');
  await page.click('#inv-edit-save');
  assert.match(await waitToast('합쳤습니다'), /신라면 .* 총 7개/);
  const shin = await cardBy('신라면');
  assert.deepEqual(shin.lots, [[day(5), 7]]);
  assert.equal(shin.section, 'sec-ok', '남은 날짜 기준으로 여유 구역으로 이동');
});

test('[폐기/완료] 유통기한 2개 이상: 선택 창에서 만료 항목만 처리 → 창 유지, 카드는 여유로 이동, 되돌리기', async () => {
  await clickCard('새우깡', 'remove');
  await page.waitForSelector('#inv-remove-dialog[open]');
  assert.deepEqual(await sheetRows('inv-remove-list'), [
    ['만료 D+1', `${short(day(-1))} (${D.weekdayKo(day(-1))})`, '2개'],
    ['D-10', `${short(day(10))} (${D.weekdayKo(day(10))})`, '1개'],
  ]);
  assert.match(await page.textContent('#inv-remove-all'), /전체 일괄 폐기 \(2개 항목 · 총 3개\)/);

  await page.click(`#inv-remove-list .pick-row:has-text("만료") button[data-remove-id]`);
  await waitToast(`새우깡 ${day(-1)} 2개 폐기/완료 처리`);
  await page.waitForFunction(() => document.querySelectorAll('#inv-remove-list .pick-row').length === 1);
  assert.equal(await page.isVisible('#inv-remove-dialog'), true, '창은 열린 채 남은 항목만');
  const sae = await cardBy('새우깡');
  assert.equal(sae.section, 'sec-ok');
  assert.equal(sae.badge, 'D-10');

  await page.click('#toast-action'); // 되돌리기
  await waitToast('되돌렸습니다');
  await page.waitForFunction(() => document.querySelectorAll('#inv-remove-list .pick-row').length === 2);
  assert.equal((await cardBy('새우깡')).section, 'sec-expired');

  await page.click(`#inv-remove-list .pick-row:has-text("만료") button[data-remove-id]`);
  await page.waitForFunction(() => document.querySelectorAll('#inv-remove-list .pick-row').length === 1);
  await page.click(`#inv-remove-list button[data-remove-id]`); // 마지막 항목 → 창 자동 닫힘
  await page.waitForFunction(() => !document.getElementById('inv-remove-dialog').open);
  assert.equal(await cardBy('새우깡'), undefined);
});

test('[폐기/완료] 전체 일괄 폐기 (확인창) → 되돌리기', async () => {
  await clickCard('진라면', 'remove');
  await page.waitForSelector('#inv-remove-dialog[open]');
  page.once('dialog', (d) => {
    assert.match(d.message(), /유통기한 2개 항목, 총 3개/);
    d.accept();
  });
  await page.click('#inv-remove-all');
  await waitToast('진라면 전체 3개 (2개 항목) 폐기/완료 처리');
  assert.equal(await page.isVisible('#inv-remove-dialog'), false);
  assert.equal(await cardBy('진라면'), undefined);
  await page.click('#toast-action');
  await waitToast('되돌렸습니다');
  assert.deepEqual((await cardBy('진라면')).lots, [[day(4), 1], [day(6), 2]]);
});

test('[폐기/완료] 유통기한 1개: 지금처럼 바로 처리 + 되돌리기', async () => {
  await clickCard('서울우유 1L', 'remove');
  await waitToast('서울우유 1L');
  assert.equal(await page.isVisible('#inv-remove-dialog'), false, '선택 창 없이 바로');
  assert.equal(await cardBy('서울우유 1L'), undefined);
  await page.click('#toast-action');
  await waitToast('되돌렸습니다');
  assert.ok(await cardBy('서울우유 1L'));
});

/* ---------------- 재고 현황: 검색 · 카테고리·품목별 ---------------- */

test('재고 현황 검색: 초성·부분 일치로 바로 걸러짐, 접힌 여유 구역 자동 펼침, 지우면 원래대로', async () => {
  await tab('inventory');
  assert.equal(await activeMode(), 'expiry', '기본은 유통기한별');
  if ((await sectionOpen()).ok) await page.click('#inventory-list .section-toggle[data-toggle="ok"]');
  assert.equal((await sectionOpen()).ok, false, '여유 구역 접힘');
  assert.deepEqual((await cards()).map((c) => c.name), ['서울우유 1L', '진라면', '신라면', '비비고)고기만두']);

  await page.fill('#inventory-search', 'ㅅㄹㅁ');
  let list = await cards();
  assert.deepEqual(list.map((c) => [c.name, c.section, c.visible]), [['신라면', 'sec-ok', true]], '접힌 구역도 자동으로 펼쳐 보여 줌');
  assert.equal(await page.textContent('#inventory-list li mark'), '신라면', '맞는 부분 표시');
  assert.equal(await page.textContent('#inventory-total'), '검색 결과 1개 / 전체 4개');
  assert.equal(await page.isVisible('#sec-today'), false, '결과 없는 구역은 숨김');
  assert.equal(await page.isVisible('#inventory-search-clear'), true);

  await page.fill('#inventory-search', '라면');
  assert.deepEqual((await cards()).map((c) => c.name), ['진라면', '신라면']);
  await page.fill('#inventory-search', 'ㄱㄱ');
  assert.deepEqual((await cards()).map((c) => [c.name, c.total]), [['비비고)고기만두', 4]]);

  await page.fill('#inventory-search', '없는상품');
  assert.equal((await cards()).length, 0);
  assert.equal(await page.textContent('#inventory-noresult'), "'없는상품' 검색 결과가 없습니다.");
  assert.equal(await page.isVisible('#inventory-noresult'), true);

  await page.click('#inventory-search-clear');
  assert.equal(await page.inputValue('#inventory-search'), '');
  list = await cards();
  assert.equal(list.length, 4);
  assert.equal((await sectionOpen()).ok, false, '검색어를 지우면 원래 접힘 상태로');
  assert.equal(await page.textContent('#inventory-total'), '상품 4개');
  assert.equal(await page.isVisible('#inventory-noresult'), false);
});

test('카테고리·품목별: 전체·식품 필터, 상품명 가나다순, 카테고리 배지·총 수량·날짜별 수량, 검색어는 두 보기가 같이 씀', async () => {
  await viewMode('catalog');
  assert.equal(await activeMode(), 'catalog');
  assert.equal(await page.isVisible('#inventory-list'), false);
  assert.equal(await page.isVisible('#inventory-catalog'), true);
  assert.deepEqual(await filterChips(), [
    ['전체', '4', 'true'],
    ['식품', '4', 'false'],
  ]);
  const list = await catalogCards();
  assert.deepEqual(
    list.map((c) => [c.category, c.name, c.total]),
    [
      ['식품', '비비고)고기만두', 4],
      ['식품', '서울우유 1L', 1],
      ['식품', '신라면', 7],
      ['식품', '진라면', 3],
    ],
    '가나다순',
  );
  assert.deepEqual(list.find((c) => c.name === '진라면').lots, [[day(4), 1], [day(6), 2]]);
  assert.deepEqual(list[0].buttons, ['수정', '폐기/완료']);

  await page.click('#catalog-filter button[data-category="식품"]');
  assert.deepEqual((await filterChips()).map((c) => c[2]), ['false', 'true']);
  assert.equal((await catalogCards()).length, 4);

  await page.fill('#inventory-search', 'ㅈㄹㅁ');
  assert.deepEqual((await catalogCards()).map((c) => c.name), ['진라면']);
  assert.deepEqual((await filterChips()).map((c) => c.slice(0, 2)), [['전체', '1'], ['식품', '1']]);
  await viewMode('expiry');
  assert.deepEqual((await cards()).map((c) => c.name), ['진라면'], '유통기한별로 바꿔도 같은 검색어');
  await viewMode('catalog');
  assert.equal(await page.inputValue('#inventory-search'), 'ㅈㄹㅁ');
  await page.click('#inventory-search-clear');
  assert.equal((await catalogCards()).length, 4);
});

test('카테고리·품목별: [수정]·[폐기/완료]는 유통기한별과 같은 동작 (여러 날짜 → 고르기 창, 되돌리기)', async () => {
  const card = async (name) => (await catalogCards()).find((c) => c.name === name);
  const click = async (name, action) =>
    page.click(`#catalog-list li[data-product="${(await card(name)).product}"] button[data-action="${action}"]`);

  // 여러 날짜 [수정] → 고르기 창
  await click('진라면', 'edit');
  await page.waitForSelector('#inv-edit-dialog[open]');
  assert.equal(await page.isVisible('#inv-pick-step'), true);
  assert.equal((await sheetRows('inv-pick-list')).length, 2);
  await page.click('#inv-pick-close');

  // 날짜 1개 [수정] → 바로 수정 폼, 저장하면 카드 수량 바뀜
  await click('비비고)고기만두', 'edit');
  await page.waitForSelector('#inv-edit-dialog[open]');
  assert.equal(await page.isVisible('#inv-edit-form'), true);
  await page.click('#inv-edit-qty-controls button[data-qty="1"]');
  await page.click('#inv-edit-save');
  await waitToast('비비고)고기만두 수정');
  assert.equal((await card('비비고)고기만두')).total, 5);
  await click('비비고)고기만두', 'edit');
  await page.click('#inv-edit-qty-controls button[data-qty="-1"]');
  await page.click('#inv-edit-save');
  await page.waitForFunction(() => !document.getElementById('inv-edit-dialog').open);
  await page.waitForFunction(() => [...document.querySelectorAll('#catalog-list li')].some((li) => li.textContent.includes('고기만두') && li.querySelector('.qty-value').textContent === '4'));

  // 여러 날짜 [폐기/완료] → 선택 창에서 한 항목 처리 → 창 유지, 카드 수량 즉시 반영, 되돌리기
  await click('진라면', 'remove');
  await page.waitForSelector('#inv-remove-dialog[open]');
  await page.click(`#inv-remove-list .pick-row:has-text("${short(day(4))}") button[data-remove-id]`);
  await waitToast(`진라면 ${day(4)} 1개 폐기/완료 처리`);
  await page.waitForFunction(() => document.querySelectorAll('#inv-remove-list .pick-row').length === 1);
  assert.deepEqual((await card('진라면')).lots, [[day(6), 2]]);
  await page.click('#toast-action');
  await waitToast('되돌렸습니다');
  assert.deepEqual((await card('진라면')).lots, [[day(4), 1], [day(6), 2]]);
  await page.click('#inv-remove-close');

  // 날짜 1개 [폐기/완료] → 바로 처리 + 되돌리기
  await click('서울우유 1L', 'remove');
  await waitToast('서울우유 1L');
  assert.equal(await card('서울우유 1L'), undefined);
  await page.click('#toast-action');
  await waitToast('되돌렸습니다');
  assert.ok(await card('서울우유 1L'));
});

test('요약 현황판에서 넘어오면: 유통기한별로 바꾸고 검색어 지우고 해당 구역 펼침', async () => {
  await page.fill('#inventory-search', 'ㅅㄹ');
  assert.equal(await activeMode(), 'catalog');
  await tab('register');
  await page.click('#summary-cards [data-section="today"]');
  assert.equal(await currentTab(), 'inventory');
  assert.equal(await activeMode(), 'expiry');
  assert.equal(await page.inputValue('#inventory-search'), '');
  assert.equal(await page.isVisible('#inventory-list'), true);
  assert.equal((await sectionOpen()).today, true);
  assert.equal((await cards()).length, 4);
});

test('제품 관리: 바코드 표시 없음, 초성 검색, 재고 수량 표시', async () => {
  await tab('products');
  await page.waitForSelector('#product-list li');
  assert.match(await page.textContent('#product-count'), /등록 제품 5개/);
  assert.doesNotMatch(await page.textContent('#product-list'), /바코드/);
  await page.fill('#product-search', 'ㅅㄹㅁ');
  await page.waitForFunction(() => document.querySelectorAll('#product-list li').length === 1);
  assert.match(await page.textContent('#product-list li'), /재고 총 7개 · 유통기한 1개/);
  assert.equal(await page.textContent('#product-list li .cat-badge'), '식품', '카테고리 배지');
  assert.equal(await page.$('#prod-edit-barcode'), null);
});

test('제품 관리: 이름 수정 → 재고 이름도 함께', async () => {
  await page.fill('#product-search', '진라면');
  await page.waitForFunction(() => document.querySelectorAll('#product-list li').length === 1);
  await page.click('#product-list li button[data-action="edit"]');
  await page.fill('#prod-edit-name', '오뚜기)진라면');
  await page.click('#prod-edit-save');
  await waitToast('재고 2건도 함께 바뀌었습니다');
  await tab('inventory');
  assert.ok(await cardBy('오뚜기)진라면'));
  await tab('products');
});

test('제품 관리: 이미 있는 이름으로 바꾸면 확인창 → 취소하면 그대로, 확인하면 두 제품 합치기', async () => {
  await register('신라면 ', day(5), 1); // 띄어쓰기만 다른 이름 → 같은 제품으로 등록됨 (+2개 → 9개)
  await register('신라면컵', day(5), 1); // 다른 제품 (2개)
  await tab('products');
  await page.fill('#product-search', '신라면컵');
  await page.waitForFunction(() => document.querySelectorAll('#product-list li').length === 1);
  await page.click('#product-list li button[data-action="edit"]');
  await page.fill('#prod-edit-name', '신라면');

  page.once('dialog', (d) => {
    assert.match(d.message(), /'신라면' 제품이 이미 있습니다/);
    d.dismiss();
  });
  await page.click('#prod-edit-save');
  await page.waitForFunction(() => document.getElementById('prod-edit-hint').textContent.includes('이미 있습니다'));
  assert.equal(await page.isVisible('#prod-edit-dialog'), true, '취소하면 창 유지');

  page.once('dialog', (d) => d.accept());
  await page.click('#prod-edit-save');
  await waitToast("'신라면컵'을(를) '신라면'(으)로 합쳤습니다");
  await tab('inventory');
  const shin = await cardBy('신라면');
  assert.deepEqual(shin.lots, [[day(5), 11]], '같은 유통기한은 수량 합산 (9+2)');
  assert.equal(await cardBy('신라면컵'), undefined);
  await tab('products');
  await page.fill('#product-search', '');
  await page.waitForFunction(() => !document.getElementById('product-list').textContent.includes('신라면컵'));
});

test('제품 관리: 재고가 남은 제품은 삭제 막기', async () => {
  if ((await currentTab()) !== 'products') await tab('products');
  await page.fill('#product-search', '서울우유');
  await page.waitForFunction(() => document.querySelectorAll('#product-list li').length === 1);
  await page.click('#product-list li button[data-action="delete"]');
  await waitToast('남아 있어 삭제할 수 없습니다');
  await page.fill('#product-search', '');
});

test('뒤로가기: 창 닫기 → 홈 → 한 번은 안내 → 두 번째에 종료', async () => {
  await tab('inventory');
  await clickCard('신라면', 'edit');
  await page.waitForSelector('#inv-edit-dialog[open]');
  await page.goBack();
  await page.waitForFunction(() => !document.getElementById('inv-edit-dialog').open);
  assert.equal(await currentTab(), 'inventory');

  await page.click('#inventory-list .section-toggle[data-toggle="ok"]'); // 화면을 만져야 보호용 칸이 다시 쌓인다
  await page.goBack();
  await page.waitForFunction(() => document.querySelector('#bottom-nav [aria-current="page"]')?.dataset.tab === 'register');
  await page.goBack();
  await waitToast('한 번 더 누르면 종료됩니다');
  await page.goBack();
  await page.waitForURL((u) => u.protocol === 'data:');
  await page.goto(baseUrl);
  await page.waitForSelector('html[data-ready="true"]');
});

test('설정: 백업(v2) 내보내기 → 삭제 → 복원', async () => {
  await tab('inventory');
  const before = await cards();
  await page.click('#btn-settings');
  await page.waitForSelector('#settings-dialog[open]');
  assert.match(await page.textContent('#app-info'), /버전 0\.5\.1/);
  assert.doesNotMatch(await page.textContent('#app-info'), /인식 엔진/);
  const [download] = await Promise.all([page.waitForEvent('download'), page.click('#btn-export')]);
  const backupPath = join(workDir, download.suggestedFilename());
  await download.saveAs(backupPath);
  const backup = JSON.parse(await readFile(backupPath, 'utf8'));
  assert.equal(backup.schemaVersion, 2);
  assert.ok(backup.inventory.every((i) => !('barcode' in i)));
  assert.ok(backup.products.every((p) => p.category === '식품'), '백업에 카테고리 포함');

  await page.evaluate(() => localStorage.clear());
  await reload();
  await tab('inventory');
  assert.equal((await cards()).length, 0);
  await page.click('#btn-settings');
  page.once('dialog', (d) => d.accept());
  await page.setInputFiles('#import-file', backupPath);
  await waitToast('복원 완료');
  await page.keyboard.press('Escape');
  assert.deepEqual(
    (await cards()).map((c) => [c.name, c.lots]),
    before.map((c) => [c.name, c.lots]),
  );
});

test('설정: 예전(v1, 바코드 포함) 백업 파일도 불러오기', async () => {
  const v1 = v1Data();
  const file = join(workDir, 'old-v1.json');
  await writeFile(file, JSON.stringify({ app: 'mart-expiry', schemaVersion: 1, exportedAt: '2026-12-01T00:00:00.000Z', ...v1 }));
  await page.click('#btn-settings');
  page.once('dialog', (d) => d.accept());
  await page.setInputFiles('#import-file', file);
  await waitToast('복원 완료: 상품 2개, 재고 3건');
  await page.keyboard.press('Escape');
  await tab('inventory');
  assert.deepEqual(
    (await cards()).map((c) => [c.name, c.total]),
    [
      ['신라면', 6],
      ['두부', 4],
    ],
  );
});

test('스크린샷 (안드로이드 화면 크기)', { skip: !SHOTS }, async () => {
  await mkdir(SHOTS, { recursive: true });
  await register('새우깡', day(12), 2);
  await seedStock('새우깡', day(-1), 3);
  await register('서울우유 1L');
  await register('비비고)고기만두', day(3));
  await reload();
  if ((await currentTab()) !== 'register') await tab('register');
  await page.waitForSelector('#toast', { state: 'hidden', timeout: 6000 }).catch(() => {});
  await page.fill('#name', 'ㅅㄹ');
  await page.waitForSelector('#suggestions li');
  await page.screenshot({ path: join(SHOTS, '01-register.png') });
  await page.click('#btn-reset');
  await page.fill('#name', '빙그레)바나나맛 우유');
  await page.press('#name', 'Escape');
  await quick('+7일');
  await page.click('#qty-controls button[data-qty="5"]');
  const seq = await doneSeq();
  await page.click('#btn-submit');
  await waitDone(page, seq, '바나나맛');
  await page.waitForTimeout(300);
  await page.screenshot({ path: join(SHOTS, '01b-register-done.png') });
  await page.waitForSelector('#register-done', { state: 'hidden' });
  await page.fill('#name', 'ㅅㄹ');
  await page.waitForSelector('#suggestions li');
  await page.click('#btn-reset');
  await page.evaluate(() => document.activeElement.blur());
  await page.evaluate(() => document.getElementById('summary-cards').scrollIntoView({ block: 'end' }));
  await page.waitForTimeout(300);
  await page.screenshot({ path: join(SHOTS, '02-summary.png') });

  await tab('inventory');
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.waitForTimeout(200);
  await page.screenshot({ path: join(SHOTS, '03-inventory.png') });
  await page.fill('#inventory-search', 'ㅅㅇㄲ');
  await page.evaluate(() => document.activeElement.blur());
  await page.screenshot({ path: join(SHOTS, '03b-inventory-search.png') });
  await page.click('#inventory-search-clear');
  await page.evaluate(() => document.activeElement.blur());
  await viewMode('catalog');
  await page.waitForTimeout(200);
  await page.screenshot({ path: join(SHOTS, '03c-inventory-catalog.png') });
  await viewMode('expiry');
  await clickCard('새우깡', 'edit');
  await page.waitForSelector('#inv-edit-dialog[open]');
  await page.screenshot({ path: join(SHOTS, '04-edit-pick.png') });
  await page.click('#inv-pick-close');
  await clickCard('새우깡', 'remove');
  await page.waitForSelector('#inv-remove-dialog[open]');
  await page.screenshot({ path: join(SHOTS, '05-remove-pick.png') });
  await page.click('#inv-remove-close');
  await tab('products');
  await page.waitForSelector('#product-list li');
  await page.screenshot({ path: join(SHOTS, '06-products.png') });
  await tab('register');
});

test('오프라인에서도 앱이 열린다 (서비스 워커)', async () => {
  await page.evaluate(() => navigator.serviceWorker.ready);
  await reload();
  assert.ok(await page.evaluate(() => Boolean(navigator.serviceWorker.controller)));
  await tab('inventory');
  const count = (await cards()).length;
  await context.setOffline(true);
  try {
    await reload();
    await tab('inventory');
    assert.equal((await cards()).length, count);
    await register('오프라인 등록', { quick: ['+7일'] });
  } finally {
    await context.setOffline(false);
  }
});

test('콘솔 오류 없음', () => {
  assert.deepEqual(errors, []);
});
