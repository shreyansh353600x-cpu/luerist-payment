import { q, one, tx, bad, notFound, forbidden, Q } from '../db';
import { Ctx, audit, need, can } from '../auth';
import { nextCode, r2, money, needDate, today, nowTime } from '../util';
import { post, reverse, acct, moneyAccount, ensureFunds } from '../ledger';
import { registerApproval, submitForApproval, pendingFor } from '../approvals';
import { notify, partyUsers, usersWithPerm } from '../notify';

export const AGAINST = ['purchase_order', 'expense', 'reimbursement', 'sales_order', 'advance'] as const;

async function target(c: Q, p: any) {
  if (p.against_type === 'purchase_order') {
    const po = await one<any>(`select * from purchase_orders where id = $1`, [p.against_id], c);
    if (!po) throw bad('Order not found');
    if (['draft', 'pending_approval', 'cancelled', 'rejected'].includes(po.status)) throw bad(`Order ${po.code} is ${po.status.replace(/_/g, ' ')} — payments need an approved order`);
    return { party_id: po.party_id, label: po.code, total: Number(po.total), po };
  }
  if (p.against_type === 'expense') {
    const e = await one<any>(`select * from expenses where id = $1`, [p.against_id], c);
    if (!e) throw bad('Expense not found');
    if (e.status !== 'approved') throw bad(`Expense ${e.code} must be approved before payment`);
    return { party_id: e.vendor_party_id, label: e.code, total: Number(e.total), expense: e };
  }
  if (p.against_type === 'sales_order') {
    const s = await one<any>(`select * from sales_orders where id = $1`, [p.against_id], c);
    if (!s) throw bad('Sale not found');
    return { party_id: s.customer_party_id, label: s.invoice_no || s.code, total: Number(s.total), sale: s };
  }
  return { party_id: p.party_id || null, label: p.purpose || '', total: 0 };
}

export async function paidAgainst(c: Q, type: string, id: number, direction = 'out') {
  const r = await one<any>(
    `select coalesce(sum(amount),0) as paid from payments where against_type = $1 and against_id = $2 and status = 'completed' and direction = $3`,
    [type, id, direction],
    c,
  );
  return r2(r!.paid);
}

export async function refreshLinked(c: Q, type: string | null, id: number | null) {
  if (!type || !id) return;
  if (type === 'expense') {
    const e = await one<any>(`select total, status from expenses where id = $1`, [id], c);
    if (!e) return;
    const paid = await paidAgainst(c, 'expense', id);
    const st = paid <= 0 ? 'unpaid' : paid >= Number(e.total) - 0.5 ? 'paid' : 'partially_paid';
    await c.query(`update expenses set payment_status = $2 where id = $1`, [id, e.status === 'cancelled' ? 'cancelled' : st]);
  }
  if (type === 'sales_order') {
    const s = await one<any>(`select total, coalesce(returned_total,0) as returned_total, status from sales_orders where id = $1`, [id], c);
    if (!s) return;
    const got = await paidAgainst(c, 'sales_order', id, 'in');
    const back = await paidAgainst(c, 'sales_order', id, 'out');
    const net = r2(got - back);
    const due = r2(Number(s.total) - Number(s.returned_total));
    let st = net <= 0 ? (back > 0 ? 'refunded' : due <= 0.5 ? 'returned' : 'pending') : net > due + 0.5 ? 'refund_due' : net >= due - 0.5 ? 'paid' : 'partially_paid';
    if (s.status === 'cancelled') st = net > 0.5 ? 'refund_due' : back > 0 ? 'refunded' : 'cancelled';
    await c.query(`update sales_orders set payment_status = $2 where id = $1`, [id, st]);
  }
}

export async function postPayment(c: Q, ctx: Ctx, p: any) {
  const lines: any[] = [];
  const amount = Number(p.amount);
  if (p.direction === 'out') {
    let debit: any;
    if (p.against_type === 'reimbursement') debit = { account_id: await acct('reimb_payable', c), party_id: p.party_id };
    else if (p.against_type === 'sales_order') debit = { account_id: await acct('ar', c), party_id: p.party_id, memo: 'Customer refund' };
    else debit = { account_id: await acct('ap', c), party_id: p.party_id };
    lines.push({ ...debit, debit: amount });
    if (p.paid_personally_by) {
      lines.push({ account_id: await acct('reimb_payable', c), party_id: p.paid_personally_by, credit: amount, memo: 'Paid from personal funds' });
    } else {
      const a = await moneyAccount(p.account_id, c);
      await ensureFunds(a.id, amount, c);
      lines.push({ account_id: a.id, credit: amount });
    }
  } else {
    const a = await moneyAccount(p.account_id, c);
    lines.push({ account_id: a.id, debit: amount });
    if (p.against_type === 'sales_order' || !p.against_type) lines.push({ account_id: await acct('ar', c), party_id: p.party_id, credit: amount });
    else lines.push({ account_id: await acct('ap', c), party_id: p.party_id, credit: amount, memo: 'Refund / receipt from vendor' });
  }
  const party = p.party_id ? await one<any>(`select name from parties where id = $1`, [p.party_id], c) : null;
  const je = await post(c, ctx, {
    date: p.pay_date, narration: `${p.direction === 'out' ? 'Payment' : 'Receipt'} ${p.code}${party ? ' · ' + party.name : ''}${p.purpose ? ' · ' + p.purpose : ''}`,
    module: 'payments', type: 'payment', id: p.id, lines,
  });
  await c.query(`update payments set status = 'completed', journal_entry_id = $2, updated_at = now() where id = $1`, [p.id, je.id]);
  await refreshLinked(c, p.against_type, p.against_id);
  if (p.party_id) {
    await notify(c, await partyUsers(p.party_id, c), {
      category: 'payment', title: `${p.direction === 'out' ? 'Payment sent' : 'Payment received'}: ₹${amount.toLocaleString('en-IN')}`,
      body: `${p.code}${p.reference ? ' · Ref ' + p.reference : ''}`, module: 'payments', record_id: String(p.id), link: '/portal', priority: 'low', dedupe_key: `paid:${p.id}`,
    });
  }
  return je;
}

registerApproval('payment', {
  async onApprove(c, ctx, a) {
    const p = await one<any>(`select * from payments where id = $1 for update`, [a.record_id], c);
    if (!p || !['pending_approval', 'draft'].includes(p.status)) throw bad('Payment is not awaiting approval');
    await c.query(`update payments set approved_by = $2 where id = $1`, [p.id, ctx.user.id]);
    if (p.notes?.includes('[entry:record]')) {
      await postPayment(c, ctx, p);
    } else {
      await c.query(`update payments set status = 'approved', updated_at = now() where id = $1`, [p.id]);
      if (p.assigned_to_party) {
        await notify(c, await partyUsers(p.assigned_to_party, c), {
          category: 'payment_request', title: `Payment request: ₹${Number(p.amount).toLocaleString('en-IN')}`, body: `${p.code} · ${p.purpose || ''}`,
          module: 'payments', record_id: String(p.id), link: '/portal', priority: 'high', action_required: true, dedupe_key: `assign:${p.id}`,
        });
      }
    }
  },
  async onReject(c, ctx, a, status) {
    await c.query(`update payments set status = $2, updated_at = now() where id = $1`, [a.record_id, status === 'returned' ? 'draft' : 'rejected']);
  },
});

export async function createPayment(ctx: Ctx, b: any, opts: { c?: Q; skipApproval?: boolean } = {}) {
  if (!opts.skipApproval) need(ctx, 'payments', 'create');
  const direction = b.direction === 'in' ? 'in' : 'out';
  const amount = money(b.amount);
  const date = needDate(b.pay_date || today(), 'payment date');
  const entry = b.entry === 'request' ? 'request' : 'record';
  const run = async (c: Q) => {
    const t = await target(c, b);
    const partyId = t.party_id || (b.party_id ? Number(b.party_id) : null);
    if (b.against_type === 'reimbursement' && !partyId) throw bad('Choose the person to reimburse');
    if (direction === 'out' && !['expense', 'sales_order'].includes(b.against_type) && !partyId) throw bad('Choose who is being paid');
    let accountId = b.account_id ? Number(b.account_id) : null;
    let assigned: number | null = null;
    const personal = b.source === 'personal' ? Number(b.paid_personally_by) : null;
    if (b.source === 'wallet_holder') {
      assigned = Number(b.assigned_to_party);
      const w = await one<any>(`select id from accounts where party_id = $1 and subtype = 'wallet'`, [assigned], c);
      if (!w) throw bad('That wallet holder has no wallet');
      accountId = w.id;
    }
    if (b.source === 'personal' && !personal) throw bad('Choose who paid from personal funds');
    if (!personal && !accountId) throw bad('Choose the payment account');
    if (accountId) await moneyAccount(accountId, c);
    if (t.total > 0 && direction === 'out' && b.against_type !== 'sales_order') {
      const paid = await paidAgainst(c, b.against_type, Number(b.against_id));
      const pending = await one<any>(
        `select coalesce(sum(amount),0) as s from payments where against_type = $1 and against_id = $2 and direction = 'out' and status in ('pending_approval','approved','submitted')`,
        [b.against_type, Number(b.against_id)], c,
      );
      if (r2(paid + Number(pending!.s) + amount) > t.total + 0.5 && !b.allow_overpayment) {
        throw bad(`This would overpay ${t.label}: total ₹${t.total}, already paid/pending ₹${r2(paid + Number(pending!.s))}. Tick "allow overpayment" if this is intentional.`);
      }
    }
    if (b.reference) {
      const dup = await one<any>(`select code from payments where reference = $1 and status in ('completed','submitted','approved','pending_approval') and direction = $2 and amount = $3`, [b.reference, direction, amount], c);
      if (dup && !b.allow_duplicate) throw bad(`Possible duplicate: payment ${dup.code} already uses reference ${b.reference}`);
    }
    const code = b.__code || (await nextCode(direction === 'out' ? 'PV' : 'RV', c, { fy: true, date }));
    const p = await one<any>(
      `insert into payments(code, direction, pay_date, pay_time, party_id, account_id, paid_personally_by, amount, mode, reference, purpose, against_type, against_id,
         status, assigned_to_party, requested_by, proof_file_id, notes, created_by)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,'pending_approval',$14,$15,$16,$17,$15) returning *`,
      [code, direction, date, b.pay_time || nowTime(), partyId, personal ? null : accountId, personal, amount, b.mode || null, b.reference || null,
        b.purpose || t.label || null, b.against_type || null, b.against_id ? Number(b.against_id) : null, assigned, ctx.user.id, b.proof_file_id || null,
        `${b.notes || ''}${entry === 'record' && !assigned ? ' [entry:record]' : ''}`.trim()],
      c,
    );
    await audit(ctx, 'create', 'payments', 'payment', code, null, p, null, c);
    if (opts.skipApproval) {
      if (entry === 'record' && !assigned) await postPayment(c, ctx, p);
      else await c.query(`update payments set status = 'approved' where id = $1`, [p.id]);
    } else {
      const r = await submitForApproval(c, ctx, {
        type: 'payment', module: 'payments', record_type: 'payment', record_id: p.id,
        title: `${direction === 'out' ? 'Payment' : 'Receipt'} ${code}${t.label ? ' · ' + t.label : ''}`, amount, description: b.purpose,
        documents: b.proof_file_id ? [b.proof_file_id] : [],
      }, !!b.approve_now);
      if (r.approval_id) await c.query(`update payments set approval_id = $2 where id = $1`, [p.id, r.approval_id]);
    }
    return one<any>(`select * from payments where id = $1`, [p.id], c);
  };
  return opts.c ? run(opts.c) : tx(run);
}

export async function listPayments(ctx: Ctx, f: any) {
  need(ctx, 'payments', 'view');
  const params: any[] = [];
  const w: string[] = ['pm.deleted_at is null'];
  if (f.status) { params.push(f.status); w.push(`pm.status = $${params.length}`); }
  if (f.direction) { params.push(f.direction); w.push(`pm.direction = $${params.length}`); }
  if (f.party_id) { params.push(Number(f.party_id)); w.push(`(pm.party_id = $${params.length} or pm.assigned_to_party = $${params.length} or pm.paid_personally_by = $${params.length})`); }
  if (f.against_type) { params.push(f.against_type); w.push(`pm.against_type = $${params.length}`); }
  if (f.against_id) { params.push(Number(f.against_id)); w.push(`pm.against_id = $${params.length}`); }
  if (f.from) { params.push(f.from); w.push(`pm.pay_date >= $${params.length}`); }
  if (f.to) { params.push(f.to); w.push(`pm.pay_date <= $${params.length}`); }
  return q<any>(
    `select pm.*, p.name as party_name, a.name as account_name, pp.name as personal_name, wh.name as assigned_name, je.txn_no, u.full_name as created_by_name
     from payments pm left join parties p on p.id = pm.party_id left join accounts a on a.id = pm.account_id
     left join parties pp on pp.id = pm.paid_personally_by left join parties wh on wh.id = pm.assigned_to_party
     left join journal_entries je on je.id = pm.journal_entry_id left join users u on u.id = pm.created_by
     ${w.length ? 'where ' + w.join(' and ') : ''} order by pm.id desc limit 1000`,
    params,
  );
}

export async function getPayment(ctx: Ctx, id: number) {
  const p = await one<any>(
    `select pm.*, p.name as party_name, p.gstin as party_gstin, p.address as party_address, a.name as account_name, pp.name as personal_name, wh.name as assigned_name,
       je.txn_no, u.full_name as created_by_name, ap.full_name as approved_by_name
     from payments pm left join parties p on p.id = pm.party_id left join accounts a on a.id = pm.account_id
     left join parties pp on pp.id = pm.paid_personally_by left join parties wh on wh.id = pm.assigned_to_party
     left join journal_entries je on je.id = pm.journal_entry_id left join users u on u.id = pm.created_by left join users ap on ap.id = pm.approved_by
     where pm.id = $1`,
    [id],
  );
  if (!p) throw notFound('Payment');
  const own = ctx.user.party_id && [p.party_id, p.assigned_to_party, p.paid_personally_by].includes(ctx.user.party_id);
  if (!own) need(ctx, 'payments', 'view');
  return p;
}

export async function paymentAction(ctx: Ctx, id: number, action: string, b: any) {
  return tx(async (c) => {
    const p = await one<any>(`select * from payments where id = $1 for update`, [id], c);
    if (!p) throw notFound('Payment');
    const before = { status: p.status };
    if (action === 'complete') {
      need(ctx, 'payments', 'edit');
      if (p.status !== 'approved') throw bad('Only approved payments can be marked as paid');
      if (p.assigned_to_party && !b.override) throw bad('This payment is assigned to a wallet holder; it completes after their submission is verified');
      await c.query(`update payments set reference = coalesce($2, reference), pay_date = coalesce($3, pay_date), proof_file_id = coalesce($4, proof_file_id), mode = coalesce($5, mode) where id = $1`,
        [id, b.reference || null, b.pay_date || null, b.proof_file_id || null, b.mode || null]);
      await postPayment(c, ctx, await one(`select * from payments where id = $1`, [id], c));
    } else if (action === 'submit') {
      // wallet holder submits proof of a payment they made
      if (!ctx.user.party_id || p.assigned_to_party !== ctx.user.party_id) throw forbidden('This payment is not assigned to you');
      if (p.status !== 'approved') throw bad('This payment request is not open');
      if (!b.reference && !b.proof_file_id) throw bad('Add the UTR / transaction reference or upload payment proof');
      const personal = b.paid_from === 'personal';
      if (!personal) {
        const { balance } = await import('../ledger');
        const bal = await balance(p.account_id, c);
        if (bal < Number(p.amount)) throw bad(`Your wallet has ₹${bal}. Choose "paid from my own money" or request funds.`);
      }
      await c.query(
        `update payments set status = 'submitted', reference = $2, proof_file_id = coalesce($3, proof_file_id), pay_date = $4, mode = coalesce($5, mode),
           paid_personally_by = $6, account_id = $7, notes = coalesce(notes,'') || $8, updated_at = now() where id = $1`,
        [id, b.reference || null, b.proof_file_id || null, b.pay_date || today(), b.mode || null, personal ? ctx.user.party_id : null, personal ? null : p.account_id, b.remarks ? `\nWallet holder: ${b.remarks}` : ''],
      );
      await notify(c, await usersWithPerm('payments', 'edit', c), {
        category: 'payment', title: `Verify payment ${p.code}`, body: `Submitted by wallet holder · ₹${Number(p.amount).toLocaleString('en-IN')}`,
        module: 'payments', record_id: String(id), link: `/payments?open=${id}`, priority: 'high', action_required: true, dedupe_key: `verify:${id}`,
      });
    } else if (action === 'verify') {
      need(ctx, 'payments', 'approve');
      if (p.status !== 'submitted') throw bad('Only submitted payments can be verified');
      await c.query(`update payments set verified_by = $2 where id = $1`, [id, ctx.user.id]);
      await postPayment(c, ctx, await one(`select * from payments where id = $1`, [id], c));
    } else if (action === 'fail') {
      need(ctx, 'payments', 'edit');
      if (!['approved', 'submitted', 'pending_approval'].includes(p.status)) throw bad('Only open payments can be marked failed');
      await c.query(`update payments set status = 'failed', failure_reason = $2, updated_at = now() where id = $1`, [id, b.reason || 'Failed']);
    } else if (action === 'cancel') {
      need(ctx, 'payments', 'cancel');
      if (!['draft', 'pending_approval', 'approved', 'failed'].includes(p.status)) throw bad('Completed payments must be reversed instead');
      const ap = await pendingFor('payment', id, c);
      if (ap) await c.query(`update approvals set status = 'cancelled', decided_at = now(), decision_note = $2 where id = $1`, [ap.id, b.reason || 'Cancelled']);
      await c.query(`update payments set status = 'cancelled', updated_at = now() where id = $1`, [id]);
    } else if (action === 'reverse') {
      need(ctx, 'payments', 'cancel');
      if (p.status !== 'completed') throw bad('Only completed payments can be reversed');
      await reverse(c, ctx, p.journal_entry_id, b.reason, b.date);
      await c.query(`update payments set status = 'reversed', updated_at = now() where id = $1`, [id]);
      await refreshLinked(c, p.against_type, p.against_id);
    } else throw bad('Unknown action');
    await audit(ctx, action, 'payments', 'payment', p.code, before, { status: action }, b.reason || null, c);
    return one(`select * from payments where id = $1`, [id], c);
  });
}
