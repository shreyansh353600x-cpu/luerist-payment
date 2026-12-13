import { q, one, Q, bad, notFound } from './db';
import { r2, nextCode, today } from './util';
import { Ctx, audit } from './auth';

export type Line = { account_id: number; party_id?: number | null; debit?: number; credit?: number; memo?: string | null };

export async function acct(subtype: string, c?: Q): Promise<number> {
  const r = await one<{ id: number }>(`select id from accounts where subtype = $1 and is_system and party_id is null order by code limit 1`, [subtype], c);
  if (!r) throw new Error(`System account "${subtype}" missing`);
  return r.id;
}

export async function acctByCode(code: string, c?: Q): Promise<number> {
  const r = await one<{ id: number }>(`select id from accounts where code = $1`, [code], c);
  if (!r) throw bad(`Account ${code} not found`);
  return r.id;
}

export async function moneyAccount(id: any, c?: Q) {
  const a = await one<any>(`select * from accounts where id = $1`, [Number(id)], c);
  if (!a) throw bad('Selected payment account was not found');
  if (!a.is_money) throw bad(`${a.name} is not a money account`);
  if (!a.active) throw bad(`${a.name} is inactive`);
  return a;
}

export async function balance(accountId: number, c?: Q, partyId?: number | null): Promise<number> {
  const r = await one<{ b: number }>(
    `select coalesce(sum(debit - credit), 0) as b from journal_lines l join journal_entries e on e.id = l.entry_id
     where l.account_id = $1 ${partyId ? 'and l.party_id = $2' : ''}`,
    partyId ? [accountId, partyId] : [accountId],
    c,
  );
  return r2(r?.b || 0);
}

/** Party balance on a control account, positive = we owe them (credit balance). */
export async function partyPayable(subtype: string, partyId: number, c?: Q) {
  const r = await one<{ b: number }>(
    `select coalesce(sum(l.credit - l.debit), 0) as b from journal_lines l join accounts a on a.id = l.account_id
     where a.subtype = $1 and l.party_id = $2`,
    [subtype, partyId],
    c,
  );
  return r2(r?.b || 0);
}

export async function ensureFunds(accountId: number, amount: number, c: Q) {
  const a = await one<any>(`select * from accounts where id = $1`, [accountId], c);
  if (!a) throw bad('Account not found');
  if (a.subtype !== 'wallet') return;
  await c.query(`select pg_advisory_xact_lock(9100000 + $1)`, [accountId]);
  const b = await balance(accountId, c);
  if (b < amount) throw bad(`${a.name} has only ₹${b.toLocaleString('en-IN')} available. Request additional funds or mark it as paid from personal funds.`);
}

export async function post(
  c: Q,
  ctx: Partial<Ctx> | null,
  e: { date: string; narration: string; module: string; type: string; id: any; lines: Line[] },
): Promise<{ id: number; txn_no: string }> {
  const lines = e.lines
    .map((l) => ({ ...l, debit: r2(l.debit || 0), credit: r2(l.credit || 0) }))
    .filter((l) => l.debit > 0 || l.credit > 0);
  // a negative amount on one side becomes a positive amount on the other
  for (const l of lines) {
    if (l.debit < 0) { l.credit = r2(l.credit - l.debit); l.debit = 0; }
    if (l.credit < 0) { l.debit = r2(l.debit - l.credit); l.credit = 0; }
    if (l.debit > 0 && l.credit > 0) {
      const net = r2(l.debit - l.credit);
      l.debit = net > 0 ? net : 0;
      l.credit = net < 0 ? -net : 0;
    }
  }
  const final = lines.filter((l) => l.debit > 0 || l.credit > 0);
  const dr = r2(final.reduce((s, l) => s + l.debit, 0));
  const cr = r2(final.reduce((s, l) => s + l.credit, 0));
  if (final.length < 2) throw bad('An accounting entry needs at least two lines');
  if (dr !== cr) throw bad(`Accounting entry does not balance (Dr ${dr} / Cr ${cr})`);
  const txn = await nextCode('TXN', c, { pad: 6 });
  const je = await one<{ id: number }>(
    `insert into journal_entries(txn_no, entry_date, narration, source_module, source_type, source_id, created_by)
     values ($1,$2,$3,$4,$5,$6,$7) returning id`,
    [txn, e.date || today(), e.narration, e.module, e.type, e.id == null ? null : String(e.id), ctx?.user?.id ?? null],
    c,
  );
  for (const l of final) {
    await c.query(
      `insert into journal_lines(entry_id, account_id, party_id, debit, credit, memo) values ($1,$2,$3,$4,$5,$6)`,
      [je!.id, l.account_id, l.party_id || null, l.debit, l.credit, l.memo || null],
    );
  }
  return { id: je!.id, txn_no: txn };
}

export async function reverse(c: Q, ctx: Partial<Ctx> | null, entryId: number | null | undefined, reason: string, date?: string) {
  if (!entryId) return null;
  const e = await one<any>(`select * from journal_entries where id = $1 for update`, [entryId], c);
  if (!e) throw notFound('Journal entry');
  if (e.status !== 'posted') throw bad(`Entry ${e.txn_no} is already ${e.status}`);
  if (!reason || reason.trim().length < 3) throw bad('A reason is required to reverse a financial entry');
  const lines = await q<any>(`select * from journal_lines where entry_id = $1`, [entryId], c);
  const txn = await nextCode('TXN', c, { pad: 6 });
  const rev = await one<{ id: number }>(
    `insert into journal_entries(txn_no, entry_date, narration, source_module, source_type, source_id, status, reversal_of, reason, created_by)
     values ($1,$2,$3,$4,$5,$6,'reversal',$7,$8,$9) returning id`,
    [txn, date || today(), `Reversal of ${e.txn_no}: ${e.narration}`, e.source_module, e.source_type, e.source_id, entryId, reason, ctx?.user?.id ?? null],
    c,
  );
  for (const l of lines) {
    await c.query(
      `insert into journal_lines(entry_id, account_id, party_id, debit, credit, memo) values ($1,$2,$3,$4,$5,$6)`,
      [rev!.id, l.account_id, l.party_id, l.credit, l.debit, l.memo],
    );
  }
  await c.query(`update journal_entries set status = 'reversed', reversed_by = $2 where id = $1`, [entryId, rev!.id]);
  await audit(ctx, 'reverse', 'ledger', 'journal_entry', e.txn_no, { status: 'posted' }, { reversal: txn }, reason, c);
  return { id: rev!.id, txn_no: txn };
}

export async function entryWithLines(id: number, c?: Q) {
  const e = await one<any>(`select e.*, u.full_name as created_by_name from journal_entries e left join users u on u.id = e.created_by where e.id = $1`, [id], c);
  if (!e) return null;
  e.lines = await q<any>(
    `select l.*, a.code, a.name as account_name, p.name as party_name from journal_lines l
     join accounts a on a.id = l.account_id left join parties p on p.id = l.party_id where l.entry_id = $1 order by l.id`,
    [id],
    c,
  );
  return e;
}

export async function entriesFor(sourceType: string, sourceId: any, c?: Q) {
  return q<any>(
    `select id, txn_no, entry_date, narration, status, reversal_of from journal_entries where source_type = $1 and source_id = $2 order by id`,
    [sourceType, String(sourceId)],
    c,
  );
}
