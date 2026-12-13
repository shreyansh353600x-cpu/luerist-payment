// Import check: IMPORT_FILE=/path/export.xlsx node scripts/test-import.mjs  (fresh database; answers come from IMPORT_DEFAULTS on the server)
import fs from 'fs';
const BASE = process.env.BASE || 'http://localhost:3000';
const FILE = process.env.IMPORT_FILE;
if (!FILE) { console.log('Set IMPORT_FILE'); process.exit(1); }
let fails = 0;
const log = (ok, msg) => { console.log(`${ok ? '✓' : '✗'} ${msg}`); if (!ok) fails++; };
let cookie = '';
const call = async (method, path, body, form) => {
  const res = await fetch(BASE + '/api/' + path, { method, headers: form ? { cookie } : { 'content-type': 'application/json', cookie }, body: form || (body ? JSON.stringify(body) : undefined) });
  const sc = res.headers.get('set-cookie');
  if (sc) cookie = sc.split(';')[0];
  return { status: res.status, ...(await res.json().catch(() => ({}))) };
};
const must = (r, what) => { if (!r.ok) console.log('   →', r.status, r.error); log(!!r.ok, what); return r.data; };
const form = (extra = {}) => {
  const f = new FormData();
  f.append('file', new Blob([fs.readFileSync(FILE)]), 'export.xlsx');
  f.append('answers', JSON.stringify(extra));
  return f;
};

const st = await call('GET', 'setup/status');
if (!st.data.has_users) must(await call('POST', 'setup', { username: 'founder', full_name: 'Founder', password: 'Founder123' }), 'setup');
must(await call('POST', 'auth/login', { identifier: 'founder', password: 'Founder123' }), 'login');
const L = (await call('GET', 'lookups')).data;
const bank = L.money_accounts.find((a) => a.subtype === 'bank');

// something typed by hand before the import (to be deleted)
const m = must(await call('POST', 'parties', { name: 'Hand Entered Labs', categories: ['manufacturer'], phone: '9000000999' }), 'hand-entered manufacturer');
const po = must(await call('POST', 'purchase-orders', { order_type: 'manufacturing', party_id: m.id, approve_now: true, items: [{ product_name: 'Test', quantity: 10, unit_price: 10 }] }), 'hand-entered order');
must(await call('POST', 'payments', { direction: 'out', against_type: 'purchase_order', against_id: po.id, amount: 50, account_id: bank.id, approve_now: true }), 'hand-entered payment');

const pv = must(await call('POST', 'import/preview', null, form()), 'preview');
console.log('   steps:\n    - ' + pv.steps.join('\n    - '));
console.log('   assumptions:\n    - ' + pv.assumptions.join('\n    - '));
console.log('   warnings:\n    - ' + pv.warnings.join('\n    - '));
console.log('   skipped:', pv.skipped.map((s) => `${s.id} (${s.reason})`).join('; '));
console.log('   totals:', JSON.stringify(pv.totals));
const t0 = Date.now();
const run = must(await call('POST', 'import/run', null, form()), 'import ran');
console.log(`   ${run?.log?.length} steps in ${((Date.now() - t0) / 1000).toFixed(1)}s`);
log((await call('POST', 'import/run', null, form())).status === 400, 'same file cannot be imported twice');

const acc = (await call('GET', 'accounts')).data;
const b = acc.find((a) => a.id === bank.id);
log(Math.abs(Number(b.balance) - pv.totals.bank_net) < 0.5, `bank balance ₹${b.balance} (expected ₹${pv.totals.bank_net})`);
for (const a of acc.filter((x) => x.subtype === 'trading')) console.log(`   ${a.name}: ₹${a.balance}`);
const parties = (await call('GET', 'parties')).data;
for (const p of parties) console.log(`   ${p.code} ${p.name} [${p.categories}] payable ${p.payable} orders ${p.order_count}`);
const mf = (await call('GET', 'parties?category=manufacturer')).data;
log(mf.length === 1 && mf[0].gstin, `one manufacturer left: ${mf.map((x) => x.name).join(', ')}`);
const pos = (await call('GET', 'purchase-orders')).data;
for (const o of pos) console.log(`   ${o.code} ${o.party_name} ${o.status} total ₹${o.total} paid ₹${o.paid}`);
const fund = (await call('GET', 'funding')).data;
const ln = fund.rows ? fund.rows[0] : (fund.items || fund)[0];
const ld = (await call('GET', `funding/${ln.id}`)).data;
console.log(`   loan ${ld.code} emi ₹${ld.details.emi_amount} paid installments: ${ld.schedule.filter((s) => s.status === 'paid').length} outstanding liability ₹${ld.liability ?? ld.outstanding ?? ''}`);
const people = parties.filter((p) => p.designation === 'Team member' || p.categories.includes('other'));
for (const p of people) {
  const d = (await call('GET', `parties/${p.id}`)).data;
  console.log(`   ${p.name}: business owes ₹${d.balances.reimbursement_payable}`);
}
const stock = (await call('GET', 'stock')).data;
const byLoc = {};
for (const s of stock) byLoc[s.location] = (byLoc[s.location] || 0) + Number(s.qty) * Number(s.unit_cost || 0);
console.log('   stock value by location', JSON.stringify(byLoc));
const tb = (await call('GET', 'reports/trial_balance?period=all')).data;
log(Math.abs(tb.total_dr - tb.total_cr) < 0.05, `trial balance ${tb.total_dr} = ${tb.total_cr}`);
const bs = (await call('GET', 'reports/balance_sheet?period=all')).data;
log(bs.balanced, `balance sheet A ${bs.total_assets} = L ${bs.total_liabilities} + E ${bs.total_equity}`);
const pnl = (await call('GET', 'reports/pnl?period=all')).data;
console.log('   P&L', JSON.stringify({ revenue: pnl.revenue, cogs: pnl.cogs, opex: pnl.operating_expenses, other: pnl.other_income, net: pnl.net_profit }));
const inv = bs.sections ? JSON.stringify(bs.sections).match(/Inventory[^}]*?"amount":([\d.]+)/)?.[1] : null;
console.log('   inventory on balance sheet', inv);
console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
