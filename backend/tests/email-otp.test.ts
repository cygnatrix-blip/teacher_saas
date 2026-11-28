import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { addMember, auth, createBatch, createTenant, enroll, makeApp, prisma, randomIp, randomPhone } from './helpers';
import { loggedEmails } from '../src/lib/email/mailer';

const APP = 'classora.cygnatrix.com';
const uniq = () => Math.random().toString(36).slice(2, 8);
const lastCode = (email: string) => {
  const m = [...loggedEmails].reverse().find((x) => x.to === email);
  return m?.subject.match(/\d{6}/)?.[0] ?? '';
};

describe('teacher / institute sign-up with an emailed code (no phone verification)', () => {
  let app: FastifyInstance;
  const post = (url: string, payload: object, headers: Record<string, string> = {}) =>
    app.inject({ method: 'POST', url: `/api/v1${url}`, headers: { host: APP, 'x-forwarded-for': randomIp(), ...headers }, payload });

  beforeAll(async () => {
    app = await makeApp();
  });
  afterAll(() => app.close());

  it('code is emailed from Classora; wrong code fails; right code creates an email-only account', async () => {
    const email = `teacher-${uniq()}@mail.test`;
    const r = await post('/auth/email-otp/request', { email: email.toUpperCase() });
    expect(r.statusCode).toBe(200);
    const mail = loggedEmails.find((m) => m.to === email)!;
    expect(mail).toMatchObject({ via: 'platform', from: '"Classora" <platform@classora.test>' });
    expect(mail.text).toContain('expires in 10 minutes');

    const wrong = await post('/auth/email-otp/verify', { email, otp: '000000' === lastCode(email) ? '111111' : '000000' });
    expect(wrong.json()).toMatchObject({ code: 'OTP_INVALID', details: { attemptsLeft: 4 } });

    const ok = await post('/auth/email-otp/verify', { email, otp: lastCode(email), name: 'Ravi Kumar' });
    expect(ok.statusCode).toBe(201);
    expect(ok.json().user).toMatchObject({ email, phone: null, name: 'Ravi Kumar' });
    const user = await prisma.user.findUniqueOrThrow({ where: { email } });
    expect(user.emailVerifiedAt).not.toBeNull();
    // The code is single-use.
    expect((await post('/auth/email-otp/verify', { email, otp: lastCode(email) })).json().code).toBe('OTP_EXPIRED');
  });

  it('full sign-up: email code → password → application (contact number stored, not a login number)', async () => {
    const email = `centre-${uniq()}@mail.test`;
    await post('/auth/email-otp/request', { email });
    const v = await post('/auth/email-otp/verify', { email, otp: lastCode(email), name: 'Anita Sen' });
    const token = v.json().tokens.accessToken as string;
    const auth = { authorization: `Bearer ${token}` };

    expect((await post('/auth/password', { newPassword: 'Centre@2026' }, auth)).statusCode).toBe(200);
    const slug = `centre-${uniq()}`;
    // No contact number → asked for one (the account has no phone).
    expect((await post('/teacher-signup', { instituteName: 'Sen Academy', slug, kind: 'coaching_center' }, auth)).json().code).toBe('CONTACT_PHONE_REQUIRED');
    const phone = randomPhone();
    const app2 = await post('/teacher-signup', { instituteName: 'Sen Academy', slug, kind: 'coaching_center', contactEmail: email, contactPhone: phone }, auth);
    expect(app2.statusCode, app2.body).toBe(201);
    const tenant = await prisma.tenant.findUniqueOrThrow({ where: { slug } });
    expect(tenant).toMatchObject({ contactPhone: phone, contactEmail: email, status: 'pending', kind: 'coaching_center' });
    // The typed number is NOT attached to the account (it was never verified).
    expect((await prisma.user.findUniqueOrThrow({ where: { email } })).phone).toBeNull();

    // Later sign-in with email + password works.
    const login = await post('/auth/password/login', { identifier: email, password: 'Centre@2026' });
    expect(login.statusCode).toBe(200);
  });

  it('platform admins can’t use email codes; requests are rate-limited per email', async () => {
    const adminEmail = `padmin-${uniq()}@mail.test`;
    await prisma.user.create({ data: { phone: randomPhone(), email: adminEmail, name: 'PA', isPlatformAdmin: true } });
    await post('/auth/email-otp/request', { email: adminEmail });
    expect((await post('/auth/email-otp/verify', { email: adminEmail, otp: lastCode(adminEmail) })).json().code).toBe('USE_PASSWORD');

    const email = `spam-${uniq()}@mail.test`;
    const codes = [];
    for (let i = 0; i < 6; i++) codes.push((await post('/auth/email-otp/request', { email })).statusCode);
    expect(codes).toEqual([200, 200, 200, 200, 200, 429]);
  });

  it('allows 20 wrong password tries in 10 minutes, then blocks', async () => {
    const email = `limit-${uniq()}@mail.test`;
    const ip = randomIp();
    const tries = [];
    for (let i = 0; i < 21; i++) {
      const r = await app.inject({ method: 'POST', url: '/api/v1/auth/password/login', headers: { host: APP, 'x-forwarded-for': ip }, payload: { identifier: email, password: 'wrong-pass-1' } });
      tries.push(r.statusCode);
    }
    expect(tries.slice(0, 20).every((s) => s === 401)).toBe(true);
    expect(tries[20]).toBe(429);
  });
});

describe('students and parents: email instead of phone', () => {
  let app: FastifyInstance;
  let T: Awaited<ReturnType<typeof createTenant>>;
  beforeAll(async () => {
    app = await makeApp();
    T = await createTenant('pro');
  });
  afterAll(() => app.close());
  const onSite = (url: string, payload: object) =>
    app.inject({ method: 'POST', url: `/api/v1${url}`, headers: { host: T.host, 'x-forwarded-for': randomIp() }, payload });

  it('student sign-up code: from Classora (naming the institute) until the institute sets up its own email', async () => {
    const email = `kid-${uniq()}@mail.test`;
    await onSite('/auth/email-otp/request', { email });
    const first = loggedEmails.find((m) => m.to === email)!;
    expect(first).toMatchObject({ via: 'platform', subject: expect.stringContaining(T.tenant.name) });
    expect(first.text).toContain(`join ${T.tenant.name}`);

    await prisma.tenantEmailSettings.create({
      data: {
        tenantId: T.tenant.id, host: 'smtp.zoho.in', port: 465, secure: true, username: 'office@inst.in',
        passwordEnc: (await import('../src/lib/secret-box')).encryptSecret('x'), fromName: 'My Institute', fromEmail: 'office@inst.in',
      },
    });
    await onSite('/auth/email-otp/request', { email });
    const second = [...loggedEmails].reverse().find((m) => m.to === email)!;
    expect(second).toMatchObject({ via: 'tenant', smtpHost: 'smtp.zoho.in', from: '"My Institute" <office@inst.in>' });

    // Verify on the institute's site, then ask to join with a contact number.
    const v = await onSite('/auth/email-otp/verify', { email, otp: lastCode(email), name: 'Kid' });
    expect(v.statusCode).toBe(201);
    const phone = randomPhone();
    const join = await app.inject({
      method: 'POST', url: '/api/v1/membership/join', headers: auth(v.json().tokens.accessToken, T.host),
      payload: { role: 'student', displayName: 'Kid', contactPhone: phone },
    });
    expect(join.json().membership).toMatchObject({ status: 'pending', contactPhone: phone });
    expect((await prisma.user.findUniqueOrThrow({ where: { email } })).phone).toBeNull();
  });

  it('teachers add students and parents by email (phone is only a contact number)', async () => {
    const batch = await createBatch(T.tenant.id);
    const email = `added-${uniq()}@mail.test`;
    const r = await app.inject({
      method: 'POST', url: '/api/v1/admin/students', headers: auth(T.token, T.host),
      payload: { name: 'Added Kid', email, phone: randomPhone(), batchIds: [batch.id], parentEmail: `mum-${uniq()}@mail.test`, parentName: 'Mum' },
    });
    expect(r.statusCode, r.body).toBe(201);
    const user = await prisma.user.findUniqueOrThrow({ where: { email } });
    expect(user.phone).toBeNull();
    expect(await prisma.guardianship.count({ where: { studentUserId: user.id } })).toBe(1);
    // Phone alone is no longer enough
    const old = await app.inject({ method: 'POST', url: '/api/v1/admin/students', headers: auth(T.token, T.host), payload: { name: 'X', phone: randomPhone() } });
    expect(old.json().details.fieldErrors.email).toBeTruthy();
    void enroll; void addMember;
  });

  it('exams default to full screen, and teachers can turn it off', async () => {
    const batch = await createBatch(T.tenant.id);
    const now = Date.now();
    const body = { title: 'FS', durationMinutes: 10, batchIds: [batch.id], startsAt: new Date(now).toISOString(), endsAt: new Date(now + 3600_000).toISOString() };
    const a = await app.inject({ method: 'POST', url: '/api/v1/admin/exams', headers: auth(T.token, T.host), payload: body });
    expect(a.json().exam).toMatchObject({ requireFullscreen: true, maxAwaySeconds: 5, blockCopy: true });
    const b = await app.inject({ method: 'PATCH', url: `/api/v1/admin/exams/${a.json().exam.id}`, headers: auth(T.token, T.host), payload: { requireFullscreen: false } });
    expect(b.json().exam.requireFullscreen).toBe(false);
  });
});
