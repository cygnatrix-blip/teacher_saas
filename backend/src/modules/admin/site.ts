/**
 * Website builder and enquiries (owner / staff).
 *
 *   GET  /admin/site            { draft, published, publishedAt, hasUnpublished }
 *   PUT  /admin/site/draft      save the editor's document (autosave); validated in full
 *   POST /admin/site/publish    draft → live site; brand colour and logo follow the theme
 *   POST /admin/site/discard    throw the draft away (back to the live site)
 *
 *   GET   /admin/enquiries       ?status=new|contacted|closed
 *   PATCH /admin/enquiries/:id   { status?, note? }
 */
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { Prisma } from '@prisma/client';
import { z } from 'zod';
import { prisma } from '../../lib/prisma';
import { parse } from '../../lib/validate';
import { AppError, Errors } from '../../lib/errors';
import { audit, actor } from '../../lib/audit';
import { pageQuery, paginated, skipTake } from '../../lib/pagination';
import { isSiteDoc, siteDocSchema, type SiteDoc } from '../../lib/site-doc';
import { allow, ctx, ownerGuard, refreshTenantCache } from './common';

const draftBody = z.object({ doc: z.unknown() });
const enquiryQuery = pageQuery.extend({ status: z.enum(['new', 'contacted', 'closed']).optional() });
const enquiryPatch = z.object({ status: z.enum(['new', 'contacted', 'closed']).optional(), note: z.string().trim().max(500).nullable().optional() }).strict();
const idParam = z.object({ id: z.string().uuid() });

/** Full validation with readable messages ("pages.0.sections.2.props.headline: …"). */
export function validateSiteDoc(raw: unknown): SiteDoc {
  const r = siteDocSchema.safeParse(raw);
  if (r.success) return r.data;
  const first = r.error.issues[0];
  throw new AppError(422, 'SITE_INVALID', first ? `${first.path.join('.') || 'site'}: ${first.message}` : 'The website could not be saved', {
    issues: r.error.issues.slice(0, 10).map((i) => ({ path: i.path.join('.'), message: i.message })),
  });
}

const siteFields = { siteJson: true, siteDraftJson: true, sitePublishedAt: true } as const;

const site = {
  async get(req: FastifyRequest) {
    const t = await prisma.tenant.findUniqueOrThrow({ where: { id: req.tenant!.id }, select: siteFields });
    const published = isSiteDoc(t.siteJson) ? t.siteJson : null;
    const draft = isSiteDoc(t.siteDraftJson) ? t.siteDraftJson : null;
    return {
      draft: draft ?? published,
      published,
      publishedAt: t.sitePublishedAt,
      hasUnpublished: Boolean(draft) && JSON.stringify(draft) !== JSON.stringify(published),
      /** Older free-form content, so the editor can start from it the first time. */
      legacy: published ? null : (t.siteJson ?? null),
    };
  },

  async saveDraft(req: FastifyRequest) {
    const doc = validateSiteDoc(parse(draftBody, req.body).doc);
    await prisma.tenant.update({ where: { id: req.tenant!.id }, data: { siteDraftJson: doc as unknown as Prisma.InputJsonValue } });
    return { ok: true };
  },

  async publish(req: FastifyRequest) {
    const t = await prisma.tenant.findUniqueOrThrow({ where: { id: req.tenant!.id }, select: siteFields });
    if (!isSiteDoc(t.siteDraftJson)) throw new AppError(409, 'NOTHING_TO_PUBLISH', 'Make a change in the editor first');
    const doc = validateSiteDoc(t.siteDraftJson); // re-check: rules may have changed since it was saved
    const now = new Date();
    await prisma.tenant.update({
      where: { id: req.tenant!.id },
      data: {
        siteJson: doc as unknown as Prisma.InputJsonValue,
        sitePublishedAt: now,
        // The portals use the brand colour and logo too.
        brandColor: doc.theme.primary,
        ...(doc.theme.logoUrl !== undefined ? { logoUrl: doc.theme.logoUrl || null } : {}),
      },
    });
    await refreshTenantCache(req.tenant!.id);
    await audit({ ...actor(req), action: 'site.publish', entity: 'tenant', entityId: req.tenant!.id, after: { pages: doc.pages.length } });
    return { publishedAt: now };
  },

  async discard(req: FastifyRequest) {
    await prisma.tenant.update({ where: { id: req.tenant!.id }, data: { siteDraftJson: Prisma.DbNull } });
    return { ok: true };
  },
};

const enquiries = {
  async list(req: FastifyRequest) {
    const { db } = ctx(req);
    const q = parse(enquiryQuery, req.query);
    const where = q.status ? { status: q.status } : {};
    const [items, total, counts] = await Promise.all([
      db.enquiry.findMany({ where, orderBy: { createdAt: 'desc' }, ...skipTake(q) }),
      db.enquiry.count({ where }),
      db.enquiry.groupBy({ by: ['status'], _count: { _all: true } }),
    ]);
    return { ...paginated(items, total, q), counts: Object.fromEntries(counts.map((c) => [c.status, c._count._all])) };
  },
  async patch(req: FastifyRequest) {
    const { db } = ctx(req);
    const { id } = parse(idParam, req.params);
    const b = parse(enquiryPatch, req.body);
    const e = await db.enquiry.findUnique({ where: { id } });
    if (!e) throw Errors.notFound('Enquiry');
    const u = await db.enquiry.update({ where: { id }, data: b });
    await audit({ ...actor(req), action: 'enquiry.update', entity: 'enquiry', entityId: id, after: b });
    return { enquiry: u };
  },
};

export async function siteRoutes(app: FastifyInstance) {
  app.get('/site', ownerGuard, site.get);
  app.put('/site/draft', { ...ownerGuard, bodyLimit: 2_000_000 }, site.saveDraft);
  app.post('/site/publish', ownerGuard, site.publish);
  app.post('/site/discard', ownerGuard, site.discard);

  const view = allow('students.view', 'students.manage');
  app.get('/enquiries', view, enquiries.list);
  app.patch('/enquiries/:id', allow('students.manage'), enquiries.patch);
}
