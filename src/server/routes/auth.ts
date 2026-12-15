import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { ensureCsrfToken } from '../auth/csrf.js';
import { requireAuth } from '../auth/guards.js';
import {
  beginOidcLogin,
  completeOidcLogin,
  extractOidcIdentity,
  mapOidcRole,
} from '../auth/oidc.js';
import { createSession, destroySession, saveSession } from '../auth/sessions.js';
import type { RouteDeps } from '../deps.js';
import { AppError } from '../errors.js';
import { authenticate, getUserById, upsertOidcUser } from '../services/users.js';

const loginSchema = z.object({
  username: z.string().min(1),
  password: z.string().min(1),
});

export async function authRoutes(app: FastifyInstance, deps: RouteDeps): Promise<void> {
  const { config, knex } = deps;

  app.post(
    '/api/auth/login',
    { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } },
    async (request, reply) => {
      if (config.authMode !== 'local') {
        throw new AppError(400, 'Local login is disabled (OIDC mode)');
      }
      const body = loginSchema.parse(request.body);
      const user = await authenticate(knex, body.username, body.password);
      if (!user) throw new AppError(401, 'Invalid username or password');
      await createSession(
        knex,
        reply,
        { user: { id: user.id, username: user.username, role: user.role } },
        config.sessionTtlHours,
        config.secureCookies,
      );
      return user;
    },
  );

  app.post('/api/auth/logout', async (request, reply) => {
    await destroySession(knex, request, reply);
    return { ok: true };
  });

  app.get('/api/auth/me', { preHandler: requireAuth }, async (request) => {
    const sessionUser = request.sessionData?.user;
    if (!sessionUser) throw new AppError(401, 'Authentication required');
    const user = await getUserById(knex, sessionUser.id);
    if (!user) throw new AppError(401, 'Account no longer exists');
    return user;
  });

  app.get('/api/auth/oidc/login', async (request, reply) => {
    if (config.authMode !== 'oidc') throw new AppError(404, 'OIDC is not enabled');
    ensureCsrfToken(request, reply, config.secureCookies);
    const { redirectUrl, state, nonce, codeVerifier } = await beginOidcLogin(config);
    const data = { ...(request.sessionData ?? {}), oidc: { state, nonce, codeVerifier } };
    if (request.sessionId) {
      await saveSession(knex, request, data);
    } else {
      await createSession(knex, reply, data, config.sessionTtlHours, config.secureCookies);
    }
    return reply.redirect(redirectUrl, 302);
  });

  app.get('/api/auth/oidc/callback', async (request, reply) => {
    if (config.authMode !== 'oidc') throw new AppError(404, 'OIDC is not enabled');
    const pending = request.sessionData?.oidc;
    if (!pending) {
      throw new AppError(400, 'OIDC login was not initiated from this browser session');
    }
    try {
      const currentUrl = new URL(request.url, config.publicUrl);
      const claims = await completeOidcLogin(config, currentUrl, pending);
      const role = mapOidcRole(claims, config.oidc.rolesClaim, config.oidc.roleMap);
      const identity = extractOidcIdentity(claims, config);
      const user = await upsertOidcUser(knex, {
        subject: String(claims.sub),
        ...identity,
        role,
      });
      await destroySession(knex, request, reply);
      await createSession(
        knex,
        reply,
        { user: { id: user.id, username: user.username, role: user.role } },
        config.sessionTtlHours,
        config.secureCookies,
      );
      return reply.redirect('/', 302);
    } catch (err) {
      request.log.warn({ err }, 'OIDC login failed');
      return reply.redirect('/login?error=oidc', 302);
    }
  });
}
