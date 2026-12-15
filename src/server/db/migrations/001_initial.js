/**
 * Initial schema (consolidated). Dialect-agnostic: text UUID PKs, ISO-8601 UTC
 * timestamp strings, json columns, no native enums. Credentials are stored
 * encrypted in api_keys; quota_snapshots keeps only the latest success per
 * credential plus the latest error if newer (enforced by the poller).
 * @param {import('knex').Knex} knex
 */
export async function up(knex) {
  await knex.schema.createTable('users', (t) => {
    t.string('id', 36).primary();
    t.string('username').unique();
    t.string('password_hash');
    t.string('role', 16).notNullable();
    t.string('source', 16).notNullable();
    t.string('oidc_subject').unique();
    t.string('email');
    t.string('display_name');
    t.string('created_at', 32).notNullable();
    t.string('updated_at', 32).notNullable();
    t.string('last_login_at', 32);
  });

  await knex.schema.createTable('sessions', (t) => {
    t.string('sid', 64).primary();
    t.json('sess').notNullable();
    t.string('expires', 32).notNullable();
    t.index('expires');
  });

  await knex.schema.createTable('provider_instances', (t) => {
    t.string('id', 36).primary();
    t.string('type', 32).notNullable();
    t.string('label').notNullable();
    t.boolean('enabled').notNullable().defaultTo(true);
    t.json('config').notNullable();
    t.integer('poll_interval_seconds');
    t.string('created_at', 32).notNullable();
    t.string('updated_at', 32).notNullable();
  });

  await knex.schema.createTable('api_keys', (t) => {
    t.string('id', 36).primary();
    t.string('provider_id', 36)
      .notNullable()
      .references('id')
      .inTable('provider_instances')
      .onDelete('CASCADE');
    t.string('credential_kind', 16).notNullable().defaultTo('api_key');
    t.text('encrypted_value');
    t.string('key_hint', 8);
    t.string('expires_at', 32);
    t.string('last_checked_at', 32);
    t.string('last_status', 16).notNullable().defaultTo('unknown');
    t.text('last_error');
    t.string('created_at', 32).notNullable();
    t.string('updated_at', 32).notNullable();
    t.index('provider_id');
  });

  await knex.schema.createTable('quota_snapshots', (t) => {
    t.string('id', 36).primary();
    t.string('provider_id', 36)
      .notNullable()
      .references('id')
      .inTable('provider_instances')
      .onDelete('CASCADE');
    t.string('api_key_id', 36)
      .notNullable()
      .references('id')
      .inTable('api_keys')
      .onDelete('CASCADE');
    t.string('fetched_at', 32).notNullable();
    t.string('status', 8).notNullable();
    t.json('metrics');
    t.json('raw');
    t.text('error');
    t.index(['api_key_id', 'fetched_at']);
    t.index(['provider_id', 'fetched_at']);
  });
}

/** @param {import('knex').Knex} knex */
export async function down(knex) {
  await knex.schema.dropTableIfExists('quota_snapshots');
  await knex.schema.dropTableIfExists('api_keys');
  await knex.schema.dropTableIfExists('provider_instances');
  await knex.schema.dropTableIfExists('sessions');
  await knex.schema.dropTableIfExists('users');
}
