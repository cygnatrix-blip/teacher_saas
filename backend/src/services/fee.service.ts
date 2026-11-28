import type { FeeCycle, FeeInvoice, Payment, PaymentMethod, Prisma } from '@prisma/client';
import { prisma, tenantDb, type TenantDb } from '../lib/prisma';
import { AppError, Errors } from '../lib/errors';
import { audit } from '../lib/audit';
import { invoiceStatusFor, newReceiptNo } from '../lib/money';
import { getTenantSettings } from '../lib/tenant-settings';
import { todayIST } from '../lib/time';

/** Billing period label for a cycle, or null if this month doesn't bill that cycle. */
export function periodFor(cycle: FeeCycle, month: string): string | null {
  const [y, m] = month.split('-').map(Number);
  switch (cycle) {
    case 'monthly':
      return month;
    case 'quarterly':
      return [1, 4, 7, 10].includes(m) ? `${y}-Q${Math.ceil(m / 3)}` : null;
    case 'yearly':
      return m === 4 ? `${y}-${String(y + 1).slice(2)}` : null; // Indian academic year starts April
    case 'one_time':
      return 'one-time';
  }
}

export const feeService = {
  /**
   * Create invoices for `month` (YYYY-MM, IST) for every active enrolment in active
   * paid batches. Idempotent: UNIQUE(membership_id, batch_id, period) + skipDuplicates.
   */
  async generateInvoices(tenantId: string, opts: { month?: string; batchId?: string } = {}) {
    const db = tenantDb(tenantId);
    const month = opts.month ?? todayIST().slice(0, 7);
    const settings = await getTenantSettings(tenantId);
    const dueDate = new Date(`${month}-${String(settings.feeDueDay).padStart(2, '0')}T00:00:00.000Z`);

    const enrolments = await db.batchStudent.findMany({
      where: {
        leftAt: null,
        batch: { status: 'active', ...(opts.batchId ? { id: opts.batchId } : {}) },
        membership: { status: 'active', role: 'student' },
      },
      include: { batch: true },
    });
    // Per-student fee overrides
    const plans = await db.feePlan.findMany({
      where: { status: 'active', membershipId: { in: enrolments.map((e) => e.membershipId) } },
    });
    const planOf = new Map(plans.map((p) => [`${p.membershipId}:${p.batchId}`, p]));

    const rows: Prisma.FeeInvoiceCreateManyInput[] = [];
    for (const e of enrolments) {
      const plan = planOf.get(`${e.membershipId}:${e.batchId}`);
      const cycle = plan?.cycle ?? e.batch.feeCycle;
      const amount = plan?.amount ?? e.batch.feeAmount;
      const period = periodFor(cycle, month);
      if (!period || amount <= 0) continue;
      rows.push({ tenantId, membershipId: e.membershipId, batchId: e.batchId, amount, dueDate, period, status: 'due' });
    }
    const r = rows.length ? await db.feeInvoice.createMany({ data: rows, skipDuplicates: true }) : { count: 0 };
    return { month, candidates: rows.length, created: r.count };
  },

  /**
   * Record an offline (cash/UPI) payment or a confirmed gateway payment against an invoice.
   *
   * `clamp` is for money that has ALREADY been received (gateway webhooks): instead of
   * rejecting an amount above the balance, it applies what is owed and reports the rest
   * as `excess` so staff can refund it. The check runs under the invoice row lock, so a
   * cash payment recorded at the same moment can't make received money disappear.
   */
  async recordPayment(
    db: TenantDb,
    tenantId: string,
    input: { invoiceId: string; amount: number; method: PaymentMethod; gatewayRef?: string; paidAt?: Date; clamp?: boolean },
    actor: { actorUserId: string | null; ip?: string },
  ): Promise<{ payment: Payment | null; invoice: FeeInvoice; excess: number }> {
    const settings = await getTenantSettings(tenantId);
    return db.$transaction(async (tx) => {
      // Row lock: concurrent payments on one invoice serialize here.
      await tx.$queryRaw`SELECT id FROM fee_invoices WHERE id = ${input.invoiceId} AND tenant_id = ${tenantId} FOR UPDATE`;
      const inv = await tx.feeInvoice.findUnique({ where: { id: input.invoiceId } });
      if (!inv) throw Errors.notFound('Invoice');
      const remaining = inv.status === 'waived' ? 0 : inv.amount - inv.amountPaid;
      if (input.clamp && remaining <= 0) return { payment: null, invoice: inv, excess: input.amount };
      if (inv.status === 'waived') throw new AppError(409, 'INVOICE_WAIVED', 'Invoice was waived');
      if (remaining <= 0) throw new AppError(409, 'INVOICE_ALREADY_PAID', 'Invoice is already paid');
      if (input.amount > remaining && !input.clamp) {
        throw new AppError(400, 'AMOUNT_EXCEEDS_DUE', 'Amount is more than the outstanding balance', { remaining });
      }
      const applied = Math.min(input.amount, remaining);

      const payment = await tx.payment.create({
        data: {
          invoiceId: inv.id,
          amount: applied,
          method: input.method,
          gatewayRef: input.gatewayRef,
          paidAt: input.paidAt ?? new Date(),
          receiptNo: newReceiptNo(settings.receiptPrefix),
        } as Prisma.PaymentUncheckedCreateInput,
      });
      const amountPaid = inv.amountPaid + applied;
      const updated = await tx.feeInvoice.update({
        where: { id: inv.id },
        data: { amountPaid, status: invoiceStatusFor(inv.amount, amountPaid, inv.status) },
      });
      await audit(
        { tenantId, ...actor, action: 'payment.record', entity: 'payment', entityId: payment.id, before: inv, after: { payment, invoice: updated } },
        tx as unknown as typeof prisma,
      );
      return { payment, invoice: updated, excess: input.amount - applied };
    });
  },
};
