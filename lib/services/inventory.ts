import { q, one, tx, bad, notFound, Q, HttpError } from '../db';
import { Ctx, audit, need, can } from '../auth';
import { nextCode, r2, money, needDate, today, addDays } from '../util';
import { post, acct } from '../ledger';
import { registerApproval, submitForApproval } from '../approvals';

export const SELLABLE = ['warehouse', 'stall', 'event'];

const PRODUCT_FIELDS = [
  'sku', 'name', 'category', 'variant', 'shade', 'size', 'unit', 'base_cost', 'selling_price', 'mrp', 'current_discount', 'max_discount',
  'gst_rate', 'hsn', 'reorder_level', 'manufacturer_id', 'status', 'notes',
];

export async function listProducts(ctx: Ctx, f: any) {
  if (!can(ctx, 'inventory', 'view') && !can(ctx, 'sales', 'view') && !can(ctx, 'purchase_orders', 'view')) need(ctx, 'inventory', 'view');
  const t = today();
  return q<any>(
    `select p.*, m.name as manufacturer_name,
       coalesce((select sum(b.qty) from stock_balances b join locations l on l.id = b.location_id left join batches bt on bt.id = b.batch_id
                 where b.product_id = p.id and l.type = any($1) and (bt.expiry_date is null or bt.expiry_date >= $2)),0) as available,
       coalesce((select sum(b.qty) from stock_balances b join locations l on l.id = b.location_id join batches bt on bt.id = b.batch_id
                 where b.product_id = p.id and l.type = any($1) and (bt.expiry_date is null or bt.expiry_date >= $2) and bt.gst_billed),0) as available_gst,
       coalesce((select sum(b.qty) from stock_balances b join locations l on l.id = b.location_id where b.product_id = p.id and l.type in ('manufacturer','third_party')),0) as at_vendors,
       coalesce((select sum(b.qty) from stock_balances b join locations l on l.id = b.location_id where b.product_id = p.id and l.type = 'reserved'),0) as reserved,
       coalesce((select sum(b.qty) from stock_balances b join locations l on l.id = b.location_id where b.product_id = p.id and l.type = 'damaged'),0) as damaged,
       coalesce((select sum(b.qty) from stock_balances b join locations l on l.id = b.location_id where b.product_id = p.id and l.type = 'returns'),0) as returned,
       coalesce((select sum(b.qty) from stock_balances b join locations l on l.id = b.location_id join batches bt on bt.id = b.batch_id
                 where b.product_id = p.id and l.type = any($1) and bt.expiry_date < $2),0) as expired,
       coalesce((select sum(si.qty) from sales_items si join sales_orders so on so.id = si.sales_order_id where si.product_id = p.id and so.status <> 'cancelled'),0) as sold,
       coalesce((select sum(b.qty * coalesce(bt.unit_cost, p.base_cost)) from stock_balances b left join batches bt on bt.id = b.batch_id where b.product_id = p.id),0) as stock_value
     from products p left join parties m on m.id = p.manufacturer_id
     where p.deleted_at is null and ($3::text is null or p.category = $3) and ($4::text is null or lower(p.name || ' ' || p.sku || ' ' || coalesce(p.shade,'')) like $4)
     order by p.category, p.name, p.shade`,
    [SELLABLE, t, f.category || null, f.q ? `%${String(f.q).toLowerCase()}%` : null],
  );
}

export async function saveProduct(ctx: Ctx, b: any, id?: number) {
  need(ctx, 'inventory', id ? 'edit' : 'create');
  if (!id && (!b.sku || !b.name)) throw bad('SKU and product name are required');
  const v: any = {};
  for (const k of PRODUCT_FIELDS) if (k in b) v[k] = b[k] === '' ? null : b[k];
  for (const k of ['base_cost', 'selling_price', 'mrp', 'current_discount', 'max_discount', 'gst_rate', 'reorder_level']) if (k in v && v[k] === null) v[k] = 0;
  if (v.sku) v.sku = String(v.sku).trim().toUpperCase();
  if (Number(v.current_discount) > Number(v.max_discount ?? 100) && v.max_discount != null && Number(v.max_discount) > 0) throw bad('Current discount cannot exceed the maximum allowed discount');
  try {
    if (id) {
      const old = await one<any>(`select * from products where id = $1`, [id]);
      if (!old) throw notFound('Product');
      const keys = Object.keys(v);
      const row = await one<any>(`update products set ${keys.map((k, i) => `${k} = $${i + 2}`).join(', ')}, updated_at = now() where id = $1 returning *`, [id, ...keys.map((k) => v[k])]);
      await audit(ctx, 'update', 'inventory', 'product', row.sku, old, row);
      return row;
    }
    const keys = Object.keys(v);
    const row = await one<any>(`insert into products(${keys.join(',')}) values (${keys.map((_, i) => `$${i + 1}`).join(',')}) returning *`, keys.map((k) => v[k]));
    await audit(ctx, 'create', 'inventory', 'product', row.sku, null, row);
    return row;
  } catch (e: any) {
    if (e.code === '23505') throw bad(`SKU ${v.sku} already exists`);
    throw e;
  }
}

export async function listLocations() {
  return q<any>(
    `select l.*, pt.name as party_name, coalesce((select sum(qty) from stock_balances b where b.location_id = l.id),0) as units
     from locations l left join parties pt on pt.id = l.party_id where l.active order by l.type, l.name`,
  );
}

export async function createLocation(ctx: Ctx, b: any) {
  need(ctx, 'inventory', 'manage');
  if (!b.name || !b.type) throw bad('Name and type are required');
  const dup = await one<any>(`select id from locations where lower(name) = lower($1)`, [String(b.name).trim()]);
  if (dup) throw bad('A location with this name already exists');
  const row = await one<any>(`insert into locations(name, type, address, party_id) values ($1,$2,$3,$4) returning *`, [String(b.name).trim(), b.type, b.address || null, b.party_id ? Number(b.party_id) : null]);
  await audit(ctx, 'create', 'inventory', 'location', row.id, null, row);
  return row;
}

/** Rename a location, change its address, or link it to a contact (a manufacturer's / printer's site where LUÉRIST stock is kept). */
export async function updateLocation(ctx: Ctx, id: number, b: any) {
  need(ctx, 'inventory', 'manage');
  const old = await one<any>(`select * from locations where id = $1`, [id]);
  if (!old) throw notFound('Location');
  const name = String(b.name ?? old.name).trim();
  if (!name) throw bad('Name is required');
  const dup = await one<any>(`select id from locations where lower(name) = lower($1) and id <> $2`, [name, id]);
  if (dup) throw bad('A location with this name already exists');
  const row = await one<any>(`update locations set name = $2, address = $3, party_id = $4 where id = $1 returning *`,
    [id, name, b.address !== undefined ? b.address || null : old.address, b.party_id !== undefined ? (b.party_id ? Number(b.party_id) : null) : old.party_id]);
  await audit(ctx, 'update', 'inventory', 'location', id, old, row);
  return row;
}

export async function stockDetail(ctx: Ctx, f: any) {
  need(ctx, 'inventory', 'view');
  const t = today();
  return q<any>(
    `select b.product_id, b.batch_id, b.location_id, b.qty, p.sku, p.name, p.shade, p.variant, l.name as location, l.type as location_type,
       bt.batch_no, bt.mfg_date, bt.expiry_date, bt.unit_cost, coalesce(bt.gst_billed, false) as gst_billed, (bt.expiry_date is not null and bt.expiry_date < $1) as expired,
       (bt.expiry_date is not null and bt.expiry_date between $1 and $2) as near_expiry
     from stock_balances b join products p on p.id = b.product_id join locations l on l.id = b.location_id left join batches bt on bt.id = b.batch_id
     where ($3::int is null or b.product_id = $3) and ($4::int is null or b.location_id = $4)
     order by p.name, bt.expiry_date nulls last`,
    [t, addDays(t, 90), f.product_id ? Number(f.product_id) : null, f.location_id ? Number(f.location_id) : null],
  );
}

export async function listMovements(ctx: Ctx, f: any) {
  need(ctx, 'inventory', 'view');
  return q<any>(
    `select m.*, p.sku, p.name, p.shade, fl.name as from_name, tl.name as to_name, bt.batch_no, u.full_name as requested_by_name
     from stock_movements m join products p on p.id = m.product_id left join locations fl on fl.id = m.from_location_id
     left join locations tl on tl.id = m.to_location_id left join batches bt on bt.id = m.batch_id left join users u on u.id = m.requested_by
     where m.deleted_at is null and ($1::int is null or m.product_id = $1) and ($2::text is null or m.ref_module = $2) and ($3::int is null or m.ref_id = $3)
     order by m.id desc limit 1000`,
    [f.product_id ? Number(f.product_id) : null, f.ref_module || null, f.ref_id ? Number(f.ref_id) : null],
  );
}

/** Quantity available at a location for a product/batch, locking the product so concurrent issues cannot oversell. */
export async function available(c: Q, productId: number, locationId: number, batchId?: number | null) {
  await c.query(`select pg_advisory_xact_lock(7100000 + $1)`, [productId]);
  const r = await one<any>(
    `select coalesce(sum(qty),0) as q from stock_balances where product_id = $1 and location_id = $2 ${batchId ? 'and batch_id = $3' : ''}`,
    batchId ? [productId, locationId, batchId] : [productId, locationId],
    c,
  );
  return Number(r!.q);
}

/** First-expiry-first-out allocation from a location, skipping expired batches. */
/** stockType: 'gst' = only GST-billed stock, 'non_gst' = only stock bought without GST, otherwise any. */
export async function allocateFEFO(c: Q, productId: number, locationId: number, qty: number, batchId?: number | null, stockType?: string | null) {
  await c.query(`select pg_advisory_xact_lock(7100000 + $1)`, [productId]);
  const st = stockType === 'gst' ? 'and coalesce(bt.gst_billed,false)' : stockType === 'non_gst' ? 'and not coalesce(bt.gst_billed,false)' : '';
  const rows = await q<any>(
    `select b.batch_id, b.qty, coalesce(bt.unit_cost, p.base_cost) as unit_cost, bt.batch_no, bt.expiry_date
     from stock_balances b join products p on p.id = b.product_id left join batches bt on bt.id = b.batch_id
     where b.product_id = $1 and b.location_id = $2 and b.qty > 0 and (bt.expiry_date is null or bt.expiry_date >= $3) ${st} ${batchId ? 'and b.batch_id = $4' : ''}
     order by bt.expiry_date nulls last, bt.id`,
    batchId ? [productId, locationId, today(), batchId] : [productId, locationId, today()],
    c,
  );
  let left = qty;
  const out: any[] = [];
  for (const r of rows) {
    if (left <= 0) break;
    const take = Math.min(left, Number(r.qty));
    out.push({ batch_id: r.batch_id, batch_no: r.batch_no, qty: take, unit_cost: Number(r.unit_cost) });
    left = r2(left - take);
  }
  if (left > 0) {
    const p = await one<any>(`select sku, name from products where id = $1`, [productId], c);
    throw new HttpError(400, `Not enough ${stockType === 'gst' ? 'GST-billed ' : stockType === 'non_gst' ? 'without-GST ' : ''}sellable stock for ${p?.name} (${p?.sku}). Short by ${left}.`);
  }
  return out;
}

export async function addMovement(c: Q, ctx: Ctx | null, m: any) {
  const code = await nextCode('SM', c, { pad: 6 });
  return one<any>(
    `insert into stock_movements(code, movement_date, product_id, batch_id, from_location_id, to_location_id, qty, movement_type, status, unit_cost, ref_module, ref_id, reason, received_by, requested_by, approved_by, approval_id)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17) returning *`,
    [code, m.date || today(), m.product_id, m.batch_id || null, m.from || null, m.to || null, m.qty, m.type, m.status || 'completed', m.unit_cost || 0,
      m.ref_module || null, m.ref_id || null, m.reason || null, m.received_by || null, ctx?.user?.id ?? null, m.approved_by || null, m.approval_id || null],
    c,
  );
}

async function batchCost(c: Q, productId: number, batchId?: number | null) {
  if (batchId) {
    const b = await one<any>(`select unit_cost from batches where id = $1`, [batchId], c);
    if (b) return Number(b.unit_cost);
  }
  const p = await one<any>(`select base_cost from products where id = $1`, [productId], c);
  return Number(p?.base_cost || 0);
}

async function applyAdjustment(c: Q, ctx: Ctx, m: any) {
  if (m.from_location_id) {
    const have = await available(c, m.product_id, m.from_location_id, m.batch_id);
    if (have < Number(m.qty)) throw bad(`Only ${have} units are at the source location`);
  }
  const value = r2(Number(m.qty) * Number(m.unit_cost));
  let je: any = null;
  if (value > 0 && ['write_off', 'expiry_removal', 'adjust_out', 'adjust_in'].includes(m.movement_type)) {
    const inv = await acct('inventory', c);
    const loss = await acct('inventory_loss', c);
    const out = m.movement_type !== 'adjust_in';
    je = await post(c, ctx, {
      date: m.movement_date, narration: `Stock ${m.movement_type.replace(/_/g, ' ')} ${m.code}${m.reason ? ' · ' + m.reason : ''}`, module: 'inventory', type: 'stock_movement', id: m.id,
      lines: out ? [{ account_id: loss, debit: value }, { account_id: inv, credit: value }] : [{ account_id: inv, debit: value }, { account_id: loss, credit: value }],
    });
  }
  await c.query(`update stock_movements set status = 'completed', approved_by = $2, journal_entry_id = $3 where id = $1`, [m.id, ctx.user.id, je?.id || null]);
}

registerApproval('stock_adjustment', {
  async onApprove(c, ctx, a) {
    const m = await one<any>(`select * from stock_movements where id = $1 for update`, [a.record_id], c);
    if (!m || m.status !== 'pending_approval') throw bad('Movement is not awaiting approval');
    await applyAdjustment(c, ctx, m);
  },
  async onReject(c, ctx, a) {
    await c.query(`update stock_movements set status = 'rejected' where id = $1`, [a.record_id]);
  },
});

const NEEDS_APPROVAL = ['write_off', 'expiry_removal', 'adjust_out', 'adjust_in'];

export async function createMovement(ctx: Ctx, b: any) {
  const type = b.type;
  const allowed = ['transfer', 'event_allocation', 'event_return', 'reserve', 'release', 'damage', 'return_to_stock', 'write_off', 'expiry_removal', 'adjust_out', 'adjust_in'];
  if (!allowed.includes(type)) throw bad('Choose a movement type');
  need(ctx, 'inventory', NEEDS_APPROVAL.includes(type) ? 'submit' : 'create');
  const qty = Number(b.qty);
  if (!(qty > 0)) throw bad('Quantity must be more than zero');
  if (NEEDS_APPROVAL.includes(type) && (!b.reason || b.reason.trim().length < 3)) throw bad('A reason is required for stock adjustments');
  return tx(async (c) => {
    const productId = Number(b.product_id);
    const loc = async (t: string) => (await one<any>(`select id from locations where type = $1 order by id limit 1`, [t], c))?.id;
    let from = b.from_location_id ? Number(b.from_location_id) : null;
    let to = b.to_location_id ? Number(b.to_location_id) : null;
    if (type === 'reserve') to = await loc('reserved');
    if (type === 'release') from = await loc('reserved');
    if (type === 'damage') to = await loc('damaged');
    if (type === 'return_to_stock') from = from || (await loc('returns'));
    if (['write_off', 'expiry_removal', 'adjust_out'].includes(type)) to = null;
    if (type === 'adjust_in') from = null;
    if (!from && !to) throw bad('Choose a location');
    if (from && to && from === to) throw bad('Source and destination must differ');
    if (['transfer', 'event_allocation', 'event_return', 'reserve', 'release', 'damage', 'return_to_stock'].includes(type) && (!from || !to)) throw bad('Choose both source and destination');
    const batchId = b.batch_id ? Number(b.batch_id) : null;
    const unitCost = await batchCost(c, productId, batchId);
    const date = needDate(b.date || today(), 'date');
    if (NEEDS_APPROVAL.includes(type)) {
      if (from) {
        const have = await available(c, productId, from, batchId);
        if (have < qty) throw bad(`Only ${have} units available at the source location`);
      }
      const m = await addMovement(c, ctx, { date, product_id: productId, batch_id: batchId, from, to, qty, type, status: 'pending_approval', unit_cost: unitCost, reason: b.reason, ref_module: 'inventory' });
      const p = await one<any>(`select name, sku from products where id = $1`, [productId], c);
      const r = await submitForApproval(c, ctx, {
        type: 'stock_adjustment', module: 'inventory', record_type: 'stock_movement', record_id: m.id,
        title: `Stock ${type.replace(/_/g, ' ')}: ${qty} × ${p.name} (${p.sku})`, amount: r2(qty * unitCost), description: b.reason,
      }, !!b.approve_now);
      if (r.approval_id) await c.query(`update stock_movements set approval_id = $2 where id = $1`, [m.id, r.approval_id]);
      await audit(ctx, 'request_adjustment', 'inventory', 'stock_movement', m.code, null, m, b.reason, c);
      return one(`select * from stock_movements where id = $1`, [m.id], c);
    }
    if (from) {
      const allocs = batchId ? [{ batch_id: batchId, qty }] : await allocateAny(c, productId, from, qty);
      let last: any;
      for (const a of allocs) {
        last = await addMovement(c, ctx, { date, product_id: productId, batch_id: a.batch_id, from, to, qty: a.qty, type, unit_cost: await batchCost(c, productId, a.batch_id), reason: b.reason, ref_module: b.ref_module || 'inventory', ref_id: b.ref_id, received_by: b.received_by });
      }
      if (batchId) {
        const have = await available(c, productId, from, batchId);
        if (have < 0) throw bad('Not enough stock in that batch at the source');
      }
      await audit(ctx, 'movement', 'inventory', 'stock_movement', last.code, null, { type, qty, from, to }, b.reason || null, c);
      return last;
    }
    const m = await addMovement(c, ctx, { date, product_id: productId, batch_id: batchId, from, to, qty, type, unit_cost: unitCost, reason: b.reason });
    return m;
  });
}

/** Allocation for internal moves: any batch (expired included), oldest expiry first. */
async function allocateAny(c: Q, productId: number, locationId: number, qty: number) {
  await c.query(`select pg_advisory_xact_lock(7100000 + $1)`, [productId]);
  const rows = await q<any>(
    `select b.batch_id, b.qty from stock_balances b left join batches bt on bt.id = b.batch_id where b.product_id = $1 and b.location_id = $2 and b.qty > 0 order by bt.expiry_date nulls last, bt.id`,
    [productId, locationId],
    c,
  );
  let left = qty;
  const out: any[] = [];
  for (const r of rows) {
    if (left <= 0) break;
    const take = Math.min(left, Number(r.qty));
    out.push({ batch_id: r.batch_id, qty: take });
    left = r2(left - take);
  }
  if (left > 0) throw bad(`Only ${r2(qty - left)} units are at the source location`);
  return out;
}

export async function listBatches(ctx: Ctx, f: any) {
  need(ctx, 'inventory', 'view');
  return q<any>(
    `select bt.*, p.sku, p.name, p.shade, coalesce((select sum(qty) from stock_balances s where s.batch_id = bt.id),0) as qty
     from batches bt join products p on p.id = bt.product_id where ($1::int is null or bt.product_id = $1) order by bt.expiry_date nulls last, bt.id desc`,
    [f.product_id ? Number(f.product_id) : null],
  );
}

export async function batchHistory(ctx: Ctx, batchId: number) {
  need(ctx, 'inventory', 'view');
  return q<any>(
    `select m.*, fl.name as from_name, tl.name as to_name from stock_movements m left join locations fl on fl.id = m.from_location_id
     left join locations tl on tl.id = m.to_location_id where m.batch_id = $1 order by m.id`,
    [batchId],
  );
}
