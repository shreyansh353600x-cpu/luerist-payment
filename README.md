# LUÉRIST ERP

A single, connected ERP for LUÉRIST: funding, money movement, manufacturing, purchasing, inventory, sales, billing and the books behind all of it.

**Principle:** one transaction → one central record → many connected modules → automatic updates → no duplicate accounting.

## Stack

| Layer | Choice | Why |
|---|---|---|
| App | Next.js 16 (App Router), React 19, TypeScript | Runs natively on Vercel |
| Database | PostgreSQL (Neon via Vercel Marketplace) | Relational, transactional, constraint triggers |
| Files | Vercel Blob (private store) | Bills, proofs, agreements |
| PDFs | pdfkit with bundled Inter / Cormorant fonts (₹ supported) | Invoices, POs, vouchers, GRNs |
| Exports | CSV + Excel (exceljs) | Permission-checked, formula-injection safe |

## First-time setup

1. The Vercel project needs `DATABASE_URL` (added automatically by the Neon integration), `APP_SECRET` and `SETUP_KEY`.
2. Deploy, then open the site. With no users yet, it shows **Set up LUÉRIST ERP**.
3. Enter the `SETUP_KEY`, then the founder's name, username and password. This runs the database migrations, seeds the chart of accounts, roles, locations and approval rules, and creates the Super Admin.
4. Sign in, turn on 2FA (Profile & Security), then create users from **Users**.

Later schema changes are applied automatically on the next request after a deploy.

## Modules in Phase 1

- **Login & security** — username / email / employee ID, bcrypt, lockout after failed attempts, IP rate limiting, TOTP 2FA (encrypted secrets), session expiry, new-location alerts, admin password reset and one-time reset links, login history. No public sign-up.
- **Roles & permissions** — 14 roles, module × action matrix (view/create/edit/submit/approve/reject/cancel/export/manage), multiple roles per user, custom roles, enforced on the server for every request.
- **Approvals** — rule-based (type, threshold, approver role); no self-approval except the founder; records have no financial effect until approved.
- **Notifications** — EMI due (configurable days before), overdue, repayments, payment due, delayed orders, low stock, near expiry, approvals, security; priority, grouping, read / acknowledge / snooze / dismiss.
- **Funding** — loans (auto EMI schedule, Feb/30th rule, partial, advance, foreclosure, reversal), savings (returnable or capital), borrowed money, owner capital, investment, grants. Never counted as revenue.
- **Trading** — trading accounts, daily realized P/L and charges (unrealized is memo only), calendar, monthly chart.
- **Accounts & transfers** — money accounts with opening balances; internal transfers with approval and charges; never income or expense.
- **Wallet holders** — wallet per holder, funding, assigned payment requests, holder submits proof, finance verifies, personal-money payments create reimbursements, fund requests.
- **Payments** — record or request, approval, wallet-holder execution, verify, fail, cancel, reverse; overpayment and duplicate-reference guards.
- **Expenses** (plus **Transport** and **Food** views over the same records) — categories mapped to accounts, asset vs operating, GST with input credit, paid now / later / personally, linked to orders or events.
- **Manufacturers & suppliers** — profiles, prospect → active pipeline, portal logins, balances.
- **Manufacturing & purchase orders** — shade/variant rows with MOQ, per-unit cost breakdown, materials responsibility matrix, extra charges, GST, advance; approval; issued to the party portal; price and quantity locked after approval (change requests need approval); status timeline.
- **Goods receipt** — dispatched / received / accepted / damaged / missing per batch; only accepted stock becomes sellable; shortages flagged.
- **Vendor bills** — the party's own invoice recorded against goods received (no fictitious invoices); duplicate bill numbers blocked.
- **Inventory** — products / SKUs / shades, batches with expiry, multiple locations, FEFO allocation, transfers, reserve / release, damage, write-off and adjustments with approval, low-stock and expiry alerts.
- **Sales** — channels, GST-inclusive pricing, discount limits, FEFO stock issue, cost of goods sold, receipts, cancellation with restock and refund; website order webhook with duplicate prevention.
- **Accounting** — chart of accounts, double-entry journal with database-level balance check and immutability, reversals only, manual journals with approval, account statements, P&L, balance sheet, cash flow, trial balance, GST summary, party balances.
- **Billing & documents** — tax invoice (CGST/SGST or IGST), purchase order, payment / receipt / expense / transfer / journal vouchers, GRN; numbered per financial year (April–March).
- **Portals** — manufacturer and supplier (own orders, status updates, change requests, payments), wallet holder (balance, requests, proof submission, fund requests).
- **Audit log** — append-only (database trigger), old and new values, IP and device.

## Website integration

`POST /api/integrations/website/orders` with header `x-api-key` (generate in Settings → Website integration).

```json
{ "order_id": "WEB-1001", "date": "2026-12-15",
  "customer": { "name": "Riya", "phone": "9876543210", "email": "", "address": "", "state": "Delhi" },
  "items": [{ "sku": "LG-MAUVE-5", "qty": 2, "price": 450, "discount": 0 }],
  "shipping": 0, "payment_status": "paid", "payment_method": "Razorpay", "payment_reference": "pay_xxx" }
```

The same `order_id` is never imported twice. Failed syncs are logged and can be retried from Settings.

## Tests

`scripts/test-api.mjs` runs the business scenarios end to end against a running server (setup, loan and EMI schedule, transfers, trading, wallet holder payment and verification, manufacturer portal and isolation, change request, GRN with shortage and damage, vendor bill, transport linked to an order, reimbursement, sale with FEFO and COGS, write-off approval, website duplicate sync, payment reversal, employee isolation, balanced trial balance and balance sheet, PDFs, exports).

```bash
DATABASE_URL=postgres://… npm run dev
node scripts/test-api.mjs
```

## Phase 2 modules

- **Orders**: approved orders can be edited (products, shades, quantity, price, charges, dates). An edit sends the order back for approval as a new revision; rejecting it restores the previous version automatically. Quantities can't go below what was already received.
- **Delete**: orders and contacts with nothing linked are removed completely. With money or stock linked, only the Super Admin can force-delete — every payment, vendor bill, goods receipt and linked expense is reversed first and the record is hidden (audit log keeps everything).
- **HR**: employees (with optional login), check-in / check-out, attendance month view and corrections, leave requests with balances, holidays, announcements, payroll from attendance (approval → posts salary expense / payable / statutory / advance recovery), salary payments, salary advances, payslip PDFs.
- **My work**: every staff login gets tasks, attendance, leaves, payslips and expense claims.
- **Record modules** (one shared engine, `lib/modulesConfig.ts`): stalls & events (stock to the event, stall sales, linked expenses, event P&L PDF), influencer collaborations (barter dispatch from stock at cost, cash fees, shipping, deliverables, performance), ad campaigns, website & technology renewals, documents with versions and confidentiality, compliance due dates, refunds (vendor refunds, customer refunds, write-off of the unrefunded part), customer support tickets, purchase requests with quotation comparison → order, product costing, tasks.
- **Sales returns**: partial returns reverse revenue, GST and cost for the returned units only.
- **Loans**: money kept back by the lender can be booked as charges or as closing an earlier business loan; EMIs can be paid by a person from their own money (the business then owes them).
- **Address search** everywhere an address is typed: OpenStreetMap (Photon) search and India Post PIN-code lookup — free, no key, cached.
- **Excel import** (Settings → Import from old app, Super Admin): upload the old app's full export, review a preview with every assumption, then import in one all-or-nothing transaction. Owner answers the old app didn't know are typed on that screen; defaults can be supplied through the `IMPORT_DEFAULTS` environment variable (JSON). The workbook itself is never stored in the repository.

Tests: `node scripts/test-v2.mjs` (after `test-api.mjs`) and `IMPORT_FILE=/path/export.xlsx node scripts/test-import.mjs` on a fresh database.

## Still to come

Forecasting, credit / debit notes, performance reviews.

## Previous app

The earlier LUÉRIST finance app is still available at `/legacy.html`. Its data stays in the Google Sheet.
