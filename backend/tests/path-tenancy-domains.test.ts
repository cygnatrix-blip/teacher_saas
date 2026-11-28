import { promises as dnsPromises } from 'node:dns';
import { randomBytes } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { checkDomain, pingToken } from '../src/services/domain.service';
import { env } from '../src/config/env';
import { APP_HOST, auth, createTenant, createUser, makeApp, prisma, tokenFor } from './helpers';

const uid = () => randomBytes(3).toString('hex');
const dnsErr = (code: string) => Object.assign(new Error(code), { code });

let app: FastifyInstance;
let platformToken: string;

beforeAll(async () => {
  app = await makeApp();
  const admin = await prisma.user.create({ data: { phone: `+9180${String(Date.now()).slice(-8)}`, name: 'Admin', isPlatformAdmin: true } });
  platformToken = tokenFor(admin.id, true);
});
afterAll(() => app.close());
afterEach(() => vi.restoreAllMocks());

describe('path-based tenancy (classora.cygnatrix.com/<slug>)', () => {
  it('resolves the tenant from /api/v1/t/<slug> on the app host', async () => {
    const T = await createTenant();
    const site = await app.inject({ method: 'GET', url: `${T.path}/public/site`, headers: { host: APP_HOST } });
    expect(site.statusCode).toBe(200);
    expect(site.json().tenant).toMatchObject({ slug: T.slug, canonicalUrl: `https://${T.host}` });

    const dash = await app.inject({ method: 'GET', url: `${T.path}/admin/dashboard`, headers: auth(T.token, APP_HOST) });
    expect(dash.statusCode).toBe(200);
  });

  it('isolates tenants by path', async () => {
    const A = await createTenant();
    const B = await createTenant();
    const r = await app.inject({ method: 'GET', url: `${B.path}/admin/dashboard`, headers: auth(A.token, APP_HOST) });
    expect(r.statusCode).toBe(403);
    expect(r.json().code).toBe('NOT_A_MEMBER');
  });

  it('404s unknown slugs; requires a tenant for tenant routes; rejects slug/host mismatch', async () => {
    const A = await createTenant();
    const B = await createTenant();
    expect((await app.inject({ method: 'GET', url: '/api/v1/t/no-such-teacher/public/site', headers: { host: APP_HOST } })).json().code).toBe('TENANT_NOT_FOUND');
    expect((await app.inject({ method: 'GET', url: '/api/v1/public/site', headers: { host: APP_HOST } })).json().code).toBe('TENANT_REQUIRED');
    // On A's custom domain you can't reach B by path.
    const cross = await app.inject({ method: 'GET', url: `${B.path}/public/site`, headers: { host: A.host } });
    expect(cross.statusCode).toBe(404);
  });
});

describe('teacher onboarding and platform approval', () => {
  const signup = (token: string, body: object) =>
    app.inject({ method: 'POST', url: '/api/v1/teacher-signup', headers: auth(token, APP_HOST), payload: body });

  it('apply → pending (not live) → approve → live at /<slug>', async () => {
    const u = await createUser('Applicant');
    const token = tokenFor(u.id);
    const id = uid();

    const reserved = await app.inject({ method: 'GET', url: '/api/v1/teacher-signup/slug-available?slug=Admin', headers: { host: APP_HOST } });
    expect(reserved.json()).toMatchObject({ available: false, reason: 'This name is reserved' });

    const r = await signup(token, { instituteName: 'Rahul Maths', slug: `Rahul Maths ${id}`, subject: 'Maths' });
    expect(r.statusCode).toBe(201);
    const appn = r.json().application;
    expect(appn).toMatchObject({ slug: `rahul-maths-${id}`, status: 'pending', url: null });

    const taken = await app.inject({ method: 'GET', url: `/api/v1/teacher-signup/slug-available?slug=${appn.slug}`, headers: { host: APP_HOST } });
    expect(taken.json().available).toBe(false);
    expect((await signup(token, { instituteName: 'Second', slug: `second-${id}` })).json().code).toBe('APPLICATION_EXISTS');

    // Not live yet — not even for the owner.
    expect((await app.inject({ method: 'GET', url: `/api/v1/t/${appn.slug}/public/site`, headers: { host: APP_HOST } })).statusCode).toBe(404);
    expect((await app.inject({ method: 'GET', url: `/api/v1/t/${appn.slug}/admin/dashboard`, headers: auth(token, APP_HOST) })).statusCode).toBe(404);

    // Only platform admins, only on the app host.
    expect((await app.inject({ method: 'POST', url: `/api/v1/platform/tenants/${appn.id}/approve`, headers: auth(token, APP_HOST) })).statusCode).toBe(403);
    const someDomain = (await createTenant()).host;
    expect((await app.inject({ method: 'POST', url: `/api/v1/platform/tenants/${appn.id}/approve`, headers: auth(platformToken, someDomain) })).statusCode).toBe(404);

    const ok = await app.inject({ method: 'POST', url: `/api/v1/platform/tenants/${appn.id}/approve`, headers: auth(platformToken, APP_HOST) });
    expect(ok.statusCode).toBe(200);
    expect(ok.json().url).toBe(`https://classora.cygnatrix.com/${appn.slug}`);

    // Negative cache was cleared on approval: live immediately.
    expect((await app.inject({ method: 'GET', url: `/api/v1/t/${appn.slug}/public/site`, headers: { host: APP_HOST } })).statusCode).toBe(200);
    expect((await app.inject({ method: 'GET', url: `/api/v1/t/${appn.slug}/admin/dashboard`, headers: auth(token, APP_HOST) })).statusCode).toBe(200);
  });

  it('reject → teacher sees reason → fixes and resubmits', async () => {
    const u = await createUser('Applicant2');
    const token = tokenFor(u.id);
    const appn = (await signup(token, { instituteName: 'X Classes', slug: `x-classes-${uid()}` })).json().application;

    const rej = await app.inject({ method: 'POST', url: `/api/v1/platform/tenants/${appn.id}/reject`, headers: auth(platformToken, APP_HOST), payload: { reason: 'Please add your subject' } });
    expect(rej.statusCode).toBe(200);
    const mine = await app.inject({ method: 'GET', url: '/api/v1/teacher-signup/applications', headers: auth(token, APP_HOST) });
    expect(mine.json().items[0]).toMatchObject({ status: 'rejected', rejectionReason: 'Please add your subject' });

    const fix = await app.inject({ method: 'PATCH', url: `/api/v1/teacher-signup/applications/${appn.id}`, headers: auth(token, APP_HOST), payload: { subject: 'Chemistry' } });
    expect(fix.json().application.status).toBe('pending');
  });

  it('renaming a slug keeps the old link working (308)', async () => {
    const T = await createTenant();
    const next = `renamed-${uid()}`;
    const r = await app.inject({ method: 'PATCH', url: `/api/v1/platform/tenants/${T.tenant.id}`, headers: auth(platformToken, APP_HOST), payload: { slug: next } });
    expect(r.statusCode).toBe(200);
    const old = await app.inject({ method: 'GET', url: `${T.path}/public/site`, headers: { host: APP_HOST } });
    expect(old.statusCode).toBe(308);
    expect(old.headers.location).toBe(`/api/v1/t/${next}/public/site`);
    expect((await app.inject({ method: 'GET', url: `/api/v1/t/${next}/public/site`, headers: { host: APP_HOST } })).statusCode).toBe(200);
  });
});

describe('custom domain lifecycle', () => {
  const addDomain = (T: Awaited<ReturnType<typeof createTenant>>, domain: string, includeWww = true) =>
    app.inject({ method: 'POST', url: `${T.path}/admin/domains`, headers: auth(T.token, APP_HOST), payload: { domain, includeWww } });

  /** Simulate correctly configured DNS for `domain` (apex via A, www via CNAME). */
  async function mockGoodDns(domain: string) {
    const rows = await prisma.tenantDomain.findMany({ where: { domain: { in: [domain, `www.${domain}`] } } });
    const txt = new Map(rows.map((r) => [r.verificationName, `classora-verify=${r.verificationToken}`]));
    vi.spyOn(dnsPromises, 'resolveTxt').mockImplementation(async (name: string) => {
      const v = txt.get(name);
      if (!v) throw dnsErr('ENODATA');
      return [[v]];
    });
    vi.spyOn(dnsPromises, 'resolveCname').mockImplementation(async (name: string) => {
      if (name.startsWith('www.')) return ['custom.classora.cygnatrix.com'];
      throw dnsErr('ENODATA');
    });
    vi.spyOn(dnsPromises, 'resolve4').mockResolvedValue(['203.0.113.10']);
    vi.spyOn(dnsPromises, 'resolve6').mockRejectedValue(dnsErr('ENODATA'));
  }

  it('requires a plan with custom domains and blocks our own zones', async () => {
    const free = await createTenant('free');
    expect((await addDomain(free, `free-${uid()}.in`)).json().code).toBe('PLAN_UPGRADE_REQUIRED');
    const pro = await createTenant('pro');
    expect((await addDomain(pro, 'evil.cygnatrix.com')).json().code).toBe('DOMAIN_NOT_ALLOWED');
    expect((await addDomain(pro, 'not a domain')).json().code).toBe('INVALID_DOMAIN');
  });

  it('requested → (TXT + A/CNAME) → active → serves; grace period; failed; removed', async () => {
    const T = await createTenant('pro');
    const domain = `coaching-${uid()}.in`;

    const r = await addDomain(T, `https://${domain.toUpperCase()}/home`);
    expect(r.statusCode).toBe(201);
    const [apex, www] = r.json().items;
    expect(apex).toMatchObject({ domain, status: 'requested' });
    expect(www.domain).toBe(`www.${domain}`);
    expect(apex.dns.records).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ type: 'TXT', name: `_classora-challenge.${domain}` }),
        expect.objectContaining({ type: 'A', value: '203.0.113.10' }),
      ]),
    );
    expect(www.dns.records).toEqual(expect.arrayContaining([expect.objectContaining({ type: 'CNAME', value: 'custom.classora.cygnatrix.com' })]));

    // Another tenant can't claim it.
    const other = await createTenant('pro');
    expect((await addDomain(other, domain, false)).json().code).toBe('DOMAIN_IN_USE');

    // Not serving and no TLS until verified.
    expect((await app.inject({ method: 'GET', url: '/api/v1/public/site', headers: { host: domain } })).json().code).toBe('TENANT_REQUIRED');
    expect((await app.inject({ method: 'GET', url: `/internal/domain-check?domain=${domain}`, headers: { host: 'localhost' } })).statusCode).toBe(404);

    // Wrong TXT → stays requested with a clear problem.
    vi.spyOn(dnsPromises, 'resolveTxt').mockResolvedValue([['classora-verify=wrong']]);
    const bad = await app.inject({ method: 'POST', url: `${T.path}/admin/domains/${apex.id}/verify`, headers: auth(T.token, APP_HOST) });
    expect(bad.json().domain).toMatchObject({ status: 'requested' });
    expect(bad.json().domain.problem).toContain('TXT');
    vi.restoreAllMocks();

    // Correct DNS → active (HTTPS probe disabled in tests).
    await mockGoodDns(domain);
    const good = await checkDomain(apex.id);
    expect(good).toMatchObject({ status: 'active', sslStatus: 'issued' });
    expect((await checkDomain(www.id))?.status).toBe('active');

    const site = await app.inject({ method: 'GET', url: '/api/v1/public/site', headers: { host: domain } });
    expect(site.statusCode).toBe(200);
    expect(site.json().tenant.slug).toBe(T.slug);
    expect((await app.inject({ method: 'GET', url: `/internal/domain-check?domain=${domain}`, headers: { host: 'localhost' } })).statusCode).toBe(200);

    const ping = await app.inject({ method: 'GET', url: '/.well-known/classora/ping', headers: { host: domain } });
    expect(ping.json().token).toBe(pingToken(domain));
    vi.restoreAllMocks();

    // DNS breaks: grace period of 3 failures, 4th takes it down.
    vi.spyOn(dnsPromises, 'resolveTxt').mockRejectedValue(dnsErr('ENOTFOUND'));
    for (let i = 0; i < 3; i++) expect((await checkDomain(apex.id))?.status).toBe('active');
    expect((await checkDomain(apex.id))?.status).toBe('failed');
    expect((await app.inject({ method: 'GET', url: '/api/v1/public/site', headers: { host: domain } })).json().code).toBe('TENANT_REQUIRED');
    vi.restoreAllMocks();

    // Teacher removes www: soft delete.
    const del = await app.inject({ method: 'DELETE', url: `${T.path}/admin/domains/${www.id}`, headers: auth(T.token, APP_HOST) });
    expect(del.statusCode).toBe(204);
    expect((await prisma.tenantDomain.findUniqueOrThrow({ where: { id: www.id } })).status).toBe('disabled');
    expect((await app.inject({ method: 'GET', url: '/api/v1/public/site', headers: { host: `www.${domain}` } })).json().code).toBe('TENANT_REQUIRED');
  });

  it('www can CNAME to the apex: what counts is that the name ends at our IPs', async () => {
    const T = await createTenant('pro');
    const domain = `alias-${uid()}.in`;
    const [, www] = (await addDomain(T, domain)).json().items;
    await mockGoodDns(domain);
    vi.spyOn(dnsPromises, 'resolveCname').mockResolvedValue([domain]); // www → apex
    expect(await checkDomain(www.id)).toMatchObject({ status: 'active' });

    // …but a CNAME that ends somewhere else is refused, with the reason.
    vi.spyOn(dnsPromises, 'resolve4').mockResolvedValue(['198.51.100.7']);
    const row = await prisma.tenantDomain.update({ where: { id: www.id }, data: { status: 'requested', verifiedAt: null } });
    const r = await checkDomain(row.id);
    expect(r).toMatchObject({ status: 'requested' });
    expect(r?.checkError).toContain('198.51.100.7');
  });

  it('parked hosting without TXT (CurePlus style): A record only, the parking step is the check', async () => {
    const saved = { mode: env.CUSTOM_DOMAIN_HOSTING, txt: env.CUSTOM_DOMAIN_VERIFY_TXT };
    env.CUSTOM_DOMAIN_HOSTING = 'parked';
    env.CUSTOM_DOMAIN_VERIFY_TXT = false;
    try {
      const T = await createTenant('pro');
      const domain = `notxt-${uid()}.in`;
      const [apex] = (await addDomain(T, domain, false)).json().items;
      expect(apex.dns.records.map((r: { type: string }) => r.type)).toEqual(['A']);
      vi.spyOn(dnsPromises, 'resolveTxt').mockRejectedValue(dnsErr('ENOTFOUND')); // no TXT at all
      vi.spyOn(dnsPromises, 'resolveCname').mockRejectedValue(dnsErr('ENODATA'));
      vi.spyOn(dnsPromises, 'resolve4').mockResolvedValue(['203.0.113.10']);
      vi.spyOn(dnsPromises, 'resolve6').mockRejectedValue(dnsErr('ENODATA'));
      expect(await checkDomain(apex.id)).toMatchObject({ status: 'verified', parkedAt: null });
      const parked = await app.inject({ method: 'POST', url: `/api/v1/platform/domains/${apex.id}/parked`, headers: auth(platformToken, APP_HOST), payload: { parked: true } });
      expect(parked.json().domain.status).toBe('active');
    } finally {
      env.CUSTOM_DOMAIN_HOSTING = saved.mode;
      env.CUSTOM_DOMAIN_VERIFY_TXT = saved.txt;
    }
  });

  it('TXT stays required with on-demand TLS even if switched off', async () => {
    const saved = env.CUSTOM_DOMAIN_VERIFY_TXT;
    env.CUSTOM_DOMAIN_VERIFY_TXT = false;
    try {
      const T = await createTenant('pro');
      const [apex] = (await addDomain(T, `tls-${uid()}.in`, false)).json().items;
      expect(apex.dns.records[0].type).toBe('TXT');
    } finally {
      env.CUSTOM_DOMAIN_VERIFY_TXT = saved;
    }
  });

  it('shows the short Host to type, and spots the "domain typed twice" mistake', async () => {
    const T = await createTenant('pro');
    const domain = `twice-${uid()}.co.in`;
    const [apex, www] = (await addDomain(T, domain)).json().items;
    expect(apex.dns.zone).toBe(domain);
    expect(apex.dns.records).toEqual(expect.arrayContaining([expect.objectContaining({ type: 'TXT', host: '_classora-challenge' }), expect.objectContaining({ type: 'A', host: '@' })]));
    expect(www.dns.records).toEqual(expect.arrayContaining([expect.objectContaining({ type: 'TXT', host: '_classora-challenge.www' }), expect.objectContaining({ type: 'CNAME', host: 'www' })]));

    const row = await prisma.tenantDomain.findUniqueOrThrow({ where: { id: apex.id } });
    vi.spyOn(dnsPromises, 'resolveTxt').mockImplementation(async (name: string) => {
      if (name === `${row.verificationName}.${domain}`) return [[`classora-verify=${row.verificationToken}`]];
      throw dnsErr('ENOTFOUND');
    });
    const r = await checkDomain(apex.id);
    expect(r?.status).toBe('requested');
    expect(r?.checkError).toContain('Host to "_classora-challenge" only');
  });

  it('parked hosting (Hostinger): DNS ok → waits for "Mark as parked" → HTTPS → active', async () => {
    const mode = env.CUSTOM_DOMAIN_HOSTING;
    env.CUSTOM_DOMAIN_HOSTING = 'parked';
    try {
      const T = await createTenant('pro');
      const domain = `parked-${uid()}.in`;
      const [apex] = (await addDomain(T, domain, false)).json().items;
      await mockGoodDns(domain);

      // DNS right, not on the server yet: served over HTTP, HTTPS pending, clear next step.
      const waiting = await checkDomain(apex.id);
      expect(waiting).toMatchObject({ status: 'verified', sslStatus: 'pending', parkedAt: null });
      expect(waiting?.checkError).toContain('Waiting for the Classora team');
      const outbox = await prisma.emailOutbox.findMany({ where: { template: 'admin.domain_parking', tenantId: T.tenant.id } });
      expect(outbox.length).toBeGreaterThan(0);
      expect(outbox[0].subject).toContain(domain);

      // Platform queue says how domains are hosted; the institute can't mark it parked.
      const q = await app.inject({ method: 'GET', url: `/api/v1/platform/domains?search=${domain}`, headers: auth(platformToken, APP_HOST) });
      expect(q.json().hosting).toMatchObject({ mode: 'parked' });
      const notAllowed = await app.inject({ method: 'POST', url: `/api/v1/platform/domains/${apex.id}/parked`, headers: auth(T.token, APP_HOST), payload: { parked: true } });
      expect(notAllowed.statusCode).toBe(403);

      // Super admin parked it in hPanel → HTTPS probe (off in tests) → active.
      const parked = await app.inject({ method: 'POST', url: `/api/v1/platform/domains/${apex.id}/parked`, headers: auth(platformToken, APP_HOST), payload: { parked: true } });
      expect(parked.statusCode).toBe(200);
      expect(parked.json().domain).toMatchObject({ status: 'active', sslStatus: 'issued' });
      expect(parked.json().domain.parkedAt).toBeTruthy();
      expect(await prisma.auditLog.count({ where: { action: 'domain.parked', entityId: apex.id } })).toBe(1);
    } finally {
      env.CUSTOM_DOMAIN_HOSTING = mode;
    }
  });

  it('platform team sees the domain queue with DNS instructions', async () => {
    const T = await createTenant('pro');
    const domain = `queue-${uid()}.in`;
    await addDomain(T, domain, false);
    const q = await app.inject({ method: 'GET', url: `/api/v1/platform/domains?status=requested&search=${domain}`, headers: auth(platformToken, APP_HOST) });
    expect(q.statusCode).toBe(200);
    expect(q.json().items[0]).toMatchObject({ domain, status: 'requested', tenant: { slug: T.slug } });
    expect(q.json().items[0].dns.records.length).toBeGreaterThan(0);
  });
});
