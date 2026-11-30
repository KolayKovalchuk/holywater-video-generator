import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { loadConfig, runSettingsFrom } from '../config/config.ts';
import { createLogger, silentLogger } from '../core/logger.ts';
import {
  assembleFinal,
  audioLevelsDb,
  brightPixelShare,
  buildAss,
  checkFfmpeg,
  makeBlankVideo,
  makeTestTone,
  makeTestVideo,
} from '../media/index.ts';
import { startRun } from '../workflow/runs.ts';
import { createRuntime } from '../workflow/runtime.ts';
import { finalChecks } from '../workflow/steps/assemble.ts';
import { EXIT, runCli } from './common.ts';

/**
 * pnpm smoke: an offline check that needs no keys and no network (ADR 0012, ADR 0013).
 * 1. FFmpeg runs and has the subtitles filter.
 * 2. The whole pipeline runs on mock providers and passes qc_final.
 * 3. The mux: the voiceover is the only audio; the clips' own tone track is gone.
 * 4. A test subtitle is burned in and visible.
 * 5. qc_final catches a final file whose audio is cut short.
 */

type Result = { name: string; ok: boolean; detail: string };

await runCli(async () => {
  const { values } = parseArgs({
    options: { keep: { type: 'boolean', default: false }, verbose: { type: 'boolean', default: false } },
  });
  const dir = await mkdtemp(path.join(tmpdir(), 'hw-smoke-'));
  const results: Result[] = [];
  const check = (name: string, ok: boolean, detail: string) => {
    results.push({ name, ok, detail });
    process.stdout.write(`  [${ok ? 'ok' : 'FAIL'}] ${name}: ${detail}\n`);
  };
  process.stdout.write(`pnpm smoke (offline) in ${dir}\n`);
  try {
    // 1. FFmpeg start check.
    const ff = await checkFfmpeg();
    check('ffmpeg runs, has the subtitles filter', true, ff.version);

    // 2. The whole pipeline on mocks.
    const config = loadConfig({ ...process.env, RUNS_DIR: path.join(dir, 'runs'), POLL_INTERVAL_MS: '20' });
    const rt = await createRuntime({
      config,
      mode: 'mock',
      logger: values.verbose ? createLogger('info') : silentLogger,
      faults: { failJobs: {}, speech: {}, wrongAspect: {} },
      mockDelayMs: 0,
    });
    const idea = 'An old sailor looks at the sea and says "The storm took everything, but not my name."';
    const outcome = await startRun(rt, idea, { review: false, subtitles: true, reuseGenerations: false });
    if (outcome.status !== 'done') {
      check('pipeline on mocks', false, outcome.status === 'failed' ? outcome.error : outcome.status);
      return EXIT.failed;
    }
    const o = outcome.output;
    check(
      'pipeline on mocks, qc_final passed',
      true,
      `${o.durationS.toFixed(2)} s, ${o.width}x${o.height}, ${o.label}`,
    );

    // 3. Mux: voice present while it speaks, silence after it (the clips carry a 1 kHz tone).
    const state = await rt.workflow.getWorkflowRunById(outcome.runId);
    const steps = (state?.steps ?? {}) as Record<string, { output?: unknown }>;
    const assembled = steps.assemble?.output as {
      timeline: { leadInS: number; totalS: number };
      take: { durationS: number };
    };
    const voiceEnd = assembled.timeline.leadInS + assembled.take.durationS;
    const during = await audioLevelsDb(
      o.finalPath,
      assembled.timeline.leadInS + 0.3,
      Math.max(0.5, assembled.take.durationS - 0.6),
    );
    const tail = await audioLevelsDb(
      o.finalPath,
      voiceEnd + 0.3,
      Math.max(0.3, assembled.timeline.totalS - voiceEnd - 0.5),
    );
    check('voiceover is in the final audio', during.meanDb > -35, `mean ${during.meanDb} dB while it speaks`);
    check(
      "the clips' own audio is dropped",
      tail.maxDb < -60,
      `max ${tail.maxDb} dB after the voiceover ends`,
    );

    // 4. Subtitle burn-in on a black clip.
    const media = path.join(dir, 'media');
    const blank = path.join(media, 'blank.mp4');
    const tone = path.join(media, 'tone.mp3');
    await makeBlankVideo(blank, { durationS: 8, width: 360, height: 640 });
    await makeTestTone(tone, { durationS: 4 });
    const ass = path.join(media, 'subs.ass');
    await writeFile(
      ass,
      buildAss([{ startS: 1, endS: 3, text: 'SMOKE TEST SUBTITLE' }], { width: 1080, height: 1920 }),
    );
    const subbed = path.join(media, 'subbed.mp4');
    await assembleFinal({
      shots: [{ path: blank, durationS: 8 }],
      voicePath: tone,
      leadInS: 0.5,
      totalS: 8,
      subtitlesPath: ass,
      width: 1080,
      height: 1920,
      fps: 30,
      out: subbed,
    });
    const band = { fromY: 0.55, toY: 0.95 };
    const on = await brightPixelShare(subbed, 2, band);
    const off = await brightPixelShare(subbed, 5, band);
    check(
      'subtitle is burned in',
      on > 0.005 && off < 0.0005,
      `bright pixels ${(on * 100).toFixed(2)}% with, ${(off * 100).toFixed(2)}% without`,
    );

    // 5. qc_final catches audio that ends before the take does.
    const short = path.join(media, 'short.mp4');
    const clip = path.join(media, 'clip.mp4');
    await makeTestVideo(clip, { durationS: 8, width: 360, height: 640 });
    await assembleFinal({
      shots: [{ path: clip, durationS: 8 }],
      voicePath: tone,
      leadInS: 0,
      totalS: 8,
      width: 1080,
      height: 1920,
      fps: 30,
      out: short,
    });
    const settings = runSettingsFrom(
      config,
      { review: false, subtitles: false, reuseGenerations: false },
      'mock',
    );
    const ctx = { runId: 'smoke', runDir: media, idea: '', ideaHash: '', settings };
    // Pretend the take was 10 s long: the 8 s file must fail "audio covers the take".
    const bad = await finalChecks({
      finalPath: short,
      timeline: { audioS: 10, leadInS: 0, totalS: 8, shotCount: 1 },
      take: { durationS: 10 } as never,
      ctx,
    });
    const caught = bad.find((c) => c.name === 'audio covers the take');
    check('qc_final catches a cut-off voiceover', caught?.ok === false, caught?.detail ?? 'check missing');

    await rt.close();
  } finally {
    if (!values.keep) await rm(dir, { recursive: true, force: true });
  }
  const failed = results.filter((r) => !r.ok);
  process.stdout.write(failed.length ? `\nSMOKE FAILED: ${failed.length} check(s)\n` : '\nSMOKE OK\n');
  return failed.length ? EXIT.failed : EXIT.done;
});
