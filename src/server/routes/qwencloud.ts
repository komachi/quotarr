import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { requireAdmin } from '../auth/guards.js';
import { deviceLoginStatus, startDeviceLogin } from '../auth/qwencloud-device.js';
import type { RouteDeps } from '../deps.js';

const startSchema = z.object({
  label: z.string().min(1).max(100).optional(),
  providerId: z.string().min(1).optional(),
  config: z.record(z.string(), z.unknown()).optional(),
});

export async function qwencloudRoutes(app: FastifyInstance, deps: RouteDeps): Promise<void> {
  const { knex, config, poller } = deps;

  app.post(
    '/api/qwencloud/device/start',
    { preHandler: requireAdmin, config: { rateLimit: { max: 5, timeWindow: '1 minute' } } },
    async (request) => {
      const body = startSchema.parse(request.body);
      return startDeviceLogin(knex, body);
    },
  );

  app.get(
    '/api/qwencloud/device/:id',
    { preHandler: requireAdmin, config: { rateLimit: { max: 60, timeWindow: '1 minute' } } },
    async (request) => {
      const { id } = request.params as { id: string };
      const result = await deviceLoginStatus(knex, config, id);
      if (result.status === 'complete') {
        await poller.reschedule();
      }
      return result;
    },
  );
}
