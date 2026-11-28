import { promises as dns } from 'node:dns';
import { randomBytes } from 'node:crypto';
import type { TenantDomain } from '@prisma/client';
import { env } from '../config/env';
import { prisma } from '../lib/prisma';
import { hmac } from '../lib/crypto';
import { invalidateTenantCache } from '../plugins/tenant';
import { notify } from './notify.service';

/**
 * Custom domain lifecycle
 *
 *   requested ──DNS ok──▶ verified ──HTTPS probe ok──▶ active
 *       ▲                                                │
 *       └──────── (teacher/platform re-checks) ◀── failed ◀┘ (N consecutive failures)
 *   any ──remove──▶ disabled
 *
 * DNS ok = ownership TXT  _classora-challenge.<domain> = "classora-verify=<token>"
 *        + routing: the name ends at our server. Either a CNAME to CUSTOM_DOMAIN_TARGET,
 *          or A records (directly, or through a CNAME such as www → apex) that are all
 *          CUSTOM_DOMAIN_IPS.
 * The TXT record matters: our server IP is shared hosting, so "points to our IP" alone
 * doesn't prove the institute owns the domain.
 *
 * HTTPS (CUSTOM_DOMAIN_HOSTING):
 *   auto_tls: Caddy issues TLS on demand for verified domains (see /internal/domain-check).
 *   parked:   after DNS is ok the domain waits for the platform team to add it as a
 *             parked domain in the hosting panel and press "Mark as parked"; the host
 *             then issues the certificate and the HTTPS probe makes it active.
 */

/** Hostname shape check (punycode/IDN must be submitted as xn--). */
export const DOMAIN_RE = /^(?=.{4,253}$)(?:(?!-)[a-z0-9-]{1,63}(?<!-)\.)+(?:[a-z]{2,63}|xn--[a-z0-9-]{1,59})$/;

/** Consecutive failed checks before an active domain stops serving (~1 day at 6h cadence + retries). */
const FAILS_BEFORE_DOWN = 4;

export const newVerificationToken = () => randomBytes(16).toString('hex');
export const challengeName = (domain: string) => `_classora-challenge.${domain}`;
const txtValue = (token: string) => `classora-verify=${token}`;

/** The domain itself, not a subdomain: "rahul.in", "rahul.co.in" (see zoneOf). */
export const looksApex = (domain: string) => domain === zoneOf(domain);

export function isBlockedDomain(domain: string) {
  return (
    env.APP_HOSTS.includes(domain) ||
    env.BLOCKED_DOMAIN_SUFFIXES.some((s) => domain === s || domain.endsWith(`.${s}`)) ||
    /^(localhost|.*\.local|.*\.internal|.*\.test|.*\.example|\d+\.\d+\.\d+\.\d+)$/.test(domain)
  );
}

/** TXT ownership proof is needed unless a person parks every domain by hand (parked hosting). */
export const txtRequired = () => env.CUSTOM_DOMAIN_VERIFY_TXT || env.CUSTOM_DOMAIN_HOSTING !== 'parked';

/** Second-level labels under country codes that are sold like TLDs (rahul.co.in). */
const SECOND_LEVEL = new Set(['co', 'com', 'net', 'org', 'ac', 'edu', 'gov', 'res', 'gen', 'firm', 'ind']);

/** Best guess of the DNS zone a name lives in: "www.rahul.co.in" → "rahul.co.in". */
export function zoneOf(domain: string) {
  const l = domain.split('.');
  const n = l.length >= 3 && l[l.length - 1].length === 2 && SECOND_LEVEL.has(l[l.length - 2]) ? 3 : 2;
  return l.slice(-n).join('.');
}

/** What most DNS panels want in "Host": the name without the zone ("@" for the zone itself). */
export function hostLabel(name: string, zone: string) {
  return name === zone ? '@' : name.endsWith(`.${zone}`) ? name.slice(0, -(zone.length + 1)) : name;
}

/** Records the teacher (or our team, on their behalf) must create. */
export function dnsInstructions(d: Pick<TenantDomain, 'domain' | 'verificationToken' | 'verificationName'>) {
  const routing = looksApex(d.domain)
    ? env.CUSTOM_DOMAIN_IPS.map((ip) => ({ type: 'A', name: d.domain, value: ip, purpose: 'routing' }))
    : [{ type: 'CNAME', name: d.domain, value: env.CUSTOM_DOMAIN_TARGET, purpose: 'routing' }];
  const www = d.domain.startsWith('www.') ? d.domain.slice(4) : null;
  const zone = zoneOf(d.domain);
  const ownership = txtRequired() ? [{ type: 'TXT', name: d.verificationName, value: txtValue(d.verificationToken), purpose: 'ownership' }] : [];
  const records = [...ownership, ...routing];
  return {
    zone,
    // host = what to type in "Host"/"Name" in most DNS panels (Namecheap, GoDaddy, Hostinger…)
    records: records.map((r) => ({ ...r, host: hostLabel(r.name, zone) })),
    notes: [
      `In "Host" type only the part shown (like ${hostLabel(records[0]?.name ?? d.domain, zone)}), not the full name: your DNS panel adds .${zone} itself.`,
      'Remove any other A/AAAA/CNAME records on this name (old website hosting).',
      ...(env.CUSTOM_DOMAIN_IPV6.length ? [] : ['Don’t add an AAAA (IPv6) record: visitors using IPv6 would not reach your site.']),
      ...(www && env.CUSTOM_DOMAIN_IPS.length ? [`Already pointing ${www} to us with an A record? Then a CNAME from ${d.domain} to ${www} works too.`] : []),
      'If you use Cloudflare, set the routing record to "DNS only" (grey cloud).',
      'DNS changes can take up to 24–48 hours. We re-check automatically.',
    ],
  };
}

const norm = (h: string) => h.toLowerCase().replace(/\.$/, '');
const codeOf = (e: unknown) => (e as NodeJS.ErrnoException).code ?? 'ERROR';

const txtHas = async (name: string, value: string) => {
  try {
    return (await dns.resolveTxt(name)).some((chunks) => chunks.join('') === value);
  } catch {
    return false;
  }
};

async function checkOwnership(d: TenantDomain): Promise<string | null> {
  const want = txtValue(d.verificationToken);
  try {
    const records = (await dns.resolveTxt(d.verificationName)).map((chunks) => chunks.join(''));
    return records.includes(want) ? null : `TXT ${d.verificationName} found but value doesn't match`;
  } catch (e) {
    // The most common mistake: the full name typed in "Host", so the panel added the domain again.
    const zone = zoneOf(d.domain);
    if (await txtHas(`${d.verificationName}.${zone}`, want)) {
      return `The TXT record was saved as ${d.verificationName}.${zone} (the domain twice). In your DNS panel set Host to "${hostLabel(d.verificationName, zone)}" only.`;
    }
    return `TXT record ${d.verificationName} not found (${codeOf(e)})`;
  }
}

async function checkRouting(domain: string): Promise<string | null> {
  const target = norm(env.CUSTOM_DOMAIN_TARGET);
  let cn: string[] = [];
  try {
    cn = (await dns.resolveCname(domain)).map(norm);
  } catch (e) {
    if (!['ENODATA', 'ENOTFOUND'].includes(codeOf(e))) return `DNS lookup failed (${codeOf(e)})`;
  }
  if (cn.includes(target)) return null;
  // Anything else (A records, or a CNAME such as www → apex) must end at our IPs.
  let v4: string[] = [];
  try {
    v4 = await dns.resolve4(domain); // follows CNAMEs
  } catch (e) {
    return codeOf(e) === 'ENOTFOUND' ? 'Domain does not exist in DNS' : `No CNAME or A record yet (${codeOf(e)})`;
  }
  if (!env.CUSTOM_DOMAIN_IPS.length) return cn.length ? `CNAME points to ${cn.join(', ')}; expected ${target}` : `Use a CNAME to ${target}`;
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

export const AWAITING_PARKING = 'DNS is correct. Waiting for the Classora team to connect the domain on our server (usually within one working day).';

/** Platform team: the domain is now a parked domain on the web server (or no longer). */
export async function markParked(id: string, parked: boolean) {
  const d = await prisma.tenantDomain.findUnique({ where: { id } });
  if (!d || d.status === 'disabled') return null;
  await prisma.tenantDomain.update({ where: { id }, data: { parkedAt: parked ? (d.parkedAt ?? new Date()) : null } });
  return checkDomain(id);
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

  const dnsError = (txtRequired() ? await checkOwnership(d) : null) ?? (await checkRouting(d.domain));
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
  } else if (env.CUSTOM_DOMAIN_HOSTING === 'parked' && !d.parkedAt) {
    // DNS is right; the platform team still has to add it on the web server.
    data = {
      consecutiveFailures: 0,
      verifiedAt: d.verifiedAt ?? now,
      status: d.status === 'active' ? 'active' : 'verified',
      sslStatus: 'pending',
      checkError: AWAITING_PARKING,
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
  if (!d.verifiedAt && updated.verifiedAt && env.CUSTOM_DOMAIN_HOSTING === 'parked' && !d.parkedAt) {
    await notify.domainNeedsParking(updated.id);
  }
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
    parkedAt: null,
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
