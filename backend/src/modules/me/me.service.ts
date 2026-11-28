import type { Membership, Prisma } from '@prisma/client';
import { prisma, type TenantDb } from '../../lib/prisma';
import { AppError, Errors } from '../../lib/errors';
import { todayIST } from '../../lib/time';
import { planLimits } from '../../lib/tenant-settings';
import type { ResolvedTenant } from '../../plugins/tenant';
import { createGatewayOrder, onlineEnabled, paymentSettings, webhookUrl } from '../../services/payment-gateway.service';
import { tenantBaseUrl } from '../../lib/tenant-url';

/** Range [first day, first day of next month) for "YYYY-MM". */
export function monthRange(month: string) {
  const [y, m] = month.split('-').map(Number);
  return { gte: new Date(Date.UTC(y, m - 1, 1)), lt: new Date(Date.UTC(y, m, 1)) };
}

/**
 * Whose data is being viewed: a student sees themself; a parent sees one of their
 * children who is a student of THIS tenant (picked by ?studentId=<user id>).
 */
export async function resolveStudent(db: TenantDb, me: Membership, studentUserId?: string): Promise<Membership> {
  if (me.role === 'student') return me;
  if (me.role !== 'parent') throw Errors.forbidden('Students and parents only');

  const links = await prisma.guardianship.findMany({ where: { parentUserId: me.userId }, select: { studentUserId: true } });
  const childIds = links.map((l) => l.studentUserId);
  if (studentUserId && !childIds.includes(studentUserId)) throw Errors.forbidden('Not your child');

  const child = await db.membership.findFirst({
    where: { userId: studentUserId ?? { in: childIds }, role: 'student', status: 'active' },
    orderBy: { createdAt: 'asc' },
  });
  if (!child) throw new AppError(404, 'NO_LINKED_STUDENT', 'No linked student in this institute');
  return child;
}

async function enrolledBatchIds(db: TenantDb, membershipId: string) {
  const rows = await db.batchStudent.findMany({ where: { membershipId, leftAt: null }, select: { batchId: true } });
  return rows.map((r) => r.batchId);
}

const visibleTo = (batchIds: string[]) => ({ OR: [{ batchId: null }, { batchId: { in: batchIds } }] });

function summarize(rows: { status: string }[]) {
  const s = { present: 0, absent: 0, late: 0, leave: 0, total: rows.length, percentage: 0 };
  for (const r of rows) s[r.status as 'present']++;
  const counted = s.total - s.leave;
  s.percentage = counted ? Math.round(((s.present + s.late) / counted) * 100) : 0;
  return s;
}

export const meService = {
  async dashboard(db: TenantDb, student: Membership) {
    const batchIds = await enrolledBatchIds(db, student.id);
    const month = todayIST().slice(0, 7);
    const [batches, attendance, openInvoices, notices, marks] = await Promise.all([
      db.batch.findMany({ where: { id: { in: batchIds } }, select: { id: true, name: true, subject: true, scheduleJson: true, color: true } }),
      db.attendance.findMany({ where: { membershipId: student.id, date: monthRange(month) }, select: { status: true } }),
      db.feeInvoice.findMany({ where: { membershipId: student.id, status: { in: ['due', 'partial'] } }, orderBy: { dueDate: 'asc' } }),
      db.notice.findMany({ where: { status: 'active', ...visibleTo(batchIds) }, orderBy: { createdAt: 'desc' }, take: 5 }),
      db.testMark.findMany({
        where: { membershipId: student.id },
        include: { test: { select: { title: true, maxMarks: true, date: true } } },
        orderBy: { test: { date: 'desc' } },
        take: 5,
      }),
    ]);
    return {
      student: { membershipId: student.id, displayName: student.displayName, rollNo: student.rollNo },
      batches,
      attendance: { month, ...summarize(attendance) },
      fees: {
        outstandingPaise: openInvoices.reduce((s, i) => s + i.amount - i.amountPaid, 0),
        nextDue: openInvoices[0] ?? null,
      },
      notices,
      recentMarks: marks,
    };
  },

  async attendance(db: TenantDb, student: Membership, month: string) {
    const records = await db.attendance.findMany({
      where: { membershipId: student.id, date: monthRange(month) },
      orderBy: { date: 'asc' },
      select: { date: true, status: true, batch: { select: { id: true, name: true } } },
    });
    return { month, summary: summarize(records), records };
  },

  async fees(db: TenantDb, student: Membership, tenant: ResolvedTenant) {
    const [invoices, settings, limits] = await Promise.all([
      db.feeInvoice.findMany({
        where: { membershipId: student.id },
        orderBy: { dueDate: 'desc' },
        include: {
          batch: { select: { name: true } },
          payments: { select: { id: true, amount: true, method: true, paidAt: true, receiptNo: true } },
          upiClaims: { orderBy: { createdAt: 'desc' }, select: { id: true, amount: true, utr: true, status: true, rejectReason: true, createdAt: true } },
        },
        take: 100,
      }),
      paymentSettings(tenant.id),
      planLimits(tenant.plan),
    ]);
    const outstandingPaise = invoices
      .filter((i) => i.status === 'due' || i.status === 'partial')
      .reduce((s, i) => s + i.amount - i.amountPaid, 0);
    return {
      outstandingPaise,
      invoices,
      // How this institute accepts money (all of it goes straight to the institute).
      paymentOptions: {
        online: limits.onlinePayments && onlineEnabled(settings) ? { provider: settings!.provider } : null,
        upi: settings?.upiEnabled && settings.upiId ? { id: settings.upiId, name: settings.upiName ?? tenant.name, note: settings.upiNote } : null,
      },
    };
  },

  async tests(db: TenantDb, student: Membership) {
    const batchIds = await enrolledBatchIds(db, student.id);
    const tests = await db.test.findMany({
      where: { batchId: { in: batchIds }, status: 'active' },
      orderBy: { date: 'desc' },
      include: { batch: { select: { name: true } }, marks: { where: { membershipId: student.id }, select: { marks: true, remark: true } } },
      take: 100,
    });
    // Class average is aggregate-only: no other student's marks are exposed.
    const avgs = await db.testMark.groupBy({ by: ['testId'], where: { testId: { in: tests.map((t) => t.id) } }, _avg: { marks: true } });
    const avgOf = new Map(avgs.map((a) => [a.testId, a._avg.marks]));
    return tests.map(({ marks, ...t }) => ({ ...t, myMarks: marks[0]?.marks ?? null, remark: marks[0]?.remark ?? null, classAverage: avgOf.get(t.id) ?? null }));
  },

  async materials(db: TenantDb, student: Membership) {
    const batchIds = await enrolledBatchIds(db, student.id);
    return db.material.findMany({
      where: { status: 'active', ...visibleTo(batchIds) },
      orderBy: { createdAt: 'desc' },
      // Uploaded files are opened via POST /files/:id/link (permission-checked, signed).
      include: { batch: { select: { name: true } }, file: { select: { id: true, originalName: true, mimeType: true, sizeBytes: true } } },
      take: 200,
    });
  },

  async notices(db: TenantDb, student: Membership) {
    const batchIds = await enrolledBatchIds(db, student.id);
    return db.notice.findMany({
      where: { status: 'active', ...visibleTo(batchIds) },
      orderBy: { createdAt: 'desc' },
      include: { batch: { select: { name: true } } },
      take: 100,
    });
  },

  async updateProfile(
    db: TenantDb | null,
    userId: string,
    membership: Membership | null,
    input: { name?: string; email?: string | null; avatarUrl?: string | null; displayName?: string },
  ) {
    const { displayName, ...userData } = input;
    if (userData.email) {
      const taken = await prisma.user.findFirst({ where: { email: userData.email, id: { not: userId } } });
      if (taken) throw Errors.conflict('Email already in use');
    }
    const user = await prisma.user.update({
      where: { id: userId },
      data: userData,
      select: { id: true, phone: true, email: true, name: true, avatarUrl: true },
    });
    const m = db && membership && displayName ? await db.membership.update({ where: { id: membership.id }, data: { displayName } }) : membership;
    return { user, membership: m };
  },

  /** Parent's children, with their membership in THIS tenant only (if any). */
  async children(db: TenantDb | null, parentUserId: string) {
    const links = await prisma.guardianship.findMany({
      where: { parentUserId },
      include: { student: { select: { id: true, name: true, avatarUrl: true } } },
    });
    const here = db
      ? await db.membership.findMany({ where: { userId: { in: links.map((l) => l.studentUserId) } }, select: { id: true, userId: true, status: true, rollNo: true, displayName: true } })
      : [];
    return links.map((l) => ({ ...l.student, membership: here.find((m) => m.userId === l.studentUserId) ?? null }));
  },

  /** Create a Razorpay order for the outstanding balance of an invoice. */
  async createPaymentOrder(tenant: ResolvedTenant, db: TenantDb, student: Membership, invoiceId: string, payerUserId: string) {
    if (!(await planLimits(tenant.plan)).onlinePayments) {
      throw new AppError(409, 'ONLINE_PAYMENTS_DISABLED', 'This institute does not accept online payments yet');
    }
    const inv = await db.feeInvoice.findFirst({ where: { id: invoiceId, membershipId: student.id } });
    if (!inv) throw Errors.notFound('Invoice');
    if (inv.status !== 'due' && inv.status !== 'partial') {
      throw new AppError(409, 'INVOICE_NOT_PAYABLE', `Invoice is ${inv.status}`);
    }
    const settings = await paymentSettings(tenant.id);
    if (!onlineEnabled(settings)) throw new AppError(409, 'ONLINE_PAYMENTS_DISABLED', 'This institute does not take online payments yet. Pay by UPI or at the institute.');
    const amount = inv.amount - inv.amountPaid;
    const payer = await prisma.user.findUniqueOrThrow({ where: { id: payerUserId }, select: { id: true, name: true, email: true, phone: true } });
    const instituteContact = await prisma.tenant.findUnique({ where: { id: tenant.id }, select: { contactPhone: true } });
    const base = await tenantBaseUrl(tenant.id);
    const checkout = await createGatewayOrder(settings!, {
      amount,
      invoiceId: inv.id,
      customer: { id: payer.id, name: payer.name, email: payer.email, phone: payer.phone ?? student.contactPhone ?? instituteContact?.contactPhone ?? null },
      returnUrl: `${base}/app/fees?paid={order_id}`,
      notifyUrl: webhookUrl('cashfree', tenant.id),
    });
    await db.paymentOrder.create({
      data: { invoiceId: inv.id, createdByUserId: payerUserId, amount, gatewayOrderId: checkout.orderId, provider: checkout.provider } as Prisma.PaymentOrderUncheckedCreateInput,
    });
    return { ...checkout, currency: 'INR', invoiceId: inv.id, institute: tenant.name };
  },
};

