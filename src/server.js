import path from 'node:path';
import { fastify } from './app.js';
import { config } from './config.js';
import { printBanner } from './utils/banner.js';

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, async () => {
    fastify.log.info(`${signal} received — shutting down`);
    await fastify.close();
    process.exit(0);
  });
}

try {
  await fastify.listen({ port: config.port, host: config.host });
  printBanner({
    port: config.port,
    env: config.env,
    dbPath: path.relative(process.cwd(), config.dbPath) || config.dbPath,
    version: config.version,
  });
} catch (err) {
  fastify.log.error(err);
  process.exit(1);
}
