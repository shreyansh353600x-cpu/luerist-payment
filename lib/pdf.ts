// Generates LUÉRIST documents (invoice, purchase order, vouchers, GRN) as PDF.
import path from 'path';
import fs from 'fs';
import PDFDocument from 'pdfkit';
import { one, q, notFound, forbidden } from './db';
import { Ctx, can, need } from './auth';
import { getSetting } from './setup';
import { inr, r2 } from './util';

const FONT_DIR = path.join(process.cwd(), 'assets', 'fonts');
const C = { ink: '#1c1418', muted: '#7a6d72', line: '#e6dde0', brand: '#5a1325', soft: '#f7f1f2' };

function words(n: number): string {
  const a = ['', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten', 'Eleven', 'Twelve', 'Thirteen', 'Fourteen', 'Fifteen', 'Sixteen', 'Seventeen', 'Eighteen', 'Nineteen'];
  const b = ['', '', 'Twenty', 'Thirty', 'Forty', 'Fifty', 'Sixty', 'Seventy', 'Eighty', 'Ninety'];
  const two = (x: number) => (x < 20 ? a[x] : b[Math.floor(x / 10)] + (x % 10 ? ' ' + a[x % 10] : ''));
  const three = (x: number) => (x >= 100 ? a[Math.floor(x / 100)] + ' Hundred' + (x % 100 ? ' ' + two(x % 100) : '') : two(x));
  let rupees = Math.floor(n);
  const paise = Math.round((n - rupees) * 100);
  const parts: string[] = [];
  const crore = Math.floor(rupees / 1e7); rupees %= 1e7;
  const lakh = Math.floor(rupees / 1e5); rupees %= 1e5;
  const thousand = Math.floor(rupees / 1e3); rupees %= 1e3;
  if (crore) parts.push(three(crore) + ' Crore');
  if (lakh) parts.push(two(lakh) + ' Lakh');
  if (thousand) parts.push(two(thousand) + ' Thousand');
  if (rupees) parts.push(three(rupees));
  return `Rupees ${parts.join(' ') || 'Zero'}${paise ? ' and ' + two(paise) + ' Paise' : ''} Only`;
}

type Col = { label: string; w: number; align?: 'left' | 'right' | 'center' };

class Doc {
  d: any;
  y = 0;
  biz: any;
  constructor(biz: any) {
    this.biz = biz;
    this.d = new PDFDocument({ size: 'A4', margin: 40, bufferPages: true, font: path.join(FONT_DIR, 'Inter-Regular.otf'), info: { Title: 'LUÉRIST', Author: 'LUÉRIST ERP' } } as any);
    this.d.registerFont('R', path.join(FONT_DIR, 'Inter-Regular.otf'));
    this.d.registerFont('S', path.join(FONT_DIR, 'Inter-SemiBold.otf'));
    this.d.registerFont('B', path.join(FONT_DIR, 'Inter-Bold.otf'));
    try { this.d.registerFont('Serif', path.join(FONT_DIR, 'Cormorant-SemiBold.woff')); } catch { this.d.registerFont('Serif', path.join(FONT_DIR, 'Inter-Bold.otf')); }
  }
  header(title: string, meta: [string, string][]) {
    const d = this.d;
    d.rect(0, 0, d.page.width, 6).fill(C.brand);
    d.fillColor(C.brand).font('Serif').fontSize(30).text('LUÉRIST', 40, 30, { characterSpacing: 3 });
    d.fillColor(C.muted).font('R').fontSize(8.5);
    const lines = [this.biz.legal_name && this.biz.legal_name !== 'LUÉRIST' ? this.biz.legal_name : null, this.biz.address, [this.biz.website, this.biz.instagram].filter(Boolean).join('  ·  '),
      [this.biz.email, this.biz.phone].filter(Boolean).join('  ·  '), this.biz.gstin ? `GSTIN: ${this.biz.gstin}` : null].filter(Boolean);
    d.text(lines.join('\n'), 40, 68, { width: 260, lineGap: 1.5 });
    d.fillColor(C.ink).font('B').fontSize(15).text(title.toUpperCase(), 300, 34, { width: 255, align: 'right', characterSpacing: 1 });
    let y = 58;
    for (const [k, v] of meta) {
      d.font('R').fontSize(8.5).fillColor(C.muted).text(k, 330, y, { width: 100, align: 'right' });
      d.font('S').fillColor(C.ink).text(v || '—', 435, y, { width: 120, align: 'right' });
      y += 13;
    }
    this.y = Math.max(y, 68 + lines.length * 12) + 14;
    d.moveTo(40, this.y).lineTo(555, this.y).lineWidth(0.6).strokeColor(C.line).stroke();
    this.y += 14;
  }
  party(label: string, lines: (string | null | undefined)[], right?: { label: string; lines: (string | null | undefined)[] }) {
    const d = this.d;
    const block = (x: number, lab: string, ls: any[]) => {
      d.font('S').fontSize(7.5).fillColor(C.muted).text(lab.toUpperCase(), x, this.y, { characterSpacing: 0.8 });
      d.font('R').fontSize(9.5).fillColor(C.ink).text(ls.filter(Boolean).join('\n') || '—', x, this.y + 12, { width: 240, lineGap: 1.5 });
      return d.y;
    };
    const y1 = block(40, label, lines);
    const y2 = right ? block(315, right.label, right.lines) : 0;
    this.y = Math.max(y1, y2) + 16;
  }
  table(cols: Col[], rows: any[][]) {
    const d = this.d;
    const x0 = 40;
    const drawHead = () => {
      d.rect(x0, this.y, 515, 20).fill(C.soft);
      let x = x0 + 6;
      d.font('S').fontSize(8).fillColor(C.brand);
      for (const c of cols) { d.text(c.label, x, this.y + 6, { width: c.w - 8, align: c.align || 'left' }); x += c.w; }
      this.y += 24;
    };
    drawHead();
    d.font('R').fontSize(8.8).fillColor(C.ink);
    for (const r of rows) {
      const h = Math.max(...r.map((cell, i) => d.heightOfString(String(cell ?? ''), { width: cols[i].w - 8 }))) + 8;
      if (this.y + h > 760) { d.addPage(); this.y = 50; drawHead(); d.font('R').fontSize(8.8).fillColor(C.ink); }
      let x = x0 + 6;
      r.forEach((cell, i) => { d.text(String(cell ?? ''), x, this.y + 3, { width: cols[i].w - 8, align: cols[i].align || 'left' }); x += cols[i].w; });
      this.y += h;
      d.moveTo(x0, this.y).lineTo(x0 + 515, this.y).lineWidth(0.4).strokeColor(C.line).stroke();
    }
    this.y += 10;
  }
  totals(rows: [string, string, boolean?][]) {
    const d = this.d;
    if (this.y + rows.length * 16 > 770) { d.addPage(); this.y = 50; }
    for (const [k, v, strong] of rows) {
      d.font(strong ? 'B' : 'R').fontSize(strong ? 11 : 9).fillColor(strong ? C.brand : C.ink);
      d.text(k, 320, this.y, { width: 130, align: 'right' });
      d.text(v, 455, this.y, { width: 100, align: 'right' });
      this.y += strong ? 18 : 14;
    }
    this.y += 6;
  }
  note(label: string, text?: string | null) {
    if (!text) return;
    const d = this.d;
    if (this.y > 740) { d.addPage(); this.y = 50; }
    d.font('S').fontSize(7.5).fillColor(C.muted).text(label.toUpperCase(), 40, this.y, { characterSpacing: 0.8 });
    d.font('R').fontSize(9).fillColor(C.ink).text(text, 40, this.y + 11, { width: 515, lineGap: 1.5 });
    this.y = d.y + 10;
  }
  kv(pairs: [string, any][]) {
    const d = this.d;
    for (const [k, v] of pairs) {
      if (v === null || v === undefined || v === '') continue;
      d.font('R').fontSize(9).fillColor(C.muted).text(k, 40, this.y, { width: 150 });
      d.font('S').fillColor(C.ink).text(String(v), 195, this.y, { width: 360 });
      this.y = Math.max(d.y, this.y + 14) + 3;
    }
    this.y += 6;
  }
  signatures(labels: string[]) {
    const d = this.d;
    if (this.y > 700) { d.addPage(); this.y = 60; }
    const y = Math.max(this.y + 30, 700);
    const w = 515 / labels.length;
    labels.forEach((l, i) => {
      const x = 40 + i * w;
      d.moveTo(x + 10, y).lineTo(x + w - 20, y).lineWidth(0.5).strokeColor(C.muted).stroke();
      d.font('R').fontSize(8).fillColor(C.muted).text(l, x + 10, y + 5, { width: w - 30, align: 'center' });
    });
  }
  footer(text: string) {
    const d = this.d;
    const range = d.bufferedPageRange();
    for (let i = range.start; i < range.start + range.count; i++) {
      d.switchToPage(i);
      d.font('R').fontSize(7).fillColor(C.muted).text(`${text}   ·   Page ${i + 1} of ${range.count}`, 40, 805, { width: 515, align: 'center', lineBreak: false });
    }
  }
  async buffer(): Promise<Buffer> {
    return new Promise((resolve) => {
      const chunks: Buffer[] = [];
      this.d.on('data', (c: Buffer) => chunks.push(c));
      this.d.on('end', () => resolve(Buffer.concat(chunks)));
      this.d.end();
    });
  }
}

const fmtDate = (s: any) => (s ? new Date(s).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' }) : '');

export async function renderDocument(ctx: Ctx, type: string, id: number): Promise<{ name: string; body: Buffer }> {
  const biz = await getSetting<any>('business');
  const doc = new Doc(biz);
  let name = `${type}-${id}.pdf`;

  if (type === 'sales-invoice') {
    need(ctx, 'sales', 'view');
    const s = await one<any>(`select * from sales_orders where id = $1`, [id]);
    if (!s) throw notFound('Sale');
    const items = await q<any>(`select i.*, p.hsn from sales_items i join products p on p.id = i.product_id where sales_order_id = $1 order by i.id`, [id]);
    const intra = String(s.place_of_supply || '').toLowerCase() === String(biz.state || 'Delhi').toLowerCase();
    const taxInvoice = Number(s.tax_total) > 0 && !!biz.gstin;
    doc.header(taxInvoice ? 'Tax Invoice' : 'Invoice', [['Invoice No.', s.invoice_no], ['Date', fmtDate(s.order_date)], ['Channel', s.channel.replace(/_/g, ' ')], ['Place of supply', s.place_of_supply]]);
    doc.party('Billed to', [s.customer_name, s.customer_address, s.customer_phone, s.customer_email, s.customer_gstin ? `GSTIN: ${s.customer_gstin}` : null],
      s.status === 'cancelled' ? { label: 'Status', lines: ['CANCELLED'] } : undefined);
    doc.table(
      [{ label: '#', w: 22 }, { label: 'Item', w: 170 }, { label: 'HSN', w: 48 }, { label: 'Qty', w: 38, align: 'right' }, { label: 'Rate', w: 62, align: 'right' },
        { label: 'Disc.', w: 50, align: 'right' }, { label: 'Taxable', w: 65, align: 'right' }, { label: 'GST', w: 60, align: 'right' }],
      items.map((it, i) => [i + 1, `${it.name}${it.shade ? ' – ' + it.shade : ''}${it.variant ? ' (' + it.variant + ')' : ''}\n${it.sku}`, it.hsn || '', it.qty, inr(it.unit_price), inr(it.discount), inr(it.taxable), `${it.gst_rate}%\n${inr(it.tax)}`]),
    );
    const t: [string, string, boolean?][] = [['Taxable value', inr(s.taxable_total)]];
    if (Number(s.tax_total) > 0) {
      if (intra) { t.push(['CGST', inr(r2(Number(s.tax_total) / 2))], ['SGST', inr(r2(Number(s.tax_total) - r2(Number(s.tax_total) / 2)))]); }
      else t.push(['IGST', inr(s.tax_total)]);
    }
    if (Number(s.shipping) > 0) t.push(['Shipping', inr(s.shipping)]);
    t.push(['Total', inr(s.total), true]);
    doc.totals(t);
    doc.note('Amount in words', words(Number(s.total)));
    doc.note('Payment', `${s.payment_status.replace(/_/g, ' ')}${s.payment_method ? ' · ' + s.payment_method : ''}`);
    doc.note('Terms', biz.invoice_terms);
    doc.signatures(['Customer', 'For LUÉRIST — Authorised Signatory']);
    doc.footer(`${biz.website || ''}  ·  ${biz.instagram || ''}  ·  This is a computer-generated document`);
    name = `${s.invoice_no.replace(/\//g, '-')}.pdf`;
  } else if (type === 'purchase-order') {
    const po = await one<any>(`select po.*, p.name, p.company_name, p.address, p.city, p.state, p.gstin, p.phone, p.email from purchase_orders po join parties p on p.id = po.party_id where po.id = $1`, [id]);
    if (!po) throw notFound('Order');
    if (!(ctx.user.party_id === po.party_id && !['draft', 'pending_approval', 'rejected'].includes(po.status))) need(ctx, 'purchase_orders', 'view');
    const items = await q<any>(`select * from po_items where po_id = $1 order by id`, [id]);
    doc.header(po.order_type === 'manufacturing' ? 'Manufacturing Order' : 'Purchase Order', [['Order No.', po.code], ['Date', fmtDate(po.order_date)], ['Expected delivery', fmtDate(po.expected_delivery)], ['Status', po.status.replace(/_/g, ' ')]]);
    doc.party(po.order_type === 'manufacturing' ? 'Manufacturer' : 'Supplier', [po.company_name || po.name, po.address, [po.city, po.state].filter(Boolean).join(', '), po.phone, po.gstin ? `GSTIN: ${po.gstin}` : null],
      { label: 'Deliver to', lines: [po.delivery_location || 'LUÉRIST', po.transport_responsibility ? `Transport: ${po.transport_responsibility}` : null] });
    doc.table(
      [{ label: '#', w: 22 }, { label: 'Product', w: 190 }, { label: 'Shade / Variant', w: 95 }, { label: 'Qty', w: 55, align: 'right' }, { label: 'Unit price', w: 70, align: 'right' }, { label: 'Amount', w: 83, align: 'right' }],
      items.map((it, i) => [i + 1, `${it.product_name}${it.size ? ' · ' + it.size : ''}${it.sku ? '\n' + it.sku : ''}`, [it.shade, it.variant].filter(Boolean).join(' / ') || '—', `${it.quantity} ${it.unit || ''}`, inr(it.unit_price), inr(it.amount)]),
    );
    const t: [string, string, boolean?][] = [];
    for (const x of po.extra_charges || []) t.push([x.label, inr(x.amount)]);
    if (Number(po.shipping_charges) > 0) t.push(['Shipping', inr(po.shipping_charges)]);
    t.push(['Subtotal', inr(po.subtotal)]);
    if (po.gst_applicable) t.push([`GST @ ${po.gst_rate}%`, inr(po.gst_amount)]);
    t.push(['Order total', inr(po.total), true]);
    if (Number(po.advance_amount) > 0) t.push(['Advance agreed', inr(po.advance_amount)]);
    doc.totals(t);
    const mats = (po.materials || []).filter((m: any) => m.provider && m.provider !== 'not_required');
    if (mats.length) doc.note('Materials responsibility', mats.map((m: any) => `${m.material}: ${({ manufacturer: 'Manufacturer', luerist: 'LUÉRIST', third_party: 'Third-party supplier' } as any)[m.provider] || m.provider}`).join('  ·  '));
    doc.note('Payment terms', [po.payment_terms, po.payment_due_date ? `Due ${fmtDate(po.payment_due_date)}` : null].filter(Boolean).join(' · '));
    doc.note('Special conditions', po.special_conditions);
    doc.note('Note', 'Approved price, quantity and products may only be changed through a change request approved by LUÉRIST.');
    doc.signatures(['Accepted by party', 'For LUÉRIST — Authorised Signatory']);
    doc.footer(`${po.code}  ·  ${biz.website || ''}`);
    name = `${po.code.replace(/\//g, '-')}.pdf`;
  } else if (type === 'payment-voucher' || type === 'receipt-voucher') {
    const p = await one<any>(
      `select pm.*, p.name as party_name, p.address as party_address, p.gstin as party_gstin, a.name as account_name, pp.name as personal_name, je.txn_no,
         u.full_name as created_by_name, ap.full_name as approved_by_name
       from payments pm left join parties p on p.id = pm.party_id left join accounts a on a.id = pm.account_id left join parties pp on pp.id = pm.paid_personally_by
       left join journal_entries je on je.id = pm.journal_entry_id left join users u on u.id = pm.created_by left join users ap on ap.id = pm.approved_by where pm.id = $1`,
      [id],
    );
    if (!p) throw notFound('Payment');
    const own = ctx.user.party_id && [p.party_id, p.assigned_to_party].includes(ctx.user.party_id);
    if (!own) need(ctx, 'payments', 'view');
    const against = p.against_type === 'purchase_order' ? (await one<any>(`select code from purchase_orders where id=$1`, [p.against_id]))?.code
      : p.against_type === 'expense' ? (await one<any>(`select code from expenses where id=$1`, [p.against_id]))?.code
      : p.against_type === 'sales_order' ? (await one<any>(`select invoice_no as code from sales_orders where id=$1`, [p.against_id]))?.code : null;
    doc.header(p.direction === 'out' ? 'Payment Voucher' : 'Receipt Voucher', [['Voucher No.', p.code], ['Date', fmtDate(p.pay_date)], ['Status', p.status.replace(/_/g, ' ')], ['Txn ID', p.txn_no || '—']]);
    doc.party(p.direction === 'out' ? 'Paid to' : 'Received from', [p.party_name, p.party_address, p.party_gstin ? `GSTIN: ${p.party_gstin}` : null]);
    doc.kv([
      ['Amount', inr(p.amount)], ['Amount in words', words(Number(p.amount))], ['Purpose', p.purpose], ['Against', against ? `${p.against_type.replace(/_/g, ' ')} ${against}` : p.against_type?.replace(/_/g, ' ')],
      [p.direction === 'out' ? 'Paid from' : 'Received into', p.personal_name ? `Personal funds of ${p.personal_name} (reimbursable)` : p.account_name],
      ['Mode', p.mode], ['Reference / UTR', p.reference], ['Prepared by', p.created_by_name], ['Approved by', p.approved_by_name],
    ]);
    doc.signatures(['Prepared by', 'Approved by', p.direction === 'out' ? 'Receiver' : 'Payer']);
    doc.footer(`${p.code}  ·  LUÉRIST internal voucher`);
    name = `${p.code.replace(/\//g, '-')}.pdf`;
  } else if (type === 'expense-voucher') {
    const e = await one<any>(
      `select e.*, p.name as vendor, a.name as account_name, je.txn_no, u.full_name as created_by_name, ap.full_name as approved_by_name, pp.name as personal_name, pa.name as paid_from_name
       from expenses e left join parties p on p.id = e.vendor_party_id left join accounts a on a.id = e.expense_account_id left join journal_entries je on je.id = e.journal_entry_id
       left join users u on u.id = e.created_by left join users ap on ap.id = e.approved_by left join parties pp on pp.id = e.paid_personally_by left join accounts pa on pa.id = e.paid_from_account_id where e.id = $1`,
      [id],
    );
    if (!e) throw notFound('Expense');
    if (e.created_by !== ctx.user.id && !can(ctx, 'expenses', 'view') && !can(ctx, 'transport', 'view') && !can(ctx, 'food', 'view')) throw forbidden();
    doc.header(`${e.category === 'Transport' ? 'Transport' : e.category === 'Food' ? 'Food' : 'Expense'} Voucher`, [['Voucher No.', e.code], ['Date', fmtDate(e.expense_date)], ['Status', e.status.replace(/_/g, ' ')], ['Txn ID', e.txn_no || '—']]);
    doc.party('Vendor / Paid to', [e.vendor || e.vendor_name || '—'], { label: 'Linked to', lines: [e.related_label || (e.related_module ? e.related_module.replace(/_/g, ' ') : '—')] });
    const det = e.details || {};
    const extra: [string, any][] = e.category === 'Transport'
      ? [['Transport type', det.transport_type], ['Route', [det.pickup, det.destination].filter(Boolean).join(' → ')], ['Mode / Vehicle', [det.mode, det.vehicle].filter(Boolean).join(' · ')], ['Courier / Tracking', [det.courier, det.tracking].filter(Boolean).join(' · ')], ['Freight', det.freight ? inr(det.freight) : null], ['Loading / Unloading', det.loading ? inr(det.loading) : null], ['Other charges', det.other_charges ? inr(det.other_charges) : null]]
      : e.category === 'Food'
        ? [['Occasion', det.occasion], ['Participants', det.participants], ['Persons', det.persons], ['Food type', det.food_type]]
        : [];
    doc.kv([
      ['Title', e.title], ['Category', `${e.category}${e.subcategory ? ' / ' + e.subcategory : ''}`], ['Accounting head', e.account_name], ...extra,
      ['Amount (before tax)', inr(e.amount)], ['Tax', e.tax_applicable ? `${e.tax_rate}% · ${inr(e.tax_amount)}` : 'Not applicable'], ['Total', inr(e.total)], ['In words', words(Number(e.total))],
      ['Payment', e.pay_mode === 'personal' ? `Paid personally by ${e.personal_name} (reimbursable)` : e.pay_mode === 'paid' ? `Paid from ${e.paid_from_name}` : e.payment_status.replace(/_/g, ' ')],
      ['Bill no.', det.bill_no], ['Prepared by', e.created_by_name], ['Approved by', e.approved_by_name], ['Description', e.description],
    ]);
    doc.signatures(['Prepared by', 'Approved by', 'Received by']);
    doc.footer(`${e.code}  ·  LUÉRIST internal voucher`);
    name = `${e.code.replace(/\//g, '-')}.pdf`;
  } else if (type === 'transfer-voucher') {
    need(ctx, 'transfers', 'view');
    const t = await one<any>(
      `select t.*, fa.name as from_name, ta.name as to_name, je.txn_no, u.full_name as created_by_name, ap.full_name as approved_by_name from transfers t
       join accounts fa on fa.id = t.from_account_id join accounts ta on ta.id = t.to_account_id left join journal_entries je on je.id = t.journal_entry_id
       left join users u on u.id = t.created_by left join users ap on ap.id = t.approved_by where t.id = $1`,
      [id],
    );
    if (!t) throw notFound('Transfer');
    doc.header('Fund Transfer Voucher', [['Voucher No.', t.code], ['Date', fmtDate(t.transfer_date)], ['Status', t.status.replace(/_/g, ' ')], ['Txn ID', t.txn_no || '—']]);
    doc.kv([['From', t.from_name], ['To', t.to_name], ['Amount', inr(t.amount)], ['In words', words(Number(t.amount))], ['Charges', Number(t.charges) ? inr(t.charges) : null], ['Purpose', t.purpose], ['Mode', t.mode], ['Reference', t.reference], ['Prepared by', t.created_by_name], ['Approved by', t.approved_by_name]]);
    doc.note('Note', 'Internal transfer between LUÉRIST accounts — not income or expense.');
    doc.signatures(['Prepared by', 'Approved by']);
    doc.footer(`${t.code}  ·  LUÉRIST internal voucher`);
    name = `${t.code.replace(/\//g, '-')}.pdf`;
  } else if (type === 'journal-voucher') {
    need(ctx, 'ledger', 'view');
    const e = await one<any>(`select e.*, u.full_name from journal_entries e left join users u on u.id = e.created_by where e.id = $1`, [id]);
    if (!e) throw notFound('Entry');
    const lines = await q<any>(`select l.*, a.code, a.name, p.name as party from journal_lines l join accounts a on a.id = l.account_id left join parties p on p.id = l.party_id where entry_id = $1 order by l.id`, [id]);
    doc.header('Journal Voucher', [['Txn ID', e.txn_no], ['Date', fmtDate(e.entry_date)], ['Status', e.status], ['Source', `${e.source_module || ''}`]]);
    doc.note('Narration', e.narration);
    doc.table([{ label: 'Account', w: 230 }, { label: 'Party', w: 125 }, { label: 'Debit', w: 80, align: 'right' }, { label: 'Credit', w: 80, align: 'right' }],
      lines.map((l) => [`${l.code} · ${l.name}${l.memo ? '\n' + l.memo : ''}`, l.party || '', Number(l.debit) ? inr(l.debit) : '', Number(l.credit) ? inr(l.credit) : '']));
    doc.totals([['Total', inr(lines.reduce((s, l) => s + Number(l.debit), 0)), true]]);
    doc.note('Reason', e.reason);
    doc.signatures(['Prepared by', 'Approved by']);
    doc.footer(`${e.txn_no}`);
    name = `${e.txn_no}.pdf`;
  } else if (type === 'grn') {
    need(ctx, 'grn', 'view');
    const g = await one<any>(`select g.*, po.code as po_code, p.name as party_name, l.name as location_name from grns g left join purchase_orders po on po.id = g.po_id left join parties p on p.id = g.party_id left join locations l on l.id = g.location_id where g.id = $1`, [id]);
    if (!g) throw notFound('GRN');
    const items = await q<any>(`select i.*, p.name, p.sku, p.shade from grn_items i join products p on p.id = i.product_id where grn_id = $1 order by i.id`, [id]);
    doc.header('Goods Receipt Note', [['GRN No.', g.code], ['Received', fmtDate(g.receiving_date)], ['Order', g.po_code], ['Status', g.status.replace(/_/g, ' ')]]);
    doc.party('From', [g.party_name, g.dispatch_date ? `Dispatched ${fmtDate(g.dispatch_date)}` : null, g.transport_details], { label: 'Received at', lines: [g.location_name, g.received_by ? `By ${g.received_by}` : null] });
    doc.table([{ label: 'Product', w: 150 }, { label: 'Batch / Expiry', w: 95 }, { label: 'Ordered', w: 50, align: 'right' }, { label: 'Dispatched', w: 55, align: 'right' }, { label: 'Received', w: 52, align: 'right' }, { label: 'Accepted', w: 52, align: 'right' }, { label: 'Damaged', w: 50, align: 'right' }, { label: 'Missing', w: 46, align: 'right' }],
      items.map((i) => [`${i.name}${i.shade ? ' – ' + i.shade : ''}\n${i.sku}`, `${i.batch_no || ''}${i.expiry_date ? '\nExp ' + fmtDate(i.expiry_date) : ''}`, i.ordered_qty, i.dispatched_qty, i.received_qty, i.accepted_qty, i.damaged_qty, i.missing_qty]));
    doc.note('Notes', g.notes);
    doc.signatures(['Received by', 'Verified by']);
    doc.footer(`${g.code}`);
    name = `${g.code.replace(/\//g, '-')}.pdf`;
  } else if (type === 'payslip') {
    const p = await one<any>(
      `select ps.*, r.period, r.code as run_code, r.status as run_status, e.code as emp_code, e.full_name, e.department, e.designation, e.joining_date, e.bank_details, e.user_id
       from payslips ps join payroll_runs r on r.id = ps.run_id join employees e on e.id = ps.employee_id where ps.id = $1`, [id]);
    if (!p) throw notFound('Payslip');
    if (p.user_id !== ctx.user.id) need(ctx, 'payroll', 'view');
    if (p.run_status !== 'approved' && p.user_id === ctx.user.id && !can(ctx, 'payroll', 'view')) throw forbidden('This payslip is not final yet');
    const [y, m] = p.period.split('-').map(Number);
    const monthName = new Date(Date.UTC(y, m - 1, 1)).toLocaleString('en-IN', { month: 'long', year: 'numeric', timeZone: 'UTC' });
    doc.header('Salary Slip', [['Month', monthName], ['Employee ID', p.emp_code], ['Payroll', p.run_code], ['Status', p.status.replace(/_/g, ' ')]]);
    doc.party('Employee', [p.full_name, [p.designation, p.department].filter(Boolean).join(' · '), p.joining_date ? `Joined ${fmtDate(p.joining_date)}` : null],
      { label: 'Attendance', lines: [`Working days: ${p.working_days}`, `Paid days: ${p.payable_days}`, `Loss of pay: ${p.lop_days}`] });
    doc.table([{ label: 'Earnings', w: 180 }, { label: 'Amount', w: 80, align: 'right' }, { label: 'Deductions', w: 175, align: 'right' }, { label: 'Amount', w: 80, align: 'right' }], [
      ['Basic / fixed salary (earned)', inr(p.earned), 'Statutory (PF / ESI / TDS)', inr(p.statutory)],
      ['Allowances', inr(p.allowances), 'Advance recovery', inr(p.advance_recovery)],
      ['Bonus', inr(p.bonus), 'Other deductions', inr(p.deductions)],
      ['Incentives', inr(p.incentives), '', ''],
    ]);
    doc.totals([['Gross earnings', inr(p.gross)], ['Total deductions', inr(r2(Number(p.statutory) + Number(p.advance_recovery) + Number(p.deductions)))], ['Net pay', inr(p.net), true]]);
    doc.note('Net pay in words', words(Number(p.net)));
    doc.note('Notes', p.notes);
    doc.signatures(['Employee', 'For LUÉRIST — HR']);
    doc.footer(`${p.run_code} · Monthly fixed salary ${inr(p.fixed)} · This is a computer-generated document`);
    name = `Payslip-${p.emp_code}-${p.period}.pdf`;
  } else if (type === 'event-statement' || type === 'influencer-statement') {
    const mod = type === 'event-statement' ? 'events' : 'influencers';
    const { getRecord } = await import('./services/records');
    const r = await getRecord(ctx, mod, id);
    const sm = r.summary || {};
    if (mod === 'events') {
      doc.header('Event Profit Statement', [['Event', r.code], ['Dates', `${fmtDate(r.start_date)}${r.end_date && r.end_date !== r.start_date ? ' – ' + fmtDate(r.end_date) : ''}`], ['Status', r.status.replace(/_/g, ' ')], ['Venue', r.data?.venue || '—']]);
      doc.party('Event', [r.title, r.data?.category, r.party_name ? `Organizer: ${r.party_name}` : null, r.data?.stall_number ? `Stall ${r.data.stall_number}` : null],
        { label: 'Stock', lines: [`Allocated: ${sm.allocated || 0}`, `Returned: ${sm.returned || 0}`, `Still at event: ${sm.at_event || 0}`] });
      doc.table([{ label: 'Expense', w: 300 }, { label: 'Status', w: 100 }, { label: 'Amount', w: 115, align: 'right' }],
        r.expenses.map((e: any) => [`${e.code} · ${e.category}\n${e.title}`, `${e.status} / ${e.payment_status}`, inr(e.total)]));
      const modes = Object.entries(sm.by_mode || {}).map(([k, v]) => [`Sales · ${k}`, inr(v)] as [string, string]);
      doc.totals([['Gross sales (incl. GST)', inr(sm.gross_sales)], ...modes, ['Net revenue (excl. GST)', inr(sm.revenue)], ['Cost of goods sold', inr(sm.cogs)], ['Event expenses', inr(sm.expenses)],
        ...(sm.deposits ? [['Refundable deposits (not expense)', inr(sm.deposits)] as [string, string]] : []), ['Event profit / loss', inr(sm.profit), true]]);
      name = `Event-${r.code.replace(/\//g, '-')}.pdf`;
    } else {
      doc.header('Influencer Collaboration Statement', [['Collaboration', r.code], ['Type', String(r.data?.collab_type || '').replace('_', ' + ')], ['Status', r.status.replace(/_/g, ' ')], ['Post by', fmtDate(r.due_date)]]);
      doc.party('Influencer', [r.party_name, r.party_phone, r.party_email], { label: 'Collaboration', lines: [r.title] });
      doc.table([{ label: 'Product sent', w: 260 }, { label: 'Batch', w: 90 }, { label: 'Qty', w: 55, align: 'right' }, { label: 'Cost', w: 110, align: 'right' }],
        (r.movements || []).map((m: any) => [`${m.name}${m.shade ? ' – ' + m.shade : ''} (${m.sku})`, m.batch_no || '', m.qty, inr(Number(m.qty) * Number(m.unit_cost))]));
      doc.table([{ label: 'Deliverable', w: 160 }, { label: 'Qty', w: 40, align: 'right' }, { label: 'Deadline', w: 90 }, { label: 'Status', w: 105 }, { label: 'Link', w: 120 }],
        (r.data?.deliverables || []).map((d: any) => [d.type || '', d.qty || 1, fmtDate(d.deadline), String(d.status || 'pending').replace(/_/g, ' '), d.link || '']));
      doc.totals([['Product cost (barter)', inr(sm.product_cost)], ['Cash paid / payable', inr(sm.cash)], ['Shipping', inr(sm.shipping)], ['Other', inr(sm.other)], ['Total collaboration cost', inr(sm.total_cost), true]]);
      name = `Collab-${r.code}.pdf`;
    }
    doc.signatures(['Prepared by', 'Approved by']);
    doc.footer(`${r.code} · generated ${new Date().toISOString().slice(0, 10)}`);
  } else throw notFound('Document type');

  return { name, body: await doc.buffer() };
}
