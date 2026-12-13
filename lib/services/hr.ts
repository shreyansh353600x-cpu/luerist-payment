// HR: employees, attendance, leaves, holidays, payroll, salary advances and the employee's own "My work" portal.
import { q, one, tx, bad, notFound, forbidden, Q } from '../db';
import { Ctx, audit, need, can, hashPassword, tempPassword } from '../auth';
import { nextCode, r2, money, needDate, today } from '../util';
import { post, reverse, acct, moneyAccount, ensureFunds, partyPayable } from '../ledger';
import { registerApproval, submitForApproval } from '../approvals';
import { notify, usersWithPerm } from '../notify';
import { getSetting } from '../setup';
import { createExpense } from './expenses';

const EMP_FIELDS = ['full_name', 'phone', 'email', 'address', 'city', 'state', 'pincode', 'department', 'designation', 'reporting_manager_id', 'joining_date', 'employment_type',
  'salary_type', 'fixed_salary', 'salary_frequency', 'work_location', 'status', 'bank_details', 'notes', 'exit_date', 'photo_file_id'];

async function hrSettings() {
  const s = (await getSetting<any>('hr').catch(() => null)) || {};
  return {
    leave_types: s.leave_types || [{ key: 'casual', name: 'Casual leave', quota: 12, paid: true }, { key: 'sick', name: 'Sick leave', quota: 6, paid: true }, { key: 'unpaid', name: 'Unpaid leave', quota: 0, paid: false }],
    office_start: s.office_start || '10:00', late_after_minutes: Number(s.late_after_minutes ?? 15), weekly_off: s.weekly_off || [0],
  };
}

export async function myEmployee(ctx: Ctx, c?: Q) {
  return one<any>(`select * from employees where user_id = $1`, [ctx.user.id], c);
}

// ───────────── employees ─────────────

export async function listEmployees(ctx: Ctx, f: any) {
  need(ctx, 'employees', 'view');
  const rows = await q<any>(
    `select e.*, m.full_name as manager_name, u.username, u.status as login_status,
       a.check_in as today_in, a.check_out as today_out, a.status as today_status
     from employees e left join employees m on m.id = e.reporting_manager_id left join users u on u.id = e.user_id
     left join attendance a on a.employee_id = e.id and a.day = $1
     where e.deleted_at is null and ($2::text is null or e.status = $2) order by e.status, e.full_name`,
    [today(), f.status || null],
  );
  if (!can(ctx, 'payroll', 'view')) for (const r of rows) { delete r.fixed_salary; delete r.bank_details; }
  return rows;
}

export async function getEmployee(ctx: Ctx, id: number) {
  const e = await one<any>(
    `select e.*, m.full_name as manager_name, u.username, u.status as login_status from employees e left join employees m on m.id = e.reporting_manager_id left join users u on u.id = e.user_id where e.id = $1`,
    [id],
  );
  if (!e) throw notFound('Employee');
  const self = e.user_id === ctx.user.id;
  if (!self) need(ctx, 'employees', 'view');
  const month = today().slice(0, 7);
  const [attendance, leaves, payslips, tasks, reimb] = await Promise.all([
    q<any>(`select * from attendance where employee_id = $1 and to_char(day,'YYYY-MM') = $2 order by day`, [id, month]),
    q<any>(`select * from leave_requests where employee_id = $1 order by id desc limit 50`, [id]),
    can(ctx, 'payroll', 'view') || self ? q<any>(`select ps.*, r.period, r.code as run_code, r.status as run_status from payslips ps join payroll_runs r on r.id = ps.run_id where ps.employee_id = $1 order by r.period desc`, [id]) : Promise.resolve([]),
    e.user_id ? q<any>(`select id, code, title, status, due_date, data->>'priority' as priority from records where module = 'tasks' and user_id = $1 and deleted_at is null order by due_date nulls last limit 100`, [e.user_id]) : Promise.resolve([]),
    e.party_id ? q<any>(`select id, code, title, category, expense_date, total, status, payment_status from expenses where paid_personally_by = $1 and deleted_at is null order by id desc limit 50`, [e.party_id]) : Promise.resolve([]),
  ]);
  const files = e.documents?.length ? await q<any>(`select id, name, mime, size, created_at from files where id = any($1)`, [e.documents]) : [];
  const balances = await leaveBalances(id);
  const advance = e.party_id ? -(await partyPayable('employee_advance', e.party_id)) : 0;
  const owed = e.party_id ? await partyPayable('reimb_payable', e.party_id) : 0;
  const salaryDue = e.party_id ? await partyPayable('salary_payable', e.party_id) : 0;
  if (!can(ctx, 'payroll', 'view') && !self) { delete e.fixed_salary; delete e.bank_details; }
  return { ...e, attendance, leaves, payslips, tasks, reimbursements: reimb, files, leave_balances: balances, advance_outstanding: advance, reimbursement_due: owed, salary_due: salaryDue };
}

export async function saveEmployee(ctx: Ctx, b: any, id?: number) {
  need(ctx, 'employees', id ? 'edit' : 'create');
  if (!id && (!b.full_name || String(b.full_name).trim().length < 2)) throw bad('Full name is required');
  if (b.fixed_salary !== undefined && b.fixed_salary !== '' && Number(b.fixed_salary) < 0) throw bad('Salary cannot be negative');
  if ((b.fixed_salary !== undefined || b.bank_details !== undefined) && !can(ctx, 'payroll', 'edit') && !can(ctx, 'employees', 'manage')) throw forbidden('Only payroll/HR managers can change salary details');
  return tx(async (c) => {
    const vals: any = {};
    for (const k of EMP_FIELDS) if (k in b) vals[k] = b[k] === '' ? null : b[k];
    if ('documents' in b) vals.documents = (b.documents || []).map(Number);
    if ('leave_quota' in b) vals.leave_quota = JSON.stringify(b.leave_quota || {});
    let row: any;
    if (id) {
      const old = await one<any>(`select * from employees where id = $1 for update`, [id], c);
      if (!old) throw notFound('Employee');
      const keys = Object.keys(vals);
      if (keys.length) row = await one<any>(`update employees set ${keys.map((k, i) => `${k} = $${i + 2}`).join(', ')}, updated_at = now() where id = $1 returning *`, [id, ...keys.map((k) => vals[k])], c);
      else row = old;
      if (row.party_id) {
        await c.query(`update parties set name = $2, phone = $3, email = $4, address = $5, city = $6, state = $7, pincode = $8, designation = $9, updated_at = now() where id = $1`,
          [row.party_id, row.full_name, row.phone, row.email, row.address, row.city, row.state, row.pincode, row.designation]);
      }
      if (row.user_id && vals.status && vals.status !== 'active') await c.query(`update users set status = 'inactive' where id = $1`, [row.user_id]);
      await audit(ctx, 'update', 'employees', 'employee', old.code, old, row, null, c);
    } else {
      let partyId = b.party_id ? Number(b.party_id) : null;
      if (partyId) {
        const p = await one<any>(`select * from parties where id = $1 and deleted_at is null`, [partyId], c);
        if (!p) throw bad('Linked contact not found');
        if (!p.categories.includes('employee')) await c.query(`update parties set categories = array_append(categories, 'employee') where id = $1`, [partyId]);
        const taken = await one<any>(`select code from employees where party_id = $1`, [partyId], c);
        if (taken) throw bad(`This contact is already employee ${taken.code}`);
      } else {
        const pc = await nextCode('EMP', c);
        const p = await one<any>(
          `insert into parties(code, name, categories, phone, email, address, city, state, pincode, designation, created_by) values ($1,$2,'{employee}',$3,$4,$5,$6,$7,$8,$9,$10) returning id`,
          [pc, b.full_name, b.phone || null, b.email || null, b.address || null, b.city || null, b.state || null, b.pincode || null, b.designation || null, ctx.user.id], c);
        partyId = p.id;
      }
      const code = await one<any>(`select code from parties where id = $1`, [partyId], c);
      const keys = Object.keys(vals);
      row = await one<any>(
        `insert into employees(code, party_id, created_by${keys.map((k) => ', ' + k).join('')}) values ($1,$2,$3${keys.map((_, i) => `, $${i + 4}`).join('')}) returning *`,
        [code.code, partyId, ctx.user.id, ...keys.map((k) => vals[k])], c);
      await audit(ctx, 'create', 'employees', 'employee', row.code, null, row, null, c);
    }
    if (b.create_login && !row.user_id) {
      need(ctx, 'users', 'create');
      const username = String(b.username || '').trim().toLowerCase();
      if (!/^[a-z0-9._-]{3,40}$/.test(username)) throw bad('Username: 3–40 letters, numbers, dot, dash or underscore');
      if (await one(`select 1 from users where username = $1`, [username], c)) throw bad('That username is taken');
      const pw = tempPassword();
      const u = await one<any>(
        `insert into users(username, email, full_name, phone, department, designation, password_hash, must_change_password, created_by, employee_code)
         values ($1,$2,$3,$4,$5,$6,$7,true,$8,$9) returning id`,
        [username, row.email || null, row.full_name, row.phone || null, row.department || null, row.designation || null, await hashPassword(pw), ctx.user.id, row.code], c);
      const roleKey = b.role_key || 'employee';
      const role = await one<any>(`select id from roles where key = $1`, [roleKey], c);
      if (role) await c.query(`insert into user_roles(user_id, role_id) values ($1,$2) on conflict do nothing`, [u.id, role.id]);
      await c.query(`update employees set user_id = $2 where id = $1`, [row.id, u.id]);
      await audit(ctx, 'create_login', 'employees', 'employee', row.code, null, { username, role: roleKey }, null, c);
      return { ...row, user_id: u.id, login: { username, temporary_password: pw } };
    }
    return row;
  });
}

// ───────────── attendance ─────────────

function istNow() {
  const d = new Date(Date.now() + 5.5 * 3600 * 1000);
  return { minutes: d.getUTCHours() * 60 + d.getUTCMinutes() };
}

export async function checkIn(ctx: Ctx) {
  const e = await myEmployee(ctx);
  if (!e) throw bad('Your login is not linked to an employee profile. Ask HR.');
  const s = await hrSettings();
  const [h, m] = s.office_start.split(':').map(Number);
  const late = istNow().minutes > h * 60 + m + s.late_after_minutes;
  const day = today();
  const ex = await one<any>(`select * from attendance where employee_id = $1 and day = $2`, [e.id, day]);
  if (ex?.check_in) throw bad('You have already checked in today');
  await q(
    `insert into attendance(employee_id, day, check_in, status, late, source, updated_by) values ($1,$2,now(),'present',$3,'self',$4)
     on conflict (employee_id, day) do update set check_in = now(), status = 'present', late = $3, updated_by = $4, updated_at = now()`,
    [e.id, day, late, ctx.user.id],
  );
  return { ok: true, late };
}

export async function checkOut(ctx: Ctx) {
  const e = await myEmployee(ctx);
  if (!e) throw bad('Your login is not linked to an employee profile');
  const a = await one<any>(`select * from attendance where employee_id = $1 and day = $2`, [e.id, today()]);
  if (!a?.check_in) throw bad('Check in first');
  if (a.check_out) throw bad('Already checked out');
  const r = await one<any>(
    `update attendance set check_out = now(), minutes = round(extract(epoch from (now() - check_in)) / 60), status = case when extract(epoch from (now() - check_in)) < 4*3600 then 'half_day' else status end, updated_at = now()
     where id = $1 returning *`, [a.id]);
  return r;
}

export async function requestCorrection(ctx: Ctx, b: any) {
  const e = await myEmployee(ctx);
  if (!e) throw bad('Your login is not linked to an employee profile');
  const day = needDate(b.day, 'date');
  if (!b.note || String(b.note).trim().length < 3) throw bad('Explain the correction');
  await q(
    `insert into attendance(employee_id, day, status, source, correction) values ($1,$2,'absent','self',$3)
     on conflict (employee_id, day) do update set correction = $3, updated_at = now()`,
    [e.id, day, JSON.stringify({ requested_status: b.status || 'present', check_in: b.check_in || null, check_out: b.check_out || null, note: b.note, at: new Date().toISOString(), state: 'pending' })],
  );
  await notify(null as any, await usersWithPerm('attendance', 'approve'), { category: 'hr', title: `Attendance correction: ${e.full_name}`, body: `${day} · ${b.note}`, module: 'attendance', link: `/hr/attendance?month=${day.slice(0, 7)}`, priority: 'medium', action_required: true, dedupe_key: `att-corr:${e.id}:${day}` });
  return { ok: true };
}

export async function markAttendance(ctx: Ctx, b: any) {
  need(ctx, 'attendance', 'edit');
  const day = needDate(b.day, 'date');
  const ids: number[] = (b.employee_ids || [b.employee_id]).map(Number).filter(Boolean);
  if (!ids.length) throw bad('Choose the employee');
  const status = b.status;
  if (!['present', 'absent', 'half_day', 'leave', 'unpaid_leave', 'holiday', 'week_off'].includes(status)) throw bad('Choose a status');
  const toTs = (t: string | null) => (t ? `${day}T${t}:00+05:30` : null);
  for (const id of ids) {
    const old = await one<any>(`select * from attendance where employee_id = $1 and day = $2`, [id, day]);
    await q(
      `insert into attendance(employee_id, day, check_in, check_out, status, minutes, source, note, updated_by, correction)
       values ($1,$2,$3,$4,$5, case when $3::timestamptz is not null and $4::timestamptz is not null then round(extract(epoch from ($4::timestamptz - $3::timestamptz))/60) end, 'hr', $6, $7, $8)
       on conflict (employee_id, day) do update set check_in = coalesce($3, attendance.check_in), check_out = coalesce($4, attendance.check_out), status = $5,
         minutes = case when coalesce($3, attendance.check_in) is not null and coalesce($4, attendance.check_out) is not null then round(extract(epoch from (coalesce($4, attendance.check_out) - coalesce($3, attendance.check_in)))/60) end,
         source = 'hr', note = $6, updated_by = $7, correction = case when attendance.correction is not null then attendance.correction || $8 else null end, updated_at = now()`,
      [id, day, toTs(b.check_in), toTs(b.check_out), status, b.note || null, ctx.user.id, old?.correction ? JSON.stringify({ state: 'resolved', resolved_by: ctx.user.full_name }) : null],
    );
    await audit(ctx, 'attendance', 'attendance', 'attendance', `${id}:${day}`, old, { status, check_in: b.check_in, check_out: b.check_out }, b.note || null);
  }
  return { ok: true };
}

export async function attendanceMonth(ctx: Ctx, f: any) {
  const month = /^\d{4}-\d{2}$/.test(f.month || '') ? f.month : today().slice(0, 7);
  let empFilter: number | null = f.employee_id ? Number(f.employee_id) : null;
  if (!can(ctx, 'attendance', 'view')) {
    const me = await myEmployee(ctx);
    if (!me) throw forbidden();
    empFilter = me.id;
  }
  const emps = await q<any>(`select id, code, full_name, department, status, joining_date from employees where deleted_at is null and ($1::int is null or id = $1) and (status = 'active' or id = $1) order by full_name`, [empFilter]);
  const rows = await q<any>(`select a.*, to_char(a.day,'YYYY-MM-DD') as d from attendance a where to_char(a.day,'YYYY-MM') = $1 and ($2::int is null or a.employee_id = $2)`, [month, empFilter]);
  const hol = await q<any>(`select to_char(day,'YYYY-MM-DD') as d, name from holidays where to_char(day,'YYYY-MM') = $1`, [month]);
  const s = await hrSettings();
  const [y, m] = month.split('-').map(Number);
  const days = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const out = emps.map((e) => {
    const sum: any = { present: 0, absent: 0, half_day: 0, leave: 0, unpaid_leave: 0, late: 0, unmarked: 0 };
    const cells: any = {};
    for (let d = 1; d <= days; d++) {
      const ds = `${month}-${String(d).padStart(2, '0')}`;
      const r = rows.find((x) => x.employee_id === e.id && x.d === ds);
      const wd = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
      const h = hol.find((x) => x.d === ds);
      const st = r?.status || (h ? 'holiday' : s.weekly_off.includes(wd) ? 'week_off' : ds > today() ? 'future' : 'unmarked');
      cells[ds] = { status: st, late: !!r?.late, in: r?.check_in, out: r?.check_out, correction: r?.correction?.state === 'pending' ? r.correction : null, note: r?.note };
      if (sum[st] !== undefined) sum[st] += 1;
      if (r?.late) sum.late += 1;
    }
    return { ...e, cells, summary: sum };
  });
  return { month, days, holidays: hol, employees: out };
}

// ───────────── leaves & holidays ─────────────

async function countLeaveDays(start: string, end: string, half: boolean) {
  if (end < start) throw bad('End date is before start date');
  const s = await hrSettings();
  const hol = (await q<any>(`select to_char(day,'YYYY-MM-DD') as d from holidays where day between $1 and $2`, [start, end])).map((x) => x.d);
  let n = 0;
  for (let t = Date.parse(start + 'T00:00:00Z'); t <= Date.parse(end + 'T00:00:00Z'); t += 864e5) {
    const d = new Date(t);
    const ds = d.toISOString().slice(0, 10);
    if (s.weekly_off.includes(d.getUTCDay()) || hol.includes(ds)) continue;
    n += 1;
  }
  if (half) n = n > 0 ? 0.5 : 0;
  if (n <= 0) throw bad('Those dates are all holidays or week-offs');
  return n;
}

export async function leaveBalances(employeeId: number) {
  const s = await hrSettings();
  const e = await one<any>(`select leave_quota from employees where id = $1`, [employeeId]);
  const year = today().slice(0, 4);
  const used = await q<any>(`select leave_type, sum(days) as d from leave_requests where employee_id = $1 and status = 'approved' and to_char(start_date,'YYYY') = $2 group by leave_type`, [employeeId, year]);
  const pending = await q<any>(`select leave_type, sum(days) as d from leave_requests where employee_id = $1 and status = 'pending' group by leave_type`, [employeeId]);
  return s.leave_types.map((t: any) => {
    const quota = Number(e?.leave_quota?.[t.key] ?? t.quota);
    const u = Number(used.find((x) => x.leave_type === t.key)?.d || 0);
    return { ...t, quota, used: u, pending: Number(pending.find((x) => x.leave_type === t.key)?.d || 0), balance: t.paid ? r2(quota - u) : null };
  });
}

export async function applyLeave(ctx: Ctx, b: any) {
  let emp: any;
  if (b.employee_id && can(ctx, 'leaves', 'create')) emp = await one<any>(`select * from employees where id = $1`, [Number(b.employee_id)]);
  else emp = await myEmployee(ctx);
  if (!emp) throw bad('No employee profile found');
  const start = needDate(b.start_date, 'start date');
  const end = needDate(b.end_date || b.start_date, 'end date');
  const s = await hrSettings();
  const type = s.leave_types.find((t: any) => t.key === b.leave_type);
  if (!type) throw bad('Choose the leave type');
  if (!b.reason || String(b.reason).trim().length < 3) throw bad('Reason is required');
  const days = await countLeaveDays(start, end, !!b.half_day);
  const clash = await one<any>(`select code from leave_requests where employee_id = $1 and status in ('pending','approved') and start_date <= $3 and end_date >= $2`, [emp.id, start, end]);
  if (clash) throw bad(`Overlaps with leave ${clash.code}`);
  if (type.paid) {
    const bal = (await leaveBalances(emp.id)).find((x: any) => x.key === type.key);
    if (bal && bal.balance - bal.pending < days) throw bad(`Only ${r2(bal.balance - bal.pending)} day(s) of ${type.name} left. Choose unpaid leave for the rest.`);
  }
  return tx(async (c) => {
    const code = await nextCode('LV', c, { fy: true, date: start });
    const row = await one<any>(
      `insert into leave_requests(code, employee_id, leave_type, start_date, end_date, days, half_day, reason, file_id) values ($1,$2,$3,$4,$5,$6,$7,$8,$9) returning *`,
      [code, emp.id, type.key, start, end, days, !!b.half_day, b.reason, b.file_id || null], c);
    await notify(c, await usersWithPerm('leaves', 'approve', c), { category: 'hr', title: `Leave request: ${emp.full_name}`, body: `${type.name} · ${start}${end !== start ? ' → ' + end : ''} · ${days} day(s)`, module: 'leaves', record_id: String(row.id), link: `/hr/leaves`, priority: 'medium', action_required: true, dedupe_key: `leave:${row.id}` });
    await audit(ctx, 'apply', 'leaves', 'leave', code, null, row, null, c);
    return row;
  });
}

export async function decideLeave(ctx: Ctx, id: number, b: any) {
  return tx(async (c) => {
    const l = await one<any>(`select l.*, e.user_id, e.full_name from leave_requests l join employees e on e.id = l.employee_id where l.id = $1 for update`, [id], c);
    if (!l) throw notFound('Leave request');
    if (b.decision === 'cancel') {
      if (l.user_id !== ctx.user.id) need(ctx, 'leaves', 'cancel');
      if (!['pending', 'approved'].includes(l.status)) throw bad('Only pending or approved leave can be cancelled');
      if (l.status === 'approved') await c.query(`delete from attendance where employee_id = $1 and day between $2 and $3 and status in ('leave','unpaid_leave') and source = 'leave'`, [l.employee_id, l.start_date, l.end_date]);
      await c.query(`update leave_requests set status = 'cancelled', decided_by = $2, decided_at = now(), decision_note = $3 where id = $1`, [id, ctx.user.id, b.note || null]);
      return { ok: true };
    }
    need(ctx, 'leaves', b.decision === 'approve' ? 'approve' : 'reject');
    if (l.status !== 'pending') throw bad('This request is already decided');
    if (l.user_id === ctx.user.id && !ctx.user.is_super_admin) throw forbidden('You cannot approve your own leave');
    const st = b.decision === 'approve' ? 'approved' : 'rejected';
    await c.query(`update leave_requests set status = $2, decided_by = $3, decided_at = now(), decision_note = $4 where id = $1`, [id, st, ctx.user.id, b.note || null]);
    if (st === 'approved') {
      const s = await hrSettings();
      const paid = s.leave_types.find((t: any) => t.key === l.leave_type)?.paid;
      const hol = (await q<any>(`select to_char(day,'YYYY-MM-DD') as d from holidays where day between $1 and $2`, [l.start_date, l.end_date], c)).map((x) => x.d);
      for (let t = Date.parse(l.start_date + 'T00:00:00Z'); t <= Date.parse(l.end_date + 'T00:00:00Z'); t += 864e5) {
        const d = new Date(t);
        const ds = d.toISOString().slice(0, 10);
        if (s.weekly_off.includes(d.getUTCDay()) || hol.includes(ds)) continue;
        await c.query(
          `insert into attendance(employee_id, day, status, source, note, updated_by) values ($1,$2,$3,'leave',$4,$5)
           on conflict (employee_id, day) do update set status = $3, source = 'leave', note = $4, updated_by = $5, updated_at = now()`,
          [l.employee_id, ds, l.half_day ? 'half_day' : paid ? 'leave' : 'unpaid_leave', `${l.code}`, ctx.user.id]);
      }
    }
    if (l.user_id) await notify(c, [l.user_id], { category: 'hr', title: `Leave ${st}: ${l.code}`, body: b.note || '', module: 'leaves', link: '/my?tab=leaves', priority: 'medium', dedupe_key: `leave-dec:${id}` });
    await audit(ctx, st, 'leaves', 'leave', l.code, { status: 'pending' }, { status: st }, b.note || null, c);
    return { ok: true };
  });
}

export async function listLeaves(ctx: Ctx, f: any) {
  let emp: number | null = f.employee_id ? Number(f.employee_id) : null;
  if (!can(ctx, 'leaves', 'view')) {
    const me = await myEmployee(ctx);
    if (!me) throw forbidden();
    emp = me.id;
  }
  return q<any>(
    `select l.*, e.full_name, e.code as employee_code, e.department, u.full_name as decided_by_name from leave_requests l join employees e on e.id = l.employee_id
     left join users u on u.id = l.decided_by where ($1::int is null or l.employee_id = $1) and ($2::text is null or l.status = $2) order by l.id desc limit 500`,
    [emp, f.status || null]);
}

export async function holidays(ctx: Ctx, b?: any, delId?: number) {
  if (delId) {
    need(ctx, 'leaves', 'manage');
    await q(`delete from holidays where id = $1`, [delId]);
    return { ok: true };
  }
  if (b) {
    need(ctx, 'leaves', 'manage');
    const day = needDate(b.day, 'date');
    if (!b.name) throw bad('Holiday name is required');
    return one(`insert into holidays(day, name, type) values ($1,$2,$3) on conflict (day) do update set name = $2, type = $3 returning *`, [day, b.name, b.type || 'public']);
  }
  return q<any>(`select * from holidays where day >= (current_date - interval '1 year') order by day`);
}

// ───────────── payroll ─────────────

function recompute(p: any) {
  const working = Number(p.working_days || 0);
  const payable = Math.max(0, r2(working - Number(p.lop_days || 0)));
  const earned = working > 0 ? r2((Number(p.fixed) * payable) / working) : 0;
  const gross = r2(earned + Number(p.allowances || 0) + Number(p.bonus || 0) + Number(p.incentives || 0));
  const net = r2(gross - Number(p.deductions || 0) - Number(p.statutory || 0) - Number(p.advance_recovery || 0));
  if (net < 0) throw bad('Deductions are more than the salary');
  return { payable_days: payable, earned, gross, net };
}

export async function createPayrollRun(ctx: Ctx, b: any) {
  need(ctx, 'payroll', 'create');
  const period = String(b.period || '');
  if (!/^\d{4}-\d{2}$/.test(period)) throw bad('Choose the month (YYYY-MM)');
  return tx(async (c) => {
    if (await one(`select 1 from payroll_runs where period = $1`, [period], c)) throw bad(`Payroll for ${period} already exists`);
    const s = await hrSettings();
    const [y, m] = period.split('-').map(Number);
    const days = new Date(Date.UTC(y, m, 0)).getUTCDate();
    const hol = (await q<any>(`select to_char(day,'YYYY-MM-DD') as d from holidays where to_char(day,'YYYY-MM') = $1`, [period], c)).map((x) => x.d);
    let working = 0;
    for (let d = 1; d <= days; d++) {
      const ds = `${period}-${String(d).padStart(2, '0')}`;
      if (!s.weekly_off.includes(new Date(Date.UTC(y, m - 1, d)).getUTCDay()) && !hol.includes(ds)) working += 1;
    }
    const code = await nextCode('PAY', c, { fy: true, date: `${period}-01` });
    const run = await one<any>(`insert into payroll_runs(code, period, created_by, notes) values ($1,$2,$3,$4) returning *`, [code, period, ctx.user.id, b.notes || null], c);
    const emps = await q<any>(
      `select * from employees where status = 'active' and fixed_salary > 0 and (joining_date is null or joining_date <= $1::date + interval '1 month' - interval '1 day')`, [`${period}-01`], c);
    let gross = 0, net = 0;
    for (const e of emps) {
      const att = await one<any>(
        `select count(*) as n, count(*) filter (where status = 'absent') as absent, count(*) filter (where status = 'unpaid_leave') as unpaid, count(*) filter (where status = 'half_day') as half
         from attendance where employee_id = $1 and to_char(day,'YYYY-MM') = $2`, [e.id, period], c);
      let lop = Number(att.absent) + Number(att.unpaid) + Number(att.half) * 0.5;
      // joined mid-month: days before joining are unpaid
      if (e.joining_date && e.joining_date > `${period}-01`) {
        for (let d = 1; d <= days; d++) {
          const ds = `${period}-${String(d).padStart(2, '0')}`;
          if (ds >= e.joining_date) break;
          if (!s.weekly_off.includes(new Date(Date.UTC(y, m - 1, d)).getUTCDay()) && !hol.includes(ds)) lop += 1;
        }
      }
      const adv = e.party_id ? Math.max(0, -(await partyPayable('employee_advance', e.party_id, c))) : 0;
      const p: any = { working_days: working, lop_days: Math.min(lop, working), fixed: Number(e.fixed_salary), allowances: 0, bonus: 0, incentives: 0, deductions: 0, statutory: 0, advance_recovery: 0 };
      const calc = recompute(p);
      gross += calc.gross; net += calc.net;
      await c.query(
        `insert into payslips(run_id, employee_id, working_days, payable_days, lop_days, fixed, earned, gross, net, notes) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
        [run.id, e.id, working, calc.payable_days, p.lop_days, p.fixed, calc.earned, calc.gross, calc.net,
          [Number(att.n) === 0 ? 'No attendance marked this month — full month assumed' : null, adv > 0 ? `Advance outstanding ₹${adv}` : null].filter(Boolean).join(' · ') || null]);
    }
    await c.query(`update payroll_runs set gross = $2, net = $3 where id = $1`, [run.id, r2(gross), r2(net)]);
    await audit(ctx, 'create', 'payroll', 'payroll_run', code, null, { period, employees: emps.length }, null, c);
    return one(`select * from payroll_runs where id = $1`, [run.id], c);
  });
}

export async function listPayrollRuns(ctx: Ctx) {
  need(ctx, 'payroll', 'view');
  return q<any>(`select r.*, (select count(*) from payslips p where p.run_id = r.id) as employees, (select count(*) from payslips p where p.run_id = r.id and p.status = 'paid') as paid_count
    from payroll_runs r order by r.period desc`);
}

export async function getPayrollRun(ctx: Ctx, id: number) {
  need(ctx, 'payroll', 'view');
  const r = await one<any>(`select r.*, je.txn_no from payroll_runs r left join journal_entries je on je.id = r.journal_entry_id where r.id = $1`, [id]);
  if (!r) throw notFound('Payroll run');
  r.payslips = await q<any>(
    `select ps.*, e.code as employee_code, e.full_name, e.department, e.designation, e.bank_details,
       coalesce((select sum(amount) from payments x where x.against_type = 'payslip' and x.against_id = ps.id and x.status = 'completed'),0) as paid
     from payslips ps join employees e on e.id = ps.employee_id where ps.run_id = $1 order by e.full_name`, [id]);
  return r;
}

export async function updatePayslip(ctx: Ctx, id: number, b: any) {
  need(ctx, 'payroll', 'edit');
  return tx(async (c) => {
    const p = await one<any>(`select ps.*, r.status as run_status from payslips ps join payroll_runs r on r.id = ps.run_id where ps.id = $1 for update`, [id], c);
    if (!p) throw notFound('Payslip');
    if (p.run_status !== 'draft') throw bad('This payroll is already submitted. Reject it in approvals to edit again.');
    const next: any = { ...p };
    for (const k of ['lop_days', 'allowances', 'bonus', 'incentives', 'deductions', 'statutory', 'advance_recovery']) if (k in b) next[k] = money(b[k] || 0, k.replace('_', ' '), true);
    if ('notes' in b) next.notes = b.notes;
    if (Number(next.lop_days) > Number(next.working_days)) throw bad('Loss-of-pay days cannot exceed working days');
    const calc = recompute(next);
    await c.query(
      `update payslips set lop_days = $2, allowances = $3, bonus = $4, incentives = $5, deductions = $6, statutory = $7, advance_recovery = $8, payable_days = $9, earned = $10, gross = $11, net = $12, notes = $13 where id = $1`,
      [id, next.lop_days, next.allowances, next.bonus, next.incentives, next.deductions, next.statutory, next.advance_recovery, calc.payable_days, calc.earned, calc.gross, calc.net, next.notes || null]);
    await c.query(`update payroll_runs set gross = (select sum(gross) from payslips where run_id = $1), net = (select sum(net) from payslips where run_id = $1) where id = $1`, [p.run_id]);
    return { ok: true, ...calc };
  });
}

registerApproval('payroll', {
  async onApprove(c, ctx, a) {
    const r = await one<any>(`select * from payroll_runs where id = $1 for update`, [a.record_id], c);
    if (!r || r.status !== 'pending_approval') throw bad('Payroll is not awaiting approval');
    const slips = await q<any>(`select ps.*, e.party_id, e.full_name from payslips ps join employees e on e.id = ps.employee_id where ps.run_id = $1`, [r.id], c);
    const lines: any[] = [];
    const salaryAcct = await acct('salaries', c);
    for (const s of slips) {
      if (Number(s.gross) <= 0) continue;
      lines.push({ account_id: salaryAcct, party_id: s.party_id, debit: r2(Number(s.gross) - Number(s.deductions)), memo: `${s.full_name} salary ${r.period}` });
      if (Number(s.net) > 0) lines.push({ account_id: await acct('salary_payable', c), party_id: s.party_id, credit: s.net });
      if (Number(s.statutory) > 0) lines.push({ account_id: await acct('statutory_payable', c), party_id: s.party_id, credit: s.statutory, memo: 'PF / ESI / TDS' });
      if (Number(s.advance_recovery) > 0) lines.push({ account_id: await acct('employee_advance', c), party_id: s.party_id, credit: s.advance_recovery, memo: 'Advance recovered' });
    }
    let je: any = null;
    if (lines.length) je = await post(c, ctx, { date: `${r.period}-${String(new Date(Date.UTC(+r.period.slice(0, 4), +r.period.slice(5, 7), 0)).getUTCDate()).padStart(2, '0')}`, narration: `Payroll ${r.code} for ${r.period}`, module: 'payroll', type: 'payroll', id: r.id, lines });
    await c.query(`update payroll_runs set status = 'approved', journal_entry_id = $2 where id = $1`, [r.id, je?.id || null]);
    await c.query(`update payslips set status = case when net > 0 then 'unpaid' else 'paid' end where run_id = $1`, [r.id]);
    const users = await q<any>(`select e.user_id from payslips ps join employees e on e.id = ps.employee_id where ps.run_id = $1 and e.user_id is not null`, [r.id], c);
    await notify(c, users.map((u) => u.user_id), { category: 'hr', title: `Payslip for ${r.period} is ready`, module: 'payroll', link: '/my?tab=payslips', priority: 'low', dedupe_key: `payslip:${r.id}` });
  },
  async onReject(c, ctx, a) {
    await c.query(`update payroll_runs set status = 'draft' where id = $1`, [a.record_id]);
  },
});

export async function payrollAction(ctx: Ctx, id: number, action: string, b: any) {
  return tx(async (c) => {
    const r = await one<any>(`select * from payroll_runs where id = $1 for update`, [id], c);
    if (!r) throw notFound('Payroll run');
    if (action === 'submit') {
      need(ctx, 'payroll', 'submit');
      if (r.status !== 'draft') throw bad('Already submitted');
      await c.query(`update payroll_runs set status = 'pending_approval' where id = $1`, [id]);
      const res = await submitForApproval(c, ctx, { type: 'payroll', module: 'payroll', record_type: 'payroll_run', record_id: id, title: `Payroll ${r.code} · ${r.period}`, amount: r.gross, description: `Net payable ₹${r.net}` }, !!b.approve_now);
      if (res.approval_id) await c.query(`update payroll_runs set approval_id = $2 where id = $1`, [id, res.approval_id]);
      return { ok: true, status: res.status };
    }
    if (action === 'delete') {
      need(ctx, 'payroll', 'cancel');
      if (r.status !== 'draft') throw bad('Only draft payroll can be deleted. Approved payroll must be reversed.');
      await c.query(`delete from payslips where run_id = $1`, [id]);
      await c.query(`delete from payroll_runs where id = $1`, [id]);
      await audit(ctx, 'delete', 'payroll', 'payroll_run', r.code, r, null, b.reason || null, c);
      return { ok: true };
    }
    if (action === 'reverse') {
      need(ctx, 'payroll', 'cancel');
      if (r.status !== 'approved') throw bad('Only approved payroll can be reversed');
      const paid = await one<any>(`select count(*) as n from payments where against_type = 'payslip' and status = 'completed' and against_id in (select id from payslips where run_id = $1)`, [id], c);
      if (Number(paid.n) > 0) throw bad('Some salaries are already paid. Reverse those payments first.');
      if (r.journal_entry_id) await reverse(c, ctx, r.journal_entry_id, b.reason || 'Payroll reversed');
      await c.query(`update payroll_runs set status = 'draft', journal_entry_id = null where id = $1`, [id]);
      await c.query(`update payslips set status = 'unpaid' where run_id = $1`, [id]);
      await audit(ctx, 'reverse', 'payroll', 'payroll_run', r.code, null, null, b.reason || null, c);
      return { ok: true };
    }
    throw bad('Unknown action');
  });
}

async function payOut(c: Q, ctx: Ctx, o: { party_id: number; amount: number; account_id: any; date: string; mode?: string; reference?: string; purpose: string; debit_subtype: string; against_type: string; against_id: number | null }) {
  const acc = await moneyAccount(o.account_id, c);
  await ensureFunds(acc.id, o.amount, c);
  const code = await nextCode('PV', c, { fy: true, date: o.date });
  const je = await post(c, ctx, {
    date: o.date, narration: `${o.purpose} (${code})`, module: 'payroll', type: 'payment', id: code,
    lines: [{ account_id: await acct(o.debit_subtype, c), party_id: o.party_id, debit: o.amount }, { account_id: acc.id, credit: o.amount }],
  });
  return one<any>(
    `insert into payments(code, direction, pay_date, party_id, account_id, amount, mode, reference, purpose, against_type, against_id, status, journal_entry_id, created_by, approved_by)
     values ($1,'out',$2,$3,$4,$5,$6,$7,$8,$9,$10,'completed',$11,$12,$12) returning *`,
    [code, o.date, o.party_id, acc.id, o.amount, o.mode || null, o.reference || null, o.purpose, o.against_type, o.against_id, je.id, ctx.user.id], c);
}

export async function payPayslip(ctx: Ctx, id: number, b: any) {
  need(ctx, 'payroll', 'approve');
  return tx(async (c) => {
    const p = await one<any>(`select ps.*, r.status as run_status, r.period, e.party_id, e.full_name from payslips ps join payroll_runs r on r.id = ps.run_id join employees e on e.id = ps.employee_id where ps.id = $1 for update`, [id], c);
    if (!p) throw notFound('Payslip');
    if (p.run_status !== 'approved') throw bad('Approve the payroll first');
    const paid = await one<any>(`select coalesce(sum(amount),0) as s from payments where against_type = 'payslip' and against_id = $1 and status = 'completed'`, [id], c);
    const due = r2(Number(p.net) - Number(paid.s));
    const amount = b.amount ? money(b.amount) : due;
    if (amount > due + 0.5) throw bad(`Only ₹${due} is due on this payslip`);
    const pay = await payOut(c, ctx, { party_id: p.party_id, amount, account_id: b.account_id, date: needDate(b.date || today()), mode: b.mode, reference: b.reference, purpose: `Salary ${p.period} · ${p.full_name}`, debit_subtype: 'salary_payable', against_type: 'payslip', against_id: id });
    await c.query(`update payslips set status = $2 where id = $1`, [id, amount >= due - 0.5 ? 'paid' : 'partially_paid']);
    await audit(ctx, 'pay', 'payroll', 'payslip', id, null, { amount, payment: pay.code }, null, c);
    return pay;
  });
}

export async function giveAdvance(ctx: Ctx, employeeId: number, b: any) {
  need(ctx, 'payroll', 'approve');
  return tx(async (c) => {
    const e = await one<any>(`select * from employees where id = $1`, [employeeId], c);
    if (!e?.party_id) throw notFound('Employee');
    const amount = money(b.amount);
    const pay = await payOut(c, ctx, { party_id: e.party_id, amount, account_id: b.account_id, date: needDate(b.date || today()), mode: b.mode, reference: b.reference, purpose: `Salary advance · ${e.full_name}${b.note ? ' · ' + b.note : ''}`, debit_subtype: 'employee_advance', against_type: 'salary_advance', against_id: employeeId });
    await audit(ctx, 'advance', 'payroll', 'employee', e.code, null, { amount, payment: pay.code }, b.note || null, c);
    return pay;
  });
}

// ───────────── "My work" (employee self-service) ─────────────

export async function myOverview(ctx: Ctx) {
  const e = await myEmployee(ctx);
  const tasks = await q<any>(`select id, code, title, status, due_date, data->>'priority' as priority, data->>'description' as description from records where module = 'tasks' and user_id = $1 and deleted_at is null order by (status in ('completed','cancelled')), due_date nulls last limit 200`, [ctx.user.id]);
  const announcements = await q<any>(`select id, title, data->>'body' as body, created_at from records where module = 'announcements' and deleted_at is null and status = 'active' order by id desc limit 10`);
  if (!e) return { employee: null, tasks, announcements };
  const full = await getEmployee(ctx, e.id);
  const today_ = await one<any>(`select * from attendance where employee_id = $1 and day = $2`, [e.id, today()]);
  return { employee: full, today: today_, tasks, announcements };
}

export async function myReimbursement(ctx: Ctx, b: any) {
  const e = await myEmployee(ctx);
  if (!e?.party_id) throw bad('Your login is not linked to an employee profile');
  // employees may claim money they spent for the business even without expense permissions; it still goes for approval
  const sys: Ctx = { ...ctx, perms: { ...ctx.perms, expenses: new Set([...(ctx.perms.expenses || []), 'create']), transport: new Set([...(ctx.perms.transport || []), 'create']), food: new Set([...(ctx.perms.food || []), 'create']) } as any };
  return createExpense(sys, { ...b, pay_mode: 'personal', paid_personally_by: e.party_id, department: e.department, approve_now: false, save_as_draft: false });
}

export async function announcements(ctx: Ctx, b?: any, delId?: number) {
  if (delId) {
    need(ctx, 'employees', 'manage');
    await q(`update records set deleted_at = now() where id = $1 and module = 'announcements'`, [delId]);
    return { ok: true };
  }
  if (b) {
    need(ctx, 'employees', 'manage');
    if (!b.title) throw bad('Title is required');
    return tx(async (c) => {
      const code = await nextCode('ANN', c);
      const r = await one<any>(`insert into records(module, code, title, status, data, created_by) values ('announcements',$1,$2,'active',$3,$4) returning *`, [code, b.title, JSON.stringify({ body: b.body || '' }), ctx.user.id], c);
      const users = await q<any>(`select user_id from employees where status = 'active' and user_id is not null`, [], c);
      await notify(c, users.map((u) => u.user_id), { category: 'hr', title: `📢 ${b.title}`, body: (b.body || '').slice(0, 140), module: 'employees', link: '/my', priority: 'low', dedupe_key: `ann:${r.id}` });
      return r;
    });
  }
  return q<any>(`select r.id, r.title, r.data->>'body' as body, r.created_at, u.full_name as by_name from records r left join users u on u.id = r.created_by where module = 'announcements' and deleted_at is null order by id desc limit 50`);
}
