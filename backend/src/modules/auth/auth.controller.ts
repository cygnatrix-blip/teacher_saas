import type { FastifyReply, FastifyRequest } from 'fastify';
import { parse } from '../../lib/validate';
import { authService } from './auth.service';
import {
  emailOtpRequestSchema,
  emailOtpVerifySchema,
  logoutSchema,
  otpRequestSchema,
  otpVerifySchema,
  passwordLoginSchema,
  refreshSchema,
  setPasswordSchema,
} from './auth.schemas';

const deviceOf = (req: FastifyRequest) => req.headers['user-agent']?.slice(0, 255);

export const authController = {
  async requestOtp(req: FastifyRequest, reply: FastifyReply) {
    const { phone } = parse(otpRequestSchema, req.body);
    return reply.status(200).send(await authService.requestOtp(phone, req.ip));
  },

  async verifyOtp(req: FastifyRequest, reply: FastifyReply) {
    const body = parse(otpVerifySchema, req.body);
    const result = await authService.verifyOtp(body, deviceOf(req));
    return reply.status(result.isNewUser ? 201 : 200).send(result);
  },

  async requestEmailOtp(req: FastifyRequest) {
    const { email } = parse(emailOtpRequestSchema, req.body);
    return authService.requestEmailOtp(email, req.ip, req.tenant);
  },

  async verifyEmailOtp(req: FastifyRequest, reply: FastifyReply) {
    const body = parse(emailOtpVerifySchema, req.body);
    const result = await authService.verifyEmailOtp(body, deviceOf(req));
    return reply.status(result.isNewUser ? 201 : 200).send(result);
  },

  async passwordLogin(req: FastifyRequest) {
    const { identifier, password } = parse(passwordLoginSchema, req.body);
    return authService.passwordLogin(identifier, password, req.ip, deviceOf(req));
  },

  async refresh(req: FastifyRequest) {
    const { refreshToken } = parse(refreshSchema, req.body);
    return authService.refresh(refreshToken, deviceOf(req));
  },

  async logout(req: FastifyRequest, reply: FastifyReply) {
    const { refreshToken, allDevices } = parse(logoutSchema, req.body);
    await authService.logout(refreshToken, allDevices);
    return reply.status(204).send();
  },

  async me(req: FastifyRequest) {
    return authService.me(req.user!.id, req.tenant, req.db);
  },

  async setPassword(req: FastifyRequest) {
    const body = parse(setPasswordSchema, req.body);
    return authService.setPassword(req.user!.id, body, deviceOf(req));
  },
};
