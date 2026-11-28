import { z } from 'zod';

export const pageQuery = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});
export type PageQuery = z.infer<typeof pageQuery>;

export const skipTake = ({ page, limit }: PageQuery) => ({ skip: (page - 1) * limit, take: limit });

export function paginated<T>(items: T[], total: number, { page, limit }: PageQuery) {
  return { items, page, limit, total, totalPages: Math.ceil(total / limit) };
}

export const idParam = z.object({ id: z.string().uuid() });
export const membershipIdParam = z.object({ membershipId: z.string().uuid() });
export const dateOnly = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD');
export const monthOnly = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'Use YYYY-MM');

/** "2026-11-06" → Date at UTC midnight (how @db.Date columns are stored). */
export const toDbDate = (d: string) => new Date(`${d}T00:00:00.000Z`);
