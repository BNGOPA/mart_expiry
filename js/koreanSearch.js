// 한글 초성 검색 · 연관검색어(자동완성) 필터링 유틸리티
// 순수 함수만 있음 (DOM·저장소 접근 없음). 서버로 옮겨도 그대로 재사용 가능.
//
// 지원하는 검색 예
//   "라면"   → "신라면"   (부분 일치)
//   "ㅅㄹㅁ" → "신라면"   (초성)
//   "신ㄹㅁ" → "신라면"   (글자 + 초성 혼합)
//   "신라며" → "신라면"   (입력 중인 마지막 글자: 받침 전)
//   "신람"   → "신라면"   (입력 중인 마지막 글자: 다음 글자 초성이 받침으로 붙은 상태)
//   "ㅅㅇㄱ" → "새우깡"   (예사소리 초성으로 된소리도 찾음: ㄱ→ㄲ, ㄷ→ㄸ, ㅂ→ㅃ, ㅅ→ㅆ, ㅈ→ㅉ)
//   "8801"   → 바코드가 8801로 시작하는 상품

const SYLLABLE_BASE = 0xac00;
const SYLLABLE_END = 0xd7a3;

const CHOSEONG = [
  'ㄱ', 'ㄲ', 'ㄴ', 'ㄷ', 'ㄸ', 'ㄹ', 'ㅁ', 'ㅂ', 'ㅃ', 'ㅅ',
  'ㅆ', 'ㅇ', 'ㅈ', 'ㅉ', 'ㅊ', 'ㅋ', 'ㅌ', 'ㅍ', 'ㅎ',
];
const JONGSEONG = [
  '', 'ㄱ', 'ㄲ', 'ㄳ', 'ㄴ', 'ㄵ', 'ㄶ', 'ㄷ', 'ㄹ', 'ㄺ',
  'ㄻ', 'ㄼ', 'ㄽ', 'ㄾ', 'ㄿ', 'ㅀ', 'ㅁ', 'ㅂ', 'ㅄ', 'ㅅ',
  'ㅆ', 'ㅇ', 'ㅈ', 'ㅊ', 'ㅋ', 'ㅌ', 'ㅍ', 'ㅎ',
];
// 겹받침 → [앞 자음, 뒤 자음]
const COMPOUND_JONG = {
  'ㄳ': ['ㄱ', 'ㅅ'], 'ㄵ': ['ㄴ', 'ㅈ'], 'ㄶ': ['ㄴ', 'ㅎ'], 'ㄺ': ['ㄹ', 'ㄱ'],
  'ㄻ': ['ㄹ', 'ㅁ'], 'ㄼ': ['ㄹ', 'ㅂ'], 'ㄽ': ['ㄹ', 'ㅅ'], 'ㄾ': ['ㄹ', 'ㅌ'],
  'ㄿ': ['ㄹ', 'ㅍ'], 'ㅀ': ['ㄹ', 'ㅎ'], 'ㅄ': ['ㅂ', 'ㅅ'],
};
const CHOSEONG_SET = new Set(CHOSEONG);
// 폰 키보드에서 쌍자음은 Shift가 필요해서 예사소리로 대충 치는 경우가 많다 → 한 방향으로만 허용
const TENSE_OF = { 'ㄱ': 'ㄲ', 'ㄷ': 'ㄸ', 'ㅂ': 'ㅃ', 'ㅅ': 'ㅆ', 'ㅈ': 'ㅉ' };

function isSyllable(ch) {
  if (!ch || ch.length !== 1) return false;
  const c = ch.charCodeAt(0);
  return c >= SYLLABLE_BASE && c <= SYLLABLE_END;
}

function decompose(ch) {
  const offset = ch.charCodeAt(0) - SYLLABLE_BASE;
  return {
    cho: CHOSEONG[Math.floor(offset / 588)],
    jung: Math.floor((offset % 588) / 28),
    jong: JONGSEONG[offset % 28],
  };
}

function choOf(ch) {
  return isSyllable(ch) ? decompose(ch).cho : null;
}

export function isChoseong(ch) {
  return CHOSEONG_SET.has(ch);
}

/** "신라면" → "ㅅㄹㅁ" (한글 이외 문자는 그대로 둠) */
export function getChoseong(text) {
  let out = '';
  for (const ch of String(text ?? '').normalize('NFC')) {
    out += isSyllable(ch) ? decompose(ch).cho : ch;
  }
  return out;
}

/** 검색어가 초성 자모로만 이루어졌는지 (공백 무시) */
export function isChoseongOnly(text) {
  const units = [...String(text ?? '').normalize('NFC')].filter((c) => !/\s/.test(c));
  return units.length > 0 && units.every(isChoseong);
}

/**
 * 비교용 정규화: NFC, 공백 제거, 소문자화.
 * 원래 문자열에서의 위치(코드포인트 인덱스)를 함께 기억해서 하이라이트에 쓴다.
 */
function toUnits(text) {
  const chars = [...String(text ?? '').normalize('NFC')];
  const units = [];
  const index = [];
  chars.forEach((ch, i) => {
    if (/\s/.test(ch)) return;
    units.push(ch.toLowerCase());
    index.push(i);
  });
  return { chars, units, index };
}

/**
 * 검색어 q가 대상 t의 s번째 글자부터 연속으로 일치하는지 검사.
 * 일치하면 { start, end(포함 안 함), exact(완성 글자로 정확히 맞힌 수) }
 */
function matchAt(q, t, s) {
  let j = s;
  let exact = 0;
  for (let i = 0; i < q.length; i++) {
    if (j >= t.length) return null;
    const qc = q[i];
    const tc = t[j];
    const last = i === q.length - 1;

    if (qc === tc) {
      exact += 1;
      j += 1;
      continue;
    }
    if (isChoseong(qc)) {
      const tcho = choOf(tc);
      if (tcho && (tcho === qc || TENSE_OF[qc] === tcho)) {
        j += 1;
        continue;
      }
    }
    // 입력 중인 마지막 글자 처리 (모바일 키보드는 조합 중인 글자도 input 이벤트로 들어옴)
    if (last && isSyllable(qc) && isSyllable(tc)) {
      const a = decompose(qc);
      const b = decompose(tc);
      if (a.cho === b.cho && a.jung === b.jung) {
        // "라" → "란/람/..." : 받침을 아직 안 친 상태
        if (a.jong === '') {
          j += 1;
          continue;
        }
        // "달" → "닭" : 겹받침의 앞 자음까지만 친 상태
        if (b.jong && COMPOUND_JONG[b.jong]?.[0] === a.jong) {
          j += 1;
          continue;
        }
        const next = t[j + 1];
        // "람" → "라면" : 다음 글자의 초성이 받침으로 잠시 붙은 상태
        if (b.jong === '' && choOf(next) === a.jong) {
          j += 2;
          continue;
        }
        // "닭" → "달기" : 겹받침의 뒤 자음이 다음 글자 초성
        const split = COMPOUND_JONG[a.jong];
        if (split && b.jong === split[0] && choOf(next) === split[1]) {
          j += 2;
          continue;
        }
      }
    }
    return null;
  }
  return { start: s, end: j, exact };
}

/**
 * 상품명과 검색어 비교.
 * 일치하면 { tier, exact, start, end } (start/end는 원래 이름의 코드포인트 위치)
 *   tier 3 = 이름 전체 일치, 2 = 앞부분 일치, 1 = 중간 일치
 * 일치하지 않으면 null
 */
export function matchName(name, query) {
  const target = toUnits(name);
  const q = toUnits(query).units;
  if (q.length === 0 || target.units.length === 0) return null;

  let best = null;
  for (let s = 0; s < target.units.length; s++) {
    const m = matchAt(q, target.units, s);
    if (!m) continue;
    if (
      !best ||
      (m.start === 0 && best.start !== 0) ||
      ((m.start === 0) === (best.start === 0) && m.exact > best.exact)
    ) {
      best = m;
    }
  }
  if (!best) return null;

  const whole = best.start === 0 && best.end === target.units.length && best.exact === q.length;
  return {
    tier: whole ? 3 : best.start === 0 ? 2 : 1,
    exact: best.exact,
    start: target.index[best.start],
    end: target.index[best.end - 1] + 1,
  };
}

/**
 * 자동완성 하이라이트용으로 이름을 조각낸다.
 * → [{ text: '신', hit: false }, { text: '라면', hit: true }]
 */
export function splitHighlight(name, query) {
  const text = String(name ?? '');
  const m = matchName(text, query);
  const chars = [...text.normalize('NFC')];
  if (!m) return [{ text: chars.join(''), hit: false }];
  return [
    { text: chars.slice(0, m.start).join(''), hit: false },
    { text: chars.slice(m.start, m.end).join(''), hit: true },
    { text: chars.slice(m.end).join(''), hit: false },
  ].filter((p) => p.text !== '');
}

/**
 * 상품 목록에서 검색어와 일치하는 것만 순위대로 반환.
 * products: [{ id, barcode, name, updatedAt }]
 * 순위: 전체 일치 > 앞부분 일치 > 중간 일치
 *       → 완성 글자로 맞힌 수 많은 순 → 일치 위치 앞쪽 → 최근 사용 → 짧은 이름
 *       → (숫자 검색어일 때) 바코드 앞자리 일치는 이름 일치 다음
 */
export function rankProducts(products, query, limit = 8) {
  const q = String(query ?? '').trim();
  if (!q) return [];
  const digitsOnly = /^\d+$/.test(q);

  const scored = [];
  for (const p of products) {
    const m = matchName(p.name, q);
    if (m) {
      scored.push({ p, tier: m.tier, exact: m.exact, start: m.start });
    } else if (digitsOnly && p.barcode && p.barcode.startsWith(q)) {
      scored.push({ p, tier: 0, exact: 0, start: 0 });
    }
  }

  scored.sort(
    (a, b) =>
      b.tier - a.tier ||
      b.exact - a.exact ||
      a.start - b.start ||
      String(b.p.updatedAt).localeCompare(String(a.p.updatedAt)) ||
      [...a.p.name].length - [...b.p.name].length ||
      a.p.name.localeCompare(b.p.name, 'ko'),
  );

  return scored.slice(0, Math.max(0, limit)).map((s) => s.p);
}
