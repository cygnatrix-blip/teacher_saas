import { z } from 'zod';
import { phoneSchema } from '../../lib/phone';

export const otpRequestSchema = z.object({ phone: phoneSchema });

export const otpVerifySchema = z.object({
  phone: phoneSchema,
  otp: z.string().regex(/^\d{6}$/, 'OTP must be 6 digits'),
  name: z.string().trim().min(1).max(120).optional(),
});

const email = z.string().trim().toLowerCase().email('Enter a valid email address').max(191);

export const emailOtpRequestSchema = z.object({ email });

export const emailOtpVerifySchema = z.object({
  email,
  otp: z.string().regex(/^\d{6}$/, 'Code must be 6 digits'),
  name: z.string().trim().min(1).max(120).optional(),
});

export const passwordLoginSchema = z.object({
  /** Phone number or email */
  identifier: z.string().trim().min(3).max(191),
  password: z.string().min(1).max(200),
});

export const setPasswordSchema = z.object({
  /** Required when the account already has a password. */
  currentPassword: z.string().min(1).max(200).optional(),
  newPassword: z
    .string()
    .min(8, 'Password must be at least 8 characters')
    .max(200)
    .refine((p) => /[A-Za-z]/.test(p) && /\d/.test(p), 'Password must include a letter and a number'),
});

export const refreshSchema =z.object({ refreshToken: z.string().min(20).max(200) });

export const logoutSchema = z.object({
  refreshToken: z.string().min(20).max(200),
  allDevices: z.boolean().optional().default(false),
});
