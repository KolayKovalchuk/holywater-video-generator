import { type AppConfig, loadConfig, loadDotEnv, type RunSettings } from '../config/config.ts';
import { ConfigError, errorMessage, InputError } from '../core/errors.ts';
import { createLogger } from '../core/logger.ts';
import { checkFfmpeg, setFfmpegPath } from '../media/index.ts';
import { llmModelProblem, llmWarnings, providerOf } from '../providers/llm/options.ts';
import { STT_MODELS } from '../providers/stt/registry.ts';
import { TTS_MODELS } from '../providers/tts/registry.ts';
import { VIDEO_MODELS } from '../providers/video/registry.ts';
import { saveReport } from '../report/run-report.ts';
import type { RunOutcome } from '../workflow/runs.ts';
import { createRuntime, type Runtime } from '../workflow/runtime.ts';

/**
 * Exit codes for the three end states, plus bad input or config:
 *   0 done · 1 failed · 2 bad input or config (missing key, FFmpeg check) · 3 suspended for review
 */
export const EXIT = { done: 0, failed: 1, config: 2, suspended: 3 } as const;

export function loadCliConfig(overrides: Record<string, string | undefined> = {}): AppConfig {
  loadDotEnv();
  try {
    const env = { ...process.env };
    for (const [k, v] of Object.entries(overrides)) if (v !== undefined) env[k] = v;
    const config = loadConfig(env);
    if (config.FFMPEG_PATH) setFfmpegPath(config.FFMPEG_PATH);
    return config;
  } catch (error) {
    throw new ConfigError(`Bad config: ${errorMessage(error)}`);
  }
}

/** Fails fast, before any paid call, on a missing key or an unknown model. */
export function checkKeysAndModels(config: AppConfig, mode: 'real' | 'mock'): void {
  const unknown: string[] = [];
  if (!TTS_MODELS[config.TTS_MODEL]) unknown.push(`TTS_MODEL=${config.TTS_MODEL}`);
  if (!STT_MODELS[config.STT_MODEL]) unknown.push(`STT_MODEL=${config.STT_MODEL}`);
  if (!VIDEO_MODELS[config.VIDEO_MODEL]) unknown.push(`VIDEO_MODEL=${config.VIDEO_MODEL}`);
  if (unknown.length) throw new ConfigError(`Unknown model in config: ${unknown.join(', ')}`);
  if (mode === 'mock') return;
  const problems: string[] = [];
  if (!config.FAL_KEY) problems.push('Missing key: FAL_KEY (video, TTS and STT through fal)');
  const modelProblem = llmModelProblem(config.LLM_MODEL);
  if (modelProblem) problems.push(modelProblem);
  else if (!config.LLM_API_KEY) {
    problems.push(`Missing key: LLM_API_KEY (the ${providerOf(config.LLM_MODEL)} key, for the script LLM)`);
  }
  if (problems.length) {
    throw new ConfigError(
      `${problems.join('.\n')}.\nCopy .env.example to .env and fill them in, or run with --mock for an offline run.`,
    );
  }
  const logger = createLogger();
  for (const w of llmWarnings(config.LLM_MODEL, config.LLM_EFFORT)) logger.warn(w);
}

/**
 * The config with the models the run was started with: a resume uses those, not the current ones.
 * LLM_API_KEY belongs to the provider of the current LLM_MODEL, so it must never go to another one.
 */
export function configForRun(
  config: AppConfig,
  settings: Pick<RunSettings, 'llm' | 'tts' | 'stt' | 'video'>,
): AppConfig {
  const [started, now] = [providerOf(settings.llm.model), providerOf(config.LLM_MODEL)];
  if (started !== now) {
    throw new ConfigError(
      `This run was started with LLM_MODEL=${settings.llm.model}, but LLM_MODEL is now ${config.LLM_MODEL}, ` +
        `so LLM_API_KEY may be a key of ${now}. To continue the run, set LLM_MODEL and LLM_API_KEY back to ${started}.`,
    );
  }
  return {
    ...config,
    LLM_MODEL: settings.llm.model,
    LLM_EFFORT: settings.llm.effort,
    TTS_MODEL: settings.tts.model,
    STT_MODEL: settings.stt.model,
    VIDEO_MODEL: settings.video.model,
  };
}

export async function preflight(config: AppConfig, mode: 'real' | 'mock'): Promise<void> {
  checkKeysAndModels(config, mode);
  await checkFfmpeg();
}

/** The runtimes this command opened. `runCli` closes them, which saves their last trace spans. */
const open: Runtime[] = [];

export async function openRuntime(config: AppConfig, mode: 'real' | 'mock'): Promise<Runtime> {
  const rt = await createRuntime({ config, mode });
  open.push(rt);
  return rt;
}

/** Opens a runtime in the mode the run was started in (stored in its settings). */
export async function openRuntimeForRun(config: AppConfig, runId: string): Promise<Runtime> {
  const probe = await openRuntime(config, 'mock');
  const state = await probe.workflow.getWorkflowRunById(runId);
  if (!state) {
    await probe.close();
    throw new InputError(`No run with ID ${runId} in ${config.dbUrl}.`);
  }
  const settings = (state as { payload?: { settings?: RunSettings } }).payload?.settings;
  if (settings?.providerMode !== 'real') return probe;
  await probe.close();
  checkKeysAndModels(configForRun(config, settings), 'real');
  return openRuntime(config, 'real');
}

const out = (line = '') => process.stdout.write(`${line}\n`);

export function printOutcome(outcome: RunOutcome): number {
  out();
  if (outcome.status === 'done') {
    const o = outcome.output;
    out('DONE');
    out(`  video:     ${o.finalPath}`);
    out(`  length:    ${o.durationS.toFixed(2)} s, ${o.width}x${o.height}, ${o.shotCount} shot(s)`);
    out(`  voiceover: ${o.label}${o.subtitles ? ', subtitles burned in' : ', no subtitles'}`);
    out(`  run:       ${outcome.runId}`);
    return EXIT.done;
  }
  if (outcome.status === 'suspended') {
    const t = outcome.review.take;
    out('SUSPENDED: the voiceover needs a human review');
    out(
      `  No take matched the line after the automatic tries. Best take: #${t.attempt} (${t.edits} word edit(s)).`,
    );
    out(`  line:  ${outcome.review.line}`);
    out(`  heard: ${t.transcript}`);
    out(`  diff:  ${t.diffText}`);
    out('         ([-word-] missing, {+word+} added, [a->b] swapped)');
    out(`  audio: ${t.audioPath}`);
    out();
    out(`  Listen to the take, then run:  pnpm review ${outcome.runId}`);
    return EXIT.suspended;
  }
  out('FAILED');
  out(`  ${outcome.error.split('\n').join('\n  ')}`);
  out(`  run: ${outcome.runId}`);
  if (outcome.next === 'resume') {
    out(`  To re-run it from the failed step (finished paid jobs are reused):  pnpm resume ${outcome.runId}`);
  } else if (outcome.next === 'retry') {
    out(`  To try again, paying for new attempts:  pnpm resume ${outcome.runId} --retry`);
  } else {
    out('  Resuming would fail the same way: change the idea or the settings and start a new run.');
  }
  return EXIT.failed;
}

/**
 * The end of every command that ran a run: prints the outcome and saves a report of the run.
 * The report is extra: if it can't be written, the outcome and the exit code stay the same.
 */
export async function finishRun(rt: Runtime, outcome: RunOutcome): Promise<number> {
  const code = printOutcome(outcome);
  try {
    out(`  report:    ${await saveReport(rt, outcome.runId)}`);
  } catch (error) {
    rt.logger.warn('the report was not saved', { error: errorMessage(error) });
  }
  return code;
}

/** Runs a CLI main and maps errors to exit codes. */
export async function runCli(main: () => Promise<number>): Promise<void> {
  try {
    process.exitCode = await main();
  } catch (error) {
    const config = error instanceof ConfigError || error instanceof InputError;
    process.stderr.write(`\n${config ? 'ERROR' : 'FAILED'}: ${errorMessage(error)}\n`);
    if (!config && process.env.DEBUG) process.stderr.write(`${(error as Error).stack}\n`);
    process.exitCode = config ? EXIT.config : EXIT.failed;
  }
  for (const rt of open) await rt.close().catch(() => undefined);
  // Mastra and libSQL keep handles open; the command is done.
  process.exit(process.exitCode ?? 0);
}
