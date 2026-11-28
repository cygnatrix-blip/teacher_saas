/**
 * Student/parent exam API, mounted under /me:
 *   GET  /me/exams                                list (students and parents, ?studentId= for parents)
 *   GET  /me/exams/:id                            instructions + my attempts
 *   GET  /me/exams/:id/result                     score, rank, review (when visible)
 *   POST /me/exams/:id/start                      start or resume (students only)
 *   GET  /me/exams/:id/attempts/:attemptId        reload the exam screen
 *   PUT  /me/exams/:id/attempts/:attemptId/answers autosave
 *   POST /me/exams/:id/attempts/:attemptId/submit
 *   POST /me/exams/:id/attempts/:attemptId/events  screen left/returned (hidden | visible)
 */
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { parse } from '../../lib/validate';
import { requireRole } from '../../plugins/auth';
import { resolveStudent } from '../me/me.service';
import { examStudent } from './exam.service';
import { attemptParams, eventBody, examIdParam, saveAnswersBody } from './exam.schemas';
import type { ExamResponse } from './exam.grading';

const studentQuery = z.object({ studentId: z.string().uuid().optional() }).passthrough();
/** A student sees themself; a parent sees the linked child picked by ?studentId=. */
const whose = (req: FastifyRequest) => resolveStudent(req.db!, req.membership!, parse(studentQuery, req.query).studentId);

export async function examStudentRoutes(app: FastifyInstance) {
  const member = { preHandler: [requireRole('student', 'parent')] };
  const studentOnly = { preHandler: [requireRole('student')] };

  app.get('/exams', member, async (req) => ({ items: await examStudent.list(req.db!, await whose(req)) }));
  app.get('/exams/:id', member, async (req) => examStudent.detail(req.db!, parse(examIdParam, req.params).id, await whose(req)));
  app.get('/exams/:id/result', member, async (req) => examStudent.result(req.db!, parse(examIdParam, req.params).id, await whose(req)));

  app.post('/exams/:id/start', studentOnly, async (req) =>
    examStudent.start(req.db!, parse(examIdParam, req.params).id, req.membership!, {
      ip: req.ip,
      userAgent: req.headers['user-agent'],
    }),
  );
  app.get('/exams/:id/attempts/:attemptId', studentOnly, async (req) => {
    const p = parse(attemptParams, req.params);
    return examStudent.resume(req.db!, p.id, p.attemptId, req.membership!);
  });
  app.put('/exams/:id/attempts/:attemptId/answers', studentOnly, async (req) => {
    const p = parse(attemptParams, req.params);
    const { answers } = parse(saveAnswersBody, req.body);
    return examStudent.saveAnswers(req.db!, p.id, p.attemptId, req.membership!, answers as { questionId: string; response: ExamResponse | null }[]);
  });
  app.post('/exams/:id/attempts/:attemptId/submit', studentOnly, async (req) => {
    const p = parse(attemptParams, req.params);
    return examStudent.submit(req.db!, p.id, p.attemptId, req.membership!);
  });
  app.post('/exams/:id/attempts/:attemptId/events', studentOnly, async (req) => {
    const p = parse(attemptParams, req.params);
    const ev = parse(eventBody, req.body);
    return examStudent.screenEvent(req.db!, p.id, p.attemptId, req.membership!, {
      type: ev.type === 'visible' ? 'visible' : 'hidden',
      awayMs: ev.awayMs,
    });
  });
}
