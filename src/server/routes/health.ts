import type { FastifyInstance } from 'fastify';
import type { RouteDeps } from '../deps.js';

export async function healthRoutes(app: FastifyInstance, deps: RouteDeps): Promise<void> {
  app.get('/api/health', async (_request, reply) => {
    try {
      await deps.knex.raw('select 1');
      return { ok: true };
    } catch {
      return reply.status(503).send({ ok: false });
    }
  });
}
