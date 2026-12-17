'use client';
import React, { useState } from 'react';
import { useApi, useApp, useAction, useAsk, post, patch, PageHead, Table, Badge, Drawer, KV, inr, fdate, title, Field, Select, YesNo, AccountPicker, PartyPicker, FileField, Files, Loading, today, r2, DocLinks, Seg, qs, Stat, inr0, AddressInput, SuperActions, useSuperDelete } from '../ui';
import { PaymentForm } from './Finance';

const TRANSPORT_TYPES = ['Employee Travel', 'Founder / Management Travel', 'Manufacturer Transportation', 'Supplier Transportation', 'Product Delivery', 'Stock Transfer', 'Event Transportation', 'Influencer Product Shipment', 'Document Collection', 'Material Pickup', 'Other Business Transport'];
const RELATED: [string, string][] = [['purchase_orders', 'Manufacturer / supplier order'], ['events', 'Event / stall'], ['influencers', 'Influencer collaboration'], ['campaigns', 'Ad campaign'], ['technology', 'Website / software'], ['documents', 'Document'], ['compliance', 'Compliance / renewal'], ['meeting', 'Meeting / trip'], ['department', 'Department'], ['other', 'Other']];
const RECORD_LINKS = ['events', 'influencers', 'campaigns', 'technology', 'documents', 'compliance'];

export function ExpenseForm({ init = {}, onClose, onDone, editId, superEdit }: any) {
  const { lookups, can } = useApp();
  const { run, busy } = useAction();
  const [v, setV] = useState<any>({ expense_date: today(), pay_mode: 'later', accounting_class: 'operating', tax_applicable: false, tax_recoverable: true, details: {}, ...init });
  const s = (k: string) => (e: any) => setV({ ...v, [k]: e?.target ? e.target.value : e });
  const d = (k: string) => (e: any) => setV({ ...v, details: { ...v.details, [k]: e?.target ? e.target.value : e } });
  const cats: any[] = lookups?.expense_categories || [];
  const cat = cats.find((c) => c.name === v.category);
  const transport = v.category === 'Transport';
  const food = v.category === 'Food';
  const { data: pos } = useApi<any[]>(v.related_module === 'purchase_orders' ? 'purchase-orders' : null, [v.related_module]);
  const { data: recs } = useApi<any[]>(RECORD_LINKS.includes(v.related_module) ? `records/${v.related_module}` : null, [v.related_module]);
  const autoAmount = transport ? r2(Number(v.details.freight || 0) + Number(v.details.loading || 0) + Number(v.details.other_charges || 0)) : food ? r2(Number(v.details.food_amount || 0) + Number(v.details.additional_charges || 0)) : 0;
  const amount = autoAmount || Number(v.amount || 0);
  const tax = v.tax_applicable ? (v.tax_amount !== undefined && v.tax_amount !== '' ? Number(v.tax_amount) : r2((amount * Number(v.tax_rate || 0)) / 100)) : 0;
  const mod = transport ? 'transport' : food ? 'food' : 'expenses';
  const save = async (extra: any) => {
    const body = { ...v, amount: autoAmount || v.amount, ...extra };
    const r = await run(() => (superEdit ? post(`expenses/${editId}/edit`, body) : editId ? patch(`expenses/${editId}`, { ...body, submit: !extra.save_as_draft }) : post('expenses', body)), superEdit ? 'Expense corrected' : extra.save_as_draft ? 'Draft saved' : 'Expense submitted');
    if (r) onDone(r);
  };
  return (
    <Drawer title={editId ? 'Edit expense' : transport ? 'New transport record' : food ? 'New food expense' : 'New business expense'} onClose={onClose} wide
      foot={superEdit ? <><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={busy} onClick={() => save({})}>Save changes</button></> : <>
        <button className="btn" onClick={onClose}>Cancel</button>
        <button className="btn" disabled={busy} onClick={() => save({ save_as_draft: true })}>Save draft</button>
        {can(mod, 'approve') && <button className="btn" disabled={busy} onClick={() => save({ approve_now: true })}>Submit & approve</button>}
        <button className="btn primary" disabled={busy} onClick={() => save({})}>Submit</button>
      </>}>
      <div className="form">
        <Field label="Category" req><Select value={v.category} onChange={(x) => { const c = cats.find((y) => y.name === x); setV({ ...v, category: x, accounting_class: c?.cls || 'operating' }); }} options={cats.map((c) => [c.name, c.name])} /></Field>
        <Field label="Subcategory"><input value={v.subcategory || ''} onChange={s('subcategory')} /></Field>
        <Field label="Expense title" req full><input value={v.title || ''} onChange={s('title')} placeholder={transport ? 'e.g. Freight Baddi → Noida' : food ? 'e.g. Team lunch at college fest' : 'e.g. Printer for office'} /></Field>
        <Field label="Vendor / person">
          <PartyPicker value={v.vendor_party_id} onChange={(x) => setV({ ...v, vendor_party_id: x })} allowCreate category={transport ? ['transporter', 'vendor', 'manufacturer', 'supplier'] : undefined} placeholder="Search or add vendor…" />
        </Field>
        <Field label="Date" req><input type="date" value={v.expense_date} onChange={s('expense_date')} /></Field>

        {transport && (
          <div className="fieldset">
            <div className="legend">Transport details</div>
            <div className="form three">
              <Field label="Transport type"><Select value={v.details.transport_type} onChange={d('transport_type')} options={TRANSPORT_TYPES.map((t) => [t, t])} /></Field>
              <Field label="Pickup location"><AddressInput value={v.details.pickup || v.details.from_location || ''} onChange={d('pickup')} /></Field>
              <Field label="Destination"><AddressInput value={v.details.destination || v.details.to_location || ''} onChange={d('destination')} /></Field>
              <Field label="Transport mode"><Select value={v.details.mode} onChange={d('mode')} options={[['Road', 'Road'], ['Courier', 'Courier'], ['Rail', 'Rail'], ['Air', 'Air'], ['Cab / Auto', 'Cab / Auto'], ['Own vehicle', 'Own vehicle']]} /></Field>
              <Field label="Vehicle details"><input value={v.details.vehicle || ''} onChange={d('vehicle')} /></Field>
              <Field label="Courier / company"><input value={v.details.courier || ''} onChange={d('courier')} /></Field>
              <Field label="Tracking number"><input value={v.details.tracking || ''} onChange={d('tracking')} /></Field>
              <Field label="Distance (km)"><input type="number" value={v.details.distance || ''} onChange={d('distance')} /></Field>
              <Field label="Status"><Select value={v.details.delivery_status} onChange={d('delivery_status')} options={[['planned', 'Planned'], ['booked', 'Booked'], ['in_transit', 'In transit'], ['delivered', 'Delivered'], ['partially_delivered', 'Partially delivered'], ['delayed', 'Delayed'], ['cancelled', 'Cancelled']]} /></Field>
              <Field label="Freight charges"><input type="number" value={v.details.freight || ''} onChange={d('freight')} /></Field>
              <Field label="Loading / unloading"><input type="number" value={v.details.loading || ''} onChange={d('loading')} /></Field>
              <Field label="Other charges"><input type="number" value={v.details.other_charges || ''} onChange={d('other_charges')} /></Field>
            </div>
            <div className="small muted mt">Leave charges at 0 to keep a logistics record only (e.g. manufacturer delivers free).</div>
          </div>
        )}
        {food && (
          <div className="fieldset">
            <div className="legend">Food details</div>
            <div className="form three">
              <Field label="Occasion"><input value={v.details.occasion || ''} onChange={d('occasion')} placeholder="Event / trip / meeting" /></Field>
              <Field label="Food type"><Select value={v.details.food_type} onChange={d('food_type')} options={[['Breakfast', 'Breakfast'], ['Lunch', 'Lunch'], ['Dinner', 'Dinner'], ['Snacks', 'Snacks'], ['Beverages', 'Beverages'], ['Catering', 'Catering']]} /></Field>
              <Field label="Participants / team"><input value={v.details.participants || ''} onChange={d('participants')} /></Field>
              <Field label="Number of persons"><input type="number" value={v.details.persons || ''} onChange={d('persons')} /></Field>
              <Field label="Food amount"><input type="number" value={v.details.food_amount || ''} onChange={d('food_amount')} /></Field>
              <Field label="Additional charges"><input type="number" value={v.details.additional_charges || ''} onChange={d('additional_charges')} /></Field>
            </div>
          </div>
        )}
        {!transport && !food && <Field label="Amount (before tax)" req><input type="number" value={v.amount || ''} onChange={s('amount')} /></Field>}
        {!transport && !food && <Field label="Quantity"><input type="number" value={v.quantity || ''} onChange={s('quantity')} /></Field>}

        <Field label="Tax / GST applicable?"><YesNo value={!!v.tax_applicable} onChange={(x) => setV({ ...v, tax_applicable: x })} /></Field>
        <Field label="Accounting treatment" hint={cat ? `Default: ${cat.cls === 'asset' ? 'Asset' : 'Operating expense'}` : undefined}>
          <Select value={v.accounting_class} onChange={s('accounting_class')} allowEmpty={false} options={[['operating', 'Operating expense'], ['asset', 'Asset (equipment, furniture…)']]} />
        </Field>
        {v.tax_applicable && (
          <div className="cond">
            <Field label="GST rate %"><Select value={v.tax_rate} onChange={s('tax_rate')} options={[['0', '0% (exempt)'], ['3', '3%'], ['5', '5%'], ['12', '12%'], ['18', '18%'], ['28', '28%']]} /></Field>
            <Field label="Tax amount" hint="Calculated — edit if the bill differs"><input type="number" value={v.tax_amount ?? ''} placeholder={String(tax)} onChange={s('tax_amount')} /></Field>
            <Field label="GST you can claim (ITC) %" hint={`Claimable ${inr(r2((tax * Number(v.itc_percent ?? (v.tax_recoverable === false ? 0 : 100))) / 100))} — the rest is added to the cost`}><input type="number" min={0} max={100} value={v.itc_percent ?? (v.tax_recoverable === false ? 0 : 100)} onChange={(e) => setV({ ...v, itc_percent: e.target.value, tax_recoverable: Number(e.target.value) > 0 })} /></Field>
            <Field label="Vendor bill number"><input value={v.bill_no || ''} onChange={s('bill_no')} /></Field>
          </div>
        )}
        <Field label="Linked to" hint="Shows this expense inside that record too">
          <Select value={v.related_module} onChange={(x) => setV({ ...v, related_module: x, related_id: undefined, related_label: undefined, purchase_order_id: undefined })} options={RELATED} placeholder="Not linked" />
        </Field>
        {v.related_module === 'purchase_orders' ? (
          <>
            <Field label="Order"><Select value={v.related_id} onChange={(x) => { const p = (pos || []).find((y) => String(y.id) === String(x)); setV({ ...v, related_id: x, purchase_order_id: x, related_label: p ? `${p.code} · ${p.party_name}` : '' }); }} options={(pos || []).map((p) => [p.id, `${p.code} · ${p.party_name}`])} /></Field>
            {v.purchase_order_id && <Field label="Add to the cost of this order's stock?" hint="Yes for freight / shipping of goods coming in — it then counts in the product's cost, not as a business expense"><YesNo value={(v.details?.add_to_stock ?? transport) !== false} onChange={(x) => setV({ ...v, details: { ...v.details, add_to_stock: x } })} /></Field>}
          </>
        ) : RECORD_LINKS.includes(v.related_module) ? (
          <Field label="Record"><Select value={v.related_id} onChange={(x) => { const r = (recs || []).find((y) => String(y.id) === String(x)); setV({ ...v, related_id: x, related_label: r ? `${r.code} · ${r.title}` : '' }); }} options={(recs || []).map((r) => [r.id, `${r.code} · ${r.title}`])} /></Field>
        ) : v.related_module ? (
          <Field label="Name / reference"><input value={v.related_label || ''} onChange={s('related_label')} placeholder="e.g. College fest stall Dec 2026" /></Field>
        ) : <div />}

        <Field label="How is it paid?" full>
          <Seg opts={[['later', 'To be paid later'], ['paid', 'Already paid from a LUÉRIST account'], ['personal', 'Paid from someone’s personal money']]} on={v.pay_mode} set={(x) => setV({ ...v, pay_mode: x })} />
        </Field>
        {v.pay_mode === 'paid' && (
          <div className="cond">
            <Field label="Paid from" req><AccountPicker value={v.paid_from_account_id} onChange={s('paid_from_account_id')} /></Field>
            <Field label="Payment mode"><Select value={v.details.payment_mode} onChange={d('payment_mode')} options={[['UPI', 'UPI'], ['Cash', 'Cash'], ['Card', 'Card'], ['NEFT', 'NEFT'], ['IMPS', 'IMPS']]} /></Field>
            <Field label="Reference"><input value={v.details.payment_reference || ''} onChange={d('payment_reference')} /></Field>
          </div>
        )}
        {v.pay_mode === 'personal' && (
          <div className="cond">
            <Field label="Paid by" req hint="A reimbursement will be owed to this person"><PartyPicker value={v.paid_personally_by} onChange={(x) => setV({ ...v, paid_personally_by: x })} placeholder="Search person…" /></Field>
          </div>
        )}
        <Field label="Bill / receipt"><FileField value={v.bill_file_id} onChange={(id) => setV({ ...v, bill_file_id: id })} module={mod} /></Field>
        <Field label="Department"><input value={v.department || ''} onChange={s('department')} /></Field>
        <Field label="Description / notes" full><textarea value={v.description || ''} onChange={s('description')} /></Field>
      </div>
      <div className="card card-pad mt row between">
        <span className="muted">Amount {inr(amount)} + tax {inr(tax)}</span>
        <b style={{ fontSize: 18 }}>Total {inr(r2(amount + tax))}</b>
      </div>
    </Drawer>
  );
}

export function ExpenseDetail({ id, onClose }: { id: number; onClose: () => void }) {
  const { can, me } = useApp();
  const del = useSuperDelete();
  const [superEdit, setSuperEdit] = useState(false);
  const { data: e, reload } = useApi<any>(`expenses/${id}`, [id]);
  const { run, busy } = useAction();
  const ask = useAsk();
  const [pay, setPay] = useState(false);
  const [edit, setEdit] = useState(false);
  if (!e) return <Drawer title="Expense" onClose={onClose}><Loading /></Drawer>;
  const mod = e.category === 'Transport' ? 'transport' : e.category === 'Food' ? 'food' : 'expenses';
  const act = async (a: string) => {
    const b: any = {};
    if (a !== 'submit') {
      const reason = await ask({ title: `${title(a)} expense`, label: 'Reason', required: true, danger: true, body: a === 'reverse' && e.payment_status !== 'unpaid' ? <div className="warn-box">Linked payments will be reversed too.</div> : undefined });
      if (!reason) return;
      b.reason = reason; b.reverse_payments = true;
    }
    if (await run(() => post(`expenses/${id}/${a}`, b), 'Updated')) reload();
  };
  const det = e.details || {};
  return (
    <Drawer title={`${e.code}`} sub={e.title} onClose={onClose}
      foot={<>
        {e.status === 'approved' && <DocLinks type="expense-voucher" id={e.id} label="Voucher" />}
        {['draft', 'rejected'].includes(e.status) && can(mod, 'edit') && <button className="btn" onClick={() => setEdit(true)}>Edit</button>}
        {['draft', 'rejected'].includes(e.status) && can(mod, 'submit') && <button className="btn primary" disabled={busy} onClick={() => act('submit')}>Submit</button>}
        {['draft', 'pending_approval', 'rejected'].includes(e.status) && can(mod, 'cancel') && <button className="btn danger" onClick={() => act('cancel')}>Cancel</button>}
        {e.status === 'approved' && e.payment_status !== 'paid' && can('payments', 'create') && <button className="btn primary" onClick={() => setPay(true)}>Record payment</button>}
        {e.status === 'approved' && can(mod, 'cancel') && !me.user.is_super_admin && <button className="btn danger" onClick={() => act('reverse')}>Reverse</button>}
        <div className="spacer" />
        {e.status !== 'cancelled' && <SuperActions onEdit={['draft', 'rejected'].includes(e.status) ? undefined : () => setSuperEdit(true)} onDelete={async () => { if (await del(`expenses/${id}`, e.code, 'The expense and any payments made for it are reversed in the books, and it disappears from every list.')) onClose(); }} />}
      </>}>
      <div className="stack">
        <div className="row"><Badge s={e.status} /><Badge s={e.payment_status} />{e.txn_no && <span className="chip mono">{e.txn_no}</span>}</div>
        <div className="grid g3">
          <Stat label="Total" value={inr0(e.total)} />
          <Stat label="Paid" value={inr0(e.payments.filter((p: any) => p.status === 'completed').reduce((s: number, p: any) => s + Number(p.amount), 0))} />
          <Stat label="Accounting head" value={<span style={{ fontSize: 14 }}>{e.account_code} · {e.account_name}</span>} />
        </div>
        <div className="card card-pad">
          <KV items={[['Category', `${e.category}${e.subcategory ? ' / ' + e.subcategory : ''}`], ['Vendor', e.vendor || e.vendor_name], ['Date', fdate(e.expense_date)], ['Amount', inr(e.amount)], ['Tax', e.tax_applicable ? `${e.tax_rate}% · ${inr(e.tax_amount)} · claimable ${e.tax_recoverable ? Number(e.itc_percent ?? 100) : 0}% = ${inr(r2((Number(e.tax_amount) * (e.tax_recoverable ? Number(e.itc_percent ?? 100) : 0)) / 100))}` : 'No'], ['Cost goes to', e.purchase_order_id && (e.details?.add_to_stock ?? e.category === 'Transport') !== false ? `Stock cost of ${e.related_label || 'the linked order'}` : 'Business expense'],
            ['Treatment', title(e.accounting_class)], ['Linked to', e.related_label || (e.related_module && title(e.related_module))], ['Payment', e.pay_mode === 'paid' ? `Paid from ${e.paid_from_name}` : e.pay_mode === 'personal' ? `Paid personally by ${e.personal_name} → reimbursable` : 'To be paid'],
            ['Transport', e.category === 'Transport' ? [det.transport_type, [det.pickup, det.destination].filter(Boolean).join(' → '), det.mode, det.vehicle, det.courier, det.tracking && `#${det.tracking}`].filter(Boolean).join(' · ') : null],
            ['Food', e.category === 'Food' ? [det.occasion, det.food_type, det.participants, det.persons && `${det.persons} persons`].filter(Boolean).join(' · ') : null],
            ['Bill no.', det.bill_no], ['Created by', e.created_by_name], ['Approved by', e.approved_by_name], ['Description', e.description]]} />
        </div>
        <Files files={e.files} />
        {e.payments.length > 0 && (
          <div className="card"><div className="card-head"><h3>Payments</h3></div>
            <Table search={false} rows={e.payments} cols={[{ k: 'code', label: 'Voucher' }, { k: 'pay_date', label: 'Date', render: (r) => fdate(r.pay_date) }, { k: 'amount', label: 'Amount', money: true }, { k: 'account_name', label: 'From' }, { k: 'status', label: 'Status', render: (r) => <Badge s={r.status} /> }]} />
          </div>
        )}
      </div>
      {pay && <PaymentForm init={{ against_type: 'expense', against_id: e.id, against_label: `${e.code} · ${e.title}`, amount: r2(Number(e.total) - e.payments.filter((p: any) => p.status === 'completed').reduce((s: number, p: any) => s + Number(p.amount), 0)), party_id: e.vendor_party_id }} onClose={() => setPay(false)} onDone={() => { setPay(false); reload(); }} />}
      {edit && <ExpenseForm editId={e.id} init={{ ...e, details: e.details || {} }} onClose={() => setEdit(false)} onDone={() => { setEdit(false); reload(); }} />}
      {superEdit && <ExpenseForm superEdit editId={e.id} init={{ ...e, details: e.details || {} }} onClose={() => setSuperEdit(false)} onDone={() => { setSuperEdit(false); onClose(); }} />}
    </Drawer>
  );
}

export function Expenses({ view }: { view: 'expenses' | 'transport' | 'food' }) {
  const { can, query, nav, lookups } = useApp();
  const [cat, setCat] = useState('');
  const [status, setStatus] = useState('');
  const [pstatus, setPstatus] = useState('');
  const [creating, setCreating] = useState(query.get('new') === '1');
  const { data } = useApi<any[]>(`expenses${qs({ view, category: cat, status, payment_status: pstatus })}`, [view, cat, status, pstatus]);
  const open = query.get('open');
  const base = `/${view}`;
  const heading = view === 'transport' ? 'Transport' : view === 'food' ? 'Food Expenses' : 'Business Expenses';
  const sub = view === 'transport' ? 'Every business shipment and trip — including transport added from orders, events and influencer billing'
    : view === 'food' ? 'Business-related food costs, linked to the event, trip or meeting' : 'All expenses — operating costs and assets — with approvals and payment status';
  const total = (data || []).filter((e) => e.status === 'approved').reduce((s, e) => s + Number(e.total), 0);
  const unpaid = (data || []).filter((e) => e.status === 'approved').reduce((s, e) => s + Number(e.total) - Number(e.paid_amount), 0);
  return (
    <div>
      <PageHead title={heading} sub={sub}>
        {can(view, 'create') && <button className="btn primary" onClick={() => setCreating(true)}>+ {view === 'transport' ? 'Transport record' : view === 'food' ? 'Food expense' : 'Expense'}</button>}
      </PageHead>
      <div className="grid g3" style={{ marginBottom: 14 }}>
        <Stat label="Approved total" value={inr0(total)} />
        <Stat label="Still to pay" value={inr0(unpaid)} tone={unpaid > 0 ? 'neg' : ''} />
        <Stat label="Awaiting approval" value={(data || []).filter((e) => e.status === 'pending_approval').length} />
      </div>
      <div className="card">
        <Table rows={data} bulk={{ kind: 'expenses', name: view, importKind: 'expenses' }} exportSet={view} onRow={(r) => nav(`${base}?open=${r.id}`)}
          tools={<>
            {view === 'expenses' && <Select value={cat} onChange={setCat} options={(lookups?.expense_categories || []).map((c: any) => [c.name, c.name])} placeholder="All categories" />}
            <Select value={status} onChange={setStatus} options={[['draft', 'Draft'], ['pending_approval', 'Pending approval'], ['approved', 'Approved'], ['rejected', 'Rejected'], ['cancelled', 'Cancelled']]} placeholder="Any status" />
            <Select value={pstatus} onChange={setPstatus} options={[['unpaid', 'Unpaid'], ['partially_paid', 'Partially paid'], ['paid', 'Paid']]} placeholder="Any payment" />
          </>}
          cols={[
            { k: 'code', label: 'ID', render: (r) => <div><span className="mono">{r.code}</span><div className="small muted">{fdate(r.expense_date)}</div></div> },
            { k: 'title', label: 'Expense', render: (r) => <div><b>{r.title}</b><div className="small muted">{r.category}{r.related_label ? ` · ${r.related_label}` : ''}</div></div> },
            ...(view === 'transport' ? [{ k: 'route', label: 'Route', render: (r: any) => <div>{[r.details?.pickup, r.details?.destination].filter(Boolean).join(' → ') || '—'}<div className="small muted">{r.details?.transport_type} {r.details?.tracking ? '· #' + r.details.tracking : ''}</div></div> },
              { k: 'ds', label: 'Delivery', render: (r: any) => r.details?.delivery_status ? <Badge s={r.details.delivery_status} /> : '—' }] : []),
            ...(view === 'food' ? [{ k: 'persons', label: 'Persons', render: (r: any) => r.details?.persons || '—' }] : []),
            { k: 'vendor', label: 'Vendor', render: (r) => r.vendor || r.vendor_name || '—' },
            { k: 'total', label: 'Total', money: true, sum: true },
            { k: 'paid_amount', label: 'Paid', money: true, sum: true },
            { k: 'payment_status', label: 'Payment', render: (r) => <Badge s={r.payment_status} /> },
            { k: 'status', label: 'Status', render: (r) => <Badge s={r.status} /> },
          ]} />
      </div>
      {creating && <ExpenseForm init={view === 'transport' ? { category: 'Transport' } : view === 'food' ? { category: 'Food' } : {}} onClose={() => { setCreating(false); nav(base); }} onDone={(r: any) => { setCreating(false); nav(`${base}?open=${r.id}`); }} />}
      {open && <ExpenseDetail id={Number(open)} onClose={() => nav(base)} />}
    </div>
  );
}
