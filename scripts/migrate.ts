import { loadConfig } from '../src/server/config.js';
import { createKnex } from '../src/server/db/knex.js';

const knex = createKnex(loadConfig());
try {
  const [batch, applied] = await knex.migrate.latest();
  console.log(`batch ${batch}: ${applied.length} migration(s) applied`);
} finally {
  await knex.destroy();
}
