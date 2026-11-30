import { type AppConfig, loadConfig, loadDotEnv } from '../config/config.ts';
import { ConfigError, errorMessage, InputError } from '../core/errors.ts';
import { checkFfmpeg, setFfmpegPath } from '../media/index.ts';
import { STT_MODELS } from '../providers/stt/registry.ts';
import { TTS_MODELS } from '../providers/tts/registry.ts';
import { VIDEO_MODELS } from '../providers/video/registry.ts';
import { type RunOutcome, runCostUsd } from '../workflow/runs.ts';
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
  const missing: string[] = [];
  if (!config.FAL_KEY) missing.push('FAL_KEY (video, TTS and STT through fal)');
  const provider = config.LLM_MODEL.split('/')[0];
  if (provider === 'anthropic' && !config.ANTHROPIC_API_KEY) missing.push('ANTHROPIC_API_KEY (script LLM)');
  if (provider === 'google' && !process.env.GOOGLE_GENERATIVE_AI_API_KEY && !process.env.GOOGLE_API_KEY) {
    missing.push('GOOGLE_API_KEY (script LLM)');
  }
  if (missing.length) {
    throw new ConfigError(
      `Missing key(s): ${missing.join(', ')}.\nCopy .env.example to .env and fill them in, or run with --mock for an offline run.`,
    );
  }
}

export async function preflight(config: AppConfig, mode: 'real' | 'mock'): Promise<void> {
  checkKeysAndModels(config, mode);
  await checkFfmpeg();
}

export async function openRuntime(config: AppConfig, mode: 'real' | 'mock'): Promise<Runtime> {
  return createRuntime({ config, mode });
}

/** Opens a runtime in the mode the run was started in (stored in its settings). */
export async function openRuntimeForRun(config: AppConfig, runId: string): Promise<Runtime> {
  const probe = await createRuntime({ config, mode: 'mock' });
  const state = await probe.workflow.getWorkflowRunById(runId);
  if (!state) {
    await probe.close();
    throw new InputError(`No run with ID ${runId} in ${config.dbUrl}.`);
  }
  const input = (state as { payload?: { settings?: { providerMode?: string } } }).payload;
  const mode = input?.settings?.providerMode === 'real' ? 'real' : 'mock';
  if (mode === 'mock') return probe;
  await probe.close();
  checkKeysAndModels(config, 'real');
  return createRuntime({ config, mode: 'real' });
}

const out = (line = '') => process.stdout.write(`${line}\n`);

export async function printOutcome(rt: Runtime, outcome: RunOutcome): Promise<number> {
  const cost = await runCostUsd(rt, outcome.runId);
  const costText = `$${cost.toFixed(4)} (list-price estimate from generation_jobs)`;
  out();
  if (outcome.status === 'done') {
    const o = outcome.output;
    out('DONE');
    out(`  video:     ${o.finalPath}`);
    out(`  length:    ${o.durationS.toFixed(2)} s, ${o.width}x${o.height}, ${o.shotCount} shot(s)`);
    out(`  voiceover: ${o.label}${o.subtitles ? ', subtitles burned in' : ', no subtitles'}`);
    out(`  cost:      ${costText}`);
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
    out(`  cost so far: ${costText}`);
    out();
    out(`  Listen to the take, then run:  pnpm review ${outcome.runId}`);
    return EXIT.suspended;
  }
  out('FAILED');
  out(`  ${outcome.error.split('\n').join('\n  ')}`);
  out(`  cost so far: ${costText}`);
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
  // Mastra and libSQL keep handles open; the command is done.
  process.exit(process.exitCode ?? 0);
}
