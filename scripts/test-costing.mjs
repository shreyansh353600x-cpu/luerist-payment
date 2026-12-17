// Costing: landed cost on bills, materials supplied to a manufacturer, manufacturer portal, data pack import.
// Generic test data only. Run on a fresh database.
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
const fail = (r, what) => { log(!r.ok, `${what}${r.ok ? '' : ''}${!r.ok ? ' → ' + r.error : ' (was allowed!)'}`); return r; };
const near = (a, b, d = 0.05) => Math.abs(Number(a) - Number(b)) < d;

const A = client();
const st = await A.get('setup/status');
if (!st.data.has_users) must(await A.post('setup', { username: 'founder', full_name: 'Founder', password: 'Founder123' }), 'setup');
must(await A.post('auth/login', { identifier: 'founder', password: 'Founder123' }), 'login');
let L = (await A.get('lookups')).data;
const bank = L.money_accounts.find((a) => a.subtype === 'bank');
const wh = L.locations.find((l) => l.name === 'Main Warehouse');
const unitCost = async (pid) => {
  const rows = (await A.get(`stock?product_id=${pid}`)).data;
  const q = rows.reduce((s, r) => s + Number(r.qty), 0);
  return q ? rows.reduce((s, r) => s + Number(r.qty) * Number(r.unit_cost), 0) / q : 0;
};
const qtyAt = async (pid, locId) => (await A.get(`stock?product_id=${pid}`)).data.filter((r) => r.location_id === locId).reduce((s, r) => s + Number(r.qty), 0);
const books = async (what) => {
  const tb = (await A.get('reports/trial_balance?period=all')).data;
  log(near(tb.total_dr, tb.total_cr), `${what}: trial balance ${tb.total_dr} = ${tb.total_cr}`);
  const inv = tb.rows.find((r) => r.subtype === 'inventory');
  const invBal = inv ? Number(inv.dr_balance) - Number(inv.cr_balance) : 0;
  const prods = (await A.get('products')).data;
  const stockVal = prods.reduce((s, p) => s + Number(p.stock_value), 0);
  return { invBal, stockVal };
};

must(await A.post('funding', { kind: 'owner_capital', party_name: 'Owner', amount: 500000, received_date: '2026-09-01', receiving_account_id: bank.id }), 'capital 5,00,000');

// contacts, a manufacturer site, products
const sup = must(await A.post('parties', { name: 'Tube Maker', categories: ['supplier'], phone: '9000000201' }), 'container supplier');
const prt = must(await A.post('parties', { name: 'Print Shop', categories: ['supplier'], phone: '9000000202' }), 'printer');
const mfr = must(await A.post('parties', { name: 'Fill Labs', categories: ['manufacturer'], phone: '9000000203' }), 'manufacturer');
const site = must(await A.post('locations', { name: 'Fill Labs site', type: 'manufacturer', party_id: mfr.id }), 'manufacturer location linked to contact');
const dupLoc = await A.post('locations', { name: 'fill labs SITE', type: 'warehouse' });
log(!dupLoc.ok, 'duplicate location name blocked');
const tube = must(await A.post('products', { sku: 'T-TUBE', name: 'Test Tube 5 ml', category: 'Packaging Materials' }), 'tube product');
const cap = must(await A.post('products', { sku: 'T-CAP', name: 'Test Cap', category: 'Packaging Materials' }), 'cap product');
const gloss = must(await A.post('products', { sku: 'T-GLOSS', name: 'Test Gloss', shade: 'Rose', selling_price: 399 }), 'finished product');

// 1. supplier order with freight → bill spreads freight by value
let po1 = must(await A.post('purchase-orders', { order_type: 'supply', party_id: sup.id, approve_now: true, shipping_charges: 600,
  items: [{ product_id: tube.id, product_name: 'Test Tube 5 ml', quantity: 1000, unit_price: 20 }, { product_id: cap.id, product_name: 'Test Cap', quantity: 1000, unit_price: 10 }] }), 'supply order 30,600');
must(await A.post(`purchase-orders/${po1.id}/status`, { status: 'accepted' }), 'accepted');
po1 = (await A.get(`purchase-orders/${po1.id}`)).data;
must(await A.post('grns', { po_id: po1.id, location_id: wh.id, receiving_date: '2026-09-10', items: po1.items.map((i) => ({ po_item_id: i.id, product_id: i.product_id, dispatched_qty: 1000, received_qty: 1000 })) }), 'goods received');
log(near(await unitCost(tube.id), 20), 'tube cost 20 before bill');
must(await A.post('purchase-bills', { po_id: po1.id, bill_no: 'TM-1', bill_date: '2026-09-10', goods_value: 30000, other_charges: 600 }), 'bill with ₹600 freight');
log(near(await unitCost(tube.id), 20.4), `freight by value → tube ${(await unitCost(tube.id)).toFixed(4)} (20.40)`);
log(near(await unitCost(cap.id), 10.2), `freight by value → cap ${(await unitCost(cap.id)).toFixed(4)} (10.20)`);

// 2. printer's bill added to the tubes (bought from someone else)
const po2 = must(await A.post('purchase-orders', { order_type: 'supply', party_id: prt.id, approve_now: true, items: [{ product_name: 'Printing on tubes', quantity: 1000, unit_price: 3 }] }), 'printing order');
fail(await A.post('purchase-bills', { po_id: po2.id, bill_no: 'PS-1', bill_date: '2026-09-12', other_charges: 3000, gst_amount: 540, cost_targets: [{ product_id: tube.id, amount: 2000 }] }), 'targets not adding up blocked');
const b2 = must(await A.post('purchase-bills', { po_id: po2.id, bill_no: 'PS-1', bill_date: '2026-09-12', other_charges: 3000, gst_amount: 540, cost_targets: [{ product_id: tube.id, amount: 3000 }] }), 'printing bill → tubes');
log(near(await unitCost(tube.id), 23.4), `tube cost now ${(await unitCost(tube.id)).toFixed(4)} (23.40)`);
let v = await books('after printing bill');
log(near(v.invBal, v.stockVal, 1), `stock value ${v.stockVal.toFixed(2)} = inventory account ${v.invBal.toFixed(2)}`);

// 3. materials go to the manufacturer
must(await A.post('stock/movements', { type: 'transfer', product_id: tube.id, from_location_id: wh.id, to_location_id: site.id, qty: 1000, reason: 'For filling' }), 'tubes sent to manufacturer');
must(await A.post('stock/movements', { type: 'transfer', product_id: cap.id, from_location_id: wh.id, to_location_id: site.id, qty: 600, reason: 'For filling' }), '600 caps sent');

// 4. manufacturing order with materials per unit and GST on only part of it
let mo = must(await A.post('purchase-orders', { order_type: 'manufacturing', party_id: mfr.id, approve_now: true, gst_applicable: true, gst_rate: 18, gst_taxable: 10000,
  extra_charges: [{ label: 'Barcodes', amount: 1000 }],
  items: [{ product_id: gloss.id, product_name: 'Test Gloss', shade: 'Rose', quantity: 800, unit_price: 50, components: [{ product_id: tube.id, qty: 1 }, { product_id: cap.id, qty: 1 }] }] }), 'manufacturing order with materials');
log(near(mo.gst_amount, 1800) && near(mo.total, 42800), `GST only on ₹10,000 → ${mo.gst_amount}, total ${mo.total} (1800 / 42800)`);
mo = (await A.get(`purchase-orders/${mo.id}`)).data;
log(mo.items[0].components.length === 2 && mo.items[0].components[0].name === 'Test Tube 5 ml', 'order lines show materials by name');
log(mo.materials_status && mo.materials_status.items.find((x) => x.product_id === cap.id)?.spare === -200, 'order shows caps short by 200');
must(await A.post(`purchase-orders/${mo.id}/send`, {}), 'sent to manufacturer');

// manufacturer portal
const login = must(await A.post(`parties/${mfr.id}/portal-user`, { username: 'filllabs' }), 'manufacturer portal login');
const Mf = client();
must(await Mf.post('auth/login', { identifier: 'filllabs', password: login.temporary_password }), 'manufacturer logs in');
await Mf.post('auth/change-password', { current_password: login.temporary_password, new_password: 'FillLabs2026x' });
const portal = (await Mf.get('portal')).data;
const pt = portal?.materials?.items.find((x) => x.product_id === tube.id);
log(!!pt && pt.received === 1000 && pt.in_hand === 1000 && pt.needed === 800 && pt.spare === 200, 'portal: 1000 tubes with them, 800 needed, 200 extra');
log(!JSON.stringify(portal.materials).includes('unit_cost'), 'portal shows no costs for materials');
const pOrder = (await Mf.get(`portal/orders/${mo.id}`)).data;
log(pOrder?.materials_status?.items.length === 2, 'portal order shows materials for the order');
log((await Mf.get('purchase-orders')).status === 403, 'manufacturer cannot open staff screens');

// 5. receiving finished goods uses the materials
mo = (await A.get(`purchase-orders/${mo.id}`)).data;
must(await A.post(`purchase-orders/${mo.id}/status`, { status: 'dispatched' }), 'dispatched');
const short = await A.post('grns', { po_id: mo.id, location_id: wh.id, receiving_date: '2026-10-01', items: [{ po_item_id: mo.items[0].id, product_id: gloss.id, dispatched_qty: 700, received_qty: 700 }] });
log(!short.ok && /only 600/.test(short.error || ''), `not enough caps at manufacturer → ${short.error}`);
must(await A.post('stock/movements', { type: 'transfer', product_id: cap.id, from_location_id: wh.id, to_location_id: site.id, qty: 400, reason: 'More caps' }), '400 more caps sent');
const g1 = must(await A.post('grns', { po_id: mo.id, location_id: wh.id, receiving_date: '2026-10-01', items: [{ po_item_id: mo.items[0].id, product_id: gloss.id, dispatched_qty: 500, received_qty: 500 }] }), '500 gloss received');
log(near(await qtyAt(tube.id, site.id), 500) && near(await qtyAt(cap.id, site.id), 500), '500 tubes + 500 caps deducted at manufacturer');
log(near(await unitCost(gloss.id), 50 + 23.4 + 10.2), `gloss cost ${(await unitCost(gloss.id)).toFixed(4)} = 50 + 23.40 + 10.20`);
v = await books('after manufacturing receipt');
log(near(v.invBal, v.stockVal, 1), `stock value ${v.stockVal.toFixed(2)} = inventory account ${v.invBal.toFixed(2)}`);

// 6. manufacturer's bill before the rest arrives: barcodes split received / waiting
const bill = must(await A.post('purchase-bills', { po_id: mo.id, bill_no: 'FL-9', bill_date: '2026-10-02', goods_value: 40000, other_charges: 1000, gst_amount: 1800 }), 'manufacturer bill (barcodes ₹1,000)');
let moD = (await A.get(`purchase-orders/${mo.id}`)).data;
const bl = moD.bills.find((b) => b.bill_no === 'FL-9');
log(near(bl.cost_added, 625) && near(bl.cost_waiting, 375), `barcodes: ₹${bl.cost_added} added now, ₹${bl.cost_waiting} waits for 300 more`);
log(near(await unitCost(gloss.id), 83.6 + 1.25), `gloss cost ${(await unitCost(gloss.id)).toFixed(4)} (+1.25 barcodes)`);
const g2 = must(await A.post('grns', { po_id: mo.id, location_id: wh.id, receiving_date: '2026-10-05', items: [{ po_item_id: mo.items[0].id, product_id: gloss.id, dispatched_qty: 300, received_qty: 300 }] }), 'remaining 300 received');
moD = (await A.get(`purchase-orders/${mo.id}`)).data;
log(near(moD.bills.find((b) => b.bill_no === 'FL-9').cost_waiting, 0), 'waiting barcode cost applied on arrival');
log(near(await unitCost(gloss.id), 83.6 + 1.25), `all 800 gloss at ${(await unitCost(gloss.id)).toFixed(4)} (84.85)`);
v = await books('after second receipt');
log(near(v.invBal, v.stockVal, 1), `stock value ${v.stockVal.toFixed(2)} = inventory account ${v.invBal.toFixed(2)}`);

// 7. removing a receipt gives the materials back; removing a bill takes its cost off
must(await A.post(`grns/${g2.id}/delete`, { reason: 'test' }), 'second receipt deleted');
log(near(await qtyAt(tube.id, site.id), 500) && near(await qtyAt(cap.id, site.id), 500), 'its 300 tubes/caps are back at the manufacturer (500 each)');
moD = (await A.get(`purchase-orders/${mo.id}`)).data;
log(near(moD.bills.find((b) => b.bill_no === 'FL-9').cost_waiting, 375), 'its barcode share waits again');
must(await A.post(`purchase-bills/${b2.id}/delete`, { reason: 'test' }), 'printing bill deleted');
log(near(await qtyAt(tube.id, site.id), 500), 'tube stock unchanged');
v = await books('after deletes');
log(near(v.invBal - v.stockVal, 375, 1), `stock value ${v.stockVal.toFixed(2)} + ₹375 barcodes waiting for goods = inventory account ${v.invBal.toFixed(2)}`);
log(near(await unitCost(tube.id), 20.4), `tubes back to ${(await unitCost(tube.id)).toFixed(4)} without printing`);
const skip = must(await A.post('grns', { po_id: mo.id, location_id: wh.id, receiving_date: '2026-10-06', skip_materials: true, items: [{ po_item_id: mo.items[0].id, product_id: gloss.id, dispatched_qty: 300, received_qty: 300 }] }), 'receipt without deducting materials');
log(near(await qtyAt(tube.id, site.id), 500), 'materials untouched when skipped');
v = await books('after skipped receipt');
log(near(v.invBal, v.stockVal, 1), `waiting barcodes applied again → stock ${v.stockVal.toFixed(2)} = books ${v.invBal.toFixed(2)}`);
must(await A.patch(`locations/${site.id}`, { party_id: null }), 'location unlinked');

// 8. data pack: preview changes nothing, import once
const pack = {
  id: 'test-pack-1', title: 'Test pack',
  parties: [{ key: 'v', name: 'Pack Vendor', categories: ['supplier'], phone: '9000000301' }, { key: 'm', name: 'Pack Maker', categories: ['manufacturer'], phone: '9000000302' }, { key: 'l', name: 'Pack Lender', categories: ['lender'] }],
  locations: [{ key: 'ms', name: 'Pack Maker site', type: 'manufacturer', party: 'm' }],
  products: [{ key: 'c', sku: 'PK-CONT', name: 'Pack Container', category: 'Packaging Materials' }, { key: 'f', sku: 'PK-FG', name: 'Pack Balm', manufacturer: 'm' }],
  funding: [{ kind: 'borrowing', party: 'l', amount: 100000, date: '2026-09-01', account: 'bank' }],
  orders: [
    { key: 'po', type: 'supply', party: 'v', date: '2026-09-02', status: 'accepted', items: [{ product: 'c', qty: 100, rate: 10 }], shipping: 100 },
    { key: 'mo', type: 'manufacturing', party: 'm', date: '2026-09-02', status: 'in_production', items: [{ product: 'f', qty: 100, rate: 50, components: [{ product: 'c', qty: 1 }] }], gst: { rate: 18, taxable: 1000 } },
  ],
  events: [
    { type: 'payment', date: '2026-09-05', order: 'mo', amount: 2000, account: 'bank', reference: 'adv' },
    { type: 'bill', date: '2026-09-02', order: 'po', bill_no: 'NA-1', goods: 1000, other: 100 },
    { type: 'receipt', date: '2026-09-02', order: 'po', location: 'ms' },
    { type: 'payment', date: '2026-09-02', order: 'po', amount: 1100, account: 'bank' },
    { type: 'money_transfer', date: '2026-09-06', from: 'bank', to: 'cash', amount: 500 },
    { type: 'payment', date: '2026-09-06', order: 'mo', amount: 500, account: 'cash', mode: 'Cash' },
    { type: 'order_status', date: '2026-09-06', order: 'po', status: 'completed' },
  ],
};
const before = (await A.get('parties')).data.length;
const pv = must(await A.post('import/pack/preview', { pack }), 'pack preview');
log((await A.get('parties')).data.length === before, 'preview saved nothing');
log(pv?.result?.balanced && pv.result.orders.length === 2, 'preview shows balanced books and 2 orders');
const cont = pv?.result?.stock.find((s) => s.sku === 'PK-CONT');
log(cont && near(cont.unit_cost, 11) && cont.location === 'Pack Maker site', `bill before goods: container cost ${cont?.unit_cost} at ${cont?.location} (11.00)`);
log(near(pv.result.orders.find((o) => o.order_type === 'manufacturing').total, 5180), 'pack MO total with part GST 5,180');
const run = must(await A.post('import/pack/run', { pack }), 'pack imported');
log((await A.get('parties')).data.length === before + 3, '3 contacts added');
fail(await A.post('import/pack/run', { pack }), 'same pack twice blocked');
fail(await A.post('import/pack/run', { pack: { ...pack, id: 'test-pack-2', events: [{ type: 'payment', date: '2026-09-07', order: 'mo', amount: 999999999, account: 'cash' }] } }), 'bad pack rolls back');
log((await A.get('parties')).data.length === before + 3, 'nothing half-imported');
await books('after pack');

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
