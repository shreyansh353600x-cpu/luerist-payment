import { q, one, tx, bad, notFound, HttpError, forbidden } from '../db';
import { Ctx, audit, can, need, hashPassword, tempPassword } from '../auth';
import { nextCode, clean } from '../util';
import { partyPayable, balance } from '../ledger';

export const PARTY_CATEGORIES: Record<string, { prefix: string; module: string; label: string; role?: string }> = {
  manufacturer: { prefix: 'MFR', module: 'manufacturers', label: 'Manufacturer', role: 'manufacturer' },
  supplier: { prefix: 'SUP', module: 'suppliers', label: 'Supplier', role: 'supplier' },
  wallet_holder: { prefix: 'WH', module: 'wallets', label: 'Wallet Holder', role: 'wallet_holder' },
  employee: { prefix: 'EMP', module: 'employees', label: 'Employee' },
  influencer: { prefix: 'INF', module: 'influencers', label: 'Influencer' },
  customer: { prefix: 'CUS', module: 'crm', label: 'Customer' },
  lender: { prefix: 'LND', module: 'funding', label: 'Lender / Investor' },
  organizer: { prefix: 'ORG', module: 'events', label: 'Event Organizer' },
  transporter: { prefix: 'TRN', module: 'contacts', label: 'Transporter' },
  service_provider: { prefix: 'SVC', module: 'contacts', label: 'Service Provider' },
  vendor: { prefix: 'VEN', module: 'contacts', label: 'Vendor' },
  other: { prefix: 'CON', module: 'contacts', label: 'Other Contact' },
};

const FIELDS = [
  'name', 'company_name', 'contact_person', 'phone', 'whatsapp', 'email', 'address', 'city', 'state', 'pincode',
  'gstin', 'designation', 'mfr_status', 'supplier_status', 'status', 'notes',
];

function modulesFor(cats: string[]) {
  return Array.from(new Set(cats.map((c) => PARTY_CATEGORIES[c]?.module || 'contacts')));
}

export function canSeeParty(ctx: Ctx, p: any) {
  if (can(ctx, 'contacts', 'view')) return true;
  return (p.categories || []).some((c: string) => can(ctx, PARTY_CATEGORIES[c]?.module || 'contacts', 'view'));
}

export async function listParties(ctx: Ctx, f: any) {
  const cat = f.category || '';
  if (cat) need(ctx, PARTY_CATEGORIES[cat]?.module || 'contacts', 'view');
  else need(ctx, 'contacts', 'view');
  const params: any[] = [];
  const where: string[] = ['p.deleted_at is null'];
  if (cat) { params.push(cat); where.push(`$${params.length} = any(p.categories)`); }
  if (f.status) {
    params.push(f.status);
    const col = cat === 'manufacturer' ? 'mfr_status' : cat === 'supplier' ? 'supplier_status' : 'status';
    where.push(`p.${col} = $${params.length}`);
  }
  if (f.q) {
    params.push(`%${String(f.q).toLowerCase()}%`);
    where.push(`(lower(p.name) like $${params.length} or lower(coalesce(p.company_name,'')) like $${params.length} or coalesce(p.phone,'') like $${params.length} or lower(coalesce(p.email,'')) like $${params.length} or lower(p.code) like $${params.length})`);
  }
  const rows = await q<any>(
    `select p.*,
      (select coalesce(sum(l.credit - l.debit),0) from journal_lines l join accounts a on a.id = l.account_id where l.party_id = p.id and a.subtype in ('ap','grnb')) as payable,
      (select coalesce(sum(l.debit - l.credit),0) from journal_lines l join accounts a on a.id = l.account_id where l.party_id = p.id and a.subtype = 'ar') as receivable,
      (select coalesce(sum(l.debit - l.credit),0) from journal_lines l join accounts a on a.id = l.account_id where a.party_id = p.id and a.subtype = 'wallet') as wallet_balance,
      (select count(*) from purchase_orders po where po.party_id = p.id and po.deleted_at is null and po.status not in ('cancelled','draft')) as order_count,
      (select count(*) from users u where u.party_id = p.id) as portal_users
     from parties p ${where.length ? 'where ' + where.join(' and ') : ''} order by p.name limit 1000`,
    params,
  );
  return rows;
}

export async function getParty(ctx: Ctx, id: number) {
  const p = await one<any>(`select * from parties where id = $1`, [id]);
  if (!p || p.deleted_at) throw notFound('Contact');
  if (!canSeeParty(ctx, p)) throw forbidden();
  const [orders, payments, users, wallet, expenses, sales] = await Promise.all([
    q<any>(
      `select po.id, po.code, po.order_type, po.status, po.order_date, po.total, po.expected_delivery,
        coalesce((select sum(amount) from payments x where x.against_type='purchase_order' and x.against_id=po.id and x.status='completed' and x.direction='out'),0) as paid
       from purchase_orders po where po.party_id = $1 and po.deleted_at is null order by po.id desc`, [id]),
    q<any>(
      `select pm.*, a.name as account_name from payments pm left join accounts a on a.id = pm.account_id
       where pm.deleted_at is null and (pm.party_id = $1 or pm.paid_personally_by = $1 or pm.assigned_to_party = $1) order by pm.id desc limit 200`, [id]),
    q<any>(`select id, username, full_name, status, last_login_at from users where party_id = $1`, [id]),
    one<any>(`select * from accounts where party_id = $1 and subtype = 'wallet'`, [id]),
    q<any>(`select id, code, title, category, expense_date, total, status, payment_status from expenses where vendor_party_id = $1 and deleted_at is null order by id desc limit 100`, [id]),
    q<any>(`select id, code, invoice_no, order_date, total, status, payment_status from sales_orders where customer_party_id = $1 and deleted_at is null order by id desc limit 100`, [id]),
  ]);
  const ap = await partyPayable('ap', id);
  const grnb = await partyPayable('grnb', id);
  const reimb = await partyPayable('reimb_payable', id);
  const ar = -(await partyPayable('ar', id));
  const loan = await partyPayable('loan', id);
  const borrowing = await partyPayable('borrowing', id);
  return {
    ...p,
    orders, payments, users, expenses, sales,
    wallet: wallet ? { ...wallet, balance: await balance(wallet.id) } : null,
    balances: { payable_invoiced: ap, goods_received_unbilled: grnb, total_payable: ap + grnb, reimbursement_payable: reimb, receivable: ar, loan, borrowing },
  };
}

async function findDuplicate(b: any, exceptId?: number) {
  const conds: string[] = [];
  const params: any[] = [];
  if (b.phone) { params.push(String(b.phone).replace(/\s/g, '')); conds.push(`replace(coalesce(phone,''),' ','') = $${params.length}`); }
  if (b.email) { params.push(String(b.email).toLowerCase()); conds.push(`lower(coalesce(email,'')) = $${params.length}`); }
  if (b.gstin) { params.push(String(b.gstin).toUpperCase()); conds.push(`upper(coalesce(gstin,'')) = $${params.length}`); }
  if (!conds.length) return null;
  params.push(exceptId || 0);
  return one<any>(`select id, code, name, categories from parties where (${conds.join(' or ')}) and id <> $${params.length} and deleted_at is null limit 1`, params);
}

export async function createParty(ctx: Ctx, b: any, c?: any) {
  const cats: string[] = Array.isArray(b.categories) ? b.categories : [b.category || 'other'];
  if (!cats.length || cats.some((x) => !PARTY_CATEGORIES[x])) throw bad('Choose a valid contact category');
  for (const m of modulesFor(cats)) if (!(m === 'contacts' && can(ctx, 'contacts', 'create'))) need(ctx, m, 'create');
  if (!b.name || String(b.name).trim().length < 2) throw bad('Name is required');
  if (!b.force) {
    const dup = await findDuplicate(b);
    if (dup) throw new HttpError(409, `A contact with the same phone/email/GSTIN already exists: ${dup.name} (${dup.code}). Link the existing profile instead of creating a duplicate.`, { duplicate: dup });
  }
  const run = async (cx: any) => {
    const code = await nextCode(PARTY_CATEGORIES[cats[0]].prefix, cx);
    const v = clean(b, FIELDS);
    if (cats.includes('manufacturer') && !v.mfr_status) v.mfr_status = 'prospect';
    if (cats.includes('supplier') && !v.supplier_status) v.supplier_status = 'prospect';
    const row = await one<any>(
      `insert into parties(code, categories, profile, created_by, ${Object.keys(v).join(',')})
       values ($1,$2,$3,$4${Object.keys(v).map((_, i) => `,$${i + 5}`).join('')}) returning *`,
      [code, cats, JSON.stringify(b.profile || {}), ctx.user.id, ...Object.values(v)],
      cx,
    );
    if (cats.includes('wallet_holder')) await ensureWallet(cx, ctx, row, b);
    await audit(ctx, 'create', modulesFor(cats)[0], 'party', row.code, null, row, null, cx);
    return row;
  };
  return c ? run(c) : tx(run);
}

export async function ensureWallet(c: any, ctx: Ctx, party: any, b: any = {}) {
  const ex = await one<any>(`select * from accounts where party_id = $1 and subtype = 'wallet'`, [party.id], c);
  if (ex) return ex;
  const code = await nextCode('W', c, { pad: 4 });
  const acc = await one<any>(
    `insert into accounts(code, name, type, subtype, is_money, party_id, meta) values ($1,$2,'asset','wallet',true,$3,$4) returning *`,
    [code, `Wallet – ${party.name}`, party.id, JSON.stringify({ payment_limit: Number(b.profile?.payment_limit || 0) })],
    c,
  );
  const opening = Number(b.opening_balance || 0);
  if (opening > 0) {
    const { post, acct } = await import('../ledger');
    await post(c, ctx, {
      date: b.opening_date || new Date().toISOString().slice(0, 10), narration: `Opening balance – ${acc.name}`, module: 'wallets', type: 'account', id: acc.id,
      lines: [{ account_id: acc.id, debit: opening }, { account_id: await acct('opening_equity', c), credit: opening }],
    });
  }
  return acc;
}

export async function updateParty(ctx: Ctx, id: number, b: any) {
  return tx(async (c) => {
    const p = await one<any>(`select * from parties where id = $1 for update`, [id], c);
    if (!p) throw notFound('Contact');
    const cats: string[] = Array.isArray(b.categories) && b.categories.length ? b.categories : p.categories;
    for (const m of modulesFor(cats)) if (!(m === 'contacts' && can(ctx, 'contacts', 'edit'))) need(ctx, m, 'edit');
    if (b.phone || b.email || b.gstin) {
      const dup = await findDuplicate({ phone: b.phone, email: b.email, gstin: b.gstin }, id);
      if (dup) throw new HttpError(409, `Another contact already uses this phone/email/GSTIN: ${dup.name} (${dup.code})`, { duplicate: dup });
    }
    const v = clean(b, FIELDS);
    const sets = Object.keys(v).map((k, i) => `${k} = $${i + 2}`);
    const params: any[] = [id, ...Object.values(v)];
    params.push(cats); sets.push(`categories = $${params.length}`);
    if (b.profile) { params.push(JSON.stringify({ ...p.profile, ...b.profile })); sets.push(`profile = $${params.length}`); }
    if (cats.includes('manufacturer') && !p.mfr_status && !v.mfr_status) sets.push(`mfr_status = 'prospect'`);
    if (cats.includes('supplier') && !p.supplier_status && !v.supplier_status) sets.push(`supplier_status = 'prospect'`);
    const row = await one<any>(`update parties set ${sets.join(', ')}, updated_at = now() where id = $1 returning *`, params, c);
    if (cats.includes('wallet_holder')) {
      const w = await ensureWallet(c, ctx, row, b);
      if (b.profile?.payment_limit !== undefined) {
        await c.query(`update accounts set meta = meta || $2 where id = $1`, [w.id, JSON.stringify({ payment_limit: Number(b.profile.payment_limit) || 0 })]);
      }
    }
    await audit(ctx, 'update', modulesFor(cats)[0], 'party', p.code, p, row, b.reason || null, c);
    return row;
  });
}

export async function createPortalUser(ctx: Ctx, partyId: number, b: any) {
  need(ctx, 'users', 'create');
  return tx(async (c) => {
    const p = await one<any>(`select * from parties where id = $1`, [partyId], c);
    if (!p) throw notFound('Contact');
    const cat = b.category || p.categories.find((x: string) => PARTY_CATEGORIES[x]?.role);
    const roleKey = PARTY_CATEGORIES[cat]?.role;
    if (!roleKey) throw bad('Portal logins are available for manufacturers, suppliers and wallet holders');
    const username = String(b.username || '').trim().toLowerCase();
    if (!/^[a-z0-9._-]{3,40}$/.test(username)) throw bad('Username: 3–40 letters, numbers, dot, dash or underscore');
    const exists = await one(`select 1 from users where username = $1 or (email is not null and lower(email) = lower($2))`, [username, b.email || p.email || ''], c);
    if (exists) throw bad('That username or email is already used');
    const pass = tempPassword();
    const u = await one<any>(
      `insert into users(username, email, full_name, phone, password_hash, party_id, must_change_password, created_by)
       values ($1,$2,$3,$4,$5,$6,true,$7) returning id, username`,
      [username, b.email || p.email || null, p.contact_person || p.name, p.phone, await hashPassword(pass), partyId, ctx.user.id],
      c,
    );
    const role = await one<any>(`select id from roles where key = $1`, [roleKey], c);
    await c.query(`insert into user_roles(user_id, role_id) values ($1,$2)`, [u.id, role.id]);
    await audit(ctx, 'create_portal_user', 'users', 'user', u.id, null, { username, party: p.code, role: roleKey }, null, c);
    return { user_id: u.id, username, temporary_password: pass };
  });
}

/** Deletes a contact. With nothing linked it is removed completely; otherwise it is hidden (soft-deleted) so the books stay intact.
 *  A Super Admin can delete a manufacturer/supplier together with all of its orders (their payments, bills and receipts are reversed). */
export async function deleteParty(ctx: Ctx, id: number, b: any) {
  return tx(async (c) => {
    const p = await one<any>(`select * from parties where id = $1 for update`, [id], c);
    if (!p || p.deleted_at) throw notFound('Contact');
    if (!ctx.user.is_super_admin) for (const m of modulesFor(p.categories)) need(ctx, m, 'cancel');
    const reason = b.reason && String(b.reason).trim().length >= 3 ? String(b.reason).trim() : `Contact ${p.name} deleted`;
    const orders = await q<any>(`select * from purchase_orders where party_id = $1 and deleted_at is null for update`, [id], c);
    if (orders.length && !(b.force && ctx.user.is_super_admin)) {
      throw bad(`${p.name} has ${orders.length} order(s). Delete those first, or (Super Admin) tick "also delete all orders".`);
    }
    const { purgePO } = await import('./purchasing');
    const removed: any[] = [];
    for (const po of orders) removed.push({ code: po.code, ...(await purgePO(c, ctx, po, { force: true, reason })) });
    const open = await one<any>(
      `select (select count(*) from payments where (party_id = $1 or paid_personally_by = $1 or assigned_to_party = $1) and status in ('pending_approval','approved','submitted')) as pays,
              (select count(*) from expenses where vendor_party_id = $1 and status = 'pending_approval') as exps`, [id], c);
    if (Number(open.pays) + Number(open.exps) > 0 && !(b.force && ctx.user.is_super_admin)) throw bad(`${p.name} has open payments or expenses waiting. Finish or cancel them first.`);
    await c.query(`update users set status = 'inactive', updated_at = now() where party_id = $1`, [id]);
    await c.query(`delete from sessions where user_id in (select id from users where party_id = $1)`, [id]);
    let mode = 'hidden';
    await c.query('savepoint del_party');
    try {
      await c.query(`update locations set party_id = null where party_id = $1`, [id]);
      await c.query(`delete from parties where id = $1`, [id]);
      await c.query('release savepoint del_party');
      mode = 'deleted';
    } catch {
      await c.query('rollback to savepoint del_party');
      await c.query(`update parties set deleted_at = now(), status = 'inactive', updated_at = now() where id = $1`, [id]);
    }
    await audit(ctx, mode === 'deleted' ? 'delete' : 'soft_delete', modulesFor(p.categories)[0], 'party', p.code, p, { orders: removed }, reason, c);
    return { mode, orders: removed };
  });
}
