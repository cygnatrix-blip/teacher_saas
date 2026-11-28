import { promises as dns } from 'node:dns';
import { randomBytes } from 'node:crypto';
import type { TenantDomain } from '@prisma/client';
import { env } from '../config/env';
import { prisma } from '../lib/prisma';
import { hmac } from '../lib/crypto';
import { invalidateTenantCache } from '../plugins/tenant';

/**
 * Custom domain lifecycle
 *
 *   requested ──DNS ok──▶ verified ──HTTPS probe ok──▶ active
 *       ▲                                                │
 *       └──────── (teacher/platform re-checks) ◀── failed ◀┘ (N consecutive failures)
 *   any ──remove──▶ disabled
 *
 * DNS ok = ownership TXT  _classora-challenge.<domain> = "classora-verify=<token>"
 *        + routing:  subdomain → CNAME CUSTOM_DOMAIN_TARGET,  apex → A CUSTOM_DOMAIN_IPS
 * verified/active domains are served; Caddy issues TLS on demand for them
 * (see /internal/domain-check).
 */

/** Hostname shape check (punycode/IDN must be submitted as xn--). */
export const DOMAIN_RE = /^(?=.{4,253}$)(?:(?!-)[a-z0-9-]{1,63}(?<!-)\.)+(?:[a-z]{2,63}|xn--[a-z0-9-]{1,59})$/;

/** Consecutive failed checks before an active domain stops serving (~1 day at 6h cadence + retries). */
const FAILS_BEFORE_DOWN = 4;

export const newVerificationToken = () => randomBytes(16).toString('hex');
export const challengeName = (domain: string) => `_classora-challenge.${domain}`;
const txtValue = (token: string) => `classora-verify=${token}`;

/** Two labels → apex. (Multi-part TLDs like .co.in: "rahul.co.in" has 3 labels, treated as sub;
 *  the A-record option is offered too, so either record type works.) */
export const looksApex = (domain: string) => domain.split('.').length === 2;

export function isBlockedDomain(domain: string) {
  return (
    env.APP_HOSTS.includes(domain) ||
    env.BLOCKED_DOMAIN_SUFFIXES.some((s) => domain === s || domain.endsWith(`.${s}`)) ||
    /^(localhost|.*\.local|.*\.internal|.*\.test|.*\.example|\d+\.\d+\.\d+\.\d+)$/.test(domain)
  );
}

/** Records the teacher (or our team, on their behalf) must create. */
export function dnsInstructions(d: Pick<TenantDomain, 'domain' | 'verificationToken' | 'verificationName'>) {
  const routing = looksApex(d.domain)
    ? env.CUSTOM_DOMAIN_IPS.map((ip) => ({ type: 'A', name: d.domain, value: ip, purpose: 'routing' }))
    : [{ type: 'CNAME', name: d.domain, value: env.CUSTOM_DOMAIN_TARGET, purpose: 'routing' }];
  return {
    records: [{ type: 'TXT', name: d.verificationName, value: txtValue(d.verificationToken), purpose: 'ownership' }, ...routing],
    notes: [
      'Remove any other A/AAAA/CNAME records on this name (old website hosting).',
      'If you use Cloudflare, set the routing record to "DNS only" (grey cloud).',
      'DNS changes can take up to 24–48 hours. We re-check automatically.',
    ],
  };
}

const norm = (h: string) => h.toLowerCase().replace(/\.$/, '');
const codeOf = (e: unknown) => (e as NodeJS.ErrnoException).code ?? 'ERROR';

async function checkOwnership(d: TenantDomain): Promise<string | null> {
  try {
    const records = (await dns.resolveTxt(d.verificationName)).map((chunks) => chunks.join(''));
    return records.includes(txtValue(d.verificationToken))
      ? null
      : `TXT ${d.verificationName} found but value doesn't match`;
  } catch (e) {
    return `TXT record ${d.verificationName} not found (${codeOf(e)})`;
  }
}

async function checkRouting(domain: string): Promise<string | null> {
  const target = norm(env.CUSTOM_DOMAIN_TARGET);
  // CNAME (subdomains)
  try {
    const cn = (await dns.resolveCname(domain)).map(norm);
    return cn.includes(target) ? null : `CNAME points to ${cn.join(', ')}; expected ${target}`;
  } catch (e) {
    if (!['ENODATA', 'ENOTFOUND'].includes(codeOf(e))) return `DNS lookup failed (${codeOf(e)})`;
  }
  // A / AAAA (apex)
  let v4: string[] = [];
  try {
    v4 = await dns.resolve4(domain);
  } catch (e) {
    return codeOf(e) === 'ENOTFOUND' ? 'Domain does not exist in DNS' : `No CNAME or A record yet (${codeOf(e)})`;
  }
  if (!env.CUSTOM_DOMAIN_IPS.length) return `Use a CNAME to ${target}`;
  const foreign = v4.filter((ip) => !env.CUSTOM_DOMAIN_IPS.includes(ip));
  if (foreign.length) return `A record(s) ${foreign.join(', ')} are not ours; expected ${env.CUSTOM_DOMAIN_IPS.join(', ')}`;
  try {
    const v6 = await dns.resolve6(domain);
    const bad = v6.filter((ip) => !env.CUSTOM_DOMAIN_IPV6.includes(ip));
    if (bad.length) return `Remove AAAA record(s) ${bad.join(', ')} (IPv6 visitors would reach the old host)`;
  } catch {
    /* no AAAA: fine */
  }
  return null;
}

/** Token the ping endpoint returns, proving the request reached US over HTTPS. */
export const pingToken = (host: string) => hmac(`domain-ping:${norm(host)}`).slice(0, 32);

async function probeHttps(domain: string): Promise<string | null> {
  if (!env.DOMAIN_HTTPS_PROBE) return null;
  try {
    const res = await fetch(`https://${domain}/.well-known/classora/ping`, { signal: AbortSignal.timeout(8000), redirect: 'manual' });
    const body = (await res.json().catch(() => ({}))) as { token?: string };
    return res.ok && body.token === pingToken(domain) ? null : `HTTPS reached a different server (status ${res.status})`;
  } catch (e) {
    return `HTTPS not ready yet (${(e as Error).name})`; // cert still being issued, or DNS cache
  }
}

/** Run all checks for one domain and move it through the lifecycle. */
export async function checkDomain(id: string) {
  const d = await prisma.tenantDomain.findUnique({ where: { id } });
  if (!d || d.status === 'disabled') return d;

  const dnsError = (await checkOwnership(d)) ?? (await checkRouting(d.domain));
  const now = new Date();

  let data: Partial<TenantDomain>;
  if (dnsError) {
    const fails = d.consecutiveFailures + 1;
    // Serving domains get a grace period: one bad lookup must not take a site down.
    const goDown = (d.status === 'active' || d.status === 'verified') && fails >= FAILS_BEFORE_DOWN;
    data = {
      consecutiveFailures: fails,
      checkError: dnsError.slice(0, 300),
      ...(goDown ? { status: 'failed', sslStatus: 'pending', isPrimary: false } : {}),
    };
  } else {
    const httpsError = await probeHttps(d.domain);
    data = {
      consecutiveFailures: 0,
      verifiedAt: d.verifiedAt ?? now,
      status: httpsError ? (d.status === 'active' ? 'active' : 'verified') : 'active',
      sslStatus: httpsError ? (d.status === 'active' ? d.sslStatus : 'pending') : 'issued',
      activatedAt: httpsError ? d.activatedAt : (d.activatedAt ?? now),
      checkError: httpsError,
    };
  }

  const updated = await prisma.tenantDomain.update({ where: { id }, data: { ...data, lastCheckedAt: now } });
  const wasServing = d.status === 'active' || d.status === 'verified';
  const isServing = updated.status === 'active' || updated.status === 'verified';
  if (wasServing !== isServing) await invalidateTenantCache({ hosts: [d.domain] });
  if (updated.status === 'active' || d.isPrimary) await ensurePrimary(d.tenantId);
  return updated;
}

/**
 * Poller cadence:
 *  - requested/failed: every run (10 min) for the first 72h, then hourly
 *  - verified (waiting for TLS): every run
 *  - active: every 6h
 */
export async function pollDomains(limit = 500) {
  const now = Date.now();
  const ago = (ms: number) => new Date(now - ms);
  const due = await prisma.tenantDomain.findMany({
    where: {
      OR: [
        { status: 'verified' },
        { status: { in: ['requested', 'failed'] }, createdAt: { gt: ago(72 * 3600_000) } },
        { status: { in: ['requested', 'failed'] }, OR: [{ lastCheckedAt: null }, { lastCheckedAt: { lt: ago(3600_000) } }] },
        { status: 'active', OR: [{ lastCheckedAt: null }, { lastCheckedAt: { lt: ago(6 * 3600_000) } }] },
      ],
    },
    orderBy: { lastCheckedAt: 'asc' },
    take: limit,
  });
  const result = { checked: due.length, active: 0, failed: 0 };
  for (const d of due) {
    const u = await checkDomain(d.id);
    if (u?.status === 'active') result.active++;
    if (u?.status === 'failed') result.failed++;
  }
  return result;
}

// ── Management (shared by teacher admin + platform team) ────────────────────

const MAX_DOMAINS_PER_TENANT = 4;
const SQUAT_AFTER_MS = 7 * 24 * 3600_000;

export class DomainError extends Error {
  constructor(public readonly status: number, public readonly code: string, message: string) {
    super(message);
  }
}

/** "https://WWW.Rahul.in/path" → "www.rahul.in"; IDN → punycode. Returns null if invalid. */
export function normalizeDomainInput(input: string): string | null {
  const raw = input.trim().toLowerCase().replace(/^[a-z]+:\/\//, '').replace(/[/?#].*$/, '').replace(/:\d+$/, '').replace(/\.$/, '');
  let ascii = raw;
  try {
    ascii = new URL(`http://${raw}`).hostname; // punycode conversion
  } catch {
    return null;
  }
  return DOMAIN_RE.test(ascii) ? ascii : null;
}

/** Sets the first active domain as primary if the tenant has none. */
export async function ensurePrimary(tenantId: string) {
  const has = await prisma.tenantDomain.findFirst({ where: { tenantId, isPrimary: true, status: 'active' } });
  if (has) return;
  const candidates = await prisma.tenantDomain.findMany({ where: { tenantId, status: 'active' }, orderBy: { activatedAt: 'asc' } });
  // Prefer the apex ("rahul.in") over "www.rahul.in" as the canonical name.
  const pickOne = candidates.find((c) => !c.domain.startsWith('www.')) ?? candidates[0];
  if (pickOne) await setPrimaryDomain(tenantId, pickOne.id);
}

export async function setPrimaryDomain(tenantId: string, id: string) {
  await prisma.$transaction([
    prisma.tenantDomain.updateMany({ where: { tenantId, isPrimary: true }, data: { isPrimary: false } }),
    prisma.tenantDomain.update({ where: { id }, data: { isPrimary: true } }),
  ]);
}

async function claim(tenantId: string, domain: string, byUserId: string) {
  const existing = await prisma.tenantDomain.findUnique({ where: { domain } });
  const fresh = {
    tenantId,
    status: 'requested' as const,
    verificationToken: newVerificationToken(),
    verificationName: challengeName(domain),
    isPrimary: false,
    sslStatus: 'pending' as const,
    verifiedAt: null,
    activatedAt: null,
    lastCheckedAt: null,
    checkError: null,
    consecutiveFailures: 0,
    requestedByUserId: byUserId,
  };
  if (!existing) return prisma.tenantDomain.create({ data: { domain, ...fresh } });
  if (existing.tenantId === tenantId && existing.status !== 'disabled') {
    throw new DomainError(409, 'DOMAIN_ALREADY_ADDED', `${domain} is already added`);
  }
  // Another account's row can be taken over only if it never worked / was abandoned.
  // Ownership is re-proven with a NEW token, so a takeover can't hijack a live site.
  const abandoned =
    existing.status === 'disabled' ||
    ((existing.status === 'requested' || existing.status === 'failed') && Date.now() - existing.updatedAt.getTime() > SQUAT_AFTER_MS);
  if (existing.tenantId !== tenantId && !abandoned) {
    throw new DomainError(409, 'DOMAIN_IN_USE', `${domain} is connected to another account. Contact support if you own it.`);
  }
  const row = await prisma.tenantDomain.update({ where: { id: existing.id }, data: fresh });
  await invalidateTenantCache({ hosts: [domain] });
  return row;
}

/** Request a custom domain (and optionally its www twin). */
export async function requestDomain(tenantId: string, rawDomain: string, opts: { includeWww: boolean; byUserId: string }) {
  const domain = normalizeDomainInput(rawDomain);
  if (!domain) throw new DomainError(400, 'INVALID_DOMAIN', 'Enter a valid domain like rahulclasses.in');
  if (isBlockedDomain(domain)) throw new DomainError(400, 'DOMAIN_NOT_ALLOWED', 'This domain cannot be used');

  const names = [domain];
  if (opts.includeWww && looksApex(domain)) names.push(`www.${domain}`);
  if (looksApex(domain) && !env.CUSTOM_DOMAIN_IPS.length) {
    throw new DomainError(400, 'APEX_NOT_SUPPORTED', `Root domains need A records, which aren't available yet. Use www.${domain}.`);
  }

  const inUse = await prisma.tenantDomain.count({ where: { tenantId, status: { not: 'disabled' } } });
  if (inUse + names.length > MAX_DOMAINS_PER_TENANT) {
    throw new DomainError(409, 'DOMAIN_LIMIT', `You can connect up to ${MAX_DOMAINS_PER_TENANT} domains`);
  }
  const rows = [];
  for (const n of names) rows.push(await claim(tenantId, n, opts.byUserId));
  return rows;
}

export async function disableDomain(tenantId: string, id: string) {
  const d = await prisma.tenantDomain.findFirst({ where: { id, tenantId } });
  if (!d) return null;
  const u = await prisma.tenantDomain.update({ where: { id }, data: { status: 'disabled', isPrimary: false, sslStatus: 'pending' } });
  await invalidateTenantCache({ hosts: [d.domain] });
  await ensurePrimary(tenantId);
  return u;
}
