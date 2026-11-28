import { env } from '../config/env';
import { prisma } from './prisma';
import { invalidateTenantCache } from '../plugins/tenant';

/** Canonical public URL: the primary active custom domain, else APP_URL/<slug>. */
export function tenantUrl(t: { slug: string; domains?: { domain: string; isPrimary: boolean; status: string }[] }) {
  const primary = t.domains?.find((d) => d.isPrimary && d.status === 'active');
  return primary ? `https://${primary.domain}` : `${env.APP_URL}/${t.slug}`;
}

/** Prisma select fragment for tenantUrl(). */
export const primaryDomainSelect = {
  where: { isPrimary: true, status: 'active' as const },
  select: { domain: true, isPrimary: true, status: true },
};

/** Public base URL of a tenant (custom domain if active, else APP_URL/<slug>). For links in emails. */
export async function tenantBaseUrl(tenantId: string) {
  const t = await prisma.tenant.findUnique({ where: { id: tenantId }, select: { slug: true, domains: primaryDomainSelect } });
  return t ? tenantUrl(t) : env.APP_URL;
}

/** Drop every cache entry that can resolve to this tenant (slug, old slugs, domains). */
export async function refreshTenantCache(tenantId: string, extraSlugs: string[] = []) {
  const t = await prisma.tenant.findUnique({
    where: { id: tenantId },
    select: { slug: true, domains: { select: { domain: true } }, slugHistory: { select: { slug: true } } },
  });
  if (!t) return;
  await invalidateTenantCache({
    slugs: [t.slug, ...t.slugHistory.map((h) => h.slug), ...extraSlugs],
    hosts: t.domains.map((d) => d.domain),
  });
}
