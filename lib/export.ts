import { Ctx, need } from './auth';
import { bad } from './db';
import { listPayments } from './services/payments';
import { listExpenses } from './services/expenses';
import { listTransfers } from './services/money';
import { listFunding } from './services/funding';
import { listSales } from './services/sales';
import { listPOs, listGRNs, listPurchaseBills } from './services/purchasing';
import { listProducts, stockDetail, listMovements } from './services/inventory';
import { listParties } from './services/parties';
import { listJournals, chartOfAccounts } from './services/misc';
import { auditLog } from './services/admin';
import { trialBalance } from './services/reports';
import { today } from './util';

type Col = [string, string];
const DATASETS: Record<string, { module: string; cols: Col[]; fetch: (ctx: Ctx, f: any) => Promise<any[]> }> = {
  payments: { module: 'payments', fetch: listPayments, cols: [['code', 'Voucher'], ['pay_date', 'Date'], ['direction', 'In/Out'], ['party_name', 'Party'], ['amount', 'Amount'], ['account_name', 'Account'], ['personal_name', 'Paid personally by'], ['mode', 'Mode'], ['reference', 'Reference'], ['purpose', 'Purpose'], ['against_type', 'Against'], ['status', 'Status'], ['txn_no', 'Txn ID']] },
  expenses: { module: 'expenses', fetch: listExpenses, cols: [['code', 'Expense ID'], ['expense_date', 'Date'], ['category', 'Category'], ['subcategory', 'Subcategory'], ['title', 'Title'], ['vendor', 'Vendor'], ['vendor_name', 'Vendor (other)'], ['amount', 'Amount'], ['tax_amount', 'Tax'], ['total', 'Total'], ['account_name', 'Accounting head'], ['related_label', 'Linked to'], ['payment_status', 'Payment'], ['status', 'Status'], ['txn_no', 'Txn ID']] },
  transport: { module: 'transport', fetch: (c, f) => listExpenses(c, { ...f, view: 'transport' }), cols: [['code', 'ID'], ['expense_date', 'Date'], ['title', 'Title'], ['related_label', 'Linked to'], ['vendor', 'Transporter'], ['total', 'Total'], ['payment_status', 'Payment'], ['status', 'Status']] },
  food: { module: 'food', fetch: (c, f) => listExpenses(c, { ...f, view: 'food' }), cols: [['code', 'ID'], ['expense_date', 'Date'], ['title', 'Title'], ['related_label', 'Linked to'], ['vendor', 'Vendor'], ['total', 'Total'], ['payment_status', 'Payment'], ['status', 'Status']] },
  transfers: { module: 'transfers', fetch: listTransfers, cols: [['code', 'Transfer ID'], ['transfer_date', 'Date'], ['from_name', 'From'], ['to_name', 'To'], ['amount', 'Amount'], ['charges', 'Charges'], ['purpose', 'Purpose'], ['reference', 'Reference'], ['status', 'Status'], ['txn_no', 'Txn ID']] },
  funding: { module: 'funding', fetch: async (c, f) => (await listFunding(c, f)).rows, cols: [['code', 'ID'], ['kind', 'Type'], ['party_name', 'Provider'], ['amount', 'Amount'], ['received_date', 'Received'], ['account_name', 'Account'], ['interest_rate', 'Interest %'], ['outstanding', 'Outstanding'], ['next_due', 'Next due'], ['status', 'Status']] },
  sales: { module: 'sales', fetch: listSales, cols: [['invoice_no', 'Invoice'], ['order_date', 'Date'], ['channel', 'Channel'], ['source_order_id', 'Source order'], ['customer_name', 'Customer'], ['units', 'Units'], ['taxable_total', 'Taxable'], ['tax_total', 'GST'], ['shipping', 'Shipping'], ['total', 'Total'], ['received', 'Received'], ['payment_status', 'Payment'], ['status', 'Status']] },
  purchase_orders: { module: 'purchase_orders', fetch: listPOs as any, cols: [['code', 'Order'], ['order_type', 'Type'], ['party_name', 'Party'], ['order_date', 'Date'], ['expected_delivery', 'Expected delivery'], ['total_qty', 'Qty'], ['accepted_qty', 'Accepted'], ['total', 'Total'], ['paid', 'Paid'], ['status', 'Status']] },
  grns: { module: 'grn', fetch: listGRNs, cols: [['code', 'GRN'], ['po_code', 'Order'], ['party_name', 'Party'], ['receiving_date', 'Received'], ['received', 'Received qty'], ['accepted', 'Accepted'], ['damaged', 'Damaged'], ['missing', 'Missing'], ['status', 'Status']] },
  purchase_bills: { module: 'billing', fetch: listPurchaseBills, cols: [['code', 'ID'], ['bill_no', 'Vendor bill'], ['bill_date', 'Date'], ['party_name', 'Vendor'], ['po_code', 'Order'], ['goods_value', 'Goods'], ['other_charges', 'Other'], ['gst_amount', 'GST'], ['total', 'Total'], ['status', 'Status']] },
  products: { module: 'inventory', fetch: listProducts, cols: [['sku', 'SKU'], ['name', 'Product'], ['category', 'Category'], ['shade', 'Shade'], ['variant', 'Variant'], ['size', 'Size'], ['mrp', 'MRP'], ['selling_price', 'Selling price'], ['base_cost', 'Base cost'], ['available', 'Available'], ['reserved', 'Reserved'], ['damaged', 'Damaged'], ['expired', 'Expired'], ['sold', 'Sold'], ['stock_value', 'Stock value'], ['reorder_level', 'Reorder level'], ['status', 'Status']] },
  stock: { module: 'inventory', fetch: stockDetail, cols: [['sku', 'SKU'], ['name', 'Product'], ['shade', 'Shade'], ['location', 'Location'], ['batch_no', 'Batch'], ['mfg_date', 'Mfg'], ['expiry_date', 'Expiry'], ['qty', 'Qty'], ['unit_cost', 'Unit cost']] },
  movements: { module: 'inventory', fetch: listMovements, cols: [['code', 'ID'], ['movement_date', 'Date'], ['movement_type', 'Type'], ['sku', 'SKU'], ['name', 'Product'], ['batch_no', 'Batch'], ['qty', 'Qty'], ['from_name', 'From'], ['to_name', 'To'], ['status', 'Status'], ['reason', 'Reason']] },
  contacts: { module: 'contacts', fetch: listParties, cols: [['code', 'ID'], ['name', 'Name'], ['company_name', 'Company'], ['categories', 'Categories'], ['phone', 'Phone'], ['email', 'Email'], ['city', 'City'], ['gstin', 'GSTIN'], ['payable', 'Payable'], ['receivable', 'Receivable'], ['status', 'Status']] },
  journals: { module: 'ledger', fetch: listJournals, cols: [['txn_no', 'Txn ID'], ['entry_date', 'Date'], ['narration', 'Narration'], ['amount', 'Amount'], ['source_module', 'Module'], ['status', 'Status'], ['created_by_name', 'By']] },
  accounts: { module: 'ledger', fetch: chartOfAccounts as any, cols: [['code', 'Code'], ['name', 'Account'], ['type', 'Type'], ['subtype', 'Subtype'], ['debit', 'Debits'], ['credit', 'Credits'], ['balance', 'Balance (Dr+)']] },
  trial_balance: { module: 'ledger', fetch: async (c, f) => (await trialBalance(f.to || today())).rows, cols: [['code', 'Code'], ['name', 'Account'], ['type', 'Type'], ['dr_balance', 'Debit'], ['cr_balance', 'Credit']] },
  audit: { module: 'audit', fetch: auditLog, cols: [['created_at', 'Time'], ['user_name', 'User'], ['action', 'Action'], ['module', 'Module'], ['record_id', 'Record'], ['reason', 'Reason'], ['ip', 'IP']] },
};

function cell(v: any) {
  if (v === null || v === undefined) return '';
  if (Array.isArray(v)) return v.join(', ');
  if (v instanceof Date) return v.toISOString();
  if (typeof v === 'object') return JSON.stringify(v);
  return v;
}

export async function exportData(ctx: Ctx, dataset: string, format: string, f: any): Promise<{ name: string; mime: string; body: Buffer }> {
  const ds = DATASETS[dataset];
  if (!ds) throw bad('Unknown export');
  need(ctx, ds.module, 'export');
  const rows = await ds.fetch(ctx, f);
  const stamp = today();
  if (format === 'xlsx') {
    const ExcelJS = (await import('exceljs')).default;
    const wb = new ExcelJS.Workbook();
    wb.creator = 'LUÉRIST ERP';
    const ws = wb.addWorksheet(dataset.slice(0, 30));
    ws.columns = ds.cols.map(([k, label]) => ({ header: label, key: k, width: Math.min(40, Math.max(12, label.length + 4)) }));
    for (const r of rows) ws.addRow(Object.fromEntries(ds.cols.map(([k]) => [k, cell(r[k])])));
    ws.getRow(1).font = { bold: true, color: { argb: 'FFFFFFFF' } };
    ws.getRow(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF5A1325' } };
    ws.views = [{ state: 'frozen', ySplit: 1 }];
    const buf = Buffer.from(await wb.xlsx.writeBuffer());
    return { name: `LUERIST-${dataset}-${stamp}.xlsx`, mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', body: buf };
  }
  const esc = (v: any) => {
    let s = String(cell(v));
    if (typeof v !== 'number' && !/^-?\d+(\.\d+)?$/.test(s) && /^[=+\-@]/.test(s)) s = "'" + s; // spreadsheet formula injection guard
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const csv = [ds.cols.map(([, l]) => esc(l)).join(','), ...rows.map((r) => ds.cols.map(([k]) => esc(r[k])).join(','))].join('\n');
  return { name: `LUERIST-${dataset}-${stamp}.csv`, mime: 'text/csv; charset=utf-8', body: Buffer.from('﻿' + csv) };
}
