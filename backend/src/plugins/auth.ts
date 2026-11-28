import type { FastifyInstance, FastifyRequest } from 'fastify';
import fp from 'fastify-plugin';
import type { MembershipRole, MembershipStatus } from '@prisma/client';
import { verifyAccessToken } from '../lib/jwt';
import { Errors } from '../lib/errors';
import { requireTenant } from './tenant';

export default fp(async (app: FastifyInstance) => {
  app.decorateRequest('user', null);
  app.decorateRequest('membership', null);

  // Parse the bearer token if present; routes decide whether it is required.
  app.addHook('onRequest', async (req) => {
    const h = req.headers.authorization;
    if (h?.startsWith('Bearer ')) {
      try {
        const claims = verifyAccessToken(h.slice(7));
        req.user = { id: claims.sub, isPlatformAdmin: claims.pa };
      } catch (e) {
        tokenErrors.set(req, e as Error); // surfaced only if the route needs auth
      }
    }
  });
});

const tokenErrors = new WeakMap<FastifyRequest, Error>();

export async function authenticate(req: FastifyRequest) {
  if (!req.user) throw tokenErrors.get(req) ?? Errors.unauthorized();
}

export async function requirePlatformAdmin(req: FastifyRequest) {
  await authenticate(req);
  if (!req.user!.isPlatformAdmin) throw Errors.forbidden('Platform admin only');
}

/**
 * Loads the caller's membership in the current tenant into req.membership.
 * Lookup goes through the tenant-scoped client, so only this tenant is visible.
 */
export function requireMembership(...statuses: MembershipStatus[]) {
  const allowed = statuses.length ? statuses : (['active'] as MembershipStatus[]);
  return async (req: FastifyRequest) => {
    await authenticate(req);
    await requireTenant(req);
    const m = await req.db!.membership.findUnique({
      where: { tenantId_userId: { tenantId: req.tenant!.id, userId: req.user!.id } },
    });
    if (!m) throw Errors.forbidden('You are not a member of this institute', 'NOT_A_MEMBER');
    if (!allowed.includes(m.status)) {
      throw Errors.forbidden(`Membership is ${m.status}`, `MEMBERSHIP_${m.status.toUpperCase()}`);
    }
    req.membership = m;
  };
}

/** Requires an ACTIVE membership with one of the given roles. */
export function requireRole(...roles: MembershipRole[]) {
  const loadActive = requireMembership('active');
  return async (req: FastifyRequest) => {
    await loadActive(req);
    if (!roles.includes(req.membership!.role)) {
      throw Errors.forbidden(`Requires role: ${roles.join(' or ')}`);
    }
  };
}
