// Wallet holders, portal views, notifications, journals, exports and the website integration.
import { q, one, tx, bad, notFound, forbidden, HttpError } from '../db';
import { partyMaterials } from './costing';
import { Ctx, audit, need, can, sha256 } from '../auth';
import { r2, money, today } from '../util';
import { post, reverse, balance, partyPayable, entryWithLines, moneyAccount } from '../ledger';
import { registerApproval, submitForApproval, requestApproval } from '../approvals';
import { getSetting } from '../setup';
import { notify, usersForApproval } from '../notify';
import { listPOs, getPO, poAction } from './purchasing';
import { paymentAction, createPayment } from './payments';
import { createSale } from './sales';

// ───────────────────────── wallet holders ─────────────────────────

export async function walletsOverview(ctx: Ctx) {
  need(ctx, 'wallets', 'view');
  const rows = await q<any>(
    `select p.id, p.code, p.name, p.phone, p.email, p.status, a.id as wallet_account_id, a.code as wallet_code, a.meta,
       coalesce((select sum(debit - credit) from journal_lines l where l.account_id = a.id),0) as balance,
       coalesce((select sum(debit) from journal_lines l join journal_entries e on e.id = l.entry_id where l.account_id = a.id and e.source_type in ('transfer','account')),0) as received,
       coalesce((select sum(amount) from payments pm where pm.account_id = a.id and pm.status = 'completed' and pm.direction = 'out'),0) as paid_out,
       coalesce((select sum(l.credit - l.debit) from journal_lines l join accounts r on r.id = l.account_id where r.subtype = 'reimb_payable' and l.party_id = p.id),0) as reimbursable,
       (select count(*) from payments pm where pm.assigned_to_party = p.id and pm.status in ('approved','submitted')) as open_requests,
       (select count(*) from users u where u.party_id = p.id) as portal_users
     from parties p join accounts a on a.party_id = p.id and a.subtype = 'wallet' where 'wallet_holder' = any(p.categories) order by p.name`,
  );
  const fundRequests = await q<any>(`select a.*, p.name as party_name from approvals a left join parties p on p.id = a.record_id where a.type = 'fund_request' order by a.id desc limit 50`);
  return { rows: rows.map((r) => ({ ...r, payment_limit: Number(r.meta?.payment_limit || 0) })), fund_requests: fundRequests };
}

registerApproval('fund_request', {
  async onApprove(c, ctx, a, extra) {
    const from = Number(extra?.from_account_id);
    if (!from) throw bad('Choose the account to send the funds from');
    const w = await one<any>(`select * from accounts where party_id = $1 and subtype = 'wallet'`, [a.record_id], c);
    if (!w) throw bad('Wallet not found');
    const src = await moneyAccount(from, c);
    const amount = Number(extra?.amount || a.amount);
    const { nextCode } = await import('../util');
    const code = await nextCode('TRF', c, { fy: true });
    const t = await one<any>(
      `insert into transfers(code, transfer_date, from_account_id, to_account_id, amount, purpose, status, approval_id, created_by, approved_by, reference)
       values ($1,$2,$3,$4,$5,$6,'approved',$7,$8,$8,$9) returning *`,
      [code, today(), src.id, w.id, amount, `Wallet funding: ${a.description || a.title}`, a.id, ctx.user.id, extra?.reference || null],
      c,
    );
    const je = await post(c, ctx, {
      date: today(), narration: `Internal transfer ${code}: ${src.name} → ${w.name} (fund request ${a.code})`, module: 'transfers', type: 'transfer', id: t.id,
      lines: [{ account_id: w.id, debit: amount }, { account_id: src.id, credit: amount }],
    });
    await c.query(`update transfers set status = 'completed', journal_entry_id = $2 where id = $1`, [t.id, je.id]);
  },
});

// ───────────────────────── portal (manufacturer / supplier / wallet holder) ─────────────────────────

function partyOf(ctx: Ctx) {
  if (!ctx.user.party_id) throw forbidden('This login is not linked to a manufacturer, supplier or wallet holder profile');
  return ctx.user.party_id;
}

export async function portalSummary(ctx: Ctx) {
  const pid = partyOf(ctx);
  const party = await one<any>(`select id, code, name, company_name, contact_person, phone, email, address, city, state, gstin, categories, profile from parties where id = $1`, [pid]);
  const out: any = { party, portal: ctx.portal };
  if (party.categories.includes('manufacturer') || party.categories.includes('supplier')) {
    const orders = await listPOs(ctx, {}, pid);
    const payments = await q<any>(
      `select pm.id, pm.code, pm.pay_date, pm.amount, pm.mode, pm.reference, pm.direction, pm.against_type, pm.against_id, po.code as order_code
       from payments pm left join purchase_orders po on po.id = pm.against_id and pm.against_type = 'purchase_order'
       where pm.party_id = $1 and pm.status = 'completed' and pm.deleted_at is null order by pm.pay_date desc, pm.id desc`,
      [pid],
    );
    const totalValue = r2(orders.filter((o) => o.status !== 'cancelled').reduce((s, o) => s + Number(o.total), 0));
    const paid = r2(payments.reduce((s, p) => s + (p.direction === 'out' ? 1 : -1) * Number(p.amount), 0));
    out.orders = orders;
    out.payments = payments;
    const mats = await partyMaterials(null, pid);
    if (mats.sites.length || mats.items.length) out.materials = mats;
    out.totals = { order_value: totalValue, received: paid, pending: r2(totalValue - paid), active_orders: orders.filter((o) => !['completed', 'cancelled', 'delivered'].includes(o.status)).length };
  }
  if (party.categories.includes('wallet_holder')) {
    const w = await one<any>(`select * from accounts where party_id = $1 and subtype = 'wallet'`, [pid]);
    if (w) {
      const lines = await q<any>(
        `select e.txn_no, e.entry_date, e.narration, l.debit, l.credit from journal_lines l join journal_entries e on e.id = l.entry_id where l.account_id = $1 order by e.entry_date desc, e.id desc limit 200`,
        [w.id],
      );
      const requests = await q<any>(
        `select pm.*, p.name as party_name, po.code as order_code from payments pm left join parties p on p.id = pm.party_id
         left join purchase_orders po on po.id = pm.against_id and pm.against_type = 'purchase_order'
         where pm.assigned_to_party = $1 and pm.deleted_at is null order by case when pm.status = 'approved' then 0 when pm.status = 'submitted' then 1 else 2 end, pm.id desc limit 100`,
        [pid],
      );
      const fund = await q<any>(`select id, code, amount, status, description, decision_note, created_at from approvals where type = 'fund_request' and record_id = $1 order by id desc limit 20`, [pid]);
      out.wallet = {
        account_id: w.id, balance: await balance(w.id), payment_limit: Number(w.meta?.payment_limit || 0), transactions: lines, requests,
        reimbursable: await partyPayable('reimb_payable', pid), fund_requests: fund,
        received: r2(lines.filter((l) => /transfer|Opening/i.test(l.narration)).reduce((s, l) => s + Number(l.debit), 0)),
        paid: r2(lines.reduce((s, l) => s + Number(l.credit), 0)),
      };
    }
  }
  return out;
}

export async function portalOrder(ctx: Ctx, id: number) {
  return getPO(ctx, id, partyOf(ctx));
}

export async function portalOrderAction(ctx: Ctx, id: number, action: string, b: any) {
  const pid = partyOf(ctx);
  const po = await one<any>(`select party_id, status from purchase_orders where id = $1`, [id]);
  if (!po || po.party_id !== pid) throw forbidden('This order is not yours');
  if (!['status', 'change_request'].includes(action)) throw forbidden();
  return poAction(ctx, id, action, b);
}

export async function portalPaymentSubmit(ctx: Ctx, id: number, b: any) {
  partyOf(ctx);
  return paymentAction(ctx, id, 'submit', b);
}

export async function portalFundRequest(ctx: Ctx, b: any) {
  const pid = partyOf(ctx);
  const amount = money(b.amount);
  const party = await one<any>(`select * from parties where id = $1`, [pid]);
  if (!party.categories.includes('wallet_holder')) throw forbidden();
  return tx(async (c) => {
    const a = await requestApproval(c, ctx, {
      type: 'fund_request', module: 'wallets', record_type: 'party', record_id: pid, title: `Fund request from ${party.name}`, amount, description: b.purpose || null,
    });
    return a;
  });
}

// ───────────────────────── notifications ─────────────────────────

export async function listNotifications(ctx: Ctx, f: any) {
  const rows = await q<any>(
    `select * from notifications where user_id = $1 and dismissed_at is null and (snoozed_until is null or snoozed_until < now())
       and ($2::text is null or category = $2) and ($3::boolean is not true or read_at is null)
     order by (read_at is null) desc, case priority when 'high' then 0 when 'medium' then 1 else 2 end, created_at desc limit 200`,
    [ctx.user.id, f.category || null, f.unread === '1' || f.unread === true],
  );
  const counts = await one<any>(
    `select count(*) filter (where read_at is null) as unread, count(*) filter (where read_at is null and priority = 'high') as high
     from notifications where user_id = $1 and dismissed_at is null and (snoozed_until is null or snoozed_until < now())`,
    [ctx.user.id],
  );
  // group repeated alerts of the same category
  const groups: Record<string, number> = {};
  for (const r of rows) if (!r.read_at) groups[r.category] = (groups[r.category] || 0) + 1;
  return { rows, counts, groups };
}

export async function notificationAction(ctx: Ctx, id: number | 'all', action: string, b: any) {
  const own = id === 'all' ? '' : 'and id = $2';
  const params: any[] = id === 'all' ? [ctx.user.id] : [ctx.user.id, id];
  if (action === 'read') await q(`update notifications set read_at = coalesce(read_at, now()) where user_id = $1 ${own}`, params);
  else if (action === 'ack') await q(`update notifications set acknowledged_at = now(), read_at = coalesce(read_at, now()) where user_id = $1 ${own}`, params);
  else if (action === 'snooze') {
    const hours = Math.min(168, Math.max(1, Number(b.hours || 24)));
    await q(`update notifications set snoozed_until = now() + ($${params.length + 1} || ' hours')::interval, read_at = coalesce(read_at, now()) where user_id = $1 ${own}`, [...params, String(hours)]);
  } else if (action === 'dismiss') {
    const n = id === 'all' ? null : await one<any>(`select action_required, acknowledged_at from notifications where user_id = $1 and id = $2`, params);
    if (n && n.action_required && !n.acknowledged_at) throw bad('This alert needs action — acknowledge it instead of dismissing');
    await q(`update notifications set dismissed_at = now() where user_id = $1 ${own} ${id === 'all' ? 'and not (action_required and acknowledged_at is null)' : ''}`, params);
  } else throw bad('Unknown action');
  return { ok: true };
}

// ───────────────────────── ledger ─────────────────────────

export async function listJournals(ctx: Ctx, f: any) {
  need(ctx, 'ledger', 'view');
  return q<any>(
    `select e.*, u.full_name as created_by_name, (select sum(debit) from journal_lines l where l.entry_id = e.id) as amount
     from journal_entries e left join users u on u.id = e.created_by
     where ($1::text is null or e.source_module = $1) and ($2::date is null or e.entry_date >= $2) and ($3::date is null or e.entry_date <= $3)
       and ($4::text is null or e.txn_no ilike $4 or e.narration ilike $4) and ($5::boolean or e.status = 'posted')
     order by e.id desc limit 500`,
    [f.module || null, f.from || null, f.to || null, f.q ? `%${f.q}%` : null, f.show_reversed === '1'],
  );
}

export async function getJournal(ctx: Ctx, id: number) {
  need(ctx, 'ledger', 'view');
  const e = await entryWithLines(id);
  if (!e) throw notFound('Entry');
  return e;
}

export async function chartOfAccounts(ctx: Ctx) {
  if (!can(ctx, 'ledger', 'view') && !can(ctx, 'accounts', 'view')) need(ctx, 'ledger', 'view');
  return q<any>(
    `select a.*, p.name as party_name, coalesce(sum(l.debit),0) as debit, coalesce(sum(l.credit),0) as credit,
       coalesce(sum(l.debit - l.credit),0) as balance from accounts a left join journal_lines l on l.account_id = a.id left join parties p on p.id = a.party_id
     group by a.id, p.name order by a.code`,
  );
}

registerApproval('journal', {
  async onApprove(c, ctx, a) {
    const p = a.payload || {};
    const je = await post(c, ctx, { date: p.date, narration: `Manual journal: ${p.narration}`, module: 'ledger', type: 'manual_journal', id: a.id, lines: p.lines });
    await c.query(`update approvals set payload = payload || $2 where id = $1`, [a.id, JSON.stringify({ journal_entry_id: je.id, txn_no: je.txn_no })]);
  },
});

export async function createManualJournal(ctx: Ctx, b: any) {
  need(ctx, 'ledger', 'create');
  if (!b.narration || b.narration.length < 5) throw bad('Narration is required');
  const lines = (b.lines || []).map((l: any) => ({ account_id: Number(l.account_id), party_id: l.party_id ? Number(l.party_id) : null, debit: r2(l.debit || 0), credit: r2(l.credit || 0), memo: l.memo || null }));
  const dr = r2(lines.reduce((s: number, l: any) => s + l.debit, 0));
  const cr = r2(lines.reduce((s: number, l: any) => s + l.credit, 0));
  if (lines.length < 2 || dr !== cr || dr === 0) throw bad(`Debits (₹${dr}) must equal credits (₹${cr})`);
  const ids = lines.map((l: any) => l.account_id);
  const accts = await q<any>(`select id, is_money from accounts where id = any($1)`, [ids]);
  if (accts.length !== new Set(ids).size) throw bad('Unknown account in lines');
  return tx(async (c) => {
    const a = await requestApproval(c, ctx, {
      type: 'journal', module: 'ledger', record_type: 'manual_journal', record_id: 0, title: `Manual journal: ${b.narration}`, amount: dr,
      description: b.reason || b.narration, payload: { date: b.date || today(), narration: b.narration, lines },
    });
    return a;
  });
}

export async function reverseJournal(ctx: Ctx, id: number, reason: string) {
  need(ctx, 'ledger', 'cancel');
  const e = await one<any>(`select * from journal_entries where id = $1`, [id]);
  if (!e) throw notFound('Entry');
  if (e.source_type !== 'manual_journal') throw bad(`This entry belongs to ${e.source_module} ${e.source_type}. Reverse it from that record so all linked balances stay in sync.`);
  return tx((c) => reverse(c, ctx, id, reason));
}

// ───────────────────────── website integration ─────────────────────────

export async function websiteOrder(apiKey: string | null, body: any) {
  const cfg = await getSetting<any>('integration');
  if (!apiKey || !cfg?.website_api_key_hash || sha256(apiKey) !== cfg.website_api_key_hash) throw new HttpError(401, 'Invalid API key');
  const sys: any = { user: { id: null, full_name: 'Website integration', is_super_admin: false, party_id: null, department: null }, perms: {}, roles: [], portal: 'system', ip: 'webhook', ua: 'webhook', sessionId: '' };
  const log = async (status: string, message: string) => {
    await q(`insert into integration_log(source, event, status, message, payload) values ('website','order',$1,$2,$3)`, [status, message, JSON.stringify(body).slice(0, 20000)]);
    await q(`update settings set value = value || $1, updated_at = now() where key = 'integration'`, [JSON.stringify(status === 'failed' ? { last_status: 'Sync Failed' } : { last_status: 'Connected', last_sync_at: new Date().toISOString() })]);
  };
  try {
    if (!body?.order_id) throw bad('order_id is required');
    const paid = ['paid', 'captured', 'success'].includes(String(body.payment_status || '').toLowerCase());
    const res: any = await createSale(sys, {
      channel: 'website', source_order_id: String(body.order_id), order_date: (body.date || today()).slice(0, 10),
      customer_name: body.customer?.name, customer_phone: body.customer?.phone, customer_email: body.customer?.email, customer_address: body.customer?.address,
      place_of_supply: body.customer?.state, items: (body.items || []).map((i: any) => ({ sku: i.sku, qty: i.qty, unit_price: i.price, discount: i.discount || 0 })),
      shipping: body.shipping || 0, payment_method: body.payment_method, fulfilment_status: 'processing',
      payment: paid && cfg.payment_account_id ? { received: true, account_id: cfg.payment_account_id, method: body.payment_method, reference: body.payment_reference || body.order_id } : undefined,
    }, { system: true });
    await log(res.duplicate ? 'duplicate' : 'ok', res.duplicate ? `Order ${body.order_id} already synced as ${res.code}` : `Order ${body.order_id} → ${res.invoice_no}`);
    return { ok: true, duplicate: !!res.duplicate, id: res.id, invoice_no: res.invoice_no };
  } catch (e: any) {
    await log('failed', e.message);
    throw e;
  }
}

export async function retryIntegration(ctx: Ctx, logId: number) {
  need(ctx, 'settings', 'manage');
  const l = await one<any>(`select * from integration_log where id = $1`, [logId]);
  if (!l || l.status !== 'failed') throw bad('Only failed sync entries can be retried');
  const cfg = await getSetting<any>('integration');
  const sys: any = { user: { id: ctx.user.id, full_name: ctx.user.full_name }, perms: {}, roles: [], portal: 'system', ip: ctx.ip, ua: ctx.ua, sessionId: '' };
  const body = l.payload;
  const paid = ['paid', 'captured', 'success'].includes(String(body.payment_status || '').toLowerCase());
  const res: any = await createSale(sys, {
    channel: 'website', source_order_id: String(body.order_id), order_date: (body.date || today()).slice(0, 10),
    customer_name: body.customer?.name, customer_phone: body.customer?.phone, customer_email: body.customer?.email, customer_address: body.customer?.address,
    items: (body.items || []).map((i: any) => ({ sku: i.sku, qty: i.qty, unit_price: i.price, discount: i.discount || 0 })), shipping: body.shipping || 0,
    payment: paid && cfg.payment_account_id ? { received: true, account_id: cfg.payment_account_id, reference: body.order_id } : undefined,
  }, { system: true });
  await q(`insert into integration_log(source, event, status, message) values ('website','retry','ok',$1)`, [`Retried log #${logId} → ${res.invoice_no || res.code}`]);
  return res;
}

// ───────────────────────── search ─────────────────────────

export async function globalSearch(ctx: Ctx, term: string) {
  const t = `%${String(term || '').toLowerCase()}%`;
  if (String(term || '').length < 2) return [];
  const out: any[] = [];
  if (can(ctx, 'contacts', 'view') || can(ctx, 'manufacturers', 'view') || can(ctx, 'suppliers', 'view')) {
    for (const p of await q<any>(`select id, code, name, categories from parties where deleted_at is null and (lower(name) like $1 or lower(code) like $1 or coalesce(phone,'') like $1) limit 6`, [t])) {
      out.push({ type: 'Contact', label: `${p.name}`, sub: `${p.code} · ${p.categories.join(', ')}`, link: `/contacts/${p.id}` });
    }
  }
  if (can(ctx, 'purchase_orders', 'view')) {
    for (const p of await q<any>(`select po.id, po.code, p.name, po.status from purchase_orders po join parties p on p.id = po.party_id where po.deleted_at is null and (lower(po.code) like $1 or lower(p.name) like $1) limit 6`, [t])) {
      out.push({ type: 'Order', label: p.code, sub: `${p.name} · ${p.status}`, link: `/purchase-orders/${p.id}` });
    }
  }
  if (can(ctx, 'sales', 'view')) {
    for (const s of await q<any>(`select id, invoice_no, customer_name, total from sales_orders where deleted_at is null and (lower(invoice_no) like $1 or lower(coalesce(customer_name,'')) like $1) limit 6`, [t])) {
      out.push({ type: 'Sale', label: s.invoice_no, sub: `${s.customer_name || ''} · ₹${s.total}`, link: `/sales/${s.id}` });
    }
  }
  if (can(ctx, 'inventory', 'view') || can(ctx, 'sales', 'view')) {
    for (const p of await q<any>(`select id, sku, name, shade from products where deleted_at is null and lower(sku || ' ' || name || ' ' || coalesce(shade,'')) like $1 limit 6`, [t])) {
      out.push({ type: 'Product', label: `${p.name}${p.shade ? ' – ' + p.shade : ''}`, sub: p.sku, link: `/inventory?product=${p.id}` });
    }
  }
  if (can(ctx, 'payments', 'view')) {
    for (const p of await q<any>(`select id, code, amount, reference from payments where deleted_at is null and (lower(code) like $1 or lower(coalesce(reference,'')) like $1) limit 5`, [t])) {
      out.push({ type: 'Payment', label: p.code, sub: `₹${p.amount}${p.reference ? ' · ' + p.reference : ''}`, link: `/payments?open=${p.id}` });
    }
  }
  if (can(ctx, 'expenses', 'view')) {
    for (const e of await q<any>(`select id, code, title, total from expenses where deleted_at is null and (lower(code) like $1 or lower(title) like $1) limit 5`, [t])) {
      out.push({ type: 'Expense', label: e.code, sub: `${e.title} · ₹${e.total}`, link: `/expenses?open=${e.id}` });
    }
  }
  if (can(ctx, 'ledger', 'view')) {
    for (const e of await q<any>(`select id, txn_no, narration from journal_entries where lower(txn_no) like $1 limit 5`, [t])) {
      out.push({ type: 'Transaction', label: e.txn_no, sub: e.narration, link: `/ledger?entry=${e.id}` });
    }
  }
  return out;
}
