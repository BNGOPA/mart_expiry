// 데이터 저장소 추상화 계층
//
// 규칙
//  - 화면 코드(app.js, views/, ui/)는 localStorage를 직접 쓰지 않고, 반드시 StorageRepo만 호출한다.
//  - 모든 메서드는 async (Promise 반환) → 나중에 서버(Firebase) 구현으로 교체해도 호출부는 그대로.
//  - 반환값은 항상 복사본이다. 받은 객체를 고쳐도 저장된 값은 바뀌지 않는다 (서버 API와 같은 동작).
//  - 실패하면 StorageError를 throw 한다. err.code 로 원인을 구분한다.
//
// 제품 구분 기준 (v2): 상품명. "같은 이름 = 같은 제품" (앞뒤·연속 공백, 대소문자 차이는 같은 이름으로 본다)
//
// 카테고리 (0.5.0): 제품(products)에만 저장한다. 재고는 productId로 자기 제품의 카테고리를 따른다.
//   → 제품 하나의 카테고리를 바꾸면 그 제품의 재고 전체가 함께 바뀐다 (재고 쪽은 고칠 것이 없음).
//   기본값은 '식품'. 카테고리가 없는 예전 데이터·백업은 읽을 때 자동으로 '식품'을 채운다 (스키마는 v2 그대로).
//
// Firebase(Firestore) 이관 대비: 메서드 하나 = 한 번에 끝나는(원자적) 작업 하나.
//   updateProduct·mergeProducts·updateProductCategories·removeInventoryMany → 일괄 쓰기(batch),
//   registerStock·updateInventory → 트랜잭션으로 그대로 옮길 수 있다.
//
// 서버 이관 시: 같은 메서드를 가진 구현체를 만들고 맨 아래 `export const StorageRepo = ...` 한 줄만 바꾼다.

import { rankProducts } from './koreanSearch.js';
import { isValidISODate } from './dateUtil.js';

export const SCHEMA_VERSION = 2;
export const APP_ID = 'mart-expiry';

/** 현재 저장 위치 (v2: 바코드 없음) */
export const STORAGE_KEYS = Object.freeze({
  products: 'martExpiry.v2.products',
  inventory: 'martExpiry.v2.inventory',
});

/** 예전 저장 위치 (v1: 바코드 포함). 자동 변환 후에도 지우지 않고 보관한다 (문제 시 되돌리기용) */
export const LEGACY_KEYS = Object.freeze({
  products: 'martExpiry.v1.products',
  inventory: 'martExpiry.v1.inventory',
});

export const QUANTITY_MIN = 1;
export const QUANTITY_MAX = 9999;
const NAME_MAX = 100;

/** 카테고리 기본값: 새 상품, 카테고리가 없는 예전 데이터·백업은 모두 이 값 */
export const DEFAULT_CATEGORY = '식품';
/**
 * 카테고리 표시 순서 (재고 현황 필터 버튼 순서). 여기에 없는 카테고리는 뒤에 가나다순.
 * 세부 카테고리를 정하면 여기에 추가한다 (예: '유제품', '음료', '과자', '냉동', '생필품').
 */
export const CATEGORY_ORDER = Object.freeze([DEFAULT_CATEGORY]);
export const CATEGORY_MAX = 20;

export const ErrorCode = Object.freeze({
  INVALID_INPUT: 'INVALID_INPUT', // 잘못된 값 (빈 이름, 잘못된 날짜, 수량 범위 등)
  NOT_FOUND: 'NOT_FOUND', // 없는 id
  QUOTA_EXCEEDED: 'QUOTA_EXCEEDED', // 저장 공간 부족
  UNAVAILABLE: 'UNAVAILABLE', // localStorage 사용 불가 (차단·사생활 보호 모드 등)
  CORRUPTED_DATA: 'CORRUPTED_DATA', // 저장된 데이터가 깨져 읽을 수 없음
  INVALID_BACKUP: 'INVALID_BACKUP', // 불러온 백업 파일 형식 오류
  CONFLICT: 'CONFLICT', // 다른 데이터와 충돌 (같은 이름 제품이 이미 있음, 재고가 남은 제품 삭제 등)
});

export class StorageError extends Error {
  constructor(code, message, cause) {
    super(message);
    this.name = 'StorageError';
    this.code = code;
    if (cause !== undefined) this.cause = cause;
  }
}

/* ------------------------------------------------------------------ */
/* 공통 유틸                                                            */
/* ------------------------------------------------------------------ */

function generateId() {
  const c = globalThis.crypto;
  if (c && typeof c.randomUUID === 'function') return c.randomUUID();
  // HTTPS가 아닌 주소(예: http://192.168.x.x)에서는 randomUUID가 없다 → 같은 형식으로 직접 생성
  const bytes = new Uint8Array(16);
  if (c && typeof c.getRandomValues === 'function') {
    c.getRandomValues(bytes);
  } else {
    for (let i = 0; i < 16; i++) bytes[i] = Math.floor(Math.random() * 256);
  }
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

const nowISO = () => new Date().toISOString();
const clone = (v) => (v == null ? v : JSON.parse(JSON.stringify(v)));
const invalid = (msg) => new StorageError(ErrorCode.INVALID_INPUT, msg);
const notFound = (msg) => new StorageError(ErrorCode.NOT_FOUND, msg);

/** 상품명 정규화: NFC, 앞뒤 공백 제거, 연속 공백 1칸 */
export function normalizeName(name) {
  if (typeof name !== 'string') return '';
  return name.normalize('NFC').replace(/\s+/g, ' ').trim();
}

/** 같은 제품인지 비교할 때 쓰는 키 (대소문자 무시) */
export const nameKey = (name) => normalizeName(name).toLowerCase();

function checkName(name) {
  const n = normalizeName(name);
  if (!n) throw invalid('상품명을 입력해 주세요.');
  if ([...n].length > NAME_MAX) throw invalid(`상품명은 ${NAME_MAX}자 이하로 입력해 주세요.`);
  return n;
}

/** 카테고리 이름 정규화 (상품명과 같은 규칙: NFC, 앞뒤·연속 공백 정리) */
export function normalizeCategory(category) {
  return normalizeName(category);
}

function checkCategory(category) {
  const c = normalizeCategory(category);
  if (!c) throw invalid('카테고리를 입력해 주세요.');
  if ([...c].length > CATEGORY_MAX) throw invalid(`카테고리는 ${CATEGORY_MAX}자 이하로 입력해 주세요.`);
  return c;
}

/** 저장된 카테고리 값이 없거나 올바르지 않으면 기본값 ('식품') */
function categoryOr(category) {
  const c = normalizeCategory(category);
  return c && [...c].length <= CATEGORY_MAX ? c : DEFAULT_CATEGORY;
}

/** 카테고리 정렬 기준: CATEGORY_ORDER 순서 → 나머지는 가나다순 */
export function compareCategory(a, b) {
  const rank = (c) => {
    const i = CATEGORY_ORDER.indexOf(c);
    return i < 0 ? CATEGORY_ORDER.length : i;
  };
  return rank(a) - rank(b) || a.localeCompare(b, 'ko');
}

function checkExpiry(expiryDate) {
  if (!isValidISODate(expiryDate)) throw invalid('유통기한 날짜가 올바르지 않습니다.');
  return expiryDate;
}

function checkQuantity(quantity) {
  if (!Number.isInteger(quantity) || quantity < QUANTITY_MIN || quantity > QUANTITY_MAX) {
    throw invalid(`수량은 ${QUANTITY_MIN}~${QUANTITY_MAX} 사이의 정수여야 합니다.`);
  }
  return quantity;
}

function sortInventory(items) {
  return items.sort(
    (a, b) => a.expiryDate.localeCompare(b.expiryDate) || a.createdAt.localeCompare(b.createdAt),
  );
}

const isIsoTimestamp = (v) => typeof v === 'string' && !Number.isNaN(Date.parse(v));
const isNonEmptyString = (v) => typeof v === 'string' && v.trim() !== '';

/** 저장 형식으로 정리 (바코드 등 v1의 다른 필드는 버리고, 카테고리가 없으면 기본값) */
const toProduct = (p) => ({ id: p.id, name: p.name, category: categoryOr(p.category), updatedAt: p.updatedAt });
const toItem = (it) => ({
  id: it.id,
  productId: it.productId,
  productName: it.productName,
  expiryDate: it.expiryDate,
  quantity: it.quantity,
  createdAt: it.createdAt,
});

/**
 * 같은 이름 제품을 하나로 합치고, 같은 제품 + 같은 유통기한 재고는 수량을 합친다.
 * (v1 → v2 자동 변환, 백업 불러오기에서 사용)
 * 남기는 제품: 같은 이름 중 가장 최근에 쓴 것. 남기는 재고: 같은 날짜 중 먼저 등록된 것.
 */
export function consolidate(products, inventory) {
  const keepByKey = new Map();
  const remap = new Map(); // 원래 제품 id → 남길 제품 id
  for (const p of [...products].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))) {
    const k = nameKey(p.name);
    const keep = keepByKey.get(k);
    if (keep) {
      remap.set(p.id, keep.id);
    } else {
      keepByKey.set(k, p);
      remap.set(p.id, p.id);
    }
  }
  const keptProducts = products.filter((p) => remap.get(p.id) === p.id).map(toProduct);
  const nameOf = new Map(keptProducts.map((p) => [p.id, p.name]));

  const lots = new Map();
  const keptItems = [];
  for (const it of sortInventory([...inventory])) {
    const productId = remap.get(it.productId);
    if (!productId) continue; // 사전에 없는 제품의 재고 (정상 데이터에는 없음)
    const key = `${productId}|${it.expiryDate}`;
    const same = lots.get(key);
    if (same) {
      same.quantity = Math.min(QUANTITY_MAX, same.quantity + it.quantity);
      continue;
    }
    const lot = toItem({ ...it, productId, productName: nameOf.get(productId) });
    lots.set(key, lot);
    keptItems.push(lot);
  }
  return {
    products: keptProducts,
    inventory: keptItems,
    mergedProducts: products.length - keptProducts.length,
    mergedLots: inventory.length - keptItems.length,
  };
}

/* ------------------------------------------------------------------ */
/* 백업 파일 검증                                                       */
/* ------------------------------------------------------------------ */

function validateBackup(raw) {
  let data = raw;
  if (typeof raw === 'string') {
    try {
      data = JSON.parse(raw);
    } catch (e) {
      throw new StorageError(ErrorCode.INVALID_BACKUP, 'JSON 파일을 읽을 수 없습니다.', e);
    }
  }
  const fail = (msg) => {
    throw new StorageError(ErrorCode.INVALID_BACKUP, msg);
  };

  if (!data || typeof data !== 'object' || Array.isArray(data)) fail('백업 파일 형식이 아닙니다.');
  if (data.app !== APP_ID) fail('이 앱에서 만든 백업 파일이 아닙니다.');
  // v1(바코드 포함) 백업도 받는다 → 바코드는 버리고 같은 이름 제품은 합친다
  if (data.schemaVersion !== 1 && data.schemaVersion !== SCHEMA_VERSION) {
    fail(`지원하지 않는 백업 버전입니다 (파일: ${data.schemaVersion}, 앱: ${SCHEMA_VERSION}).`);
  }
  if (!Array.isArray(data.products) || !Array.isArray(data.inventory)) {
    fail('백업 파일에 products / inventory 목록이 없습니다.');
  }

  const products = [];
  const productIds = new Set();
  data.products.forEach((p, i) => {
    const where = `상품 ${i + 1}번째 항목`;
    if (!p || typeof p !== 'object') fail(`${where}이 올바르지 않습니다.`);
    if (!isNonEmptyString(p.id) || productIds.has(p.id)) fail(`${where}: id가 없거나 중복입니다.`);
    let name;
    try {
      name = checkName(p.name);
    } catch (e) {
      fail(`${where}: ${e.message}`);
    }
    if (!isIsoTimestamp(p.updatedAt)) fail(`${where}: updatedAt이 올바르지 않습니다.`);
    productIds.add(p.id);
    // 카테고리가 없는 예전 백업(v1, 0.4.0 이전 v2)은 '식품'으로
    products.push({ id: p.id, name, category: categoryOr(p.category), updatedAt: p.updatedAt });
  });

  const inventory = [];
  const itemIds = new Set();
  data.inventory.forEach((it, i) => {
    const where = `재고 ${i + 1}번째 항목`;
    if (!it || typeof it !== 'object') fail(`${where}이 올바르지 않습니다.`);
    if (!isNonEmptyString(it.id) || itemIds.has(it.id)) fail(`${where}: id가 없거나 중복입니다.`);
    if (!productIds.has(it.productId)) fail(`${where}: 상품 사전에 없는 productId입니다.`);
    let productName;
    try {
      productName = checkName(it.productName);
      checkExpiry(it.expiryDate);
      checkQuantity(it.quantity);
    } catch (e) {
      fail(`${where}: ${e.message}`);
    }
    if (!isIsoTimestamp(it.createdAt)) fail(`${where}: createdAt이 올바르지 않습니다.`);
    itemIds.add(it.id);
    inventory.push(toItem({ ...it, productName }));
  });

  return consolidate(products, inventory);
}

/* ------------------------------------------------------------------ */
/* localStorage 구현체                                                  */
/* ------------------------------------------------------------------ */

/**
 * localStorage 기반 저장소를 만든다.
 * @param {Storage} [storage] 테스트에서는 가짜 저장소를 넣는다. 생략하면 브라우저 localStorage.
 */
export function createLocalRepo(storage) {
  function getStorage() {
    try {
      const s = storage ?? globalThis.localStorage;
      if (!s) throw new Error('localStorage 없음');
      return s;
    } catch (e) {
      throw new StorageError(
        ErrorCode.UNAVAILABLE,
        '이 브라우저에서는 데이터를 저장할 수 없습니다. (사생활 보호 모드나 저장소 차단 설정을 확인해 주세요)',
        e,
      );
    }
  }

  function readRaw(key) {
    try {
      return getStorage().getItem(key);
    } catch (e) {
      if (e instanceof StorageError) throw e;
      throw new StorageError(ErrorCode.UNAVAILABLE, '저장된 데이터를 읽을 수 없습니다.', e);
    }
  }

  function parseList(raw) {
    if (raw == null) return [];
    try {
      const list = JSON.parse(raw);
      if (!Array.isArray(list)) throw new Error('배열이 아님');
      return list;
    } catch (e) {
      throw new StorageError(
        ErrorCode.CORRUPTED_DATA,
        '저장된 데이터가 손상되었습니다. 설정 → JSON 불러오기로 백업을 복원해 주세요.',
        e,
      );
    }
  }

  /** 여러 키를 한 번에 저장. 중간에 실패하면 이미 쓴 키를 원래 값으로 되돌린다. */
  function writeLists(changes) {
    const s = getStorage();
    const backup = [];
    try {
      for (const [key, list] of Object.entries(changes)) {
        backup.push([key, s.getItem(key)]);
        s.setItem(key, JSON.stringify(list));
      }
    } catch (e) {
      for (const [key, prev] of backup.reverse()) {
        try {
          if (prev == null) s.removeItem(key);
          else s.setItem(key, prev);
        } catch {
          /* 되돌리기 실패는 무시: 원래 에러를 알리는 것이 우선 */
        }
      }
      const quota =
        e && (e.name === 'QuotaExceededError' || e.name === 'NS_ERROR_DOM_QUOTA_REACHED' || e.code === 22);
      throw quota
        ? new StorageError(
            ErrorCode.QUOTA_EXCEEDED,
            '저장 공간이 부족합니다. 백업 후 오래된 재고를 정리해 주세요.',
            e,
          )
        : new StorageError(ErrorCode.UNAVAILABLE, '데이터를 저장하지 못했습니다.', e);
    }
  }

  /**
   * v1(바코드 포함) → v2 자동 변환. 처음 한 번만.
   * v2 데이터가 아직 없고 v1 데이터가 있으면: 바코드를 버리고, 같은 이름 제품을 합쳐 v2에 쓴다.
   * v1 데이터는 지우지 않는다 (문제가 생기면 되돌릴 수 있게).
   */
  let migrated = false;
  function ensureMigrated() {
    if (migrated) return;
    const hasV2 = readRaw(STORAGE_KEYS.products) != null || readRaw(STORAGE_KEYS.inventory) != null;
    if (!hasV2) {
      const oldProducts = parseList(readRaw(LEGACY_KEYS.products));
      const oldInventory = parseList(readRaw(LEGACY_KEYS.inventory));
      if (oldProducts.length || oldInventory.length) {
        // 앱이 만든 데이터라 정상이어야 하지만, 혹시 깨진 항목은 건너뛴다
        const products = oldProducts
          .filter((p) => p && isNonEmptyString(p.id) && normalizeName(p.name) && isIsoTimestamp(p.updatedAt))
          .map((p) => ({ id: p.id, name: normalizeName(p.name), updatedAt: p.updatedAt }));
        const inventory = oldInventory.filter(
          (it) =>
            it &&
            isNonEmptyString(it.id) &&
            isValidISODate(it.expiryDate) &&
            Number.isInteger(it.quantity) &&
            it.quantity >= QUANTITY_MIN &&
            isIsoTimestamp(it.createdAt),
        );
        const result = consolidate(products, inventory);
        writeLists({ [STORAGE_KEYS.products]: result.products, [STORAGE_KEYS.inventory]: result.inventory });
      }
    }
    migrated = true;
  }

  /**
   * 카테고리 자동 보정 (0.5.0). 처음 읽을 때 한 번만.
   * 카테고리가 없는(또는 빈) 제품이 있으면 '식품'을 채워 저장한다.
   * 저장에 실패해도(공간 부족 등) 앱은 계속 동작한다: loadProducts가 읽을 때마다 채워 주고,
   * 다음에 제품 목록을 저장할 때 함께 기록된다.
   */
  let categoriesChecked = false;
  function ensureCategories() {
    if (categoriesChecked) return;
    categoriesChecked = true;
    const products = parseList(readRaw(STORAGE_KEYS.products));
    if (products.every((p) => !p || typeof p !== 'object' || categoryOr(p.category) === p.category)) return;
    try {
      writeLists({ [STORAGE_KEYS.products]: products.map(withCategory) });
    } catch {
      /* 읽을 때 채워 주므로 여기서는 무시 */
    }
  }

  const withCategory = (p) =>
    p && typeof p === 'object' && categoryOr(p.category) !== p.category ? { ...p, category: categoryOr(p.category) } : p;

  const loadProducts = () => {
    ensureMigrated();
    ensureCategories();
    return parseList(readRaw(STORAGE_KEYS.products)).map(withCategory);
  };
  const loadInventory = () => {
    ensureMigrated();
    ensureCategories(); // 앱이 재고를 먼저 읽어도 시작할 때 한 번 보정되게
    return parseList(readRaw(STORAGE_KEYS.inventory));
  };

  const findByName = (products, name) => products.find((p) => nameKey(p.name) === nameKey(name)) ?? null;

  /** 메모리 상의 products 배열에서 이름으로 찾아 갱신하거나 새로 만든다 (저장은 호출한 쪽에서) */
  function applyUpsert(products, name) {
    const now = nowISO();
    let product = findByName(products, name);
    if (product) {
      product.updatedAt = now; // 최근 사용 → 자동완성 순위 위로
      return product;
    }
    product = { id: generateId(), name, category: DEFAULT_CATEGORY, updatedAt: now };
    products.push(product);
    return product;
  }

  return {
    /* ---------------- 상품 사전 ---------------- */

    /** 전체 상품 (최근 사용순) */
    async listProducts() {
      const products = loadProducts();
      products.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
      return clone(products);
    },

    /** 자동완성: 부분 일치 + 초성 검색, 순위 정렬 */
    async searchProducts(query, { limit = 8 } = {}) {
      return clone(rankProducts(loadProducts(), query, limit));
    },

    /** 이름으로 찾아 갱신하거나 새로 만든다 (새 제품의 카테고리는 '식품') */
    async upsertProduct({ name } = {}) {
      const n = checkName(name);
      const products = loadProducts();
      const product = applyUpsert(products, n);
      writeLists({ [STORAGE_KEYS.products]: products });
      return clone(product);
    },

    /**
     * 제품 이름 수정. 이 제품의 재고 이름도 함께 바꾼다.
     *   → { product, inventoryUpdated: 함께 바뀐 재고 건수 }
     * 다른 제품이 이미 같은 이름이면 CONFLICT (err.existingProduct 에 그 제품) → 화면에서 합칠지 묻는다.
     */
    async updateProduct(id, { name } = {}) {
      const products = loadProducts();
      const product = products.find((p) => p.id === id);
      if (!product) throw notFound('해당 제품을 찾을 수 없습니다.');
      const nextName = name === undefined ? product.name : checkName(name);
      const other = products.find((p) => p.id !== id && nameKey(p.name) === nameKey(nextName));
      if (other) {
        const err = new StorageError(ErrorCode.CONFLICT, `'${other.name}' 제품이 이미 있습니다.`);
        err.existingProduct = clone(other);
        throw err;
      }
      product.name = nextName;
      product.updatedAt = nowISO();

      const inventory = loadInventory();
      let inventoryUpdated = 0;
      for (const it of inventory) {
        if (it.productId !== id) continue;
        it.productName = nextName;
        inventoryUpdated += 1;
      }
      writeLists(
        inventoryUpdated > 0
          ? { [STORAGE_KEYS.products]: products, [STORAGE_KEYS.inventory]: inventory }
          : { [STORAGE_KEYS.products]: products },
      );
      return { product: clone(product), inventoryUpdated };
    },

    /**
     * 두 제품 합치기: fromId 제품의 재고를 모두 toId 제품으로 옮기고 fromId 제품은 지운다.
     * 같은 유통기한 재고는 수량을 더한다.
     *   → { product: 남은 제품, movedLots: 옮긴 재고 수, combinedLots: 수량을 합친 재고 수 }
     */
    async mergeProducts(fromId, toId) {
      if (fromId === toId) throw invalid('같은 제품끼리는 합칠 수 없습니다.');
      const products = loadProducts();
      const from = products.find((p) => p.id === fromId);
      const to = products.find((p) => p.id === toId);
      if (!from || !to) throw notFound('합칠 제품을 찾을 수 없습니다.');

      const inventory = loadInventory();
      const moving = inventory.filter((it) => it.productId === fromId);
      // 먼저 수량 상한을 확인하고 (중간에 실패하지 않도록) 그다음 반영한다
      for (const it of moving) {
        const same = inventory.find((x) => x.productId === toId && x.expiryDate === it.expiryDate);
        if (same && same.quantity + it.quantity > QUANTITY_MAX) {
          throw invalid(`${it.expiryDate} 재고를 합치면 ${QUANTITY_MAX}개를 넘습니다.`);
        }
      }
      let combinedLots = 0;
      for (const it of moving) {
        const same = inventory.find((x) => x.productId === toId && x.expiryDate === it.expiryDate);
        if (same) {
          same.quantity += it.quantity;
          inventory.splice(inventory.indexOf(it), 1);
          combinedLots += 1;
        } else {
          it.productId = toId;
          it.productName = to.name;
        }
      }
      products.splice(products.indexOf(from), 1);
      to.updatedAt = nowISO();
      writeLists({ [STORAGE_KEYS.products]: products, [STORAGE_KEYS.inventory]: inventory });
      return { product: clone(to), movedLots: moving.length - combinedLots, combinedLots };
    },

    /**
     * 제품 삭제. 이 제품의 재고가 남아 있으면 CONFLICT (재고를 먼저 폐기/완료).
     * 지운 제품을 돌려준다.
     */
    async deleteProduct(id) {
      const products = loadProducts();
      const idx = products.findIndex((p) => p.id === id);
      if (idx < 0) throw notFound('해당 제품을 찾을 수 없습니다.');
      const stock = loadInventory().filter((it) => it.productId === id);
      if (stock.length > 0) {
        const err = new StorageError(
          ErrorCode.CONFLICT,
          `재고 ${stock.length}건이 남아 있어 삭제할 수 없습니다. 재고 현황에서 먼저 폐기/완료해 주세요.`,
        );
        err.inventoryCount = stock.length;
        throw err;
      }
      const [removed] = products.splice(idx, 1);
      writeLists({ [STORAGE_KEYS.products]: products });
      return clone(removed);
    },

    /* ---------------- 카테고리 ---------------- */
    // 카테고리를 바꿔도 updatedAt(최근 사용 순서)은 그대로 둔다 → 일괄 재분류로 자동완성 순서가 흐트러지지 않게.

    /** 쓰고 있는 카테고리와 제품 수 (CATEGORY_ORDER 순서 → 가나다순) → [{ name, productCount }] */
    async listCategories() {
      const counts = new Map();
      for (const p of loadProducts()) counts.set(p.category, (counts.get(p.category) ?? 0) + 1);
      return [...counts.keys()].sort(compareCategory).map((name) => ({ name, productCount: counts.get(name) }));
    },

    /** 제품 1개의 카테고리 변경 → 바뀐 제품 */
    async updateProductCategory(id, category) {
      const c = checkCategory(category);
      const products = loadProducts();
      const product = products.find((p) => p.id === id);
      if (!product) throw notFound('해당 제품을 찾을 수 없습니다.');
      if (product.category !== c) {
        product.category = c;
        writeLists({ [STORAGE_KEYS.products]: products });
      }
      return clone(product);
    },

    /**
     * 여러 제품을 한 카테고리로 일괄 재분류. 하나라도 없는 제품이면 아무것도 바꾸지 않고 NOT_FOUND.
     *   → { products: 대상 제품들, changed: 실제로 카테고리가 바뀐 제품 수 }
     */
    async updateProductCategories(ids, category) {
      if (!Array.isArray(ids) || ids.length === 0) throw invalid('카테고리를 바꿀 제품을 골라 주세요.');
      const c = checkCategory(category);
      const wanted = new Set(ids);
      const products = loadProducts();
      const targets = products.filter((p) => wanted.has(p.id));
      if (targets.length !== wanted.size) throw notFound('일부 제품을 찾을 수 없습니다. 화면을 새로고침해 주세요.');
      let changed = 0;
      for (const p of targets) {
        if (p.category === c) continue;
        p.category = c;
        changed += 1;
      }
      if (changed > 0) writeLists({ [STORAGE_KEYS.products]: products });
      return { products: clone(targets), changed };
    },

    /* ---------------- 재고 ---------------- */

    /** 전체 재고 (유통기한 오름차순, 같으면 먼저 등록한 순). 유통기한별(로트별) 항목 그대로 */
    async listInventory() {
      return clone(sortInventory(loadInventory()));
    },

    /**
     * [등록] 버튼 1번 = 이 메서드 1번.
     * 상품 사전 저장(이름 기준 upsert) + 재고 추가를 한 번에 처리한다.
     * 같은 상품 + 같은 유통기한 재고가 이미 있으면 수량을 합산한다 (merged: true).
     */
    async registerStock({ name, expiryDate, quantity } = {}) {
      const n = checkName(name);
      const exp = checkExpiry(expiryDate);
      const qty = checkQuantity(quantity);

      const products = loadProducts();
      const inventory = loadInventory();
      const product = applyUpsert(products, n);

      let item = inventory.find((it) => it.productId === product.id && it.expiryDate === exp);
      const merged = Boolean(item);
      if (item) {
        const total = item.quantity + qty;
        if (total > QUANTITY_MAX) {
          throw invalid(`합산 수량이 ${QUANTITY_MAX}개를 넘습니다. (현재 ${item.quantity}개)`);
        }
        item.quantity = total;
        item.productName = product.name;
      } else {
        item = {
          id: generateId(),
          productId: product.id,
          productName: product.name,
          expiryDate: exp,
          quantity: qty,
          createdAt: nowISO(),
        };
        inventory.push(item);
      }

      writeLists({ [STORAGE_KEYS.products]: products, [STORAGE_KEYS.inventory]: inventory });
      return { product: clone(product), item: clone(item), merged };
    },

    /**
     * 수량 증감. 절대값이 아닌 증감값을 받으므로 여러 명이 동시에 눌러도 서로 덮어쓰지 않는다.
     * 결과가 1 미만이면 INVALID_INPUT → 재고 제거는 removeInventory로.
     */
    async adjustQuantity(id, delta) {
      if (!Number.isInteger(delta) || delta === 0 || Math.abs(delta) > QUANTITY_MAX) {
        throw invalid('수량 변경 값이 올바르지 않습니다.');
      }
      const inventory = loadInventory();
      const item = inventory.find((it) => it.id === id);
      if (!item) throw notFound('해당 재고를 찾을 수 없습니다.');
      const next = item.quantity + delta;
      if (next < QUANTITY_MIN) {
        throw invalid(`수량은 ${QUANTITY_MIN}개 아래로 줄일 수 없습니다. 다 처리했다면 [폐기/완료]를 눌러 주세요.`);
      }
      if (next > QUANTITY_MAX) throw invalid(`수량은 ${QUANTITY_MAX}개를 넘을 수 없습니다.`);
      item.quantity = next;
      writeLists({ [STORAGE_KEYS.inventory]: inventory });
      return clone(item);
    },

    /**
     * 재고 수정 (수정 창): 수량(절대값)과 유통기한.
     * 유통기한을 바꿔 같은 상품 + 같은 유통기한 재고와 겹치면 그 줄로 합친다.
     *   → { item: 결과 재고, merged: 합쳤는지, removedId: 합쳐져 사라진 원래 id | null }
     * (오늘 이전 날짜 금지는 화면에서 거르는 규칙이다. 저장소는 올바른 날짜면 받는다)
     */
    async updateInventory(id, { quantity, expiryDate } = {}) {
      const inventory = loadInventory();
      const item = inventory.find((it) => it.id === id);
      if (!item) throw notFound('해당 재고를 찾을 수 없습니다.');
      const nextQty = quantity === undefined ? item.quantity : checkQuantity(quantity);
      const nextExp = expiryDate === undefined ? item.expiryDate : checkExpiry(expiryDate);

      let result = item;
      let merged = false;
      let removedId = null;
      const other =
        nextExp !== item.expiryDate &&
        inventory.find((it) => it.id !== id && it.productId === item.productId && it.expiryDate === nextExp);
      if (other) {
        const total = other.quantity + nextQty;
        if (total > QUANTITY_MAX) {
          throw invalid(`같은 유통기한 재고와 합치면 ${QUANTITY_MAX}개를 넘습니다. (그 재고 ${other.quantity}개)`);
        }
        other.quantity = total;
        inventory.splice(inventory.indexOf(item), 1);
        result = other;
        merged = true;
        removedId = item.id;
      } else {
        item.quantity = nextQty;
        item.expiryDate = nextExp;
      }
      writeLists({ [STORAGE_KEYS.inventory]: inventory });
      return { item: clone(result), merged, removedId };
    },

    /** [폐기/완료]: 재고(유통기한 항목 하나) 삭제. 삭제된 항목을 돌려준다 (되돌리기용) */
    async removeInventory(id) {
      const inventory = loadInventory();
      const idx = inventory.findIndex((it) => it.id === id);
      if (idx < 0) throw notFound('해당 재고를 찾을 수 없습니다.');
      const [removed] = inventory.splice(idx, 1);
      writeLists({ [STORAGE_KEYS.inventory]: inventory });
      return clone(removed);
    },

    /**
     * [전체 일괄 폐기]: 여러 재고를 한 번에 삭제. 하나라도 없으면 아무것도 지우지 않고 NOT_FOUND.
     * 삭제된 항목들을 유통기한 순으로 돌려준다 (되돌리기용).
     */
    async removeInventoryMany(ids) {
      if (!Array.isArray(ids) || ids.length === 0) throw invalid('삭제할 재고를 골라 주세요.');
      const wanted = new Set(ids);
      const inventory = loadInventory();
      const removed = inventory.filter((it) => wanted.has(it.id));
      if (removed.length !== wanted.size) throw notFound('일부 재고를 찾을 수 없습니다. 화면을 새로고침해 주세요.');
      const remaining = inventory.filter((it) => !wanted.has(it.id));
      writeLists({ [STORAGE_KEYS.inventory]: remaining });
      return clone(sortInventory(removed));
    },

    /**
     * 되돌리기: 방금 삭제한 항목을 같은 id로 복구.
     * 그 사이에 같은 상품 + 같은 유통기한이 새로 등록됐다면 그 줄에 수량을 합친다.
     */
    async restoreInventory(item) {
      if (!item || typeof item !== 'object' || !isNonEmptyString(item.id)) {
        throw invalid('복구할 재고 정보가 올바르지 않습니다.');
      }
      const restored = toItem({
        ...item,
        productName: checkName(item.productName),
        expiryDate: checkExpiry(item.expiryDate),
        quantity: checkQuantity(item.quantity),
        createdAt: isIsoTimestamp(item.createdAt) ? item.createdAt : nowISO(),
      });
      const inventory = loadInventory();
      if (inventory.some((it) => it.id === restored.id)) {
        throw invalid('이미 목록에 있는 재고입니다.');
      }
      const product = loadProducts().find((p) => p.id === restored.productId);
      if (!product) throw notFound('상품 사전에 없는 상품입니다.');
      // 그 사이 제품 관리에서 이름을 고쳤을 수 있으므로 현재 사전 값으로 맞춘다
      restored.productName = product.name;
      const same = inventory.find(
        (it) => it.productId === restored.productId && it.expiryDate === restored.expiryDate,
      );
      let result = restored;
      if (same) {
        const total = same.quantity + restored.quantity;
        if (total > QUANTITY_MAX) throw invalid(`합산 수량이 ${QUANTITY_MAX}개를 넘습니다.`);
        same.quantity = total;
        result = same;
      } else {
        inventory.push(restored);
      }
      writeLists({ [STORAGE_KEYS.inventory]: inventory });
      return clone(result);
    },

    /* ---------------- 백업 / 복원 ---------------- */

    /** 전체 데이터를 백업 파일 형식으로 (v2) */
    async exportAll() {
      return {
        app: APP_ID,
        schemaVersion: SCHEMA_VERSION,
        exportedAt: nowISO(),
        products: clone(loadProducts()),
        inventory: clone(sortInventory(loadInventory())),
      };
    },

    /**
     * 백업 불러오기 (v1·v2 모두 가능). 형식을 전부 검사한 뒤에만 저장한다.
     * 하나라도 틀리면 기존 데이터는 그대로 두고 INVALID_BACKUP.
     * v1 백업: 바코드는 버리고 같은 이름 제품은 합친다.
     * @param {object|string} backup 백업 객체 또는 JSON 문자열
     */
    async importAll(backup, { mode = 'replace' } = {}) {
      if (mode !== 'replace') throw invalid(`지원하지 않는 불러오기 방식입니다: ${mode}`);
      const { products, inventory } = validateBackup(backup);
      writeLists({ [STORAGE_KEYS.products]: products, [STORAGE_KEYS.inventory]: inventory });
      migrated = true;
      categoriesChecked = true; // 불러온 제품은 모두 카테고리가 채워져 있음
      return { products: products.length, inventory: inventory.length };
    },
  };
}

/** 앱 전체에서 쓰는 저장소. 서버로 옮길 때는 이 한 줄만 바꾼다. */
export const StorageRepo = createLocalRepo();
