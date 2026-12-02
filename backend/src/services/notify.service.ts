/**
 * Who gets which email. Called after the business action has succeeded; a
 * notification problem is logged and never undoes or fails the action.
 *
 *   Platform sender (Classora SMTP)      → teacher / institute owner about their application
 *   Tenant sender   (institute's SMTP)   → that institute's staff and students
 *
 * Reads use the base client with an explicit tenantId filter (these run outside a
 * request's tenant context, e.g. from the platform console).
 */
import { env } from '../config/env';
import { prisma } from '../lib/prisma';
import { formatIST } from '../lib/time';
import { tenantBaseUrl } from '../lib/tenant-url';
import { platformEmails, tenantEmails } from '../lib/email/templates';
import { enqueueEmail, enqueueEmails, tenantEmailEnabled } from './email.service';

/** The exam's real security rules, in one sentence for students. */
function examRules(e: { requireFullscreen: boolean; maxAwaySeconds: number | null; blockCopy: boolean }) {
  const where = e.requireFullscreen ? 'stay on the exam screen in full screen' : 'stay on the exam screen';
  const limit = e.maxAwaySeconds != null ? ` Leaving it for more than ${e.maxAwaySeconds} seconds ends your exam.` : ' Your teacher can see if you leave it.';
  return `Once you start, ${where} until you submit.${limit}${e.blockCopy ? ' Copy and paste are turned off.' : ''}`;
}

const kindLabel = (k: string) => (k === 'coaching_center' ? 'coaching centre' : 'individual teacher');

async function safely(what: string, fn: () => Promise<unknown>) {
  try {
    await fn();
  } catch (e) {
    console.error(`[notify] ${what} failed: ${(e as Error).message}`);
  }
}

async function applicant(tenantId: string) {
  return prisma.tenant.findUnique({
    where: { id: tenantId },
    select: { id: true, name: true, slug: true, kind: true, contactEmail: true, contactPhone: true, owner: { select: { name: true, email: true, phone: true } } },
  });
}

export const notify = {
  // ── Platform → applicant ──
  applicationReceived: (tenantId: string, opts: { resubmitted?: boolean } = {}) =>
    safely('applicationReceived', async () => {
      const t = await applicant(tenantId);
      if (!t) return;
      const to = t.contactEmail ?? t.owner.email;
      await enqueueEmail({
        tenantId: t.id, transport: 'platform', to, toName: t.owner.name, template: 'tenant.applied',
        email: platformEmails.applicationReceived({ name: t.owner.name, institute: t.name, kind: kindLabel(t.kind), reservedUrl: `${env.APP_URL}/${t.slug}` }),
      });
      // Tell every platform admin who has an email address.
      const admins = await prisma.user.findMany({ where: { isPlatformAdmin: true, email: { not: null } }, select: { email: true, name: true } });
      await enqueueEmails(
        admins.map((a) => ({
          tenantId: t.id, transport: 'platform' as const, to: a.email, toName: a.name, template: opts.resubmitted ? 'admin.resubmitted' : 'admin.new_application',
          email: platformEmails.newApplicationForAdmin({ institute: t.name, kind: kindLabel(t.kind), owner: t.owner.name, phone: t.owner.phone ?? t.contactPhone ?? '—', consoleUrl: `${env.APP_URL}/platform/approvals` }),
        })),
      );
    }),

  /** Platform admins: a custom domain's DNS is right and it must be added in the hosting panel. */
  domainNeedsParking: (domainId: string) =>
    safely('domainNeedsParking', async () => {
      const d = await prisma.tenantDomain.findUnique({ where: { id: domainId }, include: { tenant: { select: { id: true, name: true } } } });
      if (!d) return;
      const admins = await prisma.user.findMany({ where: { isPlatformAdmin: true, email: { not: null } }, select: { email: true, name: true } });
      await enqueueEmails(
        admins.map((a) => ({
          tenantId: d.tenant.id, transport: 'platform' as const, to: a.email, toName: a.name, template: 'admin.domain_parking',
          dedupeKey: `admin.domain_parking:${d.id}:${d.verificationToken}:${a.email}`,
          email: platformEmails.domainNeedsParking({ domain: d.domain, institute: d.tenant.name, appHost: env.APP_HOST, consoleUrl: `${env.APP_URL}/platform/domains` }),
        })),
      );
    }),

  approved: (tenantId: string) =>
    safely('approved', async () => {
      const t = await applicant(tenantId);
      if (!t) return;
      const url = await tenantBaseUrl(t.id);
      await enqueueEmail({
        tenantId: t.id, transport: 'platform', to: t.contactEmail ?? t.owner.email, toName: t.owner.name, template: 'tenant.approved',
        dedupeKey: `tenant.approved:${t.id}`,
        email: platformEmails.approved({ name: t.owner.name, institute: t.name, url, adminUrl: `${url}/admin` }),
      });
    }),

  rejected: (tenantId: string, reason: string) =>
    safely('rejected', async () => {
      const t = await applicant(tenantId);
      if (!t) return;
      await enqueueEmail({
        tenantId: t.id, transport: 'platform', to: t.contactEmail ?? t.owner.email, toName: t.owner.name, template: 'tenant.rejected',
        email: platformEmails.rejected({ name: t.owner.name, institute: t.name, reason, fixUrl: `${env.APP_URL}/teacher-signup` }),
      });
    }),

  // ── Institute → its people (only if the institute set up its own email) ──
  staffAdded: (tenantId: string, membershipId: string) =>
    safely('staffAdded', async () => {
      if (!(await tenantEmailEnabled(tenantId))) return;
      const m = await prisma.membership.findFirst({
        where: { id: membershipId, tenantId },
        select: { title: true, role: true, user: { select: { name: true, email: true } }, tenant: { select: { name: true } } },
      });
      if (!m) return;
      await enqueueEmail({
        tenantId, transport: 'tenant', to: m.user.email, toName: m.user.name, template: 'staff.added',
        dedupeKey: `staff.added:${membershipId}:${m.user.email}`,
        email: tenantEmails.staffAdded({ institute: m.tenant.name, name: m.user.name, title: m.title || (m.role === 'teacher' ? 'Teacher' : 'Staff'), loginUrl: `${env.APP_URL}/platform/login` }),
      });
    }),

  /** Institute (owner + contact email): a website enquiry arrived. Institute's own SMTP only. */
  newEnquiry: (tenantId: string, enquiryId: string) =>
    safely('newEnquiry', async () => {
      if (!(await tenantEmailEnabled(tenantId))) return;
      const e = await prisma.enquiry.findFirst({ where: { id: enquiryId, tenantId }, include: { tenant: { select: { name: true, contactEmail: true, owner: { select: { email: true, name: true } } } } } });
      if (!e) return;
      const details = [e.studentClass && `Class: ${e.studentClass}`, e.interest && `Interested in: ${e.interest}`, e.message && `Message: ${e.message}`].filter((x): x is string => Boolean(x));
      const to = [...new Set([e.tenant.owner.email, e.tenant.contactEmail].filter((x): x is string => Boolean(x)))];
      const adminUrl = `${await tenantBaseUrl(tenantId)}/admin/enquiries`;
      await enqueueEmails(
        to.map((addr) => ({
          tenantId, transport: 'tenant' as const, to: addr, toName: e.tenant.owner.name, template: 'tenant.enquiry',
          dedupeKey: `tenant.enquiry:${e.id}:${addr}`,
          email: tenantEmails.newEnquiry({ institute: e.tenant.name, name: e.name, phone: e.phone, email: e.email, details, adminUrl }),
        })),
      );
    }),

  studentApproved: (tenantId: string, membershipId: string) =>
    safely('studentApproved', async () => {
      if (!(await tenantEmailEnabled(tenantId))) return;
      const m = await prisma.membership.findFirst({
        where: { id: membershipId, tenantId, role: 'student' },
        select: { displayName: true, user: { select: { name: true, email: true } }, tenant: { select: { name: true } } },
      });
      if (!m) return;
      await enqueueEmail({
        tenantId, transport: 'tenant', to: m.user.email, toName: m.displayName || m.user.name, template: 'student.approved',
        dedupeKey: `student.approved:${membershipId}`,
        email: tenantEmails.studentApproved({ institute: m.tenant.name, name: m.displayName || m.user.name, appUrl: `${await tenantBaseUrl(tenantId)}/app` }),
      });
    }),

  examPublished: (tenantId: string, examId: string) =>
    safely('examPublished', async () => {
      if (!(await tenantEmailEnabled(tenantId))) return;
      const exam = await prisma.exam.findFirst({ where: { id: examId, tenantId }, include: { batches: true, tenant: { select: { name: true } } } });
      if (!exam) return;
      const students = await prisma.batchStudent.findMany({
        where: { tenantId, batchId: { in: exam.batches.map((b) => b.batchId) }, leftAt: null, membership: { status: 'active', role: 'student' } },
        select: { membershipId: true, membership: { select: { displayName: true, user: { select: { name: true, email: true } } } } },
      });
      const base = await tenantBaseUrl(tenantId);
      const seen = new Set<string>();
      await enqueueEmails(
        students
          .filter((s) => s.membership.user.email && !seen.has(s.membershipId) && seen.add(s.membershipId))
          .map((s) => ({
            tenantId, transport: 'tenant' as const, to: s.membership.user.email, toName: s.membership.displayName || s.membership.user.name,
            template: 'exam.published', dedupeKey: `exam.published:${examId}:${s.membershipId}`,
            email: tenantEmails.examPublished({
              institute: exam.tenant.name, name: s.membership.displayName || s.membership.user.name, exam: exam.title,
              opens: formatIST(exam.startsAt), closes: formatIST(exam.endsAt), minutes: exam.durationMinutes, url: `${base}/app/exams`,
              rules: examRules(exam),
            }),
          })),
      );
    }),

  resultsReleased: (tenantId: string, examId: string) =>
    safely('resultsReleased', async () => {
      if (!(await tenantEmailEnabled(tenantId))) return;
      const exam = await prisma.exam.findFirst({ where: { id: examId, tenantId }, include: { tenant: { select: { name: true } } } });
      if (!exam) return;
      const attempts = await prisma.examAttempt.findMany({
        where: { tenantId, examId, status: { not: 'in_progress' } },
        distinct: ['membershipId'],
        select: { membershipId: true, membership: { select: { displayName: true, user: { select: { name: true, email: true } } } } },
      });
      const base = await tenantBaseUrl(tenantId);
      await enqueueEmails(
        attempts.map((a) => ({
          tenantId, transport: 'tenant' as const, to: a.membership.user.email, toName: a.membership.displayName || a.membership.user.name,
          template: 'exam.results', dedupeKey: `exam.results:${examId}:${a.membershipId}`,
          email: tenantEmails.resultsReleased({ institute: exam.tenant.name, name: a.membership.displayName || a.membership.user.name, exam: exam.title, url: `${base}/app/exams/${examId}/result` }),
        })),
      );
    }),
};
