import { PoolClient } from 'pg';
import { q, one, tx } from './db';
import { MIGRATIONS } from './migrations';
import { DEFAULT_ROLES } from './rbac';

export const EXPENSE_CATEGORIES: { name: string; account: string; cls: 'operating' | 'asset' }[] = [
  { name: 'Electronics', account: '1400', cls: 'asset' },
  { name: 'Office Equipment', account: '1400', cls: 'asset' },
  { name: 'Furniture', account: '1410', cls: 'asset' },
  { name: 'Transport Vehicle', account: '1420', cls: 'asset' },
  { name: 'Machinery', account: '1430', cls: 'asset' },
  { name: 'Packaging', account: '6000', cls: 'operating' },
  { name: 'Office Supplies', account: '6010', cls: 'operating' },
  { name: 'Maintenance', account: '6020', cls: 'operating' },
  { name: 'Repairs', account: '6020', cls: 'operating' },
  { name: 'Utilities', account: '6030', cls: 'operating' },
  { name: 'Professional Services', account: '6040', cls: 'operating' },
  { name: 'Transport', account: '6050', cls: 'operating' },
  { name: 'Food', account: '6060', cls: 'operating' },
  { name: 'Events & Stalls', account: '6070', cls: 'operating' },
  { name: 'Advertising', account: '6080', cls: 'operating' },
  { name: 'Influencer Marketing', account: '6090', cls: 'operating' },
  { name: 'Website & Technology', account: '6100', cls: 'operating' },
  { name: 'Documentation & Compliance', account: '6110', cls: 'operating' },
  { name: 'Miscellaneous', account: '6130', cls: 'operating' },
];

const ACCOUNTS: [string, string, string, string, boolean][] = [
  // code, name, type, subtype, is_money
  ['1000', 'Business Bank Account', 'asset', 'bank', true],
  ['1010', 'Cash in Hand', 'asset', 'cash', true],
  ['1020', 'Savings Wallet', 'asset', 'savings_wallet', true],
  ['1100', 'Accounts Receivable (Customers)', 'asset', 'ar', false],
  ['1200', 'Inventory (Stock in Hand)', 'asset', 'inventory', false],
  ['1210', 'GST Input Credit', 'asset', 'gst_input', false],
  ['1300', 'Deposits & Advances', 'asset', 'deposits', false],
  ['1400', 'Electronics & Office Equipment', 'asset', 'fixed_asset', false],
  ['1410', 'Furniture & Fixtures', 'asset', 'fixed_asset', false],
  ['1420', 'Vehicles', 'asset', 'fixed_asset', false],
  ['1430', 'Machinery', 'asset', 'fixed_asset', false],
  ['2000', 'Accounts Payable (Vendors)', 'liability', 'ap', false],
  ['2010', 'Goods Received, Bill Pending', 'liability', 'grnb', false],
  ['2020', 'Reimbursements Payable', 'liability', 'reimb_payable', false],
  ['2100', 'GST Output Payable', 'liability', 'gst_output', false],
  ['2200', 'Loans Payable', 'liability', 'loan', false],
  ['2210', 'Borrowed Money Payable', 'liability', 'borrowing', false],
  ['2220', 'Returnable Savings / Family Funds', 'liability', 'savings_payable', false],
  ['3000', 'Owner Capital', 'equity', 'capital', false],
  ['3010', 'External Investment', 'equity', 'investment', false],
  ['3090', 'Opening Balance Equity', 'equity', 'opening_equity', false],
  ['4000', 'Sales Revenue', 'income', 'sales', false],
  ['4010', 'Shipping Income', 'income', 'shipping_income', false],
  ['4090', 'Sales Returns & Discounts', 'income', 'contra_revenue', false],
  ['4100', 'Trading Profit / Loss', 'income', 'trading_pl', false],
  ['4110', 'Grants & Financial Assistance', 'income', 'grant_income', false],
  ['4190', 'Other Income', 'income', 'other_income', false],
  ['5000', 'Cost of Goods Sold', 'expense', 'cogs', false],
  ['5010', 'Stock Write-offs (Damage / Expiry / Shortage)', 'expense', 'inventory_loss', false],
  ['6000', 'Packaging Expense', 'expense', 'expense', false],
  ['6010', 'Office Supplies', 'expense', 'expense', false],
  ['6020', 'Maintenance & Repairs', 'expense', 'expense', false],
  ['6030', 'Utilities', 'expense', 'expense', false],
  ['6040', 'Professional Services', 'expense', 'expense', false],
  ['6050', 'Transport & Logistics', 'expense', 'expense', false],
  ['6060', 'Food & Meetings', 'expense', 'expense', false],
  ['6070', 'Events & Stalls', 'expense', 'expense', false],
  ['6080', 'Advertising', 'expense', 'expense', false],
  ['6090', 'Influencer Marketing', 'expense', 'expense', false],
  ['6100', 'Website & Technology', 'expense', 'expense', false],
  ['6110', 'Documentation & Compliance', 'expense', 'expense', false],
  ['6130', 'Miscellaneous Expenses', 'expense', 'expense', false],
  ['6200', 'Interest Expense', 'expense', 'finance_cost', false],
  ['6210', 'Bank & Transfer Charges', 'expense', 'bank_charges', false],
  ['6220', 'Trading Charges', 'expense', 'trading_charges', false],
  ['6230', 'Loan Processing Charges', 'expense', 'finance_cost', false],
];

const LOCATIONS: [string, string][] = [
  ['Main Warehouse', 'warehouse'],
  ['Secondary Warehouse', 'warehouse'],
  ['College Stall', 'stall'],
  ['Manufacturer Location', 'manufacturer'],
  ['Returns Area', 'returns'],
  ['Damaged Stock Area', 'damaged'],
  ['Reserved Stock', 'reserved'],
];

const APPROVAL_RULES: [string, string, number, string][] = [
  ['purchase_order', 'Manufacturer / Supplier order', 0, 'super_admin'],
  ['po_change', 'Approved order change request', 0, 'super_admin'],
  ['payment', 'Payment', 5000, 'finance_admin'],
  ['expense', 'Business expense', 5000, 'finance_admin'],
  ['transfer', 'Internal fund transfer', 50000, 'super_admin'],
  ['stock_adjustment', 'Inventory adjustment / write-off', 0, 'inventory_manager'],
  ['fund_request', 'Wallet holder fund request', 0, 'finance_admin'],
  ['journal', 'Manual journal entry', 0, 'super_admin'],
];

export const DEFAULT_SETTINGS: Record<string, any> = {
  business: {
    name: 'LUÉRIST',
    legal_name: 'LUÉRIST',
    website: 'www.luerist.in',
    instagram: '@theluerist',
    email: 'contact@luerist.in',
    phone: '',
    gstin: '07BKMPM0553M1ZS',
    state: 'Delhi',
    state_code: '07',
    address: '',
    invoice_terms: 'Goods once sold will be exchanged or returned only as per the LUÉRIST return policy.',
    bank_details: '',
  },
  security: { session_hours: 12, max_failed_attempts: 5, lock_minutes: 15 },
  notifications: { emi_days_before: 4, payment_due_days_before: 3, near_expiry_days: 90, low_stock: true, renewal_days_before: 7 },
  expense_categories: EXPENSE_CATEGORIES,
  integration: { website_api_key_hash: null, last_sync_at: null, last_status: 'Disconnected' },
};

export async function migrationStatus() {
  try {
    const rows = await q<{ version: number }>(`select version from schema_migrations`);
    const done = new Set(rows.map((r) => r.version));
    return { pending: MIGRATIONS.filter((m) => !done.has(m.version)).length, applied: done.size };
  } catch {
    return { pending: MIGRATIONS.length, applied: 0 };
  }
}

export async function runMigrations() {
  await q(`create table if not exists schema_migrations (version int primary key, name text, applied_at timestamptz default now())`);
  for (const m of MIGRATIONS) {
    await tx(async (c) => {
      await c.query(`select pg_advisory_xact_lock(424242)`);
      const done = await c.query(`select 1 from schema_migrations where version = $1`, [m.version]);
      if (done.rowCount) return;
      await c.query(m.sql);
      if (m.version === 1) await seed(c);
      if (m.fn) await m.fn(c);
      await c.query(`insert into schema_migrations(version, name) values ($1, $2)`, [m.version, m.name]);
    });
  }
}

async function seed(c: PoolClient) {
  for (const [code, name, type, subtype, money] of ACCOUNTS) {
    await c.query(
      `insert into accounts(code, name, type, subtype, is_money, is_system) values ($1,$2,$3,$4,$5,true) on conflict (code) do nothing`,
      [code, name, type, subtype, money],
    );
  }
  for (const [name, type] of LOCATIONS) {
    await c.query(`insert into locations(name, type) values ($1,$2) on conflict (name) do nothing`, [name, type]);
  }
  for (const r of DEFAULT_ROLES) {
    const row = await c.query(
      `insert into roles(key, name, description, portal, is_system) values ($1,$2,$3,$4,true)
       on conflict (key) do update set name = excluded.name returning id`,
      [r.key, r.name, r.description, r.portal],
    );
    const id = row.rows[0].id;
    for (const [mod, acts] of Object.entries(r.grants)) {
      for (const a of acts) {
        await c.query(`insert into role_permissions(role_id, module, action) values ($1,$2,$3) on conflict do nothing`, [id, mod, a]);
      }
    }
  }
  for (const [type, label, threshold, role] of APPROVAL_RULES) {
    await c.query(
      `insert into approval_rules(type, label, threshold, approver_role) values ($1,$2,$3,$4) on conflict (type) do nothing`,
      [type, label, threshold, role],
    );
  }
  for (const [k, v] of Object.entries(DEFAULT_SETTINGS)) {
    await c.query(`insert into settings(key, value) values ($1,$2) on conflict (key) do nothing`, [k, JSON.stringify(v)]);
  }
}

export async function getSetting<T = any>(key: string): Promise<T> {
  const r = await one<{ value: any }>(`select value from settings where key = $1`, [key]);
  return (r?.value ?? DEFAULT_SETTINGS[key]) as T;
}
