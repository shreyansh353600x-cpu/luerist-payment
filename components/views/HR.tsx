'use client';
import React, { useState } from 'react';
import {
  useApi, useApp, useAction, useAsk, post, patch, PageHead, Table, Badge, Drawer, KV, inr, inr0, fdate, fdt, title, Field, Select, YesNo, AccountPicker, FileField, Files,
  Loading, Stat, today, r2, qty, DocLinks, Tabs, Modal, ErrorBox, AddressFields, SuperActions, useSuperDelete,
} from '../ui';
import { ExpenseForm } from './Expenses';
import { RecordDetail, SubmitWork } from './Records';

const DEPTS = ['Founders', 'Operations', 'Marketing', 'Sales', 'Finance', 'Design', 'Technology', 'HR', 'Other'];
const TYPES: [string, string][] = [['full_time', 'Full-time'], ['part_time', 'Part-time'], ['intern', 'Intern'], ['contract', 'Contract'], ['freelancer', 'Freelancer']];
const ATT: Record<string, { c: string; s: string }> = {
  present: { c: '#2e7d4f', s: 'P' }, absent: { c: '#b3261e', s: 'A' }, half_day: { c: '#c7801a', s: '½' }, leave: { c: '#3b6fb6', s: 'L' }, unpaid_leave: { c: '#7d4c9e', s: 'U' },
  holiday: { c: '#8a8a8a', s: 'H' }, week_off: { c: '#bbb', s: '–' }, unmarked: { c: '#e2d6da', s: '·' }, future: { c: '#f2ecee', s: '' },
};

// ───────────── employees ─────────────

export function EmployeeForm({ init, onClose, onDone }: { init: any; onClose: () => void; onDone: (r: any) => void }) {
  const { can, lookups } = useApp();
  const { run, busy } = useAction();
  const [v, setV] = useState<any>({ employment_type: 'full_time', salary_type: 'monthly', salary_frequency: 'monthly', status: 'active', joining_date: today(), ...init });
  const [cred, setCred] = useState<any>(null);
  const s = (k: string) => (e: any) => setV({ ...v, [k]: e?.target ? e.target.value : e });
  const { data: emps } = useApi<any[]>('hr/employees');
  const save = async () => {
    const body: any = { ...v };
    for (const k of ['attendance', 'leaves', 'payslips', 'tasks', 'reimbursements', 'files', 'leave_balances', 'manager_name', 'username', 'login_status']) delete body[k];
    const r: any = await run(() => (v.id ? patch(`hr/employees/${v.id}`, body) : post('hr/employees', body)), v.id ? 'Saved' : 'Employee added');
    if (!r) return;
    if (r.login) setCred({ ...r.login, after: r });
    else onDone(r);
  };
  if (cred) return (
    <Modal title="Share these login details" onClose={() => onDone(cred.after)} foot={<button className="btn primary" onClick={() => onDone(cred.after)}>Done</button>}>
      <p>Username: <b>{cred.username}</b></p>
      <div className="secret">{cred.temporary_password}</div>
      <p className="small muted">Temporary password — shown only once. They change it at first sign-in and then see “My work”.</p>
    </Modal>
  );
  return (
    <Drawer wide title={v.id ? `Edit ${v.full_name}` : 'Add employee'} onClose={onClose} foot={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={busy} onClick={save}>{v.id ? 'Save' : 'Add employee'}</button></>}>
      <div className="fieldset"><div className="legend">Personal</div>
        <div className="form three">
          <Field label="Full name" req><input value={v.full_name || ''} onChange={s('full_name')} /></Field>
          <Field label="Phone"><input value={v.phone || ''} onChange={s('phone')} /></Field>
          <Field label="Email"><input type="email" value={v.email || ''} onChange={s('email')} /></Field>
          <AddressFields value={v} onChange={(a) => setV({ ...v, ...a })} />
          <Field label="Photo"><FileField value={v.photo_file_id} onChange={(x) => setV({ ...v, photo_file_id: x })} module="employees" /></Field>
        </div>
      </div>
      <div className="fieldset"><div className="legend">Job</div>
        <div className="form three">
          <Field label="Department"><input list="lu-depts" value={v.department || ''} onChange={s('department')} /><datalist id="lu-depts">{DEPTS.map((d) => <option key={d} value={d} />)}</datalist></Field>
          <Field label="Designation"><input value={v.designation || ''} onChange={s('designation')} /></Field>
          <Field label="Reporting manager"><Select value={v.reporting_manager_id} onChange={s('reporting_manager_id')} options={(emps || []).filter((e) => e.id !== v.id).map((e) => [e.id, e.full_name])} /></Field>
          <Field label="Joining date"><input type="date" value={v.joining_date || ''} onChange={s('joining_date')} /></Field>
          <Field label="Employment type"><Select value={v.employment_type} onChange={s('employment_type')} options={TYPES} allowEmpty={false} /></Field>
          <Field label="Work location"><input value={v.work_location || ''} onChange={s('work_location')} placeholder="Office / remote / college" /></Field>
          <Field label="Status"><Select value={v.status} onChange={s('status')} allowEmpty={false} options={[['active', 'Active'], ['on_notice', 'On notice'], ['inactive', 'Inactive'], ['exited', 'Exited']]} /></Field>
          {['exited', 'inactive'].includes(v.status) && <Field label="Exit date"><input type="date" value={v.exit_date || ''} onChange={s('exit_date')} /></Field>}
        </div>
      </div>
      {(can('payroll', 'edit') || can('employees', 'manage')) && (
        <div className="fieldset"><div className="legend">Salary (visible only to payroll / HR managers)</div>
          <div className="form three">
            <Field label="Salary type"><Select value={v.salary_type} onChange={s('salary_type')} allowEmpty={false} options={[['monthly', 'Fixed monthly'], ['stipend', 'Stipend'], ['unpaid', 'Unpaid']]} /></Field>
            <Field label="Fixed salary / month"><input type="number" value={v.fixed_salary ?? ''} onChange={s('fixed_salary')} /></Field>
            <Field label="Bank / UPI for salary"><input value={v.bank_details || ''} onChange={s('bank_details')} /></Field>
          </div>
        </div>
      )}
      <div className="fieldset"><div className="legend">Documents & notes</div>
        <div className="form">
          <Field label="Documents (ID, offer letter, agreement…)" full>
            <div className="row">{(v.documents || []).map((d: number) => <span key={d} className="chip"><a href={`/api/files/${d}`} target="_blank" rel="noreferrer">📎 #{d}</a> <button className="link small" onClick={() => setV({ ...v, documents: v.documents.filter((x: number) => x !== d) })}>✕</button></span>)}
              <FileField value={null} label="+ Upload" module="employees" onChange={(id) => id && setV({ ...v, documents: [...(v.documents || []), Number(id)] })} /></div>
          </Field>
          <Field label="Notes" full><textarea value={v.notes || ''} onChange={s('notes')} /></Field>
        </div>
      </div>
      {!v.user_id && can('users', 'create') && (
        <div className="fieldset"><div className="legend">Login for “My work”</div>
          <div className="form three">
            <Field label="Create a login?"><YesNo value={!!v.create_login} onChange={(x) => setV({ ...v, create_login: x, username: v.username || String(v.full_name || '').toLowerCase().split(' ')[0] })} /></Field>
            {v.create_login && <Field label="Username"><input value={v.username || ''} onChange={s('username')} /></Field>}
            {v.create_login && <Field label="Role"><Select value={v.role_key || 'employee'} onChange={s('role_key')} allowEmpty={false} options={(lookups?.roles || []).filter((r: any) => r.portal === 'staff' && r.key !== 'super_admin').map((r: any) => [r.key, r.name])} /></Field>}
          </div>
        </div>
      )}
    </Drawer>
  );
}

export function Employees() {
  const { can, nav, query } = useApp();
  const [creating, setCreating] = useState(false);
  const [status, setStatus] = useState('active');
  const { data } = useApi<any[]>(`hr/employees${status ? `?status=${status}` : ''}`, [status]);
  const open = query.get('open');
  const rows = data || [];
  return (
    <div>
      <PageHead title="Employees" sub="Team profiles, logins, attendance, leave and salary">
        {can('employees', 'create') && <button className="btn primary" onClick={() => setCreating(true)}>+ Employee</button>}
      </PageHead>
      <div className="grid g4" style={{ marginBottom: 16 }}>
        <Stat label="Active employees" value={rows.filter((r) => r.status === 'active').length} />
        <Stat label="Present today" value={rows.filter((r) => r.today_status === 'present' || r.today_in).length} />
        <Stat label="On leave today" value={rows.filter((r) => ['leave', 'unpaid_leave'].includes(r.today_status)).length} />
        {can('payroll', 'view') && <Stat label="Monthly salary bill" value={inr0(rows.filter((r) => r.status === 'active').reduce((s, r) => s + Number(r.fixed_salary || 0), 0))} />}
      </div>
      <div className="card">
        <Table rows={data} bulk={{ kind: 'employees', name: 'employees' }} onRow={(r) => nav(`/hr/employees?open=${r.id}`)} tools={<Select value={status} onChange={setStatus} options={[['active', 'Active'], ['on_notice', 'On notice'], ['inactive', 'Inactive'], ['exited', 'Exited']]} placeholder="All" />}
          cols={[
            { k: 'full_name', label: 'Employee', render: (r) => <div><b>{r.full_name}</b><div className="small muted">{r.code} · {r.designation || '—'}</div></div>, text: (r) => `${r.full_name} ${r.code}` },
            { k: 'department', label: 'Department' }, { k: 'employment_type', label: 'Type', render: (r) => title(r.employment_type) },
            { k: 'joining_date', label: 'Joined', render: (r) => fdate(r.joining_date) },
            { k: 'today', label: 'Today', render: (r) => r.today_in ? <span>In {fdt(r.today_in).split(', ')[1]}{r.today_out ? ` · out ${fdt(r.today_out).split(', ')[1]}` : ''}</span> : <Badge s={r.today_status || ''}>{r.today_status ? title(r.today_status) : '—'}</Badge> },
            ...(can('payroll', 'view') ? [{ k: 'fixed_salary', label: 'Salary', money: true }] : []),
            { k: 'username', label: 'Login', render: (r) => r.username ? `@${r.username}` : <span className="muted">—</span> },
            { k: 'status', label: 'Status', render: (r) => <Badge s={r.status} /> },
          ]} />
      </div>
      {creating && <EmployeeForm init={{}} onClose={() => setCreating(false)} onDone={(r) => { setCreating(false); nav(`/hr/employees?open=${r.id}`); }} />}
      {open && <EmployeeDetail id={Number(open)} onClose={() => nav('/hr/employees')} />}
    </div>
  );
}

function EmployeeDetail({ id, onClose }: { id: number; onClose: () => void }) {
  const { can } = useApp();
  const del = useSuperDelete();
  const { data: e, reload, error } = useApi<any>(`hr/employees/${id}`, [id]);
  const { run, busy } = useAction();
  const [edit, setEdit] = useState(false);
  const [adv, setAdv] = useState<any>(null);
  if (error) return <Drawer title="Error" onClose={onClose}><ErrorBox error={error} /></Drawer>;
  if (!e) return <Drawer title="Loading…" onClose={onClose}><Loading /></Drawer>;
  return (
    <Drawer wide title={e.full_name} sub={<>{e.code} · {e.designation || '—'} · {e.department || '—'} · <Badge s={e.status} /></>} onClose={onClose}
      foot={<><SuperActions onDelete={async () => { if (await del(`hr/employees/${id}`, e.full_name, 'Their login is switched off. If salary was ever paid, the profile is hidden (payroll history stays); otherwise it is removed with attendance and leave.')) onClose(); }} />{can('payroll', 'approve') && <button className="btn" onClick={() => setAdv({ amount: '', date: today() })}>Give salary advance</button>}<div className="spacer" />{can('employees', 'edit') && <button className="btn primary" onClick={() => setEdit(true)}>Edit</button>}</>}>
      <div className="grid g4">
        {e.leave_balances.filter((l: any) => l.paid).map((l: any) => <Stat key={l.key} label={l.name} value={`${l.balance} left`} sub={`${l.used} used of ${l.quota}${l.pending ? ` · ${l.pending} pending` : ''}`} />)}
        {can('payroll', 'view') && <Stat label="Salary advance outstanding" value={inr0(e.advance_outstanding)} />}
        {e.reimbursement_due !== 0 && <Stat label="Reimbursement due to them" value={inr0(e.reimbursement_due)} />}
      </div>
      <div className="card card-pad mt">
        <KV items={[['Phone', e.phone], ['Email', e.email], ['Address', [e.address, e.city, e.state, e.pincode].filter(Boolean).join(', ')], ['Joined', fdate(e.joining_date)], ['Type', title(e.employment_type)],
          ['Reporting to', e.manager_name], ['Work location', e.work_location], ['Login', e.username ? `@${e.username} (${e.login_status})` : 'No login'], ...(e.fixed_salary != null ? [['Fixed salary', inr(e.fixed_salary)] as [string, any], ['Salary to', e.bank_details] as [string, any]] : []), ['Notes', e.notes]]} />
        <Files files={e.files} />
      </div>
      <div className="card mt"><div className="card-head"><h3>Attendance this month</h3></div>
        <Table search={false} rows={e.attendance} cols={[{ k: 'day', label: 'Day', render: (a) => fdate(a.day) }, { k: 'status', label: 'Status', render: (a) => <Badge s={a.status} /> }, { k: 'check_in', label: 'In', render: (a) => (a.check_in ? fdt(a.check_in) : '—') }, { k: 'check_out', label: 'Out', render: (a) => (a.check_out ? fdt(a.check_out) : '—') }, { k: 'late', label: 'Late', render: (a) => (a.late ? 'Late' : '') }, { k: 'note', label: 'Note' }]} empty={<div className="empty">No attendance marked this month</div>} />
      </div>
      <div className="card mt"><div className="card-head"><h3>Tasks</h3></div>
        <Table search={false} rows={e.tasks} cols={[{ k: 'title', label: 'Task' }, { k: 'priority', label: 'Priority', render: (t) => <Badge s={t.priority} /> }, { k: 'due_date', label: 'Deadline', render: (t) => fdate(t.due_date) }, { k: 'status', label: 'Status', render: (t) => <Badge s={t.status} /> }]} empty={<div className="empty">No tasks</div>} />
      </div>
      <div className="card mt"><div className="card-head"><h3>Leave requests</h3></div>
        <Table search={false} rows={e.leaves} cols={[{ k: 'code', label: 'ID' }, { k: 'leave_type', label: 'Type', render: (l) => title(l.leave_type) }, { k: 'start_date', label: 'From', render: (l) => fdate(l.start_date) }, { k: 'end_date', label: 'To', render: (l) => fdate(l.end_date) }, { k: 'days', label: 'Days', num: true }, { k: 'status', label: 'Status', render: (l) => <Badge s={l.status} /> }]} empty={<div className="empty">No leave requests</div>} />
      </div>
      {e.payslips?.length > 0 && <div className="card mt"><div className="card-head"><h3>Payslips</h3></div>
        <Table search={false} rows={e.payslips} cols={[{ k: 'period', label: 'Month' }, { k: 'gross', label: 'Gross', money: true }, { k: 'net', label: 'Net', money: true }, { k: 'status', label: 'Status', render: (p) => <Badge s={p.status} /> }, { k: 'pdf', label: '', render: (p) => <DocLinks type="payslip" id={p.id} label="Payslip" /> }]} />
      </div>}
      {e.reimbursements?.length > 0 && <div className="card mt"><div className="card-head"><h3>Expense claims</h3></div>
        <Table search={false} rows={e.reimbursements} cols={[{ k: 'code', label: 'ID' }, { k: 'title', label: 'Title' }, { k: 'expense_date', label: 'Date', render: (x) => fdate(x.expense_date) }, { k: 'total', label: 'Amount', money: true, sum: true }, { k: 'status', label: 'Status', render: (x) => <Badge s={x.status} /> }]} />
      </div>}
      {edit && <EmployeeForm init={e} onClose={() => setEdit(false)} onDone={() => { setEdit(false); reload(); }} />}
      {adv && (
        <Modal title={`Salary advance · ${e.full_name}`} onClose={() => setAdv(null)} foot={<><button className="btn" onClick={() => setAdv(null)}>Cancel</button><button className="btn primary" disabled={busy} onClick={async () => { if (await run(() => post(`hr/employees/${id}/advance`, adv), 'Advance paid — recover it from the next payslip')) { setAdv(null); reload(); } }}>Pay advance</button></>}>
          <div className="form" style={{ gridTemplateColumns: '1fr 1fr' }}>
            <Field label="Amount" req><input type="number" value={adv.amount} onChange={(x) => setAdv({ ...adv, amount: x.target.value })} /></Field>
            <Field label="Date"><input type="date" value={adv.date} onChange={(x) => setAdv({ ...adv, date: x.target.value })} /></Field>
            <Field label="Paid from" req full><AccountPicker value={adv.account_id} onChange={(x) => setAdv({ ...adv, account_id: x })} /></Field>
            <Field label="Note" full><input value={adv.note || ''} onChange={(x) => setAdv({ ...adv, note: x.target.value })} /></Field>
          </div>
        </Modal>
      )}
    </Drawer>
  );
}

// ───────────── attendance ─────────────

export function Attendance() {
  const { can } = useApp();
  const [month, setMonth] = useState(today().slice(0, 7));
  const { data, reload } = useApi<any>(`hr/attendance?month=${month}`, [month]);
  const { run, busy } = useAction();
  const [mark, setMark] = useState<any>(null);
  if (!data) return <Loading />;
  const days = Array.from({ length: data.days }, (_, i) => `${month}-${String(i + 1).padStart(2, '0')}`);
  return (
    <div>
      <PageHead title="Attendance" sub="Employees check in from “My work”. HR can mark or correct any day.">
        <input type="month" className="input" style={{ width: 170 }} value={month} onChange={(e) => setMonth(e.target.value)} />
        {can('attendance', 'edit') && <button className="btn primary" onClick={() => setMark({ day: today(), status: 'present', employee_ids: [] })}>Mark attendance</button>}
      </PageHead>
      <div className="row small" style={{ marginBottom: 10, flexWrap: 'wrap' }}>{Object.entries(ATT).filter(([k]) => k !== 'future').map(([k, x]) => <span key={k} className="chip"><b style={{ color: x.c }}>{x.s || '·'}</b> {title(k)}</span>)}</div>
      <div className="card" style={{ overflow: 'auto' }}>
        <table className="t" style={{ fontSize: 12 }}>
          <thead><tr><th style={{ position: 'sticky', left: 0, background: 'var(--card)' }}>Employee</th>{days.map((d) => <th key={d} style={{ textAlign: 'center', padding: '6px 2px' }}>{Number(d.slice(8))}</th>)}<th>P</th><th>A</th><th>½</th><th>L</th><th>Late</th></tr></thead>
          <tbody>
            {data.employees.map((e: any) => (
              <tr key={e.id}>
                <td style={{ position: 'sticky', left: 0, background: 'var(--card)', whiteSpace: 'nowrap' }}><b>{e.full_name}</b><div className="muted">{e.department}</div></td>
                {days.map((d) => {
                  const c = e.cells[d];
                  const st = ATT[c.status] || ATT.unmarked;
                  return (
                    <td key={d} title={`${fdate(d)}: ${title(c.status)}${c.late ? ' (late)' : ''}${c.note ? ' — ' + c.note : ''}${c.correction ? ' · correction requested: ' + c.correction.note : ''}`}
                      onClick={() => can('attendance', 'edit') && c.status !== 'future' && setMark({ day: d, employee_ids: [e.id], status: c.status === 'unmarked' ? 'present' : c.status, note: c.correction?.note || '' })}
                      style={{ textAlign: 'center', padding: '6px 2px', cursor: can('attendance', 'edit') ? 'pointer' : 'default', color: st.c, fontWeight: 700, outline: c.correction ? '2px solid #c7801a' : undefined }}>
                      {st.s}{c.late ? <sup style={{ color: '#c7801a' }}>•</sup> : null}
                    </td>
                  );
                })}
                <td>{e.summary.present}</td><td>{e.summary.absent}</td><td>{e.summary.half_day}</td><td>{e.summary.leave + e.summary.unpaid_leave}</td><td>{e.summary.late}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {!data.employees.length && <div className="empty">Add employees first</div>}
      </div>
      {mark && (
        <Modal title="Mark attendance" onClose={() => setMark(null)} foot={<><button className="btn" onClick={() => setMark(null)}>Cancel</button><button className="btn primary" disabled={busy || !mark.employee_ids.length} onClick={async () => { if (await run(() => post('hr/attendance', mark), 'Attendance saved')) { setMark(null); reload(); } }}>Save</button></>}>
          <div className="form" style={{ gridTemplateColumns: '1fr 1fr' }}>
            <Field label="Date"><input type="date" value={mark.day} onChange={(e) => setMark({ ...mark, day: e.target.value })} /></Field>
            <Field label="Status"><Select value={mark.status} onChange={(x) => setMark({ ...mark, status: x })} allowEmpty={false} options={['present', 'absent', 'half_day', 'leave', 'unpaid_leave', 'holiday', 'week_off'].map((x) => [x, title(x)])} /></Field>
            <Field label="Check-in time"><input type="time" value={mark.check_in || ''} onChange={(e) => setMark({ ...mark, check_in: e.target.value })} /></Field>
            <Field label="Check-out time"><input type="time" value={mark.check_out || ''} onChange={(e) => setMark({ ...mark, check_out: e.target.value })} /></Field>
            <Field label="Employees" full>
              <div className="row" style={{ flexWrap: 'wrap' }}>{data.employees.map((e: any) => (
                <label key={e.id} className="check chip" style={{ padding: '4px 10px' }}><input type="checkbox" checked={mark.employee_ids.includes(e.id)} onChange={(x) => setMark({ ...mark, employee_ids: x.target.checked ? [...mark.employee_ids, e.id] : mark.employee_ids.filter((y: number) => y !== e.id) })} />{e.full_name}</label>
              ))}</div>
            </Field>
            <Field label="Note / reason for correction" full><input value={mark.note || ''} onChange={(e) => setMark({ ...mark, note: e.target.value })} /></Field>
          </div>
        </Modal>
      )}
    </div>
  );
}

// ───────────── leaves & holidays ─────────────

export function Leaves() {
  const { can } = useApp();
  const del = useSuperDelete();
  const [tab, setTab] = useState('pending');
  const { data, reload } = useApi<any[]>(`hr/leaves${tab === 'all' ? '' : `?status=${tab}`}`, [tab]);
  const { data: hol, reload: reloadHol } = useApi<any[]>('hr/holidays');
  const { data: ann, reload: reloadAnn } = useApi<any[]>('hr/announcements');
  const { run, busy } = useAction();
  const ask = useAsk();
  const [h, setH] = useState<any>(null);
  const [a, setA] = useState<any>(null);
  const [apply, setApply] = useState<any>(null);
  const { data: emps } = useApi<any[]>(can('employees') ? 'hr/employees?status=active' : null);
  return (
    <div>
      <PageHead title="Leaves, Holidays & Announcements">
        {can('leaves', 'create') && <button className="btn" onClick={() => setApply({ leave_type: 'casual', start_date: today(), end_date: today() })}>+ Leave for an employee</button>}
      </PageHead>
      <Tabs tabs={[['pending', 'Pending'], ['approved', 'Approved'], ['rejected', 'Rejected'], ['all', 'All']]} on={tab} set={setTab} />
      <div className="card">
        <Table rows={data} cols={[
          { k: 'full_name', label: 'Employee', render: (l) => <div><b>{l.full_name}</b><div className="small muted">{l.code}</div></div> },
          { k: 'leave_type', label: 'Type', render: (l) => title(l.leave_type) }, { k: 'start_date', label: 'From', render: (l) => fdate(l.start_date) }, { k: 'end_date', label: 'To', render: (l) => fdate(l.end_date) },
          { k: 'days', label: 'Days', num: true }, { k: 'reason', label: 'Reason' }, { k: 'status', label: 'Status', render: (l) => <div><Badge s={l.status} />{l.decided_by_name && <div className="small muted">{l.decided_by_name}</div>}</div> },
          { k: 'act', label: '', render: (l) => l.status === 'pending' && can('leaves', 'approve') ? (
            <div className="row">
              <button className="btn sm primary" disabled={busy} onClick={async () => { if (await run(() => post(`hr/leaves/${l.id}/approve`, {}), 'Leave approved')) reload(); }}>Approve</button>
              <button className="btn sm" disabled={busy} onClick={async () => { const n = await ask({ title: 'Reject leave', label: 'Reason', required: true }); if (n && (await run(() => post(`hr/leaves/${l.id}/reject`, { note: n }), 'Rejected'))) reload(); }}>Reject</button>
            </div>) : <div className="row">{l.status === 'approved' && can('leaves', 'cancel') && <button className="btn sm ghost" onClick={async () => { if (await ask({ title: 'Cancel this approved leave?', danger: true })) { if (await run(() => post(`hr/leaves/${l.id}/cancel`, {}), 'Cancelled')) reload(); } }}>Cancel</button>}
              <SuperActions small onDelete={async () => { if (await del(`hr/leaves/${l.id}`, `leave ${l.code}`, 'The leave request and its attendance marks are removed.')) reload(); }} /></div> },
        ]} empty={<div className="empty">No leave requests</div>} />
      </div>
      <div className="grid g2 mt">
        <div className="card">
          <div className="card-head"><h3>Holidays</h3>{can('leaves', 'manage') && <button className="btn sm" onClick={() => setH({ day: today(), name: '', type: 'public' })}>+ Holiday</button>}</div>
          <Table search={false} rows={hol} cols={[{ k: 'day', label: 'Date', render: (x) => fdate(x.day) }, { k: 'name', label: 'Holiday' }, { k: 'type', label: 'Type', render: (x) => title(x.type) },
            { k: 'x', label: '', render: (x) => can('leaves', 'manage') ? <button className="link small" onClick={async () => { if (await run(() => post(`hr/holidays/${x.id}/delete`, {}), 'Removed')) reloadHol(); }}>remove</button> : null }]} empty={<div className="empty">No holidays added</div>} />
        </div>
        <div className="card">
          <div className="card-head"><h3>Announcements</h3>{can('employees', 'manage') && <button className="btn sm" onClick={() => setA({ title: '', body: '' })}>+ Announcement</button>}</div>
          <div style={{ padding: 14 }}>{(ann || []).map((x) => <div key={x.id} style={{ marginBottom: 10 }}><b>{x.title}</b> <span className="small muted">{fdt(x.created_at)} · {x.by_name}</span>{can('employees', 'manage') && <button className="link small" style={{ marginLeft: 6 }} onClick={async () => { if (await run(() => post(`hr/announcements/${x.id}/delete`, {}), 'Removed')) reloadAnn(); }}>remove</button>}<div className="small">{x.body}</div></div>)}{!ann?.length && <div className="muted small">Nothing posted</div>}</div>
        </div>
      </div>
      {h && <Modal title="Add holiday" onClose={() => setH(null)} foot={<><button className="btn" onClick={() => setH(null)}>Cancel</button><button className="btn primary" disabled={busy} onClick={async () => { if (await run(() => post('hr/holidays', h), 'Holiday added')) { setH(null); reloadHol(); } }}>Save</button></>}>
        <div className="form" style={{ gridTemplateColumns: '1fr 1fr' }}><Field label="Date"><input type="date" value={h.day} onChange={(e) => setH({ ...h, day: e.target.value })} /></Field><Field label="Type"><Select value={h.type} onChange={(x) => setH({ ...h, type: x })} allowEmpty={false} options={[['public', 'Public holiday'], ['company', 'Company holiday'], ['optional', 'Optional']]} /></Field><Field label="Name" full><input value={h.name} onChange={(e) => setH({ ...h, name: e.target.value })} placeholder="Holi" /></Field></div>
      </Modal>}
      {a && <Modal title="New announcement" onClose={() => setA(null)} foot={<><button className="btn" onClick={() => setA(null)}>Cancel</button><button className="btn primary" disabled={busy} onClick={async () => { if (await run(() => post('hr/announcements', a), 'Posted to all employees')) { setA(null); reloadAnn(); } }}>Post</button></>}>
        <div className="form" style={{ gridTemplateColumns: '1fr' }}><Field label="Title"><input value={a.title} onChange={(e) => setA({ ...a, title: e.target.value })} /></Field><Field label="Message"><textarea value={a.body} onChange={(e) => setA({ ...a, body: e.target.value })} /></Field></div>
      </Modal>}
      {apply && <LeaveForm init={apply} employees={emps || []} onClose={() => setApply(null)} onDone={() => { setApply(null); reload(); }} />}
    </div>
  );
}

function LeaveForm({ init, employees, onClose, onDone, self }: { init: any; employees?: any[]; onClose: () => void; onDone: () => void; self?: boolean }) {
  const { run, busy } = useAction();
  const [v, setV] = useState<any>(init);
  return (
    <Modal title="Apply for leave" onClose={onClose} foot={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={busy} onClick={async () => { if (await run(() => post(self ? 'me/leaves' : 'hr/leaves', v), 'Leave request sent')) onDone(); }}>Send request</button></>}>
      <div className="form" style={{ gridTemplateColumns: '1fr 1fr' }}>
        {!self && <Field label="Employee" full><Select value={v.employee_id} onChange={(x) => setV({ ...v, employee_id: x })} options={(employees || []).map((e) => [e.id, e.full_name])} /></Field>}
        <Field label="Leave type"><Select value={v.leave_type} onChange={(x) => setV({ ...v, leave_type: x })} allowEmpty={false} options={[['casual', 'Casual leave'], ['sick', 'Sick leave'], ['unpaid', 'Unpaid leave']]} /></Field>
        <Field label="Half day?"><YesNo value={!!v.half_day} onChange={(x) => setV({ ...v, half_day: x, end_date: x ? v.start_date : v.end_date })} /></Field>
        <Field label="From"><input type="date" value={v.start_date} onChange={(e) => setV({ ...v, start_date: e.target.value, end_date: v.end_date < e.target.value ? e.target.value : v.end_date })} /></Field>
        {!v.half_day && <Field label="To"><input type="date" value={v.end_date} onChange={(e) => setV({ ...v, end_date: e.target.value })} /></Field>}
        <Field label="Reason" req full><textarea value={v.reason || ''} onChange={(e) => setV({ ...v, reason: e.target.value })} /></Field>
        <Field label="Supporting document" full><FileField value={v.file_id} onChange={(x) => setV({ ...v, file_id: x })} module="leaves" /></Field>
      </div>
    </Modal>
  );
}

// ───────────── payroll ─────────────

export function Payroll() {
  const { can, query, nav } = useApp();
  const { data, reload } = useApi<any[]>('hr/payroll');
  const { run, busy } = useAction();
  const ask = useAsk();
  const open = query.get('open');
  return (
    <div>
      <PageHead title="Payroll" sub="Monthly salary from attendance — approved payroll posts to the books, then pay each payslip">
        {can('payroll', 'create') && <button className="btn primary" disabled={busy} onClick={async () => {
          const r = await ask({ title: 'Run payroll', fields: [{ k: 'period', label: 'Month (YYYY-MM)', type: 'month' }] });
          if (!r?.period) return;
          const res: any = await run(() => post('hr/payroll', { period: r.period }), 'Payroll prepared — review the payslips');
          if (res) nav(`/hr/payroll?open=${res.id}`);
        }}>+ Run payroll</button>}
      </PageHead>
      <div className="card">
        <Table rows={data} bulk={{ name: 'payroll', noDelete: true }} onRow={(r) => nav(`/hr/payroll?open=${r.id}`)} cols={[
          { k: 'period', label: 'Month' }, { k: 'code', label: 'ID', render: (r) => <span className="mono">{r.code}</span> }, { k: 'employees', label: 'Employees', num: true },
          { k: 'gross', label: 'Gross', money: true, sum: true }, { k: 'net', label: 'Net pay', money: true, sum: true }, { k: 'paid_count', label: 'Paid', render: (r) => `${r.paid_count}/${r.employees}` },
          { k: 'status', label: 'Status', render: (r) => <Badge s={r.status} /> },
        ]} empty={<div className="empty"><b>No payroll yet</b>Add employees with a fixed salary, then run payroll for a month.</div>} />
      </div>
      {open && <PayrollRun id={Number(open)} onClose={() => { nav('/hr/payroll'); reload(); }} />}
    </div>
  );
}

function PayrollRun({ id, onClose }: { id: number; onClose: () => void }) {
  const { can, me } = useApp();
  const { data: r, reload } = useApi<any>(`hr/payroll/${id}`, [id]);
  const { run, busy } = useAction();
  const ask = useAsk();
  const [slip, setSlip] = useState<any>(null);
  const [pay, setPay] = useState<any>(null);
  if (!r) return <Drawer title="Loading…" onClose={onClose}><Loading /></Drawer>;
  const draft = r.status === 'draft';
  return (
    <Drawer wide title={`Payroll ${r.period}`} sub={<>{r.code} · <Badge s={r.status} /> {r.txn_no && `· ${r.txn_no}`}</>} onClose={onClose}
      foot={<>
        {draft && can('payroll', 'cancel') && <button className="btn danger" onClick={async () => { if (await ask({ title: 'Delete this draft payroll?', danger: true })) { if (await run(() => post(`hr/payroll/${id}/delete`, {}), 'Deleted')) onClose(); } }}>Delete draft</button>}
        {r.status === 'approved' && can('payroll', 'cancel') && <button className="btn" onClick={async () => { const reason = await ask({ title: 'Reverse payroll', label: 'Reason', required: true, danger: true }); if (reason) { if (await run(() => post(`hr/payroll/${id}/reverse`, { reason }), 'Payroll reversed')) reload(); } }}>Reverse</button>}
        <div className="spacer" />
        {draft && can('payroll', 'submit') && <button className="btn" disabled={busy} onClick={async () => { if (await run(() => post(`hr/payroll/${id}/submit`, {}), 'Sent for approval')) reload(); }}>Submit for approval</button>}
        {draft && me.user.is_super_admin && <button className="btn primary" disabled={busy} onClick={async () => { if (await run(() => post(`hr/payroll/${id}/submit`, { approve_now: true }), 'Payroll approved and posted')) reload(); }}>Approve & post</button>}
      </>}>
      <div className="grid g3">
        <Stat hero label="Net pay" value={inr0(r.net)} />
        <Stat label="Gross" value={inr0(r.gross)} />
        <Stat label="Paid" value={`${r.payslips.filter((p: any) => p.status === 'paid').length} of ${r.payslips.length}`} />
      </div>
      {draft && <div className="info-box mt small">Loss-of-pay days come from absences, half days and unpaid leave. Click a row to add allowances, bonus, incentives, PF/ESI/TDS or advance recovery.</div>}
      <div className="card mt">
        <Table search={false} rows={r.payslips} onRow={(p) => draft && can('payroll', 'edit') && setSlip({ ...p })} cols={[
          { k: 'full_name', label: 'Employee', render: (p) => <div><b>{p.full_name}</b><div className="small muted">{p.employee_code} · {p.designation || ''}</div>{p.notes && <div className="small muted">{p.notes}</div>}</div> },
          { k: 'payable_days', label: 'Paid days', render: (p) => `${p.payable_days}/${p.working_days}` }, { k: 'fixed', label: 'Fixed', money: true }, { k: 'earned', label: 'Earned', money: true },
          { k: 'extra', label: '+ Extra', money: true, render: (p) => inr(Number(p.allowances) + Number(p.bonus) + Number(p.incentives)) },
          { k: 'ded', label: '− Deductions', money: true, render: (p) => inr(Number(p.deductions) + Number(p.statutory) + Number(p.advance_recovery)) },
          { k: 'net', label: 'Net', money: true, sum: true }, { k: 'status', label: 'Status', render: (p) => <Badge s={p.status} /> },
          { k: 'act', label: '', render: (p) => <div className="row">{r.status === 'approved' && <DocLinks type="payslip" id={p.id} label="Slip" />}{r.status === 'approved' && p.status !== 'paid' && can('payroll', 'approve') && <button className="btn sm primary" onClick={(e) => { e.stopPropagation(); setPay({ id: p.id, name: p.full_name, amount: r2(Number(p.net) - Number(p.paid)), date: today() }); }}>Pay</button>}</div> },
        ]} />
      </div>
      {slip && (
        <Modal title={`Payslip · ${slip.full_name}`} onClose={() => setSlip(null)} foot={<><button className="btn" onClick={() => setSlip(null)}>Cancel</button><button className="btn primary" disabled={busy} onClick={async () => { if (await run(() => patch(`hr/payslips/${slip.id}`, slip), 'Updated')) { setSlip(null); reload(); } }}>Save</button></>}>
          <div className="form" style={{ gridTemplateColumns: '1fr 1fr' }}>
            {[['lop_days', 'Loss-of-pay days'], ['allowances', 'Allowances'], ['bonus', 'Bonus'], ['incentives', 'Incentives'], ['statutory', 'PF / ESI / TDS'], ['advance_recovery', 'Advance recovery'], ['deductions', 'Other deductions']].map(([k, l]) => (
              <Field key={k} label={l}><input type="number" value={slip[k] ?? 0} onChange={(e) => setSlip({ ...slip, [k]: e.target.value })} /></Field>
            ))}
            <Field label="Notes" full><input value={slip.notes || ''} onChange={(e) => setSlip({ ...slip, notes: e.target.value })} /></Field>
          </div>
        </Modal>
      )}
      {pay && (
        <Modal title={`Pay salary · ${pay.name}`} onClose={() => setPay(null)} foot={<><button className="btn" onClick={() => setPay(null)}>Cancel</button><button className="btn primary" disabled={busy} onClick={async () => { if (await run(() => post(`hr/payslips/${pay.id}/pay`, pay), 'Salary paid')) { setPay(null); reload(); } }}>Pay</button></>}>
          <div className="form" style={{ gridTemplateColumns: '1fr 1fr' }}>
            <Field label="Amount"><input type="number" value={pay.amount} onChange={(e) => setPay({ ...pay, amount: e.target.value })} /></Field>
            <Field label="Date"><input type="date" value={pay.date} onChange={(e) => setPay({ ...pay, date: e.target.value })} /></Field>
            <Field label="Paid from" req full><AccountPicker value={pay.account_id} onChange={(x) => setPay({ ...pay, account_id: x })} /></Field>
            <Field label="Mode"><Select value={pay.mode} onChange={(x) => setPay({ ...pay, mode: x })} options={[['Bank transfer', 'Bank transfer'], ['UPI', 'UPI'], ['Cash', 'Cash']]} /></Field>
            <Field label="Reference"><input value={pay.reference || ''} onChange={(e) => setPay({ ...pay, reference: e.target.value })} /></Field>
          </div>
        </Modal>
      )}
    </Drawer>
  );
}

// ───────────── My work (employee self-service) ─────────────

export function MyWork() {
  const { query, nav, me } = useApp();
  const { data, reload, error } = useApi<any>('me');
  const { run, busy } = useAction();
  const ask = useAsk();
  const [tab, setTab] = useState(query.get('tab') || 'tasks');
  const [leave, setLeave] = useState<any>(null);
  const [claim, setClaim] = useState(false);
  const [task, setTask] = useState<any>(null);
  if (error) return <ErrorBox error={error} />;
  if (!data) return <Loading />;
  const e = data.employee;
  const t = data.today;
  const open = data.tasks.filter((x: any) => !['completed', 'cancelled'].includes(x.status));
  return (
    <div>
      <PageHead title={`Hi ${me.user.full_name.split(' ')[0]}`} sub={e ? `${e.designation || ''}${e.department ? ' · ' + e.department : ''}` : 'Your tasks and requests'}>
        {e && !t?.check_in && <button className="btn primary" disabled={busy} onClick={async () => { const r: any = await run(() => post('me/check-in'), 'Checked in'); if (r?.late) alert('Marked late today'); reload(); }}>Check in</button>}
        {e && t?.check_in && !t?.check_out && <button className="btn" disabled={busy} onClick={async () => { if (await run(() => post('me/check-out'), 'Checked out')) reload(); }}>Check out</button>}
      </PageHead>
      <div className="grid g4">
        <Stat hero label="Today" value={t?.check_in ? (t.check_out ? 'Done' : 'Checked in') : e ? 'Not checked in' : '—'} sub={t?.check_in ? `In ${fdt(t.check_in)}${t.check_out ? ' · out ' + fdt(t.check_out) : ''}${t.late ? ' · late' : ''}` : undefined} />
        <Stat label="Open tasks" value={open.length} sub={`${open.filter((x: any) => x.due_date && x.due_date < today()).length} overdue`} />
        {e?.leave_balances?.filter((l: any) => l.paid).map((l: any) => <Stat key={l.key} label={l.name} value={`${l.balance} left`} sub={l.pending ? `${l.pending} pending` : undefined} />)}
      </div>
      {data.announcements?.length > 0 && <div className="info-box mt">{data.announcements.slice(0, 3).map((a: any) => <div key={a.id}><b>📢 {a.title}</b> <span className="small">{a.body}</span></div>)}</div>}
      <div className="mt"><Tabs tabs={[['tasks', 'My tasks'], ...(e ? [['attendance', 'Attendance'], ['leaves', 'Leaves'], ['payslips', 'Payslips'], ['claims', 'Expense claims']] as [string, string][] : [])]} on={tab} set={(x) => { setTab(x); nav(`/my?tab=${x}`); }} /></div>
      {tab === 'tasks' && (
        <div className="card">
          <Table rows={data.tasks} onRow={(x) => setTask(x)} cols={[
            { k: 'title', label: 'Task', render: (x) => <div><b>{x.title}</b>{x.description && <div className="small muted">{String(x.description).slice(0, 120)}</div>}</div> },
            { k: 'priority', label: 'Priority', render: (x) => <Badge s={x.priority} /> }, { k: 'due_date', label: 'Deadline', render: (x) => <span className={x.due_date < today() && !['completed', 'cancelled'].includes(x.status) ? 'neg' : ''}>{fdate(x.due_date)}</span> },
            { k: 'status', label: 'Status', render: (x) => <Badge s={x.status} /> },
            { k: 'act', label: '', render: (x) => x.status === 'not_started' ? <button className="btn sm" onClick={async (ev) => { ev.stopPropagation(); if (await run(() => post(`records/tasks/${x.id}/status`, { status: 'in_progress' }), 'Started')) reload(); }}>Start</button> : ['in_progress', 'revision_required'].includes(x.status) ? <button className="btn sm primary" onClick={(ev) => { ev.stopPropagation(); setTask({ ...x, submit: true }); }}>Submit</button> : null },
          ]} empty={<div className="empty">No tasks assigned</div>} />
        </div>
      )}
      {tab === 'attendance' && e && (
        <div className="card">
          <div className="card-head"><h3>This month</h3><button className="btn sm" onClick={async () => {
            const r = await ask({ title: 'Request attendance correction', fields: [{ k: 'day', label: 'Date', type: 'date' }, { k: 'status', label: 'Should be', options: [['present', 'Present'], ['half_day', 'Half day']] }, { k: 'check_in', label: 'Check-in time', type: 'time' }, { k: 'check_out', label: 'Check-out time', type: 'time' }, { k: 'note', label: 'Explanation' }] });
            if (r?.day && (await run(() => post('me/attendance-correction', r), 'Correction sent to HR'))) reload();
          }}>Request correction</button></div>
          <Table search={false} rows={e.attendance} cols={[{ k: 'day', label: 'Day', render: (a) => fdate(a.day) }, { k: 'status', label: 'Status', render: (a) => <Badge s={a.status} /> }, { k: 'check_in', label: 'In', render: (a) => (a.check_in ? fdt(a.check_in) : '—') }, { k: 'check_out', label: 'Out', render: (a) => (a.check_out ? fdt(a.check_out) : '—') }, { k: 'late', label: '', render: (a) => (a.late ? 'Late' : '') }]} empty={<div className="empty">Nothing yet this month</div>} />
        </div>
      )}
      {tab === 'leaves' && e && (
        <div className="card">
          <div className="card-head"><h3>My leave requests</h3><button className="btn sm primary" onClick={() => setLeave({ leave_type: 'casual', start_date: today(), end_date: today() })}>Apply for leave</button></div>
          <Table search={false} rows={e.leaves} cols={[{ k: 'leave_type', label: 'Type', render: (l) => title(l.leave_type) }, { k: 'start_date', label: 'From', render: (l) => fdate(l.start_date) }, { k: 'end_date', label: 'To', render: (l) => fdate(l.end_date) }, { k: 'days', label: 'Days', num: true }, { k: 'status', label: 'Status', render: (l) => <Badge s={l.status} /> },
            { k: 'x', label: '', render: (l) => l.status === 'pending' ? <button className="link small" onClick={async () => { if (await run(() => post(`hr/leaves/${l.id}/cancel`, {}), 'Cancelled')) reload(); }}>cancel</button> : null }]} empty={<div className="empty">No leave taken</div>} />
        </div>
      )}
      {tab === 'payslips' && e && (
        <div className="card"><Table search={false} rows={(e.payslips || []).filter((p: any) => p.run_status === 'approved')} cols={[{ k: 'period', label: 'Month' }, { k: 'gross', label: 'Gross', money: true }, { k: 'net', label: 'Net', money: true }, { k: 'status', label: 'Status', render: (p) => <Badge s={p.status} /> }, { k: 'pdf', label: '', render: (p) => <DocLinks type="payslip" id={p.id} label="Download" /> }]} empty={<div className="empty">No payslips yet</div>} /></div>
      )}
      {tab === 'claims' && e && (
        <div className="card">
          <div className="card-head"><h3>Money I spent for the business</h3><button className="btn sm primary" onClick={() => setClaim(true)}>+ New claim</button></div>
          <Table search={false} rows={e.reimbursements} cols={[{ k: 'code', label: 'ID' }, { k: 'title', label: 'Title' }, { k: 'expense_date', label: 'Date', render: (x) => fdate(x.expense_date) }, { k: 'total', label: 'Amount', money: true, sum: true }, { k: 'status', label: 'Approval', render: (x) => <Badge s={x.status} /> }, { k: 'payment_status', label: 'Repaid', render: (x) => <Badge s={x.payment_status} /> }]} empty={<div className="empty">No claims</div>} />
          {e.reimbursement_due > 0 && <div className="info-box small" style={{ margin: 12 }}>LUÉRIST owes you {inr(e.reimbursement_due)}.</div>}
        </div>
      )}
      {leave && <LeaveForm self init={leave} onClose={() => setLeave(null)} onDone={() => { setLeave(null); reload(); }} />}
      {claim && <ClaimForm onClose={() => setClaim(false)} onDone={() => { setClaim(false); reload(); }} />}
      {task && (task.submit
        ? <Modal title={task.title} onClose={() => setTask(null)}><SubmitWork r={task} onClose={() => setTask(null)} onDone={() => { setTask(null); reload(); }} /></Modal>
        : <RecordDetail module="tasks" id={task.id} onClose={() => { setTask(null); reload(); }} />)}
    </div>
  );
}

function ClaimForm({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const { run, busy } = useAction();
  const [v, setV] = useState<any>({ category: 'Transport', expense_date: today() });
  return (
    <Modal title="Claim money you spent" onClose={onClose} foot={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={busy} onClick={async () => { if (await run(() => post('me/reimbursements', v), 'Claim sent for approval')) onDone(); }}>Send claim</button></>}>
      <div className="form" style={{ gridTemplateColumns: '1fr 1fr' }}>
        <Field label="Category"><Select value={v.category} onChange={(x) => setV({ ...v, category: x })} allowEmpty={false} options={['Transport', 'Food', 'Office Supplies', 'Events & Stalls', 'Packaging', 'Miscellaneous'].map((x) => [x, x])} /></Field>
        <Field label="Date"><input type="date" value={v.expense_date} onChange={(e) => setV({ ...v, expense_date: e.target.value })} /></Field>
        <Field label="What for?" req full><input value={v.title || ''} onChange={(e) => setV({ ...v, title: e.target.value })} placeholder="Auto to the manufacturer / team lunch at fest" /></Field>
        <Field label="Amount" req><input type="number" value={v.amount || ''} onChange={(e) => setV({ ...v, amount: e.target.value })} /></Field>
        <Field label="Bill / receipt"><FileField value={v.bill_file_id} onChange={(x) => setV({ ...v, bill_file_id: x })} module="expenses" /></Field>
        <Field label="Notes" full><textarea value={v.description || ''} onChange={(e) => setV({ ...v, description: e.target.value })} /></Field>
      </div>
    </Modal>
  );
}


