import type { Knex } from 'knex';
import { nowIso } from '../db/json.js';

export async function pruneExpiredSessions(knex: Knex): Promise<void> {
  await knex('sessions').where('expires', '<', nowIso()).delete();
}
