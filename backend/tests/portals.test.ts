import { enableTestPayments } from './helpers';
import { randomBytes } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { APP_HOST, createTenant, createUser, makeApp, prisma, tokenFor } from './helpers';

/**
 * The calls the teacher portal (/:slug/admin) and student/parent portal (/:slug/app)
 * make, end to end, against real data.
 */
describe('teacher + student + parent portals', () => {
  let app: FastifyInstance;
  let T: Awaited<ReturnType<typeof createTenant>>;
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
  const month = today.slice(0, 7);

  beforeAll(async () => {
    app = await makeApp();
    T = await createTenant('pro');
    await enableTestPayments(T.tenant.id);
  });
  afterAll(() => app.close());

  const as = (token: string) => ({
    get: (url: string) => app.inject({ method: 'GET', url: `${T.path}${url}`, headers: { host: APP_HOST, authorization: `Bearer ${token}` } }),
    send: (method: 'POST' | 'PUT' | 'PATCH' | 'DELETE', url: string, payload?: object, key?: string) =>
      app.inject({
        method,
        url: `${T.path}${url}`,
        headers: { host: APP_HOST, authorization: `Bearer ${token}`, ...(key ? { 'idempotency-key': key } : {}) },
        payload,
      }),
  });

  it('a teacher runs the institute and the student and parent see it', async () => {
    const teacher = as(T.token);

    // Batch with a schedule
    const batch = (
      await teacher.send('POST', '/admin/batches', {
        name: 'Class 10 Physics',
        subject: 'Physics',
        schedule: [{ day: 'mon', start: '17:00', end: '18:30' }],
        feeAmount: 150000,
        feeCycle: 'monthly',
        capacity: 20,
        isPublic: true,
      })
    ).json().batch;
    expect(batch.id).toBeTruthy();

    // Add a student (with a parent) straight into the batch
    const sPhone = `+9170${String(Date.now()).slice(-8)}`;
    const pPhone = `+9171${String(Date.now()).slice(-8)}`;
    const sEmail = `arjun-${Date.now()}@mail.test`;
    const pEmail = `mitali-${Date.now()}@mail.test`;
    const added = await teacher.send('POST', '/admin/students', { name: 'Arjun Das', email: sEmail, phone: sPhone, rollNo: '7', batchIds: [batch.id] });
    expect(added.statusCode).toBe(201);
    const mid = added.json().membership.id;

    // Parent linked from the student profile
    const linked = await teacher.send('POST', `/admin/students/${mid}/guardians`, { email: pEmail, phone: pPhone, name: 'Mitali Das' });
    expect(linked.statusCode).toBe(201);
    const profile = (await teacher.get(`/admin/students/${mid}`)).json();
    expect(profile.guardians[0]).toMatchObject({ email: pEmail, phone: pPhone, status: 'active' });
    expect(profile.membership.contactPhone).toBe(sPhone);

    // Attendance, invoices, payment, test, marks, material, notice
    expect((await teacher.send('PUT', '/admin/attendance', { batchId: batch.id, date: today, records: [{ membershipId: mid, status: 'present' }] })).statusCode).toBe(200);
    expect((await teacher.send('POST', '/admin/fees/generate', { month })).json().created).toBe(1);
    const inv = (await teacher.get('/admin/fees?status=open&search=Arjun')).json().items[0];
    expect(inv).toMatchObject({ amount: 150000, status: 'due' });
    const paid = await teacher.send('POST', '/admin/payments', { invoiceId: inv.id, amount: 50000, method: 'cash' }, `k-${randomBytes(6).toString('hex')}`);
    expect(paid.json().invoice.status).toBe('partial');
    const test = (await teacher.send('POST', '/admin/tests', { batchId: batch.id, title: 'Motion · Unit 1', maxMarks: 50, date: today })).json().test;
    expect((await teacher.send('PUT', `/admin/tests/${test.id}/marks`, { marks: [{ membershipId: mid, marks: 42, remark: 'Good work' }] })).statusCode).toBe(200);
    expect((await teacher.send('POST', '/admin/materials', { title: 'Motion notes', type: 'link', fileUrl: 'https://example.com/notes', batchId: batch.id })).statusCode).toBe(201);
    expect((await teacher.send('POST', '/admin/notices', { title: 'Holiday', body: 'No class Friday' })).statusCode).toBe(201);

    // Teacher dashboard numbers
    const dash = (await teacher.get('/admin/dashboard')).json();
    expect(dash.counts.activeStudents).toBe(1);
    expect(dash.todayAttendance).toMatchObject({ marked: 1, percentage: 100 });
    expect(dash.thisMonthFees).toMatchObject({ billedPaise: 150000, collectedPaise: 50000, pending: 1 });
    expect(dash.incomeByMonth).toHaveLength(6);
    expect(dash.incomeByMonth[5]).toMatchObject({ month, paise: 50000 });

    // ── Student portal ──
    const studentUser = await prisma.user.findUniqueOrThrow({ where: { email: sEmail } });
    expect(studentUser.phone).toBeNull(); // a typed number is never a sign-in number
    const student = as(tokenFor(studentUser.id));
    const sd = (await student.get('/me/dashboard')).json();
    expect(sd.batches[0]).toMatchObject({ name: 'Class 10 Physics' });
    expect(sd.attendance).toMatchObject({ present: 1, percentage: 100 });
    expect(sd.fees.outstandingPaise).toBe(100000);
    expect(Number(sd.recentMarks[0].marks)).toBe(42);
    expect((await student.get(`/me/attendance?month=${month}`)).json().records).toHaveLength(1);
    expect((await student.get('/me/fees')).json().invoices[0].payments).toHaveLength(1);
    expect((await student.get('/me/tests')).json().items[0]).toMatchObject({ title: 'Motion · Unit 1', remark: 'Good work' });
    expect((await student.get('/me/materials')).json().items[0].title).toBe('Motion notes');
    expect((await student.get('/me/notices')).json().items[0].title).toBe('Holiday');
    expect((await student.get('/me/teachers')).json().items.map((t: { tenant: { slug: string } }) => t.tenant.slug)).toContain(T.slug);

    // Pay online: order created (mock gateway in tests)
    const order = await student.send('POST', `/me/fees/${inv.id}/pay`, undefined, `p-${randomBytes(6).toString('hex')}`);
    expect(order.json()).toMatchObject({ amount: 100000, invoiceId: inv.id });

    // ── Parent portal: sees the linked child ──
    const parentUser = await prisma.user.findUniqueOrThrow({ where: { email: pEmail } });
    const parent = as(tokenFor(parentUser.id));
    const kids = (await parent.get('/me/children')).json().items;
    expect(kids[0]).toMatchObject({ id: studentUser.id, membership: { status: 'active' } });
    const pd = (await parent.get(`/me/dashboard?studentId=${studentUser.id}`)).json();
    expect(pd.student.displayName).toBe('Arjun Das');
    // …but not someone else's child
    const stranger = await createUser('Stranger');
    expect((await parent.get(`/me/dashboard?studentId=${stranger.id}`)).statusCode).toBe(403);

    // Student cannot use teacher endpoints
    expect((await student.get('/admin/dashboard')).statusCode).toBe(403);
  });
});
