'use client';
import React, { useEffect, useState } from 'react';
import { useApi, useApp, useAction, useAsk, post, get, PageHead, Table, Badge, Drawer, KV, inr, inr0, fdate, fdt, title, Tabs, Files, Loading, AccountPicker, Field, qty } from '../ui';

export function Approvals() {
  const { query, nav } = useApp();
  const [status, setStatus] = useState('pending');
  const { data } = useApi<any[]>(`approvals?status=${status}`, [status]);
  const open = query.get('open');
  return (
    <div>
      <PageHead title="Approvals" sub="Orders, payments, expenses, transfers, stock adjustments and change requests that need a decision" />
      <Tabs tabs={[['pending', 'Pending'], ['approved', 'Approved'], ['rejected', 'Rejected'], ['returned', 'Returned'], ['all', 'All']]} on={status} set={setStatus} />
      <div className="card">
        <Table rows={data} bulk={{ name: 'approvals', noDelete: true }} onRow={(r) => nav(`/approvals?open=${r.id}`)} cols={[
          { k: 'code', label: 'Request', render: (r) => <span className="mono">{r.code}</span> },
          { k: 'title', label: 'Details', render: (r) => <div><b>{r.title}</b><div className="small muted">{title(r.type)}{r.description ? ' · ' + r.description : ''}</div></div> },
          { k: 'requested_by_name', label: 'Requested by', render: (r) => <div>{r.requested_by_name || 'System'}<div className="small muted">{fdt(r.created_at)}</div></div> },
          { k: 'amount', label: 'Amount', money: true, render: (r) => (r.amount != null ? inr(r.amount) : '—') },
          { k: 'approver_role', label: 'Approver', render: (r) => title(r.approver_role) },
          { k: 'status', label: 'Status', render: (r) => <div><Badge s={r.status} />{r.can_decide && <div className="small" style={{ color: 'var(--cherry)', marginTop: 3 }}>Your decision</div>}</div> },
        ]} empty={<div className="empty"><b>All clear</b>Nothing is waiting for approval.</div>} />
      </div>
      {open && <ApprovalDrawer id={Number(open)} onClose={() => nav('/approvals')} />}
    </div>
  );
}

function RecordView({ a }: { a: any }) {
  const r = a.record;
  if (!r) return null;
  if (r.error) return <div className="warn-box">{r.error}</div>;
  if (a.record_type === 'purchase_order') {
    return (
      <div className="stack">
        {a.payload?.restore_status && <div className="warn-box small">Revision {a.payload.revision} of an order that was already <b>{title(a.payload.restore_status)}</b>. Total {inr(a.payload.previous_total)} → <b>{inr(r.total)}</b>. Approving keeps it as {title(a.payload.restore_status)}; rejecting restores the previous version.</div>}
        {a.payload?.snapshot?.items && <div className="small muted">Before: {a.payload.snapshot.items.map((i: any) => `${i.product_name}${i.shade ? ' – ' + i.shade : ''} ${Number(i.quantity)} × ${inr(i.unit_price)}`).join(' · ')}</div>}
        <KV items={[['Party', r.party_name], ['Order type', title(r.order_type)], ['Order date', fdate(r.order_date)], ['Expected delivery', fdate(r.expected_delivery)], ['Payment due', fdate(r.payment_due_date)], ['Transport by', r.transport_responsibility], ['GST', r.gst_applicable ? `${r.gst_rate}% · ${inr(r.gst_amount)}` : 'Not applicable'], ['Advance agreed', inr(r.advance_amount)], ['Total', <b key="t">{inr(r.total)}</b>]]} />
        <div className="card"><Table search={false} rows={r.items} cols={[{ k: 'product_name', label: 'Product', render: (i) => `${i.product_name}${i.shade ? ' – ' + i.shade : ''}` }, { k: 'moq', label: 'MOQ', num: true }, { k: 'quantity', label: 'Qty', num: true }, { k: 'unit_price', label: 'Rate', money: true }, { k: 'amount', label: 'Amount', money: true, sum: true }]} /></div>
        {(r.materials || []).length > 0 && <div className="small"><b>Materials:</b> {r.materials.map((m: any) => `${m.material} → ${title(m.provider)}`).join(' · ')}</div>}
      </div>
    );
  }
  if (a.record_type === 'payment') return <KV items={[['Voucher', r.code], ['Direction', r.direction === 'out' ? 'Payment out' : 'Receipt in'], ['Party', r.party_name], ['Amount', inr(r.amount)], ['From account', r.account_name || (r.personal_name ? `Personal funds of ${r.personal_name}` : '—')], ['Assigned to', r.assigned_name], ['Against', r.against_type ? `${title(r.against_type)} #${r.against_id}` : '—'], ['Purpose', r.purpose], ['Mode / Ref', [r.mode, r.reference].filter(Boolean).join(' · ')]]} />;
  if (a.record_type === 'expense') return <KV items={[['Expense', r.code], ['Category', `${r.category}${r.subcategory ? ' / ' + r.subcategory : ''}`], ['Title', r.title], ['Vendor', r.vendor || r.vendor_name], ['Date', fdate(r.expense_date)], ['Amount', inr(r.amount)], ['Tax', r.tax_applicable ? inr(r.tax_amount) : 'No'], ['Total', inr(r.total)], ['Accounting head', r.account_name], ['Linked to', r.related_label], ['Payment', r.pay_mode === 'paid' ? `Paid from ${r.paid_from_name}` : r.pay_mode === 'personal' ? `Paid personally by ${r.personal_name}` : 'To be paid later']]} />;
  if (a.record_type === 'transfer') return <KV items={[['Transfer', r.code], ['From', r.from_name], ['To', r.to_name], ['Amount', inr(r.amount)], ['Charges', inr(r.charges)], ['Purpose', r.purpose]]} />;
  if (a.record_type === 'stock_movement') return <KV items={[['Movement', r.code], ['Type', title(r.movement_type)], ['Product', `${r.name} (${r.sku})`], ['Batch', r.batch_no], ['Quantity', qty(r.qty)], ['From', r.from_name], ['To', r.to_name], ['Value', inr(Number(r.qty) * Number(r.unit_cost))], ['Reason', r.reason]]} />;
  if (a.record_type === 'po_change') {
    const items = r.order?.items || [];
    return (
      <div className="stack">
        <KV items={[['Order', r.order?.code], ['Requested by', r.change?.requested_by_name], ['Reason', r.change?.reason], ['Current total', inr(r.order?.total)]]} />
        <div className="card"><Table search={false} rows={items.map((it: any) => {
          const ch = (r.change?.changes?.items || []).find((x: any) => Number(x.id) === it.id) || {};
          return { ...it, new_qty: ch.quantity ?? it.quantity, new_price: ch.unit_price ?? it.unit_price };
        })} cols={[{ k: 'product_name', label: 'Item', render: (i) => `${i.product_name}${i.shade ? ' – ' + i.shade : ''}` }, { k: 'quantity', label: 'Qty now', num: true }, { k: 'new_qty', label: 'Qty asked', num: true }, { k: 'unit_price', label: 'Rate now', money: true }, { k: 'new_price', label: 'Rate asked', money: true }]} /></div>
      </div>
    );
  }
  if (a.record_type === 'party') return <KV items={[['Wallet holder', r.name], ['Current wallet balance', inr(r.balance)], ['Requested', inr(a.amount)]]} />;
  if (a.record_type === 'payroll_run') return (
    <div className="card"><Table search={false} rows={r.payslips} cols={[{ k: 'full_name', label: 'Employee' }, { k: 'payable_days', label: 'Paid days', render: (p) => `${p.payable_days}/${p.working_days}` }, { k: 'gross', label: 'Gross', money: true, sum: true }, { k: 'net', label: 'Net', money: true, sum: true }]} /></div>
  );
  if (['purchase_requests', 'influencers', 'refunds'].includes(a.record_type)) {
    const d = r.data || {};
    if (a.record_type === 'purchase_requests') return (
      <div className="stack">
        <KV items={[['Item', r.title], ['Quantity', `${d.qty} ${d.unit || ''}`], ['Expected price', inr(d.expected_price)], ['Estimate', inr(r.amount)], ['Needed by', fdate(r.due_date)], ['Purpose', d.purpose]]} />
        {r.summary?.quotes?.length > 0 && <div className="card"><Table search={false} rows={r.summary.quotes} cols={[{ k: 'party_name', label: 'Quote from' }, { k: 'unit_price', label: 'Unit price', money: true }, { k: 'total', label: 'Total', money: true }, { k: 'lead_time', label: 'Lead time' }]} /></div>}
      </div>
    );
    if (a.record_type === 'influencers') return <KV items={[['Influencer', r.party_name], ['Collaboration', r.title], ['Type', title(d.collab_type)], ['Cash amount', inr(r.amount)], ['Products', (d.products || []).length ? `${d.products.length} product line(s)` : '—'], ['Deliverables', (d.deliverables || []).map((x: any) => `${x.qty || 1}× ${x.type}`).join(', ')], ['Post by', fdate(r.due_date)], ['Notes', d.notes]]} />;
    return <KV items={[['Refund type', title(d.refund_type)], ['Party', r.party_name], ['Original amount', inr(d.original_amount)], ['Requested', inr(d.requested_amount)], ['Approve', inr(r.amount)], ['Related', d.purchase_order_id || d.sale_ref || d.expense_ref], ['Reason', d.reason]]} />;
  }
  if (a.record_type === 'manual_journal') return (
    <div className="card"><Table search={false} rows={r.lines} cols={[{ k: 'account', label: 'Account', render: (l) => `${l.account?.code} · ${l.account?.name}` }, { k: 'debit', label: 'Debit', money: true, sum: true }, { k: 'credit', label: 'Credit', money: true, sum: true }, { k: 'memo', label: 'Memo' }]} /></div>
  );
  return null;
}

export function ApprovalDrawer({ id, onClose }: { id: number; onClose: () => void }) {
  const { data: a, reload } = useApi<any>(`approvals/${id}`, [id]);
  const { run, busy } = useAction();
  const ask = useAsk();
  const [note, setNote] = useState('');
  const [src, setSrc] = useState('');
  const decide = async (d: string) => {
    let n = note;
    if (d === 'reject' || d === 'return') {
      n = await ask({ title: d === 'reject' ? 'Reject request' : 'Return for changes', label: 'Reason (shared with the requester)', required: true, confirm: d === 'reject' ? 'Reject' : 'Return', danger: d === 'reject' });
      if (!n) return;
    }
    if (d === 'cancel' && !(await ask({ title: 'Cancel this request?', confirm: 'Cancel request', danger: true }))) return;
    const r = await run(() => post(`approvals/${id}/${d}`, { note: n, from_account_id: src || undefined }), d === 'approve' ? 'Approved — linked records updated' : 'Done');
    if (r) { reload(); onClose(); }
  };
  return (
    <Drawer title={a ? a.title : 'Approval'} sub={a && `${a.code} · ${title(a.type)}`} onClose={onClose} wide
      foot={a && a.status === 'pending' && (
        <>
          {a.can_cancel && <button className="btn danger" disabled={busy} onClick={() => decide('cancel')}>Cancel request</button>}
          {a.can_decide && <>
            <button className="btn" disabled={busy} onClick={() => decide('return')}>Return for changes</button>
            <button className="btn danger" disabled={busy} onClick={() => decide('reject')}>Reject</button>
            <button className="btn primary" disabled={busy || (a.type === 'fund_request' && !src)} onClick={() => decide('approve')}>Approve</button>
          </>}
        </>
      )}>
      {!a ? <Loading /> : (
        <div className="stack">
          <div className="grid g3">
            <div className="card stat"><div className="lbl">Amount</div><div className="val">{a.amount != null ? inr0(a.amount) : '—'}</div></div>
            <div className="card stat"><div className="lbl">Requested by</div><div className="val" style={{ fontSize: 16 }}>{a.requested_by_name || 'System'}</div><div className="sub">{fdt(a.created_at)}</div></div>
            <div className="card stat"><div className="lbl">Status</div><div className="val" style={{ fontSize: 16 }}><Badge s={a.status} /></div><div className="sub">Approver: {title(a.approver_role)}</div></div>
          </div>
          {a.description && <div className="info-box">{a.description}</div>}
          <div className="card card-pad"><h3>Linked record</h3><RecordView a={a} /></div>
          <Files files={a.files} />
          {a.status === 'pending' && a.can_decide && (
            <div className="card card-pad">
              {a.type === 'fund_request' && <Field label="Send funds from" req><AccountPicker value={src} onChange={setSrc} subtypes={['bank', 'cash', 'savings_wallet', 'gateway', 'other_money']} /></Field>}
              <Field label="Note (optional)"><textarea value={note} onChange={(e) => setNote(e.target.value)} /></Field>
            </div>
          )}
          <div className="card card-pad">
            <h3>History</h3>
            <ul className="timeline">
              {(a.history || []).map((h: any, i: number) => <li key={i}><b>{title(h.action)}</b> · {h.by} <span className="small muted">{fdt(h.at)}</span>{h.note && <div className="small">{h.note}</div>}</li>)}
            </ul>
            {a.decision_note && <div className="small mt"><b>Decision note:</b> {a.decision_note}</div>}
          </div>
        </div>
      )}
    </Drawer>
  );
}

export function Notifications() {
  const { nav } = useApp();
  const [cat, setCat] = useState('');
  const [unread, setUnread] = useState(false);
  const { data, reload } = useApi<any>(`notifications?category=${cat}&unread=${unread ? 1 : ''}`, [cat, unread]);
  const { run } = useAction();
  const act = async (id: any, a: string, b: any = {}) => { await run(() => post(`notifications/${id}/${a}`, b)); reload(); };
  const cats = Object.keys(data?.groups || {});
  return (
    <div>
      <PageHead title="Notifications" sub={data ? `${data.counts.unread} unread · ${data.counts.high} high priority` : ''}>
        <button className="btn" onClick={() => act('all', 'read')}>Mark all read</button>
        <button className="btn" onClick={() => act('all', 'dismiss')}>Clear read</button>
      </PageHead>
      <div className="row" style={{ marginBottom: 12 }}>
        <button className={`btn sm ${!cat ? 'primary' : ''}`} onClick={() => setCat('')}>All</button>
        {cats.map((c) => <button key={c} className={`btn sm ${cat === c ? 'primary' : ''}`} onClick={() => setCat(c)}>{title(c)} ({data.groups[c]})</button>)}
        <label className="check small" style={{ marginLeft: 'auto' }}><input type="checkbox" checked={unread} onChange={(e) => setUnread(e.target.checked)} /> Unread only</label>
      </div>
      <div className="card">
        {!data && <Loading />}
        {data?.rows?.length === 0 && <div className="empty"><b>You’re all caught up</b></div>}
        {data?.rows?.map((n: any) => (
          <div key={n.id} style={{ padding: '14px 18px', borderBottom: '1px solid var(--line-2)', background: n.read_at ? '' : 'var(--rose-50)' }}>
            <div className="row between">
              <div style={{ cursor: n.link ? 'pointer' : 'default', flex: 1 }} onClick={() => { if (n.link) { act(n.id, 'read'); nav(n.link); } }}>
                <div className="row" style={{ gap: 8 }}><Badge s={n.priority}>{n.priority}</Badge><span className="chip">{title(n.category)}</span><b>{n.title}</b></div>
                {n.body && <div className="small muted" style={{ marginTop: 3 }}>{n.body}</div>}
                <div className="small muted">{fdt(n.created_at)}{n.action_required && !n.acknowledged_at ? ' · action required' : ''}</div>
              </div>
              <div className="row" style={{ gap: 4 }}>
                {!n.read_at && <button className="btn sm ghost" onClick={() => act(n.id, 'read')}>Read</button>}
                {n.action_required && !n.acknowledged_at && <button className="btn sm" onClick={() => act(n.id, 'ack')}>Acknowledge</button>}
                <button className="btn sm ghost" onClick={() => act(n.id, 'snooze', { hours: 24 })}>Snooze 1d</button>
                {(!n.action_required || n.acknowledged_at) && <button className="btn sm ghost" onClick={() => act(n.id, 'dismiss')}>Dismiss</button>}
              </div>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
