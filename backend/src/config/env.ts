import 'dotenv/config';
import { z } from 'zod';

const csv = (v: string) =>
  v
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);

const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().default(4000),
  DATABASE_URL: z.string().min(1),
  REDIS_URL: z.string().optional().default(''),
  /** Public URL of the main app. Teachers live at APP_URL/<slug>. */
  APP_URL: z
    .string()
    .url()
    .default('https://classora.cygnatrix.com')
    .transform((s) => s.replace(/\/$/, '')),
  /** Extra hosts treated as the main app (dev: localhost, 127.0.0.1). */
  EXTRA_APP_HOSTS: z.string().default('').transform(csv),
  /** Custom domains under these suffixes are refused (our own zones). */
  BLOCKED_DOMAIN_SUFFIXES: z.string().default('cygnatrix.com').transform(csv),
  /** Only needed when the frontend runs on a different origin (dev). */
  CORS_ORIGINS: z.string().default('').transform(csv),
  JWT_ACCESS_SECRET: z.string().min(32),
  ACCESS_TOKEN_TTL: z.string().default('15m'),
  REFRESH_TOKEN_TTL_DAYS: z.coerce.number().default(30),
  OTP_SECRET: z.string().min(32),
  SMS_PROVIDER: z.enum(['console', 'msg91', 'twilio']).default('console'),
  MSG91_AUTH_KEY: z.string().optional(),
  MSG91_TEMPLATE_ID: z.string().optional(),
  TWILIO_ACCOUNT_SID: z.string().optional(),
  TWILIO_AUTH_TOKEN: z.string().optional(),
  TWILIO_FROM: z.string().optional(),

  /** Subdomains (www.rahulclasses.in) CNAME to this host. */
  CUSTOM_DOMAIN_TARGET: z.string().default('custom.classora.cygnatrix.com'),
  /** Apex domains (rahulclasses.in) can't use CNAME: A records must point to these IPs. */
  CUSTOM_DOMAIN_IPS: z.string().default('').transform(csv),
  /**
   * How a verified custom domain gets onto the web server and gets HTTPS:
   *  auto_tls = a proxy issues certificates on demand (Caddy, see /internal/domain-check);
   *  parked   = the platform team adds it as a parked domain in the hosting panel
   *             (Hostinger), then presses "Mark as parked"; the host issues HTTPS.
   */
  CUSTOM_DOMAIN_HOSTING: z.enum(['auto_tls', 'parked']).default('auto_tls'),
  /**
   * Require the TXT ownership record. With parked hosting it can be turned off (like
   * CurePlus): then the platform team's "Mark as parked" is the ownership check, and an
   * unparked domain never reaches the app. Always required with auto_tls.
   */
  CUSTOM_DOMAIN_VERIFY_TXT: z
    .string()
    .default('true')
    .transform((v) => v === 'true'),
  /** Optional IPv6 equivalents; if empty, any AAAA record on a custom domain is an error. */
  CUSTOM_DOMAIN_IPV6: z.string().default('').transform(csv),
  /** Probe https://<domain>/.well-known/classora/ping after DNS passes (disable in dev). */
  DOMAIN_HTTPS_PROBE: z
    .string()
    .default('true')
    .transform((v) => v === 'true'),
  /** Max teacher institutes per user (pending + active). */
  MAX_TENANTS_PER_USER: z.coerce.number().int().min(1).default(1),

  GLOBAL_RATE_LIMIT_PER_MIN: z.coerce.number().default(300),
  /** Wrong password tries allowed per account + network in 10 minutes (account-wide: 3×). */
  LOGIN_MAX_ATTEMPTS: z.coerce.number().int().min(3).max(100).default(20),

  // Fee payments use each institute's OWN Razorpay / Cashfree keys (Settings → Payments),
  // stored encrypted per institute. There are no platform-wide payment keys.

  WHATSAPP_PROVIDER: z.enum(['mock', 'meta']).default('mock'),
  WHATSAPP_TOKEN: z.string().optional(),
  WHATSAPP_PHONE_NUMBER_ID: z.string().optional(),

  /**
   * Key for encrypting secrets at rest (institutes' SMTP passwords). 32+ random chars.
   * Changing it makes stored secrets unreadable: institutes must re-enter them.
   */
  ENCRYPTION_KEY: z.string().min(32),

  /**
   * Platform email (Classora → teachers/institutes: application received, approved,
   * rejected). Institutes' own students and staff are emailed ONLY through the
   * institute's own SMTP (Admin → Settings → Email), never through this account.
   * Empty SMTP_HOST = emails are logged, not sent (dev).
   */
  SMTP_HOST: z.string().optional().default(''),
  SMTP_PORT: z.coerce.number().int().default(465),
  /** true = SSL/TLS (465); false = STARTTLS (587) */
  SMTP_SECURE: z
    .string()
    .default('true')
    .transform((v) => v === 'true'),
  SMTP_USER: z.string().optional().default(''),
  /** Gmail app passwords are shown with spaces; they are removed. */
  SMTP_PASS: z
    .string()
    .optional()
    .default('')
    .transform((v) => v.replace(/\s+/g, '')),
  /** e.g. "Classora <no-reply@classora.in>" */
  SMTP_FROM: z.string().optional().default(''),
  /** smtp = really send; log = record only (tests, local dev without SMTP) */
  EMAIL_DELIVERY: z.enum(['smtp', 'log']).default('smtp'),

  /**
   * Uploaded files are kept on this server's disk, under this folder (NOT inside any
   * public/web folder). Back it up together with the database.
   */
  STORAGE_DIR: z.string().default('./storage'),
  /** Largest single upload, in MB. */
  MAX_UPLOAD_MB: z.coerce.number().int().min(1).max(500).default(50),

  // ── Single-server hosting (e.g. Hostinger Node.js): no Caddy, no Redis, no shell ──
  /** Serve the built website (frontend/dist) from this server. Empty = don't (dev, or a proxy serves it). */
  FRONTEND_DIR: z.string().optional().default(''),
  /** Run background jobs inside the API process (when there is no Redis worker). */
  RUN_JOBS_IN_PROCESS: z
    .string()
    .default('false')
    .transform((v) => v === 'true'),
  /** Apply pending database migrations when the server starts. */
  MIGRATE_ON_START: z
    .string()
    .default('false')
    .transform((v) => v === 'true'),
  /** First super admin, created on start if missing (remove these after the first login). */
  BOOTSTRAP_ADMIN_EMAIL: z.string().optional().default(''),
  BOOTSTRAP_ADMIN_PASSWORD: z.string().optional().default(''),

  /** S3 or Cloudflare R2 (set S3_ENDPOINT for R2). Empty bucket → mock signer. */
  S3_ENDPOINT: z.string().optional().default(''),
  S3_REGION: z.string().default('auto'),
  S3_BUCKET: z.string().optional().default(''),
  S3_ACCESS_KEY_ID: z.string().optional().default(''),
  S3_SECRET_ACCESS_KEY: z.string().optional().default(''),
  /** Public base URL for reading files, e.g. https://files.classora.in */
  S3_PUBLIC_URL: z.string().optional().default(''),
});

const parsed = schema.safeParse(process.env);
if (!parsed.success) {
  console.error('Invalid environment:', parsed.error.flatten().fieldErrors);
  process.exit(1);
}

const appHost = new URL(parsed.data.APP_URL).hostname.toLowerCase();

export const env = {
  ...parsed.data,
  APP_HOST: appHost,
  /** Every host that serves the main app (tenant comes from the path, not the host). */
  APP_HOSTS: [appHost, ...parsed.data.EXTRA_APP_HOSTS],
};
export const isProd = env.NODE_ENV === 'production';
