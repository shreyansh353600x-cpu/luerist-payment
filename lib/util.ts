import { one, Q, bad } from './db';

export const r2 = (n: any) => Math.round((Number(n) || 0) * 100) / 100;
export const num = (n: any) => (n === '' || n === null || n === undefined ? 0 : Number(n));

export function today(): string {
  // India business date
  const d = new Date(Date.now() + 5.5 * 3600 * 1000);
  return d.toISOString().slice(0, 10);
}

export function nowTime(): string {
  const d = new Date(Date.now() + 5.5 * 3600 * 1000);
  return d.toISOString().slice(11, 16);
}

/** Indian financial year label (April–March), e.g. 2026-12-13 → "26-27" */
export function fyShort(date: string = today()): string {
  const [y, m] = date.split('-').map(Number);
  const start = m >= 4 ? y : y - 1;
  return `${String(start).slice(2)}-${String(start + 1).slice(2)}`;
}

export function fyRange(date: string = today()): { from: string; to: string } {
  const [y, m] = date.split('-').map(Number);
  const start = m >= 4 ? y : y - 1;
  return { from: `${start}-04-01`, to: `${start + 1}-03-31` };
}

/** Next number in a sequence. FY-wise documents look like PO/26-27/0001, others MFR-0001. */
export async function nextCode(prefix: string, c: Q, opts: { fy?: boolean; date?: string; pad?: number; sep?: string } = {}) {
  const pad = opts.pad ?? 4;
  if (opts.fy) {
    const fy = fyShort(opts.date || today());
    const r = await one<{ n: number }>(`select next_seq($1) as n`, [`${prefix}/${fy}`], c);
    return `${prefix}/${fy}/${String(r!.n).padStart(pad, '0')}`;
  }
  const r = await one<{ n: number }>(`select next_seq($1) as n`, [prefix], c);
  return `${prefix}${opts.sep ?? '-'}${String(r!.n).padStart(pad, '0')}`;
}

export function req(body: any, fields: string[]) {
  const missing = fields.filter((f) => body[f] === undefined || body[f] === null || body[f] === '');
  if (missing.length) throw bad(`Please fill: ${missing.map((m) => m.replace(/_/g, ' ')).join(', ')}`);
}

export function isDate(s: any) {
  return typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && !isNaN(Date.parse(s));
}

export function needDate(s: any, label = 'date') {
  if (!isDate(s)) throw bad(`Invalid ${label}`);
  return s as string;
}

export function money(n: any, label = 'amount', allowZero = false) {
  const v = Number(n);
  if (!isFinite(v) || v < 0 || (!allowZero && v === 0)) throw bad(`Invalid ${label}`);
  if (v > 1e11) throw bad(`${label} is too large`);
  return r2(v);
}

export function addMonths(date: string, months: number, day?: number, rule: 'last_day' | 'next_day' = 'last_day'): string {
  const [y, m] = date.split('-').map(Number);
  const target = new Date(Date.UTC(y, m - 1 + months, 1));
  const ty = target.getUTCFullYear();
  const tm = target.getUTCMonth();
  const want = day ?? Number(date.split('-')[2]);
  const last = new Date(Date.UTC(ty, tm + 1, 0)).getUTCDate();
  if (want <= last) return iso(ty, tm, want);
  if (rule === 'next_day') {
    const d = new Date(Date.UTC(ty, tm, last + 1));
    return d.toISOString().slice(0, 10);
  }
  return iso(ty, tm, last);
}

function iso(y: number, m0: number, d: number) {
  return `${y}-${String(m0 + 1).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

export function daysBetween(a: string, b: string) {
  return Math.round((Date.parse(b) - Date.parse(a)) / 86400000);
}

export function addDays(date: string, n: number) {
  return new Date(Date.parse(date) + n * 86400000).toISOString().slice(0, 10);
}

export function clean<T extends Record<string, any>>(o: T, allowed: string[]): Partial<T> {
  const out: any = {};
  for (const k of allowed) if (k in o) out[k] = o[k] === '' ? null : o[k];
  return out;
}

export const inr = (n: any) =>
  '₹' + (Number(n) || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
