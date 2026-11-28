import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { addMember, auth, createBatch, createTenant, createUser, enroll, makeApp, prisma, randomPhone, tokenFor } from './helpers';
import { templateCsv } from '../src/modules/exams/question-import';

const HOUR = 3600_000;
type M = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

describe('institute team: owner, teachers, staff, batch scope', () => {
  let app: FastifyInstance;
  let C: Awaited<ReturnType<typeof createTenant>>; // coaching centre
  let batchA: string;
  let batchB: string;
  const call = (token: string, method: M, url: string, payload?: unknown) =>
    app.inject({ method, url: `/api/v1${url}`, headers: auth(token, C.host), ...(payload !== undefined ? { payload: payload as object } : {}) });

  /** Owner adds a member through the API and returns their token. */
  async function addTeam(body: Record<string, unknown>) {
    const email = `member-${Math.random().toString(36).slice(2, 9)}@mail.test`;
    const r = await call(C.token, 'POST', '/admin/staff', { email, phone: randomPhone(), name: 'Member', ...body });
    expect(r.statusCode, r.body).toBe(201);
    const user = await prisma.user.findUniqueOrThrow({ where: { email } });
    expect(user.phone).toBeNull();
    return { token: tokenFor(user.id), membershipId: r.json().member.membershipId as string };
  }
  const examBody = (batchIds: string[]) => ({
    title: 'Scoped', durationMinutes: 10, batchIds,
    startsAt: new Date(Date.now() - HOUR).toISOString(), endsAt: new Date(Date.now() + HOUR).toISOString(),
  });

  beforeAll(async () => {
    app = await makeApp();
    C = await createTenant('pro');
    await prisma.tenant.update({ where: { id: C.tenant.id }, data: { kind: 'coaching_center' } });
    batchA = (await createBatch(C.tenant.id)).id;
    batchB = (await createBatch(C.tenant.id)).id;
  });
  afterAll(() => app.close());

  it('an individual teacher can add staff but not more teachers', async () => {
    const solo = await createTenant('pro'); // kind defaults to individual
    const add = (role: string) =>
      app.inject({ method: 'POST', url: '/api/v1/admin/staff', headers: auth(solo.token, solo.host), payload: { email: `x-${Math.random().toString(36).slice(2, 9)}@mail.test`, name: 'X', role } });
    expect((await add('teacher')).json().code).toBe('TEACHERS_NEED_CENTRE');
    const staff = await add('staff');
    expect(staff.statusCode).toBe(201);
    expect(staff.json().member.permissions).toEqual(['students.view']); // least privilege by default
  });

  it('a teacher works only in assigned batches and never gets owner rights', async () => {
    const t = await addTeam({ role: 'teacher', batchIds: [batchA] });
    const access = (await call(t.token, 'GET', '/admin/access')).json();
    expect(access).toMatchObject({ isOwner: false, role: 'teacher', allBatches: false, batchIds: [batchA] });
    expect(access.permissions).toContain('exams.manage');

    // Owner-only areas
    for (const url of ['/admin/website', '/admin/settings', '/admin/staff', '/admin/domains']) {
      expect((await call(t.token, 'GET', url)).statusCode, url).toBe(403);
    }
    // Default teacher rights don't include money
    expect((await call(t.token, 'GET', '/admin/fees')).json().code).toBe('PERMISSION_DENIED');
    const dash = (await call(t.token, 'GET', '/admin/dashboard')).json();
    expect(dash.feesDue).toBeNull();
    expect(dash.incomeByMonth).toEqual([]);

    // Exams: own batch yes, other batch no
    expect((await call(t.token, 'POST', '/admin/exams', examBody([batchA]))).statusCode).toBe(201);
    expect((await call(t.token, 'POST', '/admin/exams', examBody([batchA, batchB]))).json().code).toBe('BATCH_NOT_ASSIGNED');
    // An owner's exam for batch B is invisible to this teacher
    const ownerExam = (await call(C.token, 'POST', '/admin/exams', examBody([batchB]))).json().exam.id;
    expect((await call(t.token, 'GET', `/admin/exams/${ownerExam}`)).statusCode).toBe(404);
    expect((await call(t.token, 'GET', '/admin/exams')).json().items.map((e: { id: string }) => e.id)).not.toContain(ownerExam);
    // Attendance and offline tests are batch-scoped too
    expect((await call(t.token, 'GET', `/admin/attendance?batchId=${batchB}`)).json().code).toBe('BATCH_NOT_ASSIGNED');
    expect((await call(t.token, 'GET', `/admin/attendance?batchId=${batchA}`)).statusCode).toBe(200);
    expect((await call(t.token, 'POST', '/admin/tests', { batchId: batchB, title: 'x', maxMarks: 10, date: '2026-11-01' })).json().code).toBe('BATCH_NOT_ASSIGNED');
    // "mine" batch list for pickers
    expect((await call(t.token, 'GET', '/admin/batches?scope=mine')).json().items.map((b: { id: string }) => b.id)).toEqual([batchA]);
  });

  it('the owner changes rights; changes apply on the next request; the owner is fixed', async () => {
    const t = await addTeam({ role: 'teacher', allBatches: true });
    expect((await call(t.token, 'POST', '/admin/exams', examBody([batchB]))).statusCode).toBe(201);
    const p = await call(C.token, 'PATCH', `/admin/staff/${t.membershipId}`, { permissions: ['attendance.mark'] });
    expect(p.json().member).toMatchObject({ permissions: ['attendance.mark'], customPermissions: true });
    expect((await call(t.token, 'GET', '/admin/exams')).json().code).toBe('PERMISSION_DENIED');

    const owner = (await call(C.token, 'GET', '/admin/staff')).json().items.find((m: { isOwner: boolean }) => m.isOwner);
    expect((await call(C.token, 'PATCH', `/admin/staff/${owner.membershipId}`, { permissions: [] })).json().code).toBe('OWNER_FIXED');
    // A staff membership can't be touched through the student routes
    expect((await call(C.token, 'POST', `/admin/students/${t.membershipId}/remove`)).statusCode).toBe(404);

    expect((await call(C.token, 'POST', `/admin/staff/${t.membershipId}/remove`)).statusCode).toBe(200);
    expect((await call(t.token, 'GET', '/admin/dashboard')).statusCode).toBe(403);
    expect(await prisma.auditLog.count({ where: { entityId: t.membershipId, action: { startsWith: 'staff.' } } })).toBe(3);
  });

  it('a question setter writes questions; a teacher builds the exam from them', async () => {
    const setter = await addTeam({ role: 'staff', title: 'Question setter', permissions: ['questions.manage'] });
    const teacher = await addTeam({ role: 'teacher', batchIds: [batchA] });

    // Setter: question bank yes, exams / students / fees no
    const q1 = await call(setter.token, 'POST', '/admin/question-bank', {
      type: 'single_choice', text: '2+3?', marks: 2, negativeMarks: 0.5, subject: 'Maths', chapter: 'Addition', difficulty: 'easy',
      options: [{ text: '4' }, { text: '5', correct: true }],
    });
    expect(q1.statusCode, q1.body).toBe(201);
    expect((await call(setter.token, 'POST', '/admin/exams', examBody([batchA]))).json().code).toBe('PERMISSION_DENIED');
    expect((await call(setter.token, 'GET', '/admin/students')).json().code).toBe('PERMISSION_DENIED');

    // Bulk upload: dry run reports bad lines, then the template imports
    const bad = await call(setter.token, 'POST', '/admin/question-bank/import', { csv: 'type,question,option_a,option_b,correct\nsingle,Q,a,b,Z', dryRun: true });
    expect(bad.statusCode).toBe(422);
    expect(bad.json().details.errors[0].line).toBe(2);
    const dry = await call(setter.token, 'POST', '/admin/question-bank/import', { csv: templateCsv(), dryRun: true });
    expect(dry.json()).toMatchObject({ dryRun: true, valid: 6 });
    expect(await prisma.questionBankItem.count({ where: { tenantId: C.tenant.id } })).toBe(1); // dry run saved nothing
    const imp = await call(setter.token, 'POST', '/admin/question-bank/import', { csv: templateCsv(), defaults: { subject: 'Mixed' } });
    expect(imp.json().imported).toBe(6);
    const facets = (await call(teacher.token, 'GET', '/admin/question-bank/facets')).json();
    expect(facets.total).toBe(7);
    const tpl = await call(setter.token, 'GET', '/admin/question-bank/template.csv');
    expect(tpl.headers['content-type']).toMatch(/text\/csv/);

    // Teacher picks from the bank: snapshot copies; picking twice skips duplicates
    const list = (await call(teacher.token, 'GET', '/admin/question-bank?subject=Maths')).json();
    expect(list.items).toHaveLength(1);
    expect(list.items[0].options.find((o: { correct: boolean }) => o.correct).text).toBe('5');
    const examId = (await call(teacher.token, 'POST', '/admin/exams', examBody([batchA]))).json().exam.id;
    const pick = await call(teacher.token, 'POST', `/admin/exams/${examId}/questions/from-bank`, { bankItemIds: [q1.json().question.id] });
    expect(pick.json()).toMatchObject({ added: 1, skipped: 0 });
    expect((await call(teacher.token, 'POST', `/admin/exams/${examId}/questions/from-bank`, { bankItemIds: [q1.json().question.id] })).json()).toMatchObject({ added: 0, skipped: 1 });
    // Editing the bank later does not change the exam
    await call(setter.token, 'PUT', `/admin/question-bank/${q1.json().question.id}`, { type: 'true_false', text: 'Changed', marks: 1, correct: true });
    const exam = (await call(teacher.token, 'GET', `/admin/exams/${examId}`)).json();
    expect(exam.questions[0]).toMatchObject({ text: '2+3?', bankItemId: q1.json().question.id, marks: 2 });
    expect(exam.exam.totalMarks).toBe(2);
    // The used question can be hidden when picking
    expect((await call(teacher.token, 'GET', `/admin/question-bank?notInExam=${examId}`)).json().items.map((i: { id: string }) => i.id)).not.toContain(q1.json().question.id);

    // CSV straight into an exam
    const intoExam = await call(teacher.token, 'POST', `/admin/exams/${examId}/questions/import`, { csv: templateCsv() });
    expect(intoExam.json().imported).toBe(6);

    // Another institute cannot see this bank
    const other = await createTenant('pro');
    const theirs = await app.inject({ method: 'GET', url: `/api/v1/admin/question-bank/${q1.json().question.id}`, headers: auth(other.token, other.host) });
    expect(theirs.statusCode).toBe(404);
  });
});

describe('proctoring: copy block and leaving the exam screen', () => {
  let app: FastifyInstance;
  let T: Awaited<ReturnType<typeof createTenant>>;
  let batchId: string;
  const as = (token: string, method: M, url: string, payload?: unknown) =>
    app.inject({ method, url: `/api/v1${url}`, headers: auth(token, T.host), ...(payload !== undefined ? { payload: payload as object } : {}) });

  async function liveExam(over: Record<string, unknown> = {}) {
    const r = await as(T.token, 'POST', '/admin/exams', {
      title: 'Proctored', durationMinutes: 30, batchIds: [batchId], resultVisibility: 'immediate',
      startsAt: new Date(Date.now() - HOUR).toISOString(), endsAt: new Date(Date.now() + HOUR).toISOString(), ...over,
    });
    const id = r.json().exam.id as string;
    await as(T.token, 'POST', `/admin/exams/${id}/questions`, { type: 'true_false', text: 'Sky is blue', marks: 1, correct: true });
    await as(T.token, 'POST', `/admin/exams/${id}/publish`);
    return id;
  }
  async function student() {
    const u = await createUser('S');
    const m = await addMember(T.tenant.id, u.id);
    await enroll(T.tenant.id, batchId, m.id);
    return tokenFor(u.id);
  }

  beforeAll(async () => {
    app = await makeApp();
    T = await createTenant('pro');
    batchId = (await createBatch(T.tenant.id)).id;
  });
  afterAll(() => app.close());

  it('defaults: copy blocked, 5 s away limit, shown to the student', async () => {
    const id = await liveExam();
    const v = (await as(await student(), 'POST', `/me/exams/${id}/start`)).json();
    expect(v.exam).toMatchObject({ blockCopy: true, maxAwaySeconds: 5 });
  });

  it('a short switch is recorded; a long one ends the exam (server clock)', async () => {
    const id = await liveExam();
    const s = await student();
    const v = (await as(s, 'POST', `/me/exams/${id}/start`)).json();
    const ev = (type: string, awayMs?: number) => as(s, 'POST', `/me/exams/${id}/attempts/${v.attempt.id}/events`, { type, awayMs });

    // 2 s away → fine
    await ev('hidden');
    await prisma.examAttempt.update({ where: { id: v.attempt.id }, data: { awaySince: new Date(Date.now() - 2000) } });
    expect((await ev('visible')).json()).toMatchObject({ terminated: false, awaySeconds: 2 });

    // An autosave while hidden doesn't count as "came back"
    await ev('hidden');
    const q = v.questions[0];
    expect((await as(s, 'PUT', `/me/exams/${id}/attempts/${v.attempt.id}/answers`, { answers: [{ questionId: q.id, response: { selected: ['true'] } }] })).statusCode).toBe(200);
    expect((await prisma.examAttempt.findUniqueOrThrow({ where: { id: v.attempt.id } })).awaySince).not.toBeNull();

    // 10 s away → ended, answer saved before leaving still counts
    await prisma.examAttempt.update({ where: { id: v.attempt.id }, data: { awaySince: new Date(Date.now() - 10_000) } });
    expect((await ev('visible')).json()).toMatchObject({ terminated: true, endReason: 'left_screen' });
    const a = await prisma.examAttempt.findUniqueOrThrow({ where: { id: v.attempt.id } });
    expect(a).toMatchObject({ endReason: 'left_screen', autoSubmitted: true, focusLossCount: 2 });
    expect(Number(a.score)).toBe(1);
    // It stays ended
    const again = await as(s, 'GET', `/me/exams/${id}/attempts/${v.attempt.id}`);
    expect(again.json()).toMatchObject({ code: 'ATTEMPT_CLOSED', details: { reason: 'left_screen' } });
    const results = (await as(T.token, 'GET', `/admin/exams/${id}/results`)).json();
    expect(results.students.find((r: { endReason: string }) => r.endReason === 'left_screen')).toBeTruthy();
  });

  it('a missing "visible" event can’t save the student: the next save ends it; client-reported time counts too', async () => {
    const id = await liveExam();
    const s = await student();
    const v = (await as(s, 'POST', `/me/exams/${id}/start`)).json();
    await as(s, 'POST', `/me/exams/${id}/attempts/${v.attempt.id}/events`, { type: 'hidden' });
    await prisma.examAttempt.update({ where: { id: v.attempt.id }, data: { awaySince: new Date(Date.now() - 20_000) } });
    const save = await as(s, 'PUT', `/me/exams/${id}/attempts/${v.attempt.id}/answers`, { answers: [{ questionId: v.questions[0].id, response: { selected: ['true'] } }] });
    expect(save.json().details.reason).toBe('left_screen');

    // Hidden event lost (offline), but the page measured 9 s away
    const s2 = await student();
    const v2 = (await as(s2, 'POST', `/me/exams/${id}/start`)).json();
    await prisma.examAttempt.update({ where: { id: v2.attempt.id }, data: { startedAt: new Date(Date.now() - 60_000) } });
    expect((await as(s2, 'POST', `/me/exams/${id}/attempts/${v2.attempt.id}/events`, { type: 'visible', awayMs: 9000 })).json().terminated).toBe(true);
  });

  it('teachers can turn the limit off: leaving is only recorded', async () => {
    const id = await liveExam({ maxAwaySeconds: null, blockCopy: false });
    const s = await student();
    const v = (await as(s, 'POST', `/me/exams/${id}/start`)).json();
    expect(v.exam).toMatchObject({ blockCopy: false, maxAwaySeconds: null });
    await as(s, 'POST', `/me/exams/${id}/attempts/${v.attempt.id}/events`, { type: 'hidden' });
    await prisma.examAttempt.update({ where: { id: v.attempt.id }, data: { awaySince: new Date(Date.now() - 120_000) } });
    expect((await as(s, 'POST', `/me/exams/${id}/attempts/${v.attempt.id}/events`, { type: 'visible' })).json().terminated).toBe(false);
    const a = await prisma.examAttempt.findUniqueOrThrow({ where: { id: v.attempt.id } });
    expect(a.status).toBe('in_progress');
    expect(a.totalAwaySeconds).toBeGreaterThanOrEqual(119);
  });
});

describe('onboarding: solo teacher or coaching centre', () => {
  let app: FastifyInstance;
  beforeAll(async () => {
    app = await makeApp();
  });
  afterAll(() => app.close());

  it('the application records the kind; the platform admin sees it and can change it', async () => {
    const u = await createUser('Centre owner');
    const slug = `centre-${Date.now().toString(36)}`;
    const r = await app.inject({
      method: 'POST', url: '/api/v1/teacher-signup', headers: auth(tokenFor(u.id), 'classora.cygnatrix.com'),
      payload: { instituteName: 'Bright Future Coaching', slug, kind: 'coaching_center' },
    });
    expect(r.statusCode, r.body).toBe(201);
    expect(r.json().application).toMatchObject({ kind: 'coaching_center', status: 'pending' });
    const admin = await createUser('Admin');
    const list = await app.inject({ method: 'GET', url: `/api/v1/platform/tenants?kind=coaching_center&search=${slug}`, headers: auth(tokenFor(admin.id, true), 'classora.cygnatrix.com') });
    expect(list.json().items[0]).toMatchObject({ slug, kind: 'coaching_center' });
    const id = list.json().items[0].id;
    const patch = await app.inject({ method: 'PATCH', url: `/api/v1/platform/tenants/${id}`, headers: auth(tokenFor(admin.id, true), 'classora.cygnatrix.com'), payload: { kind: 'individual' } });
    expect(patch.json().tenant.kind).toBe('individual');
  });
});
