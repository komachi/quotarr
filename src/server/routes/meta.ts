import type { FastifyInstance } from 'fastify';
import type { MetaResponse } from '../../shared/types.js';
import { VERSION } from '../../shared/version.js';
import { ensureCsrfToken } from '../auth/csrf.js';
import type { RouteDeps } from '../deps.js';
import { listProviderTypes } from '../providers/registry.js';

export async function metaRoutes(app: FastifyInstance, deps: RouteDeps): Promise<void> {
  app.get('/api/meta', async (request, reply) => {
    const csrfToken = ensureCsrfToken(request, reply, deps.config.secureCookies);
    const response: MetaResponse = {
      version: VERSION,
      authMode: deps.config.authMode,
      providerTypes: listProviderTypes(),
      csrfToken,
      refreshCooldownSeconds: deps.config.refreshCooldownSeconds,
    };
    return response;
  });
}
