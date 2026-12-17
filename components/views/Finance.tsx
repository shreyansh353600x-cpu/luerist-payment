'use client';
import React, { useEffect, useMemo, useState } from 'react';
import {
  useApi, useApp, useAction, useAsk, post, get, patch, PageHead, Table, Badge, Drawer, KV, inr, inr0, compact, fdate, fdt, title, Tabs, Field, Select, YesNo,
  AccountPicker, PartyPicker, FileField, Files, Stat, Loading, BarChart, today, r2, qty, DocLinks, Seg, qs, ErrorBox, SuperActions, useSuperDelete,
} from '../ui';

const KINDS: [string, string][] = [['loan', 'Loan'], ['savings', 'Savings'], ['borrowing', 'Borrowed money'], ['owner_capital', 'Owner capital'], ['additional_capital', 'Additional capital'], ['investment', 'External investment'], ['grant', 'Grant / assistance'], ['other', 'Other source']];

// ───────────────────────── Funding ─────────────────────────
export function FundingList() {
  const { query, nav, can } = useApp();
  const [kind, setKind] = useState(query.get('kind') || '');
  const [creating, setCreating] = useState(query.get('new') === '1');
  const { data } = useApi<any>(`funding${qs({ kind })}`, [kind]);
  const t = data?.totals;
  return (
    <div>
      <PageHead title="Funding & Investment" sub="Loans, savings, borrowed money and capital — tracked by source, never counted as revenue">
        {can('funding', 'create') && <button className="btn primary" onClick={() => setCreating(true)}>+ Record funding</button>}
      </PageHead>
      {t && (
        <div className="grid g4" style={{ marginBottom: 16 }}>
          <Stat hero label="Total funding received" value={inr0(t.total_funding)} sub={`Available cash ${compact(t.available_cash)}`} />
          <Stat label="Loans received / outstanding" value={inr0(t.loan_outstanding)} sub={`Received ${compact(t.loans)}`} onClick={() => setKind('loan')} />
          <Stat label="Borrowed outstanding" value={inr0(t.borrowed_outstanding)} sub={`Borrowed ${compact(t.borrowed)}`} onClick={() => setKind('borrowing')} />
          <Stat label="Owner capital & investment" value={inr0(t.capital)} sub={`Returnable savings ${compact(t.savings_payable)}`} onClick={() => setKind('owner_capital')} />
        </div>
      )}
      <div className="card">
        <Table rows={data?.rows} bulk={{ kind: 'funding', name: 'funding' }} exportSet="funding" onRow={(r) => nav(`/funding/${r.id}`)} tools={<Select value={kind} onChange={setKind} options={KINDS} placeholder="All types" />}
          cols={[
            { k: 'code', label: 'ID', render: (r) => <span className="mono">{r.code}</span> },
            { k: 'kind', label: 'Type', render: (r) => title(r.kind) },
            { k: 'party_name', label: 'Provider', render: (r) => <div>{r.party_name || '—'}<div className="small muted">{r.purpose}</div></div> },
            { k: 'received_date', label: 'Received', render: (r) => fdate(r.received_date) },
            { k: 'amount', label: 'Amount', money: true, sum: true },
            { k: 'outstanding', label: 'Outstanding', money: true, sum: true },
            { k: 'next_due', label: 'Next due', render: (r) => (r.next_due ? <span className={r.overdue ? 'neg' : ''}>{fdate(r.next_due)}</span> : r.expected_return_date ? fdate(r.expected_return_date) : '—') },
            { k: 'status', label: 'Status', render: (r) => <Badge s={r.status} /> },
          ]} />
      </div>
      {creating && <FundingForm onClose={() => { setCreating(false); nav('/funding'); }} />}
    </div>
  );
}

function FundingForm({ onClose, init, editId, onDone }: { onClose: () => void; init?: any; editId?: number; onDone?: (r: any) => void }) {
  const { nav, reloadLookups } = useApp();
  const { run, busy } = useAction();
  const [v, setV] = useState<any>(init || { kind: 'loan', received_date: today(), emi_frequency: 'monthly', rate_type: 'fixed', due_rule: 'last_day', return_required: false, interest_applicable: false });
  const [preview, setPreview] = useState<any>(null);
  const s = (k: string) => (e: any) => setV({ ...v, [k]: e?.target ? e.target.value : e });
  const loan = v.kind === 'loan';
  useEffect(() => {
    if (!loan || !v.tenure_months || !v.first_emi_date || !(v.sanctioned_amount || v.amount)) { setPreview(null); return; }
    const t = setTimeout(() => post('funding/preview-schedule', v).then(setPreview).catch(() => setPreview(null)), 300);
    return () => clearTimeout(t);
  }, [loan, v.tenure_months, v.first_emi_date, v.sanctioned_amount, v.amount, v.interest_rate, v.emi_amount, v.emi_frequency, v.due_day, v.due_rule]);
  const save = async () => {
    const r: any = await run(() => (editId ? post(`funding/${editId}/edit`, v) : post('funding', v)), editId ? 'Saved — books corrected' : 'Funding recorded and posted to the ledger');
    if (r) { reloadLookups(); if (onDone) onDone(r); else { onClose(); nav(`/funding/${r.id}`); } }
  };
  const partyLabel = loan ? 'Loan provider / bank / person' : v.kind === 'borrowing' ? 'Lender name' : v.kind === 'investment' ? 'Investor' : 'Provided by';
  return (
    <Drawer title={editId ? `Edit ${init?.code || 'funding'}` : 'Record funding'} onClose={onClose} wide foot={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={busy} onClick={save}>{editId ? 'Save changes' : 'Save & post'}</button></>}>
      {editId && <div className="warn-box" style={{ marginBottom: 12 }}>Saving reverses the old entry and posts the corrected one with the same number. Repayments already made are re-applied to the new terms automatically.</div>}
      <div className="form">
        <Field label="Funding type" req full><div className="row">{KINDS.map(([k, l]) => <button key={k} type="button" className={`btn sm ${v.kind === k ? 'primary' : ''}`} onClick={() => setV({ ...v, kind: k })}>{l}</button>)}</div></Field>
        <Field label={partyLabel} req={['loan', 'borrowing'].includes(v.kind)}>
          <PartyPicker value={v.party_id} onChange={(id) => setV({ ...v, party_id: id, party_name: undefined })} category={['lender', 'wallet_holder', 'other']} allowCreate placeholder="Search or add…" />
        </Field>
        <Field label="Receiving account" req><AccountPicker value={v.receiving_account_id} onChange={s('receiving_account_id')} /></Field>
        {loan && <Field label="Loan taken by"><input value={v.taken_by || ''} onChange={s('taken_by')} /></Field>}
        {loan && <Field label="Loan type"><Select value={v.loan_type} onChange={s('loan_type')} options={[['business', 'Business loan'], ['mudra', 'MUDRA'], ['personal', 'Personal loan'], ['od', 'Overdraft / CC'], ['other', 'Other']]} /></Field>}
        {loan && <Field label="Sanctioned amount" req><input type="number" value={v.sanctioned_amount || ''} onChange={s('sanctioned_amount')} /></Field>}
        <Field label={loan ? 'Amount that reached the account' : 'Amount'} req hint={loan && v.sanctioned_amount && v.amount && Number(v.sanctioned_amount) > Number(v.amount) ? `Kept back by the lender: ${inr(Number(v.sanctioned_amount) - Number(v.amount))}` : undefined}>
          <input type="number" value={v.amount || ''} onChange={s('amount')} />
        </Field>
        {loan && Number(v.sanctioned_amount) > Number(v.amount || 0) && Number(v.amount) > 0 && (
          <>
            <Field label="What was the kept-back amount?"><Select value={v.deduction_reason || 'charges'} onChange={s('deduction_reason')} allowEmpty={false} options={[['charges', 'Processing / other charges (expense)'], ['previous_loan', 'Used to close an earlier business loan (DD)']]} /></Field>
            <Field label="Note"><input value={v.deduction_note || ''} onChange={s('deduction_note')} placeholder="e.g. Paid by DD to close the old loan" /></Field>
          </>
        )}
        <Field label="Received date" req><input type="date" value={v.received_date} onChange={s('received_date')} /></Field>
        <Field label="Purpose"><input value={v.purpose || ''} onChange={s('purpose')} /></Field>
        {loan && (
          <div className="fieldset">
            <div className="legend">Repayment terms</div>
            <div className="form three">
              <Field label="Tenure (months)" req><input type="number" value={v.tenure_months || ''} onChange={s('tenure_months')} /></Field>
              <Field label="Interest rate (% p.a.)"><input type="number" value={v.interest_rate || ''} onChange={s('interest_rate')} /></Field>
              <Field label="Fixed / floating"><Select value={v.rate_type} onChange={s('rate_type')} options={[['fixed', 'Fixed'], ['floating', 'Floating']]} allowEmpty={false} /></Field>
              <Field label="EMI frequency"><Select value={v.emi_frequency} onChange={s('emi_frequency')} options={[['monthly', 'Monthly'], ['quarterly', 'Quarterly'], ['half_yearly', 'Half-yearly'], ['yearly', 'Yearly']]} allowEmpty={false} /></Field>
              <Field label="First EMI date" req><input type="date" value={v.first_emi_date || ''} onChange={s('first_emi_date')} /></Field>
              <Field label="EMI amount" hint="Leave blank to calculate"><input type="number" value={v.emi_amount || ''} onChange={s('emi_amount')} /></Field>
              <Field label="EMI due day of month" hint="e.g. 30"><input type="number" min={1} max={31} value={v.due_day || ''} onChange={s('due_day')} /></Field>
              <Field label="If the day doesn’t exist (Feb)"><Select value={v.due_rule} onChange={s('due_rule')} options={[['last_day', 'Last day of month'], ['next_day', 'First day of next month']]} allowEmpty={false} /></Field>
              <Field label="Other charges"><input type="number" value={v.other_charges || ''} onChange={s('other_charges')} /></Field>
            </div>
            {preview && (
              <div className="mt">
                <div className="row" style={{ gap: 18 }}><span>EMI <b>{inr(preview.emi)}</b></span><span>Installments <b>{preview.rows.length}</b></span><span>Total repayment <b>{inr(preview.rows.reduce((s: number, x: any) => s + x.emi, 0))}</b></span><span>Interest <b>{inr(preview.rows.reduce((s: number, x: any) => s + x.interest, 0))}</b></span></div>
                <div className="small muted mt">Dates: {preview.rows.slice(0, 6).map((x: any) => fdate(x.due_date)).join(' · ')}{preview.rows.length > 6 ? ' …' : ''}</div>
              </div>
            )}
          </div>
        )}
        {['savings', 'other'].includes(v.kind) && (
          <Field label="Return required?" full><YesNo value={!!v.return_required} onChange={(x) => setV({ ...v, return_required: x })} /></Field>
        )}
        {(v.kind === 'borrowing' || v.return_required) && (
          <div className="cond">
            <Field label="Expected return date"><input type="date" value={v.expected_return_date || ''} onChange={s('expected_return_date')} /></Field>
            <Field label="Interest applicable?"><YesNo value={!!v.interest_applicable} onChange={(x) => setV({ ...v, interest_applicable: x })} /></Field>
            {v.interest_applicable && <Field label="Interest rate (% p.a.)"><input type="number" value={v.interest_rate || ''} onChange={s('interest_rate')} /></Field>}
            {v.interest_applicable && <Field label="Interest method"><Select value={v.interest_method} onChange={s('interest_method')} options={[['simple', 'Simple'], ['compound', 'Compound'], ['flat', 'Flat amount']]} /></Field>}
            {v.kind === 'borrowing' && <Field label="Partial repayment allowed?"><YesNo value={v.partial_allowed !== false} onChange={(x) => setV({ ...v, partial_allowed: x })} /></Field>}
          </div>
        )}
        <Field label="Agreement / documents" full><FileField value={v.documents?.[0]} onChange={(id) => setV({ ...v, documents: id ? [id] : [] })} module="funding" /></Field>
        <Field label="Notes" full><textarea value={v.notes || ''} onChange={s('notes')} /></Field>
      </div>
      <div className="info-box mt">Posting: money is added to the receiving account and recorded as {loan ? 'a loan liability' : v.kind === 'borrowing' || v.return_required ? 'money we must return' : v.kind === 'grant' ? 'grant income' : 'capital'} — it never counts as sales revenue.</div>
    </Drawer>
  );
}

function fundingInit(f: any) {
  const d = f.details || {};
  return {
    code: f.code, kind: f.kind, party_id: f.party_id, title: f.title, taken_by: f.taken_by, amount: f.kind === 'loan' ? d.disbursed_amount ?? f.amount : f.amount, received_date: f.received_date,
    receiving_account_id: f.receiving_account_id, purpose: f.purpose, return_required: f.return_required, expected_return_date: f.expected_return_date, interest_applicable: f.interest_applicable,
    interest_rate: f.interest_rate, interest_method: f.interest_method, documents: f.documents, notes: f.notes, loan_type: d.loan_type, sanctioned_amount: d.sanctioned_amount,
    tenure_months: d.tenure_months, rate_type: d.rate_type || 'fixed', emi_amount: d.emi_amount, emi_frequency: d.emi_frequency || 'monthly', first_emi_date: d.first_emi_date,
    other_charges: d.other_charges, due_day: d.due_day, due_rule: d.due_rule || 'last_day', deduction_reason: d.deduction_reason, deduction_note: d.deduction_note, partial_allowed: d.partial_allowed,
  };
}

export function FundingDetail({ id }: { id: number }) {
  const { can, nav, me } = useApp();
  const { data: f, reload, error } = useApi<any>(`funding/${id}`, [id]);
  const [pay, setPay] = useState<any>(null);
  const [edit, setEdit] = useState(false);
  const del = useSuperDelete();
  const { run, busy } = useAction();
  const ask = useAsk();
  if (error) return <ErrorBox error={error} />;
  if (!f) return <Loading />;
  const loan = f.kind === 'loan';
  const repayable = f.liability_account_id && f.status === 'active';
  const isSuper = !!me?.user?.is_super_admin;
  return (
    <div>
      <PageHead title={`${f.code} · ${title(f.kind)}`} crumbs={[['Funding', '/funding'], [f.code]]} sub={`${f.party_name || ''} · received ${fdate(f.received_date)} into ${f.account_name}`}>
        <Badge s={f.status} />
        {repayable && can('funding', 'edit') && <>
          <button className="btn primary" onClick={() => setPay({ kind: loan ? 'emi' : 'repayment', amount: loan ? f.next_emi?.pending : f.outstanding_principal })}>{loan ? 'Pay EMI' : 'Record repayment'}</button>
          {loan && <button className="btn" onClick={() => setPay({ kind: 'advance' })}>Advance payment</button>}
          {loan && <button className="btn" onClick={() => setPay({ kind: 'foreclosure', amount: f.outstanding_principal })}>Foreclose</button>}
        </>}
        {f.status === 'active' && can('funding', 'cancel') && !f.repayments.some((r: any) => r.status === 'completed') && (
          <button className="btn danger" onClick={async () => { const reason = await ask({ title: 'Cancel funding record', label: 'Reason', required: true, danger: true }); if (reason && (await run(() => post(`funding/${id}/cancel`, { reason }), 'Cancelled and reversed'))) reload(); }}>Cancel</button>
        )}
        <SuperActions onEdit={() => setEdit(true)} onDelete={async () => { if (await del(`funding/${id}`, f.code, 'The money received and every repayment are reversed in the books, and this record disappears.')) nav('/funding'); }} />
      </PageHead>
      <div className="grid g4">
        <Stat label={loan ? 'Sanctioned' : 'Amount'} value={inr0(loan ? f.details.sanctioned_amount : f.amount)} sub={loan ? `Disbursed ${inr0(f.details.disbursed_amount)}` : undefined} />
        <Stat label="Outstanding principal" value={inr0(f.outstanding_principal)} tone={f.outstanding_principal > 0 ? 'neg' : 'pos'} />
        {loan ? <Stat label="EMI" value={inr0(f.details.emi_amount)} sub={`${title(f.details.emi_frequency)} · ${f.interest_rate || 0}% ${f.details.rate_type}`} /> : <Stat label="Return by" value={fdate(f.expected_return_date)} />}
        <Stat label={loan ? 'Next EMI' : 'Interest'} value={loan ? (f.next_emi ? fdate(f.next_emi.due_date) : 'Closed') : f.interest_applicable ? `${f.interest_rate}%` : 'None'} sub={loan && f.next_emi ? `Pending ${inr(f.next_emi.pending)}` : undefined} tone={f.next_emi?.display_status?.startsWith('overdue') ? 'neg' : ''} />
      </div>
      <div className="grid g3 mt">
        <div className="card card-pad span2">
          <h3>{loan ? 'EMI schedule' : 'Details'}</h3>
          {loan ? (
            <Table search={false} pageSize={60} rows={f.schedule} cols={[
              { k: 'installment_no', label: '#' }, { k: 'due_date', label: 'Due', render: (r) => fdate(r.due_date) },
              { k: 'emi', label: 'EMI', money: true, sum: true }, { k: 'principal', label: 'Principal', money: true, sum: true }, { k: 'interest', label: 'Interest', money: true, sum: true },
              { k: 'paid_amount', label: 'Paid', money: true, sum: true }, { k: 'pending', label: 'Pending', money: true, sum: true },
              { k: 'display_status', label: 'Status', render: (r) => <Badge s={r.display_status} /> },
            ]} />
          ) : (
            <KV items={[['Purpose', f.purpose], ['Source', f.details?.source], ['Return required', f.return_required ? 'Yes' : 'No'], ['Expected return', fdate(f.expected_return_date)], ['Interest', f.interest_applicable ? `${f.interest_rate}% (${title(f.interest_method)})` : 'No'], ['Partial repayment', f.details?.partial_allowed === false ? 'Not allowed' : 'Allowed']]} />
          )}
        </div>
        <div className="card card-pad">
          <h3>Record</h3>
          <KV items={[['Provider', f.party_name], ['Phone', f.party_phone], ['Taken by', f.taken_by], ['Loan type', f.details?.loan_type && title(f.details.loan_type)], ['Tenure', loan && `${f.details.tenure_months} months`], ['Last EMI', loan && fdate(f.details.last_emi_date)], ['Total repayment', loan && inr(f.details.total_repayment)], ['Interest outstanding', loan && inr(f.outstanding_interest)], ['Ledger txn', f.txn_no], ['Notes', f.notes]]} />
        </div>
      </div>
      <div className="card mt">
        <div className="card-head"><h3>Repayments</h3></div>
        <Table search={false} rows={f.repayments} cols={[
          { k: 'code', label: 'ID', render: (r) => <span className="mono">{r.code}</span> }, { k: 'pay_date', label: 'Date', render: (r) => fdate(r.pay_date) }, { k: 'kind', label: 'Type', render: (r) => title(r.kind) },
          { k: 'amount', label: 'Amount', money: true, sum: true }, { k: 'principal', label: 'Principal', money: true, sum: true }, { k: 'interest', label: 'Interest', money: true, sum: true },
          { k: 'account_name', label: 'Paid from' }, { k: 'txn_no', label: 'Txn', render: (r) => <span className="mono">{r.txn_no}</span> }, { k: 'status', label: 'Status', render: (r) => <Badge s={r.status} /> },
          { k: 'x', label: '', render: (r) => <div className="row">
            {r.status === 'completed' && can('funding', 'cancel') && !isSuper && <button className="btn sm ghost" disabled={busy} onClick={async () => { const reason = await ask({ title: 'Reverse repayment', label: 'Reason', required: true, danger: true }); if (reason && (await run(() => post(`funding/repayments/${r.id}/reverse`, { reason }), 'Reversed'))) reload(); }}>Reverse</button>}
            {r.status === 'completed' && <SuperActions small onEdit={() => setPay({ editId: r.id, kind: r.kind, pay_date: r.pay_date, amount: r2(Number(r.principal) + Number(r.interest)), interest: r.interest, charges: r.charges, paid_from_account_id: r.paid_from_account_id || undefined, paid_personally_by: r.paid_personally_by || undefined, mode: r.mode, reference: r.reference, notes: r.notes })}
              onDelete={async () => { if (await del(`funding/repayments/${r.id}`, r.code, 'This repayment is reversed and the EMI shows as unpaid again.')) reload(); }} />}
          </div> },
        ]} empty={<div className="empty">No repayments yet</div>} />
      </div>
      {pay && <RepayDrawer f={f} init={pay} onClose={() => setPay(null)} onDone={() => { setPay(null); reload(); }} />}
      {edit && <FundingForm init={fundingInit(f)} editId={f.id} onClose={() => setEdit(false)} onDone={(r: any) => { setEdit(false); if (r.id !== f.id) nav(`/funding/${r.id}`); else reload(); }} />}
    </div>
  );
}

function RepayDrawer({ f, init, onClose, onDone }: any) {
  const { run, busy } = useAction();
  const { editId, ...rest } = init || {};
  const [v, setV] = useState<any>({ pay_date: today(), ...rest });
  const s = (k: string) => (e: any) => setV({ ...v, [k]: e?.target ? e.target.value : e });
  const fore = v.kind === 'foreclosure';
  return (
    <Drawer title={fore ? 'Foreclose loan' : v.kind === 'advance' ? 'Advance EMI payment' : f.kind === 'loan' ? 'Pay EMI' : 'Record repayment'} onClose={onClose}
      foot={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={busy} onClick={async () => (await run(() => (editId ? post(`funding/repayments/${editId}/edit`, v) : post(`funding/${f.id}/repay`, v)), editId ? 'Repayment corrected' : 'Payment recorded')) && onDone()}>Save</button></>}>
      <div className="form">
        {!fore && <Field label="Amount" req hint={f.kind === 'loan' ? 'Applied to interest first, then principal, oldest installment first. Partial payments are allowed.' : undefined}><input type="number" value={v.amount || ''} onChange={s('amount')} /></Field>}
        {fore && <Field label="Outstanding principal"><input readOnly value={inr(f.outstanding_principal)} /></Field>}
        {(fore || f.kind !== 'loan') && <Field label={fore ? 'Interest for the broken period' : 'Of which interest'}><input type="number" value={v.interest || ''} onChange={s('interest')} /></Field>}
        <Field label="Charges / penalty"><input type="number" value={v.charges || ''} onChange={s('charges')} /></Field>
        <Field label="Who paid?" full><Seg opts={[['account', 'From a LUÉRIST account'], ['personal', 'Someone paid from their own money']]} on={v.paid_personally_by !== undefined ? 'personal' : 'account'} set={(x) => setV(x === 'personal' ? { ...v, paid_personally_by: v.paid_personally_by || '', paid_from_account_id: undefined } : { ...v, paid_personally_by: undefined })} /></Field>
        {v.paid_personally_by === undefined
          ? <Field label="Paid from" req><AccountPicker value={v.paid_from_account_id} onChange={s('paid_from_account_id')} /></Field>
          : <Field label="Paid by" req hint="LUÉRIST will owe this amount back to them (Reimbursements)"><PartyPicker value={v.paid_personally_by} onChange={(x) => setV({ ...v, paid_personally_by: x })} placeholder="Search person…" /></Field>}
        <Field label="Payment date" req><input type="date" value={v.pay_date} onChange={s('pay_date')} /></Field>
        <Field label="Mode"><Select value={v.mode} onChange={s('mode')} options={[['NEFT', 'NEFT'], ['IMPS', 'IMPS'], ['UPI', 'UPI'], ['Auto-debit', 'Auto-debit'], ['Cash', 'Cash'], ['Cheque', 'Cheque']]} /></Field>
        <Field label="Reference / UTR"><input value={v.reference || ''} onChange={s('reference')} /></Field>
        <Field label="Notes" full><textarea value={v.notes || ''} onChange={s('notes')} /></Field>
      </div>
    </Drawer>
  );
}

// ───────────────────────── Trading ─────────────────────────
export function Trading() {
  const { can, reloadLookups } = useApp();
  const del = useSuperDelete();
  const [acc, setAcc] = useState('');
  const [month, setMonth] = useState(today().slice(0, 7));
  const { data, reload } = useApi<any>(`trading${qs({ account_id: acc, month })}`, [acc, month]);
  const [entry, setEntry] = useState<any>(null);
  const [newAcc, setNewAcc] = useState<any>(null);
  const { run, busy } = useAction();
  const ask = useAsk();
  const days = useMemo(() => {
    const [y, m] = month.split('-').map(Number);
    const first = new Date(Date.UTC(y, m - 1, 1)).getUTCDay();
    const n = new Date(Date.UTC(y, m, 0)).getUTCDate();
    const map: Record<string, any> = {};
    for (const d of data?.daily || []) map[d.date] = d;
    return { blanks: (first + 6) % 7, cells: Array.from({ length: n }, (_, i) => ({ d: i + 1, key: `${month}-${String(i + 1).padStart(2, '0')}` })), map };
  }, [data, month]);
  const monthTotal = (data?.daily || []).reduce((s: number, d: any) => s + Number(d.net), 0);
  const shift = (k: number) => { const d = new Date(month + '-01'); d.setMonth(d.getMonth() + k); setMonth(d.toISOString().slice(0, 7)); };
  return (
    <div>
      <PageHead title="Trading" sub="Capital moved into trading is an internal transfer. Only recorded results count as profit or loss.">
        {can('accounts', 'create') && <button className="btn" onClick={() => setNewAcc({ subtype: 'trading' })}>+ Trading account</button>}
        {can('trading', 'create') && <button className="btn primary" onClick={() => setEntry({ entry_date: today(), account_id: acc || data?.accounts?.[0]?.id })}>+ Record day result</button>}
      </PageHead>
      <div className="grid g4">
        {(data?.accounts || []).map((a: any) => (
          <div key={a.id} className={`card stat click`} onClick={() => setAcc(acc == a.id ? '' : String(a.id))} style={acc == a.id ? { borderColor: 'var(--brand)' } : undefined}>
            <div className="lbl"><span>{a.name}</span><span>{a.platform}</span></div>
            <div className="val">{inr0(a.balance)}</div>
            <div className="sub">Capital in {compact(Number(a.initial_capital) + Number(a.capital_added))} · out {compact(a.capital_withdrawn)}</div>
            <div className="sub">Realized <b className={a.realized_pl >= 0 ? 'pos' : 'neg'}>{inr0(a.realized_pl)}</b> · charges {inr0(a.charges)} · unrealized {inr0(a.unrealized_pl)}</div>
          </div>
        ))}
        {data && !data.accounts.length && <div className="card card-pad span2 muted">Create a trading account, then move capital into it from Accounts & Transfers.</div>}
      </div>
      <div className="grid g3 mt">
        <div className="card card-pad span2">
          <div className="row between" style={{ marginBottom: 10 }}>
            <h3 style={{ margin: 0 }}>{new Date(month + '-01').toLocaleDateString('en-IN', { month: 'long', year: 'numeric' })} · <span className={monthTotal >= 0 ? 'pos' : 'neg'}>{inr0(monthTotal)}</span></h3>
            <div className="row"><button className="btn sm" onClick={() => shift(-1)}>‹</button><button className="btn sm" onClick={() => setMonth(today().slice(0, 7))}>Today</button><button className="btn sm" onClick={() => shift(1)}>›</button></div>
          </div>
          <div className="cal">
            {['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map((d) => <div key={d} className="dow">{d}</div>)}
            {Array.from({ length: days.blanks }).map((_, i) => <div key={'b' + i} className="day blank" />)}
            {days.cells.map((c) => {
              const x = days.map[c.key];
              return (
                <div key={c.key} className={`day ${x ? (Number(x.net) >= 0 ? 'p' : 'l') : ''}`} onClick={() => can('trading', 'create') && !x && setEntry({ entry_date: c.key, account_id: acc || data?.accounts?.[0]?.id })} style={{ cursor: x ? 'default' : 'pointer' }}>
                  <div className="d">{c.d}</div>
                  {x && <div style={{ fontWeight: 700 }} className={Number(x.net) >= 0 ? 'pos' : 'neg'}>{inr0(x.net)}</div>}
                </div>
              );
            })}
          </div>
        </div>
        <div className="card card-pad">
          <h3>Monthly result</h3>
          {data?.monthly?.length ? <BarChart height={260} width={380} data={data.monthly.map((m: any) => ({ label: m.month.slice(5), net: m.net }))} series={[{ k: 'net', label: 'Net P/L', color: '#5a1325' }]} /> : <div className="muted small">No results yet</div>}
        </div>
      </div>
      <div className="card mt">
        <Table rows={data?.entries} bulk={{ kind: 'trading', name: 'trading-entries' }} cols={[
          { k: 'entry_date', label: 'Date', render: (r) => fdate(r.entry_date) }, { k: 'account_name', label: 'Account' },
          { k: 'realized_pl', label: 'Realized P/L', money: true, sum: true }, { k: 'charges', label: 'Charges', money: true, sum: true },
          { k: 'net', label: 'Net', money: true, render: (r) => <b className={r.realized_pl - r.charges >= 0 ? 'pos' : 'neg'}>{inr(r.realized_pl - r.charges)}</b> },
          { k: 'unrealized_pl', label: 'Unrealized (memo)', money: true }, { k: 'notes', label: 'Notes' }, { k: 'status', label: 'Status', render: (r) => <Badge s={r.status} /> },
          { k: 'x', label: '', render: (r) => <div className="row">
            {r.status === 'posted' && <SuperActions small onEdit={() => setEntry({ id: r.id, account_id: r.account_id, entry_date: r.entry_date, realized_pl: r.realized_pl, charges: r.charges, unrealized_pl: r.unrealized_pl, notes: r.notes })} onDelete={async () => { if (await del(`trading/entries/${r.id}`, `result of ${fdate(r.entry_date)}`)) reload(); }} />}
            {r.status === 'posted' && can('trading', 'cancel') && <button className="btn sm ghost" disabled={busy} onClick={async () => { const reason = await ask({ title: 'Reverse trading entry', label: 'Reason', required: true }); if (reason && (await run(() => post(`trading/entries/${r.id}/reverse`, { reason }), 'Reversed'))) reload(); }}>Reverse</button>}
          </div> },
        ]} />
      </div>
      {entry && (
        <Drawer title={entry.id ? 'Edit trading result' : 'Record trading result'} onClose={() => setEntry(null)} foot={<><button className="btn" onClick={() => setEntry(null)}>Cancel</button><button className="btn primary" disabled={busy} onClick={async () => { if (await run(() => (entry.id ? post(`trading/entries/${entry.id}/edit`, entry) : post('trading/entries', entry)), entry.id ? 'Result corrected' : 'Result recorded')) { setEntry(null); reload(); } }}>Save</button></>}>
          <div className="form">
            <Field label="Trading account" req><AccountPicker value={entry.account_id} onChange={(x) => setEntry({ ...entry, account_id: x })} subtypes={['trading']} /></Field>
            <Field label="Date" req><input type="date" value={entry.entry_date} onChange={(e) => setEntry({ ...entry, entry_date: e.target.value })} /></Field>
            <Field label="Realized profit / loss" req hint="Use a minus sign for a loss, e.g. -2500"><input type="number" value={entry.realized_pl ?? ''} onChange={(e) => setEntry({ ...entry, realized_pl: e.target.value })} /></Field>
            <Field label="Trading charges (brokerage, taxes)"><input type="number" value={entry.charges ?? ''} onChange={(e) => setEntry({ ...entry, charges: e.target.value })} /></Field>
            <Field label="Unrealized P/L (memo only)" hint="Shown for reference — not booked as profit"><input type="number" value={entry.unrealized_pl ?? ''} onChange={(e) => setEntry({ ...entry, unrealized_pl: e.target.value })} /></Field>
            <Field label="Notes" full><textarea value={entry.notes || ''} onChange={(e) => setEntry({ ...entry, notes: e.target.value })} /></Field>
          </div>
        </Drawer>
      )}
      {newAcc && <AccountForm init={newAcc} onClose={() => setNewAcc(null)} onDone={() => { setNewAcc(null); reload(); reloadLookups(); }} />}
    </div>
  );
}

// ───────────────────────── Accounts & transfers ─────────────────────────
function AccountForm({ init, onClose, onDone }: any) {
  const { run, busy } = useAction();
  const [v, setV] = useState<any>({ subtype: 'bank', opening_date: today(), ...init });
  const s = (k: string) => (e: any) => setV({ ...v, [k]: e?.target ? e.target.value : e });
  return (
    <Drawer title={v.id ? `Edit ${v.name}` : 'New money account'} onClose={onClose} foot={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={busy} onClick={async () => (await run(() => (v.id ? patch(`accounts/${v.id}`, { name: v.name, description: v.description, active: v.active, meta: { platform: v.platform || v.meta?.platform || null, bank: v.bank || v.meta?.bank || null } }) : post('accounts', v)), v.id ? 'Saved' : 'Account created')) && onDone()}>{v.id ? 'Save' : 'Create'}</button></>}>
      {v.id ? (
        <div className="form">
          <Field label="Account name" req><input value={v.name || ''} onChange={s('name')} /></Field>
          <Field label="Description"><input value={v.description || ''} onChange={s('description')} /></Field>
          <Field label="Active?"><YesNo value={v.active !== false} onChange={(x) => setV({ ...v, active: x })} /></Field>
          <div className="info-box small full">To change the opening balance, delete the opening entry from the account statement or post an adjustment transfer.</div>
        </div>
      ) : (
      <div className="form">
        <Field label="Account type" req><Select value={v.subtype} onChange={s('subtype')} allowEmpty={false} options={[['bank', 'Business bank account'], ['cash', 'Cash'], ['savings_wallet', 'Savings wallet'], ['trading', 'Trading account'], ['gateway', 'Payment gateway / UPI'], ['other_money', 'Other authorized account']]} /></Field>
        <Field label="Account name" req><input value={v.name || ''} onChange={s('name')} placeholder="e.g. HDFC Current A/c" /></Field>
        {v.subtype === 'bank' && <Field label="Bank"><input value={v.bank || ''} onChange={s('bank')} /></Field>}
        {v.subtype === 'bank' && <Field label="Last 4 digits"><input maxLength={4} value={v.last4 || ''} onChange={s('last4')} /></Field>}
        {v.subtype === 'trading' && <Field label="Platform"><input value={v.platform || ''} onChange={s('platform')} placeholder="Zerodha, Exness…" /></Field>}
        <Field label="Opening balance" hint="Money already in this account before using the ERP"><input type="number" value={v.opening_balance || ''} onChange={s('opening_balance')} /></Field>
        <Field label="As of date"><input type="date" value={v.opening_date} onChange={s('opening_date')} /></Field>
      </div>
      )}
    </Drawer>
  );
}

export function TransferForm({ init = {}, onClose, onDone, editId }: any) {
  const { can } = useApp();
  const { run, busy } = useAction();
  const [v, setV] = useState<any>({ transfer_date: today(), ...init });
  const s = (k: string) => (e: any) => setV({ ...v, [k]: e?.target ? e.target.value : e });
  const save = async (extra: any) => (await run(() => (editId ? post(`transfers/${editId}/edit`, v) : post('transfers', { ...v, ...extra })), editId ? 'Transfer corrected' : extra.save_as_draft ? 'Draft saved' : 'Transfer submitted')) && onDone();
  return (
    <Drawer title={editId ? `Edit ${init.code}` : 'Internal fund transfer'} onClose={onClose}
      foot={editId ? <><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={busy} onClick={() => save({})}>Save changes</button></> : <>
        <button className="btn" onClick={onClose}>Cancel</button>
        <button className="btn" disabled={busy} onClick={() => save({ save_as_draft: true })}>Save draft</button>
        {can('transfers', 'approve') && <button className="btn" disabled={busy} onClick={() => save({ approve_now: true })}>Submit & approve</button>}
        <button className="btn primary" disabled={busy} onClick={() => save({})}>Submit</button>
      </>}>
      <div className="form">
        <Field label="From (source)" req><AccountPicker value={v.from_account_id} onChange={s('from_account_id')} exclude={v.to_account_id} /></Field>
        <Field label="To (destination)" req><AccountPicker value={v.to_account_id} onChange={s('to_account_id')} exclude={v.from_account_id} /></Field>
        <Field label="Amount" req><input type="number" value={v.amount || ''} onChange={s('amount')} /></Field>
        <Field label="Transfer charges"><input type="number" value={v.charges || ''} onChange={s('charges')} /></Field>
        <Field label="Date" req><input type="date" value={v.transfer_date} onChange={s('transfer_date')} /></Field>
        <Field label="Mode"><Select value={v.mode} onChange={s('mode')} options={[['NEFT', 'NEFT'], ['IMPS', 'IMPS'], ['UPI', 'UPI'], ['RTGS', 'RTGS'], ['Cash', 'Cash'], ['Internal', 'Internal']]} /></Field>
        <Field label="Purpose" full><input value={v.purpose || ''} onChange={s('purpose')} /></Field>
        <Field label="Transaction reference"><input value={v.reference || ''} onChange={s('reference')} /></Field>
        <Field label="Proof"><FileField value={v.proof_file_id} onChange={(id) => setV({ ...v, proof_file_id: id })} module="transfers" /></Field>
      </div>
      <div className="info-box mt">An internal transfer moves money between LUÉRIST accounts. It is never income or expense and is never counted twice.</div>
    </Drawer>
  );
}

export function Accounts({ tab: initial }: { tab: string }) {
  const { can, nav, query, reloadLookups } = useApp();
  const [tab, setTab] = useState(initial);
  const { data: accs, reload } = useApi<any[]>('accounts?all=1');
  const { data: trs, reload: reloadT } = useApi<any[]>(can('transfers') ? 'transfers' : null);
  const [newAcc, setNewAcc] = useState(false);
  const [tr, setTr] = useState(query.get('transfer') === '1');
  const [stmt, setStmt] = useState<any>(null);
  const [editAcc, setEditAcc] = useState<any>(null);
  const [editTr, setEditTr] = useState<any>(null);
  const del = useSuperDelete();
  const { run } = useAction();
  const ask = useAsk();
  const total = (accs || []).filter((a) => a.active).reduce((s, a) => s + Number(a.balance), 0);
  const act = async (t: any, action: string) => {
    const reason = await ask({ title: `${title(action)} ${t.code}`, label: 'Reason', required: action !== 'submit', danger: action !== 'submit' });
    if (reason === null) return;
    if (await run(() => post(`transfers/${t.id}/${action}`, { reason }), 'Updated')) reloadT();
  };
  return (
    <div>
      <PageHead title="Accounts & Transfers" sub={`Total across accounts: ${inr(total)}`}>
        {can('accounts', 'create') && <button className="btn" onClick={() => setNewAcc(true)}>+ Account</button>}
        {can('transfers', 'create') && <button className="btn primary" onClick={() => setTr(true)}>+ Transfer funds</button>}
      </PageHead>
      <Tabs tabs={[['accounts', 'Accounts'], ['transfers', 'Transfers']]} on={tab} set={(t) => { setTab(t); nav(t === 'transfers' ? '/transfers' : '/accounts'); }} />
      {tab === 'accounts' && (
        <div className="card">
          <Table rows={accs} bulk={{ kind: 'accounts', name: 'money-accounts' }} onRow={(r) => setStmt(r)} cols={[
            { k: 'code', label: 'Code', render: (r) => <span className="mono">{r.code}</span> },
            { k: 'name', label: 'Account', render: (r) => <div><b>{r.name}</b>{r.party_name && <div className="small muted">Held by {r.party_name}</div>}</div> },
            { k: 'subtype', label: 'Type', render: (r) => title(r.subtype) },
            { k: 'balance', label: 'Balance', money: true, sum: true, render: (r) => <b className={r.balance < 0 ? 'neg' : ''}>{inr(r.balance)}</b> },
            { k: 'active', label: 'Status', render: (r) => <Badge s={r.active ? 'active' : 'inactive'} /> },
            { k: 'x', label: '', render: (r) => <div className="row" style={{ gap: 4 }}>
              {can('accounts', 'edit') && !r.party_id && <button className="btn sm" onClick={(e) => { e.stopPropagation(); setEditAcc({ ...r, platform: r.meta?.platform, bank: r.meta?.bank }); }}>✎ Edit</button>}
              {!r.party_id && <SuperActions small onDelete={async () => { if (await del(`accounts/${r.id}`, r.name, 'Only an account with zero balance can be deleted. Accounts with history are hidden (kept for the books).')) { reload(); reloadLookups(); } }} />}
            </div> },
          ]} />
        </div>
      )}
      {tab === 'transfers' && (
        <div className="card">
          <Table rows={trs} bulk={{ kind: 'transfers', name: 'transfers' }} exportSet="transfers" cols={[
            { k: 'code', label: 'Transfer', render: (r) => <div><span className="mono">{r.code}</span><div className="small muted">{fdate(r.transfer_date)} {r.transfer_time}</div></div> },
            { k: 'from_name', label: 'From → To', render: (r) => <div>{r.from_name} → <b>{r.to_name}</b><div className="small muted">{r.purpose}</div></div> },
            { k: 'amount', label: 'Amount', money: true, sum: true }, { k: 'charges', label: 'Charges', money: true },
            { k: 'reference', label: 'Ref' }, { k: 'txn_no', label: 'Txn', render: (r) => <span className="mono">{r.txn_no || '—'}</span> },
            { k: 'status', label: 'Status', render: (r) => <Badge s={r.status} /> },
            { k: 'x', label: '', render: (r) => (
              <div className="row" style={{ gap: 4 }}>
                {r.status === 'completed' && <a className="btn sm" href={`/api/pdf/transfer-voucher/${r.id}`} target="_blank" rel="noreferrer">Voucher</a>}
                {r.status === 'draft' && can('transfers', 'submit') && <button className="btn sm" onClick={async () => (await run(() => post(`transfers/${r.id}/submit`), 'Submitted')) && reloadT()}>Submit</button>}
                {['draft', 'pending_approval'].includes(r.status) && can('transfers', 'cancel') && <button className="btn sm ghost" onClick={() => act(r, 'cancel')}>Cancel</button>}
                {r.status === 'completed' && can('transfers', 'cancel') && <button className="btn sm ghost" onClick={() => act(r, 'reverse')}>Reverse</button>}
                <SuperActions small onEdit={() => setEditTr(r)} onDelete={async () => { if (await del(`transfers/${r.id}`, r.code)) { reloadT(); reload(); } }} />
              </div>
            ) },
          ]} />
        </div>
      )}
      {newAcc && <AccountForm onClose={() => setNewAcc(false)} onDone={() => { setNewAcc(false); reload(); reloadLookups(); }} />}
      {tr && <TransferForm onClose={() => { setTr(false); nav('/transfers'); }} onDone={() => { setTr(false); reload(); reloadT(); setTab('transfers'); }} />}
      {stmt && <Statement account={stmt} onClose={() => setStmt(null)} />}
      {editAcc && <AccountForm init={editAcc} onClose={() => setEditAcc(null)} onDone={() => { setEditAcc(null); reload(); reloadLookups(); }} />}
      {editTr && <TransferForm editId={editTr.id} init={{ code: editTr.code, from_account_id: editTr.from_account_id, to_account_id: editTr.to_account_id, amount: editTr.amount, charges: editTr.charges, transfer_date: editTr.transfer_date, mode: editTr.mode, purpose: editTr.purpose, reference: editTr.reference, proof_file_id: editTr.proof_file_id }} onClose={() => setEditTr(null)} onDone={() => { setEditTr(null); reloadT(); reload(); }} />}
    </div>
  );
}

export function Statement({ account, onClose }: { account: any; onClose: () => void }) {
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const { data } = useApi<any>(`accounts/${account.id}/statement${qs({ from, to })}`, [from, to]);
  return (
    <Drawer title={account.name} sub={`${account.code} · ${title(account.subtype || account.type)}`} onClose={onClose} wide>
      <div className="row" style={{ marginBottom: 12 }}>
        <Field label="From"><input type="date" className="input" value={from} onChange={(e) => setFrom(e.target.value)} /></Field>
        <Field label="To"><input type="date" className="input" value={to} onChange={(e) => setTo(e.target.value)} /></Field>
        {data && <div className="row" style={{ gap: 18, marginLeft: 'auto' }}><span>Opening <b>{inr(data.opening)}</b></span><span>Closing <b>{inr(data.closing)}</b></span></div>}
      </div>
      <div className="card">
        <Table rows={data?.lines} bulk={{ name: 'statement', noDelete: true }} pageSize={50} cols={[
          { k: 'entry_date', label: 'Date', render: (r) => fdate(r.entry_date) }, { k: 'txn_no', label: 'Txn', render: (r) => <span className="mono">{r.txn_no}</span> },
          { k: 'narration', label: 'Narration', render: (r) => <div>{r.narration}{r.party_name && <div className="small muted">{r.party_name}</div>}{r.status !== 'posted' && <Badge s={r.status} />}</div> },
          { k: 'debit', label: 'Debit (in)', money: true, sum: true }, { k: 'credit', label: 'Credit (out)', money: true, sum: true }, { k: 'balance', label: 'Balance', money: true },
        ]} />
      </div>
    </Drawer>
  );
}

// ───────────────────────── Wallet holders ─────────────────────────
export function Wallets() {
  const { can, nav, reloadLookups } = useApp();
  const { data, reload } = useApi<any>('wallets');
  const [fund, setFund] = useState<any>(null);
  const [payReq, setPayReq] = useState<any>(null);
  const [adding, setAdding] = useState(false);
  return (
    <div>
      <PageHead title="Wallet Holders" sub="People who hold business money or pay on LUÉRIST’s behalf — balances come straight from the ledger">
        {can('wallets', 'create') && <button className="btn primary" onClick={() => setAdding(true)}>+ Wallet holder</button>}
      </PageHead>
      <div className="card">
        <Table rows={data?.rows} bulk={{ kind: 'contacts', name: 'wallet-holders' }} onRow={(r) => nav(`/contacts/${r.id}`)} cols={[
          { k: 'name', label: 'Wallet holder', render: (r) => <div><b>{r.name}</b><div className="small muted">{r.code} · {r.phone}</div></div> },
          { k: 'received', label: 'Received from LUÉRIST', money: true, sum: true }, { k: 'paid_out', label: 'Payments made', money: true, sum: true },
          { k: 'balance', label: 'Available balance', money: true, sum: true, render: (r) => <b>{inr(r.balance)}</b> },
          { k: 'reimbursable', label: 'We owe them (personal spend)', money: true, sum: true },
          { k: 'payment_limit', label: 'Limit', money: true }, { k: 'open_requests', label: 'Open requests', num: true },
          { k: 'portal_users', label: 'Login', render: (r) => (Number(r.portal_users) ? <Badge s="active">Has login</Badge> : <span className="small muted">No login</span>) },
          { k: 'x', label: '', render: (r) => (
            <div className="row" style={{ gap: 4 }} onClick={(e) => e.stopPropagation()}>
              {can('transfers', 'create') && <button className="btn sm" onClick={() => setFund({ to_account_id: r.wallet_account_id, purpose: `Funds for ${r.name}` })}>Add funds</button>}
              {can('payments', 'create') && <button className="btn sm" onClick={() => setPayReq({ source: 'wallet_holder', assigned_to_party: r.id, entry: 'request' })}>Assign payment</button>}
            </div>
          ) },
        ]} />
      </div>
      {data?.fund_requests?.length > 0 && (
        <div className="card mt">
          <div className="card-head"><h3>Fund requests</h3></div>
          <Table search={false} rows={data.fund_requests} onRow={(r) => nav(`/approvals?open=${r.id}`)} cols={[{ k: 'code', label: 'Request' }, { k: 'party_name', label: 'From' }, { k: 'amount', label: 'Amount', money: true }, { k: 'description', label: 'Purpose' }, { k: 'created_at', label: 'Date', render: (r) => fdt(r.created_at) }, { k: 'status', label: 'Status', render: (r) => <Badge s={r.status} /> }]} />
        </div>
      )}
      {fund && <TransferForm init={fund} onClose={() => setFund(null)} onDone={() => { setFund(null); reload(); }} />}
      {payReq && <PaymentForm init={payReq} onClose={() => setPayReq(null)} onDone={() => { setPayReq(null); reload(); }} />}
      {adding && <QuickParty category="wallet_holder" onClose={() => setAdding(false)} onDone={() => { setAdding(false); reload(); reloadLookups(); }} />}
    </div>
  );
}

function QuickParty({ category, onClose, onDone }: any) {
  const { run, busy } = useAction();
  const [v, setV] = useState<any>({ category, profile: {} });
  return (
    <Drawer title="New wallet holder" onClose={onClose} foot={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={busy} onClick={async () => (await run(() => post('parties', v), 'Wallet holder added')) && onDone()}>Create</button></>}>
      <div className="form">
        <Field label="Full name" req><input value={v.name || ''} onChange={(e) => setV({ ...v, name: e.target.value })} /></Field>
        <Field label="Contact number"><input value={v.phone || ''} onChange={(e) => setV({ ...v, phone: e.target.value })} /></Field>
        <Field label="Email"><input value={v.email || ''} onChange={(e) => setV({ ...v, email: e.target.value })} /></Field>
        <Field label="Authorized payment limit"><input type="number" value={v.profile.payment_limit || ''} onChange={(e) => setV({ ...v, profile: { ...v.profile, payment_limit: e.target.value } })} /></Field>
        <Field label="Opening balance" hint="Business money they already hold"><input type="number" value={v.opening_balance || ''} onChange={(e) => setV({ ...v, opening_balance: e.target.value })} /></Field>
        <Field label="Notes" full><textarea value={v.notes || ''} onChange={(e) => setV({ ...v, notes: e.target.value })} /></Field>
      </div>
    </Drawer>
  );
}

// ───────────────────────── Payments ─────────────────────────
export function PaymentForm({ init = {}, onClose, onDone, editId }: any) {
  const { lookups, can } = useApp();
  const { run, busy } = useAction();
  const [v, setV] = useState<any>({ direction: 'out', pay_date: today(), source: 'account', entry: 'record', against_type: init.against_type || 'advance', ...init });
  const s = (k: string) => (e: any) => setV({ ...v, [k]: e?.target ? e.target.value : e });
  const { data: pos } = useApi<any[]>(v.against_type === 'purchase_order' && !init.against_id ? 'purchase-orders' : null, [v.against_type]);
  const { data: exps } = useApi<any[]>(v.against_type === 'expense' && !init.against_id ? 'expenses?status=approved' : null, [v.against_type]);
  const save = async (extra: any = {}) => (await run(() => (editId ? post(`payments/${editId}/edit`, v) : post('payments', { ...v, ...extra })), editId ? 'Payment corrected' : 'Payment saved')) && onDone();
  return (
    <Drawer title={editId ? `Edit ${init.code}` : v.direction === 'out' ? 'Record / request payment' : 'Record receipt'} onClose={onClose} wide
      foot={editId ? <><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={busy} onClick={() => save()}>Save changes</button></> : <>
        <button className="btn" onClick={onClose}>Cancel</button>
        {can('payments', 'approve') && <button className="btn" disabled={busy} onClick={() => save({ approve_now: true })}>Save & approve</button>}
        <button className="btn primary" disabled={busy} onClick={() => save()}>Save</button>
      </>}>
      <div className="form">
        <Field label="Direction" full><Seg opts={[['out', 'Money out (payment)'], ['in', 'Money in (receipt / refund)']]} on={v.direction} set={(x) => setV({ ...v, direction: x, against_type: x === 'in' ? 'sales_order' : 'advance' })} /></Field>
        <Field label="Against" req>
          <Select value={v.against_type} onChange={(x) => setV({ ...v, against_type: x, against_id: undefined })} allowEmpty={false}
            options={v.direction === 'out' ? [['purchase_order', 'Manufacturer / supplier order'], ['expense', 'Approved expense / bill'], ['reimbursement', 'Reimbursement to a person'], ['advance', 'Advance / on-account to a party']] : [['sales_order', 'Customer sale'], ['purchase_order', 'Refund from manufacturer / supplier']]} />
        </Field>
        {v.against_type === 'purchase_order' && !init.against_id && (
          <Field label="Order" req><Select value={v.against_id} onChange={s('against_id')} options={(pos || []).filter((p) => !['draft', 'pending_approval', 'cancelled', 'rejected'].includes(p.status)).map((p) => [p.id, `${p.code} · ${p.party_name} · pending ${inr0(Number(p.total) - Number(p.paid))}`])} /></Field>
        )}
        {v.against_type === 'expense' && !init.against_id && (
          <Field label="Expense" req><Select value={v.against_id} onChange={s('against_id')} options={(exps || []).filter((e) => e.payment_status !== 'paid').map((e) => [e.id, `${e.code} · ${e.title} · ${inr0(Number(e.total) - Number(e.paid_amount))} due`])} /></Field>
        )}
        {init.against_id && <Field label="Linked record"><input readOnly value={init.against_label || `#${init.against_id}`} /></Field>}
        {['advance', 'reimbursement'].includes(v.against_type) && (
          <Field label={v.against_type === 'reimbursement' ? 'Person to reimburse' : 'Paid to'} req>
            <PartyPicker value={v.party_id} onChange={(x) => setV({ ...v, party_id: x })} category={v.against_type === 'reimbursement' ? ['wallet_holder', 'employee'] : undefined} />
          </Field>
        )}
        <Field label="Amount" req><input type="number" value={v.amount || ''} onChange={s('amount')} /></Field>
        <Field label="Date" req><input type="date" value={v.pay_date} onChange={s('pay_date')} /></Field>
        {v.direction === 'out' && (
          <Field label="Paid how?" full>
            <Seg opts={[['account', 'From a LUÉRIST account'], ['wallet_holder', 'Wallet holder pays'], ['personal', 'Someone paid from personal money']]} on={v.source} set={(x) => setV({ ...v, source: x, entry: x === 'wallet_holder' ? 'request' : v.entry })} />
          </Field>
        )}
        {(v.direction === 'in' || v.source === 'account') && <Field label={v.direction === 'in' ? 'Received into' : 'Paid from'} req><AccountPicker value={v.account_id} onChange={s('account_id')} subtypes={['bank', 'cash', 'savings_wallet', 'gateway', 'other_money', 'trading']} /></Field>}
        {v.direction === 'out' && v.source === 'wallet_holder' && (
          <Field label="Wallet holder" req><Select value={v.assigned_to_party} onChange={s('assigned_to_party')} options={(lookups?.parties || []).filter((p: any) => p.categories.includes('wallet_holder')).map((p: any) => [p.id, p.name])} /></Field>
        )}
        {v.direction === 'out' && v.source === 'personal' && (
          <Field label="Who paid" req hint="A reimbursement payable is created for this person"><PartyPicker value={v.paid_personally_by} onChange={(x) => setV({ ...v, paid_personally_by: x })} category={['wallet_holder', 'employee']} /></Field>
        )}
        {v.direction === 'out' && v.source === 'account' && (
          <Field label="Status"><Seg opts={[['record', 'Already paid'], ['request', 'Request — pay after approval']]} on={v.entry} set={(x) => setV({ ...v, entry: x })} /></Field>
        )}
        <Field label="Mode"><Select value={v.mode} onChange={s('mode')} options={[['UPI', 'UPI'], ['NEFT', 'NEFT'], ['IMPS', 'IMPS'], ['RTGS', 'RTGS'], ['Cash', 'Cash'], ['Cheque', 'Cheque'], ['Card', 'Card']]} /></Field>
        <Field label="UTR / transaction reference"><input value={v.reference || ''} onChange={s('reference')} /></Field>
        <Field label="Purpose" full><input value={v.purpose || ''} onChange={s('purpose')} /></Field>
        <Field label="Payment proof"><FileField value={v.proof_file_id} onChange={(id) => setV({ ...v, proof_file_id: id })} module="payments" /></Field>
        <Field label="Allow overpayment?"><YesNo value={!!v.allow_overpayment} onChange={(x) => setV({ ...v, allow_overpayment: x })} /></Field>
        <Field label="Remarks" full><textarea value={v.notes || ''} onChange={s('notes')} /></Field>
      </div>
    </Drawer>
  );
}

export function PaymentDetail({ id, onClose }: { id: number; onClose: () => void }) {
  const { can } = useApp();
  const { data: p, reload } = useApi<any>(`payments/${id}`, [id]);
  const [edit, setEdit] = useState(false);
  const del = useSuperDelete();
  const { run, busy } = useAction();
  const ask = useAsk();
  const act = async (a: string) => {
    let b: any = {};
    if (['reverse', 'fail', 'cancel'].includes(a)) { const reason = await ask({ title: `${title(a)} payment`, label: 'Reason', required: true, danger: true }); if (!reason) return; b.reason = reason; }
    if (a === 'complete') { const f = await ask({ title: 'Mark as paid', fields: [{ k: 'reference', label: 'UTR / reference' }, { k: 'pay_date', label: 'Paid on', type: 'date' }] }); if (!f) return; b = f; }
    if (await run(() => post(`payments/${id}/${a}`, b), 'Updated')) reload();
  };
  return (
    <Drawer title={p ? `${p.direction === 'out' ? 'Payment' : 'Receipt'} ${p.code}` : 'Payment'} onClose={onClose}
      foot={p && <>
        {p.status === 'completed' && <DocLinks type={p.direction === 'out' ? 'payment-voucher' : 'receipt-voucher'} id={p.id} label="Voucher" />}
        {p.status === 'approved' && !p.assigned_to_party && can('payments', 'edit') && <button className="btn primary" disabled={busy} onClick={() => act('complete')}>Mark as paid</button>}
        {p.status === 'submitted' && can('payments', 'approve') && <button className="btn primary" disabled={busy} onClick={() => act('verify')}>Verify & post</button>}
        {['approved', 'submitted', 'pending_approval'].includes(p.status) && can('payments', 'edit') && <button className="btn" onClick={() => act('fail')}>Mark failed</button>}
        {['draft', 'pending_approval', 'approved', 'failed'].includes(p.status) && can('payments', 'cancel') && <button className="btn danger" onClick={() => act('cancel')}>Cancel</button>}
        {p.status === 'completed' && can('payments', 'cancel') && <button className="btn danger" onClick={() => act('reverse')}>Reverse</button>}
        <div className="spacer" />
        {!['reversed', 'cancelled'].includes(p.status) && <SuperActions onEdit={() => setEdit(true)} onDelete={async () => { if (await del(`payments/${id}`, p.code)) onClose(); }} />}
      </>}>
      {edit && p && <PaymentForm editId={p.id} init={{ code: p.code, direction: p.direction, amount: p.amount, pay_date: p.pay_date, party_id: p.party_id, against_type: p.against_type || 'advance', against_id: p.against_id || undefined,
        against_label: p.against_id ? `${title(p.against_type)} #${p.against_id}` : undefined, account_id: p.account_id, source: p.paid_personally_by ? 'personal' : 'account', paid_personally_by: p.paid_personally_by,
        mode: p.mode, reference: p.reference, purpose: p.purpose, notes: p.notes?.replace('[entry:record]', '').trim() }} onClose={() => setEdit(false)} onDone={() => { setEdit(false); onClose(); }} />}
      {!p ? <Loading /> : (
        <div className="stack">
          <div className="row"><Badge s={p.status} /><Badge s={p.direction}>{p.direction === 'out' ? 'Money out' : 'Money in'}</Badge>{p.txn_no && <span className="chip mono">{p.txn_no}</span>}</div>
          <div className="card card-pad">
            <KV items={[['Amount', <b key="a" style={{ fontSize: 18 }}>{inr(p.amount)}</b>], ['Party', p.party_name], ['Date', `${fdate(p.pay_date)} ${p.pay_time || ''}`], ['Against', p.against_type ? `${title(p.against_type)}${p.against_id ? ' #' + p.against_id : ''}` : '—'],
              [p.direction === 'out' ? 'Paid from' : 'Received into', p.account_name || (p.personal_name ? `Personal funds of ${p.personal_name}` : '—')], ['Assigned wallet holder', p.assigned_name],
              ['Mode', p.mode], ['Reference', p.reference], ['Purpose', p.purpose], ['Created by', p.created_by_name], ['Approved by', p.approved_by_name], ['Failure reason', p.failure_reason], ['Remarks', p.notes?.replace('[entry:record]', '').trim()]]} />
          </div>
          <Files files={p.files} />
        </div>
      )}
    </Drawer>
  );
}

export function Payments() {
  const { can, query, nav } = useApp();
  const [status, setStatus] = useState('');
  const [dir, setDir] = useState('');
  const { data } = useApi<any[]>(`payments${qs({ status, direction: dir })}`, [status, dir]);
  const [creating, setCreating] = useState(query.get('new') === '1');
  const open = query.get('open');
  return (
    <div>
      <PageHead title="Payments" sub="Every rupee in and out — linked to the order, expense, sale or person it belongs to">
        {can('payments', 'create') && <button className="btn primary" onClick={() => setCreating(true)}>+ Payment</button>}
      </PageHead>
      <div className="card">
        <Table rows={data} bulk={{ kind: 'payments', name: 'payments' }} exportSet="payments" onRow={(r) => nav(`/payments?open=${r.id}`)}
          tools={<>
            <Select value={dir} onChange={setDir} options={[['out', 'Money out'], ['in', 'Money in']]} placeholder="In & out" />
            <Select value={status} onChange={setStatus} options={[['pending_approval', 'Pending approval'], ['approved', 'Approved – to pay'], ['submitted', 'Submitted – verify'], ['completed', 'Completed'], ['failed', 'Failed'], ['reversed', 'Reversed'], ['cancelled', 'Cancelled']]} placeholder="All statuses" />
          </>}
          cols={[
            { k: 'code', label: 'Voucher', render: (r) => <div><span className="mono">{r.code}</span><div className="small muted">{fdate(r.pay_date)}</div></div> },
            { k: 'party_name', label: 'Party', render: (r) => <div>{r.party_name || '—'}<div className="small muted">{r.purpose}</div></div> },
            { k: 'direction', label: '', render: (r) => <Badge s={r.direction}>{r.direction === 'out' ? 'Out' : 'In'}</Badge> },
            { k: 'amount', label: 'Amount', money: true, sum: true },
            { k: 'account_name', label: 'Account / payer', render: (r) => r.account_name || (r.personal_name ? `${r.personal_name} (personal)` : '—') },
            { k: 'assigned_name', label: 'Wallet holder' },
            { k: 'reference', label: 'Ref' },
            { k: 'status', label: 'Status', render: (r) => <Badge s={r.status} /> },
          ]} />
      </div>
      {creating && <PaymentForm onClose={() => { setCreating(false); nav('/payments'); }} onDone={() => setCreating(false)} />}
      {open && <PaymentDetail id={Number(open)} onClose={() => nav('/payments')} />}
    </div>
  );
}
