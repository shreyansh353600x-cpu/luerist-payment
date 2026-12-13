import { q, one, Q, tx, bad, forbidden, notFound } from './db';
import { Ctx, audit, can } from './auth';
import { nextCode, r2 } from './util';
import { notify, usersForApproval } from './notify';

export type ApprovalHandler = {
  onApprove: (c: Q, ctx: Ctx, a: any, extra: any) => Promise<void>;
  onReject?: (c: Q, ctx: Ctx, a: any, status: 'rejected' | 'returned' | 'cancelled') => Promise<void>;
};

const handlers: Record<string, ApprovalHandler> = {};
export function registerApproval(type: string, h: ApprovalHandler) {
  handlers[type] = h;
}

export async function rule(type: string, c?: Q) {
  return one<any>(`select * from approval_rules where type = $1`, [type], c);
}

export async function isRequired(type: string, amount: number | null, c?: Q) {
  const r = await rule(type, c);
  if (!r || !r.active) return false;
  if (Number(r.threshold) <= 0) return true;
  return r2(amount || 0) >= Number(r.threshold);
}

export function canApprove(ctx: Ctx, a: any) {
  if (ctx.user.is_super_admin) return true;
  if (a.requested_by === ctx.user.id) return false; // no self-approval except founder
  const byRole = ctx.roles.some((r) => r.key === a.approver_role);
  const byPerm = a.module ? can(ctx, a.module, 'approve') : false;
  return can(ctx, 'approvals', 'approve') && (byRole || byPerm);
}

export async function requestApproval(
  c: Q,
  ctx: Ctx,
  p: { type: string; module: string; record_type: string; record_id: number; title: string; description?: string; amount?: number | null; payload?: any; documents?: number[] },
) {
  const r = await rule(p.type, c);
  const code = await nextCode('APR', c, { pad: 5 });
  const a = await one<any>(
    `insert into approvals(code, type, module, record_type, record_id, title, description, amount, requested_by, department, approver_role, payload, documents, history)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) returning *`,
    [
      code, p.type, p.module, p.record_type, p.record_id, p.title, p.description || null, p.amount ?? null,
      ctx.user.id, ctx.user.department, r?.approver_role || 'super_admin', JSON.stringify(p.payload || {}), p.documents || [],
      JSON.stringify([{ at: new Date().toISOString(), by: ctx.user.full_name, action: 'submitted' }]),
    ],
    c,
  );
  const ids = await usersForApproval(a.approver_role, p.module, c);
  await notify(c, ids.filter((x) => x !== ctx.user.id), {
    category: 'approval', title: `Approval needed: ${p.title}`, body: p.amount ? `Amount ₹${Number(p.amount).toLocaleString('en-IN')}` : p.description || '',
    module: 'approvals', record_id: String(a.id), link: `/approvals?open=${a.id}`, priority: (p.amount || 0) >= 50000 ? 'high' : 'medium',
    action_required: true, dedupe_key: `approval:${a.id}`,
  });
  await audit(ctx, 'approval_requested', p.module, p.record_type, p.record_id, null, { approval: code, amount: p.amount }, null, c);
  return a;
}

/**
 * Sends a record for approval when policy requires it, otherwise applies it straight away.
 * `approveNow` lets an eligible approver (e.g. the founder) create and approve in one step.
 */
export async function submitForApproval(
  c: Q,
  ctx: Ctx,
  p: { type: string; module: string; record_type: string; record_id: number; title: string; description?: string; amount?: number | null; payload?: any; documents?: number[] },
  approveNow = false,
): Promise<{ status: 'approved' | 'pending'; approval_id?: number }> {
  const required = await isRequired(p.type, p.amount ?? null, c);
  if (!required) {
    await handlers[p.type].onApprove(c, ctx, { ...p, id: null, auto: true }, {});
    await audit(ctx, 'auto_approved', p.module, p.record_type, p.record_id, null, { amount: p.amount }, 'Below approval threshold', c);
    return { status: 'approved' };
  }
  const a = await requestApproval(c, ctx, p);
  if (approveNow && ctx.user.is_super_admin) {
    await decideIn(c, ctx, a.id, 'approve', 'Created and approved by Super Admin', {});
    return { status: 'approved', approval_id: a.id };
  }
  return { status: 'pending', approval_id: a.id };
}

async function decideIn(c: Q, ctx: Ctx, id: number, decision: string, note: string, extra: any) {
  const a = await one<any>(`select * from approvals where id = $1 for update`, [id], c);
  if (!a) throw notFound('Approval request');
  if (a.status !== 'pending') throw bad(`This request is already ${a.status}`);
  const status = ({ approve: 'approved', reject: 'rejected', return: 'returned', cancel: 'cancelled' } as any)[decision];
  if (!status) throw bad('Unknown decision');
  if (decision === 'cancel') {
    if (a.requested_by !== ctx.user.id && !ctx.user.is_super_admin) throw forbidden('Only the requester can cancel this request');
  } else if (!canApprove(ctx, a)) {
    throw forbidden(a.requested_by === ctx.user.id ? 'You cannot approve your own request' : 'You are not an approver for this request');
  }
  if ((decision === 'reject' || decision === 'return') && (!note || note.trim().length < 3)) throw bad('Please give a reason');
  const history = [...(a.history || []), { at: new Date().toISOString(), by: ctx.user.full_name, action: status, note }];
  await c.query(
    `update approvals set status = $2, approver_id = $3, decided_at = now(), decision_note = $4, history = $5 where id = $1`,
    [id, status, ctx.user.id, note || null, JSON.stringify(history)],
  );
  const h = handlers[a.type];
  if (status === 'approved') await h.onApprove(c, ctx, a, extra || {});
  else if (h.onReject) await h.onReject(c, ctx, a, status);
  await audit(ctx, `approval_${status}`, a.module, a.record_type, a.record_id, { status: 'pending' }, { status, approval: a.code }, note, c);
  await c.query(`update notifications set acknowledged_at = now(), read_at = coalesce(read_at, now()) where dedupe_key = $1`, [`approval:${id}`]);
  if (a.requested_by && a.requested_by !== ctx.user.id) {
    await notify(c, [a.requested_by], {
      category: 'approval', title: `${a.title}: ${status}`, body: note || '', module: a.module, record_id: String(a.record_id),
      link: `/approvals?open=${a.id}`, priority: status === 'approved' ? 'low' : 'medium', dedupe_key: `approval-result:${id}`,
    });
  }
  return { ...a, status };
}

export async function decide(ctx: Ctx, id: number, decision: string, note: string, extra: any) {
  return tx((c) => decideIn(c, ctx, id, decision, note, extra));
}

export async function pendingFor(recordType: string, recordId: number, c?: Q) {
  return one<any>(`select * from approvals where record_type = $1 and record_id = $2 and status = 'pending' order by id desc limit 1`, [recordType, recordId], c);
}

export async function listApprovals(ctx: Ctx, status: string) {
  const rows = await q<any>(
    `select a.*, u.full_name as requested_by_name, d.full_name as approver_name
     from approvals a left join users u on u.id = a.requested_by left join users d on d.id = a.approver_id
     where ($1 = 'all' or a.status = $1) order by a.created_at desc limit 300`,
    [status || 'pending'],
  );
  return rows
    .filter((a) => ctx.user.is_super_admin || a.requested_by === ctx.user.id || can(ctx, a.module, 'view') || can(ctx, 'approvals', 'approve'))
    .map((a) => ({ ...a, can_decide: a.status === 'pending' && canApprove(ctx, a), can_cancel: a.status === 'pending' && (a.requested_by === ctx.user.id || ctx.user.is_super_admin) }));
}
