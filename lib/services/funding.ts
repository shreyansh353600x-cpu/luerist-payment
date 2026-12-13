import { q, one, tx, bad, notFound, Q } from '../db';
import { Ctx, audit, need } from '../auth';
import { nextCode, r2, money, needDate, today, addMonths } from '../util';
import { post, reverse, acct, acctByCode, moneyAccount, partyPayable } from '../ledger';
import { createParty } from './parties';

const KIND_LABEL: Record<string, string> = {
  loan: 'Loan', savings: 'Savings', borrowing: 'Borrowed Money', owner_capital: 'Owner Capital', additional_capital: 'Additional Capital',
  investment: 'External Investment', grant: 'Grant / Financial Assistance', other: 'Other Funding',
};

/** Builds a reducing-balance EMI schedule. */
export function buildSchedule(p: {
  principal: number; annualRate: number; tenureMonths: number; freqMonths: number; firstDue: string; emi?: number; dueDay?: number; rule?: 'last_day' | 'next_day';
}) {
  const n = Math.max(1, Math.round(p.tenureMonths / p.freqMonths));
  const r = p.annualRate / 100 / (12 / p.freqMonths);
  let emi = p.emi && p.emi > 0 ? p.emi : r === 0 ? p.principal / n : (p.principal * r * Math.pow(1 + r, n)) / (Math.pow(1 + r, n) - 1);
  emi = r2(emi);
  const rows: any[] = [];
  let bal = r2(p.principal);
  const day = p.dueDay || Number(p.firstDue.split('-')[2]);
  for (let i = 0; i < n && bal > 0.004; i++) {
    const interest = r2(bal * r);
    let principal = r2(emi - interest);
    if (i === n - 1 || principal >= bal) principal = bal;
    if (principal < 0) principal = 0;
    const thisEmi = r2(principal + interest);
    rows.push({
      installment_no: i + 1,
      due_date: i === 0 ? p.firstDue : addMonths(p.firstDue, i * p.freqMonths, day, p.rule || 'last_day'),
      opening_principal: bal, emi: thisEmi, principal, interest,
    });
    bal = r2(bal - principal);
  }
  return { emi, rows };
}

async function resolveParty(c: Q, ctx: Ctx, b: any, cat = 'lender') {
  if (b.party_id) return Number(b.party_id);
  if (b.party_name) {
    const ex = await one<any>(`select id, categories from parties where lower(name) = lower($1) limit 1`, [b.party_name.trim()], c);
    if (ex) {
      if (!ex.categories.includes(cat)) await c.query(`update parties set categories = array_append(categories, $2) where id = $1`, [ex.id, cat]);
      return ex.id;
    }
    const p = await createParty({ ...ctx, perms: { ...ctx.perms, contacts: new Set(['create']), funding: new Set(['create']) } } as Ctx, { name: b.party_name.trim(), category: cat, phone: b.party_phone, force: true }, c);
    return p.id;
  }
  return null;
}

export async function createFunding(ctx: Ctx, b: any) {
  need(ctx, 'funding', 'create');
  const kind = b.kind;
  if (!KIND_LABEL[kind]) throw bad('Choose a funding type');
  const date = needDate(b.received_date, 'received date');
  return tx(async (c) => {
    const acc = await moneyAccount(b.receiving_account_id, c);
    const partyId = await resolveParty(c, ctx, b);
    const d: any = {};
    let amount = money(b.amount, 'amount');
    let liabilitySubtype: string | null = null;
    let creditSubtype = '';
    const lines: any[] = [];

    if (kind === 'loan') {
      if (!partyId) throw bad('Loan provider is required');
      const sanctioned = money(b.sanctioned_amount || b.amount, 'sanctioned amount');
      const disbursed = money(b.amount, 'disbursed amount');
      if (disbursed > sanctioned) throw bad('Disbursed amount cannot be more than sanctioned amount');
      const tenure = Number(b.tenure_months);
      if (!(tenure > 0 && tenure <= 600)) throw bad('Loan tenure (months) is required');
      const freq = ({ monthly: 1, quarterly: 3, half_yearly: 6, yearly: 12 } as any)[b.emi_frequency || 'monthly'] || 1;
      const firstDue = needDate(b.first_emi_date, 'first EMI date');
      const sched = buildSchedule({
        principal: sanctioned, annualRate: Number(b.interest_rate || 0), tenureMonths: tenure, freqMonths: freq, firstDue,
        emi: Number(b.emi_amount || 0) || undefined, dueDay: Number(b.due_day || 0) || undefined, rule: b.due_rule === 'next_day' ? 'next_day' : 'last_day',
      });
      Object.assign(d, {
        loan_type: b.loan_type || null, sanctioned_amount: sanctioned, disbursed_amount: disbursed, start_date: b.start_date || date,
        tenure_months: tenure, rate_type: b.rate_type || 'fixed', emi_amount: sched.emi, emi_frequency: b.emi_frequency || 'monthly',
        first_emi_date: firstDue, last_emi_date: sched.rows[sched.rows.length - 1]?.due_date, processing_charges: r2(b.processing_charges || 0),
        other_charges: r2(b.other_charges || 0), total_repayment: r2(sched.rows.reduce((s, x) => s + x.emi, 0)), due_day: b.due_day || null, due_rule: b.due_rule || 'last_day',
      });
      amount = disbursed;
      liabilitySubtype = 'loan';
      lines.push({ account_id: acc.id, debit: disbursed, memo: 'Loan disbursed' });
      const deducted = r2(sanctioned - disbursed);
      if (deducted > 0) {
        // money kept back by the lender: processing charges are an expense; money used to close an earlier business loan clears that old (opening) liability
        if (b.deduction_reason === 'previous_loan') lines.push({ account_id: await acct('opening_equity', c), debit: deducted, memo: b.deduction_note || 'Earlier business loan closed from this disbursement' });
        else lines.push({ account_id: await acctByCode('6230', c), debit: deducted, memo: b.deduction_note || 'Charges deducted from disbursement' });
        Object.assign(d, { deducted_amount: deducted, deduction_reason: b.deduction_reason || 'charges', deduction_note: b.deduction_note || null });
      }
      lines.push({ account_id: await acct('loan', c), party_id: partyId, credit: sanctioned });
      (b as any).__schedule = sched.rows;
    } else if (kind === 'borrowing') {
      if (!partyId) throw bad('Lender name is required');
      liabilitySubtype = 'borrowing';
      lines.push({ account_id: acc.id, debit: amount }, { account_id: await acct('borrowing', c), party_id: partyId, credit: amount });
    } else if (kind === 'savings' || kind === 'other') {
      if (b.return_required) {
        liabilitySubtype = 'savings_payable';
        lines.push({ account_id: acc.id, debit: amount }, { account_id: await acct('savings_payable', c), party_id: partyId, credit: amount });
      } else {
        creditSubtype = 'capital';
        lines.push({ account_id: acc.id, debit: amount }, { account_id: await acct('capital', c), party_id: partyId, credit: amount });
      }
    } else if (kind === 'owner_capital' || kind === 'additional_capital') {
      lines.push({ account_id: acc.id, debit: amount }, { account_id: await acct('capital', c), party_id: partyId, credit: amount });
    } else if (kind === 'investment') {
      lines.push({ account_id: acc.id, debit: amount }, { account_id: await acct('investment', c), party_id: partyId, credit: amount });
    } else if (kind === 'grant') {
      lines.push({ account_id: acc.id, debit: amount }, { account_id: await acct('grant_income', c), party_id: partyId, credit: amount });
    }

    const prefix = kind === 'loan' ? 'LN' : kind === 'borrowing' ? 'BR' : kind === 'savings' ? 'SV' : 'FND';
    const code = b.__code || (await nextCode(prefix, c));
    const liabilityId = liabilitySubtype ? await acct(liabilitySubtype, c) : null;
    const f = await one<any>(
      `insert into funding_sources(code, kind, party_id, title, taken_by, amount, received_date, receiving_account_id, liability_account_id, purpose,
         return_required, expected_return_date, interest_applicable, interest_rate, interest_method, details, documents, notes, created_by)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19) returning *`,
      [code, kind, partyId, b.title || KIND_LABEL[kind], b.taken_by || null, amount, date, acc.id, liabilityId, b.purpose || null,
        kind === 'loan' || kind === 'borrowing' ? true : !!b.return_required, b.expected_return_date || null,
        kind === 'loan' ? Number(b.interest_rate || 0) > 0 : !!b.interest_applicable, b.interest_rate || null, b.interest_method || null,
        JSON.stringify({ ...d, source: b.source || null, partial_allowed: b.partial_allowed ?? true }), b.documents || [], b.notes || null, ctx.user.id],
      c,
    );
    const je = await post(c, ctx, { date, narration: `${KIND_LABEL[kind]} ${code} received${b.purpose ? ' · ' + b.purpose : ''}`, module: 'funding', type: 'funding', id: f.id, lines });
    await c.query(`update funding_sources set journal_entry_id = $2 where id = $1`, [f.id, je.id]);
    for (const s of (b as any).__schedule || []) {
      await c.query(
        `insert into loan_schedule(funding_id, installment_no, due_date, opening_principal, emi, principal, interest) values ($1,$2,$3,$4,$5,$6,$7)`,
        [f.id, s.installment_no, s.due_date, s.opening_principal, s.emi, s.principal, s.interest],
      );
    }
    await audit(ctx, 'create', 'funding', 'funding', code, null, { ...f, txn: je.txn_no }, null, c);
    return { ...f, txn_no: je.txn_no };
  });
}

export async function listFunding(ctx: Ctx, f: any) {
  need(ctx, 'funding', 'view');
  const rows = await q<any>(
    `select fs.*, p.name as party_name, a.name as account_name,
      coalesce((select sum(principal) from funding_repayments r where r.funding_id = fs.id and r.status='completed'),0) as principal_repaid,
      coalesce((select sum(interest) from funding_repayments r where r.funding_id = fs.id and r.status='completed'),0) as interest_paid,
      (select min(due_date) from loan_schedule s where s.funding_id = fs.id and s.status in ('due','partial')) as next_due
     from funding_sources fs left join parties p on p.id = fs.party_id left join accounts a on a.id = fs.receiving_account_id
     where fs.deleted_at is null and ($1::text is null or fs.kind = $1) order by fs.received_date desc, fs.id desc`,
    [f.kind || null],
  );
  const t = today();
  for (const r of rows) {
    const principal = r.kind === 'loan' ? Number(r.details?.sanctioned_amount || r.amount) : Number(r.amount);
    r.outstanding = r.return_required || r.kind === 'loan' || r.kind === 'borrowing' ? r2(principal - r.principal_repaid) : 0;
    r.overdue = r.next_due && r.next_due < t;
  }
  const totals = await one<any>(
    `select
      coalesce(sum(amount) filter (where status <> 'cancelled'),0) as total_funding,
      coalesce(sum(amount) filter (where kind='loan' and status <> 'cancelled'),0) as loans,
      coalesce(sum(amount) filter (where kind='borrowing' and status <> 'cancelled'),0) as borrowed,
      coalesce(sum(amount) filter (where kind in ('owner_capital','additional_capital','investment') and status <> 'cancelled'),0) as capital,
      coalesce(sum(amount) filter (where kind='savings' and status <> 'cancelled'),0) as savings
     from funding_sources where deleted_at is null`,
  );
  const outstanding = await one<any>(
    `select coalesce(sum(l.credit-l.debit) filter (where a.subtype='loan'),0) as loan_outstanding,
            coalesce(sum(l.credit-l.debit) filter (where a.subtype='borrowing'),0) as borrowed_outstanding,
            coalesce(sum(l.credit-l.debit) filter (where a.subtype='savings_payable'),0) as savings_payable
     from journal_lines l join accounts a on a.id = l.account_id where a.subtype in ('loan','borrowing','savings_payable')`,
  );
  const cash = await one<any>(`select coalesce(sum(l.debit-l.credit),0) as cash from journal_lines l join accounts a on a.id = l.account_id where a.is_money`);
  return { rows, totals: { ...totals, ...outstanding, available_cash: cash.cash } };
}

function scheduleStatus(s: any, t: string) {
  const paid = Number(s.paid_amount);
  if (s.status === 'paid' || paid >= Number(s.emi) - 0.5) return 'paid';
  if (s.due_date < t) return paid > 0 ? 'overdue_partial' : 'overdue';
  return paid > 0 ? 'partial' : 'due';
}

export async function getFunding(ctx: Ctx, id: number) {
  need(ctx, 'funding', 'view');
  const f = await one<any>(
    `select fs.*, p.name as party_name, p.phone as party_phone, a.name as account_name, je.txn_no
     from funding_sources fs left join parties p on p.id = fs.party_id left join accounts a on a.id = fs.receiving_account_id
     left join journal_entries je on je.id = fs.journal_entry_id where fs.id = $1 and fs.deleted_at is null`,
    [id],
  );
  if (!f) throw notFound('Funding record');
  const t = today();
  const schedule = (await q<any>(`select * from loan_schedule where funding_id = $1 order by installment_no`, [id])).map((s) => ({
    ...s, display_status: scheduleStatus(s, t), pending: r2(Math.max(0, Number(s.emi) - Number(s.paid_amount))),
  }));
  const repayments = await q<any>(
    `select r.*, coalesce(a.name, 'Paid personally by ' || pp.name) as account_name, je.txn_no from funding_repayments r left join accounts a on a.id = r.paid_from_account_id left join parties pp on pp.id = r.paid_personally_by
     left join journal_entries je on je.id = r.journal_entry_id where r.funding_id = $1 and r.deleted_at is null order by r.pay_date desc, r.id desc`,
    [id],
  );
  const liability = f.liability_account_id ? await partyPayable((await one<any>(`select subtype from accounts where id=$1`, [f.liability_account_id]))!.subtype, f.party_id) : 0;
  const principal = f.kind === 'loan' ? Number(f.details?.sanctioned_amount || f.amount) : Number(f.amount);
  const repaidP = r2(repayments.filter((r) => r.status === 'completed').reduce((s, r) => s + Number(r.principal), 0));
  const outstandingPrincipal = r2(principal - repaidP);
  const outstandingInterest = r2(schedule.reduce((s, x) => s + Math.max(0, Number(x.interest) - Number(x.paid_interest)), 0));
  return {
    ...f, schedule, repayments, outstanding_principal: f.return_required || ['loan', 'borrowing'].includes(f.kind) ? outstandingPrincipal : 0,
    outstanding_interest: outstandingInterest, party_ledger_balance: liability,
    next_emi: schedule.find((s) => s.display_status !== 'paid') || null,
  };
}

export async function repayFunding(ctx: Ctx, id: number, b: any) {
  need(ctx, 'funding', 'edit');
  const date = needDate(b.pay_date || today(), 'payment date');
  return tx(async (c) => {
    const f = await one<any>(`select * from funding_sources where id = $1 for update`, [id], c);
    if (!f) throw notFound('Funding record');
    if (f.status !== 'active') throw bad(`This ${f.kind} is ${f.status}`);
    if (!f.liability_account_id) throw bad('This funding is capital/grant — it has no repayment');
    const personal = b.paid_personally_by ? await one<any>(`select id, name from parties where id = $1 and deleted_at is null`, [Number(b.paid_personally_by)], c) : null;
    if (b.paid_personally_by && !personal) throw bad('Choose who paid from their own money');
    const acc = personal ? null : await moneyAccount(b.paid_from_account_id, c);
    const kind = b.kind || (f.kind === 'loan' ? 'emi' : 'repayment');
    const charges = money(b.charges || 0, 'charges', true);
    let principal = 0;
    let interest = 0;
    const allocation: any[] = [];
    const repaidRow = await one<any>(`select coalesce(sum(principal),0) as p from funding_repayments where funding_id = $1 and status='completed'`, [id], c);
    const totalPrincipal = f.kind === 'loan' ? Number(f.details?.sanctioned_amount || f.amount) : Number(f.amount);
    const outstanding = r2(totalPrincipal - Number(repaidRow!.p));

    if (f.kind === 'loan' && kind !== 'foreclosure') {
      let left = money(b.amount);
      const rows = await q<any>(
        `select * from loan_schedule where funding_id = $1 and status <> 'paid' ${b.schedule_id ? 'and id >= $2' : ''} order by installment_no for update`,
        b.schedule_id ? [id, Number(b.schedule_id)] : [id],
        c,
      );
      for (const s of rows) {
        if (left <= 0) break;
        const iDue = r2(Number(s.interest) - Number(s.paid_interest));
        const pDue = r2(Number(s.principal) - Number(s.paid_principal));
        const pi = Math.min(left, iDue); left = r2(left - pi);
        const pp = Math.min(left, pDue); left = r2(left - pp);
        interest = r2(interest + pi); principal = r2(principal + pp);
        const paid = r2(Number(s.paid_amount) + pi + pp);
        await c.query(
          `update loan_schedule set paid_amount = $2, paid_interest = paid_interest + $3, paid_principal = paid_principal + $4, status = $5 where id = $1`,
          [s.id, paid, pi, pp, paid >= Number(s.emi) - 0.5 ? 'paid' : 'partial'],
        );
        allocation.push({ installment: s.installment_no, interest: pi, principal: pp });
      }
      if (left > 0.5) throw bad(`Amount is ₹${left} more than the total pending on this loan. Use foreclosure to close it.`);
    } else if (f.kind === 'loan' && kind === 'foreclosure') {
      principal = outstanding;
      interest = money(b.interest || 0, 'interest', true);
      const before = await q<any>(`select id, paid_principal, paid_amount, status from loan_schedule where funding_id = $1 and status <> 'paid' for update`, [id], c);
      await c.query(`update loan_schedule set status = 'paid', paid_principal = principal, paid_amount = greatest(paid_amount, paid_principal) where funding_id = $1 and status <> 'paid'`, [id]);
      allocation.push({ foreclosure: true, principal, interest, before });
    } else {
      interest = money(b.interest || 0, 'interest', true);
      principal = r2(money(b.amount) - interest);
      if (principal > outstanding + 0.5) throw bad(`Only ₹${outstanding} principal is outstanding`);
    }
    if (principal <= 0 && interest <= 0 && charges <= 0) throw bad('Nothing to pay');
    const total = r2(principal + interest + charges);
    const code = b.__code || (await nextCode('RP', c, { fy: true, date }));
    const r = await one<any>(
      `insert into funding_repayments(code, funding_id, schedule_id, pay_date, amount, principal, interest, charges, paid_from_account_id, paid_personally_by, mode, reference, kind, allocation, notes, created_by)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16) returning *`,
      [code, id, b.schedule_id || null, date, total, principal, interest, charges, acc?.id || null, personal?.id || null, b.mode || null, b.reference || null, kind, JSON.stringify(allocation), b.notes || null, ctx.user.id],
      c,
    );
    // paid by a person from their own money → the business owes that person (reimbursement payable)
    const lines: any[] = [personal
      ? { account_id: await acct('reimb_payable', c), party_id: personal.id, credit: total, memo: `Paid personally by ${personal.name}` }
      : { account_id: acc!.id, credit: total }];
    if (principal > 0) lines.push({ account_id: f.liability_account_id, party_id: f.party_id, debit: principal, memo: 'Principal' });
    if (interest > 0) lines.push({ account_id: await acctByCode('6200', c), debit: interest, memo: 'Interest' });
    if (charges > 0) lines.push({ account_id: await acct('bank_charges', c), debit: charges, memo: 'Charges' });
    const je = await post(c, ctx, { date, narration: `${kind === 'foreclosure' ? 'Foreclosure' : 'Repayment'} ${code} for ${f.code}${personal ? ' · paid personally by ' + personal.name : ''}`, module: 'funding', type: 'funding_repayment', id: r.id, lines });
    await c.query(`update funding_repayments set journal_entry_id = $2 where id = $1`, [r.id, je.id]);
    if (r2(outstanding - principal) <= 0.5) await c.query(`update funding_sources set status = 'closed' where id = $1`, [id]);
    await audit(ctx, 'repay', 'funding', 'funding', f.code, null, { ...r, txn: je.txn_no }, null, c);
    return { ...r, txn_no: je.txn_no };
  });
}

export async function reverseRepayment(ctx: Ctx, repaymentId: number, reason: string) {
  need(ctx, 'funding', 'cancel');
  return tx(async (c) => {
    const r = await one<any>(`select * from funding_repayments where id = $1 for update`, [repaymentId], c);
    if (!r || r.status !== 'completed') throw bad('Repayment not found or already reversed');
    await reverse(c, ctx, r.journal_entry_id, reason);
    for (const a of r.allocation || []) {
      if (a.installment) {
        await c.query(
          `update loan_schedule set paid_interest = paid_interest - $3, paid_principal = paid_principal - $4, paid_amount = paid_amount - $3 - $4,
             status = case when paid_amount - $3 - $4 <= 0 then 'due' else 'partial' end where funding_id = $1 and installment_no = $2`,
          [r.funding_id, a.installment, a.interest, a.principal],
        );
      }
    }
    for (const a of r.allocation || []) {
      for (const s of a.before || []) {
        await c.query(`update loan_schedule set paid_principal = $2, paid_amount = $3, status = $4 where id = $1`, [s.id, s.paid_principal, s.paid_amount, s.status]);
      }
    }
    await c.query(`update funding_repayments set status = 'reversed' where id = $1`, [repaymentId]);
    await c.query(`update funding_sources set status = 'active' where id = $1 and status = 'closed'`, [r.funding_id]);
    return { ok: true };
  });
}

export async function cancelFunding(ctx: Ctx, id: number, reason: string) {
  need(ctx, 'funding', 'cancel');
  return tx(async (c) => {
    const f = await one<any>(`select * from funding_sources where id = $1 for update`, [id], c);
    if (!f) throw notFound('Funding record');
    if (f.status === 'cancelled') throw bad('Already cancelled');
    const r = await one(`select 1 from funding_repayments where funding_id = $1 and status = 'completed'`, [id], c);
    if (r) throw bad('Reverse the repayments first');
    await reverse(c, ctx, f.journal_entry_id, reason);
    await c.query(`update funding_sources set status = 'cancelled' where id = $1`, [id]);
    await audit(ctx, 'cancel', 'funding', 'funding', f.code, { status: f.status }, { status: 'cancelled' }, reason, c);
    return { ok: true };
  });
}
