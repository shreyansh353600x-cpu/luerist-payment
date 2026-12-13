// Money accounts, internal transfers and trading.
import { q, one, tx, bad, notFound, Q } from '../db';
import { Ctx, audit, need, can } from '../auth';
import { nextCode, r2, money, needDate, today, nowTime } from '../util';
import { post, reverse, acct, balance, moneyAccount, ensureFunds } from '../ledger';
import { registerApproval, submitForApproval, pendingFor, decide } from '../approvals';

const MONEY_SUBTYPES: Record<string, string> = {
  bank: 'Bank Account', cash: 'Cash', savings_wallet: 'Savings Wallet', trading: 'Trading Account', wallet: 'Wallet Holder', gateway: 'Payment Gateway / UPI', other_money: 'Other Authorized Account',
};

export async function listMoneyAccounts(ctx: Ctx, opts: { includeInactive?: boolean } = {}) {
  return q<any>(
    `select a.*, p.name as party_name, coalesce((select sum(debit - credit) from journal_lines l where l.account_id = a.id),0) as balance
     from accounts a left join parties p on p.id = a.party_id where a.is_money ${opts.includeInactive ? '' : 'and a.active'} order by a.subtype, a.code`,
  );
}

export async function createMoneyAccount(ctx: Ctx, b: any) {
  need(ctx, 'accounts', 'create');
  if (!MONEY_SUBTYPES[b.subtype] || b.subtype === 'wallet') throw bad('Choose an account type (wallets are created from Wallet Holders)');
  if (!b.name || b.name.trim().length < 2) throw bad('Account name is required');
  return tx(async (c) => {
    const prefix = b.subtype === 'trading' ? 'T' : 'M';
    const code = await nextCode(prefix, c, { pad: 4 });
    const a = await one<any>(
      `insert into accounts(code, name, type, subtype, is_money, meta, description) values ($1,$2,'asset',$3,true,$4,$5) returning *`,
      [code, b.name.trim(), b.subtype, JSON.stringify({ platform: b.platform || null, account_number_last4: b.last4 || null, bank: b.bank || null }), b.description || null],
      c,
    );
    const opening = Number(b.opening_balance || 0);
    if (opening > 0) {
      await post(c, ctx, {
        date: b.opening_date || today(), narration: `Opening balance – ${a.name}`, module: 'accounts', type: 'account', id: a.id,
        lines: [{ account_id: a.id, debit: opening }, { account_id: await acct('opening_equity', c), credit: opening }],
      });
    }
    await audit(ctx, 'create', 'accounts', 'account', a.code, null, { ...a, opening }, null, c);
    return a;
  });
}

export async function updateMoneyAccount(ctx: Ctx, id: number, b: any) {
  need(ctx, 'accounts', 'edit');
  const a = await one<any>(`select * from accounts where id = $1 and is_money`, [id]);
  if (!a) throw notFound('Account');
  const row = await one<any>(
    `update accounts set name = coalesce($2, name), active = coalesce($3, active), description = coalesce($4, description), meta = meta || $5 where id = $1 returning *`,
    [id, b.name || null, typeof b.active === 'boolean' ? b.active : null, b.description ?? null, JSON.stringify(b.meta || {})],
  );
  await audit(ctx, 'update', 'accounts', 'account', a.code, a, row);
  return row;
}

// ───────────────────────── transfers ─────────────────────────

async function postTransfer(c: Q, ctx: Ctx, t: any) {
  const from = await moneyAccount(t.from_account_id, c);
  const to = await moneyAccount(t.to_account_id, c);
  await ensureFunds(from.id, r2(Number(t.amount) + Number(t.charges || 0)), c);
  const lines = [
    { account_id: to.id, debit: t.amount, memo: `From ${from.name}` },
    { account_id: from.id, credit: r2(Number(t.amount) + Number(t.charges || 0)), memo: `To ${to.name}` },
  ];
  if (Number(t.charges) > 0) lines.push({ account_id: await acct('bank_charges', c), debit: t.charges, memo: 'Transfer charges' } as any);
  const je = await post(c, ctx, { date: t.transfer_date, narration: `Internal transfer ${t.code}: ${from.name} → ${to.name}${t.purpose ? ' · ' + t.purpose : ''}`, module: 'transfers', type: 'transfer', id: t.id, lines });
  await c.query(`update transfers set status = 'completed', journal_entry_id = $2 where id = $1`, [t.id, je.id]);
  return je;
}

registerApproval('transfer', {
  async onApprove(c, ctx, a) {
    const t = await one<any>(`select * from transfers where id = $1 for update`, [a.record_id], c);
    if (!t || !['pending_approval', 'draft'].includes(t.status)) throw bad('Transfer is not awaiting approval');
    await c.query(`update transfers set approved_by = $2 where id = $1`, [t.id, ctx.user.id]);
    await postTransfer(c, ctx, t);
  },
  async onReject(c, ctx, a, status) {
    await c.query(`update transfers set status = $2 where id = $1`, [a.record_id, status === 'returned' ? 'draft' : 'cancelled']);
  },
});

export async function createTransfer(ctx: Ctx, b: any, opts: { c?: Q; approveNow?: boolean } = {}) {
  need(ctx, 'transfers', 'create');
  const amount = money(b.amount);
  const charges = money(b.charges || 0, 'charges', true);
  if (Number(b.from_account_id) === Number(b.to_account_id)) throw bad('Source and destination must be different');
  const run = async (c: Q) => {
    const from = await moneyAccount(b.from_account_id, c);
    const to = await moneyAccount(b.to_account_id, c);
    const date = needDate(b.transfer_date || today(), 'transfer date');
    const code = b.__code || (await nextCode('TRF', c, { fy: true, date }));
    const t = await one<any>(
      `insert into transfers(code, transfer_date, transfer_time, from_account_id, to_account_id, amount, charges, purpose, mode, reference, status, proof_file_id, notes, created_by)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) returning *`,
      [code, date, b.transfer_time || nowTime(), from.id, to.id, amount, charges, b.purpose || null, b.mode || null, b.reference || null,
        b.save_as_draft ? 'draft' : 'pending_approval', b.proof_file_id || null, b.notes || null, ctx.user.id],
      c,
    );
    await audit(ctx, 'create', 'transfers', 'transfer', code, null, t, null, c);
    if (b.save_as_draft) return { ...t };
    const r = await submitForApproval(c, ctx, {
      type: 'transfer', module: 'transfers', record_type: 'transfer', record_id: t.id,
      title: `Transfer ${code}: ${from.name} → ${to.name}`, amount, description: b.purpose,
    }, opts.approveNow ?? !!b.approve_now);
    if (r.approval_id) await c.query(`update transfers set approval_id = $2 where id = $1`, [t.id, r.approval_id]);
    return one<any>(`select * from transfers where id = $1`, [t.id], c);
  };
  return opts.c ? run(opts.c) : tx(run);
}

export async function submitTransfer(ctx: Ctx, id: number) {
  need(ctx, 'transfers', 'submit');
  return tx(async (c) => {
    const t = await one<any>(`select * from transfers where id = $1 for update`, [id], c);
    if (!t) throw notFound('Transfer');
    if (t.status !== 'draft') throw bad('Only drafts can be submitted');
    await c.query(`update transfers set status = 'pending_approval' where id = $1`, [id]);
    const r = await submitForApproval(c, ctx, { type: 'transfer', module: 'transfers', record_type: 'transfer', record_id: id, title: `Transfer ${t.code}`, amount: t.amount, description: t.purpose });
    if (r.approval_id) await c.query(`update transfers set approval_id = $2 where id = $1`, [id, r.approval_id]);
    return one(`select * from transfers where id = $1`, [id], c);
  });
}

export async function listTransfers(ctx: Ctx, f: any) {
  need(ctx, 'transfers', 'view');
  return q<any>(
    `select t.*, fa.name as from_name, ta.name as to_name, u.full_name as created_by_name, je.txn_no
     from transfers t join accounts fa on fa.id = t.from_account_id join accounts ta on ta.id = t.to_account_id
     left join users u on u.id = t.created_by left join journal_entries je on je.id = t.journal_entry_id
     where t.deleted_at is null and ($1::text is null or t.status = $1) and ($2::int is null or t.from_account_id = $2 or t.to_account_id = $2)
     order by t.id desc limit 500`,
    [f.status || null, f.account_id ? Number(f.account_id) : null],
  );
}

export async function transferAction(ctx: Ctx, id: number, action: string, b: any) {
  return tx(async (c) => {
    const t = await one<any>(`select * from transfers where id = $1 for update`, [id], c);
    if (!t) throw notFound('Transfer');
    if (action === 'cancel') {
      need(ctx, 'transfers', 'cancel');
      if (!['draft', 'pending_approval'].includes(t.status)) throw bad('Only drafts or pending transfers can be cancelled. Use reverse for completed ones.');
      const ap = await pendingFor('transfer', id, c);
      if (ap) await c.query(`update approvals set status = 'cancelled', decided_at = now(), decision_note = $2 where id = $1`, [ap.id, b.reason || 'Cancelled']);
      await c.query(`update transfers set status = 'cancelled' where id = $1`, [id]);
    } else if (action === 'fail') {
      need(ctx, 'transfers', 'edit');
      if (t.status === 'completed') throw bad('Completed transfers must be reversed, not failed');
      await c.query(`update transfers set status = 'failed', notes = coalesce(notes,'') || $2 where id = $1`, [id, `\nFailed: ${b.reason || ''}`]);
    } else if (action === 'reverse') {
      need(ctx, 'transfers', 'cancel');
      if (t.status !== 'completed') throw bad('Only completed transfers can be reversed');
      await reverse(c, ctx, t.journal_entry_id, b.reason, b.date);
      await c.query(`update transfers set status = 'reversed' where id = $1`, [id]);
    } else throw bad('Unknown action');
    await audit(ctx, action, 'transfers', 'transfer', t.code, { status: t.status }, { status: action }, b.reason || null, c);
    return one(`select * from transfers where id = $1`, [id], c);
  });
}

// ───────────────────────── trading ─────────────────────────

export async function tradingOverview(ctx: Ctx, f: any) {
  need(ctx, 'trading', 'view');
  const accounts = await q<any>(
    `select a.*, coalesce((select sum(debit-credit) from journal_lines l where l.account_id = a.id),0) as balance from accounts a where a.subtype = 'trading' order by a.code`,
  );
  const ids = accounts.map((a) => a.id);
  const month = /^\d{4}-\d{2}$/.test(f.month || '') ? f.month : today().slice(0, 7);
  const entries = ids.length
    ? await q<any>(
        `select t.*, a.name as account_name, je.txn_no from trading_entries t join accounts a on a.id = t.account_id
         left join journal_entries je on je.id = t.journal_entry_id
         where t.deleted_at is null and t.account_id = any($1) and ($2::int is null or t.account_id = $2) order by t.entry_date desc, t.id desc limit 1000`,
        [ids, f.account_id ? Number(f.account_id) : null],
      )
    : [];
  const perAccount = [];
  for (const a of accounts) {
    const flows = await one<any>(
      `select
        coalesce(sum(case when t.to_account_id = $1 then t.amount end),0) as capital_added,
        coalesce(sum(case when t.from_account_id = $1 then t.amount end),0) as capital_withdrawn
       from transfers t where t.status = 'completed' and (t.to_account_id = $1 or t.from_account_id = $1)`,
      [a.id],
    );
    const opening = await one<any>(`select coalesce(sum(l.debit),0) as o from journal_lines l join journal_entries e on e.id = l.entry_id where l.account_id = $1 and e.source_type = 'account' and e.status='posted'`, [a.id]);
    const res = await one<any>(
      `select coalesce(sum(realized_pl),0) as realized, coalesce(sum(charges),0) as charges from trading_entries where account_id = $1 and status = 'posted'`,
      [a.id],
    );
    const lastU = await one<any>(`select unrealized_pl from trading_entries where account_id = $1 and status = 'posted' order by entry_date desc, id desc limit 1`, [a.id]);
    perAccount.push({
      ...a, platform: a.meta?.platform, initial_capital: opening?.o || 0, capital_added: flows.capital_added, capital_withdrawn: flows.capital_withdrawn,
      realized_pl: res.realized, charges: res.charges, net_result: r2(res.realized - res.charges), unrealized_pl: lastU?.unrealized_pl || 0,
    });
  }
  const daily = await q<any>(
    `select entry_date as date, sum(realized_pl - charges) as net, sum(realized_pl) as realized, sum(charges) as charges
     from trading_entries where status = 'posted' and to_char(entry_date,'YYYY-MM') = $1 and ($2::int is null or account_id = $2) group by entry_date order by entry_date`,
    [month, f.account_id ? Number(f.account_id) : null],
  );
  const monthly = await q<any>(
    `select to_char(entry_date,'YYYY-MM') as month, sum(realized_pl - charges) as net from trading_entries where status = 'posted' and ($1::int is null or account_id = $1)
     group by 1 order by 1 desc limit 24`,
    [f.account_id ? Number(f.account_id) : null],
  );
  return { accounts: perAccount, entries, month, daily, monthly: monthly.reverse() };
}

export async function createTradingEntry(ctx: Ctx, b: any) {
  need(ctx, 'trading', 'create');
  const date = needDate(b.entry_date || today(), 'date');
  const realized = r2(b.realized_pl || 0);
  const unrealized = r2(b.unrealized_pl || 0);
  const charges = money(b.charges || 0, 'charges', true);
  return tx(async (c) => {
    const a = await one<any>(`select * from accounts where id = $1 and subtype = 'trading'`, [Number(b.account_id)], c);
    if (!a) throw bad('Choose a trading account');
    const dup = await one(`select 1 from trading_entries where account_id = $1 and entry_date = $2 and status = 'posted'`, [a.id, date], c);
    if (dup) throw bad('A result for this date is already recorded. Reverse it first to correct it.');
    const t = await one<any>(
      `insert into trading_entries(account_id, entry_date, realized_pl, unrealized_pl, charges, notes, created_by) values ($1,$2,$3,$4,$5,$6,$7) returning *`,
      [a.id, date, realized, unrealized, charges, b.notes || null, ctx.user.id],
      c,
    );
    const pl = await acct('trading_pl', c);
    const lines: any[] = [];
    if (realized > 0) lines.push({ account_id: a.id, debit: realized }, { account_id: pl, credit: realized });
    if (realized < 0) lines.push({ account_id: pl, debit: -realized }, { account_id: a.id, credit: -realized });
    if (charges > 0) lines.push({ account_id: await acct('trading_charges', c), debit: charges }, { account_id: a.id, credit: charges });
    if (lines.length) {
      const je = await post(c, ctx, { date, narration: `Trading result ${date} – ${a.name}`, module: 'trading', type: 'trading_entry', id: t.id, lines });
      await c.query(`update trading_entries set journal_entry_id = $2 where id = $1`, [t.id, je.id]);
    }
    await audit(ctx, 'create', 'trading', 'trading_entry', t.id, null, t, null, c);
    return t;
  });
}

export async function reverseTradingEntry(ctx: Ctx, id: number, reason: string) {
  need(ctx, 'trading', 'cancel');
  return tx(async (c) => {
    const t = await one<any>(`select * from trading_entries where id = $1 for update`, [id], c);
    if (!t || t.status !== 'posted') throw bad('Entry not found or already reversed');
    if (t.journal_entry_id) await reverse(c, ctx, t.journal_entry_id, reason);
    else if (!reason) throw bad('Reason required');
    await c.query(`update trading_entries set status = 'reversed' where id = $1`, [id]);
    await audit(ctx, 'reverse', 'trading', 'trading_entry', id, t, { status: 'reversed' }, reason, c);
    return { ok: true };
  });
}

export async function accountStatement(ctx: Ctx, id: number, f: any) {
  if (!can(ctx, 'ledger', 'view') && !can(ctx, 'accounts', 'view')) need(ctx, 'ledger', 'view');
  const a = await one<any>(`select a.*, p.name as party_name from accounts a left join parties p on p.id = a.party_id where a.id = $1`, [id]);
  if (!a) throw notFound('Account');
  const from = f.from || '1900-01-01';
  const to = f.to || '2999-12-31';
  const opening = await one<any>(
    `select coalesce(sum(l.debit - l.credit),0) as b from journal_lines l join journal_entries e on e.id = l.entry_id where l.account_id = $1 and e.entry_date < $2`,
    [id, from],
  );
  const lines = await q<any>(
    `select e.id as entry_id, e.txn_no, e.entry_date, e.narration, e.status, e.source_module, e.source_type, e.source_id, l.debit, l.credit, l.memo, p.name as party_name
     from journal_lines l join journal_entries e on e.id = l.entry_id left join parties p on p.id = l.party_id
     where l.account_id = $1 and e.entry_date between $2 and $3 order by e.entry_date, e.id`,
    [id, from, to],
  );
  let run = Number(opening?.b || 0);
  for (const l of lines) { run = r2(run + Number(l.debit) - Number(l.credit)); l.balance = run; }
  return { account: a, opening: Number(opening?.b || 0), lines, closing: run };
}

export { MONEY_SUBTYPES, balance, decide };
