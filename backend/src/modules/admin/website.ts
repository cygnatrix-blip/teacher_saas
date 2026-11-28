import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { Prisma, TenantDomain } from '@prisma/client';
import { z } from 'zod';
import { prisma } from '../../lib/prisma';
import { AppError, Errors } from '../../lib/errors';
import { parse } from '../../lib/validate';
import { audit, actor } from '../../lib/audit';
import { hitLimit } from '../../lib/cache';
import { idParam } from '../../lib/pagination';
import { planLimits, planRequired, readSettings, tenantSettingsSchema } from '../../lib/tenant-settings';
import { tenantUrl } from '../../lib/tenant-url';
import { signUpload } from '../../providers/storage';
import {
  DomainError,
  checkDomain,
  disableDomain,
  dnsInstructions,
  requestDomain,
  setPrimaryDomain,
} from '../../services/domain.service';
import { env } from '../../config/env';
import { ownerGuard, refreshTenantCache } from './common';

const websiteFields = {
  id: true, name: true, slug: true, logoUrl: true, brandColor: true, tagline: true, bio: true,
  subject: true, contactPhone: true, contactEmail: true, address: true, siteJson: true,
  domains: { where: { isPrimary: true, status: 'active' as const }, select: { domain: true, isPrimary: true, status: true } },
} as const;

const websiteBody = z
  .object({
    name: z.string().trim().min(2).max(160),
    /** https:// link, or one of our own uploaded images (/api/v1/…/files/<id>/public). */
    logoUrl: z
      .string()
      .max(500)
      .refine((v) => /^https:\/\//.test(v) || /^\/api\/v1\/(t\/[a-z0-9-]+\/)?files\/[0-9a-f-]{36}\/public$/.test(v), 'Upload the logo, or use an https:// link')
      .nullable(),
    brandColor: z.string().regex(/^#[0-9a-fA-F]{6}$/),
    tagline: z.string().trim().max(200).nullable(),
    bio: z.string().trim().max(5000).nullable(),
    subject: z.string().trim().max(160).nullable(),
    contactPhone: z.string().trim().max(20).nullable(),
    contactEmail: z.string().trim().email().max(191).nullable(),
    address: z.string().trim().max(300).nullable(),
    siteJson: z.record(z.unknown()).refine((v) => JSON.stringify(v).length <= 50_000, 'Site content too large'),
  })
  .partial()
  .strict();

const logoUploadBody = z.object({
  fileName: z.string().trim().min(1).max(200),
  contentType: z.enum(['image/png', 'image/jpeg', 'image/webp']),
  sizeBytes: z.number().int().positive().max(2 * 1024 * 1024),
});

const domainBody = z.object({
  domain: z.string().trim().min(4).max(260),
  includeWww: z.boolean().default(true),
});

/** Never expose the internal failure counter; always show what to fix. */
export const presentDomain = (d: TenantDomain) => ({
  id: d.id,
  domain: d.domain,
  status: d.status,
  isPrimary: d.isPrimary,
  sslStatus: d.sslStatus,
  verifiedAt: d.verifiedAt,
  activatedAt: d.activatedAt,
  lastCheckedAt: d.lastCheckedAt,
  problem: d.checkError,
  parkedAt: d.parkedAt,
  dns: d.status === 'active' || d.status === 'disabled' ? null : dnsInstructions(d),
});

const toHttp = (e: unknown) => {
  if (e instanceof DomainError) return new AppError(e.status, e.code, e.message);
  return e;
};

const website = {
  async get(req: FastifyRequest) {
    const t = await prisma.tenant.findUniqueOrThrow({ where: { id: req.tenant!.id }, select: websiteFields });
    const { domains: _d, ...rest } = t;
    return { website: { ...rest, url: tenantUrl(t), appUrl: `${env.APP_URL}/${t.slug}` } };
  },
  async patch(req: FastifyRequest) {
    const b = parse(websiteBody, req.body);
    const t = await prisma.tenant.update({ where: { id: req.tenant!.id }, data: b as Prisma.TenantUpdateInput, select: websiteFields });
    if (b.name) await refreshTenantCache(t.id); // name is part of the cached tenant
    const { domains: _d, ...rest } = t;
    return { website: { ...rest, url: tenantUrl(t) } };
  },
  async logoUploadUrl(req: FastifyRequest) {
    const b = parse(logoUploadBody, req.body);
    return signUpload({ tenantId: req.tenant!.id, folder: 'branding', ...b });
  },
};

const domains = {
  async list(req: FastifyRequest) {
    const rows = await prisma.tenantDomain.findMany({
      where: { tenantId: req.tenant!.id, status: { not: 'disabled' } },
      orderBy: { createdAt: 'asc' },
    });
    return { appUrl: `${env.APP_URL}/${req.tenant!.slug}`, items: rows.map(presentDomain) };
  },

  async add(req: FastifyRequest, reply: FastifyReply) {
    const tenant = req.tenant!;
    const body = parse(domainBody, req.body);
    if (!(await planLimits(tenant.plan)).customDomain) throw planRequired('custom domains');
    try {
      const rows = await requestDomain(tenant.id, body.domain, { includeWww: body.includeWww, byUserId: req.user!.id });
      for (const r of rows) await audit({ ...actor(req), action: 'domain.request', entity: 'tenant_domain', entityId: r.id, after: r });
      return reply.status(201).send({ items: rows.map(presentDomain) });
    } catch (e) {
      throw toHttp(e);
    }
  },

  /** Manual "check now" (the poller also checks automatically). */
  async verify(req: FastifyRequest) {
    const { id } = parse(idParam, req.params);
    const d = await req.db!.tenantDomain.findUnique({ where: { id } });
    if (!d || d.status === 'disabled') throw Errors.notFound('Domain');
    const { allowed, retryAfter } = await hitLimit(`domain-check:${id}`, 1, 20);
    if (!allowed) throw Errors.tooMany('Please wait a few seconds before checking again', { retryAfter });
    const updated = await checkDomain(d.id);
    return { domain: presentDomain(updated!) };
  },

  async setPrimary(req: FastifyRequest) {
    const { id } = parse(idParam, req.params);
    const d = await req.db!.tenantDomain.findUnique({ where: { id } });
    if (!d || d.status === 'disabled') throw Errors.notFound('Domain');
    if (d.status !== 'active') throw new AppError(409, 'DOMAIN_NOT_ACTIVE', 'Only an active domain can be primary');
    await setPrimaryDomain(req.tenant!.id, id);
    await audit({ ...actor(req), action: 'domain.primary', entity: 'tenant_domain', entityId: id });
    return { ok: true };
  },

  /** Soft delete: status → disabled (site keeps working at APP_URL/<slug>). */
  async remove(req: FastifyRequest, reply: FastifyReply) {
    const { id } = parse(idParam, req.params);
    const d = await disableDomain(req.tenant!.id, id);
    if (!d) throw Errors.notFound('Domain');
    await audit({ ...actor(req), action: 'domain.remove', entity: 'tenant_domain', entityId: id });
    return reply.status(204).send();
  },
};

const settings = {
  async get(req: FastifyRequest) {
    const t = await prisma.tenant.findUniqueOrThrow({ where: { id: req.tenant!.id } });
    return {
      name: t.name,
      slug: t.slug,
      plan: t.plan,
      status: t.status,
      settings: readSettings(t.settingsJson),
      limits: await planLimits(t.plan),
    };
  },
  async patch(req: FastifyRequest) {
    const patch = parse(tenantSettingsSchema.partial().strict(), req.body);
    const t = await prisma.tenant.findUniqueOrThrow({ where: { id: req.tenant!.id } });
    const before = readSettings(t.settingsJson);
    const next = tenantSettingsSchema.parse({ ...before, ...patch });
    await prisma.tenant.update({ where: { id: t.id }, data: { settingsJson: next } });
    await audit({ ...actor(req), action: 'settings.update', entity: 'tenant', entityId: t.id, before, after: next });
    return { settings: next };
  },
};

export async function websiteRoutes(app: FastifyInstance) {
  app.get('/website', ownerGuard, website.get);
  app.patch('/website', ownerGuard, website.patch);
  app.post('/website/logo-upload-url', ownerGuard, website.logoUploadUrl);

  app.get('/domains', ownerGuard, domains.list);
  app.post('/domains', ownerGuard, domains.add);
  app.post('/domains/:id/verify', ownerGuard, domains.verify);
  app.post('/domains/:id/primary', ownerGuard, domains.setPrimary);
  app.delete('/domains/:id', ownerGuard, domains.remove);

  app.get('/settings', ownerGuard, settings.get);
  app.patch('/settings', ownerGuard, settings.patch);
}
