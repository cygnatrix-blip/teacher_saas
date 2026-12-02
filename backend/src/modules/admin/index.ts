import { siteRoutes } from './site';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { toDbDate } from '../../lib/pagination';
import { todayIST } from '../../lib/time';
import { can, loadAccess, presentAccess } from '../../lib/permissions';
import { monthRange } from '../me/me.service';
import { ctx, staffGuard } from './common';
import { studentRoutes } from './students';
import { batchRoutes } from './batches';
import { attendanceRoutes } from './attendance';
import { feeRoutes } from './fees';
import { testRoutes } from './tests';
import { contentRoutes } from './content';
import { websiteRoutes } from './website';
import { staffRoutes } from './staff';
import { emailSettingsRoutes } from './email-settings';
import { paymentSettingsRoutes } from './payment-settings';
import { driveAdminRoutes } from '../integrations/drive.routes';
import { examAdminRoutes } from '../exams/exam.admin.routes';
import { questionBankRoutes } from '../exams/question-bank.routes';

/** IST month → UTC instant range (payments are timestamps, not dates). */
function istMonthInstants(month: string) {
  const { gte, lt } = monthRange(month);
  const shift = 330 * 60_000; // IST = UTC+5:30
  return { gte: new Date(gte.getTime() - shift), lt: new Date(lt.getTime() - shift) };
}

async function dashboard(req: FastifyRequest) {
  const { db } = ctx(req);
  const today = todayIST();
  const month = today.slice(0, 7);
  // Last 6 IST months, oldest first: ["2026-06", …, "2026-11"]
  const months = Array.from({ length: 6 }, (_, i) => {
    const [y, m] = month.split('-').map(Number);
    const d = new Date(Date.UTC(y, m - 1 - (5 - i), 1));
    return d.toISOString().slice(0, 7);
  });
  const [students, pending, batches, todayAtt, open, income, recentPending, history, billing, overdue] = await Promise.all([
    db.membership.count({ where: { role: 'student', status: 'active' } }),
    db.membership.count({ where: { status: 'pending' } }),
    db.batch.count({ where: { status: 'active' } }),
    db.attendance.groupBy({ by: ['status'], where: { date: toDbDate(today) }, _count: { _all: true } }),
    db.feeInvoice.aggregate({ where: { status: { in: ['due', 'partial'] } }, _sum: { amount: true, amountPaid: true }, _count: { _all: true } }),
    db.payment.aggregate({ where: { paidAt: istMonthInstants(month) }, _sum: { amount: true }, _count: { _all: true } }),
    db.membership.findMany({
      where: { status: 'pending' },
      orderBy: { createdAt: 'desc' },
      take: 5,
      include: { user: { select: { name: true, phone: true } } },
    }),
    Promise.all(
      months.map((mo) => db.payment.aggregate({ where: { paidAt: istMonthInstants(mo) }, _sum: { amount: true } })),
    ),
    db.feeInvoice.groupBy({ by: ['status'], where: { period: month }, _sum: { amount: true, amountPaid: true }, _count: { _all: true } }),
    db.feeInvoice.count({ where: { status: { in: ['due', 'partial'] }, dueDate: { lt: toDbDate(today) } } }),
  ]);
  const access = await loadAccess(req);
  const money = can(access, 'fees.manage');
  const people = can(access, 'students.view') || can(access, 'students.manage');
  const byStatus = Object.fromEntries(billing.map((b) => [b.status, b]));
  const sum = (k: 'amount' | 'amountPaid') => billing.filter((b) => b.status !== 'waived').reduce((s, b) => s + (b._sum[k] ?? 0), 0);
  const att = Object.fromEntries(todayAtt.map((a) => [a.status, a._count._all])) as Record<string, number>;
  const marked = Object.values(att).reduce((s, n) => s + n, 0);
  return {
    counts: { activeStudents: students, pendingRequests: pending, activeBatches: batches },
    todayAttendance: { date: today, marked, ...att, percentage: marked ? Math.round((((att.present ?? 0) + (att.late ?? 0)) / marked) * 100) : null },
    // Money only for people who handle fees; contact details only for people who see students.
    feesDue: money ? { invoices: open._count._all, outstandingPaise: (open._sum.amount ?? 0) - (open._sum.amountPaid ?? 0) } : null,
    incomeThisMonth: money ? { month, paise: income._sum.amount ?? 0, payments: income._count._all } : null,
    pendingRequests: people ? recentPending : [],
    incomeByMonth: money ? months.map((mo, i) => ({ month: mo, paise: history[i]._sum.amount ?? 0 })) : [],
    thisMonthFees: money
      ? {
          month,
          billedPaise: sum('amount'),
          collectedPaise: sum('amountPaid'),
          paid: byStatus.paid?._count._all ?? 0,
          pending: (byStatus.due?._count._all ?? 0) + (byStatus.partial?._count._all ?? 0),
          overdue,
        }
      : null,
    access: presentAccess(access),
  };
}

export async function adminRoutes(app: FastifyInstance) {
  app.get('/dashboard', staffGuard, dashboard);
  /** What the signed-in teacher/staff member may do here (drives the menu). */
  app.get('/access', staffGuard, async (req) => {
    const a = await loadAccess(req);
    return { ...presentAccess(a), institute: { kind: req.tenant!.kind } };
  });
  await app.register(studentRoutes);
  await app.register(batchRoutes);
  await app.register(attendanceRoutes);
  await app.register(feeRoutes);
  await app.register(testRoutes);
  await app.register(contentRoutes);
  await app.register(websiteRoutes);
  await app.register(siteRoutes);
  await app.register(staffRoutes);
  await app.register(emailSettingsRoutes);
  await app.register(paymentSettingsRoutes);
  await app.register(driveAdminRoutes);
  await app.register(examAdminRoutes);
  await app.register(questionBankRoutes);
}
