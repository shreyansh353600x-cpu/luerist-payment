// End-to-end business scenario tests against a running server.
const BASE = process.env.BASE || 'http://localhost:3000';
let fails = 0;
const log = (ok, msg) => { console.log(`${ok ? '✓' : '✗'} ${msg}`); if (!ok) fails++; };

function client() {
  let cookie = '';
  const call = async (method, path, body, raw = false) => {
    const res = await fetch(BASE + '/api/' + path, {
      method, headers: { 'content-type': 'application/json', cookie }, body: body ? JSON.stringify(body) : undefined,
    });
    const sc = res.headers.get('set-cookie');
    if (sc) cookie = sc.split(';')[0];
    if (raw) return res;
    const j = await res.json().catch(() => ({}));
    return { status: res.status, ...j };
  };
  return { get: (p) => call('GET', p), post: (p, b) => call('POST', p, b || {}), patch: (p, b) => call('PATCH', p, b), raw: (p) => call('GET', p, null, true) };
}
const must = (r, what) => { if (!r.ok) { console.log('   →', r.status, r.error); } log(!!r.ok, what); return r.data; };
const near = (a, b) => Math.abs(Number(a) - Number(b)) < 0.05;

const admin = client();
const st = await admin.get('setup/status');
if (!st.data.has_users) must(await admin.post('setup', { username: 'founder', full_name: 'Shreyansh Tiwari', email: 'founder@luerist.in', password: 'Founder123' }), 'setup creates super admin');
must(await admin.post('auth/login', { identifier: 'founder', password: 'Founder123' }), 'super admin login');
const me = must(await admin.get('auth/me'), 'me');
log(me.user.is_super_admin, 'founder is super admin');

// failed login protection
const bad = client();
for (let i = 0; i < 5; i++) await bad.post('auth/login', { identifier: 'founder2', password: 'nope' });
log((await bad.post('auth/login', { identifier: 'founder', password: 'wrong' })).status === 400, 'wrong password rejected');

const L = must(await admin.get('lookups'), 'lookups');
const bank = L.money_accounts.find((a) => a.subtype === 'bank');
const cash = L.money_accounts.find((a) => a.subtype === 'cash');

// ── Funding: loan 10L with schedule ──
const loan = must(await admin.post('funding', {
  kind: 'loan', party_name: 'HDFC Bank', sanctioned_amount: 1000000, amount: 990000, received_date: '2026-11-01', receiving_account_id: bank.id,
  tenure_months: 12, interest_rate: 12, emi_frequency: 'monthly', first_emi_date: '2026-11-30', due_day: 30, processing_charges: 10000, purpose: 'Launch inventory',
}), 'loan recorded');
const ld = must(await admin.get(`funding/${loan.id}`), 'loan detail');
log(ld.schedule.length === 12, `EMI schedule has 12 rows (emi ₹${ld.details.emi_amount})`);
log(ld.schedule[3].due_date === '2027-02-28', `Feb EMI date adjusted to ${ld.schedule[3].due_date}`);
log(near(ld.details.emi_amount, 88848.79), 'EMI formula correct');

// ── Owner capital ──
must(await admin.post('funding', { kind: 'owner_capital', party_name: 'Shreyansh Tiwari', amount: 200000, received_date: '2026-10-01', receiving_account_id: bank.id }), 'owner capital');

// ── trading account & transfer ──
const tr = must(await admin.post('accounts', { name: 'Zerodha Trading', subtype: 'trading', platform: 'Zerodha' }), 'trading account');
const t1 = must(await admin.post('transfers', { from_account_id: bank.id, to_account_id: tr.id, amount: 200000, purpose: 'Trading capital', approve_now: true }), 'transfer 2L to trading');
log(t1.status === 'completed', `transfer completed (${t1.status})`);
must(await admin.post('trading/entries', { account_id: tr.id, entry_date: '2026-12-01', realized_pl: 5000, unrealized_pl: 1500, charges: 200 }), 'trading result');
const trd = must(await admin.get('trading'), 'trading overview');
const ta = trd.accounts.find((a) => a.id === tr.id);
log(near(ta.balance, 204800), `trading balance ${ta.balance}`);

let pnl = must(await admin.get('reports/pnl?period=all'), 'P&L');
log(near(pnl.revenue, 0), 'loan & transfer did not create revenue');
log(near(pnl.trading_result, 4800), `trading result ${pnl.trading_result}`);

// ── wallet holder ──
const wh = must(await admin.post('parties', { name: 'Yogesh Mishra', category: 'wallet_holder', phone: '9811111111', profile: { payment_limit: 100000 } }), 'wallet holder');
const wallets = must(await admin.get('wallets'), 'wallets');
const wrow = wallets.rows.find((w) => w.id === wh.id);
must(await admin.post('transfers', { from_account_id: bank.id, to_account_id: wrow.wallet_account_id, amount: 50000, purpose: 'Wallet funding', approve_now: true }), 'fund wallet 50k');
const whUser = must(await admin.post(`parties/${wh.id}/portal-user`, { username: 'yogesh' }), 'wallet portal user');

// ── manufacturer, products, PO ──
const mfr = must(await admin.post('parties', { name: 'Glow Labs Pvt Ltd', category: 'manufacturer', phone: '9822222222', mfr_status: 'active', gstin: '07ABCDE1234F1Z5' }), 'manufacturer');
const mfr2 = must(await admin.post('parties', { name: 'Other Cosmetics', category: 'manufacturer', phone: '9833333333', mfr_status: 'negotiation' }), 'second manufacturer (prospect)');
const dup = await admin.post('parties', { name: 'Glow Labs dup', category: 'supplier', phone: '9822222222' });
log(dup.status === 409, 'duplicate contact detected');
const p1 = must(await admin.post('products', { sku: 'LG-MAUVE-5', name: 'Glass Serum Lip Gloss', category: 'Lip Gloss', shade: 'Sheer Mauve Rose', size: '5 ml', mrp: 450, selling_price: 450, base_cost: 120, gst_rate: 18, reorder_level: 100, max_discount: 20 }), 'product 1');
const p2 = must(await admin.post('products', { sku: 'LG-COCOA-5', name: 'Glass Serum Lip Gloss', category: 'Lip Gloss', shade: 'Cocoa Nude', size: '5 ml', mrp: 450, selling_price: 450, base_cost: 120, gst_rate: 18, reorder_level: 100 }), 'product 2');
const po = must(await admin.post('purchase-orders', {
  order_type: 'manufacturing', party_id: mfr.id, order_date: '2026-12-01', expected_delivery: '2026-12-20', payment_due_date: '2026-12-25',
  gst_applicable: true, gst_rate: 18, advance_amount: 50000, transport_responsibility: 'LUÉRIST',
  items: [
    { product_id: p1.id, product_name: 'Glass Serum Lip Gloss', shade: 'Sheer Mauve Rose', moq: 500, quantity: 1000, unit_price: 120 },
    { product_id: p2.id, product_name: 'Glass Serum Lip Gloss', shade: 'Cocoa Nude', moq: 500, quantity: 1000, unit_price: 120 },
  ],
  materials: [{ material: 'Containers', provider: 'manufacturer' }, { material: 'Labels', provider: 'luerist' }],
  approve_now: true,
}), 'manufacturing order created & approved');
log(po.status === 'approved' && near(po.total, 283200), `PO approved total ${po.total}`);
const below = await admin.post('purchase-orders', { order_type: 'manufacturing', party_id: mfr.id, items: [{ product_name: 'X', quantity: 10, moq: 500, unit_price: 1 }] });
log(below.status === 400, 'MOQ enforced');
must(await admin.post(`purchase-orders/${po.id}/send`, {}), 'PO sent');
const lockTry = await admin.patch(`purchase-orders/${po.id}`, { items: [] });
log(lockTry.status === 400, 'approved PO price/qty locked');

// manufacturer portal
const mUser = must(await admin.post(`parties/${mfr.id}/portal-user`, { username: 'glowlabs' }), 'manufacturer portal user');
const m = client();
must(await m.post('auth/login', { identifier: 'glowlabs', password: mUser.temporary_password }), 'manufacturer login');
log((await m.get('portal')).status === 428, 'temporary password must be changed first');
must(await m.post('auth/change-password', { current_password: mUser.temporary_password, new_password: 'GlowLabs2026' }), 'manufacturer changes password');
const mp = must(await m.get('portal'), 'manufacturer portal');
log(mp.orders.length === 1, 'manufacturer sees own order');
log((await m.get('purchase-orders')).status === 403, 'manufacturer blocked from staff APIs');
log((await m.get('funding')).status === 403, 'manufacturer cannot see funding');
const badStatus = await m.post(`portal/orders/${po.id}/status`, { status: 'completed' });
log(badStatus.status === 400, 'manufacturer cannot complete order');
must(await m.post(`portal/orders/${po.id}/status`, { status: 'accepted' }), 'manufacturer accepts');
must(await m.post(`portal/orders/${po.id}/status`, { status: 'in_production' }), 'in production');
must(await m.post(`portal/orders/${po.id}/status`, { status: 'dispatched' }), 'dispatched');
const cr = must(await m.post(`portal/orders/${po.id}/change_request`, { reason: 'Raw material price increase', changes: { items: [{ id: mp.orders[0].id, unit_price: 125 }] } }), 'manufacturer change request');

// ── payment via wallet holder ──
const pay = must(await admin.post('payments', { direction: 'out', amount: 50000, against_type: 'purchase_order', against_id: po.id, source: 'wallet_holder', assigned_to_party: wh.id, entry: 'request', purpose: 'Advance for MO' }), 'payment request assigned to wallet holder');
log(pay.status === 'pending_approval', 'payment needs approval (above threshold)');
const appr = must(await admin.get('approvals'), 'approvals list');
const pa = appr.find((a) => a.record_type === 'payment' && a.record_id === pay.id);
must(await admin.post(`approvals/${pa.id}/approve`, { note: 'ok' }), 'payment approved');
const w = client();
must(await w.post('auth/login', { identifier: 'yogesh', password: whUser.temporary_password }), 'wallet holder login');
must(await w.post('auth/change-password', { current_password: whUser.temporary_password, new_password: 'Yogesh2026x' }), 'wallet holder changes password');
const wp = must(await w.get('portal'), 'wallet portal');
log(near(wp.wallet.balance, 50000) && wp.wallet.requests.length === 1, `wallet balance ${wp.wallet.balance}, 1 request`);
must(await w.post(`portal/payments/${pay.id}/submit`, { reference: 'UTR123456', paid_from: 'wallet' }), 'wallet holder submits payment');
must(await admin.post(`payments/${pay.id}/verify`, {}), 'finance verifies');
const wp2 = must(await w.get('portal'), 'wallet after');
log(near(wp2.wallet.balance, 0), `wallet balance now ${wp2.wallet.balance}`);
const pod = must(await admin.get(`purchase-orders/${po.id}`), 'PO detail');
log(near(pod.paid, 50000) && near(pod.pending, 233200), `PO paid ${pod.paid}, pending ${pod.pending}`);

// change request approval
const appr2 = must(await admin.get('approvals'), 'approvals');
const cra = appr2.find((a) => a.type === 'po_change');
must(await admin.post(`approvals/${cra.id}/reject`, { note: 'Price fixed as per agreement' }), 'change request rejected');

// ── GRN with shortage & damage ──
const grn = must(await admin.post('grns', {
  po_id: po.id, receiving_date: '2026-12-18', location_id: L.locations.find((l) => l.name === 'Main Warehouse').id,
  items: pod.items.map((it, i) => ({ po_item_id: it.id, batch_no: `B${i + 1}-1226`, expiry_date: '2028-12-01', dispatched_qty: 1000, received_qty: i === 0 ? 960 : 1000, damaged_qty: i === 0 ? 10 : 0 })),
}), 'GRN recorded');
log(grn.shortage === 40 && grn.damaged === 10, `GRN shortage ${grn.shortage}, damaged ${grn.damaged}`);
const prods = must(await admin.get('products'), 'products');
const s1 = prods.find((p) => p.id === p1.id);
log(Number(s1.available) === 950 && Number(s1.damaged) === 10, `available ${s1.available}, damaged ${s1.damaged}`);
const pod2 = must(await admin.get(`purchase-orders/${po.id}`), 'PO after GRN');
log(pod2.status === 'partially_delivered', `PO status ${pod2.status}`);

// vendor bill
must(await admin.post('purchase-bills', { po_id: po.id, bill_no: 'GL/2026/881', bill_date: '2026-12-18', goods_value: 234000, gst_amount: 42120 }), 'vendor bill');
log((await admin.post('purchase-bills', { po_id: po.id, bill_no: 'gl/2026/881', bill_date: '2026-12-18', goods_value: 1 })).status === 400, 'duplicate vendor bill blocked');

// ── transport linked to PO + event food ──
const tx1 = must(await admin.post('expenses', { category: 'Transport', title: 'Freight from Glow Labs', related_module: 'purchase_orders', related_id: po.id, related_label: po.code, purchase_order_id: po.id,
  details: { transport_type: 'Manufacturer Transportation', pickup: 'Baddi', destination: 'Noida', freight: 1800, loading: 200 }, pay_mode: 'paid', paid_from_account_id: bank.id, expense_date: '2026-12-18' }), 'transport expense');
log(tx1.status === 'approved' && near(tx1.total, 2000), `transport auto-approved ₹${tx1.total}`);
const trList = must(await admin.get('expenses?view=transport'), 'transport list');
const exList = must(await admin.get('expenses'), 'expense list');
log(trList.some((e) => e.id === tx1.id) && exList.filter((e) => e.id === tx1.id).length === 1, 'transport shows in both sections without duplicate');

// personal payment by wallet holder → reimbursement
const pe = must(await admin.post('expenses', { category: 'Packaging', title: 'Bubble wrap', amount: 10000, pay_mode: 'personal', paid_personally_by: wh.id, approve_now: true }), 'personal expense');
const whd = must(await admin.get(`parties/${wh.id}`), 'wallet holder detail');
log(near(whd.balances.reimbursement_payable, 10000), `reimbursement payable ${whd.balances.reimbursement_payable}`);
must(await admin.post('payments', { direction: 'out', amount: 10000, against_type: 'reimbursement', party_id: wh.id, account_id: bank.id, entry: 'record', approve_now: true }), 'reimbursement paid');
const whd2 = must(await admin.get(`parties/${wh.id}`), 'wallet holder after');
log(near(whd2.balances.reimbursement_payable, 0), 'reimbursement settled');

// ── Sale ──
const sale = must(await admin.post('sales', { channel: 'college_stall', customer_name: 'Ananya', customer_phone: '9900000000', location_id: L.locations.find((l) => l.name === 'Main Warehouse').id,
  items: [{ product_id: p1.id, qty: 5, unit_price: 450 }], payment: { received: true, account_id: cash.id, method: 'UPI' } }), 'sale recorded');
log(near(sale.total, 2250) && sale.payment_status === 'paid', `sale total ${sale.total} ${sale.payment_status}`);
const prods2 = must(await admin.get('products'), 'products');
log(Number(prods2.find((p) => p.id === p1.id).available) === 945, 'inventory reduced by 5');
const disc = await admin.post('sales', { items: [{ product_id: p1.id, qty: 1, unit_price: 450, discount: 200 }] });
log(disc.ok === true, 'super admin may override discount limit');

// ── stock write-off needs approval ──
const wo = must(await admin.post('stock/movements', { type: 'write_off', product_id: p1.id, from_location_id: L.locations.find((l) => l.type === 'damaged').id, qty: 10, reason: 'Damaged on arrival' }), 'write-off requested');
log(wo.status === 'pending_approval', 'write-off pending approval');

// ── website integration ──
const key = must(await admin.post('settings/integration-key', { payment_account_id: bank.id }), 'integration key');
const hook = async () => (await fetch(BASE + '/api/integrations/website/orders', { method: 'POST', headers: { 'content-type': 'application/json', 'x-api-key': key.api_key },
  body: JSON.stringify({ order_id: 'WEB-1001', customer: { name: 'Riya', phone: '9876543210' }, items: [{ sku: 'LG-COCOA-5', qty: 2, price: 450 }], payment_status: 'paid', payment_method: 'Razorpay' }) })).json();
const h1 = await hook(); const h2 = await hook();
log(h1.ok && !h1.data.duplicate && h2.data.duplicate, 'website order synced once, duplicate ignored');

// ── reversal ──
const p3 = must(await admin.post('payments', { direction: 'out', amount: 1000, against_type: 'purchase_order', against_id: po.id, account_id: bank.id, entry: 'record', reference: 'UTR999' }), 'small payment (auto approved)');
log(p3.status === 'completed', 'below-threshold payment completes');
log((await admin.post(`payments/${p3.id}/reverse`, { reason: 'x' })).status === 400, 'reversal needs a reason');
must(await admin.post(`payments/${p3.id}/reverse`, { reason: 'Entered twice' }), 'payment reversed');
const pod3 = must(await admin.get(`purchase-orders/${po.id}`), 'PO after reversal');
log(near(pod3.paid, 50000), 'PO paid back to 50000 after reversal');

// ── loan EMI partial + overpay guard ──
const lr = must(await admin.post(`funding/${loan.id}/repay`, { amount: 50000, paid_from_account_id: bank.id, pay_date: '2026-11-30' }), 'partial EMI');
const ld2 = must(await admin.get(`funding/${loan.id}`), 'loan after partial');
log(['partial', 'overdue_partial'].includes(ld2.schedule[0].display_status), `installment 1 is ${ld2.schedule[0].display_status}`);
must(await admin.post(`funding/${loan.id}/repay`, { amount: 38848.79, paid_from_account_id: bank.id, pay_date: '2026-12-01' }), 'rest of EMI 1');
const ld3 = must(await admin.get(`funding/${loan.id}`), 'loan after full');
log(ld3.schedule[0].display_status === 'paid', 'installment 1 paid');

// ── employee isolation ──
const emp = must(await admin.post('users', { username: 'aditi', full_name: 'Aditi', roles: ['employee'] }), 'employee user');
const e = client();
must(await e.post('auth/login', { identifier: 'aditi', password: emp.temporary_password }), 'employee login');
must(await e.post('auth/change-password', { current_password: emp.temporary_password, new_password: 'Aditi2026x' }), 'employee password');
log((await e.get('funding')).status === 403, 'employee cannot see funding');
log((await e.get('payments')).status === 403, 'employee cannot see payments');
log((await e.get('export/payments?format=csv')).status === 403, 'employee cannot export');

// ── books balance ──
const tb = must(await admin.get('reports/trial_balance?period=all'), 'trial balance');
log(near(tb.total_dr, tb.total_cr), `trial balance Dr ${tb.total_dr} = Cr ${tb.total_cr}`);
const bs = must(await admin.get('reports/balance_sheet?period=all'), 'balance sheet');
log(bs.balanced, `balance sheet balanced (A ${bs.total_assets} = L ${bs.total_liabilities} + E ${bs.total_equity})`);
pnl = must(await admin.get('reports/pnl?period=all'), 'P&L');
console.log('   revenue', pnl.revenue, 'cogs', pnl.cogs, 'opex', pnl.operating_expenses, 'net', pnl.net_profit);
const cf = must(await admin.get('reports/cash_flow?period=all&to=2099-12-31'), 'cash flow');
const dash = must(await admin.get('dashboard?period=all'), 'dashboard');
log(near(cf.closing_cash, dash.financial.available_cash), `cash flow closing ${cf.closing_cash} = available ${dash.financial.available_cash}`);

// immutability at DB level
const imm = await admin.post('ledger/journals/1/reverse', { reason: 'test' });
log(imm.status === 400, 'source-linked journal cannot be reversed from ledger directly');

// ── documents & exports ──
for (const [t, idv] of [['sales-invoice', sale.id], ['purchase-order', po.id], ['payment-voucher', pay.id], ['expense-voucher', tx1.id], ['transfer-voucher', t1.id], ['grn', grn.id], ['journal-voucher', 1]]) {
  const res = await admin.raw(`pdf/${t}/${idv}`);
  const buf = Buffer.from(await res.arrayBuffer());
  log(res.status === 200 && buf.slice(0, 4).toString() === '%PDF', `PDF ${t} (${buf.length} bytes)`);
  if (t === 'sales-invoice' || t === 'purchase-order') (await import('fs')).writeFileSync(`/tmp/${t}.pdf`, buf);
}
for (const fmt of ['csv', 'xlsx']) {
  const res = await admin.raw(`export/payments?format=${fmt}`);
  log(res.status === 200, `export payments ${fmt}`);
}
const mpdf = await m.raw(`pdf/purchase-order/${po.id}`);
log(mpdf.status === 200, 'manufacturer can download own PO');
const notes = must(await admin.get('notifications'), 'notifications');
console.log('   notifications:', notes.counts);
console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
