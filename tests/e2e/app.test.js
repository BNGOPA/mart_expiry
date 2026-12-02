// 화면 E2E 테스트: 안드로이드 폰(Pixel 7) 크기의 크로미움에서 실제 앱을 조작한다.
//   npm run test:e2e
// 카메라는 크로미움 가짜 카메라에 바코드 영상(.y4m)을 넣어 html5-qrcode가 실제로 읽게 한다.
// 스크린샷은 SCREENSHOT_DIR 환경변수가 있으면 그 폴더에 저장한다.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdtemp, readFile, writeFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from '../../scripts/serve.js';
import { ean13, writeBarcodeY4M, writeBarcodePNG } from '../fixtures/barcode.js';
import * as D from '../../js/dateUtil.js';

const require = createRequire(import.meta.url);
const { chromium, devices } = require('playwright');

const SHIN = ean13('880104301480'); // 8801043014809
const MANDU = ean13('880100700000');
const CAMERA_CODE = ean13('880123456789');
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
const yymmdd = (iso) => iso.slice(2).replace(/-/g, '');

before(async () => {
  workDir = await mkdtemp(join(tmpdir(), 'mart-e2e-'));
  const video = join(workDir, 'camera.y4m');
  await writeBarcodeY4M(video, CAMERA_CODE);
  await writeBarcodePNG(join(workDir, 'shin.png'), SHIN);

  server = createServer();
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  baseUrl = `http://localhost:${server.address().port}/`;

  browser = await chromium.launch({
    args: [
      '--use-fake-ui-for-media-stream',
      '--use-fake-device-for-media-stream',
      `--use-file-for-fake-video-capture=${video}`,
    ],
  });
  context = await browser.newContext({
    ...devices['Pixel 7'],
    locale: 'ko-KR',
    permissions: ['camera'],
    acceptDownloads: true,
  });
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

const activeId = () => page.evaluate(() => document.activeElement?.id ?? '');
const currentTab = () =>
  page.$eval('#bottom-nav [aria-current="page"]', (b) => b.dataset.tab).catch(() => null);
const tab = (name) => page.click(`#bottom-nav button[data-tab="${name}"]`);

async function waitToast(text) {
  await page.waitForFunction(
    (t) => !document.getElementById('toast').hidden && document.getElementById('toast-text').textContent.includes(t),
    text,
  );
  return page.textContent('#toast-text');
}

/** 재고 카드 목록 (화면 순서, 접힌 구역 포함) */
function cards() {
  return page.$$eval('#inventory-list li[data-id]', (lis) =>
    lis.map((li) => ({
      id: li.dataset.id,
      status: li.dataset.status,
      section: li.closest('section').id,
      visible: !li.closest('ul').hidden,
      name: li.querySelector('p').textContent,
      meta: li.querySelectorAll('p')[1].textContent,
      badge: li.querySelector('.badge').textContent,
      badgeClass: li.querySelector('.badge').className,
      qty: Number(li.querySelector('.qty-value').textContent),
      buttons: [...li.querySelectorAll('button')].map((b) => b.textContent),
    })),
  );
}

const cardBy = async (name, expiry) =>
  (await cards()).find((c) => c.name === name && (!expiry || c.meta.startsWith(expiry)));

async function clickCard(name, expiry, selector) {
  const c = await cardBy(name, expiry);
  assert.ok(c, `${name} ${expiry ?? ''} 카드 없음`);
  await page.click(`li[data-id="${c.id}"] ${selector}`);
}

/** 구역 펼침 상태 */
const sectionOpen = () =>
  page.$$eval('#inventory-list .section-toggle', (bs) =>
    Object.fromEntries(bs.map((b) => [b.dataset.toggle, b.getAttribute('aria-expanded') === 'true'])),
  );

/** 유통기한 칸을 탭해서 6자리 입력 (탭하면 전체 선택 → 덮어쓰기) */
async function typeExpiry(iso, input = '#expiry') {
  await page.click(input);
  await page.type(input, yymmdd(iso));
}

const quick = (label, root = '#quick-dates') => page.click(`${root} button:text-is("${label}")`);

/**
 * 상품명으로 등록. expiry:
 *   'default' → 기본값(오늘) 그대로,  ISO 문자열 → 6자리 타이핑,  { quick: [...] } → 누적 버튼
 */
async function registerByName(name, expiry = 'default', barcode = '') {
  if ((await currentTab()) !== 'register') await tab('register');
  await page.fill('#name', name);
  await page.press('#name', 'Escape');
  if (barcode) await page.fill('#barcode', barcode);
  if (typeof expiry === 'string' && expiry !== 'default') await typeExpiry(expiry);
  if (expiry?.quick) for (const q of expiry.quick) await quick(q);
  await page.click('#btn-submit');
  await waitToast(name);
}

/** 다이얼을 손가락으로 끌기 (px < 0 = 왼쪽 = 날짜 증가) */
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

/* ---------------- 시나리오 ---------------- */

test('첫 화면: 재고 등록 탭, 하단 메뉴 3개, 유통기한 기본값 오늘, 요약 현황판', async () => {
  assert.equal(await currentTab(), 'register');
  assert.deepEqual(
    await page.$$eval('#bottom-nav button', (bs) => bs.map((b) => b.textContent.trim())),
    ['재고 등록', '재고 현황', '제품 관리'],
  );
  assert.equal(await page.isVisible('#tab-inventory'), false);
  assert.equal(await page.inputValue('#expiry'), today);
  assert.match(await page.textContent('#expiry-hint'), /당일/);
  assert.deepEqual(
    await page.$$eval('#quick-dates button', (bs) => bs.map((b) => b.textContent)),
    ['오늘', '+1일', '+7일', '+1달'],
  );
  const summary = await page.$$eval('#summary-cards button', (bs) => bs.map((b) => b.textContent.replace(/\s+/g, '')));
  assert.deepEqual(summary, ['만료0건없음', '당일0건없음', '임박0건없음', '여유0건없음']);
});

test('바코드 13자리 직접 입력 → 자동 조회 → 처음 보는 상품 등록 → 요약 반영', async () => {
  await page.click('#barcode');
  await page.keyboard.type(SHIN);
  await page.waitForFunction(() => document.getElementById('name-hint').textContent.includes('처음 보는 바코드'));
  assert.equal(await activeId(), 'name');
  await page.type('#name', '신라면');
  await page.press('#name', 'Enter');
  const d5 = D.addDays(today, 5);
  await typeExpiry(d5);
  assert.equal(await page.inputValue('#expiry'), d5);
  await page.click('#qty-controls button[data-qty="5"]');
  await page.click('#btn-submit');
  assert.match(await waitToast('신라면'), /신라면 6개 등록 \(D-5\)/);
  assert.equal(await page.inputValue('#expiry'), today, '초기화 후 다시 오늘');
  assert.match(await page.textContent('#summary-cards [data-section="ok"]'), /1\s*건/);
});

test('새로고침 후에도 데이터 유지 (재고 현황 탭)', async () => {
  await reload();
  await tab('inventory');
  assert.equal(await currentTab(), 'inventory');
  const c = await cardBy('신라면');
  assert.equal(c.qty, 6);
  await tab('register');
});

test('아는 바코드 직접 입력 → 상품명 자동 완성', async () => {
  await page.fill('#barcode', SHIN);
  await page.waitForFunction(() => document.getElementById('name').value === '신라면');
  assert.match(await page.textContent('#name-hint'), /등록된 상품/);
  await page.click('#btn-reset');
});

test('누적 버튼: [+7일] → +7, [+1일]×3 → +10, [+1달] 누적, [오늘] 복원', async () => {
  await quick('+7일');
  assert.equal(await page.inputValue('#expiry'), D.addDays(today, 7));
  for (let i = 0; i < 3; i++) await quick('+1일');
  assert.equal(await page.inputValue('#expiry'), D.addDays(today, 10));
  await quick('+1달');
  assert.equal(await page.inputValue('#expiry'), D.addMonths(D.addDays(today, 10), 1));
  await quick('오늘');
  assert.equal(await page.inputValue('#expiry'), today);
  await page.click('#btn-reset');
});

test('가로 다이얼: 1일 단위 조정 + 오늘 이전으로는 안 내려감', async () => {
  const center = () => page.$eval('#date-dial .dial-cell.is-center', (c) => c.dataset.date);
  assert.equal(await center(), today);
  assert.equal(await page.isDisabled('#date-dial .dial-step[aria-label="하루 빼기"]'), true, '오늘이면 ‹ 비활성');

  await dragDial(34 * 3); // 오른쪽(과거 방향)으로 끌어도
  assert.equal(await page.inputValue('#expiry'), today, '오늘에서 멈춤');

  await dragDial(-34 * 3); // 왼쪽으로 3칸 → +3일
  assert.equal(await page.inputValue('#expiry'), D.addDays(today, 3));
  await dragDial(34 * 10); // 오른쪽으로 10칸 → 오늘에서 멈춤
  assert.equal(await page.inputValue('#expiry'), today);

  await page.click('#date-dial .dial-cell[data-offset="-2"]', { force: true }); // 과거 눈금 탭 → 무반응
  assert.equal(await page.inputValue('#expiry'), today);
  assert.ok(await page.$eval('#date-dial .dial-cell[data-offset="-1"]', (c) => c.classList.contains('is-disabled')));

  await page.click('#date-dial .dial-step[aria-label="하루 더하기"]');
  assert.equal(await page.inputValue('#expiry'), D.addDays(today, 1));
  await page.click('#date-dial .dial-cell[data-offset="2"]');
  assert.equal(await page.inputValue('#expiry'), D.addDays(today, 3));

  await page.focus('#date-dial .dial-window');
  await page.keyboard.press('PageUp');
  assert.equal(await page.inputValue('#expiry'), D.addDays(today, 10));
  await page.keyboard.press('PageDown');
  await page.keyboard.press('PageDown');
  assert.equal(await page.inputValue('#expiry'), today, '키보드도 오늘에서 멈춤');
  await page.click('#btn-reset');
});

test('직접 입력한 과거 날짜는 "만료된 날짜" 안내 후 등록 차단, 없는 날짜도 차단', async () => {
  await page.fill('#name', '새우깡');
  await page.press('#name', 'Escape');
  await typeExpiry(D.addDays(today, -1));
  assert.match(await page.textContent('#expiry-hint'), /이미 만료된 날짜입니다/);
  assert.equal(await page.getAttribute('#expiry-hint', 'data-tone'), 'error');
  await page.click('#btn-submit');
  await waitToast('이미 만료된 날짜입니다');
  await tab('inventory');
  assert.equal(await cardBy('새우깡'), undefined, '등록되지 않음');
  await tab('register');

  await page.click('#expiry');
  await page.type('#expiry', '260230');
  assert.match(await page.textContent('#expiry-hint'), /없는 날짜/);
  await page.click('#btn-submit');
  await tab('inventory');
  assert.equal(await cardBy('새우깡'), undefined);
  await tab('register');
  await page.click('#btn-reset');
});

test('손으로 친 바코드의 체크숫자가 틀리면 경고', async () => {
  const typo = SHIN.slice(0, 12) + ((Number(SHIN[12]) + 1) % 10);
  await page.fill('#barcode', typo);
  await page.waitForFunction(() => document.getElementById('name-hint').textContent.includes('체크숫자'));
  assert.equal(await activeId(), 'barcode');
  await page.click('#btn-reset');
});

test('재고 준비: 임박(+1일×3), 합산, 당일(기본값), 여유, 만료(저장소에 직접)', async () => {
  await page.fill('#barcode', SHIN);
  await page.waitForFunction(() => document.getElementById('name').value === '신라면');
  for (let i = 0; i < 3; i++) await quick('+1일');
  await page.click('#btn-submit');
  await waitToast('신라면 1개 등록 (임박 D-3)');

  await page.fill('#barcode', SHIN);
  await page.waitForFunction(() => document.getElementById('name').value === '신라면');
  await typeExpiry(D.addDays(today, 5));
  await page.click('#btn-submit');
  assert.match(await waitToast('총 7개'), /신라면 1개 추가 → 총 7개/);

  await registerByName('서울우유 1L');
  await registerByName('비비고)고기만두', { quick: ['+7일'] }, MANDU);
  await seedStock('새우깡', D.addDays(today, -1), 2);
  await reload();

  const s = (k) => page.textContent(`#summary-cards [data-section="${k}"]`);
  assert.match(await s('expired'), /1\s*건/);
  assert.match(await s('today'), /1\s*건/);
  assert.match(await s('soon'), /1\s*건/);
  assert.match(await s('ok'), /2\s*건/);
  assert.match(await page.textContent('#summary-total'), /전체 5건/);
});

test('요약 현황판 카드 → 재고 현황 탭으로 이동 + 해당 구역 펼침', async () => {
  await tab('inventory');
  assert.equal((await sectionOpen()).ok, false, '여유는 기본 접힘');
  await tab('register');

  await page.click('#summary-cards [data-section="ok"]');
  assert.equal(await currentTab(), 'inventory');
  assert.equal(new URL(page.url()).hash, '#inventory');
  assert.equal((await sectionOpen()).ok, true, '여유 구역이 펼쳐짐');
  await page.waitForFunction(() => {
    const r = document.getElementById('sec-ok').getBoundingClientRect();
    return r.top >= 0 && r.top < window.innerHeight;
  });
});

test('재고 현황: 4구역 순서, 배지, 접이식, 카드 버튼은 [수정][폐기/완료]만', async () => {
  await reload();
  await tab('inventory');
  assert.deepEqual(await sectionOpen(), { expired: true, today: true, soon: true, ok: false }, '기본: 여유만 접힘');
  const list = await cards();
  assert.deepEqual(
    list.map((c) => [c.name, c.badge, c.section, c.visible]),
    [
      ['새우깡', '만료 D+1', 'sec-expired', true],
      ['서울우유 1L', '당일', 'sec-today', true],
      ['신라면', '임박 D-3', 'sec-soon', true],
      ['신라면', 'D-5', 'sec-ok', false],
      ['비비고)고기만두', 'D-7', 'sec-ok', false],
    ],
  );
  for (const c of list) assert.deepEqual(c.buttons, ['수정', '폐기/완료']);
  const color = { 'sec-expired': 'bg-red-600', 'sec-today': 'bg-red-600', 'sec-soon': 'bg-yellow-300', 'sec-ok': 'bg-emerald-600' };
  for (const c of list) assert.ok(c.badgeClass.includes(color[c.section]), `${c.name} 배지 색`);

  await page.click('#inventory-list .section-toggle[data-toggle="expired"]');
  assert.equal((await sectionOpen()).expired, false, '만료 접기');
  assert.equal((await cardBy('새우깡')).visible, false);
  await page.click('#inventory-list .section-toggle[data-toggle="expired"]');
  await page.click('#inventory-list .section-toggle[data-toggle="ok"]');
  assert.equal((await cardBy('비비고)고기만두')).visible, true, '여유 펼치기');
});

test('재고 수정 창: 수량·유통기한 수정, 과거 날짜 차단', async () => {
  const exp = D.addDays(today, 7);
  await clickCard('비비고)고기만두', exp, 'button[data-action="edit"]');
  await page.waitForSelector('#inv-edit-dialog[open]');
  assert.equal(await page.textContent('#inv-edit-name'), '비비고)고기만두');
  assert.equal(await page.inputValue('#inv-edit-expiry'), exp);
  await page.click('#inv-edit-qty-controls button[data-qty="5"]');
  await page.click('#inv-edit-qty-controls button[data-qty="1"]');
  assert.equal(await page.textContent('#inv-edit-qty'), '7');
  await quick('+1일', '#inv-edit-quick');
  assert.equal(await page.inputValue('#inv-edit-expiry'), D.addDays(today, 8));

  await typeExpiry(D.addDays(today, -3), '#inv-edit-expiry');
  assert.match(await page.textContent('#inv-edit-expiry-hint'), /이미 만료된 날짜/);
  await page.click('#inv-edit-save');
  assert.equal(await page.isVisible('#inv-edit-dialog'), true, '과거 날짜면 저장 안 됨');

  await typeExpiry(D.addDays(today, 8), '#inv-edit-expiry');
  await page.click('#inv-edit-save');
  await waitToast('비비고)고기만두 수정: 7개');
  assert.equal(await page.isVisible('#inv-edit-dialog'), false);
  const c = await cardBy('비비고)고기만두');
  assert.equal(c.qty, 7);
  assert.ok(c.meta.startsWith(D.addDays(today, 8)));
});

test('재고 수정 창: 같은 상품·같은 유통기한이 되면 자동으로 합치고 알림', async () => {
  // 신라면 D-3(1개)의 날짜를 D-5(7개)로 → 합쳐서 8개
  await clickCard('신라면', D.addDays(today, 3), 'button[data-action="edit"]');
  await page.waitForSelector('#inv-edit-dialog[open]');
  await quick('+1일', '#inv-edit-quick');
  await quick('+1일', '#inv-edit-quick');
  await page.click('#inv-edit-save');
  assert.match(await waitToast('합쳤습니다'), /같은 유통기한 재고와 합쳤습니다 → 신라면 총 8개/);
  const rows = (await cards()).filter((c) => c.name === '신라면');
  assert.equal(rows.length, 1);
  assert.equal(rows[0].qty, 8);
});

test('재고 수정 창: 이미 만료된 재고는 날짜를 안 바꾸면 수량만 저장 가능', async () => {
  await clickCard('새우깡', null, 'button[data-action="edit"]');
  await page.waitForSelector('#inv-edit-dialog[open]');
  assert.match(await page.textContent('#inv-edit-expiry-hint'), /만료된 재고입니다/);
  await page.click('#inv-edit-qty-controls button[data-qty="-1"]');
  await page.click('#inv-edit-save');
  await waitToast('새우깡 수정: 1개');
  assert.equal((await cardBy('새우깡')).qty, 1);
});

test('[폐기/완료] → 되돌리기', async () => {
  await clickCard('서울우유 1L', null, 'button[data-action="remove"]');
  await waitToast('서울우유 1L 1개 폐기/완료 처리');
  assert.equal(await cardBy('서울우유 1L'), undefined);
  await page.click('#toast-action');
  await waitToast('되돌렸습니다');
  assert.ok(await cardBy('서울우유 1L'));
});

test('제품 관리: 목록·초성 검색', async () => {
  await tab('products');
  await page.waitForSelector('#product-list li');
  assert.match(await page.textContent('#product-count'), /등록 제품 4개/);
  const names = () => page.$$eval('#product-list li', (lis) => lis.map((li) => li.querySelector('p').textContent));
  assert.deepEqual(await names(), ['비비고)고기만두', '새우깡', '서울우유 1L', '신라면'], '가나다순');
  await page.fill('#product-search', 'ㅂㅂㄱ');
  await page.waitForFunction(() => document.querySelectorAll('#product-list li').length === 1);
  assert.deepEqual(await names(), ['비비고)고기만두']);
  assert.match(await page.textContent('#product-count'), /검색 결과 1개 \/ 전체 4개/);
  assert.match(await page.textContent('#product-list li'), /재고 1건 · 7개/);
});

test('제품 관리: 이름 수정 → 재고 현황 이름도 함께 바뀜', async () => {
  await page.click('#product-list li button[data-action="edit"]');
  await page.waitForSelector('#prod-edit-dialog[open]');
  assert.match(await page.textContent('#prod-edit-stock'), /재고 1건 이름도 함께/);
  await page.fill('#prod-edit-name', '비비고)왕교자');
  await page.click('#prod-edit-save');
  await waitToast('재고 1건도 함께 바뀌었습니다');
  await page.fill('#product-search', '');
  await page.waitForFunction(() => document.querySelectorAll('#product-list li').length === 4);
  await tab('inventory');
  assert.ok(await cardBy('비비고)왕교자'));
  assert.equal(await cardBy('비비고)고기만두'), undefined);
  // 등록 화면에서 바코드로 조회해도 새 이름
  await tab('register');
  await page.fill('#barcode', MANDU);
  await page.waitForFunction(() => document.getElementById('name').value === '비비고)왕교자');
  await page.click('#btn-reset');
});

test('제품 관리: 다른 제품 바코드로 바꾸면 거부', async () => {
  await tab('products');
  await page.fill('#product-search', '새우깡');
  await page.waitForFunction(() => document.querySelectorAll('#product-list li').length === 1);
  await page.click('#product-list li button[data-action="edit"]');
  await page.waitForSelector('#prod-edit-dialog[open]');
  await page.fill('#prod-edit-barcode', SHIN);
  await page.click('#prod-edit-save');
  await page.waitForFunction(() => document.getElementById('prod-edit-hint').textContent.includes('이미 다른 제품'));
  assert.equal(await page.isVisible('#prod-edit-dialog'), true);
  await page.click('#prod-edit-cancel');
});

test('제품 관리: 재고가 남은 제품은 삭제 막기, 재고 없으면 삭제', async () => {
  await page.click('#product-list li button[data-action="delete"]'); // 새우깡 (재고 있음)
  await waitToast('재고 1건이 남아 있어 삭제할 수 없습니다');
  assert.equal(await page.textContent('#toast-action'), '재고 보기');

  await tab('inventory');
  await clickCard('새우깡', null, 'button[data-action="remove"]');
  await waitToast('폐기/완료 처리');
  await tab('products');
  await page.fill('#product-search', '새우깡');
  await page.waitForFunction(() => document.querySelector('#product-list li')?.textContent.includes('재고 없음'));
  page.once('dialog', (d) => d.accept());
  await page.click('#product-list li button[data-action="delete"]');
  await waitToast("'새우깡' 삭제했습니다");
  await page.waitForFunction(() => document.querySelectorAll('#product-list li').length === 0);
  await page.fill('#product-search', '');
  await page.waitForFunction(() => document.querySelectorAll('#product-list li').length === 3);
});

test('뒤로가기: 수정 창 닫기 → 다른 탭이면 홈 → 홈에서 한 번은 안내 → 두 번째에 종료', async () => {
  await tab('inventory');
  await clickCard('신라면', null, 'button[data-action="edit"]');
  await page.waitForSelector('#inv-edit-dialog[open]');
  await page.goBack();
  await page.waitForFunction(() => !document.getElementById('inv-edit-dialog').open);
  assert.equal(await currentTab(), 'inventory', '창만 닫히고 탭은 그대로');

  await page.click('#inventory-list .section-toggle[data-toggle="ok"]'); // 화면을 만져야 보호용 칸이 다시 쌓인다
  await page.goBack();
  await page.waitForFunction(() => document.querySelector('#bottom-nav [aria-current="page"]')?.dataset.tab === 'register');

  await page.goBack();
  await waitToast('한 번 더 누르면 종료됩니다');
  assert.ok(page.url().startsWith(baseUrl), '아직 앱 안');

  await page.goBack(); // 두 번째 → 앱 종료 (이전 페이지로)
  await page.waitForURL((u) => u.protocol === 'data:');
  await page.goto(baseUrl);
  await page.waitForSelector('html[data-ready="true"]');
  assert.equal(await currentTab(), 'register');
});

test('설정: JSON 내보내기 → 데이터 삭제 → JSON 불러오기로 복원', async () => {
  await tab('inventory');
  const before = await cards();
  await page.click('#btn-settings');
  await page.waitForSelector('#settings-dialog[open]');
  assert.match(await page.textContent('#app-info'), /버전 0\.3\.0/);
  const [download] = await Promise.all([page.waitForEvent('download'), page.click('#btn-export')]);
  const backupPath = join(workDir, download.suggestedFilename());
  await download.saveAs(backupPath);
  const backup = JSON.parse(await readFile(backupPath, 'utf8'));
  assert.equal(backup.inventory.length, before.length);

  await page.evaluate(() => localStorage.clear());
  await reload();
  await tab('inventory');
  assert.equal((await cards()).length, 0);
  assert.equal(await page.isVisible('#inventory-empty'), true);

  await page.click('#btn-settings');
  page.once('dialog', (d) => d.accept());
  await page.setInputFiles('#import-file', backupPath);
  await waitToast('복원 완료');
  await page.keyboard.press('Escape');
  assert.deepEqual(
    (await cards()).map((c) => [c.name, c.meta, c.qty]),
    before.map((c) => [c.name, c.meta, c.qty]),
  );
});

test('잘못된 백업 파일은 거부, 기존 데이터 유지', async () => {
  const before = await cards();
  const bad = join(workDir, 'bad.json');
  await writeFile(bad, JSON.stringify({ app: 'other', schemaVersion: 1, products: [], inventory: [] }));
  await page.click('#btn-settings');
  page.once('dialog', (d) => d.accept());
  await page.setInputFiles('#import-file', bad);
  await waitToast('이 앱에서 만든 백업 파일이 아닙니다');
  await page.keyboard.press('Escape');
  assert.deepEqual(await cards(), before);
});

test('카메라 스캔 (보조): 가짜 카메라 영상의 바코드 인식', async () => {
  await tab('register');
  await page.click('#btn-scan');
  await page.waitForSelector('#scanner-view video');
  await page.waitForFunction((code) => document.getElementById('barcode').value === code, CAMERA_CODE, {
    timeout: 20000,
  });
  assert.equal(await page.isHidden('#scanner-panel'), true);
  await page.waitForFunction(() => !document.querySelector('#scanner-view video'));
  assert.match(await page.textContent('#name-hint'), /처음 보는 바코드/);
  await page.type('#name', '테스트 과자');
  await page.press('#name', 'Enter');
  await quick('+7일');
  await quick('+7일');
  await page.click('#btn-submit');
  await waitToast('테스트 과자 1개 등록 (D-14)');
});

test('카메라 닫기 / 다른 탭으로 가면 카메라 꺼짐', async () => {
  await page.click('#btn-scan');
  await page.waitForSelector('#scanner-view video');
  await page.click('#btn-scan-close');
  await page.waitForFunction(() => !document.querySelector('#scanner-view video'));

  await page.click('#btn-scan');
  await page.waitForSelector('#scanner-view video');
  await tab('products');
  await page.waitForFunction(() => !document.querySelector('#scanner-view video'));
  await tab('register');
  assert.equal(await page.isHidden('#scanner-panel'), true);
  await page.click('#btn-reset');
});

test('사진으로 스캔 → 아는 상품이면 이름 자동 입력', async () => {
  await page.evaluate(() => {
    document.getElementById('scanner-panel').hidden = false;
  });
  await page.setInputFiles('#scan-file', join(workDir, 'shin.png'));
  await page.waitForFunction(() => document.getElementById('name').value === '신라면', null, { timeout: 15000 });
  await page.click('#btn-reset');
});

test('스크린샷 (안드로이드 화면 크기)', { skip: !SHOTS }, async () => {
  await mkdir(SHOTS, { recursive: true });
  await page.waitForSelector('#toast', { state: 'hidden', timeout: 6000 }).catch(() => {});
  await tab('register');
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.fill('#barcode', SHIN);
  await page.waitForFunction(() => document.getElementById('name').value === '신라면');
  await quick('+7일');
  await page.evaluate(() => document.activeElement.blur());
  await page.waitForTimeout(1700);
  await page.screenshot({ path: join(SHOTS, '01-register.png') });
  await page.click('#btn-reset');
  await page.evaluate(() => document.activeElement.blur());
  await page.evaluate(() => document.getElementById('summary-cards').scrollIntoView({ block: 'end' }));
  await page.waitForTimeout(300);
  await page.screenshot({ path: join(SHOTS, '02-summary.png') });

  await tab('inventory');
  if (!(await sectionOpen()).ok) await page.click('#inventory-list .section-toggle[data-toggle="ok"]');
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.waitForTimeout(200);
  await page.screenshot({ path: join(SHOTS, '03-inventory.png') });
  await clickCard('신라면', null, 'button[data-action="edit"]');
  await page.waitForSelector('#inv-edit-dialog[open]');
  await page.screenshot({ path: join(SHOTS, '04-edit.png') });
  await page.click('#inv-edit-cancel');

  await tab('products');
  await page.waitForSelector('#product-list li');
  await page.screenshot({ path: join(SHOTS, '05-products.png') });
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
    await registerByName('오프라인 등록', { quick: ['+7일'] });
  } finally {
    await context.setOffline(false);
  }
});

test('콘솔 오류 없음', () => {
  assert.deepEqual(errors, []);
});
