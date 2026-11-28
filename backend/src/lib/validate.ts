import type { ZodType, ZodTypeDef } from 'zod';
import { Errors } from './errors';

export function parse<T>(schema: ZodType<T, ZodTypeDef, unknown>, data: unknown): T {
  const r = schema.safeParse(data ?? {});
  if (!r.success) throw Errors.validation(r.error.flatten());
  return r.data;
}
