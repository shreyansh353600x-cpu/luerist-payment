// Imports the full export (.xlsx) of the old LUÉRIST web app into the ERP.
// Nothing from the workbook is stored in code: the file is uploaded, a plan is built and shown for review, and the
// whole import then runs as ONE database transaction (all or nothing). Owner answers (things the old app did not
// know, e.g. who paid the EMIs) are entered on the review screen; defaults can be provided via IMPORT_DEFAULTS.
import crypto from 'crypto';
import { q, one, bad, sharedTx, Q } from '../db';
import { Ctx, audit } from '../auth';
import { r2, today } from '../util';
import { post, acct, acctByCode } from '../ledger';
import { getSetting } from '../setup';
import * as P from './parties';
import * as M from './money';
import * as F from './funding';
import * as PO from './purchasing';
import * as E from './expenses';
import * as Pay from './payments';
import * as I from './inventory';

export type Answers = {
  bank_account_code?: string;
  interest_rate?: number | null;
  loan_deduction_reason?: 'previous_loan' | 'charges';
  loan_deduction_note?: string;
  loan_taken_by?: string;
  emi_paid_by?: string;
  emi_dates_paid?: string[];
  emi_reimbursed?: boolean;
  personal_payers_reimbursed?: boolean;
  opening_stock_txn?: string;
  opening_stock_location?: string;
  packaging_location?: string;
  manufacturing_status?: string;
  skip_txns?: string[];
  trading_results?: { account: string; date: string; realized_pl: number; charges?: number; note?: string }[];
  account_expenses?: { account: string; date: string; category: string; amount: number; title: string; note?: string }[];
  product_gst_rate?: number;
  delete_manufacturers?: boolean;
};

export function importDefaults(): Answers {
  let env: any = {};
  try { env = process.env.IMPORT_DEFAULTS ? JSON.parse(process.env.IMPORT_DEFAULTS) : {}; } catch { env = {}; }
  return {
    bank_account_code: '1000', personal_payers_reimbursed: true, emi_reimbursed: false, opening_stock_location: 'Main Warehouse',
    packaging_location: 'Manufacturer Location', manufacturing_status: 'accepted', product_gst_rate: 18, delete_manufacturers: true,
    loan_deduction_reason: 'charges', skip_txns: [], trading_results: [], account_expenses: [], emi_dates_paid: [],
    ...env,
  };
}

// ───────────── workbook reading ─────────────

type Sheet = Record<string, any>[];

function cellValue(v: any): any {
  if (v === null || v === undefined) return null;
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  if (typeof v === 'object') {
    if ('result' in v) return cellValue(v.result);
    if ('text' in v) return v.text;
    if ('richText' in v) return v.richText.map((x: any) => x.text).join('');
    if ('hyperlink' in v) return v.text || v.hyperlink;
    return String(v);
  }
  if (typeof v === 'string') return v.trim() === '' ? null : v.trim();
  return v;
}

async function readWorkbook(buf: Buffer) {
  const ExcelJS = (await import('exceljs')).default;
  const wb = new ExcelJS.Workbook();
  try {
    await wb.xlsx.load(buf as any);
  } catch {
    throw bad('This is not a valid .xlsx file');
  }
  const out: Record<string, Sheet> = {};
  wb.eachSheet((ws) => {
    const rows: Sheet = [];
    let head: string[] = [];
    ws.eachRow({ includeEmpty: false }, (row, n) => {
      const vals = (row.values as any[]).slice(1).map(cellValue);
      if (n === 1) { head = vals.map((x) => String(x ?? '').trim()); return; }
      const o: any = {};
      head.forEach((h, i) => { if (h) o[h] = vals[i] ?? null; });
      if (Object.values(o).some((x) => x !== null)) rows.push(o);
    });
    out[ws.name] = rows;
  });
  for (const need of ['Transactions', 'Contacts']) if (!out[need]) throw bad(`Sheet "${need}" not found — upload the full export from the old LUÉRIST app`);
  return out;
}

const num = (v: any) => (v === null || v === undefined || v === '' ? 0 : Number(String(v).replace(/[,₹\s]/g, '')) || 0);
const date = (v: any) => (v ? String(v).slice(0, 10) : null);
const norm = (s: any) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
const title = (s: string) => String(s || '').toLowerCase().replace(/\b([a-z])/g, (m) => m.toUpperCase()).replace(/\bMl\b/g, 'ml').replace(/\bSpf\b/g, 'SPF');
const slug = (s: string, n = 22) => String(s || '').toUpperCase().replace(/[^A-Z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, n).replace(/-$/, '');
const initials = (s: string) => String(s || '').split(/[^A-Za-z0-9]+/).filter(Boolean).map((w) => w[0].toUpperCase()).join('').slice(0, 4);

function parseItems(s: any) {
  // "LIP TINT 2.5 ML × 2450 @ 29"
  const m = String(s || '').match(/^(.*?)\s*[×x]\s*([\d.,]+)\s*@\s*([\d.,]+)/i);
  return m ? { name: m[1].trim(), qty: num(m[2]), rate: num(m[3]) } : null;
}

function parseShades(s: any) {
  // "1. RASBERRY (500), 2. DUSTY ROSE (500)"
  const out: { shade: string; qty: number }[] = [];
  const re = /\d+\.\s*([^()]+?)\s*\(\s*([\d,]+)\s*\)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(String(s || '')))) out.push({ shade: m[1].trim().replace(/[,\s]+$/, ''), qty: num(m[2]) });
  return out;
}

function parseAddress(s: any) {
  const t = String(s || '').trim();
  if (!t) return {};
  const m = t.match(/^(.*?)\s*\((.*)\)\s*$/);
  if (m) {
    const parts = m[1].split(',').map((x) => x.trim()).filter(Boolean);
    return { address: m[2].trim(), city: parts[0] || null, state: parts[1] || null };
  }
  return { address: t };
}

// ───────────── plan ─────────────

export async function buildPlan(buf: Buffer, ans: Answers) {
  const wb = await readWorkbook(buf);
  const sha = crypto.createHash('sha256').update(buf).digest('hex');
  const assumptions: string[] = [];
  const warnings: string[] = [];
  const skipped: { id: string; what: string; reason: string }[] = [];
  const txns = wb.Transactions || [];
  const contacts = wb.Contacts || [];
  const orders = wb.Orders || [];
  const products = wb.Products || [];
  const loans = wb.Loans || [];
  const accounts = wb.Accounts || [];
  const skip = new Set((ans.skip_txns || []).map((x) => String(x).trim().toUpperCase()));
  const contactById: Record<string, any> = Object.fromEntries(contacts.map((c) => [c.id, c]));
  const contactByName = (n: any) => contacts.find((c) => norm(c.name) === norm(n) || String(c.aliases || '').split('|').some((a: string) => norm(a) && norm(a) === norm(n)));

  // who is supplier (packaging / printing), who is team (pays personally)
  const supplierNames = new Set<string>();
  for (const t of txns) if (['Packaging Purchase', 'Printing Payment'].includes(t.Type) && t['Paid to / party']) supplierNames.add(norm(t['Paid to / party']));
  for (const o of orders) if (o.orderType === 'Print job') supplierNames.add(norm(contactById[o.vendorId]?.name));

  // ── contacts ──
  const parties: any[] = [];
  for (const c of contacts) {
    const type = String(c.contactType || '');
    if (/self/i.test(type)) { skipped.push({ id: c.id, what: c.name, reason: 'This is the business itself' }); continue; }
    if (/customer/i.test(type)) { skipped.push({ id: c.id, what: c.name, reason: 'Customer only used by skipped sales' }); continue; }
    const addr = parseAddress(c.address);
    let categories = ['other'];
    if (/manufacturer/i.test(type)) categories = ['manufacturer'];
    else if (/lender/i.test(type)) categories = ['lender'];
    else if (/vendor|supplier/i.test(type)) categories = supplierNames.has(norm(c.name)) ? ['supplier'] : ['vendor'];
    parties.push({
      key: c.id, name: c.name, categories, contact_person: c.contactPerson || null, phone: c.phone ? String(c.phone) : null, email: c.email || null,
      address: addr.address || null, city: addr.city || null, state: c.state || addr.state || null, gstin: c.gstin || null,
      designation: /team|funding/i.test(type) ? 'Team member' : null, notes: c.notes || null,
      mfr_status: categories.includes('manufacturer') ? 'active' : undefined, supplier_status: categories.includes('supplier') ? 'active' : undefined,
    });
  }
  // vendors named only on products
  for (const p of products) {
    if (p.supplier && !contactByName(p.supplier) && !parties.find((x) => norm(x.name) === norm(p.supplier))) {
      parties.push({ key: `VEN:${norm(p.supplier)}`, name: title(p.supplier), categories: ['vendor'], notes: 'Created by import (product supplier)' });
    }
  }
  const partyKey = (nameOrId: any) => {
    if (!nameOrId) return null;
    if (contactById[nameOrId]) return parties.find((p) => p.key === nameOrId)?.key || null;
    const c = contactByName(nameOrId);
    if (c) return parties.find((p) => p.key === c.id)?.key || null;
    return parties.find((p) => norm(p.name) === norm(nameOrId))?.key || null;
  };
  const isTeam = (k: string | null) => !!k && parties.find((p) => p.key === k)?.designation === 'Team member';

  // ── money accounts ──
  const tradingAccounts = accounts.filter((a) => /trading|broker/i.test(String(a.accountType || ''))).map((a) => ({ key: a.id, name: a.name, holder: a.holder, details: a.details }));
  const acctKey = (name: any) => tradingAccounts.find((a) => norm(a.name) === norm(name) || norm(name).includes(norm(String(a.name).split('·')[0])))?.key || null;

  // ── products ──
  const prodPlan: any[] = [];
  const gst = Number(ans.product_gst_rate ?? 18);
  for (const p of products) {
    const packaging = /packaging/i.test(String(p.kind || ''));
    const qty = num(p.openingQty);
    const value = num(p.openingValue);
    prodPlan.push({
      key: p.id, sku: String(p.sku).toUpperCase(), name: title(p.name), category: packaging ? 'Packaging' : p.category || p.segment || null, variant: packaging ? null : p.variant || null,
      unit: p.unit || 'pcs', selling_price: num(p.sellPrice), base_cost: qty > 0 ? r2(value / qty) : 0, gst_rate: packaging ? 18 : gst, reorder_level: num(p.reorderLevel),
      status: 'active', notes: [p.notes, p.supplier ? `Supplier: ${p.supplier}` : null].filter(Boolean).join(' · ') || null,
      opening_qty: packaging ? 0 : qty, opening_value: packaging ? 0 : value, supplier_key: p.supplier ? partyKey(p.supplier) : null, packaging,
    });
  }
  const opening = prodPlan.filter((p) => p.opening_qty > 0);
  const openingValue = r2(opening.reduce((s, p) => s + p.opening_value, 0));
  if (opening.length) assumptions.push(`${opening.length} products get opening stock at ${ans.opening_stock_location} with the Excel quantities (₹${openingValue.toLocaleString('en-IN')}). Correct any sold units later with a stock adjustment.`);
  if (opening.some((p) => !p.selling_price)) warnings.push(`Some products have no selling price: ${opening.filter((p) => !p.selling_price).map((p) => p.name).join(', ')}`);

  // ── loan ──
  let loan: any = null;
  const loanRow = loans[0];
  const loanIn = txns.find((t) => t.Type === 'Loan Received');
  const repayRows = txns.filter((t) => t.Type === 'Loan Repayment');
  if (loanRow) {
    const principal = num(loanRow.principal);
    const received = num(loanIn?.Amount ?? loanIn?.['Amount (₹)']) || num(loanIn?.['Amount (₹)']) || principal;
    const emiAmount = num(repayRows[0]?.['Amount (₹)']) || num(loanRow.emiAmount) || 0;
    const rate = ans.interest_rate != null && ans.interest_rate !== ('' as any) ? Number(ans.interest_rate) : num(loanRow.annualRate);
    const emiDates = (ans.emi_dates_paid && ans.emi_dates_paid.length ? ans.emi_dates_paid : repayRows.map((t) => {
      const m = String(t.Description || '').match(/due (\d{4}-\d{2}-\d{2})/);
      return m ? m[1] : date(t.Date);
    })).filter(Boolean) as string[];
    loan = {
      title: loanRow.name || 'Loan', lender_key: partyKey(loanRow.lenderId), sanctioned: principal, received, date: date(loanRow.disbursementDate) || date(loanIn?.Date),
      rate, tenure: num(loanRow.tenureMonths), first_emi: date(loanRow.firstEmiDate), due_day: num(loanRow.dueDay) || null, emi_amount: emiAmount || null,
      deduction: r2(principal - received), deduction_reason: ans.loan_deduction_reason || 'charges', deduction_note: ans.loan_deduction_note || null, taken_by: ans.loan_taken_by || null,
      emis: emiDates.map((d) => ({ due_date: d, amount: emiAmount })), emi_payer_key: ans.emi_paid_by ? partyKey(ans.emi_paid_by) : null, notes: loanRow.notes || null,
    };
    if (ans.interest_rate != null && Number(ans.interest_rate) !== num(loanRow.annualRate)) assumptions.push(`Loan interest set to ${ans.interest_rate}% (Excel says ${loanRow.annualRate}%).`);
    if (loan.deduction > 0) assumptions.push(`Loan sanctioned ₹${principal.toLocaleString('en-IN')}, ₹${received.toLocaleString('en-IN')} reached the bank; ₹${loan.deduction.toLocaleString('en-IN')} is recorded as ${loan.deduction_reason === 'previous_loan' ? 'used to close the earlier business loan (not an expense)' : 'charges deducted by the lender'}.`);
    if (ans.emi_paid_by) {
      if (!loan.emi_payer_key) warnings.push(`EMI payer "${ans.emi_paid_by}" is not in the Contacts sheet`);
      assumptions.push(`${loan.emis.length} EMI(s) (${loan.emis.map((e: any) => e.due_date).join(', ')}) were paid by ${ans.emi_paid_by} from personal money — LUÉRIST owes it back${ans.emi_reimbursed ? ' (repaid from the bank the same day)' : ' (shown under Reimbursements payable)'}.`);
    }
    if (!loan.lender_key) warnings.push('Loan lender was not found in Contacts');
  }

  // ── packaging purchases ──
  const purchases: any[] = [];
  for (const t of txns.filter((x) => x.Type === 'Packaging Purchase')) {
    const it = parseItems(t.Items) || { name: t.Description, qty: 1, rate: num(t['Amount (₹)']) };
    const prod = prodPlan.find((p) => p.packaging && (norm(p.name) === norm(it.name) || norm(p.variant) === norm(it.name)))
      || prodPlan.find((p) => p.packaging && norm(it.name).includes(norm(p.name)));
    purchases.push({
      txn: t.ID, date: date(t.Date), vendor_key: partyKey(t['Paid to / party']), product_key: prod?.key || null, item: it.name, qty: it.qty, rate: it.rate,
      amount: num(t['Amount (₹)']), mode: t['Payment method'], notes: t.Notes || null, payer_key: partyKey(t['Paid by / handled by']),
    });
    if (!prod) warnings.push(`${t.ID}: no packaging product matches "${it.name}" — a new product will be created`);
  }

  // ── orders ──
  const mfgOrders: any[] = [];
  const printJobs: any[] = [];
  for (const o of orders) {
    const vendor = partyKey(o.vendorId);
    if (o.orderType === 'Manufacturing deal') {
      const [cat, rest] = String(o.title || '').split('·').map((x) => x.trim());
      const shades = parseShades(o.description || o.terms);
      const base = shades.length ? title(cat) : title(rest || cat);
      const lines = (shades.length ? shades : [{ shade: null as any, qty: num(o.qtyOrdered) }]).map((s) => ({
        name: base, shade: s.shade ? title(s.shade) : null, qty: s.qty, rate: num(o.unitRate), category: title(cat),
        sku: `LU-${initials(shades.length ? cat : cat + ' ' + rest)}-${slug(s.shade || rest || cat)}`,
      }));
      const sumQty = lines.reduce((a, l) => a + l.qty, 0);
      if (shades.length && Math.abs(sumQty - num(o.qtyOrdered)) > 0.01) warnings.push(`${o.id}: shade quantities (${sumQty}) differ from the order quantity (${o.qtyOrdered})`);
      mfgOrders.push({ key: o.id, vendor_key: vendor, date: date(o.date), title: o.title, lines, extra: num(o.otherCharges), tax: num(o.taxAmount), notes: [o.notes, o.flags].filter(Boolean).join(' · ') || null, flags: o.flags || null });
      if (o.flags) warnings.push(`${o.id}: ${o.flags}`);
    } else if (o.orderType === 'Print job') {
      const paid = txns.filter((t) => t.Order === o.id && t.Type === 'Printing Payment').reduce((s, t) => s + num(t['Amount (₹)']), 0);
      const delivered = /deliver|complete/i.test(String(o.status || ''));
      const linked = purchases.find((p) => p.vendor_key === vendor && Math.abs(p.qty - num(o.qtyOrdered)) < 0.01);
      printJobs.push({
        key: o.id, vendor_key: vendor, date: date(o.date), title: title(o.title), description: o.description, qty: num(o.qtyOrdered), rate: num(o.unitRate), setup: num(o.otherCharges),
        expected: date(o.expectedDate), delivered, paid, total: delivered && paid ? paid : r2(num(o.qtyOrdered) * num(o.unitRate) + num(o.otherCharges)),
        capitalise_into: delivered && linked ? linked.txn : null, notes: [o.notes, o.flags].filter(Boolean).join(' · ') || null,
      });
      if (delivered && linked) assumptions.push(`${o.id} printing (₹${paid.toLocaleString('en-IN')}, paid) is added to the cost of the ${linked.item} from ${linked.txn}.`);
      if (!delivered) assumptions.push(`${o.id} is still open (${title(o.status)}); ₹${paid.toLocaleString('en-IN')} recorded as an advance against ₹${r2(num(o.qtyOrdered) * num(o.unitRate) + num(o.otherCharges)).toLocaleString('en-IN')}.`);
    } else {
      skipped.push({ id: o.id, what: o.title, reason: `Order type "${o.orderType}" is not imported` });
    }
  }
  if (mfgOrders.length) assumptions.push(`${mfgOrders.length} manufacturing orders are created as "${String(ans.manufacturing_status || 'accepted').replace(/_/g, ' ')}" with nothing delivered yet; containers & printing are marked as supplied by LUÉRIST.`);

  // ── payments & expenses ──
  const mfgPayments: any[] = [];
  const printPayments: any[] = [];
  const expenses: any[] = [];
  const transfers: any[] = [];
  let openingTxn: any = null;
  for (const t of txns) {
    if (skip.has(String(t.ID).toUpperCase())) { skipped.push({ id: t.ID, what: t.Description, reason: 'Skipped as instructed' }); continue; }
    const amount = num(t['Amount (₹)']);
    const payer = partyKey(t['Paid by / handled by']);
    const personal = payer && isTeam(payer) ? payer : null;
    if (t.Type === 'Manufacturing Payment') {
      const ord = mfgOrders.find((o) => o.key === t.Order);
      if (!ord) { warnings.push(`${t.ID}: order ${t.Order} not found — payment skipped`); skipped.push({ id: t.ID, what: t.Description, reason: 'Order not found' }); continue; }
      mfgPayments.push({ txn: t.ID, order_key: ord.key, date: date(t.Date), amount, mode: t['Payment method'], payer_key: personal, notes: t.Notes || null });
    } else if (t.Type === 'Printing Payment') {
      const job = printJobs.find((o) => o.key === t.Order);
      if (!job) { skipped.push({ id: t.ID, what: t.Description, reason: 'Print order not found' }); continue; }
      printPayments.push({ txn: t.ID, order_key: job.key, date: date(t.Date), amount, mode: t['Payment method'], payer_key: personal, notes: t.Notes || null });
    } else if (t.Type === 'Transport Expense' || t.Type === 'Operating Expense' || t.Type === 'Food Expense') {
      const related = String(t.Notes || '').match(/Related to:\s*(.+)/i)?.[1]?.split('\n')[0]?.trim();
      const cat = t.Type === 'Transport Expense' ? 'Transport' : t.Type === 'Food Expense' ? 'Food' : /misc/i.test(String(t.Category)) ? 'Miscellaneous' : String(t.Category || 'Miscellaneous');
      const route = cat === 'Transport' ? String(t.Description || '').split(/\s+-\s+/) : [];
      const e = {
        txn: t.ID, date: date(t.Date), category: cat, title: title(t.Description).slice(0, 140), amount, payer_key: personal, mode: t['Payment method'],
        related_vendor_key: related ? partyKey(related) : null, notes: String(t.Notes || '').replace(/^Old type:.*$/im, '').trim() || null,
        details: cat === 'Transport' ? { pickup: route[0] || null, destination: route[1] || null, transport_type: 'Material Pickup', purpose: route.slice(2).join(' - ') || null } : {},
      };
      if (ans.opening_stock_txn && String(ans.opening_stock_txn).toUpperCase() === String(t.ID).toUpperCase()) openingTxn = e;
      else expenses.push(e);
    } else if (t.Type === 'Trading Deposit') {
      const to = acctKey(t['To account']) || acctKey(t.Description?.replace(/^Trading deposit ·\s*/i, ''));
      if (!to) { warnings.push(`${t.ID}: trading account "${t['To account']}" not found`); continue; }
      transfers.push({ txn: t.ID, date: date(t.Date), to_key: to, amount, notes: t.Notes || null });
    } else if (['Loan Received', 'Loan Repayment', 'Packaging Purchase'].includes(t.Type)) {
      // handled above
    } else {
      skipped.push({ id: t.ID, what: t.Description, reason: `Type "${t.Type}" is not imported automatically` });
    }
  }
  if (openingTxn) {
    const rest = r2(openingTxn.amount - openingValue);
    if (rest < 0) warnings.push(`${openingTxn.txn} (₹${openingTxn.amount}) is less than the opening stock value (₹${openingValue}) — the stock will be valued at the Excel value anyway`);
    assumptions.push(`${openingTxn.txn} ₹${openingTxn.amount.toLocaleString('en-IN')}: ₹${Math.min(openingValue, openingTxn.amount).toLocaleString('en-IN')} bought the opening stock, the remaining ₹${Math.max(rest, 0).toLocaleString('en-IN')} is a ${openingTxn.category} expense.`);
  }
  if (ans.personal_payers_reimbursed) {
    const anyPersonal = [...mfgPayments, ...printPayments, ...expenses, ...(openingTxn ? [openingTxn] : [])].some((x) => x.payer_key);
    if (anyPersonal) assumptions.push('Payments made by team members from their own money are recorded as theirs and then repaid to them from the business bank the same day.');
  }
  const tradingResults = (ans.trading_results || []).map((r) => ({ ...r, account_key: acctKey(r.account) }));
  for (const r of tradingResults) if (!r.account_key) warnings.push(`Trading result: account "${r.account}" not found`);
  const accountExpenses = (ans.account_expenses || []).map((r) => ({ ...r, account_key: acctKey(r.account) }));
  for (const r of accountExpenses) if (!r.account_key) warnings.push(`Expense "${r.title}": account "${r.account}" not found`);
  if (tradingResults.length) assumptions.push(...tradingResults.map((r) => `Trading result on ${r.date} for ${r.account}: profit ₹${Number(r.realized_pl).toLocaleString('en-IN')}${r.charges ? `, charges ₹${Number(r.charges).toLocaleString('en-IN')}` : ''}.`));
  if (accountExpenses.length) assumptions.push(...accountExpenses.map((r) => `${r.title}: ₹${Number(r.amount).toLocaleString('en-IN')} paid from ${r.account} on ${r.date}.`));

  // expected bank movement
  const fromBank = (x: any) => (x.payer_key ? (ans.personal_payers_reimbursed ? x.amount : 0) : x.amount);
  const bankOut = r2(
    purchases.reduce((s, x) => s + fromBank(x), 0) + mfgPayments.reduce((s, x) => s + fromBank(x), 0) + printPayments.reduce((s, x) => s + fromBank(x), 0)
    + expenses.reduce((s, x) => s + fromBank(x), 0) + (openingTxn ? fromBank(openingTxn) : 0) + transfers.reduce((s, x) => s + x.amount, 0)
    + (loan && !loan.emi_payer_key ? loan.emis.reduce((s: number, e: any) => s + e.amount, 0) : 0) + (loan?.emi_payer_key && ans.emi_reimbursed ? loan.emis.reduce((s: number, e: any) => s + e.amount, 0) : 0),
  );
  const bankIn = loan ? loan.received : 0;
  return {
    sha, sheets: Object.fromEntries(Object.entries(wb).map(([k, v]) => [k, v.length])), answers: ans, assumptions, warnings, skipped,
    parties, trading_accounts: tradingAccounts, products: prodPlan, loan, purchases, print_jobs: printJobs, mfg_orders: mfgOrders,
    mfg_payments: mfgPayments, print_payments: printPayments, expenses, opening_txn: openingTxn, opening_value: openingValue, transfers,
    trading_results: tradingResults, account_expenses: accountExpenses,
    totals: { bank_in: bankIn, bank_out: bankOut, bank_net: r2(bankIn - bankOut), emi_owed: loan?.emi_payer_key && !ans.emi_reimbursed ? r2(loan.emis.reduce((s: number, e: any) => s + e.amount, 0)) : 0 },
  };
}

export async function previewImport(ctx: Ctx, buf: Buffer, answers: Answers) {
  if (!ctx.user.is_super_admin) throw bad('Only the Super Admin can import data');
  const ans = { ...importDefaults(), ...clean(answers) };
  const plan = await buildPlan(buf, ans);
  const prior = await previousImport(plan.sha);
  const mfrs = await q<any>(
    `select p.id, p.code, p.name, (select count(*) from purchase_orders po where po.party_id = p.id and po.deleted_at is null) as orders,
       (select count(*) from payments x where x.party_id = p.id and x.status = 'completed') as payments
     from parties p where 'manufacturer' = any(p.categories) and p.deleted_at is null order by p.name`);
  const existing = await one<any>(
    `select (select count(*) from funding_sources where status = 'active') as funding, (select count(*) from expenses where status <> 'cancelled') as expenses,
       (select count(*) from payments where status = 'completed') as payments, (select count(*) from transfers where status = 'completed') as transfers,
       (select count(*) from products) as products, (select count(*) from purchase_orders where deleted_at is null) as orders`);
  const loanParty = plan.loan?.lender_key ? plan.parties.find((p: any) => p.key === plan.loan.lender_key) : null;
  const dupLoan = loanParty ? await one<any>(`select f.code from funding_sources f join parties p on p.id = f.party_id where f.kind = 'loan' and f.status = 'active' and lower(p.name) = lower($1)`, [loanParty.name]) : null;
  if (dupLoan) plan.warnings.push(`A loan from ${loanParty.name} already exists (${dupLoan.code}). The loan and its EMIs will NOT be imported again.`);
  const skus = await q<any>(`select sku from products where sku = any($1)`, [[...plan.products.map((p: any) => p.sku), ...plan.mfg_orders.flatMap((o: any) => o.lines.map((l: any) => l.sku))]]);
  if (skus.length) plan.warnings.push(`${skus.length} product SKU(s) already exist and will be reused: ${skus.map((s) => s.sku).join(', ')}`);
  const steps = [
    ans.delete_manufacturers && mfrs.length ? `Delete ${mfrs.length} existing manufacturer(s) (${mfrs.map((m) => m.name).join(', ')}) and their ${mfrs.reduce((s, m) => s + Number(m.orders), 0)} order(s); linked payments are reversed` : null,
    `${plan.parties.length} contacts (existing ones with the same name / phone / GSTIN are reused)`,
    plan.trading_accounts.length ? `${plan.trading_accounts.length} trading account(s): ${plan.trading_accounts.map((a: any) => a.name).join(', ')}` : null,
    `${plan.products.length + plan.mfg_orders.reduce((s: number, o: any) => s + o.lines.length, 0)} products (${plan.products.length} from Excel + ${plan.mfg_orders.reduce((s: number, o: any) => s + o.lines.length, 0)} finished goods for manufacturing orders)`,
    plan.loan && !dupLoan ? `Loan ${plan.loan.title}: ₹${plan.loan.sanctioned.toLocaleString('en-IN')} @ ${plan.loan.rate}% for ${plan.loan.tenure} months, ${plan.loan.emis.length} EMI(s) paid` : null,
    plan.purchases.length ? `${plan.purchases.length} packaging purchase(s) → supplier order + goods received at ${ans.packaging_location} + bill + payment` : null,
    plan.print_jobs.length ? `${plan.print_jobs.length} printing order(s)` : null,
    plan.mfg_orders.length ? `${plan.mfg_orders.length} manufacturing order(s) with ${plan.mfg_payments.length} payment(s)` : null,
    plan.opening_txn || plan.opening_value ? `Opening stock worth ₹${plan.opening_value.toLocaleString('en-IN')}` : null,
    plan.expenses.length ? `${plan.expenses.length} expense(s)` : null,
    plan.transfers.length ? `${plan.transfers.length} transfer(s) to trading accounts` : null,
    plan.trading_results.length ? `${plan.trading_results.length} trading result(s)` : null,
    plan.account_expenses.length ? `${plan.account_expenses.length} expense(s) paid from trading accounts` : null,
  ].filter(Boolean);
  return {
    file: { sha: plan.sha.slice(0, 12), sheets: plan.sheets }, already_imported: prior, answers: ans, steps, assumptions: plan.assumptions, warnings: plan.warnings, skipped: plan.skipped,
    existing: { manufacturers: mfrs, counts: existing }, totals: plan.totals, duplicate_loan: dupLoan?.code || null,
    detail: {
      orders: plan.mfg_orders.map((o: any) => ({ key: o.key, title: o.title, date: o.date, lines: o.lines, extra: o.extra, total: r2(o.lines.reduce((s: number, l: any) => s + l.qty * l.rate, 0) + o.extra),
        paid: r2(plan.mfg_payments.filter((p: any) => p.order_key === o.key).reduce((s: number, p: any) => s + p.amount, 0)) })),
      purchases: plan.purchases, print_jobs: plan.print_jobs, expenses: plan.expenses, transfers: plan.transfers,
    },
  };
}

function clean(a: any): Answers {
  const o: any = {};
  for (const [k, v] of Object.entries(a || {})) if (v !== undefined && v !== '') o[k] = v;
  return o;
}

async function previousImport(sha: string) {
  const log = (await getSetting<any[]>('import_log').catch(() => null)) || [];
  return (Array.isArray(log) ? log : []).find((x) => x.sha === sha) || null;
}

// ───────────── run ─────────────

export async function runImport(ctx: Ctx, buf: Buffer, answers: Answers, opts: { allow_repeat?: boolean } = {}) {
  if (!ctx.user.is_super_admin) throw bad('Only the Super Admin can import data');
  const ans = { ...importDefaults(), ...clean(answers) };
  const plan = await buildPlan(buf, ans);
  const prior = await previousImport(plan.sha);
  if (prior && !opts.allow_repeat) throw bad(`This file was already imported on ${String(prior.at).slice(0, 10)}. Importing again would double every entry.`);
  const sctx: Ctx = ctx;
  const log: string[] = [];
  const result = await sharedTx(async (c) => {
    // 0. remove manufacturers entered by hand (and their orders)
    if (ans.delete_manufacturers) {
      const mfrs = await q<any>(`select id, name from parties where 'manufacturer' = any(categories) and deleted_at is null`, [], c);
      for (const m of mfrs) {
        const r = await P.deleteParty(sctx, m.id, { force: true, reason: 'Replaced by Excel import' });
        log.push(`Deleted manufacturer ${m.name} (${r.mode}${r.orders.length ? `, ${r.orders.length} order(s)` : ''})`);
      }
    }
    const bank = await one<any>(`select * from accounts where code = $1 and is_money`, [ans.bank_account_code || '1000'], c);
    if (!bank) throw bad(`Bank account ${ans.bank_account_code} not found`);
    const loc = async (name: string) => {
      const l = await one<any>(`select id from locations where lower(name) = lower($1)`, [name], c);
      if (!l) throw bad(`Location "${name}" not found`);
      return l.id;
    };
    const packLoc = await loc(ans.packaging_location || 'Manufacturer Location');
    const openLoc = await loc(ans.opening_stock_location || 'Main Warehouse');

    // 1. contacts
    const pid: Record<string, number> = {};
    for (const p of plan.parties) {
      const ex = await one<any>(
        `select * from parties where deleted_at is null and (lower(name) = lower($1) or ($2::text is not null and replace(coalesce(phone,''),' ','') = $2) or ($3::text is not null and upper(coalesce(gstin,'')) = upper($3))) order by id limit 1`,
        [p.name, p.phone ? String(p.phone).replace(/\s/g, '') : null, p.gstin], c);
      if (ex) {
        const cats = Array.from(new Set([...ex.categories, ...p.categories]));
        await c.query(`update parties set categories = $2, mfr_status = coalesce(mfr_status, $3), supplier_status = coalesce(supplier_status, $4),
          gstin = coalesce(gstin, $5), address = coalesce(address, $6), city = coalesce(city, $7), state = coalesce(state, $8), contact_person = coalesce(contact_person, $9), phone = coalesce(phone, $10) where id = $1`,
          [ex.id, cats, p.mfr_status || null, p.supplier_status || null, p.gstin, p.address, p.city, p.state, p.contact_person, p.phone]);
        pid[p.key] = ex.id;
        log.push(`Contact reused: ${ex.name} (${ex.code})`);
      } else {
        const row = await P.createParty(sctx, { ...p, force: true }, c);
        pid[p.key] = row.id;
        log.push(`Contact created: ${row.name} (${row.code})`);
      }
    }
    const party = (k: string | null) => (k ? pid[k] || null : null);

    // 2. trading accounts
    const aid: Record<string, number> = {};
    for (const a of plan.trading_accounts) {
      const ex = await one<any>(`select id from accounts where is_money and lower(name) = lower($1)`, [a.name], c);
      if (ex) aid[a.key] = ex.id;
      else {
        const row = await M.createMoneyAccount(sctx, { name: a.name, subtype: 'trading', platform: String(a.details || '').replace(/^Broker:\s*/i, '') || null, description: a.holder ? `Holder: ${a.holder}` : null });
        aid[a.key] = row.id;
        log.push(`Trading account created: ${row.name}`);
      }
    }

    // 3. products
    const prod: Record<string, number> = {};
    const ensureProduct = async (p: any) => {
      const ex = await one<any>(`select id from products where upper(sku) = upper($1)`, [p.sku], c);
      if (ex) return { id: ex.id, existed: true };
      const row = await I.saveProduct(sctx, {
        sku: p.sku, name: p.name, category: p.category, variant: p.variant || null, shade: p.shade || null, unit: p.unit || 'pcs', base_cost: p.base_cost || 0,
        selling_price: p.selling_price || 0, mrp: p.selling_price || 0, gst_rate: p.gst_rate ?? 18, reorder_level: p.reorder_level || 0, status: 'active', notes: p.notes || null,
        manufacturer_id: p.manufacturer_id || null,
      });
      return { id: row.id, existed: false };
    };
    const existedStock = new Set<string>();
    for (const p of plan.products) {
      const r = await ensureProduct(p);
      prod[p.key] = r.id;
      if (r.existed) {
        const s = await one<any>(`select coalesce(sum(qty),0) as q from stock_balances where product_id = $1`, [r.id], c);
        if (Number(s.q) > 0) existedStock.add(p.key);
      }
    }

    // 4. loan
    let loanId: number | null = null;
    if (plan.loan) {
      const lp = party(plan.loan.lender_key);
      const dup = lp ? await one<any>(`select id, code from funding_sources where kind = 'loan' and status = 'active' and party_id = $1`, [lp], c) : null;
      if (dup) log.push(`Loan skipped — already exists as ${dup.code}`);
      else {
        const L = plan.loan;
        const f = await F.createFunding(sctx, {
          kind: 'loan', party_id: lp, title: L.title, taken_by: L.taken_by, amount: L.received, sanctioned_amount: L.sanctioned, received_date: L.date, receiving_account_id: bank.id,
          interest_rate: L.rate, tenure_months: L.tenure, first_emi_date: L.first_emi, due_day: L.due_day, emi_amount: L.emi_amount, emi_frequency: 'monthly',
          deduction_reason: L.deduction_reason, deduction_note: L.deduction_note, loan_type: 'Business loan', purpose: 'Business funding', notes: L.notes,
        });
        loanId = f.id;
        log.push(`Loan ${f.code} created`);
        const payer = party(L.emi_payer_key);
        for (const e of L.emis) {
          const s = await one<any>(`select id, emi from loan_schedule where funding_id = $1 and due_date = $2`, [f.id, e.due_date], c)
            || await one<any>(`select id, emi from loan_schedule where funding_id = $1 and status <> 'paid' order by installment_no limit 1`, [f.id], c);
          const amt = e.amount || Number(s?.emi);
          const r = await F.repayFunding(sctx, f.id, payer
            ? { pay_date: e.due_date, amount: amt, schedule_id: s?.id, paid_personally_by: payer, notes: 'Imported — paid from personal money' }
            : { pay_date: e.due_date, amount: amt, schedule_id: s?.id, paid_from_account_id: bank.id, notes: 'Imported' });
          if (payer && ans.emi_reimbursed) await Pay.createPayment(sctx, { direction: 'out', against_type: 'reimbursement', party_id: payer, account_id: bank.id, amount: amt, pay_date: e.due_date, purpose: `EMI ${e.due_date} repaid` }, { skipApproval: true });
          log.push(`EMI ${e.due_date} recorded (${r.code})`);
        }
      }
    }

    // helpers
    const setPOStatus = async (id: number, status: string, note: string) => {
      await c.query(`update purchase_orders set status = $2 where id = $1`, [id, status]);
      await c.query(`insert into po_status_history(po_id, status, note, by_user, by_name) values ($1,$2,$3,$4,$5)`, [id, status, note, sctx.user.id, sctx.user.full_name]);
    };
    const reimbursements: Record<string, number> = {};
    const payPersonallyOrBank = async (b: any, payer: number | null) => {
      const pay = await Pay.createPayment(sctx, payer ? { ...b, source: 'personal', paid_personally_by: payer } : { ...b, account_id: bank.id }, { skipApproval: true });
      if (payer && ans.personal_payers_reimbursed) {
        const k = `${payer}|${b.pay_date}`;
        reimbursements[k] = r2((reimbursements[k] || 0) + Number(b.amount));
      }
      return pay;
    };

    // 5. packaging purchases
    const purchasePO: Record<string, { po: number; product: number; grn_batch?: number; qty: number; rate: number }> = {};
    for (const p of plan.purchases) {
      const vendor = party(p.vendor_key);
      if (!vendor) throw bad(`${p.txn}: supplier not found`);
      let productId = p.product_key ? prod[p.product_key] : null;
      if (!productId) productId = (await ensureProduct({ sku: `PKG-${slug(p.item, 14)}`, name: title(p.item), category: 'Packaging', base_cost: p.rate })).id;
      const po = await PO.createPO(sctx, {
        order_type: 'supply', party_id: vendor, order_date: p.date, approve_now: true, delivery_location: ans.packaging_location,
        items: [{ product_id: productId, product_name: title(p.item), unit: 'pcs', quantity: p.qty, unit_price: p.rate }],
        notes: `Imported from old app (${p.txn})${p.notes ? ' · ' + p.notes : ''}`, payment_terms: 'Paid in full',
      });
      await setPOStatus(po.id, 'dispatched', 'Imported');
      const item = await one<any>(`select id from po_items where po_id = $1`, [po.id], c);
      const g = await PO.createGRN(sctx, { po_id: po.id, receiving_date: p.date, location_id: packLoc, received_by: 'Imported', notes: `Sent for filling · ${p.txn}`,
        items: [{ po_item_id: item.id, product_id: productId, dispatched_qty: p.qty, received_qty: p.qty, accepted_qty: p.qty }] });
      await PO.createPurchaseBill(sctx, { po_id: po.id, bill_no: `OLD-${p.txn}`, bill_date: p.date, goods_value: r2(p.qty * p.rate), notes: 'Vendor bill number not recorded in the old app' });
      await payPersonallyOrBank({ direction: 'out', against_type: 'purchase_order', against_id: po.id, amount: p.amount, pay_date: p.date, mode: p.mode, purpose: `${po.code} · ${title(p.item)}`, notes: p.notes }, party(p.payer_key));
      await setPOStatus(po.id, 'completed', 'Imported — received, billed and paid');
      const batch = await one<any>(`select batch_id from grn_items where grn_id = $1`, [g.id], c);
      purchasePO[p.txn] = { po: po.id, product: productId, grn_batch: batch?.batch_id, qty: p.qty, rate: p.rate };
      log.push(`Packaging order ${po.code}: ${p.qty} × ${title(p.item)}`);
    }

    // 6. printing orders
    const printPO: Record<string, number> = {};
    for (const j of plan.print_jobs) {
      const vendor = party(j.vendor_key);
      if (!vendor) throw bad(`${j.key}: printer not found`);
      const items = j.delivered
        ? [{ product_name: `Printing – ${j.title}`, unit: 'lot', quantity: 1, unit_price: j.total, description: j.description }]
        : [{ product_name: `Printing – ${j.title}`, unit: 'pcs', quantity: j.qty, unit_price: j.rate, description: j.description }];
      const po = await PO.createPO(sctx, {
        order_type: 'supply', party_id: vendor, order_date: j.date, approve_now: true, expected_delivery: j.expected, items,
        extra_charges: !j.delivered && j.setup ? [{ label: 'Setup / screen charges', amount: j.setup }] : [], notes: `Imported from old app (${j.key})${j.notes ? ' · ' + j.notes : ''}`,
      });
      printPO[j.key] = po.id;
      if (j.delivered) {
        await setPOStatus(po.id, 'delivered', 'Imported — printing done');
        await PO.createPurchaseBill(sctx, { po_id: po.id, bill_no: `OLD-${j.key}`, bill_date: j.date, other_charges: j.total, notes: 'Printing cost added to the container stock value' });
        const target = j.capitalise_into ? purchasePO[j.capitalise_into] : null;
        if (target?.grn_batch) {
          const unit = Math.round(((target.qty * target.rate + j.total) / target.qty) * 10000) / 10000;
          await c.query(`update batches set unit_cost = $2 where id = $1`, [target.grn_batch, unit]);
          await c.query(`update stock_movements set unit_cost = $2 where batch_id = $1 and movement_type = 'purchase_receipt'`, [target.grn_batch, unit]);
          await c.query(`update products set base_cost = $2 where id = $1`, [target.product, unit]);
          log.push(`Printing ${j.key} added to container cost → ₹${unit}/unit`);
        }
      } else {
        await setPOStatus(po.id, 'accepted', 'Imported — work in progress');
      }
      log.push(`Printing order ${po.code}`);
    }
    for (const p of plan.print_payments) {
      const po = printPO[p.order_key];
      await payPersonallyOrBank({ direction: 'out', against_type: 'purchase_order', against_id: po, amount: p.amount, pay_date: p.date, mode: p.mode, purpose: `Printing ${p.order_key}`, notes: p.notes, allow_overpayment: true }, party(p.payer_key));
    }
    for (const j of plan.print_jobs.filter((x: any) => x.delivered)) await setPOStatus(printPO[j.key], 'completed', 'Imported — billed and paid');

    // 7. manufacturing orders
    const mfgPO: Record<string, number> = {};
    const MATERIALS = [['Product Formula', 'manufacturer'], ['Raw Materials', 'manufacturer'], ['Product Filling', 'manufacturer'], ['Batch Coding', 'manufacturer'], ['Sealing', 'manufacturer'],
      ['Containers', plan.purchases.length ? 'luerist' : 'manufacturer'], ['Screen Printing', plan.print_jobs.length ? 'luerist' : 'not_required']];
    for (const o of plan.mfg_orders) {
      const maker = party(o.vendor_key);
      if (!maker) throw bad(`${o.key}: manufacturer not found`);
      const items: any[] = [];
      for (const l of o.lines) {
        const r = await ensureProduct({ sku: l.sku, name: l.name, shade: l.shade, category: l.category, base_cost: l.rate, gst_rate: ans.product_gst_rate ?? 18, manufacturer_id: maker, notes: `Made by manufacturer · ${o.key}` });
        items.push({ product_id: r.id, product_name: l.name, shade: l.shade, sku: l.sku, category: l.category, unit: 'pcs', quantity: l.qty, unit_price: l.rate, cost_parts: { manufacturing: l.rate } });
      }
      const po = await PO.createPO(sctx, {
        order_type: 'manufacturing', party_id: maker, order_date: o.date, approve_now: true, items, gst_applicable: o.tax > 0, gst_rate: 0,
        extra_charges: o.extra ? [{ label: 'Additional charges (as agreed)', amount: o.extra }] : [], materials: MATERIALS.map(([material, provider]) => ({ material, provider })),
        notes: `Imported from old app (${o.key})${o.notes ? ' · ' + o.notes : ''}`, delivery_location: ans.opening_stock_location,
      });
      mfgPO[o.key] = po.id;
      await setPOStatus(po.id, ans.manufacturing_status || 'accepted', 'Imported — nothing delivered yet');
      log.push(`Manufacturing order ${po.code}: ${o.title}`);
    }
    for (const p of plan.mfg_payments) {
      await payPersonallyOrBank({ direction: 'out', against_type: 'purchase_order', against_id: mfgPO[p.order_key], amount: p.amount, pay_date: p.date, mode: p.mode, purpose: `Advance ${p.txn}`, notes: p.notes, allow_overpayment: true }, party(p.payer_key));
    }

    // 8. opening stock (+ the payment that bought it)
    const stockLines: { product: number; qty: number; cost: number; key: string }[] = [];
    for (const p of plan.products.filter((x: any) => x.opening_qty > 0)) {
      if (existedStock.has(p.key)) { log.push(`Opening stock skipped for ${p.sku} (already has stock)`); continue; }
      stockLines.push({ product: prod[p.key], qty: p.opening_qty, cost: Math.round((p.opening_value / p.opening_qty) * 10000) / 10000, key: p.key });
    }
    const stockValue = r2(stockLines.reduce((s, l) => s + l.qty * l.cost, 0));
    if (stockLines.length) {
      const ot = plan.opening_txn;
      const payer = ot ? party(ot.payer_key) : null;
      const d = ot?.date || today();
      const moves: number[] = [];
      for (const l of stockLines) {
        const bt = await one<any>(`insert into batches(product_id, batch_no, unit_cost, received_date) values ($1,'OPENING',$2,$3) on conflict (product_id, batch_no) do update set unit_cost = excluded.unit_cost returning id`, [l.product, l.cost, d], c);
        const m = await I.addMovement(c, sctx, { date: d, product_id: l.product, batch_id: bt.id, to: openLoc, qty: l.qty, type: 'opening_stock', unit_cost: l.cost, ref_module: 'import', reason: ot ? `Bought with ${ot.txn}` : 'Opening stock (import)' });
        moves.push(m.id);
      }
      const credit = ot ? (payer ? { account_id: await acct('reimb_payable', c), party_id: payer, memo: 'Bought from personal money' } : { account_id: bank.id }) : { account_id: await acct('opening_equity', c) };
      const je = await post(c, sctx, { date: d, narration: `Opening stock — ${stockLines.length} products${ot ? ` (bought with ${ot.txn})` : ''}`, module: 'inventory', type: 'opening_stock', id: plan.sha.slice(0, 12),
        lines: [{ account_id: await acct('inventory', c), debit: stockValue }, { ...credit, credit: stockValue }] });
      await c.query(`update stock_movements set journal_entry_id = $2 where id = any($1)`, [moves, je.id]);
      if (ot && payer && ans.personal_payers_reimbursed) reimbursements[`${payer}|${d}`] = r2((reimbursements[`${payer}|${d}`] || 0) + stockValue);
      log.push(`Opening stock ₹${stockValue} at ${ans.opening_stock_location}`);
      if (ot) {
        const rest = r2(ot.amount - stockValue);
        if (rest > 0) plan.expenses.unshift({ ...ot, amount: rest, title: `${ot.title} (other than stock)`.slice(0, 140) });
      }
    } else if (plan.opening_txn) plan.expenses.unshift(plan.opening_txn);

    // 9. expenses
    for (const e of plan.expenses) {
      const payer = party(e.payer_key);
      const relatedPO = e.related_vendor_key
        ? await one<any>(`select id, code from purchase_orders where party_id = $1 and deleted_at is null order by order_date, id limit 1`, [party(e.related_vendor_key)], c)
        : null;
      const row = await E.createExpense(sctx, {
        category: e.category, title: e.title, expense_date: e.date, amount: e.amount, approve_now: true, notes: [e.notes, `Imported (${e.txn})`].filter(Boolean).join(' · '),
        pay_mode: payer ? 'personal' : 'paid', paid_personally_by: payer, paid_from_account_id: payer ? null : bank.id, details: { ...e.details, payment_mode: e.mode },
        purchase_order_id: relatedPO?.id || null, related_module: relatedPO ? 'purchase_orders' : null, related_id: relatedPO?.id || null, related_label: relatedPO?.code || null,
      });
      if (payer && ans.personal_payers_reimbursed) reimbursements[`${payer}|${e.date}`] = r2((reimbursements[`${payer}|${e.date}`] || 0) + e.amount);
      log.push(`Expense ${row.code}: ${e.title}`);
    }

    // 10. repay team members from the bank
    for (const [k, amt] of Object.entries(reimbursements)) {
      const [p, d] = k.split('|');
      const pay = await Pay.createPayment(sctx, { direction: 'out', against_type: 'reimbursement', party_id: Number(p), account_id: bank.id, amount: amt, pay_date: d, mode: 'Bank transfer', purpose: 'Repaid money spent for the business (import)' }, { skipApproval: true });
      log.push(`Reimbursed ₹${amt} (${pay.code})`);
    }

    // 11. trading
    for (const t of plan.transfers) {
      const tr = await M.createTransfer(sctx, { from_account_id: bank.id, to_account_id: aid[t.to_key], amount: t.amount, transfer_date: t.date, purpose: 'Trading deposit', notes: t.notes ? `${t.notes} · Imported (${t.txn})` : `Imported (${t.txn})`, mode: 'Bank transfer' }, { approveNow: true });
      log.push(`Transfer ${tr.code} → trading ₹${t.amount}`);
    }
    for (const r of plan.trading_results) {
      if (!r.account_key) continue;
      await M.createTradingEntry(sctx, { account_id: aid[r.account_key], entry_date: r.date, realized_pl: r.realized_pl, charges: r.charges || 0, notes: r.note || 'Imported (owner answer)' });
      log.push(`Trading result ${r.date}: ₹${r.realized_pl}`);
    }
    for (const x of plan.account_expenses) {
      if (!x.account_key) continue;
      const row = await E.createExpense(sctx, { category: x.category, title: x.title, expense_date: x.date, amount: x.amount, approve_now: true, pay_mode: 'paid', paid_from_account_id: aid[x.account_key], notes: x.note || 'Imported (owner answer)' });
      log.push(`Expense ${row.code}: ${x.title}`);
    }

    // 12. remember this file
    const prev = (await getSetting<any[]>('import_log').catch(() => null)) || [];
    const entry = { sha: plan.sha, at: new Date().toISOString(), by: sctx.user.full_name, steps: log.length };
    await c.query(`insert into settings(key, value) values ('import_log', $1) on conflict (key) do update set value = $1`, [JSON.stringify([...(Array.isArray(prev) ? prev : []), entry])]);
    await audit(sctx, 'import', 'settings', 'import', plan.sha.slice(0, 12), null, { steps: log.length, answers: ans }, 'Excel import from old app', c);
    return { ok: true, log, loan_id: loanId };
  });
  return result;
}
