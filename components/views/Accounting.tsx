'use client';
import React, { useState } from 'react';
import { useApi, useApp, useAction, useAsk, post, PageHead, Table, Badge, Drawer, KV, inr, inr0, fdate, fdt, title, Field, Select, Loading, Stat, Tabs, qs, Seg, today, r2, DocLinks, PartyPicker, SuperActions, useSuperDelete } from '../ui';
import { Statement } from './Finance';
import { BillForm } from './Purchasing';

export function JournalDrawer({ id, onClose }: { id: number; onClose: () => void }) {
  const { data: e, reload } = useApi<any>(`ledger/journals/${id}`, [id]);
  const { can } = useApp();
  const { run } = useAction();
  const ask = useAsk();
  return (
    <Drawer title={e?.txn_no || 'Entry'} sub={e?.narration} onClose={onClose} wide
      foot={e && <>
        <DocLinks type="journal-voucher" id={e.id} label="Journal voucher" />
        {e.status === 'posted' && e.source_type === 'manual_journal' && can('ledger', 'cancel') && <button className="btn danger" onClick={async () => { const reason = await ask({ title: 'Reverse entry', label: 'Reason', required: true, danger: true }); if (reason && (await run(() => post(`ledger/journals/${id}/reverse`, { reason }), 'Reversal posted'))) reload(); }}>Reverse</button>}
      </>}>
      {!e ? <Loading /> : (
        <div className="stack">
          <KV items={[['Date', fdate(e.entry_date)], ['Status', <Badge key="s" s={e.status} />], ['Source', `${title(e.source_module)} · ${title(e.source_type)} #${e.source_id}`], ['Created by', `${e.created_by_name || 'System'} · ${fdt(e.created_at)}`], ['Reason', e.reason], ['Reversal of', e.reversal_of], ['Reversed by entry', e.reversed_by]]} />
          <div className="card"><Table search={false} rows={e.lines} cols={[
            { k: 'account_name', label: 'Account', render: (l) => <div><span className="mono">{l.code}</span> {l.account_name}{l.memo && <div className="small muted">{l.memo}</div>}</div> },
            { k: 'party_name', label: 'Party' }, { k: 'debit', label: 'Debit', money: true, sum: true }, { k: 'credit', label: 'Credit', money: true, sum: true },
          ]} /></div>
          <div className="info-box small">Posted entries can’t be edited or deleted. Corrections are made with a reversal entry that keeps the original on record.</div>
        </div>
      )}
    </Drawer>
  );
}

function ManualJournal({ onClose, onDone }: any) {
  const { lookups } = useApp();
  const { run, busy } = useAction();
  const [v, setV] = useState<any>({ date: today(), narration: '', lines: [{ account_id: '', debit: '', credit: '' }, { account_id: '', debit: '', credit: '' }] });
  const set = (i: number, p: any) => setV({ ...v, lines: v.lines.map((l: any, j: number) => (j === i ? { ...l, ...p } : l)) });
  const dr = r2(v.lines.reduce((s: number, l: any) => s + Number(l.debit || 0), 0));
  const cr = r2(v.lines.reduce((s: number, l: any) => s + Number(l.credit || 0), 0));
  return (
    <Drawer title="Manual journal entry" sub="For corrections and adjustments not covered by a module. Needs Super Admin approval." onClose={onClose} wide
      foot={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={busy || dr !== cr || !dr} onClick={async () => (await run(() => post('ledger/journals', v), 'Sent for approval')) && onDone()}>Submit for approval</button></>}>
      <div className="form">
        <Field label="Date"><input type="date" value={v.date} onChange={(e) => setV({ ...v, date: e.target.value })} /></Field>
        <Field label="Narration" req><input value={v.narration} onChange={(e) => setV({ ...v, narration: e.target.value })} /></Field>
        <Field label="Reason" full><input value={v.reason || ''} onChange={(e) => setV({ ...v, reason: e.target.value })} /></Field>
      </div>
      <table className="lines mt"><thead><tr><th>Account</th><th>Party</th><th>Debit</th><th>Credit</th><th>Memo</th><th /></tr></thead><tbody>
        {v.lines.map((l: any, i: number) => (
          <tr key={i}>
            <td><select value={l.account_id} onChange={(e) => set(i, { account_id: e.target.value })}><option value="">Account…</option>{(lookups?.accounts || []).map((a: any) => <option key={a.id} value={a.id}>{a.code} · {a.name}</option>)}</select></td>
            <td style={{ minWidth: 180 }}><PartyPicker value={l.party_id} onChange={(x) => set(i, { party_id: x })} /></td>
            <td><input type="number" value={l.debit} onChange={(e) => set(i, { debit: e.target.value, credit: '' })} /></td>
            <td><input type="number" value={l.credit} onChange={(e) => set(i, { credit: e.target.value, debit: '' })} /></td>
            <td><input value={l.memo || ''} onChange={(e) => set(i, { memo: e.target.value })} /></td>
            <td><button className="btn sm ghost" onClick={() => setV({ ...v, lines: v.lines.filter((_: any, j: number) => j !== i) })}>✕</button></td>
          </tr>
        ))}
      </tbody></table>
      <div className="row between mt"><button className="btn sm" onClick={() => setV({ ...v, lines: [...v.lines, { account_id: '', debit: '', credit: '' }] })}>+ Line</button>
        <span>Debit <b>{inr(dr)}</b> · Credit <b>{inr(cr)}</b> {dr !== cr && <Badge s="failed">Not balanced</Badge>}</span></div>
    </Drawer>
  );
}

export function Ledger() {
  const { can, query, nav } = useApp();
  const [tab, setTab] = useState('journals');
  const [mod, setMod] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [showRev, setShowRev] = useState(false);
  const { data: js } = useApi<any[]>(tab === 'journals' ? `ledger/journals${qs({ module: mod, from, to, show_reversed: showRev ? '1' : '' })}` : null, [tab, mod, from, to, showRev]);
  const { data: coa } = useApi<any[]>(tab === 'accounts' ? 'ledger/accounts' : null, [tab]);
  const [stmt, setStmt] = useState<any>(null);
  const [mj, setMj] = useState(false);
  const entry = query.get('entry');
  return (
    <div>
      <PageHead title="General Ledger" sub="Double-entry books behind every module — one central transaction ID per financial event">
        {can('ledger', 'create') && <button className="btn" onClick={() => setMj(true)}>+ Manual journal</button>}
      </PageHead>
      <Tabs tabs={[['journals', 'Journal entries'], ['accounts', 'Chart of accounts']]} on={tab} set={setTab} />
      {tab === 'journals' && (
        <div className="card">
          <Table rows={js} bulk={{ name: 'journal-entries', noDelete: true }} exportSet="journals" onRow={(r) => nav(`/ledger?entry=${r.id}`)}
            tools={<>
              <Select value={mod} onChange={setMod} options={['funding', 'transfers', 'trading', 'payments', 'expenses', 'transport', 'food', 'grn', 'billing', 'sales', 'inventory', 'accounts', 'wallets', 'ledger'].map((m) => [m, title(m)])} placeholder="All modules" />
              <input type="date" value={from} onChange={(e) => setFrom(e.target.value)} /><input type="date" value={to} onChange={(e) => setTo(e.target.value)} />
              <label className="check small"><input type="checkbox" checked={showRev} onChange={(e) => setShowRev(e.target.checked)} /> Show deleted / reversed entries</label>
            </>}
            cols={[
              { k: 'txn_no', label: 'Txn ID', render: (r) => <span className="mono">{r.txn_no}</span> }, { k: 'entry_date', label: 'Date', render: (r) => fdate(r.entry_date) },
              { k: 'narration', label: 'Narration' }, { k: 'source_module', label: 'Module', render: (r) => title(r.source_module) },
              { k: 'amount', label: 'Amount', money: true }, { k: 'status', label: 'Status', render: (r) => <Badge s={r.status} /> }, { k: 'created_by_name', label: 'By', render: (r) => r.created_by_name || 'System' },
            ]} />
        </div>
      )}
      {tab === 'accounts' && (
        <div className="card">
          <Table rows={coa} bulk={{ name: 'chart-of-accounts', noDelete: true }} exportSet="accounts" pageSize={100} onRow={(r) => setStmt(r)} cols={[
            { k: 'code', label: 'Code', render: (r) => <span className="mono">{r.code}</span> }, { k: 'name', label: 'Account', render: (r) => <div>{r.name}{r.party_name && <div className="small muted">{r.party_name}</div>}</div> },
            { k: 'type', label: 'Type', render: (r) => title(r.type) }, { k: 'subtype', label: 'Group', render: (r) => title(r.subtype) },
            { k: 'debit', label: 'Debits', money: true }, { k: 'credit', label: 'Credits', money: true },
            { k: 'balance', label: 'Balance', money: true, render: (r) => { const nat = ['asset', 'expense'].includes(r.type) ? r.balance : -r.balance; return <b className={nat < 0 ? 'neg' : ''}>{inr(nat)}</b>; } },
          ]} />
        </div>
      )}
      {entry && <JournalDrawer id={Number(entry)} onClose={() => nav('/ledger')} />}
      {stmt && <Statement account={stmt} onClose={() => setStmt(null)} />}
      {mj && <ManualJournal onClose={() => setMj(false)} onDone={() => setMj(false)} />}
    </div>
  );
}

const PERIODS: [string, string][] = [['month', 'This month'], ['last_month', 'Last month'], ['quarter', 'Quarter'], ['fy', 'This FY'], ['year', 'Calendar year'], ['all', 'All time']];

function Section({ titleText, rows, total, sign = 1 }: { titleText: string; rows: any[]; total: number; sign?: number }) {
  return (
    <>
      <tr><td colSpan={2} style={{ paddingTop: 16 }}><b style={{ color: 'var(--brand)', letterSpacing: 1, fontSize: 11, textTransform: 'uppercase' }}>{titleText}</b></td></tr>
      {rows.map((r) => <tr key={r.id || r.code || r.name}><td style={{ paddingLeft: 18 }}>{r.code && <span className="mono muted">{r.code} </span>}{r.name}</td><td className="num">{inr(sign * Number(r.amount ?? r.net))}</td></tr>)}
      <tr><td style={{ fontWeight: 700 }}>Total {titleText.toLowerCase()}</td><td className="num" style={{ fontWeight: 700, borderTop: '1px solid var(--line)' }}>{inr(total)}</td></tr>
    </>
  );
}

export function Reports({ initial }: { initial?: string } = {}) {
  const { query, nav } = useApp();
  const [tab, setTab] = useState(initial || query.get('tab') || 'pnl');
  const [period, setPeriod] = useState('fy');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const p = qs({ period, from, to });
  const { data } = useApi<any>(`reports/${tab}${p}`, [tab, period, from, to]);
  return (
    <div>
      <PageHead title="Financial Reports" sub={data?.from ? `${fdate(data.from)} – ${fdate(data.to)}` : data?.to ? `As of ${fdate(data.to)}` : ''}>
        <Seg opts={PERIODS} on={period} set={(x) => { setPeriod(x); setFrom(''); setTo(''); }} />
        <input type="date" className="input" style={{ width: 150 }} value={from} onChange={(e) => setFrom(e.target.value)} title="Custom from" />
        <input type="date" className="input" style={{ width: 150 }} value={to} onChange={(e) => setTo(e.target.value)} title="Custom to" />
        <button className="btn" onClick={() => window.print()}>Print / PDF</button>
      </PageHead>
      <Tabs tabs={[['pnl', 'Profit & Loss'], ['balance_sheet', 'Balance Sheet'], ['cash_flow', 'Cash Flow'], ['trial_balance', 'Trial Balance'], ['gst', 'GST Summary'], ['party_balances', 'Party Balances']]} on={tab} set={setTab} />
      {!data ? <Loading /> : (
        <>
          {tab === 'pnl' && (
            <div className="grid g3">
              <div className="card card-pad span2">
                <table className="t"><tbody>
                  <Section titleText="Income" rows={data.income} total={r2(data.income.reduce((s: number, r: any) => s + Number(r.net), 0))} />
                  <Section titleText="Expenses" rows={data.expense} total={r2(data.expense.reduce((s: number, r: any) => s + Number(r.net), 0))} />
                  <tr><td style={{ paddingTop: 16, fontSize: 16, fontWeight: 700 }}>Net profit / loss</td><td className={`num ${data.net_profit >= 0 ? 'pos' : 'neg'}`} style={{ paddingTop: 16, fontSize: 18, fontWeight: 700 }}>{inr(data.net_profit)}</td></tr>
                </tbody></table>
              </div>
              <div className="stack">
                <Stat label="Revenue (net of returns)" value={inr0(data.revenue)} />
                <Stat label="Cost of goods sold" value={inr0(data.cogs)} />
                <Stat label="Gross profit" value={inr0(data.gross_profit)} sub={data.revenue ? `${((data.gross_profit / data.revenue) * 100).toFixed(1)}% margin` : ''} tone={data.gross_profit >= 0 ? 'pos' : 'neg'} />
                <Stat label="Operating expenses" value={inr0(data.operating_expenses)} />
                <Stat label="Operating profit" value={inr0(data.operating_profit)} tone={data.operating_profit >= 0 ? 'pos' : 'neg'} />
                <Stat label="Trading result" value={inr0(data.trading_result)} tone={data.trading_result >= 0 ? 'pos' : 'neg'} />
                <Stat label="Grants & other income" value={inr0(data.other_income)} />
                <div className="info-box small">Loans, capital and internal transfers never appear here — they are funding, not income.</div>
              </div>
            </div>
          )}
          {tab === 'balance_sheet' && (
            <div className="grid g2">
              <div className="card card-pad"><table className="t"><tbody><Section titleText="Assets" rows={data.assets} total={data.total_assets} /></tbody></table></div>
              <div className="card card-pad"><table className="t"><tbody>
                <Section titleText="Liabilities" rows={data.liabilities} total={data.total_liabilities} />
                <Section titleText="Equity" rows={[...data.equity, { code: '', name: 'Retained earnings (profit to date)', amount: data.retained_earnings }]} total={data.total_equity} />
                <tr><td style={{ paddingTop: 14, fontWeight: 700 }}>Liabilities + equity</td><td className="num" style={{ paddingTop: 14, fontWeight: 700 }}>{inr(data.total_liabilities + data.total_equity)}</td></tr>
              </tbody></table>
              <div className={`mt ${data.balanced ? 'ok-box' : 'err-box'}`}>{data.balanced ? 'Books are balanced ✓' : 'Books do not balance — contact support'}</div></div>
            </div>
          )}
          {tab === 'trial_balance' && (
            <div className="card">
              <Table rows={data.rows} bulk={{ name: 'trial-balance', noDelete: true }} exportSet="trial_balance" pageSize={200} cols={[{ k: 'code', label: 'Code', render: (r) => <span className="mono">{r.code}</span> }, { k: 'name', label: 'Account' }, { k: 'type', label: 'Type', render: (r) => title(r.type) }, { k: 'dr_balance', label: 'Debit', money: true, sum: true }, { k: 'cr_balance', label: 'Credit', money: true, sum: true }]} />
            </div>
          )}
          {tab === 'cash_flow' && (
            <div className="grid g3">
              <div className="card card-pad span2">
                <table className="t"><tbody>
                  <tr><td>Opening cash</td><td className="num">{inr(data.opening_cash)}</td></tr>
                  {['operating', 'investing', 'financing'].map((g) => (
                    <React.Fragment key={g}>
                      <tr><td colSpan={2} style={{ paddingTop: 14 }}><b style={{ color: 'var(--brand)', fontSize: 11, letterSpacing: 1, textTransform: 'uppercase' }}>{g} activities</b></td></tr>
                      {data.lines.filter((l: any) => l.group === g).map((l: any) => <tr key={l.subtype}><td style={{ paddingLeft: 18 }}>{title(l.subtype)} <span className="small muted">({l.n})</span></td><td className="num">{inr(l.cash)}</td></tr>)}
                      <tr><td style={{ fontWeight: 700 }}>Net {g}</td><td className="num" style={{ fontWeight: 700 }}>{inr(data[g])}</td></tr>
                    </React.Fragment>
                  ))}
                  <tr><td style={{ paddingTop: 14, fontWeight: 700 }}>Closing cash</td><td className="num" style={{ paddingTop: 14, fontWeight: 700, fontSize: 16 }}>{inr(data.closing_cash)}</td></tr>
                </tbody></table>
              </div>
              <div className="stack">
                <Stat label="Net change in cash" value={inr0(data.net_change)} tone={data.net_change >= 0 ? 'pos' : 'neg'} />
                <div className="info-box small">Transfers between LUÉRIST accounts cancel out and are not shown.</div>
              </div>
            </div>
          )}
          {tab === 'gst' && (
            <div className="stack">
              <div className="grid g4">
                <Stat hero label="GST you can claim (ITC)" value={inr(data.totals?.claimable ?? data.input_credit)} sub="From bills & expenses recorded" />
                <Stat label="Will be claimable later" value={inr(data.totals?.claimable_later || 0)} sub="GST on open orders, once their GST bill is recorded" />
                <Stat label="Output GST (on sales)" value={inr(data.output_tax)} sub={data.sales ? `${data.sales.n} sale(s) · taxable ${inr0(data.sales.taxable)}` : undefined} />
                <Stat label={Number(data.net_payable) >= 0 ? 'Net GST payable' : 'Credit carried forward'} value={inr(Math.abs(Number(data.net_payable)))} sub="Output GST − ITC (match with GSTR-2B before filing)" />
              </div>
              <div className="card">
                <div className="card-head"><h3>Input tax credit register</h3><span className="small muted">GST paid {inr(data.totals?.gst_paid || 0)} · claimable {inr(data.totals?.claimable || 0)} · not claimable (added to cost) {inr(data.totals?.not_claimable || 0)}</span></div>
                <Table rows={data.itc || []} bulk={{ name: 'gst-input-credit', noDelete: true }} cols={[
                  { k: 'doc_date', label: 'Date', render: (r) => fdate(r.doc_date) },
                  { k: 'party', label: 'Vendor', render: (r) => <div><b>{r.party || '—'}</b><div className="small muted">{r.gstin || 'No GSTIN on record'}</div></div> },
                  { k: 'code', label: 'Document', render: (r) => <div><span className="mono">{r.code}</span><div className="small muted">{r.doc_type}{r.doc_no ? ` · bill ${r.doc_no}` : ''}{r.order_code ? ` · ${r.order_code}` : ''}</div></div> },
                  { k: 'taxable', label: 'Taxable', money: true, sum: true }, { k: 'rate', label: 'GST %', render: (r) => (r.rate !== null && r.rate !== undefined ? `${Number(r.rate)}%` : '—') },
                  { k: 'gst', label: 'GST paid', money: true, sum: true }, { k: 'itc_percent', label: 'Claim %', render: (r) => `${Number(r.itc_percent)}%` },
                  { k: 'claimable', label: 'Claimable', money: true, sum: true }, { k: 'not_claimable', label: 'Not claimable', money: true, sum: true },
                ]} empty={<div className="empty">No GST paid on purchases in this period</div>} />
              </div>
              {(data.open_orders || []).length > 0 && (
                <div className="card">
                  <div className="card-head"><h3>GST on open orders (claim after the GST bill arrives)</h3></div>
                  <Table search={false} rows={data.open_orders} onRow={(r) => nav(`/purchase-orders/${r.id}`)} cols={[
                    { k: 'code', label: 'Order', render: (r) => <span className="mono">{r.code}</span> }, { k: 'party', label: 'Vendor', render: (r) => <div>{r.party}<div className="small muted">{r.gstin || 'Add their GSTIN on the contact'}</div></div> },
                    { k: 'gst_taxable', label: 'On GST bill', money: true }, { k: 'rate', label: 'GST %', render: (r) => `${Number(r.rate)}%` }, { k: 'order_gst', label: 'Order GST', money: true, sum: true },
                    { k: 'billed_gst', label: 'Billed so far', money: true, sum: true }, { k: 'claimable_later', label: 'Claimable later', money: true, sum: true },
                  ]} />
                </div>
              )}
              <div className="info-box small">Claim only what appears in your GSTR-2B (the vendor must file their GST return with your GSTIN on the invoice). Confirm with your CA before filing.</div>
            </div>
          )}
          {tab === 'party_balances' && (
            <div className="card">
              <Table rows={data} bulk={{ name: 'party-balances', noDelete: true }} cols={[{ k: 'name', label: 'Party', render: (r) => <div><b>{r.name}</b><div className="small muted">{r.code} · {r.categories.map(title).join(', ')}</div></div> }, { k: 'payable', label: 'We owe (vendors)', money: true, sum: true }, { k: 'receivable', label: 'Owed to us', money: true, sum: true }, { k: 'reimbursement', label: 'Reimbursement due', money: true, sum: true }, { k: 'funding_liability', label: 'Loans / borrowings', money: true, sum: true }]} />
            </div>
          )}
        </>
      )}
    </div>
  );
}

export function Billing() {
  const { can, nav } = useApp();
  const [tab, setTab] = useState(can('sales') ? 'invoices' : 'payments');
  const { data: sales } = useApi<any[]>(tab === 'invoices' && can('sales') ? 'sales' : null, [tab]);
  const { data: pos } = useApi<any[]>(tab === 'pos' && can('purchase_orders') ? 'purchase-orders' : null, [tab]);
  const { data: pays } = useApi<any[]>((tab === 'payments' || tab === 'receipts') && can('payments') ? 'payments?status=completed' : null, [tab]);
  const { data: exps } = useApi<any[]>(tab === 'expenses' && can('expenses') ? 'expenses?status=approved' : null, [tab]);
  const { data: trs } = useApi<any[]>(tab === 'transfers' && can('transfers') ? 'transfers?status=completed' : null, [tab]);
  const { data: bills, reload: reloadBills } = useApi<any[]>(tab === 'bills' && can('billing') ? 'purchase-bills' : null, [tab]);
  const { data: grns } = useApi<any[]>(tab === 'grns' && can('grn') ? 'grns' : null, [tab]);
  const [bill, setBill] = useState(false);
  const [billEdit, setBillEdit] = useState<any>(null);
  const del = useSuperDelete();
  const { run } = useAction();
  const ask = useAsk();
  const pdf = (type: string) => ({ k: 'pdf', label: '', render: (r: any) => <span onClick={(e) => e.stopPropagation()}><DocLinks type={type} id={r.id} /></span> });
  return (
    <div>
      <PageHead title="Billing & Documents" sub="Every invoice, voucher and order document LUÉRIST issues — plus vendor bills received">
        {can('billing', 'create') && <button className="btn primary" onClick={() => setBill(true)}>+ Record vendor bill</button>}
        {can('sales', 'create') && <button className="btn" onClick={() => nav('/sales/new')}>+ Sales invoice</button>}
      </PageHead>
      <Tabs tabs={[['invoices', 'Sales invoices'], ['pos', 'Purchase orders'], ['payments', 'Payment vouchers'], ['receipts', 'Receipt vouchers'], ['expenses', 'Expense vouchers'], ['transfers', 'Transfer vouchers'], ['grns', 'Goods receipts'], ['bills', 'Vendor bills']]} on={tab} set={setTab} />
      <div className="card">
        {tab === 'invoices' && <Table rows={sales} bulk={{ kind: 'sales', name: 'invoices' }} exportSet="sales" onRow={(r) => nav(`/sales/${r.id}`)} cols={[{ k: 'invoice_no', label: 'Invoice', render: (r) => <span className="mono">{r.invoice_no}</span> }, { k: 'order_date', label: 'Date', render: (r) => fdate(r.order_date) }, { k: 'customer_name', label: 'Customer' }, { k: 'total', label: 'Total', money: true, sum: true }, { k: 'status', label: 'Status', render: (r) => <Badge s={r.status} /> }, pdf('sales-invoice')]} />}
        {tab === 'pos' && <Table bulk={{ kind: 'purchase_orders', name: 'orders' }} rows={(pos || []).filter((p) => !['draft', 'pending_approval', 'rejected'].includes(p.status))} onRow={(r) => nav(`/purchase-orders/${r.id}`)} cols={[{ k: 'code', label: 'Order', render: (r) => <span className="mono">{r.code}</span> }, { k: 'party_name', label: 'Party' }, { k: 'order_date', label: 'Date', render: (r) => fdate(r.order_date) }, { k: 'total', label: 'Total', money: true, sum: true }, { k: 'status', label: 'Status', render: (r) => <Badge s={r.status} /> }, pdf('purchase-order')]} />}
        {tab === 'payments' && <Table bulk={{ kind: 'payments', name: 'payments' }} rows={(pays || []).filter((p) => p.direction === 'out')} exportSet="payments" onRow={(r) => nav(`/payments?open=${r.id}`)} cols={[{ k: 'code', label: 'Voucher', render: (r) => <span className="mono">{r.code}</span> }, { k: 'pay_date', label: 'Date', render: (r) => fdate(r.pay_date) }, { k: 'party_name', label: 'Paid to' }, { k: 'amount', label: 'Amount', money: true, sum: true }, { k: 'purpose', label: 'Purpose' }, pdf('payment-voucher')]} />}
        {tab === 'receipts' && <Table bulk={{ kind: 'payments', name: 'receipts' }} rows={(pays || []).filter((p) => p.direction === 'in')} onRow={(r) => nav(`/payments?open=${r.id}`)} cols={[{ k: 'code', label: 'Voucher', render: (r) => <span className="mono">{r.code}</span> }, { k: 'pay_date', label: 'Date', render: (r) => fdate(r.pay_date) }, { k: 'party_name', label: 'Received from' }, { k: 'amount', label: 'Amount', money: true, sum: true }, pdf('receipt-voucher')]} />}
        {tab === 'expenses' && <Table bulk={{ kind: 'expenses', name: 'expenses' }} rows={exps} onRow={(r) => nav(`/expenses?open=${r.id}`)} cols={[{ k: 'code', label: 'Voucher', render: (r) => <span className="mono">{r.code}</span> }, { k: 'expense_date', label: 'Date', render: (r) => fdate(r.expense_date) }, { k: 'title', label: 'Expense' }, { k: 'category', label: 'Category' }, { k: 'total', label: 'Total', money: true, sum: true }, pdf('expense-voucher')]} />}
        {tab === 'transfers' && <Table bulk={{ kind: 'transfers', name: 'transfers' }} rows={trs} cols={[{ k: 'code', label: 'Voucher', render: (r) => <span className="mono">{r.code}</span> }, { k: 'transfer_date', label: 'Date', render: (r) => fdate(r.transfer_date) }, { k: 'from_name', label: 'From' }, { k: 'to_name', label: 'To' }, { k: 'amount', label: 'Amount', money: true, sum: true }, pdf('transfer-voucher')]} />}
        {tab === 'grns' && <Table bulk={{ kind: 'grns', name: 'goods-receipts' }} rows={grns} cols={[{ k: 'code', label: 'GRN', render: (r) => <span className="mono">{r.code}</span> }, { k: 'po_code', label: 'Order' }, { k: 'party_name', label: 'From' }, { k: 'receiving_date', label: 'Received', render: (r) => fdate(r.receiving_date) }, { k: 'status', label: 'Status', render: (r) => <Badge s={r.status} /> }, pdf('grn')]} />}
        {tab === 'bills' && <Table bulk={{ kind: 'purchase_bills', name: 'vendor-bills' }} rows={bills} exportSet="purchase_bills" cols={[{ k: 'code', label: 'ID', render: (r) => <span className="mono">{r.code}</span> }, { k: 'bill_no', label: 'Vendor invoice' }, { k: 'bill_date', label: 'Date', render: (r) => fdate(r.bill_date) }, { k: 'party_name', label: 'Vendor' }, { k: 'po_code', label: 'Order' }, { k: 'gst_amount', label: 'GST', money: true, sum: true }, { k: 'total', label: 'Total', money: true, sum: true }, { k: 'status', label: 'Status', render: (r) => <Badge s={r.status} /> },
          { k: 'x', label: '', render: (r) => <span>{r.file_id && <a className="btn sm" href={`/api/files/${r.file_id}`} target="_blank" rel="noreferrer">Copy</a>} {r.status === 'posted' && can('billing', 'cancel') && <button className="btn sm ghost" onClick={async () => { const reason = await ask({ title: 'Cancel vendor bill', label: 'Reason', required: true, danger: true }); if (reason && (await run(() => post(`purchase-bills/${r.id}/cancel`, { reason }), 'Cancelled'))) reloadBills(); }}>Cancel</button>}
            {r.status === 'posted' && <SuperActions small onEdit={() => setBillEdit(r)} onDelete={async () => { if (await del(`purchase-bills/${r.id}`, `bill ${r.bill_no}`)) reloadBills(); }} />}</span> }]} />}
      </div>
      {bill && <BillForm onClose={() => setBill(false)} onDone={() => { setBill(false); setTab('bills'); reloadBills(); }} />}
      {billEdit && <BillForm edit={billEdit} onClose={() => setBillEdit(null)} onDone={() => { setBillEdit(null); reloadBills(); }} />}
    </div>
  );
}
