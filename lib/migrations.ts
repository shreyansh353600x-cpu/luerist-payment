// Database migrations for LUÉRIST ERP. Each entry runs once, in order, inside a transaction.
import type { PoolClient } from 'pg';
import { V2_GRANTS } from './rbac';

export const MIGRATIONS: { version: number; name: string; sql: string; fn?: (c: PoolClient) => Promise<void> }[] = [
  {
    version: 1,
    name: 'core schema',
    sql: `
create table if not exists settings (key text primary key, value jsonb not null, updated_at timestamptz default now());
create table if not exists sequences (key text primary key, next_val int not null default 1);

create or replace function next_seq(p_key text) returns int as $$
  insert into sequences(key, next_val) values (p_key, 2)
  on conflict (key) do update set next_val = sequences.next_val + 1
  returning next_val - 1;
$$ language sql;

create or replace function forbid_change() returns trigger as $$
begin
  raise exception 'This record is permanent. Corrections must be made with a reversal entry.';
end $$ language plpgsql;

-- ───────── contacts / parties ─────────
create table parties (
  id serial primary key,
  code text unique not null,
  name text not null,
  company_name text,
  categories text[] not null default '{}',
  contact_person text, phone text, whatsapp text, email text,
  address text, city text, state text, pincode text,
  gstin text, designation text,
  mfr_status text, supplier_status text,
  profile jsonb not null default '{}',
  status text not null default 'active',
  notes text,
  created_by int, created_at timestamptz default now(), updated_at timestamptz default now()
);
create index on parties using gin (categories);

-- ───────── users, roles, permissions ─────────
create table roles (
  id serial primary key,
  key text unique not null,
  name text not null,
  description text,
  portal text not null default 'staff',
  is_system boolean not null default false
);
create table role_permissions (
  role_id int not null references roles(id) on delete cascade,
  module text not null,
  action text not null,
  primary key (role_id, module, action)
);
create table users (
  id serial primary key,
  username text unique not null,
  email text unique,
  employee_code text unique,
  full_name text not null,
  phone text, department text, designation text,
  password_hash text not null,
  status text not null default 'active' check (status in ('active','inactive','suspended')),
  is_super_admin boolean not null default false,
  must_change_password boolean not null default true,
  totp_secret_enc text,
  totp_enabled boolean not null default false,
  failed_attempts int not null default 0,
  locked_until timestamptz,
  last_login_at timestamptz, last_login_ip text,
  password_changed_at timestamptz,
  party_id int references parties(id),
  created_by int, created_at timestamptz default now(), updated_at timestamptz default now()
);
create table user_roles (
  user_id int not null references users(id) on delete cascade,
  role_id int not null references roles(id) on delete cascade,
  primary key (user_id, role_id)
);
create table sessions (
  id text primary key,
  user_id int not null references users(id) on delete cascade,
  created_at timestamptz default now(),
  expires_at timestamptz not null,
  last_seen_at timestamptz default now(),
  ip text, user_agent text,
  twofa_pending boolean not null default false,
  revoked_at timestamptz
);
create index on sessions (user_id);
create table login_history (
  id bigserial primary key,
  user_id int, identifier text, success boolean not null,
  reason text, ip text, user_agent text, suspicious boolean not null default false,
  created_at timestamptz default now()
);
create index on login_history (user_id, created_at desc);
create index on login_history (ip, created_at desc);
create table password_resets (
  id serial primary key,
  user_id int not null references users(id) on delete cascade,
  token_hash text,
  status text not null default 'requested',
  requested_at timestamptz default now(),
  expires_at timestamptz, used_at timestamptz, handled_by int
);
create table audit_logs (
  id bigserial primary key,
  user_id int, user_name text,
  action text not null, module text, record_type text, record_id text,
  old_value jsonb, new_value jsonb, reason text,
  ip text, user_agent text,
  created_at timestamptz default now()
);
create index on audit_logs (module, record_id);
create index on audit_logs (created_at desc);
create trigger trg_audit_immutable before update or delete on audit_logs for each row execute function forbid_change();

create table files (
  id serial primary key,
  name text not null, mime text, size int,
  storage text not null, blob_path text, data bytea,
  module text, record_id text,
  uploaded_by int, created_at timestamptz default now()
);

-- ───────── accounting core ─────────
create table accounts (
  id serial primary key,
  code text unique not null,
  name text not null,
  type text not null check (type in ('asset','liability','equity','income','expense')),
  subtype text not null,
  is_money boolean not null default false,
  party_id int references parties(id),
  meta jsonb not null default '{}',
  is_system boolean not null default false,
  active boolean not null default true,
  description text,
  created_at timestamptz default now()
);
create table journal_entries (
  id bigserial primary key,
  txn_no text unique not null,
  entry_date date not null,
  narration text,
  source_module text, source_type text, source_id text,
  status text not null default 'posted' check (status in ('posted','reversed','reversal')),
  reversal_of bigint references journal_entries(id),
  reversed_by bigint,
  reason text,
  created_by int, created_at timestamptz default now()
);
create index on journal_entries (source_type, source_id);
create index on journal_entries (entry_date);
create table journal_lines (
  id bigserial primary key,
  entry_id bigint not null references journal_entries(id),
  account_id int not null references accounts(id),
  party_id int references parties(id),
  debit numeric(14,2) not null default 0 check (debit >= 0),
  credit numeric(14,2) not null default 0 check (credit >= 0),
  memo text,
  check (debit = 0 or credit = 0),
  check (debit > 0 or credit > 0)
);
create index on journal_lines (entry_id);
create index on journal_lines (account_id);
create index on journal_lines (party_id);

create or replace function check_entry_balance() returns trigger as $$
declare d numeric; c numeric; n int;
begin
  select coalesce(sum(debit),0), coalesce(sum(credit),0), count(*) into d, c, n
    from journal_lines where entry_id = NEW.entry_id;
  if n < 2 or d <> c then
    raise exception 'Journal entry % is not balanced (Dr % / Cr %)', NEW.entry_id, d, c;
  end if;
  return null;
end $$ language plpgsql;
create constraint trigger trg_entry_balance after insert on journal_lines
  deferrable initially deferred for each row execute function check_entry_balance();
create trigger trg_lines_immutable before update or delete on journal_lines for each row execute function forbid_change();

create or replace function je_guard() returns trigger as $$
begin
  if TG_OP = 'DELETE' then
    raise exception 'Journal entries cannot be deleted. Post a reversal instead.';
  end if;
  if NEW.entry_date <> OLD.entry_date or NEW.txn_no <> OLD.txn_no
     or coalesce(NEW.source_id,'') <> coalesce(OLD.source_id,'')
     or coalesce(NEW.narration,'') <> coalesce(OLD.narration,'') then
    raise exception 'Posted journal entries cannot be edited. Post a reversal instead.';
  end if;
  return NEW;
end $$ language plpgsql;
create trigger trg_je_guard before update or delete on journal_entries for each row execute function je_guard();

-- ───────── approvals & notifications ─────────
create table approval_rules (
  id serial primary key,
  type text unique not null,
  label text,
  threshold numeric(14,2) not null default 0,
  approver_role text not null default 'super_admin',
  active boolean not null default true
);
create table approvals (
  id serial primary key,
  code text unique not null,
  type text not null,
  module text, record_type text, record_id int,
  title text, description text,
  amount numeric(14,2),
  requested_by int, department text,
  status text not null default 'pending' check (status in ('pending','approved','rejected','returned','cancelled','expired')),
  approver_role text, approver_id int,
  decided_at timestamptz, decision_note text,
  payload jsonb not null default '{}',
  documents int[] not null default '{}',
  history jsonb not null default '[]',
  created_at timestamptz default now()
);
create index on approvals (status);
create index on approvals (record_type, record_id);

create table notifications (
  id bigserial primary key,
  user_id int not null references users(id) on delete cascade,
  category text, title text not null, body text,
  module text, record_id text, link text,
  priority text not null default 'medium',
  action_required boolean not null default false,
  dedupe_key text,
  read_at timestamptz, acknowledged_at timestamptz, snoozed_until timestamptz, dismissed_at timestamptz,
  created_at timestamptz default now()
);
create unique index on notifications (user_id, dedupe_key) where dedupe_key is not null;
create index on notifications (user_id, created_at desc);

-- ───────── funding ─────────
create table funding_sources (
  id serial primary key,
  code text unique not null,
  kind text not null check (kind in ('loan','savings','borrowing','owner_capital','additional_capital','investment','grant','other')),
  party_id int references parties(id),
  title text, taken_by text,
  amount numeric(14,2) not null check (amount > 0),
  received_date date not null,
  receiving_account_id int references accounts(id),
  liability_account_id int references accounts(id),
  purpose text,
  return_required boolean not null default false,
  expected_return_date date,
  interest_applicable boolean not null default false,
  interest_rate numeric(7,3),
  interest_method text,
  details jsonb not null default '{}',
  status text not null default 'active',
  journal_entry_id bigint,
  documents int[] not null default '{}',
  notes text,
  created_by int, created_at timestamptz default now()
);
create table loan_schedule (
  id serial primary key,
  funding_id int not null references funding_sources(id),
  installment_no int not null,
  due_date date not null,
  opening_principal numeric(14,2), emi numeric(14,2), principal numeric(14,2), interest numeric(14,2),
  paid_amount numeric(14,2) not null default 0,
  paid_principal numeric(14,2) not null default 0,
  paid_interest numeric(14,2) not null default 0,
  status text not null default 'due'
);
create index on loan_schedule (funding_id, due_date);
create table funding_repayments (
  id serial primary key,
  code text unique not null,
  funding_id int not null references funding_sources(id),
  schedule_id int references loan_schedule(id),
  pay_date date not null,
  amount numeric(14,2) not null check (amount > 0),
  principal numeric(14,2) not null default 0,
  interest numeric(14,2) not null default 0,
  charges numeric(14,2) not null default 0,
  paid_from_account_id int references accounts(id),
  mode text, reference text,
  kind text not null default 'emi',
  status text not null default 'completed',
  allocation jsonb not null default '[]',
  journal_entry_id bigint, notes text,
  created_by int, created_at timestamptz default now()
);

-- ───────── trading ─────────
create table trading_entries (
  id serial primary key,
  account_id int not null references accounts(id),
  entry_date date not null,
  realized_pl numeric(14,2) not null default 0,
  unrealized_pl numeric(14,2) not null default 0,
  charges numeric(14,2) not null default 0,
  notes text,
  status text not null default 'posted',
  journal_entry_id bigint,
  created_by int, created_at timestamptz default now()
);
create index on trading_entries (account_id, entry_date);

-- ───────── transfers & payments ─────────
create table transfers (
  id serial primary key,
  code text unique not null,
  transfer_date date not null, transfer_time text,
  from_account_id int not null references accounts(id),
  to_account_id int not null references accounts(id),
  amount numeric(14,2) not null check (amount > 0),
  charges numeric(14,2) not null default 0,
  purpose text, mode text, reference text,
  status text not null default 'draft',
  approval_id int, journal_entry_id bigint, proof_file_id int,
  notes text, created_by int, approved_by int,
  created_at timestamptz default now(),
  check (from_account_id <> to_account_id)
);

create table payments (
  id serial primary key,
  code text unique not null,
  direction text not null check (direction in ('out','in')),
  pay_date date not null, pay_time text,
  party_id int references parties(id),
  account_id int references accounts(id),
  paid_personally_by int references parties(id),
  amount numeric(14,2) not null check (amount > 0),
  mode text, reference text, purpose text,
  against_type text, against_id int,
  status text not null default 'draft',
  assigned_to_party int references parties(id),
  requested_by int, approved_by int, verified_by int,
  approval_id int, journal_entry_id bigint, proof_file_id int,
  notes text, failure_reason text,
  created_by int, created_at timestamptz default now(), updated_at timestamptz default now()
);
create index on payments (against_type, against_id);
create index on payments (party_id);
create unique index payments_ref_unique on payments (account_id, reference) where reference is not null and reference <> '' and status in ('completed','submitted');

-- ───────── expenses (also powers Transport & Food sections) ─────────
create table expenses (
  id serial primary key,
  code text unique not null,
  category text not null, subcategory text,
  title text not null, description text,
  vendor_party_id int references parties(id), vendor_name text,
  expense_date date not null,
  quantity numeric(12,2),
  amount numeric(14,2) not null default 0 check (amount >= 0),
  tax_applicable boolean not null default false,
  tax_rate numeric(5,2) not null default 0,
  tax_amount numeric(14,2) not null default 0,
  tax_recoverable boolean not null default true,
  total numeric(14,2) not null default 0,
  accounting_class text not null default 'operating',
  expense_account_id int references accounts(id),
  department text,
  related_module text, related_id int, related_label text,
  purchase_order_id int,
  details jsonb not null default '{}',
  pay_mode text not null default 'later',
  paid_from_account_id int references accounts(id),
  paid_personally_by int references parties(id),
  payment_status text not null default 'unpaid',
  status text not null default 'draft',
  approval_id int, journal_entry_id bigint, bill_file_id int,
  notes text,
  created_by int, approved_by int,
  created_at timestamptz default now(), updated_at timestamptz default now()
);
create index on expenses (category);
create index on expenses (related_module, related_id);

-- ───────── inventory ─────────
create table locations (
  id serial primary key,
  name text unique not null,
  type text not null,
  address text,
  active boolean not null default true
);
create table products (
  id serial primary key,
  sku text unique not null,
  name text not null,
  category text, variant text, shade text, size text,
  unit text not null default 'pcs',
  base_cost numeric(14,2) not null default 0,
  selling_price numeric(14,2) not null default 0,
  mrp numeric(14,2) not null default 0,
  current_discount numeric(5,2) not null default 0,
  max_discount numeric(5,2) not null default 0,
  gst_rate numeric(5,2) not null default 18,
  hsn text,
  reorder_level numeric(12,2) not null default 0,
  manufacturer_id int references parties(id),
  status text not null default 'active',
  notes text,
  created_at timestamptz default now(), updated_at timestamptz default now()
);
create table batches (
  id serial primary key,
  product_id int not null references products(id),
  batch_no text not null,
  mfg_date date, expiry_date date,
  unit_cost numeric(14,4) not null default 0,
  received_date date,
  po_id int, grn_id int,
  unique (product_id, batch_no)
);
create table stock_movements (
  id bigserial primary key,
  code text,
  movement_date date not null default current_date,
  product_id int not null references products(id),
  batch_id int references batches(id),
  from_location_id int references locations(id),
  to_location_id int references locations(id),
  qty numeric(12,2) not null check (qty > 0),
  movement_type text not null,
  status text not null default 'completed',
  unit_cost numeric(14,4) not null default 0,
  ref_module text, ref_id int,
  reason text, received_by text,
  requested_by int, approved_by int, approval_id int,
  journal_entry_id bigint,
  created_at timestamptz default now(),
  check (from_location_id is not null or to_location_id is not null)
);
create index on stock_movements (product_id, batch_id);
create index on stock_movements (ref_module, ref_id);

create view stock_balances as
select product_id, batch_id, location_id, sum(q) as qty from (
  select product_id, batch_id, to_location_id as location_id, qty as q from stock_movements where status = 'completed' and to_location_id is not null
  union all
  select product_id, batch_id, from_location_id, -qty from stock_movements where status = 'completed' and from_location_id is not null
) x group by product_id, batch_id, location_id having sum(q) <> 0;

-- ───────── purchasing ─────────
create table purchase_orders (
  id serial primary key,
  code text unique not null,
  order_type text not null check (order_type in ('manufacturing','supply')),
  party_id int not null references parties(id),
  status text not null default 'draft',
  order_date date not null default current_date,
  representative text, representative_contact text,
  production_start date, expected_completion date, expected_dispatch date, expected_delivery date,
  delivery_location text, transport_responsibility text,
  shipping_charges numeric(14,2) not null default 0,
  special_conditions text,
  materials jsonb not null default '[]',
  cost_breakdown jsonb not null default '{}',
  extra_charges jsonb not null default '[]',
  subtotal numeric(14,2) not null default 0,
  gst_applicable boolean not null default false,
  gst_rate numeric(5,2) not null default 0,
  gst_amount numeric(14,2) not null default 0,
  total numeric(14,2) not null default 0,
  advance_amount numeric(14,2) not null default 0,
  payment_due_date date, payment_terms text,
  approval_id int, approved_by int, approved_at timestamptz,
  notes text, documents int[] not null default '{}',
  created_by int, created_at timestamptz default now(), updated_at timestamptz default now()
);
create table po_items (
  id serial primary key,
  po_id int not null references purchase_orders(id),
  product_id int references products(id),
  product_name text not null, category text, sku text, variant text, shade text, size text, unit text,
  description text,
  moq numeric(12,2),
  quantity numeric(12,2) not null check (quantity > 0),
  unit_price numeric(14,4) not null check (unit_price >= 0),
  amount numeric(14,2) not null,
  cost_parts jsonb not null default '{}',
  received_qty numeric(12,2) not null default 0,
  accepted_qty numeric(12,2) not null default 0,
  damaged_qty numeric(12,2) not null default 0
);
create table po_status_history (
  id serial primary key,
  po_id int not null references purchase_orders(id),
  status text not null, note text,
  by_user int, by_name text,
  created_at timestamptz default now()
);
create table po_change_requests (
  id serial primary key,
  po_id int not null references purchase_orders(id),
  requested_by int, requested_by_name text,
  changes jsonb not null, reason text,
  status text not null default 'pending',
  approval_id int,
  created_at timestamptz default now()
);
create table grns (
  id serial primary key,
  code text unique not null,
  po_id int references purchase_orders(id),
  party_id int references parties(id),
  dispatch_date date, receiving_date date not null,
  location_id int references locations(id),
  status text not null,
  received_by text, transport_details text,
  challan_file_id int, notes text,
  journal_entry_id bigint,
  created_by int, created_at timestamptz default now()
);
create table grn_items (
  id serial primary key,
  grn_id int not null references grns(id),
  po_item_id int references po_items(id),
  product_id int not null references products(id),
  batch_id int references batches(id),
  batch_no text, mfg_date date, expiry_date date,
  ordered_qty numeric(12,2) not null default 0,
  dispatched_qty numeric(12,2) not null default 0,
  received_qty numeric(12,2) not null default 0,
  accepted_qty numeric(12,2) not null default 0,
  damaged_qty numeric(12,2) not null default 0,
  missing_qty numeric(12,2) not null default 0,
  unit_cost numeric(14,4) not null default 0
);
create table purchase_bills (
  id serial primary key,
  code text unique not null,
  po_id int references purchase_orders(id),
  party_id int not null references parties(id),
  bill_no text not null, bill_date date not null,
  goods_value numeric(14,2) not null default 0,
  other_charges numeric(14,2) not null default 0,
  gst_amount numeric(14,2) not null default 0,
  total numeric(14,2) not null,
  status text not null default 'posted',
  journal_entry_id bigint, file_id int, notes text,
  created_by int, created_at timestamptz default now(),
  unique (party_id, bill_no)
);

-- ───────── sales ─────────
create table sales_orders (
  id serial primary key,
  code text unique not null,
  invoice_no text unique,
  channel text not null default 'offline',
  source_order_id text,
  customer_party_id int references parties(id),
  customer_name text, customer_phone text, customer_email text, customer_address text, customer_gstin text,
  place_of_supply text,
  order_date date not null,
  status text not null default 'confirmed',
  payment_status text not null default 'pending',
  fulfilment_status text not null default 'delivered',
  location_id int references locations(id),
  subtotal numeric(14,2) not null default 0,
  discount_total numeric(14,2) not null default 0,
  taxable_total numeric(14,2) not null default 0,
  tax_total numeric(14,2) not null default 0,
  shipping numeric(14,2) not null default 0,
  total numeric(14,2) not null default 0,
  payment_method text,
  notes text,
  journal_entry_id bigint, cogs_entry_id bigint,
  created_by int, created_at timestamptz default now(),
  unique (channel, source_order_id)
);
create table sales_items (
  id serial primary key,
  sales_order_id int not null references sales_orders(id),
  product_id int not null references products(id),
  sku text, name text, variant text, shade text,
  qty numeric(12,2) not null check (qty > 0),
  unit_price numeric(14,2) not null,
  discount numeric(14,2) not null default 0,
  taxable numeric(14,2) not null,
  gst_rate numeric(5,2) not null default 0,
  tax numeric(14,2) not null default 0,
  total numeric(14,2) not null,
  cost numeric(14,2) not null default 0,
  batches jsonb not null default '[]'
);

create table integration_log (
  id bigserial primary key,
  source text, event text, status text, message text, payload jsonb,
  created_at timestamptz default now()
);


`,
  },
  {
    version: 2,
    name: 'v2 modules: HR, payroll, events, influencers, campaigns, technology, documents, compliance, refunds, CRM, purchase requests, costing, tasks',
    sql: `
alter table parties add column if not exists deleted_at timestamptz;
alter table purchase_orders add column if not exists deleted_at timestamptz;
alter table purchase_orders add column if not exists revision int not null default 1;
alter table sales_items add column if not exists returned_qty numeric(12,2) not null default 0;
alter table funding_repayments add column if not exists paid_personally_by int references parties(id);
alter table sales_orders add column if not exists returned_total numeric(14,2) not null default 0;

create table if not exists records (
  id serial primary key,
  module text not null,
  code text unique not null,
  title text not null,
  status text not null default 'draft',
  party_id int references parties(id),
  user_id int references users(id),
  start_date date, end_date date, due_date date,
  amount numeric(14,2),
  data jsonb not null default '{}',
  files int[] not null default '{}',
  approval_id int,
  deleted_at timestamptz,
  created_by int, created_at timestamptz default now(),
  updated_by int, updated_at timestamptz default now()
);
create index if not exists records_module_idx on records (module, status);
create index if not exists records_party_idx on records (party_id);
create index if not exists records_user_idx on records (user_id);

create table if not exists employees (
  id serial primary key,
  code text unique not null,
  user_id int unique references users(id),
  party_id int references parties(id),
  full_name text not null,
  photo_file_id int,
  phone text, email text, address text, city text, state text, pincode text,
  department text, designation text,
  reporting_manager_id int references employees(id),
  joining_date date,
  employment_type text not null default 'full_time',
  salary_type text not null default 'monthly',
  fixed_salary numeric(14,2) not null default 0,
  salary_frequency text not null default 'monthly',
  work_location text,
  status text not null default 'active',
  leave_quota jsonb not null default '{}',
  documents int[] not null default '{}',
  bank_details text,
  notes text,
  exit_date date,
  created_by int, created_at timestamptz default now(), updated_at timestamptz default now()
);

create table if not exists attendance (
  id serial primary key,
  employee_id int not null references employees(id),
  day date not null,
  check_in timestamptz, check_out timestamptz,
  status text not null default 'present',
  minutes int,
  late boolean not null default false,
  source text not null default 'self',
  note text,
  correction jsonb,
  updated_by int, updated_at timestamptz default now(),
  unique (employee_id, day)
);

create table if not exists leave_requests (
  id serial primary key,
  code text unique not null,
  employee_id int not null references employees(id),
  leave_type text not null,
  start_date date not null, end_date date not null,
  days numeric(5,1) not null,
  half_day boolean not null default false,
  reason text, file_id int,
  status text not null default 'pending',
  decided_by int, decided_at timestamptz, decision_note text,
  created_at timestamptz default now()
);

create table if not exists holidays (
  id serial primary key,
  day date unique not null,
  name text not null,
  type text not null default 'public'
);

create table if not exists payroll_runs (
  id serial primary key,
  code text unique not null,
  period text not null,
  status text not null default 'draft',
  gross numeric(14,2) not null default 0,
  net numeric(14,2) not null default 0,
  approval_id int, journal_entry_id bigint,
  notes text,
  created_by int, created_at timestamptz default now(),
  unique (period)
);

create table if not exists payslips (
  id serial primary key,
  run_id int not null references payroll_runs(id),
  employee_id int not null references employees(id),
  working_days numeric(5,1) not null default 0,
  payable_days numeric(5,1) not null default 0,
  lop_days numeric(5,1) not null default 0,
  fixed numeric(14,2) not null default 0,
  earned numeric(14,2) not null default 0,
  allowances numeric(14,2) not null default 0,
  bonus numeric(14,2) not null default 0,
  incentives numeric(14,2) not null default 0,
  deductions numeric(14,2) not null default 0,
  statutory numeric(14,2) not null default 0,
  advance_recovery numeric(14,2) not null default 0,
  gross numeric(14,2) not null default 0,
  net numeric(14,2) not null default 0,
  status text not null default 'unpaid',
  notes text,
  unique (run_id, employee_id)
);

create table if not exists geo_cache (key text primary key, value jsonb not null, created_at timestamptz default now());
`,
    fn: async (c) => {
      const accounts: [string, string, string, string][] = [
        ['1310', 'Employee Advances', 'asset', 'employee_advance'],
        ['2300', 'Salary Payable', 'liability', 'salary_payable'],
        ['2310', 'Statutory Dues Payable (PF / ESI / TDS)', 'liability', 'statutory_payable'],
        ['5020', 'Settlement Losses & Write-offs', 'expense', 'settlement_loss'],
        ['6140', 'Rent & Office', 'expense', 'expense'],
        ['6150', 'Samples', 'expense', 'expense'],
        ['6160', 'Design & Creative', 'expense', 'expense'],
        ['6170', 'Trademark & Branding', 'expense', 'expense'],
        ['6180', 'Storage & Warehousing', 'expense', 'expense'],
        ['6190', 'Salaries & Wages', 'expense', 'salaries'],
      ];
      for (const [code, name, type, subtype] of accounts) {
        await c.query(`insert into accounts(code, name, type, subtype, is_system) values ($1,$2,$3,$4,true) on conflict (code) do nothing`, [code, name, type, subtype]);
      }
      const cats = [
        { name: 'Rent & Office', account: '6140', cls: 'operating' },
        { name: 'Samples', account: '6150', cls: 'operating' },
        { name: 'Design & Creative', account: '6160', cls: 'operating' },
        { name: 'Trademark & Branding', account: '6170', cls: 'operating' },
        { name: 'Storage & Warehousing', account: '6180', cls: 'operating' },
        { name: 'Salaries & Wages', account: '6190', cls: 'operating' },
        { name: 'Event Helpers', account: '6070', cls: 'operating' },
        { name: 'Printing & Labelling', account: '6000', cls: 'operating' },
        { name: 'Security Deposit (refundable)', account: '1300', cls: 'asset' },
      ];
      const r = await c.query(`select value from settings where key = 'expense_categories'`);
      const cur: any[] = r.rows[0]?.value || [];
      for (const x of cats) if (!cur.find((y) => y.name.toLowerCase() === x.name.toLowerCase())) cur.push(x);
      await c.query(`insert into settings(key, value) values ('expense_categories', $1) on conflict (key) do update set value = $1`, [JSON.stringify(cur)]);
      await c.query(`insert into settings(key, value) values ('hr', $1) on conflict (key) do nothing`, [JSON.stringify({
        leave_types: [{ key: 'casual', name: 'Casual leave', quota: 12, paid: true }, { key: 'sick', name: 'Sick leave', quota: 6, paid: true }, { key: 'unpaid', name: 'Unpaid leave', quota: 0, paid: false }],
        office_start: '10:00', late_after_minutes: 15, weekly_off: [0],
      })]);
      for (const [roleKey, grants] of Object.entries(V2_GRANTS)) {
        const role = await c.query(`select id from roles where key = $1`, [roleKey]);
        if (!role.rowCount) continue;
        for (const [mod, acts] of Object.entries(grants)) {
          for (const a of acts) await c.query(`insert into role_permissions(role_id, module, action) values ($1,$2,$3) on conflict do nothing`, [role.rows[0].id, mod, a]);
        }
      }
      const rules: [string, string, number, string][] = [
        ['purchase_request', 'Purchase request', 0, 'super_admin'],
        ['payroll', 'Payroll run', 0, 'finance_admin'],
        ['refund', 'Refund', 0, 'finance_admin'],
        ['influencer_collab', 'Influencer collaboration', 10000, 'super_admin'],
      ];
      for (const [type, label, threshold, role] of rules) {
        await c.query(`insert into approval_rules(type, label, threshold, approver_role) values ($1,$2,$3,$4) on conflict (type) do nothing`, [type, label, threshold, role]);
      }
    },
  },
  {
    version: 3,
    name: 'Super Admin edit/delete everywhere: soft-delete columns',
    sql: `
alter table payments add column if not exists deleted_at timestamptz;
alter table expenses add column if not exists deleted_at timestamptz;
alter table transfers add column if not exists deleted_at timestamptz;
alter table funding_sources add column if not exists deleted_at timestamptz;
alter table funding_repayments add column if not exists deleted_at timestamptz;
alter table trading_entries add column if not exists deleted_at timestamptz;
alter table sales_orders add column if not exists deleted_at timestamptz;
alter table grns add column if not exists deleted_at timestamptz;
alter table purchase_bills add column if not exists deleted_at timestamptz;
alter table stock_movements add column if not exists deleted_at timestamptz;
alter table products add column if not exists deleted_at timestamptz;
alter table employees add column if not exists deleted_at timestamptz;
`,
  },
  {
    version: 4,
    name: 'Costing: materials supplied to manufacturers, landed cost, GST on part of an order',
    sql: `
alter table locations add column if not exists party_id int references parties(id);
alter table po_items add column if not exists components jsonb not null default '[]';
alter table purchase_orders add column if not exists gst_taxable numeric(14,2);
alter table grn_items add column if not exists material_cost numeric(14,4) not null default 0;
alter table purchase_bills add column if not exists cost_targets jsonb;
create table if not exists cost_allocations (
  id bigserial primary key,
  source_type text not null,
  source_id int not null,
  po_id int,
  batch_id int references batches(id),
  grn_id int,
  amount numeric(14,2) not null,
  remaining numeric(14,2) not null default 0,
  per_unit numeric(14,6) not null default 0,
  to_cogs numeric(14,2) not null default 0,
  status text not null default 'active',
  created_at timestamptz default now()
);
create index if not exists cost_allocations_source on cost_allocations (source_type, source_id);
create index if not exists cost_allocations_grn on cost_allocations (grn_id);
create index if not exists cost_allocations_po on cost_allocations (po_id);
`,
  },
  {
    version: 5,
    name: 'GST-billed and without-GST stock',
    sql: `
alter table batches add column if not exists gst_billed boolean not null default false;
alter table po_items add column if not exists gst_qty numeric(12,2);
alter table grn_items add column if not exists gst_qty numeric(12,2) not null default 0;
alter table grn_items add column if not exists gst_batch_id int references batches(id);
alter table sales_orders add column if not exists stock_type text;
`,
  },
  {
    version: 6,
    name: 'GST claimable (input tax credit) percentage',
    sql: `
alter table purchase_orders add column if not exists itc_percent numeric(5,2) not null default 100;
alter table purchase_bills add column if not exists itc_percent numeric(5,2) not null default 100;
alter table purchase_bills add column if not exists gst_rate numeric(5,2);
alter table expenses add column if not exists itc_percent numeric(5,2) not null default 100;
`,
  },
];
