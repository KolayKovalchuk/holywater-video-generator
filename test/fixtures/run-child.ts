/**
 * Child process for the crash-resume test: starts a mock run and keeps going until the parent
 * kills it. Prints the run ID on stdout as soon as the run exists.
 * Usage: node test/fixtures/run-child.ts <runsDir> <idea>
 */
import { loadConfig, runSettingsFrom } from '../../src/config/config.ts';
import { silentLogger } from '../../src/core/logger.ts';
import { createRuntime } from '../../src/workflow/runtime.ts';

const [runsDir, idea] = process.argv.slice(2);
const config = loadConfig({ ...process.env, RUNS_DIR: runsDir!, POLL_INTERVAL_MS: '50' });
const rt = await createRuntime({ config, mode: 'mock', logger: silentLogger });
const run = await rt.workflow.createRun();
process.stdout.write(`RUN_ID=${run.runId}\n`);
const settings = runSettingsFrom(config, { review: false, subtitles: true, reuseGenerations: false }, 'mock');
const result = await run.start({ inputData: { idea: idea!, settings } });
process.stdout.write(`STATUS=${result.status}\n`);
process.exit(0);
