import jwt from 'jsonwebtoken';
import { env } from '../config/env';
import { Errors } from './errors';

export interface AccessClaims {
  sub: string; // user id
  pa: boolean; // is platform admin
}

export function signAccessToken(claims: AccessClaims): string {
  return jwt.sign(claims, env.JWT_ACCESS_SECRET, {
    expiresIn: env.ACCESS_TOKEN_TTL as jwt.SignOptions['expiresIn'],
    issuer: 'classora',
    audience: 'classora-api',
  });
}

export function verifyAccessToken(token: string): AccessClaims {
  try {
    const p = jwt.verify(token, env.JWT_ACCESS_SECRET, {
      issuer: 'classora',
      audience: 'classora-api',
    }) as jwt.JwtPayload;
    return { sub: String(p.sub), pa: Boolean(p.pa) };
  } catch (e) {
    if (e instanceof jwt.TokenExpiredError) {
      throw Errors.unauthorized('Access token expired', 'TOKEN_EXPIRED');
    }
    throw Errors.unauthorized('Invalid access token', 'INVALID_TOKEN');
  }
}
