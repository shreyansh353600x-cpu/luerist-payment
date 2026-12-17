'use client';
import React, { useEffect, useState } from 'react';
import { useApi, useApp, useAction, useAsk, post, patch, get, PageHead, Table, Badge, Drawer, KV, inr, inr0, fdate, fdt, title, Field, Select, YesNo, PartyPicker, FileField, Files, Loading, Stat, today, r2, qty, DocLinks, Seg, qs, ErrorBox, Modal, AddressInput, SuperActions, useSuperDelete } from '../ui';
import { PaymentForm } from './Finance';
import { ExpenseForm } from './Expenses';
import { ComponentsNote, OrderCharges, MaterialsCard } from './Portal';

const MATERIALS = ['Product Formula', 'Raw Materials', 'Active Ingredients', 'Preservatives', 'Fragrance', 'Containers', 'Bottles', 'Tubes', 'Pumps', 'Caps', 'Applicators', 'Inner Seals', 'Labels', 'Sticker Labels', 'Screen Printing', 'Digital Printing', 'UV Printing', 'Heat Transfer Printing', 'Shrink Sleeves', 'Monocartons', 'Outer Cartons', 'Master Cartons', 'Packaging Inserts', 'Sealing', 'Product Filling', 'Batch Coding', 'Packaging', 'Transportation'];
const PROVIDERS: [string, string][] = [['manufacturer', 'Manufacturer'], ['luerist', 'LUÉRIST'], ['third_party', 'Third-party supplier'], ['not_required', 'Not required']];
const COST_PARTS: [string, string][] = [['manufacturing', 'Manufacturing'], ['raw_material', 'Raw material'], ['container', 'Container'], ['printing', 'Printing'], ['monocarton', 'Monocarton'], ['packaging', 'Packaging'], ['additional', 'Additional']];
const STATUS_OPTS = ['sent', 'accepted', 'manufacturing_started', 'in_production', 'production_completed', 'ready_for_dispatch', 'partially_dispatched', 'dispatched', 'verification_pending', 'completed', 'on_hold', 'delayed', 'cancelled'];

export function POList() {
  const { can, nav, query } = useApp();
  const [type, setType] = useState('');
  const [status, setStatus] = useState(query.get('status') || '');
  const late = query.get('late') === '1';
  const { data } = useApi<any[]>(`purchase-orders${qs({ order_type: type, status })}`, [type, status]);
  const rows = (data || []).filter((r) => !late || r.is_late || r.status === 'delayed');
  return (
    <div>
      <PageHead title="Manufacturing & Purchase Orders" sub="Orders go live in the manufacturer’s or supplier’s portal only after approval">
        {can('purchase_orders', 'create') && <>
          <button className="btn" onClick={() => nav('/purchase-orders/new?type=supply')}>+ Supplier order</button>
          <button className="btn primary" onClick={() => nav('/purchase-orders/new?type=manufacturing')}>+ Manufacturing order</button>
        </>}
      </PageHead>
      <div className="card">
        <Table rows={data ? rows : null} bulk={{ kind: 'purchase_orders', name: 'orders' }} exportSet="purchase_orders" onRow={(r) => nav(`/purchase-orders/${r.id}`)}
          tools={<>
            <Select value={type} onChange={setType} options={[['manufacturing', 'Manufacturing'], ['supply', 'Supplier']]} placeholder="All types" />
            <Select value={status} onChange={setStatus} options={['draft', 'pending_approval', 'approved', ...STATUS_OPTS, 'partially_delivered', 'delivered', 'rejected'].map((s) => [s, title(s)])} placeholder="All statuses" />
            {late && <span className="chip">Delayed only</span>}
          </>}
          cols={[
            { k: 'code', label: 'Order', render: (r) => <div><span className="mono">{r.code}</span><div className="small muted">{title(r.order_type)} · {fdate(r.order_date)}</div></div> },
            { k: 'party_name', label: 'Party' },
            { k: 'total_qty', label: 'Qty', num: true, render: (r) => <div className="right">{qty(r.total_qty)}<div className="small muted">{qty(r.accepted_qty)} received</div></div> },
            { k: 'total', label: 'Total', money: true, sum: true },
            { k: 'paid', label: 'Paid', money: true, sum: true },
            { k: 'pending', label: 'Pending', money: true, render: (r) => inr(Number(r.total) - Number(r.paid)) },
            { k: 'expected_delivery', label: 'Delivery', render: (r) => <span className={r.is_late ? 'neg' : ''}>{fdate(r.expected_delivery)}</span> },
            { k: 'status', label: 'Status', render: (r) => <div><Badge s={r.status} />{r.is_late && <div><Badge s="delayed">Late</Badge></div>}</div> },
          ]} />
      </div>
    </div>
  );
}

function blankItem() { return { product_id: '', product_name: '', shade: '', variant: '', size: '', unit: 'pcs', moq: '', quantity: '', unit_price: '', cost_parts: {}, components: [], open: false, mats: false }; }

export function POForm({ id }: { id?: number }) {
  const { lookups, nav, query, can, reloadLookups } = useApp();
  const { run, busy } = useAction();
  const editing = !!id;
  const { data: existing } = useApi<any>(id ? `purchase-orders/${id}` : null, [id]);
  const [v, setV] = useState<any>(null);
  useEffect(() => {
    if (editing && existing) {
      setV({ ...existing, items: existing.items.map((i: any) => ({ ...i, open: false, mats: false, components: (i.components || []).map((c: any) => ({ product_id: c.product_id, qty: c.qty })) })), extra_charges: existing.extra_charges || [], gst_part: existing.items.some((i: any) => i.gst_qty !== null && i.gst_qty !== undefined) || (existing.gst_taxable !== null && existing.gst_taxable !== undefined) });
    } else if (!editing && !v) {
      const type = query.get('type') === 'supply' ? 'supply' : 'manufacturing';
      setV({ order_type: type, party_id: query.get('party') || '', order_date: today(), items: [blankItem()], extra_charges: [], gst_applicable: true, gst_rate: 18, shipping_charges: '', transport_responsibility: 'manufacturer',
        materials: type === 'manufacturing' ? MATERIALS.map((m) => ({ material: m, provider: ['Product Formula', 'Raw Materials', 'Product Filling', 'Batch Coding', 'Sealing'].includes(m) ? 'manufacturer' : 'not_required' })) : [] });
    }
  }, [existing, editing]); // eslint-disable-line
  if (!v) return <Loading />;
  const mfg = v.order_type === 'manufacturing';
  const s = (k: string) => (e: any) => setV({ ...v, [k]: e?.target ? e.target.value : e });
  const setItem = (i: number, patch_: any) => setV({ ...v, items: v.items.map((x: any, j: number) => (j === i ? { ...x, ...patch_ } : x)) });
  const products: any[] = lookups?.products || [];
  const itemsTotal = r2(v.items.reduce((s: number, i: any) => s + Number(i.quantity || 0) * Number(i.unit_price || 0), 0));
  const extras = r2(v.extra_charges.reduce((s: number, x: any) => s + Number(x.amount || 0), 0));
  const subtotal = r2(itemsTotal + extras + Number(v.shipping_charges || 0));
  const byPcs = !!(v.gst_applicable && v.gst_part);
  const gstPcs = byPcs ? v.items.reduce((s: number, i: any) => s + Math.min(Number(i.quantity || 0), Number(i.gst_qty || 0)), 0) : 0;
  const taxable = byPcs ? r2(v.items.reduce((s: number, i: any) => s + Math.min(Number(i.quantity || 0), Number(i.gst_qty || 0)) * Number(i.unit_price || 0), 0)) : subtotal;
  const gst = v.gst_applicable ? r2((taxable * Number(v.gst_rate || 0)) / 100) : 0;
  const total = r2(subtotal + gst);
  const party = (lookups?.parties || []).find((p: any) => String(p.id) === String(v.party_id));
  const lockedEdit = editing && !['draft', 'rejected'].includes(v.status);
  const save = async (extra: any) => {
    const body = { ...v, ...extra, gst_taxable: null, items: v.items.filter((i: any) => i.product_name || i.product_id).map((i: any) => ({ ...i, gst_qty: byPcs ? Number(i.gst_qty || 0) : null })) };
    const msg = lockedEdit ? (extra.approve_now ? 'Changes saved and approved' : 'Changes saved — sent for re-approval') : extra.save_as_draft ? 'Draft saved' : extra.approve_now ? 'Order created and approved' : 'Order submitted for approval';
    const r: any = await run(() => (editing ? patch(`purchase-orders/${id}`, { ...body, submit: !extra.save_as_draft }) : post('purchase-orders', body)), msg);
    if (r) nav(`/purchase-orders/${r.id}`);
  };
  return (
    <div>
      <PageHead title={editing ? `Edit ${v.code}` : mfg ? 'New manufacturing order' : 'New supplier order'} crumbs={[['Orders', '/purchase-orders'], [editing ? v.code : 'New']]}>
        <button className="btn" onClick={() => nav(editing ? `/purchase-orders/${id}` : '/purchase-orders')}>Cancel</button>
        {!lockedEdit && <button className="btn" disabled={busy} onClick={() => save({ save_as_draft: true })}>Save draft</button>}
        {can('purchase_orders', 'approve') && <button className="btn" disabled={busy} onClick={() => save({ approve_now: true })}>{lockedEdit ? 'Save & approve' : 'Submit & approve'}</button>}
        <button className="btn primary" disabled={busy} onClick={() => save({})}>{lockedEdit ? 'Save & send for re-approval' : 'Submit for approval'}</button>
      </PageHead>
      <div className="stack">
        {lockedEdit && (
          <div className="warn-box">
            <b>This order is already {title(v.status)}.</b> You can change anything — products, shades, quantity, price, charges, dates. When you save, the order goes back for approval
            (revision {Number(v.revision || 1) + (v.status === 'pending_approval' ? 0 : 1)}). If the change is rejected, the previous version is restored automatically. Goods already received can't be reduced below the received quantity.
            <div className="field mt" style={{ maxWidth: 520 }}><label>Reason for the change</label><input value={v.edit_reason || ''} onChange={s('edit_reason')} placeholder="e.g. Manufacturer revised the rate / we need 500 more" /></div>
          </div>
        )}
        <div className="card card-pad">
          <div className="form three">
            {!editing && <Field label="Order type"><Seg opts={[['manufacturing', 'Manufacturing'], ['supply', 'Supplier purchase']]} on={v.order_type} set={(x) => setV({ ...v, order_type: x, party_id: '' })} /></Field>}
            <Field label={mfg ? 'Manufacturer' : 'Supplier'} req>
              <PartyPicker value={v.party_id} category={mfg ? 'manufacturer' : 'supplier'} onChange={(pid) => setV({ ...v, party_id: pid })} />
            </Field>
            <Field label="Order date"><input type="date" value={v.order_date || ''} onChange={s('order_date')} /></Field>
            {party && (party.mfr_status !== 'active' && mfg) && <div className="warn-box small full">This manufacturer is “{title(party.mfr_status)}”. Mark them Active once the deal is final.</div>}
            <Field label="Representative"><input value={v.representative || ''} onChange={s('representative')} /></Field>
            <Field label="Representative contact"><input value={v.representative_contact || ''} onChange={s('representative_contact')} /></Field>
            <Field label="Delivery location"><AddressInput value={v.delivery_location || ''} onChange={s('delivery_location')} placeholder="Main Warehouse, Noida — or search an address" /></Field>
            {mfg && <Field label="Production start"><input type="date" value={v.production_start || ''} onChange={s('production_start')} /></Field>}
            {mfg && <Field label="Expected completion"><input type="date" value={v.expected_completion || ''} onChange={s('expected_completion')} /></Field>}
            <Field label="Expected dispatch"><input type="date" value={v.expected_dispatch || ''} onChange={s('expected_dispatch')} /></Field>
            <Field label="Expected delivery"><input type="date" value={v.expected_delivery || ''} onChange={s('expected_delivery')} /></Field>
            <Field label="Transport by"><Select value={v.transport_responsibility} onChange={s('transport_responsibility')} options={[['manufacturer', mfg ? 'Manufacturer' : 'Supplier'], ['LUÉRIST', 'LUÉRIST'], ['third_party', 'Third-party']]} /></Field>
          </div>
        </div>

        <div className="card card-pad">
          <div className="row between"><h3 style={{ margin: 0 }}>Products, shades & quantities</h3><button className="btn sm" onClick={() => setV({ ...v, items: [...v.items, blankItem()] })}>+ Add shade / variant row</button></div>
          <div className="table-wrap mt">
            <table className="lines">
              <thead><tr><th style={{ width: '24%' }}>Product (inventory SKU)</th><th>Product name</th><th>Shade</th><th>Variant / size</th><th style={{ width: 80 }}>MOQ</th><th style={{ width: 90 }}>Qty</th>{byPcs && <th style={{ width: 90 }} title="Pieces on the GST bill">GST pcs</th>}<th style={{ width: 110 }}>Price / unit</th><th className="right" style={{ width: 110 }}>Amount</th><th /></tr></thead>
              <tbody>
                {v.items.map((it: any, i: number) => {
                  const partsSum = r2(COST_PARTS.reduce((s, [k]) => s + Number(it.cost_parts?.[k] || 0), 0));
                  return (
                    <React.Fragment key={i}>
                      <tr>
                        <td>
                          <select value={it.product_id || ''} onChange={(e) => {
                            const p = products.find((x) => String(x.id) === e.target.value);
                            setItem(i, p ? { product_id: p.id, product_name: p.name, shade: p.shade || '', variant: p.variant || '', size: p.size || '', sku: p.sku, category: p.category, unit: p.unit } : { product_id: '' });
                          }}>
                            <option value="">— Not in inventory yet —</option>
                            {products.map((p) => <option key={p.id} value={p.id}>{p.name}{p.shade ? ' – ' + p.shade : ''} ({p.sku})</option>)}
                          </select>
                        </td>
                        <td><input value={it.product_name} onChange={(e) => setItem(i, { product_name: e.target.value })} /></td>
                        <td><input value={it.shade || ''} onChange={(e) => setItem(i, { shade: e.target.value })} /></td>
                        <td><input value={[it.variant, it.size].filter(Boolean).join(' ') || ''} onChange={(e) => setItem(i, { variant: e.target.value })} /></td>
                        <td><input type="number" value={it.moq ?? ''} onChange={(e) => setItem(i, { moq: e.target.value })} /></td>
                        <td><input type="number" value={it.quantity ?? ''} onChange={(e) => setItem(i, { quantity: e.target.value })} style={it.moq && Number(it.quantity) < Number(it.moq) ? { borderColor: 'var(--red)' } : undefined} /></td>
                        {byPcs && <td><input type="number" value={it.gst_qty ?? ''} placeholder="0" onChange={(e) => setItem(i, { gst_qty: e.target.value })} style={Number(it.gst_qty) > Number(it.quantity) ? { borderColor: 'var(--red)' } : undefined} title={`Without GST: ${Math.max(0, Number(it.quantity || 0) - Number(it.gst_qty || 0))}`} /></td>}
                        <td><input type="number" value={it.unit_price ?? ''} onChange={(e) => setItem(i, { unit_price: e.target.value })} /></td>
                        <td className="right" style={{ paddingTop: 12, fontWeight: 600 }}>{inr(Number(it.quantity || 0) * Number(it.unit_price || 0))}</td>
                        <td style={{ whiteSpace: 'nowrap' }}>
                          {mfg && <button className="btn sm ghost" title="Cost breakdown" onClick={() => setItem(i, { open: !it.open })}>₹≡</button>}
                          {mfg && <button className={`btn sm ghost${(it.components || []).length ? ' active' : ''}`} title="Materials LUÉRIST supplies (containers, tubes…)" onClick={() => setItem(i, { mats: !it.mats })}>📦{(it.components || []).length ? ` ${(it.components || []).length}` : ''}</button>}
                          <button className="btn sm ghost" onClick={() => setV({ ...v, items: v.items.filter((_: any, j: number) => j !== i) })}>✕</button>
                        </td>
                      </tr>
                      {it.mats && (
                        <tr><td colSpan={10}>
                          <div className="fieldset" style={{ margin: '4px 0 10px' }}>
                            <div className="legend">Materials LUÉRIST sends for each unit · {it.product_name}{it.shade ? ' – ' + it.shade : ''}</div>
                            <div className="small muted" style={{ marginBottom: 6 }}>E.g. 1 container per lip gloss. When the finished goods arrive, these are deducted from the manufacturer’s location and their cost is added to the product’s cost.</div>
                            {(it.components || []).map((c: any, k: number) => (
                              <div key={k} className="row" style={{ marginBottom: 6 }}>
                                <select className="input" style={{ flex: 3 }} value={c.product_id || ''} onChange={(e) => setItem(i, { components: it.components.map((x: any, j: number) => (j === k ? { ...x, product_id: e.target.value } : x)) })}>
                                  <option value="">Choose material…</option>
                                  {products.map((p) => <option key={p.id} value={p.id}>{p.name}{p.shade ? ' – ' + p.shade : ''} ({p.sku})</option>)}
                                </select>
                                <input className="input" style={{ width: 110 }} type="number" value={c.qty ?? ''} placeholder="Per unit" onChange={(e) => setItem(i, { components: it.components.map((x: any, j: number) => (j === k ? { ...x, qty: e.target.value } : x)) })} />
                                <span className="small muted">per unit{Number(it.quantity) > 0 && Number(c.qty) > 0 ? ` · ${qty(Number(it.quantity) * Number(c.qty))} for this line` : ''}</span>
                                <button className="btn sm ghost" onClick={() => setItem(i, { components: it.components.filter((_: any, j: number) => j !== k) })}>✕</button>
                              </div>
                            ))}
                            <button className="btn sm" onClick={() => setItem(i, { components: [...(it.components || []), { product_id: '', qty: 1 }] })}>+ Add material</button>
                          </div>
                        </td></tr>
                      )}
                      {it.open && (
                        <tr><td colSpan={10}>
                          <div className="fieldset" style={{ margin: '4px 0 10px' }}>
                            <div className="legend">Per-unit cost breakdown · {it.product_name}{it.shade ? ' – ' + it.shade : ''}</div>
                            <div className="row">
                              {COST_PARTS.map(([k, l]) => (
                                <div key={k} className="field" style={{ width: 120 }}><label>{l}</label><input type="number" value={it.cost_parts?.[k] || ''} onChange={(e) => setItem(i, { cost_parts: { ...it.cost_parts, [k]: e.target.value } })} /></div>
                              ))}
                              <div><div className="small muted">Total / unit</div><b>{inr(partsSum)}</b></div>
                              <button className="btn sm" onClick={() => setItem(i, { unit_price: partsSum })}>Use as price</button>
                            </div>
                          </div>
                        </td></tr>
                      )}
                    </React.Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>

        {mfg && (
          <div className="card card-pad">
            <h3>What will the manufacturer provide?</h3>
            <p className="small muted" style={{ marginTop: -6 }}>Choose who supplies each material or service. Anything LUÉRIST or a third party provides can be ordered from a supplier and linked to this order.</p>
            <div className="grid g3">
              {v.materials.map((m: any, i: number) => (
                <div key={m.material} className="row between" style={{ borderBottom: '1px solid var(--line-2)', padding: '4px 0' }}>
                  <span style={{ fontSize: 13 }}>{m.material}</span>
                  <select className="input" style={{ width: 170, padding: '5px 8px' }} value={m.provider} onChange={(e) => setV({ ...v, materials: v.materials.map((x: any, j: number) => (j === i ? { ...x, provider: e.target.value } : x)) })}>
                    {PROVIDERS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
                  </select>
                </div>
              ))}
            </div>
            <div className="row mt"><input className="input" style={{ width: 240 }} placeholder="Other custom material / service" onKeyDown={(e: any) => { if (e.key === 'Enter' && e.target.value) { setV({ ...v, materials: [...v.materials, { material: e.target.value, provider: 'manufacturer' }] }); e.target.value = ''; } }} /><span className="small muted">Press Enter to add</span></div>
          </div>
        )}

        <div className="grid g2">
          <div className="card card-pad">
            <h3>Additional charges</h3>
            {v.extra_charges.map((x: any, i: number) => (
              <div key={i} className="row" style={{ marginBottom: 6 }}>
                <input className="input" style={{ flex: 2 }} value={x.label} placeholder="Charge" onChange={(e) => setV({ ...v, extra_charges: v.extra_charges.map((y: any, j: number) => (j === i ? { ...y, label: e.target.value } : y)) })} />
                <input className="input" style={{ flex: 1 }} type="number" value={x.amount} placeholder="Amount" onChange={(e) => setV({ ...v, extra_charges: v.extra_charges.map((y: any, j: number) => (j === i ? { ...y, amount: e.target.value } : y)) })} />
                <button className="btn sm ghost" onClick={() => setV({ ...v, extra_charges: v.extra_charges.filter((_: any, j: number) => j !== i) })}>✕</button>
              </div>
            ))}
            <button className="btn sm" onClick={() => setV({ ...v, extra_charges: [...v.extra_charges, { label: '', amount: '' }] })}>+ Add charge</button>
            <div className="form mt">
              <Field label="Shipping charged by party"><input type="number" value={v.shipping_charges ?? ''} onChange={s('shipping_charges')} /></Field>
              <Field label="GST applicable?"><YesNo value={!!v.gst_applicable} onChange={(x) => setV({ ...v, gst_applicable: x })} /></Field>
              {v.gst_applicable && <Field label="GST rate"><Select value={String(Number(v.gst_rate))} onChange={s('gst_rate')} allowEmpty={false} options={[['0', '0% (exempt)'], ['3', '3%'], ['5', '5%'], ['12', '12%'], ['18', '18%'], ['28', '28%']]} /></Field>}
              {v.gst_applicable && <Field label="GST you can claim (ITC) %" hint={`Claimable ${inr(r2((gst * Number(v.itc_percent ?? 100)) / 100))} of ${inr(gst)}; the rest adds to the product cost`}><input type="number" min={0} max={100} value={v.itc_percent ?? 100} onChange={s('itc_percent')} /></Field>}
              {v.gst_applicable && <Field label="GST bill on" full><Seg opts={[['all', 'All pieces'], ['part', 'Only some pieces']]} on={v.gst_part ? 'part' : 'all'} set={(x) => setV({ ...v, gst_part: x === 'part' })} /></Field>}
              {byPcs && <div className="info-box small full">Enter <b>GST pcs</b> on each product line above. Those pieces come in as <b>GST stock</b>, the rest as <b>without-GST stock</b> — Inventory shows how much of each is left to sell. GST on {inr(taxable)} ({qty(gstPcs)} pcs) = {inr(gst)}.</div>}
            </div>
          </div>
          <div className="card card-pad">
            <h3>Payment</h3>
            <div className="form">
              <Field label="Advance agreed"><input type="number" value={v.advance_amount ?? ''} onChange={s('advance_amount')} /></Field>
              <Field label="Payment due date"><input type="date" value={v.payment_due_date || ''} onChange={s('payment_due_date')} /></Field>
              <Field label="Payment terms" full><input value={v.payment_terms || ''} onChange={s('payment_terms')} placeholder="50% advance, balance on delivery" /></Field>
              <Field label="Special conditions" full><textarea value={v.special_conditions || ''} onChange={s('special_conditions')} /></Field>
              <Field label="Supporting document" full><FileField value={v.documents?.[0]} onChange={(fid) => setV({ ...v, documents: fid ? [fid] : [] })} module="purchase_orders" /></Field>
            </div>
            <div className="mt" style={{ borderTop: '1px solid var(--line)', paddingTop: 12 }}>
              {[['Items', itemsTotal], ['Additional charges', extras], ['Shipping', Number(v.shipping_charges || 0)], ['Subtotal', subtotal], [v.gst_applicable ? `GST @ ${v.gst_rate}%${byPcs ? ` on ${inr(taxable)} (${qty(gstPcs)} pcs)` : ''}` : 'GST (not applicable)', gst]].map(([l, x]: any) => <div key={l} className="row between small"><span className="muted">{l}</span><span>{inr(x)}</span></div>)}
              <div className="row between mt"><b>Order total</b><b style={{ fontSize: 20, color: 'var(--brand)' }}>{inr(total)}</b></div>
              {Number(v.advance_amount) > 0 && <div className="row between small"><span className="muted">Remaining after advance</span><span>{inr(total - Number(v.advance_amount))}</span></div>}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

export function PODetail({ id }: { id: number }) {
  const { can, nav, lookups, me, toast } = useApp();
  const { data: po, reload, error } = useApi<any>(`purchase-orders/${id}`, [id]);
  const { run, busy } = useAction();
  const ask = useAsk();
  const [grn, setGrn] = useState(false);
  const [bill, setBill] = useState(false);
  const [pay, setPay] = useState(false);
  const [transport, setTransport] = useState(false);
  const [cr, setCr] = useState<any>(null);
  const [grnEdit, setGrnEdit] = useState<any>(null);
  const [billEdit, setBillEdit] = useState<any>(null);
  const del = useSuperDelete();
  if (error) return <ErrorBox error={error} />;
  if (!po) return <Loading />;
  const locked = !['draft', 'rejected'].includes(po.status);
  const setStatus = async (st: string) => {
    const note = ['delayed', 'cancelled', 'on_hold'].includes(st) ? await ask({ title: `Mark as ${title(st)}`, label: 'Note', required: true, danger: st === 'cancelled' }) : '';
    if (note === null) return;
    if (await run(() => post(`purchase-orders/${id}/status`, { status: st, note, confirm_refund: st === 'cancelled' }), 'Status updated')) reload();
  };
  const receivable = !['draft', 'pending_approval', 'approved', 'cancelled', 'rejected', 'completed'].includes(po.status);
  const deleteOrder = async () => {
    const g = (po.grns || []).filter((x: any) => x.status !== 'reversed'), bl = (po.bills || []).filter((x: any) => x.status === 'posted'), ex = (po.expenses || []).filter((x: any) => x.status !== 'cancelled');
    const linked = Number(po.paid) > 0 || (po.payments || []).some((x: any) => ['pending_approval', 'approved', 'submitted'].includes(x.status)) || g.length || bl.length || ex.length;
    const sa = me.user.is_super_admin;
    if (linked && !sa) { toast('This order has payments, bills or goods received. Cancel it instead, or ask the Super Admin to delete it.', true); return; }
    const r = await ask({
      title: `Delete ${po.code}?`, danger: true, confirm: linked ? 'Reverse everything & delete' : 'Delete order', label: 'Reason', required: true,
      body: linked
        ? <div className="warn-box">This order has {[Number(po.paid) > 0 && `payments of ${inr0(po.paid)}`, g.length && `${g.length} goods receipt(s)`, bl.length && `${bl.length} vendor bill(s)`, ex.length && `${ex.length} linked expense(s)`].filter(Boolean).join(', ')}. Deleting will <b>reverse all of them</b> (money goes back to the accounts, received stock is removed) and hide the order. The audit log keeps a full record.</div>
        : <div className="info-box">Nothing is linked to this order, so it will be removed completely.</div>,
    });
    if (r === null) return;
    const res: any = await run(() => post(`purchase-orders/${id}/delete`, { force: !!linked, reason: r }), 'Order deleted');
    if (res) nav('/purchase-orders');
  };
  return (
    <div>
      <PageHead title={po.code} crumbs={[['Orders', '/purchase-orders'], [po.code]]} sub={<>{title(po.order_type)} order · <a href={`/contacts/${po.party_id}`} onClick={(e) => { e.preventDefault(); nav(`/contacts/${po.party_id}`); }}>{po.party_name}</a> · created by {po.created_by_name}</>}>
        <Badge s={po.status} />
        <DocLinks type="purchase-order" id={po.id} label="PO PDF" />
        {po.status !== 'cancelled' && can('purchase_orders', 'edit') && <button className="btn" onClick={() => nav(`/purchase-orders/${id}/edit`)}>{locked ? 'Edit / modify order' : 'Edit'}</button>}
        {can('purchase_orders', 'cancel') && <button className="btn danger" disabled={busy} onClick={deleteOrder}>Delete</button>}
        {['draft', 'rejected'].includes(po.status) && can('purchase_orders', 'submit') && <button className="btn primary" disabled={busy} onClick={async () => (await run(() => post(`purchase-orders/${id}/submit`, {}), 'Submitted')) && reload()}>Submit for approval</button>}
        {po.status === 'approved' && can('purchase_orders', 'edit') && <button className="btn primary" disabled={busy} onClick={async () => (await run(() => post(`purchase-orders/${id}/send`, {}), 'Sent to party portal')) && reload()}>Send to {po.order_type === 'manufacturing' ? 'manufacturer' : 'supplier'}</button>}
        {receivable && can('grn', 'create') && <button className="btn primary" onClick={() => setGrn(true)}>Receive goods (GRN)</button>}
      </PageHead>
      <div className="grid g4">
        <Stat hero label="Order total" value={inr0(po.total)} sub={po.gst_applicable ? `incl. GST ${inr0(po.gst_amount)}` : 'No GST'} />
        <Stat label="Paid" value={inr0(po.paid)} sub={`Advance agreed ${inr0(po.advance_amount)}`} />
        <Stat label="Pending payment" value={inr0(po.pending)} tone={po.pending > 0 ? 'neg' : 'pos'} sub={po.payment_due_date ? `Due ${fdate(po.payment_due_date)}` : undefined} />
        <Stat label="Vendor bills recorded" value={inr0(po.billed)} />
      </div>
      <div className="grid g3 mt">
        <div className="card span2">
          <div className="card-head"><h3>Items</h3>{locked && <span className="small muted">{Number(po.revision) > 1 ? `Revision ${po.revision} · ` : ''}Changes after approval need re-approval</span>}</div>
          <Table search={false} rows={po.items} foot cols={[
            { k: 'product_name', label: 'Product', render: (i) => <div><b>{i.product_name}</b>{i.shade && ` – ${i.shade}`}<div className="small muted">{[i.sku, i.variant, i.size].filter(Boolean).join(' · ')}</div><ComponentsNote item={i} /></div> },
            { k: 'moq', label: 'MOQ', num: true }, { k: 'quantity', label: 'Ordered', num: true, sum: true },
            ...(po.items.some((i: any) => i.gst_qty !== null && i.gst_qty !== undefined) ? [{ k: 'gst_qty', label: 'GST pcs', num: true, sum: true }] : []),
            { k: 'unit_price', label: 'Rate', money: true }, { k: 'amount', label: 'Amount', money: true, sum: true },
            { k: 'received_qty', label: 'Received', num: true, sum: true }, { k: 'accepted_qty', label: 'Accepted', num: true, sum: true }, { k: 'damaged_qty', label: 'Damaged', num: true, sum: true },
          ]} />
          <OrderCharges po={po} />
          {locked && (can('purchase_orders', 'edit')) && !['completed', 'cancelled'].includes(po.status) && (
            <div style={{ padding: '10px 14px' }} className="row"><button className="btn sm primary" onClick={() => nav(`/purchase-orders/${id}/edit`)}>Edit order (goes for re-approval)</button><button className="btn sm" onClick={() => setCr({ reason: '', items: po.items.map((i: any) => ({ id: i.id, quantity: i.quantity, unit_price: i.unit_price, name: `${i.product_name}${i.shade ? ' – ' + i.shade : ''}` })) })}>Request change (price / qty / dates)</button></div>
          )}
        </div>
        <div className="card card-pad">
          <h3>Status</h3>
          {can('purchase_orders', 'edit') && locked && !['completed', 'cancelled'].includes(po.status) && (
            <div className="row" style={{ marginBottom: 12 }}>
              <select className="input" style={{ flex: 1 }} defaultValue="" onChange={(e) => { if (e.target.value) setStatus(e.target.value); e.target.value = ''; }}>
                <option value="">Update status…</option>
                {STATUS_OPTS.filter((s) => s !== po.status).map((s) => <option key={s} value={s}>{title(s)}</option>)}
              </select>
            </div>
          )}
          <ul className="timeline">
            {[...po.history].reverse().map((h: any) => <li key={h.id}><Badge s={h.status} /> <span className="small muted">{fdt(h.created_at)} · {h.by_name}</span>{h.note && <div className="small">{h.note}</div>}</li>)}
          </ul>
        </div>
      </div>
      <div className="grid g2 mt">
        <div className="card card-pad">
          <h3>Order details</h3>
          <KV items={[['Order date', fdate(po.order_date)], ['Representative', [po.representative, po.representative_contact].filter(Boolean).join(' · ')], ['Production', [po.production_start && `start ${fdate(po.production_start)}`, po.expected_completion && `complete ${fdate(po.expected_completion)}`].filter(Boolean).join(' · ')],
            ['Dispatch / delivery', `${fdate(po.expected_dispatch)} / ${fdate(po.expected_delivery)}`], ['Deliver to', po.delivery_location], ['Transport by', title(po.transport_responsibility)], ['Payment terms', po.payment_terms], ['Special conditions', po.special_conditions], ['Approved by', po.approved_by_name && `${po.approved_by_name} · ${fdt(po.approved_at)}`]]} />
          {(po.materials || []).filter((m: any) => m.provider !== 'not_required').length > 0 && (
            <><div className="section-title">Materials</div><div>{po.materials.filter((m: any) => m.provider !== 'not_required').map((m: any) => <span key={m.material} className="chip">{m.material}: <b>{title(m.provider)}</b></span>)}</div></>
          )}
          <Files files={po.files} />
        </div>
        <div className="card card-pad">
          <div className="row between"><h3 style={{ margin: 0 }}>Money & documents</h3>
            <div className="row" style={{ gap: 6 }}>
              {!['draft', 'pending_approval', 'cancelled', 'rejected'].includes(po.status) && can('payments', 'create') && <button className="btn sm primary" onClick={() => setPay(true)}>+ Payment</button>}
              {can('billing', 'create') && !['draft', 'pending_approval', 'cancelled', 'rejected'].includes(po.status) && <button className="btn sm" onClick={() => setBill(true)}>+ Vendor bill</button>}
              {can('transport', 'create') && <button className="btn sm" onClick={() => setTransport(true)}>+ Transport</button>}
            </div>
          </div>
          <div className="section-title">Payments</div>
          {po.payments.length ? po.payments.map((p: any) => (
            <div key={p.id} className="row between small" style={{ padding: '5px 0', borderBottom: '1px solid var(--line-2)', cursor: 'pointer' }} onClick={() => nav(`/payments?open=${p.id}`)}>
              <span><span className="mono">{p.code}</span> · {fdate(p.pay_date)} {p.assigned_name ? `· via ${p.assigned_name}` : ''}</span><span>{inr(p.amount)} <Badge s={p.status} /></span>
            </div>
          )) : <div className="small muted">No payments yet</div>}
          <div className="section-title">Goods receipts</div>
          {po.grns.length ? po.grns.map((g: any) => <div key={g.id} className="row between small" style={{ padding: '5px 0' }}><span className="mono">{g.code}</span><span className="row" style={{ gap: 6 }}>{fdate(g.receiving_date)} · {g.location_name} <Badge s={g.status} /> <a href={`/api/pdf/grn/${g.id}`} target="_blank" rel="noreferrer">PDF</a>
            {g.status !== 'reversed' && <SuperActions small onEdit={async () => { try { setGrnEdit(await get(`grns/${g.id}`)); } catch (e: any) { toast(e.message, true); } }} onDelete={async () => { if (await del(`grns/${g.id}`, g.code, 'The received stock is removed and the goods-received entry is reversed.')) reload(); }} />}</span></div>) : <div className="small muted">Nothing received yet</div>}
          <div className="section-title">Vendor bills</div>
          {po.bills.length ? po.bills.map((b: any) => <div key={b.id} className="row between small" style={{ padding: '5px 0' }}><span>{b.bill_no} · {fdate(b.bill_date)}{b.cost_added > 0 && <span className="muted"> · {inr0(b.cost_added)} added to stock cost</span>}{b.cost_waiting > 0 && <span className="muted"> · {inr0(b.cost_waiting)} waits for goods</span>}</span><span className="row" style={{ gap: 6 }}>{inr(b.total)} <Badge s={b.status} />
            {b.status === 'posted' && <SuperActions small onEdit={() => setBillEdit(b)} onDelete={async () => { if (await del(`purchase-bills/${b.id}`, `bill ${b.bill_no}`)) reload(); }} />}</span></div>) : <div className="small muted">No bill recorded</div>}
          <div className="section-title">Linked transport & expenses</div>
          {po.expenses.length ? po.expenses.map((e: any) => <div key={e.id} className="row between small" style={{ padding: '5px 0', cursor: 'pointer' }} onClick={() => nav(`/${e.category === 'Transport' ? 'transport' : 'expenses'}?open=${e.id}`)}><span>{e.code} · {e.title}</span><span>{inr(e.total)} <Badge s={e.payment_status} /></span></div>) : <div className="small muted">None</div>}
        </div>
      </div>
      {po.materials_status && (
        <>
          <MaterialsCard m={po.materials_status} title={`Our materials at ${po.party_name} for this order`} />
          {!po.materials_status.sites.length && <div className="warn-box mt">No stock location is linked to {po.party_name}. Add one under Inventory → Locations (type “At manufacturer”, belongs to {po.party_name}) and transfer the containers you sent there — then receipts deduct them automatically.</div>}
        </>
      )}
      {po.change_requests.length > 0 && (
        <div className="card mt"><div className="card-head"><h3>Change requests</h3></div>
          <Table search={false} rows={po.change_requests} cols={[{ k: 'created_at', label: 'Date', render: (r) => fdt(r.created_at) }, { k: 'requested_by_name', label: 'By' }, { k: 'reason', label: 'Reason' }, { k: 'status', label: 'Status', render: (r) => <Badge s={r.status} /> }]} />
        </div>
      )}
      {grn && <GRNForm po={po} onClose={() => setGrn(false)} onDone={() => { setGrn(false); reload(); }} />}
      {grnEdit && <GRNForm po={po} edit={grnEdit} onClose={() => setGrnEdit(null)} onDone={() => { setGrnEdit(null); reload(); }} />}
      {billEdit && <BillForm po={po} edit={billEdit} onClose={() => setBillEdit(null)} onDone={() => { setBillEdit(null); reload(); }} />}
      {bill && <BillForm po={po} onClose={() => setBill(false)} onDone={() => { setBill(false); reload(); }} />}
      {pay && <PaymentForm init={{ against_type: 'purchase_order', against_id: po.id, against_label: `${po.code} · ${po.party_name}`, amount: po.pending > 0 ? po.pending : '' }} onClose={() => setPay(false)} onDone={() => { setPay(false); reload(); }} />}
      {transport && <ExpenseForm init={{ category: 'Transport', related_module: 'purchase_orders', related_id: po.id, purchase_order_id: po.id, related_label: `${po.code} · ${po.party_name}`, title: `Transport for ${po.code}`, details: { transport_type: po.order_type === 'manufacturing' ? 'Manufacturer Transportation' : 'Supplier Transportation', destination: po.delivery_location } }} onClose={() => setTransport(false)} onDone={() => { setTransport(false); reload(); }} />}
      {cr && (
        <Drawer title={`Change request · ${po.code}`} onClose={() => setCr(null)} foot={<><button className="btn" onClick={() => setCr(null)}>Cancel</button><button className="btn primary" disabled={busy} onClick={async () => { if (await run(() => post(`purchase-orders/${id}/change_request`, { reason: cr.reason, changes: { items: cr.items, expected_delivery: cr.expected_delivery, payment_due_date: cr.payment_due_date } }), 'Change request sent for approval')) { setCr(null); reload(); } }}>Send for approval</button></>}>
          <div className="info-box">Approved orders can’t be edited directly. This request is approved separately and every change is kept in the audit log.</div>
          <table className="lines mt"><thead><tr><th>Item</th><th>Qty</th><th>Rate</th></tr></thead><tbody>
            {cr.items.map((it: any, i: number) => <tr key={it.id}><td style={{ paddingTop: 10 }}>{it.name}</td><td><input type="number" value={it.quantity} onChange={(e) => setCr({ ...cr, items: cr.items.map((x: any, j: number) => (j === i ? { ...x, quantity: e.target.value } : x)) })} /></td><td><input type="number" value={it.unit_price} onChange={(e) => setCr({ ...cr, items: cr.items.map((x: any, j: number) => (j === i ? { ...x, unit_price: e.target.value } : x)) })} /></td></tr>)}
          </tbody></table>
          <div className="form mt">
            <Field label="New expected delivery"><input type="date" value={cr.expected_delivery || ''} onChange={(e) => setCr({ ...cr, expected_delivery: e.target.value })} /></Field>
            <Field label="New payment due date"><input type="date" value={cr.payment_due_date || ''} onChange={(e) => setCr({ ...cr, payment_due_date: e.target.value })} /></Field>
            <Field label="Reason" req full><textarea value={cr.reason} onChange={(e) => setCr({ ...cr, reason: e.target.value })} /></Field>
          </div>
        </Drawer>
      )}
    </div>
  );
}

export function GRNForm({ po, onClose, onDone, edit }: { po: any; onClose: () => void; onDone: () => void; edit?: any }) {
  const { lookups, reloadLookups } = useApp();
  const { run, busy } = useAction();
  const [v, setV] = useState<any>(edit
    ? { po_id: po.id, receiving_date: edit.receiving_date, dispatch_date: edit.dispatch_date, location_id: edit.location_id, received_by: edit.received_by, transport_details: edit.transport_details, challan_file_id: edit.challan_file_id, notes: edit.notes,
        items: po.items.map((i: any) => { const o = edit.items.find((x: any) => x.po_item_id === i.id); return { po_item_id: i.id, product_id: o?.product_id || i.product_id || '', name: `${i.product_name}${i.shade ? ' – ' + i.shade : ''}`, ordered: i.quantity, already: Number(i.received_qty) - Number(o?.received_qty || 0), dispatched_qty: o?.dispatched_qty ?? 0, received_qty: o?.received_qty ?? 0, damaged_qty: o?.damaged_qty ?? 0, gst_qty: o ? Number(o.gst_qty || 0) : '', gst_line: lineGstOf(po, i), batch_no: o && o.batch_no !== edit.code ? o.batch_no : '', mfg_date: o?.mfg_date || '', expiry_date: o?.expiry_date || '' }; }) }
    : { po_id: po.id, receiving_date: today(), location_id: (lookups?.locations || []).find((l: any) => l.type === 'warehouse')?.id || '',
    items: po.items.map((i: any) => { const left = Math.max(0, Number(i.quantity) - Number(i.received_qty)); const gl = lineGstOf(po, i); return { po_item_id: i.id, product_id: i.product_id || '', name: `${i.product_name}${i.shade ? ' – ' + i.shade : ''}`, ordered: i.quantity, already: i.received_qty, dispatched_qty: left, received_qty: left, damaged_qty: 0, gst_qty: Math.max(0, Math.min(left, gl - Number(i.gst_received || 0))), gst_line: gl, batch_no: '', mfg_date: '', expiry_date: '' }; }) });
  const [newProd, setNewProd] = useState<any>(null);
  const set = (i: number, p: any) => setV({ ...v, items: v.items.map((x: any, j: number) => (j === i ? { ...x, ...p } : x)) });
  const products: any[] = lookups?.products || [];
  const totals = v.items.reduce((a: any, i: any) => ({ d: a.d + Number(i.dispatched_qty || 0), r: a.r + Number(i.received_qty || 0), dmg: a.dmg + Number(i.damaged_qty || 0) }), { d: 0, r: 0, dmg: 0 });
  return (
    <Drawer title={edit ? `Edit ${edit.code}` : `Goods receipt · ${po.code}`} onClose={onClose} wide foot={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={busy} onClick={async () => (await run(() => (edit ? post(`grns/${edit.id}/edit`, v) : post('grns', v)), edit ? 'Goods receipt corrected — stock updated' : 'Goods received — stock updated')) && onDone()}>{edit ? 'Save changes' : 'Record receipt'}</button></>}>
      {edit && <div className="warn-box" style={{ marginBottom: 12 }}>Saving removes the stock from the old receipt and records it again with these quantities (same GRN number).</div>}
      <div className="form three">
        <Field label="Received on" req><input type="date" value={v.receiving_date} onChange={(e) => setV({ ...v, receiving_date: e.target.value })} /></Field>
        <Field label="Dispatched on"><input type="date" value={v.dispatch_date || ''} onChange={(e) => setV({ ...v, dispatch_date: e.target.value })} /></Field>
        <Field label="Receiving location" req><Select value={v.location_id} onChange={(x) => setV({ ...v, location_id: x })} options={(lookups?.locations || []).filter((l: any) => !['damaged', 'returns', 'reserved'].includes(l.type)).map((l: any) => [l.id, l.name])} /></Field>
        <Field label="Received by"><input value={v.received_by || ''} onChange={(e) => setV({ ...v, received_by: e.target.value })} /></Field>
        <Field label="Transport details"><input value={v.transport_details || ''} onChange={(e) => setV({ ...v, transport_details: e.target.value })} /></Field>
        <Field label="Delivery challan"><FileField value={v.challan_file_id} onChange={(fid) => setV({ ...v, challan_file_id: fid })} module="grn" /></Field>
      </div>
      <div className="table-wrap mt">
        <table className="lines">
          <thead><tr><th>Item</th><th style={{ width: 200 }}>Inventory SKU</th><th>Batch no.</th><th>Mfg</th><th>Expiry</th><th>Dispatched</th><th>Received</th><th>Damaged</th><th>Accepted</th>{po.gst_applicable && <th title="Of the accepted pieces, how many are on the GST bill">GST pcs</th>}<th>Missing</th></tr></thead>
          <tbody>
            {v.items.map((it: any, i: number) => {
              const acc = Math.max(0, Number(it.received_qty || 0) - Number(it.damaged_qty || 0));
              const miss = Math.max(0, Number(it.dispatched_qty || 0) - Number(it.received_qty || 0));
              return (
                <tr key={it.po_item_id}>
                  <td style={{ paddingTop: 10 }}><b>{it.name}</b><div className="small muted">Ordered {qty(it.ordered)} · earlier {qty(it.already)}</div></td>
                  <td>
                    <select value={it.product_id} onChange={(e) => e.target.value === '__new' ? setNewProd({ i, name: it.name }) : set(i, { product_id: e.target.value })}>
                      <option value="">Choose SKU…</option>
                      {products.map((p) => <option key={p.id} value={p.id}>{p.sku} · {p.name}{p.shade ? ' – ' + p.shade : ''}</option>)}
                      <option value="__new">+ Create product</option>
                    </select>
                  </td>
                  <td><input value={it.batch_no} onChange={(e) => set(i, { batch_no: e.target.value })} /></td>
                  <td><input type="date" value={it.mfg_date} onChange={(e) => set(i, { mfg_date: e.target.value })} /></td>
                  <td><input type="date" value={it.expiry_date} onChange={(e) => set(i, { expiry_date: e.target.value })} /></td>
                  <td><input type="number" value={it.dispatched_qty} onChange={(e) => set(i, { dispatched_qty: e.target.value })} /></td>
                  <td><input type="number" value={it.received_qty} onChange={(e) => set(i, { received_qty: e.target.value })} /></td>
                  <td><input type="number" value={it.damaged_qty} onChange={(e) => set(i, { damaged_qty: e.target.value })} /></td>
                  <td style={{ paddingTop: 12, fontWeight: 700 }} className="pos">{qty(acc)}</td>
                  {po.gst_applicable && <td><input type="number" value={it.gst_qty} onChange={(e) => set(i, { gst_qty: e.target.value })} style={Number(it.gst_qty) > acc ? { borderColor: 'var(--red)' } : undefined} /><div className="small muted">{Number(it.gst_line) > 0 ? `of ${qty(it.gst_line)} on bill` : 'no GST pcs'}</div></td>}
                  <td style={{ paddingTop: 12, fontWeight: 700 }} className={miss ? 'neg' : ''}>{qty(miss)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <div className="row mt" style={{ gap: 20 }}>
        <span>Dispatched <b>{qty(totals.d)}</b></span><span>Received <b>{qty(totals.r)}</b></span><span>Damaged <b>{qty(totals.dmg)}</b></span>
        <span className={totals.d - totals.r > 0 ? 'neg' : ''}>Shortage <b>{qty(Math.max(0, totals.d - totals.r))}</b></span>
      </div>
      <div className="info-box mt">Only accepted quantity becomes sellable stock. Damaged units go to the Damaged Stock Area; shortages are flagged on the order.{po.gst_applicable ? ' GST pcs become GST stock; the rest is without-GST stock.' : ''}</div>
      {po.order_type === 'manufacturing' && po.items.some((i: any) => (i.components || []).length) && (
        <div className={v.skip_materials ? 'warn-box mt' : 'info-box mt'}>
          <b>Our materials used:</b>{' '}
          {(() => {
            const need: Record<string, number> = {};
            for (const it of v.items) {
              const pi = po.items.find((x: any) => x.id === it.po_item_id);
              for (const c of pi?.components || []) { const k = `${c.name}${c.shade ? ' – ' + c.shade : ''}`; need[k] = (need[k] || 0) + Number(it.dispatched_qty || it.received_qty || 0) * Number(c.qty); }
            }
            return Object.entries(need).filter(([, n]) => n > 0).map(([k, n]) => `${qty(n)} × ${k}`).join(', ') || 'none';
          })()}{' '}— deducted from {po.party_name}’s location and added to the product cost.
          <label className="row mt" style={{ gap: 6 }}><input type="checkbox" checked={!!v.skip_materials} onChange={(e) => setV({ ...v, skip_materials: e.target.checked })} /> Don’t deduct our materials for this receipt</label>
        </div>
      )}
      <Field label="Notes" full><textarea value={v.notes || ''} onChange={(e) => setV({ ...v, notes: e.target.value })} /></Field>
      {newProd && <ProductQuick name={newProd.name} onClose={() => setNewProd(null)} onDone={(p: any) => { reloadLookups(); set(newProd.i, { product_id: p.id }); setNewProd(null); }} />}
    </Drawer>
  );
}

function ProductQuick({ name, onClose, onDone }: any) {
  const { run, busy } = useAction();
  const [v, setV] = useState<any>({ name: name.split(' – ')[0], shade: name.split(' – ')[1] || '', gst_rate: 18, unit: 'pcs' });
  return (
    <Modal title="Create inventory product" onClose={onClose} foot={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={busy} onClick={async () => { const p = await run(() => post('products', v), 'Product created'); if (p) onDone(p); }}>Create</button></>}>
      <div className="form">
        <Field label="SKU" req><input value={v.sku || ''} onChange={(e) => setV({ ...v, sku: e.target.value.toUpperCase() })} /></Field>
        <Field label="Name" req><input value={v.name} onChange={(e) => setV({ ...v, name: e.target.value })} /></Field>
        <Field label="Shade"><input value={v.shade} onChange={(e) => setV({ ...v, shade: e.target.value })} /></Field>
        <Field label="Category"><input value={v.category || ''} onChange={(e) => setV({ ...v, category: e.target.value })} /></Field>
        <Field label="MRP"><input type="number" value={v.mrp || ''} onChange={(e) => setV({ ...v, mrp: e.target.value, selling_price: e.target.value })} /></Field>
        <Field label="GST %"><input type="number" value={v.gst_rate} onChange={(e) => setV({ ...v, gst_rate: e.target.value })} /></Field>
      </div>
    </Modal>
  );
}

export function BillForm({ po, onClose, onDone, edit }: { po?: any; onClose: () => void; onDone: () => void; edit?: any }) {
  const { run, busy } = useAction();
  const accepted = po ? r2(po.items.reduce((s: number, i: any) => s + Number(i.accepted_qty) * Number(i.unit_price), 0)) : 0;
  const { lookups } = useApp();
  const products: any[] = lookups?.products || [];
  const [v, setV] = useState<any>(edit ? { bill_no: edit.bill_no, bill_date: edit.bill_date, goods_value: edit.goods_value, other_charges: edit.other_charges, gst_amount: edit.gst_amount, file_id: edit.file_id, notes: edit.notes, party_id: edit.party_id, po_id: edit.po_id, cost_targets: edit.cost_targets || [], itc_percent: edit.itc_percent ?? 100, gst_rate: edit.gst_rate ?? '' }
    : { po_id: po?.id, party_id: po?.party_id, bill_date: today(), goods_value: accepted || '', gst_rate: po?.gst_applicable ? Number(po.gst_rate) : '', itc_percent: po?.itc_percent ?? 100,
        gst_amount: po?.gst_applicable ? r2(((po.gst_taxable !== null && po.gst_taxable !== undefined ? Math.min(accepted, Number(po.gst_taxable)) : accepted) * Number(po.gst_rate)) / 100) : '' });
  const claim = r2((Number(v.gst_amount || 0) * Number(v.itc_percent ?? 100)) / 100);
  const s = (k: string) => (e: any) => setV({ ...v, [k]: e?.target ? e.target.value : e });
  return (
    <Drawer title={edit ? `Edit bill ${edit.bill_no}` : 'Record vendor bill'} sub="The manufacturer’s / supplier’s own invoice — uploaded and recorded, never re-issued by LUÉRIST" onClose={onClose}
      foot={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={busy} onClick={async () => (await run(() => (edit ? post(`purchase-bills/${edit.id}/edit`, v) : post('purchase-bills', v)), edit ? 'Bill corrected' : 'Bill recorded')) && onDone()}>Save</button></>}>
      <div className="form">
        {!po && !edit && <Field label="Vendor" req full><PartyPicker value={v.party_id} onChange={(x) => setV({ ...v, party_id: x })} category={['manufacturer', 'supplier']} /></Field>}
        <Field label="Vendor invoice number" req><input value={v.bill_no || ''} onChange={s('bill_no')} /></Field>
        <Field label="Invoice date" req><input type="date" value={v.bill_date} onChange={s('bill_date')} /></Field>
        <Field label="Goods value (taxable)" hint={po ? `Accepted goods at order rates: ${inr(accepted)}` : undefined}><input type="number" value={v.goods_value} onChange={s('goods_value')} /></Field>
        <Field label="Other charges (freight, printing, packing)" hint="Added to the cost of the stock"><input type="number" value={v.other_charges || ''} onChange={s('other_charges')} /></Field>
        <Field label="GST rate %"><Select value={v.gst_rate === '' || v.gst_rate === null ? '' : String(Number(v.gst_rate))} onChange={(x) => setV({ ...v, gst_rate: x, gst_amount: x === '' ? v.gst_amount : r2(((Number(v.goods_value || 0) + Number(v.other_charges || 0)) * Number(x)) / 100) })} options={[['0', '0% (exempt)'], ['3', '3%'], ['5', '5%'], ['12', '12%'], ['18', '18%'], ['28', '28%']]} placeholder="No GST" /></Field>
        <Field label="GST on invoice" hint="Calculated from the rate — edit to match the bill"><input type="number" value={v.gst_amount} onChange={s('gst_amount')} /></Field>
        <Field label="GST you can claim (ITC) %" hint={`Claimable ${inr(claim)} → GST section; ${inr(r2(Number(v.gst_amount || 0) - claim))} not claimable → added to stock cost`}><input type="number" min={0} max={100} value={v.itc_percent ?? 100} onChange={s('itc_percent')} /></Field>
        <Field label="Total"><input readOnly value={inr(Number(v.goods_value || 0) + Number(v.other_charges || 0) + Number(v.gst_amount || 0))} /></Field>
        {Number(v.other_charges) > 0 && (
          <div className="fieldset full">
            <div className="legend">Add the other charges to the cost of</div>
            <Seg opts={[['order', po ? 'Goods on this order' : 'Choose products'], ['products', 'Specific products']]} on={(v.cost_targets || []).length || !po ? 'products' : 'order'} set={(x) => setV({ ...v, cost_targets: x === 'products' ? [{ product_id: '', amount: v.other_charges }] : [] })} />
            {((v.cost_targets || []).length > 0 || !po) && (
              <div className="mt">
                <div className="small muted" style={{ marginBottom: 6 }}>E.g. a printer’s bill for containers bought from another supplier: pick the containers and the amount for each.</div>
                {(v.cost_targets || []).map((t: any, k: number) => (
                  <div key={k} className="row" style={{ marginBottom: 6 }}>
                    <select className="input" style={{ flex: 3 }} value={t.product_id || ''} onChange={(e) => setV({ ...v, cost_targets: v.cost_targets.map((x: any, j: number) => (j === k ? { ...x, product_id: e.target.value } : x)) })}>
                      <option value="">Choose product…</option>
                      {products.map((p) => <option key={p.id} value={p.id}>{p.name}{p.shade ? ' – ' + p.shade : ''} ({p.sku})</option>)}
                    </select>
                    <input className="input" style={{ width: 120 }} type="number" value={t.amount ?? ''} onChange={(e) => setV({ ...v, cost_targets: v.cost_targets.map((x: any, j: number) => (j === k ? { ...x, amount: e.target.value } : x)) })} />
                    <button className="btn sm ghost" onClick={() => setV({ ...v, cost_targets: v.cost_targets.filter((_: any, j: number) => j !== k) })}>✕</button>
                  </div>
                ))}
                <button className="btn sm" onClick={() => setV({ ...v, cost_targets: [...(v.cost_targets || []), { product_id: '', amount: '' }] })}>+ Add product</button>
                <span className="small muted" style={{ marginLeft: 8 }}>Allocated {inr((v.cost_targets || []).reduce((a: number, t: any) => a + Number(t.amount || 0), 0))} of {inr(v.other_charges)}</span>
              </div>
            )}
            {po && !(v.cost_targets || []).length && <div className="small muted mt">Spread over the goods received on {po.code} by value; the share for goods still to come is added when they arrive.</div>}
          </div>
        )}
        <Field label="Invoice copy" full><FileField value={v.file_id} onChange={(fid) => setV({ ...v, file_id: fid })} module="billing" /></Field>
        <Field label="Notes" full><textarea value={v.notes || ''} onChange={s('notes')} /></Field>
      </div>
    </Drawer>
  );
}

export function GRNList() {
  const { nav } = useApp();
  const { data, reload } = useApi<any[]>('grns');
  const del = useSuperDelete();
  const [open, setOpen] = useState<number | null>(null);
  const { data: g } = useApi<any>(open ? `grns/${open}` : null, [open]);
  return (
    <div>
      <PageHead title="Goods Receipt" sub="What actually arrived from manufacturers and suppliers — shortages and damage are flagged automatically" />
      <div className="card">
        <Table rows={data} bulk={{ kind: 'grns', name: 'goods-receipts' }} exportSet="grns" onRow={(r) => setOpen(r.id)} cols={[
          { k: 'code', label: 'GRN', render: (r) => <span className="mono">{r.code}</span> }, { k: 'po_code', label: 'Order' }, { k: 'party_name', label: 'From' },
          { k: 'receiving_date', label: 'Received', render: (r) => fdate(r.receiving_date) }, { k: 'location_name', label: 'Location' },
          { k: 'received', label: 'Received', num: true, sum: true }, { k: 'accepted', label: 'Accepted', num: true, sum: true }, { k: 'damaged', label: 'Damaged', num: true, sum: true }, { k: 'missing', label: 'Missing', num: true, sum: true },
          { k: 'status', label: 'Status', render: (r) => <Badge s={r.status} /> },
        ]} />
      </div>
      {open && (
        <Drawer title={g?.code || 'GRN'} sub={g && `${g.po_code} · ${g.party_name}`} onClose={() => setOpen(null)} wide foot={g && <><DocLinks type="grn" id={g.id} /><button className="btn" onClick={() => nav(`/purchase-orders/${g.po_id}`)}>Open order {g.status !== 'reversed' ? '(edit from there)' : ''}</button>{g.status !== 'reversed' && <SuperActions onDelete={async () => { if (await del(`grns/${g.id}`, g.code, 'The received stock is removed and the goods-received entry is reversed.')) { setOpen(null); reload(); } }} />}</>}>
          {!g ? <Loading /> : (
            <div className="stack">
              <KV items={[['Status', <Badge key="s" s={g.status} />], ['Received on', fdate(g.receiving_date)], ['Dispatched on', fdate(g.dispatch_date)], ['Location', g.location_name], ['Received by', g.received_by], ['Transport', g.transport_details], ['Ledger txn', g.txn_no], ['Notes', g.notes]]} />
              <div className="card"><Table search={false} rows={g.items} cols={[{ k: 'name', label: 'Product', render: (i) => `${i.name}${i.shade ? ' – ' + i.shade : ''}` }, { k: 'batch_no', label: 'Batch' }, { k: 'expiry_date', label: 'Expiry', render: (i) => fdate(i.expiry_date) }, { k: 'dispatched_qty', label: 'Dispatched', num: true }, { k: 'received_qty', label: 'Received', num: true }, { k: 'accepted_qty', label: 'Accepted', num: true }, { k: 'gst_qty', label: 'GST pcs', num: true }, { k: 'damaged_qty', label: 'Damaged', num: true }, { k: 'missing_qty', label: 'Missing', num: true }]} /></div>
            </div>
          )}
        </Drawer>
      )}
    </div>
  );
}

/** Pieces of an order line that are on the GST bill. */
export function lineGstOf(po: any, i: any) {
  if (!po.gst_applicable) return 0;
  if (i.gst_qty !== null && i.gst_qty !== undefined) return Number(i.gst_qty);
  if (po.gst_taxable !== null && po.gst_taxable !== undefined) return 0;
  return Number(i.quantity);
}
