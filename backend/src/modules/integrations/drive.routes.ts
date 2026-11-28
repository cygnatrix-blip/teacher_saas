/**
 * Google Drive for an institute.
 *   Owner (tenant scope, /admin):
 *     GET  /admin/integrations/google-drive                       status, accounts, file counts
 *     POST /admin/integrations/google-drive/connect               → { url } to send the owner to Google
 *     POST /admin/integrations/google-drive/accounts/:id/disconnect
 *   Google → us (main host, fixed redirect URI registered in Google Cloud):
 *     GET  /api/v1/integrations/google-drive/callback?code&state
 */
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { env } from '../../config/env';
import { audit, actor } from '../../lib/audit';
import { Errors } from '../../lib/errors';
import { parse } from '../../lib/validate';
import { requireAppHost } from '../../plugins/tenant';
import { ownerGuard, ctx } from '../admin/common';
import { authorizationUrl, completeConnection, disconnectAccount, googleConfig, makeState, readState } from '../../services/drive.service';

const idParam = z.object({ id: z.string().uuid() });
const callbackQuery = z.object({ code: z.string().optional(), state: z.string().optional(), error: z.string().optional() });

const n = (v: bigint | null) => (v == null ? null : Number(v));

export async function driveAdminRoutes(app: FastifyInstance) {
  app.get('/integrations/google-drive', ownerGuard, async (req: FastifyRequest) => {
    const { db } = ctx(req);
    const [cfg, accounts, total, inDrive, pending, failed, onlyInDrive, policy] = await Promise.all([
      googleConfig(),
      db.driveAccount.findMany({ where: { status: { not: 'disconnected' } }, orderBy: { createdAt: 'asc' } }),
      db.storedFile.count({ where: { deletedAt: null } }),
      db.storedFile.count({ where: { deletedAt: null, driveSyncedAt: { not: null } } }),
      db.storedFile.count({ where: { deletedAt: null, driveSyncedAt: null, driveAttempts: { lt: 5 } } }),
      db.storedFile.count({ where: { deletedAt: null, driveSyncedAt: null, driveAttempts: { gte: 5 } } }),
      db.storedFile.count({ where: { deletedAt: null, localDeletedAt: { not: null } } }),
      db.tenantStorageSettings.findFirst({}),
    ]);
    return {
      available: Boolean(cfg),
      accounts: accounts.map((a) => ({
        id: a.id,
        email: a.googleEmail,
        status: a.status,
        lastError: a.lastError,
        quotaLimitBytes: n(a.quotaLimitBytes),
        quotaUsedBytes: n(a.quotaUsedBytes),
        connectedAt: a.createdAt,
      })),
      files: { total, inDrive, pending, failed, onlyInDrive },
      serverCopy: { keep: policy?.keepServerCopy ?? true, decidedAt: policy?.decidedAt ?? null },
    };
  });

  app.post('/integrations/google-drive/connect', ownerGuard, async (req: FastifyRequest) => {
    const { tenant, userId } = ctx(req);
    return { url: await authorizationUrl(makeState(tenant.id, userId, tenant.slug)) };
  });

  app.post('/integrations/google-drive/accounts/:id/disconnect', ownerGuard, async (req: FastifyRequest) => {
    const { tenant } = ctx(req);
    const { id } = parse(idParam, req.params);
    const r = await disconnectAccount(tenant.id, id);
    if (!r) throw Errors.notFound('Google account');
    await audit({ ...actor(req), action: 'drive.disconnect', entity: 'drive_account', entityId: id, after: { email: r.googleEmail } });
    return { ok: true };
  });
}

/** Where Google sends the owner back. Always on the main host. */
export async function driveCallbackRoutes(app: FastifyInstance) {
  app.get('/google-drive/callback', { preHandler: [requireAppHost] }, async (req: FastifyRequest, reply: FastifyReply) => {
    const q = parse(callbackQuery, req.query);
    const state = q.state ? readState(q.state) : null;
    const back = (slug: string, params: Record<string, string>) =>
      reply.redirect(`${env.APP_URL}/${slug}/admin/settings?${new URLSearchParams({ tab: 'storage', ...params })}`, 302);
    if (!state) return reply.redirect(`${env.APP_URL}/platform/login`, 302); // expired or forged
    if (q.error || !q.code) return back(state.s, { drive: 'cancelled' });
    try {
      const account = await completeConnection(state.t, state.u, q.code);
      await audit({ tenantId: state.t, actorUserId: state.u, ip: req.ip, action: 'drive.connect', entity: 'drive_account', entityId: account.id, after: { email: account.googleEmail } });
      return back(state.s, { drive: 'connected' });
    } catch (e) {
      req.log.warn({ err: e }, 'google drive connect failed');
      return back(state.s, { drive: 'error', reason: (e as Error).message.slice(0, 200) });
    }
  });
}
