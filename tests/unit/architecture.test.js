// 구조 규칙 검사: UI·유틸 코드는 localStorage 를 직접 쓰지 않는다 (StorageRepo 만 사용)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const root = new URL('../../', import.meta.url);

/** 주석은 빼고 실제 코드만 남긴다 */
const stripComments = (src) =>
  src
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/(^|[^:'"])\/\/.*$/gm, '$1');

test('storage.js 외의 앱 코드는 localStorage 에 접근하지 않는다', async () => {
  for (const f of ['js/app.js', 'js/koreanSearch.js', 'js/scanner.js', 'js/dateUtil.js', 'js/platform.js', 'js/dateDial.js', 'index.html']) {
    const src = stripComments(await readFile(new URL(f, root), 'utf8'));
    assert.ok(!/localStorage|sessionStorage|indexedDB/.test(src), `${f} 에서 저장소 직접 접근 발견`);
  }
});

test('app.js 는 storage.js 의 StorageRepo 를 통해서만 데이터를 다룬다', async () => {
  const src = await readFile(new URL('js/app.js', root), 'utf8');
  assert.match(src, /import\s*\{[^}]*StorageRepo[^}]*\}\s*from\s*'\.\/storage\.js'/);
  assert.ok(!/createLocalRepo/.test(src), 'app.js 가 구현체를 직접 만들면 안 됨');
});

test('StorageRepo 의 모든 메서드는 async 함수', async () => {
  const { StorageRepo } = await import('../../js/storage.js');
  const methods = Object.entries(StorageRepo).filter(([, v]) => typeof v === 'function');
  assert.ok(methods.length >= 11);
  for (const [name, fn] of methods) {
    assert.equal(fn.constructor.name, 'AsyncFunction', name);
  }
});

test('서비스 워커 캐시 목록에 모든 js 모듈이 들어 있다', async () => {
  const sw = await readFile(new URL('sw.js', root), 'utf8');
  for (const f of ['app', 'storage', 'koreanSearch', 'scanner', 'dateUtil', 'platform', 'dateDial']) {
    assert.ok(sw.includes(`./js/${f}.js`), `sw.js 에 ${f}.js 누락`);
  }
});
