import { z } from 'zod';

/**
 * Words a teacher can't take as their slug: they collide with app routes
 * (classora.cygnatrix.com/<slug>) or could be used for phishing.
 */
export const RESERVED_SLUGS = new Set([
  // frontend top-level routes
  'login', 'signup', 'join', 'app', 'admin', 'platform', 'teacher-signup', 'courses', 'teachers',
  // infra / technical
  'api', 'internal', 'healthz', 'health', 'static', 'assets', 'public', 'cdn', 'files', 'uploads',
  'well-known', '.well-known', 'favicon.ico', 'robots.txt', 'sitemap.xml', 'manifest.json', 't',
  // brand / trust
  'classora', 'cygnatrix', 'support', 'help', 'about', 'contact', 'pricing', 'blog', 'docs', 'status',
  'terms', 'privacy', 'legal', 'security', 'billing', 'account', 'settings', 'dashboard',
  'auth', 'oauth', 'logout', 'register', 'verify', 'password', 'reset', 'official', 'team', 'staff',
  'root', 'system', 'null', 'undefined', 'www', 'mail', 'email',
]);

export const SLUG_RE = /^[a-z0-9](?:[a-z0-9]|-(?=[a-z0-9])){2,39}$/; // 3–40, no leading/trailing/double hyphen

export function normalizeSlug(input: string) {
  return input
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/['’]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .replace(/-{2,}/g, '-')
    .slice(0, 40)
    .replace(/-+$/, '');
}

export function slugProblem(slug: string): string | null {
  if (!SLUG_RE.test(slug)) return 'Use 3–40 lowercase letters, numbers and single hyphens';
  if (RESERVED_SLUGS.has(slug)) return 'This name is reserved';
  return null;
}

export const slugSchema = z
  .string()
  .trim()
  .transform(normalizeSlug)
  .superRefine((s, ctx) => {
    const p = slugProblem(s);
    if (p) ctx.addIssue({ code: z.ZodIssueCode.custom, message: p });
  });
