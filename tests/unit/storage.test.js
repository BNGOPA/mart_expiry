import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createLocalRepo, STORAGE_KEYS, StorageError } from '../../js/storage.js';

/** localStorage 와 같은 동작을 하는 가짜 저장소 (용량 제한 흉내 가능) */
class MemoryStorage {
  constructor() {
    this.map = new Map();
    this.failOnKey = null;
  }
  getItem(k) {
    return this.map.has(k) ? this.map.get(k) : null;
  }
  setItem(k, v) {
    if (this.failOnKey === k) {
      const e = new Error('quota');
      e.name = 'QuotaExceededError';
      throw e;
    }
    this.map.set(k, String(v));
  }
  removeItem(k) {
    this.map.delete(k);
  }
}

let mem;
let repo;
beforeEach(() => {
  mem = new MemoryStorage();
  repo = createLocalRepo(mem);
});

async function rejectsCode(promise, code) {
  await assert.rejects(promise, (e) => e instanceof StorageError && e.code === code);
}

test('모든 메서드는 Promise 를 반환한다', () => {
  const calls = {
    listProducts: [],
    getProductByBarcode: ['1'],
    searchProducts: ['a'],
    upsertProduct: [{ name: 'a' }],
    listInventory: [],
    registerStock: [{ name: 'a', expiryDate: '2026-12-05', quantity: 1 }],
    adjustQuantity: ['x', 1],
    removeInventory: ['x'],
    restoreInventory: [null],
    updateInventory: ['x', {}],
    updateProduct: ['x', {}],
    deleteProduct: ['x'],
    exportAll: [],
    importAll: [{}],
  };
  for (const [name, args] of Object.entries(calls)) {
    const r = repo[name](...args);
    assert.ok(r instanceof Promise, name);
    r.catch(() => {});
  }
});

test('처음 보는 바코드 → 등록 시 상품 사전에 자동 저장 → 다음엔 바코드로 조회', async () => {
  assert.equal(await repo.getProductByBarcode('8801043014809'), null);
  const r = await repo.registerStock({
    barcode: '8801043014809',
    name: '  신라면  ',
    expiryDate: '2026-12-05',
    quantity: 3,
  });
  assert.equal(r.merged, false);
  assert.equal(r.product.name, '신라면');
  assert.equal(r.item.productId, r.product.id);
  assert.equal(r.item.productName, '신라면');
  assert.equal(r.item.barcode, '8801043014809');
  assert.equal(r.item.quantity, 3);

  const found = await repo.getProductByBarcode('8801043014809');
  assert.equal(found.id, r.product.id);
  assert.equal(found.name, '신라면');

  // 실제로 localStorage 키에 JSON 으로 저장됐는지
  const raw = JSON.parse(mem.getItem(STORAGE_KEYS.inventory));
  assert.equal(raw.length, 1);
  assert.deepEqual(Object.keys(raw[0]).sort(), [
    'barcode', 'createdAt', 'expiryDate', 'id', 'productId', 'productName', 'quantity',
  ]);
  const rawP = JSON.parse(mem.getItem(STORAGE_KEYS.products));
  assert.deepEqual(Object.keys(rawP[0]).sort(), ['barcode', 'id', 'name', 'updatedAt']);
});

test('새로 만든 저장소 인스턴스(= 새로고침)에서도 데이터 유지', async () => {
  await repo.registerStock({ barcode: '111', name: '우유', expiryDate: '2026-12-01', quantity: 1 });
  const reloaded = createLocalRepo(mem);
  const list = await reloaded.listInventory();
  assert.equal(list.length, 1);
  assert.equal(list[0].productName, '우유');
});

test('같은 상품 + 같은 유통기한은 수량 합산, 다른 유통기한은 별도 줄', async () => {
  await repo.registerStock({ barcode: '111', name: '우유', expiryDate: '2026-12-01', quantity: 2 });
  const again = await repo.registerStock({ barcode: '111', name: '우유', expiryDate: '2026-12-01', quantity: 5 });
  assert.equal(again.merged, true);
  assert.equal(again.item.quantity, 7);
  await repo.registerStock({ barcode: '111', name: '우유', expiryDate: '2026-12-03', quantity: 1 });
  const list = await repo.listInventory();
  assert.equal(list.length, 2);
  assert.equal((await repo.listProducts()).length, 1);
});

test('바코드 상품명을 고쳐서 등록하면 사전도 갱신 (학습)', async () => {
  await repo.registerStock({ barcode: '111', name: '우유', expiryDate: '2026-12-01', quantity: 1 });
  await repo.registerStock({ barcode: '111', name: '서울우유 1L', expiryDate: '2026-12-02', quantity: 1 });
  const p = await repo.getProductByBarcode('111');
  assert.equal(p.name, '서울우유 1L');
});

test('바코드 없는 상품도 사전에 저장되고, 나중에 스캔하면 바코드가 붙는다', async () => {
  const a = await repo.registerStock({ name: '두부', expiryDate: '2026-12-01', quantity: 1 });
  assert.equal(a.product.barcode, null);
  const b = await repo.registerStock({ name: '두부', expiryDate: '2026-12-02', quantity: 1 });
  assert.equal(b.product.id, a.product.id, '이름으로 같은 상품');
  const c = await repo.registerStock({ barcode: '222', name: '두부', expiryDate: '2026-12-03', quantity: 1 });
  assert.equal(c.product.id, a.product.id, '바코드가 기존 상품에 붙음');
  assert.equal((await repo.getProductByBarcode('222')).id, a.product.id);
  assert.equal((await repo.listProducts()).length, 1);
});

test('자동완성 검색은 초성 포함', async () => {
  await repo.upsertProduct({ barcode: '1', name: '신라면' });
  await repo.upsertProduct({ barcode: '2', name: '진라면' });
  await repo.upsertProduct({ name: '새우깡' });
  assert.deepEqual((await repo.searchProducts('ㅅㄹㅁ')).map((p) => p.name), ['신라면']);
  assert.deepEqual((await repo.searchProducts('라면')).map((p) => p.name).sort(), ['신라면', '진라면']);
  assert.deepEqual(await repo.searchProducts(''), []);
});

test('재고 목록은 유통기한 오름차순', async () => {
  await repo.registerStock({ name: 'C', expiryDate: '2026-12-10', quantity: 1 });
  await repo.registerStock({ name: 'A', expiryDate: '2026-11-28', quantity: 1 });
  await repo.registerStock({ name: 'B', expiryDate: '2026-12-01', quantity: 1 });
  assert.deepEqual((await repo.listInventory()).map((i) => i.productName), ['A', 'B', 'C']);
});

test('수량 ±1, ±5 와 하한/상한', async () => {
  const { item } = await repo.registerStock({ name: '콜라', expiryDate: '2026-12-10', quantity: 3 });
  assert.equal((await repo.adjustQuantity(item.id, 5)).quantity, 8);
  assert.equal((await repo.adjustQuantity(item.id, -1)).quantity, 7);
  assert.equal((await repo.adjustQuantity(item.id, -5)).quantity, 2);
  await rejectsCode(repo.adjustQuantity(item.id, -5), 'INVALID_INPUT');
  assert.equal((await repo.adjustQuantity(item.id, -1)).quantity, 1);
  await rejectsCode(repo.adjustQuantity(item.id, -1), 'INVALID_INPUT');
  await rejectsCode(repo.adjustQuantity(item.id, 0), 'INVALID_INPUT');
  await rejectsCode(repo.adjustQuantity(item.id, 1.5), 'INVALID_INPUT');
  await rejectsCode(repo.adjustQuantity('없는id', 1), 'NOT_FOUND');
  assert.equal((await repo.listInventory())[0].quantity, 1, '실패한 변경은 저장 안 됨');
});

test('폐기/완료 후 되돌리기', async () => {
  const { item } = await repo.registerStock({ name: '콜라', expiryDate: '2026-12-10', quantity: 4 });
  const removed = await repo.removeInventory(item.id);
  assert.equal(removed.id, item.id);
  assert.equal((await repo.listInventory()).length, 0);
  await rejectsCode(repo.removeInventory(item.id), 'NOT_FOUND');
  const restored = await repo.restoreInventory(removed);
  assert.deepEqual(restored, item);
  assert.deepEqual(await repo.listInventory(), [item]);
  await rejectsCode(repo.restoreInventory(removed), 'INVALID_INPUT'); // 중복 복구 방지
});

test('반환값은 복사본 (고쳐도 저장값 불변)', async () => {
  const { item } = await repo.registerStock({ name: '콜라', expiryDate: '2026-12-10', quantity: 4 });
  item.quantity = 999;
  const list = await repo.listInventory();
  list[0].productName = '변조';
  assert.equal((await repo.listInventory())[0].quantity, 4);
  assert.equal((await repo.listInventory())[0].productName, '콜라');
});

test('입력 검증', async () => {
  await rejectsCode(repo.registerStock({ name: '   ', expiryDate: '2026-12-10', quantity: 1 }), 'INVALID_INPUT');
  await rejectsCode(repo.registerStock({ name: 'a', expiryDate: '2026-02-30', quantity: 1 }), 'INVALID_INPUT');
  await rejectsCode(repo.registerStock({ name: 'a', expiryDate: '261210', quantity: 1 }), 'INVALID_INPUT');
  await rejectsCode(repo.registerStock({ name: 'a', expiryDate: '2026-12-10', quantity: 0 }), 'INVALID_INPUT');
  await rejectsCode(repo.registerStock({ name: 'a', expiryDate: '2026-12-10', quantity: 10000 }), 'INVALID_INPUT');
  await rejectsCode(repo.registerStock({ barcode: '12 34\u0000', name: 'a', expiryDate: '2026-12-10', quantity: 1 }), 'INVALID_INPUT');
  assert.equal((await repo.listInventory()).length, 0);
});

test('저장 공간 부족 시 QUOTA_EXCEEDED, 앞서 쓴 키도 원상복구', async () => {
  await repo.registerStock({ barcode: '1', name: '기존', expiryDate: '2026-12-10', quantity: 1 });
  const before = { p: mem.getItem(STORAGE_KEYS.products), i: mem.getItem(STORAGE_KEYS.inventory) };
  mem.failOnKey = STORAGE_KEYS.inventory; // products 는 써지고 inventory 에서 실패
  await rejectsCode(
    repo.registerStock({ barcode: '2', name: '신규', expiryDate: '2026-12-11', quantity: 1 }),
    'QUOTA_EXCEEDED',
  );
  assert.equal(mem.getItem(STORAGE_KEYS.products), before.p, 'products 롤백');
  assert.equal(mem.getItem(STORAGE_KEYS.inventory), before.i);
});

test('손상된 데이터는 CORRUPTED_DATA (조용히 지우지 않음)', async () => {
  mem.setItem(STORAGE_KEYS.inventory, '{깨진 json');
  await rejectsCode(repo.listInventory(), 'CORRUPTED_DATA');
  assert.equal(mem.getItem(STORAGE_KEYS.inventory), '{깨진 json');
});

test('localStorage 접근 불가 시 UNAVAILABLE', async () => {
  const blocked = {
    getItem() {
      const e = new Error('denied');
      e.name = 'SecurityError';
      throw e;
    },
    setItem() {},
    removeItem() {},
  };
  await rejectsCode(createLocalRepo(blocked).listInventory(), 'UNAVAILABLE');
});

test('백업 내보내기 → 불러오기 왕복', async () => {
  await repo.registerStock({ barcode: '1', name: '신라면', expiryDate: '2026-12-10', quantity: 2 });
  await repo.registerStock({ name: '두부', expiryDate: '2026-12-01', quantity: 1 });
  const backup = await repo.exportAll();
  assert.equal(backup.app, 'mart-expiry');
  assert.equal(backup.schemaVersion, 1);
  assert.equal(backup.products.length, 2);
  assert.equal(backup.inventory.length, 2);

  const other = createLocalRepo(new MemoryStorage());
  await other.registerStock({ name: '지워질 데이터', expiryDate: '2026-12-01', quantity: 1 });
  const result = await other.importAll(JSON.parse(JSON.stringify(backup)));
  assert.deepEqual(result, { products: 2, inventory: 2 });
  assert.deepEqual(await other.listInventory(), await repo.listInventory());
  assert.deepEqual(
    (await other.listProducts()).map((p) => p.id).sort(),
    (await repo.listProducts()).map((p) => p.id).sort(),
  );
  // 문자열로 넘겨도 됨
  await other.importAll(JSON.stringify(backup));
});

test('잘못된 백업은 거부하고 기존 데이터 보존', async () => {
  await repo.registerStock({ barcode: '1', name: '기존', expiryDate: '2026-12-10', quantity: 1 });
  const good = await repo.exportAll();
  const snapshot = await repo.listInventory();

  const bad = [
    '이건 JSON 아님',
    { ...good, app: 'other-app' },
    { ...good, schemaVersion: 99 },
    { ...good, products: 'x' },
    { ...good, inventory: [{ ...good.inventory[0], expiryDate: '2026-13-01' }] },
    { ...good, inventory: [{ ...good.inventory[0], quantity: 0 }] },
    { ...good, inventory: [{ ...good.inventory[0], productId: '없음' }] },
    { ...good, inventory: [good.inventory[0], good.inventory[0]] },
    { ...good, products: [...good.products, { ...good.products[0], id: 'dup-barcode' }] },
    { ...good, products: [{ ...good.products[0], name: '' }] },
  ];
  for (const b of bad) {
    await rejectsCode(repo.importAll(b), 'INVALID_BACKUP');
  }
  assert.deepEqual(await repo.listInventory(), snapshot);
});

test('재고 수정: 수량·유통기한 변경', async () => {
  const { item } = await repo.registerStock({ name: '콜라', expiryDate: '2026-12-10', quantity: 3 });
  const r = await repo.updateInventory(item.id, { quantity: 8, expiryDate: '2026-12-12' });
  assert.equal(r.merged, false);
  assert.equal(r.removedId, null);
  assert.equal(r.item.id, item.id);
  assert.equal(r.item.quantity, 8);
  assert.equal(r.item.expiryDate, '2026-12-12');
  assert.deepEqual(await repo.listInventory(), [r.item]);
  // 일부만 바꾸기
  assert.equal((await repo.updateInventory(item.id, { quantity: 2 })).item.expiryDate, '2026-12-12');
  await rejectsCode(repo.updateInventory(item.id, { quantity: 0 }), 'INVALID_INPUT');
  await rejectsCode(repo.updateInventory(item.id, { expiryDate: '2026-02-30' }), 'INVALID_INPUT');
  await rejectsCode(repo.updateInventory('없음', { quantity: 1 }), 'NOT_FOUND');
});

test('재고 수정: 같은 상품·같은 유통기한과 겹치면 합치기', async () => {
  const a = (await repo.registerStock({ barcode: '1', name: '우유', expiryDate: '2026-12-10', quantity: 2 })).item;
  const b = (await repo.registerStock({ barcode: '1', name: '우유', expiryDate: '2026-12-12', quantity: 5 })).item;
  await repo.registerStock({ name: '다른 상품', expiryDate: '2026-12-12', quantity: 1 });
  const r = await repo.updateInventory(a.id, { quantity: 3, expiryDate: '2026-12-12' });
  assert.equal(r.merged, true);
  assert.equal(r.removedId, a.id);
  assert.equal(r.item.id, b.id);
  assert.equal(r.item.quantity, 8);
  const list = await repo.listInventory();
  assert.equal(list.length, 2, '우유는 한 줄, 다른 상품은 그대로');
  assert.equal(list.find((i) => i.productName === '우유').quantity, 8);
});

test('제품 수정: 이름 변경 시 재고 이름도 함께', async () => {
  const r1 = await repo.registerStock({ barcode: '880', name: '비비고)고기만두', expiryDate: '2026-12-10', quantity: 1 });
  await repo.registerStock({ barcode: '880', name: '비비고)고기만두', expiryDate: '2026-12-20', quantity: 2 });
  await repo.registerStock({ name: '삼립)단팥호빵', expiryDate: '2026-12-10', quantity: 1 });
  const r = await repo.updateProduct(r1.product.id, { name: '비비고)왕교자' });
  assert.equal(r.inventoryUpdated, 2);
  assert.equal(r.product.name, '비비고)왕교자');
  const names = (await repo.listInventory()).map((i) => i.productName).sort();
  assert.deepEqual(names, ['비비고)왕교자', '비비고)왕교자', '삼립)단팥호빵']);
  assert.equal((await repo.getProductByBarcode('880')).name, '비비고)왕교자');
  await rejectsCode(repo.updateProduct(r1.product.id, { name: '  ' }), 'INVALID_INPUT');
  await rejectsCode(repo.updateProduct('없음', { name: 'a' }), 'NOT_FOUND');
});

test('제품 수정: 바코드 변경·삭제, 다른 제품 바코드와 중복이면 CONFLICT', async () => {
  const a = (await repo.registerStock({ barcode: '111', name: 'A', expiryDate: '2026-12-10', quantity: 1 })).product;
  const b = (await repo.registerStock({ barcode: '222', name: 'B', expiryDate: '2026-12-10', quantity: 1 })).product;
  await rejectsCode(repo.updateProduct(a.id, { barcode: '222' }), 'CONFLICT');
  const r = await repo.updateProduct(a.id, { barcode: '333' });
  assert.equal(r.product.barcode, '333');
  assert.equal((await repo.listInventory()).find((i) => i.productId === a.id).barcode, '333');
  assert.equal(await repo.getProductByBarcode('111'), null);
  const cleared = await repo.updateProduct(b.id, { barcode: '' });
  assert.equal(cleared.product.barcode, null, '빈 값 = 바코드 없음');
});

test('제품 삭제: 재고가 남아 있으면 CONFLICT, 없으면 삭제', async () => {
  const { product, item } = await repo.registerStock({ name: '두부', expiryDate: '2026-12-10', quantity: 1 });
  await assert.rejects(repo.deleteProduct(product.id), (e) => e.code === 'CONFLICT' && e.inventoryCount === 1);
  assert.equal((await repo.listProducts()).length, 1);
  await repo.removeInventory(item.id);
  const removed = await repo.deleteProduct(product.id);
  assert.equal(removed.id, product.id);
  assert.equal((await repo.listProducts()).length, 0);
  await rejectsCode(repo.deleteProduct(product.id), 'NOT_FOUND');
});

test('되돌리기: 그 사이 제품 이름이 바뀌었으면 새 이름으로 복구', async () => {
  const { product, item } = await repo.registerStock({ name: '우유', expiryDate: '2026-12-10', quantity: 1 });
  const removed = await repo.removeInventory(item.id);
  await repo.updateProduct(product.id, { name: '서울우유 1L' });
  const restored = await repo.restoreInventory(removed);
  assert.equal(restored.productName, '서울우유 1L');
});
