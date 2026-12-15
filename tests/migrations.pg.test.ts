import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { loadConfig } from '../src/server/config.js';
import { nowIso, writeJson } from '../src/server/db/json.js';
import { createKnex } from '../src/server/db/knex.js';

const url = process.env.TEST_PG_URL;

describe.skipIf(!url)('postgresql migrations', () => {
  it('applies migrations and round-trips data on PostgreSQL', async () => {
    const config = loadConfig({
      SESSION_SECRET: 'test-session-secret-0123456789',
      DB_CLIENT: 'pg',
      DATABASE_URL: url,
    });
    const knex = createKnex(config);
    try {
      await knex.migrate.latest();

      const userId = randomUUID();
      const ts = nowIso();
      await knex('users').insert({
        id: userId,
        username: `pg-test-${userId.slice(0, 8)}`,
        password_hash: null,
        role: 'admin',
        source: 'oidc',
        oidc_subject: `sub-${userId}`,
        email: null,
        display_name: null,
        created_at: ts,
        updated_at: ts,
        last_login_at: null,
      });

      const providerId = randomUUID();
      await knex('provider_instances').insert({
        id: providerId,
        type: 'zai',
        label: 'pg test',
        enabled: true,
        config: writeJson({ baseUrl: 'https://api.z.ai' }),
        poll_interval_seconds: null,
        created_at: ts,
        updated_at: ts,
      });

      const keyId = randomUUID();
      await knex('api_keys').insert({
        id: keyId,
        provider_id: providerId,
        encrypted_value: null,
        key_hint: null,
        last_checked_at: null,
        last_status: 'unknown',
        last_error: null,
        created_at: ts,
        updated_at: ts,
      });

      await knex('quota_snapshots').insert({
        id: randomUUID(),
        provider_id: providerId,
        api_key_id: keyId,
        fetched_at: ts,
        status: 'ok',
        metrics: writeJson([{ id: 'window_5h', label: '5-hour window', unit: 'credits' }]),
        raw: writeJson({ code: 200 }),
        error: null,
      });

      const snapshot = await knex('quota_snapshots').where({ api_key_id: keyId }).first();
      expect(JSON.parse(snapshot.metrics)[0].id).toBe('window_5h');

      await knex('provider_instances').where({ id: providerId }).delete();
      const cascaded = await knex('api_keys').where({ id: keyId });
      expect(cascaded).toHaveLength(0);

      await knex('users').where({ id: userId }).delete();
    } finally {
      await knex.destroy();
    }
  });
});
