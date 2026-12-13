// Shared definitions for the record-based modules (used by both the API and the screens).
// Each module has its own fields; common columns (title, status, party, user, dates, amount) are stored as columns,
// everything else in the record's data. Money effects always go through the ledger (expenses, payments, stock).

export type FieldType =
  | 'text' | 'textarea' | 'number' | 'money' | 'percent' | 'date' | 'time' | 'url' | 'select' | 'multi' | 'yesno'
  | 'party' | 'user' | 'product' | 'location' | 'account' | 'file' | 'files' | 'address' | 'lines';

export type FieldDef = {
  k: string;
  label: string;
  type: FieldType;
  options?: (string | [string, string])[];
  req?: boolean;
  full?: boolean;
  hint?: string;
  placeholder?: string;
  cats?: string[];
  showIf?: (v: any) => boolean;
  cols?: FieldDef[];
  def?: any;
};

export type SectionDef = { title: string; fields: FieldDef[]; showIf?: (v: any) => boolean };

export type ModuleDef = {
  key: string;
  perm: string;
  label: string;
  singular: string;
  prefix: string;
  route: string;
  statuses: string[];
  defaultStatus: string;
  approvalType?: string;
  sections: SectionDef[];
  list: { k: string; label: string; type?: 'money' | 'date' | 'status' | 'party' | 'user' | 'number' }[];
  sub: string;
};

export const COLUMN_KEYS = ['title', 'status', 'party_id', 'user_id', 'start_date', 'end_date', 'due_date', 'amount', 'files'];

const yn = (k: string, label: string, extra: Partial<FieldDef> = {}): FieldDef => ({ k, label, type: 'yesno', ...extra });
const when = (k: string, ...vals: any[]) => (v: any) => vals.includes(v?.[k]);
const isYes = (k: string) => (v: any) => !!v?.[k];

export const MODULE_DEFS: Record<string, ModuleDef> = {
  events: {
    key: 'events', perm: 'events', label: 'Stalls, Events & Exhibitions', singular: 'Event', prefix: 'EVT', route: '/events',
    sub: 'Every stall and exhibition — booking, decoration, transport, food, helpers, stock and profit in one place',
    statuses: ['planned', 'booked', 'confirmed', 'in_progress', 'completed', 'cancelled'], defaultStatus: 'planned',
    sections: [
      { title: 'Event', fields: [
        { k: 'title', label: 'Event name', type: 'text', req: true },
        { k: 'category', label: 'Event category', type: 'select', options: ['College fest', 'Exhibition', 'Flea market', 'Pop-up', 'Corporate event', 'Market stall', 'Other'] },
        { k: 'party_id', label: 'Organizer', type: 'party', cats: ['organizer'] },
        { k: 'organizer_contact', label: 'Organizer contact', type: 'text' },
        { k: 'venue', label: 'Venue', type: 'text', placeholder: 'e.g. College campus, Greater Noida' },
        { k: 'location', label: 'Location / address', type: 'address', full: true },
        { k: 'start_date', label: 'Start date', type: 'date', req: true },
        { k: 'end_date', label: 'End date', type: 'date' },
        { k: 'daily_start', label: 'Daily start time', type: 'time' },
        { k: 'daily_end', label: 'Daily end time', type: 'time' },
        { k: 'stall_number', label: 'Stall number', type: 'text' },
        { k: 'stall_size', label: 'Stall size', type: 'text', placeholder: '10 × 10 ft' },
      ] },
      { title: 'Booking', fields: [
        { k: 'booking_date', label: 'Booking date', type: 'date' },
        { k: 'amount', label: 'Booking amount', type: 'money' },
        { k: 'security_deposit', label: 'Security deposit', type: 'money' },
        yn('deposit_refundable', 'Deposit refundable?', { def: true }),
        { k: 'due_date', label: 'Remaining payment due', type: 'date' },
      ] },
      { title: 'What does this event need?', fields: [
        yn('decoration_required', 'Decoration required?'),
        { k: 'decoration_vendor', label: 'Decoration vendor', type: 'text', showIf: isYes('decoration_required') },
        { k: 'decoration_materials', label: 'Materials', type: 'text', showIf: isYes('decoration_required') },
        { k: 'decoration_estimate', label: 'Estimated cost', type: 'money', showIf: isYes('decoration_required') },
        yn('transport_required', 'Transport required?'),
        { k: 'transport_plan', label: 'Transport plan / vehicle', type: 'text', showIf: isYes('transport_required') },
        yn('food_required', 'Food expense?'),
        { k: 'food_participants', label: 'Participants', type: 'text', showIf: isYes('food_required') },
        yn('helpers_required', 'Helpers required?'),
        { k: 'helpers', label: 'Helpers', type: 'lines', full: true, showIf: isYes('helpers_required'), cols: [
          { k: 'name', label: 'Name', type: 'text' }, { k: 'work', label: 'Work', type: 'text' }, { k: 'paid', label: 'Paid?', type: 'yesno' },
          { k: 'days', label: 'Days', type: 'number' }, { k: 'amount', label: 'Amount', type: 'money' },
          { k: 'payment_status', label: 'Payment', type: 'select', options: ['unpaid', 'paid'] },
        ] },
        yn('inventory_required', 'Inventory required?', { hint: 'Allocate stock from the event page after saving' }),
      ] },
      { title: 'Notes', fields: [{ k: 'notes', label: 'Notes', type: 'textarea', full: true }, { k: 'files', label: 'Documents', type: 'files', full: true }] },
    ],
    list: [{ k: 'title', label: 'Event' }, { k: 'start_date', label: 'Starts', type: 'date' }, { k: 'party_id', label: 'Organizer', type: 'party' }, { k: 'amount', label: 'Booking', type: 'money' }, { k: 'status', label: 'Status', type: 'status' }],
  },

  influencers: {
    key: 'influencers', perm: 'influencers', label: 'Influencer Collaborations', singular: 'Collaboration', prefix: 'COL', route: '/influencers',
    sub: 'Paid, barter or both — products, shipping, cash and deliverables all linked to stock and the books',
    statuses: ['draft', 'negotiation', 'pending_approval', 'approved', 'product_pending_dispatch', 'product_shipped', 'product_delivered', 'content_pending', 'content_submitted', 'revision_required', 'content_approved', 'content_published', 'payment_pending', 'partially_paid', 'completed', 'cancelled', 'disputed'],
    defaultStatus: 'draft', approvalType: 'influencer_collab',
    sections: [
      { title: 'Collaboration', fields: [
        { k: 'party_id', label: 'Influencer', type: 'party', cats: ['influencer'], req: true },
        { k: 'title', label: 'Collaboration name', type: 'text', req: true, placeholder: 'e.g. Fresh Drops launch reel' },
        { k: 'collab_type', label: 'Collaboration type', type: 'select', req: true, options: [['paid', 'Paid'], ['barter', 'Barter'], ['paid_barter', 'Paid + Barter']] },
        { k: 'start_date', label: 'Start date', type: 'date' },
        { k: 'due_date', label: 'Posting deadline', type: 'date' },
      ] },
      { title: 'Barter — products', showIf: when('collab_type', 'barter', 'paid_barter'), fields: [
        { k: 'products', label: 'Products (from inventory)', type: 'lines', full: true, cols: [
          { k: 'product_id', label: 'Product / shade', type: 'product' }, { k: 'qty', label: 'Qty', type: 'number' },
        ] },
        { k: 'delivery_address', label: 'Delivery address', type: 'address', full: true },
        { k: 'shipping_mode', label: 'Shipping mode', type: 'select', options: ['Courier', 'Hand delivery', 'India Post', 'Other'] },
        { k: 'shipping_paid_by', label: 'Shipping paid by', type: 'select', options: ['LUÉRIST', 'Influencer'] },
      ] },
      { title: 'Paid — cash', showIf: when('collab_type', 'paid', 'paid_barter'), fields: [
        { k: 'amount', label: 'Collaboration amount', type: 'money', req: true },
        { k: 'advance', label: 'Advance', type: 'money' },
        { k: 'payment_due', label: 'Payment due date', type: 'date' },
        { k: 'tax_details', label: 'Tax / TDS details', type: 'text' },
      ] },
      { title: 'Deliverables', fields: [
        { k: 'deliverables', label: 'What will they create?', type: 'lines', full: true, cols: [
          { k: 'type', label: 'Type', type: 'select', options: ['Instagram Reel', 'Instagram Story', 'Instagram Post', 'Carousel Post', 'YouTube Short', 'YouTube Video', 'Product Review', 'Unboxing Video', 'UGC Content', 'Live Promotion', 'Other'] },
          { k: 'qty', label: 'Qty', type: 'number' }, { k: 'description', label: 'Brief', type: 'text' }, { k: 'draft_date', label: 'Draft by', type: 'date' },
          { k: 'deadline', label: 'Post by', type: 'date' }, { k: 'posted_date', label: 'Posted on', type: 'date' }, { k: 'link', label: 'Post link', type: 'url' },
          { k: 'status', label: 'Status', type: 'select', options: ['pending', 'draft_submitted', 'revision_required', 'approved', 'published'] },
        ] },
      ] },
      { title: 'Content usage rights', fields: [
        yn('reuse_allowed', 'Brand can reuse content?'), yn('ads_allowed', 'Can be used in ads?'),
        { k: 'usage_duration', label: 'Usage duration', type: 'text', placeholder: '6 months' }, { k: 'exclusivity', label: 'Exclusivity', type: 'text' },
        { k: 'files', label: 'Agreement / documents', type: 'files', full: true },
      ] },
      { title: 'Performance', fields: [
        { k: 'views', label: 'Views', type: 'number' }, { k: 'likes', label: 'Likes', type: 'number' }, { k: 'comments', label: 'Comments', type: 'number' },
        { k: 'shares', label: 'Shares', type: 'number' }, { k: 'saves', label: 'Saves', type: 'number' }, { k: 'reach', label: 'Reach', type: 'number' },
        { k: 'link_clicks', label: 'Link clicks', type: 'number' }, { k: 'coupon_code', label: 'Coupon code', type: 'text' },
        { k: 'attributed_orders', label: 'Attributed orders', type: 'number' }, { k: 'attributed_revenue', label: 'Attributed revenue', type: 'money' },
      ] },
      { title: 'Notes', fields: [{ k: 'notes', label: 'Negotiation notes', type: 'textarea', full: true }] },
    ],
    list: [{ k: 'title', label: 'Collaboration' }, { k: 'party_id', label: 'Influencer', type: 'party' }, { k: 'collab_type', label: 'Type' }, { k: 'amount', label: 'Cash', type: 'money' }, { k: 'due_date', label: 'Post by', type: 'date' }, { k: 'status', label: 'Status', type: 'status' }],
  },

  campaigns: {
    key: 'campaigns', perm: 'campaigns', label: 'Advertising Campaigns', singular: 'Campaign', prefix: 'ADS', route: '/campaigns',
    sub: 'Meta, Instagram, Google and YouTube campaigns — budget vs actual spend and results',
    statuses: ['draft', 'scheduled', 'active', 'paused', 'completed', 'cancelled'], defaultStatus: 'draft',
    sections: [
      { title: 'Campaign', fields: [
        { k: 'title', label: 'Campaign name', type: 'text', req: true },
        { k: 'platform', label: 'Platform', type: 'select', req: true, options: ['Meta Ads', 'Instagram Ads', 'Facebook Ads', 'Google Ads', 'YouTube Ads', 'Influencer Promotion', 'Other'] },
        { k: 'objective', label: 'Objective', type: 'select', options: ['Sales', 'Traffic', 'Awareness', 'Engagement', 'Leads', 'App installs', 'Other'] },
        { k: 'start_date', label: 'Start date', type: 'date' }, { k: 'end_date', label: 'End date', type: 'date' },
        { k: 'budget_type', label: 'Budget type', type: 'select', options: [['daily', 'Daily budget'], ['one_time', 'One-time / lifetime'], ['recurring', 'Recurring']] },
        { k: 'daily_budget', label: 'Daily budget', type: 'money', showIf: when('budget_type', 'daily') },
        { k: 'amount', label: 'Planned total budget', type: 'money' },
        { k: 'payment_account', label: 'Paid from account', type: 'account' },
        { k: 'user_id', label: 'Campaign manager', type: 'user' },
      ] },
      { title: 'Results', fields: [
        { k: 'impressions', label: 'Impressions', type: 'number' }, { k: 'clicks', label: 'Clicks', type: 'number' }, { k: 'leads', label: 'Leads', type: 'number' },
        { k: 'conversions', label: 'Conversions', type: 'number' }, { k: 'attributed_revenue', label: 'Attributed revenue', type: 'money' },
        { k: 'notes', label: 'Notes', type: 'textarea', full: true },
      ] },
    ],
    list: [{ k: 'title', label: 'Campaign' }, { k: 'platform', label: 'Platform' }, { k: 'start_date', label: 'Starts', type: 'date' }, { k: 'amount', label: 'Budget', type: 'money' }, { k: 'status', label: 'Status', type: 'status' }],
  },

  technology: {
    key: 'technology', perm: 'technology', label: 'Website & Technology', singular: 'Service', prefix: 'TEC', route: '/technology',
    sub: 'Domain, hosting, software and subscriptions — with renewal reminders',
    statuses: ['active', 'expired', 'cancelled'], defaultStatus: 'active',
    sections: [
      { title: 'Service', fields: [
        { k: 'title', label: 'Service name', type: 'text', req: true, placeholder: 'e.g. luerist.in domain' },
        { k: 'provider', label: 'Service provider', type: 'text', placeholder: 'GoDaddy, Hostinger, Shopify…' },
        { k: 'category', label: 'Category', type: 'select', req: true, options: ['Website Development', 'Website Maintenance', 'Domain', 'Hosting', 'SSL', 'Email Hosting', 'Software', 'API Services', 'AI Tools', 'Automation', 'Application Development', 'Subscription Services', 'Other'] },
        { k: 'description', label: 'Description', type: 'text', full: true },
        { k: 'start_date', label: 'Start date', type: 'date' },
        { k: 'due_date', label: 'Renewal / expiry date', type: 'date' },
        { k: 'billing_frequency', label: 'Billing frequency', type: 'select', options: [['monthly', 'Monthly'], ['quarterly', 'Quarterly'], ['yearly', 'Yearly'], ['one_time', 'One-time']] },
        { k: 'amount', label: 'Amount per cycle', type: 'money' },
        yn('tax_applicable', 'Tax applicable?'),
        yn('autopay', 'AutoPay enabled?'),
        { k: 'payment_account', label: 'Paid from', type: 'account' },
        { k: 'user_id', label: 'Assigned person', type: 'user' },
        { k: 'reminder_days', label: 'Remind days before', type: 'number', def: 7 },
        { k: 'files', label: 'Invoices', type: 'files', full: true },
        { k: 'notes', label: 'Notes', type: 'textarea', full: true },
      ] },
    ],
    list: [{ k: 'title', label: 'Service' }, { k: 'category', label: 'Category' }, { k: 'due_date', label: 'Renews', type: 'date' }, { k: 'amount', label: 'Amount', type: 'money' }, { k: 'status', label: 'Status', type: 'status' }],
  },

  documents: {
    key: 'documents', perm: 'documents', label: 'Documents', singular: 'Document', prefix: 'DOC', route: '/documents',
    sub: 'GST, Udyam, agreements, trademarks, contracts — with versions, expiry and access control',
    statuses: ['draft', 'active', 'expired', 'superseded'], defaultStatus: 'active',
    sections: [
      { title: 'Document', fields: [
        { k: 'title', label: 'Document name', type: 'text', req: true },
        { k: 'category', label: 'Category', type: 'select', req: true, options: ['GST Documents', 'MSME / Udyam', 'Manufacturing Agreements', 'Supplier Agreements', 'Employee Documents', 'Offer Letters', 'Contracts', 'Trademark Documents', 'Product Documents', 'Tax Documents', 'Legal Documents', 'Invoices', 'Other'] },
        { k: 'purpose', label: 'Purpose', type: 'text' },
        { k: 'issued_by', label: 'Issued by', type: 'text' },
        { k: 'party_id', label: 'Related person / company', type: 'party' },
        { k: 'related_module', label: 'Related module', type: 'select', options: ['Manufacturers', 'Suppliers', 'Employees', 'Funding', 'Sales', 'Events', 'Influencers', 'Other'] },
        { k: 'created_on', label: 'Creation date', type: 'date' },
        { k: 'start_date', label: 'Issue date', type: 'date' },
        { k: 'due_date', label: 'Expiry date', type: 'date' },
        { k: 'amount', label: 'Document charges', type: 'money' },
        yn('confidential', 'Confidential?', { hint: 'Only users with Documents → manage can open it' }),
        { k: 'version', label: 'Version', type: 'text', def: 'v1' },
        { k: 'files', label: 'Files', type: 'files', full: true },
        { k: 'notes', label: 'Notes', type: 'textarea', full: true },
      ] },
    ],
    list: [{ k: 'title', label: 'Document' }, { k: 'category', label: 'Category' }, { k: 'party_id', label: 'Related to', type: 'party' }, { k: 'due_date', label: 'Expires', type: 'date' }, { k: 'status', label: 'Status', type: 'status' }],
  },

  compliance: {
    key: 'compliance', perm: 'compliance', label: 'Compliance & Renewals', singular: 'Compliance item', prefix: 'CMP', route: '/compliance',
    sub: 'Registrations, licences, filings and renewals with due-date alerts',
    statuses: ['active', 'renewal_in_progress', 'renewed', 'expired', 'not_applicable'], defaultStatus: 'active',
    sections: [
      { title: 'Compliance item', fields: [
        { k: 'title', label: 'Compliance / document name', type: 'text', req: true },
        { k: 'category', label: 'Category', type: 'select', req: true, options: ['GST', 'MSME / Udyam', 'Trademark', 'Manufacturing Agreements', 'Product-related Documents', 'Licences', 'Contracts', 'Tax Filings', 'Other'] },
        { k: 'user_id', label: 'Responsible person', type: 'user' },
        { k: 'start_date', label: 'Issue date', type: 'date' },
        { k: 'due_date', label: 'Expiry / due date', type: 'date', req: true },
        yn('renewal_required', 'Renewal required?'),
        { k: 'amount', label: 'Renewal cost', type: 'money', showIf: isYes('renewal_required') },
        { k: 'payment_account', label: 'Payment source', type: 'account', showIf: isYes('renewal_required') },
        { k: 'reminder_days', label: 'Alert days before', type: 'number', def: 15 },
        { k: 'files', label: 'Documents', type: 'files', full: true },
        { k: 'notes', label: 'Notes', type: 'textarea', full: true },
      ] },
    ],
    list: [{ k: 'title', label: 'Item' }, { k: 'category', label: 'Category' }, { k: 'due_date', label: 'Due / expiry', type: 'date' }, { k: 'user_id', label: 'Responsible', type: 'user' }, { k: 'status', label: 'Status', type: 'status' }],
  },

  refunds: {
    key: 'refunds', perm: 'refunds', label: 'Refunds, Returns & Exchanges', singular: 'Refund', prefix: 'RFD', route: '/refunds',
    sub: 'Money coming back from vendors and organizers, or going back to customers — with settlement of anything not returned',
    statuses: ['requested', 'under_review', 'approved', 'rejected', 'processing', 'partially_refunded', 'refunded', 'failed', 'cancelled'], defaultStatus: 'requested',
    approvalType: 'refund',
    sections: [
      { title: 'Refund', fields: [
        { k: 'refund_type', label: 'Refund type', type: 'select', req: true, options: [['customer_refund', 'Customer refund'], ['customer_exchange', 'Customer exchange'], ['manufacturer_refund', 'Manufacturer refund'], ['supplier_refund', 'Supplier refund'], ['cancelled_deal', 'Cancelled deal refund'], ['event_booking', 'Event booking refund'], ['advance_refund', 'Advance payment refund'], ['other', 'Other business refund']] },
        { k: 'title', label: 'Short description', type: 'text', req: true },
        { k: 'party_id', label: 'Person / company', type: 'party', req: true },
        { k: 'purchase_order_id', label: 'Related order (manufacturer / supplier)', type: 'text', hint: 'Order number, e.g. MO/26-27/0003', showIf: when('refund_type', 'manufacturer_refund', 'supplier_refund', 'cancelled_deal', 'advance_refund') },
        { k: 'sale_ref', label: 'Related invoice', type: 'text', hint: 'For item returns use the sale page → Return items', showIf: when('refund_type', 'customer_refund', 'customer_exchange') },
        { k: 'expense_ref', label: 'Related expense / booking', type: 'text', hint: 'Expense ID, e.g. EXP/26-27/0012', showIf: when('refund_type', 'event_booking', 'other') },
        { k: 'original_amount', label: 'Original payment amount', type: 'money' },
        { k: 'requested_amount', label: 'Refund requested', type: 'money' },
        { k: 'amount', label: 'Approved refund amount', type: 'money', req: true },
        { k: 'start_date', label: 'Request date', type: 'date' },
        { k: 'reason', label: 'Reason', type: 'textarea', full: true, req: true },
        { k: 'files', label: 'Supporting documents', type: 'files', full: true },
      ] },
    ],
    list: [{ k: 'title', label: 'Refund' }, { k: 'refund_type', label: 'Type' }, { k: 'party_id', label: 'Party', type: 'party' }, { k: 'amount', label: 'Amount', type: 'money' }, { k: 'status', label: 'Status', type: 'status' }],
  },

  tickets: {
    key: 'tickets', perm: 'crm', label: 'Customer Support', singular: 'Ticket', prefix: 'TKT', route: '/support',
    sub: 'Complaints, replacements, refund requests and follow-ups',
    statuses: ['open', 'in_progress', 'waiting_customer', 'resolved', 'closed'], defaultStatus: 'open',
    sections: [
      { title: 'Ticket', fields: [
        { k: 'party_id', label: 'Customer', type: 'party', cats: ['customer'], req: true },
        { k: 'ticket_type', label: 'Type', type: 'select', req: true, options: ['Support', 'Complaint', 'Replacement request', 'Refund request', 'Follow-up', 'Feedback'] },
        { k: 'title', label: 'Subject', type: 'text', req: true },
        { k: 'priority', label: 'Priority', type: 'select', options: ['low', 'medium', 'high'], def: 'medium' },
        { k: 'invoice', label: 'Related invoice', type: 'text' },
        { k: 'due_date', label: 'Follow-up by', type: 'date' },
        { k: 'user_id', label: 'Assigned to', type: 'user' },
        { k: 'description', label: 'Details', type: 'textarea', full: true },
        { k: 'resolution', label: 'Resolution', type: 'textarea', full: true },
        { k: 'files', label: 'Attachments', type: 'files', full: true },
      ] },
    ],
    list: [{ k: 'title', label: 'Subject' }, { k: 'party_id', label: 'Customer', type: 'party' }, { k: 'ticket_type', label: 'Type' }, { k: 'due_date', label: 'Follow-up', type: 'date' }, { k: 'status', label: 'Status', type: 'status' }],
  },

  purchase_requests: {
    key: 'purchase_requests', perm: 'purchase_requests', label: 'Purchase Requests & Quotations', singular: 'Purchase request', prefix: 'PR', route: '/purchase-requests',
    sub: 'Ask before you buy — compare quotations, approve, then turn the best one into an order',
    statuses: ['draft', 'pending_approval', 'approved', 'ordered', 'rejected', 'cancelled'], defaultStatus: 'draft', approvalType: 'purchase_request',
    sections: [
      { title: 'Request', fields: [
        { k: 'title', label: 'Product / material', type: 'text', req: true },
        { k: 'product_id', label: 'Inventory product (if any)', type: 'product' },
        { k: 'department', label: 'Department', type: 'text' },
        { k: 'qty', label: 'Quantity', type: 'number', req: true },
        { k: 'unit', label: 'Unit', type: 'text', def: 'pcs' },
        { k: 'expected_price', label: 'Expected price / unit', type: 'money' },
        { k: 'due_date', label: 'Required by', type: 'date' },
        { k: 'party_id', label: 'Preferred supplier / manufacturer', type: 'party', cats: ['manufacturer', 'supplier'] },
        { k: 'purpose', label: 'Purpose', type: 'textarea', full: true },
        { k: 'files', label: 'Supporting documents', type: 'files', full: true },
      ] },
      { title: 'Quotations', fields: [
        { k: 'quotes', label: 'Quotes received', type: 'lines', full: true, cols: [
          { k: 'party_id', label: 'Supplier / manufacturer', type: 'party', cats: ['manufacturer', 'supplier'] }, { k: 'unit_price', label: 'Unit price', type: 'money' },
          { k: 'moq', label: 'MOQ', type: 'number' }, { k: 'tax_pct', label: 'GST %', type: 'number' }, { k: 'shipping', label: 'Shipping', type: 'money' },
          { k: 'lead_time', label: 'Lead time', type: 'text' }, { k: 'terms', label: 'Payment terms', type: 'text' }, { k: 'notes', label: 'Notes', type: 'text' },
        ] },
      ] },
    ],
    list: [{ k: 'title', label: 'Item' }, { k: 'qty', label: 'Qty', type: 'number' }, { k: 'due_date', label: 'Needed by', type: 'date' }, { k: 'amount', label: 'Estimate', type: 'money' }, { k: 'status', label: 'Status', type: 'status' }],
  },

  costing: {
    key: 'costing', perm: 'costing', label: 'Product Costing & Profit', singular: 'Cost sheet', prefix: 'PC', route: '/costing',
    sub: 'Real cost and margin per product — manufacturing to marketing — compared with actual sales',
    statuses: ['active', 'archived'], defaultStatus: 'active',
    sections: [
      { title: 'Product', fields: [
        { k: 'product_id', label: 'Product', type: 'product', req: true },
        { k: 'title', label: 'Sheet name', type: 'text', hint: 'Defaults to the product name' },
      ] },
      { title: 'Product cost per unit', fields: [
        { k: 'manufacturing', label: 'Manufacturing', type: 'money' }, { k: 'raw_material', label: 'Raw material', type: 'money' }, { k: 'container', label: 'Container', type: 'money' },
        { k: 'printing', label: 'Printing', type: 'money' }, { k: 'monocarton', label: 'Monocarton', type: 'money' }, { k: 'packaging', label: 'Packaging', type: 'money' },
        { k: 'inward_freight', label: 'Inward freight', type: 'money' }, { k: 'other_direct', label: 'Other direct costs', type: 'money' }, { k: 'non_recoverable_tax', label: 'Non-recoverable tax / charges', type: 'money' },
      ] },
      { title: 'Selling cost per unit', fields: [
        { k: 'selling_price', label: 'Selling price (incl. GST)', type: 'money' }, { k: 'gst_pct', label: 'GST %', type: 'number', def: 18 }, { k: 'discount_pct', label: 'Average discount %', type: 'percent' },
        { k: 'shipping_cost', label: 'Shipping cost', type: 'money' }, { k: 'gateway_pct', label: 'Payment gateway %', type: 'percent', def: 2 },
        { k: 'ad_cost', label: 'Advertising per unit', type: 'money' }, { k: 'influencer_cost', label: 'Influencer cost per unit', type: 'money' },
        { k: 'return_pct', label: 'Returns / refunds %', type: 'percent' }, { k: 'other_variable', label: 'Other variable costs', type: 'money' },
        { k: 'overhead', label: 'Fixed overhead allocation', type: 'money', hint: 'Shown separately from contribution margin' },
      ] },
    ],
    list: [{ k: 'title', label: 'Product' }, { k: 'status', label: 'Status', type: 'status' }],
  },

  tasks: {
    key: 'tasks', perm: 'tasks', label: 'Tasks & Projects', singular: 'Task', prefix: 'TSK', route: '/tasks',
    sub: 'Assign work, track progress and review submissions',
    statuses: ['not_started', 'in_progress', 'pending_review', 'completed', 'revision_required', 'on_hold', 'cancelled'], defaultStatus: 'not_started',
    sections: [
      { title: 'Task', fields: [
        { k: 'title', label: 'Task title', type: 'text', req: true },
        { k: 'user_id', label: 'Assigned to', type: 'user', req: true },
        { k: 'department', label: 'Department', type: 'text' },
        { k: 'priority', label: 'Priority', type: 'select', options: ['low', 'medium', 'high', 'urgent'], def: 'medium' },
        { k: 'start_date', label: 'Start date', type: 'date' },
        { k: 'due_date', label: 'Deadline', type: 'date', req: true },
        { k: 'related', label: 'Related project / record', type: 'text', placeholder: 'e.g. MO/26-27/0003 or Fest stall' },
        { k: 'description', label: 'Description', type: 'textarea', full: true },
        { k: 'files', label: 'Attachments', type: 'files', full: true },
        { k: 'feedback', label: 'Manager feedback', type: 'textarea', full: true },
      ] },
    ],
    list: [{ k: 'title', label: 'Task' }, { k: 'user_id', label: 'Assigned to', type: 'user' }, { k: 'priority', label: 'Priority' }, { k: 'due_date', label: 'Deadline', type: 'date' }, { k: 'status', label: 'Status', type: 'status' }],
  },
};

export function allFields(def: ModuleDef): FieldDef[] {
  return def.sections.flatMap((s) => s.fields.map((f) => ({ ...f, showIf: f.showIf || s.showIf })));
}

/** Computed numbers for a cost sheet. */
export function costSheet(d: any) {
  const n = (k: string) => Number(d?.[k] || 0);
  const productCost = ['manufacturing', 'raw_material', 'container', 'printing', 'monocarton', 'packaging', 'inward_freight', 'other_direct', 'non_recoverable_tax'].reduce((s, k) => s + n(k), 0);
  const price = n('selling_price');
  const afterDiscount = price * (1 - n('discount_pct') / 100);
  const netOfGst = afterDiscount / (1 + n('gst_pct') / 100);
  const variable = n('shipping_cost') + afterDiscount * (n('gateway_pct') / 100) + n('ad_cost') + n('influencer_cost') + netOfGst * (n('return_pct') / 100) + n('other_variable');
  const gross = netOfGst - productCost;
  const contribution = gross - variable;
  const net = contribution - n('overhead');
  const r = (x: number) => Math.round(x * 100) / 100;
  return {
    product_cost: r(productCost), net_price: r(netOfGst), gross_margin: r(gross), gross_pct: netOfGst ? r((gross / netOfGst) * 100) : 0,
    variable_cost: r(variable), contribution: r(contribution), contribution_pct: netOfGst ? r((contribution / netOfGst) * 100) : 0, net_profit: r(net),
  };
}
