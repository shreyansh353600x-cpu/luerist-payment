import { q, one, tx, bad, notFound, forbidden, Q } from '../db';
import { Ctx, audit, need, can } from '../auth';
import { nextCode, r2, money, needDate, today } from '../util';
import { post, reverse, acct } from '../ledger';
import { registerApproval, submitForApproval, pendingFor } from '../approvals';
import { notify, partyUsers, usersWithPerm } from '../notify';
import { addMovement } from './inventory';
import { cleanComponents, consumeMaterials, applyWaitingCost, orderValueBefore, applyBillCost, revertSourceCost, partyMaterials } from './costing';
import { paidAgainst } from './payments';

export const PO_STATUSES = [
  'draft', 'pending_approval', 'approved', 'sent', 'accepted', 'rejected_by_party', 'manufacturing_started', 'in_production', 'production_completed',
  'ready_for_dispatch', 'partially_dispatched', 'dispatched', 'partially_delivered', 'delivered', 'verification_pending', 'completed', 'on_hold', 'delayed', 'cancelled', 'rejected',
];
// statuses a manufacturer / supplier may set from their portal
const PARTY_STATUSES: Record<string, string[]> = {
  sent: ['accepted', 'rejected_by_party'],
  accepted: ['manufacturing_started', 'in_production', 'ready_for_dispatch', 'dispatched', 'partially_dispatched', 'delayed'],
  manufacturing_started: ['in_production', 'production_completed', 'ready_for_dispatch', 'partially_dispatched', 'dispatched', 'delayed'],
  in_production: ['production_completed', 'ready_for_dispatch', 'partially_dispatched', 'dispatched', 'delayed'],
  production_completed: ['ready_for_dispatch', 'partially_dispatched', 'dispatched', 'delayed'],
  ready_for_dispatch: ['partially_dispatched', 'dispatched', 'delayed'],
  partially_dispatched: ['dispatched', 'delayed'],
  delayed: ['manufacturing_started', 'in_production', 'production_completed', 'ready_for_dispatch', 'partially_dispatched', 'dispatched'],
  partially_delivered: ['dispatched', 'partially_dispatched'],
};
const LOCKED_AFTER = ['approved', 'sent', 'accepted', 'manufacturing_started', 'in_production', 'production_completed', 'ready_for_dispatch', 'partially_dispatched',
  'dispatched', 'partially_delivered', 'delivered', 'verification_pending', 'completed', 'delayed', 'on_hold'];

const MODULE = (type: string) => (type === 'manufacturing' ? 'manufacturers' : 'suppliers');

function computeTotals(b: any) {
  const items = (b.items || []).map((it: any) => {
    const qty = Number(it.quantity);
    const price = Number(it.unit_price);
    if (!(qty > 0)) throw bad(`Quantity is required for ${it.product_name || 'each item'}`);
    if (!(price >= 0)) throw bad(`Price is required for ${it.product_name || 'each item'}`);
    if (it.moq && qty < Number(it.moq) && !b.allow_below_moq) throw bad(`${it.product_name}${it.shade ? ' – ' + it.shade : ''}: quantity ${qty} is below MOQ ${it.moq}`);
    const gq = it.gst_qty === undefined || it.gst_qty === null || it.gst_qty === '' ? null : Math.min(qty, Math.max(0, Number(it.gst_qty)));
    return { ...it, quantity: qty, unit_price: price, amount: r2(qty * price), components: cleanComponents(it.components), gst_qty: gq };
  });
  if (!items.length) throw bad('Add at least one product line');
  const extras = (b.extra_charges || []).filter((x: any) => Number(x.amount) > 0).map((x: any) => ({ label: x.label || 'Additional charge', amount: r2(x.amount) }));
  const shipping = r2(b.shipping_charges || 0);
  const subtotal = r2(items.reduce((s: number, i: any) => s + i.amount, 0) + extras.reduce((s: number, x: any) => s + x.amount, 0) + shipping);
  const gstApplicable = !!b.gst_applicable;
  const rate = gstApplicable ? Number(b.gst_rate || 0) : 0;
  // GST can apply to only some pieces (per line "GST pcs") or to a part of the amount; otherwise to the whole subtotal
  const byPieces = gstApplicable && items.some((i: any) => i.gst_qty !== null);
  const taxable = !gstApplicable ? null
    : byPieces ? r2(items.reduce((s: number, i: any) => s + (i.gst_qty || 0) * i.unit_price, 0))
    : b.gst_taxable !== undefined && b.gst_taxable !== null && b.gst_taxable !== '' ? Math.min(subtotal, Math.max(0, Number(b.gst_taxable))) : null;
  const gst = gstApplicable ? r2(((taxable ?? subtotal) * rate) / 100) : 0;
  if (!gstApplicable) for (const i of items) i.gst_qty = null;
  return { items, extras, shipping, subtotal, gstApplicable, rate, gst, taxable: taxable === null ? null : r2(taxable), total: r2(subtotal + gst) };
}

async function history(c: Q, ctx: Ctx, poId: number, status: string, note?: string) {
  await c.query(`insert into po_status_history(po_id, status, note, by_user, by_name) values ($1,$2,$3,$4,$5)`, [poId, status, note || null, ctx.user.id, ctx.user.full_name]);
}

async function writeItems(c: Q, poId: number, items: any[]) {
  // Lines are updated in place so goods already received stay linked to their order line.
  const existing = await q<any>(`select * from po_items where po_id = $1`, [poId], c);
  const keep = new Set<number>();
  for (const it of items) {
    const ex = it.id ? existing.find((e) => e.id === Number(it.id)) : null;
    if (ex) {
      if (Number(ex.received_qty) > 0 && it.quantity < Number(ex.received_qty)) throw bad(`${ex.product_name}${ex.shade ? ' – ' + ex.shade : ''}: ${ex.received_qty} already received, quantity cannot be lower`);
      if (Number(ex.received_qty) > 0 && ex.product_id && it.product_id && Number(it.product_id) !== ex.product_id) throw bad(`${ex.product_name}: goods are already received, the product cannot be changed`);
      await c.query(
        `update po_items set product_id = $2, product_name = $3, category = $4, sku = $5, variant = $6, shade = $7, size = $8, unit = $9, description = $10, moq = $11,
           quantity = $12, unit_price = $13, amount = $14, cost_parts = $15, components = $16, gst_qty = $17 where id = $1`,
        [ex.id, it.product_id || ex.product_id || null, it.product_name, it.category || null, it.sku || null, it.variant || null, it.shade || null, it.size || null, it.unit || 'pcs',
          it.description || null, it.moq || null, it.quantity, it.unit_price, it.amount, JSON.stringify(it.cost_parts || {}), JSON.stringify(cleanComponents(it.components)), it.gst_qty ?? null],
      );
      keep.add(ex.id);
    } else {
      const row = await one<any>(
        `insert into po_items(po_id, product_id, product_name, category, sku, variant, shade, size, unit, description, moq, quantity, unit_price, amount, cost_parts, components, gst_qty)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17) returning id`,
        [poId, it.product_id || null, it.product_name, it.category || null, it.sku || null, it.variant || null, it.shade || null, it.size || null, it.unit || 'pcs',
          it.description || null, it.moq || null, it.quantity, it.unit_price, it.amount, JSON.stringify(it.cost_parts || {}), JSON.stringify(cleanComponents(it.components)), it.gst_qty ?? null],
        c,
      );
      keep.add(row.id);
    }
  }
  for (const e of existing) {
    if (keep.has(e.id)) continue;
    const used = await one<any>(`select 1 from grn_items where po_item_id = $1 limit 1`, [e.id], c);
    if (Number(e.received_qty) > 0 || used) throw bad(`${e.product_name}${e.shade ? ' – ' + e.shade : ''} has goods received and cannot be removed`);
    await c.query(`delete from po_items where id = $1`, [e.id]);
  }
}

const SNAP_COLS = ['party_id', 'materials', 'cost_breakdown', 'extra_charges', 'shipping_charges', 'subtotal', 'gst_applicable', 'gst_rate', 'gst_taxable', 'itc_percent', 'gst_amount', 'total', 'advance_amount', 'documents',
  'representative', 'representative_contact', 'production_start', 'expected_completion', 'expected_dispatch', 'expected_delivery', 'delivery_location',
  'transport_responsibility', 'special_conditions', 'payment_due_date', 'payment_terms', 'notes', 'order_date'];
const JSON_COLS = ['materials', 'cost_breakdown', 'extra_charges'];

async function snapshot(c: Q, po: any) {
  const items = await q<any>(`select * from po_items where po_id = $1 order by id`, [po.id], c);
  const head: any = {};
  for (const k of SNAP_COLS) head[k] = po[k];
  return { head, items };
}

async function restoreSnapshot(c: Q, poId: number, snap: any) {
  const keys = SNAP_COLS.filter((k) => k in snap.head);
  await c.query(
    `update purchase_orders set ${keys.map((k, i) => `${k} = $${i + 2}`).join(', ')}, updated_at = now() where id = $1`,
    [poId, ...keys.map((k) => (JSON_COLS.includes(k) ? JSON.stringify(snap.head[k]) : snap.head[k]))],
  );
  const ids = snap.items.map((i: any) => i.id);
  await c.query(`delete from po_items where po_id = $1 and not (id = any($2)) and not exists (select 1 from grn_items g where g.po_item_id = po_items.id)`, [poId, ids]);
  for (const it of snap.items) {
    await c.query(
      `insert into po_items(id, po_id, product_id, product_name, category, sku, variant, shade, size, unit, description, moq, quantity, unit_price, amount, cost_parts, components, gst_qty)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18)
       on conflict (id) do update set product_id = excluded.product_id, product_name = excluded.product_name, category = excluded.category, sku = excluded.sku, variant = excluded.variant,
         shade = excluded.shade, size = excluded.size, unit = excluded.unit, description = excluded.description, moq = excluded.moq, quantity = excluded.quantity,
         unit_price = excluded.unit_price, amount = excluded.amount, cost_parts = excluded.cost_parts, components = excluded.components, gst_qty = excluded.gst_qty`,
      [it.id, poId, it.product_id, it.product_name, it.category, it.sku, it.variant, it.shade, it.size, it.unit, it.description, it.moq, it.quantity, it.unit_price, it.amount, JSON.stringify(it.cost_parts || {}), JSON.stringify(it.components || []), it.gst_qty ?? null],
    );
  }
}

const HEAD = [
  'representative', 'representative_contact', 'production_start', 'expected_completion', 'expected_dispatch', 'expected_delivery', 'delivery_location',
  'transport_responsibility', 'special_conditions', 'payment_due_date', 'payment_terms', 'notes', 'order_date',
];

export async function createPO(ctx: Ctx, b: any) {
  const type = b.order_type === 'supply' ? 'supply' : 'manufacturing';
  need(ctx, 'purchase_orders', 'create');
  const t = computeTotals(b);
  return tx(async (c) => {
    const party = await one<any>(`select * from parties where id = $1`, [Number(b.party_id)], c);
    if (!party) throw bad(`Choose a ${type === 'manufacturing' ? 'manufacturer' : 'supplier'}`);
    const cat = type === 'manufacturing' ? 'manufacturer' : 'supplier';
    if (!party.categories.includes(cat)) throw bad(`${party.name} is not set up as a ${cat}`);
    const date = needDate(b.order_date || today(), 'order date');
    const code = await nextCode(type === 'manufacturing' ? 'MO' : 'PO', c, { fy: true, date });
    const vals: any = {};
    for (const k of HEAD) if (k in b) vals[k] = b[k] === '' ? null : b[k];
    vals.order_date = date;
    const keys = Object.keys(vals);
    const po = await one<any>(
      `insert into purchase_orders(code, order_type, party_id, status, materials, cost_breakdown, extra_charges, shipping_charges, subtotal, gst_applicable, gst_rate, gst_amount, total, advance_amount, documents, created_by, gst_taxable, itc_percent${keys.map((k) => ',' + k).join('')})
       values ($1,$2,$3,'draft',$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17${keys.map((_, i) => `,$${i + 18}`).join('')}) returning *`,
      [code, type, party.id, JSON.stringify(b.materials || []), JSON.stringify(b.cost_breakdown || {}), JSON.stringify(t.extras), t.shipping, t.subtotal, t.gstApplicable, t.rate, t.gst, t.total,
        r2(b.advance_amount || 0), b.documents || [], ctx.user.id, t.taxable, itcOf(b.itc_percent), ...keys.map((k) => vals[k])],
      c,
    );
    await writeItems(c, po.id, t.items);
    await history(c, ctx, po.id, 'draft', 'Order created');
    await audit(ctx, 'create', 'purchase_orders', 'purchase_order', code, null, { ...po, items: t.items }, null, c);
    if (!b.save_as_draft) await submitPOIn(c, ctx, po, !!b.approve_now);
    return one<any>(`select * from purchase_orders where id = $1`, [po.id], c);
  });
}

async function submitPOIn(c: Q, ctx: Ctx, po: any, approveNow: boolean) {
  await c.query(`update purchase_orders set status = 'pending_approval' where id = $1`, [po.id]);
  await history(c, ctx, po.id, 'pending_approval', 'Submitted for approval');
  const party = await one<any>(`select name from parties where id = $1`, [po.party_id], c);
  const r = await submitForApproval(c, ctx, {
    type: 'purchase_order', module: 'purchase_orders', record_type: 'purchase_order', record_id: po.id,
    title: `${po.order_type === 'manufacturing' ? 'Manufacturing order' : 'Supplier order'} ${po.code} · ${party.name}`, amount: po.total,
    description: po.special_conditions, documents: po.documents || [],
  }, approveNow);
  if (r.approval_id) await c.query(`update purchase_orders set approval_id = $2 where id = $1`, [po.id, r.approval_id]);
}

registerApproval('purchase_order', {
  async onApprove(c, ctx, a) {
    const po = await one<any>(`select * from purchase_orders where id = $1 for update`, [a.record_id], c);
    if (!po || po.status !== 'pending_approval') throw bad('Order is not awaiting approval');
    const restore = a.payload?.restore_status;
    if (restore) {
      await c.query(`update purchase_orders set status = $2, approved_by = $3, approved_at = now() where id = $1`, [po.id, restore, ctx.user.id]);
      await history(c, ctx, po.id, restore, `Revision ${a.payload.revision} approved — order continues as ${restore.replace(/_/g, ' ')}`);
      const pu = await partyUsers(po.party_id, c);
      if (pu.length && !['draft', 'approved'].includes(restore)) {
        await notify(c, pu, { category: 'order', title: `Order ${po.code} was revised`, body: `Revision ${a.payload.revision} — please check the updated quantities and prices`, module: 'purchase_orders', record_id: String(po.id), link: `/portal/orders/${po.id}`, priority: 'high', dedupe_key: `po-rev:${po.id}:${a.payload.revision}` });
      }
      return;
    }
    await c.query(`update purchase_orders set status = 'approved', approved_by = $2, approved_at = now() where id = $1`, [po.id, ctx.user.id]);
    await history(c, ctx, po.id, 'approved', 'Approved');
  },
  async onReject(c, ctx, a, status) {
    if (a.payload?.snapshot) {
      await restoreSnapshot(c, a.record_id, a.payload.snapshot);
      await c.query(`update purchase_orders set status = $2, revision = greatest(revision - 1, 1) where id = $1`, [a.record_id, a.payload.restore_status]);
      await history(c, ctx, a.record_id, a.payload.restore_status, `Revision ${a.payload.revision} ${status === 'returned' ? 'returned' : 'rejected'} — previous version restored`);
      return;
    }
    const st = status === 'returned' ? 'draft' : 'rejected';
    await c.query(`update purchase_orders set status = $2 where id = $1`, [a.record_id, st]);
    await history(c, ctx, a.record_id, st, status === 'returned' ? 'Returned for changes' : 'Rejected');
  },
});

registerApproval('po_change', {
  async onApprove(c, ctx, a) {
    const cr = await one<any>(`select * from po_change_requests where id = $1 for update`, [a.record_id], c);
    if (!cr || cr.status !== 'pending') throw bad('Change request is not pending');
    const po = await one<any>(`select * from purchase_orders where id = $1 for update`, [cr.po_id], c);
    const items = await q<any>(`select * from po_items where po_id = $1 order by id`, [po.id], c);
    const changes = cr.changes || {};
    const newItems = items.map((it) => {
      const ch = (changes.items || []).find((x: any) => Number(x.id) === it.id) || {};
      const quantity = ch.quantity !== undefined ? Number(ch.quantity) : Number(it.quantity);
      const unit_price = ch.unit_price !== undefined ? Number(ch.unit_price) : Number(it.unit_price);
      return { ...it, quantity, unit_price };
    });
    const t = computeTotals({
      items: newItems, extra_charges: changes.extra_charges ?? po.extra_charges, shipping_charges: changes.shipping_charges ?? po.shipping_charges,
      gst_applicable: po.gst_applicable, gst_rate: po.gst_rate, gst_taxable: po.gst_taxable, allow_below_moq: true,
    });
    for (const it of t.items) await c.query(`update po_items set quantity = $2, unit_price = $3, amount = $4, gst_qty = $5 where id = $1`, [it.id, it.quantity, it.unit_price, it.amount, it.gst_qty]);
    await c.query(
      `update purchase_orders set extra_charges = $2, shipping_charges = $3, subtotal = $4, gst_amount = $5, total = $6,
         expected_delivery = coalesce($7, expected_delivery), payment_due_date = coalesce($8, payment_due_date), updated_at = now() where id = $1`,
      [po.id, JSON.stringify(t.extras), t.shipping, t.subtotal, t.gst, t.total, changes.expected_delivery || null, changes.payment_due_date || null],
    );
    await c.query(`update po_change_requests set status = 'approved' where id = $1`, [cr.id]);
    await history(c, ctx, po.id, po.status, `Change request #${cr.id} approved — total ₹${po.total} → ₹${t.total}`);
    await audit(ctx, 'change_applied', 'purchase_orders', 'purchase_order', po.code, { total: po.total, items }, { total: t.total, items: t.items }, cr.reason, c);
  },
  async onReject(c, ctx, a, status) {
    await c.query(`update po_change_requests set status = $2 where id = $1`, [a.record_id, status]);
  },
});

const SAFE_FIELDS = ['representative', 'representative_contact', 'production_start', 'expected_completion', 'expected_dispatch', 'delivery_location', 'notes', 'documents'];

export async function updatePO(ctx: Ctx, id: number, b: any) {
  need(ctx, 'purchase_orders', 'edit');
  return tx(async (c) => {
    const po = await one<any>(`select * from purchase_orders where id = $1 for update`, [id], c);
    if (!po || po.deleted_at) throw notFound('Order');
    if (po.status === 'cancelled') throw bad('Cancelled orders cannot be edited');
    const onlySafe = Object.keys(b).every((k) => SAFE_FIELDS.includes(k) || ['submit', 'approve_now'].includes(k));
    if (!['draft', 'rejected', 'pending_approval'].includes(po.status) && onlySafe) {
      const sets = Object.keys(b).filter((k) => SAFE_FIELDS.includes(k));
      if (!sets.length) return po;
      const row = await one<any>(`update purchase_orders set ${sets.map((k, i) => `${k} = $${i + 2}`).join(', ')}, updated_at = now() where id = $1 returning *`, [id, ...sets.map((k) => (b[k] === '' ? null : b[k]))], c);
      await audit(ctx, 'update', 'purchase_orders', 'purchase_order', po.code, po, row, null, c);
      return row;
    }
    const t = computeTotals(b);
    // An order that was already approved can be edited, but it goes back for approval.
    let restore: string | null = null;
    let snap: any = null;
    let revision = Number(po.revision || 1);
    const pending = await pendingFor('purchase_order', id, c);
    if (po.status === 'pending_approval') {
      if (pending?.payload?.restore_status) { restore = pending.payload.restore_status; snap = pending.payload.snapshot; revision = Number(pending.payload.revision || revision); }
      if (pending) await c.query(`update approvals set status = 'cancelled', decided_at = now(), decision_note = 'Order edited again before approval' where id = $1`, [pending.id]);
    } else if (!['draft', 'rejected'].includes(po.status)) {
      restore = po.status;
      snap = await snapshot(c, po);
      revision += 1;
    }
    const newParty = Number(b.party_id || po.party_id);
    if (restore && newParty !== po.party_id) {
      const used = await one<any>(
        `select (select count(*) from grns where po_id = $1) + (select count(*) from payments where against_type = 'purchase_order' and against_id = $1 and status not in ('cancelled','reversed','failed'))
           + (select count(*) from purchase_bills where po_id = $1 and status = 'posted') as n`, [id], c);
      if (Number(used.n) > 0) throw bad('Goods, bills or payments are already recorded with this party — the manufacturer/supplier cannot be changed. Cancel and create a new order instead.');
    }
    const vals: any = {};
    for (const k of HEAD) if (k in b) vals[k] = b[k] === '' ? null : b[k];
    const keys = Object.keys(vals);
    const row = await one<any>(
      `update purchase_orders set party_id = $2, materials = $3, cost_breakdown = $4, extra_charges = $5, shipping_charges = $6, subtotal = $7, gst_applicable = $8, gst_rate = $9,
         gst_amount = $10, total = $11, advance_amount = $12, documents = $13, status = $14, revision = $15, gst_taxable = $16, itc_percent = $17, updated_at = now()${keys.map((k, i) => `, ${k} = $${i + 18}`).join('')} where id = $1 returning *`,
      [id, newParty, JSON.stringify(b.materials || po.materials), JSON.stringify(b.cost_breakdown || po.cost_breakdown), JSON.stringify(t.extras), t.shipping, t.subtotal,
        t.gstApplicable, t.rate, t.gst, t.total, r2(b.advance_amount || 0), b.documents || po.documents, restore ? 'pending_approval' : 'draft', revision, t.taxable, b.itc_percent !== undefined ? itcOf(b.itc_percent) : po.itc_percent, ...keys.map((k) => vals[k])],
      c,
    );
    await writeItems(c, id, t.items);
    await audit(ctx, restore ? 'revise' : 'update', 'purchase_orders', 'purchase_order', po.code, { ...po, items: snap?.items }, { ...row, items: t.items }, b.edit_reason || null, c);
    if (restore) {
      await history(c, ctx, id, 'pending_approval', `Edited — revision ${revision} (total ₹${po.total} → ₹${t.total}). Waiting for re-approval.${b.edit_reason ? ' Reason: ' + b.edit_reason : ''}`);
      const party = await one<any>(`select name from parties where id = $1`, [newParty], c);
      const r = await submitForApproval(c, ctx, {
        type: 'purchase_order', module: 'purchase_orders', record_type: 'purchase_order', record_id: id,
        title: `Revised order ${po.code} (rev ${revision}) · ${party.name}`, amount: t.total,
        description: `Edited after ${restore.replace(/_/g, ' ')}. Total ₹${po.total} → ₹${t.total}.${b.edit_reason ? ' ' + b.edit_reason : ''}`,
        payload: { restore_status: restore, snapshot: snap, revision, previous_total: po.total }, documents: row.documents || [],
      }, !!b.approve_now);
      if (r.approval_id) await c.query(`update purchase_orders set approval_id = $2 where id = $1`, [id, r.approval_id]);
    } else if (b.submit) await submitPOIn(c, ctx, row, !!b.approve_now);
    return one(`select * from purchase_orders where id = $1`, [id], c);
  });
}

/** Removes an order. Orders with nothing linked are deleted outright; otherwise a Super Admin can force it,
 *  which reverses every linked payment, bill, goods receipt and expense first and keeps the order hidden for the audit trail. */
export async function purgePO(c: Q, ctx: Ctx, po: any, opts: { force?: boolean; reason?: string } = {}) {
  const reason = opts.reason && opts.reason.trim().length >= 3 ? opts.reason.trim() : `Order ${po.code} deleted`;
  const pays = await q<any>(`select * from payments where against_type = 'purchase_order' and against_id = $1 and status not in ('cancelled','reversed','failed')`, [po.id], c);
  const bills = await q<any>(`select * from purchase_bills where po_id = $1 and status = 'posted'`, [po.id], c);
  const grns = await q<any>(`select * from grns where po_id = $1 and status <> 'reversed'`, [po.id], c);
  const exps = await q<any>(`select * from expenses where purchase_order_id = $1 and status not in ('cancelled')`, [po.id], c);
  const linked = pays.length + bills.length + grns.length + exps.length;
  const cancelApprovals = async () => {
    await c.query(`update approvals set status = 'cancelled', decided_at = now(), decision_note = $3 where record_type = $1 and record_id = $2 and status = 'pending'`, ['purchase_order', po.id, reason]);
    await c.query(`update approvals set status = 'cancelled', decided_at = now(), decision_note = $2
      where record_type = 'po_change' and status = 'pending' and record_id in (select id from po_change_requests where po_id = $1)`, [po.id, reason]);
  };
  if (!linked) {
    await cancelApprovals();
    const history = await one<any>(`select (select count(*) from grns where po_id = $1) + (select count(*) from purchase_bills where po_id = $1) + (select count(*) from payments where against_type = 'purchase_order' and against_id = $1) as n`, [po.id], c);
    if (Number(history.n) > 0) {
      // only reversed / cancelled entries remain: keep them for the audit trail and hide the order
      await c.query(`update purchase_orders set status = 'cancelled', deleted_at = now(), updated_at = now() where id = $1`, [po.id]);
      await audit(ctx, 'delete', 'purchase_orders', 'purchase_order', po.code, po, null, reason, c);
      return { mode: 'deleted' as const };
    }
    await c.query(`delete from po_change_requests where po_id = $1`, [po.id]);
    await c.query(`delete from po_status_history where po_id = $1`, [po.id]);
    await c.query(`delete from po_items where po_id = $1`, [po.id]);
    await c.query(`delete from purchase_orders where id = $1`, [po.id]);
    await audit(ctx, 'delete', 'purchase_orders', 'purchase_order', po.code, po, null, reason, c);
    return { mode: 'deleted' as const };
  }
  if (!(opts.force && ctx.user.is_super_admin)) {
    const parts = [pays.length && `${pays.length} payment(s)`, bills.length && `${bills.length} vendor bill(s)`, grns.length && `${grns.length} goods receipt(s)`, exps.length && `${exps.length} expense(s)`].filter(Boolean);
    throw bad(`${po.code} has ${parts.join(', ')} linked. Cancel it instead, or ask a Super Admin to force-delete (that reverses all of them).`);
  }
  for (const p of pays) {
    if (p.status === 'completed') await reverse(c, ctx, p.journal_entry_id, reason);
    await c.query(`update payments set status = $2, updated_at = now() where id = $1`, [p.id, p.status === 'completed' ? 'reversed' : 'cancelled']);
    await c.query(`update approvals set status = 'cancelled', decided_at = now(), decision_note = $2 where record_type = 'payment' and record_id = $1 and status = 'pending'`, [p.id, reason]);
  }
  for (const bl of bills) {
    await reverse(c, ctx, bl.journal_entry_id, reason);
    await c.query(`update purchase_bills set status = 'cancelled' where id = $1`, [bl.id]);
  }
  for (const g of grns) {
    const moves = await q<any>(`select * from stock_movements where ref_module = 'grn' and ref_id = $1 and status = 'completed' and to_location_id is not null`, [g.id], c);
    for (const m of moves) {
      await c.query(`select pg_advisory_xact_lock(7100000 + $1)`, [m.product_id]);
      // remove the received units from wherever they are now
      const where = await q<any>(`select location_id, qty from stock_balances where product_id = $1 and batch_id is not distinct from $2 and qty > 0 order by (location_id = $3) desc, qty desc`, [m.product_id, m.batch_id, m.to_location_id], c);
      let left = Number(m.qty);
      for (const w of where) {
        if (left <= 0) break;
        const take = Math.min(left, Number(w.qty));
        await addMovement(c, ctx, { product_id: m.product_id, batch_id: m.batch_id, from: w.location_id, qty: take, type: 'grn_reversal', unit_cost: m.unit_cost, ref_module: 'grn', ref_id: g.id, reason });
        left = r2(left - take);
      }
      if (left > 0) {
        const p = await one<any>(`select name, sku from products where id = $1`, [m.product_id], c);
        throw bad(`${left} unit(s) of ${p.name} (${p.sku}) from ${g.code} were already sold or written off. Reverse those sales first.`);
      }
    }
    if (g.journal_entry_id) await reverse(c, ctx, g.journal_entry_id, reason);
    await c.query(`update grns set status = 'reversed' where id = $1`, [g.id]);
  }
  for (const e of exps) {
    if (e.status === 'approved') {
      const ep = await q<any>(`select * from payments where against_type = 'expense' and against_id = $1 and status = 'completed'`, [e.id], c);
      for (const p of ep) {
        await reverse(c, ctx, p.journal_entry_id, reason);
        await c.query(`update payments set status = 'reversed' where id = $1`, [p.id]);
      }
      if (e.journal_entry_id) await reverse(c, ctx, e.journal_entry_id, reason);
    }
    await c.query(`update approvals set status = 'cancelled', decided_at = now(), decision_note = $2 where record_type = 'expense' and record_id = $1 and status = 'pending'`, [e.id, reason]);
    await c.query(`update expenses set status = 'cancelled', payment_status = 'cancelled' where id = $1`, [e.id]);
  }
  await cancelApprovals();
  await c.query(`update po_items set received_qty = 0, accepted_qty = 0, damaged_qty = 0 where po_id = $1`, [po.id]);
  await c.query(`update purchase_orders set status = 'cancelled', deleted_at = now(), updated_at = now() where id = $1`, [po.id]);
  await history(c, ctx, po.id, 'cancelled', `Deleted by ${ctx.user.full_name}: ${reason}`);
  await audit(ctx, 'force_delete', 'purchase_orders', 'purchase_order', po.code, po, { payments: pays.length, bills: bills.length, grns: grns.length, expenses: exps.length }, reason, c);
  return { mode: 'force_deleted' as const, reversed: { payments: pays.length, bills: bills.length, grns: grns.length, expenses: exps.length } };
}

export async function deletePO(ctx: Ctx, id: number, b: any) {
  need(ctx, 'purchase_orders', 'cancel');
  return tx(async (c) => {
    const po = await one<any>(`select * from purchase_orders where id = $1 for update`, [id], c);
    if (!po || po.deleted_at) throw notFound('Order');
    return purgePO(c, ctx, po, { force: !!b.force, reason: b.reason });
  });
}

export async function listPOs(ctx: Ctx, f: any, partyScope?: number) {
  if (!partyScope) need(ctx, 'purchase_orders', 'view');
  const params: any[] = [];
  const w: string[] = ['po.deleted_at is null'];
  if (partyScope) { params.push(partyScope); w.push(`po.party_id = $${params.length}`); w.push(`po.status not in ('draft','pending_approval','approved','rejected')`); }
  if (f.order_type) { params.push(f.order_type); w.push(`po.order_type = $${params.length}`); }
  if (f.status) { params.push(f.status); w.push(`po.status = $${params.length}`); }
  if (f.party_id && !partyScope) { params.push(Number(f.party_id)); w.push(`po.party_id = $${params.length}`); }
  return q<any>(
    `select po.*, p.name as party_name,
       coalesce((select sum(amount) from payments x where x.against_type='purchase_order' and x.against_id=po.id and x.status='completed' and x.direction='out'),0)
       - coalesce((select sum(amount) from payments x where x.against_type='purchase_order' and x.against_id=po.id and x.status='completed' and x.direction='in'),0) as paid,
       (select coalesce(sum(quantity),0) from po_items i where i.po_id = po.id) as total_qty,
       (select coalesce(sum(accepted_qty),0) from po_items i where i.po_id = po.id) as accepted_qty,
       (po.expected_delivery < current_date and po.status not in ('delivered','completed','cancelled','rejected','draft')) as is_late
     from purchase_orders po join parties p on p.id = po.party_id ${w.length ? 'where ' + w.join(' and ') : ''} order by po.id desc limit 500`,
    params,
  );
}

export async function getPO(ctx: Ctx, id: number, partyScope?: number) {
  const po = await one<any>(
    `select po.*, p.name as party_name, p.gstin as party_gstin, p.address as party_address, p.city as party_city, p.state as party_state, p.phone as party_phone, p.email as party_email,
       u.full_name as created_by_name, ap.full_name as approved_by_name
     from purchase_orders po join parties p on p.id = po.party_id left join users u on u.id = po.created_by left join users ap on ap.id = po.approved_by where po.id = $1`,
    [id],
  );
  if (!po || po.deleted_at) throw notFound('Order');
  if (partyScope) {
    if (po.party_id !== partyScope || ['draft', 'pending_approval', 'approved', 'rejected'].includes(po.status)) throw forbidden('This order is not available to you');
  } else need(ctx, 'purchase_orders', 'view');
  const [items, hist, grns, bills, payments, changes, expenses] = await Promise.all([
    q<any>(`select i.*, coalesce((select sum(gi.gst_qty) from grn_items gi join grns g on g.id = gi.grn_id where gi.po_item_id = i.id and g.status <> 'reversed' and g.deleted_at is null),0) as gst_received
            from po_items i where i.po_id = $1 order by i.id`, [id]),
    q<any>(`select * from po_status_history where po_id = $1 order by id`, [id]),
    q<any>(`select g.*, l.name as location_name from grns g left join locations l on l.id = g.location_id where g.po_id = $1 and g.deleted_at is null order by g.id`, [id]),
    q<any>(`select * from purchase_bills where po_id = $1 and deleted_at is null order by id`, [id]),
    q<any>(`select pm.*, a.name as account_name, wh.name as assigned_name from payments pm left join accounts a on a.id = pm.account_id left join parties wh on wh.id = pm.assigned_to_party where pm.deleted_at is null and against_type = 'purchase_order' and against_id = $1 order by id`, [id]),
    q<any>(`select * from po_change_requests where po_id = $1 order by id desc`, [id]),
    partyScope ? Promise.resolve([]) : q<any>(`select id, code, category, title, total, status, payment_status, details from expenses where deleted_at is null and (purchase_order_id = $1 or (related_module = 'purchase_orders' and related_id = $1)) order by id`, [id]),
  ]);
  const paidOut = payments.filter((p) => p.status === 'completed' && p.direction === 'out').reduce((s, p) => s + Number(p.amount), 0);
  const refunds = payments.filter((p) => p.status === 'completed' && p.direction === 'in').reduce((s, p) => s + Number(p.amount), 0);
  const paid = r2(paidOut - refunds);
  const visiblePayments = partyScope ? payments.filter((p) => p.status === 'completed').map((p) => ({ id: p.id, code: p.code, pay_date: p.pay_date, amount: p.amount, mode: p.mode, reference: p.reference, direction: p.direction })) : payments;
  // materials LUÉRIST supplies for each line (names only — no costs, the manufacturer sees this too)
  const compIds = Array.from(new Set(items.flatMap((i) => cleanComponents(i.components).map((x) => x.product_id))));
  if (compIds.length) {
    const names = new Map((await q<any>(`select id, name, shade, size, sku, unit from products where id = any($1)`, [compIds])).map((p) => [p.id, p]));
    for (const i of items) i.components = cleanComponents(i.components).map((x) => ({ ...x, ...(names.get(x.product_id) ? { name: names.get(x.product_id).name, shade: names.get(x.product_id).shade, size: names.get(x.product_id).size, sku: names.get(x.product_id).sku, unit: names.get(x.product_id).unit } : {}) }));
  }
  const materials_status = compIds.length && po.order_type === 'manufacturing' ? await partyMaterials(null, po.party_id, id) : null;
  if (!partyScope) {
    const alloc = await q<any>(
      `select a.source_id as bill_id, sum(a.amount) filter (where a.batch_id is not null) as added, sum(a.remaining) filter (where a.batch_id is null) as waiting
       from cost_allocations a where a.source_type = 'purchase_bill' and a.status = 'active' and a.source_id = any($1) group by a.source_id`,
      [bills.map((b) => b.id)],
    );
    for (const b of bills) { const x = alloc.find((a) => a.bill_id === b.id); b.cost_added = Number(x?.added || 0); b.cost_waiting = Number(x?.waiting || 0); }
  }
  return {
    ...po, items, history: hist, grns, bills, payments: visiblePayments, change_requests: changes, expenses, materials_status,
    paid, pending: r2(Number(po.total) - paid), billed: r2(bills.filter((b) => b.status === 'posted').reduce((s, b) => s + Number(b.total), 0)),
    can_party_set: PARTY_STATUSES[po.status] || [],
  };
}

export async function poAction(ctx: Ctx, id: number, action: string, b: any) {
  return tx(async (c) => {
    const po = await one<any>(`select * from purchase_orders where id = $1 for update`, [id], c);
    if (!po) throw notFound('Order');
    if (action === 'submit') {
      need(ctx, 'purchase_orders', 'submit');
      if (!['draft', 'rejected'].includes(po.status)) throw bad('Only drafts can be submitted');
      await submitPOIn(c, ctx, po, !!b.approve_now);
    } else if (action === 'send') {
      need(ctx, 'purchase_orders', 'edit');
      if (po.status !== 'approved') throw bad('Only approved orders can be sent');
      await c.query(`update purchase_orders set status = 'sent' where id = $1`, [id]);
      await history(c, ctx, id, 'sent', 'Purchase order issued to party');
      await notify(c, await partyUsers(po.party_id, c), {
        category: 'order', title: `New order ${po.code}`, body: `Total ₹${Number(po.total).toLocaleString('en-IN')}`, module: 'purchase_orders',
        record_id: String(id), link: `/portal/orders/${id}`, priority: 'high', action_required: true, dedupe_key: `po-sent:${id}`,
      });
    } else if (action === 'status') {
      const st = b.status;
      if (!PO_STATUSES.includes(st)) throw bad('Unknown status');
      if (['approved', 'pending_approval', 'partially_delivered', 'delivered', 'draft'].includes(st)) throw bad('That status is set automatically (approval / goods receipt)');
      const isParty = ctx.user.party_id && ctx.user.party_id === po.party_id;
      if (isParty) {
        if (!(PARTY_STATUSES[po.status] || []).includes(st)) throw bad(`You can't move the order from ${po.status} to ${st}`);
      } else {
        need(ctx, 'purchase_orders', st === 'cancelled' ? 'cancel' : 'edit');
        if (st === 'cancelled') {
          const pays = await one<any>(`select count(*) as n from payments where against_type='purchase_order' and against_id=$1 and status='completed'`, [id], c);
          if (Number(pays.n) > 0 && !b.confirm_refund) throw bad('Payments exist on this order. Record the refund / settlement (Refunds) and tick confirm to cancel.');
          const ap = await pendingFor('purchase_order', id, c);
          if (ap) await c.query(`update approvals set status = 'cancelled', decided_at = now() where id = $1`, [ap.id]);
        }
        if (st === 'completed' && !['delivered', 'verification_pending', 'partially_delivered'].includes(po.status)) throw bad('Receive the goods (GRN) before completing the order');
      }
      if (['delayed', 'rejected_by_party', 'cancelled', 'on_hold'].includes(st) && !b.note) throw bad('Please add a note explaining this status');
      await c.query(`update purchase_orders set status = $2, updated_at = now() where id = $1`, [id, st]);
      await history(c, ctx, id, st, b.note);
      if (isParty) {
        await notify(c, await usersWithPerm('purchase_orders', 'edit', c), {
          category: 'order', title: `${po.code}: ${st.replace(/_/g, ' ')}`, body: b.note || '', module: 'purchase_orders', record_id: String(id),
          link: `/purchase-orders/${id}`, priority: st === 'delayed' || st === 'rejected_by_party' ? 'high' : 'low', dedupe_key: `po-st:${id}:${st}:${Date.now()}`,
        });
      }
    } else if (action === 'change_request') {
      const isParty = ctx.user.party_id && ctx.user.party_id === po.party_id;
      if (!isParty) need(ctx, 'purchase_orders', 'edit');
      if (!LOCKED_AFTER.includes(po.status)) throw bad('Draft orders can be edited directly');
      if (!b.reason) throw bad('Explain the reason for the change');
      const cr = await one<any>(
        `insert into po_change_requests(po_id, requested_by, requested_by_name, changes, reason) values ($1,$2,$3,$4,$5) returning *`,
        [id, ctx.user.id, ctx.user.full_name, JSON.stringify(b.changes || {}), b.reason],
        c,
      );
      const r = await submitForApproval(c, { ...ctx } as Ctx, {
        type: 'po_change', module: 'purchase_orders', record_type: 'po_change', record_id: cr.id, title: `Change request on ${po.code}`, description: b.reason, amount: null,
      });
      await c.query(`update po_change_requests set approval_id = $2 where id = $1`, [cr.id, r.approval_id || null]);
      await history(c, ctx, id, po.status, `Change requested: ${b.reason}`);
    } else throw bad('Unknown action');
    await audit(ctx, action, 'purchase_orders', 'purchase_order', po.code, { status: po.status }, b, b.note || b.reason || null, c);
    return one(`select * from purchase_orders where id = $1`, [id], c);
  });
}

// ───────────────────────── Goods receipt ─────────────────────────

export async function createGRN(ctx: Ctx, b: any) {
  need(ctx, 'grn', 'create');
  const date = needDate(b.receiving_date || today(), 'receiving date');
  return tx(async (c) => {
    const po = await one<any>(`select * from purchase_orders where id = $1 for update`, [Number(b.po_id)], c);
    if (!po) throw bad('Choose the purchase order');
    if (['draft', 'pending_approval', 'approved', 'cancelled', 'rejected', 'completed'].includes(po.status)) throw bad(`Goods can't be received on an order that is ${po.status.replace(/_/g, ' ')}`);
    const loc = await one<any>(`select * from locations where id = $1`, [Number(b.location_id)], c);
    if (!loc) throw bad('Choose the receiving location');
    const damagedLoc = await one<any>(`select id from locations where type = 'damaged' order by id limit 1`, [], c);
    const code = b.__code || (await nextCode('GRN', c, { fy: true, date }));
    const items = (b.items || []).filter((x: any) => Number(x.received_qty) > 0 || Number(x.dispatched_qty) > 0);
    if (!items.length) throw bad('Enter received quantities');
    let shortage = 0;
    let damaged = 0;
    const grn = await one<any>(
      `insert into grns(code, po_id, party_id, dispatch_date, receiving_date, location_id, status, received_by, transport_details, challan_file_id, notes, created_by)
       values ($1,$2,$3,$4,$5,$6,'pending',$7,$8,$9,$10,$11) returning *`,
      [code, po.id, po.party_id, b.dispatch_date || null, date, loc.id, b.received_by || ctx.user.full_name, b.transport_details || null, b.challan_file_id || null, b.notes || null, ctx.user.id],
      c,
    );
    let value = 0;
    let lostMaterials = 0;
    const before = await orderValueBefore(c, po.id);
    const newBatches: { batch_id: number; weight: number }[] = [];
    for (const it of items) {
      const pi = await one<any>(`select * from po_items where id = $1 and po_id = $2 for update`, [Number(it.po_item_id), po.id], c);
      if (!pi) throw bad('Item does not belong to this order');
      const productId = Number(it.product_id || pi.product_id);
      if (!productId) throw bad(`Link "${pi.product_name}${pi.shade ? ' – ' + pi.shade : ''}" to an inventory product (SKU) before receiving it`);
      const dispatched = Number(it.dispatched_qty || it.received_qty || 0);
      const received = Number(it.received_qty || 0);
      const dmg = Number(it.damaged_qty || 0);
      const accepted = it.accepted_qty !== undefined && it.accepted_qty !== '' ? Number(it.accepted_qty) : r2(received - dmg);
      if (received > dispatched) throw bad(`${pi.product_name}: received cannot exceed dispatched`);
      if (r2(accepted + dmg) > received) throw bad(`${pi.product_name}: accepted + damaged cannot exceed received`);
      const missing = r2(dispatched - received);
      shortage += missing; damaged += dmg;
      if (!pi.product_id) await c.query(`update po_items set product_id = $2 where id = $1`, [pi.id, productId]);
      const conv = Number(pi.unit_price);
      // Materials LUÉRIST supplied (containers, tubes…) are deducted from the manufacturer's site and their cost is added to these units.
      const matValue = po.order_type === 'manufacturing' && !b.skip_materials
        ? await consumeMaterials(c, ctx, { po, item: pi, made: dispatched || received, date, grnId: grn.id, grnCode: code })
        : 0;
      const matPer = accepted > 0 ? matValue / accepted : 0;
      if (accepted <= 0) lostMaterials += matValue;
      const unitCost = Math.round((conv + matPer) * 10000) / 10000;
      // GST-billed and without-GST units are kept in separate batches so stock shows how much of each is left to sell
      const lineGst = !po.gst_applicable ? 0 : pi.gst_qty !== null && pi.gst_qty !== undefined ? Number(pi.gst_qty) : po.gst_taxable !== null && po.gst_taxable !== undefined ? 0 : Number(pi.quantity);
      const gstBefore = await one<any>(
        `select coalesce(sum(gi.gst_qty),0) as q from grn_items gi join grns g on g.id = gi.grn_id where gi.po_item_id = $1 and g.status <> 'reversed' and g.deleted_at is null`, [pi.id], c);
      const gstDefault = Math.max(0, Math.min(accepted, lineGst - Number(gstBefore.q)));
      const gstQty = it.gst_qty !== undefined && it.gst_qty !== null && it.gst_qty !== '' ? Math.min(accepted, Math.max(0, Number(it.gst_qty))) : gstDefault;
      const plainQty = r2(accepted - gstQty);
      const baseNo = it.batch_no ? String(it.batch_no).trim() : code;
      const makeBatch = async (no: string, gst: boolean) => (await one<any>(
        `insert into batches(product_id, batch_no, mfg_date, expiry_date, unit_cost, received_date, po_id, grn_id, gst_billed) values ($1,$2,$3,$4,$5,$6,$7,$8,$9)
         on conflict (product_id, batch_no) do update set expiry_date = coalesce(excluded.expiry_date, batches.expiry_date), unit_cost = case when $10 then excluded.unit_cost else batches.unit_cost end,
           grn_id = case when $10 then excluded.grn_id else batches.grn_id end
         returning id`,
        [productId, no, it.mfg_date || null, it.expiry_date || null, unitCost, date, po.id, grn.id, gst, !it.batch_no],
        c,
      )).id as number;
      const plainBatch = plainQty > 0 || gstQty <= 0 ? await makeBatch(baseNo, false) : null;
      const gstBatch = gstQty > 0 ? await makeBatch(`${baseNo}-GST`, true) : null;
      const batchId = plainBatch ?? gstBatch;
      await c.query(
        `insert into grn_items(grn_id, po_item_id, product_id, batch_id, batch_no, mfg_date, expiry_date, ordered_qty, dispatched_qty, received_qty, accepted_qty, damaged_qty, missing_qty, unit_cost, material_cost, gst_qty, gst_batch_id)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17)`,
        [grn.id, pi.id, productId, batchId, it.batch_no || code, it.mfg_date || null, it.expiry_date || null, pi.quantity, dispatched, received, accepted, dmg, missing, conv, Math.round(matPer * 10000) / 10000, gstQty, plainBatch && gstBatch ? gstBatch : null],
      );
      for (const [bid, n] of [[plainBatch, plainQty], [gstBatch, gstQty]] as [number | null, number][]) {
        if (!bid || !(n > 0)) continue;
        await addMovement(c, ctx, { date, product_id: productId, batch_id: bid, to: loc.id, qty: n, type: 'purchase_receipt', unit_cost: unitCost, ref_module: 'grn', ref_id: grn.id, received_by: b.received_by });
        value += n * conv;
        newBatches.push({ batch_id: bid, weight: n * conv || 0.0001 });
      }
      if (dmg > 0 && damagedLoc) {
        await addMovement(c, ctx, { date, product_id: productId, batch_id: batchId, to: damagedLoc.id, qty: dmg, type: 'damaged_on_receipt', unit_cost: 0, ref_module: 'grn', ref_id: grn.id, reason: 'Damaged on receipt — claim with vendor' });
      }
      await c.query(`update po_items set received_qty = received_qty + $2, accepted_qty = accepted_qty + $3, damaged_qty = damaged_qty + $4 where id = $1`, [pi.id, received, accepted, dmg]);
    }
    value = r2(value);
    lostMaterials = r2(lostMaterials);
    const status = shortage > 0 ? 'short_received' : damaged > 0 ? 'damaged_received' : 'accepted';
    let je: any = null;
    if (value > 0 || lostMaterials > 0) {
      const lines: any[] = [];
      if (value > 0) lines.push({ account_id: await acct('inventory', c), debit: value }, { account_id: await acct('grnb', c), party_id: po.party_id, credit: value });
      // materials used for units that all arrived damaged / missing are a loss
      if (lostMaterials > 0) lines.push({ account_id: await acct('inventory_loss', c), debit: lostMaterials, memo: 'Materials used for units not accepted' }, { account_id: await acct('inventory', c), credit: lostMaterials });
      je = await post(c, ctx, { date, narration: `Goods received ${code} against ${po.code}`, module: 'grn', type: 'grn', id: grn.id, lines });
    }
    await applyWaitingCost(c, po.id, grn.id, before, newBatches);
    await c.query(`update grns set status = $2, journal_entry_id = $3 where id = $1`, [grn.id, status, je?.id || null]);
    const sums = await one<any>(`select sum(quantity) as q, sum(least(accepted_qty, quantity)) as a from po_items where po_id = $1`, [po.id], c);
    const newStatus = Number(sums.a) >= Number(sums.q) - 0.001 ? 'delivered' : 'partially_delivered';
    await c.query(`update purchase_orders set status = $2 where id = $1`, [po.id, newStatus]);
    await history(c, ctx, po.id, newStatus, `${code}: ${status.replace(/_/g, ' ')}${shortage ? ` · shortage ${shortage}` : ''}${damaged ? ` · damaged ${damaged}` : ''}`);
    await audit(ctx, 'create', 'grn', 'grn', code, null, { po: po.code, status, value, shortage, damaged }, null, c);
    if (shortage > 0 || damaged > 0) {
      await notify(c, await usersWithPerm('purchase_orders', 'edit', c), {
        category: 'delivery', title: `${code}: ${shortage ? shortage + ' short' : ''}${shortage && damaged ? ', ' : ''}${damaged ? damaged + ' damaged' : ''}`,
        body: `Against ${po.code}`, module: 'grn', record_id: String(grn.id), link: `/purchase-orders/${po.id}`, priority: 'high', dedupe_key: `grn:${grn.id}`,
      });
    }
    return { ...grn, status, value, shortage, damaged, txn_no: je?.txn_no };
  });
}

export async function listGRNs(ctx: Ctx, f: any) {
  need(ctx, 'grn', 'view');
  return q<any>(
    `select g.*, po.code as po_code, p.name as party_name, l.name as location_name,
       (select sum(received_qty) from grn_items i where i.grn_id = g.id) as received, (select sum(accepted_qty) from grn_items i where i.grn_id = g.id) as accepted,
       (select sum(missing_qty) from grn_items i where i.grn_id = g.id) as missing, (select sum(damaged_qty) from grn_items i where i.grn_id = g.id) as damaged
     from grns g left join purchase_orders po on po.id = g.po_id left join parties p on p.id = g.party_id left join locations l on l.id = g.location_id
     where g.deleted_at is null and ($1::int is null or g.po_id = $1) order by g.id desc limit 500`,
    [f.po_id ? Number(f.po_id) : null],
  );
}

export async function getGRN(ctx: Ctx, id: number) {
  need(ctx, 'grn', 'view');
  const g = await one<any>(
    `select g.*, po.code as po_code, p.name as party_name, l.name as location_name, je.txn_no from grns g left join purchase_orders po on po.id = g.po_id
     left join parties p on p.id = g.party_id left join locations l on l.id = g.location_id left join journal_entries je on je.id = g.journal_entry_id where g.id = $1`,
    [id],
  );
  if (!g) throw notFound('GRN');
  g.items = await q<any>(`select i.*, p.sku, p.name, p.shade from grn_items i join products p on p.id = i.product_id where i.grn_id = $1 order by i.id`, [id]);
  return g;
}

// ───────────────────────── Purchase bills (vendor invoices) ─────────────────────────

export async function createPurchaseBill(ctx: Ctx, b: any) {
  need(ctx, 'billing', 'create');
  const date = needDate(b.bill_date, 'bill date');
  if (!b.bill_no) throw bad("Enter the vendor's invoice number");
  return tx(async (c) => {
    let po: any = null;
    if (b.po_id) po = await one<any>(`select * from purchase_orders where id = $1`, [Number(b.po_id)], c);
    const partyId = po?.party_id || Number(b.party_id);
    if (!partyId) throw bad('Choose the vendor');
    const goods = money(b.goods_value || 0, 'goods value', true);
    const other = money(b.other_charges || 0, 'other charges', true);
    const gst = money(b.gst_amount || 0, 'GST', true);
    const total = r2(goods + other + gst);
    // GST claimable as input tax credit (ITC); the part that can't be claimed becomes part of the stock's cost
    const itc = b.itc_percent !== undefined && b.itc_percent !== null && b.itc_percent !== '' ? itcOf(b.itc_percent) : po ? Number(po.itc_percent ?? 100) : 100;
    const claimable = r2((gst * itc) / 100);
    const notClaimable = r2(gst - claimable);
    if (total <= 0) throw bad('Bill amount is required');
    const dup = await one<any>(`select code from purchase_bills where party_id = $1 and lower(bill_no) = lower($2) and status = 'posted'`, [partyId, b.bill_no], c);
    if (dup) throw bad(`Duplicate: this vendor bill is already recorded as ${dup.code}`);
    const code = b.__code || (await nextCode('PB', c, { fy: true, date }));
    const bill = await one<any>(
      `insert into purchase_bills(code, po_id, party_id, bill_no, bill_date, goods_value, other_charges, gst_amount, total, file_id, notes, created_by, itc_percent, gst_rate, cost_targets)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15) returning *`,
      [code, po?.id || null, partyId, b.bill_no, date, goods, other, gst, total, b.file_id || null, b.notes || null, ctx.user.id, itc, b.gst_rate ? Number(b.gst_rate) : po?.gst_applicable ? Number(po.gst_rate) : null,
        Array.isArray(b.cost_targets) && b.cost_targets.length ? JSON.stringify(b.cost_targets.map((t: any) => ({ product_id: Number(t.product_id), amount: r2(t.amount) }))) : null],
      c,
    );
    // other charges (freight, printing, barcodes…) become part of the stock's unit cost
    const toStock = r2(other + notClaimable);
    const cost = await applyBillCost(c, { id: bill.id, po_id: po?.id || null, other: toStock, targets: b.cost_targets && notClaimable > 0 ? scaleTargets(b.cost_targets, other, toStock) : b.cost_targets });
    const lines: any[] = [{ account_id: await acct('ap', c), party_id: partyId, credit: total }];
    if (goods > 0) lines.push({ account_id: await acct('grnb', c), party_id: partyId, debit: goods, memo: 'Goods received (billed)' });
    if (r2(toStock - cost.to_cogs) > 0) lines.push({ account_id: await acct('inventory', c), debit: r2(toStock - cost.to_cogs), memo: notClaimable > 0 ? 'Other charges + GST not claimable, added to stock' : 'Landed cost / other charges added to stock' });
    if (cost.to_cogs > 0) lines.push({ account_id: await acct('cogs', c), debit: cost.to_cogs, memo: 'Landed cost on units already sold / used' });
    if (claimable > 0) lines.push({ account_id: await acct('gst_input', c), debit: claimable, memo: `GST input (claimable ${itc}%)` });
    const je = await post(c, ctx, { date, narration: `Vendor bill ${b.bill_no} (${code})${po ? ' for ' + po.code : ''}`, module: 'billing', type: 'purchase_bill', id: bill.id, lines });
    await c.query(`update purchase_bills set journal_entry_id = $2 where id = $1`, [bill.id, je.id]);
    if (po) await history(c, ctx, po.id, po.status, `Vendor bill ${b.bill_no} recorded (₹${total})`);
    await audit(ctx, 'create', 'billing', 'purchase_bill', code, null, bill, null, c);
    return { ...bill, txn_no: je.txn_no };
  });
}

export async function cancelPurchaseBill(ctx: Ctx, id: number, reason: string) {
  need(ctx, 'billing', 'cancel');
  return tx(async (c) => {
    const bill = await one<any>(`select * from purchase_bills where id = $1 for update`, [id], c);
    if (!bill || bill.status !== 'posted') throw bad('Bill not found or already cancelled');
    await reverse(c, ctx, bill.journal_entry_id, reason);
    await revertSourceCost(c, ctx, 'purchase_bill', id, today());
    await c.query(`update purchase_bills set status = 'cancelled', bill_no = bill_no || '~v' || id where id = $1`, [id]);
    return { ok: true };
  });
}

export async function listPurchaseBills(ctx: Ctx, f: any) {
  need(ctx, 'billing', 'view');
  return q<any>(
    `select b.*, p.name as party_name, po.code as po_code, je.txn_no from purchase_bills b join parties p on p.id = b.party_id
     left join purchase_orders po on po.id = b.po_id left join journal_entries je on je.id = b.journal_entry_id where b.deleted_at is null order by b.id desc limit 500`,
  );
}

export { paidAgainst };

/** Claimable share of GST (input tax credit) as a percentage, 0–100. */
export function itcOf(v: any) {
  const n = v === undefined || v === null || v === '' ? 100 : Number(v);
  if (!(n >= 0 && n <= 100)) throw bad('GST claimable % must be between 0 and 100');
  return n;
}

/** Explicit cost targets add up to the other charges; when non-claimable GST is added too, scale them up proportionally. */
function scaleTargets(targets: any[], from: number, to: number) {
  if (!(from > 0)) return targets;
  const f = to / from;
  const out = targets.map((t: any) => ({ ...t, amount: r2(Number(t.amount) * f) }));
  const diff = r2(to - out.reduce((s, t) => s + t.amount, 0));
  if (out.length) out[out.length - 1].amount = r2(out[out.length - 1].amount + diff);
  return out;
}
