/**
 * Dev seed: 1 platform admin, 2 teachers (rahulsir, shreyamaam), 10 students
 * (student #1 "Aarav" belongs to BOTH teachers), 1 parent, batches, attendance,
 * invoices, payments, tests, materials, notices.
 *
 * Wipes all data first — never run against production.
 */
import { PrismaClient, type AttendanceStatus } from '@prisma/client';
import bcrypt from 'bcryptjs';
import { randomBytes } from 'node:crypto';

const prisma = new PrismaClient();
const rupees = (r: number) => r * 100; // → paise
const day = (offset: number) => {
  const d = new Date();
  d.setUTCHours(0, 0, 0, 0);
  d.setUTCDate(d.getUTCDate() + offset);
  return d;
};
const period = (d = new Date()) => d.toISOString().slice(0, 7);

async function wipe() {
  if (process.env.NODE_ENV === 'production') throw new Error('Refusing to seed in production');
  await prisma.$transaction([
    prisma.auditLog.deleteMany(),
    prisma.idempotencyKey.deleteMany(),
    prisma.platformPlan.deleteMany(),
    prisma.notificationLog.deleteMany(),
    prisma.examAnswer.deleteMany(),
    prisma.batchStaff.deleteMany(),
    prisma.upiPaymentClaim.deleteMany(),
    prisma.tenantPaymentSettings.deleteMany(),
    prisma.fileAccessLog.deleteMany(),
    prisma.examAttempt.deleteMany(),
    prisma.examQuestion.deleteMany(),
    prisma.examBatch.deleteMany(),
    prisma.exam.deleteMany(),
    prisma.questionBankItem.deleteMany(),
    prisma.paymentOrder.deleteMany(),
    prisma.payment.deleteMany(),
    prisma.feeInvoice.deleteMany(),
    prisma.feePlan.deleteMany(),
    prisma.testMark.deleteMany(),
    prisma.test.deleteMany(),
    prisma.attendance.deleteMany(),
    prisma.batchStudent.deleteMany(),
    prisma.material.deleteMany(),
    prisma.storedFile.deleteMany(),
    prisma.driveAccount.deleteMany(),
    prisma.tenantStorageSettings.deleteMany(),
    prisma.notice.deleteMany(),
    prisma.batch.deleteMany(),
    prisma.membership.deleteMany(),
    prisma.tenantDomain.deleteMany(),
    prisma.tenantSlugHistory.deleteMany(),
    prisma.tenantEmailSettings.deleteMany(),
    prisma.emailOutbox.deleteMany(),
    // platform_settings (e.g. Google Drive keys) are configuration, not demo data: kept.
    prisma.tenant.deleteMany(),
    prisma.guardianship.deleteMany(),
    prisma.refreshToken.deleteMany(),
    prisma.otpRequest.deleteMany(),
    prisma.user.deleteMany(),
  ]);
}

async function main() {
  await wipe();
  const pw = await bcrypt.hash('Classora@123', 10);

  // ── Plans (prices in paise / month) ──
  await prisma.platformPlan.createMany({
    data: [
      { code: 'free', name: 'Free', pricePaise: 0, maxStudents: 30, maxBatches: 3, customDomain: false, whatsappReminders: false, onlinePayments: false },
      { code: 'pro', name: 'Pro', pricePaise: 99900, maxStudents: 300, maxBatches: 20, customDomain: true, whatsappReminders: true, onlinePayments: true },
      { code: 'premium', name: 'Premium', pricePaise: 249900, maxStudents: null, maxBatches: null, customDomain: true, whatsappReminders: true, onlinePayments: true },
    ],
  });

  // ── Users ──
  await prisma.user.create({
    data: {
      phone: '+919000000001',
      email: 'admin@classora.in',
      name: 'Platform Admin',
      passwordHash: pw,
      isPlatformAdmin: true,
    },
  });
  const rahul = await prisma.user.create({
    data: { phone: '+919831024816', email: 'rahul@example.com', name: 'Rahul Sharma', passwordHash: pw },
  });
  const shreya = await prisma.user.create({
    data: { phone: '+919830261740', email: 'shreya@example.com', name: 'Shreya Banerjee', passwordHash: pw },
  });

  const studentNames = [
    'Aarav Mehta', 'Diya Banerjee', 'Kabir Singh', 'Mira Das', 'Rohan Gupta',
    'Ishita Roy', 'Arjun Paul', 'Sneha Ghosh', 'Vivaan Jain', 'Ananya Sen',
  ];
  const students = await Promise.all(
    studentNames.map((name, i) =>
      prisma.user.create({
        data: {
          phone: `+9190000001${String(i + 1).padStart(2, '0')}`,
          email: `student${i + 1}@demo.classora.in`,
          emailVerifiedAt: new Date(),
          name,
          passwordHash: pw,
        },
      }),
    ),
  );
  const parent = await prisma.user.create({
    data: { phone: '+919000000201', email: 'parent@demo.classora.in', emailVerifiedAt: new Date(), name: 'Neha Mehta', passwordHash: pw },
  });
  await prisma.guardianship.create({ data: { parentUserId: parent.id, studentUserId: students[0].id } });

  // ── Tenants ──
  const rahulT = await prisma.tenant.create({
    data: {
      ownerUserId: rahul.id,
      kind: 'coaching_center',
      name: 'Rahul Sir’s Learning Studio',
      slug: 'rahulsir', // classora.cygnatrix.com/rahulsir
      approvedAt: new Date(),
      brandColor: '#533afd',
      plan: 'pro',
      tagline: 'Concept-first Maths & Science for Classes 8–10',
      bio: '12+ years helping students in Salt Lake build strong fundamentals. 850+ students taught.',
      subject: 'Mathematics & Science',
      contactPhone: '+919831024816',
      contactEmail: 'rahul@example.com',
      address: 'Salt Lake, Kolkata',
      siteJson: {
        experience: '12+ years',
        studentsTaught: '850+',
        testimonials: [{ name: 'Parent of Class 10 student', text: 'Marks went from 62 to 91 in one term.' }],
      },
      domains: {
        create: [
          // Live custom domain (status active → resolves by Host)
          {
            domain: 'rahulclasses.in', status: 'active', isPrimary: true, sslStatus: 'issued',
            verifiedAt: new Date(), activatedAt: new Date(),
            verificationToken: randomBytes(16).toString('hex'), verificationName: '_classora-challenge.rahulclasses.in',
          },
        ],
      },
    },
  });
  const shreyaT = await prisma.tenant.create({
    data: {
      ownerUserId: shreya.id,
      name: 'English with Shreya',
      slug: 'shreyamaam',
      approvedAt: new Date(),
      brandColor: '#087f68',
      plan: 'free',
      tagline: 'Grammar, writing and literature — made simple',
      bio: '9+ years teaching English Language & Literature. 520+ students.',
      subject: 'English Language & Literature',
      contactPhone: '+919830261740',
      address: 'Ballygunge, Kolkata',
      siteJson: { experience: '9+ years', studentsTaught: '520+' },
      domains: {
        create: [
          // Requested, DNS not done yet → does not resolve; shows in the platform domain queue
          {
            domain: 'shreyasenglish.in', status: 'requested',
            verificationToken: randomBytes(16).toString('hex'), verificationName: '_classora-challenge.shreyasenglish.in',
          },
        ],
      },
    },
  });

  // ── Per-tenant data ──
  async function setupTenant(opts: {
    tenantId: string;
    ownerId: string;
    studentUsers: typeof students;
    batches: { name: string; subject: string; board: string; fee: number; capacity: number; color: string; schedule: object }[];
  }) {
    const { tenantId, ownerId } = opts;
    await prisma.membership.create({
      data: { tenantId, userId: ownerId, role: 'teacher', status: 'active', joinedAt: new Date() },
    });

    const batches = [];
    for (const b of opts.batches) {
      batches.push(
        await prisma.batch.create({
          data: {
            tenantId, name: b.name, subject: b.subject, board: b.board, feeAmount: rupees(b.fee),
            capacity: b.capacity, color: b.color, scheduleJson: b.schedule,
          },
        }),
      );
    }

    const memberships = [];
    for (const [i, u] of opts.studentUsers.entries()) {
      const m = await prisma.membership.create({
        data: {
          tenantId, userId: u.id, role: 'student', status: 'active',
          rollNo: String(101 + i), displayName: u.name, joinedAt: day(-60),
        },
      });
      memberships.push(m);
      const batch = batches[i % batches.length];
      await prisma.batchStudent.create({ data: { tenantId, batchId: batch.id, membershipId: m.id, joinedAt: day(-60) } });
      await prisma.feePlan.create({ data: { tenantId, membershipId: m.id, batchId: batch.id, amount: batch.feeAmount } });

      // attendance for the last 10 days
      const statuses: AttendanceStatus[] = ['present', 'present', 'present', 'late', 'absent'];
      await prisma.attendance.createMany({
        data: Array.from({ length: 10 }, (_, d) => ({
          tenantId, batchId: batch.id, membershipId: m.id, date: day(-(d + 1)),
          status: statuses[(i + d) % statuses.length],
        })),
      });

      // this month's invoice; every other student has paid
      const paid = i % 2 === 0;
      const inv = await prisma.feeInvoice.create({
        data: {
          tenantId, membershipId: m.id, batchId: batch.id, amount: batch.feeAmount,
          amountPaid: paid ? batch.feeAmount : 0, dueDate: day(5), status: paid ? 'paid' : 'due', period: period(),
        },
      });
      if (paid) {
        await prisma.payment.create({
          data: {
            tenantId, invoiceId: inv.id, amount: batch.feeAmount, method: i % 4 === 0 ? 'upi' : 'cash',
            paidAt: day(-2), receiptNo: `RCPT-${period().replace('-', '')}-${String(i + 1).padStart(4, '0')}`,
          },
        });
      }
    }

    for (const batch of batches) {
      const test = await prisma.test.create({
        data: { tenantId, batchId: batch.id, title: `${batch.name} — Unit Test 1`, maxMarks: 50, date: day(-7) },
      });
      const enrolled = await prisma.batchStudent.findMany({ where: { batchId: batch.id } });
      for (const [k, e] of enrolled.entries()) {
        await prisma.testMark.create({
          data: { tenantId, testId: test.id, membershipId: e.membershipId, marks: 32 + ((k * 7) % 18), remark: k === 0 ? 'Excellent' : null },
        });
      }
      await prisma.material.create({
        data: { tenantId, batchId: batch.id, title: `${batch.name} — Practice Set 01`, type: 'pdf', fileUrl: 'https://example.com/files/practice-01.pdf', sizeBytes: 2_400_000 },
      });
    }

    // A live online exam (open for a week) for the first batch, ready to take.
    const exam = await prisma.exam.create({
      data: {
        tenantId, title: `${batches[0].name} — Online Quiz 1`, instructions: 'Answer all questions. Wrong MCQ answers cost 1 mark.',
        durationMinutes: 20, startsAt: day(-1), endsAt: day(7), status: 'published', publishedAt: day(-1),
        resultVisibility: 'immediate', passPercent: 40, createdByUserId: ownerId, totalMarks: 14, questionCount: 4,
        batches: { create: { tenantId, batchId: batches[0].id } },
      },
    });
    await prisma.examQuestion.createMany({
      data: [
        {
          tenantId, examId: exam.id, position: 1, type: 'single_choice', text: 'What is 7 × 8?', marks: 4, negativeMarks: 1,
          options: [{ id: 'a', text: '54' }, { id: 'b', text: '56' }, { id: 'c', text: '64' }, { id: 'd', text: '48' }],
          answerKey: { correct: ['b'] }, explanation: '7 × 8 = 56',
        },
        {
          tenantId, examId: exam.id, position: 2, type: 'multiple_choice', text: 'Which of these are prime numbers?', marks: 4, negativeMarks: 1,
          options: [{ id: 'a', text: '2' }, { id: 'b', text: '9' }, { id: 'c', text: '13' }, { id: 'd', text: '21' }],
          answerKey: { correct: ['a', 'c'] },
        },
        { tenantId, examId: exam.id, position: 3, type: 'numeric', text: 'Solve for x: 3x + 5 = 20', marks: 4, answerKey: { value: 5, tolerance: 0 } },
        { tenantId, examId: exam.id, position: 4, type: 'true_false', text: 'The sum of angles in a triangle is 180°.', marks: 2,
          options: [{ id: 'true', text: 'True' }, { id: 'false', text: 'False' }], answerKey: { correct: ['true'] } },
      ],
    });

    await prisma.notice.createMany({
      data: [
        { tenantId, title: 'Sunday doubt-clearing session', body: 'Bring your pre-board question papers. Starts 10:30 AM.', createdBy: ownerId },
        { tenantId, batchId: batches[0].id, title: 'Test schedule published', body: 'Chapter-wise test calendar is now under Tests.', createdBy: ownerId },
      ],
    });
    return { batches, memberships };
  }

  const r = await setupTenant({
    tenantId: rahulT.id,
    ownerId: rahul.id,
    studentUsers: students.slice(0, 6), // Aarav … Ishita
    batches: [
      { name: 'Class 10 Mathematics', subject: 'Mathematics', board: 'CBSE & ICSE', fee: 1800, capacity: 20, color: '#533afd', schedule: [{ day: 'mon', start: '18:00', end: '19:30' }, { day: 'wed', start: '18:00', end: '19:30' }, { day: 'fri', start: '18:00', end: '19:30' }] },
      { name: 'Class 9 Science', subject: 'Science', board: 'CBSE', fee: 1500, capacity: 20, color: '#0f8b6d', schedule: [{ day: 'tue', start: '17:00', end: '18:30' }, { day: 'thu', start: '17:00', end: '18:30' }, { day: 'sat', start: '17:00', end: '18:30' }] },
      { name: 'JEE Foundation', subject: 'Maths & Physics', board: 'Class 9–10', fee: 2400, capacity: 12, color: '#df6c2d', schedule: [{ day: 'sat', start: '10:00', end: '12:00' }, { day: 'sun', start: '10:00', end: '12:00' }] },
    ],
  });
  await setupTenant({
    tenantId: shreyaT.id,
    ownerId: shreya.id,
    studentUsers: [students[0], ...students.slice(6)], // Aarav is in both tenants
    batches: [
      { name: 'Class 10 English', subject: 'English', board: 'ICSE', fee: 1200, capacity: 25, color: '#087f68', schedule: [{ day: 'tue', start: '19:00', end: '20:00' }, { day: 'thu', start: '19:00', end: '20:00' }] },
      { name: 'Spoken English', subject: 'English', board: 'All', fee: 1000, capacity: 15, color: '#0b5f8a', schedule: [{ day: 'sat', start: '16:00', end: '17:30' }] },
    ],
  });

  // A teacher application waiting for platform approval.
  const applicant = await prisma.user.create({ data: { phone: '+919000000301', name: 'Ankit Verma' } });
  const pendingT = await prisma.tenant.create({
    data: {
      ownerUserId: applicant.id, name: 'Ankit Physics Point', slug: 'ankit-physics', status: 'pending',
      subject: 'Physics', address: 'Howrah', contactPhone: applicant.phone,
      applicationJson: { instituteName: 'Ankit Physics Point', slug: 'ankit-physics', subject: 'Physics', city: 'Howrah', experienceYears: 6 },
    },
  });
  await prisma.membership.create({ data: { tenantId: pendingT.id, userId: applicant.id, role: 'teacher', status: 'active', joinedAt: new Date() } });

  // Parent linked to Aarav in Rahul's institute; one pending join request to show the queue.
  await prisma.membership.create({
    data: { tenantId: rahulT.id, userId: parent.id, role: 'parent', status: 'active', joinedAt: day(-60) },
  });
  await prisma.membership.create({
    data: { tenantId: rahulT.id, userId: students[9].id, role: 'student', status: 'pending', displayName: students[9].name },
  });

  // Demo UPI (a fake UPI ID: change it in Settings → Payments before real use).
  await prisma.tenantPaymentSettings.create({
    data: { tenantId: rahulT.id, provider: 'none', upiEnabled: true, upiId: 'rahulsir.demo@okaxis', upiName: 'Rahul Sir’s Classes', upiNote: 'Write your roll number in the payment note.' },
  });

  // Rahul's is a coaching centre: a second teacher (only Class 9 Science) and a question setter.
  const priya = await prisma.user.create({ data: { phone: '+919000000401', email: 'priya@demo.classora.in', emailVerifiedAt: new Date(), name: 'Priya Sen', passwordHash: pw } });
  const setter = await prisma.user.create({ data: { phone: '+919000000402', email: 'amit@demo.classora.in', emailVerifiedAt: new Date(), name: 'Amit Das', passwordHash: pw } });
  const priyaM = await prisma.membership.create({
    data: {
      tenantId: rahulT.id, userId: priya.id, role: 'teacher', status: 'active', joinedAt: day(-30), displayName: priya.name, title: 'Science teacher',
      permissions: ['students.view', 'attendance.mark', 'tests.manage', 'materials.manage', 'notices.manage', 'questions.manage', 'exams.manage'],
    },
  });
  await prisma.batchStaff.create({ data: { tenantId: rahulT.id, batchId: r.batches[1].id, membershipId: priyaM.id } });
  await prisma.membership.create({
    data: {
      tenantId: rahulT.id, userId: setter.id, role: 'staff', status: 'active', joinedAt: day(-20), displayName: setter.name,
      title: 'Question setter', permissions: ['questions.manage'],
    },
  });
  // Question bank written by the setter; teachers pick from it into exams.
  const bankQ = (subject: string, chapter: string, difficulty: 'easy' | 'medium' | 'hard', text: string, opts: string[], correct: number) => ({
    tenantId: rahulT.id, subject, chapter, difficulty, type: 'single_choice' as const, text, marks: 4, negativeMarks: 1, createdByUserId: setter.id,
    options: opts.map((t, i) => ({ id: `o${i + 1}`, text: t })), answerKey: { correct: [`o${correct + 1}`] },
  });
  await prisma.questionBankItem.createMany({
    data: [
      bankQ('Mathematics', 'Quadratic equations', 'easy', 'The roots of x² − 5x + 6 = 0 are', ['1, 6', '2, 3', '−2, −3', '3, 4'], 1),
      bankQ('Mathematics', 'Quadratic equations', 'medium', 'If one root of x² + kx + 8 = 0 is 2, k =', ['−6', '6', '4', '−4'], 0),
      bankQ('Mathematics', 'Triangles', 'easy', 'Each angle of an equilateral triangle is', ['45°', '60°', '90°', '30°'], 1),
      bankQ('Science', 'Light', 'medium', 'The SI unit of power of a lens is', ['Watt', 'Dioptre', 'Metre', 'Joule'], 1),
      bankQ('Science', 'Electricity', 'easy', 'The unit of electric resistance is', ['Ohm', 'Volt', 'Ampere', 'Coulomb'], 0),
      bankQ('Science', 'Electricity', 'hard', 'Three 6 Ω resistors in parallel give', ['18 Ω', '2 Ω', '3 Ω', '6 Ω'], 1),
    ],
  });

  console.log(`Seeded. Every demo password is Classora@123.
  Platform admin : +919000000001 / admin@classora.in  (password Classora@123)
  Owners         : rahul@example.com (/rahulsir), shreya@example.com (/shreyamaam)  → /platform/login
  Applicant      : +919000000301 (ankit-physics, pending approval)
  Students       : student1@demo.classora.in … student10@demo.classora.in  (sign in at /rahulsir or /shreyamaam; student1 is in both)
  Parent         : parent@demo.classora.in (guardian of Aarav, at /rahulsir)
  /rahulsir is a coaching centre:
    Teacher      : priya@demo.classora.in (Class 9 Science only)  → /platform/login
    Question setter : amit@demo.classora.in (question bank only)  → /platform/login`);
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
