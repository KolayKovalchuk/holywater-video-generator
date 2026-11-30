import type { Logger } from '../core/logger.ts';
import type { DecisionsRepo } from '../db/decisions.ts';
import type { JobsRepo } from '../db/jobs.ts';
import type { Providers } from '../providers/index.ts';

/** What the steps need at run time. Built once per process; the workflow closes over it. */
export type PipelineDeps = {
  providers: Providers;
  jobs: JobsRepo;
  decisions: DecisionsRepo;
  logger: Logger;
  runsDir: string;
};
