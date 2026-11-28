import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { addMember, auth, createBatch, createTenant, createUser, enroll, makeApp, prisma, randomPhone, tokenFor } from './helpers';
import { loggedEmails } from '../src/lib/email/mailer';
import { decryptSecret } from '../src/lib/secret-box';
import { processEmailOutbox } from '../src/services/email.service';
import { notify } from '../src/services/notify.service';

const APP = 'classora.cygnatrix.com';
const uniq = () => Math.random().toString(36).slice(2, 8);
const mailTo = (to: string) => loggedEmails.filter((m) => m.to === to.toLowerCase());

/** Delivery runs in the background right after the request: wait for it. */
async function waitForMail(to: string, n = 1) {
  for (let i = 0; i < 50; i++) {
    if (mailTo(to).length >= n) return mailTo(to);
    await new Promise((r) => setTimeout(r, 40));
  }
  return mailTo(to);
}

describe('platform email (Classora → teachers / institutes)', () => {
  let app: FastifyInstance;
  beforeAll(async () => {
    app = await makeApp();
  });
  afterAll(() => app.close());

  it('application received (owner + platform admins), approved, rejected', async () => {
    const adminEmail = `admin-${uniq()}@classora.test`;
    const admin = await prisma.user.create({ data: { phone: randomPhone(), name: 'Admin', email: adminEmail, isPlatformAdmin: true } });
    const owner = await createUser('Owner');
    const ownerEmail = `owner-${uniq()}@mail.test`;
    const slug = `mail-${uniq()}`;
    const r = await app.inject({
      method: 'POST', url: '/api/v1/teacher-signup', headers: auth(tokenFor(owner.id), APP),
      payload: { instituteName: 'Mail Test Coaching', slug, kind: 'coaching_center', contactEmail: ownerEmail },
    });
    expect(r.statusCode, r.body).toBe(201);

    const [received] = await waitForMail(ownerEmail);
    expect(received).toMatchObject({ via: 'platform', from: '"Classora" <platform@classora.test>', subject: expect.stringContaining('Mail Test Coaching') });
    expect(received.text).toContain(slug);
    expect((await waitForMail(adminEmail))[0].subject).toContain('New application');

    const id = r.json().application.id;
    await app.inject({ method: 'POST', url: `/api/v1/platform/tenants/${id}/approve`, headers: auth(tokenFor(admin.id, true), APP) });
    const mails = await waitForMail(ownerEmail, 2);
    expect(mails[1].subject).toContain('approved');
    expect(mails[1].html).toContain(`/${slug}/admin`);

    // Approving twice can't happen, but the email is also de-duplicated.
    await notify.approved(id);
    await processEmailOutbox();
    expect(mailTo(ownerEmail)).toHaveLength(2);
  });

  it('rejection email carries the reason', async () => {
    const admin = await createUser('Admin2');
    const owner = await createUser('Owner2');
    const ownerEmail = `rej-${uniq()}@mail.test`;
    const r = await app.inject({
      method: 'POST', url: '/api/v1/teacher-signup', headers: auth(tokenFor(owner.id), APP),
      payload: { instituteName: 'Rejected Tutors', slug: `rej-${uniq()}`, contactEmail: ownerEmail },
    });
    await app.inject({
      method: 'POST', url: `/api/v1/platform/tenants/${r.json().application.id}/reject`, headers: auth(tokenFor(admin.id, true), APP),
      payload: { reason: 'Registration proof is unreadable' },
    });
    const mails = await waitForMail(ownerEmail, 2);
    expect(mails.map((m) => m.subject)).toEqual([expect.stringContaining('received'), expect.stringContaining('About your application')]);
    expect(mails[1].text).toContain('Registration proof is unreadable');
  });
});

describe('institute email (institute’s own SMTP → its students and staff)', () => {
  let app: FastifyInstance;
  let T: Awaited<ReturnType<typeof createTenant>>;
  let batchId: string;
  const call = (token: string, method: 'GET' | 'PUT' | 'POST' | 'DELETE', url: string, payload?: unknown) =>
    app.inject({ method, url: `/api/v1${url}`, headers: auth(token, T.host), ...(payload !== undefined ? { payload: payload as object } : {}) });
  const smtp = { host: 'smtp.zoho.in', port: 465, secure: true, username: 'office@sharma.in', fromName: 'Sharma Classes', fromEmail: 'office@sharma.in' };

  beforeAll(async () => {
    app = await makeApp();
    T = await createTenant('pro');
    await prisma.tenant.update({ where: { id: T.tenant.id }, data: { kind: 'coaching_center' } });
    batchId = (await createBatch(T.tenant.id)).id;
  });
  afterAll(() => app.close());

  async function studentWithEmail() {
    const email = `stu-${uniq()}@mail.test`;
    const u = await prisma.user.create({ data: { phone: randomPhone(), name: 'Student', email } });
    const m = await addMember(T.tenant.id, u.id);
    await enroll(T.tenant.id, batchId, m.id);
    return email;
  }
  async function publishExam() {
    const now = Date.now();
    const id = (await call(T.token, 'POST', '/admin/exams', {
      title: `Quiz ${uniq()}`, durationMinutes: 10, batchIds: [batchId],
      startsAt: new Date(now).toISOString(), endsAt: new Date(now + 3600_000).toISOString(),
    })).json().exam.id;
    await call(T.token, 'POST', `/admin/exams/${id}/questions`, { type: 'true_false', text: 'x', marks: 1, correct: true });
    expect((await call(T.token, 'POST', `/admin/exams/${id}/publish`)).statusCode).toBe(200);
    return id as string;
  }

  it('without the institute’s own email, students get nothing (never from Classora)', async () => {
    const email = await studentWithEmail();
    await publishExam();
    await new Promise((r) => setTimeout(r, 200));
    expect(mailTo(email)).toHaveLength(0);
    expect(await prisma.emailOutbox.count({ where: { toEmail: email } })).toBe(0);
  });

  it('owner saves SMTP: password encrypted, never returned; validation; owner only', async () => {
    expect((await call(T.token, 'GET', '/admin/email-settings')).json()).toMatchObject({ settings: { configured: false } });
    expect((await call(T.token, 'PUT', '/admin/email-settings', smtp)).json().code).toBe('PASSWORD_REQUIRED');
    expect((await call(T.token, 'PUT', '/admin/email-settings', { ...smtp, host: '127.0.0.1', password: 'x' })).json().code).toBe('SMTP_HOST_NOT_ALLOWED');
    expect((await call(T.token, 'PUT', '/admin/email-settings', { ...smtp, port: 6379, password: 'x' })).json().code).toBe('SMTP_PORT_NOT_ALLOWED');

    const saved = await call(T.token, 'PUT', '/admin/email-settings', { ...smtp, password: 'zoho-app-pass' });
    expect(saved.statusCode, saved.body).toBe(200);
    const body = saved.json().settings;
    expect(body).toMatchObject({ configured: true, hasPassword: true, host: 'smtp.zoho.in' });
    expect(JSON.stringify(saved.json())).not.toContain('zoho-app-pass');
    const row = await prisma.tenantEmailSettings.findUniqueOrThrow({ where: { tenantId: T.tenant.id } });
    expect(row.passwordEnc).not.toContain('zoho-app-pass');
    expect(decryptSecret(row.passwordEnc)).toBe('zoho-app-pass');
    // Saving again without a password keeps the old one.
    await call(T.token, 'PUT', '/admin/email-settings', { ...smtp, fromName: 'Sharma Classes Kolkata' });
    expect(decryptSecret((await prisma.tenantEmailSettings.findUniqueOrThrow({ where: { tenantId: T.tenant.id } })).passwordEnc)).toBe('zoho-app-pass');
    const audits = await prisma.auditLog.findMany({ where: { entity: 'tenant_email_settings', entityId: row.id } });
    expect(JSON.stringify(audits)).not.toContain('zoho-app-pass');

    // A teacher (not the owner) can't see or change it.
    const tEmail = `t-${uniq()}@mail.test`;
    await call(T.token, 'POST', '/admin/staff', { email: tEmail, name: 'Teacher', role: 'teacher', allBatches: true });
    const teacher = await prisma.user.findUniqueOrThrow({ where: { email: tEmail } });
    expect((await call(tokenFor(teacher.id), 'GET', '/admin/email-settings')).statusCode).toBe(403);
  });

  it('test email goes through the institute’s SMTP, from its address', async () => {
    const to = `owner-${uniq()}@mail.test`;
    const r = await call(T.token, 'POST', '/admin/email-settings/test', { to });
    expect(r.statusCode, r.body).toBe(200);
    expect(mailTo(to)[0]).toMatchObject({ via: 'tenant', smtpHost: 'smtp.zoho.in', from: '"Sharma Classes Kolkata" <office@sharma.in>' });
    expect((await call(T.token, 'GET', '/admin/email-settings')).json().settings.lastTestOk).toBe(true);
  });

  it('students and staff get institute emails once configured', async () => {
    const email = await studentWithEmail();
    const examId = await publishExam();
    const [m] = await waitForMail(email);
    expect(m).toMatchObject({ via: 'tenant', smtpHost: 'smtp.zoho.in', from: expect.stringContaining('office@sharma.in') });
    expect(m.subject).toContain('New exam');
    // Re-notifying is de-duplicated.
    await notify.examPublished(T.tenant.id, examId);
    await processEmailOutbox();
    expect(mailTo(email)).toHaveLength(1);

    // New staff member with an email gets a welcome from the institute.
    const staffEmail = `staff-${uniq()}@mail.test`;
    await call(T.token, 'POST', '/admin/staff', { phone: randomPhone(), name: 'Setter', email: staffEmail, role: 'staff', permissions: ['questions.manage'] });
    const [welcome] = await waitForMail(staffEmail);
    expect(welcome).toMatchObject({ via: 'tenant', subject: expect.stringContaining('added to') });
  });

  it('turned off → nothing is sent; queued emails are skipped, not sent by Classora', async () => {
    await call(T.token, 'PUT', '/admin/email-settings', { ...smtp, fromName: 'Sharma', enabled: false });
    const email = await studentWithEmail();
    await publishExam();
    await new Promise((r) => setTimeout(r, 200));
    expect(mailTo(email)).toHaveLength(0);

    // An email queued while it was on, then turned off before delivery, is skipped.
    const row = await prisma.emailOutbox.create({
      data: { tenantId: T.tenant.id, transport: 'tenant', toEmail: `late-${uniq()}@mail.test`, subject: 's', html: 'h', text: 't', template: 'test' },
    });
    await processEmailOutbox();
    expect((await prisma.emailOutbox.findUniqueOrThrow({ where: { id: row.id } })).status).toBe('skipped');
    expect(mailTo(row.toEmail)).toHaveLength(0);
  });
});
