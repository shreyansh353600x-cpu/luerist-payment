'use client';
import React, { useEffect, useState } from 'react';
import { useApi, useApp, useAction, useAsk, post, patch, PageHead, Table, Badge, Drawer, KV, inr, fdate, fdt, title, Field, Select, Loading, Tabs, Modal, YesNo, AccountPicker, ErrorBox, AddressInput, Stat, SuperActions, useSuperDelete } from '../ui';

function Secret({ label, value, note }: { label: string; value: string; note?: string }) {
  return (<><p>{label}</p><div className="secret">{value}</div>{note && <p className="small muted">{note}</p>}<button className="btn sm mt" onClick={() => navigator.clipboard?.writeText(value)}>Copy</button></>);
}

export function Users() {
  const { can, query, lookups, me } = useApp();
  const del = useSuperDelete();
  const { data, reload } = useApi<any[]>('users');
  const [edit, setEdit] = useState<any>(null);
  const [secret, setSecret] = useState<any>(null);
  const [hist, setHist] = useState<any>(null);
  const { data: history } = useApi<any[]>(hist ? `auth/login-history?all=${hist === 'all' ? 1 : ''}&user_id=${hist === 'all' ? '' : hist}` : null, [hist]);
  const { run, busy } = useAction();
  const ask = useAsk();
  useEffect(() => { const o = query.get('open'); if (o && data) setEdit(data.find((u) => String(u.id) === o) || null); }, [query, data]);
  const roles: any[] = (lookups?.roles || []).filter((r: any) => r.portal === 'staff');
  const save = async () => {
    const body = { ...edit };
    const r: any = await run(() => (edit.id ? patch(`users/${edit.id}`, body) : post('users', body)), edit.id ? 'User updated' : 'User created');
    if (r) { if (r.temporary_password) setSecret({ title: `Login for @${r.username}`, label: `Username: ${r.username}`, value: r.temporary_password, note: 'Temporary password — shown once. They must change it at first sign-in.' }); setEdit(null); reload(); }
  };
  const userAct = async (u: any, a: string) => {
    if (a === 'reset') {
      if (!(await ask({ title: `Reset password for ${u.full_name}?`, body: <p>Their sessions will be signed out and a one-time temporary password will be shown to you.</p>, confirm: 'Reset' }))) return;
      const r: any = await run(() => post(`users/${u.id}/reset-password`));
      if (r) setSecret({ title: 'Temporary password', label: `For @${u.username}`, value: r.temporary_password, note: 'Share it privately. Their old password no longer works. You can never see the existing password.' });
    } else if (a === 'link') {
      const r: any = await run(() => post(`users/${u.id}/reset-link`));
      if (r) setSecret({ title: 'Password reset link', label: `Valid for ${r.expires_in_hours} hours, single use`, value: `${window.location.origin}/reset?token=${r.token}` });
    } else if (a === 'unlock') { if (await run(() => patch(`users/${u.id}`, { unlock: true }), 'Unlocked')) reload(); }
    else if (a === '2fa') { if ((await ask({ title: 'Turn off 2FA for this user?', confirm: 'Turn off', danger: true })) && (await run(() => post(`users/${u.id}/disable-2fa`), '2FA reset'))) reload(); }
    reload();
  };
  return (
    <div>
      <PageHead title="Users" sub="No public sign-up — every login is created here. Passwords are hashed and never visible, even to the Super Admin.">
        <button className="btn" onClick={() => setHist('all')}>Login activity</button>
        {can('users', 'create') && <button className="btn primary" onClick={() => setEdit({ roles: ['employee'], status: 'active' })}>+ User</button>}
      </PageHead>
      <div className="card">
        <Table rows={data} bulk={{ kind: 'users', name: 'users' }} onRow={(u) => setEdit({ ...u })} cols={[
          { k: 'full_name', label: 'User', render: (u) => <div><b>{u.full_name}</b> {u.is_super_admin && <Badge s="active">Super Admin</Badge>}<div className="small muted">@{u.username}{u.email ? ' · ' + u.email : ''}{u.employee_code ? ' · ' + u.employee_code : ''}</div></div> },
          { k: 'roles', label: 'Roles', render: (u) => u.roles.map((r: string) => <span key={r} className="chip">{title(r)}</span>) },
          { k: 'party_name', label: 'Linked profile' },
          { k: 'last_login_at', label: 'Last login', render: (u) => <div>{fdt(u.last_login_at)}<div className="small muted">{u.last_login_ip}</div></div> },
          { k: 'totp_enabled', label: '2FA', render: (u) => (u.totp_enabled ? <Badge s="active">On</Badge> : <span className="small muted">Off</span>) },
          { k: 'status', label: 'Status', render: (u) => <div><Badge s={u.status} />{u.locked_until && new Date(u.locked_until) > new Date() && <div><Badge s="failed">Locked</Badge></div>}{u.reset_requested && <div><Badge s="pending">Reset requested</Badge></div>}{u.must_change_password && <div className="small muted">temp password</div>}</div> },
          { k: 'x', label: '', render: (u) => can('users', 'edit') && (!u.is_super_admin || me.user.is_super_admin) ? (
            <div className="row" style={{ gap: 4 }} onClick={(e) => e.stopPropagation()}>
              <button className="btn sm" disabled={busy} onClick={() => userAct(u, 'reset')}>Reset password</button>
              <button className="btn sm ghost" onClick={() => userAct(u, 'link')}>Reset link</button>
              {u.locked_until && new Date(u.locked_until) > new Date() && <button className="btn sm ghost" onClick={() => userAct(u, 'unlock')}>Unlock</button>}
              {u.totp_enabled && can('users', 'manage') && u.id !== me.user.id && <button className="btn sm ghost" onClick={() => userAct(u, '2fa')}>Reset 2FA</button>}
              <button className="btn sm ghost" onClick={() => setHist(u.id)}>History</button>
              {u.id !== me.user.id && <SuperActions small onDelete={async () => { if (await del(`users/${u.id}`, `login @${u.username}`, 'The login is removed. Records they created stay.')) reload(); }} />}
            </div>) : null },
        ]} />
      </div>
      {edit && (
        <Drawer title={edit.id ? edit.full_name : 'New user'} onClose={() => setEdit(null)} foot={<><button className="btn" onClick={() => setEdit(null)}>Cancel</button><button className="btn primary" disabled={busy} onClick={save}>{edit.id ? 'Save' : 'Create user'}</button></>}>
          <div className="form">
            <Field label="Full name" req><input value={edit.full_name || ''} onChange={(e) => setEdit({ ...edit, full_name: e.target.value })} /></Field>
            <Field label="Username" req><input value={edit.username || ''} disabled={!!edit.id} onChange={(e) => setEdit({ ...edit, username: e.target.value.toLowerCase() })} /></Field>
            <Field label="Email"><input value={edit.email || ''} onChange={(e) => setEdit({ ...edit, email: e.target.value })} /></Field>
            <Field label="Employee ID"><input value={edit.employee_code || ''} onChange={(e) => setEdit({ ...edit, employee_code: e.target.value })} /></Field>
            <Field label="Phone"><input value={edit.phone || ''} onChange={(e) => setEdit({ ...edit, phone: e.target.value })} /></Field>
            <Field label="Department"><input value={edit.department || ''} onChange={(e) => setEdit({ ...edit, department: e.target.value })} /></Field>
            <Field label="Designation"><input value={edit.designation || ''} onChange={(e) => setEdit({ ...edit, designation: e.target.value })} /></Field>
            {edit.id && <Field label="Account status"><Select value={edit.status} onChange={(x) => setEdit({ ...edit, status: x })} allowEmpty={false} options={[['active', 'Active'], ['inactive', 'Inactive'], ['suspended', 'Suspended']]} /></Field>}
            {(!edit.id || can('roles', 'manage')) && !edit.party_id && (
              <Field label="Roles" full hint="A user can hold several roles; their permissions combine">
                <div className="row">{roles.map((r: any) => (
                  <label key={r.key} className="check chip" style={{ padding: '4px 10px', background: edit.roles?.includes(r.key) ? 'var(--rose-100)' : undefined }}>
                    <input type="checkbox" checked={!!edit.roles?.includes(r.key)} disabled={r.key === 'super_admin' && !me.user.is_super_admin} onChange={(e) => setEdit({ ...edit, roles: e.target.checked ? [...(edit.roles || []), r.key] : edit.roles.filter((x: string) => x !== r.key) })} />{r.name}
                  </label>
                ))}</div>
              </Field>
            )}
            {edit.party_id && <div className="info-box full">Portal user linked to {edit.party_name}. Portal access is limited to their own records.</div>}
          </div>
        </Drawer>
      )}
      {secret && <Modal title={secret.title} onClose={() => setSecret(null)} foot={<button className="btn primary" onClick={() => setSecret(null)}>Done</button>}><Secret label={secret.label} value={secret.value} note={secret.note} /></Modal>}
      {hist && (
        <Drawer title="Login activity" onClose={() => setHist(null)} wide>
          {!history ? <Loading /> : <div className="card"><Table rows={history} cols={[{ k: 'created_at', label: 'Time', render: (r) => fdt(r.created_at) }, { k: 'full_name', label: 'User', render: (r) => r.full_name || r.identifier }, { k: 'success', label: 'Result', render: (r) => <Badge s={r.success ? 'completed' : 'failed'}>{r.success ? 'Success' : 'Failed'}</Badge> }, { k: 'reason', label: 'Detail' }, { k: 'ip', label: 'IP' }, { k: 'suspicious', label: '', render: (r) => r.suspicious ? <Badge s="high">New location</Badge> : null }, { k: 'user_agent', label: 'Device', render: (r) => <span className="small muted">{(r.user_agent || '').slice(0, 60)}</span> }]} /></div>}
        </Drawer>
      )}
    </div>
  );
}

export function Roles() {
  const { can } = useApp();
  const { data, reload } = useApi<any>('roles');
  const [sel, setSel] = useState<any>(null);
  const [perms, setPerms] = useState<Record<string, string[]>>({});
  const [nr, setNr] = useState<any>(null);
  const { run, busy } = useAction();
  useEffect(() => { if (sel) setPerms(JSON.parse(JSON.stringify(sel.permissions || {}))); }, [sel]);
  if (!data) return <Loading />;
  const toggle = (m: string, a: string) => setPerms((p) => { const cur = new Set(p[m] || []); cur.has(a) ? cur.delete(a) : cur.add(a); return { ...p, [m]: Array.from(cur) }; });
  const groups = Array.from(new Set(data.modules.map((m: any) => m.group))) as string[];
  const editable = sel && sel.key !== 'super_admin' && sel.portal === 'staff' && can('roles', 'manage');
  return (
    <div>
      <PageHead title="Roles & Permissions" sub="Permissions are enforced on the server for every request — hiding a menu is not the only protection">
        {can('roles', 'manage') && <button className="btn primary" onClick={() => setNr({ name: '', description: '' })}>+ Custom role</button>}
      </PageHead>
      <div className="grid g3">
        <div className="card">
          {data.roles.map((r: any) => (
            <div key={r.id} onClick={() => setSel(r)} style={{ padding: '12px 16px', borderBottom: '1px solid var(--line-2)', cursor: 'pointer', background: sel?.id === r.id ? 'var(--rose-50)' : '' }}>
              <div className="row between"><b>{r.name}</b><span className="small muted">{r.users} users</span></div>
              <div className="small muted">{r.description}{r.portal !== 'staff' ? ' · portal role' : ''}</div>
            </div>
          ))}
        </div>
        <div className="card card-pad span2">
          {!sel ? <div className="muted">Select a role to view or edit its permissions.</div> : sel.key === 'super_admin' ? (
            <div><h3>{sel.name}</h3><p className="muted">Full control of every module and action. Super Admin actions are still recorded in the audit log, and posted financial history still can’t be silently altered.</p></div>
          ) : sel.portal !== 'staff' ? (
            <div><h3>{sel.name}</h3><p className="muted">Portal role — sees only their own profile, orders, payments{sel.key === 'wallet_holder' ? ', wallet and assigned payment requests' : ''}. Scoping is fixed for safety.</p></div>
          ) : (
            <>
              <div className="row between"><h3 style={{ margin: 0 }}>{sel.name}</h3>{editable && <button className="btn primary" disabled={busy} onClick={async () => { if (await run(() => patch(`roles/${sel.id}`, { permissions: perms }), 'Permissions saved')) reload(); }}>Save permissions</button>}</div>
              <div className="table-wrap mt">
                <table className="t">
                  <thead><tr><th>Module</th>{data.actions.map((a: string) => <th key={a} style={{ textAlign: 'center' }}>{a}</th>)}</tr></thead>
                  <tbody>
                    {groups.map((g) => (
                      <React.Fragment key={g}>
                        <tr><td colSpan={10} style={{ background: '#fcfafa', fontSize: 11, letterSpacing: 1, textTransform: 'uppercase', color: 'var(--brand)', fontWeight: 700 }}>{g}</td></tr>
                        {data.modules.filter((m: any) => m.group === g).map((m: any) => (
                          <tr key={m.key}><td>{m.label}</td>{data.actions.map((a: string) => <td key={a} style={{ textAlign: 'center' }}><input type="checkbox" disabled={!editable} checked={!!perms[m.key]?.includes(a)} onChange={() => toggle(m.key, a)} /></td>)}</tr>
                        ))}
                      </React.Fragment>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </div>
      </div>
      {nr && (
        <Modal title="New role" onClose={() => setNr(null)} foot={<><button className="btn" onClick={() => setNr(null)}>Cancel</button><button className="btn primary" disabled={busy} onClick={async () => { const r: any = await run(() => post('roles', nr), 'Role created'); if (r) { setNr(null); reload(); } }}>Create</button></>}>
          <div className="form" style={{ gridTemplateColumns: '1fr' }}>
            <Field label="Role name"><input value={nr.name} onChange={(e) => setNr({ ...nr, name: e.target.value })} /></Field>
            <Field label="Description"><input value={nr.description} onChange={(e) => setNr({ ...nr, description: e.target.value })} /></Field>
          </div>
        </Modal>
      )}
    </div>
  );
}

export function Settings() {
  const { can, reloadLookups, lookups, me } = useApp();
  const { data, reload } = useApi<any>('settings');
  const [tab, setTab] = useState('business');
  const [v, setV] = useState<any>(null);
  const [key, setKey] = useState<any>(null);
  const [acct, setAcct] = useState('');
  const { run, busy } = useAction();
  useEffect(() => { if (data) setV(JSON.parse(JSON.stringify(data))); }, [data]);
  if (!v) return <Loading />;
  const edit = can('settings', 'manage');
  const save = async (keys: string[]) => {
    const body: any = {};
    for (const k of keys) body[k] = v[k];
    if (await run(() => patch('settings', body), 'Settings saved')) { reload(); reloadLookups(); }
  };
  const b = v.business || {};
  const sb = (k: string) => (e: any) => setV({ ...v, business: { ...b, [k]: e.target.value } });
  const accountsOpts: [string, string][] = (lookups?.accounts || []).filter((a: any) => ['expense', 'asset'].includes(a.type) && !a.is_money).map((a: any) => [a.code, `${a.code} · ${a.name}`]);
  return (
    <div>
      <PageHead title="Settings" />
      <Tabs tabs={[['business', 'Business & billing'], ['approvals', 'Approval rules'], ['categories', 'Expense categories'], ['alerts', 'Notifications'], ['security', 'Security'], ['integration', 'Website integration'], ...(me.user.is_super_admin ? [['import', 'Import data'] as [string, string], ['reset', 'Reset data'] as [string, string]] : [])]} on={tab} set={setTab} />
      {tab === 'import' && <><PackImport /><Importer /></>}
      {tab === 'reset' && <ResetData />}
      {tab === 'business' && (
        <div className="card card-pad">
          <div className="form three">
            <Field label="Brand name"><input value={b.name || ''} onChange={sb('name')} disabled={!edit} /></Field>
            <Field label="Legal / trade name"><input value={b.legal_name || ''} onChange={sb('legal_name')} disabled={!edit} /></Field>
            <Field label="GSTIN"><input value={b.gstin || ''} onChange={sb('gstin')} disabled={!edit} /></Field>
            <Field label="Website"><input value={b.website || ''} onChange={sb('website')} disabled={!edit} /></Field>
            <Field label="Instagram"><input value={b.instagram || ''} onChange={sb('instagram')} disabled={!edit} /></Field>
            <Field label="Email"><input value={b.email || ''} onChange={sb('email')} disabled={!edit} /></Field>
            <Field label="Phone"><input value={b.phone || ''} onChange={sb('phone')} disabled={!edit} /></Field>
            <Field label="State (for GST place of supply)"><input value={b.state || ''} onChange={sb('state')} disabled={!edit} /></Field>
            <Field label="State code"><input value={b.state_code || ''} onChange={sb('state_code')} disabled={!edit} /></Field>
            <Field label="Registered address" full>{edit ? <AddressInput value={b.address || ''} onChange={(x) => setV({ ...v, business: { ...b, address: x } })} /> : <input value={b.address || ''} disabled />}</Field>
            <Field label="Invoice terms" full><textarea value={b.invoice_terms || ''} onChange={sb('invoice_terms') as any} disabled={!edit} /></Field>
            <Field label="Bank details on invoices" full><textarea value={b.bank_details || ''} onChange={sb('bank_details') as any} disabled={!edit} /></Field>
          </div>
          {edit && <div className="row mt"><button className="btn primary" disabled={busy} onClick={() => save(['business'])}>Save</button><span className="small muted">Shown on invoices, POs and vouchers. Numbering runs per financial year (April–March).</span></div>}
        </div>
      )}
      {tab === 'approvals' && (
        <div className="card">
          <table className="t"><thead><tr><th>Request type</th><th>Needs approval when amount ≥</th><th>Approver role</th><th>Active</th></tr></thead><tbody>
            {v.approval_rules.map((r: any, i: number) => (
              <tr key={r.type}>
                <td><b>{r.label}</b><div className="small muted">{r.type}</div></td>
                <td><input className="input" style={{ width: 140 }} type="number" value={r.threshold} disabled={!edit} onChange={(e) => setV({ ...v, approval_rules: v.approval_rules.map((x: any, j: number) => (j === i ? { ...x, threshold: e.target.value } : x)) })} /><div className="small muted">{Number(r.threshold) <= 0 ? 'Always' : `Below ₹${r.threshold} auto-approved`}</div></td>
                <td><select className="input" value={r.approver_role} disabled={!edit} onChange={(e) => setV({ ...v, approval_rules: v.approval_rules.map((x: any, j: number) => (j === i ? { ...x, approver_role: e.target.value } : x)) })}>{(lookups?.roles || []).filter((x: any) => x.portal === 'staff').map((x: any) => <option key={x.key} value={x.key}>{x.name}</option>)}</select></td>
                <td><input type="checkbox" checked={r.active} disabled={!edit} onChange={(e) => setV({ ...v, approval_rules: v.approval_rules.map((x: any, j: number) => (j === i ? { ...x, active: e.target.checked } : x)) })} /></td>
              </tr>
            ))}
          </tbody></table>
          {edit && <div style={{ padding: 14 }}><button className="btn primary" disabled={busy} onClick={() => save(['approval_rules'])}>Save rules</button> <span className="small muted">Nobody can approve their own request except the Super Admin. Records have no financial effect until approved.</span></div>}
        </div>
      )}
      {tab === 'categories' && (
        <div className="card card-pad">
          <p className="muted" style={{ marginTop: 0 }}>Every expense category maps to an account in the books. New categories must be mapped before use.</p>
          {v.expense_categories.map((c: any, i: number) => (
            <div key={i} className="row" style={{ marginBottom: 6 }}>
              <input className="input" style={{ flex: 1 }} value={c.name} disabled={!edit} onChange={(e) => setV({ ...v, expense_categories: v.expense_categories.map((x: any, j: number) => (j === i ? { ...x, name: e.target.value } : x)) })} />
              <select className="input" style={{ flex: 1 }} value={c.account} disabled={!edit} onChange={(e) => setV({ ...v, expense_categories: v.expense_categories.map((x: any, j: number) => (j === i ? { ...x, account: e.target.value } : x)) })}>{accountsOpts.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>
              <select className="input" style={{ width: 160 }} value={c.cls} disabled={!edit} onChange={(e) => setV({ ...v, expense_categories: v.expense_categories.map((x: any, j: number) => (j === i ? { ...x, cls: e.target.value } : x)) })}><option value="operating">Operating</option><option value="asset">Asset</option></select>
              {edit && <button className="btn sm ghost" onClick={() => setV({ ...v, expense_categories: v.expense_categories.filter((_: any, j: number) => j !== i) })}>✕</button>}
            </div>
          ))}
          {edit && <div className="row mt"><button className="btn sm" onClick={() => setV({ ...v, expense_categories: [...v.expense_categories, { name: '', account: '6130', cls: 'operating' }] })}>+ Category</button><button className="btn primary" disabled={busy} onClick={() => save(['expense_categories'])}>Save categories</button></div>}
        </div>
      )}
      {tab === 'alerts' && (
        <div className="card card-pad">
          <div className="form three">
            <Field label="EMI alert — days before due"><input type="number" value={v.notifications.emi_days_before} disabled={!edit} onChange={(e) => setV({ ...v, notifications: { ...v.notifications, emi_days_before: e.target.value } })} /></Field>
            <Field label="Payment due alert — days before"><input type="number" value={v.notifications.payment_due_days_before} disabled={!edit} onChange={(e) => setV({ ...v, notifications: { ...v.notifications, payment_due_days_before: e.target.value } })} /></Field>
            <Field label="Near-expiry window (days)"><input type="number" value={v.notifications.near_expiry_days} disabled={!edit} onChange={(e) => setV({ ...v, notifications: { ...v.notifications, near_expiry_days: e.target.value } })} /></Field>
            <Field label="Low-stock alerts"><YesNo value={v.notifications.low_stock !== false} onChange={(x) => edit && setV({ ...v, notifications: { ...v.notifications, low_stock: x } })} /></Field>
          </div>
          {edit && <button className="btn primary mt" disabled={busy} onClick={() => save(['notifications'])}>Save</button>}
        </div>
      )}
      {tab === 'security' && (
        <div className="card card-pad">
          <div className="form three">
            <Field label="Session length (hours)"><input type="number" value={v.security.session_hours} disabled={!edit} onChange={(e) => setV({ ...v, security: { ...v.security, session_hours: e.target.value } })} /></Field>
            <Field label="Lock after failed attempts"><input type="number" value={v.security.max_failed_attempts} disabled={!edit} onChange={(e) => setV({ ...v, security: { ...v.security, max_failed_attempts: e.target.value } })} /></Field>
            <Field label="Lock duration (minutes)"><input type="number" value={v.security.lock_minutes} disabled={!edit} onChange={(e) => setV({ ...v, security: { ...v.security, lock_minutes: e.target.value } })} /></Field>
          </div>
          {edit && <button className="btn primary mt" disabled={busy} onClick={() => save(['security'])}>Save</button>}
          <div className="info-box mt small">Passwords use bcrypt hashing · 2FA secrets are encrypted (AES-256-GCM) · sessions are HTTP-only cookies · cross-site requests are blocked · every login, failure and new-location sign-in is logged.</div>
        </div>
      )}
      {tab === 'integration' && (
        <div className="stack">
          <div className="card card-pad">
            <div className="row between"><h3 style={{ margin: 0 }}>luerist.in → ERP order sync</h3><Badge s={v.integration?.last_status === 'Connected' ? 'active' : v.integration?.last_status === 'Sync Failed' ? 'failed' : 'inactive'}>{v.integration?.last_status || 'Disconnected'}</Badge></div>
            <p className="small muted">Last successful sync: {fdt(v.integration?.last_sync_at)}</p>
            <KV items={[['Endpoint', <code key="e">POST {typeof window !== 'undefined' ? window.location.origin : ''}/api/integrations/website/orders</code>], ['Auth header', <code key="h">x-api-key: &lt;your key&gt;</code>], ['Body', <code key="b" style={{ whiteSpace: 'pre-wrap', fontSize: 11 }}>{'{ "order_id": "WEB-1001", "date": "2026-12-15", "customer": { "name", "phone", "email", "address", "state" }, "items": [{ "sku": "LG-MAUVE-5", "qty": 2, "price": 450, "discount": 0 }], "shipping": 0, "payment_status": "paid", "payment_method": "Razorpay", "payment_reference": "pay_xxx" }'}</code>], ['Duplicates', 'The same order_id is never imported twice']]} />
            {edit && (
              <div className="row mt">
                <div style={{ width: 280 }}><AccountPicker value={acct} onChange={setAcct} subtypes={['gateway', 'bank']} /></div>
                <button className="btn primary" disabled={busy} onClick={async () => { const r: any = await run(() => post('settings/integration-key', { payment_account_id: acct || undefined })); if (r) { setKey(r.api_key); reload(); } }}>Generate new API key</button>
                <span className="small muted">Paid website orders are received into the chosen account. Generating a new key disables the old one.</span>
              </div>
            )}
          </div>
          <div className="card">
            <div className="card-head"><h3>Sync log</h3></div>
            <Table search={false} rows={v.integration_log} cols={[{ k: 'created_at', label: 'Time', render: (r) => fdt(r.created_at) }, { k: 'event', label: 'Event' }, { k: 'status', label: 'Status', render: (r) => <Badge s={r.status === 'ok' ? 'completed' : r.status === 'duplicate' ? 'pending' : 'failed'}>{r.status}</Badge> }, { k: 'message', label: 'Message' },
              { k: 'x', label: '', render: (r) => r.status === 'failed' && edit ? <button className="btn sm" onClick={async () => (await run(() => post(`settings/integration-retry/${r.id}`), 'Retried')) && reload()}>Retry</button> : null }]} empty={<div className="empty">No sync activity yet</div>} />
          </div>
        </div>
      )}
      {key && <Modal title="Website API key" onClose={() => setKey(null)} foot={<button className="btn primary" onClick={() => setKey(null)}>Done</button>}><Secret label="Add this to the website’s server settings. It is shown only once." value={key} /></Modal>}
    </div>
  );
}

export function Audit() {
  const [mod, setMod] = useState('');
  const [action, setAction] = useState('');
  const { data } = useApi<any[]>(`audit?module=${mod}&action=${action}`, [mod, action]);
  const [open, setOpen] = useState<any>(null);
  return (
    <div>
      <PageHead title="Audit Log" sub="Append-only record of every important action — including the Super Admin’s. It cannot be edited or deleted." />
      <div className="card">
        <Table rows={data} bulk={{ name: 'audit-log', noDelete: true }} exportSet="audit" onRow={setOpen} tools={<><input placeholder="Module" value={mod} onChange={(e) => setMod(e.target.value)} /><input placeholder="Action" value={action} onChange={(e) => setAction(e.target.value)} /></>}
          cols={[{ k: 'created_at', label: 'Time', render: (r) => fdt(r.created_at) }, { k: 'user_name', label: 'User' }, { k: 'action', label: 'Action', render: (r) => <b>{title(r.action)}</b> }, { k: 'module', label: 'Module', render: (r) => title(r.module) }, { k: 'record_id', label: 'Record', render: (r) => <span className="mono">{r.record_id}</span> }, { k: 'reason', label: 'Reason' }, { k: 'ip', label: 'IP', render: (r) => <span className="small muted">{r.ip}</span> }]} />
      </div>
      {open && (
        <Drawer title={title(open.action)} sub={`${open.user_name} · ${fdt(open.created_at)}`} onClose={() => setOpen(null)} wide>
          <KV items={[['Module', title(open.module)], ['Record', `${open.record_type || ''} ${open.record_id || ''}`], ['Reason', open.reason], ['IP', open.ip], ['Device', open.user_agent]]} />
          <div className="grid g2 mt">
            <div className="card card-pad"><h3>Previous value</h3><pre className="mono" style={{ whiteSpace: 'pre-wrap', fontSize: 11 }}>{open.old_value ? JSON.stringify(open.old_value, null, 2) : '—'}</pre></div>
            <div className="card card-pad"><h3>New value</h3><pre className="mono" style={{ whiteSpace: 'pre-wrap', fontSize: 11 }}>{open.new_value ? JSON.stringify(open.new_value, null, 2) : '—'}</pre></div>
          </div>
        </Drawer>
      )}
    </div>
  );
}

export function Profile() {
  const { me } = useApp();
  const { run, busy } = useAction();
  const [pw, setPw] = useState<any>({});
  const [tfa, setTfa] = useState<any>(null);
  const [code, setCode] = useState('');
  const [enabled, setEnabled] = useState(me.user.totp_enabled);
  const { data: hist } = useApi<any[]>('auth/login-history');
  const ask = useAsk();
  return (
    <div>
      <PageHead title="Profile & Security" sub={`${me.user.full_name} · @${me.user.username}`} />
      <div className="grid g2">
        <div className="card card-pad">
          <h3>Change password</h3>
          <div className="form" style={{ gridTemplateColumns: '1fr' }}>
            <Field label="Current password"><input type="password" value={pw.current_password || ''} onChange={(e) => setPw({ ...pw, current_password: e.target.value })} autoComplete="current-password" /></Field>
            <Field label="New password" hint="At least 8 characters with letters and numbers"><input type="password" value={pw.new_password || ''} onChange={(e) => setPw({ ...pw, new_password: e.target.value })} autoComplete="new-password" /></Field>
            <Field label="Confirm"><input type="password" value={pw.confirm || ''} onChange={(e) => setPw({ ...pw, confirm: e.target.value })} autoComplete="new-password" /></Field>
            <button className="btn primary" disabled={busy || !pw.new_password || pw.new_password !== pw.confirm} onClick={async () => { if (await run(() => post('auth/change-password', pw), 'Password changed — other sessions signed out')) setPw({}); }}>Update password</button>
          </div>
        </div>
        <div className="card card-pad">
          <h3>Two-factor authentication</h3>
          {enabled ? (
            <><div className="ok-box">2FA is on. You’ll be asked for a code from your authenticator app at every sign-in.</div>
              <button className="btn danger mt" onClick={async () => { const password = await ask({ title: 'Turn off 2FA', label: 'Enter your password to confirm', required: true, danger: true }); if (password && (await run(() => post('auth/2fa/disable', { password }), '2FA turned off'))) setEnabled(false); }}>Turn off 2FA</button></>
          ) : tfa ? (
            <div className="stack">
              <p className="small">Scan with Google Authenticator, Microsoft Authenticator or Authy, then enter the 6-digit code.</p>
              <img src={tfa.qr} alt="2FA QR code" style={{ width: 200, height: 200, borderRadius: 12, border: '1px solid var(--line)' }} />
              <div className="small muted mono">Key: {tfa.secret}</div>
              <Field label="Code"><input value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))} maxLength={6} /></Field>
              <button className="btn primary" disabled={busy || code.length !== 6} onClick={async () => { if (await run(() => post('auth/2fa/enable', { code }), '2FA enabled')) { setEnabled(true); setTfa(null); } }}>Verify & turn on</button>
            </div>
          ) : (
            <><p className="muted">Protect your account with a second step at sign-in. Strongly recommended for the Super Admin and finance roles.</p>
              <button className="btn primary" onClick={async () => { const r = await run(() => post('auth/2fa/setup')); if (r) setTfa(r); }}>Set up 2FA</button></>
          )}
        </div>
      </div>
      <div className="card mt">
        <div className="card-head"><h3>My recent sign-ins</h3></div>
        <Table search={false} rows={hist} pageSize={10} cols={[{ k: 'created_at', label: 'Time', render: (r) => fdt(r.created_at) }, { k: 'success', label: 'Result', render: (r) => <Badge s={r.success ? 'completed' : 'failed'}>{r.success ? 'Success' : 'Failed'}</Badge> }, { k: 'reason', label: 'Detail' }, { k: 'ip', label: 'IP' }, { k: 'suspicious', label: '', render: (r) => r.suspicious ? <Badge s="high">New location</Badge> : null }]} />
      </div>
    </div>
  );
}


// ───────────────────────── Excel import (old LUÉRIST web app) ─────────────────────────
function PackImport() {
  const { reloadLookups, toast, nav } = useApp();
  const { data: st, reload } = useApi<any>('import/pack');
  const { run, busy } = useAction();
  const [pack, setPack] = useState<any>(null);
  const [pv, setPv] = useState<any>(null);
  const [done, setDone] = useState<any>(null);
  const [agree, setAgree] = useState(false);
  const [fresh, setFresh] = useState<any>({ on: false, password: '', keep_staff_logins: false });
  if (!st) return <Loading />;
  const info = pack ? { title: pack.title, note: pack.note, id: pack.id } : st.pack;
  const body: any = { ...(pack ? { pack } : {}), ...(fresh.on ? { fresh_start: { password: fresh.password, keep_staff_logins: fresh.keep_staff_logins } } : {}) };
  const ex = st.existing || {};
  const hasData = Number(ex.contacts) + Number(ex.orders) + Number(ex.payments) + Number(ex.funding) > 0;
  const R = (done || pv)?.result;
  const upload = async (f: File | null) => {
    if (!f) return;
    try { const j = JSON.parse(await f.text()); if (!j.id || !j.title) throw new Error('Not a data pack'); setPack(j); setPv(null); setDone(null); } catch (e: any) { toast(`Could not read the file: ${e.message}`, true); }
  };
  return (
    <div className="card card-pad" style={{ marginBottom: 16 }}>
      <h3>Prepared data</h3>
      {st.error && !pack && <div className="warn-box">{st.error}. You can still choose the data pack file below.</div>}
      {!info ? (
        <p className="small muted">No prepared data is waiting. If you have a LUÉRIST data pack (.json), choose it here: <input type="file" accept=".json,application/json" onChange={(e) => upload(e.target.files?.[0] || null)} /></p>
      ) : (
        <>
          <div className="row between"><div><b>{info.title}</b>{info.note && <div className="small muted">{info.note}</div>}</div>{st.pack?.counts && !pack && <div className="small muted">{Object.entries(st.pack.counts).filter(([, n]) => Number(n) > 0).map(([k, n]) => `${n} ${title(k)}`).join(' · ')}</div>}</div>
          {st.already_imported && !pack && <div className="warn-box mt">This data was already imported on {fdate(String(st.already_imported.at).slice(0, 10))} by {st.already_imported.by}.</div>}
          {hasData && !done && (
            <div className="warn-box mt">
              Your ERP already has {ex.contacts} contact(s), {ex.orders} order(s), {ex.payments} payment(s) and {ex.funding} funding record(s). Importing adds to them — contacts with the same phone / name and products with the same SKU are reused.
              <label className="row mt" style={{ gap: 6 }}><input type="checkbox" checked={fresh.on} onChange={(e) => { setFresh({ ...fresh, on: e.target.checked }); setPv(null); }} /> <b>Start fresh:</b> delete all existing business data first, then import (all in one step — if anything fails, nothing changes)</label>
              {fresh.on && (
                <div className="row mt" style={{ gap: 8 }}>
                  <input className="input" type="password" placeholder="Your password" value={fresh.password} onChange={(e) => setFresh({ ...fresh, password: e.target.value })} style={{ width: 220 }} />
                  <label className="row small" style={{ gap: 6 }}><input type="checkbox" checked={fresh.keep_staff_logins} onChange={(e) => setFresh({ ...fresh, keep_staff_logins: e.target.checked })} /> Keep staff logins</label>
                </div>
              )}
            </div>
          )}
          {!hasData && st.already_imported && !pack && <label className="row mt small" style={{ gap: 6 }}><input type="checkbox" checked={fresh.on} onChange={(e) => setFresh({ ...fresh, on: e.target.checked })} /> Import again from scratch</label>}
          {!done && (
            <div className="row mt">
              <button className="btn" disabled={busy} onClick={async () => { setAgree(false); const r = await run(() => post('import/pack/preview', body)); if (r) setPv(r); }}>{pv ? 'Preview again' : 'Preview'}</button>
              {pv && <label className="row" style={{ gap: 6 }}><input type="checkbox" checked={agree} onChange={(e) => setAgree(e.target.checked)} /> I checked the preview</label>}
              {pv && <button className="btn primary" disabled={busy || !agree || (st.already_imported && !pack && !fresh.on) || (fresh.on && !fresh.password)} onClick={async () => { const r = await run(() => post('import/pack/run', body), 'Data imported'); if (r) { setDone(r); setPv(null); reloadLookups(); reload(); } }}>Import now</button>}
            </div>
          )}
          {done && <div className="info-box mt"><b>Imported.</b> {done.log.length} steps done. <a href="/purchase-orders" onClick={(e) => { e.preventDefault(); nav('/purchase-orders'); }}>Open orders</a> · <a href="/inventory" onClick={(e) => { e.preventDefault(); nav('/inventory'); }}>Inventory</a> · <a href="/contacts" onClick={(e) => { e.preventDefault(); nav('/contacts'); }}>Contacts</a></div>}
          {R && (
            <div className="stack mt">
              {pv && <div className="small muted">Preview only — nothing is saved until you press Import now.</div>}
              <div className="grid g3">
                {R.money.map((m: any) => <Stat key={m.name} label={m.name} value={inr(m.balance)} />)}
                {R.owed.map((o: any) => <Stat key={o.name + o.account} label={`Owed to ${o.name}`} value={inr(o.amount)} sub={o.account} />)}
                <Stat label="GST input credit" value={inr(R.gst_input)} sub="Paid on bills — claimable" />
              </div>
              {(done || pv).wiped && <div className="info-box small">Start fresh: {Object.entries((done || pv).wiped).filter(([, n]) => Number(n) > 0).map(([k, n]) => `${n} ${title(k)}`).join(' · ') || 'nothing'} {done ? 'deleted' : 'will be deleted'} first.</div>}
              {R.transport?.length > 0 && (
                <div className="card"><div className="card-head"><h3>Transport & expenses</h3></div>
                  <Table search={false} rows={R.transport} cols={[{ k: 'expense_date', label: 'Date', render: (r) => fdate(r.expense_date) }, { k: 'title', label: 'What', render: (r) => <div><b>{r.title}</b><div className="small muted">{r.code} · {r.vendor || ''}</div></div> }, { k: 'total', label: 'Amount', money: true, sum: true }, { k: 'to_stock', label: 'Cost goes to', render: (r) => (r.to_stock ? `Stock cost of ${r.order_code}` : r.order_code ? `Linked to ${r.order_code}` : 'Expense') }]} />
                </div>
              )}
              <div className="card"><div className="card-head"><h3>Orders</h3></div>
                <Table search={false} rows={R.orders} cols={[{ k: 'code', label: 'Order' }, { k: 'party', label: 'With' }, { k: 'status', label: 'Status', render: (r) => <Badge s={r.status} /> }, { k: 'total', label: 'Total', money: true, sum: true }, { k: 'paid', label: 'Paid', money: true, sum: true }, { k: 'pending', label: 'Pending', money: true, sum: true }]} />
              </div>
              <div className="card"><div className="card-head"><h3>Stock after import</h3><span className="small muted">Value {inr(R.stock_value)} {R.balanced ? '· books balanced ✓' : '· books NOT balanced'}</span></div>
                <Table search={false} rows={R.stock} cols={[{ k: 'location', label: 'Where' }, { k: 'name', label: 'Item', render: (r) => `${r.name}${r.shade ? ' – ' + r.shade : ''}` }, { k: 'qty', label: 'Qty', num: true, sum: true }, { k: 'unit_cost', label: 'Cost / unit', money: true }, { k: 'value', label: 'Value', money: true, sum: true }]} />
              </div>
              <details><summary className="small">All {(done || pv).log.length} steps</summary><ol className="small">{(done || pv).log.map((l: string, i: number) => <li key={i}>{l}</li>)}</ol></details>
            </div>
          )}
        </>
      )}
    </div>
  );
}

function Importer() {
  const { reloadLookups, toast, nav, lookups } = useApp();
  const { data: defaults } = useApi<any>('import/defaults');
  const [file, setFile] = useState<File | null>(null);
  const [ans, setAns] = useState<any>(null);
  const [pv, setPv] = useState<any>(null);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<any>(null);
  const [agree, setAgree] = useState(false);
  useEffect(() => { if (defaults && !ans) setAns(defaults); }, [defaults]); // eslint-disable-line
  if (!ans) return <Loading />;
  const send = async (path: string, extra: Record<string, string> = {}) => {
    const fd = new FormData();
    fd.append('file', file!);
    fd.append('answers', JSON.stringify(ans));
    for (const [k, x] of Object.entries(extra)) fd.append(k, x);
    const res = await fetch(`/api/${path}`, { method: 'POST', body: fd, credentials: 'same-origin' });
    const j = await res.json().catch(() => ({ ok: false, error: `Server error (${res.status})` }));
    if (!res.ok || !j.ok) throw new Error(j.error || 'Failed');
    return j.data;
  };
  const preview = async () => {
    setBusy(true); setPv(null); setAgree(false);
    try { setPv(await send('import/preview')); } catch (e: any) { toast(e.message, true); } finally { setBusy(false); }
  };
  const runIt = async () => {
    setBusy(true);
    try { const r = await send('import/run'); setDone(r); reloadLookups(); toast('Import complete'); } catch (e: any) { toast(e.message, true); } finally { setBusy(false); }
  };
  const a = (k: string) => (e: any) => setAns({ ...ans, [k]: e?.target ? (e.target.type === 'number' ? (e.target.value === '' ? null : Number(e.target.value)) : e.target.value) : e });
  const listEdit = (k: string, cols: { k: string; label: string; type?: string }[]) => (
    <div>
      {(ans[k] || []).map((row: any, i: number) => (
        <div key={i} className="row" style={{ marginBottom: 6, flexWrap: 'wrap' }}>
          {cols.map((c) => <input key={c.k} style={{ width: c.type === 'number' ? 110 : c.k === 'title' || c.k === 'note' ? 260 : 140 }} type={c.type || 'text'} placeholder={c.label} value={row[c.k] ?? ''}
            onChange={(e) => setAns({ ...ans, [k]: ans[k].map((x: any, j: number) => (j === i ? { ...x, [c.k]: c.type === 'number' ? Number(e.target.value) : e.target.value } : x)) })} />)}
          <button className="link small" onClick={() => setAns({ ...ans, [k]: ans[k].filter((_: any, j: number) => j !== i) })}>remove</button>
        </div>
      ))}
      <button className="btn sm" onClick={() => setAns({ ...ans, [k]: [...(ans[k] || []), {}] })}>+ Add</button>
    </div>
  );
  if (done) return (
    <div className="card card-pad">
      <h3>✓ Import finished</h3>
      <p className="muted">Everything was saved in one go. Check the numbers below, then correct anything from the normal screens.</p>
      <div className="row mt"><button className="btn primary" onClick={() => nav('/')}>Open dashboard</button><button className="btn" onClick={() => nav('/purchase-orders')}>Orders</button><button className="btn" onClick={() => nav('/funding')}>Loan</button><button className="btn" onClick={() => nav('/accounts')}>Accounts</button></div>
      <details className="mt"><summary>What was created ({done.log.length})</summary><ul className="small">{done.log.map((l: string, i: number) => <li key={i}>{l}</li>)}</ul></details>
    </div>
  );
  return (
    <div className="stack">
      <div className="card card-pad">
        <h3>1 · Choose the Excel export</h3>
        <p className="small muted">Upload the full export from the old LUÉRIST web app (e.g. LUERIST_full_2026-12-14.xlsx). Nothing is saved until you press “Import now”, and the import runs all-or-nothing.</p>
        <div className="row mt">
          <label className="btn" style={{ cursor: 'pointer' }}>{file ? 'Change file' : 'Choose .xlsx'}<input type="file" hidden accept=".xlsx" onChange={(e) => { setFile(e.target.files?.[0] || null); setPv(null); }} /></label>
          {file && <span className="small">{file.name} · {(file.size / 1024).toFixed(0)} KB</span>}
        </div>
      </div>
      {file && (
        <div className="card card-pad">
          <h3>2 · Things the old app didn’t know</h3>
          <p className="small muted">Pre-filled with your answers. Change anything before previewing.</p>
          <div className="form three mt">
            <Field label="Delete manufacturers I entered by hand (and their orders) first?" full><YesNo value={!!ans.delete_manufacturers} onChange={a('delete_manufacturers')} /></Field>
            <Field label="Loan interest rate % (overrides Excel)"><input type="number" step="0.01" value={ans.interest_rate ?? ''} onChange={a('interest_rate')} /></Field>
            <Field label="Money kept back by the lender was"><Select value={ans.loan_deduction_reason} onChange={a('loan_deduction_reason')} allowEmpty={false} options={[['previous_loan', 'Used to close an earlier business loan'], ['charges', 'Processing / other charges']]} /></Field>
            <Field label="Note for that amount"><input value={ans.loan_deduction_note || ''} onChange={a('loan_deduction_note')} /></Field>
            <Field label="Loan taken by"><input value={ans.loan_taken_by || ''} onChange={a('loan_taken_by')} /></Field>
            <Field label="EMIs paid personally by (name as in Contacts)"><input value={ans.emi_paid_by || ''} onChange={a('emi_paid_by')} /></Field>
            <Field label="EMI due dates already paid (comma separated)"><input value={(ans.emi_dates_paid || []).join(', ')} onChange={(e) => setAns({ ...ans, emi_dates_paid: e.target.value.split(',').map((x) => x.trim()).filter(Boolean) })} placeholder="2026-10-04, 2026-11-04" /></Field>
            <Field label="Has the business already repaid those EMIs to that person?"><YesNo value={!!ans.emi_reimbursed} onChange={a('emi_reimbursed')} /></Field>
            <Field label="Team members' payments were repaid from the bank the same day?"><YesNo value={!!ans.personal_payers_reimbursed} onChange={a('personal_payers_reimbursed')} /></Field>
            <Field label="Transaction that bought the opening stock"><input value={ans.opening_stock_txn || ''} onChange={a('opening_stock_txn')} placeholder="TXN-000xx" /></Field>
            <Field label="Opening stock kept at"><Select value={ans.opening_stock_location} onChange={a('opening_stock_location')} allowEmpty={false} options={(lookups?.locations || []).map((l: any) => [l.name, l.name])} /></Field>
            <Field label="Packaging bought goes to"><Select value={ans.packaging_location} onChange={a('packaging_location')} allowEmpty={false} options={(lookups?.locations || []).map((l: any) => [l.name, l.name])} /></Field>
            <Field label="Manufacturing orders status"><Select value={ans.manufacturing_status} onChange={a('manufacturing_status')} allowEmpty={false} options={['accepted', 'manufacturing_started', 'in_production', 'production_completed'].map((x) => [x, title(x)])} /></Field>
            <Field label="Default GST % for products"><input type="number" value={ans.product_gst_rate ?? 18} onChange={a('product_gst_rate')} /></Field>
            <Field label="Skip these transactions (IDs, comma separated)" full><input value={(ans.skip_txns || []).join(', ')} onChange={(e) => setAns({ ...ans, skip_txns: e.target.value.split(',').map((x) => x.trim()).filter(Boolean) })} /></Field>
            <Field label="Trading results (account name, date, profit, charges, note)" full>{listEdit('trading_results', [{ k: 'account', label: 'Account (as named in Excel)' }, { k: 'date', label: 'Date', type: 'date' }, { k: 'realized_pl', label: 'Profit', type: 'number' }, { k: 'charges', label: 'Charges', type: 'number' }, { k: 'note', label: 'Note' }])}</Field>
            <Field label="Expenses paid from a trading account" full>{listEdit('account_expenses', [{ k: 'account', label: 'Account' }, { k: 'date', label: 'Date', type: 'date' }, { k: 'category', label: 'Category' }, { k: 'amount', label: 'Amount', type: 'number' }, { k: 'title', label: 'Title' }, { k: 'note', label: 'Note' }])}</Field>
          </div>
          <div className="row mt"><button className="btn primary" disabled={busy} onClick={preview}>{busy ? 'Reading…' : 'Preview import'}</button></div>
        </div>
      )}
      {pv && (
        <div className="card card-pad">
          <h3>3 · Check and import</h3>
          {pv.already_imported && <div className="warn-box">This exact file was already imported on {fdate(pv.already_imported.at)}. Importing again would double every entry — it will be refused.</div>}
          <div className="grid g4 mt">
            <Stat label="Into bank (loan)" value={inr(pv.totals.bank_in)} />
            <Stat label="Out of bank" value={inr(pv.totals.bank_out)} />
            <Stat hero label="Bank balance after import" value={inr(pv.totals.bank_net)} sub="If nothing else is entered" />
            <Stat label="EMIs owed back to the payer" value={inr(pv.totals.emi_owed)} />
          </div>
          <h4 className="mt2">What will be created</h4>
          <ul>{pv.steps.map((x: string, i: number) => <li key={i}>{x}</li>)}</ul>
          <h4 className="mt2">How the data is read</h4>
          <ul className="small">{pv.assumptions.map((x: string, i: number) => <li key={i}>{x}</li>)}</ul>
          {pv.warnings.length > 0 && <><h4 className="mt2">Please check</h4><div className="warn-box small"><ul style={{ margin: 0 }}>{pv.warnings.map((x: string, i: number) => <li key={i}>{x}</li>)}</ul></div></>}
          {pv.skipped.length > 0 && <><h4 className="mt2">Not imported</h4><ul className="small muted">{pv.skipped.map((x: any, i: number) => <li key={i}>{x.id} · {x.what} — {x.reason}</li>)}</ul></>}
          <h4 className="mt2">Manufacturing orders</h4>
          <Table search={false} rows={pv.detail.orders} cols={[{ k: 'key', label: 'Old ID' }, { k: 'title', label: 'Order' }, { k: 'date', label: 'Date', render: (r) => fdate(r.date) },
            { k: 'lines', label: 'Shades', render: (r) => r.lines.map((l: any) => `${l.shade || l.name} × ${l.qty}`).join(', ') }, { k: 'total', label: 'Total', money: true, sum: true }, { k: 'paid', label: 'Paid', money: true, sum: true }]} />
          <label className="check mt2"><input type="checkbox" checked={agree} onChange={(e) => setAgree(e.target.checked)} /> I checked the preview. {ans.delete_manufacturers && pv.existing.manufacturers.length ? `Delete ${pv.existing.manufacturers.length} manufacturer(s) I entered and import the rest.` : 'Import the data.'}</label>
          <div className="row mt"><button className="btn primary" disabled={busy || !agree || !!pv.already_imported} onClick={runIt}>{busy ? 'Importing…' : 'Import now'}</button></div>
        </div>
      )}
    </div>
  );
}


// ───────────────────────── Reset all data (Super Admin) ─────────────────────────
function ResetData() {
  const { toast, reloadLookups, nav } = useApp();
  const [v, setV] = useState<any>({ confirm: '', password: '', keep_staff_logins: false });
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<any>(null);
  if (done) return (
    <div className="card card-pad">
      <h3>✓ All business data deleted</h3>
      <p className="muted">The ERP is empty again — numbering starts from 0001. Your login, roles and settings are kept.</p>
      <div className="small">Removed: {Object.entries(done.deleted || {}).filter(([, n]) => Number(n) > 0).map(([k, n]) => `${n} ${k.replace(/_/g, ' ')}`).join(' · ') || 'nothing (it was already empty)'}</div>
      <div className="row mt"><button className="btn primary" onClick={() => { reloadLookups(); nav('/'); window.location.reload(); }}>Start fresh</button></div>
    </div>
  );
  return (
    <div className="card card-pad" style={{ maxWidth: 760 }}>
      <h3>Delete all data and start fresh</h3>
      <div className="warn-box mt">
        This permanently deletes <b>every</b> business record: contacts, manufacturers, orders, payments, expenses, loans & funding, transfers, trading, products, stock, sales, employees, events, documents, uploads and the ledger. Numbering restarts from 0001.
        <div className="mt"><b>Kept:</b> Super Admin login(s), roles & permissions, business settings, expense categories, approval rules and the audit log. It cannot be undone.</div>
      </div>
      <div className="form mt" style={{ gridTemplateColumns: '1fr 1fr' }}>
        <Field label="Also keep other staff logins?" hint="Manufacturer, supplier and wallet-holder logins are always removed with their contacts">
          <YesNo value={!!v.keep_staff_logins} onChange={(x) => setV({ ...v, keep_staff_logins: x })} />
        </Field>
        <div />
        <Field label={<>Type <b>DELETE ALL DATA</b></>} req><input value={v.confirm} onChange={(e) => setV({ ...v, confirm: e.target.value })} placeholder="DELETE ALL DATA" /></Field>
        <Field label="Your password" req><input type="password" value={v.password} onChange={(e) => setV({ ...v, password: e.target.value })} autoComplete="current-password" /></Field>
      </div>
      <div className="row mt">
        <button className="btn danger" disabled={busy || v.confirm.trim().toUpperCase() !== 'DELETE ALL DATA' || !v.password} onClick={async () => {
          setBusy(true);
          try { setDone(await post('settings/reset-data', v)); toast('All data deleted'); } catch (e: any) { toast(e.message, true); } finally { setBusy(false); }
        }}>{busy ? 'Deleting…' : 'Delete everything'}</button>
      </div>
    </div>
  );
}
