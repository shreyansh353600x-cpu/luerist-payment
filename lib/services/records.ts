// Record-based modules: events, influencer collaborations, campaigns, technology, documents, compliance,
// refunds, support tickets, purchase requests, product costing and tasks.
import { q, one, tx, bad, notFound, forbidden, Q } from '../db';
import { Ctx, audit, need, can } from '../auth';
import { nextCode, r2, money, needDate, today, addMonths } from '../util';
import { post, acct, acctByCode, moneyAccount } from '../ledger';
import { registerApproval, submitForApproval, pendingFor } from '../approvals';
import { MODULE_DEFS, COLUMN_KEYS, allFields, costSheet } from '../modulesConfig';
import { allocateFEFO, addMovement, createMovement } from './inventory';
import { createPayment } from './payments';
import { createPO } from './purchasing';
import { notify, partyUsers } from '../notify';

function def(module: string) {
  const d = MODULE_DEFS[module];
  if (!d) throw notFound('Module');
  return d;
}

function canSeeConfidential(ctx: Ctx) {
  return ctx.user.is_super_admin || can(ctx, 'documents', 'manage');
}

function split(module: string, b: any, existing?: any) {
  const d = def(module);
  const cols: any = {};
  const data: any = { ...(existing?.data || {}) };
  const fields = allFields(d);
  const merged = { ...(existing ? { ...existing.data, ...pick(existing) } : {}), ...b };
  for (const f of fields) {
    if (!(f.k in b)) continue;
    let v = b[f.k];
    if (v === '') v = null;
    if (f.type === 'money' || f.type === 'number' || f.type === 'percent') v = v === null || v === undefined ? null : Number(v);
    if (f.type === 'yesno') v = !!v;
    if (COLUMN_KEYS.includes(f.k)) cols[f.k] = v;
    else data[f.k] = v;
  }
  // required fields that are visible
  for (const f of fields) {
    const visible = !f.showIf || f.showIf(merged);
    if (f.req && visible) {
      const v = merged[f.k];
      if (v === undefined || v === null || v === '' || (Array.isArray(v) && !v.length)) throw bad(`Please fill: ${f.label}`);
    }
  }
  for (const f of fields) {
    if ((f.type === 'date') && merged[f.k] && !/^\d{4}-\d{2}-\d{2}$/.test(String(merged[f.k]))) throw bad(`Invalid ${f.label}`);
    if ((f.type === 'money') && merged[f.k] != null && merged[f.k] !== '' && (Number(merged[f.k]) < 0 || !isFinite(Number(merged[f.k])))) throw bad(`Invalid ${f.label}`);
  }
  if (cols.files) cols.files = (cols.files || []).map(Number).filter(Boolean);
  return { cols, data };
}

function pick(r: any) {
  const o: any = {};
  for (const k of COLUMN_KEYS) if (k in r) o[k] = r[k];
  return o;
}

async function derive(c: Q, module: string, cols: any, data: any, existing?: any) {
  if (module === 'costing') {
    const pid = Number(data.product_id || existing?.data?.product_id);
    const p = await one<any>(`select name, shade, sku from products where id = $1`, [pid], c);
    if (!p) throw bad('Choose a product');
    if (!cols.title && !existing?.title) cols.title = `${p.name}${p.shade ? ' – ' + p.shade : ''} (${p.sku})`;
    Object.assign(data, { computed: costSheet({ ...(existing?.data || {}), ...data }) });
  }
  if (module === 'purchase_requests') {
    const qty = Number(data.qty ?? existing?.data?.qty ?? 0);
    const price = Number(data.expected_price ?? existing?.data?.expected_price ?? 0);
    if (qty && price) cols.amount = r2(qty * price);
  }
  if (module === 'influencers') {
    const t = data.collab_type ?? existing?.data?.collab_type;
    if (t === 'barter' && !('amount' in cols)) cols.amount = 0;
  }
}

export async function listRecords(ctx: Ctx, module: string, f: any) {
  const d = def(module);
  need(ctx, d.perm, 'view');
  const params: any[] = [module];
  const w = [`r.module = $1`, `r.deleted_at is null`];
  if (f.status) { params.push(f.status); w.push(`r.status = $${params.length}`); }
  if (f.party_id) { params.push(Number(f.party_id)); w.push(`r.party_id = $${params.length}`); }
  if (f.user_id) { params.push(Number(f.user_id)); w.push(`r.user_id = $${params.length}`); }
  if (f.q) { params.push(`%${String(f.q).toLowerCase()}%`); w.push(`(lower(r.title) like $${params.length} or lower(r.code) like $${params.length})`); }
  const rows = await q<any>(
    `select r.*, p.name as party_name, u.full_name as user_name, cu.full_name as created_by_name
     from records r left join parties p on p.id = r.party_id left join users u on u.id = r.user_id left join users cu on cu.id = r.created_by
     where ${w.join(' and ')} order by coalesce(r.due_date, r.start_date, r.created_at::date) desc, r.id desc limit 1000`,
    params,
  );
  const visible = rows.filter((r) => !(module === 'documents' && r.data?.confidential && !canSeeConfidential(ctx)));
  if (module === 'campaigns' || module === 'events' || module === 'influencers' || module === 'technology') {
    const ids = visible.map((r) => r.id);
    if (ids.length) {
      const spend = await q<any>(
        `select related_id, coalesce(sum(total),0) as spent from expenses where related_module = $1 and related_id = any($2) and status = 'approved' group by related_id`,
        [module, ids],
      );
      for (const r of visible) r.spent = Number(spend.find((s) => s.related_id === r.id)?.spent || 0);
    }
  }
  return visible;
}

export async function getRecord(ctx: Ctx, module: string, id: number) {
  const d = def(module);
  const r = await one<any>(
    `select r.*, p.name as party_name, p.phone as party_phone, p.email as party_email, p.address as party_address, u.full_name as user_name, cu.full_name as created_by_name
     from records r left join parties p on p.id = r.party_id left join users u on u.id = r.user_id left join users cu on cu.id = r.created_by
     where r.id = $1 and r.module = $2 and r.deleted_at is null`,
    [id, module],
  );
  if (!r) throw notFound(d.singular);
  const mine = module === 'tasks' && r.user_id === ctx.user.id;
  if (!mine) need(ctx, d.perm, 'view');
  if (module === 'documents' && r.data?.confidential && !canSeeConfidential(ctx)) throw forbidden('This document is confidential');
  r.files_meta = r.files?.length ? await q<any>(`select id, name, mime, size, created_at from files where id = any($1)`, [r.files]) : [];
  r.expenses = await q<any>(
    `select e.id, e.code, e.category, e.title, e.expense_date, e.total, e.status, e.payment_status, e.accounting_class,
       coalesce((select sum(amount) from payments x where x.against_type='expense' and x.against_id=e.id and x.status='completed'),0) as paid
     from expenses e where e.related_module = $1 and e.related_id = $2 and e.status <> 'cancelled' order by e.expense_date, e.id`,
    [module, id],
  );
  const approvedExp = r.expenses.filter((e: any) => e.status === 'approved');
  r.summary = {};
  if (module === 'events') {
    const locId = r.data?.location_id;
    r.stock = locId
      ? await q<any>(`select b.product_id, b.batch_id, b.qty, p.sku, p.name, p.shade, bt.batch_no from stock_balances b join products p on p.id = b.product_id left join batches bt on bt.id = b.batch_id where b.location_id = $1 order by p.name`, [locId])
      : [];
    r.movements = await q<any>(
      `select m.*, p.sku, p.name, p.shade, fl.name as from_name, tl.name as to_name from stock_movements m join products p on p.id = m.product_id
       left join locations fl on fl.id = m.from_location_id left join locations tl on tl.id = m.to_location_id
       where m.ref_module = 'events' and m.ref_id = $1 and m.deleted_at is null order by m.id`,
      [id],
    );
    r.sales = locId
      ? await q<any>(
          `select s.id, s.invoice_no, s.order_date, s.customer_name, s.taxable_total, s.tax_total, s.total, s.payment_method, s.payment_status, s.status,
             (select coalesce(sum(cost),0) from sales_items i where i.sales_order_id = s.id) as cogs
           from sales_orders s where s.location_id = $1 and s.status <> 'cancelled' order by s.id`,
          [locId],
        )
      : [];
    const byMode: Record<string, number> = {};
    for (const s of r.sales) byMode[s.payment_method || 'Other'] = r2((byMode[s.payment_method || 'Other'] || 0) + Number(s.total));
    const revenue = r2(r.sales.reduce((t: number, s: any) => t + Number(s.taxable_total), 0));
    const cogs = r2(r.sales.reduce((t: number, s: any) => t + Number(s.cogs), 0));
    const expenses = r2(approvedExp.filter((e: any) => e.accounting_class !== 'asset').reduce((t: number, e: any) => t + Number(e.total), 0));
    const deposits = r2(approvedExp.filter((e: any) => e.accounting_class === 'asset').reduce((t: number, e: any) => t + Number(e.total), 0));
    const allocated = r2(r.movements.filter((m: any) => m.movement_type === 'event_allocation' && m.status === 'completed').reduce((t: number, m: any) => t + Number(m.qty), 0));
    const returned = r2(r.movements.filter((m: any) => m.movement_type === 'event_return' && m.status === 'completed').reduce((t: number, m: any) => t + Number(m.qty), 0));
    r.summary = {
      gross_sales: r2(r.sales.reduce((t: number, s: any) => t + Number(s.total), 0)), revenue, cogs, expenses, deposits, by_mode: byMode,
      profit: r2(revenue - cogs - expenses), allocated, returned, at_event: r2(r.stock.reduce((t: number, s: any) => t + Number(s.qty), 0)),
      expense_by_category: approvedExp.reduce((m: any, e: any) => ({ ...m, [e.category]: r2((m[e.category] || 0) + Number(e.total)) }), {}),
    };
  }
  if (module === 'influencers') {
    r.movements = await q<any>(
      `select m.*, p.sku, p.name, p.shade, bt.batch_no, fl.name as from_name from stock_movements m join products p on p.id = m.product_id left join batches bt on bt.id = m.batch_id
       left join locations fl on fl.id = m.from_location_id where m.ref_module = 'influencers' and m.ref_id = $1 order by m.id`,
      [id],
    );
    const productCost = r2(r.movements.filter((m: any) => m.status === 'completed').reduce((t: number, m: any) => t + Number(m.qty) * Number(m.unit_cost), 0));
    const cash = r2(approvedExp.filter((e: any) => e.category === 'Influencer Marketing').reduce((t: number, e: any) => t + Number(e.total), 0));
    const shipping = r2(approvedExp.filter((e: any) => e.category === 'Transport').reduce((t: number, e: any) => t + Number(e.total), 0));
    const other = r2(approvedExp.filter((e: any) => !['Influencer Marketing', 'Transport'].includes(e.category)).reduce((t: number, e: any) => t + Number(e.total), 0));
    const paid = r2(approvedExp.reduce((t: number, e: any) => t + Number(e.paid), 0));
    r.summary = { product_cost: productCost, cash, shipping, other, total_cost: r2(productCost + cash + shipping + other), cash_agreed: Number(r.amount || 0), paid,
      pending_cash: r2(Math.max(0, Number(r.amount || 0) - cash)), revenue: Number(r.data?.attributed_revenue || 0) };
  }
  if (module === 'campaigns') {
    const spend = r2(approvedExp.reduce((t: number, e: any) => t + Number(e.total), 0));
    const d2 = r.data || {};
    r.summary = { spend, budget: Number(r.amount || 0), remaining: r2(Number(r.amount || 0) - spend), roas: spend ? r2(Number(d2.attributed_revenue || 0) / spend) : 0,
      ctr: d2.impressions ? r2((Number(d2.clicks || 0) / Number(d2.impressions)) * 100) : 0, cpc: d2.clicks ? r2(spend / Number(d2.clicks)) : 0,
      cost_per_conversion: d2.conversions ? r2(spend / Number(d2.conversions)) : 0 };
  }
  if (module === 'technology' || module === 'documents' || module === 'compliance') {
    r.summary = { paid: r2(approvedExp.reduce((t: number, e: any) => t + Number(e.total), 0)), days_left: r.due_date ? Math.round((Date.parse(r.due_date) - Date.parse(today())) / 864e5) : null };
  }
  if (module === 'costing') {
    const pid = Number(r.data?.product_id);
    const act = await one<any>(
      `select (select sum(qty) from sales_items si join sales_orders so on so.id = si.sales_order_id where si.product_id = $1 and so.status <> 'cancelled') as units,
              (select sum(taxable) from sales_items si join sales_orders so on so.id = si.sales_order_id where si.product_id = $1 and so.status <> 'cancelled') as revenue,
              (select sum(cost) from sales_items si join sales_orders so on so.id = si.sales_order_id where si.product_id = $1 and so.status <> 'cancelled') as cogs,
              (select sum(discount) from sales_items si join sales_orders so on so.id = si.sales_order_id where si.product_id = $1 and so.status <> 'cancelled') as discounts,
              (select case when sum(m.qty) > 0 then sum(m.qty * m.unit_cost) / sum(m.qty) end from stock_movements m where m.product_id = $1 and m.movement_type = 'purchase_receipt' and m.status = 'completed') as avg_cost`,
      [pid],
    );
    const p = await one<any>(`select * from products where id = $1`, [pid]);
    r.product = p;
    r.summary = { ...costSheet(r.data), actual: { units: Number(act.units || 0), revenue: r2(act.revenue), cogs: r2(act.cogs), discounts: r2(act.discounts), avg_cost: r2(act.avg_cost || p?.base_cost || 0),
      avg_net_price: Number(act.units) ? r2(Number(act.revenue) / Number(act.units)) : 0, gross_margin: r2(Number(act.revenue || 0) - Number(act.cogs || 0)) } };
  }
  if (module === 'purchase_requests') {
    const quotes = (r.data?.quotes || []).map((x: any, i: number) => {
      const qty = Number(r.data?.qty || 0);
      const base = qty * Number(x.unit_price || 0);
      const total = r2(base + (base * Number(x.tax_pct || 0)) / 100 + Number(x.shipping || 0));
      return { ...x, index: i, total };
    });
    const names = quotes.length ? await q<any>(`select id, name from parties where id = any($1)`, [quotes.map((x: any) => Number(x.party_id)).filter(Boolean)]) : [];
    for (const x of quotes) x.party_name = names.find((n: any) => n.id === Number(x.party_id))?.name;
    const valid = quotes.filter((x: any) => x.total > 0);
    r.summary = { quotes, best: valid.length ? valid.reduce((a: any, b: any) => (a.total <= b.total ? a : b)).index : null, po: r.data?.po_id ? await one(`select id, code, status from purchase_orders where id = $1`, [r.data.po_id]) : null };
  }
  r.approval = r.approval_id ? await one(`select id, code, status, decision_note from approvals where id = $1`, [r.approval_id]) : null;
  return r;
}

export async function saveRecord(ctx: Ctx, module: string, b: any, id?: number) {
  const d = def(module);
  return tx(async (c) => {
    let existing: any = null;
    if (id) {
      existing = await one<any>(`select * from records where id = $1 and module = $2 and deleted_at is null for update`, [id, module], c);
      if (!existing) throw notFound(d.singular);
      need(ctx, d.perm, 'edit');
      if (existing.status === 'pending_approval') throw bad('This record is waiting for approval and cannot be edited');
    } else need(ctx, d.perm, 'create');
    const { cols, data } = split(module, b, existing);
    await derive(c, module, cols, data, existing);
    if (id) {
      const sets: string[] = [];
      const vals: any[] = [id];
      for (const [k, v] of Object.entries(cols)) { vals.push(v); sets.push(`${k} = $${vals.length}`); }
      vals.push(JSON.stringify(data)); sets.push(`data = $${vals.length}`);
      vals.push(ctx.user.id); sets.push(`updated_by = $${vals.length}`);
      if (b.status && d.statuses.includes(b.status)) { vals.push(b.status); sets.push(`status = $${vals.length}`); }
      const row = await one<any>(`update records set ${sets.join(', ')}, updated_at = now() where id = $1 returning *`, vals, c);
      await audit(ctx, 'update', d.perm, module, row.code, pick(existing), pick(row), null, c);
      return row;
    }
    const code = await nextCode(d.prefix, c, { fy: ['refunds', 'purchase_requests', 'events'].includes(module) });
    const status = b.status && d.statuses.includes(b.status) ? b.status : d.defaultStatus;
    const keys = Object.keys(cols);
    const row = await one<any>(
      `insert into records(module, code, status, data, created_by, updated_by${keys.map((k) => ', ' + k).join('')})
       values ($1,$2,$3,$4,$5,$5${keys.map((_, i) => `, $${i + 6}`).join('')}) returning *`,
      [module, code, status, JSON.stringify({ ...data, history: [{ at: new Date().toISOString(), by: ctx.user.full_name, action: 'created' }] }), ctx.user.id, ...keys.map((k) => cols[k])],
      c,
    );
    if (module === 'tasks' && row.user_id && row.user_id !== ctx.user.id) {
      await notify(c, [row.user_id], { category: 'task', title: `New task: ${row.title}`, body: row.due_date ? `Deadline ${row.due_date}` : '', module: 'tasks', record_id: String(row.id), link: `/my?tab=tasks`, priority: data.priority === 'urgent' || data.priority === 'high' ? 'high' : 'medium', dedupe_key: `task-new:${row.id}` });
    }
    await audit(ctx, 'create', d.perm, module, code, null, pick(row), null, c);
    return row;
  });
}

for (const [type, module] of [['purchase_request', 'purchase_requests'], ['influencer_collab', 'influencers'], ['refund', 'refunds']] as const) {
  registerApproval(type, {
    async onApprove(c, ctx, a) {
      await c.query(`update records set status = 'approved', updated_at = now() where id = $1`, [a.record_id]);
    },
    async onReject(c, ctx, a, status) {
      await c.query(`update records set status = $2, updated_at = now() where id = $1`, [a.record_id, status === 'returned' ? MODULE_DEFS[module].defaultStatus : 'rejected']);
    },
  });
}

async function history(c: Q, ctx: Ctx, id: number, action: string, note?: string) {
  await c.query(`update records set data = jsonb_set(data, '{history}', coalesce(data->'history','[]'::jsonb) || $2::jsonb), updated_at = now() where id = $1`, [
    id, JSON.stringify([{ at: new Date().toISOString(), by: ctx.user.full_name, action, note: note || null }]),
  ]);
}

async function ensureEventLocation(c: Q, r: any) {
  if (r.data?.location_id) return Number(r.data.location_id);
  const name = `Event: ${r.title} (${r.code})`.slice(0, 120);
  const loc = await one<any>(`insert into locations(name, type, address) values ($1,'event',$2) on conflict (name) do update set active = true returning id`, [name, r.data?.venue || null], c);
  await c.query(`update records set data = data || $2 where id = $1`, [r.id, JSON.stringify({ location_id: loc.id })]);
  return loc.id;
}

export async function recordAction(ctx: Ctx, module: string, id: number, action: string, b: any) {
  const d = def(module);
  const r0 = await one<any>(`select * from records where id = $1 and module = $2 and deleted_at is null`, [id, module]);
  if (!r0) throw notFound(d.singular);

  // ── generic ──
  if (action === 'status') {
    const own = module === 'tasks' && r0.user_id === ctx.user.id;
    if (!own) need(ctx, d.perm, b.status === 'cancelled' ? 'cancel' : 'edit');
    if (!d.statuses.includes(b.status)) throw bad('Unknown status');
    if (b.status === 'approved' && d.approvalType) throw bad('Use "Submit for approval" — approval is recorded through the approvals inbox');
    if (own && !can(ctx, d.perm, 'edit') && !['in_progress', 'pending_review', 'on_hold'].includes(b.status)) throw forbidden('You can only move your task to In progress, Pending review or On hold');
    return tx(async (c) => {
      await c.query(`update records set status = $2, updated_by = $3, updated_at = now() where id = $1`, [id, b.status, ctx.user.id]);
      if (module === 'tasks' && b.status === 'completed') await c.query(`update records set data = data || $2 where id = $1`, [id, JSON.stringify({ completion_date: today() })]);
      await history(c, ctx, id, `status → ${b.status}`, b.note);
      if (module === 'tasks' && own && r0.created_by && r0.created_by !== ctx.user.id) {
        await notify(c, [r0.created_by], { category: 'task', title: `${r0.title}: ${b.status.replace(/_/g, ' ')}`, body: b.note || '', module: 'tasks', record_id: String(id), link: `/tasks?open=${id}`, priority: 'low', dedupe_key: `task-st:${id}:${b.status}:${Date.now()}` });
      }
      await audit(ctx, 'status', d.perm, module, r0.code, { status: r0.status }, { status: b.status }, b.note || null, c);
      return { ok: true };
    });
  }
  if (action === 'submit') {
    need(ctx, d.perm, 'submit');
    if (!d.approvalType) throw bad('This record does not need approval');
    if (r0.status === 'pending_approval') throw bad('Already waiting for approval');
    return tx(async (c) => {
      await c.query(`update records set status = 'pending_approval' where id = $1`, [id]);
      const res = await submitForApproval(c, ctx, { type: d.approvalType!, module: d.perm, record_type: module, record_id: id, title: `${d.singular} ${r0.code}: ${r0.title}`, amount: r0.amount, description: r0.data?.purpose || r0.data?.reason || null, documents: r0.files || [] }, !!b.approve_now);
      if (res.approval_id) await c.query(`update records set approval_id = $2 where id = $1`, [id, res.approval_id]);
      await history(c, ctx, id, 'submitted for approval');
      return { ok: true, status: res.status };
    });
  }
  if (action === 'delete') {
    const linked = await one<any>(
      `select (select count(*) from expenses where related_module = $1 and related_id = $2 and status in ('approved','pending_approval')) as exp,
              (select count(*) from stock_movements where ref_module = $1 and ref_id = $2 and status = 'completed') as mov`,
      [module, id],
    );
    const hasMoney = Number(linked.exp) > 0 || Number(linked.mov) > 0;
    if (hasMoney && !(b.force && ctx.user.is_super_admin)) throw bad('This record has linked expenses or stock movements. Cancel it instead, or reverse those first. (Super Admin can force-delete; linked entries stay in the books.)');
    if (!['draft', 'planned', 'requested', 'open', 'not_started', 'active', 'cancelled', 'rejected'].includes(r0.status) && !ctx.user.is_super_admin) need(ctx, d.perm, 'manage');
    else need(ctx, d.perm, 'cancel');
    return tx(async (c) => {
      const ap = await pendingFor(module, id, c);
      if (ap) await c.query(`update approvals set status = 'cancelled', decided_at = now() where id = $1`, [ap.id]);
      if (hasMoney) await c.query(`update records set deleted_at = now(), updated_by = $2 where id = $1`, [id, ctx.user.id]);
      else await c.query(`delete from records where id = $1`, [id]);
      await audit(ctx, 'delete', d.perm, module, r0.code, pick(r0), null, b.reason || null, c);
      return { ok: true };
    });
  }

  // ── events ──
  if (module === 'events' && ['allocate', 'return', 'damage'].includes(action)) {
    need(ctx, 'inventory', 'create');
    need(ctx, 'events', 'edit');
    const locId = await tx((c) => ensureEventLocation(c, r0));
    const fromLoc = action === 'allocate' ? Number(b.from_location_id) : locId;
    const toLoc = action === 'allocate' ? locId : action === 'return' ? Number(b.to_location_id) : null;
    if (action !== 'damage' && !(fromLoc && toLoc)) throw bad('Choose the location');
    const lines = (b.items || []).filter((x: any) => Number(x.qty) > 0);
    if (!lines.length) throw bad('Enter quantities');
    for (const it of lines) {
      await createMovement(ctx, {
        type: action === 'allocate' ? 'event_allocation' : action === 'return' ? 'event_return' : 'damage', product_id: it.product_id, batch_id: it.batch_id || null,
        from_location_id: fromLoc, to_location_id: toLoc || undefined, qty: it.qty, reason: `${r0.code} ${r0.title}${b.note ? ' · ' + b.note : ''}`, ref_module: 'events', ref_id: id,
      });
    }
    await tx((c) => history(c, ctx, id, action === 'allocate' ? 'stock allocated' : action === 'return' ? 'unsold stock returned' : 'damaged stock recorded'));
    return { ok: true };
  }

  // ── influencer product dispatch ──
  if (module === 'influencers' && action === 'dispatch') {
    need(ctx, 'influencers', 'edit');
    need(ctx, 'inventory', 'create');
    const items = (b.items || r0.data?.products || []).filter((x: any) => Number(x.qty) > 0 && x.product_id);
    if (!items.length) throw bad('Add products to dispatch');
    const loc = Number(b.from_location_id);
    if (!loc) throw bad('Choose the location the products leave from');
    return tx(async (c) => {
      let cost = 0;
      const date = b.date || today();
      const moved: any[] = [];
      for (const it of items) {
        const allocs = await allocateFEFO(c, Number(it.product_id), loc, Number(it.qty));
        for (const a of allocs) {
          const m = await addMovement(c, ctx, { date, product_id: Number(it.product_id), batch_id: a.batch_id, from: loc, qty: a.qty, type: 'influencer_dispatch', unit_cost: a.unit_cost, ref_module: 'influencers', ref_id: id, reason: `Barter to ${r0.title}` });
          moved.push(m.id);
          cost += a.qty * a.unit_cost;
        }
      }
      cost = r2(cost);
      if (cost > 0) {
        const je = await post(c, ctx, {
          date, narration: `Barter products to influencer · ${r0.code} ${r0.title}`, module: 'influencers', type: 'influencer_dispatch', id,
          lines: [{ account_id: await acctByCode('6090', c), party_id: r0.party_id, debit: cost, memo: 'Product cost (not a sale)' }, { account_id: await acct('inventory', c), credit: cost }],
        });
        await c.query(`update stock_movements set journal_entry_id = $2 where id = any($1)`, [moved, je.id]);
      }
      await c.query(`update records set status = case when status in ('draft','negotiation','approved','product_pending_dispatch') then 'product_shipped' else status end,
        data = data || $2, updated_at = now() where id = $1`, [id, JSON.stringify({ tracking: b.tracking || r0.data?.tracking || null, shipped_on: date })]);
      await history(c, ctx, id, 'products dispatched', `Cost ₹${cost}${b.tracking ? ' · tracking ' + b.tracking : ''}`);
      await audit(ctx, 'dispatch', 'influencers', 'influencers', r0.code, null, { items, cost }, null, c);
      return { ok: true, cost };
    });
  }

  // ── technology renewal ──
  if (module === 'technology' && action === 'renew') {
    need(ctx, 'technology', 'edit');
    const freq = r0.data?.billing_frequency;
    const months = ({ monthly: 1, quarterly: 3, yearly: 12 } as any)[freq];
    if (!months) throw bad('Set a billing frequency first');
    const next = addMonths(r0.due_date || today(), months);
    await q(`update records set due_date = $2, status = 'active', updated_at = now() where id = $1`, [id, next]);
    await tx((c) => history(c, ctx, id, 'renewed', `Next renewal ${next}`));
    return { ok: true, due_date: next };
  }

  // ── document versions ──
  if (module === 'documents' && action === 'new_version') {
    need(ctx, 'documents', 'edit');
    if (!b.file_id) throw bad('Upload the new file');
    const versions = [...(r0.data?.versions || []), { version: r0.data?.version || 'v1', files: r0.files, replaced_at: new Date().toISOString(), by: ctx.user.full_name, note: b.note || null }];
    await q(`update records set files = $2, data = data || $3, updated_at = now() where id = $1`, [id, [Number(b.file_id)], JSON.stringify({ versions, version: b.version || `v${versions.length + 1}` })]);
    await tx((c) => history(c, ctx, id, 'new version uploaded', b.note));
    return { ok: true };
  }

  // ── tasks ──
  if (module === 'tasks' && action === 'submit_work') {
    if (r0.user_id !== ctx.user.id) need(ctx, 'tasks', 'edit');
    const subs = [...(r0.data?.submissions || []), { at: new Date().toISOString(), by: ctx.user.full_name, note: b.note || '', files: (b.files || []).map(Number) }];
    await q(`update records set status = 'pending_review', data = data || $2, files = files || $3::int[], updated_at = now() where id = $1`, [id, JSON.stringify({ submissions: subs }), (b.files || []).map(Number)]);
    if (r0.created_by && r0.created_by !== ctx.user.id) await notify(null as any, [r0.created_by], { category: 'task', title: `Work submitted: ${r0.title}`, body: b.note || '', module: 'tasks', record_id: String(id), link: `/tasks?open=${id}`, priority: 'medium', action_required: true, dedupe_key: `task-sub:${id}:${subs.length}` });
    return { ok: true };
  }
  if (module === 'tasks' && action === 'review') {
    need(ctx, 'tasks', 'approve');
    const st = b.decision === 'approve' ? 'completed' : 'revision_required';
    await q(`update records set status = $2, data = data || $3, updated_at = now() where id = $1`, [id, st, JSON.stringify({ feedback: b.feedback || r0.data?.feedback || null, ...(st === 'completed' ? { completion_date: today() } : {}) })]);
    if (r0.user_id) await notify(null as any, [r0.user_id], { category: 'task', title: `${r0.title}: ${st === 'completed' ? 'approved' : 'needs changes'}`, body: b.feedback || '', module: 'tasks', record_id: String(id), link: `/my?tab=tasks`, priority: 'medium', dedupe_key: `task-rev:${id}:${Date.now()}` });
    await tx((c) => history(c, ctx, id, st === 'completed' ? 'approved' : 'revision requested', b.feedback));
    return { ok: true };
  }

  // ── purchase requests → order ──
  if (module === 'purchase_requests' && action === 'create_order') {
    need(ctx, 'purchase_orders', 'create');
    if (r0.status !== 'approved') throw bad('Approve the purchase request first');
    const quotes = r0.data?.quotes || [];
    const quote = quotes[Number(b.quote_index)];
    if (!quote?.party_id) throw bad('Choose a quotation with a supplier / manufacturer');
    const party = await one<any>(`select * from parties where id = $1`, [Number(quote.party_id)]);
    const type = party.categories.includes('manufacturer') && !party.categories.includes('supplier') ? 'manufacturing' : party.categories.includes('supplier') ? 'supply' : 'manufacturing';
    const prod = r0.data?.product_id ? await one<any>(`select * from products where id = $1`, [Number(r0.data.product_id)]) : null;
    const po = await createPO(ctx, {
      order_type: type, party_id: party.id, save_as_draft: true, gst_applicable: Number(quote.tax_pct || 0) > 0, gst_rate: Number(quote.tax_pct || 0),
      shipping_charges: Number(quote.shipping || 0), payment_terms: quote.terms || null, notes: `From purchase request ${r0.code}`,
      items: [{ product_id: prod?.id || null, product_name: prod?.name || r0.title, shade: prod?.shade || null, sku: prod?.sku || null, unit: r0.data?.unit || 'pcs', moq: quote.moq || null, quantity: Number(r0.data?.qty), unit_price: Number(quote.unit_price) }],
      allow_below_moq: true,
    });
    await q(`update records set status = 'ordered', data = data || $2, updated_at = now() where id = $1`, [id, JSON.stringify({ po_id: po.id, selected_quote: Number(b.quote_index) })]);
    await tx((c) => history(c, ctx, id, 'order created', po.code));
    return { ok: true, po_id: po.id };
  }

  // ── refund settlement ──
  if (module === 'refunds' && action === 'settle') {
    need(ctx, 'refunds', 'edit');
    if (!['approved', 'processing', 'partially_refunded'].includes(r0.status)) throw bad('Approve the refund first');
    const amount = money(b.amount);
    const date = needDate(b.date || today(), 'date');
    const type = r0.data?.refund_type;
    return tx(async (c) => {
      const acc = await moneyAccount(b.account_id, c);
      let note = '';
      if (['manufacturer_refund', 'supplier_refund', 'cancelled_deal', 'advance_refund'].includes(type)) {
        const po = r0.data?.purchase_order_id ? await one<any>(`select * from purchase_orders where lower(code) = lower($1) and deleted_at is null`, [String(r0.data.purchase_order_id).trim()], c) : null;
        if (r0.data?.purchase_order_id && !po) throw bad(`Order ${r0.data.purchase_order_id} not found`);
        if (po && !['draft', 'pending_approval', 'cancelled', 'rejected'].includes(po.status)) {
          await createPayment(ctx, { direction: 'in', amount, pay_date: date, against_type: 'purchase_order', against_id: po.id, party_id: po.party_id, account_id: acc.id, mode: b.mode, reference: b.reference, purpose: `Refund ${r0.code}` }, { c, skipApproval: true });
        } else {
          const pay = await one<any>(`insert into payments(code, direction, pay_date, party_id, account_id, amount, mode, reference, purpose, against_type, status, created_by)
            values ($1,'in',$2,$3,$4,$5,$6,$7,$8,'advance','pending_approval',$9) returning *`,
            [await nextCode('RV', c, { fy: true, date }), date, po?.party_id || r0.party_id, acc.id, amount, b.mode || null, b.reference || null, `Refund ${r0.code}${po ? ' · ' + po.code : ''}`, ctx.user.id], c);
          const { postPayment } = await import('./payments');
          await postPayment(c, ctx, pay);
        }
        if (b.write_off_remaining) {
          const remaining = r2(Number(r0.data?.original_amount || 0) - amount - Number(r0.data?.settled_amount || 0));
          if (remaining > 0) {
            await post(c, ctx, { date, narration: `Not refunded on ${r0.code} — written off`, module: 'refunds', type: 'refund_writeoff', id,
              lines: [{ account_id: await acctByCode('5020', c), debit: remaining, memo: b.write_off_reason || 'Settlement deduction' }, { account_id: await acct('ap', c), party_id: r0.party_id, credit: remaining }] });
            note = ` · ₹${remaining} written off`;
          }
        }
      } else if (['event_booking', 'other'].includes(type) && r0.data?.expense_ref) {
        const e = await one<any>(`select * from expenses where lower(code) = lower($1)`, [String(r0.data.expense_ref).trim()], c);
        if (!e) throw bad(`Expense ${r0.data.expense_ref} not found`);
        const code = await nextCode('RV', c, { fy: true, date });
        const je = await post(c, ctx, { date, narration: `Refund ${r0.code} against ${e.code}: ${e.title}`, module: 'refunds', type: 'refund', id,
          lines: [{ account_id: acc.id, debit: amount }, { account_id: e.expense_account_id, credit: amount, memo: 'Refund reduces the cost' }] });
        await c.query(`insert into payments(code, direction, pay_date, party_id, account_id, amount, mode, reference, purpose, against_type, against_id, status, journal_entry_id, created_by)
          values ($1,'in',$2,$3,$4,$5,$6,$7,$8,'refund',$9,'completed',$10,$11)`, [code, date, r0.party_id, acc.id, amount, b.mode || null, b.reference || null, `Refund ${r0.code}`, id, je.id, ctx.user.id]);
      } else if (['customer_refund'].includes(type)) {
        const sale = r0.data?.sale_ref ? await one<any>(`select * from sales_orders where lower(invoice_no) = lower($1)`, [String(r0.data.sale_ref).trim()], c) : null;
        if (!sale) throw bad('Enter the related invoice number on the refund');
        await createPayment(ctx, { direction: 'out', amount, pay_date: date, against_type: 'sales_order', against_id: sale.id, party_id: sale.customer_party_id, account_id: acc.id, mode: b.mode, reference: b.reference, purpose: `Refund ${r0.code}`, allow_overpayment: true }, { c, skipApproval: true });
      } else {
        throw bad('Nothing to settle for this refund type — use Exchange / status instead');
      }
      const settled = r2(Number(r0.data?.settled_amount || 0) + amount);
      const st = settled >= Number(r0.amount || 0) - 0.5 ? 'refunded' : 'partially_refunded';
      await c.query(`update records set status = $2, data = data || $3, updated_at = now() where id = $1`, [id, st, JSON.stringify({ settled_amount: settled, settlements: [...(r0.data?.settlements || []), { date, amount, account: acc.name, mode: b.mode, reference: b.reference }] })]);
      await history(c, ctx, id, `refund ${r0.data?.refund_type?.startsWith('customer') ? 'paid' : 'received'}`, `₹${amount} · ${acc.name}${note}`);
      await audit(ctx, 'settle', 'refunds', 'refunds', r0.code, null, { amount, account: acc.name }, null, c);
      return { ok: true, status: st };
    });
  }
  throw bad('Unknown action');
}
