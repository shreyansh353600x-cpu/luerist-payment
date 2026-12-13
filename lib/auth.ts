import crypto from 'crypto';
import bcrypt from 'bcryptjs';
import { generateSecret, generateURI, verifySync } from 'otplib';
import { q, one, Q, HttpError } from './db';
import { Perms, permsFromRows, MODULES, ACTIONS } from './rbac';
import { getSetting } from './setup';

export const COOKIE = 'lu_session';

export type User = {
  id: number;
  username: string;
  email: string | null;
  full_name: string;
  is_super_admin: boolean;
  party_id: number | null;
  must_change_password: boolean;
  totp_enabled: boolean;
  department: string | null;
};

export type Ctx = {
  user: User;
  perms: Perms;
  roles: { key: string; name: string; portal: string }[];
  portal: string; // staff | manufacturer | supplier | wallet
  ip: string;
  ua: string;
  sessionId: string;
};

export const hashPassword = (p: string) => bcrypt.hash(p, 11);
export const checkPassword = (p: string, h: string) => bcrypt.compare(p, h);
export const sha256 = (s: string) => crypto.createHash('sha256').update(s).digest('hex');
export const randomToken = (bytes = 32) => crypto.randomBytes(bytes).toString('base64url');

export function passwordPolicy(p: string) {
  if (typeof p !== 'string' || p.length < 8) throw new HttpError(400, 'Password must be at least 8 characters');
  if (!/[A-Za-z]/.test(p) || !/[0-9]/.test(p)) throw new HttpError(400, 'Password must contain letters and numbers');
  if (p.length > 128) throw new HttpError(400, 'Password is too long');
}

export function tempPassword() {
  const alpha = 'ABCDEFGHJKMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz';
  const digits = '23456789';
  let s = '';
  const b = crypto.randomBytes(12);
  for (let i = 0; i < 8; i++) s += alpha[b[i] % alpha.length];
  for (let i = 8; i < 12; i++) s += digits[b[i] % digits.length];
  return s;
}

function key() {
  const base = process.env.APP_SECRET || process.env.DATABASE_URL || process.env.POSTGRES_URL || 'dev-secret';
  return crypto.createHash('sha256').update('luerist-erp:' + base).digest();
}

export function encrypt(text: string) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', key(), iv);
  const enc = Buffer.concat([c.update(text, 'utf8'), c.final()]);
  return [iv.toString('base64'), c.getAuthTag().toString('base64'), enc.toString('base64')].join('.');
}

export function decrypt(s: string) {
  const [iv, tag, enc] = s.split('.').map((x) => Buffer.from(x, 'base64'));
  const d = crypto.createDecipheriv('aes-256-gcm', key(), iv);
  d.setAuthTag(tag);
  return Buffer.concat([d.update(enc), d.final()]).toString('utf8');
}

export function newTotp(username: string) {
  const secret = generateSecret();
  const uri = generateURI({ secret, label: username, issuer: 'LUERIST ERP' });
  return { secret, uri };
}

export function verifyTotp(secret: string, token: string) {
  try {
    const r: any = verifySync({ secret, token: String(token || '').replace(/\s/g, ''), epochTolerance: 30 } as any);
    return !!r?.valid;
  } catch {
    return false;
  }
}

export async function loadCtx(sessionToken: string | undefined, ip: string, ua: string): Promise<Ctx | null> {
  if (!sessionToken) return null;
  const sid = sha256(sessionToken);
  const row = await one<any>(
    `select s.id as sid, s.last_seen_at, u.* from sessions s join users u on u.id = s.user_id
     where s.id = $1 and s.revoked_at is null and s.expires_at > now() and s.twofa_pending = false`,
    [sid],
  );
  if (!row || row.status !== 'active') return null;
  if (Date.now() - new Date(row.last_seen_at).getTime() > 5 * 60 * 1000) {
    await q(`update sessions set last_seen_at = now() where id = $1`, [sid]);
  }
  const roles = await q<any>(
    `select r.id, r.key, r.name, r.portal from user_roles ur join roles r on r.id = ur.role_id where ur.user_id = $1`,
    [row.id],
  );
  let perms: Perms;
  if (row.is_super_admin) {
    perms = {};
    for (const m of MODULES) perms[m.key] = new Set(ACTIONS);
  } else {
    const rows = roles.length
      ? await q<any>(`select module, action from role_permissions where role_id = any($1)`, [roles.map((r: any) => r.id)])
      : [];
    perms = permsFromRows(rows);
  }
  const staff = row.is_super_admin || roles.some((r: any) => r.portal === 'staff');
  const portal = staff ? 'staff' : roles[0]?.portal || 'staff';
  return {
    user: {
      id: row.id,
      username: row.username,
      email: row.email,
      full_name: row.full_name,
      is_super_admin: row.is_super_admin,
      party_id: row.party_id,
      must_change_password: row.must_change_password,
      totp_enabled: row.totp_enabled,
      department: row.department,
    },
    perms,
    roles: roles.map((r: any) => ({ key: r.key, name: r.name, portal: r.portal })),
    portal,
    ip,
    ua,
    sessionId: sid,
  };
}

export function can(ctx: Ctx, module: string, action: string) {
  if (ctx.user.is_super_admin) return true;
  return !!ctx.perms[module]?.has(action);
}

export function need(ctx: Ctx, module: string, action: string) {
  if (!can(ctx, module, action)) throw new HttpError(403, `You do not have "${action}" permission for ${module.replace(/_/g, ' ')}`);
}

export function needAny(ctx: Ctx, pairs: [string, string][]) {
  if (!pairs.some(([m, a]) => can(ctx, m, a))) throw new HttpError(403, 'You do not have permission for this action');
}

export async function createSession(userId: number, ip: string, ua: string, twofaPending: boolean, c?: Q) {
  const token = randomToken();
  const sec = await getSetting<any>('security');
  const hours = twofaPending ? 10 / 60 : Number(sec?.session_hours || 12);
  await q(
    `insert into sessions(id, user_id, expires_at, ip, user_agent, twofa_pending) values ($1,$2, now() + ($3 || ' hours')::interval, $4, $5, $6)`,
    [sha256(token), userId, String(hours), ip, ua, twofaPending],
    c,
  );
  return { token, maxAge: Math.round(hours * 3600) };
}

export async function audit(
  ctx: Partial<Ctx> | null,
  action: string,
  module: string,
  recordType: string | null,
  recordId: any,
  oldValue: any = null,
  newValue: any = null,
  reason: string | null = null,
  c?: Q,
) {
  await q(
    `insert into audit_logs(user_id, user_name, action, module, record_type, record_id, old_value, new_value, reason, ip, user_agent)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
    [
      ctx?.user?.id ?? null,
      ctx?.user?.full_name ?? 'system',
      action,
      module,
      recordType,
      recordId == null ? null : String(recordId),
      oldValue == null ? null : JSON.stringify(oldValue),
      newValue == null ? null : JSON.stringify(newValue),
      reason,
      ctx?.ip ?? null,
      ctx?.ua ?? null,
    ],
    c,
  );
}
