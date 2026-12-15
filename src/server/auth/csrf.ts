import { randomBytes, timingSafeEqual } from 'node:crypto';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import fp from 'fastify-plugin';

export const CSRF_COOKIE = 'quotarr_csrf';
export const CSRF_HEADER = 'x-csrf-token';

export function ensureCsrfToken(
  request: FastifyRequest,
  reply: FastifyReply,
  secure: boolean,
): string {
  let token = request.cookies[CSRF_COOKIE];
  if (!token) {
    token = randomBytes(32).toString('hex');
    reply.setCookie(CSRF_COOKIE, token, { path: '/', httpOnly: true, sameSite: 'lax', secure });
  }
  return token;
}

function safeEqual(a: string, b: string): boolean {
  const ba = Buffer.from(a);
  const bb = Buffer.from(b);
  return ba.length === bb.length && timingSafeEqual(ba, bb);
}

async function csrfProtection(app: FastifyInstance, _opts: { secure: boolean }) {
  app.addHook('preHandler', async (request, reply) => {
    if (!['POST', 'PATCH', 'PUT', 'DELETE'].includes(request.method)) return;
    if (!request.url.startsWith('/api/')) return;
    const cookieToken = request.cookies[CSRF_COOKIE];
    const headerToken = request.headers[CSRF_HEADER];
    if (!cookieToken || typeof headerToken !== 'string' || !safeEqual(cookieToken, headerToken)) {
      return reply.status(403).send({ error: 'CSRF token missing or invalid' });
    }
  });
}

export const csrfPlugin = fp(csrfProtection, { name: 'quotarr-csrf' });
