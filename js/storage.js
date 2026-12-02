// 데이터 저장소 추상화 계층
//
// 규칙
//  - 화면 코드(app.js 등)는 localStorage를 직접 쓰지 않고, 반드시 StorageRepo만 호출한다.
//  - 모든 메서드는 async (Promise 반환) → 나중에 fetch() 기반 서버 구현으로 교체해도 호출부는 그대로.
//  - 반환값은 항상 복사본이다. 받은 객체를 고쳐도 저장된 값은 바뀌지 않는다 (서버 API와 같은 동작).
//  - 실패하면 StorageError를 throw 한다. err.code 로 원인을 구분한다.
//
// Firebase(Firestore) 이관 대비: 메서드 하나 = 한 번에 끝나는(원자적) 작업 하나.
//   updateProduct → 일괄 쓰기(batch), updateInventory·registerStock → 트랜잭션으로 그대로 옮길 수 있다.
//
// 서버 이관 시: 같은 메서드를 가진 createApiRepo(baseUrl)를 만들고
//              맨 아래 `export const StorageRepo = ...` 한 줄만 바꾼다.

import { rankProducts } from './koreanSearch.js';
import { isValidISODate } from './dateUtil.js';

export const SCHEMA_VERSION = 1;
export const APP_ID = 'mart-expiry';

export const STORAGE_KEYS = Object.freeze({
  products: 'martExpiry.v1.products',
  inventory: 'martExpiry.v1.inventory',
});

export const QUANTITY_MIN = 1;
export const QUANTITY_MAX = 9999;
const NAME_MAX = 100;
const BARCODE_MAX = 64;

export const ErrorCode = Object.freeze({
  INVALID_INPUT: 'INVALID_INPUT', // 잘못된 값 (빈 이름, 잘못된 날짜, 수량 범위 등)
  NOT_FOUND: 'NOT_FOUND', // 없는 id
  QUOTA_EXCEEDED: 'QUOTA_EXCEEDED', // 저장 공간 부족
  UNAVAILABLE: 'UNAVAILABLE', // localStorage 사용 불가 (차단·사생활 보호 모드 등)
  CORRUPTED_DATA: 'CORRUPTED_DATA', // 저장된 데이터가 깨져 읽을 수 없음
  INVALID_BACKUP: 'INVALID_BACKUP', // 불러온 백업 파일 형식 오류
  CONFLICT: 'CONFLICT', // 다른 데이터와 충돌 (바코드 중복, 재고가 남은 제품 삭제 등)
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

/** 상품명 정규화: NFC, 앞뒤 공백 제거, 연속 공백 1칸 */
export function normalizeName(name) {
  if (typeof name !== 'string') return '';
  return name.normalize('NFC').replace(/\s+/g, ' ').trim();
}

/** 같은 상품인지 비교할 때 쓰는 키 (대소문자 무시) */
const nameKey = (name) => normalizeName(name).toLowerCase();

/** 바코드 정규화: 공백 제거. 비어 있으면 null */
export function normalizeBarcode(barcode) {
  if (barcode == null) return null;
  const b = String(barcode).replace(/\s+/g, '');
  return b === '' ? null : b;
}

function checkName(name) {
  const n = normalizeName(name);
  if (!n) throw invalid('상품명을 입력해 주세요.');
  if ([...n].length > NAME_MAX) throw invalid(`상품명은 ${NAME_MAX}자 이하로 입력해 주세요.`);
  return n;
}

function checkBarcode(barcode) {
  const b = normalizeBarcode(barcode);
  if (b === null) return null;
  if (b.length > BARCODE_MAX || !/^[\x21-\x7e]+$/.test(b)) {
    throw invalid('바코드 형식이 올바르지 않습니다.');
  }
  return b;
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

/* ------------------------------------------------------------------ */
/* 백업 파일 검증                                                       */
/* ------------------------------------------------------------------ */

const isIsoTimestamp = (v) => typeof v === 'string' && !Number.isNaN(Date.parse(v));
const isNonEmptyString = (v) => typeof v === 'string' && v.trim() !== '';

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
  if (data.schemaVersion !== SCHEMA_VERSION) {
    fail(`지원하지 않는 백업 버전입니다 (파일: ${data.schemaVersion}, 앱: ${SCHEMA_VERSION}).`);
  }
  if (!Array.isArray(data.products) || !Array.isArray(data.inventory)) {
    fail('백업 파일에 products / inventory 목록이 없습니다.');
  }

  const products = [];
  const productIds = new Set();
  const barcodes = new Set();
  data.products.forEach((p, i) => {
    const where = `상품 ${i + 1}번째 항목`;
    if (!p || typeof p !== 'object') fail(`${where}이 올바르지 않습니다.`);
    if (!isNonEmptyString(p.id) || productIds.has(p.id)) fail(`${where}: id가 없거나 중복입니다.`);
    let name;
    let barcode;
    try {
      name = checkName(p.name);
      barcode = checkBarcode(p.barcode);
    } catch (e) {
      fail(`${where}: ${e.message}`);
    }
    if (barcode && barcodes.has(barcode)) fail(`${where}: 바코드 ${barcode}가 중복입니다.`);
    if (!isIsoTimestamp(p.updatedAt)) fail(`${where}: updatedAt이 올바르지 않습니다.`);
    productIds.add(p.id);
    if (barcode) barcodes.add(barcode);
    products.push({ id: p.id, barcode, name, updatedAt: p.updatedAt });
  });

  const inventory = [];
  const itemIds = new Set();
  data.inventory.forEach((it, i) => {
    const where = `재고 ${i + 1}번째 항목`;
    if (!it || typeof it !== 'object') fail(`${where}이 올바르지 않습니다.`);
    if (!isNonEmptyString(it.id) || itemIds.has(it.id)) fail(`${where}: id가 없거나 중복입니다.`);
    if (!productIds.has(it.productId)) fail(`${where}: 상품 사전에 없는 productId입니다.`);
    let productName;
    let barcode;
    try {
      productName = checkName(it.productName);
      barcode = checkBarcode(it.barcode);
      checkExpiry(it.expiryDate);
      checkQuantity(it.quantity);
    } catch (e) {
      fail(`${where}: ${e.message}`);
    }
    if (!isIsoTimestamp(it.createdAt)) fail(`${where}: createdAt이 올바르지 않습니다.`);
    itemIds.add(it.id);
    inventory.push({
      id: it.id,
      productId: it.productId,
      productName,
      barcode,
      expiryDate: it.expiryDate,
      quantity: it.quantity,
      createdAt: it.createdAt,
    });
  });

  return { products, inventory };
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

  function readList(key) {
    const s = getStorage();
    let raw;
    try {
      raw = s.getItem(key);
    } catch (e) {
      throw new StorageError(ErrorCode.UNAVAILABLE, '저장된 데이터를 읽을 수 없습니다.', e);
    }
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

  const loadProducts = () => readList(STORAGE_KEYS.products);
  const loadInventory = () => readList(STORAGE_KEYS.inventory);

  /** 메모리 상의 products 배열에 upsert 규칙을 적용한다 (저장은 호출한 쪽에서) */
  function applyUpsert(products, { barcode, name }) {
    const now = nowISO();
    let product = null;

    if (barcode) {
      product = products.find((p) => p.barcode === barcode) ?? null;
      if (!product) {
        // 이름만으로 등록돼 있던 상품을 처음 스캔한 경우 → 그 상품에 바코드를 붙인다
        product = products.find((p) => p.barcode == null && nameKey(p.name) === nameKey(name)) ?? null;
        if (product) product.barcode = barcode;
      }
    } else {
      const same = products.filter((p) => nameKey(p.name) === nameKey(name));
      product =
        same.find((p) => p.barcode == null) ??
        same.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0] ??
        null;
    }

    if (product) {
      product.name = name; // 이름을 고쳐서 등록하면 사전도 함께 갱신 (학습)
      product.updatedAt = now;
      return product;
    }
    product = { id: generateId(), barcode, name, updatedAt: now };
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

    /** 바코드로 상품 찾기. 없으면 null (= 처음 보는 바코드) */
    async getProductByBarcode(barcode) {
      const b = checkBarcode(barcode);
      if (!b) return null;
      return clone(loadProducts().find((p) => p.barcode === b) ?? null);
    },

    /** 자동완성: 부분 일치 + 초성 검색, 순위 정렬 */
    async searchProducts(query, { limit = 8 } = {}) {
      return clone(rankProducts(loadProducts(), query, limit));
    },

    /** 바코드가 있으면 바코드 기준, 없으면 이름 기준으로 찾아 갱신하거나 새로 만든다 */
    async upsertProduct({ barcode, name } = {}) {
      const n = checkName(name);
      const b = checkBarcode(barcode);
      const products = loadProducts();
      const product = applyUpsert(products, { barcode: b, name: n });
      writeLists({ [STORAGE_KEYS.products]: products });
      return clone(product);
    },

    /* ---------------- 재고 ---------------- */

    /** 전체 재고 (유통기한 오름차순, 같으면 먼저 등록한 순) */
    async listInventory() {
      return clone(sortInventory(loadInventory()));
    },

    /**
     * [등록] 버튼 1번 = 이 메서드 1번.
     * 상품 사전 저장(upsert) + 재고 추가를 한 번에 처리한다.
     * 같은 상품 + 같은 유통기한 재고가 이미 있으면 수량을 합산한다 (merged: true).
     */
    async registerStock({ barcode, name, expiryDate, quantity } = {}) {
      const n = checkName(name);
      const b = checkBarcode(barcode);
      const exp = checkExpiry(expiryDate);
      const qty = checkQuantity(quantity);

      const products = loadProducts();
      const inventory = loadInventory();
      const product = applyUpsert(products, { barcode: b, name: n });

      let item = inventory.find((it) => it.productId === product.id && it.expiryDate === exp);
      const merged = Boolean(item);
      if (item) {
        const total = item.quantity + qty;
        if (total > QUANTITY_MAX) {
          throw invalid(`합산 수량이 ${QUANTITY_MAX}개를 넘습니다. (현재 ${item.quantity}개)`);
        }
        item.quantity = total;
        item.productName = product.name;
        item.barcode = product.barcode;
      } else {
        item = {
          id: generateId(),
          productId: product.id,
          productName: product.name,
          barcode: product.barcode,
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
     * 수량 증감 ([-5] [-1] [+1] [+5] 버튼).
     * 절대값이 아닌 증감값을 받으므로 나중에 여러 명이 동시에 눌러도 서로 덮어쓰지 않는다.
     * 결과가 1 미만이면 INVALID_INPUT → 재고 제거는 removeInventory로.
     */
    async adjustQuantity(id, delta) {
      if (!Number.isInteger(delta) || delta === 0 || Math.abs(delta) > QUANTITY_MAX) {
        throw invalid('수량 변경 값이 올바르지 않습니다.');
      }
      const inventory = loadInventory();
      const item = inventory.find((it) => it.id === id);
      if (!item) throw new StorageError(ErrorCode.NOT_FOUND, '해당 재고를 찾을 수 없습니다.');
      const next = item.quantity + delta;
      if (next < QUANTITY_MIN) {
        throw invalid(`수량은 ${QUANTITY_MIN}개 아래로 줄일 수 없습니다. 다 처리했다면 [폐기/완료]를 눌러 주세요.`);
      }
      if (next > QUANTITY_MAX) throw invalid(`수량은 ${QUANTITY_MAX}개를 넘을 수 없습니다.`);
      item.quantity = next;
      writeLists({ [STORAGE_KEYS.inventory]: inventory });
      return clone(item);
    },

    /** [폐기/완료]: 재고 삭제. 삭제된 항목을 돌려준다 (되돌리기용) */
    async removeInventory(id) {
      const inventory = loadInventory();
      const idx = inventory.findIndex((it) => it.id === id);
      if (idx < 0) throw new StorageError(ErrorCode.NOT_FOUND, '해당 재고를 찾을 수 없습니다.');
      const [removed] = inventory.splice(idx, 1);
      writeLists({ [STORAGE_KEYS.inventory]: inventory });
      return clone(removed);
    },

    /**
     * 되돌리기: 방금 삭제한 항목을 같은 id로 복구.
     * 그 사이에 같은 상품 + 같은 유통기한이 새로 등록됐다면 그 줄에 수량을 합친다.
     */
    async restoreInventory(item) {
      if (!item || typeof item !== 'object' || !isNonEmptyString(item.id)) {
        throw invalid('복구할 재고 정보가 올바르지 않습니다.');
      }
      const restored = {
        id: item.id,
        productId: item.productId,
        productName: checkName(item.productName),
        barcode: checkBarcode(item.barcode),
        expiryDate: checkExpiry(item.expiryDate),
        quantity: checkQuantity(item.quantity),
        createdAt: isIsoTimestamp(item.createdAt) ? item.createdAt : nowISO(),
      };
      const inventory = loadInventory();
      if (inventory.some((it) => it.id === restored.id)) {
        throw invalid('이미 목록에 있는 재고입니다.');
      }
      const product = loadProducts().find((p) => p.id === restored.productId);
      if (!product) {
        throw new StorageError(ErrorCode.NOT_FOUND, '상품 사전에 없는 상품입니다.');
      }
      // 그 사이 제품 관리에서 이름·바코드를 고쳤을 수 있으므로 현재 사전 값으로 맞춘다
      restored.productName = product.name;
      restored.barcode = product.barcode;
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

    /**
     * 재고 수정 (수정 창): 수량(절대값)과 유통기한.
     * 유통기한을 바꿔 같은 상품 + 같은 유통기한 재고와 겹치면 그 줄로 합친다.
     *   → { item: 결과 재고, merged: 합쳤는지, removedId: 합쳐져 사라진 원래 id | null }
     * (오늘 이전 날짜 금지는 화면에서 거르는 규칙이다. 저장소는 올바른 날짜면 받는다)
     */
    async updateInventory(id, { quantity, expiryDate } = {}) {
      const inventory = loadInventory();
      const item = inventory.find((it) => it.id === id);
      if (!item) throw new StorageError(ErrorCode.NOT_FOUND, '해당 재고를 찾을 수 없습니다.');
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

    /* ---------------- 제품 관리 ---------------- */

    /**
     * 제품(상품 사전) 수정. 이름·바코드를 고치면 이 제품의 재고 이름·바코드도 함께 바꾼다.
     *   → { product, inventoryUpdated: 함께 바뀐 재고 건수 }
     * 다른 제품이 이미 쓰는 바코드면 CONFLICT.
     */
    async updateProduct(id, { name, barcode } = {}) {
      const products = loadProducts();
      const product = products.find((p) => p.id === id);
      if (!product) throw new StorageError(ErrorCode.NOT_FOUND, '해당 제품을 찾을 수 없습니다.');
      const nextName = name === undefined ? product.name : checkName(name);
      const nextBarcode = barcode === undefined ? product.barcode : checkBarcode(barcode);
      const owner = nextBarcode && products.find((p) => p.id !== id && p.barcode === nextBarcode);
      if (owner) {
        throw new StorageError(
          ErrorCode.CONFLICT,
          `바코드 ${nextBarcode}는 이미 다른 제품(${owner.name})이 쓰고 있습니다.`,
        );
      }
      product.name = nextName;
      product.barcode = nextBarcode;
      product.updatedAt = nowISO();

      const inventory = loadInventory();
      let inventoryUpdated = 0;
      for (const it of inventory) {
        if (it.productId !== id) continue;
        it.productName = nextName;
        it.barcode = nextBarcode;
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
     * 제품 삭제. 이 제품의 재고가 남아 있으면 CONFLICT (재고를 먼저 폐기/완료).
     * 지운 제품을 돌려준다.
     */
    async deleteProduct(id) {
      const products = loadProducts();
      const idx = products.findIndex((p) => p.id === id);
      if (idx < 0) throw new StorageError(ErrorCode.NOT_FOUND, '해당 제품을 찾을 수 없습니다.');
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

    /* ---------------- 백업 / 복원 ---------------- */

    /** 전체 데이터를 백업 파일 형식으로 */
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
     * 백업 불러오기. 형식을 전부 검사한 뒤에만 저장한다.
     * 하나라도 틀리면 기존 데이터는 그대로 두고 INVALID_BACKUP.
     * @param {object|string} backup 백업 객체 또는 JSON 문자열
     */
    async importAll(backup, { mode = 'replace' } = {}) {
      if (mode !== 'replace') throw invalid(`지원하지 않는 불러오기 방식입니다: ${mode}`);
      const { products, inventory } = validateBackup(backup);
      writeLists({ [STORAGE_KEYS.products]: products, [STORAGE_KEYS.inventory]: inventory });
      return { products: products.length, inventory: inventory.length };
    },
  };
}

/** 앱 전체에서 쓰는 저장소. 서버로 옮길 때는 이 한 줄만 바꾼다. */
export const StorageRepo = createLocalRepo();
