'use client';
import React, { useState } from 'react';
import { useApi, useApp, useAction, useAsk, post, patch, PageHead, Table, Badge, Drawer, KV, inr, inr0, fdate, fdt, title, Field, Select, Loading, Stat, Tabs, qs, Modal, ErrorBox, AddressFields } from '../ui';
import { PaymentForm } from './Finance';

const CATS: [string, string][] = [['manufacturer', 'Manufacturer'], ['supplier', 'Supplier'], ['wallet_holder', 'Wallet holder'], ['employee', 'Employee'], ['influencer', 'Influencer'], ['customer', 'Customer'], ['lender', 'Lender / investor'], ['organizer', 'Event organizer'], ['transporter', 'Transporter'], ['service_provider', 'Service provider'], ['vendor', 'Vendor'], ['other', 'Other']];
const PIPE: [string, string][] = [['prospect', 'Prospect'], ['contacted', 'Contacted'], ['negotiation', 'Negotiation'], ['sample_stage', 'Sample stage'], ['active', 'Active'], ['on_hold', 'On hold'], ['inactive', 'Inactive'], ['rejected', 'Rejected']];
const SUPPLIER_TYPES = ['Container Supplier', 'Label Printer', 'Monocarton Supplier', 'Raw Material Supplier', 'Packaging Supplier', 'Wholesale Supplier', 'Accessories Supplier', 'Other Material Supplier'];

export function PartyForm({ init, onClose, onDone }: { init: any; onClose: () => void; onDone: (p: any) => void }) {
  const { reloadLookups } = useApp();
  const { run, busy } = useAction();
  const [v, setV] = useState<any>({ categories: init.categories || [init.category || 'other'], profile: {}, ...init });
  const [dup, setDup] = useState<any>(null);
  const s = (k: string) => (e: any) => setV({ ...v, [k]: e?.target ? e.target.value : e });
  const pf = (k: string) => (e: any) => setV({ ...v, profile: { ...v.profile, [k]: e?.target ? e.target.value : e } });
  const has = (c: string) => v.categories.includes(c);
  const save = async (force = false) => {
    try {
      const body = { ...v, force };
      const r = await (v.id ? patch(`parties/${v.id}`, body) : post('parties', body));
      reloadLookups();
      onDone(r);
    } catch (e: any) {
      if (e.status === 409 && e.details?.duplicate) setDup({ ...e.details.duplicate, msg: e.message });
      else run(() => Promise.reject(e));
    }
  };
  return (
    <Drawer title={v.id ? `Edit ${v.name}` : 'New contact'} onClose={onClose} wide
      foot={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={busy} onClick={() => save()}>{v.id ? 'Save changes' : 'Create'}</button></>}>
      {dup && (
        <div className="warn-box" style={{ marginBottom: 14 }}>
          {dup.msg}
          <div className="row mt">
            <button className="btn sm" onClick={async () => {
              const ex = await (await fetch(`/api/parties/${dup.id}`)).json();
              const cats = Array.from(new Set([...(ex.data?.categories || dup.categories), ...v.categories]));
              const r = await run(() => patch(`parties/${dup.id}`, { categories: cats }), 'Linked to existing profile');
              if (r) { reloadLookups(); onDone(r); }
            }}>Link to existing profile</button>
            <button className="btn sm ghost" onClick={() => save(true)}>Create separate anyway</button>
          </div>
        </div>
      )}
      <div className="form">
        <Field label="Categories" req full hint="A person or company can be in several categories — one profile, no duplicates">
          <div className="row">{CATS.map(([k, l]) => (
            <label key={k} className="check chip" style={{ padding: '4px 10px', background: has(k) ? 'var(--rose-100)' : undefined }}>
              <input type="checkbox" checked={has(k)} onChange={(e) => setV({ ...v, categories: e.target.checked ? [...v.categories, k] : v.categories.filter((x: string) => x !== k) })} />{l}
            </label>
          ))}</div>
        </Field>
        <Field label={has('manufacturer') || has('supplier') ? 'Company name' : 'Name'} req><input value={v.name || ''} onChange={s('name')} /></Field>
        <Field label="Contact person"><input value={v.contact_person || ''} onChange={s('contact_person')} /></Field>
        <Field label="Phone"><input value={v.phone || ''} onChange={s('phone')} /></Field>
        <Field label="WhatsApp"><input value={v.whatsapp || ''} onChange={s('whatsapp')} /></Field>
        <Field label="Email"><input type="email" value={v.email || ''} onChange={s('email')} /></Field>
        <Field label="Designation"><input value={v.designation || ''} onChange={s('designation')} /></Field>
        <AddressFields value={v} onChange={(a) => setV({ ...v, ...a })} />
        <Field label="GSTIN" hint="If registered"><input value={v.gstin || ''} onChange={(e) => setV({ ...v, gstin: e.target.value.toUpperCase() })} /></Field>
        {has('manufacturer') && (
          <div className="fieldset">
            <div className="legend">Manufacturer profile</div>
            <div className="form three">
              <Field label="Status"><Select value={v.mfr_status || 'prospect'} onChange={s('mfr_status')} options={PIPE} allowEmpty={false} /></Field>
              <Field label="Products manufactured"><input value={v.profile.products || ''} onChange={pf('products')} placeholder="Lip gloss, sunscreen…" /></Field>
              <Field label="MOQ"><input value={v.profile.moq || ''} onChange={pf('moq')} /></Field>
              <Field label="Payment terms"><input value={v.profile.payment_terms || ''} onChange={pf('payment_terms')} placeholder="50% advance, 50% on dispatch" /></Field>
              <Field label="Lead time"><input value={v.profile.lead_time || ''} onChange={pf('lead_time')} placeholder="30 days" /></Field>
              <Field label="Licence / registration"><input value={v.profile.licence || ''} onChange={pf('licence')} placeholder="Cosmetic mfg licence no." /></Field>
            </div>
          </div>
        )}
        {has('supplier') && (
          <div className="fieldset">
            <div className="legend">Supplier profile</div>
            <div className="form three">
              <Field label="Status"><Select value={v.supplier_status || 'prospect'} onChange={s('supplier_status')} options={PIPE} allowEmpty={false} /></Field>
              <Field label="Supplier type"><Select value={v.profile.supplier_type} onChange={pf('supplier_type')} options={SUPPLIER_TYPES.map((t) => [t, t])} /></Field>
              <Field label="Supplied products"><input value={v.profile.supplied_products || ''} onChange={pf('supplied_products')} /></Field>
              <Field label="MOQ"><input value={v.profile.supplier_moq || ''} onChange={pf('supplier_moq')} /></Field>
              <Field label="Price list / rates"><input value={v.profile.price_list || ''} onChange={pf('price_list')} /></Field>
              <Field label="Lead time"><input value={v.profile.supplier_lead_time || ''} onChange={pf('supplier_lead_time')} /></Field>
              <Field label="Payment terms"><input value={v.profile.supplier_payment_terms || ''} onChange={pf('supplier_payment_terms')} /></Field>
            </div>
          </div>
        )}
        {has('influencer') && (
          <div className="fieldset">
            <div className="legend">Influencer profile</div>
            <div className="form three">
              <Field label="Instagram"><input value={v.profile.instagram || ''} onChange={pf('instagram')} placeholder="@handle" /></Field>
              <Field label="YouTube"><input value={v.profile.youtube || ''} onChange={pf('youtube')} /></Field>
              <Field label="Other platforms"><input value={v.profile.other_platforms || ''} onChange={pf('other_platforms')} /></Field>
              <Field label="Followers"><input type="number" value={v.profile.followers || ''} onChange={pf('followers')} /></Field>
              <Field label="Avg. reel views"><input type="number" value={v.profile.avg_views || ''} onChange={pf('avg_views')} /></Field>
              <Field label="Engagement rate %"><input type="number" value={v.profile.engagement || ''} onChange={pf('engagement')} /></Field>
              <Field label="Niche"><Select value={v.profile.niche} onChange={pf('niche')} options={['Beauty', 'Skincare', 'Makeup', 'Lifestyle', 'Fashion', 'College / student', 'Other'].map((x) => [x, x])} /></Field>
              <Field label="Audience location"><input value={v.profile.audience_location || ''} onChange={pf('audience_location')} /></Field>
              <Field label="Audience gender / age"><input value={v.profile.audience || ''} onChange={pf('audience')} placeholder="80% women, 18–24" /></Field>
              <Field label="Commercial rates"><input value={v.profile.rates || ''} onChange={pf('rates')} placeholder="Reel ₹5,000 · Story ₹1,500" /></Field>
              <Field label="Accepts barter?"><Select value={v.profile.barter} onChange={pf('barter')} options={[['yes', 'Yes'], ['no', 'No'], ['depends', 'Depends']]} /></Field>
              <Field label="Payment details (UPI / bank)"><input value={v.profile.payment_details || ''} onChange={pf('payment_details')} /></Field>
              <Field label="Rating (1–5)"><input type="number" min={1} max={5} value={v.profile.rating || ''} onChange={pf('rating')} /></Field>
              <Field label="Managed by"><input value={v.profile.manager || ''} onChange={pf('manager')} placeholder="Agency / manager contact" /></Field>
              <Field label="Status"><Select value={v.profile.influencer_status || 'active'} onChange={pf('influencer_status')} options={[['active', 'Active'], ['blacklisted', 'Blacklisted'], ['inactive', 'Inactive']]} allowEmpty={false} /></Field>
            </div>
          </div>
        )}
        {(has('organizer') || has('transporter') || has('service_provider') || has('vendor')) && (
          <div className="fieldset">
            <div className="legend">Business details</div>
            <div className="form three">
              <Field label="Services / what they provide"><input value={v.profile.services || ''} onChange={pf('services')} /></Field>
              <Field label="Payment details (UPI / bank)"><input value={v.profile.payment_details || ''} onChange={pf('payment_details')} /></Field>
              <Field label="Website / social"><input value={v.profile.website || ''} onChange={pf('website')} /></Field>
            </div>
          </div>
        )}
        {has('wallet_holder') && (
          <div className="fieldset">
            <div className="legend">Wallet holder</div>
            <div className="form three">
              <Field label="Authorized payment limit"><input type="number" value={v.profile.payment_limit || ''} onChange={pf('payment_limit')} /></Field>
              {!v.id && <Field label="Opening balance"><input type="number" value={v.opening_balance || ''} onChange={s('opening_balance')} /></Field>}
            </div>
          </div>
        )}
        <Field label="Account status"><Select value={v.status || 'active'} onChange={s('status')} options={[['active', 'Active'], ['inactive', 'Inactive']]} allowEmpty={false} /></Field>
        <Field label="Notes" full><textarea value={v.notes || ''} onChange={s('notes')} /></Field>
      </div>
    </Drawer>
  );
}

export function Parties({ category }: { category: string }) {
  const { can, nav, query } = useApp();
  const pipeline = category === 'manufacturer' || category === 'supplier';
  const [tab, setTab] = useState(pipeline ? 'active' : 'all');
  const [cat, setCat] = useState('');
  const [creating, setCreating] = useState(query.get('new') === '1');
  const effCat = category || cat;
  const { data } = useApi<any[]>(`parties${qs({ category: effCat })}`, [effCat]);
  const statusOf = (r: any) => (category === 'manufacturer' ? r.mfr_status : category === 'supplier' ? r.supplier_status : r.status);
  const rows = (data || []).filter((r) => !pipeline || tab === 'all' || (tab === 'active' ? statusOf(r) === 'active' : tab === 'pipeline' ? ['prospect', 'contacted', 'negotiation', 'sample_stage'].includes(statusOf(r)) : ['on_hold', 'inactive', 'rejected'].includes(statusOf(r))));
  const head = category === 'manufacturer' ? 'Manufacturers' : category === 'supplier' ? 'Suppliers' : category === 'customer' ? 'Customers' : 'Contact Directory';
  const mod = category === 'manufacturer' ? 'manufacturers' : category === 'supplier' ? 'suppliers' : 'contacts';
  return (
    <div>
      <PageHead title={head} sub={pipeline ? 'Active partners are kept separate from prospects still in negotiation' : 'One profile per person or company, linked to every record'}>
        {can(mod, 'create') && <button className="btn primary" onClick={() => setCreating(true)}>+ {category ? title(category) : 'Contact'}</button>}
      </PageHead>
      {pipeline && <Tabs tabs={[['active', 'Active'], ['pipeline', 'Prospects & negotiation'], ['other', 'On hold / inactive'], ['all', 'All']]} on={tab} set={setTab} />}
      <div className="card">
        <Table rows={data ? rows : null} bulk={{ kind: 'contacts', name: category || 'contacts', importKind: 'contacts' }} exportSet={category ? undefined : 'contacts'} onRow={(r) => nav(`/contacts/${r.id}`)}
          tools={!category && <Select value={cat} onChange={setCat} options={CATS} placeholder="All categories" />}
          cols={[
            { k: 'name', label: 'Name', render: (r) => <div><b>{r.name}</b><div className="small muted">{r.code}{r.contact_person ? ' · ' + r.contact_person : ''}</div></div>, text: (r) => `${r.name} ${r.code} ${r.phone}` },
            { k: 'categories', label: 'Category', render: (r) => r.categories.map((c: string) => <span key={c} className="chip">{title(c)}</span>) },
            { k: 'phone', label: 'Contact', render: (r) => <div>{r.phone || '—'}<div className="small muted">{r.email}</div></div> },
            { k: 'city', label: 'City' },
            ...(category === 'manufacturer' || category === 'supplier' ? [{ k: 'order_count', label: 'Orders', num: true }] : []),
            ...(category !== 'customer' ? [{ k: 'payable', label: 'We owe', money: true, sum: true }] : [{ k: 'receivable', label: 'Receivable', money: true, sum: true }]),
            { k: 'status', label: 'Status', render: (r) => <Badge s={statusOf(r)} /> },
          ]} />
      </div>
      {creating && <PartyForm init={{ category: category || 'other', categories: [category || 'other'], ...(category === 'manufacturer' ? { mfr_status: 'prospect' } : category === 'supplier' ? { supplier_status: 'prospect' } : {}) }} onClose={() => setCreating(false)} onDone={(p) => { setCreating(false); nav(`/contacts/${p.id}`); }} />}
    </div>
  );
}

export function PartyDetail({ id }: { id: number }) {
  const { can, nav, me, reloadLookups } = useApp();
  const ask = useAsk();
  const { data: p, reload, error } = useApi<any>(`parties/${id}`, [id]);
  const [edit, setEdit] = useState(false);
  const [login, setLogin] = useState<any>(null);
  const [cred, setCred] = useState<any>(null);
  const [pay, setPay] = useState<any>(null);
  const { run, busy } = useAction();
  if (error) return <ErrorBox error={error} />;
  if (!p) return <Loading />;
  const isMfr = p.categories.includes('manufacturer');
  const isSup = p.categories.includes('supplier');
  const isWh = p.categories.includes('wallet_holder');
  const portalCat = p.categories.find((c: string) => ['manufacturer', 'supplier', 'wallet_holder'].includes(c));
  return (
    <div>
      <PageHead title={p.name} crumbs={[[isMfr ? 'Manufacturers' : isSup ? 'Suppliers' : 'Contacts', isMfr ? '/manufacturers' : isSup ? '/suppliers' : '/contacts'], [p.code]]}
        sub={<>{p.categories.map((c: string) => <span key={c} className="chip">{title(c)}</span>)} {isMfr && <Badge s={p.mfr_status} />} {isSup && <Badge s={p.supplier_status} />}</>}>
        {(isMfr || isSup) && can('purchase_orders', 'create') && <button className="btn" onClick={() => nav(`/purchase-orders/new?party=${p.id}&type=${isMfr ? 'manufacturing' : 'supply'}`)}>+ New order</button>}
        {can('payments', 'create') && p.balances.total_payable + p.balances.reimbursement_payable > 0 && (
          <button className="btn" onClick={() => setPay(p.balances.reimbursement_payable > 0 ? { against_type: 'reimbursement', party_id: p.id, amount: p.balances.reimbursement_payable } : { against_type: 'advance', party_id: p.id })}>Record payment</button>
        )}
        {portalCat && can('users', 'create') && <button className="btn" onClick={() => setLogin({ username: (p.name || '').toLowerCase().replace(/[^a-z0-9]+/g, '.').replace(/^\.|\.$/g, '').slice(0, 30), category: portalCat })}>+ Portal login</button>}
        <button className="btn primary" onClick={() => setEdit(true)}>Edit</button>
        {(me.user.is_super_admin || can(isMfr ? 'manufacturers' : isSup ? 'suppliers' : 'contacts', 'cancel')) && <button className="btn danger" onClick={async () => {
          const open = p.orders.length;
          const r = await ask({
            title: `Delete ${p.name}?`, danger: true, confirm: open ? 'Delete contact & all orders' : 'Delete', label: 'Reason', required: true,
            body: open
              ? <div className="warn-box">{p.name} has <b>{open} order(s)</b>. {me.user.is_super_admin ? <>All of them will be deleted too — linked payments, bills and goods receipts are <b>reversed</b> in the books. Portal logins are switched off.</> : 'Only the Super Admin can delete a contact together with its orders.'}</div>
              : <div className="info-box">Contacts with money history are hidden (kept for the books); others are removed completely. Portal logins are switched off.</div>,
          });
          if (r === null) return;
          const res: any = await run(() => post(`parties/${p.id}/delete`, { force: open > 0, reason: r }), 'Contact deleted');
          if (res) { reloadLookups(); nav(isMfr ? '/manufacturers' : isSup ? '/suppliers' : '/contacts'); }
        }}>Delete</button>}
      </PageHead>
      <div className="grid g4">
        {(isMfr || isSup) && <Stat label="Payable (invoiced)" value={inr0(p.balances.payable_invoiced)} sub="Negative = advance paid" />}
        {(isMfr || isSup) && <Stat label="Goods received, bill pending" value={inr0(p.balances.goods_received_unbilled)} />}
        {(isMfr || isSup) && <Stat label="Total we owe" value={inr0(p.balances.total_payable)} tone={p.balances.total_payable > 0 ? 'neg' : ''} />}
        {isWh && p.wallet && <Stat hero label="Wallet balance" value={inr0(p.wallet.balance)} sub={`Limit ${inr0(p.wallet.meta?.payment_limit || 0)}`} />}
        {(isWh || p.balances.reimbursement_payable !== 0) && <Stat label="Reimbursement owed to them" value={inr0(p.balances.reimbursement_payable)} />}
        {p.balances.receivable !== 0 && <Stat label="Receivable from them" value={inr0(p.balances.receivable)} />}
        {(p.balances.loan || p.balances.borrowing) ? <Stat label="Loans / borrowings owed" value={inr0(p.balances.loan + p.balances.borrowing)} /> : null}
        <Stat label="Orders" value={p.orders.length} sub={`${p.orders.filter((o: any) => !['completed', 'cancelled'].includes(o.status)).length} open`} />
      </div>
      <div className="grid g3 mt">
        <div className="card card-pad">
          <h3>Profile</h3>
          <KV items={[['Contact person', p.contact_person], ['Phone', p.phone], ['WhatsApp', p.whatsapp], ['Email', p.email], ['Address', [p.address, p.city, p.state, p.pincode].filter(Boolean).join(', ')], ['GSTIN', p.gstin],
            ['Products', p.profile?.products || p.profile?.supplied_products], ['Supplier type', p.profile?.supplier_type], ['MOQ', p.profile?.moq || p.profile?.supplier_moq], ['Payment terms', p.profile?.payment_terms || p.profile?.supplier_payment_terms],
            ['Lead time', p.profile?.lead_time || p.profile?.supplier_lead_time], ['Licence', p.profile?.licence], ['Notes', p.notes]]} />
          {p.users.length > 0 && (<><h3 className="mt2">Portal logins</h3>{p.users.map((u: any) => <div key={u.id} className="small">@{u.username} · <Badge s={u.status} /> · last login {fdt(u.last_login_at)}</div>)}</>)}
        </div>
        <div className="card span2">
          <div className="card-head"><h3>Orders</h3></div>
          <Table search={false} rows={p.orders} onRow={(r) => nav(`/purchase-orders/${r.id}`)} cols={[
            { k: 'code', label: 'Order', render: (r) => <span className="mono">{r.code}</span> }, { k: 'order_date', label: 'Date', render: (r) => fdate(r.order_date) },
            { k: 'total', label: 'Total', money: true, sum: true }, { k: 'paid', label: 'Paid', money: true, sum: true }, { k: 'status', label: 'Status', render: (r) => <Badge s={r.status} /> },
          ]} empty={<div className="empty">No orders yet</div>} />
        </div>
      </div>
      <div className="card mt">
        <div className="card-head"><h3>Payment history</h3></div>
        <Table search={false} rows={p.payments} onRow={(r) => nav(`/payments?open=${r.id}`)} cols={[
          { k: 'code', label: 'Voucher', render: (r) => <span className="mono">{r.code}</span> }, { k: 'pay_date', label: 'Date', render: (r) => fdate(r.pay_date) },
          { k: 'direction', label: '', render: (r) => <Badge s={r.direction}>{r.direction === 'out' ? 'Out' : 'In'}</Badge> }, { k: 'amount', label: 'Amount', money: true },
          { k: 'purpose', label: 'Purpose' }, { k: 'reference', label: 'Ref' }, { k: 'status', label: 'Status', render: (r) => <Badge s={r.status} /> },
        ]} empty={<div className="empty">No payments</div>} />
      </div>
      {p.sales.length > 0 && (
        <div className="card mt"><div className="card-head"><h3>Purchases from LUÉRIST</h3></div>
          <Table search={false} rows={p.sales} onRow={(r) => nav(`/sales/${r.id}`)} cols={[{ k: 'invoice_no', label: 'Invoice' }, { k: 'order_date', label: 'Date', render: (r) => fdate(r.order_date) }, { k: 'total', label: 'Total', money: true, sum: true }, { k: 'payment_status', label: 'Payment', render: (r) => <Badge s={r.payment_status} /> }, { k: 'status', label: 'Status', render: (r) => <Badge s={r.status} /> }]} />
        </div>
      )}
      {edit && <PartyForm init={p} onClose={() => setEdit(false)} onDone={() => { setEdit(false); reload(); }} />}
      {pay && <PaymentForm init={pay} onClose={() => setPay(null)} onDone={() => { setPay(null); reload(); }} />}
      {login && (
        <Modal title="Create portal login" onClose={() => setLogin(null)} foot={<><button className="btn" onClick={() => setLogin(null)}>Cancel</button><button className="btn primary" disabled={busy} onClick={async () => { const r = await run(() => post(`parties/${p.id}/portal-user`, login), 'Login created'); if (r) { setLogin(null); setCred(r); reload(); } }}>Create</button></>}>
          <div className="form" style={{ gridTemplateColumns: '1fr' }}>
            <Field label="Portal type"><Select value={login.category} onChange={(x) => setLogin({ ...login, category: x })} allowEmpty={false} options={p.categories.filter((c: string) => ['manufacturer', 'supplier', 'wallet_holder'].includes(c)).map((c: string) => [c, title(c)])} /></Field>
            <Field label="Username"><input value={login.username} onChange={(e) => setLogin({ ...login, username: e.target.value })} /></Field>
            <Field label="Email (optional)"><input value={login.email || p.email || ''} onChange={(e) => setLogin({ ...login, email: e.target.value })} /></Field>
            <div className="info-box small">They will only see their own orders, payments{isWh ? ', wallet and assigned payment requests' : ''}.</div>
          </div>
        </Modal>
      )}
      {cred && (
        <Modal title="Share these login details" onClose={() => setCred(null)} foot={<button className="btn primary" onClick={() => setCred(null)}>Done</button>}>
          <p>Username: <b>{cred.username}</b></p>
          <div className="secret">{cred.temporary_password}</div>
          <p className="small muted">Temporary password — shown only once. They must change it at first sign-in.</p>
        </Modal>
      )}
    </div>
  );
}
