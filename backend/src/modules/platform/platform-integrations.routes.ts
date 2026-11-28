/**
 * Super admin: Integrations and File storage.
 *   GET  /platform/integrations                 Google Drive keys (secret never returned), email status
 *   PUT  /platform/integrations/google          { clientId, clientSecret? }
 *   GET  /platform/storage                      every institute: server/Drive usage, accounts, policy
 *   POST /platform/storage/:tenantId/policy     { keepServerCopy, consentNote }  (note required to remove copies)
 *   POST /platform/storage/:tenantId/restore    bring Drive-only files back to the server
 * Mounted inside platformRoutes (platform admin + main host already enforced).
 */
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { env } from '../../config/env';
import { audit, actor } from '../../lib/audit';
import { AppError, Errors } from '../../lib/errors';
import { parse } from '../../lib/validate';
import { prisma } from '../../lib/prisma';
import { SETTING_KEYS, getSetting, hasSetting, setSetting } from '../../lib/platform-settings';
import { platformEmailConfigured } from '../../lib/email/mailer';
import { DRIVE_SCOPE, driveRedirectUri } from '../../services/drive.service';

const googleBody = z
  .object({
    clientId: z.string().trim().max(200).regex(/^[\w.-]+\.apps\.googleusercontent\.com$/, 'That doesn’t look like a Google client ID (…apps.googleusercontent.com)').or(z.literal('')),
    /** Omit or leave empty to keep the saved secret. */
    clientSecret: z.string().trim().max(200).optional(),
  })
  .strict();
const tenantParam = z.object({ tenantId: z.string().uuid() });
const policyBody = z
  .object({ keepServerCopy: z.boolean(), consentNote: z.string().trim().max(500).optional() })
  .refine((b) => b.keepServerCopy || (b.consentNote?.length ?? 0) >= 5, { message: 'Write how the institute agreed (e.g. “Owner agreed by email on 10 Nov”)', path: ['consentNote'] });

const n = (v: bigint | null) => (v == null ? null : Number(v));

export async function platformIntegrationRoutes(app: FastifyInstance) {
  app.get('/integrations', async () => ({
    googleDrive: {
      clientId: await getSetting(SETTING_KEYS.googleClientId),
      hasClientSecret: await hasSetting(SETTING_KEYS.googleClientSecret),
      redirectUri: driveRedirectUri(),
      scope: DRIVE_SCOPE,
      javascriptOrigin: env.APP_URL,
    },
    email: {
      configured: platformEmailConfigured(),
      from: env.SMTP_FROM || env.SMTP_USER || null,
      host: env.SMTP_HOST || null,
      delivery: env.EMAIL_DELIVERY,
    },
    payments: {
      note: 'Each institute connects its own Razorpay or Cashfree account, or a UPI ID, under Settings → Payments. Money never passes through Classora.',
    },
  }));

  app.put('/integrations/google', async (req: FastifyRequest) => {
    const b = parse(googleBody, req.body);
    await setSetting(SETTING_KEYS.googleClientId, b.clientId || null, { userId: req.user!.id });
    if (b.clientSecret) await setSetting(SETTING_KEYS.googleClientSecret, b.clientSecret, { secret: true, userId: req.user!.id });
    if (!b.clientId) await setSetting(SETTING_KEYS.googleClientSecret, null);
    await audit({ ...actor(req), tenantId: null, action: 'platform.integrations.google', entity: 'platform_setting', entityId: '00000000-0000-0000-0000-000000000000', after: { clientId: b.clientId || null, secretChanged: Boolean(b.clientSecret) } });
    return { ok: true };
  });

  app.get('/storage', async () => {
    const tenants = await prisma.tenant.findMany({
      where: { status: { in: ['active', 'suspended'] } },
      orderBy: { name: 'asc' },
      select: { id: true, name: true, slug: true, storageSettings: true, driveAccounts: { where: { status: { not: 'disconnected' } } } },
    });
    const ids = tenants.map((t) => t.id);
    const [onServer, inDrive, pending, failed, driveOnly] = await Promise.all([
      prisma.storedFile.groupBy({ by: ['tenantId'], where: { tenantId: { in: ids }, deletedAt: null, localDeletedAt: null }, _sum: { sizeBytes: true }, _count: { _all: true } }),
      prisma.storedFile.groupBy({ by: ['tenantId'], where: { tenantId: { in: ids }, deletedAt: null, driveSyncedAt: { not: null } }, _sum: { sizeBytes: true }, _count: { _all: true } }),
      prisma.storedFile.groupBy({ by: ['tenantId'], where: { tenantId: { in: ids }, deletedAt: null, driveSyncedAt: null, driveAttempts: { lt: 5 } }, _count: { _all: true } }),
      prisma.storedFile.groupBy({ by: ['tenantId'], where: { tenantId: { in: ids }, deletedAt: null, driveSyncedAt: null, driveAttempts: { gte: 5 } }, _count: { _all: true } }),
      prisma.storedFile.groupBy({ by: ['tenantId'], where: { tenantId: { in: ids }, deletedAt: null, localDeletedAt: { not: null } }, _count: { _all: true } }),
    ]);
    const m = <T extends { tenantId: string }>(rows: T[]) => new Map(rows.map((r) => [r.tenantId, r]));
    const [srv, drv, pen, fail, only] = [m(onServer), m(inDrive), m(pending), m(failed), m(driveOnly)];
    return {
      items: tenants.map((t) => ({
        tenant: { id: t.id, name: t.name, slug: t.slug },
        server: { files: srv.get(t.id)?._count._all ?? 0, bytes: srv.get(t.id)?._sum.sizeBytes ?? 0 },
        drive: {
          files: drv.get(t.id)?._count._all ?? 0,
          bytes: drv.get(t.id)?._sum.sizeBytes ?? 0,
          pending: pen.get(t.id)?._count._all ?? 0,
          failed: fail.get(t.id)?._count._all ?? 0,
          onlyInDrive: only.get(t.id)?._count._all ?? 0,
          accounts: t.driveAccounts.map((a) => ({ email: a.googleEmail, status: a.status, quotaLimitBytes: n(a.quotaLimitBytes), quotaUsedBytes: n(a.quotaUsedBytes), lastError: a.lastError })),
        },
        policy: {
          keepServerCopy: t.storageSettings?.keepServerCopy ?? true,
          consentNote: t.storageSettings?.consentNote ?? null,
          decidedAt: t.storageSettings?.decidedAt ?? null,
          restoreRequested: t.storageSettings?.restoreRequested ?? false,
        },
      })),
    };
  });

  app.post('/storage/:tenantId/policy', async (req: FastifyRequest) => {
    const { tenantId } = parse(tenantParam, req.params);
    const b = parse(policyBody, req.body);
    if (!(await prisma.tenant.findUnique({ where: { id: tenantId }, select: { id: true } }))) throw Errors.notFound('Institute');
    if (!b.keepServerCopy) {
      const active = await prisma.driveAccount.count({ where: { tenantId, status: 'active' } });
      if (!active) throw new AppError(409, 'NO_DRIVE', 'This institute has no working Google Drive connected, so server copies must stay.');
    }
    const data = { keepServerCopy: b.keepServerCopy, consentNote: b.consentNote ?? null, decidedByUserId: req.user!.id, decidedAt: new Date(), ...(b.keepServerCopy ? {} : { restoreRequested: false }) };
    const row = await prisma.tenantStorageSettings.upsert({ where: { tenantId }, create: { tenantId, ...data }, update: data });
    await audit({ ...actor(req), tenantId, action: b.keepServerCopy ? 'storage.keep_server_copy' : 'storage.remove_server_copy', entity: 'tenant_storage_settings', entityId: row.id, after: data });
    return { policy: row };
  });

  app.post('/storage/:tenantId/restore', async (req: FastifyRequest) => {
    const { tenantId } = parse(tenantParam, req.params);
    const data = { keepServerCopy: true, restoreRequested: true, decidedByUserId: req.user!.id, decidedAt: new Date() };
    const row = await prisma.tenantStorageSettings.upsert({ where: { tenantId }, create: { tenantId, ...data }, update: data });
    await audit({ ...actor(req), tenantId, action: 'storage.restore', entity: 'tenant_storage_settings', entityId: row.id });
    return { policy: row, note: 'Files are copied back to the server over the next few minutes.' };
  });
}
