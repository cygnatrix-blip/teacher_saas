export class AppError extends Error {
  constructor(
    public readonly statusCode: number,
    public readonly code: string,
    message: string,
    public readonly details?: unknown,
  ) {
    super(message);
  }
}

export const Errors = {
  badRequest: (message = 'Bad request', details?: unknown) =>
    new AppError(400, 'BAD_REQUEST', message, details),
  validation: (details: unknown) =>
    new AppError(400, 'VALIDATION_ERROR', 'Request validation failed', details),
  unauthorized: (message = 'Authentication required', code = 'UNAUTHORIZED') =>
    new AppError(401, code, message),
  forbidden: (message = 'You do not have access to this resource', code = 'FORBIDDEN') =>
    new AppError(403, code, message),
  notFound: (what = 'Resource') => new AppError(404, 'NOT_FOUND', `${what} not found`),
  conflict: (message: string, details?: unknown) => new AppError(409, 'CONFLICT', message, details),
  tooMany: (message = 'Too many requests', details?: unknown) =>
    new AppError(429, 'RATE_LIMITED', message, details),
  tenantRequired: () =>
    new AppError(
      400,
      'TENANT_REQUIRED',
      'Call this endpoint as /api/v1/t/<slug>/... or on the institute’s custom domain',
    ),
};
