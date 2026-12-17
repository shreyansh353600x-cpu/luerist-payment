'use client';
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Ctx, Me, get, post, AskProvider, title } from './ui';
import { Login, Setup, ForcePassword, ResetPassword, NoDatabase } from './views/Auth';
import Dashboard from './views/Dashboard';
import { Approvals, Notifications } from './views/Inbox';
import { FundingList, FundingDetail, Trading, Accounts, Wallets, Payments } from './views/Finance';
import { Expenses } from './views/Expenses';
import { Parties, PartyDetail } from './views/Parties';
import { POList, POForm, PODetail, GRNList } from './views/Purchasing';
import { Inventory } from './views/Inventory';
import { SalesList, SaleForm, SaleDetail } from './views/Sales';
import { Ledger, Reports, Billing } from './views/Accounting';
import { Users, Roles, Settings, Audit, Profile } from './views/Admin';
import { Portal, PortalOrder } from './views/Portal';
import { RecordsPage } from './views/Records';
import { Employees, Attendance, Leaves, Payroll, MyWork } from './views/HR';

type NavItem = { to: string; label: string; ic: string; show: (c: (m: string, a?: string) => boolean) => boolean; count?: 'approvals' | 'notes' };
const NAV: [string, NavItem[]][] = [
  ['Overview', [
    { to: '/', label: 'Dashboard', ic: '◈', show: (c) => c('dashboard') && (c('funding') || c('sales') || c('purchase_orders') || c('expenses') || c('inventory')) },
    { to: '/my', label: 'My work', ic: '✎', show: () => true },
    { to: '/approvals', label: 'Approvals', ic: '✓', show: (c) => c('approvals') || c('approvals', 'approve'), count: 'approvals' },
    { to: '/notifications', label: 'Notifications', ic: '◔', show: () => true, count: 'notes' },
  ]],
  ['Finance', [
    { to: '/funding', label: 'Funding & Loans', ic: '₹', show: (c) => c('funding') },
    { to: '/trading', label: 'Trading', ic: '↗', show: (c) => c('trading') },
    { to: '/accounts', label: 'Accounts & Transfers', ic: '⇄', show: (c) => c('accounts') || c('transfers') },
    { to: '/wallets', label: 'Wallet Holders', ic: '◐', show: (c) => c('wallets') },
    { to: '/payments', label: 'Payments', ic: '⟳', show: (c) => c('payments') },
    { to: '/expenses', label: 'Business Expenses', ic: '▤', show: (c) => c('expenses') },
    { to: '/transport', label: 'Transport', ic: '⛟', show: (c) => c('transport') },
    { to: '/food', label: 'Food Expenses', ic: '☕', show: (c) => c('food') },
  ]],
  ['Operations', [
    { to: '/manufacturers', label: 'Manufacturers', ic: '⚗', show: (c) => c('manufacturers') },
    { to: '/suppliers', label: 'Suppliers', ic: '▣', show: (c) => c('suppliers') },
    { to: '/purchase-orders', label: 'Orders', ic: '☰', show: (c) => c('purchase_orders') },
    { to: '/grn', label: 'Goods Receipt', ic: '⬇', show: (c) => c('grn') },
    { to: '/inventory', label: 'Inventory', ic: '◫', show: (c) => c('inventory') },
    { to: '/purchase-requests', label: 'Purchase Requests', ic: '✋', show: (c) => c('purchase_requests') },
    { to: '/costing', label: 'Product Costing', ic: '∑', show: (c) => c('costing') },
  ]],
  ['Sales', [
    { to: '/sales', label: 'Sales & Revenue', ic: '◆', show: (c) => c('sales') },
    { to: '/customers', label: 'Customers', ic: '☺', show: (c) => c('contacts') || c('sales') || c('crm') },
    { to: '/support', label: 'Customer Support', ic: '☎', show: (c) => c('crm') },
    { to: '/refunds', label: 'Refunds & Returns', ic: '↺', show: (c) => c('refunds') },
  ]],
  ['Marketing', [
    { to: '/events', label: 'Stalls & Events', ic: '⛺', show: (c) => c('events') },
    { to: '/influencers', label: 'Influencers', ic: '★', show: (c) => c('influencers') },
    { to: '/campaigns', label: 'Ad Campaigns', ic: '◎', show: (c) => c('campaigns') },
  ]],
  ['People', [
    { to: '/hr/employees', label: 'Employees', ic: '☻', show: (c) => c('employees') },
    { to: '/hr/attendance', label: 'Attendance', ic: '◷', show: (c) => c('attendance') },
    { to: '/hr/leaves', label: 'Leaves & Holidays', ic: '☼', show: (c) => c('leaves') },
    { to: '/hr/payroll', label: 'Payroll', ic: '₹', show: (c) => c('payroll') },
    { to: '/tasks', label: 'Tasks & Projects', ic: '☑', show: (c) => c('tasks') },
  ]],
  ['Accounts', [
    { to: '/ledger', label: 'Ledger', ic: '≣', show: (c) => c('ledger') },
    { to: '/reports', label: 'Financial Reports', ic: '◧', show: (c) => c('reports') || c('ledger') },
    { to: '/gst', label: 'GST & Input Credit', ic: '%', show: (c) => c('reports') || c('ledger') },
    { to: '/billing', label: 'Billing & Documents', ic: '⎙', show: (c) => c('billing') || c('payments') || c('sales') },
    { to: '/contacts', label: 'Contact Directory', ic: '☏', show: (c) => c('contacts') },
  ]],
  ['Administration', [
    { to: '/users', label: 'Users', ic: '☻', show: (c) => c('users') },
    { to: '/roles', label: 'Roles & Permissions', ic: '⚿', show: (c) => c('roles') },
    { to: '/technology', label: 'Website & Tech', ic: '⌘', show: (c) => c('technology') },
    { to: '/documents', label: 'Documents', ic: '▢', show: (c) => c('documents') },
    { to: '/compliance', label: 'Compliance', ic: '⚑', show: (c) => c('compliance') },
    { to: '/settings', label: 'Settings', ic: '⚙', show: (c) => c('settings') },
    { to: '/audit', label: 'Audit Log', ic: '⌕', show: (c) => c('audit') },
  ]],
];

function useRoute() {
  const [loc, setLoc] = useState(() => (typeof window === 'undefined' ? '/' : window.location.pathname + window.location.search));
  useEffect(() => {
    const h = () => setLoc(window.location.pathname + window.location.search);
    window.addEventListener('popstate', h);
    return () => window.removeEventListener('popstate', h);
  }, []);
  const nav = useCallback((to: string) => {
    if (to === window.location.pathname + window.location.search) return;
    window.history.pushState({}, '', to);
    setLoc(to);
    window.scrollTo(0, 0);
  }, []);
  const [path, search] = loc.split('?');
  return { path: path || '/', query: new URLSearchParams(search || ''), nav };
}

export default function App() {
  const [stage, setStage] = useState<'loading' | 'nodb' | 'setup' | 'login' | 'password' | 'app'>('loading');
  const [me, setMe] = useState<Me | null>(null);
  const [lookups, setLookups] = useState<any>(null);
  const [tick, setTick] = useState(0);
  const [toasts, setToasts] = useState<{ id: number; msg: string; err?: boolean }[]>([]);
  const { path, query, nav } = useRoute();

  const toast = useCallback((msg: string, err = false) => {
    const id = Date.now() + Math.random();
    setToasts((t) => [...t, { id, msg, err }]);
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), err ? 6000 : 3200);
  }, []);

  const loadMe = useCallback(async () => {
    try {
      const m = await get<Me>('auth/me');
      setMe(m);
      if (m.user.must_change_password) { setStage('password'); return; }
      setStage('app');
      if (m.portal === 'staff') get('lookups').then(setLookups).catch(() => {});
    } catch {
      setStage('login');
    }
  }, []);

  useEffect(() => {
    (async () => {
      if (window.location.pathname.startsWith('/reset')) { setStage('login'); return; }
      try {
        const st = await get<any>('setup/status');
        if (!st.db) return setStage('nodb');
        if (!st.has_users) return setStage('setup');
      } catch { return setStage('nodb'); }
      await loadMe();
    })();
    const a = () => setStage('login');
    const p = () => setStage('password');
    window.addEventListener('lu-auth', a);
    window.addEventListener('lu-password', p);
    return () => { window.removeEventListener('lu-auth', a); window.removeEventListener('lu-password', p); };
  }, [loadMe]);

  const can = useCallback((m: string, a = 'view') => !!me && (me.user.is_super_admin || !!me.perms[m]?.includes(a)), [me]);
  const reloadLookups = useCallback(() => { get('lookups').then(setLookups).catch(() => {}); }, []);
  const bump = useCallback(() => setTick((t) => t + 1), []);
  const value = useMemo(() => ({ me: me as Me, lookups, reloadLookups, nav, path, query, can, toast, bump, tick }), [me, lookups, reloadLookups, nav, path, query, can, toast, bump, tick]);

  const toastsEl = <div className="toasts">{toasts.map((t) => <div key={t.id} className={`toast ${t.err ? 'err' : ''}`}>{t.msg}</div>)}</div>;

  if (path.startsWith('/reset')) return <Ctx.Provider value={value}><ResetPassword token={query.get('token') || ''} />{toastsEl}</Ctx.Provider>;
  if (stage === 'loading') return <div className="auth"><div className="auth-art"><div><div className="word">LUÉRIST</div></div></div><div className="auth-form"><div className="muted">Loading…</div></div></div>;
  if (stage === 'nodb') return <NoDatabase />;
  if (stage === 'setup') return <Ctx.Provider value={value}><Setup onDone={() => setStage('login')} />{toastsEl}</Ctx.Provider>;
  if (stage === 'login') return <Ctx.Provider value={value}><Login onDone={loadMe} />{toastsEl}</Ctx.Provider>;
  if (stage === 'password') return <Ctx.Provider value={value}><ForcePassword onDone={loadMe} />{toastsEl}</Ctx.Provider>;

  return (
    <Ctx.Provider value={value}>
      <AskProvider>
        <Shell />
        {toastsEl}
      </AskProvider>
    </Ctx.Provider>
  );
}

function Shell() {
  const { me, path, nav, can, tick } = React.useContext(Ctx);
  const [open, setOpen] = useState(false);
  const [counts, setCounts] = useState({ approvals: 0, notes: 0 });
  const [term, setTerm] = useState('');
  const [results, setResults] = useState<any[] | null>(null);
  const portal = me.portal !== 'staff';

  useEffect(() => {
    let alive = true;
    const load = async () => {
      try {
        const n = await get<any>('notifications?unread=1');
        const a = !portal && (can('approvals') || can('approvals', 'approve')) ? await get<any[]>('approvals') : [];
        if (alive) setCounts({ notes: Number(n.counts?.unread || 0), approvals: a.filter((x) => x.can_decide).length });
      } catch {}
    };
    load();
    const t = setInterval(load, 60000);
    return () => { alive = false; clearInterval(t); };
  }, [tick, portal, can]);

  useEffect(() => {
    if (term.length < 2) { setResults(null); return; }
    const t = setTimeout(() => get<any[]>(`search?q=${encodeURIComponent(term)}`).then(setResults).catch(() => {}), 220);
    return () => clearTimeout(t);
  }, [term]);

  useEffect(() => { setOpen(false); }, [path]);

  const go = (e: React.MouseEvent, to: string) => { e.preventDefault(); nav(to); };
  const isOn = (to: string) => (to === '/' ? path === '/' : path === to || path.startsWith(to + '/'));
  const initials = (me.user.full_name || '?').split(' ').map((x: string) => x[0]).slice(0, 2).join('').toUpperCase();

  const nav_ = portal
    ? [['Portal', [
        { to: '/portal', label: me.roles[0]?.name ? `${me.roles[0].name} Portal` : 'My Portal', ic: '◈', show: () => true },
        { to: '/notifications', label: 'Notifications', ic: '◔', show: () => true, count: 'notes' },
        { to: '/profile', label: 'Profile & Security', ic: '⚿', show: () => true },
      ]] as [string, NavItem[]]]
    : [...NAV, ['Me', [{ to: '/profile', label: 'Profile & Security', ic: '⚿', show: () => true }]] as [string, NavItem[]]];

  return (
    <div className="shell">
      <aside className={`side ${open ? 'open' : ''}`}>
        <div className="brand"><div className="word">LUÉRIST</div><small>Enterprise Portal</small></div>
        <nav className="nav">
          {nav_.map(([group, items]) => {
            const vis = items.filter((i) => i.show(can));
            if (!vis.length) return null;
            return (
              <div key={group}>
                <div className="nav-group">{group}</div>
                {vis.map((i) => (
                  <a key={i.to} href={i.to} className={isOn(i.to) || (i.to === '/portal' && path.startsWith('/portal')) ? 'on' : ''} onClick={(e) => go(e, i.to)}>
                    <span className="ic">{i.ic}</span>{i.label}
                    {i.count && counts[i.count] > 0 && <span className="count">{counts[i.count]}</span>}
                  </a>
                ))}
              </div>
            );
          })}
        </nav>
      </aside>
      <div className="main">
        <header className="top">
          <button className="iconbtn menu-toggle" onClick={() => setOpen(!open)} aria-label="Menu">☰</button>
          {!portal && (
            <div className="search">
              <span className="glass">⌕</span>
              <input placeholder="Search orders, invoices, contacts, products, transactions…" value={term} onChange={(e) => setTerm(e.target.value)} onBlur={() => setTimeout(() => setResults(null), 200)} />
              {results && (
                <div className="results">
                  {results.map((r, i) => (
                    <a key={i} href={r.link} onMouseDown={(e) => { e.preventDefault(); nav(r.link); setTerm(''); setResults(null); }}>
                      <span className="chip">{r.type}</span> <b>{r.label}</b> <span className="small muted">{r.sub}</span>
                    </a>
                  ))}
                  {!results.length && <div className="small muted" style={{ padding: 10 }}>No matches</div>}
                </div>
              )}
            </div>
          )}
          <div className="spacer" />
          <button className="iconbtn" onClick={() => nav('/notifications')} aria-label="Notifications">🔔{counts.notes > 0 && <span className="dot">{counts.notes}</span>}</button>
          <div className="user-chip">
            <div className="avatar">{initials}</div>
            <div className="who"><b>{me.user.full_name}</b><small>{me.user.is_super_admin ? 'Super Admin' : me.roles.map((r) => r.name).join(', ') || 'User'}</small></div>
            <button className="btn ghost sm" onClick={async () => { try { await post('auth/logout'); } catch {} window.location.href = '/'; }}>Sign out</button>
          </div>
        </header>
        <main className="content"><Router /></main>
      </div>
    </div>
  );
}

function Router() {
  const { path, me, can } = React.useContext(Ctx);
  const seg = path.split('/').filter(Boolean);
  const [a, b, c] = seg;
  if (me.portal !== 'staff') {
    if (a === 'portal' && b === 'orders' && c) return <PortalOrder id={Number(c)} />;
    if (a === 'notifications') return <Notifications />;
    if (a === 'profile') return <Profile />;
    return <Portal />;
  }
  switch (a) {
    case undefined: return can('dashboard') && (can('funding') || can('sales') || can('purchase_orders') || can('expenses') || can('inventory')) ? <Dashboard /> : <MyWork />;
    case 'my': return <MyWork />;
    case 'events': return <RecordsPage key="events" module="events" />;
    case 'influencers': return <RecordsPage key="influencers" module="influencers" />;
    case 'campaigns': return <RecordsPage key="campaigns" module="campaigns" />;
    case 'technology': return <RecordsPage key="technology" module="technology" />;
    case 'documents': return <RecordsPage key="documents" module="documents" />;
    case 'compliance': return <RecordsPage key="compliance" module="compliance" />;
    case 'refunds': return <RecordsPage key="refunds" module="refunds" />;
    case 'support': return <RecordsPage key="tickets" module="tickets" />;
    case 'purchase-requests': return <RecordsPage key="purchase_requests" module="purchase_requests" />;
    case 'costing': return <RecordsPage key="costing" module="costing" />;
    case 'tasks': return <RecordsPage key="tasks" module="tasks" />;
    case 'hr':
      if (b === 'attendance') return <Attendance />;
      if (b === 'leaves') return <Leaves />;
      if (b === 'payroll') return <Payroll />;
      return <Employees />;
    case 'approvals': return <Approvals />;
    case 'notifications': return <Notifications />;
    case 'funding': return b ? <FundingDetail id={Number(b)} /> : <FundingList />;
    case 'trading': return <Trading />;
    case 'accounts': return <Accounts tab="accounts" />;
    case 'transfers': return <Accounts tab="transfers" />;
    case 'wallets': return <Wallets />;
    case 'payments': return <Payments />;
    case 'expenses': return <Expenses view="expenses" />;
    case 'transport': return <Expenses view="transport" />;
    case 'food': return <Expenses view="food" />;
    case 'manufacturers': return <Parties category="manufacturer" />;
    case 'suppliers': return <Parties category="supplier" />;
    case 'customers': return <Parties category="customer" />;
    case 'contacts': return b ? <PartyDetail id={Number(b)} /> : <Parties category="" />;
    case 'purchase-orders':
      if (b === 'new') return <POForm />;
      if (b && c === 'edit') return <POForm id={Number(b)} />;
      return b ? <PODetail id={Number(b)} /> : <POList />;
    case 'grn': return <GRNList />;
    case 'inventory': return <Inventory />;
    case 'sales': return b === 'new' ? <SaleForm /> : b && c === 'edit' ? <SaleForm key={`edit-${b}`} id={Number(b)} /> : b ? <SaleDetail id={Number(b)} /> : <SalesList />;
    case 'ledger': return <Ledger />;
    case 'reports': return <Reports />;
    case 'gst': return <Reports key="gst" initial="gst" />;
    case 'billing': return <Billing />;
    case 'users': return <Users />;
    case 'roles': return <Roles />;
    case 'settings': return <Settings />;
    case 'audit': return <Audit />;
    case 'profile': return <Profile />;
    default: return <div className="empty"><b>Page not found</b>{title(a)}</div>;
  }
}
