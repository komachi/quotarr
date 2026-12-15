import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import cookie from '@fastify/cookie';
import rateLimit from '@fastify/rate-limit';
import fastifyStatic from '@fastify/static';
import Fastify, { type FastifyError, type FastifyInstance } from 'fastify';
import { z } from 'zod';
import { csrfPlugin } from './auth/csrf.js';
import { sessionsPlugin } from './auth/sessions.js';
import type { RouteDeps } from './deps.js';
import { AppError } from './errors.js';
import { authRoutes } from './routes/auth.js';
import { healthRoutes } from './routes/health.js';
import { metaRoutes } from './routes/meta.js';
import { providerRoutes } from './routes/providers.js';
import { qwencloudRoutes } from './routes/qwencloud.js';
import { userRoutes } from './routes/users.js';

export async function buildApp(deps: RouteDeps): Promise<FastifyInstance> {
  const app = Fastify({
    logger: { level: deps.config.logLevel },
    trustProxy: true,
  });

  await app.register(cookie);
  await app.register(sessionsPlugin, {
    knex: deps.knex,
    ttlHours: deps.config.sessionTtlHours,
    secure: deps.config.secureCookies,
  });
  await app.register(csrfPlugin, { secure: deps.config.secureCookies });
  await app.register(rateLimit, {
    global: true,
    max: 300,
    timeWindow: '1 minute',
    keyGenerator: (request) => request.sessionData?.user?.id ?? request.ip,
  });

  app.setErrorHandler((error: FastifyError, request, reply) => {
    if (error instanceof AppError) {
      return reply.status(error.statusCode).send({ error: error.message });
    }
    if (error instanceof z.ZodError) {
      return reply.status(400).send({
        error: 'Validation failed',
        issues: error.issues.map((issue) => ({
          path: issue.path.join('.'),
          message: issue.message,
        })),
      });
    }
    if (error.statusCode === 429) {
      return reply.status(429).send({ error: 'Too many requests' });
    }
    request.log.error({ err: error }, 'Unhandled error');
    return reply.status(500).send({ error: 'Internal server error' });
  });

  await metaRoutes(app, deps);
  await authRoutes(app, deps);
  await providerRoutes(app, deps);
  await qwencloudRoutes(app, deps);
  await userRoutes(app, deps);
  await healthRoutes(app, deps);

  const webDir = fileURLToPath(new URL('../web', import.meta.url));
  if (existsSync(join(webDir, 'assets'))) {
    await app.register(fastifyStatic, { root: webDir, prefix: '/', wildcard: false });
    app.setNotFoundHandler((request, reply) => {
      const accept = request.headers.accept ?? '';
      if (
        request.method === 'GET' &&
        !request.url.startsWith('/api/') &&
        (accept.includes('text/html') || accept.includes('*/*'))
      ) {
        return reply.sendFile('index.html');
      }
      return reply.status(404).send({ error: 'Not found' });
    });
  }

  return app;
}
