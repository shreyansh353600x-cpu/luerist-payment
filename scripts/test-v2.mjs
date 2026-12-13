// Phase-2 scenarios: order edit + re-approval, deletes, record modules, HR/payroll, returns, personal EMI.
// Run after scripts/test-api.mjs on the same database.
const BASE = process.env.BASE || 'http://localhost:3000';
let fails = 0;
const log = (ok, msg) => { console.log(`${ok ? '✓' : '✗'} ${msg}`); if (!ok) fails++; };
function client() {
  let cookie = '';
  const call = async (method, path, body) => {
    const res = await fetch(BASE + '/api/' + path, { method, headers: { 'content-type': 'application/json', cookie }, body: body ? JSON.stringify(body) : undefined });
    const sc = res.headers.get('set-cookie');
    if (sc) cookie = sc.split(';')[0];
    const j = await res.json().catch(() => ({}));
    return { status: res.status, ...j };
  };
  return { get: (p) => call('GET', p), post: (p, b) => call('POST', p, b || {}), patch: (p, b) => call('PATCH', p, b) };
}
const must = (r, what) => { if (!r.ok) console.log('   →', r.status, r.error); log(!!r.ok, what); return r.data; };
const fail = (r, what) => { log(!r.ok, `${what}${r.ok ? '' : ' → ' + r.error}`); return r; };
const near = (a, b) => Math.abs(Number(a) - Number(b)) < 0.05;

const A = client();
must(await A.post('auth/login', { identifier: 'founder', password: 'Founder123' }), 'login');
const L = must(await A.get('lookups'), 'lookups');
const bank = L.money_accounts.find((a) => a.subtype === 'bank');
const wh = L.locations.find((l) => l.name === 'Main Warehouse');

// ── order edit after approval ──
const mfr = must(await A.post('parties', { name: 'Edit Test Labs', categories: ['manufacturer'], phone: '9000000101' }), 'manufacturer');
const prod = must(await A.post('products', { sku: 'V2-SERUM', name: 'V2 Serum', selling_price: 499, gst_rate: 18 }), 'product');
let po = must(await A.post('purchase-orders', { order_type: 'manufacturing', party_id: mfr.id, approve_now: true, items: [{ product_id: prod.id, product_name: 'V2 Serum', quantity: 100, unit_price: 50 }] }), 'order created');
log(po.status === 'approved', `order approved (${po.status})`);
must(await A.post(`purchase-orders/${po.id}/status`, { status: 'accepted' }), 'manufacturer accepted (status)');
let d = must(await A.get(`purchase-orders/${po.id}`), 'order detail');
const itemId = d.items[0].id;
const ed = must(await A.patch(`purchase-orders/${po.id}`, { party_id: mfr.id, items: [{ id: itemId, product_id: prod.id, product_name: 'V2 Serum', quantity: 150, unit_price: 48 }], edit_reason: 'More quantity' }), 'edit approved order');
log(ed.status === 'pending_approval' && ed.revision === 2, `edited order back to approval (rev ${ed.revision})`);
const ap = (await A.get('approvals')).data.find((a) => a.record_type === 'purchase_order' && a.record_id === po.id);
must(await A.post(`approvals/${ap.id}/reject`, { note: 'Keep old qty' }), 'reject revision');
d = must(await A.get(`purchase-orders/${po.id}`), 'order after reject');
log(d.status === 'accepted' && Number(d.items[0].quantity) === 100 && near(d.total, 5000), `previous version restored (${d.status}, qty ${d.items[0].quantity}, ₹${d.total})`);
must(await A.patch(`purchase-orders/${po.id}`, { party_id: mfr.id, items: [{ id: itemId, product_id: prod.id, product_name: 'V2 Serum', quantity: 120, unit_price: 50 }, { product_name: 'V2 Serum mini', quantity: 50, unit_price: 20 }], approve_now: true }), 'edit + approve now');
d = must(await A.get(`purchase-orders/${po.id}`), 'order after approval');
log(d.status === 'accepted' && d.items.length === 2 && near(d.total, 7000), `revision applied & status restored (${d.status}, ₹${d.total})`);
must(await A.post('payments', { direction: 'out', against_type: 'purchase_order', against_id: po.id, amount: 2000, account_id: bank.id, approve_now: true }), 'advance paid');
fail(await A.post(`purchase-orders/${po.id}/delete`, {}), 'delete blocked when payment linked');
must(await A.post(`purchase-orders/${po.id}/status`, { status: 'dispatched' }), 'dispatched');
must(await A.post('grns', { po_id: po.id, location_id: wh.id, items: [{ po_item_id: itemId, product_id: prod.id, dispatched_qty: 120, received_qty: 120 }] }), 'goods received 120');
fail(await A.patch(`purchase-orders/${po.id}`, { party_id: mfr.id, items: [{ id: itemId, product_id: prod.id, product_name: 'V2 Serum', quantity: 100, unit_price: 50 }] }), 'cannot cut qty below received');
const del = must(await A.post(`purchase-orders/${po.id}/delete`, { force: true, reason: 'Test force delete' }), 'super admin force delete');
log(del.mode === 'force_deleted' && del.reversed.payments === 1 && del.reversed.grns === 1, `reversed ${JSON.stringify(del.reversed)}`);
log((await A.get(`purchase-orders/${po.id}`)).status === 404, 'deleted order hidden');
const st = (await A.get(`stock?product_id=${prod.id}`)).data;
const left = st.reduce((s, x) => s + Number(x.qty || 0), 0);
log(left === 0, `stock removed (${left})`);
const tb = (await A.get('reports/trial_balance?period=all')).data;
log(near(tb.total_dr, tb.total_cr), `trial balance still balanced (${tb.total_dr})`);
const po2 = must(await A.post('purchase-orders', { order_type: 'manufacturing', party_id: mfr.id, save_as_draft: true, items: [{ product_id: prod.id, product_name: 'V2 Serum', quantity: 10, unit_price: 50 }] }), 'draft order');
must(await A.post(`purchase-orders/${po2.id}/delete`, {}), 'draft deleted outright');
const pd = must(await A.post(`parties/${mfr.id}/delete`, { force: true }), 'manufacturer deleted');
log(['deleted', 'hidden'].includes(pd.mode), `party ${pd.mode}`);
log(!(await A.get('parties?category=manufacturer')).data.find((p) => p.id === mfr.id), 'deleted manufacturer not listed');
must(await A.post('parties', { name: 'Edit Test Labs', categories: ['manufacturer'], phone: '9000000101' }), 'same phone can be reused after delete');

// ── events ──
const org = must(await A.post('parties', { name: 'College Fest Committee', categories: ['organizer'] }), 'organizer');
const ev = must(await A.post('records/events', { title: 'Winter Fest Stall', category: 'College fest', party_id: org.id, start_date: '2026-12-10', end_date: '2026-12-11', amount: 3000, decoration_required: true, decoration_vendor: 'Local', helpers_required: true, helpers: [{ name: 'Riya', work: 'Billing', paid: true, days: 2, amount: 800 }] }), 'event created');
fail(await A.post('records/events', { category: 'College fest' }), 'event needs a name');
const serum = must(await A.post('products', { sku: 'V2-LIP', name: 'Event Lip Gloss', selling_price: 299, gst_rate: 18 }), 'event product');
must(await A.post('stock/movements', { type: 'adjust_in', product_id: serum.id, to_location_id: wh.id, qty: 40, reason: 'Opening for test', approve_now: true }), 'stock in 40');
must(await A.post(`records/events/${ev.id}/allocate`, { from_location_id: wh.id, items: [{ product_id: serum.id, qty: 30 }] }), 'allocate 30 to event');
let evd = must(await A.get(`records/events/${ev.id}`), 'event detail');
const evLoc = evd.data.location_id;
must(await A.post('sales', { channel: 'college_stall', location_id: evLoc, items: [{ product_id: serum.id, qty: 10, unit_price: 299 }], payment: { received: true, account_id: bank.id, method: 'UPI' }, payment_method: 'UPI' }), 'sale at event');
must(await A.post('expenses', { category: 'Events & Stalls', title: 'Stall booking', amount: 3000, pay_mode: 'paid', paid_from_account_id: bank.id, related_module: 'events', related_id: ev.id, approve_now: true }), 'event expense');
must(await A.post(`records/events/${ev.id}/return`, { to_location_id: wh.id, items: [{ product_id: serum.id, qty: 15 }] }), 'unsold returned');
evd = must(await A.get(`records/events/${ev.id}`), 'event P&L');
log(evd.summary.allocated === 30 && evd.summary.returned === 15 && evd.summary.at_event === 5, `stock trail allocated ${evd.summary.allocated} / returned ${evd.summary.returned} / left ${evd.summary.at_event}`);
log(near(evd.summary.gross_sales, 2990) && near(evd.summary.expenses, 3000), `sales ₹${evd.summary.gross_sales}, expenses ₹${evd.summary.expenses}, profit ₹${evd.summary.profit}`);

// ── influencer barter ──
const inf = must(await A.post('parties', { name: 'Glow With Tara', categories: ['influencer'], profile: { instagram: '@glowtara' } }), 'influencer');
const col = must(await A.post('records/influencers', { party_id: inf.id, title: 'Lip gloss reel', collab_type: 'barter', products: [{ product_id: serum.id, qty: 3 }], due_date: '2026-12-20', deliverables: [{ type: 'Instagram Reel', qty: 1, deadline: '2026-12-20' }] }), 'barter collaboration');
must(await A.post(`records/influencers/${col.id}/dispatch`, { from_location_id: wh.id, tracking: 'DL123' }), 'products dispatched');
const cold = must(await A.get(`records/influencers/${col.id}`), 'collab detail');
log(cold.status === 'product_shipped' && cold.summary.product_cost === 0, `status ${cold.status}, product cost ₹${cold.summary.product_cost} (no cost set)`);
const paid = must(await A.post('records/influencers', { party_id: inf.id, title: 'Paid story', collab_type: 'paid', amount: 15000 }), 'paid collaboration');
must(await A.post(`records/influencers/${paid.id}/submit`, {}), 'submitted for approval (above ₹10k)');
log((await A.get(`records/influencers/${paid.id}`)).data.status === 'pending_approval', 'paid collab waits for approval');

// ── purchase request → order ──
const sup = must(await A.post('parties', { name: 'Box Makers', categories: ['supplier'] }), 'supplier');
const pr = must(await A.post('records/purchase_requests', { title: 'Monocartons', qty: 1000, expected_price: 6, quotes: [{ party_id: sup.id, unit_price: 5.5, tax_pct: 18, shipping: 500 }] }), 'purchase request');
log(near(pr.amount, 6000), `estimate ₹${pr.amount}`);
must(await A.post(`records/purchase_requests/${pr.id}/submit`, { approve_now: true }), 'PR approved');
const prd = must(await A.get(`records/purchase_requests/${pr.id}`), 'PR detail');
log(prd.summary.best === 0 && near(prd.summary.quotes[0].total, 6990), `best quote ₹${prd.summary.quotes[0].total}`);
const conv = must(await A.post(`records/purchase_requests/${pr.id}/create_order`, { quote_index: 0 }), 'order from quote');
log(!!conv.po_id, 'draft supplier order created');

// ── costing ──
const cs = must(await A.post('records/costing', { product_id: serum.id, manufacturing: 60, container: 20, printing: 5, selling_price: 299, gst_pct: 18, gateway_pct: 2, shipping_cost: 40, ad_cost: 30 }), 'cost sheet');
log(near(cs.data.computed.product_cost, 85) && cs.data.computed.contribution > 0, `cost ₹${cs.data.computed.product_cost}, contribution ₹${cs.data.computed.contribution}`);

// ── technology renewal, document, task ──
const tech = must(await A.post('records/technology', { title: 'luerist.in domain', category: 'Domain', billing_frequency: 'yearly', amount: 899, due_date: '2026-12-20' }), 'domain renewal');
const rn = must(await A.post(`records/technology/${tech.id}/renew`, {}), 'renewed');
log(rn.due_date === '2027-12-20', `next renewal ${rn.due_date}`);
must(await A.post('records/documents', { title: 'Udyam certificate', category: 'MSME / Udyam', confidential: true }), 'document');

// ── HR ──
const emp = must(await A.post('hr/employees', { full_name: 'Neha Verma', phone: '9811111111', department: 'Marketing', designation: 'Executive', joining_date: '2026-11-01', fixed_salary: 20000, create_login: true, username: 'neha' }), 'employee + login');
log(!!emp.login?.temporary_password, 'temporary password issued');
const N = client();
must(await N.post('auth/login', { identifier: 'neha', password: emp.login.temporary_password }), 'employee login');
must(await N.post('auth/change-password', { current_password: emp.login.temporary_password, new_password: 'NehaPass2026' }), 'employee sets password');
const task = must(await A.post('records/tasks', { title: 'Shoot reel', user_id: emp.user_id, due_date: '2026-12-31', priority: 'high' }), 'task assigned');
const myw = must(await N.get('me'), 'my work');
log(myw.tasks.some((t) => t.id === task.id), 'task visible to employee');
must(await N.post(`records/tasks/${task.id}/submit_work`, { note: 'Done, link in drive' }), 'work submitted');
must(await A.post(`records/tasks/${task.id}/review`, { decision: 'approve' }), 'manager approves');
log((await N.get('me')).data.tasks.find((t) => t.id === task.id).status === 'completed', 'task completed');
fail(await N.get('hr/employees'), 'employee cannot list all employees');
fail(await N.get('funding'), 'employee cannot see funding');
const ci = await N.post('me/check-in');
log(ci.ok || /already/.test(ci.error || ''), 'check-in');
const lv = must(await N.post('me/leaves', { leave_type: 'casual', start_date: '2026-12-21', end_date: '2026-12-22', reason: 'Family function' }), 'leave applied');
log(lv.days === 2, `leave days ${lv.days}`);
must(await A.post(`hr/leaves/${lv.id}/approve`, { note: 'ok' }), 'leave approved');
must(await A.post('hr/attendance', { employee_id: emp.id, day: '2026-11-10', status: 'absent' }), 'HR marks absent');
const run = must(await A.post('hr/payroll', { period: '2026-11' }), 'payroll for Nov');
let rd = must(await A.get(`hr/payroll/${run.id}`), 'payroll detail');
const slip = rd.payslips.find((p) => p.employee_id === emp.id);
log(slip && Number(slip.lop_days) === 1, `1 day loss of pay (working ${slip?.working_days}, net ₹${slip?.net})`);
must(await A.patch(`hr/payslips/${slip.id}`, { bonus: 1000, statutory: 200 }), 'bonus & statutory');
must(await A.post(`hr/payroll/${run.id}/submit`, { approve_now: true }), 'payroll approved');
rd = must(await A.get(`hr/payroll/${run.id}`), 'payroll approved detail');
log(rd.status === 'approved' && !!rd.txn_no, `payroll posted ${rd.txn_no}`);
const s2 = rd.payslips.find((p) => p.employee_id === emp.id);
must(await A.post(`hr/payslips/${s2.id}/pay`, { account_id: bank.id }), 'salary paid');
const pdf = await fetch(`${BASE}/api/pdf/payslip/${s2.id}`, { headers: { cookie: '' } });
log(pdf.status === 401, 'payslip PDF needs login');
must(await N.post('me/reimbursements', { category: 'Transport', title: 'Auto to shoot', amount: 250, expense_date: '2026-12-05' }), 'employee claims reimbursement');

// ── sales return (partial) ──
const sale = must(await A.post('sales', { channel: 'offline', location_id: wh.id, items: [{ product_id: serum.id, qty: 4, unit_price: 299 }], payment: { received: true, account_id: bank.id, method: 'UPI' } }), 'sale of 4');
const sd = must(await A.get(`sales/${sale.id}`), 'sale detail');
const ret = must(await A.post(`sales/${sale.id}/return`, { reason: 'Shade mismatch', items: [{ sales_item_id: sd.items[0].id, qty: 1 }], refund: { amount: 299, account_id: bank.id, mode: 'UPI' } }), 'return 1 with refund');
log(near(ret.total, 299), `return value ₹${ret.total}`);
fail(await A.post(`sales/${sale.id}/return`, { reason: 'again', items: [{ sales_item_id: sd.items[0].id, qty: 4 }] }), 'cannot return more than sold');
const sd2 = must(await A.get(`sales/${sale.id}`), 'sale after return');
log(sd2.fulfilment_status === 'partially_returned' && sd2.payment_status === 'paid', `status ${sd2.fulfilment_status} / ${sd2.payment_status}`);

// ── personal EMI ──
const person = must(await A.post('parties', { name: 'Family Payer', categories: ['other'] }), 'payer');
const ln = must(await A.post('funding', { kind: 'loan', party_name: 'Test Bank', sanctioned_amount: 600000, amount: 580000, received_date: '2026-09-10', receiving_account_id: bank.id, tenure_months: 36, interest_rate: 12, first_emi_date: '2026-10-05', due_day: 5, deduction_reason: 'previous_loan' }), 'loan with previous-loan deduction');
const lnd = must(await A.get(`funding/${ln.id}`), 'loan detail');
log(Math.abs(lnd.details.emi_amount - 19928.59) < 0.1, `EMI ₹${lnd.details.emi_amount}`);
const je = must(await A.get(`ledger/journals?q=${encodeURIComponent(ln.code)}`), 'loan journal');
void je;
const rp = must(await A.post(`funding/${ln.id}/repay`, { amount: lnd.details.emi_amount, pay_date: '2026-10-05', paid_personally_by: person.id }), 'EMI paid personally');
const pp = must(await A.get(`parties/${person.id}`), 'payer balances');
log(near(pp.balances.reimbursement_payable, lnd.details.emi_amount), `business owes payer ₹${pp.balances.reimbursement_payable}`);
void rp;

// ── geo (no network locally → must not crash) ──
const g = await A.get('geo/pincode/12345');
log(g.status === 400, 'invalid PIN rejected');

const bs = (await A.get('reports/balance_sheet?period=all')).data;
log(bs.balanced, `balance sheet balanced (A ${bs.total_assets} = L ${bs.total_liabilities} + E ${bs.total_equity})`);
const tb3 = (await A.get('reports/trial_balance?period=all')).data;
log(near(tb3.total_dr, tb3.total_cr), 'trial balance balanced at the end');

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
