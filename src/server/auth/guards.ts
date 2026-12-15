import type { FastifyReply, FastifyRequest } from 'fastify';
import { AppError } from '../errors.js';

export async function requireAuth(request: FastifyRequest, _reply: FastifyReply): Promise<void> {
  if (!request.sessionData?.user) {
    throw new AppError(401, 'Authentication required');
  }
}

export async function requireAdmin(request: FastifyRequest, reply: FastifyReply): Promise<void> {
  await requireAuth(request, reply);
  if (request.sessionData?.user?.role !== 'admin') {
    throw new AppError(403, 'Admin role required');
  }
}
