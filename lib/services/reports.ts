import { q, one } from '../db';
import { Ctx, need, can } from '../auth';
import { r2, today, fyRange, addDays } from '../util';
import { SELLABLE } from './inventory';

function period(f: any) {
  const t = today();
  const p = f.period || 'fy';
  let from = f.from;
  let to = f.to || t;
  if (!from) {
    if (p === 'today') from = t;
    else if (p === 'yesterday') { from = addDays(t, -1); to = from; }
    else if (p === '7d') from = addDays(t, -6);
    else if (p === 'month') from = t.slice(0, 8) + '01';
    else if (p === 'last_month') {
      const d = new Date(t.slice(0, 8) + '01');
      d.setUTCMonth(d.getUTCMonth() - 1);
      from = d.toISOString().slice(0, 10);
      to = addDays(t.slice(0, 8) + '01', -1);
    } else if (p === 'quarter') {
      const [y, m] = t.split('-').map(Number);
      const qm = Math.floor((m - 1) / 3) * 3 + 1;
      from = `${y}-${String(qm).padStart(2, '0')}-01`;
    } else if (p === 'year') from = `${t.slice(0, 4)}-01-01`;
    else if (p === 'all') from = '1900-01-01';
    else from = fyRange(t).from;
  }
  return { from, to };
}

async function sumBy(where: string, params: any[], sign = 'credit - debit') {
  const r = await one<any>(
    `select coalesce(sum(l.${sign.split(' - ')[0]} - l.${sign.split(' - ')[1]}),0) as v from journal_lines l join journal_entries e on e.id = l.entry_id join accounts a on a.id = l.account_id where ${where}`,
    params,
  );
  return r2(r?.v || 0);
}

export async function profitAndLoss(from: string, to: string) {
  const rows = await q<any>(
    `select a.id, a.code, a.name, a.type, a.subtype, coalesce(sum(l.credit - l.debit),0) as net
     from accounts a left join journal_lines l on l.account_id = a.id
       and l.entry_id in (select id from journal_entries where entry_date between $1 and $2)
     where a.type in ('income','expense') group by a.id order by a.code`,
    [from, to],
  );
  const income = rows.filter((r) => r.type === 'income' && Number(r.net) !== 0);
  const expense = rows.filter((r) => r.type === 'expense' && Number(r.net) !== 0).map((r) => ({ ...r, net: -Number(r.net) }));
  const revenue = r2(income.filter((r) => ['sales', 'shipping_income', 'contra_revenue'].includes(r.subtype)).reduce((s, r) => s + Number(r.net), 0));
  const cogs = r2(expense.filter((r) => r.subtype === 'cogs').reduce((s, r) => s + Number(r.net), 0));
  const trading = r2(income.filter((r) => r.subtype === 'trading_pl').reduce((s, r) => s + Number(r.net), 0) - expense.filter((r) => r.subtype === 'trading_charges').reduce((s, r) => s + Number(r.net), 0));
  const otherIncome = r2(income.filter((r) => ['grant_income', 'other_income'].includes(r.subtype)).reduce((s, r) => s + Number(r.net), 0));
  const opex = r2(expense.filter((r) => !['cogs', 'trading_charges'].includes(r.subtype)).reduce((s, r) => s + Number(r.net), 0));
  const gross = r2(revenue - cogs);
  const operating = r2(gross - opex);
  const net = r2(operating + trading + otherIncome);
  return { from, to, income, expense, revenue, cogs, gross_profit: gross, operating_expenses: opex, operating_profit: operating, trading_result: trading, other_income: otherIncome, net_profit: net };
}

export async function trialBalance(to: string) {
  const rows = await q<any>(
    `select a.id, a.code, a.name, a.type, a.subtype, coalesce(sum(l.debit),0) as debit, coalesce(sum(l.credit),0) as credit
     from accounts a left join journal_lines l on l.account_id = a.id and l.entry_id in (select id from journal_entries where entry_date <= $1)
     group by a.id order by a.code`,
    [to],
  );
  const out = rows
    .map((r) => {
      const b = r2(Number(r.debit) - Number(r.credit));
      return { ...r, dr_balance: b > 0 ? b : 0, cr_balance: b < 0 ? -b : 0 };
    })
    .filter((r) => r.debit || r.credit);
  return { to, rows: out, total_dr: r2(out.reduce((s, r) => s + r.dr_balance, 0)), total_cr: r2(out.reduce((s, r) => s + r.cr_balance, 0)) };
}

export async function balanceSheet(to: string) {
  const tb = await trialBalance(to);
  const pick = (t: string) => tb.rows.filter((r) => r.type === t);
  const assets = pick('asset').map((r) => ({ ...r, amount: r2(r.dr_balance - r.cr_balance) })).filter((r) => r.amount !== 0);
  const liabilities = pick('liability').map((r) => ({ ...r, amount: r2(r.cr_balance - r.dr_balance) })).filter((r) => r.amount !== 0);
  const equity = pick('equity').map((r) => ({ ...r, amount: r2(r.cr_balance - r.dr_balance) })).filter((r) => r.amount !== 0);
  const retained = r2(tb.rows.filter((r) => r.type === 'income' || r.type === 'expense').reduce((s, r) => s + r.cr_balance - r.dr_balance, 0));
  const totalAssets = r2(assets.reduce((s, r) => s + r.amount, 0));
  const totalLiab = r2(liabilities.reduce((s, r) => s + r.amount, 0));
  const totalEq = r2(equity.reduce((s, r) => s + r.amount, 0) + retained);
  return { to, assets, liabilities, equity, retained_earnings: retained, total_assets: totalAssets, total_liabilities: totalLiab, total_equity: totalEq, balanced: Math.abs(totalAssets - totalLiab - totalEq) < 0.05 };
}

/** Cash flow (direct method): every movement on money accounts, classified by the other side of the entry. */
export async function cashFlow(from: string, to: string) {
  const rows = await q<any>(
    `with m as (
       select l.entry_id, sum(l.debit - l.credit) as cash from journal_lines l join accounts a on a.id = l.account_id
       join journal_entries e on e.id = l.entry_id where a.is_money and e.entry_date between $1 and $2 group by l.entry_id having sum(l.debit - l.credit) <> 0
     ), other as (
       select l.entry_id, a.type, a.subtype, sum(abs(l.debit - l.credit)) as w from journal_lines l join accounts a on a.id = l.account_id
       where l.entry_id in (select entry_id from m) and not a.is_money group by l.entry_id, a.type, a.subtype
     ), cls as (
       select distinct on (entry_id) entry_id, type, subtype from other order by entry_id, w desc
     )
     select coalesce(cls.subtype, 'internal') as subtype, coalesce(cls.type, 'internal') as type, sum(m.cash) as cash, count(*) as n
     from m left join cls on cls.entry_id = m.entry_id group by 1, 2`,
    [from, to],
  );
  const group = (r: any) => {
    if (['loan', 'borrowing', 'savings_payable', 'capital', 'investment', 'opening_equity'].includes(r.subtype)) return 'financing';
    if (['fixed_asset', 'trading_pl', 'trading_charges'].includes(r.subtype)) return 'investing';
    if (r.subtype === 'finance_cost') return 'financing';
    return 'operating';
  };
  const lines = rows.map((r) => ({ ...r, cash: r2(r.cash), group: group(r) }));
  const sum = (g: string) => r2(lines.filter((l) => l.group === g).reduce((s, l) => s + l.cash, 0));
  const opening = await one<any>(
    `select coalesce(sum(l.debit - l.credit),0) as b from journal_lines l join accounts a on a.id = l.account_id join journal_entries e on e.id = l.entry_id where a.is_money and e.entry_date < $1`,
    [from],
  );
  const op = sum('operating'), inv = sum('investing'), fin = sum('financing');
  return { from, to, lines, operating: op, investing: inv, financing: fin, net_change: r2(op + inv + fin), opening_cash: r2(opening?.b || 0), closing_cash: r2(Number(opening?.b || 0) + op + inv + fin) };
}

export async function dashboard(ctx: Ctx, f: any) {
  const { from, to } = period(f);
  const t = today();
  const out: any = { period: { from, to }, sections: [] };

  if (can(ctx, 'funding', 'view') || can(ctx, 'ledger', 'view') || can(ctx, 'reports', 'view')) {
    const pl = await profitAndLoss(from, to);
    const bal = await q<any>(
      `select a.subtype, sum(l.debit - l.credit) as b from journal_lines l join accounts a on a.id = l.account_id group by a.subtype`,
    );
    const B = (s: string) => r2(Number(bal.find((x) => x.subtype === s)?.b || 0));
    const funding = await one<any>(
      `select coalesce(sum(amount) filter (where status <> 'cancelled'),0) as total,
              coalesce(sum(amount) filter (where kind='loan' and status <> 'cancelled'),0) as loans,
              coalesce(sum(amount) filter (where kind in ('owner_capital','additional_capital','investment') and status <> 'cancelled'),0) as investment,
              coalesce(sum(amount) filter (where kind='borrowing' and status <> 'cancelled'),0) as borrowed
       from funding_sources where deleted_at is null`,
    );
    const cash = await one<any>(`select coalesce(sum(l.debit - l.credit),0) as b from journal_lines l join accounts a on a.id = l.account_id where a.is_money`);
    const walletCash = B('wallet');
    const salesGross = await one<any>(`select coalesce(sum(total),0) as v, count(*) as n from sales_orders where status <> 'cancelled' and order_date between $1 and $2`, [from, to]);
    out.financial = {
      total_funding: funding.total, available_cash: r2(cash.b), total_investment: funding.investment, total_loan_received: funding.loans,
      outstanding_loan: -B('loan'), borrowed_amount: funding.borrowed, outstanding_borrowed: -B('borrowing'),
      pending_payments: r2(-(B('ap') + B('grnb') + B('reimb_payable'))), receivables: B('ar'),
      total_expenses: pl.operating_expenses, total_sales: r2(salesGross.v), sales_count: Number(salesGross.n), revenue: pl.revenue,
      gross_profit: pl.gross_profit, net_profit: pl.net_profit, operating_profit: pl.operating_profit, trading_result: pl.trading_result, wallet_balance: walletCash,
      gst_payable: r2(-(B('gst_output') + B('gst_input'))),
    };
    const monthly = await q<any>(
      `select to_char(e.entry_date, 'YYYY-MM') as month,
         sum(case when a.subtype in ('sales','shipping_income','contra_revenue') then l.credit - l.debit else 0 end) as revenue,
         sum(case when a.type = 'expense' and a.subtype not in ('trading_charges') then l.debit - l.credit else 0 end) as expenses,
         sum(case when a.type in ('income','expense') then l.credit - l.debit else 0 end) as profit
       from journal_lines l join journal_entries e on e.id = l.entry_id join accounts a on a.id = l.account_id
       where e.entry_date >= ($1::date - interval '11 months') group by 1 order by 1`,
      [t.slice(0, 8) + '01'],
    );
    out.monthly = monthly.map((m) => ({ month: m.month, revenue: r2(m.revenue), expenses: r2(m.expenses), profit: r2(m.profit) }));
    out.cash_by_account = (
      await q<any>(`select a.id, a.name, a.subtype, coalesce(sum(l.debit - l.credit),0) as balance from accounts a left join journal_lines l on l.account_id = a.id where a.is_money and a.active group by a.id order by balance desc`)
    ).map((x) => ({ ...x, balance: r2(x.balance) }));
    out.expense_mix = (
      await q<any>(
        `select a.name, sum(l.debit - l.credit) as v from journal_lines l join journal_entries e on e.id = l.entry_id join accounts a on a.id = l.account_id
         where a.type = 'expense' and a.subtype not in ('cogs') and e.entry_date between $1 and $2 group by a.name having sum(l.debit - l.credit) > 0 order by v desc limit 8`,
        [from, to],
      )
    ).map((x) => ({ name: x.name, value: r2(x.v) }));
    out.sections.push('financial');
  }

  if (can(ctx, 'purchase_orders', 'view') || can(ctx, 'manufacturers', 'view') || can(ctx, 'inventory', 'view')) {
    const ops = await one<any>(
      `select
        (select count(*) from parties where 'manufacturer' = any(categories) and mfr_status = 'active') as active_manufacturers,
        (select count(*) from parties where 'supplier' = any(categories) and supplier_status = 'active') as active_suppliers,
        (select count(*) from purchase_orders where status = 'pending_approval') as pending_order_approvals,
        (select count(*) from purchase_orders where status in ('manufacturing_started','in_production','production_completed')) as in_production,
        (select count(*) from purchase_orders where status = 'ready_for_dispatch') as ready_for_dispatch,
        (select count(*) from purchase_orders where status in ('approved','sent','accepted') ) as awaiting_production,
        (select count(*) from purchase_orders where status = 'delayed' or (expected_delivery < $1 and status not in ('delivered','completed','cancelled','rejected','draft','pending_approval'))) as delayed_orders,
        (select count(*) from approvals where status = 'pending') as pending_approvals`,
      [t],
    );
    const supplierDue = await one<any>(
      `select coalesce(sum(l.credit - l.debit),0) as v from journal_lines l join accounts a on a.id = l.account_id join parties p on p.id = l.party_id
       where a.subtype in ('ap','grnb') and 'supplier' = any(p.categories)`,
    );
    const mfrDue = await one<any>(
      `select coalesce(sum(l.credit - l.debit),0) as v from journal_lines l join accounts a on a.id = l.account_id join parties p on p.id = l.party_id
       where a.subtype in ('ap','grnb') and 'manufacturer' = any(p.categories)`,
    );
    out.operations = { ...ops, supplier_payable: r2(supplierDue.v), manufacturer_payable: r2(mfrDue.v) };
    out.sections.push('operations');
  }

  if (can(ctx, 'inventory', 'view') || can(ctx, 'sales', 'view')) {
    const inv = await one<any>(
      `select coalesce(sum(b.qty) filter (where l.type = any($1) and (bt.expiry_date is null or bt.expiry_date >= $2)),0) as available_units,
              coalesce(sum(b.qty * coalesce(bt.unit_cost,p.base_cost)),0) as stock_value
       from stock_balances b join locations l on l.id = b.location_id join products p on p.id = b.product_id left join batches bt on bt.id = b.batch_id`,
      [SELLABLE, t],
    );
    const low = await q<any>(
      `select p.id, p.sku, p.name, p.shade, p.reorder_level, coalesce(sum(b.qty),0) as qty from products p
       left join stock_balances b on b.product_id = p.id and b.location_id in (select id from locations where type = any($1))
       where p.status = 'active' and p.reorder_level > 0 group by p.id having coalesce(sum(b.qty),0) <= p.reorder_level order by qty limit 10`,
      [SELLABLE],
    );
    const exp = await one<any>(
      `select count(distinct bt.id) as n from batches bt join stock_balances s on s.batch_id = bt.id where s.qty > 0 and bt.expiry_date is not null and bt.expiry_date <= $1`,
      [addDays(t, 90)],
    );
    const sales = await one<any>(
      `select coalesce(sum(total) filter (where order_date = $1),0) as today, coalesce(sum(total) filter (where order_date >= $2),0) as month,
              count(*) filter (where order_date = $1) as today_count
       from sales_orders where status <> 'cancelled'`,
      [t, t.slice(0, 8) + '01'],
    );
    const top = await q<any>(
      `select i.name, i.shade, sum(i.qty) as qty, sum(i.taxable) as revenue from sales_items i join sales_orders s on s.id = i.sales_order_id
       where s.status <> 'cancelled' and s.order_date between $1 and $2 group by i.name, i.shade order by qty desc limit 6`,
      [from, to],
    );
    out.inventory = { available_units: Number(inv.available_units), stock_value: r2(inv.stock_value), low_stock: low, near_expiry_batches: Number(exp.n), sales_today: r2(sales.today), sales_month: r2(sales.month), sales_today_count: Number(sales.today_count), top_products: top };
    out.sections.push('inventory');
  }
  out.my = {
    approvals: (await q<any>(`select count(*) as n from approvals where status = 'pending'`))[0].n,
    unread: (await q<any>(`select count(*) as n from notifications where user_id = $1 and read_at is null and dismissed_at is null`, [ctx.user.id]))[0].n,
  };
  return out;
}

export async function reportsBundle(ctx: Ctx, kind: string, f: any) {
  need(ctx, kind === 'trial_balance' ? 'ledger' : 'reports', 'view');
  const { from, to } = period(f);
  if (kind === 'pnl') return profitAndLoss(from, to);
  if (kind === 'balance_sheet') return balanceSheet(to);
  if (kind === 'trial_balance') return trialBalance(to);
  if (kind === 'cash_flow') return cashFlow(from, to);
  if (kind === 'party_balances') {
    return q<any>(
      `select p.id, p.code, p.name, p.categories,
         coalesce(sum(l.credit - l.debit) filter (where a.subtype in ('ap','grnb')),0) as payable,
         coalesce(sum(l.debit - l.credit) filter (where a.subtype = 'ar'),0) as receivable,
         coalesce(sum(l.credit - l.debit) filter (where a.subtype = 'reimb_payable'),0) as reimbursement,
         coalesce(sum(l.credit - l.debit) filter (where a.subtype in ('loan','borrowing','savings_payable')),0) as funding_liability
       from parties p join journal_lines l on l.party_id = p.id join accounts a on a.id = l.account_id group by p.id order by p.name`,
    );
  }
  if (kind === 'gst') {
    const r = await one<any>(
      `select coalesce(sum(l.credit - l.debit) filter (where a.subtype = 'gst_output'),0) as output_tax,
              coalesce(sum(l.debit - l.credit) filter (where a.subtype = 'gst_input'),0) as input_credit
       from journal_lines l join journal_entries e on e.id = l.entry_id join accounts a on a.id = l.account_id where e.entry_date between $1 and $2`,
      [from, to],
    );
    // Input tax credit register: every purchase bill and expense with GST — how much can be claimed
    const bills = await q<any>(
      `select 'Vendor bill' as doc_type, b.id, b.code, b.bill_no as doc_no, b.bill_date as doc_date, p.name as party, p.gstin, po.code as order_code,
         (b.goods_value + b.other_charges) as taxable, b.gst_rate as rate, b.gst_amount as gst, b.itc_percent,
         round(b.gst_amount * b.itc_percent / 100, 2) as claimable
       from purchase_bills b join parties p on p.id = b.party_id left join purchase_orders po on po.id = b.po_id
       where b.status = 'posted' and b.deleted_at is null and b.gst_amount > 0 and b.bill_date between $1 and $2`,
      [from, to],
    );
    const exps = await q<any>(
      `select case when e.category = 'Transport' then 'Transport' else 'Expense' end as doc_type, e.id, e.code, e.details->>'bill_no' as doc_no, e.expense_date as doc_date,
         coalesce(p.name, e.vendor_name) as party, p.gstin, po.code as order_code, e.amount as taxable, e.tax_rate as rate, e.tax_amount as gst,
         case when e.tax_recoverable then e.itc_percent else 0 end as itc_percent,
         round(e.tax_amount * (case when e.tax_recoverable then e.itc_percent else 0 end) / 100, 2) as claimable
       from expenses e left join parties p on p.id = e.vendor_party_id left join purchase_orders po on po.id = e.purchase_order_id
       where e.status = 'approved' and e.deleted_at is null and e.tax_amount > 0 and e.expense_date between $1 and $2`,
      [from, to],
    );
    const itc = [...bills, ...exps].map((x) => ({ ...x, taxable: r2(x.taxable), gst: r2(x.gst), claimable: r2(x.claimable), not_claimable: r2(Number(x.gst) - Number(x.claimable)) }))
      .sort((a, b) => String(a.doc_date).localeCompare(String(b.doc_date)));
    // GST on open orders that hasn't been billed yet — becomes claimable once the vendor's GST invoice is recorded
    const expected = await q<any>(
      `select po.id, po.code, p.name as party, p.gstin, po.gst_rate as rate, po.gst_taxable, po.gst_amount as order_gst, po.itc_percent,
         coalesce((select sum(b.gst_amount) from purchase_bills b where b.po_id = po.id and b.status = 'posted' and b.deleted_at is null),0) as billed_gst
       from purchase_orders po join parties p on p.id = po.party_id
       where po.deleted_at is null and po.gst_applicable and po.gst_amount > 0 and po.status not in ('draft','pending_approval','rejected','cancelled')`,
    );
    const open = expected.map((x) => {
      const left = Math.max(0, r2(Number(x.order_gst) - Number(x.billed_gst)));
      return { ...x, gst_pending: left, claimable_later: r2((left * Number(x.itc_percent)) / 100) };
    }).filter((x) => x.gst_pending > 0);
    const sales = await one<any>(
      `select coalesce(sum(taxable_total),0) as taxable, coalesce(sum(tax_total),0) as tax, count(*) as n from sales_orders where status <> 'cancelled' and deleted_at is null and order_date between $1 and $2`,
      [from, to],
    );
    return {
      from, to, ...r, net_payable: r2(Number(r.output_tax) - Number(r.input_credit)), itc, open_orders: open, sales,
      totals: {
        gst_paid: r2(itc.reduce((a, x) => a + x.gst, 0)), claimable: r2(itc.reduce((a, x) => a + x.claimable, 0)), not_claimable: r2(itc.reduce((a, x) => a + x.not_claimable, 0)),
        claimable_later: r2(open.reduce((a, x) => a + x.claimable_later, 0)),
      },
    };
  }
  throw new Error('Unknown report');
}

export { period };
