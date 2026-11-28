import type { FastifyInstance, FastifyRequest } from 'fastify';
import fp from 'fastify-plugin';
import type { InstituteKind, Plan } from '@prisma/client';
import { env } from '../config/env';
import { cache } from '../lib/cache';
import { prisma, tenantDb } from '../lib/prisma';
import { AppError, Errors } from '../lib/errors';

/**
 * Tenancy model
 *  - Main app host (classora.cygnatrix.com): tenant comes from the PATH,
 *    /api/v1/t/<slug>/... (pages live at /<slug>/...).
 *  - Custom domain (rahulclasses.in): tenant comes from the HOST, /api/v1/...
 *    Only domains in status verified/active resolve.
 *  - Anything else: no tenant.
 * Only ACTIVE (approved, not suspended) tenants resolve.
 */
export interface ResolvedTenant {
  id: string;
  slug: string;
  name: string;
  plan: Plan;
  /** individual teacher or coaching centre (only centres may add more teachers). */
  kind: InstituteKind;
  /** The account that owns the institute: full access, cannot be removed. */
  ownerUserId: string;
  /** How it was resolved; drives canonical URLs. */
  via: 'path' | 'domain';
}

type CachedTenant = Omit<ResolvedTenant, 'via'>;

const TTL = 300; // 5 minutes
const NEG_TTL = 30; // short negative cache: blunts floods without delaying new approvals much
// v2: entries also carry kind + ownerUserId (old-format entries are simply not read).
const hostKey = (h: string) => `tenant:v2:host:${h}`;
const slugKey = (s: string) => `tenant:v2:slug:${s}`;

export const normalizeHost = (raw: string | undefined) =>
  (raw ?? '').toLowerCase().trim().replace(/:\d+$/, '').replace(/\.$/, '');

export const isAppHost = (host: string) => env.APP_HOSTS.includes(normalizeHost(host));

const pick = (t: { id: string; slug: string; name: string; plan: Plan; kind: InstituteKind; ownerUserId: string }): CachedTenant => ({
  id: t.id,
  slug: t.slug,
  name: t.name,
  plan: t.plan,
  kind: t.kind,
  ownerUserId: t.ownerUserId,
});

async function cached(key: string, load: () => Promise<CachedTenant | null>) {
  const hit = await cache.get(key);
  if (hit !== null) return hit === 'null' ? null : (JSON.parse(hit) as CachedTenant);
  const t = await load();
  await cache.set(key, t ? JSON.stringify(t) : 'null', t ? TTL : NEG_TTL);
  return t;
}

export async function resolveTenantBySlug(slug: string): Promise<CachedTenant | null> {
  const s = slug.toLowerCase();
  if (!/^[a-z0-9-]{1,63}$/.test(s)) return null;
  return cached(slugKey(s), async () => {
    const t = await prisma.tenant.findFirst({ where: { slug: s, status: 'active' } });
    return t ? pick(t) : null;
  });
}

/** Custom domain → tenant. Returns null for the app host and unknown/unverified domains. */
export async function resolveTenantByHost(rawHost: string): Promise<CachedTenant | null> {
  const host = normalizeHost(rawHost);
  if (!host || isAppHost(host)) return null;
  return cached(hostKey(host), async () => {
    const d = await prisma.tenantDomain.findUnique({ where: { domain: host }, include: { tenant: true } });
    const serving = d && (d.status === 'active' || d.status === 'verified') && d.tenant.status === 'active';
    return serving ? pick(d.tenant) : null;
  });
}

/** If an old slug was renamed, the slug it now maps to. */
async function renamedSlug(slug: string) {
  const h = await prisma.tenantSlugHistory.findUnique({
    where: { slug: slug.toLowerCase() },
    include: { tenant: { select: { slug: true, status: true } } },
  });
  return h && h.tenant.status === 'active' ? h.tenant.slug : null;
}

/** Call after changing a tenant's slug, domains, name, plan or status. */
export async function invalidateTenantCache(opts: { slugs?: string[]; hosts?: string[] }) {
  await cache.del(
    ...(opts.slugs ?? []).map((s) => slugKey(s.toLowerCase())),
    ...(opts.hosts ?? []).map((h) => hostKey(normalizeHost(h))),
  );
}

export default fp(async (app: FastifyInstance) => {
  app.decorateRequest('tenant', null);
  app.decorateRequest('db', null);

  // Routing has already run, so path params (incl. :slug) are available here.
  app.addHook('onRequest', async (req) => {
    const slug = (req.params as { slug?: string } | undefined)?.slug;
    const host = normalizeHost(req.hostname);
    let t: CachedTenant | null = null;
    let via: ResolvedTenant['via'] = 'path';

    if (isAppHost(host)) {
      if (slug) {
        t = await resolveTenantBySlug(slug);
        if (!t) {
          const to = await renamedSlug(slug);
          if (to) {
            // Permanent redirect keeps old shared links working.
            throw new AppError(308, 'TENANT_MOVED', 'This institute has moved', { slug: to, location: req.url.replace(`/t/${slug}`, `/t/${to}`) });
          }
          throw new AppError(404, 'TENANT_NOT_FOUND', 'Institute not found');
        }
      }
    } else {
      t = await resolveTenantByHost(host);
      via = 'domain';
      // On a custom domain the path slug (if used) must match that domain's tenant.
      if (slug && (!t || t.slug !== slug.toLowerCase())) throw new AppError(404, 'TENANT_NOT_FOUND', 'Institute not found');
    }

    req.tenant = t ? { ...t, via } : null;
    req.db = t ? tenantDb(t.id) : null;
  });
});

/** preHandler: the route only makes sense in a tenant context. */
export async function requireTenant(req: FastifyRequest) {
  if (!req.tenant || !req.db) throw Errors.tenantRequired();
}

/** preHandler: only on the main app host (not on teachers' custom domains). */
export async function requireAppHost(req: FastifyRequest) {
  if (!isAppHost(req.hostname)) throw Errors.notFound('Route');
}
