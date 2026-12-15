import { buildApp } from './app.js';
import { loadConfig } from './config.js';
import { createKnex } from './db/knex.js';
import { Poller } from './poller/scheduler.js';
import { seedAdmin } from './services/users.js';

const config = loadConfig();
const knex = createKnex(config);

await knex.migrate.latest();
await seedAdmin(knex, config);

const poller = new Poller(knex, config);
const app = await buildApp({ config, knex, poller });

await app.listen({ port: config.port, host: config.host });
await poller.start();
app.log.info(
  `Quotarr listening on ${config.host}:${config.port} (db: ${config.dbClient}, auth: ${config.authMode})`,
);

let shuttingDown = false;
async function shutdown(signal: string): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  app.log.info(`${signal} received, shutting down`);
  poller.stop();
  await app.close();
  await knex.destroy();
  process.exit(0);
}

process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGINT', () => void shutdown('SIGINT'));
