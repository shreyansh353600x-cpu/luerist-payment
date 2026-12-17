import { q, one, tx, bad, notFound, Q } from '../db';
import { Ctx, audit, need, can } from '../auth';
import { nextCode, r2, money, needDate, today } from '../util';
import { post, reverse, acct, acctByCode, moneyAccount, ensureFunds } from '../ledger';
import { registerApproval, submitForApproval, pendingFor } from '../approvals';
import { getSetting } from '../setup';
import { createPayment, refreshLinked } from './payments';
import { applyBillCost, revertSourceCost } from './costing';

// Transport and Food sections are filtered views over the same expense records, so nothing is entered twice.
export function moduleForCategory(cat: string) {
  if (cat === 'Transport') return 'transport';
  if (cat === 'Food') return 'food';
  return 'expenses';
}

async function categoryAccount(c: Q, category: string, cls: string, override?: number) {
  if (override) {
    const a = await one<any>(`select * from accounts where id = $1 and type in ('expense','asset') and not is_money`, [override], c);
    if (!a) throw bad('Invalid accounting category');
    return a.id;
  }
  const cats = await getSetting<any[]>('expense_categories');
  const m = cats.find((x) => x.name.toLowerCase() === String(category).toLowerCase());
  if (!m) throw bad(`"${category}" is not a configured expense category. Add it in Settings → Expense categories and map it to an account.`);
  if (cls === 'asset' && m.cls !== 'asset') return acctByCode('1400', c);
  return acctByCode(m.account, c);
}

export async function postExpense(c: Q, ctx: Ctx, e: any) {
  if (Number(e.total) <= 0) {
    await c.query(`update expenses set status = 'approved', approved_by = $2, payment_status = 'paid' where id = $1`, [e.id, ctx.user.id]);
    return null;
  }
  const lines: any[] = [];
  // GST: the claimable share (input tax credit) goes to GST input, the rest is part of the cost
  const itc = e.tax_recoverable === false ? 0 : Number(e.itc_percent ?? 100);
  const claimable = r2((Number(e.tax_amount) * itc) / 100);
  const cost = r2(Number(e.amount) + Number(e.tax_amount) - claimable);
  // inbound transport / charges for an order become part of that order's stock cost
  const toStock = !!e.purchase_order_id && (e.details?.add_to_stock ?? e.category === 'Transport') !== false && cost > 0;
  if (toStock) {
    const r = await applyBillCost(c, { id: e.id, po_id: e.purchase_order_id, other: cost, source_type: 'expense' });
    if (r2(cost - r.to_cogs) > 0) lines.push({ account_id: await acct('inventory', c), debit: r2(cost - r.to_cogs), memo: `${e.title} (added to stock cost)` });
    if (r.to_cogs > 0) lines.push({ account_id: await acct('cogs', c), debit: r.to_cogs, memo: 'Share for units already sold / used' });
  } else if (cost > 0) lines.push({ account_id: e.expense_account_id, debit: cost, memo: e.title });
  if (claimable > 0) lines.push({ account_id: await acct('gst_input', c), debit: claimable, memo: `GST input (claimable ${itc}%)` });
  lines.push({ account_id: await acct('ap', c), party_id: e.vendor_party_id, credit: e.total });
  const je = await post(c, ctx, {
    date: e.expense_date, narration: `Expense ${e.code}: ${e.title}${e.related_label ? ' · ' + e.related_label : ''}`, module: moduleForCategory(e.category), type: 'expense', id: e.id, lines,
  });
  await c.query(`update expenses set status = 'approved', approved_by = $2, journal_entry_id = $3 where id = $1`, [e.id, ctx.user.id, je.id]);
  if (e.pay_mode === 'paid' || e.pay_mode === 'personal') {
    await createPayment(ctx, {
      direction: 'out', amount: e.total, pay_date: e.expense_date, against_type: 'expense', against_id: e.id, party_id: e.vendor_party_id,
      source: e.pay_mode === 'personal' ? 'personal' : 'account', account_id: e.paid_from_account_id, paid_personally_by: e.paid_personally_by,
      mode: e.details?.payment_mode || null, reference: e.details?.payment_reference || null, purpose: e.title, proof_file_id: e.bill_file_id,
    }, { c, skipApproval: true });
  }
  await refreshLinked(c, 'expense', e.id);
  return je;
}

registerApproval('expense', {
  async onApprove(c, ctx, a) {
    const e = await one<any>(`select * from expenses where id = $1 for update`, [a.record_id], c);
    if (!e || e.status !== 'pending_approval') throw bad('Expense is not awaiting approval');
    await postExpense(c, ctx, e);
  },
  async onReject(c, ctx, a, status) {
    await c.query(`update expenses set status = $2 where id = $1`, [a.record_id, status === 'returned' ? 'draft' : 'rejected']);
  },
});

const FIELDS = [
  'category', 'subcategory', 'title', 'description', 'vendor_party_id', 'vendor_name', 'expense_date', 'quantity', 'amount', 'tax_applicable', 'tax_rate',
  'tax_recoverable', 'accounting_class', 'department', 'related_module', 'related_id', 'related_label', 'purchase_order_id', 'details', 'pay_mode',
  'paid_from_account_id', 'paid_personally_by', 'bill_file_id', 'notes',
];

function normalise(b: any) {
  const amount = money(b.amount ?? 0, 'amount', true);
  const taxApplicable = !!b.tax_applicable;
  const rate = taxApplicable ? Number(b.tax_rate || 0) : 0;
  const tax = taxApplicable ? (b.tax_amount !== undefined && b.tax_amount !== '' && b.tax_amount !== null ? r2(b.tax_amount) : r2((amount * rate) / 100)) : 0;
  const itcRaw = b.itc_percent !== undefined && b.itc_percent !== null && b.itc_percent !== '' ? Number(b.itc_percent) : b.tax_recoverable === false ? 0 : 100;
  if (!(itcRaw >= 0 && itcRaw <= 100)) throw bad('GST claimable % must be between 0 and 100');
  const details = { ...(b.details || {}) };
  if (b.category === 'Transport') {
    const parts = ['freight', 'loading', 'other_charges'].map((k) => Number(details[k] || 0));
    const sum = r2(parts.reduce((s, x) => s + x, 0));
    if (sum > 0 && !b.amount) (b as any).__amount = sum;
  }
  if (b.category === 'Food') {
    const sum = r2(Number(details.food_amount || 0) + Number(details.additional_charges || 0));
    if (sum > 0 && !b.amount) (b as any).__amount = sum;
  }
  const amt = (b as any).__amount ?? amount;
  const tax2 = taxApplicable && (b as any).__amount !== undefined && !(b.tax_amount !== undefined && b.tax_amount !== '' && b.tax_amount !== null) ? r2((amt * rate) / 100) : tax;
  return { amount: amt, tax_applicable: taxApplicable, tax_rate: rate, tax_amount: tax2, total: r2(amt + tax2), details, itc_percent: taxApplicable ? itcRaw : 100 };
}

export async function createExpense(ctx: Ctx, b: any, opts: { c?: Q } = {}) {
  const mod = moduleForCategory(b.category);
  need(ctx, mod, 'create');
  if (!b.category) throw bad('Choose a category');
  if (!b.title) throw bad('Expense title is required');
  const date = needDate(b.expense_date || today(), 'expense date');
  const n = normalise(b);
  if (n.total <= 0 && !['Transport'].includes(b.category)) throw bad('Amount is required');
  if (b.pay_mode === 'paid' && !b.paid_from_account_id) throw bad('Choose the account it was paid from');
  if (b.pay_mode === 'personal' && !b.paid_personally_by) throw bad('Choose who paid from personal money');
  const run = async (c: Q) => {
    const accountId = await categoryAccount(c, b.category, b.accounting_class || 'operating', b.expense_account_id ? Number(b.expense_account_id) : undefined);
    if (b.pay_mode === 'paid') await moneyAccount(b.paid_from_account_id, c);
    if (b.bill_no && b.vendor_party_id) {
      const dup = await one<any>(`select code from expenses where vendor_party_id = $1 and details->>'bill_no' = $2 and status <> 'cancelled'`, [b.vendor_party_id, b.bill_no], c);
      if (dup) throw bad(`Duplicate: bill ${b.bill_no} from this vendor is already recorded as ${dup.code}`);
    }
    const code = b.__code || (await nextCode('EXP', c, { fy: true, date }));
    const e = await one<any>(
      `insert into expenses(code, category, subcategory, title, description, vendor_party_id, vendor_name, expense_date, quantity, amount, tax_applicable, tax_rate, tax_amount,
         tax_recoverable, total, accounting_class, expense_account_id, department, related_module, related_id, related_label, purchase_order_id, details, pay_mode,
         paid_from_account_id, paid_personally_by, bill_file_id, notes, status, created_by, itc_percent)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26,$27,$28,'draft',$29,$30) returning *`,
      [code, b.category, b.subcategory || null, b.title, b.description || null, b.vendor_party_id || null, b.vendor_name || null, date, b.quantity || null,
        n.amount, n.tax_applicable, n.tax_rate, n.tax_amount, n.itc_percent > 0, n.total, b.accounting_class || 'operating', accountId,
        b.department || ctx.user.department || null, b.related_module || null, b.related_id || null, b.related_label || null, b.purchase_order_id || null,
        JSON.stringify({ ...n.details, bill_no: b.bill_no || n.details.bill_no || null }), b.pay_mode || 'later', b.paid_from_account_id || null, b.paid_personally_by || null,
        b.bill_file_id || null, b.notes || null, ctx.user.id, n.itc_percent],
      c,
    );
    await audit(ctx, 'create', mod, 'expense', code, null, e, null, c);
    if (!b.save_as_draft) await submitExpenseIn(c, ctx, e, !!b.approve_now);
    return one<any>(`select * from expenses where id = $1`, [e.id], c);
  };
  return opts.c ? run(opts.c) : tx(run);
}

async function submitExpenseIn(c: Q, ctx: Ctx, e: any, approveNow: boolean) {
  if (e.pay_mode === 'paid' && Number(e.total) > 0) await ensureFunds(e.paid_from_account_id, Number(e.total), c);
  await c.query(`update expenses set status = 'pending_approval' where id = $1`, [e.id]);
  if (Number(e.total) <= 0) {
    await postExpense(c, ctx, { ...e, status: 'pending_approval' });
    return;
  }
  const r = await submitForApproval(c, ctx, {
    type: 'expense', module: moduleForCategory(e.category), record_type: 'expense', record_id: e.id,
    title: `${e.category} expense ${e.code}: ${e.title}`, amount: e.total, description: e.description, documents: e.bill_file_id ? [e.bill_file_id] : [],
  }, approveNow);
  if (r.approval_id) await c.query(`update expenses set approval_id = $2 where id = $1`, [e.id, r.approval_id]);
}

export async function updateExpense(ctx: Ctx, id: number, b: any) {
  return tx(async (c) => {
    const e = await one<any>(`select * from expenses where id = $1 for update`, [id], c);
    if (!e) throw notFound('Expense');
    need(ctx, moduleForCategory(e.category), 'edit');
    if (!['draft', 'rejected'].includes(e.status)) throw bad('Only draft or returned expenses can be edited. Approved expenses must be reversed.');
    const merged = { ...e, ...b, details: { ...e.details, ...(b.details || {}) } };
    const n = normalise(merged);
    const accountId = await categoryAccount(c, merged.category, merged.accounting_class, b.expense_account_id ? Number(b.expense_account_id) : undefined);
    const sets: string[] = [];
    const vals: any[] = [id];
    for (const k of FIELDS) {
      if (k in b && !['amount', 'tax_rate', 'tax_applicable', 'tax_recoverable', 'details'].includes(k)) { vals.push(b[k] === '' ? null : b[k]); sets.push(`${k} = $${vals.length}`); }
    }
    for (const [k, v] of Object.entries({ amount: n.amount, tax_applicable: n.tax_applicable, tax_rate: n.tax_rate, tax_amount: n.tax_amount, total: n.total, details: JSON.stringify(n.details), expense_account_id: accountId, status: 'draft', itc_percent: n.itc_percent, tax_recoverable: n.itc_percent > 0 })) {
      vals.push(v); sets.push(`${k} = $${vals.length}`);
    }
    const row = await one<any>(`update expenses set ${sets.join(', ')}, updated_at = now() where id = $1 returning *`, vals, c);
    await audit(ctx, 'update', moduleForCategory(e.category), 'expense', e.code, e, row, null, c);
    if (b.submit) await submitExpenseIn(c, ctx, row, !!b.approve_now);
    return one(`select * from expenses where id = $1`, [id], c);
  });
}

export async function expenseAction(ctx: Ctx, id: number, action: string, b: any) {
  return tx(async (c) => {
    const e = await one<any>(`select * from expenses where id = $1 for update`, [id], c);
    if (!e) throw notFound('Expense');
    const mod = moduleForCategory(e.category);
    if (action === 'submit') {
      need(ctx, mod, 'submit');
      if (!['draft', 'rejected'].includes(e.status)) throw bad('Already submitted');
      await submitExpenseIn(c, ctx, e, !!b.approve_now);
    } else if (action === 'cancel') {
      need(ctx, mod, 'cancel');
      if (!['draft', 'pending_approval', 'rejected'].includes(e.status)) throw bad('Approved expenses must be reversed instead');
      const ap = await pendingFor('expense', id, c);
      if (ap) await c.query(`update approvals set status = 'cancelled', decided_at = now(), decision_note = $2 where id = $1`, [ap.id, b.reason || 'Cancelled']);
      await c.query(`update expenses set status = 'cancelled', payment_status = 'cancelled' where id = $1`, [id]);
    } else if (action === 'reverse') {
      need(ctx, mod, 'cancel');
      if (e.status !== 'approved') throw bad('Only approved expenses can be reversed');
      const open = await one<any>(`select code from payments where against_type = 'expense' and against_id = $1 and status = 'completed' limit 1`, [id], c);
      if (open && !b.reverse_payments) throw bad(`Payment ${open.code} is linked. Tick "also reverse payments" to undo both.`);
      if (b.reverse_payments) {
        const pays = await q<any>(`select * from payments where against_type = 'expense' and against_id = $1 and status = 'completed'`, [id], c);
        for (const p of pays) {
          await reverse(c, ctx, p.journal_entry_id, b.reason);
          await c.query(`update payments set status = 'reversed' where id = $1`, [p.id]);
        }
      }
      if (e.journal_entry_id) await reverse(c, ctx, e.journal_entry_id, b.reason);
      await revertSourceCost(c, ctx, 'expense', id, today());
      await c.query(`update expenses set status = 'cancelled', payment_status = 'cancelled' where id = $1`, [id]);
    } else throw bad('Unknown action');
    await audit(ctx, action, mod, 'expense', e.code, { status: e.status }, { action }, b.reason || null, c);
    return one(`select * from expenses where id = $1`, [id], c);
  });
}

export async function listExpenses(ctx: Ctx, f: any) {
  const view = f.view || 'expenses';
  need(ctx, view, 'view');
  const params: any[] = [];
  const w: string[] = ['e.deleted_at is null'];
  if (view === 'transport') w.push(`e.category = 'Transport'`);
  else if (view === 'food') w.push(`e.category = 'Food'`);
  else if (f.category) { params.push(f.category); w.push(`e.category = $${params.length}`); }
  if (f.status) { params.push(f.status); w.push(`e.status = $${params.length}`); }
  if (f.payment_status) { params.push(f.payment_status); w.push(`e.payment_status = $${params.length}`); }
  if (f.related_module) { params.push(f.related_module); w.push(`e.related_module = $${params.length}`); }
  if (f.related_id) { params.push(Number(f.related_id)); w.push(`e.related_id = $${params.length}`); }
  if (f.purchase_order_id) { params.push(Number(f.purchase_order_id)); w.push(`e.purchase_order_id = $${params.length}`); }
  if (f.from) { params.push(f.from); w.push(`e.expense_date >= $${params.length}`); }
  if (f.to) { params.push(f.to); w.push(`e.expense_date <= $${params.length}`); }
  if (f.mine) { params.push(ctx.user.id); w.push(`e.created_by = $${params.length}`); }
  if (f.q) { params.push(`%${String(f.q).toLowerCase()}%`); w.push(`(lower(e.title) like $${params.length} or lower(e.code) like $${params.length} or lower(coalesce(e.vendor_name,'')) like $${params.length})`); }
  return q<any>(
    `select e.*, p.name as vendor, a.name as account_name, pa.name as paid_from_name, pp.name as personal_name, je.txn_no, u.full_name as created_by_name,
       coalesce((select sum(amount) from payments x where x.against_type='expense' and x.against_id=e.id and x.status='completed'),0) as paid_amount
     from expenses e left join parties p on p.id = e.vendor_party_id left join accounts a on a.id = e.expense_account_id
     left join accounts pa on pa.id = e.paid_from_account_id left join parties pp on pp.id = e.paid_personally_by
     left join journal_entries je on je.id = e.journal_entry_id left join users u on u.id = e.created_by
     ${w.length ? 'where ' + w.join(' and ') : ''} order by e.expense_date desc, e.id desc limit 1000`,
    params,
  );
}

export async function getExpense(ctx: Ctx, id: number) {
  const e = await one<any>(
    `select e.*, p.name as vendor, p.gstin as vendor_gstin, a.name as account_name, a.code as account_code, pa.name as paid_from_name, pp.name as personal_name,
       je.txn_no, u.full_name as created_by_name, ap.full_name as approved_by_name
     from expenses e left join parties p on p.id = e.vendor_party_id left join accounts a on a.id = e.expense_account_id
     left join accounts pa on pa.id = e.paid_from_account_id left join parties pp on pp.id = e.paid_personally_by
     left join journal_entries je on je.id = e.journal_entry_id left join users u on u.id = e.created_by left join users ap on ap.id = e.approved_by where e.id = $1`,
    [id],
  );
  if (!e) throw notFound('Expense');
  if (e.created_by !== ctx.user.id) need(ctx, moduleForCategory(e.category), 'view');
  e.payments = await q<any>(`select pm.*, a.name as account_name from payments pm left join accounts a on a.id = pm.account_id where against_type = 'expense' and against_id = $1 and pm.deleted_at is null order by id`, [id]);
  return e;
}
