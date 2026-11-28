import { prisma } from '../lib/prisma';
import { toDbDate } from '../lib/pagination';
import { readSettings } from '../lib/tenant-settings';
import { todayIST } from '../lib/time';
import { feeService } from '../services/fee.service';
import { sendFeeReminders } from '../services/notification.service';
import { pollDomains } from '../services/domain.service';
import { cleanupExpired } from '../services/cleanup.service';
import { finalizeExpiredAttempts } from '../modules/exams/exam.service';
import { processEmailOutbox } from '../services/email.service';
import { syncDrive } from '../services/drive.service';

/** Plain functions so jobs can run from BullMQ, a CLI, or tests. */

export const activeTenantIds = async () =>
  (await prisma.tenant.findMany({ where: { status: 'active' }, select: { id: true } })).map((t) => t.id);

export async function generateInvoicesForTenant(tenantId: string, month?: string) {
  return feeService.generateInvoices(tenantId, { month });
}

const addDays = (ymd: string, n: number) => {
  const d = toDbDate(ymd);
  d.setUTCDate(d.getUTCDate() + n);
  return d;
};

/** "N days before due" + "on due date" reminders, per tenant settings. */
export async function remindTenant(tenantId: string) {
  const t = await prisma.tenant.findUnique({ where: { id: tenantId }, select: { settingsJson: true } });
  const s = readSettings(t?.settingsJson);
  const today = todayIST();
  const results: Record<string, unknown> = {};
  if (s.reminderDaysBefore > 0) {
    results.before = await sendFeeReminders(tenantId, { kind: 'fee_reminder_before', dueDate: addDays(today, s.reminderDaysBefore) });
  }
  if (s.remindOnDueDate) {
    results.due = await sendFeeReminders(tenantId, { kind: 'fee_reminder_due', dueDate: toDbDate(today) });
  }
  return results;
}

export { pollDomains, cleanupExpired, finalizeExpiredAttempts, processEmailOutbox, syncDrive };
