# Classora: architecture guide

This guide is for developers joining the project. Read it once, end to end, before you change code. It explains what the product is, how a request moves through the system, where each rule lives, and the conventions you must keep.

- **Backend:** [backend/](../backend/), Node 20+, Fastify 5, TypeScript, Prisma 6, MySQL 8
- **Frontend:** [frontend/](../frontend/), React 19, React Router 7, Vite, Tailwind 4
- **Status of the product against the feature blueprint:** [BLUEPRINT_GAP_ANALYSIS.md](BLUEPRINT_GAP_ANALYSIS.md)

---

## 1. What the product is

Classora is a multi-tenant SaaS for individual teachers and coaching centres in India. Each teacher or centre is a **tenant** (also called an *institute*). One deployment serves every tenant from one database.

There are four areas, all in one frontend app and one API:

| Area | Who | URL (main host) | What they do |
|---|---|---|---|
| Public site | Anyone | `/<slug>` | The teacher's website: batches, fees, results, contact, join form |
| Teacher portal | Owner, teachers, staff | `/<slug>/admin/*` | Students, batches, attendance, fees, tests, **online exams**, **question bank**, materials, notices, **team**, website, domains. Each person sees only what their permissions allow (§6) |
| Student portal | Students | `/<slug>/app/*` | Dashboard, attendance, fees and online payment, tests, **online exams**, materials, notices |
| Platform console | Platform owner | `/platform/*` | Approve new teachers, plans, stats, custom-domain queue, activity |

**Where people sign in.** **`/platform/login`** is for the super admin, institute owners, teachers and staff:
- the super admin goes to `/platform`;
- a team member of one institute goes to `/<slug>/admin`; someone on several teams picks one;
- students are signed out and shown their institute's link.

Students always use their institute's page: **`/<slug>/login`** and **`/<slug>/signup`**. `/login` redirects to `/platform/login`.

**Email is the sign-in identity for everyone.**
- Sign-up verifies the address with a 6-digit emailed code. Sign-in is by password or emailed code.
- Phone numbers typed by people or institutes are stored only as **contact numbers** (`memberships.contact_phone`, `tenants.contact_phone`). They are never verified, never used to sign in, and used for WhatsApp reminders only.
- The old SMS-code API (`/auth/otp/*`) still exists, but no screen uses it.
- Student codes come from the institute's own email when it is set up, and otherwise from Classora's (naming the institute), so sign-up never breaks.

A teacher can also serve their site on their **own domain** (for example `rahulclasses.in`). There the same pages live at `/`, `/admin`, `/app` and the API at `/api/v1`.

An institute is either an **individual teacher** or a **coaching centre** (`tenants.kind`, chosen at signup, changeable by the platform admin). Only coaching centres can add more teachers. Both can add staff, such as a question setter.

One person (one phone number) can belong to several institutes. For example, a student can learn from two teachers. Each link between a user and an institute is a **membership**, with a role and a status.

---

## 2. Repository layout

```
teacher_saas/
├─ backend/
│  ├─ prisma/
│  │  ├─ schema.prisma          the data model (read this first)
│  │  ├─ migrations/            SQL migrations, applied in order (never edit an applied one)
│  │  └─ seed.ts                dev data (wipes the DB, refuses in production)
│  ├─ src/
│  │  ├─ server.ts              process entry: build app, listen, graceful shutdown
│  │  ├─ app.ts                 Fastify setup, plugins, hooks, route mounting
│  │  ├─ config/env.ts          every environment variable, validated with zod at boot
│  │  ├─ plugins/               tenant resolution, auth, error handler
│  │  ├─ lib/                   small shared helpers (prisma, cache, jwt, audit, money, time, …)
│  │  ├─ modules/               HTTP features, one folder per area (see §6)
│  │  ├─ services/              domain logic used by several modules or jobs
│  │  ├─ repositories/          a few thin data-access helpers
│  │  ├─ providers/             adapters to the outside world: SMS, WhatsApp, Razorpay, S3
│  │  └─ jobs/                  background jobs (BullMQ worker + a run-once CLI)
│  └─ tests/                    vitest: unit/ (no DB) and integration tests (real MySQL)
├─ frontend/
│  └─ src/
│     ├─ main.tsx, index.css, exams.css
│     └─ app/                   routes, API client, layouts, pages (see §11)
├─ docs/                        this guide and the blueprint gap analysis
└─ .github/workflows/ci.yml     typecheck, unit + integration tests, builds
```

---

## 3. Runtime picture

```
                 ┌───────────────────────── Caddy (TLS, on-demand certs) ──────────────────────────┐
 Browser ───────▶│  /api/*, /.well-known/classora/*  ─────────▶  API  (Fastify, :4000)            │
 (main host or   │  everything else                  ─────────▶  frontend/dist (SPA, index.html)  │
  custom domain) │  /internal/*                      ─────────▶  404 (never exposed)              │
                 └─────────────────────────────────────────────────────────────────────────────────┘
                                                   │
                     ┌─────────────────────────────┼──────────────────────────────┐
                     ▼                             ▼                              ▼
                 MySQL 8                    Redis (optional)               Worker (npm run worker)
           all data, one schema      cache, rate limits, BullMQ      schedules + runs background jobs
```

- The API is **same-origin** on every host: the proxy serves `/api` next to the SPA. Production needs no CORS. CORS exists only for local development.
- **Redis is optional.** Without `REDIS_URL` the cache and rate limiter use process memory. That is fine for one process in dev, and wrong for several API processes in production. The worker needs Redis. Without Redis, run jobs from cron with `npm run job -- <name>` (see §10).
- Caddy config, DNS records and the custom-domain flow are documented in [backend/README.md](../backend/README.md).
- **Custom domains on Hostinger** (`CUSTOM_DOMAIN_HOSTING=parked`). Hostinger can't issue certificates on demand the way Caddy can, so a person adds each domain to the server. The steps:
  1. The institute adds `rahulclasses.in` and/or `www.rahulclasses.in` and creates the records shown:
     - a **TXT** `_classora-challenge.<name>` proving ownership. It is required: our server IP is shared hosting, so pointing at it proves nothing;
     - an **A** record to `CUSTOM_DOMAIN_IPS`, or a **CNAME** to `CUSTOM_DOMAIN_TARGET`. `www` may also CNAME to the apex; the check looks at where the name finally resolves.
  2. When DNS passes, the domain is `verified` (served over HTTP, HTTPS pending) and every super admin gets an email.
  3. The super admin adds the domain in hPanel → Websites → `classora.cygnatrix.com` → Domains → Parked domains, then presses **Mark as parked** (`POST /platform/domains/:id/parked`).
  4. Hostinger issues the certificate. The HTTPS probe (`/.well-known/classora/ping`) then makes the domain `active`. Use **Retry HTTPS**, or wait for the 10-minute job.
  5. When a domain is removed, also remove it from Parked domains in hPanel.
  - **`CUSTOM_DOMAIN_VERIFY_TXT=false`** (production, CurePlus style): no TXT record; institutes only add the A/CNAME record. Because a person parks every domain by hand, **Mark as parked is the ownership check**: confirm the domain belongs to that institute first. Unparked domains never reach the app (Hostinger answers them itself). With `auto_tls` the TXT record is always required.

---

## 4. Life of a request

For `GET https://classora.cygnatrix.com/api/v1/t/rahulsir/admin/exams`:

1. **Routing.** Fastify matches the route. Tenant routes are mounted twice in [app.ts](../backend/src/app.ts): at `/api/v1/*` (custom domains, where the tenant comes from the `Host` header) and at `/api/v1/t/:slug/*` (main host, where the tenant comes from the path).
2. **`onRequest` hooks run, in this order:**
   1. [plugins/tenant.ts](../backend/src/plugins/tenant.ts) resolves the tenant from the slug or host and caches it for 5 minutes. Only **active** tenants resolve: pending, rejected and suspended ones return 404. A renamed slug returns **308** to the new one. The hook sets `req.tenant` and `req.db` (see §5).
   2. [plugins/auth.ts](../backend/src/plugins/auth.ts) parses the `Bearer` token if one is present and sets `req.user`. It does not reject on its own; routes decide.
   3. The **rate limiter** in `app.ts`: per user when signed in, per IP otherwise (`GLOBAL_RATE_LIMIT_PER_MIN`). It is keyed per user on purpose, because a whole classroom shares one NAT IP.
3. **`preHandler` guards** on the route: `authenticate`, `requireTenant`, `requireRole('teacher','staff')`, `requirePlatformAdmin`, and so on. `requireRole` loads the caller's **active** membership in this tenant into `req.membership`.
4. **Handler.** Parse input with zod through `parse(schema, req.body)`, call a service, and return JSON.
5. **Errors.** Throw `AppError` / `Errors.*` ([lib/errors.ts](../backend/src/lib/errors.ts)). [plugins/error-handler.ts](../backend/src/plugins/error-handler.ts) turns every error into one shape:

```json
{ "code": "EXAM_HAS_ATTEMPTS", "message": "Human readable, says what to do next", "details": null }
```

The frontend shows `message`. `code` is stable and safe to branch on. Validation errors are `400 VALIDATION_ERROR`, with zod's `fieldErrors` in `details`.

---

## 5. Multi-tenancy: the most important rule

MySQL has no row-level security, so isolation is enforced in the application by a Prisma extension in [lib/prisma.ts](../backend/src/lib/prisma.ts).

- `req.db = tenantDb(req.tenant.id)` is a Prisma client bound to one tenant. For every model in `TENANT_MODELS` it:
  - adds `tenantId = <current>` to the `where` of every read, update, delete, count, aggregate and groupBy;
  - writes `tenantId` into every create, createMany and upsert;
  - strips `tenantId` from update data, so a row can't be moved to another tenant.
- Inside a route, **always use `req.db`** (or `ctx(req).db`). A forgotten `where` then returns *nothing from other tenants*, never their rows. This is **fail-closed**.
- The raw `prisma` client is for **global tables only** (`users`, `tenants`, `refresh_tokens`, `otp_requests`, `platform_plans`, `audit_logs`, `idempotency_keys`) and for **deliberate cross-tenant reads**. Each of those reads is commented. Today they are:
  - tenant resolution (`plugins/tenant.ts`);
  - the user's own "my institutes" list (`ownMembershipsRepository`);
  - the platform console (`modules/platform`);
  - the Razorpay webhook, which finds the order and then switches to that order's `tenantDb`;
  - background jobs, which find work across tenants and then use `tenantDb(tenantId)` per item. One example is `finalizeExpiredAttempts` in `modules/exams/exam.service.ts`.

> **When you add a table that belongs to a tenant:** give it a `tenantId` column, an index starting with `tenant_id`, and **add the model name to `TENANT_MODELS`**. Otherwise it is not protected.

**Known limits of the extension (keep them in mind):**

- **Nested writes and `include`s are not rewritten.** They follow foreign keys from a row that was already scoped, which is safe. But never `connect` to an id that came from the client without first checking it through `req.db`. That is why `ensureBatch` and `ensureStudents` exist in `modules/admin/common.ts`.
- **Raw SQL (`$queryRaw`) is not scoped.** Always add `AND tenant_id = ${tenantId}` yourself. The `FOR UPDATE` row locks do this.

Tests that attack isolation through the API: [tests/tenant-isolation.test.ts](../backend/tests/tenant-isolation.test.ts), [tests/path-tenancy-domains.test.ts](../backend/tests/path-tenancy-domains.test.ts), and the cross-tenant cases in [tests/exams.test.ts](../backend/tests/exams.test.ts).

---

## 6. Backend modules

| Module | Mounted at | Responsibility |
|---|---|---|
| `auth` | `/auth` | Students: emailed code. **Teachers and institute owners: emailed code** (`/auth/email-otp/request|verify`, sent from Classora's SMTP; creates an account with no phone). Password login with phone or email (20 wrong tries per 10 min, `LOGIN_MAX_ATTEMPTS`). Also set password, refresh, logout, `GET /auth/me` |
| `public` | `/public` | The tenant's public site data and public batches (no login) |
| `membership` | `/membership` | `POST /join`: a student asks to join (pending, or auto-approved by setting) |
| `me` | `/me` | Student portal: dashboard, attendance, fees, pay online, tests, materials, notices, profile |
| `exams` | `/admin/exams…`, `/admin/question-bank…`, `/me/exams…` | **Online exams, question bank, bulk upload, proctoring** (see §8) |
| `admin` | `/admin` | Teacher portal: dashboard, access, students, batches, attendance, fees and payments, tests (offline marks), materials, notices, **staff (team)**, website, domains, settings |
| `onboarding` | `/teacher-signup` (main host) | Teacher applies for an institute, checks slug availability, resubmits after rejection |
| `files` | `/files` | Private uploads, signed links, access log (see §9c) |
| `integrations` | `/admin/integrations/google-drive…`, `/integrations/google-drive/callback` | Google Drive connect / status / disconnect (§9d) |
| `platform` | `/platform` (main host, platform admin) | Approve or reject tenants, suspend, change plan or slug, plans, stats, domain queue, activity. **Permanent delete:** `POST /platform/tenants/:id/delete {confirmSlug}` (`services/tenant-deletion.service.ts`) |
| `webhooks` | `/webhooks/razorpay` | Signed payment webhooks (idempotent) |
| `internal` | `/internal/domain-check`, `/.well-known/classora/ping`, `/healthz` | Caddy's "may I issue a cert?" check, the HTTPS probe target, the health check |

**Roles, permissions and batch scope** ([lib/permissions.ts](../backend/src/lib/permissions.ts))

- `User.isPlatformAdmin` → `requirePlatformAdmin` (the platform console).
- **Owner** = `tenants.owner_user_id`. The owner can do everything in every batch, and is the only one who can open **Team**, **Website**, **Domains** and **Settings** (`ownerGuard` → `requireOwner`). The owner can't be edited or removed.

  > Never test "is owner" with `role === 'teacher'`: a coaching centre has many teachers.
- **Teachers** (`role: teacher`, coaching centres only) and **staff** (`role: staff`) carry a list of permission keys in `memberships.permissions`.
  - The keys are `students.view`, `students.manage`, `batches.manage`, `attendance.mark`, `fees.manage`, `tests.manage`, `materials.manage`, `notices.manage`, `questions.manage` and `exams.manage`.
  - `null` means the defaults for the role. A teacher gets everything for teaching (including questions and exams, but not fees). Staff get only `students.view` (least privilege).
  - Presets the owner can start from: Teacher, Question setter, Exam coordinator, Front office, Accountant.
- **Batch scope:** unless `all_batches` is set, a teacher or staff member works only with the batches in `batch_staff`. Attendance, offline tests and online exams check this with `assertBatchesInScope`, and exam lists are filtered. An exam is manageable by someone who created it, or whose batches are all theirs. Outside that it returns 404, so the exam's existence isn't revealed.
- **Guards:**
  - `allow('exams.manage', …)`: any one of the listed permissions.
  - `staffGuard`: any active team member.
  - `loadAccess(req)`: computed once per request and cached.
  - The frontend reads `GET /admin/access` only to build the menu. The server decides.
- Student routes (`/admin/students/:id/*`) refuse team memberships; the team is managed only through `/admin/staff`.
- `requireRole('student')`: the `/me` portal. Students see only their own data. (There are no parent accounts: removed in Dec 2026, migration `20261204000000_remove_parents`.)

---

## 7. Data model in one page

Full detail is in [schema.prisma](../backend/prisma/schema.prisma). Conventions:

- **IDs** are UUID strings (`CHAR(36)`). **Tables and columns** are `snake_case`, mapped to camelCase in code.
- **Money is always integer paise** (`feeAmount: 150000` means ₹1,500). Never use floats for money. Format with `formatINR` / `inr()`.
- **Timestamps are UTC.** Calendar dates (attendance day, due date) are `@db.Date`, created with `toDbDate('YYYY-MM-DD')`. "Today" means **today in IST** (`todayIST()`).
- **Soft delete:** most things are `archived` or `left`, not deleted. History (attendance, payments, attempts) is never deleted.
- Every table has `created_at` and `updated_at`.

```
users ─┬─< memberships >─ tenants ─┬─< tenant_domains, tenant_slug_history
       │       │                   ├─< batches ─< batch_students >─ memberships
       │       │                   ├─< attendance (batch, membership, date)   UNIQUE per day
       │       │                   ├─< fee_plans, fee_invoices ─< payments, payment_orders
       │       │                   ├─< tests ─< test_marks            (offline marks entry)
       │       │                   ├─< exams ─< exam_batches, exam_questions,
       │       │                   │           exam_attempts ─< exam_answers   (online exams)
       │       │                   └─< materials, notices, notification_logs
audit_logs, idempotency_keys, platform_plans, otp_requests, refresh_tokens   (global)
```

---

## 8. Online exams

Code: [backend/src/modules/exams/](../backend/src/modules/exams/) and [frontend/src/app/pages-exams.tsx](../frontend/src/app/pages-exams.tsx).

| File | What is in it |
|---|---|
| `exam.grading.ts` | **Pure** rules: grading, response validation, deterministic shuffle, ranking, statistics. No DB, fully unit-tested. |
| `exam.schemas.ts` | Zod request schemas. `questionInput` → `toQuestionData()` turns the teacher-friendly format (options with `correct: true`) into stored `options` + `answerKey`. |
| `exam.service.ts` | Lifecycle, attempts, submission, results. Every integrity rule lives here. |
| `exam.admin.routes.ts` / `exam.student.routes.ts` | Thin HTTP layer, permission and batch-scope guards. |
| `question-bank.routes.ts` | The institute's reusable questions (subject, chapter, difficulty, tags). Question setters write here; teachers pick from here. |
| `question-import.ts` + `lib/csv.ts` | Bulk upload: CSV parsing, column mapping, and per-line validation errors. All or nothing. |

**Lifecycle**

```
draft ──publish──▶ published ──(window ends | Close now)──▶ closed      any ──archive──▶ archived
  ▲                    │
  └────unpublish───────┘ (only while nobody has started)
```

"Phase", as shown in the UI, is derived from status and time: `draft`, `scheduled` (before `startsAt`), `live`, `ended`, `archived`.

**Question types:** `single_choice`, `multiple_choice` (all-or-nothing), `true_false`, `numeric` (with ± tolerance), `short_text` (accepted answers; ignores case and extra spaces unless told otherwise), `descriptive` (the teacher grades it). Each question has `marks` and optional `negativeMarks`. A **blank answer is always 0, never negative.**

**Integrity rules (enforced on the server, never trust the browser):**

1. **Time.** When a student starts, the server fixes `deadlineAt = min(startedAt + duration, exam.endsAt)`. Saves are accepted until `deadlineAt + 30 s` (`SUBMIT_GRACE_MS`, network slack). After that the attempt is auto-submitted:
   - lazily, on the next read by anyone;
   - by the `exams:finalize` job every minute;
   - immediately, for everyone still writing, when the teacher presses *Close now*.

   The browser timer only displays the server's deadline, corrected for the device's clock offset.
2. **Answer keys never leave the server** before results are visible. The student payload has no `answerKey` and no `explanation`. A test asserts this.
3. **The paper is frozen once anyone starts.** Questions can't be edited, and duration, start time and shuffling can't change. Teachers *Duplicate* the exam to make a new version.
4. **No double attempts.** `UNIQUE(exam_id, membership_id, attempt_no)`. Starting twice resumes the running attempt. Submit takes a row lock (`FOR UPDATE`) and is idempotent.
5. **Who can take it:** active students enrolled (not left) in one of the exam's batches.
6. **Shuffling** is per attempt, stored on the attempt (`questionOrder`, `optionOrder`), and deterministic from the attempt id, so it can be reproduced.
7. **Results visibility:** `immediate`, `after_close` or `manual` (the teacher presses *Release results*). **Rank and class statistics** appear only after the window ends, and students see aggregates only: no other student's name or marks (privacy for minors).
8. **Scoring with multiple attempts:** the best attempt counts. Ranking uses standard competition ranking (1, 2, 2, 4).
9. **Exam security (per exam):**
   - **`blockCopy`** (default on): copy, cut, paste, right-click, text selection, drag and print shortcuts are blocked on the exam screen.
   - **`maxAwaySeconds`** (default 5, or `null` = only record):
     - The page sends `hidden` and `visible` events (`keepalive`), and the **server measures the gap with its own clock**. The page's own measurement is also accepted, and the larger value wins.
     - Leaving longer than the limit submits the attempt with `endReason = left_screen`.
     - If the `visible` event is lost, the next autosave, or reopening the page, ends it.
     - Autosave never counts as "came back".
     - Every absence adds to `focusLossCount` and `totalAwaySeconds`, which the teacher sees.
   - **`requireFullscreen`** (default on):
     - the exam starts full screen from the Start click (browsers only allow it on a click), which hides the taskbar and other windows;
     - leaving full screen (Esc, Alt-Tab, closing the window) counts as leaving the exam, with the same `maxAwaySeconds` limit;
     - a cover with a countdown and a "Back to full screen" button appears;
     - closing the tab sends `hidden` on `pagehide`, so reopening later than the limit ends the attempt.

     iPhone Safari has no page full screen, so there only tab and app switching is detected.
   - **Limits, stated honestly:** a browser cannot be truly locked down. This deters switching tabs or apps; it cannot stop a second phone or a camera. On phones, a call or screen lock also counts as leaving, which is why the limit is configurable and students are warned before they start.
10. **Why an attempt ended** (`endReason`): `submitted`, `time_up`, `left_screen` or `closed` (the teacher closed the exam).

**Question bank → exam.**
- Picking a bank question into an exam **copies** it (`exam_questions.bank_item_id` remembers the source). Later edits in the bank never change an exam students may be taking.
- Picking the same question twice is skipped.
- Bulk upload (CSV, max 1,000 rows, 2 MB) works for the bank (`POST /admin/question-bank/import`) and for one exam (`POST /admin/exams/:id/questions/import` with `csv`). Send `dryRun: true` to validate and preview first. Any bad row rejects the whole file with every problem listed by line number.
- The template is at `GET /admin/question-bank/template.csv`.

**Teacher API** (`exams.manage`, batch-scoped): `GET/POST /admin/exams`, `GET/PATCH/DELETE /admin/exams/:id`, `POST …/publish | unpublish | close | release-results | duplicate`, `POST/PUT/DELETE …/questions[/:questionId]`, `PUT …/questions/order`, `POST …/questions/import`, `GET …/results`, `GET …/attempts/:attemptId`, `PUT …/attempts/:attemptId/grades`.

**Student API:** `GET /me/exams`, `GET /me/exams/:id`, `GET /me/exams/:id/result`. `POST /me/exams/:id/start`, `GET|PUT …/attempts/:attemptId[/answers]`, `POST …/submit | events` (students only).

**Frontend:** the exam screen (`/app/exams/:id/take`) is full screen, outside the portal layout. It autosaves 1.2 s after each change and retries every 4 s while offline, shows save status, has a question palette with "mark for review", confirms before submit, and submits automatically at 0:00.

---

## 8a. Exam content: maths, chemistry and images (Dec 2026)

- **Maths:** question, option and explanation text may contain LaTeX between `$…$` (inline) or `$$…$$` (on its own line). Chemistry uses mhchem: `$\ce{N2 + 3H2 <=> 2NH3}$`. A literal dollar sign is `\$`.
  - The server stores the text as typed. The browser renders it with KaTeX (`frontend/src/app/math.tsx`, `trust: false`); everything outside `$…$` is plain text.
  - KaTeX loads only with the exam screens.
  - The editor's **Equation** button (`exam-content.tsx`, `MathField`) inserts common formulas at the cursor and shows a live preview.
- **Images:**
  - Questions and options can have an uploaded image. The upload uses `POST /files?purpose=question`; teachers and question setters can upload (`questions.manage` or `exams.manage`).
  - Like logos, these images are served by unguessable id from `/files/<id>/public`. They're never listed anywhere, and students only receive the links inside an exam they've started.
  - An option may be an image with no text. Options are stored as `{id, text, imageUrl?}`.
- **Partial marking** (multiple correct, JEE Advanced style): `answerKey.partial = true`.
  - Picking some correct options and no wrong one earns `marks × picked / correct`.
  - Any wrong option earns `−negativeMarks`.
  - A blank answer earns 0.
- **Exam screen resilience:** unsaved answers, "marked for review" and visited questions are kept on the device (`localStorage`, per attempt, cleared when it ends). A reload, a crash or a lost connection loses nothing, and answers are re-sent when the browser comes back online.
- **Palette:** follows the NTA convention: not visited, not answered, answered, marked for review, answered & marked.
- **Time warnings:** at 5 minutes and at 1 minute left.

## 9. Payments and money

- **Invoices** are generated monthly from enrolments (`feeService.generateInvoices`). This is idempotent through `UNIQUE(membership_id, batch_id, period)`. Per-student `fee_plans` override the batch fee.
- **Offline payments** (cash, UPI reference) go through `POST /admin/payments`. **Online payments** go Razorpay order → checkout → **signed webhook**. Only the webhook marks money as received.
- `feeService.recordPayment` takes a **row lock on the invoice** (`SELECT … FOR UPDATE`), so concurrent payments serialise. For webhooks it runs with `clamp: true`: money already received is never rejected. The owed amount is applied, and any excess is recorded as a `payment.overpaid` audit entry for refund.
- **Idempotency:** payment endpoints require an `Idempotency-Key` header ([lib/idempotency.ts](../backend/src/lib/idempotency.ts)). The same key with the same body replays the stored response. The same key with a different body is `422`.
- Every money change writes an **audit log** row, in the same transaction where possible.

---

## 9c. Files and document sharing

Files live on **this server's disk**, under `STORAGE_DIR/tenants/<tenantId>/<yyyy>/<mm>/<fileId>`. That folder is never a web folder. Code: `lib/files/*` and `modules/files/*`.

- **Upload:** `POST /files?purpose=material|document|branding` takes one multipart file.
  - Streamed to disk with a size limit (`MAX_UPLOAD_MB`).
  - The **real content is checked** (magic bytes) against the extension. HTML, SVG, scripts and executables are always refused.
  - Branding accepts images only.
- **Who can open what** (`canOpen`):
  - branding: public;
  - material: the active team, plus active students of a batch that has the material (or of every batch, for "all students");
  - document: team only.
- **Opening** takes two steps, so login tokens never appear in URLs:
  1. `POST /files/:id/link` checks permission and returns a signed URL valid for 30 minutes, bound to the user.
  2. `GET /files/:id/content?u&e&s` checks the signature **and permission again**: a student removed from the batch loses access even with a fresh link. Range requests (video seeking) work. Each open is written to `file_access_logs`.
- **Logos:** `GET /files/:id/public` serves branding images only.
- **Materials:** a material is either a `fileId` (uploaded) or an https `fileUrl` (external link).

## 9d. Google Drive per institute

See [GOOGLE_DRIVE_SETUP.md](GOOGLE_DRIVE_SETUP.md).
- The super admin saves the Google OAuth client in Integrations (`platform_settings`, secret encrypted).
- The owner connects one or more Google accounts (scope `drive.file` only).
- The `drive:sync` job copies files to the account with the most free space.
- Server copies are removed **only** after the super admin records the institute's consent (`tenant_storage_settings`). Removed files are then served from Drive. "Bring files back" restores them.

## 9e. Fee payments: each institute's own gateway or UPI

Money goes from the student **straight to the institute**. There are no platform-wide payment keys.

- **Settings → Payments** (owner, `tenant_payment_settings`, secrets encrypted):
  - **Razorpay** (Key ID, Key Secret, Webhook Secret);
  - **Cashfree** (App ID, Secret Key, sandbox flag);
  - and/or a **UPI ID**.
- **"Test connection"** checks keys without charging anything.
- **Online payment:** `POST /me/fees/:id/pay` creates an order on the institute's gateway. Webhooks arrive at `POST /webhooks/razorpay/<tenantId>` or `/webhooks/cashfree/<tenantId>`, verified with **that institute's** secret. Cashfree also rejects timestamps older than 10 minutes. The order must be ours for that tenant; repeat deliveries are ignored (unique gateway payment id). Over-payment is applied up to what's owed, and the rest is flagged for refund.
- **UPI without a gateway:**
  1. The student scans the institute's UPI QR or taps "Open UPI app", pays, and enters the 12-digit UTR (`POST /me/fees/:id/upi-claim`).
  2. A UTR is accepted once per institute, and pending claims can't exceed what's owed.
  3. Staff with `fees.manage` press **Received** (a real payment and receipt, under the invoice lock) or **Not received** (with a reason the student sees). Both are audit-logged.

## 9b. Deleting an institute

A super admin can permanently delete a coaching centre or individual teacher (console → institute → **Delete permanently**). They must type the institute's link name.

`deleteTenantPermanently()` removes, in **one transaction**:
- every tenant-owned row in all 25 tables;
- the tenant itself;
- every account that belonged **only** to that institute (owner, team, students), with their sessions and codes.

Also:
- Accounts that also belong to another institute are kept. Super admins are never deleted.
- The tenant cache is cleared, so the site and custom domain stop at once.
- Uploaded files under `tenants/<id>/` are deleted from storage afterwards.
- One audit row `tenant.delete` (name, slug, counts, who; no personal data) is the only trace.

**There is no undo.** Only a database backup can bring it back. When you add a tenant table, add it to this service, and add a check to `tests/tenant-deletion.test.ts`.

## 9a. Email

There are **two senders, and they are never mixed** (`src/lib/email/`, `src/services/email.service.ts`, `src/services/notify.service.ts`):

| Sender | Account | Used for |
|---|---|---|
| **Platform** | Classora's SMTP from env (`SMTP_HOST`, `SMTP_USER`, `SMTP_PASS`, `SMTP_FROM`) | Teacher and institute onboarding only: application received (owner and platform admins), approved, rejected |
| **Institute** | The institute's own SMTP, set by the owner in **Admin → Settings → Email** (`tenant_email_settings`) | That institute's students and staff: welcome to staff, admission approved, exam published, results released |

How it works:
- **Students hear from their institute, never from Classora.** If an institute hasn't set up (or turned off) its email, its students and staff get no email at all.
- **Outbox:** every email is written to `email_outbox`, then delivered in the background, so requests never wait for SMTP.
- **Retries:** failures retry with backoff (1, 2, 4, 8 minutes; 5 attempts) through the `emails:send` job, or `npm run job -- emails` without Redis.
- **De-duplication:** `dedupeKey` means the same notification is sent only once.
- **Security:**
  - Institute SMTP passwords are encrypted with AES-256-GCM (`lib/secret-box.ts`, key `ENCRYPTION_KEY`), are never returned by the API, and never appear in the audit log.
  - The SMTP host must be a public server on a mail port (25, 465, 587, 2525), checked on save and again before each send. This stops the form being used to reach internal services (SSRF).
  - Test sends are rate-limited.
- **Owner API:** `GET`, `PUT` and `DELETE /admin/email-settings`, and `POST /admin/email-settings/test` (sends immediately and shows the real SMTP error in plain words, e.g. "use a Gmail App Password").
- **Tests and local dev:** `EMAIL_DELIVERY=log` records emails in memory instead of sending them. The test config always forces it.

## 10. Background jobs

Defined in [jobs/queues.ts](../backend/src/jobs/queues.ts) and run by [jobs/worker.ts](../backend/src/jobs/worker.ts) (BullMQ, needs Redis). The functions themselves are plain ([jobs/tasks.ts](../backend/src/jobs/tasks.ts)), so they can also run without Redis:

| Job | When (IST) | CLI without Redis |
|---|---|---|
| Generate monthly invoices | 1st of month 00:30 | `npm run job -- invoices [YYYY-MM]` |
| Fee reminders (WhatsApp, plan-gated) | daily 09:00 | `npm run job -- reminders` |
| Custom-domain checks | every 10 min | `npm run job -- domains` |
| Auto-submit expired exam attempts | every 1 min | `npm run job -- exams` |
| Cleanup (OTPs, tokens, idempotency keys) | daily 03:00 | `npm run job -- cleanup` |
| Retry queued/failed emails | every 1 min | `npm run job -- emails` |

Jobs fan out per tenant, so one tenant's failure doesn't block the others. Every per-tenant job uses `tenantDb(tenantId)`.

---

## 10a. Super admin console

The console has these pages: Teachers, Approvals, **Domains**, **File storage**, **Integrations**, Subscriptions, Plans, Activity and Settings.
- **Domains** shows each domain's status, the exact DNS records with copy buttons, last check, failure count and error, plus **Check now** and **Remove**. In parked mode it also shows the hPanel steps and **Mark as parked** / **Retry HTTPS** / **Not parked**.
- **Integrations** holds the Google keys (with a step-by-step guide), the platform email status and a payments note.
- **File storage** shows server and Drive usage per institute, with the consent-gated copy removal and restore.
- **Not real yet:** subscription renewal dates and "paid" are browser-only placeholders until platform billing exists, and the Settings page says so instead of showing switches that don't work.

## 10b. Institute websites: the drag-and-drop builder

An institute's public site (`/<slug>`, or its own domain at `/`) is a **document**, not code: `site_doc` (see [backend/src/lib/site-doc.ts](../backend/src/lib/site-doc.ts) and [frontend/src/site/types.ts](../frontend/src/site/types.ts)).

```
theme         colours (main, dark, accent, background, button + text), fonts, corners, logo, favicon
announcement  thin bar above the header
header        student login link, header button
menu[]        links, one level of drop-down children
footer        about text, link columns, contact details, social links
pages[]       home ("" address) + custom pages (/about-us); each = ordered sections[]
```

- **14 section types:** hero, exams strip, programmes, live batches, why us, results, teachers, testimonial + FAQ, call to action, text, image + text, gallery, contact + enquiry form, embed.
- **Embed** (simulations, videos, forms). Two modes:
  - **Link:** only services built to be embedded (`EMBED_HOSTS` in site-doc.ts and types.ts: YouTube, Vimeo, Google Maps embed, Forms/Slides/Docs/Drive/Calendar, PhET, GeoGebra, Desmos, H5P, Scratch, CodePen, Canva, Padlet, Loom, Wordwall, Quizizz). YouTube and Vimeo share links become player links.
  - **Code:** the institute's own HTML/JS (up to 200,000 characters), rendered with `<iframe srcdoc sandbox="allow-scripts …">` and **without `allow-same-origin`**. It runs in an opaque origin, so it can't read Classora's storage (sign-in tokens), cookies or pages, and can't navigate the site. Never add `allow-same-origin` or `allow-top-navigation` to the code sandbox.
  - Pages that forbid framing (e.g. Google Sites sends `X-Frame-Options: DENY`) can't be embedded by anyone: paste their embed code instead, or link to them.
- **Safety:** everything is plain text and rendered as text, never HTML. `*word*` colours a word. The server checks every field, including links (https, mailto, tel or relative), image addresses (https, our uploads, or `/images/…`), colours, fonts, icons, reserved page addresses and size limits.
- **Storage and publishing:** `tenants.site_draft_json` is autosaved by the editor (`PUT /admin/site/draft`). `POST /admin/site/publish` copies it to `site_json`, which is what visitors get from `GET /public/site` as `doc`. The theme's main colour and logo also become the institute's brand colour and logo for the portals. If an institute has no document yet, the frontend shows `defaultSiteDoc()`, built from its details.
- **Rendering:** `frontend/src/site/render.tsx` (`SiteView`) renders a document. Styles are `site.css`, ported from the Classora design, plus `site-extra.css`. Breakpoints are **container queries** on the site itself, so the editor's phone and tablet previews match a real phone exactly. Theme values arrive as CSS variables (`--site-primary`…).
- **Editor:** `frontend/src/site/editor.tsx` (`WebsiteBuilder`, Admin → Website, owner only).
  - Left side: Sections, Pages, Menu, Theme, and Header & footer, with drag-to-reorder via dnd-kit (mouse, touch, or keyboard: Space, then arrows).
  - Centre: a live preview.
  - Right side: the selected section's fields, defined in `inspector.tsx` and drawn by `fields.tsx`.
  - Undo/redo, a draft autosaved every second, then Publish or Discard.
  - To add a section type, update in this order: backend `sectionProps`, frontend `types.ts`, `SECTION_CATALOG` + `sectionDefaults` (defaults.ts), `SECTION_FIELDS` (inspector.tsx), and a renderer in render.tsx. Then add it to the "every section type" unit test.
- **Enquiries:**
  - The enquiry pop-up and the contact section post to `POST /public/enquiries`, with no account needed. Protection: a honeypot field and 5 per 10 minutes per visitor.
  - The team works them in Admin → Enquiries (`enquiries` table; statuses `new`, `contacted`, `closed`, plus a note).
  - The institute is emailed through its **own** SMTP when that is set up.

## 10c. Install as an app (PWA)

- **Classora:** `/manifest.webmanifest`, plus icons in `/icons/`.
- **Each institute is its own app:** `GET …/public/manifest.webmanifest` and `…/public/app-icon.svg` (`backend/src/modules/public/app-manifest.ts`).
  - The manifest carries the institute's name and theme colour, its logo (or a letter icon), and a start page of `/<slug>/` (or `/` on its own domain).
  - `TenantRoute` switches the page's `<link rel="manifest">` to it.
- **Service worker:** `frontend/public/sw.js`, registered in production only.
  - Pages: network first, falling back to the last app shell offline.
  - `/assets/*`: cache first.
  - **The API is never cached.** Bump `VERSION` in sw.js to drop old caches.
- **Install button:** `InstallAppButton` (`app/pwa.tsx`) uses the browser's install prompt on Android, Chrome and Edge. Safari on iPhone and iPad gets "Add to Home Screen" steps. The button hides once the app is installed.

## 11. Frontend

- **Routing:** [routes.tsx](../frontend/src/app/routes.tsx). Static top-level paths (`/login`, `/platform`, `/teacher-signup`) win over `/:slug`, and the backend reserves those words as slugs ([lib/slug.ts](../backend/src/lib/slug.ts)).
- **Tenant-aware links:** import `Link`, `NavLink`, `Navigate` and `useNavigate` from [tenant-router.tsx](../frontend/src/app/tenant-router.tsx), not from `react-router`. Inside `/:slug`, `"/admin/exams"` becomes `"/rahulsir/admin/exams"` automatically.
- **API client:** [api.ts](../frontend/src/app/api.ts). It sends same-origin requests to `/api/v1`. The access token (15 min) and refresh token live in `localStorage`. A `401 TOKEN_EXPIRED` triggers one shared refresh, then a retry. Errors throw `ApiError {status, code, message, details}`; use `errorMessage(e)` for display.
- **Data hooks:** [portal.tsx](../frontend/src/app/portal.tsx).
  - `useTenantCall()` calls `/t/<slug>/…`.
  - `useTenantData(path)` handles GET with loading, error and reload.
  - `useAction()` runs a mutation with busy and error state.
  - `Drawer` is the standard side form; `Loadable` handles loading, empty and error states.
- **Session and roles:** `AppProvider` in [ui.tsx](../frontend/src/app/ui.tsx) keeps `{role, slug, name}`. `RequireRole` gates routes. Staff use the teacher area, and the server still enforces owner-only actions. **The client role is only for navigation; the server checks everything.**
- **Pages:** `pages-public.tsx` (sites, login), `pages-saas.tsx` (marketing, teacher signup), `pages-admin.tsx` (teacher), `pages-app.tsx` (student), `pages-exams.tsx` (online exams, both sides), `pages-platform.tsx` (platform console).
- **Styling:** design tokens in `index.css` `:root`:
  - colours (`--brand`, `--ink`, `--muted`, `--line`, …);
  - a **type scale** (`--text-2xs` 11px for uppercase tags only, then `--text-xs` 12px up to `--text-2xl`);
  - spacing (`--space-*`) and radius (`--radius-*`).

  Files: `exams.css` (exam screens) and `design-system.css` (loaded last: component styles, consistency rules, phones, reduced motion).

  **Rules:**
  - no text below 12px except uppercase tags;
  - helper text uses `--muted` (WCAG AA on white);
  - keyboard focus is always visible (`:focus-visible`);
  - inputs are 16px on phones (no iOS zoom);
  - every page must work at phone width.

---

## 12. Local development

```bash
# 1) Database: MySQL 8 running locally; create an empty database, e.g. `classora`
cd backend
cp .env.example .env            # set DATABASE_URL (URL-encode special chars: @ → %40) and the two secrets
npm install
npx prisma generate
npm run db:migrate              # applies migrations (non-destructive)
npm run db:seed                 # WIPES and loads demo data (logins are printed at the end)
npm run dev                     # API on http://localhost:4000

# 2) Frontend (another terminal)
cd frontend
npm install
npm run dev                     # Vite proxies /api to :4000; open http://localhost:8443/rahulsir
```

- **SMS codes** (students) are printed in the API console (`SMS_PROVIDER=console`). **Email codes** (teacher sign-up) are emailed through `SMTP_*`; without SMTP in development they are printed in the API console.
- The phone a teacher types at sign-up is stored as the institute's **contact number** only. It is never attached to the login account, because it was not verified.
- **Payments** use a mock gateway when Razorpay keys are empty. **WhatsApp** is mocked by default.
- After the seed: teacher `+919831024816` / `Classora@123` → `/rahulsir/admin`. Student `+919000000101` (OTP) → `/rahulsir/app/exams`, where a live demo exam is waiting. `/rahulsir` is a coaching centre with a second teacher, Priya (`+919000000401`, Class 9 Science only), and a question setter, Amit (`+919000000402`, question bank only). Both use OTP login.

---

## 13. Testing

| Command | What it runs | Needs |
|---|---|---|
| `npm run typecheck` | `tsc` over `src` and over `tests` + seed | nothing |
| `npm run test:unit` | `tests/unit/**`: pure logic (grading, ranking, schemas) | nothing |
| `npm test` | everything, including integration tests that call the real API with `app.inject` | MySQL; uses `<your db>_test` or `TEST_DATABASE_URL`, migrated automatically |

Integration tests create their own random tenants, so they never need a reset and can run against a shared test DB. Helpers are in [tests/helpers.ts](../backend/tests/helpers.ts): `createTenant`, `createUser`, `addMember`, `createBatch`, `enroll`, `tokenFor`, `auth(token, host)`.

**Frontend** (`cd frontend`):

| Command | What it runs | Needs |
|---|---|---|
| `npm test` | Vitest + Testing Library (jsdom): `src/**/*.test.tsx` (website renderer, editor fields) | nothing |
| `npm run test:e2e` | Playwright browser tests in `e2e/*.spec.ts`: landing page, institute site, enquiry → inbox, building and publishing a website, student portal, teacher and super admin consoles, no sideways scrolling on phones | `npm run build` at the repo root first; MySQL. Each run **re-seeds** `classora_e2e` (`E2E_DATABASE_URL`, must contain "e2e"). Uses installed Edge, or `E2E_BROWSER_CHANNEL=chromium` |
| `node e2e/audit-responsive.mjs [url] [shotsDir]` | every page of every role at 360/390/768/1024/1440 px; lists pages that scroll sideways and the elements causing it | a running server with the demo data |

**Every behaviour change needs a test.** For anything tenant-scoped, include a test that shows another tenant cannot read or change it.

---

## 14. Adding a feature: checklist

1. **Schema:** add models to `schema.prisma` with `tenantId`, timestamps and indexes that start with `tenant_id`. Add the model to **`TENANT_MODELS`**.
2. **Migration:** `npx prisma migrate dev --name <what>` (needs a dev DB). Commit the SQL. Never edit an applied migration.
3. **Service:** put the rules in a service, not in the route. Throw `AppError` with a stable `code` and a message that tells the user what to do. Use `$transaction` and row locks for anything that can race.
4. **Routes:** zod-parse every input, use the right guard, and return small, explicit JSON. Decimals go out as numbers. Money stays in paise.
5. **Audit:** write `audit()` for anything sensitive or irreversible (money, approvals, status changes, grades).
6. **Tests:** unit tests for pure rules; integration tests for the HTTP flow, permissions and tenant isolation.
7. **Frontend:** use `useTenantData`, `useAction` and `Drawer`, and the tenant-aware `Link`. Check the page at phone width.
8. **Docs:** update this file if you add a module, a job, a convention or an exception to the tenancy rule.

---

## 15. Gotchas

- `findUnique({ where: { id } })` on `req.db` works because the extension adds `tenantId` to unique filters (supported since Prisma 5). Don't "fix" it by switching to the raw client.
- `$transaction(async (tx) => …)` on `req.db` gives a **tenant-scoped** `tx`. `$queryRaw` inside it is **not** scoped.
- The `Date` columns are UTC midnight. Compare dates as `YYYY-MM-DD` strings or with `toDbDate`, never with local `new Date()` arithmetic.
- Prisma `Decimal` serialises to a **string** in JSON. Convert it with `Number()` in presenters (the exams module does).
- The tenant cache lives for 5 minutes. After changing a tenant's slug, status, plan or domains, call `refreshTenantCache(tenantId)`.
- `npm run db:seed` **deletes everything**. It refuses to run when `NODE_ENV=production`.
- **Windows:** run the frontend's Vitest from a terminal whose path starts with an upper-case drive letter (`D:\Projects\…`). Some shells report `d:\…`, Vitest then loads twice and every file fails with "Cannot read properties of undefined (reading 'config')".
- **Icons:** `Icon name="…"` only knows the icons listed in `frontend/src/app/icons.ts`, so the whole icon set isn't bundled. After using a new icon, run `npm run icons`; unknown names show a circle.
- **Parents** were removed (Dec 2026, migration `20261204000000_remove_parents`). There is no parent role, portal or sign-up.
