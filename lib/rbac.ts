// Modules, actions and the default permission matrix for every role.
export const ACTIONS = ['view', 'create', 'edit', 'submit', 'approve', 'reject', 'cancel', 'export', 'manage'] as const;
export type Action = (typeof ACTIONS)[number];

export const MODULES: { key: string; label: string; group: string }[] = [
  { key: 'dashboard', label: 'Dashboard', group: 'General' },
  { key: 'approvals', label: 'Approvals', group: 'General' },
  { key: 'funding', label: 'Funding & Loans', group: 'Finance' },
  { key: 'trading', label: 'Trading', group: 'Finance' },
  { key: 'accounts', label: 'Money Accounts', group: 'Finance' },
  { key: 'transfers', label: 'Fund Transfers', group: 'Finance' },
  { key: 'wallets', label: 'Wallet Holders', group: 'Finance' },
  { key: 'payments', label: 'Payments', group: 'Finance' },
  { key: 'expenses', label: 'Business Expenses', group: 'Finance' },
  { key: 'transport', label: 'Transport', group: 'Finance' },
  { key: 'food', label: 'Food Expenses', group: 'Finance' },
  { key: 'ledger', label: 'Accounting & Ledger', group: 'Finance' },
  { key: 'reports', label: 'Financial Reports', group: 'Finance' },
  { key: 'manufacturers', label: 'Manufacturers', group: 'Operations' },
  { key: 'suppliers', label: 'Suppliers', group: 'Operations' },
  { key: 'purchase_orders', label: 'Purchase & Manufacturing Orders', group: 'Operations' },
  { key: 'grn', label: 'Goods Receipt', group: 'Operations' },
  { key: 'inventory', label: 'Inventory & Warehouse', group: 'Operations' },
  { key: 'sales', label: 'Sales & Revenue', group: 'Sales' },
  { key: 'contacts', label: 'Contact Directory', group: 'General' },
  { key: 'billing', label: 'Billing & Documents', group: 'Finance' },
  { key: 'users', label: 'Users', group: 'Administration' },
  { key: 'roles', label: 'Roles & Permissions', group: 'Administration' },
  { key: 'settings', label: 'Settings', group: 'Administration' },
  { key: 'audit', label: 'Audit Logs', group: 'Administration' },
  { key: 'employees', label: 'Employees', group: 'HR' },
  { key: 'attendance', label: 'Attendance', group: 'HR' },
  { key: 'leaves', label: 'Leaves & Holidays', group: 'HR' },
  { key: 'payroll', label: 'Payroll', group: 'HR' },
  { key: 'tasks', label: 'Tasks & Projects', group: 'HR' },
  { key: 'events', label: 'Stalls, Events & Exhibitions', group: 'Marketing' },
  { key: 'influencers', label: 'Influencers & Creators', group: 'Marketing' },
  { key: 'campaigns', label: 'Advertising Campaigns', group: 'Marketing' },
  { key: 'crm', label: 'Customers & Support (CRM)', group: 'Sales' },
  { key: 'refunds', label: 'Refunds, Returns & Exchanges', group: 'Sales' },
  { key: 'purchase_requests', label: 'Purchase Requests & Quotations', group: 'Operations' },
  { key: 'costing', label: 'Product Costing', group: 'Operations' },
  { key: 'technology', label: 'Website & Technology', group: 'Administration' },
  { key: 'documents', label: 'Documents', group: 'Administration' },
  { key: 'compliance', label: 'Compliance & Renewals', group: 'Administration' },
];

/** Grants for the modules added in v2, per role (merged into DEFAULT_ROLES and applied to existing databases). */
export const V2_GRANTS: Record<string, Record<string, Action[]>> = {};

const ALL: Action[] = [...ACTIONS];
const VIEW: Action[] = ['view'];
const VIEW_EXPORT: Action[] = ['view', 'export'];
const WORK: Action[] = ['view', 'create', 'edit', 'submit', 'cancel', 'export'];
const FULL: Action[] = ['view', 'create', 'edit', 'submit', 'approve', 'reject', 'cancel', 'export'];

type Grant = Record<string, Action[]>;
const V2_MODULES = ['employees', 'attendance', 'leaves', 'payroll', 'tasks', 'events', 'influencers', 'campaigns', 'crm', 'refunds', 'purchase_requests', 'costing', 'technology', 'documents', 'compliance'];
const ALL_V2 = (a: Action[], except: string[] = []) => Object.fromEntries(V2_MODULES.filter((m) => !except.includes(m)).map((m) => [m, a]));
Object.assign(V2_GRANTS, {
  admin: ALL_V2(['view', 'create', 'edit', 'submit', 'approve', 'reject', 'cancel', 'export']),
  finance_admin: { payroll: ['view', 'create', 'edit', 'submit', 'approve', 'reject', 'cancel', 'export'], refunds: ['view', 'create', 'edit', 'submit', 'approve', 'reject', 'cancel', 'export'], technology: ['view', 'create', 'edit', 'submit', 'cancel', 'export'], documents: ['view', 'create', 'edit', 'export'], compliance: ['view', 'create', 'edit', 'export'], costing: ['view', 'export'], events: ['view'], influencers: ['view'], campaigns: ['view'], purchase_requests: ['view', 'approve', 'reject'], crm: ['view'], employees: ['view'] },
  operations_admin: { purchase_requests: ['view', 'create', 'edit', 'submit', 'cancel', 'export'], events: ['view', 'create', 'edit', 'submit', 'cancel', 'export'], costing: ['view'], documents: ['view', 'create', 'edit'], compliance: ['view'], tasks: ['view', 'create', 'edit', 'submit', 'cancel'], refunds: ['view', 'create', 'submit'] },
  hr_admin: { employees: ['view', 'create', 'edit', 'submit', 'approve', 'reject', 'cancel', 'export', 'manage'], attendance: ['view', 'create', 'edit', 'approve', 'reject', 'export'], leaves: ['view', 'create', 'edit', 'approve', 'reject', 'cancel', 'export', 'manage'], payroll: ['view', 'create', 'edit', 'submit', 'cancel', 'export'], tasks: ['view', 'create', 'edit', 'submit', 'approve', 'reject', 'cancel', 'export'], documents: ['view', 'create', 'edit'], compliance: ['view'] },
  inventory_manager: { costing: ['view'], purchase_requests: ['view', 'create', 'edit', 'submit'], events: ['view'], tasks: ['view'] },
  marketing_manager: { events: ['view', 'create', 'edit', 'submit', 'cancel', 'export'], influencers: ['view', 'create', 'edit', 'submit', 'cancel', 'export'], campaigns: ['view', 'create', 'edit', 'submit', 'cancel', 'export'], tasks: ['view', 'create', 'edit', 'submit'], crm: ['view'], documents: ['view'], costing: ['view'] },
  sales_manager: { crm: ['view', 'create', 'edit', 'submit', 'cancel', 'export'], refunds: ['view', 'create', 'edit', 'submit', 'cancel'], events: ['view'], costing: ['view'] },
  accountant: { payroll: ['view', 'export'], refunds: ['view', 'export'], technology: ['view'], documents: ['view'], costing: ['view', 'export'] },
  auditor: ALL_V2(['view', 'export']),
});

function every(actions: Action[], except: string[] = []): Grant {
  const g: Grant = {};
  for (const m of MODULES) if (!except.includes(m.key)) g[m.key] = actions;
  return g;
}

export const DEFAULT_ROLES: { key: string; name: string; portal: string; description: string; grants: Grant }[] = [
  { key: 'super_admin', name: 'Super Admin / Founder', portal: 'staff', description: 'Complete control of the ERP', grants: every(ALL) },
  {
    key: 'admin', name: 'Admin', portal: 'staff', description: 'Runs day-to-day administration',
    grants: { ...every(FULL, ['roles', 'settings', 'audit']), users: ['view', 'create', 'edit'], audit: VIEW, settings: VIEW },
  },
  {
    key: 'finance_admin', name: 'Finance Admin', portal: 'staff', description: 'Funding, accounting, payments and reports',
    grants: {
      dashboard: VIEW, approvals: ['view', 'approve', 'reject'], funding: FULL, trading: FULL, accounts: FULL, transfers: FULL,
      wallets: FULL, payments: FULL, expenses: FULL, transport: FULL, food: FULL, ledger: FULL, reports: VIEW_EXPORT,
      billing: FULL, purchase_orders: VIEW_EXPORT, grn: VIEW, sales: VIEW_EXPORT, manufacturers: VIEW, suppliers: VIEW,
      inventory: VIEW, contacts: WORK,
    },
  },
  {
    key: 'operations_admin', name: 'Operations Admin', portal: 'staff', description: 'Manufacturers, suppliers, orders and logistics',
    grants: {
      dashboard: VIEW, approvals: VIEW, manufacturers: FULL, suppliers: FULL, purchase_orders: WORK, grn: WORK, inventory: VIEW_EXPORT,
      transport: WORK, expenses: ['view', 'create', 'submit'], payments: ['view', 'create', 'submit'], contacts: WORK, billing: VIEW,
    },
  },
  {
    key: 'hr_admin', name: 'HR Admin', portal: 'staff', description: 'Employees, attendance, payroll (HR module in next phase)',
    grants: { dashboard: VIEW, contacts: VIEW, expenses: ['view', 'create', 'submit'], users: VIEW },
  },
  {
    key: 'inventory_manager', name: 'Inventory Manager', portal: 'staff', description: 'Warehouse, stock, goods receipt and dispatch',
    grants: {
      dashboard: VIEW, approvals: ['view', 'approve', 'reject'], inventory: FULL, grn: FULL, purchase_orders: VIEW, sales: VIEW,
      transport: ['view', 'create', 'submit'], contacts: VIEW,
    },
  },
  {
    key: 'marketing_manager', name: 'Marketing Manager', portal: 'staff', description: 'Ads, influencers and campaigns (marketing modules in next phase)',
    grants: { dashboard: VIEW, expenses: ['view', 'create', 'submit'], transport: ['view', 'create', 'submit'], food: ['view', 'create', 'submit'], contacts: WORK, inventory: VIEW },
  },
  {
    key: 'sales_manager', name: 'Sales Manager', portal: 'staff', description: 'Orders, sales, customers and returns',
    grants: { dashboard: VIEW, sales: WORK, inventory: VIEW, contacts: WORK, billing: ['view', 'create', 'export'] },
  },
  {
    key: 'accountant', name: 'Accountant', portal: 'staff', description: 'Ledger, invoices, tax records and payments',
    grants: {
      dashboard: VIEW, ledger: WORK, reports: VIEW_EXPORT, billing: WORK, payments: WORK, expenses: WORK, transport: WORK, food: WORK,
      funding: VIEW_EXPORT, trading: VIEW, accounts: VIEW, transfers: VIEW, wallets: VIEW, purchase_orders: VIEW, sales: VIEW_EXPORT, contacts: VIEW,
    },
  },
  { key: 'employee', name: 'Employee', portal: 'staff', description: 'Own profile, tasks and reimbursements only', grants: { dashboard: VIEW } },
  { key: 'manufacturer', name: 'Manufacturer', portal: 'manufacturer', description: 'Own orders, production status and payments', grants: {} },
  { key: 'supplier', name: 'Supplier', portal: 'supplier', description: 'Own orders, deliveries and payments', grants: {} },
  { key: 'wallet_holder', name: 'Wallet Holder', portal: 'wallet', description: 'Own wallet, assigned payments and settlements', grants: {} },
  {
    key: 'auditor', name: 'Auditor / Viewer', portal: 'staff', description: 'Read-only reports and documents',
    grants: every(VIEW_EXPORT, ['users', 'roles', 'settings']),
  },
];

export type Perms = Record<string, Set<string>>;

export function permsFromRows(rows: { module: string; action: string }[]): Perms {
  const p: Perms = {};
  for (const r of rows) (p[r.module] ||= new Set()).add(r.action);
  return p;
}

for (const r of DEFAULT_ROLES) {
  if (r.key === 'super_admin') continue;
  const extra = V2_GRANTS[r.key];
  if (extra) for (const [m, a] of Object.entries(extra)) r.grants[m] = a;
}
