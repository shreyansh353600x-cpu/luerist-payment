import { q, one, tx, bad, notFound, forbidden, Q } from '../db';
import { Ctx, audit, need, can } from '../auth';
import { nextCode, r2, money, needDate, today } from '../util';
import { post, reverse, acct } from '../ledger';
import { registerApproval, submitForApproval, pendingFor } from '../approvals';
import { notify, partyUsers, usersWithPerm } from '../notify';
import { addMovement } from './inventory';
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
    return { ...it, quantity: qty, unit_price: price, amount: r2(qty * price) };
  });
  if (!items.length) throw bad('Add at least one product line');
  const extras = (b.extra_charges || []).filter((x: any) => Number(x.amount) > 0).map((x: any) => ({ label: x.label || 'Additional charge', amount: r2(x.amount) }));
  const shipping = r2(b.shipping_charges || 0);
  const subtotal = r2(items.reduce((s: number, i: any) => s + i.amount, 0) + extras.reduce((s: number, x: any) => s + x.amount, 0) + shipping);
  const gstApplicable = !!b.gst_applicable;
  const rate = gstApplicable ? Number(b.gst_rate || 0) : 0;
  const gst = gstApplicable ? r2((subtotal * rate) / 100) : 0;
  return { items, extras, shipping, subtotal, gstApplicable, rate, gst, total: r2(subtotal + gst) };
}

async function history(c: Q, ctx: Ctx, poId: number, status: string, note?: string) {
  await c.query(`insert into po_status_history(po_id, status, note, by_user, by_name) values ($1,$2,$3,$4,$5)`, [poId, status, note || null, ctx.user.id, ctx.user.full_name]);
}

async function writeItems(c: Q, poId: number, items: any[]) {
  await c.query(`delete from po_items where po_id = $1`, [poId]);
  for (const it of items) {
    await c.query(
      `insert into po_items(po_id, product_id, product_name, category, sku, variant, shade, size, unit, description, moq, quantity, unit_price, amount, cost_parts)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)`,
      [poId, it.product_id || null, it.product_name, it.category || null, it.sku || null, it.variant || null, it.shade || null, it.size || null, it.unit || 'pcs',
        it.description || null, it.moq || null, it.quantity, it.unit_price, it.amount, JSON.stringify(it.cost_parts || {})],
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
      `insert into purchase_orders(code, order_type, party_id, status, materials, cost_breakdown, extra_charges, shipping_charges, subtotal, gst_applicable, gst_rate, gst_amount, total, advance_amount, documents, created_by${keys.map((k) => ',' + k).join('')})
       values ($1,$2,$3,'draft',$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15${keys.map((_, i) => `,$${i + 16}`).join('')}) returning *`,
      [code, type, party.id, JSON.stringify(b.materials || []), JSON.stringify(b.cost_breakdown || {}), JSON.stringify(t.extras), t.shipping, t.subtotal, t.gstApplicable, t.rate, t.gst, t.total,
        r2(b.advance_amount || 0), b.documents || [], ctx.user.id, ...keys.map((k) => vals[k])],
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
    await c.query(`update purchase_orders set status = 'approved', approved_by = $2, approved_at = now() where id = $1`, [po.id, ctx.user.id]);
    await history(c, ctx, po.id, 'approved', 'Approved');
  },
  async onReject(c, ctx, a, status) {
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
      gst_applicable: po.gst_applicable, gst_rate: po.gst_rate, allow_below_moq: true,
    });
    for (const it of t.items) await c.query(`update po_items set quantity = $2, unit_price = $3, amount = $4 where id = $1`, [it.id, it.quantity, it.unit_price, it.amount]);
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

export async function updatePO(ctx: Ctx, id: number, b: any) {
  need(ctx, 'purchase_orders', 'edit');
  return tx(async (c) => {
    const po = await one<any>(`select * from purchase_orders where id = $1 for update`, [id], c);
    if (!po) throw notFound('Order');
    if (!['draft', 'rejected'].includes(po.status)) {
      // after approval only non-commercial details can change directly
      const safe = ['representative', 'representative_contact', 'production_start', 'expected_completion', 'expected_dispatch', 'delivery_location', 'notes', 'documents'];
      const bad_ = Object.keys(b).filter((k) => !safe.includes(k) && !['submit', 'approve_now'].includes(k));
      if (bad_.length) throw bad('This order is approved. Price, quantity, products and payment terms can only change through a change request.');
      const sets = Object.keys(b).filter((k) => safe.includes(k));
      const row = await one<any>(`update purchase_orders set ${sets.map((k, i) => `${k} = $${i + 2}`).join(', ')}, updated_at = now() where id = $1 returning *`, [id, ...sets.map((k) => (b[k] === '' ? null : b[k]))], c);
      await audit(ctx, 'update', 'purchase_orders', 'purchase_order', po.code, po, row, null, c);
      return row;
    }
    const t = computeTotals(b);
    const vals: any = {};
    for (const k of HEAD) if (k in b) vals[k] = b[k] === '' ? null : b[k];
    const keys = Object.keys(vals);
    const row = await one<any>(
      `update purchase_orders set party_id = $2, materials = $3, cost_breakdown = $4, extra_charges = $5, shipping_charges = $6, subtotal = $7, gst_applicable = $8, gst_rate = $9,
         gst_amount = $10, total = $11, advance_amount = $12, documents = $13, status = 'draft', updated_at = now()${keys.map((k, i) => `, ${k} = $${i + 14}`).join('')} where id = $1 returning *`,
      [id, Number(b.party_id || po.party_id), JSON.stringify(b.materials || po.materials), JSON.stringify(b.cost_breakdown || po.cost_breakdown), JSON.stringify(t.extras), t.shipping, t.subtotal,
        t.gstApplicable, t.rate, t.gst, t.total, r2(b.advance_amount || 0), b.documents || po.documents, ...keys.map((k) => vals[k])],
      c,
    );
    await writeItems(c, id, t.items);
    await audit(ctx, 'update', 'purchase_orders', 'purchase_order', po.code, po, row, null, c);
    if (b.submit) await submitPOIn(c, ctx, row, !!b.approve_now);
    return one(`select * from purchase_orders where id = $1`, [id], c);
  });
}

export async function listPOs(ctx: Ctx, f: any, partyScope?: number) {
  if (!partyScope) need(ctx, 'purchase_orders', 'view');
  const params: any[] = [];
  const w: string[] = [];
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
  if (!po) throw notFound('Order');
  if (partyScope) {
    if (po.party_id !== partyScope || ['draft', 'pending_approval', 'approved', 'rejected'].includes(po.status)) throw forbidden('This order is not available to you');
  } else need(ctx, 'purchase_orders', 'view');
  const [items, hist, grns, bills, payments, changes, expenses] = await Promise.all([
    q<any>(`select * from po_items where po_id = $1 order by id`, [id]),
    q<any>(`select * from po_status_history where po_id = $1 order by id`, [id]),
    q<any>(`select g.*, l.name as location_name from grns g left join locations l on l.id = g.location_id where g.po_id = $1 order by g.id`, [id]),
    q<any>(`select * from purchase_bills where po_id = $1 order by id`, [id]),
    q<any>(`select pm.*, a.name as account_name, wh.name as assigned_name from payments pm left join accounts a on a.id = pm.account_id left join parties wh on wh.id = pm.assigned_to_party where against_type = 'purchase_order' and against_id = $1 order by id`, [id]),
    q<any>(`select * from po_change_requests where po_id = $1 order by id desc`, [id]),
    partyScope ? Promise.resolve([]) : q<any>(`select id, code, category, title, total, status, payment_status, details from expenses where purchase_order_id = $1 or (related_module = 'purchase_orders' and related_id = $1) order by id`, [id]),
  ]);
  const paidOut = payments.filter((p) => p.status === 'completed' && p.direction === 'out').reduce((s, p) => s + Number(p.amount), 0);
  const refunds = payments.filter((p) => p.status === 'completed' && p.direction === 'in').reduce((s, p) => s + Number(p.amount), 0);
  const paid = r2(paidOut - refunds);
  const visiblePayments = partyScope ? payments.filter((p) => p.status === 'completed').map((p) => ({ id: p.id, code: p.code, pay_date: p.pay_date, amount: p.amount, mode: p.mode, reference: p.reference, direction: p.direction })) : payments;
  return {
    ...po, items, history: hist, grns, bills, payments: visiblePayments, change_requests: changes, expenses,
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
    const code = await nextCode('GRN', c, { fy: true, date });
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
      const unitCost = Number(pi.unit_price);
      let batchId: number | null = null;
      if (it.batch_no) {
        const bt = await one<any>(
          `insert into batches(product_id, batch_no, mfg_date, expiry_date, unit_cost, received_date, po_id, grn_id) values ($1,$2,$3,$4,$5,$6,$7,$8)
           on conflict (product_id, batch_no) do update set expiry_date = coalesce(excluded.expiry_date, batches.expiry_date) returning id`,
          [productId, String(it.batch_no).trim(), it.mfg_date || null, it.expiry_date || null, unitCost, date, po.id, grn.id],
          c,
        );
        batchId = bt.id;
      } else {
        const bt = await one<any>(
          `insert into batches(product_id, batch_no, unit_cost, received_date, po_id, grn_id) values ($1,$2,$3,$4,$5,$6) on conflict (product_id, batch_no) do update set unit_cost = excluded.unit_cost returning id`,
          [productId, `${code}`, unitCost, date, po.id, grn.id],
          c,
        );
        batchId = bt.id;
      }
      await c.query(
        `insert into grn_items(grn_id, po_item_id, product_id, batch_id, batch_no, mfg_date, expiry_date, ordered_qty, dispatched_qty, received_qty, accepted_qty, damaged_qty, missing_qty, unit_cost)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)`,
        [grn.id, pi.id, productId, batchId, it.batch_no || code, it.mfg_date || null, it.expiry_date || null, pi.quantity, dispatched, received, accepted, dmg, missing, unitCost],
      );
      if (accepted > 0) {
        await addMovement(c, ctx, { date, product_id: productId, batch_id: batchId, to: loc.id, qty: accepted, type: 'purchase_receipt', unit_cost: unitCost, ref_module: 'grn', ref_id: grn.id, received_by: b.received_by });
        value += accepted * unitCost;
      }
      if (dmg > 0 && damagedLoc) {
        await addMovement(c, ctx, { date, product_id: productId, batch_id: batchId, to: damagedLoc.id, qty: dmg, type: 'damaged_on_receipt', unit_cost: 0, ref_module: 'grn', ref_id: grn.id, reason: 'Damaged on receipt — claim with vendor' });
      }
      await c.query(`update po_items set received_qty = received_qty + $2, accepted_qty = accepted_qty + $3, damaged_qty = damaged_qty + $4 where id = $1`, [pi.id, received, accepted, dmg]);
    }
    value = r2(value);
    const status = shortage > 0 ? 'short_received' : damaged > 0 ? 'damaged_received' : 'accepted';
    let je: any = null;
    if (value > 0) {
      je = await post(c, ctx, {
        date, narration: `Goods received ${code} against ${po.code}`, module: 'grn', type: 'grn', id: grn.id,
        lines: [{ account_id: await acct('inventory', c), debit: value }, { account_id: await acct('grnb', c), party_id: po.party_id, credit: value }],
      });
    }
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
     where ($1::int is null or g.po_id = $1) order by g.id desc limit 500`,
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
    if (total <= 0) throw bad('Bill amount is required');
    const dup = await one<any>(`select code from purchase_bills where party_id = $1 and lower(bill_no) = lower($2) and status = 'posted'`, [partyId, b.bill_no], c);
    if (dup) throw bad(`Duplicate: this vendor bill is already recorded as ${dup.code}`);
    const code = await nextCode('PB', c, { fy: true, date });
    const bill = await one<any>(
      `insert into purchase_bills(code, po_id, party_id, bill_no, bill_date, goods_value, other_charges, gst_amount, total, file_id, notes, created_by)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) returning *`,
      [code, po?.id || null, partyId, b.bill_no, date, goods, other, gst, total, b.file_id || null, b.notes || null, ctx.user.id],
      c,
    );
    const lines: any[] = [{ account_id: await acct('ap', c), party_id: partyId, credit: total }];
    if (goods > 0) lines.push({ account_id: await acct('grnb', c), party_id: partyId, debit: goods, memo: 'Goods received (billed)' });
    if (other > 0) lines.push({ account_id: await acct('inventory', c), debit: other, memo: 'Landed cost / other charges' });
    if (gst > 0) lines.push({ account_id: await acct('gst_input', c), debit: gst, memo: 'GST input' });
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
    await c.query(`update purchase_bills set status = 'cancelled' where id = $1`, [id]);
    return { ok: true };
  });
}

export async function listPurchaseBills(ctx: Ctx, f: any) {
  need(ctx, 'billing', 'view');
  return q<any>(
    `select b.*, p.name as party_name, po.code as po_code, je.txn_no from purchase_bills b join parties p on p.id = b.party_id
     left join purchase_orders po on po.id = b.po_id left join journal_entries je on je.id = b.journal_entry_id order by b.id desc limit 500`,
  );
}

export { paidAgainst };
