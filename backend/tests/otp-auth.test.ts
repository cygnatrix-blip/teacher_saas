import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { sms } from '../src/providers/sms';
import { makeApp, randomIp, randomPhone } from './helpers';

describe('OTP auth flow', () => {
  let app: FastifyInstance;
  const sent: Record<string, string> = {};

  beforeAll(async () => {
    app = await makeApp();
    vi.spyOn(sms, 'sendOtp').mockImplementation(async (phone, code) => {
      sent[phone] = code;
      return { providerRef: 'test' };
    });
  });
  afterAll(() => app.close());

  const request = (phone: string, ip = randomIp()) =>
    app.inject({ method: 'POST', url: '/api/v1/auth/otp/request', headers: { 'x-forwarded-for': ip }, payload: { phone } });
  const verify = (phone: string, otp: string, name?: string) =>
    app.inject({ method: 'POST', url: '/api/v1/auth/otp/verify', payload: { phone, otp, name } });

  it('signs up a new user, then logs them in', async () => {
    const phone = randomPhone();
    expect((await request(phone.replace('+91', ''))).statusCode).toBe(200); // accepts 10-digit form
    const code = sent[phone];
    expect(code).toMatch(/^\d{6}$/);

    const wrong = await verify(phone, code === '000000' ? '111111' : '000000');
    expect(wrong.statusCode).toBe(400);
    expect(wrong.json()).toMatchObject({ code: 'OTP_INVALID', details: { attemptsLeft: 4 } });

    const ok = await verify(phone, code, 'Asha');
    expect(ok.statusCode).toBe(201);
    expect(ok.json()).toMatchObject({ isNewUser: true, user: { phone, name: 'Asha' } });
    expect(ok.json().user.passwordHash).toBeUndefined();
    expect((await verify(phone, code)).statusCode).toBe(400); // single use

    await request(phone);
    const again = await verify(phone, sent[phone]);
    expect(again.statusCode).toBe(200);
    expect(again.json().isNewUser).toBe(false);
  });

  it('locks the code after 5 wrong attempts', async () => {
    const phone = randomPhone();
    await request(phone);
    const bad = sent[phone] === '999999' ? '888888' : '999999';
    for (let i = 0; i < 5; i++) expect((await verify(phone, bad)).statusCode).toBe(400);
    const locked = await verify(phone, sent[phone]);
    expect(locked.statusCode).toBe(429);
    expect(locked.json().code).toBe('OTP_ATTEMPTS_EXCEEDED');
  });

  it('rate-limits 3 requests / 10 min per phone and per IP', async () => {
    const phone = randomPhone();
    for (let i = 0; i < 3; i++) expect((await request(phone)).statusCode).toBe(200);
    expect((await request(phone)).statusCode).toBe(429);

    const ip = randomIp();
    for (let i = 0; i < 3; i++) expect((await request(randomPhone(), ip)).statusCode).toBe(200);
    expect((await request(randomPhone(), ip)).statusCode).toBe(429);
  });

  it('rotates refresh tokens and detects reuse', async () => {
    const phone = randomPhone();
    await request(phone);
    const { tokens } = (await verify(phone, sent[phone], 'R')).json();

    const r1 = await app.inject({ method: 'POST', url: '/api/v1/auth/refresh', payload: { refreshToken: tokens.refreshToken } });
    expect(r1.statusCode).toBe(200);
    const t2 = r1.json().tokens;
    expect(t2.refreshToken).not.toBe(tokens.refreshToken);

    const me = await app.inject({ method: 'GET', url: '/api/v1/auth/me', headers: { authorization: `Bearer ${t2.accessToken}` } });
    expect(me.statusCode).toBe(200);

    // Replaying the old token revokes the whole family, including t2.
    const replay = await app.inject({ method: 'POST', url: '/api/v1/auth/refresh', payload: { refreshToken: tokens.refreshToken } });
    expect(replay.json().code).toBe('REFRESH_TOKEN_REUSED');
    const dead = await app.inject({ method: 'POST', url: '/api/v1/auth/refresh', payload: { refreshToken: t2.refreshToken } });
    expect(dead.statusCode).toBe(401);
  });
});
