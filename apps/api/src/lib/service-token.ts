import { SignJWT } from 'jose';
import { env } from '../config/env.js';

const key = new TextEncoder().encode(env.SERVICE_TOKEN_SECRET);

/** Short-lived token proving a request to the finance engine comes from this API, scoped to the caller. */
export function signServiceToken(subject: string) {
  return new SignJWT({ scope: 'finance:compute' })
    .setProtectedHeader({ alg: 'HS256' })
    .setIssuer('fincore-api')
    .setAudience('fincore-analytics')
    .setSubject(subject)
    .setIssuedAt()
    .setExpirationTime('60s')
    .sign(key);
}
