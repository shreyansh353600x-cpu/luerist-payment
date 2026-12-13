// Database migrations for LUÉRIST ERP. Each entry runs once, in order, inside a transaction.
export const MIGRATIONS: { version: number; name: string; sql: string }[] = [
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
];
