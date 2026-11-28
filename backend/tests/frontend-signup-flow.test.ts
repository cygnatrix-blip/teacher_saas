import { randomBytes } from 'node:crypto';
import bcrypt from 'bcryptjs';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { sms } from '../src/providers/sms';
import { APP_HOST, makeApp, prisma, randomIp, randomPhone } from './helpers';

/**
 * Mirrors the frontend exactly:
 *  TeacherSignupPage → otp/request → otp/verify → POST /auth/password → POST /teacher-signup
 *  Platform login    → POST /auth/password/login (email) → GET /platform/tenants, /activity
 *  Approvals page    → POST /platform/tenants/:id/approve
 * Host is "localhost" because the Vite dev proxy uses changeOrigin.
 */
describe('frontend teacher signup → platform approvals', () => {
  let app: FastifyInstance;
  const codes: Record<string, string> = {};
  const adminEmail = `admin-${randomBytes(3).toString('hex')}@classora.test`;
  const HOST = APP_HOST;

  beforeAll(async () => {
    app = await makeApp();
    vi.spyOn(sms, 'sendOtp').mockImplementation(async (phone, code) => {
      codes[phone] = code;
      return {};
    });
    await prisma.user.create({
      data: { phone: randomPhone(), email: adminEmail, name: 'Owner', isPlatformAdmin: true, passwordHash: await bcrypt.hash('Classora@123', 10) },
    });
  });
  afterAll(() => app.close());

  const call = (method: 'GET' | 'POST' | 'PATCH', url: string, token?: string, payload?: object) =>
    app.inject({
      method,
      url: `/api/v1${url}`,
      headers: { host: HOST, 'x-forwarded-for': randomIp(), ...(token ? { authorization: `Bearer ${token}` } : {}) },
      payload,
    });

  it('a registered teacher shows up in the platform console and can be approved', async () => {
    const phone = randomPhone();
    const slug = `signup-${randomBytes(3).toString('hex')}`;

    expect((await call('GET', `/teacher-signup/slug-available?slug=${slug}`)).json().available).toBe(true);
    expect((await call('POST', '/auth/otp/request', undefined, { phone: phone.slice(3) })).statusCode).toBe(200);
    const verify = await call('POST', '/auth/otp/verify', undefined, { phone, otp: codes[phone], name: 'Priya Das' });
    expect(verify.statusCode).toBe(201);
    const teacherToken = verify.json().tokens.accessToken;

    expect((await call('POST', '/auth/password', teacherToken, { newPassword: 'Teach1234' })).json()).toMatchObject({ ok: true });
    const applied = await call('POST', '/teacher-signup', teacherToken, {
      instituteName: 'Priya English Classes', slug, subject: 'English', contactEmail: `${slug}@mail.test`,
    });
    expect(applied.statusCode).toBe(201);
    const appId = applied.json().application.id;

    // Teacher can now sign in with the password they chose.
    expect((await call('POST', '/auth/password/login', undefined, { identifier: phone, password: 'Teach1234' })).statusCode).toBe(200);
    // Email from the form was saved on the account.
    expect((await prisma.user.findUniqueOrThrow({ where: { phone } })).email).toBe(`${slug}@mail.test`);

    // Platform owner signs in with email + password.
    const login = await call('POST', '/auth/password/login', undefined, { identifier: adminEmail, password: 'Classora@123' });
    expect(login.json().user.isPlatformAdmin).toBe(true);
    const adminToken = login.json().tokens.accessToken;

    const list = await call('GET', '/platform/tenants?page=1&limit=100&status=pending', adminToken);
    const row = list.json().items.find((t: { id: string }) => t.id === appId);
    expect(row).toMatchObject({
      slug, status: 'pending', subject: 'English', contactEmail: `${slug}@mail.test`,
      owner: { name: 'Priya Das', phone },
    });

    const activity = await call('GET', '/platform/activity?limit=60', adminToken);
    expect(activity.json().items.some((a: { action: string; tenant: { slug: string } | null }) => a.action === 'tenant.apply' && a.tenant?.slug === slug)).toBe(true);

    const approve = await call('POST', `/platform/tenants/${appId}/approve`, adminToken);
    expect(approve.statusCode).toBe(200);

    const status = await call('GET', '/teacher-signup/applications', teacherToken);
    expect(status.json().items[0]).toMatchObject({ status: 'active', url: `https://classora.cygnatrix.com/${slug}` });
  });

  it('teacher site /<slug>: teacher logs in → admin; student registers → pending → approved → app', async () => {
    // Teacher registers and is approved (same calls as the signup page + platform console).
    const tPhone = randomPhone();
    const slug = `sayanclasses-${randomBytes(2).toString('hex')}`;
    await call('POST', '/auth/otp/request', undefined, { phone: tPhone });
    const tTok = (await call('POST', '/auth/otp/verify', undefined, { phone: tPhone, otp: codes[tPhone], name: 'Sayan Roy' })).json().tokens.accessToken;
    await call('POST', '/auth/password', tTok, { newPassword: 'Sayan1234' });
    const appId = (await call('POST', '/teacher-signup', tTok, { instituteName: 'Sayan Classes', slug, subject: 'Physics' })).json().application.id;

    // Before approval the page doesn't exist.
    expect((await call('GET', `/t/${slug}/public/site`)).statusCode).toBe(404);
    const admin = (await call('POST', '/auth/password/login', undefined, { identifier: adminEmail, password: 'Classora@123' })).json().tokens.accessToken;
    expect((await call('POST', `/platform/tenants/${appId}/approve`, admin)).statusCode).toBe(200);

    // Landing page (TenantRoute) loads the teacher's site.
    const site = await call('GET', `/t/${slug}/public/site`);
    expect(site.json()).toMatchObject({ tenant: { slug, name: 'Sayan Classes' }, teacher: { name: 'Sayan Roy' } });

    // Teacher signs in on /<slug>/login with registration credentials → membership says "teacher".
    const tLogin = await call('POST', '/auth/password/login', undefined, { identifier: tPhone.slice(3), password: 'Sayan1234' });
    const tMe = await call('GET', `/t/${slug}/auth/me`, tLogin.json().tokens.accessToken);
    expect(tMe.json().membership).toMatchObject({ role: 'teacher', status: 'active' });
    const teacherToken = tLogin.json().tokens.accessToken;

    // Student registers on /<slug>/signup: OTP → password → join.
    const sPhone = randomPhone();
    await call('POST', '/auth/otp/request', undefined, { phone: sPhone });
    const sTok = (await call('POST', '/auth/otp/verify', undefined, { phone: sPhone, otp: codes[sPhone], name: 'Riya Sen' })).json().tokens.accessToken;
    await call('POST', '/auth/password', sTok, { newPassword: 'Riya12345' });
    const join = await call('POST', `/t/${slug}/membership/join`, sTok, { role: 'student', displayName: 'Riya Sen' });
    expect(join.json().membership.status).toBe('pending');

    // Student signs in later: still pending → "waiting for approval" screen.
    const sLogin = (await call('POST', '/auth/password/login', undefined, { identifier: sPhone, password: 'Riya12345' })).json().tokens.accessToken;
    expect((await call('GET', `/t/${slug}/auth/me`, sLogin)).json().membership.status).toBe('pending');
    expect((await call('GET', `/t/${slug}/me/dashboard`, sLogin)).json().code).toBe('MEMBERSHIP_PENDING');

    // Teacher sees the request on the dashboard / Students page and approves it.
    const pending = await call('GET', `/t/${slug}/admin/students?role=student&status=pending&limit=5`, teacherToken);
    const req = pending.json().items.find((m: { user: { phone: string } }) => m.user.phone === sPhone);
    expect(req).toMatchObject({ status: 'pending', displayName: 'Riya Sen' });
    expect((await call('POST', `/t/${slug}/admin/students/${req.id}/approve`, teacherToken)).statusCode).toBe(200);

    // Student is in.
    expect((await call('GET', `/t/${slug}/auth/me`, sLogin)).json().membership).toMatchObject({ role: 'student', status: 'active' });
    expect((await call('GET', `/t/${slug}/me/dashboard`, sLogin)).statusCode).toBe(200);
    // …and cannot open the teacher area.
    expect((await call('GET', `/t/${slug}/admin/dashboard`, sLogin)).statusCode).toBe(403);

    // Root /login ("find my class") lists the student's institute.
    expect((await call('GET', '/auth/me', sLogin)).json().tenants.map((t: { tenant: { slug: string } }) => t.tenant.slug)).toContain(slug);
  });

  it('password change requires the current password and rotates sessions', async () => {
    const login = await call('POST', '/auth/password/login', undefined, { identifier: adminEmail, password: 'Classora@123' });
    const token = login.json().tokens.accessToken;
    const wrong = await call('POST', '/auth/password', token, { currentPassword: 'nope', newPassword: 'NewPass123' });
    expect(wrong.json().code).toBe('CURRENT_PASSWORD_INVALID');
    const ok = await call('POST', '/auth/password', token, { currentPassword: 'Classora@123', newPassword: 'NewPass123' });
    expect(ok.json().tokens.refreshToken).toBeTruthy();
    // old refresh token no longer works
    const old = await call('POST', '/auth/refresh', undefined, { refreshToken: login.json().tokens.refreshToken });
    expect(old.statusCode).toBe(401);
  });
});
