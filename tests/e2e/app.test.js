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
const CAMERA_CODE = ean13('880123456789');
const SHOTS = process.env.SCREENSHOT_DIR;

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

async function waitToast(text) {
  await page.waitForFunction(
    (t) => !document.getElementById('toast').hidden && document.getElementById('toast-text').textContent.includes(t),
    text,
  );
  return page.textContent('#toast-text');
}

/** 카드 목록을 화면 순서대로 */
function cards() {
  return page.$$eval('#inventory-list li[data-id]', (lis) =>
    lis.map((li) => ({
      id: li.dataset.id,
      status: li.dataset.status,
      section: li.closest('section').id,
      name: li.querySelector('p').textContent,
      meta: li.querySelectorAll('p')[1].textContent,
      badge: li.querySelector('.badge').textContent,
      badgeClass: li.querySelector('.badge').className,
      qty: Number(li.querySelector('.qty-value').textContent),
      disabled: [...li.querySelectorAll('button[data-action="adjust"]')]
        .filter((b) => b.disabled)
        .map((b) => b.dataset.delta),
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

/** 상품명 + 유통기한(6자리 타이핑)으로 등록 */
async function registerByName(name, expiryIso, { quick } = {}) {
  await page.fill('#name', name);
  await page.press('#name', 'Escape');
  if (quick) {
    await page.click(`#quick-dates button:text-is("${quick}")`);
  } else {
    await page.fill('#expiry', '');
    await page.type('#expiry', yymmdd(expiryIso));
  }
  await page.click('#btn-submit');
  await waitToast(name);
}

/* ---------------- 시나리오 ---------------- */

test('처음 화면: 빈 상태 안내', async () => {
  assert.equal(await page.isVisible('#empty-state'), true);
  assert.equal((await cards()).length, 0);
});

test('처음 보는 바코드 → 상품명 1회 입력 → 6자리 날짜 → 수량 +5 → 등록', async () => {
  await page.fill('#barcode', SHIN);
  await page.press('#barcode', 'Enter');
  await page.waitForFunction(() => document.getElementById('name-hint').textContent.includes('처음 보는 바코드'));
  assert.equal(await activeId(), 'name', '상품명 칸으로 포커스');

  await page.type('#name', '신라면');
  await page.press('#name', 'Enter');
  assert.equal(await activeId(), 'expiry', 'Enter → 유통기한 칸');

  const d5 = D.addDays(today, 5);
  await page.type('#expiry', yymmdd(d5));
  assert.equal(await page.inputValue('#expiry'), d5, '6자리 → YYYY-MM-DD 자동 변환');
  assert.match(await page.textContent('#expiry-hint'), /D-5/);

  await page.click('#qty-controls button[data-qty="5"]');
  assert.equal(await page.textContent('#qty'), '6');

  await page.click('#btn-submit');
  const msg = await waitToast('신라면');
  assert.match(msg, /신라면 6개 등록 \(D-5\)/);

  const c = await cardBy('신라면');
  assert.equal(c.qty, 6);
  assert.equal(c.badge, 'D-5');
  assert.equal(c.section, 'sec-ok');
  assert.ok(c.meta.includes(SHIN));
  // 폼 초기화
  assert.equal(await page.inputValue('#barcode'), '');
  assert.equal(await page.inputValue('#name'), '');
  assert.equal(await page.textContent('#qty'), '1');
});

test('새로고침 후에도 데이터 유지 (localStorage)', async () => {
  await reload();
  const c = await cardBy('신라면');
  assert.ok(c);
  assert.equal(c.qty, 6);
});

test('아는 바코드 → 상품명 자동 입력 + 유통기한 칸 포커스 → 퀵 버튼 +3일', async () => {
  await page.fill('#barcode', SHIN);
  await page.press('#barcode', 'Enter');
  await page.waitForFunction(() => document.getElementById('name').value === '신라면');
  assert.equal(await activeId(), 'expiry');
  assert.match(await page.textContent('#name-hint'), /등록된 상품/);

  await page.click('#quick-dates button:text-is("+3일")');
  assert.equal(await page.inputValue('#expiry'), D.addDays(today, 3));
  assert.ok(await page.$eval('#quick-dates button[data-days="3"]', (b) => b.classList.contains('chip-active')));

  await page.click('#btn-submit');
  await waitToast('신라면 1개 등록 (D-3)');
  const c = await cardBy('신라면', D.addDays(today, 3));
  assert.equal(c.section, 'sec-soon');
  assert.match(c.badgeClass, /bg-amber-400/);
});

test('같은 상품 + 같은 유통기한 재입고 → 수량 합산', async () => {
  await page.fill('#barcode', SHIN);
  await page.press('#barcode', 'Enter');
  await page.waitForFunction(() => document.getElementById('name').value === '신라면');
  await page.type('#expiry', yymmdd(D.addDays(today, 5)));
  await page.click('#btn-submit');
  const msg = await waitToast('총 7개');
  assert.match(msg, /신라면 1개 추가 → 총 7개/);
  assert.equal((await cards()).filter((c) => c.name === '신라면').length, 2);
});

test('손으로 친 바코드의 체크숫자가 틀리면 경고', async () => {
  const typo = SHIN.slice(0, 12) + ((Number(SHIN[12]) + 1) % 10);
  await page.fill('#barcode', typo);
  await page.press('#barcode', 'Enter');
  await page.waitForFunction(() => document.getElementById('name-hint').textContent.includes('체크숫자'));
  assert.equal(await page.getAttribute('#name-hint', 'data-tone'), 'warn');
  assert.equal(await activeId(), 'barcode', '바코드 칸에 머물러 수정 유도');
  await page.click('#btn-reset');
});

test('나머지 퀵 버튼: +7일, +14일, +1달', async () => {
  for (const [label, expected] of [
    ['+7일', D.addDays(today, 7)],
    ['+14일', D.addDays(today, 14)],
    ['+1달', D.addMonths(today, 1)],
  ]) {
    await page.click(`#quick-dates button:text-is("${label}")`);
    assert.equal(await page.inputValue('#expiry'), expected, label);
  }
  await page.click('#btn-reset');
});

test('없는 날짜는 등록 불가, 지난 날짜는 경고 후 등록 가능', async () => {
  await page.fill('#name', '테스트');
  await page.press('#name', 'Escape');
  await page.type('#expiry', '260230');
  assert.equal(await page.inputValue('#expiry'), '260230');
  assert.match(await page.textContent('#expiry-hint'), /없는 날짜/);
  await page.click('#btn-submit');
  assert.equal(await cardBy('테스트'), undefined);
  await page.click('#btn-reset');

  const yesterday = D.addDays(today, -1);
  await page.fill('#name', '새우깡');
  await page.press('#name', 'Escape');
  await page.type('#expiry', yymmdd(yesterday));
  assert.match(await page.textContent('#expiry-hint'), /이미 지난 날짜/);
  await page.click('#btn-submit');
  await waitToast('새우깡');
  const c = await cardBy('새우깡');
  assert.equal(c.badge, '만료 D+1');
  assert.equal(c.section, 'sec-urgent');
  assert.match(c.badgeClass, /bg-red-600/);
});

test('바코드 없이 이름만 등록 (D-Day, +7일)', async () => {
  await registerByName('서울우유 1L', today);
  await registerByName('진라면', null, { quick: '+7일' });
  const milk = await cardBy('서울우유 1L');
  assert.equal(milk.badge, 'D-Day');
  assert.equal(milk.section, 'sec-urgent');
});

test('상품명 자동완성: 초성·부분일치·입력 중 글자', async () => {
  await page.click('#btn-reset');
  const suggestions = () => page.$$eval('#suggestions li', (lis) => lis.map((li) => li.querySelector('span').textContent));

  await page.fill('#name', 'ㅅㄹㅁ');
  await page.waitForSelector('#suggestions:not([hidden])');
  assert.deepEqual(await suggestions(), ['신라면']);
  assert.equal(await page.textContent('#suggestions mark'), '신라면');

  await page.fill('#name', '라면');
  await page.waitForFunction(() => document.querySelectorAll('#suggestions li').length === 2);
  assert.deepEqual((await suggestions()).sort(), ['신라면', '진라면']);

  await page.fill('#name', '신라며'); // 키보드로 "면"을 치는 중
  await page.waitForFunction(() => document.querySelectorAll('#suggestions li').length === 1);
  assert.deepEqual(await suggestions(), ['신라면']);

  await page.fill('#name', 'ㅅㅇㄱ');
  await page.waitForFunction(() => document.querySelector('#suggestions li span')?.textContent === '새우깡');

  // 선택하면 이름 + 바코드 채우고 유통기한 칸으로
  await page.fill('#name', 'ㅅㄹ');
  await page.waitForSelector('#suggestions li');
  await page.click('#suggestions li:has-text("신라면")');
  assert.equal(await page.inputValue('#name'), '신라면');
  assert.equal(await page.inputValue('#barcode'), SHIN);
  assert.equal(await activeId(), 'expiry');
  assert.equal(await page.isHidden('#suggestions'), true);
  await page.click('#btn-reset');
});

test('대시보드: 유통기한 오름차순 정렬, 구역·배지·요약', async () => {
  const list = await cards();
  const expiries = list.map((c) => c.meta.slice(0, 10));
  assert.deepEqual(expiries, [...expiries].sort(), '오름차순');
  assert.deepEqual(
    list.map((c) => [c.name, c.badge]),
    [
      ['새우깡', '만료 D+1'],
      ['서울우유 1L', 'D-Day'],
      ['신라면', 'D-3'],
      ['신라면', 'D-5'],
      ['진라면', 'D-7'],
    ],
  );
  // 만료·D-Day 는 맨 위 빨간 구역
  assert.deepEqual(
    [...new Set(list.map((c) => c.section))],
    ['sec-urgent', 'sec-soon', 'sec-ok'],
  );
  for (const c of list) {
    const color = { 'sec-urgent': 'bg-red-600', 'sec-soon': 'bg-amber-400', 'sec-ok': 'bg-emerald-600' }[c.section];
    assert.ok(c.badgeClass.includes(color), `${c.name} 배지 색`);
  }
  const chips = await page.$$eval('#summary button', (bs) => bs.map((b) => b.textContent));
  assert.deepEqual(chips, ['만료 2', '임박 1', '여유 2']);
});

test('카드에서 바로 수량 ±1 / ±5, 하한 1', async () => {
  const exp = D.addDays(today, 5);
  let c = await cardBy('신라면', exp);
  assert.equal(c.qty, 7);
  await clickCard('신라면', exp, 'button[data-delta="5"]');
  assert.equal((await cardBy('신라면', exp)).qty, 12);
  await clickCard('신라면', exp, 'button[data-delta="-1"]');
  assert.equal((await cardBy('신라면', exp)).qty, 11);
  await clickCard('신라면', exp, 'button[data-delta="-5"]');
  await clickCard('신라면', exp, 'button[data-delta="-5"]');
  c = await cardBy('신라면', exp);
  assert.equal(c.qty, 1);
  assert.deepEqual(c.disabled.sort(), ['-1', '-5'], '1개일 때 빼기 버튼 비활성');

  await clickCard('신라면', exp, 'button[data-delta="1"]');
  await clickCard('신라면', exp, 'button[data-delta="1"]');
  c = await cardBy('신라면', exp);
  assert.equal(c.qty, 3);
  assert.deepEqual(c.disabled, ['-5'], '5개 이하일 때 -5 비활성');

  await reload();
  assert.equal((await cardBy('신라면', exp)).qty, 3, '새로고침 후 유지');
});

test('[폐기/완료] → 되돌리기', async () => {
  await clickCard('진라면', null, 'button[data-action="remove"]');
  await waitToast('진라면 1개 폐기/완료 처리');
  assert.equal(await cardBy('진라면'), undefined);
  assert.equal(await page.textContent('#toast-action'), '되돌리기');
  await page.click('#toast-action');
  await waitToast('되돌렸습니다');
  assert.ok(await cardBy('진라면'));

  await clickCard('진라면', null, 'button[data-action="remove"]');
  await waitToast('폐기/완료 처리');
  await reload();
  assert.equal(await cardBy('진라면'), undefined, '새로고침 후에도 삭제 유지');
});

test('설정: JSON 내보내기 → 데이터 삭제 → JSON 불러오기로 복원', async () => {
  const before = await cards();
  await page.click('#btn-settings');
  await page.waitForSelector('#settings-dialog[open]');
  assert.match(await page.textContent('#app-info'), /인식 엔진: (크롬 내장 인식기|ZXing\(라이브러리\))/);
  assert.equal(await page.textContent('#stat-products'), '4'); // 신라면, 새우깡, 서울우유, 진라면
  assert.equal(await page.textContent('#stat-items'), String(before.length));

  const [download] = await Promise.all([page.waitForEvent('download'), page.click('#btn-export')]);
  assert.match(download.suggestedFilename(), /^mart-backup-\d{4}-\d{2}-\d{2}\.json$/);
  const backupPath = join(workDir, download.suggestedFilename());
  await download.saveAs(backupPath);
  const backup = JSON.parse(await readFile(backupPath, 'utf8'));
  assert.equal(backup.app, 'mart-expiry');
  assert.equal(backup.products.length, 4);
  assert.equal(backup.inventory.length, before.length);

  // 브라우저 데이터 삭제 상황 재현
  await page.evaluate(() => localStorage.clear());
  await reload();
  assert.equal((await cards()).length, 0);
  assert.equal(await page.isVisible('#empty-state'), true);

  await page.click('#btn-settings');
  page.once('dialog', (d) => d.accept());
  await page.setInputFiles('#import-file', backupPath);
  await waitToast('복원 완료');
  const after = await cards();
  assert.deepEqual(
    after.map((c) => [c.name, c.meta, c.qty]),
    before.map((c) => [c.name, c.meta, c.qty]),
  );
  // 바코드 사전도 복원 → 스캔 시 자동 입력
  await page.keyboard.press('Escape');
  await page.fill('#barcode', SHIN);
  await page.press('#barcode', 'Enter');
  await page.waitForFunction(() => document.getElementById('name').value === '신라면');
  await page.click('#btn-reset');
});

test('잘못된 백업 파일은 거부, 기존 데이터 유지', async () => {
  const before = await cards();
  const bad = join(workDir, 'bad.json');
  await writeFile(bad, JSON.stringify({ app: 'other', schemaVersion: 1, products: [], inventory: [] }));
  await page.click('#btn-settings');
  page.once('dialog', (d) => d.accept());
  await page.setInputFiles('#import-file', bad);
  await waitToast('이 앱에서 만든 백업 파일이 아닙니다');
  assert.equal(await page.getAttribute('#toast', 'data-type'), 'error');
  await page.keyboard.press('Escape');
  assert.deepEqual(await cards(), before);
});

test('카메라 스캔 (가짜 카메라 영상의 바코드를 html5-qrcode가 인식)', async () => {
  await page.click('#btn-scan');
  await page.waitForSelector('#scanner-view video');
  if (SHOTS) {
    await page.waitForSelector('#toast', { state: 'hidden', timeout: 6000 }).catch(() => {});
    await page
      .waitForFunction(() => document.getElementById('scanner-msg').textContent.includes('네모 칸'), null, { timeout: 5000 })
      .catch(() => {});
    if (await page.isVisible('#scanner-panel')) {
      await page.evaluate(() => document.activeElement?.blur());
      await page.screenshot({ path: join(SHOTS, '03-scanner.png') });
    }
  }
  await page.waitForFunction((code) => document.getElementById('barcode').value === code, CAMERA_CODE, {
    timeout: 20000,
  });
  assert.equal(await page.isHidden('#scanner-panel'), true, '인식 후 카메라 창 닫힘');
  await page.waitForFunction(() => !document.querySelector('#scanner-view video'));
  assert.match(await page.textContent('#name-hint'), /처음 보는 바코드/);
  assert.equal(await activeId(), 'name');

  await page.type('#name', '테스트 과자');
  await page.press('#name', 'Enter');
  await page.click('#quick-dates button:text-is("+14일")');
  await page.click('#btn-submit');
  await waitToast('테스트 과자 1개 등록 (D-14)');
  assert.ok((await cardBy('테스트 과자')).meta.includes(CAMERA_CODE));
});

test('카메라 닫기 버튼으로 중지', async () => {
  await page.click('#btn-scan');
  await page.waitForSelector('#scanner-view video');
  await page.click('#btn-scan-close');
  assert.equal(await page.isHidden('#scanner-panel'), true);
  await page.waitForFunction(() => !document.querySelector('#scanner-view video'));
  await page.click('#btn-reset');
});

test('사진으로 스캔 → 아는 상품이면 이름 자동 입력', async () => {
  // 스캔 창을 열지 않고도 사진 입력은 동작해야 함 (패널 안 input 직접 사용)
  await page.evaluate(() => {
    document.getElementById('scanner-panel').hidden = false;
  });
  await page.setInputFiles('#scan-file', join(workDir, 'shin.png'));
  await page.waitForFunction((code) => document.getElementById('barcode').value === code, SHIN, { timeout: 15000 });
  await page.waitForFunction(() => document.getElementById('name').value === '신라면');
  assert.equal(await page.isHidden('#scanner-panel'), true);
  await page.click('#btn-reset');
});

test('스크린샷 (안드로이드 화면 크기)', { skip: !SHOTS }, async () => {
  await mkdir(SHOTS, { recursive: true });
  await page.waitForSelector('#toast', { state: 'hidden', timeout: 6000 }).catch(() => {});
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.fill('#barcode', SHIN);
  await page.press('#barcode', 'Enter');
  await page.waitForFunction(() => document.getElementById('name').value === '신라면');
  await page.type('#expiry', yymmdd(D.addDays(today, 10)));
  await page.click('#qty-controls button[data-qty="5"]');
  await page.evaluate(() => document.activeElement.blur());
  await page.waitForTimeout(1700);
  await page.screenshot({ path: join(SHOTS, '01-register.png') });

  await page.click('#btn-reset');
  await page.fill('#name', 'ㅅㄹ');
  await page.waitForSelector('#suggestions li');
  await page.screenshot({ path: join(SHOTS, '02-autocomplete.png') });
  await page.click('#btn-reset');

  await page.evaluate(() => document.getElementById('dashboard').scrollIntoView());
  await page.waitForTimeout(300);
  await page.screenshot({ path: join(SHOTS, '04-dashboard.png') });

  await page.click('#btn-settings');
  await page.waitForSelector('#settings-dialog[open]');
  await page.screenshot({ path: join(SHOTS, '05-settings.png') });
  await page.keyboard.press('Escape');
});

test('오프라인에서도 앱이 열린다 (서비스 워커)', async () => {
  await page.evaluate(() => navigator.serviceWorker.ready);
  await reload(); // 서비스 워커가 페이지를 제어하도록
  assert.ok(await page.evaluate(() => Boolean(navigator.serviceWorker.controller)));
  const count = (await cards()).length;
  await context.setOffline(true);
  try {
    await reload();
    assert.equal((await cards()).length, count);
    // 오프라인에서도 등록 가능
    await registerByName('오프라인 등록', null, { quick: '+7일' });
  } finally {
    await context.setOffline(false);
  }
});

test('콘솔 오류 없음', () => {
  assert.deepEqual(errors, []);
});
