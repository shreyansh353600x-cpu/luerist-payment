import { createHash } from 'crypto';
import { q, one, bad, sharedTx, Q } from '../db';
import { Ctx, audit } from '../auth';
import { r2 } from '../util';
import { getSetting } from '../setup';
import * as P from './parties';
import * as I from './inventory';
import * as F from './funding';
import * as PO from './purchasing';
import * as Pay from './payments';
import * as M from './money';
import * as E from './expenses';
import { resetAllData, deleteBlobs } from './superadmin';

/*
 * Prepared data ("data pack"): a JSON description of contacts, locations, products, money received, orders and
 * dated events (goods received, stock moved, vendor bills, payments, cash withdrawals, status changes).
 * The pack lives outside the code (Vercel env DATA_PACK, or uploaded by the Super Admin), so business data never
 * goes into the repository. Events run in date order, everything in one transaction: it all goes in, or nothing does.
 * Preview runs the same import and rolls it back, so the numbers shown are exactly what the import will produce.
 */

type Pack = {
  id: string; title: string; note?: string;
  parties?: any[]; locations?: any[]; products?: any[]; funding?: any[]; orders?: any[]; events?: any[];
};

class PreviewDone extends Error { constructor(public result: any) { super('preview'); } }

function readEnvPack(): Pack | null {
  const raw = process.env.DATA_PACK;
  if (!raw) return null;
  try {
    const txt = raw.trim().startsWith('{') ? raw : Buffer.from(raw, 'base64').toString('utf8');
    return JSON.parse(txt);
  } catch {
    throw bad('The prepared data (DATA_PACK) could not be read');
  }
}

function validate(p: any): Pack {
  if (!p || typeof p !== 'object' || !p.id || !p.title) throw bad('This is not a LUÉRIST data pack (id and title are missing)');
  return p;
}

async function importLog() {
  const log = (await getSetting<any[]>('import_log').catch(() => null)) || [];
  return Array.isArray(log) ? log : [];
}

async function existingCounts(c?: Q) {
  return one<any>(
    `select (select count(*) from parties where deleted_at is null) as contacts, (select count(*) from purchase_orders where deleted_at is null) as orders,
       (select count(*) from payments where status = 'completed' and deleted_at is null) as payments, (select count(*) from products where deleted_at is null) as products,
       (select count(*) from funding_sources where deleted_at is null) as funding, (select count(*) from journal_entries) as entries`,
    [],
    c,
  );
}

/** Short fingerprint of the prepared data (no content), to confirm a deployment carries the intended pack. */
export function packFingerprint() {
  const raw = process.env.DATA_PACK;
  if (!raw) return null;
  let valid = true;
  try { readEnvPack(); } catch { valid = false; }
  return { id: createHash('sha256').update(raw.trim()).digest('hex').slice(0, 10), valid };
}

export async function packStatus(ctx: Ctx) {
  if (!ctx.user.is_super_admin) throw bad('Only the Super Admin can import data');
  let pack: Pack | null = null;
  let error: string | null = null;
  try { pack = readEnvPack(); } catch (e: any) { error = e.message; }
  const log = await importLog();
  return {
    available: !!pack, error,
    pack: pack ? { id: pack.id, title: pack.title, note: pack.note || null, counts: countPack(pack) } : null,
    already_imported: pack ? log.find((x) => x.pack === pack.id) || null : null,
    existing: await existingCounts(),
  };
}

function countPack(p: Pack) {
  const ev = p.events || [];
  return {
    contacts: (p.parties || []).length, locations: (p.locations || []).length, products: (p.products || []).length, funding: (p.funding || []).length, orders: (p.orders || []).length,
    receipts: ev.filter((e) => e.type === 'receipt').length, transfers: ev.filter((e) => e.type === 'stock_transfer').length, bills: ev.filter((e) => e.type === 'bill').length,
    payments: ev.filter((e) => e.type === 'payment').length, transport: ev.filter((e) => e.type === 'expense').length, cash_moves: ev.filter((e) => e.type === 'money_transfer').length,
  };
}

/** Optional "start fresh": delete all existing business data first, inside the same all-or-nothing transaction. */
async function freshStart(ctx: Ctx, b: any) {
  if (!b?.fresh_start) return null;
  return resetAllData(ctx, { confirm: 'DELETE ALL DATA', password: b.fresh_start.password, keep_staff_logins: !!b.fresh_start.keep_staff_logins }, { keepFiles: true });
}

export async function previewPack(ctx: Ctx, b: any) {
  const pack = validate(b?.pack || readEnvPack());
  try {
    await sharedTx(async (c) => {
      const wiped = await freshStart(ctx, b);
      const r = await execute(c, ctx, pack);
      if (wiped) (r as any).wiped = wiped.deleted;
      throw new PreviewDone({ ...r, preview: true });
    });
  } catch (e: any) {
    if (e instanceof PreviewDone) return e.result;
    throw e;
  }
}

export async function runPack(ctx: Ctx, b: any) {
  const pack = validate(b?.pack || readEnvPack());
  const prior = (await importLog()).find((x) => x.pack === pack.id);
  if (prior && !b?.allow_repeat && !b?.fresh_start) throw bad(`This data was already imported on ${String(prior.at).slice(0, 10)}. Importing again would double every entry — tick "Start fresh" to replace everything.`);
  let blobPaths: string[] = [];
  const out = await sharedTx(async (c) => {
    const wiped = await freshStart(ctx, b);
    blobPaths = wiped?.blob_paths || [];
    const r = await execute(c, ctx, pack);
    const log = await importLog();
    await c.query(`insert into settings(key, value) values ('import_log', $1) on conflict (key) do update set value = $1`,
      [JSON.stringify([...log, { pack: pack.id, title: pack.title, at: new Date().toISOString(), by: ctx.user.full_name, steps: r.log.length }])]);
    await audit(ctx, 'import', 'settings', 'import', pack.id, null, { title: pack.title, steps: r.log.length, fresh_start: !!wiped }, 'Prepared data imported', c);
    return { ...r, wiped: wiped?.deleted || null };
  });
  await deleteBlobs(blobPaths);
  return out;
}

async function execute(c: Q, ctx: Ctx, pack: Pack) {
  if (!ctx.user.is_super_admin) throw bad('Only the Super Admin can import data');
  const log: string[] = [];
  const party: Record<string, number> = {};
  const loc: Record<string, number> = {};
  const prod: Record<string, number> = {};
  const order: Record<string, any> = {};
  const need = (map: Record<string, number>, k: string, what: string) => {
    if (!(k in map)) throw bad(`Data pack: unknown ${what} "${k}"`);
    return map[k];
  };
  const account = async (k: string) => {
    const sub = k === 'cash' ? 'cash' : 'bank';
    const a = await one<any>(`select id from accounts where subtype = $1 and is_money and active order by is_system desc, id limit 1`, [sub], c);
    if (!a) throw bad(`No ${sub} account found`);
    return a.id as number;
  };
  const setStatus = async (poId: number, status: string, note: string) => {
    await c.query(`update purchase_orders set status = $2 where id = $1`, [poId, status]);
    await c.query(`insert into po_status_history(po_id, status, note, by_user, by_name) values ($1,$2,$3,$4,$5)`, [poId, status, note, ctx.user.id, ctx.user.full_name]);
  };

  // 1. contacts (an existing contact with the same phone, GSTIN or name is reused)
  for (const p of pack.parties || []) {
    const ex = await one<any>(
      `select id, categories from parties where deleted_at is null and ((phone is not null and $1::text is not null and phone = $1) or (gstin is not null and $2::text is not null and upper(gstin) = upper($2)) or lower(name) = lower($3)) order by id limit 1`,
      [p.phone || null, p.gstin || null, p.name],
      c,
    );
    if (ex) {
      for (const cat of p.categories || []) if (!ex.categories.includes(cat)) await c.query(`update parties set categories = array_append(categories, $2) where id = $1`, [ex.id, cat]);
      party[p.key] = ex.id;
      log.push(`Contact reused: ${p.name}`);
      continue;
    }
    const { key, ...body } = p;
    const row = await P.createParty(ctx, { ...body, force: true }, c);
    party[key] = row.id;
    log.push(`Contact ${row.code}: ${p.name}`);
  }

  // 2. locations (reused by name)
  for (const l of pack.locations || []) {
    const pid = l.party ? need(party, l.party, 'contact') : null;
    const ex = await one<any>(`select id from locations where lower(name) = lower($1)`, [l.name], c);
    if (ex) {
      await c.query(`update locations set party_id = coalesce($2, party_id), active = true where id = $1`, [ex.id, pid]);
      loc[l.key] = ex.id;
      log.push(`Location reused: ${l.name}`);
      continue;
    }
    const row = await I.createLocation(ctx, { name: l.name, type: l.type, address: l.address, party_id: pid });
    loc[l.key] = row.id;
    log.push(`Location: ${l.name}`);
  }
  const locOf = async (k: string) => {
    if (k in loc) return loc[k];
    const ex = await one<any>(`select id from locations where lower(name) = lower($1) or type = $1 order by id limit 1`, [k], c);
    if (!ex) throw bad(`Data pack: unknown location "${k}"`);
    return ex.id as number;
  };

  // 3. products (reused by SKU)
  for (const p of pack.products || []) {
    const ex = await one<any>(`select id from products where sku = upper($1)`, [p.sku], c);
    if (ex) { prod[p.key] = ex.id; log.push(`Product reused: ${p.sku}`); continue; }
    const { key, manufacturer, ...body } = p;
    const row = await I.saveProduct(ctx, { ...body, manufacturer_id: manufacturer ? need(party, manufacturer, 'contact') : undefined });
    prod[key] = row.id;
    log.push(`Product ${row.sku}: ${row.name}${row.shade ? ' – ' + row.shade : ''}`);
  }

  // 4. money received (loans, capital, borrowings)
  for (const f of pack.funding || []) {
    const row = await F.createFunding(ctx, {
      kind: f.kind, title: f.title, party_id: f.party ? need(party, f.party, 'contact') : undefined, party_name: f.party_name, amount: f.amount, sanctioned_amount: f.sanctioned_amount,
      received_date: f.date, receiving_account_id: await account(f.account || 'bank'), purpose: f.purpose, notes: f.notes, expected_return_date: f.expected_return_date,
      return_required: f.return_required, tenure_months: f.tenure_months, interest_rate: f.interest_rate, first_emi_date: f.first_emi_date, due_day: f.due_day,
    });
    log.push(`Money received ${row.code}: ₹${Number(f.amount).toLocaleString('en-IN')}${f.purpose ? ' · ' + f.purpose : ''}`);
  }

  // 5. orders (created, approved, then moved to their starting status)
  for (const o of pack.orders || []) {
    const items = (o.items || []).map((it: any) => {
      const pid = it.product ? need(prod, it.product, 'product') : null;
      return {
        product_id: pid, product_name: it.name, shade: it.shade, size: it.size, unit: it.unit || 'pcs', quantity: it.qty, unit_price: it.rate, description: it.description,
        category: it.category, sku: it.sku, cost_parts: it.cost_parts || {}, gst_qty: it.gst_qty ?? null,
        components: (it.components || []).map((x: any) => ({ product_id: need(prod, x.product, 'product'), qty: x.qty })),
      };
    });
    for (const it of items) {
      if (it.product_id && !it.product_name) {
        const p = await one<any>(`select name, shade, size, sku, category, unit from products where id = $1`, [it.product_id], c);
        Object.assign(it, { product_name: p.name, shade: it.shade ?? p.shade, size: it.size ?? p.size, sku: p.sku, category: p.category, unit: p.unit });
      }
    }
    const row = await PO.createPO(ctx, {
      order_type: o.type, party_id: need(party, o.party, 'contact'), order_date: o.date, approve_now: true, items,
      extra_charges: o.extras || [], shipping_charges: o.shipping || 0, gst_applicable: !!o.gst, gst_rate: o.gst?.rate || 0, gst_taxable: o.gst?.taxable ?? null, itc_percent: o.itc_percent ?? o.gst?.itc_percent,
      materials: o.materials || [], delivery_location: o.delivery_location, transport_responsibility: o.transport_by, notes: o.notes, payment_terms: o.payment_terms,
      special_conditions: o.special_conditions, production_start: o.production_start, expected_delivery: o.expected_delivery, representative: o.representative,
      representative_contact: o.representative_contact,
    });
    order[o.key] = row;
    if (o.status && o.status !== 'approved') await setStatus(row.id, o.status, 'Imported');
    log.push(`Order ${row.code} · ${o.type === 'manufacturing' ? 'manufacturing' : 'supplier'} · ₹${Number(row.total).toLocaleString('en-IN')}`);
  }

  // 6. dated events, oldest first (same date: in the order written)
  const events = (pack.events || []).map((e, i) => ({ ...e, _i: i })).sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a._i - b._i));
  for (const e of events) {
    const where = `${e.type} on ${e.date}`;
    try {
      if (e.type === 'receipt') {
        const po = order[e.order] || bad(`unknown order ${e.order}`);
        const lines = await q<any>(`select * from po_items where po_id = $1 order by id`, [po.id], c);
        const pick = e.items ? e.items.map((x: any) => ({ ...x, product_id: need(prod, x.product, 'product') })) : null;
        const items = lines.filter((l) => l.product_id && (!pick || pick.some((x: any) => x.product_id === l.product_id))).map((l) => {
          const x = pick?.find((y: any) => y.product_id === l.product_id);
          const qty = x?.qty ?? r2(Number(l.quantity) - Number(l.received_qty));
          return { po_item_id: l.id, product_id: l.product_id, dispatched_qty: qty, received_qty: qty, damaged_qty: x?.damaged || 0, gst_qty: x?.gst_qty };
        }).filter((x) => x.received_qty > 0);
        const g = await PO.createGRN(ctx, { po_id: po.id, receiving_date: e.date, location_id: await locOf(e.location), items, received_by: e.received_by || 'Imported', transport_details: e.transport, notes: e.notes });
        log.push(`Goods received ${g.code} for ${po.code} at ${e.location}`);
      } else if (e.type === 'stock_transfer') {
        const from = await locOf(e.from), to = await locOf(e.to);
        for (const it of e.items) {
          await I.createMovement(ctx, { type: 'transfer', product_id: need(prod, it.product, 'product'), from_location_id: from, to_location_id: to, qty: it.qty, date: e.date, reason: e.reason });
        }
        log.push(`Stock moved ${e.from} → ${e.to}: ${e.items.map((x: any) => `${x.qty} × ${x.product}`).join(', ')}`);
      } else if (e.type === 'bill') {
        const po = e.order ? order[e.order] || bad(`unknown order ${e.order}`) : null;
        const bl = await PO.createPurchaseBill(ctx, {
          po_id: po?.id, party_id: e.party ? need(party, e.party, 'contact') : undefined, bill_no: e.bill_no, bill_date: e.date, goods_value: e.goods || 0, other_charges: e.other || 0,
          gst_amount: e.gst || 0, notes: e.notes, cost_targets: (e.cost_targets || []).map((t: any) => ({ product_id: need(prod, t.product, 'product'), amount: t.amount })),
        });
        log.push(`Vendor bill ${bl.code} (${e.bill_no}) ₹${Number(bl.total).toLocaleString('en-IN')}`);
      } else if (e.type === 'money_transfer') {
        const t = await M.createTransfer(ctx, { from_account_id: await account(e.from), to_account_id: await account(e.to), amount: e.amount, transfer_date: e.date, purpose: e.purpose, mode: e.mode || 'Cash withdrawal' }, { approveNow: true });
        log.push(`Transfer ${t.code}: ₹${Number(e.amount).toLocaleString('en-IN')} ${e.from} → ${e.to}`);
      } else if (e.type === 'payment') {
        const po = e.order ? order[e.order] || bad(`unknown order ${e.order}`) : null;
        const pm = await Pay.createPayment(ctx, {
          direction: 'out', against_type: po ? 'purchase_order' : 'advance', against_id: po?.id, party_id: e.party ? need(party, e.party, 'contact') : undefined,
          amount: e.amount, pay_date: e.date, pay_time: e.time, account_id: await account(e.account || 'bank'), mode: e.mode, reference: e.reference, purpose: e.purpose, notes: e.notes,
          allow_duplicate: true,
        }, { skipApproval: true });
        log.push(`Payment ${pm.code}: ₹${Number(e.amount).toLocaleString('en-IN')}${po ? ' for ' + po.code : ''}${e.reference ? ' · ' + e.reference : ''}`);
      } else if (e.type === 'expense') {
        const po = e.order ? order[e.order] || bad(`unknown order ${e.order}`) : null;
        const pname = po ? (await one<any>(`select name from parties where id = $1`, [po.party_id], c))?.name : '';
        const ex = await E.createExpense(ctx, {
          expense_date: e.date, category: e.category || 'Transport', title: e.title, amount: e.amount || 0, vendor_party_id: e.party ? need(party, e.party, 'contact') : undefined,
          vendor_name: e.vendor_name, tax_applicable: !!e.gst_rate, tax_rate: e.gst_rate || 0, itc_percent: e.itc_percent, bill_no: e.bill_no,
          pay_mode: e.account && Number(e.amount) > 0 ? 'paid' : 'later', paid_from_account_id: e.account && Number(e.amount) > 0 ? await account(e.account) : undefined,
          related_module: po ? 'purchase_orders' : undefined, related_id: po?.id, purchase_order_id: po?.id, related_label: po ? `${po.code} · ${pname}` : undefined,
          details: { ...(e.details || {}), ...(e.add_to_stock !== undefined ? { add_to_stock: e.add_to_stock } : {}) }, notes: e.notes, approve_now: true,
        }, { c });
        log.push(`${e.category || 'Transport'} ${ex.code}: ${e.title} ₹${Number(e.amount || 0).toLocaleString('en-IN')}`);
      } else if (e.type === 'order_status') {
        const po = order[e.order] || bad(`unknown order ${e.order}`);
        await setStatus(po.id, e.status, e.note || 'Imported');
      } else throw bad(`unknown event type ${e.type}`);
    } catch (err: any) {
      throw bad(`Data pack, ${where}${e.order ? ` (${e.order})` : ''}: ${err.message}`);
    }
  }

  return { ok: true, log, result: await summary(c, Object.values(order).map((o) => o.id)) };
}

/** Balances, orders and stock after the import — shown in the preview and after importing. */
async function summary(c: Q, orderIds: number[]) {
  const money = await q<any>(
    `select a.name, a.subtype, coalesce(sum(l.debit - l.credit),0) as balance from accounts a left join journal_lines l on l.account_id = a.id
     where a.is_money and a.active group by a.id having coalesce(sum(l.debit - l.credit),0) <> 0 order by a.code`, [], c);
  const owed = await q<any>(
    `select p.name, a.name as account, sum(l.credit - l.debit) as amount from journal_lines l join accounts a on a.id = l.account_id join parties p on p.id = l.party_id
     where a.subtype in ('loan','borrowing','reimb_payable','savings_payable') group by p.name, a.name having sum(l.credit - l.debit) <> 0 order by 3 desc`, [], c);
  const gst = await one<any>(`select coalesce(sum(l.debit - l.credit),0) as v from journal_lines l join accounts a on a.id = l.account_id where a.subtype = 'gst_input'`, [], c);
  const orders = orderIds.length ? await q<any>(
    `select po.code, po.order_type, p.name as party, po.status, po.total,
       coalesce((select sum(case when x.direction='out' then x.amount else -x.amount end) from payments x where x.against_type='purchase_order' and x.against_id=po.id and x.status='completed'),0) as paid
     from purchase_orders po join parties p on p.id = po.party_id where po.id = any($1) order by po.order_date, po.id`, [orderIds], c) : [];
  const stock = await q<any>(
    `select l.name as location, pr.sku, pr.name, pr.shade, sum(b.qty) as qty, round(sum(b.qty * coalesce(bt.unit_cost, pr.base_cost)) / nullif(sum(b.qty),0), 4) as unit_cost,
       round(sum(b.qty * coalesce(bt.unit_cost, pr.base_cost)), 2) as value
     from stock_balances b join locations l on l.id = b.location_id join products pr on pr.id = b.product_id left join batches bt on bt.id = b.batch_id
     where b.qty > 0 group by l.name, pr.sku, pr.name, pr.shade order by l.name, pr.name, pr.shade`, [], c);
  const transport = await q<any>(
    `select e.code, e.title, e.expense_date, e.total, e.category, po.code as order_code, coalesce(p.name, e.vendor_name) as vendor,
       (e.purchase_order_id is not null and coalesce((e.details->>'add_to_stock')::boolean, e.category = 'Transport')) as to_stock
     from expenses e left join purchase_orders po on po.id = e.purchase_order_id left join parties p on p.id = e.vendor_party_id
     where e.status = 'approved' and e.deleted_at is null order by e.expense_date, e.id`, [], c);
  const tb = await one<any>(`select coalesce(sum(debit),0) as d, coalesce(sum(credit),0) as cr from journal_lines`, [], c);
  const inv = await one<any>(`select coalesce(sum(l.debit - l.credit),0) as v from journal_lines l join accounts a on a.id = l.account_id where a.subtype = 'inventory'`, [], c);
  return {
    money: money.map((m) => ({ ...m, balance: r2(m.balance) })), owed: owed.map((o) => ({ ...o, amount: r2(o.amount) })), gst_input: r2(gst.v),
    orders: orders.map((o) => ({ ...o, total: r2(o.total), paid: r2(o.paid), pending: r2(Number(o.total) - Number(o.paid)) })),
    stock, stock_value: r2(stock.reduce((s, x) => s + Number(x.value), 0)), inventory_account: r2(inv.v), transport: transport.map((t) => ({ ...t, total: r2(t.total) })),
    balanced: Math.abs(Number(tb.d) - Number(tb.cr)) < 0.01,
  };
}
