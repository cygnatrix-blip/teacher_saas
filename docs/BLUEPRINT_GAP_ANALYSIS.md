# Blueprint gap analysis

This compares the Classora codebase with the *Multi-Tenant SaaS Feature Blueprint* (modelled on CurePlus) and records what this round of work changed. Reviewed 27 Nov 2026.

**Legend:** ✅ in place · 🟡 partly in place · ❌ missing · **NEW** added in this round

---

## 0. Headline findings

1. **The stack differs from the blueprint, and that is fine.** The blueprint's prompt asks for Laravel / PHP 8.4 / Blade / MariaDB on Hostinger shared hosting with "one cron, no daemons". Classora is **Node (Fastify) + Prisma + MySQL + React**, which is a sound, modern stack. Rewriting it in Laravel would throw away working, tested code for no product gain. **Recommendation: keep the stack.** The real constraint is hosting:
   - The API is a long-running Node process, so it needs a host that runs Node apps (a VPS or a Node-capable plan), not PHP-only shared hosting.
   - The "one cron, no daemons" model is **already supported for jobs**. Every job runs without Redis or a worker through `npm run job -- <name>`, so a crontab can drive them. Redis and the BullMQ worker are optional.
2. **The foundation is good:**
   - fail-closed tenant isolation, tested through the API;
   - OTP and password auth with refresh-token rotation and reuse detection;
   - platform approval flow, custom domains with DNS and HTTPS verification;
   - money in paise with row locks and idempotency keys;
   - signed, idempotent payment webhooks;
   - an audit log for money and approvals.
3. **The biggest product gaps** (see §18 for order): 2FA and admin hardening, a notification hub (email, SMS, push, per-event opt-out), private file delivery, PWA, an organisation-level permission matrix, fee installments, discounts and late fees, admissions/CRM, timetable, homework, report cards and certificates as PDFs, parent consent and privacy controls, platform billing, and operations (backups, monitoring).
4. **Online exams were missing. They are now built end to end**, as requested (see §16).

---

## 1. Platform foundation

| Blueprint item | Status | Notes |
|---|---|---|
| One app, many organisations; every row has the org id | ✅ | `tenant_id` on every tenant table, one schema |
| Fail-closed isolation; cross-org reads are deliberate | ✅ | `tenantDb()` Prisma extension. Raw-client uses are listed in ARCHITECTURE §5. **NEW:** exam tables added to `TENANT_MODELS` |
| Background jobs know their organisation | ✅ | Per-tenant fan-out, `tenantDb(tenantId)` per job |
| Portals: super admin, organisation, end customer, public | ✅ | `/platform`, `/:slug/admin`, `/:slug/app`, `/:slug` |
| Installable PWA, branded per organisation, offline shell | ❌ | No manifest or service worker. Recommended next (cheap, high value for students on phones) |
| Built for cheap shared hosting (one cron, no daemons, pre-built frontend) | 🟡 | Jobs can run from cron without Redis. The API still needs a Node process (see §0) |
| Languages: English, Hindi, Bengali | ❌ | All UI text is English and hard-coded |

## 2. Accounts, roles and sign-in

| Item | Status | Notes |
|---|---|---|
| Users in several organisations, switch between them | ✅ | Memberships; "My teachers" switcher |
| Combinable roles | ✅ **NEW** | One membership per person, but its permissions are any combination of 10 keys (for example teacher + question setter) |
| Per-organisation permission toggles per role | ✅ **NEW** | Per person, set by the owner, with presets (Teacher, Question setter, Exam coordinator, Front office, Accountant). Enforced on the server, with batch scope |
| Invitations by email | 🟡 **NEW** | The owner adds team members by mobile number (they sign in with OTP). No email invitation |
| Password or one-time code | ✅ | SMS OTP and password. Email OTP ❌ |
| 2FA (authenticator / email) with recovery codes | ❌ | **High priority for teachers and platform admins** |
| Lockout after repeated failures | 🟡 | Rate limits on OTP and password. **NEW:** an extra per-account password limit stops guesses spread across many IPs |
| Email verification, password reset | ❌ | There is no email channel. Reset is effectively "log in by OTP, then set a password" |
| Device sessions: see and sign out other devices | 🟡 | Refresh tokens store the device, and logout can revoke all. No UI or list endpoint |
| End customers sign in with a code, no password | ✅ | Students and parents use SMS OTP |
| Family members share one mobile | 🟡 | A parent account links several children (guardianships). Siblings can't share one phone as two students |

## 3. Onboarding and approval

| Item | Status | Notes |
|---|---|---|
| Self signup with details | ✅ | `POST /teacher-signup`, slug check with suggestions. **NEW:** individual teacher vs coaching centre, shown to and changeable by the platform admin |
| Proof document upload | ❌ | No document in the application |
| Pending state: can set up but nothing public or money-related | 🟡 | Pending tenants don't resolve at all, so they can't set up batches before approval and there is no sample data |
| Approval queue, approve, reject with reason, resubmit | ✅ | Platform console and API |
| Owner told by email / WhatsApp on decision | ❌ | No notification on approve or reject |
| Sample data wiped at approval | ❌ | No sample data mode |
| Professional (teacher) verification | ❌ | |
| Access end date with reminders and lock | ❌ | |
| Dashboard setup checklist | 🟡 | The dashboard exists; no guided checklist |

## 4. Organisation setup

| Item | Status | Notes |
|---|---|---|
| Branches / locations | ❌ | Single location per tenant |
| Staff management | ✅ **NEW** | Owner-only **Team** page: add teachers (centres) and staff, permissions, batch assignment, block, remove. Audit-logged |
| Branding (logo, colour, tagline, about, highlights, contact, preview) | ✅ | Admin → Website |
| Free public website per organisation | ✅ | `/:slug` with batches, results, testimonials, FAQ-like content |
| Custom domains: DNS verification, HTTPS check, re-checks, neutral 404 | ✅ | Strong implementation (see `domain.service.ts`) |
| Booking link and QR posters | ❌ | |
| Integrations page (own gateway, UPI, SMTP, WhatsApp, Drive) | 🟡 | UPI id in settings. Razorpay, WhatsApp and SMS are **platform-wide env keys**, not per institute |

## 5. Core operations (coaching mapping)

| Item | Status | Notes |
|---|---|---|
| Student records, quick add, duplicate detection | ✅ | Matched by phone (global user) |
| Calendar / timetable with clash checks | ❌ | Batches store a weekly schedule, but nothing checks teacher or room clashes |
| Attendance per class | ✅ | Per batch per day, bulk upsert, monthly view |
| Session notes / progress notes | ❌ | |
| Signed documents (report card, certificate) as PDF with number and signature | ❌ | |
| Catalogue (courses, subjects, chapters, question bank) | 🟡 | **NEW:** a question bank by subject, chapter, difficulty and tags, with bulk CSV upload. No course catalogue |
| Follow-ups list | ❌ | |

## 6. Billing and payments

| Item | Status | Notes |
|---|---|---|
| One-screen billing, part payments, dues | ✅ | Invoices, partial payments, outstanding totals |
| GST invoices, invoice series, refunds, cancellations | ❌ | Waive only. No GST, refunds or credit notes |
| Money as whole paise | ✅ | |
| Organisation's own gateway | 🟡 | Razorpay, but with **platform** keys: money lands in the platform's account |
| Signed, idempotent webhooks, reconciliation | ✅ | **NEW:** fixed a race where a cash payment recorded at the same moment as an online one dropped the online money. It now applies what is owed under the invoice lock and flags the excess for refund (`payment.overpaid`). Regression test added |
| Direct UPI with QR + transaction id + staff confirm | 🟡 | Staff can record UPI with a reference. No QR or student-submitted UTR flow |
| Reports: daily cash, monthly income, Excel / PDF | 🟡 | Dashboard with 6-month income. No exports |

## 7. Messaging and notifications

| Item | Status | Notes |
|---|---|---|
| One notifier (WhatsApp, SMS, email, push) with de-dup | 🟡 | WhatsApp fee reminders. **NEW:** email through an outbox with retries and de-dup. No SMS or push notifications yet |
| Automatic messages (reminders, receipts, results…) | 🟡 | Fee reminders only |
| Quiet hours, per-event opt-out | ❌ | |
| Customers hear from the organisation, not the platform | 🟡 **NEW** | Email ✅: each institute's own SMTP, encrypted, with a test button; the platform account is only for onboarding. WhatsApp still uses one platform number |
| Signed expiring share links | ❌ | |
| Web push | ❌ | |

## 8. Customer (student / parent) portal

| Item | Status | Notes |
|---|---|---|
| Records from every institute in one place | ✅ | Institute switcher |
| Attendance, fees, online payment, tests, materials, notices | ✅ | **NEW:** online exams and results |
| Consents, data rights (download, correct, delete) | ❌ | |
| Notification settings | ❌ | |

## 9. Chat

| Item | Status |
|---|---|
| Student/parent ↔ teacher chat, files, encryption at rest | ❌ |

## 10. File storage

| Item | Status | Notes |
|---|---|---|
| Private files behind permission-checked, logged routes | 🟡 | Uploads are presigned and keyed by tenant, but read URLs are **public** (`S3_PUBLIC_URL`). A student who leaves keeps working links. Move to short-lived signed GET URLs |
| Upload safety (type, size, generated names) | ✅ | Allow-list, 50 MB limit, UUID names. Images not re-encoded |
| Google Drive per organisation | ❌ | |

## 11. Platform business (super admin)

| Item | Status | Notes |
|---|---|---|
| Plans and limits | ✅ | Editable plans; limits enforced on students, batches, domains, WhatsApp and online payments. **NEW:** also enforced when a batch is un-archived |
| Trials, coupons, subscriptions on the platform gateway, auto-suspend | ❌ | The console's renewal date and "paid" flag are browser-only placeholders (see `platform-store.ts`) |
| Feature flags per plan and per organisation | 🟡 | Plan booleans only |
| Support tickets, announcements, templates | ❌ | |
| Organisations list, export, suspend | 🟡 | List, suspend and slug change ✅; export ❌ |
| Impersonate (logged) | ❌ | |
| IT admins with roles | ❌ | One `isPlatformAdmin` flag |
| Integration settings in the browser, encrypted secrets | ❌ | Env vars only |
| Maintenance mode, legal pages | ❌ | UI placeholder only |

## 12. Security and compliance

| Item | Status | Notes |
|---|---|---|
| Audit log | ✅ | Money, memberships, tenants, domains, plans. **NEW:** every exam action and grade |
| Encryption at rest for sensitive text | ❌ | No sensitive free text yet beyond notes. Add an AES-GCM helper before chat or notes ship |
| CSP with nonces | 🟡 | The API is JSON (helmet on, CSP off there). The SPA has no CSP header. Set one in Caddy |
| Rate limits, IP blocking | 🟡 | Global, OTP and password limits. **NEW:** the global limit is per user when signed in, so a classroom behind one NAT IP isn't locked out mid-exam. No IP block list |
| Security centre (reset 2FA, block IPs) | ❌ | |
| Breach workflow, data requests | ❌ | |
| Versioned API with scoped keys | 🟡 | `/api/v1` versioned. No API keys |
| Tokens in `localStorage` | 🟡 | Standard for SPAs but exposed to XSS. Consider an httpOnly refresh cookie plus an in-memory access token |

## 13. Operations

| Item | Status | Notes |
|---|---|---|
| Backups (encrypted, retention, restore test) | ❌ | Rely on the host's MySQL backups for now; add a scripted `mysqldump` with retention |
| Monitoring (queue, failed jobs, cron heartbeat, errors) | 🟡 | `/healthz` checks DB and cache. No error tracking or heartbeat |
| One-command deploy | ❌ | |
| Automated tests on every push, static analysis | ✅ **NEW** | `.github/workflows/ci.yml`: typecheck, unit and integration tests on MySQL 8, builds. 58 tests (16 unit + 42 integration, 7 of them new) |

## 14. Design principles

| Principle | Status |
|---|---|
| Mobile-first | ✅ Responsive layouts. The new exam screen is built phone-first |
| Plain wording; errors say what to do next | ✅ Error `message`s are written for users |
| Only the responsible professional writes professional records | 🟡 Any staff member can grade |
| Nothing irreversible without confirmation and audit | 🟡 Exam publish, close and archive confirm and audit. Some older actions don't confirm |
| Customer hears from the organisation | ❌ See §7 |

## 15–16. Coaching-specific features

| Item | Status | Notes |
|---|---|---|
| Courses → batches → students, capacity, dates, fees | 🟡 | Batches with capacity and fees. No course layer, no start or end dates |
| Admissions: enquiry → counselling → demo → admission form → student | 🟡 | Join request with preferred batch and note. No CRM or follow-ups |
| Timetable with clash checks, substitutes | ❌ | |
| Attendance (phone, QR) + absence alert to parents | 🟡 | Phone ✅; QR ❌; absence alert ❌ |
| Fees: plans, installments, discounts, scholarships, late fees | 🟡 | Per-student fee override. No installments, discounts or late fees |
| Study material, controlled downloads | 🟡 | ✅ material; downloads not controlled (see §10) |
| Homework and assignments with submissions and grading | ❌ | |
| **Tests and exams: online MCQ with timer, offline marks, rank lists, result cards, trends** | ✅ **NEW** | See below. Offline marks already existed. Result cards as PDF are still ❌ |
| Report cards and certificates (branded PDF) | ❌ | |
| Parent portal | ✅ | Attendance, marks, fees, notices, **exam results** |
| Notices per batch / institute | ✅ | Per branch needs branches |
| Teacher management (subjects, payouts, leave) | ❌ | |
| Live classes (links, recordings, attendance) | ❌ | |
| Results showcase on the website | ✅ | Website "results" section (manual content) |
| Privacy for minors (consent, guardian contact, limited data to peers) | 🟡 | Peers never see each other's data. **NEW:** exam rank and class statistics are aggregates only. No consent records |

### Online exam system (NEW, production-ready scope)

- **Teacher:**
  - create an exam (window, duration, batches, attempts, pass mark, shuffling, result visibility, answer review);
  - six question types with marks, negative marking, images and explanations;
  - reorder, copy from another exam, duplicate;
  - publish, unpublish, *Close now*, *Release results*;
  - live results with a rank list, pass/fail, time taken, tab-switch count and per-question analytics;
  - grade written answers, with feedback;
  - export to CSV.
- **Student:**
  - live, upcoming and past lists;
  - an instructions screen;
  - a full-screen exam: server-fixed timer, autosave with offline retry, question palette with "mark for review", confirm before submit, auto-submit at zero, resume after reload or on another device;
  - a result page with score, %, pass/fail, rank, class average, and a review with correct answers and explanations when the teacher allows it.
- **Parent:** sees the child's exams and results.
- **Integrity:**
  - the deadline is fixed on the server, with a 30 s grace;
  - expired attempts are auto-submitted lazily and by a 1-minute job;
  - answer keys never reach the browser before results;
  - the paper is frozen after the first start;
  - unique attempts, row-locked idempotent submit;
  - tenant-scoped everywhere;
  - audit-logged.
- **Tests:** 16 unit tests (grading, ranking, shuffling, schema rules) and 6 integration tests (full flow, isolation and permissions, timing and auto-submit, background job, validation, duplicate and import).
- **Not included yet** (natural next steps):
  - question bank by subject and chapter;
  - bulk import from CSV or Word;
  - per-student extra time (accessibility);
  - PDF result cards;
  - notifications when an exam opens or results are out;
  - section-wise papers (for example Physics / Chemistry / Maths with separate timers).

---

## 17. Issues found and fixed in this round

| # | Area | Problem | Fix |
|---|---|---|---|
| 1 | Payments | The webhook computed the remaining balance **outside** the invoice lock. If cash was recorded at the same moment, `recordPayment` threw "amount exceeds due". The webhook logged a warning and marked the order paid **without recording the money**, and the refund flag was computed from stale data | `recordPayment({clamp: true})` applies what is owed **under the row lock** and returns `excess`. The webhook audits `payment.overpaid` with the exact excess. Unexpected errors now return 5xx so Razorpay retries. Regression test added |
| 2 | Rate limiting | The global limit was per **IP**. A coaching centre puts a whole classroom behind one NAT IP, so 40 students autosaving an exam would hit 300 requests/min and get locked out | The limiter runs after auth and keys on the user id when signed in, and on the IP otherwise |
| 3 | Auth | The password limit was only per IP + account, so guesses spread across many IPs were unlimited | An extra per-account limit (30 per 10 min) |
| 4 | Plans | Un-archiving a batch through `PATCH /admin/batches/:id` skipped the plan's batch limit | The same check as create |
| 5 | Seed | The new exam tables would break `wipe()` (foreign keys) | Wipe order updated; a demo exam is seeded for each institute |
| 6 | Frontend | The crash screen said "Reset demo data", and its button wiped **all** `localStorage` | It now offers "Reload page" or "Sign out and start again", clearing only the auth keys |
| 7 | Tooling | No CI; tests weren't typechecked | GitHub Actions workflow; `npm run typecheck` also checks tests and the seed; `npm run test:unit` needs no DB |

**Noticed, not changed (worth scheduling):**

- The frontend bundle is about 1.8 MB (≈480 KB gzip) in one chunk. Lazy-load the portals (`React.lazy`) and the 3D landing effect.
- Uploaded files are publicly readable by URL (§10).
- Tokens are in `localStorage` (§12).
- The platform console's subscription and settings data is browser-only (`platform-store.ts`).

---

## 18. Recommended order for the remaining gaps

1. **Security baseline:**
   - TOTP 2FA for teachers and platform admins, with recovery codes;
   - a device-sessions list with revoke;
   - private signed file URLs;
   - a CSP header for the SPA in Caddy;
   - an encryption helper for future sensitive fields.
2. **Notifications hub:**
   - one `notify(event, recipients)` service over WhatsApp, SMS, email and web push;
   - templates, de-dup, quiet hours and per-event opt-out.

   First events: exam published, results out, absence alert, fee receipt, approval decision.
3. **PWA:** manifest per tenant (name, colour, icon) and a service worker with an offline shell. This makes the exam and attendance screens installable.
4. **Fees v2:** installments, discounts and scholarships, late fees, receipts as PDF, student-submitted UPI reference with staff confirmation, Excel/PDF reports.
5. **Academic v2:**
   - timetable with teacher and room clash checks (reuse the batch schedule);
   - homework with submissions;
   - report cards and certificates as numbered PDFs;
   - a question bank by subject and chapter (exams already support copying questions).
6. **Admissions CRM:** enquiry from the website, follow-ups, demo class, admission form with documents, convert to student.
7. **Platform business:**
   - real subscriptions on the platform gateway (trial, grace period, auto-suspend);
   - per-tenant feature flags;
   - logged impersonation;
   - support tickets;
   - per-tenant integrations (own Razorpay keys, own WhatsApp number) with encrypted secrets.
8. **Org structure:** branches, a staff invitation flow, and a role → permission matrix per institute.
9. **Operations:** scripted encrypted backups with a restore test, error tracking, a cron/job heartbeat, and a one-command deploy.
10. **Languages:** extract strings and add Hindi and Bengali for the student and parent side.

---

## 19. Round 2: team, question bank, exam security (28 Nov 2026)

| Need | Done |
|---|---|
| The platform admin approves teachers **and coaching centres** | Signup asks which one. The approvals list and console show it, and the platform admin can switch it |
| A coaching centre adds multiple teachers | Owner → **Team** → Add member (teacher). An individual teacher can add staff only (`TEACHERS_NEED_CENTRE`) |
| Owner creates staff for specific roles (question setter, exam creator…) | Presets plus per-person permission ticks. Defaults: teachers can write questions and create exams; staff start with least privilege |
| Assign batches to teachers | Per person: all batches, or chosen ones. Exams, attendance and offline tests respect it |
| Only people with exam rights create exams, batch-wise | `exams.manage` is required; batches must be within the creator's scope |
| Assistants write questions, teachers build exams from them | **Question bank** (subject, chapter, difficulty). Teachers pick from it; picks are copied into the exam |
| Bulk question upload | CSV for the bank or straight into an exam, with a template, dry-run preview, and line-by-line errors. All or nothing |
| No copying, no tab switching (more than 5 s ends the exam) | Per-exam setting, on by default. Server-measured absence, warnings before start and after each return, teacher sees reasons and time away |
| **Security fix found on the way** | `ownerGuard` used to mean "role = teacher", so any added teacher would have had owner rights (website, domains, settings). It now checks the real owner. Student routes could also edit or remove staff memberships; now they can't |

Tests: 22 unit and 51 integration, all passing (`tests/team-and-question-bank.test.ts` covers this round).

**Still open from this area:**
- email invitations;
- per-plan limits on team size;
- a fullscreen requirement and webcam proctoring (deliberately not done: invasive for minors, and unreliable on phones);
- Excel `.xlsx` upload (CSV only for now, since Excel saves CSV in one step);
- images inside bulk upload (use `image_url`).

---

## 20. Round 3: email (28 Nov 2026)

- **Platform SMTP** (env) sends teacher and institute onboarding emails: application received (to the owner and to platform admins), approved, rejected.
- **Institute SMTP** (Admin → Settings → Email, owner only) sends to that institute's students and staff:
  - welcome to a new team member (optional email on Add member);
  - admission approved;
  - exam published;
  - results released.

  Nothing is sent to them if the institute hasn't set it up.
- Provider presets: Gmail, Outlook, Zoho India, Hostinger, custom.
- Encrypted password, SSRF protection, rate-limited test send, plain-language SMTP errors.
- Outbox with retries, de-duplication and a "skipped" status.
- Tests: 6 unit and 6 integration (`tests/unit/email.test.ts`, `tests/email.test.ts`).

Still open: email OTP or email verification of addresses, unsubscribe and per-event opt-out, bounce handling, an email log page for owners, and DKIM/SPF guidance for institutes' own domains.

---

## 21. Round 4: files, Google Drive, own payment gateways, super admin, design (Dec 2026)

| Area | Before | Now |
|---|---|---|
| **File storage** | Uploads went to an S3 bucket that wasn't configured, so **nothing was saved**. Files would have had public links that anyone (or a student who left) could open. | Private folder on our server. Content-type check by real content. Permission-checked, 30-minute signed links, re-checked on every open, every open logged. Range support for video. Logo upload added. |
| **Document sharing** | No access control, no log | As above. Students see only their batches' material; parents only their children's. |
| **Google Drive** (blueprint §10) | ❌ | ✅ Connect one or more Google accounts (`drive.file` only), 5-minute copy job to the account with the most space, "connect again" detection, consent-recorded server-copy removal, bring-back, super admin File storage page. Setup guide: GOOGLE_DRIVE_SETUP.md |
| **Payments** (blueprint §6) | Platform-wide Razorpay keys, so money went to Classora's account | Each institute uses its **own** Razorpay or Cashfree, with per-institute signed webhooks (Cashfree with replay window). Or its own **UPI ID**: QR or UPI-app link, 12-digit UTR used once, staff confirm or reject with a reason. |
| **Super admin: domains** | One text box per institute | Full Domains page: status, DNS records with copy, last check, failures, error, Check now, Remove |
| **Super admin: integrations** | ❌ | Google keys (encrypted), platform email status, payments note |
| **Super admin: fake settings** | Trial days, auto-suspend and 2FA switches saved only in the browser | Replaced with an honest "not available yet" note |
| **Design** | 152 text sizes of 5–11px (38 sizes in total), focus outlines removed everywhere, low-contrast grey text | Type scale with a 12px floor (11px for caps tags), visible keyboard focus, AA-contrast helper text, reduced-motion support, 16px inputs on phones, consistent badges, tables and buttons |

Tests: 28 unit and 75 integration (103 in total), all passing. New this round: `files-drive.test.ts` and `payments-own-gateway.test.ts`.

**Still open:**
- **Super admin (blueprint §11):**
  - IT admin accounts with their own roles (today there is one super admin level);
  - two-factor sign-in for super admins;
  - logged impersonation;
  - support tickets;
  - organisation export;
  - real platform billing (trials, renewals, auto-suspend);
  - maintenance mode;
  - editable legal pages.
- **Files:**
  - images are not re-encoded (EXIF metadata such as phone GPS stays in photos);
  - no virus scanning;
  - no per-plan storage quota.
- **Design:**
  - the visual changes are verified by build and type-check only. **Review on a phone and a laptop** before release.
  - the 1.8 MB single JavaScript bundle should be split per area.
