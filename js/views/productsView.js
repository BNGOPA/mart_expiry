// ③ 제품 관리 탭: 상품 사전 조회·검색(초성) + 이름 수정·삭제 + 카테고리 배지
//
// 데이터는 ctx.repo(StorageRepo)로만 다룬다.
// - 이름을 고치면 같은 제품의 재고 이름도 함께 바뀐다 (StorageRepo.updateProduct).
// - 이미 있는 이름으로 바꾸면 보통 실수이거나 있는 줄 몰랐던 경우 → 두 제품을 합칠지 묻는다 (mergeProducts).

import { splitHighlight } from '../koreanSearch.js';
import { $, h, toast, handleError } from '../ui/dom.js';

export function createProductsView(ctx) {
  const { repo } = ctx;
  const el = {
    search: $('product-search'),
    count: $('product-count'),
    list: $('product-list'),
    empty: $('product-empty'),
    dialog: $('prod-edit-dialog'),
    form: $('prod-edit-form'),
    name: $('prod-edit-name'),
    hint: $('prod-edit-hint'),
    stock: $('prod-edit-stock'),
    save: $('prod-edit-save'),
    cancel: $('prod-edit-cancel'),
  };

  let seq = 0;
  let products = []; // 지금 화면에 보이는 목록
  const edit = { product: null, saving: false };

  /** 제품별 재고: 유통기한 항목 수·총 수량 */
  function stockMap() {
    const map = new Map();
    for (const it of ctx.getInventory()) {
      const s = map.get(it.productId) ?? { lots: 0, qty: 0 };
      s.lots += 1;
      s.qty += it.quantity;
      map.set(it.productId, s);
    }
    return map;
  }

  async function render() {
    const my = ++seq;
    const q = el.search.value.trim();
    try {
      const all = await repo.listProducts();
      const shown = q
        ? await repo.searchProducts(q, { limit: 1000 })
        : [...all].sort((a, b) => a.name.localeCompare(b.name, 'ko'));
      if (my !== seq) return; // 더 최근 입력이 있음
      products = shown;
      const stock = stockMap();
      el.list.replaceChildren(...shown.map((p) => renderItem(p, q, stock.get(p.id))));
      el.count.textContent = q ? `검색 결과 ${shown.length}개 / 전체 ${all.length}개` : `등록 제품 ${all.length}개`;
      el.empty.hidden = shown.length > 0;
      el.empty.textContent = q
        ? '검색 결과가 없습니다.'
        : '아직 등록된 제품이 없습니다. 재고 등록에서 처음 등록하면 자동으로 저장됩니다.';
    } catch (err) {
      handleError(err);
    }
  }

  function renderItem(p, query, stock) {
    const nameParts = query
      ? splitHighlight(p.name, query).map((part) => (part.hit ? h('mark', { class: 'sugg-hit', text: part.text }) : part.text))
      : p.name;
    return h(
      'li',
      { class: 'product-item', dataset: { id: p.id } },
      h(
        'div',
        { class: 'min-w-0 flex-1' },
        h(
          'div',
          { class: 'flex items-center gap-1.5' },
          h('span', { class: 'cat-badge', text: p.category }),
          h('p', { class: 'min-w-0 flex-1 truncate font-semibold leading-6' }, nameParts),
        ),
        h('p', {
          class: `text-xs ${stock ? 'font-medium text-blue-700' : 'text-slate-400'}`,
          text: stock ? `재고 총 ${stock.qty}개 · 유통기한 ${stock.lots}개` : '재고 없음',
        }),
      ),
      h(
        'div',
        { class: 'flex shrink-0 gap-1.5' },
        h('button', { type: 'button', class: 'btn-edit h-9 px-4', dataset: { action: 'edit' }, 'aria-label': `${p.name} 수정`, text: '수정' }),
        h('button', { type: 'button', class: 'btn-remove h-9 px-4', dataset: { action: 'delete' }, 'aria-label': `${p.name} 삭제`, text: '삭제' }),
      ),
    );
  }

  /* ---------------- 수정 ---------------- */

  function setHint(text, tone = 'muted') {
    el.hint.textContent = text;
    el.hint.dataset.tone = tone;
  }

  function openEdit(p) {
    edit.product = p;
    el.name.value = p.name;
    setHint('');
    const s = stockMap().get(p.id);
    el.stock.textContent = s
      ? `저장하면 이 제품의 재고(유통기한 ${s.lots}개 항목) 이름도 함께 바뀝니다.`
      : '이 제품의 재고는 없습니다.';
    el.dialog.showModal();
  }

  async function onEditSubmit(e) {
    e.preventDefault();
    const p = edit.product;
    if (!p || edit.saving) return;
    const name = el.name.value.trim();
    if (!name) {
      setHint('상품명을 입력해 주세요.', 'error');
      el.name.focus();
      return;
    }
    if (name === p.name) {
      el.dialog.close();
      return;
    }
    edit.saving = true;
    el.save.disabled = true;
    try {
      const r = await repo.updateProduct(p.id, { name });
      el.dialog.close();
      await ctx.refreshAll();
      toast(
        r.inventoryUpdated > 0
          ? `'${r.product.name}'(으)로 저장 · 재고 ${r.inventoryUpdated}건도 함께 바뀌었습니다`
          : `'${r.product.name}'(으)로 저장했습니다`,
        { type: 'success' },
      );
    } catch (err) {
      if (err?.code === 'CONFLICT' && err.existingProduct) {
        await offerMerge(p, err.existingProduct);
      } else if (err?.code === 'INVALID_INPUT') {
        setHint(err.message, 'error');
      } else {
        handleError(err);
      }
    } finally {
      edit.saving = false;
      el.save.disabled = false;
    }
  }

  /** 이미 있는 이름으로 바꾸려 할 때: 두 제품을 하나로 합칠지 묻는다 */
  async function offerMerge(from, to) {
    const ok = window.confirm(
      `'${to.name}' 제품이 이미 있습니다.\n두 제품을 하나로 합칠까요?\n\n` +
        `'${from.name}'의 재고가 모두 '${to.name}'(으)로 옮겨지고,\n같은 유통기한은 수량이 더해집니다.`,
    );
    if (!ok) {
      setHint(`'${to.name}' 제품이 이미 있습니다. 다른 이름을 입력하거나, 저장을 다시 눌러 합칠 수 있습니다.`, 'error');
      return;
    }
    try {
      const r = await repo.mergeProducts(from.id, to.id);
      el.dialog.close();
      await ctx.refreshAll();
      toast(`'${from.name}'을(를) '${r.product.name}'(으)로 합쳤습니다`, { type: 'success' });
    } catch (err) {
      if (err?.code === 'INVALID_INPUT') setHint(err.message, 'error');
      else handleError(err);
    }
  }

  /* ---------------- 삭제 ---------------- */

  async function onDelete(p) {
    const s = stockMap().get(p.id);
    if (s) {
      // 재고가 남은 제품은 지우지 않는다 (재고를 먼저 폐기/완료)
      toast(`'${p.name}' 재고 ${s.qty}개가 남아 있어 삭제할 수 없습니다. 먼저 폐기/완료해 주세요.`, {
        type: 'error',
        action: '재고 보기',
        onAction: () => ctx.showTab('inventory'),
      });
      return;
    }
    if (!window.confirm(`'${p.name}'을(를) 제품 목록에서 삭제할까요?`)) return;
    try {
      await repo.deleteProduct(p.id);
      await ctx.refreshAll();
      toast(`'${p.name}' 삭제했습니다`, { type: 'success' });
    } catch (err) {
      handleError(err);
    }
  }

  /* ---------------- 이벤트 ---------------- */

  el.search.addEventListener('input', render);
  el.list.addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-action]');
    if (!btn) return;
    const id = btn.closest('li[data-id]')?.dataset.id;
    const p = products.find((x) => x.id === id);
    if (!p) return;
    if (btn.dataset.action === 'edit') openEdit(p);
    else if (btn.dataset.action === 'delete') onDelete(p);
  });
  el.form.addEventListener('submit', onEditSubmit);
  el.cancel.addEventListener('click', () => el.dialog.close());
  el.dialog.addEventListener('click', (e) => {
    if (e.target === el.dialog) el.dialog.close();
  });
  el.dialog.addEventListener('close', () => {
    edit.product = null;
    ctx.onDialogClosed?.();
  });

  return { render };
}
