import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { requireAdmin, requireAuth } from '../auth/guards.js';
import type { RouteDeps } from '../deps.js';
import { AppError } from '../errors.js';
import {
  createKey,
  createProvider,
  deleteProvider,
  getHistory,
  listProvidersWithQuotas,
  replaceProviderKey,
  updateProvider,
} from '../services/providers.js';

const createSchema = z.object({
  type: z.string().min(1),
  label: z.string().min(1).max(100),
  config: z.record(z.string(), z.unknown()).optional(),
  apiKey: z.object({
    value: z.string().min(1),
  }),
});

const patchSchema = z.object({
  label: z.string().min(1).max(100).optional(),
  enabled: z.boolean().optional(),
  config: z.record(z.string(), z.unknown()).optional(),
  pollIntervalSeconds: z.number().int().min(30).nullable().optional(),
  apiKey: z.object({ value: z.string().min(1) }).optional(),
});

const historyQuerySchema = z.object({
  keyId: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(1000).default(200),
});

export async function providerRoutes(app: FastifyInstance, deps: RouteDeps): Promise<void> {
  const { knex, poller } = deps;

  app.get('/api/providers', { preHandler: requireAuth }, async () => {
    return listProvidersWithQuotas(knex);
  });

  app.post('/api/providers', { preHandler: requireAdmin }, async (request) => {
    const body = createSchema.parse(request.body);
    if (body.type === 'qwencloud') {
      throw new AppError(400, 'QwenCloud providers are added via the OAuth Connect flow');
    }
    const created = await knex.transaction(async (trx) => {
      const provider = await createProvider(trx, body);
      await createKey(trx, provider.id, { value: body.apiKey.value }, deps.config.encryptionKey);
      return provider;
    });
    await poller.reschedule();
    const list = await listProvidersWithQuotas(knex);
    return list.find((p) => p.id === created.id) ?? created;
  });

  app.patch('/api/providers/:id', { preHandler: requireAdmin }, async (request) => {
    const { id } = request.params as { id: string };
    const body = patchSchema.parse(request.body);
    if (body.apiKey) {
      const instance = await knex('provider_instances').where({ id }).first();
      if (!instance) throw new AppError(404, 'Provider not found');
      if (instance.type === 'qwencloud') {
        throw new AppError(400, 'QwenCloud credentials are renewed via the OAuth Reconnect flow');
      }
      await replaceProviderKey(knex, id, body.apiKey.value, deps.config.encryptionKey);
    }
    await updateProvider(knex, id, body);
    await poller.reschedule();
    return { ok: true };
  });

  app.delete('/api/providers/:id', { preHandler: requireAdmin }, async (request) => {
    const { id } = request.params as { id: string };
    await deleteProvider(knex, id);
    await poller.reschedule();
    return { ok: true };
  });

  app.post(
    '/api/providers/:id/refresh',
    { preHandler: requireAuth, config: { rateLimit: { max: 6, timeWindow: '1 minute' } } },
    async (request) => {
      const { id } = request.params as { id: string };
      const cooldownMs = deps.config.refreshCooldownSeconds * 1000;
      if (cooldownMs > 0) {
        const latest = await knex('quota_snapshots')
          .where({ provider_id: id })
          .orderBy('fetched_at', 'desc')
          .first();
        if (latest) {
          const elapsed = Date.now() - Date.parse(latest.fetched_at);
          if (elapsed < cooldownMs) {
            throw new AppError(
              429,
              `Quota was refreshed ${Math.floor(elapsed / 1000)}s ago — try again in ${Math.ceil((cooldownMs - elapsed) / 1000)}s`,
            );
          }
        }
      }
      await poller.refreshInstance(id);
      return { ok: true };
    },
  );

  app.get('/api/providers/:id/history', { preHandler: requireAuth }, async (request) => {
    const { id } = request.params as { id: string };
    const query = historyQuerySchema.parse(request.query);
    return getHistory(knex, id, query.keyId ?? null, query.limit);
  });
}
