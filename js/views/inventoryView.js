// ② 재고 현황 탭: 상태별 접이식 목록 + 재고 수정 창
//
// 데이터는 ctx.repo(StorageRepo)로만 다룬다.

import { QUANTITY_MIN, QUANTITY_MAX } from '../storage.js';
import * as D from '../dateUtil.js';
import { $, h, toast, handleError, flash, canAdjust } from '../ui/dom.js';
import { STATUS, SECTIONS, groupByStatus, badgeText } from '../ui/status.js';
import { createExpiryPicker } from '../ui/expiryPicker.js';

export function createInventoryView(ctx) {
  const { repo } = ctx;
  const el = {
    list: $('inventory-list'),
    empty: $('inventory-empty'),
    total: $('inventory-total'),
    dialog: $('inv-edit-dialog'),
    form: $('inv-edit-form'),
    name: $('inv-edit-name'),
    meta: $('inv-edit-meta'),
    qty: $('inv-edit-qty'),
    qtyControls: $('inv-edit-qty-controls'),
    save: $('inv-edit-save'),
    cancel: $('inv-edit-cancel'),
  };

  /** 구역별 펼침 상태 (기본: 만료·당일·임박 펼침, 여유 접힘). 앱을 다시 열면 기본값 */
  const open = Object.fromEntries(SECTIONS.map((s) => [s.key, s.defaultOpen]));
  const pending = new Set(); // 처리 중인 재고 id (연타 방지)
  const edit = { item: null, quantity: 1, saving: false };

  const expiry = createExpiryPicker({
    input: $('inv-edit-expiry'),
    hint: $('inv-edit-expiry-hint'),
    dialRoot: $('inv-edit-dial'),
    quickRoot: $('inv-edit-quick'),
    getToday: ctx.getToday,
    mode: 'edit',
  });

  /* ---------------- 목록 ---------------- */

  function render() {
    const inventory = ctx.getInventory();
    const groups = groupByStatus(inventory, ctx.getToday());
    el.list.replaceChildren(...SECTIONS.map((sec) => renderSection(sec, groups[sec.key])));
    el.empty.hidden = inventory.length > 0;
    const qty = inventory.reduce((sum, it) => sum + it.quantity, 0);
    el.total.textContent = `${inventory.length}건 · ${qty}개`;
  }

  function renderSection(sec, rows) {
    const isOpen = open[sec.key] && rows.length > 0;
    const listId = `${sec.id}-list`;
    return h(
      'section',
      { id: sec.id, class: 'inv-section mt-2', dataset: { section: sec.key } },
      h(
        'button',
        {
          type: 'button',
          class: `section-head section-toggle ${sec.head}`,
          dataset: { toggle: sec.key },
          'aria-expanded': String(isOpen),
          'aria-controls': listId,
          disabled: rows.length === 0,
        },
        h('span', { class: `h-2.5 w-2.5 rounded-full ${sec.dot}`, 'aria-hidden': 'true' }),
        sec.title,
        h('span', {
          class: 'ml-auto font-medium text-slate-500',
          text: rows.length ? `${rows.length}건` : '없음',
        }),
        h('span', { class: 'chevron', 'aria-hidden': 'true', text: '⌄' }),
      ),
      h('ul', { id: listId, class: 'space-y-2 pb-1', hidden: !isOpen }, rows.map(renderCard)),
    );
  }

  function renderCard({ item, days, status }) {
    const st = STATUS[status];
    const meta = [item.expiryDate, item.barcode].filter(Boolean).join(' · ');
    return h(
      'li',
      { class: `inv-card ${st.card}`, dataset: { id: item.id, status } },
      h(
        'div',
        { class: 'flex items-start gap-2' },
        h('span', { class: `badge ${st.badge}`, text: badgeText(days) }),
        h(
          'div',
          { class: 'min-w-0 flex-1' },
          h('p', { class: 'truncate font-semibold leading-6', text: item.productName }),
          h('p', { class: 'truncate text-xs text-slate-500 tabular-nums', text: meta }),
        ),
        h(
          'span',
          { class: 'qty-display shrink-0' },
          h('span', { class: 'qty-value', text: String(item.quantity) }),
          h('span', { class: 'ml-0.5 text-sm font-medium text-slate-500', text: '개' }),
        ),
      ),
      h(
        'div',
        { class: 'mt-2 grid grid-cols-2 gap-2' },
        h('button', {
          type: 'button',
          class: 'btn-edit',
          dataset: { action: 'edit' },
          'aria-label': `${item.productName} 수량·유통기한 수정`,
          text: '수정',
        }),
        h('button', {
          type: 'button',
          class: 'btn-remove',
          dataset: { action: 'remove' },
          'aria-label': `${item.productName} 폐기/완료 처리`,
          text: '폐기/완료',
        }),
      ),
    );
  }

  function toggleSection(key) {
    open[key] = !open[key];
    render();
  }

  /** 요약 현황판에서 넘어올 때: 해당 구역 펼치고 그 위치로 */
  function expandSection(key) {
    if (!(key in open)) return;
    open[key] = true;
    render();
    requestAnimationFrame(() => {
      document.getElementById(SECTIONS.find((s) => s.key === key).id)?.scrollIntoView({ block: 'start' });
    });
  }

  async function onListClick(e) {
    const toggle = e.target.closest('button[data-toggle]');
    if (toggle) {
      toggleSection(toggle.dataset.toggle);
      return;
    }
    const btn = e.target.closest('button[data-action]');
    if (!btn) return;
    const id = btn.closest('li[data-id]')?.dataset.id;
    const item = ctx.getInventory().find((it) => it.id === id);
    if (!item || pending.has(id)) return;

    if (btn.dataset.action === 'edit') {
      openEdit(item);
      return;
    }
    if (btn.dataset.action === 'remove') {
      pending.add(id);
      try {
        const removed = await repo.removeInventory(id);
        await ctx.refreshAll();
        toast(`${removed.productName} ${removed.quantity}개 폐기/완료 처리`, {
          action: '되돌리기',
          onAction: () => undoRemove(removed),
        });
      } catch (err) {
        handleError(err);
        await ctx.refreshAll().catch(() => {});
      } finally {
        pending.delete(id);
      }
    }
  }

  async function undoRemove(removed) {
    try {
      const restored = await repo.restoreInventory(removed);
      await ctx.refreshAll();
      flashCard(restored.id);
      toast(`${restored.productName} 되돌렸습니다`, { type: 'success' });
    } catch (err) {
      handleError(err);
    }
  }

  function flashCard(id) {
    flash(el.list.querySelector(`li[data-id="${CSS.escape(id)}"]`));
  }

  /* ---------------- 수정 창 ---------------- */

  function renderEditQty() {
    el.qty.textContent = String(edit.quantity);
    el.qtyControls.querySelectorAll('button[data-qty]').forEach((b) => {
      b.disabled = !canAdjust(edit.quantity, Number(b.dataset.qty), QUANTITY_MIN, QUANTITY_MAX);
    });
  }

  function openEdit(item) {
    edit.item = item;
    edit.quantity = item.quantity;
    el.name.textContent = item.productName;
    el.meta.textContent = item.barcode ? `바코드 ${item.barcode}` : '바코드 없음';
    // 이미 만료된 재고는 원래 날짜를 바꾸지 않으면 그대로 저장 가능 (수량만 고치는 경우)
    expiry.reset(item.expiryDate, { allowPast: item.expiryDate < ctx.getToday() ? item.expiryDate : null });
    renderEditQty();
    el.dialog.showModal();
  }

  async function onEditSubmit(e) {
    e.preventDefault();
    const item = edit.item;
    if (!item || edit.saving) return;
    const check = expiry.validate();
    if (!check.ok) {
      expiry.showError(check.message);
      return;
    }
    if (check.value === item.expiryDate && edit.quantity === item.quantity) {
      el.dialog.close();
      return;
    }
    edit.saving = true;
    el.save.disabled = true;
    try {
      const r = await repo.updateInventory(item.id, { quantity: edit.quantity, expiryDate: check.value });
      el.dialog.close();
      await ctx.refreshAll();
      flashCard(r.item.id);
      const label = badgeText(D.daysUntil(r.item.expiryDate, ctx.getToday()));
      toast(
        r.merged
          ? `같은 유통기한 재고와 합쳤습니다 → ${r.item.productName} 총 ${r.item.quantity}개 (${label})`
          : `${r.item.productName} 수정: ${r.item.quantity}개, ${r.item.expiryDate} (${label})`,
        { type: 'success', duration: r.merged ? 4000 : 2500 },
      );
    } catch (err) {
      handleError(err);
    } finally {
      edit.saving = false;
      el.save.disabled = false;
    }
  }

  /* ---------------- 이벤트 ---------------- */

  el.list.addEventListener('click', onListClick);
  el.form.addEventListener('submit', onEditSubmit);
  el.cancel.addEventListener('click', () => el.dialog.close());
  el.qtyControls.addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-qty]');
    if (!btn) return;
    const delta = Number(btn.dataset.qty);
    if (canAdjust(edit.quantity, delta, QUANTITY_MIN, QUANTITY_MAX)) {
      edit.quantity += delta;
      renderEditQty();
    }
  });
  el.dialog.addEventListener('click', (e) => {
    if (e.target === el.dialog) el.dialog.close(); // 바깥(어두운 배경) 탭
  });
  el.dialog.addEventListener('close', () => {
    edit.item = null;
    ctx.onDialogClosed?.();
  });

  return {
    render,
    expandSection,
    onDateRollover: render,
  };
}
