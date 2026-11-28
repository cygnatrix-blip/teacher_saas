import type { FastifyInstance } from 'fastify';
import { authenticate } from '../../plugins/auth';
import { authController as c } from './auth.controller';

export async function authRoutes(app: FastifyInstance) {
  app.post('/otp/request', c.requestOtp);
  app.post('/otp/verify', c.verifyOtp);
  // Email codes: teacher / institute sign-up and sign-in (no phone needed).
  app.post('/email-otp/request', c.requestEmailOtp);
  app.post('/email-otp/verify', c.verifyEmailOtp);
  app.post('/password/login', c.passwordLogin);
  app.post('/refresh', c.refresh);
  app.post('/logout', c.logout);
  app.get('/me', { preHandler: [authenticate] }, c.me);
  app.post('/password', { preHandler: [authenticate] }, c.setPassword);
}
