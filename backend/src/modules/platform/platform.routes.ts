import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { Prisma } from '@prisma/client';
import { z } from 'zod';
import { env } from '../../config/env';
import { prisma, isUniqueViolation } from '../../lib/prisma';
import { AppError, Errors } from '../../lib/errors';
import { parse } from '../../lib/validate';
import { audit, actor } from '../../lib/audit';
import { idParam, pageQuery, paginated, skipTake } from '../../lib/pagination';
import { planDefaults } from '../../lib/tenant-settings';
import { slugSchema } from '../../lib/slug';
import { refreshTenantCache, tenantUrl } from '../../lib/tenant-url';
import { requirePlatformAdmin } from '../../plugins/auth';
import { requireAppHost } from '../../plugins/tenant';
import { isSlugTaken } from '../onboarding/onboarding.routes';
import { presentDomain } from '../admin/website';
import { DomainError, checkDomain, disableDomain, markParked, requestDomain, txtRequired } from '../../services/domain.service';
import { notify } from '../../services/notify.service';
import { deleteTenantPermanently } from '../../services/tenant-deletion.service';
import { platformIntegrationRoutes } from './platform-integrations.routes';

const tenantsQuery = pageQuery.extend({
  search: z.string().trim().max(100).optional(),
  status: z.enum(['pending', 'active', 'rejected', 'suspended', 'archived']).optional(),
  plan: z.enum(['free', 'pro', 'premium']).optional(),
  kind: z.enum(['individual', 'coaching_center']).optional(),
});
const rejectBody = z.object({ reason: z.string().trim().min(3).max(500) });
const domainsQuery = pageQuery.extend({
  status: z.enum(['requested', 'verified', 'active', 'failed', 'disabled']).optional(),
  search: z.string().trim().max(100).optional(),
});
const addDomainBody = z.object({ domain: z.string().trim().min(4).max(260), includeWww: z.boolean().default(true) });
const tenantPatch = z
  .object({
    plan: z.enum(['free', 'pro', 'premium']).optional(),
    // pending -> active goes through /approve; this is for suspend / reactivate / archive.
    status: z.enum(['active', 'suspended', 'archived']).optional(),
    slug: slugSchema.optional(),
    kind: z.enum(['individual', 'coaching_center']).optional(),
  })
  .strict()
  .refine((b) => b.plan || b.status || b.slug || b.kind, 'Nothing to update');
const plansBody = z.object({
  plans: z
    .array(
      z.object({
        code: z.enum(['free', 'pro', 'premium']),
        name: z.string().trim().min(1).max(60),
        pricePaise: z.number().int().min(0),
        maxStudents: z.number().int().positive().nullable(),
        maxBatches: z.number().int().positive().nullable(),
        customDomain: z.boolean(),
        whatsappReminders: z.boolean(),
        onlinePayments: z.boolean(),
        isActive: z.boolean().default(true),
      }),
    )
    .min(1)
    .max(3),
});

const deleteBody = z.object({
  /** Type the institute's link name exactly: guards against deleting the wrong one. */
  confirmSlug: z.string().trim().min(1).max(63),
});

const activityQuery = z.object({ limit: z.coerce.number().int().min(1).max(200).default(60) });

/** Platform-level audit trail: applications, approvals, plan/status changes, domains. */
async function activity(req: FastifyRequest) {
  const { limit } = parse(activityQuery, req.query);
  const rows = await prisma.auditLog.findMany({
    where: { OR: [{ action: { startsWith: 'tenant.' } }, { action: { startsWith: 'domain.' } }, { action: { startsWith: 'plans.' } }] },
    // tenant.delete rows have tenantId null; the name lives in `before`.
    orderBy: { createdAt: 'desc' },
    take: limit,
  });
  const tenantIds = [...new Set(rows.map((r) => r.tenantId).filter((x): x is string => Boolean(x)))];
  const userIds = [...new Set(rows.map((r) => r.actorUserId).filter((x): x is string => Boolean(x)))];
  const [tenants, users] = await Promise.all([
    prisma.tenant.findMany({ where: { id: { in: tenantIds } }, select: { id: true, name: true, slug: true, owner: { select: { name: true } } } }),
    prisma.user.findMany({ where: { id: { in: userIds } }, select: { id: true, name: true } }),
  ]);
  const t = new Map(tenants.map((x) => [x.id, x]));
  const u = new Map(users.map((x) => [x.id, x]));
  return {
    items: rows.map((r) => ({
      id: r.id,
      at: r.createdAt,
      action: r.action,
      tenant: r.tenantId ? (t.get(r.tenantId) ?? null) : null,
      actor: r.actorUserId ? (u.get(r.actorUserId)?.name ?? null) : null,
      after: r.after,
      before: r.action === 'tenant.delete' ? r.before : undefined,
    })),
  };
}

const platform = {
  async tenants(req: FastifyRequest) {
    const q = parse(tenantsQuery, req.query);
    const where: Prisma.TenantWhereInput = {
      ...(q.status ? { status: q.status } : {}),
      ...(q.plan ? { plan: q.plan } : {}),
      ...(q.kind ? { kind: q.kind } : {}),
      ...(q.search
        ? { OR: [{ name: { contains: q.search } }, { slug: { contains: q.search } }, { owner: { phone: { contains: q.search } } }] }
        : {}),
    };
    const [items, total] = await Promise.all([
      prisma.tenant.findMany({
        where,
        ...skipTake(q),
        orderBy: { createdAt: 'desc' },
        select: {
          id: true, name: true, slug: true, plan: true, status: true, kind: true, createdAt: true, approvedAt: true,
          rejectionReason: true, applicationJson: true, subject: true, contactEmail: true, contactPhone: true,
          owner: { select: { id: true, name: true, phone: true, email: true } },
          domains: { where: { status: { not: 'disabled' } }, select: { id: true, domain: true, status: true, isPrimary: true } },
        },
      }),
      prisma.tenant.count({ where }),
    ]);
    const counts = await prisma.membership.groupBy({
      by: ['tenantId'],
      where: { tenantId: { in: items.map((t) => t.id) }, role: 'student', status: 'active' },
      _count: { _all: true },
    });
    const countOf = new Map(counts.map((c) => [c.tenantId, c._count._all]));
    return paginated(items.map((t) => ({ ...t, url: tenantUrl(t), activeStudents: countOf.get(t.id) ?? 0 })), total, q);
  },

  async patchTenant(req: FastifyRequest) {
    const { id } = parse(idParam, req.params);
    const body = parse(tenantPatch, req.body);
    const before = await prisma.tenant.findUnique({ where: { id } });
    if (!before) throw Errors.notFound('Tenant');
    if (body.status && (before.status === 'pending' || before.status === 'rejected')) {
      throw new AppError(409, 'USE_APPROVAL', 'Use /approve or /reject for applications');
    }
    const slugChanged = Boolean(body.slug && body.slug !== before.slug);
    if (slugChanged && (await isSlugTaken(body.slug!, id))) throw new AppError(409, 'SLUG_TAKEN', 'Slug already in use');

    const after = await prisma
      .$transaction(async (tx) => {
        if (slugChanged) {
          // Old slug keeps redirecting; reclaiming one of our own old slugs removes it from history.
          await tx.tenantSlugHistory.deleteMany({ where: { slug: body.slug!, tenantId: id } });
          await tx.tenantSlugHistory.create({ data: { slug: before.slug, tenantId: id } });
        }
        return tx.tenant.update({ where: { id }, data: body });
      })
      .catch((e) => {
        if (isUniqueViolation(e)) throw new AppError(409, 'SLUG_TAKEN', 'Slug already in use');
        throw e;
      });
    await refreshTenantCache(id, [before.slug]); // suspended tenants must stop resolving immediately
    await audit({
      ...actor(req), tenantId: id, action: 'tenant.update', entity: 'tenant', entityId: id,
      before: { plan: before.plan, status: before.status, slug: before.slug, kind: before.kind }, after: body,
    });
    return { tenant: after, url: tenantUrl(after) };
  },

  async approve(req: FastifyRequest) {
    const { id } = parse(idParam, req.params);
    const t = await prisma.tenant.findUnique({ where: { id } });
    if (!t) throw Errors.notFound('Tenant');
    if (t.status !== 'pending') throw new AppError(409, 'NOT_PENDING', `Tenant is ${t.status}`);
    const u = await prisma.tenant.update({
      where: { id },
      data: { status: 'active', approvedAt: new Date(), approvedByUserId: req.user!.id, rejectionReason: null },
    });
    await refreshTenantCache(id); // clears the negative cache for the slug
    await audit({ ...actor(req), tenantId: id, action: 'tenant.approve', entity: 'tenant', entityId: id, before: { status: t.status }, after: { status: 'active' } });
    void notify.approved(id); // email from Classora to the owner
    return { tenant: u, url: tenantUrl(u) };
  },

  async reject(req: FastifyRequest) {
    const { id } = parse(idParam, req.params);
    const { reason } = parse(rejectBody, req.body);
    const t = await prisma.tenant.findUnique({ where: { id } });
    if (!t) throw Errors.notFound('Tenant');
    if (t.status !== 'pending') throw new AppError(409, 'NOT_PENDING', `Tenant is ${t.status}`);
    const u = await prisma.tenant.update({ where: { id }, data: { status: 'rejected', rejectionReason: reason } });
    await audit({ ...actor(req), tenantId: id, action: 'tenant.reject', entity: 'tenant', entityId: id, after: { reason } });
    void notify.rejected(id, reason);
    return { tenant: u };
  },

  // ── Custom domain operations queue (our team configures DNS on teachers' behalf) ──
  async domains(req: FastifyRequest) {
    const q = parse(domainsQuery, req.query);
    const where: Prisma.TenantDomainWhereInput = {
      ...(q.status ? { status: q.status } : { status: { not: 'disabled' } }),
      ...(q.search ? { OR: [{ domain: { contains: q.search } }, { tenant: { slug: { contains: q.search } } }] } : {}),
    };
    const [items, total] = await Promise.all([
      prisma.tenantDomain.findMany({
        where,
        ...skipTake(q),
        orderBy: [{ status: 'asc' }, { createdAt: 'asc' }],
        include: { tenant: { select: { id: true, name: true, slug: true, plan: true } } },
      }),
      prisma.tenantDomain.count({ where }),
    ]);
    return {
      ...paginated(
        items.map((d) => ({ ...presentDomain(d), tenant: d.tenant, consecutiveFailures: d.consecutiveFailures })),
        total,
        q,
      ),
      // How domains get onto the server; "parked" adds a manual hosting-panel step.
      hosting: { mode: env.CUSTOM_DOMAIN_HOSTING, appHost: env.APP_HOST, ips: env.CUSTOM_DOMAIN_IPS, target: env.CUSTOM_DOMAIN_TARGET, txtRequired: txtRequired() },
    };
  },

  /** Add a domain on a teacher's behalf (no plan check: platform override). */
  async addDomain(req: FastifyRequest) {
    const { id } = parse(idParam, req.params);
    const b = parse(addDomainBody, req.body);
    if (!(await prisma.tenant.findUnique({ where: { id } }))) throw Errors.notFound('Tenant');
    try {
      const rows = await requestDomain(id, b.domain, { includeWww: b.includeWww, byUserId: req.user!.id });
      for (const r of rows) {
        await audit({ ...actor(req), tenantId: id, action: 'domain.request.platform', entity: 'tenant_domain', entityId: r.id, after: r });
      }
      return { items: rows.map(presentDomain) };
    } catch (e) {
      if (e instanceof DomainError) throw new AppError(e.status, e.code, e.message);
      throw e;
    }
  },

  async verifyDomain(req: FastifyRequest) {
    const { id } = parse(idParam, req.params);
    const d = await checkDomain(id);
    if (!d) throw Errors.notFound('Domain');
    return { domain: presentDomain(d) };
  },

  /** Hosting panel step done (or undone): the domain is / isn't a parked domain of our site. */
  async parkDomain(req: FastifyRequest) {
    const { id } = parse(idParam, req.params);
    const { parked } = parse(z.object({ parked: z.boolean() }), req.body ?? {});
    const before = await prisma.tenantDomain.findUnique({ where: { id } });
    if (!before || before.status === 'disabled') throw Errors.notFound('Domain');
    const d = await markParked(id, parked);
    await audit({ ...actor(req), tenantId: before.tenantId, action: parked ? 'domain.parked' : 'domain.unparked', entity: 'tenant_domain', entityId: id });
    return { domain: presentDomain(d!) };
  },

  async disableDomain(req: FastifyRequest) {
    const { id } = parse(idParam, req.params);
    const d = await prisma.tenantDomain.findUnique({ where: { id } });
    if (!d) throw Errors.notFound('Domain');
    const u = await disableDomain(d.tenantId, id);
    await audit({ ...actor(req), tenantId: d.tenantId, action: 'domain.disable.platform', entity: 'tenant_domain', entityId: id });
    return { domain: presentDomain(u!) };
  },

  /** PERMANENT: the institute, its data, its files, and people who belonged only there. */
  async deleteTenant(req: FastifyRequest) {
    const { id } = parse(idParam, req.params);
    const { confirmSlug } = parse(deleteBody, req.body);
    const t = await prisma.tenant.findUnique({ where: { id }, select: { slug: true, ownerUserId: true } });
    if (!t) throw Errors.notFound('Institute');
    if (confirmSlug.toLowerCase() !== t.slug) {
      throw new AppError(400, 'CONFIRMATION_MISMATCH', `Type “${t.slug}” exactly to confirm`);
    }
    if (t.ownerUserId === req.user!.id) throw new AppError(409, 'OWN_INSTITUTE', 'You can’t delete an institute you own from here');
    const r = await deleteTenantPermanently(id, { userId: req.user!.id, ip: req.ip });
    if (!r) throw Errors.notFound('Institute');
    req.log.warn({ tenantId: id, slug: r.tenant.slug, by: req.user!.id }, 'tenant permanently deleted');
    return r;
  },

  async plans() {
    const rows = await prisma.platformPlan.findMany();
    const byCode = new Map(rows.map((r) => [r.code, r]));
    // Show defaults for plans never saved.
    return {
      items: (['free', 'pro', 'premium'] as const).map(
        (code) => byCode.get(code) ?? { code, name: code[0].toUpperCase() + code.slice(1), pricePaise: 0, isActive: true, ...planDefaults[code] },
      ),
    };
  },

  async putPlans(req: FastifyRequest) {
    const { plans } = parse(plansBody, req.body);
    await prisma.$transaction(plans.map((p) => prisma.platformPlan.upsert({ where: { code: p.code }, create: p, update: p })));
    await audit({ ...actor(req), tenantId: null, action: 'plans.update', entity: 'platform_plan', entityId: '00000000-0000-0000-0000-000000000000', after: plans });
    return platform.plans();
  },

  async stats() {
    const monthStart = new Date(new Date().toISOString().slice(0, 7) + '-01T00:00:00.000Z');
    const [byStatus, byPlan, users, students, payments] = await Promise.all([
      prisma.tenant.groupBy({ by: ['status'], _count: { _all: true } }),
      prisma.tenant.groupBy({ by: ['plan'], where: { status: 'active' }, _count: { _all: true } }),
      prisma.user.count(),
      prisma.membership.count({ where: { role: 'student', status: 'active' } }),
      prisma.payment.aggregate({ where: { paidAt: { gte: monthStart } }, _sum: { amount: true }, _count: { _all: true } }),
    ]);
    const plans = await platform.plans();
    const price = new Map(plans.items.map((p) => [p.code, p.pricePaise]));
    return {
      tenants: Object.fromEntries(byStatus.map((s) => [s.status, s._count._all])),
      activeTenantsByPlan: Object.fromEntries(byPlan.map((p) => [p.plan, p._count._all])),
      mrrPaise: byPlan.reduce((s, p) => s + (price.get(p.plan) ?? 0) * p._count._all, 0),
      users,
      activeStudents: students,
      feesProcessedThisMonth: { paise: payments._sum.amount ?? 0, count: payments._count._all },
    };
  },
};

export async function platformRoutes(app: FastifyInstance) {
  app.addHook('preHandler', requireAppHost);
  app.addHook('preHandler', requirePlatformAdmin);
  app.get('/tenants', platform.tenants);
  app.patch('/tenants/:id', platform.patchTenant);
  app.post('/tenants/:id/approve', platform.approve);
  app.post('/tenants/:id/reject', platform.reject);
  app.post('/tenants/:id/delete', platform.deleteTenant);
  app.post('/tenants/:id/domains', platform.addDomain);
  app.get('/domains', platform.domains);
  app.get('/activity', activity);
  app.post('/domains/:id/verify', platform.verifyDomain);
  app.post('/domains/:id/parked', platform.parkDomain);
  app.post('/domains/:id/disable', platform.disableDomain);
  app.get('/plans', platform.plans);
  app.put('/plans', platform.putPlans);
  app.get('/stats', platform.stats);
  await app.register(platformIntegrationRoutes);
}
