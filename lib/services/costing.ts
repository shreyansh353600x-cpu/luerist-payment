import { q, one, bad, Q } from '../db';
import { Ctx } from '../auth';
import { r2 } from '../util';
import { addMovement } from './inventory';
import { post, acct } from '../ledger';

/*
 * Costing rules
 * ─────────────
 * 1. Landed cost. Freight, printing, barcodes and other charges on a vendor bill are added to the cost of the stock they belong to:
 *    – a bill against an order: spread over the goods received on that order (by value). The share for goods not received yet waits on the
 *      order and is added when those goods arrive (in proportion to the value that arrives).
 *    – a bill with explicit targets (e.g. a printer's bill for containers bought from someone else): each amount goes onto that product's stock.
 *    The part that belongs to units already sold / used goes to Cost of Goods Sold, so the stock value always equals the units still held.
 * 2. Materials supplied to a manufacturer. Containers, tubes etc. sent to a manufacturer's site stay LUÉRIST stock there. When finished goods
 *    from that manufacturer are received, the materials for every unit they made are deducted from their site and the material cost is added
 *    to the finished goods' unit cost (manufacturer's rate + materials + landed charges).
 */

const IN_TYPES = ['purchase_receipt', 'opening_stock', 'production_receipt', 'adjust_in'];

/** Units that came into the books in a batch, and how many of them are still held (excluding units that arrived damaged). */
export async function batchUnits(c: Q, batchId: number) {
  const r = await one<any>(
    `select
       coalesce((select sum(qty) from stock_movements where batch_id = $1 and status = 'completed' and from_location_id is null and movement_type = any($2)),0) as received,
       coalesce((select sum(qty) from stock_balances where batch_id = $1),0)
         - coalesce((select sum(qty) from stock_movements where batch_id = $1 and status = 'completed' and movement_type = 'damaged_on_receipt'),0) as held`,
    [batchId, IN_TYPES],
    c,
  );
  const received = Number(r.received);
  return { received, held: Math.min(received, Math.max(0, Number(r.held))) };
}

type Meta = { source_type: string; source_id: number; po_id?: number | null; grn_id?: number | null };

/** Adds `amount` onto the unit cost of the given batches, split by weight. Returns the part that belongs to units already gone. */
export async function spreadCost(c: Q, amount: number, targets: { batch_id: number; weight: number }[], meta: Meta) {
  amount = r2(amount);
  const list: any[] = [];
  for (const t of targets) {
    if (!(t.weight > 0)) continue;
    const u = await batchUnits(c, t.batch_id);
    if (u.received > 0) list.push({ ...t, ...u });
  }
  const tw = list.reduce((s, t) => s + t.weight, 0);
  if (!(amount > 0) || !(tw > 0)) return { applied: 0, to_cogs: 0 };
  let left = amount;
  let toCogs = 0;
  for (let i = 0; i < list.length; i++) {
    const t = list[i];
    const share = i === list.length - 1 ? r2(left) : r2((amount * t.weight) / tw);
    left = r2(left - share);
    if (!share) continue;
    const perUnit = share / t.received;
    const gone = r2((share * (t.received - t.held)) / t.received);
    toCogs = r2(toCogs + gone);
    const b = await one<any>(`update batches set unit_cost = unit_cost + $2 where id = $1 returning product_id, unit_cost`, [t.batch_id, perUnit], c);
    await c.query(`update products set base_cost = $2 where id = $1`, [b.product_id, b.unit_cost]);
    await c.query(
      `insert into cost_allocations(source_type, source_id, po_id, batch_id, grn_id, amount, per_unit, to_cogs) values ($1,$2,$3,$4,$5,$6,$7,$8)`,
      [meta.source_type, meta.source_id, meta.po_id || null, t.batch_id, meta.grn_id || null, share, perUnit, gone],
    );
  }
  return { applied: amount, to_cogs: toCogs };
}

/** Batches received on an order (not reversed), weighted by the value received. */
async function orderBatches(c: Q, poId: number) {
  const rows = await q<any>(
    `select m.batch_id, sum(m.qty * coalesce((select gi.unit_cost from grn_items gi where gi.grn_id = g.id and gi.product_id = m.product_id limit 1), m.unit_cost)) as w
     from stock_movements m join grns g on g.id = m.ref_id
     where m.ref_module = 'grn' and m.movement_type = 'purchase_receipt' and m.status = 'completed' and m.batch_id is not null
       and g.po_id = $1 and g.status <> 'reversed' and g.deleted_at is null group by m.batch_id`,
    [poId],
    c,
  );
  return rows.map((r) => ({ batch_id: r.batch_id, weight: Number(r.w) || 0.0001 }));
}

/** Value of an order's goods and how much of it has been received. */
async function orderValue(c: Q, poId: number) {
  const r = await one<any>(
    `select coalesce(sum(quantity * unit_price),0) as total, coalesce(sum(least(accepted_qty, quantity) * unit_price),0) as received from po_items where po_id = $1`,
    [poId],
    c,
  );
  return { total: Number(r.total), received: Number(r.received) };
}

/** Batches of a product that still have stock (anywhere), weighted by units held. */
async function productBatches(c: Q, productId: number) {
  const rows = await q<any>(`select batch_id, sum(qty) as qty from stock_balances where product_id = $1 and batch_id is not null group by batch_id having sum(qty) > 0`, [productId], c);
  return rows.map((r) => ({ batch_id: r.batch_id, weight: Number(r.qty) }));
}

/**
 * Plans and applies a bill's landed cost (other charges). Returns the amount that has to be booked to Cost of Goods Sold
 * instead of stock (units already gone), so the caller can split the journal lines.
 */
export async function applyBillCost(c: Q, bill: { id: number; po_id: number | null; other: number; targets?: any[] | null; source_type?: string }) {
  const amount = r2(bill.other);
  if (!(amount > 0)) return { to_cogs: 0, waiting: 0 };
  const sourceType = bill.source_type || 'purchase_bill';
  const meta = { source_type: sourceType, source_id: bill.id, po_id: bill.po_id };
  const targets = (bill.targets || []).filter((t: any) => Number(t.product_id) && Number(t.amount) > 0);
  if (targets.length) {
    const sum = r2(targets.reduce((s: number, t: any) => s + Number(t.amount), 0));
    if (Math.abs(sum - amount) > 0.5) throw bad(`The amounts added to stock cost (₹${sum}) must add up to the other charges (₹${amount})`);
    let toCogs = 0;
    for (const t of targets) {
      const bt = await productBatches(c, Number(t.product_id));
      if (!bt.length) {
        const p = await one<any>(`select name, sku from products where id = $1`, [Number(t.product_id)], c);
        throw bad(`${p?.name || 'That product'} (${p?.sku || '?'}) has no stock to add this cost to`);
      }
      const r = await spreadCost(c, Number(t.amount), bt, meta);
      toCogs = r2(toCogs + r.to_cogs);
    }
    return { to_cogs: toCogs, waiting: 0 };
  }
  if (!bill.po_id) return { to_cogs: 0, waiting: 0 };
  const v = await orderValue(c, bill.po_id);
  const share = v.total > 0 ? Math.min(1, v.received / v.total) : 0;
  const now = r2(amount * share);
  let toCogs = 0;
  let applied = 0;
  if (now > 0) {
    const bt = await orderBatches(c, bill.po_id);
    if (bt.length) { const r = await spreadCost(c, now, bt, meta); toCogs = r.to_cogs; applied = r.applied; }
  }
  const waiting = r2(amount - applied);
  if (waiting > 0) {
    await c.query(`insert into cost_allocations(source_type, source_id, po_id, amount, remaining) values ($4,$1,$2,$3,$3)`, [bill.id, bill.po_id, waiting, sourceType]);
  }
  return { to_cogs: toCogs, waiting };
}

/** When goods arrive on an order, charges already billed for it are added to the new batches (in proportion to the value arriving). */
export async function applyWaitingCost(c: Q, poId: number, grnId: number, valueBefore: { total: number; received: number }, newBatches: { batch_id: number; weight: number }[]) {
  const waiting = await q<any>(`select * from cost_allocations where po_id = $1 and batch_id is null and status = 'active' and remaining > 0 order by id`, [poId], c);
  if (!waiting.length || !newBatches.length) return;
  const arriving = newBatches.reduce((s, b) => s + b.weight, 0);
  const openValue = Math.max(0, valueBefore.total - valueBefore.received);
  const fraction = openValue > 0 ? Math.min(1, arriving / openValue) : 1;
  for (const w of waiting) {
    const part = r2(Number(w.remaining) * fraction);
    if (!(part > 0)) continue;
    await spreadCost(c, part, newBatches, { source_type: w.source_type, source_id: w.source_id, po_id: poId, grn_id: grnId });
    await c.query(`update cost_allocations set remaining = remaining - $2 where id = $1`, [w.id, part]);
  }
}

export async function orderValueBefore(c: Q, poId: number) {
  return orderValue(c, poId);
}

/**
 * Takes a bill's cost back off the stock (bill cancelled, deleted or edited). The bill's journal reversal takes the full amount out of the books;
 * units that left a batch after the cost was added (sold, or used to make other goods) carried their share with them, so that share is
 * corrected through Cost of Goods Sold and the stock value keeps matching the books.
 */
export async function revertSourceCost(c: Q, ctx: Ctx, sourceType: string, sourceId: number, date: string) {
  const rows = await q<any>(`select * from cost_allocations where source_type = $1 and source_id = $2 and status = 'active'`, [sourceType, sourceId], c);
  let carried = 0;
  for (const r of rows) {
    if (!r.batch_id) continue;
    const u = await batchUnits(c, r.batch_id);
    if (u.received > 0) carried = r2(carried + (Number(r.amount) * (u.received - u.held)) / u.received - Number(r.to_cogs));
    const b = await one<any>(`update batches set unit_cost = greatest(unit_cost - $2, 0) where id = $1 returning product_id, unit_cost`, [r.batch_id, r.per_unit], c);
    if (b) await c.query(`update products set base_cost = $2 where id = $1`, [b.product_id, b.unit_cost]);
  }
  await c.query(`update cost_allocations set status = 'reverted' where source_type = $1 and source_id = $2 and status = 'active'`, [sourceType, sourceId]);
  if (Math.abs(carried) >= 0.01) {
    const inv = await acct('inventory', c), cogs = await acct('cogs', c);
    await post(c, ctx, {
      date, narration: `Cost removed from goods already sold / used (${sourceType.replace(/_/g, ' ')} #${sourceId})`, module: 'inventory', type: 'cost_adjustment', id: sourceId,
      lines: carried > 0 ? [{ account_id: inv, debit: carried }, { account_id: cogs, credit: carried }] : [{ account_id: cogs, debit: -carried }, { account_id: inv, credit: -carried }],
    });
  }
}

/** A goods receipt was removed: charges that sat on its goods go back to waiting on the order (and come back if the goods are received again). */
export async function revertGRNCost(c: Q, grnId: number, poId: number | null) {
  const rows = await q<any>(
    `select a.* from cost_allocations a where a.status = 'active' and a.batch_id is not null
       and (a.grn_id = $1 or a.batch_id in (select batch_id from stock_movements where ref_module = 'grn' and ref_id = $1 and movement_type = 'purchase_receipt' and batch_id is not null))`,
    [grnId],
    c,
  );
  for (const r of rows) {
    await c.query(`update batches set unit_cost = greatest(unit_cost - $2, 0) where id = $1`, [r.batch_id, r.per_unit]);
    await c.query(`update cost_allocations set status = 'reverted' where id = $1`, [r.id]);
    const back = r2(Number(r.amount) - Number(r.to_cogs));
    if (!(back > 0)) continue;
    const w = await one<any>(
      `select id from cost_allocations where source_type = $1 and source_id = $2 and batch_id is null and status = 'active' and po_id is not distinct from $3 order by id limit 1`,
      [r.source_type, r.source_id, poId],
      c,
    );
    if (w) await c.query(`update cost_allocations set remaining = remaining + $2, amount = greatest(amount, remaining + $2) where id = $1`, [w.id, back]);
    else await c.query(`insert into cost_allocations(source_type, source_id, po_id, amount, remaining) values ($1,$2,$3,$4,$4)`, [r.source_type, r.source_id, poId, back]);
  }
}

// ───────────────────────── materials at a manufacturer ─────────────────────────

/** Stock locations that belong to a contact (their factory / workshop). */
export async function siteLocations(c: Q, partyId: number) {
  return q<any>(`select id, name, address from locations where party_id = $1 and active order by id`, [partyId], c);
}

export function cleanComponents(list: any): { product_id: number; qty: number }[] {
  const arr = Array.isArray(list) ? list : [];
  return arr.map((x: any) => ({ product_id: Number(x.product_id), qty: Number(x.qty) })).filter((x) => x.product_id > 0 && x.qty > 0);
}

/**
 * Deducts the materials used for `made` units of an order line from the manufacturer's site(s). Returns the material value used.
 * Oldest batch first; throws a clear message if the manufacturer doesn't have enough.
 */
export async function consumeMaterials(c: Q, ctx: Ctx, o: { po: any; item: any; made: number; date: string; grnId: number; grnCode: string }) {
  const comps = cleanComponents(o.item.components);
  if (!comps.length || !(o.made > 0)) return 0;
  const party = await one<any>(`select name from parties where id = $1`, [o.po.party_id], c);
  const sites = await siteLocations(c, o.po.party_id);
  if (!sites.length) {
    throw bad(`${party.name} has no stock location yet, so the materials you sent them can't be deducted. Add one under Inventory → Locations (type "At manufacturer", linked to ${party.name}), or tick "Don't deduct our materials".`);
  }
  const siteIds = sites.map((s) => s.id);
  let value = 0;
  for (const comp of comps) {
    const need = r2(o.made * comp.qty);
    await c.query(`select pg_advisory_xact_lock(7100000 + $1)`, [comp.product_id]);
    const rows = await q<any>(
      `select b.batch_id, b.location_id, b.qty, coalesce(bt.unit_cost, p.base_cost) as unit_cost from stock_balances b join products p on p.id = b.product_id
       left join batches bt on bt.id = b.batch_id where b.product_id = $1 and b.location_id = any($2) and b.qty > 0 order by bt.received_date nulls last, bt.id`,
      [comp.product_id, siteIds],
      c,
    );
    const have = r2(rows.reduce((s, r) => s + Number(r.qty), 0));
    if (have + 0.001 < need) {
      const p = await one<any>(`select name, shade, sku from products where id = $1`, [comp.product_id], c);
      throw bad(`${party.name} needs ${need} × ${p.name}${p.shade ? ' – ' + p.shade : ''} for ${o.made} units of ${o.item.product_name}${o.item.shade ? ' – ' + o.item.shade : ''}, but only ${have} are recorded at their location. Record the materials you sent (Inventory → Transfer), or tick "Don't deduct our materials".`);
    }
    let left = need;
    for (const r of rows) {
      if (left <= 0) break;
      const take = Math.min(left, Number(r.qty));
      await addMovement(c, ctx, {
        date: o.date, product_id: comp.product_id, batch_id: r.batch_id, from: r.location_id, qty: take, type: 'production_consumption', unit_cost: Number(r.unit_cost),
        ref_module: 'grn', ref_id: o.grnId, reason: `Used for ${o.item.product_name}${o.item.shade ? ' – ' + o.item.shade : ''} (${o.grnCode})`,
      });
      value += take * Number(r.unit_cost);
      left = r2(left - take);
    }
  }
  return r2(value);
}

/**
 * What LUÉRIST's materials look like at a contact's site(s): sent, used, moved out, in hand, and what open orders still need.
 * Quantities only — no costs (this is shown in the manufacturer's portal too).
 */
export async function partyMaterials(c: Q | null, partyId: number, poId?: number) {
  const sites = await siteLocations(c as any, partyId);
  const siteIds = sites.map((s) => s.id);
  const stock = siteIds.length
    ? await q<any>(
        `select p.id as product_id, p.name, p.shade, p.size, p.unit, p.sku,
           coalesce(sum(m.qty) filter (where m.to_location_id = any($1)),0) as received,
           coalesce(sum(m.qty) filter (where m.from_location_id = any($1) and m.movement_type = 'production_consumption'),0) as used,
           coalesce(sum(m.qty) filter (where m.from_location_id = any($1) and m.movement_type <> 'production_consumption'),0) as moved_out
         from stock_movements m join products p on p.id = m.product_id
         where m.status = 'completed' and (m.to_location_id = any($1) or m.from_location_id = any($1))
         group by p.id order by p.name, p.shade`,
        [siteIds],
        c as any,
      )
    : [];
  const lines = await q<any>(
    `select i.po_id, po.code, i.product_name, i.shade, i.quantity, i.received_qty, i.components from po_items i join purchase_orders po on po.id = i.po_id
     where po.party_id = $1 and po.order_type = 'manufacturing' and po.deleted_at is null and po.status not in ('draft','rejected','cancelled','completed','delivered')
       and jsonb_array_length(i.components) > 0 ${poId ? 'and po.id = $2' : ''}`,
    poId ? [partyId, poId] : [partyId],
    c as any,
  );
  const needed: Record<number, number> = {};
  for (const l of lines) {
    const open = Math.max(0, Number(l.quantity) - Number(l.received_qty));
    for (const comp of cleanComponents(l.components)) needed[comp.product_id] = r2((needed[comp.product_id] || 0) + open * comp.qty);
  }
  const byId = new Map<number, any>();
  for (const s of stock) {
    const inHand = r2(Number(s.received) - Number(s.used) - Number(s.moved_out));
    byId.set(s.product_id, { ...s, received: Number(s.received), used: Number(s.used), moved_out: Number(s.moved_out), in_hand: inHand });
  }
  const missing = Object.keys(needed).map(Number).filter((id) => !byId.has(id));
  if (missing.length) {
    for (const p of await q<any>(`select id as product_id, name, shade, size, unit, sku from products where id = any($1)`, [missing], c as any)) {
      byId.set(p.product_id, { ...p, received: 0, used: 0, moved_out: 0, in_hand: 0 });
    }
  }
  const items = Array.from(byId.values())
    .map((x) => ({ ...x, needed: needed[x.product_id] || 0, spare: r2(x.in_hand - (needed[x.product_id] || 0)) }))
    .filter((x) => !poId || x.needed > 0);
  return { sites, items };
}

/**
 * Packaging & leftovers: every packaging item (or anything used as a material in an order) — where it is, how much open
 * manufacturing orders still need, and how much is left over (e.g. printed empty containers lying with a manufacturer).
 */
export async function packagingReport() {
  const usedIds = (await q<any>(`select distinct (x->>'product_id')::int as id from po_items i, jsonb_array_elements(i.components) x`)).map((r) => r.id).filter(Boolean);
  const prods = await q<any>(
    `select p.id, p.sku, p.name, p.shade, p.size, p.variant, p.unit, p.notes, p.base_cost, p.category from products p
     where p.deleted_at is null and (p.category = 'Packaging Materials' or p.id = any($1)) order by p.name, p.shade`,
    [usedIds],
  );
  const ids = prods.map((p) => p.id);
  if (!ids.length) return { items: [], totals: { units: 0, value: 0, leftover_units: 0, leftover_value: 0 } };
  const stock = await q<any>(
    `select b.product_id, b.location_id, l.name as location, l.type as location_type, pt.name as party_name, sum(b.qty) as qty,
       sum(b.qty * coalesce(bt.unit_cost, p.base_cost)) as value
     from stock_balances b join locations l on l.id = b.location_id join products p on p.id = b.product_id left join batches bt on bt.id = b.batch_id left join parties pt on pt.id = l.party_id
     where b.product_id = any($1) and b.qty > 0 group by b.product_id, b.location_id, l.name, l.type, pt.name order by l.name`,
    [ids],
  );
  const used = await q<any>(`select product_id, sum(qty) as qty from stock_movements where movement_type = 'production_consumption' and status = 'completed' and product_id = any($1) group by product_id`, [ids]);
  const lines = await q<any>(
    `select po.id as po_id, po.code, pt.name as party, i.quantity, i.received_qty, i.components from po_items i join purchase_orders po on po.id = i.po_id join parties pt on pt.id = po.party_id
     where po.order_type = 'manufacturing' and po.deleted_at is null and po.status not in ('draft','rejected','cancelled','completed','delivered') and jsonb_array_length(i.components) > 0`,
  );
  const need: Record<number, Record<string, any>> = {};
  for (const l of lines) {
    const open = Math.max(0, Number(l.quantity) - Number(l.received_qty));
    for (const comp of cleanComponents(l.components)) {
      const byOrder = (need[comp.product_id] ||= {});
      const k = l.code;
      byOrder[k] = byOrder[k] || { po_id: l.po_id, code: l.code, party: l.party, qty: 0 };
      byOrder[k].qty = r2(byOrder[k].qty + open * comp.qty);
    }
  }
  const items = prods.map((p) => {
    const locs = stock.filter((s) => s.product_id === p.id).map((s) => ({ ...s, qty: Number(s.qty), value: r2(s.value) }));
    const total = r2(locs.reduce((a, s) => a + s.qty, 0));
    const value = r2(locs.reduce((a, s) => a + s.value, 0));
    const orders = Object.values(need[p.id] || {});
    const needed = r2(orders.reduce((a: number, o: any) => a + o.qty, 0));
    const avg = total > 0 ? value / total : Number(p.base_cost);
    const leftover = r2(total - needed);
    return { ...p, locations: locs, total, value, used: Number(used.find((u) => u.product_id === p.id)?.qty || 0), needed, orders, leftover, leftover_value: r2(Math.max(0, leftover) * avg), unit_cost: r2(avg) };
  });
  return {
    items,
    totals: {
      units: r2(items.reduce((a, x) => a + x.total, 0)), value: r2(items.reduce((a, x) => a + x.value, 0)),
      leftover_units: r2(items.reduce((a, x) => a + Math.max(0, x.leftover), 0)), leftover_value: r2(items.reduce((a, x) => a + x.leftover_value, 0)),
    },
  };
}
