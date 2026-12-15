import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { requireAdmin } from '../auth/guards.js';
import type { RouteDeps } from '../deps.js';
import { AppError } from '../errors.js';
import {
  createUser,
  deleteUser,
  listUsers,
  setUserPassword,
  updateUser,
} from '../services/users.js';

const usernameSchema = z
  .string()
  .min(3)
  .max(64)
  .regex(/^[a-zA-Z0-9._-]+$/, 'Username may contain letters, digits, dot, dash, underscore');

const createSchema = z.object({
  username: usernameSchema,
  password: z.string().min(8).max(256),
  role: z.enum(['viewer', 'admin']),
});

const patchSchema = z.object({
  role: z.enum(['viewer', 'admin']).optional(),
  email: z.string().email().nullable().optional(),
  displayName: z.string().max(128).nullable().optional(),
});

const passwordSchema = z.object({ password: z.string().min(8).max(256) });

export async function userRoutes(app: FastifyInstance, deps: RouteDeps): Promise<void> {
  const { knex, config } = deps;

  const assertLocalMode = () => {
    if (config.authMode !== 'local') {
      throw new AppError(400, 'User management is disabled in OIDC mode');
    }
  };

  app.get('/api/users', { preHandler: requireAdmin }, async () => {
    assertLocalMode();
    return listUsers(knex);
  });

  app.post('/api/users', { preHandler: requireAdmin }, async (request) => {
    assertLocalMode();
    const body = createSchema.parse(request.body);
    return createUser(knex, body);
  });

  app.patch('/api/users/:id', { preHandler: requireAdmin }, async (request) => {
    assertLocalMode();
    const { id } = request.params as { id: string };
    const body = patchSchema.parse(request.body);
    return updateUser(knex, id, body);
  });

  app.post('/api/users/:id/password', { preHandler: requireAdmin }, async (request) => {
    assertLocalMode();
    const { id } = request.params as { id: string };
    const body = passwordSchema.parse(request.body);
    await setUserPassword(knex, id, body.password);
    return { ok: true };
  });

  app.delete('/api/users/:id', { preHandler: requireAdmin }, async (request) => {
    assertLocalMode();
    const { id } = request.params as { id: string };
    const currentUserId = request.sessionData?.user?.id;
    if (!currentUserId) throw new AppError(401, 'Authentication required');
    await deleteUser(knex, id, currentUserId);
    return { ok: true };
  });
}
