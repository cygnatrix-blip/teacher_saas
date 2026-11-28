import bcrypt from 'bcryptjs';
import type { User } from '@prisma/client';
import { env } from '../../config/env';
import { AppError, Errors } from '../../lib/errors';
import { hitLimit } from '../../lib/cache';
import { hmac, randomOtp, randomToken, safeEqualHex, sha256 } from '../../lib/crypto';
import { signAccessToken } from '../../lib/jwt';
import { normalizeIndianPhone } from '../../lib/phone';
import type { TenantDb } from '../../lib/prisma';
import { sms } from '../../providers/sms';
import { otpRepository } from '../../repositories/otp.repository';
import { refreshTokenRepository } from '../../repositories/refresh-token.repository';
import { toPublicUser, userRepository } from '../../repositories/user.repository';
import {
  membershipRepository,
  ownMembershipsRepository,
} from '../../repositories/membership.repository';
import type { ResolvedTenant } from '../../plugins/tenant';
import { prisma } from '../../lib/prisma';
import { platformSender, tenantSender } from '../../lib/email/mailer';
import { platformEmails, tenantEmails } from '../../lib/email/templates';
import { smtpConfigFrom } from '../../services/email.service';
import { isProd } from '../../config/env';
import { tenantUrl } from '../../lib/tenant-url';

const OTP_TTL_SEC = 5 * 60;
const OTP_MAX_ATTEMPTS = 5;
const OTP_REQ_LIMIT = 3;
const OTP_REQ_WINDOW_SEC = 10 * 60;
// Compared against when the user doesn't exist, so response timing doesn't leak accounts.
const DUMMY_HASH = bcrypt.hashSync(randomToken(16), 10);

const otpHash = (phone: string, code: string) => hmac(`${phone}:${code}`);
const emailOtpHash = (email: string, code: string) => hmac(`email:${email}:${code}`);
const EMAIL_OTP_TTL_SEC = 10 * 60;
const EMAIL_OTP_REQ_LIMIT = 5;

export interface TokenPair {
  accessToken: string;
  refreshToken: string;
  accessTokenExpiresIn: string;
  refreshTokenExpiresAt: string;
}

async function issueTokens(user: User, device?: string): Promise<TokenPair> {
  const refreshToken = randomToken(48);
  const expiresAt = new Date(Date.now() + env.REFRESH_TOKEN_TTL_DAYS * 86400_000);
  await refreshTokenRepository.create(user.id, sha256(refreshToken), expiresAt, device);
  return {
    accessToken: signAccessToken({ sub: user.id, pa: user.isPlatformAdmin }),
    refreshToken,
    accessTokenExpiresIn: env.ACCESS_TOKEN_TTL,
    refreshTokenExpiresAt: expiresAt.toISOString(),
  };
}

export const authService = {
  async requestOtp(phone: string, ip: string) {
    for (const [k, label] of [
      [`otp:phone:${phone}`, 'this number'],
      [`otp:ip:${ip}`, 'this network'],
    ] as const) {
      const { allowed, retryAfter } = await hitLimit(k, OTP_REQ_LIMIT, OTP_REQ_WINDOW_SEC);
      if (!allowed) {
        throw Errors.tooMany(`Too many OTP requests from ${label}. Try again later.`, { retryAfter });
      }
    }

    const code = randomOtp();
    await otpRepository.invalidateActive({ phone });
    const row = await otpRepository.create(
      { phone },
      otpHash(phone, code),
      new Date(Date.now() + OTP_TTL_SEC * 1000),
      ip,
    );

    try {
      await sms.sendOtp(phone, code);
    } catch (err) {
      await otpRepository.consume(row.id);
      throw new AppError(502, 'SMS_FAILED', 'Could not send OTP. Please try again.', {
        provider: sms.name,
        reason: (err as Error).message,
      });
    }
    return { sent: true, expiresInSeconds: OTP_TTL_SEC };
  },

  async verifyOtp(input: { phone: string; otp: string; name?: string }, device?: string) {
    const otp = await otpRepository.latestActive({ phone: input.phone });
    if (!otp) throw new AppError(400, 'OTP_EXPIRED', 'OTP expired or not requested. Request a new one.');

    if (!(await otpRepository.takeAttempt(otp.id, OTP_MAX_ATTEMPTS))) {
      throw new AppError(429, 'OTP_ATTEMPTS_EXCEEDED', 'Too many wrong attempts. Request a new OTP.');
    }
    if (!safeEqualHex(otp.codeHash, otpHash(input.phone, input.otp))) {
      const attemptsLeft = Math.max(OTP_MAX_ATTEMPTS - (otp.attempts + 1), 0);
      throw new AppError(400, 'OTP_INVALID', 'Incorrect OTP', { attemptsLeft });
    }
    if (!(await otpRepository.consume(otp.id))) {
      throw new AppError(400, 'OTP_INVALID', 'OTP already used');
    }

    let user = await userRepository.findByPhone(input.phone);
    const isNewUser = !user;
    if (!user) {
      user = await userRepository.create({ phone: input.phone, name: input.name ?? '' });
    } else if (input.name && !user.name) {
      user = await userRepository.update(user.id, { name: input.name });
    }

    return { user: toPublicUser(user), isNewUser, tokens: await issueTokens(user, device) };
  },

  /**
   * Email a 6-digit code (teacher / institute sign-up and sign-in). Sent from
   * Classora's own email account. The response never reveals whether the address
   * already has an account.
   */
  async requestEmailOtp(email: string, ip: string, tenant: ResolvedTenant | null = null) {
    for (const [k, max, label] of [
      [`eotp:email:${email}`, EMAIL_OTP_REQ_LIMIT, 'this email'],
      [`eotp:ip:${ip}`, 20, 'this network'],
    ] as const) {
      const { allowed, retryAfter } = await hitLimit(k, max, OTP_REQ_WINDOW_SEC);
      if (!allowed) throw Errors.tooMany(`Too many codes requested for ${label}. Try again in a few minutes.`, { retryAfter });
    }
    // On an institute's site the code comes from the institute's own email when it is
    // set up; otherwise from Classora's (naming the institute), so sign-up never breaks.
    const instituteSettings = tenant ? await prisma.tenantEmailSettings.findUnique({ where: { tenantId: tenant.id } }) : null;
    const sender = instituteSettings?.enabled ? tenantSender(smtpConfigFrom(instituteSettings)) : platformSender();
    if (!sender && isProd) throw new AppError(503, 'EMAIL_NOT_CONFIGURED', 'Email is not available right now. Please try again later.');

    const code = randomOtp();
    await otpRepository.invalidateActive({ email });
    const row = await otpRepository.create({ email }, emailOtpHash(email, code), new Date(Date.now() + EMAIL_OTP_TTL_SEC * 1000), ip);
    if (!sender) {
      // Local development without SMTP: show the code in the API terminal.
      console.log(`\n[email:dev] Verification code for ${email} is ${code}\n`);
      return { sent: true, expiresInSeconds: EMAIL_OTP_TTL_SEC };
    }
    try {
      // Sent right away (not via the outbox): the person is waiting for it.
      const minutes = EMAIL_OTP_TTL_SEC / 60;
      const message = instituteSettings?.enabled
        ? tenantEmails.otp({ institute: tenant!.name, code, minutes })
        : platformEmails.otp({ code, minutes, institute: tenant?.name });
      await sender.send({ to: email, ...message });
    } catch (err) {
      await otpRepository.consume(row.id);
      throw new AppError(502, 'EMAIL_FAILED', 'We could not send the email. Check the address and try again.', { reason: (err as Error).message.slice(0, 200) });
    }
    return { sent: true, expiresInSeconds: EMAIL_OTP_TTL_SEC };
  },

  /**
   * Check the emailed code. Signs in the account with this email, or creates one
   * (no phone needed). Platform admins must use their password.
   */
  async verifyEmailOtp(input: { email: string; otp: string; name?: string }, device?: string) {
    const otp = await otpRepository.latestActive({ email: input.email });
    if (!otp) throw new AppError(400, 'OTP_EXPIRED', 'The code expired or was not requested. Ask for a new one.');
    if (!(await otpRepository.takeAttempt(otp.id, OTP_MAX_ATTEMPTS))) {
      throw new AppError(429, 'OTP_ATTEMPTS_EXCEEDED', 'Too many wrong codes. Ask for a new one.');
    }
    if (!safeEqualHex(otp.codeHash, emailOtpHash(input.email, input.otp))) {
      const attemptsLeft = Math.max(OTP_MAX_ATTEMPTS - (otp.attempts + 1), 0);
      throw new AppError(400, 'OTP_INVALID', 'Incorrect code', { attemptsLeft });
    }
    if (!(await otpRepository.consume(otp.id))) throw new AppError(400, 'OTP_INVALID', 'Code already used');

    let user = await userRepository.findByEmail(input.email);
    if (user?.isPlatformAdmin) throw new AppError(403, 'USE_PASSWORD', 'Platform admins sign in with their password');
    const isNewUser = !user;
    if (!user) {
      try {
        user = await prisma.user.create({ data: { email: input.email, name: input.name ?? '', emailVerifiedAt: new Date() } });
      } catch {
        user = await userRepository.findByEmail(input.email); // created by a parallel request
        if (!user) throw Errors.conflict('Could not create the account. Try again.');
      }
    } else {
      user = await userRepository.update(user.id, {
        ...(user.emailVerifiedAt ? {} : { emailVerifiedAt: new Date() }),
        ...(input.name && !user.name ? { name: input.name } : {}),
      });
    }
    return { user: toPublicUser(user), isNewUser, tokens: await issueTokens(user, device) };
  },

  async passwordLogin(identifier: string, password: string, ip: string, device?: string) {
    // Per IP+account stops one attacker; per account alone stops a botnet spreading
    // guesses for one account across many IPs.
    const perTry = env.LOGIN_MAX_ATTEMPTS;
    for (const [key, max] of [[`pwd:${ip}:${identifier.toLowerCase()}`, perTry], [`pwd-acct:${identifier.toLowerCase()}`, perTry * 3]] as const) {
      const { allowed, retryAfter } = await hitLimit(key, max, 600);
      if (!allowed) throw Errors.tooMany('Too many login attempts. Try again later.', { retryAfter });
    }

    const phone = normalizeIndianPhone(identifier);
    const user = phone
      ? await userRepository.findByPhone(phone)
      : await userRepository.findByEmail(identifier.toLowerCase());

    const ok = await bcrypt.compare(password, user?.passwordHash ?? DUMMY_HASH);
    if (!user || !user.passwordHash || !ok) {
      throw Errors.unauthorized('Invalid credentials', 'INVALID_CREDENTIALS');
    }
    return { user: toPublicUser(user), tokens: await issueTokens(user, device) };
  },

  /**
   * Set the first password (after OTP signup) or change it (requires the current one).
   * A change signs out every other session and returns a fresh token pair.
   */
  async setPassword(userId: string, input: { currentPassword?: string; newPassword: string }, device?: string) {
    const { allowed, retryAfter } = await hitLimit(`pwd-set:${userId}`, 10, 3600);
    if (!allowed) throw Errors.tooMany('Too many attempts. Try again later.', { retryAfter });
    const user = await userRepository.findById(userId);
    if (!user) throw Errors.unauthorized('User no longer exists');

    if (user.passwordHash) {
      if (!input.currentPassword || !(await bcrypt.compare(input.currentPassword, user.passwordHash))) {
        throw new AppError(400, 'CURRENT_PASSWORD_INVALID', 'Current password is incorrect');
      }
    }
    const updated = await userRepository.update(userId, { passwordHash: await bcrypt.hash(input.newPassword, 12) });
    if (!user.passwordHash) return { ok: true, tokens: null };
    await refreshTokenRepository.revokeAllForUser(userId);
    return { ok: true, tokens: await issueTokens(updated, device) };
  },

  /** Refresh-token rotation with reuse detection. */
  async refresh(refreshToken: string, device?: string) {
    const row = await refreshTokenRepository.findByHash(sha256(refreshToken));
    if (!row) throw Errors.unauthorized('Invalid refresh token', 'INVALID_REFRESH_TOKEN');

    if (row.revokedAt || !(await refreshTokenRepository.revoke(row.id))) {
      // A rotated token was presented again → assume theft, kill every session.
      await refreshTokenRepository.revokeAllForUser(row.userId);
      throw Errors.unauthorized('Refresh token reuse detected. Please log in again.', 'REFRESH_TOKEN_REUSED');
    }
    if (row.expiresAt <= new Date()) {
      throw Errors.unauthorized('Refresh token expired', 'REFRESH_TOKEN_EXPIRED');
    }

    const user = await userRepository.findById(row.userId);
    if (!user) throw Errors.unauthorized('User no longer exists');
    return { tokens: await issueTokens(user, device ?? row.device ?? undefined) };
  },

  async logout(refreshToken: string, allDevices: boolean) {
    const row = await refreshTokenRepository.findByHash(sha256(refreshToken));
    if (!row) return; // idempotent
    if (allDevices) await refreshTokenRepository.revokeAllForUser(row.userId);
    else await refreshTokenRepository.revoke(row.id);
  },

  /**
   * The caller's profile, their membership in the current tenant, and every tenant
   * THEY belong to (the "My teachers" switcher). Only ever for req.user itself.
   */
  async me(userId: string, tenant: ResolvedTenant | null, db: TenantDb | null) {
    const user = await userRepository.findById(userId);
    if (!user) throw Errors.unauthorized('User no longer exists');

    const [membership, memberships, children] = await Promise.all([
      tenant && db ? membershipRepository.findForUser(db, tenant.id, userId) : null,
      ownMembershipsRepository.listTenantsForUser(userId),
      userRepository.childrenOf(userId),
    ]);

    return {
      user: toPublicUser(user),
      currentTenant: tenant ? { id: tenant.id, name: tenant.name, slug: tenant.slug } : null,
      membership,
      tenants: memberships.map((m) => ({
        membershipId: m.id,
        role: m.role,
        status: m.status,
        displayName: m.displayName,
        joinedAt: m.joinedAt,
        tenant: {
          id: m.tenant.id,
          name: m.tenant.name,
          slug: m.tenant.slug,
          logoUrl: m.tenant.logoUrl,
          brandColor: m.tenant.brandColor,
          subject: m.tenant.subject,
          url: tenantUrl(m.tenant),
        },
      })),
      children: children.map((c) => c.student),
    };
  },
};
