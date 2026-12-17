// Super Admin: edit and delete any record, and reset all business data.
// Finalised money records are never silently erased: "delete" reverses every ledger entry (dated like the original, so every
// period still adds up), puts stock back, and hides the record; "edit" does that and re-creates the record with the same number.
import { q, one, tx, bad, notFound, forbidden, sharedTx, Q } from '../db';
import { revertSourceCost, revertGRNCost } from './costing';
import { Ctx, audit, checkPassword } from '../auth';
import { r2, today } from '../util';
import { refreshLinked, createPayment, postPayment } from './payments';
import { createExpense } from './expenses';
import { createTransfer, createTradingEntry } from './money';
import { createFunding, repayFunding, getFunding } from './funding';
import { createSale } from './sales';
import { createGRN, createPurchaseBill } from './purchasing';
import { addMovement } from './inventory';
import { pendingFor } from '../approvals';

export function needSuper(ctx: Ctx) {
  if (!ctx.user.is_super_admin) throw forbidden('Only the Super Admin can edit or delete finalised records');
}
const why = (b: any, d = 'Deleted by Super Admin') => (b?.reason && String(b.reason).trim().length >= 3 ? String(b.reason).trim() : d);

/** Reverse a journal entry on its own date so every period stays correct. */
async function voidEntry(c: Q, ctx: Ctx, id: number | null | undefined, reason: string) {
  if (!id) return;
  const e = await one<any>(`select id, entry_date, status from journal_entries where id = $1`, [id], c);
  if (!e || e.status !== 'posted') return;
  const { reverse } = await import('../ledger');
  await reverse(c, ctx, id, reason, e.entry_date);
}

async function voidEntriesFor(c: Q, ctx: Ctx, sourceTypes: string[], sourceId: any, reason: string) {
  const rows = await q<any>(`select id from journal_entries where source_type = any($1) and source_id = $2 and status = 'posted' order by id`, [sourceTypes, String(sourceId)], c);
  for (const r of rows) await voidEntry(c, ctx, r.id, reason);
}

async function cancelPendingApprovals(c: Q, recordType: string, id: number, reason: string) {
  await c.query(`update approvals set status = 'cancelled', decided_at = now(), decision_note = $3 where record_type = $1 and record_id = $2 and status = 'pending'`, [recordType, id, reason]);
}

/** Frees the old number so the edited copy can keep it. */
async function retireCode(c: Q, table: string, id: number, cols: string[] = ['code']) {
  const row = await one<any>(`select ${cols.join(', ')} from ${table} where id = $1`, [id], c);
  await c.query(`update ${table} set ${cols.map((k) => `${k} = ${k} || '~v' || id`).join(', ')}, deleted_at = now() where id = $1`, [id]);
  return row;
}

async function checkNoNegativeStock(c: Q, productIds: number[]) {
  if (!productIds.length) return;
  const neg = await one<any>(
    `select p.name, p.sku, l.name as location, b.qty from stock_balances b join products p on p.id = b.product_id join locations l on l.id = b.location_id where b.product_id = any($1) and b.qty < 0 limit 1`,
    [productIds], c);
  if (neg) throw bad(`Not possible: ${neg.name} (${neg.sku}) would go below zero at ${neg.location} — those units were already sold or moved. Undo that first.`);
}

// ───────────────────────── payments ─────────────────────────

async function voidPayment(c: Q, ctx: Ctx, p: any, reason: string) {
  if (p.status === 'completed') await voidEntry(c, ctx, p.journal_entry_id, reason);
  await cancelPendingApprovals(c, 'payment', p.id, reason);
  await c.query(`update payments set status = $2, updated_at = now() where id = $1`, [p.id, p.status === 'completed' ? 'reversed' : 'cancelled']);
  await refreshLinked(c, p.against_type, p.against_id);
  if (p.against_type === 'payslip') {
    const ps = await one<any>(`select net, (select coalesce(sum(amount),0) from payments x where x.against_type = 'payslip' and x.against_id = $1 and x.status = 'completed') as paid from payslips where id = $1`, [p.against_id], c);
    if (ps) await c.query(`update payslips set status = $2 where id = $1`, [p.against_id, Number(ps.paid) <= 0 ? 'unpaid' : Number(ps.paid) >= Number(ps.net) - 0.5 ? 'paid' : 'partially_paid']);
  }
}

export async function deletePayment(ctx: Ctx, id: number, b: any) {
  needSuper(ctx);
  return tx(async (c) => {
    const p = await one<any>(`select * from payments where id = $1 and deleted_at is null for update`, [id], c);
    if (!p) throw notFound('Payment');
    await voidPayment(c, ctx, p, why(b));
    await c.query(`update payments set deleted_at = now() where id = $1`, [id]);
    await audit(ctx, 'delete', 'payments', 'payment', p.code, p, null, why(b), c);
    return { ok: true };
  });
}

export async function editPayment(ctx: Ctx, id: number, b: any) {
  needSuper(ctx);
  return sharedTx(async (c) => {
    const p = await one<any>(`select * from payments where id = $1 and deleted_at is null for update`, [id], c);
    if (!p) throw notFound('Payment');
    const reason = why(b, 'Edited by Super Admin');
    if (p.status !== 'completed') {
      const keys = ['amount', 'pay_date', 'account_id', 'mode', 'reference', 'purpose', 'notes', 'party_id', 'proof_file_id'].filter((k) => k in b);
      if (!keys.length) return p;
      const row = await one<any>(`update payments set ${keys.map((k, i) => `${k} = $${i + 2}`).join(', ')}, updated_at = now() where id = $1 returning *`, [id, ...keys.map((k) => (b[k] === '' ? null : b[k]))], c);
      if ('amount' in b) await c.query(`update approvals set amount = $2 where record_type = 'payment' and record_id = $1 and status = 'pending'`, [id, b.amount]);
      await audit(ctx, 'edit', 'payments', 'payment', p.code, p, row, reason, c);
      return row;
    }
    await voidPayment(c, ctx, p, reason);
    const old = await retireCode(c, 'payments', id);
    const m = { ...p, ...b };
    const personal = m.paid_personally_by && (b.source === 'personal' || (!('source' in b) && p.paid_personally_by));
    const np = await createPayment(ctx, {
      __code: old.code, direction: m.direction, amount: m.amount, pay_date: m.pay_date, party_id: m.party_id, against_type: m.against_type, against_id: m.against_id,
      account_id: personal ? null : m.account_id, source: personal ? 'personal' : 'account', paid_personally_by: personal ? m.paid_personally_by : null,
      mode: m.mode, reference: m.reference, purpose: m.purpose, notes: (m.notes || '').replace(' [entry:record]', '').replace('[entry:record]', '').trim(), proof_file_id: m.proof_file_id,
      allow_overpayment: true, allow_duplicate: true,
    }, { skipApproval: true });
    await audit(ctx, 'edit', 'payments', 'payment', old.code, p, np, reason, c);
    return np;
  });
}

// ───────────────────────── expenses ─────────────────────────

async function voidExpense(c: Q, ctx: Ctx, e: any, reason: string) {
  const pays = await q<any>(`select * from payments where against_type = 'expense' and against_id = $1 and status not in ('reversed','cancelled','failed') and deleted_at is null`, [e.id], c);
  for (const p of pays) await voidPayment(c, ctx, p, reason);
  if (e.status === 'approved') { await voidEntry(c, ctx, e.journal_entry_id, reason); await revertSourceCost(c, ctx, 'expense', e.id, e.expense_date); }
  await cancelPendingApprovals(c, 'expense', e.id, reason);
  await c.query(`update expenses set status = 'cancelled', payment_status = 'cancelled', updated_at = now() where id = $1`, [e.id]);
  return pays;
}

export async function deleteExpense(ctx: Ctx, id: number, b: any) {
  needSuper(ctx);
  return tx(async (c) => {
    const e = await one<any>(`select * from expenses where id = $1 and deleted_at is null for update`, [id], c);
    if (!e) throw notFound('Expense');
    const pays = await voidExpense(c, ctx, e, why(b));
    await c.query(`update payments set deleted_at = now() where id = any($1)`, [pays.map((p) => p.id)]);
    await c.query(`update expenses set deleted_at = now() where id = $1`, [id]);
    await audit(ctx, 'delete', 'expenses', 'expense', e.code, e, null, why(b), c);
    return { ok: true };
  });
}

/** Edit of an approved expense: reverse it (and its payments), then post the corrected copy with the same number. */
export async function editApprovedExpense(ctx: Ctx, id: number, b: any) {
  needSuper(ctx);
  return sharedTx(async (c) => {
    const e = await one<any>(`select * from expenses where id = $1 and deleted_at is null for update`, [id], c);
    if (!e) throw notFound('Expense');
    const reason = why(b, 'Edited by Super Admin');
    const pays = await voidExpense(c, ctx, e, reason);
    await c.query(`update payments set deleted_at = now() where id = any($1)`, [pays.map((p) => p.id)]);
    const old = await retireCode(c, 'expenses', id);
    const m = { ...e, ...b, details: { ...(e.details || {}), ...(b.details || {}) } };
    const ne = await createExpense(ctx, {
      __code: old.code, category: m.category, subcategory: m.subcategory, title: m.title, description: m.description, vendor_party_id: m.vendor_party_id, vendor_name: m.vendor_name,
      expense_date: m.expense_date, quantity: m.quantity, amount: m.amount, tax_applicable: m.tax_applicable, tax_rate: m.tax_rate, tax_amount: 'tax_amount' in b ? b.tax_amount : undefined,
      tax_recoverable: m.tax_recoverable, itc_percent: m.itc_percent, accounting_class: m.accounting_class, expense_account_id: 'category' in b && b.category !== e.category ? undefined : m.expense_account_id,
      department: m.department, related_module: m.related_module, related_id: m.related_id, related_label: m.related_label, purchase_order_id: m.purchase_order_id,
      details: m.details, pay_mode: m.pay_mode, paid_from_account_id: m.paid_from_account_id, paid_personally_by: m.paid_personally_by, bill_file_id: m.bill_file_id, bill_no: m.details?.bill_no,
      notes: m.notes, approve_now: true,
    });
    // payments made separately later (not part of the expense itself) are re-recorded against the corrected copy
    if (m.pay_mode === 'later') {
      let left = Number(ne.total);
      for (const p of pays.filter((x) => x.status === 'completed')) {
        const amt = r2(Math.min(left, Number(p.amount)));
        if (amt <= 0) break;
        await createPayment(ctx, { direction: 'out', amount: amt, pay_date: p.pay_date, party_id: p.party_id, against_type: 'expense', against_id: ne.id, account_id: p.account_id,
          source: p.paid_personally_by ? 'personal' : 'account', paid_personally_by: p.paid_personally_by, mode: p.mode, reference: p.reference, purpose: p.purpose, allow_duplicate: true }, { skipApproval: true });
        left = r2(left - amt);
      }
    }
    await audit(ctx, 'edit', 'expenses', 'expense', old.code, e, ne, reason, c);
    return one(`select * from expenses where id = $1`, [ne.id], c);
  });
}

// ───────────────────────── transfers ─────────────────────────

async function voidTransfer(c: Q, ctx: Ctx, t: any, reason: string) {
  if (t.status === 'completed') await voidEntry(c, ctx, t.journal_entry_id, reason);
  await cancelPendingApprovals(c, 'transfer', t.id, reason);
  await c.query(`update transfers set status = $2 where id = $1`, [t.id, t.status === 'completed' ? 'reversed' : 'cancelled']);
}

export async function deleteTransfer(ctx: Ctx, id: number, b: any) {
  needSuper(ctx);
  return tx(async (c) => {
    const t = await one<any>(`select * from transfers where id = $1 and deleted_at is null for update`, [id], c);
    if (!t) throw notFound('Transfer');
    await voidTransfer(c, ctx, t, why(b));
    await c.query(`update transfers set deleted_at = now() where id = $1`, [id]);
    await audit(ctx, 'delete', 'transfers', 'transfer', t.code, t, null, why(b), c);
    return { ok: true };
  });
}

export async function editTransfer(ctx: Ctx, id: number, b: any) {
  needSuper(ctx);
  return sharedTx(async (c) => {
    const t = await one<any>(`select * from transfers where id = $1 and deleted_at is null for update`, [id], c);
    if (!t) throw notFound('Transfer');
    const reason = why(b, 'Edited by Super Admin');
    await voidTransfer(c, ctx, t, reason);
    const old = await retireCode(c, 'transfers', id);
    const m = { ...t, ...b };
    const nt = await createTransfer(ctx, { __code: old.code, from_account_id: m.from_account_id, to_account_id: m.to_account_id, amount: m.amount, charges: m.charges, transfer_date: m.transfer_date,
      transfer_time: m.transfer_time, purpose: m.purpose, mode: m.mode, reference: m.reference, notes: m.notes, proof_file_id: m.proof_file_id }, { approveNow: true });
    await audit(ctx, 'edit', 'transfers', 'transfer', old.code, t, nt, reason, c);
    return nt;
  });
}

// ───────────────────────── trading results ─────────────────────────

export async function deleteTradingEntry(ctx: Ctx, id: number, b: any) {
  needSuper(ctx);
  return tx(async (c) => {
    const t = await one<any>(`select * from trading_entries where id = $1 and deleted_at is null for update`, [id], c);
    if (!t) throw notFound('Trading entry');
    if (t.status === 'posted') await voidEntry(c, ctx, t.journal_entry_id, why(b));
    await c.query(`update trading_entries set status = 'reversed', deleted_at = now() where id = $1`, [id]);
    await audit(ctx, 'delete', 'trading', 'trading_entry', id, t, null, why(b), c);
    return { ok: true };
  });
}

export async function editTradingEntry(ctx: Ctx, id: number, b: any) {
  needSuper(ctx);
  return sharedTx(async (c) => {
    const t = await one<any>(`select * from trading_entries where id = $1 and deleted_at is null for update`, [id], c);
    if (!t) throw notFound('Trading entry');
    if (t.status === 'posted') await voidEntry(c, ctx, t.journal_entry_id, why(b, 'Edited by Super Admin'));
    await c.query(`update trading_entries set status = 'reversed', deleted_at = now() where id = $1`, [id]);
    const m = { ...t, ...b };
    const nt = await createTradingEntry(ctx, { account_id: m.account_id, entry_date: m.entry_date, realized_pl: m.realized_pl, unrealized_pl: m.unrealized_pl, charges: m.charges, notes: m.notes });
    await audit(ctx, 'edit', 'trading', 'trading_entry', id, t, nt, why(b, 'Edited by Super Admin'), c);
    return nt;
  });
}

// ───────────────────────── funding & repayments ─────────────────────────

async function voidRepayment(c: Q, ctx: Ctx, r: any, reason: string) {
  if (r.status !== 'completed') return;
  await voidEntry(c, ctx, r.journal_entry_id, reason);
  for (const a of r.allocation || []) {
    if (a.installment) {
      await c.query(
        `update loan_schedule set paid_interest = paid_interest - $3, paid_principal = paid_principal - $4, paid_amount = paid_amount - $3 - $4,
           status = case when paid_amount - $3 - $4 <= 0.001 then 'due' else 'partial' end where funding_id = $1 and installment_no = $2`,
        [r.funding_id, a.installment, a.interest, a.principal]);
    }
    for (const s of a.before || []) await c.query(`update loan_schedule set paid_principal = $2, paid_amount = $3, status = $4 where id = $1`, [s.id, s.paid_principal, s.paid_amount, s.status]);
  }
  await c.query(`update funding_repayments set status = 'reversed' where id = $1`, [r.id]);
  await c.query(`update funding_sources set status = 'active' where id = $1 and status = 'closed'`, [r.funding_id]);
}

function repayBody(r: any) {
  return {
    pay_date: r.pay_date, amount: r2(Number(r.principal) + Number(r.interest)), interest: r.interest, charges: r.charges, kind: r.kind,
    paid_from_account_id: r.paid_from_account_id, paid_personally_by: r.paid_personally_by || undefined, mode: r.mode, reference: r.reference, notes: r.notes,
  };
}

export async function deleteRepayment(ctx: Ctx, id: number, b: any) {
  needSuper(ctx);
  return tx(async (c) => {
    const r = await one<any>(`select * from funding_repayments where id = $1 and deleted_at is null for update`, [id], c);
    if (!r) throw notFound('Repayment');
    const later = await one<any>(`select code from funding_repayments where funding_id = $1 and status = 'completed' and deleted_at is null and id > $2 and kind = 'foreclosure'`, [r.funding_id, id], c);
    if (later) throw bad(`Delete the foreclosure ${later.code} first`);
    await voidRepayment(c, ctx, r, why(b));
    await c.query(`update funding_repayments set deleted_at = now() where id = $1`, [id]);
    await audit(ctx, 'delete', 'funding', 'repayment', r.code, r, null, why(b), c);
    return { ok: true };
  });
}

export async function editRepayment(ctx: Ctx, id: number, b: any) {
  needSuper(ctx);
  return sharedTx(async (c) => {
    const r = await one<any>(`select * from funding_repayments where id = $1 and deleted_at is null for update`, [id], c);
    if (!r) throw notFound('Repayment');
    const reason = why(b, 'Edited by Super Admin');
    // undo this and every later repayment, then replay them in order with the corrected one
    const later = await q<any>(`select * from funding_repayments where funding_id = $1 and status = 'completed' and deleted_at is null and (pay_date, id) > ($2, $3) order by pay_date desc, id desc`, [r.funding_id, r.pay_date, r.id], c);
    for (const x of later) await voidRepayment(c, ctx, x, reason);
    await voidRepayment(c, ctx, r, reason);
    const codes = [await retireCode(c, 'funding_repayments', r.id), ...(await Promise.all(later.map((x) => retireCode(c, 'funding_repayments', x.id))))];
    const nb = { ...repayBody(r), ...b, __code: codes[0].code };
    if (b.paid_personally_by) nb.paid_from_account_id = undefined;
    if (b.paid_from_account_id && !b.paid_personally_by) nb.paid_personally_by = undefined;
    const nr = await repayFunding(ctx, r.funding_id, nb);
    for (const [i, x] of [...later].reverse().entries()) await repayFunding(ctx, r.funding_id, { ...repayBody(x), __code: codes[later.length - i].code });
    await audit(ctx, 'edit', 'funding', 'repayment', r.code, r, nr, reason, c);
    return nr;
  });
}

async function voidFunding(c: Q, ctx: Ctx, f: any, reason: string) {
  const reps = await q<any>(`select * from funding_repayments where funding_id = $1 and status = 'completed' and deleted_at is null order by pay_date desc, id desc`, [f.id], c);
  for (const r of reps) await voidRepayment(c, ctx, r, reason);
  if (f.status !== 'cancelled') await voidEntry(c, ctx, f.journal_entry_id, reason);
  await c.query(`update funding_sources set status = 'cancelled' where id = $1`, [f.id]);
  return reps;
}

export async function deleteFunding(ctx: Ctx, id: number, b: any) {
  needSuper(ctx);
  return tx(async (c) => {
    const f = await one<any>(`select * from funding_sources where id = $1 and deleted_at is null for update`, [id], c);
    if (!f) throw notFound('Funding record');
    const reps = await voidFunding(c, ctx, f, why(b));
    await c.query(`update funding_repayments set deleted_at = now() where id = any($1)`, [reps.map((r) => r.id)]);
    await c.query(`update funding_sources set deleted_at = now() where id = $1`, [id]);
    await audit(ctx, 'delete', 'funding', 'funding', f.code, f, { repayments_reversed: reps.length }, why(b), c);
    return { ok: true };
  });
}

export async function editFunding(ctx: Ctx, id: number, b: any) {
  needSuper(ctx);
  return sharedTx(async (c) => {
    const f = await one<any>(`select * from funding_sources where id = $1 and deleted_at is null for update`, [id], c);
    if (!f) throw notFound('Funding record');
    const reason = why(b, 'Edited by Super Admin');
    const reps = await voidFunding(c, ctx, f, reason);
    const repCodes = [];
    for (const r of [...reps].reverse()) repCodes.push({ r, code: (await retireCode(c, 'funding_repayments', r.id)).code });
    const old = await retireCode(c, 'funding_sources', id);
    const d = f.details || {};
    const base: any = {
      kind: f.kind, party_id: f.party_id, title: f.title, taken_by: f.taken_by, amount: f.kind === 'loan' ? d.disbursed_amount ?? f.amount : f.amount, received_date: f.received_date,
      receiving_account_id: f.receiving_account_id, purpose: f.purpose, return_required: f.return_required, expected_return_date: f.expected_return_date,
      interest_applicable: f.interest_applicable, interest_rate: f.interest_rate, interest_method: f.interest_method, documents: f.documents, notes: f.notes,
      loan_type: d.loan_type, sanctioned_amount: d.sanctioned_amount, tenure_months: d.tenure_months, rate_type: d.rate_type, emi_amount: d.emi_amount, emi_frequency: d.emi_frequency,
      first_emi_date: d.first_emi_date, processing_charges: d.processing_charges, other_charges: d.other_charges, due_day: d.due_day, due_rule: d.due_rule,
      deduction_reason: d.deduction_reason, deduction_note: d.deduction_note, source: d.source, partial_allowed: d.partial_allowed,
    };
    const m = { ...base, ...b };
    const termsChanged = ['sanctioned_amount', 'interest_rate', 'tenure_months', 'emi_frequency', 'first_emi_date'].some((k) => k in b && String(b[k]) !== String(base[k] ?? ''));
    if (f.kind === 'loan' && termsChanged && (!('emi_amount' in b) || Number(b.emi_amount) === Number(d.emi_amount))) delete m.emi_amount;
    const nf = await createFunding(ctx, { ...m, __code: old.code });
    for (const { r, code } of repCodes) {
      try {
        await repayFunding(ctx, nf.id, { ...repayBody(r), __code: code });
      } catch (e: any) {
        throw bad(`The change doesn't fit the repayments already made (${r.code}: ${e.message}). Delete that repayment first.`);
      }
    }
    await audit(ctx, 'edit', 'funding', 'funding', old.code, f, nf, reason, c);
    return nf;
  });
}

// ───────────────────────── sales ─────────────────────────

async function voidSaleBooks(c: Q, ctx: Ctx, s: any, reason: string) {
  await voidEntriesFor(c, ctx, ['sales_order', 'sales_cogs', 'sales_return', 'sales_return_cogs'], s.id, reason);
  const moves = await q<any>(`select id, product_id from stock_movements where ref_module = 'sales' and ref_id = $1 and status = 'completed' and deleted_at is null`, [s.id], c);
  await c.query(`update stock_movements set status = 'voided', deleted_at = now() where id = any($1)`, [moves.map((m) => m.id)]);
  await checkNoNegativeStock(c, Array.from(new Set(moves.map((m) => m.product_id))));
  await c.query(`update sales_orders set status = 'cancelled', fulfilment_status = 'cancelled' where id = $1`, [s.id]);
}

export async function deleteSale(ctx: Ctx, id: number, b: any) {
  needSuper(ctx);
  return tx(async (c) => {
    const s = await one<any>(`select * from sales_orders where id = $1 and deleted_at is null for update`, [id], c);
    if (!s) throw notFound('Sale');
    const reason = why(b);
    const pays = await q<any>(`select * from payments where against_type = 'sales_order' and against_id = $1 and status not in ('reversed','cancelled','failed') and deleted_at is null`, [id], c);
    for (const p of pays) await voidPayment(c, ctx, p, reason);
    await c.query(`update payments set deleted_at = now() where id = any($1)`, [pays.map((p) => p.id)]);
    await voidSaleBooks(c, ctx, s, reason);
    await c.query(`update sales_orders set deleted_at = now(), source_order_id = case when source_order_id is null then null else source_order_id || '~v' || id end where id = $1`, [id]);
    await audit(ctx, 'delete', 'sales', 'sales_order', s.invoice_no, s, { payments_reversed: pays.length }, reason, c);
    return { ok: true };
  });
}

export async function editSale(ctx: Ctx, id: number, b: any) {
  needSuper(ctx);
  return sharedTx(async (c) => {
    const s = await one<any>(`select * from sales_orders where id = $1 and deleted_at is null for update`, [id], c);
    if (!s) throw notFound('Sale');
    const reason = why(b, 'Edited by Super Admin');
    const items = await q<any>(`select * from sales_items where sales_order_id = $1 order by id`, [id], c);
    await voidSaleBooks(c, ctx, s, reason);
    const old = await retireCode(c, 'sales_orders', id, ['code', 'invoice_no']);
    await c.query(`update sales_orders set source_order_id = case when source_order_id is null then null else source_order_id || '~v' || id end where id = $1`, [id]);
    const inclusive = items.every((i) => Math.abs(Number(i.qty) * Number(i.unit_price) - Number(i.discount) - Number(i.total)) < 0.05);
    const m: any = {
      channel: s.channel, order_date: s.order_date, location_id: s.location_id, customer_party_id: s.customer_party_id, customer_name: s.customer_name, customer_phone: s.customer_phone,
      customer_email: s.customer_email, customer_address: s.customer_address, customer_gstin: s.customer_gstin, place_of_supply: s.place_of_supply, shipping: s.shipping,
      payment_method: s.payment_method, notes: s.notes, stock_type: s.stock_type || undefined, fulfilment_status: s.fulfilment_status === 'cancelled' ? undefined : s.fulfilment_status, source_order_id: s.source_order_id,
      prices_include_tax: inclusive, items: items.map((i) => ({ product_id: i.product_id, qty: Number(i.qty) - Number(i.returned_qty || 0), unit_price: i.unit_price, discount: i.discount, gst_rate: i.gst_rate })).filter((i) => i.qty > 0),
      ...b,
    };
    delete m.payment;
    const ns = await createSale(ctx, { ...m, __code: old.code, __invoice: old.invoice_no }, { system: true });
    // money already received moves to the corrected sale
    await c.query(`update payments set against_id = $2 where against_type = 'sales_order' and against_id = $1 and deleted_at is null`, [id, ns.id]);
    await refreshLinked(c, 'sales_order', ns.id);
    await audit(ctx, 'edit', 'sales', 'sales_order', old.invoice_no, { ...s, items }, ns, reason, c);
    return ns;
  });
}

// ───────────────────────── goods receipts & vendor bills ─────────────────────────

export async function voidGRN(c: Q, ctx: Ctx, g: any, reason: string) {
  const moves = await q<any>(`select * from stock_movements where ref_module = 'grn' and ref_id = $1 and status = 'completed' and deleted_at is null and to_location_id is not null`, [g.id], c);
  for (const m of moves) {
    await c.query(`select pg_advisory_xact_lock(7100000 + $1)`, [m.product_id]);
    const where = await q<any>(`select location_id, qty from stock_balances where product_id = $1 and batch_id is not distinct from $2 and qty > 0 order by (location_id = $3) desc, qty desc`, [m.product_id, m.batch_id, m.to_location_id], c);
    let left = Number(m.qty);
    for (const w of where) {
      if (left <= 0) break;
      const take = Math.min(left, Number(w.qty));
      await addMovement(c, ctx, { product_id: m.product_id, batch_id: m.batch_id, from: w.location_id, qty: take, type: 'grn_reversal', unit_cost: m.unit_cost, ref_module: 'grn', ref_id: g.id, reason });
      left = r2(left - take);
    }
    if (left > 0.001) {
      const p = await one<any>(`select name, sku from products where id = $1`, [m.product_id], c);
      throw bad(`${left} unit(s) of ${p.name} (${p.sku}) from ${g.code} were already sold or written off. Undo those first.`);
    }
  }
  // materials taken from the manufacturer's site for this receipt go back there; charges it picked up wait on the order again
  await c.query(`update stock_movements set status = 'voided' where ref_module = 'grn' and ref_id = $1 and movement_type = 'production_consumption' and status = 'completed'`, [g.id]);
  await revertGRNCost(c, g.id, g.po_id);
  if (g.journal_entry_id) await voidEntry(c, ctx, g.journal_entry_id, reason);
  const items = await q<any>(`select * from grn_items where grn_id = $1`, [g.id], c);
  for (const it of items) {
    if (it.po_item_id) await c.query(`update po_items set received_qty = greatest(received_qty - $2, 0), accepted_qty = greatest(accepted_qty - $3, 0), damaged_qty = greatest(damaged_qty - $4, 0) where id = $1`,
      [it.po_item_id, it.received_qty, it.accepted_qty, it.damaged_qty]);
  }
  await c.query(`update grns set status = 'reversed' where id = $1`, [g.id]);
  if (g.po_id) {
    const sums = await one<any>(`select sum(quantity) as q, sum(least(accepted_qty, quantity)) as a from po_items where po_id = $1`, [g.po_id], c);
    const po = await one<any>(`select status from purchase_orders where id = $1`, [g.po_id], c);
    if (po && ['delivered', 'partially_delivered', 'completed', 'verification_pending'].includes(po.status)) {
      const st = Number(sums.a) <= 0 ? 'dispatched' : Number(sums.a) >= Number(sums.q) - 0.001 ? 'delivered' : 'partially_delivered';
      await c.query(`update purchase_orders set status = $2 where id = $1`, [g.po_id, st]);
      await c.query(`insert into po_status_history(po_id, status, note, by_user, by_name) values ($1,$2,$3,$4,$5)`, [g.po_id, st, `${g.code} removed: ${reason}`, ctx.user.id, ctx.user.full_name]);
    }
  }
}

export async function deleteGRN(ctx: Ctx, id: number, b: any) {
  needSuper(ctx);
  return tx(async (c) => {
    const g = await one<any>(`select * from grns where id = $1 and deleted_at is null for update`, [id], c);
    if (!g) throw notFound('Goods receipt');
    if (g.status !== 'reversed') await voidGRN(c, ctx, g, why(b));
    await c.query(`update grns set deleted_at = now() where id = $1`, [id]);
    await audit(ctx, 'delete', 'grn', 'grn', g.code, g, null, why(b), c);
    return { ok: true };
  });
}

export async function editGRN(ctx: Ctx, id: number, b: any) {
  needSuper(ctx);
  return sharedTx(async (c) => {
    const g = await one<any>(`select * from grns where id = $1 and deleted_at is null for update`, [id], c);
    if (!g) throw notFound('Goods receipt');
    const reason = why(b, 'Edited by Super Admin');
    if (g.status !== 'reversed') await voidGRN(c, ctx, g, reason);
    const old = await retireCode(c, 'grns', id);
    const ng = await createGRN(ctx, { po_id: g.po_id, receiving_date: g.receiving_date, dispatch_date: g.dispatch_date, location_id: g.location_id, received_by: g.received_by,
      transport_details: g.transport_details, challan_file_id: g.challan_file_id, notes: g.notes, ...b, __code: old.code });
    await audit(ctx, 'edit', 'grn', 'grn', old.code, g, ng, reason, c);
    return ng;
  });
}

export async function deleteBill(ctx: Ctx, id: number, b: any) {
  needSuper(ctx);
  return tx(async (c) => {
    const bl = await one<any>(`select * from purchase_bills where id = $1 and deleted_at is null for update`, [id], c);
    if (!bl) throw notFound('Vendor bill');
    if (bl.status === 'posted') { await voidEntry(c, ctx, bl.journal_entry_id, why(b)); await revertSourceCost(c, ctx, 'purchase_bill', id, bl.bill_date); }
    await c.query(`update purchase_bills set status = 'cancelled', deleted_at = now(), bill_no = bill_no || '~v' || id where id = $1`, [id]);
    await audit(ctx, 'delete', 'billing', 'purchase_bill', bl.code, bl, null, why(b), c);
    return { ok: true };
  });
}

export async function editBill(ctx: Ctx, id: number, b: any) {
  needSuper(ctx);
  return sharedTx(async (c) => {
    const bl = await one<any>(`select * from purchase_bills where id = $1 and deleted_at is null for update`, [id], c);
    if (!bl) throw notFound('Vendor bill');
    const reason = why(b, 'Edited by Super Admin');
    if (bl.status === 'posted') { await voidEntry(c, ctx, bl.journal_entry_id, reason); await revertSourceCost(c, ctx, 'purchase_bill', id, bl.bill_date); }
    await c.query(`update purchase_bills set status = 'cancelled' where id = $1`, [id]);
    const old = await retireCode(c, 'purchase_bills', id, ['code', 'bill_no']);
    const nb = await createPurchaseBill(ctx, { po_id: bl.po_id, party_id: bl.party_id, bill_no: bl.bill_no, bill_date: bl.bill_date, goods_value: bl.goods_value, other_charges: bl.other_charges,
      gst_amount: bl.gst_amount, file_id: bl.file_id, notes: bl.notes, cost_targets: bl.cost_targets, itc_percent: bl.itc_percent, gst_rate: bl.gst_rate, ...b, __code: old.code });
    await audit(ctx, 'edit', 'billing', 'purchase_bill', old.code, bl, nb, reason, c);
    return nb;
  });
}

// ───────────────────────── stock, products, accounts, locations ─────────────────────────

export async function deleteMovement(ctx: Ctx, id: number, b: any) {
  needSuper(ctx);
  return tx(async (c) => {
    const m = await one<any>(`select * from stock_movements where id = $1 and deleted_at is null for update`, [id], c);
    if (!m) throw notFound('Stock movement');
    const parent: Record<string, string> = { sales: 'the sale', grn: 'the goods receipt', influencers: 'the influencer collaboration', import: 'the import (use Reset data)' };
    if (parent[m.ref_module || '']) throw bad(`This stock movement belongs to ${parent[m.ref_module]}. Edit or delete that instead.`);
    if (m.journal_entry_id) await voidEntry(c, ctx, m.journal_entry_id, why(b));
    await cancelPendingApprovals(c, 'stock_movement', id, why(b));
    await c.query(`update stock_movements set status = 'voided', deleted_at = now() where id = $1`, [id]);
    await checkNoNegativeStock(c, [m.product_id]);
    await audit(ctx, 'delete', 'inventory', 'stock_movement', m.code, m, null, why(b), c);
    return { ok: true };
  });
}

export async function deleteProduct(ctx: Ctx, id: number, b: any) {
  needSuper(ctx);
  return tx(async (c) => {
    const p = await one<any>(`select * from products where id = $1 and deleted_at is null for update`, [id], c);
    if (!p) throw notFound('Product');
    const stock = await one<any>(`select coalesce(sum(qty),0) as q from stock_balances where product_id = $1`, [id], c);
    if (Number(stock.q) > 0) throw bad(`${p.name} still has ${stock.q} unit(s) in stock. Write them off or move them first.`);
    const used = await one<any>(`select (select count(*) from stock_movements where product_id = $1) + (select count(*) from po_items where product_id = $1) + (select count(*) from sales_items where product_id = $1) as n`, [id], c);
    if (Number(used.n) === 0) {
      await c.query(`delete from batches where product_id = $1`, [id]);
      await c.query(`delete from products where id = $1`, [id]);
    } else {
      await c.query(`update products set status = 'inactive', deleted_at = now(), sku = sku || '~v' || id where id = $1`, [id]);
    }
    await audit(ctx, 'delete', 'inventory', 'product', p.sku, p, null, why(b), c);
    return { ok: true };
  });
}

export async function deleteMoneyAccount(ctx: Ctx, id: number, b: any) {
  needSuper(ctx);
  return tx(async (c) => {
    const a = await one<any>(`select * from accounts where id = $1 and is_money for update`, [id], c);
    if (!a) throw notFound('Account');
    if (a.is_system) throw bad(`${a.name} is a built-in account — rename it instead of deleting`);
    const bal = await one<any>(`select coalesce(sum(debit - credit),0) as b, count(*) as n from journal_lines where account_id = $1`, [id], c);
    if (Math.abs(Number(bal.b)) > 0.005) throw bad(`${a.name} still holds ₹${Number(bal.b).toLocaleString('en-IN')}. Move or reverse that money first.`);
    if (Number(bal.n) === 0) {
      const refs = await one<any>(`select (select count(*) from payments where account_id = $1) + (select count(*) from transfers where from_account_id = $1 or to_account_id = $1) + (select count(*) from trading_entries where account_id = $1) + (select count(*) from funding_sources where receiving_account_id = $1) + (select count(*) from expenses where paid_from_account_id = $1) as n`, [id], c);
      if (Number(refs.n) === 0) { await c.query(`delete from accounts where id = $1`, [id]); await audit(ctx, 'delete', 'accounts', 'account', a.code, a, null, why(b), c); return { ok: true, mode: 'deleted' }; }
    }
    await c.query(`update accounts set active = false where id = $1`, [id]);
    await audit(ctx, 'delete', 'accounts', 'account', a.code, a, { active: false }, why(b), c);
    return { ok: true, mode: 'hidden' };
  });
}

export async function deleteLocation(ctx: Ctx, id: number, b: any) {
  needSuper(ctx);
  return tx(async (c) => {
    const l = await one<any>(`select * from locations where id = $1 for update`, [id], c);
    if (!l) throw notFound('Location');
    const s = await one<any>(`select coalesce(sum(qty),0) as q from stock_balances where location_id = $1`, [id], c);
    if (Number(s.q) !== 0) throw bad(`${l.name} still holds stock — move it first`);
    const used = await one<any>(`select (select count(*) from stock_movements where from_location_id = $1 or to_location_id = $1) + (select count(*) from sales_orders where location_id = $1) + (select count(*) from grns where location_id = $1) as n`, [id], c);
    if (Number(used.n) === 0) await c.query(`delete from locations where id = $1`, [id]);
    else await c.query(`update locations set active = false where id = $1`, [id]);
    await audit(ctx, 'delete', 'inventory', 'location', l.name, l, null, why(b), c);
    return { ok: true };
  });
}

// ───────────────────────── people ─────────────────────────

export async function deleteEmployee(ctx: Ctx, id: number, b: any) {
  needSuper(ctx);
  return tx(async (c) => {
    const e = await one<any>(`select * from employees where id = $1 and deleted_at is null for update`, [id], c);
    if (!e) throw notFound('Employee');
    const paid = await one<any>(`select count(*) as n from payslips where employee_id = $1`, [id], c);
    if (e.user_id) {
      await c.query(`update users set status = 'inactive' where id = $1`, [e.user_id]);
      await c.query(`delete from sessions where user_id = $1`, [e.user_id]);
    }
    if (Number(paid.n) === 0) {
      await c.query(`update employees set reporting_manager_id = null where reporting_manager_id = $1`, [id]);
      await c.query(`delete from attendance where employee_id = $1`, [id]);
      await c.query(`delete from leave_requests where employee_id = $1`, [id]);
      await c.query(`delete from employees where id = $1`, [id]);
    } else {
      await c.query(`update employees set status = 'exited', deleted_at = now() where id = $1`, [id]);
    }
    await audit(ctx, 'delete', 'employees', 'employee', e.code, e, null, why(b), c);
    return { ok: true };
  });
}

export async function deleteLeave(ctx: Ctx, id: number, b: any) {
  needSuper(ctx);
  return tx(async (c) => {
    const l = await one<any>(`select * from leave_requests where id = $1 for update`, [id], c);
    if (!l) throw notFound('Leave request');
    await c.query(`delete from attendance where employee_id = $1 and day between $2 and $3 and source = 'leave'`, [l.employee_id, l.start_date, l.end_date]);
    await c.query(`delete from leave_requests where id = $1`, [id]);
    await audit(ctx, 'delete', 'leaves', 'leave', l.code, l, null, why(b), c);
    return { ok: true };
  });
}

export async function deleteUser(ctx: Ctx, id: number, b: any) {
  needSuper(ctx);
  if (id === ctx.user.id) throw bad("You can't delete your own login");
  return tx(async (c) => {
    const u = await one<any>(`select * from users where id = $1 for update`, [id], c);
    if (!u) throw notFound('User');
    if (u.is_super_admin) {
      const n = await one<any>(`select count(*) as n from users where is_super_admin and status = 'active' and id <> $1`, [id], c);
      if (Number(n.n) === 0) throw bad('At least one Super Admin must remain');
    }
    await c.query(`update employees set user_id = null where user_id = $1`, [id]);
    await c.query(`update records set user_id = null where user_id = $1`, [id]);
    await c.query(`delete from users where id = $1`, [id]);
    await audit(ctx, 'delete', 'users', 'user', u.username, { username: u.username, full_name: u.full_name }, null, why(b), c);
    return { ok: true };
  });
}

// ───────────────────────── reset everything ─────────────────────────

const SEEDED_LOCATIONS = ['Main Warehouse', 'Secondary Warehouse', 'College Stall', 'Manufacturer Location', 'Returns Area', 'Damaged Stock Area', 'Reserved Stock'];

/** Wipes all business data and starts numbering again from 0001. Logins of Super Admins, roles and settings stay. */
export async function resetAllData(ctx: Ctx, b: any, opts: { keepFiles?: boolean } = {}) {
  needSuper(ctx);
  if (String(b.confirm || '').trim().toUpperCase() !== 'DELETE ALL DATA') throw bad('Type DELETE ALL DATA to confirm');
  const me = await one<any>(`select password_hash from users where id = $1`, [ctx.user.id]);
  if (!b.password || !(await checkPassword(String(b.password), me.password_hash))) throw bad('Your password is not correct');
  const keepStaff = !!b.keep_staff_logins;
  const blobs = await q<any>(`select blob_path from files where storage = 'blob' and blob_path is not null`);
  const counts: Record<string, number> = {};
  await tx(async (c) => {
    const count = async (t: string) => Number((await one<any>(`select count(*) as n from ${t}`, [], c)).n);
    for (const t of ['parties', 'purchase_orders', 'payments', 'expenses', 'sales_orders', 'products', 'funding_sources', 'transfers', 'journal_entries', 'records', 'employees']) counts[t] = await count(t);
    await c.query(`truncate journal_lines, journal_entries`);
    const order = [
      'payslips', 'payroll_runs', 'attendance', 'leave_requests', 'holidays', 'approvals', 'notifications', 'records',
      'cost_allocations', 'sales_items', 'grn_items', 'purchase_bills', 'grns', 'po_change_requests', 'po_status_history', 'stock_movements', 'po_items', 'purchase_orders', 'sales_orders', 'batches',
      'funding_repayments', 'loan_schedule', 'funding_sources', 'trading_entries', 'transfers', 'payments', 'expenses', 'products', 'integration_log', 'files', 'password_resets',
    ];
    for (const t of order) await c.query(`delete from ${t}`);
    await c.query(`update employees set user_id = null, reporting_manager_id = null`);
    await c.query(`delete from employees`);
    if (keepStaff) await c.query(`delete from users where party_id is not null and not is_super_admin`);
    else await c.query(`delete from users where not is_super_admin`);
    await c.query(`update users set party_id = null`);
    await c.query(`delete from accounts where not is_system`);
    await c.query(`update accounts set party_id = null where party_id is not null`);
    await c.query(`update locations set party_id = null where party_id is not null`);
    await c.query(`delete from parties`);
    await c.query(`delete from locations where not (name = any($1))`, [SEEDED_LOCATIONS]);
    await c.query(`update locations set active = true`);
    await c.query(`delete from sequences`);
    await c.query(`delete from settings where key = 'import_log'`);
    await c.query(`delete from geo_cache where created_at < now() - interval '1 day'`);
    await audit(ctx, 'reset_all_data', 'settings', 'system', 'reset', counts, { keep_staff_logins: keepStaff }, 'All business data deleted by Super Admin', c);
  });
  // uploaded files in Blob storage (best effort, after the database is clean)
  if (!opts.keepFiles) await deleteBlobs(blobs.map((x) => x.blob_path));
  return { ok: true, deleted: counts, today: today(), blob_paths: blobs.map((x) => x.blob_path) as string[] };
}

export async function deleteBlobs(paths: string[]) {
  if (!paths.length || !process.env.BLOB_READ_WRITE_TOKEN) return;
  try {
    const { del } = await import('@vercel/blob');
    for (let i = 0; i < paths.length; i += 50) await del(paths.slice(i, i + 50), { token: process.env.BLOB_READ_WRITE_TOKEN } as any).catch(() => null);
  } catch {}
}

