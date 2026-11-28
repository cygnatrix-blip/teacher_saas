import { z } from 'zod';

/** Accepts "9831024816", "09831024816", "+91 98310 24816", "919831024816" → "+919831024816". */
export function normalizeIndianPhone(input: string): string | null {
  const digits = input.replace(/[^\d]/g, '');
  let local = digits;
  if (digits.length === 12 && digits.startsWith('91')) local = digits.slice(2);
  else if (digits.length === 11 && digits.startsWith('0')) local = digits.slice(1);
  if (!/^[6-9]\d{9}$/.test(local)) return null;
  return `+91${local}`;
}

export const phoneSchema = z
  .string()
  .trim()
  .transform((v, ctx) => {
    const p = normalizeIndianPhone(v);
    if (!p) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'Enter a valid 10-digit Indian mobile number',
      });
      return z.NEVER;
    }
    return p;
  });
