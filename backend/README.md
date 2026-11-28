# Classora Backend

Fastify + TypeScript + Prisma (MySQL) + Redis/BullMQ. Multi-tenant SaaS for teachers.

## Setup

```bash
cp .env.example .env     # DATABASE_URL (URL-encode special chars: @ → %40), secrets
npm install
npm run db:migrate       # prisma migrate deploy (non-destructive)
npm run db:seed          # WIPES and seeds demo data (refuses in production)
npm run dev              # API on :4000
npm run worker           # background jobs (needs REDIS_URL)
npm test                 # vitest against <db>_test (migrated automatically)
```

Run a job once without Redis: `npm run job -- invoices [YYYY-MM] | reminders | domains | cleanup | exams`.

Tests: `npm run test:unit` (no database) · `npm test` (unit + integration, needs MySQL) · `npm run typecheck` (src + tests).

**New developers: start with [docs/ARCHITECTURE.md](../docs/ARCHITECTURE.md).** Feature status vs the product blueprint: [docs/BLUEPRINT_GAP_ANALYSIS.md](../docs/BLUEPRINT_GAP_ANALYSIS.md).

## Online exams

Teachers build timed exams (MCQ single/multiple, true/false, numeric, short text, written) for one or more batches; students take them at `/<slug>/app/exams`. The server fixes each attempt's deadline, auto-grades on submit, auto-submits expired attempts (lazily and via the `exams:finalize` job, every minute), and never sends answer keys before results are visible. Details: [docs/ARCHITECTURE.md §8](../docs/ARCHITECTURE.md#8-online-exams).

## How tenants are addressed

| Where | Page URL | API base | Tenant comes from |
|---|---|---|---|
| Main app | `https://classora.cygnatrix.com/<slug>/…` | `/api/v1/t/<slug>/…` | URL path |
| Custom domain | `https://rahulclasses.in/…` | `/api/v1/…` | `Host` header |
| Main app, no tenant | `/login`, `/teacher-signup`, `/platform` | `/api/v1/auth`, `/teacher-signup`, `/platform` | — |

- The API is served **same-origin** on every host (the proxy routes `/api` to this server), so production needs no CORS.
- Only **active** (approved) tenants resolve. Pending, rejected and suspended tenants return 404.
- After a slug rename, the old slug returns **308** with the new location, so shared links keep working.
- Slug rules (`src/lib/slug.ts`): 3–40 chars, `a-z 0-9 -`. Every top-level frontend route is reserved (`login`, `admin`, `app`, `platform`, …).

### Frontend changes this requires
Tenant pages move under `/:slug` (`/:slug`, `/:slug/app/*`, `/:slug/admin/*`). The API client uses `/api/v1/t/${slug}` on the main host and `/api/v1` on a custom domain. On custom domains, redirect to `tenant.canonicalUrl` from `GET /public/site` (and emit `<link rel="canonical">`).

## Teacher onboarding

1. The teacher logs in with OTP and calls `GET /api/v1/teacher-signup/slug-available?slug=` (returns suggestions when taken).
2. `POST /api/v1/teacher-signup` creates the tenant in status **pending**, with the owner's teacher membership.
3. The platform admin opens `GET /platform/tenants?status=pending`, then calls `POST /platform/tenants/:id/approve` (live immediately at `/<slug>`) or `…/reject {reason}`.
4. A rejected teacher sees the reason in `GET /teacher-signup/applications` and resubmits with `PATCH /teacher-signup/applications/:id`.

## Custom domains (managed by our team)

```
requested ──TXT + routing OK──▶ verified ──HTTPS probe OK──▶ active
    any ──remove──▶ disabled            active ──4 failed checks in a row──▶ failed
```

1. The teacher (`POST /admin/domains {domain, includeWww}`) or our team (`POST /platform/tenants/:id/domains`) requests the domain. It needs a plan with `customDomain`.
2. The response and `GET /platform/domains?status=requested` list the exact records. Our team creates them in the teacher's DNS:
   - `TXT _classora-challenge.<domain>` = `classora-verify=<token>` (ownership; unique per domain)
   - `www.<domain>` → `CNAME custom.classora.cygnatrix.com`
   - apex `<domain>` → `A <CUSTOM_DOMAIN_IPS>` (apex domains can't use CNAME). Any stray AAAA record is flagged.
3. The poller (every 10 min) or "check now" (`POST /admin/domains/:id/verify`, `POST /platform/domains/:id/verify`) checks DNS, then probes `https://<domain>/.well-known/classora/ping` and marks the domain **active**. The first active domain becomes primary, and the site's canonical URL switches to it.
4. Active domains are re-checked every 6 hours. A single DNS failure never takes a site down: it takes 4 failures in a row.
5. Removing a domain sets its status to `disabled` (soft delete). The site keeps working at `/<slug>`.

Protection against claiming someone else's domain: a domain held by another account can only be claimed if it's disabled or was abandoned unverified for more than 7 days. The new claimant always gets a new TXT token, so a live site can't be taken over.

### Caddy (TLS + routing)

```caddy
{
  on_demand_tls {
    ask http://127.0.0.1:4000/internal/domain-check   # 200 only for app host + verified/active domains
  }
}

classora.cygnatrix.com {
  handle /internal/* { respond 404 }
  handle /api/* { reverse_proxy 127.0.0.1:4000 }
  handle /.well-known/classora/* { reverse_proxy 127.0.0.1:4000 }
  handle { root * /srv/frontend; try_files {path} /index.html; file_server }
}

# Every teacher custom domain: certificate issued on first request, after the ask check passes.
https:// {
  tls { on_demand }
  handle /internal/* { respond 404 }
  handle /api/* { reverse_proxy 127.0.0.1:4000 }
  handle /.well-known/classora/* { reverse_proxy 127.0.0.1:4000 }
  handle { root * /srv/frontend; try_files {path} /index.html; file_server }
}
```

DNS for our own zone: `classora.cygnatrix.com` and `custom.classora.cygnatrix.com` both point at the Caddy server. Put its IPs in `CUSTOM_DOMAIN_IPS`.

## Layout

```
src/
  app.ts                      tenant-scoped routes mounted at /api/v1 (host) and /api/v1/t/:slug (path)
  plugins/tenant.ts           path/host tenant resolution, Redis cache, slug redirects
  modules/
    onboarding/               teacher signup + application status
    platform/                 approvals, plans, stats, domain queue
    exams/                    online exams: grading rules, service, teacher + student routes
    admin/ me/ public/ auth/  tenant-scoped areas
    internal/                 /internal/domain-check, /.well-known/classora/ping, /healthz
  services/domain.service.ts  domain lifecycle (DNS checks, probe, claim, primary)
  lib/slug.ts, lib/tenant-url.ts
```

## Tenant isolation (MySQL has no RLS)

`req.db = tenantDb(req.tenant.id)` is a Prisma extension that pins every tenant-owned model to the current tenant: `tenant_id` is added to `where` on reads/updates/deletes and to `data` on creates, and is removed from update data. `tests/tenant-isolation.test.ts` and `tests/path-tenancy-domains.test.ts` attack this through the API, both by path and by host.
