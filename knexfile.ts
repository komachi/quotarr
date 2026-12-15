import { loadConfig } from './src/server/config.js';
import { buildKnexConfig } from './src/server/db/knex.js';

export default buildKnexConfig(loadConfig());
