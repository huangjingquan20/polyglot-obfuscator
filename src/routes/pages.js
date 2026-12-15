import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const publicDir = path.resolve(__dirname, '..', '..', 'public');

/** Static page routes: main workbench and API docs. */
export async function registerPageRoutes(fastify) {
  fastify.get('/', { logLevel: 'warn' }, async (request, reply) => {
    return reply.sendFile('index.html');
  });

  fastify.get('/docs', { logLevel: 'warn' }, async (request, reply) => {
    return reply.sendFile('docs.html');
  });

  fastify.get('/favicon.svg', async (request, reply) => {
    return reply.sendFile('assets/logo.svg');
  });

  void publicDir;
}
