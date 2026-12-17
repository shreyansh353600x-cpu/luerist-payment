'use client';
import React, { useEffect, useState } from 'react';
import {
  useApi, useApp, useAction, useAsk, post, patch, get, PageHead, Table, Badge, Drawer, KV, inr, inr0, fdate, fdt, title, Field, Select, YesNo, PartyPicker, AccountPicker,
  SearchSelect, FileField, Files, Loading, Stat, today, r2, qty, DocLinks, ErrorBox, AddressInput, Tabs, api,
} from '../ui';
import { MODULE_DEFS, allFields, costSheet, type FieldDef, type ModuleDef } from '@/lib/modulesConfig';
import { ExpenseForm } from './Expenses';

// ───────────────────────── generic field rendering ─────────────────────────

function optList(f: FieldDef): [string, string][] {
  return (f.options || []).map((o) => (Array.isArray(o) ? o : [o, o])) as [string, string][];
}

function FilesInput({ value, onChange }: { value: number[]; onChange: (v: number[]) => void }) {
  const [meta, setMeta] = useState<Record<number, string>>({});
  const ids = (value || []).map(Number);
  return (
    <div>
      <div className="row">
        {ids.map((id) => (
          <span key={id} className="chip"><a href={`/api/files/${id}`} target="_blank" rel="noreferrer">📎 {meta[id] || `File #${id}`}</a> <button type="button" className="link small" onClick={() => onChange(ids.filter((x) => x !== id))}>✕</button></span>
        ))}
        <FileField value={null} label={ids.length ? '+ Add file' : 'Upload file'} onChange={(id, f) => { if (id) { setMeta({ ...meta, [id]: f?.name }); onChange([...ids, Number(id)]); } }} />
      </div>
    </div>
  );
}

function LinesInput({ f, value, onChange }: { f: FieldDef; value: any[]; onChange: (v: any[]) => void }) {
  const rows = value || [];
  const set = (i: number, k: string, x: any) => onChange(rows.map((r, j) => (j === i ? { ...r, [k]: x } : r)));
  return (
    <div style={{ border: '1px solid var(--line)', borderRadius: 12, overflow: 'auto' }}>
      <table className="lines">
        <thead><tr>{f.cols!.map((c) => <th key={c.k}>{c.label}</th>)}<th /></tr></thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={i}>
              {f.cols!.map((c) => <td key={c.k} style={{ minWidth: c.type === 'product' || c.type === 'party' ? 200 : c.type === 'number' || c.type === 'money' ? 90 : 130 }}><Input f={c} v={r} set={(k, x) => set(i, k, x)} small /></td>)}
              <td><button type="button" className="link small" onClick={() => onChange(rows.filter((_, j) => j !== i))}>remove</button></td>
            </tr>
          ))}
        </tbody>
      </table>
      <div style={{ padding: 8 }}><button type="button" className="btn sm" onClick={() => onChange([...rows, {}])}>+ Add row</button></div>
    </div>
  );
}

function Input({ f, v, set, small }: { f: FieldDef; v: any; set: (k: string, x: any) => void; small?: boolean }) {
  const { lookups } = useApp();
  const val = v[f.k];
  const on = (e: any) => set(f.k, e?.target ? e.target.value : e);
  switch (f.type) {
    case 'textarea': return <textarea value={val || ''} onChange={on} placeholder={f.placeholder} />;
    case 'number': case 'money': case 'percent': return <input type="number" step="any" value={val ?? ''} onChange={on} placeholder={f.placeholder} />;
    case 'date': return <input type="date" value={val || ''} onChange={on} />;
    case 'time': return <input type="time" value={val || ''} onChange={on} />;
    case 'url': return <input type="url" value={val || ''} onChange={on} placeholder="https://" />;
    case 'select': return <Select value={val} onChange={on} options={optList(f)} />;
    case 'yesno': return <YesNo value={!!val} onChange={(x) => set(f.k, x)} />;
    case 'party': return <PartyPicker value={val} onChange={(x) => set(f.k, x)} category={f.cats} allowCreate={!small} />;
    case 'user': return <Select value={val} onChange={on} options={(lookups?.users || []).map((u: any) => [u.id, u.full_name])} />;
    case 'product': return <SearchSelect value={val} onChange={(x) => set(f.k, x)} options={(lookups?.products || []).map((p: any) => ({ id: p.id, label: `${p.name}${p.shade ? ' – ' + p.shade : ''}`, sub: p.sku }))} placeholder="Search product…" />;
    case 'location': return <Select value={val} onChange={on} options={(lookups?.locations || []).map((l: any) => [l.id, l.name])} />;
    case 'account': return <AccountPicker value={val} onChange={(x) => set(f.k, x)} />;
    case 'file': return <FileField value={val} onChange={(x) => set(f.k, x)} />;
    case 'files': return <FilesInput value={val || []} onChange={(x) => set(f.k, x)} />;
    case 'address': return <AddressInput value={val || ''} onChange={(x) => set(f.k, x)} />;
    case 'lines': return <LinesInput f={f} value={val || []} onChange={(x) => set(f.k, x)} />;
    default: return <input value={val || ''} onChange={on} placeholder={f.placeholder} />;
  }
}

export function RecordForm({ module, init, onClose, onDone }: { module: string; init?: any; onClose: () => void; onDone: (r: any) => void }) {
  const def = MODULE_DEFS[module];
  const { can, me } = useApp();
  const { run, busy } = useAction();
  const editing = !!init?.id;
  const [v, setV] = useState<any>(() => {
    if (init?.id) return { ...init.data, ...init };
    const o: any = { ...(init || {}) };
    for (const f of allFields(def)) if (f.def !== undefined && o[f.k] === undefined) o[f.k] = f.def;
    return o;
  });
  const set = (k: string, x: any) => setV((p: any) => ({ ...p, [k]: x }));
  const body = () => {
    const out: any = {};
    for (const f of allFields(def)) if (f.k in v) out[f.k] = v[f.k];
    return out;
  };
  const save = async (then?: 'submit' | 'approve') => {
    const r: any = await run(() => (editing ? patch(`records/${module}/${init.id}`, body()) : post(`records/${module}`, body())), editing ? 'Saved' : `${def.singular} created`);
    if (!r) return;
    if (then) await run(() => post(`records/${module}/${r.id}/submit`, { approve_now: then === 'approve' }), then === 'approve' ? 'Approved' : 'Sent for approval');
    onDone(r);
  };
  const computed = module === 'costing' ? costSheet(v) : null;
  return (
    <Drawer wide title={editing ? `Edit ${init.code}` : `New ${def.singular.toLowerCase()}`} sub={def.sub} onClose={onClose}
      foot={<>
        <button className="btn" onClick={onClose}>Cancel</button>
        <button className={`btn ${def.approvalType ? '' : 'primary'}`} disabled={busy} onClick={() => save()}>{editing ? 'Save changes' : 'Save'}</button>
        {def.approvalType && !editing && can(def.perm, 'submit') && <button className="btn primary" disabled={busy} onClick={() => save('submit')}>Save & submit for approval</button>}
        {def.approvalType && !editing && me.user.is_super_admin && <button className="btn" disabled={busy} onClick={() => save('approve')}>Save & approve</button>}
      </>}>
      {def.sections.map((sec) => {
        if (sec.showIf && !sec.showIf(v)) return null;
        const fields = sec.fields.filter((f) => !f.showIf || f.showIf(v));
        if (!fields.length) return null;
        return (
          <div key={sec.title} className="fieldset">
            <div className="legend">{sec.title}</div>
            <div className="form three">
              {fields.map((f) => (
                <div key={f.k} className={`field ${f.full || f.type === 'lines' || f.type === 'textarea' || f.type === 'files' || f.type === 'address' ? 'full' : ''}`}>
                  <label>{f.label}{f.req && <span className="req"> *</span>}</label>
                  <Input f={f} v={v} set={set} />
                  {f.hint && <div className="hint">{f.hint}</div>}
                </div>
              ))}
            </div>
          </div>
        );
      })}
      {computed && (
        <div className="grid g4 mt">
          <Stat label="Product cost / unit" value={inr(computed.product_cost)} />
          <Stat label="Net price (after discount, excl. GST)" value={inr(computed.net_price)} />
          <Stat label="Gross margin" value={inr(computed.gross_margin)} sub={`${computed.gross_pct}%`} tone={computed.gross_margin >= 0 ? 'pos' : 'neg'} />
          <Stat label="Contribution margin" value={inr(computed.contribution)} sub={`${computed.contribution_pct}% · net after overhead ${inr(computed.net_profit)}`} tone={computed.contribution >= 0 ? 'pos' : 'neg'} />
        </div>
      )}
    </Drawer>
  );
}

// ───────────────────────── value display ─────────────────────────

function show(f: FieldDef, r: any, lookups: any): any {
  const val = f.k in r && !['title'].includes(f.k) ? r[f.k] : r.data?.[f.k];
  if (val === null || val === undefined || val === '' || (Array.isArray(val) && !val.length)) return null;
  switch (f.type) {
    case 'money': return inr(val);
    case 'percent': return `${val}%`;
    case 'date': return fdate(val);
    case 'yesno': return val ? 'Yes' : 'No';
    case 'select': return optList(f).find(([k]) => String(k) === String(val))?.[1] || title(val);
    case 'party': return r.party_name && f.k === 'party_id' ? r.party_name : (lookups?.parties || []).find((p: any) => String(p.id) === String(val))?.name || `#${val}`;
    case 'user': return (lookups?.users || []).find((u: any) => String(u.id) === String(val))?.full_name || r.user_name || `#${val}`;
    case 'product': { const p = (lookups?.products || []).find((x: any) => String(x.id) === String(val)); return p ? `${p.name}${p.shade ? ' – ' + p.shade : ''} (${p.sku})` : `#${val}`; }
    case 'account': return (lookups?.money_accounts || []).find((a: any) => String(a.id) === String(val))?.name || `#${val}`;
    case 'url': return <a href={val} target="_blank" rel="noreferrer">{val}</a>;
    case 'files': case 'file': case 'lines': return null;
    default: return String(val);
  }
}

function LinesView({ f, rows }: { f: FieldDef; rows: any[] }) {
  const { lookups } = useApp();
  if (!rows?.length) return null;
  return (
    <div className="card mt">
      <div className="card-head"><h3>{f.label}</h3></div>
      <Table search={false} foot={false} rows={rows} cols={f.cols!.map((c) => ({ k: c.k, label: c.label, render: (row: any) => show(c, { data: row }, lookups) ?? '—' }))} />
    </div>
  );
}

// ───────────────────────── module page ─────────────────────────

const ACTIVE_STATES: Record<string, string[]> = {
  events: ['planned', 'booked', 'confirmed', 'in_progress'], tasks: ['not_started', 'in_progress', 'pending_review', 'revision_required', 'on_hold'],
  refunds: ['requested', 'under_review', 'approved', 'processing', 'partially_refunded'], purchase_requests: ['draft', 'pending_approval', 'approved'],
  tickets: ['open', 'in_progress', 'waiting_customer'],
};

export function RecordsPage({ module }: { module: string }) {
  const def = MODULE_DEFS[module];
  const { can, query, nav, lookups } = useApp();
  const [status, setStatus] = useState('');
  const [tab, setTab] = useState(ACTIVE_STATES[module] ? 'open' : 'all');
  const [creating, setCreating] = useState(query.get('new') === '1');
  const [open, setOpen] = useState<number | null>(query.get('open') ? Number(query.get('open')) : null);
  const { data } = useApi<any[]>(`records/${module}${status ? `?status=${status}` : ''}`, [module, status]);
  useEffect(() => { setOpen(query.get('open') ? Number(query.get('open')) : null); }, [query]);
  if (!def) return <ErrorBox error="Unknown module" />;
  const rows = (data || []).filter((r) => tab === 'all' || !ACTIVE_STATES[module] || (tab === 'open' ? ACTIVE_STATES[module].includes(r.status) : !ACTIVE_STATES[module].includes(r.status)));
  const t = today();
  const soon = (d: string) => d && d >= t && Date.parse(d) - Date.parse(t) <= 30 * 864e5;
  const stats: [string, any, any?][] = [];
  const all = data || [];
  if (module === 'events') stats.push(['Upcoming', all.filter((r) => r.start_date >= t && r.status !== 'cancelled').length], ['Booking amount (open)', inr0(all.filter((r) => ACTIVE_STATES.events.includes(r.status)).reduce((s, r) => s + Number(r.amount || 0), 0))], ['Spent on events', inr0(all.reduce((s, r) => s + Number(r.spent || 0), 0))]);
  if (module === 'influencers') stats.push(['Active collaborations', all.filter((r) => !['completed', 'cancelled'].includes(r.status)).length], ['Cash agreed', inr0(all.reduce((s, r) => s + Number(r.amount || 0), 0))], ['Deadlines in 7 days', all.filter((r) => r.due_date && r.due_date >= t && Date.parse(r.due_date) - Date.parse(t) <= 7 * 864e5 && !['completed', 'cancelled', 'content_published'].includes(r.status)).length]);
  if (module === 'campaigns') stats.push(['Active', all.filter((r) => r.status === 'active').length], ['Planned budget', inr0(all.reduce((s, r) => s + Number(r.amount || 0), 0))], ['Actual spend', inr0(all.reduce((s, r) => s + Number(r.spent || 0), 0))]);
  if (['technology', 'compliance', 'documents'].includes(module)) stats.push(['Due in 30 days', all.filter((r) => soon(r.due_date)).length], ['Overdue / expired', all.filter((r) => r.due_date && r.due_date < t && !['cancelled', 'renewed', 'superseded', 'not_applicable'].includes(r.status)).length], ['Total', all.length]);
  if (module === 'tasks') stats.push(['Open', all.filter((r) => ACTIVE_STATES.tasks.includes(r.status)).length], ['Overdue', all.filter((r) => r.due_date && r.due_date < t && !['completed', 'cancelled'].includes(r.status)).length], ['Waiting for review', all.filter((r) => r.status === 'pending_review').length]);
  if (module === 'refunds') stats.push(['Open', all.filter((r) => ACTIVE_STATES.refunds.includes(r.status)).length], ['Open amount', inr0(all.filter((r) => ACTIVE_STATES.refunds.includes(r.status)).reduce((s, r) => s + Number(r.amount || 0) - Number(r.data?.settled_amount || 0), 0))]);
  return (
    <div>
      <PageHead title={def.label} sub={def.sub}>
        {can(def.perm, 'create') && <button className="btn primary" onClick={() => setCreating(true)}>+ {def.singular}</button>}
      </PageHead>
      {stats.length > 0 && <div className="grid g4" style={{ marginBottom: 16 }}>{stats.map(([l, v2]) => <Stat key={l} label={l} value={v2} />)}</div>}
      {ACTIVE_STATES[module] && <Tabs tabs={[['open', 'Open'], ['closed', 'Closed'], ['all', 'All']]} on={tab} set={setTab} />}
      <div className="card">
        <Table rows={data ? rows : null} bulk={{ kind: `records:${module}`, name: module }} onRow={(r) => nav(`${def.route}?open=${r.id}`)}
          tools={<Select value={status} onChange={setStatus} options={def.statuses.map((s) => [s, title(s)])} placeholder="All statuses" />}
          cols={[
            { k: 'code', label: 'ID', render: (r) => <span className="mono">{r.code}</span> },
            ...def.list.map((c) => ({
              k: c.k, label: c.label, money: c.type === 'money', num: c.type === 'number',
              render: (r: any) => {
                const val = c.k in r ? r[c.k] : r.data?.[c.k];
                if (c.type === 'status') return <Badge s={val} />;
                if (c.type === 'date') return <span className={val && val < t && !['completed', 'cancelled', 'renewed'].includes(r.status) && module !== 'events' ? 'neg' : ''}>{fdate(val)}</span>;
                if (c.type === 'money') return inr(val);
                if (c.type === 'party') return r.party_name || '—';
                if (c.type === 'user') return r.user_name || '—';
                if (c.k === 'title') return <b>{val}</b>;
                const f = allFields(def).find((x) => x.k === c.k);
                return f ? show(f, r, lookups) ?? '—' : val ?? '—';
              },
              text: (r: any) => String((c.k in r ? r[c.k] : r.data?.[c.k]) ?? ''),
            })),
            ...(['events', 'influencers', 'campaigns', 'technology'].includes(module) ? [{ k: 'spent', label: 'Spent', money: true, sum: true }] : []),
          ]} empty={<div className="empty"><b>Nothing here yet</b>{def.sub}</div>} />
      </div>
      {creating && <RecordForm module={module} onClose={() => { setCreating(false); if (query.get('new')) nav(def.route); }} onDone={(r) => { setCreating(false); nav(`${def.route}?open=${r.id}`); }} />}
      {open && <RecordDetail module={module} id={open} onClose={() => nav(def.route)} />}
    </div>
  );
}

// ───────────────────────── detail ─────────────────────────

export function RecordDetail({ module, id, onClose }: { module: string; id: number; onClose: () => void }) {
  const def = MODULE_DEFS[module];
  const { can, lookups, me, nav } = useApp();
  const { data: r, reload, error } = useApi<any>(`records/${module}/${id}`, [module, id]);
  const { run, busy } = useAction();
  const ask = useAsk();
  const [edit, setEdit] = useState(false);
  const [exp, setExp] = useState<any>(null);
  const [panel, setPanel] = useState<string | null>(null);
  if (error) return <Drawer title="Error" onClose={onClose}><ErrorBox error={error} /></Drawer>;
  if (!r) return <Drawer title="Loading…" onClose={onClose}><Loading /></Drawer>;
  const act = async (action: string, body: any = {}, msg = 'Done') => { if (await run(() => post(`records/${module}/${id}/${action}`, body), msg)) reload(); };
  const linkedExpense = (category: string, extra: any = {}) => setExp({ category, related_module: module, related_id: r.id, related_label: `${r.code} · ${r.title}`, title: '', ...extra });
  const canEdit = can(def.perm, 'edit');
  const canStatus = canEdit || (module === 'tasks' && r.user_id === me.user.id);
  const sm = r.summary || {};
  return (
    <Drawer wide title={<>{r.title} <span className="mono small muted">{r.code}</span></>} sub={<><Badge s={r.status} /> · created by {r.created_by_name || '—'} {fdt(r.created_at)}</>} onClose={onClose}
      foot={<>
        {can(def.perm, 'cancel') || me.user.is_super_admin ? <button className="btn danger" disabled={busy} onClick={async () => {
          const hasMoney = (r.expenses || []).some((e: any) => e.status === 'approved') || (r.movements || []).length > 0;
          const reason = await ask({ title: `Delete ${r.code}?`, danger: true, label: 'Reason', required: hasMoney, confirm: 'Delete',
            body: hasMoney ? <div className="warn-box">This record has linked expenses or stock movements. {me.user.is_super_admin ? 'They stay in the books; the record is hidden.' : 'Cancel it instead, or ask the Super Admin.'}</div> : undefined });
          if (reason === null) return;
          if (await run(() => post(`records/${module}/${id}/delete`, { force: hasMoney, reason }), 'Deleted')) onClose();
        }}>Delete</button> : <span />}
        <div className="spacer" />
        {def.approvalType && ['draft', 'negotiation', 'requested', 'under_review'].includes(r.status) && can(def.perm, 'submit') && <button className="btn" disabled={busy} onClick={() => act('submit', {}, 'Sent for approval')}>Submit for approval</button>}
        {def.approvalType && ['draft', 'negotiation', 'requested', 'under_review'].includes(r.status) && me.user.is_super_admin && <button className="btn" disabled={busy} onClick={() => act('submit', { approve_now: true }, 'Approved')}>Approve now</button>}
        {canEdit && r.status !== 'pending_approval' && <button className="btn primary" onClick={() => setEdit(true)}>Edit</button>}
      </>}>
      {r.approval && r.status === 'pending_approval' && <div className="info-box">Waiting for approval ({r.approval.code}). It can be edited after a decision.</div>}
      <div className="row" style={{ marginBottom: 12 }}>
        {canStatus && (
          <select className="input" style={{ maxWidth: 260 }} value="" onChange={async (e) => {
            const st = e.target.value; if (!st) return;
            const note = ['cancelled', 'rejected', 'revision_required', 'disputed'].includes(st) ? await ask({ title: `Mark as ${title(st)}`, label: 'Note', required: true }) : '';
            if (note === null) return;
            act('status', { status: st, note }, 'Status updated');
          }}>
            <option value="">Change status…</option>
            {def.statuses.filter((s) => s !== r.status && !(def.approvalType && s === 'approved') && s !== 'pending_approval' && (canEdit || ['in_progress', 'pending_review', 'on_hold'].includes(s))).map((s) => <option key={s} value={s}>{title(s)}</option>)}
          </select>
        )}
        {module === 'events' && <DocLinks type="event-statement" id={r.id} label="Event P&L PDF" />}
        {module === 'influencers' && <DocLinks type="influencer-statement" id={r.id} label="Collaboration PDF" />}
      </div>

      {/* module panels */}
      {module === 'events' && (
        <>
          <div className="grid g4">
            <Stat hero label="Event profit / loss" value={inr0(sm.profit)} tone={sm.profit >= 0 ? 'pos' : 'neg'} sub="Revenue − cost of goods − expenses" />
            <Stat label="Sales (incl. GST)" value={inr0(sm.gross_sales)} sub={Object.entries(sm.by_mode || {}).map(([k, v]) => `${k} ${inr0(v)}`).join(' · ') || 'No sales yet'} />
            <Stat label="Event expenses" value={inr0(sm.expenses)} sub={sm.deposits ? `+ refundable deposits ${inr0(sm.deposits)}` : undefined} />
            <Stat label="Stock" value={`${qty(sm.at_event)} at event`} sub={`${qty(sm.allocated)} sent · ${qty(sm.returned)} back`} />
          </div>
          <div className="row mt">
            {can('inventory', 'create') && <button className="btn sm primary" onClick={() => setPanel('allocate')}>Send stock to event</button>}
            {can('inventory', 'create') && sm.at_event > 0 && <button className="btn sm" onClick={() => setPanel('return')}>Return unsold stock</button>}
            {can('inventory', 'create') && sm.at_event > 0 && <button className="btn sm" onClick={() => setPanel('damage')}>Damaged at event</button>}
            {can('expenses', 'create') && <button className="btn sm" onClick={() => linkedExpense('Events & Stalls', { title: `Stall booking – ${r.title}`, amount: r.amount || '' })}>+ Booking / stall expense</button>}
            {can('expenses', 'create') && <button className="btn sm" onClick={() => linkedExpense('Events & Stalls', { title: `Decoration – ${r.title}`, amount: r.data?.decoration_estimate || '' })}>+ Decoration</button>}
            {can('transport', 'create') && <button className="btn sm" onClick={() => linkedExpense('Transport', { title: `Transport – ${r.title}` })}>+ Transport</button>}
            {can('food', 'create') && <button className="btn sm" onClick={() => linkedExpense('Food', { title: `Food – ${r.title}`, details: { occasion: r.title } })}>+ Food</button>}
            {can('expenses', 'create') && r.data?.security_deposit > 0 && <button className="btn sm" onClick={() => linkedExpense('Security Deposit (refundable)', { title: `Security deposit – ${r.title}`, amount: r.data.security_deposit, accounting_class: 'asset' })}>+ Security deposit</button>}
            {can('sales', 'create') && r.data?.location_id && <button className="btn sm" onClick={() => nav(`/sales/new?location=${r.data.location_id}`)}>+ Record stall sale</button>}
          </div>
          {panel && <StockPanel kind={panel} r={r} onDone={() => { setPanel(null); reload(); }} onClose={() => setPanel(null)} />}
          {r.stock?.length > 0 && (
            <div className="card mt"><div className="card-head"><h3>Stock at the event now</h3></div>
              <Table search={false} rows={r.stock} cols={[{ k: 'name', label: 'Product', render: (x) => `${x.name}${x.shade ? ' – ' + x.shade : ''}` }, { k: 'sku', label: 'SKU' }, { k: 'batch_no', label: 'Batch' }, { k: 'qty', label: 'Qty', num: true, sum: true }]} />
            </div>
          )}
          {r.sales?.length > 0 && (
            <div className="card mt"><div className="card-head"><h3>Sales at this event</h3></div>
              <Table search={false} rows={r.sales} onRow={(x) => nav(`/sales/${x.id}`)} cols={[{ k: 'invoice_no', label: 'Invoice' }, { k: 'customer_name', label: 'Customer' }, { k: 'payment_method', label: 'Mode' }, { k: 'total', label: 'Total', money: true, sum: true }, { k: 'cogs', label: 'Cost', money: true, sum: true }]} />
            </div>
          )}
        </>
      )}
      {module === 'influencers' && (
        <>
          <div className="grid g4">
            <Stat hero label="Total collaboration cost" value={inr0(sm.total_cost)} sub="Products + cash + shipping" />
            <Stat label="Products (at cost)" value={inr0(sm.product_cost)} sub="Not counted as a sale" />
            <Stat label="Cash" value={inr0(sm.cash)} sub={`Agreed ${inr0(sm.cash_agreed)} · pending ${inr0(sm.pending_cash)}`} />
            <Stat label="Attributed revenue" value={inr0(sm.revenue)} sub={sm.total_cost ? `ROI ${r2(((sm.revenue - sm.total_cost) / sm.total_cost) * 100)}%` : undefined} />
          </div>
          <div className="row mt">
            {['barter', 'paid_barter'].includes(r.data?.collab_type) && can('inventory', 'create') && !(r.movements || []).length && <button className="btn sm primary" onClick={() => setPanel('dispatch')}>Dispatch products</button>}
            {['paid', 'paid_barter'].includes(r.data?.collab_type) && can('expenses', 'create') && <button className="btn sm" onClick={() => linkedExpense('Influencer Marketing', { title: `Collaboration fee – ${r.title}`, amount: sm.pending_cash || '', vendor_party_id: r.party_id })}>+ Cash payment / fee</button>}
            {can('transport', 'create') && <button className="btn sm" onClick={() => linkedExpense('Transport', { title: `Shipping to ${r.party_name}`, details: { transport_type: 'Influencer Product Shipment', destination: r.data?.delivery_address } })}>+ Shipping cost</button>}
          </div>
          {panel === 'dispatch' && <DispatchPanel r={r} onDone={() => { setPanel(null); reload(); }} onClose={() => setPanel(null)} />}
          {r.movements?.length > 0 && (
            <div className="card mt"><div className="card-head"><h3>Products sent</h3>{r.data?.tracking && <span className="small muted">Tracking {r.data.tracking}</span>}</div>
              <Table search={false} rows={r.movements} cols={[{ k: 'name', label: 'Product', render: (x) => `${x.name}${x.shade ? ' – ' + x.shade : ''}` }, { k: 'batch_no', label: 'Batch' }, { k: 'qty', label: 'Qty', num: true, sum: true }, { k: 'cost', label: 'Cost', money: true, render: (x) => inr(Number(x.qty) * Number(x.unit_cost)) }]} />
            </div>
          )}
        </>
      )}
      {module === 'campaigns' && (
        <>
          <div className="grid g4">
            <Stat hero label="Spend" value={inr0(sm.spend)} sub={`Budget ${inr0(sm.budget)} · left ${inr0(sm.remaining)}`} tone={sm.remaining < 0 ? 'neg' : ''} />
            <Stat label="ROAS" value={`${sm.roas || 0}×`} sub="Attributed revenue ÷ spend" />
            <Stat label="CTR" value={`${sm.ctr || 0}%`} sub={`CPC ${inr(sm.cpc)}`} />
            <Stat label="Cost per conversion" value={inr(sm.cost_per_conversion)} />
          </div>
          {can('expenses', 'create') && <div className="row mt"><button className="btn sm primary" onClick={() => linkedExpense('Advertising', { title: `Ad spend – ${r.title}`, paid_from_account_id: r.data?.payment_account, pay_mode: r.data?.payment_account ? 'paid' : 'later' })}>+ Record ad spend</button></div>}
        </>
      )}
      {['technology', 'documents', 'compliance'].includes(module) && (
        <>
          <div className="grid g3">
            <Stat label={module === 'technology' ? 'Renews in' : module === 'documents' ? 'Expires in' : 'Due in'} value={sm.days_left == null ? '—' : sm.days_left < 0 ? `${-sm.days_left} days ago` : `${sm.days_left} days`} tone={sm.days_left != null && sm.days_left < 7 ? 'neg' : ''} sub={fdate(r.due_date)} />
            <Stat label="Paid so far" value={inr0(sm.paid)} />
            {r.amount ? <Stat label={module === 'technology' ? 'Amount per cycle' : 'Cost'} value={inr0(r.amount)} /> : null}
          </div>
          <div className="row mt">
            {can('expenses', 'create') && <button className="btn sm" onClick={() => linkedExpense(module === 'technology' ? 'Website & Technology' : 'Documentation & Compliance', { title: `${r.title}${module === 'technology' ? ' – renewal' : ''}`, amount: r.amount || '', paid_from_account_id: r.data?.payment_account, pay_mode: r.data?.payment_account ? 'paid' : 'later' })}>+ Record payment</button>}
            {module === 'technology' && canEdit && r.data?.billing_frequency && r.data.billing_frequency !== 'one_time' && <button className="btn sm primary" disabled={busy} onClick={() => act('renew', {}, 'Renewal date moved to the next cycle')}>Mark renewed</button>}
            {module === 'documents' && canEdit && <button className="btn sm" onClick={() => setPanel('version')}>Upload new version</button>}
          </div>
          {panel === 'version' && <VersionPanel r={r} onDone={() => { setPanel(null); reload(); }} onClose={() => setPanel(null)} />}
          {r.data?.versions?.length > 0 && <div className="card card-pad mt"><h3>Earlier versions</h3>{r.data.versions.map((x: any, i: number) => <div key={i} className="small">{x.version} · replaced {fdt(x.replaced_at)} by {x.by} {(x.files || []).map((f: number) => <a key={f} className="chip" href={`/api/files/${f}`} target="_blank" rel="noreferrer">📎 file</a>)}{x.note ? ` · ${x.note}` : ''}</div>)}</div>}
        </>
      )}
      {module === 'refunds' && (
        <>
          <div className="grid g3">
            <Stat hero label="Approved refund" value={inr0(r.amount)} sub={r.data?.requested_amount ? `Requested ${inr0(r.data.requested_amount)}` : undefined} />
            <Stat label="Settled" value={inr0(r.data?.settled_amount || 0)} />
            <Stat label="Pending" value={inr0(Number(r.amount || 0) - Number(r.data?.settled_amount || 0))} tone="neg" />
          </div>
          {['approved', 'processing', 'partially_refunded'].includes(r.status) && canEdit && <div className="row mt"><button className="btn sm primary" onClick={() => setPanel('settle')}>{String(r.data?.refund_type).startsWith('customer') ? 'Pay refund to customer' : 'Record refund received'}</button></div>}
          {panel === 'settle' && <SettlePanel r={r} onDone={() => { setPanel(null); reload(); }} onClose={() => setPanel(null)} />}
          {r.data?.settlements?.length > 0 && <div className="card mt"><div className="card-head"><h3>Settlements</h3></div><Table search={false} rows={r.data.settlements} cols={[{ k: 'date', label: 'Date', render: (x) => fdate(x.date) }, { k: 'amount', label: 'Amount', money: true, sum: true }, { k: 'account', label: 'Account' }, { k: 'mode', label: 'Mode' }, { k: 'reference', label: 'Reference' }]} /></div>}
        </>
      )}
      {module === 'purchase_requests' && (
        <>
          {sm.quotes?.length > 0 && (
            <div className="card">
              <div className="card-head"><h3>Quotation comparison</h3><span className="small muted">Total = qty × price + GST + shipping</span></div>
              <Table search={false} foot={false} rows={sm.quotes} cols={[
                { k: 'party_name', label: 'Supplier / manufacturer', render: (q) => <b>{q.party_name || '—'}{sm.best === q.index && <span className="chip" style={{ marginLeft: 6 }}>Lowest</span>}</b> },
                { k: 'unit_price', label: 'Unit price', money: true }, { k: 'moq', label: 'MOQ', num: true }, { k: 'tax_pct', label: 'GST %', num: true }, { k: 'shipping', label: 'Shipping', money: true },
                { k: 'lead_time', label: 'Lead time' }, { k: 'terms', label: 'Terms' }, { k: 'total', label: 'Total', money: true },
                { k: 'act', label: '', render: (q) => r.status === 'approved' && can('purchase_orders', 'create') ? <button className="btn sm primary" disabled={busy} onClick={async (e) => { e.stopPropagation(); const res: any = await run(() => post(`records/purchase_requests/${id}/create_order`, { quote_index: q.index }), 'Draft order created'); if (res) nav(`/purchase-orders/${res.po_id}`); }}>Create order</button> : null },
              ]} />
            </div>
          )}
          {sm.po && <div className="info-box mt">Order <a href={`/purchase-orders/${sm.po.id}`} onClick={(e) => { e.preventDefault(); nav(`/purchase-orders/${sm.po.id}`); }}>{sm.po.code}</a> created ({title(sm.po.status)}).</div>}
        </>
      )}
      {module === 'costing' && (
        <>
          <div className="grid g4">
            <Stat hero label="Contribution margin / unit" value={inr(sm.contribution)} sub={`${sm.contribution_pct}% of net price`} tone={sm.contribution >= 0 ? 'pos' : 'neg'} />
            <Stat label="Product cost / unit" value={inr(sm.product_cost)} sub={`Net price ${inr(sm.net_price)}`} />
            <Stat label="Gross margin / unit" value={inr(sm.gross_margin)} sub={`${sm.gross_pct}%`} />
            <Stat label="Net profit / unit" value={inr(sm.net_profit)} sub="After fixed overhead" />
          </div>
          {sm.actual && (
            <div className="card card-pad mt">
              <h3>Actual from sales</h3>
              <KV items={[['Units sold', qty(sm.actual.units)], ['Revenue (excl. GST)', inr(sm.actual.revenue)], ['Average net price', inr(sm.actual.avg_net_price)], ['Average purchase cost', inr(sm.actual.avg_cost)],
                ['Cost of goods sold', inr(sm.actual.cogs)], ['Discounts given', inr(sm.actual.discounts)], ['Actual gross margin', inr(sm.actual.gross_margin)]]} />
            </div>
          )}
        </>
      )}
      {module === 'tasks' && (
        <>
          {r.user_id === me.user.id && !['completed', 'cancelled', 'pending_review'].includes(r.status) && <div className="row"><button className="btn sm primary" onClick={() => setPanel('submit')}>Submit work</button></div>}
          {r.status === 'pending_review' && can('tasks', 'approve') && (
            <div className="row">
              <button className="btn sm primary" disabled={busy} onClick={() => act('review', { decision: 'approve' }, 'Task completed')}>Approve & complete</button>
              <button className="btn sm" disabled={busy} onClick={async () => { const fb = await ask({ title: 'Request changes', label: 'What needs to change?', required: true }); if (fb) act('review', { decision: 'revise', feedback: fb }, 'Sent back'); }}>Request changes</button>
            </div>
          )}
          {panel === 'submit' && <SubmitWork r={r} onDone={() => { setPanel(null); reload(); }} onClose={() => setPanel(null)} />}
          {r.data?.submissions?.length > 0 && <div className="card card-pad mt"><h3>Submissions</h3>{r.data.submissions.map((x: any, i: number) => <div key={i} className="small" style={{ marginBottom: 6 }}><b>{x.by}</b> · {fdt(x.at)}<div>{x.note}</div>{(x.files || []).map((f: number) => <a key={f} className="chip" href={`/api/files/${f}`} target="_blank" rel="noreferrer">📎 file</a>)}</div>)}</div>}
        </>
      )}

      {/* details */}
      {def.sections.map((sec) => {
        if (sec.showIf && !sec.showIf({ ...r.data, ...r })) return null;
        const items = sec.fields.filter((f) => !['lines', 'files', 'file'].includes(f.type)).map((f) => [f.label, show(f, r, lookups)] as [string, any]).filter(([, x]) => x !== null && x !== undefined);
        const lines = sec.fields.filter((f) => f.type === 'lines');
        if (!items.length && !lines.some((f) => r.data?.[f.k]?.length)) return null;
        return (
          <div key={sec.title}>
            {items.length > 0 && <div className="card card-pad mt"><h3>{sec.title}</h3><KV items={items} /></div>}
            {lines.map((f) => <LinesView key={f.k} f={f} rows={r.data?.[f.k]} />)}
          </div>
        );
      })}
      {r.files_meta?.length > 0 && <div className="card card-pad mt"><h3>Documents</h3><Files files={r.files_meta} /></div>}
      {r.expenses?.length > 0 && (
        <div className="card mt"><div className="card-head"><h3>Linked expenses</h3></div>
          <Table search={false} rows={r.expenses} onRow={(e) => nav(`/expenses?open=${e.id}`)} cols={[
            { k: 'code', label: 'ID', render: (e) => <span className="mono">{e.code}</span> }, { k: 'category', label: 'Category' }, { k: 'title', label: 'Title' }, { k: 'expense_date', label: 'Date', render: (e) => fdate(e.expense_date) },
            { k: 'total', label: 'Amount', money: true, sum: true }, { k: 'paid', label: 'Paid', money: true, sum: true }, { k: 'status', label: 'Status', render: (e) => <Badge s={e.status} /> },
          ]} />
        </div>
      )}
      {r.data?.history?.length > 0 && <div className="card card-pad mt"><h3>History</h3>{[...r.data.history].reverse().map((h: any, i: number) => <div key={i} className="small" style={{ marginBottom: 4 }}>{fdt(h.at)} · <b>{h.by}</b> · {h.action}{h.note ? ` — ${h.note}` : ''}</div>)}</div>}

      {edit && <RecordForm module={module} init={r} onClose={() => setEdit(false)} onDone={() => { setEdit(false); reload(); }} />}
      {exp && <ExpenseForm init={exp} onClose={() => setExp(null)} onDone={() => { setExp(null); reload(); }} />}
    </Drawer>
  );
}

// ───────────────────────── small panels ─────────────────────────

function ProductLines({ lines, setLines, stock }: { lines: any[]; setLines: (l: any[]) => void; stock?: any[] }) {
  const { lookups } = useApp();
  const opts = stock
    ? stock.map((s) => ({ id: `${s.product_id}:${s.batch_id ?? ''}`, label: `${s.name}${s.shade ? ' – ' + s.shade : ''}`, sub: `${s.sku}${s.batch_no ? ' · batch ' + s.batch_no : ''} · ${qty(s.qty)} here` }))
    : (lookups?.products || []).map((p: any) => ({ id: String(p.id), label: `${p.name}${p.shade ? ' – ' + p.shade : ''}`, sub: p.sku }));
  return (
    <div>
      {lines.map((l, i) => (
        <div key={i} className="row" style={{ marginBottom: 6 }}>
          <div style={{ flex: 1 }}><SearchSelect value={l.key} onChange={(x) => setLines(lines.map((y, j) => (j === i ? { ...y, key: x } : y)))} options={opts} placeholder="Product…" /></div>
          <input type="number" style={{ width: 100 }} placeholder="Qty" value={l.qty || ''} onChange={(e) => setLines(lines.map((y, j) => (j === i ? { ...y, qty: e.target.value } : y)))} />
          <button className="link small" onClick={() => setLines(lines.filter((_, j) => j !== i))}>remove</button>
        </div>
      ))}
      <button className="btn sm" onClick={() => setLines([...lines, { key: '', qty: '' }])}>+ Product</button>
    </div>
  );
}

function toItems(lines: any[]) {
  return lines.filter((l) => l.key && Number(l.qty) > 0).map((l) => { const [p, b] = String(l.key).split(':'); return { product_id: Number(p), batch_id: b ? Number(b) : null, qty: Number(l.qty) }; });
}

function StockPanel({ kind, r, onDone, onClose }: { kind: string; r: any; onDone: () => void; onClose: () => void }) {
  const { lookups } = useApp();
  const { run, busy } = useAction();
  const [loc, setLoc] = useState<any>((lookups?.locations || []).find((l: any) => l.type === 'warehouse')?.id || '');
  const [lines, setLines] = useState<any[]>(kind === 'allocate' ? [{ key: '', qty: '' }] : (r.stock || []).map((s: any) => ({ key: `${s.product_id}:${s.batch_id ?? ''}`, qty: kind === 'return' ? s.qty : '' })));
  const [note, setNote] = useState('');
  return (
    <div className="card card-pad mt" style={{ borderColor: 'var(--brand)' }}>
      <h3>{kind === 'allocate' ? 'Send stock to the event' : kind === 'return' ? 'Return unsold stock' : 'Record damaged stock'}</h3>
      <div className="form mt">
        {kind !== 'damage' && <Field label={kind === 'allocate' ? 'From location' : 'Back to location'}><Select value={loc} onChange={setLoc} options={(lookups?.locations || []).filter((l: any) => ['warehouse', 'stall'].includes(l.type)).map((l: any) => [l.id, l.name])} /></Field>}
        <Field label="Note"><input value={note} onChange={(e) => setNote(e.target.value)} /></Field>
        <div className="field full"><label>Products</label><ProductLines lines={lines} setLines={setLines} stock={kind === 'allocate' ? undefined : r.stock} /></div>
      </div>
      <div className="row mt"><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={busy} onClick={async () => {
        const body = kind === 'allocate' ? { from_location_id: loc, items: toItems(lines), note } : { to_location_id: loc, items: toItems(lines), note };
        if (await run(() => post(`records/events/${r.id}/${kind}`, body), 'Stock updated')) onDone();
      }}>Save</button></div>
    </div>
  );
}

function DispatchPanel({ r, onDone, onClose }: { r: any; onDone: () => void; onClose: () => void }) {
  const { lookups } = useApp();
  const { run, busy } = useAction();
  const [loc, setLoc] = useState<any>((lookups?.locations || []).find((l: any) => l.type === 'warehouse')?.id || '');
  const [lines, setLines] = useState<any[]>((r.data?.products || []).map((p: any) => ({ key: String(p.product_id), qty: p.qty })));
  const [tracking, setTracking] = useState(r.data?.tracking || '');
  const [date, setDate] = useState(today());
  return (
    <div className="card card-pad mt" style={{ borderColor: 'var(--brand)' }}>
      <h3>Dispatch barter products</h3>
      <div className="small muted">Stock leaves the chosen location (oldest expiry first). The product cost is booked as influencer marketing — not as a sale.</div>
      <div className="form three mt">
        <Field label="From location"><Select value={loc} onChange={setLoc} options={(lookups?.locations || []).filter((l: any) => ['warehouse', 'stall'].includes(l.type)).map((l: any) => [l.id, l.name])} /></Field>
        <Field label="Dispatch date"><input type="date" value={date} onChange={(e) => setDate(e.target.value)} /></Field>
        <Field label="Tracking number"><input value={tracking} onChange={(e) => setTracking(e.target.value)} /></Field>
        <div className="field full"><label>Products</label><ProductLines lines={lines} setLines={setLines} /></div>
      </div>
      <div className="row mt"><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={busy} onClick={async () => {
        if (await run(() => post(`records/influencers/${r.id}/dispatch`, { from_location_id: loc, items: toItems(lines), tracking, date }), 'Products dispatched')) onDone();
      }}>Dispatch</button></div>
    </div>
  );
}

function SettlePanel({ r, onDone, onClose }: { r: any; onDone: () => void; onClose: () => void }) {
  const { run, busy } = useAction();
  const vendor = !String(r.data?.refund_type).startsWith('customer');
  const [v, setV] = useState<any>({ amount: r2(Number(r.amount || 0) - Number(r.data?.settled_amount || 0)), date: today(), mode: 'UPI' });
  return (
    <div className="card card-pad mt" style={{ borderColor: 'var(--brand)' }}>
      <h3>{vendor ? 'Refund received' : 'Refund paid'}</h3>
      <div className="form three mt">
        <Field label="Amount" req><input type="number" value={v.amount} onChange={(e) => setV({ ...v, amount: e.target.value })} /></Field>
        <Field label="Date"><input type="date" value={v.date} onChange={(e) => setV({ ...v, date: e.target.value })} /></Field>
        <Field label={vendor ? 'Received into' : 'Paid from'} req><AccountPicker value={v.account_id} onChange={(x) => setV({ ...v, account_id: x })} /></Field>
        <Field label="Mode"><Select value={v.mode} onChange={(x) => setV({ ...v, mode: x })} options={['UPI', 'Bank transfer', 'Cash', 'Cheque', 'Card'].map((x) => [x, x])} /></Field>
        <Field label="Reference / UTR"><input value={v.reference || ''} onChange={(e) => setV({ ...v, reference: e.target.value })} /></Field>
        {vendor && r.data?.original_amount && <Field label="Rest will never come back?" hint="Writes off what isn't refunded as a settlement loss"><YesNo value={!!v.write_off_remaining} onChange={(x) => setV({ ...v, write_off_remaining: x })} /></Field>}
        {v.write_off_remaining && <Field label="Why was it deducted?" full><input value={v.write_off_reason || ''} onChange={(e) => setV({ ...v, write_off_reason: e.target.value })} placeholder="e.g. Manufacturer kept ₹5,000 for raw material already bought" /></Field>}
      </div>
      <div className="row mt"><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={busy} onClick={async () => { if (await run(() => post(`records/refunds/${r.id}/settle`, v), 'Refund recorded')) onDone(); }}>Save</button></div>
    </div>
  );
}

function VersionPanel({ r, onDone, onClose }: { r: any; onDone: () => void; onClose: () => void }) {
  const { run, busy } = useAction();
  const [v, setV] = useState<any>({});
  return (
    <div className="card card-pad mt">
      <div className="form three">
        <Field label="New file" req><FileField value={v.file_id} onChange={(x) => setV({ ...v, file_id: x })} module="documents" /></Field>
        <Field label="Version"><input value={v.version || ''} onChange={(e) => setV({ ...v, version: e.target.value })} placeholder="v2" /></Field>
        <Field label="What changed"><input value={v.note || ''} onChange={(e) => setV({ ...v, note: e.target.value })} /></Field>
      </div>
      <div className="row mt"><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={busy} onClick={async () => { if (await run(() => post(`records/documents/${r.id}/new_version`, v), 'New version saved')) onDone(); }}>Save version</button></div>
    </div>
  );
}

export function SubmitWork({ r, onDone, onClose }: { r: any; onDone: () => void; onClose: () => void }) {
  const { run, busy } = useAction();
  const [note, setNote] = useState('');
  const [files, setFiles] = useState<number[]>([]);
  return (
    <div className="card card-pad mt" style={{ borderColor: 'var(--brand)' }}>
      <h3>Submit work for review</h3>
      <div className="form mt">
        <Field label="What did you do?" full><textarea value={note} onChange={(e) => setNote(e.target.value)} /></Field>
        <div className="field full"><label>Files</label><FilesInput value={files} onChange={setFiles} /></div>
      </div>
      <div className="row mt"><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={busy} onClick={async () => { if (await run(() => post(`records/tasks/${r.id}/submit_work`, { note, files }), 'Submitted for review')) onDone(); }}>Submit</button></div>
    </div>
  );
}


