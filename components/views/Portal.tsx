'use client';
import React, { useState } from 'react';
import { useApi, useApp, useAction, useAsk, post, PageHead, Table, Badge, Drawer, KV, inr, inr0, fdate, fdt, title, Field, Select, Loading, Stat, today, FileField, Seg, Modal, ErrorBox, Tabs } from '../ui';

export function Portal() {
  const { me, nav } = useApp();
  const { data, reload, error } = useApi<any>('portal');
  const [submit, setSubmit] = useState<any>(null);
  const [fund, setFund] = useState<any>(null);
  const { run, busy } = useAction();
  if (error) return <ErrorBox error={error} />;
  if (!data) return <Loading />;
  const p = data.party;
  const isParty = !!data.orders;
  const w = data.wallet;
  return (
    <div>
      <PageHead title={`Welcome, ${me.user.full_name.split(' ')[0]}`} sub={`${p.name} · ${p.code}`}>
        {w && <button className="btn" onClick={() => setFund({ amount: '', purpose: '' })}>Request funds</button>}
      </PageHead>
      {isParty && (
        <>
          <div className="grid g4">
            <Stat hero label="Total order value" value={inr0(data.totals.order_value)} sub={`${data.totals.active_orders} active orders`} />
            <Stat label="Payment received" value={inr0(data.totals.received)} />
            <Stat label="Pending payment" value={inr0(data.totals.pending)} tone={data.totals.pending > 0 ? 'neg' : ''} />
            <Stat label="Orders" value={data.orders.length} />
          </div>
          <div className="card mt">
            <div className="card-head"><h3>Your orders from LUÉRIST</h3></div>
            <Table rows={data.orders} onRow={(r) => nav(`/portal/orders/${r.id}`)} cols={[
              { k: 'code', label: 'Order', render: (r) => <span className="mono">{r.code}</span> }, { k: 'order_date', label: 'Date', render: (r) => fdate(r.order_date) },
              { k: 'total_qty', label: 'Qty', num: true }, { k: 'total', label: 'Value', money: true, sum: true }, { k: 'paid', label: 'Paid to you', money: true, sum: true },
              { k: 'expected_delivery', label: 'Delivery by', render: (r) => fdate(r.expected_delivery) }, { k: 'status', label: 'Status', render: (r) => <Badge s={r.status} /> },
            ]} empty={<div className="empty"><b>No orders yet</b>Approved orders from LUÉRIST appear here.</div>} />
          </div>
          {data.materials && <MaterialsCard m={data.materials} portal />}
          <div className="card mt">
            <div className="card-head"><h3>Payments received</h3></div>
            <Table search={false} rows={data.payments} cols={[{ k: 'code', label: 'Voucher', render: (r) => <span className="mono">{r.code}</span> }, { k: 'pay_date', label: 'Date', render: (r) => fdate(r.pay_date) }, { k: 'order_code', label: 'Order' }, { k: 'amount', label: 'Amount', money: true, sum: true }, { k: 'mode', label: 'Mode' }, { k: 'reference', label: 'Reference' }, { k: 'x', label: '', render: (r) => <a className="btn sm" href={`/api/pdf/payment-voucher/${r.id}`} target="_blank" rel="noreferrer">Voucher</a> }]} empty={<div className="empty">No payments yet</div>} />
          </div>
        </>
      )}
      {w && (
        <>
          <div className="grid g4 mt">
            <Stat hero label="Wallet balance" value={inr0(w.balance)} sub={w.payment_limit ? `Authorized limit ${inr0(w.payment_limit)}` : undefined} />
            <Stat label="Received from LUÉRIST" value={inr0(w.received)} />
            <Stat label="Paid out" value={inr0(w.paid)} />
            <Stat label="LUÉRIST owes you" value={inr0(w.reimbursable)} sub="Business costs paid from your own money" />
          </div>
          <div className="card mt">
            <div className="card-head"><h3>Payment requests assigned to you</h3></div>
            <Table search={false} rows={w.requests} cols={[
              { k: 'code', label: 'Request', render: (r) => <span className="mono">{r.code}</span> }, { k: 'party_name', label: 'Pay to', render: (r) => <div>{r.party_name || '—'}<div className="small muted">{r.order_code || r.purpose}</div></div> },
              { k: 'amount', label: 'Amount', money: true }, { k: 'status', label: 'Status', render: (r) => <Badge s={r.status === 'approved' ? 'pending' : r.status}>{r.status === 'approved' ? 'To pay' : title(r.status)}</Badge> },
              { k: 'x', label: '', render: (r) => r.status === 'approved' ? <button className="btn sm primary" onClick={() => setSubmit({ id: r.id, amount: r.amount, to: r.party_name, paid_from: Number(w.balance) >= Number(r.amount) ? 'wallet' : 'personal', pay_date: today() })}>I’ve paid this</button> : r.status === 'completed' ? <a className="btn sm" href={`/api/pdf/payment-voucher/${r.id}`} target="_blank" rel="noreferrer">Voucher</a> : null },
            ]} empty={<div className="empty">No payment requests</div>} />
          </div>
          <div className="grid g2 mt">
            <div className="card"><div className="card-head"><h3>Wallet transactions</h3></div>
              <Table search={false} rows={w.transactions} cols={[{ k: 'entry_date', label: 'Date', render: (r) => fdate(r.entry_date) }, { k: 'narration', label: 'Details' }, { k: 'debit', label: 'In', money: true }, { k: 'credit', label: 'Out', money: true }]} />
            </div>
            <div className="card"><div className="card-head"><h3>Fund requests</h3></div>
              <Table search={false} rows={w.fund_requests} cols={[{ k: 'created_at', label: 'Date', render: (r) => fdate(r.created_at) }, { k: 'amount', label: 'Amount', money: true }, { k: 'description', label: 'Purpose' }, { k: 'status', label: 'Status', render: (r) => <Badge s={r.status} /> }]} empty={<div className="empty">None</div>} />
            </div>
          </div>
        </>
      )}
      {submit && (
        <Drawer title={`Payment to ${submit.to}`} sub={inr(submit.amount)} onClose={() => setSubmit(null)} foot={<><button className="btn" onClick={() => setSubmit(null)}>Cancel</button><button className="btn primary" disabled={busy} onClick={async () => { if (await run(() => post(`portal/payments/${submit.id}/submit`, submit), 'Submitted — finance will verify it')) { setSubmit(null); reload(); } }}>Submit proof</button></>}>
          <div className="form">
            <Field label="Paid from" full><Seg opts={[['wallet', `My LUÉRIST wallet (${inr0(w.balance)})`], ['personal', 'My own money (reimburse me)']]} on={submit.paid_from} set={(x) => setSubmit({ ...submit, paid_from: x })} /></Field>
            {submit.paid_from === 'wallet' && Number(w.balance) < Number(submit.amount) && <div className="warn-box full">Your wallet doesn’t have enough. Request funds or choose “my own money”.</div>}
            <Field label="Payment date"><input type="date" value={submit.pay_date} onChange={(e) => setSubmit({ ...submit, pay_date: e.target.value })} /></Field>
            <Field label="Mode"><Select value={submit.mode} onChange={(x) => setSubmit({ ...submit, mode: x })} options={[['UPI', 'UPI'], ['NEFT', 'NEFT'], ['IMPS', 'IMPS'], ['Cash', 'Cash'], ['Cheque', 'Cheque']]} /></Field>
            <Field label="UTR / transaction reference" req><input value={submit.reference || ''} onChange={(e) => setSubmit({ ...submit, reference: e.target.value })} /></Field>
            <Field label="Payment proof (screenshot / receipt)"><FileField value={submit.proof_file_id} onChange={(id) => setSubmit({ ...submit, proof_file_id: id })} module="payments" /></Field>
            <Field label="Remarks" full><textarea value={submit.remarks || ''} onChange={(e) => setSubmit({ ...submit, remarks: e.target.value })} /></Field>
          </div>
        </Drawer>
      )}
      {fund && (
        <Modal title="Request funds" onClose={() => setFund(null)} foot={<><button className="btn" onClick={() => setFund(null)}>Cancel</button><button className="btn primary" disabled={busy} onClick={async () => { if (await run(() => post('portal/fund-request', fund), 'Request sent')) { setFund(null); reload(); } }}>Send request</button></>}>
          <div className="form" style={{ gridTemplateColumns: '1fr' }}>
            <Field label="Amount"><input type="number" value={fund.amount} onChange={(e) => setFund({ ...fund, amount: e.target.value })} /></Field>
            <Field label="Purpose"><textarea value={fund.purpose} onChange={(e) => setFund({ ...fund, purpose: e.target.value })} /></Field>
          </div>
        </Modal>
      )}
    </div>
  );
}

export function PortalOrder({ id }: { id: number }) {
  const { nav } = useApp();
  const { data: po, reload, error } = useApi<any>(`portal/orders/${id}`, [id]);
  const { run, busy } = useAction();
  const ask = useAsk();
  const [cr, setCr] = useState<any>(null);
  if (error) return <ErrorBox error={error} />;
  if (!po) return <Loading />;
  const setStatus = async (st: string) => {
    const note = ['delayed', 'rejected_by_party'].includes(st) ? await ask({ title: title(st), label: 'Please explain', required: true }) : await ask({ title: `Mark as ${title(st)}?`, label: 'Note (optional)' });
    if (note === null) return;
    if (await run(() => post(`portal/orders/${id}/status`, { status: st, note }), 'Status updated — LUÉRIST has been notified')) reload();
  };
  return (
    <div>
      <PageHead title={po.code} crumbs={[['My orders', '/portal'], [po.code]]} sub={`Ordered ${fdate(po.order_date)} · deliver by ${fdate(po.expected_delivery)}`}>
        <Badge s={po.status} />
        <a className="btn" href={`/api/pdf/purchase-order/${po.id}`} target="_blank" rel="noreferrer">Order PDF</a>
      </PageHead>
      {po.can_party_set.length > 0 && (
        <div className="card card-pad" style={{ marginBottom: 14 }}>
          <div className="row"><b>Update production status:</b>{po.can_party_set.map((s: string) => <button key={s} className={`btn sm ${['accepted', 'dispatched'].includes(s) ? 'primary' : ''}`} disabled={busy} onClick={() => setStatus(s)}>{title(s)}</button>)}</div>
        </div>
      )}
      <div className="grid g4">
        <Stat hero label="Order value" value={inr0(po.total)} sub={po.gst_applicable ? `incl. GST ${inr0(po.gst_amount)}` : undefined} />
        <Stat label="Advance agreed" value={inr0(po.advance_amount)} />
        <Stat label="Received" value={inr0(po.paid)} />
        <Stat label="Pending" value={inr0(po.pending)} sub={po.payment_due_date ? `Due ${fdate(po.payment_due_date)}` : undefined} />
      </div>
      <div className="grid g3 mt">
        <div className="card span2">
          <div className="card-head"><h3>Items</h3><span className="small muted">🔒 Approved price & quantity</span></div>
          <Table search={false} rows={po.items} cols={[{ k: 'product_name', label: 'Product', render: (i) => <div><b>{i.product_name}</b>{i.shade ? ' – ' + i.shade : ''}<ComponentsNote item={i} /></div> }, { k: 'quantity', label: 'Qty', num: true, sum: true }, ...(po.items.some((i: any) => i.gst_qty !== null && i.gst_qty !== undefined) ? [{ k: 'gst_qty', label: 'On GST bill', num: true, sum: true }] : []), { k: 'unit_price', label: 'Rate', money: true }, { k: 'amount', label: 'Amount', money: true, sum: true }, { k: 'accepted_qty', label: 'Received by LUÉRIST', num: true }]} />
          <OrderCharges po={po} />
          {!['completed', 'cancelled'].includes(po.status) && <div style={{ padding: 12 }}><button className="btn sm" onClick={() => setCr({ reason: '', items: po.items.map((i: any) => ({ id: i.id, quantity: i.quantity, unit_price: i.unit_price, name: `${i.product_name}${i.shade ? ' – ' + i.shade : ''}` })) })}>Request a change</button></div>}
        </div>
        <div className="card card-pad">
          <h3>Timeline</h3>
          <ul className="timeline">{[...po.history].reverse().map((h: any) => <li key={h.id}><Badge s={h.status} /> <span className="small muted">{fdt(h.created_at)}</span>{h.note && <div className="small">{h.note}</div>}</li>)}</ul>
        </div>
      </div>
      {po.materials_status && <MaterialsCard m={po.materials_status} portal title="Our materials for this order" />}
      <div className="grid g2 mt">
        <div className="card card-pad"><h3>Order terms</h3><KV items={[['Deliver to', po.delivery_location], ['Transport by', title(po.transport_responsibility)], ['Payment terms', po.payment_terms], ['Special conditions', po.special_conditions], ['Materials', (po.materials || []).filter((m: any) => m.provider !== 'not_required').map((m: any) => `${m.material}: ${title(m.provider)}`).join(' · ')]]} /></div>
        <div className="card"><div className="card-head"><h3>Payments</h3></div><Table search={false} rows={po.payments} cols={[{ k: 'code', label: 'Voucher' }, { k: 'pay_date', label: 'Date', render: (r) => fdate(r.pay_date) }, { k: 'amount', label: 'Amount', money: true, sum: true }, { k: 'reference', label: 'Ref' }]} empty={<div className="empty">No payments yet</div>} /></div>
      </div>
      {cr && (
        <Drawer title="Request a change" onClose={() => setCr(null)} foot={<><button className="btn" onClick={() => setCr(null)}>Cancel</button><button className="btn primary" disabled={busy || !cr.reason} onClick={async () => { if (await run(() => post(`portal/orders/${id}/change_request`, { reason: cr.reason, changes: { items: cr.items, expected_delivery: cr.expected_delivery } }), 'Change request sent to LUÉRIST')) { setCr(null); reload(); } }}>Send request</button></>}>
          <div className="info-box">Changes to price, quantity or dates apply only after LUÉRIST approves them.</div>
          <table className="lines mt"><thead><tr><th>Item</th><th>Qty</th><th>Rate</th></tr></thead><tbody>
            {cr.items.map((it: any, i: number) => <tr key={it.id}><td style={{ paddingTop: 10 }}>{it.name}</td><td><input type="number" value={it.quantity} onChange={(e) => setCr({ ...cr, items: cr.items.map((x: any, j: number) => (j === i ? { ...x, quantity: e.target.value } : x)) })} /></td><td><input type="number" value={it.unit_price} onChange={(e) => setCr({ ...cr, items: cr.items.map((x: any, j: number) => (j === i ? { ...x, unit_price: e.target.value } : x)) })} /></td></tr>)}
          </tbody></table>
          <div className="form mt">
            <Field label="New delivery date"><input type="date" value={cr.expected_delivery || ''} onChange={(e) => setCr({ ...cr, expected_delivery: e.target.value })} /></Field>
            <Field label="Reason" req full><textarea value={cr.reason} onChange={(e) => setCr({ ...cr, reason: e.target.value })} /></Field>
          </div>
        </Drawer>
      )}
    </div>
  );
}

/** "Uses 1 × Lip Gloss Tube 6 ml (from LUÉRIST)" under an order line. */
export function ComponentsNote({ item }: { item: any }) {
  const comps = (item.components || []).filter((c: any) => c.qty > 0);
  if (!comps.length) return null;
  return <div className="small muted">Uses {comps.map((c: any) => `${c.qty} × ${c.name || 'material'}${c.shade ? ' – ' + c.shade : ''}`).join(', ')} supplied by LUÉRIST</div>;
}

/** Extra charges, shipping and GST of an order, shown under its items. */
export function OrderCharges({ po }: { po: any }) {
  const rows: [string, number][] = [];
  for (const x of po.extra_charges || []) rows.push([x.label, Number(x.amount)]);
  if (Number(po.shipping_charges) > 0) rows.push(['Shipping', Number(po.shipping_charges)]);
  const pcs = (po.items || []).filter((i: any) => i.gst_qty !== null && i.gst_qty !== undefined);
  const pcsTxt = pcs.length ? ` (${pcs.reduce((a: number, i: any) => a + Number(i.gst_qty), 0).toLocaleString('en-IN')} pcs)` : '';
  if (po.gst_applicable) rows.push([`GST @ ${Number(po.gst_rate)}%${po.gst_taxable !== null && po.gst_taxable !== undefined ? ` on ${inr0(po.gst_taxable)}${pcsTxt}` : ''}`, Number(po.gst_amount)]);
  if (!rows.length) return null;
  return (
    <div style={{ padding: '8px 14px 12px' }}>
      {rows.map(([l, a], i) => <div key={i} className="row between small"><span className="muted">{l}</span><span>{inr(a)}</span></div>)}
      <div className="row between"><b>Order total</b><b>{inr(po.total)}</b></div>
    </div>
  );
}

/** LUÉRIST stock kept at a manufacturer's / printer's site: quantities only. */
export function MaterialsCard({ m, portal, title: heading }: { m: any; portal?: boolean; title?: string }) {
  const n = (x: any) => Number(x || 0).toLocaleString('en-IN');
  return (
    <div className="card mt">
      <div className="card-head">
        <h3>{heading || (portal ? 'Materials from LUÉRIST with you' : 'Our materials at this site')}</h3>
        <span className="small muted">{m.sites.length ? m.sites.map((s: any) => s.name).join(', ') : 'No location linked yet'}</span>
      </div>
      <Table search={false} rows={m.items} cols={[
        { k: 'name', label: 'Item', render: (r) => <div><b>{r.name}</b>{r.shade ? ' – ' + r.shade : ''}<div className="small muted">{[r.size, r.sku].filter(Boolean).join(' · ')}</div></div> },
        { k: 'received', label: portal ? 'Sent to you' : 'Sent there', num: true, sum: true },
        { k: 'used', label: 'Used in deliveries', num: true, sum: true },
        { k: 'moved_out', label: 'Moved out', num: true, sum: true },
        { k: 'in_hand', label: portal ? 'With you now' : 'There now', num: true, sum: true },
        { k: 'needed', label: 'Needed for open orders', num: true, sum: true },
        { k: 'spare', label: 'Extra / short', render: (r) => <span className={r.spare < 0 ? 'neg' : 'pos'} style={{ fontWeight: 600 }}>{r.spare < 0 ? `Short ${n(-r.spare)}` : `Extra ${n(r.spare)}`}</span> },
      ]} empty={<div className="empty">No materials recorded</div>} />
      {portal && <div className="small muted" style={{ padding: '8px 14px' }}>These belong to LUÉRIST. When you deliver finished goods, the materials used are deducted automatically. Please tell LUÉRIST if any count is different.</div>}
    </div>
  );
}
