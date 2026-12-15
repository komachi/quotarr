import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import knexFactory, { type Knex } from 'knex';
import type { AppConfig } from '../config.js';

const migrationsDirectory = fileURLToPath(new URL('./migrations', import.meta.url));

export function buildKnexConfig(config: AppConfig): Knex.Config {
  const migrations = {
    directory: migrationsDirectory,
    tableName: 'knex_migrations',
    loadExtensions: ['.js'],
  };

  if (config.dbClient === 'pg') {
    const connection =
      config.databaseUrl ??
      ({
        host: config.pg.host,
        port: config.pg.port,
        user: config.pg.user,
        password: config.pg.password,
        database: config.pg.database,
      } as Knex.PgConnectionConfig);
    return { client: 'pg', connection, pool: { min: 0, max: 10 }, migrations };
  }

  const filename = config.sqlitePath === ':memory:' ? ':memory:' : resolve(config.sqlitePath);
  if (filename !== ':memory:') {
    mkdirSync(dirname(filename), { recursive: true });
  }
  return {
    client: 'better-sqlite3',
    connection: { filename },
    useNullAsDefault: true,
    pool: {
      min: 1,
      max: 1,
      afterCreate(conn: any, done: (err: Error | null, conn?: any) => void) {
        try {
          conn.exec(
            'PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000; PRAGMA foreign_keys = ON;',
          );
          done(null, conn);
        } catch (err) {
          done(err as Error);
        }
      },
    },
    migrations,
  };
}

export function createKnex(config: AppConfig): Knex {
  return knexFactory(buildKnexConfig(config));
}
