'use client';
import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';

// ───────────────────────── api ─────────────────────────
export class ApiError extends Error {
  status: number;
  details: any;
  constructor(status: number, msg: string, details?: any) { super(msg); this.status = status; this.details = details; }
}

export async function api<T = any>(method: string, path: string, body?: any): Promise<T> {
  const res = await fetch('/api/' + path.replace(/^\//, ''), {
    method, headers: body instanceof FormData ? {} : { 'content-type': 'application/json' }, credentials: 'same-origin',
    body: body === undefined ? undefined : body instanceof FormData ? body : JSON.stringify(body),
  });
  let j: any = {};
  try { j = await res.json(); } catch { j = { ok: false, error: `Server error (${res.status})` }; }
  if (res.status === 401 && j.code === 'auth') window.dispatchEvent(new Event('lu-auth'));
  if (res.status === 428) window.dispatchEvent(new Event('lu-password'));
  if (!res.ok || j.ok === false) throw new ApiError(res.status, j.error || 'Request failed', j.details);
  return j.data as T;
}
export const get = <T = any,>(p: string) => api<T>('GET', p);
export const post = <T = any,>(p: string, b: any = {}) => api<T>('POST', p, b);
export const patch = <T = any,>(p: string, b: any) => api<T>('PATCH', p, b);

export function qs(o: Record<string, any>) {
  const s = Object.entries(o).filter(([, v]) => v !== '' && v !== null && v !== undefined).map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`).join('&');
  return s ? '?' + s : '';
}

// ───────────────────────── formatting ─────────────────────────
export const inr = (n: any, dec = 2) => {
  const v = Number(n) || 0;
  return (v < 0 ? '−' : '') + '₹' + Math.abs(v).toLocaleString('en-IN', { minimumFractionDigits: dec, maximumFractionDigits: dec });
};
export const inr0 = (n: any) => inr(n, 0);
export const compact = (n: any) => {
  const v = Number(n) || 0;
  const a = Math.abs(v);
  const s = a >= 1e7 ? (a / 1e7).toFixed(2) + ' Cr' : a >= 1e5 ? (a / 1e5).toFixed(2) + ' L' : a >= 1e3 ? (a / 1e3).toFixed(1) + 'K' : a.toFixed(0);
  return (v < 0 ? '−₹' : '₹') + s;
};
export const qty = (n: any) => (Number(n) || 0).toLocaleString('en-IN', { maximumFractionDigits: 2 });
export const fdate = (d: any) => (d ? new Date(String(d).length === 10 ? d + 'T00:00:00' : d).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' }).replace(/ /g, '\u00a0') : '—');
export const fdt = (d: any) => (d ? new Date(d).toLocaleString('en-IN', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' }) : '—');
export const title = (s: any) => (s ? String(s).replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase()) : '—');
export const today = () => new Date(Date.now() + 5.5 * 3600e3).toISOString().slice(0, 10);
export const r2 = (n: any) => Math.round((Number(n) || 0) * 100) / 100;

// ───────────────────────── app context ─────────────────────────
export type Me = { user: any; roles: any[]; perms: Record<string, string[]>; portal: string; business: any };
type AppCtx = {
  me: Me; lookups: any; reloadLookups: () => void; nav: (to: string) => void; path: string; query: URLSearchParams;
  can: (m: string, a?: string) => boolean; toast: (msg: string, err?: boolean) => void; bump: () => void; tick: number;
};
export const Ctx = createContext<AppCtx>(null as any);
export const useApp = () => useContext(Ctx);

export function useApi<T = any>(path: string | null, deps: any[] = []) {
  const { tick } = useApp();
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [n, setN] = useState(0);
  useEffect(() => {
    if (!path) { setLoading(false); return; }
    let alive = true;
    setLoading(true);
    get<T>(path).then((d) => { if (alive) { setData(d); setError(null); } }).catch((e) => { if (alive) setError(e.message); }).finally(() => alive && setLoading(false));
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [path, n, tick, ...deps]);
  return { data, error, loading, reload: () => setN((x) => x + 1), setData };
}

/** Runs an action with toast feedback; returns result or null. */
export function useAction() {
  const { toast, bump } = useApp();
  const [busy, setBusy] = useState(false);
  const run = useCallback(async <T,>(fn: () => Promise<T>, ok?: string): Promise<T | null> => {
    setBusy(true);
    try {
      const r = await fn();
      if (ok) toast(ok);
      bump();
      return r;
    } catch (e: any) {
      toast(e.message, true);
      return null;
    } finally {
      setBusy(false);
    }
  }, [toast, bump]);
  return { run, busy };
}

// ───────────────────────── basics ─────────────────────────
const STATUS: Record<string, string> = {
  active: 'green', approved: 'green', completed: 'green', paid: 'green', posted: 'green', delivered: 'green', accepted: 'green', received: 'green', closed: 'blue', available: 'green',
  pending: 'amber', pending_approval: 'amber', submitted: 'amber', partially_paid: 'amber', partial: 'amber', unpaid: 'amber', due: 'amber', processing: 'amber', draft: '', requested: 'amber',
  in_production: 'blue', manufacturing_started: 'blue', production_completed: 'blue', ready_for_dispatch: 'blue', dispatched: 'blue', partially_dispatched: 'blue', sent: 'blue', confirmed: 'blue', shipped: 'blue', packed: 'blue',
  partially_delivered: 'amber', short_received: 'amber', damaged_received: 'amber', verification_pending: 'amber', on_hold: 'amber', negotiation: 'amber', sample_stage: 'blue', contacted: 'blue', prospect: '',
  rejected: 'red', cancelled: 'red', failed: 'red', reversed: 'red', reversal: 'red', overdue: 'red', overdue_partial: 'red', delayed: 'red', rejected_by_party: 'red', inactive: '', suspended: 'red', expired: 'red',
  refund_due: 'red', refunded: 'blue', returned: 'amber', high: 'red', medium: 'amber', low: '', in: 'green', out: 'wine', transfer: 'blue',
};
export function Badge({ s, children }: { s?: string; children?: any }) {
  const c = STATUS[s || ''] ?? '';
  return <span className={`badge ${c ? 'b-' + c : ''}`}>{children ?? title(s)}</span>;
}

export function PageHead({ title: t, sub, crumbs, children }: { title: any; sub?: any; crumbs?: [string, string?][]; children?: any }) {
  const { nav } = useApp();
  return (
    <div className="page-head">
      <div>
        {crumbs && (
          <div className="crumbs">
            {crumbs.map(([l, h], i) => (
              <span key={i}>{h ? <a href={h} onClick={(e) => { e.preventDefault(); nav(h); }}>{l}</a> : l}{i < crumbs.length - 1 ? ' / ' : ''}</span>
            ))}
          </div>
        )}
        <h1>{t}</h1>
        {sub && <p>{sub}</p>}
      </div>
      <div className="actions">{children}</div>
    </div>
  );
}

export function Stat({ label, value, sub, to, hero, tone, onClick }: { label: any; value: any; sub?: any; to?: string; hero?: boolean; tone?: 'pos' | 'neg' | ''; onClick?: () => void }) {
  const { nav } = useApp();
  const cls = `card stat ${hero ? 'hero' : ''} ${to || onClick ? 'click' : ''}`;
  return (
    <div className={cls} onClick={() => (onClick ? onClick() : to && nav(to))} role={to ? 'link' : undefined}>
      <div className="lbl"><span>{label}</span>{to && <span>›</span>}</div>
      <div className={`val ${tone || ''}`}>{value}</div>
      {sub && <div className="sub">{sub}</div>}
    </div>
  );
}

export function Tabs({ tabs, on, set }: { tabs: [string, string][]; on: string; set: (k: string) => void }) {
  return (
    <div className="tabs">
      {tabs.map(([k, l]) => <button key={k} className={on === k ? 'on' : ''} onClick={() => set(k)}>{l}</button>)}
    </div>
  );
}

export function Seg({ opts, on, set }: { opts: [string, string][]; on: string; set: (k: string) => void }) {
  return <div className="seg">{opts.map(([k, l]) => <button key={k} className={on === k ? 'on' : ''} onClick={() => set(k)}>{l}</button>)}</div>;
}

export function Loading() {
  return <div className="empty">Loading…</div>;
}
export function ErrorBox({ error }: { error?: string | null }) {
  return error ? <div className="err-box">{error}</div> : null;
}
export function Empty({ title: t, sub, action }: { title: string; sub?: string; action?: any }) {
  return <div className="empty"><b>{t}</b>{sub}{action && <div className="mt">{action}</div>}</div>;
}

export function KV({ items }: { items: [string, any][] }) {
  return (
    <dl className="kv">
      {items.filter(([, v]) => v !== undefined && v !== null && v !== '').map(([k, v], i) => (
        <React.Fragment key={i}><dt>{k}</dt><dd>{v}</dd></React.Fragment>
      ))}
    </dl>
  );
}

// ───────────────────────── table ─────────────────────────
export type Col = { k: string; label: string; render?: (r: any) => any; num?: boolean; sum?: boolean; money?: boolean; text?: (r: any) => string; w?: number };
/** Bulk actions on a list: kind = what the rows are (used for bulk delete / import); actions = extra buttons for the selected rows. */
export type Bulk = { kind?: string; name?: string; onDone?: () => void; importKind?: string; noDelete?: boolean; actions?: (rows: any[], clear: () => void) => any };

export function Table({ rows, cols, onRow, search = true, tools, exportSet, exportQs = '', pageSize = 25, empty, foot = true, bulk }: {
  rows: any[] | null | undefined; cols: Col[]; onRow?: (r: any) => void; search?: boolean; tools?: any; exportSet?: string; exportQs?: string; pageSize?: number; empty?: any; foot?: boolean; bulk?: Bulk;
}) {
  const { can, me, toast, bump } = useApp();
  const ask = useAsk();
  const [sel, setSel] = useState<Set<any>>(new Set());
  const [importing, setImporting] = useState(false);
  const [working, setWorking] = useState(false);
  useEffect(() => setSel(new Set()), [rows]);
  const [term, setTerm] = useState('');
  const [sort, setSort] = useState<{ k: string; d: 1 | -1 } | null>(null);
  const [page, setPage] = useState(0);
  const list = useMemo(() => {
    let r = rows || [];
    if (term) {
      const t = term.toLowerCase();
      r = r.filter((x) => cols.some((c) => String(c.text ? c.text(x) : x[c.k] ?? '').toLowerCase().includes(t)));
    }
    if (sort) {
      r = [...r].sort((a, b) => {
        const va = a[sort.k], vb = b[sort.k];
        const na = Number(va), nb = Number(vb);
        if (!isNaN(na) && !isNaN(nb) && va !== '' && vb !== '' && va !== null && vb !== null) return (na - nb) * sort.d;
        return String(va ?? '').localeCompare(String(vb ?? '')) * sort.d;
      });
    }
    return r;
  }, [rows, term, sort, cols]);
  useEffect(() => setPage(0), [term, rows]);
  const pages = Math.max(1, Math.ceil(list.length / pageSize));
  const shown = list.slice(page * pageSize, page * pageSize + pageSize);
  const sums = cols.filter((c) => c.sum);
  const mod = exportSet ? ({ transport: 'transport', food: 'food', grns: 'grn', purchase_bills: 'billing', products: 'inventory', stock: 'inventory', movements: 'inventory', journals: 'ledger', accounts: 'ledger', trial_balance: 'ledger' } as any)[exportSet] || exportSet : '';
  const keyOf = (r: any) => r.id ?? JSON.stringify(r);
  const picked = list.filter((r) => sel.has(keyOf(r)));
  const allOn = list.length > 0 && picked.length === list.length;
  const toggle = (r: any) => setSel((s0) => { const n = new Set(s0); const k = keyOf(r); if (n.has(k)) n.delete(k); else n.add(k); return n; });
  const clear = () => setSel(new Set());
  const dataCols = cols.filter((c) => c.label && c.k !== 'x');
  const cellText = (c: Col, r: any) => {
    if (c.text) return c.text(r);
    const v = r[c.k];
    if (v === null || v === undefined) return '';
    if (typeof v === 'object') return Array.isArray(v) ? v.join(', ') : '';
    return c.money || c.num ? Number(v) : v;
  };
  const exportSel = async (format: 'xlsx' | 'csv') => {
    setWorking(true);
    try {
      const res = await fetch('/api/bulk/export', { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ name: bulk?.name || exportSet || bulk?.kind || 'selection', format, headers: dataCols.map((c) => c.label), rows: picked.map((r) => dataCols.map((c) => cellText(c, r))) }) });
      if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || 'Export failed');
      const blob = await res.blob();
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = (res.headers.get('content-disposition') || '').match(/filename="([^"]+)"/)?.[1] || `export.${format}`;
      a.click();
      URL.revokeObjectURL(a.href);
    } catch (e: any) { toast(e.message, true); } finally { setWorking(false); }
  };
  const deleteSel = async () => {
    const reason = await ask({ title: `Delete ${picked.length} record(s)?`, danger: true, confirm: 'Delete selected', label: 'Reason', required: true,
      body: <div className="warn-box">Each record is deleted the same way as deleting it on its own: money and stock entries are reversed and the audit log keeps a copy. Records that can’t be deleted (e.g. stock already sold) are skipped and listed.</div> });
    if (reason === null) return;
    setWorking(true);
    try {
      const r: any = await post('bulk/delete', { kind: bulk!.kind, ids: picked.map((x) => x.id), reason });
      if (r.failed.length) toast(`Deleted ${r.done}. ${r.failed.length} not deleted — ${r.failed[0].error}${r.failed.length > 1 ? ` (+${r.failed.length - 1} more)` : ''}`, true);
      else toast(`Deleted ${r.done} record(s)`);
      clear();
      bump();
      bulk?.onDone?.();
    } catch (e: any) { toast(e.message, true); } finally { setWorking(false); }
  };
  const showBulk = !!bulk;
  const canDelete = showBulk && !bulk!.noDelete && !!bulk!.kind && !!me?.user?.is_super_admin;
  return (
    <div>
      {(search || tools || exportSet || bulk?.importKind) && (
        <div className="table-tools">
          {search && <input placeholder="Search…" value={term} onChange={(e) => setTerm(e.target.value)} style={{ width: 220 }} />}
          {tools}
          <div style={{ flex: 1 }} />
          {bulk?.importKind && <button className="btn sm" onClick={() => setImporting(true)}>Import</button>}
          {exportSet && can(mod, 'export') && (
            <>
              <a className="btn sm" href={`/api/export/${exportSet}${exportQs ? exportQs + '&' : '?'}format=xlsx`}>Excel</a>
              <a className="btn sm" href={`/api/export/${exportSet}${exportQs ? exportQs + '&' : '?'}format=csv`}>CSV</a>
            </>
          )}
        </div>
      )}
      {showBulk && picked.length > 0 && (
        <div className="bulk-bar">
          <b>{picked.length} selected</b>
          <button className="btn sm" disabled={working} onClick={() => exportSel('xlsx')}>Export Excel</button>
          <button className="btn sm" disabled={working} onClick={() => exportSel('csv')}>Export CSV</button>
          {bulk!.actions?.(picked, clear)}
          {canDelete && <button className="btn sm danger" disabled={working} onClick={deleteSel}>Delete selected</button>}
          <button className="btn sm ghost" onClick={clear}>Clear</button>
        </div>
      )}
      <div className="table-wrap">
        <table className="t">
          <thead>
            <tr>
              {showBulk && <th style={{ width: 34 }} onClick={(e) => e.stopPropagation()}><input type="checkbox" aria-label="Select all" checked={allOn} onChange={() => setSel(allOn ? new Set() : new Set(list.map(keyOf)))} /></th>}
              {cols.map((c) => (
                <th key={c.k + c.label} className={c.num || c.money ? 'num' : ''} style={c.w ? { width: c.w } : undefined}
                  onClick={() => setSort((s) => (s?.k === c.k ? { k: c.k, d: s.d === 1 ? -1 : 1 } : { k: c.k, d: 1 }))}>
                  {c.label}{sort?.k === c.k ? (sort.d === 1 ? ' ↑' : ' ↓') : ''}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {shown.map((r, i) => (
              <tr key={r.id ?? i} className={`${onRow ? 'clickable' : ''}${showBulk && sel.has(keyOf(r)) ? ' selected' : ''}`} onClick={() => onRow && onRow(r)}>
                {showBulk && <td onClick={(e) => e.stopPropagation()}><input type="checkbox" aria-label="Select row" checked={sel.has(keyOf(r))} onChange={() => toggle(r)} /></td>}
                {cols.map((c) => (
                  <td key={c.k + c.label} className={c.num || c.money ? 'num' : ''}>
                    {c.render ? c.render(r) : c.money ? inr(r[c.k]) : c.num ? qty(r[c.k]) : r[c.k] ?? '—'}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
          {foot && sums.length > 0 && list.length > 0 && (
            <tfoot>
              <tr>
                {showBulk && <td />}
                {cols.map((c, i) => (
                  <td key={c.k + c.label} className={c.num || c.money ? 'num' : ''}>
                    {c.sum ? (c.money ? inr(list.reduce((s, r) => s + (Number(r[c.k]) || 0), 0)) : qty(list.reduce((s, r) => s + (Number(r[c.k]) || 0), 0))) : i === 0 ? `Total (${list.length})` : ''}
                  </td>
                ))}
              </tr>
            </tfoot>
          )}
        </table>
      </div>
      {!rows && <Loading />}
      {rows && list.length === 0 && (empty || <Empty title="Nothing here yet" />)}
      {importing && bulk?.importKind && <ImportDialog kind={bulk.importKind} onClose={() => setImporting(false)} onDone={() => { setImporting(false); bump(); bulk.onDone?.(); }} />}
      {pages > 1 && (
        <div className="pager">
          <span>{list.length} records</span>
          <div className="row">
            <button className="btn sm" disabled={page === 0} onClick={() => setPage(page - 1)}>‹ Prev</button>
            <span>Page {page + 1} / {pages}</span>
            <button className="btn sm" disabled={page >= pages - 1} onClick={() => setPage(page + 1)}>Next ›</button>
          </div>
        </div>
      )}
    </div>
  );
}

// ───────────────────────── overlays ─────────────────────────
export function Drawer({ title: t, onClose, children, foot, wide, sub }: { title: any; onClose: () => void; children: any; foot?: any; wide?: boolean; sub?: any }) {
  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [onClose]);
  return (
    <div className="overlay" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className={`drawer ${wide ? 'wide' : ''}`}>
        <div className="drawer-head">
          <div><h2>{t}</h2>{sub && <div className="muted small">{sub}</div>}</div>
          <button className="btn ghost" onClick={onClose} aria-label="Close">✕</button>
        </div>
        <div className="drawer-body">{children}</div>
        {foot && <div className="drawer-foot">{foot}</div>}
      </div>
    </div>
  );
}

export function Modal({ title: t, onClose, children, foot }: { title: any; onClose: () => void; children: any; foot?: any }) {
  return (
    <div className="overlay center" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal">
        <div className="drawer-head"><h2 style={{ fontSize: 22 }}>{t}</h2><button className="btn ghost" onClick={onClose}>✕</button></div>
        <div className="drawer-body">{children}</div>
        {foot && <div className="drawer-foot">{foot}</div>}
      </div>
    </div>
  );
}

type AskOpts = { title: string; label?: string; initial?: string; required?: boolean; confirm?: string; danger?: boolean; body?: any; fields?: { k: string; label: string; type?: string; options?: [string, string][] }[] };
const AskCtx = createContext<(o: AskOpts) => Promise<any>>(null as any);
export const useAsk = () => useContext(AskCtx);
export function AskProvider({ children }: { children: any }) {
  const [state, setState] = useState<{ o: AskOpts; resolve: (v: any) => void } | null>(null);
  const [vals, setVals] = useState<any>({});
  const ask = useCallback((o: AskOpts) => new Promise<any>((resolve) => { setVals(o.initial ? { reason: o.initial } : {}); setState({ o, resolve }); }), []);
  const close = (v: any) => { state?.resolve(v); setState(null); };
  return (
    <AskCtx.Provider value={ask}>
      {children}
      {state && (
        <Modal title={state.o.title} onClose={() => close(null)}
          foot={<>
            <button className="btn" onClick={() => close(null)}>Cancel</button>
            <button className={`btn ${state.o.danger ? 'danger' : 'primary'}`} disabled={state.o.required && !(vals.reason || '').trim()}
              onClick={() => close(state.o.fields ? vals : state.o.label ? vals.reason || '' : true)}>{state.o.confirm || 'Confirm'}</button>
          </>}>
          {state.o.body}
          {state.o.label && (
            <div className="field mt"><label>{state.o.label}{state.o.required && <span className="req"> *</span>}</label>
              <textarea autoFocus value={vals.reason || ''} onChange={(e) => setVals({ ...vals, reason: e.target.value })} /></div>
          )}
          {state.o.fields?.map((f) => (
            <div className="field mt" key={f.k}><label>{f.label}</label>
              {f.options ? (
                <select value={vals[f.k] || ''} onChange={(e) => setVals({ ...vals, [f.k]: e.target.value })}><option value="">Select…</option>{f.options.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select>
              ) : <input type={f.type || 'text'} value={vals[f.k] || ''} onChange={(e) => setVals({ ...vals, [f.k]: e.target.value })} />}
            </div>
          ))}
        </Modal>
      )}
    </AskCtx.Provider>
  );
}

// ───────────────────────── form controls ─────────────────────────
export function Field({ label, req, hint, full, children }: { label: any; req?: boolean; hint?: any; full?: boolean; children: any }) {
  return (
    <div className={`field ${full ? 'full' : ''}`}>
      <label>{label}{req && <span className="req"> *</span>}</label>
      {children}
      {hint && <div className="hint">{hint}</div>}
    </div>
  );
}

/** Two-way binding helper: bind(state, setState)('field') → props for input */
export function binder(v: any, set: (x: any) => void) {
  return (k: string, opts: { num?: boolean } = {}) => ({
    value: v[k] ?? '',
    onChange: (e: any) => set({ ...v, [k]: opts.num ? (e.target.value === '' ? '' : e.target.value) : e.target.value }),
  });
}

export function YesNo({ value, onChange }: { value: boolean; onChange: (v: boolean) => void }) {
  return (
    <div className="yesno">
      <button type="button" className={value ? 'on' : ''} onClick={() => onChange(true)}>Yes</button>
      <button type="button" className={!value ? 'on' : ''} onClick={() => onChange(false)}>No</button>
    </div>
  );
}

export function Select({ value, onChange, options, placeholder = 'Select…', allowEmpty = true }: { value: any; onChange: (v: any) => void; options: [any, string][]; placeholder?: string; allowEmpty?: boolean }) {
  return (
    <select value={value ?? ''} onChange={(e) => onChange(e.target.value)}>
      {allowEmpty && <option value="">{placeholder}</option>}
      {options.map(([v, l]) => <option key={String(v)} value={v}>{l}</option>)}
    </select>
  );
}

export function SearchSelect({ value, onChange, options, placeholder = 'Search…', onCreate }: { value: any; onChange: (v: any, opt?: any) => void; options: { id: any; label: string; sub?: string }[]; placeholder?: string; onCreate?: (text: string) => void }) {
  const [open, setOpen] = useState(false);
  const [term, setTerm] = useState('');
  const ref = useRef<HTMLDivElement>(null);
  const cur = options.find((o) => String(o.id) === String(value));
  useEffect(() => {
    const h = (e: MouseEvent) => { if (ref.current && !ref.current.contains(e.target as any)) setOpen(false); };
    document.addEventListener('mousedown', h);
    return () => document.removeEventListener('mousedown', h);
  }, []);
  const list = options.filter((o) => !term || (o.label + ' ' + (o.sub || '')).toLowerCase().includes(term.toLowerCase())).slice(0, 60);
  return (
    <div ref={ref} style={{ position: 'relative' }}>
      <input value={open ? term : cur?.label || ''} placeholder={cur ? cur.label : placeholder} onFocus={() => { setOpen(true); setTerm(''); }} onChange={(e) => { setTerm(e.target.value); setOpen(true); }} />
      {open && (
        <div className="card" style={{ position: 'absolute', zIndex: 50, top: 42, left: 0, right: 0, maxHeight: 260, overflow: 'auto', padding: 4 }}>
          {list.map((o) => (
            <div key={o.id} onMouseDown={() => { onChange(o.id, o); setOpen(false); }} style={{ padding: '7px 10px', borderRadius: 8, cursor: 'pointer' }}
              onMouseEnter={(e) => (e.currentTarget.style.background = 'var(--rose-50)')} onMouseLeave={(e) => (e.currentTarget.style.background = '')}>
              <div style={{ fontWeight: 500 }}>{o.label}</div>{o.sub && <div className="small muted">{o.sub}</div>}
            </div>
          ))}
          {!list.length && <div className="small muted" style={{ padding: 8 }}>No match</div>}
          {onCreate && term && <div onMouseDown={() => { onCreate(term); setOpen(false); }} style={{ padding: '7px 10px', cursor: 'pointer', color: 'var(--brand)', fontWeight: 600 }}>+ Add “{term}”</div>}
        </div>
      )}
    </div>
  );
}

export function PartyPicker({ value, onChange, category, placeholder, allowCreate }: { value: any; onChange: (v: any, p?: any) => void; category?: string | string[]; placeholder?: string; allowCreate?: boolean }) {
  const { lookups, reloadLookups, toast } = useApp();
  const cats = category ? (Array.isArray(category) ? category : [category]) : null;
  const opts = (lookups?.parties || []).filter((p: any) => !cats || p.categories.some((c: string) => cats.includes(c))).map((p: any) => ({ id: p.id, label: p.name, sub: `${p.code}${p.phone ? ' · ' + p.phone : ''}` }));
  return (
    <SearchSelect value={value} onChange={onChange} options={opts} placeholder={placeholder || 'Search contacts…'}
      onCreate={allowCreate ? async (name) => {
        try {
          const p = await post('parties', { name, category: cats?.[0] || 'vendor', force: true });
          reloadLookups();
          onChange(p.id, p);
          toast(`Added ${name}`);
        } catch (e: any) { toast(e.message, true); }
      } : undefined} />
  );
}

export function AccountPicker({ value, onChange, subtypes, exclude }: { value: any; onChange: (v: any) => void; subtypes?: string[]; exclude?: any }) {
  const { lookups } = useApp();
  const opts = (lookups?.money_accounts || []).filter((a: any) => (!subtypes || subtypes.includes(a.subtype)) && String(a.id) !== String(exclude));
  return <Select value={value} onChange={onChange} options={opts.map((a: any) => [a.id, `${a.name} (${title(a.subtype)})`])} placeholder="Choose account…" />;
}

export function FileField({ value, onChange, module = 'general', label = 'Upload file' }: { value: any; onChange: (id: any, f?: any) => void; module?: string; label?: string }) {
  const [busy, setBusy] = useState(false);
  const [name, setName] = useState('');
  const { toast } = useApp();
  return (
    <div className="row">
      <label className="btn sm" style={{ cursor: 'pointer' }}>
        {busy ? 'Uploading…' : value ? 'Replace' : label}
        <input type="file" hidden accept=".pdf,.jpg,.jpeg,.png,.webp,.heic,.xlsx,.xls,.csv,.docx,.doc" onChange={async (e) => {
          const f = e.target.files?.[0];
          if (!f) return;
          setBusy(true);
          try {
            const fd = new FormData();
            fd.append('file', f);
            fd.append('module', module);
            const r = await api('POST', 'files', fd);
            setName(r.name);
            onChange(r.id, r);
          } catch (err: any) { toast(err.message, true); } finally { setBusy(false); e.target.value = ''; }
        }} />
      </label>
      {value ? <a href={`/api/files/${value}`} target="_blank" rel="noreferrer" className="small">{name || 'View file'}</a> : <span className="small muted">PDF / image, max 8 MB</span>}
      {value && <button type="button" className="link small" onClick={() => onChange(null)}>remove</button>}
    </div>
  );
}

export function Files({ files }: { files?: any[] }) {
  if (!files?.length) return null;
  return <div className="row">{files.map((f) => <a key={f.id} className="chip" href={`/api/files/${f.id}`} target="_blank" rel="noreferrer">📎 {f.name}</a>)}</div>;
}

// ───────────────────────── charts ─────────────────────────
export function BarChart({ data, series, height = 220, width = 720 }: { data: any[]; series: { k: string; label: string; color: string }[]; height?: number; width?: number }) {
  const W = width, H = height, P = { l: 56, r: 10, t: 12, b: 26 };
  const max = Math.max(1, ...data.flatMap((d) => series.map((s) => Math.abs(Number(d[s.k]) || 0))));
  const min = Math.min(0, ...data.flatMap((d) => series.map((s) => Number(d[s.k]) || 0)));
  const span = max - min || 1;
  const y = (v: number) => P.t + ((max - v) / span) * (H - P.t - P.b);
  const bw = (W - P.l - P.r) / Math.max(1, data.length);
  const inner = Math.min(18, (bw - 10) / series.length);
  const ticks = [max, max / 2, 0, min < 0 ? min : null].filter((x) => x !== null) as number[];
  return (
    <div>
      <svg viewBox={`0 0 ${W} ${H}`} className="chart" role="img">
        {ticks.map((t, i) => (
          <g key={i}>
            <line x1={P.l} x2={W - P.r} y1={y(t)} y2={y(t)} stroke="#efe7e8" />
            <text x={P.l - 8} y={y(t) + 4} textAnchor="end" fontSize="10.5" fill="#8a7b81">{compact(t)}</text>
          </g>
        ))}
        {data.map((d, i) => (
          <g key={i}>
            {series.map((s, j) => {
              const v = Number(d[s.k]) || 0;
              const x = P.l + i * bw + (bw - inner * series.length) / 2 + j * inner;
              return <rect key={s.k} x={x} y={Math.min(y(v), y(0))} width={inner - 2} height={Math.max(1, Math.abs(y(v) - y(0)))} rx="3" fill={s.color}><title>{`${s.label}: ${inr(v)}`}</title></rect>;
            })}
            <text x={P.l + i * bw + bw / 2} y={H - 8} textAnchor="middle" fontSize="10.5" fill="#8a7b81">{d.label}</text>
          </g>
        ))}
      </svg>
      <div className="legend">{series.map((s) => <span key={s.k} style={{ ['--c' as any]: s.color }}>{s.label}</span>)}</div>
    </div>
  );
}

export function Bars({ items, fmt = inr0 }: { items: { name: string; value: number }[]; fmt?: (n: any) => string }) {
  const max = Math.max(1, ...items.map((i) => Math.abs(i.value)));
  return (
    <div>
      {items.map((i) => (
        <div className="bar-row" key={i.name}>
          <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{i.name}</span>
          <div className="track"><div className="fill" style={{ width: `${(Math.abs(i.value) / max) * 100}%` }} /></div>
          <span className="right" style={{ fontWeight: 600 }}>{fmt(i.value)}</span>
        </div>
      ))}
      {!items.length && <div className="muted small">No data for this period</div>}
    </div>
  );
}

export function DocLinks({ type, id, label = 'PDF' }: { type: string; id: any; label?: string }) {
  return (
    <span className="row" style={{ gap: 6 }}>
      <a className="btn sm" href={`/api/pdf/${type}/${id}`} target="_blank" rel="noreferrer">{label}</a>
      <a className="btn sm" href={`/api/pdf/${type}/${id}?download=1`}>Download</a>
    </span>
  );
}

// ───────────────────────── address with free search (OpenStreetMap + India Post) ─────────────────────────
export const IN_STATES = ['Andhra Pradesh', 'Arunachal Pradesh', 'Assam', 'Bihar', 'Chhattisgarh', 'Goa', 'Gujarat', 'Haryana', 'Himachal Pradesh', 'Jharkhand', 'Karnataka', 'Kerala',
  'Madhya Pradesh', 'Maharashtra', 'Manipur', 'Meghalaya', 'Mizoram', 'Nagaland', 'Odisha', 'Punjab', 'Rajasthan', 'Sikkim', 'Tamil Nadu', 'Telangana', 'Tripura', 'Uttar Pradesh',
  'Uttarakhand', 'West Bengal', 'Andaman and Nicobar Islands', 'Chandigarh', 'Dadra and Nagar Haveli and Daman and Diu', 'Delhi', 'Jammu and Kashmir', 'Ladakh', 'Lakshadweep', 'Puducherry'];

export type Addr = { address?: string | null; city?: string | null; state?: string | null; pincode?: string | null };

/** Address search box + address / city / state / PIN fields. Fills everything from a search pick or a 6-digit PIN code. */
export function AddressFields({ value, onChange, label = 'Address', compact }: { value: Addr; onChange: (a: Addr) => void; label?: string; compact?: boolean }) {
  const [term, setTerm] = useState('');
  const [hits, setHits] = useState<any[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [offices, setOffices] = useState<any[]>([]);
  const box = useRef<HTMLDivElement>(null);
  const v = value || {};
  useEffect(() => {
    const q = term.trim();
    if (q.length < 3) { setHits(null); return; }
    const t = setTimeout(async () => {
      setBusy(true);
      try { setHits(await get<any[]>(`geo/search?q=${encodeURIComponent(q)}`)); } catch { setHits([]); } finally { setBusy(false); }
    }, 380);
    return () => clearTimeout(t);
  }, [term]);
  useEffect(() => {
    const h = (e: MouseEvent) => { if (box.current && !box.current.contains(e.target as any)) setHits(null); };
    document.addEventListener('mousedown', h);
    return () => document.removeEventListener('mousedown', h);
  }, []);
  const lookupPin = async (pin: string) => {
    if (!/^\d{6}$/.test(pin)) { setOffices([]); return; }
    try {
      const r = await get<any>(`geo/pincode/${pin}`);
      if (r.found) {
        setOffices(r.places || []);
        onChange({ ...v, pincode: pin, city: v.city || r.city, state: r.state || v.state });
      }
    } catch {}
  };
  return (
    <>
      <div className={`field ${compact ? '' : 'full'}`} ref={box} style={{ position: 'relative' }}>
        <label>Search {label.toLowerCase()} <span className="small muted">— type a place, street, area or PIN code</span></label>
        <input value={term} onChange={(e) => setTerm(e.target.value)} placeholder="e.g. Sector 18 Noida, or 201301" />
        {busy && <div className="hint">Searching…</div>}
        {hits && (
          <div className="card" style={{ position: 'absolute', zIndex: 60, top: 64, left: 0, right: 0, maxHeight: 280, overflow: 'auto', padding: 4 }}>
            {hits.map((h, i) => (
              <div key={i} onMouseDown={() => { onChange({ address: h.line || v.address, city: h.city || v.city, state: h.state || v.state, pincode: h.pincode || v.pincode }); setTerm(''); setHits(null); if (h.pincode) lookupPin(h.pincode); }}
                style={{ padding: '7px 10px', borderRadius: 8, cursor: 'pointer' }} onMouseEnter={(e) => (e.currentTarget.style.background = 'var(--rose-50)')} onMouseLeave={(e) => (e.currentTarget.style.background = '')}>
                <div style={{ fontWeight: 500 }}>{h.label}</div><div className="small muted">{h.source}</div>
              </div>
            ))}
            {!hits.length && <div className="small muted" style={{ padding: 8 }}>No match — type the address below</div>}
          </div>
        )}
      </div>
      <Field label={label} full><textarea rows={2} value={v.address || ''} onChange={(e) => onChange({ ...v, address: e.target.value })} placeholder="House / shop no., street, area, landmark" /></Field>
      <Field label="PIN code" hint={offices.length ? `${offices.length} post office(s): ${offices.slice(0, 3).map((o) => o.name).join(', ')}${offices.length > 3 ? '…' : ''}` : undefined}>
        <input inputMode="numeric" maxLength={6} value={v.pincode || ''} onChange={(e) => { const pin = e.target.value.replace(/\D/g, ''); onChange({ ...v, pincode: pin }); if (pin.length === 6) lookupPin(pin); }} />
      </Field>
      <Field label="City / district"><input value={v.city || ''} onChange={(e) => onChange({ ...v, city: e.target.value })} list={offices.length ? 'lu-offices' : undefined} />
        {offices.length > 0 && <datalist id="lu-offices">{Array.from(new Set(offices.map((o) => o.district))).map((d) => <option key={d} value={d} />)}</datalist>}</Field>
      <Field label="State"><input value={v.state || ''} onChange={(e) => onChange({ ...v, state: e.target.value })} list="lu-states" /><datalist id="lu-states">{IN_STATES.map((s) => <option key={s} value={s} />)}</datalist></Field>
    </>
  );
}

/** Single-value address (stored as one text) with the same search. */
export function AddressInput({ value, onChange, placeholder }: { value: string; onChange: (v: string) => void; placeholder?: string }) {
  const [hits, setHits] = useState<any[] | null>(null);
  const [focus, setFocus] = useState(false);
  useEffect(() => {
    const q = String(value || '').trim();
    if (!focus || q.length < 4) { setHits(null); return; }
    const t = setTimeout(async () => { try { setHits(await get<any[]>(`geo/search?q=${encodeURIComponent(q)}`)); } catch { setHits(null); } }, 450);
    return () => clearTimeout(t);
  }, [value, focus]);
  return (
    <div style={{ position: 'relative' }}>
      <input value={value || ''} onChange={(e) => onChange(e.target.value)} placeholder={placeholder || 'Start typing — suggestions appear'} onFocus={() => setFocus(true)} onBlur={() => setTimeout(() => { setFocus(false); setHits(null); }, 200)} />
      {hits && hits.length > 0 && (
        <div className="card" style={{ position: 'absolute', zIndex: 60, top: 42, left: 0, right: 0, maxHeight: 240, overflow: 'auto', padding: 4 }}>
          {hits.map((h, i) => <div key={i} onMouseDown={() => { onChange(h.label); setHits(null); }} style={{ padding: '7px 10px', cursor: 'pointer', borderRadius: 8 }}
            onMouseEnter={(e) => (e.currentTarget.style.background = 'var(--rose-50)')} onMouseLeave={(e) => (e.currentTarget.style.background = '')}>{h.label}</div>)}
        </div>
      )}
    </div>
  );
}

// ───────────────────────── Super Admin edit / delete ─────────────────────────
/** Returns a delete function for Super Admin: asks for a reason, explains what happens, posts to `${path}/delete`. */
export function useSuperDelete() {
  const ask = useAsk();
  const { toast, bump } = useApp();
  return async (path: string, label: string, note?: string, extra: any = {}) => {
    const reason = await ask({
      title: `Delete ${label}?`, danger: true, confirm: 'Delete', label: 'Reason (kept in the audit log)',
      body: <div className="warn-box small">{note || 'Money and stock effects are reversed in the books (on the original date) and the record disappears from every list. The audit log keeps a copy.'}</div>,
    });
    if (reason === null) return false;
    try {
      await post(`${path}/delete`, { reason: reason || undefined, ...extra });
      toast(`${label} deleted`);
      bump();
      return true;
    } catch (e: any) {
      toast(e.message, true);
      return false;
    }
  };
}

export function useIsSuper() {
  const { me } = useApp();
  return !!me?.user?.is_super_admin;
}

/** Edit + Delete buttons that only the Super Admin sees. */
export function SuperActions({ onEdit, onDelete, small }: { onEdit?: () => void; onDelete?: () => void; small?: boolean }) {
  const sup = useIsSuper();
  if (!sup) return null;
  return (
    <>
      {onEdit && <button type="button" className={`btn ${small ? 'sm' : ''}`} onClick={(e) => { e.stopPropagation(); onEdit(); }}>✎ Edit</button>}
      {onDelete && <button type="button" className={`btn danger ${small ? 'sm' : ''}`} onClick={(e) => { e.stopPropagation(); onDelete(); }}>Delete</button>}
    </>
  );
}

/** Import rows from an Excel / CSV file: download the template, check the file (nothing saved), then import. */
export function ImportDialog({ kind, onClose, onDone }: { kind: string; onClose: () => void; onDone: () => void }) {
  const { toast, reloadLookups } = useApp();
  const [file, setFile] = useState<File | null>(null);
  const [res, setRes] = useState<any>(null);
  const [busy, setBusy] = useState(false);
  const send = async (dry: boolean) => {
    if (!file) return;
    setBusy(true);
    try {
      const fd = new FormData();
      fd.append('file', file);
      if (dry) fd.append('dry_run', '1');
      const r = await fetch(`/api/import/rows/${kind}`, { method: 'POST', body: fd, credentials: 'same-origin' });
      const j = await r.json().catch(() => ({ ok: false, error: `Server error (${r.status})` }));
      if (!r.ok || !j.ok) throw new Error(j.error || 'Failed');
      setRes(j.data);
      if (!dry && !j.data.dry_run) { toast(`Imported: ${j.data.created} new, ${j.data.updated} updated`); reloadLookups(); onDone(); }
    } catch (e: any) { toast(e.message, true); } finally { setBusy(false); }
  };
  return (
    <Modal title={`Import ${title(kind)}`} onClose={onClose} foot={<><button className="btn" onClick={onClose}>Close</button><button className="btn" disabled={!file || busy} onClick={() => send(true)}>Check file</button><button className="btn primary" disabled={!file || busy || !res || res.errors?.length > 0} onClick={() => send(false)}>Import</button></>}>
      <div className="stack">
        <div className="small">1. <a href={`/api/import/template/${kind}`}>Download the template</a>, fill it in Excel (keep the header row).</div>
        <div className="small">2. Choose the file (.xlsx or .csv): <input type="file" accept=".xlsx,.csv" onChange={(e) => { setFile(e.target.files?.[0] || null); setRes(null); }} /></div>
        <div className="small">3. <b>Check file</b> shows what will happen — nothing is saved until you press <b>Import</b>. The import is all-or-nothing.</div>
        {res && (
          <div className={res.errors?.length ? 'warn-box' : 'info-box'}>
            {res.rows} row(s): {res.created} new · {res.updated} updated · {res.skipped} skipped{res.errors?.length ? ` · ${res.errors.length} with errors (fix them and check again)` : ' — ready to import'}
            {res.errors?.length > 0 && <ul className="small">{res.errors.slice(0, 20).map((e: any) => <li key={e.row}>Row {e.row}: {e.error}</li>)}</ul>}
            {!res.errors?.length && res.results?.length > 0 && <div className="small muted">{res.results.slice(0, 8).map((x: any) => `${x.action}: ${x.label}`).join(' · ')}{res.results.length > 8 ? ' …' : ''}</div>}
          </div>
        )}
      </div>
    </Modal>
  );
}
