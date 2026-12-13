import crypto from 'crypto';
import { one, q, bad, notFound, forbidden } from './db';
import { Ctx, can } from './auth';

const ALLOWED: Record<string, string> = {
  'application/pdf': 'pdf', 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/heic': 'heic',
  'text/csv': 'csv', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': 'xlsx',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'docx', 'application/msword': 'doc', 'application/vnd.ms-excel': 'xls',
};
const MAX = 8 * 1024 * 1024;

function sniff(buf: Buffer): string | null {
  if (buf.slice(0, 4).toString() === '%PDF') return 'application/pdf';
  if (buf[0] === 0xff && buf[1] === 0xd8) return 'image/jpeg';
  if (buf.slice(0, 8).toString('hex') === '89504e470d0a1a0a') return 'image/png';
  if (buf.slice(0, 4).toString() === 'RIFF' && buf.slice(8, 12).toString() === 'WEBP') return 'image/webp';
  if (buf.slice(4, 12).toString().startsWith('ftyphei') || buf.slice(4, 12).toString().startsWith('ftypmif')) return 'image/heic';
  if (buf[0] === 0x50 && buf[1] === 0x4b) return 'zip';
  if (buf.slice(0, 8).toString('hex') === 'd0cf11e0a1b11ae1') return 'ole';
  return null;
}

export async function saveUpload(ctx: Ctx, file: File, module: string, recordId?: string | null) {
  if (!file || typeof (file as any).arrayBuffer !== 'function') throw bad('No file received');
  if (file.size > MAX) throw bad('File is larger than 8 MB');
  const buf = Buffer.from(await file.arrayBuffer());
  const declared = file.type || 'application/octet-stream';
  const real = sniff(buf);
  const ok =
    (real && real === declared) ||
    (real === 'zip' && declared.includes('openxmlformats')) ||
    (real === 'ole' && ['application/msword', 'application/vnd.ms-excel'].includes(declared)) ||
    (declared === 'text/csv' && !buf.slice(0, 2048).includes(0));
  if (!ALLOWED[declared] || !ok) throw bad('Only PDF, images (JPG/PNG/WEBP/HEIC), Excel, Word or CSV files are allowed');
  const safe = (file.name || 'file').replace(/[^A-Za-z0-9._-]+/g, '_').slice(-80);
  const token = process.env.BLOB_READ_WRITE_TOKEN;
  if (token) {
    const { put } = await import('@vercel/blob');
    const path = `erp/${module}/${crypto.randomUUID()}-${safe}`;
    const res = await put(path, buf, { access: 'private', contentType: declared, token, addRandomSuffix: false } as any);
    return one<any>(
      `insert into files(name, mime, size, storage, blob_path, module, record_id, uploaded_by) values ($1,$2,$3,'blob',$4,$5,$6,$7) returning id, name, mime, size`,
      [safe, declared, file.size, res.pathname || path, module, recordId || null, ctx.user.id],
    );
  }
  return one<any>(
    `insert into files(name, mime, size, storage, data, module, record_id, uploaded_by) values ($1,$2,$3,'db',$4,$5,$6,$7) returning id, name, mime, size`,
    [safe, declared, file.size, buf, module, recordId || null, ctx.user.id],
  );
}

async function partyCanSee(ctx: Ctx, fileId: number) {
  const pid = ctx.user.party_id;
  if (!pid) return false;
  const r = await one(
    `select 1 where exists (select 1 from payments where proof_file_id = $1 and (party_id = $2 or assigned_to_party = $2))
       or exists (select 1 from purchase_orders where $1 = any(documents) and party_id = $2)`,
    [fileId, pid],
  );
  return !!r;
}

export async function readFile(ctx: Ctx, id: number) {
  const f = await one<any>(`select * from files where id = $1`, [id]);
  if (!f) throw notFound('File');
  const staffOk = ctx.portal === 'staff' && (ctx.user.is_super_admin || can(ctx, f.module, 'view') || f.uploaded_by === ctx.user.id || can(ctx, 'approvals', 'approve'));
  if (!staffOk && f.uploaded_by !== ctx.user.id && !(await partyCanSee(ctx, id))) throw forbidden('You cannot open this file');
  if (f.storage === 'db') return { name: f.name, mime: f.mime, body: f.data as Buffer };
  const { get } = await import('@vercel/blob');
  const r: any = await get(f.blob_path, { access: 'private', token: process.env.BLOB_READ_WRITE_TOKEN } as any);
  if (!r || r.statusCode !== 200) throw notFound('File content');
  const body = Buffer.from(await new Response(r.stream).arrayBuffer());
  return { name: f.name, mime: f.mime, body };
}

export async function filesMeta(ids: number[]) {
  if (!ids?.length) return [];
  return q<any>(`select id, name, mime, size, created_at from files where id = any($1)`, [ids]);
}
