'use client';
import React, { useState } from 'react';
import { useApi, useApp, useAction, post, patch, PageHead, Table, Badge, Drawer, inr, inr0, fdate, fdt, title, Field, Select, Loading, Stat, Tabs, qty, qs, Modal, today, Seg, SuperActions, useSuperDelete, PartyPicker, useAsk } from '../ui';

const LOC_TYPES: [string, string][] = [['warehouse', 'Warehouse'], ['stall', 'College stall'], ['event', 'Event location'], ['manufacturer', 'At manufacturer'], ['third_party', 'At a vendor / third party'], ['returns', 'Returns area'], ['damaged', 'Damaged stock area'], ['reserved', 'Reserved']];

const CATEGORIES = ['Sunscreen', 'Lip Gloss', 'Lip Tint', 'Lip Balm', 'Lip Oil', 'Accessories', 'Packaging Materials', 'Other Products'];
const MOVES: [string, string][] = [
  ['transfer', 'Transfer between locations'], ['event_allocation', 'Allocate to event / stall'], ['event_return', 'Return from event / stall'], ['reserve', 'Reserve stock'], ['release', 'Release reserved stock'],
  ['damage', 'Move to damaged area'], ['return_to_stock', 'Returned goods → back to stock (after inspection)'], ['write_off', 'Write off damaged (approval)'], ['expiry_removal', 'Remove expired stock (approval)'],
  ['adjust_out', 'Adjust down — shortage found (approval)'], ['adjust_in', 'Adjust up — extra found (approval)'],
];

function ProductForm({ init, onClose, onDone }: any) {
  const del = useSuperDelete();
  const { lookups, reloadLookups } = useApp();
  const { run, busy } = useAction();
  const [v, setV] = useState<any>({ unit: 'pcs', gst_rate: 18, status: 'active', ...init });
  const s = (k: string) => (e: any) => setV({ ...v, [k]: e?.target ? e.target.value : e });
  return (
    <Drawer title={v.id ? `Edit ${v.sku}` : 'New product'} onClose={onClose} wide
      foot={<>{v.id && <SuperActions onDelete={async () => { if (await del(`products/${v.id}`, v.name, 'Products with history are hidden (their past sales and orders stay). Products never used are removed completely. Stock must be zero first.')) { reloadLookups(); onDone(); } }} />}<div className="spacer" /><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={busy} onClick={async () => { const r = await run(() => (v.id ? patch(`products/${v.id}`, v) : post('products', v)), 'Product saved'); if (r) { reloadLookups(); onDone(); } }}>Save</button></>}>
      <div className="form three">
        <Field label="SKU" req><input value={v.sku || ''} onChange={(e) => setV({ ...v, sku: e.target.value.toUpperCase() })} /></Field>
        <Field label="Product name" req><input value={v.name || ''} onChange={s('name')} /></Field>
        <Field label="Category"><Select value={v.category} onChange={s('category')} options={CATEGORIES.map((c) => [c, c])} /></Field>
        <Field label="Shade"><input value={v.shade || ''} onChange={s('shade')} /></Field>
        <Field label="Variant"><input value={v.variant || ''} onChange={s('variant')} /></Field>
        <Field label="Size"><input value={v.size || ''} onChange={s('size')} placeholder="5 ml" /></Field>
        <Field label="Unit"><Select value={v.unit} onChange={s('unit')} allowEmpty={false} options={[['pcs', 'pcs'], ['ml', 'ml'], ['g', 'g'], ['set', 'set']]} /></Field>
        <Field label="Manufacturer"><Select value={v.manufacturer_id} onChange={s('manufacturer_id')} options={(lookups?.parties || []).filter((p: any) => p.categories.includes('manufacturer')).map((p: any) => [p.id, p.name])} /></Field>
        <Field label="HSN code"><input value={v.hsn || ''} onChange={s('hsn')} /></Field>
        <Field label="Base cost" hint="Used until a batch cost is known"><input type="number" value={v.base_cost ?? ''} onChange={s('base_cost')} /></Field>
        <Field label="MRP"><input type="number" value={v.mrp ?? ''} onChange={s('mrp')} /></Field>
        <Field label="Selling price"><input type="number" value={v.selling_price ?? ''} onChange={s('selling_price')} /></Field>
        <Field label="GST %"><Select value={String(v.gst_rate)} onChange={s('gst_rate')} allowEmpty={false} options={[['0', '0%'], ['5', '5%'], ['12', '12%'], ['18', '18%'], ['28', '28%']]} /></Field>
        <Field label="Current discount %"><input type="number" value={v.current_discount ?? ''} onChange={s('current_discount')} /></Field>
        <Field label="Max allowed discount %"><input type="number" value={v.max_discount ?? ''} onChange={s('max_discount')} /></Field>
        <Field label="Reorder level"><input type="number" value={v.reorder_level ?? ''} onChange={s('reorder_level')} /></Field>
        <Field label="Status"><Select value={v.status} onChange={s('status')} allowEmpty={false} options={[['active', 'Active'], ['on_hold', 'On hold'], ['inactive', 'Discontinued']]} /></Field>
        <Field label="Notes" full><textarea value={v.notes || ''} onChange={s('notes')} /></Field>
      </div>
    </Drawer>
  );
}

function MovementForm({ init, onClose, onDone }: any) {
  const { lookups, can } = useApp();
  const { run, busy } = useAction();
  const [v, setV] = useState<any>({ type: 'transfer', date: today(), ...init });
  const s = (k: string) => (e: any) => setV({ ...v, [k]: e?.target ? e.target.value : e });
  const { data: stock } = useApi<any[]>(v.product_id ? `stock?product_id=${v.product_id}` : null, [v.product_id]);
  const locs: any[] = lookups?.locations || [];
  const needFrom = !['reserve', 'adjust_in', 'release', 'return_to_stock'].includes(v.type) || v.type === 'reserve';
  const needTo = ['transfer', 'event_allocation', 'event_return', 'release', 'return_to_stock', 'adjust_in'].includes(v.type);
  const approval = ['write_off', 'expiry_removal', 'adjust_out', 'adjust_in'].includes(v.type);
  return (
    <Drawer title="Stock movement" onClose={onClose} wide
      foot={<><button className="btn" onClick={onClose}>Cancel</button>{approval && can('inventory', 'approve') && <button className="btn" disabled={busy} onClick={async () => (await run(() => post('stock/movements', { ...v, approve_now: true }), 'Done')) && onDone()}>Submit & approve</button>}<button className="btn primary" disabled={busy} onClick={async () => (await run(() => post('stock/movements', v), approval ? 'Sent for approval' : 'Stock moved')) && onDone()}>{approval ? 'Submit for approval' : 'Move stock'}</button></>}>
      <div className="form">
        <Field label="Movement" req full><Select value={v.type} onChange={s('type')} allowEmpty={false} options={MOVES} /></Field>
        <Field label="Product" req><Select value={v.product_id} onChange={(x) => setV({ ...v, product_id: x, batch_id: '' })} options={(lookups?.products || []).map((p: any) => [p.id, `${p.name}${p.shade ? ' – ' + p.shade : ''} (${p.sku})`])} /></Field>
        <Field label="Quantity" req><input type="number" value={v.qty || ''} onChange={s('qty')} /></Field>
        {needFrom && v.type !== 'release' && <Field label="From location" req><Select value={v.from_location_id} onChange={s('from_location_id')} options={locs.map((l) => [l.id, `${l.name} (${title(l.type)})`])} /></Field>}
        {(v.type === 'return_to_stock') && <Field label="From"><Select value={v.from_location_id} onChange={s('from_location_id')} options={locs.filter((l) => l.type === 'returns').map((l) => [l.id, l.name])} placeholder="Returns Area" /></Field>}
        {needTo && <Field label="To location" req><Select value={v.to_location_id} onChange={s('to_location_id')} options={locs.filter((l) => String(l.id) !== String(v.from_location_id)).map((l) => [l.id, `${l.name} (${title(l.type)})`])} /></Field>}
        <Field label="Batch" hint="Leave blank to pick earliest expiry first"><Select value={v.batch_id} onChange={s('batch_id')} options={Array.from(new Map((stock || []).filter((x) => !v.from_location_id || String(x.location_id) === String(v.from_location_id)).map((x) => [x.batch_id, x])).values()).map((x: any) => [x.batch_id, `${x.batch_no || '—'} · ${qty(x.qty)} at ${x.location}${x.expiry_date ? ' · exp ' + fdate(x.expiry_date) : ''}`])} placeholder="Auto (FEFO)" /></Field>
        <Field label="Date"><input type="date" value={v.date} onChange={s('date')} /></Field>
        <Field label="Received by"><input value={v.received_by || ''} onChange={s('received_by')} /></Field>
        <Field label={approval ? 'Reason (required)' : 'Reason / note'} full><textarea value={v.reason || ''} onChange={s('reason')} /></Field>
      </div>
      {stock && stock.length > 0 && (
        <div className="card mt"><div className="card-head"><h3>Current stock of this product</h3></div>
          <Table search={false} rows={stock} cols={[{ k: 'location', label: 'Location' }, { k: 'batch_no', label: 'Batch' }, { k: 'expiry_date', label: 'Expiry', render: (r) => <span className={r.expired ? 'neg' : ''}>{fdate(r.expiry_date)}</span> }, { k: 'qty', label: 'Qty', num: true, sum: true }]} />
        </div>
      )}
      {approval && <div className="warn-box mt">Write-offs and adjustments change stock value in the books, so they need approval. Nothing moves until it’s approved.</div>}
    </Drawer>
  );
}

export function Inventory() {
  const { can, query, nav, reloadLookups } = useApp();
  const [tab, setTab] = useState(query.get('tab') || 'products');
  const [cat, setCat] = useState('');
  const [prod, setProd] = useState<any>(null);
  const [move, setMove] = useState<any>(null);
  const [loc, setLoc] = useState<any>(null);
  const [batch, setBatch] = useState<any>(null);
  const focus = query.get('product');
  const { data: products, reload } = useApi<any[]>(`products${qs({ category: cat })}`, [cat]);
  const { data: stock } = useApi<any[]>(tab === 'stock' || tab === 'alerts' ? `stock${qs({ product_id: focus || '' })}` : null, [tab, focus]);
  const { data: batches } = useApi<any[]>(tab === 'batches' || tab === 'alerts' ? 'stock/batches' : null, [tab]);
  const { data: moves } = useApi<any[]>(tab === 'movements' ? `stock/movements${qs({ product_id: focus || '' })}` : null, [tab, focus]);
  const { data: locs, reload: reloadLocs } = useApi<any[]>(tab === 'locations' ? 'locations' : null, [tab]);
  const { data: hist } = useApi<any[]>(batch ? `stock/batches/${batch.id}/history` : null, [batch]);
  const { run, busy } = useAction();
  const del = useSuperDelete();
  const totals = (products || []).reduce((a, p) => ({ avail: a.avail + Number(p.available), gst: a.gst + Number(p.available_gst || 0), value: a.value + Number(p.stock_value), low: a.low + (Number(p.reorder_level) > 0 && Number(p.available) <= Number(p.reorder_level) ? 1 : 0), dmg: a.dmg + Number(p.damaged) }), { avail: 0, gst: 0, value: 0, low: 0, dmg: 0 });
  const { data: pack, reload: reloadPack } = useApi<any>(tab === 'packaging' ? 'stock/packaging' : null, [tab]);
  const ask = useAsk();
  const [bulkEdit, setBulkEdit] = useState<any>(null);
  const t = today();
  const in90 = new Date(Date.now() + 90 * 864e5).toISOString().slice(0, 10);
  return (
    <div>
      <PageHead title="Inventory & Warehouse" sub="Finished goods and packaging stock by product, shade, batch and location">
        {can('inventory', 'create') && <button className="btn" onClick={() => setMove({ product_id: focus || '' })}>Move / adjust stock</button>}
        {can('inventory', 'create') && <button className="btn primary" onClick={() => setProd({})}>+ Product</button>}
      </PageHead>
      <div className="grid g4" style={{ marginBottom: 14 }}>
        <Stat label="Sellable units" value={qty(totals.avail)} sub={`${qty(totals.gst)} with GST bill · ${qty(totals.avail - totals.gst)} without GST`} />
        <Stat label="Stock value (at cost)" value={inr0(totals.value)} />
        <Stat label="Low-stock products" value={totals.low} tone={totals.low ? 'neg' : ''} onClick={() => setTab('alerts')} />
        <Stat label="Damaged units" value={qty(totals.dmg)} onClick={() => setTab('stock')} />
      </div>
      <Tabs tabs={[['products', 'Products'], ['stock', 'Stock by location'], ['packaging', 'Packaging & leftovers'], ['batches', 'Batches & expiry'], ['movements', 'Movements'], ['alerts', 'Alerts'], ['locations', 'Locations']]} on={tab} set={setTab} />
      {focus && <div className="row" style={{ marginBottom: 10 }}><span className="chip">Filtered to one product</span><button className="link small" onClick={() => nav('/inventory')}>clear</button></div>}
      {tab === 'products' && (
        <div className="card">
          <Table rows={(focus ? (products || []).filter((p) => String(p.id) === focus) : products || []).map((p) => ({ ...p, non_gst: Number(p.available) - Number(p.available_gst || 0) }))} exportSet="products" onRow={(r) => setProd(r)}
            bulk={{ kind: 'products', name: 'products', importKind: 'products', actions: (rows) => can('inventory', 'edit') && <button className="btn sm primary" onClick={() => setBulkEdit({ ids: rows.map((r) => r.id), n: rows.length, changes: {} })}>Edit selected</button> }}
            tools={<Select value={cat} onChange={setCat} options={CATEGORIES.map((c) => [c, c])} placeholder="All categories" />}
            cols={[
              { k: 'sku', label: 'SKU', render: (r) => <span className="mono">{r.sku}</span> },
              { k: 'name', label: 'Product', render: (r) => <div><b>{r.name}</b>{r.shade && ` – ${r.shade}`}<div className="small muted">{[r.category, r.variant, r.size].filter(Boolean).join(' · ')}</div></div>, text: (r) => `${r.name} ${r.shade} ${r.sku}` },
              { k: 'mrp', label: 'MRP', money: true }, { k: 'available', label: 'Available', num: true, sum: true, render: (r) => <b className={Number(r.reorder_level) > 0 && Number(r.available) <= Number(r.reorder_level) ? 'neg' : ''}>{qty(r.available)}</b> },
              { k: 'available_gst', label: 'With GST bill', num: true, sum: true }, { k: 'non_gst', label: 'Without GST', num: true, sum: true },
              { k: 'at_vendors', label: 'At vendors', num: true, sum: true },
              { k: 'reserved', label: 'Reserved', num: true, sum: true }, { k: 'damaged', label: 'Damaged', num: true, sum: true }, { k: 'expired', label: 'Expired', num: true, sum: true }, { k: 'sold', label: 'Sold', num: true, sum: true },
              { k: 'stock_value', label: 'Value', money: true, sum: true }, { k: 'status', label: 'Status', render: (r) => <Badge s={r.status} /> },
            ]} />
        </div>
      )}
      {tab === 'stock' && (
        <div className="card">
          <Table rows={stock} bulk={{ name: 'stock-by-location', noDelete: true }} exportSet="stock" cols={[
            { k: 'name', label: 'Product', render: (r) => <div><b>{r.name}</b>{r.shade && ` – ${r.shade}`}<div className="small muted mono">{r.sku}</div></div>, text: (r) => `${r.name} ${r.shade} ${r.sku} ${r.location}` },
            { k: 'location', label: 'Location', render: (r) => <div>{r.location}<div className="small muted">{title(r.location_type)}</div></div> },
            { k: 'batch_no', label: 'Batch' }, { k: 'expiry_date', label: 'Expiry', render: (r) => <span className={r.expired ? 'neg' : r.near_expiry ? 'small' : ''}>{fdate(r.expiry_date)} {r.expired && <Badge s="expired" />}{r.near_expiry && !r.expired && <Badge s="pending">Near</Badge>}</span> },
            { k: 'gst_billed', label: 'GST', render: (r) => r.gst_billed ? <Badge s="approved">GST bill</Badge> : <span className="small muted">Without GST</span>, text: (r) => (r.gst_billed ? 'GST' : 'Without GST') },
            { k: 'qty', label: 'Qty', num: true, sum: true }, { k: 'unit_cost', label: 'Unit cost', money: true },
          ]} />
        </div>
      )}
      {tab === 'packaging' && (!pack ? <Loading /> : (
        <div className="stack">
          <div className="grid g4">
            <Stat hero label="Packaging in stock" value={qty(pack.totals.units)} sub={`Worth ${inr0(pack.totals.value)} at cost`} />
            <Stat label="Left over (not needed by open orders)" value={qty(pack.totals.leftover_units)} sub={`Worth ${inr0(pack.totals.leftover_value)}`} />
            <Stat label="Items" value={pack.items.length} />
            <Stat label="Used in deliveries so far" value={qty(pack.items.reduce((a: number, x: any) => a + x.used, 0))} />
          </div>
          <div className="info-box small">Containers, tubes and other packaging — printed or plain — wherever they are (your warehouse, a printer, a manufacturer). <b>Needed</b> = what open manufacturing orders still need; <b>Left over</b> = spare stock you can use for the next order, bring back, or write off.</div>
          {!pack.items.length && <div className="card card-pad empty">No packaging items yet. Add products with the category “Packaging Materials”.</div>}
          {pack.items.map((x: any) => (
            <div key={x.id} className="card">
              <div className="card-head">
                <div><h3 style={{ margin: 0 }}>{x.name}{x.shade ? ` – ${x.shade}` : ''}</h3><div className="small muted">{[x.sku, x.size, x.variant].filter(Boolean).join(' · ')} · cost {inr(x.unit_cost)} / {x.unit || 'pc'}</div></div>
                <div className="row" style={{ gap: 16 }}>
                  <span className="small">In stock <b>{qty(x.total)}</b></span>
                  <span className="small">Needed <b>{qty(x.needed)}</b></span>
                  <span className="small">Left over <b className={x.leftover < 0 ? 'neg' : 'pos'}>{x.leftover < 0 ? `short ${qty(-x.leftover)}` : qty(x.leftover)}</b>{x.leftover > 0 && <span className="muted"> ({inr0(x.leftover_value)})</span>}</span>
                  {can('inventory', 'edit') && <button className="btn sm" onClick={async () => { const n = await ask({ title: `Note for ${x.name}${x.shade ? ' – ' + x.shade : ''}`, label: 'Where / condition / plan (e.g. 950 printed, kept at Ambala for next batch)', initial: x.notes || '' }); if (n !== null && (await run(() => patch(`products/${x.id}`, { notes: n }), 'Note saved'))) reloadPack(); }}>Note</button>}
                </div>
              </div>
              {x.notes && <div className="small" style={{ padding: '0 14px 8px' }}>📝 {x.notes}</div>}
              <Table search={false} rows={x.locations} cols={[
                { k: 'location', label: 'Where', render: (r) => <div>{r.location}<div className="small muted">{title(r.location_type)}{r.party_name ? ` · ${r.party_name}` : ''}</div></div> },
                { k: 'qty', label: 'Qty', num: true, sum: true }, { k: 'value', label: 'Value', money: true, sum: true },
                { k: 'x', label: '', render: (r) => can('inventory', 'create') && <span className="row" style={{ gap: 4 }}><button className="btn sm" onClick={() => setMove({ type: 'transfer', product_id: x.id, from_location_id: r.location_id })}>Move</button><button className="btn sm ghost" onClick={() => setMove({ type: 'write_off', product_id: x.id, from_location_id: r.location_id })}>Write off</button></span> },
              ]} empty={<div className="empty">None in stock</div>} />
              {x.orders.length > 0 && <div className="small muted" style={{ padding: '8px 14px' }}>Needed for: {x.orders.map((o: any) => `${o.code} (${o.party}) ${qty(o.qty)}`).join(' · ')}</div>}
            </div>
          ))}
        </div>
      ))}
      {tab === 'batches' && (
        <div className="card">
          <Table rows={batches} bulk={{ name: 'batches', noDelete: true }} onRow={(r) => setBatch(r)} cols={[
            { k: 'batch_no', label: 'Batch', render: (r) => <span><span className="mono">{r.batch_no}</span> {r.gst_billed && <Badge s="approved">GST</Badge>}</span> }, { k: 'name', label: 'Product', render: (r) => `${r.name}${r.shade ? ' – ' + r.shade : ''}` },
            { k: 'mfg_date', label: 'Mfg', render: (r) => fdate(r.mfg_date) }, { k: 'expiry_date', label: 'Expiry', render: (r) => <span className={r.expiry_date && r.expiry_date < t ? 'neg' : ''}>{fdate(r.expiry_date)}</span> },
            { k: 'received_date', label: 'Received', render: (r) => fdate(r.received_date) }, { k: 'unit_cost', label: 'Unit cost', money: true }, { k: 'qty', label: 'In stock', num: true, sum: true },
          ]} />
        </div>
      )}
      {tab === 'movements' && (
        <div className="card">
          <Table rows={moves} bulk={{ kind: 'movements', name: 'stock-movements' }} exportSet="movements" cols={[
            { k: 'code', label: 'ID', render: (r) => <div><span className="mono">{r.code}</span><div className="small muted">{fdate(r.movement_date)}</div></div> },
            { k: 'movement_type', label: 'Type', render: (r) => title(r.movement_type) },
            { k: 'name', label: 'Product', render: (r) => <div>{r.name}{r.shade ? ` – ${r.shade}` : ''}<div className="small muted">{r.batch_no}</div></div> },
            { k: 'qty', label: 'Qty', num: true }, { k: 'from_name', label: 'From', render: (r) => r.from_name || '—' }, { k: 'to_name', label: 'To', render: (r) => r.to_name || '—' },
            { k: 'reason', label: 'Reason' }, { k: 'status', label: 'Status', render: (r) => <Badge s={r.status} /> },
            { k: 'x', label: '', render: (r) => ['inventory', 'events', null, ''].includes(r.ref_module) && ['completed', 'pending_approval'].includes(r.status) ? <SuperActions small onDelete={async () => { if (await del(`stock/movements/${r.id}`, r.code, 'The stock goes back to how it was before this movement (any write-off value is reversed too).')) { reload(); } }} /> : null },
          ]} />
        </div>
      )}
      {tab === 'alerts' && (
        <div className="grid g2">
          <div className="card"><div className="card-head"><h3>Low / out of stock</h3></div>
            <Table search={false} rows={(products || []).filter((p) => Number(p.reorder_level) > 0 && Number(p.available) <= Number(p.reorder_level))} cols={[{ k: 'name', label: 'Product', render: (r) => `${r.name}${r.shade ? ' – ' + r.shade : ''}` }, { k: 'available', label: 'Available', num: true }, { k: 'reorder_level', label: 'Reorder at', num: true }]} empty={<div className="empty">All good</div>} />
          </div>
          <div className="card"><div className="card-head"><h3>Expired or expiring in 90 days</h3></div>
            <Table search={false} rows={(stock || []).filter((s) => s.expiry_date && s.expiry_date <= in90)} cols={[{ k: 'name', label: 'Product', render: (r) => `${r.name}${r.shade ? ' – ' + r.shade : ''}` }, { k: 'batch_no', label: 'Batch' }, { k: 'location', label: 'Where' }, { k: 'expiry_date', label: 'Expiry', render: (r) => <span className={r.expired ? 'neg' : ''}>{fdate(r.expiry_date)}</span> }, { k: 'qty', label: 'Qty', num: true }]} empty={<div className="empty">Nothing expiring soon</div>} />
          </div>
        </div>
      )}
      {tab === 'locations' && (
        <div className="card">
          <div className="card-head"><h3>Warehouses & stock locations</h3>{can('inventory', 'manage') && <button className="btn sm" onClick={() => setLoc({ type: 'warehouse' })}>+ Location</button>}</div>
          <Table search={false} rows={locs} cols={[{ k: 'name', label: 'Location' }, { k: 'type', label: 'Type', render: (r) => title(r.type) }, { k: 'party_name', label: 'Belongs to', render: (r) => r.party_name || <span className="muted">—</span> }, { k: 'address', label: 'Address' }, { k: 'units', label: 'Units', num: true, sum: true },
            { k: 'x', label: '', render: (r) => <span className="row" style={{ gap: 4 }}>{can('inventory', 'manage') && <button className="btn sm ghost" onClick={() => setLoc({ ...r, editing: true })}>Edit</button>}<SuperActions small onDelete={async () => { if (await del(`locations/${r.id}`, r.name, 'Only an empty location can be deleted.')) { reloadLocs(); reloadLookups(); } }} /></span> }]} />
        </div>
      )}
      {prod && <ProductForm init={prod} onClose={() => setProd(null)} onDone={() => { setProd(null); reload(); }} />}
      {move && <MovementForm init={move} onClose={() => setMove(null)} onDone={() => { setMove(null); reload(); }} />}
      {loc && (
        <Modal title={loc.editing ? `Edit ${loc.name}` : 'New location'} onClose={() => setLoc(null)} foot={<><button className="btn" onClick={() => setLoc(null)}>Cancel</button><button className="btn primary" disabled={busy} onClick={async () => { if (await run(() => (loc.editing ? patch(`locations/${loc.id}`, { name: loc.name, address: loc.address, party_id: loc.party_id || null }) : post('locations', loc)), loc.editing ? 'Location saved' : 'Location added')) { setLoc(null); reloadLocs(); reloadLookups(); } }}>{loc.editing ? 'Save' : 'Add'}</button></>}>
          <div className="form" style={{ gridTemplateColumns: '1fr' }}>
            <Field label="Name"><input value={loc.name || ''} onChange={(e) => setLoc({ ...loc, name: e.target.value })} /></Field>
            {!loc.editing && <Field label="Type"><Select value={loc.type} onChange={(x) => setLoc({ ...loc, type: x })} allowEmpty={false} options={LOC_TYPES} /></Field>}
            {['manufacturer', 'third_party'].includes(loc.type) && <Field label="Belongs to (contact)" hint="Their portal shows what LUÉRIST stock is kept here"><PartyPicker value={loc.party_id || ''} onChange={(x) => setLoc({ ...loc, party_id: x })} /></Field>}
            <Field label="Address"><input value={loc.address || ''} onChange={(e) => setLoc({ ...loc, address: e.target.value })} /></Field>
          </div>
        </Modal>
      )}
      {bulkEdit && (
        <Modal title={`Edit ${bulkEdit.n} product(s)`} onClose={() => setBulkEdit(null)} foot={<><button className="btn" onClick={() => setBulkEdit(null)}>Cancel</button><button className="btn primary" disabled={busy} onClick={async () => { const r: any = await run(() => post('bulk/products', bulkEdit), 'Products updated'); if (r) { setBulkEdit(null); reload(); reloadLookups(); } }}>Save</button></>}>
          <div className="info-box small">Only filled fields change; blank fields stay as they are. Prices also accept a change like <b>+10%</b> or <b>-5%</b>.</div>
          <div className="form mt">
            {[['selling_price', 'Selling price (₹)'], ['mrp', 'MRP (₹)'], ['gst_rate', 'GST %'], ['reorder_level', 'Reorder level'], ['max_discount', 'Max discount %'], ['hsn', 'HSN code']].map(([k, l]) => (
              <Field key={k} label={l}><input value={bulkEdit.changes[k] ?? ''} onChange={(e) => setBulkEdit({ ...bulkEdit, changes: { ...bulkEdit.changes, [k]: e.target.value } })} /></Field>
            ))}
            <Field label="Category"><Select value={bulkEdit.changes.category || ''} onChange={(x) => setBulkEdit({ ...bulkEdit, changes: { ...bulkEdit.changes, category: x } })} options={CATEGORIES.map((c) => [c, c])} placeholder="No change" /></Field>
            <Field label="Status"><Select value={bulkEdit.changes.status || ''} onChange={(x) => setBulkEdit({ ...bulkEdit, changes: { ...bulkEdit.changes, status: x } })} options={[['active', 'Active'], ['on_hold', 'On hold'], ['inactive', 'Discontinued']]} placeholder="No change" /></Field>
          </div>
        </Modal>
      )}
      {batch && (
        <Drawer title={`Batch ${batch.batch_no}`} sub={`${batch.name}${batch.shade ? ' – ' + batch.shade : ''}`} onClose={() => setBatch(null)}>
          {!hist ? <Loading /> : <div className="card"><Table search={false} rows={hist} cols={[{ k: 'created_at', label: 'When', render: (r) => fdt(r.created_at) }, { k: 'movement_type', label: 'Type', render: (r) => title(r.movement_type) }, { k: 'qty', label: 'Qty', num: true }, { k: 'from_name', label: 'From' }, { k: 'to_name', label: 'To' }, { k: 'status', label: 'Status', render: (r) => <Badge s={r.status} /> }]} /></div>}
        </Drawer>
      )}
    </div>
  );
}
