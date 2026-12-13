import { q, one, Q } from './db';
import { getSetting } from './setup';
import { today, addDays } from './util';

export type Note = {
  category: string; title: string; body?: string; module?: string; record_id?: string; link?: string;
  priority?: 'high' | 'medium' | 'low'; action_required?: boolean; dedupe_key?: string;
};

export async function notify(c: Q, userIds: number[], n: Note) {
  const ids = Array.from(new Set(userIds.filter(Boolean)));
  for (const uid of ids) {
    await q(
      `insert into notifications(user_id, category, title, body, module, record_id, link, priority, action_required, dedupe_key)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) on conflict do nothing`,
      [uid, n.category, n.title, n.body || null, n.module || null, n.record_id || null, n.link || null, n.priority || 'medium', !!n.action_required, n.dedupe_key || null],
      c,
    );
  }
}

export async function superAdmins(c?: Q) {
  return (await q<{ id: number }>(`select id from users where is_super_admin and status = 'active'`, [], c)).map((r) => r.id);
}

export async function usersWithPerm(module: string, action: string, c?: Q) {
  const rows = await q<{ id: number }>(
    `select distinct u.id from users u
     left join user_roles ur on ur.user_id = u.id
     left join role_permissions rp on rp.role_id = ur.role_id and rp.module = $1 and rp.action = $2
     where u.status = 'active' and (u.is_super_admin or rp.role_id is not null)`,
    [module, action],
    c,
  );
  return rows.map((r) => r.id);
}

export async function usersForApproval(roleKey: string, module: string, c?: Q) {
  const rows = await q<{ id: number }>(
    `select distinct u.id from users u
     left join user_roles ur on ur.user_id = u.id
     left join roles r on r.id = ur.role_id
     where u.status = 'active' and (u.is_super_admin or r.key = $1)`,
    [roleKey],
    c,
  );
  return rows.map((r) => r.id);
}

export async function partyUsers(partyId: number, c?: Q) {
  return (await q<{ id: number }>(`select id from users where party_id = $1 and status = 'active'`, [partyId], c)).map((r) => r.id);
}

const g = globalThis as any;

/** Scans the books for due dates and stock problems and raises (de-duplicated) alerts. */
export async function refreshAlerts(force = false) {
  if (!force && g.__luAlertsAt && Date.now() - g.__luAlertsAt < 10 * 60 * 1000) return;
  g.__luAlertsAt = Date.now();
  const cfg = await getSetting<any>('notifications');
  const t = today();
  const finance = await usersWithPerm('funding', 'view');
  const ops = await usersWithPerm('inventory', 'view');
  const pay = await usersWithPerm('payments', 'view');

  // Loan EMIs due within N days or overdue
  const emiDays = Number(cfg?.emi_days_before ?? 4);
  const emis = await q<any>(
    `select s.*, f.code, f.title, p.name as lender from loan_schedule s join funding_sources f on f.id = s.funding_id
     left join parties p on p.id = f.party_id
     where f.status = 'active' and s.status in ('due','partial') and s.due_date <= $1`,
    [addDays(t, emiDays)],
  );
  for (const e of emis) {
    const overdue = e.due_date < t;
    const remaining = Number(e.emi) - Number(e.paid_amount);
    await notify(null as any, finance, {
      category: 'loan_emi',
      title: overdue ? `Overdue EMI: ${e.code} (${e.lender || e.title || 'loan'})` : `EMI due ${e.due_date}: ${e.code}`,
      body: `Installment #${e.installment_no} · pending ₹${remaining.toLocaleString('en-IN')}`,
      module: 'funding', record_id: String(e.funding_id), link: `/funding/${e.funding_id}`,
      priority: overdue ? 'high' : 'medium', action_required: true,
      dedupe_key: `emi:${e.id}:${overdue ? 'overdue' : 'due'}`,
    });
  }

  // Borrowed money / returnable savings due
  const dues = await q<any>(
    `select f.*, p.name as party_name from funding_sources f left join parties p on p.id = f.party_id
     where f.status = 'active' and f.kind in ('borrowing','savings') and f.return_required and f.expected_return_date is not null
       and f.expected_return_date <= $1`,
    [addDays(t, 7)],
  );
  for (const f of dues) {
    await notify(null as any, finance, {
      category: 'repayment', title: `Repayment ${f.expected_return_date < t ? 'overdue' : 'due ' + f.expected_return_date}: ${f.code}`,
      body: `${f.party_name || ''} · ₹${Number(f.amount).toLocaleString('en-IN')}`, module: 'funding', record_id: String(f.id),
      link: `/funding/${f.id}`, priority: f.expected_return_date < t ? 'high' : 'medium', action_required: true,
      dedupe_key: `repay:${f.id}:${f.expected_return_date < t ? 'overdue' : 'due'}`,
    });
  }

  // Purchase order payments due
  const payDays = Number(cfg?.payment_due_days_before ?? 3);
  const pos = await q<any>(
    `select po.id, po.code, po.total, po.payment_due_date, p.name,
       coalesce((select sum(amount) from payments x where x.against_type='purchase_order' and x.against_id=po.id and x.status='completed'),0) as paid
     from purchase_orders po join parties p on p.id = po.party_id
     where po.deleted_at is null and po.payment_due_date is not null and po.payment_due_date <= $1 and po.status not in ('draft','cancelled','rejected','completed')`,
    [addDays(t, payDays)],
  );
  for (const p of pos) {
    const pending = Number(p.total) - Number(p.paid);
    if (pending <= 0.5) continue;
    await notify(null as any, pay, {
      category: 'payment_due', title: `Payment ${p.payment_due_date < t ? 'overdue' : 'due ' + p.payment_due_date}: ${p.code}`,
      body: `${p.name} · pending ₹${pending.toLocaleString('en-IN')}`, module: 'purchase_orders', record_id: String(p.id),
      link: `/purchase-orders/${p.id}`, priority: p.payment_due_date < t ? 'high' : 'medium', action_required: true,
      dedupe_key: `podue:${p.id}:${p.payment_due_date}:${p.payment_due_date < t ? 'o' : 'd'}`,
    });
  }

  // Orders running late
  const late = await q<any>(
    `select po.id, po.code, po.expected_delivery, p.name from purchase_orders po join parties p on p.id = po.party_id
     where po.deleted_at is null and po.expected_delivery < $1 and po.status in ('approved','sent','accepted','manufacturing_started','in_production','production_completed','ready_for_dispatch','dispatched','partially_dispatched')`,
    [t],
  );
  for (const p of late) {
    await notify(null as any, ops, {
      category: 'delay', title: `Delayed order ${p.code}`, body: `${p.name} · expected ${p.expected_delivery}`,
      module: 'purchase_orders', record_id: String(p.id), link: `/purchase-orders/${p.id}`, priority: 'medium',
      dedupe_key: `late:${p.id}:${p.expected_delivery}`,
    });
  }

  // Low stock & near expiry
  if (cfg?.low_stock !== false) {
    const low = await q<any>(
      `select p.id, p.sku, p.name, p.shade, p.reorder_level, coalesce(sum(b.qty),0) as qty
       from products p left join stock_balances b on b.product_id = p.id
         and b.location_id in (select id from locations where type in ('warehouse','stall','event'))
       where p.status = 'active' and p.reorder_level > 0 group by p.id having coalesce(sum(b.qty),0) <= p.reorder_level`,
    );
    for (const p of low) {
      await notify(null as any, ops, {
        category: 'low_stock', title: `Low stock: ${p.name}${p.shade ? ' – ' + p.shade : ''}`, body: `${p.sku} · ${p.qty} left (reorder at ${p.reorder_level})`,
        module: 'inventory', record_id: String(p.id), link: `/inventory?product=${p.id}`, priority: Number(p.qty) <= 0 ? 'high' : 'medium',
        dedupe_key: `low:${p.id}:${t.slice(0, 7)}:${Number(p.qty) <= 0 ? 'out' : 'low'}`,
      });
    }
  }
  const expDays = Number(cfg?.near_expiry_days ?? 90);
  const exp = await q<any>(
    `select b.id, b.batch_no, b.expiry_date, p.name, p.sku, sum(s.qty) as qty from batches b join products p on p.id = b.product_id
     join stock_balances s on s.batch_id = b.id where b.expiry_date is not null and b.expiry_date <= $1
     group by b.id, p.name, p.sku having sum(s.qty) > 0`,
    [addDays(t, expDays)],
  );
  for (const b of exp) {
    const expired = b.expiry_date < t;
    await notify(null as any, ops, {
      category: 'expiry', title: `${expired ? 'Expired' : 'Near expiry'}: ${b.name} (batch ${b.batch_no})`, body: `${b.qty} units · expiry ${b.expiry_date}`,
      module: 'inventory', record_id: String(b.id), link: `/inventory?tab=batches`, priority: expired ? 'high' : 'medium',
      dedupe_key: `exp:${b.id}:${expired ? 'x' : 'n'}`,
    });
  }

  // Renewals, compliance, expiring documents, deadlines and upcoming events (record modules)
  const recs = await q<any>(
    `select r.id, r.module, r.code, r.title, r.status, r.due_date, r.start_date, r.user_id, r.amount, r.data->>'reminder_days' as rd, p.name as party_name
     from records r left join parties p on p.id = r.party_id
     where r.deleted_at is null and (
       (r.module in ('technology','compliance','documents') and r.due_date is not null and r.status not in ('cancelled','not_applicable','superseded','renewed') and r.due_date <= $1::date + 30)
       or (r.module = 'tasks' and r.due_date is not null and r.due_date < $1 and r.status not in ('completed','cancelled'))
       or (r.module = 'influencers' and r.due_date is not null and r.due_date <= $1::date + 2 and r.status not in ('completed','cancelled','content_published'))
       or (r.module = 'events' and r.start_date between $1 and $1::date + 3 and r.status not in ('cancelled','completed'))
     )`,
    [t],
  );
  const audience: Record<string, number[]> = {};
  const who = async (perm: string) => (audience[perm] ??= await usersWithPerm(perm, 'view'));
  for (const r of recs) {
    const days = r.due_date ? Math.round((Date.parse(r.due_date) - Date.parse(t)) / 864e5) : null;
    if (['technology', 'compliance', 'documents'].includes(r.module)) {
      const before = Number(r.rd || (r.module === 'compliance' ? 15 : r.module === 'documents' ? 30 : cfg?.renewal_days_before ?? 7));
      if (days! > before) continue;
      const label = r.module === 'technology' ? 'Renewal' : r.module === 'compliance' ? 'Compliance due' : 'Document expiry';
      await notify(null as any, [...(await who(r.module)), ...(r.user_id ? [r.user_id] : [])], {
        category: 'renewal', title: `${label}${days! < 0 ? ' overdue' : days === 0 ? ' today' : ` in ${days} day(s)`}: ${r.title}`,
        body: `${r.code}${r.amount ? ' · ₹' + Number(r.amount).toLocaleString('en-IN') : ''} · ${r.due_date}`, module: r.module, record_id: String(r.id), link: `/${r.module}?open=${r.id}`,
        priority: days! <= 0 ? 'high' : 'medium', action_required: true, dedupe_key: `ren:${r.id}:${r.due_date}:${days! < 0 ? 'o' : days! <= 1 ? '1' : 'w'}`,
      });
    } else if (r.module === 'tasks') {
      await notify(null as any, r.user_id ? [r.user_id] : [], {
        category: 'task', title: `Overdue task: ${r.title}`, body: `Deadline was ${r.due_date}`, module: 'tasks', record_id: String(r.id), link: '/my?tab=tasks', priority: 'high', dedupe_key: `task-late:${r.id}:${r.due_date}`,
      });
    } else if (r.module === 'influencers') {
      await notify(null as any, await who('influencers'), {
        category: 'influencer', title: `Posting deadline ${days! < 0 ? 'missed' : days === 0 ? 'today' : 'in ' + days + ' day(s)'}: ${r.title}`, body: `${r.party_name || ''} · ${r.due_date}`,
        module: 'influencers', record_id: String(r.id), link: `/influencers?open=${r.id}`, priority: days! < 0 ? 'high' : 'medium', dedupe_key: `inf:${r.id}:${r.due_date}:${days! < 0 ? 'o' : 'd'}`,
      });
    } else if (r.module === 'events') {
      await notify(null as any, await who('events'), {
        category: 'event', title: `Event coming up: ${r.title}`, body: `Starts ${r.start_date} — check stock, transport and helpers`, module: 'events', record_id: String(r.id), link: `/events?open=${r.id}`,
        priority: 'medium', dedupe_key: `evt:${r.id}:${r.start_date}`,
      });
    }
  }
}
