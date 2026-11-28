import crypto from 'node:crypto';
import { env } from '../config/env';

export const sha256 = (v: string) => crypto.createHash('sha256').update(v).digest('hex');

/** Keyed hash for OTPs, so a DB leak can't be brute-forced offline over the 10^6 space. */
export const hmac = (v: string) =>
  crypto.createHmac('sha256', env.OTP_SECRET).update(v).digest('hex');

export function safeEqualHex(a: string, b: string): boolean {
  const ba = Buffer.from(a, 'hex');
  const bb = Buffer.from(b, 'hex');
  return ba.length === bb.length && crypto.timingSafeEqual(ba, bb);
}

export const randomOtp = () => crypto.randomInt(0, 1_000_000).toString().padStart(6, '0');

export const randomToken = (bytes = 48) => crypto.randomBytes(bytes).toString('base64url');
