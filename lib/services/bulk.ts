import { q, one, bad, sharedTx, Q } from '../db';
import { Ctx, need, audit } from '../auth';
import { r2, today } from '../util';
import * as SA from './superadmin';
import * as P from './parties';
import * as PO from './purchasing';
import * as I from './inventory';
import * as E from './expenses';
import * as REC from './records';

/*
 * Bulk actions on any list: delete many records at once (Super Admin), edit many products at once,
 * export the selected rows to Excel/CSV, and import rows from a spreadsheet (products, contacts, expenses incl. transport).
 */

type Deleter = (ctx: Ctx, id: number, b: any) => Promise<any>;
const DELETERS: Record<string, Deleter> = {
  products: SA.deleteProduct, contacts: P.deleteParty, payments: SA.deletePayment, expenses: SA.deleteExpense, transfers: SA.deleteTransfer,
  trading: SA.deleteTradingEntry, funding: SA.deleteFunding, repayments: SA.deleteRepayment, sales: SA.deleteSale, grns: SA.deleteGRN,
  purchase_bills: SA.deleteBill, movements: SA.deleteMovement, accounts: SA.deleteMoneyAccount, locations: SA.deleteLocation,
  employees: SA.deleteEmployee, leaves: SA.deleteLeave, users: SA.deleteUser, purchase_orders: PO.deletePO,
};

export async function bulkDelete(ctx: Ctx, b: any) {
  if (!ctx.user.is_super_admin) throw bad('Only the Super Admin can delete records');
  const ids: number[] = Array.from(new Set<number>((b.ids || []).map(Number).filter((x: number) => x > 0)));
  if (!ids.length) throw bad('Select at least one record');
  if (ids.length > 500) throw bad('Delete at most 500 records at a time');
  const reason = String(b.reason || '').trim();
  if (reason.length < 3) throw bad('Give a reason for deleting');
  let fn: Deleter | undefined = DELETERS[b.kind];
  if (!fn && String(b.kind).startsWith('records:')) {
    const module = String(b.kind).slice(8);
    fn = (c, id, body) => REC.recordAction(c, module, id, 'delete', body);
  }
  if (!fn) throw bad('These records cannot be deleted in bulk');
  const done: number[] = [];
  const failed: { id: number; error: string }[] = [];
  for (const id of ids) {
    try {
      await fn(ctx, id, { reason, force: true });
      done.push(id);
    } catch (e: any) {
      failed.push({ id, error: e.message || 'Failed' });
    }
  }
  await audit(ctx, 'bulk_delete', String(b.kind), 'bulk', `${done.length} deleted`, null, { kind: b.kind, done, failed }, reason);
  return { done: done.length, failed };
}

const PRODUCT_BULK = ['selling_price', 'mrp', 'gst_rate', 'category', 'status', 'reorder_level', 'max_discount', 'current_discount', 'hsn', 'unit', 'manufacturer_id', 'base_cost'];

/** Edit many products at once; blank fields are left unchanged. Percent changes to price are supported ("+10%"). */
export async function bulkProducts(ctx: Ctx, b: any) {
  need(ctx, 'inventory', 'edit');
  const ids: number[] = (b.ids || []).map(Number).filter((x: number) => x > 0);
  if (!ids.length) throw bad('Select at least one product');
  const ch: any = {};
  for (const k of PRODUCT_BULK) if (b.changes && b.changes[k] !== undefined && b.changes[k] !== '' && b.changes[k] !== null) ch[k] = b.changes[k];
  if (!Object.keys(ch).length) throw bad('Fill at least one field to change');
  return sharedTx(async () => {
    let n = 0;
    for (const id of ids) {
      const p = await one<any>(`select * from products where id = $1 and deleted_at is null`, [id]);
      if (!p) continue;
      const v: any = { ...ch };
      for (const k of ['selling_price', 'mrp']) {
        const m = typeof v[k] === 'string' && v[k].trim().match(/^([+-])\s*(\d+(\.\d+)?)\s*%$/);
        if (m) v[k] = r2(Number(p[k]) * (1 + (m[1] === '-' ? -1 : 1) * Number(m[2]) / 100));
      }
      await I.saveProduct(ctx, v, id);
      n++;
    }
    return { updated: n };
  });
}

/** Turns the rows a list shows (selected records) into an Excel or CSV file. */
export async function exportRows(b: any) {
  const headers: string[] = (b.headers || []).map(String);
  const rows: any[][] = (b.rows || []).slice(0, 20000).map((r: any[]) => r.map((x) => (x === null || x === undefined ? '' : x)));
  if (!headers.length) throw bad('Nothing to export');
  const name = String(b.name || 'export').replace(/[^\w-]+/g, '_').slice(0, 60) || 'export';
  if (b.format === 'csv') {
    const esc = (x: any) => { const s = String(x); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
    const body = '\uFEFF' + [headers, ...rows].map((r) => r.map(esc).join(',')).join('\n');
    return { name: `${name}.csv`, mime: 'text/csv; charset=utf-8', body: Buffer.from(body, 'utf8') };
  }
  const ExcelJS = (await import('exceljs')).default;
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet(name.slice(0, 31));
  ws.addRow(headers).font = { bold: true };
  for (const r of rows) ws.addRow(r.map((x) => (typeof x === 'string' && x !== '' && !isNaN(Number(x.replace(/[₹,]/g, ''))) && /^[₹\d,.\-\s]+$/.test(x) ? Number(x.replace(/[₹,\s]/g, '')) : x)));
  ws.columns.forEach((c) => { c.width = 18; });
  const buf = Buffer.from(await wb.xlsx.writeBuffer());
  return { name: `${name}.xlsx`, mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', body: buf };
}

// ───────────────────────── import from a spreadsheet ─────────────────────────

const TEMPLATES: Record<string, { cols: string[]; example: any[]; note: string }> = {
  products: {
    cols: ['sku', 'name', 'category', 'shade', 'size', 'variant', 'unit', 'mrp', 'selling_price', 'gst_rate', 'hsn', 'reorder_level', 'notes'],
    example: ['LG-NEW-6', 'Lip Gloss', 'Lip Gloss', 'New Shade', '6 ml', '', 'pcs', 549, 549, 18, '3304', 50, ''],
    note: 'Existing SKUs are updated (blank cells are left as they are); new SKUs are created.',
  },
  contacts: {
    cols: ['name', 'category', 'company_name', 'contact_person', 'phone', 'email', 'gstin', 'address', 'city', 'state', 'pincode', 'notes'],
    example: ['New Supplier', 'supplier', '', 'Contact Name', '9000000000', '', '', '', 'Delhi', 'Delhi', '', ''],
    note: 'category: manufacturer, supplier, customer, vendor, transporter, service_provider, lender, influencer or other. Contacts with the same phone/GSTIN are skipped.',
  },
  expenses: {
    cols: ['date', 'category', 'title', 'amount', 'gst_rate', 'gst_claim_percent', 'vendor', 'paid_from', 'order', 'transport_type', 'pickup', 'destination', 'bill_no', 'notes'],
    example: [today(), 'Transport', 'Courier to warehouse', 500, '', '', 'Some Courier', 'bank', '', 'Supplier Transportation', 'Pune', 'Noida', '', ''],
    note: 'category must be one of your expense categories (Transport, Food, …). paid_from: bank, cash or later. order: an order code (e.g. PO/26-27/0001) — transport for an order is added to that order\'s stock cost.',
  },
};

export function importTemplate(kind: string) {
  const t = TEMPLATES[kind];
  if (!t) throw bad('No import template for this list');
  const esc = (x: any) => { const s = String(x ?? ''); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
  return { name: `${kind}-template.csv`, mime: 'text/csv; charset=utf-8', body: Buffer.from('\uFEFF' + [t.cols, t.example].map((r) => r.map(esc).join(',')).join('\n'), 'utf8'), note: t.note };
}

function parseCSV(text: string) {
  const rows: string[][] = [];
  let row: string[] = [], cur = '', inQ = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQ) {
      if (ch === '"' && text[i + 1] === '"') { cur += '"'; i++; } else if (ch === '"') inQ = false; else cur += ch;
    } else if (ch === '"') inQ = true;
    else if (ch === ',') { row.push(cur); cur = ''; }
    else if (ch === '\n' || ch === '\r') { if (ch === '\r' && text[i + 1] === '\n') i++; row.push(cur); rows.push(row); row = []; cur = ''; }
    else cur += ch;
  }
  if (cur !== '' || row.length) { row.push(cur); rows.push(row); }
  return rows.filter((r) => r.some((x) => String(x).trim() !== ''));
}

async function readSheet(buf: Buffer, filename: string) {
  let grid: any[][];
  if (/\.csv$/i.test(filename)) grid = parseCSV(buf.toString('utf8').replace(/^\uFEFF/, ''));
  else {
    const ExcelJS = (await import('exceljs')).default;
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(buf as any);
    const ws = wb.worksheets[0];
    if (!ws) throw bad('The file has no sheet');
    grid = [];
    ws.eachRow((r) => {
      const vals = (r.values as any[]).slice(1).map((v) => (v && typeof v === 'object' ? (v instanceof Date ? v.toISOString().slice(0, 10) : v.result ?? v.text ?? v.richText?.map((t: any) => t.text).join('') ?? '') : v ?? ''));
      grid.push(vals);
    });
  }
  if (grid.length < 2) throw bad('The file needs a header row and at least one data row');
  const head = grid[0].map((h: any) => String(h).trim().toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, ''));
  return grid.slice(1).map((r) => Object.fromEntries(head.map((h: string, i: number) => [h, typeof r[i] === 'string' ? r[i].trim() : r[i]])));
}

class DryRun extends Error { constructor(public result: any) { super('dry run'); } }

export async function importRows(ctx: Ctx, kind: string, buf: Buffer, filename: string, dryRun: boolean) {
  if (!TEMPLATES[kind]) throw bad('This list does not support import');
  const rows = await readSheet(buf, filename);
  if (rows.length > 2000) throw bad('Import at most 2,000 rows at a time');
  const run = async (c: Q) => {
    const out: { row: number; action: string; label: string }[] = [];
    const errors: { row: number; error: string }[] = [];
    for (let i = 0; i < rows.length; i++) {
      const r = rows[i];
      const n = i + 2;
      try {
        await c.query(`savepoint imp`);
        out.push({ row: n, ...(await importOne(ctx, kind, r, c)) });
        await c.query(`release savepoint imp`);
      } catch (e: any) {
        await c.query(`rollback to savepoint imp`);
        errors.push({ row: n, error: e.message || 'Failed' });
      }
    }
    return { rows: rows.length, created: out.filter((x) => x.action === 'created').length, updated: out.filter((x) => x.action === 'updated').length,
      skipped: out.filter((x) => x.action === 'skipped').length, results: out.slice(0, 300), errors };
  };
  try {
    return await sharedTx(async (c) => {
      const res = await run(c);
      if (dryRun) throw new DryRun({ ...res, dry_run: true });
      if (res.errors.length) throw new DryRun({ ...res, dry_run: true, blocked: true });
      await audit(ctx, 'import', kind, 'import', `${res.created + res.updated} rows`, null, { kind, created: res.created, updated: res.updated }, filename, c);
      return res;
    });
  } catch (e: any) {
    if (e instanceof DryRun) return e.result;
    throw e;
  }
}

const num = (x: any) => (x === '' || x === null || x === undefined ? undefined : Number(String(x).replace(/[₹,\s]/g, '')));

async function importOne(ctx: Ctx, kind: string, r: any, c: Q): Promise<{ action: string; label: string }> {
  if (kind === 'products') {
    if (!r.sku) throw bad('sku is required');
    const v: any = {};
    for (const k of ['name', 'category', 'shade', 'size', 'variant', 'unit', 'hsn', 'notes']) if (r[k] !== undefined && r[k] !== '') v[k] = String(r[k]);
    for (const k of ['mrp', 'selling_price', 'gst_rate', 'reorder_level']) if (num(r[k]) !== undefined) { if (isNaN(num(r[k])!)) throw bad(`${k} must be a number`); v[k] = num(r[k]); }
    const ex = await one<any>(`select id from products where sku = upper($1) and deleted_at is null`, [String(r.sku).trim()], c);
    if (ex) { await I.saveProduct(ctx, v, ex.id); return { action: 'updated', label: String(r.sku).toUpperCase() }; }
    if (!v.name) throw bad('name is required for a new product');
    await I.saveProduct(ctx, { ...v, sku: r.sku });
    return { action: 'created', label: String(r.sku).toUpperCase() };
  }
  if (kind === 'contacts') {
    if (!r.name) throw bad('name is required');
    const cat = String(r.category || 'other').trim().toLowerCase().replace(/\s+/g, '_');
    if (!P.PARTY_CATEGORIES[cat]) throw bad(`Unknown category "${r.category}"`);
    const dup = await one<any>(`select id, name from parties where deleted_at is null and ((phone is not null and phone = $1) or (gstin is not null and upper(gstin) = upper($2)))`, [r.phone || null, r.gstin || null], c);
    if (dup) return { action: 'skipped', label: `${r.name} (same as ${dup.name})` };
    const body: any = { categories: [cat] };
    for (const k of ['name', 'company_name', 'contact_person', 'phone', 'email', 'gstin', 'address', 'city', 'state', 'pincode', 'notes']) if (r[k] !== undefined && r[k] !== '') body[k] = String(r[k]);
    await P.createParty(ctx, { ...body, force: true }, c);
    return { action: 'created', label: String(r.name) };
  }
  // expenses (incl. transport / food)
  if (!r.title) throw bad('title is required');
  if (!r.category) throw bad('category is required');
  const amount = num(r.amount) ?? 0;
  const paid = String(r.paid_from || 'later').toLowerCase();
  const acc = paid === 'bank' || paid === 'cash' ? await one<any>(`select id from accounts where subtype = $1 and is_money and active order by is_system desc, id limit 1`, [paid], c) : null;
  if ((paid === 'bank' || paid === 'cash') && !acc) throw bad(`No ${paid} account`);
  const vendor = r.vendor ? await one<any>(`select id from parties where deleted_at is null and lower(name) = lower($1) limit 1`, [String(r.vendor)], c) : null;
  const po = r.order ? await one<any>(`select po.id, po.code, p.name from purchase_orders po join parties p on p.id = po.party_id where po.code = $1 and po.deleted_at is null`, [String(r.order).trim()], c) : null;
  if (r.order && !po) throw bad(`Order ${r.order} not found`);
  const rate = num(r.gst_rate);
  const e = await E.createExpense(ctx, {
    expense_date: r.date || today(), category: String(r.category), title: String(r.title), amount, vendor_party_id: vendor?.id, vendor_name: vendor ? undefined : r.vendor || undefined,
    tax_applicable: !!rate, tax_rate: rate || 0, itc_percent: num(r.gst_claim_percent), pay_mode: acc ? 'paid' : 'later', paid_from_account_id: acc?.id, bill_no: r.bill_no || undefined,
    related_module: po ? 'purchase_orders' : undefined, related_id: po?.id, purchase_order_id: po?.id, related_label: po ? `${po.code} · ${po.name}` : undefined,
    details: { transport_type: r.transport_type || undefined, pickup: r.pickup || undefined, destination: r.destination || undefined }, notes: r.notes || undefined, approve_now: true,
  }, { c });
  return { action: 'created', label: `${e.code} · ${r.title}` };
}
