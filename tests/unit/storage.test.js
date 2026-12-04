import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createLocalRepo, STORAGE_KEYS, LEGACY_KEYS, StorageError } from '../../js/storage.js';

/** localStorage 와 같은 동작을 하는 가짜 저장소 (용량 제한 흉내 가능) */
class MemoryStorage {
  constructor(init = {}) {
    this.map = new Map(Object.entries(init));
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

const reg = (name, expiryDate, quantity = 1) => repo.registerStock({ name, expiryDate, quantity });

test('모든 메서드는 Promise 를 반환한다', () => {
  const calls = {
    listProducts: [],
    searchProducts: ['a'],
    upsertProduct: [{ name: 'a' }],
    updateProduct: ['x', {}],
    mergeProducts: ['x', 'y'],
    deleteProduct: ['x'],
    listInventory: [],
    registerStock: [{ name: 'a', expiryDate: '2026-12-05', quantity: 1 }],
    adjustQuantity: ['x', 1],
    updateInventory: ['x', {}],
    removeInventory: ['x'],
    removeInventoryMany: [['x']],
    restoreInventory: [null],
    exportAll: [],
    importAll: [{}],
  };
  for (const [name, args] of Object.entries(calls)) {
    const r = repo[name](...args);
    assert.ok(r instanceof Promise, name);
    r.catch(() => {});
  }
  assert.equal(repo.getProductByBarcode, undefined, '바코드 조회는 제거됨');
});

test('등록 → 상품 사전 자동 저장, 저장 형식에 바코드 없음 (v2 키)', async () => {
  const r = await reg('  신라면  ', '2026-12-05', 3);
  assert.equal(r.merged, false);
  assert.equal(r.product.name, '신라면');
  assert.equal(r.item.productId, r.product.id);
  assert.equal(r.item.quantity, 3);
  const rawI = JSON.parse(mem.getItem(STORAGE_KEYS.inventory));
  assert.deepEqual(Object.keys(rawI[0]).sort(), ['createdAt', 'expiryDate', 'id', 'productId', 'productName', 'quantity']);
  const rawP = JSON.parse(mem.getItem(STORAGE_KEYS.products));
  assert.deepEqual(Object.keys(rawP[0]).sort(), ['id', 'name', 'updatedAt']);
  assert.equal(mem.getItem(LEGACY_KEYS.inventory), null, 'v1 키에는 쓰지 않음');
});

test('같은 이름 = 같은 제품 (공백·대소문자 차이 무시)', async () => {
  const a = await reg('비비고)고기만두', '2026-12-05');
  const b = await reg('비비고)고기만두 ', '2026-12-07');
  const c = await reg('Coca Cola', '2026-12-05');
  const d = await reg('coca  cola', '2026-12-09');
  assert.equal(a.product.id, b.product.id);
  assert.equal(c.product.id, d.product.id);
  assert.equal((await repo.listProducts()).length, 2);
});

test('새로 만든 저장소 인스턴스(= 새로고침)에서도 데이터 유지', async () => {
  await reg('우유', '2026-12-01');
  assert.equal((await createLocalRepo(mem).listInventory()).length, 1);
});

test('같은 상품 + 같은 유통기한은 수량 합산, 다른 유통기한은 별도 항목', async () => {
  await reg('우유', '2026-12-01', 2);
  const again = await reg('우유', '2026-12-01', 5);
  assert.equal(again.merged, true);
  assert.equal(again.item.quantity, 7);
  await reg('우유', '2026-12-03', 1);
  assert.equal((await repo.listInventory()).length, 2);
});

test('자동완성 검색은 초성 포함', async () => {
  await repo.upsertProduct({ name: '신라면' });
  await repo.upsertProduct({ name: '진라면' });
  await repo.upsertProduct({ name: '새우깡' });
  assert.deepEqual((await repo.searchProducts('ㅅㄹㅁ')).map((p) => p.name), ['신라면']);
  assert.deepEqual((await repo.searchProducts('라면')).map((p) => p.name).sort(), ['신라면', '진라면']);
});

test('재고 목록은 유통기한 오름차순', async () => {
  await reg('C', '2026-12-10');
  await reg('A', '2026-11-28');
  await reg('B', '2026-12-01');
  assert.deepEqual((await repo.listInventory()).map((i) => i.productName), ['A', 'B', 'C']);
});

test('수량 증감과 하한/상한', async () => {
  const { item } = await reg('콜라', '2026-12-10', 3);
  assert.equal((await repo.adjustQuantity(item.id, 5)).quantity, 8);
  assert.equal((await repo.adjustQuantity(item.id, -5)).quantity, 3);
  await rejectsCode(repo.adjustQuantity(item.id, -3), 'INVALID_INPUT');
  await rejectsCode(repo.adjustQuantity('없는id', 1), 'NOT_FOUND');
});

test('재고 수정: 수량·유통기한, 같은 날짜와 겹치면 합치기', async () => {
  const a = (await reg('우유', '2026-12-10', 2)).item;
  const b = (await reg('우유', '2026-12-12', 5)).item;
  const r1 = await repo.updateInventory(a.id, { quantity: 3 });
  assert.equal(r1.item.quantity, 3);
  const r2 = await repo.updateInventory(a.id, { expiryDate: '2026-12-12' });
  assert.equal(r2.merged, true);
  assert.equal(r2.removedId, a.id);
  assert.equal(r2.item.id, b.id);
  assert.equal(r2.item.quantity, 8);
  assert.equal((await repo.listInventory()).length, 1);
  await rejectsCode(repo.updateInventory(b.id, { quantity: 0 }), 'INVALID_INPUT');
});

test('폐기/완료 후 되돌리기', async () => {
  const { item } = await reg('콜라', '2026-12-10', 4);
  const removed = await repo.removeInventory(item.id);
  assert.equal((await repo.listInventory()).length, 0);
  assert.deepEqual(await repo.restoreInventory(removed), item);
  await rejectsCode(repo.restoreInventory(removed), 'INVALID_INPUT');
});

test('일괄 폐기: 여러 항목을 한 번에, 하나라도 없으면 아무것도 지우지 않음', async () => {
  const a = (await reg('신라면', '2026-12-10', 2)).item;
  const b = (await reg('신라면', '2026-12-05', 3)).item;
  const c = (await reg('두부', '2026-12-05', 1)).item;
  await rejectsCode(repo.removeInventoryMany([a.id, '없음']), 'NOT_FOUND');
  assert.equal((await repo.listInventory()).length, 3);
  const removed = await repo.removeInventoryMany([a.id, b.id]);
  assert.deepEqual(removed.map((r) => r.expiryDate), ['2026-12-05', '2026-12-10'], '유통기한 순');
  assert.deepEqual((await repo.listInventory()).map((i) => i.id), [c.id]);
  for (const r of removed) await repo.restoreInventory(r);
  assert.equal((await repo.listInventory()).length, 3, '되돌리기');
  await rejectsCode(repo.removeInventoryMany([]), 'INVALID_INPUT');
});

test('제품 이름 수정 → 재고 이름도 함께, 이미 있는 이름이면 CONFLICT(그 제품 정보 포함)', async () => {
  const p1 = (await reg('비비고)고기만두', '2026-12-10')).product;
  await reg('비비고)고기만두', '2026-12-20', 2);
  const p2 = (await reg('비비고)왕교자', '2026-12-10')).product;
  await assert.rejects(
    repo.updateProduct(p1.id, { name: ' 비비고)왕교자 ' }),
    (e) => e.code === 'CONFLICT' && e.existingProduct.id === p2.id,
  );
  const r = await repo.updateProduct(p1.id, { name: '비비고)김치만두' });
  assert.equal(r.inventoryUpdated, 2);
  const names = (await repo.listInventory()).map((i) => i.productName).sort();
  assert.deepEqual(names, ['비비고)김치만두', '비비고)김치만두', '비비고)왕교자']);
  // 자기 이름의 띄어쓰기만 고치는 건 허용
  assert.equal((await repo.updateProduct(p2.id, { name: '비비고) 왕교자' })).product.name, '비비고) 왕교자');
});

test('제품 합치기: 재고 이동, 같은 유통기한은 수량 합산, 원래 제품 삭제', async () => {
  const from = (await reg('서울우유1L', '2026-12-10', 2)).product;
  await reg('서울우유1L', '2026-12-12', 1);
  const to = (await reg('서울우유 1L', '2026-12-10', 3)).product;
  const r = await repo.mergeProducts(from.id, to.id);
  assert.equal(r.product.id, to.id);
  assert.equal(r.combinedLots, 1);
  assert.equal(r.movedLots, 1);
  const inv = await repo.listInventory();
  assert.deepEqual(inv.map((i) => [i.productId, i.productName, i.expiryDate, i.quantity]), [
    [to.id, '서울우유 1L', '2026-12-10', 5],
    [to.id, '서울우유 1L', '2026-12-12', 1],
  ]);
  assert.deepEqual((await repo.listProducts()).map((p) => p.id), [to.id]);
  await rejectsCode(repo.mergeProducts(to.id, to.id), 'INVALID_INPUT');
  await rejectsCode(repo.mergeProducts('없음', to.id), 'NOT_FOUND');
});

test('제품 삭제: 재고가 남아 있으면 CONFLICT, 없으면 삭제', async () => {
  const { product, item } = await reg('두부', '2026-12-10');
  await assert.rejects(repo.deleteProduct(product.id), (e) => e.code === 'CONFLICT' && e.inventoryCount === 1);
  await repo.removeInventory(item.id);
  assert.equal((await repo.deleteProduct(product.id)).id, product.id);
  assert.equal((await repo.listProducts()).length, 0);
});

test('입력 검증', async () => {
  await rejectsCode(reg('   ', '2026-12-10'), 'INVALID_INPUT');
  await rejectsCode(reg('a', '2026-02-30'), 'INVALID_INPUT');
  await rejectsCode(reg('a', '261210'), 'INVALID_INPUT');
  await rejectsCode(reg('a', '2026-12-10', 0), 'INVALID_INPUT');
  await rejectsCode(reg('a', '2026-12-10', 10000), 'INVALID_INPUT');
  assert.equal((await repo.listInventory()).length, 0);
});

test('저장 공간 부족 시 QUOTA_EXCEEDED, 앞서 쓴 키도 원상복구', async () => {
  await reg('기존', '2026-12-10');
  const before = { p: mem.getItem(STORAGE_KEYS.products), i: mem.getItem(STORAGE_KEYS.inventory) };
  mem.failOnKey = STORAGE_KEYS.inventory;
  await rejectsCode(reg('신규', '2026-12-11'), 'QUOTA_EXCEEDED');
  assert.equal(mem.getItem(STORAGE_KEYS.products), before.p);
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

/* ---------------- v1 → v2 자동 변환 ---------------- */

const V1_PRODUCTS = [
  { id: 'p1', barcode: '8801043014809', name: '신라면', updatedAt: '2026-11-30T01:00:00.000Z' },
  { id: 'p2', barcode: '8801043000000', name: '신라면 ', updatedAt: '2026-12-01T01:00:00.000Z' }, // 같은 이름(바코드만 다름)
  { id: 'p3', barcode: null, name: '두부', updatedAt: '2026-11-30T01:00:00.000Z' },
];
const V1_INVENTORY = [
  { id: 'i1', productId: 'p1', productName: '신라면', barcode: '8801043014809', expiryDate: '2026-12-10', quantity: 2, createdAt: '2026-11-30T01:00:00.000Z' },
  { id: 'i2', productId: 'p2', productName: '신라면', barcode: '8801043000000', expiryDate: '2026-12-10', quantity: 3, createdAt: '2026-12-01T01:00:00.000Z' },
  { id: 'i3', productId: 'p1', productName: '신라면', barcode: '8801043014809', expiryDate: '2026-12-15', quantity: 1, createdAt: '2026-11-30T02:00:00.000Z' },
  { id: 'i4', productId: 'p3', productName: '두부', barcode: null, expiryDate: '2026-12-05', quantity: 4, createdAt: '2026-11-30T03:00:00.000Z' },
];

test('v1 데이터 자동 변환: 바코드 제거, 같은 이름 제품 합치기, 같은 날짜 수량 합산, v1 원본 보관', async () => {
  const v1 = {
    [LEGACY_KEYS.products]: JSON.stringify(V1_PRODUCTS),
    [LEGACY_KEYS.inventory]: JSON.stringify(V1_INVENTORY),
  };
  mem = new MemoryStorage(v1);
  repo = createLocalRepo(mem);

  const products = await repo.listProducts();
  assert.deepEqual(products.map((p) => [p.id, p.name]).sort(), [['p2', '신라면'], ['p3', '두부']].sort(), '최근 쓴 제품(p2)을 남김');
  for (const p of products) assert.equal('barcode' in p, false);

  const inv = await repo.listInventory();
  assert.deepEqual(inv.map((i) => [i.id, i.productId, i.expiryDate, i.quantity]), [
    ['i4', 'p3', '2026-12-05', 4],
    ['i1', 'p2', '2026-12-10', 5], // i1(2) + i2(3) — 먼저 등록된 i1을 남김
    ['i3', 'p2', '2026-12-15', 1],
  ]);
  for (const i of inv) assert.equal('barcode' in i, false);

  assert.equal(mem.getItem(LEGACY_KEYS.products), v1[LEGACY_KEYS.products], 'v1 원본은 그대로 보관');
  assert.equal(mem.getItem(LEGACY_KEYS.inventory), v1[LEGACY_KEYS.inventory]);

  // 한 번만 변환: v2에 쓴 뒤에는 v1을 다시 읽지 않는다
  await repo.removeInventoryMany(inv.map((i) => i.id));
  assert.equal((await createLocalRepo(mem).listInventory()).length, 0);
});

test('v1·v2 데이터가 모두 없으면 빈 상태 (변환 없음)', async () => {
  assert.deepEqual(await repo.listInventory(), []);
  assert.equal(mem.getItem(STORAGE_KEYS.inventory), null);
});

/* ---------------- 백업 / 복원 ---------------- */

test('백업 내보내기(v2) → 불러오기 왕복', async () => {
  await reg('신라면', '2026-12-10', 2);
  await reg('두부', '2026-12-01');
  const backup = await repo.exportAll();
  assert.equal(backup.schemaVersion, 2);
  assert.equal(backup.products.length, 2);
  for (const p of backup.products) assert.equal('barcode' in p, false);

  const other = createLocalRepo(new MemoryStorage());
  await other.registerStock({ name: '지워질 데이터', expiryDate: '2026-12-01', quantity: 1 });
  assert.deepEqual(await other.importAll(JSON.parse(JSON.stringify(backup))), { products: 2, inventory: 2 });
  assert.deepEqual(await other.listInventory(), await repo.listInventory());
  await other.importAll(JSON.stringify(backup)); // 문자열도 가능
});

test('예전(v1, 바코드 포함) 백업도 불러오기 가능: 바코드 제거 + 같은 이름 합치기', async () => {
  const v1Backup = { app: 'mart-expiry', schemaVersion: 1, exportedAt: '2026-12-01T00:00:00.000Z', products: V1_PRODUCTS, inventory: V1_INVENTORY };
  const r = await repo.importAll(v1Backup);
  assert.deepEqual(r, { products: 2, inventory: 3 });
  const inv = await repo.listInventory();
  assert.equal(inv.find((i) => i.expiryDate === '2026-12-10').quantity, 5);
  for (const i of inv) assert.equal('barcode' in i, false);
});

test('잘못된 백업은 거부하고 기존 데이터 보존', async () => {
  await reg('기존', '2026-12-10');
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
    { ...good, products: [{ ...good.products[0], name: '' }] },
  ];
  for (const b of bad) await rejectsCode(repo.importAll(b), 'INVALID_BACKUP');
  assert.deepEqual(await repo.listInventory(), snapshot);
});
