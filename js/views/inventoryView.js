// ② 재고 현황 탭: 같은 상품을 하나의 카드로 묶은 상태별 접이식 목록 + 수정·폐기 선택 창
//
// - 저장 데이터는 유통기한별(로트별) 항목 그대로, 화면에서만 상품별로 묶는다 (ui/status.js groupProducts).
// - 카드의 구역(만료/당일/임박/여유)은 그 상품의 가장 이른 유통기한 기준.
// - [수정]   유통기한 1개 → 바로 수정 폼 / 2개 이상 → 어느 유통기한을 고칠지 고른 뒤 수정 폼
// - [폐기/완료] 유통기한 1개 → 바로 처리(5초 되돌리기) / 2개 이상 → 항목별 선택 창 (+ 전체 일괄 폐기)
// 데이터는 ctx.repo(StorageRepo)로만 다룬다.

import { QUANTITY_MIN, QUANTITY_MAX } from '../storage.js';
import * as D from '../dateUtil.js';
import { $, h, toast, handleError, flash, canAdjust } from '../ui/dom.js';
import { STATUS, SECTIONS, LOT_DOT, groupProducts, badgeText, shortDate } from '../ui/status.js';
import { createExpiryPicker } from '../ui/expiryPicker.js';

export function createInventoryView(ctx) {
  const { repo } = ctx;
  const el = {
    list: $('inventory-list'),
    empty: $('inventory-empty'),
    total: $('inventory-total'),
    // 수정 창 (선택 단계 + 수정 폼)
    editDialog: $('inv-edit-dialog'),
    pickStep: $('inv-pick-step'),
    pickName: $('inv-pick-name'),
    pickList: $('inv-pick-list'),
    pickClose: $('inv-pick-close'),
    form: $('inv-edit-form'),
    back: $('inv-edit-back'),
    name: $('inv-edit-name'),
    qty: $('inv-edit-qty'),
    qtyControls: $('inv-edit-qty-controls'),
    save: $('inv-edit-save'),
    cancel: $('inv-edit-cancel'),
    // 폐기/완료 선택 창
    removeDialog: $('inv-remove-dialog'),
    removeName: $('inv-remove-name'),
    removeList: $('inv-remove-list'),
    removeAll: $('inv-remove-all'),
    removeClose: $('inv-remove-close'),
  };

  /** 구역별 펼침 상태 (기본: 만료·당일·임박 펼침, 여유 접힘). 앱을 다시 열면 기본값 */
  const open = Object.fromEntries(SECTIONS.map((s) => [s.key, s.defaultOpen]));
  const busy = new Set(); // 처리 중인 상품·재고 (연타 방지)
  const edit = { productId: null, item: null, quantity: 1, saving: false };
  const removing = { productId: null };

  const expiry = createExpiryPicker({
    input: $('inv-edit-expiry'),
    hint: $('inv-edit-expiry-hint'),
    dialRoot: $('inv-edit-dial'),
    quickRoot: $('inv-edit-quick'),
    getToday: ctx.getToday,
    mode: 'edit',
  });

  /** 지금 재고 기준으로 한 상품의 유통기한 항목들 (날짜 오름차순, 상태 포함) */
  function lotsOf(productId) {
    const today = ctx.getToday();
    return ctx
      .getInventory()
      .filter((it) => it.productId === productId)
      .sort((a, b) => a.expiryDate.localeCompare(b.expiryDate))
      .map((item) => {
        const days = D.daysUntil(item.expiryDate, today);
        return { item, days, status: D.expiryStatus(days) };
      });
  }

  /** 선택 창 날짜: 올해면 "12/03 (목)", 다른 해면 "2027/01/05 (화)" */
  const dateLabel = (iso) => `${shortDate(iso, ctx.getToday())} (${D.weekdayKo(iso)})`;

  /* ---------------- 목록 ---------------- */

  function render() {
    const groups = groupProducts(ctx.getInventory(), ctx.getToday());
    el.list.replaceChildren(...SECTIONS.map((sec) => renderSection(sec, groups[sec.key])));
    const count = SECTIONS.reduce((n, s) => n + groups[s.key].length, 0);
    el.empty.hidden = count > 0;
    el.total.textContent = `상품 ${count}개`;
  }

  function renderSection(sec, groups) {
    const isOpen = open[sec.key] && groups.length > 0;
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
          disabled: groups.length === 0,
        },
        h('span', { class: `h-2.5 w-2.5 rounded-full ${sec.dot}`, 'aria-hidden': 'true' }),
        sec.title,
        h('span', { class: 'ml-auto font-medium text-slate-500', text: groups.length ? `${groups.length}건` : '없음' }),
        h('span', { class: 'chevron', 'aria-hidden': 'true', text: '⌄' }),
      ),
      h('ul', { id: listId, class: 'space-y-2 pb-1', hidden: !isOpen }, groups.map(renderCard)),
    );
  }

  function renderCard(g) {
    const st = STATUS[g.status];
    const today = ctx.getToday();
    return h(
      'li',
      { class: `inv-card ${st.card}`, dataset: { product: g.productId, status: g.status } },
      h(
        'div',
        { class: 'flex items-start gap-2' },
        h('span', { class: `badge ${st.badge}`, text: badgeText(g.days) }),
        h('p', { class: 'min-w-0 flex-1 truncate font-semibold leading-7', text: g.name }),
        h(
          'span',
          { class: 'qty-display shrink-0' },
          h('span', { class: 'mr-0.5 text-sm font-medium text-slate-500', text: '총' }),
          h('span', { class: 'qty-value', text: String(g.total) }),
          h('span', { class: 'ml-0.5 text-sm font-medium text-slate-500', text: '개' }),
        ),
      ),
      // 유통기한별 수량 (날짜 오름차순, 점 색 = 그 날짜의 상태)
      h(
        'p',
        { class: 'lot-line', 'aria-label': '유통기한별 수량' },
        g.lots.map((lot) =>
          h(
            'span',
            { class: 'lot-chip', dataset: { date: lot.item.expiryDate, qty: String(lot.item.quantity) } },
            h('span', { class: `lot-dot ${LOT_DOT[lot.status]}`, 'aria-hidden': 'true' }),
            `${shortDate(lot.item.expiryDate, today)} (${lot.item.quantity}개)`,
          ),
        ),
      ),
      h(
        'div',
        { class: 'mt-2 grid grid-cols-2 gap-2' },
        h('button', {
          type: 'button',
          class: 'btn-edit',
          dataset: { action: 'edit' },
          'aria-label': `${g.name} 수량·유통기한 수정`,
          text: '수정',
        }),
        h('button', {
          type: 'button',
          class: 'btn-remove',
          dataset: { action: 'remove' },
          'aria-label': `${g.name} 폐기/완료 처리`,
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

  function flashProduct(productId) {
    flash(el.list.querySelector(`li[data-product="${CSS.escape(productId)}"]`));
  }

  async function onListClick(e) {
    const toggle = e.target.closest('button[data-toggle]');
    if (toggle) {
      toggleSection(toggle.dataset.toggle);
      return;
    }
    const btn = e.target.closest('button[data-action]');
    if (!btn) return;
    const productId = btn.closest('li[data-product]')?.dataset.product;
    const lots = lotsOf(productId);
    if (!lots.length || busy.has(productId)) return;
    if (btn.dataset.action === 'edit') openEdit(productId, lots);
    else if (btn.dataset.action === 'remove') onRemove(productId, lots);
  }

  /* ---------------- 폐기/완료 ---------------- */

  async function removeOne(item) {
    if (busy.has(item.id)) return;
    busy.add(item.id);
    try {
      const removed = await repo.removeInventory(item.id);
      await ctx.refreshAll();
      toast(`${removed.productName} ${removed.expiryDate} ${removed.quantity}개 폐기/완료 처리`, {
        action: '되돌리기',
        onAction: () => undo([removed]),
      });
    } catch (err) {
      handleError(err);
      await ctx.refreshAll().catch(() => {});
    } finally {
      busy.delete(item.id);
    }
  }

  async function undo(items) {
    try {
      let last = null;
      for (const it of items) last = await repo.restoreInventory(it);
      await ctx.refreshAll();
      if (last) flashProduct(last.productId);
      toast(`${items[0].productName} 되돌렸습니다`, { type: 'success' });
    } catch (err) {
      handleError(err);
      await ctx.refreshAll().catch(() => {});
    }
  }

  function onRemove(productId, lots) {
    // 유통기한 1개뿐이면 지금처럼 바로 처리 (5초 안에 되돌리기)
    if (lots.length === 1) {
      removeOne(lots[0].item);
      return;
    }
    removing.productId = productId;
    renderRemoveSheet();
    el.removeDialog.showModal();
  }

  function renderRemoveSheet() {
    const lots = lotsOf(removing.productId);
    if (lots.length === 0) {
      if (el.removeDialog.open) el.removeDialog.close();
      return;
    }
    el.removeName.textContent = lots[0].item.productName;
    el.removeList.replaceChildren(
      ...lots.map(({ item, days, status }) =>
        h(
          'li',
          { class: 'pick-row', dataset: { id: item.id } },
          h('span', { class: `badge ${STATUS[status].badge}`, text: badgeText(days) }),
          h(
            'span',
            { class: 'min-w-0 flex-1' },
            h('span', { class: 'block whitespace-nowrap font-semibold tabular-nums', text: dateLabel(item.expiryDate) }),
            h('span', { class: 'block text-sm text-slate-500', text: `${item.quantity}개` }),
          ),
          h('button', {
            type: 'button',
            class: 'btn-remove h-10 shrink-0 px-3',
            dataset: { removeId: item.id },
            'aria-label': `${item.expiryDate} ${item.quantity}개 폐기/완료`,
            text: '이 항목 폐기/완료',
          }),
        ),
      ),
    );
    const total = lots.reduce((n, l) => n + l.item.quantity, 0);
    el.removeAll.textContent = `전체 일괄 폐기 (${lots.length}개 항목 · 총 ${total}개)`;
  }

  async function onRemoveListClick(e) {
    const btn = e.target.closest('button[data-remove-id]');
    if (!btn) return;
    const lot = lotsOf(removing.productId).find((l) => l.item.id === btn.dataset.removeId);
    if (!lot) return;
    await removeOne(lot.item);
    // 남은 항목으로 다시 그림 (다 처리하면 창 닫힘). 뒤쪽 카드는 이미 남은 날짜 기준 구역으로 옮겨짐
    renderRemoveSheet();
  }

  async function onRemoveAll() {
    const lots = lotsOf(removing.productId);
    if (lots.length === 0) return;
    const name = lots[0].item.productName;
    const total = lots.reduce((n, l) => n + l.item.quantity, 0);
    if (!window.confirm(`'${name}'의 유통기한 ${lots.length}개 항목, 총 ${total}개를 모두 폐기/완료할까요?`)) return;
    try {
      const removed = await repo.removeInventoryMany(lots.map((l) => l.item.id));
      el.removeDialog.close();
      await ctx.refreshAll();
      toast(`${name} 전체 ${total}개 (${removed.length}개 항목) 폐기/완료 처리`, {
        action: '되돌리기',
        onAction: () => undo(removed),
      });
    } catch (err) {
      handleError(err);
      await ctx.refreshAll().catch(() => {});
      renderRemoveSheet();
    }
  }

  /* ---------------- 수정 (선택 단계 → 수정 폼) ---------------- */

  function openEdit(productId, lots) {
    edit.productId = productId;
    if (lots.length === 1) showEditForm(lots[0].item, { fromPicker: false });
    else showPicker();
    if (!el.editDialog.open) el.editDialog.showModal();
  }

  function showPicker() {
    const lots = lotsOf(edit.productId);
    if (lots.length === 0) {
      el.editDialog.close();
      return;
    }
    edit.item = null;
    el.pickName.textContent = lots[0].item.productName;
    el.pickList.replaceChildren(
      ...lots.map(({ item, days, status }) =>
        h(
          'li',
          {},
          h(
            'button',
            {
              type: 'button',
              class: 'pick-row w-full text-left active:bg-slate-100',
              dataset: { pickId: item.id },
              'aria-label': `${item.expiryDate} ${item.quantity}개 수정`,
            },
            h('span', { class: `badge ${STATUS[status].badge}`, text: badgeText(days) }),
            h(
              'span',
              { class: 'min-w-0 flex-1' },
              h('span', { class: 'block whitespace-nowrap font-semibold tabular-nums', text: dateLabel(item.expiryDate) }),
              h('span', { class: 'block text-sm text-slate-500', text: `${item.quantity}개` }),
            ),
            h('span', { class: 'text-xl text-slate-400', 'aria-hidden': 'true', text: '›' }),
          ),
        ),
      ),
    );
    el.pickStep.hidden = false;
    el.form.hidden = true;
  }

  function renderEditQty() {
    el.qty.textContent = String(edit.quantity);
    el.qtyControls.querySelectorAll('button[data-qty]').forEach((b) => {
      b.disabled = !canAdjust(edit.quantity, Number(b.dataset.qty), QUANTITY_MIN, QUANTITY_MAX);
    });
  }

  function showEditForm(item, { fromPicker }) {
    edit.item = item;
    edit.quantity = item.quantity;
    el.name.textContent = item.productName;
    el.back.hidden = !fromPicker;
    // 이미 만료된 재고는 원래 날짜를 바꾸지 않으면 그대로 저장 가능 (수량만 고치는 경우)
    expiry.reset(item.expiryDate, { allowPast: item.expiryDate < ctx.getToday() ? item.expiryDate : null });
    renderEditQty();
    el.pickStep.hidden = true;
    el.form.hidden = false;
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
      el.editDialog.close();
      return;
    }
    edit.saving = true;
    el.save.disabled = true;
    try {
      const r = await repo.updateInventory(item.id, { quantity: edit.quantity, expiryDate: check.value });
      el.editDialog.close();
      await ctx.refreshAll();
      flashProduct(r.item.productId);
      const label = badgeText(D.daysUntil(r.item.expiryDate, ctx.getToday()));
      toast(
        r.merged
          ? `같은 유통기한 재고와 합쳤습니다 → ${r.item.productName} ${r.item.expiryDate} 총 ${r.item.quantity}개 (${label})`
          : `${r.item.productName} 수정: ${r.item.expiryDate} ${r.item.quantity}개 (${label})`,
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

  el.pickList.addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-pick-id]');
    const lot = btn && lotsOf(edit.productId).find((l) => l.item.id === btn.dataset.pickId);
    if (lot) showEditForm(lot.item, { fromPicker: true });
  });
  el.pickClose.addEventListener('click', () => el.editDialog.close());
  el.back.addEventListener('click', showPicker);
  el.form.addEventListener('submit', onEditSubmit);
  el.cancel.addEventListener('click', () => el.editDialog.close());
  el.qtyControls.addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-qty]');
    if (!btn) return;
    const delta = Number(btn.dataset.qty);
    if (canAdjust(edit.quantity, delta, QUANTITY_MIN, QUANTITY_MAX)) {
      edit.quantity += delta;
      renderEditQty();
    }
  });

  el.removeList.addEventListener('click', onRemoveListClick);
  el.removeAll.addEventListener('click', onRemoveAll);
  el.removeClose.addEventListener('click', () => el.removeDialog.close());

  for (const dialog of [el.editDialog, el.removeDialog]) {
    dialog.addEventListener('click', (e) => {
      if (e.target === dialog) dialog.close(); // 바깥(어두운 배경) 탭
    });
    dialog.addEventListener('close', () => ctx.onDialogClosed?.());
  }
  el.editDialog.addEventListener('close', () => {
    edit.item = null;
    edit.productId = null;
  });
  el.removeDialog.addEventListener('close', () => {
    removing.productId = null;
  });

  return {
    render() {
      render();
      // 폐기 선택 창이 열려 있으면 (되돌리기 등으로 바뀐) 최신 상태로
      if (el.removeDialog.open) renderRemoveSheet();
    },
    expandSection,
    onDateRollover: render,
  };
}
