// 구조 규칙 검사: UI·유틸 코드는 localStorage 를 직접 쓰지 않는다 (StorageRepo 만 사용)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';

const root = new URL('../../', import.meta.url);

/** js/ 아래 모든 앱 모듈 경로 (예: 'js/views/registerView.js') */
async function appJsFiles() {
  const entries = await readdir(new URL('js/', root), { recursive: true });
  return entries.filter((f) => f.endsWith('.js')).map((f) => `js/${f.split('\\').join('/')}`);
}

/** 주석은 빼고 실제 코드만 남긴다 */
const stripComments = (src) =>
  src
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/(^|[^:'"])\/\/.*$/gm, '$1');

test('storage.js 외의 앱 코드는 localStorage 에 접근하지 않는다', async () => {
  for (const f of [...(await appJsFiles()).filter((f) => f !== 'js/storage.js'), 'index.html']) {
    const src = stripComments(await readFile(new URL(f, root), 'utf8'));
    assert.ok(!/localStorage|sessionStorage|indexedDB/.test(src), `${f} 에서 저장소 직접 접근 발견`);
  }
});

test('app.js 는 storage.js 의 StorageRepo 를 통해서만 데이터를 다룬다', async () => {
  const src = await readFile(new URL('js/app.js', root), 'utf8');
  assert.match(src, /import\s*\{[^}]*StorageRepo[^}]*\}\s*from\s*'\.\/storage\.js'/);
  for (const f of await appJsFiles()) {
    if (f === 'js/storage.js') continue;
    const code = await readFile(new URL(f, root), 'utf8');
    assert.ok(!/createLocalRepo/.test(code), `${f} 가 저장소 구현체를 직접 만들면 안 됨`);
  }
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
  for (const f of await appJsFiles()) {
    assert.ok(sw.includes(`./${f}`), `sw.js 에 ${f} 누락 (오프라인에서 앱이 깨짐)`);
  }
});
