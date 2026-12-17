import { NextRequest, NextResponse } from 'next/server';
import * as BULK from './services/bulk';
import * as CST from './services/costing';
import * as PK from './services/pack';
import { HttpError, dbConfigured, q, one } from './db';
import { COOKIE, Ctx, loadCtx, can, need, hashPassword, passwordPolicy, audit } from './auth';
import { migrationStatus, runMigrations, getSetting, EXPENSE_CATEGORIES } from './setup';
import { refreshAlerts } from './notify';
import { listApprovals, decide } from './approvals';
import * as A from './services/admin';
import * as P from './services/parties';
import * as M from './services/money';
import * as F from './services/funding';
import * as Pay from './services/payments';
import * as E from './services/expenses';
import * as I from './services/inventory';
import * as PO from './services/purchasing';
import * as S from './services/sales';
import * as R from './services/reports';
import * as X from './services/misc';
import * as REC from './services/records';
import * as HR from './services/hr';
import * as GEO from './services/geo';
import * as IMP from './services/importer';
import * as SA from './services/superadmin';
import { MODULE_DEFS } from './modulesConfig';
import { renderDocument } from './pdf';
import { exportData } from './export';
import { saveUpload, readFile, filesMeta } from './files';

type H = (a: { ctx: Ctx; p: Record<string, string>; b: any; qs: any; req: NextRequest }) => Promise<any>;
type Route = { m: string; path: string; h: H; pub?: boolean; raw?: boolean };
const routes: Route[] = [];
const r = (m: string, path: string, h: H, o: Partial<Route> = {}) => routes.push({ m, path, h, ...o });
const id = (p: any) => Number(p.id);

// ── auth & setup ──
r('GET', 'health', async () => ({ ok: true, db: dbConfigured() }), { pub: true });
r('GET', 'auth/me', async ({ ctx }) => {
  const perms: Record<string, string[]> = {};
  for (const [k, v] of Object.entries(ctx.perms)) perms[k] = Array.from(v);
  const biz = await getSetting<any>('business');
  return { user: ctx.user, roles: ctx.roles, perms, portal: ctx.portal, business: { name: biz.name, gstin: biz.gstin, website: biz.website, instagram: biz.instagram } };
});
r('POST', 'auth/logout', async ({ ctx }) => { await A.logout(ctx); return { ok: true }; });
r('POST', 'auth/change-password', async ({ ctx, b }) => A.changePassword(ctx, b));
r('POST', 'auth/2fa/setup', async ({ ctx }) => A.setup2fa(ctx));
r('POST', 'auth/2fa/enable', async ({ ctx, b }) => A.enable2fa(ctx, b.code));
r('POST', 'auth/2fa/disable', async ({ ctx, b }) => A.disable2fa(ctx, b.password));
r('GET', 'auth/login-history', async ({ ctx, qs }) => A.loginHistory(ctx, qs));

// ── Super Admin: edit / delete anything (registered first so they win over generic ":action" routes) ──
r('POST', 'payments/:id/edit', async ({ ctx, p, b }) => SA.editPayment(ctx, id(p), b));
r('POST', 'payments/:id/delete', async ({ ctx, p, b }) => SA.deletePayment(ctx, id(p), b));
r('POST', 'expenses/:id/edit', async ({ ctx, p, b }) => SA.editApprovedExpense(ctx, id(p), b));
r('POST', 'expenses/:id/delete', async ({ ctx, p, b }) => SA.deleteExpense(ctx, id(p), b));
r('POST', 'transfers/:id/edit', async ({ ctx, p, b }) => SA.editTransfer(ctx, id(p), b));
r('POST', 'transfers/:id/delete', async ({ ctx, p, b }) => SA.deleteTransfer(ctx, id(p), b));
r('POST', 'trading/entries/:id/edit', async ({ ctx, p, b }) => SA.editTradingEntry(ctx, id(p), b));
r('POST', 'trading/entries/:id/delete', async ({ ctx, p, b }) => SA.deleteTradingEntry(ctx, id(p), b));
r('POST', 'funding/repayments/:id/edit', async ({ ctx, p, b }) => SA.editRepayment(ctx, id(p), b));
r('POST', 'funding/repayments/:id/delete', async ({ ctx, p, b }) => SA.deleteRepayment(ctx, id(p), b));
r('POST', 'funding/:id/edit', async ({ ctx, p, b }) => SA.editFunding(ctx, id(p), b));
r('POST', 'funding/:id/delete', async ({ ctx, p, b }) => SA.deleteFunding(ctx, id(p), b));
r('POST', 'sales/:id/edit', async ({ ctx, p, b }) => SA.editSale(ctx, id(p), b));
r('POST', 'sales/:id/delete', async ({ ctx, p, b }) => SA.deleteSale(ctx, id(p), b));
r('POST', 'grns/:id/edit', async ({ ctx, p, b }) => SA.editGRN(ctx, id(p), b));
r('POST', 'grns/:id/delete', async ({ ctx, p, b }) => SA.deleteGRN(ctx, id(p), b));
r('POST', 'purchase-bills/:id/edit', async ({ ctx, p, b }) => SA.editBill(ctx, id(p), b));
r('POST', 'purchase-bills/:id/delete', async ({ ctx, p, b }) => SA.deleteBill(ctx, id(p), b));
r('POST', 'stock/movements/:id/delete', async ({ ctx, p, b }) => SA.deleteMovement(ctx, id(p), b));
r('POST', 'products/:id/delete', async ({ ctx, p, b }) => SA.deleteProduct(ctx, id(p), b));
r('POST', 'accounts/:id/delete', async ({ ctx, p, b }) => SA.deleteMoneyAccount(ctx, id(p), b));
r('POST', 'locations/:id/delete', async ({ ctx, p, b }) => SA.deleteLocation(ctx, id(p), b));
r('POST', 'hr/employees/:id/delete', async ({ ctx, p, b }) => SA.deleteEmployee(ctx, id(p), b));
r('POST', 'hr/leaves/:id/delete', async ({ ctx, p, b }) => SA.deleteLeave(ctx, id(p), b));
r('POST', 'users/:id/delete', async ({ ctx, p, b }) => SA.deleteUser(ctx, id(p), b));
r('POST', 'settings/reset-data', async ({ ctx, b }) => SA.resetAllData(ctx, b));

// ── workspace ──
r('GET', 'dashboard', async ({ ctx, qs }) => { refreshAlerts().catch(() => {}); return R.dashboard(ctx, qs); });
r('GET', 'search', async ({ ctx, qs }) => X.globalSearch(ctx, qs.q));
r('GET', 'lookups', async ({ ctx }) => {
  const out: any = {};
  const staff = ctx.portal === 'staff';
  if (!staff) return out;
  out.money_accounts = await q(`select id, code, name, subtype, party_id from accounts where is_money and active order by subtype, name`);
  out.locations = await q(`select id, name, type, party_id from locations where active order by type, name`);
  out.parties = await q(`select id, code, name, categories, phone, gstin, mfr_status, supplier_status from parties where status <> 'inactive' order by name`);
  out.products = await q(`select id, sku, name, category, variant, shade, size, unit, selling_price, mrp, gst_rate, base_cost, max_discount, status from products where deleted_at is null order by name, shade`);
  out.expense_categories = (await getSetting<any[]>('expense_categories')) || EXPENSE_CATEGORIES;
  out.roles = await q(`select key, name, portal from roles order by id`);
  if (can(ctx, 'ledger', 'view') || can(ctx, 'ledger', 'create')) out.accounts = await q(`select id, code, name, type, subtype, is_money from accounts where active order by code`);
  out.users = await q(`select id, full_name from users where status = 'active' order by full_name`);
  out.business = await getSetting('business');
  return out;
});

// ── approvals & notifications ──
r('GET', 'approvals', async ({ ctx, qs }) => listApprovals(ctx, qs.status || 'pending'));
r('GET', 'approvals/:id', async ({ ctx, p }) => {
  const a = await one<any>(`select a.*, u.full_name as requested_by_name, d.full_name as approver_name from approvals a left join users u on u.id = a.requested_by left join users d on d.id = a.approver_id where a.id = $1`, [id(p)]);
  if (!a) throw new HttpError(404, 'Not found');
  const list = await listApprovals(ctx, 'all');
  const mine = list.find((x) => x.id === a.id);
  if (!mine) throw new HttpError(403, 'Not allowed');
  let record: any = null;
  try {
    if (a.record_type === 'purchase_order') record = await PO.getPO(ctx, a.record_id);
    else if (a.record_type === 'payment') record = await Pay.getPayment(ctx, a.record_id);
    else if (a.record_type === 'expense') record = await E.getExpense(ctx, a.record_id);
    else if (a.record_type === 'transfer') record = await one(`select t.*, fa.name as from_name, ta.name as to_name from transfers t join accounts fa on fa.id = t.from_account_id join accounts ta on ta.id = t.to_account_id where t.id = $1`, [a.record_id]);
    else if (a.record_type === 'stock_movement') record = await one(`select m.*, p.name, p.sku, fl.name as from_name, tl.name as to_name, bt.batch_no from stock_movements m join products p on p.id = m.product_id left join locations fl on fl.id = m.from_location_id left join locations tl on tl.id = m.to_location_id left join batches bt on bt.id = m.batch_id where m.id = $1`, [a.record_id]);
    else if (a.record_type === 'po_change') {
      const cr = await one<any>(`select * from po_change_requests where id = $1`, [a.record_id]);
      record = { change: cr, order: cr ? await PO.getPO(ctx, cr.po_id) : null };
    } else if (a.record_type === 'party') record = await one(`select p.name, p.code, a.id as wallet_id, coalesce((select sum(debit-credit) from journal_lines l where l.account_id = a.id),0) as balance from parties p left join accounts a on a.party_id = p.id and a.subtype='wallet' where p.id = $1`, [a.record_id]);
    else if (a.record_type === 'manual_journal') {
      const lines = a.payload?.lines || [];
      const accts = await q<any>(`select id, code, name from accounts where id = any($1)`, [lines.map((l: any) => l.account_id)]);
      record = { ...a.payload, lines: lines.map((l: any) => ({ ...l, account: accts.find((x) => x.id === l.account_id) })) };
    }
  } catch (e: any) {
    record = { error: e.message };
  }
  return { ...mine, record, files: await filesMeta(a.documents || []) };
});
r('POST', 'approvals/:id/:decision', async ({ ctx, p, b }) => decide(ctx, id(p), p.decision, b.note || '', b));
r('GET', 'notifications', async ({ ctx, qs }) => { refreshAlerts().catch(() => {}); return X.listNotifications(ctx, qs); });
r('POST', 'notifications/:id/:action', async ({ ctx, p, b }) => X.notificationAction(ctx, p.id === 'all' ? 'all' : id(p), p.action, b));

// ── contacts ──
r('GET', 'parties', async ({ ctx, qs }) => P.listParties(ctx, qs));
r('POST', 'parties', async ({ ctx, b }) => P.createParty(ctx, b));
r('GET', 'parties/:id', async ({ ctx, p }) => P.getParty(ctx, id(p)));
r('PATCH', 'parties/:id', async ({ ctx, p, b }) => P.updateParty(ctx, id(p), b));
r('POST', 'parties/:id/portal-user', async ({ ctx, p, b }) => P.createPortalUser(ctx, id(p), b));
r('POST', 'parties/:id/delete', async ({ ctx, p, b }) => P.deleteParty(ctx, id(p), b));

// ── money ──
r('GET', 'accounts', async ({ ctx, qs }) => { if (!can(ctx, 'accounts', 'view') && !can(ctx, 'payments', 'view') && !can(ctx, 'transfers', 'view')) need(ctx, 'accounts', 'view'); return M.listMoneyAccounts(ctx, { includeInactive: qs.all === '1' }); });
r('POST', 'accounts', async ({ ctx, b }) => M.createMoneyAccount(ctx, b));
r('PATCH', 'accounts/:id', async ({ ctx, p, b }) => M.updateMoneyAccount(ctx, id(p), b));
r('GET', 'accounts/:id/statement', async ({ ctx, p, qs }) => M.accountStatement(ctx, id(p), qs));
r('GET', 'transfers', async ({ ctx, qs }) => M.listTransfers(ctx, qs));
r('POST', 'transfers', async ({ ctx, b }) => M.createTransfer(ctx, b));
r('POST', 'transfers/:id/submit', async ({ ctx, p }) => M.submitTransfer(ctx, id(p)));
r('POST', 'transfers/:id/:action', async ({ ctx, p, b }) => M.transferAction(ctx, id(p), p.action, b));
r('GET', 'funding', async ({ ctx, qs }) => F.listFunding(ctx, qs));
r('POST', 'funding', async ({ ctx, b }) => F.createFunding(ctx, b));
r('POST', 'funding/preview-schedule', async ({ b }) => {
  const freq = ({ monthly: 1, quarterly: 3, half_yearly: 6, yearly: 12 } as any)[b.emi_frequency || 'monthly'] || 1;
  return F.buildSchedule({ principal: Number(b.sanctioned_amount || b.amount), annualRate: Number(b.interest_rate || 0), tenureMonths: Number(b.tenure_months), freqMonths: freq, firstDue: b.first_emi_date, emi: Number(b.emi_amount || 0) || undefined, dueDay: Number(b.due_day || 0) || undefined, rule: b.due_rule });
});
r('GET', 'funding/:id', async ({ ctx, p }) => F.getFunding(ctx, id(p)));
r('POST', 'funding/:id/repay', async ({ ctx, p, b }) => F.repayFunding(ctx, id(p), b));
r('POST', 'funding/:id/cancel', async ({ ctx, p, b }) => F.cancelFunding(ctx, id(p), b.reason));
r('POST', 'funding/repayments/:id/reverse', async ({ ctx, p, b }) => F.reverseRepayment(ctx, id(p), b.reason));
r('GET', 'trading', async ({ ctx, qs }) => M.tradingOverview(ctx, qs));
r('POST', 'trading/entries', async ({ ctx, b }) => M.createTradingEntry(ctx, b));
r('POST', 'trading/entries/:id/reverse', async ({ ctx, p, b }) => M.reverseTradingEntry(ctx, id(p), b.reason));
r('GET', 'wallets', async ({ ctx }) => X.walletsOverview(ctx));
r('GET', 'payments', async ({ ctx, qs }) => Pay.listPayments(ctx, qs));
r('POST', 'payments', async ({ ctx, b }) => Pay.createPayment(ctx, b));
r('GET', 'payments/:id', async ({ ctx, p }) => {
  const pay = await Pay.getPayment(ctx, id(p));
  return { ...pay, files: await filesMeta(pay.proof_file_id ? [pay.proof_file_id] : []) };
});
r('POST', 'payments/:id/:action', async ({ ctx, p, b }) => Pay.paymentAction(ctx, id(p), p.action, b));
r('GET', 'expenses', async ({ ctx, qs }) => E.listExpenses(ctx, qs));
r('POST', 'expenses', async ({ ctx, b }) => E.createExpense(ctx, b));
r('GET', 'expenses/:id', async ({ ctx, p }) => {
  const e = await E.getExpense(ctx, id(p));
  return { ...e, files: await filesMeta(e.bill_file_id ? [e.bill_file_id] : []) };
});
r('PATCH', 'expenses/:id', async ({ ctx, p, b }) => E.updateExpense(ctx, id(p), b));
r('POST', 'expenses/:id/:action', async ({ ctx, p, b }) => E.expenseAction(ctx, id(p), p.action, b));

// ── operations ──
r('GET', 'purchase-orders', async ({ ctx, qs }) => PO.listPOs(ctx, qs));
r('POST', 'purchase-orders', async ({ ctx, b }) => PO.createPO(ctx, b));
r('GET', 'purchase-orders/:id', async ({ ctx, p }) => {
  const po = await PO.getPO(ctx, id(p));
  return { ...po, files: await filesMeta(po.documents || []) };
});
r('PATCH', 'purchase-orders/:id', async ({ ctx, p, b }) => PO.updatePO(ctx, id(p), b));
r('POST', 'purchase-orders/:id/delete', async ({ ctx, p, b }) => PO.deletePO(ctx, id(p), b));
r('POST', 'purchase-orders/:id/:action', async ({ ctx, p, b }) => PO.poAction(ctx, id(p), p.action, b));
r('GET', 'grns', async ({ ctx, qs }) => PO.listGRNs(ctx, qs));
r('POST', 'grns', async ({ ctx, b }) => PO.createGRN(ctx, b));
r('GET', 'grns/:id', async ({ ctx, p }) => PO.getGRN(ctx, id(p)));
r('GET', 'purchase-bills', async ({ ctx, qs }) => PO.listPurchaseBills(ctx, qs));
r('POST', 'purchase-bills', async ({ ctx, b }) => PO.createPurchaseBill(ctx, b));
r('POST', 'purchase-bills/:id/cancel', async ({ ctx, p, b }) => PO.cancelPurchaseBill(ctx, id(p), b.reason));
r('GET', 'products', async ({ ctx, qs }) => I.listProducts(ctx, qs));
r('POST', 'products', async ({ ctx, b }) => I.saveProduct(ctx, b));
r('PATCH', 'products/:id', async ({ ctx, p, b }) => I.saveProduct(ctx, b, id(p)));
r('GET', 'locations', async ({ ctx }) => { need(ctx, 'inventory', 'view'); return I.listLocations(); });
r('POST', 'locations', async ({ ctx, b }) => I.createLocation(ctx, b));
r('PATCH', 'locations/:id', async ({ ctx, p, b }) => I.updateLocation(ctx, id(p), b));
r('GET', 'stock', async ({ ctx, qs }) => I.stockDetail(ctx, qs));
r('GET', 'stock/movements', async ({ ctx, qs }) => I.listMovements(ctx, qs));
r('POST', 'stock/movements', async ({ ctx, b }) => I.createMovement(ctx, b));
r('GET', 'stock/batches', async ({ ctx, qs }) => I.listBatches(ctx, qs));
r('GET', 'stock/packaging', async ({ ctx }) => { need(ctx, 'inventory', 'view'); return CST.packagingReport(); });
r('GET', 'stock/batches/:id/history', async ({ ctx, p }) => I.batchHistory(ctx, id(p)));
r('GET', 'sales', async ({ ctx, qs }) => S.listSales(ctx, qs));
r('POST', 'sales', async ({ ctx, b }) => S.createSale(ctx, b));
r('GET', 'sales/:id', async ({ ctx, p }) => S.getSale(ctx, id(p)));
r('POST', 'sales/:id/payment', async ({ ctx, p, b }) => S.receiveSalePayment(ctx, id(p), b));
r('POST', 'sales/:id/cancel', async ({ ctx, p, b }) => S.cancelSale(ctx, id(p), b));
r('POST', 'sales/:id/fulfilment', async ({ ctx, p, b }) => S.updateFulfilment(ctx, id(p), b.status));
r('POST', 'sales/:id/return', async ({ ctx, p, b }) => S.returnSale(ctx, id(p), b));

// ── record modules (events, influencers, campaigns, technology, documents, compliance, refunds, support, purchase requests, costing, tasks) ──
r('GET', 'records/:module', async ({ ctx, p, qs }) => REC.listRecords(ctx, p.module, qs));
r('POST', 'records/:module', async ({ ctx, p, b }) => REC.saveRecord(ctx, p.module, b));
r('GET', 'records/:module/:id', async ({ ctx, p }) => {
  const rec = await REC.getRecord(ctx, p.module, id(p));
  return rec;
});
r('PATCH', 'records/:module/:id', async ({ ctx, p, b }) => REC.saveRecord(ctx, p.module, b, id(p)));
r('POST', 'records/:module/:id/:action', async ({ ctx, p, b }) => REC.recordAction(ctx, p.module, id(p), p.action, b));

// ── HR ──
r('GET', 'hr/employees', async ({ ctx, qs }) => HR.listEmployees(ctx, qs));
r('POST', 'hr/employees', async ({ ctx, b }) => HR.saveEmployee(ctx, b));
r('GET', 'hr/employees/:id', async ({ ctx, p }) => HR.getEmployee(ctx, id(p)));
r('PATCH', 'hr/employees/:id', async ({ ctx, p, b }) => HR.saveEmployee(ctx, b, id(p)));
r('POST', 'hr/employees/:id/advance', async ({ ctx, p, b }) => HR.giveAdvance(ctx, id(p), b));
r('GET', 'hr/attendance', async ({ ctx, qs }) => HR.attendanceMonth(ctx, qs));
r('POST', 'hr/attendance', async ({ ctx, b }) => HR.markAttendance(ctx, b));
r('GET', 'hr/leaves', async ({ ctx, qs }) => HR.listLeaves(ctx, qs));
r('POST', 'hr/leaves', async ({ ctx, b }) => HR.applyLeave(ctx, b));
r('POST', 'hr/leaves/:id/:decision', async ({ ctx, p, b }) => HR.decideLeave(ctx, id(p), { ...b, decision: p.decision }));
r('GET', 'hr/holidays', async ({ ctx }) => HR.holidays(ctx));
r('POST', 'hr/holidays', async ({ ctx, b }) => HR.holidays(ctx, b));
r('POST', 'hr/holidays/:id/delete', async ({ ctx, p }) => HR.holidays(ctx, undefined, id(p)));
r('GET', 'hr/payroll', async ({ ctx }) => HR.listPayrollRuns(ctx));
r('POST', 'hr/payroll', async ({ ctx, b }) => HR.createPayrollRun(ctx, b));
r('GET', 'hr/payroll/:id', async ({ ctx, p }) => HR.getPayrollRun(ctx, id(p)));
r('POST', 'hr/payroll/:id/:action', async ({ ctx, p, b }) => HR.payrollAction(ctx, id(p), p.action, b));
r('PATCH', 'hr/payslips/:id', async ({ ctx, p, b }) => HR.updatePayslip(ctx, id(p), b));
r('POST', 'hr/payslips/:id/pay', async ({ ctx, p, b }) => HR.payPayslip(ctx, id(p), b));
r('GET', 'hr/announcements', async ({ ctx }) => HR.announcements(ctx));
r('POST', 'hr/announcements', async ({ ctx, b }) => HR.announcements(ctx, b));
r('POST', 'hr/announcements/:id/delete', async ({ ctx, p }) => HR.announcements(ctx, undefined, id(p)));

// ── my work (employee self-service) ──
r('GET', 'me', async ({ ctx }) => HR.myOverview(ctx));
r('POST', 'me/check-in', async ({ ctx }) => HR.checkIn(ctx));
r('POST', 'me/check-out', async ({ ctx }) => HR.checkOut(ctx));
r('POST', 'me/attendance-correction', async ({ ctx, b }) => HR.requestCorrection(ctx, b));
r('POST', 'me/leaves', async ({ ctx, b }) => HR.applyLeave(ctx, { ...b, employee_id: undefined }));
r('POST', 'me/reimbursements', async ({ ctx, b }) => HR.myReimbursement(ctx, b));

// ── address lookup (free: OpenStreetMap + India Post) ──
r('GET', 'geo/search', async ({ qs, req }) => GEO.searchAddress(qs.q, (req.headers.get('x-forwarded-for') || '').split(',')[0].trim() || 'unknown'), { pub: true });
r('GET', 'geo/pincode/:pin', async ({ p, req }) => GEO.pincode(p.pin, (req.headers.get('x-forwarded-for') || '').split(',')[0].trim() || 'unknown'), { pub: true });

// ── Excel import (old app) ──
async function importFile(req: NextRequest) {
  const fd = await req.formData();
  const file = fd.get('file') as File | null;
  if (!file || typeof (file as any).arrayBuffer !== 'function') throw new HttpError(400, 'Choose the .xlsx file');
  if (file.size > 4_000_000) throw new HttpError(413, 'File is too large (max 4 MB)');
  let answers: any = {};
  try { answers = JSON.parse(String(fd.get('answers') || '{}')); } catch { throw new HttpError(400, 'Invalid answers'); }
  return { buf: Buffer.from(await file.arrayBuffer()), answers, allow_repeat: fd.get('allow_repeat') === '1' };
}
r('GET', 'import/pack', async ({ ctx }) => PK.packStatus(ctx));
r('POST', 'import/pack/preview', async ({ ctx, b }) => { if (!ctx.user.is_super_admin) throw new HttpError(403, 'Super Admin only'); return PK.previewPack(ctx, b); });
r('POST', 'import/pack/run', async ({ ctx, b }) => { if (!ctx.user.is_super_admin) throw new HttpError(403, 'Super Admin only'); return PK.runPack(ctx, b); });
r('GET', 'import/defaults', async ({ ctx }) => { if (!ctx.user.is_super_admin) throw new HttpError(403, 'Super Admin only'); return IMP.importDefaults(); });
r('POST', 'import/preview', async ({ ctx, req }) => { const f = await importFile(req); return IMP.previewImport(ctx, f.buf, f.answers); });
r('POST', 'import/run', async ({ ctx, req }) => { const f = await importFile(req); return IMP.runImport(ctx, f.buf, f.answers, { allow_repeat: f.allow_repeat }); });

// ── accounting ──
r('GET', 'ledger/accounts', async ({ ctx }) => X.chartOfAccounts(ctx));
r('GET', 'ledger/journals', async ({ ctx, qs }) => X.listJournals(ctx, qs));
r('POST', 'ledger/journals', async ({ ctx, b }) => X.createManualJournal(ctx, b));
r('GET', 'ledger/journals/:id', async ({ ctx, p }) => X.getJournal(ctx, id(p)));
r('POST', 'ledger/journals/:id/reverse', async ({ ctx, p, b }) => X.reverseJournal(ctx, id(p), b.reason));
r('GET', 'reports/:kind', async ({ ctx, p, qs }) => R.reportsBundle(ctx, p.kind, qs));

// ── administration ──
r('GET', 'users', async ({ ctx }) => A.listUsers(ctx));
r('POST', 'users', async ({ ctx, b }) => A.createUser(ctx, b));
r('PATCH', 'users/:id', async ({ ctx, p, b }) => A.updateUser(ctx, id(p), b));
r('POST', 'users/:id/reset-password', async ({ ctx, p }) => A.adminResetPassword(ctx, id(p)));
r('POST', 'users/:id/reset-link', async ({ ctx, p }) => A.issueResetLink(ctx, id(p)));
r('POST', 'users/:id/disable-2fa', async ({ ctx, p }) => A.disable2fa(ctx, '', id(p)));
r('GET', 'roles', async ({ ctx }) => A.listRoles(ctx));
r('POST', 'roles', async ({ ctx, b }) => A.saveRole(ctx, b));
r('PATCH', 'roles/:id', async ({ ctx, p, b }) => A.saveRole(ctx, b, id(p)));
r('GET', 'settings', async ({ ctx }) => A.getSettings(ctx));
r('PATCH', 'settings', async ({ ctx, b }) => A.saveSettings(ctx, b));
r('POST', 'settings/integration-key', async ({ ctx, b }) => A.rotateIntegrationKey(ctx, b.payment_account_id ? Number(b.payment_account_id) : undefined));
r('POST', 'settings/integration-retry/:id', async ({ ctx, p }) => X.retryIntegration(ctx, id(p)));
r('GET', 'audit', async ({ ctx, qs }) => A.auditLog(ctx, qs));

// ── documents & files ──
r('POST', 'files', async ({ ctx, req }) => {
  const fd = await req.formData();
  const file = fd.get('file') as File;
  return saveUpload(ctx, file, String(fd.get('module') || 'general'), (fd.get('record_id') as string) || null);
});
r('GET', 'files/:id', async ({ ctx, p, qs }) => {
  const f = await readFile(ctx, id(p));
  return new NextResponse(new Uint8Array(f.body), {
    headers: { 'Content-Type': f.mime || 'application/octet-stream', 'Content-Disposition': `${qs.download ? 'attachment' : 'inline'}; filename="${f.name}"`, 'Cache-Control': 'private, no-store' },
  });
}, { raw: true });
r('GET', 'pdf/:type/:id', async ({ ctx, p, qs }) => {
  const d = await renderDocument(ctx, p.type, id(p));
  await audit(ctx, 'document_generated', 'billing', p.type, p.id);
  return new NextResponse(new Uint8Array(d.body), {
    headers: { 'Content-Type': 'application/pdf', 'Content-Disposition': `${qs.download ? 'attachment' : 'inline'}; filename="${d.name}"`, 'Cache-Control': 'private, no-store' },
  });
}, { raw: true });
r('POST', 'bulk/delete', async ({ ctx, b }) => BULK.bulkDelete(ctx, b));
r('POST', 'bulk/products', async ({ ctx, b }) => BULK.bulkProducts(ctx, b));
r('POST', 'bulk/export', async ({ ctx, b }) => {
  const d = await BULK.exportRows(b);
  await audit(ctx, 'export', String(b.name || 'selection'), 'export', b.format || 'xlsx', null, { rows: (b.rows || []).length });
  return new NextResponse(new Uint8Array(d.body), { headers: { 'Content-Type': d.mime, 'Content-Disposition': `attachment; filename="${d.name}"`, 'Cache-Control': 'private, no-store' } });
}, { raw: true });
r('GET', 'import/template/:kind', async ({ p }) => {
  const d = BULK.importTemplate(p.kind);
  return new NextResponse(new Uint8Array(d.body), { headers: { 'Content-Type': d.mime, 'Content-Disposition': `attachment; filename="${d.name}"`, 'Cache-Control': 'private, no-store' } });
}, { raw: true });
r('POST', 'import/rows/:kind', async ({ ctx, p, req }) => {
  const fd = await req.formData();
  const file = fd.get('file') as File | null;
  if (!file || typeof (file as any).arrayBuffer !== 'function') throw new HttpError(400, 'Choose a .xlsx or .csv file');
  if (file.size > 4_000_000) throw new HttpError(413, 'File is too large (max 4 MB)');
  return BULK.importRows(ctx, p.kind, Buffer.from(await file.arrayBuffer()), (file as any).name || 'upload.xlsx', fd.get('dry_run') === '1');
});
r('GET', 'export/:dataset', async ({ ctx, p, qs }) => {
  const d = await exportData(ctx, p.dataset, qs.format || 'csv', qs);
  await audit(ctx, 'export', p.dataset, 'export', qs.format || 'csv', null, { filters: qs });
  return new NextResponse(new Uint8Array(d.body), { headers: { 'Content-Type': d.mime, 'Content-Disposition': `attachment; filename="${d.name}"`, 'Cache-Control': 'private, no-store' } });
}, { raw: true });

// ── portals ──
r('GET', 'portal', async ({ ctx }) => X.portalSummary(ctx));
r('GET', 'portal/orders/:id', async ({ ctx, p }) => X.portalOrder(ctx, id(p)));
r('POST', 'portal/orders/:id/:action', async ({ ctx, p, b }) => X.portalOrderAction(ctx, id(p), p.action, b));
r('POST', 'portal/payments/:id/submit', async ({ ctx, p, b }) => X.portalPaymentSubmit(ctx, id(p), b));
r('POST', 'portal/fund-request', async ({ ctx, b }) => X.portalFundRequest(ctx, b));

// ── compiled matcher ──
const compiled = routes.map((rt) => {
  const keys: string[] = [];
  const re = new RegExp('^' + rt.path.replace(/:([a-z_]+)/g, (_, k) => { keys.push(k); return '([^/]+)'; }) + '$');
  return { ...rt, re, keys };
});

function clientIp(req: NextRequest) {
  return (req.headers.get('x-forwarded-for') || '').split(',')[0].trim() || req.headers.get('x-real-ip') || 'unknown';
}

function json(data: any, status = 200) {
  return NextResponse.json(data, { status, headers: { 'Cache-Control': 'no-store' } });
}

function sameOrigin(req: NextRequest) {
  const origin = req.headers.get('origin');
  const host = req.headers.get('x-forwarded-host') || req.headers.get('host');
  if (origin) {
    try { return new URL(origin).host === host; } catch { return false; }
  }
  const site = req.headers.get('sec-fetch-site');
  return !site || site === 'same-origin' || site === 'none';
}

const g = globalThis as any;
async function ensureMigrated() {
  if (g.__luMigrated) return;
  const st = await migrationStatus();
  if (st.pending > 0 && st.applied > 0) await runMigrations();
  g.__luMigrated = st.applied > 0 || st.pending === 0;
}

function cookieOpts(maxAge: number) {
  return { httpOnly: true, secure: process.env.NODE_ENV === 'production', sameSite: 'lax' as const, path: '/', maxAge };
}

export async function handle(req: NextRequest, path: string[]) {
  const method = req.method.toUpperCase();
  const p = path.join('/');
  const ip = clientIp(req);
  const ua = (req.headers.get('user-agent') || '').slice(0, 300);
  try {
    if (method !== 'GET' && p !== 'integrations/website/orders' && !sameOrigin(req)) throw new HttpError(403, 'Cross-site request blocked');
    let body: any = {};
    const ct = req.headers.get('content-type') || '';
    if (method !== 'GET' && ct.includes('application/json')) {
      const txt = await req.text();
      if (txt.length > 2_000_000) throw new HttpError(413, 'Request too large');
      body = txt ? JSON.parse(txt) : {};
    }
    // keys starting with "__" are internal (used when the Super Admin edits a record) and never accepted from the browser
    if (body && typeof body === 'object' && !Array.isArray(body)) for (const k of Object.keys(body)) if (k.startsWith('__')) delete body[k];
    const qs = Object.fromEntries(req.nextUrl.searchParams.entries());

    // public endpoints that need custom handling
    if (p === 'setup/status' && method === 'GET') {
      if (!dbConfigured()) return json({ ok: true, data: { db: false } });
      const st = await migrationStatus();
      const users = st.applied ? await one<any>(`select count(*) as n from users`) : { n: 0 };
      return json({ ok: true, data: { db: true, migrations_pending: st.pending, has_users: Number(users.n) > 0, needs_key: !!process.env.SETUP_KEY, pack: PK.packFingerprint() } });
    }
    if (p === 'setup' && method === 'POST') {
      if (process.env.SETUP_KEY && body.setup_key !== process.env.SETUP_KEY) throw new HttpError(403, 'Invalid setup key');
      await runMigrations();
      const users = await one<any>(`select count(*) as n from users`);
      if (Number(users.n) > 0) throw new HttpError(409, 'Setup is already complete');
      const username = String(body.username || '').trim().toLowerCase();
      if (!/^[a-z0-9._-]{3,40}$/.test(username)) throw new HttpError(400, 'Choose a username (letters, numbers, . _ -)');
      if (!body.full_name) throw new HttpError(400, 'Full name is required');
      passwordPolicy(body.password);
      const u = await one<any>(
        `insert into users(username, email, full_name, phone, password_hash, is_super_admin, must_change_password) values ($1,$2,$3,$4,$5,true,$6) returning id`,
        [username, body.email || null, body.full_name, body.phone || null, await hashPassword(body.password), !!body.must_change_password],
      );
      const role = await one<any>(`select id from roles where key = 'super_admin'`);
      await q(`insert into user_roles(user_id, role_id) values ($1,$2)`, [u.id, role.id]);
      await audit({ user: { id: u.id, full_name: body.full_name } as any, ip, ua }, 'setup_complete', 'users', 'user', u.id);
      g.__luMigrated = true;
      return json({ ok: true, data: { ok: true } });
    }
    if (p === 'auth/login' && method === 'POST') {
      await ensureMigrated();
      const res = await A.login(body.identifier, body.password, ip, ua);
      const out = json({ ok: true, data: { twofa: res.twofa, must_change_password: res.must_change_password } });
      out.cookies.set(COOKIE, res.token, cookieOpts(res.maxAge));
      return out;
    }
    if (p === 'auth/2fa' && method === 'POST') {
      const token = req.cookies.get(COOKIE)?.value || '';
      const res = await A.verifyLogin2fa(token, body.code, ip);
      const out = json({ ok: true, data: { ok: true } });
      out.cookies.set(COOKIE, token, cookieOpts(res.maxAge));
      return out;
    }
    if (p === 'auth/forgot' && method === 'POST') return json({ ok: true, data: await A.forgotPassword(body.identifier, ip) });
    if (p === 'auth/reset' && method === 'POST') return json({ ok: true, data: await A.resetPassword(body.token, body.password) });
    if (p === 'integrations/website/orders' && method === 'POST') {
      return json({ ok: true, data: await X.websiteOrder(req.headers.get('x-api-key'), body) });
    }

    const rt = compiled.find((x) => x.m === method && x.re.test(p));
    if (!rt) throw new HttpError(404, `No such endpoint: ${method} /api/${p}`);
    const mm = p.match(rt.re)!;
    const params: Record<string, string> = {};
    rt.keys.forEach((k, i) => (params[k] = decodeURIComponent(mm[i + 1])));
    if (rt.pub) return json({ ok: true, data: await rt.h({ ctx: null as any, p: params, b: body, qs, req }) });
    await ensureMigrated();
    const ctx = await loadCtx(req.cookies.get(COOKIE)?.value, ip, ua);
    if (!ctx) {
      const out = json({ ok: false, error: 'Please sign in', code: 'auth' }, 401);
      return out;
    }
    if (ctx.user.must_change_password && !['auth/me', 'auth/change-password', 'auth/logout'].includes(p)) {
      throw new HttpError(428, 'Please change your temporary password first');
    }
    if (ctx.portal !== 'staff' && !p.startsWith('portal') && !p.startsWith('auth/') && !p.startsWith('notifications') && !p.startsWith('files') && !p.startsWith('pdf/') && !p.startsWith('geo/') && p !== 'dashboard') {
      throw new HttpError(403, 'This area is not available in your portal');
    }
    const data = await rt.h({ ctx, p: params, b: body, qs, req });
    if (rt.raw) return data;
    return json({ ok: true, data });
  } catch (e: any) {
    if (e instanceof HttpError) return json({ ok: false, error: e.message, details: e.details }, e.status);
    if (e?.code === '23505') return json({ ok: false, error: 'This would create a duplicate record' + (e.detail ? `: ${e.detail}` : '') }, 409);
    if (e?.code === '23514' || e?.code === 'P0001') return json({ ok: false, error: e.message }, 400);
    if (e instanceof SyntaxError) return json({ ok: false, error: 'Invalid request body' }, 400);
    console.error('[api]', method, p, e);
    return json({ ok: false, error: 'Something went wrong. The action was not saved.' }, 500);
  }
}
