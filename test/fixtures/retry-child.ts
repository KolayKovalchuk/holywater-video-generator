import { resumeRun } from '../../src/workflow/runs.ts';
import { createRuntime } from '../../src/workflow/runtime.ts';
import { testConfig } from '../helpers.ts';

/** Child process of the crash-resume test: retries a failed run until it is killed. */
const [dir, runId] = process.argv.slice(2);
const rt = await createRuntime({ config: testConfig(dir!), mode: 'mock' });
const outcome = await resumeRun(rt, runId!, { retry: true });
process.stdout.write(`STATUS=${outcome.status}\n`);
process.exit(0);
