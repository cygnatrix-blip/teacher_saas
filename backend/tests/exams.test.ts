import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { addMember, auth, createBatch, createTenant, createUser, enableTestPayments, enroll, makeApp, prisma, tokenFor } from './helpers';
import { finalizeExpiredAttempts } from '../src/modules/exams/exam.service';

const HOUR = 3600_000;

describe('online exams', () => {
  let app: FastifyInstance;
  let T: Awaited<ReturnType<typeof createTenant>>;
  let batchId: string;
  let s1: { token: string; membershipId: string };
  let s2: { token: string; membershipId: string };
  let outsider: { token: string };

  const as = (token: string) => ({ headers: auth(token, T.host) });
  const teacher = () => as(T.token);
  const req = (method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', url: string, token: string, payload?: unknown) =>
    app.inject({ method, url: `/api/v1${url}`, ...as(token), ...(payload !== undefined ? { payload: payload as object } : {}) });

  async function student(name: string, enrolled = true) {
    const u = await createUser(name);
    const m = await addMember(T.tenant.id, u.id);
    if (enrolled) await enroll(T.tenant.id, batchId, m.id);
    return { token: tokenFor(u.id), membershipId: m.id, userId: u.id };
  }

  /** Draft exam with one question of each auto-graded type + one descriptive. */
  async function buildExam(over: Record<string, unknown> = {}) {
    const now = Date.now();
    const r = await req('POST', '/admin/exams', T.token, {
      title: 'Unit test', durationMinutes: 30, startsAt: new Date(now - HOUR).toISOString(), endsAt: new Date(now + HOUR).toISOString(),
      batchIds: [batchId], resultVisibility: 'immediate', passPercent: 50, ...over,
    });
    expect(r.statusCode).toBe(201);
    const examId = r.json().exam.id as string;
    const qs = [
      { type: 'single_choice', text: '2+2?', marks: 4, negativeMarks: 1, options: [{ text: '3' }, { text: '4', correct: true }] },
      { type: 'multiple_choice', text: 'Primes?', marks: 4, options: [{ text: '2', correct: true }, { text: '4' }, { text: '5', correct: true }] },
      { type: 'numeric', text: 'g?', marks: 2, answer: 9.8, tolerance: 0.1 },
      { type: 'short_text', text: 'Capital?', marks: 2, acceptedAnswers: ['New Delhi'] },
      { type: 'descriptive', text: 'Explain.', marks: 8 },
    ];
    for (const q of qs) expect((await req('POST', `/admin/exams/${examId}/questions`, T.token, q)).statusCode).toBe(201);
    return examId;
  }

  beforeAll(async () => {
    app = await makeApp();
    T = await createTenant('pro');
    batchId = (await createBatch(T.tenant.id)).id;
    s1 = await student('S1');
    s2 = await student('S2');
    outsider = await student('Outsider', false);
  });
  afterAll(() => app.close());

  it('full flow: build → publish → take → auto-grade → manual grade → rank', async () => {
    const examId = await buildExam();
    const detail = (await req('GET', `/admin/exams/${examId}`, T.token)).json();
    expect(detail.exam.totalMarks).toBe(20);
    expect(detail.exam.questionCount).toBe(5);

    // Drafts are invisible to students.
    expect((await req('GET', `/me/exams/${examId}`, s1.token)).statusCode).toBe(404);
    expect((await req('POST', `/admin/exams/${examId}/publish`, T.token)).statusCode).toBe(200);

    // Start returns questions WITHOUT answer keys or explanations.
    const start = await req('POST', `/me/exams/${examId}/start`, s1.token);
    expect(start.statusCode).toBe(200);
    const view = start.json();
    const raw = JSON.stringify(view);
    expect(raw).not.toMatch(/answerKey|correct|acceptedAnswers|explanation/);
    expect(view.attempt.remainingSeconds).toBeGreaterThan(29 * 60);
    expect(view.questions).toHaveLength(5);

    // Starting again resumes the same attempt (double click / second tab).
    expect((await req('POST', `/me/exams/${examId}/start`, s1.token)).json().attempt.id).toBe(view.attempt.id);

    const byType = Object.fromEntries(view.questions.map((q: { type: string }) => [q.type, q]));
    const opt = (type: string, text: string) => byType[type].options.find((o: { text: string }) => o.text === text).id;
    const save = await req('PUT', `/me/exams/${examId}/attempts/${view.attempt.id}/answers`, s1.token, {
      answers: [
        { questionId: byType.single_choice.id, response: { selected: [opt('single_choice', '4')] } },
        { questionId: byType.multiple_choice.id, response: { selected: [opt('multiple_choice', '2')] } }, // incomplete → wrong
        { questionId: byType.numeric.id, response: { value: 9.75 } },
        { questionId: byType.short_text.id, response: { text: ' new delhi' } },
        { questionId: byType.descriptive.id, response: { text: 'Because…' } },
      ],
    });
    expect(save.statusCode).toBe(200);

    // Invalid response shapes are rejected.
    const bad = await req('PUT', `/me/exams/${examId}/attempts/${view.attempt.id}/answers`, s1.token, {
      answers: [{ questionId: byType.single_choice.id, response: { selected: ['nope'] } }],
    });
    expect(bad.json().code).toBe('INVALID_RESPONSE');

    const sub = await req('POST', `/me/exams/${examId}/attempts/${view.attempt.id}/submit`, s1.token);
    expect(sub.statusCode).toBe(200);
    expect(sub.json().attempt.score).toBe(8); // 4 + 0 + 2 + 2, descriptive pending
    expect(sub.json().attempt.needsGrading).toBe(true);
    // Submitting twice is harmless.
    expect((await req('POST', `/me/exams/${examId}/attempts/${view.attempt.id}/submit`, s1.token)).json().attempt.score).toBe(8);
    // No more saving after submit; no second attempt (maxAttempts = 1).
    expect((await req('PUT', `/me/exams/${examId}/attempts/${view.attempt.id}/answers`, s1.token, { answers: [{ questionId: byType.numeric.id, response: { value: 1 } }] })).json().code).toBe('ATTEMPT_CLOSED');
    expect((await req('POST', `/me/exams/${examId}/start`, s1.token)).json().code).toBe('NO_ATTEMPTS_LEFT');

    // Questions are frozen now.
    expect((await req('POST', `/admin/exams/${examId}/questions`, T.token, { type: 'true_false', text: 'x', marks: 1, correct: true })).json().code).toBe('EXAM_HAS_ATTEMPTS');

    // Teacher grades the essay.
    const grade = await req('PUT', `/admin/exams/${examId}/attempts/${view.attempt.id}/grades`, T.token, {
      grades: [{ questionId: byType.descriptive.id, marks: 6, feedback: 'Good' }],
    });
    expect(grade.statusCode).toBe(200);
    expect(grade.json()).toMatchObject({ score: 14, needsGrading: false, status: 'graded' });
    expect((await req('PUT', `/admin/exams/${examId}/attempts/${view.attempt.id}/grades`, T.token, { grades: [{ questionId: byType.descriptive.id, marks: 9 }] })).json().code).toBe('MARKS_OUT_OF_RANGE');

    // Second student, all blank → 0, not negative.
    const v2 = (await req('POST', `/me/exams/${examId}/start`, s2.token)).json();
    expect((await req('POST', `/me/exams/${examId}/attempts/${v2.attempt.id}/submit`, s2.token)).json().attempt.score).toBe(0);

    const results = (await req('GET', `/admin/exams/${examId}/results`, T.token)).json();
    expect(results.summary).toMatchObject({ eligible: 2, attempted: 2, highest: 14, lowest: 0, passed: 1 });
    expect(results.students[0]).toMatchObject({ rank: 1, score: 14, percent: 70, passed: true });
    expect(results.questions.find((q: { type: string }) => q.type === 'single_choice').correct).toBe(1);

    // Student result: review with correct answers (showAnswers default), no other student's name.
    const mine = await req('GET', `/me/exams/${examId}/result`, s1.token);
    expect(mine.statusCode).toBe(200);
    expect(mine.json()).toMatchObject({ score: 14, totalMarks: 20, percent: 70, passed: true });
    expect(mine.json().rank).toBeNull(); // window still open → no rank yet
    expect(mine.json().review.find((r: { question: { type: string } }) => r.question.type === 'descriptive').feedback).toBe('Good');

    // After close: rank appears.
    expect((await req('POST', `/admin/exams/${examId}/close`, T.token)).statusCode).toBe(200);
    const ranked = (await req('GET', `/me/exams/${examId}/result`, s2.token)).json();
    expect(ranked.rank).toBe(2);
    expect(ranked.classStats).toMatchObject({ count: 2, highest: 14 });
    expect(JSON.stringify(ranked)).not.toContain('S1'); // no names of classmates
  });

  it('question images: upload by question writers, shown to students by link; option images reach the student', async () => {
    const png = Buffer.from('89504e470d0a1a0a0000000d4948445200000001000000010806000000' + '1f15c4890000000d49444154789c6360000002000001e221bc330000000049454e44ae426082', 'hex');
    const upload = async (token: string) => {
      const boundary = 'x' + Date.now();
      const body = Buffer.concat([
        Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="q.png"\r\nContent-Type: image/png\r\n\r\n`),
        png,
        Buffer.from(`\r\n--${boundary}--\r\n`),
      ]);
      return app.inject({ method: 'POST', url: '/api/v1/files?purpose=question', headers: { ...auth(token, T.host), 'content-type': `multipart/form-data; boundary=${boundary}` }, payload: body });
    };
    expect((await upload(s1.token)).statusCode).toBe(403); // students can't
    const up = await upload(T.token);
    expect(up.statusCode, up.body).toBe(201);
    const url = up.json().publicUrl as string;
    expect(url).toMatch(/\/files\/[0-9a-f-]{36}\/public$/);
    const img = await app.inject({ method: 'GET', url, headers: { host: T.host } });
    expect(img.statusCode).toBe(200);
    expect(img.headers['content-type']).toContain('image/png');

    const examId = (await req('POST', '/admin/exams', T.token, {
      title: 'Images', durationMinutes: 10, startsAt: new Date(Date.now() - HOUR).toISOString(), endsAt: new Date(Date.now() + HOUR).toISOString(), batchIds: [batchId],
    })).json().exam.id as string;
    const add = await req('POST', `/admin/exams/${examId}/questions`, T.token, {
      type: 'single_choice', text: 'Pick the graph of $y=x^2$', imageUrl: url, marks: 4,
      options: [{ imageUrl: url, correct: true }, { text: 'A straight line' }],
    });
    expect(add.statusCode, add.body).toBe(201);
    expect((await req('POST', `/admin/exams/${examId}/publish`, T.token)).statusCode).toBe(200);
    const start = (await req('POST', `/me/exams/${examId}/start`, s1.token)).json();
    const sq = start.questions[0];
    expect(sq).toMatchObject({ text: 'Pick the graph of $y=x^2$', imageUrl: url });
    expect(sq.options.find((o: { imageUrl?: string }) => o.imageUrl === url)).toBeTruthy();
    expect(JSON.stringify(start)).not.toContain('answerKey'); // keys never reach students
  });

  it('students outside the exam’s batches and other tenants cannot take it', async () => {
    const examId = await buildExam();
    await req('POST', `/admin/exams/${examId}/publish`, T.token);
    expect((await req('POST', `/me/exams/${examId}/start`, outsider.token)).statusCode).toBe(404);

    // Another institute's student, using that institute's host, can't reach this exam.
    const other = await createTenant('pro');
    const u = await createUser('Foreign');
    await addMember(other.tenant.id, u.id);
    const r = await app.inject({ method: 'POST', url: `/api/v1/me/exams/${examId}/start`, headers: auth(tokenFor(u.id), other.host) });
    expect(r.statusCode).toBe(404);
    // …nor can the other teacher read it.
    expect((await app.inject({ method: 'GET', url: `/api/v1/admin/exams/${examId}`, headers: auth(other.token, other.host) })).statusCode).toBe(404);

    // Students can't use the teacher API.
    expect((await req('GET', `/admin/exams/${examId}/results`, s1.token)).statusCode).toBe(403);
  });

  it('time is enforced by the server; expired attempts are auto-submitted', async () => {
    const examId = await buildExam({ resultVisibility: 'after_close' });
    await req('POST', `/admin/exams/${examId}/publish`, T.token);
    const v = (await req('POST', `/me/exams/${examId}/start`, s1.token)).json();
    const q = v.questions.find((x: { type: string }) => x.type === 'numeric');
    await req('PUT', `/me/exams/${examId}/attempts/${v.attempt.id}/answers`, s1.token, { answers: [{ questionId: q.id, response: { value: 9.8 } }] });

    // Simulate the clock running out (deadline 2 minutes ago, beyond the 30s grace).
    await prisma.examAttempt.update({ where: { id: v.attempt.id }, data: { deadlineAt: new Date(Date.now() - 120_000) } });
    const late = await req('PUT', `/me/exams/${examId}/attempts/${v.attempt.id}/answers`, s1.token, { answers: [{ questionId: q.id, response: { value: 1 } }] });
    expect(late.json().code).toBe('ATTEMPT_CLOSED');
    const a = await prisma.examAttempt.findUniqueOrThrow({ where: { id: v.attempt.id } });
    expect(a.status).not.toBe('in_progress');
    expect(a.autoSubmitted).toBe(true);
    expect(Number(a.score)).toBe(2); // the answer saved before time ran out counts, the late one doesn't

    // Results hidden until the window ends (after_close).
    expect((await req('GET', `/me/exams/${examId}/result`, s1.token)).json().code).toBe('RESULTS_NOT_RELEASED');
    expect((await req('GET', `/me/exams`, s1.token)).json().items.find((e: { id: string }) => e.id === examId).bestScore).toBeNull();
  });

  it('the background job finalizes attempts nobody came back to', async () => {
    const examId = await buildExam();
    await req('POST', `/admin/exams/${examId}/publish`, T.token);
    const v = (await req('POST', `/me/exams/${examId}/start`, s2.token)).json();
    await prisma.examAttempt.update({ where: { id: v.attempt.id }, data: { deadlineAt: new Date(Date.now() - 120_000) } });
    const r = await finalizeExpiredAttempts();
    expect(r.finalized).toBeGreaterThanOrEqual(1);
    expect((await prisma.examAttempt.findUniqueOrThrow({ where: { id: v.attempt.id } })).autoSubmitted).toBe(true);
  });

  it('validation: window, batches, publish rules, scheduled exams', async () => {
    const now = Date.now();
    const base = { title: 'x', durationMinutes: 10, batchIds: [batchId] };
    expect((await req('POST', '/admin/exams', T.token, { ...base, startsAt: new Date(now + HOUR).toISOString(), endsAt: new Date(now).toISOString() })).statusCode).toBe(400);
    const foreignBatch = (await createBatch((await createTenant()).tenant.id)).id;
    expect((await req('POST', '/admin/exams', T.token, { ...base, batchIds: [foreignBatch], startsAt: new Date(now).toISOString(), endsAt: new Date(now + HOUR).toISOString() })).json().code).toBe('INVALID_BATCH');

    const empty = (await req('POST', '/admin/exams', T.token, { ...base, startsAt: new Date(now + HOUR).toISOString(), endsAt: new Date(now + 2 * HOUR).toISOString() })).json().exam.id;
    expect((await req('POST', `/admin/exams/${empty}/publish`, T.token)).json().code).toBe('NO_QUESTIONS');
    await req('POST', `/admin/exams/${empty}/questions`, T.token, { type: 'true_false', text: 'Sky is blue', marks: 1, correct: true });
    expect((await req('POST', `/admin/exams/${empty}/publish`, T.token)).statusCode).toBe(200);
    expect((await req('POST', `/me/exams/${empty}/start`, s1.token)).json().code).toBe('EXAM_NOT_STARTED');
    // Unpublish is fine while nobody started.
    expect((await req('POST', `/admin/exams/${empty}/unpublish`, T.token)).json().exam.status).toBe('draft');
  });

  it('duplicate and import copy questions with their answer keys', async () => {
    const src = await buildExam();
    const dup = (await req('POST', `/admin/exams/${src}/duplicate`, T.token)).json().exam;
    expect(dup.status).toBe('draft');
    expect(dup.questionCount).toBe(5);
    const now = Date.now();
    const target = (await req('POST', '/admin/exams', T.token, { title: 't', durationMinutes: 10, batchIds: [batchId], startsAt: new Date(now).toISOString(), endsAt: new Date(now + HOUR).toISOString() })).json().exam.id;
    const imp = await req('POST', `/admin/exams/${target}/questions/import`, T.token, { fromExamId: src });
    expect(imp.json().imported).toBe(5);
    expect(imp.json().questions[0].options.some((o: { correct: boolean }) => o.correct)).toBe(true);
  });
});

describe('payments: webhook racing a cash payment', () => {
  let app: FastifyInstance;
  beforeAll(async () => {
    app = await makeApp();
  });
  afterAll(() => app.close());

  it('money received online is never dropped: the excess is flagged for refund', async () => {
    const { createHmac, randomUUID } = await import('node:crypto');
    const T = await createTenant('pro');
    await enableTestPayments(T.tenant.id);
    const u = await createUser('Payer');
    const m = await addMember(T.tenant.id, u.id);
    const b = await createBatch(T.tenant.id);
    const inv = await prisma.feeInvoice.create({
      data: { tenantId: T.tenant.id, membershipId: m.id, batchId: b.id, amount: 100000, dueDate: new Date('2026-12-05'), period: randomUUID().slice(0, 8) },
    });
    const order = await prisma.paymentOrder.create({
      data: { tenantId: T.tenant.id, invoiceId: inv.id, createdByUserId: u.id, amount: 100000, gatewayOrderId: `order_${randomUUID().slice(0, 12)}` },
    });
    // Cash for 60,000 lands first; then the online 100,000 arrives.
    await app.inject({ method: 'POST', url: '/api/v1/admin/payments', headers: auth(T.token, T.host, { 'idempotency-key': `c-${randomUUID()}` }), payload: { invoiceId: inv.id, amount: 60000, method: 'cash' } });
    const body = JSON.stringify({ event: 'payment.captured', payload: { payment: { entity: { id: `pay_${randomUUID().slice(0, 10)}`, order_id: order.gatewayOrderId, amount: 100000, status: 'captured' } } } });
    const r = await app.inject({
      method: 'POST', url: `/api/v1/webhooks/razorpay/${T.tenant.id}`,
      headers: { 'content-type': 'application/json', host: 'classora.cygnatrix.com', 'x-razorpay-signature': createHmac('sha256', 'test-webhook-secret').update(body).digest('hex') },
      payload: body,
    });
    expect(r.statusCode).toBe(200);
    const after = await prisma.feeInvoice.findUniqueOrThrow({ where: { id: inv.id }, include: { payments: true } });
    expect(after.status).toBe('paid');
    expect(after.payments.find((p) => p.method === 'razorpay')?.amount).toBe(40000);
    const flag = await prisma.auditLog.findFirst({ where: { action: 'payment.overpaid', entityId: order.id } });
    expect(flag?.after).toMatchObject({ excess: 60000 });
  });
});
