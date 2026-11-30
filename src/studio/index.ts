import { Mastra } from '@mastra/core/mastra';
import { LibSQLStore } from '@mastra/libsql';
import { createObservability } from '../workflow/tracing.ts';

/**
 * What `pnpm studio` serves: the stored traces and nothing else. It has no workflows and no agents, so
 * nobody can start a paid run from Studio.
 */
export const mastra = new Mastra({
  storage: new LibSQLStore({ id: 'pipeline-store', url: process.env.DB_URL! }),
  observability: createObservability(),
  // Only this machine: without it the server listens on every network interface.
  server: { host: '127.0.0.1' },
});
