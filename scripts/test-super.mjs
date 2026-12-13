// Super Admin edit / delete everywhere + reset. Run on a fresh database.
const BASE = process.env.BASE || 'http://localhost:3000';
let fails = 0;
const log = (ok, msg) => { console.log(`${ok ? '✓' : '✗'} ${msg}`); if (!ok) fails++; };
function client() {
  let cookie = '';
  const call = async (method, path, body) => {
    const res = await fetch(BASE + '/api/' + path, { method, headers: { 'content-type': 'application/json', cookie }, body: body ? JSON.stringify(body) : undefined });
    const sc = res.headers.get('set-cookie');
    if (sc) cookie = sc.split(';')[0];
    return { status: res.status, ...(await res.json().catch(() => ({}))) };
  };
  return { get: (p) => call('GET', p), post: (p, b) => call('POST', p, b || {}), patch: (p, b) => call('PATCH', p, b) };
}
const must = (r, what) => { if (!r.ok) console.log('   →', r.status, r.error); log(!!r.ok, what); return r.data; };
const fail = (r, what) => { log(!r.ok, `${what}${r.ok ? '' : ' → ' + r.error}`); return r; };
const near = (a, b) => Math.abs(Number(a) - Number(b)) < 0.05;

const A = client();
const st = await A.get('setup/status');
if (!st.data.has_users) must(await A.post('setup', { username: 'founder', full_name: 'Founder', password: 'Founder123' }), 'setup');
must(await A.post('auth/login', { identifier: 'founder', password: 'Founder123' }), 'login');
const L = (await A.get('lookups')).data;
const bank = L.money_accounts.find((a) => a.subtype === 'bank');
const cash = L.money_accounts.find((a) => a.subtype === 'cash');
const wh = L.locations.find((l) => l.name === 'Main Warehouse');
const bal = async (id) => Number((await A.get('accounts')).data.find((a) => a.id === id).balance);
const balanced = async (what) => {
  const tb = (await A.get('reports/trial_balance?period=all')).data;
  log(near(tb.total_dr, tb.total_cr), `${what}: trial balance ${tb.total_dr} = ${tb.total_cr}`);
};

// funding: capital, then edit amount, then loan with repayments edited
const cap = must(await A.post('funding', { kind: 'owner_capital', party_name: 'Owner', amount: 100000, received_date: '2026-10-01', receiving_account_id: bank.id }), 'capital 1,00,000');
const capE = must(await A.post(`funding/${cap.id}/edit`, { amount: 150000, reason: 'typo' }), 'edit capital → 1,50,000');
log(capE.code === cap.code, `same number kept (${capE.code})`);
log(near(await bal(bank.id), 150000), `bank ${await bal(bank.id)}`);
const loan = must(await A.post('funding', { kind: 'loan', party_name: 'Some Bank', sanctioned_amount: 120000, amount: 120000, received_date: '2026-09-01', receiving_account_id: bank.id, tenure_months: 12, interest_rate: 12, first_emi_date: '2026-10-01', due_day: 1 }), 'loan 1,20,000');
let ld = (await A.get(`funding/${loan.id}`)).data;
const emi = ld.details.emi_amount;
must(await A.post(`funding/${loan.id}/repay`, { amount: emi, pay_date: '2026-10-01', paid_from_account_id: bank.id }), 'EMI 1');
must(await A.post(`funding/${loan.id}/repay`, { amount: emi, pay_date: '2026-11-01', paid_from_account_id: bank.id }), 'EMI 2');
ld = (await A.get(`funding/${loan.id}`)).data;
const r1 = ld.repayments.find((r) => r.pay_date === '2026-10-01');
must(await A.post(`funding/repayments/${r1.id}/edit`, { paid_personally_by: undefined, paid_from_account_id: cash.id, reason: 'paid in cash actually' }), 'edit EMI 1 → from cash');
ld = (await A.get(`funding/${loan.id}`)).data;
log(ld.repayments.length === 2 && ld.schedule.filter((s) => s.status === 'paid').length === 2, `still 2 EMIs paid (${ld.repayments.map((r) => r.code).join(', ')})`);
log(near(await bal(cash.id), -emi), `cash ${await bal(cash.id)}`);
const loanE = must(await A.post(`funding/${loan.id}/edit`, { interest_rate: 10, reason: 'rate was 10%' }), 'edit loan rate with repayments replayed');
ld = (await A.get(`funding/${loanE.id}`)).data;
log(ld.code === loan.code && ld.repayments.length === 2 && ld.details.emi_amount < emi, `loan ${ld.code} EMI ${emi} → ${ld.details.emi_amount}, repayments ${ld.repayments.length}`);
must(await A.post(`funding/repayments/${ld.repayments[0].id}/delete`, { reason: 'wrong' }), 'delete latest EMI');
await balanced('after funding edits');

// transfers & trading
const tr = must(await A.post('accounts', { name: 'Broker X', subtype: 'trading' }), 'trading account');
const t1 = must(await A.post('transfers', { from_account_id: bank.id, to_account_id: tr.id, amount: 30000, approve_now: true, transfer_date: '2026-10-05' }), 'transfer 30,000');
const t1e = must(await A.post(`transfers/${t1.id}/edit`, { amount: 25000 }), 'edit transfer → 25,000');
log(t1e.code === t1.code && near(await bal(tr.id), 25000), `broker ${await bal(tr.id)}`);
const te = must(await A.post('trading/entries', { account_id: tr.id, entry_date: '2026-11-01', realized_pl: 5000, charges: 100 }), 'trading result');
must(await A.post(`trading/entries/${te.id}/edit`, { realized_pl: 7000 }), 'edit trading result');
log(near(await bal(tr.id), 31900), `broker after edit ${await bal(tr.id)}`);
const trd = (await A.get('trading')).data;
must(await A.post(`trading/entries/${trd.entries[0].id}/delete`, {}), 'delete trading result');
log(near(await bal(tr.id), 25000), `broker after delete ${await bal(tr.id)}`);
fail(await A.post(`accounts/${tr.id}/delete`, {}), 'account with money cannot be deleted');
must(await A.post(`transfers/${t1e.id}/delete`, {}), 'delete transfer');
must(await A.post(`accounts/${tr.id}/delete`, {}), 'empty account deleted');
log(!(await A.get('transfers')).data.some((x) => x.id === t1e.id), 'deleted transfer hidden');

// expenses & payments
const ex = must(await A.post('expenses', { category: 'Office Supplies', title: 'Printer', amount: 8000, pay_mode: 'paid', paid_from_account_id: bank.id, approve_now: true, expense_date: '2026-10-10' }), 'expense 8,000 paid');
const exE = must(await A.post(`expenses/${ex.id}/edit`, { amount: 6000, title: 'Printer (corrected)' }), 'edit approved expense → 6,000');
log(exE.code === ex.code && exE.status === 'approved' && exE.payment_status === 'paid', `${exE.code} ${exE.status}/${exE.payment_status} ₹${exE.total}`);
const vend = must(await A.post('parties', { name: 'Vendor Y', categories: ['vendor'] }), 'vendor');
const ex2 = must(await A.post('expenses', { category: 'Maintenance', title: 'Repair', amount: 3000, vendor_party_id: vend.id, pay_mode: 'later', approve_now: true, expense_date: '2026-10-12' }), 'expense on credit');
const pay = must(await A.post('payments', { direction: 'out', against_type: 'expense', against_id: ex2.id, amount: 3000, account_id: bank.id, approve_now: true, pay_date: '2026-10-15' }), 'paid later');
const payE = must(await A.post(`payments/${pay.id}/edit`, { amount: 2500, reference: 'UTR1' }), 'edit payment → 2,500');
log(payE.code === pay.code, `payment number kept ${payE.code}`);
log((await A.get(`expenses/${ex2.id}`)).data.payment_status === 'partially_paid', 'expense now partially paid');
must(await A.post(`expenses/${ex2.id}/edit`, { amount: 2500 }), 'edit credit expense (payment re-linked)');
const ex2list = (await A.get('expenses')).data.find((e) => e.title === 'Repair');
log(ex2list && ex2list.payment_status === 'paid', `re-linked payment makes it paid (${ex2list?.payment_status})`);
must(await A.post(`expenses/${ex2list.id}/delete`, { reason: 'test' }), 'delete expense with payment');
must(await A.post(`expenses/${exE.id}/delete`, {}), 'delete paid expense');
log(near(await bal(bank.id), 150000 + 120000 - (await A.get(`funding/${loanE.id}`)).data.repayments.filter((r) => r.paid_from_account_id === bank.id).reduce((s, r) => s + Number(r.amount), 0)), `bank back to funding only: ${await bal(bank.id)}`);
await balanced('after expense/payment edits');

// purchase, GRN, bill, sale
const mfr = must(await A.post('parties', { name: 'Maker Z', categories: ['manufacturer'] }), 'manufacturer');
const prod = must(await A.post('products', { sku: 'SA-LIP', name: 'Lip Test', selling_price: 300, gst_rate: 18 }), 'product');
const po = must(await A.post('purchase-orders', { order_type: 'manufacturing', party_id: mfr.id, approve_now: true, items: [{ product_id: prod.id, product_name: 'Lip Test', quantity: 100, unit_price: 50 }] }), 'order');
must(await A.post(`purchase-orders/${po.id}/status`, { status: 'dispatched' }), 'dispatched');
const pod = (await A.get(`purchase-orders/${po.id}`)).data;
const g = must(await A.post('grns', { po_id: po.id, location_id: wh.id, items: [{ po_item_id: pod.items[0].id, product_id: prod.id, dispatched_qty: 100, received_qty: 100 }] }), 'GRN 100');
const gE = must(await A.post(`grns/${g.id}/edit`, { items: [{ po_item_id: pod.items[0].id, product_id: prod.id, dispatched_qty: 100, received_qty: 90 }] }), 'edit GRN → 90');
const stock = (await A.get(`stock?product_id=${prod.id}`)).data.reduce((s, x) => s + Number(x.qty), 0);
log(stock === 90 && gE.code === g.code, `stock ${stock}, GRN ${gE.code}`);
const bill = must(await A.post('purchase-bills', { po_id: po.id, bill_no: 'B-1', bill_date: '2026-10-20', goods_value: 4500 }), 'vendor bill');
must(await A.post(`purchase-bills/${bill.id}/edit`, { gst_amount: 810 }), 'edit bill (+GST)');
const sale = must(await A.post('sales', { location_id: wh.id, items: [{ product_id: prod.id, qty: 10, unit_price: 300 }], payment: { received: true, account_id: cash.id, method: 'Cash' } }), 'sale 10');
const saleE = must(await A.post(`sales/${sale.id}/edit`, { items: [{ product_id: prod.id, qty: 8, unit_price: 300 }] }), 'edit sale → 8');
const sd = (await A.get(`sales/${saleE.id}`)).data;
log(sd.invoice_no === sale.invoice_no && sd.payment_status === 'refund_due', `invoice ${sd.invoice_no} kept, payment moved (${sd.payment_status})`);
const stock2 = (await A.get(`stock?product_id=${prod.id}`)).data.reduce((s, x) => s + Number(x.qty), 0);
log(stock2 === 82, `stock after sale edit ${stock2}`);
fail(await A.post(`grns/${gE.id}/delete`, {}), 'GRN delete blocked while its stock was sold');
must(await A.post(`sales/${saleE.id}/delete`, { reason: 'test sale' }), 'delete sale (payment reversed)');
must(await A.post(`grns/${gE.id}/delete`, {}), 'GRN deleted after sale removed');
log((await A.get(`stock?product_id=${prod.id}`)).data.reduce((s, x) => s + Number(x.qty), 0) === 0, 'stock back to 0');
const adj = must(await A.post('stock/movements', { type: 'adjust_in', product_id: prod.id, to_location_id: wh.id, qty: 5, reason: 'found', approve_now: true }), 'adjust in 5');
must(await A.post(`stock/movements/${adj.id}/delete`, {}), 'delete adjustment');
must(await A.post(`purchase-bills/${(await A.get('purchase-bills')).data[0].id}/delete`, {}), 'delete bill');
must(await A.post(`purchase-orders/${po.id}/delete`, { force: true, reason: 'test' }), 'delete order');
must(await A.post(`products/${prod.id}/delete`, {}), 'delete product');
log(!(await A.get('products')).data.some((p) => p.id === prod.id), 'product hidden');
await balanced('after purchase & sale edits');
const bs = (await A.get('reports/balance_sheet?period=all')).data;
log(bs.balanced, 'balance sheet balanced');

// people
const emp = must(await A.post('hr/employees', { full_name: 'Temp Person', fixed_salary: 10000, create_login: true, username: 'tempp' }), 'employee');
must(await A.post(`hr/employees/${emp.id}/delete`, {}), 'delete employee');
const users = (await A.get('users')).data;
const u = users.find((x) => x.username === 'tempp');
must(await A.post(`users/${u.id}/delete`, {}), 'delete login');

// non-super-admin cannot use these
const ops = must(await A.post('users', { username: 'opsx', full_name: 'Ops X', roles: ['finance_admin'] }), 'finance admin user');
const O = client();
must(await O.post('auth/login', { identifier: 'opsx', password: ops.temporary_password }), 'finance admin login');
await O.post('auth/change-password', { current_password: ops.temporary_password, new_password: 'OpsX2026pass' });
fail(await O.post(`funding/${loanE.id}/delete`, {}), 'finance admin cannot delete funding');

// reset everything
fail(await A.post('settings/reset-data', { confirm: 'DELETE ALL DATA', password: 'wrong' }), 'reset needs the right password');
const rs = must(await A.post('settings/reset-data', { confirm: 'DELETE ALL DATA', password: 'Founder123' }), 'reset all data');
const after = (await A.get('lookups')).data;
log(after.parties.length === 0 && after.products.length === 0, 'no contacts or products left');
log(near(await bal(bank.id), 0), 'bank back to 0');
const fl = (await A.get('funding')).data;
log(fl.rows.length === 0, 'no funding left');
log(!(await A.get('users')).data.some((x) => x.username === 'opsx'), 'other logins removed');
const again = must(await A.post('funding', { kind: 'owner_capital', party_name: 'Owner', amount: 1000, received_date: '2026-12-14', receiving_account_id: bank.id }), 'new entry after reset');
log(/0001$/.test(again.code), `numbering restarted (${again.code})`);
void rs;

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
