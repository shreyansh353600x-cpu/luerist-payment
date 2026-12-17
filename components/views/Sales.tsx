'use client';
import React, { useState } from 'react';
import { useApi, useApp, useAction, useAsk, post, PageHead, Table, Badge, Drawer, KV, inr, inr0, fdate, fdt, title, Field, Select, YesNo, AccountPicker, Loading, Stat, today, r2, qty, DocLinks, Seg, qs, ErrorBox, Modal, AddressInput, SuperActions, useSuperDelete } from '../ui';

const CHANNELS: [string, string][] = [['college_stall', 'College stall'], ['exhibition', 'Exhibition'], ['offline', 'Offline'], ['direct', 'Direct order'], ['wholesale', 'Wholesale'], ['website', 'Website'], ['other', 'Other']];

export function SalesList() {
  const { can, nav } = useApp();
  const [channel, setChannel] = useState('');
  const [pstatus, setPstatus] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const { data } = useApi<any[]>(`sales${qs({ channel, payment_status: pstatus, from, to })}`, [channel, pstatus, from, to]);
  const live = (data || []).filter((s) => s.status !== 'cancelled');
  const revenue = live.reduce((a, s) => a + Number(s.taxable_total), 0);
  const gross = live.reduce((a, s) => a + Number(s.total), 0);
  const due = live.reduce((a, s) => a + Number(s.total) - Number(s.received), 0);
  return (
    <div>
      <PageHead title="Sales & Revenue" sub="Stall, website, offline and wholesale sales — each sale updates stock, revenue, GST and cost of goods">
        {can('sales', 'create') && <button className="btn primary" onClick={() => nav('/sales/new')}>+ Record sale</button>}
      </PageHead>
      <div className="grid g4" style={{ marginBottom: 14 }}>
        <Stat hero label="Gross sales" value={inr0(gross)} sub={`${live.length} invoices`} />
        <Stat label="Net revenue (excl. GST)" value={inr0(revenue)} />
        <Stat label="Units sold" value={qty(live.reduce((a, s) => a + Number(s.units), 0))} />
        <Stat label="Payment pending" value={inr0(due)} tone={due > 0 ? 'neg' : ''} />
      </div>
      <div className="card">
        <Table rows={data} bulk={{ kind: 'sales', name: 'sales' }} exportSet="sales" exportQs={qs({ channel, from, to })} onRow={(r) => nav(`/sales/${r.id}`)}
          tools={<>
            <Select value={channel} onChange={setChannel} options={CHANNELS} placeholder="All channels" />
            <Select value={pstatus} onChange={setPstatus} options={[['pending', 'Pending'], ['partially_paid', 'Partially paid'], ['paid', 'Paid'], ['refund_due', 'Refund due'], ['refunded', 'Refunded']]} placeholder="Any payment" />
            <input type="date" value={from} onChange={(e) => setFrom(e.target.value)} title="From" />
            <input type="date" value={to} onChange={(e) => setTo(e.target.value)} title="To" />
          </>}
          cols={[
            { k: 'invoice_no', label: 'Invoice', render: (r) => <div><span className="mono">{r.invoice_no}</span><div className="small muted">{fdate(r.order_date)}</div></div> },
            { k: 'customer_name', label: 'Customer', render: (r) => <div>{r.customer_name}<div className="small muted">{r.customer_phone}</div></div> },
            { k: 'channel', label: 'Channel', render: (r) => <div>{title(r.channel)}{r.source_order_id && <div className="small muted">#{r.source_order_id}</div>}</div> },
            { k: 'units', label: 'Units', num: true, sum: true }, { k: 'taxable_total', label: 'Taxable', money: true, sum: true }, { k: 'tax_total', label: 'GST', money: true, sum: true }, { k: 'total', label: 'Total', money: true, sum: true },
            { k: 'payment_status', label: 'Payment', render: (r) => <Badge s={r.payment_status} /> }, { k: 'status', label: 'Order', render: (r) => <div><Badge s={r.status} /> {r.status !== 'cancelled' && <span className="small muted">{title(r.fulfilment_status)}</span>}</div> },
          ]} />
      </div>
    </div>
  );
}

export function SaleForm({ id }: { id?: number } = {}) {
  const { lookups, nav, can, query, toast } = useApp();
  const { run, busy } = useAction();
  const biz = lookups?.business || {};
  const { data: old } = useApi<any>(id ? `sales/${id}` : null, [id]);
  React.useEffect(() => {
    if (!old) return;
    const inclusive = old.items.every((i: any) => Math.abs(Number(i.qty) * Number(i.unit_price) - Number(i.discount) - Number(i.total)) < 0.05);
    setV({ channel: old.channel, order_date: old.order_date, location_id: old.location_id, customer_name: old.customer_name, customer_phone: old.customer_phone, customer_email: old.customer_email,
      customer_address: old.customer_address, customer_gstin: old.customer_gstin, place_of_supply: old.place_of_supply, source_order_id: old.source_order_id, shipping: old.shipping, notes: old.notes,
      payment_method: old.payment_method, prices_include_tax: inclusive, payment: { received: false }, stock_type: old.stock_type || 'any',
      items: old.items.map((i: any) => ({ product_id: i.product_id, qty: Number(i.qty) - Number(i.returned_qty || 0), unit_price: i.unit_price, discount: i.discount })).filter((i: any) => i.qty > 0) });
  }, [old]);
  const [v, setV] = useState<any>({ channel: 'college_stall', order_date: today(), prices_include_tax: true, place_of_supply: biz.state || 'Delhi', items: [{ product_id: '', qty: 1, unit_price: '', discount: 0 }], payment: { received: true, method: 'UPI' }, location_id: query.get('location') || undefined });
  const products: any[] = (lookups?.products || []).filter((p: any) => p.status === 'active');
  const locs: any[] = (lookups?.locations || []).filter((l: any) => ['warehouse', 'stall', 'event'].includes(l.type));
  const locId = v.location_id || locs.find((l) => l.type === 'warehouse')?.id;
  const { data: here } = useApi<any[]>(locId ? `stock?location_id=${locId}` : null, [locId]);
  const avail = (pid: any) => {
    const rows = (here || []).filter((r) => String(r.product_id) === String(pid) && !r.expired);
    const gst = rows.filter((r) => r.gst_billed).reduce((a, r) => a + Number(r.qty), 0);
    return { gst, plain: rows.filter((r) => !r.gst_billed).reduce((a, r) => a + Number(r.qty), 0) };
  };
  const setItem = (i: number, p: any) => setV({ ...v, items: v.items.map((x: any, j: number) => (j === i ? { ...x, ...p } : x)) });
  const lines = v.items.map((it: any) => {
    const p = products.find((x) => String(x.id) === String(it.product_id));
    const rate = Number(p?.gst_rate || 0);
    const gross = Number(it.qty || 0) * Number(it.unit_price || 0) - Number(it.discount || 0);
    const taxable = v.prices_include_tax ? gross / (1 + rate / 100) : gross;
    const tax = v.prices_include_tax ? gross - taxable : (taxable * rate) / 100;
    const maxDisc = Number(p?.max_discount || 0);
    const pct = Number(it.qty) * Number(it.unit_price) > 0 ? (Number(it.discount || 0) / (Number(it.qty) * Number(it.unit_price))) * 100 : 0;
    return { p, taxable: r2(taxable), tax: r2(tax), total: r2(taxable + tax), over: maxDisc > 0 && pct > maxDisc, pct };
  });
  const taxable = r2(lines.reduce((s: number, l: any) => s + l.taxable, 0));
  const tax = r2(lines.reduce((s: number, l: any) => s + l.tax, 0));
  const total = r2(taxable + tax + Number(v.shipping || 0));
  const save = async () => {
    if (!v.stock_type) { toast('Choose which stock this sale comes from: GST bill stock, without-GST stock, or any', true); return; }
    const body = { ...v, items: v.items.filter((i: any) => i.product_id), payment: !id && v.payment.received ? { ...v.payment, amount: v.payment.amount || total } : undefined };
    const r: any = await run(() => (id ? post(`sales/${id}/edit`, body) : post('sales', body)), id ? 'Sale corrected — invoice number kept' : 'Sale recorded');
    if (r) nav(`/sales/${r.id}`);
  };
  if (id && !old) return <Loading />;
  return (
    <div>
      <PageHead title={id ? `Edit ${old.invoice_no}` : 'Record sale'} crumbs={[['Sales', '/sales'], [id ? old.invoice_no : 'New']]}>
        <button className="btn" onClick={() => nav(id ? `/sales/${id}` : '/sales')}>Cancel</button>
        <button className="btn primary" disabled={busy} onClick={save}>{id ? 'Save changes' : 'Save & generate invoice'}</button>
      </PageHead>
      {id && <div className="warn-box" style={{ marginBottom: 12 }}>Saving reverses the old invoice (revenue, GST, stock and cost) and posts the corrected one with the same invoice number. Money already received stays with this sale.</div>}
      <div className="grid g3">
        <div className="stack span2">
          <div className="card card-pad">
            <div className="form three">
              <Field label="Sales channel"><Select value={v.channel} onChange={(x) => setV({ ...v, channel: x })} allowEmpty={false} options={CHANNELS} /></Field>
              <Field label="Sell from (stock location)" req><Select value={v.location_id} onChange={(x) => setV({ ...v, location_id: x })} options={locs.map((l) => [l.id, l.name])} placeholder="Main Warehouse" /></Field>
              <Field label="Which stock?" req hint="Stock bought on a GST bill vs without GST"><Seg opts={[['gst', 'GST bill'], ['non_gst', 'Without GST'], ['any', 'Any']]} on={v.stock_type || ''} set={(x) => setV({ ...v, stock_type: x })} /></Field>
              <Field label="Date"><input type="date" value={v.order_date} onChange={(e) => setV({ ...v, order_date: e.target.value })} /></Field>
              <Field label="Customer name"><input value={v.customer_name || ''} onChange={(e) => setV({ ...v, customer_name: e.target.value })} placeholder="Walk-in customer" /></Field>
              <Field label="Phone" hint="Repeat customers are matched by phone"><input value={v.customer_phone || ''} onChange={(e) => setV({ ...v, customer_phone: e.target.value })} /></Field>
              <Field label="Email"><input value={v.customer_email || ''} onChange={(e) => setV({ ...v, customer_email: e.target.value })} /></Field>
              <Field label="Address"><AddressInput value={v.customer_address || ''} onChange={(x) => setV({ ...v, customer_address: x })} /></Field>
              <Field label="Customer GSTIN (B2B)"><input value={v.customer_gstin || ''} onChange={(e) => setV({ ...v, customer_gstin: e.target.value.toUpperCase() })} /></Field>
              <Field label="Place of supply (state)"><input value={v.place_of_supply || ''} onChange={(e) => setV({ ...v, place_of_supply: e.target.value })} /></Field>
              {v.channel === 'website' && <Field label="Website order ID" hint="Prevents the same order being entered twice"><input value={v.source_order_id || ''} onChange={(e) => setV({ ...v, source_order_id: e.target.value })} /></Field>}
            </div>
          </div>
          <div className="card card-pad">
            <div className="row between"><h3 style={{ margin: 0 }}>Products</h3>
              <div className="row"><label className="check small"><input type="checkbox" checked={v.prices_include_tax} onChange={(e) => setV({ ...v, prices_include_tax: e.target.checked })} /> Prices include GST (MRP)</label>
                <button className="btn sm" onClick={() => setV({ ...v, items: [...v.items, { product_id: '', qty: 1, unit_price: '', discount: 0 }] })}>+ Add product</button></div>
            </div>
            <table className="lines mt">
              <thead><tr><th style={{ width: '40%' }}>Product / shade</th><th>Qty</th><th>Price</th><th>Discount ₹</th><th className="right">Taxable</th><th className="right">GST</th><th className="right">Total</th><th /></tr></thead>
              <tbody>
                {v.items.map((it: any, i: number) => (
                  <tr key={i}>
                    <td><select value={it.product_id} onChange={(e) => { const p = products.find((x) => String(x.id) === e.target.value); setItem(i, { product_id: e.target.value, unit_price: p ? p.selling_price || p.mrp : '' }); }}>
                      <option value="">Choose…</option>{products.map((p) => <option key={p.id} value={p.id}>{p.name}{p.shade ? ' – ' + p.shade : ''} · {p.sku}</option>)}</select>
                      {lines[i].over && <div className="small neg">Discount {lines[i].pct.toFixed(1)}% exceeds allowed {lines[i].p.max_discount}%</div>}
                      {it.product_id && (() => { const a = avail(it.product_id); const pick = v.stock_type === 'gst' ? a.gst : v.stock_type === 'non_gst' ? a.plain : a.gst + a.plain; return <div className={`small ${Number(it.qty) > pick ? 'neg' : 'muted'}`}>Here: {qty(a.gst)} with GST · {qty(a.plain)} without GST{Number(it.qty) > pick ? ' — not enough in the chosen stock' : ''}</div>; })()}</td>
                    <td><input type="number" value={it.qty} onChange={(e) => setItem(i, { qty: e.target.value })} /></td>
                    <td><input type="number" value={it.unit_price} onChange={(e) => setItem(i, { unit_price: e.target.value })} /></td>
                    <td><input type="number" value={it.discount} onChange={(e) => setItem(i, { discount: e.target.value })} /></td>
                    <td className="right" style={{ paddingTop: 12 }}>{inr(lines[i].taxable)}</td>
                    <td className="right" style={{ paddingTop: 12 }}>{inr(lines[i].tax)}</td>
                    <td className="right" style={{ paddingTop: 12, fontWeight: 700 }}>{inr(lines[i].total)}</td>
                    <td><button className="btn sm ghost" onClick={() => setV({ ...v, items: v.items.filter((_: any, j: number) => j !== i) })}>✕</button></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
        <div className="stack">
          <div className="card card-pad">
            <h3>Summary</h3>
            <div className="row between small"><span className="muted">Taxable value</span><span>{inr(taxable)}</span></div>
            <div className="row between small"><span className="muted">GST</span><span>{inr(tax)}</span></div>
            <Field label="Shipping charged"><input type="number" value={v.shipping || ''} onChange={(e) => setV({ ...v, shipping: e.target.value })} /></Field>
            <div className="row between mt"><b>Invoice total</b><b style={{ fontSize: 22, color: 'var(--brand)' }}>{inr(total)}</b></div>
          </div>
          {id ? <div className="card card-pad"><h3>Payment</h3><div className="small muted">Payments already recorded stay linked to this sale. Use “Receive payment” on the sale page for more.</div></div> : <div className="card card-pad">
            <h3>Payment</h3>
            <Field label="Payment received now?"><YesNo value={v.payment.received} onChange={(x) => setV({ ...v, payment: { ...v.payment, received: x } })} /></Field>
            {v.payment.received && (
              <div className="stack mt">
                <Field label="Received into" req><AccountPicker value={v.payment.account_id} onChange={(x) => setV({ ...v, payment: { ...v.payment, account_id: x } })} subtypes={['bank', 'cash', 'gateway', 'savings_wallet', 'other_money']} /></Field>
                <Field label="Method"><Select value={v.payment.method} onChange={(x) => setV({ ...v, payment: { ...v.payment, method: x }, payment_method: x })} options={[['UPI', 'UPI'], ['Cash', 'Cash'], ['Card', 'Card'], ['Bank transfer', 'Bank transfer'], ['Gateway', 'Payment gateway']]} /></Field>
                <Field label="Amount received" hint="Leave blank for full amount"><input type="number" value={v.payment.amount || ''} onChange={(e) => setV({ ...v, payment: { ...v.payment, amount: e.target.value } })} /></Field>
                <Field label="Reference"><input value={v.payment.reference || ''} onChange={(e) => setV({ ...v, payment: { ...v.payment, reference: e.target.value } })} /></Field>
              </div>
            )}
          </div>}
          <div className="card card-pad"><Field label="Notes"><textarea value={v.notes || ''} onChange={(e) => setV({ ...v, notes: e.target.value })} /></Field></div>
        </div>
      </div>
    </div>
  );
}

export function SaleDetail({ id }: { id: number }) {
  const { can, nav } = useApp();
  const del = useSuperDelete();
  const { data: s, reload, error } = useApi<any>(`sales/${id}`, [id]);
  const { run, busy } = useAction();
  const [pay, setPay] = useState<any>(null);
  const [cancel, setCancel] = useState<any>(null);
  const [ret, setRet] = useState<any>(null);
  if (error) return <ErrorBox error={error} />;
  if (!s) return <Loading />;
  const returnable = s.items.filter((i: any) => Number(i.qty) - Number(i.returned_qty || 0) > 0);
  const retValue = ret ? r2(ret.items.reduce((t: number, x: any) => { const it = s.items.find((i: any) => i.id === x.sales_item_id); return t + (it ? (Number(it.total) / Number(it.qty)) * Number(x.qty || 0) : 0); }, 0)) : 0;
  return (
    <div>
      <PageHead title={s.invoice_no} crumbs={[['Sales', '/sales'], [s.invoice_no]]} sub={`${title(s.channel)} · ${fdate(s.order_date)} · ${s.location_name}${s.stock_type === 'gst' ? ' · from GST bill stock' : s.stock_type === 'non_gst' ? ' · from without-GST stock' : ''}`}>
        <Badge s={s.status} /><Badge s={s.payment_status} />
        <DocLinks type="sales-invoice" id={s.id} label="Invoice PDF" />
        {s.status !== 'cancelled' && s.balance > 0.5 && can('sales', 'edit') && <button className="btn primary" onClick={() => setPay({ amount: s.balance, pay_date: today() })}>Receive payment</button>}
        {s.status !== 'cancelled' && can('sales', 'cancel') && returnable.length > 0 && <button className="btn" onClick={() => setRet({ condition: 'restock', date: today(), items: returnable.map((i: any) => ({ sales_item_id: i.id, qty: '' })), refund_now: s.received > 0 })}>Return some items</button>}
        {s.status !== 'cancelled' && can('sales', 'cancel') && <button className="btn danger" onClick={() => setCancel({ restock: true, refund: s.received > 0 ? { amount: s.received } : null })}>Cancel whole sale</button>}
        <SuperActions onEdit={s.status !== 'cancelled' ? () => nav(`/sales/${id}/edit`) : undefined} onDelete={async () => { if (await del(`sales/${id}`, s.invoice_no, 'Revenue, GST, cost and stock are reversed, any money received for it is reversed too, and the invoice disappears.')) nav('/sales'); }} />
      </PageHead>
      <div className="grid g4">
        <Stat hero label="Invoice total" value={inr(s.total)} sub={`Taxable ${inr(s.taxable_total)} + GST ${inr(s.tax_total)}`} />
        <Stat label="Received" value={inr(s.received)} />
        <Stat label="Balance" value={inr(s.balance)} tone={s.balance > 0.5 ? 'neg' : ''} />
        <Stat label="Fulfilment" value={<span style={{ fontSize: 15 }}>{title(s.fulfilment_status)}</span>} sub={s.status !== 'cancelled' && can('sales', 'edit') ? (
          <select className="input" style={{ padding: '3px 6px', marginTop: 6 }} value="" onChange={async (e) => { const st = e.target.value; if (st && (await run(() => post(`sales/${id}/fulfilment`, { status: st }), 'Updated'))) reload(); }}>
            <option value="">Update…</option>{['processing', 'packed', 'shipped', 'delivered'].map((x) => <option key={x} value={x}>{title(x)}</option>)}
          </select>) : undefined} />
      </div>
      <div className="grid g3 mt">
        <div className="card span2">
          <div className="card-head"><h3>Items</h3></div>
          <Table search={false} rows={s.items} cols={[
            { k: 'name', label: 'Product', render: (i) => <div><b>{i.name}</b>{i.shade && ` – ${i.shade}`}<div className="small muted">{i.sku} · batches {(i.batches || []).map((b: any) => `${b.batch_no}×${b.qty}`).join(', ')}</div></div> },
            { k: 'qty', label: 'Qty', num: true, sum: true }, ...(s.items.some((i: any) => Number(i.returned_qty) > 0) ? [{ k: 'returned_qty', label: 'Returned', num: true, sum: true }] : []), { k: 'unit_price', label: 'Price', money: true }, { k: 'discount', label: 'Disc.', money: true },
            { k: 'taxable', label: 'Taxable', money: true, sum: true }, { k: 'tax', label: 'GST', money: true, sum: true }, { k: 'total', label: 'Total', money: true, sum: true },
            ...(can('ledger', 'view') ? [{ k: 'cost', label: 'Cost', money: true, sum: true }] : []),
          ]} />
        </div>
        <div className="card card-pad">
          <h3>Customer</h3>
          <KV items={[['Name', s.customer_name], ['Phone', s.customer_phone], ['Email', s.customer_email], ['Address', s.customer_address], ['GSTIN', s.customer_gstin], ['Place of supply', s.place_of_supply], ['Source order', s.source_order_id], ['Created by', s.created_by_name], ['Ledger txn', s.txn_no], ['Notes', s.notes]]} />
        </div>
      </div>
      <div className="card mt">
        <div className="card-head"><h3>Payments & refunds</h3></div>
        <Table search={false} rows={s.payments} cols={[{ k: 'code', label: 'Voucher', render: (r) => <span className="mono">{r.code}</span> }, { k: 'pay_date', label: 'Date', render: (r) => fdate(r.pay_date) }, { k: 'direction', label: '', render: (r) => <Badge s={r.direction}>{r.direction === 'in' ? 'Received' : 'Refund'}</Badge> }, { k: 'amount', label: 'Amount', money: true }, { k: 'account_name', label: 'Account' }, { k: 'mode', label: 'Mode' }, { k: 'reference', label: 'Ref' }, { k: 'status', label: 'Status', render: (r) => <Badge s={r.status} /> }, { k: 'x', label: '', render: (r) => r.status === 'completed' && <a className="btn sm" href={`/api/pdf/${r.direction === 'in' ? 'receipt' : 'payment'}-voucher/${r.id}`} target="_blank" rel="noreferrer">Voucher</a> }]} empty={<div className="empty">No payments</div>} />
      </div>
      {pay && (
        <Modal title="Receive payment" onClose={() => setPay(null)} foot={<><button className="btn" onClick={() => setPay(null)}>Cancel</button><button className="btn primary" disabled={busy} onClick={async () => { if (await run(() => post(`sales/${id}/payment`, pay), 'Payment received')) { setPay(null); reload(); } }}>Save</button></>}>
          <div className="form" style={{ gridTemplateColumns: '1fr 1fr' }}>
            <Field label="Amount"><input type="number" value={pay.amount} onChange={(e) => setPay({ ...pay, amount: e.target.value })} /></Field>
            <Field label="Date"><input type="date" value={pay.pay_date} onChange={(e) => setPay({ ...pay, pay_date: e.target.value })} /></Field>
            <Field label="Into account" full><AccountPicker value={pay.account_id} onChange={(x) => setPay({ ...pay, account_id: x })} /></Field>
            <Field label="Mode"><Select value={pay.mode} onChange={(x) => setPay({ ...pay, mode: x })} options={[['UPI', 'UPI'], ['Cash', 'Cash'], ['Card', 'Card'], ['Bank transfer', 'Bank transfer']]} /></Field>
            <Field label="Reference"><input value={pay.reference || ''} onChange={(e) => setPay({ ...pay, reference: e.target.value })} /></Field>
          </div>
        </Modal>
      )}
      {ret && (
        <Modal title={`Return items · ${s.invoice_no}`} onClose={() => setRet(null)} foot={<><button className="btn" onClick={() => setRet(null)}>Back</button><button className="btn primary" disabled={busy || !ret.reason || retValue <= 0} onClick={async () => {
          const body = { reason: ret.reason, date: ret.date, condition: ret.condition, items: ret.items.filter((x: any) => Number(x.qty) > 0), refund: ret.refund_now ? { amount: ret.refund_amount ?? retValue, account_id: ret.account_id, mode: ret.mode, reference: ret.reference } : null };
          if (await run(() => post(`sales/${id}/return`, body), 'Return recorded — revenue, GST, stock and cost adjusted')) { setRet(null); reload(); }
        }}>Record return</button></>}>
          <div className="form" style={{ gridTemplateColumns: '1fr' }}>
            {returnable.map((i: any) => {
              const row = ret.items.find((x: any) => x.sales_item_id === i.id);
              return (
                <div key={i.id} className="row between">
                  <div><b>{i.name}</b>{i.shade && ` – ${i.shade}`}<div className="small muted">Sold {qty(i.qty)}{Number(i.returned_qty) ? ` · already returned ${qty(i.returned_qty)}` : ''} · {inr(Number(i.total) / Number(i.qty))} each</div></div>
                  <input type="number" min={0} max={Number(i.qty) - Number(i.returned_qty || 0)} style={{ width: 90 }} placeholder="0" value={row.qty} onChange={(e) => setRet({ ...ret, items: ret.items.map((x: any) => (x.sales_item_id === i.id ? { ...x, qty: e.target.value } : x)) })} />
                </div>
              );
            })}
            <Field label="Reason" req><input value={ret.reason || ''} onChange={(e) => setRet({ ...ret, reason: e.target.value })} placeholder="Wrong shade / damaged in transit / customer changed mind" /></Field>
            <Field label="Returned goods go to"><Seg opts={[['restock', 'Sellable stock'], ['returns', 'Returns area (inspect)'], ['damaged', 'Damaged — not resellable']]} on={ret.condition} set={(x) => setRet({ ...ret, condition: x })} /></Field>
            <Field label="Date"><input type="date" value={ret.date} onChange={(e) => setRet({ ...ret, date: e.target.value })} /></Field>
            <div className="info-box small">Return value {inr(retValue)} (incl. GST)</div>
            <Field label="Refund money now?"><YesNo value={!!ret.refund_now} onChange={(x) => setRet({ ...ret, refund_now: x })} /></Field>
            {ret.refund_now && <>
              <Field label="Refund amount"><input type="number" value={ret.refund_amount ?? retValue} onChange={(e) => setRet({ ...ret, refund_amount: e.target.value })} /></Field>
              <Field label="Refund from" req><AccountPicker value={ret.account_id} onChange={(x) => setRet({ ...ret, account_id: x })} /></Field>
              <Field label="Mode"><Select value={ret.mode} onChange={(x) => setRet({ ...ret, mode: x })} options={[['UPI', 'UPI'], ['Cash', 'Cash'], ['Bank transfer', 'Bank transfer']]} /></Field>
              <Field label="Reference"><input value={ret.reference || ''} onChange={(e) => setRet({ ...ret, reference: e.target.value })} /></Field>
            </>}
          </div>
        </Modal>
      )}
      {cancel && (
        <Modal title={`Cancel ${s.invoice_no}`} onClose={() => setCancel(null)} foot={<><button className="btn" onClick={() => setCancel(null)}>Back</button><button className="btn danger" disabled={busy || !cancel.reason} onClick={async () => { if (await run(() => post(`sales/${id}/cancel`, cancel), 'Sale cancelled — revenue, GST, stock and cost reversed')) { setCancel(null); reload(); } }}>Cancel sale</button></>}>
          <div className="form" style={{ gridTemplateColumns: '1fr' }}>
            <Field label="Reason" req><textarea value={cancel.reason || ''} onChange={(e) => setCancel({ ...cancel, reason: e.target.value })} /></Field>
            <Field label="Goods"><Seg opts={[['restock', 'Back to sellable stock'], ['returns', 'To returns area for inspection']]} on={cancel.restock ? 'restock' : 'returns'} set={(x) => setCancel({ ...cancel, restock: x === 'restock' })} /></Field>
            {s.received > 0 && (<>
              <Field label="Refund now?"><YesNo value={!!cancel.refund} onChange={(x) => setCancel({ ...cancel, refund: x ? { amount: s.received } : null })} /></Field>
              {cancel.refund && <>
                <Field label="Refund amount"><input type="number" value={cancel.refund.amount} onChange={(e) => setCancel({ ...cancel, refund: { ...cancel.refund, amount: e.target.value } })} /></Field>
                <Field label="Refund from"><AccountPicker value={cancel.refund.account_id} onChange={(x) => setCancel({ ...cancel, refund: { ...cancel.refund, account_id: x } })} /></Field>
                <Field label="Reference"><input value={cancel.refund.reference || ''} onChange={(e) => setCancel({ ...cancel, refund: { ...cancel.refund, reference: e.target.value } })} /></Field>
              </>}
            </>)}
          </div>
        </Modal>
      )}
    </div>
  );
}
