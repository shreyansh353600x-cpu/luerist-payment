'use client';
import React, { useState } from 'react';
import { useApi, useApp, PageHead, Stat, inr0, compact, qty, Seg, BarChart, Bars, Loading, ErrorBox, Badge, fdate, title } from '../ui';

const PERIODS: [string, string][] = [['today', 'Today'], ['7d', '7 days'], ['month', 'Month'], ['quarter', 'Quarter'], ['fy', 'This FY'], ['all', 'All time']];

export default function Dashboard() {
  const { me, can, nav } = useApp();
  const [period, setPeriod] = useState('fy');
  const { data: d, error } = useApi<any>(`dashboard?period=${period}`, [period]);
  const { data: appr } = useApi<any[]>(can('approvals') || can('approvals', 'approve') ? 'approvals' : null);
  const hour = new Date().getHours();
  const greet = hour < 12 ? 'Good morning' : hour < 17 ? 'Good afternoon' : 'Good evening';
  const quick: [string, string, boolean][] = [
    ['New order', '/purchase-orders/new', can('purchase_orders', 'create')],
    ['Record payment', '/payments?new=1', can('payments', 'create')],
    ['Record sale', '/sales/new', can('sales', 'create')],
    ['Add expense', '/expenses?new=1', can('expenses', 'create')],
    ['Transfer funds', '/accounts?transfer=1', can('transfers', 'create')],
    ['Add manufacturer', '/manufacturers?new=1', can('manufacturers', 'create')],
    ['Add supplier', '/suppliers?new=1', can('suppliers', 'create')],
    ['Add funding', '/funding?new=1', can('funding', 'create')],
    ['View approvals', '/approvals', can('approvals')],
  ];
  return (
    <div>
      <PageHead title={`${greet}, ${me.user.full_name.split(' ')[0]}`} sub={d ? `${fdate(d.period.from)} – ${fdate(d.period.to)}` : ' '}>
        <Seg opts={PERIODS} on={period} set={setPeriod} />
      </PageHead>
      <div className="row" style={{ marginBottom: 18 }}>
        {quick.filter((q) => q[2]).map(([l, to]) => <button key={to} className="btn sm" onClick={() => nav(to)}>+ {l}</button>)}
      </div>
      <ErrorBox error={error} />
      {!d && !error && <Loading />}
      {d?.financial && (
        <>
          <div className="section-title">Financial overview</div>
          <div className="grid g4">
            <Stat hero label="Available cash (all accounts)" value={inr0(d.financial.available_cash)} sub={`Wallet holders hold ${compact(d.financial.wallet_balance)}`} to="/accounts" />
            <Stat label="Revenue" value={inr0(d.financial.revenue)} sub={`${d.financial.sales_count} sales · gross ${compact(d.financial.total_sales)}`} to="/sales" />
            <Stat label="Net profit / loss" value={inr0(d.financial.net_profit)} tone={d.financial.net_profit >= 0 ? 'pos' : 'neg'} sub={`Gross profit ${compact(d.financial.gross_profit)}`} to="/reports" />
            <Stat label="Operating expenses" value={inr0(d.financial.total_expenses)} sub="Excludes cost of goods sold" to="/expenses" />
            <Stat label="Total funding received" value={inr0(d.financial.total_funding)} sub={`Capital ${compact(d.financial.total_investment)}`} to="/funding" />
            <Stat label="Outstanding loans" value={inr0(d.financial.outstanding_loan)} sub={`Received ${compact(d.financial.total_loan_received)}`} to="/funding?kind=loan" />
            <Stat label="Borrowed money due" value={inr0(d.financial.outstanding_borrowed)} sub={`Borrowed ${compact(d.financial.borrowed_amount)}`} to="/funding?kind=borrowing" />
            <Stat label="Pending payments (we owe)" value={inr0(d.financial.pending_payments)} sub={`Receivable ${compact(d.financial.receivables)}`} to="/payments" />
            <Stat label="Trading profit / loss" value={inr0(d.financial.trading_result)} tone={d.financial.trading_result >= 0 ? 'pos' : 'neg'} sub="Realized, net of charges" to="/trading" />
            <Stat label="Operating profit" value={inr0(d.financial.operating_profit)} tone={d.financial.operating_profit >= 0 ? 'pos' : 'neg'} sub="Before trading & grants" to="/reports" />
            <Stat label="GST payable (net)" value={inr0(d.financial.gst_payable)} sub="Output − input credit" to="/reports?tab=gst" />
            <Stat label="Wallet holders' balance" value={inr0(d.financial.wallet_balance)} to="/wallets" />
          </div>
          <div className="grid g3 mt">
            <div className="card card-pad span2">
              <h3>Revenue, expenses & profit — last 12 months</h3>
              {d.monthly?.length ? (
                <BarChart data={d.monthly.map((m: any) => ({ ...m, label: new Date(m.month + '-01').toLocaleDateString('en-IN', { month: 'short' }) }))}
                  series={[{ k: 'revenue', label: 'Revenue', color: '#5a1325' }, { k: 'expenses', label: 'Expenses', color: '#c9a3ad' }, { k: 'profit', label: 'Net profit', color: '#18794e' }]} />
              ) : <div className="muted">No entries yet</div>}
            </div>
            <div className="card card-pad">
              <h3>Cash by account</h3>
              <Bars items={(d.cash_by_account || []).slice(0, 8).map((a: any) => ({ name: a.name, value: a.balance }))} />
              <h3 className="mt2">Where money went</h3>
              <Bars items={d.expense_mix || []} />
            </div>
          </div>
        </>
      )}
      {d?.operations && (
        <>
          <div className="section-title">Operations</div>
          <div className="grid g4">
            <Stat label="Active manufacturers" value={d.operations.active_manufacturers} sub={`${d.operations.active_suppliers} active suppliers`} to="/manufacturers" />
            <Stat label="Orders awaiting approval" value={d.operations.pending_order_approvals} to="/purchase-orders?status=pending_approval" />
            <Stat label="Under production" value={d.operations.in_production} sub={`${d.operations.awaiting_production} approved / sent`} to="/purchase-orders?status=in_production" />
            <Stat label="Ready for dispatch" value={d.operations.ready_for_dispatch} to="/purchase-orders?status=ready_for_dispatch" />
            <Stat label="Delayed orders" value={d.operations.delayed_orders} tone={d.operations.delayed_orders ? 'neg' : ''} to="/purchase-orders?late=1" />
            <Stat label="Pending approvals" value={d.operations.pending_approvals} to="/approvals" />
            <Stat label="Due to manufacturers" value={inr0(d.operations.manufacturer_payable)} to="/manufacturers" />
            <Stat label="Due to suppliers" value={inr0(d.operations.supplier_payable)} to="/suppliers" />
          </div>
        </>
      )}
      {d?.inventory && (
        <>
          <div className="section-title">Inventory & sales</div>
          <div className="grid g4">
            <Stat label="Today's sales" value={inr0(d.inventory.sales_today)} sub={`${d.inventory.sales_today_count} orders`} to="/sales" />
            <Stat label="This month's sales" value={inr0(d.inventory.sales_month)} to="/sales" />
            <Stat label="Sellable units in stock" value={qty(d.inventory.available_units)} sub={`Stock value ${compact(d.inventory.stock_value)}`} to="/inventory" />
            <Stat label="Low stock / near expiry" value={`${d.inventory.low_stock.length} / ${d.inventory.near_expiry_batches}`} sub="Products / batches (90 days)" tone={d.inventory.low_stock.length ? 'neg' : ''} to="/inventory?tab=alerts" />
          </div>
          <div className="grid g2 mt">
            <div className="card card-pad">
              <h3>Best sellers (period)</h3>
              <Bars items={(d.inventory.top_products || []).map((p: any) => ({ name: `${p.name}${p.shade ? ' – ' + p.shade : ''}`, value: Number(p.qty) }))} fmt={(n) => `${qty(n)} units`} />
            </div>
            <div className="card card-pad">
              <h3>Low stock</h3>
              {d.inventory.low_stock.length ? d.inventory.low_stock.map((p: any) => (
                <div key={p.id} className="row between" style={{ padding: '6px 0', borderBottom: '1px solid var(--line-2)' }}>
                  <span>{p.name}{p.shade ? ` – ${p.shade}` : ''} <span className="small muted">{p.sku}</span></span>
                  <Badge s={Number(p.qty) <= 0 ? 'overdue' : 'pending'}>{qty(p.qty)} left</Badge>
                </div>
              )) : <div className="muted small">All products above reorder level</div>}
            </div>
          </div>
        </>
      )}
      {appr && appr.filter((a) => a.can_decide).length > 0 && (
        <>
          <div className="section-title">Waiting for your approval</div>
          <div className="card">
            {appr.filter((a) => a.can_decide).slice(0, 6).map((a) => (
              <div key={a.id} className="row between" style={{ padding: '12px 18px', borderBottom: '1px solid var(--line-2)', cursor: 'pointer' }} onClick={() => nav(`/approvals?open=${a.id}`)}>
                <div><b>{a.title}</b><div className="small muted">{a.code} · {title(a.type)} · by {a.requested_by_name}</div></div>
                <div className="row">{a.amount != null && <b>{inr0(a.amount)}</b>}<Badge s="pending" /></div>
              </div>
            ))}
          </div>
        </>
      )}
      {d && !d.financial && !d.operations && !d.inventory && (
        <div className="card card-pad">
          <h3>Your workspace</h3>
          <p className="muted">Your role gives you access to: {Object.keys(me.perms).map(title).join(', ') || 'your profile and notifications'}.</p>
        </div>
      )}
    </div>
  );
}
