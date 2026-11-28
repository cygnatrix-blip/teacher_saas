import type { FastifyInstance } from 'fastify';
import { authenticate, requireRole } from '../../plugins/auth';
import { idempotent } from '../../lib/idempotency';
import { meController as c } from './me.controller';
import { examStudentRoutes } from '../exams/exam.student.routes';

export async function meRoutes(app: FastifyInstance) {
  const member = { preHandler: [requireRole('student', 'parent')] };
  const parentOnly = { preHandler: [requireRole('parent')] };
  const loggedIn = { preHandler: [authenticate] };

  app.get('/dashboard', member, c.dashboard);
  app.get('/attendance', member, c.attendance);
  app.get('/fees', member, c.fees);
  app.get('/tests', member, c.tests);
  app.get('/materials', member, c.materials);
  app.get('/notices', member, c.notices);
  app.post('/fees/:invoiceId/pay', member, idempotent(c.pay));
  app.post('/fees/:invoiceId/upi-claim', member, c.upiClaim);

  app.patch('/profile', loggedIn, c.profile);
  app.get('/children', parentOnly, c.children);
  app.get('/teachers', loggedIn, c.teachers);

  await app.register(examStudentRoutes);
}
