import type { Prisma } from '@prisma/client';
import { prisma, tenantDb } from '../lib/prisma';
import { formatINR } from '../lib/money';
import { formatIST } from '../lib/time';
import { planLimits } from '../lib/tenant-settings';
import { whatsapp } from '../providers/whatsapp';

export type ReminderKind = 'fee_reminder_before' | 'fee_reminder_due' | 'fee_reminder_manual';

const MANUAL_COOLDOWN_MS = 12 * 3600_000;

/**
 * Send fee reminders over WhatsApp to the student and their guardians.
 * Scheduled kinds are sent at most once per invoice+recipient; manual ones at most every 12h.
 * Every attempt is written to notification_logs.
 */
export async function sendFeeReminders(
  tenantId: string,
  opts: { kind: ReminderKind; invoiceIds?: string[]; dueDate?: Date },
) {
  const tenant = await prisma.tenant.findUnique({ where: { id: tenantId } });
  if (!tenant || tenant.status !== 'active') return { sent: 0, skipped: 0, failed: 0, reason: 'tenant inactive' };
  if (!(await planLimits(tenant.plan)).whatsappReminders) {
    return { sent: 0, skipped: 0, failed: 0, reason: 'plan does not include WhatsApp reminders' };
  }

  const db = tenantDb(tenantId);
  const invoices = await db.feeInvoice.findMany({
    where: {
      status: { in: ['due', 'partial'] },
      ...(opts.invoiceIds ? { id: { in: opts.invoiceIds } } : {}),
      ...(opts.dueDate ? { dueDate: opts.dueDate } : {}),
      membership: { status: 'active' },
    },
    include: {
      batch: { select: { name: true } },
      membership: { select: { userId: true, displayName: true, contactPhone: true, user: { select: { id: true, name: true, phone: true } } } },
    },
    take: 2000,
  });

  const guardians = await prisma.guardianship.findMany({
    where: { studentUserId: { in: invoices.map((i) => i.membership.userId) } },
    include: { parent: { select: { id: true, phone: true } } },
  });

  let sent = 0, skipped = 0, failed = 0;
  for (const inv of invoices) {
    const student = inv.membership.user;
    const recipients = [
      { id: student.id, phone: student.phone ?? inv.membership.contactPhone },
      ...guardians.filter((g) => g.studentUserId === student.id).map((g) => g.parent),
    ].filter((r): r is { id: string; phone: string } => Boolean(r.phone)); // WhatsApp needs a number
    for (const r of recipients) {
      const prior = await db.notificationLog.findFirst({
        where: {
          refId: inv.id,
          userId: r.id,
          template: opts.kind,
          status: { not: 'failed' },
          ...(opts.kind === 'fee_reminder_manual' ? { createdAt: { gt: new Date(Date.now() - MANUAL_COOLDOWN_MS) } } : {}),
        },
      });
      if (prior) {
        skipped++;
        continue;
      }
      const log = await db.notificationLog.create({
        data: { userId: r.id, channel: 'whatsapp', template: opts.kind, refId: inv.id, status: 'queued' } as Prisma.NotificationLogUncheckedCreateInput,
      });
      try {
        const { providerRef } = await whatsapp.sendTemplate({
          to: r.phone,
          template: opts.kind,
          params: [
            inv.membership.displayName || student.name || 'Student',
            formatINR(inv.amount - inv.amountPaid),
            inv.batch?.name ?? 'fees',
            formatIST(inv.dueDate, { dateStyle: 'medium' }),
            tenant.name,
          ],
        });
        await db.notificationLog.update({ where: { id: log.id }, data: { status: 'sent', providerRef } });
        sent++;
      } catch (e) {
        await db.notificationLog.update({ where: { id: log.id }, data: { status: 'failed', error: (e as Error).message.slice(0, 300) } });
        failed++;
      }
    }
  }
  return { sent, skipped, failed };
}
