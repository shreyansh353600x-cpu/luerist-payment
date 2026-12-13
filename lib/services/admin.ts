// Users, roles & permissions, settings, audit, login security.
import { q, one, tx, bad, notFound, forbidden, HttpError } from '../db';
import {
  Ctx, audit, need, can, hashPassword, checkPassword, passwordPolicy, tempPassword, createSession, sha256, randomToken,
  newTotp, verifyTotp, encrypt, decrypt,
} from '../auth';
import { MODULES, ACTIONS } from '../rbac';
import { getSetting, DEFAULT_SETTINGS } from '../setup';
import { notify, superAdmins } from '../notify';

// ───────────────────────── login ─────────────────────────

export async function login(identifier: string, password: string, ip: string, ua: string) {
  const id = String(identifier || '').trim().toLowerCase();
  if (!id || !password) throw bad('Enter your username / email / employee ID and password');
  const sec = await getSetting<any>('security');
  const ipFails = await one<any>(`select count(*) as n from login_history where ip = $1 and not success and created_at > now() - interval '15 minutes'`, [ip]);
  if (Number(ipFails.n) >= 25) throw new HttpError(429, 'Too many failed attempts from this network. Try again in 15 minutes.');
  const u = await one<any>(
    `select * from users where lower(username) = $1 or lower(email) = $1 or lower(employee_code) = $1 limit 1`,
    [id],
  );
  const fail = async (reason: string, userId: number | null = null) => {
    await q(`insert into login_history(user_id, identifier, success, reason, ip, user_agent) values ($1,$2,false,$3,$4,$5)`, [userId, id, reason, ip, ua]);
  };
  if (!u) { await checkPassword(password, '$2a$11$C6UzMDM.H6dfI/f/IKcEeO7Lw0j0nO4p5QpYvYz5bUjvW8dD9Y1y2').catch(() => {}); await fail('unknown user'); throw bad('Invalid login details'); }
  if (u.locked_until && new Date(u.locked_until) > new Date()) {
    await fail('locked', u.id);
    const mins = Math.ceil((new Date(u.locked_until).getTime() - Date.now()) / 60000);
    throw new HttpError(423, `Account temporarily locked after failed attempts. Try again in ${mins} minute${mins > 1 ? 's' : ''}.`);
  }
  if (u.status !== 'active') { await fail(`account ${u.status}`, u.id); throw new HttpError(403, `This account is ${u.status}. Contact the administrator.`); }
  const ok = await checkPassword(password, u.password_hash);
  if (!ok) {
    const n = u.failed_attempts + 1;
    const max = Number(sec?.max_failed_attempts || 5);
    await q(`update users set failed_attempts = $2::int, locked_until = case when $2::int >= $3::int then now() + ($4::text || ' minutes')::interval else locked_until end where id = $1`, [u.id, n, max, String(sec?.lock_minutes || 15)]);
    await fail('wrong password', u.id);
    if (n >= max) {
      await notify(null as any, [u.id, ...(await superAdmins())], { category: 'security', title: `Account locked: ${u.username}`, body: `${n} failed login attempts from ${ip}`, priority: 'high', dedupe_key: `lock:${u.id}:${Date.now()}` });
    }
    throw bad('Invalid login details');
  }
  const seen = await one<any>(`select count(*) as n, count(*) filter (where ip = $2) as same from login_history where user_id = $1 and success`, [u.id, ip]);
  const suspicious = Number(seen.n) > 0 && Number(seen.same) === 0;
  await q(`update users set failed_attempts = 0, locked_until = null where id = $1`, [u.id]);
  await q(`insert into login_history(user_id, identifier, success, reason, ip, user_agent, suspicious) values ($1,$2,true,$3,$4,$5,$6)`, [u.id, id, u.totp_enabled ? 'password ok, 2FA pending' : 'ok', ip, ua, suspicious]);
  if (suspicious) {
    await notify(null as any, [u.id, ...(await superAdmins()).filter((x) => x !== u.id)], {
      category: 'security', title: `New sign-in location for ${u.full_name}`, body: `Login from new network ${ip}. If this wasn't you, change the password.`, priority: 'high', dedupe_key: `newip:${u.id}:${ip}`,
    });
  }
  const s = await createSession(u.id, ip, ua, u.totp_enabled);
  if (!u.totp_enabled) await q(`update users set last_login_at = now(), last_login_ip = $2 where id = $1`, [u.id, ip]);
  return { ...s, twofa: u.totp_enabled, must_change_password: u.must_change_password };
}

export async function verifyLogin2fa(token: string, code: string, ip: string) {
  const sid = sha256(token || '');
  const s = await one<any>(`select s.*, u.totp_secret_enc from sessions s join users u on u.id = s.user_id where s.id = $1 and s.twofa_pending and s.expires_at > now() and s.revoked_at is null`, [sid]);
  if (!s) throw new HttpError(401, 'Your sign-in expired. Please log in again.');
  if (!verifyTotp(decrypt(s.totp_secret_enc), code)) {
    await q(`insert into login_history(user_id, success, reason, ip) values ($1,false,'wrong 2FA code',$2)`, [s.user_id, ip]);
    throw bad('Incorrect authentication code');
  }
  const sec = await getSetting<any>('security');
  await q(`update sessions set twofa_pending = false, expires_at = now() + ($2 || ' hours')::interval where id = $1`, [sid, String(sec?.session_hours || 12)]);
  await q(`update users set last_login_at = now(), last_login_ip = $2 where id = $1`, [s.user_id, ip]);
  return { maxAge: Number(sec?.session_hours || 12) * 3600 };
}

export async function logout(ctx: Ctx) {
  await q(`update sessions set revoked_at = now() where id = $1`, [ctx.sessionId]);
  await q(`insert into login_history(user_id, success, reason, ip, user_agent) values ($1,true,'logout',$2,$3)`, [ctx.user.id, ctx.ip, ctx.ua]);
}

export async function changePassword(ctx: Ctx, b: any) {
  const u = await one<any>(`select * from users where id = $1`, [ctx.user.id]);
  if (!(await checkPassword(b.current_password || '', u.password_hash))) throw bad('Current password is incorrect');
  passwordPolicy(b.new_password);
  if (b.new_password === b.current_password) throw bad('Choose a new password');
  await q(`update users set password_hash = $2, must_change_password = false, password_changed_at = now() where id = $1`, [ctx.user.id, await hashPassword(b.new_password)]);
  await q(`update sessions set revoked_at = now() where user_id = $1 and id <> $2 and revoked_at is null`, [ctx.user.id, ctx.sessionId]);
  await audit(ctx, 'password_change', 'users', 'user', ctx.user.id);
  return { ok: true };
}

export async function forgotPassword(identifier: string, ip: string) {
  const id = String(identifier || '').trim().toLowerCase();
  const u = await one<any>(`select id, full_name, username from users where lower(username) = $1 or lower(email) = $1 or lower(employee_code) = $1`, [id]);
  if (u) {
    const recent = await one(`select 1 from password_resets where user_id = $1 and status = 'requested' and requested_at > now() - interval '1 hour'`, [u.id]);
    if (!recent) {
      await q(`insert into password_resets(user_id) values ($1)`, [u.id]);
      await notify(null as any, await superAdmins(), {
        category: 'security', title: `Password reset requested: ${u.full_name}`, body: `@${u.username} from ${ip}. Open Users to issue a reset link.`,
        module: 'users', record_id: String(u.id), link: `/users?open=${u.id}`, priority: 'medium', action_required: true, dedupe_key: `reset:${u.id}:${new Date().toISOString().slice(0, 13)}`,
      });
    }
  }
  return { ok: true, message: 'If the account exists, the administrator has been notified to send you a secure reset link.' };
}

export async function issueResetLink(ctx: Ctx, userId: number) {
  need(ctx, 'users', 'edit');
  const u = await one<any>(`select * from users where id = $1`, [userId]);
  if (!u) throw notFound('User');
  if (u.is_super_admin && !ctx.user.is_super_admin) throw forbidden();
  const token = randomToken(24);
  await q(`update password_resets set status = 'superseded' where user_id = $1 and status = 'requested'`, [userId]);
  await q(`insert into password_resets(user_id, token_hash, status, expires_at, handled_by) values ($1,$2,'issued', now() + interval '24 hours', $3)`, [userId, sha256(token), ctx.user.id]);
  await audit(ctx, 'issue_reset_link', 'users', 'user', userId);
  return { token, expires_in_hours: 24 };
}

export async function resetPassword(token: string, password: string) {
  passwordPolicy(password);
  const r = await one<any>(`select * from password_resets where token_hash = $1 and status = 'issued' and expires_at > now()`, [sha256(token || '')]);
  if (!r) throw bad('This reset link is invalid or has expired');
  await tx(async (c) => {
    await c.query(`update users set password_hash = $2, must_change_password = false, failed_attempts = 0, locked_until = null, password_changed_at = now() where id = $1`, [r.user_id, await hashPassword(password)]);
    await c.query(`update password_resets set status = 'used', used_at = now() where id = $1`, [r.id]);
    await c.query(`update sessions set revoked_at = now() where user_id = $1 and revoked_at is null`, [r.user_id]);
  });
  await audit({ user: { id: r.user_id, full_name: 'self' } as any }, 'password_reset', 'users', 'user', r.user_id);
  return { ok: true };
}

export async function setup2fa(ctx: Ctx) {
  const { secret, uri } = newTotp(ctx.user.username);
  const QR = await import('qrcode');
  const qr = await QR.toDataURL(uri, { margin: 1, width: 220 });
  await q(`update users set totp_secret_enc = $2 where id = $1 and not totp_enabled`, [ctx.user.id, encrypt(secret)]);
  return { secret, qr };
}

export async function enable2fa(ctx: Ctx, code: string) {
  const u = await one<any>(`select totp_secret_enc, totp_enabled from users where id = $1`, [ctx.user.id]);
  if (u.totp_enabled) throw bad('2FA is already on');
  if (!u.totp_secret_enc || !verifyTotp(decrypt(u.totp_secret_enc), code)) throw bad('Code did not match. Check the time on your phone and try again.');
  await q(`update users set totp_enabled = true where id = $1`, [ctx.user.id]);
  await audit(ctx, '2fa_enabled', 'users', 'user', ctx.user.id);
  return { ok: true };
}

export async function disable2fa(ctx: Ctx, password: string, targetId?: number) {
  if (targetId && targetId !== ctx.user.id) {
    need(ctx, 'users', 'manage');
    await q(`update users set totp_enabled = false, totp_secret_enc = null where id = $1`, [targetId]);
    await audit(ctx, '2fa_reset_by_admin', 'users', 'user', targetId);
    return { ok: true };
  }
  const u = await one<any>(`select password_hash from users where id = $1`, [ctx.user.id]);
  if (!(await checkPassword(password || '', u.password_hash))) throw bad('Password is incorrect');
  await q(`update users set totp_enabled = false, totp_secret_enc = null where id = $1`, [ctx.user.id]);
  await audit(ctx, '2fa_disabled', 'users', 'user', ctx.user.id);
  return { ok: true };
}

// ───────────────────────── users ─────────────────────────

export async function listUsers(ctx: Ctx) {
  need(ctx, 'users', 'view');
  return q<any>(
    `select u.id, u.username, u.email, u.employee_code, u.full_name, u.phone, u.department, u.designation, u.status, u.is_super_admin, u.totp_enabled,
       u.last_login_at, u.last_login_ip, u.locked_until, u.must_change_password, u.party_id, p.name as party_name, u.created_at,
       coalesce(array_agg(r.key) filter (where r.key is not null), '{}') as roles,
       exists (select 1 from password_resets pr where pr.user_id = u.id and pr.status = 'requested') as reset_requested
     from users u left join user_roles ur on ur.user_id = u.id left join roles r on r.id = ur.role_id left join parties p on p.id = u.party_id
     group by u.id, p.name order by u.is_super_admin desc, u.full_name`,
  );
}

async function setRoles(c: any, ctx: Ctx, userId: number, roleKeys: string[]) {
  const roles = await q<any>(`select id, key from roles where key = any($1)`, [roleKeys], c);
  if (roleKeys.includes('super_admin') && !ctx.user.is_super_admin) throw forbidden('Only the Super Admin can grant Super Admin');
  await c.query(`delete from user_roles where user_id = $1`, [userId]);
  for (const r of roles) await c.query(`insert into user_roles(user_id, role_id) values ($1,$2)`, [userId, r.id]);
  await c.query(`update users set is_super_admin = $2 where id = $1`, [userId, roleKeys.includes('super_admin')]);
}

export async function createUser(ctx: Ctx, b: any) {
  need(ctx, 'users', 'create');
  const username = String(b.username || '').trim().toLowerCase();
  if (!/^[a-z0-9._-]{3,40}$/.test(username)) throw bad('Username: 3–40 letters, numbers, dot, dash or underscore');
  if (!b.full_name) throw bad('Full name is required');
  const roles: string[] = Array.isArray(b.roles) ? b.roles : [];
  if (!roles.length) throw bad('Assign at least one role');
  if (roles.some((r) => ['roles', 'super_admin'].includes(r)) && !can(ctx, 'roles', 'manage')) throw forbidden('Only role managers can grant that role');
  const pass = b.password ? (passwordPolicy(b.password), b.password) : tempPassword();
  return tx(async (c) => {
    const dup = await one<any>(`select username from users where username = $1 or ($2 <> '' and lower(email) = lower($2)) or ($3 <> '' and lower(employee_code) = lower($3))`, [username, b.email || '', b.employee_code || ''], c);
    if (dup) throw bad('Username, email or employee ID is already in use');
    const u = await one<any>(
      `insert into users(username, email, employee_code, full_name, phone, department, designation, password_hash, party_id, must_change_password, created_by)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,true,$10) returning id, username, full_name`,
      [username, b.email || null, b.employee_code || null, b.full_name, b.phone || null, b.department || null, b.designation || null, await hashPassword(pass), b.party_id || null, ctx.user.id],
      c,
    );
    await setRoles(c, ctx, u.id, roles);
    await audit(ctx, 'create', 'users', 'user', u.id, null, { username, roles }, null, c);
    return { ...u, temporary_password: b.password ? null : pass };
  });
}

export async function updateUser(ctx: Ctx, id: number, b: any) {
  need(ctx, 'users', 'edit');
  return tx(async (c) => {
    const u = await one<any>(`select * from users where id = $1 for update`, [id], c);
    if (!u) throw notFound('User');
    if (u.is_super_admin && !ctx.user.is_super_admin) throw forbidden('Only the Super Admin can edit this account');
    if (id === ctx.user.id && b.status && b.status !== 'active') throw bad('You cannot deactivate your own account');
    const fields = ['email', 'employee_code', 'full_name', 'phone', 'department', 'designation', 'status', 'party_id'];
    const sets: string[] = [];
    const vals: any[] = [id];
    for (const k of fields) if (k in b) { vals.push(b[k] === '' ? null : b[k]); sets.push(`${k} = $${vals.length}`); }
    if (b.status && !['active', 'inactive', 'suspended'].includes(b.status)) throw bad('Invalid status');
    if (sets.length) await c.query(`update users set ${sets.join(', ')}, updated_at = now() where id = $1`, vals);
    if (Array.isArray(b.roles)) {
      need(ctx, 'roles', 'manage');
      if (id === ctx.user.id && u.is_super_admin && !b.roles.includes('super_admin')) throw bad('You cannot remove your own Super Admin role');
      await setRoles(c, ctx, id, b.roles);
    }
    if (b.status && b.status !== 'active') await c.query(`update sessions set revoked_at = now() where user_id = $1 and revoked_at is null`, [id]);
    if (b.unlock) await c.query(`update users set failed_attempts = 0, locked_until = null where id = $1`, [id]);
    await audit(ctx, 'update', 'users', 'user', id, { status: u.status, email: u.email }, b, b.reason || null, c);
    return { ok: true };
  });
}

export async function adminResetPassword(ctx: Ctx, id: number) {
  need(ctx, 'users', 'edit');
  const u = await one<any>(`select * from users where id = $1`, [id]);
  if (!u) throw notFound('User');
  if (u.is_super_admin && !ctx.user.is_super_admin) throw forbidden();
  const pass = tempPassword();
  await q(`update users set password_hash = $2, must_change_password = true, failed_attempts = 0, locked_until = null where id = $1`, [id, await hashPassword(pass)]);
  await q(`update sessions set revoked_at = now() where user_id = $1 and revoked_at is null`, [id]);
  await q(`update password_resets set status = 'handled', handled_by = $2 where user_id = $1 and status = 'requested'`, [id, ctx.user.id]);
  await audit(ctx, 'admin_password_reset', 'users', 'user', id);
  return { temporary_password: pass };
}

export async function loginHistory(ctx: Ctx, f: any) {
  const own = !f.user_id || Number(f.user_id) === ctx.user.id;
  if (!own || f.all) need(ctx, 'users', 'view');
  return q<any>(
    `select h.*, u.full_name, u.username from login_history h left join users u on u.id = h.user_id
     where ($1::int is null or h.user_id = $1) order by h.id desc limit 300`,
    [f.all ? null : Number(f.user_id || ctx.user.id)],
  );
}

// ───────────────────────── roles ─────────────────────────

export async function listRoles(ctx: Ctx) {
  need(ctx, 'roles', 'view');
  const roles = await q<any>(`select r.*, (select count(*) from user_roles ur where ur.role_id = r.id) as users from roles r order by r.id`);
  const perms = await q<any>(`select role_id, module, action from role_permissions`);
  for (const r of roles) {
    r.permissions = {};
    for (const p of perms.filter((x) => x.role_id === r.id)) (r.permissions[p.module] ||= []).push(p.action);
  }
  return { roles, modules: MODULES, actions: ACTIONS };
}

export async function saveRole(ctx: Ctx, b: any, id?: number) {
  need(ctx, 'roles', 'manage');
  return tx(async (c) => {
    let role: any;
    if (id) {
      role = await one<any>(`select * from roles where id = $1`, [id], c);
      if (!role) throw notFound('Role');
      if (role.key === 'super_admin') throw bad('Super Admin always has full access');
      await c.query(`update roles set name = coalesce($2, name), description = coalesce($3, description) where id = $1`, [id, b.name || null, b.description ?? null]);
    } else {
      const key = String(b.key || b.name || '').toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '');
      if (!key) throw bad('Role name is required');
      role = await one<any>(`insert into roles(key, name, description, portal) values ($1,$2,$3,'staff') returning *`, [key, b.name, b.description || null], c);
    }
    if (b.permissions) {
      const old = await q<any>(`select module, action from role_permissions where role_id = $1`, [role.id], c);
      await c.query(`delete from role_permissions where role_id = $1`, [role.id]);
      for (const [mod, acts] of Object.entries<any>(b.permissions)) {
        if (!MODULES.find((m) => m.key === mod)) continue;
        for (const a of acts) if ((ACTIONS as readonly string[]).includes(a)) await c.query(`insert into role_permissions(role_id, module, action) values ($1,$2,$3)`, [role.id, mod, a]);
      }
      await audit(ctx, 'permissions_changed', 'roles', 'role', role.key, old, b.permissions, null, c);
    }
    return role;
  });
}

// ───────────────────────── settings ─────────────────────────

export async function getSettings(ctx: Ctx) {
  need(ctx, 'settings', 'view');
  const rows = await q<any>(`select key, value from settings`);
  const out: any = { ...DEFAULT_SETTINGS };
  for (const r of rows) out[r.key] = r.value;
  out.approval_rules = await q<any>(`select * from approval_rules order by id`);
  if (out.integration) delete out.integration.website_api_key_hash;
  out.integration_log = await q<any>(`select id, source, event, status, message, created_at from integration_log order by id desc limit 30`);
  return out;
}

export async function saveSettings(ctx: Ctx, b: any) {
  need(ctx, 'settings', 'manage');
  return tx(async (c) => {
    for (const key of ['business', 'security', 'notifications', 'expense_categories']) {
      if (!(key in b)) continue;
      if (key === 'expense_categories') {
        if (!Array.isArray(b[key])) throw bad('Invalid categories');
        for (const x of b[key]) {
          if (!x.name || !x.account) throw bad('Every category needs a name and an account');
          const a = await one(`select 1 from accounts where code = $1 and type in ('expense','asset') and not is_money`, [x.account], c);
          if (!a) throw bad(`Account ${x.account} for "${x.name}" is not an expense/asset account`);
        }
      }
      const old = await one<any>(`select value from settings where key = $1`, [key], c);
      const value = key === 'expense_categories' ? b[key] : { ...(old?.value || {}), ...b[key] };
      await c.query(`insert into settings(key, value) values ($1,$2) on conflict (key) do update set value = $2, updated_at = now()`, [key, JSON.stringify(value)]);
      await audit(ctx, 'settings_changed', 'settings', 'setting', key, old?.value, value, null, c);
    }
    if (Array.isArray(b.approval_rules)) {
      for (const r of b.approval_rules) {
        await c.query(`update approval_rules set threshold = $2, approver_role = $3, active = $4 where type = $1`, [r.type, Number(r.threshold) || 0, r.approver_role, r.active !== false]);
      }
      await audit(ctx, 'approval_rules_changed', 'settings', 'approval_rules', 'all', null, b.approval_rules, null, c);
    }
    return { ok: true };
  });
}

export async function rotateIntegrationKey(ctx: Ctx, accountId?: number) {
  need(ctx, 'settings', 'manage');
  const key = 'lu_live_' + randomToken(24);
  const cur = await getSetting<any>('integration');
  await q(`insert into settings(key, value) values ('integration', $1) on conflict (key) do update set value = $1, updated_at = now()`, [
    JSON.stringify({ ...cur, website_api_key_hash: sha256(key), payment_account_id: accountId || cur?.payment_account_id || null, last_status: 'Connected' }),
  ]);
  await audit(ctx, 'integration_key_rotated', 'settings', 'integration', 'website');
  return { api_key: key };
}

export async function auditLog(ctx: Ctx, f: any) {
  need(ctx, 'audit', 'view');
  return q<any>(
    `select * from audit_logs where ($1::text is null or module = $1) and ($2::text is null or record_id = $2) and ($3::int is null or user_id = $3)
       and ($4::text is null or action ilike $4) order by id desc limit 500`,
    [f.module || null, f.record_id || null, f.user_id ? Number(f.user_id) : null, f.action ? `%${f.action}%` : null],
  );
}
