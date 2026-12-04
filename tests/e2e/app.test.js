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
  await page.click('#btn-submit');
  await waitToast(name);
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
  await page.click('#btn-submit');
  assert.match(await waitToast('신라면'), /신라면 6개 등록 \(D-5\)/);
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

test('제품 관리: 바코드 표시 없음, 초성 검색, 재고 수량 표시', async () => {
  await tab('products');
  await page.waitForSelector('#product-list li');
  assert.match(await page.textContent('#product-count'), /등록 제품 5개/);
  assert.doesNotMatch(await page.textContent('#product-list'), /바코드/);
  await page.fill('#product-search', 'ㅅㄹㅁ');
  await page.waitForFunction(() => document.querySelectorAll('#product-list li').length === 1);
  assert.match(await page.textContent('#product-list li'), /재고 총 7개 · 유통기한 1개/);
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
  assert.match(await page.textContent('#app-info'), /버전 0\.4\.0/);
  assert.doesNotMatch(await page.textContent('#app-info'), /인식 엔진/);
  const [download] = await Promise.all([page.waitForEvent('download'), page.click('#btn-export')]);
  const backupPath = join(workDir, download.suggestedFilename());
  await download.saveAs(backupPath);
  const backup = JSON.parse(await readFile(backupPath, 'utf8'));
  assert.equal(backup.schemaVersion, 2);
  assert.ok(backup.inventory.every((i) => !('barcode' in i)));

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
  await page.evaluate(() => document.activeElement.blur());
  await page.evaluate(() => document.getElementById('summary-cards').scrollIntoView({ block: 'end' }));
  await page.waitForTimeout(300);
  await page.screenshot({ path: join(SHOTS, '02-summary.png') });

  await tab('inventory');
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.waitForTimeout(200);
  await page.screenshot({ path: join(SHOTS, '03-inventory.png') });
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
