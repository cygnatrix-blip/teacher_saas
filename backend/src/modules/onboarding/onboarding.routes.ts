import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { Prisma } from '@prisma/client';
import { z } from 'zod';
import { env } from '../../config/env';
import { prisma, isUniqueViolation } from '../../lib/prisma';
import { AppError, Errors } from '../../lib/errors';
import { parse } from '../../lib/validate';
import { audit, actor } from '../../lib/audit';
import { hitLimit } from '../../lib/cache';
import { idParam } from '../../lib/pagination';
import { normalizeSlug, slugProblem, slugSchema } from '../../lib/slug';
import { tenantUrl } from '../../lib/tenant-url';
import { phoneSchema } from '../../lib/phone';
import { authenticate } from '../../plugins/auth';
import { invalidateTenantCache, requireAppHost } from '../../plugins/tenant';
import { notify } from '../../services/notify.service';

/**
 * Teacher onboarding (main app host only):
 *   apply → tenant.status = pending → platform admin approves → active → live at APP_URL/<slug>
 */
const applicationBody = z.object({
  instituteName: z.string().trim().min(2).max(160),
  /** individual teacher, or a coaching centre (can add more teachers after approval) */
  kind: z.enum(['individual', 'coaching_center']).default('individual'),
  slug: slugSchema,
  subject: z.string().trim().max(160).optional(),
  city: z.string().trim().max(100).optional(),
  experienceYears: z.number().int().min(0).max(60).optional(),
  about: z.string().trim().max(2000).optional(),
  contactEmail: z.string().trim().toLowerCase().email().max(191).optional(),
  /** Institute contact number (shown on the website). Not a sign-in number. */
  contactPhone: phoneSchema.optional(),
});
const slugQuery = z.object({ slug: z.string().trim().min(1).max(80) });

export async function isSlugTaken(slug: string, exceptTenantId?: string) {
  const [t, h] = await Promise.all([
    prisma.tenant.findUnique({ where: { slug }, select: { id: true } }),
    prisma.tenantSlugHistory.findUnique({ where: { slug }, select: { tenantId: true } }),
  ]);
  return Boolean((t && t.id !== exceptTenantId) || (h && h.tenantId !== exceptTenantId));
}

async function suggestions(base: string) {
  const out: string[] = [];
  for (const s of [`${base}-classes`, `${base}-academy`, `${base}-tutorials`, `${base}-${Math.floor(10 + Math.random() * 89)}`]) {
    const n = normalizeSlug(s);
    if (!slugProblem(n) && !(await isSlugTaken(n))) out.push(n);
    if (out.length === 3) break;
  }
  return out;
}

const present = (t: {
  id: string; name: string; slug: string; status: string; kind: string; rejectionReason: string | null; createdAt: Date; approvedAt: Date | null;
  domains?: { domain: string; isPrimary: boolean; status: string }[];
}) => ({
  id: t.id,
  name: t.name,
  slug: t.slug,
  status: t.status,
  kind: t.kind,
  rejectionReason: t.status === 'rejected' ? t.rejectionReason : null,
  submittedAt: t.createdAt,
  approvedAt: t.approvedAt,
  url: t.status === 'active' ? tenantUrl(t) : null,
  reservedUrl: `${env.APP_URL}/${t.slug}`,
});

const onboarding = {
  /** Live availability check for the signup form. */
  async slugAvailable(req: FastifyRequest) {
    const { allowed } = await hitLimit(`slug-check:${req.ip}`, 60, 60);
    if (!allowed) throw Errors.tooMany();
    const { slug: raw } = parse(slugQuery, req.query);
    const slug = normalizeSlug(raw);
    const problem = slugProblem(slug);
    if (problem) return { slug, available: false, reason: problem, suggestions: slug.length >= 2 ? await suggestions(slug.slice(0, 30)) : [] };
    const taken = await isSlugTaken(slug);
    return { slug, available: !taken, reason: taken ? 'Already taken' : null, url: `${env.APP_URL}/${slug}`, suggestions: taken ? await suggestions(slug.slice(0, 30)) : [] };
  },

  async apply(req: FastifyRequest, reply: FastifyReply) {
    const userId = req.user!.id;
    const b = parse(applicationBody, req.body);
    const { allowed } = await hitLimit(`apply:${userId}`, 5, 3600);
    if (!allowed) throw Errors.tooMany('Too many applications. Try again later.');

    const owned = await prisma.tenant.count({ where: { ownerUserId: userId, status: { in: ['pending', 'active', 'suspended'] } } });
    if (owned >= env.MAX_TENANTS_PER_USER) {
      throw new AppError(409, 'APPLICATION_EXISTS', 'You already have an institute or a pending application');
    }
    if (await isSlugTaken(b.slug)) {
      throw new AppError(409, 'SLUG_TAKEN', 'This link is already taken', { suggestions: await suggestions(b.slug.slice(0, 30)) });
    }
    const user = await prisma.user.findUniqueOrThrow({ where: { id: userId } });
    if (!user.phone && !b.contactPhone) throw new AppError(400, 'CONTACT_PHONE_REQUIRED', 'Enter a contact mobile number for your institute');

    try {
      const tenant = await prisma.$transaction(async (tx) => {
        const t = await tx.tenant.create({
          data: {
            ownerUserId: userId,
            name: b.instituteName,
            slug: b.slug,
            kind: b.kind,
            status: 'pending',
            plan: 'free',
            subject: b.subject,
            bio: b.about,
            address: b.city,
            contactPhone: b.contactPhone ?? user.phone,
            contactEmail: b.contactEmail ?? user.email,
            applicationJson: b as Prisma.InputJsonValue,
          },
        });
        // Owner membership exists from day one; the tenant only resolves once approved.
        await tx.membership.create({
          data: { tenantId: t.id, userId, role: 'teacher', status: 'active', joinedAt: new Date(), displayName: user.name || null },
        });
        // Fill missing profile fields; never overwrite, never steal another account's email.
        const emailFree = b.contactEmail && !user.email && !(await tx.user.findUnique({ where: { email: b.contactEmail } }));
        if (!user.name || emailFree) {
          await tx.user.update({
            where: { id: userId },
            data: { ...(!user.name ? { name: b.instituteName } : {}), ...(emailFree ? { email: b.contactEmail } : {}) },
          });
        }
        return t;
      });
      await audit({ ...actor(req), tenantId: tenant.id, action: 'tenant.apply', entity: 'tenant', entityId: tenant.id, after: tenant });
      await invalidateTenantCache({ slugs: [tenant.slug] });
      void notify.applicationReceived(tenant.id); // email: applicant + platform admins
      return reply.status(201).send({ application: present(tenant) });
    } catch (e) {
      if (isUniqueViolation(e)) throw new AppError(409, 'SLUG_TAKEN', 'This link was just taken. Try another.');
      throw e;
    }
  },

  async mine(req: FastifyRequest) {
    const rows = await prisma.tenant.findMany({
      where: { ownerUserId: req.user!.id },
      orderBy: { createdAt: 'desc' },
      include: { domains: { where: { isPrimary: true, status: 'active' }, select: { domain: true, isPrimary: true, status: true } } },
    });
    return { items: rows.map(present) };
  },

  /** Edit a pending application, or fix and resubmit a rejected one. */
  async update(req: FastifyRequest) {
    const { id } = parse(idParam, req.params);
    const b = parse(applicationBody.partial(), req.body);
    const t = await prisma.tenant.findFirst({ where: { id, ownerUserId: req.user!.id } });
    if (!t) throw Errors.notFound('Application');
    if (t.status !== 'pending' && t.status !== 'rejected') throw new AppError(409, 'NOT_EDITABLE', `Application is ${t.status}`);
    if (b.slug && b.slug !== t.slug && (await isSlugTaken(b.slug, t.id))) throw new AppError(409, 'SLUG_TAKEN', 'This link is already taken');
    if (t.status === 'rejected') {
      const owned = await prisma.tenant.count({ where: { ownerUserId: req.user!.id, status: { in: ['pending', 'active', 'suspended'] } } });
      if (owned >= env.MAX_TENANTS_PER_USER) throw new AppError(409, 'APPLICATION_EXISTS', 'You already have an active application');
    }
    const u = await prisma.tenant.update({
      where: { id },
      data: {
        name: b.instituteName,
        slug: b.slug,
        kind: b.kind,
        subject: b.subject,
        bio: b.about,
        address: b.city,
        contactEmail: b.contactEmail,
        contactPhone: b.contactPhone,
        status: 'pending',
        rejectionReason: null,
        applicationJson: { ...((t.applicationJson as object) ?? {}), ...b } as Prisma.InputJsonValue,
      },
    });
    await audit({ ...actor(req), tenantId: id, action: t.status === 'rejected' ? 'tenant.resubmit' : 'tenant.application_update', entity: 'tenant', entityId: id, before: t, after: u });
    if (t.status === 'rejected') void notify.applicationReceived(id, { resubmitted: true });
    return { application: present(u) };
  },
};

export async function onboardingRoutes(app: FastifyInstance) {
  app.addHook('preHandler', requireAppHost);
  app.get('/slug-available', onboarding.slugAvailable);
  app.post('/', { preHandler: [authenticate] }, onboarding.apply);
  app.get('/applications', { preHandler: [authenticate] }, onboarding.mine);
  app.patch('/applications/:id', { preHandler: [authenticate] }, onboarding.update);
}
