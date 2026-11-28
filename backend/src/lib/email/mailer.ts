/**
 * Low-level sending. Two senders that are never mixed:
 *   platformSender()   Classora's SMTP from env: onboarding emails to teachers/institutes.
 *   tenantSender(cfg)  An institute's own SMTP: emails to its students and staff.
 *
 * EMAIL_DELIVERY=log records messages in memory (tests, dev without SMTP) instead of sending.
 */
import { promises as dns } from 'node:dns';
import net from 'node:net';
import nodemailer, { type Transporter } from 'nodemailer';
import { env } from '../../config/env';
import { AppError } from '../errors';

export interface OutgoingEmail {
  to: string;
  toName?: string | null;
  subject: string;
  html: string;
  text: string;
  replyTo?: string | null;
}

export interface SmtpConfig {
  host: string;
  port: number;
  secure: boolean;
  username: string;
  password: string;
  fromName: string;
  fromEmail: string;
  replyTo?: string | null;
}

export interface Sender {
  from: string;
  send(msg: OutgoingEmail): Promise<{ messageId: string }>;
  verify(): Promise<void>;
}

/** Messages "sent" while EMAIL_DELIVERY=log (inspected by tests). */
export const loggedEmails: (OutgoingEmail & { from: string; via: 'platform' | 'tenant'; smtpHost: string })[] = [];

const quoteName = (n: string) => `"${n.replace(/["\\\r\n]/g, '')}"`;
const fromHeader = (name: string, email: string) => `${quoteName(name)} <${email}>`;

function buildSender(cfg: SmtpConfig, via: 'platform' | 'tenant'): Sender {
  const from = fromHeader(cfg.fromName, cfg.fromEmail);
  if (env.EMAIL_DELIVERY === 'log') {
    return {
      from,
      async send(msg) {
        loggedEmails.push({ ...msg, from, via, smtpHost: cfg.host, replyTo: msg.replyTo ?? cfg.replyTo ?? null });
        if (env.NODE_ENV !== 'test') console.log(`[email:log] ${via} ${from} → ${msg.to}: ${msg.subject}`);
        return { messageId: `log-${Date.now()}-${loggedEmails.length}` };
      },
      async verify() {},
    };
  }
  const transport: Transporter = nodemailer.createTransport({
    host: cfg.host,
    port: cfg.port,
    secure: cfg.secure, // 465: TLS from the start; 587: STARTTLS (required below)
    requireTLS: !cfg.secure,
    auth: { user: cfg.username, pass: cfg.password },
    connectionTimeout: 15_000,
    greetingTimeout: 10_000,
    socketTimeout: 30_000,
    tls: { minVersion: 'TLSv1.2' },
  });
  return {
    from,
    async send(msg) {
      const r = await transport.sendMail({
        from,
        to: msg.toName ? fromHeader(msg.toName, msg.to) : msg.to,
        subject: msg.subject,
        html: msg.html,
        text: msg.text,
        replyTo: msg.replyTo ?? cfg.replyTo ?? undefined,
      });
      return { messageId: r.messageId };
    },
    async verify() {
      await transport.verify();
    },
  };
}

// ── Platform sender ─────────────────────────────────────────────────────
export const platformEmailConfigured = () => Boolean(env.SMTP_HOST && env.SMTP_USER && env.SMTP_PASS);

function parseFrom(raw: string, fallbackEmail: string) {
  const m = raw.match(/^\s*"?([^"<]*)"?\s*<([^>]+)>\s*$/);
  return m ? { name: m[1].trim() || 'Classora', email: m[2].trim() } : { name: 'Classora', email: raw.trim() || fallbackEmail };
}

let platform: Sender | null = null;
export function platformSender(): Sender | null {
  if (!platformEmailConfigured()) return null;
  if (!platform) {
    const f = parseFrom(env.SMTP_FROM, env.SMTP_USER);
    platform = buildSender(
      { host: env.SMTP_HOST, port: env.SMTP_PORT, secure: env.SMTP_SECURE, username: env.SMTP_USER, password: env.SMTP_PASS, fromName: f.name, fromEmail: f.email },
      'platform',
    );
  }
  return platform;
}

// ── Tenant sender ───────────────────────────────────────────────────────
export const tenantSender = (cfg: SmtpConfig) => buildSender(cfg, 'tenant');

/** Mail submission ports only: stops the SMTP form being used to probe other services. */
export const ALLOWED_SMTP_PORTS = [25, 465, 587, 2525];

/** Private, loopback, link-local and other non-public addresses (IPv4 + IPv6). */
export function isPrivateAddress(ip: string): boolean {
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split('.').map(Number);
    return (
      a === 0 || a === 10 || a === 127 || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 198 && (b === 18 || b === 19)) || a >= 224
    );
  }
  const v6 = ip.toLowerCase();
  if (v6.startsWith('::ffff:')) return isPrivateAddress(v6.slice(7));
  return v6 === '::' || v6 === '::1' || v6.startsWith('fc') || v6.startsWith('fd') || v6.startsWith('fe80') || v6.startsWith('ff');
}

/**
 * An institute's SMTP host must be a public mail server. Blocks SSRF: pointing the
 * form at 127.0.0.1:6379 (Redis), the cloud metadata IP, or the internal network.
 */
export async function assertSafeSmtpHost(host: string, port: number) {
  if (!ALLOWED_SMTP_PORTS.includes(port)) {
    throw new AppError(400, 'SMTP_PORT_NOT_ALLOWED', `Use a mail port: ${ALLOWED_SMTP_PORTS.join(', ')} (usually 465 or 587)`);
  }
  const h = host.trim().toLowerCase().replace(/\.$/, '');
  if (h === 'localhost' || h.endsWith('.localhost') || h.endsWith('.local') || h.endsWith('.internal')) {
    throw new AppError(400, 'SMTP_HOST_NOT_ALLOWED', 'Use your email provider’s public SMTP server name');
  }
  if (net.isIP(h)) {
    if (isPrivateAddress(h)) throw new AppError(400, 'SMTP_HOST_NOT_ALLOWED', 'Use your email provider’s public SMTP server name');
    return;
  }
  if (env.EMAIL_DELIVERY === 'log') return; // tests/dev: don't depend on DNS
  let addrs: { address: string }[];
  try {
    addrs = await dns.lookup(h, { all: true });
  } catch {
    throw new AppError(400, 'SMTP_HOST_NOT_FOUND', `We couldn’t find the server “${host}”. Check the spelling.`);
  }
  if (!addrs.length || addrs.some((a) => isPrivateAddress(a.address))) {
    throw new AppError(400, 'SMTP_HOST_NOT_ALLOWED', 'Use your email provider’s public SMTP server name');
  }
}

/** Turns SMTP errors into advice a teacher can act on. Never includes the password. */
export function friendlySmtpError(e: unknown): string {
  const err = e as { code?: string; responseCode?: number; message?: string };
  const msg = (err.message ?? '').toLowerCase();
  if (err.code === 'EAUTH' || err.responseCode === 535 || msg.includes('username and password not accepted')) {
    return 'The email or password was not accepted. For Gmail, turn on 2-step verification and use an App Password, not your normal password.';
  }
  if (err.code === 'ETIMEDOUT' || err.code === 'ECONNECTION' || err.code === 'ESOCKET') {
    return 'Could not connect to the mail server. Check the server name and port (465 with SSL, or 587 without).';
  }
  if (err.code === 'EENVELOPE' || err.responseCode === 550 || err.responseCode === 553) {
    return 'The mail server refused the sender or recipient address. The “from” email usually has to be the same as the login email.';
  }
  return (err.message ?? 'Sending failed').slice(0, 300);
}
