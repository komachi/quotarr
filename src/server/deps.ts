import type { Knex } from 'knex';
import type { AppConfig } from './config.js';
import type { Poller } from './poller/scheduler.js';

export interface RouteDeps {
  config: AppConfig;
  knex: Knex;
  poller: Poller;
}
