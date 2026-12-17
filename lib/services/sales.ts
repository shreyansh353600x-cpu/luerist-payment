import { q, one, tx, bad, notFound, Q } from '../db';
import { Ctx, audit, need, can } from '../auth';
import { nextCode, r2, needDate, today } from '../util';
import { post, reverse, acct, moneyAccount } from '../ledger';
import { allocateFEFO, addMovement } from './inventory';
import { createPayment, postPayment, refreshLinked } from './payments';
import { getSetting } from '../setup';

const CHANNELS = ['website', 'college_stall', 'exhibition', 'offline', 'direct', 'wholesale', 'other'];

async function findOrCreateCustomer(c: Q, ctx: Ctx | null, b: any) {
  if (b.customer_party_id) return Number(b.customer_party_id);
  const phone = b.customer_phone ? String(b.customer_phone).replace(/\D/g, '').slice(-10) : '';
  const email = b.customer_email ? String(b.customer_email).toLowerCase() : '';
  if (!phone && !email) return null;
  const ex = await one<any>(
    `select id, categories from parties where ($1 <> '' and right(regexp_replace(coalesce(phone,''),'\\D','','g'),10) = $1) or ($2 <> '' and lower(coalesce(email,'')) = $2) limit 1`,
    [phone, email],
    c,
  );
  if (ex) {
    if (!ex.categories.includes('customer')) await c.query(`update parties set categories = array_append(categories, 'customer') where id = $1`, [ex.id]);
    return ex.id;
  }
  const code = await nextCode('CUS', c);
  const p = await one<any>(
    `insert into parties(code, name, categories, phone, email, address, gstin, created_by) values ($1,$2,'{customer}',$3,$4,$5,$6,$7) returning id`,
    [code, b.customer_name || 'Walk-in customer', phone || null, email || null, b.customer_address || null, b.customer_gstin || null, ctx?.user?.id ?? null],
    c,
  );
  return p.id;
}

export function priceLine(it: any, inclusive: boolean) {
  const qty = Number(it.qty);
  const price = Number(it.unit_price);
  const discount = r2(it.discount || 0);
  const gross = r2(qty * price - discount);
  const rate = Number(it.gst_rate || 0);
  const taxable = inclusive ? r2(gross / (1 + rate / 100)) : gross;
  const tax = inclusive ? r2(gross - taxable) : r2((taxable * rate) / 100);
  return { qty, unit_price: price, discount, taxable, gst_rate: rate, tax, total: r2(taxable + tax) };
}

export async function createSale(ctx: Ctx | null, b: any, opts: { system?: boolean; c?: Q } = {}) {
  if (!opts.system) need(ctx!, 'sales', 'create');
  const channel = CHANNELS.includes(b.channel) ? b.channel : 'offline';
  const date = needDate(b.order_date || today(), 'sale date');
  const inclusive = b.prices_include_tax !== false;
  const run = async (c: Q) => {
    if (b.source_order_id) {
      const dup = await one<any>(`select id, code from sales_orders where channel = $1 and source_order_id = $2`, [channel, String(b.source_order_id)], c);
      if (dup) return { ...dup, duplicate: true };
    }
    const loc = b.location_id
      ? await one<any>(`select * from locations where id = $1`, [Number(b.location_id)], c)
      : await one<any>(`select * from locations where type = 'warehouse' order by id limit 1`, [], c);
    if (!loc || !['warehouse', 'stall', 'event'].includes(loc.type)) throw bad('Choose a selling location (warehouse, stall or event)');
    const items: any[] = [];
    for (const raw of b.items || []) {
      const p = raw.product_id
        ? await one<any>(`select * from products where id = $1`, [Number(raw.product_id)], c)
        : await one<any>(`select * from products where upper(sku) = upper($1)`, [raw.sku || ''], c);
      if (!p) throw bad(`Unknown product ${raw.sku || raw.product_id}`);
      if (p.status !== 'active') throw bad(`${p.name} is not active for sale`);
      const line = priceLine({ ...raw, unit_price: raw.unit_price ?? p.selling_price, gst_rate: raw.gst_rate ?? p.gst_rate }, inclusive);
      if (!(line.qty > 0)) throw bad(`Quantity required for ${p.name}`);
      const gross = line.qty * line.unit_price;
      const pct = gross > 0 ? (line.discount / gross) * 100 : 0;
      if (Number(p.max_discount) > 0 && pct > Number(p.max_discount) + 0.01 && !opts.system && !can(ctx!, 'sales', 'approve')) {
        throw bad(`${p.name}: discount ${pct.toFixed(1)}% is above the allowed ${p.max_discount}%`);
      }
      items.push({ ...line, product: p });
    }
    if (!items.length) throw bad('Add at least one product');
    const shipping = r2(b.shipping || 0);
    const taxable = r2(items.reduce((s, i) => s + i.taxable, 0));
    const tax = r2(items.reduce((s, i) => s + i.tax, 0));
    const discount = r2(items.reduce((s, i) => s + i.discount, 0));
    const subtotal = r2(items.reduce((s, i) => s + i.qty * i.unit_price, 0));
    const total = r2(taxable + tax + shipping);
    const customerId = await findOrCreateCustomer(c, ctx, b);
    const biz = await getSetting<any>('business');
    const code = b.__code || (await nextCode('SO', c, { fy: true, date }));
    const invoice = b.__invoice || (await nextCode('LU', c, { fy: true, date }));
    const so = await one<any>(
      `insert into sales_orders(code, invoice_no, channel, source_order_id, customer_party_id, customer_name, customer_phone, customer_email, customer_address, customer_gstin, place_of_supply,
         order_date, status, payment_status, fulfilment_status, location_id, subtotal, discount_total, taxable_total, tax_total, shipping, total, payment_method, notes, created_by)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,'confirmed','pending',$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23) returning *`,
      [code, invoice, channel, b.source_order_id ? String(b.source_order_id) : null, customerId, b.customer_name || 'Walk-in customer', b.customer_phone || null, b.customer_email || null,
        b.customer_address || null, b.customer_gstin || null, b.place_of_supply || biz.state || 'Delhi', date, b.fulfilment_status || (channel === 'website' ? 'processing' : 'delivered'),
        loc.id, subtotal, discount, taxable, tax, shipping, total, b.payment_method || null, b.notes || null, ctx?.user?.id ?? null],
      c,
    );
    if (['gst', 'non_gst'].includes(b.stock_type)) await c.query(`update sales_orders set stock_type = $2 where id = $1`, [so.id, b.stock_type]);
    let cogs = 0;
    for (const it of items) {
      const allocs = await allocateFEFO(c, it.product.id, loc.id, it.qty, b.batch_id ? Number(b.batch_id) : null, b.stock_type);
      let cost = 0;
      for (const a of allocs) {
        await addMovement(c, ctx, { date, product_id: it.product.id, batch_id: a.batch_id, from: loc.id, qty: a.qty, type: 'customer_dispatch', unit_cost: a.unit_cost, ref_module: 'sales', ref_id: so.id });
        cost += a.qty * a.unit_cost;
      }
      cost = r2(cost);
      cogs += cost;
      await c.query(
        `insert into sales_items(sales_order_id, product_id, sku, name, variant, shade, qty, unit_price, discount, taxable, gst_rate, tax, total, cost, batches)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)`,
        [so.id, it.product.id, it.product.sku, it.product.name, it.product.variant, it.product.shade, it.qty, it.unit_price, it.discount, it.taxable, it.gst_rate, it.tax, it.total, cost, JSON.stringify(allocs)],
      );
    }
    const lines: any[] = [
      { account_id: await acct('ar', c), party_id: customerId, debit: total },
      { account_id: await acct('sales', c), credit: taxable },
    ];
    if (tax > 0) lines.push({ account_id: await acct('gst_output', c), credit: tax });
    if (shipping > 0) lines.push({ account_id: await acct('shipping_income', c), credit: shipping });
    const je = await post(c, ctx, { date, narration: `Sale ${invoice} (${channel.replace(/_/g, ' ')})`, module: 'sales', type: 'sales_order', id: so.id, lines });
    let cje: any = null;
    if (r2(cogs) > 0) {
      cje = await post(c, ctx, {
        date, narration: `Cost of goods sold – ${invoice}`, module: 'sales', type: 'sales_cogs', id: so.id,
        lines: [{ account_id: await acct('cogs', c), debit: r2(cogs) }, { account_id: await acct('inventory', c), credit: r2(cogs) }],
      });
    }
    await c.query(`update sales_orders set journal_entry_id = $2, cogs_entry_id = $3 where id = $1`, [so.id, je.id, cje?.id || null]);
    if (b.payment?.received && Number(b.payment.amount ?? total) > 0) {
      const p = await createPayment(ctx as Ctx, {
        direction: 'in', amount: b.payment.amount ?? total, pay_date: date, against_type: 'sales_order', against_id: so.id, party_id: customerId,
        account_id: b.payment.account_id, mode: b.payment.method || b.payment_method, reference: b.payment.reference, purpose: `Sale ${invoice}`,
      }, { c, skipApproval: true });
    }
    await refreshLinked(c, 'sales_order', so.id);
    if (ctx) await audit(ctx, 'create', 'sales', 'sales_order', invoice, null, { total, channel, items: items.length }, null, c);
    return one<any>(`select * from sales_orders where id = $1`, [so.id], c);
  };
  return opts.c ? run(opts.c) : tx(run);
}

export async function listSales(ctx: Ctx, f: any) {
  need(ctx, 'sales', 'view');
  const params: any[] = [];
  const w: string[] = ['s.deleted_at is null'];
  if (f.channel) { params.push(f.channel); w.push(`s.channel = $${params.length}`); }
  if (f.status) { params.push(f.status); w.push(`s.status = $${params.length}`); }
  if (f.payment_status) { params.push(f.payment_status); w.push(`s.payment_status = $${params.length}`); }
  if (f.from) { params.push(f.from); w.push(`s.order_date >= $${params.length}`); }
  if (f.to) { params.push(f.to); w.push(`s.order_date <= $${params.length}`); }
  if (f.q) { params.push(`%${String(f.q).toLowerCase()}%`); w.push(`(lower(coalesce(s.customer_name,'')) like $${params.length} or lower(s.invoice_no) like $${params.length} or coalesce(s.customer_phone,'') like $${params.length})`); }
  const rows = await q<any>(
    `select s.*, l.name as location_name, (select coalesce(sum(qty),0) from sales_items i where i.sales_order_id = s.id) as units,
       coalesce((select sum(amount) from payments p where p.against_type='sales_order' and p.against_id=s.id and p.status='completed' and p.direction='in'),0) as received
     from sales_orders s left join locations l on l.id = s.location_id ${w.length ? 'where ' + w.join(' and ') : ''} order by s.order_date desc, s.id desc limit 1000`,
    params,
  );
  return rows;
}

export async function getSale(ctx: Ctx, id: number) {
  need(ctx, 'sales', 'view');
  const s = await one<any>(
    `select s.*, l.name as location_name, je.txn_no, u.full_name as created_by_name from sales_orders s left join locations l on l.id = s.location_id
     left join journal_entries je on je.id = s.journal_entry_id left join users u on u.id = s.created_by where s.id = $1 and s.deleted_at is null`,
    [id],
  );
  if (!s) throw notFound('Sale');
  s.items = await q<any>(`select * from sales_items where sales_order_id = $1 order by id`, [id]);
  s.payments = await q<any>(`select p.*, a.name as account_name from payments p left join accounts a on a.id = p.account_id where against_type = 'sales_order' and against_id = $1 and p.deleted_at is null order by id`, [id]);
  s.received = r2(s.payments.filter((p: any) => p.status === 'completed').reduce((t: number, p: any) => t + (p.direction === 'in' ? 1 : -1) * Number(p.amount), 0));
  s.balance = r2(Number(s.total) - s.received);
  return s;
}

export async function receiveSalePayment(ctx: Ctx, id: number, b: any) {
  need(ctx, 'sales', 'edit');
  return tx(async (c) => {
    const s = await one<any>(`select * from sales_orders where id = $1 for update`, [id], c);
    if (!s) throw notFound('Sale');
    if (s.status === 'cancelled') throw bad('Sale is cancelled');
    await moneyAccount(b.account_id, c);
    return createPayment(ctx, { direction: 'in', amount: b.amount, pay_date: b.pay_date, against_type: 'sales_order', against_id: id, account_id: b.account_id, mode: b.mode, reference: b.reference, purpose: `Sale ${s.invoice_no}` }, { c, skipApproval: true });
  });
}

export async function cancelSale(ctx: Ctx, id: number, b: any) {
  need(ctx, 'sales', 'cancel');
  if (!b.reason || b.reason.length < 3) throw bad('Reason is required');
  return tx(async (c) => {
    const s = await one<any>(`select * from sales_orders where id = $1 for update`, [id], c);
    if (!s) throw notFound('Sale');
    if (s.status === 'cancelled') throw bad('Already cancelled');
    await reverse(c, ctx, s.journal_entry_id, b.reason);
    if (s.cogs_entry_id) await reverse(c, ctx, s.cogs_entry_id, b.reason);
    const returnLoc = b.restock === false ? (await one<any>(`select id from locations where type = 'returns' limit 1`, [], c))?.id : s.location_id;
    const moves = await q<any>(`select * from stock_movements where ref_module = 'sales' and ref_id = $1 and movement_type = 'customer_dispatch' and status = 'completed'`, [id], c);
    for (const m of moves) {
      await addMovement(c, ctx, { product_id: m.product_id, batch_id: m.batch_id, to: returnLoc, qty: m.qty, type: 'cancellation_return', unit_cost: m.unit_cost, ref_module: 'sales', ref_id: id, reason: b.reason });
    }
    await c.query(`update sales_orders set status = 'cancelled', fulfilment_status = 'cancelled' where id = $1`, [id]);
    await refreshLinked(c, 'sales_order', id);
    if (b.refund && Number(b.refund.amount) > 0) {
      await createPayment(ctx, { direction: 'out', amount: b.refund.amount, against_type: 'sales_order', against_id: id, party_id: s.customer_party_id, account_id: b.refund.account_id, mode: b.refund.mode, reference: b.refund.reference, purpose: `Refund for ${s.invoice_no}` }, { c, skipApproval: true });
    }
    await audit(ctx, 'cancel', 'sales', 'sales_order', s.invoice_no, { status: s.status }, { status: 'cancelled' }, b.reason, c);
    return one(`select * from sales_orders where id = $1`, [id], c);
  });
}

export async function updateFulfilment(ctx: Ctx, id: number, status: string) {
  need(ctx, 'sales', 'edit');
  const allowed = ['processing', 'packed', 'shipped', 'delivered', 'returned'];
  if (!allowed.includes(status)) throw bad('Unknown fulfilment status');
  const s = await one<any>(`update sales_orders set fulfilment_status = $2 where id = $1 and status <> 'cancelled' returning *`, [id, status]);
  if (!s) throw bad('Sale not found or cancelled');
  await audit(ctx, 'fulfilment', 'sales', 'sales_order', s.invoice_no, null, { fulfilment_status: status });
  return s;
}

/** Partial (or full) return of items from a sale. Revenue, GST and cost are reversed only for the returned units;
 *  stock goes back to the selling location, the Returns area or the Damaged area. A refund can be paid at the same time. */
export async function returnSale(ctx: Ctx, id: number, b: any) {
  need(ctx, 'sales', 'cancel');
  if (!b.reason || String(b.reason).trim().length < 3) throw bad('Reason is required');
  const date = needDate(b.date || today(), 'return date');
  return tx(async (c) => {
    const s = await one<any>(`select * from sales_orders where id = $1 for update`, [id], c);
    if (!s) throw notFound('Sale');
    if (s.status === 'cancelled') throw bad('Sale is cancelled');
    const where = b.condition === 'damaged' ? 'damaged' : b.condition === 'returns' ? 'returns' : 'restock';
    const toLoc = where === 'restock' ? s.location_id : (await one<any>(`select id from locations where type = $1 order by id limit 1`, [where], c))?.id;
    let taxable = 0, tax = 0, total = 0, cost = 0;
    const done: any[] = [];
    for (const r of b.items || []) {
      const qty = Number(r.qty);
      if (!(qty > 0)) continue;
      const it = await one<any>(`select * from sales_items where id = $1 and sales_order_id = $2 for update`, [Number(r.sales_item_id), id], c);
      if (!it) throw bad('Item is not part of this sale');
      const left = r2(Number(it.qty) - Number(it.returned_qty));
      if (qty > left) throw bad(`${it.name}${it.shade ? ' – ' + it.shade : ''}: only ${left} can be returned`);
      const f = qty / Number(it.qty);
      const lt = r2(Number(it.taxable) * f), lx = r2(Number(it.tax) * f), lc = r2(Number(it.cost) * f);
      taxable += lt; tax += lx; total += r2(lt + lx); cost += lc;
      let need_ = qty;
      for (const a of it.batches || []) {
        if (need_ <= 0) break;
        const take = Math.min(need_, Number(a.qty));
        await addMovement(c, ctx, { date, product_id: it.product_id, batch_id: a.batch_id, to: toLoc, qty: take, type: 'customer_return', unit_cost: a.unit_cost, ref_module: 'sales', ref_id: id, reason: b.reason });
        need_ = r2(need_ - take);
      }
      await c.query(`update sales_items set returned_qty = returned_qty + $2 where id = $1`, [it.id, qty]);
      done.push({ item: it.name, shade: it.shade, qty, value: r2(lt + lx) });
    }
    if (!done.length) throw bad('Enter the quantity being returned');
    taxable = r2(taxable); tax = r2(tax); total = r2(total); cost = r2(cost);
    const lines: any[] = [{ account_id: await acct('contra_revenue', c), debit: taxable, memo: 'Sales return' }, { account_id: await acct('ar', c), party_id: s.customer_party_id, credit: total }];
    if (tax > 0) lines.push({ account_id: await acct('gst_output', c), debit: tax, memo: 'GST on returned goods' });
    const je = await post(c, ctx, { date, narration: `Return on ${s.invoice_no}: ${b.reason}`, module: 'sales', type: 'sales_return', id, lines });
    if (cost > 0) {
      await post(c, ctx, {
        date, narration: `Cost of returned goods – ${s.invoice_no}${where === 'damaged' ? ' (damaged, not resellable)' : ''}`, module: 'sales', type: 'sales_return_cogs', id,
        lines: [{ account_id: await acct(where === 'damaged' ? 'inventory_loss' : 'inventory', c), debit: cost }, { account_id: await acct('cogs', c), credit: cost }],
      });
      if (where === 'damaged') {
        // damaged units carry no stock value
        await c.query(`update stock_movements set unit_cost = 0 where ref_module = 'sales' and ref_id = $1 and movement_type = 'customer_return' and to_location_id = $2 and movement_date = $3`, [id, toLoc, date]);
      }
    }
    const all = await one<any>(`select sum(qty) as q, sum(returned_qty) as r from sales_items where sales_order_id = $1`, [id], c);
    await c.query(`update sales_orders set returned_total = returned_total + $2, fulfilment_status = $3 where id = $1`, [id, total, Number(all.r) >= Number(all.q) ? 'returned' : 'partially_returned']);
    if (b.refund && Number(b.refund.amount) > 0) {
      await createPayment(ctx, { direction: 'out', amount: b.refund.amount, pay_date: date, against_type: 'sales_order', against_id: id, party_id: s.customer_party_id, account_id: b.refund.account_id, mode: b.refund.mode, reference: b.refund.reference, purpose: `Refund for return on ${s.invoice_no}`, allow_overpayment: true }, { c, skipApproval: true });
    }
    await refreshLinked(c, 'sales_order', id);
    await audit(ctx, 'return', 'sales', 'sales_order', s.invoice_no, null, { items: done, total, txn: je.txn_no }, b.reason, c);
    return { ok: true, total, items: done, txn_no: je.txn_no };
  });
}
