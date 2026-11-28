import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { Prisma } from '@prisma/client';
import { z } from 'zod';
import { AppError, Errors } from '../../lib/errors';
import { parse } from '../../lib/validate';
import { audit, actor } from '../../lib/audit';
import { idempotent } from '../../lib/idempotency';
import { idParam, monthOnly, pageQuery, paginated, skipTake } from '../../lib/pagination';
import { feeService } from '../../services/fee.service';
import { sendFeeReminders } from '../../services/notification.service';
import { allow, ctx } from './common';
import { reviewUpiClaim } from '../../services/upi-claim.service';

const listQuery = pageQuery.extend({
  status: z.enum(['due', 'partial', 'paid', 'waived', 'open']).optional(), // open = due|partial
  batchId: z.string().uuid().optional(),
  membershipId: z.string().uuid().optional(),
  period: z.string().max(20).optional(),
  search: z.string().trim().max(100).optional(),
});
const generateBody = z.object({ month: monthOnly.optional(), batchId: z.string().uuid().optional() });
const paymentBody = z.object({
  invoiceId: z.string().uuid(),
  amount: z.number().int().positive().max(100_000_000), // paise
  method: z.enum(['cash', 'upi']), // razorpay payments come only from the webhook
  paidAt: z.coerce.date().optional(),
  reference: z.string().trim().max(120).optional(), // UPI txn id
});
const remindBody = z.object({ invoiceIds: z.array(z.string().uuid()).min(1).max(500).optional() });
const waiveBody = z.object({ status: z.literal('waived') });

const fees = {
  async list(req: FastifyRequest) {
    const { db } = ctx(req);
    const q = parse(listQuery, req.query);
    const where: Prisma.FeeInvoiceWhereInput = {
      ...(q.status === 'open' ? { status: { in: ['due', 'partial'] } } : q.status ? { status: q.status } : {}),
      ...(q.batchId ? { batchId: q.batchId } : {}),
      ...(q.membershipId ? { membershipId: q.membershipId } : {}),
      ...(q.period ? { period: q.period } : {}),
      ...(q.search
        ? {
            membership: {
              OR: [
                { displayName: { contains: q.search } },
                { rollNo: { contains: q.search } },
                { user: { name: { contains: q.search } } },
                { user: { phone: { contains: q.search.replace(/\s/g, '') } } },
              ],
            },
          }
        : {}),
    };
    const [items, total, sums] = await Promise.all([
      db.feeInvoice.findMany({
        where,
        ...skipTake(q),
        orderBy: [{ dueDate: 'asc' }, { createdAt: 'asc' }],
        include: {
          batch: { select: { id: true, name: true } },
          membership: { select: { id: true, rollNo: true, displayName: true, user: { select: { name: true, phone: true } } } },
        },
      }),
      db.feeInvoice.count({ where }),
      db.feeInvoice.aggregate({ where, _sum: { amount: true, amountPaid: true } }),
    ]);
    const billed = sums._sum.amount ?? 0, collected = sums._sum.amountPaid ?? 0;
    return { ...paginated(items, total, q), totals: { billedPaise: billed, collectedPaise: collected, outstandingPaise: billed - collected } };
  },

  async generate(req: FastifyRequest) {
    const { tenant } = ctx(req);
    const body = parse(generateBody, req.body);
    const r = await feeService.generateInvoices(tenant.id, body);
    await audit({ ...actor(req), action: 'invoice.generate', entity: 'tenant', entityId: tenant.id, after: r });
    return r;
  },

  recordPayment: idempotent(async (req) => {
    const { db, tenant } = ctx(req);
    const b = parse(paymentBody, req.body);
    const r = await feeService.recordPayment(
      db,
      tenant.id,
      { invoiceId: b.invoiceId, amount: b.amount, method: b.method, gatewayRef: b.reference ? `${b.method}:${b.reference}` : undefined, paidAt: b.paidAt },
      { actorUserId: req.user!.id, ip: req.ip },
    );
    return { status: 201, body: r };
  }),

  async remind(req: FastifyRequest) {
    const { tenant } = ctx(req);
    const { invoiceIds } = parse(remindBody, req.body);
    return sendFeeReminders(tenant.id, { kind: 'fee_reminder_manual', invoiceIds });
  },

  async waive(req: FastifyRequest) {
    const { db } = ctx(req);
    const { id } = parse(idParam, req.params);
    parse(waiveBody, req.body);
    const inv = await db.feeInvoice.findUnique({ where: { id } });
    if (!inv) throw Errors.notFound('Invoice');
    if (inv.amountPaid > 0) throw new AppError(409, 'INVOICE_HAS_PAYMENTS', 'Cannot waive an invoice that has payments');
    const u = await db.feeInvoice.update({ where: { id }, data: { status: 'waived' } });
    await audit({ ...actor(req), action: 'invoice.waive', entity: 'fee_invoice', entityId: id, before: inv, after: u });
    return { invoice: u };
  },
};

const claimsQuery = pageQuery.extend({ status: z.enum(['pending', 'confirmed', 'rejected']).default('pending') });
const rejectBody = z.object({ reason: z.string().trim().min(3).max(300) });

const upi = {
  async list(req: FastifyRequest) {
    const { db } = ctx(req);
    const q = parse(claimsQuery, req.query);
    const where = { status: q.status };
    const [items, total] = await Promise.all([
      db.upiPaymentClaim.findMany({
        where,
        ...skipTake(q),
        orderBy: { createdAt: q.status === 'pending' ? 'asc' : 'desc' },
        include: {
          invoice: { select: { id: true, period: true, amount: true, amountPaid: true, batch: { select: { name: true } } } },
          membership: { select: { id: true, rollNo: true, displayName: true, user: { select: { name: true } } } },
        },
      }),
      db.upiPaymentClaim.count({ where }),
    ]);
    return paginated(items, total, q);
  },
  async confirm(req: FastifyRequest) {
    const { db, tenant, userId } = ctx(req);
    const { id } = parse(idParam, req.params);
    return { claim: await reviewUpiClaim(db, tenant.id, id, { confirm: true }, { userId, ip: req.ip }) };
  },
  async reject(req: FastifyRequest) {
    const { db, tenant, userId } = ctx(req);
    const { id } = parse(idParam, req.params);
    const { reason } = parse(rejectBody, req.body);
    return { claim: await reviewUpiClaim(db, tenant.id, id, { confirm: false, reason }, { userId, ip: req.ip }) };
  },
};

export async function feeRoutes(app: FastifyInstance) {
  const money = allow('fees.manage');
  app.get('/upi-claims', money, upi.list);
  app.post('/upi-claims/:id/confirm', money, upi.confirm);
  app.post('/upi-claims/:id/reject', money, upi.reject);
  app.get('/fees', money, fees.list);
  app.post('/fees/generate', money, fees.generate);
  app.post('/fees/remind', money, fees.remind);
  app.patch('/fees/:id', money, fees.waive);
  app.post('/payments', money, fees.recordPayment);
}
