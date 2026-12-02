/**
 * Permanently delete an institute (coaching centre or individual teacher) and
 * everything in it. Super admin only. IRREVERSIBLE.
 *
 * What is removed (one database transaction: all or nothing):
 *  - every tenant-owned row (exams, questions, attempts, answers, batches, students'
 *    memberships, attendance, fees, payments, materials, notices, team, domains,
 *    email settings, outbox, notifications, idempotency keys, the tenant's audit trail)
 *  - people who belonged ONLY to this institute: their accounts, codes
 *    and sessions. People who also belong to another institute keep their
 *    account. Platform admins are never deleted.
 *  - uploaded files under tenants/<id>/ on this server (after the database commit).
 *    Copies in the institute's own Google Drive are NOT touched: that Drive belongs
 *    to the institute, and Classora's token for it is deleted with the account row.
 *
 * What is kept: one audit row "tenant.delete" with the name, slug and counts (no
 * personal data), so there is a record that the deletion happened and who did it.
 *
 * DELIBERATE cross-tenant code: it runs on the base client with explicit tenantId filters.
 */
import { Prisma } from '@prisma/client';
import { prisma } from '../lib/prisma';
import { invalidateTenantCache } from '../plugins/tenant';
import { deleteTenantFiles } from '../providers/storage';
import { removeTenantFolder } from '../lib/files/local-store';

export interface TenantDeletionResult {
  tenant: { id: string; name: string; slug: string; kind: string };
  deleted: Record<string, number>;
  usersDeleted: number;
  usersKept: number;
  filesDeleted: number | null;
}

export async function deleteTenantPermanently(tenantId: string, actor: { userId: string; ip?: string }): Promise<TenantDeletionResult | null> {
  const tenant = await prisma.tenant.findUnique({
    where: { id: tenantId },
    select: { id: true, name: true, slug: true, kind: true, ownerUserId: true, domains: { select: { domain: true } }, slugHistory: { select: { slug: true } } },
  });
  if (!tenant) return null;

  // Everyone connected to this institute, then who belongs nowhere else.
  const members = await prisma.membership.findMany({ where: { tenantId }, select: { userId: true } });
  const candidateIds = [...new Set([tenant.ownerUserId, ...members.map((m) => m.userId)])];
  const elsewhere = await prisma.membership.findMany({
    where: { userId: { in: candidateIds }, tenantId: { not: tenantId } },
    select: { userId: true },
  });
  const ownsOther = await prisma.tenant.findMany({ where: { ownerUserId: { in: candidateIds }, id: { not: tenantId } }, select: { ownerUserId: true } });
  const admins = await prisma.user.findMany({ where: { id: { in: candidateIds }, isPlatformAdmin: true }, select: { id: true } });
  const keep = new Set([...elsewhere.map((m) => m.userId), ...ownsOther.map((t) => t.ownerUserId), ...admins.map((a) => a.id)]);
  const removeUserIds = candidateIds.filter((id) => !keep.has(id));
  const removeUsers = await prisma.user.findMany({ where: { id: { in: removeUserIds } }, select: { id: true, email: true, phone: true } });

  const t = { tenantId };
  const deleted: Record<string, number> = {};
  await prisma.$transaction(
    async (tx) => {
      const count = async (name: string, p: Promise<{ count: number }>) => {
        deleted[name] = (await p).count;
      };
      // Children before parents (foreign keys).
      await count('examAnswers', tx.examAnswer.deleteMany({ where: t }));
      await count('examAttempts', tx.examAttempt.deleteMany({ where: t }));
      await count('examQuestions', tx.examQuestion.deleteMany({ where: t }));
      await count('examBatches', tx.examBatch.deleteMany({ where: t }));
      await count('exams', tx.exam.deleteMany({ where: t }));
      await count('questionBankItems', tx.questionBankItem.deleteMany({ where: t }));
      await count('enquiries', tx.enquiry.deleteMany({ where: t }));
      await count('testMarks', tx.testMark.deleteMany({ where: t }));
      await count('tests', tx.test.deleteMany({ where: t }));
      await count('attendance', tx.attendance.deleteMany({ where: t }));
      await count('payments', tx.payment.deleteMany({ where: t }));
      await count('paymentOrders', tx.paymentOrder.deleteMany({ where: t }));
      await count('feeInvoices', tx.feeInvoice.deleteMany({ where: t }));
      await count('feePlans', tx.feePlan.deleteMany({ where: t }));
      await count('materials', tx.material.deleteMany({ where: t }));
      await count('fileAccessLogs', tx.fileAccessLog.deleteMany({ where: t }));
      await count('files', tx.storedFile.deleteMany({ where: t }));
      await count('driveAccounts', tx.driveAccount.deleteMany({ where: t }));
      await count('storageSettings', tx.tenantStorageSettings.deleteMany({ where: t }));
      await count('upiClaims', tx.upiPaymentClaim.deleteMany({ where: t }));
      await count('paymentSettings', tx.tenantPaymentSettings.deleteMany({ where: t }));
      await count('notices', tx.notice.deleteMany({ where: t }));
      await count('notificationLogs', tx.notificationLog.deleteMany({ where: t }));
      await count('batchStaff', tx.batchStaff.deleteMany({ where: t }));
      await count('batchStudents', tx.batchStudent.deleteMany({ where: t }));
      await count('memberships', tx.membership.deleteMany({ where: t }));
      await count('batches', tx.batch.deleteMany({ where: t }));
      await count('domains', tx.tenantDomain.deleteMany({ where: t }));
      await count('slugHistory', tx.tenantSlugHistory.deleteMany({ where: t }));
      await count('emailSettings', tx.tenantEmailSettings.deleteMany({ where: t }));
      await count('emails', tx.emailOutbox.deleteMany({ where: t }));
      await count('idempotencyKeys', tx.idempotencyKey.deleteMany({ where: { scope: { startsWith: `${tenantId}:` } } }));
      await count('auditLogs', tx.auditLog.deleteMany({ where: t }));
      await tx.tenant.delete({ where: { id: tenantId } });

      // People who belonged only here.
      if (removeUserIds.length) {
        const emails = removeUsers.map((u) => u.email).filter((e): e is string => Boolean(e));
        const phones = removeUsers.map((u) => u.phone).filter((p): p is string => Boolean(p));
        // Old parent-student links (table kept from before parents were removed, if present).
        const [legacy] = await tx.$queryRaw<{ n: bigint }[]>`SELECT COUNT(*) AS n FROM information_schema.tables WHERE table_schema = DATABASE() AND table_name = 'guardianships'`;
        if (legacy && Number(legacy.n) > 0) {
          await tx.$executeRaw`DELETE FROM guardianships WHERE parent_user_id IN (${Prisma.join(removeUserIds)}) OR student_user_id IN (${Prisma.join(removeUserIds)})`;
        }
        await tx.refreshToken.deleteMany({ where: { userId: { in: removeUserIds } } });
        await tx.otpRequest.deleteMany({ where: { OR: [{ email: { in: emails } }, { phone: { in: phones } }] } });
        await tx.emailOutbox.deleteMany({ where: { toEmail: { in: emails }, tenantId: null } });
        await tx.idempotencyKey.deleteMany({ where: { OR: removeUserIds.map((id) => ({ scope: { endsWith: `:${id}` } })) } });
        deleted.users = (await tx.user.deleteMany({ where: { id: { in: removeUserIds } } })).count;
      }

      // The only trace left: who deleted what, and how much (no personal data).
      await tx.auditLog.create({
        data: {
          tenantId: null,
          actorUserId: actor.userId,
          action: 'tenant.delete',
          entity: 'tenant',
          entityId: tenantId,
          before: { name: tenant.name, slug: tenant.slug, kind: tenant.kind },
          after: { deleted, usersDeleted: removeUserIds.length, usersKept: candidateIds.length - removeUserIds.length },
          ip: actor.ip,
        },
      });
    },
    { timeout: 120_000, maxWait: 10_000 },
  );

  // Stop the site resolving immediately (old links, custom domains).
  await invalidateTenantCache({ slugs: [tenant.slug, ...tenant.slugHistory.map((h) => h.slug)], hosts: tenant.domains.map((d) => d.domain) });

  // Files last: the database is the source of truth; a storage hiccup is reported, not fatal.
  let filesDeleted: number | null = null;
  try {
    await removeTenantFolder(tenantId); // this server's disk
    filesDeleted = await deleteTenantFiles(tenantId); // legacy S3 bucket, if configured
  } catch (e) {
    console.error(`[tenant-delete] files of ${tenantId} could not be removed: ${(e as Error).message}`);
  }

  return {
    tenant: { id: tenant.id, name: tenant.name, slug: tenant.slug, kind: tenant.kind },
    deleted,
    usersDeleted: removeUserIds.length,
    usersKept: candidateIds.length - removeUserIds.length,
    filesDeleted,
  };
}
